import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, mkdir, writeFile, readFile, access, appendFile, unlink, stat, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { createServer, request as httpRequest, IncomingMessage, ServerResponse } from "node:http";
import { WebSocket } from "ws";
import { checkTerminal } from "../scripts/check-terminal.mjs";
import { connect, Socket } from "node:net";

async function stopChild(child:ReturnType<typeof spawn>){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=once(child,"exit"),timer=setTimeout(()=>child.kill("SIGKILL"),5000);
  child.kill();try{await exited;}finally{clearTimeout(timer);}
}

const launchUrlPattern = /http:\/\/127\.0\.0\.1:\d+\/\?secret=\S+(?=\r?\n)/;
async function signIn(launchUrl: string) {
  const response = await fetch(launchUrl, { redirect: "manual" });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/");
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  return { origin: new URL(launchUrl).origin, cookie, fetch: (target: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Cookie", cookie);
    return fetch(target, { ...init, headers });
  } };
}

test("CLI: help, version and invalid commands do not create user state",async()=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-cli-"))),desk=join(temp,"desk"),run=promisify(execFile);
  const options={env:{...process.env,PI_DESK_DIR:desk,PI_CODING_AGENT_DIR:join(temp,"agent")},timeout:30000,windowsHide:true};
  const pkg=JSON.parse(await readFile("package.json","utf8"));
  assert.equal((await run(process.execPath,[resolve("dist/server.js"),"--version"],options)).stdout.trim(),pkg.version);
  const help = (await run(process.execPath,[resolve("dist/server.js"),"web","--help"],options)).stdout;
  assert.match(help,/Usage: pi-desk \[web\]/);
  assert.match(help,/--secret <value>/);
  for(const args of [["unknown"],["web","--unknown"],["web","--host=invalid/address"],["web","--port"],["web","--port=bad"],["web","--port=65536"],["--public-url=https://desk.fixture.test"],["--secret"],["--secret="]])await assert.rejects(run(process.execPath,[resolve("dist/server.js"),...args],options));
  await assert.rejects(access(desk));
});

test("LAN login uses the bound address and rejects unrelated Host and Origin headers", async t => {
  const ip = Object.values(networkInterfaces()).flat().find(iface => iface?.family === "IPv4" && !iface.internal)?.address ?? "127.0.0.1";
  for (const host of ["0.0.0.0", ip]) await t.test(host === ip ? "specific interface" : "all interfaces", async t => {
    const temp = await mkdtemp(join(tmpdir(), "pi-desk-lan-"));
    const child = spawn(process.execPath, [resolve("dist/server.js"), "--host", host, "--port", "0", "--no-open"], {
      windowsHide: true, env: { ...process.env, PI_DESK_DIR: join(temp, "desk"), PI_CODING_AGENT_DIR: join(temp, "agent"), PI_CODING_AGENT_SESSION_DIR: join(temp, "sessions") }, stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => stopChild(child));
    const { createInterface } = await import("node:readline");
    const output = createInterface({ input: child.stdout, signal: AbortSignal.timeout(20000) });
    const label = host === "0.0.0.0" && ip !== "127.0.0.1" ? "Pi Desk (LAN) " : "Pi Desk ";
    let link = "";
    for await (const line of output) if (line.startsWith(label + "http://" + ip + ":")) { link = line.slice(label.length); break; }
    assert.ok(link, "expected a login link for the interface address");
    const { origin, cookie, fetch: signedIn } = await signIn(link);
    assert.equal((await fetch(origin + "/api/state")).status, 401);
    assert.equal((await signedIn(origin + "/api/state", { headers: { Origin: origin } })).status, 200);
    assert.equal((await signedIn(origin + "/api/state", { headers: { Origin: "http://unconfigured.test" } })).status, 403);
    const status = await new Promise((resolve, reject) => httpRequest(origin + "/api/state", { headers: { Host: "unconfigured.test:" + new URL(origin).port, Cookie: cookie } },
      res => { res.resume(); resolve(res.statusCode); }).on("error", reject).end());
    assert.equal(status, 403);
    if (host === "0.0.0.0" && ip !== "127.0.0.1") {
      assert.equal((await signedIn("http://127.0.0.1:" + new URL(origin).port + "/api/state")).status, 401, "a LAN cookie is scoped to its origin");
    }
  });
});

test("SSE: ended, disconnected and slow responses stop events and heartbeats",async t=>{
  const {api}=await import("./api.ts");
  for(const reason of ["overflow","heartbeat overflow","ended","destroyed","close","finish","error","initial overflow"])await t.test(reason,async t=>{
    t.mock.timers.enable({apis:["setInterval"]});
    const req=new IncomingMessage(new Socket());req.method="GET";const res=new ServerResponse(req);
    let buffered=reason==="initial overflow"?2*1024*1024+1:0;
    Object.defineProperty(res,"writableLength",{get:()=>buffered});
    const runtime={store:{state:{sessions:[]}},requests:new Map(),listeners:new Set<(event:unknown)=>void>()} as unknown as import("./runtime.ts").Runtime;
    t.after(()=>{req.emit("close");res.destroy();});
    const writes=t.mock.method(res,"write");
    await api(runtime,req,res,new URL("http://127.0.0.1/api/events"));
    const send=[...runtime.listeners][0];
    if(send){const count=writes.mock.callCount();t.mock.timers.tick(15000);assert.equal(writes.mock.callCount(),count+1,"open response sends heartbeats");}
    if(reason==="overflow"){buffered=2*1024*1024+1;send({type:"event"});assert.equal(res.writableEnded,true);}
    else if(reason==="heartbeat overflow"){buffered=2*1024*1024+1;t.mock.timers.tick(15000);assert.equal(res.writableEnded,true);}
    else if(reason==="ended")res.end();
    else if(reason==="destroyed")res.destroy();
    else if(reason==="close")res.emit("close");
    else if(reason==="finish")res.emit("finish");
    else if(reason==="error"){assert.doesNotThrow(()=>res.emit("error",Error("connection reset")));assert.equal(res.destroyed,true);}
    if(reason==="ended"||reason==="destroyed")send({type:"event"});
    assert.equal(runtime.listeners.size,0,"finished response must unsubscribe immediately");
    buffered=0;const count=writes.mock.callCount();send?.({type:"event"});t.mock.timers.tick(15000);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(writes.mock.callCount(),count,"late events and heartbeat must not write after cleanup");
  });
});

test("SSE: only subscribed conversations send bodies; background status and notifications remain global",async t=>{
  const {api}=await import("./api.ts");
  for(const query of ["","?sessionId=active&sessionId=child","?sessionId="])await t.test(query||"legacy all sessions",async t=>{
    const req=new IncomingMessage(new Socket());req.method="GET";const res=new ServerResponse(req);
    const runtime={store:{state:{sessions:[]}},requests:new Map(),listeners:new Set<(event:import("./types.ts").ServerEvent)=>void>()} as unknown as import("./runtime.ts").Runtime;
    t.after(()=>res.emit("close"));const writes=t.mock.method(res,"write");
    await api(runtime,req,res,new URL("http://127.0.0.1/api/events"+query));
    const send=[...runtime.listeners][0];
    for(const id of ["active","child","background"])for(const type of ["event","snapshot","widget","status"]){
      const before=writes.mock.callCount();let serialized=false;
      send({type,sessionId:id,data:{toJSON(){serialized=true;return {type:"message_update"};}}});
      const expected=!query||query.includes("active")&&id!=="background";
      assert.equal(writes.mock.callCount()-before,expected?1:0);assert.equal(serialized,expected,"discard background bodies before JSON serialization");
    }
    for(const type of ["state","record","trace","notice","ui","ui_done","subagent_progress"]){
      const before=writes.mock.callCount();send({type,sessionId:"background",data:{type:"settled"}});
      assert.equal(writes.mock.callCount(),before+1,`${type} remains available for background tasks`);
    }
  });
});

test("delta SSE: restore snapshots and streamed blocks, reset on edits and reconnect",async t=>{
  const {api,json}=await import("./api.ts");
  const sources:any[]=[];
  const saved=Object.fromEntries(["localStorage","EventSource"].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  Object.defineProperty(globalThis,"EventSource",{configurable:true,value:class {constructor(publicURL:string){sources.push(this);this.url=publicURL;}url:string;close(){}}});
  const {useApp,connect}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  useApp.setState({state:undefined,activeId:"main",subagentId:"child",snapshot:undefined,subagentSnapshot:undefined,loadModels:async()=>{}});
  const disconnect=connect(),source=sources[0];
  t.after(()=>{
    disconnect();
    useApp.setState({...original,snapshot:original.snapshot,subagentSnapshot:original.subagentSnapshot});
    for(const key of Object.keys(saved)){if(saved[key])Object.defineProperty(globalThis,key,saved[key]!);else Reflect.deleteProperty(globalThis,key);}
  });
  const req=new IncomingMessage(new Socket());req.method="GET";
  const runtime={store:{state:{sessions:[]}},requests:new Map(),listeners:new Set()} as unknown as import("./runtime.ts").Runtime;
  const open=async()=>{
    const res=new ServerResponse(req),writes=t.mock.method(res,"write",()=>true);
    t.after(()=>res.emit("close"));
    await api(runtime,req,res,new URL(source.url,"http://localhost"));
    const send=[...runtime.listeners].at(-1)!;
    return (data:unknown,sessionId="main",type="snapshot")=>{
      send({type,sessionId,data});
      const wire=String(writes.mock.calls.at(-1)!.arguments[0]).slice(6);
      assert.ok(!wire.includes('"cost"'));
      source.onmessage({data:wire});
      return JSON.parse(wire);
    };
  };
  const send=await open();
  const row={role:"user",content:"past",entryId:"one",timestamp:1,usage:{cost:{total:1}}};
  const full={record:{id:"main"},transcript:{version:"v1",length:1},messages:[row],stats:{cost:1}};
  let body="";
  for(let i=0;i<2;i++)json({writeHead(){},end(s:string){body=s;}} as ServerResponse,full);
  assert.deepEqual(JSON.parse(body).messages[0].usage,{});
  assert.equal(send(full).offset,undefined);
  const first=useApp.getState().snapshot!.messages;
  assert.equal(send(full,"child").offset,undefined);
  const update=(kind:"text"|"thinking",value:string,delta:string,id="main")=>{
    const message={role:"assistant",timestamp:2,content:[{type:kind,[kind]:value}],usage:{cost:2}};
    return send({type:"message_update",message,assistantMessageEvent:{type:kind+"_delta",contentIndex:0,delta,partial:message}},id,"event").data;
  };
  for(const kind of ["thinking","text"] as const){
    assert.ok(update(kind,"a","a").message);
    assert.ok(update(kind,"x","x","child").message);
    assert.equal(update(kind,"ab","b").message,undefined);
    assert.equal(update(kind,"xy","y","child").message,undefined);
    assert.equal((useApp.getState().snapshot!.messages.at(-1)!.content[0] as any)[kind],"ab");
    assert.equal((useApp.getState().subagentSnapshot!.messages.at(-1)!.content[0] as any)[kind],"xy");
    assert.equal(update(kind,"abcd","c").assistantMessageEvent.delta,"cd","Pi may already include a later chunk");
    assert.equal(update(kind,"abcd","d").assistantMessageEvent.delta,"");
    assert.equal((useApp.getState().snapshot!.messages.at(-1)!.content[0] as any)[kind],"abcd");
    assert.ok(update(kind,"replacement","t").message,"a rewritten block must be sent in full");
  }
  const tail={role:"assistant",timestamp:2,content:"partial"};
  assert.deepEqual(send({...full,messages:[row,tail]}).data.messages,[tail]);
  const done={...full,transcript:{version:"v1",length:2},messages:[row,{...tail,entryId:"two",content:"done"}]};
  assert.equal(send(done).offset,1);
  const next=useApp.getState().snapshot!.messages;
  assert.equal(next[0],first[0]);assert.equal(next.length,2);assert.equal(next[1].content,"done");
  assert.deepEqual(send(done).data.messages,[]);
  assert.equal(useApp.getState().snapshot!.messages,next,"a stats-only snapshot keeps the entire transcript");
  const edit={...full,transcript:{version:"v2",length:1},messages:[{...row,content:"edit"}]};
  assert.equal(send(edit).offset,undefined);
  assert.equal(useApp.getState().snapshot!.messages[0].content,"edit");
  source.onerror();source.onopen();
  assert.equal((await open())(edit).offset,undefined,"each connection starts with a full snapshot");
  assert.equal(useApp.getState().error,"");
});

test("web subscriptions: switching sessions, opening children, reconnecting and cleanup",async()=>{
  const saved=Object.fromEntries(["localStorage","EventSource"].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const sources:any[]=[];
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  Object.defineProperty(globalThis,"EventSource",{configurable:true,value:class {closed=false;url:string;constructor(url:string){this.url=url;sources.push(this);}close(){this.closed=true;}}});
  const {useApp,connect}=await import("../frontend/src/web/store.ts"),original=useApp.getState();let disconnect=()=>{};
  try{
    useApp.setState({activeId:"active",subagentId:"",loadModels:async()=>{}});disconnect=connect();
    const ids=(source:any)=>new URL(source.url,"http://localhost").searchParams.getAll("sessionId").filter(Boolean);
    assert.deepEqual(ids(sources[0]),["active"]);
    useApp.setState({error:"unrelated update"});assert.equal(sources.length,1);
    useApp.setState({subagentId:"child"});assert.equal(sources[0].closed,true);assert.deepEqual(ids(sources[1]),["active","child"]);
    useApp.setState({activeId:"next",subagentId:""});assert.equal(sources[1].closed,true);assert.deepEqual(ids(sources[2]),["next"]);
    sources[2].onopen();assert.equal(useApp.getState().connected,true);
    sources[0].onerror();sources[0].onmessage({data:JSON.stringify({type:"notice",data:{message:"stale"}})});
    assert.equal(useApp.getState().connected,true);assert.equal(useApp.getState().error,"unrelated update");
    sources[2].onerror();assert.equal(useApp.getState().connected,false);sources[2].onopen();assert.equal(useApp.getState().connected,true);
    sources[2].onmessage({data:JSON.stringify({type:"notice",sessionId:"background",data:{message:"background notice"}})});
    assert.equal(useApp.getState().error,"background notice");
    disconnect();assert.equal(sources[2].closed,true);useApp.setState({activeId:"after cleanup"});assert.equal(sources.length,3);
    useApp.setState({browserRequest:undefined});useApp.getState().receive({type:"browser",sessionId:"after cleanup",data:{id:"managed-tab"}});assert.deepEqual(useApp.getState().browserRequest,{id:"managed-tab",version:1});
    useApp.getState().receive({type:"browser",sessionId:"background",data:{id:"other-tab"}});assert.equal(useApp.getState().browserRequest?.id,"managed-tab");
    useApp.getState().receive({type:"browser",sessionId:"after cleanup",data:{id:"managed-tab"}});assert.equal(useApp.getState().browserRequest?.version,1,"a repeated read keeps the current panel");
    useApp.setState({state:{...original.state,sessions:[{id:"child",parentId:"after cleanup"},{id:"nested",parentId:"child"}]} as any});
    useApp.getState().receive({type:"browser",sessionId:"nested",data:{id:"nested-tab"}});
    assert.equal(useApp.getState().browserRequest?.id,"nested-tab");
    useApp.setState({activeId:"background"});assert.equal(useApp.getState().browserRequest,undefined);
  }finally{
    disconnect();useApp.setState(original);
    for(const key of Object.keys(saved)){if(saved[key])Object.defineProperty(globalThis,key,saved[key]!);else Reflect.deleteProperty(globalThis,key);}
  }
});

test("web streaming: coalesce updates, flush final messages and discard pending refreshes on switch",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  t.mock.timers.enable({apis:["setTimeout"]});let notifications=0;
  useApp.setState({activeId:"stream",snapshot:{messages:[],execution:{runningTools:[]}} as any});
  const unsubscribe=useApp.subscribe(()=>notifications++);
  try{
    const update=(type:string,text:string)=>useApp.getState().receive({type:"event",sessionId:"stream",data:{type,message:{role:"assistant",timestamp:1,content:text}}});
    for(let i=0;i<100;i++)update("message_update",String(i));
    assert.equal(notifications,0);assert.equal(useApp.getState().snapshot!.messages.at(-1)!.content,"99");
    t.mock.timers.tick(31);assert.equal(notifications,0);t.mock.timers.tick(1);assert.equal(notifications,1);
    update("message_update","pending");update("message_end","complete");assert.equal(notifications,2);
    t.mock.timers.tick(32);assert.equal(notifications,2,"message end cancels delayed duplicate notifications");
    assert.equal(useApp.getState().snapshot!.messages.at(-1)!.content,"complete");assert.equal(useApp.getState().snapshot!.execution!.streaming,undefined);
    update("message_update","old session");useApp.setState({activeId:"next",snapshot:undefined});assert.equal(notifications,3);
    t.mock.timers.tick(32);assert.equal(notifications,3);assert.equal(useApp.getState().snapshot,undefined);
  }finally{unsubscribe();useApp.setState(original);if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");}
});

test("web native synchronization: late HTTP snapshots cannot replace newer pushed messages",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState(),record={id:"native",workspaceId:"project"},state={sessions:[record],workspaces:[{id:"project"}]};
  const old={record,messages:[{role:"user",content:"old"}]},latest={record,messages:[{role:"user",content:"native continuation"}]};
  let finish!:(response:Response)=>void;
  t.mock.method(globalThis,"fetch",async(url:unknown)=>String(url)==="/api/sessions/native"?new Promise<Response>(resolve=>finish=resolve):new Response(JSON.stringify(String(url)==="/api/state"?state:{})));
  try{for(const action of ["refresh","select"] as const){
    useApp.setState({state:state as any,activeId:"native",snapshot:old as any,loading:false});finish=undefined!;
    const pending=action==="refresh"?useApp.getState().refresh():useApp.getState().select("native");
    while(!finish)await new Promise(resolve=>setImmediate(resolve));
    useApp.getState().receive({type:"snapshot",sessionId:"native",data:latest});finish(new Response(JSON.stringify(old)));await pending;
    assert.deepEqual(useApp.getState().snapshot,latest,`${action} must retain the newer native continuation`);
  }
    finish=undefined!;const pending=useApp.getState().select("native");useApp.getState().receive({type:"event",sessionId:"native",data:{type:"session_info_changed",name:"native"}});while(!finish)await new Promise(resolve=>setImmediate(resolve));finish(new Response(JSON.stringify(old)));await pending;
    assert.deepEqual(useApp.getState().snapshot,old,"setup events before the first snapshot must not cancel initial loading");
  }finally{useApp.setState(original);if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");}
});

test("web history: reuse the preview, keep recent turns and evict older long conversations",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  t.after(()=>{
    useApp.setState({...original,snapshot:original.snapshot,history:original.history});
    if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");
  });
  const sessions=["one","two","three","four"].map(id=>({id,workspaceId:"project"}));
  const messages=Array(2000).fill({role:"user",content:"saved"});
  useApp.setState({state:{sessions,workspaces:[]} as any,loadModels:async()=>{},activeId:"",snapshot:undefined});
  for(const record of sessions)useApp.setState({activeId:record.id,snapshot:{record,messages,transcript:{version:record.id,length:2000}} as any});
  const previews:string[]=[];
  t.mock.method(globalThis,"fetch",async(url:unknown,options:RequestInit)=>{
    const id=useApp.getState().activeId,transcript={version:id,length:2000};
    if(String(url).endsWith("?history=preview")){previews.push(id);return Response.json({messages,transcript});}
    assert.equal(new Headers(options.headers).get("X-Pi-Desk-Transcript"),id+":2000");
    return Response.json({record:{id},messages:[],offset:2000,transcript});
  });
  await useApp.getState().select("two");
  assert.equal(useApp.getState().snapshot?.messages,messages);
  await useApp.getState().select("one");
  assert.deepEqual(previews,["one"]);
  assert.equal(useApp.getState().snapshot?.messages.length,2000);
  assert.equal(useApp.getState().error,"");
});

test("rapid web session switches cancel stale loads and isolate the current timeout",{timeout:5000},async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  const a={id:"rapid-a",workspaceId:"project"},b={id:"rapid-b",workspaceId:"project"};
  const history=[{role:"user",content:"saved history"}],state={sessions:[a,b],workspaces:[{id:"project"}]};
  const requests:{path:string;signal:AbortSignal;resolve:(value:Response)=>void;reject:(reason:Error)=>void}[]=[];
  const response=(value:unknown)=>new Response(JSON.stringify(value));
  const timeout=()=>new DOMException("signal timed out","TimeoutError");
  t.mock.method(globalThis,"fetch",async(url:unknown,options:RequestInit)=>{
    const path=String(url);
    if(path.endsWith("?history=preview"))return response({messages:history});
    return new Promise<Response>((resolve,reject)=>requests.push({path,signal:options.signal!,resolve,reject}));
  });
  const waitForRequests=async(count:number)=>{while(requests.length<count)await new Promise(resolve=>setImmediate(resolve));};
  try{
    useApp.setState({state:state as any,activeId:a.id,workspaceId:"project",snapshot:undefined,history:undefined,loading:false});
    const first=useApp.getState().select(a.id);await waitForRequests(2);
    const skipped=useApp.getState().select(b.id),current=useApp.getState().select(a.id);
    assert.ok(requests.every(request=>request.signal.aborted),"superseded snapshot and catalog are cancelled");
    requests[0].reject(timeout());requests[1].reject(timeout());await Promise.all([first,skipped]);
    assert.equal(useApp.getState().loading,true,"the first A must not clear loading for the second A");
    assert.deepEqual(useApp.getState().history,history);assert.equal(useApp.getState().error,"");
    await waitForRequests(4);assert.equal(requests.some(request=>request.path.includes(b.id)),false);
    requests[2].resolve(response({models:[]}));requests[3].reject(timeout());await current;
    assert.equal(useApp.getState().loading,false);assert.match(useApp.getState().error,/会话加载超时/);assert.deepEqual(useApp.getState().history,history);
    useApp.getState().receive({type:"state",data:state});assert.equal(useApp.getState().loading,false,"state broadcasts must not restart a failed selection");
    t.mock.timers.enable({apis:["setTimeout"]});
    const retry=useApp.getState().select(a.id);t.mock.timers.tick(1);await Promise.resolve();
    assert.equal(requests.length,6,"cached history bypasses the delay for cold SDK loads");
    requests[4].resolve(response({models:[]}));requests[5].resolve(response({record:a,messages:history}));await retry;
    assert.equal(useApp.getState().error,"");assert.equal(useApp.getState().loading,false);assert.deepEqual(useApp.getState().snapshot?.messages,history);
  }finally{useApp.setState(original);if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");}
});

test("web configuration: parallel catalog, cached capabilities and stale HTTP responses",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  const record={id:"cold",workspaceId:"project",model:"mock/old",thinking:"off"},state={sessions:[record],workspaces:[{id:"project"}]},old={record,model:"mock/old",thinking:"off",thinkingLevels:["off"],messages:[{role:"user",content:"keep this history"}]};
  let finish!:(response:Response)=>void;let failCatalog=false,catalogCalls=0;
  const catalog={models:[{id:"new",provider:"mock",thinkingLevels:["off","high"]}]};
  t.mock.method(globalThis,"fetch",async(url:unknown)=>{const path=String(url);if(path.startsWith("/api/models")){catalogCalls++;return new Response(JSON.stringify(failCatalog?{error:"catalog fixture failed"}:catalog),{status:failCatalog?503:200});}if(path==="/api/sessions/cold")return new Promise<Response>(resolve=>finish=resolve);return new Response(JSON.stringify(path==="/api/state"?state:null));});
  try{
    useApp.setState({state:state as any,activeId:"cold",workspaceId:"project",snapshot:undefined,configuration:undefined,loading:false});
    const selection=useApp.getState().select("cold");while(!finish||useApp.getState().modelsLoading)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(catalogCalls,1);assert.deepEqual(useApp.getState().catalog,catalog,"capabilities load while the SDK snapshot is blocked");assert.equal(useApp.getState().snapshot,undefined);
    const config={model:"mock/new",thinking:"high",thinkingLevels:["off","high"],systemPrompt:"new prompt",stats:{contextUsage:{contextWindow:65536}}};useApp.getState().receive({type:"configuration",sessionId:"cold",data:config});finish(new Response(JSON.stringify(old)));await selection;
    assert.equal(useApp.getState().snapshot?.systemPrompt,"new prompt");assert.equal(useApp.getState().snapshot?.stats.contextUsage?.contextWindow,65536);
    assert.equal(useApp.getState().configuration?.thinking,"high","cold configuration survives an older first snapshot");assert.deepEqual(useApp.getState().snapshot?.messages,old.messages);
    finish=undefined!;const refresh=useApp.getState().refresh();while(!finish)await new Promise(resolve=>setImmediate(resolve));useApp.getState().receive({type:"configuration",sessionId:"cold",data:config});finish(new Response(JSON.stringify(old)));await refresh;
    assert.equal(useApp.getState().snapshot?.model,"mock/new");assert.equal(useApp.getState().snapshot?.thinking,"high");assert.deepEqual(useApp.getState().snapshot?.messages,old.messages);
    failCatalog=true;await assert.rejects(useApp.getState().loadModels(),/catalog fixture failed/);assert.equal(useApp.getState().modelsLoading,false);assert.match(useApp.getState().modelsError,/catalog fixture failed/);assert.deepEqual(useApp.getState().catalog,catalog,"refresh failures retain cached capabilities");
    failCatalog=false;await useApp.getState().loadModels();assert.equal(useApp.getState().modelsError,"");
  }finally{useApp.setState(original);if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");}
});

test("web retries: traces update parent and child status independently and clear on recovery or stop",async()=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  useApp.setState({activeId:"parent",subagentId:"child",snapshot:{messages:[],execution:{runningTools:[]}} as any,subagentSnapshot:{messages:[],execution:{runningTools:[]}} as any});
  const trace=(sessionId:string,type:string,data:unknown={})=>{const entry={id:`${sessionId}/${type}`,sessionId,runId:"run",type,label:type,at:new Date().toISOString(),data};useApp.getState().receive({type:"trace",sessionId,data:entry});return entry;};
  try{
    const retry=trace("parent","auto_retry_start",{attempt:1,maxAttempts:3,delayMs:2000,errorMessage:"fetch failed"});
    assert.deepEqual(useApp.getState().snapshot?.execution?.retry,retry);
    const childRetry=trace("child","auto_retry_start",{attempt:2,maxAttempts:3,delayMs:4000,errorMessage:"503 unavailable"});
    trace("background","auto_retry_start");assert.deepEqual(useApp.getState().snapshot?.execution?.retry,retry);assert.deepEqual(useApp.getState().subagentSnapshot?.execution?.retry,childRetry);
    trace("parent","auto_retry_end",{success:true});assert.equal(useApp.getState().snapshot?.execution?.retry,undefined);assert.deepEqual(useApp.getState().subagentSnapshot?.execution?.retry,childRetry);
    useApp.getState().receive({type:"event",sessionId:"child",data:{type:"agent_settled"}});assert.equal(useApp.getState().subagentSnapshot?.execution?.retry,undefined);
    trace("parent","auto_retry_start",retry.data);trace("parent","auto_retry_end",{success:false});assert.equal(useApp.getState().snapshot?.execution?.retry,undefined);
    trace("parent","auto_retry_start",retry.data);trace("parent","run_start");assert.equal(useApp.getState().snapshot?.execution?.retry,undefined);
  }finally{useApp.setState(original);if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");}
});

test("settings errors: refresh failures reach the caller and OAuth errors stay in their dialog",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem(){},removeItem(){}}});
  const {useApp}=await import("../frontend/src/web/store.ts"),original=useApp.getState();
  t.mock.method(globalThis,"fetch",async()=>new Response(JSON.stringify({error:"settings operation failed"}),{status:500}));
  try{
    useApp.setState({error:"existing conversation error",auth:undefined});
    await assert.rejects(useApp.getState().loadModels(true),/settings operation failed/);
    await assert.rejects(useApp.getState().refresh(),/settings operation failed/);
    useApp.getState().receive({type:"auth",data:{provider:"openai",status:"error",message:"OAuth state mismatch"}});
    assert.equal(useApp.getState().auth?.message,"OAuth state mismatch");
    assert.equal(useApp.getState().error,"existing conversation error","settings must not overwrite unrelated conversation feedback");
  }finally{useApp.setState(original);if(saved)Object.defineProperty(globalThis,"localStorage",saved);else Reflect.deleteProperty(globalThis,"localStorage");}
});

