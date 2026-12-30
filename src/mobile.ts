import { randomBytes, createHash, timingSafeEqual, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { hostname, networkInterfaces } from "node:os";
import { execFileSync } from "node:child_process";
import { createServer as https } from "node:https";
import { performServerHandshake } from "node:http2";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createWebSocketStream, WebSocket } from "ws";
import { deskDir, safeError, serial } from "./storage.ts";
import { mobileMinutes, type MobileStatus } from "./types.ts";

export function matches(value: unknown, expected: string) {
  if (typeof value!=="string"||!value) return false;
  const bytes = Buffer.from(value), expectedBytes = Buffer.from(expected);
  return bytes.length === expectedBytes.length && timingSafeEqual(bytes, expectedBytes);
}

const file=join(deskDir,"mobile.json");
const token=()=>randomBytes(32).toString("base64url");
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
type Device={id:string;name:string;digest:string;expires:number;full:true};
type Config={id:string;enabled:boolean;address:string;key:string;minutes:number;lan:string;port:number;
  devices:Device[];invite?:{secret:string;expires:number}};
function interfaces(){
  return Object.entries(networkInterfaces()).flatMap(([name,addresses])=>addresses?.flatMap(a=>
    !a.internal&&a.family==="IPv4"&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)
      ?[{ip:a.address,virtual:/virtual|vmware|docker|vethernet|vbox/i.test(name)}]:[])??[])
    .sort((a,b)=>Number(a.virtual)-Number(b.virtual)).map(a=>a.ip);
}
function certificate(ip:string){
  const cert=join(deskDir,"lan-"+ip+".crt"),key=join(deskDir,"lan-"+ip+".key");
  if(!existsSync(cert)||!existsSync(key)||Date.parse(new X509Certificate(readFileSync(cert)).validTo)<Date.now()){
    const bundled=join(process.env.ProgramFiles||"C:\\Program Files","Git","usr","bin","openssl.exe");
    try{
      execFileSync(process.platform==="win32"&&existsSync(bundled)?bundled:"openssl",
        ["req","-x509","-newkey","ec","-pkeyopt","ec_paramgen_curve:P-256","-nodes","-days","365",
         "-subj","/CN=Pi Desk LAN","-addext","subjectAltName=IP:"+ip,"-keyout",key,"-out",cert],
        {windowsHide:true,stdio:"ignore",timeout:5000});
      chmodSync(key,0o600);
    }catch{throw Error("无法生成局域网证书，请安装 OpenSSL 或 Git for Windows");}
  }
  return {cert,key};
}

export class Mobile {
  private desk:Server;
  private remote=new WeakSet<IncomingMessage>();
  private config:Config=existsSync(file)?JSON.parse(readFileSync(file,"utf8")):
    {id:randomBytes(16).toString("hex"),enabled:false,address:"",key:"",minutes:10,lan:"",port:0,devices:[]};
  private server?:ReturnType<typeof https>;
  private socket?:WebSocket;
  private retry?:NodeJS.Timeout;
  private fingerprint?:string;
  private error?:string;
  private seen=new Map<string,number>();
  private active=new Map<IncomingMessage["socket"],Device>();
  private failures=0;
  constructor(desk:Server){
    this.desk=desk;
    // Older links and task-only grants must never gain desktop access.
    const c=this.config;
    if(c.devices.some(d=>!d.full)||c.invite&&!c.invite.secret){
      c.devices=[];delete c.invite;this.save();
    }
  }

