import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdtemp,realpath,mkdir,writeFile,readFile,unlink,copyFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename,join,resolve} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {chromium} from "playwright-core";

test("composer: project file search, references, file paste, reasoning sync and interactive questions",{timeout:120000},async t=>{
  const executablePath=[process.env.PI_DESK_BROWSER_EXECUTABLE,"C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/chromium","/usr/bin/google-chrome"].find(path=>path&&existsSync(path));
  if(!executablePath){t.skip("Chrome / Edge / Chromium unavailable");return;}
  const temp=await realpath(await mkdtemp(join(tmpdir(),"pi-desk-composer-"))),project=join(temp,"project"),agent=join(temp,"agent");
  await mkdir(join(project,"src"),{recursive:true});await mkdir(join(project,"docs"));await mkdir(agent);
  for(const path of ["src/app.tsx","docs/app.tsx","docs/设计 (草稿) [v1].md"])await writeFile(join(project,path),"fixture content");
  await writeFile(join(project,"AGENTS.md"),"Project instructions fixture");
  const answers:string[]=[],requests:any[]=[];
  const goalObjective="核对发布准备\n确认构建结果";
  let releaseSwitch!:()=>void,startedSwitch!:()=>void;const switchGate=new Promise<void>(resolve=>releaseSwitch=resolve),switchStarted=new Promise<void>(resolve=>startedSwitch=resolve);t.after(()=>releaseSwitch());
  let releaseFork!:()=>void;const forkGate=new Promise<void>(resolve=>releaseFork=resolve);t.after(()=>releaseFork());
  let releaseChild!:()=>void;const childGate=new Promise<void>(resolve=>releaseChild=resolve);t.after(()=>releaseChild());
  let retryAttempts=0,releaseRetry!:()=>void;const retryGate=new Promise<void>(resolve=>releaseRetry=resolve);t.after(()=>releaseRetry());
  let releaseTodo!:()=>void;const todoGate=new Promise<void>(resolve=>releaseTodo=resolve);t.after(()=>releaseTodo());
  let releaseGoal!:()=>void;const goalGate=new Promise<void>(resolve=>releaseGoal=resolve);t.after(()=>releaseGoal());
  const model=createServer(async(req,res)=>{
    if(req.url==="/mcp"&&req.method!=="POST"){res.writeHead(405).end();return;}
    let body="";for await(const chunk of req)body+=chunk;const request=JSON.parse(body);
    if(req.url==="/mcp"){
      if(req.headers.authorization!=="Bearer timing-fixture-secret"){res.writeHead(401).end();return;}
      if(request.id===undefined){res.writeHead(202).end();return;}
      if(request.method==="initialize")await new Promise(resolve=>setTimeout(resolve,150));
      const result=request.method==="initialize"?{protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"timing",version:"1"}}:{tools:[]};
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({jsonrpc:"2.0",id:request.id,result}));return;
    }
    const last=request.messages.at(-1);requests.push(request);
    const retry=last.role==="user"&&JSON.stringify(last).includes("live-retry-fixture");
    if(retry&&++retryAttempts===1){res.writeHead(503,{"Content-Type":"application/json"}).end(JSON.stringify({error:{message:"Service temporarily unavailable"}}));return;}
    if(last.role!=="tool"&&JSON.stringify(last).includes("live-switch")){startedSwitch();await switchGate;}
    if(last.role!=="tool"&&JSON.stringify(last).includes("question-delegate-child"))await childGate;
    const userPrompt=last.role==="user"?JSON.stringify(last):"";
    const goalId=userPrompt.includes("The user explicitly resumed the paused /goal.")
      ? /<goal_id>([^<]+)<\/goal_id>/.exec(userPrompt)?.[1] : undefined;
    const todoAdd=!goalId&&userPrompt.includes("核对发布准备");
    const todoToggle=last.role==="tool"&&last.content==="Added todo #1: 核对构建结果";
    if(todoToggle)await todoGate;
    if(goalId)await goalGate;
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    if(retry||last.role!=="tool"&&JSON.stringify(last).includes("live-fork")){
      res.write(`data: ${JSON.stringify({id:"fixture",object:"chat.completion.chunk",created:1,model:"mock",choices:[{index:0,delta:{role:"assistant",content:retry?"retry-streaming-fixture":"fork-streaming-fixture"},finish_reason:null}]})}\n\n`);
      await (retry?retryGate:forkGate);
    }
    const switching=last.role!=="tool"&&JSON.stringify(last).includes("live-switch");
    const tool=goalId||todoAdd||todoToggle||switching||last.role!=="tool"&&JSON.stringify(last).includes("question-");
    if(last.role==="tool")answers.push(last.content);
    const delegated=last.role!=="tool"&&JSON.stringify(last).includes("question-delegate");
    const args=switching?{path:"src/app.tsx"}:delegated?{tasks:[{task:JSON.stringify(last).includes("question-delegate-child")?"question-choice":"question-delegate-child",mode:"standard",access:"read"}]}:{question:"请选择实现方式",...(JSON.stringify(last).includes("question-choice")?{options:["最小修改","完整重写"]}:{})};
    const call=goalId?{id:"goal-complete",name:"goal_complete",args:{goal_id:goalId,summary:"发布检查通过"}}
      :todoAdd?{id:"todo-add",name:"todo",args:{action:"add",text:"核对构建结果"}}
      :todoToggle?{id:"todo-toggle",name:"todo",args:{action:"toggle",id:1}}
      :{id:"ask",name:switching?"read":delegated?"subagent":"request_user_input",args};
    for(const chunk of [{choices:[{index:0,delta:tool?{role:"assistant",tool_calls:[{index:0,id:call.id,type:"function",function:{name:call.name,arguments:JSON.stringify(call.args)}}]}:{role:"assistant",content:"回答已收到"},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:tool?"tool_calls":"stop"}]},{choices:[],usage:{prompt_tokens:10,completion_tokens:3,total_tokens:13}}])res.write(`data: ${JSON.stringify({id:"fixture",object:"chat.completion.chunk",created:1,model:"mock",...chunk})}\n\n`);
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
  await writeFile(join(project,".pi","extensions","slash-extension.ts"),`export default pi => { pi.registerCommand("slash-extension", { description: "Extension fixture", handler() {} }); pi.on("before_agent_start", (event, ctx) => { if (event.prompt === "question-delegate-child") ctx.ui.setWorkingMessage("正在检查子任务"); }); };`);
  const child=spawn(process.execPath,[resolve("dist/server.js"),"--port","0","--no-open"],{windowsHide:true,env:{...process.env,DEEPSEEK_API_KEY:"",PI_DESK_SESSION_TIMING:"1",PI_DESK_DIR:join(temp,"desk"),PI_CODING_AGENT_DIR:agent,PI_CODING_AGENT_SESSION_DIR:join(agent,"sessions")},stdio:["ignore","pipe","pipe"]});
  let stderr="";child.stderr.setEncoding("utf8").on("data",chunk=>stderr+=chunk);
  const timings=()=>stderr.split(/\r?\n/).filter(line=>line.startsWith("[session-timing] ")&&line.endsWith("}")).map(line=>JSON.parse(line.slice(17)));
  t.after(async()=>{if(child.exitCode===null){const exited=once(child,"exit");child.kill();await exited;}});
  let stdout="";
  const launchUrl=await new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("production server startup timeout")),15000);child.once("error",reject);child.stdout.on("data",chunk=>{stdout+=String(chunk);const match=/http:\/\/127\.0\.0\.1:\d+\/\?secret=[\w-]{43}(?=\r?\n)/.exec(stdout);if(match){clearTimeout(timer);resolve(match[0]);}});child.once("exit",code=>{clearTimeout(timer);reject(Error(`production server exited: ${code}`));});});
  const url=new URL(launchUrl).origin;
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
  await page.reload();await page.getByRole("button",{name:"选择模型",exact:true}).click();const failedThinking=page.getByRole("menuitem",{name:"推理等级",exact:true});await page.waitForFunction(()=>document.querySelector('[aria-label="推理等级"]')?.textContent?.includes("加载失败"));assert.equal(await failedThinking.isDisabled(),false);await failedThinking.click();
  failCatalog=false;await page.getByRole("menuitem",{name:"重新加载模型",exact:true}).click();await page.unroute("**/api/models{,?*}");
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
    await settings.getByRole("navigation",{name:"设置",exact:true}).getByRole("button",{name:"角色",exact:true}).click();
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
  await settingsNav.getByRole("button",{name:"agent设置",exact:true}).click();
  await roleSettings.getByRole("heading",{name:"Agent 模式",exact:true}).waitFor();
  assert.equal(await roleSettings.getByRole("heading",{name:/子 Agent/}).count(),0);
  assert.equal(await roleSettings.getByRole("button",{name:"新建角色",exact:true}).count(),0);
  await settingsNav.getByRole("button",{name:"角色",exact:true}).click();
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
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  await page.setViewportSize({width:375,height:812});
  assert.ok((await rolePicker.boundingBox())!.x>(await modePicker.boundingBox())!.x);
  await rolePicker.click();await page.getByRole("menuitemradio",{name:roleName,exact:true}).click();
  assert.match(await rolePicker.innerText(),new RegExp(roleName));
  await page.setViewportSize({width:1280,height:900});
  const commandPicker=page.getByRole("listbox",{name:"指令搜索结果"});
  await editor.fill("/");
  await commandPicker.waitFor();
  await commandPicker.getByRole("option",{name:/设置目标/}).waitFor();
  await editor.press("Escape");assert.equal(await commandPicker.count(),0);assert.equal((await editor.innerText()).trim(),"/");
  const invalid=await authenticatedFetch(url+"/api/sessions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({workspaceId:workspace.id,mode:"minimal",model:"mock/plain",thinking:"high"})});assert.equal(invalid.status,400);assert.equal((await request("/state")).sessions.length,0);
  await editor.fill("new-session-fixture");const created=page.waitForResponse(response=>response.url().endsWith("/api/sessions")&&response.request().method()==="POST");await page.getByRole("button",{name:"发送任务",exact:true}).click();const session=await(await created).json();
  await page.getByRole("button",{name:"停止运行及所有子任务",exact:true}).waitFor({state:"detached"});await page.getByText("回答已收到",{exact:true}).waitFor();
  const {record:exportRecord}=await request(`/sessions/${session.id}`);
  assert.equal(exportRecord.roleId,roleName);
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
  const streamingReply=page.locator("article").filter({hasText:"fork-streaming-fixture"});await streamingReply.waitFor();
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
    await page.waitForFunction(id=>localStorage.getItem("pi-desk.active")===id,branch.id);
    assert.equal((await request(`/sessions/${branch.id}`)).messages.at(-1).entryId,entry.entryId,"fork ends at the selected historical message");
    assert.equal((await request(`/sessions/${session.id}`)).record.status,"running");assert.equal(await readFile(parent.record.sessionPath,"utf8"),source,"fork never rewrites the live parent");
    await page.getByTitle(parent.record.title,{exact:true}).click();await streamingReply.waitFor();
  }
  for(const operation of ["edit","delete","exclude"]){const response=await authenticatedFetch(url+`/api/sessions/${session.id}/message`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({entryId:reply.entryId,operation,text:"blocked while running"})});assert.equal(response.status,400);}
  await page.getByRole("button",{name:`更多操作：${parent.record.title}`,exact:true}).focus();await page.keyboard.press("Enter");
  assert.equal(await page.getByRole("menuitem",{name:"分叉会话",exact:true}).isEnabled(),true);
  const latestFork=page.waitForResponse(r=>r.url().endsWith(`/sessions/${session.id}/fork`)&&r.request().method()==="POST");await page.getByRole("menuitem",{name:"分叉会话",exact:true}).click();const latestResponse=await latestFork;assert.equal(latestResponse.status(),200);const latestBranch=await latestResponse.json();branchIds.push(latestBranch.id);
  await page.waitForFunction(id=>localStorage.getItem("pi-desk.active")===id,latestBranch.id);
  assert.ok(!(await request(`/sessions/${latestBranch.id}`)).messages.some((m:any)=>JSON.stringify(m.content).includes("fork-streaming-fixture")));
  const branchFiles=await Promise.all(branchIds.map(async id=>{const snapshot=await request(`/sessions/${id}`);return {path:snapshot.record.sessionPath,text:await readFile(snapshot.record.sessionPath,"utf8")};}));
  assert.equal((await request(`/sessions/${session.id}`)).record.status,"running");releaseFork();
  const forkDeadline=Date.now()+8000;let completed;do{completed=await request(`/sessions/${session.id}`);if(completed.record.status!=="running")break;await new Promise(resolve=>setTimeout(resolve,25));}while(Date.now()<forkDeadline);
  assert.equal(completed.record.status,"idle");assert.ok(JSON.stringify(completed.messages.at(-1).content).includes("fork-streaming-fixture回答已收到"),"the parent completes after switching to a fork");
  for(const branch of branchFiles)assert.equal(await readFile(branch.path,"utf8"),branch.text,"later parent output never enters existing forks");
  await page.getByTitle(parent.record.title,{exact:true}).click();await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  await manageRoles();await roleSettings.getByRole("button",{name:`删除角色 ${roleName}`,exact:true}).click();
  await page.getByRole("dialog",{name:"删除角色",exact:true}).getByRole("button",{name:"确认删除",exact:true}).click();
  await roleDetails.waitFor({state:"detached"});
  await defaultRoleDetails.waitFor();
  await roleSettings.getByRole("button",{name:"关闭",exact:true}).click();
  assert.match(await rolePicker.innerText(),/默认/);
  const afterRoleDeletion=await request(`/sessions/${session.id}`);
  assert.equal(afterRoleDeletion.record.roleId,undefined);assert.doesNotMatch(afterRoleDeletion.systemPrompt,/role fixture/i);
  // Windows native file drops retain their absolute paths; blob-only pastes get a real cached path.
  const nativePath=join(project,"docs","设计 (草稿) [v1].md").replaceAll("\\","/");
  await page.route("**/api/files/*/attach",async route=>{if(route.request().postDataJSON().clipboard)await route.fulfill({json:{paths:[nativePath]}});else await route.continue();});
  await editor.click();await editor.evaluate(element=>element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:new DataTransfer()})));
  await page.getByRole("button",{name:`预览文件：${nativePath}`,exact:true}).waitFor();
  await editor.click();await editor.press("ControlOrMeta+a");await editor.press("Backspace");await page.unroute("**/api/files/*/attach");
  await page.route("**/api/files/*/attach",async route=>{if(route.request().postDataJSON().clipboard)await route.fulfill({json:{paths:[]}});else await route.continue();});
  const uploaded=page.waitForResponse(response=>response.url().endsWith(`/files/${workspace.id}/attach`)&&response.request().postDataJSON().files);
  await editor.evaluate(element=>{const data=new DataTransfer();data.items.add(new File(["pasted fixture"],"粘贴文件.txt",{type:"text/plain"}));element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));});
  const cached=(await(await uploaded).json()).paths[0];assert.equal(await readFile(cached,"utf8"),"pasted fixture");
  await page.getByRole("button",{name:`预览文件：${cached.replaceAll("\\","/")}`,exact:true}).waitFor();
  await editor.click();await editor.press("ControlOrMeta+a");await editor.press("Backspace");await page.unroute("**/api/files/*/attach");
  await editor.evaluate((element,path)=>{const data=new DataTransfer();data.setData("text/plain",`"${path}"`);element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));},nativePath);
  await page.getByRole("button",{name:`预览文件：${nativePath}`,exact:true}).waitFor();
  await new Promise(resolve=>setTimeout(resolve,750));await page.reload();
  assert.equal(await editor.getByRole("button",{name:`预览文件：${nativePath}`,exact:true}).innerText(),nativePath);
  await editor.click();await editor.press("ControlOrMeta+a");await editor.press("Backspace");
  await page.setViewportSize({width:375,height:812});
  const homePath="~/pentest/refer/ARTEX",longPath=`~/pentest/${"long-folder".repeat(15)}/ARTEX`;
  await editor.evaluate((element,text)=>{const data=new DataTransfer();data.setData("text/plain",text);element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));},`${homePath}\n${longPath}`);
  assert.equal(await editor.getByRole("button",{name:`预览文件：${homePath}`,exact:true}).innerText(),homePath);
  const longLabel=editor.getByRole("button",{name:`预览文件：${longPath}`,exact:true}).locator("span");
  assert.equal(await longLabel.textContent(),longPath);
  assert.equal(await longLabel.evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);return range.getClientRects().length>1&&element.scrollWidth<=element.clientWidth;}),true,"the whole path wraps inside a narrow composer");
  await page.setViewportSize({width:1280,height:900});
  await editor.click();await editor.press("ControlOrMeta+a");await editor.press("Backspace");
  await editor.evaluate(element=>{const data=new DataTransfer();data.setData("text/plain","/todo");element.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));});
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
  await sidebar.getByRole("button",{name:/^Empty draft/}).click();await switched;assert.equal((await editor.innerText()).trim(),"");await editor.press("ControlOrMeta+z");assert.equal((await editor.innerText()).trim(),"");
  await sidebar.getByRole("button",{name:/^File reference draft/}).click();await page.getByRole("button",{name:`预览文件：${special}`,exact:true}).waitFor();
  await page.reload();await page.getByRole("button",{name:`预览文件：${special}`,exact:true}).waitFor();
  await page.getByRole("button",{name:"添加文件或调用指令",exact:true}).click();await page.getByRole("menuitem",{name:"引用项目文件",exact:true}).click();await picker.waitFor();
  const emptySearch=page.waitForResponse(response=>new URL(response.url()).searchParams.get("search")==="does-not-exist"&&response.ok());
  await page.keyboard.insertText("does-not-exist");assert.deepEqual((await (await emptySearch).json()).matches,[]);
  await picker.getByText("未找到匹配文件，试试文件名或路径。",{exact:true}).waitFor();
  await editor.press("Enter");assert.equal(await picker.count(),1);await editor.press("Escape");assert.equal(await picker.count(),0);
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
      await page.screenshot({path:join(temp,"question-desktop.png")});await page.setViewportSize({width:375,height:812});
      const bounds=await card.boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=375,"question card fits narrow screens");
      await page.screenshot({path:join(temp,"question-mobile.png")});await page.setViewportSize({width:1280,height:900});
      await page.reload();await card.waitFor();await toolRows.waitFor();assert.equal(await toolRows.count(),1);
      assert.match(await toolRows.locator("summary").innerText(),/执行中/);assert.match(await toolRows.innerText(),/调用参数/);
      const runningRow=await toolRows.elementHandle();
      await card.getByRole("button",{name:"最小修改",exact:true}).click();
      await page.waitForFunction(row=>row?.querySelector("summary")?.textContent?.includes("完成"),runningRow);
      assert.equal(await toolRows.count(),1,"completion updates the existing tool row without adding a result row");
      assert.equal(await runningRow!.evaluate(row=>row.isConnected),true,"the running tool row stays mounted");
      await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
      await page.getByRole("tabpanel",{name:"对话",exact:true}).getByLabel(/展开或收起执行过程/).click();
      await toolRows.locator("summary").click();assert.match(await toolRows.innerText(),/调用参数[\s\S]*执行结果[\s\S]*最小修改/);
      await page.screenshot({path:join(temp,"tool-call-completed.png")});
      await page.reload();await editor.waitFor();await page.getByRole("tabpanel",{name:"对话",exact:true}).getByLabel(/展开或收起执行过程/).click();
      await toolRows.waitFor();assert.equal(await toolRows.count(),1);assert.match(await toolRows.locator("summary").innerText(),/完成/);
    }
    else if(scenario==="delegate"){
      const pending=page.getByRole("region",{name:"待回复",exact:true});
      await pending.getByRole("button",{name:/请选择实现方式/}).waitFor();
      await page.getByRole("region",{name:"工作区会话"}).getByTitle("new-session-fixture · 分支",{exact:true}).first().click();
      await card.waitFor({state:"detached"});
      await pending.getByRole("button",{name:/请选择实现方式/}).click();
      await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-label")==="提问回答");
      await card.getByRole("button",{name:"最小修改",exact:true}).click();
      await pending.waitFor({state:"detached"});
    }
    else if(scenario==="text"){await answer.fill("使用现有组件");await answer.press("Enter");}
    else if(scenario==="cancel")await card.getByRole("button",{name:"取消提问",exact:true}).click();
    else await page.getByRole("button",{name:"停止运行及所有子任务",exact:true}).click();
    await card.waitFor({state:"detached"});await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  }
  assert.ok(answers.some(answer=>answer.includes("最小修改")));assert.ok(answers.some(answer=>answer.includes("使用现有组件")));assert.ok(answers.some(answer=>answer.includes("cancelled")));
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
  // Repeated retry failures collapse visually; their native entries and final action target survive.
  const {SessionManager}=await import("@earendil-works/pi-coding-agent"),retryHistory=SessionManager.create(project,join(agent,"sessions"));
  const firstRetryUser=retryHistory.appendMessage({role:"user",content:"Repeated connection errors",timestamp:Date.now()});retryHistory.appendSessionInfo("Repeated connection errors");
  const appendFailures=(count:number,errorMessage="Connection error.",excludeAll=false,content:any[]=[])=>{let id="";for(let i=0;i<count;i++){id=retryHistory.appendMessage({role:"assistant",api:"openai-completions",provider:"mock",model:"mock",stopReason:"error",usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},content,errorMessage,timestamp:Date.now()});if(excludeAll||i<count-1)retryHistory.appendContextEdit(id,null);}return id;};
  const lastFailure=appendFailures(4);
  const nextRetryUser=retryHistory.appendMessage({role:"user",content:"Separate retry round",timestamp:Date.now()});retryHistory.appendContextEdit(nextRetryUser,null);const excludedFailure=appendFailures(1,"Connection error.: Client network socket disconnected before secure TLS connection was established (ECONNRESET)",true);
  const interruptedUser=retryHistory.appendMessage({role:"user",content:"Interrupted retries",timestamp:Date.now()});appendFailures(2,"Connection error.",true);
  appendFailures(1,"Connection error.",false,[{type:"toolCall",id:"retry-read",name:"read",arguments:{path:"src/app.tsx"}}]);
  retryHistory.appendMessage({role:"toolResult",toolCallId:"retry-read",toolName:"read",content:[{type:"text",text:"retry tool result"}],isError:false,timestamp:Date.now()});
  appendFailures(2,"Connection error.",true);appendFailures(1,"Request timeout.");appendFailures(1,"Connection error.",false,[{type:"text",text:"Partial answer before failure"}]);appendFailures(1);
  retryHistory.appendCompaction("Retry compaction boundary",interruptedUser,1000);appendFailures(1);
  const recoveredUser=retryHistory.appendMessage({role:"user",content:"Recovered retry round",timestamp:Date.now()});appendFailures(3,"Connection error.",true);
  const successfulReply={...(retryHistory.getEntry(lastFailure) as any).message,stopReason:"stop",errorMessage:undefined,content:[{type:"text",text:"Retry recovered successfully"}],timestamp:Date.now()};retryHistory.appendMessage(successfulReply);
  const failedAgainUser=retryHistory.appendMessage({role:"user",content:"Later failed retry round",timestamp:Date.now()});appendFailures(2);
  const retryPath=retryHistory.getSessionFile()!,retryBytes=await readFile(retryPath,"utf8"),discovered=await request("/discover",{});
  assert.equal(discovered.sessions.find((record:any)=>record.id===retryHistory.getSessionId())?.workspaceId,workspace.id);
  await page.getByTitle("Repeated connection errors",{exact:true}).click();
  const retryConversation=page.getByRole("tabpanel",{name:"对话",exact:true}),firstRetryTurn=retryConversation.locator(`[data-message-id="${firstRetryUser}"]`);
  await firstRetryTurn.getByText("连续出现 4 次",{exact:false}).waitFor();
  assert.equal(await firstRetryTurn.locator("article").count(),2);assert.equal(await firstRetryTurn.getByText("已从上下文排除",{exact:true}).count(),0,"the merged error uses the final attempt's context state");
  const excludedTurn=retryConversation.locator(`[data-message-id="${nextRetryUser}"]`);
  const connectionFailure=excludedTurn.locator("article").filter({hasText:"ECONNRESET"});await connectionFailure.waitFor();
  assert.equal(await connectionFailure.getByText("已从上下文排除",{exact:true}).count(),0,"connection errors with details hide the exclusion note");
  assert.equal(await excludedTurn.locator("article").filter({hasText:"Separate retry round"}).getByText("已从上下文排除",{exact:true}).count(),1,"ordinary excluded messages retain their note");
  const interrupted=retryConversation.locator(`[data-message-id="${interruptedUser}"]`);await interrupted.getByLabel(/展开或收起执行过程/).click();
  assert.equal(await interrupted.getByText("连续出现 2 次",{exact:false}).count(),2,"tool calls split repeated error groups");await interrupted.getByText("Request timeout.",{exact:true}).waitFor();await interrupted.getByText("Partial answer before failure",{exact:true}).waitFor();
  const recoveredTurn=retryConversation.locator(`[data-message-id="${recoveredUser}"]`);await recoveredTurn.getByText("Retry recovered successfully",{exact:true}).waitFor();assert.equal(await recoveredTurn.locator("article").count(),2,"a completed retry hides earlier connection errors in its own turn");assert.equal(await recoveredTurn.getByText("Connection error.",{exact:false}).count(),0);
  await retryConversation.locator(`[data-message-id="${failedAgainUser}"]`).getByText("连续出现 2 次",{exact:false}).waitFor();
  const retryFork=page.waitForResponse(r=>r.url().endsWith(`/sessions/${retryHistory.getSessionId()}/fork`));await firstRetryTurn.getByRole("button",{name:"fork",exact:true}).last().click();const retryBranch=await(await retryFork).json();
  assert.equal((await request(`/sessions/${retryBranch.id}`)).messages.at(-1).entryId,lastFailure,"merged actions target the final failed attempt");
  await page.getByTitle("Repeated connection errors",{exact:true}).click();await page.reload();await firstRetryTurn.getByText("连续出现 4 次",{exact:false}).waitFor();
  const retrySnapshot=await request(`/sessions/${retryHistory.getSessionId()}`);assert.equal(retrySnapshot.messages.find((m:any)=>m.entryId===excludedFailure).contextExcluded,true,"hiding the note preserves the actual exclusion");assert.equal(retrySnapshot.messages.filter((m:any)=>m.errorMessage).length,19,"all original errors remain available to the trajectory");assert.equal(await recoveredTurn.getByText("Connection error.",{exact:false}).count(),0,"recovered errors stay hidden after reload");assert.ok((await readFile(retryPath,"utf8")).startsWith(retryBytes),"display merging preserves every original entry");await retryConversation.getByText("上下文已压缩",{exact:true}).waitFor();
  const recoveredMessages=retrySnapshot.messages.slice(retrySnapshot.messages.findIndex((m:any)=>m.entryId===recoveredUser)+1,retrySnapshot.messages.findIndex((m:any)=>m.entryId===failedAgainUser)),recoveredErrors=recoveredMessages.filter((m:any)=>m.errorMessage);assert.equal(recoveredErrors.length,3);
  await page.getByRole("tab",{name:"轨迹",exact:true}).click();for(const error of recoveredErrors)await page.locator(`[data-trace-id^="message-${error.entryId}-"]`).waitFor();await page.getByRole("tab",{name:"对话",exact:true}).click();
  await page.screenshot({path:join(temp,"merged-retry-errors.png")});
  await request("/preferences",{maxRetries:3});
  const retryRun=await request("/sessions",{workspaceId:workspace.id,mode:"minimal",model:"mock/mock"});
  await page.goto(`${url}/?sessionId=${retryRun.id}`);
  await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  const retryStatus=retryConversation.getByRole("status").filter({hasText:"正在重试"});
  await request(`/sessions/${retryRun.id}/prompt`,{text:"live-retry-fixture"});
  try{
    await retryStatus.waitFor();
    const recoveredStream=retryConversation.getByText("retry-streaming-fixture",{exact:true});
    await recoveredStream.waitFor();
    await retryStatus.waitFor({state:"detached"});
    const streamingSnapshot=await request(`/sessions/${retryRun.id}`);
    assert.equal(streamingSnapshot.record.status,"running");assert.equal(streamingSnapshot.execution.retry,undefined);
    await page.reload();await recoveredStream.waitFor();assert.equal(await retryStatus.count(),0);
    assert.equal(retryAttempts,2);
  }finally{releaseRetry();}
  await page.getByRole("button",{name:"发送任务",exact:true}).waitFor();
  for(const name of ["../escape.txt","a:stream",".."]){const response=await authenticatedFetch(url+`/api/files/${workspace.id}/attach`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:[{name,data:"aGk="}]})});assert.equal(response.status,400);}
  await page.getByRole("button",{name:"设置",exact:true}).click();await page.getByRole("navigation",{name:"设置",exact:true}).getByRole("button",{name:"模型管理",exact:true}).click();
  await page.getByRole("button",{name:"编辑 mock/mock",exact:true}).click();const modelDialog=page.getByRole("dialog",{name:"编辑模型",exact:true});
  await modelDialog.getByRole("textbox",{name:"模型 ID",exact:true}).waitFor();assert.equal(await modelDialog.getByLabel("模型显示名称",{exact:true}).count(),0);assert.equal(await page.getByText("清除 models.json 中的 API Key",{exact:true}).count(),0);
  await modelDialog.getByRole("button",{name:"关闭",exact:true}).click();await page.getByRole("button",{name:"管理供应商 mock",exact:true}).click();await page.getByRole("menuitem",{name:"供应商设置",exact:true}).click();
  const providerDialog=page.getByRole("dialog",{name:"供应商设置",exact:true});await providerDialog.getByText("供应商代理",{exact:true}).click();await providerDialog.getByLabel("供应商连接方式",{exact:true}).waitFor();assert.equal(await providerDialog.getByText("清除 models.json 中的 API Key",{exact:true}).count(),0);
  await providerDialog.getByRole("button",{name:"关闭",exact:true}).click();await page.locator("summary").filter({hasText:/^代理设置$/}).click();await page.getByRole("textbox",{name:"全局代理",exact:true}).waitFor();assert.equal(await page.getByLabel("模型代理",{exact:true}).count(),0);
  const gate=join(temp,"finish-startup"),entered=join(temp,"startup-entered");
  await writeFile(join(project,".pi","mcp.json"),JSON.stringify({mcpServers:{"slow-fixture":{url:`http://127.0.0.1:${(model.address() as {port:number}).port}/mcp`,headers:{Authorization:"Bearer timing-fixture-secret"}}}}));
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
  await request("/discover",{});await page.keyboard.press("Escape");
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
  await page.getByRole("button",{name:/^内置 API Key/}).click();
  const auth=page.getByRole("dialog",{name:"内置供应商认证",exact:true});
  await auth.getByRole("combobox",{name:"内置供应商",exact:true}).click();
  await page.getByRole("option",{name:"DeepSeek (deepseek)",exact:true}).click();
  const keyInput=auth.getByLabel("API Key",{exact:true}),key="sk-deepseek-browser-fixture";
  assert.equal(await keyInput.getAttribute("type"),"password");
  await keyInput.fill(key);
  const catalogResponse=page.waitForResponse(response=>response.url().endsWith("/api/models")&&response.request().method()==="POST");
  await auth.getByRole("button",{name:"保存 API Key",exact:true}).click();
  const keySaveResponse=await catalogResponse;
  assert.ok(keySaveResponse.ok());assert.ok(!(await keySaveResponse.text()).includes(key));
  assert.deepEqual(JSON.parse(await readFile(join(agent,"auth.json"),"utf8")).deepseek,{type:"api_key",key});
  assert.equal(await readFile(join(agent,"models.json"),"utf8"),modelsBefore);
  const modelSelection=page.getByRole("dialog",{name:"选择启用模型",exact:true});
  const flash=modelSelection.getByRole("checkbox",{name:/deepseek-flash/});
  await flash.check();
  await modelSelection.getByRole("button",{name:"保存选择",exact:true}).click();
  await modelSelection.waitFor({state:"hidden"});
  await settings.getByRole("button",{name:"关闭",exact:true}).click();
  await chooseModel("DeepSeek V4.1 Flash");await waitSaved();
  assert.match(await page.getByRole("button",{name:"选择模型",exact:true}).innerText(),/DeepSeek V4\.1 Flash/);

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
