import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile, readdir, realpath, stat, lstat, mkdir, open, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { setImmediate } from "node:timers/promises";
import { homedir } from "node:os";
import { resolve, join, basename, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { delimiter, isAbsolute, dirname } from "node:path";
import { createReadStream, statSync } from "node:fs";
import { Runtime, defaultPreamble, LLAMA_PROVIDER_ID, DEFAULT_LLAMA_SERVER_URL } from "./runtime.ts";
import { openExternal } from "./browser.ts";
import { versions, sdkVersion, latestRelease } from "./maintenance.ts";
import { agentDir, deskDir, directory, inside, safeError } from "./storage.ts";
import { git, delegate, retrySubagent } from "./subagents.ts";
import { skillCatalog, pluginCatalog, readPlugin, resources, readResource, mutateResource, modelConfig, modelCapabilities, mutateModelConfig, mcpCatalog, mcpDefinition, mutateMcp, debugMcp } from "./resources.ts";
import { agentModes, maxRequestBytes, type ChatMessage, type ServerEvent, type SessionSnapshot, type Workspace } from "./types.ts";
import { readStoredCredential, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { measureSessionLoad, traceSessionLoad } from "./session-timing.ts";

const encode = (data: unknown) => JSON.stringify(data, (key, value) => key === "cost" ? undefined : value);
const encodedRows = new WeakMap<ChatMessage,string>();
function snapshotJSON(snapshot: SessionSnapshot & {offset?:number}, offset = snapshot.offset ?? 0) {
  const {messages,...fields} = snapshot;
  const rows: string[] = [];
  for (let i=offset; i<messages.length; i++) {
    const message = messages[i];
    let row = encodedRows.get(message);
    if (row === undefined) {
      row = encode(message);
      // Do not retain a second copy of large attachments or mutable streaming output.
      if (i < (snapshot.transcript?.length ?? 0) && row.length <= 65536) encodedRows.set(message,row);
    }
    rows.push(row);
  }
  return encode(fields).slice(0,-1) + ',"messages":[' + rows.join(",") + ']}';
}
export function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(measureSessionLoad("response.serialize", () => data && typeof data==="object" && "record" in data && "transcript" in data && "messages" in data && Array.isArray(data.messages) ? snapshotJSON(data as SessionSnapshot) : encode(data)));
}
// Keep the entire conversation searchable while older tool output and attachments arrive.
function sendTranscript(req: IncomingMessage, res: ServerResponse, data: Pick<SessionSnapshot,"messages"|"transcript"> | null) {
  if (!data || req.headers.accept !== "application/x-ndjson" || data.messages.length <= 40) return json(res,data);
  const {messages} = data;
  let pending = messages.length, turns = 0;
  while (pending > messages.length-32 && turns < 8) {
    if (messages[--pending].role === "user") turns++;
  }
  async function* batches() {
    const preview = messages.map((message,i) => {
      const {role,entryId,timestamp,content} = message;
      if (i >= pending || role === "compactionSummary") return message;
      if (role !== "user" && role !== "assistant") return null;
      if (role === "assistant" && Array.isArray(content) && !content.some(p=>p.type==="text")) return null;
      // Preserve text block indices so filling in preceding reasoning doesn't detach a find highlight.
      const text = Array.isArray(content) && content.some(p=>p.type!=="text")
        ? content.map(p=>p.type==="text" ? p : {type:"pending"}) : content;
      return {role,entryId,timestamp,content:text};
    });
    yield encode({...data,messages:preview,pending}) + "\n";
    for (let end=pending; end>0; end-=64) {
      await setImmediate();
      const start = Math.max(0,end-64);
      yield encode(messages.slice(start,end).map((message,i)=>{
        const sent = preview[start+i];
        if (!sent) return message;
        if (sent === message) return {};
        // Plain text is already on the client. Only mixed content needs replacing.
        const {role,entryId,timestamp,content,...details} = message;
        return sent.content === content ? details : {...details,content};
      })) + "\n";
    }
  }
  res.writeHead(200, {"Content-Type":"application/x-ndjson", "Cache-Control":"no-store"});
  return measureSessionLoad("response.serialize", () => pipeline(batches(),res));
}
export async function body(req: IncomingMessage): Promise<Record<string, any>> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Error("请求必须使用 application/json");
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > maxRequestBytes) throw new Error("请求不能超过 32 MiB"); chunks.push(Buffer.from(chunk)); }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("请求数据必须是对象"); return data;
}
function text(value: unknown, max = 10000) { if (typeof value !== "string" || value.length > max) throw new Error("文本字段缺失或超过长度限制"); return value; }
function validateDraftFiles(files:unknown,draft:string) {
  if (files !== undefined && (!Array.isArray(files) || files.some((file: {offset:number;path:string}, i: number) => !file || typeof file.path !== "string" || !file.path || file.path.length > 32768 || !Number.isInteger(file.offset) || file.offset < 0 || file.offset >= draft.length || i > 0 && file.offset <= files[i-1].offset))) throw Error("文件引用位置无效");
}
export function workspace(runtime: Runtime, id: string) { const w = runtime.store.state.workspaces.find(w => w.id === id); if (!w) throw new Error("工作区不存在"); return w; }
async function fileIn(root: string, path: string) { const canonical = await realpath(resolve(root, path)); if (!inside(root, canonical)) throw new Error("路径超出工作区"); return canonical; }
function localRequest(req: IncomingMessage) {
  const peer = req.socket.remoteAddress;
  return !!peer && (peer === req.socket.localAddress || ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(peer));
}
function localPath(root: string, path: string) { return resolve(root, path.replace(/^~(?=[/\\]|$)/, homedir())); }
async function findFiles(root: string, query: string) {
  const matches: string[] = []; let scanned = 0; const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (path: string) => words.every(word => { let i = 0; for (const c of path.toLowerCase()) if (c === word[i]) i++; return i === word.length; });
  const walk = async (folder: string) => { for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (scanned >= 20000) return;
    if (entry.isSymbolicLink() || [".git", "node_modules", "bak", "dist", ".cache"].includes(entry.name)) continue;
    const path = join(folder, entry.name); if (entry.isDirectory()) await walk(path); else { scanned++; const name = relative(root, path); if (matches.length < 100 && match(name)) matches.push(name); }
  } };
  await walk(root); return { matches, scanned, truncated: scanned >= 20000 };
}

let applications: { expires: number; list: ReturnType<typeof detectApplications> } | undefined;
function workspaceApplications(refresh = false) {
  if (!applications || refresh || Date.now() >= applications.expires) {
    const list = detectApplications();
    applications = { expires: Date.now() + 60000, list };
    list.catch(() => { if (applications?.list === list) applications = undefined; });
  }
  return applications.list;
}

// Fixed application IDs and argv only; callers never supply a command or shell text.
async function detectApplications() {
  const win=process.platform==="win32", mac=process.platform==="darwin";
  const first=async(paths:string[])=>{for(const path of paths.filter(isAbsolute))try{if((await stat(path)).isFile())return path;}catch{} return undefined;};
  const fromPath=(name:string)=>(process.env.PATH||"").split(delimiter).filter(Boolean).map(dir=>join(dir.replace(/^"|"$/g,""),name));
  const registered=async(name:string)=>win?(await Promise.all(["HKCU","HKLM"].map(async hive=>{try{const {stdout}=await promisify(execFile)("reg.exe",["query",`${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`,"/ve"],{windowsHide:true,timeout:2000});return /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(stdout)?.[1].trim().replace(/^"|"$/g,"");}catch{return undefined;}}))).filter((p):p is string=>Boolean(p)):[];
  const roots=[process.env.LOCALAPPDATA,process.env.ProgramFiles,process.env["ProgramFiles(x86)"]].filter((p):p is string=>Boolean(p));
  const definitions=[
    {id:"file-manager",name:win?"文件资源管理器":mac?"Finder":"文件管理器",command:win?await first([join(process.env.SystemRoot||"C:/Windows","explorer.exe")]):await first(mac?["/usr/bin/open"]:fromPath("xdg-open")),icon:`file-manager-${win?"windows":process.platform}.png`},
    ...await Promise.all([["cursor","Cursor","Cursor.exe","Cursor.app","cursor.ico"],["vscode","VS Code","Code.exe","Visual Studio Code.app","vscode.ico"]].map(async([id,name,exe,bundle,icon])=>{
      const paths=win?[...await registered(exe),...roots.flatMap(root=>id==="cursor"?[join(root,"Programs/cursor",exe),join(root,"Cursor",exe)]:[join(root,"Programs/Microsoft VS Code",exe),join(root,"Microsoft VS Code",exe)]),...fromPath(exe)]:mac?[join("/Applications",bundle),join(homedir(),"Applications",bundle)]:fromPath(id==="vscode"?"code":"cursor");
      const app=mac?paths.find(path=>{try{return statSync(path).isDirectory();}catch{return false;}}):await first(paths);
      return {id,name,command:mac&&app?"/usr/bin/open":app,prefix:mac&&app?["-a",app]:[],icon};
    })),
    ...(win?[
      {id:"gitbash",name:"Git Bash",command:await first([...await registered("git-bash.exe"),...roots.map(root=>join(root,"Git/git-bash.exe")),...fromPath("git.exe").map(path=>resolve(path,"../../git-bash.exe"))]),icon:""},
      {id:"powershell",name:"PowerShell",command:await first([...roots.map(root=>join(root,"PowerShell/7/pwsh.exe")),...fromPath("pwsh.exe"),join(process.env.SystemRoot||"C:/Windows","System32/WindowsPowerShell/v1.0/powershell.exe")]),prefix:["-NoLogo","-NoExit","-WindowStyle","Normal"],icon:""},
    ]:[]),
  ];
  return await Promise.all(definitions.filter((a):a is typeof a&{command:string}=>Boolean(a.command)).map(async app=>{
    const iconPath=app.id==="gitbash"?join(dirname(app.command),"mingw64/share/git/git-for-windows.ico"):new URL(`../internal/workspaceapp/assets/${app.icon}`,import.meta.url);
    const icon=await readFile(iconPath).then(bytes=>`data:image/${app.id==="gitbash"||app.icon.endsWith("ico")?"x-icon":"png"};base64,${bytes.toString("base64")}`).catch(()=>undefined);
    return {...app,icon};
  }));
}