  private serve(server:Server|ReturnType<typeof https>){
    const route=(req:IncomingMessage)=>{
      this.remote.add(req);
      const prefix="/d/"+this.config.id;
      if(!req.url?.startsWith(prefix+"/"))return false;
      req.url=req.url.slice(prefix.length);
      return true;
    };
    server.on("request",(req,res)=>{
      if(route(req))this.desk.emit("request",req,res);
      else res.writeHead(404).end();
    });
    server.on("upgrade",(req,socket,head)=>{
      if(route(req)&&req.url?.startsWith("/api/terminal/"))this.desk.emit("upgrade",req,socket,head);
      else socket.destroy();
    });
  }
  origin(req:IncomingMessage){
    if(!this.remote.has(req))return;
    const c=this.config,origin=c.address||"https://"+c.lan+":"+c.port;
    return c.enabled&&"https://"+req.headers.host===origin?origin:"";
  }
  get cookie(){return "__Host-pi-"+this.config.id;}
  login(secret:unknown,name:string,auth:string){
    const c=this.config,invite=c.invite;
    if(!c.enabled||!invite||!matches(secret,invite.secret)||invite.expires&&invite.expires<=Date.now())return;
    if(name){
      delete c.invite;
      c.devices.push({id:randomBytes(12).toString("hex"),name:name.slice(0,50),digest:hash(auth),expires:invite.expires,full:true});
      this.save();
    }
    return {computer:hostname(),expires:invite.expires,relay:!!c.address};
  }
  authenticate(req:IncomingMessage,value:string){
    const digest=hash(value),now=Date.now();
    const device=this.config.devices.find(d=>d.digest===digest&&(!d.expires||d.expires>now));
    if(!device||!this.config.enabled)return false;
    this.seen.set(device.id,now);
    const socket=req.socket;
    if(!this.active.has(socket)){
      this.active.set(socket,device);
      const expire=()=>{
        if(!device.expires)return;
        const left=device.expires-Date.now();
        if(left<=0)socket.destroy();
        else timer=setTimeout(expire,Math.min(left,2147483647));
      };
      let timer:NodeJS.Timeout|undefined;
      socket.once("close",()=>{clearTimeout(timer);this.active.delete(socket);});
      expire();
    }
    return true;
  }