test("progress snapshots: skip unwatched sessions, retain watched parents and recheck disconnections",async t=>{
  const {Runtime}=await import("./runtime.ts");t.mock.timers.enable({apis:["setTimeout"]});
  const records={parent:{},child:{parentId:"parent"},background:{}};
  const watched=Object.assign(()=>{}, {sessions:new Set(["parent"])}),live=new Map(Object.keys(records).map(id=>[id,{}]));
  const runtime=Object.assign(Object.create(Runtime.prototype),{live,listeners:new Set([watched]),store:{record:(id:keyof typeof records)=>records[id]},closing:false,snapshot:async(id:string)=>({id}),emit:()=>{}});
  const snapshots=t.mock.method(runtime,"snapshot");
  runtime.progress("background");assert.equal((live.get("background") as any).progressTimer,undefined);
  runtime.progress("child");runtime.progress("child");t.mock.timers.tick(100);await Promise.resolve();
  assert.deepEqual(snapshots.mock.calls.map(call=>call.arguments[0]),["parent"],"child progress refreshes its watched parent's aggregate once");
  runtime.progress("parent");runtime.listeners.delete(watched);t.mock.timers.tick(100);await Promise.resolve();assert.equal(snapshots.mock.callCount(),1);
  runtime.listeners.add(()=>{});runtime.progress("background");t.mock.timers.tick(100);await Promise.resolve();assert.equal(snapshots.mock.callCount(),2,"legacy unfiltered clients retain full progress");
});

test("OpenAI OAuth: production login persists and reuses the installation UUID",{timeout:45000},async t=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-oauth-device-"))),agent=join(temp,"agent");await mkdir(agent);
  await writeFile(join(agent,"settings.json"),JSON.stringify({retry:{enabled:false}}));
  let child:ReturnType<typeof spawn>|undefined,streamAbort:AbortController|undefined,deviceId="";
  t.after(async()=>{streamAbort?.abort();if(child)await stopChild(child);});
  for(let attempt=0;attempt<2;attempt++){
    child=spawn(process.execPath,[resolve("dist/server.js"),"--port","0","--no-open"],{windowsHide:true,env:{...process.env,PI_CODING_AGENT_DIR:agent,PI_DESK_DIR:join(temp,"desk"),PI_OAUTH_CALLBACK_HOST:"127.0.0.1"},stdio:["ignore","pipe","pipe"]});
    const server=child;let output="",errors="";server.stderr!.on("data",chunk=>errors+=chunk);
    const launchUrl=await new Promise<string>((ok,fail)=>{const timer=setTimeout(()=>fail(Error(errors||"OAuth fixture startup timed out")),15000);server.stdout!.on("data",chunk=>{output+=chunk;const match=launchUrlPattern.exec(output);if(match){clearTimeout(timer);ok(match[0]);}});server.once("exit",code=>{clearTimeout(timer);fail(Error(`server exit ${code}: ${errors}`));});});
    const {origin, fetch: authenticatedFetch}=await signIn(launchUrl);
    streamAbort=new AbortController();const response=await authenticatedFetch(origin+"/api/events",{signal:AbortSignal.any([streamAbort.signal,AbortSignal.timeout(15000)])}),reader=response.body!.getReader(),decoder=new TextDecoder();let buffer="";
    const next=async(type:string):Promise<any>=>{for(;;){const end=buffer.indexOf("\n\n");if(end>=0){const block=buffer.slice(0,end);buffer=buffer.slice(end+2);if(!block.startsWith("data: "))continue;const event=JSON.parse(block.slice(6));if(event.type===type)return event.data;if(event.type==="notice"&&event.data.type==="error")throw Error(event.data.message);continue;}const chunk=await reader.read();assert.equal(chunk.done,false,"OAuth event stream ended early");buffer+=decoder.decode(chunk.value,{stream:true});}};
    const post=async(path:string,data:unknown)=>{const response=await authenticatedFetch(origin+"/api"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});assert.equal(response.status,200);return response.json();};
    assert.equal((await post("/models",{provider:"openai",operation:"oauth"})).started,true);
    const auth=await next("auth"),url=new URL(auth.url),settings=JSON.parse(await readFile(join(agent,"settings.json"),"utf8"));
    assert.match(settings.deviceId,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.equal(url.hostname,"auth.openai.com");assert.equal(url.searchParams.get("ext_agent_host_id"),`urn:uuid:${settings.deviceId}`);assert.equal(url.searchParams.get("agent_name_hint"),"Pi Desk");assert.equal(settings.retry.enabled,false);
    if(deviceId)assert.equal(settings.deviceId,deviceId,"restarting and retrying keeps the same installation identity");deviceId=settings.deviceId;
    const prompt=await next("ui");assert.equal(prompt.url,auth.url);assert.deepEqual(prompt.oauth,{provider:"openai",kind:"manual_code",placeholder:"http://127.0.0.1:1455/auth/callback"});
    if(attempt===0)await post(`/ui/${prompt.id}`,{});else await post("/models",{provider:"openai",operation:"cancel_oauth"});
    const ended=await next("auth");assert.equal(ended.status,attempt===0?"error":"cancelled");assert.match(ended.message,/取消|cancel/i);
    await post("/preferences",{theme:"light"});await next("state"); // Drain through a marker; any duplicate global error notice fails next().
    streamAbort.abort();await reader.cancel().catch(()=>{});await stopChild(server);child=undefined;
  }
});

test("production persistence: acknowledged data survives SIGKILL and an interrupted temporary write",{timeout:60000},async t=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-durability-"))),project=join(temp,"project"),agent=join(temp,"agent"),desk=join(temp,"desk");
  await mkdir(project);await mkdir(agent);
  let requests=0;
  const blocked=Promise.withResolvers<void>();
  let hold=false;
  const titleRequests:any[]=[],releaseTitle=Promise.withResolvers<void>();
  const model=createServer(async(req,res)=>{
    let body="";for await(const chunk of req)body+=chunk;
    if(body.includes("为侧栏生成会话标题")){
      titleRequests.push(JSON.parse(body));
      await releaseTitle.promise;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.end('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"标题： “验证会话持久化”"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    requests++;
    if(hold){blocked.resolve();return;}
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    for(const chunk of [{choices:[{index:0,delta:{role:"assistant",content:"persisted reply"},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:"stop"}]},{choices:[],usage:{prompt_tokens:10,completion_tokens:3,total_tokens:13}}])res.write(`data: ${JSON.stringify({id:"durable",object:"chat.completion.chunk",created:1,model:"mock",...chunk})}\n\n`);
    res.end("data: [DONE]\n\n");});
  model.listen(0,"127.0.0.1");await once(model,"listening");
  await writeFile(join(agent,"models.json"),JSON.stringify({providers:{mock:{api:"openai-completions",baseUrl:`http://127.0.0.1:${(model.address() as {port:number}).port}/v1`,apiKey:"local-fixture",models:[{id:"mock",contextWindow:100000,maxTokens:1000,reasoning:true,compat:{thinkingFormat:"deepseek"}}]}}}));
  await writeFile(join(agent,"settings.json"),JSON.stringify({defaultProvider:"mock",defaultModel:"mock",retry:{enabled:false},compaction:{enabled:false}}));
  const {pathToFileURL}=await import("node:url"),crashPreload=join(temp,"crash-write.mjs");
  await writeFile(crashPreload,`import fs from 'node:fs';import {resolve} from 'node:path';import {syncBuiltinESMExports} from 'node:module';const write=fs.writeFileSync;fs.writeFileSync=function(path,contents,options){if(String(path)===resolve(process.env.PI_DESK_DIR,'state.json.tmp')&&String(contents).includes('interrupted draft fixture')){write(path,String(contents).slice(0,20),options);process.kill(process.pid,'SIGKILL');}return write(path,contents,options);};syncBuiltinESMExports();`);
  let child:ReturnType<typeof spawn>|undefined,origin="",authenticatedFetch:typeof fetch;
  t.after(async()=>{if(child)await stopChild(child);model.close();model.closeAllConnections();});
  const start=async(crash=false)=>{
    child=spawn(process.execPath,[...(crash?["--import",pathToFileURL(crashPreload).href]:[]),resolve("dist/server.js"),"--port","0","--no-open"],{windowsHide:true,env:{...process.env,PI_DESK_DIR:desk,PI_CODING_AGENT_DIR:agent,PI_CODING_AGENT_SESSION_DIR:join(temp,"sessions")},stdio:["ignore","pipe","pipe"]});
    const launchUrl=await new Promise<string>((ok,fail)=>{let output="",errors="";const timer=setTimeout(()=>fail(Error(errors||"startup timeout")),20000);child!.stderr!.on("data",chunk=>errors+=chunk);child!.stdout!.on("data",chunk=>{output+=chunk;const match=launchUrlPattern.exec(output);if(match){clearTimeout(timer);ok(match[0]);}});child!.once("exit",code=>{clearTimeout(timer);fail(Error(`server exit ${code}: ${errors}`));});});
    ({origin,fetch:authenticatedFetch}=await signIn(launchUrl));
  };
  const request=async(path:string,data?:unknown,method=data===undefined?"GET":"POST")=>{
    const response=await authenticatedFetch(origin+"/api"+path,{method,headers:data===undefined?undefined:{"Content-Type":"application/json"},body:data===undefined?undefined:JSON.stringify(data)});
    const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;
  };
  await start();assert.equal((await request("/state")).preferences.maxRetries??3,3);await request("/preferences",{maxRetries:2});
  const workspace=await request("/workspaces",{path:project}),session=await request("/sessions",{workspaceId:workspace.id,mode:"minimal"});
  const prompt=`/sessions/${session.id}/prompt`, original={text:"original durable prompt",clientId:"original"};
  await request(prompt+"?wait=1",original);
  assert.equal((await request(prompt,original)).duplicate,true);
  const provisional=(await request(`/sessions/${session.id}`)).record;
  assert.equal(provisional.status,"idle");
  assert.equal(provisional.title,original.text);
  releaseTitle.resolve();
  for(let i=0;i<100&&(await request(`/sessions/${session.id}`)).record.title===original.text;i++)await new Promise(resolve=>setTimeout(resolve,20));
  const titled=await request(`/sessions/${session.id}`);
  assert.equal(titled.record.title,"验证会话持久化");
  assert.equal(titleRequests.length,1);
  assert.equal(titleRequests[0].tools,undefined);
  assert.equal(titleRequests[0].thinking.type,"disabled");
  assert.equal(titleRequests[0].reasoning_effort,undefined);
  assert.deepEqual(JSON.parse(titleRequests[0].messages.at(-1).content),{request:original.text,reply:"persisted reply"});
  assert.equal(titled.messages.filter((message:any)=>message.role==="assistant").length,1);
  assert.match(await readFile(titled.record.sessionPath,"utf8"),/验证会话持久化/);
  const reply=titled.messages.find((message:any)=>message.role==="assistant");
  await request(`/sessions/${session.id}/message`,{operation:"edit",entryId:reply.entryId,text:"edited durable reply"});
  const image=Buffer.from("durable attachment fixture").toString("base64");
  await request(`/sessions/${session.id}`,{title:"Durable title",pinned:true,draft:"durable unsent draft",draftImages:[{id:"image",name:"draft.png",type:"image",mimeType:"image/png",data:image}]},"PATCH");
  await request(`/workspaces/${workspace.id}`,{pinned:true},"PATCH");
  await request(`/sessions/${session.id}/queue`,{operation:"replace",pending:[{id:"held",text:"durable paused queue",behavior:"followUp",images:[]}]});
  const moved=join(temp,"moved project");
  await rename(project,moved);await writeFile(join(moved,"AGENTS.md"),"REBOUND_PROJECT_CONTEXT");
  const updated=await request(`/workspaces/${workspace.id}`,{path:moved},"PATCH");
  assert.deepEqual(updated,{...workspace,pinned:true,path:moved});
  const reopened=await request(`/sessions/${session.id}`);
  assert.equal(reopened.record.cwd,moved);assert.match(reopened.systemPrompt,/REBOUND_PROJECT_CONTEXT/);
  await assert.rejects(access(project));
  const role=await request("/roles",{name:"审阅",prompt:"检查代码改动"});
  const mode=await request("/modes",{name:"审阅模式",skills:[],plugins:[],mcp:[]});
  await request("/preferences",{theme:"dark",defaultRoleId:role.id,defaultModeId:mode.id});
  const exited=once(child!,"exit");child!.kill("SIGKILL");await exited;
  const saved=JSON.parse(await readFile(join(desk,"state.json"),"utf8")),record=saved.sessions.find((item:any)=>item.id===session.id);
  assert.equal(record.draft,"durable unsent draft");assert.equal(record.lastStats.tokens.output,3);
  await writeFile(join(desk,"state.json.tmp"),'{"interrupted temporary file":');
  await start();const state=await request("/state"),restored=state.sessions.find((item:any)=>item.id===session.id),composer=await request(`/sessions/${session.id}/composer`),snapshot=await request(`/sessions/${session.id}`);
  assert.equal(state.preferences.maxRetries,2,"retry limit survives a production restart");
  assert.equal(state.preferences.defaultRoleId,role.id);
  assert.equal(state.preferences.defaultModeId,mode.id);
  assert.equal(restored.roleId,undefined);
  assert.equal(restored.mode,"minimal");
  const defaults=await request("/sessions",{workspaceId:workspace.id});
  assert.equal(defaults.roleId,role.id);
  assert.equal(defaults.mode,mode.id);
  const explicit=await request("/sessions",{workspaceId:workspace.id,mode:"standard",roleId:null});
  assert.equal(explicit.roleId,undefined);
  assert.equal(explicit.mode,"standard");
  assert.equal(state.preferences.theme,"dark");assert.equal(restored.title,"Durable title");assert.equal(restored.pinned,true);assert.equal(restored.status,"idle");
  assert.equal(state.workspaces.find((item:any)=>item.id===workspace.id).pinned,true);
  assert.equal(restored.cwd,moved);assert.equal(snapshot.record.sessionPath,reopened.record.sessionPath);
  assert.match(snapshot.systemPrompt,/REBOUND_PROJECT_CONTEXT/);
  assert.equal(composer.text,"durable unsent draft");assert.equal(composer.images[0].data,image);assert.equal(composer.pending[0].text,"durable paused queue");assert.equal(composer.pending[0].paused,true);
  assert.equal(snapshot.stats.tokens.output,3);assert.ok(snapshot.messages.some((message:any)=>JSON.stringify(message.content).includes("edited durable reply")));assert.equal(requests,1,"restart does not replay held prompts");
  assert.equal((await request(prompt,original)).duplicate,true);
  hold=true;
  const submission={...original,clientId:"another",preserveDraft:true};
  const receipts=await Promise.allSettled([request(prompt,submission),request(prompt,submission)]);
  await blocked.promise;
  assert.equal(receipts.filter(r=>r.status==="fulfilled"&&!r.value.duplicate).length,1);
  const queued={text:"queued once",clientId:"queue"};
  await request(prompt,queued);
  assert.equal((await request(prompt,queued)).duplicate,true);
  assert.equal(requests,2);
  await request(`/sessions/${session.id}`,{draft:"saved after crash recovery"},"PATCH");
  assert.equal(JSON.parse(await readFile(join(desk,"state.json"),"utf8")).sessions.find((item:any)=>item.id===session.id).draft,"saved after crash recovery");
  const stopped=once(child!,"exit");child!.kill("SIGKILL");await stopped;await start(true);
  const interrupted=once(child!,"exit");await assert.rejects(request(`/sessions/${session.id}`,{draft:"interrupted draft fixture"},"PATCH"));await interrupted;
  assert.equal(JSON.parse(await readFile(join(desk,"state.json"),"utf8")).sessions.find((item:any)=>item.id===session.id).draft,"saved after crash recovery","a partial temporary write must not replace acknowledged data");
  const temporary=await readFile(join(desk,"state.json.tmp"),"utf8");assert.throws(()=>JSON.parse(temporary),SyntaxError);
  // A crash between claiming an ID and the SDK writing its first user message.
  const disk=JSON.parse(await readFile(join(desk,"state.json"),"utf8"));
  Object.assign(disk.sessions.find((r:any)=>r.id===defaults.id),{status:"running",recentSubmissions:[{id:"unconfirmed",state:"claimed"}]});
  await writeFile(join(desk,"state.json"),JSON.stringify(disk));
  await start();
  const uncertain=await authenticatedFetch(origin+`/api/sessions/${defaults.id}/prompt`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({clientId:"unconfirmed",text:"do not replay"})});
  assert.equal(uncertain.status,409);assert.equal((await uncertain.json()).uncertain,true);
  await assert.rejects(request(`/sessions/${defaults.id}/recover`,{operation:"resume"}),/缺少原会话/);
  await request(`/sessions/${defaults.id}/recover`,{operation:"dismiss"});
  assert.equal((await request("/state")).sessions.find((r:any)=>r.id===defaults.id).outcome,"cancelled");
  const recovered=await request(`/sessions/${session.id}/composer`);
  assert.equal(recovered.text,"saved after crash recovery");assert.equal(recovered.images[0].data,image);assert.equal(recovered.pending[0].text,"durable paused queue");
  assert.equal(recovered.pending.length,2);assert.ok(recovered.pending.every((item:any)=>item.paused));
  assert.equal((await request(prompt,submission)).duplicate,true);
  const readRecord=async()=>(await request("/state")).sessions.find((r:any)=>r.id===session.id);
  assert.equal((await readRecord()).outcome,"interrupted");
  hold=false;
  const resume=()=>request(`/sessions/${session.id}/recover`,{operation:"resume"});
  const resumed=await Promise.allSettled([resume(),resume()]);
  assert.equal(resumed.filter(r=>r.status==="fulfilled").length,1);
  for(let i=0;i<200 && (await readRecord()).status==="running";i++)await new Promise(resolve=>setTimeout(resolve,25));
  const done=await readRecord();
  assert.equal(done.outcome,"completed");assert.equal(done.draft,recovered.text);
  assert.equal(done.pending.length,2);assert.equal(requests,3);
  assert.equal((await request(`/sessions/${session.id}/composer`)).images[0].data,image);
});

