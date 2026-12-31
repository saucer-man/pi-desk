import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdtemp,realpath,mkdir,writeFile,readFile,unlink,copyFile,utimes} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename,join,resolve} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {chromium} from "playwright-core";

test("composer: project file search, references, file paste, reasoning sync and interactive questions",{timeout:200000},async t=>{
  const executablePath=[process.env.PI_DESK_BROWSER_EXECUTABLE,"C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/chromium","/usr/bin/google-chrome"].find(path=>path&&existsSync(path));
  if(!executablePath){t.skip("Chrome / Edge / Chromium unavailable");return;}
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-composer-"))),project=join(temp,"project"),agent=join(temp,"agent");
  await mkdir(join(project,"src"),{recursive:true});await mkdir(join(project,"docs"));await mkdir(agent);
  for(const path of ["src/app.tsx","docs/app.tsx","docs/设计 (草稿) [v1].md"])await writeFile(join(project,path),"fixture content");
  await writeFile(join(project,"AGENTS.md"),"Project instructions fixture");
  const answers:string[]=[],requests:any[]=[],deepseekAuth:(string|undefined)[]=[];
  const goalObjective="核对发布准备\n确认构建结果";
  let releaseSwitch!:()=>void,startedSwitch!:()=>void;const switchGate=new Promise<void>(resolve=>releaseSwitch=resolve),switchStarted=new Promise<void>(resolve=>startedSwitch=resolve);t.after(()=>releaseSwitch());
  let releaseFork!:()=>void;const forkGate=new Promise<void>(resolve=>releaseFork=resolve);t.after(()=>releaseFork());
  const liveReading=Promise.withResolvers<void>();t.after(()=>liveReading.resolve());
  const mcpReady=Promise.withResolvers<void>();t.after(()=>mcpReady.resolve());
  let denyMcp=true;
  const parallel=Promise.withResolvers<void>();t.after(()=>parallel.resolve());
  const forkUpdate=Promise.withResolvers<void>(),forkReturn=Promise.withResolvers<void>();
  t.after(()=>{forkUpdate.resolve();forkReturn.resolve();});
  let releaseChild!:()=>void;const childGate=new Promise<void>(resolve=>releaseChild=resolve);t.after(()=>releaseChild());
  let retryAttempts=0,releaseRetry!:()=>void;const retryGate=new Promise<void>(resolve=>releaseRetry=resolve);t.after(()=>releaseRetry());
  let releaseTodo!:()=>void;const todoGate=new Promise<void>(resolve=>releaseTodo=resolve);t.after(()=>releaseTodo());
  let releaseGoal!:()=>void;const goalGate=new Promise<void>(resolve=>releaseGoal=resolve);t.after(()=>releaseGoal());
  const writerStarted=Promise.withResolvers<void>(),writerRelease=Promise.withResolvers<void>();
  t.after(()=>writerRelease.resolve());
  let releaseNavigation!:()=>void;
  const navigationGate=new Promise<void>(resolve=>releaseNavigation=resolve);t.after(()=>releaseNavigation());
  let llamaLevels=["none","low","medium","xhigh"];
  const model=createServer(async(req,res)=>{
    if(req.url==="/models"){res.end(JSON.stringify({data:[
      {id:"lab/qwen:q4",source:"preset",status:{value:"loaded"},meta:{n_ctx:32768}},
      {id:"sleeping",source:"models_dir",status:{value:"sleeping"}},
      {id:"draft",status:{value:"unloaded",failed:true}},
      {id:"decision",status:{value:"loaded"},architecture:{output_modalities:["decisions"]}},
      {id:"cache/model:Q4",source:"cache",status:{value:"unloaded"}}
    ]}));return;}
    if(req.url?.startsWith("/props")){res.end(JSON.stringify(req.url==="/props"?{models_autoload:true}:req.url.includes("sleeping")?{chat_template:"enable_thinking"}:{chat_template_caps:{reasoning_effort_levels:llamaLevels}}));return;}
    if(req.url==="/preview"){await navigationGate;res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end("<title>项目预览</title><h1>工作区预览</h1>");return;}
    if(req.url==="/mcp"&&req.method!=="POST"){res.writeHead(405).end();return;}
    if(req.method!=="POST"){res.writeHead(404).end();return;}
    let body="";for await(const chunk of req)body+=chunk;const request=JSON.parse(body);
    if(req.url==="/mcp"){
      if(req.headers["x-retry"]&&denyMcp){res.writeHead(403).end("fixture connection refused");return;}
      if(req.headers.authorization!=="Bearer timing-fixture-secret"){res.writeHead(401).end();return;}
      if(request.id===undefined){res.writeHead(202).end();return;}
      if(request.method==="initialize")await new Promise(resolve=>setTimeout(resolve,150));
      if(request.method==="tools/list"&&req.headers["x-delay-tools"])await mcpReady.promise;
      const result=request.method==="initialize"?{protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"timing",version:"1"}}
        :request.method==="tools/call"?{content:[{type:"text",text:"echo-mcp-ok"}]}:{tools:req.headers["x-delay-tools"]?[{name:"echo",inputSchema:{type:"object",properties:{}}}]:[]};
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({jsonrpc:"2.0",id:request.id,result}));return;
    }
    if(body.includes("为侧栏生成会话标题")) {res.writeHead(400).end();return;}
    const last=request.messages.at(-1);requests.push(request);
    if(request.model==="deepseek-flash")deepseekAuth.push(req.headers.authorization);
    if(last.role==="user" && JSON.stringify(last).includes("hold first writer")){writerStarted.resolve();await writerRelease.promise;}
    const retry=last.role==="user"&&JSON.stringify(last).includes("live-retry-fixture");
    if(retry&&++retryAttempts<=2){res.writeHead(503,{"Content-Type":"application/json"}).end(JSON.stringify({error:{message:retryAttempts===1?"Connection error.: other side closed (UND_ERR_SOCKET)":"Connection error.: socket disconnected (ECONNRESET)"}}));return;}
    if(last.role!=="tool"&&JSON.stringify(last).includes("live-switch")){startedSwitch();await switchGate;}
    if(last.role!=="tool"&&JSON.stringify(last).includes("question-delegate-child"))await childGate;
    const userPrompt=last.role==="user"?JSON.stringify(last):"";
    if(userPrompt.includes("parallel-child-"))await parallel.promise;
    const slowMcp=userPrompt.includes("wait-for-mcp-fixture");
    const truncated=userPrompt.includes("检查发布说明，模拟输出截断");
    const goalId=userPrompt.includes("The user explicitly resumed the paused /goal.")
      ? /<goal_id>([^<]+)<\/goal_id>/.exec(userPrompt)?.[1] : undefined;
    const todoAdd=!goalId&&userPrompt.includes("核对发布准备");
    const todoToggle=last.role==="tool"&&last.content==="Added todo #1: 核对构建结果";
    if(todoToggle)await todoGate;
    if(goalId)await goalGate;
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const streamText=(content:string)=>res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{role:"assistant",content},finish_reason:null}]})}\n\n`);
    if(userPrompt.includes("Append another reply at the live bottom")){streamText("Live return started.");await liveReading.promise;streamText("\n\nMore output after returning.\n\n".repeat(16));}
    if(userPrompt.includes("question-choice"))streamText("准备询问实现方式。");
    if(retry||last.role!=="tool"&&JSON.stringify(last).includes("live-fork")){
      if(!retry){
        streamText("Streaming paragraph.\n\n".repeat(60));await forkUpdate.promise;
        streamText("Reading position fixture.\n\n");await forkReturn.promise;
        streamText("More output.\n\n".repeat(12)+"| Stream | Count |\n| --- | --- |\n| first | 1 |\n\n```ts\nconst streamingCode = true;\n```\n\n");
      }
      res.write(`data: ${JSON.stringify({id:"fixture",object:"chat.completion.chunk",created:1,model:"mock",choices:[{index:0,delta:{role:"assistant",content:retry?"retry-streaming-fixture":"fork-streaming-fixture"},finish_reason:null}]})}\n\n`);
      await (retry?retryGate:forkGate);
    }
    const switching=last.role!=="tool"&&JSON.stringify(last).includes("live-switch");
    const browse=userPrompt.includes("browser-panel-fixture");
    const selectTab=/选择原标签 ([\w-]+)/.exec(userPrompt)?.[1];
    const browserRead=Boolean(selectTab)||userPrompt.includes("复核网页内容"),secondTab=userPrompt.includes("打开第二个标签");
    const tool=slowMcp||secondTab||browserRead||browse||goalId||todoAdd||todoToggle||switching||last.role!=="tool"&&JSON.stringify(last).includes("question-");
    if(last.role==="tool")answers.push(last.content);
    const delegated=last.role!=="tool"&&JSON.stringify(last).includes("question-delegate");
    const args=switching?{path:"src/app.tsx"}:delegated?{tasks:[{task:JSON.stringify(last).includes("question-delegate-child")?"question-choice":"question-delegate-child",mode:"standard",access:"read"}]}:{question:"请选择实现方式",...(JSON.stringify(last).includes("question-choice")?{options:["最小修改","完整重写"]}:{})};
    const call=slowMcp?{id:"slow-code",name:"codemode",args:{code:"text(await tools.mcp__slow_fixture__echo({}))"}}:browserRead?{id:"browser-read",name:"desk_browser",args:{action:"read",id:selectTab}}:browse||secondTab?{id:"browser-tab",name:"desk_browser",args:{action:secondTab?"open":"navigate",url:`http://127.0.0.1:${(model.address() as {port:number}).port}/preview`}}:goalId?{id:"goal-complete",name:"goal_complete",args:{goal_id:goalId,summary:"发布检查通过"}}
      :todoAdd?{id:"todo-add",name:"todo",args:{action:"add",text:"核对构建结果"}}
      :todoToggle?{id:"todo-toggle",name:"todo",args:{action:"toggle",id:1}}
      :{id:"ask",name:switching?"read":delegated?"subagent":"request_user_input",args};
    for(const chunk of [{choices:[{index:0,delta:tool?{role:"assistant",tool_calls:[{index:0,id:call.id,type:"function",function:{name:call.name,arguments:JSON.stringify(call.args)}}]}:{role:"assistant",content:truncated?"已核对发布说明的构建步骤。剩余条目尚待检查。":"回答已收到"},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:tool?"tool_calls":truncated?"length":"stop"}]},{choices:[],usage:{prompt_tokens:10,completion_tokens:3,total_tokens:13}}])res.write(`data: ${JSON.stringify({id:"fixture",object:"chat.completion.chunk",created:1,model:"mock",...chunk})}\n\n`);
    res.end("data: [DONE]\n\n");
  });model.listen(0,"127.0.0.1");await once(model,"listening");t.after(()=>{model.close();model.closeAllConnections();});
  await writeFile(join(agent,"models.json"),JSON.stringify({providers:{mock:{api:"openai-completions",baseUrl:`http://127.0.0.1:${(model.address() as {port:number}).port}/v1`,apiKey:"fixture",models:[{id:"mock",reasoning:true,contextWindow:100000,maxTokens:1000},{id:"plain",reasoning:false},{id:"limited",reasoning:true,thinkingLevelMap:{high:null,xhigh:"high"}}]}}}));
  await writeFile(join(agent,"settings.json"),JSON.stringify({defaultProvider:"mock",defaultModel:"mock"}));
  await mkdir(join(project,".pi"));await writeFile(join(project,".pi","settings.json"),JSON.stringify({defaultThinkingLevel:"minimal"}));
  await mkdir(join(project,".pi","skills","slash-skill"),{recursive:true});
  await mkdir(join(project,".pi","prompts"));
  await mkdir(join(project,".pi","extensions"));
  await writeFile(join(project,".pi","skills","slash-skill","SKILL.md"),"---\nname: slash-skill\ndescription: Skill fixture\n---\nSkill body.");
  await writeFile(join(project,".pi","prompts","slash-template.md"),"Template fixture.");
  await writeFile(join(project,".pi","extensions","slash-extension.ts"),`export default pi => { pi.registerProvider("deepseek",{baseUrl:"http://127.0.0.1:${(model.address() as {port:number}).port}/v1"}); pi.registerCommand("slash-extension", { description: "Extension fixture", handler() {} }); pi.on("before_agent_start", (event, ctx) => { if (event.prompt === "question-delegate-child") ctx.ui.setWorkingMessage("正在检查子任务"); }); };`);
  const child=spawn(process.execPath,[resolve("dist/server.js"),"--port","0","--no-open"],{windowsHide:true,env:{...process.env,DEEPSEEK_API_KEY:"",LLAMA_API_KEY:"",LLAMA_BASE_URL:"",PI_DESK_SESSION_TIMING:"1",PI_DESK_DIR:join(temp,"desk"),PI_CODING_AGENT_DIR:agent,PI_CODING_AGENT_SESSION_DIR:join(agent,"sessions")},stdio:["ignore","pipe","pipe"]});
  let stderr="";child.stderr.setEncoding("utf8").on("data",chunk=>stderr+=chunk);
  const timings=()=>stderr.split(/\r?\n/).filter(line=>line.startsWith("[session-timing] ")&&line.endsWith("}")).map(line=>JSON.parse(line.slice(17)));
  t.after(async()=>{if(child.exitCode===null){const exited=once(child,"exit");child.kill();await exited;}});
  let stdout="";
  const launchUrl=await new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("production server startup timeout")),15000);child.once("error",reject);child.stdout.on("data",chunk=>{stdout+=String(chunk);const match=/http:\/\/127\.0\.0\.1:\d+\/\?secret=[\w-]{43}(?=\r?\n)/.exec(stdout);if(match){clearTimeout(timer);resolve(match[0]);}});child.once("exit",code=>{clearTimeout(timer);reject(Error(`production server exited: ${code}`));});});
  const url=new URL(launchUrl).origin;
  const reviewDir=process.env.PI_DESK_REVIEW_DIR||temp;await mkdir(reviewDir,{recursive:true});
  const login=await fetch(launchUrl,{redirect:"manual"});
  assert.equal(login.status,303);
  const cookie=login.headers.get("set-cookie")!.split(";")[0];
  const authenticatedFetch=(target:string,init:RequestInit)=>{
    const headers=new Headers(init.headers);headers.set("Cookie",cookie);
    return fetch(target,{...init,headers});
  };
  const request=async(path:string,data?:unknown,method=data?"POST":"GET")=>{const response=await authenticatedFetch(url+"/api"+path,{method,headers:data?{"Content-Type":"application/json"}:undefined,body:data?JSON.stringify(data):undefined});const body=await response.json();assert.ok(response.ok,JSON.stringify(body));return body;};
  const workspace=await request("/workspaces",{path:project});
  const browser=await chromium.launch({executablePath,headless:true});t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  const page=await context.newPage(),errors:string[]=[];page.setDefaultTimeout(8000);page.on("pageerror",error=>errors.push(error.message));
  let releaseCatalog!:()=>void;const catalogGate=new Promise<void>(resolve=>releaseCatalog=resolve);t.after(()=>releaseCatalog());
  await page.route("**/api/models{,?*}",async route=>{await catalogGate;await route.continue().catch(()=>{});});
  await page.goto(launchUrl);
  await page.getByRole("button",{name:"选择模型",exact:true}).click();
  const loadingThinking=page.getByRole("menuitem",{name:"推理等级",exact:true});await loadingThinking.waitFor();assert.match(await loadingThinking.innerText(),/加载中/);assert.equal(await loadingThinking.isDisabled(),true);assert.equal(await loadingThinking.getAttribute("aria-busy"),"true");
  await page.keyboard.press("Escape");releaseCatalog();await page.unroute("**/api/models{,?*}");
  const editor=page.getByRole("textbox",{name:"任务输入",exact:true}),options=page.getByRole("option"),picker=page.getByRole("listbox",{name:"项目文件搜索结果"});
  await editor.waitFor();
  let failCatalog=true;await page.route("**/api/models{,?*}",async route=>{if(failCatalog)await route.fulfill({status:503,json:{error:"catalog unavailable fixture"}});else await route.continue();});
  await page.reload();
  await page.getByRole("alert").filter({hasText:"catalog unavailable fixture"}).waitFor();
  const draftSend=page.getByRole("button",{name:"发送任务",exact:true});
  await editor.fill("保留草稿");assert.equal(await draftSend.isDisabled(),true);
  await editor.press("Enter");assert.equal(await page.getByRole("dialog").count(),0);
  failCatalog=false;await page.getByRole("button",{name:"重新加载模型",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('[aria-label="发送任务"]')?.disabled);
  assert.equal(await editor.innerText(),"保留草稿");await page.unroute("**/api/models{,?*}");

  await page.locator('input[type="file"][multiple]').evaluate((input:HTMLInputElement)=>{
    const selection=new DataTransfer(),data=new Uint8Array(9*1024*1024);
    for(let i=0;i<3;i++)selection.items.add(new File([data],i+".png",{type:"image/png"}));
    input.files=selection.files;input.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await page.getByRole("alert").filter({hasText:"32 MiB"}).waitFor();
  assert.equal(await page.getByRole("button",{name:/^移除 .*png$/}).count(),0);
  assert.equal(await editor.innerText(),"保留草稿");await page.getByRole("button",{name:"关闭提示"}).click();

  await t.test("the mobile workbench fills the viewport",async()=>{
    await page.setViewportSize({width:375,height:812});
    assert.equal((await page.getByRole("main").boundingBox())!.width,375);
    await page.setViewportSize({width:1280,height:900});
  });

  await t.test("echo a send before session creation, preserve a rejected draft and reconcile identical sends",async()=>{
    const tab=await context.newPage(),requestCount=requests.length;
    const creation=Promise.withResolvers<void>(),receipt=Promise.withResolvers<void>();
    let id="";
    try{
      await tab.goto(url);
      const input=tab.getByRole("textbox",{name:"任务输入"}),send=tab.getByRole("button",{name:"发送任务",exact:true});
      const content="identical outgoing messages",turns=tab.locator('[data-message-role="user"]').filter({hasText:content});
      await tab.route("**/api/sessions",async route=>{await creation.promise;await route.continue();},{times:1});
      await tab.route("**/api/sessions/*/prompt",async route=>{
        await new Promise(resolve=>setTimeout(resolve,2000));
        await route.fulfill({status:400,json:{error:"fixture rejected the prompt"}});
      },{times:1});
      await tab.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("mock"));
      await input.fill(content);await send.click();
      await turns.getByText("发送中…",{exact:true}).waitFor();
      assert.equal((await input.innerText()).trim(),"");
      await tab.keyboard.type("second before creation");await input.press("Enter");
      const secondTurn=tab.locator('[data-message-role="user"]').filter({hasText:"second before creation"});
      await secondTurn.getByText("等待发送",{exact:true}).waitFor();
      await tab.keyboard.type("new ");
      const submitted=tab.waitForRequest("**/api/sessions/*/prompt");
      creation.resolve();const originalId=(await submitted).postDataJSON().clientId;
      await tab.keyboard.type("draft");
      await turns.getByText("发送失败",{exact:true}).waitFor();
      await secondTurn.getByText("回答已收到",{exact:true}).waitFor();
      assert.equal(await input.innerText(),"new draft");
      assert.equal(await input.evaluate(el=>el===document.activeElement),true);
      id=new URL(tab.url()).searchParams.get("sessionId")!;
      await tab.route("**/api/sessions/*/prompt",async route=>{
        const response=await route.fetch();await receipt.promise;await new Promise(resolve=>setTimeout(resolve,2000));await route.fulfill({response});
      },{times:1});
      const retryRequest=tab.waitForRequest("**/api/sessions/*/prompt");
      await turns.getByRole("button",{name:"重试"}).click();
      assert.equal((await retryRequest).postDataJSON().clientId,originalId);
      await turns.getByText("回答已收到",{exact:true}).waitFor();
      assert.equal(await turns.count(),1,"the server echo replaces the local message even while the HTTP receipt is held");
      const confirmed=tab.waitForResponse(r=>r.url().endsWith("/prompt")&&r.status()===202);
      receipt.resolve();await input.press("End");await tab.keyboard.type(" continues");
      await confirmed;assert.equal(await input.innerText(),"new draft continues");
      await input.fill(content);await input.press("Enter");
      await turns.nth(1).getByText("回答已收到",{exact:true}).waitFor();
      assert.equal(await turns.count(),2,"separate identical sends remain separate turns");
      await tab.reload();await turns.nth(1).waitFor();assert.equal(await turns.count(),2);
      await tab.setViewportSize({width:360,height:760});
      for(const bar of [tab.getByRole("toolbar",{name:"回复操作"}).last(),tab.locator('[aria-label="会话用量统计"]')]){
        await bar.locator("button").first().waitFor();
        const centers=await bar.locator("button,time").evaluateAll(nodes=>nodes.map(node=>{
          const box=node.getBoundingClientRect();return box.y+box.height/2;
        }));
        assert.ok(Math.max(...centers)-Math.min(...centers)<1,"mobile controls stay on one line");
      }
    }finally{creation.resolve();receipt.resolve();await tab.close();if(id)await request("/sessions/"+id,undefined,"DELETE");requests.length=requestCount;}
  });

  const alternate=join(temp,".alternate");
  await mkdir(join(alternate,".pi"),{recursive:true});await writeFile(join(alternate,".pi","settings.json"),JSON.stringify({defaultProvider:"mock",defaultModel:"plain"}));
  const addWorkspace=page.getByRole("button",{name:"添加工作区",exact:true});
  const dialog=page.getByRole("dialog",{name:"添加工作区",exact:true});
  let picked:string|null=null;
  await page.route("**/api/browse",route=>route.fulfill({json:{path:picked}}));
  await addWorkspace.click();const pathField=dialog.getByLabel("项目路径");
  const defaultPath=await pathField.inputValue();
  assert.equal(defaultPath,join(temp,"desk","workspaces",basename(defaultPath)));
  assert.match(basename(defaultPath),/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  await pathField.fill(join(project,"docs"));await dialog.getByRole("button",{name:"浏览",exact:true}).click();
  await page.route("**/api/browse",route=>route.fulfill({status:400,json:{error:"无法打开系统目录选择器，请直接输入项目路径。"}}),{times:1});
  await dialog.getByRole("button",{name:"浏览",exact:true}).click();
  await dialog.getByRole("alert").filter({hasText:"无法打开系统目录选择器，请直接输入项目路径。"}).waitFor();
  assert.equal(await page.getByRole("dialog").count(),1);
  assert.equal(await pathField.inputValue(),join(project,"docs"));
  await dialog.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(existsSync(defaultPath),false);
  await addWorkspace.click();assert.notEqual(await pathField.inputValue(),defaultPath);
  picked=alternate;await pathField.fill(temp);await dialog.getByRole("button",{name:"浏览",exact:true}).click();
  let releaseAlternate!:()=>void;
  const alternateGate=new Promise<void>(resolve=>releaseAlternate=resolve);
  await page.route("**/api/models?sessionId=*",async route=>{await alternateGate;await route.continue().catch(()=>{});});
  await page.waitForFunction(value=>(document.querySelector("#workspace-path") as HTMLInputElement).value===value,alternate);
  assert.equal(await pathField.inputValue(),alternate);
  await dialog.getByRole("button",{name:"添加工作区",exact:true}).click();await dialog.waitFor({state:"detached"});
  assert.equal((await request("/browse",{desktop:true})).start,alternate);
  const [initialSession]=(await request("/state")).sessions;
  assert.equal(initialSession.title,"新会话");
  assert.equal(await draftSend.isDisabled(),true);await editor.press("Enter");assert.equal((await request("/state")).sessions.length,1);
  releaseAlternate();await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("plain"));await page.unroute("**/api/models?sessionId=*");
  await request("/models/selection",{provider:"mock",models:["mock","plain","limited"]});
  await page.getByRole("button",{name:"定时任务",exact:true}).click();await page.getByRole("button",{name:"新建定时任务"}).click();
  const schedule=page.getByRole("dialog",{name:"定时任务",exact:true}),taskModel=schedule.getByRole("combobox",{name:"任务模型"});
  await taskModel.getByText("plain · mock",{exact:true}).waitFor();
  await schedule.getByRole("combobox",{name:"任务工作区"}).click();await page.getByRole("option",{name:"project",exact:true}).click();
  await taskModel.getByText("mock · mock",{exact:true}).waitFor();await schedule.getByRole("button",{name:"关闭",exact:true}).click();
  assert.match(await page.getByRole("button",{name:"选择模型",exact:true}).innerText(),/plain/);
  await page.getByRole("button",{name:"选择工作区",exact:true}).click();
  await page.getByRole("menuitemradio",{name:"project",exact:true}).click();
  await request(`/sessions/${initialSession.id}`,undefined,"DELETE");
  await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("mock"));
  await editor.fill("");
  const shutdownHook=join(project,".pi","extensions","shutdown.ts");await writeFile(shutdownHook,'export default function(pi){pi.on("session_shutdown",()=>new Promise(()=>{}));}');
  const emptyLoaded=page.waitForResponse(r=>r.request().method()==="GET"&&/\/api\/sessions\/[^/?]+$/.test(r.url())&&r.status()===200);
  await page.getByRole("button",{name:"新建任务",exact:true}).click();await emptyLoaded;await page.getByRole("button",{name:"更多操作：新会话",exact:true}).focus();await page.keyboard.press("Enter");
  const exportItem=page.getByRole("menuitem",{name:"导出会话",exact:true});
  await exportItem.waitFor();assert.equal(await exportItem.isDisabled(),true);
  await page.getByRole("menuitem",{name:"删除会话",exact:true}).click();
  const deletion=page.getByRole("dialog",{name:"删除会话",exact:true});await deletion.getByRole("button",{name:"确认删除",exact:true}).click();await deletion.waitFor({state:"detached",timeout:8000});assert.equal((await request("/state")).sessions.length,0);await unlink(shutdownHook);
  // A draft can configure SDK-supported reasoning without creating an empty session.
  const waitSaved=()=>page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.getAttribute("aria-busy")==="false");
  const openThinking=async()=>{await waitSaved();await page.getByRole("button",{name:"选择模型",exact:true}).click();await page.getByRole("menuitem",{name:/^推理等级/}).click();};
  const chooseModel=async(name:string)=>{await waitSaved();await page.getByRole("button",{name:"选择模型",exact:true}).click();await page.getByRole("menuitem",{name:/^模型(?!设置)/}).click();await page.getByRole("menuitemradio",{name:new RegExp(`^${name}`)}).click();};
  await openThinking();assert.equal(await page.getByRole("menuitemradio",{name:"Minimal",exact:true}).getAttribute("aria-checked"),"true");
  await page.getByRole("menuitemradio",{name:"High",exact:true}).click();
  await chooseModel("plain");await openThinking();assert.equal(await page.getByRole("menuitemradio").count(),1);assert.equal(await page.getByRole("menuitemradio",{name:"Off",exact:true}).getAttribute("aria-checked"),"true");await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  await chooseModel("limited");await openThinking();assert.equal(await page.getByRole("menuitemradio",{name:"High",exact:true}).count(),0);await page.getByRole("menuitemradio",{name:"XHigh",exact:true}).waitFor();await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  await chooseModel("mock");await openThinking();assert.equal(await page.getByRole("menuitemradio",{name:"High",exact:true}).getAttribute("aria-checked"),"true");await page.screenshot({path:join(temp,"new-session-reasoning.png")});await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  assert.equal((await request("/state")).sessions.length,0);
  const rolePicker=page.getByRole("button",{name:"选择角色",exact:true});
  const modePicker=page.getByRole("button",{name:"运行模式",exact:true});
  const manageRoles=async()=>{
    await page.getByRole("button",{name:"设置",exact:true}).click();
    const settings=page.getByRole("dialog",{name:"设置",exact:true});
    await settings.getByRole("navigation",{name:"设置",exact:true}).getByRole("button",{name:"角色管理",exact:true}).click();
    return settings;
  };
  const roleName="代码审查",initialRolePrompt="Conversation role fixture",updatedRolePrompt="Updated conversation role fixture";
  await rolePicker.click();
  const defaultRole=page.getByRole("menuitemradio",{name:"默认角色",exact:true});
  assert.equal(await page.getByRole("menuitemradio",{name:"渗透测试",exact:true}).count(),0);
  assert.equal(await defaultRole.getAttribute("aria-checked"),"true");
  assert.equal(await page.getByRole("menuitem",{name:"管理角色",exact:true}).count(),0);
  await page.keyboard.press("Escape");
  const roleSettings=await manageRoles();
  const settingsNav=roleSettings.getByRole("navigation",{name:"设置",exact:true});
  await settingsNav.getByRole("button",{name:"MCP 管理",exact:true}).click();
  await roleSettings.getByRole("button",{name:"新增 MCP"}).click();
  const mcpEditor=roleSettings.getByRole("region",{name:"MCP 详情"});
  const mcpAction=(name:string)=>mcpEditor.getByRole("button",{name,exact:true}).click();
  const mcpJson=mcpEditor.getByLabel("MCP 配置 JSON");
  await mcpEditor.getByLabel("启动命令").fill("node");
  await mcpEditor.getByLabel("参数",{exact:true}).fill("server.js\npath with spaces");
  await mcpAction("JSON");
  assert.deepEqual(JSON.parse(await mcpJson.inputValue()),{command:"node",args:["server.js","path with spaces"]});
  await mcpJson.fill("{");
  await mcpAction("表单");
  await mcpEditor.getByRole("alert").waitFor();
  assert.equal(await mcpJson.inputValue(),"{");
  const remoteMcp={url:`http://127.0.0.1:${(model.address() as {port:number}).port}/mcp`,headers:{Authorization:"Bearer timing-fixture-secret"},protocol:"auto"};
  await mcpJson.fill(JSON.stringify({mcpServers:{demo:remoteMcp}}));
  await mcpAction("表单");
  assert.equal(await mcpEditor.getByLabel("MCP 名称").inputValue(),"demo");
  assert.equal(await mcpEditor.getByLabel("服务地址").inputValue(),remoteMcp.url);
  await mcpAction("JSON");
  assert.deepEqual(JSON.parse(await mcpJson.inputValue()),remoteMcp);
  await mcpAction("调试 MCP");
  await mcpEditor.getByText(/连接成功/).waitFor();
  await mcpAction("返回列表");
  await page.getByRole("button",{name:"放弃修改",exact:true}).click();
  await roleSettings.getByText("未发现可用的 MCP。").waitFor();
  await settingsNav.getByRole("button",{name:"外观",exact:true}).click();
  assert.equal(await roleSettings.getByRole("combobox",{name:"字体",exact:true}).innerText(),"系统 UI 字体（默认）");
  assert.match(await page.evaluate(()=>getComputedStyle(document.body).fontFamily),/^system-ui/);
  for (const name of ["显示行号","长行自动换行"]) assert.ok(await roleSettings.getByRole("switch",{name}).isChecked());
  await settingsNav.getByRole("button",{name:"Agent 设置",exact:true}).click();
  await roleSettings.getByRole("combobox",{name:"发送消息按键",exact:true}).waitFor();
  assert.equal(await roleSettings.getByRole("heading",{name:"Agent 模式",exact:true}).count(),0);
  assert.equal(await roleSettings.getByRole("heading",{name:/子 Agent/}).count(),0);
  assert.equal(await roleSettings.getByRole("button",{name:"新建角色",exact:true}).count(),0);
  await settingsNav.getByRole("button",{name:"角色管理",exact:true}).click();
  await settingsNav.getByRole("button",{name:"模式管理",exact:true}).click();
  await roleSettings.getByRole("button",{name:/^默认模式/}).click();
  const skillPolicy = roleSettings.getByRole("combobox",{name:"Skills加载范围"});
  assert.match(await skillPolicy.innerText(),/全部可用/);
  await roleSettings.getByRole("button",{name:"返回列表",exact:true}).click();
  await roleSettings.getByRole("button",{name:/^极简模式/}).click();
  assert.match(await skillPolicy.innerText(),/仅加载选中项/);
  await roleSettings.getByRole("button",{name:"返回列表",exact:true}).click();
  await roleSettings.getByRole("button",{name:"新建模式",exact:true}).click();
  await roleSettings.getByRole("textbox",{name:"模式名称"}).fill("文档模式");
  const modePlugin = roleSettings.getByRole("region",{name:"插件",exact:true}).getByRole("checkbox",{name:"request_user_input",exact:true});
  await modePlugin.check();
  await roleSettings.getByRole("button",{name:"保存模式",exact:true}).click();
  const customMode = roleSettings.getByRole("button",{name:/^文档模式/});
  await customMode.click();
  await modePlugin.waitFor();
  assert.equal(await modePlugin.isChecked(),true);
  await roleSettings.getByRole("button",{name:"返回列表",exact:true}).click();
  const modeConfig = (await request("/modes")).find((mode:any)=>mode.name==="文档模式");
  assert.deepEqual(modeConfig.plugins,["builtin:question"]);
  await customMode.hover();
  await customMode.locator("..").getByRole("button",{name:"设为默认",exact:true}).click();
  await customMode.locator("..").getByText("默认",{exact:true}).waitFor();
  assert.equal((await request("/state")).preferences.defaultModeId,modeConfig.id);
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('button[aria-label="运行模式"]')?.textContent?.includes("文档模式"));
  await modePicker.click();
  await page.getByRole("menuitemradio",{name:"默认模式",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('button[aria-label="运行模式"]')?.textContent?.includes("默认模式"));
  await page.getByRole("button",{name:"设置",exact:true}).click();
  await settingsNav.getByRole("button",{name:"角色管理",exact:true}).click();
  const defaultRoleDetails=roleSettings.getByLabel("默认角色",{exact:true});
  await defaultRoleDetails.click();
  const defaultPrompt=roleSettings.getByRole("textbox",{name:"角色提示词",exact:true});
  await defaultPrompt.waitFor();
  const originalDefaultPrompt=await defaultPrompt.inputValue(),customDefaultPrompt="Edited default preamble fixture";
  assert.match(originalDefaultPrompt,/^You are a coding assistant running inside pi/);
  assert.equal(await defaultPrompt.isEditable(),true);
  const restoreDefault=roleSettings.getByRole("button",{name:"恢复默认",exact:true});
  assert.equal(await restoreDefault.isDisabled(),true);
  const promptClasses=await defaultPrompt.getAttribute("class");
  await defaultPrompt.fill(customDefaultPrompt);
  await roleSettings.getByRole("button",{name:"保存修改",exact:true}).click();
  await roleSettings.getByText("已保存角色",{exact:true}).waitFor();
  assert.ok((await request("/state")).preferences.roles.some((role:any)=>role.id==="default"&&role.prompt===customDefaultPrompt));
  await defaultRoleDetails.click();
  await roleSettings.getByRole("button",{name:"新建角色",exact:true}).click();
  const createRole=roleSettings.getByRole("region",{name:"新建角色",exact:true});
  await createRole.getByLabel("角色名称").fill(roleName);
  await createRole.getByLabel("角色提示词").fill(initialRolePrompt);
  await createRole.getByRole("button",{name:"创建角色",exact:true}).click();
  const roleDetails=roleSettings.getByLabel(`展开角色 ${roleName}`,{exact:true});
  await roleDetails.waitFor();
  const makeDefault=roleSettings.getByRole("button",{name:"设为默认",exact:true});
  const deleteRole=roleSettings.getByRole("button",{name:`删除角色 ${roleName}`,exact:true});
  await page.mouse.move(0,0);
  for(const action of [makeDefault,deleteRole])assert.equal(await action.evaluate(el=>getComputedStyle(el).opacity),"0");
  await roleDetails.hover();
  for(const action of [makeDefault,deleteRole])assert.equal(await action.evaluate(el=>getComputedStyle(el).opacity),"1");
  await makeDefault.click();
  await roleDetails.locator("..").getByText("默认",{exact:true}).waitFor();
  assert.equal(await roleDetails.getAttribute("aria-expanded"),"true");
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  assert.match(await rolePicker.innerText(),new RegExp(roleName));
  const otherBrowser=await browser.newPage();
  await otherBrowser.goto(launchUrl);
  await otherBrowser.getByRole("button",{name:"选择角色",exact:true}).filter({hasText:roleName}).waitFor();
  await otherBrowser.getByRole("button",{name:"运行模式",exact:true}).filter({hasText:"文档模式"}).waitFor();
  await otherBrowser.close();
  await rolePicker.click();await defaultRole.click();
  assert.match(await rolePicker.innerText(),/默认/);
  await page.setViewportSize({width:375,height:812});
  assert.ok((await rolePicker.boundingBox())!.x>(await modePicker.boundingBox())!.x);
  await rolePicker.click();await page.getByRole("menuitemradio",{name:roleName,exact:true}).click();
  assert.match(await rolePicker.innerText(),new RegExp(roleName));
  await page.setViewportSize({width:1280,height:900});
  const commandPicker=page.getByRole("listbox",{name:"指令搜索结果"});
  await editor.fill("/");
  await commandPicker.waitFor();
  await commandPicker.getByRole("option",{name:/设置目标/}).waitFor();
  const projectPrompts=`/resources/${workspace.id}?scope=project`;
  await request(projectPrompts,{operation:"save",path:"prompts/draft-test.md",text:"Draft fixture"});
  const draftCommand=commandPicker.getByRole("option",{name:/\/draft-test/});
  await draftCommand.waitFor();
  await request(projectPrompts,{operation:"delete",path:"prompts/draft-test.md"});
  await draftCommand.waitFor({state:"detached"});
  await editor.press("Escape");assert.equal(await commandPicker.count(),0);assert.equal((await editor.innerText()).trim(),"/");
  const invalid=await authenticatedFetch(url+"/api/sessions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({workspaceId:workspace.id,mode:"minimal",model:"mock/plain",thinking:"high"})});assert.equal(invalid.status,400);assert.equal((await request("/state")).sessions.length,0);
  await editor.fill("new-session-fixture");const created=page.waitForResponse(response=>response.url().endsWith("/api/sessions")&&response.request().method()==="POST");await page.getByRole("button",{name:"发送任务",exact:true}).click();const session=await(await created).json();
  await page.getByRole("button",{name:"停止运行及所有子任务",exact:true}).waitFor({state:"detached"});await page.getByText("回答已收到",{exact:true}).waitFor();
  const {record:exportRecord}=await request(`/sessions/${session.id}`);
  assert.equal(exportRecord.roleId,roleName);
  assert.equal(exportRecord.mode,"standard");
  const conversation=page.getByRole("complementary",{name:"会话导航"}).getByTitle(exportRecord.title,{exact:true});
  await conversation.click({button:"right"});
  const [download]=await Promise.all([page.waitForEvent("download"),exportItem.click()]);
  assert.equal(download.suggestedFilename(),basename(exportRecord.sessionPath));
  assert.deepEqual(await readFile((await download.path())!),await readFile(exportRecord.sessionPath));
  assert.equal(session.thinking,"high");assert.equal((await request(`/sessions/${session.id}`)).thinking,"high");assert.equal(requests[0].reasoning_effort,"high");
  const modelPrompt=(index:number)=>JSON.stringify(requests[index].messages.filter((message:any)=>["system","developer"].includes(message.role)));
  const initialSystem=requests[0].messages.find((message:any)=>["system","developer"].includes(message.role)).content;
  assert.ok(initialSystem.startsWith(initialRolePrompt+"\n\n<tools>"));
  for(const section of ["<rules>","<docs>","<project_context>","Project instructions fixture","<skills>","<cwd>"])assert.ok(initialSystem.includes(section),section);
  assert.doesNotMatch(initialSystem,/<addendum>|You are a coding assistant running inside pi/);
  assert.ok((await request(`/sessions/${session.id}`)).systemPrompt.startsWith(initialRolePrompt+"\n\n<tools>"));
  await page.reload();await editor.waitFor();await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("High"));
  assert.match(await rolePicker.innerText(),new RegExp(roleName));
  await manageRoles();await roleDetails.click();
  const editRole=roleSettings.getByRole("form",{name:`编辑角色 ${roleName}`,exact:true});
  assert.equal(await editRole.getByLabel("角色提示词").getAttribute("class"),promptClasses);
  await editRole.getByLabel("角色提示词").fill(updatedRolePrompt);
  await defaultRoleDetails.click();
  const discardRole=page.getByRole("dialog",{name:"放弃未保存的修改？",exact:true});
  await discardRole.getByRole("button",{name:"继续编辑",exact:true}).click();
  assert.equal(await editRole.getByLabel("角色提示词").inputValue(),updatedRolePrompt);
  await editRole.getByRole("button",{name:"保存修改",exact:true}).click();
  await roleDetails.getByText(updatedRolePrompt,{exact:true}).waitFor();
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  await rolePicker.click();await defaultRole.click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="选择角色"]')?.textContent?.includes("默认"));
  assert.ok((await request(`/sessions/${session.id}`)).systemPrompt.startsWith(customDefaultPrompt));
  await request(`/sessions/${session.id}/prompt?wait=1`,{text:"Check the edited default role"});
  assert.ok(modelPrompt(requests.length-1).includes(customDefaultPrompt));
  await manageRoles();await defaultRoleDetails.click();
  assert.equal(await defaultPrompt.inputValue(),customDefaultPrompt);
  await restoreDefault.click();
  await roleSettings.getByText("已恢复默认提示词",{exact:true}).waitFor();
  assert.equal(await defaultPrompt.inputValue(),originalDefaultPrompt);
  assert.ok(!(await request("/state")).preferences.roles.some((role:any)=>role.id==="default"));
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  assert.match((await request(`/sessions/${session.id}`)).systemPrompt,/^You are a coding assistant running inside pi/);
  await rolePicker.click();await page.getByRole("menuitemradio",{name:roleName,exact:true}).click();
  await page.waitForFunction(name=>document.querySelector('[aria-label="选择角色"]')?.textContent?.includes(name),roleName);
  // Configuration changes must reach the composer without sending a message.
  await page.getByRole("button",{name:"选择模型",exact:true}).click();await page.getByRole("menuitem",{name:/^推理等级/}).click();
  await page.getByRole("menuitemradio",{name:"Low",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("Low"));
  assert.equal((await request(`/sessions/${session.id}`)).thinking,"low");
  // Switching updates capabilities without any prompt; the previous snapshot must not supply the old list.
  const countBefore=requests.length;let releaseModel!:()=>void;const modelGate=new Promise<void>(resolve=>releaseModel=resolve);t.after(()=>releaseModel());
  await page.route(`**/api/sessions/${session.id}{,?*}`,async route=>{if(route.request().method()==="PATCH"&&route.request().postDataJSON().model)await modelGate;await route.continue();});
  await chooseModel("plain");await page.getByRole("button",{name:"选择模型",exact:true}).click();
  assert.match(await page.getByRole("menuitem",{name:"推理等级",exact:true}).innerText(),/Off/);assert.match(await page.getByRole("menuitem",{name:"推理等级",exact:true}).innerText(),/保存中/);
  await page.getByRole("menuitem",{name:"推理等级",exact:true}).click();assert.equal(await page.getByRole("menuitemradio").count(),1);assert.equal(await page.getByRole("menuitemradio",{name:"Off",exact:true}).isDisabled(),true);await page.keyboard.press("Escape");await page.keyboard.press("Escape");releaseModel();await waitSaved();
  await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("plain"));
  await openThinking();assert.equal(await page.getByRole("menuitemradio").count(),1);await page.getByRole("menuitemradio",{name:"Off",exact:true}).waitFor();await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  await page.unroute(`**/api/sessions/${session.id}{,?*}`);await chooseModel("limited");await openThinking();assert.equal(await page.getByRole("menuitemradio",{name:"High",exact:true}).count(),0);await page.getByRole("menuitemradio",{name:"XHigh",exact:true}).waitFor();await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  await chooseModel("mock");await openThinking();await page.getByRole("menuitemradio",{name:"High",exact:true}).click();assert.equal(requests.length,countBefore,"capability changes never require a prompt");
  await waitSaved();await page.route(`**/api/sessions/${session.id}?configuration=1`,route=>route.fulfill({status:400,json:{error:"save rejected fixture"}}));
  await openThinking();await page.getByRole("menuitemradio",{name:"Low",exact:true}).click();await waitSaved();await openThinking();assert.equal(await page.getByRole("menuitemradio",{name:"High",exact:true}).getAttribute("aria-checked"),"true");await page.keyboard.press("Escape");await page.keyboard.press("Escape");await page.unroute(`**/api/sessions/${session.id}?configuration=1`);
  // A temporarily incomplete snapshot falls back to the SDK model catalog.
  await page.route(`**/api/sessions/${session.id}{,?*}`,async route=>{if(route.request().method()!=="GET"){await route.continue();return;}const response=await route.fetch();await route.fulfill({response,json:{...await response.json(),thinkingLevels:[]}});});
  const capabilities=page.waitForResponse(r=>r.url().includes("/api/models")&&r.status()===200);await page.reload();await capabilities;
  await openThinking();await page.getByRole("menuitemradio",{name:"High",exact:true}).waitFor();await page.getByRole("menuitemradio",{name:"Low",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("Low"));await page.unroute(`**/api/sessions/${session.id}{,?*}`);
  // Hold an actual provider request while selecting settings for its automatic tool continuation.
  await request(`/sessions/${session.id}`,{thinking:"high"},"PATCH");const beforeSwitch=requests.length;
  await request(`/sessions/${session.id}/prompt`,{text:"live-switch"});await switchStarted;
  await rolePicker.and(page.locator(":disabled")).waitFor();
  assert.match(modelPrompt(beforeSwitch),/Updated conversation role fixture/);
  await request(`/roles/${session.roleId}`,{name:roleName,prompt:"Next-turn role fixture"},"PATCH");
  await chooseModel("limited");await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("limited"));
  await openThinking();await page.getByRole("menuitemradio",{name:"Low",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]')?.textContent?.includes("Low"));
  assert.equal((await request(`/sessions/${session.id}`)).record.status,"running");assert.equal(requests[beforeSwitch].model,"mock");assert.equal(requests[beforeSwitch].reasoning_effort,"high");
  const modeChange=await authenticatedFetch(url+`/api/sessions/${session.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({mode:session.mode==="standard"?"minimal":"standard"})});assert.equal(modeChange.status,400);
  releaseSwitch();await page.getByRole("button",{name:"停止运行及所有子任务",exact:true}).waitFor({state:"detached"});
  assert.equal(requests[beforeSwitch+1].model,"limited");assert.equal(requests[beforeSwitch+1].reasoning_effort,"low");assert.equal(requests[beforeSwitch].reasoning_effort,"high");
  assert.match(modelPrompt(beforeSwitch+1),/Updated conversation role fixture/);
  assert.doesNotMatch(modelPrompt(beforeSwitch+1),/Next-turn role fixture/);
  await request(`/sessions/${session.id}`,{model:"mock/mock",thinking:"low"},"PATCH");
  // Fork persisted messages during a real stream; selecting a fork must leave the parent running.
  const parent=await request(`/sessions/${session.id}`),reply=parent.messages.find((m:any)=>m.role==="assistant"),user=parent.messages.find((m:any)=>m.role==="user");
  await request(`/sessions/${session.id}/prompt`,{text:"live-fork"});
  const paragraph=page.getByText("Streaming paragraph.",{exact:true}).last();await paragraph.waitFor();
  const viewport=await paragraph.evaluateHandle(node=>{let el=node.parentElement!;while(getComputedStyle(el).overflowY!=="auto")el=el.parentElement!;return el;});
  const jump=page.getByRole("button",{name:"回到最新",exact:true});
  await page.waitForFunction(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=1,viewport);
  const height=await viewport.evaluate(el=>{el.scrollTop-=el.clientHeight;return el.clientHeight;});await jump.waitFor();
  await jump.click();
  const bounds=await viewport.asElement()!.boundingBox();await page.mouse.move(bounds!.x+bounds!.width/2,bounds!.y+bounds!.height/2);
  await page.mouse.wheel(0,-250);await jump.waitFor();
  await page.waitForTimeout(250);
  const reading=await viewport.evaluate(el=>el.scrollTop);forkUpdate.resolve();
  await page.getByText("Reading position fixture.",{exact:true}).waitFor();
  assert.deepEqual(await viewport.evaluate(el=>[el.scrollTop,el.clientHeight]),[reading,height],"streaming and the return button preserve the reading viewport");
  const positions=await viewport.evaluateHandle(el=>{const samples:number[]=[];el.addEventListener("scroll",()=>samples.push(el.scrollTop),{signal:AbortSignal.timeout(1500)});return samples;});
  await jump.click();forkReturn.resolve();
  const streamingReply=page.locator("article").filter({hasText:"fork-streaming-fixture"});await streamingReply.waitFor();
  assert.equal(await streamingReply.locator("table").evaluate(el=>getComputedStyle(el).tableLayout),"fixed");
  assert.equal(await streamingReply.locator("pre code").textContent(),"const streamingCode = true;\n");
  await page.waitForFunction(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=1,viewport);
  assert.ok(await positions.evaluate(values=>new Set(values).size>2),"return to latest goes through intermediate scroll positions");
  await page.emulateMedia({reducedMotion:"reduce"});await viewport.asElement()!.hover();await page.mouse.wheel(0,-800);await jump.click();
  assert.ok(await viewport.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=1));await page.emulateMedia({reducedMotion:"no-preference"});
  assert.equal(await streamingReply.locator("xpath=ancestor::details").count(),0,"streamed prose is already in the answer area");
  await streamingReply.scrollIntoViewIfNeeded();
  await page.screenshot({path:join(reviewDir,"streaming-answer.png")});
  assert.match(modelPrompt(requests.length-1),/Next-turn role fixture/);
  assert.equal(await streamingReply.getByRole("toolbar").count(),0,"unfinished replies have no fork action");
  assert.equal((await request(`/sessions/${session.id}`)).messages.at(-1).entryId,undefined);
  const invalidFork=await authenticatedFetch(url+`/api/sessions/${session.id}/fork`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({entryId:"unsaved-entry"})});assert.equal(invalidFork.status,400);
  const source=await readFile(parent.record.sessionPath,"utf8"),branchIds:string[]=[];
  for(const [label,entry] of [["回复操作",reply],["用户消息操作",user]] as const){
    const toolbar=page.getByRole("toolbar",{name:label,exact:true}).first();
    for(const name of ["编辑","删除","从上下文中排除"])assert.equal(await toolbar.getByRole("button",{name,exact:true}).isDisabled(),true);
    assert.equal(await toolbar.getByRole("button",{name:"fork",exact:true}).isEnabled(),true);
    const forkResponse=page.waitForResponse(r=>r.url().endsWith(`/sessions/${session.id}/fork`)&&r.request().method()==="POST");
    await toolbar.getByRole("button",{name:"fork",exact:true}).click();const response=await forkResponse;assert.equal(response.status(),200);const branch=await response.json();branchIds.push(branch.id);
    await page.waitForURL(url=>url.searchParams.get("sessionId")===branch.id);
    assert.equal((await request(`/sessions/${branch.id}`)).messages.at(-1).entryId,entry.entryId,"fork ends at the selected historical message");
    assert.equal((await request(`/sessions/${session.id}`)).record.status,"running");assert.equal(await readFile(parent.record.sessionPath,"utf8"),source,"fork never rewrites the live parent");
    await page.getByTitle(parent.record.title,{exact:true}).click();await streamingReply.waitFor();
  }
  for(const operation of ["edit","delete","exclude"]){const response=await authenticatedFetch(url+`/api/sessions/${session.id}/message`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({entryId:reply.entryId,operation,text:"blocked while running"})});assert.equal(response.status,400);}
  await page.getByRole("button",{name:`更多操作：${parent.record.title}`,exact:true}).focus();await page.keyboard.press("Enter");
  assert.equal(await page.getByRole("menuitem",{name:"分叉会话",exact:true}).isEnabled(),true);
  const latestFork=page.waitForResponse(r=>r.url().endsWith(`/sessions/${session.id}/fork`)&&r.request().method()==="POST");await page.getByRole("menuitem",{name:"分叉会话",exact:true}).click();const latestResponse=await latestFork;assert.equal(latestResponse.status(),200);const latestBranch=await latestResponse.json();branchIds.push(latestBranch.id);
  await page.waitForURL(url=>url.searchParams.get("sessionId")===latestBranch.id);
  assert.ok(!(await request(`/sessions/${latestBranch.id}`)).messages.some((m:any)=>JSON.stringify(m.content).includes("fork-streaming-fixture")));
  const branchFiles=await Promise.all(branchIds.map(async id=>{const snapshot=await request(`/sessions/${id}`);return {path:snapshot.record.sessionPath,text:await readFile(snapshot.record.sessionPath,"utf8")};}));
  assert.equal((await request(`/sessions/${session.id}`)).record.status,"running");releaseFork();
  const forkDeadline=Date.now()+8000;let completed;do{completed=await request(`/sessions/${session.id}`);if(completed.record.status!=="running")break;await new Promise(resolve=>setTimeout(resolve,25));}while(Date.now()<forkDeadline);
  assert.equal(completed.record.status,"idle");assert.ok(JSON.stringify(completed.messages.at(-1).content).includes("fork-streaming-fixture回答已收到"),"the parent completes after switching to a fork");
  for(const branch of branchFiles)assert.equal(await readFile(branch.path,"utf8"),branch.text,"later parent output never enters existing forks");
  assert.equal(new URL(page.url()).searchParams.get("sessionId"),latestBranch.id,"background completion keeps the selected fork");
  await page.goto(url);
  await page.waitForURL(url=>url.searchParams.get("sessionId")===session.id);
  await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  await manageRoles();await roleDetails.hover();await deleteRole.click();
  await page.getByRole("dialog",{name:"删除角色",exact:true}).getByRole("button",{name:"确认删除",exact:true}).click();
  await roleDetails.waitFor({state:"detached"});
  await defaultRoleDetails.waitFor();
  await roleSettings.getByText("默认",{exact:true}).waitFor();
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  assert.match(await rolePicker.innerText(),/默认/);
  const afterRoleDeletion=await request(`/sessions/${session.id}`);
  assert.equal(afterRoleDeletion.record.roleId,undefined);assert.doesNotMatch(afterRoleDeletion.systemPrompt,/role fixture/i);
  // Windows native file drops retain their absolute paths; blob-only pastes get a real cached path.
  const nativePath=join(project,"docs","设计 (草稿) [v1].md").replaceAll("\\","/");
  await page.route("**/api/files/*/attach",async route=>{if(route.request().postDataJSON().clipboard)await route.fulfill({json:{paths:[nativePath]}});else await route.continue();});
  await editor.click();await editor.evaluate(element=>element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:new DataTransfer()})));
  await page.getByRole("button",{name:`预览文件：${nativePath}`,exact:true}).waitFor();
  await new Promise(resolve=>setTimeout(resolve,750));await page.reload();
  const pastedName=editor.getByRole("button",{name:`编辑文件路径：${nativePath}`,exact:true});
  assert.equal(await pastedName.innerText(),nativePath.split("/").at(-1));
  const pathInput=editor.locator("input");
  await pastedName.click();await page.keyboard.type(".bak");
  assert.equal(await pathInput.inputValue(),nativePath+".bak");
  await editor.click({position:{x:2,y:2}});
  assert.equal(await editor.getByRole("button",{name:`编辑文件路径：${nativePath}.bak`,exact:true}).innerText(),"设计 (草稿) [v1].md.bak");
  await editor.press("ControlOrMeta+a");await editor.press("Backspace");await page.unroute("**/api/files/*/attach");
  await page.route("**/api/files/*/attach",async route=>{if(route.request().postDataJSON().clipboard)await route.fulfill({json:{paths:[]}});else await route.continue();});
  const uploaded=page.waitForResponse(response=>response.url().endsWith(`/files/${workspace.id}/attach`)&&response.request().postDataJSON().files);
  await editor.evaluate(element=>{const data=new DataTransfer();data.items.add(new File(["pasted fixture"],"粘贴文件.txt",{type:"text/plain"}));element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));});
  const cached=(await(await uploaded).json()).paths[0];assert.equal(await readFile(cached,"utf8"),"pasted fixture");
  await page.getByRole("button",{name:`预览文件：${cached.replaceAll("\\","/")}`,exact:true}).waitFor();
  await editor.click();await editor.press("ControlOrMeta+a");await editor.press("Backspace");await page.unroute("**/api/files/*/attach");
  const paste=(text:string,type="text/plain")=>editor.evaluate((element,[text,type])=>{
    const data=new DataTransfer();data.setData(type,text);element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
  },[text,type]);
  const plainPath="D:\\项目 目录\\sliver";
  await paste(plainPath);await editor.press("Backspace");await page.keyboard.type("rs");
  assert.equal(await editor.innerText(),plainPath+"s");
  const pathLines=`"${nativePath}"\n~/project/src\n/opt/project\nfile:///tmp/example`;
  await editor.press("ControlOrMeta+a");await paste(pathLines);assert.equal(await editor.innerText(),pathLines);
  assert.equal(await editor.getByRole("button").count(),0);
  await editor.press("ControlOrMeta+a");await editor.press("Backspace");
  await page.setViewportSize({width:375,height:812});
  const longPath=`/project/${"long-folder".repeat(15)}/ARTEX`;
  await paste(`file:///project/sliver\r\nfile://${longPath}`,"text/uri-list");
  const chip=editor.getByRole("button",{name:"编辑文件路径：/project/sliver",exact:true});
  const longLabel=editor.getByRole("button",{name:`编辑文件路径：${longPath}`,exact:true}).locator("span");
  assert.equal(await longLabel.textContent(),"ARTEX");
  assert.equal(await longLabel.locator("..").getAttribute("title"),null);
  await longLabel.hover();
  const pathTip=page.getByRole("tooltip");
  assert.equal(await pathTip.textContent(),longPath);
  assert.ok(await pathTip.evaluate(el=>{const box=el.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&el.scrollWidth<=el.clientWidth;}));
  await page.keyboard.press("Escape");await pathTip.waitFor({state:"detached"});
  await page.setViewportSize({width:1280,height:900});
  await chip.click();await page.keyboard.type("-new");
  await longLabel.click();
  assert.equal(await pathInput.inputValue(),longPath);
  assert.equal(await editor.getByRole("button",{name:"编辑文件路径：/project/sliver-new",exact:true}).innerText(),"sliver-new");
  await pathInput.press("ControlOrMeta+a");await page.keyboard.type("temp");
  assert.equal(await pathInput.inputValue(),"temp");
  await page.keyboard.press("Escape");await longLabel.waitFor();
  await editor.press("ControlOrMeta+z");await chip.waitFor();
  await editor.click();await editor.press("ControlOrMeta+a");await editor.press("Backspace");
  await paste("/todo");
  assert.equal((await editor.innerText()).trim(),"/todo","slash commands remain ordinary text on paste");
  assert.equal(await page.getByRole("button",{name:/^预览文件：/}).count(),0);
  await request(`/sessions/${session.id}`,{draft:""},"PATCH");const reset=page.waitForResponse(response=>response.url().endsWith(`/sessions/${session.id}/composer`));await page.reload();await reset;await editor.waitFor();await editor.fill("Check @app");await options.first().waitFor();assert.equal(await options.count(),2);
  await editor.press("ArrowDown");const path=await options.nth(1).getAttribute("title");await editor.press("Enter");
  await page.getByRole("button",{name:`预览文件：${path}`,exact:true}).waitFor();assert.equal(await picker.count(),0);assert.match(await editor.innerText(),/Check/);
  // A single backspace removes the whole reference; undo restores the node.
  await editor.press("Backspace");await editor.press("Backspace");assert.equal(await page.getByRole("button",{name:`预览文件：${path}`,exact:true}).count(),0);
  await editor.press("ControlOrMeta+z");await page.getByRole("button",{name:`预览文件：${path}`,exact:true}).waitFor();
  await page.getByRole("button",{name:`移除文件引用：${path}`,exact:true}).click();assert.equal(await page.getByRole("button",{name:`预览文件：${path}`,exact:true}).count(),0);
  await page.getByRole("button",{name:"添加文件或调用指令",exact:true}).click();await page.getByRole("menuitem",{name:"引用项目文件",exact:true}).click();await options.first().waitFor();
  const special="docs/设计 (草稿) [v1].md";
  const specialSearch=page.waitForResponse(response=>new URL(response.url()).searchParams.get("search")==="设计"&&response.ok());
  await page.keyboard.insertText("设计");assert.equal((await (await specialSearch).json()).matches.length,1);
  await picker.getByTitle(special,{exact:true}).waitFor();assert.equal(await options.count(),1);await editor.press("Tab");
  await page.getByRole("button",{name:`预览文件：${special}`,exact:true}).waitFor();
  await new Promise(resolve=>setTimeout(resolve,750));const saved=await request(`/sessions/${session.id}/composer`);assert.ok(saved.text.includes("docs/%E8%AE%BE%E8%AE%A1%20%28"));assert.match(saved.text,/\[@设计/);
  await request(`/sessions/${session.id}`,{title:"File reference draft"},"PATCH");const second=await request("/sessions",{workspaceId:workspace.id,mode:"minimal"});await request(`/sessions/${second.id}`,{title:"Empty draft"},"PATCH");
  const sidebar=page.getByRole("region",{name:"工作区会话"}),switched=page.waitForResponse(response=>response.url().endsWith(`/sessions/${second.id}/composer`));
  await sidebar.getByRole("button",{name:/^Empty draft/}).click();await switched;
  await page.getByRole("button",{name:`预览文件：${special}`,exact:true}).waitFor({state:"detached"});
  assert.equal((await editor.innerText()).trim(),"");await editor.press("ControlOrMeta+z");assert.equal((await editor.innerText()).trim(),"");
  await sidebar.getByRole("button",{name:/^File reference draft/}).click();await page.getByRole("button",{name:`预览文件：${special}`,exact:true}).waitFor();
  await page.reload();await page.getByRole("button",{name:`预览文件：${special}`,exact:true}).waitFor();
  await page.getByRole("button",{name:"添加文件或调用指令",exact:true}).click();await page.getByRole("menuitem",{name:"引用项目文件",exact:true}).click();await picker.waitFor();
  const emptySearch=page.waitForResponse(response=>new URL(response.url()).searchParams.get("search")==="does-not-exist"&&response.ok());
  await page.keyboard.insertText("does-not-exist");assert.deepEqual((await (await emptySearch).json()).matches,[]);
  await picker.getByText("未找到匹配文件，试试文件名或路径。",{exact:true}).waitFor();
  await page.evaluate(()=>localStorage.setItem("pi-desk.enter","ctrl-enter"));await editor.press("Enter");assert.equal(await picker.count(),0,"no-match Enter follows the configured newline shortcut");await page.evaluate(()=>localStorage.removeItem("pi-desk.enter"));
  await editor.fill("test@example.com");await new Promise(resolve=>setTimeout(resolve,200));assert.equal(await picker.count(),0);
  await page.route("**/api/files/*?search=*",route=>route.fulfill({status:503,contentType:"application/json",body:'{"error":"fixture unavailable"}'}));
  await editor.fill("@failure");await page.getByRole("alert").filter({hasText:"无法搜索：fixture unavailable"}).waitFor();await editor.press("Escape");await page.unroute("**/api/files/*?search=*");
  await editor.fill("@app");await options.first().waitFor();await editor.dispatchEvent("compositionstart");await editor.dispatchEvent("compositionend");await editor.press("Enter");assert.equal(await picker.count(),1);await editor.press("Enter");assert.equal(await picker.count(),0);
  await page.route("**/api/sessions/*/prompt",route=>route.fulfill({status:202,contentType:"application/json",body:'{"accepted":true}'}));
  const [sent]=await Promise.all([page.waitForRequest("**/api/sessions/*/prompt"),page.getByRole("button",{name:"发送任务",exact:true}).click()]);
  assert.match(sent.postDataJSON().text,/\[@app\.tsx\]\((docs|src)\/app\.tsx\)/);await page.unroute("**/api/sessions/*/prompt");
  // Real SDK tool execution waits for choice/free-text responses and cancels on stop.
  const interactive=await request("/sessions",{workspaceId:workspace.id,mode:"standard"});
  await request(`/sessions/${interactive.id}`,{title:"Question fixture"},"PATCH");await page.reload();
  const loaded=page.waitForResponse(response=>response.url().endsWith(`/sessions/${interactive.id}/composer`));await page.getByRole("region",{name:"工作区会话"}).getByRole("button",{name:/^Question fixture/}).click();await loaded;
  await page.getByRole("button",{name:"设置",exact:true}).click();
  await settingsNav.getByRole("button",{name:"提示词管理"}).click();
  await roleSettings.getByRole("button",{name:"新建prompt"}).click();
  await roleSettings.getByLabel("prompt保存位置").click();
  await page.getByRole("option",{name:"用户 ~/.pi/agent"}).click();
  const promptName=roleSettings.getByLabel("提示词名称"),createPrompt=roleSettings.getByRole("button",{name:"创建资源"});
  await promptName.fill("../test");
  assert.ok(await createPrompt.isDisabled());
  await promptName.fill("test");
  await roleSettings.getByLabel("prompt源码").fill("Expand fixture $ARGUMENTS");
  await createPrompt.click();
  await roleSettings.getByText("已保存",{exact:true}).waitFor();
  assert.equal(await readFile(join(agent,"prompts","test.md"),"utf8"),"Expand fixture $ARGUMENTS");
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  await editor.fill("/test");
  await commandPicker.getByRole("option",{name:/\/test/}).click();
  await editor.pressSequentially("live");
  await page.getByRole("button",{name:"发送任务",exact:true}).click();
  await page.getByText("回答已收到",{exact:true}).waitFor();
  assert.ok(requests.some(request=>JSON.stringify(request.messages.at(-1)).includes("Expand fixture live")));
  assert.ok((await request(`/sessions/${interactive.id}`)).messages.some((message:any)=>message.role==="user" && JSON.stringify(message.content).includes("Expand fixture live")));
  const lines=['请保留 "原文" 和 $1。','  第二行有缩进。'];
  await request(`/resources/${workspace.id}?scope=user`,{operation:"save",path:"prompts/test.md",text:"Template fixture.",overwrite:true});
  await editor.fill("/test");
  await commandPicker.getByRole("option",{name:/\/test/}).click();
  await page.keyboard.insertText(lines[0]);
  await editor.press("Shift+Enter");
  await page.keyboard.insertText(lines[1]);
  await page.getByRole("button",{name:"发送任务",exact:true}).click();
  await page.getByText("回答已收到",{exact:true}).nth(1).waitFor();
  const expected="Template fixture.\n\n"+lines.join("\n");
  const received=requests.at(-1).messages.at(-1).content;
  assert.equal(typeof received==="string"?received:received[0].text,expected);
  const savedPrompt=(await request(`/sessions/${interactive.id}`)).messages.filter((message:any)=>message.role==="user").at(-1);
  assert.equal(savedPrompt.content[0].text,expected);
  await editor.fill("/");
  const goal=commandPicker.getByRole("option",{name:/设置目标/});
  await goal.waitFor();
  for (const command of ["/slash-template","/skill:slash-skill","/slash-extension"]) await commandPicker.getByRole("option",{name:new RegExp(command)}).waitFor();
  await editor.pressSequentially("go");
  await editor.press("Tab");
  const removeGoal=editor.getByRole("button",{name:"移除指令 /goal"});
  await removeGoal.waitFor();
  assert.equal(await commandPicker.count(),0);
  await editor.pressSequentially("fixture objective");
  await page.waitForFunction(()=>document.querySelector('[aria-label="任务输入"]')?.textContent?.includes("fixture objective"));
  await removeGoal.click();assert.equal((await editor.innerText()).trim(),"fixture objective");
  await editor.fill("/goal keep this");
  await removeGoal.waitFor();
  await page.waitForFunction(()=>document.querySelector('[aria-label="任务输入"]')?.textContent?.endsWith("keep this"));
  await editor.fill("/usr/bin");assert.equal(await commandPicker.count(),0);
  await editor.fill("Inspect /goal");assert.equal(await commandPicker.count(),0);
  const card=page.getByRole("form",{name:"助手提问"}),answer=page.getByRole("textbox",{name:"提问回答"});
  const toolRows=page.getByRole("tabpanel",{name:"对话",exact:true}).locator("details").filter({has:page.locator(":scope > summary > code",{hasText:"request_user_input"})});
  for(const scenario of ["choice","text","cancel","stop","delegate"]){
    await editor.fill(`question-${scenario}`);await page.getByRole("button",{name:"发送任务",exact:true}).click();
    if(scenario==="delegate"){
      await page.getByRole("button",{name:/查看子任务：.*正在检查子任务/}).first().waitFor();
      releaseChild();
    }
    await card.waitFor();
    if(scenario==="choice"){
      const globalPrompts=`/resources/${workspace.id}?scope=user`;
      await request(globalPrompts,{operation:"save",path:"prompts/test.md",text:"Updated while waiting",overwrite:true});
      const duringQuestion=await request(`/sessions/${interactive.id}`);
      assert.equal(duringQuestion.record.status,"running");
      assert.equal(duringQuestion.resources.prompts.find((p:any)=>p.name==="test")?.description,"Updated while waiting");
      await request(projectPrompts,{operation:"save",path:"prompts/test.md",text:"Project override"});
      const currentTest=async()=>(await request(`/sessions/${interactive.id}`)).resources.prompts.find((p:any)=>p.name==="test");
      assert.equal((await currentTest())?.description,"Project override");
      await request(projectPrompts,{operation:"delete",path:"prompts/test.md"});
      assert.equal((await currentTest())?.description,"Updated while waiting");
      await request(globalPrompts,{operation:"delete",path:"prompts/test.md"});
      assert.equal(await currentTest(),undefined);
      for (const [width,height] of [[1280,900],[375,812]]) {
        await page.setViewportSize({width,height});
        const bounds=await card.boundingBox(),composer=await editor.boundingBox();
        assert.ok(bounds&&composer&&bounds.x>=0&&bounds.x+bounds.width<=width);
        assert.deepEqual([bounds.x,bounds.width],[composer.x,composer.width],"question card aligns with the message input");
        assert.equal(await answer.count(),0);
        await page.screenshot({path:join(temp,width===375?"question-mobile.png":"question-desktop.png")});
      }
      await page.setViewportSize({width:1280,height:900});
      await page.reload();await card.waitFor();await toolRows.waitFor();assert.equal(await toolRows.count(),1);
      assert.match(await toolRows.locator("summary").innerText(),/执行中/);assert.match(await toolRows.innerText(),/调用参数/);
      const runningRow=await toolRows.elementHandle();
      const preamble=page.getByText("准备询问实现方式。",{exact:true}).first();
      await preamble.waitFor();
      assert.ok(await preamble.evaluate((el,tool)=>Boolean(el.compareDocumentPosition(tool!)&Node.DOCUMENT_POSITION_FOLLOWING),runningRow),"the tool follows the earlier streamed text");
      await card.getByRole("button",{name:"最小修改",exact:true}).click();
      await page.waitForFunction(row=>row?.querySelector("summary")?.textContent?.includes("完成"),runningRow);
      assert.equal(await toolRows.count(),1,"completion updates the existing tool row without adding a result row");
      assert.equal(await runningRow!.evaluate(row=>row.isConnected),true,"the running tool row stays mounted");
      await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
      const turn=page.locator('[data-message-role="user"]').filter({hasText:"question-choice"});
      const toggle=turn.getByRole("button",{name:/已完成.*展开或收起执行过程/});
      const finalReply=turn.getByText("回答已收到",{exact:true});
      await toggle.waitFor();await finalReply.waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"),"false");
      assert.ok(await preamble.isHidden() && await toolRows.isHidden());
      await toggle.click();await preamble.waitFor();
      await toolRows.locator("summary").click();assert.match(await toolRows.innerText(),/调用参数[\s\S]*执行结果[\s\S]*最小修改/);
      await page.screenshot({path:join(temp,"tool-call-completed.png")});
      await toggle.click();await preamble.waitFor({state:"hidden"});await finalReply.waitFor();
      await page.reload();await toggle.waitFor();await finalReply.waitFor();
      assert.ok(await preamble.isHidden() && await toolRows.isHidden());
      assert.equal(await toolRows.count(),0,"closed history defers the tool components");
      await toggle.click();await preamble.waitFor();
      await toolRows.waitFor();assert.equal(await toolRows.count(),1);assert.match(await toolRows.locator("summary").innerText(),/完成/);
      await toolRows.locator("summary").click();await toggle.click();await toggle.click();
      assert.ok(await toolRows.evaluate(row=>(row as HTMLDetailsElement).open),"reopening preserves the expanded tool");
    }
    else if(scenario==="delegate"){
      const pending=page.getByRole("region",{name:"待回复",exact:true});
      await pending.getByRole("button",{name:/请选择实现方式/}).waitFor();
      await page.getByRole("button",{name:/^任务中心/}).click();
      const center=page.getByRole("region",{name:"任务中心"});
      await center.getByRole("button",{name:/^待处理/}).click();
      await center.getByRole("searchbox").fill("请选择实现方式");
      await center.getByRole("button",{name:/请选择实现方式/}).click();
      await card.locator("h3:focus").waitFor();
      await page.getByRole("region",{name:"工作区会话"}).getByTitle("new-session-fixture · 分支",{exact:true}).first().click();
      await card.waitFor({state:"detached"});
      await pending.getByRole("button",{name:/请选择实现方式/}).click();
      await card.locator("h3:focus").waitFor();
      await page.keyboard.press("Control+Alt+a");await card.locator("button:focus").waitFor();
      await card.getByRole("button",{name:"自定义回答",exact:true}).click();
      assert.ok(await answer.evaluate(el=>el===document.activeElement));
      await answer.fill("分两步完成");await answer.press("Enter");
      await pending.waitFor({state:"detached"});
    }
    else if(scenario==="text"){await answer.fill("使用现有组件");await answer.press("Enter");}
    else if(scenario==="cancel")await card.getByRole("button",{name:"取消提问",exact:true}).click();
    else await page.getByRole("button",{name:"停止运行及所有子任务",exact:true}).click();
    await card.waitFor({state:"detached"});await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  }
  for (const expected of ["最小修改","分两步完成","使用现有组件","cancelled"]) assert.ok(answers.some(answer=>answer.includes(expected)));
  const grandchild=(await request("/state")).sessions.find((r:any)=>r.depth===2);
  assert.ok(grandchild,"grandchild questions are answered from the root composer");
  const untrackedChildPath=join(agent,"sessions","untracked-subagent.jsonl");
  await copyFile(grandchild.sessionPath,untrackedChildPath);
  const rediscovered=await request("/discover",{});
  assert.ok(!rediscovered.sessions.some((record:any)=>record.sessionPath===untrackedChildPath),"native discovery must not import a child as a top-level conversation");
  await unlink(untrackedChildPath);
  assert.equal(await sidebar.getByTitle(grandchild.title,{exact:true}).count(),0);
  const childPage=await context.newPage();
  try {
    await childPage.goto(`${url}/?sessionId=${grandchild.id}`);
    await childPage.getByRole("complementary",{name:"子 Agent 对话"}).getByText("回答已收到",{exact:true}).waitFor();
  } finally { await childPage.close(); }
  const plugins=await request(`/plugins/${workspace.id}`);assert.ok(plugins.some((plugin:any)=>plugin.id==="builtin:question"&&plugin.enabled));
  await request(`/plugins/${workspace.id}`,{id:"builtin:question",enabled:false});assert.ok(!(await request(`/sessions/${interactive.id}`)).tools.includes("request_user_input"));
  await request(`/plugins/${workspace.id}`,{id:"builtin:question",enabled:true});assert.ok((await request(`/sessions/${interactive.id}`)).tools.includes("request_user_input"));
  // Only the last failure is shown, with its original actions. All attempts remain in the trace.
  const {SessionManager}=await import("@earendil-works/pi-coding-agent"),retryHistory=SessionManager.create(project,join(agent,"sessions"));
  let retryTime=Date.now()-1000;
  const firstRetryUser=retryHistory.appendMessage({role:"user",content:"Repeated connection errors",timestamp:++retryTime});retryHistory.appendSessionInfo("Repeated connection errors");
  const appendFailures=(count:number,errorMessage="Connection error.",excludeAll=false,content:any[]=[])=>{let id="";for(let i=0;i<count;i++){id=retryHistory.appendMessage({role:"assistant",api:"openai-completions",provider:"mock",model:"mock",stopReason:"error",usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},content,errorMessage,timestamp:++retryTime});if(excludeAll||i<count-1)retryHistory.appendContextEdit(id,null);}return id;};
  const lastFailure=appendFailures(4);
  const baseReply=(retryHistory.getEntry(lastFailure) as any).message,thinking={type:"thinking",thinking:"Retry reasoning fixture"};
  const nextRetryUser=retryHistory.appendMessage({role:"user",content:"Separate retry round",timestamp:++retryTime});retryHistory.appendContextEdit(nextRetryUser,null);
  const streamError="Anthropic stream ended without a stop reason";appendFailures(1,streamError,true);
  const lengthReply=retryHistory.appendMessage({...baseReply,stopReason:"length",errorMessage:undefined,content:[thinking],timestamp:++retryTime});retryHistory.appendContextEdit(lengthReply,null);
  const excludedFailure=appendFailures(1,"Connection error.: Client network socket disconnected before secure TLS connection was established (ECONNRESET)",true);
  const interruptedUser=retryHistory.appendMessage({role:"user",content:"Interrupted retries",timestamp:++retryTime});appendFailures(2,"Connection error.",true);
  appendFailures(1,"Connection error.",false,[{type:"toolCall",id:"retry-read",name:"read",arguments:{path:"src/app.tsx"}}]);
  retryHistory.appendMessage({role:"toolResult",toolCallId:"retry-read",toolName:"read",content:[{type:"text",text:"retry tool result"}],isError:false,timestamp:++retryTime});
  appendFailures(2,"Connection error.",true);appendFailures(1,"Request timeout.");appendFailures(1,"Connection error.",false,[{type:"text",text:"Partial answer before failure"}]);appendFailures(1);
  retryHistory.appendCompaction("**Retry compaction boundary**",interruptedUser,1000);appendFailures(1);
  const recoveredUser=retryHistory.appendMessage({role:"user",content:"Recovered retry round",timestamp:++retryTime});
  appendFailures(1,"Connection error.",true);appendFailures(1,"429 Too Many Requests");
  appendFailures(1,"Gateway timeout",true,[{type:"text",text:"Partial reply before retry"}]);
  retryHistory.appendMessage({...baseReply,stopReason:"stop",errorMessage:undefined,content:[{type:"text",text:"Before reasoning"},thinking,{type:"text",text:"Retry recovered successfully"}],timestamp:++retryTime});
  const failedAgainUser=retryHistory.appendMessage({role:"user",content:"Later failed retry round",timestamp:++retryTime});appendFailures(2);
  const retryPath=retryHistory.getSessionFile()!,retryBytes=await readFile(retryPath,"utf8"),discovered=await request("/discover",{});
  assert.equal(discovered.sessions.find((record:any)=>record.id===retryHistory.getSessionId())?.workspaceId,workspace.id);
  await page.getByTitle("Repeated connection errors",{exact:true}).click();
  const retryConversation=page.getByRole("tabpanel",{name:"对话",exact:true}),firstRetryTurn=retryConversation.locator(`[data-message-id="${firstRetryUser}"]`);
  await firstRetryTurn.getByText("Connection error.",{exact:true}).waitFor();
  const summary=retryConversation.locator('[data-message-role="compactionSummary"]');
  assert.match(await summary.textContent()||"",/\*\*Retry compaction boundary\*\*/);
  await summary.locator("summary").click();
  await summary.locator("strong").filter({hasText:"Retry compaction boundary"}).waitFor();
  await summary.locator("summary").click();
  assert.equal(await firstRetryTurn.locator("article").count(),2);assert.equal(await firstRetryTurn.getByText("已从上下文排除",{exact:true}).count(),0,"the final attempt keeps its context state");
  const excludedTurn=retryConversation.locator(`[data-message-id="${nextRetryUser}"]`);
  const connectionFailure=excludedTurn.locator("article").filter({hasText:"ECONNRESET"});await connectionFailure.waitFor();
  await excludedTurn.getByLabel(/展开或收起执行过程/).click();
  assert.equal(await excludedTurn.getByText(streamError,{exact:true}).count(),0);await excludedTurn.getByText("思考过程",{exact:true}).waitFor();
  assert.equal(await excludedTurn.getByText("已从上下文排除",{exact:true}).count(),0,"native exclusions do not label user messages, stream errors or thinking-only replies");
  const interrupted=retryConversation.locator(`[data-message-id="${interruptedUser}"]`);await interrupted.getByLabel(/展开或收起执行过程/).click();
  assert.equal(await interrupted.getByText("Connection error.",{exact:true}).count(),1);
  assert.equal(await interrupted.getByText("Request timeout.",{exact:true}).count(),0);
  await interrupted.getByText("read",{exact:true}).waitFor();await interrupted.getByText("Partial answer before failure",{exact:true}).waitFor();
  const recoveredTurn=retryConversation.locator(`[data-message-id="${recoveredUser}"]`),pastErrors=recoveredTurn.getByText(/Connection error\.|429 Too Many Requests|Gateway timeout/);
  await recoveredTurn.getByText("Retry recovered successfully",{exact:true}).waitFor();
  await recoveredTurn.getByLabel(/展开或收起执行过程/).click();
  assert.equal(await pastErrors.count(),0);
  assert.match(await recoveredTurn.innerText(),/Partial reply before retry[\s\S]*Before reasoning[\s\S]*思考过程[\s\S]*Retry recovered successfully/);
  await retryConversation.locator(`[data-message-id="${failedAgainUser}"]`).getByText("Connection error.",{exact:true}).waitFor();
  const retryFork=page.waitForResponse(r=>r.url().endsWith(`/sessions/${retryHistory.getSessionId()}/fork`));await firstRetryTurn.getByRole("button",{name:"fork",exact:true}).last().click();const retryBranch=await(await retryFork).json();
  assert.equal((await request(`/sessions/${retryBranch.id}`)).messages.at(-1).entryId,lastFailure,"merged actions target the final failed attempt");
  await page.getByTitle("Repeated connection errors",{exact:true}).click();
  for(const turn of [firstRetryTurn,recoveredTurn]){
    await turn.getByRole("toolbar",{name:"回复操作"}).getByRole("button",{name:"从上下文中排除",exact:true}).click();
    await page.getByRole("dialog",{name:"从上下文中排除",exact:true}).getByRole("button",{name:"确认排除",exact:true}).click();
    await turn.getByText("已从上下文排除",{exact:true}).waitFor();
  }
  await page.reload();await firstRetryTurn.getByText("已从上下文排除",{exact:true}).waitFor();await recoveredTurn.getByText("已从上下文排除",{exact:true}).waitFor();
  assert.equal(await firstRetryTurn.getByText("Connection error.",{exact:true}).count(),1,"excluding the last failure does not reveal earlier attempts");
  assert.equal(await excludedTurn.getByText(streamError,{exact:true}).count(),0);
  assert.equal(await retryConversation.getByText("已从上下文排除",{exact:true}).count(),2,"each manual action labels one message, including a split thinking/text reply");
  const retrySnapshot=await request(`/sessions/${retryHistory.getSessionId()}`);assert.equal(retrySnapshot.messages.find((m:any)=>m.entryId===excludedFailure).contextExcluded,true,"hiding the note preserves the actual exclusion");assert.equal(retrySnapshot.messages.filter((m:any)=>m.errorMessage).length,20,"all original errors remain available to the trajectory");assert.equal(await pastErrors.count(),0,"recovered errors stay hidden after reload");assert.ok((await readFile(retryPath,"utf8")).startsWith(retryBytes),"display merging preserves every original entry");await retryConversation.getByText("上下文已压缩",{exact:true}).waitFor();
  const recoveredMessages=retrySnapshot.messages.slice(retrySnapshot.messages.findIndex((m:any)=>m.entryId===recoveredUser)+1,retrySnapshot.messages.findIndex((m:any)=>m.entryId===failedAgainUser)),recoveredErrors=recoveredMessages.filter((m:any)=>m.errorMessage);assert.equal(recoveredErrors.length,3);
  await page.getByRole("tab",{name:"轨迹",exact:true}).click();for(const error of recoveredErrors)await page.locator(`[data-trace-id^="message-${error.entryId}-"]`).waitFor();await page.getByRole("tab",{name:"对话",exact:true}).click();
  await page.screenshot({path:join(temp,"merged-retry-errors.png")});
  await t.test("settings navigation and a catalog failure leave a configured session usable",async()=>{
    const tab=await context.newPage(),id=session.id;
    try{
      let catalogs=0,reloads=0;
      tab.on("request",req=>{if(req.url().endsWith("/reload"))reloads++;});
      await tab.route("**/api/models{,?*}",route=>{catalogs++;return route.fulfill({status:503,json:{error:"模型目录暂时不可用"}});});
      await tab.goto(url+"/?sessionId="+id);
      await tab.getByRole("alert").filter({hasText:"模型目录暂时不可用"}).waitFor();
      const box=tab.getByRole("textbox",{name:"任务输入"});await box.fill("请确认当前模型仍可继续。");
      const button=tab.getByRole("button",{name:"发送任务",exact:true});await tab.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('[aria-label="发送任务"]')?.disabled);
      const before=catalogs;await tab.getByRole("button",{name:"设置",exact:true}).click();
      const settings=tab.getByRole("dialog",{name:"设置",exact:true});await settings.getByRole("button",{name:"关于软件",exact:true}).click();
      await settings.getByRole("heading",{name:"关于软件",exact:true}).waitFor();
      assert.equal(catalogs,before);assert.equal(reloads,0);
      await settings.getByRole("button",{name:"关闭",exact:true}).click();
      const reply=tab.waitForResponse(r=>r.url().endsWith("/prompt")&&r.status()===202);await button.click();await reply;
    }finally{await tab.close();}
  });
  await t.test("update checks stay quiet at startup and share the version dialog with settings",async()=>{
    const tab=await context.newPage();
    try{
      let tag="v99.0.0",checks=0;
      await tab.route("**/api/version?check=1",route=>{
        checks++;
        return route.fulfill({json:{latest:{tag,url:"https://github.com/saucer-man/pi-desk/releases/tag/"+tag,notes:"- 更新说明示例\n\n### 安装\n省略安装附录"}}});
      });
      await tab.goto(url);
      const badge=tab.getByRole("button",{name:/有更新/}),dialog=tab.getByRole("dialog",{name:"软件有更新"});
      await badge.waitFor();assert.equal(checks,1);assert.equal(await dialog.count(),0);
      await badge.click();
      await dialog.getByText("更新说明示例",{exact:true}).waitFor();
      assert.doesNotMatch(await dialog.innerText(),/省略安装附录|vv99/);
      await dialog.getByRole("button",{name:"取消"}).click();
      await tab.getByRole("button",{name:"设置",exact:true}).click();
      await tab.getByRole("button",{name:"关于软件"}).click();
      tag="0.0.1";
      await tab.getByRole("button",{name:"检查更新"}).click();
      await tab.getByRole("dialog",{name:"当前已是最新版本"}).getByRole("button",{name:"确定"}).click();
      assert.equal(await badge.count(),0);assert.equal(checks,2);
      await tab.getByRole("heading",{name:"关于软件"}).waitFor();
    }finally{await tab.close();}
  });
  await t.test("changed files default to the turn diff and can switch to the full file",async()=>{
    const tab=await context.newPage(),history=SessionManager.create(project,join(agent,"sessions"));
    try{
      const file="src/app.tsx",reply={...baseReply,errorMessage:undefined};
      await tab.addInitScript(()=>{Object.assign(window,{piDeskChooseDirectory:()=>{}});});
      history.appendMessage({role:"user",content:"Change a file",timestamp:++retryTime});
      history.appendMessage({...reply,stopReason:"toolUse",timestamp:++retryTime,content:[
        {type:"toolCall",name:"write",id:"write",arguments:{path:join(project,file),content:"written version\n".repeat(100)}},
        {type:"toolCall",name:"edit",id:"edit",arguments:{path:file}},
        {type:"toolCall",name:"write",id:"write-doc",arguments:{path:"docs/app.tsx",content:"first\r\nsecond\r\n"}},
        {type:"toolCall",name:"write",id:"third",arguments:{path:"third.txt",content:"three"}},
        {type:"toolCall",name:"write",id:"fourth",arguments:{path:"folded-file.txt",content:"four"}},
        {type:"toolCall",name:"edit",id:"failed",arguments:{path:"failed.tsx"}}
      ]});
      for(const id of ["write","edit","write-doc","third","fourth","failed"])history.appendMessage({role:"toolResult",toolCallId:id,toolName:id==="edit"||id==="failed"?"edit":"write",isError:id==="failed",details:id==="edit"?{diff:"-1 before\n+1 after"}:undefined,content:[],timestamp:++retryTime});
      history.appendMessage({...reply,stopReason:"stop",content:[{type:"text",text:"Updated."}],timestamp:++retryTime});
      await request("/discover",{});
      await tab.goto(url+"/?sessionId="+history.getSessionId());
      const card=tab.getByRole("region",{name:"本轮修改文件"}),row=card.getByRole("button",{name:/预览文件：.*src\/app\.tsx/}),pane=tab.getByRole("complementary",{name:"右侧文件与浏览器面板"});
      await card.getByText("已编辑 4 个文件").waitFor();
      assert.deepEqual(await card.locator("header ins,header del").allTextContents(),["+105","−1"]);
      assert.equal(await card.getByRole("button",{name:/预览文件/}).count(),3);
      await tab.keyboard.press("Control+f");
      await tab.getByRole("textbox",{name:"搜索正文"}).fill("folded-file.txt");
      await card.getByRole("button",{name:/folded-file/}).waitFor();
      const [lastFile,collapse]=await Promise.all([card.locator("details button").last().boundingBox(),card.locator("summary").boundingBox()]);
      assert.ok(lastFile&&collapse&&collapse.y>=lastFile.y+lastFile.height,"collapse follows the last file");
      await tab.keyboard.press("Escape");
      await card.locator("summary").click();
      await card.getByRole("button",{name:"查看变更"}).click();
      const review=tab.getByRole("dialog",{name:"已编辑 4 个文件"});
      await review.getByRole("button",{name:"folded-file.txt"}).waitFor();
      await tab.mouse.click(2,2);await tab.keyboard.press("Escape");
      await review.getByRole("button",{name:"关闭",exact:true}).click();
      await review.waitFor({state:"hidden"});
      await row.click();
      assert.deepEqual(await card.locator("button ins,button del").allTextContents(),["+101","−1","+2","−0","+1","−0","+1","−0"]);
      const diff=pane.getByLabel("差异内容");await diff.waitFor();
      assert.match(await diff.innerText(),/written version[\s\S]+after/);
      assert.equal(await card.locator("pre").count(),0);
      assert.deepEqual(await card.evaluate(el=>[getComputedStyle(el).borderLeftWidth,getComputedStyle(el).borderRightWidth]),["1px","1px"]);
      const full=pane.getByRole("button",{name:"完整文件"}),content=pane.getByText("fixture content",{exact:true});
      await full.click();await content.waitFor();
      await pane.getByRole("button",{name:"本轮修改"}).click();await diff.waitFor();
      await full.click();await content.waitFor();
      await row.click();await diff.waitFor();
      assert.equal(await pane.getByRole("tab",{name:"app.tsx"}).count(),1);
    }finally{await tab.close();}
  });
  await t.test("workspace file order is remembered per conversation",async()=>{
    const tab=await context.newPage(),older=join(project,"sort-a.txt"),newer=join(project,"sort-z.txt");
    try{
      await writeFile(older,"old");await utimes(older,1,1);await writeFile(newer,"new");
      await tab.addInitScript(()=>localStorage.setItem("pi-desk.inspector","true"));
      const open=async(id:string)=>{
        await tab.goto(url+"/?sessionId="+id);
        await tab.getByRole("button",{name:"打开工具"}).click();await tab.getByRole("menuitem",{name:"工作区文件"}).click();
      };
      const rows=tab.getByRole("tabpanel",{name:"工作区文件"}).getByRole("button",{name:/^sort-[az]\.txt$/});
      const sort=tab.getByRole("button",{name:"文件排序"});
      const firstFile=(name:string)=>rows.first().getByText(name,{exact:true}).waitFor();
      await open(session.id);await firstFile("sort-a.txt");
      await sort.click();await tab.getByRole("menuitemradio",{name:"按修改时间排序"}).click();
      await firstFile("sort-z.txt");
      await open(interactive.id);await firstFile("sort-a.txt");
      await open(session.id);await firstFile("sort-z.txt");
      await sort.click();assert.equal(await tab.getByRole("menuitemradio",{name:"按修改时间排序"}).getAttribute("aria-checked"),"true");
      await tab.getByRole("menuitemradio",{name:"按名称排序"}).click();await firstFile("sort-a.txt");
    }finally{await tab.close();await unlink(older);await unlink(newer);}
  });
  await t.test("file layout restores only the selected preview and keeps a failed tab for retry",async()=>{
    const tab=await context.newPage(),reads:string[]=[];let fail=true;
    try{
      await tab.addInitScript(id=>{
        localStorage.setItem("pi-desk.inspector","true");
        localStorage.setItem("pi-desk.layout."+id,JSON.stringify({paths:["src/app.tsx","docs/app.tsx"],active:"src/app.tsx",tab:"files"}));
      },workspace.id);
      await tab.route("**/api/files/*/preview",async route=>{
        const path=route.request().postDataJSON().path;reads.push(path);
        if(path==="docs/app.tsx"&&fail)await route.fulfill({status:503,json:{error:"读取超时"}});
        else await route.continue();
      });
      await tab.goto(url+"/?sessionId="+session.id);
      const pane=tab.getByRole("complementary",{name:"右侧文件与浏览器面板"});
      await pane.getByText("fixture content",{exact:true}).first().waitFor();
      assert.deepEqual(reads,["src/app.tsx"]);
      const doc=pane.locator('[role="tab"][title="docs/app.tsx"]');
      await doc.click();await pane.getByRole("alert").getByText(/读取超时/).waitFor();assert.equal(await doc.getAttribute("aria-selected"),"true");
      await pane.locator('[role="tab"][title="src/app.tsx"]').click();await pane.getByText("fixture content",{exact:true}).first().waitFor();
      assert.equal(await pane.getByRole("alert").count(),0);
      await doc.click();fail=false;await pane.getByRole("button",{name:"重试"}).click();await pane.getByText("fixture content",{exact:true}).first().waitFor();
      assert.deepEqual(reads,["src/app.tsx","docs/app.tsx","docs/app.tsx"]);
      await tab.reload();await pane.getByText("fixture content",{exact:true}).first().waitFor();
      assert.equal(reads.length,4,"a normal reload restores the file");
      await tab.addInitScript(id=>sessionStorage.setItem("pi-desk.preview."+id,"src/app.tsx"),workspace.id);
      await tab.reload();await pane.getByRole("alert").getByText(/上次预览意外中断/).waitFor();
      assert.equal(reads.length,4,"an interrupted preview must not restart automatically");
      await pane.getByRole("button",{name:"重试"}).click();await pane.getByText("fixture content",{exact:true}).first().waitFor();
      assert.equal(reads.length,5);
    }finally{await tab.close();}
  });
  await t.test("Excel previews show formatted values, formulas, merged cells and bounded worksheets",async()=>{
    const {utils,write}=await import("xlsx"),book=utils.book_new();
    utils.book_append_sheet(book,utils.aoa_to_sheet([["hidden data"]]),"内部");
    const summary=utils.aoa_to_sheet([["销售汇总"],[45292,0.125,4]]);
    summary.A2.z="yyyy-mm-dd";summary.B2.z="0.0%";summary.C2.f="2+2";
    summary.D2={t:"n",f:"3+3"};summary["!ref"]="A1:D2";summary["!merges"]=[utils.decode_range("A1:B1")];
    utils.book_append_sheet(book,summary,"汇总");
    const detail=utils.aoa_to_sheet([["第一项"]]);detail.A201={t:"s",v:"outside row"};detail.AY1={t:"s",v:"outside column"};detail["!ref"]="A1:AY201";
    utils.book_append_sheet(book,detail,"明细");utils.book_append_sheet(book,utils.aoa_to_sheet([]),"空表");utils.book_set_sheet_visibility(book,0,1);
    for(const [path,bookType] of [["summary.xlsx","xlsx"],["legacy.xls","biff8"]] as const)
      await writeFile(join(project,path),write(book,{type:"buffer",bookType}));
    await writeFile(join(project,"broken.xlsx"),"this is not a workbook");
    const tab=await context.newPage();
    try{
      await tab.addInitScript(id=>{
        localStorage.setItem("pi-desk.inspector","true");
        localStorage.setItem("pi-desk.layout."+id,JSON.stringify({paths:["summary.xlsx","legacy.xls","broken.xlsx"],active:"summary.xlsx"}));
      },workspace.id);
      await tab.goto(url+"/?sessionId="+session.id);
      const pane=tab.getByRole("complementary",{name:"右侧文件与浏览器面板"}),grid=pane.getByRole("table",{name:"汇总"}),picker=pane.getByLabel("工作表",{exact:true});
      await grid.getByRole("cell",{name:"=3+3",exact:true}).waitFor();
      assert.deepEqual(await picker.locator("option").allTextContents(),["汇总","明细","空表"]);
      assert.equal(await grid.getByRole("cell",{name:"销售汇总"}).getAttribute("colspan"),"2");
      for(const value of ["2024-01-01","12.5%","4"])await grid.getByRole("cell",{name:value,exact:true}).waitFor();
      await picker.selectOption({label:"明细"});const details=pane.getByRole("table",{name:"明细"});
      await details.getByText("第一项").waitFor();await pane.getByText("仅预览前 200 行、50 列").waitFor();
      assert.equal(await details.getByRole("row").count(),201);assert.equal(await details.getByRole("columnheader").count(),50);
      assert.doesNotMatch(await details.textContent()??"",/outside row|outside column/);
      await picker.selectOption({label:"空表"});await pane.getByText("空工作表",{exact:true}).waitFor();
      await pane.getByRole("tab",{name:"legacy.xls",exact:true}).click();await grid.getByRole("cell",{name:"12.5%"}).waitFor();
      await tab.setViewportSize({width:375,height:812});await pane.getByRole("tab",{name:"legacy.xls",exact:true}).click();
      await grid.getByRole("cell",{name:"销售汇总"}).waitFor();
      await pane.getByRole("tab",{name:"broken.xlsx",exact:true}).click();await pane.getByRole("alert").getByText("无法读取此 Excel 文件。").waitFor();
    }finally{await tab.close();}
  });
  await t.test("two windows preserve the current draft and recover a conflicting edit",async()=>{
    const shared=await request("/sessions",{workspaceId:workspace.id,mode:"minimal"});
    const open=async()=>{
      const tab=await context.newPage(),loaded=tab.waitForResponse(r=>r.url().endsWith("/"+shared.id+"/composer"));
      await tab.goto(url+"/?sessionId="+shared.id);await loaded;
      const box=tab.getByRole("textbox",{name:"任务输入"});await box.waitFor();return {tab,box};
    };
    const a=await open(),b=await open();
    try{
      const save=a.tab.waitForResponse(r=>r.request().method()==="PATCH"&&r.request().postDataJSON()?.draft==="项目说明更新");
      await a.box.fill("项目说明更新");assert.equal((await save).status(),200);
      await b.tab.getByTitle("File reference draft",{exact:true}).click();
      assert.equal((await request("/sessions/"+shared.id+"/composer")).text,"项目说明更新");
      const loaded=b.tab.waitForResponse(r=>r.url().endsWith("/"+shared.id+"/composer"));await b.tab.goto(url+"/?sessionId="+shared.id);await loaded;
      const literal="示例代码\n```md\n[@app.tsx](src/app.tsx)\n```";
      const updated=a.tab.waitForResponse(r=>r.request().method()==="PATCH"&&r.request().postDataJSON()?.draft===literal);
      await a.box.fill(literal);await updated;
      await b.box.fill("本窗口编辑的发布说明");await b.tab.getByRole("button",{name:"保存此窗口草稿"}).waitFor();
      assert.equal((await request("/sessions/"+shared.id+"/composer")).text,literal);
      assert.equal(await b.box.innerText(),"本窗口编辑的发布说明");
      await b.tab.screenshot({path:join(reviewDir,"draft-conflict.png")});
      await a.tab.reload();await a.tab.getByText("[@app.tsx](src/app.tsx)",{exact:false}).first().waitFor();
      assert.equal(await a.box.getByRole("button",{name:/预览文件/}).count(),0);
      await b.tab.getByRole("button",{name:"保存此窗口草稿"}).click();await b.tab.getByRole("button",{name:"保存此窗口草稿"}).waitFor({state:"hidden"});
      assert.equal((await request("/sessions/"+shared.id+"/composer")).text,"本窗口编辑的发布说明");
    }finally{await a.tab.close();await b.tab.close();}
  });

  const inspectChild=async(id:string,label:string,shot:string)=>{
    const tab=await context.newPage();
    try{
      await tab.goto(url+"/?sessionId="+id);
      const panel=tab.getByRole("complementary",{name:"子 Agent 对话"});
      await panel.getByText(label,{exact:false}).first().waitFor();
      await panel.getByText(shot==="truncated-child"?/剩余条目尚待检查/:/尚无执行记录/).waitFor();
      await tab.getByText("正在加载会话…",{exact:true}).waitFor({state:"hidden"});
      await tab.screenshot({path:join(reviewDir,shot+".png")});
    }finally{await tab.close();}
  };
  await t.test("a truncated child shows its partial reply and the next step stays skipped",async()=>{
    const parent=await request("/sessions",{workspaceId:workspace.id,mode:"standard"});
    await request("/sessions/"+parent.id,{title:"发布说明审查"},"PATCH");
    const steps=await request("/sessions/"+parent.id+"/delegate",{mode:"chain",tasks:[{task:"检查发布说明，模拟输出截断",access:"read"},{task:"提交最终发布清单",access:"read"}]});
    assert.deepEqual(steps.map((step:any)=>step.status),["truncated","skipped"]);
    assert.match(steps[0].result,/剩余条目尚待检查/);
    await inspectChild(steps[0].id,"达到输出上限","truncated-child");
    const tab=await context.newPage();
    try {
      await tab.goto(url+"/?sessionId="+parent.id);
      await tab.getByRole("tab",{name:"轨迹"}).click();
      const tree=tab.locator("details").filter({hasText:"子任务图"});
      await tree.getByText("1 项未启动").waitFor();
      await tree.getByRole("button",{name:/查看子任务.*输出截断/}).click();
      await tab.getByRole("complementary",{name:"子 Agent 对话"}).getByText(/剩余条目尚待检查/).waitFor();
    } finally {await tab.close();}
  });
  await t.test("stopping HTTP delegation cancels a queued non-Git writer",async()=>{
    const parent=await request("/sessions",{workspaceId:workspace.id,mode:"standard"});
    await request("/sessions/"+parent.id,{title:"停止等待中的写入任务"},"PATCH");
    const batch=request("/sessions/"+parent.id+"/delegate",{mode:"parallel",tasks:[{task:"hold first writer",access:"write"}]});
    await writerStarted.promise;
    const queued=request("/sessions/"+parent.id+"/delegate",{mode:"parallel",tasks:[{task:"must never start queued writer",access:"write"}]});
    try{
      for(let i=0;i<200;i++){if((await request("/state")).sessions.filter((r:any)=>r.parentId===parent.id).length===2)break;await new Promise(r=>setTimeout(r,15));}
      assert.equal((await request("/state")).sessions.filter((r:any)=>r.parentId===parent.id).length,2);
      await request("/sessions/"+parent.id+"/stop",{});
    }finally{writerRelease.resolve();}
    const [first,second]=await Promise.all([batch,queued]);assert.equal(first[0].status,"paused");assert.equal(second[0].status,"paused");
    assert.ok(!requests.some(q=>JSON.stringify(q.messages.at(-1)).includes("must never start queued writer")));
    await inspectChild(second[0].id,"已取消","cancelled-writer");
  });
  await t.test("stopping one child keeps its sibling running and reports aggregate usage",async()=>{
    const parent=await request("/sessions",{workspaceId:workspace.id,mode:"standard"});
    const batch=request("/sessions/"+parent.id+"/delegate",{mode:"parallel",tasks:["one","two"].map(name=>({task:"parallel-child-"+name,access:"read"}))});
    const tab=await context.newPage();tab.setDefaultTimeout(8500);
    const children=async()=> (await request("/state")).sessions.filter((c:any)=>c.parentId===parent.id);
    try{
      for(let i=0;i<200&&(await children()).filter((c:any)=>c.status==="running").length<2;i++)await new Promise(r=>setTimeout(r,20));
      const running=await children();assert.equal(running.length,2);
      await tab.goto(url+"/?sessionId="+running[0].id);
      const panel=tab.getByRole("complementary",{name:"子 Agent 对话"});
      await panel.getByRole("button",{name:"停止此子任务"}).click();
      await panel.getByText(/已取消/).first().waitFor();
      assert.equal((await children()).find((c:any)=>c.id===running[1].id).status,"running");
      parallel.resolve();
      const results=await batch;assert.deepEqual(results.map((r:any)=>r.status).sort(),["idle","paused"]);
      const done=(await children()).find((c:any)=>c.status==="idle");
      assert.ok(done.lastRun.durationMs>0&&done.lastStats.tokens.total>0);
      const snapshot=await request("/sessions/"+parent.id);
      assert.equal(snapshot.aggregate.sessions,3);assert.ok(snapshot.aggregate.tokens.total>=done.lastStats.tokens.total);
    }finally{parallel.resolve();await tab.close();}
  });
  const browsing=await request("/sessions",{workspaceId:workspace.id,mode:"standard",model:"mock/mock"});
  await page.goto(url+"/?sessionId="+browsing.id);
  const closePane=page.getByRole("button",{name:"关闭右侧面板",exact:true});
  await editor.waitFor();if(await closePane.count())await closePane.click();
  await request("/sessions/"+browsing.id+"/prompt",{text:"browser-panel-fixture"});
  try{await page.getByRole("tabpanel",{name:"浏览器",exact:true}).waitFor();}finally{releaseNavigation();}
  await page.getByRole("tab",{name:"项目预览",exact:true}).waitFor();
  await page.screenshot({path:join(reviewDir,"agent-browser.png")});
  await t.test("reading a browser tab leaves the user's file selected",async()=>{
    await page.getByRole("button",{name:"打开工具"}).click();await page.getByRole("menuitem",{name:"工作区文件"}).click();
    await page.getByRole("button",{name:"AGENTS.md",exact:true}).click();
    const file=page.getByRole("tab",{name:"AGENTS.md",exact:true});await file.waitFor();
    const first=(await request("/browser")).tabs.find((tab:any)=>tab.title==="项目预览").id;
    for(const text of ["打开第二个标签","选择原标签 "+first,"复核网页内容","复核网页内容"]){
      await request("/sessions/"+browsing.id+"/prompt?wait=1",{text});
      assert.equal(await file.getAttribute("aria-selected"),"true");
    }
    assert.equal(await file.getAttribute("aria-selected"),"true");
    const snapshot=await request("/sessions/"+browsing.id);
    const toolResults=snapshot.messages.filter((m:any)=>m.role==="toolResult"&&m.toolName==="desk_browser"&&!m.isError);
    assert.equal(toolResults.length,5);
    assert.notEqual(toolResults[1].details.id,first);
    assert.ok(toolResults.slice(2).every((m:any)=>m.details.id===first),"implicit reads stay on the explicitly selected tab");
    await page.screenshot({path:join(reviewDir,"file-while-agent-reads.png")});
    await page.getByRole("button",{name:"打开工具"}).click();await page.getByRole("menuitemradio",{name:"跟随 Agent 浏览器"}).click();
    await page.getByRole("tabpanel",{name:"浏览器",exact:true}).waitFor();
  });
  await closePane.click();
  await request("/preferences",{maxRetries:3});
  const retryRun=await request("/sessions",{workspaceId:workspace.id,mode:"minimal",model:"mock/mock"});
  await page.goto(`${url}/?sessionId=${retryRun.id}`);
  await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  const retryStatus=retryConversation.getByRole("status").filter({hasText:"重试（"});
  await request(`/sessions/${retryRun.id}/prompt`,{text:"live-retry-fixture"});
  try{
    await retryStatus.filter({hasText:"2/3"}).waitFor();
    assert.doesNotMatch(await retryConversation.innerText(),/正在处理|UND_ERR_SOCKET|ECONNRESET/);
    await retryStatus.locator("summary").click();
    assert.equal(await retryConversation.getByText(/UND_ERR_SOCKET|ECONNRESET/).count(),1);
    await retryStatus.getByText(/ECONNRESET/).waitFor();
    const recoveredStream=retryConversation.getByText("retry-streaming-fixture",{exact:true});
    await recoveredStream.waitFor();
    await retryStatus.waitFor({state:"detached"});
    const streamingSnapshot=await request(`/sessions/${retryRun.id}`);
    assert.equal(streamingSnapshot.record.status,"running");assert.equal(streamingSnapshot.execution.retry,undefined);
    assert.equal(streamingSnapshot.messages.filter((m:any)=>m.errorMessage&&m.contextExcluded).length,2);
    await page.reload();await recoveredStream.waitFor();assert.equal(await retryStatus.count(),0);
    assert.equal(retryAttempts,3);
    assert.doesNotMatch(await retryConversation.innerText(),/UND_ERR_SOCKET|ECONNRESET/);
  }finally{releaseRetry();}
  await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  assert.equal(await retryConversation.getByText(/UND_ERR_SOCKET|ECONNRESET/).count(),0);
  for(const name of ["../escape.txt","a:stream",".."]){const response=await authenticatedFetch(url+`/api/files/${workspace.id}/attach`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:[{name,data:"aGk="}]})});assert.equal(response.status,400);}
  await page.getByRole("button",{name:"设置",exact:true}).click();await page.getByRole("navigation",{name:"设置",exact:true}).getByRole("button",{name:"模型管理",exact:true}).click();
  await page.getByRole("button",{name:"编辑 mock/mock",exact:true}).click();const modelDialog=page.getByRole("dialog",{name:"编辑模型",exact:true});
  await modelDialog.getByRole("textbox",{name:"模型 ID",exact:true}).waitFor();assert.equal(await modelDialog.getByLabel("模型显示名称",{exact:true}).count(),0);assert.equal(await page.getByText("清除 models.json 中的 API Key",{exact:true}).count(),0);
  const modelId=modelDialog.getByRole("textbox",{name:"模型 ID",exact:true});
  await modelId.fill("unsaved-model-id");await page.mouse.click(2,2);await page.keyboard.press("Escape");
  assert.equal(await modelId.inputValue(),"unsaved-model-id");assert.ok(await modelId.evaluate(el=>el===document.activeElement));
  await modelDialog.getByRole("button",{name:"关闭",exact:true}).click();await page.getByRole("button",{name:"管理供应商 mock",exact:true}).click();await page.getByRole("menuitem",{name:"供应商设置",exact:true}).click();
  const providerDialog=page.getByRole("dialog",{name:"供应商设置",exact:true});await providerDialog.getByText("供应商代理",{exact:true}).click();await providerDialog.getByLabel("供应商连接方式",{exact:true}).waitFor();assert.equal(await providerDialog.getByText("清除 models.json 中的 API Key",{exact:true}).count(),0);
  await providerDialog.getByRole("button",{name:"关闭",exact:true}).click();await page.locator("summary").filter({hasText:/^代理设置$/}).click();await page.getByRole("textbox",{name:"全局代理",exact:true}).waitFor();assert.equal(await page.getByLabel("模型代理",{exact:true}).count(),0);
  await page.mouse.click(2,2);await page.keyboard.press("Escape");
  assert.ok(await page.getByRole("heading",{name:"模型管理",exact:true}).isVisible());
  await t.test("chat Markdown preserves code and table text through highlighting, wrapping, copying and find",async()=>{
    const tab=await context.newPage(),history=SessionManager.create(project,join(agent,"sessions"));
    try{
      await tab.addInitScript(()=>{
        Object.assign(window,{piDeskChooseDirectory:()=>{}});
        Object.defineProperty(navigator,"clipboard",{value:{writeText:async(text:string)=>{document.body.dataset.copied=text;}}});
        // Hold back the detail batches until find has jumped to the oldest reply.
        const fetch=window.fetch;
        window.fetch=async (...args)=>{
          const response=await fetch(...args);
          if(!String(args[0]).endsWith("?history=preview")||response.headers.get("Content-Type")!=="application/x-ndjson")return response;
          const body=await response.text(),end=body.indexOf("\n")+1;
          const encoder=new TextEncoder();
          return new Response(new ReadableStream({start(controller){
            controller.enqueue(encoder.encode(body.slice(0,end)));
            window.addEventListener("resume-history",()=>{controller.enqueue(encoder.encode(body.slice(end)));controller.close();},{once:true});
          }}),{headers:response.headers});
        };
      });
      const table='| 项目 | 耗时 | 首帧 | 搜索 | 结果 |\n| --- | --- | --- | --- | --- |\n| **A, "B"** | 12 ms | 1 | 250 | 通过 |';
      const source='const fullText = "long string '+ "x".repeat(200)+'";\n'+"// line\n".repeat(100);
      for(let i=1;i<250;i++){
        history.appendMessage({role:"user",content:"History "+i,timestamp:++retryTime});
        history.appendMessage({...baseReply,stopReason:"stop",errorMessage:undefined,timestamp:++retryTime,content:[...(i===1?[thinking]:[]),{type:"text",text:"```ts\nconst fullText = "+i+";\n```"}]});
      }
      history.appendMessage({role:"user",content:"Markdown checks",timestamp:++retryTime});
      await tab.screenshot({path:join(project,"md-preview.png"),clip:{x:0,y:0,width:24,height:24}});
      const sample="![预览示例](md-preview.png) ![丢失图片](missing.png) [普通链接](md-preview.png) `#014F99`";
      history.appendMessage({...baseReply,stopReason:"stop",errorMessage:undefined,timestamp:++retryTime,content:[{type:"text",text:sample+"\n\n"+table+"\n\n```ts\n"+source+"```"}]});
      await request("/discover",{});
      const loaded=tab.waitForResponse(url+"/api/sessions/"+history.getSessionId());
      await tab.goto(url+"/?sessionId="+history.getSessionId());
      const view=tab.locator("[data-transcript]"),block=view.locator("figure[data-code-block]").last(),code=block.locator("code");
      await tab.waitForFunction(()=>CSS.highlights.get("hljs-keyword")?.size);
      await view.locator("a[data-file-path] img").waitFor();
      assert.equal(await view.locator("a[data-file-path] img").count(),1);
      assert.equal(await view.locator("[data-color-swatch]").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(1, 79, 153)");
      await view.getByText("丢失图片",{exact:true}).waitFor();
      await view.getByRole("button",{name:"普通链接"}).waitFor();
      assert.equal(await code.textContent(),source);
      await view.evaluate(el=>el.scrollTop=el.scrollHeight-el.clientHeight-300);
      assert.ok(await block.evaluate(el=>Math.abs(el.querySelector("figcaption")!.getBoundingClientRect().top-el.closest("[data-transcript]")!.getBoundingClientRect().top)<2));
      const wrap=block.getByRole("button",{name:"长行自动换行"});
      await wrap.click();assert.equal(await code.evaluate(el=>getComputedStyle(el).whiteSpace),"pre");
      await wrap.click();assert.equal(await code.evaluate(el=>getComputedStyle(el).whiteSpace),"pre-wrap");
      await tab.keyboard.press("Control+f");
      await tab.getByRole("textbox",{name:"搜索正文"}).fill("const fullText");
      const status=tab.getByRole("search").getByRole("status");
      assert.equal(await status.innerText(),"250 / 250");
      await tab.keyboard.press("Enter");
      assert.equal(await status.innerText(),"1 / 250");
      await view.getByText("const fullText = 1;",{exact:true}).waitFor();
      const firstTurn=view.locator('[data-message-role="user"]').first(),detail=firstTurn.locator("details").filter({hasText:thinking.thinking});
      assert.equal((await loaded).request().headers()["x-pi-desk-transcript"]?.endsWith(":500"),true);
      assert.equal(await detail.count(),0);
      await tab.evaluate(()=>window.dispatchEvent(new Event("resume-history")));
      await detail.waitFor({state:"attached"});
      assert.equal(await status.innerText(),"1 / 250");
      assert.equal(await tab.evaluate(()=>String(CSS.highlights.get("find-current")?.values().next().value)),"const fullText");
      await tab.keyboard.press("Escape");
      await firstTurn.getByLabel(/展开或收起执行过程/).click();
      await detail.locator("summary").click();
      await detail.getByText(thinking.thinking,{exact:true}).waitFor();
      const copy=async(name:string,expected:string)=>{
        await view.getByRole("button",{name,exact:true}).last().click();
        assert.equal(await tab.evaluate(()=>document.body.dataset.copied),expected);
      };
      await copy("复制代码",source);
      await copy("复制表格为 Markdown",table);
      await copy("复制表格为 CSV",'"项目","耗时","首帧","搜索","结果"\r\n"A, ""B""","12 ms","1","250","通过"');
      assert.ok(await view.locator("th").first().evaluate(el=>{
        const header=getComputedStyle(el),body=getComputedStyle(el.closest("table")!.querySelector("td")!);
        return !el.querySelector("button")&&header.color===body.color&&header.fontSize===body.fontSize&&Number(header.fontWeight)>=600;
      }));
      await view.getByRole("button",{name:"展开表格"}).click();
      const preview=tab.getByRole("dialog",{name:"表格预览"});
      assert.equal(await preview.locator("table").innerText(),await view.locator("table").innerText());
      await tab.mouse.click(2,2);await tab.keyboard.press("Escape");
      await preview.getByRole("button",{name:"关闭",exact:true}).click();
      await preview.waitFor({state:"hidden"});
      await tab.setViewportSize({width:375,height:812});
      assert.ok(await view.locator("[data-md-table]").evaluate(el=>el.scrollWidth>el.clientWidth&&getComputedStyle(el).overflowX==="auto"));
      assert.ok(await view.evaluate(el=>el.scrollWidth<=el.clientWidth));
    }finally{await tab.close();}
  });
  await t.test("restore the first frame of long conversations and reconcile new output",async()=>{
    const project=join(temp,"reading");await mkdir(project);await request("/workspaces",{path:project});
    const sessions=["Reading history","Following output","Rapid switch"].map(title=>{
      const history=SessionManager.create(project,join(agent,"sessions"));
      let stamp=Date.now()-60000;
      for(let i=1;i<=250;i++){
        history.appendMessage({role:"user",content:`${title} turn ${i}`,timestamp:++stamp});
        history.appendMessage({...baseReply,stopReason:"stop",errorMessage:undefined,content:[{type:"text",text:`Reply ${i}`+"\n\nSecond paragraph.".repeat(i%5+1)}],timestamp:++stamp});
      }
      history.appendSessionInfo(title);
      return {title,id:history.getSessionId()};
    });
    await request("/discover",{});
    const tab=await context.newPage();
    try{
      const viewport=tab.locator("[data-transcript]");
      const turn=(i:number)=>viewport.locator('[data-message-role="user"]').nth(i-1);
      const jump=tab.getByRole("button",{name:"回到最新",exact:true});
      const sidebar=tab.getByRole("region",{name:"工作区会话"});
      const select=(i:number)=>sidebar.getByTitle(sessions[i].title,{exact:true}).click();
      const snapshot=(i:number)=>tab.waitForResponse(r=>r.url()===url+"/api/sessions/"+sessions[i].id);
      await Promise.all([snapshot(0),tab.goto(url+"/?sessionId="+sessions[0].id)]);
      await turn(250).waitFor({state:"attached"});
      assert.match(await turn(100).textContent()||"",/Reply 100/,"offscreen text remains searchable");
      assert.ok(await viewport.locator("article").count()<100,"only nearby turns mount rich message components");
      await turn(100).evaluate(el=>{const view=el.closest("[data-transcript]")!;view.scrollTop+=el.getBoundingClientRect().top-view.getBoundingClientRect().top+37;});
      await jump.waitFor();
      await turn(100).getByText("Reply 100",{exact:true}).waitFor();
      const offset=()=>turn(100).evaluate(el=>el.getBoundingClientRect().top-el.closest("[data-transcript]")!.getBoundingClientRect().top);
      const initial=await offset();assert.ok(Math.abs(initial+37)<=1);
      const group=sidebar.getByRole("button",{name:"展开工作区 "+basename(project),exact:true});
      if(await group.isVisible())await group.click();
      await Promise.all([snapshot(1),select(1)]);
      await turn(250).waitFor({state:"attached"});
      const addOutput=(i:number,text:string)=>request(`/sessions/${sessions[i].id}/prompt?wait=1`,{text});
      await addOutput(0,"New output while reading elsewhere");
      for(const [index,i] of [0,1,0,1].entries()){
        const path=url+"/api/sessions/"+sessions[i].id;
        let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);
        await tab.route(path,async route=>{await gate;await route.continue().catch(()=>{});});
        const response=snapshot(i);
        try{
          // Sample layout at the first animation frame after the sidebar click.
          const button=sidebar.getByTitle(sessions[i].title,{exact:true});
          const sample=await button.evaluateHandle(button=>({frame:new Promise<{ms:number;text:string;offset:number;gap:number}>(resolve=>{
            button.addEventListener("click",()=>{
              const start=performance.now();
              requestAnimationFrame(()=>{
                const el=document.querySelector<HTMLElement>("[data-transcript]"),row=el?.querySelectorAll('[data-message-role="user"]')[99];
                resolve({ms:performance.now()-start,text:row?.textContent||"",offset:el&&row?row.getBoundingClientRect().top-el.getBoundingClientRect().top:NaN,gap:el?el.scrollHeight-el.clientHeight-el.scrollTop:NaN});
              });
            },{once:true});
          })}));
          await button.click();
          const observed=await sample.evaluate(sample=>sample.frame);await sample.dispose();
          assert.ok(observed.text.includes(sessions[i].title+" turn 100"),"cached transcript on first frame");
          assert.ok(Math.abs(i?observed.gap:observed.offset-initial)<=1,JSON.stringify(observed));
          console.log(`Switch to ${sessions[i].title}: ${Math.round(observed.ms)} ms, ${i?"bottom gap":"anchor offset"} ${i?observed.gap:observed.offset} px`);
        }finally{release();await response;await tab.unroute(path);}
        await turn(251).waitFor({state:"attached"});
        const drift=i?await viewport.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop):(await offset())-initial;
        assert.ok(Math.abs(drift)<=1,`after refresh: ${drift} px`);
        if(index===0)await addOutput(1,"New output while following elsewhere");
        if(index===2)await request(`/sessions/${sessions[1].id}/prompt`,{text:"Append another reply at the live bottom"});
      }
      await viewport.getByText("Live return started.",{exact:true}).waitFor();
      liveReading.resolve();
      await viewport.getByText("More output after returning.",{exact:true}).first().waitFor({state:"attached"});
      await tab.waitForFunction(()=>{const el=document.querySelector("[data-transcript]")!;return el.scrollHeight-el.clientHeight-el.scrollTop<=1;});
      // Grow a skipped turn before ResizeObserver can correct the scroll position.
      const growth=await turn(229).evaluate(row=>{
        const view=row.closest("[data-transcript]")!;
        const before=view.scrollHeight;
        row.style.height=(row.getBoundingClientRect().height+199)+"px";
        const delta=view.scrollHeight-before,gap=view.scrollHeight-view.clientHeight-view.scrollTop;
        row.style.removeProperty("height");
        return {delta,gap};
      });
      assert.ok(growth.delta===199&&Math.abs(growth.gap)<=1,JSON.stringify(growth));
      await viewport.evaluate(el=>el.scrollTop=el.scrollHeight/4);await jump.waitFor();
      const arrival=await jump.evaluateHandle(button=>({gap:new Promise<number>(resolve=>button.addEventListener("click",()=>requestAnimationFrame(()=>{
        const el=document.querySelector("[data-transcript]")!;resolve(el.scrollHeight-el.clientHeight-el.scrollTop);
      }),{once:true}))}));
      await jump.click();assert.ok(await arrival.evaluate(async sample=>(await sample.gap)<=1),"distant return lands in the first frame");await arrival.dispose();
      const editor=tab.getByRole("textbox",{name:"任务输入"});
      await editor.fill("B private draft");
      await Promise.all([snapshot(2),select(2)]);
      await viewport.getByText("Rapid switch turn 250",{exact:true}).waitFor({state:"attached"});
      await editor.fill("C draft");
      const last=sidebar.getByTitle(sessions[2].title,{exact:true});
      const switches=await sidebar.evaluate(async(region,titles)=>{
        const frames=[];
        for(const title of titles){
          const button=region.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
          button.click();await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
          const view=document.querySelector("[data-transcript]")!,turn=view.querySelectorAll('[data-message-role="user"]')[99];
          frames.push({selected:button.getAttribute("aria-current"),text:turn.textContent,
            offset:turn.getBoundingClientRect().top-view.getBoundingClientRect().top,gap:view.scrollHeight-view.clientHeight-view.scrollTop});
        }
        return frames;
      },sessions.map(s=>s.title));
      for(const [i,frame] of switches.entries()){
        assert.equal(frame.selected,"page");assert.ok(frame.text?.includes(sessions[i].title+" turn 100"));
        assert.ok(Math.abs(i?frame.gap:frame.offset-initial)<=1,JSON.stringify(frame));
      }
      assert.equal(await last.getAttribute("aria-current"),"page");
      await editor.press("End");await tab.keyboard.type(" continues");assert.equal(await editor.innerText(),"C draft continues");
      assert.ok(await editor.evaluate(el=>el===document.activeElement));
      await select(0);assert.ok(Math.abs(await offset()-initial)<=1);
      await select(1);assert.equal(await editor.innerText(),"B private draft");
      const composerPath=url+"/api/sessions/"+sessions[0].id+"/composer";
      const loaded=tab.waitForResponse(composerPath);
      await tab.route(composerPath,async route=>{const remote=await route.fetch();await new Promise(r=>setTimeout(r,2000));await route.fulfill({response:remote});},{times:1});
      await select(0);
      assert.equal((await editor.innerText()).trim(),"");assert.ok(await editor.isEditable());
      await editor.fill("A edited during reload");await loaded;
      assert.equal(await editor.innerText(),"A edited during reload");
      const promptPath=url+"/api/sessions/"+sessions[0].id+"/prompt";
      const started=tab.waitForRequest(promptPath);
      const reject=Promise.withResolvers<void>();
      const hold=Promise.withResolvers<void>();
      await tab.route("**/api/sessions/*/prompt",async route=>{
        if(route.request().url()===promptPath){await reject.promise;await route.fulfill({status:503,json:{error:"temporary rejection"}});}
        else{await hold.promise;await route.continue();}
      });
      try{
        await editor.press("Enter");await started;await editor.fill("A newer draft");
        await select(1);assert.equal(await editor.innerText(),"B private draft");
        const first=tab.waitForRequest("**/sessions/"+sessions[1].id+"/prompt");
        try{
          await editor.press("Enter");await first;
          for(let n=2;n<=5;n++){await editor.fill("B message "+n);await editor.press("Enter");await viewport.getByText("B message "+n,{exact:true}).waitFor();}
          assert.equal((await editor.innerText()).trim(),"");
        }finally{hold.resolve();}
        await editor.fill("B newer draft");
        await tab.waitForFunction(async id=>{
          const s=await (await fetch("/api/sessions/"+id)).json();
          const turns=s.messages.filter((m:any)=>m.role==="user").slice(-5);
          return turns.length===5&&turns.every((m:any,i:number)=>JSON.stringify(m.content).includes(i?"B message "+(i+1):"B private draft"));
        },sessions[1].id);
      }finally{hold.resolve();reject.resolve();}
      await select(0);await viewport.getByText("发送失败",{exact:true}).waitFor();
      assert.equal(await editor.innerText(),"A newer draft");await select(1);assert.equal(await editor.innerText(),"B newer draft");
    }finally{liveReading.resolve();await tab.close();}
  });
  const gate=join(temp,"finish-startup"),entered=join(temp,"startup-entered");
  const mcpUrl=`http://127.0.0.1:${(model.address() as {port:number}).port}/mcp`;
  await writeFile(join(project,".pi","mcp.json"),JSON.stringify({mcpServers:{
    "slow-fixture":{exposure:"codemode",url:mcpUrl,headers:{Authorization:"Bearer timing-fixture-secret","X-Delay-Tools":"true"}},
    "retry-fixture":{url:mcpUrl,headers:{Authorization:"Bearer timing-fixture-secret","X-Retry":"true"}}
  }}));
  await writeFile(join(project,".pi","extensions","slow-start.ts"),`import {existsSync,writeFileSync} from "node:fs";
  export default function(pi){pi.on("session_start",async()=>{
    writeFileSync(${JSON.stringify(entered)}, "");
    const deadline=Date.now()+60000;
    while(!existsSync(${JSON.stringify(gate)})&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
  });}`);
  const coldId=randomUUID(),timestamp=new Date().toISOString(),messageId=randomUUID();
  await writeFile(join(agent,"sessions","cold-history.jsonl"),[
    {type:"session",version:3,id:coldId,cwd:project,timestamp},
    {type:"message",id:messageId,parentId:null,timestamp,message:{role:"user",content:[{type:"text",text:"Saved history before startup"}],timestamp:Date.now()}},
    ...[
      {role:"assistant",api:"openai-completions",provider:"mock",model:"mock",stopReason:"toolUse",usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},content:[{type:"toolCall",id:"first",name:"bash",arguments:{command:"echo same"}},{type:"toolCall",id:"second",name:"bash",arguments:{command:"echo same"}},{type:"toolCall",id:"pending",name:"read",arguments:{path:"pending.txt"}}]},
      {role:"toolResult",toolCallId:"second",toolName:"bash",content:[{type:"text",text:"second result"},{type:"image",mimeType:"image/png",data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS9sAAAAASUVORK5CYII="}]},
      {role:"toolResult",toolCallId:"first",toolName:"bash",isError:true,content:[{type:"text",text:"first failed"}]},
      {role:"toolResult",toolCallId:"orphan",toolName:"orphan_tool",content:[{type:"text",text:"standalone result"}]},
    ].map((message,index)=>({type:"message",id:`tool-${index}`,parentId:index?`tool-${index-1}`:messageId,timestamp,message:{...message,timestamp:Date.now()+index}})),
  ].map(entry=>JSON.stringify(entry)).join("\n")+"\n");
  await request("/discover",{});await page.getByRole("dialog",{name:"设置",exact:true}).getByRole("button",{name:"关闭",exact:true}).click();
  let snapshotReady=false;
  const full=page.waitForResponse(r=>r.url().endsWith(`/api/sessions/${coldId}`),{timeout:20000}).then(response=>{snapshotReady=true;return response;});
  try{
    const started=performance.now();await page.getByRole("button",{name:/^Saved history before startup/}).click();
    const history=page.getByRole("tabpanel",{name:"对话",exact:true}).getByText("Saved history before startup",{exact:true});
    await history.waitFor();const elapsed=Math.round(performance.now()-started);
    const deadline=Date.now()+8000;while(!existsSync(entered)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
    assert.ok(existsSync(entered),snapshotReady?await (await full).text():"the real SDK did not enter the startup hook");assert.equal(snapshotReady,false,"saved history is visible before the SDK snapshot");
    const fastCatalog=await request(`/models?sessionId=${coldId}`);assert.ok(fastCatalog.models.some((m:any)=>m.id==="mock"&&m.thinkingLevels.includes("high")));assert.equal(snapshotReady,false,"catalog never waits for session startup");
    await page.getByRole("button",{name:"选择模型",exact:true}).click();assert.doesNotMatch(await page.getByRole("menuitem",{name:"推理等级",exact:true}).innerText(),/不可用|加载中/);await page.getByRole("menuitem",{name:"推理等级",exact:true}).click();await page.getByRole("menuitemradio",{name:"High",exact:true}).waitFor();await page.keyboard.press("Escape");await page.keyboard.press("Escape");
    const conversation=page.getByRole("tabpanel",{name:"对话",exact:true});await conversation.getByLabel(/展开或收起执行过程/).click();
    const bashRows=conversation.locator("details").filter({has:page.locator(":scope > summary > code",{hasText:/^bash$/})});
    assert.equal(await bashRows.count(),2,"identical commands with distinct toolCallIds stay separate");
    assert.match(await bashRows.nth(0).locator("summary").innerText(),/失败/);assert.match(await bashRows.nth(1).locator("summary").innerText(),/完成/);
    for(const [i,output] of ["first failed","second result"].entries()){await bashRows.nth(i).locator("summary").click();assert.match(await bashRows.nth(i).innerText(),new RegExp(`调用参数[\\s\\S]*执行结果[\\s\\S]*${output}`));}
    assert.equal(await bashRows.nth(1).getByRole("img",{name:"工具返回图片",exact:true}).count(),1);
    await conversation.getByText("orphan_tool",{exact:true}).click();await conversation.getByText("standalone result",{exact:false}).waitFor();
    assert.match(await conversation.locator("summary").filter({hasText:"pending.txt"}).innerText(),/未完成/);
    const pendingDeadline=Date.now()+7000;
    const pluginPending=()=>timings().find(row=>row.sessionId===coldId&&row.plugin==="slow-start.ts"&&row.phase==="plugin.session_start"&&row.event==="pending");
    while(!pluginPending()&&Date.now()<pendingDeadline)await new Promise(resolve=>setTimeout(resolve,50));
    assert.ok(pluginPending()?.elapsedMs>=4900,"a blocked plugin is named before the request ends");
    console.log(`Cold history visible in ${elapsed} ms with SDK startup blocked`);
  }finally{await writeFile(gate,"");await full.catch(()=>{});}
  assert.equal((await full).ok(),true);await openThinking();await page.getByRole("menuitemradio",{name:"High",exact:true}).waitFor();await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  const mcpButton=page.getByLabel("会话用量统计").getByRole("button",{name:"MCP 连接状态"});
  const mcpPanel=page.getByRole("dialog",{name:"MCP 连接状态"});
  try{
    await mcpButton.waitFor();assert.ok(await editor.isEditable());
    assert.equal(await mcpButton.innerText(),"");assert.equal(await mcpButton.locator("svg").count(),1);
    assert.equal(await page.getByRole("status").filter({hasText:/MCP · slow-fixture/}).count(),0);
    await mcpButton.click();
    await mcpPanel.getByText("连接中",{exact:true}).first().waitFor();
    await request("/sessions/"+coldId+"/prompt",{text:"wait-for-mcp-fixture"});
    await mcpPanel.getByRole("status").filter({hasText:/正在等待 MCP · slow-fixture/}).waitFor();
  }finally{mcpReady.resolve();}
  await mcpPanel.getByText("1/2 已就绪").waitFor();
  await mcpPanel.getByText(/fixture connection refused/).waitFor();
  denyMcp=false;await mcpPanel.getByRole("button",{name:"重新连接 retry-fixture"}).click();
  await mcpPanel.getByText("2/2 已就绪").waitFor();
  await page.mouse.click(2,2);await page.keyboard.press("Escape");
  await mcpPanel.getByRole("button",{name:"关闭",exact:true}).click();
  await mcpPanel.waitFor({state:"hidden"});
  await page.screenshot({path:join(reviewDir,"mcp-closed.png"),animations:"disabled"});
  for(const width of [1280,375]){
    await page.setViewportSize({width,height:900});await mcpButton.click();
    await mcpPanel.getByText("1 个工具",{exact:false}).waitFor();
    const trigger=await mcpButton.boundingBox(),panel=await mcpPanel.boundingBox();
    const usage=await page.getByRole("button",{name:"上下文",exact:true}).boundingBox();
    assert.ok(trigger&&usage&&Math.abs(trigger.y-usage.y)<1&&trigger.x>=usage.x+usage.width&&trigger.x-usage.x-usage.width<=8);
    assert.ok(trigger&&panel&&Math.abs(panel.x-Math.max(8,trigger.x+trigger.width-panel.width))<1);
    assert.ok(await mcpPanel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.deepEqual(await mcpPanel.getByText("已就绪",{exact:true}).evaluateAll(rows=>rows.map(row=>row.clientHeight<=parseFloat(getComputedStyle(row).lineHeight))),[true,true]);
    await page.screenshot({path:join(reviewDir,"mcp-panel-"+width+".png"),animations:"disabled"});
    await mcpPanel.getByRole("button",{name:"关闭",exact:true}).click();
  }
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole("button",{name:"会话统计",exact:true}).click();
  await page.getByText("性能诊断",{exact:true}).click();
  const diagnostics=page.getByRole("dialog",{name:"会话统计"});
  await diagnostics.getByText("slow-start.ts · 加载",{exact:true}).waitFor();
  await diagnostics.getByText("slow-start.ts · 初始化",{exact:true}).waitFor();
  assert.equal(await page.getByText(/MCP servers need attention/).count(),0);
  assert.match(await diagnostics.innerText(),/较慢/);
  await diagnostics.getByText("MCP · slow-fixture",{exact:true}).waitFor();
  await page.screenshot({path:join(reviewDir,"session-diagnostics.png")});await diagnostics.getByRole("button",{name:"关闭",exact:true}).click();
  const tokenPill=page.getByRole("button",{name:"Token 用量",exact:true});
  await tokenPill.click();
  const tokenPanel=page.getByRole("dialog",{name:"Token 用量"});
  await tokenPanel.waitFor();
  await tokenPill.click();
  await tokenPanel.waitFor({state:"hidden"});
  const mcpDeadline=Date.now()+6000;
  const mcpDone=()=>timings().some(row=>row.sessionId===coldId&&row.server==="slow-fixture"&&row.phase==="mcp.tools/list"&&row.event==="end");
  while(!mcpDone()&&Date.now()<mcpDeadline)await new Promise(resolve=>setTimeout(resolve,50));
  const coldTimings=timings().filter(row=>row.sessionId===coldId&&row.event==="end");
  assert.ok(coldTimings.some(row=>row.plugin==="slow-start.ts"&&row.elapsedMs>=4900));
  assert.ok(coldTimings.some(row=>row.server==="slow-fixture"&&row.phase==="mcp.initialize"&&row.elapsedMs>=140));assert.ok(mcpDone());
  for(const phase of ["request.history","request.snapshot","plugins.discover","resources.reload","history.open","history.project","response.serialize"])assert.ok(coldTimings.some(row=>row.phase===phase),phase);

  const modelsBefore=await readFile(join(agent,"models.json"),"utf8");
  await page.getByRole("button",{name:"设置",exact:true}).click();
  const settings=page.getByRole("dialog",{name:"设置",exact:true});
  await settings.getByRole("button",{name:"模型管理",exact:true}).click();
  await settings.getByRole("button",{name:"接入供应商",exact:true}).click();
  const manual=page.getByRole("dialog",{name:"添加 / 导入模型",exact:true});
  await manual.getByRole("combobox",{name:"API 协议"}).click();
  await page.getByRole("option",{name:"openai-responses",exact:true}).click();
  await manual.getByLabel("模型 ID",{exact:true}).fill("gpt-5.4");
  await manual.getByText(/匹配 SDK 模型 openai\/gpt-5.4/).waitFor();
  assert.ok(await manual.getByLabel("支持图片输入").isChecked());
  assert.ok(await manual.getByLabel("支持思考").isChecked());
  await manual.getByLabel("上下文窗口").fill("32000");
  await manual.getByLabel("模型 ID",{exact:true}).fill("gpt-5.2");
  await manual.getByText(/匹配 SDK 模型 openai\/gpt-5.2/).waitFor();
  assert.equal(await manual.getByLabel("上下文窗口").inputValue(),"32000");
  await manual.getByRole("button",{name:"取消",exact:true}).click();
  await settings.getByRole("button",{name:"接入供应商",exact:true}).click();
  await page.getByRole("button",{name:/^内置 API Key/}).click();
  const auth=page.getByRole("dialog",{name:"内置供应商认证",exact:true});
  await auth.getByRole("combobox",{name:"内置供应商",exact:true}).click();
  await page.getByRole("option",{name:"DeepSeek (deepseek)",exact:true}).click();
  const keyInput=auth.getByLabel("API Key",{exact:true}),key="sk-deepseek-browser-fixture";
  assert.equal(await keyInput.getAttribute("type"),"text");
  await keyInput.fill(key);
  const catalogResponse=page.waitForResponse(response=>response.url().endsWith("/api/models")&&response.request().method()==="POST");
  await auth.getByRole("button",{name:"保存 API Key",exact:true}).click();
  const keySaveResponse=await catalogResponse;
  assert.ok(keySaveResponse.ok());assert.ok(!(await keySaveResponse.text()).includes(key));
  assert.deepEqual(JSON.parse(await readFile(join(agent,"auth.json"),"utf8")).deepseek,{type:"api_key",key});
  assert.equal(await readFile(join(agent,"models.json"),"utf8"),modelsBefore);
  const modelSelection=page.getByRole("dialog",{name:"选择启用模型",exact:true});
  const flash=modelSelection.getByRole("checkbox",{name:/deepseek-flash/});
  await flash.check();await modelSelection.getByRole("checkbox",{name:/deepseek-v4-pro/}).uncheck();
  await modelSelection.getByRole("button",{name:"保存选择",exact:true}).click();
  await modelSelection.waitFor({state:"hidden"});
  await settings.getByRole("button",{name:"关闭",exact:true}).click();
  await chooseModel("DeepSeek V4.1 Flash");await waitSaved();
  assert.match(await page.getByRole("button",{name:"选择模型",exact:true}).innerText(),/DeepSeek V4\.1 Flash/);

  await t.test("DeepSeek settings rotate the effective key in an existing session and preserve model selection",async()=>{
    const keySession=await request("/sessions",{workspaceId:workspace.id,mode:"standard",model:"deepseek/deepseek-flash"});
    const keySessionReady=page.waitForResponse(r=>r.url().endsWith(`/api/sessions/${keySession.id}`)&&r.request().method()==="GET"&&r.ok());
    await page.goto(`${url}/?sessionId=${keySession.id}`);await keySessionReady;
    await page.getByRole("button",{name:"选择模型",exact:true}).filter({hasText:"DeepSeek V4.1 Flash"}).waitFor();
    const sendKeyProbe=async(turn:number)=>{
      await editor.fill(`密钥测试 ${turn}`);
      await page.getByRole("button",{name:"发送任务",exact:true}).click();
      await page.getByRole("tabpanel",{name:"对话",exact:true}).getByText("回答已收到",{exact:true}).nth(turn-1).waitFor();
      await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
    };
    await sendKeyProbe(1);assert.deepEqual(deepseekAuth,[`Bearer ${key}`]);
    await page.getByRole("button",{name:"设置",exact:true}).click();
    await settings.getByRole("button",{name:"模型管理",exact:true}).click();
    const openDeepSeek=async()=>{
      await settings.getByRole("button",{name:"管理供应商 deepseek",exact:true}).click();
      await page.getByRole("menuitem",{name:"供应商设置",exact:true}).click();
      await providerDialog.locator("input:enabled").waitFor();
    };
    await openDeepSeek();
    const replacement=providerDialog.getByRole("textbox",{name:"API Key",exact:true}),updateKey=providerDialog.getByRole("button",{name:"更新 API Key",exact:true});
    assert.equal(await replacement.getAttribute("type"),"text");
    assert.equal(await replacement.inputValue(),key);assert.ok(await updateKey.isDisabled());
    await providerDialog.screenshot({path:join(reviewDir,"deepseek-existing-api-key.png")});
    await replacement.fill("   ");assert.ok(await updateKey.isDisabled());
    await replacement.fill("discarded-fixture");await providerDialog.getByRole("button",{name:"关闭",exact:true}).click();
    await openDeepSeek();assert.equal(await replacement.inputValue(),key);
    const nextKey="sk-deepseek-rotated-fixture";
    await replacement.fill(nextKey);
    await page.route("**/api/models",route=>route.fulfill({status:503,json:{error:"测试保存失败"}}),{times:1});
    await updateKey.click();await providerDialog.getByRole("alert").filter({hasText:"测试保存失败"}).waitFor();
    assert.equal(await replacement.inputValue(),nextKey);
    assert.equal(JSON.parse(await readFile(join(agent,"auth.json"),"utf8")).deepseek.key,key);
    await updateKey.click();
    await providerDialog.getByRole("status").filter({hasText:"API Key 已更新"}).waitFor();
    assert.equal(await replacement.inputValue(),nextKey);assert.ok(await updateKey.isDisabled());
    await providerDialog.screenshot({path:join(reviewDir,"deepseek-key-settings.png")});
    assert.deepEqual(JSON.parse(await readFile(join(agent,"auth.json"),"utf8")).deepseek,{type:"api_key",key:nextKey});
    assert.equal(await readFile(join(agent,"models.json"),"utf8"),modelsBefore);
    const rotatedCatalog=await request("/models");
    assert.deepEqual(rotatedCatalog.selection.deepseek,["deepseek-flash"]);assert.equal(rotatedCatalog.globalDefault,"mock/mock");
    assert.ok(!JSON.stringify(rotatedCatalog).includes(nextKey));
    await providerDialog.getByRole("button",{name:"关闭",exact:true}).click();
    await settings.getByRole("button",{name:"关闭",exact:true}).click();
    await sendKeyProbe(2);assert.deepEqual(deepseekAuth,[`Bearer ${key}`,`Bearer ${nextKey}`]);

    const overrides=JSON.parse(modelsBefore);
    overrides.providers.deepseek={baseUrl:`http://127.0.0.1:${(model.address() as {port:number}).port}/v1`,apiKey:"fallback-fixture"};
    await writeFile(join(agent,"models.json"),JSON.stringify(overrides));
    try {
      await page.getByRole("button",{name:"设置",exact:true}).click();
      await settings.getByRole("button",{name:"模型管理",exact:true}).click();
      await openDeepSeek();
      assert.equal(await replacement.inputValue(),nextKey);
      const overrideKey="sk-deepseek-override-fixture";
      await replacement.fill(overrideKey);await updateKey.click();
      await providerDialog.getByRole("status").filter({hasText:"API Key 已更新"}).waitFor();
      await providerDialog.getByRole("button",{name:"关闭",exact:true}).click();
      await settings.getByRole("button",{name:"管理供应商 deepseek",exact:true}).click();
      await page.getByRole("menuitem",{name:"编辑 API 连接",exact:true}).click();
      const fallback=providerDialog.getByRole("textbox",{name:"备用 API Key",exact:true});
      assert.equal(await fallback.inputValue(),"fallback-fixture");
      assert.equal(await providerDialog.getByLabel("API 地址",{exact:true}).inputValue(),overrides.providers.deepseek.baseUrl);
      assert.deepEqual(JSON.parse(await readFile(join(agent,"models.json"),"utf8")),overrides);
      await providerDialog.getByRole("button",{name:"关闭",exact:true}).click();
      await settings.getByRole("button",{name:"关闭",exact:true}).click();
      await sendKeyProbe(3);assert.deepEqual(deepseekAuth,[`Bearer ${key}`,`Bearer ${nextKey}`,`Bearer ${overrideKey}`]);
    } finally { await writeFile(join(agent,"models.json"),modelsBefore); }
  });

  await t.test("llama.cpp router lists chat models and sends the selected template effort",async()=>{
    const baseUrl=`http://127.0.0.1:${(model.address() as {port:number}).port}`;
    const session=await request("/sessions",{workspaceId:workspace.id,mode:"minimal",model:"mock/mock"});
    await page.goto(`${url}/?sessionId=${session.id}`);
    await page.getByRole("button",{name:"设置",exact:true}).click();
    await settings.getByRole("button",{name:"模型管理",exact:true}).click();
    await settings.getByRole("button",{name:"接入供应商",exact:true}).click();
    await page.getByRole("button",{name:/^内置 API Key/}).click();
    await auth.getByRole("combobox",{name:"内置供应商",exact:true}).click();
    await page.getByRole("option",{name:"llama.cpp (llama.cpp)",exact:true}).click();
    const address=auth.getByLabel("llama.cpp 服务地址");
    await address.fill(baseUrl+"/v1");
    const saved=page.waitForResponse(r=>r.url().endsWith("/api/models")&&r.request().method()==="POST");
    await auth.getByRole("button",{name:"连接并获取模型"}).click();
    const catalog=await (await saved).json();assert.ok(catalog.models,catalog.error);
    const local=catalog.models.filter((m:any)=>m.provider==="llama.cpp");
    assert.deepEqual(local.map((m:any)=>m.id),["lab/qwen:q4","sleeping","cache/model:Q4"]);
    assert.deepEqual(local.map((m:any)=>m.thinkingLevels),[["off","low","medium","xhigh"],["off","medium"],["off"]]);
    assert.equal(local[0].contextWindow,32768);
    assert.deepEqual(await request("/models/api-key?provider=llama.cpp"),{baseUrl,key:""});
    await modelSelection.getByRole("checkbox",{name:/lab\/qwen:q4 · preset/}).check();
    await modelSelection.getByRole("button",{name:"保存选择",exact:true}).click();
    await modelSelection.waitFor({state:"hidden"});
    await settings.getByRole("button",{name:"关闭",exact:true}).click();
    await chooseModel("lab/qwen:q4");await openThinking();
    assert.deepEqual(await page.getByRole("menuitemradio").allTextContents(),["Off","Low","Medium","XHigh"]);
    await page.getByRole("menuitemradio",{name:"XHigh",exact:true}).click();await waitSaved();
    await editor.fill("llama.cpp reasoning fixture");
    await page.getByRole("button",{name:"发送任务",exact:true}).click();
    await page.getByRole("tabpanel",{name:"对话",exact:true}).getByText("回答已收到",{exact:true}).waitFor();
    assert.equal(requests.at(-1).model,"lab/qwen:q4");
    assert.deepEqual(requests.at(-1).chat_template_kwargs,{enable_thinking:true,reasoning_effort:"xhigh"});
    llamaLevels=["none","high"];
    await request("/models",{operation:"api_key",provider:"llama.cpp",baseUrl,key:""});
    await openThinking();await page.getByRole("menuitemradio",{name:"High",exact:true}).click();await waitSaved();
    assert.equal((await request("/sessions/"+session.id)).thinking,"high");
  });

  await t.test("context meter warns near the limit and shows the most recent compaction",async()=>{
    const fixture=await request("/sessions",{workspaceId:workspace.id,mode:"minimal",model:"mock/mock"});
    const tab=await context.newPage();tab.setDefaultTimeout(8000);
    try{
      await tab.route("**/api/sessions/"+fixture.id,async route=>{
        const response=await route.fetch(),data=await response.json();
        data.stats.contextUsage={tokens:9000,contextWindow:10000,percent:90};
        data.messages=[{role:"compactionSummary",summary:"test",tokensBefore:8000,estimatedTokensAfter:1700}];
        await route.fulfill({response,json:data});
      });
      await tab.goto(url+"/?sessionId="+fixture.id);
      const meter=tab.getByRole("button",{name:"上下文",exact:true});await meter.filter({hasText:"上下文 90%"}).click();
      const panel=tab.getByRole("dialog",{name:"上下文",exact:true});
      await panel.getByText(/上下文即将用满/).waitFor();
      assert.match(await panel.innerText(),/最近一次压缩.*8,000 tok.*1,700 tok/);
    }finally{await tab.close();}
  });

  const todoSession=await request("/sessions",{workspaceId:workspace.id,mode:"standard",model:"mock/mock"});
  const loadedTodoSession=page.waitForResponse(r=>r.url().endsWith(`/api/sessions/${todoSession.id}`)&&r.request().method()==="GET"&&r.ok());
  await page.goto(`${url}/?sessionId=${todoSession.id}`);await loadedTodoSession;
  const todoSummary=page.locator("summary").filter({hasText:"待办清单"});
  const todoList=page.locator("details").filter({has:todoSummary});
  const todoItem=todoList.getByText("核对构建结果",{exact:true});
  const goalCard=page.getByRole("region",{name:"会话目标",exact:true});
  const goalStatus=goalCard.getByRole("status");
  const goalMenu=goalCard.getByRole("button",{name:"目标操作",exact:true});
  const stopGoalRun=page.getByRole("button",{name:"停止运行及所有子任务",exact:true});
  assert.equal(await todoList.count(),0);
  assert.equal(await goalCard.count(),0);
  await request(`/sessions/${todoSession.id}/prompt`,{text:`/goal ${goalObjective}`});
  try {
    await goalStatus.getByText("进行中",{exact:true}).waitFor();
    await todoItem.waitFor();
    await todoSummary.getByText("0/1 已完成",{exact:true}).waitFor();
    await todoSummary.press("Enter");
    await todoItem.waitFor({state:"hidden"});
    const savedDraft=page.waitForResponse(r=>r.url().endsWith(`/api/sessions/${todoSession.id}`)&&r.request().method()==="PATCH"&&r.request().postDataJSON()?.draft==="草稿保留");
    await editor.fill("草稿保留");await savedDraft;
    await goalMenu.press("Enter");
    await page.getByRole("menuitem",{name:"暂停目标",exact:true}).press("Enter");
    await goalStatus.getByText("已暂停",{exact:true}).waitFor();
    assert.ok(await stopGoalRun.isVisible(),"pause takes effect during the current model turn");
  } finally { releaseTodo(); }
  await todoSummary.getByText("1/1 已完成",{exact:true}).waitFor();
  await stopGoalRun.waitFor({state:"detached"});
  await goalMenu.click();
  try {
    await page.getByRole("menuitem",{name:"继续目标",exact:true}).click();
    await goalStatus.getByText("进行中",{exact:true}).waitFor();
  } finally { releaseGoal(); }
  await goalStatus.getByText("已完成",{exact:true}).waitFor();
  assert.equal(await todoItem.isVisible(),false,"live completion preserves the fold state");
  await todoSummary.click();
  await todoList.getByText("已完成：",{exact:true}).waitFor();
  await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  await page.setViewportSize({width:375,height:812});
  await page.reload();
  await todoItem.waitFor();
  await goalStatus.getByText("已完成",{exact:true}).waitFor();
  assert.equal(await goalCard.locator("p").textContent(),goalObjective,"the restored objective preserves line breaks");
  const goalY=(await goalCard.boundingBox())!.y,todoY=(await todoSummary.boundingBox())!.y;
  assert.ok(goalY<todoY&&todoY<(await editor.boundingBox())!.y,"the goal precedes the checklist and composer on mobile");
  assert.equal((await request(`/sessions/${todoSession.id}/composer`)).text,"草稿保留");
  await goalMenu.click();
  assert.equal(await page.getByRole("menuitem",{name:"继续目标",exact:true}).count(),0);
  await page.getByRole("menuitem",{name:"清除目标",exact:true}).click();
  await goalCard.waitFor({state:"detached"});
  assert.equal((await request(`/sessions/${todoSession.id}/composer`)).text,"草稿保留");
  assert.ok(await todoItem.isVisible(),"clearing the goal leaves the current checklist available");
  await request(`/sessions/${todoSession.id}/prompt?wait=1`,{text:"下一轮对话"});
  await todoList.waitFor({state:"detached"});

  assert.doesNotMatch(stderr,/timing-fixture-secret|Saved history before startup/);
  console.log(`Composer visual fixtures: ${temp}`);assert.deepEqual(errors,[]);
});
