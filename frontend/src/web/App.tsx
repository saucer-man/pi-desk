import { useEffect, useRef, useState, useMemo, useId, memo, lazy, Suspense, type ReactNode } from "react";
import { Activity, Pin, Edit, ArrowLeft, ArrowRight, ArrowUp, Archive, Check, ChevronDown, ChevronRight, Copy, Download, File, FileCode2, Folder, FolderOpen,  GitFork, GripVertical, LayoutPanelLeft, LoaderCircle, MessageSquare, PanelRightClose, PanelRightOpen, Paperclip, Plus, Search, Settings2, ShieldCheck, Sparkles, Square, Trash2, MoreHorizontal, RotateCcw, TerminalSquare, Workflow, X, Zap, Sliders, List, ArchiveOff, Clock, Plugin, Database, Think, FolderAdd, Expand, type IconComponent } from "./icons";
import { Button, Input, Textarea, Select, Badge, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Menu, MenuItem, MenuLabel, MenuSeparator } from "./ui";
import { Editor, type CommandOption } from "./Editor";
import css from "./App.module.css";
import brandLogo from "./pi-desk-logo.png";
import { version } from "../../../package.json";
import { version as piVersion } from "../../../node_modules/@earendil-works/pi-coding-agent/package.json";
import { renderMarkdown, resolveLink, markdownText, type LinkTarget } from "./lib/links";
import { api, connect, useApp, CODE_THEMES, type Catalog } from "./store";
import { agentModes, modeIncludes, maxRequestBytes } from "../../../src/types";
import type { AgentMode, ModeCatalog, BrowserCapture, ConversationRole, ExecutionState, ModelConfig, ManagedProvider, ManagedModel, ChatMessage, Content, DraftFile, DraftImage, Mode, SessionRecord, SessionConfiguration, TraceEntry, UiRequest, Workspace, ScheduledTask, McpCatalog, McpDefinition, McpSummary, McpDebugResult, PluginSummary, ModelProbeLog } from "../../../src/types";

type ComposerCapture = NonNullable<ReturnType<typeof useApp.getState>["browserCapture"]>;

// LAN HTTP pages do not have the secure-context UUID and clipboard APIs.
const localId = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
  };
  document.addEventListener("copy", onCopy);
  try {
    if (!document.execCommand("copy")) throw new Error("浏览器未能复制文本");
  } finally { document.removeEventListener("copy", onCopy); }
}

const LazyCode = lazy(()=>import("./Code"));
function Code(props:{text:string;path?:string;diff?:boolean}) { return <Suspense fallback={<pre className={css["file-preview"]}>{props.text}</pre>}><LazyCode {...props}/></Suspense>; }
const separatorWidth = 9;
const FONT_OPTIONS = [["","无衬线（默认）"],["system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif","系统 UI 字体"],["Georgia, 'Times New Roman', 'Songti SC', SimSun, serif","衬线（长文阅读）"],["var(--ds-font-family-code)","等宽字体"]] as const;

const format = (n?: number) => n === undefined ? "—" : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : Math.round(n).toLocaleString();
const thinkingLabel=(value:string)=>value==="xhigh"?"XHigh":value.charAt(0).toUpperCase()+value.slice(1);
const time = (ms?: number) => ms === undefined ? "—" : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)}m ${Math.floor(ms % 60000 / 1000)}s`;
function IconButton({icon:Icon,label,...props}:{icon:IconComponent;label:string}&React.ButtonHTMLAttributes<HTMLButtonElement>) { return <Button size="icon" variant="ghost" aria-label={label} title={label} {...props}><Icon size={16}/></Button>; }
function ImagePreview({src,alt,className}:{src:string;alt:string;className?:string}) {
  const [open,setOpen]=useState(false);
  const [view,setView]=useState({scale:1,x:0,y:0});const viewport=useRef<HTMLDivElement>(null),drag=useRef<{id:number;x:number;y:number}>();
  const reset=()=>setView({scale:1,x:0,y:0});
  const toggle=(value:boolean)=>{setOpen(value);reset();drag.current=undefined;};
  const zoom=(factor:number,x=0,y=0)=>setView(current=>{const scale=Math.max(.25,Math.min(8,current.scale*factor)),ratio=scale/current.scale;return {scale,x:x-(x-current.x)*ratio,y:y-(y-current.y)*ratio};});
  useEffect(()=>{
    const element=viewport.current;if(!open||!element)return;
    const wheel=(event:WheelEvent)=>{event.preventDefault();const rect=element.getBoundingClientRect(),delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?rect.height:1);zoom(Math.exp(-delta*.0015),event.clientX-rect.left-rect.width/2,event.clientY-rect.top-rect.height/2);};
    element.addEventListener("wheel",wheel,{passive:false});return()=>element.removeEventListener("wheel",wheel);
  },[open]);
  return <><button type="button" className={css["image-preview-trigger"]} aria-label={`放大查看：${alt}`} onClick={()=>toggle(true)}><img src={src} alt={alt} className={className}/></button><Dialog open={open} onOpenChange={toggle}><DialogContent className={css["image-preview-dialog"]}><DialogTitle className={css["sr-only"]}>图片预览</DialogTitle><DialogDescription className={css["sr-only"]}>{alt}。滚轮缩放，拖拽移动；方向键移动，+ / - 缩放，0 重置。</DialogDescription>
    <div className={css["image-viewport"]} ref={viewport} role="region" aria-label="图片查看区域" tabIndex={0}
      onPointerDown={event=>{if(event.button!==0||!event.isPrimary)return;event.preventDefault();event.currentTarget.focus({preventScroll:true});event.currentTarget.setPointerCapture(event.pointerId);drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};}}
      onPointerMove={event=>{const previous=drag.current;if(!previous||previous.id!==event.pointerId)return;const x=event.clientX-previous.x,y=event.clientY-previous.y;drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};setView(current=>({...current,x:current.x+x,y:current.y+y}));}}
      onPointerUp={()=>{drag.current=undefined;}} onPointerCancel={()=>{drag.current=undefined;}} onLostPointerCapture={()=>{drag.current=undefined;}}
      onKeyDown={event=>{if(["+","=","-","0"].includes(event.key)){event.preventDefault();if(event.key==="0")reset();else zoom(event.key==="-"?1/1.2:1.2);}else if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)){event.preventDefault();setView(current=>({...current,x:current.x+(event.key==="ArrowLeft"?-40:event.key==="ArrowRight"?40:0),y:current.y+(event.key==="ArrowUp"?-40:event.key==="ArrowDown"?40:0)}));}}}>
      <img src={src} alt={alt} draggable={false} style={{transform:`translate(${view.x}px,${view.y}px) scale(${view.scale})`}}/>
    </div><div className={css["image-preview-controls"]}><span>滚轮缩放 · 拖拽移动</span><Button variant="outline" size="sm" aria-label="缩小图片" disabled={view.scale<=.25} onClick={()=>zoom(1/1.2)}>−</Button><span aria-label="图片缩放比例">{Math.round(view.scale*100)}%</span><Button variant="outline" size="sm" aria-label="放大图片" disabled={view.scale>=8} onClick={()=>zoom(1.2)}>+</Button><Button variant="outline" size="sm" onClick={reset}>重置图片</Button></div>
  </DialogContent></Dialog></>;
}
function ResizeHandle({label,value,min,max,direction=1,onChange,className=""}:{label:string;value:number;min:number;max:number;direction?:number;onChange:(value:number)=>void;className?:string}) {
  const drag=useRef<{x:number;width:number}>();
  const change=(width:number)=>onChange(Math.round(Math.max(min,Math.min(max,width))));
  const end=()=>{drag.current=undefined;};
  return <div className={classes(`panel-separator ${className}`)} role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
    onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();e.currentTarget.focus();drag.current={x:e.clientX,width:value};e.currentTarget.setPointerCapture(e.pointerId);}}
    onPointerMove={e=>{if(drag.current)change(drag.current.width+direction*(e.clientX-drag.current.x));}}
    onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();change(e.key==="Home"?min:e.key==="End"?max:value+(e.key==="ArrowRight"?20:-20)*direction);}}/>;
}
function Empty({ icon: Icon, title, children }: { icon: IconComponent; title: string; children?: ReactNode }) { return <div className={classes("empty-state")}><Icon size={30} strokeWidth={1.3} /><h3>{title}</h3>{children && <div>{children}</div>}</div>; }
const textSelected=()=>window.getSelection()?.isCollapsed===false;
function openResource(target:LinkTarget,fresh=false) {
  if(target.kind==="file"){window.dispatchEvent(new CustomEvent("pi-request-files",{detail:{path:target.path}}));return;}
  if(useApp.getState().state?.preferences.pluginOverrides?.["builtin:browser"]===false){useApp.getState().fail(new Error("浏览器插件已禁用，请在插件管理中启用 desk_browser"));return;}
  useApp.setState(s=>({followBrowser:s.agentTab?false:s.followBrowser,browserRequest:{url:target.url,fresh,version:(s.browserRequest?.version||0)+1}}));
}
function ResourceMenu({host,resolve,workspace}:{host:{current:HTMLElement|null};resolve:(event:MouseEvent)=>LinkTarget|undefined;workspace?:Workspace}) {
  const app=useApp(s=>({fail:s.fail,browserEnabled:s.state?.preferences.pluginOverrides?.["builtin:browser"]!==false})),[resource,setResource]=useState<LinkTarget>(),[file,setFile]=useState<FileData>();
  useEffect(()=>{setFile(undefined);if(resource?.kind!=="file"||!workspace)return;const controller=new AbortController();void api<FileData>(`/files/${workspace.id}/preview`,{path:resource.path},"POST",controller.signal).then(setFile).catch(error=>{if(!controller.signal.aborted)app.fail(error);});return()=>controller.abort();},[resource,workspace?.id]);
  return <Menu label="文件或链接操作" className={css["resource-menu-trigger"]} contextTarget={host} contextMenu={event=>{if(textSelected())return false;const target=resolve(event);if(!target)return false;setResource(target);return true;}}>
    {resource&&<><MenuItem disabled={resource.kind==="web"&&!app.browserEnabled} title={resource.kind==="web"&&!app.browserEnabled?"需要启用 desk_browser 插件":undefined} onClick={()=>openResource(resource)}>{resource.kind==="file"?"在右侧预览":"在右侧打开"}</MenuItem>
    {resource.kind==="file"?<>{workspace&&!workspace.remote?<OpenWith workspace={workspace} filePath={resource.path} asMenu/>:<MenuLabel>远端文件不支持用本机应用打开</MenuLabel>}<MenuSeparator/><MenuItem onClick={()=>void copyText(resource.path).catch(app.fail)}>复制完整路径</MenuItem>{file?.text!==undefined&&<MenuItem onClick={()=>void copyText(file.text!).catch(app.fail)}>复制文本内容</MenuItem>}{file?.unsupported&&<MenuLabel>{file.unsupported}</MenuLabel>}</>:<><MenuItem disabled={!app.browserEnabled} onClick={()=>openResource(resource,true)}>在新标签中打开</MenuItem><MenuItem onClick={()=>void api("/open-url",{url:resource.url}).catch(app.fail)}>用系统默认浏览器打开</MenuItem><MenuSeparator/><MenuItem onClick={()=>void copyText(resource.url).catch(app.fail)}>复制链接</MenuItem></>}</>}
  </Menu>;
}
const Markdown=memo(function Markdown({text,base,sessionId}:{text:string;base?:string;sessionId?:string}) {
  const {workspace,folder}=useApp(state=>{const record=state.state?.sessions.find(r=>r.id===(sessionId||state.activeId)),workspace=state.state?.workspaces.find(w=>w.id===(record?.workspaceId||state.workspaceId));return {workspace,folder:base||record?.cwd||workspace?.path||"/"};}),host=useRef<HTMLDivElement>(null);
  const html=useMemo(()=>renderMarkdown(text,folder),[text,folder]);
  const target=(element:Element)=>{const anchor=element.closest<HTMLAnchorElement>("a");if(!anchor||!host.current?.contains(anchor))return;return resolveLink(anchor.dataset.filePath||anchor.getAttribute("href")||"",folder);};
  const click=(e:React.MouseEvent<HTMLDivElement>)=>{if(e.button>1)return;
    const button=(e.target as Element).closest<HTMLButtonElement>("button[data-copy-code]");
    if(button){const code=button.closest("figure")?.querySelector("pre code");if(code)void copyText(code.textContent||"").then(()=>{button.textContent="已复制";}).catch(useApp.getState().fail);return;}
    const resource=target(e.target as Element);if(!resource)return;e.preventDefault();if(!textSelected())openResource(resource);};
  return <><div ref={host} className={classes("markdown")} onClick={click} onAuxClick={click} onKeyDown={e=>{if(e.key===" "&&(e.target as Element).closest("[data-file-path]"))e.preventDefault();}} onKeyUp={e=>{if(e.key===" "&&(e.target as Element).closest("[data-file-path]")){e.preventDefault();(e.target as HTMLElement).click();}}} dangerouslySetInnerHTML={{__html:html}}/><ResourceMenu host={host} resolve={event=>target(event.target as Element)} workspace={workspace}/></>;
});

function classes(value: string) { return value.split(/\s+/).map(name=>css[name] || name).join(" "); }
type DisplayMessage=ChatMessage&{errorCount?:number;stopReason?:string};
function mergeRepeatedErrors(messages:DisplayMessage[]):DisplayMessage[] {
  const merged:DisplayMessage[]=[];let previousError:string|undefined,recovered=false;
  for(let i=messages.length-1;i>=0;i--){
    const message=messages[i];
    const empty=typeof message.content==="string"?!message.content.trim():(message.content||[]).every(part=>part.type==="text"&&!part.text?.trim());
    const error=message.role==="assistant"&&empty&&!message.manuallyExcluded?message.errorMessage:undefined,previous=merged.at(-1);
    if(message.role==="user")recovered=false;
    if(message.role==="assistant"&&message.entryId&&!message.errorMessage&&message.stopReason!=="error"&&message.stopReason!=="aborted")recovered=true;
    if(recovered&&error==="Connection error."){previousError=undefined;continue;}
    if(error&&error===previousError&&message.model===previous?.model&&message.provider===previous?.provider)merged[merged.length-1]={...previous!,errorCount:(previous?.errorCount||1)+1};
    else merged.push(message);
    previousError=error;
  }
  return merged.reverse();
}
const relativeTime=(value:string)=>{const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(value))/60000));return minutes<1?"刚刚":minutes<60?`${minutes}分钟`:minutes<1440?`${Math.floor(minutes/60)}小时`:new Date(value).toLocaleDateString("zh-CN",{month:"numeric",day:"numeric"});};
const defaultRoleName = "默认角色";
function AgentModeMenu({mode,onChange,disabled=false}:{mode:Mode;onChange:(value:Mode)=>void;disabled?:boolean}) {
  const modes = agentModes(useApp(s=>s.state?.preferences.modes));
  const name = modes.find(item=>item.id===mode)?.name ?? modes[0].name;
  return <Menu label="运行模式" buttonProps={{disabled,title:disabled?"等待当前运行结束后切换模式":name}}
    trigger={<>{mode==="minimal"?<Zap size={15}/>:<Sparkles size={15}/>}<span>{name}</span><ChevronDown size={12}/></>}>
    {modes.map(item=><MenuItem key={item.id} title={item.name} selected={mode===item.id} onClick={()=>{if(mode!==item.id)onChange(item.id);}}>
      <span className={css["workspace-option-name"]}>{item.name}</span>
    </MenuItem>)}
  </Menu>;
}
function questionSessions(request: UiRequest, sessions: readonly SessionRecord[] = []) {
  const chain: SessionRecord[] = [];
  if (request.type !== "question" || request.oauth) return chain;
  let record = sessions.find(r => r.id === request.sessionId);
  while (record) {
    chain.push(record);
    record = sessions.find(r => r.id === record!.parentId);
  }
  return chain;
}

export default function App() {
  const app=useApp(({snapshot,history,subagentSnapshot,traces,...shell})=>shell);const [settings,setSettings]=useState(false);const [settingsTab,setSettingsTab]=useState("appearance");const [adding,setAdding]=useState(false);const [schedules,setSchedules]=useState(false);
  const [renaming,setRenaming]=useState<SessionRecord>();const [renameTitle,setRenameTitle]=useState("");const [renamePending,setRenamePending]=useState(false);const [renameError,setRenameError]=useState("");
  const [removing,setRemoving]=useState<SessionRecord>();const [removePending,setRemovePending]=useState(false);const [removeError,setRemoveError]=useState("");
  const [workspaceAction,setWorkspaceAction]=useState<{id:string;kind:"rename"|"delete"|"info"}>();const [workspaceName,setWorkspaceName]=useState("");const [workspacePending,setWorkspacePending]=useState("");const [workspaceError,setWorkspaceError]=useState("");const [sshInfo,setSshInfo]=useState<{hostname:string;user:string;port:number;fingerprint:string;hostFingerprints:string[]}>();
  const [draftMode,setDraftMode]=useState<Mode>("standard");const [fileRequest,setFileRequest]=useState<{workspaceId:string;path:string}>();
  const [navOpen,setNavOpen]=useState(false);const [collapsed,setCollapsed]=useState(()=>localStorage.getItem("pi-desk.nav-collapsed")==="true");const [search,setSearch]=useState("");const [showSearch,setShowSearch]=useState(false);
  const [group,setGroup]=useState(()=>localStorage.getItem("pi-desk.dsh.group")==="flat"?"flat":"workspace");
  const [archiveFilter,setArchiveFilter]=useState(()=>{const value=localStorage.getItem("pi-desk.dsh.archive");return value==="all"||value==="only"?value:"hide";});
  const [expandedWorkspaces,setExpandedWorkspaces]=useState<string[]>(()=>{try{const saved=JSON.parse(localStorage.getItem("pi-desk.expanded-workspaces")||"[]");return Array.isArray(saved)?saved.filter(id=>typeof id==="string"):[];}catch{return [];}});const [pinnedCollapsed,setPinnedCollapsed]=useState(()=>localStorage.getItem("pi-desk.pinned-collapsed")==="true");const [workspacesCollapsed,setWorkspacesCollapsed]=useState(()=>localStorage.getItem("pi-desk.workspaces-collapsed")==="true");
  const [sessionLimits,setSessionLimits]=useState<Record<string,number>>({});
  const [questionTarget, setQuestionTarget] = useState<{ id: string }>();
  const [sidebarWidth,setSidebarWidth]=useState(()=>Number(localStorage.getItem("pi-desk.sidebar-width"))||260);const [viewport,setViewport]=useState(innerWidth);
  const [inspector,setInspector]=useState(()=>matchMedia("(min-width: 1100px)").matches&&localStorage.getItem("pi-desk.inspector")==="true");const [wide,setWide]=useState(matchMedia("(min-width: 1100px)").matches);const [panelWidth,setPanelWidth]=useState(()=>Number(localStorage.getItem("pi-desk.inspector-width"))||440);const [panelFull,setPanelFull]=useState(false);
  const active=app.state?.sessions.find(r=>r.id===app.activeId);const workspace=app.state?.workspaces.find(w=>w.id===(active?.workspaceId||app.workspaceId));
  const listedWorkspaces=(app.state?.workspaces||[]).filter(w=>!w.hidden);const actionWorkspace=app.state?.workspaces.find(w=>w.id===workspaceAction?.id);
  useEffect(()=>{setSshInfo(undefined);setWorkspaceError("");if(workspaceAction?.kind!=="info")return;const controller=new AbortController();void api<NonNullable<typeof sshInfo>>(`/workspaces/${workspaceAction.id}/ssh-info`,undefined,"GET",controller.signal).then(setSshInfo).catch(e=>{if(!controller.signal.aborted)setWorkspaceError(e.message);});return()=>controller.abort();},[workspaceAction]);
  useEffect(connect,[]);
  useEffect(()=>{if(app.state&&!app.activeId)void app.loadModels().catch(()=>{});},[Boolean(app.state),app.workspaceId,app.activeId]);
  useEffect(()=>{localStorage.setItem("pi-desk.nav-collapsed",String(collapsed));localStorage.setItem("pi-desk.pinned-collapsed",String(pinnedCollapsed));localStorage.setItem("pi-desk.workspaces-collapsed",String(workspacesCollapsed));},[collapsed,pinnedCollapsed,workspacesCollapsed]);
  useEffect(()=>{localStorage.setItem("pi-desk.expanded-workspaces",JSON.stringify(expandedWorkspaces));},[expandedWorkspaces]);
  useEffect(()=>{const read=()=>{if(active?.unread&&document.visibilityState==="visible")void api(`/sessions/${active.id}/read`,{}).catch(app.fail);};read();document.addEventListener("visibilitychange",read);return()=>document.removeEventListener("visibilitychange",read);},[active?.id,active?.unread]);
  useEffect(()=>{const size=Math.max(12,Math.min(18,Number(localStorage.getItem("pi-desk.font-size"))||14));document.body.style.setProperty("--ui-font-scale",String(size/14));document.body.style.setProperty("--dsh-content-font-size",size+"px");document.body.style.setProperty("--dsh-content-font-delta",size-14+"px");const textFont=localStorage.getItem("pi-desk.text-font");if(textFont)document.body.style.setProperty("--dsh-font-family-text",textFont);},[]);
  useEffect(()=>{const change=()=>{setWide(innerWidth>=1100);setViewport(innerWidth);};window.addEventListener("resize",change);return()=>window.removeEventListener("resize",change);},[]);
  useEffect(()=>{const q=matchMedia("(prefers-color-scheme: dark)");const apply=()=>{const dark=app.state?.preferences.theme==="dark"||app.state?.preferences.theme==="system"&&q.matches;document.documentElement.classList.toggle("dark",dark);document.body.toggleAttribute("data-ds-dark-theme",dark);document.body.dataset.codeTheme=dark?app.code.darkTheme:app.code.lightTheme;};apply();q.addEventListener("change",apply);return()=>q.removeEventListener("change",apply);},[app.state?.preferences.theme,app.code.lightTheme,app.code.darkTheme]);
  useEffect(()=>{const files=(e:Event)=>{useApp.setState({subagentId:"",subagentSnapshot:undefined,browserRequest:undefined,followBrowser:useApp.getState().agentTab?false:undefined});setFileRequest({workspaceId:workspace?.id||"",path:(e as CustomEvent<{path?:string}>).detail?.path||""});setInspector(true);};window.addEventListener("pi-request-files",files);window.addEventListener("pi-open-files",files);return()=>{window.removeEventListener("pi-request-files",files);window.removeEventListener("pi-open-files",files);};},[workspace?.id]);
  useEffect(()=>{document.body.dataset.codeLines=String(app.code.lineNumbers);document.body.dataset.codeWrap=String(app.code.wrap);document.body.style.setProperty("--code-font-size",app.code.fontSize+"px");},[app.code]);
  useEffect(()=>{if(app.subagentId){setInspector(true);setPanelFull(false);}},[app.subagentId]);
  useEffect(()=>{if(app.browserRequest&&app.state?.preferences.pluginOverrides?.["builtin:browser"]!==false){setFileRequest(undefined);useApp.setState({subagentId:"",subagentSnapshot:undefined});setInspector(true);}},[app.browserRequest]);
  const closeInspector=()=>{setInspector(false);setPanelFull(false);setFileRequest(undefined);useApp.setState({subagentId:"",subagentSnapshot:undefined,browserRequest:undefined,followBrowser:useApp.getState().agentTab?false:undefined});};
  const expandWorkspace=(id:string)=>setExpandedWorkspaces(ids=>ids.includes(id)?ids:[...ids,id]);
  const createSession=async(mode:Mode="standard",target=workspace)=>{try{if(!target||target.hidden){setAdding(true);return;}const r=await api<SessionRecord>("/sessions",{workspaceId:target.id,mode});expandWorkspace(target.id);app.setPage("workbench");await app.select(r.id);setNavOpen(false);return r;}catch(e){app.fail(e);}};
  const openSettings=(tab="appearance")=>{setSettingsTab(tab);setSettings(true);setNavOpen(false);};
  const rename=(record:SessionRecord)=>{setRenaming(record);setRenameTitle(record.title);setRenameError("");};
  useEffect(()=>{const handler=()=>{if(active)rename(active);};window.addEventListener("pi-session-title",handler);return()=>window.removeEventListener("pi-session-title",handler);},[active?.id,active?.title]);
  const saveName=async()=>{if(!renaming||!renameTitle.trim())return;setRenamePending(true);setRenameError("");try{await api(`/sessions/${renaming.id}`,{title:renameTitle.trim()},"PATCH");setRenaming(undefined);}catch(e){setRenameError((e as Error).message);}finally{setRenamePending(false);}};
  const removeSession=async()=>{if(!removing||removePending)return;setRemovePending(true);setRemoveError("");try{await api(`/sessions/${removing.id}?children=1`,undefined,"DELETE");await app.refresh();setRemoving(undefined);}catch(e){setRemoveError((e as Error).message);}finally{setRemovePending(false);}};
  const openWorkspaceAction=(w:Workspace,kind:"rename"|"delete"|"info")=>{setWorkspaceName(w.name);setWorkspaceError("");setWorkspaceAction({id:w.id,kind});};
  const saveWorkspace=async()=>{if(!actionWorkspace||!workspaceAction||workspacePending)return;setWorkspacePending(actionWorkspace.id);setWorkspaceError("");try{await api(`/workspaces/${actionWorkspace.id}${workspaceAction.kind==="delete"?"/remove":""}`,workspaceAction.kind==="rename"?{name:workspaceName.trim()}:{},workspaceAction.kind==="rename"?"PATCH":"POST");await app.refresh();setWorkspaceAction(undefined);}catch(e){setWorkspaceError((e as Error).message);}finally{setWorkspacePending("");}};
  const toggleSsh=async(w:Workspace)=>{setWorkspacePending(w.id);try{await api(`/workspaces/${w.id}/${w.remote?.connected?"disconnect":"reconnect"}`,{});await app.refresh();}catch(e){app.fail(e);}finally{setWorkspacePending("");}};
  const patchSession=(record:SessionRecord,data:Record<string,unknown>)=>void api(`/sessions/${record.id}`,data,"PATCH").catch(app.fail);
  const changeMode=(value:Mode)=>{if(active)void api(`/sessions/${active.id}`,{mode:value},"PATCH").then(()=>app.refresh()).catch(app.fail);else setDraftMode(value);};
  const select=async(id:string)=>{app.setPage("workbench");await app.select(id);setNavOpen(false);};
  const pendingQuestions = app.requests.flatMap(request => {
    const chain = questionSessions(request, app.state?.sessions);
    return chain.length ? [{ request, owner: chain[0], root: chain.at(-1)! }] : [];
  });
  const openQuestion = (id: string, sessionId: string) => {
    setNavOpen(false);
    if (app.subagentId || (!wide || panelFull) && inspector) closeInspector();
    app.setPage("workbench");
    setQuestionTarget({ id });
    if (sessionId !== app.activeId) void app.select(sessionId);
  };
  const attachBrowserCapture = (capture: ComposerCapture) => {
    if (!wide || panelFull) closeInspector();
    app.setPage("workbench");
    useApp.setState({ browserCapture: capture });
  };
  const preference=(name:string,value:string,setter:(value:string)=>void)=>{setter(value);localStorage.setItem("pi-desk.dsh."+name,value);};
  const changeSessionLimit=(id:string,limit:number)=>setSessionLimits(current=>({...current,[id]:limit}));
  const query=search.trim().toLowerCase();
  const [searchResult,setSearchResult]=useState<{query:string;ids?:string[];error?:string}>();
  useEffect(()=>{
    if(!query){setSearchResult(undefined);return;}
    const controller=new AbortController(),timer=setTimeout(()=>{void api<string[]>(`/sessions?search=${encodeURIComponent(query)}`,undefined,"GET",controller.signal).then(ids=>{if(!controller.signal.aborted)setSearchResult({query,ids});}).catch(error=>{if(!controller.signal.aborted)setSearchResult({query,error:error.message});});},200);
    return()=>{clearTimeout(timer);controller.abort();};
  },[query]);
  const sessions=(app.state?.sessions||[]).filter(r=>!r.parentId&&(archiveFilter==="all"||(archiveFilter==="only"?r.archived:!r.archived))).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const terms=query.split(/\s+/),matchesNames=(...names:string[])=>{const text=names.map(name=>name.toLowerCase());return terms.every(term=>text.some(name=>name.includes(term)));};
  const workspaceNames=new Map(listedWorkspaces.map(w=>[w.id,w.name]));
  const matchingWorkspaces=query?listedWorkspaces.filter(w=>matchesNames(w.name)):[];
  const nameMatches=query?sessions.filter(r=>matchesNames(workspaceNames.get(r.workspaceId)||"",r.title)):[];
  const result=searchResult?.query===query?searchResult:undefined;
  const bodyIds=new Set(result?.ids),nameIds=new Set(nameMatches.map(r=>r.id));
  const bodyMatches=result?.ids?sessions.filter(r=>bodyIds.has(r.id)&&!nameIds.has(r.id)):[];
  const openSearchWorkspace=(id:string)=>{setSearch("");setShowSearch(false);setWorkspacesCollapsed(false);expandWorkspace(id);setNavOpen(false);openWorkspace(id);};
  const pinned=sessions.filter(r=>r.pinned);const unpinned=sessions.filter(r=>!r.pinned);
  const row=(r:SessionRecord):ReactNode=><div key={r.id} className={classes(`session-row ${r.id===app.activeId?"selected":""}`)}><button className={css["session-open"]} title={r.title} aria-current={r.id===app.activeId?"page":undefined} onClick={()=>void select(r.id)}>{r.status==="running"&&<LoaderCircle size={12} className={css.spin}/>}<span>{r.title}</span>{pendingQuestions.some(q=>q.root.id===r.id)&&<strong className={css["pending-label"]}>待回复</strong>}{r.unread&&<span className={css["unread-dot"]} role="img" aria-label="未读"/>}{r.pinned&&<Pin size={12} className={css["session-pin"]}/>}<small>{relativeTime(r.updatedAt)}</small></button><Menu contextMenu label={`更多操作：${r.title}`} className={css["session-more"]} trigger={<MoreHorizontal size={16}/>}>
    <MenuItem onClick={()=>patchSession(r,{pinned:!r.pinned})}><Pin size={16}/>{r.pinned?"取消置顶":"置顶会话"}</MenuItem>
    <MenuItem onClick={()=>rename(r)}><Edit size={16}/>重命名</MenuItem>
    <MenuItem disabled={!r.sessionPath} onClick={()=>void api<SessionRecord>(`/sessions/${r.id}/fork`,{}).then(fork=>select(fork.id)).catch(app.fail)}><GitFork size={16}/>分叉会话</MenuItem>
    <MenuSeparator/><MenuItem onClick={()=>void copyText(r.id).catch(app.fail)}><Copy size={16}/>复制 Session ID</MenuItem>
    <MenuItem disabled={!r.sessionPath} title={!r.sessionPath?"此会话还没有可导出的记录":undefined} onClick={()=>{
      const link=document.createElement("a");
      link.href=`/api/sessions/${encodeURIComponent(r.id)}/export`;
      link.download="";
      link.click();
    }}><Download size={16}/>导出会话</MenuItem>
    <MenuItem title={app.state?.workspaces.find(w=>w.id===r.workspaceId)?.remote?"SSH 工作区请使用右侧文件面板":undefined} disabled={!app.state?.workspaces.find(w=>w.id===r.workspaceId)||Boolean(app.state?.workspaces.find(w=>w.id===r.workspaceId)?.remote)} onClick={()=>void api(`/workspaces/${r.workspaceId}/open`,{applicationId:"file-manager",sessionId:r.id}).catch(app.fail)}><FolderOpen size={16}/>在文件夹显示</MenuItem>
    <MenuSeparator/><MenuItem disabled={r.status==="running"} onClick={()=>patchSession(r,{archived:!r.archived})}>{r.archived?<ArchiveOff size={16}/>:<Archive size={16}/>} {r.archived?"恢复会话":"归档会话"}</MenuItem>
    <MenuItem style={{color:"var(--dsw-alias-state-error-primary)"}} disabled={r.status==="running"} title={r.status==="running"?"请先停止此会话中的任务":undefined} onClick={()=>{setRemoving(r);setRemoveError("");}}><Trash2 size={16}/>删除会话</MenuItem>
  </Menu></div>;
  const sidebarMax=Math.max(200,Math.min(440,viewport-320-separatorWidth-(inspector&&wide&&!panelFull?280+separatorWidth:0)));
  const leftWidth=Math.max(200,Math.min(sidebarMax,sidebarWidth));
  const panelMax=Math.max(280,viewport-(collapsed?0:leftWidth+separatorWidth)-320-separatorWidth);
  const rightWidth=Math.max(280,Math.min(panelMax,panelWidth));
  useEffect(()=>localStorage.setItem("pi-desk.sidebar-width",String(sidebarWidth)),[sidebarWidth]);
  useEffect(()=>localStorage.setItem("pi-desk.inspector-width",String(panelWidth)),[panelWidth]);
  useEffect(()=>localStorage.setItem("pi-desk.inspector",String(inspector)),[inspector]);
  return <div className={classes(`app-shell ${collapsed?"nav-collapsed":""} ${navOpen?"nav-open":""}`)} style={{"--sidebar-width":leftWidth+"px","--separator-width":separatorWidth+"px"} as React.CSSProperties}>
    {navOpen&&<button className={css["sidebar-backdrop"]} aria-label="关闭导航" onClick={()=>setNavOpen(false)}/>}
    <aside className={css.sidebar} aria-label="会话导航"><div className={css.brand}><img src={brandLogo} alt="PI DESK" width={132} height={44}/><IconButton icon={LayoutPanelLeft} label="收起侧边栏" onClick={()=>{setCollapsed(true);setNavOpen(false);}}/></div>
    <nav className={css["global-nav"]} aria-label="应用"><button onClick={()=>void createSession()}><MessageSquare size={18}/>新建任务</button><button onClick={()=>setSchedules(true)}><Clock size={18}/>定时任务</button></nav>
    <div className={css["session-list"]}>
      {pendingQuestions.length > 0 && <section className={css["pending-questions"]} aria-label="待回复">
        <div className={css["workspace-heading"]}><span>待回复 · {pendingQuestions.length}</span></div>
        {pendingQuestions.map(({request,owner,root}) => <button type="button" key={request.id} onClick={()=>openQuestion(request.id,root.id)}>
          <MessageSquare size={15} aria-hidden="true"/><span><strong>{request.title}</strong><small>{root.title}{owner !== root && ` · ${owner.title}`}</small></span><ChevronRight size={14} aria-hidden="true"/>
        </button>)}
      </section>}
      {!query&&pinned.length>0&&<section className={css["pinned-section"]} aria-label="置顶会话"><div className={css["workspace-heading"]}><button className={css["section-toggle"]} aria-expanded={!pinnedCollapsed} aria-controls="pinned-sessions" onClick={()=>setPinnedCollapsed(!pinnedCollapsed)}>置顶{pinnedCollapsed?<ChevronRight size={14}/>:<ChevronDown size={14}/>}</button></div><div id="pinned-sessions" hidden={pinnedCollapsed}>{pinned.map(r=>row(r))}</div></section>}
      <section aria-label="工作区会话">
    <div className={css["workspace-heading"]}><button className={css["section-toggle"]} disabled={Boolean(query)} aria-expanded={!workspacesCollapsed||Boolean(query)} aria-controls="workspace-sessions" onClick={()=>setWorkspacesCollapsed(!workspacesCollapsed)}>{query?"搜索结果":"工作区"}{!query&&(workspacesCollapsed?<ChevronRight size={14}/>:<ChevronDown size={14}/>)}</button><IconButton icon={Search} label="搜索会话" aria-expanded={showSearch} aria-controls="session-search" onClick={()=>{setShowSearch(true);requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('[data-session-search]')?.focus());}}/><Menu label="视图选项" trigger={<Sliders size={16}/>}><MenuLabel>分组方式</MenuLabel>{[["workspace",Folder,"按工作区"],["flat",List,"单列表"]].map(([key,Icon,label])=>{const I=Icon as IconComponent;return <MenuItem key={String(key)} selected={group===key} onClick={()=>preference("group",String(key),setGroup)}><I size={18}/>{String(label)}</MenuItem>;})}<MenuSeparator/><MenuLabel>筛选会话</MenuLabel>{[["hide",ArchiveOff,"隐藏已归档"],["all",MessageSquare,"全部对话（显示已归档）"],["only",Archive,"仅显示已归档"]].map(([key,Icon,label])=>{const I=Icon as IconComponent;return <MenuItem key={String(key)} selected={archiveFilter===key} onClick={()=>preference("archive",String(key),setArchiveFilter)}><I size={18}/>{String(label)}</MenuItem>;})}</Menu><IconButton icon={FolderAdd} label="添加工作区" onClick={()=>setAdding(true)}/></div>
    {showSearch&&<div id="session-search" className={css["session-search"]}><Search size={14}/><input data-session-search aria-label="搜索会话" placeholder="搜索会话名称、工作区或正文" maxLength={1000} value={search} onChange={e=>setSearch(e.target.value)}/><IconButton icon={X} label="关闭搜索" onClick={()=>{setSearch("");setShowSearch(false);}}/></div>}
    <div id="workspace-sessions" hidden={workspacesCollapsed&&!query}>{query?<>
      {matchingWorkspaces.map(w=><div key={w.id} className={css["workspace-group-row"]}><button type="button" className={css["workspace-row"]} aria-label={`打开工作区 ${w.name}`} onClick={()=>openSearchWorkspace(w.id)}><Folder size={18}/><span>{w.name}</span></button></div>)}
      {nameMatches.map(row)}{bodyMatches.map(row)}
      {!result?<p className={css["sidebar-empty"]} role="status">正在搜索正文…</p>:result.error?<p className={css["sidebar-empty"]} role="alert">{result.error}</p>:!matchingWorkspaces.length&&!nameMatches.length&&!bodyMatches.length&&<p className={css["sidebar-empty"]}>没有匹配的工作区或会话。</p>}
    </>:group==="flat"?unpinned.map(r=>row(r)):<>{listedWorkspaces.map(w=>{const workspaceSessions=unpinned.filter(r=>r.workspaceId===w.id),limit=sessionLimits[w.id]||10,expanded=expandedWorkspaces.includes(w.id);const running=app.state?.sessions.some(r=>r.workspaceId===w.id&&r.status==="running")||app.state?.schedules?.some(task=>task.workspaceId===w.id&&task.lastStatus==="running");return <section key={w.id}><div className={classes(`workspace-group-row ${w.id===workspace?.id?"active":""}`)}><button className={classes(`workspace-row ${w.id===workspace?.id?"active":""}`)} title={w.remote?`${w.remote.target}:${w.path}`:w.path} aria-label={`${expanded?"折叠":"展开"}工作区 ${w.name}`} aria-expanded={expanded} onClick={()=>setExpandedWorkspaces(ids=>ids.includes(w.id)?ids.filter(id=>id!==w.id):[...ids,w.id])}>{expanded?<FolderOpen size={18}/>:<Folder size={18}/>}<span>{w.name}</span>{w.pinned&&<Pin size={12} role="img" aria-hidden={false} aria-label="已置顶"/>}</button>{w.remote&&(workspacePending===w.id?<span role="status" aria-label="SSH 正在处理"><LoaderCircle size={14} className={css.spin}/></span>:<span role="img" aria-label={`SSH ${w.remote.connected?"已连接":"已断开"}`} title={`SSH ${w.remote.connected?"已连接":"已断开"}`} className={classes(`workspace-status ${w.remote.connected?"connected":"disconnected"}`)}/>)}<Menu contextMenu label={`工作区操作：${w.name}`} className={css["workspace-more"]} trigger={<MoreHorizontal size={16}/>} buttonProps={{disabled:Boolean(workspacePending)}}><MenuItem onClick={()=>void api(`/workspaces/${w.id}`,{pinned:!w.pinned},"PATCH").catch(app.fail)}><Pin size={16}/>{w.pinned?"取消置顶":"置顶工作区"}</MenuItem>{w.remote&&<><MenuItem disabled={Boolean(running&&w.remote.connected)} title={running&&w.remote.connected?"请先停止此工作区中的任务":undefined} onClick={()=>void toggleSsh(w)}>{w.remote.connected?<X size={16}/>:<TerminalSquare size={16}/>} {w.remote.connected?"断开 SSH 连接":"连接 SSH"}</MenuItem><MenuItem onClick={()=>openWorkspaceAction(w,"info")}><FileCode2 size={16}/>查看 SSH 连接信息</MenuItem><MenuSeparator/></>}<MenuItem onClick={()=>void createSession("standard",w)}><Plus size={16}/>新建会话</MenuItem><MenuItem onClick={()=>openWorkspaceAction(w,"rename")}><Edit size={16}/>重命名</MenuItem><MenuItem style={{color:"var(--dsw-alias-state-error-primary)"}} disabled={running} title={running?"请先停止此工作区中的任务":undefined} onClick={()=>openWorkspaceAction(w,"delete")}><Trash2 size={16}/>删除工作区</MenuItem></Menu></div>{expanded&&<>{workspaceSessions.slice(0,limit).map(row)}{workspaceSessions.length>limit&&<Button variant="ghost" size="sm" aria-label={`展开 ${w.name} 的更多会话`} onClick={()=>changeSessionLimit(w.id,limit+10)}><ChevronDown size={12}/>展开更多（剩余 {workspaceSessions.length-limit} 条）</Button>}{limit>10&&<Button variant="ghost" size="sm" aria-label={`收起 ${w.name} 的会话`} onClick={()=>changeSessionLimit(w.id,10)}><ArrowUp size={12}/>收起</Button>}</>}</section>;})}{unpinned.some(r=>!listedWorkspaces.some(w=>w.id===r.workspaceId))&&<section aria-label="未分组会话"><div className={css["workspace-heading"]}>未分组</div>{unpinned.filter(r=>!listedWorkspaces.some(w=>w.id===r.workspaceId)).map(row)}</section>}</>}{!query&&!listedWorkspaces.length&&!unpinned.length&&<p className={css["sidebar-empty"]}>添加工作区，开始新的对话。</p>}</div>
      </section>
    </div>
    <footer className={css["sidebar-footer"]}><Button variant="ghost" size="sm" onClick={()=>openSettings()}><Settings2 size={18}/>设置</Button><span className={css.version} aria-label={`版本 ${version}`}>v{version}</span></footer></aside>
    <ResizeHandle label="调整左侧栏宽度" value={leftWidth} min={200} max={sidebarMax} onChange={setSidebarWidth} className="sidebar-separator"/>
    <main className={css["main-shell"]}>
    <div className={classes(`workbench-panels ${inspector&&wide?"has-inspector":""} ${panelFull&&inspector&&wide?"panel-expanded":""}`)} style={inspector&&wide?{gridTemplateColumns:panelFull?"minmax(0,1fr)":`minmax(0,1fr) var(--separator-width) ${rightWidth}px`}:undefined}><div className={css["center-panel"]}><header className={css["conversation-header"]}><div className={css["title-row"]}><IconButton icon={LayoutPanelLeft} label="展开侧边栏" className={css["nav-toggle"]} onClick={()=>{setCollapsed(false);setNavOpen(!navOpen);}}/><button className={css["header-title"]} onClick={()=>active&&window.dispatchEvent(new Event("pi-session-title"))}>{active?.title||workspace?.name||"新会话"}</button><div className={css["header-actions"]}><OpenWith workspace={workspace} record={active}/><IconButton icon={inspector?PanelRightClose:PanelRightOpen} label={inspector?"关闭右侧面板":"打开右侧面板"} aria-expanded={inspector} onClick={()=>{if(inspector)closeInspector();else setInspector(true);}}/></div></div><div className={css["view-tabs"]} role="tablist" aria-label="会话视图" onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)||(e.target as HTMLElement).getAttribute("role")!=="tab")return;e.preventDefault();const page=e.key==="Home"?"workbench":e.key==="End"?"trajectory":app.page==="workbench"?"trajectory":"workbench";app.setPage(page);document.getElementById("tab-"+page)?.focus();}}><button role="tab" id="tab-workbench" aria-controls="panel-workbench" tabIndex={app.page==="workbench"?0:-1} aria-selected={app.page==="workbench"} className={app.page==="workbench"?css.active:""} onClick={()=>app.setPage("workbench")}>对话</button><button role="tab" id="tab-trajectory" aria-controls="panel-trajectory" tabIndex={app.page==="trajectory"?0:-1} aria-selected={app.page==="trajectory"} className={app.page==="trajectory"?css.active:""} onClick={()=>app.setPage("trajectory")}>轨迹</button></div></header>
    {app.error&&<div className={css["error-banner"]} role="alert"><span>{app.error}</span><IconButton icon={X} label="关闭提示" onClick={()=>useApp.setState({error:""})}/></div>}
<Conversation questionTarget={questionTarget} workspace={workspace} mode={active?.mode||draftMode} onModeChange={changeMode} onAddWorkspace={()=>setAdding(true)} onSettings={()=>openSettings("models")} historyLimit={sessionLimits[workspace?.id||""]||10} onHistoryLimitChange={limit=>{if(workspace)changeSessionLimit(workspace.id,limit);}}/>{app.page==="trajectory"&&<Trajectory/>}</div>{inspector&&wide&&<><ResizeHandle label="调整右侧面板宽度" value={rightWidth} min={280} max={panelMax} direction={-1} onChange={setPanelWidth}/>{app.subagentId?<SubagentPanel onClose={closeInspector}/>:<Inspector onBrowserCapture={attachBrowserCapture} workspace={workspace} request={fileRequest} onRequestHandled={()=>setFileRequest(undefined)} onClose={closeInspector} full={panelFull} onExpand={()=>setPanelFull(!panelFull)}/>}</>}</div></main>
    <Dialog open={inspector&&!wide} onOpenChange={open=>{if(!open)closeInspector();}}><DialogContent className={classes("mobile-inspector")}><DialogHeader><DialogTitle>{app.subagentId?"子 Agent 对话":"文件与浏览器"}</DialogTitle><DialogDescription>{app.subagentId?"查看子任务的对话与执行进度。":"查看工作区文件和浏览器标签。"}</DialogDescription></DialogHeader>{app.subagentId?<SubagentPanel/>:<Inspector onBrowserCapture={attachBrowserCapture} workspace={workspace} request={fileRequest} onRequestHandled={()=>setFileRequest(undefined)} onClose={closeInspector}/>}</DialogContent></Dialog>
    <Dialog open={Boolean(renaming)} onOpenChange={open=>{if(!open&&!renamePending)setRenaming(undefined);}}><DialogContent><form onSubmit={e=>{e.preventDefault();void saveName();}}><DialogHeader><DialogTitle>重命名会话</DialogTitle><DialogDescription>使用便于查找的任务名称。</DialogDescription></DialogHeader><Input aria-label="会话名称" data-modal-autofocus maxLength={200} value={renameTitle} disabled={renamePending} onChange={e=>setRenameTitle(e.target.value)}/>{renameError&&<p className={css["inline-error"]} role="alert">{renameError}</p>}<DialogFooter><Button variant="outline" disabled={renamePending} onClick={()=>setRenaming(undefined)}>取消</Button><Button type="submit" disabled={renamePending||!renameTitle.trim()}>保存名称</Button></DialogFooter></form></DialogContent></Dialog>
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!removePending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>删除会话</DialogTitle><DialogDescription>确认永久删除“{removing?.title}”{app.state?.sessions.some(r=>r.parentId===removing?.id)?"及其所有子任务":""}？会话记录将被删除，此操作无法撤销。</DialogDescription></DialogHeader>{removeError&&<p className={css["inline-error"]} role="alert">{removeError}</p>}<DialogFooter><Button variant="outline" disabled={removePending} onClick={()=>setRemoving(undefined)}>取消</Button><Button variant="destructive" disabled={removePending} onClick={()=>void removeSession()}>{removePending&&<LoaderCircle size={14} className={css.spin}/>}确认删除</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(actionWorkspace&&workspaceAction)} onOpenChange={open=>{if(!open&&!workspacePending)setWorkspaceAction(undefined);}}><DialogContent><form onSubmit={e=>{e.preventDefault();if(workspaceAction?.kind!=="info")void saveWorkspace();}}><DialogHeader><DialogTitle>{workspaceAction?.kind==="rename"?"重命名工作区":workspaceAction?.kind==="delete"?"删除工作区":"SSH 连接信息"}</DialogTitle><DialogDescription>{workspaceAction?.kind==="rename"?"修改显示名称，目录路径保持不变。":workspaceAction?.kind==="delete"?`删除工作区“${actionWorkspace?.name}”及其全部会话和子任务，包含归档会话。会话记录将永久删除，无法撤销；项目文件保留，相关定时任务暂停。`:"连接信息来自本机 SSH 配置和当前状态，查看不会建立远端连接。"}</DialogDescription></DialogHeader>{workspaceAction?.kind==="rename"?<Input aria-label="工作区名称" data-modal-autofocus maxLength={100} value={workspaceName} disabled={Boolean(workspacePending)} onChange={e=>setWorkspaceName(e.target.value)}/>:workspaceAction?.kind==="info"?<dl className={css["ssh-info"]}><dt>连接别名</dt><dd>{actionWorkspace?.remote?.target}</dd><dt>状态</dt><dd>{actionWorkspace?.remote?.connected?"已连接":"已断开"}</dd><dt>远端目录</dt><dd>{actionWorkspace?.path}</dd>{sshInfo?<><dt>主机</dt><dd>{sshInfo.hostname}</dd><dt>用户名</dt><dd>{sshInfo.user}</dd><dt>端口</dt><dd>{sshInfo.port}</dd><dt>已知主机指纹</dt><dd>{sshInfo.hostFingerprints.join("\n")||"本机没有匹配的 known_hosts 记录"}</dd></>:!workspaceError&&<><dt>配置</dt><dd role="status">正在读取…</dd></>}{actionWorkspace?.remote?.error&&<><dt>最近连接提示</dt><dd>{actionWorkspace.remote.error}</dd></>}</dl>:<p className={css["settings-path"]}>{actionWorkspace?.path}</p>}{workspaceError&&<p className={css["inline-error"]} role="alert">{workspaceError}</p>}<DialogFooter><Button variant="outline" disabled={Boolean(workspacePending)} onClick={()=>setWorkspaceAction(undefined)}>{workspaceAction?.kind==="info"?"关闭":"取消"}</Button>{workspaceAction?.kind!=="info"&&<Button type="submit" variant={workspaceAction?.kind==="delete"?"destructive":"default"} disabled={Boolean(workspacePending)||workspaceAction?.kind==="rename"&&!workspaceName.trim()}>{workspacePending&&<LoaderCircle size={14} className={css.spin}/>} {workspaceAction?.kind==="delete"?"删除工作区":"保存名称"}</Button>}</DialogFooter></form></DialogContent></Dialog>
    <SchedulesDialog open={schedules} onOpenChange={setSchedules}/>{adding&&<WorkspaceDialog onOpenChange={setAdding}/>}<SettingsDialog open={settings} onOpenChange={setSettings} tab={settingsTab} setTab={setSettingsTab}/><InteractionDialog request={app.requests.find(r=>!r.oauth&&r.type!=="question")}/>
    <OAuthLoginDialog/>
  </div>;
}

function OpenWith({workspace,record,filePath,asMenu=false}:{workspace?:Workspace;record?:SessionRecord;filePath?:string;asMenu?:boolean}) {
  const file=Boolean(filePath),storageKey=file?"pi-desk.open-file-with":"pi-desk.open-with";
  const [apps,setApps]=useState<{id:string;name:string;icon?:string}[]>([]);const [choice,setChoice]=useState(()=>localStorage.getItem(storageKey)||(file?"vscode":"file-manager"));const [pending,setPending]=useState(false);const [notice,setNotice]=useState("");
  useEffect(()=>{let alive=true;const refresh=()=>void api<typeof apps>("/applications").then(value=>{if(alive)setApps(file?value.filter(app=>["file-manager","cursor","vscode"].includes(app.id)):value);}).catch(useApp.getState().fail);refresh();window.addEventListener("focus",refresh);return()=>{alive=false;window.removeEventListener("focus",refresh);};},[file]);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(""),5000);return()=>clearTimeout(timer);},[notice]);
  const selected=apps.find(app=>app.id===choice)||(file?apps.find(app=>app.id==="vscode")||apps.find(app=>app.id==="cursor"):undefined)||apps[0];
  const target=file?"文件":"工作区",label=file?`用 ${selected?.name||"默认应用"} 打开`:`使用${selected?.name||"默认应用"}打开工作区`,remoteMessage=file?"SSH 文件暂不支持用本机应用打开":"SSH 工作区请使用右侧文件面板";
  const open=async(id:string)=>{if(!workspace||pending)return;const name=apps.find(app=>app.id===id)?.name||"应用";setPending(true);setNotice(`正在启动 ${name}…`);try{await api(`/workspaces/${workspace.id}/open`,{applicationId:id,sessionId:record?.id,...(filePath?{path:filePath}:{})});if(!asMenu){setChoice(id);localStorage.setItem(storageKey,id);}setNotice(`已请求在 ${name} 中打开${target}`);}catch(error){setNotice("");useApp.getState().fail(error);void api<typeof apps>("/applications").then(value=>setApps(file?value.filter(app=>["file-manager","cursor","vscode"].includes(app.id)):value)).catch(()=>{});}finally{setPending(false);}};
  const image=(app?:typeof selected)=>app?.icon?<img src={app.icon} width={18} height={18} alt=""/>:app?.id==="powershell"?<TerminalSquare size={18}/>:<FolderOpen size={18}/>;
  if(asMenu)return <>
    <MenuItem disabled={!selected} onClick={()=>selected&&void open(selected.id)}>用默认应用打开</MenuItem>
    <MenuItem disabled={!apps.some(app=>app.id==="file-manager")} onClick={()=>void open("file-manager")}>在资源管理器打开</MenuItem>
  </>;
  return <div className={css["open-with-container"]}><div className={css["open-with"]} role="group" aria-label="打开方式"><button aria-label={label} title={workspace?.remote?remoteMessage:label} disabled={pending||!selected||!workspace||Boolean(workspace.remote)} onClick={()=>selected&&void open(selected.id)}>{pending?<LoaderCircle size={16} className={css.spin}/>:image(selected)}</button><Menu label="选择打开方式" className={css["open-with-menu"]} trigger={<ChevronDown size={12}/>}>{apps.map(app=><MenuItem key={app.id} disabled={pending||!workspace||Boolean(workspace.remote)} title={workspace?.remote?remoteMessage:undefined} selected={selected?.id===app.id} onClick={()=>void open(app.id)}>{image(app)}{app.name}{selected?.id===app.id?"（默认）":""}</MenuItem>)}{!apps.length&&<MenuLabel>未检测到可用应用</MenuLabel>}</Menu></div>{notice&&<span className={css["open-with-status"]} role="status">{notice}</span>}</div>;
}

function ConversationOutline({messages,scroll,onNavigate}:{messages:ChatMessage[];scroll:React.RefObject<HTMLDivElement>;onNavigate:()=>void}) {
  const rail=useRef<HTMLElement>(null),timer=useRef<ReturnType<typeof setTimeout>>(),jumpUntil=useRef(0);
  const [active,setActive]=useState(""),[preview,setPreview]=useState<{index:number;top:number;open:boolean}>();
  const text=(message:ChatMessage)=>(typeof message.content==="string"?message.content:message.content.filter(p=>p.type==="text").map(p=>p.text||"").join(" ")).trim();
  const items=useMemo(()=>{const items:{key:string;title:string;answer:string}[]=[];
  for(const message of messages) {
    if(message.role==="user")items.push({key:message.entryId||String(message.timestamp),title:text(message)||"图片消息",answer:""});
    else if(message.role==="assistant"&&items.length){const answer=text(message);if(answer)items.at(-1)!.answer=answer;}
  }return items.map(item=>({...item,title:markdownText(item.title.slice(0,2000)).slice(0,180),answer:markdownText(item.answer.slice(0,2000)).slice(0,400)}));},[messages]);
  const close=()=>{if(preview&&document.activeElement?.id==="conversation-outline-preview")rail.current?.querySelector<HTMLButtonElement>(`[data-turn-index="${preview.index}"]`)?.focus({preventScroll:true});setPreview(p=>p?{...p,open:false}:p);};
  const keep=()=>clearTimeout(timer.current);
  const leave=()=>{keep();timer.current=setTimeout(close,160);};
  const show=(index:number,button:HTMLButtonElement)=>{
    keep();const box=rail.current!.getBoundingClientRect(),rect=button.getBoundingClientRect();
    setPreview({index,top:Math.max(4,Math.min(box.height-168,rect.top-box.top+rect.height/2-64)),open:true});
  };
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  useEffect(()=>{rail.current?.querySelector<HTMLElement>("[aria-current]")?.scrollIntoView({behavior:"instant",block:"nearest",inline:"nearest"});},[active]);
  useEffect(()=>{
    const container=scroll.current;if(!container)return;let frame=0;
    const update=()=>{
      if(performance.now()<jumpUntil.current)return;
      const users=[...container.querySelectorAll<HTMLElement>('[data-message-role="user"]')],top=container.getBoundingClientRect().top+48;
      let key=users[0]?.dataset.messageId||"";
      for(const user of users){if(user.getBoundingClientRect().top>top)break;key=user.dataset.messageId!;}
      if(container.scrollHeight-container.scrollTop-container.clientHeight<12)key=items.at(-1)?.key||key;
      setActive(key);
    };
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(update);};
    container.addEventListener("scroll",schedule,{passive:true});const observer=new ResizeObserver(schedule);observer.observe(container);schedule();
    return()=>{container.removeEventListener("scroll",schedule);observer.disconnect();cancelAnimationFrame(frame);};
  },[messages]);
  const navigate=(item:typeof items[number])=>{
    close();setActive(item.key);jumpUntil.current=performance.now()+800;onNavigate();
    requestAnimationFrame(()=>scroll.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(item.key)}"]`)?.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth",block:"start"}));
  };
  if(!items.length)return null;
  const hovered=preview?.open?preview.index:-1,item=preview&&items[preview.index];
  return <nav className={css["conversation-outline"]} ref={rail} aria-label="对话导航" onPointerEnter={keep} onPointerLeave={leave} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))close();}} onKeyDown={e=>{
    if(e.key==="Escape"){e.preventDefault();keep();close();return;}
    if(!["ArrowUp","ArrowDown","Home","End"].includes(e.key))return;
    const buttons=[...rail.current!.querySelectorAll<HTMLButtonElement>('button[data-turn-index]')],index=buttons.indexOf(document.activeElement as HTMLButtonElement);if(index<0)return;
    e.preventDefault();const target=buttons[e.key==="Home"?0:e.key==="End"?buttons.length-1:Math.max(0,Math.min(buttons.length-1,index+(e.key==="ArrowDown"?1:-1)))];target?.scrollIntoView({behavior:"instant",block:"nearest",inline:"nearest"});target?.focus({preventScroll:true});
  }}>
    <div className={css["conversation-outline-list"]} onWheel={close} onTouchMove={close}>{items.map((item,index)=>{const distance=hovered<0?Infinity:Math.abs(index-hovered),scale=distance===0?3.6:distance===1?2.6:distance===2?1.8:distance===3?1.2:active===item.key?1.8:1;return <button type="button" key={item.key} data-turn-index={index} data-hovered={hovered===index||undefined} aria-label={`第 ${index+1} 轮：${item.title}`} aria-current={active===item.key?"step":undefined} aria-describedby={hovered===index?"conversation-outline-preview":undefined} tabIndex={item.key===(active||items[0].key)?0:-1} onPointerEnter={e=>{if(e.pointerType!=="touch")show(index,e.currentTarget);}} onFocus={e=>show(index,e.currentTarget)} onClick={()=>navigate(item)} style={{"--outline-scale":scale,"--outline-emphasis":distance===0?1:distance<4?.8:.5} as React.CSSProperties}><span aria-hidden="true"/></button>;})}</div>
    {item&&<button type="button" id="conversation-outline-preview" className={css["conversation-outline-preview"]} data-open={preview.open||undefined} aria-hidden={!preview.open} tabIndex={preview.open?0:-1} onPointerEnter={keep} onClick={()=>navigate(item)} style={{"--outline-preview-top":preview.top+"px"} as React.CSSProperties}><small>第 {preview.index+1} 轮</small><strong>{item.title}</strong><span>{item.answer||"等待回复…"}</span></button>}
  </nav>;
}

