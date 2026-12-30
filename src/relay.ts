import { createServer } from "node:https";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type ClientHttp2Session } from "node:http2";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";
import { createWebSocketStream, WebSocketServer, type WebSocket } from "ws";

// One HTTP/2 stream per HTTP/1 request or WebSocket. The only upstream is the
// authenticated Desk connection, never a URL or port supplied by the browser.
const mime:Record<string,string>={js:"application/javascript",mjs:"text/javascript",css:"text/css",svg:"image/svg+xml",woff2:"font/woff2"};
const assetsRoot=new URL("../frontend/dist/",import.meta.url);
const clients = new Map<string,ClientHttp2Session>();
function forward(req:IncomingMessage,res?:ServerResponse,socket?:Duplex,head?:Buffer){
  const id=/^\/d\/([a-f0-9]{32})\//.exec(req.url||"")?.[1];
  const session=id&&clients.get(id);
  const fail=()=>{
    if(socket)socket.destroy();
    else if(res?.headersSent)res.destroy();
    else res?.writeHead(id?503:404,{"Content-Type":"application/json","Cache-Control":"no-store"}).end(JSON.stringify({error:"电脑未连接，请稍后重试"}));
  };
  // Serve the shell and hashed assets locally. A different build always falls through to Desk.
  const page=req.method==="GET"&&new RegExp(`^/d/${id}/?(?:\\?.*)?$`).test(req.url||"");
  const asset=req.method==="GET"&&/^\/d\/[a-f0-9]{32}\/assets\/([\w.-]+\.(js|mjs|css|svg|woff2))$/.exec(req.url!);
  if((asset||page)&&res){
    const file=asset?new URL("assets/"+asset[1],assetsRoot):new URL("index.html",assetsRoot);
    if(existsSync(file)){
      res.writeHead(200,{"Content-Type":asset?mime[asset[2]]:"text/html; charset=utf-8","Content-Length":String(statSync(file).size),"Cache-Control":asset?"public, max-age=31536000, immutable":"public, max-age=60, s-maxage=300, stale-while-revalidate=300","X-Content-Type-Options":"nosniff"});
      if(page){res.end(readFileSync(file));return;}
      createReadStream(file).on("error",fail).pipe(res);return;
    }
  }
  if(!session||session.destroyed||session.closed)return fail();
  const headers:IncomingMessage['headers']={...req.headers,connection:socket?"Upgrade":"close"};
  // Do not forward credentials for other computers on this origin.
  headers.cookie=req.headers.cookie?.split(";").map(s=>s.trim()).find(s=>s.startsWith("__Host-pi-"+id+"="))||"";
  for(const key of ["authorization","proxy-authorization","proxy-connection","keep-alive","expect","transfer-encoding","te","trailer"])delete headers[key];
  if(!socket)delete headers.upgrade;
  const stream=session.request({":method":"POST"},{endStream:false});
  stream.on("error",fail);
  const upstream=request({method:req.method,path:req.url,headers,createConnection:()=>stream},reply=>{
    if(!res)return reply.destroy();
    const fields={...reply.headers};
    delete fields.connection;
    delete fields["transfer-encoding"];
    reply.on("error",fail);
    res.writeHead(reply.statusCode!,fields);
    reply.pipe(res);
  });
  upstream.on("error",fail);
  res?.on("close",()=>upstream.destroy());
  if(socket){
    socket.on("error",()=>stream.destroy()).on("close",()=>stream.destroy());
    upstream.on("upgrade",(reply,peer,extra)=>{
      socket.write("HTTP/1.1 101 Switching Protocols\r\n"+Object.entries(reply.headers).map(([k,v])=>k+": "+v+"\r\n").join("")+"\r\n");
      if(extra.length)socket.write(extra);
      if(head?.length)peer.write(head);
      peer.on("error",fail).on("close",()=>socket.destroy());
      socket.pipe(peer).pipe(socket);
    });
  }
  req.pipe(upstream);
}
function attach(id:string,ws:WebSocket){
  const session=connect("http://desk",{createConnection:()=>createWebSocketStream(ws)});
  clients.set(id,session);
  let missed=0;
  const timer=setInterval(()=>{if(missed++>=3)return ws.terminate();ws.ping();},15000);
  ws.on("pong",()=>{missed=0;});
  session.on("error",()=>ws.terminate()).on("close",()=>ws.terminate());
  ws.on("error",()=>ws.terminate()).on("close",()=>{
    clearInterval(timer);if(clients.get(id)===session)clients.delete(id);session.destroy();
  });
}

const key=Buffer.from(process.env.PI_RELAY_KEY||"");
if(key.length<24)throw Error("Set PI_RELAY_KEY (at least 24 bytes)");
const server=createServer({cert:readFileSync(process.env.PI_RELAY_CERT!),key:readFileSync(process.env.PI_RELAY_TLS_KEY!)},forward);
const sockets=new WebSocketServer({noServer:true,maxPayload:4*1024*1024,
  perMessageDeflate:{serverNoContextTakeover:true,clientNoContextTakeover:true}});
server.on("upgrade",(req,socket,head)=>{
  if(req.url?.startsWith("/d/"))return forward(req,undefined,socket,head);
  const id=/^\/connect\/([a-f0-9]{32})$/.exec(req.url||"")?.[1];
  const auth=Buffer.from(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]||"");
  if(!id||req.headers.origin||auth.length!==key.length||!timingSafeEqual(auth,key)){
    socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");return;
  }
  clients.get(id)?.destroy();
  clients.delete(id);
  sockets.handleUpgrade(req,socket,head,ws=>attach(id,ws));
});
server.listen(Number(process.env.PORT||58080),process.env.HOST||"0.0.0.0",()=>console.log("Pi Desk relay ready"));