export async function api(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL, fullAccess=false) {
  const path = url.pathname; const method = req.method; const [, , resource, id, action] = path.split("/");
  if (resource === "modes" && !action) {
    const preferences = runtime.store.state.preferences;
    if (method === "GET" && !id) { json(res, agentModes(preferences.modes)); return; }
    if (method === "GET" && id === "resources") {
      const workspaceId = url.searchParams.get("workspaceId");
      const w = workspaceId ? workspace(runtime, workspaceId) : undefined;
      const cwd = w?.remote ? await runtime.remote.anchor(w) : w?.path ?? agentDir;
      const [skills, plugins, mcp] = await Promise.all([
        skillCatalog(cwd, undefined, preferences.disabledSkills),
        pluginCatalog(cwd, preferences.pluginOverrides), mcpCatalog(cwd, w ? "effective" : "global"),
      ]);
      json(res, {
        skills: Array.isArray(skills) ? skills.filter(skill=>w||skill.scope!=="project").map(skill => ({id:skill.name, name:skill.name,
          source:skill.scope==="project" ? "项目" : "用户", enabled:skill.enabled})) : [],
        plugins: plugins.filter(plugin => plugin.id !== "builtin:mcp" && (w || plugin.scope !== "project"))
          .map(plugin => ({id:plugin.id, name:plugin.name,
            source:plugin.type==="资源包插件" ? (plugin.scope==="project"?"项目资源包":"用户资源包") : plugin.type, enabled:plugin.enabled})),
        mcp: mcp.servers.map(server => ({id:server.name, name:server.name,
          source:server.overridden ? "项目覆盖" : server.scope === "project" ? "项目" : "用户", enabled:server.enabled})),
        mcpEnabled: plugins.some(plugin => plugin.id === "builtin:mcp" && plugin.enabled), errors:mcp.errors,
      });
      return;
    }
    if ((!id && method === "POST") || (id && method === "PATCH")) {
      json(res, await runtime.saveMode(id, await body(req)), id ? 200 : 201);
      return;
    }
  }
  if (resource === "roles" && !action) {
    const requested = id ? decodeURIComponent(id) : url.searchParams.get("name") ?? undefined;
    const key = requested === "默认角色" ? "default" : requested;
    const builtin = key === "default", defaultName = "默认角色";
    if (builtin && method === "GET") { json(res, { preamble: defaultPreamble }); return; }
    if ((!key && method === "POST") || (key && method === "PATCH")) {
      const data = await body(req);
      const name = builtin ? defaultName : text(data.name, 80).trim(), prompt = text(data.prompt, 64 * 1024).trim();
      if (!name || !prompt) throw new Error("角色名称和提示词不能为空");
      if (key && !builtin) runtime.resolveRoleId(key);
      const role = { id: builtin ? "default" : name, name, prompt };
      runtime.saveRole(key, role); json(res, role, key ? 200 : 201); return;
    }
    if (key && method === "DELETE") {
      if (!builtin) runtime.resolveRoleId(key);
      runtime.saveRole(key);
      json(res, builtin ? { id: key, name: defaultName, prompt: defaultPreamble } : { ok: true }); return;
    }
  }
  if(path==="/api/open-url"&&method==="POST"){const data=await body(req);await openExternal(text(data.url,10000));json(res,{opened:true});return;}
  if(path==="/api/version"&&method==="GET"){json(res,{...versions(),...(url.searchParams.get("check")==="1"?{latest:await latestRelease()}:{})});return;}
  if(path==="/api/version/download"&&method==="GET"){
    const {tag}=await latestRelease();
    if(!/^v?\d+\.\d+\.\d+$/.test(tag)||tag!==url.searchParams.get("tag"))throw new Error("请重新检查更新");
    const file=await fetch(`https://github.com/saucer-man/pi-desk/releases/download/${tag}/pi-desk.tgz`,{signal:AbortSignal.timeout(120000)});
    if(!file.ok||!file.body)throw new Error("下载更新失败，请重试。");
    const size=file.headers.get("content-length");
    if(size)res.setHeader("Content-Length",size);
    res.setHeader("Content-Type","application/octet-stream");
    res.setHeader("Content-Disposition",'attachment; filename="pi-desk.tgz"');
    await pipeline(file.body,res);return;
  }
  if (path === "/api/health") { json(res, { name: "Pi Desk", runtime: "Node.js", sdk: sdkVersion, agentDir, deskDir }); return; }
  if (path === "/api/events" && method === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    let closed=false;
    const cleanup=()=>{closed=true;clearInterval(heartbeat);runtime.listeners.delete(send);};
    const write=(data:string)=>{
      if(closed||res.destroyed||res.writableEnded){cleanup();return;}
      if(res.writableLength>2*1024*1024){cleanup();res.end();return;}
      res.write(data);
    };
    const sessions=url.searchParams.has("sessionId")?new Set(url.searchParams.getAll("sessionId")):undefined;
    const delta = sessions && url.searchParams.get("delta")==="1";
    const histories = new Map<string,NonNullable<SessionSnapshot["transcript"]>>();
    const partials = new Map<string,{timestamp:number; index:number; field:string; value:string}>();
    const send=Object.assign((event:ServerEvent)=>{
      if(sessions&&event.sessionId&&["event","snapshot","widget","status"].includes(event.type)&&!sessions.has(event.sessionId))return;
      const id = event.sessionId;
      if(id&&sessions&&!sessions.has(id)&&event.type==="configuration"){
        const {model,thinking,thinkingLevels}=event.data as SessionSnapshot;
        event={...event,data:{model,thinking,thinkingLevels}};
      }
      if (id && event.type==="snapshot" && (event.data as SessionSnapshot)?.transcript) {
        const snapshot = event.data as SessionSnapshot, next = snapshot.transcript!, previous = histories.get(id);
        const offset = previous?.version === next.version && previous.length <= next.length ? previous.length : 0;
        const header = encode({type:event.type,sessionId:id,offset:offset || undefined});
        write(`data: ${header.slice(0,-1)},"data":${snapshotJSON(snapshot,offset)}}\n\n`);
        if (delta) histories.set(id,next);
        return;
      }
      if (delta && id && event.type==="event") {
        const data = event.data as import("@earendil-works/pi-coding-agent").AgentSessionEvent;
        if (data.type==="message_update" && data.message.role==="assistant") {
          const {message,assistantMessageEvent:part} = data;
          const index = "contentIndex" in part ? part.contentIndex : -1;
          const block = message.content[index], previous = partials.get(id);
          const value = part.type==="text_delta" && block?.type==="text" ? block.text :
            part.type==="thinking_delta" && block?.type==="thinking" ? block.thinking : undefined;
          // Pi can merge several chunks into the live block before delivering a delta.
          const suffix = value !== undefined && previous?.timestamp===message.timestamp && previous.index===index &&
            previous.field===part.type && value.startsWith(previous.value) ? value.slice(previous.value.length) : undefined;
          if (value !== undefined) partials.set(id,{timestamp:message.timestamp,index,field:part.type,value});
          else partials.delete(id);
          event = {...event,data:{type:data.type,message:suffix===undefined ? message : undefined,
            assistantMessageEvent:{type:part.type,contentIndex:index,delta:suffix}}};
        } else if (data.type==="message_end" || data.type==="agent_settled") partials.delete(id);
        else if (data.type==="agent_end" || data.type==="turn_end") event={...event,data:{type:data.type}};
      }
      write(`data: ${encode(event)}\n\n`);
    },{sessions});
    const heartbeat=setInterval(()=>url.searchParams.get("heartbeat")==="1"
      ?write(`data: ${encode({type:"heartbeat",data:{at:Date.now()}})}\n\n`)
      :write(": heartbeat\n\n"),15000);
    res.on("close",cleanup);res.on("finish",cleanup);res.on("error",()=>{cleanup();res.destroy();});
    runtime.listeners.add(send);
    send({ type: "state", data: runtime.store.state });
    const progress = Object.fromEntries(runtime.store.state.sessions.filter(record => record.parentId && record.status === "running").map(record => [record.id, runtime.subagentProgress(record)]));
    send({ type: "activity", data: { requestIds: Array.from(runtime.requests.keys()), subagentProgress: progress } });
    for (const { request } of runtime.requests.values()) send({ type: "ui", data: request });
    return;
  }
  if(path==="/api/applications" && method==="GET") { json(res,(await workspaceApplications(url.searchParams.has("refresh"))).map(({id,name,icon})=>({id,name,icon}))); return; }
  if(resource==="workspaces" && id && action==="open" && method==="POST") {
    const w=workspace(runtime,id);if(w.remote)throw new Error("SSH 工作区请使用右侧文件面板；本地打开方式不适用于远端目录"); const data=await body(req);
    const win=process.platform==="win32";
    const requested=data.path===undefined?undefined:localPath(w.path,text(data.path));
    let file=requested!==undefined;
    if(requested && data.directoryOnly && !(await stat(requested).catch(()=>null))?.isDirectory()){json(res,{opened:false});return;}
    const app=file&&data.applicationId==="default"
      ? {id:"default",name:"默认应用",command:win?join(process.env.SystemRoot||"C:/Windows","System32/rundll32.exe"):process.platform==="darwin"?"/usr/bin/open":"xdg-open",prefix:win?["shell32.dll,ShellExec_RunDLL"]:[]}
      : (await workspaceApplications()).find(a=>a.id===data.applicationId);
    if(!app)throw new Error("应用未安装或不可用");
    const record=data.sessionId?runtime.store.record(text(data.sessionId,100)):undefined;if(record && record.workspaceId!==w.id)throw new Error("会话不属于当前工作区");
    let cwd=await directory(record?.cwd||w.path),target=cwd;
    if(requested){
      if(!["default","file-manager","cursor","vscode"].includes(app.id))throw new Error("此应用不支持打开文件");
      target=await realpath(requested);
      const info=await stat(target);
      file=info.isFile();
      if(!file&&!(info.isDirectory()&&app.id==="file-manager"))throw new Error("仅支持打开普通文件");
      cwd=file?dirname(target):target;
    }
    const location=app.id==="file-manager"&&file?cwd:target;
    const args=[...("prefix" in app?app.prefix||[]:[]),...(app.id==="powershell"?[]:app.id==="gitbash"?[`--cd=${cwd}`]:app.id==="file-manager"&&file&&process.platform==="darwin"?["-R",target]:[location])];
    // Interactive applications must not inherit Electron's Node mode or a hidden window.
    const env={...process.env};for(const key of Object.keys(env))if(["ELECTRON_RUN_AS_NODE","NODE_OPTIONS","VSCODE_IPC_HOOK_CLI"].includes(key.toUpperCase()))delete env[key];
    if(process.platform==="win32"&&app.id==="file-manager") {
      // Match DSH's shell handoff: a file URI avoids Explorer's raw-path parsing.
      const uri=pathToFileURL(target).href.replace(/(?:%[89A-F][0-9A-F])+/gi,value=>decodeURIComponent(value)).replaceAll(",","%2C").replaceAll("=","%3D");
      await promisify(execFile)(app.command,[...(file?["/select,"]:[]),uri],{cwd,env,windowsHide:false,timeout:10000}).catch(error=>{if(error.code!==1)throw new Error(`无法打开文件资源管理器：${safeError(error)}`);});
    } else await new Promise<void>((resolve,reject)=>{
      const child=spawn(app.command,args,{cwd,env,detached:true,stdio:"ignore",windowsHide:false});
      const finish=(error?:Error)=>{clearTimeout(timer);child.unref();error?reject(error):resolve();};
      const timer=setTimeout(()=>finish(),1000);
      child.once("error",()=>finish(new Error(`无法启动 ${app.name}，请检查安装后重试`)));
      child.once("exit",code=>finish(code!==0?new Error(`${app.name} 启动失败（退出码 ${code}），请检查应用安装`):undefined));
    });json(res,{opened:true});return;
  }
  if(path==="/api/browser"&&method==="GET"){json(res,await runtime.browser.status());return;}
  if(path==="/api/browser"&&method==="POST"){const data=await body(req);json(res,await runtime.browser.command(data as unknown as import("./browser.ts").BrowserCommand));return;}
  if(resource==="schedules") {
    if(!id&&method==="GET"){json(res,{tasks:runtime.store.state.schedules,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone});return;}
    if(!id&&method==="POST"){json(res,await runtime.scheduler.save(await body(req)));return;}
    if(id&&method==="PATCH"){json(res,await runtime.scheduler.save(await body(req),id));return;}
    if(id&&method==="DELETE"){runtime.scheduler.remove(id);json(res,{ok:true});return;}
    if(id && (action==="run" || action==="dismiss") && method==="POST") {
      const {missedSlot} = Number(req.headers["content-length"]) || req.headers["transfer-encoding"] ? await body(req) : {};
      const task = runtime.scheduler.find(id);
      if ((action==="dismiss" || missedSlot!==undefined) && (!task.missedSlot || missedSlot!==task.missedSlot)) {
        json(res,{error:"该计划已处理，请刷新"},409);return;
      }
      if (action==="dismiss") { task.missedSlot=undefined;runtime.changed();json(res,{ok:true});return; }
      void runtime.scheduler.run(id,missedSlot).catch(()=>{});json(res,{accepted:true},202);return;
    }
    if(id&&action==="stop"&&method==="POST"){const task=runtime.scheduler.find(id);if(task.lastSessionId&&task.lastStatus==="running"){await runtime.stop(task.lastSessionId);}json(res,{ok:true});return;}
  }
  if (path === "/api/state" && method === "GET") { json(res, runtime.store.state); return; }
  if (path === "/api/proxy" && method === "POST") {
    const data=await body(req),previous=runtime.store.state.preferences.proxy;
    if(data.proxy!==null && (typeof data.proxy!=="string" || data.proxy.length>2048 || /[\x00-\x1f\x7f]/.test(data.proxy)))throw new Error("代理地址无效");
    const proxy=typeof data.proxy==="string"?data.proxy.trim():null;
    if(proxy)try{const url=new URL(proxy);if(!["http:","https:"].includes(url.protocol)||url.pathname!=="/"||url.search||url.hash)throw 0;}catch{throw new Error("代理地址必须是 HTTP / HTTPS URL，例如 http://127.0.0.1:7890");}
    if(data.model!==undefined)throw new Error("仅支持全局代理和供应商代理");
    const config={...previous,providers:{...previous?.providers}};
    if(data.provider!==undefined){const provider=text(data.provider,256).trim();if(!provider||/[\x00-\x1f\x7f]/.test(provider)||["__proto__","constructor","prototype"].includes(provider))throw new Error("供应商 ID 无效");if(proxy==="")delete config.providers[provider];else config.providers[provider]=proxy;}
    else {if(proxy===null)throw new Error("全局代理请留空以清除");config.global=proxy;}
    runtime.store.state.preferences.proxy=config;
    try{runtime.changed();}catch(error){runtime.store.state.preferences.proxy=previous;throw error;}
    json(res,config);return;
  }
  if (path === "/api/discover" && method === "POST") { await runtime.discover(); json(res, runtime.store.state); return; }
  if (path === "/api/model-config" && method === "GET") { json(res, modelConfig()); return; }
  if (path === "/api/model-config" && method === "POST") {
    const data = await body(req); const models = await runtime.modelRuntime(); await models.refresh({ allowNetwork: false });
    if (data.operation === "default" && !(await runtime.models()).models.some(m => m.provider === data.provider && m.id === data.model)) throw new Error("默认模型必须是已导入且已认证的可用模型");
    if(data.operation==="import")runtime.assertModelSelection(data.provider?.id,data.models?.map((m:any)=>m.id));
    mutateModelConfig(data, models.getProviders().map(p => p.id));
    const selection=runtime.store.state.preferences.modelSelection;
    if((data.operation==="save"||data.operation==="save_provider")&&selection?.[data.originalProvider||data.provider.id]){
      const previous=data.originalProvider||data.provider.id,ids=selection[previous].map(id=>data.operation==="save"&&id===data.originalModel?data.model.id:id);
      if(previous!==data.provider.id)delete selection[previous];selection[data.provider.id]=ids;runtime.changed();
    }
    if(data.operation==="import"){
      const catalog=await runtime.selectModels(data.provider.id,data.models.map((m:any)=>m.id));
      json(res,{...modelConfig(),catalog});return;
    }
    if(data.operation==="delete_provider"&&selection){delete selection[data.provider];runtime.changed();}
    if(data.operation==="delete_model"&&selection?.[data.provider]){selection[data.provider]=selection[data.provider].filter(id=>id!==data.model);runtime.changed();}
    const providerProxies=runtime.store.state.preferences.proxy?.providers;
    if((data.operation==="save"||data.operation==="save_provider")&&data.originalProvider&&data.originalProvider!==data.provider.id&&providerProxies&&Object.hasOwn(providerProxies,data.originalProvider)){providerProxies[data.provider.id]=providerProxies[data.originalProvider];delete providerProxies[data.originalProvider];runtime.changed();}
    if(data.operation==="delete_provider"&&providerProxies){delete providerProxies[data.provider];runtime.changed();}
    const catalog = await runtime.models(); runtime.emit({ type: "models", data: catalog }); json(res, { ...modelConfig(), catalog }); return;
  }
  if (path === "/api/models" && method === "GET") { json(res, await runtime.models(url.searchParams.get("sessionId") || undefined, url.searchParams.get("refresh")==="1", url.searchParams.get("workspaceId") || undefined)); return; }
  if (path === "/api/models/capabilities" && method === "GET") { json(res,modelCapabilities(text(url.searchParams.get("api"),150),text(url.searchParams.get("id"),256))??null);return; }
  if (path === "/api/models/api-key" && method === "GET") {
    const provider=text(url.searchParams.get("provider"),150),stored=readStoredCredential(provider,join(agentDir,"auth.json"));
    let key=stored?.type==="api_key"?stored.key:"";
    if(provider===LLAMA_PROVIDER_ID&&(await runtime.modelRuntime()).getRegisteredNativeProvider(provider)){
      const address=stored?.type==="api_key"&&stored.env?.LLAMA_BASE_URL;
      json(res,{key:key??"",baseUrl:address||process.env.LLAMA_BASE_URL||DEFAULT_LLAMA_SERVER_URL});return;
    }
    if(!stored){
      const models=await runtime.modelRuntime();
      if(models.getProviderAuthStatus(provider).source==="environment"&&(await models.checkAuth(provider))?.type==="api_key")key=(await models.getAuth(provider))?.auth.apiKey||"";
    }
    json(res,{key});return;
  }
  if (path === "/api/models/selection" && method === "POST") {const data=await body(req);json(res,await runtime.selectModels(text(data.provider,256),data.models));return;}
  if (path === "/api/models/discover" && method === "POST") {const data=await body(req),controller=new AbortController(),cancel=()=>controller.abort();res.on("close",cancel);try{json(res,await runtime.discoverModels(data,controller.signal));}finally{res.off("close",cancel);}return;}
  if (path === "/api/models/test" && method === "POST") {
    const data=await body(req),provider=text(data.provider,256),model=text(data.model,500),prompt=data.prompt===undefined?undefined:text(data.prompt,10000);
    if(url.searchParams.get("stream")!=="1"){json(res,await runtime.testModel(provider,model,url.searchParams.get("sessionId")||undefined,{prompt,draft:data.draft}));return;}
    res.writeHead(200,{"Content-Type":"application/x-ndjson; charset=utf-8","Cache-Control":"no-store"});res.flushHeaders();
    const controller=new AbortController(),cancel=()=>controller.abort(),log=(event:import("./types.ts").ModelProbeLog)=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(event)+"\n");};res.on("close",cancel);
    let loggedError=false;
    try{await runtime.testModel(provider,model,undefined,{prompt,draft:data.draft,signal:controller.signal,log:event=>{if(event.kind==="error")loggedError=true;log(event);}});}catch(error){if(!loggedError)log({at:new Date().toISOString(),kind:"error",data:{message:safeError(error)}});}finally{res.off("close",cancel);res.end();}return;
  }
  if (path === "/api/models" && method === "POST") {
    const data = await body(req);const provider = text(data.provider, 150); const models = await runtime.modelRuntime();
    if (data.operation === "cancel_oauth") { runtime.authControllers.get(provider)?.abort(); json(res,{ok:true}); return; }
    if (data.operation === "logout") await models.logout(provider);
    else if (data.operation === "api_key") {
      const key = text(data.key, 20000).trim();
      if (provider===LLAMA_PROVIDER_ID&&models.getRegisteredNativeProvider(provider)) {
        const address=text(data.baseUrl,2048).trim(),url=URL.parse(address);
        if(!url||!["http:","https:"].includes(url.protocol)||url.username||url.password||url.hash||url.search)throw new Error("请填写不含凭据、查询参数和片段的 HTTP 或 HTTPS 服务地址");
        if(!key&&process.env.LLAMA_API_KEY&&url.origin!==URL.parse(process.env.LLAMA_BASE_URL||DEFAULT_LLAMA_SERVER_URL)?.origin)throw new Error("服务地址已变更，请显式填写 API Key，避免转发环境变量中的密钥");
        await runtime.withProxy(provider,async()=>{
          const signal=AbortSignal.timeout(15000);
          await models.login(provider,"api_key",{signal,prompt:async prompt=>prompt.type==="text"?address:key,notify(){}});
          const result=await models.refresh({providers:[provider],allowNetwork:true,force:true,signal});
          if(result.aborted)throw new Error("模型刷新超时，请重试");
          if(result.errors.has(provider))throw result.errors.get(provider);
        });
      } else {
        if (!key) throw new Error("API Key 不能为空");
        let provided = false;
        await models.login(provider, "api_key", { prompt: async prompt => {
          if (prompt.type !== "secret" || provided) throw new Error("该供应商需要额外的认证信息");
          provided = true;
          return key;
        }, notify() {} });
      }
    }
    else if (data.operation === "oauth") {
      const settings=SettingsManager.create(agentDir,agentDir),deviceId=settings.getOrCreateDeviceId();await settings.flush();
      runtime.authControllers.get(provider)?.abort();
      const controller = new AbortController(); runtime.authControllers.set(provider,controller);
      let auth:import("./types.ts").OAuthState={provider,status:"waiting"};
      const update=(data:Partial<typeof auth>)=>{auth={...auth,...data};if(runtime.authControllers.get(provider)===controller)runtime.emit({type:"auth",data:auth});};
      void runtime.withProxy(provider,()=>models.login(provider, "oauth", {
        signal: controller.signal,
        prompt: async prompt => { const result = await runtime.ask({ type: prompt.type === "select" ? "select" : prompt.type === "secret" ? "secret" : "input", title: prompt.message, url:auth.url, options: prompt.type === "select" ? prompt.options.map(o => o.id) : undefined, oauth:{provider,kind:prompt.type,placeholder:"placeholder" in prompt?prompt.placeholder:undefined,labels:prompt.type==="select"?prompt.options.map(o=>o.label):undefined} }, AbortSignal.any([controller.signal,...(prompt.signal?[prompt.signal]:[])])); if (result === undefined) throw new Error("登录已取消"); return String(result); },
        notify: event => { if (event.type === "auth_url") update({url:event.url,message:event.instructions}); else if (event.type === "device_code") update({url:event.verificationUri,userCode:event.userCode}); else update({message:event.message}); },
      },{getDeviceId:()=>deviceId,agentName:"Pi Desk"})).then(async () => {if(data.selectModels===true&&runtime.store.state.preferences.modelSelection?.[provider]===undefined){const catalog=await runtime.models();(runtime.store.state.preferences.modelSelection??={})[provider]=catalog.defaultProvider===provider&&catalog.defaultModel?[catalog.defaultModel]:[];runtime.changed();}runtime.emit({ type: "models", data: await runtime.models() });update({status:"complete"});}).catch(error => {if(runtime.authControllers.get(provider)!==controller)return;const message=controller.signal.aborted?"登录已取消":safeError(error);update({status:controller.signal.aborted?"cancelled":"error",message});}).finally(() => {if(runtime.authControllers.get(provider)===controller)runtime.authControllers.delete(provider);});
      json(res, { started: true }); return;
    } else throw new Error("未知认证操作");
    const catalog = await runtime.models(); runtime.emit({ type: "models", data: catalog }); json(res, catalog); return;
  }
  if (resource === "ui" && id && method === "POST") { const data = await body(req); const pending = runtime.requests.get(id); if (!pending) throw new Error("请求已结束"); if(pending.request.type==="confirm"&&data.value!==undefined&&typeof data.value!=="boolean")throw Error("无效的审批结果"); if(pending.request.type==="question"&&data.value!==undefined&&(typeof data.value!=="string"||!data.value.trim()||data.value.length>10000))throw new Error("请填写有效回答（最多 10000 字符）"); pending.resolve(data.value); json(res, { ok: true }); return; }
  if (path === "/api/preferences" && method === "GET") { json(res, {language:runtime.store.state.preferences.language ?? "zh-CN"}); return; }
  if (path === "/api/preferences" && method === "POST") {
    const data = await body(req);
    if (data.language !== undefined && !["zh-CN","en"].includes(data.language)) throw new Error("Unsupported language");
    if (data.windowsNotifications !== undefined && typeof data.windowsNotifications !== "boolean") throw new Error("Invalid notification preference");
    if (data.theme !== undefined && !["light", "dark", "system"].includes(data.theme)) throw new Error("无效主题");
    if (data.maxRetries !== undefined && (!Number.isSafeInteger(data.maxRetries) || data.maxRetries < 0 || data.maxRetries > 100)) throw new Error("最大重试次数必须是 0–100 的整数");
    const lastWorkspaceDirectory=data.lastWorkspaceDirectory===undefined?undefined:await directory(text(data.lastWorkspaceDirectory));
    const previous=runtime.store.state.preferences;
    runtime.store.state.preferences={...previous,...(lastWorkspaceDirectory?{lastWorkspaceDirectory}:{}),...(data.language!==undefined?{language:data.language}:{}),...(data.windowsNotifications!==undefined?{windowsNotifications:data.windowsNotifications}:{}),...(data.theme!==undefined?{theme:data.theme}:{}),...(data.maxRetries!==undefined?{maxRetries:data.maxRetries}:{}),
      ...(data.defaultRoleId!==undefined?{defaultRoleId:runtime.resolveRoleId(data.defaultRoleId)}:{}),
      ...(data.defaultModeId!==undefined?{defaultModeId:runtime.resolveMode(data.defaultModeId).id}:{})};
    try{runtime.changed();}catch(error){runtime.store.state.preferences=previous;throw error;}
    if(data.maxRetries!==undefined)for(const live of runtime.live.values())live.session.settingsManager.applyOverrides({retry:{enabled:true,maxRetries:data.maxRetries}});
    json(res, runtime.store.state.preferences); return;
  }
  if (path === "/api/browse" && method === "POST") {
    const data = await body(req);
    const exeDir = dirname(process.execPath);
    const preferred = text(data.path ?? "") || runtime.store.state.preferences.lastWorkspaceDirectory;
    const start = preferred ? await directory(preferred).catch(() => exeDir) : exeDir;
    if (data.desktop === true) { json(res,{start}); return; }
    if (!(fullAccess||localRequest(req))) {
      throw new Error("请在运行 Pi Desk 的电脑上浏览目录，或直接输入项目路径。");
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const options = { cwd:start, windowsHide:true, signal:controller.signal };
    try {
      const exec = promisify(execFile);
      let selected;
      if (process.platform === "win32") {
        const script = await readFile(new URL("../internal/workspaceapp/choose-folder.ps1", import.meta.url), "utf8");
        selected = await exec("powershell.exe", ["-NoProfile","-NonInteractive","-STA","-Command",script],
          {...options, cwd:exeDir, env:{...process.env, PI_DESK_BROWSE_START:start}});
      } else if (process.platform === "darwin") {
        selected = await exec("osascript", ["-e", "try", "-e", "POSIX path of (choose folder default location (POSIX file (system attribute \"PWD\")))", "-e", "on error number -128", "-e", "return \"\"", "-e", "end try"], {...options, env:{...process.env,PWD:start}});
      } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
        selected = await exec("zenity", ["--file-selection","--directory","--filename",start+"/"], options);
      } else { throw new Error("No desktop session"); }
      json(res, {path:selected.stdout.replace(/[\r\n]+$/, "") || null});
    } catch (error) {
      if (controller.signal.aborted) return;
      if (process.platform !== "linux" || (error as {code?:number}).code !== 1) throw new Error("无法打开系统目录选择器，请直接输入项目路径。", {cause:error});
      json(res,{path:null});
    }
    return;
  }
  if (path === "/api/browse" && method === "GET") {
    const dir = await directory(url.searchParams.get("path") || homedir()); const entries = await readdir(dir, { withFileTypes: true });
    const parent = dirname(dir);
    const drives = process.platform === "win32" && parent === dir
      ? (await Promise.all(Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", async letter => {
          const root = letter + ":\\";
          return root !== dir && await stat(root).then(s=>s.isDirectory(),()=>false) ? root : "";
        }))).filter(Boolean) : undefined;
    json(res, { path: dir, parent, drives, entries: entries.filter(e => e.isDirectory()).map(e => ({ name: e.name, path: join(dir, e.name) })).sort((a,b)=>a.name.localeCompare(b.name)) }); return;
  }
  if (resource === "workspaces") {
    if (id === "default-path" && method === "GET") { json(res, join(deskDir, "workspaces", randomUUID())); return; }
    if (!id && method === "POST") {
      const data = await body(req);
      let w: Workspace | undefined;
      if (data.remote === true) w = await runtime.remote.add(data);
      else {
        const cwd = await directory(text(data.path), true);
        w = runtime.workspaceForDirectory(cwd);
        if (!w) { w = { id: randomUUID(), name: typeof data.name === "string" && data.name.trim() ? data.name.slice(0, 100) : basename(cwd) || cwd, path: cwd, trusted: true }; runtime.store.state.workspaces.push(w); }
        w.trusted = true; w.hidden = false;
      }
      const workspaceId = w.id;
      const startSession = data.startSession === true && !w.archived && !runtime.store.state.sessions.some(r => r.workspaceId === workspaceId && !r.parentId);
      const initialSessionId = startSession ? runtime.create(workspaceId).id : undefined;
      if (!initialSessionId && !w.remote) runtime.changed();
      json(res, {...w, initialSessionId}); return;
    }
    if(id&&action==="reconnect"&&method==="POST"){
      const w=workspace(runtime,id);if(!w.remote)throw new Error("不是 SSH 工作区");
      const {reviewedFingerprint}=req.headers["content-type"]?await body(req):{};
      await runtime.remote.connect(w,false,reviewedFingerprint===undefined?undefined:text(reviewedFingerprint,64));
      json(res,w);return;
    }
    if(id&&action==="ssh-info"&&method==="GET"){const w=workspace(runtime,id);if(!w.remote)throw new Error("不是 SSH 工作区");json(res,await runtime.remote.sshInfo(w));return;}
    if(id&&action==="disconnect"&&method==="POST"){const w=runtime.store.state.workspaces.find(w=>w.id===id);if(!w?.remote)throw new Error("不是 SSH 工作区");if(runtime.store.state.sessions.some(r=>r.workspaceId===id&&(r.status==="running"||runtime.creating.has(r.id)))||runtime.store.state.schedules?.some(task=>task.workspaceId===id&&task.lastStatus==="running"))throw new Error("工作区仍有运行中的任务或正在加载资源");await runtime.remote.disconnect(id);json(res,w);return;}
    if (id && !action && method === "PATCH") {
      const data = await body(req), w = workspace(runtime, id);
      if (data.pinned !== undefined && typeof data.pinned !== "boolean") throw new Error("置顶状态必须是布尔值");
      const sessions = runtime.store.state.sessions.filter(r => r.workspaceId === id);
      if (data.archived !== undefined && typeof data.archived !== "boolean") throw new Error("归档状态必须是布尔值");
      if (data.archived && (sessions.some(r => r.status === "running" || runtime.creating.has(r.id)) || runtime.store.state.schedules?.some(task => task.workspaceId === id && task.lastStatus === "running"))) throw new Error("请先停止此工作区中的任务");
      if (data.path !== undefined) {
        if (Object.keys(data).length !== 1) throw Error("请单独修改工作区目录");
        const path = text(data.path).trim();
        if (w.remote) await runtime.remote.changeDirectory(w, path);
        else {
          if (!isAbsolute(path) && !/^~([/\\]|$)/.test(path)) throw Error("请输入项目绝对路径");
          const cwd = await directory(path).catch(error => {
            if (error.code === "ENOENT" || error.code === "ENOTDIR") throw Error("目录不存在，请选择已有目录");
            throw error;
          });
          runtime.setWorkspaceDirectory(w, cwd);
        }
        json(res, w); return;
      }
      if (data.name !== undefined) {const name=text(data.name,100).trim();if(!name)throw new Error("工作区名称不能为空");if(runtime.store.state.workspaces.some(item=>item.id!==id&&!item.hidden&&item.name===name))throw new Error("已有同名工作区");w.name=name;}
      if (data.archived !== undefined) {
        w.archived = data.archived;
        for (const record of sessions) record.archived = w.archived;
      }
      if (data.pinned !== undefined) w.pinned = data.pinned;
      if (data.trusted === true) w.trusted = true;
      if (data.agent !== undefined) {
        if (!data.agent || typeof data.agent !== "object" || Array.isArray(data.agent)) throw Error("Agent 配置无效");
        const value = data.agent as Record<string, unknown>, previous = w.agent || {}, next: Workspace["agent"] = { ...previous };
        if (value.mode !== undefined) { next.mode = value.mode === null ? undefined : runtime.resolveMode(text(value.mode)).id; }
        if (value.roleId !== undefined) { next.roleId = value.roleId === null ? undefined : runtime.resolveRoleId(value.roleId); }
        if (value.model !== undefined) { const model = value.model === null ? "" : text(value.model, 300).trim(); next.model = model || undefined; }
        if (value.thinking !== undefined) { const thinking = value.thinking === null ? "" : text(value.thinking, 20); if (thinking && !["off","minimal","low","medium","high","xhigh","max"].includes(thinking)) throw Error("无效思考强度"); next.thinking = thinking || undefined; }
        if (value.instructions !== undefined) { const instructions = value.instructions === null ? "" : text(value.instructions, 64 * 1024).trim(); next.instructions = instructions || undefined; }
        w.agent = Object.keys(next).length ? next : undefined;
      }
      runtime.changed(); json(res, w); return;
    }
    if (id && (!action && method === "DELETE" || action === "remove" && method === "POST")) {
      const w = runtime.store.state.workspaces.find(workspace => workspace.id === id);
      if (!w) throw new Error("工作区不存在");
      const sessions = runtime.store.state.sessions.filter(record => record.workspaceId === id);
      const schedules = runtime.store.state.schedules?.filter(task => task.workspaceId === id) ?? [];
      if (sessions.some(r => r.status === "running" || runtime.creating.has(r.id)) || schedules.some(task => task.lastStatus === "running")) throw Error("工作区仍有运行中的任务或正在加载资源");
      for (const task of schedules) { task.enabled = false; task.nextRunAt = undefined; }
      const { retained } = await runtime.remove(sessions.map(record => record.id), false);
      await runtime.remote.disconnect(id);
      w.hidden = true;
      runtime.changed();
      json(res, { ok: true, ...(retained && { retained }) });
      return;
    }
  }
  if (resource === "skills" && id) {
    const w=workspace(runtime,id),cwd=w.remote?await runtime.remote.anchor(w):w.path;
    if(method==="GET"){json(res,await skillCatalog(cwd,url.searchParams.has("path")?text(url.searchParams.get("path")):undefined,runtime.store.state.preferences.disabledSkills));return;}
    if(method==="POST"){await runtime.changeSkill(cwd,await body(req));json(res,{skills:await skillCatalog(cwd,undefined,runtime.store.state.preferences.disabledSkills),disabledSkills:runtime.store.state.preferences.disabledSkills||[]});return;}
  }
  if(resource==="plugins"&&id){
    const w=workspace(runtime,id),cwd=w.remote?await runtime.remote.anchor(w):w.path;
    if(method==="GET"){json(res,url.searchParams.has("id")?await readPlugin(cwd,text(url.searchParams.get("id")),runtime.store.state.preferences.pluginOverrides):await pluginCatalog(cwd,runtime.store.state.preferences.pluginOverrides));return;}
    if(method==="POST"){const warnings=await runtime.changePlugin(cwd,await body(req));json(res,{plugins:await pluginCatalog(cwd,runtime.store.state.preferences.pluginOverrides),overrides:runtime.store.state.preferences.pluginOverrides,warnings});return;}
  }
  if(resource==="mcp"&&id){
    const w=workspace(runtime,id),cwd=w.remote?await runtime.remote.anchor(w):w.path,scope=url.searchParams.get("scope")||"effective";
    if(method==="GET"){json(res,url.searchParams.has("name")?await mcpDefinition(cwd,scope,text(url.searchParams.get("name"),256)):await mcpCatalog(cwd,scope));return;}
    if(method==="POST"){const data=await body(req);if(data.operation==="debug"){const controller=new AbortController(),close=()=>controller.abort();res.once("close",close);try{const result=await debugMcp(cwd,data,async provider=>{try{return(await(await runtime.modelRuntime()).getAuth(provider))?.auth.apiKey;}catch{return undefined;}},controller.signal);if(!res.destroyed)json(res,result);}finally{res.off("close",close);}return;}await mutateMcp(cwd,data);await runtime.invalidateResources();json(res,await mcpCatalog(cwd,scope));return;}
  }
  if (resource === "resources" && id) {
    const w=workspace(runtime,id),cwd=w.remote?await runtime.remote.anchor(w):w.path; const scope=url.searchParams.get("scope") || "project";
    if(method==="GET" && url.searchParams.get("view")==="prompts") { json(res,await runtime.draftPrompts(cwd,url.searchParams.get("mode"))); return; }
    if(method==="GET") { json(res,url.searchParams.has("path") ? await readResource(cwd,scope,text(url.searchParams.get("path"))) : await resources(cwd,scope)); return; }
    if(method==="POST") {
      const data=await body(req);
      await mutateResource(cwd,scope,data);
      if ((data.operation==="save" || data.operation==="delete") && /^prompts[/\\].*\.md$/i.test(data.path)) {
        await runtime.refreshPrompts(scope==="user" ? undefined : id);
      }
      json(res,await resources(cwd,scope)); return;
    }
  }
  if (resource === "sessions") {
    if (!id && method === "GET") { json(res, runtime.searchSessions(text(url.searchParams.get("search") ?? "", 1000))); return; }
    if (!id && method === "POST") {
      const data = await body(req);
      if (data.model || data.thinking !== undefined) {
        const {models} = await runtime.models(undefined, false, data.workspaceId);
        const selected = models.find(m=>`${m.provider}/${m.id}`===data.model);
        if (!selected) throw new Error("请选择工作区中已启用且已认证的模型");
        if (data.thinking !== undefined && !selected.thinkingLevels.includes(data.thinking)) throw new Error("当前模型不支持此思考强度");
      }
      json(res, runtime.create(text(data.workspaceId), data.mode, {...(typeof data.model === "string" && data.model ? { model: data.model } : {}),...(data.thinking!==undefined?{thinking:data.thinking}:{}),...(data.roleId!==undefined?{roleId:runtime.resolveRoleId(data.roleId)}:{})})); return;
    }
    if (!id) throw new Error("缺少会话 id"); const record = runtime.store.record(id);
    if (action === "export" && method === "GET") {
      if (!record.sessionPath) throw new Error("此会话还没有可导出的记录");
      const file = await open(record.sessionPath, "r");
      try {
        const info = await file.stat();
        if (!info.isFile() || !info.size) throw new Error("此会话还没有可导出的记录");
        const filename = encodeURIComponent(basename(record.sessionPath)).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16)}`);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="session.jsonl"; filename*=UTF-8''${filename}`,
          "Content-Length": info.size,
        });
        await pipeline(file.createReadStream({ end: info.size - 1 }), res);
      } finally {
        await file.close();
      }
      return;
    }
    if (action === "share" && method === "GET") {
      const snapshot = await runtime.snapshot(id);
      const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]!));
      const textOf = (message: ChatMessage) => typeof message.content === "string" ? message.content : message.content.filter(part => part.type === "text").map(part => part.text || "").join("\n");
      const body = snapshot.messages.filter(message => message.role === "user" || message.role === "assistant").map(message => `<article><h2>${escape(message.role === "user" ? "用户" : "Pi")}</h2><pre>${escape(textOf(message))}</pre></article>`).join("\n");
      const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(record.title)}</title><style>body{max-width:860px;margin:40px auto;padding:0 20px;font:15px/1.6 system-ui;color:#202124;background:#fff}h1{font-size:24px}article{padding:16px 0;border-top:1px solid #ddd}h2{font-size:13px;color:#666;margin:0 0 8px}pre{white-space:pre-wrap;margin:0;font:inherit}</style><h1>${escape(record.title)}</h1><p>Pi Desk · ${escape(new Date(record.createdAt).toLocaleString())}</p>${body}`;
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Content-Disposition":`attachment; filename="pi-desk-share.html"`,"Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'"});
      res.end(html); return;
    }
    if (action === "role" && method === "POST") { json(res, await runtime.selectRole(id, (await body(req)).roleId)); return; }
    if (!action && method === "DELETE") { json(res, await runtime.remove(id, url.searchParams.get("children") === "1")); return; }
    if (action === "read" && method === "POST") { record.unread=false;runtime.changed(record);json(res,{ok:true});return; }
    if (action === "composer" && method === "GET") { json(res, { text: record.draft, files: record.draftFiles, version:record.draftVersion ?? 0, images: runtime.store.images(record.draftImages), pending: (record.pending || []).map(p => ({ ...p, images: runtime.store.images(p.images) })) }); return; }
    if (!action && method === "GET") {
      const history = url.searchParams.get("history");
      const preview = history === "preview" || history === "1";
      return traceSessionLoad(id, () => measureSessionLoad(preview ? "request.history" : "request.snapshot", async () => {
        if (preview) {
          const data = runtime.history(id);
          return history === "1" ? json(res,data?.messages ?? null) : sendTranscript(req,res,data);
        }
        const snapshot = await runtime.snapshot(id), prefix = snapshot.transcript;
        const offset = prefix && req.headers["x-pi-desk-transcript"] === prefix.version + ":" + prefix.length ? prefix.length : 0;
        return offset ? json(res,{...snapshot,offset}) : sendTranscript(req,res,snapshot);
      }));
    }
    if (!action && method === "PATCH") {
      const data = await body(req);
      const configurationOnly=url.searchParams.get("configuration")==="1";
      if(configurationOnly&&(!data.model&&!data.thinking||Object.keys(data).some(key=>key!=="model"&&key!=="thinking")))throw new Error("此请求仅支持模型和思考强度");
      let configuration;
      if (data.pinned !== undefined && typeof data.pinned !== "boolean") throw new Error("置顶状态必须是布尔值");
      if (data.mode !== undefined || data.model || data.thinking) { if (data.thinking && !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(data.thinking)) throw new Error("无效思考强度"); configuration=await runtime.change(id, data); }
      if(configurationOnly){json(res,configuration);return;}
      if (data.title !== undefined) {
        const title = text(data.title, 200), live = runtime.live.get(id);
        if (live) live.session.setSessionName(title);
        else if (record.sessionPath) { if (!statSync(record.sessionPath, { throwIfNoEntry: false })) throw new Error("Pi 会话文件已删除，请刷新会话列表"); SessionManager.open(record.sessionPath).appendSessionInfo(title); }
        record.title = title;
      }
      if (data.draft !== undefined || data.draftImages !== undefined) {
        if (data.draftVersion !== undefined && data.draftVersion !== (record.draftVersion ?? 0)) {
          json(res, {error:"其他窗口已更改草稿，当前窗口的编辑已保留。"}, 409); return;
        }
        const draft = data.draft === undefined ? record.draft : text(data.draft, 1024 * 1024);
        validateDraftFiles(data.draftFiles,draft);
        const images = data.draftImages === undefined ? record.draftImages : runtime.store.cacheImages(data.draftImages);
        if (data.draft !== undefined) record.draftFiles = data.draftFiles;
        record.draft = draft; record.draftImages = images; record.draftVersion = (record.draftVersion ?? 0) + 1;
      }
      if (data.pinned !== undefined) record.pinned = data.pinned;
      if (data.archived !== undefined) { if (record.status === "running") throw new Error("运行中的会话不能归档"); record.archived = Boolean(data.archived); }
      runtime.changed(record); json(res, record); return;
    }
    if (action === "recover" && method === "POST") {
      const {operation,verified,answers}=await body(req);
      if (operation!=="resume" && operation!=="dismiss") throw Error("无效的恢复操作");
      if (!await runtime.recover(record,operation,verified===true,answers)) { json(res,{error:"任务已处理，请刷新"},409);return; }
      json(res,operation==="resume"?{accepted:true}:{ok:true},operation==="resume"?202:200);return;
    }
    if (action === "goal" && method === "POST") {
      const { operation } = await body(req);
      if (!["pause","resume","clear","enableAutoResume","disableAutoResume"].includes(operation)) throw new Error("无效的目标操作");
      await runtime.goalAction(id, operation);
      json(res, { ok: true }); return;
    }
    if (action === "prompt" && method === "POST") {
      const data = await body(req); const value = text(data.text, 1024 * 1024); const images = data.images;
      if (images !== undefined && (!Array.isArray(images) || images.length > 20 || images.some((i: any) => i.type !== "image" || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(i.mimeType) || typeof i.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(i.data)))) throw new Error("图片附件格式不受支持");
      const clientId = data.clientId === undefined ? undefined : text(data.clientId, 100);
      const duplicate = () => {
        if (!clientId) return false;
        const queued = !!record.pending?.some(item=>item.id===clientId);
        const claim = record.recentSubmissions?.find(item=>item.id===clientId);
        if (!queued && !claim) return false;
        if (!queued && claim?.state==="claimed") json(res,{accepted:false,duplicate:true,uncertain:true,error:"无法确认消息是否已执行，请先检查会话记录。"},409);
        else json(res,{accepted:true,duplicate:true,queued},202);
        return true;
      };
      if (duplicate()) return;
      const live = await runtime.preparePrompt(id);
      // A concurrent request may have claimed this ID during preparation.
      if (duplicate()) return;
      if (!value.trim() && !images?.length) throw new Error("请输入消息或添加图片"); if (record.archived) throw new Error("请先恢复归档会话");
      const running = live.session.isStreaming || record.status === "running";
      validateDraftFiles(data.files,value);
      const preserveDraft = data.preserveDraft === true;
      let received: ((message: ChatMessage) => void) | undefined;
      const receipt = clientId ? new Promise<ChatMessage>(resolve => { received = resolve; }) : undefined;
      const run = runtime.runPrompt(record, live, value, images, running && data.behavior === "steer" ? "steer" : "followUp", undefined, preserveDraft,
        clientId && received ? { claim:{id:clientId,state:"claimed"}, received, files:data.files } : undefined);
      let message: ChatMessage | undefined;
      if (running || url.searchParams.get("wait")==="1") await run;
      else {
        if (receipt) message = await Promise.race([receipt, run.then(() => undefined)]);
        void run.catch(error => runtime.emit({ type: "notice", sessionId: id, data: { type: "error", message: safeError(error) } }));
      }
      const queuedItem = running && clientId ? record.pending?.find(item => item.id === clientId) : undefined;
      json(res, { accepted: true, queued: running, message, queuedItem }, 202); return;
    }
    if (action === "mcp-reconnect" && method === "POST") { await runtime.reconnectMcp(id,text((await body(req)).name,256));json(res,{ok:true});return; }
    if (action === "stop" && method === "POST") { await runtime.stop(id); json(res, { ok: true }); return; }
    if (action === "traces" && method === "GET") { json(res, runtime.traces(id)); return; }
    if (action === "reload" && method === "POST") { json(res, await runtime.reload(id)); return; }
    if (action === "retry" && method === "POST") { json(res, await retrySubagent(runtime,record,(await body(req)).verified===true)); return; }
    if (action === "delegate" && method === "POST") { json(res, await delegate(runtime, record, await body(req))); return; }
    if (action === "message" && method === "POST") { const data=await body(req); if(!["edit","resend","delete","exclude"].includes(data.operation)) throw new Error("无效消息操作"); json(res,await runtime.mutateMessage(id,text(data.entryId,100),data.operation,data.text===undefined?undefined:text(data.text,1024*1024))); return; }
    if (action === "fork" && method === "POST") { const data = await body(req); json(res, await runtime.fork(id, data.entryId)); return; }
    if (action === "queue" && method === "POST") {
      const data = await body(req);
      if (data.operation === "pause") { json(res, await runtime.pauseQueue(id)); return; }
      if (data.operation === "replace") { runtime.updateQueue(id, data.pending); json(res, { ok: true }); return; }
      if (data.operation === "move") { runtime.moveQueued(id, text(data.id, 100), text(data.targetId, 100)); json(res, { ok: true }); return; }
      if (data.operation === "delete") { runtime.deleteQueued(id, text(data.id, 100)); json(res, { ok: true }); return; }
      if (data.operation === "edit") {
        if(data.draftVersion!==undefined && data.draftVersion!==(record.draftVersion??0)){json(res,{error:"其他窗口已更改草稿，当前窗口的编辑已保留。"},409);return;}
        const draft=text(data.draft??"",1024*1024);validateDraftFiles(data.draftFiles,draft);
        json(res,runtime.editQueued(id,text(data.id,100),draft,data.images||[],data.draftFiles));return;
      }
      if (data.operation === "send") {
        await runtime.sendQueued(id, text(data.id, 100)); json(res, { accepted: true }, 202); return;
      }
      throw new Error("未知队列操作");
    }
  }
  if(resource==="files"&&id&&action==="copy"&&method==="POST"){
    const w=workspace(runtime,id);
    if(w.remote||!(fullAccess||localRequest(req)))throw new Error("只能在运行 Pi Desk 的电脑上复制本机文件");
    const path=localPath(w.path,text((await body(req)).path));
    if(!(await stat(path)).isFile())throw new Error("仅支持复制普通文件");
    const exec=promisify(execFile),options={windowsHide:true,timeout:5000,env:{...process.env,PI_DESK_COPY_PATH:path}};
    if(process.platform==="win32"){
      await exec("powershell.exe",["-NoProfile","-NonInteractive","-STA","-Command","Set-Clipboard -LiteralPath $env:PI_DESK_COPY_PATH -ErrorAction Stop"],options);
    }else if(process.platform==="darwin"){
      await exec("osascript",["-e",'set the clipboard to (POSIX file (system attribute "PI_DESK_COPY_PATH") as alias)'],options);
    }else{
      const wayland=!!process.env.WAYLAND_DISPLAY,command=wayland?"wl-copy":"xclip";
      await new Promise<void>((resolve,reject)=>{
        const child=spawn(command,wayland?["--type","text/uri-list"]:["-selection","clipboard","-t","text/uri-list"],{stdio:["pipe","ignore","ignore"],timeout:5000});
        child.on("error",reject).on("exit",code=>code===0?resolve():reject(new Error(command+" 复制文件失败")));
        child.stdin.on("error",reject).end(pathToFileURL(path).href+"\r\n");
      });
    }
    json(res,{copied:true});return;
  }
  if(resource==="files"&&id&&action==="attach"&&method==="POST"){
    const w=workspace(runtime,id),data=await body(req);
    if(data.clipboard===true){
      if(w.remote){json(res,{paths:[]});return;}
      let paths:string[]=[];
      if(process.platform==="win32"){
        const {stdout}=await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-STA","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject @((Get-Clipboard -Format FileDropList) | ForEach-Object { $_.FullName })"],{windowsHide:true,timeout:5000,maxBuffer:1024*1024});
        paths=JSON.parse(stdout.trim()||"[]");
      }
      if(!Array.isArray(paths)||paths.some(p=>typeof p!=="string")||paths.length>100)throw new Error("剪贴板文件列表无效");
      if(data.names!==undefined&&(!Array.isArray(data.names)||data.names.length&& (paths.length!==data.names.length||paths.some(p=>!data.names.includes(basename(p))))))paths=[];
      json(res,{paths});return;
    }
    if(w.remote)throw new Error("本机文件不能直接引用到 SSH 工作区，请先将文件传到远端再引用");
    if(!Array.isArray(data.files)||!data.files.length||data.files.length>20)throw new Error("一次最多引用 20 个文件");
    for(const file of data.files)if(typeof file?.name!=="string"||!file.name.trim()||file.name.length>255||file.name==="."||file.name===".."||/[\\/:*?"<>|\x00-\x1f]/.test(file.name)||typeof file.data!=="string"||file.data.length>4*Math.ceil(10*1024*1024/3)||!/^[A-Za-z0-9+/]*={0,2}$/.test(file.data))throw new Error("文件格式无效或超过 10 MiB");
    const folder=join(deskDir,"attachments",randomUUID());await mkdir(folder,{recursive:true});
    const paths:string[]=[];for(const file of data.files){const path=join(folder,file.name);await writeFile(path,Buffer.from(file.data,"base64"),{flag:"wx"});paths.push(path);}
    json(res,{paths});return;
  }
  if((resource==="office"||resource==="pdf")&&id&&(method==="GET"||method==="HEAD")){
    const file=runtime.documentPreviews.get(id);
    if(!file||file.pdf!==(resource==="pdf")){res.writeHead(404).end();return;}
    const w=workspace(runtime,file.workspaceId),{path,size,mtime}=file;
    if(w.path!==file.root||!!w.remote!==file.remote){res.writeHead(410).end();return;}
    if(!w.remote){
      const info=await stat(path);
      if(!info.isFile()||info.size!==size||info.mtimeMs!==mtime||await realpath(path)!==path){res.writeHead(410).end();return;}
    }
    res.setHeader("Accept-Ranges","bytes");
    res.setHeader("Content-Type",file.pdf?"application/pdf":"application/octet-stream");
    if(file.pdf){
      res.setHeader("X-Frame-Options","SAMEORIGIN");
      res.setHeader("Content-Disposition",`inline; filename*=UTF-8''${encodeURIComponent(basename(path)).replace(/'/g,"%27")}`);
    }
    let start=0,end=size-1;
    const range=req.headers.range;
    if(range){
      const match=/^bytes=(\d*)-(\d*)$/i.exec(range);
      if(match?.[1]){
        start=Number(match[1]);
        if(match[2])end=Math.min(end,Number(match[2]));
      }else if(match?.[2])start=Math.max(0,size-Number(match[2]));
      else start=size;
      if(start>end){res.writeHead(416,{"Content-Range":`bytes */${size}`}).end();return;}
      res.setHeader("Content-Range",`bytes ${start}-${end}/${size}`);
    }
    res.writeHead(range?206:200,{"Content-Length":end-start+1});
    if(method==="HEAD"||!size){res.end();return;}
    async function* remoteBytes(){
      for(let offset=start;offset<=end;){
        const length=Math.min(1024*1024,end-offset+1);
        yield await runtime.remote.content(w,path,w.path,false,{offset,length,modTimeMillis:mtime});
        offset+=length;
      }
    }
    await pipeline(w.remote?remoteBytes():createReadStream(path,{start,end}),res);
    return;
  }
  if (resource === "files" && id && (method === "GET"&&!action || method === "POST"&&action==="preview")) {
    const w=workspace(runtime,id),data=method==="POST"?await body(req):undefined;
    const requested=data?text(data.path):url.searchParams.get("path")||".";
    const search=url.searchParams.get("search");
    if(w.remote){json(res,await runtime.remote.files(w,requested,search,data?.contextMenu));return;}
    if(search!==null){json(res,await findFiles(w.path,text(search,200)));return;}
    const path=method==="POST"?await realpath(localPath(w.path,requested)):await fileIn(w.path,requested);const info=await stat(path);
    if(info.isDirectory()&&data?.contextMenu){json(res,{path,entries:[]});return;}
    if (info.isDirectory()) {
      if(!inside(w.path,path))throw new Error("工作区外仅支持文件预览，不支持目录浏览");
      const entries=(await readdir(path,{withFileTypes:true})).filter(e=>!e.isSymbolicLink())
        .map(e=>({name:e.name,directory:e.isDirectory(),path:relative(w.path,join(path,e.name)),mtime:undefined as number|undefined}))
        .sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name));
      if(url.searchParams.get("mtime")==="1"){
        for(let i=0;i<entries.length;i+=64)await Promise.all(entries.slice(i,i+64).map(async entry=>{
          entry.mtime=await lstat(join(path,entry.name)).then(s=>s.mtimeMs,()=>0);
        }));
      }
      json(res,{path:relative(w.path,path),entries});return;
    }
    if(!info.isFile())throw new Error("仅支持普通文件预览");
    const metadata={path:inside(w.path,path)?relative(w.path,path):path,name:basename(path),size:info.size,canCopy:data?.contextMenu&&(fullAccess||localRequest(req))};
    if(data?.contextMenu){json(res,metadata);return;}
    const content=await runtime.previewFile(w,path,info.size,info.mtimeMs);
    if(!Buffer.isBuffer(content)){json(res,{...metadata,...content});return;}
    try{const text=new TextDecoder("utf-8",{fatal:true}).decode(content);if(text.includes("\0"))throw new Error();let html:string|undefined;if(/\.html?$/i.test(path)){const token=[...runtime.htmlPreviews].find(([,file])=>file===path)?.[0]||randomUUID();runtime.htmlPreviews.set(token,path);if(runtime.htmlPreviews.size>128)runtime.htmlPreviews.delete(runtime.htmlPreviews.keys().next().value!);html=`/preview/${token}/${encodeURIComponent(basename(path))}`;}json(res,{...metadata,text,html});}catch{json(res,{...metadata,unsupported:"此文件格式暂不支持预览"});}return;
  }
  if (resource === "git" && id && method === "GET") {
    const w = workspace(runtime, id);
    const run=(args:string[])=>w.remote?runtime.remote.git(w,w.path,args):git(w.path,args);
    const [branch, status, diff, unstaged, staged, untracked] = await Promise.all([["branch", "--show-current"], ["status", "--porcelain=v1"], ["diff", "--stat"], ["diff", "--no-ext-diff", "--no-textconv", "--"], ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--"], ["ls-files", "--others", "--exclude-standard", "-z"]].map(run));
    json(res, { branch, status, diff, unstaged, staged, untracked: untracked.split("\0").filter(Boolean) }); return;
  }
  json(res, { error: "接口不存在" }, 404);
}