const sessionCommands = [
  { name:"goal", label:"设置目标", type:"会话指令", description:"设置或查看当前会话的目标" },
  { name:"todo", label:"查看待办", type:"会话指令", description:"查看当前任务的待办清单" },
];

const goalStatuses = new Map([
  ["active", "进行中"],
  ["paused", "已暂停"],
  ["blocked", "受阻"],
  ["usage_limited", "用量受限"],
  ["budget_limited", "预算已用尽"],
  ["complete", "已完成"],
]);

function GoalCard({lines,sessionId,archived}:{lines:string[];sessionId:string;archived?:boolean}) {
  const [pending,setPending] = useState(false);
  // The widget places the heading, status, iteration and token usage before the objective.
  const objective = lines.slice(4).join("\n");
  if (!objective) return null;
  const status = lines[1].slice("status:".length);
  const canResume = ["paused","blocked","usage_limited","budget_limited"].includes(status);
  const changeGoal = async (operation:"pause"|"resume"|"clear") => {
    setPending(true);
    try { await api(`/sessions/${sessionId}/goal`, {operation}); }
    catch (error) { const app = useApp.getState(); if (app.activeId===sessionId) app.fail(error); }
    finally { setPending(false); }
  };
  return <section className={css["session-goal"]} aria-label="会话目标">
    <header><Sparkles size={14}/><span>目标</span><Badge className={css["goal-status"]} role="status"><span className={css["sr-only"]}>目标状态：</span><span>{goalStatuses.get(status) ?? status}</span></Badge>
      <Menu label="目标操作" className={css["goal-menu"]} trigger={<MoreHorizontal size={16}/>} buttonProps={{disabled:archived,"aria-busy":pending}}>
        {status==="active"&&<MenuItem disabled={pending} onClick={()=>void changeGoal("pause")}>暂停目标</MenuItem>}
        {canResume&&<MenuItem disabled={pending} onClick={()=>void changeGoal("resume")}>继续目标</MenuItem>}
        <MenuItem disabled={pending} onClick={()=>void changeGoal("clear")}>清除目标</MenuItem>
      </Menu>
    </header>
    <p>{objective}</p>
  </section>;
}

function TodoList({lines}:{lines:string[]}) {
  const [heading,...rows] = lines;
  const items = rows.flatMap(row=>{
    const match = /^\[([ x])\] #(\d+) (.+)$/s.exec(row);
    return match ? [{done:match[1]==="x",id:match[2],text:match[3]}] : [];
  });
  if (!items.length) return null;
  const completed = items.filter(item=>item.done).length;
  return <details className={css["todo-list"]} open={heading==="-- Todo --"}>
    <summary><List size={14}/><span>待办清单</span><span className={css["todo-progress"]} aria-live="polite">{completed}/{items.length} 已完成</span><ChevronRight size={14}/></summary>
    <ul role="list">{items.map(item=><li key={item.id} data-done={item.done||undefined}>
      <span className={css["todo-marker"]} aria-hidden="true">{item.done&&<Check size={12}/>}</span>
      <span className={css["sr-only"]}>{item.done?"已完成：":"未完成："}</span>
      <span className={css["todo-text"]}>{item.text}</span>
    </li>)}</ul>
  </details>;
}

function checkImageBudget(text:string, images:DraftImage[], incomingBytes=0) {
  if (images.length>20) throw Error("每条消息最多添加 20 张图片");
  const metadata=images.map(image=>({...image,data:""}));
  const bytes=new Blob([JSON.stringify({draft:text,draftImages:metadata,behavior:"followUp"})]).size;
  if (images.reduce((n,image)=>n+(image.data?.length||0),bytes+incomingBytes)>maxRequestBytes)
    throw Error("文字和图片编码后超过 32 MiB，请减少图片或分次发送。");
}

type ComposerDraft = {text:string; images:DraftImage[]; files?:DraftFile[]};
type DraftBuffer = {value:ComposerDraft; saved:string; version:number; cached?:DraftImage[]; writing?:Promise<void>; conflict?:boolean};
const draftBuffers = new Map<string,DraftBuffer>();
const draftKey = (draft:ComposerDraft) => JSON.stringify([draft.text,draft.files,draft.images.map(image=>image.id)]);

async function saveDraft(id:string, buffer:DraftBuffer):Promise<void> {
  if(buffer.writing) return buffer.writing;
  if(buffer.conflict || draftKey(buffer.value)===buffer.saved) return;
  buffer.writing=(async()=>{
    while(draftKey(buffer.value)!==buffer.saved) {
      const value=buffer.value;
      const record=await api<SessionRecord>(`/sessions/${id}`,{draft:value.text,draftFiles:value.files,draftImages:value.images.map(i=>{const cacheKey=i.cacheKey||buffer.cached?.find(image=>image.id===i.id)?.cacheKey;return {...i,cacheKey,data:cacheKey?undefined:i.data};}),draftVersion:buffer.version},"PATCH");
      buffer.cached=record.draftImages;
      buffer.version=record.draftVersion ?? 0;
      buffer.saved=draftKey(value);
    }
  })();
  try {await buffer.writing;}
  catch(error){if((error as {status?:number}).status===409)buffer.conflict=true;throw error;}
  finally {buffer.writing=undefined;if(useApp.getState().activeId!==id && buffer.saved===draftKey(buffer.value) && draftBuffers.get(id)===buffer)draftBuffers.delete(id);}
}