test("production HTTP: local origin boundary, default-enabled workspace, SSE reconnect, background task, PTY", { timeout: 120000 }, async t => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-desk-web-"))); const cwd = join(temp, "project & space 'quoted'"); const agent = join(temp, "agent");
  await mkdir(cwd); await mkdir(agent); await mkdir(join(temp,"older")); await writeFile(join(cwd, "hello.txt"), "workspace preview"); await writeFile(join(temp, "outside.txt"), "outside-workspace");
  const fableRequests:any[]=[];
  const proxyHits:string[][]=[[],[]],proxyAuth:string[]=[],proxyPorts=new Map<number,number>();
  const mock = createServer(async (req, res) => { if(req.method==="GET"&&req.url==="/redirect"){res.writeHead(302,{Location:"/sidebar"}).end();return;}if(req.method==="GET"&&req.url==="/sidebar"){res.writeHead(200,{"Content-Type":"text/html"});res.end("<title>Sidebar fixture</title><h1>Embedded link fixture</h1><button id='pick-target' style='position:fixed;left:50%;top:50%;transform:translate(-50%,-50%)' onclick=\"document.title='Unexpected click'\">Pick me</button>");return;}if(req.method==="GET"&&req.url==="/fable/v1/models"){res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({data:[{id:"claude-fable-5-2"}]}));return;}if(req.method==="GET"&&req.url==="/v1/models"){const route=proxyPorts.get(req.socket.remotePort!);if(route!==undefined)proxyHits[route].push(req.url);res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({data:[{id:"discovered-one"},{id:"discovered-two",contextWindow:64000,maxTokens:1000}]}));return;} let body="";for await (const chunk of req)body+=chunk;
    if(body.includes("为侧栏生成会话标题")) {res.writeHead(400).end();return;}
    if(req.url==="/astra/responses") {
      const effort=JSON.parse(body).reasoning?.effort;
      if(effort!=="low"){res.writeHead(400).end("Expected low effort, got "+effort);return;}
      res.writeHead(200,{"Content-Type":"text/event-stream"}).end('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n');
      return;
    }
    if(req.url?.split("?")[0]==="/fable/v1/messages") {
      const payload = JSON.parse(body);
      fableRequests.push(payload);
      if(payload.thinking && (payload.thinking.type!=="adaptive" || !["low","medium","high","xhigh","max"].includes(payload.output_config?.effort))) {
        res.writeHead(400,{"Content-Type":"application/json"}).end(JSON.stringify({type:"error",error:{type:"invalid_request_error",message:"claude-fable-5-2 requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort"}}));
        return;
      }
      const events = [
        {type:"message_start",message:{id:"fable-fixture",model:payload.model,usage:{input_tokens:3,output_tokens:0}}},
        {type:"content_block_start",index:0,content_block:{type:"text",text:""}},
        {type:"content_block_delta",index:0,delta:{type:"text_delta",text:"Fable test passed"}},
        {type:"content_block_stop",index:0},
        {type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:2}},
        {type:"message_stop"},
      ];
      res.writeHead(200,{"Content-Type":"text/event-stream"}).end(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" }); await new Promise(resolve => setTimeout(resolve, body.includes("workspace live order fixture")?1500:250));
    const route=proxyPorts.get(req.socket.remotePort!);if(route!==undefined)proxyHits[route].push(req.url!);
    if(req.url?.includes("streamGenerateContent")){res.end(`data: ${JSON.stringify({candidates:[{content:{role:"model",parts:[{text:"Google proxy verified"}]},finishReason:"STOP"}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:3,totalTokenCount:13}})}\n\n`);return;}
    for (const chunk of [{ choices: [{ index: 0, delta: { role: "assistant", content: "HTTP SDK verified" }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }]) res.write(`data: ${JSON.stringify({ id: "http", object: "chat.completion.chunk", created: 1, model: "mock", ...chunk })}\n\n`);
    res.end("data: [DONE]\n\n"); });
  mock.listen(0, "127.0.0.1"); await once(mock, "listening"); const modelPort = (mock.address() as { port: number }).port;
  await writeFile(join(agent, "models.json"), JSON.stringify({ providers: { mock: { api: "openai-completions", baseUrl: `http://127.0.0.1:${modelPort}/v1`, apiKey: "local-test", models: [{ id: "mock", contextWindow: 100000, maxTokens: 1000 }, {id:"removed-model"}] } } }));
  await writeFile(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock", retry: { enabled: false }, skills:[join(temp,"explicit-skill")], packages:["npm:@pi-desk/fixture-never-installed"] }));
  const skillFixtures=[
    [join(agent,"skills","pi-desk-shared"),"pi-desk-shared","User description"],
    [join(cwd,".pi","skills","pi-desk-shared"),"pi-desk-shared","Project description"],
    [join(cwd,".agents","skills","pi-desk-agents"),"pi-desk-agents","Agents directory description"],
    [join(temp,"explicit-skill"),"pi-desk-explicit","Configured description"],
  ];
  for(const [dir,name,description] of skillFixtures){await mkdir(dir,{recursive:true});await writeFile(join(dir,"SKILL.md"),`---\nname: ${name}\ndescription: ${description}\n---\n# Skill details\n\nFull body fixture: <script>window.skillExecuted=true</script>\n`);}
  const skillExtensionMarker=join(temp,"skill-list-must-not-execute-extensions");await mkdir(join(cwd,".pi","extensions"),{recursive:true});await writeFile(join(cwd,".pi","extensions","skill-probe.ts"),`import {writeFileSync} from 'node:fs';export default function(){writeFileSync(${JSON.stringify(skillExtensionMarker)},'executed');}`);
  const openerBin=join(temp,"opener-bin"),openerArgs=join(temp,"opener-args"),openerCwd=join(temp,"opener-cwd");
  if(process.platform==="linux") { await mkdir(openerBin); await writeFile(join(openerBin,"xdg-open"),'#!/bin/sh\nprintf "%s\\n" "$@" > "$PI_DESK_OPEN_TEST_ARGS"\npwd > "$PI_DESK_OPEN_TEST_CWD"\n',{mode:0o755}); }
  const startupSession=(id:string,workspaceId:string,updatedAt:string)=>({id,workspaceId,title:id,cwd:workspaceId==="older"?join(temp,"older"):cwd,mode:"minimal",status:"idle",depth:0,draft:"",createdAt:"2020-01-01T00:00:00.000Z",updatedAt});
  await mkdir(join(temp,"desk"));await writeFile(join(temp,"desk","state.json"),JSON.stringify({version:1,preferences:{theme:"light"},sessions:[startupSession("older-history","older","2021-01-01T00:00:00.000Z"),startupSession("newest-history","ssh-menu","2022-01-01T00:00:00.000Z"),startupSession("old-remote-history","ssh-menu","2020-01-01T00:00:00.000Z")],workspaces:[{id:"empty",name:"Empty fixture",path:join(temp,"empty"),trusted:true},{id:"older",name:"Older fixture",path:join(temp,"older"),trusted:true},{id:"ssh-menu",name:"SSH menu fixture",path:"/srv/fixture",trusted:false,remote:{target:"fixture@127.0.0.1",port:2222,historyImported:true,configFingerprint:"before-proxy-change"}}]}));
  let child:ReturnType<typeof spawn>;
  const start=(extraEnv:NodeJS.ProcessEnv={},secret?:string,port="0")=>{
    child=spawn(process.execPath,[resolve("dist/server.js"),"--port",port,"--no-open",...(secret===undefined?[]:[`--secret=${secret}`])],{windowsHide:true,env:{...process.env,...(process.platform==="linux"?{PATH:openerBin+":"+process.env.PATH,PI_DESK_OPEN_TEST_ARGS:openerArgs,PI_DESK_OPEN_TEST_CWD:openerCwd}:{}),PI_DESK_POWERSHELL_NO_PROFILE:"1",PI_CODING_AGENT_DIR:agent,PI_DESK_DIR:join(temp,"desk"),...extraEnv},stdio:["ignore","pipe","pipe"]});
    let output="",errors="";child.stderr!.on("data",chunk=>{errors+=chunk.toString();});
    return new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error("service did not start: "+errors)),30000);child.stdout!.on("data",chunk=>{output+=chunk.toString();const match=launchUrlPattern.exec(output);if(match){clearTimeout(timer);resolve(match[0]);}});child.once("exit",code=>{clearTimeout(timer);reject(new Error(`service exited ${code}: ${errors}`));});});
  };
  t.after(async()=>{mock.close();mock.closeAllConnections();await stopChild(child);});
  const fixedSecret="固定 secret+&%#";
  let launchUrl=await start({},fixedSecret);
  assert.equal(new URL(launchUrl).searchParams.get("secret"),fixedSecret);
  let {origin, cookie, fetch: authenticatedFetch}=await signIn(launchUrl);
  const request = async (path: string, data?: unknown, method = data === undefined ? "GET" : "POST") => { const res = await authenticatedFetch(origin + "/api" + path, { method, body: data === undefined ? undefined : JSON.stringify(data), headers: data === undefined ? undefined : { "Content-Type": "application/json" } }); return { status: res.status, data: await res.json() }; };
  for (const path of ["/", "/assets/app.js", "/api/state", "/api/events", "/?secret=wrong", "/api/state" + new URL(launchUrl).search]) {
    const response = await fetch(origin + path, { redirect: "manual" });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.equal((await authenticatedFetch(origin)).status, 200);
  assert.equal((await request("/health")).data.sdk,(await request("/version")).data.sdkVersion);
  assert.deepEqual((await request("/state")).data.workspaces.map((item:any)=>item.id),["ssh-menu","older","empty"],"startup orders workspaces by their newest session and keeps empty workspaces last");
  assert.equal((await request("/workspaces/empty",{pinned:true},"PATCH")).data.pinned,true);
  assert.deepEqual((await request("/state")).data.workspaces.map((item:any)=>item.id),["empty","ssh-menu","older"]);
  assert.equal(JSON.parse(await readFile(join(temp,"desk/state.json"),"utf8")).workspaces[0].pinned,true);
  assert.equal((await request("/workspaces/ssh-menu",{pinned:true},"PATCH")).data.pinned,true);
  assert.deepEqual((await request("/state")).data.workspaces.map((item:any)=>item.id),["ssh-menu","empty","older"],"pinned workspaces retain activity ordering within their group");
  assert.equal((await request("/workspaces/empty",{pinned:"yes",name:"Must not change"},"PATCH")).status,400);
  assert.equal((await request("/state")).data.workspaces.find((item:any)=>item.id==="empty").name,"Empty fixture");
  assert.equal((await request("/workspaces/ssh-menu",{pinned:false},"PATCH")).data.pinned,false);
  assert.equal((await request("/workspaces/empty",{pinned:false},"PATCH")).data.pinned,false);
  assert.deepEqual((await request("/state")).data.workspaces.map((item:any)=>item.id),["ssh-menu","older","empty"],"unpinning restores activity ordering");
  const sshInfo=await request("/workspaces/ssh-menu/ssh-info");assert.equal(sshInfo.status,200);assert.equal(sshInfo.data.hostname,"127.0.0.1");assert.equal(sshInfo.data.user,"fixture");assert.equal(sshInfo.data.port,2222);assert.ok(!("identityfile" in sshInfo.data));assert.equal((await request("/state")).data.workspaces[0].remote.connected,false);
assert.equal((await request("/workspaces/ssh-menu/disconnect",{})).status,200);
  assert.equal((await authenticatedFetch(origin + "/api/state", { headers: { Origin: "https://untrusted.example" } })).status, 403);
  assert.equal((await authenticatedFetch(origin + "/api/state", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  const navigation = await new Promise<number>(resolve => { httpRequest(origin, { headers: { Cookie: cookie, "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } }, response => { response.resume(); resolve(response.statusCode!); }).end(); }); assert.equal(navigation, 200);
  const roleName = "资料/校对?#", rolePath = "/roles?name=" + encodeURIComponent(roleName);
  const newRole = { name: roleName, prompt: "校对资料" };
  const createdRole = await request("/roles", newRole);
  assert.equal(createdRole.status, 201);
  assert.equal(createdRole.data.id, roleName);
  assert.equal((await request("/roles", newRole)).status, 400);
  assert.equal((await request("/roles", { ...newRole, name: "默认角色" })).status, 400);
  assert.equal((await request("/preferences",{defaultRoleId:roleName})).data.defaultRoleId,roleName);
  assert.equal((await request("/preferences",{defaultRoleId:"missing"})).status,400);
  assert.equal((await request("/preferences",{defaultModeId:"missing"})).status,400);
  assert.equal((await request(rolePath, { ...newRole, name: "资料核对" }, "PATCH")).data.id, "资料核对");
  assert.equal((await request("/state")).data.preferences.defaultRoleId,"资料核对");
  assert.equal((await request(rolePath, undefined, "DELETE")).status, 400);
  assert.equal((await request("/roles?name=" + encodeURIComponent("资料核对"), undefined, "DELETE")).status, 200);
  const oldPreferences=(await request("/state")).data.preferences;
  assert.equal(oldPreferences.defaultRoleId,undefined);
  assert.equal((await request("/preferences",{maxRetries:5})).data.maxRetries,5);
  for(const maxRetries of [-1,1.5,101,"3",null])assert.equal((await request("/preferences",{maxRetries,theme:"dark"})).status,400);
  assert.deepEqual((await request("/state")).data.preferences,{...oldPreferences,maxRetries:5},"invalid requests must not change any preferences");
  assert.equal((await request("/preferences",{maxRetries:0})).data.maxRetries,0);
  const w = (await request("/workspaces", { path: cwd, trusted: false })).data;
  assert.equal(w.trusted,true);
  for(const resource of ["skills","plugins","mcp"])assert.equal((await request(`/${resource}/${w.id}`)).status,200);
  const session = (await request("/sessions", { workspaceId: w.id, mode: "minimal" })).data;
  const pluginList=await request(`/plugins/${w.id}`);assert.equal(pluginList.status,200);
  for (const name of ["codemode","tool-search","mcp","pi-desk-todo","pi-desk-goal","subagent","desk_browser","request_user_input"]) {
    assert.equal(pluginList.data.find((plugin:any)=>plugin.name===name)?.enabled,true,`bundled plugin ${name} is enabled by default`);
  }
  assert.ok(pluginList.data.some((p:any)=>p.id==="builtin:subagent"&&p.name==="subagent"&&p.enabled));assert.match((await request(`/plugins/${w.id}?id=builtin%3Asubagent`)).data.text,/function delegate/);
  assert.equal((await request(`/plugins/${w.id}`,{id:"builtin:subagent",enabled:false})).data.plugins.find((p:any)=>p.id==="builtin:subagent").enabled,false);
  assert.equal((await request(`/plugins/${w.id}`,{id:"builtin:subagent",enabled:true})).status,200);
  assert.ok(pluginList.data.some((p:any)=>p.id==="builtin:browser"&&p.name==="desk_browser"&&p.enabled));assert.match((await request(`/plugins/${w.id}?id=builtin%3Abrowser`)).data.text,/class BrowserHost/);
  assert.equal((await request(`/plugins/${w.id}`,{id:"builtin:browser",enabled:false})).data.plugins.find((p:any)=>p.id==="builtin:browser").enabled,false);
  assert.equal((await request("/state")).data.preferences.pluginOverrides["builtin:browser"],false);
  assert.equal((await request(`/plugins/${w.id}`,{id:"builtin:browser",enabled:true})).status,200);
  const plugin=pluginList.data.find((p:any)=>p.name==="skill-probe");assert.ok(plugin&&plugin.type==="项目插件"&&plugin.enabled);
  assert.match((await request(`/plugins/${w.id}?id=${encodeURIComponent(plugin.id)}`)).data.text,/skill-list-must-not-execute/);await assert.rejects(access(skillExtensionMarker));
  assert.equal((await request(`/plugins/${w.id}?id=${encodeURIComponent(join(temp,"outside.txt"))}`)).status,400);
  assert.equal((await request(`/plugins/${w.id}`,{id:plugin.id,enabled:"false"})).status,400);
  assert.equal((await request(`/plugins/${w.id}`,{id:plugin.id,enabled:false})).data.plugins.find((p:any)=>p.id===plugin.id).enabled,false);
  assert.equal((await request("/state")).data.preferences.pluginOverrides[plugin.id],false);await assert.rejects(access(skillExtensionMarker));
  assert.equal((await request(`/plugins/${w.id}`,{id:plugin.id,enabled:true})).status,200);
  const apps=await request("/applications"); assert.equal(apps.status,200); assert.ok(apps.data.every((a:any)=>["file-manager","cursor","vscode","gitbash","powershell"].includes(a.id)&&!("command" in a)));
  assert.equal((await request(`/workspaces/${w.id}/open`,{applicationId:"file-manager;echo bad"})).status,400);
  if(process.platform==="linux") {
    assert.ok(apps.data.some((a:any)=>a.id==="file-manager"));
    assert.equal((await request(`/workspaces/${w.id}/open`,{applicationId:"file-manager",sessionId:session.id})).status,200);
    for(let i=0;i<20;i++){try{await access(openerArgs);break;}catch{await new Promise(resolve=>setTimeout(resolve,25));}}
    assert.equal(await readFile(openerArgs,"utf8"),cwd+"\n");assert.equal((await readFile(openerCwd,"utf8")).trim(),cwd);
  }
  assert.equal((await request(`/sessions/${session.id}`,{pinned:true},"PATCH")).data.pinned,true);
  assert.equal((await request("/state")).data.sessions.find((r:any)=>r.id===session.id).pinned,true);
  assert.equal(JSON.parse(await readFile(join(temp,"desk/state.json"),"utf8")).sessions.find((r:any)=>r.id===session.id).pinned,true);
  assert.equal((await request(`/sessions/${session.id}`,{pinned:"yes"},"PATCH")).status,400);
  assert.equal((await request(`/sessions/${session.id}`,{pinned:false},"PATCH")).data.pinned,false);
  const draftImage = { type: "image", id: "draft", name: "saved.png", mimeType: "image/png", data: Buffer.from("saved image").toString("base64") };
  await request(`/sessions/${session.id}`, { draft: "**Markdown** draft", draftImages: [draftImage] }, "PATCH");
  const composer = (await request(`/sessions/${session.id}/composer`)).data;
  assert.equal(composer.text, "**Markdown** draft"); assert.equal(composer.images[0].data, draftImage.data);
  assert.ok(!("data" in (await request("/state")).data.sessions.find((r: any) => r.id === session.id).draftImages[0]));
  const missing = (await request("/sessions", { workspaceId: w.id, mode: "minimal", model: "mock/removed-model" })).data;
  assert.ok(missing.id);
  assert.equal((await request("/model-config",{operation:"delete_model",provider:"mock",model:"removed-model"})).status,200);
  assert.equal((await request("/sessions",{workspaceId:w.id,mode:"minimal",model:"mock/removed-model"})).status,400);
  await request(`/sessions/${missing.id}`, { draft: "preserve this draft" }, "PATCH");
  assert.equal((await request(`/sessions/${missing.id}/prompt`, { text: "preserve this draft" })).status, 400);
  assert.equal((await request(`/sessions/${missing.id}`)).data.record.draft, "preserve this draft");
  assert.equal((await request(`/files/${w.id}?path=hello.txt`)).data.text, "workspace preview");
  const traversal = await request(`/files/${w.id}?path=../outside.txt`); assert.equal(traversal.status, 400); assert.ok(!JSON.stringify(traversal.data).includes("outside-workspace"));
  const externalPreview=await request(`/files/${w.id}/preview`,{path:join(temp,"outside.txt")});assert.equal(externalPreview.status,200);assert.equal(externalPreview.data.text,"outside-workspace");
  assert.equal((await request(`/files/${w.id}/preview`,{path:temp})).status,400);
  assert.equal((await request(`/files/${w.id}/copy`,{path:"."})).status,400);
  assert.match((await request("/files/ssh-menu/copy",{path:"hello.txt"})).data.error,/本机文件/);
  await writeFile(join(cwd,"unsupported.bin"),Buffer.from([0xff,0,1]));assert.match((await request(`/files/${w.id}/preview`,{path:"unsupported.bin"})).data.unsupported,/暂不支持/);
  for(const path of ["sample.pdf","报告.PDF","no-extension"]){
    const content="%PDF-1.4\npreview fixture";
    await writeFile(join(cwd,path),content);
    const {data}=await request(`/files/${w.id}/preview`,{path});
    assert.match(data.pdfUrl,/^\/api\/pdf\//);assert.ok(!("pdf" in data));
    const url=origin+data.pdfUrl;
    assert.equal((await fetch(url)).status,401);
    const part=await authenticatedFetch(url,{headers:{Range:"bytes=0-4"}});
    assert.equal(part.status,206);assert.equal(part.headers.get("content-type"),"application/pdf");
    assert.equal(part.headers.get("x-frame-options"),"SAMEORIGIN");
    assert.equal(part.headers.get("content-range"),`bytes 0-4/${content.length}`);
    assert.equal(await part.text(),"%PDF-");
    assert.equal(await (await authenticatedFetch(url)).text(),content);
  }
  for(const path of ["hello.txt","sample.pdf","unsupported.bin"]){
    const {data}=await request(`/files/${w.id}/preview`,{path,contextMenu:true});
    assert.deepEqual(data,{path,name:path,size:(await stat(join(cwd,path))).size,canCopy:true});
  }
  for(const ext of ["DOC","docs","docx","ppt","PPTX"]){
    const path="preview."+ext,bytes=Buffer.from([0xd0,0xcf,0x11,0xe0,0,0xff]);
    await writeFile(join(cwd,path),bytes);
    const data=(await request(`/files/${w.id}/preview`,{path})).data;
    assert.ok(!("office" in data));assert.match(data.officeUrl,/^\/api\/office\//);
    if(ext!=="PPTX")continue;
    const url=origin+data.officeUrl,part=(Range:string)=>authenticatedFetch(url,{headers:{Range}});
    assert.equal((await fetch(url)).status,401);
    const head=await authenticatedFetch(url,{method:"HEAD"});
    assert.equal(head.headers.get("accept-ranges"),"bytes");assert.equal(head.headers.get("content-length"),"6");
    assert.deepEqual(Buffer.from(await (await authenticatedFetch(url)).arrayBuffer()),bytes);
    for(const range of ["bytes=2-5","bytes=2-","bytes=-4","bytes=2-99"]){
      const response=await part(range);
      assert.equal(response.status,206);assert.equal(response.headers.get("content-range"),"bytes 2-5/6");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes.subarray(2));
    }
    for(const range of ["bytes=6-","bytes=4-1","bytes=-0","bytes=0-1,3-4"])assert.equal((await part(range)).status,416);
    await appendFile(join(cwd,path),"changed");
    assert.equal((await part("bytes=0-1")).status,410);
  }
  const largeText="a".repeat(2*1024*1024)+"末尾";
  await writeFile(join(cwd,"large.txt"),largeText);
  assert.equal((await request(`/files/${w.id}?path=large.txt`)).data.text,largeText);
  await mkdir(join(cwd,"html"));await writeFile(join(cwd,"html","index.html"),'<link rel="stylesheet" href="style.css"><h1 id="result">Loading</h1><script type="module" src="main.js"></script>');await writeFile(join(cwd,"html","style.css"),`/*${largeText}*/h1 { color: rgb(12, 34, 56); }`);await writeFile(join(cwd,"html","main.js"),'document.querySelector("h1").textContent="HTML fixture ready";');
  const htmlPreview=(await request(`/files/${w.id}/preview`,{path:"html/index.html"})).data;assert.match(htmlPreview.html,/^\/preview\//);const htmlRoot=htmlPreview.html.slice(0,htmlPreview.html.lastIndexOf("/")+1);
  const htmlResponse=await authenticatedFetch(origin+htmlPreview.html,{headers:{Origin:"null","Sec-Fetch-Site":"cross-site"}});assert.equal(htmlResponse.status,200);assert.match(htmlResponse.headers.get("content-security-policy")!,/sandbox allow-scripts/);assert.equal(htmlResponse.headers.get("x-frame-options"),null);assert.equal((await authenticatedFetch(origin+htmlRoot+"main.js",{headers:{Origin:"null"}})).headers.get("access-control-allow-origin"),"null");
  assert.equal((await authenticatedFetch(origin+htmlRoot+"..%2fhello.txt")).status,403);assert.equal((await authenticatedFetch(origin+htmlRoot+"../index.html")).status,404);assert.equal((await authenticatedFetch(origin+htmlPreview.html,{method:"POST"})).status,404);assert.equal((await authenticatedFetch(origin+"/api/state",{headers:{Origin:"null"}})).status,403);
  for(const url of ["file:///tmp/secret","javascript:alert(1)","https://user:secret@example.com/"])assert.equal((await request("/open-url",{url})).status,400);
  assert.ok((await request(`/files/${w.id}?search=hltxt`)).data.matches.includes("hello.txt"));
  await t.test("sidebar searches messages only on request and remembers workspace expansion",{skip:process.platform!=="win32"},async()=>{
    const {chromium}=await import("playwright-core"),browser=await chromium.launch({channel:"msedge",headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    let release!:()=>void;const bodyGate=new Promise<void>(resolve=>release=resolve);
    try{
      const sidebar=page.getByRole("region",{name:"工作区会话"});
      const workspace=(expanded:boolean)=>sidebar.getByRole("button",{name:`${expanded?"折叠":"展开"}工作区 Older fixture`,exact:true});
      const older=sidebar.getByTitle("older-history",{exact:true}),body=sidebar.getByTitle("newest-history",{exact:true});
      await page.goto(launchUrl);await workspace(false).waitFor();assert.equal(await older.count(),0);
      const filter=async(name:string)=>{await sidebar.getByRole("button",{name:"视图选项"}).click();await page.getByRole("menuitemradio",{name,exact:true}).click();};
      const emptyGroup=sidebar.getByRole("button",{name:"展开工作区 Empty fixture",exact:true});
      await emptyGroup.waitFor();
      await workspace(false).click({button:"right"});await page.getByRole("menuitem",{name:"归档工作区及全部会话"}).click();
      await workspace(false).waitFor({state:"detached"});
      await filter("仅显示已归档");await workspace(false).waitFor();assert.equal(await emptyGroup.count(),0);
      await request("/workspaces/empty",{archived:true},"PATCH");await emptyGroup.waitFor();
      await request("/workspaces/empty",{archived:false},"PATCH");await emptyGroup.waitFor({state:"detached"});
      assert.equal(await sidebar.getByRole("button",{name:"展开工作区 SSH menu fixture",exact:true}).count(),0);
      const inherited=(await request("/sessions",{workspaceId:"older",mode:"minimal"})).data;
      assert.equal(inherited.archived,true);
      await request(`/sessions/${inherited.id}`,{archived:false},"PATCH");
      await filter("隐藏已归档");await workspace(false).waitFor();
      await filter("仅显示已归档");await workspace(false).click({button:"right"});
      await page.getByRole("menuitem",{name:"恢复工作区及全部会话"}).click();await workspace(false).waitFor({state:"detached"});
      await request(`/sessions/${inherited.id}`,undefined,"DELETE");
      await filter("全部对话（显示已归档）");await emptyGroup.waitFor();
      await workspace(false).click();await older.waitFor();
      await page.reload();await workspace(true).waitFor();await older.waitFor();
      await workspace(true).click();await page.reload();await workspace(false).waitFor();assert.equal(await older.count(),0);
      let bodyRequests=0;
      await page.route(url=>url.pathname==="/api/sessions"&&url.searchParams.has("search"),async route=>{
        bodyRequests++;await bodyGate;await route.fulfill({json:["newest-history","older-history"]}).catch(()=>{});
      });
      const openSearch=sidebar.getByRole("button",{name:"搜索会话",exact:true}),includeBody=sidebar.getByRole("checkbox",{name:"同时搜索正文"});
      await openSearch.click();
      const search=sidebar.getByPlaceholder("搜索会话名称、工作区",{exact:true});await search.fill("Older fixture older-history");
      await older.waitFor();assert.equal(await includeBody.isChecked(),false);
      await page.waitForTimeout(400);assert.equal(bodyRequests,0);
      await includeBody.check();await sidebar.getByRole("status",{name:"正在搜索正文…"}).waitFor();
      assert.equal(await body.count(),0);assert.equal(await older.count(),1);
      release();await body.waitFor();assert.equal(bodyRequests,1);assert.equal(await older.count(),1);
      await sidebar.getByText("正文匹配",{exact:true}).waitFor();
      assert.deepEqual(await sidebar.locator('button[title="older-history"],button[title="newest-history"]').evaluateAll(rows=>rows.map(row=>row.getAttribute("title"))),["older-history","newest-history"]);
      await includeBody.uncheck();assert.equal(await body.count(),0);assert.equal(await older.count(),1);
      await includeBody.check();await search.clear();assert.equal(await includeBody.isChecked(),true);
      await sidebar.getByRole("button",{name:"关闭搜索"}).click();await openSearch.click();
      assert.equal(await includeBody.isChecked(),false);await search.fill("older-history");
      const olderUrl = (url: URL) => url.searchParams.get("sessionId") === "older-history";
      await older.click();await page.waitForURL(olderUrl);
      await search.fill("Empty fixture");const empty=sidebar.getByRole("button",{name:"打开工作区 Empty fixture",exact:true});await empty.waitFor();await empty.click();
      await sidebar.getByRole("button",{name:"折叠工作区 Empty fixture",exact:true}).waitFor();await workspace(false).waitFor();
      const startUrl = (url: URL) => !url.searchParams.has("sessionId");
      await page.waitForURL(startUrl);
      await page.goBack();await page.waitForURL(olderUrl);
      await workspace(false).click();
      const selected = sidebar.locator('button[title="older-history"][aria-current="page"]');
      await selected.waitFor();
      await page.goForward();await page.waitForURL(startUrl);await selected.waitFor({state:"detached"});
      await page.goto(origin + "/?sessionId=missing-session-fixture");
      await page.getByText("会话不存在或已删除。",{exact:true}).waitFor();
      await page.waitForURL(startUrl);
      await filter("隐藏已归档");
      await page.getByRole("button",{name:"添加工作区",exact:true}).click();
      const add=page.getByRole("dialog",{name:"添加工作区",exact:true}), field=add.getByLabel("项目路径",{exact:true});
      const blocked=join(cwd,"hello.txt","child");
      await field.fill(blocked);await add.getByRole("button",{name:"添加工作区",exact:true}).click();
      const failure=page.getByRole("dialog",{name:"无法添加工作区"});await failure.getByRole("alert").waitFor();
      await page.mouse.click(2,2);await page.keyboard.press("Escape");
      await failure.getByRole("button",{name:"关闭",exact:true}).last().click();
      await failure.waitFor({state:"detached"});assert.equal(await field.inputValue(),blocked);
      const nested=join(temp,"new project","child");
      await field.fill(nested);await add.getByRole("button",{name:"添加工作区",exact:true}).click();
      await add.waitFor({state:"detached"});assert.ok((await stat(nested)).isDirectory());
      const newWorkspace=page.getByRole("button",{name:"折叠工作区 child",exact:true});
      const initial=sidebar.locator("section").filter({has:newWorkspace}).locator('button[title="新会话"][aria-current="page"]');
      await initial.getByText("刚刚",{exact:true}).waitFor();
      const sessionId=new URL(page.url()).searchParams.get("sessionId");
      await Promise.all([page.waitForResponse(`**/api/sessions/${sessionId}`),page.reload()]);await initial.waitFor();
      const added=(await request("/workspaces",{path:nested,startSession:true})).data;
      assert.equal((await request("/state")).data.sessions.filter((r:any)=>r.workspaceId===added.id).length,1);
      const edit=page.getByRole("dialog",{name:"修改工作区目录"}),directory=edit.getByLabel("新目录"),save=edit.getByRole("button",{name:"确认修改"});
      await newWorkspace.click({button:"right"});await page.getByRole("menuitem",{name:"修改工作区目录"}).click();
      assert.equal(await directory.inputValue(),nested);assert.ok(await save.isDisabled());
      await directory.fill(cwd);await save.click();assert.equal(await edit.getByRole("alert").textContent(),"该目录已绑定其他工作区");
      await directory.fill(dirname(nested));await save.click();await edit.waitFor({state:"detached"});
      await initial.waitFor();assert.equal(await newWorkspace.getAttribute("title"),dirname(nested));
      const sshWorkspace=sidebar.getByRole("button",{name:/工作区 SSH menu fixture/});
      await page.route("**/workspaces/ssh-menu/ssh-info",route=>route.fulfill({json:{...sshInfo.data,hostFingerprints:["SHA256:fixture"],fingerprint:"reviewed"}}));
      await sshWorkspace.click({button:"right"});
      await page.getByRole("menuitem",{name:"连接 SSH",exact:true}).click();
      const info=page.getByRole("dialog",{name:"SSH 连接信息"});
      await info.getByText("SHA256:fixture").waitFor();
      const review=page.waitForRequest(req=>req.url().endsWith("/workspaces/ssh-menu/reconnect"));
      await info.getByRole("button",{name:"核对并重新连接"}).click();
      assert.deepEqual((await review).postDataJSON(),{reviewedFingerprint:"reviewed"});
      await info.getByRole("alert").waitFor();
      assert.equal((await request("/state")).data.workspaces.find((w:any)=>w.id==="ssh-menu").remote.configFingerprint,"before-proxy-change");
      await info.getByRole("button",{name:"关闭",exact:true}).last().click();
      await sshWorkspace.click({button:"right"});
      await page.getByRole("menuitem",{name:"修改工作区目录"}).click();
      assert.equal(await edit.getByLabel("新远端目录（绝对路径）").inputValue(),"/srv/fixture");
      assert.equal(await edit.getByRole("button",{name:"浏览"}).count(),0);
    }finally{release();await browser.close();}
  });
  await t.test("message links select previews when the sidebar is closed or showing Start",{skip:process.platform!=="win32"},async()=>{
    const {chromium}=await import("playwright-core"),browser=await chromium.launch({channel:"msedge",headless:true});
    const linked=(await request("/sessions",{workspaceId:w.id,mode:"minimal"})).data,page=await browser.newPage({viewport:{width:1440,height:900}});let external=0;const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
    try{
      await page.setContent('<p style="break-after:page">First page</p><p>Second page</p>');
      await page.pdf({path:join(cwd,"sample.pdf")});
      const {CFB}=await import("xlsx"),deck=CFB.utils.cfb_new(),slides=[1,2,3,4,5];
      const add=(path:string,xml:string)=>CFB.utils.cfb_add(deck,path,Buffer.from(xml));
      add("ppt/presentation.xml",`<p:presentation><p:sldIdLst>${slides.map(i=>`<p:sldId id="${255+i}" r:id="rId${i}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
      add("ppt/_rels/presentation.xml.rels",`<Relationships>${slides.map(i=>`<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`).join("")}</Relationships>`);
      for(const i of slides)add(`ppt/slides/slide${i}.xml`,"<p:sld><p:cSld><p:spTree/></p:cSld></p:sld>");
      CFB.utils.cfb_add(deck,"ppt/media/video.mp4",Buffer.alloc(2*1024*1024));
      await writeFile(join(cwd,"slides.pptx"),CFB.write(deck,{type:"buffer",fileType:"zip"}));
      const doc=CFB.utils.cfb_new(),paragraphs=Array.from({length:24},(_,i)=>`<w:p><w:pPr>${i?"<w:pageBreakBefore/>":""}</w:pPr><w:r><w:t>Page ${i+1} ${i===0||i===23?"全文标记":""}</w:t></w:r></w:p>`).join("");
      CFB.utils.cfb_add(doc,"word/document.xml",Buffer.from(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`));
      await writeFile(join(cwd,"pages.docx"),CFB.write(doc,{type:"buffer",fileType:"zip"}));
      await request(`/sessions/${linked.id}/prompt`,{text:`[文件](hello.txt) [网页](http://127.0.0.1:${modelPort}/sidebar) [缺失文件](missing.txt) [HTML](html/index.html) [二进制](unsupported.bin) [重定向](http://127.0.0.1:${modelPort}/redirect) 和 \`hello.txt\` [目录](html) ./html/index.html \`http://127.0.0.1:${modelPort}/sidebar\``});
      for(let i=0;i<60&&(await request(`/sessions/${linked.id}`)).data.record.status==="running";i++)await new Promise(resolve=>setTimeout(resolve,50));
      await page.addInitScript(id=>{
        if(window!==window.top)return;
        localStorage.setItem("pi-desk.active",id);localStorage.setItem("pi-desk.inspector","false");
        Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(value:string)=>{(window as any).copied=value;}}});
      },session.id);
      await page.route("**/api/open-url",async route=>{external++;await route.fulfill({status:200,contentType:"application/json",body:'{"opened":true}'});});
      const conversationUrl = new URL(launchUrl);conversationUrl.searchParams.set("sessionId", linked.id);
      await page.goto(conversationUrl.href);
      assert.equal(new URL(page.url()).search, `?sessionId=${linked.id}`);
      await page.reload();await page.getByRole("button",{name:"文件",exact:true}).click();
      const pane=page.getByRole("complementary",{name:"右侧文件与浏览器面板"});await pane.getByRole("tabpanel",{name:"hello.txt",exact:true}).getByText("workspace preview",{exact:true}).waitFor({timeout:10000});
      assert.deepEqual(await pane.getByRole("tab").allTextContents(),["hello.txt"]);
      await page.keyboard.press("Control+a");
      assert.equal(await page.evaluate(()=>String(getSelection()).trim()),"workspace preview");
      await pane.getByText("workspace preview",{exact:true}).click();
      await page.keyboard.press("Control+f");
      const findFile=pane.getByRole("search",{name:"搜索当前文件"}),query=findFile.getByRole("textbox");
      await query.fill("hello.txt");await findFile.getByText("0 / 0").waitFor();
      await query.fill("workspace");await findFile.getByText("1 / 1").waitFor();
      await query.press("Control+a");assert.equal(await query.evaluate(el=>(el as HTMLInputElement).selectionEnd),9);
      await query.press("Escape");await findFile.waitFor({state:"detached"});
      // Hold the second link's directory check until the user has closed the last tab.
      const lookup=`**/api/workspaces/${w.id}/open`,pending=Promise.withResolvers<void>();
      await page.route(lookup,async route=>{await pending.promise;await route.continue();},{times:1});
      const checked=page.waitForResponse(lookup);
      await page.getByRole("button",{name:"hello.txt",exact:true}).click();
      assert.equal(await pane.getByRole("tab",{name:"hello.txt",exact:true}).getAttribute("aria-selected"),"true");
      await pane.getByRole("button",{name:"关闭 hello.txt",exact:true}).press("Enter");await pane.waitFor({state:"detached"});
      pending.resolve();
      await (await checked).finished();
      const openStart=async()=>{
        await page.getByRole("button",{name:"打开右侧面板",exact:true}).click();
        await pane.getByRole("tab",{name:"开始",exact:true,selected:true}).waitFor();
        assert.deepEqual(await pane.getByRole("tab").allTextContents(),["开始"]);
      };
      await openStart();
      await pane.getByRole("button",{name:"收起右侧面板",exact:true}).click();await page.getByRole("link",{name:"网页",exact:true}).click();await pane.getByRole("tab",{name:"Sidebar fixture",exact:true}).waitFor({timeout:10000});assert.equal(external,0,"web links use the embedded browser");
      const composer=page.getByRole("textbox",{name:"任务输入",exact:true});await composer.fill("已有草稿");
      await pane.getByRole("button",{name:"点选网页元素",exact:true}).click();
      await pane.getByRole("textbox",{name:/^点选元素/}).click();
      const capture=page.getByRole("img",{name:"网页元素截图",exact:true});await capture.waitFor();
      assert.match(await composer.innerText(),/已有草稿[\s\S]*页面：http:[\s\S]*选择器：#pick-target/);
      assert.ok(await capture.evaluate((img:HTMLImageElement)=>img.naturalWidth < 200 && img.naturalWidth > 0));
      assert.equal(await pane.getByRole("tab",{name:"Sidebar fixture",exact:true}).count(),1);
      await page.getByRole("button",{name:"移除 网页元素截图",exact:true}).click();await composer.fill("");
      await pane.getByRole("button",{name:"收起右侧面板",exact:true}).click();await page.route("**/api/browser",async route=>{if(route.request().method()==="GET")await new Promise(resolve=>setTimeout(resolve,500));await route.continue().catch(()=>{});});
      await page.getByRole("button",{name:"文件",exact:true}).click();await pane.getByRole("tabpanel",{name:"hello.txt",exact:true}).waitFor();await page.waitForTimeout(750);assert.equal(await pane.getByRole("tab",{name:"hello.txt",exact:true}).getAttribute("aria-selected"),"true","handled browser requests must not override a later file click");
      await pane.getByRole("button",{name:"收起右侧面板",exact:true}).click();await page.getByRole("button",{name:"缺失文件",exact:true}).click();await pane.getByRole("alert").getByText(/无法预览文件/).waitFor();assert.equal(await pane.getByRole("tabpanel",{name:"开始",exact:true}).count(),0);assert.deepEqual(errors,[]);
      await pane.getByRole("button",{name:/^关闭 .*missing\.txt$/}).click();await pane.getByRole("tab",{name:"hello.txt",selected:true}).waitFor();
      await page.getByRole("button",{name:"文件",exact:true}).click();await pane.getByRole("tab",{name:"hello.txt",exact:true,selected:true}).waitFor();
      await pane.getByRole("button",{name:"打开工具",exact:true}).click();await page.getByRole("menu",{name:"打开工具",exact:true}).getByRole("menuitem",{name:"工作区文件",exact:true}).click();
      const fileLink=page.getByRole("button",{name:"文件",exact:true});await fileLink.evaluate(node=>{const range=document.createRange();range.selectNodeContents(node);window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);(node as HTMLElement).click();});assert.equal(await pane.getByRole("tab",{name:"工作区文件",exact:true}).getAttribute("aria-selected"),"true");
      assert.equal(await fileLink.evaluate(node=>node.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))),true,"selected text keeps the native menu");assert.equal(await page.getByRole("menu",{name:"文件或链接操作"}).count(),0);await page.evaluate(()=>window.getSelection()!.removeAllRanges());await fileLink.focus();await page.keyboard.press("Space");await pane.getByRole("tab",{name:"hello.txt",exact:true,selected:true}).waitFor();assert.equal(await pane.getByRole("tab",{name:"hello.txt",exact:true}).getAttribute("aria-selected"),"true");
      await fileLink.click({button:"right"});const menu=page.getByRole("menu",{name:"文件或链接操作"});await menu.getByRole("menuitem",{name:"复制文本内容",exact:true}).click();await page.waitForFunction(()=>(window as any).copied==="workspace preview");
      await fileLink.click({button:"right"});await menu.getByRole("menuitem",{name:"复制完整路径",exact:true}).click();assert.equal(await page.evaluate(()=>(window as any).copied),join(cwd,"hello.txt").replaceAll("\\","/"));
      const previewRoute=`**/api/files/${w.id}/preview`, metadata=Promise.withResolvers<void>();
      await page.route(previewRoute,async route=>{await metadata.promise;await route.continue();});
      await fileLink.evaluate(node=>(node as HTMLElement).style.cssText="position:fixed;right:8px;bottom:8px;z-index:1000");
      await Promise.all([page.waitForRequest(previewRoute),fileLink.click({button:"right"})]);
      assert.equal(await menu.isVisible(),false,"do not paint a partial file menu");
      metadata.resolve();await menu.waitFor();
      assert.deepEqual(await menu.getByRole("menuitem").allTextContents(),["在右侧预览","复制","用默认应用打开","在资源管理器打开","复制相对路径","复制完整路径","复制文本内容"]);
      await page.waitForFunction(()=>{const box=document.querySelector('[role="menu"][aria-label="文件或链接操作"]')!.getBoundingClientRect();return box.right<=innerWidth-7&&box.bottom<=innerHeight-7;});await page.keyboard.press("Tab");assert.equal(await menu.count(),0);assert.notEqual(await page.evaluate(()=>document.activeElement?.getAttribute("aria-label")),"文件或链接操作");await fileLink.evaluate(node=>(node as HTMLElement).style.cssText="");await page.unroute(previewRoute);
      await pane.getByRole("tab",{name:"工作区文件",exact:true}).click();await fileLink.click({button:"right"});await menu.waitFor();
      for(const name of ["在新标签中预览","用应用打开"])assert.equal(await menu.getByRole("menuitem",{name,exact:true}).count(),0);
      await menu.getByRole("menuitem",{name:"在右侧预览",exact:true}).click();await pane.getByRole("tab",{name:"hello.txt",exact:true,selected:true}).waitFor();assert.equal(await pane.getByRole("tab",{name:"hello.txt",exact:true}).count(),1,"the context menu reuses the open file preview");
      await pane.getByRole("button",{name:"关闭 hello.txt",exact:true}).click();await pane.getByRole("tab",{name:"工作区文件",selected:true}).waitFor();
      await pane.getByRole("button",{name:"large.txt",exact:true}).click();
      assert.equal(await pane.getByRole("tabpanel",{name:"large.txt"}).locator("code").evaluate(el=>el.textContent?.endsWith("末尾")),true);
      await pane.getByRole("button",{name:"关闭 large.txt",exact:true}).click();
      await pane.getByRole("button",{name:"pages.docx",exact:true}).click();
      const wordFind=pane.getByRole("search"),wordQuery=wordFind.getByRole("textbox"),lastPage=pane.locator('.de-page[data-page="24"]');
      await pane.locator('.de-page[data-page="1"]').waitFor();assert.equal(await lastPage.count(),0);
      await page.keyboard.press("Control+a");
      assert.equal(await page.evaluate(()=>document.dispatchEvent(new ClipboardEvent("copy",{cancelable:true}))),false);
      await page.waitForFunction(()=>(window as any).copied.includes("Page 24"));
      assert.deepEqual(await page.evaluate(()=>(window as any).copied.match(/Page \d+/g)),Array.from({length:24},(_,i)=>"Page "+(i+1)));
      assert.equal(await pane.locator('.de-page[data-page="1"]').evaluate(node=>{
        window.getSelection()!.selectAllChildren(node);
        return document.dispatchEvent(new ClipboardEvent("copy",{cancelable:true}));
      }),true,"partial selections keep the browser's native copy");
      await page.keyboard.press("Control+f");await wordQuery.fill("全文标记");await wordFind.getByText("1 / 2").waitFor();
      await wordQuery.press("Enter");await wordFind.getByText("2 / 2").waitFor();await lastPage.waitFor();
      await wordQuery.press("Shift+Enter");await pane.locator('.de-page[data-page="1"]').waitFor();
      await wordQuery.press("Escape");await wordFind.waitFor({state:"detached"});
      await page.keyboard.press("Control+f");await wordQuery.fill("Page 24");await wordFind.getByText("1 / 1").waitFor();
      await wordQuery.press("Enter");await lastPage.waitFor();
      await wordQuery.press("Escape");await wordFind.waitFor({state:"detached"});
      await page.reload();await page.getByRole("button",{name:"打开右侧面板",exact:true}).click();
      await lastPage.waitFor();
      await pane.getByRole("button",{name:"打开工具",exact:true}).click();await page.getByRole("menuitem",{name:"工作区文件",exact:true}).click();
      await pane.getByRole("button",{name:"关闭 pages.docx",exact:true}).click();
      const pdfRequest=page.waitForResponse(r=>r.url().includes("/api/pdf/"));
      await pane.getByRole("button",{name:"sample.pdf",exact:true}).click();
      const pdfPart=await pdfRequest;
      assert.equal(pdfPart.status(),206);assert.match(pdfPart.request().headers().range,/^bytes=0-/);
      const prev=pane.getByRole("button",{name:"上一页"}),next=pane.getByRole("button",{name:"下一页"}),number=pane.getByRole("textbox",{name:"页码"});
      assert.ok(await prev.isDisabled());await next.click();
      await pane.locator('[data-page-number="2"][aria-current="page"] canvas').first().waitFor();
      assert.equal(await number.inputValue(),"2");assert.ok(await next.isDisabled());
      await prev.click();assert.equal(await number.inputValue(),"1");assert.ok(await prev.isDisabled());
      await pane.locator('[data-page-number="1"] canvas').first().click({force:true});
      await page.keyboard.press("Control+f");await query.fill("Second page");
      await findFile.getByText("1 / 1").waitFor();assert.equal(await number.inputValue(),"2");
      const [download]=await Promise.all([page.waitForEvent("download"),pane.getByRole("link",{name:"下载文件"}).click()]);
      assert.equal(download.suggestedFilename(),"sample.pdf");
      assert.deepEqual(await readFile(await download.path()),await readFile(join(cwd,"sample.pdf")));
      await pane.getByRole("tab",{name:"工作区文件",exact:true}).click();
      await findFile.waitFor({state:"detached"});
      const ranges:number[]=[];
      page.on("response",r=>{if(r.url().includes("/api/office/"))ranges.push(Number(r.headers()["content-length"]));});
      await pane.getByRole("button",{name:"slides.pptx",exact:true}).click();
      await number.waitFor();assert.ok(await prev.isDisabled());
      assert.equal(await pane.locator(".de-bar").count(),0);
      await next.click();assert.equal(await number.inputValue(),"2");
      await number.fill("5");await number.press("Enter");await pane.locator('[data-slide="5"]').waitFor();
      assert.ok(await next.isDisabled());
      await prev.click();assert.equal(await number.inputValue(),"4");
      assert.ok(ranges.length>0&&ranges.reduce((sum,n)=>sum+n,0)<2*1024*1024);
      await pane.getByRole("tab",{name:"sample.pdf",exact:true}).click();
      await pane.locator('[data-page-number="2"][aria-current="page"] canvas').first().waitFor();
      assert.equal(await number.inputValue(),"2");
      await pane.getByRole("tab",{name:"slides.pptx",exact:true}).click();
      await page.waitForFunction(()=>{
        const slide=document.querySelector('.de-scroll [data-slide="4"]');
        return slide&&Math.abs(slide.getBoundingClientRect().top-slide.closest(".de-scroll")!.getBoundingClientRect().top)<10;
      });
      assert.equal(await number.inputValue(),"4");
      await pane.getByRole("button",{name:"关闭 slides.pptx",exact:true}).click();
      await pane.getByRole("button",{name:"关闭 sample.pdf",exact:true}).click();
      await fileLink.click();await pane.getByRole("tab",{name:"hello.txt",selected:true}).waitFor();
      const launches:any[]=[];await page.route(`**/api/workspaces/${w.id}/open`,async route=>{
        const data=route.request().postDataJSON();
        if(data.directoryOnly&&!data.path.endsWith("/html"))return route.continue();
        launches.push(data);await route.fulfill({json:{opened:true}});
      });
      const folder=page.getByRole("button",{name:"目录",exact:true});
      await Promise.all([page.waitForResponse(`**/api/workspaces/${w.id}/open`),folder.click()]);
      assert.deepEqual(launches.at(-1),{applicationId:"file-manager",path:join(cwd,"html").replaceAll("\\","/"),directoryOnly:true});
      await Promise.all([page.waitForResponse(previewRoute),folder.click({button:"right"})]);await menu.getByRole("menuitem",{name:"在资源管理器打开"}).waitFor();
      assert.equal(await menu.getByRole("menuitem",{name:"用默认应用打开"}).count(),0);await page.keyboard.press("Escape");
      let appQueries=0;page.on("request",request=>{if(new URL(request.url()).pathname==="/api/applications")appQueries++;});
      await page.evaluate(()=>localStorage.setItem("pi-desk.open-file-with","cursor"));
      const filePath=join(cwd,"hello.txt").replaceAll("\\","/");
      const copyRoute=`**/api/files/${w.id}/copy`;
      await page.route(copyRoute,route=>route.fulfill({json:{copied:true}}),{times:1});
      await fileLink.click({button:"right"});await menu.getByRole("menuitem",{name:"复制",exact:true}).waitFor();
      assert.deepEqual((await menu.getByRole("menuitem").allTextContents()).slice(0,3),["在右侧预览","复制","用默认应用打开"]);
      const [copy]=await Promise.all([page.waitForRequest(copyRoute),menu.getByRole("menuitem",{name:"复制",exact:true}).click()]);
      assert.deepEqual(copy.postDataJSON(),{path:filePath});
      await fileLink.click({button:"right"});
      await Promise.all([page.waitForResponse(`**/api/workspaces/${w.id}/open`),menu.getByRole("menuitem",{name:"用默认应用打开",exact:true}).click()]);
      assert.deepEqual(launches.at(-1),{applicationId:"default",path:filePath});
      await pane.getByRole("button",{name:"显示目录树",exact:true}).click();
      const tree=pane.getByRole("complementary",{name:"目录树",exact:true});
      await tree.getByRole("button",{name:"hello.txt",exact:true}).click({button:"right"});
      await Promise.all([page.waitForResponse(`**/api/workspaces/${w.id}/open`),menu.getByRole("menuitem",{name:"在资源管理器打开",exact:true}).click()]);
      assert.deepEqual(launches.at(-1),{applicationId:"file-manager",path:filePath});
      assert.equal(await page.evaluate(()=>localStorage.getItem("pi-desk.open-file-with")),"cursor");
      assert.equal(appQueries,0,"chat and tree menus reuse the application list");
      const hideTree=pane.getByRole("button",{name:"隐藏目录树",exact:true});
      await tree.getByRole("button",{name:"html",exact:true}).click();
      await tree.getByRole("button",{name:"index.html",exact:true}).waitFor();
      await hideTree.click();
      await writeFile(join(cwd,"tree-new.txt"),"new");
      await writeFile(join(cwd,"html","tree-child.txt"),"child");
      await pane.getByRole("button",{name:"显示目录树",exact:true}).click();
      await tree.getByRole("button",{name:"tree-new.txt",exact:true}).waitFor();
      await tree.getByRole("button",{name:"tree-child.txt",exact:true}).waitFor();
      await pane.getByRole("tabpanel",{name:"hello.txt",exact:true}).waitFor();
      await hideTree.click();
      await page.getByRole("button",{name:"二进制",exact:true}).click({button:"right"});await menu.getByText("此文件格式暂不支持预览",{exact:true}).waitFor();assert.equal(await menu.getByRole("menuitem",{name:"复制文本内容",exact:true}).count(),0);await page.keyboard.press("Escape");
      const web=page.getByRole("link",{name:"网页",exact:true}),before=(await request("/browser")).data.tabs.length;await web.click();await pane.getByRole("tab",{name:"Sidebar fixture",exact:true}).waitFor();assert.equal((await request("/browser")).data.tabs.length,before,"normal URL clicks reuse the managed browser tab");
      await web.click({button:"right"});await menu.getByRole("menuitem",{name:"复制链接",exact:true}).click();assert.equal(await page.evaluate(()=>(window as any).copied),`http://127.0.0.1:${modelPort}/sidebar`);
      await web.click({button:"right"});await menu.getByRole("menuitem",{name:"在新标签中打开",exact:true}).click();await pane.getByRole("tab",{name:"Sidebar fixture",exact:true}).nth(1).waitFor();assert.equal((await request("/browser")).data.tabs.length,before+1);
      await web.click({button:"right"});await Promise.all([page.waitForResponse("**/api/open-url"),menu.getByRole("menuitem",{name:"用系统默认浏览器打开",exact:true}).click()]);assert.equal(external,1);
      const inlineURL=page.getByRole("link",{name:`http://127.0.0.1:${modelPort}/sidebar`,exact:true});
      await Promise.all([page.waitForResponse("**/api/open-url"),inlineURL.click({modifiers:["Control"]})]);assert.equal(external,2);
      await page.route("**/api/browser",route=>route.fulfill({status:503,json:{error:"unavailable"}}));
      await Promise.all([page.waitForResponse("**/api/open-url"),inlineURL.click()]);assert.equal(external,3);await page.unroute("**/api/browser");
      const redirected=page.getByRole("link",{name:"重定向",exact:true});await redirected.click();await pane.getByRole("tab",{name:"Sidebar fixture",exact:true}).nth(2).waitFor();const redirectedCount=(await request("/browser")).data.tabs.length;await redirected.click();await pane.getByRole("tab",{name:"Sidebar fixture",exact:true,selected:true}).waitFor();assert.equal((await request("/browser")).data.tabs.length,redirectedCount,"redirected links reuse the original requested URL");
      await page.getByRole("button",{name:"./html/index.html",exact:true}).click();const html=page.frameLocator('iframe[title="HTML 网页预览"]');await html.getByRole("heading",{name:"HTML fixture ready",exact:true}).waitFor();assert.equal(await html.getByRole("heading").evaluate(node=>getComputedStyle(node).color),"rgb(12, 34, 56)");assert.equal(await html.getByRole("heading").evaluate(()=>{try{return Boolean(parent.document.body);}catch{return false;}}),false,"HTML scripts cannot access the app document");
      await pane.getByRole("button",{name:"文件显示方式",exact:true}).click();await page.getByRole("menuitemradio",{name:"源代码",exact:true}).click();assert.equal(await pane.locator('iframe[title="HTML 网页预览"]').count(),0);assert.match((await pane.getByRole("tabpanel",{name:"index.html",exact:true}).textContent())!,/main.js/);await pane.getByRole("button",{name:"文件显示方式",exact:true}).click();await page.getByRole("menuitemradio",{name:"网页效果",exact:true}).click();await html.getByRole("heading",{name:"HTML fixture ready",exact:true}).waitFor();assert.deepEqual(errors,[]);
      // Reopening restores the selected preview. Start is shown when there are no tools open.
      await pane.getByRole("button",{name:"收起右侧面板",exact:true}).click();await page.getByRole("button",{name:"打开右侧面板",exact:true}).click();await pane.getByRole("tab",{name:"index.html",exact:true,selected:true}).waitFor();assert.equal(await pane.getByRole("tab",{name:"开始",exact:true}).count(),0);
      await pane.getByRole("button",{name:"收起右侧面板",exact:true}).click();await pane.waitFor({state:"detached"});
      await page.evaluate(key=>localStorage.removeItem(key),`pi-desk.layout.${w.id}`);await openStart();
      await pane.getByRole("button",{name:"关闭开始页",exact:true}).click();await pane.waitFor({state:"detached"});
      await page.setViewportSize({width:375,height:812});await page.getByRole("button",{name:"文件",exact:true}).click();await pane.getByRole("tabpanel",{name:"hello.txt",exact:true}).waitFor();assert.deepEqual(await pane.getByRole("tab").allTextContents(),["hello.txt"]);await pane.getByRole("button",{name:"关闭 hello.txt",exact:true}).click();await pane.waitFor({state:"detached"});assert.deepEqual(errors,[]);
    }catch(error){await page.screenshot({path:join(temp,"resource-menu-failure.png")}).catch(()=>{});throw error;}finally{await browser.close();await request("/browser",{action:"stop"});await request(`/sessions/${linked.id}`,undefined,"DELETE");}
  });
  const { git } = await import("./subagents.ts"); await git(cwd,["init","-b","main"]); await git(cwd,["config","user.name","Test"]); await git(cwd,["config","user.email","test@localhost"]); await git(cwd,["add","."]); await git(cwd,["commit","-m","fixture"]);
  await writeFile(join(cwd,"hello.txt"),"staged line\n"); await git(cwd,["add","hello.txt"]); await writeFile(join(cwd,"hello.txt"),"unstaged line\n");
  const diffs=(await request(`/git/${w.id}`)).data; assert.match(diffs.staged,/\+staged line/); assert.match(diffs.unstaged,/\+unstaged line/);
  const authSave=await request("/models",{operation:"api_key",provider:"mock",key:"local-test-auth"}); assert.equal(authSave.status,200); assert.ok(!JSON.stringify(authSave.data).includes("local-test-auth")); assert.match(await readFile(join(agent,"auth.json"),"utf8"),/local-test-auth/);
  assert.equal((await request("/models",{operation:"logout",provider:"mock"})).status,200);
  const stateBeforeProbe=(await request("/state")).data;
  const probe=await request("/models/test",{provider:"mock",model:"mock"});assert.equal(probe.status,200,JSON.stringify(probe.data));assert.ok(probe.data.durationMs>=0);
  assert.equal((await request("/models/test",{provider:"mock",model:"missing"})).status,400);
  assert.equal((await request("/models/test",{provider:123,model:"mock"})).status,400);
  assert.deepEqual((await request("/state")).data,stateBeforeProbe,"model connection probes do not create or alter conversations");
  const beforeDraftConfig=await readFile(join(agent,"models.json"),"utf8"),draftProvider={id:"draft-fixture",api:"openai-completions",baseUrl:`http://127.0.0.1:${modelPort}/v1`,apiKey:"draft-secret-key",headers:{"X-Private":"draft-header-secret"}};
  const discovered=await request("/models/discover",{provider:draftProvider});assert.equal(discovered.status,200,JSON.stringify(discovered.data));assert.deepEqual(discovered.data.map((m:any)=>m.id),["discovered-one","discovered-two"]);
  const streamed=await authenticatedFetch(origin+"/api/models/test?stream=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({provider:draftProvider.id,model:"draft-model",prompt:"editable probe prompt",draft:{provider:draftProvider,model:{id:"draft-model",contextWindow:64000,maxTokens:1000}}})});
  assert.equal(streamed.status,200);const probeLogs=await streamed.text(),events=probeLogs.trim().split("\n").map(line=>JSON.parse(line));
  assert.ok(events.some(e=>e.kind==="request"&&JSON.stringify(e.data).includes("editable probe prompt")),probeLogs);assert.ok(events.some(e=>e.kind==="response"&&e.data.status===200));assert.ok(events.some(e=>e.kind==="output"));assert.ok(events.some(e=>e.kind==="result"));assert.ok(probeLogs.includes("draft-secret-key")&&probeLogs.includes("draft-header-secret"),"connection diagnostics preserve raw credentials");
  assert.deepEqual(events.find(e=>e.kind==="info").data.proxy,{source:"global",mode:"direct"});
  const closed=createServer();closed.listen(0,"127.0.0.1");await once(closed,"listening");const closedPort=(closed.address() as {port:number}).port;await new Promise<void>(resolve=>closed.close(()=>resolve()));
  const failedProbe=await authenticatedFetch(origin+"/api/models/test?stream=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({provider:draftProvider.id,model:"draft-model",draft:{provider:{...draftProvider,baseUrl:`http://127.0.0.1:${closedPort}/v1`},model:{id:"draft-model",contextWindow:64000,maxTokens:1000}}})});
  const failureEvents=(await failedProbe.text()).trim().split("\n").map(line=>JSON.parse(line)),failure=failureEvents.find(e=>e.kind==="error").data;
  assert.equal(failureEvents.filter(e=>e.kind==="error").length,1);assert.equal(failure.error.cause.cause.code,"ECONNREFUSED");assert.equal(failure.error.cause.cause.address,"127.0.0.1");assert.equal(failure.error.cause.cause.port,closedPort);assert.ok(failure.error.cause.stack);assert.equal(failure.proxy.mode,"direct");assert.equal(failure.aborted,false);
  assert.equal(await readFile(join(agent,"models.json"),"utf8"),beforeDraftConfig,"discovering and probing drafts do not save configuration");
  assert.equal((await request("/models/selection",{provider:"mock",models:[]})).status,400,"the default model cannot be removed from the picker");
  const imported=await request("/model-config",{operation:"import",createProvider:true,provider:{...draftProvider,id:"import-fixture"},models:discovered.data});assert.equal(imported.status,200,JSON.stringify(imported.data));
  assert.equal((await request("/models/selection",{provider:"import-fixture",models:["discovered-one"]})).status,200);
  const selectedCatalog=(await request("/models")).data;assert.deepEqual(selectedCatalog.models.filter((m:any)=>m.provider==="import-fixture").map((m:any)=>m.id),["discovered-one"]);assert.equal(selectedCatalog.allModels.filter((m:any)=>m.provider==="import-fixture").length,2);
  assert.deepEqual(JSON.parse(await readFile(join(temp,"desk/state.json"),"utf8")).preferences.modelSelection["import-fixture"],["discovered-one"]);
  const settingsWithDefault=await readFile(join(agent,"settings.json"),"utf8"),withoutDefault=JSON.parse(settingsWithDefault);delete withoutDefault.defaultProvider;delete withoutDefault.defaultModel;await writeFile(join(agent,"settings.json"),JSON.stringify(withoutDefault));
  assert.equal((await request("/models/selection",{provider:"mock",models:[]})).status,200);
  const autoSelected=(await request("/sessions",{workspaceId:w.id,mode:"minimal"})).data;
  assert.equal((await request(`/sessions/${autoSelected.id}`)).data.model,"import-fixture/discovered-one","automatic model choice for a new conversation respects imported models");
  await writeFile(join(agent,"settings.json"),settingsWithDefault);assert.equal((await request("/models/selection",{provider:"mock",models:["mock"]})).status,200);
  const beforeInvalidImport=await readFile(join(agent,"models.json"),"utf8");assert.equal((await request("/model-config",{operation:"import",provider:{...draftProvider,id:"import-fixture"},models:[discovered.data[0],{id:"invalid",contextWindow:-1,maxTokens:10}]})).status,400);assert.equal(await readFile(join(agent,"models.json"),"utf8"),beforeInvalidImport);
  const importProvider=(await request("/model-config")).data.providers.find((p:any)=>p.id==="import-fixture"),importModels=JSON.parse(beforeInvalidImport).providers["import-fixture"].models;
  assert.equal((await request("/proxy",{provider:"import-fixture",proxy:null})).status,200);
  const providerRenamed=await request("/model-config",{operation:"save_provider",originalProvider:"import-fixture",provider:{...importProvider,id:"import-renamed",apiKey:"provider-visible-key"}});
  assert.equal(providerRenamed.status,200,JSON.stringify(providerRenamed.data));assert.equal(providerRenamed.data.providers.find((p:any)=>p.id==="import-renamed").apiKey,"provider-visible-key");
  assert.deepEqual(JSON.parse(await readFile(join(agent,"models.json"),"utf8")).providers["import-renamed"].models,importModels);
  const renamedPreferences=(await request("/state")).data.preferences;assert.deepEqual(renamedPreferences.modelSelection["import-renamed"],["discovered-one"]);assert.equal(renamedPreferences.modelSelection["import-fixture"],undefined);assert.equal(renamedPreferences.proxy.providers["import-renamed"],null);assert.equal(renamedPreferences.proxy.providers["import-fixture"],undefined);
  const beforeInvalidProvider=await readFile(join(agent,"models.json"),"utf8");assert.equal((await request("/model-config",{operation:"save_provider",provider:{...importProvider,id:"import-renamed",baseUrl:"file:///invalid"}})).status,400);assert.equal(await readFile(join(agent,"models.json"),"utf8"),beforeInvalidProvider);
  assert.equal((await request("/model-config",{operation:"delete_provider",provider:"import-renamed"})).status,200);
  await t.test("custom imports use exact SDK matches without overwriting explicit capabilities", async () => {
    const provider={...draftProvider,id:"capability-fixture",api:"openai-responses"};
    const match=(await request("/models/capabilities?api=openai-responses&id=gpt-5.4")).data;
    assert.equal(match.provider,"openai");assert.ok(match.input.includes("image")&&match.reasoning);
    assert.equal((await request("/models/capabilities?api=anthropic-messages&id=gpt-5.4")).data,null);
    const models=[{id:"gpt-5.4"},{id:"gpt-5.2",reasoning:false,contextWindow:32000,maxTokens:4000,input:["text"]},{id:"pilot-gpt-5.4"}];
    const imported=await request("/model-config",{operation:"import",createProvider:true,provider,models});
    assert.equal(imported.status,200,imported.data.error);
    const saved=imported.data.providers.find((p:any)=>p.id===provider.id).models;
    for(const key of ["input","reasoning","thinkingLevelMap","contextWindow","maxTokens"])assert.deepEqual(saved[0][key],match[key]);
    for(const key of ["input","reasoning","contextWindow","maxTokens"])assert.deepEqual(saved[1][key],models[1][key]);
    assert.equal(saved[1].thinkingLevelMap,undefined);assert.deepEqual(saved[2].input,["text"]);assert.equal(saved[2].reasoning,false);
    const again=await request("/model-config",{operation:"import",provider,models:models.map(({id})=>({id}))});
    assert.equal(again.data.providers.find((p:any)=>p.id===provider.id).models[1].contextWindow,32000);
    assert.equal((await request("/model-config",{operation:"delete_provider",provider:provider.id})).status,200);
  });
  await t.test("Astra imports without capability metadata use the SDK's supported thinking levels", async () => {
    const provider={...draftProvider,id:"astra-fixture",api:"openai-responses",baseUrl:`http://127.0.0.1:${modelPort}/astra`};
    const model={id:"gpt-6.3-astra",reasoning:false};
    const probe=await request("/models/test",{provider:provider.id,model:model.id,draft:{provider,model}});
    assert.equal(probe.status,200,JSON.stringify(probe.data));
    const imported=await request("/model-config",{operation:"import",createProvider:true,provider,models:[model]});
    assert.equal(imported.status,200,JSON.stringify(imported.data));
    const astra=imported.data.catalog.models.find((m:any)=>m.provider===provider.id);
    assert.deepEqual(astra.thinkingLevels,["low","medium","high","xhigh","max"]);
    const options={workspaceId:w.id,mode:"minimal",model:`${provider.id}/${model.id}`};
    assert.equal((await request("/sessions",{...options,thinking:"off"})).status,400);
    const session=await request("/sessions",{...options,thinking:"xhigh"});
    assert.equal((await request(`/sessions/${session.data.id}`)).data.thinking,"xhigh");
    assert.equal((await request("/model-config",{operation:"delete_provider",provider:provider.id})).status,200);
  });
  await t.test("Fable 5.2 import uses adaptive thinking for draft probes and sessions", async () => {
    const provider={id:"fable-fixture",api:"anthropic-messages",baseUrl:`http://127.0.0.1:${modelPort}/fable`,apiKey:"fable-fixture-key"};
    const loaded=await request("/models/discover",{provider});
    assert.equal(loaded.status,200,JSON.stringify(loaded.data));
    const model=loaded.data[0];
    assert.equal(model.id,"claude-fable-5-2");
    const draft=await request("/models/test",{provider:provider.id,model:model.id,draft:{provider,model:{...model,reasoning:true}}});
    assert.equal(draft.status,200,JSON.stringify(draft.data));
    assert.equal(draft.data.text,"Fable test passed");
    assert.equal(fableRequests.at(-1).thinking.type,"adaptive");
    assert.equal(fableRequests.at(-1).output_config.effort,"low");

    const imported=await request("/model-config",{operation:"import",createProvider:true,provider,models:[model]});
    assert.equal(imported.status,200,JSON.stringify(imported.data));
    const importedModel=imported.data.catalog.models.find((m:any)=>m.provider===provider.id&&m.id===model.id);
    assert.ok(importedModel.thinkingLevels.includes("xhigh"));
    assert.ok(!importedModel.thinkingLevels.includes("off"));
    const modelsPath=join(agent,"models.json"),document=JSON.parse(await readFile(modelsPath,"utf8"));
    const saved=document.providers[provider.id].models[0];
    assert.equal(saved.compat.forceAdaptiveThinking,true);
    assert.equal(saved.thinkingLevelMap.off,null);

    const created=await request("/sessions",{workspaceId:w.id,mode:"minimal",model:`${provider.id}/${model.id}`,thinking:"xhigh"});
    assert.equal(created.status,200,JSON.stringify(created.data));
    assert.equal((await request(`/sessions/${created.data.id}/prompt`,{text:"Fable session test"})).status,202);
    let snapshot:any;
    for(let i=0;i<60;i++){
      snapshot=(await request(`/sessions/${created.data.id}`)).data;
      if(snapshot.record.status==="error"||snapshot.messages.some((message:any)=>message.role==="assistant"))break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(snapshot.record.error,undefined);
    assert.ok(snapshot.messages.some((message:any)=>message.role==="assistant"&&message.content.some((block:any)=>block.text==="Fable test passed")));
    assert.equal(fableRequests.at(-1).thinking.type,"adaptive");
    assert.equal(fableRequests.at(-1).output_config.effort,"xhigh");

    delete saved.compat;
    delete saved.thinkingLevelMap;
    await writeFile(modelsPath,JSON.stringify(document));
    assert.equal((await request("/models/test",{provider:provider.id,model:model.id})).status,200);
    assert.equal(fableRequests.at(-1).thinking.type,"adaptive","previously imported models use adaptive thinking when probed again");
    const legacyCatalog=(await request("/models")).data.models.find((m:any)=>m.provider===provider.id);
    assert.ok(legacyCatalog.thinkingLevels.includes("max"),"the picker exposes Max for older Fable imports");
    const legacySession=await request(`/sessions/${created.data.id}/reload`,{});
    assert.equal(legacySession.status,200,JSON.stringify(legacySession.data));
    assert.ok(legacySession.data.thinkingLevels.includes("max"));
    assert.ok(!legacySession.data.thinkingLevels.includes("off"));
    const selection=await request(`/sessions/${created.data.id}?configuration=1`,{thinking:"max"},"PATCH");
    assert.equal(selection.status,200,JSON.stringify(selection.data));
    assert.equal(selection.data.thinking,"max");
    const nextReply=await request(`/sessions/${created.data.id}/prompt`,{text:"Use Max with old Fable settings"});
    assert.equal(nextReply.status,202);
    for(let i=0;i<60&&fableRequests.at(-1).output_config.effort!=="max";i++) {
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(fableRequests.at(-1).output_config.effort,"max");
    assert.equal((await request("/model-config",{operation:"delete_provider",provider:provider.id})).status,200);
  });
  // Model CRUD stays in Pi's native files, keeps secrets private, and defaults affect new sessions.
  const configUrl = "/model-config";
  const nativeModels = JSON.parse(await readFile(join(agent,"models.json"),"utf8")); nativeModels.customRoot = {preserve:true};
  await writeFile(join(agent,"models.json"),JSON.stringify(nativeModels));
  const provider = {id:"custom",api:"openai-completions",baseUrl:`http://127.0.0.1:${modelPort}/v1`,apiKey:"model-config-secret",headers:{"X-Private":"header-config-secret"},compat:{supportsStore:false},customProvider:true};
  const modelConfig = {id:"alpha",name:"Alpha",contextWindow:64000,maxTokens:1000,reasoning:true,input:["text","image"],thinkingLevelMap:{high:"high"},inputLimits:{images:{resize:{maxWidth:1200}}},cost:{input:1,output:2,cacheRead:0,cacheWrite:0},customModel:true};
  const added = await request(configUrl,{operation:"save",createProvider:true,provider,model:modelConfig,compaction:{reserveTokens:0,keepRecentTokens:300}});
  assert.equal(added.status,200,JSON.stringify(added.data)); assert.ok(added.data.catalog.models.some((m:any)=>m.provider==="custom"&&m.id==="alpha"));
  assert.ok(!JSON.stringify(added.data).includes("header-config-secret"));
  const managed=added.data.providers.find((p:any)=>p.id==="custom"); assert.equal(managed.apiKey,"model-config-secret"); assert.equal(managed.hasApiKey,true); assert.equal(managed.headers["X-Private"],"[已保存]");
  assert.equal((await request(configUrl,{operation:"default",provider:"custom",model:"alpha"})).status,200);
  const newSession=(await request("/sessions",{workspaceId:w.id,mode:"minimal"})).data;
  assert.equal((await request(`/sessions/${newSession.id}`)).data.model,"custom/alpha");
  assert.equal((await request(`/sessions/${session.id}`)).data.model,"mock/mock");
  const modelEdited=await request(configUrl,{operation:"save",originalProvider:"custom",originalModel:"alpha",provider:{...managed,id:"renamed"},model:{...managed.models[0],id:"beta",name:"Beta"},compaction:{reserveTokens:0,keepRecentTokens:400}});
  assert.equal(modelEdited.status,200,JSON.stringify(modelEdited.data)); assert.equal(modelEdited.data.catalog.defaultProvider,"renamed"); assert.equal(modelEdited.data.catalog.defaultModel,"beta");
  let document=JSON.parse(await readFile(join(agent,"models.json"),"utf8")), settings=JSON.parse(await readFile(join(agent,"settings.json"),"utf8"));
  assert.equal(document.customRoot.preserve,true); assert.equal(document.providers.renamed.apiKey,"model-config-secret"); assert.equal(document.providers.renamed.headers["X-Private"],"header-config-secret");
  assert.equal(document.providers.renamed.models[0].cost.output,2); assert.equal(document.providers.renamed.models[0].customModel,true); assert.equal(document.providers.renamed.models[0].inputLimits.images.resize.maxWidth,1200);
  assert.equal(settings.retry.enabled,false); assert.deepEqual(settings.compaction.modelOverrides["renamed/beta"],{reserveTokens:0,keepRecentTokens:400}); assert.ok(!settings.compaction.modelOverrides["custom/alpha"]);
  const beforeInvalid=await readFile(join(agent,"models.json"),"utf8");
  assert.equal((await request(configUrl,{operation:"save",createProvider:true,provider:{...provider,id:"renamed"},model:{...modelConfig,id:"new-model"}})).status,400);
  assert.equal((await request(configUrl,{operation:"save",createProvider:true,provider:{...provider,id:"anthropic"},model:modelConfig})).status,400);
  assert.equal((await request(configUrl,{operation:"save",provider:{...provider,id:"renamed"},model:{...modelConfig,id:"beta"}})).status,400);
  assert.equal((await request(configUrl,{operation:"save",provider:{...provider,id:"bad"},model:{...modelConfig,maxTokens:64001}})).status,400);
  assert.equal((await request(configUrl,{operation:"save",provider:{...provider,id:"bad",baseUrl:"file:///bad"},model:modelConfig})).status,400);
  assert.equal((await request(configUrl,{operation:"save",provider:{...provider,id:"__proto__"},model:modelConfig})).status,400);
  assert.equal((await request(configUrl,{operation:"save",provider:{...provider,id:"bad"},model:{...modelConfig,inputLimits:{images:{resize:{maxWidth:-1}}}}})).status,400);
  assert.equal((await request(configUrl,{operation:"default",provider:"missing",model:"missing"})).status,400);
  assert.equal(await readFile(join(agent,"models.json"),"utf8"),beforeInvalid);
  const renamedProvider=modelEdited.data.providers.find((p:any)=>p.id==="renamed");
  const second=await request(configUrl,{operation:"save",provider:renamedProvider,model:{...modelConfig,id:"gamma"},compaction:{reserveTokens:200}}); assert.equal(second.status,200);
  assert.equal(second.data.providers.find((p:any)=>p.id==="renamed").models.length,2);
  const modelsBeforeProviderSave=JSON.parse(await readFile(join(agent,"models.json"),"utf8")).providers.renamed.models,settingsBeforeProviderSave=JSON.parse(await readFile(join(agent,"settings.json"),"utf8"));
  assert.equal((await request(configUrl,{operation:"save_provider",provider:second.data.providers.find((p:any)=>p.id==="renamed")})).status,200);
  assert.deepEqual(JSON.parse(await readFile(join(agent,"models.json"),"utf8")).providers.renamed.models,modelsBeforeProviderSave);assert.deepEqual(JSON.parse(await readFile(join(agent,"settings.json"),"utf8")),settingsBeforeProviderSave,"saving provider settings preserves every model and compaction override");
  assert.equal((await request(configUrl,{operation:"delete_model",provider:"renamed",model:"beta"})).status,400);
  assert.equal((await request(configUrl,{operation:"default",provider:"mock",model:"mock"})).status,200);
  assert.equal((await request(configUrl,{operation:"delete_model",provider:"renamed",model:"beta"})).status,200);
  settings=JSON.parse(await readFile(join(agent,"settings.json"),"utf8")); assert.equal(settings.defaultModel,"mock"); assert.equal(settings.defaultProvider,"mock"); assert.ok(!settings.compaction.modelOverrides["renamed/beta"]);
  assert.equal((await request(`/sessions/${newSession.id}/prompt`,{text:"deleted model must not run"})).status,400);
  let currentProvider=(await request(configUrl)).data.providers.find((p:any)=>p.id==="renamed");
  assert.deepEqual(currentProvider.models.map((m:any)=>m.id),["gamma"]);
  assert.equal((await request(configUrl,{operation:"save",originalProvider:"renamed",originalModel:"gamma",provider:currentProvider,model:currentProvider.models[0],clearApiKey:true})).status,200);
  assert.ok(JSON.parse(await readFile(join(agent,"models.json"),"utf8")).providers.renamed.apiKey,"the removed clearApiKey option cannot erase credentials");
  currentProvider=(await request(configUrl)).data.providers.find((p:any)=>p.id==="renamed");
  assert.equal((await request(configUrl,{operation:"save",originalProvider:"renamed",originalModel:"gamma",provider:{...currentProvider,apiKey:"replacement-secret"},model:currentProvider.models[0],compaction:{reserveTokens:200}})).status,200);
  assert.equal((await request(configUrl,{operation:"default",provider:"renamed",model:"gamma"})).status,200);
  assert.equal((await request(configUrl,{operation:"delete_provider",provider:"renamed"})).status,400);
  assert.equal((await request(configUrl,{operation:"default",provider:"mock",model:"mock"})).status,200);
  assert.equal((await request(configUrl,{operation:"delete_provider",provider:"renamed"})).status,200);
  settings=JSON.parse(await readFile(join(agent,"settings.json"),"utf8")); assert.equal(settings.defaultProvider,"mock"); assert.equal(settings.defaultModel,"mock"); assert.ok(!settings.compaction.modelOverrides["renamed/gamma"]);

  assert.equal((await request(configUrl)).data.providers.some((p:any)=>p.id==="renamed"),false);
  const noAuth=await request(configUrl,{operation:"save",provider:{id:"unconfigured",api:"openai-completions",baseUrl:provider.baseUrl},model:modelConfig}); assert.equal(noAuth.status,200);
  assert.ok(noAuth.data.providers.some((p:any)=>p.id==="unconfigured")); assert.ok(!noAuth.data.catalog.models.some((m:any)=>m.provider==="unconfigured"));
  assert.equal((await request(configUrl,{operation:"default",provider:"unconfigured",model:"alpha"})).status,400);
  assert.equal((await request(configUrl,{operation:"delete_provider",provider:"unconfigured"})).status,200);
  const settingsBeforeCorruption=await readFile(join(agent,"settings.json"),"utf8"), modelsBeforeCorruption=await readFile(join(agent,"models.json"),"utf8");
  await writeFile(join(agent,"settings.json"),JSON.stringify({compaction:[]}));
  assert.equal((await request(configUrl,{operation:"delete_provider",provider:"mock"})).status,400); assert.equal(await readFile(join(agent,"models.json"),"utf8"),modelsBeforeCorruption);
  await writeFile(join(agent,"settings.json"),settingsBeforeCorruption);
  await writeFile(join(agent,"models.json"),JSON.stringify({providers:null}));
  assert.equal((await request(configUrl,{operation:"delete_provider",provider:"mock"})).status,400); assert.equal(await readFile(join(agent,"models.json"),"utf8"),JSON.stringify({providers:null}));
  await writeFile(join(agent,"models.json"),modelsBeforeCorruption);
  const preserved=await readFile(join(agent,"models.json"),"utf8"); await writeFile(join(agent,"models.json"),"{ invalid source");
  assert.equal((await request(configUrl,{operation:"delete_provider",provider:"mock"})).status,400); assert.equal(await readFile(join(agent,"models.json"),"utf8"),"{ invalid source");
  await writeFile(join(agent,"models.json"),"// Pi supports JSON comments and trailing commas\n"+preserved.replace(/}\s*$/,",}"));
  assert.equal((await request(configUrl)).status,200); await writeFile(join(agent,"models.json"),preserved);
  assert.equal((await request(configUrl,{operation:"default",provider:"mock",model:"mock"})).status,200);
  const resourceUrl=`/resources/${w.id}?scope=project`;
  const legacyAgent = join(cwd, ".pi", "agents", "worker.md");
  await mkdir(dirname(legacyAgent), { recursive: true });
  await writeFile(legacyAgent, "Existing Agent file");
  assert.ok(!(await request(resourceUrl)).data.files.includes("agents/worker.md"));
  assert.equal((await request(resourceUrl + "&path=agents/worker.md")).status, 400);
  assert.equal((await request(resourceUrl, { operation: "save", path: "agents/worker.md", text: "Updated", overwrite: true })).status, 400);
  assert.equal((await request(resourceUrl, { operation: "delete", path: "agents/worker.md" })).status, 400);
  assert.equal(await readFile(legacyAgent, "utf8"), "Existing Agent file");
  assert.equal((await request(`/sessions/${session.id}/agents`)).status, 404);
  const skillsUrl=`/skills/${w.id}`, skillList=await request(skillsUrl);assert.equal(skillList.status,200);
  for(const [,name] of skillFixtures)assert.ok(skillList.data.some((s:any)=>s.name===name));
  const shared=skillList.data.filter((s:any)=>s.name==="pi-desk-shared");assert.equal(shared.length,1);assert.equal(shared[0].description,"Project description");
  assert.equal(shared[0].path,join(cwd,".pi","skills","pi-desk-shared","SKILL.md"));assert.ok(!JSON.stringify(skillList.data).includes("Full body fixture"));
  const skillDetail=await request(skillsUrl+`?path=${encodeURIComponent(shared[0].path)}`);assert.equal(skillDetail.status,200);assert.equal(skillDetail.data.text,await readFile(shared[0].path,"utf8"));
  assert.equal((await request(skillsUrl+`?path=${encodeURIComponent(join(agent,"auth.json"))}`)).status,400);
  assert.equal((await request(resourceUrl,{operation:"save",path:"skills/new/SKILL.md",text:"must not create"})).status,400);
  assert.equal((await request(resourceUrl,{operation:"delete",path:"skills/pi-desk-shared/SKILL.md"})).status,400);assert.equal(await readFile(shared[0].path,"utf8"),skillDetail.data.text);
  assert.ok(skillList.data.every((s:any)=>s.enabled===true));
  const disabledSkill=await request(skillsUrl,{operation:"toggle",path:shared[0].path,enabled:false});assert.equal(disabledSkill.status,200);assert.equal(disabledSkill.data.skills.find((s:any)=>s.name==="pi-desk-shared").enabled,false);
  assert.ok((await request("/state")).data.preferences.disabledSkills.includes("pi-desk-shared"));
  assert.ok(JSON.parse(await readFile(join(temp,"desk","state.json"),"utf8")).preferences.disabledSkills.includes("pi-desk-shared"));
  assert.equal((await request(skillsUrl+`?path=${encodeURIComponent(shared[0].path)}`)).status,200);
  assert.equal((await request(skillsUrl,{operation:"toggle",path:shared[0].path,enabled:"false"})).status,400);
  assert.equal((await request(skillsUrl,{operation:"delete",path:join(agent,"auth.json")})).status,400);
  assert.equal((await request(skillsUrl,{operation:"toggle",path:join(agent,"auth.json"),enabled:false})).status,400);
  const enabledSkill=await request(skillsUrl,{operation:"toggle",path:shared[0].path,enabled:true});assert.equal(enabledSkill.status,200);assert.equal(enabledSkill.data.skills.find((s:any)=>s.name==="pi-desk-shared").enabled,true);
  const deletedSkill=await request(skillsUrl,{operation:"delete",path:shared[0].path});assert.equal(deletedSkill.status,200);await assert.rejects(access(shared[0].path));
  const fallbackSkill=deletedSkill.data.skills.find((s:any)=>s.name==="pi-desk-shared");assert.equal(fallbackSkill.path,join(agent,"skills","pi-desk-shared","SKILL.md"));await access(fallbackSkill.path);
  await assert.rejects(access(skillExtensionMarker));

  assert.equal((await request(resourceUrl,{operation:"save",path:"prompts/review.md",text:"Review this change"})).status,200);
  assert.equal((await request(resourceUrl+"&path=prompts/review.md")).data.text,"Review this change");
  assert.equal((await request(resourceUrl,{operation:"save",path:"prompts/../../outside.md",text:"bad"})).status,400);
  assert.equal((await request(resourceUrl,{operation:"save",path:"prompts/review.md",text:"overwrite"})).status,400);
  await request(resourceUrl,{operation:"mcp",config:{mcpServers:{probe:{command:"echo",env:{TOKEN:"secret-test-value"}}}}});
  const resourceList=(await request(resourceUrl)).data; assert.equal(resourceList.mcp.mcpServers.probe.env.TOKEN,"[已保存]"); assert.ok(!JSON.stringify(resourceList).includes("secret-test-value"));
  await request(resourceUrl,{operation:"mcp",config:resourceList.mcp}); assert.equal(JSON.parse(await readFile(join(cwd,".pi","mcp.json"),"utf8")).mcpServers.probe.env.TOKEN,"secret-test-value");
  {
  const mcpUrl=`/mcp/${w.id}`,mcpFile=join(agent,"mcp.json"),mcpProcess=join(temp,"mcp-manager.pid"),mcpCalled=join(temp,"mcp-manager.called"),mcpScript=join(temp,"mcp-manager.mjs");
  await writeFile(mcpScript,`import {createInterface} from 'node:readline';import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(mcpProcess)},String(process.pid));const lines=createInterface({input:process.stdin});lines.on('close',()=>process.exit());if(process.argv[2]==='fail'){console.error(process.env.TOKEN);process.exit(1);}lines.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined||process.argv[2]==='hang')return;const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'manager-fixture',version:'1.0'},instructions:'Local MCP manager fixture instructions'}:m.method==='tools/list'?(m.params?.cursor?{tools:[{name:'second',description:'Second page',inputSchema:{type:'object',properties:{}}}]}:{tools:[{name:'echo',description:'Echo fixture',inputSchema:{type:'object',properties:{message:{type:'string'}},required:['message']}}],nextCursor:'second-page'}):{};if(m.method==='tools/call')writeFileSync(${JSON.stringify(mcpCalled)},'unexpected');process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');});`);
  const mcpConfig={command:process.execPath,args:[mcpScript],description:"Manager fixture",env:{TOKEN:"mcp-manager-secret-value"}};
  assert.equal((await request(mcpUrl,{operation:"save",scope:"global",name:"manager",definition:mcpConfig})).status,200);
  await mkdir(join(temp,".pi"),{recursive:true});await writeFile(join(temp,".pi","mcp.json"),JSON.stringify({mcpServers:{parent:{command:"must-not-start"}}}));
  const emptyMcpProject=join(temp,"no-mcp-files");await mkdir(emptyMcpProject);const emptyMcpWorkspace=(await request("/workspaces",{path:emptyMcpProject,trusted:true})).data;assert.equal((await request(`/mcp/${emptyMcpWorkspace.id}`)).status,200);await assert.rejects(access(join(emptyMcpProject,".pi")));
  let managed=(await request(mcpUrl)).data;assert.ok(!managed.servers.some((s:any)=>s.name==="parent"));assert.equal(managed.servers.find((s:any)=>s.name==="manager").enabled,true);await assert.rejects(access(mcpProcess));
  let definition=(await request(mcpUrl+"?scope=global&name=manager")).data;assert.equal(definition.definition.env.TOKEN,"[已保存]");assert.ok(!JSON.stringify(managed).includes("mcp-manager-secret-value"));
  assert.equal((await request(mcpUrl,{operation:"save",scope:"project",name:"manager",definition:{enabled:false}})).status,200);
  managed=(await request(mcpUrl)).data;assert.equal(managed.servers.find((s:any)=>s.name==="manager").enabled,false);assert.equal(managed.servers.find((s:any)=>s.name==="manager").overridden,true);
  assert.equal((await request(mcpUrl+"?scope=global")).data.servers.find((s:any)=>s.name==="manager").enabled,true);
  const allMcp=(await request(mcpUrl+"?scope=all")).data;
  assert.deepEqual(allMcp.servers.filter((s:any)=>s.name==="manager").map((s:any)=>[s.scope,s.enabled]),[["project",false],["global",true]]);
  assert.ok(!JSON.stringify(allMcp).includes("mcp-manager-secret-value"));
  await request(mcpUrl,{operation:"toggle",scope:"global",name:"manager",enabled:false});await request(mcpUrl,{operation:"toggle",scope:"project",name:"manager",enabled:true});assert.equal((await request(mcpUrl)).data.servers.find((s:any)=>s.name==="manager").enabled,true);
  await request(mcpUrl,{operation:"delete",scope:"project",name:"manager"});assert.equal((await request(mcpUrl)).data.servers.find((s:any)=>s.name==="manager").enabled,false);
  definition=(await request(mcpUrl+"?scope=global&name=manager")).data;const beforeDebug=await readFile(mcpFile,"utf8");
  const debugged=await request(mcpUrl,{operation:"debug",scope:"global",name:"manager",original:"manager",revision:definition.revision,definition:{...definition.definition,description:"Unsaved debug content"}});assert.equal(debugged.status,200);assert.equal(debugged.data.state,"connected");assert.match(debugged.data.instructions,/manager fixture/);assert.deepEqual(debugged.data.tools.map((t:any)=>t.name),["echo","second"]);assert.ok(debugged.data.tools[0].inputSchema.properties.message);assert.equal(await readFile(mcpFile,"utf8"),beforeDebug);await assert.rejects(access(mcpCalled));
  // SDK shutdown allows 500 ms grace plus 2 s before SIGKILL; allow CI scheduling overhead.
  const waitFor=async(predicate:()=>Promise<boolean>)=>{const deadline=Date.now()+10000;while(Date.now()<deadline){if(await predicate())return;await new Promise(r=>setTimeout(r,30));}throw new Error("MCP fixture cleanup timed out");};const gone=(pid:number)=>{try{process.kill(pid,0);return false;}catch{return true;}};let probePid=Number(await readFile(mcpProcess,"utf8"));await waitFor(async()=>gone(probePid));
  const failed=await request(mcpUrl,{operation:"debug",scope:"global",name:"manager",original:"manager",definition:{...definition.definition,args:[mcpScript,"fail"]}});assert.ok(failed.data.error);assert.ok(!JSON.stringify(failed.data).includes("mcp-manager-secret-value"));
  const mcpHttp=createServer(async(req,res)=>{if(req.method!=="POST"){res.writeHead(405).end();return;}if(req.headers.authorization!=="Bearer mcp-http-secret"){res.writeHead(401).end();return;}const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const message=JSON.parse(Buffer.concat(chunks).toString());if(message.id===undefined){res.writeHead(202).end();return;}const result=message.method==="initialize"?{protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"HTTP fixture",version:"1"},instructions:"Streamable HTTP fixture instructions"}:{tools:[{name:"http_echo",description:"HTTP echo",inputSchema:{type:"object",properties:{}}}]};res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({jsonrpc:"2.0",id:message.id,result}));});mcpHttp.listen(0,"127.0.0.1");await once(mcpHttp,"listening");t.after(()=>{mcpHttp.close();mcpHttp.closeAllConnections();});
  await request(mcpUrl,{operation:"save",scope:"global",name:"http-manager",definition:{url:`http://127.0.0.1:${(mcpHttp.address() as {port:number}).port}/mcp`,headers:{Authorization:"Bearer mcp-http-secret"},enabled:false}});const httpDefinition=(await request(mcpUrl+"?scope=global&name=http-manager")).data;assert.equal(httpDefinition.definition.headers.Authorization,"[已保存]");const httpDebug=await request(mcpUrl,{operation:"debug",scope:"global",name:"http-manager",original:"http-manager",definition:httpDefinition.definition});assert.equal(httpDebug.data.state,"connected");assert.equal(httpDebug.data.tools[0].name,"http_echo");assert.match(httpDebug.data.instructions,/HTTP fixture/);assert.ok(!JSON.stringify(httpDebug).includes("mcp-http-secret"));
  probePid=Number(await readFile(mcpProcess,"utf8"));const cancelDebug=new AbortController();const cancelled=authenticatedFetch(origin+"/api"+mcpUrl,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"debug",scope:"global",name:"manager",original:"manager",definition:{...definition.definition,args:[mcpScript,"hang"]}}),signal:cancelDebug.signal});
  let hangingPid=0;
  await waitFor(async()=>{hangingPid=Number(await readFile(mcpProcess,"utf8"));return hangingPid>0&&hangingPid!==probePid;});
  cancelDebug.abort();await assert.rejects(cancelled);await waitFor(async()=>gone(hangingPid));
  const beforeInvalid=await readFile(mcpFile,"utf8");assert.equal((await request(mcpUrl,{operation:"save",scope:"global",name:"broken",definition:{command:123}})).status,400);assert.equal(await readFile(mcpFile,"utf8"),beforeInvalid);assert.equal((await request(mcpUrl,{operation:"save",scope:"global",name:"sse",definition:{type:"sse",url:"http://127.0.0.1/mcp"}})).status,400);
  assert.equal((await request(mcpUrl,{operation:"save",scope:"project",name:"override",definition:{enabled:false}})).status,400);
  assert.equal((await request(mcpUrl,{operation:"save",scope:"project",name:"auth",definition:{url:"http://127.0.0.1/mcp",auth:{provider:"mock"}}})).status,400);
  await request(mcpUrl,{operation:"save",scope:"global",name:"another",definition:{command:"not-started"}});assert.equal((await request(mcpUrl,{operation:"save",scope:"global",name:"manager",original:"manager",revision:definition.revision,definition:definition.definition})).status,400);
  const toggles=await Promise.all(["manager","another"].map(name=>request(mcpUrl,{operation:"toggle",scope:"global",name,enabled:false})));assert.ok(toggles.every(r=>r.status===200));assert.ok((await request(mcpUrl+"?scope=global")).data.servers.every((s:any)=>!s.enabled));
  await writeFile(mcpFile,"\uFEFF"+await readFile(mcpFile,"utf8"));assert.ok((await request(mcpUrl)).data.servers.some((s:any)=>s.name==="manager"));
  definition=(await request(mcpUrl+"?scope=global&name=manager")).data;assert.equal((await request(mcpUrl,{operation:"save",scope:"global",name:"renamed",original:"manager",revision:definition.revision,definition:definition.definition})).status,200);assert.equal(JSON.parse(await readFile(mcpFile,"utf8")).mcpServers.renamed.env.TOKEN,"mcp-manager-secret-value");
  await request(mcpUrl,{operation:"save",scope:"global",name:"constructor",definition:{command:"not-started",enabled:false}});assert.ok((await request(mcpUrl+"?scope=global")).data.servers.some((s:any)=>s.name==="constructor"));
  await request(mcpUrl,{operation:"delete",scope:"global",name:"renamed"});assert.ok(!(await request(mcpUrl)).data.servers.some((s:any)=>s.name==="renamed"));
  }
  const localPackage=join(temp,"local-package"); await mkdir(localPackage); await writeFile(join(localPackage,"package.json"),JSON.stringify({name:"pi-desk-test-resource",version:"1.0.0",pi:{extensions:["extension.ts"],skills:["skills"]}})); await writeFile(join(localPackage,"extension.ts"),"export default function () {}\n");
  await mkdir(join(localPackage,"skills","pi-desk-package"),{recursive:true});await writeFile(join(localPackage,"skills","pi-desk-package","SKILL.md"),"---\nname: pi-desk-package\ndescription: Installed package skill\n---\nPackage body\n");
  assert.equal((await request(resourceUrl,{operation:"package_install",source:localPackage})).status,200);
  assert.ok((await request(skillsUrl)).data.some((s:any)=>s.name==="pi-desk-package"));
  assert.equal((await request(resourceUrl)).data.packages.length,1);
  assert.equal((await request(resourceUrl,{operation:"package_remove",source:localPackage})).status,200); await access(localPackage);
  assert.equal((await request(resourceUrl,{operation:"delete",path:"prompts/review.md"})).status,200);
  const abort = new AbortController(); const stream = await authenticatedFetch(origin + "/api/events", { signal: abort.signal }); const reader = stream.body!.getReader(); assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"state"/);
  assert.equal((await request(`/sessions/${session.id}/prompt`, { text: "background test" })).status, 202); abort.abort();
  let snapshot;
  for (let i = 0; i < 60; i++) { snapshot = (await request(`/sessions/${session.id}`)).data; if (snapshot.record.status === "idle" && snapshot.stats.assistantMessages > 0) break; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.equal(snapshot.stats.tokens.output, 3); assert.equal(snapshot.record.status, "idle"); assert.ok(!("cost" in snapshot.stats));
  assert.equal((await request("/state")).data.workspaces[0].id,w.id);
  await request("/sessions/older-history",{draft:"draft does not change activity order"},"PATCH");assert.equal((await request("/state")).data.workspaces[0].id,w.id);
  assert.equal((await request("/sessions/older-history/prompt",{text:"workspace live order fixture"})).status,202);
  assert.match((await request("/workspaces/older",{path:temp},"PATCH")).data.error,/停止/);
  let activeOrder;for(let attempt=0;attempt<100;attempt++){activeOrder=(await request("/state")).data;if(activeOrder.sessions.find((r:any)=>r.id==="older-history").status==="running")break;await new Promise(resolve=>setTimeout(resolve,10));}assert.equal(activeOrder.workspaces[0].id,"older");assert.equal(activeOrder.sessions.find((r:any)=>r.id==="older-history").status,"running","workspace moves before the reply completes");
  for(let attempt=0;attempt<60;attempt++){if((await request("/state")).data.sessions.find((r:any)=>r.id==="older-history").status!=="running")break;await new Promise(resolve=>setTimeout(resolve,50));}
  const traces=(await request(`/sessions/${session.id}/traces`)).data;
  assert.ok(traces.some((entry:any)=>entry.type==="assistant"&&entry.data.messageTimestamp===snapshot.messages.at(-1).timestamp));
  assert.ok(traces.some((entry:any)=>entry.type==="settled"));
  const sessionEntries=(await readFile(snapshot.record.sessionPath,"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(sessionEntries.filter(entry=>entry.type==="custom"&&entry.customType==="pi-desk-event").length,traces.length);
  await assert.rejects(access(join(temp,"desk","traces")));
  await request(`/sessions/${session.id}/queue`,{operation:"replace",pending:[{id:"lost",text:"preserve queued text",behavior:"followUp",images:[{type:"image",id:"lost",name:"lost.png",mimeType:"image/png",cacheKey:"f".repeat(64)}]}]});
  assert.equal((await request(`/sessions/${session.id}/queue`,{operation:"send",id:"lost"})).status,400);
  assert.equal((await request(`/sessions/${session.id}/composer`)).data.pending[0].text,"preserve queued text");
  await request(`/sessions/${session.id}/queue`,{operation:"replace",pending:[{id:"resumed",text:"resumed queue test",behavior:"followUp",images:[]}]});
  assert.equal((await request(`/sessions/${session.id}/queue`,{operation:"send",id:"resumed"})).status,202);
  for(let i=0;i<60;i++){const state=(await request(`/sessions/${session.id}`)).data;if(state.record.status==="idle"&&state.stats.assistantMessages===2)break;await new Promise(resolve=>setTimeout(resolve,100));}
  assert.equal((await request(`/sessions/${session.id}/composer`)).data.pending.length,0);
  const beforeResend=(await request(`/sessions/${session.id}`)).data,lastUser=beforeResend.messages.findLast((m:any)=>m.role==="user"),oldReply=beforeResend.messages.at(-1);
  assert.equal((await request(`/sessions/${session.id}/message`,{operation:"resend",entryId:beforeResend.messages.find((m:any)=>m.role==="user").entryId,text:"old message"})).status,400);
  assert.equal((await request(`/sessions/${session.id}/message`,{operation:"resend",entryId:lastUser.entryId,text:"HTTP revised fixture"})).status,200);
  let resent;for(let i=0;i<100;i++){resent=(await request(`/sessions/${session.id}`)).data;if(resent.record.status==="idle"&&resent.messages.some((m:any)=>JSON.stringify(m.content).includes("HTTP revised fixture"))&&resent.messages.at(-1).role==="assistant")break;await new Promise(resolve=>setTimeout(resolve,50));}
  assert.equal(resent.record.status,"idle");assert.equal(resent.messages.filter((m:any)=>m.role==="user").length,2);assert.ok(!resent.messages.some((m:any)=>m.entryId===lastUser.entryId||m.entryId===oldReply.entryId));
  assert.equal((await request(`/sessions/${session.id}/message`,{operation:"resend",entryId:lastUser.entryId,text:"duplicate click"})).status,400);
  assert.equal((await request(`/sessions/${session.id}`, {thinking:"off"}, "PATCH")).status, 200);
  assert.equal((await request(`/sessions/${session.id}`, {thinking:"high"}, "PATCH")).status, 400);
  for(const [action,method] of [["tree","GET"],["navigate","POST"],["compact","POST"]]) assert.equal((await request(`/sessions/${session.id}/${action}`,method==="POST"?{}:undefined,method)).status,404);
  const exportUrl=origin+`/api/sessions/${session.id}/export`;
  assert.equal((await fetch(exportUrl)).status,401);
  const exported=await authenticatedFetch(exportUrl);
  assert.equal(exported.status,200);
  assert.match(exported.headers.get("content-disposition")!,/^attachment;/);
  assert.deepEqual(Buffer.from(await exported.arrayBuffer()),await readFile(resent.record.sessionPath));
  const userEntry=(await request(`/sessions/${session.id}`)).data.messages.find((m:any)=>m.role==="user");
  const historicalFork=(await request(`/sessions/${session.id}/fork`,{entryId:userEntry.entryId})).data;
  const historicalSnapshot=(await request(`/sessions/${historicalFork.id}`)).data;
  assert.equal(historicalSnapshot.messages.at(-1).entryId,userEntry.entryId);assert.equal(historicalSnapshot.messages.filter((m:any)=>m.role==="user").length,1);
  const fork = (await request(`/sessions/${session.id}/fork`, {})).data;
  const forkSnapshot = (await request(`/sessions/${fork.id}`)).data;
  assert.equal((await request(`/sessions/${fork.id}`, undefined, "DELETE")).status, 200);
  await assert.rejects(access(forkSnapshot.record.sessionPath)); await access(snapshot.record.sessionPath);
  const reopened = await authenticatedFetch(origin + "/api/events", { signal: AbortSignal.timeout(2000) }); const replay = reopened.body!.getReader(); assert.match(new TextDecoder().decode((await replay.read()).value), /background test/); await replay.cancel();
  const terminalUrl = origin.replace("http", "ws") + `/api/terminal/${w.id}`;
  await assert.rejects(once(new WebSocket(terminalUrl + new URL(launchUrl).search, { origin }), "open"));
  const ws = new WebSocket(terminalUrl, { origin, headers: { Cookie: cookie } });
  await checkTerminal({socket:ws,windows:process.platform==="win32"});
  assert.match((await request(`/workspaces/${w.id}`,{path:temp},"PATCH")).data.error,/终端/);
  ws.send(JSON.stringify({type:"input",data:"exit\r"}));
  await once(ws,"close",{signal:AbortSignal.timeout(10000)});
  // Real CONNECT tunnels: global fallback, provider overrides, direct mode and Google global fetch.
  for(let index=0;index<2;index++){
    const proxy=createServer();const sockets=new Set<import("node:net").Socket>();
    proxy.on("connect",(req,socket,head)=>{
      proxyAuth.push(String(req.headers["proxy-authorization"]||""));
      const target=connect(modelPort,"127.0.0.1",()=>{proxyPorts.set(target.localPort!,index);socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");if(head.length)target.write(head);socket.pipe(target);target.pipe(socket);});
      for(const item of [socket,target]){sockets.add(item);item.on("close",()=>sockets.delete(item));item.on("error",()=>{socket.destroy();target.destroy();});}
    });
    proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
    t.after(()=>{for(const socket of sockets)socket.destroy();proxy.close();});
    proxyHits[index].push(`http://${index===0?"user:password@":""}127.0.0.1:${(proxy.address() as {port:number}).port}`);
  }
  const globalProxy=proxyHits[0].shift()!,modelProxy=proxyHits[1].shift()!;
  for(const proxy of ["socks5://127.0.0.1:1080","http://localhost/path","http://localhost/#fragment",42,"http://localhost\n"]){assert.equal((await request("/proxy",{proxy})).status,400);}
  assert.equal((await request("/proxy",{proxy:globalProxy})).status,200);
  const routes=JSON.parse(await readFile(join(agent,"models.json"),"utf8"));
  routes.providers.mock.models.push({id:"proxy-other",contextWindow:100000,maxTokens:1000});
  routes.providers["google-fixture"]={api:"google-generative-ai",apiKey:"fixture",baseUrl:`http://127.0.0.1:${modelPort}`,models:[{id:"gemini-fixture",contextWindow:100000,maxTokens:1000}]};
  await writeFile(join(agent,"models.json"),JSON.stringify(routes));
  assert.equal((await request("/models/selection",{provider:"mock",models:["mock","proxy-other"]})).status,200);
  const other=(await request("/sessions",{workspaceId:w.id,mode:"minimal",model:"mock/proxy-other"})).data;
  const google=(await request("/sessions",{workspaceId:w.id,mode:"minimal",model:"google-fixture/gemini-fixture"})).data;
  const runProxy=async(id:string)=>{
    const before=(await request(`/sessions/${id}`)).data.stats.assistantMessages;
    assert.equal((await request(`/sessions/${id}/prompt`,{text:"proxy route fixture"})).status,202);
    for(let attempt=0;attempt<100;attempt++){const result=(await request(`/sessions/${id}`)).data;assert.notEqual(result.record.status,"error",JSON.stringify(result));if(result.record.status==="idle"&&result.stats.assistantMessages>before){assert.equal(result.messages.at(-1).role,"assistant");assert.ok(!result.messages.at(-1).errorMessage,JSON.stringify(result.messages.at(-1)));return;}await new Promise(resolve=>setTimeout(resolve,50));}assert.fail("proxy request timed out");
  };
  assert.equal((await request("/proxy",{model:"mock/proxy-other",proxy:modelProxy})).status,400);
  await Promise.all([runProxy(session.id),runProxy(other.id),runProxy(google.id)]);
  assert.equal(proxyHits[0].length,3);assert.equal(proxyHits[1].length,0);assert.ok(proxyAuth.includes("Basic "+Buffer.from("user:password").toString("base64")));
  const savedProxy=JSON.parse(await readFile(join(temp,"desk/state.json"),"utf8")).preferences;
  assert.equal(savedProxy.proxy.global,globalProxy);assert.equal(savedProxy.proxy.models,undefined);assert.equal(savedProxy.theme,"light");
  assert.equal((await request("/proxy",{proxy:""})).status,200);await runProxy(session.id);assert.equal(proxyHits[0].length,3);
  for(const provider of ["", "constructor", "__proto__", "bad\nprovider"])assert.equal((await request("/proxy",{provider,proxy:modelProxy})).status,400);
  assert.equal((await request("/proxy",{proxy:globalProxy})).status,200);
  assert.equal((await request("/proxy",{provider:"mock",proxy:modelProxy})).status,200);
  let providerHits=proxyHits[1].length,globalHits=proxyHits[0].length;
  await runProxy(session.id);assert.equal(proxyHits[1].length,++providerHits);assert.equal(proxyHits[0].length,globalHits,"provider proxy overrides global proxy");
  assert.equal((await request("/models/test",{provider:"mock",model:"mock"})).status,200);assert.equal(proxyHits[1].length,++providerHits,"connection tests use the provider proxy");
  assert.equal((await request("/models/discover",{provider:{...routes.providers.mock,id:"mock"}})).status,200);assert.equal(proxyHits[1].length,++providerHits,"model discovery uses the provider proxy");
  const renamedDraft={originalProvider:"mock",provider:{...routes.providers.mock,id:"draft-renamed"},model:routes.providers.mock.models[0]};
  assert.equal((await request("/models/discover",renamedDraft)).status,200);assert.equal(proxyHits[1].length,++providerHits);
  assert.equal((await request("/models/test",{provider:"draft-renamed",model:"mock",draft:renamedDraft})).status,200);assert.equal(proxyHits[1].length,++providerHits);
  assert.equal((await request("/proxy",{model:"mock/mock",proxy:null})).status,400);
  await runProxy(session.id);assert.equal(proxyHits[1].length,++providerHits,"removed model routes cannot override the supplier");
  assert.equal((await request("/proxy",{provider:"mock",proxy:null})).status,200);await runProxy(session.id);assert.equal(proxyHits[0].length,globalHits);assert.equal(proxyHits[1].length,providerHits,"provider direct ignores global proxy");
  assert.equal(JSON.parse(await readFile(join(temp,"desk/state.json"),"utf8")).preferences.proxy.providers.mock,null);
  assert.equal((await request("/proxy",{provider:"mock",proxy:""})).status,200);await runProxy(session.id);assert.equal(proxyHits[0].length,++globalHits,"clearing provider proxy restores global inheritance");
  for(const [settings,expected] of [
    [[],{source:"global",mode:"proxy",url:globalProxy}],
    [[{provider:"mock",proxy:modelProxy}],{source:"provider",mode:"proxy",url:modelProxy}],
    [[{provider:"mock",proxy:null}],{source:"provider",mode:"direct"}],
  ] as const){
    for(const setting of settings)assert.equal((await request("/proxy",setting)).status,200);
    const response=await authenticatedFetch(origin+"/api/models/test?stream=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({provider:"mock",model:"mock"})});
    const logs=(await response.text()).trim().split("\n").map(line=>JSON.parse(line));assert.ok(logs.some(e=>e.kind==="result"),JSON.stringify(logs));assert.deepEqual(logs.find(e=>e.kind==="info").data.proxy,expected);assert.deepEqual(logs.find(e=>e.kind==="request").data.proxy,expected);
  }
  assert.equal((await request("/proxy",{provider:"mock",proxy:modelProxy})).status,200);
  assert.equal((await request("/proxy",{proxy:""})).status,200);
  const beforeRestart=proxyHits.map(hits=>hits.length);
  const previousLaunch = launchUrl, port = new URL(origin).port;
  await stopChild(child!);
  assert.equal(await start({},fixedSecret,port),previousLaunch);
  assert.equal((await authenticatedFetch(origin)).status,200,"the existing cookie loads the page after a restart with the same secret");
  assert.equal((await request("/state")).status,200);
  await stopChild(child!);launchUrl=await start({NODE_USE_ENV_PROXY:"1",HTTP_PROXY:globalProxy,HTTPS_PROXY:globalProxy,NO_PROXY:"",http_proxy:globalProxy,https_proxy:globalProxy,no_proxy:""},undefined,port);
  assert.match(new URL(launchUrl).searchParams.get("secret")!,/^[\w-]{43}$/);
  assert.ok(new URL(previousLaunch).search !== new URL(launchUrl).search);
  assert.equal((await fetch(origin+new URL(previousLaunch).search)).status,401);
  assert.equal((await request("/state")).status,401);
  ({origin, cookie, fetch: authenticatedFetch}=await signIn(launchUrl));
  assert.equal((await request("/state")).data.preferences.proxy.providers.mock,modelProxy);
  await Promise.all([runProxy(session.id),runProxy(google.id)]);
  assert.deepEqual(proxyHits.map(hits=>hits.length),[beforeRestart[0],beforeRestart[1]+1],"saved provider route survives restart and a blank global proxy bypasses the process proxy");
  assert.equal((await request("/proxy",{provider:"mock",proxy:""})).status,200);await runProxy(session.id);
  assert.deepEqual(proxyHits.map(hits=>hits.length),[beforeRestart[0],beforeRestart[1]+1]);
  assert.equal((await request(`/workspaces/${w.id}`,{name:"  Renamed workspace  "},"PATCH")).data.name,"Renamed workspace");
  assert.equal((await request(`/workspaces/${w.id}`,{name:"   "},"PATCH")).status,400);
  const duplicate=await request("/workspaces",{path:temp,name:"Other workspace",trusted:false});assert.equal(duplicate.status,200);
  assert.equal((await request(`/workspaces/${w.id}`,{name:"Other workspace"},"PATCH")).status,400);
  assert.equal((await request(`/workspaces/${w.id}/disconnect`,{})).status,400);assert.equal((await request(`/workspaces/${w.id}/ssh-info`)).status,400);
  const scheduled=await request("/schedules",{name:"Preserve paused schedule",prompt:"fixture",workspaceId:w.id,model:"mock/mock",mode:"minimal",frequency:"once",runAt:new Date(Date.now()+86400000).toISOString(),enabled:true});assert.equal(scheduled.status,200,JSON.stringify(scheduled.data));
  await t.test("workspace directory validates before rebinding sessions, files and schedules",async()=>{
    const changePath=(path:string)=>request(`/workspaces/${w.id}`,{path},"PATCH");
    const missing=join(temp,"not created");
    for(const path of ["","relative",missing,join(cwd,"hello.txt"),temp])assert.equal((await changePath(path)).status,400);
    await assert.rejects(access(missing));
    assert.equal((await request(`/sessions/${session.id}`)).data.record.cwd,cwd);
    const destination=join(temp,"new directory");
    const unused=(await request("/workspaces",{path:destination})).data;
    assert.equal((await request(`/workspaces/${unused.id}`,undefined,"DELETE")).status,200);
    assert.equal((await changePath(destination)).data.path,destination);
    assert.equal((await request("/workspaces",{path:destination})).data.id,w.id);
    const rebound=(await request("/state")).data;
    assert.ok(rebound.sessions.filter((r:any)=>r.workspaceId===w.id).every((r:any)=>r.cwd===destination));
    assert.deepEqual(rebound.schedules.find((task:any)=>task.id===scheduled.data.id),scheduled.data);
    assert.deepEqual((await request(`/files/${w.id}`)).data.entries,[]);
    assert.equal((await request("/sessions",{workspaceId:w.id,mode:"minimal"})).data.cwd,destination);
    assert.equal((await changePath(cwd)).data.path,cwd);
  });
  const sessionsBefore=(await request("/state")).data.sessions;
  assert.equal((await request(`/workspaces/missing`,undefined,"DELETE")).status,400);
  assert.equal((await request(`/workspaces/${w.id}/remove`,{})).status,200);
  const removedState=(await request("/state")).data;assert.equal(removedState.workspaces.find((item:any)=>item.id===w.id).hidden,true);assert.deepEqual(removedState.sessions.map((r:any)=>r.id),sessionsBefore.filter((r:any)=>r.workspaceId!==w.id).map((r:any)=>r.id));
  assert.equal(removedState.schedules.find((task:any)=>task.id===scheduled.data.id).enabled,false);
  assert.equal((await request("/schedules",{...scheduled.data,enabled:true})).status,400);
  assert.equal((await request(`/sessions/${session.id}/reload`,{})).status,400);for(const record of sessionsBefore.filter((r:any)=>r.workspaceId===w.id&&r.sessionPath))await assert.rejects(access(record.sessionPath));await access(join(cwd,"hello.txt"));
  assert.equal(JSON.parse(await readFile(join(temp,"desk","state.json"),"utf8")).workspaces.find((item:any)=>item.id===w.id).hidden,true);
  const restored=await request("/workspaces",{path:cwd,trusted:true});assert.equal(restored.data.id,w.id);assert.equal(restored.data.hidden,false);assert.equal(restored.data.name,"Renamed workspace");
  assert.equal((await request("/state")).data.sessions.some((r:any)=>r.workspaceId===w.id),false);await request("/discover",{});assert.equal((await request("/state")).data.sessions.some((r:any)=>r.workspaceId===w.id),false);
  assert.equal((await request("/state")).data.schedules.find((task:any)=>task.id===scheduled.data.id).enabled,false);
});

test("development HTTP: native Vite config, transformed React entry and isolated state", {timeout:45000}, async t=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-dev-"))),agent=join(temp,"agent");await mkdir(agent);
  const child=spawn(process.execPath,[resolve("src/server.ts"),"--dev","--port","0","--no-open"],{cwd:process.cwd(),windowsHide:true,env:{...process.env,PI_CODING_AGENT_DIR:agent,PI_CODING_AGENT_SESSION_DIR:join(temp,"sessions"),PI_DESK_DIR:join(temp,"desk")},stdio:["ignore","pipe","pipe"]});
  t.after(()=>stopChild(child));
  let output="",errors="";child.stderr.on("data",chunk=>{errors+=String(chunk);});
  const launchUrl=await new Promise<string>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("development service did not start: "+errors)),30000);
    child.stdout.on("data",chunk=>{output+=String(chunk);const match=launchUrlPattern.exec(output);if(match){clearTimeout(timer);resolve(match[0]);}});
    child.once("error",error=>{clearTimeout(timer);reject(error);});child.once("exit",code=>{clearTimeout(timer);reject(Error(`development service exited ${code}: ${errors}`));});
  });
  const {origin, cookie, fetch: authenticatedFetch}=await signIn(launchUrl);
  const page=await authenticatedFetch(origin);assert.equal(page.status,200);assert.match(await page.text(),/@vite\/client/);
  const entry=await authenticatedFetch(origin+"/src/web/main.tsx");assert.equal(entry.status,200);assert.match(await entry.text(),/createRoot/);
  const client = await (await authenticatedFetch(origin + "/@vite/client")).text();
  const token = /const wsToken = "([^"]+)"/.exec(client)?.[1]; assert.ok(token);
  const hmrUrl = origin.replace("http:", "ws:") + "/?token=" + token;
  await assert.rejects(once(new WebSocket(hmrUrl, "vite-hmr", { origin }), "open"));
  const hmr = new WebSocket(hmrUrl, "vite-hmr", { origin, headers: { Cookie: cookie } });
  try { await once(hmr, "open"); } finally { hmr.close(); }
  const health=await(await authenticatedFetch(origin+"/api/health")).json();assert.equal(health.runtime,"Node.js");assert.equal(health.agentDir,agent);
  const state=await(await authenticatedFetch(origin+"/api/state")).json();assert.deepEqual(state.sessions,[]);assert.deepEqual(state.workspaces,[]);
  assert.equal((await authenticatedFetch(origin+"/api/state",{headers:{Origin:"https://untrusted.example"}})).status,403);
});

test("Windows open-with: installed apps, visible launch, PowerShell cwd and startup errors", {skip:process.platform!=="win32"}, async()=>{
  const {api}=await import("./api.ts"),{default:cp}=await import("node:child_process"),{syncBuiltinESMExports}=await import("node:module"),{promisify}=await import("node:util"),{EventEmitter}=await import("node:events"),{Readable}=await import("node:stream");
  const root=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-open-"))),cwd=join(root,"项目 & 'quoted',=100%"),programs=join(root,"Programs"),system=join(root,"Windows");await mkdir(cwd);
  const file=join(cwd,"file & 'quoted',=100%.txt"),outside=join(root,"outside.txt");await writeFile(file,"file open fixture");await writeFile(outside,"outside preview fixture");const {fileURLToPath}=await import("node:url");
  const paths=[join(system,"explorer.exe"),join(programs,"Cursor/Cursor.exe"),join(programs,"Git/git-bash.exe"),join(programs,"PowerShell/7/pwsh.exe")];
  for(const path of paths){await mkdir(resolve(path,".."),{recursive:true});await writeFile(path,"");}
  const keys=["PATH","LOCALAPPDATA","ProgramFiles","ProgramFiles(x86)","SystemRoot","ELECTRON_RUN_AS_NODE","NODE_OPTIONS","VSCODE_IPC_HOOK_CLI"],before=keys.map(key=>[key,process.env[key]] as const),originalSpawn=cp.spawn,originalExec=cp.execFile;let outcome="ok";const launches:any[]=[];
  try{
    Object.assign(process.env,{PATH:"",LOCALAPPDATA:join(root,"Local"),ProgramFiles:programs,"ProgramFiles(x86)":join(root,"x86"),SystemRoot:system,ELECTRON_RUN_AS_NODE:"1",NODE_OPTIONS:"--inspect",VSCODE_IPC_HOOK_CLI:"stale"});
    cp.execFile=Object.assign(()=>{throw Error("not registered");},{[promisify.custom]:async(command:any,args:any,options:any)=>{if(command==="reg.exe")throw Error("not registered");launches.push({command,args,options});if(outcome!=="ok")throw Object.assign(Error("shell launch failed"),{code:outcome==="explorer"?1:23});return {stdout:"",stderr:""};}}) as any;
    cp.spawn=((command:any,args:any,options:any)=>{launches.push({command,args,options});const child=new EventEmitter() as any;child.unref=()=>{};setImmediate(()=>outcome==="error"?child.emit("error",Error("ENOENT")):child.emit("exit",outcome==="fail"?23:outcome==="explorer"?1:0));return child;}) as any;syncBuiltinESMExports();
    const runtime={store:{state:{workspaces:[{id:"fixture",path:cwd,trusted:true}]}},remote:{workspaceFor:()=>undefined}} as any;
    const request=async(path:string,data?:unknown,remoteAddress="127.0.0.1")=>{let value:any;const req=Readable.from(data?[Buffer.from(JSON.stringify(data))]:[]) as any;req.method=data?"POST":"GET";req.headers={"content-type":"application/json"};req.socket={remoteAddress};await api(runtime,req,{writeHead(){},end(raw:string){value=JSON.parse(raw);}} as any,new URL("http://localhost/api"+path));return value;};
    await assert.rejects(request("/files/fixture/copy",{path:file},"192.0.2.1"),/本机文件/);
    assert.equal((await request("/files/fixture/copy",{path:file})).copied,true);
    assert.equal(launches.at(-1).options.env.PI_DESK_COPY_PATH,file);
    assert.match(launches.at(-1).args.at(-1),/Set-Clipboard -LiteralPath \$env:PI_DESK_COPY_PATH/);
    const apps=await request("/applications");assert.deepEqual(apps.map((app:any)=>app.id),["file-manager","cursor","gitbash","powershell"]);assert.ok(apps.every((app:any)=>!("command" in app)));
    await unlink(paths[1]);
    assert.deepEqual(await request("/applications"),apps);
    assert.ok(!(await request("/applications?refresh=1")).some((app:any)=>app.id==="cursor"));
    await writeFile(paths[1],"");await request("/applications?refresh=1");
    for(const id of ["cursor","gitbash","powershell"]){assert.equal((await request("/workspaces/fixture/open",{applicationId:id})).opened,true);const last=launches.at(-1);assert.equal(last.options.cwd,cwd);assert.equal(last.options.windowsHide,false);assert.equal(last.options.env.ELECTRON_RUN_AS_NODE,undefined);assert.equal(last.options.env.NODE_OPTIONS,undefined);assert.equal(last.options.env.VSCODE_IPC_HOOK_CLI,undefined);assert.deepEqual(last.args,id==="powershell"?["-NoLogo","-NoExit","-WindowStyle","Normal"]:[id==="gitbash"?"--cd="+cwd:cwd]);}
    assert.equal((await request("/workspaces/fixture/open",{applicationId:"cursor",path:"file & 'quoted',=100%.txt"})).opened,true);assert.deepEqual(launches.at(-1).args,[file]);assert.equal(launches.at(-1).options.cwd,cwd);
    assert.equal((await request("/workspaces/fixture/open",{applicationId:"cursor",path:outside})).opened,true);assert.deepEqual(launches.at(-1).args,[outside]);assert.equal(launches.at(-1).options.cwd,root);
    assert.equal((await request("/workspaces/fixture/open",{applicationId:"default",path:file})).opened,true);
    assert.equal(launches.at(-1).command,join(system,"System32/rundll32.exe"));assert.deepEqual(launches.at(-1).args,["shell32.dll,ShellExec_RunDLL",file]);
    await assert.rejects(request("/workspaces/fixture/open",{applicationId:"default",path:"."}),/普通文件/);
    assert.equal((await request("/workspaces/fixture/open",{applicationId:"file-manager",path:file})).opened,true);assert.equal(launches.at(-1).args[0],"/select,");assert.equal(fileURLToPath(launches.at(-1).args[1]),file);
    const folder=join(cwd,"资料 v1.0");await mkdir(folder);
    const openDir=(path:string)=>request("/workspaces/fixture/open",{applicationId:"file-manager",path,directoryOnly:true});
    assert.ok((await openDir("资料 v1.0")).opened);
    assert.equal(launches.at(-1).args.length,1);assert.equal(fileURLToPath(launches.at(-1).args[0]),folder);assert.equal(launches.at(-1).options.cwd,folder);
    const countBefore=launches.length;for(const path of [file,"missing.txt"])assert.equal((await openDir(path)).opened,false);
    assert.equal(launches.length,countBefore);
    const fileLaunches=launches.length;await assert.rejects(request("/workspaces/fixture/open",{applicationId:"cursor",path:"."}),/普通文件/);await assert.rejects(request("/workspaces/fixture/open",{applicationId:"powershell",path:file}),/不支持打开文件/);await assert.rejects(request("/workspaces/fixture/open",{applicationId:"cursor",path:"missing.txt"}),/ENOENT/);await assert.rejects(request("/workspaces/fixture/open",{applicationId:"cursor",path:null}),/文本字段/);assert.equal(launches.length,fileLaunches);
    await assert.rejects(request("/workspaces/fixture/open",{applicationId:"vscode"}),/应用未安装/);outcome="fail";await assert.rejects(request("/workspaces/fixture/open",{applicationId:"cursor"}),/退出码 23/);outcome="error";await assert.rejects(request("/workspaces/fixture/open",{applicationId:"powershell"}),/无法启动 PowerShell/);await assert.rejects(request("/workspaces/fixture/open",{applicationId:"file-manager"}),/无法打开文件资源管理器/);
    outcome="explorer";assert.equal((await request("/workspaces/fixture/open",{applicationId:"file-manager"})).opened,true);const shell=launches.at(-1);assert.equal(shell.command,paths[0]);assert.equal(shell.options.cwd,cwd);assert.equal(shell.options.env.NODE_OPTIONS,undefined);assert.equal(shell.options.windowsHide,false);assert.equal(shell.options.timeout,10000);assert.deepEqual(shell.args,["file:///"+cwd.replaceAll("\\","/").replaceAll(" ","%20").replaceAll(",","%2C").replaceAll("=","%3D").replaceAll("100%","100%25")]);
    outcome="ok";assert.equal((await request("/open-url",{url:"https://example.com/a?query=中文&x=1"})).opened,true);const browser=launches.at(-1);assert.equal(browser.command,"rundll32.exe");assert.deepEqual(browser.args,["url.dll,FileProtocolHandler","https://example.com/a?query=%E4%B8%AD%E6%96%87&x=1"]);assert.equal(browser.options.windowsHide,false);assert.equal(browser.options.env.ELECTRON_RUN_AS_NODE,undefined);
    const count=launches.length;await assert.rejects(request("/open-url",{url:"file:///C:/secret"}),/HTTP/);assert.equal(launches.length,count);outcome="error";await assert.rejects(request("/open-url",{url:"https://example.com"}),/默认浏览器/);
  }finally{cp.spawn=originalSpawn;cp.execFile=originalExec;syncBuiltinESMExports();for(const [key,value] of before)if(value===undefined)delete process.env[key];else process.env[key]=value;}
});

test("message file links: native paths, Markdown bases, safe protocols and code blocks",async()=>{
  const {resolveLink,renderMarkdown,markdownText,tableMarkdown,stableMarkdownPrefix}=await import("../frontend/src/web/lib/links.ts"),base="D:/project 中文";
  const table="| Name | Count | Code |\n| --- | --- | :--- |\n| **a** | 12 | 20 |\n| b | 2 | 21 |";
  assert.equal(tableMarkdown(table+"\r\n\r\n"+table.replace("**a**","[x](README.md)")+"\r\n\r\nNext",1),table.replace("**a**","[x](README.md)"));
  const htmlTable=renderMarkdown(table,base);
  assert.match(htmlTable,/<th style="text-align:right">Count/);
  assert.match(htmlTable,/<td style="text-align:left">20/);
  assert.doesNotMatch(renderMarkdown(table.replace("12","value"),base),/text-align:right/);
  assert.doesNotMatch(renderMarkdown("```js\n<img src=x onerror=alert(1)>\n```",base),/<img/);
  assert.equal(renderMarkdown("`#fff` `#014F99` `#11223388`",base).match(/data-color-swatch/g)?.length,3);
  assert.doesNotMatch(renderMarkdown("`#fff;url(x)` `#12345` [`#fff`](README.md)\n\n```css\n#014F99\n```",base),/data-color-swatch/);
  assert.match(renderMarkdown("![示例](./preview.png)",base),/data-md-image>示例/);
  assert.doesNotMatch(renderMarkdown("[示例](./preview.png) ![外部](https://example.com/test.png) ![其他](./note.txt)",base),/data-md-image|<img/);
  assert.equal(markdownText("---\n## 检查完成\n\n已读取 **文件**，查看 [结果](README.md)。\n\n| 检查项 | 状态 |\n| --- | --- |\n| 文件 | 完成 |"),"检查完成 已读取 文件，查看 结果。 检查项 状态 文件 完成");
  assert.equal(markdownText("```bash\ngit status --short\n```\n\n第一行\n第二行 ![图片](image.png)"),"git status --short 第一行 第二行 图片");
  assert.deepEqual(resolveLink("file:///C:/A%20B/report.md#L12",base),{kind:"file",path:"C:/A B/report.md"});
  for(const document of ["# Intro\n\n- a\n\n  continuation\n- b\n\nFinal paragraph","A\n\n```js\n\nconst x = 1;\n\n","Table\n\n|a|b|\n|-|-|\n|1|2|\n\nNext"]){
    const end=stableMarkdownPrefix(document,base);assert.ok(end>0);
    assert.equal(renderMarkdown(document.slice(0,end),base)+renderMarkdown(document.slice(end),base),renderMarkdown(document,base));
  }
  assert.deepEqual(resolveLink("..\\outside.txt:12:3",base),{kind:"file",path:"D:/outside.txt"});
  assert.deepEqual(resolveLink("image.png","/tmp/project/docs"),{kind:"file",path:"/tmp/project/docs/image.png"});
  for(const ext of ["doc","docs","docx","ppt","pptx"])assert.ok(renderMarkdown("`test."+ext+"`",base).includes("data-file-path"));
  assert.match(renderMarkdown("文件 D:\\project\\.hidden\\说明.md",base),/data-file-path="D:\/project\/.hidden\/说明.md"/);
  assert.ok(renderMarkdown("D:\\Program Files\\示例\\notes.txt",base).includes('data-file-path="D:/Program Files/示例/notes.txt"'));
  assert.doesNotMatch(renderMarkdown("https://example.com/docs/file.md",base),/data-file-path/);
  const paths=renderMarkdown("目录 D:\\资料\\项目 以及 ./src/app.ts:12:3、../docs/说明.md 和 src/lib/test.ts",base);
  for(const path of ["D:/资料/项目","D:/project 中文/src/app.ts","D:/docs/说明.md","D:/project 中文/src/lib/test.ts"])assert.ok(paths.includes('data-file-path="'+path+'"'),paths);
  assert.ok(renderMarkdown("[文档](<docs/测试 (1).md>) [目录](docs/) `src/assets`",base).includes("D:/project 中文/docs/测试 (1).md"));
  assert.match(renderMarkdown("`https://github.com/user/repo?x=1&b=2`",base),/href="https:\/\/github.com\/user\/repo\?x=1&amp;b=2"/);
  assert.doesNotMatch(renderMarkdown("`.doc` `.pptx` `Ctrl+F` [无效](https://user:password@example.com)",base),/<a href/);
  for(const bad of ["javascript:alert(1)","data:text/html,hello","https://user:secret@example.com"])assert.equal(resolveLink(bad,base),undefined);
  const html=renderMarkdown("[报告](C:/A B/中文.txt) 和 [网页](https://example.com) 与 `README.md`\n\n绝对路径 D:\\资料\\说明.txt",base);
  assert.match(html,/data-file-path="C:\/A B\/中文.txt"/);assert.match(html,/data-file-path="D:\/project 中文\/README.md"/);assert.match(html,/data-file-path="D:\/资料\/说明.txt"/);assert.match(html,/href="https:\/\/example.com\/" title="https:\/\/example.com\/"/);
  assert.doesNotMatch(renderMarkdown("```txt\nC:/A/file.txt\n```",base),/data-file-path/);
  assert.doesNotMatch(renderMarkdown("[文件](javascript:alert(1)) <script>alert(1)</script>",base),/<script>|href="javascript:/);
  assert.doesNotMatch(renderMarkdown("[`README.md`](https://example.com)",base),/data-file-path/);
  assert.doesNotMatch(renderMarkdown("普通文字 report.txt 与 `Math.random`、`foo.bar`",base),/data-file-path/);assert.match(renderMarkdown("`Dockerfile` 与 `src/index.ts`",base),/role="button" data-file-path=/);
});

test("Windows terminal check waits for a split prompt and ignores command echo",async()=>{
  const sent:string[]=[];
  const socket={send:(raw:string)=>{const msg=JSON.parse(raw);if(msg.type==="input")sent.push(msg.data);},close(){},onopen(){},onmessage(_event:{data:string}){}};
  const data=(text:string)=>socket.onmessage({data:JSON.stringify({type:"data",data:text})});
  const ready=checkTerminal({socket,windows:true});
  socket.onopen();
  data("\x1b[?9001h\x1b[2J\x1b]0;PowerShell\x07P");data("S C:\\work");
  assert.equal(sent.length,0);
  data(">\x1b[1C");
  assert.equal(sent.length,1);
  data(sent[0]);data("PI_DESK_");data("PTY_OK");
  await ready;
  assert.equal(sent.length,1);
});

test("terminal startup: early input survives asynchronous SSH attachment",{timeout:10000},async t=>{
  const {attachTerminals}=await import("./terminals.ts"),server=createServer();
  let attach!:()=>void;const ready=new Promise<void>(resolve=>attach=resolve);
  const runtime={store:{state:{workspaces:[{id:"fixture",remote:{target:"fixture"}}]}},remote:{async terminal(_workspace:unknown,socket:WebSocket){await ready;socket.on("message",raw=>socket.send(raw.toString()));}}} as unknown as import("./runtime.ts").Runtime;
  const close=attachTerminals(server,runtime,()=>true);t.after(()=>{close();server.close();server.closeAllConnections();});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const socket=new WebSocket(`ws://127.0.0.1:${(server.address() as {port:number}).port}/api/terminal/fixture`);await once(socket,"open");
  const echoed=once(socket,"message");socket.send(JSON.stringify({type:"input",data:"first command\r"}));
  await new Promise(resolve=>setTimeout(resolve,100));attach();
  assert.equal(JSON.parse(String((await echoed)[0])).data,"first command\r");socket.close();
});

test("session deletion: a stalled extension shutdown is bounded and SDK resources are disposed",async t=>{
  const {Runtime}=await import("./runtime.ts");t.mock.timers.enable({apis:["setTimeout"]});
  const record={id:"empty",status:"idle"},dispose=t.mock.fn(),emit=t.mock.fn(()=>new Promise(()=>{}));
  const runtime=Object.assign(Object.create(Runtime.prototype),{store:{state:{sessions:[record]},record:()=>record,save(){}},creating:new Map(),live:new Map([[record.id,{session:{abort:async()=>{},extensionRunner:{emit},dispose}}]]),sessionOwners:new Map(),listeners:new Set()}) as InstanceType<typeof Runtime>;
  const deleting=runtime.remove(record.id,false);await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(emit.mock.callCount(),1);t.mock.timers.tick(4999);assert.equal(dispose.mock.callCount(),0);
  t.mock.timers.tick(1);assert.deepEqual(await deleting,{deleted:[record.id]});assert.equal(dispose.mock.callCount(),1);assert.equal(runtime.live.size,0);assert.equal(runtime.store.state.sessions.length,0);
});

test("state reads the current session list without waiting for discovery", async t=>{
  const {api}=await import("./api.ts");
  const state={sessions:[{id:"known-session"}]};
  const discover=t.mock.fn(async()=>{throw new Error("discovery unavailable");});
  const runtime={store:{state},discover} as unknown as import("./runtime.ts").Runtime;
  const req=new IncomingMessage(new Socket());req.method="GET";
  const res=new ServerResponse(req),end=t.mock.method(res,"end");
  await api(runtime,req,res,new URL("http://127.0.0.1/api/state"));
  assert.equal(res.statusCode,200);
  assert.deepEqual(JSON.parse(end.mock.calls[0].arguments[0] as string),state);
  assert.equal(discover.mock.callCount(),0);
});

test("native sessions: startup discovery, watched changes, shared names and deletion", {timeout:45000}, async t=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-sync-"))),agent=join(temp,"agent"),root=join(temp,"native-sessions"),cwd=join(temp,"project");
  await mkdir(cwd);await mkdir(agent);await mkdir(join(root,"--project--"),{recursive:true});await mkdir(join(root,"--ssh-fixture--"));
  await writeFile(join(agent,"settings.json"),JSON.stringify({extensions:[],packages:[],skills:[]}));
  const native=(name:string)=>{const id=randomUUID(),messageId=randomUUID(),timestamp=new Date().toISOString();return [{type:"session",version:3,id,cwd,timestamp},{type:"message",id:messageId,parentId:null,timestamp,message:{role:"user",content:[{type:"text",text:name}],timestamp:Date.now()}},{type:"session_info",id:randomUUID(),parentId:messageId,timestamp,name}];};
  const write=async(path:string,entries:unknown[])=>writeFile(path,entries.map(e=>JSON.stringify(e)).join("\n")+"\n");
  const first=native("native startup"),firstPath=join(root,"--project--","first.jsonl"),flat=native("flat root session"),flatPath=join(root,"flat.jsonl");
  first[1].message!.content[0].text="仅正文可见 SearchBodyFixture";
  await write(firstPath,first);await write(flatPath,flat);await write(join(root,"--ssh-fixture--","ignored.jsonl"),native("SSH private cache"));
  const child=spawn(process.execPath,[resolve("dist/server.js"),"--port","0","--no-open"],{windowsHide:true,env:{...process.env,PI_CODING_AGENT_DIR:agent,PI_CODING_AGENT_SESSION_DIR:root,PI_DESK_DIR:join(temp,"desk")},stdio:["ignore","pipe","pipe"]});
  const controller=new AbortController();let reading=Promise.resolve();t.after(async()=>{controller.abort();await reading;await stopChild(child);});let errors="",output="";child.stderr.on("data",chunk=>errors+=chunk);
  const launchUrl=await new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(errors||"sync server did not start")),20000);child.stdout.on("data",chunk=>{output+=chunk;const url=launchUrlPattern.exec(output)?.[0];if(url){clearTimeout(timer);resolve(url);}});child.once("exit",code=>{clearTimeout(timer);reject(Error(`sync server exited ${code}: ${errors}`));});});
  const {origin, fetch: authenticatedFetch}=await signIn(launchUrl);
  const request=async(path:string,data?:unknown,method=data===undefined?"GET":"POST")=>{const response=await authenticatedFetch(origin+"/api"+path,{method,headers:data===undefined?undefined:{"Content-Type":"application/json"},body:data===undefined?undefined:JSON.stringify(data)});const body=await response.json();assert.equal(response.ok,true,JSON.stringify(body));return body;};
  const initial=await request("/state");assert.equal(initial.sessions.length,2);assert.ok(initial.sessions.some((r:any)=>r.id===first[0].id));
  const search=(value:string)=>request(`/sessions?search=${encodeURIComponent(value)}`);
  assert.deepEqual(await search("NATIVE STARTUP"),[first[0].id]);
  assert.deepEqual(await search("仅正文可见 searchbodyfixture"),[first[0].id],"search reads unopened native conversation bodies");
  assert.deepEqual(new Set(await search(initial.workspaces[0].name)),new Set(initial.sessions.map((r:any)=>r.id)),"workspace names match all their conversations");
  assert.deepEqual(await search("not-present-in-any-conversation"),[]);
  // Rename a cold record: its native name must be written even before opening it in Desk.
  await request(`/sessions/${flat[0].id}`,{title:"Desk renamed native"},"PATCH");assert.match(await readFile(flatPath,"utf8"),/Desk renamed native/);
  const path=`/sessions/${first[0].id}`;
  const legacy=await request(path+"?history=1"),preview=await request(path+"?history=preview");
  assert.deepEqual(preview.messages,legacy);
  const load=async(version:string)=> (await authenticatedFetch(origin+"/api"+path,{headers:{"X-Pi-Desk-Transcript":version+":"+legacy.length}})).json();
  const partial=await load(preview.transcript.version);
  assert.equal(partial.offset,legacy.length);assert.deepEqual(partial.messages,[]);
  assert.deepEqual((await load("stale")).messages,legacy);
  await request(`/sessions/${first[0].id}`,{mode:"minimal"},"PATCH");
  const fork = await request(`/sessions/${first[0].id}/fork`, {});
  assert.equal(dirname(fork.sessionPath), dirname(firstPath), "a fork stays beside its imported session");
  const empty=await request("/sessions",{workspaceId:initial.workspaces[0].id,mode:"minimal"});await request(`/sessions/${empty.id}`);await request("/discover",{});
  assert.ok((await request("/state")).sessions.some((r:any)=>r.id===empty.id),"opening an empty draft must not make synchronization delete it");
  const response=await authenticatedFetch(origin+`/api/events?sessionId=${first[0].id}`,{signal:controller.signal});
  const events:any[]=[];const reader=response.body!.getReader();let buffer="";
  reading=(async()=>{try{while(true){const {done,value}=await reader.read();if(done)break;buffer+=new TextDecoder().decode(value);let end:number;while((end=buffer.indexOf("\n\n"))>=0){const part=buffer.slice(0,end);buffer=buffer.slice(end+2);if(part.startsWith("data: "))events.push(JSON.parse(part.slice(6)));}}}catch(error){if(!controller.signal.aborted)throw error;}})();
  const wait=async(predicate:()=>boolean)=>{const end=Date.now()+10000;while(!predicate()){assert.ok(Date.now()<end,"watched native change did not reach SSE: "+errors);await new Promise(resolve=>setTimeout(resolve,50));}};
  const added=native("native added while running"),addedPath=join(root,"--project--","added.jsonl");
  const second=native("flat session in the same batch"),ignored=native("SSH cache changed while running");
  await Promise.all([write(addedPath,added),write(join(root,"second.jsonl"),second),write(join(root,"--ssh-fixture--","new.jsonl"),ignored)]);
  await wait(()=>events.some(e=>e.type==="state"&&[added,second].every(entries=>e.data.sessions.some((r:any)=>r.id===entries[0].id))));
  assert.ok(!(await request("/state")).sessions.some((record:any)=>record.id===ignored[0].id));
  const coldPath=`/sessions/${second[0].id}`,cold=await request(coldPath+"?history=preview");
  second[1].message!.content[0].text="Updated between preview and SDK startup";
  await write(join(root,"second.jsonl"),second);
  const changed=await request(coldPath);
  assert.notEqual(changed.transcript.version,cold.transcript.version);
  assert.equal(changed.messages[0].content[0].text,second[1].message!.content[0].text);
  const timestamp=new Date().toISOString(),messageId=randomUUID();await appendFile(firstPath,[{type:"message",id:messageId,parentId:first[2].id,timestamp,message:{role:"user",content:[{type:"text",text:"external continuation"}],timestamp:Date.now()}},{type:"session_info",id:randomUUID(),parentId:messageId,timestamp,name:"native renamed while open"}].map(e=>JSON.stringify(e)).join("\n")+"\n");
  await wait(()=>events.some(e=>e.type==="snapshot"&&JSON.stringify(e.data.messages).includes("external continuation")));
  assert.equal((await request(`/sessions/${first[0].id}`)).record.title,"native renamed while open");
  assert.deepEqual(await search("external continuation"),[first[0].id],"search sees external edits to an open conversation");
  await Promise.all([request("/discover",{}),request("/discover",{})]);assert.equal((await request("/state")).sessions.filter((r:any)=>r.sessionPath===firstPath).length,1);
  await unlink(firstPath);await wait(()=>events.some(e=>e.type==="state"&&!e.data.sessions.some((r:any)=>r.id===first[0].id)));
  assert.equal((await authenticatedFetch(origin+`/api/sessions/${first[0].id}`)).status,400);await assert.rejects(access(firstPath));
  await request(`/sessions/${added[0].id}`,undefined,"DELETE");await assert.rejects(access(addedPath));await request("/discover",{});assert.ok(!(await request("/state")).sessions.some((r:any)=>r.id===added[0].id));
  await request(`/workspaces/${initial.workspaces[0].id}`,{archived:true},"PATCH");
  const imported=native("imported after archiving");
  await write(join(root,"after-archive.jsonl"),imported);await request("/discover",{});
  const saved=JSON.parse(await readFile(join(temp,"desk","state.json"),"utf8"));
  assert.equal(saved.workspaces[0].archived,true);
  assert.ok(saved.sessions.some((r:any)=>r.id===imported[0].id));
  assert.ok(saved.sessions.every((r:any)=>r.archived===true));
});

test("composer IME guard: composing, late confirmation, key release, blur and cleanup",async()=>{
  const {observeComposition}=await import("../frontend/src/web/dsh/keyboard-composition.ts");
  // Node's EventTarget needs an options object to remove capture listeners; match browser semantics.
  const target=new EventTarget(),remove=target.removeEventListener.bind(target);
  target.removeEventListener=(type,listener,options)=>remove(type,listener,typeof options==="boolean"?{capture:options}:options);
  const document=Object.assign(target,{defaultView:new EventTarget()}) as unknown as Document;
  const observer=observeComposition(document),key=(extra:Partial<KeyboardEvent>={})=>({isComposing:false,keyCode:13,...extra} as KeyboardEvent);
  assert.equal(observer.guards(key()),false);
  document.dispatchEvent(new Event("compositionstart"));assert.equal(observer.guards(key()),true);assert.equal(observer.guards(key()),true);
  document.dispatchEvent(new Event("compositionend"));assert.equal(observer.guards(key()),true);assert.equal(observer.guards(key()),false);
  document.dispatchEvent(new Event("compositionend"));document.dispatchEvent(new Event("keyup"));assert.equal(observer.guards(key()),false);
  assert.equal(observer.guards(key({isComposing:true})),true);assert.equal(observer.guards(key({keyCode:229})),true);
  document.dispatchEvent(new Event("compositionstart"));document.defaultView!.dispatchEvent(new Event("blur"));assert.equal(observer.guards(key()),false);
  observer.dispose();document.dispatchEvent(new Event("compositionstart"));assert.equal(observer.guards(key()),false);
});
