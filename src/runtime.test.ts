import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, mkdir, writeFile, readFile, access, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";

test("real Pi SDK: mode isolation, native persistence, parallel/nested subagents, worktrees and cancellation", { timeout: 120000 }, async t => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-desk-sdk-")));
  process.env.PI_CODING_AGENT_DIR = join(temp, "agent"); process.env.PI_DESK_DIR = join(temp, "desk");
  const cwd = join(temp, "project"); await mkdir(join(cwd, ".pi", "extensions"), { recursive: true }); await mkdir(process.env.PI_CODING_AGENT_DIR, { recursive: true });
  let active = 0, peak = 0; const seenTools: string[][] = []; const seenUsers: string[] = []; const seenContexts:string[]=[];
  let waitForReply: ((user: string) => Promise<void>) | undefined;
  const retryRequests=new Map<string,number>();
  const longChildReply = "x".repeat(32_000) + "完整回报末尾";
  const quotaMessage="已达到 5 小时的使用上限。您的限额将在 2026-11-23 17:02:32 重置。[2026112315111678c70492d3d54238]";
  let quotaRequests=0;
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if(req.url==="/v1/responses") {
      quotaRequests++;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.end(`event: response.failed\ndata: ${JSON.stringify({type:"response.failed",response:{status:"failed",error:{code:"rate_limit_exceeded",message:quotaMessage}}})}\n\n`);return;
    }
    const request = JSON.parse(Buffer.concat(chunks).toString());
    if (request.messages[0]?.content?.includes("为侧栏生成会话标题")) { res.writeHead(400).end(); return; }
    seenTools.push((request.tools || []).map((tool: any) => tool.function.name));
    const last = request.messages.at(-1); const content = [...request.messages].reverse().find((m: any) => m.role === "user")?.content; const user = Array.isArray(content) ? content.map((p: any) => p.text || "").join("") : String(content || "");
    seenUsers.push(user); seenContexts.push(JSON.stringify(request.messages));
    if (user === "failed chain step" || user === "failed title attempt") { res.writeHead(400, {"Content-Type":"application/json"}); res.end(JSON.stringify({error:{message:"invalid fixture"}})); return; }
    if(user.startsWith("retry-http")||user==="retry-invalid-auth") {
      const attempt=(retryRequests.get(user)||0)+1;retryRequests.set(user,attempt);
      if(user!=="retry-http-success"||attempt<=2){res.writeHead(user==="retry-invalid-auth"?401:503,{"Content-Type":"application/json"});res.end(JSON.stringify({error:{message:user==="retry-invalid-auth"?"Invalid API key":"Service temporarily unavailable"}}));return;}
    }
    const goalId=/<goal_id>([^<]+)<\/goal_id>/.exec(user)?.[1];
    const tool = last?.role !== "tool" && user.includes("complete-fixture") && goalId ? { name:"goal_complete", args:{goal_id:goalId,summary:"Fixture requirements verified"} }
      : last?.role !== "tool" && user === "list settings roles fixture" ? {name:"subagent",args:{action:"list_roles"}}
      : last?.role !== "tool" && user.startsWith("read fixture path ") ? {name:"read",args:{path:user.slice("read fixture path ".length)}}
      : last?.role !== "tool" && user === "delegate settings roles fixture" ? {name:"subagent",args:{tasks:[
        {task:"selected role on minimal child",role:"审阅",mode:"minimal",access:"read"},
        {task:"explicit default on standard child",role:"默认角色",mode:"standard",access:"read"}
      ]}}
      : last?.role !== "tool" && user.startsWith("todo-toggle") ? {name:"todo",args:{action:"toggle",id:1}}
      : last?.role !== "tool" && user.startsWith("write-file") ? { name: "write", args: { path: "created.txt", content: "written by an isolated SDK subagent\n" } }
      : last?.role !== "tool" && user === "nested-slow-parent" ? {name:"subagent",args:{mode:"parallel",tasks:[{task:"slow child A",access:"read"},{task:"slow child B",access:"read"}]}}
      : last?.role !== "tool" && user === "nested-parent" ? { name: "subagent", args: { task: "nested-leaf", access: "read" } } : undefined;
    active++; peak = Math.max(peak, active);
    await waitForReply?.(user);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: 1, model: "mock", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    send({ role: "assistant" });
    await new Promise(resolve => setTimeout(resolve, user.includes("slow") ? 700 : 200));
    if (!res.destroyed) {
      if (tool) { send({ tool_calls: [{ index: 0, id: "call-" + Math.random(), type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }); send({}, "tool_calls"); }
      else if (user === "truncated chain step") { send({content:"未完成的前半段"}); send({},"length"); }
      else if (user === "nested-leaf") { send({ content: longChildReply }); send({}, "stop"); }
      else { if (user === "hello") { send({ reasoning_content: "Inspect the fixture before replying" }); await new Promise(resolve => setTimeout(resolve, 250)); } send({ content: "SDK " }); await new Promise(resolve => setTimeout(resolve, 20)); send({ content: "verified" }); send({}, "stop"); }
      res.write(`data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\ndata: [DONE]\n\n`); res.end();
    }
    active--;
  });
  model.listen(0, "127.0.0.1"); await once(model, "listening"); const port = (model.address() as { port: number }).port;
  await writeFile(join(process.env.PI_CODING_AGENT_DIR, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "mock-local-test", models: [{ id: "mock", name: "Local test model", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 1000 }] } } }));
  await writeFile(join(process.env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock", skills: [join(temp,"configured-skill","SKILL.md")], compaction: { enabled: false, keepRecentTokens: 10, reserveTokens: 100 }, retry: { enabled: false } }));
  // Migrated user installations must not reload the old subprocess delegate or duplicate hosted tools.
  const legacyExtensionDir = join(process.env.PI_CODING_AGENT_DIR, "extensions"); await mkdir(legacyExtensionDir, { recursive:true });
  for (const name of ["todo", "goal"]) await writeFile(join(legacyExtensionDir, `pi-desk-${name}.ts`), `export { default } from ${JSON.stringify(fileURLToPath(new URL(`../internal/appservice/resources/pi-desk-${name}.ts`, import.meta.url)))};`);
  await writeFile(join(legacyExtensionDir, "pi-desk-subagents.ts"), `export default function (pi) { pi.registerTool({ name:"subagent", label:"Legacy delegate", description:"Must not load", parameters:{type:"object",properties:{}}, async execute(){ throw new Error("legacy subprocess delegate"); } }); }`);
  const marker = join(cwd, "extension-loaded");
  await writeFile(join(cwd, ".pi", "extensions", "probe.ts"), `import { writeFileSync } from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'loaded'); }`);
  const togglePath=join(cwd,".pi","extensions","toggle-probe.ts"),toggleMarker=join(temp,"toggle-plugin-loaded"),packageRoot=join(temp,"plugin-package"),packagePath=join(packageRoot,"index.ts"),packageMarker=join(temp,"package-plugin-loaded"),invalidPluginPath=join(cwd,".pi","extensions","disabled-invalid.ts");
  const pluginSource=(name:string,path:string)=>`import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(path)},'module\\n');export default function(pi){appendFileSync(${JSON.stringify(path)},'factory\\n');pi.registerTool({name:${JSON.stringify(name)},label:'Fixture',description:'Plugin fixture',parameters:{type:'object',properties:{}},async execute(){return {content:[{type:'text',text:'fixture'}]};}});}`;
  await writeFile(togglePath,pluginSource("toggle_probe",toggleMarker));await writeFile(invalidPluginPath,"export default function ( {");await mkdir(packageRoot);await writeFile(packagePath,pluginSource("package_probe",packageMarker));
  await mkdir(join(packageRoot,"skills","package-fixture"),{recursive:true});await writeFile(join(packageRoot,"skills","package-fixture","SKILL.md"),"---\nname: package-fixture\ndescription: Package skills remain enabled\n---\nFixture.\n");
  await writeFile(join(packageRoot,"package.json"),JSON.stringify({name:"plugin-fixture",pi:{extensions:["index.ts"],skills:["skills"]}}));
  const pluginSettingsPath=join(process.env.PI_CODING_AGENT_DIR,"settings.json"),pluginNativeSettings=JSON.parse(await readFile(pluginSettingsPath,"utf8"));pluginNativeSettings.packages=[packageRoot];await writeFile(pluginSettingsPath,JSON.stringify(pluginNativeSettings));
  const pluginSettingsBytes=await readFile(pluginSettingsPath,"utf8");
  await writeFile(join(cwd,".pi","settings.json"),JSON.stringify({extensions:["-builtin:codemode"]}));
  await mkdir(join(cwd, ".pi", "skills", "fixture"), { recursive: true });
  await writeFile(join(cwd, ".pi", "skills", "fixture", "SKILL.md"), "---\nname: fixture\ndescription: Local integration test skill\n---\nOnly a test fixture.\n");
  const nativeSkills = [
    [join(cwd,".agents","skills","pi-desk-project-native"),"pi-desk-project-native"],
    [join(temp,".agents","skills","pi-desk-ancestor-native"),"pi-desk-ancestor-native"],
    [join(process.env.PI_CODING_AGENT_DIR,"skills","pi-desk-user-native"),"pi-desk-user-native"],
    [join(temp,"configured-skill"),"pi-desk-configured-native"],
  ];
  for (const [dir,name] of nativeSkills) { await mkdir(dir,{recursive:true}); await writeFile(join(dir,"SKILL.md"),`---\nname: ${name}\ndescription: Native discovery test fixture\n---\nOnly a fixture.\n`); }
  const mcpMarker = join(temp, "mcp-started"); const mcpScript = join(temp, "mcp.mjs");
  await writeFile(mcpScript, `import { createInterface } from 'node:readline'; import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(mcpMarker)}, String(process.pid)); const lines=createInterface({input:process.stdin}); lines.on('close',()=>process.exit()); lines.on('line',line=>{const m=JSON.parse(line); if(m.id===undefined)return; const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'probe',version:'1.0.0'}}:m.method==='tools/list'?{tools:[{name:'echo',description:'Local test echo',inputSchema:{type:'object',properties:{message:{type:'string'}},required:['message']}}]}:m.method==='tools/call'?{content:[{type:'text',text:'MCP verified'}]}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');});`);
  await writeFile(join(process.env.PI_CODING_AGENT_DIR, "mcp.json"), JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [mcpScript], exposure: "direct" } } }));
  const responsesModule = import.meta.resolve("@earendil-works/pi-ai/api/openai-responses");
  let responsesLoaded = false;
  const hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url === responsesModule) responsesLoaded = true;
    return result;
  } });
  t.after(() => hook.deregister());
  const { Runtime } = await import("./runtime.ts"); const { delegate, git, retrySubagent } = await import("./subagents.ts");
  const { Store, sessionRoot } = await import("./storage.ts");
  const legacyDir = join(temp, "legacy"); await mkdir(join(legacyDir, "composer-images"), { recursive: true });
  const legacyPath = join(legacyDir, "state.json");
  const imageBytes = Buffer.from("preserved legacy image"); const imageKey = createHash("sha256").update(imageBytes).digest("hex");
  const legacy = JSON.stringify({ version: 6, workspaces: [{ id: "legacy", name: "Legacy", location: { kind: "local", local: { canonicalPath: cwd } }, trust: "approve" }], desktop: { threads: [{ id: "old", title: "Old task", workspaceId: "legacy", workspacePath: cwd, draft: "**old Markdown draft**", composerJson: JSON.stringify({ attachments: [{ id: "image", name: "old.png", mimeType: "image/png", cacheKey: imageKey }], pending: [{ id: "pending", text: "not yet sent", images: [] }] }), status: "running" }], preferences: { appearance: "dark" } } });
  await writeFile(join(legacyDir, "composer-images", imageKey), imageBytes);
  await writeFile(legacyPath, legacy); await writeFile(join(legacyDir, "composer-images", "draft.png"), "preserved image");
  const migrated = new Store(legacyPath); assert.equal(migrated.state.workspaces[0].path, cwd); assert.equal(migrated.state.sessions[0].draft, "**old Markdown draft**"); assert.equal(migrated.state.sessions[0].status, "paused"); assert.equal(migrated.state.preferences.theme, "dark");
  assert.equal(await readFile(legacyPath, "utf8"), legacy); assert.equal(await readFile(join(process.env.PI_DESK_DIR, "composer-images", "draft.png"), "utf8"), "preserved image");
  assert.equal(migrated.images(migrated.state.sessions[0].draftImages)[0].data, imageBytes.toString("base64"));
  {
    const before = await readFile(migrated.path);
    const oldRoles = ["审阅","审阅","审阅（2）"].map(name => ({ id: randomUUID(), name, prompt: name }));
    const oldState = JSON.stringify({ ...migrated.state, preferences: { ...migrated.state.preferences, roles: oldRoles }, sessions: [{ ...migrated.state.sessions[0], roleId: oldRoles[1].id }] });
    await writeFile(migrated.path, oldState);
    try {
      const upgraded = new Store().state;
      assert.deepEqual(upgraded.preferences.roles?.map(role => [role.id, role.name]), [["审阅","审阅"],["审阅（3）","审阅（3）"],["审阅（2）","审阅（2）"]]);
      assert.equal(upgraded.sessions[0].roleId, "审阅（3）");
      const unsupported = oldState.replace(oldRoles[0].id, "unrecognized-key");
      await writeFile(migrated.path, unsupported);
      assert.throws(() => new Store(), /旧格式的角色/);
      assert.equal(await readFile(migrated.path, "utf8"), unsupported);
    } finally { await writeFile(migrated.path, before); }
  }
  {
    const fs=await import("node:fs"),{syncBuiltinESMExports}=await import("node:module"),write=fs.default.writeFileSync;
    const writes=t.mock.method(fs.default,"writeFileSync",write);syncBuiltinESMExports();
    try{
      for(let i=0;i<20;i++)migrated.save();assert.equal(writes.mock.callCount(),0,"unchanged metadata does not rewrite the file");
      migrated.state.sessions[0].draft="first durable draft";migrated.save();assert.equal(writes.mock.callCount(),1);
      migrated.state.sessions[0].draft="retry durable draft";
      const failure=t.mock.method(fs.default,"renameSync",()=>{throw Object.assign(Error("fixture disk failure"),{code:"EIO"});});syncBuiltinESMExports();
      try{assert.throws(()=>migrated.save(),/fixture disk failure/);assert.equal(JSON.parse(await readFile(migrated.path,"utf8")).sessions[0].draft,"first durable draft");}
      finally{failure.mock.restore();syncBuiltinESMExports();}
      migrated.save();assert.equal(writes.mock.callCount(),3,"failed saves must remain eligible for retry");
      assert.equal(new Store().state.sessions[0].draft,"retry durable draft","reopening restores the last successful save");
      migrated.state.sessions[0].draft="**old Markdown draft**";migrated.save();
    }finally{writes.mock.restore();syncBuiltinESMExports();}
  }
  if (process.platform === "win32") {
    const fs = await import("node:fs"), { syncBuiltinESMExports } = await import("node:module"); const rename = fs.default.renameSync; let attempts = 0;
    const temporaryLock = t.mock.method(fs.default, "renameSync", (...args: Parameters<typeof rename>) => { if (++attempts === 1) throw Object.assign(new Error("Temporary Windows reader lock"), { code: "EPERM" }); return rename(...args); });
    syncBuiltinESMExports();
    try { migrated.state.preferences.theme="light";migrated.save(); assert.equal(attempts, 2); assert.equal(JSON.parse(await readFile(migrated.path, "utf8")).sessions[0].draft, "**old Markdown draft**"); }
    finally { temporaryLock.mock.restore(); syncBuiltinESMExports(); }
  }

  assert.equal(migrated.state.sessions[0].pending?.[0].paused, true);
  assert.throws(() => migrated.cacheImages([{ type: "image", id: "bad", name: "bad", mimeType: "image/png", cacheKey: "../outside" }]), /缓存/);
  const missingImage = { type: "image" as const, id: "lost", name: "lost.png", mimeType: "image/png", cacheKey: "a".repeat(64) };
  assert.equal(migrated.images([missingImage])[0].missing, true);
  let runtime = new Runtime();
  t.after(async () => { await runtime.shutdown(); model.close(); model.closeAllConnections(); });
  runtime.store.state.workspaces.push({ id: "project", name: "Test", path: cwd, trusted: true }); runtime.changed();
  {
    const dir = "watch-fixture", names = ["first", "second", "third"];
    await mkdir(join(sessionRoot, dir), { recursive: true });
    const paths = names.map(name => join(dir, name + ".jsonl"));
    for (const [i, path] of paths.entries()) {
      await writeFile(join(sessionRoot, path), JSON.stringify({ type: "session", version: 3, id: names[i], cwd, timestamp: new Date().toISOString() }) + "\n");
    }
    const found = () => runtime.store.state.sessions.filter(r => names.includes(r.id)).map(r => r.id).sort();
    await runtime.discover([paths[0]]);
    assert.deepEqual(found(), ["first"], "a file notification must not import its unchanged siblings");
    await Promise.all(paths.slice(1).map(path => runtime.discover([path])));
    assert.deepEqual(found(), names, "overlapping notifications retain both paths");
    await runtime.shutdown();
    runtime = new Runtime();
    const fs = (await import("node:fs/promises")).default;
    const { syncBuiltinESMExports } = await import("node:module");
    const opened = t.mock.method(fs, "open");
    syncBuiltinESMExports();
    try {
      await fs.appendFile(join(sessionRoot, paths[1]), JSON.stringify({ type: "session_info", name: "offline rename" }) + "\n");
      await runtime.discover();
      assert.deepEqual(opened.mock.calls.map(call => call.arguments[0]).filter(path => String(path).includes(dir)), [join(sessionRoot, paths[1])]);
      assert.equal(runtime.store.record("second").title, "offline rename");
    } finally { opened.mock.restore(); syncBuiltinESMExports(); }
    for (const path of paths) await unlink(join(sessionRoot, path));
    await runtime.discover([paths[1]]);
    assert.deepEqual(found(), ["first", "third"], "deletion is scoped to the reported path");
    await runtime.discover([null]);
    assert.deepEqual(found(), [], "a missing filename reconciles all sessions");
  }
  await t.test("discovery during SDK startup keeps the original session record", async t => {
    const { SessionManager, ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const created = t.mock.method(SessionManager, "create");
    const loadModels = ModelRuntime.create.bind(ModelRuntime);
    const record = runtime.create("project", "minimal");
    t.mock.method(ModelRuntime, "create", async (...args: Parameters<typeof loadModels>) => {
      const manager = created.mock.calls[0].result!;
      manager.appendMessage({ role: "user", content: "startup fixture", timestamp: Date.now() });
      assert.equal(runtime.live.has(record.id), false);
      await runtime.discover([relative(sessionRoot, manager.getSessionFile()!)]);
      return loadModels(...args);
    });
    const { session } = await runtime.get(record.id);
    const path = session.sessionManager.getSessionFile();
    assert.ok(path);
    const saved = new Store().state.sessions.filter(r => r.sessionPath === path);
    assert.deepEqual(saved.map(r => r.id), [record.id]);
    await runtime.remove(record.id, false);
  });
  const {ModelRuntime}=await import("@earendil-works/pi-coding-agent"),oauthAuth=join(temp,"oauth-refresh-auth.json");
  await writeFile(oauthAuth,JSON.stringify({openai:{type:"oauth",access:"oauth-fixture",refresh:"oauth-fixture",expires:Date.now()+3600000}}));
  let catalogVersion=1,catalogHits=0;const catalogServer=createServer((req,res)=>{if(!req.url?.startsWith("/api/models/providers/openai?")){res.writeHead(404).end();return;}catalogHits++;res.writeHead(200,{"Content-Type":"application/json","Last-Modified":"Thu, 01 Jan 2099 00:00:00 GMT"});res.end(JSON.stringify([{...oauthModels.getModels("openai")[0],id:`oauth-refresh-fixture-${catalogVersion}`} ]));});
  catalogServer.listen(0,"127.0.0.1");await once(catalogServer,"listening");
  const oauthModels=await ModelRuntime.create({authPath:oauthAuth,modelsPath:null,catalogBaseUrl:`http://127.0.0.1:${(catalogServer.address() as {port:number}).port}`,allowModelNetwork:false});
  const modelRuntimeMock=t.mock.method(runtime,"modelRuntime",async()=>oauthModels);
  try {
    const authChecks=t.mock.method(oauthModels,"checkAuth");
    const initialCatalog=await runtime.models();
    assert.ok(!initialCatalog.models.some(m=>m.id.startsWith("oauth-refresh-fixture")));assert.equal(catalogHits,0,"background loads remain cache-only");
    assert.equal(initialCatalog.providers.find(p=>p.id==="openai")?.authType,"oauth");
    assert.equal(authChecks.mock.callCount(),0,"catalog reads the SDK auth snapshot without repeating provider checks");
    assert.ok((await runtime.models(undefined,true)).allModels.some(m=>m.id==="oauth-refresh-fixture-1"));assert.ok(!(await runtime.models()).models.some(m=>m.id==="oauth-refresh-fixture-1"),"new OAuth catalog models require explicit import");
    const refresh=t.mock.method(oauthModels,"refresh");
    assert.ok((await runtime.selectModels("openai",["oauth-refresh-fixture-1"])).models.some(m=>m.id==="oauth-refresh-fixture-1"));
    assert.equal(refresh.mock.callCount(),1,"selection validates and returns the same refreshed catalog");
    refresh.mock.restore();
    assert.ok(responsesLoaded, "the Responses adapter is loaded before the composer receives its enabled models");
    assert.equal(quotaRequests, 0, "loading the adapter must not send a prompt");
    runtime.store.state.preferences.proxy={providers:{openai:null}};
    catalogVersion=2;assert.ok((await runtime.models(undefined,true)).allModels.some(m=>m.id==="oauth-refresh-fixture-2"));assert.equal(catalogHits,2,"manual refresh bypasses catalog freshness for OAuth providers");
  } finally { runtime.store.state.preferences.proxy=undefined;modelRuntimeMock.mock.restore();catalogServer.close();catalogServer.closeAllConnections(); }
  await t.test("first successful reply after a failed send generates one title unless already renamed", async t => {
    for (const renamed of [false, true]) {
      const record = runtime.create("project", "minimal");
      await runtime.prompt(record.id, "failed title attempt");
      assert.equal(record.outcome, "failed");
      await runtime.reload(record.id);
      const {session} = await runtime.get(record.id);
      if (renamed) {
        record.title = "手动命名";
        session.setSessionName(record.title);
      }
      const generate = t.mock.method(session.modelRuntime, "completeSimple", async () =>
        ({stopReason:"stop",content:[{type:"text",text:"检查项目"}]}));
      await runtime.prompt(record.id, "请帮我检查项目");
      assert.equal(record.title, renamed ? "手动命名" : "检查项目");
      assert.equal(session.sessionName, record.title);
      await runtime.prompt(record.id, "继续");
      assert.equal(generate.mock.callCount(), renamed ? 0 : 1);
      await runtime.remove(record.id, false);
    }
  });
  await t.test("manual rename wins over a late title and later turns do not request another", async t => {
    const record = runtime.create("project", "minimal"), live = await runtime.get(record.id);
    const pending = Promise.withResolvers<void>();
    const generate = t.mock.method(live.session.modelRuntime, "completeSimple", async () => {
      await pending.promise;
      return {stopReason:"stop",content:[{type:"text",text:"迟到的标题"}]};
    });
    await runtime.prompt(record.id, "请帮我\n检查项目");
    assert.equal(generate.mock.callCount(), 1);
    live.session.setSessionName("手动命名");
    record.title = "手动命名";
    pending.resolve();
    await runtime.prompt(record.id, "继续检查");
    assert.equal(generate.mock.callCount(), 1);
    assert.equal(record.title, "手动命名");
    assert.equal(live.session.sessionName, record.title);
    await runtime.remove(record.id, false);
  });
  const minimal = runtime.create("project", "minimal");
  const executionSnapshots: { id: string; type: string; snapshot: any }[] = []; const executionChecks: Promise<void>[] = [];
  runtime.listeners.add(event => { const data=event.data as any; if(event.type === "event" && ["tool_execution_start","tool_execution_end"].includes(data.type)) executionChecks.push(runtime.snapshot(event.sessionId!).then(snapshot=>{executionSnapshots.push({id:event.sessionId!,type:data.type,snapshot});})); });
  const progress: any[] = []; runtime.listeners.add(event => { if (event.type === "snapshot" && event.sessionId === minimal.id) progress.push(structuredClone(event.data)); });
  async function whileModelIsWaiting(id: string, text: string, check: () => Promise<void>) {
    const started = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
    waitForReply = async user => { if (user === text) { started.resolve(); await reply.promise; } };
    const run = runtime.prompt(id, text);
    try {
      await Promise.race([started.promise, run.then(() => assert.fail("expected a pending model request"))]);
      await check();
    } finally {
      waitForReply = undefined;
      reply.resolve();
      await run;
    }
  }
  await whileModelIsWaiting(minimal.id, "hello", async () => {
    const path = runtime.live.get(minimal.id)?.session.sessionManager.getSessionFile();
    assert.ok(path);
    await access(path);
    assert.equal(minimal.sessionPath, path);
    const running = JSON.parse(await readFile(runtime.store.path, "utf8"));
    assert.equal(running.sessions.find((r:{id:string})=>r.id===minimal.id).sessionPath,path,"a crash before discovery must not orphan the first turn");
    await runtime.discover([relative(sessionRoot, path)]);
    const saved: typeof runtime.store.state = JSON.parse(await readFile(runtime.store.path, "utf8"));
    assert.deepEqual(saved.sessions.filter(record => record.sessionPath === path).map(record => record.id), [minimal.id]);
  });
  assert.ok(progress.some(snapshot => snapshot.record.status === "running" && snapshot.stats.modelRequests === 1));
  assert.equal(progress.filter(s=>s.record.status==="idle").length,1);
  assert.equal(runtime.live.get(minimal.id)!.progressTimer,undefined,"final snapshot cancels the delayed progress snapshot");
  assert.ok(progress.some(snapshot => snapshot.execution?.streaming?.thinkingIndex === 0 && snapshot.messages.some((m:any)=>m.timestamp===snapshot.execution.streaming.timestamp&&m.content.some((p:any)=>p.type==="thinking"))), "live snapshots retain the active reasoning message and block");
  assert.deepEqual((await runtime.get(minimal.id)).session.getActiveToolNames(), ["read", "bash", "edit", "write"]);
  await assert.rejects(access(marker));
  await assert.rejects(access(mcpMarker));
  const snapshot = await runtime.snapshot(minimal.id);
  const savedStats=JSON.parse(await readFile(runtime.store.path,"utf8")).sessions.find((record:any)=>record.id===minimal.id).lastStats;
  assert.deepEqual(savedStats.tokens,snapshot.stats.tokens,"task completion persists final statistics before returning");
  const snapshotSaves=t.mock.method(runtime.store,"save"),statsReads=t.mock.method(runtime.live.get(minimal.id)!.session,"getSessionStats");
  try{
    for(let i=0;i<20;i++)assert.equal((await runtime.snapshot(minimal.id)).messages[0],snapshot.messages[0]);
    assert.equal(snapshotSaves.mock.callCount(),0,"reading warmed-up snapshots never saves metadata");
    assert.equal(statsReads.mock.callCount(),0,"unchanged history reuses SDK totals");
  }finally{snapshotSaves.mock.restore();statsReads.mock.restore();}
  await t.test("snapshots reuse appended history and invalidate it on branch changes",async()=>{
    const record=runtime.create("project","minimal"),{session}=await runtime.get(record.id);
    const manager=session.sessionManager;
    const append=(text:string)=>manager.appendMessage({role:"user",content:text,timestamp:Date.now()});
    const root=append("root"),first=await runtime.snapshot(record.id);
    append("branch one");
    const branches=t.mock.method(manager,"getBranch");
    const second=await runtime.snapshot(record.id);
    assert.equal(branches.mock.callCount(),0,"new rows do not need a full branch walk");
    branches.mock.restore();
    assert.equal(second.messages[0],first.messages[0]);
    assert.equal(first.messages.length,1);
    assert.equal(second.stats.userMessages,2);
    manager.branch(root);append("branch two");
    const third=await runtime.snapshot(record.id);
    assert.deepEqual(third.messages.map(m=>m.content),["root","branch two"]);
    assert.equal(third.stats.userMessages,3,"usage covers both branches");
    manager.branch(root);
    assert.deepEqual((await runtime.snapshot(record.id)).messages,first.messages);
    await runtime.remove(record.id,false);
  });
  await t.test("appended messages match full Pi statistics, including parent totals and late timings",async()=>{
    const parent=runtime.create("project","minimal"), child=runtime.create("project","minimal",{parentId:parent.id,depth:1});
    const {session}=await runtime.get(child.id), manager=session.sessionManager;
    const original=await runtime.snapshot(child.id), fullStats=session.getSessionStats.bind(session);
    const reads=t.mock.method(session,"getSessionStats");
    const check=async()=>{
      session.refreshContext();
      const snap=await runtime.snapshot(child.id), expected=fullStats();
      for(const key of ["userMessages","assistantMessages","toolCalls","tokens"] as const)assert.deepEqual(snap.stats[key],expected[key]);
      const {breakdown,...context}=snap.stats.contextUsage!;
      assert.deepEqual(context,expected.contextUsage);
      if(context.tokens!==null)assert.equal(breakdown!.system+breakdown!.tools+breakdown!.messages,context.tokens);
      return snap;
    };
    const sample=runtime.live.get(minimal.id)!.session.messages.at(-1);
    assert.ok(sample?.role==="assistant");
    const timestamp=Date.now(), usage={...sample.usage,input:31,output:5,cacheRead:2,cacheWrite:3,totalTokens:47};
    const reply={...sample,timestamp,usage,content:[{type:"toolCall" as const,id:"a",name:"read",arguments:{path:"x"}}]};
    manager.appendMessage({role:"user",content:"hello",timestamp});
    const user=await check();
    manager.appendMessage(reply);
    for(const toolCallId of ["a","b"])manager.appendMessage({role:"toolResult",timestamp,toolCallId,toolName:"read",isError:false,content:[{type:"text",text:"done"}],usage});
    const aggregate=(await runtime.snapshot(parent.id)).aggregate;
    const response=await check();
    assert.equal(response.messages.length,4);
    assert.deepEqual(aggregate.tokens,response.stats.tokens);
    assert.equal(aggregate.toolCalls,1);
    assert.equal(user.stats.tokens.total,0,"later appends preserve earlier snapshots");
    assert.equal(original.stats.userMessages,0);
    runtime.trace(child.id,"tool_end","read",{toolCallId:"a"},123);
    assert.equal((await check()).stats.performance?.toolMs,123);
    manager.appendMessage({...reply,timestamp:timestamp+1,stopReason:"aborted"});
    await check();
    assert.equal(reads.mock.callCount(),0,"straight appends do not reproject the entire session");
    manager.appendUsage("cache_warm","mock","mock",usage);
    await check();
    assert.equal(reads.mock.callCount(),1,"special entries use the SDK");
    manager.appendCompaction("summary",null,100);
    assert.equal((await check()).stats.contextUsage?.tokens,null);
    manager.appendMessage({role:"user",content:"after compaction",timestamp:timestamp+2});
    assert.equal((await check()).stats.contextUsage?.tokens,null);
    manager.appendMessage({...reply,timestamp:timestamp+3});
    const compacted=await check();
    assert.equal(compacted.stats.contextUsage?.tokens,47);
    assert.equal(compacted.messages.length,8,"projected rows do not duplicate compacted history");
    const pending={...reply,timestamp:timestamp+4};
    session.state.messages=[...session.messages,pending,pending];
    for(let i=0;i<2;i++)assert.equal((await runtime.snapshot(child.id)).messages.length,9,"unpersisted rows are deduplicated only within the current snapshot");
    assert.equal((await check()).messages.length,8);
    reads.mock.restore();
    await runtime.remove(parent.id,true);
  });
  await t.test("idle SDK eviction protects active work and waits for cleanup before reopening",async t=>{
    const listeners=[...runtime.listeners],watched=Object.assign(()=>{},{sessions:new Set(runtime.live.keys())});
    runtime.listeners.clear();runtime.listeners.add(watched);
    const record=runtime.create("project","minimal");
    t.after(async()=>{runtime.listeners.delete(watched);for(const l of listeners)runtime.listeners.add(l);await runtime.remove(record.id,false);});
    await runtime.prompt(record.id,"idle history");
    record.draft="unsent";runtime.changed(record);
    const before=await runtime.snapshot(record.id),live=runtime.live.get(record.id)!;
    const now=Date.now()+16*60_000;
    await runtime.evictIdle(Date.now()+14*60_000);
    assert.equal(runtime.live.get(record.id),live);
    record.status="running";await runtime.evictIdle(now);record.status="idle";
    record.pending=[{id:"wait",text:"later",files:[],images:[],behavior:"followUp",paused:true}];
    await runtime.evictIdle(now);record.pending=[];
    runtime.delegations.set(record.id,new Set());await runtime.evictIdle(now);runtime.delegations.delete(record.id);
    const answer=runtime.ask({sessionId:record.id,type:"confirm",title:"hold"});
    await runtime.evictIdle(now);[...runtime.requests.values()].find(r=>r.request.sessionId===record.id)!.resolve(true);await answer;
    assert.equal(runtime.live.get(record.id),live);
    const gate=Promise.withResolvers<void>(),dispose=t.mock.method(live.session,"dispose");
    t.mock.method(live.session.extensionRunner,"emit",async()=>{await gate.promise;});
    const evict=runtime.evictIdle(now);
    assert.ok(live.evicting);
    const reopened=runtime.get(record.id);
    gate.resolve();await evict;
    assert.notEqual(await reopened,live);
    assert.equal(dispose.mock.callCount(),1);
    const after=await runtime.snapshot(record.id);
    assert.deepEqual(after.messages,before.messages);assert.deepEqual(after.stats.tokens,before.stats.tokens);
    assert.notEqual(after.transcript?.version,before.transcript?.version);
    assert.equal(record.draft,"unsent");
    assert.ok(runtime.live.has(minimal.id),"a watched conversation remains resident");
  });
  const sdkUnavailable=t.mock.method(runtime,"get",async()=>{throw Error("session startup must not block the catalog");});
  try{assert.ok((await runtime.models(minimal.id)).models.some(m=>m.id==="mock"));}
  finally{sdkUnavailable.mock.restore();}
  const expensiveSnapshot=t.mock.method(runtime,"snapshot",async()=>{throw Error("configuration saves must not build history snapshots");});
  try{const config=await runtime.change(minimal.id,{thinking:"off"});assert.deepEqual(Object.keys(config).sort(),["model","thinking","thinkingLevels"]);assert.equal(config.model,"mock/mock");assert.equal(config.thinking,"off");}
  finally{expensiveSnapshot.mock.restore();}
  assert.equal(snapshot.resources.skills.length, 0);
  assert.equal(snapshot.execution?.streaming, undefined); assert.deepEqual(snapshot.execution?.runningTools, []);
  assert.equal(snapshot.messages.at(-1)?.role, "assistant"); assert.equal(snapshot.stats.tokens.output, 2); assert.equal(snapshot.stats.userMessages, 1); assert.equal(snapshot.stats.assistantMessages, 1);
  assert.equal(snapshot.stats.modelRequests, 1);
  assert.ok(snapshot.metrics.firstTokenMs! > 0); assert.ok(snapshot.metrics.tokensPerSecond! > 0);
  assert.equal(snapshot.stats.performance?.timedResponses,1);
  assert.equal(snapshot.stats.performance?.lastFirstTokenMs,snapshot.stats.performance?.firstTokenMs);
  assert.ok(snapshot.stats.performance!.modelMs! > 0); assert.ok(snapshot.stats.performance!.firstTokenMs! > 0); assert.ok(snapshot.stats.performance!.tokensPerSecond! > 0);
  await assert.rejects(access(join(temp,"desk","traces")),"runtime events share the native session file");
  const context=snapshot.stats.contextUsage!;assert.ok(context.contextWindow>0);assert.ok(context.tokens!>0);
  assert.equal(Object.values(context.breakdown!).reduce((a,b)=>a+b,0),context.tokens);assert.ok(context.breakdown!.tools>0);
  const native = (await readFile(minimal.sessionPath!, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(native[0].type, "session"); assert.ok(native.some(e => e.type === "message" && e.message.role === "assistant"));
  await assert.rejects(delegate(runtime, minimal, { task: "no" }), /Minimal/);
  const sourcePath = minimal.sessionPath!; const original = await readFile(sourcePath, "utf8");
  const forked = await runtime.fork(minimal.id); await runtime.prompt(forked.id, "fork test");
  assert.equal((await runtime.get(minimal.id)).session.sessionManager.getSessionFile(), sourcePath);
  assert.equal(await readFile(sourcePath, "utf8"), original);
  // Switch a conversation with history in place: resources change, native history and model survive.
  const {pluginCatalog,readPlugin,embeddedPlugins}=await import("./resources.ts");
  const plugins=await pluginCatalog(cwd);assert.ok(plugins.some(p=>p.id===packagePath&&p.type==="资源包插件"));assert.ok(plugins.some(p=>p.id==="builtin:mcp"));assert.equal(plugins.find(p=>p.id==="builtin:codemode")?.enabled,false);assert.ok(!plugins.some(p=>p.path.startsWith(legacyExtensionDir)));
  assert.match((await readPlugin(cwd,togglePath)).text,/toggle_probe/);await assert.rejects(readPlugin(cwd,join(temp,"outside.ts")),/不存在/);
  await assert.rejects(access(toggleMarker));await assert.rejects(access(packageMarker));
  await runtime.changePlugin(cwd,{id:togglePath,enabled:false});await runtime.changePlugin(cwd,{id:packagePath,enabled:false});await runtime.changePlugin(cwd,{id:invalidPluginPath,enabled:false});
  const switched = await runtime.change(minimal.id, { mode: "standard" });
  assert.equal(switched.record.id, minimal.id); assert.equal(switched.record.sessionPath, sourcePath);
  assert.equal(switched.model, snapshot.model); assert.deepEqual(switched.messages, snapshot.messages);
  assert.ok(switched.tools.includes("subagent")); assert.ok(switched.resources.skills.some(skill=>skill.name==="fixture"));
  for (const [,name] of nativeSkills) assert.ok(switched.resources.skills.some(skill=>skill.name===name), `standard mode discovers ${name} through the native loader`);
  let standardLive = await runtime.get(minimal.id);
  assert.ok(!standardLive.session.getAllTools().some(t=>t.name==="toggle_probe"||t.name==="package_probe"));await assert.rejects(access(toggleMarker));await assert.rejects(access(packageMarker));
  assert.ok(switched.resources.skills.some(s=>s.name==="package-fixture"));
  const pluginSession=runtime.create("project","standard");await runtime.get(pluginSession.id);
  await runtime.changePlugin(cwd,{id:togglePath,enabled:true});for(const id of [minimal.id,pluginSession.id])assert.ok((await runtime.get(id)).session.getAllTools().some(t=>t.name==="toggle_probe"));
  await whileModelIsWaiting(pluginSession.id,"plugin toggle",async()=>{
    await runtime.changePlugin(cwd,{id:togglePath,enabled:false});
    assert.equal(pluginSession.status,"running");
    assert.ok((await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="toggle_probe"));
  });
  assert.ok(!(await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="toggle_probe"));
  const beforeReload=await runtime.get(pluginSession.id),beforeReloadPath=pluginSession.sessionPath;
  await mkdir(join(cwd,".pi","prompts"),{recursive:true});await writeFile(join(cwd,".pi","prompts","settings-reload.md"),"Settings reload fixture");
  await whileModelIsWaiting(pluginSession.id,"settings reload",async()=>{
    await runtime.reload(pluginSession.id);
    assert.equal(pluginSession.status,"running");
    assert.equal(runtime.live.get(pluginSession.id),beforeReload,"settings reload defers while the session runs");
  });
  const afterReload=await runtime.snapshot(pluginSession.id);assert.notEqual(await runtime.get(pluginSession.id),beforeReload);assert.ok(afterReload.resources.prompts.some(prompt=>prompt.name==="settings-reload"));assert.equal(pluginSession.sessionPath,beforeReloadPath);
  await unlink(join(cwd,".pi","prompts","settings-reload.md"));const idleReload=await runtime.reload(pluginSession.id);assert.ok(!idleReload.resources.prompts.some(prompt=>prompt.name==="settings-reload"));assert.deepEqual(idleReload.messages,afterReload.messages);assert.equal(idleReload.model,afterReload.model);
  const pluginChild=runtime.create("project","standard",{parentId:pluginSession.id,depth:1});assert.ok(!(await runtime.get(pluginChild.id)).session.getAllTools().some(t=>t.name==="toggle_probe"));
  assert.ok(plugins.some(p=>p.id==="builtin:subagent"&&p.enabled));assert.match((await readPlugin(cwd,"builtin:subagent")).text,/function delegate/);
  await whileModelIsWaiting(pluginSession.id,"subagent toggle",async()=>{
    await runtime.changePlugin(cwd,{id:"builtin:subagent",enabled:false});
    assert.ok((await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="subagent"),"running sessions retain tools until idle");
  });
  for(const id of [pluginSession.id,pluginChild.id])assert.ok(!(await runtime.get(id)).session.getAllTools().some(t=>t.name==="subagent"));
  const disabledChild=runtime.create("project","standard",{parentId:pluginSession.id,depth:1,readOnly:true});assert.ok(!(await runtime.get(disabledChild.id)).session.getActiveToolNames().includes("subagent"));
  assert.equal(new Store().state.preferences.pluginOverrides?.["builtin:subagent"],false);await assert.rejects(delegate(runtime,pluginSession,{task:"blocked",access:"read"}),/已禁用/);
  await runtime.changePlugin(cwd,{id:"builtin:subagent",enabled:true});for(const id of [pluginSession.id,disabledChild.id])assert.ok((await runtime.get(id)).session.getActiveToolNames().includes("subagent"));
  assert.ok(plugins.some(p=>p.id==="builtin:browser"&&p.name==="desk_browser"&&p.enabled));assert.match((await readPlugin(cwd,"builtin:browser")).text,/class BrowserHost/);
  for(const id of [pluginSession.id,pluginChild.id])assert.ok((await runtime.get(id)).session.getAllTools().some(t=>t.name==="desk_browser"));
  await whileModelIsWaiting(pluginSession.id,"browser toggle",async()=>{
    await runtime.changePlugin(cwd,{id:"builtin:browser",enabled:false});
    assert.ok((await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="desk_browser"),"running sessions retain browser tools until idle");
  });
  const browserDisabled=runtime.create("project","standard");for(const id of [pluginSession.id,pluginChild.id,browserDisabled.id])assert.ok(!(await runtime.get(id)).session.getAllTools().some(t=>t.name==="desk_browser"));
  assert.equal(new Store().state.preferences.pluginOverrides?.["builtin:browser"],false);
  await runtime.changePlugin(cwd,{id:"builtin:browser",enabled:true});for(const id of [pluginSession.id,pluginChild.id,browserDisabled.id])assert.ok((await runtime.get(id)).session.getAllTools().some(t=>t.name==="desk_browser"));
  for(const record of [disabledChild,runtime.create("project","minimal")])assert.ok(!(await runtime.get(record.id)).session.getAllTools().some(t=>t.name==="desk_browser"));
  await t.test("editable modes filter resources and respect global disables", async () => {
    const omittedMarker = join(temp,"mode-mcp-omitted");
    const projectMcp = join(cwd,".pi","mcp.json");
    await writeFile(projectMcp,JSON.stringify({mcpServers:{omitted:{command:process.execPath,args:["-e",
      "require('node:fs').writeFileSync("+JSON.stringify(omittedMarker)+",'started')"],exposure:"direct"}}}));
    const minimalResources = {skills:["fixture"],plugins:["builtin:question"],mcp:["probe"]};
    await runtime.saveMode("minimal",minimalResources);
    const editedMinimal = runtime.create("project","minimal");
    try {
      await runtime.prompt(editedMinimal.id,"editable minimal resources");
      const edited = await runtime.snapshot(editedMinimal.id);
      assert.deepEqual(edited.resources.skills.map(skill=>skill.name),["fixture"]);
      assert.ok(["read","bash","edit","write","request_user_input"].every(name=>edited.tools.includes(name)));
      assert.ok(edited.tools.some(name=>name.includes("probe")&&name.endsWith("echo")));
      assert.ok(!edited.tools.includes("desk_browser"));
      await assert.rejects(access(omittedMarker));
    } finally { await unlink(projectMcp); }

    const config = {name:"文档整理",skills:["fixture"],plugins:["builtin:subagent","builtin:question",togglePath],mcp:[]};
    const custom = await runtime.saveMode(undefined,config);
    const session = runtime.create("project",custom.id);
    assert.deepEqual((await runtime.snapshot(session.id)).resources.skills.map(skill=>skill.name),["fixture"]);
    const [child] = await delegate(runtime,session,{task:"inherit custom mode",access:"read"});
    assert.equal(runtime.store.record(child.id).mode,custom.id);
    await runtime.changePlugin(cwd,{id:togglePath,enabled:true});
    assert.ok((await runtime.get(session.id)).session.getAllTools().some(tool=>tool.name==="toggle_probe"));
    assert.ok(!(await runtime.get(editedMinimal.id)).session.getAllTools().some(tool=>tool.name==="toggle_probe"));
    await runtime.changePlugin(cwd,{id:togglePath,enabled:false});
    assert.ok(!(await runtime.get(session.id)).session.getAllTools().some(tool=>tool.name==="toggle_probe"));
    await runtime.changePlugin(cwd,{id:"builtin:question",enabled:false});
    for(const id of [session.id,editedMinimal.id,pluginSession.id]){
      assert.ok(!(await runtime.get(id)).session.getAllTools().some(tool=>tool.name==="request_user_input"));
    }
    assert.deepEqual(new Store().state.preferences.modes?.find(mode=>mode.id===custom.id)?.plugins,config.plugins);
    await runtime.changePlugin(cwd,{id:"builtin:question",enabled:true});
    assert.ok((await runtime.get(session.id)).session.getAllTools().some(tool=>tool.name==="request_user_input"));
    await runtime.changePlugin(cwd,{id:"builtin:mcp",enabled:false});
    assert.ok(!(await runtime.snapshot(editedMinimal.id)).tools.some(name=>name.includes("probe")));
    await runtime.changePlugin(cwd,{id:"builtin:mcp",enabled:true});
    const before = await runtime.get(session.id);
    const run = runtime.prompt(session.id,"slow settings reload");
    await new Promise<void>((resolve,reject)=>{
      const deadline=Date.now()+3000;
      const timer=setInterval(()=>{
        if(session.status==="running"){clearInterval(timer);resolve();}
        else if(Date.now()>deadline){clearInterval(timer);reject(Error("mode test prompt did not start"));}
      },10);
    });
    await runtime.saveMode(custom.id,{...config,skills:[],plugins:[]});
    assert.equal(await runtime.get(session.id),before);
    await run;
    assert.deepEqual((await runtime.snapshot(session.id)).resources.skills,[]);
    assert.ok(!(await runtime.get(session.id)).session.getAllTools().some(tool=>tool.name==="subagent"));
    await runtime.saveMode("minimal",{skills:[],plugins:[],mcp:[]});
    assert.deepEqual((await runtime.snapshot(editedMinimal.id)).tools,["read","bash","edit","write"]);
    await assert.rejects(runtime.saveMode(undefined,{...config,name:"默认模式"}),/已存在/);
    await assert.rejects(runtime.saveMode(custom.id,{...config,plugins:[null]}),/资源选择无效/);
  });
  const roleParent=runtime.create("project","standard");
  const settingsRole={id:"审阅",name:"审阅",prompt:"Selected child preamble fixture"};
  const defaultOverride={id:"default",name:"默认角色",prompt:"Edited default child preamble fixture"};
  runtime.saveRole(settingsRole.id,settingsRole);
  runtime.saveRole("default",defaultOverride);
  const listRoles=()=>delegate(runtime,roleParent,{action:"list_roles"});
  const seededRoles = ["默认角色"];
  assert.deepEqual(await listRoles(),[...seededRoles,settingsRole.name]);
  await runtime.prompt(roleParent.id,"list settings roles fixture");
  const listResult=(await runtime.get(roleParent.id)).session.messages.find(message=>message.role==="toolResult"&&message.toolName==="subagent");
  assert.deepEqual(listResult?.details,await listRoles());
  await runtime.prompt(roleParent.id,"delegate settings roles fixture");
  const roleChildren=runtime.store.state.sessions.filter(record=>record.parentId===roleParent.id);
  const selectedChild=roleChildren.find(record=>record.roleId===settingsRole.id)!;
  const defaultChild=roleChildren.find(record=>record.roleId==="default")!;
  const selectedSnapshot=await runtime.snapshot(selectedChild.id);
  assert.deepEqual(selectedSnapshot.tools,["read"]);assert.equal(selectedSnapshot.record.roleId,settingsRole.id);
  assert.ok(selectedSnapshot.systemPrompt.startsWith(settingsRole.prompt));
  assert.ok(seenContexts.some(context=>context.includes(settingsRole.prompt)&&context.includes("selected role on minimal child")));
  assert.ok(seenContexts.some(context=>context.includes(defaultOverride.prompt)&&context.includes("explicit default on standard child")));
  assert.equal((await runtime.snapshot(defaultChild.id)).record.roleId,"default");
  await runtime.selectRole(roleParent.id, settingsRole.name);
  const [inherited] = await delegate(runtime, roleParent, { task: "inherit parent settings", access: "read" });
  assert.equal(runtime.store.record(inherited.id).mode, roleParent.mode);
  assert.equal(runtime.store.record(inherited.id).roleId, settingsRole.name);
  assert.ok((await runtime.snapshot(inherited.id)).systemPrompt.startsWith(settingsRole.prompt));
  const renamedRole = { ...settingsRole, id: "资料审阅", name: "资料审阅" };
  runtime.saveRole(settingsRole.id, renamedRole);
  assert.equal(roleParent.roleId, renamedRole.name);
  assert.equal(runtime.store.record(inherited.id).roleId, renamedRole.name);
  runtime.saveRole(renamedRole.id);
  assert.equal(roleParent.roleId, undefined);
  assert.equal(runtime.store.record(inherited.id).roleId, "default");
  assert.deepEqual(await listRoles(),seededRoles);
  assert.ok((await runtime.snapshot(selectedChild.id)).systemPrompt.startsWith(defaultOverride.prompt));
  const childLive=await runtime.get(defaultChild.id);
  const failedCompaction={type:"compaction_end" as const,reason:"overflow" as const,result:undefined,aborted:false,willRetry:false,errorMessage:"fixture summary stream failed"};
  childLive.session["_emit"](failedCompaction);
  childLive.session["_emit"]({type:"agent_settled",aborted:false} as any);
  assert.equal(defaultChild.status,"error");assert.equal(defaultChild.error,failedCompaction.errorMessage);
  const childCount=runtime.store.state.sessions.length;
  const invalidTask = { task: "invalid arguments", unknownOption: true };
  await assert.rejects(delegate(runtime,roleParent,invalidTask), /不支持的参数/);
  await assert.rejects(delegate(runtime,roleParent,{tasks:[invalidTask]}), /不支持的参数/);
  const retiredAgentTask = { task: "removed preset", agent: "reviewer" };
  await assert.rejects(delegate(runtime,roleParent,retiredAgentTask), /不支持的参数/);
  await assert.rejects(delegate(runtime,roleParent,{tasks:[retiredAgentTask]}), /不支持的参数/);
  await assert.rejects(delegate(runtime,roleParent,{mode:"parallel",tasks:[
    {task:"valid first",roleId:"default"},{task:"stale role",roleId:settingsRole.id}
  ]}),/角色不存在/);
  assert.equal(runtime.store.state.sessions.length,childCount);
  runtime.saveRole("default");
  assert.ok(!(await runtime.snapshot(defaultChild.id)).systemPrompt.includes(defaultOverride.prompt));
  {
    const chain = await delegate(runtime,roleParent,{mode:"chain",tasks:[
      {task:"failed chain step",access:"read"},{task:"must not see failed output",access:"read"}
    ]});
    assert.deepEqual(chain.map(item=>item.status),["error","skipped"]);
    const failed=runtime.store.record(chain[0].id);
    const retry=retrySubagent(runtime,failed);
    await assert.rejects(retrySubagent(runtime,failed),/无法重试/);
    const retried=runtime.store.record((await retry).id!);
    assert.equal(retried.readOnly,true);
    assert.equal(retried.parentId,roleParent.id);
    assert.equal(seenUsers.filter(s=>s==="failed chain step").length,2);
    assert.equal(failed.retryId,retried.id);
    assert.ok(!seenUsers.includes("must not see failed output"));
    const parallel = await delegate(runtime,roleParent,{mode:"parallel",tasks:[
      {task:"missing model",model:"missing/model",access:"read"},{task:"slow successful sibling",access:"read"}
    ]});
    assert.deepEqual(parallel.map(item=>item.status),["error","idle"]);
    assert.ok(parallel.every(item=>runtime.store.record(item.id).status===item.status));
    runtime.saveRole(settingsRole.id,settingsRole);
    const inFlight = delegate(runtime,roleParent,{mode:"chain",tasks:[
      {task:"slow before role deletion",roleId:"default",access:"read"},
      {task:"never run with fallback",roleId:settingsRole.id,access:"read"}
    ]});
    for(let i=0;i<300&&!seenUsers.includes("slow before role deletion");i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(seenUsers.includes("slow before role deletion"));
    runtime.saveRole(settingsRole.id);
    const late=await inFlight;assert.deepEqual(late.map(item=>item.status),["idle","error"]);
    assert.ok(!seenUsers.includes("never run with fallback"));
  }
  const removedParentPath = roleParent.sessionPath!;
  await unlink(removedParentPath);
  await runtime.discover([relative(sessionRoot, removedParentPath)]);
  assert.ok(!runtime.store.state.sessions.some(record => record.id === roleParent.id));
  assert.equal(selectedChild.parentId, roleParent.id);
  assert.ok(!runtime.searchSessions(selectedChild.title).includes(selectedChild.id));
  await runtime.changePlugin(cwd,{id:packagePath,enabled:true});assert.ok((await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="package_probe"));
  await runtime.changePlugin(cwd,{id:packagePath,enabled:false});assert.ok(!(await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="package_probe"));assert.ok((await runtime.snapshot(pluginSession.id)).resources.skills.some(s=>s.name==="package-fixture"));
  const todoPlugin=embeddedPlugins.find(p=>p.name==="pi-desk-todo")!;await runtime.changePlugin(cwd,{id:todoPlugin.id,enabled:false});assert.ok(!(await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="todo"));await runtime.changePlugin(cwd,{id:todoPlugin.id,enabled:true});
  await runtime.changePlugin(cwd,{id:"builtin:codemode",enabled:false});assert.ok(!(await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="codemode"));await runtime.changePlugin(cwd,{id:"builtin:codemode",enabled:true});assert.ok((await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="codemode"));
  await runtime.changePlugin(cwd,{id:"builtin:mcp",enabled:false});assert.ok(!(await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name.startsWith("mcp__")));await runtime.changePlugin(cwd,{id:"builtin:mcp",enabled:true});
  assert.equal(await readFile(pluginSettingsPath,"utf8"),pluginSettingsBytes);assert.equal(await readFile(sourcePath,"utf8"),original);assert.equal(new Store().state.preferences.pluginOverrides?.[togglePath],false);
  standardLive=await runtime.get(minimal.id);
  for(let i=0;i<50 && !standardLive.session.getAllTools().some(tool=>tool.name==="mcp__probe__echo");i++) await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(standardLive.session.getAllTools().some(tool=>tool.name==="mcp__probe__echo"));
  const skillPath=join(cwd,".agents","skills","pi-desk-project-native","SKILL.md"),skillName="pi-desk-project-native";
  const other=runtime.create("project","standard"),otherLive=await runtime.get(other.id);
  assert.ok(otherLive.loader.getSkills().skills.some(s=>s.name===skillName));
  const originalHistory=JSON.stringify(switched.messages),originalTools=standardLive.session.getActiveToolNames();
  const runningSkill=runtime.prompt(other.id,"slow skill settings change");
  for(let i=0;i<50&&!seenUsers.includes("slow skill settings change");i++)await new Promise(resolve=>setTimeout(resolve,10));
  await runtime.changeSkill(cwd,{operation:"toggle",path:skillPath,enabled:false});assert.equal(other.status,"running");
  for(const id of [minimal.id,other.id])assert.ok(!(await runtime.snapshot(id)).resources.skills.some(s=>s.name===skillName));
  assert.ok(!(await runtime.snapshot(minimal.id)).systemPrompt.includes(`<name>${skillName}</name>`));
  assert.equal(JSON.stringify((await runtime.snapshot(minimal.id)).messages),originalHistory);assert.deepEqual(standardLive.session.getActiveToolNames(),originalTools);
  assert.ok(new Store().state.preferences.disabledSkills?.includes(skillName));
  const future=runtime.create("project","standard");assert.ok(!(await runtime.snapshot(future.id)).resources.skills.some(s=>s.name===skillName));
  const anotherCwd=join(temp,"other-workspace");await mkdir(join(anotherCwd,".pi","skills",skillName),{recursive:true});await writeFile(join(anotherCwd,".pi","skills",skillName,"SKILL.md"),`---\nname: ${skillName}\ndescription: Same name from another workspace\n---\nTest.\n`);
  runtime.store.state.workspaces.push({id:"other",name:"Other",path:anotherCwd,trusted:true});runtime.changed();
  const childRecord=runtime.create("other","standard",{parentId:minimal.id,depth:1});assert.ok(!(await runtime.snapshot(childRecord.id)).resources.skills.some(s=>s.name===skillName));
  await runningSkill;assert.equal(other.status,"idle");assert.ok(!(await runtime.snapshot(other.id)).systemPrompt.includes(`<name>${skillName}</name>`));
  await runtime.changeSkill(cwd,{operation:"toggle",path:skillPath,enabled:true});
  for(const id of [minimal.id,other.id,future.id,childRecord.id])assert.ok((await runtime.snapshot(id)).resources.skills.some(s=>s.name===skillName));
  assert.equal(JSON.stringify((await runtime.snapshot(minimal.id)).messages),originalHistory);
  const deletePath=join(cwd,".pi","skills","pi-desk-delete-native","SKILL.md");await mkdir(join(deletePath,".."),{recursive:true});await writeFile(deletePath,"---\nname: pi-desk-delete-native\ndescription: Delete fixture\n---\nDelete fixture body\n");
  const deletable=runtime.create("project","standard");assert.ok((await runtime.snapshot(deletable.id)).resources.skills.some(s=>s.name==="pi-desk-delete-native"));
  await runtime.changeSkill(cwd,{operation:"delete",path:deletePath});await assert.rejects(access(deletePath));assert.ok(!(await runtime.snapshot(deletable.id)).resources.skills.some(s=>s.name==="pi-desk-delete-native"));
  const restored = await runtime.change(minimal.id, { mode: "minimal" });
  assert.equal(restored.record.sessionPath, sourcePath); assert.deepEqual(restored.messages, snapshot.messages);
  assert.deepEqual(restored.tools, ["read", "bash", "edit", "write"]);
  assert.equal(restored.resources.skills.length, 0); assert.equal(restored.resources.extensions.length, 0);
  assert.ok(!(await runtime.get(minimal.id)).session.getAllTools().some(tool=>tool.name==="mcp__probe__echo"));
  await runtime.prompt(minimal.id, "continue after mode switch");
  const continued = await runtime.snapshot(minimal.id);
  assert.equal(continued.stats.userMessages, 2); assert.equal(continued.stats.assistantMessages, 2);
  assert.equal(continued.stats.performance?.timedResponses,2);assert.ok(continued.stats.performance!.modelMs!>snapshot.stats.performance!.modelMs!);
  const timings=runtime.traces(minimal.id).filter(e=>e.type==="assistant").map(e=>e.data as {firstTokenMs:number;decodeMs:number;messageTimestamp:number});
  const outputs=new Map(continued.messages.filter(m=>m.role==="assistant").map(m=>[m.timestamp,m.usage!.output!]));
  assert.equal(continued.stats.performance!.firstTokenMs,timings.reduce((sum,t)=>sum+t.firstTokenMs,0)/timings.length);
  assert.equal(continued.stats.performance!.tokensPerSecond,timings.reduce((sum,t)=>sum+outputs.get(t.messageTimestamp)!,0)/(timings.reduce((sum,t)=>sum+t.decodeMs,0)/1000));
  const unified=(await readFile(sourcePath,"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  for(const message of continued.messages)assert.equal(message.completedAt,Date.parse(unified.find(entry=>entry.id===message.entryId).timestamp),"message completion uses its native persisted entry time");
  const events=unified.filter(e=>e.type==="custom"&&e.customType==="pi-desk-event");
  assert.ok(events.some(e=>e.data.type==="settled"));
  assert.ok(events.filter(e=>e.data.type==="assistant").every(e=>e.data.data.messageTimestamp&&!e.data.data.message));
  assert.ok(events.every(e=>!e.data.sessionId&&!e.data.id&&!e.data.at));
  assert.ok(!seenContexts.at(-1)!.includes("pi-desk-event"),"custom runtime metadata stays out of model context");
  assert.deepEqual((await runtime.reload(minimal.id)).stats.performance,continued.stats.performance,"session timing survives SDK reload");
  assert.deepEqual(continued.messages.slice(0,snapshot.messages.length), snapshot.messages);
  assert.deepEqual(seenTools.at(-1), ["read", "bash", "edit", "write"]);
  const reply=continued.messages.find(m=>m.role==="assistant")!;
  assert.ok(reply.entryId);
  const replyFork=await runtime.fork(minimal.id,reply.entryId);
  assert.equal((await runtime.snapshot(replyFork.id)).messages.at(-1)?.timestamp,reply.timestamp);
  assert.equal((await runtime.snapshot(replyFork.id)).messages.filter(m=>m.role==="user").length,1);
  assert.deepEqual((await runtime.snapshot(replyFork.id)).stats.performance,snapshot.stats.performance,"message fork retains its timing without later responses");
  assert.ok(runtime.traces(replyFork.id).every(e=>e.sessionId===replyFork.id));
  const userEntry=continued.messages.find(m=>m.role==="user")!;
  const userFork=await runtime.fork(minimal.id,userEntry.entryId);
  assert.equal((await runtime.snapshot(userFork.id)).stats.performance?.timedResponses,0,"user fork excludes future response timings");
  const editedUser=await runtime.mutateMessage(userFork.id,userEntry.entryId!,"edit","Edited user fixture");
  assert.match(JSON.stringify(editedUser.messages.find(m=>m.entryId===userEntry.entryId)?.content),/Edited user fixture/);
  await runtime.prompt(userFork.id,"continue after user edit");assert.match(seenContexts.at(-1)!,/Edited user fixture/);
  const userLive=await runtime.get(userFork.id);const userImage="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=";
  const imageEntry=userLive.session.sessionManager.appendMessage({role:"user",content:[{type:"text",text:"image message"},{type:"image",data:userImage,mimeType:"image/png"}],timestamp:Date.now()});userLive.session.refreshContext();
  const imageEdit=await runtime.mutateMessage(userFork.id,imageEntry,"edit","Edited user image fixture");const editedImage=imageEdit.messages.find(m=>m.entryId===imageEntry)!;assert.ok(Array.isArray(editedImage.content));assert.equal(editedImage.content.find(p=>p.type==="image")?.data,userImage);
  const resendRecord=runtime.create("project","minimal"),resendLive=await runtime.get(resendRecord.id),resendManager=resendLive.session.sessionManager;
  const resendImage=(await readFile(new URL("../frontend/src/web/pi-desk-logo.png",import.meta.url))).toString("base64");
  resendManager.resetLeaf();const rootUser=resendManager.appendMessage({role:"user",content:[{type:"text",text:"unsent original"},{type:"image",mimeType:"image/png",data:resendImage}],timestamp:Date.now()});resendLive.session.refreshContext();
  const resend=async(entryId:string,text:string)=>{
    await runtime.mutateMessage(resendRecord.id,entryId,"resend",text);
    for(let i=0;i<200;i++){const messages=resendLive.session.messages;if(resendRecord.status==="idle"&&messages.at(-1)?.role==="assistant"&&messages.some(m=>m.role==="user"&&JSON.stringify(m.content).includes(text)))break;await new Promise(resolve=>setTimeout(resolve,20));}
    assert.equal(resendRecord.status,"idle",resendRecord.error);return runtime.snapshot(resendRecord.id);
  };
  resendRecord.draft="unsent composer draft";resendRecord.draftImages=[{id:"draft",name:"draft.png",type:"image",mimeType:"image/png",cacheKey:"a".repeat(64)}];
  let resent=await resend(rootUser,"resent root fixture");
  assert.equal(resendRecord.draft,"unsent composer draft");assert.equal(resendRecord.draftImages?.[0].id,"draft","resend must not clear unrelated composer attachments");
  assert.equal(resent.messages.filter(m=>m.role==="user").length,1,"resending a root user with no reply must not duplicate it");
  assert.ok(!resent.messages.some(m=>m.entryId===rootUser));assert.ok(resendManager.getEntry(rootUser),"the original remains in native history");
  const firstResent=resent.messages.find(m=>m.role==="user")!,firstReply=resent.messages.find(m=>m.role==="assistant")!;
  assert.ok(Array.isArray(firstResent.content)&&firstResent.content.some(p=>p.type==="image"&&p.data),"resend preserves image attachments through SDK image normalization");
  await runtime.prompt(resendRecord.id,"second original fixture");resent=await runtime.snapshot(resendRecord.id);
  const lastUser=resent.messages.findLast(m=>m.role==="user")!,oldReply=resent.messages.at(-1)!;
  await assert.rejects(runtime.mutateMessage(resendRecord.id,firstResent.entryId!,"resend","older"),/最后一条用户消息/);
  await assert.rejects(runtime.mutateMessage(resendRecord.id,lastUser.entryId!,"resend"," "),/不能为空/);
  resendRecord.archived=true;await assert.rejects(runtime.mutateMessage(resendRecord.id,lastUser.entryId!,"resend","archived"),/恢复归档/);resendRecord.archived=false;
  await runtime.mutateMessage(resendRecord.id,firstResent.entryId!,"edit","earlier edit survives resend");
  await runtime.mutateMessage(resendRecord.id,firstReply.entryId!,"delete");
  resent=await resend(lastUser.entryId!,"second revised fixture");
  assert.equal(resent.messages.filter(m=>m.role==="user").length,2);assert.ok(!resent.messages.some(m=>m.entryId===oldReply.entryId||m.entryId===lastUser.entryId||m.entryId===firstReply.entryId));
  assert.ok(resendManager.getEntry(oldReply.entryId!));assert.match(seenContexts.at(-1)!,/earlier edit survives resend/);assert.ok(!seenContexts.at(-1)!.includes("second original fixture"));
  await runtime.mutateMessage(resendRecord.id,firstResent.entryId!,"exclude");
  resent=await resend(resent.messages.findLast(m=>m.role==="user")!.entryId!,"resend after manual exclusion");
  assert.equal(resent.messages.find(m=>m.entryId===firstResent.entryId)?.manuallyExcluded,true);
  assert.ok(!seenContexts.at(-1)!.includes("earlier edit survives resend"));
  assert.deepEqual((await runtime.reload(resendRecord.id)).messages,resent.messages,"the replacement branch survives reload");
  const excludedLast=resent.messages.findLast(m=>m.role==="user")!;await runtime.mutateMessage(resendRecord.id,excludedLast.entryId!,"exclude");
  await assert.rejects(runtime.mutateMessage(resendRecord.id,excludedLast.entryId!,"resend","excluded"),/已排除/);
  const excludedUser=await runtime.mutateMessage(userFork.id,userEntry.entryId!,"exclude");assert.equal(excludedUser.messages.find(m=>m.entryId===userEntry.entryId)?.contextExcluded,true);
  await assert.rejects(runtime.mutateMessage(userFork.id,userEntry.entryId!,"edit","restore implicitly"),/已排除/);await runtime.reload(userFork.id);assert.equal((await runtime.snapshot(userFork.id)).messages.find(m=>m.entryId===userEntry.entryId)?.contextExcluded,true);
  await runtime.prompt(userFork.id,"continue after user exclude");assert.ok(!seenContexts.at(-1)!.includes("Edited user fixture"));
  const deletedUser=await runtime.mutateMessage(userFork.id,userEntry.entryId!,"delete");assert.ok(!deletedUser.messages.some(m=>m.entryId===userEntry.entryId));assert.equal((await runtime.get(userFork.id)).session.sessionManager.getEntry(userEntry.entryId!)?.type,"message");
  await assert.rejects(runtime.mutateMessage(minimal.id,"missing","exclude"),/当前分支/);
  await runtime.mutateMessage(minimal.id,reply.entryId!,"edit","Edited reply fixture");
  await runtime.prompt(minimal.id,"continue after edit"); assert.match(seenContexts.at(-1)!,/Edited reply fixture/);
  const excludedReply=await runtime.mutateMessage(minimal.id,reply.entryId!,"exclude");
  const excluded=excludedReply.messages.find(m=>m.entryId===reply.entryId)!;
  assert.equal(excluded.contextExcluded,true); assert.equal(excluded.manuallyExcluded,true); assert.match(JSON.stringify(excluded.content),/Edited reply fixture/);
  await assert.rejects(runtime.mutateMessage(minimal.id,reply.entryId!,"edit","cannot restore implicitly"),/已排除/);
  await runtime.reload(minimal.id);
  assert.equal((await runtime.snapshot(minimal.id)).messages.find(m=>m.entryId===reply.entryId)?.contextExcluded,true);
  await runtime.prompt(minimal.id,"continue after exclude"); assert.ok(!seenContexts.at(-1)!.includes("Edited reply fixture"));
  const excludedFork=await runtime.fork(minimal.id,reply.entryId);
  const forkReply=(await runtime.snapshot(excludedFork.id)).messages.at(-1)!;
  assert.equal(forkReply.entryId,reply.entryId);assert.equal(forkReply.manuallyExcluded,true);
  assert.match(JSON.stringify(forkReply.content),/Edited reply fixture/);
  await runtime.prompt(excludedFork.id,"continue in excluded fork");
  assert.ok(!JSON.parse(seenContexts.at(-1)!).some((m:{role:string})=>m.role==="assistant"),"fork must not send the original or edited reply");
  const removedReply=await runtime.mutateMessage(minimal.id,reply.entryId!,"delete");
  assert.ok(!removedReply.messages.some(m=>m.entryId===reply.entryId));
  const retained=(await runtime.get(minimal.id)).session.sessionManager.getEntry(reply.entryId!);
  assert.equal(retained?.type,"message");
  assert.match(await readFile(sourcePath,"utf8"),/pi-desk-message-delete/);
  const queued = runtime.create("project", "minimal"); const slowRun = runtime.prompt(queued.id, "slow queue test");
  await new Promise(resolve=>setTimeout(resolve,120));
  await assert.rejects(runtime.change(queued.id,{mode:"standard"}), /请先停止/);
  assert.equal(queued.mode,"minimal");
  await assert.rejects(runtime.mutateMessage(queued.id,reply.entryId!,"delete"),/请先停止/);
  await assert.rejects(runtime.mutateMessage(queued.id,reply.entryId!,"resend","running"),/请先停止/);
  await runtime.prompt(queued.id, "queued image task", [{type:"image",mimeType:"image/png",data:Buffer.from("queued image").toString("base64")}]);
  const pausedQueue = await runtime.pauseQueue(queued.id); await slowRun;
  assert.equal(pausedQueue.length, 1); assert.equal(pausedQueue[0].paused, true); assert.ok(pausedQueue[0].images[0].data);
  runtime.updateQueue(queued.id, pausedQueue.map(p=>({...p,text:"edited pending task"})));
  assert.equal(queued.pending?.[0].text, "edited pending task"); assert.throws(()=>runtime.updateQueue(queued.id, null as any), /无效/);
  assert.equal((await runtime.get(queued.id)).session.pendingMessageCount, 0);
  await writeFile(join(cwd,".pi","prompts","queued-template.md"),"Use this instruction");
  const queuedCommand="/queued-template immediate queued message", expandedCommand="Use this instruction\n\nimmediate queued message";
  const inlineQueue = runtime.create("project", "minimal"), inlineRun = runtime.prompt(inlineQueue.id, "slow inline queue");
  for (let i=0;i<100&&!seenUsers.includes("slow inline queue");i++) await new Promise(resolve=>setTimeout(resolve,10));
  await runtime.prompt(inlineQueue.id, "edit queued image", [{type:"image",mimeType:"image/png",data:Buffer.from("inline image").toString("base64")}]);
  await runtime.prompt(inlineQueue.id, "automatic queue A"); await runtime.prompt(inlineQueue.id, "automatic queue B");
  await runtime.prompt(inlineQueue.id, queuedCommand);
  await runtime.prompt(inlineQueue.id, "deleted queue fixture");
  const deletedId = inlineQueue.pending!.at(-1)!.id;
  runtime.deleteQueued(inlineQueue.id, deletedId);
  assert.throws(()=>runtime.deleteQueued(inlineQueue.id, deletedId), /已开始处理/);
  assert.equal(inlineQueue.status, "running", "deleting a queued message must not stop the run");
  assert.deepEqual(inlineQueue.pending!.map(p=>p.text), ["edit queued image", "automatic queue A", "automatic queue B", queuedCommand]);
  assert.equal((await runtime.get(inlineQueue.id)).session.pendingMessageCount, 0, "follow-ups stay editable outside the SDK queue");
  const composer = runtime.editQueued(inlineQueue.id, inlineQueue.pending![0].id, "existing draft", []);
  assert.equal(composer.text, "edit queued image\n\nexisting draft"); assert.ok(composer.images[0].data);
  assert.equal(inlineQueue.status, "running", "editing a queued message must not stop the run");
  assert.equal(inlineQueue.pending!.length, 3);
  const [queueA, queueB] = inlineQueue.pending!;
  runtime.moveQueued(inlineQueue.id, queueA.id, queueB.id);
  assert.deepEqual(inlineQueue.pending!.slice(0,2), [queueB, queueA]);
  runtime.moveQueued(inlineQueue.id, queueA.id, queueB.id);
  assert.deepEqual(inlineQueue.pending!.slice(0,2), [queueA, queueB]);
  runtime.moveQueued(inlineQueue.id, queueB.id, queueA.id);
  runtime.moveQueued(inlineQueue.id, queueB.id, queueB.id);
  assert.throws(()=>runtime.moveQueued(inlineQueue.id, "missing", queueB.id), /已开始处理/);
  assert.throws(()=>runtime.moveQueued(inlineQueue.id, queueB.id, "missing"), /已开始处理/);
  assert.equal(inlineQueue.status, "running");
  const immediateId = inlineQueue.pending!.at(-1)!.id;
  await runtime.sendQueued(inlineQueue.id, immediateId);
  await assert.rejects(runtime.sendQueued(inlineQueue.id, immediateId), /已开始处理/);
  assert.deepEqual(inlineQueue.pending!.map(p=>p.text), ["automatic queue B", "automatic queue A"]);
  await inlineRun;
  for (let i=0;i<200&&(inlineQueue.status!=="idle"||inlineQueue.pending!.length||!seenUsers.includes("automatic queue A"));i++) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(inlineQueue.status, "idle"); assert.equal(inlineQueue.pending!.length, 0);
  assert.deepEqual(seenUsers.filter(text=>["slow inline queue",expandedCommand,"automatic queue A","automatic queue B"].includes(text)), ["slow inline queue",expandedCommand,"automatic queue B","automatic queue A"]);
  assert.ok(!seenUsers.includes("edit queued image")); assert.equal(inlineQueue.draft, composer.text); assert.equal(inlineQueue.draftImages!.length, 1);
  assert.ok(!seenUsers.includes("deleted queue fixture"));
  const stoppedQueue = runtime.create("project", "minimal"), stoppedRun = runtime.prompt(stoppedQueue.id, "slow stopped queue");
  for (let i=0;i<100&&!seenUsers.includes("slow stopped queue");i++) await new Promise(resolve=>setTimeout(resolve,10));
  await runtime.prompt(stoppedQueue.id, "must remain paused"); await runtime.stop(stoppedQueue.id); await stoppedRun;
  assert.equal(stoppedQueue.pending![0].paused, true); assert.ok(!seenUsers.includes("must remain paused"));
  runtime.deleteQueued(stoppedQueue.id, stoppedQueue.pending![0].id); assert.equal(stoppedQueue.pending!.length, 0);
  const compacting = runtime.create("project","minimal"); const compactLive = await runtime.get(compacting.id);
  for(let i=0;i<20;i++) { compactLive.session.sessionManager.appendMessage({role:"user",content:[{type:"text",text:`historical task ${i} `+"context ".repeat(100)}],timestamp:Date.now()}); compactLive.session.sessionManager.appendMessage({...snapshot.messages.at(-1),content:[{type:"text",text:"historical result "+"result ".repeat(100)}],timestamp:Date.now()} as any); }
  const historical=compactLive.session.sessionManager.getBranch().find(e=>e.type==="message"&&e.message.role==="user")!;
  await runtime.mutateMessage(compacting.id,historical.id,"edit","edited before compaction");
  compactLive.session.refreshContext(); await compactLive.session.compact();
  assert.ok(compactLive.session.sessionManager.getEntries().some(e=>e.type==="compaction")); assert.equal(compacting.status,"idle");
  assert.equal((await runtime.snapshot(compacting.id)).stats.contextUsage?.tokens,null);assert.equal((await runtime.snapshot(compacting.id)).stats.contextUsage?.breakdown,undefined);
  const compactedContext=JSON.stringify(compactLive.session.messages);
  const compactedSnapshot=await runtime.snapshot(compacting.id);
  const checkpoint=compactLive.session.sessionManager.getBranch().find(e=>e.type==="compaction")!;
  const divider=compactedSnapshot.messages.find(m=>m.entryId===checkpoint.id)!;
  assert.equal(divider.role,"compactionSummary");assert.equal(divider.summary,checkpoint.summary);assert.equal(divider.tokensBefore,checkpoint.tokensBefore);assert.ok(divider.estimatedTokensAfter!>0);
  const kept = checkpoint.firstKeptEntryId, readKept = t.mock.fn(() => kept);
  Object.defineProperty(checkpoint, "firstKeptEntryId", { configurable: true, get: readKept });
  try {
    runtime["historyMessages"](compactLive.session.sessionManager);
    assert.equal(readKept.mock.callCount(), 0, "rendering a cached checkpoint must not walk its retained context again");
  } finally { Object.defineProperty(checkpoint, "firstKeptEntryId", { value: kept, writable: true, configurable: true }); }
  assert.equal(compactedSnapshot.messages.filter(m=>m.role==="compactionSummary").length,1,"render one divider per compaction without duplicating model context");
  assert.equal(compactedSnapshot.messages.filter(m=>m.role==="user").length,20,"compaction preserves the complete conversation display");
  assert.match(JSON.stringify(compactedSnapshot.messages.find(m=>m.entryId===historical.id)?.content),/edited before compaction/);
  assert.equal(JSON.stringify(compactLive.session.messages),compactedContext,"displaying history must not expand model context");
  const compactedFork=await runtime.fork(compacting.id);
  assert.deepEqual((await runtime.snapshot(compactedFork.id)).messages,compactedSnapshot.messages,"fork retains compacted history and earlier edits");
  assert.deepEqual((await runtime.reload(compactedFork.id)).messages,compactedSnapshot.messages);
  assert.match(JSON.stringify((await runtime.mutateMessage(compactedFork.id,historical.id,"edit","edited compacted history")).messages.find(m=>m.entryId===historical.id)?.content),/edited compacted history/);
  assert.equal((await runtime.mutateMessage(compactedFork.id,historical.id,"exclude")).messages.find(m=>m.entryId===historical.id)?.contextExcluded,true);
  await assert.rejects(runtime.mutateMessage(compactedFork.id,historical.id,"edit","excluded history"),/已排除/);
  assert.ok(!(await runtime.mutateMessage(compactedFork.id,historical.id,"delete")).messages.some(m=>m.entryId===historical.id));
  const forkFile = runtime.store.record(compactedFork.id).sessionPath!;
  const forkRows = (await readFile(forkFile, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
  forkRows.find(entry => entry.id === checkpoint.id).summary += "x".repeat(4000);
  await writeFile(forkFile, forkRows.map(entry => JSON.stringify(entry)).join("\n") + "\n");
  const refreshedDivider = (await runtime.snapshot(compactedFork.id)).messages.find(m => m.role === "compactionSummary")!;
  assert.equal(refreshedDivider.estimatedTokensAfter, divider.estimatedTokensAfter! + 1000, "external reload invalidates the estimate even when the checkpoint ID survives");
  assert.equal((await runtime.snapshot(compacting.id)).messages.filter(m=>m.role==="user").length,20,"editing the fork leaves the parent history intact");
  const parent = runtime.create("project", "standard"); const standard = await runtime.get(parent.id); await access(marker);
  assert.ok(standard.loader.getExtensions().extensions.every(e => !e.resolvedPath.startsWith(legacyExtensionDir)));
  assert.equal(standard.session.getActiveToolNames().filter(name=>name==="subagent").length, 1);
  assert.ok(standard.session.getActiveToolNames().includes("todo"));
  assert.ok(standard.session.getActiveToolNames().includes("goal_complete"));
  assert.ok(standard.loader.getSkills().skills.some(skill => skill.name === "fixture"));
  for (let i=0;i<50 && !standard.session.getAllTools().some(tool=>tool.name==='mcp__probe__echo');i++) await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(standard.session.getAllTools().some(tool=>tool.name==='mcp__probe__echo')); await access(mcpMarker);
  const projectMcp=join(cwd,".pi","mcp.json");await writeFile(projectMcp,JSON.stringify({mcpServers:{probe:{enabled:false}}}));
  assert.ok(standard.session.getAllTools().some(tool=>tool.name==='mcp__probe__echo'),"external config changes wait for native reload");
  await runtime.reload(parent.id);assert.ok(!(await runtime.get(parent.id)).session.getAllTools().some(tool=>tool.name==='mcp__probe__echo'),"project enabled override disables the global MCP after reload");
  await unlink(projectMcp);await runtime.reload(parent.id);const restoredMcp=await runtime.get(parent.id);for(let i=0;i<50&&!restoredMcp.session.getAllTools().some(tool=>tool.name==='mcp__probe__echo');i++)await new Promise(resolve=>setTimeout(resolve,100));assert.ok(restoredMcp.session.getAllTools().some(tool=>tool.name==='mcp__probe__echo'),"removing the project override restores the native global MCP");
  await unlink(join(process.env.PI_CODING_AGENT_DIR, "mcp.json"));
  const branchRecord=runtime.create("project","standard"); await runtime.prompt(branchRecord.id,"seed branch history"); const branchLive=await runtime.get(branchRecord.id); const sm=branchLive.session.sessionManager;
  const todoA=sm.appendCustomEntry("pi-desk-todo",{todos:[{id:1,text:"Todo branch A",done:false}],nextId:2});
  const goalState=(name:string,extras={})=>({id:name,text:name,status:"paused",iteration:0,tokensUsed:0,noProgressTurns:0,startedAt:Date.now(),updatedAt:Date.now(),...extras});
  const branchA=sm.appendCustomEntry("pi-desk-goal",goalState("Goal branch A"));
  sm.appendCustomEntry("pi-desk-todo",{todos:[{id:1,text:"Todo branch B",done:false}],nextId:2}); sm.appendCustomEntry("pi-desk-goal",goalState("Goal branch B"));
  await runtime.reload(branchRecord.id); assert.match(JSON.stringify((await runtime.snapshot(branchRecord.id)).widgets),/Goal branch B/);
  await (await runtime.get(branchRecord.id)).session.navigateTree(branchA); const branchWidgets=JSON.stringify((await runtime.snapshot(branchRecord.id)).widgets); assert.match(branchWidgets,/Goal branch A/);assert.match(branchWidgets,/Todo branch A/); assert.ok(!branchWidgets.includes("branch B"));
  await runtime.prompt(branchRecord.id,"todo-toggle <!-- pi-desk-keep-todo -->");
  assert.equal(((await runtime.get(branchRecord.id)).session.sessionManager.getEntry(todoA) as any).data.todos[0].done,false);
  const lastGoal=(id:string)=>{ const entries=runtime.live.get(id)!.session.sessionManager.getBranch(); return (entries.filter(e=>e.type==="custom"&&e.customType==="pi-desk-goal").at(-1) as any)?.data; };
  const failedGoal=runtime.create("project","standard"); await runtime.prompt(failedGoal.id,"seed failed goal");
  (await runtime.get(failedGoal.id)).session.sessionManager.appendCustomEntry("pi-desk-goal",goalState("failed OAuth goal")); await runtime.reload(failedGoal.id);
  const failedSession=(await runtime.get(failedGoal.id)).session,errorMessage="OAuth refresh failed for openai: fetch failed";
  let releaseFailure!:()=>void,startedFailure!:()=>void;
  const failureGate=new Promise<void>(resolve=>{releaseFailure=resolve;}),failureStarted=new Promise<void>(resolve=>{startedFailure=resolve;});
  const failingStream=t.mock.method(failedSession.agent,"streamFunction",async()=>{startedFailure();await failureGate;throw new Error(errorMessage);});
  failedSession.setAutoRetryEnabled(true);
  failedSession.settingsManager.applyOverrides({retry:{maxRetries:3,baseDelayMs:1,maxAgentDelayMs:1}});
  try {
    const failedRun=runtime.prompt(failedGoal.id,"/goal resume");await failureStarted;
    await runtime.prompt(failedGoal.id,"follow-up must wait for recovery");await runtime.prompt(failedGoal.id,"steering must wait for recovery",undefined,"steer");releaseFailure();await failedRun;
    assert.equal(failedGoal.status,"error");assert.equal(failedGoal.error,errorMessage);assert.equal(failingStream.mock.callCount(),4,"stop after the initial request and three SDK retries");
    assert.equal(runtime.traces(failedGoal.id).filter(e=>e.type==="auto_retry_start").length,3);
    assert.deepEqual(failedGoal.pending?.map(p=>[p.text,p.paused]),[["follow-up must wait for recovery",true]]);
    assert.ok((await runtime.snapshot(failedGoal.id)).messages.some(message=>message.role==="user"&&JSON.stringify(message.content).includes("steering must wait for recovery")),"SDK retries consume steering into persisted context");
    assert.equal(failedSession.pendingMessageCount,0);assert.equal(failedSession.isIdle,true);assert.equal(lastGoal(failedGoal.id).status,"blocked");
    assert.equal((runtime.traces(failedGoal.id).findLast(e=>e.type==="auto_retry_end")?.data as any)?.finalError,errorMessage);
    assert.equal((await runtime.snapshot(failedGoal.id)).messages.at(-1)?.errorMessage,errorMessage);
  } finally { releaseFailure();failingStream.mock.restore();failedSession.setAutoRetryEnabled(false); }
  await runtime.prompt(failedGoal.id,"manual recovery after OAuth error");assert.equal(failedGoal.status,"idle");assert.equal(failedGoal.error,undefined);assert.ok(failedGoal.pending?.every(p=>p.paused));
  const modelPath=join(process.env.PI_CODING_AGENT_DIR!,"models.json"),modelConfig=JSON.parse(await readFile(modelPath,"utf8"));
  modelConfig.providers["智谱官方"]={...modelConfig.providers.mock,api:"openai-responses",models:[{...modelConfig.providers.mock.models[0],id:"glm-5.3"}]};
  await writeFile(modelPath,JSON.stringify(modelConfig));
  runtime.store.state.preferences.maxRetries=3;
  const quota=runtime.create("project","minimal");quota.model="智谱官方/glm-5.3";
  (await runtime.get(quota.id)).session.settingsManager.applyOverrides({retry:{baseDelayMs:1,maxAgentDelayMs:1}});
  await runtime.prompt(quota.id,"fixed-window quota fixture");
  assert.equal(quotaRequests,1);assert.equal(quota.status,"error");assert.equal(quota.error,`rate_limit_exceeded: ${quotaMessage}`);
  assert.equal(runtime.traces(quota.id).filter(e=>e.type==="auto_retry_start").length,0);
  for(const [prompt,limit,requests,status] of [["retry-http-success",3,3,"idle"],["retry-http-exhausted",1,2,"error"],["retry-invalid-auth",3,1,"error"],["retry-http-disabled",0,1,"error"]] as const){
    runtime.store.state.preferences.maxRetries=limit;
    const r=runtime.create("project","minimal"),live=await runtime.get(r.id);
    live.session.settingsManager.applyOverrides({retry:{baseDelayMs:1,maxAgentDelayMs:1}});
    const observe=(event:any)=>{if(event.type==="auto_retry_start"){assert.equal(r.status,"running");assert.equal(r.error,undefined,"transient failures must not poison a recovered run");}};
    const unsubscribe=live.session.subscribe(observe);
    try{await runtime.prompt(r.id,prompt);assert.equal(retryRequests.get(prompt),requests);assert.equal(r.status,status);assert.equal(Boolean(r.error),status==="error");assert.equal((await runtime.snapshot(r.id)).execution?.retry,undefined);}
    finally{unsubscribe();}
  }
  runtime.store.state.preferences.maxRetries=3;
  const cancelledRetry=runtime.create("project","minimal"),cancelledLive=await runtime.get(cancelledRetry.id);
  const retryReady=new Promise<void>(resolve=>{const unsubscribe=cancelledLive.session.subscribe(event=>{if(event.type==="auto_retry_start"){unsubscribe();resolve();}});});
  const cancelledRun=runtime.prompt(cancelledRetry.id,"retry-http-cancelled");await retryReady;
  const waiting=(await runtime.snapshot(cancelledRetry.id)).execution?.retry;assert.deepEqual(waiting,runtime.traces(cancelledRetry.id).findLast(trace=>trace.type==="auto_retry_start"));assert.ok(Number.isFinite(Date.parse(waiting!.at)));
  const waitingData=waiting!.data as {attempt:number;maxAttempts:number;delayMs:number;errorMessage:string};assert.equal(waitingData.attempt,1);assert.equal(waitingData.maxAttempts,3);assert.equal(waitingData.delayMs,2000);assert.match(waitingData.errorMessage,/503.*Service temporarily unavailable/);
  await runtime.stop(cancelledRetry.id);await cancelledRun;assert.equal((await runtime.snapshot(cancelledRetry.id)).execution?.retry,undefined);
  assert.equal(cancelledRetry.status,"paused");assert.equal(retryRequests.get("retry-http-cancelled"),1);assert.equal(cancelledRetry.error,undefined);
  delete runtime.store.state.preferences.maxRetries;
  for(const [name,extra,expected] of [["budget-fixture",{tokenBudget:1},"budget_limited"],["no-progress-fixture",{},"paused"],["complete-fixture",{},"complete"]] as const) {
    const r=runtime.create("project","standard"); await runtime.prompt(r.id,"seed goal history"); (await runtime.get(r.id)).session.sessionManager.appendCustomEntry("pi-desk-goal",goalState(name,extra)); await runtime.reload(r.id); await runtime.prompt(r.id,"/goal resume"); await (await runtime.get(r.id)).session.waitForIdle();
    assert.equal(lastGoal(r.id).status,expected, name); if(name==="no-progress-fixture")assert.equal(lastGoal(r.id).noProgressTurns,3); if(name==="budget-fixture")assert.ok(lastGoal(r.id).tokensUsed>=1);
  }
  const completed=runtime.create("project","standard");
  await runtime.prompt(completed.id,"/goal long 500 60 10 1 1 complete-fixture");
  assert.equal(lastGoal(completed.id).status,"complete");
  assert.equal(lastGoal(completed.id).tokensUsed,24,"include the SDK response after goal_complete");
  assert.equal(completed.autoResumeGoal,undefined);
  assert.equal(runtime.traces(completed.id).at(-1)?.label,"长期任务已完成");
  const restartGoal=runtime.create("project","standard"); await runtime.prompt(restartGoal.id,"seed restart history"); (await runtime.get(restartGoal.id)).session.sessionManager.appendCustomEntry("pi-desk-goal",goalState("restart-fixture",{status:"active"}));
  const requestsBefore=restartGoal.modelRequests; await runtime.reload(restartGoal.id); assert.match(JSON.stringify((await runtime.snapshot(restartGoal.id)).widgets),/paused/);assert.equal(restartGoal.modelRequests,requestsBefore);
  const stoppedGoal=runtime.create("project","standard"); await runtime.prompt(stoppedGoal.id,"seed stop history"); (await runtime.get(stoppedGoal.id)).session.sessionManager.appendCustomEntry("pi-desk-goal",goalState("slow goal")); await runtime.reload(stoppedGoal.id);
  const goalRun=runtime.prompt(stoppedGoal.id,"/goal resume"); await new Promise(resolve=>setTimeout(resolve,150)); await runtime.stop(stoppedGoal.id); await goalRun; assert.equal(lastGoal(stoppedGoal.id).status,"paused");
  peak = 0;
  const results = await delegate(runtime, parent, { mode: "parallel", tasks: Array.from({ length: 10 }, (_, i) => ({ task: "read-only-" + i, access: "read" as const })) });
  assert.equal((results as unknown[]).length, 10); assert.ok(peak > 4, `observed ${peak} concurrent model requests`);
  assert.equal(runtime.store.state.sessions.filter(r => r.parentId === parent.id).length, 10);
  const aggregate = (await runtime.snapshot(parent.id)).aggregate; assert.equal(aggregate.sessions, 11); assert.equal(aggregate.modelRequests, 10); assert.equal(aggregate.tokens.output, 20);
  await t.test("a token-limited child keeps its partial answer and stops the chain",async()=>{
    const result=await delegate(runtime,parent,{mode:"chain",tasks:[{task:"truncated chain step",access:"read"},{task:"never consume truncated output",access:"read"}]});
    assert.deepEqual(result.map(step=>step.status),["truncated","skipped"]);
    assert.match(result[0].result,/未完成/);
    assert.equal(runtime.store.record(result[0].id).outcome,"truncated");
    assert.deepEqual(runtime.store.record(result[0].id).delegation,{mode:"chain",index:0,total:2});
    assert.ok(!seenUsers.some(prompt=>prompt.includes("never consume truncated output")));
  });
  const chain=await delegate(runtime,parent,{mode:"chain",tasks:[{task:"chain first",access:"read"},{task:"chain second",access:"read"}]}); assert.equal(chain.length,2); assert.ok(seenUsers.some(user=>user.startsWith("chain second")&&user.includes("SDK verified")));
  const cancelParent=runtime.create("project","standard");const cancelRun=runtime.prompt(cancelParent.id,"nested-slow-parent");
  for(let i=0;i<40;i++){if(runtime.store.state.sessions.filter(r=>r.parentId===cancelParent.id&&r.status==="running").length===2)break;await new Promise(resolve=>setTimeout(resolve,30));}
  await runtime.stop(cancelParent.id);await cancelRun;assert.equal(cancelParent.status,"paused");assert.ok(runtime.store.state.sessions.filter(r=>r.parentId===cancelParent.id).every(r=>r.status==="paused"));
  await delegate(runtime, parent, { task: "nested-parent", access: "read" });
  assert.ok(seenContexts.at(-1)!.includes(longChildReply), "the parent model receives the complete child reply");
  const nestedParent=runtime.store.state.sessions.find(record=>record.parentId===parent.id&&record.title.endsWith("nested-parent"))!;
  const nestedChild=runtime.store.state.sessions.find(record=>record.parentId===nestedParent.id)!;
  assert.ok(nestedChild.parentToolCallId);assert.ok((await runtime.snapshot(nestedParent.id)).messages.some(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==="toolCall"&&part.id===nestedChild.parentToolCallId)),"running and persisted children are linked to the exact parent tool call");
  assert.ok(runtime.store.state.sessions.some(r => r.depth === 2));
  const atLimit = runtime.store.state.sessions.find(r => r.depth === 2)!;
  assert.ok(!(await runtime.get(atLimit.id)).session.getActiveToolNames().includes("subagent"));
  await assert.rejects(delegate(runtime, atLimit, { task: "beyond limit" }), /两层/);
  await git(cwd, ["init", "-b", "main"]); await git(cwd, ["config", "user.name", "Test"]); await git(cwd, ["config", "user.email", "test@localhost"]);
  await git(cwd, ["add", "."]); await git(cwd, ["commit", "-m", "fixture"]);
  await runtime.reload(parent.id);
  const boundedSkills=(await runtime.snapshot(parent.id)).resources.skills;
  assert.ok(boundedSkills.some(skill=>skill.name==="pi-desk-project-native"));
  assert.ok(!boundedSkills.some(skill=>skill.name==="pi-desk-ancestor-native"), "native ancestor discovery stops at the Git repository root");
  const writeResults = await delegate(runtime, parent, { task: "write-file", access: "write" }) as { id: string }[];
  const writer = runtime.store.record(writeResults[0].id); assert.notEqual(writer.cwd, cwd); await assert.rejects(access(join(cwd, "created.txt")));
  assert.ok(!(await runtime.get(writer.id)).session.getAllTools().some(t=>t.name==="toggle_probe"),"worktree copies inherit the workspace plugin disable rule");
  await Promise.all(executionChecks);
  assert.ok(executionSnapshots.some(e=>e.id===writer.id&&e.type==="tool_execution_start"&&e.snapshot.execution.runningTools.length===1), "running tools survive a snapshot / reconnect");
  assert.ok(executionSnapshots.some(e=>e.id===writer.id&&e.type==="tool_execution_end"&&e.snapshot.execution.runningTools.length===0), "tool completion clears the running state before the turn ends");

  await writeFile(join(cwd, "local-change.txt"), "keep user changes");
  await assert.rejects(delegate(runtime, parent, { action: "integrate", id: writer.id }), /未提交/);
  assert.equal(await readFile(join(cwd, "local-change.txt"), "utf8"), "keep user changes"); await unlink(join(cwd, "local-change.txt"));
  await git(writer.cwd, ["add", "--all"]); await git(writer.cwd, ["commit", "-m", "agent-owned commit"]);
  const persist = runtime.changed.bind(runtime);
  const saveIntegration = t.mock.method(runtime, "changed", function(record) {
    if (record === writer && writer.worktree?.integrated) throw Error("interrupted final save");
    return persist(record);
  });
  try { await assert.rejects(delegate(runtime,parent,{action:"integrate",id:writer.id}),/interrupted final save/); }
  finally { saveIntegration.mock.restore(); }
  assert.ok(!new Store().record(writer.id).worktree?.integrated);
  const integratedHead = await git(cwd, ["rev-parse","HEAD"]);
  await delegate(runtime, parent, { action: "integrate", id: writer.id });
  assert.equal(await git(cwd, ["rev-parse","HEAD"]),integratedHead);
  assert.match(await readFile(join(cwd, "created.txt"), "utf8"), /isolated SDK subagent/);
  {
    const [grandchild]=await delegate(runtime,writer,{task:"nested follow-up fixture",access:"write"});
    await writeFile(join(grandchild.cwd,"from-grandchild.txt"),"nested change");
    await delegate(runtime,writer,{action:"integrate",id:grandchild.id});
    await delegate(runtime,parent,{action:"integrate",id:writer.id});
    assert.equal(await readFile(join(cwd,"from-grandchild.txt"),"utf8"),"nested change");
    await writeFile(join(writer.cwd,"from-grandchild.txt"),"later edit");
    await delegate(runtime,parent,{action:"integrate",id:writer.id});
    assert.equal(await readFile(join(cwd,"from-grandchild.txt"),"utf8"),"later edit");
    await runtime.remove(grandchild.id,false);
  }
  const cancelled = runtime.create("project", "minimal");
  await whileModelIsWaiting(cancelled.id, "slow request", () => runtime.stop(cancelled.id));
  assert.equal(cancelled.status, "paused");
  assert.ok(runtime.traces(cancelled.id).some(e=>e.type==="settled"&&e.label==="运行已停止"));
  const toolEvents=runtime.traces(writer.id).filter(e=>e.type.startsWith("tool_"));
  assert.ok(toolEvents.length);assert.ok(toolEvents.every(e=>!("args" in (e.data as object))&&!("result" in (e.data as object))));
  {
    const subdir=join(cwd,"packages","blue");await mkdir(subdir,{recursive:true});await writeFile(join(subdir,"material.md"),"fixture");
    await git(cwd,["add","packages"]);await git(cwd,["commit","-m","nested project"]);
    runtime.store.state.workspaces.push({id:"subdir",name:"Nested",path:subdir,trusted:true});runtime.changed();
    const nestedProject=runtime.create("subdir","standard");
    const [result]=await delegate(runtime,nestedProject,{task:"write-file nested",access:"write"});
    const nestedWriter=runtime.store.record(result.id);
    assert.equal(await readFile(join(nestedWriter.cwd,"material.md"),"utf8"),"fixture");
    await delegate(runtime,nestedProject,{action:"integrate",id:result.id});
    assert.match(await readFile(join(subdir,"created.txt"),"utf8"),/isolated SDK subagent/);
    assert.deepEqual(await runtime.remove(result.id,false),{deleted:[result.id]});
    await assert.rejects(access(nestedWriter.worktree!.path!),{code:"ENOENT"});
    assert.equal(await git(cwd,["branch","--list",nestedWriter.worktree!.branch]),"");
    const [conflict]=await delegate(runtime,nestedProject,{task:"conflicting change fixture",access:"write"});
    await writeFile(join(conflict.cwd,"first-pick.txt"),"first change");
    await git(conflict.cwd,["add","first-pick.txt"]);await git(conflict.cwd,["commit","-m","first clean pick"]);
    await writeFile(join(conflict.cwd,"material.md"),"child revision");
    await writeFile(join(subdir,"material.md"),"parent revision");
    await git(subdir,["commit","-am","parent revision"]);
    const beforeConflict=await git(cwd,["rev-parse","HEAD"]);
    await assert.rejects(delegate(runtime,nestedProject,{action:"integrate",id:conflict.id}),/整合发生冲突/);
    assert.equal(await git(cwd,["rev-parse","HEAD"]),beforeConflict);
    await assert.rejects(access(join(subdir,"first-pick.txt")),{code:"ENOENT"});
    assert.equal(await git(cwd,["status","--porcelain"]),"");
    assert.equal(await readFile(join(subdir,"material.md"),"utf8"),"parent revision");
    assert.ok((await runtime.remove(conflict.id,false)).retained?.length);
    const [merged]=await delegate(runtime,nestedProject,{task:"merge history fixture",access:"write"});
    await git(merged.cwd,["switch","-c","fixture-topic"]);
    await writeFile(join(merged.cwd,"topic.md"),"topic");await git(merged.cwd,["add","topic.md"]);await git(merged.cwd,["commit","-m","topic"]);
    await git(merged.cwd,["switch",merged.worktree.branch]);await git(merged.cwd,["merge","--no-ff","fixture-topic","-m","merge topic"]);
    await assert.rejects(delegate(runtime,nestedProject,{action:"integrate",id:merged.id}),/包含合并提交/);
    assert.equal(await git(cwd,["rev-parse","HEAD"]),beforeConflict);
    await assert.rejects(access(join(cwd,".git","sequencer")),{code:"ENOENT"});
    await assert.rejects(access(join(subdir,"topic.md")),{code:"ENOENT"});
    await git(cwd,["switch","--detach","HEAD"]);
    try {
      const [detached]=await delegate(runtime,nestedProject,{task:"detached target fixture",access:"write"});
      await writeFile(join(detached.cwd,"detached.md"),"fixture");
      await git(cwd,["switch","--detach","HEAD~1"]);
      const otherHead=await git(cwd,["rev-parse","HEAD"]);
      await assert.rejects(delegate(runtime,nestedProject,{action:"integrate",id:detached.id}),/整合基线|detached HEAD/);
      assert.equal(await git(cwd,["rev-parse","HEAD"]),otherHead);
      await git(cwd,["switch","--detach",beforeConflict]);
      await delegate(runtime,nestedProject,{action:"integrate",id:detached.id});
      assert.equal(await readFile(join(subdir,"detached.md"),"utf8"),"fixture");
    } finally { await git(cwd,["switch","main"]); }
    let failedId="";
    const failCreate=t.mock.method(runtime,"changed",function(record) {
      if (record?.parentId===nestedProject.id && record.worktree && !failedId) { failedId=record.id; throw Error("failed child save"); }
      return persist(record);
    });
    try { await assert.rejects(delegate(runtime,nestedProject,{task:"failed allocation fixture",access:"write"}),/failed child save/); }
    finally { failCreate.mock.restore(); }
    assert.ok(failedId);assert.ok(!runtime.store.state.sessions.some(r=>r.id===failedId));
    assert.ok(!JSON.parse(await readFile(runtime.store.path,"utf8")).sessions.some((r:any)=>r.id===failedId));
    assert.equal(await git(cwd,["branch","--list","pi-desk/"+failedId]),"");
    await assert.rejects(access(join(process.env.PI_DESK_DIR!,"worktrees",failedId)),{code:"ENOENT"});
    const broken=join(temp,"broken-project");await mkdir(broken);await writeFile(join(broken,".git"),"invalid-git-file");
    runtime.store.state.workspaces.push({id:"broken",name:"Broken",path:broken,trusted:true});runtime.changed();
    const brokenParent=runtime.create("broken","standard");
    await assert.rejects(delegate(runtime,brokenParent,{task:"never write in shared tree",access:"write"}),/gitfile|invalid|fatal/i);
    assert.ok(!runtime.store.state.sessions.some(r=>r.parentId===brokenParent.id));
    const fork=await runtime.fork(writer.id);
    await writeFile(join(writer.cwd,"fork-only.txt"),"checkout-only sentinel");
    await runtime.prompt(fork.id,"read fixture path fork-only.txt");
    const read=runtime.traces(fork.id).findLast(e=>e.type==="tool_start"&&e.label==="read");
    assert.equal((read?.data as {safe?:boolean})?.safe,true);
    assert.match(JSON.stringify(JSON.parse(seenContexts.at(-1)!).at(-1).content),/checkout-only sentinel/);
    await runtime.remove(fork.id,false);
    const dirtyPath=join(writer.cwd,"keep-local.txt");await writeFile(dirtyPath,"keep");
    const removed=await runtime.remove(writer.id,false);
    assert.deepEqual(removed.retained,[writer.worktree!.path]);
    assert.equal(await readFile(dirtyPath,"utf8"),"keep");
  }
  assert.ok(seenTools.some(tools => tools.includes("subagent"))); assert.ok(runtime.traces(parent.id).some(e => e.type === "subagent_end"));
  const nativeBefore=await runtime.snapshot(minimal.id),{SessionManager}=await import("@earendil-works/pi-coding-agent");
  const nativeWriter=SessionManager.open(minimal.sessionPath!);
  const nativeReply=(await runtime.get(minimal.id)).session.messages.find(m=>m.role==="assistant")!;
  nativeWriter.appendMessage({role:"user",content:"native-client-input-fixture",timestamp:Date.now()});
  nativeWriter.appendMessage({...nativeReply,content:[{type:"text",text:"native-client-reply-fixture"}],timestamp:Date.now()+1});
  const nativeAfter=await runtime.snapshot(minimal.id);
  assert.ok(JSON.stringify(nativeAfter.messages).includes("native-client-reply-fixture"));
  assert.equal(nativeAfter.stats.modelRequests,nativeBefore.stats.modelRequests+1,"native client continuation is counted after reload");
  assert.equal(nativeAfter.stats.modelRequestsEstimated,true);
  await runtime.prompt(minimal.id,"continue after native client");
  assert.ok(seenContexts.at(-1)!.includes("native-client-reply-fixture"));
  assert.equal((await runtime.reload(minimal.id)).stats.modelRequests,nativeBefore.stats.modelRequests+2,"SDK and native records are counted once");
  const beforeRestart=await runtime.snapshot(minimal.id),beforeEvents=runtime.traces(minimal.id);
  await runtime.shutdown();runtime=new Runtime();
  assert.equal(runtime.store.state.preferences.pluginOverrides?.[togglePath],false);assert.ok(!(await runtime.get(pluginSession.id)).session.getAllTools().some(t=>t.name==="toggle_probe"||t.name==="package_probe"));
  assert.deepEqual(runtime.traces(minimal.id),beforeEvents,"cold reads recover native custom events without loading an agent");
  const afterRestart=await runtime.snapshot(minimal.id);
  assert.deepEqual(afterRestart.stats.performance,beforeRestart.stats.performance,"timing survives a fresh runtime");
  assert.deepEqual(afterRestart.metrics,beforeRestart.metrics);
  assert.deepEqual(afterRestart.messages,beforeRestart.messages);
  await assert.rejects(access(join(temp,"desk","traces")));
  console.log(`Verified ${peak} parallel model requests; fixtures: ${temp}`);
});