  private save(){
    const c=this.config;
    c.devices=c.devices.filter(d=>!d.expires||d.expires>Date.now());
    writeFileSync(file+".tmp",JSON.stringify(c),{mode:0o600});
    renameSync(file+".tmp",file);
  }
  status():MobileStatus{
    const {id,enabled,address,key,minutes,lan,port,devices,invite}=this.config,now=Date.now();
    const connected=Boolean(this.server?.listening||this.socket?.readyState===WebSocket.OPEN);
    const available=interfaces();
    const base=address||"https://"+lan+":"+port;
    return {enabled,address,minutes,lan:lan||available[0]||"",interfaces:available,savedKey:!!key,
      connected,error:this.error,fingerprint:this.fingerprint,
      link:connected&&invite&&(!invite.expires||invite.expires>now)?base+"/d/"+id+"/#secret="+invite.secret:undefined,
      expires:invite?.expires,devices:devices.filter(d=>!d.expires||d.expires>now)
        .map(({id,name,expires})=>({id,name,expires,online:connected&&(now-(this.seen.get(id)||0)<12000||[...this.active.values()].some(d=>d.id===id))}))};
  }
  update(data:Record<string,unknown>){
    return serial(file,async()=>{
      const c=this.config;
      if(data.op==="disable"){
        this.close();c.enabled=false;delete c.invite;this.save();return;
      }
      if(data.op==="reconnect"){
        if(!c.enabled)throw Error("请先开启远程访问");
        this.close();await this.start();return;
      }
      if(data.op==="save"){
        const raw=String(data.address||"").trim(),url=raw?URL.parse(raw):null;
        if(raw&&(!url||!["http:","https:"].includes(url.protocol)||url.pathname!=="/"||url.search||url.hash||url.username||url.password))throw Error("请输入完整的服务器地址，不要包含路径或密钥");
        // Public addresses always use TLS, even if the pasted address starts with http.
        const address=url?"https://"+url.host:"";
        const key=address?String(data.key||"").trim()||(address===c.address?c.key:""):"";
        if(address&&(!key||!/^[!-~]{1,512}$/.test(key)))throw Error("请填写服务器 Key");
        if(!mobileMinutes.includes(Number(data.minutes)))throw Error("请选择有效期");
        const lan=String(data.lan||"");
        if(data.enabled&&!address&&!interfaces().includes(lan))throw Error("请选择可用的局域网地址");
        const changed=address!==c.address||lan!==c.lan||key!==c.key;
        if(changed){c.devices=[];c.id=randomBytes(16).toString("hex");}
        if(changed||!data.enabled||c.minutes!==data.minutes)delete c.invite;
        const restart=changed||!data.enabled||!this.status().connected;
        Object.assign(c,{enabled:data.enabled===true,address,key,minutes:Number(data.minutes),lan});
        this.save();
        if(restart){this.close();await this.start();}
        return;
      }
      if(data.op==="generate"){
        if(!this.status().connected)throw Error("请先建立连接");
        c.invite={secret:token(),expires:c.minutes?Date.now()+c.minutes*60000:0};
      }else if(data.op==="revoke")delete c.invite;
      else if(data.op==="remove"){
        c.devices=c.devices.filter(d=>d.id!==data.id);
        for(const [socket,d] of this.active)if(d.id===data.id)socket.destroy();
      }
      else throw Error("不支持此操作");
      this.save();
    });
  }
  close(){
    clearTimeout(this.retry);this.error=undefined;this.fingerprint=undefined;this.failures=0;
    for(const socket of this.active.keys())socket.destroy();
    const socket=this.socket;this.socket=undefined;socket?.terminate();
    this.server?.close();this.server?.closeAllConnections();this.server=undefined;this.seen.clear();
  }
  async start(){
    const c=this.config;
    if(!c.enabled)return;
    try{
      if(c.address){this.connect();return;}
      if(!interfaces().includes(c.lan))throw Error("请选择可用的局域网地址");
      const {cert,key}=certificate(c.lan);
      this.fingerprint=new X509Certificate(readFileSync(cert)).fingerprint256;
      const server=this.server=https({cert:readFileSync(cert),key:readFileSync(key)});
      this.serve(server);
      await new Promise<void>((resolve,reject)=>{
        server.on("error",reject);
        server.listen(c.port,c.lan,()=>{
          const bound=server.address();
          if(bound&&typeof bound!=="string")c.port=bound.port;
          resolve();
        });
      });
      this.save();
    }catch(e){this.close();this.error=safeError(e);}
  }
  private connect(){
    const c=this.config;
    const ws=this.socket=new WebSocket(c.address.replace(/^https:/,"wss:")+"/connect/"+c.id,{
      headers:{Authorization:"Bearer "+c.key},maxPayload:4*1024*1024,
      ca:process.env.PI_DESK_RELAY_CA?readFileSync(process.env.PI_DESK_RELAY_CA):undefined,
    });
    // Bound the entire connection attempt, including DNS and TLS negotiation.
    let authFailed=false,watch=setTimeout(()=>ws.terminate(),20000);
    const heartbeat=()=>{clearTimeout(watch);watch=setTimeout(()=>ws.terminate(),45000);};
    ws.on("open",()=>{
      if(this.socket!==ws)return ws.terminate();
      this.error=undefined;this.failures=0;heartbeat();
      const remote=createServer();
      this.serve(remote);
      const mux=performServerHandshake(createWebSocketStream(ws));
      mux.on("error",()=>ws.terminate());
      ws.once("close",()=>mux.destroy());
      mux.on("stream",stream=>{
        stream.on("error",()=>stream.destroy());
        stream.respond();
        remote.emit("connection",stream);
      });
    });
    ws.on("ping",heartbeat);
    ws.on("error",e=>{
      if(ws!==this.socket)return;
      authFailed=e.message.includes("401");
      this.error=authFailed?"服务器 Key 验证失败":"中继连接失败，将自动重试 · "+safeError(e);
    });
    ws.on("close",()=>{
      clearTimeout(watch);
      if(ws===this.socket&&!authFailed)this.retry=setTimeout(()=>void this.start(),Math.min(15000,1000*2**this.failures++));
    });
  }
}