function Conversation({ questionTarget, workspace, mode, onModeChange, onAddWorkspace, onSettings, historyLimit, onHistoryLimitChange }: { questionTarget?: { id: string }; workspace?: Workspace; mode:Mode; onModeChange:(value:Mode)=>void; onAddWorkspace: () => void; onSettings: () => void; historyLimit:number;onHistoryLimitChange:(limit:number)=>void }) {
  const app = useApp(({traces,subagentSnapshot,...conversation})=>conversation); const snapshot = app.snapshot; const record = app.state?.sessions.find(s => s.id === app.activeId);
  const resources = snapshot?.resources, pluginOverrides = app.state?.preferences.pluginOverrides;
  const modePlugins = agentModes(app.state?.preferences.modes).find(item=>item.id===mode)?.plugins;
  const commands = useMemo<CommandOption[]>(()=>{
    const isCommandPlugin = (path:string,name:string) => path.replaceAll("\\","/").split("/").at(-1) === "pi-desk-"+name+".ts";
    const registered = new Set(resources?.commands?.map(command=>command.name));
    const builtins = sessionCommands.filter(command=>resources?.commands ? registered.has(command.name)
      : modePlugins !== undefined && (modePlugins === null || modePlugins.some(path=>isCommandPlugin(path,command.name))) &&
        !Object.entries(pluginOverrides ?? {}).some(([path,enabled])=>!enabled && isCommandPlugin(path,command.name)));
    return [
      ...builtins,
      ...(resources?.prompts ?? []).filter(prompt=>!registered.has(prompt.name)).map(prompt=>({...prompt,type:"提示词模板"})),
      ...(resources?.skills ?? []).map(skill=>({...skill,name:"skill:"+skill.name,type:"技能"})).filter(skill=>!registered.has(skill.name)),
      ...(resources?.commands ?? []).filter(command=>!builtins.some(builtin=>builtin.name===command.name)).map(command=>({...command,type:"扩展指令"})),
    ];
  },[resources,modePlugins,pluginOverrides]);
  const [draft, setDraft] = useState(""); const [images, setImages] = useState<DraftImage[]>([]); const [sending, setSending] = useState(false);
  const currentImages=useRef(images);currentImages.current=images;
  const appendImages=(added:DraftImage[],text:string)=>{
    const next=[...currentImages.current,...added];
    checkImageBudget(text,next);
    currentImages.current=next;setImages(next);
  };
  const [draftRoleId, setDraftRoleId] = useState<string>();
  const [changingRole, setChangingRole] = useState(false);
  const roles = app.state?.preferences.roles?.filter(role => role.id !== "default") || [];
  const role = roles.find(role => role.id === (record ? record.roleId : draftRoleId));
  const changeRole = async (id?: string) => {
    if (id === role?.id) return;
    if (!record) { setDraftRoleId(id); return; }
    setChangingRole(true);
    try {
      await api(`/sessions/${record.id}/role`, { roleId: id ?? null });
      await app.refresh();
    } catch (error) { app.fail(error); }
    finally { setChangingRole(false); }
  };
  const [queueDrag, setQueueDrag] = useState<{id: string; targetId: string}>();
  const [composerReady, setComposerReady] = useState(""); const [fileRequest,setFileRequest]=useState(0);
  const [draftFiles,setDraftFiles]=useState<DraftFile[]>();
  const [conflict,setConflict]=useState(false);
  const [model, setModel] = useState("");const [thinking,setThinking]=useState<string>();const [changing,setChanging]=useState(false);
  const composerArea = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null); const follow = useRef(true); const navigatingUntil=useRef(0); const attach = useRef<HTMLInputElement>(null); const insertFiles=useRef<((files:File[])=>void)|null>(null); const draftRef = useRef(""); const pendingNew = useRef<string | undefined>(undefined);
  const [atBottom,setAtBottom]=useState(true);
  useEffect(() => {
    setQueueDrag(undefined);
    const id = record?.id;
    setConflict(false);
    if (!id) { setDraft(""); draftRef.current=""; setDraftFiles([]); setImages([]); setComposerReady(""); return; }
    const flush = () => {
      const buffer=draftBuffers.get(id);
      if(buffer && useApp.getState().state?.sessions.some(r=>r.id===id))void saveDraft(id,buffer).catch(app.fail);
      if(buffer && !buffer.writing && buffer.saved===draftKey(buffer.value))draftBuffers.delete(id);
    };
    if (pendingNew.current===id) {
      const empty={text:"",images:[],files:[]}; draftBuffers.set(id,{value:empty,saved:draftKey(empty),version:0}); setComposerReady(id); return flush;
    }
    const controller=new AbortController();
    setComposerReady(""); follow.current=true;
    void api<ComposerDraft & {version:number}>(`/sessions/${id}/composer`,undefined,"GET",controller.signal).then(remote=>{
      if(controller.signal.aborted)return;
      const local=draftBuffers.get(id);
      const buffer=local && (local.writing || local.saved!==draftKey(local.value)) ? local : {value:remote,saved:draftKey(remote),version:remote.version??0};
      draftBuffers.set(id,buffer);
      const value=buffer.value; setDraft(value.text);draftRef.current=value.text;setDraftFiles(value.files);setImages(value.images);setConflict(Boolean(buffer.conflict));setComposerReady(id);
    }).catch(error=>{if(!controller.signal.aborted)app.fail(error);});
    return ()=>{controller.abort();flush();};
  },[record?.id]);
  const configuration=app.configuration?.sessionId===record?.id?app.configuration:undefined;
  useEffect(() => { if (record&&!changing) { setModel(configuration?.model||snapshot?.model||record.model||"");setThinking(configuration?.thinking||snapshot?.thinking||record.thinking); } }, [record?.id, record?.mode, snapshot?.model, snapshot?.thinking, record?.model, record?.thinking, configuration, changing]);
  useEffect(()=>{if(!record){setModel("");setThinking(undefined);}},[record?.id,workspace?.id]);
  useEffect(() => {
    if (!record || composerReady !== record.id || sending) return;
    const buffer=draftBuffers.get(record.id); if(!buffer)return;
    buffer.value={text:draft,images,files:draftFiles};
    if(buffer.conflict || draftKey(buffer.value)===buffer.saved)return;
    const timer=setTimeout(()=>void saveDraft(record.id,buffer).catch(error=>{
      if(buffer.conflict && useApp.getState().activeId===record.id)setConflict(true);else app.fail(error);
    }),600);
    return ()=>clearTimeout(timer);
  }, [draft, draftFiles, images, record?.id, composerReady, sending]);
  const resolveDraft=async(keepLocal:boolean)=>{
    if(!record)return;
    const id=record.id,buffer=draftBuffers.get(id);if(!buffer)return;
    try{
      const remote=await api<ComposerDraft & {version:number}>(`/sessions/${id}/composer`);
      if(useApp.getState().activeId!==id)return;
      buffer.version=remote.version;buffer.saved=draftKey(remote);buffer.conflict=false;
      if(keepLocal)await saveDraft(id,buffer);
      else {buffer.value=remote;setDraft(remote.text);draftRef.current=remote.text;setDraftFiles(remote.files);setImages(remote.images);}
      setConflict(false);
    }catch(error){app.fail(error);}
  };
  useEffect(()=>{
    const el=scroll.current,content=el?.firstElementChild;if(!el||!content)return;
    const observer=new ResizeObserver(()=>{if(follow.current)el.scrollTop=el.scrollHeight;setAtBottom(el.scrollHeight-el.scrollTop-el.clientHeight<100);});
    observer.observe(el);observer.observe(content);return()=>observer.disconnect();
  },[app.loading,Boolean(snapshot?.messages.length||app.history?.length)]);
  const childRecords = record ? app.state?.sessions.filter(s => s.parentId === record.id && s.status === "running") || [] : [];
  const questions = record ? app.requests.filter(request => questionSessions(request, app.state?.sessions).some(r => r.id === record.id)) : [];
  const question = questions.find(request => request.id === questionTarget?.id) ?? questions[0];
  useEffect(() => {
    const capture = app.browserCapture;
    if (!capture || app.page !== "workbench") return;
    if (capture.sessionId !== app.activeId || capture.workspaceId !== workspace?.id) {
      useApp.setState({ browserCapture: undefined });
      return;
    }
    if (sending || capture.sessionId && composerReady !== capture.sessionId) return;
    const context = `网页元素\n页面：${capture.url}\n选择器：${capture.selector}`;
    const text = draftRef.current ? `${draftRef.current}\n\n${context}` : context;
    const image: DraftImage = { type: "image", id: localId(), name: "网页元素截图", mimeType: "image/jpeg", data: capture.image };
    useApp.setState({ browserCapture: undefined });
    try { appendImages([image],text); } catch(error){app.fail(error);return;}
    draftRef.current = text;setDraft(text);
    requestAnimationFrame(() => {
      if (useApp.getState().activeId === capture.sessionId) composerArea.current?.querySelector<HTMLElement>('[role="textbox"][aria-label="任务输入"]')?.focus();
    });
  }, [app.browserCapture, app.activeId, app.page, workspace?.id, composerReady, sending]);
  const history = !record && workspace ? (app.state?.sessions || []).filter(s=>s.workspaceId===workspace.id&&!s.parentId&&!s.archived).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)) : [];
  const setText = (text: string, files:DraftFile[] = []) => { setDraft(text); draftRef.current = text; setDraftFiles(files); };
  const addFiles = async (files: File[]):Promise<string[]> => {
    const staged=files.map(file=>({
      file, image:["image/png","image/jpeg","image/webp","image/gif"].includes(file.type)
        ? {type:"image",id:localId(),mimeType:file.type,name:file.name} as DraftImage : undefined,
    }));
    if(!workspace && staged.some(item=>!item.image))throw Error("请先选择工作区，再添加文件。");
    if(files.some(file=>file.size>10*1024*1024))throw Error("单个文件不能超过 10 MiB");
    const pictures=staged.flatMap(({image})=>image?[image]:[]);
    checkImageBudget(draftRef.current,[...currentImages.current,...pictures],staged.reduce((n,{file,image})=>n+(image?4*Math.ceil(file.size/3):0),0));
    const paths:string[]=[];
    const sameDraft=()=>useApp.getState().activeId===app.activeId && useApp.getState().workspaceId===app.workspaceId;
    for(const {file,image} of staged){
      if(!sameDraft())return [];
      try {
        const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(Error(`无法读取 ${file.name}`));reader.readAsDataURL(file);});
        if(image)image.data=data;
        else if(workspace && sameDraft()){
          const result=await api<{paths:string[]}>(`/files/${workspace.id}/attach`,{files:[{name:file.name,data}]});paths.push(...result.paths);
        }
      } catch(error){if(sameDraft())app.fail(error);}
    }
    if(!sameDraft())return [];
    try { if(pictures.length)appendImages(pictures.filter(image=>image.data),draftRef.current); }
    catch(error){app.fail(error);}
    return paths;
  };
  const modelUnavailable = Boolean(workspace && !snapshot?.model && (app.modelsError || !app.catalog?.models.length || app.loading || app.modelsLoading));
  const unauthenticatedModels = useMemo(()=>{
    if (!app.catalog) return [];
    const {providers, allModels, selection} = app.catalog;
    const providersWithoutAuth = new Set(providers.filter(p=>!p.configured).map(p=>p.id));
    return (allModels || []).filter(m=>providersWithoutAuth.has(m.provider) && selection?.[m.provider]?.includes(m.id));
  },[app.catalog]);
  const send = async () => {
    if (!workspace) { onAddWorkspace(); return; } if (modelUnavailable || conflict || record && composerReady!==record.id) return; if (!draft.trim() && !images.length || sending || changingRole) return;
    if (images.some(i => i.missing || !i.data)) { app.fail("图片附件已丢失，请移除缺失图片后再发送。草稿文本已保留。"); return; }
    const text = draft; const attachments = images; let targetId = record?.id; setSending(true);
    try {
      if(attachments.length)checkImageBudget(text,attachments);
      let id = record?.id;
      if (!id) { const created = await api<SessionRecord>("/sessions", { workspaceId: workspace.id, mode, model:selectedModelId, thinking:thinkingLevel, roleId:role?.id }); id = created.id; targetId = id; pendingNew.current = id; await app.select(id); setDraftRoleId(undefined); }
      const buffer=draftBuffers.get(id);
      if(buffer){buffer.value={text,images:attachments,files:draftFiles};await saveDraft(id,buffer);if(buffer.conflict){setConflict(true);return;}}
      await api(`/sessions/${id}/prompt`, { text, preserveDraft:true, images: attachments.map(({ type, data, mimeType }) => ({ type, data, mimeType })), behavior: "followUp" });
      if (useApp.getState().activeId === targetId) { if (draftRef.current === text) setText(""); setImages([]); }
    } catch (error) { if(targetId && draftBuffers.get(targetId)?.conflict)setConflict(true);app.fail(error); } finally { pendingNew.current = undefined; setSending(false); }
  };
  const queueAction = async (id: string, operation: "edit" | "send" | "delete" | "move", targetId?: string) => {
    if (!record || sending || changingRole || composerReady !== record.id) return;
    const sessionId = record.id; setSending(true);
    try {
      const buffer=draftBuffers.get(sessionId);
      if(operation==="edit" && buffer){await saveDraft(sessionId,buffer);if(buffer.conflict){setConflict(true);return;}}
      const composer = await api<ComposerDraft & {version:number}>(`/sessions/${sessionId}/queue`, { operation, id, targetId, ...(operation === "edit" ? { draft, images, draftFiles, draftVersion:buffer?.version } : {}) });
      if (operation === "edit" && useApp.getState().activeId === sessionId) {
        setText(composer.text,composer.files); setImages(composer.images);
        draftBuffers.set(sessionId,{value:composer,saved:draftKey(composer),version:composer.version});
        requestAnimationFrame(()=>document.querySelector<HTMLElement>('[role="textbox"][aria-label="任务输入"]')?.focus());
      }
    } catch (error) {
      const buffer=draftBuffers.get(sessionId);
      if(buffer && (error as {status?:number}).status===409){buffer.conflict=true;setConflict(true);}else app.fail(error);
    } finally { setSending(false); }
  };
  const change = async (data:{model?:string;thinking?:string}) => {
    if(!record||changing)return;const before={model:selectedModelId,thinking:thinkingLevel};setChanging(true);
    if(data.model){setModel(data.model);setThinking(undefined);}if(data.thinking)setThinking(data.thinking);
    try{const value=await api<SessionConfiguration>(`/sessions/${record.id}?configuration=1`,data,"PATCH");app.receive({type:"configuration",sessionId:record.id,data:value});}
    catch(error){if(useApp.getState().activeId===record.id){setModel(before.model);setThinking(before.thinking);}app.fail(error);}
    finally{setChanging(false);}
  };
  const busy = record?.status === "running";
  const selectedModel=app.catalog?.models.find(m=>`${m.provider}/${m.id}`===model)||(!record||!model&&!snapshot?(app.catalog?.models.find(m=>m.provider===app.catalog?.defaultProvider&&m.id===app.catalog?.defaultModel)||app.catalog?.models[0]):undefined);
  const selectedModelId=selectedModel?`${selectedModel.provider}/${selectedModel.id}`:model;
  const sessionModelMatches=Boolean(record&&snapshot?.model===selectedModelId);
  const availableThinkingLevels=(!changing&&configuration?.model===selectedModelId?configuration.thinkingLevels:undefined)||selectedModel?.thinkingLevels||(sessionModelMatches?snapshot!.thinkingLevels:undefined);
  const thinkingLevels=availableThinkingLevels||[];
  const thinkingLoading=!availableThinkingLevels&&app.modelsLoading;
  const thinkingLevel=thinking&&thinkingLevels.includes(thinking)?thinking:(!changing&&configuration?.model===selectedModelId?configuration.thinking:undefined)||(!changing&&sessionModelMatches?snapshot!.thinking:undefined)||selectedModel?.thinking||record?.thinking||"off";
  const tasks = Math.max(record?.userTurns || 0, snapshot?.stats.userMessages || 0);
  const messages = useMemo(()=>mergeRepeatedErrors(snapshot?.messages||app.history||[]).filter(m=>m.role!=="system"),[snapshot?.messages,app.history]);
  const loadingHistory=app.loading&&!app.history&&!snapshot;
  const lastUserId=messages.findLast(m=>m.role==="user")?.entryId;
  const {rounds,calls,results}=useMemo(()=>{
  const rounds:DisplayMessage[][]=[];
  for(const message of messages) { if(!rounds.length || message.role==="user" || message.role==="compactionSummary" || rounds.at(-1)![0].role==="compactionSummary") rounds.push([]); rounds.at(-1)!.push(message); }
  const calls=new Map(messages.flatMap(m=>Array.isArray(m.content)?m.content.filter(p=>p.type==="toolCall"&&p.id).map(p=>[p.id!,p] as const):[]));
  const results=new Map(messages.filter(m=>m.role==="toolResult"&&m.toolCallId).map(m=>[m.toolCallId!,m]));
  return {rounds,calls,results};
  },[messages]);
  return <section id="panel-workbench" role="tabpanel" aria-labelledby="tab-workbench" className={classes("conversation")} hidden={app.page!=="workbench"}>
    <div className={css["message-stage"]}>
    {!loadingHistory&&<ConversationOutline key={record?.id} messages={messages} scroll={scroll} onNavigate={()=>{follow.current=false;navigatingUntil.current=performance.now()+1000;}}/>}
    <div className={classes("messages")} ref={scroll} onScroll={() => { const el = scroll.current!,bottom=el.scrollHeight-el.scrollTop-el.clientHeight<100;setAtBottom(bottom);if(performance.now()>=navigatingUntil.current)follow.current=bottom; }}>
      {loadingHistory ? <Empty icon={LoaderCircle} title="正在加载会话…" /> : !messages.length ? <div className={classes("welcome")}><h1>从想法，到实现</h1>{!record&&workspace&&<section className={css["workspace-history"]} aria-label={`${workspace.name} 的历史会话`}><header><h2>历史会话</h2><span>{history.length} 个</span></header>{history.length?<><div className={css["workspace-history-list"]} role="radiogroup" aria-label="选择历史会话">{history.slice(0,historyLimit).map(session=><label key={session.id} title={session.title}><input type="radio" name="workspace-history" aria-label={`打开会话：${session.title}`} checked={app.activeId===session.id} onChange={()=>void app.select(session.id)}/><span>{session.title}</span><small>{relativeTime(session.updatedAt)}</small></label>)}</div>{history.length>historyLimit&&<Button variant="ghost" size="sm" aria-label={`展开 ${workspace.name} 的更多历史会话`} onClick={()=>onHistoryLimitChange(historyLimit+10)}><ChevronDown size={12}/>展开更多（剩余 {history.length-historyLimit} 条）</Button>}{historyLimit>10&&<Button variant="ghost" size="sm" aria-label={`收起 ${workspace.name} 的历史会话`} onClick={()=>onHistoryLimitChange(10)}><ArrowUp size={12}/>收起</Button>}</>:<p>这个工作区还没有历史会话。</p>}</section>}</div> : <div className={classes("message-column")}>{rounds.map((round,index)=>{
        if(round[0].role==="compactionSummary")return <Message key={round[0].entryId||round[0].timestamp} message={round[0]} calls={calls} results={results}/>;
        const last=round.findLast(m=>m.role==="assistant"),finished=index<rounds.length-1||!busy;
        const replies:DisplayMessage[]=[],process:DisplayMessage[]=[];
        for(const message of round){
          if(message.role==="user")continue;
          if(message.role!=="assistant"){process.push(message);continue;}
          const parts=typeof message.content==="string"?[{type:"text",text:message.content}]:message.content;
          if(message!==last && message.errorMessage && parts.every(p=>p.type==="text"&&!p.text?.trim())){process.push(message);continue;}
          const body=parts.filter(p=>p.type==="image"||p.type==="text"&&p.text?.trim());
          const activity=parts.filter(p=>p.type!=="text"&&p.type!=="image");
          if(body.length||message.errorMessage)replies.push({...message,content:body});
          if(activity.length)process.push({...message,content:activity,errorMessage:undefined,manuallyExcluded:body.length||message.errorMessage?undefined:message.manuallyExcluded});
        }
        const status=!finished?"正在处理":last?.stopReason==="aborted"||record?.status==="paused"&&index===rounds.length-1?"已暂停":(last?.stopReason==="length"||index===rounds.length-1&&record?.outcome==="truncated")?"达到输出上限":last?.errorMessage||record?.status==="error"&&index===rounds.length-1?"需要处理":"已完成";
        const start=(round[0].role==="user"?round[0]:messages.slice(0,messages.indexOf(round[0])).findLast(m=>m.role==="user"))?.timestamp,end=last?.completedAt??(last?.timestamp!==undefined&&last.durationMs!==undefined?last.timestamp+last.durationMs:undefined);
        const elapsed=index===rounds.length-1&&snapshot?.metrics.durationMs!==undefined&&end!==undefined&&Date.parse(snapshot.metrics.endedAt||"")>=end?snapshot.metrics.durationMs:start!==undefined&&end!==undefined&&end>=start?end-start:undefined;
        const duration=elapsed===undefined?"":elapsed<60000?`${Math.max(1,Math.round(elapsed/1000))} 秒`:`${Math.floor(elapsed/60000)} 分 ${Math.floor(elapsed%60000/1000)} 秒`;
        const label=`${status}${finished&&duration?`，用时 ${duration}`:""}`;
        const render=(message:ChatMessage,i:number,footer?:ChatMessage[])=> <Message key={`${message.role}/${message.toolCallId||""}/${message.timestamp??message.entryId??i}/${i}`} message={message} canResend={message.role==="user"&&Boolean(message.entryId)&&message.entryId===lastUserId} execution={snapshot?.execution} footer={footer} busy={busy} calls={calls} results={results}/>;
        return <div className={css["conversation-turn"]} data-message-role={round[0].role} data-message-id={round[0].entryId||String(round[0].timestamp)} key={round[0].timestamp??round[0].entryId??index}>{round.filter(m=>m.role==="user").map((m,i)=>render(m,i))}{process.length>0?<details className={css["turn-process"]} open={!finished}><summary className={css["turn-status"]} aria-label={`${label}，展开或收起执行过程`}>{label}<ChevronDown size={12}/></summary><div className={css["turn-process-body"]}>{process.map((m,i)=>render(m,i))}</div></details>:replies.length>0&&<div className={css["turn-status"]}>{label}</div>}{replies.map((reply,i)=>render(reply,i,finished&&i===replies.length-1&&last?.timestamp===reply.timestamp?round:undefined))}</div>;
      })}{busy && (snapshot?.execution?.retry || !rounds.at(-1)?.some(m=>m.role==="assistant" && (m.errorMessage || m.content?.length))) && <RunningIndicator retry={snapshot?.execution?.retry}/>}</div>}
    </div>{!atBottom&&messages.length>0&&<Button className={css["jump-latest"]} variant="outline" size="sm" onClick={()=>{follow.current=true;navigatingUntil.current=0;scroll.current!.scrollTop=scroll.current!.scrollHeight;setAtBottom(true);}}><ChevronDown size={14}/>回到最新</Button>}</div>
    {childRecords.length > 0 && <div className={classes("child-strip")}><GitFork size={14} /><span>子任务</span>{childRecords.map(child => <SubagentEntry key={child.id} child={child} compact/>)}</div>}
    <div ref={composerArea} className={classes("composer-area")}><QuestionCard key={question?.id} request={question} focusTarget={questionTarget?.id === question?.id ? questionTarget : undefined}/><div className={css["composer-context"]} role="group" aria-label="任务项目、运行模式与角色"><Menu label="选择工作区" buttonProps={{title:record?.cwd||workspace?.path}} trigger={<><FolderOpen size={14}/><span>{workspace?.name||"选择工作区"}</span><ChevronDown size={12}/></>}>{record&&<MenuLabel>切换项目以新建任务</MenuLabel>}<MenuItem onClick={onAddWorkspace}><Plus size={14}/>添加工作区</MenuItem>{app.state?.workspaces.filter(w=>!w.hidden).map(w=><MenuItem key={w.id} selected={w.id===workspace?.id} onClick={()=>{if(w.id!==workspace?.id)openWorkspace(w.id);}} title={w.path}><span className={css["workspace-option-name"]}>{w.name}</span></MenuItem>)}</Menu><AgentModeMenu mode={mode} onChange={onModeChange} disabled={busy||sending}/><Menu label="选择角色" buttonProps={{disabled:busy||sending||changingRole,title:busy?"等待当前运行结束后切换角色":role?.name}} trigger={<><span>{role ? `角色：${role.name}` : defaultRoleName}</span><ChevronDown size={12}/></>}>
      <MenuItem selected={!role} onClick={()=>void changeRole()}>{defaultRoleName}</MenuItem>
      {roles.map(item=><MenuItem key={item.id} title={item.name} selected={role?.id===item.id} onClick={()=>void changeRole(item.id)}><span className={css["workspace-option-name"]}>{item.name}</span></MenuItem>)}
    </Menu></div>
    {workspace && (app.modelsError || !app.modelsLoading && !snapshot?.model && !app.catalog?.models.length) &&
      <div className={css["composer-model-status"]} role={app.modelsError?"alert":"status"}>
        <span>{app.modelsError || "尚无可用模型。请接入供应商并启用模型。"}</span>
        {app.modelsError ? <Button size="sm" variant="outline" onClick={()=>void app.loadModels().catch(()=>{})}>重新加载模型</Button>
          : <Button size="sm" variant="outline" onClick={onSettings}>模型设置</Button>}
      </div>}
    {record&&<GoalCard key={`goal-${record.id}`} sessionId={record.id} archived={record.archived} lines={snapshot?.widgets["pi-desk-goal"] ?? []}/>}
    <TodoList key={`todo-${record?.id}`} lines={snapshot?.widgets["pi-desk-todo"] ?? []}/>
    {Boolean(record?.pending?.length) && <section className={css["queued-inputs"]} aria-label="待发送队列"><div className={css["queue-heading"]}><Workflow size={12}/><span>待发送 · {record!.pending!.length}</span></div><div className={css["queue-items"]}>{record!.pending!.map((item,index)=><div className={css["queued-input"]} key={item.id} data-dragging={queueDrag?.id===item.id||undefined} data-drop-position={queueDrag?.targetId===item.id&&queueDrag.id!==item.id?(record!.pending!.findIndex(p=>p.id===queueDrag.id)<index?"after":"before"):undefined}
        onDragOver={e=>{if(!queueDrag||sending)return;e.preventDefault();e.dataTransfer.dropEffect="move";if(queueDrag.targetId!==item.id)setQueueDrag({...queueDrag,targetId:item.id});}}
        onDrop={e=>{if(!queueDrag)return;e.preventDefault();const id=queueDrag.id;setQueueDrag(undefined);if(id!==item.id)void queueAction(id,"move",item.id);}}>
        <Menu label={`调整第 ${index+1} 条待发送消息顺序`} className={css["queue-sort-handle"]} trigger={<GripVertical size={14}/>} buttonProps={{title:"拖动排序，或点击上移 / 下移",draggable:!sending,disabled:sending||record!.pending!.length<2,onDragStart:e=>{e.dataTransfer.setData("application/x-pi-desk-queue",item.id);e.dataTransfer.effectAllowed="move";setQueueDrag({id:item.id,targetId:item.id});},onDragEnd:()=>setQueueDrag(undefined)}}><MenuItem disabled={sending||index===0} onClick={()=>void queueAction(item.id,"move",record!.pending![index-1].id)}>上移</MenuItem><MenuItem disabled={sending||index===record!.pending!.length-1} onClick={()=>void queueAction(item.id,"move",record!.pending![index+1].id)}>下移</MenuItem></Menu><span className={css["queue-text"]} title={item.text}><small>{index+1}.</small><span>{item.text||"图片任务"}</span>{item.images.length>0&&<small>{item.images.length} 张图片</small>}{item.paused&&<small>已暂停</small>}</span><div className={css["queue-actions"]}><IconButton icon={Edit} label={`重新编辑第 ${index+1} 条待发送消息`} disabled={sending||composerReady!==record!.id} onClick={()=>void queueAction(item.id,"edit")}/><IconButton icon={ArrowUp} label={`立即发送第 ${index+1} 条待发送消息`} title="立即发送，在当前工具调用结束后处理" disabled={sending} onClick={()=>void queueAction(item.id,"send")}/><IconButton icon={Trash2} label={`删除第 ${index+1} 条待发送消息`} disabled={sending} onClick={()=>void queueAction(item.id,"delete")}/></div></div>)}</div></section>}<div className={classes("composer")} onDragOver={e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); insertFiles.current?.(Array.from(e.dataTransfer.files)); } }}>
      {images.length > 0 && <div className={classes("attachment-list")}>{images.map((image,i) => <div key={image.id}>{image.missing ? <span className={classes("inline-error")}>图片丢失：{image.name}</span> : <ImagePreview src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} />}<IconButton icon={X} label={`移除 ${image.name}`} onClick={() => setImages(images.filter((_,j) => i !== j))} /></div>)}</div>}
      {conflict&&<div className={css["draft-conflict"]} role="alert"><span>其他窗口已更改草稿，本窗口的编辑已保留。</span><div><Button size="sm" onClick={()=>void resolveDraft(true)}>保存此窗口草稿</Button><Button size="sm" variant="outline" onClick={()=>void resolveDraft(false)}>使用最新草稿</Button></div></div>}
      <Editor key={record?.id||workspace?.id} workspaceId={workspace?.id} fileRequest={fileRequest} insertFiles={insertFiles} value={draft} files={draftFiles} disabled={sending||Boolean(record&&composerReady!==record.id)} commands={commands} onChange={setText} onSend={()=>void send()} onFiles={addFiles} onError={app.fail} placeholder={busy?"补充说明或创建下一条任务，@ 引用文件…":"发消息或创建任务，@ 引用文件，/ 调用指令"}/>
      <div className={classes("composer-controls")}><div className={classes("composer-leading")}><Menu label="添加文件或调用指令" trigger={<Plus size={18}/>}><MenuItem disabled={sending} onClick={()=>attach.current?.click()}><Paperclip size={16}/>添加文件或图片</MenuItem><MenuItem disabled={!workspace||sending} onClick={()=>setFileRequest(value=>value+1)}><FolderOpen size={16}/>引用项目文件</MenuItem><MenuSeparator/><MenuLabel>调用指令</MenuLabel>{(snapshot?.resources.prompts||[]).map(prompt=><MenuItem key={prompt.name} onClick={()=>setText("/"+prompt.name+" ")}>/{prompt.name}</MenuItem>)}{commands.some(command=>command.name==="goal")&&<MenuItem onClick={()=>setText("/goal ")}><Sparkles size={16}/>设置目标 /goal</MenuItem>}{commands.some(command=>command.name==="todo")&&<MenuItem onClick={()=>setText("/todo")}><List size={16}/>待办 /todo</MenuItem>}</Menu></div><div className={classes("composer-options")}><Menu label="选择模型" buttonProps={{"aria-busy":changing}} trigger={<><span>{selectedModel?.name||"选择模型"}</span>{!thinkingLoading&&thinkingLevels.length>0&&thinkingLevel!=="off"&&<small>{thinkingLabel(thinkingLevel)}</small>}{changing&&<small role="status">保存中</small>}<ChevronDown size={12}/></>}><Menu label="模型" buttonProps={{disabled:changing||sending}} trigger={<><span>模型</span><span className={css["model-menu-value"]}>{selectedModel?.name||"未选择"}</span><ChevronRight size={14}/></>}>{app.catalog?.models.map(m=><MenuItem key={`${m.provider}/${m.id}`} selected={selectedModelId===`${m.provider}/${m.id}`} disabled={changing||sending} onClick={()=>{const value=`${m.provider}/${m.id}`;if(value!==selectedModelId){if(record)void change({model:value});else setModel(value);}}}>{m.name}<small>{m.provider}</small></MenuItem>)}{unauthenticatedModels.map(m=><MenuItem key={`${m.provider}/${m.id}`} disabled>{m.name}<small>{m.provider} · 未认证</small></MenuItem>)}{!app.catalog?.models.length&&<MenuLabel>{app.modelsLoading?"正在加载模型…":app.modelsError?"模型加载失败":"尚无可用模型"}</MenuLabel>}<MenuSeparator/><MenuItem onClick={onSettings}><Settings2 size={14}/>模型设置</MenuItem></Menu><Menu label="推理等级" buttonProps={{disabled:thinkingLoading||sending||!thinkingLevels.length,"aria-busy":thinkingLoading||changing}} trigger={<><span>推理等级</span><span className={css["model-menu-value"]}>{thinkingLoading?"加载中":thinkingLevels.length?thinkingLabel(thinkingLevel):app.modelsError?"加载失败":"不可用"}</span>{changing&&<small role="status">保存中</small>}<ChevronRight size={14}/></>}>{thinkingLevels.map(level=><MenuItem key={level} selected={thinkingLevel===level} disabled={changing||sending} onClick={()=>{if(level!==thinkingLevel){if(record)void change({thinking:level});else setThinking(level);}}}>{thinkingLabel(level)}</MenuItem>)}</Menu></Menu><input type="file" ref={attach} hidden multiple onChange={e=>{insertFiles.current?.(Array.from(e.target.files||[]));e.target.value="";}}/>{(busy||childRecords.length>0)&&<button className={classes("send-button stop-button")} aria-label="停止运行及所有子任务" onClick={()=>record&&void api(`/sessions/${record.id}/stop`,{}).catch(app.fail)}><Square size={16}/></button>}{(!busy||draft.trim()||images.length>0)&&<button className={classes("send-button")} aria-label={busy?"加入发送队列":"发送任务"} disabled={sending||changingRole||conflict||modelUnavailable||!draft.trim()&&!images.length} onClick={()=>void send()}>{sending?<LoaderCircle size={18} className={classes("spin")}/>:<ArrowUp size={22}/>}</button>}</div></div>
    </div>
      {record && (snapshot||app.loading) && <Stats key={record.id} snapshot={snapshot} tasks={tasks} />}
    </div>

  </section>;
}

function FileChanges({messages}:{messages:ChatMessage[]}) {
  const results=new Map(messages.filter(m=>m.role==="toolResult"&&!m.isError).map(m=>[m.toolCallId,m]));
  const files=new Map<string,{path:string;edit:number;write:number;diffs:string[]}>();
  for(const message of messages) for(const part of Array.isArray(message.content)?message.content:[]) {
    if(part.type!=="toolCall" || !["edit","write"].includes(part.name||"") || !results.has(part.id)) continue;
    const args=part.arguments as {path?:string;file_path?:string;content?:string};const path=args?.path||args?.file_path;if(!path)continue;
    const key=path.replaceAll("\\","/");const file=files.get(key)||{path,edit:0,write:0,diffs:[]};
    if(part.name==="edit")file.edit++;else file.write++;
    const diff=results.get(part.id)?.details?.diff;if(diff)file.diffs.push(diff);
    else if(part.name==="write"&&typeof args.content==="string"){
      const content=args.content.replace(/\r\n?/g,"\n"),lines=content?content.replace(/\n$/,"").split("\n"):[];
      file.diffs.push(`整文件写入内容\n@@ -0,0 +${lines.length?1:0},${lines.length} @@\n`+lines.map(line=>"+"+line).join("\n"));
    }
    files.set(key,file);
  }
  if(!files.size)return null;
  return <section className={css["changed-files"]} aria-label="本轮修改文件"><header><FileCode2 size={15}/><strong>本轮修改 {files.size} 个文件</strong></header>{[...files.values()].map(file=><details key={file.path}><summary><File size={14}/><code>{file.path}</code><span>{[file.edit?`编辑 ${file.edit} 次`:"",file.write?`写入 ${file.write} 次`:""].filter(Boolean).join(" · ")}</span><ChevronDown size={12}/></summary>{file.diffs.length?<Code text={file.diffs.join("\n\n")} diff/>:<p>此工具记录未保存可展示的修改内容。</p>}</details>)}<p>依据本轮成功的 edit / write 调用汇总。</p></section>;
}
function openSubagent(id:string) {if(useApp.getState().subagentId!==id)useApp.setState({subagentId:id,subagentSnapshot:undefined,browserRequest:undefined,followBrowser:useApp.getState().agentTab?false:undefined});}
function SubagentEntry({ child, compact = false }: { child: SessionRecord; compact?: boolean }) {
  const status = child.outcome==="truncated"?"达到输出上限":child.status==="idle"&&!child.outcome&&!child.sessionPath?"等待执行":{ running: "执行中", idle: "已完成", paused: "已暂停", error: "失败" }[child.status];
  const waiting = useApp(s => s.requests.some(request => questionSessions(request, s.state?.sessions).some(r => r.id === child.id)));
  const progress = useApp(s => s.subagentProgress[child.id]);
  const summary = waiting ? "待回复" : child.status === "running" ? progress : undefined;
  return <button type="button" aria-label={`查看子任务：${child.title}${summary ? `，${summary}` : compact ? "" : `，${status}`}`} onClick={() => openSubagent(child.id)}>
    <span className={classes(`tiny-dot ${child.status}`)} aria-hidden="true"/>
    <span className={css["subagent-entry"]}><span>{child.title}</span>{summary && <small title={summary}>{summary}</small>}</span>
    {!compact && !waiting && <small>{status}</small>}<ChevronRight size={12} aria-hidden="true"/>
  </button>;
}
function SubagentCall({call,result,parentId}:{call:Content;result?:ChatMessage;parentId:string}) {
  const app=useApp(({state})=>({state}));
  let outcomes:{id?:string;status?:string;result?:string;started?:boolean;reused?:boolean}[]=[];
  try {const content=typeof result?.content==="string"?result.content:result?.content.filter(part=>part.type==="text").map(part=>part.text).join("\n");const value=JSON.parse(content||"[]");outcomes=(Array.isArray(value)?value:[value]).filter(item=>item && typeof item==="object");}catch{}
  const ids=outcomes.map(item=>item.id);
  const children=(app.state?.sessions||[]).filter(record=>record.parentId===parentId&&(record.parentToolCallId===call.id&&Boolean(call.id)||ids.includes(record.id)));
  return <div className={classes("tool-call subagent-call")}><button type="button" disabled={!children.length} aria-label="查看 subagent 对话" onClick={()=>openSubagent(children[0].id)}><GitFork size={14}/><code>subagent</code><span>{children.length?`${children.length} 个子任务`:result?.isError?"委派失败":result?"委派已结束":"正在创建子任务…"}</span><ChevronRight size={14}/></button>{children.map(child=><SubagentEntry key={child.id} child={child}/>)}
    {outcomes.map((item,index)=>(item.status==="skipped"||item.started===false||item.reused)&&<p key={index}>第 {index+1} 项 · {item.result}</p>)}
    {result?.isError&&<p role="alert" className={css["inline-error"]}>{typeof result.content==="string"?result.content:result.content.map(part=>part.text||"").join("\n")}</p>}</div>;
}
function RunningIndicator({retry,children="正在处理任务…"}:{retry?:TraceEntry;children?:ReactNode}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{if(!retry)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[retry?.id]);
  const data=retry?.data as {attempt:number;maxAttempts:number;delayMs:number;errorMessage:string}|undefined;
  const seconds=data?Math.max(0,Math.ceil((Date.parse(retry!.at)+data.delayMs-now)/1000)):0;
  return <div role="status" className={css["running-indicator"]}><LoaderCircle size={14} className={css.spin}/><span style={{minWidth:0,overflowWrap:"anywhere"}}>{data?<><span>正在重试（{data.attempt}/{data.maxAttempts}） · {seconds>0?`${seconds} 秒后重试`:"正在重新请求…"}</span><br/><span className={css["inline-error"]}>{data.errorMessage}</span></>:children}</span></div>;
}
function SubagentPanel({onClose}:{onClose?:()=>void}) {
  const app=useApp(({snapshot,traces,...subagent})=>subagent),id=app.subagentId,snapshot=app.subagentSnapshot,record=app.state?.sessions.find(record=>record.id===id);
  const [error,setError]=useState("");const scroll=useRef<HTMLDivElement>(null),follow=useRef(true);
  useEffect(()=>{const controller=new AbortController();setError("");follow.current=true;let request=0;const load=()=>{const token=++request,before=useApp.getState().subagentSnapshot;return api<NonNullable<typeof snapshot>>(`/sessions/${id}`,undefined,"GET",controller.signal).then(value=>{const current=useApp.getState();if(!controller.signal.aborted&&request===token&&current.subagentId===id&&current.subagentSnapshot===before){setError("");useApp.setState({subagentSnapshot:value});}}).catch(error=>{if(!controller.signal.aborted&&request===token)setError(error.message);});};void load();const reconnect=()=>{if(document.visibilityState==="visible")void load();};window.addEventListener("focus",reconnect);return()=>{controller.abort();window.removeEventListener("focus",reconnect);};},[id,app.connected]);
  useEffect(()=>{if(follow.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[snapshot]);
  useEffect(()=>{if(record?.unread&&document.visibilityState==="visible")void api(`/sessions/${id}/read`,{}).catch(app.fail);},[id,record?.unread]);
  const messages=mergeRepeatedErrors(snapshot?.messages||[]).filter(message=>message.role!=="system"),calls=new Map<string,Content>(),results=new Map<string,ChatMessage>();
  for(const message of messages){if(message.role==="toolResult"&&message.toolCallId)results.set(message.toolCallId,message);if(Array.isArray(message.content))for(const part of message.content)if(part.type==="toolCall"&&part.id)calls.set(part.id,part);}
  const status:Record<string,string>={running:"执行中",idle:"已完成",paused:"已暂停",error:"失败"};
  return <aside className={classes("inspector subagent-panel")} aria-label="子 Agent 对话"><header><div><strong>{record?.title||"子 Agent"}</strong><small>{record&&(record.outcome==="truncated"?"达到输出上限":status[record.status])}{snapshot?.model?` · ${snapshot.model}`:""}</small></div>{onClose&&<IconButton icon={X} label="关闭子 Agent 对话" onClick={onClose}/>}</header>{record?.parentId!==app.activeId&&record?.parentId&&<Button variant="ghost" size="sm" onClick={()=>openSubagent(record.parentId!)}><ArrowLeft size={14}/>返回上一级子任务</Button>}<div ref={scroll} className={css["subagent-messages"]} onScroll={event=>{const element=event.currentTarget;follow.current=element.scrollHeight-element.scrollTop-element.clientHeight<100;}}>{error&&!snapshot?<p role="alert" className={css["inline-error"]}>{error}</p>:!snapshot?<p role="status" className={css.muted}>正在加载子任务…</p>:<>{messages.map((message,index)=><Message key={`${message.entryId||message.timestamp}/${index}`} message={message} sessionId={id} readOnly execution={snapshot.execution} busy={record?.status==="running"} calls={calls} results={results}/>)}{record?.status==="running"&&<RunningIndicator retry={snapshot.execution?.retry}>正在执行子任务…</RunningIndicator>}{!messages.length&&<p className={css.muted}>{record?.status==="paused"&&!record.userTurns?"任务已暂停，尚无执行记录。":"子任务尚无消息。"}</p>}</>}</div></aside>;
}
function ToolCall({call,result,running}:{call?:Content;result?:ChatMessage;running?:boolean}) {
  const args=call?.arguments as Record<string,unknown>|undefined;
  const parts:Content[]=typeof result?.content==="string"?[{type:"text",text:result.content}]:result?.content||[];
  return <details open={Boolean(running&&!result)} className={css[call?"tool-call":"tool-result"]}><summary><TerminalSquare size={14}/><code>{call?.name||result?.toolName||"工具结果"}</code><span className={css["tool-detail"]}>{String(args?.command||args?.path||args?.file_path||args?.pattern||"")}</span><span>{result?result.isError?"失败":"完成":running?"执行中":"未完成"}</span><ChevronDown size={12}/></summary>
    {call&&<pre>调用参数{"\n"}{JSON.stringify(call.arguments,null,2)}</pre>}
    {result&&<><pre>执行结果{"\n"}{parts.map(p=>p.text||"").join("\n")||"（无文本输出）"}</pre>{parts.filter(p=>p.type==="image").map((p,i)=><ImagePreview key={i} src={`data:${p.mimeType};base64,${p.data}`} alt="工具返回图片"/>)}</>}
  </details>;
}
function Message({message,execution,footer,busy,calls,results,sessionId,readOnly,canResend}:{message:DisplayMessage;execution?:ExecutionState;footer?:ChatMessage[];busy?:boolean;calls:Map<string,Content>;results:Map<string,ChatMessage>;sessionId?:string;readOnly?:boolean;canResend?:boolean}) {
  const [copied,setCopied]=useState(false);const [action,setAction]=useState<"edit"|"delete"|"exclude">();const [text,setText]=useState("");const [pending,setPending]=useState(false);const [error,setError]=useState("");
  const parts:Content[]=typeof message.content==="string"?[{type:"text",text:message.content}]:message.content||[];
  const streaming=execution?.streaming?.timestamp===message.timestamp?execution?.streaming:undefined;
  const allText=parts.filter(p=>p.type==="text").map(p=>p.text||"").join("\n");
  const user=message.role==="user",noun=user?"消息":"回复";
  const mutate=async(resend=false)=>{const app=useApp.getState();if(!action||!message.entryId||pending)return;setPending(true);setError("");try{await api(`/sessions/${app.activeId}/message`,{operation:resend?"resend":action,entryId:message.entryId,text:action==="edit"?text:undefined});setAction(undefined);await app.refresh();}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(message.role==="compactionSummary")return <details className={css["compaction-divider"]} data-message-role={message.role} data-message-id={message.entryId}><summary aria-label="上下文已压缩，展开或收起压缩摘要"><span className={css["compaction-label"]}><ChevronRight size={14}/><strong>上下文已压缩</strong>{message.tokensBefore!==undefined&&<span>· 压缩前 {message.tokensBefore.toLocaleString("zh-CN")}</span>}{message.estimatedTokensAfter!==undefined&&<span>· 压缩后约 {message.estimatedTokensAfter.toLocaleString("zh-CN")}</span>}{message.timestamp!==undefined&&<time dateTime={new Date(message.timestamp).toISOString()}>· {new Date(message.timestamp).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false})}</time>}</span></summary><div className={css["compaction-summary"]}><Markdown text={message.summary||""}/></div></details>;
  if(message.role==="toolResult")return calls.has(message.toolCallId||"")?null:<ToolCall result={message}/>;
  return <article className={classes(`message message-${message.role} ${message.contextExcluded?"message-excluded":""}`)}><div className={classes("message-body")}>{parts.map((part,i)=>part.type==="text"?<Markdown key={i} text={part.text||""} sessionId={sessionId}/>:part.type==="thinking"?<details open={Boolean(busy&&streaming?.thinkingIndex===i)} className={classes("thinking")} key={i}><summary><Think size={14}/>思考过程<ChevronDown size={12}/></summary><Markdown text={part.thinking||""} sessionId={sessionId}/></details>:part.type==="toolCall"&&part.name==="subagent"&&!["list_roles","list_modes"].includes((part.arguments as {action?:string}|undefined)?.action||"")?<SubagentCall key={i} call={part} result={results.get(part.id||"")} parentId={sessionId||useApp.getState().activeId}/>:part.type==="toolCall"?<ToolCall key={i} call={part} result={results.get(part.id||"")} running={Boolean(busy&&(execution?.runningTools.includes(part.id||"")||streaming))}/>:part.type==="image"?<ImagePreview className={classes("message-image")} key={i} src={`data:${part.mimeType};base64,${part.data}`} alt="消息附件"/>:null)}{message.errorMessage&&<p className={classes("inline-error")}>{message.errorMessage}{(message.errorCount||0)>1&&<small> · 连续出现 {message.errorCount} 次</small>}</p>}</div>
    {message.manuallyExcluded&&<p className={css["excluded-note"]}>已从上下文排除</p>}
    {footer&&<FileChanges messages={footer}/>}{!readOnly&&(footer||user)&&<div className={classes("message-actions reply-actions")} role="toolbar" aria-label={user?"用户消息操作":"回复操作"}><IconButton icon={copied?Check:Copy} label={copied?"已复制":"复制"} disabled={!allText} onClick={()=>void copyText(allText).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1500);}).catch(useApp.getState().fail)}/><IconButton icon={Edit} label="编辑" disabled={busy||!message.entryId||message.contextExcluded} onClick={()=>{setText(allText);setError("");setAction("edit");}}/><IconButton icon={Trash2} label="删除" disabled={busy||!message.entryId} onClick={()=>{setError("");setAction("delete");}}/><IconButton icon={ArchiveOff} label="从上下文中排除" disabled={busy||!message.entryId||message.contextExcluded} onClick={()=>{setError("");setAction("exclude");}}/><span><IconButton icon={GitFork} label="fork" title={`从此${noun}创建分支`} disabled={!message.entryId} onClick={()=>{const app=useApp.getState();void api<SessionRecord>(`/sessions/${app.activeId}/fork`,{entryId:message.entryId}).then(r=>app.select(r.id)).catch(app.fail);}}/>{message.timestamp&&<time dateTime={new Date(message.timestamp).toISOString()}>{new Date(message.timestamp).toLocaleString("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false})}</time>}</span></div>}
    <Dialog open={Boolean(action)} onOpenChange={open=>{if(!pending&&!open)setAction(undefined);}}><DialogContent><DialogHeader><DialogTitle>{action==="edit"?`编辑${noun}`:action==="delete"?`删除${noun}`:"从上下文中排除"}</DialogTitle><DialogDescription>{action==="edit"?canResend?"保存并重发会用修改后的消息重新生成本轮回复，保留图片和原始记录。已执行的文件修改不会撤销。":"保存后，后续轮次将使用修改后的内容，不会自动重新执行。":action==="delete"?`从当前对话及后续上下文移除这条${noun}。Pi 原始历史记录仍会保留。`:`保留这条${noun}在页面中的显示，后续模型请求不再使用它。`}</DialogDescription></DialogHeader>{action==="edit"&&<Textarea aria-label={`${noun}内容`} value={text} onChange={e=>setText(e.target.value)} disabled={pending} rows={10}/>} {error&&<p className={css["inline-error"]} role="alert">{error}</p>}<DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setAction(undefined)}>取消</Button><Button variant={action==="delete"?"destructive":action==="edit"&&canResend?"outline":"default"} disabled={pending||busy||action==="edit"&&!text.trim()} onClick={()=>void mutate()}>{pending?"正在保存…":action==="edit"?"保存修改":action==="delete"?"确认删除":"确认排除"}</Button>{action==="edit"&&canResend&&<Button disabled={pending||busy||!text.trim()} onClick={()=>void mutate(true)}>保存并重发</Button>}</DialogFooter></DialogContent></Dialog>
  </article>;
}
function StatPill({label,icon,reading,value,heading,children}:{label:string;icon:ReactNode;reading:ReactNode;value?:ReactNode;heading?:ReactNode;children:ReactNode}) {
  return <Menu role="dialog" label={label} className={css["stats-pill"]} panelClassName={css["stats-panel"]} trigger={<>{icon}<span>{reading}</span></>}><div className={css["stats-heading"]}><span>{heading||<>{icon}{label}</>}</span><strong>{value}</strong></div>{children}</Menu>;
}
function Stats({snapshot,tasks}:{snapshot?:ReturnType<typeof useApp.getState>["snapshot"];tasks:number}) {
  if(!snapshot)return <div className={classes("stats-bar")}>统计加载中…</div>;
  const {stats}=snapshot, {tokens,performance:perf}=stats;
  const compact=(n:number)=>n>=1000000?`${Number((n/1000000).toFixed(1))}M`:n>=1000?`${Number((n/1000).toFixed(1))}K`:Math.round(n).toLocaleString("zh-CN");
  const input=tokens.input+tokens.cacheRead+tokens.cacheWrite, ratio=input?tokens.cacheRead/input:undefined;
  const cache=ratio===undefined?"—":`${ratio===1?100:Math.min(99.9,Math.round(ratio*1000)/10)}%`;
  const exact=(n:number)=>`${n.toLocaleString("zh-CN")} tok`, duration=(n?:number)=>n===undefined?"未记录":n<60000?`${(n/1000).toFixed(1)}秒`:time(n);
  const speed=perf?.tokensPerSecond===undefined?undefined:`${Math.round(perf.tokensPerSecond)} tok/s`, counts=`${tasks} 轮 ${stats.assistantMessages} 步`;
  const context=stats.contextUsage, known=context?.tokens!=null&&context.contextWindow>0;
  const percent=known?Math.max(0,context.tokens!/context.contextWindow*100):0, reading=known?`${Math.round(percent)}%`:"—";
  const parts=context?.breakdown&&Object.entries(context.breakdown).map(([key,value])=>({key,value,label:({system:"系统提示词",tools:"工具定义",messages:"对话消息"} as Record<string,string>)[key]}));
  return <div className={classes("stats-bar")} aria-label="会话用量统计">
    <StatPill label="会话统计" icon={<Activity size={14}/>} reading={<>{counts}{speed&&` · ${speed}`}</>} value={counts}>
      <dl className={css["stats-details"]}><dt>模型用时</dt><dd>{duration(perf?.modelMs)}</dd>{perf?.toolMs!==undefined&&<><dt>工具用时</dt><dd>{duration(perf.toolMs)}</dd></>}<dt>首 token 平均（TTFT）</dt><dd>{duration(perf?.firstTokenMs)}</dd><dt>输出速度（TPS）</dt><dd>{speed||"未记录"}</dd></dl>
      <p className={css["stats-note"]}>当前会话累计；一步为一次模型回复。耗时与速度仅统计有计时记录的响应。模型调用 {stats.modelRequestsEstimated?"约 ":""}{stats.modelRequests} 次，工具调用 {stats.toolCalls} 次。</p>
    </StatPill>
    <StatPill label="Token 用量" icon={<Database size={14}/>} reading={`${compact(tokens.total)} tok · 缓存命中 ${cache}`} value={exact(tokens.total)}>
      <dl className={css["stats-details"]}><dt>缓存命中</dt><dd>{cache}</dd><dt>未缓存输入</dt><dd>{exact(tokens.input)}</dd><dt>缓存读取</dt><dd>{exact(tokens.cacheRead)}</dd>{tokens.cacheWrite>0&&<><dt>缓存写入</dt><dd>{exact(tokens.cacheWrite)}</dd></>}<dt>输出</dt><dd>{exact(tokens.output)}</dd></dl>
      <p className={css["stats-note"]}>当前会话累计，不含子 agent。缓存命中率按缓存读取 / 全部输入计算，全部输入包含缓存写入。</p>
    </StatPill>
    <StatPill label="上下文" heading={<><span>上下文已用</span><strong>{reading}</strong></>} icon={<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" opacity=".2" strokeWidth="2"/><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${34.56*Math.min(100,percent)/100} 34.56`} transform="rotate(-90 7 7)"/></svg>} reading={reading} value={known?`~${compact(context.tokens!)} / ${compact(context.contextWindow)}`:context?.contextWindow?`未知 / ${compact(context.contextWindow)}`:"未知"}>
      {known?<><div className={css["context-bar"]} role="meter" aria-label="上下文已用" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,percent)} aria-valuetext={`${reading}，约 ${context.tokens!.toLocaleString("zh-CN")} / ${context.contextWindow.toLocaleString("zh-CN")} token`}>{parts?parts.filter(p=>p.value>0).map(p=><span key={p.key} data-part={p.key} style={{width:`${p.value/context.contextWindow*100}%`}}/>):<span style={{width:`${Math.min(100,percent)}%`}}/>}</div>{parts&&<dl className={css["stats-details"]}>{parts.map(p=><div className={css["context-part"]} key={p.key}><dt><i data-part={p.key}/>{p.label}</dt><dd>~{compact(p.value)}</dd></div>)}</dl>}<p className={css["stats-note"]}>总量沿用 Pi SDK 估算，{parts?"各部分按当前提示词、工具定义与消息的估算比例分摊。":"当前服务未提供拆分估算。"}上下文占用与累计 Token 用量不同。</p></>:<p className={css["stats-note"]}>{context?.contextWindow?"当前占用未知；压缩后需等待下一次模型响应，由 Pi SDK 更新估算。":"选择模型并获取会话数据后显示上下文占用。"}</p>}
    </StatPill>
  </div>;
}
type TrajectoryRow={id:string;kind:string;label:string;data:unknown;sessionId:string;round?:number;step?:number;duration?:number;at?:number;message?:ChatMessage;call?:Content;result?:ChatMessage;trace?:TraceEntry};
const traceJSON=(value:unknown)=>typeof value==="string"?value:JSON.stringify(value,(_key,v)=>v?.type==="image"&&typeof v.data==="string"?{...v,data:"[图片编码已省略]"}:v,2);
const traceParts=(message?:ChatMessage)=>typeof message?.content==="string"?[{type:"text",text:message.content}]:Array.isArray(message?.content)?message.content:[];
function TraceContent({message,plain=false}:{message:ChatMessage;plain?:boolean}) {
  if(!traceParts(message).some(p=>p.text||p.thinking||p.type==="image"||p.type==="toolCall"))return <pre>{traceJSON(message)}</pre>;
  return <>{traceParts(message).map((part,i)=><section key={i}>{part.type==="thinking"?<><h3>推理记录</h3><pre>{part.thinking}</pre></>:part.type==="text"?(plain?<pre>{part.text}</pre>:<Markdown text={part.text||""}/>):part.type==="image"&&part.data&&/^image\/(png|jpeg|webp|gif)$/.test(part.mimeType||"")?<ImagePreview className={css["trace-image"]} src={`data:${part.mimeType};base64,${part.data}`} alt="消息图片附件"/>:part.type==="toolCall"?<><h3>{part.name}</h3><pre>{traceJSON(part.arguments)}</pre></>:<p className={css.muted}>{part.type==="image"?"图片附件不可预览":part.type}</p>}</section>)}</>;
}
function TraceDetail({row,onClose}:{row:TrajectoryRow;onClose?:()=>void}) {
  const app=useApp(),[tab,setTab]=useState("overview"),id=useId();
  const message=row.result||row.message,record=app.state?.sessions.find(r=>r.id===row.sessionId),preview=typeof row.data==="string"?row.data:row.label;
  const status=row.call?(row.result?(row.result.isError?"执行失败":"已完成"):app.snapshot?.execution?.runningTools.includes(row.call.id||"")?"执行中":"未记录结果"):message?.isError||message?.errorMessage?"失败":row.trace?.type.endsWith("_start")?"开始事件":row.trace?.type.endsWith("_error")||row.trace?.type==="error"?"失败事件":row.message?.role==="assistant"&&app.snapshot?.execution?.streaming?.timestamp!==undefined&&app.snapshot.execution.streaming.timestamp===row.message.timestamp?"输出中":row.message?"已记录":undefined;
  const fields:[[string,ReactNode],...[string,ReactNode][]]=[["来源",row.trace?"Pi Desk 运行事件":row.id==="system"?"当前会话状态":"Pi 原生消息"],["会话",record?.title||row.sessionId],["轮次",row.round?`第 ${row.round} 轮`:undefined],["步骤",row.step?`第 ${row.step} 步`:undefined],["状态",status],["记录时间",row.at!==undefined&&Number.isFinite(row.at)?new Date(row.at).toLocaleString("zh-CN",{hour12:false}):undefined],["时长",row.duration!==undefined?time(row.duration):undefined],["工具",row.call?.name||row.message?.toolName],["模型",row.message?.model],["提供商",row.message?.provider],["历史文件",!row.trace&&row.id!=="system"?record?.sessionPath:undefined],["条目 ID",row.message?.entryId],["工具调用 ID",row.call?.id||row.message?.toolCallId],["结果条目 ID",row.result?.entryId],["上下文状态",row.message?.contextExcluded?"已排除":undefined],["事件 ID",row.trace?.id],["运行 ID",row.trace?.runId||undefined]];
  return <><div className={css["trace-detail-header"]}><span className={classes(`trace-kind kind-${row.kind}`)}>{row.kind}</span><span>{row.round?`第 ${row.round} 轮`:"记录详情"}{row.step?` · 第 ${row.step} 步`:""}</span>{onClose&&<IconButton icon={X} label="关闭轨迹详情" onClick={onClose}/>}</div><div className={css["trace-detail-tabs"]} role="tablist" aria-label="轨迹详情视图" onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();const tabs=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')],index=tabs.indexOf(document.activeElement as HTMLButtonElement),next=tabs[e.key==="Home"?0:e.key==="End"?tabs.length-1:(index+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length];next?.click();next?.focus();}}>{[["overview","概述"],["content","内容"],["raw","原始记录"]].map(([value,label])=><button key={value} type="button" role="tab" id={id+value} aria-controls={id+"panel"} aria-selected={tab===value} tabIndex={tab===value?0:-1} onClick={()=>setTab(value)}>{label}</button>)}</div><div className={css["trace-detail-content"]} role="tabpanel" id={id+"panel"} aria-labelledby={id+tab} tabIndex={0}>
    {tab==="overview"?<><dl className={css["trace-metadata"]}>{fields.filter(([,value])=>value!==undefined&&value!=="").map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{row.message?.usage&&<><h3>{row.call?"关联模型响应用量":"Token 用量"}</h3><dl className={css["trace-metadata"]}>{[["未缓存输入",row.message.usage.input],["缓存读取",row.message.usage.cacheRead],["缓存写入",row.message.usage.cacheWrite],["输出",row.message.usage.output]].filter(([,value])=>value!==undefined).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{Number(value).toLocaleString("zh-CN")} tok</dd></div>)}</dl></>}<h3>内容摘要</h3><p className={css["trace-preview"]}>{preview.slice(0,300)}{preview.length>300?"…":""}</p></>:tab==="raw"?<><pre>{traceJSON(row.data)}</pre>{traceJSON(row.data)?.includes("[图片编码已省略]")&&<p className={css.muted}>原始记录省略图片编码；内容页可查看支持的图片附件。</p>}</>:row.call?<><h3>调用参数 · {row.call.name}</h3><pre>{traceJSON(row.call.arguments??{})}</pre><h3>执行结果</h3>{row.result?<><TraceContent message={row.result} plain/>{row.result.details?.diff&&<><h3>文件差异</h3><Code diff text={row.result.details.diff}/></>}</>:<p className={css.muted}>尚无对应结果记录。</p>}</>:row.message?<TraceContent message={row.message} plain={row.message.role==="toolResult"||row.message.role==="system"}/>:<pre>{traceJSON(row.data)}</pre>}
  </div></>;
}
function Trajectory() {
  const app=useApp(),[search,setSearch]=useState(""),[visible,setVisible]=useState(200),[selectedId,setSelectedId]=useState<string>(),[detailWidth,setDetailWidth]=useState(400),[wide,setWide]=useState(()=>matchMedia("(min-width:900px)").matches);
  const detailRef=useRef<HTMLElement>(null),bodyRef=useRef<HTMLDivElement>(null),anchor=useRef<HTMLButtonElement>();
  const ids=useMemo(()=>{const ids=new Set<string>();if(app.activeId)ids.add(app.activeId);let change=true;while(change){change=false;for(const r of app.state?.sessions||[])if(r.parentId&&ids.has(r.parentId)&&!ids.has(r.id)){ids.add(r.id);change=true;}}return [...ids];},[app.activeId,app.state?.sessions]);
  useEffect(()=>{const observer=new ResizeObserver(entries=>setWide(entries[0].contentRect.width>=720));if(bodyRef.current)observer.observe(bodyRef.current);return()=>observer.disconnect();},[]);
  useEffect(()=>{let alive=true;void Promise.all(ids.map(async id=>[id,await api<TraceEntry[]>(`/sessions/${id}/traces`)] as const)).then(entries=>{if(alive)useApp.setState(s=>({traces:{...s.traces,...Object.fromEntries(entries)}}));}).catch(app.fail);return()=>{alive=false;};},[ids.join(",")]);
  useEffect(()=>{setVisible(200);setSelectedId(undefined);},[app.activeId]);useEffect(()=>{setVisible(200);setSelectedId(undefined);},[search]);
  useEffect(()=>{if(selectedId&&wide)detailRef.current?.focus({preventScroll:true});},[selectedId,wide]);
  const traces=ids.flatMap(id=>app.traces[id]||[]).sort((a,b)=>a.at.localeCompare(b.at)),own=traces.filter(t=>t.sessionId===app.activeId),messages=app.snapshot?.messages||[];
  const measured=(value?:number)=>value!==undefined&&Number.isFinite(value)&&value>=0;
  const results=new Map(messages.filter(m=>m.role==="toolResult"&&m.toolCallId).map(m=>[m.toolCallId,m])),callIds=new Set(messages.flatMap(m=>traceParts(m).filter(p=>p.type==="toolCall").map(p=>p.id)));
  const rows:TrajectoryRow[]=[];let round=0,step=0;
  if(app.snapshot?.systemPrompt)rows.push({id:"system",kind:"系统",label:"当前系统提示词",data:app.snapshot.systemPrompt,sessionId:app.activeId});
  for(const [i,m] of messages.entries()){
    if(m.role==="user"){round++;step=0;}if(m.role==="assistant")step++;
    if(m.role==="toolResult"&&m.toolCallId&&callIds.has(m.toolCallId))continue;
    const parts=traceParts(m),content=parts.filter(p=>p.type!=="toolCall"&&(p.type!=="text"||Boolean(p.text?.trim()))&&(p.type!=="thinking"||Boolean(p.thinking?.trim()))),trace=own.find(t=>m.toolCallId?(t.data as {toolCallId?:string})?.toolCallId===m.toolCallId&&["tool_end","tool_error"].includes(t.type):m.role==="assistant"&&m.timestamp!==undefined&&t.type==="assistant"&&(t.data as {messageTimestamp?:number})?.messageTimestamp===m.timestamp);
    if(content.length||m.errorMessage||!parts.some(p=>p.type==="toolCall"))rows.push({id:`message-${m.entryId||m.timestamp||i}-${i}`,kind:m.role==="system"?"系统":m.role==="user"?"用户":m.role==="assistant"?"助手":m.role==="toolResult"?"工具":"上下文",label:m.role==="system"?"系统上下文与工具配置":content.map(p=>p.text||p.thinking||(p.type==="image"?"[图片附件]":"")).join(" ")||m.errorMessage||(m.role==="assistant"?"模型响应（无正文）":"空内容记录"),data:m,message:m,duration:measured(m.durationMs)?m.durationMs:measured(trace?.durationMs)?trace?.durationMs:undefined,round,step:step||undefined,at:m.timestamp,sessionId:app.activeId});
    for(const [j,part] of parts.entries())if(part.type==="toolCall"){
      const result=results.get(part.id),end=own.find(t=>["tool_end","tool_error"].includes(t.type)&&(t.data as {toolCallId?:string})?.toolCallId===part.id),start=own.find(t=>t.type==="tool_start"&&(t.data as {toolCallId?:string})?.toolCallId===part.id);
      const output=traceParts(result).map(p=>p.text||(p.type==="image"?"[图片附件]":"")).join(" ");
      rows.push({id:`tool-${m.entryId||i}-${part.id||j}`,kind:"工具",label:`${part.name||"工具"} · ${JSON.stringify(part.arguments??{})}${output?" → "+output:""}`,data:{message:m,result},message:m,call:part,result,duration:measured(result?.durationMs)?result?.durationMs:measured(end?.durationMs)?end?.durationMs:undefined,round,step,at:start?Date.parse(start.at):result?.timestamp,sessionId:app.activeId});
    }
  }
  for(const trace of traces){const child=trace.sessionId!==app.activeId||trace.type.startsWith("subagent_");if(child||["error","compaction_start","compaction_end","auto_retry_start","auto_retry_end"].includes(trace.type))rows.push({id:trace.id,kind:child?"子调用":"事件",label:trace.sessionId!==app.activeId?`${app.state?.sessions.find(r=>r.id===trace.sessionId)?.title||"子任务"} · ${trace.label}`:trace.label,data:trace,trace,duration:measured(trace.durationMs)?trace.durationMs:undefined,at:Date.parse(trace.at),sessionId:trace.sessionId});}
  const filtered=rows.filter(row=>!search||`${row.label} ${traceJSON(row.data)}`.toLowerCase().includes(search.toLowerCase())),selected=rows.find(row=>row.id===selectedId);
  const close=()=>{setSelectedId(undefined);requestAnimationFrame(()=>{if(anchor.current?.isConnected)anchor.current.focus({preventScroll:true});});};
  return <section id="panel-trajectory" role="tabpanel" aria-labelledby="tab-trajectory" className={classes("trajectory")} aria-label="轨迹"><div className={css["trace-controls"]}><span>{search?`${filtered.length} / ${rows.length}`:rows.length} 条记录</span><div className={css["trace-search"]}><Search size={14}/><Input aria-label="搜索轨迹" placeholder="搜索" value={search} onChange={e=>setSearch(e.target.value)}/></div></div><div className={css["trace-body"]} ref={bodyRef}><div className={css["trace-rows"]} role="list" aria-label="轨迹记录">{!filtered.length&&<Empty icon={Workflow} title={search?"没有匹配的记录":"当前会话暂无轨迹"}><p>发送任务后，可在这里检查模型消息与工具调用。</p></Empty>}{filtered.slice(0,visible).map(row=><div className={css["trace-row"]} role="listitem" key={row.id}><button type="button" data-trace-id={row.id} className={selected?.id===row.id?css["trace-selected"]:undefined} aria-expanded={selected?.id===row.id} title={row.label.slice(0,1000)} onClick={e=>{anchor.current=e.currentTarget;if(selected?.id===row.id)close();else setSelectedId(row.id);}}><small className={css["trace-round"]}>{row.round?`第 ${row.round} 轮`:""}</small><span className={classes(`trace-kind kind-${row.kind}`)}>{row.kind}</span><span className={css["trace-label"]}>{row.label}</span>{measured(row.duration)&&<small className={css["trace-duration"]}>{time(row.duration)}</small>}</button></div>)}{filtered.length>visible&&<Button variant="ghost" onClick={()=>setVisible(n=>n+200)}>加载更多（剩余 {filtered.length-visible} 条）</Button>}</div>{selected&&wide&&<><ResizeHandle label="调整轨迹详情宽度" value={detailWidth} min={280} max={640} direction={-1} onChange={setDetailWidth}/><aside className={css["trace-detail"]} style={{width:detailWidth}} ref={detailRef} tabIndex={-1} aria-label="轨迹详情" onKeyDown={e=>{if(e.key==="Escape"&&!e.defaultPrevented){e.preventDefault();close();}}}><TraceDetail key={selected.id} row={selected} onClose={close}/></aside></>}</div><Dialog open={Boolean(selected&&!wide)} onOpenChange={open=>{if(!open)close();}}><DialogContent className={css["trace-detail-dialog"]}><DialogHeader><DialogTitle>轨迹详情</DialogTitle><DialogDescription>已保存的 Pi 消息与运行事件</DialogDescription></DialogHeader>{selected&&<TraceDetail key={selected.id} row={selected}/>}</DialogContent></Dialog></section>;
}
type FileData={path:string;error?:string;html?:string;name?:string;size?:number;text?:string;image?:string;pdf?:string;unsupported?:string;entries?:{name:string;path:string;directory:boolean}[]};
function inspectorLayout(id?:string){try{const saved=JSON.parse(localStorage.getItem("pi-desk.layout."+id)||"{}");return {paths:Array.isArray(saved.paths)?saved.paths.filter((p:unknown)=>typeof p==="string").slice(0,20) as string[]:[],active:typeof saved.active==="string"&&(!saved.tab||saved.tab==="files")?saved.active:"",view:saved.view==="source"?"source":"preview",expanded:Array.isArray(saved.expanded)?saved.expanded.filter((p:unknown)=>typeof p==="string").slice(0,100) as string[]:[]};}catch{return {paths:[] as string[],active:"",view:"preview",expanded:[] as string[]};}}
const normalizeFile=(file:FileData)=>({...file,path:file.path.replace(/\\/g,"/"),entries:file.entries?.map(entry=>({...entry,path:entry.path.replace(/\\/g,"/")}))});
function PdfPreview({base64}:{base64:string}){
  const [url,setUrl]=useState("");useEffect(()=>{const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:"application/pdf"}));setUrl(url);return()=>URL.revokeObjectURL(url);},[base64]);
  return url?<iframe className={css["pdf-preview"]} title="PDF 文件预览" src={url}/>:null;
}
interface BrowserTab {id:string;title:string;url:string;requestedUrl?:string}
function BrowserPanel({tab,onTabs,onCapture}:{tab:BrowserTab;onTabs:(tabs:BrowserTab[])=>void;onCapture:(capture:ComposerCapture)=>void}) {
  const selected=tab.id;const [address,setAddress]=useState(""),[available,setAvailable]=useState(true),[error,setError]=useState(""),[pending,setPending]=useState(false);
  const [frame,setFrame]=useState<{id:string;url:string;image:string;width:number;height:number}>();
  const [picking, setPicking] = useState(false);
  const captureRequest = useRef<AbortController>(undefined);
  const canPick = useApp(s => Boolean(s.workspaceId) && !s.loading);
  const screen = useRef<HTMLTextAreaElement>(null);
  const viewport=useRef<HTMLDivElement>(null),current=useRef(selected),queue=useRef(Promise.resolve()),refresh=useRef<()=>Promise<void>>(async()=>{});
  const actual=tab.url;
  useEffect(()=>{setAddress(actual&&actual!=="about:blank"?actual:"");},[actual,selected]);
  useEffect(()=>{
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const update=async()=>{
      const status=await api<{available:boolean;tabs:BrowserTab[]}>("/browser",undefined,"GET",controller.signal);if(controller.signal.aborted)return;
      setAvailable(status.available);onTabs(status.tabs);
      const id=status.tabs.some(t=>t.id===selected)?selected:"";
      if(!id||!viewport.current||document.hidden)return;
      const {clientWidth,clientHeight}=viewport.current;
      const result=await api<NonNullable<typeof frame>>("/browser",{action:"view",id,width:Math.max(240,Math.min(2560,clientWidth)),height:Math.max(160,Math.min(1600,clientHeight))},"POST",controller.signal);
      if(!controller.signal.aborted&&current.current===id)setFrame(result);
    };
    refresh.current=update;
    const tick=async()=>{try{await update();}catch(e){if(!controller.signal.aborted)setError((e as Error).message);}finally{if(!controller.signal.aborted)timer=setTimeout(tick,1000);}};
    void tick();return()=>{controller.abort();captureRequest.current?.abort();clearTimeout(timer);};
  },[]);
  const command=(action:string,extra:Record<string,unknown>={})=>{
    const id=current.current;setPending(true);setError("");
    queue.current=queue.current.then(async()=>{await api("/browser",{action,id,...extra});if(!["pointer","keyboard","scroll"].includes(action))await refresh.current();}).catch(e=>{if((e as Error).name!=="AbortError")setError((e as Error).message);}).finally(()=>setPending(false));
  };
  const pick = async (x: number, y: number) => {
    if (!frame || !canPick || pending || captureRequest.current) return;
    const { activeId, workspaceId } = useApp.getState();
    const controller = captureRequest.current = new AbortController();
    setPending(true);
    setError("");
    try {
      const { id, url, width, height } = frame;
      const capture = await api<BrowserCapture>("/browser", { action: "pick", id, url, width, height, x, y }, "POST", controller.signal);
      const current = useApp.getState();
      if (!controller.signal.aborted && current.activeId === activeId && current.workspaceId === workspaceId) {
        setPicking(false);
        onCapture({ ...capture, sessionId: activeId, workspaceId });
      }
    } catch (error) {
      if (!controller.signal.aborted) setError((error as Error).message);
    } finally {
      captureRequest.current = undefined;
      if (!controller.signal.aborted) setPending(false);
    }
  };
  return <section className={css["browser-panel"]} role="tabpanel" aria-label="浏览器">
    <form className={css["browser-toolbar"]} onSubmit={e=>{e.preventDefault();const value=address.trim();if(value)command("navigate",{url:/^https?:\/\//i.test(value)?value:(/^(?:localhost|127(?:\.\d+){3}|\[::1\])(?=[:/]|$)/i.test(value)?"http://":"https://")+value});}}><IconButton icon={ArrowLeft} label="浏览器后退" disabled={!selected||pending} onClick={()=>command("back")}/><IconButton icon={ArrowRight} label="浏览器前进" disabled={!selected||pending} onClick={()=>command("forward")}/><IconButton icon={RotateCcw} label="刷新浏览器页面" disabled={!selected||pending} onClick={()=>command("reload")}/><IconButton icon={Search} label="点选网页元素" aria-pressed={picking} disabled={!canPick||pending||!frame||frame.url==="about:blank"} onClick={()=>{setPicking(!picking);setError("");if(!picking)screen.current?.focus();}}/><Input aria-label="浏览器地址" placeholder="输入网址" value={address} onChange={e=>setAddress(e.target.value)} disabled={!available}/><IconButton icon={ArrowRight} label="打开网址" type="submit" disabled={!available||!address.trim()||pending}/></form>
    {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
    <div ref={viewport} className={css["browser-viewport"]}>
      {picking&&<p className={css["browser-pick-hint"]} role="status">{pending?"正在截取元素…":"点击网页元素以添加到草稿。Enter 选中画面中心，Esc 退出。"}</p>}
      {frame?.id===selected&&frame.url==="about:blank"?<div className={css["browser-blank"]}><Search size={22}/><span>在地址栏输入网址</span></div>:frame?.id===selected?<textarea ref={screen} className={css["browser-screen"]} data-picking={picking||undefined} aria-label={picking?"点选元素，或按 Enter 选中画面中心":"浏览器页面，点击后可输入或滚动"} defaultValue="" spellCheck={false} style={{backgroundImage:`url("${frame.image}")`}}
        onPointerDown={e=>{if(e.button!==0)return;const rect=e.currentTarget.getBoundingClientRect();const x=(e.clientX-rect.left)*frame.width/rect.width,y=(e.clientY-rect.top)*frame.height/rect.height;if(picking){e.preventDefault();void pick(x,y);}else command("pointer",{x,y});}}
        onChange={e=>{if((e.nativeEvent as InputEvent).isComposing)return;if(e.target.value&&!picking)command("keyboard",{text:e.target.value});e.target.value="";}}
        onKeyDown={e=>{if(picking){if(e.key==="Tab")return;e.stopPropagation();e.preventDefault();if(e.key==="Escape"&&!pending){setPicking(false);setError("");}else if(e.key==="Enter")void pick(frame.width/2,frame.height/2);return;}if(e.nativeEvent.isComposing||["Shift","Control","Alt","Meta","Dead","Process"].includes(e.key))return;if(e.key==="Tab"||(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="v")return;e.stopPropagation();if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey)return;e.preventDefault();command("keyboard",{key:[e.ctrlKey?"Control":"",e.metaKey?"Meta":"",e.altKey?"Alt":"",e.shiftKey?"Shift":"",e.key===" "?"Space":e.key].filter(Boolean).join("+")});}}
        onWheel={e=>{if(!captureRequest.current)command("scroll",{x:e.deltaX,y:e.deltaY});}}/>:<div className={css["file-loading"]}>{!available?"未找到 Chrome / Edge / Chromium，请先安装浏览器。":selected?<><LoaderCircle size={20} className={css.spin}/><span>正在加载网页…</span></>:<span>输入网址，或等待 Agent 打开网页。</span>}</div>}
    </div>
  </section>;
}
function Inspector({workspace,onClose,onExpand,full,request,onRequestHandled,onBrowserCapture}:{workspace?:Workspace;onBrowserCapture:(capture:ComposerCapture)=>void;onClose?:()=>void;onExpand?:()=>void;full?:boolean;request?:{workspaceId:string;path:string};onRequestHandled?:()=>void}) {
  const app=useApp(),browserEnabled=app.state?.preferences.pluginOverrides?.["builtin:browser"]!==false;
  const [selectedPanel,setPanel]=useState("start"),[filesOpen,setFilesOpen]=useState(false),[browsers,setBrowsers]=useState<BrowserTab[]>([]);
  const [files,setFiles]=useState<(FileData&{id:string;version:number})[]>([]),[active,setActive]=useState(""),[directories,setDirectories]=useState<Record<string,FileData>>({}),[expanded,setExpanded]=useState<string[]>([]),[fileView,setFileView]=useState("preview"),[error,setError]=useState(""),[pending,setPending]=useState(false),[loadingDirs,setLoadingDirs]=useState<string[]>([]),[ready,setReady]=useState("");
  const openingFile=request?.path&&workspace?.id===request.workspaceId&&(!workspace.remote||workspace.remote.connected);
  const lastBrowser=browserEnabled?browsers.at(-1):undefined;
  const defaultPanel=openingFile||files.length?"file":filesOpen?"files":lastBrowser?`browser:${lastBrowser.id}`:"start";
  const panel=selectedPanel==="start"?defaultPanel:selectedPanel;
  const browser=browserEnabled?browsers.find(tab=>panel===`browser:${tab.id}`):undefined;
  const showBrowser=(tab:BrowserTab)=>{selection.current++;setPending(false);setBrowsers(tabs=>tabs.some(t=>t.id===tab.id)?tabs:[...tabs,tab]);setPanel(`browser:${tab.id}`);};
  useEffect(()=>{
    const request=app.browserRequest;if(!request||!browserEnabled)return;
    if(request.id){
      showBrowser({id:request.id,url:"",title:""});
      useApp.setState({browserRequest:undefined});
      return;
    }
    const controller=new AbortController();
    const opening=api<{tabs:(BrowserTab&{owned:boolean})[]}>("/browser",undefined,"GET",controller.signal).then(status=>request.url?(!request.fresh&&status.tabs.find(t=>t.url===request.url||t.requestedUrl===request.url))||api<BrowserTab>("/browser",{action:"open",url:request.url},"POST",controller.signal):undefined);
    void opening.then(tab=>{if(!controller.signal.aborted&&tab)showBrowser(tab);}).catch(e=>{if(!controller.signal.aborted)app.fail(e);}).finally(()=>{if(!controller.signal.aborted&&useApp.getState().browserRequest===request)useApp.setState({browserRequest:undefined});});return()=>controller.abort();
  },[app.browserRequest,browserEnabled]);
  useEffect(()=>{if(!browserEnabled&&panel.startsWith("browser:"))setPanel("start");},[browserEnabled,panel]);
  const file=files.find(f=>f.id===active),path=file?.path||"",isMarkdown=/\.(?:md|markdown|mdown)$/i.test(path),isHtml=/\.html?$/i.test(path);
  const inspectorRef=useRef<HTMLElement>(null);
  const [showTree,setShowTree]=useState(false);const treeId=useId(),previewTree=useRef<HTMLElement>(null);
  const epoch=useRef(0),selection=useRef(0),lastPath=useRef("");const tabList=useRef<HTMLDivElement>(null);
  useEffect(()=>{tabList.current?.querySelector('[role="tab"][aria-selected="true"]')?.parentElement?.scrollIntoView({block:"nearest",inline:"nearest"});},[active,files.length,panel,browsers.length]);
  const newBrowser=async()=>{if(app.agentTab)useApp.setState({followBrowser:false});setPending(true);try{const tab=await api<{id:string;url:string}>("/browser",{action:"open"});showBrowser({...tab,title:""});}catch(e){app.fail(e);}finally{setPending(false);}};
  const closeBrowser=async(id:string)=>{try{await api("/browser",{action:"close",id});setBrowsers(tabs=>tabs.filter(t=>t.id!==id));if(panel===`browser:${id}`)setPanel("start");}catch(e){app.fail(e);}};
  const syncBrowsers=(tabs:BrowserTab[])=>{setBrowsers(current=>current.flatMap(tab=>{const next=tabs.find(t=>t.id===tab.id);return next?[next]:[];}));if(panel.startsWith("browser:")&&!tabs.some(tab=>panel===`browser:${tab.id}`))setPanel("start");};
  const read=async(path:string)=>normalizeFile(await api<FileData>(`/files/${workspace!.id}/preview`,{path}));
  const list=async(path:string)=>normalizeFile(await api<FileData>(`/files/${workspace!.id}?path=${encodeURIComponent(path)}`));
  const loadDirectory=async(path:string)=>{if(!workspace)return;const generation=epoch.current;setLoadingDirs(value=>[...value,path]);try{const result=await list(path);if(generation===epoch.current)setDirectories(value=>({...value,[result.path]:result}));}catch(e){if(generation===epoch.current){lastPath.current=path;setError((e as Error).message);}}finally{if(generation===epoch.current)setLoadingDirs(value=>value.filter(p=>p!==path));}};
  useEffect(()=>{if(!showTree||!path||!workspace||/^(?:[A-Za-z]:|\/)/.test(path))return;const parts=path.split("/").slice(0,-1),parents=parts.map((_,i)=>parts.slice(0,i+1).join("/"));setExpanded(value=>[...new Set([...value,...parents])]);},[showTree,path,workspace?.id]);
  useEffect(()=>{if(showTree)previewTree.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({block:"nearest"});},[showTree,active,directories]);
  const open=async(target:string)=>{
    if(!workspace)return;
    const generation=epoch.current,token=++selection.current;
    lastPath.current=target;setError("");setPending(true);setPanel(target?"file":"files");
    const current=files.find(f=>f.path===target);
    if(current)setActive(current.id);
    try{
      const data=await read(target);
      if(generation!==epoch.current||token!==selection.current)return;
      if(data.entries){
        setFilesOpen(true);setPanel("files");setDirectories(value=>({...value,[data.path]:data}));
        setExpanded(value=>[...new Set([...value,...data.path.split("/").map((_,i)=>data.path.split("/").slice(0,i+1).join("/"))])]);
      }else{
        const existing=current||files.find(f=>f.path===data.path);
        const item={...data,id:existing?.id||localId(),version:Date.now()};
        setFiles(value=>existing?value.map(f=>f.id===existing.id?item:f):[...value,item]);setActive(item.id);
        if(!existing&&/\.html?$/i.test(data.path))setFileView("preview");
      }
    }catch(e){
      if(generation!==epoch.current||token!==selection.current)return;
      const message=(e as Error).message;
      if(!target)setError(message);
      else{
        const item={path:target,id:current?.id||localId(),version:-1,error:message};
        setFiles(value=>current?value.map(f=>f.id===current.id?item:f):[...value,item]);setActive(item.id);
      }
    }finally{if(generation===epoch.current&&token===selection.current)setPending(false);}
  };
  useEffect(()=>{
    ++epoch.current;setReady("");setFiles([]);setActive("");setFilesOpen(false);setShowTree(false);setPanel(current=>current==="file"||current==="files"?"start":current);setDirectories({});setError("");setLoadingDirs([]);setPending(false);
    if(!workspace)return;
    if(workspace.remote&&!workspace.remote.connected){setError("SSH 未连接，连接后可浏览远端文件。");return;}
    const saved=inspectorLayout(workspace.id),tabs=saved.paths.map(p=>({path:p.replace(/\\/g,"/"),id:localId(),version:0}));
    setFiles(tabs);setActive((tabs.find(f=>f.path===saved.active.replace(/\\/g,"/"))||tabs.at(-1))?.id||"");
    setFileView(saved.view);setExpanded(saved.expanded);setReady(workspace.id);
    return()=>{epoch.current++;};
  },[workspace?.id,workspace?.remote?.connected]);
  useEffect(()=>{
    if(ready!==workspace?.id||request)return;
    if(!pending && panel==="file"&&file?.version===0)void open(file.path);
  },[panel,active,ready,request,file?.version,pending]);
  useEffect(()=>{
    if(ready && ready===workspace?.id && (panel==="files" || panel==="file"&&showTree)){
      for(const dir of ["",...expanded.filter(Boolean)])if(!directories[dir]&&!loadingDirs.includes(dir))void loadDirectory(dir);
    }
  },[panel,showTree,ready,expanded]);
  useEffect(()=>{if(workspace&&ready===workspace.id)localStorage.setItem("pi-desk.layout."+workspace.id,JSON.stringify({tab:"files",paths:files.map(f=>f.path).slice(-20),active:path,view:fileView,expanded}));},[workspace?.id,ready,files,active,fileView,expanded]);
  useEffect(()=>{if(request&&request.workspaceId===workspace?.id&&ready===workspace.id){if(!request.path){setFilesOpen(true);setPanel("files");}void open(request.path);onRequestHandled?.();}},[request,ready,workspace?.id]);
  const absolute=path&&workspace?(resolveLink(path,workspace.path) as {path?:string})?.path||path:workspace?.path||"";
  const shownPath=workspace?.path.includes("\\")?absolute.replace(/\//g,"\\"):absolute;
  const closeFile=(id:string)=>{selection.current++;setPending(false);setError("");setFiles(value=>value.filter(f=>f.id!==id));if(id===active){const index=files.findIndex(f=>f.id===id);const next=files[index-1]?.id||files[index+1]?.id||"";setActive(next);if(!next&&panel==="file")setPanel("start");}};
  const select=(id:string)=>{if(app.agentTab)useApp.setState({followBrowser:false});if(id)setActive(id);else setFilesOpen(true);setPanel(id?"file":"files");selection.current++;setPending(false);setError("");};
  const tree=(directory:string):ReactNode=><ul className={css["file-tree"]}>{directories[directory]?.entries?.map(entry=><li key={entry.path}><button className={classes(`file-row ${entry.path===path?"file-row-active":""}`)} title={entry.path} data-resource-path={entry.directory?undefined:entry.path} aria-current={entry.path===path?"true":undefined} aria-expanded={entry.directory?expanded.includes(entry.path):undefined} aria-busy={loadingDirs.includes(entry.path)} onClick={()=>{setError("");if(entry.directory){setExpanded(value=>value.includes(entry.path)?value.filter(p=>p!==entry.path):[...value,entry.path]);}else void open(entry.path);}}>{entry.directory&&<ChevronRight size={12} className={css["folder-chevron"]}/>} {loadingDirs.includes(entry.path)?<LoaderCircle size={16} className={css.spin}/>:entry.directory?(expanded.includes(entry.path)?<FolderOpen size={16}/>:<Folder size={16}/>):<File size={16}/>}<span>{entry.name}</span></button>{entry.directory&&expanded.includes(entry.path)&&(directories[entry.path]?tree(entry.path):!loadingDirs.includes(entry.path)&&<p className={css["file-tree-note"]}>无法读取目录，请刷新后重试。</p>)}</li>)}{directories[directory]?.entries?.length===0&&<li className={css["file-tree-note"]}>空文件夹</li>}</ul>;
  return <aside ref={inspectorRef} className={css.inspector} aria-label="右侧文件与浏览器面板" onKeyDown={e=>{if(e.key==="Escape"&&panel==="file"&&showTree){e.preventDefault();e.stopPropagation();setShowTree(false);document.getElementById(treeId+"-toggle")?.focus();}}}><div className={css["document-header"]}><div className={css["document-tabs"]} ref={tabList} role="tablist" aria-label="工具标签" onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)||(e.target as HTMLElement).getAttribute("role")!=="tab")return;e.preventDefault();const tabs=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')],index=tabs.indexOf(e.target as HTMLButtonElement),next=e.key==="Home"?0:e.key==="End"?tabs.length-1:(index+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;tabs[next].click();tabs[next].focus();}}>
    {panel==="start"&&<div className={css.active}><button role="tab" aria-selected="true"><Activity size={16}/><span>开始</span></button><IconButton icon={X} label="关闭开始页" onClick={onClose}/></div>}
    {filesOpen&&<div className={panel==="files"?css.active:""}><button role="tab" aria-selected={panel==="files"} tabIndex={panel==="files"?0:-1} onClick={()=>select("")}><Folder size={16}/><span>工作区文件</span></button><IconButton icon={X} label="关闭工作区文件" onClick={()=>{setFilesOpen(false);if(panel==="files")setPanel("start");}}/></div>}
    {files.map(f=><div key={f.id} className={panel==="file"&&f.id===active?css.active:""}><button role="tab" aria-selected={panel==="file"&&f.id===active} tabIndex={panel==="file"&&f.id===active?0:-1} title={f.path} onClick={()=>select(f.id)}>{/\.(?:md|markdown)$/i.test(f.path)?<span aria-hidden="true" className={css["file-type-icon"]}>MD</span>:<File size={15}/>}<span>{f.name||f.path.split("/").at(-1)}</span></button><IconButton icon={X} label={`关闭 ${f.name||f.path}`} onClick={()=>closeFile(f.id)}/></div>)}
    {browserEnabled&&browsers.map(tab=><div key={tab.id} className={browser?.id===tab.id?css.active:""}><button role="tab" aria-selected={browser?.id===tab.id} tabIndex={browser?.id===tab.id?0:-1} title={tab.url} onClick={()=>{useApp.setState({followBrowser:tab.id===app.agentTab});setPanel(`browser:${tab.id}`);}}><LayoutPanelLeft size={15}/><span>{tab.title||"新建浏览器"}</span></button><IconButton icon={X} label={`关闭浏览器：${tab.title||"新建浏览器"}`} onClick={()=>void closeBrowser(tab.id)}/></div>)}
    </div><Menu label="打开工具" className={css["document-add"]} trigger={<Plus size={16}/>}>{app.agentTab&&browserEnabled&&<MenuItem selected={app.followBrowser!==false} onClick={()=>useApp.setState({followBrowser:true,browserRequest:{id:app.agentTab,version:Date.now()}})}>跟随 Agent 浏览器</MenuItem>}<MenuItem disabled={!workspace} onClick={()=>select("")}><FolderOpen size={16}/>工作区文件</MenuItem>{browserEnabled&&<MenuItem disabled={pending} onClick={()=>void newBrowser()}><LayoutPanelLeft size={16}/>新建浏览器</MenuItem>}</Menu><div className={css["document-actions"]}>{onExpand&&<IconButton icon={Expand} label={full?"还原右侧面板":"最大化右侧面板"} onClick={onExpand}/>} {onClose&&<IconButton icon={PanelRightClose} label="收起右侧面板" onClick={onClose}/>}</div></div>
    {panel==="start"?<section className={css["inspector-start"]} role="tabpanel" aria-label="开始"><div className={css["inspector-start-actions"]}><button disabled={!workspace} onClick={()=>select("")}><FolderOpen size={25}/><span><strong>工作区文件</strong><small>浏览会话工作区的文件</small></span><ChevronRight size={18}/></button>{browserEnabled&&<button disabled={pending} onClick={()=>void newBrowser()}><LayoutPanelLeft size={25}/><span><strong>新建浏览器</strong><small>打开网页，与 Agent 协同操作</small></span><Plus size={18}/></button>}</div></section>:browser?<BrowserPanel key={browser.id} tab={browser} onTabs={syncBrowsers} onCapture={onBrowserCapture}/>:!workspace?<Empty icon={FolderOpen} title="尚未选择工作区"/>:<>
    <div className={css["document-path"]}><span title={panel==="files"?workspace.path:shownPath}>{panel==="files"?workspace.name:path}</span>{panel==="file"&&path&&<small>{file?.pdf?"PDF":file?.image?"图片":isMarkdown?"Markdown":path.split(".").at(-1)?.toUpperCase()||"文本"}</small>}<IconButton icon={RotateCcw} label={panel==="file"?"刷新文件":"刷新文件列表"} disabled={pending} onClick={()=>{setError("");if(panel==="file")void open(path);else for(const path of ["",...expanded])void loadDirectory(path);}}/>{panel==="file"&&file&&(isMarkdown||isHtml)&&<Menu label="文件显示方式" className={css["document-display"]} trigger={<><span>T</span><ChevronDown size={10}/></>}><MenuItem selected={fileView==="preview"} disabled={isHtml&&!file.html} title={isHtml&&!file.html?workspace.remote?"远端 HTML 暂不支持网页效果":file.unsupported||"当前文件不支持网页效果":undefined} onClick={()=>setFileView("preview")}>{isHtml?"网页效果":"Markdown 预览"}</MenuItem><MenuItem selected={fileView==="source"} onClick={()=>setFileView("source")}>源代码</MenuItem></Menu>}{panel==="file"&&<><OpenWith workspace={workspace} filePath={path}/><IconButton id={treeId+"-toggle"} icon={showTree?FolderOpen:Folder} label={showTree?"隐藏目录树":"显示目录树"} aria-expanded={showTree} aria-controls={treeId} className={showTree?css["file-tree-toggle-active"]:undefined} onClick={()=>setShowTree(!showTree)}/></>}</div>
    <div className={css["file-preview-body"]}>{(error||panel==="file"&&file?.error)?<div className={css["file-error"]} role="alert"><p>无法预览文件：{error||file?.error}</p><Button variant="outline" size="sm" onClick={()=>void open(panel==="file"?path:lastPath.current)}>重试</Button></div>:pending?<div className={css["file-loading"]} role="status"><LoaderCircle size={20} className={css.spin}/><span>正在读取…</span></div>:<section className={css["file-content"]} role="tabpanel" aria-label={panel==="file"?(file?.name||path):"工作区文件"}>{panel==="files"?tree(""):file?.unsupported?<Empty icon={File} title={file.unsupported}><p>{file.name} · {format(file.size)} B</p></Empty>:file?.pdf?<PdfPreview base64={file.pdf}/>:file?.image?<div className={css["image-preview"]}><img src={file.image} alt={file.name||file.path}/></div>:file&&(isHtml&&file.html&&fileView==="preview"?<iframe key={file.id+file.version} className={css["pdf-preview"]} title="HTML 网页预览" sandbox="allow-scripts" src={file.html}/>:isMarkdown&&fileView==="preview"?<div className={css["document-markdown"]}><Markdown text={file.text||""} base={absolute.replace(/[/\\][^/\\]*$/,"")}/></div>:<Code path={file.path} text={file.text||""}/>)}</section>}
    {panel==="file"&&showTree&&<aside id={treeId} ref={previewTree} className={css["preview-tree"]} aria-label="目录树">{tree("")}</aside>}</div>
    </>}<ResourceMenu host={inspectorRef} workspace={workspace} resolve={event=>{const row=(event.target as Element).closest<HTMLElement>("[data-resource-path]");return row&&workspace?resolveLink(row.dataset.resourcePath!,workspace.path):undefined;}}/></aside>;
}

function SchedulesDialog({open,onOpenChange}:{open:boolean;onOpenChange:(open:boolean)=>void}) {
  const app=useApp();const [editing,setEditing]=useState<Partial<ScheduledTask>>();const [removing,setRemoving]=useState<ScheduledTask>();const [pending,setPending]=useState(false);const [error,setError]=useState("");const [timezone,setTimezone]=useState("");
  useEffect(()=>{let alive=true;if(open){setError("");void api<{timezone:string}>("/schedules").then(r=>{if(alive)setTimezone(r.timezone);}).catch(e=>{if(alive)setError(e.message);});}return()=>{alive=false;};},[open]);
  const tasks=app.state?.schedules||[];
  const [modelOptions,setModelOptions]=useState<Catalog["models"]>();
  const workspaceId=editing?.workspaceId;
  useEffect(()=>{
    setModelOptions(undefined);
    if(!workspaceId)return;
    const controller=new AbortController();
    void api<Catalog>(`/models?workspaceId=${encodeURIComponent(workspaceId)}`,undefined,"GET",controller.signal).then(c=>{
      if(controller.signal.aborted)return;
      setModelOptions(c.models);
      const model=c.models.find(m=>m.provider===c.defaultProvider&&m.id===c.defaultModel) || c.models[0];
      if(model)setEditing(current=>current?.workspaceId===workspaceId&&!current.model?{...current,model:`${model.provider}/${model.id}`,thinking:model.thinking}:current);
    }).catch(e=>{if(!controller.signal.aborted){setError(e.message);setModelOptions([]);}});
    return ()=>controller.abort();
  },[workspaceId]);
  const edit=(task?:ScheduledTask)=>{setError("");setEditing(task?{...task}:{name:"",prompt:"",workspaceId:app.state?.workspaces.find(w=>w.id===app.workspaceId&&!w.hidden)?.id||app.state?.workspaces.find(w=>!w.hidden)?.id,mode:"standard",frequency:"daily",time:"09:00",weekday:1,enabled:true});};
  const update=(data:Partial<ScheduledTask>)=>setEditing(current=>({...current,...data}));
  const taskModel=modelOptions?.find(m=>`${m.provider}/${m.id}`===editing?.model);
  const taskThinking=editing?.thinking??"off";
  const validModel=taskModel?.thinkingLevels.includes(taskThinking);
  const mutate=async(action:()=>Promise<unknown>)=>{setPending(true);setError("");try{await action();}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  const save=()=>mutate(async()=>{if(!validModel)throw Error("请选择可用的模型和推理等级");await api(editing?.id?`/schedules/${editing.id}`:"/schedules",editing,editing?.id?"PATCH":"POST");setEditing(undefined);});
  const status:Record<string,string>={running:"运行中",idle:"已完成",paused:"已中断",error:"失败",skipped:"已跳过",truncated:"达到输出上限"};
  return <><Dialog open={open} onOpenChange={value=>{if(!pending){onOpenChange(value);if(!value){setEditing(undefined);setError("");}}}}><DialogContent className={css["schedules-dialog"]}><DialogHeader><DialogTitle>定时任务</DialogTitle><DialogDescription>按 {timezone||"服务主机时区"} 运行；页面关闭后继续，服务退出后停止。停机期间的计划不会补跑。</DialogDescription></DialogHeader>{error&&<p role="alert" className={css["inline-error"]}>{error}</p>}
    {editing?<form onSubmit={e=>{e.preventDefault();void save();}} className={css["schedule-form"]}>
      <label className={css["field-label"]}>任务名称<Input aria-label="任务名称" required maxLength={200} value={editing.name||""} onChange={e=>update({name:e.target.value})}/></label>
      <label className={css["field-label"]}>工作区<Select aria-label="任务工作区" value={editing.workspaceId||""} onValueChange={value=>{setModelOptions(undefined);setError("");update({workspaceId:value,model:"",thinking:undefined});}}><option value="">选择工作区</option>{app.state?.workspaces.filter(w=>!w.hidden).map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</Select></label>
      <label className={css["field-label"]}>任务内容<Textarea aria-label="任务内容" required rows={4} value={editing.prompt||""} onChange={e=>update({prompt:e.target.value})}/></label>
      <label className={css["field-label"]}>模型<Select aria-label="任务模型" value={editing.model||""} disabled={!modelOptions?.length} onValueChange={value=>update({model:value,thinking:modelOptions?.find(m=>`${m.provider}/${m.id}`===value)?.thinking})}><option value="">{workspaceId&&!modelOptions?"正在加载模型…":modelOptions?.length?"选择可用模型":"没有可用模型"}</option>{modelOptions&&editing.model&&!taskModel&&<option disabled value={editing.model}>{editing.model} · 不可用</option>}{modelOptions?.map(m=><option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>{m.name} · {m.provider}</option>)}</Select></label>
      <label className={css["field-label"]}>运行模式<Select aria-label="任务模式" value={editing.mode||"standard"} onValueChange={value=>update({mode:value as Mode})}>{agentModes(app.state?.preferences.modes).map(mode=><option key={mode.id} value={mode.id}>{mode.name}</option>)}</Select></label>
      <label className={css["field-label"]}>推理等级<Select aria-label="任务推理等级" value={taskThinking} disabled={!taskModel} onValueChange={value=>update({thinking:value})}>{!validModel&&<option disabled value={taskThinking}>{taskModel?"请选择支持的等级":"请先选择模型"}</option>}{taskModel?.thinkingLevels.map(value=><option value={value} key={value}>{thinkingLabel(value)}</option>)}</Select></label>
      <label className={css["field-label"]}>频率<Select aria-label="任务频率" value={editing.frequency||"daily"} onValueChange={value=>update({frequency:value as ScheduledTask["frequency"]})}><option value="once">单次</option><option value="daily">每天</option><option value="weekly">每周</option></Select></label>
      {editing.frequency==="once"?<label className={css["field-label"]}>运行日期<Input aria-label="运行日期" required type="datetime-local" value={editing.runAt?new Date(Date.parse(editing.runAt)-new Date(editing.runAt).getTimezoneOffset()*60000).toISOString().slice(0,16):""} onChange={e=>update({runAt:e.target.value?new Date(e.target.value).toISOString():undefined})}/></label>:<label className={css["field-label"]}>运行时间<Input aria-label="运行时间" required type="time" value={editing.time||"09:00"} onChange={e=>update({time:e.target.value})}/></label>}
      {editing.frequency==="weekly"&&<label className={css["field-label"]}>星期<Select aria-label="运行星期" value={editing.weekday??1} onValueChange={value=>update({weekday:Number(value)})}>{["日","一","二","三","四","五","六"].map((name,i)=><option key={i} value={i}>星期{name}</option>)}</Select></label>}
      <DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setEditing(undefined)}>返回列表</Button><Button type="submit" disabled={pending||!validModel}>保存任务</Button></DialogFooter>
    </form>:<><div className={css["schedule-list"]}>{!tasks.length&&<p className={css.muted}>还没有定时任务。</p>}{tasks.map(task=><section key={task.id} className={css["schedule-card"]}><header><strong>{task.name}</strong><span>{task.lastStatus==="running"?status.running:task.enabled?"已启用":"已暂停"}</span></header><p>{app.state?.workspaces.find(w=>w.id===task.workspaceId)?.name||"工作区已移除"} · {task.frequency==="once"?"单次":task.frequency==="daily"?"每天":`每周${["日","一","二","三","四","五","六"][task.weekday??1]}`} {task.frequency==="once"?new Date(task.runAt||0).toLocaleString("zh-CN"):task.time}</p><p>{task.model} · {thinkingLabel(task.thinking||"off")}</p>{task.nextRunAt&&<p>下次：{new Date(task.nextRunAt).toLocaleString("zh-CN")}</p>}{task.lastStatus&&<p>上次：{status[task.lastStatus]} {task.lastRunAt&&new Date(task.lastRunAt).toLocaleString("zh-CN")}</p>}{task.lastError&&<p className={css["inline-error"]}>{task.lastError}</p>}<div className={css["settings-actions"]}><Button size="sm" variant="outline" disabled={pending||task.lastStatus==="running"} onClick={()=>edit(task)}>编辑</Button><Button size="sm" variant="outline" disabled={pending||task.lastStatus==="running"} onClick={()=>void mutate(()=>api(`/schedules/${task.id}`,{enabled:!task.enabled},"PATCH"))}>{task.enabled?"暂停":"启用"}</Button><Button size="sm" variant="outline" disabled={pending||task.lastStatus==="running"} onClick={()=>void mutate(()=>api(`/schedules/${task.id}/run`,{}))}>立即运行</Button>{task.lastStatus==="running"&&<Button size="sm" variant="outline" onClick={()=>void mutate(()=>api(`/schedules/${task.id}/stop`,{}))}>停止</Button>}{task.lastSessionId&&app.state?.sessions.some(s=>s.id===task.lastSessionId)&&<Button size="sm" variant="ghost" onClick={()=>{onOpenChange(false);void app.select(task.lastSessionId!);}}>查看会话</Button>}<Button size="sm" variant="ghost" disabled={pending||task.lastStatus==="running"} onClick={()=>setRemoving(task)}>删除</Button></div></section>)}</div><DialogFooter><Button onClick={()=>edit()}>新建定时任务</Button></DialogFooter></>}
    </DialogContent></Dialog><Dialog open={Boolean(removing)} onOpenChange={value=>{if(!value&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>删除定时任务？</DialogTitle><DialogDescription>删除“{removing?.name}”的计划，已生成的会话会保留。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>取消</Button><Button variant="destructive" disabled={pending} onClick={()=>void mutate(async()=>{await api(`/schedules/${removing!.id}`,undefined,"DELETE");setRemoving(undefined);})}>确认删除</Button></DialogFooter></DialogContent></Dialog></>;
}
function openWorkspace(workspaceId:string) {
  localStorage.removeItem("pi-desk.active");
  useApp.getState().setPage("workbench");
  useApp.setState({workspaceId,activeId:"",snapshot:undefined,configuration:undefined,history:undefined,loading:false,error:""});
}

function WorkspaceDialog({onOpenChange}:{onOpenChange:(value:boolean)=>void}) {
  const [path,setPath]=useState(""), [remote,setRemote]=useState(false), [target,setTarget]=useState(""), [port,setPort]=useState("");
  const [listing,setListing]=useState<{path:string;parent:string;drives?:string[];entries:{name:string;path:string}[]}>();
  const [error,setError]=useState(""), [pending,setPending]=useState(false), [loading,setLoading]=useState(false);
  const browsing=useRef<AbortController>(), opened=useRef(true);
  const changePath=(value:string)=>{
    browsing.current?.abort();setPath(value);setListing(undefined);setError("");setLoading(false);
  };
  const browse=async(value:string)=>{
    changePath(value);setLoading(true);
    const controller=browsing.current=new AbortController();
    try {
      const data=await api<NonNullable<typeof listing>>(`/browse?path=${encodeURIComponent(value)}`,undefined,"GET",controller.signal);
      if(!controller.signal.aborted){setListing(data);setPath(data.path);}
    } catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
    finally{if(!controller.signal.aborted)setLoading(false);}
  };
  useEffect(()=>{
    opened.current=true;void browse("");
    return ()=>{opened.current=false;browsing.current?.abort();};
  },[]);
  const add=async(selected:string)=>{
    if(pending||!selected.trim()||remote&&!target.trim())return;
    browsing.current?.abort();setLoading(false);setPending(true);setError("");
    try {
      const w=await api<Workspace>("/workspaces",{path:selected,remote,target,port:port?Number(port):undefined});
      if(opened.current){openWorkspace(w.id);onOpenChange(false);}
    } catch(e){if(opened.current)setError((e as Error).message);}
    finally{if(opened.current)setPending(false);}
  };
  return <Dialog open onOpenChange={onOpenChange}><DialogContent className={css["workspace-dialog"]}>
    <DialogHeader><DialogTitle>添加工作区</DialogTitle><DialogDescription>{remote?"使用已有 SSH 配置、密钥和 known_hosts 校验连接；首次连接会上传独立 Go helper；Pi、模型认证与会话历史在本机运行，远端无需 Node。":"输入服务主机上的项目路径，或从下方选择目录。"}</DialogDescription></DialogHeader>
    <form onSubmit={e=>{e.preventDefault();void add(path);}}>
      <label className={css["field-label"]}>工作区类型<Select aria-label="工作区类型" value={remote?"ssh":"local"} disabled={pending} onValueChange={value=>{setRemote(value==="ssh");if(value==="local")void browse("");else changePath("");}}><option value="local">本地</option><option value="ssh">SSH</option></Select></label>
      {remote&&<><label className={css["field-label"]}>SSH 主机别名<Input aria-label="SSH 主机别名" value={target} onChange={e=>setTarget(e.target.value)} disabled={pending} placeholder="~/.ssh/config 中的 Host"/></label><label className={css["field-label"]}>端口（留空使用 SSH 配置）<Input aria-label="SSH 端口" type="number" min={1} max={65535} value={port} onChange={e=>setPort(e.target.value)} disabled={pending}/></label></>}
      <label className={css["field-label"]} htmlFor="workspace-path">{remote?"远端项目绝对路径":"项目路径"}</label>
      <div className={css["input-action"]}><Input id="workspace-path" value={path} disabled={pending} placeholder={remote?"/home/user/project":undefined} onChange={e=>changePath(e.target.value)}/>{!remote&&<Button variant="outline" disabled={pending} onClick={()=>void browse(path)}>浏览</Button>}</div>
      {loading&&<p role="status" className={css.muted}>正在读取目录…</p>}
      {!remote&&listing&&<div className={css["directory-browser"]}>
        <button type="button" disabled={pending||listing.parent===listing.path} onClick={()=>void browse(listing.parent)}><ArrowLeft size={14}/>上级目录</button>
        {listing.drives?.map(drive=><button type="button" key={drive} disabled={pending} onClick={()=>void browse(drive)}><Folder size={15}/>{drive}</button>)}
        {listing.entries.map(entry=><div key={entry.path}>
          <button type="button" disabled={pending} aria-label={`进入 ${entry.name}`} onClick={()=>void browse(entry.path)}><Folder size={15}/><span>{entry.name}</span><ChevronRight size={14}/></button>
          <IconButton icon={Plus} label={`添加 ${entry.name} 为工作区`} disabled={pending} onClick={()=>void add(entry.path)}/>
        </div>)}
        {!listing.entries.length&&<p>此目录没有子目录，可直接添加为工作区。</p>}
      </div>}
      {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}
      {pending&&remote&&<p role="status">正在连接并准备远端环境。关闭窗口后，连接仍会继续。</p>}
      <DialogFooter><Button variant="outline" onClick={()=>onOpenChange(false)}>取消</Button><Button type="submit" disabled={!path.trim()||pending||remote&&!target.trim()}>{pending&&<LoaderCircle size={14} className={css.spin}/>}添加工作区</Button></DialogFooter>
    </form></DialogContent></Dialog>;
}

type UpdateAction = "check" | "download" | "install";
const updateActionLabel: Record<UpdateAction,string> = { check:"检查更新", download:"下载更新", install:"重启并安装" };

function SettingsDialog({open,onOpenChange,tab,setTab}:{open:boolean;onOpenChange:(value:boolean)=>void;tab:string;setTab:(tab:string)=>void}) {
  const app=useApp();const [pending,setPending]=useState(false);
  const [error,setError]=useState("");const fail=(error:unknown)=>setError(error instanceof Error?error.message:String(error));
  useEffect(()=>setError(""),[open,tab]);
  const [maxRetries,setMaxRetries]=useState(String(app.state?.preferences.maxRetries??3));
  useEffect(()=>setMaxRetries(String(app.state?.preferences.maxRetries??3)),[open,app.state?.preferences.maxRetries]);
  const [notifications,setNotifications]=useState(()=>localStorage.getItem("pi-desk.notifications")==="true");const [release,setRelease]=useState<{tag:string;url:string}>();const [updateStatus,setUpdateStatus]=useState("");
  const [updateAction,setUpdateAction]=useState<UpdateAction>("check");
  const [updating,setUpdating]=useState(false);
  const [diskImage,setDiskImage]=useState(false);
  const desktopUpdate=(window as Window & {piDeskUpdate?:(action:UpdateAction)=>Promise<{version?:string;downloaded?:boolean;diskImage?:boolean;error?:string}>}).piDeskUpdate;
  async function runUpdate() {
    setUpdating(true);
    setUpdateStatus({check:"正在检查更新…",download:"正在下载更新…",install:"正在重启…"}[updateAction]);
    try {
      if (desktopUpdate) {
        const result=await desktopUpdate(updateAction);
        if (result.error) throw new Error(result.error);
        if (updateAction==="install") return;
        setDiskImage(!!result.diskImage);
        const tag=result.version ? `v${result.version}` : "";
        setRelease(tag ? {tag,url:`https://github.com/saucer-man/pi-desk/releases/tag/${tag}`} : undefined);
        setUpdateAction(result.downloaded ? "install" : tag ? "download" : "check");
        setUpdateStatus(result.downloaded ? (result.diskImage ? `${tag} 已下载。打开安装包后，Pi Desk 将退出。将新版本拖入「应用程序」完成更新。` : `${tag} 已下载。重启会暂停正在运行的任务。`) : tag ? `发现新版本 ${tag}` : "当前版本已是最新。");
      } else {
        const {latest}=await api<{latest:{tag:string;url:string}}>("/version?check=1");
        setRelease(latest);
        setUpdateStatus(latest.tag ? `最新发布：${latest.tag}` : "当前没有公开发布版本");
      }
    } catch (error) {
      setUpdateStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setUpdating(false);
    }
  }
  const enableNotifications=async()=>{setError("");if(notifications){setNotifications(false);localStorage.setItem("pi-desk.notifications","false");return;}try{if(!("Notification" in window))throw Error("当前浏览器不支持通知");const permission=await Notification.requestPermission();if(permission!=="granted")throw Error("未获得通知权限，请在浏览器站点设置中允许通知");setNotifications(true);localStorage.setItem("pi-desk.notifications","true");}catch(error){fail(error);}};
  const [fontSize,setFontSize]=useState(()=>Math.max(12,Math.min(18,Number(localStorage.getItem("pi-desk.font-size"))||14)));const [textFont,setTextFont]=useState(()=>localStorage.getItem("pi-desk.text-font")||"");const [enter,setEnter]=useState(()=>localStorage.getItem("pi-desk.enter")||"enter");
  useEffect(()=>{if(open && tab==="models")void app.loadModels().catch(fail);},[open,tab]);
  const titles:Record<string,string>={appearance:"外观",agent:"Agent 设置",modes:"模式管理",roles:"角色",models:"模型管理",prompts:"提示词管理",skills:"技能管理",mcp:"MCP 管理",plugins:"插件管理",about:"关于软件"};
  const size=(value:number)=>{const n=Math.max(12,Math.min(18,value));setFontSize(n);document.body.style.setProperty("--ui-font-scale",String(n/14));localStorage.setItem("pi-desk.font-size",String(n));document.body.style.setProperty("--dsh-content-font-size",n+"px");document.body.style.setProperty("--dsh-content-font-delta",n-14+"px");};
  const font=(value:string)=>{localStorage.setItem("pi-desk.text-font",value);document.body.style.setProperty("--dsh-font-family-text",value||"var(--dsh-font-family-text-default)");};
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className={classes("settings-dialog")}><DialogTitle className={classes("settings-title")}>设置</DialogTitle><DialogDescription className={classes("sr-only")}>Pi Desk 的外观、agent、模式、角色、模型、prompt、skills、MCP、插件与软件信息。</DialogDescription><nav className={classes("settings-nav")} aria-label="设置">{[["appearance",Sliders],["agent",Sparkles],["modes",Sliders],["roles",MessageSquare],["models",Database],["prompts",FileCode2],["skills",Sparkles],["mcp",Workflow],["plugins",Plugin],["about",Activity]].map(([id,Icon])=>{const I=Icon as IconComponent;return <button key={String(id)} aria-current={tab===id?"page":undefined} className={tab===id?css.active:""} onClick={()=>setTab(String(id))}><I size={16}/>{titles[String(id)]}</button>;})}</nav><header className={classes("settings-header")}><h3>{titles[tab]}</h3></header><div className={css["settings-content"]}>
    {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
    {tab==="agent"&&app.activeId&&<Button size="sm" variant="outline" onClick={()=>void api(`/sessions/${app.activeId}/reload`,{}).then(()=>app.refresh()).catch(fail)}>重新加载会话资源</Button>}
    {tab==="appearance"&&<>
      <section className={css["agent-settings-section"]}><h3>界面设置</h3>
        <div className={css["setting-row"]}><div><strong>主题</strong><p>选择浅色、深色或跟随系统的工作界面</p></div><Select aria-label="主题" value={app.state?.preferences.theme||"light"} onValueChange={value=>void api("/preferences",{theme:value}).catch(fail)}><option value="light">浅色</option><option value="dark">深色</option><option value="system">跟随系统</option></Select></div>
        <div className={css["setting-row"]}><div><strong>语言</strong><p>选择 Pi Desk 的界面语言</p></div><Select aria-label="语言" value="zh-CN" disabled title="当前 Web 版仅提供简体中文"><option value="zh-CN">简体中文</option></Select></div>
        <div className={css["setting-row"]}><div><strong>字体</strong><p>用于界面和对话正文，代码使用独立字体</p></div><Select aria-label="字体" value={textFont} onValueChange={value=>{setTextFont(value);font(value);}}>{FONT_OPTIONS.map(([value,label])=><option value={value} key={value}>{label}</option>)}{textFont&&!FONT_OPTIONS.some(([value])=>value===textFont)&&<option value={textFont}>自定义字体</option>}</Select></div>
        <div className={css["setting-row"]}><div><strong>字号</strong><p>调整界面文字的整体大小</p></div><Select aria-label="字号" value={fontSize} onValueChange={value=>size(Number(value))}>{[12,13,14,15,16,17,18].map(n=><option value={n} key={n}>{n} px</option>)}</Select></div>
      </section>
      <section className={css["agent-settings-section"]}><h3>代码设置</h3><p className={css.muted}>设置文件与差异视图使用的主题、字号和显示方式。</p>
        <div className={css["setting-row"]}><div><strong>浅色代码主题</strong><p>浅色界面下代码内容使用的高亮主题。</p></div><Select aria-label="浅色代码主题" value={app.code.lightTheme} onValueChange={value=>app.setCode({lightTheme:value})}>{CODE_THEMES.map(([value,label])=><option value={value} key={value}>{label}</option>)}</Select></div>
        <div className={css["setting-row"]}><div><strong>深色代码主题</strong><p>深色界面下代码内容使用的高亮主题。</p></div><Select aria-label="深色代码主题" value={app.code.darkTheme} onValueChange={value=>app.setCode({darkTheme:value})}>{CODE_THEMES.map(([value,label])=><option value={value} key={value}>{label}</option>)}</Select></div>
        <div className={css["setting-row"]}><div><strong>显示行号</strong><p>在文件内容和差异视图中显示行号。</p></div><input className={css["appearance-switch"]} role="switch" type="checkbox" aria-label="显示行号" checked={app.code.lineNumbers} onChange={e=>app.setCode({lineNumbers:e.target.checked})}/></div>
        <div className={css["setting-row"]}><div><strong>长行自动换行</strong><p>代码内容过长时自动换行。</p></div><input className={css["appearance-switch"]} role="switch" type="checkbox" aria-label="长行自动换行" checked={app.code.wrap} onChange={e=>app.setCode({wrap:e.target.checked})}/></div>
        <div className={css["setting-row"]}><div><strong>代码字号</strong><p>调整文件预览和差异视图的默认字号。</p></div><Select aria-label="代码字号" value={app.code.fontSize} onValueChange={value=>app.setCode({fontSize:Number(value)})}>{[10,11,12,13,14,15,16,17,18].map(n=><option value={n} key={n}>{n} px</option>)}</Select></div>
      </section>
    </>}
    {tab==="modes"&&<ModeSettings/>}
    {tab==="roles"&&<RoleSettings/>}
    {tab==="models"&&<ModelSettings/>}
    {tab==="skills"&&<SkillList key={app.workspaceId}/>}
    {tab==="mcp"&&<McpManager key={app.workspaceId}/>}
    {tab==="prompts"&&<ResourceManager/>}
    {tab==="plugins"&&<PluginManager/>}
    {tab==="agent"&&<><section className={css["agent-settings-section"]}><h3>模型请求</h3><div className={css["setting-row"]}><div><label htmlFor="max-retries"><strong>最大重试次数</strong></label><p>网络失败、限流或服务暂时不可用时自动重试，耗尽后停止。默认 3 次，设为 0 不重试。</p></div><Input id="max-retries" style={{width:88,flexShrink:0}} type="number" min={0} max={100} step={1} required value={maxRetries} disabled={pending} onChange={e=>setMaxRetries(e.target.value)} onBlur={e=>{if(!e.currentTarget.reportValidity()){setMaxRetries(String(app.state?.preferences.maxRetries??3));return;}const value=e.currentTarget.valueAsNumber;if(value===app.state?.preferences.maxRetries)return;setPending(true);setError("");void api("/preferences",{maxRetries:value}).catch(error=>{setMaxRetries(String(app.state?.preferences.maxRetries??3));fail(error);}).finally(()=>setPending(false));}}/></div></section><section className={css["agent-settings-section"]}><h3>任务通知</h3><div className={css["setting-row"]}><div><strong>浏览器通知</strong><p>页面保持打开时，其他会话完成后发送通知；关闭浏览器后可通过未读标记查看结果。</p></div><Button variant="outline" onClick={()=>void enableNotifications()}>{notifications?"关闭通知":"启用通知"}</Button></div></section><section className={css["agent-settings-section"]}><h3>输入与会话设置</h3><div className={classes("setting-row")}><div><strong>发送消息</strong><p>换行不会发送；中文输入法组合期间不触发发送</p></div><Select aria-label="发送消息按键" value={enter} onValueChange={value=>{setEnter(value);localStorage.setItem("pi-desk.enter",value);}}><option value="enter">Enter 发送</option><option value="ctrl-enter">Ctrl / ⌘ + Enter 发送</option></Select></div></section></>}
    {tab==="about"&&<><div className={css["about-brand"]}><span>π</span><div><h3>Pi Desk</h3><p>{desktopUpdate ? "桌面版" : "Node.js + Web · Pi SDK 本地工作台"}</p></div></div><dl className={css["about-versions"]}><div><dt>软件版本</dt><dd aria-label="软件版本">v{version}</dd></div><div><dt>Pi SDK 版本</dt><dd aria-label="Pi SDK 版本">v{piVersion}</dd></div></dl><div className={css["settings-actions"]}><a className={css["download-link"]} href="/api/diagnostics" download>下载诊断信息</a><Button variant="outline" disabled={updating} onClick={()=>void runUpdate()}>{diskImage && updateAction==="install" ? "打开安装包" : updateActionLabel[updateAction]}</Button></div><p role="status" hidden={!updateStatus}>{updateStatus}</p>{release&&<a href={release.url} target="_blank" rel="noreferrer">查看发布与升级说明</a>}<p className={classes("settings-about")}>诊断导出不包含认证、对话正文、工具输出和工作区路径。</p></>}
    </div></DialogContent></Dialog>;
}
function ProxySettings({provider}:{provider?:string}={}) {
  const app=useApp(),config=app.state?.preferences.proxy;
  const [global,setGlobal]=useState(config?.global||"");
  const [mode,setMode]=useState("inherit"),[address,setAddress]=useState("");
  const [pending,setPending]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  useEffect(()=>{setGlobal(config?.global||"");},[config?.global]);
  const override=provider!==undefined?config?.providers?.[provider.trim()]:undefined,id=useId();
  useEffect(()=>{setMode(override===null?"direct":override?"custom":"inherit");setAddress(override||"");},[provider,override]);
  useEffect(()=>{setError("");setNotice("");},[provider]);
  const save=async(data:Record<string,unknown>)=>{setPending(true);setError("");setNotice("");try{const proxy=await api<NonNullable<typeof config>>("/proxy",data);useApp.setState(({state})=>state?{state:{...state,preferences:{...state.preferences,proxy}}}:{});setNotice("代理已保存，将用于后续模型请求。");}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(provider!==undefined)return <section className={classes("settings-section proxy-settings")} aria-label="供应商代理设置"><p className={css["model-help"]}>{provider||"先填写或选择供应商"} · 供应商代理优先，未设置时继承全局代理。</p><label className={css["field-label"]} htmlFor={id+"-mode"}>供应商连接方式</label><Select id={id+"-mode"} aria-label="供应商连接方式" value={mode} disabled={pending||!provider.trim()} onValueChange={setMode}><option value="inherit">继承全局代理</option><option value="custom">单独设置代理</option><option value="direct">直连（不使用代理）</option></Select>{mode==="custom"&&<><label className={css["field-label"]} htmlFor={id+"-address"}>供应商代理地址</label><Input id={id+"-address"} aria-label="供应商代理地址" type="url" maxLength={2048} value={address} disabled={pending} onChange={event=>setAddress(event.target.value)} placeholder="http://127.0.0.1:7890"/></>}<p className={css["model-help"]}>保存后用于该供应商的认证、拉取、测试和模型请求，无需重启。</p><Button variant="outline" size="sm" disabled={pending||!provider.trim()||mode==="custom"&&!address.trim()} onClick={()=>void save({provider,proxy:mode==="direct"?null:mode==="custom"?address:""})}>{pending&&<LoaderCircle size={14} className={css.spin}/>}保存供应商代理</Button>{error&&<p role="alert" className={css["inline-error"]}>{error}</p>}{notice&&<p role="status" className={css["model-help"]}>{notice}</p>}</section>;
  return <section className={classes("settings-section proxy-settings")} aria-label="代理设置"><h3>代理设置</h3><p className={css["model-help"]}>用于模型请求（含压缩和子任务），支持 HTTP / HTTPS 代理。优先级：供应商设置、全局设置；保存后无需重启。</p>
    <form onSubmit={e=>{e.preventDefault();void save({proxy:global});}}><label className={css["field-label"]} htmlFor="global-proxy">全局代理</label><Input id="global-proxy" type="url" maxLength={2048} value={global} disabled={pending} onChange={e=>setGlobal(e.target.value)} placeholder="http://127.0.0.1:7890"/><p className={css["model-help"]}>留空时直连。代理地址支持填写认证信息。</p><Button size="sm" variant="outline" type="submit" disabled={pending}>保存全局代理</Button></form>
    {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}{notice&&<p role="status" className={css["model-help"]}>{notice}</p>}
  </section>;
}

function ModelTestDialog({target,onClose}:{target?:{provider:string;model:string;draft?:{provider:ManagedProvider;model:ManagedModel}};onClose:()=>void}) {
  const [prompt,setPrompt]=useState("请只回复 OK。"),[logs,setLogs]=useState<ModelProbeLog[]>([]),[reply,setReply]=useState(""),[pending,setPending]=useState(false);
  const controller=useRef<AbortController>(),logRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{setPrompt("请只回复 OK。");setLogs([]);setReply("");setPending(false);return()=>{controller.current?.abort();controller.current=undefined;};},[target]);
  useEffect(()=>{const element=logRef.current;if(element)element.scrollTop=element.scrollHeight;},[logs.length]);
  const receive=(event:ModelProbeLog)=>{setLogs(items=>[...items,event]);if(event.kind==="output")setReply(value=>value+String(event.data));};
  const send=async()=>{
    if(!target||pending||!prompt.trim())return;const abort=new AbortController();controller.current=abort;setPending(true);setReply("");
    const accept=(event:ModelProbeLog)=>{if(controller.current===abort)receive(event);};
    try{const response=await fetch("/api/models/test?stream=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...target,prompt}),signal:abort.signal});
      if(!response.ok)throw new Error((await response.json()).error||`HTTP ${response.status}`);
      const reader=response.body!.getReader(),decoder=new TextDecoder();let buffer="";
      for(;;){const {done,value}=await reader.read();buffer+=decoder.decode(value,{stream:!done});const lines=buffer.split("\n");buffer=lines.pop()||"";for(const line of lines)if(line.trim())accept(JSON.parse(line));if(done){if(buffer.trim())accept(JSON.parse(buffer));break;}}
    }catch(error){accept({at:new Date().toISOString(),kind:"error",data:{message:abort.signal.aborted?"测试已取消":(error as Error).message}});}finally{if(controller.current===abort){controller.current=undefined;setPending(false);}}
  };
  const labels:Record<ModelProbeLog["kind"],string>={info:"开始测试",request:"发送请求",response:"收到响应",output:"模型输出",result:"测试完成",error:"测试失败"};
  return <Dialog open={Boolean(target)} onOpenChange={open=>{if(!open){controller.current?.abort();onClose();}}}><DialogContent className={css["model-test-dialog"]}><DialogHeader><DialogTitle>测试模型连接</DialogTitle><DialogDescription>{target?.provider} / {target?.model} · 显示原始请求、响应、错误链和生效代理，含认证凭据。</DialogDescription></DialogHeader>
    <label className={css["model-test-prompt"]}>测试提示词<Textarea aria-label="测试提示词" maxLength={10000} value={prompt} disabled={pending} onChange={event=>setPrompt(event.target.value)}/></label>
    <div className={css["model-probe-logs"]} ref={logRef} role="log" aria-label="请求与响应日志" aria-live="polite" tabIndex={0}>{logs.length?logs.map((event,index)=><div className={css["model-probe-event"]} key={index}><div><time>{new Date(event.at).toLocaleTimeString()}</time><strong className={event.kind==="error"?css["inline-error"]:undefined}>{labels[event.kind]}</strong></div><pre>{typeof event.data==="string"?event.data:JSON.stringify(event.data,null,2)}</pre></div>):<p className={css.muted}>填写提示词并发送，查看连接过程和响应。</p>}</div>
    {reply&&<div className={css["model-probe-reply"]}><strong>模型回复</strong><pre>{reply}</pre></div>}
    <DialogFooter className={css["model-dialog-actions"]}>{pending?<Button variant="outline" onClick={()=>controller.current?.abort()}>停止测试</Button>:<Button variant="outline" onClick={onClose}>关闭</Button>}<Button disabled={pending||!prompt.trim()} onClick={()=>void send()}>{pending?<LoaderCircle size={14} className={css.spin}/>:<Zap size={14}/>} {pending?"测试中…":logs.length?"重新发送":"发送测试"}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function ModelSettings() {
  const app=useApp();const [config,setConfig]=useState<ModelConfig>(),[query,setQuery]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [access,setAccess]=useState<"api"|"api_key"|"oauth">("api"),[oauthProvider,setOauthProvider]=useState("");
  const [keyAuth,setKeyAuth]=useState<{provider:string;key:string;saved?:string}>({provider:"",key:""});
  const [editor,setEditor]=useState<{providerOnly:boolean;newProvider:boolean;originalProvider:string;originalModel:string;provider:ManagedProvider;model:ManagedModel;key:string;providerJSON:string;modelJSON:string;reserve:string;recent:string;discovered:ManagedModel[];picks:string[]}>();
  const [selecting,setSelecting]=useState<{provider:string;picks:string[]}>(),[removing,setRemoving]=useState<{provider:string;model?:string}>(),[test,setTest]=useState<Parameters<typeof ModelTestDialog>[0]["target"]>(),[settingsProvider,setSettingsProvider]=useState<Catalog["providers"][number]>();
  const errorRef=useRef<HTMLParagraphElement>(null);const endpoint="/model-config";
  const load=async()=>{setConfig(await api<ModelConfig>(endpoint));};
  useEffect(()=>{void load().catch(e=>setError(e.message));},[]);
  useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
  const run=async(operation:()=>Promise<void>)=>{setPending(true);setError("");setNotice("");try{await operation();if(!useApp.getState().connected)await app.loadModels();}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  const begin=(provider?:ManagedProvider,model?:ManagedModel,providerOnly=false)=>{
    const p=provider||{id:"",baseUrl:"",api:"openai-completions",models:[]},m=model||{id:"",contextWindow:128000,maxTokens:16384,reasoning:false,input:["text"]};
    const {id:_id,baseUrl:_url,api:_api,apiKey:_key,hasApiKey:_has,models:_models,...pExtra}=p;
    const {id:_mid,name:_name,contextWindow:_context,maxTokens:_max,reasoning:_reason,input:_input,compaction,...mExtra}=m;
    setAccess("api");setOauthProvider("");setKeyAuth({provider:"",key:""});setError("");setNotice("");
    setEditor({providerOnly,newProvider:!provider,originalProvider:provider?.id||"",originalModel:model?.id||"",provider:{...p},model:{...m},key:p.apiKey||"",providerJSON:JSON.stringify(pExtra,null,2),modelJSON:JSON.stringify(mExtra,null,2),reserve:String(compaction?.reserveTokens??""),recent:String(compaction?.keepRecentTokens??""),discovered:p.models.map(m=>({...m})),picks:app.catalog?.selection?.[p.id]||p.models.map(m=>m.id)});
  };
  const updateProvider=(key:string,value:unknown)=>setEditor(e=>e&&({...e,provider:{...e.provider,[key]:value}}));
  const updateModel=(key:string,value:unknown)=>setEditor(e=>e&&({...e,model:{...e.model,[key]:value}}));
  const draft=()=>{
    if(!editor)throw Error("请先打开模型配置");
    const object=(text:string,label:string)=>{const value=JSON.parse(text||"{}");if(!value||typeof value!=="object"||Array.isArray(value))throw Error(`${label}必须是 JSON 对象`);return value;};
    const p=editor.provider,m=editor.model;
    const provider={...object(editor.providerJSON,"提供商高级配置"),id:p.id.trim(),...(p.baseUrl?.trim()?{baseUrl:p.baseUrl.trim()}:{}),...(p.api?{api:p.api}:{}),...(editor.key.trim()?{apiKey:editor.key.trim()}:{}),models:[]} as ManagedProvider;
    const model={...object(editor.modelJSON,"模型高级配置"),id:m.id.trim()||"connection-test",...(m.name?{name:m.name}:{}),contextWindow:Number(m.contextWindow??128000),maxTokens:Number(m.maxTokens??16384),reasoning:Boolean(m.reasoning),input:m.input||["text"]} as ManagedModel;
    return {provider,model,originalProvider:editor.originalProvider};
  };
  const mutate=async(data:Record<string,unknown>)=>{const result=await api<ModelConfig&{catalog:Catalog}>(endpoint,data);setConfig(result);setEditor(undefined);setRemoving(undefined);setNotice(data.operation==="delete_model"||data.operation==="delete_provider"?"配置已删除，已有会话记录保留":"模型配置已保存");};
  const saveKey=()=>api<Catalog>("/models",{operation:"api_key",provider:keyAuth.provider,key:keyAuth.key.trim()});
  const save=()=>void run(async()=>{
    if(!editor)return;
    if(access==="api_key") {
      const {provider}=keyAuth;
      const catalog=await saveKey();
      setKeyAuth({provider:"",key:""});setEditor(undefined);
      setSelecting({provider,picks:catalog.selection?.[provider]??catalog.models.filter(model=>model.provider===provider).map(model=>model.id)});
      setNotice("API Key 已保存");
      return;
    }
    if(access==="oauth") {if(!oauthProvider)throw Error("请选择 OAuth 供应商");await api("/models/selection",{provider:oauthProvider,models:editor.picks});setEditor(undefined);return;}
    const {provider,model}=draft();
    if(editor.providerOnly){await mutate({operation:"save_provider",originalProvider:editor.originalProvider,provider});return;}
    if(editor.originalModel){if(!editor.model.id.trim())throw Error("请填写模型 ID");await mutate({operation:"save",originalProvider:editor.originalProvider,originalModel:editor.originalModel,provider,model,compaction:{...(editor.reserve!==""?{reserveTokens:Number(editor.reserve)}:{}),...(editor.recent!==""?{keepRecentTokens:Number(editor.recent)}:{})}});return;}
    const models=new Map(editor.discovered.filter(m=>editor.picks.includes(m.id)).map(m=>[m.id,m]));if(editor.model.id.trim())models.set(model.id,model);
    await mutate({operation:"import",createProvider:editor.newProvider,provider,models:[...models.values()]});
  });
  const discover=()=>void run(async()=>{const models=await api<ManagedModel[]>("/models/discover",draft());setEditor(e=>e&&({...e,discovered:[...new Map([...e.discovered,...models].map(m=>[m.id,m])).values()]}));setNotice(`已拉取 ${models.length} 个模型，请勾选后保存。`);});
  const preview=()=>{try{const value=draft();if(!editor?.model.id.trim())throw Error("请先填写要测试的模型 ID，或点击拉取结果中的测试");setTest({provider:value.provider.id,model:value.model.id,draft:value});}catch(e){setError((e as Error).message);}};
  const candidates=(id:string):ManagedModel[]=>{
    const models=new Map<string,ManagedModel>((app.catalog?.allModels||[]).filter(m=>m.provider===id).map(m=>[m.id,m]));
    for(const m of config?.providers.find(p=>p.id===id)?.models||[])models.set(m.id,{...models.get(m.id),...m});
    return [...models.values()];
  };
  const isDefault=(provider:string,model:string)=>app.catalog?.globalDefault===`${provider}/${model}`;
  const toggle=(picks:string[],id:string,checked:boolean,provider:string)=>{if(!checked&&isDefault(provider,id)){setError("请先更换默认模型，再移除");return picks;}return checked?[...new Set([...picks,id])]:picks.filter(value=>value!==id);};
  const selectedIds=(id:string)=>app.catalog?.selection?.[id]||candidates(id).map(m=>m.id);
  const providers=(app.catalog?.providers||[]).filter(p=>p.configured||config?.providers.some(c=>c.id===p.id)||app.catalog?.selection?.[p.id]!==undefined);
  const search=query.trim().toLowerCase();
  const visibleProviders=providers.flatMap(provider=>{
    const enabled=new Set(selectedIds(provider.id)),models=candidates(provider.id).filter(m=>enabled.has(m.id));
    const filtered=search?models.filter(m=>[provider.id,provider.name,m.name,m.id].join(" ").toLowerCase().includes(search)):models;
    return search&&!filtered.length?[]:[{provider,models,filtered}];
  });
  const oauthModels=(app.catalog?.allModels||[]).filter(m=>m.provider===oauthProvider);
  const setDefault=(provider:string,model:string)=>void run(async()=>{await api(endpoint,{operation:"default",provider,model});});
  const refresh=()=>void run(async()=>{await app.loadModels(true);await load();});
  const oauth=()=>void run(async()=>{await api("/models",{operation:"oauth",provider:oauthProvider,selectModels:true});setNotice("请在浏览器中完成登录，完成后可拉取并勾选模型。");});
  const choices=(models:ManagedModel[],picks:string[],provider:string,onChange:(ids:string[])=>void,asDraft=false)=><div className={css["model-import-list"]}>{models.map(model=><div key={model.id} className={css["model-import-row"]}><label><input type="checkbox" checked={picks.includes(model.id)} disabled={pending} onChange={event=>onChange(toggle(picks,model.id,event.target.checked,provider))}/><span><strong>{model.name||model.id}</strong><small>{model.id}</small></span></label><Button variant="ghost" size="sm" disabled={pending} aria-label={`测试 ${provider}/${model.id}`} onClick={()=>{if(asDraft){try{const value=draft();setTest({provider:value.provider.id,model:model.id,draft:{...value,model:{...model,contextWindow:model.contextWindow||128000,maxTokens:model.maxTokens||16384}}});}catch(e){setError((e as Error).message);}}else setTest({provider,model:model.id});}}>测试</Button></div>)}</div>;
  const openProvider=(provider:Catalog["providers"][number])=>{
    setSettingsProvider(provider);setKeyAuth({provider:provider.id,key:""});setError("");setNotice("");
  };
  const fallbackKey=editor?.providerOnly&&app.catalog?.providers.some(p=>p.id===editor.originalProvider&&p.builtinKeyStored);
  const canEditKey=settingsProvider?.builtinApiKey&&settingsProvider.authType!=="oauth";
  const keyProvider=canEditKey?settingsProvider.id:editor&&access==="api_key"?keyAuth.provider:"";
  useEffect(()=>{
    if(!keyProvider)return;
    const controller=new AbortController();
    setKeyAuth({provider:keyProvider,key:""});
    void api<{key:string}>(`/models/api-key?provider=${encodeURIComponent(keyProvider)}`,undefined,"GET",controller.signal)
      .then(({key})=>{if(!controller.signal.aborted)setKeyAuth({provider:keyProvider,key,saved:key});})
      .catch(e=>{if(!controller.signal.aborted){setError(e.message);setKeyAuth({provider:keyProvider,key:"",saved:""});}});
    return ()=>controller.abort();
  },[keyProvider]);
  const keyField=<label className={css["model-test-prompt"]}>API Key<Input type="text" required maxLength={20000} autoComplete="off" spellCheck={false} disabled={!keyProvider||keyAuth.saved===undefined} placeholder={keyProvider&&keyAuth.saved===undefined?"正在读取 API Key…":undefined} value={keyAuth.key} onChange={event=>{setKeyAuth({...keyAuth,key:event.target.value});setError("");setNotice("");}}/></label>;
  const feedback=<>{error&&<p ref={errorRef} tabIndex={-1} className={css["inline-error"]} role="alert">{error}</p>}{notice&&<p className={css["model-help"]} role="status">{notice}</p>}</>;
  return <section className={css["model-settings"]} aria-label="模型管理">
    <div className={css["section-heading"]}><div><h3>当前模型</h3><p className={css["model-help"]}>已启用且已认证的模型可用于会话和定时任务。全局默认模型用于新任务，工作区可指定自己的默认模型。</p></div><Button variant="outline" disabled={pending} onClick={refresh}>{pending?<LoaderCircle size={14} className={css.spin}/>:<RotateCcw size={14}/>}刷新</Button></div>
    <Input aria-label="搜索模型" placeholder="搜索供应商、模型名称或 ID" value={query} onChange={event=>setQuery(event.target.value)}/>
    {!editor&&!selecting&&!removing&&!settingsProvider&&feedback}{app.catalog?.warning&&<p className={css["inline-error"]}>{app.catalog.warning}</p>}
    <div className={css["model-provider-list"]}>{visibleProviders.map(({provider,models,filtered})=>{
      const configured=config?.providers.find(p=>p.id===provider.id);
      return <section key={provider.id} className={css["model-provider"]} aria-label={`${provider.name} 模型`}><header><div><strong>{provider.name}</strong><small>{provider.id} · {models.length} 个模型</small></div><Badge>{provider.authType==="oauth"?"OAuth":provider.configured?"API":"未认证"}</Badge><Menu label={`管理供应商 ${provider.id}`} className={css["model-provider-menu"]} panelClassName={css["model-menu"]} trigger={<MoreHorizontal size={16}/>} buttonProps={{disabled:pending}}><MenuItem onClick={()=>configured&&!provider.builtinKeyStored?begin(configured,undefined,true):openProvider(provider)}>供应商设置</MenuItem>{configured&&provider.builtinKeyStored&&<MenuItem onClick={()=>begin(configured,undefined,true)}>编辑 API 连接</MenuItem>}<MenuItem onClick={()=>{setError("");setSelecting({provider:provider.id,picks:selectedIds(provider.id)});}}>选择启用模型</MenuItem>{configured&&<MenuItem onClick={()=>begin(configured)}>添加 / 导入模型</MenuItem>}{provider.oauth&&<MenuItem onClick={()=>{begin();setAccess("oauth");setOauthProvider(provider.id);setEditor(e=>e&&({...e,picks:selectedIds(provider.id)}));}}>OAuth 登录 / 重新登录</MenuItem>}{provider.configured&&(provider.authType==="oauth"||provider.builtinKeyStored||!configured?.hasApiKey)&&<><MenuSeparator/><MenuItem onClick={()=>void run(async()=>{await api("/models",{operation:"logout",provider:provider.id});})}>退出认证</MenuItem></>}{configured&&<><MenuSeparator/><MenuItem style={{color:"var(--dsw-alias-state-error-primary)"}} onClick={()=>setRemoving({provider:provider.id})}>删除供应商</MenuItem></>}</Menu></header>
        <div className={css["provider-models"]}>{filtered.map(model=><div className={css["provider-model-row"]} key={model.id}><div><strong>{model.name||model.id}</strong><small>{model.id}{model.contextWindow?` · 上下文 ${format(model.contextWindow)}`:""}</small></div><div className={css["provider-model-actions"]}>{isDefault(provider.id,model.id)?<Badge>默认模型</Badge>:<Button variant="outline" disabled={pending||!app.catalog?.models.some(m=>m.provider===provider.id&&m.id===model.id)} onClick={()=>setDefault(provider.id,model.id)}>设为默认</Button>}<Button variant="outline" aria-label={`测试 ${provider.id}/${model.id}`} onClick={()=>setTest({provider:provider.id,model:model.id})}>测试</Button>{configured?.models.some(m=>m.id===model.id)&&<Button variant="outline" disabled={pending} aria-label={`编辑 ${provider.id}/${model.id}`} onClick={()=>begin(configured,configured.models.find(m=>m.id===model.id))}>编辑</Button>}</div></div>)}{!models.length&&<p className={css["model-help"]}>尚未导入模型，请在供应商菜单中选择。</p>}</div>
      </section>;
    })}</div>
    {!visibleProviders.length&&<p className={css.muted} role="status">{app.modelsLoading?"正在加载模型…":app.modelsError||error?"加载失败，请点击刷新。":query.trim()?"没有匹配的模型或供应商。":"还没有接入供应商，点击底部“接入供应商”开始。"}</p>}
    <details className={css["model-proxy-settings"]}><summary>代理设置</summary><ProxySettings/></details>
    <Button className={css["model-add"]} variant="outline" disabled={pending} onClick={()=>begin()}><Plus size={16}/>接入供应商</Button>
    <Dialog open={Boolean(editor)} onOpenChange={open=>{if(!open&&!pending)setEditor(undefined);}}><DialogContent className={css["model-access-dialog"]}><DialogHeader><DialogTitle>{editor?.providerOnly?"供应商设置":editor?.originalModel?"编辑模型":access==="api_key"?"内置供应商认证":"添加 / 导入模型"}</DialogTitle><DialogDescription>{editor?.providerOnly?"管理该供应商共用的 API 连接信息与代理。":editor?.originalModel?"修改当前模型参数；连接信息由供应商统一管理。":access==="api_key"?"保存 API Key 后，选择要在会话中启用的模型。":"手动填写模型，或拉取列表后勾选导入。"}</DialogDescription></DialogHeader>{editor&&<form aria-label="模型配置编辑" onSubmit={event=>{event.preventDefault();save();}}>
      {editor.newProvider&&<div className={css["model-methods"]} role="group" aria-label="模型接入方式">
        <button type="button" aria-pressed={access==="api"} disabled={pending} onClick={()=>setAccess("api")}><Database size={17}/><span>API 供应商<small>自定义地址与 API Key</small></span></button>
        <button type="button" aria-pressed={access==="api_key"} disabled={pending} onClick={()=>setAccess("api_key")}><ShieldCheck size={17} aria-hidden="true"/><span>内置 API Key<small>使用 Pi 内置模型</small></span></button>
        <button type="button" aria-pressed={access==="oauth"} disabled={pending} onClick={()=>setAccess("oauth")}><ShieldCheck size={17}/><span>OAuth<small>浏览器授权登录</small></span></button>
      </div>}
      <fieldset disabled={pending} className={css["model-access-fields"]}>
      {access==="api"?<>
        {!editor.originalModel&&!editor.newProvider&&!editor.providerOnly&&<label className={css["model-test-prompt"]}>提供商<Select aria-label="模型提供商" value={editor.provider.id} onValueChange={value=>begin(config?.providers.find(p=>p.id===value))}><option value="">新建提供商</option>{config?.providers.map(p=><option value={p.id} key={p.id}>{p.id}</option>)}</Select></label>}
        {(editor.newProvider||editor.providerOnly)?<div className={css["model-form-grid"]}>
        <label>提供商 ID<Input aria-label="提供商 ID" required maxLength={256} value={editor.provider.id} onChange={e=>updateProvider("id",e.target.value)} placeholder="my-provider"/></label>
        <label>API 协议<Select aria-label="API 协议" value={editor.provider.api||""} onValueChange={value=>updateProvider("api",value)}><option value="">继承 Pi 内置协议</option>{Array.from(new Set(["openai-completions","openai-responses","anthropic-messages","google-generative-ai",editor.provider.api].filter(Boolean) as string[])).map(api=><option value={api} key={api}>{api}</option>)}</Select></label>
        <label className={css["model-field-wide"]}>API 地址<Input aria-label="API 地址" type="url" required={editor.newProvider} value={editor.provider.baseUrl||""} onChange={e=>updateProvider("baseUrl",e.target.value)} placeholder="https://api.example.com/v1"/></label>
        <label className={css["model-field-wide"]}>{fallbackKey?"备用 API Key":"提供商 API Key"}<Input aria-label={fallbackKey?"备用 API Key":"提供商 API Key"} type="text" autoComplete="off" spellCheck={false} value={editor.key} onChange={e=>setEditor({...editor,key:e.target.value})} placeholder="API Key、$环境变量或 !命令"/><small>{fallbackKey?"退出内置认证后使用此密钥。留空保留原值。":"同一供应商下的模型共用地址、协议和密钥。留空保留原密钥。"}</small></label>
        </div>:<p className={css["model-help"]}>{editor.provider.id} · {editor.provider.baseUrl||"Pi 内置 API 地址"}</p>}
        {!editor.providerOnly&&<div className={css["model-form-grid"]}>
        <label>模型 ID<Input aria-label="模型 ID" required={Boolean(editor.originalModel)} maxLength={256} value={editor.model.id} onChange={e=>updateModel("id",e.target.value)} placeholder="model-id"/></label>
        <label>上下文窗口<Input aria-label="上下文窗口" type="number" required min={1} max={10000000} step={1} value={editor.model.contextWindow??128000} onChange={e=>updateModel("contextWindow",e.target.value)}/></label>
        <label>最大输出 Token<Input aria-label="最大输出 Token" type="number" required min={1} max={10000000} step={1} value={editor.model.maxTokens??16384} onChange={e=>updateModel("maxTokens",e.target.value)}/></label>
        <label className={classes("trust-checkbox")}><input type="checkbox" checked={Boolean(editor.model.reasoning)} onChange={e=>updateModel("reasoning",e.target.checked)}/>支持思考</label>
        <label className={classes("trust-checkbox")}><input type="checkbox" checked={editor.model.input?.includes("image")||false} onChange={e=>updateModel("input",e.target.checked?["text","image"]:["text"])}/>支持图片输入</label>
      </div>}
      {editor.providerOnly&&<p className={css["model-help"]}>修改提供商 ID 将重命名整个提供商及其模型配置；Auth 凭据保留在原提供商下。</p>}
      <details className={css["model-advanced"]}><summary>高级配置</summary><p className={css["model-help"]}>保留 Pi 原生配置字段。请求头中的 [已保存] 保留原值，填写新值可替换。</p>
        {(editor.newProvider||editor.providerOnly)&&<label>提供商高级配置（JSON）<Textarea aria-label="提供商高级配置" className={css["resource-editor"]} value={editor.providerJSON} onChange={e=>setEditor({...editor,providerJSON:e.target.value})}/></label>}
        {!editor.providerOnly&&<><label>模型高级配置（JSON）<Textarea aria-label="模型高级配置" className={css["resource-editor"]} value={editor.modelJSON} onChange={e=>setEditor({...editor,modelJSON:e.target.value})}/></label><div className={css["model-form-grid"]}><label>压缩预留 Token<Input aria-label="压缩预留 Token" type="number" min={0} max={10000000} step={1} placeholder="继承全局设置" value={editor.reserve} onChange={e=>setEditor({...editor,reserve:e.target.value})}/></label><label>保留最近 Token<Input aria-label="保留最近 Token" type="number" min={0} max={10000000} step={1} placeholder="继承全局设置" value={editor.recent} onChange={e=>setEditor({...editor,recent:e.target.value})}/></label></div></>}
      </details>

      {!editor.providerOnly&&<div className={css["model-row-actions"]}>{!editor.originalModel&&<Button variant="outline" disabled={!editor.provider.id||!editor.provider.baseUrl} onClick={discover}>{pending&&<LoaderCircle size={14} className={css.spin}/>}拉取模型</Button>}<Button variant="outline" onClick={preview}>测试连通性</Button></div>}
      {!editor.providerOnly&&!editor.originalModel&&editor.discovered.length>0&&<><div className={css["section-heading"]}><h3>选择要导入的模型</h3><Button variant="ghost" onClick={()=>setEditor({...editor,picks:editor.discovered.map(m=>m.id)})}>全选</Button></div>{choices(editor.discovered,editor.picks,editor.provider.id,picks=>setEditor({...editor,picks}),true)}</>}
      </>:access==="api_key"?<>
        <label className={css["model-test-prompt"]}>内置供应商<Select aria-label="内置供应商" value={keyAuth.provider} onValueChange={provider=>setKeyAuth({provider,key:""})}>
          <option value="">选择供应商</option>
          {app.catalog?.providers.filter(provider=>provider.builtinApiKey).map(provider=><option key={provider.id} value={provider.id}>{provider.name} ({provider.id})</option>)}
        </Select></label>
        {keyField}
      </>:<>
        <label className={css["model-test-prompt"]}>OAuth 供应商<Select aria-label="OAuth 供应商" value={oauthProvider} onValueChange={value=>{setOauthProvider(value);setEditor({...editor,picks:app.catalog?.selection?.[value]||app.catalog?.models.filter(m=>m.provider===value).map(m=>m.id)||[]});}}><option value="">选择供应商</option>{app.catalog?.providers.filter(p=>p.oauth).map(p=><option key={p.id} value={p.id}>{p.name}{p.configured?" · 已认证":""}</option>)}</Select></label>
        <div className={css["model-row-actions"]}><Button disabled={!oauthProvider} onClick={oauth}><ShieldCheck size={14}/>登录 / 重新登录</Button><Button variant="outline" disabled={!oauthProvider||!app.catalog?.providers.find(p=>p.id===oauthProvider)?.configured} onClick={refresh}>拉取模型</Button></div>
        {choices(oauthModels,editor.picks,oauthProvider,picks=>setEditor({...editor,picks}))}
      </>}
      {(editor.newProvider||editor.providerOnly)&&<details className={css["model-proxy-settings"]}><summary>供应商代理</summary><ProxySettings provider={access==="oauth"?oauthProvider:access==="api_key"?keyAuth.provider:editor.originalProvider||editor.provider.id}/></details>}
      </fieldset>{feedback}<DialogFooter className={css["model-dialog-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setEditor(undefined)}>取消</Button>{editor.originalModel&&<Button variant="destructive" disabled={pending} onClick={()=>{setRemoving({provider:editor.originalProvider,model:editor.originalModel});setEditor(undefined);}}>删除模型</Button>}<Button type="submit" disabled={pending||(access==="api_key"&&(!keyAuth.provider||!keyAuth.key.trim()))||(access==="oauth"&&(!oauthProvider||!app.catalog?.providers.find(p=>p.id===oauthProvider)?.configured))}>{pending&&<LoaderCircle size={14} className={css.spin}/>} {editor.providerOnly?"保存供应商":editor.originalModel?"保存修改":access==="api_key"?"保存 API Key":"保存并导入"}</Button></DialogFooter>
    </form>}</DialogContent></Dialog>
    <Dialog open={Boolean(selecting)} onOpenChange={open=>{if(!open&&!pending)setSelecting(undefined);}}><DialogContent className={css["model-access-dialog"]}><DialogHeader><DialogTitle>选择启用模型</DialogTitle><DialogDescription>{selecting?.provider} · 默认模型需先更换后才能移除；已有会话保留原选择。</DialogDescription></DialogHeader>{selecting&&<><div className={css["model-row-actions"]}><Button variant="ghost" disabled={pending} onClick={refresh}>刷新可用模型</Button><Button variant="ghost" disabled={pending} onClick={()=>setSelecting({...selecting,picks:candidates(selecting.provider).map(m=>m.id)})}>全选</Button></div>{choices(candidates(selecting.provider),selecting.picks,selecting.provider,picks=>setSelecting({...selecting,picks}))}{feedback}<DialogFooter className={css["model-dialog-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setSelecting(undefined)}>取消</Button><Button disabled={pending} onClick={()=>void run(async()=>{await api("/models/selection",{provider:selecting.provider,models:selecting.picks});setSelecting(undefined);})}>保存选择</Button></DialogFooter></>}</DialogContent></Dialog>
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>删除{removing?.model?"模型":"供应商"}</DialogTitle><DialogDescription>确认删除 {removing?.provider}{removing?.model?` / ${removing.model}`:" 及其全部 API 模型配置"}？已有会话记录保留。</DialogDescription></DialogHeader>{feedback}<DialogFooter className={css["model-dialog-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>取消</Button><Button variant="destructive" disabled={pending} onClick={()=>void run(()=>mutate({operation:removing?.model?"delete_model":"delete_provider",provider:removing?.provider,model:removing?.model}))}>确认删除</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(settingsProvider)} onOpenChange={open=>{if(!open&&!pending){setSettingsProvider(undefined);setKeyAuth({provider:"",key:""});setError("");setNotice("");}}}><DialogContent className={css["model-proxy-dialog"]}><DialogHeader><DialogTitle>供应商设置</DialogTitle><DialogDescription>{settingsProvider?.name} 下的所有模型共用{canEditKey?"此密钥和连接设置":"此连接设置"}。</DialogDescription></DialogHeader>
      {canEditKey&&<form onSubmit={event=>{event.preventDefault();const key=keyAuth.key.trim();if(!pending&&key&&key!==keyAuth.saved)void run(async()=>{await saveKey();setKeyAuth({provider:keyAuth.provider,key,saved:key});setNotice("API Key 已更新，将用于下一次请求。");});}}>
        <fieldset className={css["model-access-fields"]} disabled={pending}>{keyField}<Button type="submit" disabled={!keyAuth.key.trim()||keyAuth.key.trim()===keyAuth.saved}>更新 API Key</Button></fieldset>{feedback}
      </form>}
      {settingsProvider&&(canEditKey?<details className={css["model-proxy-settings"]}><summary>供应商代理</summary><ProxySettings provider={settingsProvider.id}/></details>:<ProxySettings provider={settingsProvider.id}/>)}
    </DialogContent></Dialog>
    <ModelTestDialog target={test} onClose={()=>setTest(undefined)}/>
  </section>;
}

function SkillList() {
  const app=useApp();const workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId);
  const [skills,setSkills]=useState<{name:string;description:string;path:string;enabled:boolean}[]>();const [error,setError]=useState("");const [notice,setNotice]=useState("");const [pending,setPending]=useState(false);const [changing,setChanging]=useState<{name:string;enabled:boolean}>();
  const [removing,setRemoving]=useState<NonNullable<typeof skills>[number]>();const errorRef=useRef<HTMLParagraphElement>(null);
  const [contents,setContents]=useState<Record<string,{text?:string;error?:string;loading?:boolean}>>({});
  const endpoint=`/skills/${workspace?.id}`;
  useEffect(()=>{let alive=true;if(workspace)void api<NonNullable<typeof skills>>(endpoint).then(list=>{if(alive)setSkills(list);}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[endpoint,workspace?.id]);
  useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
  const expand=async(path:string)=>{if(contents[path]?.text!==undefined||contents[path]?.loading)return;setContents(c=>({...c,[path]:{loading:true}}));try{const detail=await api<{text:string}>(endpoint+`?path=${encodeURIComponent(path)}`);setContents(c=>({...c,[path]:{text:detail.text}}));}catch(e){setContents(c=>({...c,[path]:{error:(e as Error).message}}));}};
  const mutate=async(skill:NonNullable<typeof skills>[number],enabled?:boolean)=>{setPending(true);if(enabled!==undefined)setChanging({name:skill.name,enabled});setError("");setNotice("");try{const result=await api<{skills:NonNullable<typeof skills>;disabledSkills:string[]}>(endpoint,{operation:enabled===undefined?"delete":"toggle",path:skill.path,...(enabled===undefined?{}:{enabled})});setSkills(result.skills);const state=useApp.getState().state;if(state)useApp.setState({state:{...state,preferences:{...state.preferences,disabledSkills:result.disabledSkills}}});setRemoving(undefined);setNotice(enabled===undefined?`已删除技能文件：${skill.name}`:`已全局${enabled?"启用":"停用"} ${skill.name}`);}catch(e){setError((e as Error).message);}finally{setPending(false);setChanging(undefined);}};
  if(!workspace)return <p className={classes("muted")}>请先在左侧选择工作区，再管理 skills。</p>;
  if(error&&!skills)return <p className={classes("inline-error")} role="alert">{error}</p>;
  if(!skills)return <p className={classes("muted")} role="status">正在读取 skills…</p>;
  return <>{error&&!removing&&<p ref={errorRef} tabIndex={-1} className={classes("inline-error")} role="alert">{error}</p>}<p className={classes("muted")}>启用设置对所有会话和子 agent 生效；正在运行的任务在本轮结束后应用新设置。</p>{skills.length?<div className={css["skill-list"]} aria-label="Skill 列表">{skills.map(skill=><div key={skill.path} className={css["skill-row"]}><details className={css["skill-item"]} onToggle={e=>{if(e.currentTarget.open)void expand(skill.path);}}><summary><span><strong>{skill.name}</strong><span title={skill.description}>{skill.description}</span></span><ChevronRight size={16}/></summary><div className={css["skill-detail"]}><div className={css["skill-path"]}><span>路径</span><code>{skill.path}</code></div>{contents[skill.path]?.loading?<p className={classes("muted")} role="status">正在读取内容…</p>:contents[skill.path]?.error?<p className={classes("inline-error")} role="alert">{contents[skill.path].error}</p>:contents[skill.path]?.text!==undefined&&<pre className={css["skill-content"]} tabIndex={0} aria-label={`Skill 内容：${skill.name}`}>{contents[skill.path].text}</pre>}</div></details><div className={css["skill-actions"]}><label className={css["skill-enable"]}><input type="checkbox" role="switch" className={css["appearance-switch"]} aria-label={`启用 ${skill.name}`} title={`对所有会话${app.state?.preferences.disabledSkills?.includes(skill.name)?"启用":"停用"} ${skill.name}`} checked={changing?.name===skill.name?changing.enabled:!app.state?.preferences.disabledSkills?.includes(skill.name)} disabled={pending} onChange={e=>void mutate(skill,e.target.checked)}/></label><IconButton icon={Trash2} label={`删除 ${skill.name}`} disabled={pending} onClick={()=>{setRemoving(skill);setError("");setNotice("");}}/></div></div>)}</div>:<p className={classes("muted")}>未发现可用的 skill。</p>}{notice&&<p className={classes("muted")} role="status">{notice}</p>}<Dialog open={Boolean(removing)} onOpenChange={value=>{if(!value&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>删除 Skill</DialogTitle><DialogDescription>确认永久删除 {removing?.name} 的技能文件？此操作无法撤销。</DialogDescription></DialogHeader><p className={css["skill-path"]}><code>{removing?.path}</code></p>{error&&<p ref={errorRef} tabIndex={-1} className={classes("inline-error")} role="alert">{error}</p>}<DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>取消</Button><Button variant="destructive" disabled={pending} onClick={()=>removing&&void mutate(removing)}>{pending&&<LoaderCircle size={14} className={css.spin}/>}确认删除</Button></DialogFooter></DialogContent></Dialog></>;
}
function ModeSettings() {
  const modes = agentModes(useApp(s=>s.state?.preferences.modes));
  const workspace = useApp(s=>s.state?.workspaces.find(w=>w.id===s.workspaceId&&!w.hidden));
  const [draft,setDraft] = useState<AgentMode>();
  const [catalog,setCatalog] = useState<ModeCatalog>();
  const [catalogError,setCatalogError] = useState("");
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [saving,setSaving] = useState(false);
  const editing = Boolean(draft);
  const groups = [["skills","Skills"],["plugins","插件"],["mcp","MCP"]] as const;
  useEffect(()=>{
    if(!editing)return;
    const controller = new AbortController();
    setCatalog(undefined);
    setCatalogError("");
    const query = workspace ? "?workspaceId="+encodeURIComponent(workspace.id) : "";
    void api<ModeCatalog>("/modes/resources"+query,undefined,"GET",controller.signal)
      .then(setCatalog).catch(e=>{if(!controller.signal.aborted)setCatalogError(e.message);});
    return ()=>controller.abort();
  },[editing,workspace?.id]);
  const open = (mode: AgentMode = {id:"",name:"",skills:[],plugins:[],mcp:[]}) => {
    setDraft(mode);setError("");setNotice("");
  };
  const save = async () => {
    if(!draft||saving)return;
    setSaving(true);setError("");
    try {
      const saved = await api<AgentMode>(draft.id?"/modes/"+encodeURIComponent(draft.id):"/modes",draft,draft.id?"PATCH":"POST");
      useApp.setState(({state})=>{
        if(!state)return {};
        const current = state.preferences.modes ?? [];
        const modes = current.some(item=>item.id===saved.id)
          ? current.map(item=>item.id===saved.id?saved:item) : [...current,saved];
        return {state:{...state,preferences:{...state.preferences,modes}}};
      });
      setDraft(undefined);setNotice("已保存模式");
    } catch(e) { setError((e as Error).message); }
    finally { setSaving(false); }
  };
  if(!draft){
    const summary = (mode:AgentMode) => {
      if(groups.every(([key])=>mode[key]===null))return "加载全部可用资源";
      return groups.flatMap(([key,label])=>mode[key]===null?["全部 "+label]:
        mode[key].length?[mode[key].length+" 个 "+label]:[]).join(" · ")||"未选择扩展资源";
    };
    return <>
      <div className={classes("section-heading settings-list-intro")}><p>为会话和定时任务配置要加载的资源。</p><Button size="sm" variant="outline" onClick={()=>open()}><Plus size={14}/>新建模式</Button></div>
      {notice&&<p className={css.muted} role="status">{notice}</p>}
      {([[modes.slice(0,2),"内置模式"],[modes.slice(2),"自定义模式"]] as const).map(([rows,label])=>{
        if(!rows.length)return null;
        return <section className={css["settings-list-group"]} key={label}>
          <h3>{label}</h3><div className={css["skill-list"]}>
            {rows.map(mode=><div className={css["skill-row"]} key={mode.id}><button type="button" className={css["settings-list-row"]} onClick={()=>open(mode)}>
              <span><strong>{mode.name}</strong><span>{summary(mode)}</span></span><ChevronRight size={16} aria-hidden="true"/>
            </button></div>)}
          </div>
        </section>;
      })}
    </>;
  }
  const builtin = modes.slice(0,2).some(mode=>mode.id===draft.id);
  return <form className={css["mode-editor"]} onSubmit={e=>{e.preventDefault();void save();}}>
    <div className={css["section-heading"]}><h3>{draft.id?"编辑模式："+draft.name:"新建模式"}</h3>
      <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={()=>setDraft(undefined)}><ArrowLeft size={14}/>返回列表</Button></div>
    {!builtin&&<label className={css["field-label"]}>模式名称
      <Input value={draft.name} maxLength={80} required disabled={saving} onChange={e=>setDraft({...draft,name:e.target.value})}/>
    </label>}
    <p className={css.muted}>{workspace?"当前工作区："+workspace.name:"显示用户资源"}</p>
    {catalogError&&<p className={css["inline-error"]} role="alert">{catalogError}</p>}
    {!catalog&&!catalogError&&<p className={css.muted} role="status">正在读取资源…</p>}
    {catalog?.errors.map(message=><p className={css["inline-error"]} role="alert" key={message}>{message}</p>)}
    {groups.map(([key,label])=>{
      const selection = draft[key];
      const available = catalog?.[key] ?? [];
      const missing = catalog ? (selection ?? []).filter(id=>!available.some(item=>item.id===id)) : [];
      return <section className={css["agent-settings-section"]} aria-label={label} key={key}>
        <div className={css["section-heading"]}><h3>{label}</h3>
          <Select aria-label={label+"加载范围"} value={selection===null?"all":"selected"} disabled={saving}
            onValueChange={value=>setDraft({...draft,[key]:value==="all"?null:[]})}>
            <option value="all">全部可用</option><option value="selected">仅加载选中项</option>
          </Select>
        </div>
        {key==="mcp"&&catalog&&!catalog.mcpEnabled&&<p className={css.muted}>MCP 插件已全局关闭。</p>}
        {catalog&&!available.length&&!missing.length&&<p className={css.muted}>未发现可选资源。</p>}
        {(available.length>0||missing.length>0)&&<div className={css["skill-list"]}>
          {[...available,...missing.map(id=>({id,name:id.split(/[/\\]/).at(-1)!,source:"当前工作区未发现",enabled:true}))].map(item=>{
            const availableHere = !missing.includes(item.id);
            const blocked = availableHere&&(!item.enabled||key==="mcp"&&!catalog?.mcpEnabled);
            return <label className={css["mode-row"]+" "+css["skill-row"]} key={item.id}>
              <span><strong>{item.name}</strong><small>{item.source}{blocked?" · "+(key==="mcp"&&catalog?.mcpEnabled?"已停用":"全局已关闭"):""}</small></span>
              <input type="checkbox" aria-label={item.name} checked={modeIncludes(selection,item.id)}
                disabled={saving||blocked||selection===null} onChange={e=>setDraft({...draft,[key]:e.target.checked
                  ? [...(selection??[]),item.id] : selection?.filter(id=>id!==item.id)})}/>
            </label>;
          })}
        </div>}
      </section>;
    })}
    {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
    <div className={css["settings-actions"]}><Button type="submit" disabled={saving||!draft.name.trim()}>{saving?"正在保存…":"保存模式"}</Button>
      <Button type="button" variant="outline" disabled={saving} onClick={()=>setDraft(undefined)}>取消</Button></div>
  </form>;
}

function McpManager(){
  const app=useApp(),workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId);const [catalog,setCatalog]=useState<McpCatalog>();const [editor,setEditor]=useState<(McpDefinition&{original?:string})>();const [name,setName]=useState(""),[content,setContent]=useState(""),[pending,setPending]=useState(false),[debugging,setDebugging]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");const [result,setResult]=useState<McpDebugResult>(),[removing,setRemoving]=useState<McpSummary>(),[changing,setChanging]=useState<{name:string;scope:string;enabled:boolean}>();const [discarding,setDiscarding]=useState(false);const [nextServer,setNextServer]=useState<McpSummary|null>();const pageRef=useRef<HTMLDivElement>(null),resultRef=useRef<HTMLElement>(null);const controller=useRef<AbortController>();const errorRef=useRef<HTMLParagraphElement>(null);
  const endpoint=`/mcp/${workspace?.id}?scope=all`;const load=async()=>setCatalog(await api<McpCatalog>(endpoint));
  useEffect(()=>{let alive=true;setCatalog(undefined);setError("");if(workspace)void api<McpCatalog>(endpoint).then(c=>{if(alive)setCatalog(c);}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;controller.current?.abort();};},[endpoint,workspace?.id]);
  useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
  useEffect(()=>{const detail=pageRef.current?.querySelector<HTMLElement>('[aria-label="MCP 详情"]');detail?.scrollIntoView({block:"nearest"});detail?.focus({preventScroll:true});},[Boolean(editor),editor?.original,editor?.scope]);
  useEffect(()=>{if(result){resultRef.current?.scrollIntoView({block:"start"});resultRef.current?.focus({preventScroll:true});}},[result]);
  const leave=()=>{controller.current?.abort();setEditor(undefined);setResult(undefined);setError("");setNotice("");setDiscarding(false);setNextServer(undefined);};
  const dirty=editor&&(name!==editor.name||content!==JSON.stringify(editor.definition,null,2));
  const open=async(server?:McpSummary,discard=false)=>{const closing=server&&editor?.original===server.name&&editor.scope===server.scope;if(dirty&&!discard){setNextServer(closing?undefined:server||null);setDiscarding(true);return;}if(closing&&!discard){leave();return;}setDiscarding(false);setPending(true);setError("");setNotice("");setResult(undefined);try{const item=server?await api<McpDefinition>(`/mcp/${workspace!.id}?scope=${server.scope}&name=${encodeURIComponent(server.name)}`):{name:"",scope:"global" as const,source:catalog!.paths.global,definition:{command:"",args:[]},revision:""};setEditor({...item,original:server?.name});setName(item.name);setContent(JSON.stringify(item.definition,null,2));}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  const payload=()=>({scope:editor!.scope,name,original:editor!.original,definition:JSON.parse(content),revision:editor!.revision||undefined});
  const mutate=async(data:Record<string,unknown>)=>{setPending(true);setError("");setNotice("");try{setCatalog(await api<McpCatalog>(endpoint,data));setRemoving(undefined);setNotice(data.operation==="delete"?"已删除所选文件中的配置；同名用户配置可能恢复生效":"已保存。正在运行的会话将在本轮结束后应用。");return true;}catch(e){setError((e as Error).message);return false;}finally{setPending(false);setChanging(undefined);}};
  const save=async()=>{try{if(await mutate({operation:"save",...payload()})){const saved=await api<McpDefinition>(`/mcp/${workspace!.id}?scope=${editor!.scope}&name=${encodeURIComponent(name)}`);setEditor({...saved,original:saved.name});setContent(JSON.stringify(saved.definition,null,2));}}catch(e){setError((e as Error).message);}};
  const debug=async()=>{setError("");setNotice("");setResult(undefined);const abort=new AbortController();controller.current=abort;try{const data=payload();setDebugging(true);setResult(await api<McpDebugResult>(endpoint,{operation:"debug",...data},"POST",abort.signal));}catch(e){if(abort.signal.aborted)setNotice("调试已停止");else setError((e as Error).message);}finally{setDebugging(false);if(controller.current===abort)controller.current=undefined;}};
  if(!workspace)return <p className={css.muted}>请先选择工作区，再管理 MCP。</p>;
  const feedback=<>{error&&<p ref={errorRef} tabIndex={-1} className={css["inline-error"]} role="alert">{error}</p>}{notice&&<p className={css.muted} role="status">{notice}</p>}</>;
  const detail=editor&&<section className={css["mcp-editor"]} aria-label="MCP 详情" tabIndex={-1}><Button variant="ghost" disabled={pending} onClick={()=>{if(dirty){setNextServer(undefined);setDiscarding(true);}else leave();}}><X size={15}/>{editor.original?"收起详情":"取消新增"}</Button><h3>{editor.original||"新增 MCP"}</h3><p className={css["settings-path"]}>{editor.source}</p>{!editor.original&&<label className={css["field-label"]}>保存位置<Select aria-label="MCP 配置作用域" value={editor.scope} disabled={Boolean(editor.original)||pending||debugging} onValueChange={value=>setEditor({...editor,scope:value as "global"|"project",source:catalog!.paths[value as "global"|"project"]})}><option value="global">用户配置</option><option value="project">项目配置</option></Select></label>}<label className={css["field-label"]}>名称<Input aria-label="MCP 名称" value={name} disabled={pending||debugging} onChange={e=>{setName(e.target.value);setResult(undefined);}} placeholder="my-mcp"/></label><label className={css["field-label"]} htmlFor="mcp-definition">配置 JSON</label><p className={css.muted}>编辑此服务在 mcp.json 中的定义；[已保存] 保留原密钥。调试使用当前编辑内容，不写入文件、不调用工具。</p><Textarea id="mcp-definition" aria-label="MCP 配置 JSON" className={css["resource-editor"]} spellCheck={false} value={content} disabled={pending||debugging} onChange={e=>{setContent(e.target.value);setResult(undefined);}}/>{feedback}<div className={css["settings-actions"]}><Button disabled={pending||debugging||!name.trim()} onClick={()=>void save()}>保存配置</Button>{debugging?<Button variant="outline" onClick={()=>controller.current?.abort()}>停止调试</Button>:<Button variant="outline" disabled={pending||!name.trim()} onClick={()=>void debug()}><Workflow size={14}/>调试 MCP</Button>}</div>{debugging&&<p role="status" className={css.muted}>正在连接 MCP，最长等待 60 秒…</p>}{result&&<section ref={resultRef} tabIndex={-1} className={css["mcp-debug"]} aria-label="MCP 调试结果"><h3>{result.error?"调试失败":"连接成功"} · {result.durationMs} ms</h3>{result.error?<p className={css["inline-error"]} role="alert">{result.error}</p>:<>{result.serverInfo&&<p>{result.serverInfo.name} · {result.serverInfo.version}</p>}<h4>服务说明</h4><pre>{result.instructions||"此 MCP 未提供服务器说明。"}</pre><h4>函数列表（{result.tools.length}）</h4>{!result.tools.length&&<p className={css.muted}>此 MCP 未公开工具。</p>}{result.tools.map(tool=><details key={tool.name} className={css["mcp-tool"]}><summary>{tool.name}<ChevronRight size={14}/></summary><p>{tool.description||"此函数未提供说明。"}</p><pre>{JSON.stringify(tool.inputSchema,null,2)}</pre></details>)}</>}</section>}</section>;
  return <div ref={pageRef}><div className={css["section-heading"]}><p>用户和项目 MCP；点击条目查看或编辑。项目同名配置优先。各模式的加载范围可在「模式管理」中设置。</p><div className={css["resource-controls"]}><Button variant="ghost" size="sm" disabled={pending||debugging} onClick={()=>void load().catch(e=>setError(e.message))}><RotateCcw size={14}/>刷新</Button><Button size="sm" disabled={pending||debugging||!catalog||Boolean(editor&&!editor.original)} onClick={()=>void open()}><Plus size={14}/>新增 MCP</Button></div></div>{editor&&!editor.original&&detail}{catalog?.errors.map((message,i)=><p className={css["inline-error"]} role="alert" key={i}>{message}</p>)}{!editor&&!removing&&feedback}{!catalog&&!error&&<p className={css.muted} role="status">正在读取 MCP…</p>}{catalog?.servers.length?<div className={css["skill-list"]} aria-label="MCP 列表">{catalog.servers.map(server=><div className={css["skill-row"]} key={server.scope+server.name}><div className={css["skill-item"]}><button type="button" className={css["mcp-row"]} aria-label={`${server.scope==="global"?"用户":"项目"} MCP 详情：${server.name}`} aria-expanded={editor?.original===server.name&&editor.scope===server.scope} disabled={pending||debugging} onClick={()=>void open(server)}><span><strong>{server.name}</strong><span title={server.description}>{server.scope==="global"?catalog?.servers.some(s=>s.scope==="project"&&s.name===server.name)?"用户（项目同名配置优先）":"用户":server.overridden?"项目覆盖":"项目"} · {server.description}</span></span><ChevronRight size={16}/></button>{editor?.original===server.name&&editor.scope===server.scope&&<div className={css["skill-detail"]}>{detail}</div>}</div><div className={css["skill-actions"]}><label className={css["skill-enable"]}><input type="checkbox" role="switch" className={css["appearance-switch"]} aria-label={`启用${server.scope==="global"?"用户":"项目"} MCP：${server.name}`} checked={changing?.name===server.name&&changing.scope===server.scope?changing.enabled:server.enabled} disabled={pending||debugging||Boolean(editor)} onChange={e=>{const enabled=e.target.checked;setChanging({name:server.name,scope:server.scope,enabled});void mutate({operation:"toggle",scope:server.scope,name:server.name,enabled});}}/></label><IconButton icon={Trash2} label={`删除${server.scope==="global"?"用户":"项目"} MCP：${server.name}`} disabled={pending||debugging||Boolean(editor)} onClick={()=>{setRemoving(server);setError("");}}/></div></div>)}</div>:catalog&&<p className={css.muted}>未发现可用的 MCP。</p>}
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>删除 MCP</DialogTitle><DialogDescription>删除 {removing?.name} 在所选文件中的定义，不删除 MCP 程序或认证。同名用户配置可能恢复生效。</DialogDescription></DialogHeader><p className={css["settings-path"]}>{removing?.source}</p>{feedback}<DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>取消</Button><Button variant="destructive" disabled={pending} onClick={()=>removing&&void mutate({operation:"delete",scope:removing.scope,name:removing.name})}>确认删除</Button></DialogFooter></DialogContent></Dialog><Dialog open={discarding} onOpenChange={setDiscarding}><DialogContent><DialogHeader><DialogTitle>放弃未保存的修改？</DialogTitle><DialogDescription>当前编辑内容尚未写入配置文件。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={()=>setDiscarding(false)}>继续编辑</Button><Button variant="destructive" onClick={()=>{const next=nextServer;leave();if(next!==undefined)void open(next||undefined,true);}}>放弃修改</Button></DialogFooter></DialogContent></Dialog></div>;
}
function PluginManager() {
  const app=useApp(),workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId),endpoint=`/plugins/${workspace?.id}`;
  const [plugins,setPlugins]=useState<PluginSummary[]>(),[contents,setContents]=useState<Record<string,{loading?:boolean;text?:string;error?:string}>>({});
  const [pending,setPending]=useState(false),[changing,setChanging]=useState<{id:string;enabled:boolean}>(),[error,setError]=useState(""),[notice,setNotice]=useState("");
  useEffect(()=>{let alive=true;setPlugins(undefined);setContents({});setError("");setNotice("");if(workspace){setPending(true);void api<PluginSummary[]>(endpoint).then(result=>{if(alive)setPlugins(result);}).catch(e=>{if(alive)setError(e.message);}).finally(()=>{if(alive)setPending(false);});}return()=>{alive=false;};},[endpoint,workspace?.id]);
  const expand=async(id:string)=>{if(contents[id])return;setContents(value=>({...value,[id]:{loading:true}}));try{const detail=await api<PluginSummary&{text:string}>(endpoint+`?id=${encodeURIComponent(id)}`);setContents(value=>({...value,[id]:{text:detail.text}}));}catch(e){setContents(value=>({...value,[id]:{error:(e as Error).message}}));}};
  const toggle=async(plugin:PluginSummary,enabled:boolean)=>{
    setPending(true);setChanging({id:plugin.id,enabled});setError("");setNotice("");
    try{const result=await api<{plugins:PluginSummary[];overrides:Record<string,boolean>;warnings:string[]}>(endpoint,{id:plugin.id,enabled});setPlugins(result.plugins);const state=useApp.getState().state;if(state)useApp.setState({state:{...state,preferences:{...state.preferences,pluginOverrides:result.overrides}}});setNotice(`已全局${enabled?"启用":"禁用"} ${plugin.name}`);if(result.warnings.length)setError("部分会话重载失败："+result.warnings.join("；"));await app.refresh();}catch(e){setError((e as Error).message);}finally{setPending(false);setChanging(undefined);}
  };
  if(!workspace)return <p className={css.muted}>请先选择工作区，再查看用户和项目插件。</p>;
  return <><p className={css.muted}>开关对所有模式生效。正在运行的任务结束本轮后应用。</p>{error&&<p className={css["inline-error"]} role="alert">{error}</p>}{!plugins&&!error&&<p className={css.muted} role="status">正在发现插件…</p>}{plugins?.length?<div className={css["skill-list"]} aria-label="插件列表">{plugins.map(plugin=><div key={plugin.id} className={css["skill-row"]}><details className={css["skill-item"]} onToggle={e=>{const item=e.currentTarget;if(item.open)void expand(plugin.id).then(()=>requestAnimationFrame(()=>{if(item.isConnected&&item.open)item.scrollIntoView({block:"start"});}));}}><summary aria-label={`插件详情：${plugin.name}`}><span><strong>{plugin.name}</strong><span title={plugin.description}>{plugin.description}</span></span><ChevronRight size={16}/></summary><div className={css["skill-detail"]}><div className={css["skill-path"]}><span>类型</span><span>{plugin.type}</span><span>来源</span><code>{plugin.source}</code><span>路径</span><code>{plugin.path}</code></div>{contents[plugin.id]?.loading?<p className={css.muted} role="status">正在读取详情…</p>:contents[plugin.id]?.error?<p className={css["inline-error"]} role="alert">{contents[plugin.id].error}</p>:contents[plugin.id]?.text!==undefined&&<pre className={css["skill-content"]} tabIndex={0} aria-label={`插件内容：${plugin.name}`}>{contents[plugin.id].text}</pre>}</div></details><div className={css["skill-actions"]}><label className={css["skill-enable"]}><input type="checkbox" role="switch" className={css["appearance-switch"]} aria-label={`启用 ${plugin.name}`} title={`对所有会话启用或禁用 ${plugin.name}`} checked={changing?.id===plugin.id?changing.enabled:app.state?.preferences.pluginOverrides?.[plugin.id]??plugin.enabled} disabled={pending} onChange={e=>void toggle(plugin,e.target.checked)}/></label></div></div>)}</div>:plugins&&<p className={css.muted}>未发现可用插件。</p>}{notice&&<p className={css.muted} role="status">{notice}</p>}</>;
}

function RoleSettings() {
  const roles = useApp(s => s.state?.preferences.roles);
  const [expanded, setExpanded] = useState<string>();
  const [editor, setEditor] = useState<{ draft: ConversationRole; original: ConversationRole }>();
  const [removing, setRemoving] = useState<ConversationRole>();
  const [nextRole, setNextRole] = useState<ConversationRole | "default">();
  const [defaultPreview, setDefaultPreview] = useState<{ preamble?: string; error?: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const defaultOverride = roles?.find(role => role.id === "default");
  const draft = editor?.draft ?? (expanded === "default"
    ? defaultOverride ?? (defaultPreview?.preamble ? { id: "default", name: defaultRoleName, prompt: defaultPreview.preamble } : undefined)
    : undefined);
  const dirty = editor && (editor.draft.name !== editor.original.name || editor.draft.prompt !== editor.original.prompt);
  const creating = expanded === "";

  const showRole = (role: ConversationRole | "default") => {
    const id = role === "default" ? role : role.id;
    setExpanded(id);
    if (draft?.id === id) return;
    setError("");
    setNotice("");
    setEditor(role === "default" ? undefined : { draft: role, original: role });
    if (role === "default" && !defaultOverride && !defaultPreview?.preamble) {
      setDefaultPreview(undefined);
      void api<{ preamble: string }>("/roles/default").then(setDefaultPreview).catch(error => setDefaultPreview({ error: error.message }));
    }
  };
  const openRole = (role: ConversationRole | "default") => {
    if (pending) return;
    const id = role === "default" ? role : role.id;
    if (expanded === id) setExpanded(undefined);
    else if (dirty && draft?.id !== id) setNextRole(role);
    else showRole(role);
  };
  const closeEditor = () => {
    setExpanded(undefined);
    setEditor(undefined);
    setError("");
  };
  const updateDraft = (change: Partial<Pick<ConversationRole, "name" | "prompt">>) => {
    if (draft) setEditor({ original: editor?.original ?? draft, draft: { ...draft, ...change } });
  };
  const mutate = async (role: ConversationRole, operation: "save" | "delete" | "restore" = "save") => {
    if (pending) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const endpoint = role.id ? `/roles?name=${encodeURIComponent(role.id)}` : "/roles";
      if (operation === "delete") {
        await api(endpoint, undefined, "DELETE");
        if (draft?.id === role.id) closeEditor();
        setRemoving(undefined);
      } else {
        const saved = operation === "restore"
          ? await api<ConversationRole>(endpoint, undefined, "DELETE")
          : await api<ConversationRole>(endpoint, { name: role.name, prompt: role.prompt }, role.id ? "PATCH" : "POST");
        setEditor({ draft: saved, original: saved });
        setExpanded(saved.id);
      }
      setNotice({ save: "已保存角色", delete: "已删除角色", restore: "已恢复默认提示词" }[operation]);
      const app = useApp.getState();
      void app.refresh().catch(app.fail);
    } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  };

  const sourceEditor = draft && <form className={css["role-editor"]} aria-label={draft.id ? `编辑角色 ${editor?.original.name ?? draft.name}` : undefined} onSubmit={event => {
    event.preventDefault();
    void mutate(draft);
  }}>
    {draft.id !== "default" && <><label className={css["field-label"]} htmlFor="conversation-role-name">角色名称</label>
    <Input id="conversation-role-name" required maxLength={80} value={draft.name} disabled={pending} autoFocus={creating}
      onChange={event => updateDraft({ name: event.target.value })}/></>}
    <label className={css["field-label"]} htmlFor="conversation-role-prompt">角色提示词</label>
    <Textarea id="conversation-role-prompt" className={css["resource-editor"]} required maxLength={64 * 1024} value={draft.prompt}
      disabled={pending} onChange={event => updateDraft({ prompt: event.target.value })}/>
    <div className={css["settings-actions"]}>
      <Button type="submit" disabled={pending || !dirty || !draft.name.trim() || !draft.prompt.trim()}>
        {pending && !removing && <LoaderCircle size={14} className={css.spin}/>}
        {draft.id ? "保存修改" : "创建角色"}
      </Button>
      {creating && <Button variant="outline" disabled={pending} onClick={closeEditor}>取消</Button>}
      {draft.id === "default" && <Button variant="outline" disabled={pending || !defaultOverride && !dirty}
        onClick={() => void mutate(draft, "restore")}>恢复默认</Button>}
    </div>
    {error && !removing && <p className={css["inline-error"]} role="alert">{error}</p>}
  </form>;
  const groups: [string, (ConversationRole | "default")[]][] = [
    ["内置角色", ["default"]],
    ["自定义角色", (roles ?? []).filter(role => role.id !== "default")],
  ];
  return <div className={css["resource-manager"]}>
    <div className={classes("section-heading settings-list-intro")}>
      <p>点击角色查看或编辑提示词。修改从下一轮请求生效。</p>
      <Button size="sm" variant="outline" disabled={pending || creating} onClick={() => openRole({ id: "", name: "", prompt: "" })}><Plus size={14}/>新建角色</Button>
    </div>
    {creating && <section className={css["resource-create"]} aria-label="新建角色">{sourceEditor}</section>}
    <div aria-label="角色列表">
      {groups.map(([label, rows]) => rows.length > 0 && <section className={css["settings-list-group"]} key={label}>
        <h3>{label}</h3>
        <div className={css["skill-list"]}>
          {rows.map(role => {
            const builtin = role === "default";
            const id = builtin ? role : role.id;
            const name = builtin ? defaultRoleName : role.name;
            const summary = builtin ? defaultOverride?.prompt || "Pi SDK 默认系统提示词" : role.prompt;
            return <div className={classes("skill-row resource-file-row")} key={id}>
              <details className={css["skill-item"]} open={expanded === id}>
                <summary className={builtin ? css["settings-list-row"] : undefined} aria-label={builtin ? name : `展开角色 ${name}`} aria-disabled={pending} onClick={event => { event.preventDefault(); openRole(role); }}>
                  <span><strong title={name}>{name}</strong><span>{summary}</span></span><ChevronRight size={16}/>
                </summary>
                {expanded === id && <div className={css["skill-detail"]} style={{ paddingTop: 12 }}>{sourceEditor ||
                  (defaultPreview?.error ? <p className={css["inline-error"]} role="alert">{defaultPreview.error}</p> :
                    <p className={css.muted} role="status">正在读取提示词…</p>)}</div>}
              </details>
              {!builtin && <div className={css["skill-actions"]}>
                <IconButton icon={Trash2} label={`删除角色 ${name}`} disabled={pending} onClick={() => { setRemoving(role); setError(""); }}/>
              </div>}
            </div>;
          })}
        </div>
      </section>)}
    </div>
    <Dialog open={Boolean(removing)} onOpenChange={open => { if (!open && !pending) { setRemoving(undefined); setError(""); } }}>
      <DialogContent>
        <DialogHeader><DialogTitle>删除角色</DialogTitle><DialogDescription>删除「{removing?.name}」后，使用该角色的会话将切回默认角色。</DialogDescription></DialogHeader>
        {error && <p className={css["inline-error"]} role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => { setRemoving(undefined); setError(""); }}>取消</Button>
          <Button variant="destructive" disabled={pending} onClick={() => removing && void mutate(removing, "delete")}>
            {pending && <LoaderCircle size={14} className={css.spin}/>}确认删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={nextRole !== undefined} onOpenChange={open => { if (!open) setNextRole(undefined); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>放弃未保存的修改？</DialogTitle><DialogDescription>当前修改尚未保存，切换条目会丢弃这些修改。</DialogDescription></DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setNextRole(undefined)}>继续编辑</Button>
          <Button variant="destructive" onClick={() => { if (nextRole) showRole(nextRole); setNextRole(undefined); }}>放弃修改</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {notice && <p className={css["resource-status"]} role="status">{notice}</p>}
  </div>;
}

function ResourceManager() {
  const app=useApp();const workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId);const [scope,setScope]=useState("project");
  const [data,setData]=useState<Record<string,{root:string;files:string[]}>>();const [path,setPath]=useState("");const [content,setContent]=useState("");const [pending,setPending]=useState(false);const [error,setError]=useState("");const [notice,setNotice]=useState("");const [overwriting,setOverwriting]=useState(false);const [removing,setRemoving]=useState<{file:string;scope:string}>();const [expanded,setExpanded]=useState(""),[creating,setCreating]=useState(false),[original,setOriginal]=useState("");const [nextFile,setNextFile]=useState<{file:string;scope:string}>();const readVersion=useRef(0);
  const endpoint=(source:string)=>`/resources/${workspace?.id}?scope=${source}`;
  useEffect(()=>{let alive=true;readVersion.current++;setExpanded("");setCreating(false);setNextFile(undefined);setOriginal("");setData(undefined);setPath("");setContent("");setOverwriting(false);setRemoving(undefined);setError("");setNotice("");if(workspace){setPending(true);void Promise.all(["project","user"].map(async source=>[source,await api<{root:string;files:string[]}>(endpoint(source))] as const)).then(entries=>{if(alive)setData(Object.fromEntries(entries));}).catch(e=>{if(alive)setError(e.message);}).finally(()=>{if(alive)setPending(false);});}return()=>{alive=false;readVersion.current++;};},[workspace?.id]);
  const selectFile=async(value:string,source=scope)=>{const version=++readVersion.current;setScope(source);setPath(value);setOverwriting(false);setContent("");setOriginal("");setNotice("");setError("");if(!value)return;setPending(true);try{const result=await api<{text:string}>(endpoint(source)+`&path=${encodeURIComponent(value)}`);if(version===readVersion.current){setContent(result.text);setOriginal(result.text);setOverwriting(true);}}catch(e){if(version===readVersion.current)setError((e as Error).message);}finally{if(version===readVersion.current)setPending(false);}};
  const showFile=(file:string,source=scope)=>{setCreating(!file);setExpanded(file?source+":"+file:"");if(!file||file!==path||source!==scope)void selectFile(file,source);};
  const openFile=(file:string,source=scope)=>{if((file!==path||source!==scope||creating)&&(overwriting&&content!==original||creating&&Boolean(path||content)))setNextFile({file,scope:source});else showFile(file,source);};
  const fullPath=(file:string,source=scope)=>{const root=data?.[source]?.root;return root?root+(root.includes("\\")?"\\":"/")+file.replaceAll("/",root.includes("\\")?"\\":"/"):file;};
  const mutate=async(value:Record<string,unknown>,source=scope)=>{setPending(true);setError("");setNotice("");try{if((value.operation==="save"||value.operation==="delete")&&!String(value.path).startsWith("prompts/"))throw Error("相对路径必须位于 prompts/ 内");const result=await api<{root:string;files:string[]}>(endpoint(source),value);setData(current=>({...current,[source]:result}));setRemoving(undefined);if(value.operation==="delete"&&value.path===path&&source===scope){setExpanded("");setPath("");setContent("");setOriginal("");setOverwriting(false);}if(value.operation==="save"){setOriginal(content);setOverwriting(true);setCreating(false);setExpanded(source+":"+String(value.path));}setNotice(value.operation==="delete"?"已移除":"已保存");}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(!workspace)return <p className={classes("muted")}>请先在左侧选择工作区，再管理全局或项目资源。</p>;
  const files=Object.entries(data||{}).flatMap(([source,group])=>group.files.filter(file=>file.startsWith("prompts/")).map(file=>({file,scope:source})));
  const confirmRemove=<><p>确认永久删除 {removing?.file}？</p><div className={css["settings-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>取消</Button><Button variant="destructive" disabled={pending} onClick={()=>removing&&void mutate({operation:"delete",path:removing.file},removing.scope)}>确认删除</Button></div></>;
  const sourceEditor=<form onSubmit={event=>{event.preventDefault();void mutate({operation:"save",path,text:content,overwrite:overwriting});}}><label className={css["field-label"]} htmlFor="resource-source">源码</label><Textarea id="resource-source" aria-label="prompt源码" className={css["resource-editor"]} value={content} disabled={pending} onChange={event=>setContent(event.target.value)}/><div className={css["settings-actions"]}><Button type="submit" disabled={pending||!data||!path||!creating&&!overwriting}>{overwriting?"保存修改":"创建资源"}</Button>{creating&&<Button variant="outline" disabled={pending} onClick={()=>{setCreating(false);void selectFile("");}}>取消</Button>}</div></form>;
  return <div className={css["resource-manager"]}><div className={css["section-heading"]}><p>用户和项目 prompt；点击条目查看或编辑，保存后在新会话或再次打开设置后生效。</p><Button size="sm" variant="outline" disabled={pending||!data||creating} onClick={()=>openFile("")}><Plus size={14}/>新建prompt</Button></div>
    {creating&&<section className={css["resource-create"]} aria-label={"新建prompt"}><div className={css["resource-controls"]}><label>保存位置<Select aria-label={"prompt保存位置"} value={scope} disabled={pending} onValueChange={setScope}><option value="project">项目 .pi</option><option value="user">用户 ~/.pi/agent</option></Select></label></div><p className={css["settings-path"]}>{data?.[scope]?.root}</p><label className={css["field-label"]} htmlFor="resource-path">相对路径</label><Input id="resource-path" value={path} disabled={pending} onChange={e=>{setPath(e.target.value.replaceAll("\\","/"));setOverwriting(false);}} placeholder="prompts/review.md"/>{sourceEditor}</section>}
    {files.length?<div className={css["skill-list"]} aria-label={"prompt列表"}>{files.map(({file,scope:source})=>{const key=source+":"+file;return <div key={key} className={classes("skill-row resource-file-row")}><details className={css["skill-item"]} open={expanded===key}><summary aria-label={`展开${source==="user"?"用户":"项目"}prompt：${file}`} aria-disabled={pending} onClick={e=>{e.preventDefault();if(!pending){if(expanded===key)setExpanded("");else openFile(file,source);}}}><span><strong title={file}>{file.split("/").at(-1)}</strong><span title={fullPath(file,source)}>{source==="user"?"用户":"项目"} · {file}</span></span><ChevronRight size={16}/></summary>{expanded===key&&<div className={css["skill-detail"]}><div className={css["skill-path"]}><span>路径</span><code>{fullPath(file,source)}</code></div>{pending&&!overwriting?<p role="status" className={css.muted}>正在读取内容…</p>:overwriting?sourceEditor:error&&<p className={css["inline-error"]} role="alert">{error}</p>}</div>}</details><div className={css["skill-actions"]}><IconButton icon={Trash2} label={`删除${source==="user"?"用户":"项目"}prompt：${file}`} disabled={pending} onClick={()=>{setRemoving({file,scope:source});setError("");}}/></div></div>;})}</div>:data?<p className={css.muted}>未发现可用的prompt。</p>:!error&&<p className={css.muted} role="status">正在读取prompt…</p>}
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>删除prompt</DialogTitle><DialogDescription>永久删除所选prompt文件。</DialogDescription></DialogHeader><p className={css["settings-path"]}>{removing&&fullPath(removing.file,removing.scope)}</p>{confirmRemove}{error&&<p className={css["inline-error"]} role="alert">{error}</p>}</DialogContent></Dialog><Dialog open={nextFile!==undefined} onOpenChange={open=>{if(!open)setNextFile(undefined);}}><DialogContent><DialogHeader><DialogTitle>放弃未保存的修改？</DialogTitle><DialogDescription>当前修改尚未保存，切换条目会丢弃这些修改。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={()=>setNextFile(undefined)}>继续编辑</Button><Button variant="destructive" onClick={()=>{const next=nextFile!;setNextFile(undefined);showFile(next.file,next.scope);}}>放弃修改</Button></DialogFooter></DialogContent></Dialog>
    {error&&<p className={classes("inline-error")} role="alert">{error}</p>}{notice&&<p className={classes("resource-status")} role="status">{notice}</p>}
  </div>;
}
function QuestionCard({request,focusTarget}:{request?:UiRequest;focusTarget?:{id:string}}) {
  const [value,setValue]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState("");
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(request)input.current?.focus();},[request?.id,focusTarget]);
  const respond=async(answer?:string)=>{if(!request||pending)return;setPending(true);setError("");try{await api(`/ui/${request.id}`,{value:answer});}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(!request)return null;
  return <form className={css["question-card"]} aria-label="助手提问" onSubmit={e=>{e.preventDefault();if(value.trim())void respond(value.trim());}}>
    <strong>{request.title}</strong>
    {request.options&&<div className={classes("interaction-options")}>{request.options.map((option,index)=><Button type="button" variant="outline" key={index} disabled={pending} onClick={()=>void respond(option)}>{option}</Button>)}</div>}
    <label className={css["field-label"]}>{request.options ? "自定义回答" : "你的回答"}<Input ref={input} aria-label="提问回答" value={value} disabled={pending} onChange={e=>setValue(e.target.value)}/></label>
    {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}<div className={css["settings-actions"]}><Button type="button" variant="ghost" disabled={pending} onClick={()=>void respond()}>取消提问</Button><Button type="submit" disabled={pending||!value.trim()}>{pending?"提交中…":"提交回答"}</Button></div>
  </form>;
}
function InteractionDialog({ request }: { request?: UiRequest }) {
  const [value, setValue] = useState(""); const app = useApp(); useEffect(() => setValue(""), [request?.id]);
  const respond = (value?: unknown) => request && void api(`/ui/${request.id}`, { value }).catch(app.fail);
  return <Dialog open={Boolean(request&&!request.oauth)} onOpenChange={open => { if (!open) respond(); }}><DialogContent><DialogHeader><DialogTitle>{request?.title || "扩展请求"}</DialogTitle><DialogDescription>{request?.message || "来自当前 Pi 认证或扩展的交互请求。"}</DialogDescription></DialogHeader>{request?.type === "select" ? <div className={classes("interaction-options")}>{request.options?.map(option => <Button variant="outline" key={option} onClick={() => respond(option)}>{option}</Button>)}</div> : request?.type !== "confirm" && <Input type={request?.type === "secret" ? "password" : "text"} aria-label="请求输入" value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === "Enter") respond(value); }} />}<DialogFooter><Button variant="outline" onClick={() => respond(request?.type === "confirm" ? false : undefined)}>取消</Button>{request?.type !== "select" && <Button onClick={() => respond(request?.type === "confirm" ? true : value)}>确认</Button>}</DialogFooter></DialogContent></Dialog>;
}
function OAuthLoginDialog() {
  const app=useApp(),request=app.requests.find(r=>r.oauth),auth=app.auth,provider=auth?.provider||request?.oauth?.provider||"";
  const name=app.catalog?.providers.find(p=>p.id===provider)?.name||provider;
  const [value,setValue]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState("");
  useEffect(()=>{setValue("");setPending(false);setError("");},[request?.id,auth?.url]);
  const url=auth?.url||request?.url,complete=auth?.status==="complete",failed=auth?.status==="error";
  const manual=request?.oauth?.kind==="manual_code",callback=manual&&/^https?:\/\//.test(request?.oauth?.placeholder||""),copilot=provider==="github-copilot"&&request?.oauth?.kind==="text";
  const label=callback?"完整回调 URL":manual?"授权码":copilot?"GitHub Enterprise 域名（可选）":request?.title||"授权信息";
  const close=async()=>{try{if(!complete&&!failed&&provider)await api("/models",{operation:"cancel_oauth",provider});useApp.setState({auth:undefined});}catch(e){setError((e as Error).message);}};
  const respond=async(result:string)=>{if(!request||pending)return;setPending(true);setError("");try{await api(`/ui/${request.id}`,{value:result.trim()});}catch(e){setError((e as Error).message);setPending(false);}};
  const input=<form onSubmit={e=>{e.preventDefault();if(value.trim()||copilot)void respond(value);}}><label className={css["field-label"]} htmlFor="oauth-result">{label}</label><Input id="oauth-result" type={request?.type==="secret"?"password":"text"} autoComplete="off" spellCheck={false} value={value} disabled={pending} onChange={e=>setValue(e.target.value)} placeholder={callback?`${request?.oauth?.placeholder}?code=…&state=…`:request?.oauth?.placeholder} aria-describedby="oauth-input-help"/><p id="oauth-input-help" className={css["model-help"]}>{callback?"复制授权后浏览器地址栏中的整个地址，保留 code、state 等全部参数。这里不填写账号密码或 API Key。":copilot?"使用 github.com 账号时留空，直接点击继续；企业账号填写公司提供的 GitHub 域名。":manual?"复制授权页面显示的完整授权码，再粘贴到这里。这里不填写账号密码或 API Key。":request?.message||"按供应商的提示填写以上信息。"}</p><Button type="submit" disabled={pending||(!value.trim()&&!copilot)}>{pending?"正在提交…":callback?"提交回调地址":manual?"提交授权码":"继续"}</Button></form>;
  return <Dialog open={Boolean(auth||request)} onOpenChange={open=>{if(!open)void close();}}><DialogContent className={css["oauth-dialog"]}><DialogHeader><DialogTitle>{complete?`${name} 登录成功`:failed?`${name} 登录失败`:`登录 ${name}`}</DialogTitle><DialogDescription>{complete?"授权已保存。关闭此窗口后，拉取并勾选要加入列表的模型。":failed?"本次授权未完成。关闭此窗口后，可以重新发起登录。":"使用供应商账号在浏览器中授权，完成后回到 Pi Desk。"}</DialogDescription></DialogHeader>
    {!complete&&!failed&&<>{url&&/^https?:\/\//.test(url)&&<><a className={css["oauth-link"]} href={url} target="_blank" rel="noopener noreferrer">打开 {name} 授权页面 <ArrowRight size={16}/></a><ol className={css["oauth-steps"]}><li>点击上方按钮，在新标签页打开授权页面。</li><li>{auth?.userCode?"输入下方设备验证码，然后登录账号并同意授权。":"登录供应商账号，按页面提示同意授权。"}</li><li>{auth?.userCode?"完成授权后回到 Pi Desk，等待登录结果。":callback?"授权后通常会自动完成登录，无需填写下方输入框。若未自动完成，展开下方说明，粘贴完整回调 URL。":manual?"复制授权页面提供的授权码，回到此窗口粘贴并提交。":"完成授权后回到 Pi Desk，按下方提示操作或等待登录结果。"}</li></ol></>}
      {auth?.userCode&&<div className={css["oauth-device-code"]}><span>设备验证码</span><strong>{auth.userCode}</strong><small>在供应商授权页面输入此验证码。</small></div>}
      {request?.type==="select"?<><p>选择登录方式。浏览器登录适合在当前电脑操作；设备验证码适合在其他设备上完成授权。</p><div className={css["interaction-options"]}>{request.options?.map((option,index)=><Button variant="outline" key={option} disabled={pending} onClick={()=>void respond(option)}>{option==="browser"?"浏览器登录（推荐）":option==="device_code"?"设备验证码登录":option==="copy_code"?"复制授权码登录":request.oauth?.labels?.[index]||option}</Button>)}</div></>:request&&(callback?<details className={css["oauth-fallback"]}><summary>未自动完成？手动粘贴回调地址</summary><p>如果授权后浏览器跳转到本地地址，但 Pi Desk 仍在等待，请从地址栏复制完整 URL。即使页面显示无法访问，也可以复制该地址。</p>{input}</details>:input)}
      {!request&&<p role="status" className={css["model-help"]}><LoaderCircle size={14} className={css.spin}/> 正在等待浏览器授权或处理登录结果…</p>}
      {auth?.message&&<details className={css["oauth-fallback"]}><summary>供应商原始提示</summary><p>{auth.message}</p></details>}
    </>}
    {(failed||error)&&<p role="alert" className={css["inline-error"]}>{error||auth?.message}</p>}<DialogFooter><Button variant="outline" onClick={()=>void close()}>{complete||failed?"关闭":"取消登录"}</Button></DialogFooter></DialogContent></Dialog>;
}
