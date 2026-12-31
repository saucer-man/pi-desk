import { createPortal } from "react-dom";
import { t } from "./i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo, useId, memo, lazy, Suspense, type ReactNode, type RefObject } from "react";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { WordViewer } from "./OfficePreview";
import { Activity, Pin, Edit, ArrowLeft, ArrowRight, ArrowUp, Archive, Check, ChevronDown, ChevronRight, Copy, Download, File, FileCode2, Folder, FolderOpen,  GitFork, GripVertical, LayoutPanelLeft, LoaderCircle, MessageSquare, PanelRightClose, PanelRightOpen, Paperclip, Plus, Search, Settings2, ShieldCheck, Sparkles, Square, Trash2, MoreHorizontal, RotateCcw, TerminalSquare, Workflow, X, Zap, Sliders, List, ArchiveOff, Clock, Plugin, Database, Think, FolderAdd, Expand, type IconComponent } from "./icons";
import { useModalLayer } from "./dsh/useModalLayer";
import { Button, Input, Textarea, Select, Badge, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Menu, MenuItem, MenuLabel, MenuSeparator } from "./ui";
import { Editor, type CommandOption } from "./Editor";
import { MobileLink, MobileSettings, PhoneIcon, useMobile } from "./Mobile";
import css from "./App.module.css";
import brandLogo from "./pi-desk.svg";
import { version } from "../../../package.json";
import { version as piVersion } from "../../../node_modules/@earendil-works/pi-coding-agent/package.json";
import { renderMarkdown, stableMarkdownPrefix, resolveLink, markdownText, tableMarkdown, type LinkTarget } from "./lib/links";
import type { SheetPreview } from "./excel.worker";
import { api, base, connect, useApp, CODE_THEMES, type Catalog, type LocalSubmission } from "./store";
import { agentModes, canResumeGoal, modeIncludes, maxRequestBytes } from "../../../src/types";
import type { AgentMode, ModeCatalog, BrowserCapture, ConversationRole, ExecutionState, ModelConfig, ManagedProvider, ManagedModel, ChatMessage, Content, DraftFile, DraftImage, Mode, PendingPrompt, SessionRecord, SessionConfiguration, TraceEntry, UiRequest, Workspace, ScheduledTask, McpCatalog, McpDefinition, McpSummary, McpDebugResult, PluginSummary, ModelProbeLog } from "../../../src/types";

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
    if (!document.execCommand("copy")) throw new Error(t("浏览器未能复制文本"));
  } finally { document.removeEventListener("copy", onCopy); }
}
async function shareSession(record: SessionRecord) {
  const response = await fetch(base + `/api/sessions/${encodeURIComponent(record.id)}/share`, { credentials: "same-origin" });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || t("分享失败，请重试"));
  const blob = await response.blob(), url = URL.createObjectURL(blob), file = new window.File([blob], "pi-desk-share.html", { type: "text/html" });
  try {
    const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent);
    if (mobile && navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) { await navigator.share({ title: record.title, files: [file] }); return; }
    const link = document.createElement("a"); link.href = url; link.download = "pi-desk-share.html"; link.click();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
}

function workspaceRelativePath(path:string, root:string) {
  const target=path.replaceAll("\\", "/").replace(/\/$/, "");
  const base=root.replaceAll("\\", "/").replace(/\/$/, "");
  const windows=/^(?:[a-z]:|\\\\)/i.test(base);
  const equal=(a:string,b:string)=>windows?a.toLowerCase()===b.toLowerCase():a===b;
  const prefix=base+"/";
  if(equal(target,base))return ".";
  if(target.length>prefix.length&&(windows?target.toLowerCase().startsWith(prefix.toLowerCase()):target.startsWith(prefix)))return target.slice(prefix.length);
  return target.replace(/^\.\/+/, "");
}

const LazyCode = lazy(()=>import("./Code"));
const OfficePreview = lazy(()=>import("./OfficePreview"));
const PdfPreview = lazy(()=>import("./PdfPreview").catch(()=>({default:({children}:{children:ReactNode})=><>{children}</>})));
function Code(props:{text:string;path?:string;diff?:boolean}) { return <Suspense fallback={<pre className={css["file-preview"]}>{props.text}</pre>}><LazyCode {...props}/></Suspense>; }
const separatorWidth = 9;
const FONT_OPTIONS = [["system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif",t("系统 UI 字体（默认）")],["",t("无衬线")],["Georgia, 'Times New Roman', 'Songti SC', SimSun, serif",t("衬线（长文阅读）")],["var(--ds-font-family-code)",t("等宽字体")]] as const;
function readTextFont() {
  return localStorage.getItem("pi-desk.text-font") ?? FONT_OPTIONS[0][0];
}
function applyTextFont(value: string) {
  document.body.style.setProperty("--dsh-font-family-text", value || "var(--dsh-font-family-text-default)");
}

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
  return <><button type="button" className={css["image-preview-trigger"]} aria-label={t("放大查看：{0}", alt)} onClick={()=>toggle(true)}><img src={src} alt={alt} className={className}/></button><Dialog open={open} onOpenChange={toggle}><DialogContent className={css["image-preview-dialog"]}><DialogTitle className={css["sr-only"]}>{t("图片预览")}</DialogTitle><DialogDescription className={css["sr-only"]}>{alt}{t("。滚轮缩放，拖拽移动；方向键移动，+ / - 缩放，0 重置。")}</DialogDescription>
    <div className={css["image-viewport"]} ref={viewport} role="region" aria-label={t("图片查看区域")} tabIndex={0}
      onPointerDown={event=>{if(event.button!==0||!event.isPrimary)return;event.preventDefault();event.currentTarget.focus({preventScroll:true});event.currentTarget.setPointerCapture(event.pointerId);drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};}}
      onPointerMove={event=>{const previous=drag.current;if(!previous||previous.id!==event.pointerId)return;const x=event.clientX-previous.x,y=event.clientY-previous.y;drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};setView(current=>({...current,x:current.x+x,y:current.y+y}));}}
      onPointerUp={()=>{drag.current=undefined;}} onPointerCancel={()=>{drag.current=undefined;}} onLostPointerCapture={()=>{drag.current=undefined;}}
      onKeyDown={event=>{if(["+","=","-","0"].includes(event.key)){event.preventDefault();if(event.key==="0")reset();else zoom(event.key==="-"?1/1.2:1.2);}else if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)){event.preventDefault();setView(current=>({...current,x:current.x+(event.key==="ArrowLeft"?-40:event.key==="ArrowRight"?40:0),y:current.y+(event.key==="ArrowUp"?-40:event.key==="ArrowDown"?40:0)}));}}}>
      <img src={src} alt={alt} draggable={false} style={{transform:`translate(${view.x}px,${view.y}px) scale(${view.scale})`}}/>
    </div><div className={css["image-preview-controls"]}><span>{t("滚轮缩放 · 拖拽移动")}</span><Button variant="outline" size="sm" aria-label={t("缩小图片")} disabled={view.scale<=.25} onClick={()=>zoom(1/1.2)}>−</Button><span aria-label={t("图片缩放比例")}>{Math.round(view.scale*100)}%</span><Button variant="outline" size="sm" aria-label={t("放大图片")} disabled={view.scale>=8} onClick={()=>zoom(1.2)}>+</Button><Button variant="outline" size="sm" onClick={reset}>{t("重置图片")}</Button></div>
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
const openExternal=(url:string)=>void api("/open-url",{url}).catch(useApp.getState().fail);
type FileRequest={workspaceId:string;path:string;diff?:string};
// A local directory check can outlive the link click or even the inspector.
let resourceSelection=0;
function previewFile(path:string,diff?:string) {
  resourceSelection++;
  window.dispatchEvent(new CustomEvent("pi-request-files",{detail:{path,diff}}));
}
function openResource(target:LinkTarget,workspace?:Workspace,fresh=false) {
  const selection=++resourceSelection;
  if(target.kind==="file"){
    if(!workspace||workspace.remote){previewFile(target.path);return;}
    const session=useApp.getState().activeId;
    void api<{opened:boolean}>(`/workspaces/${workspace.id}/open`,{applicationId:"file-manager",path:target.path,directoryOnly:true})
      .then(({opened})=>{if(!opened&&selection===resourceSelection&&session===useApp.getState().activeId)previewFile(target.path);}).catch(useApp.getState().fail);
    return;
  }
  if(useApp.getState().state?.preferences.pluginOverrides?.["builtin:browser"]===false){openExternal(target.url);return;}
  useApp.setState(s=>({followBrowser:s.agentTab?false:s.followBrowser,browserRequest:{url:target.url,fresh,version:(s.browserRequest?.version||0)+1}}));
}
function ResourceMenu({host,resolve,workspace}:{host:{current:HTMLElement|null};resolve:(event:MouseEvent)=>LinkTarget|undefined;workspace?:Workspace}) {
  const app=useApp(s=>({fail:s.fail,browserEnabled:s.state?.preferences.pluginOverrides?.["builtin:browser"]!==false}));
  const [target,setTarget]=useState<LinkTarget>(),[file,setFile]=useState<FileData>();
  useEffect(()=>{
    if(target?.kind!=="file"||!workspace)return;
    const controller=new AbortController();
    void api<FileData>(`/files/${workspace.id}/preview`,{path:target.path,contextMenu:true},"POST",controller.signal)
      .then(setFile).catch(error=>{if(!controller.signal.aborted){setFile({path:target.path});app.fail(error);}});
    return()=>controller.abort();
  },[target,workspace?.id]);
  const resource=target?.kind==="file"&&workspace&&!file?undefined:target;
  const directory=file?.entries&&!workspace?.remote;
  const unsupported=/\.(bin|zip|7z|rar|gz|exe|dll|mp[34]|mov|wav|avi|mkv)$/i.test(file?.name||"");
  const canCopyText=file?.name&&!unsupported&&!/\.(png|jpe?g|webp|gif|pdf|xlsx?|doc[xs]?|pptx?)$/i.test(file.name);
  const copyContents=async(path:string)=>{
    const data=await api<FileData>(`/files/${workspace!.id}/preview`,{path});
    if(data.text===undefined)throw new Error(data.unsupported||t("此文件格式暂不支持预览"));
    await copyText(data.text);
  };
  const relativePath=resource?.kind==="file"&&workspace?workspaceRelativePath(file?.path||resource.path,workspace.path):"";
  return <Menu label={t("文件或链接操作")} className={css["resource-menu-trigger"]} contextTarget={host} contextMenu={event=>{if(textSelected())return false;const target=resolve(event);if(!target)return false;setFile(undefined);setTarget(target);return true;}}>
    {resource&&<><MenuItem disabled={resource.kind==="web"&&!app.browserEnabled} title={resource.kind==="web"&&!app.browserEnabled?t("需要启用 desk_browser 插件"):undefined} onClick={()=>openResource(resource,workspace)}>{directory?t("在资源管理器打开"):resource.kind==="file"?t("在右侧预览"):t("在右侧打开")}</MenuItem>
    {resource.kind==="file"&&workspace&&!workspace.remote&&file?.canCopy&&<MenuItem onClick={()=>void api(`/files/${workspace.id}/copy`,{path:resource.path}).catch(app.fail)}>{t("复制")}</MenuItem>}
    {resource.kind==="file"?<>{!directory&&(workspace&&!workspace.remote?file?.name&&<OpenWith workspace={workspace} filePath={resource.path} asMenu/>:<MenuLabel>{t("远端文件不支持用本机应用打开")}</MenuLabel>)}<MenuSeparator/><MenuItem onClick={()=>void copyText(relativePath).catch(app.fail)}>{t("复制相对路径")}</MenuItem><MenuItem onClick={()=>void copyText(resource.path).catch(app.fail)}>{t("复制完整路径")}</MenuItem>{canCopyText&&<MenuItem onClick={()=>void copyContents(resource.path).catch(app.fail)}>{t("复制文本内容")}</MenuItem>}{unsupported&&<MenuLabel>{t("此文件格式暂不支持预览")}</MenuLabel>}</>:<><MenuItem disabled={!app.browserEnabled} onClick={()=>openResource(resource,workspace,true)}>{t("在新标签中打开")}</MenuItem><MenuItem onClick={()=>openExternal(resource.url)}>{t("用系统默认浏览器打开")}</MenuItem><MenuSeparator/><MenuItem onClick={()=>void copyText(resource.url).catch(app.fail)}>{t("复制链接")}</MenuItem></>}</>}
  </Menu>;
}
const Markdown=memo(function Markdown({text,base,sessionId,streaming}:{text:string;base?:string;sessionId?:string;streaming?:boolean}) {
  const {workspace,folder,wrap}=useApp(state=>{const record=state.state?.sessions.find(r=>r.id===(sessionId||state.activeId)),workspace=state.state?.workspaces.find(w=>w.id===(record?.workspaceId||state.workspaceId));return {workspace,wrap:state.code.wrap,folder:base||record?.cwd||workspace?.path||"/"};}),host=useRef<HTMLDivElement>(null);
  const prefix=useRef<{folder:string;wrap:boolean;text:string;blocks:ReactNode[];checked:number}>();
  const [tablePreview,setTablePreview]=useState<string>();
  const content=useMemo(()=>{
    if(!streaming||text.length<512||text.includes("]:")||/\r(?!\n)/.test(text)){
      prefix.current=undefined;
      return {dangerouslySetInnerHTML:{__html:renderMarkdown(text,folder,wrap)}};
    }
    let cached=prefix.current;
    if(!cached||cached.folder!==folder||cached.wrap!==wrap||!text.startsWith(cached.text))cached={folder,wrap,text:"",blocks:[],checked:0};
    if(text.length>=cached.checked+512&&text.includes("\n\n",cached.checked-1)){
      const tail=text.slice(cached.text.length);
      const end=stableMarkdownPrefix(tail,folder),stable=tail.slice(0,end);
      const blocks=end?[...cached.blocks,<div key={cached.text.length} data-stable dangerouslySetInnerHTML={{__html:renderMarkdown(stable,folder,wrap)}}/>]:cached.blocks;
      cached={folder,wrap,text:cached.text+stable,blocks,checked:text.length};
    }
    prefix.current=cached;
    const tail=renderMarkdown(text.slice(cached.text.length),folder,wrap);
    return {children:<>{cached.blocks}<div style={{display:"contents"}} dangerouslySetInnerHTML={{__html:tail}}/></>};
  },[text,folder,streaming,wrap]);
  useEffect(()=>{
    const root=host.current;
    if(!root||streaming||!CSS.highlights||!content.dangerouslySetInnerHTML?.__html.includes('class="language-'))return;
    let cancelled=false,clear:(()=>void)|undefined;
    void import("./Code").then(({highlightMarkdown})=>{if(!cancelled)clear=highlightMarkdown(root);}).catch(()=>{});
    return ()=>{cancelled=true;clear?.();};
  },[content,streaming]);
  useEffect(()=>{
    const root=host.current;
    if(!root||!workspace||streaming||!content.dangerouslySetInnerHTML?.__html.includes("data-md-image"))return;
    const controller=new AbortController(),base=workspace.path.replaceAll("\\","/").replace(/\/?$/,"/");
    const previews:HTMLImageElement[]=[];
    for(const label of root.querySelectorAll("a > [data-md-image]")){
      const path=label.parentElement!.dataset.filePath!;
      if(!path.startsWith(base))continue;
      // The workspace GET enforces file boundaries. Keep the link if previewing fails.
      void api<FileData>(`/files/${workspace.id}?path=${encodeURIComponent(path.slice(base.length))}`,undefined,"GET",controller.signal).then(({image})=>{
        if(!image||controller.signal.aborted)return;
        const img=new Image();
        img.alt="";img.decoding="async";
        img.onload=()=>{if(!controller.signal.aborted){previews.push(img);label.before(img);}};
        img.src=image;
      }).catch(()=>{});
    }
    return ()=>{controller.abort();for(const img of previews)img.remove();};
  },[content,streaming,workspace?.id,workspace?.path]);
  const target=(element:Element):LinkTarget|undefined=>{const anchor=element.closest<HTMLAnchorElement>("a");if(!anchor||!host.current?.contains(anchor))return;return anchor.dataset.filePath?{kind:"file",path:anchor.dataset.filePath}:resolveLink(anchor.getAttribute("href")||"",folder);};
  const click=(e:React.MouseEvent<HTMLDivElement>)=>{if(e.button>1)return;
    const button=(e.target as Element).closest<HTMLButtonElement>("button");
    if(button){
      if(button.hasAttribute("data-wrap-code")){
        button.setAttribute("aria-pressed",String(button.getAttribute("aria-pressed")!=="true"));return;
      }
      const table=button.closest("[data-table]")?.querySelector("table");
      let value=button.closest("figure")?.querySelector("pre code")?.textContent;
      if(table){
        value=button.dataset.copyTable==="CSV"
          ?[...table.rows].map(row=>[...row.cells].map(cell=>'"'+cell.innerText.replaceAll('"','""')+'"').join(",")).join("\r\n")
          :tableMarkdown(text,[...host.current!.querySelectorAll("table")].indexOf(table));
        if(button.hasAttribute("data-expand-table")){setTablePreview(value);return;}
      }
      if(value!=null)void copyText(value).then(()=>{
        button.dataset.copied=t("已复制");
        setTimeout(()=>delete button.dataset.copied,1500);
      }).catch(useApp.getState().fail);
      return;
    }
    const resource=target(e.target as Element);if(!resource)return;e.preventDefault();if(textSelected())return;
    if(resource.kind==="web"&&(e.ctrlKey||e.metaKey||e.button===1))openExternal(resource.url);
    else openResource(resource,workspace);};
  return <><div ref={host} className={classes("markdown")} data-streaming={streaming||undefined} onClick={click} onAuxClick={click} onKeyDown={e=>{if(e.key===" "&&(e.target as Element).closest("[data-file-path]"))e.preventDefault();}} onKeyUp={e=>{if(e.key===" "&&(e.target as Element).closest("[data-file-path]")){e.preventDefault();(e.target as HTMLElement).click();}}} {...content}/>{(!content.dangerouslySetInnerHTML||content.dangerouslySetInnerHTML.__html.includes("<a "))&&<ResourceMenu host={host} resolve={event=>target(event.target as Element)} workspace={workspace}/>}
    {tablePreview&&<Dialog open onOpenChange={()=>setTablePreview(undefined)}><DialogContent className={css["table-preview"]}>
      <DialogTitle className={css["sr-only"]}>{t("表格预览")}</DialogTitle>
      <Markdown text={tablePreview} base={folder} sessionId={sessionId}/>
    </DialogContent></Dialog>}
  </>;
});

function classes(value: string) { return value.split(/\s+/).map(name=>css[name] || name).join(" "); }
type DisplayMessage=ChatMessage&{stopReason?:string};
function transcriptMessages(messages:DisplayMessage[],running:boolean) {
  const visible:DisplayMessage[]=[];let hideErrors=running;
  for(let i=messages.length-1;i>=0;i--){
    const message=messages[i];
    if(message.role==="system")continue;
    if(message.role==="user"||message.role==="compactionSummary")hideErrors=false;
    // Only the last attempt can show an error. Keep earlier partial output and tool calls.
    if(message.role==="assistant"){
      if(hideErrors&&!message.manuallyExcluded&&(message.errorMessage||!message.entryId)){
        if(typeof message.content==="string"?!message.content.trim():(message.content||[]).every(part=>part.type==="text"&&!part.text?.trim()))continue;
        if(message.errorMessage){visible.push({...message,errorMessage:undefined});continue;}
      }
      if(message.errorMessage||message.entryId&&(message.stopReason==="stop"||message.stopReason==="toolUse"))hideErrors=true;
    }
    visible.push(message);
  }
  return visible.reverse();
}
function useTranscript(rows:ChatMessage[]|undefined,running:boolean) {
  return useMemo(()=>{
    const messages=transcriptMessages(rows||[],running);
    const rounds:DisplayMessage[][]=[],calls=new Map<string,Content>(),results=new Map<string,ChatMessage>();
    for(const message of messages) {
      if(!rounds.length || message.role==="user" || message.role==="compactionSummary" || rounds.at(-1)![0].role==="compactionSummary") rounds.push([]);
      rounds.at(-1)!.push(message);
      if(message.role==="toolResult"&&message.toolCallId)results.set(message.toolCallId,message);
      if(Array.isArray(message.content))for(const part of message.content)if(part.type==="toolCall"&&part.id)calls.set(part.id,part);
    }
    return {messages,rounds,calls,results};
  },[rows,running]);
}
const relativeTime=(value:string)=>{const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(value))/60000));return minutes<1?t("刚刚"):minutes<60?t("{0}分钟", minutes):minutes<1440?t("{0}小时", Math.floor(minutes/60)):new Date(value).toLocaleDateString(document.documentElement.lang,{month:"numeric",day:"numeric"});};
const defaultRoleName = t("默认角色");
const modeName = (mode:AgentMode) => mode.id === "standard" || mode.id === "minimal" ? t(mode.name) : mode.name;
function AgentModeMenu({mode,onChange,disabled=false}:{mode:Mode;onChange:(value:Mode)=>void;disabled?:boolean}) {
  const modes = agentModes(useApp(s=>s.state?.preferences.modes));
  const name = modeName(modes.find(item=>item.id===mode) ?? modes[0]);
  return <Menu label={t("运行模式")} buttonProps={{disabled,title:disabled?t("等待当前运行结束后切换模式"):name}}
    trigger={<>{mode==="minimal"?<Zap size={15}/>:<Sparkles size={15}/>}<span>{name}</span><ChevronDown size={12}/></>}>
    {modes.map(item=><MenuItem key={item.id} title={modeName(item)} selected={mode===item.id} onClick={()=>{if(mode!==item.id)onChange(item.id);}}>
      <span className={css["workspace-option-name"]}>{modeName(item)}</span>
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

// A line can be split across syntax highlighting or inline Markdown elements.
function* searchRuns(root:Element,file:boolean) {
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let block:Element|null=null,nodes:Text[]=[];
  for(let node=walker.nextNode();node;node=walker.nextNode()){
    const parent=node.parentElement!;
    // Reading a skipped turn's geometry would force the browser to lay it out.
    if(!parent.classList.contains(css["turn-placeholder"])&&!parent.getClientRects().length&&!parent.closest("details[data-more-files] button"))continue;
    const line=file?parent.closest(`.${css["code-text"]},p,li,td,th,h1,h2,h3,h4,h5,h6`):null;
    if(nodes.length&&(!line||line!==block)){yield nodes;nodes=[];}
    block=line;nodes.push(node as Text);
  }
  if(nodes.length)yield nodes;
}

function FindBar({inspector,viewer}:{inspector?:RefObject<HTMLElement>;viewer?:PDFViewer|WordViewer}) {
  const pdf=viewer&&"eventBus" in viewer?viewer.eventBus:undefined;
  const input=useRef<HTMLInputElement>(null),previous=useRef<HTMLElement|null>(null);
  const pending=useRef<MutationObserver>();
  const [open,setOpen]=useState(false),[position,setPosition]=useState<number[]>();
  const preview=()=>{
    const panel=inspector?.current?.querySelector(`.${css["file-content"]}`);
    return panel?.querySelector(`.${css["pdf-pages"]},.${css["excel-grid"]},.de-scroll`)??panel;
  };
  function search(step=0,restore?:number){
    pending.current?.disconnect();
    const query=input.current?.value;
    CSS.highlights.delete("find-match");CSS.highlights.delete("find-current");
    if(!query){setPosition(undefined);pdf?.dispatch("findbarclose",{});return;}
    if(pdf){
      pdf.dispatch("find",{query,type:step?"again":"",findPrevious:step<0,highlightAll:true});
      return;
    }
    const [current,total]=position??[0,0];
    const target=restore??(step&&total?(current+step+total)%total:Infinity);
    const pattern=new RegExp(RegExp.escape(query),"giu"),hits=new Highlight();
    const range=(nodes:Text[],start:number)=>{
      const r=new Range();
      let i=0;
      while(start>=nodes[i].length)start-=nodes[i++].length;
      r.setStart(nodes[i],start);
      let end=start+query.length;
      while(end>nodes[i].length)end-=nodes[i++].length;
      r.setEnd(nodes[i],end);
      return r;
    };
    let count=0,selected:Text[]|undefined,offset=0;
    for(const root of inspector?[preview()]:document.querySelectorAll(`.${css.messages}`)){
      if(!root?.getClientRects().length)continue;
      for(const nodes of searchRuns(root,!!inspector)){
        const text=nodes.length===1?nodes[0].data:nodes.map(n=>n.data).join("");
        for(const m of text.matchAll(pattern)){
          if(count<=target){selected=nodes;offset=m.index;}
          // Keep counting dense matches without allocating a DOM range for each one.
          if(count++<500)hits.add(range(nodes,m.index));
        }
      }
    }
    setPosition([count?Math.min(target,count-1):0,count]);
    if(!selected)return;
    const hit=range(selected,offset);
    const parent=hit.startContainer.parentElement!;
    const more=parent.closest("button")?.closest<HTMLDetailsElement>("details[data-more-files]");
    if(more)more.open=true;
    CSS.highlights.set("find-match",hits);
    CSS.highlights.set("find-current",new Highlight(hit));
    // Scrolling a skipped turn into view replaces its text node with rendered Markdown.
    if(restore===undefined&&parent.classList.contains(css["turn-placeholder"])){
      pending.current=new MutationObserver(()=>search(0,Math.min(target,count-1)));
      pending.current.observe(parent.parentElement!,{childList:true});
    }
    for(let el=hit.startContainer.parentElement;el;el=el.parentElement){
      if(el.scrollHeight<=el.clientHeight&&el.scrollWidth<=el.clientWidth)continue;
      const r=hit.getBoundingClientRect(),box=el.getBoundingClientRect();
      if(r.top<box.top||r.bottom>box.bottom)el.scrollTop+=r.top-box.top-el.clientHeight/2;
      if(r.left<box.left||r.right>box.right)el.scrollLeft+=r.left-box.left-el.clientWidth/2;
    }
  }
  function close(restore=true){
    setOpen(false);setPosition(undefined);
    if(restore)previous.current?.focus({preventScroll:true});
  }
  useLayoutEffect(()=>{
    const inside=(target:EventTarget|null)=>target instanceof Element&&target.closest(`.${css.inspector}`);
    const key=(e:KeyboardEvent)=>{
      if(e.isComposing||e.defaultPrevented||inside(e.target)!==(inspector?.current??null))return;
      const shortcut=(e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase();
      if(shortcut==="a"&&inspector){
        const target=e.target as HTMLElement;
        if(target.isContentEditable||target.closest("input,textarea,select"))return;
        const root=preview();
        e.preventDefault();e.stopPropagation();
        if(root)window.getSelection()?.selectAllChildren(root);
      }else if(shortcut==="f"){
        // Word virtualizes pages. Its own find bar searches the full document.
        const docx=inspector?.current?.querySelector(".de-scroll:has(> .de-pages)");
        if(docx){
          const field=docx.parentElement?.querySelector<HTMLInputElement>(".de-find input");
          if(!field&&docx.contains(e.target as Node))return;
          e.preventDefault();e.stopPropagation();
          if(field){field.focus();field.select();}
          else docx.dispatchEvent(new KeyboardEvent("keydown",e));
          return;
        }
        e.preventDefault();e.stopPropagation();
        if(!input.current)previous.current=document.activeElement as HTMLElement;
        setOpen(true);input.current?.focus();input.current?.select();
      }else if(e.key==="Escape"){
        if(input.current){e.preventDefault();e.stopPropagation();close();}
        else if(inspector&&(e.target as Element).closest(".de-find"))inspector.current?.focus({preventScroll:true});
      }
    };
    const leave=(e:Event)=>{if(input.current&&inside(e.target)!==(inspector?.current??null))close(false);};
    window.addEventListener("keydown",key,true);
    window.addEventListener("pointerdown",leave,true);
    window.addEventListener("focusin",leave,true);
    return ()=>{
      window.removeEventListener("keydown",key,true);
      window.removeEventListener("pointerdown",leave,true);
      window.removeEventListener("focusin",leave,true);
    };
  },[inspector]);
  useEffect(()=>{
    if(!viewer)return;
    // Word and PDF mount only nearby pages. Keep partial selections native.
    let copying=false;
    const copy=(e:ClipboardEvent)=>{
      const selection=window.getSelection();
      if(copying||selection?.isCollapsed||selection?.anchorNode!==viewer.container||selection.focusNode!==viewer.container)return;
      e.preventDefault();e.stopImmediatePropagation();
      copying=true;
      void viewer.getAllText().then(text=>{if(text&&viewer.container.isConnected)return copyText(text);})
        .catch(useApp.getState().fail).finally(()=>{copying=false;});
    };
    document.addEventListener("copy",copy,true);
    return ()=>document.removeEventListener("copy",copy,true);
  },[viewer]);
  useLayoutEffect(()=>{
    if(!open)return;
    const update=({matchesCount:{current,total}}:{matchesCount:{current:number;total:number}})=>{
      if(input.current?.value)setPosition([current-1,total]);
    };
    pdf?.on("updatefindmatchescount",update);
    pdf?.on("updatefindcontrolstate",update);
    return ()=>{
      pdf?.off("updatefindmatchescount",update);
      pdf?.off("updatefindcontrolstate",update);
      pdf?.dispatch("findbarclose",{});
      pending.current?.disconnect();CSS.highlights.delete("find-match");CSS.highlights.delete("find-current");
    };
  },[open,pdf]);
  if(!open)return null;
  const label=inspector?t("搜索当前文件"):t("搜索正文");
  return <div role="search" aria-label={label} className={css.findBar} onKeyDown={e=>{
    if(e.key==="Enter"&&!e.nativeEvent.isComposing&&e.target===input.current){e.preventDefault();search(e.shiftKey?-1:1);}
  }}>
    <Input autoFocus ref={input} aria-label={label} placeholder={label} onChange={()=>search()}/>
    <span role="status">{position&&`${position[1]?position[0]+1:0} / ${position[1]}`}</span>
    <IconButton icon={ChevronDown} style={{transform:"rotate(180deg)"}} label={t("上一个匹配项")} onClick={()=>search(-1)}/>
    <IconButton icon={ChevronDown} label={t("下一个匹配项")} onClick={()=>search(1)}/>
    <IconButton icon={X} label={t("关闭搜索")} onClick={()=>close()}/>
  </div>;
}

export default function App() {
  const app=useApp(({snapshot,history,subagentSnapshot,traces,submissions,...shell})=>shell);const [settings,setSettings]=useState(()=>sessionStorage.getItem("pi-desk.language-settings")==="open");const [settingsTab,setSettingsTab]=useState("appearance");const [workspaceDialog,setWorkspaceDialog]=useState<{defaultPath:string;editing?:Workspace}>();const [agentDialog,setAgentDialog]=useState<Workspace>();const [schedules,setSchedules]=useState(false);
  const [renaming,setRenaming]=useState<SessionRecord>();const [renameTitle,setRenameTitle]=useState("");const [renamePending,setRenamePending]=useState(false);const [renameError,setRenameError]=useState("");
  const [removing,setRemoving]=useState<SessionRecord>();const [removePending,setRemovePending]=useState(false);const [removeError,setRemoveError]=useState("");
  const [workspaceAction,setWorkspaceAction]=useState<{id:string;kind:"rename"|"delete"|"info"}>();const [workspaceName,setWorkspaceName]=useState("");const [workspacePending,setWorkspacePending]=useState("");const [workspaceError,setWorkspaceError]=useState("");const [sshInfo,setSshInfo]=useState<{hostname:string;user:string;port:number;fingerprint:string;hostFingerprints:string[];hostChanged:boolean}>();
  const [fileRequest,setFileRequest]=useState<FileRequest>();
  const [navOpen,setNavOpen]=useState(false);const [collapsed,setCollapsed]=useState(()=>localStorage.getItem("pi-desk.nav-collapsed")==="true");const [search,setSearch]=useState("");const [showSearch,setShowSearch]=useState(false);
  const [group,setGroup]=useState(()=>localStorage.getItem("pi-desk.dsh.group")==="flat"?"flat":"workspace");
  const [archiveFilter,setArchiveFilter]=useState(()=>{const value=localStorage.getItem("pi-desk.dsh.archive");return value==="all"||value==="only"?value:"hide";});
  const [expandedWorkspaces,setExpandedWorkspaces]=useState<string[]>(()=>{try{const saved=JSON.parse(localStorage.getItem("pi-desk.expanded-workspaces")||"[]");return Array.isArray(saved)?saved.filter(id=>typeof id==="string"):[];}catch{return [];}});const [pinnedCollapsed,setPinnedCollapsed]=useState(()=>localStorage.getItem("pi-desk.pinned-collapsed")==="true");const [workspacesCollapsed,setWorkspacesCollapsed]=useState(()=>localStorage.getItem("pi-desk.workspaces-collapsed")==="true");
  const [sessionLimits,setSessionLimits]=useState<Record<string,number>>({});
  const [questionTarget, setQuestionTarget] = useState<{ id: string; focusAnswer?:boolean }>();
  const [sidebarWidth,setSidebarWidth]=useState(()=>Number(localStorage.getItem("pi-desk.sidebar-width"))||260);const [viewport,setViewport]=useState(innerWidth);
  const sidebar=useRef<HTMLElement>(null),lastCollapsed=useRef(collapsed),drawer=viewport<=800&&navOpen;
  const closeSidebar=()=>{if(viewport>800)setCollapsed(true);setNavOpen(false);};
  useLayoutEffect(()=>{
    if(sidebar.current)sidebar.current.inert=viewport<=800?!navOpen:collapsed;
    if(viewport>800&&lastCollapsed.current!==collapsed){
      const target=collapsed?document.getElementById("sidebar-toggle"):sidebar.current?.querySelector("button");
      target?.focus({preventScroll:true});
    }
    lastCollapsed.current=collapsed;
  },[viewport,navOpen,collapsed]);
  useModalLayer(sidebar,drawer);
  const [inspector,setInspector]=useState(()=>matchMedia("(min-width: 1100px)").matches&&localStorage.getItem("pi-desk.inspector")==="true");const [wide,setWide]=useState(matchMedia("(min-width: 1100px)").matches);const [panelWidth,setPanelWidth]=useState(()=>Number(localStorage.getItem("pi-desk.inspector-width"))||440);const [panelFull,setPanelFull]=useState(false);
  const active=app.state?.sessions.find(r=>r.id===app.activeId);const workspace=app.state?.workspaces.find(w=>w.id===(active?.workspaceId||app.workspaceId));
  const actionWorkspace=app.state?.workspaces.find(w=>w.id===workspaceAction?.id);
  const remote=workspaceAction?.kind==="info"?actionWorkspace?.remote:undefined;
  const reviewSsh=remote&&!remote.connected&&sshInfo&&remote.configFingerprint&&remote.configFingerprint!==sshInfo.fingerprint;
  useEffect(()=>{setSshInfo(undefined);setWorkspaceError("");if(workspaceAction?.kind!=="info")return;const controller=new AbortController();void api<NonNullable<typeof sshInfo>>(`/workspaces/${workspaceAction.id}/ssh-info`,undefined,"GET",controller.signal).then(setSshInfo).catch(e=>{if(!controller.signal.aborted)setWorkspaceError(e.message);});return()=>controller.abort();},[workspaceAction]);
  useEffect(connect,[]);
  useEffect(()=>{
    const refresh=()=>loadApplications();
    refresh();window.addEventListener("focus",refresh);
    return()=>window.removeEventListener("focus",refresh);
  },[]);
  useEffect(()=>{sessionStorage.removeItem("pi-desk.language-settings");return window.piDeskWindows?.onSelect(id=>{useApp.getState().setPage("workbench");void useApp.getState().select(id);});},[]);
  useEffect(()=>{if(app.state&&!app.activeId)void app.loadModels().catch(()=>{});},[Boolean(app.state),app.workspaceId,app.activeId]);
  useEffect(()=>{localStorage.setItem("pi-desk.nav-collapsed",String(collapsed));localStorage.setItem("pi-desk.pinned-collapsed",String(pinnedCollapsed));localStorage.setItem("pi-desk.workspaces-collapsed",String(workspacesCollapsed));},[collapsed,pinnedCollapsed,workspacesCollapsed]);
  useEffect(()=>{localStorage.setItem("pi-desk.expanded-workspaces",JSON.stringify(expandedWorkspaces));},[expandedWorkspaces]);
  useEffect(()=>{const read=()=>{if(app.page!=="tasks"&&active?.unread&&document.visibilityState==="visible")void api(`/sessions/${active.id}/read`,{}).catch(app.fail);};read();document.addEventListener("visibilitychange",read);return()=>document.removeEventListener("visibilitychange",read);},[active?.id,active?.unread,app.page]);
  useLayoutEffect(()=>{const size=Math.max(12,Math.min(18,Number(localStorage.getItem("pi-desk.font-size"))||14));document.body.style.setProperty("--ui-font-scale",String(size/14));document.body.style.setProperty("--dsh-content-font-size",size+"px");document.body.style.setProperty("--dsh-content-font-delta",size-14+"px");applyTextFont(readTextFont());},[]);
  useEffect(()=>{const change=()=>{setWide(innerWidth>=1100);setViewport(innerWidth);};window.addEventListener("resize",change);return()=>window.removeEventListener("resize",change);},[]);
  useEffect(()=>{const q=matchMedia("(prefers-color-scheme: dark)");const apply=()=>{const dark=app.state?.preferences.theme==="dark"||app.state?.preferences.theme==="system"&&q.matches;document.documentElement.classList.toggle("dark",dark);document.body.toggleAttribute("data-ds-dark-theme",dark);document.body.dataset.codeTheme=dark?app.code.darkTheme:app.code.lightTheme;};apply();q.addEventListener("change",apply);return()=>q.removeEventListener("change",apply);},[app.state?.preferences.theme,app.code.lightTheme,app.code.darkTheme]);
  useEffect(()=>{const files=(e:Event)=>{useApp.setState({subagentId:"",subagentSnapshot:undefined,browserRequest:undefined,followBrowser:useApp.getState().agentTab?false:undefined});const detail=(e as CustomEvent<FileRequest>).detail;setFileRequest({workspaceId:workspace?.id||"",path:detail?.path||"",diff:detail?.diff});setInspector(true);};window.addEventListener("pi-request-files",files);window.addEventListener("pi-open-files",files);return()=>{window.removeEventListener("pi-request-files",files);window.removeEventListener("pi-open-files",files);};},[workspace?.id]);
  useEffect(()=>{document.body.dataset.codeLines=String(app.code.lineNumbers);document.body.dataset.codeWrap=String(app.code.wrap);document.body.style.setProperty("--code-font-size",app.code.fontSize+"px");},[app.code]);
  useEffect(()=>{if(app.subagentId){setInspector(true);setPanelFull(false);}},[app.subagentId]);
  useEffect(()=>{if(app.browserRequest&&app.state?.preferences.pluginOverrides?.["builtin:browser"]!==false){setFileRequest(undefined);useApp.setState({subagentId:"",subagentSnapshot:undefined});setInspector(true);}},[app.browserRequest]);
  const closeInspector=()=>{resourceSelection++;setInspector(false);setPanelFull(false);setFileRequest(undefined);useApp.setState({subagentId:"",subagentSnapshot:undefined,browserRequest:undefined,followBrowser:useApp.getState().agentTab?false:undefined});};
  const expandWorkspace=(id:string)=>setExpandedWorkspaces(ids=>ids.includes(id)?ids:[...ids,id]);
  const openWorkspaceDialog=()=>api<string>("/workspaces/default-path").then(defaultPath=>setWorkspaceDialog({defaultPath})).catch(app.fail);
  const createSession=async(target=workspace)=>{try{if(!target||target.hidden){await openWorkspaceDialog();return;}const r=await api<SessionRecord>("/sessions",{workspaceId:target.id});expandWorkspace(target.id);app.setPage("workbench");await app.select(r.id);setNavOpen(false);return r;}catch(e){app.fail(e);}};
  const openSettings=(tab="appearance")=>{setSettingsTab(tab);setSettings(true);setNavOpen(false);};
  const rename=(record:SessionRecord)=>{setRenaming(record);setRenameTitle(record.title);setRenameError("");};
  useEffect(()=>{const handler=()=>{if(active)rename(active);};window.addEventListener("pi-session-title",handler);return()=>window.removeEventListener("pi-session-title",handler);},[active?.id,active?.title]);
  const saveName=async()=>{if(!renaming||!renameTitle.trim())return;setRenamePending(true);setRenameError("");try{await api(`/sessions/${renaming.id}`,{title:renameTitle.trim()},"PATCH");setRenaming(undefined);}catch(e){setRenameError((e as Error).message);}finally{setRenamePending(false);}};
  const removeSession=async()=>{if(!removing||removePending)return;setRemovePending(true);setRemoveError("");try{await api(`/sessions/${removing.id}?children=1`,undefined,"DELETE");await app.refresh();setRemoving(undefined);}catch(e){setRemoveError((e as Error).message);}finally{setRemovePending(false);}};
  const openWorkspaceAction=(w:Workspace,kind:"rename"|"delete"|"info")=>{setWorkspaceName(w.name);setWorkspaceError("");setWorkspaceAction({id:w.id,kind});};
  const saveWorkspace=async()=>{if(!actionWorkspace||!workspaceAction||workspacePending)return;setWorkspacePending(actionWorkspace.id);setWorkspaceError("");try{await api(`/workspaces/${actionWorkspace.id}${workspaceAction.kind==="delete"?"/remove":""}`,workspaceAction.kind==="rename"?{name:workspaceName.trim()}:{},workspaceAction.kind==="rename"?"PATCH":"POST");await app.refresh();setWorkspaceAction(undefined);}catch(e){setWorkspaceError((e as Error).message);}finally{setWorkspacePending("");}};
  const toggleSsh=async(w:Workspace,reviewedFingerprint?:string)=>{
    setWorkspacePending(w.id);setWorkspaceError("");
    try{
      await api(`/workspaces/${w.id}/${w.remote?.connected?"disconnect":"reconnect"}`,{reviewedFingerprint});
      await app.refresh();
      if(reviewedFingerprint)setWorkspaceAction(undefined);
    }catch(e){
      const message=(e as Error).message;
      if(reviewedFingerprint)setWorkspaceError(message);
      else if(message===t("SSH 主机身份或连接配置已改变，请核对配置")||message===t("SSH 主机指纹与原记录不符，已阻止连接"))openWorkspaceAction(w,"info");
      else app.fail(e);
    }finally{setWorkspacePending("");}
  };
  const patchSession=(record:SessionRecord,data:Record<string,unknown>)=>void api(`/sessions/${record.id}`,data,"PATCH").catch(app.fail);
  const select=async(id:string)=>{setNavOpen(false);app.setPage("workbench");await app.select(id);};
  const {pendingQuestions,rootSessions,taskWorkspaces,questions,tasks,attention}=taskData(app.state,app.requests);
  const openQuestion = (id: string, sessionId: string,focusAnswer=false) => {
    setNavOpen(false);
    if (app.subagentId || (!wide || panelFull) && inspector) closeInspector();
    app.setPage("workbench");
    setQuestionTarget({id,focusAnswer});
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
  const [includeBody,setIncludeBody]=useState(false);
  const closeSearch=()=>{setSearch("");setIncludeBody(false);setShowSearch(false);};
  const [searchResult,setSearchResult]=useState<{query:string;ids?:string[];error?:string}>();
  useEffect(()=>{
    if(!includeBody||!query){setSearchResult(undefined);return;}
    const controller=new AbortController(),timer=setTimeout(()=>{void api<string[]>(`/sessions?search=${encodeURIComponent(query)}`,undefined,"GET",controller.signal).then(ids=>{if(!controller.signal.aborted)setSearchResult({query,ids});}).catch(error=>{if(!controller.signal.aborted)setSearchResult({query,error:error.message});});},300);
    return()=>{clearTimeout(timer);controller.abort();};
  },[query,includeBody]);
  const matchesArchive=(archived?:boolean)=>archiveFilter==="all"||Boolean(archived)===(archiveFilter==="only");
  const inTasks=app.page==="tasks";
  const sessions=rootSessions.filter(r=>matchesArchive(r.archived)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  useEffect(()=>{
    const shortcut=(event:KeyboardEvent)=>{
      if(!event.ctrlKey||!event.altKey||event.shiftKey||event.metaKey||event.repeat||event.isComposing||event.defaultPrevented||event.getModifierState("AltGraph")||document.querySelector('[aria-modal="true"],[role="menu"]'))return;
      if(event.code==="KeyA"&&pendingQuestions.length){
        const current=pendingQuestions.findIndex(q=>q.root.id===app.activeId&&(!questionTarget||q.request.id===questionTarget.id));
        const next=pendingQuestions[(current+1)%pendingQuestions.length];
        event.preventDefault();openQuestion(next.request.id,next.root.id,true);
      }else if(/^Digit[1-6]$/.test(event.code)){
        const next=sessions[Number(event.code.slice(-1))-1];
        if(next){event.preventDefault();void select(next.id);}
      }
    };
    window.addEventListener("keydown",shortcut);return ()=>window.removeEventListener("keydown",shortcut);
  });
  const terms=query.split(/\s+/),matchesNames=(...names:string[])=>{const text=names.map(name=>name.toLowerCase());return terms.every(term=>text.some(name=>name.includes(term)));};
  const matchingIds=new Set(sessions.map(r=>r.workspaceId));
  const workspacesWithSessions=new Set(rootSessions.map(r=>r.workspaceId));
  const listedWorkspaces=(app.state?.workspaces||[]).filter(w=>!w.hidden&&(workspacesWithSessions.has(w.id)?matchingIds.has(w.id):matchesArchive(w.archived)));
  const workspaceNames=new Map(listedWorkspaces.map(w=>[w.id,w.name]));
  const matchingWorkspaces=query?listedWorkspaces.filter(w=>matchesNames(w.name)):[];
  const nameMatches=query?sessions.filter(r=>matchesNames(workspaceNames.get(r.workspaceId)||"",r.title)):[];
  const result=includeBody&&searchResult?.query===query?searchResult:undefined;
  const searchingBody=includeBody&&!!query&&!result;
  const bodyIds=new Set(result?.ids),nameIds=new Set(nameMatches.map(r=>r.id));
  const bodyMatches=result?.ids?sessions.filter(r=>bodyIds.has(r.id)&&!nameIds.has(r.id)):[];
  const showWorkspace=(id:string,initialSessionId?:string)=>{
    closeSearch();setWorkspacesCollapsed(false);expandWorkspace(id);setNavOpen(false);
    if(initialSessionId){
      if(archiveFilter==="only")preference("archive","hide",setArchiveFilter);
      void select(initialSessionId);
    } else openWorkspace(id);
  };
  const pinned=sessions.filter(r=>r.pinned);const unpinned=sessions.filter(r=>!r.pinned);
  const missed=app.state?.schedules?.filter(task=>task.missedSlot).length;
  const row=(r:SessionRecord):ReactNode=><div key={r.id} className={classes(`session-row ${!inTasks&&r.id===app.activeId?"selected":""}`)}><button className={css["session-open"]} title={r.title} aria-current={!inTasks&&r.id===app.activeId?"page":undefined} onClick={()=>void select(r.id)}>{r.status==="running"&&<LoaderCircle size={12} className={css.spin}/>}<span>{r.title}</span>{r.outcome==="interrupted"&&<strong className={css["pending-label"]}>{t("已中断")}</strong>}{questions.has(r.id)&&<strong className={css["pending-label"]}>{t("待回复")}</strong>}{r.unread&&<span className={css["unread-dot"]} role="img" aria-label={t("未读")}/>}{r.pinned&&<Pin size={12} className={css["session-pin"]}/>}<small>{relativeTime(r.updatedAt)}</small></button><Menu contextMenu label={t("更多操作：{0}", r.title)} className={css["session-more"]} trigger={<MoreHorizontal size={16}/>}>
    <MenuItem onClick={()=>patchSession(r,{pinned:!r.pinned})}><Pin size={16}/>{r.pinned?t("取消置顶"):t("置顶会话")}</MenuItem>
    <MenuItem onClick={()=>rename(r)}><Edit size={16}/>{t("重命名")}</MenuItem>
    <MenuItem disabled={!r.sessionPath} onClick={()=>void api<SessionRecord>(`/sessions/${r.id}/fork`,{}).then(fork=>select(fork.id)).catch(app.fail)}><GitFork size={16}/>{t("分叉会话")}</MenuItem>
    <MenuSeparator/><MenuItem onClick={()=>void copyText(r.id).catch(app.fail)}><Copy size={16}/>{t("复制 Session ID")}</MenuItem>
    <MenuItem disabled={!r.sessionPath} title={!r.sessionPath?t("此会话还没有可导出的记录"):undefined} onClick={()=>{
      const link=document.createElement("a");
      link.href=base+`/api/sessions/${encodeURIComponent(r.id)}/export`;
      link.download="";
      link.click();
    }}><Download size={16}/>{t("导出会话")}</MenuItem>
    <MenuItem disabled={!r.sessionPath} title={!r.sessionPath?t("此会话还没有可分享的记录"):undefined} onClick={()=>void shareSession(r).catch(app.fail)}><Copy size={16}/>{t("分享会话")}</MenuItem>
    <MenuItem title={app.state?.workspaces.find(w=>w.id===r.workspaceId)?.remote?t("SSH 工作区请使用右侧文件面板"):undefined} disabled={!app.state?.workspaces.find(w=>w.id===r.workspaceId)||Boolean(app.state?.workspaces.find(w=>w.id===r.workspaceId)?.remote)} onClick={()=>void api(`/workspaces/${r.workspaceId}/open`,{applicationId:"file-manager",sessionId:r.id}).catch(app.fail)}><FolderOpen size={16}/>{t("在文件夹显示")}</MenuItem>
    <MenuSeparator/><MenuItem disabled={r.status==="running"} onClick={()=>patchSession(r,{archived:!r.archived})}>{r.archived?<ArchiveOff size={16}/>:<Archive size={16}/>} {r.archived?t("恢复会话"):t("归档会话")}</MenuItem>
    <MenuItem style={{color:"var(--dsw-alias-state-error-primary)"}} disabled={r.status==="running"} title={r.status==="running"?t("请先停止此会话中的任务"):undefined} onClick={()=>{setRemoving(r);setRemoveError("");}}><Trash2 size={16}/>{t("删除会话")}</MenuItem>
  </Menu></div>;
  const sidebarMax=Math.max(200,Math.min(440,viewport-320-separatorWidth-(inspector&&wide&&!panelFull?280+separatorWidth:0)));
  const leftWidth=Math.max(200,Math.min(sidebarMax,sidebarWidth));
  const panelMax=Math.max(280,viewport-(collapsed?0:leftWidth+separatorWidth)-320-separatorWidth);
  const rightWidth=Math.max(280,Math.min(panelMax,panelWidth));
  useEffect(()=>localStorage.setItem("pi-desk.sidebar-width",String(sidebarWidth)),[sidebarWidth]);
  useEffect(()=>localStorage.setItem("pi-desk.inspector-width",String(panelWidth)),[panelWidth]);
  useEffect(()=>localStorage.setItem("pi-desk.inspector",String(inspector)),[inspector]);
  const sidebarToggle=<IconButton icon={LayoutPanelLeft} label={t("展开侧边栏")} id="sidebar-toggle" aria-controls="session-sidebar" aria-expanded={viewport<=800?navOpen:!collapsed} className={css["nav-toggle"]} onClick={()=>{setCollapsed(false);setNavOpen(viewport<=800&&!navOpen);}}/>;
  return <div className={classes(`app-shell ${collapsed?"nav-collapsed":""} ${navOpen?"nav-open":""}`)} style={{"--sidebar-width":leftWidth+"px","--separator-width":separatorWidth+"px"} as React.CSSProperties}>
    {window.piDeskChooseDirectory&&<FindBar/>}
    {viewport<=800&&<div aria-hidden className={css["sidebar-backdrop"]} onMouseDown={e=>e.preventDefault()}/>}
    <aside id="session-sidebar" ref={sidebar} role={drawer?"dialog":undefined} aria-modal={drawer||undefined} className={css.sidebar} aria-label={t("会话导航")}><div className={css.brand}><img src={brandLogo} alt="" width={32} height={32}/><strong>Pi Desk</strong><IconButton icon={LayoutPanelLeft} label={t("收起侧边栏")} onClick={closeSidebar} onKeyDown={e=>{if(!drawer&&e.key==="Escape"){e.preventDefault();closeSidebar();}}}/></div>
    <nav className={css["global-nav"]} aria-label={t("应用")}><button onClick={()=>void createSession()}><MessageSquare size={18}/>{t("新建任务")}</button>
      <button aria-current={inTasks?"page":undefined} onClick={()=>{setNavOpen(false);app.setPage("tasks");}}><List size={18}/>{t("任务中心")}{attention.size>0&&<Badge>{attention.size}</Badge>}</button>
      <button onClick={()=>setSchedules(true)}><Clock size={18}/>{t("定时任务")}{!!missed&&<Badge>{missed}</Badge>}</button></nav>
    <div className={css["session-list"]}>
      {pendingQuestions.length > 0 && <section className={css["pending-questions"]} aria-label={t("待回复")}>
        <div className={css["workspace-heading"]}><span>{t("待回复 ·")} {pendingQuestions.length}</span></div>
        {pendingQuestions.map(({request,owner,root}) => <button type="button" key={request.id} title="Ctrl+Alt+A" aria-keyshortcuts="Control+Alt+A" onClick={()=>openQuestion(request.id,root.id)}>
          <MessageSquare size={15} aria-hidden="true"/><span><strong>{request.title}</strong><small>{root.title}{owner !== root && ` · ${owner.title}`}</small></span><ChevronRight size={14} aria-hidden="true"/>
        </button>)}
      </section>}
      {!query&&pinned.length>0&&<section className={css["pinned-section"]} aria-label={t("置顶会话")}><div className={css["workspace-heading"]}><button className={css["section-toggle"]} aria-expanded={!pinnedCollapsed} aria-controls="pinned-sessions" onClick={()=>setPinnedCollapsed(!pinnedCollapsed)}>{t("置顶")}{pinnedCollapsed?<ChevronRight size={14}/>:<ChevronDown size={14}/>}</button></div><div id="pinned-sessions" hidden={pinnedCollapsed}>{pinned.map(r=>row(r))}</div></section>}
      <section aria-label={t("工作区会话")}>
    <div className={css["workspace-heading"]}><button className={css["section-toggle"]} disabled={Boolean(query)} aria-expanded={!workspacesCollapsed||Boolean(query)} aria-controls="workspace-sessions" onClick={()=>setWorkspacesCollapsed(!workspacesCollapsed)}>{query?t("搜索结果"):t("工作区")}{!query&&(workspacesCollapsed?<ChevronRight size={14}/>:<ChevronDown size={14}/>)}</button><IconButton icon={Search} label={t("搜索会话")} aria-expanded={showSearch} aria-controls="session-search" onClick={()=>{setShowSearch(true);requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('[data-session-search]')?.focus());}}/><Menu label={t("视图选项")} trigger={<Sliders size={16}/>}><MenuLabel>{t("分组方式")}</MenuLabel>{[["workspace",Folder,t("按工作区")],["flat",List,t("单列表")]].map(([key,Icon,label])=>{const I=Icon as IconComponent;return <MenuItem key={String(key)} selected={group===key} onClick={()=>preference("group",String(key),setGroup)}><I size={18}/>{String(label)}</MenuItem>;})}<MenuSeparator/><MenuLabel>{t("筛选会话")}</MenuLabel>{[["hide",ArchiveOff,t("隐藏已归档")],["all",MessageSquare,t("全部对话（显示已归档）")],["only",Archive,t("仅显示已归档")]].map(([key,Icon,label])=>{const I=Icon as IconComponent;return <MenuItem key={String(key)} selected={archiveFilter===key} onClick={()=>preference("archive",String(key),setArchiveFilter)}><I size={18}/>{String(label)}</MenuItem>;})}</Menu><IconButton icon={FolderAdd} label={t("添加工作区")} onClick={openWorkspaceDialog}/></div>
    {showSearch&&<div id="session-search">
      <div className={css["session-search"]}><Search size={14}/><input data-session-search aria-label={t("搜索会话")} placeholder={t("搜索会话名称、工作区")} maxLength={1000} value={search} onChange={e=>setSearch(e.target.value)}/><IconButton icon={X} label={t("关闭搜索")} onClick={closeSearch}/></div>
      <label className={css["search-body"]}><input type="checkbox" checked={includeBody} onChange={e=>setIncludeBody(e.target.checked)}/>{t("同时搜索正文")}
        {searchingBody&&<LoaderCircle size={14} className={css.spin} role="status" aria-hidden={false} aria-label={t("正在搜索正文…")}/>}
      </label>
    </div>}
    <div id="workspace-sessions" hidden={workspacesCollapsed&&!query}>{query?<>
      {matchingWorkspaces.map(w=><div key={w.id} className={css["workspace-group-row"]}><button type="button" className={css["workspace-row"]} aria-label={t("打开工作区 {0}", w.name)} onClick={()=>showWorkspace(w.id)}><Folder size={18}/><span>{w.name}</span></button></div>)}
      {nameMatches.map(row)}
      {bodyMatches.length>0&&<><div className={css["body-heading"]}>{t("正文匹配")}</div>{bodyMatches.map(row)}</>}
      {result?.error?<p className={css["sidebar-empty"]} role="alert">{result.error}</p>:!searchingBody&&!matchingWorkspaces.length&&!nameMatches.length&&!bodyMatches.length&&<p className={css["sidebar-empty"]}>{t("没有匹配的工作区或会话。")}</p>}
    </>:group==="flat"?unpinned.map(r=>row(r)):<>{listedWorkspaces.map(w=>{const workspaceSessions=unpinned.filter(r=>r.workspaceId===w.id),limit=sessionLimits[w.id]||10,expanded=expandedWorkspaces.includes(w.id);const running=app.state?.sessions.some(r=>r.workspaceId===w.id&&r.status==="running")||app.state?.schedules?.some(task=>task.workspaceId===w.id&&task.lastStatus==="running");return <section key={w.id}><div className={classes(`workspace-group-row ${w.id===workspace?.id?"active":""}`)}><button className={classes(`workspace-row ${!app.activeId&&w.id===workspace?.id?"active":""}`)} title={w.remote?`${w.remote.target}:${w.path}`:w.path} aria-label={t("{0}工作区 {1}", expanded?t("折叠"):t("展开"), w.name)} aria-expanded={expanded} onClick={()=>setExpandedWorkspaces(ids=>ids.includes(w.id)?ids.filter(id=>id!==w.id):[...ids,w.id])}>{expanded?<FolderOpen size={18}/>:<Folder size={18}/>}<span>{w.name}</span>{w.pinned&&<Pin size={12} role="img" aria-hidden={false} aria-label={t("已置顶")}/>}</button>{w.remote&&(workspacePending===w.id?<span role="status" aria-label={t("SSH 正在处理")}><LoaderCircle size={14} className={css.spin}/></span>:<span role="img" aria-label={`SSH ${w.remote.connected?t("已连接"):t("已断开")}`} title={`SSH ${w.remote.connected?t("已连接"):t("已断开")}`} className={classes(`workspace-status ${w.remote.connected?"connected":"disconnected"}`)}/>)}<Menu contextMenu label={t("工作区操作：{0}", w.name)} className={css["workspace-more"]} trigger={<MoreHorizontal size={16}/>} buttonProps={{disabled:Boolean(workspacePending)}}><MenuItem onClick={()=>void api(`/workspaces/${w.id}`,{pinned:!w.pinned},"PATCH").catch(app.fail)}><Pin size={16}/>{w.pinned?t("取消置顶"):t("置顶工作区")}</MenuItem><MenuItem onClick={()=>setAgentDialog(w)}><Settings2 size={16}/>{t("Agent 配置")}</MenuItem>{w.remote&&<><MenuItem disabled={Boolean(running&&w.remote.connected)} title={running&&w.remote.connected?t("请先停止此工作区中的任务"):undefined} onClick={()=>void toggleSsh(w)}>{w.remote.connected?<X size={16}/>:<TerminalSquare size={16}/>} {w.remote.connected?t("断开 SSH 连接"):t("连接 SSH")}</MenuItem><MenuItem onClick={()=>openWorkspaceAction(w,"info")}><FileCode2 size={16}/>{t("查看 SSH 连接信息")}</MenuItem><MenuSeparator/></>}<MenuItem onClick={()=>void createSession(w)}><Plus size={16}/>{t("新建会话")}</MenuItem><MenuItem disabled={!w.archived&&running} title={!w.archived&&running?t("请先停止此工作区中的任务"):undefined} onClick={()=>void api(`/workspaces/${w.id}`,{archived:!w.archived},"PATCH").then(()=>app.refresh()).catch(app.fail)}>{w.archived?<ArchiveOff size={16}/>:<Archive size={16}/>} {w.archived?t("恢复工作区及全部会话"):t("归档工作区及全部会话")}</MenuItem><MenuItem onClick={()=>openWorkspaceAction(w,"rename")}><Edit size={16}/>{t("重命名")}</MenuItem><MenuItem disabled={running} title={running?t("请先停止此工作区中的任务"):undefined} onClick={()=>setWorkspaceDialog({defaultPath:w.path,editing:w})}><FolderOpen size={16}/>{t("修改工作区目录")}</MenuItem><MenuItem style={{color:"var(--dsw-alias-state-error-primary)"}} disabled={running} title={running?t("请先停止此工作区中的任务"):undefined} onClick={()=>openWorkspaceAction(w,"delete")}><Trash2 size={16}/>{t("删除工作区")}</MenuItem></Menu></div>{expanded&&<>{workspaceSessions.slice(0,limit).map(row)}{workspaceSessions.length>limit&&<Button variant="ghost" size="sm" aria-label={t("展开 {0} 的更多会话", w.name)} onClick={()=>changeSessionLimit(w.id,limit+10)}><ChevronDown size={12}/>{t("展开更多（剩余")} {workspaceSessions.length-limit} {t("条）")}</Button>}{limit>10&&<Button variant="ghost" size="sm" aria-label={t("收起 {0} 的会话", w.name)} onClick={()=>changeSessionLimit(w.id,10)}><ArrowUp size={12}/>{t("收起")}</Button>}</>}</section>;})}{unpinned.some(r=>!listedWorkspaces.some(w=>w.id===r.workspaceId))&&<section aria-label={t("未分组会话")}><div className={css["workspace-heading"]}>{t("未分组")}</div>{unpinned.filter(r=>!listedWorkspaces.some(w=>w.id===r.workspaceId)).map(row)}</section>}</>}{!query&&!sessions.length&&(group==="flat"||!listedWorkspaces.length)&&<p className={css["sidebar-empty"]}>{app.state?.workspaces.some(w=>!w.hidden)?t("当前筛选下没有会话。"):t("添加工作区，开始新的对话。")}</p>}</div>
      </section>
    </div>
    <SettingsFooter open={settings} onOpenChange={value=>value?openSettings():setSettings(false)} tab={settingsTab} setTab={setSettingsTab}/></aside>
    <ResizeHandle label={t("调整左侧栏宽度")} value={leftWidth} min={200} max={sidebarMax} onChange={setSidebarWidth} className="sidebar-separator"/>
    <main className={css["main-shell"]}>
    {app.state&&!app.connected&&<div role="status" className={css["error-banner"]}>{t("连接已断开，正在重连…")}</div>}
    {inTasks&&<TaskCenter toggle={sidebarToggle} records={tasks} workspaces={taskWorkspaces} questions={questions} attention={attention} onOpen={select} onQuestion={openQuestion}/>}
    <div hidden={inTasks} className={classes(`workbench-panels ${inspector&&wide?"has-inspector":""} ${panelFull&&inspector&&wide?"panel-expanded":""}`)} style={inspector&&wide?{gridTemplateColumns:panelFull?"minmax(0,1fr)":`minmax(0,1fr) var(--separator-width) ${rightWidth}px`}:undefined}><div className={css["center-panel"]}><header className={css["conversation-header"]}><div className={css["title-row"]}>{!inTasks&&sidebarToggle}<button className={css["header-title"]} onClick={()=>active&&window.dispatchEvent(new Event("pi-session-title"))}>{active?.title||workspace?.name||t("新会话")}</button>
      {!inTasks&&active?.outcome==="interrupted"&&!active.parentId&&!active.resuming&&<RecoveryDialog key={`recovery-${active.id}`} record={active}/>}
      <div className={css["header-actions"]}><OpenWith workspace={workspace} record={active}/><IconButton icon={inspector?PanelRightClose:PanelRightOpen} label={inspector?t("关闭右侧面板"):t("打开右侧面板")} aria-expanded={inspector} onClick={()=>{if(inspector)closeInspector();else setInspector(true);}}/></div></div><div className={css["view-tabs"]} role="tablist" aria-label={t("会话视图")} onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)||(e.target as HTMLElement).getAttribute("role")!=="tab")return;e.preventDefault();const page=e.key==="Home"?"workbench":e.key==="End"?"trajectory":app.page==="workbench"?"trajectory":"workbench";app.setPage(page);document.getElementById("tab-"+page)?.focus();}}><button role="tab" id="tab-workbench" aria-controls="panel-workbench" tabIndex={app.page==="workbench"?0:-1} aria-selected={app.page==="workbench"} className={app.page==="workbench"?css.active:""} onClick={()=>app.setPage("workbench")}>{t("对话")}</button><button role="tab" id="tab-trajectory" aria-controls="panel-trajectory" tabIndex={app.page==="trajectory"?0:-1} aria-selected={app.page==="trajectory"} className={app.page==="trajectory"?css.active:""} onClick={()=>app.setPage("trajectory")}>{t("轨迹")}</button></div></header>
    {app.error&&<div className={css["error-banner"]} role="alert"><span>{app.error}</span><IconButton icon={X} label={t("关闭提示")} onClick={()=>useApp.setState({error:""})}/></div>}
<Conversation questionTarget={questionTarget} workspace={workspace} onAddWorkspace={openWorkspaceDialog} onSettings={()=>openSettings("models")} historyLimit={sessionLimits[workspace?.id||""]||10} onHistoryLimitChange={limit=>{if(workspace)changeSessionLimit(workspace.id,limit);}}/>{app.page==="trajectory"&&<Trajectory/>}</div>{inspector&&wide&&<><ResizeHandle label={t("调整右侧面板宽度")} value={rightWidth} min={280} max={panelMax} direction={-1} onChange={setPanelWidth}/>{app.subagentId?<SubagentPanel onClose={closeInspector}/>:<Inspector onBrowserCapture={attachBrowserCapture} workspace={workspace} request={fileRequest} onRequestHandled={()=>setFileRequest(undefined)} onClose={closeInspector} full={panelFull} onExpand={()=>setPanelFull(!panelFull)}/>}</>}</div></main>
    <Dialog open={inspector&&!wide} onOpenChange={open=>{if(!open)closeInspector();}}><DialogContent className={classes("mobile-inspector")}><DialogHeader><DialogTitle>{app.subagentId?t("子 Agent 对话"):t("工作区工具")}</DialogTitle><DialogDescription>{app.subagentId?t("查看子任务的对话与执行进度。"):t("查看文件、运行终端命令或打开浏览器。")}</DialogDescription></DialogHeader>{app.subagentId?<SubagentPanel/>:<Inspector onBrowserCapture={attachBrowserCapture} workspace={workspace} request={fileRequest} onRequestHandled={()=>setFileRequest(undefined)} onClose={closeInspector}/>}</DialogContent></Dialog>
    <Dialog open={Boolean(renaming)} onOpenChange={open=>{if(!open&&!renamePending)setRenaming(undefined);}}><DialogContent><form onSubmit={e=>{e.preventDefault();void saveName();}}><DialogHeader><DialogTitle>{t("重命名会话")}</DialogTitle><DialogDescription>{t("使用便于查找的任务名称。")}</DialogDescription></DialogHeader><Input aria-label={t("会话名称")} data-modal-autofocus maxLength={200} value={renameTitle} disabled={renamePending} onChange={e=>setRenameTitle(e.target.value)}/>{renameError&&<p className={css["inline-error"]} role="alert">{renameError}</p>}<DialogFooter><Button variant="outline" disabled={renamePending} onClick={()=>setRenaming(undefined)}>{t("取消")}</Button><Button type="submit" disabled={renamePending||!renameTitle.trim()}>{t("保存名称")}</Button></DialogFooter></form></DialogContent></Dialog>
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!removePending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("删除会话")}</DialogTitle><DialogDescription>{t("确认永久删除“")}{removing?.title}”{app.state?.sessions.some(r=>r.parentId===removing?.id)?t("及其所有子任务"):""}{t("？会话记录将被删除，此操作无法撤销。")}</DialogDescription></DialogHeader>{removeError&&<p className={css["inline-error"]} role="alert">{removeError}</p>}<DialogFooter><Button variant="outline" disabled={removePending} onClick={()=>setRemoving(undefined)}>{t("取消")}</Button><Button variant="destructive" disabled={removePending} onClick={()=>void removeSession()}>{removePending&&<LoaderCircle size={14} className={css.spin}/>}{t("确认删除")}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(actionWorkspace&&workspaceAction)} onOpenChange={open=>{if(!open&&!workspacePending)setWorkspaceAction(undefined);}}><DialogContent><form onSubmit={e=>{e.preventDefault();if(workspaceAction?.kind!=="info")void saveWorkspace();}}><DialogHeader><DialogTitle>{workspaceAction?.kind==="rename"?t("重命名工作区"):workspaceAction?.kind==="delete"?t("删除工作区"):t("SSH 连接信息")}</DialogTitle><DialogDescription>{workspaceAction?.kind==="rename"?t("修改显示名称，目录路径保持不变。"):workspaceAction?.kind==="delete"?t("删除工作区“{0}”及其全部会话和子任务，包含归档会话。会话记录将永久删除，无法撤销；项目文件保留，相关定时任务暂停。", actionWorkspace?.name):t("连接信息来自本机 SSH 配置和当前状态，查看不会建立远端连接。")}</DialogDescription></DialogHeader>{workspaceAction?.kind==="rename"?<Input aria-label={t("工作区名称")} data-modal-autofocus maxLength={100} value={workspaceName} disabled={Boolean(workspacePending)} onChange={e=>setWorkspaceName(e.target.value)}/>:workspaceAction?.kind==="info"?<dl className={css["ssh-info"]}><dt>{t("连接别名")}</dt><dd>{actionWorkspace?.remote?.target}</dd><dt>{t("状态")}</dt><dd>{actionWorkspace?.remote?.connected?t("已连接"):t("已断开")}</dd><dt>{t("远端目录")}</dt><dd>{actionWorkspace?.path}</dd>{sshInfo?<><dt>{t("主机")}</dt><dd>{sshInfo.hostname}</dd><dt>{t("用户名")}</dt><dd>{sshInfo.user}</dd><dt>{t("端口")}</dt><dd>{sshInfo.port}</dd><dt>{t("已知主机指纹")}</dt><dd>{sshInfo.hostFingerprints.join("\n")||t("本机没有匹配的 known_hosts 记录")}</dd></>:!workspaceError&&<><dt>{t("配置")}</dt><dd role="status">{t("正在读取…")}</dd></>}{remote?.error&&!workspaceError&&!reviewSsh&&!sshInfo?.hostChanged&&<><dt>{t("最近连接提示")}</dt><dd>{t(remote.error)}</dd></>}</dl>:<p className={css["settings-path"]}>{actionWorkspace?.path}</p>}
      {remote&&sshInfo?.hostChanged?<p className={css["inline-error"]} role="alert">{t("SSH 主机指纹与原记录不符，已阻止连接")}</p>:reviewSsh&&<p className={css.muted}>
        {!remote.hostFingerprint&&!remote.hostFingerprints?.length&&t("此工作区没有单独保存上次的主机指纹，无法自动比对。")}
        {t("SSH 配置已改变。请通过可信来源核对主机、用户名、端口和主机指纹。连接成功后将保存新配置，原会话会保留。")}
      </p>}
      {workspaceError&&<p className={css["inline-error"]} role="alert">{workspaceError}</p>}<DialogFooter><Button variant="outline" disabled={Boolean(workspacePending)} onClick={()=>setWorkspaceAction(undefined)}>{workspaceAction?.kind==="info"?t("关闭"):t("取消")}</Button>
      {reviewSsh&&actionWorkspace&&<Button disabled={Boolean(workspacePending)||sshInfo.hostChanged||!sshInfo.hostFingerprints.length} onClick={()=>void toggleSsh(actionWorkspace,sshInfo.fingerprint)}>{workspacePending&&<LoaderCircle size={14} className={css.spin}/>}{t("核对并重新连接")}</Button>}
      {workspaceAction?.kind!=="info"&&<Button type="submit" variant={workspaceAction?.kind==="delete"?"destructive":"default"} disabled={Boolean(workspacePending)||workspaceAction?.kind==="rename"&&!workspaceName.trim()}>{workspacePending&&<LoaderCircle size={14} className={css.spin}/>} {workspaceAction?.kind==="delete"?t("删除工作区"):t("保存名称")}</Button>}</DialogFooter></form></DialogContent></Dialog>
    <SchedulesDialog open={schedules} onOpenChange={setSchedules}/>{workspaceDialog&&<WorkspaceDialog {...workspaceDialog} onAdded={showWorkspace} onOpenChange={()=>setWorkspaceDialog(undefined)}/>} {agentDialog&&<WorkspaceAgentDialog workspace={agentDialog} onOpenChange={()=>setAgentDialog(undefined)}/>}<InteractionDialog request={app.requests.find(r=>!r.oauth&&r.type!=="question")}/>
    <OAuthLoginDialog/>
  </div>;
}

let applicationsExpire=0;
function loadApplications(refresh=false) {
  if(!refresh&&Date.now()<applicationsExpire)return;
  applicationsExpire=Date.now()+60000;
  void api<ReturnType<typeof useApp.getState>["applications"]>(refresh?"/applications?refresh=1":"/applications")
    .then(applications=>useApp.setState({applications}))
    .catch(error=>{applicationsExpire=0;if(!refresh)useApp.getState().fail(error);});
}
function OpenWith({workspace,record,filePath,asMenu=false}:{workspace?:Workspace;record?:SessionRecord;filePath?:string;asMenu?:boolean}) {
  const file=Boolean(filePath),storageKey=file?"pi-desk.open-file-with":"pi-desk.open-with";
  const all=useApp(s=>s.applications);
  const apps=(file?all?.filter(app=>["file-manager","cursor","vscode"].includes(app.id)):all)??[];
  const [choice,setChoice]=useState(()=>localStorage.getItem(storageKey)||(file?"vscode":"file-manager"));const [pending,setPending]=useState(false);const [notice,setNotice]=useState("");
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(""),5000);return()=>clearTimeout(timer);},[notice]);
  const selected=apps.find(app=>app.id===choice)||(file?apps.find(app=>app.id==="vscode")||apps.find(app=>app.id==="cursor"):undefined)||apps[0];
  const target=file?t("文件"):t("工作区"),label=file?t("用 {0} 打开", selected?.name||t("默认应用")):t("使用{0}打开工作区", selected?.name||t("默认应用")),remoteMessage=file?t("SSH 文件暂不支持用本机应用打开"):t("SSH 工作区请使用右侧文件面板");
  const open=async(id:string)=>{if(!workspace||pending)return;const name=id==="default"?t("默认应用"):apps.find(app=>app.id===id)?.name||t("应用");setPending(true);setNotice(t("正在启动 {0}…", name));try{await api(`/workspaces/${workspace.id}/open`,{applicationId:id,sessionId:record?.id,...(filePath?{path:filePath}:{})});if(!asMenu){setChoice(id);localStorage.setItem(storageKey,id);}setNotice(t("已请求在 {0} 中打开{1}", name, target));}catch(error){setNotice("");useApp.getState().fail(error);loadApplications(true);}finally{setPending(false);}};
  const image=(app?:typeof selected)=>app?.icon?<img src={app.icon} width={18} height={18} alt=""/>:app?.id==="powershell"?<TerminalSquare size={18}/>:<FolderOpen size={18}/>;
  if(asMenu)return <>
    <MenuItem disabled={pending} onClick={()=>void open("default")}>{t("用默认应用打开")}</MenuItem>
    <MenuItem disabled={all&&!apps.some(app=>app.id==="file-manager")} onClick={()=>void open("file-manager")}>{t("在资源管理器打开")}</MenuItem>
  </>;
  return <div className={css["open-with-container"]}><div className={css["open-with"]} role="group" aria-label={t("打开方式")}><button aria-label={label} title={workspace?.remote?remoteMessage:label} disabled={pending||!selected||!workspace||Boolean(workspace.remote)} onClick={()=>selected&&void open(selected.id)}>{pending?<LoaderCircle size={16} className={css.spin}/>:image(selected)}</button><Menu label={t("选择打开方式")} className={css["open-with-menu"]} trigger={<ChevronDown size={12}/>}>{apps.map(app=><MenuItem key={app.id} disabled={pending||!workspace||Boolean(workspace.remote)} title={workspace?.remote?remoteMessage:undefined} selected={selected?.id===app.id} onClick={()=>void open(app.id)}>{image(app)}{app.name}{selected?.id===app.id?t("（默认）"):""}</MenuItem>)}{!apps.length&&<MenuLabel>{t("未检测到可用应用")}</MenuLabel>}</Menu></div>{notice&&<span className={css["open-with-status"]} role="status">{notice}</span>}</div>;
}

const outlineText = new WeakMap<ChatMessage, string>();
function outlinePreview(message:ChatMessage) {
  const cached=outlineText.get(message);
  if(cached!==undefined)return cached;
  const raw=traceParts(message).filter(p=>p.type==="text").map(p=>p.text||"").join(" ").trim();
  const preview=markdownText(raw.slice(0,2000)).slice(0,message.role==="user"?180:400);
  outlineText.set(message,preview);
  return preview;
}
const ConversationOutline=memo(function ConversationOutline({messages,scroll,onNavigate}:{messages:ChatMessage[];scroll:React.RefObject<HTMLDivElement>;onNavigate:()=>void}) {
  const rail=useRef<HTMLElement>(null),timer=useRef<ReturnType<typeof setTimeout>>(),jumpUntil=useRef(0);
  const [active,setActive]=useState(""),[preview,setPreview]=useState<{index:number;top:number;open:boolean}>();
  const items=useMemo(()=>{const items:{key:string;title:string;answer?:ChatMessage}[]=[];
  for(const message of messages) {
    if(message.role==="user")items.push({key:message.entryId||String(message.timestamp),title:outlinePreview(message)||t("图片消息")});
    else if(message.role==="assistant"&&items.length&&traceParts(message).some(p=>p.type==="text"&&p.text?.trim()))items.at(-1)!.answer=message;
  }return items;},[messages]);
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
    let users:NodeListOf<HTMLElement>|undefined;
    const update=()=>{
      if(performance.now()<jumpUntil.current)return;
      if(container.scrollHeight-container.scrollTop-container.clientHeight<12){setActive(items.at(-1)?.key||"");return;}
      users??=container.querySelectorAll<HTMLElement>('[data-message-role="user"]');
      const top=container.getBoundingClientRect().top+48;
      let lo=0,hi=users.length;
      while(lo<hi){
        const mid=(lo+hi)>>>1;
        if(users[mid].getBoundingClientRect().top<=top)lo=mid+1;else hi=mid;
      }
      setActive(users[Math.max(0,lo-1)]?.dataset.messageId||"");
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
  return <nav className={css["conversation-outline"]} ref={rail} aria-label={t("对话导航")} onPointerEnter={keep} onPointerLeave={leave} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))close();}} onKeyDown={e=>{
    if(e.key==="Escape"){e.preventDefault();keep();close();return;}
    if(!["ArrowUp","ArrowDown","Home","End"].includes(e.key))return;
    const buttons=[...rail.current!.querySelectorAll<HTMLButtonElement>('button[data-turn-index]')],index=buttons.indexOf(document.activeElement as HTMLButtonElement);if(index<0)return;
    e.preventDefault();const target=buttons[e.key==="Home"?0:e.key==="End"?buttons.length-1:Math.max(0,Math.min(buttons.length-1,index+(e.key==="ArrowDown"?1:-1)))];target?.scrollIntoView({behavior:"instant",block:"nearest",inline:"nearest"});target?.focus({preventScroll:true});
  }}>
    <div className={css["conversation-outline-list"]} onWheel={close} onTouchMove={close}>{items.map((item,index)=>{const distance=hovered<0?Infinity:Math.abs(index-hovered),scale=distance===0?3.6:distance===1?2.6:distance===2?1.8:distance===3?1.2:active===item.key?1.8:1;return <button type="button" key={item.key} data-turn-index={index} data-hovered={hovered===index||undefined} aria-label={t("第 {0} 轮：{1}", index+1, item.title)} aria-current={active===item.key?"step":undefined} aria-describedby={hovered===index?"conversation-outline-preview":undefined} tabIndex={item.key===(active||items[0].key)?0:-1} onPointerEnter={e=>{if(e.pointerType!=="touch")show(index,e.currentTarget);}} onFocus={e=>show(index,e.currentTarget)} onClick={()=>navigate(item)} style={{"--outline-scale":scale,"--outline-emphasis":distance===0?1:distance<4?.8:.5} as React.CSSProperties}><span aria-hidden="true"/></button>;})}</div>
    {item&&<button type="button" id="conversation-outline-preview" className={css["conversation-outline-preview"]} data-open={preview.open||undefined} aria-hidden={!preview.open} tabIndex={preview.open?0:-1} onPointerEnter={keep} onClick={()=>navigate(item)} style={{"--outline-preview-top":preview.top+"px"} as React.CSSProperties}><small>{t("第")} {preview.index+1} {t("轮")}</small><strong>{item.title}</strong><span>{item.answer&&outlinePreview(item.answer)||t("等待回复…")}</span></button>}
  </nav>;
});

const sessionCommands = [
  { name:"goal", label:t("设置目标"), type:t("会话指令"), description:t("设置或查看当前会话的目标") },
  { name:"todo", label:t("查看待办"), type:t("会话指令"), description:t("查看当前任务的待办清单") },
];

function taskData(state:{sessions:SessionRecord[];workspaces:Workspace[]}|undefined,requests:UiRequest[]){
  const pendingQuestions=requests.flatMap(request=>{
    const chain=questionSessions(request,state?.sessions);
    return chain.length?[{request,owner:chain[0],root:chain.at(-1)!}]:[];
  });
  const rootSessions=(state?.sessions||[]).filter(r=>!r.parentId);
  const taskWorkspaces=new Map(state?.workspaces.filter(w=>!w.hidden&&!w.archived).map(w=>[w.id,w.name]));
  const questions=new Map(pendingQuestions.map(q=>[q.root.id,q.request]));
  const tasks=rootSessions.filter(r=>!r.archived&&taskWorkspaces.has(r.workspaceId)&&(r.outcome||r.status!=="idle"||r.resuming||questions.has(r.id)));
  const attention=new Set(tasks.filter(r=>questions.has(r.id)||!r.resuming&&(r.outcome==="interrupted"||r.unread&&(r.status==="error"||r.outcome==="truncated"))).map(r=>r.id));
  return {pendingQuestions,rootSessions,taskWorkspaces,questions,tasks,attention};
}

export function Login({secret}:{secret:string|null}){
  const [info,identify]=useState<{computer:string;expires:number;relay:boolean;language?:string}>();
  const [error,fail]=useState(secret?"":t("授权已失效，请重新扫码")),[pending,wait]=useState(false);
  useEffect(()=>{
    if(!secret)return;
    let active=true,timer:number;
    const inspect=()=>void api<NonNullable<typeof info>>("/login",{secret}).then(value=>{
      if(active){document.documentElement.lang=value.language||"zh-CN";identify(value);fail("");}
    }).catch(e=>{
      if(!active)return;
      fail(e.message);
      if(e.status!==401)timer=window.setTimeout(inspect,3000);
    });
    inspect();return ()=>{active=false;clearTimeout(timer);};
  },[secret]);
  const pair=async()=>{
    wait(true);fail("");
    try{
      await api("/login",{secret,device:/iPhone|iPad|Android/.exec(navigator.userAgent)?.[0]||t("浏览器")});
      location.reload();
    }catch(e){fail((e as Error).message);}finally{wait(false);}
  };
  return <main className={css.phone}>
    <header><img src={brandLogo} alt="" width={27}/>Pi Desk</header>
    {error&&<p role="alert" className={css["inline-error"]}>{t(error)}</p>}
    {info?<section className={css.phoneInvite}><PhoneIcon size={40}/><h1>{t("连接到工作电脑")}</h1>
      <p>{t("此设备将拥有完整的 Pi Desk 权限，可读写文件、运行终端命令和修改设置。请仅在可信设备上连接。")}</p>
      <div>{t("电脑")}<strong>{info.computer}</strong></div>
      <div>{t("连接方式")}<strong>{info.relay?t("公网中继"):t("局域网")}</strong></div>
      <div>{t("授权有效期")}<strong>{info.expires?new Date(info.expires).toLocaleString():t("长期有效")}</strong></div>
      <Button disabled={pending} onClick={()=>void pair()}>{t("确认连接")}</Button>
    </section>:!error&&<Empty icon={LoaderCircle} title={t("连接中")}/>}
  </main>;
}

function TaskCenter({toggle,records,workspaces,questions,attention,onOpen,onQuestion,onStop}:{
  toggle:ReactNode; records:SessionRecord[]; workspaces:Map<string,string>; questions:Map<string,UiRequest>; attention:Set<string>;
  onOpen:(id:string)=>void; onQuestion:(id:string,sessionId:string)=>void; onStop?:(id:string)=>void;
}) {
  const [filter,setFilter]=useState("全部"),[workspace,setWorkspace]=useState(""),[search,setSearch]=useState("");
  const [limit,setLimit]=useState(50);
  const app=useApp(({error,setPage,fail})=>({error,setPage,fail}));
  const query=search.trim().toLowerCase();
  const running=(r:SessionRecord)=>!questions.has(r.id)&&(r.status==="running"||r.resuming);
  const priority=(r:SessionRecord)=>attention.has(r.id)?0:running(r)?1:2;
  const filters:Record<string,(r:SessionRecord)=>boolean|undefined>={
    全部:()=>true, 待处理:r=>attention.has(r.id), 运行中:running, 已完成:r=>r.outcome==="completed", 失败:r=>r.status==="error",
  };
  const matches=records.filter(r=>(!workspace||workspace===r.workspaceId)&&
    (!query||[r.title,workspaces.get(r.workspaceId),questions.get(r.id)?.title].some(text=>text?.toLowerCase().includes(query))));
  const pending=matches.filter(filters.待处理).length;
  const rows=matches.filter(filters[filter]).sort((a,b)=>(filter==="全部"?priority(a)-priority(b):0)||b.updatedAt.localeCompare(a.updatedAt));
  return <section className={css["task-center"]} aria-label={t("任务中心")}>
    <header>{toggle}<h1>{t("任务中心")}</h1>{!onStop&&<IconButton icon={X} label={t("返回会话")} onClick={()=>app.setPage("workbench")}/>}</header>
    <div className={css["task-filters"]}>
      <Input type="search" aria-label={t("搜索任务")} placeholder={t("搜索任务")} value={search} onChange={e=>{setSearch(e.target.value);setLimit(50);}}/>
      <Select aria-label={t("任务工作区")} value={workspace} onValueChange={id=>{setWorkspace(id);setLimit(50);}}>
        <option value="">{t("所有工作区")}</option>
        {Array.from(workspaces,([id,name])=><option key={id} value={id}>{name}</option>)}
      </Select>
    </div>
    <div className={css["view-tabs"]} role="group" aria-label={t("任务状态")}>
      {Object.keys(filters).map(label=><button key={label} aria-pressed={filter===label} className={filter===label?css.active:""} onClick={()=>{setFilter(label);setLimit(50);}}>
        {t(label)}{label==="待处理"&&pending>0&&<Badge>{pending}</Badge>}
      </button>)}
    </div>
    {app.error&&<p className={css["inline-error"]} role="alert">{app.error}</p>}
    {!rows.length&&<Empty icon={List} title={t("没有匹配的任务")}/>}
    {rows.slice(0,limit).map(r=>{
      const question=questions.get(r.id),busy=running(r);
      const Icon=question?MessageSquare:busy?LoaderCircle:r.outcome==="interrupted"?RotateCcw:r.outcome==="completed"?Check:Activity;
      const status=question?t("待回复"):r.resuming?t("正在恢复"):sessionStatus(r);
      return <div key={r.id} className={css["task-row"]}>
        <button onClick={()=>question?onQuestion(question.id,r.id):onOpen(r.id)}>
          <Icon size={17} className={busy?css.spin:""}/>
          <span><strong>{question?.title||r.title}</strong>
            <small>{workspaces.get(r.workspaceId)} · {relativeTime(r.updatedAt)}{question?" · "+r.title:r.error?" · "+t(r.error):""}</small>
          </span>
          {r.unread&&<span className={css["unread-dot"]} role="img" aria-label={t("未读")}/>}
          <small data-attention={attention.has(r.id)||undefined}>{status}</small><ChevronRight size={14}/>
        </button>
        {r.status==="running"&&!question&&<Button variant="outline" size="sm" aria-label={t("停止任务 {0}",r.title)} onClick={()=>onStop?onStop(r.id):void api("/sessions/"+r.id+"/stop",{}).catch(app.fail)}>{t("停止")}</Button>}
      </div>;
    })}
    {rows.length>limit&&<Button variant="ghost" onClick={()=>setLimit(limit+50)}>{t("加载更多")}</Button>}
  </section>;
}

function RecoveryDialog({record}:{record:SessionRecord}) {
  const app=useApp(), snapshot=app.snapshot?.record.id===record.id ? app.snapshot : undefined;
  const tools=snapshot?.interruptedTools??[], user=snapshot?.messages.findLast(m=>m.role==="user");
  const ready=!!user&&!!user.entryId&&!!record.sessionPath;
  const goal=canResumeGoal(snapshot?.widgets["pi-desk-goal"],user?.content,snapshot?.widgets["pi-desk-goal-resume"]?.[0]);
  const exhausted=goal && (snapshot?.widgets["pi-desk-goal"]?.[1]==="status:budget_limited" || !!record.longGoal && record.longGoal.deadline<=Date.now());
  const [open,setOpen]=useState(true),[pending,setPending]=useState(false),[error,setError]=useState("");
  const [verified,setVerified]=useState(false);
  const [answers,setAnswers]=useState<Record<string,string|boolean>>({});
  const awaiting=record.approvals?.some(r=>!String(answers[r.id]||"").trim());
  const close=()=>{setOpen(false);setVerified(false);setError("");setAnswers({});};
  const review=tools.some(tool=>!tool.safe);
  const objective=goal?snapshot?.widgets["pi-desk-goal"]?.slice(4).join(" "):user&&outlinePreview(user);
  const blocked=record.error?t(record.error):exhausted?t("预算已用尽"):record.autoResumeGoal&&(
    awaiting?t("请先处理待确认事项"):review&&!verified?t("请先核对中断操作的执行结果"):undefined);
  const recover=async(operation:"resume"|"dismiss")=>{
    setPending(true);setError("");
    try { await api(`/sessions/${record.id}/recover`,{operation,verified,answers}); }
    catch(e) { setError((e as Error).message); }
    finally { setPending(false); }
  };
  return <>
    <Button size="sm" variant="outline" onClick={()=>setOpen(true)}><RotateCcw size={14}/>{t("任务恢复")}</Button>
    <Dialog open={open} onOpenChange={value=>{if(!pending&&!value)close();}}>
      <DialogContent className={css["recovery-dialog"]} onKeyDown={e=>{if(e.key==="Escape"&&!pending&&!e.nativeEvent.isComposing){e.preventDefault();close();}}}>
        <DialogHeader><DialogTitle>{t("任务恢复")}</DialogTitle>
          <DialogDescription>{t("上次任务因服务退出而中断")} · {relativeTime(record.updatedAt)}</DialogDescription>
        </DialogHeader>
        <strong>{record.title}</strong>
        {objective&&objective!==record.title&&<p>{objective}</p>}
        <TodoList lines={snapshot?.widgets["pi-desk-todo"]??[]}/>
        {open&&snapshot&&user&&<FileChanges messages={snapshot.messages.slice(snapshot.messages.lastIndexOf(user))} cwd={record.cwd} summary/>}
        {!!record.pending?.length&&<p>{t("{0} 条待发送消息将保持暂停",record.pending.length)}</p>}
        {!!record.approvals?.length&&<p>{t("答复将随恢复消息发送。需要授权的操作会重新请求确认。")}</p>}
        {record.approvals?.map(r=><label key={r.id} className={r.type==="question"?css["recovery-question"]:undefined}>
          {r.type==="confirm"&&<input type="checkbox" checked={answers[r.id]===true} onChange={e=>setAnswers({...answers,[r.id]:e.target.checked})}/>}
          {r.title} {r.message}
          {r.type==="question"&&<><Input aria-label={r.title} maxLength={10000} placeholder={t("你的回答")} value={String(answers[r.id]??"")} onChange={e=>setAnswers({...answers,[r.id]:e.target.value})}/>
            {r.options?.map(option=><Button key={option} size="sm" variant="ghost" onClick={()=>setAnswers({...answers,[r.id]:option})}>{option}</Button>)}</>}
        </label>)}
        {tools.map((tool,i)=><p key={i}><Badge>{tool.safe?t("可重新读取"):t("需核对")}</Badge> <code>{tool.name} {tool.detail}</code></p>)}
        {review&&<label><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)}/> {t("我已核对上述操作的执行结果")}</label>}
        {blocked&&!error&&<p role="alert" className={css["inline-error"]}>{record.autoResumeGoal?t("未自动恢复 · {0}",blocked):blocked}</p>}
        {!ready&&!app.loading&&<p>{t("缺少原会话记录，请手动确认任务")}</p>}
        {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={()=>void recover("dismiss")}>{record.approvals?.length?t("拒绝并停止"):t("忽略")}</Button>
          <Button variant="ghost" disabled={pending} onClick={()=>{close();app.setPage("trajectory");}}>{t("查看轨迹")}</Button>
          <Button variant="outline" disabled={pending} onClick={close}>{t("稍后处理")}</Button>
          <Button disabled={pending||record.archived||!ready||exhausted||awaiting||review&&!verified} onClick={()=>void recover("resume")}>{goal?t("继续目标"):t("继续任务")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

const goalStatuses = new Map([
  ["active", t("进行中")],
  ["paused", t("已暂停")],
  ["blocked", t("受阻")],
  ["usage_limited", t("用量受限")],
  ["budget_limited", t("预算已用尽")],
  ["complete", t("已完成")],
]);

function LongGoalDialog({draft,onStart,onClose}:{draft:string;onStart:(command:string)=>void;onClose:()=>void}) {
  return <Dialog open onOpenChange={open=>{if(!open)onClose();}}><DialogContent className={css["recovery-dialog"]}>
    <DialogHeader><DialogTitle>{t("长期任务")}</DialogTitle><DialogDescription>{t("等待时间计入时限。每次模型响应后核算主会话 Token，达到任一上限即停止。")}</DialogDescription></DialogHeader>
    <form className={css["schedule-form"]} onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget), objective=String(data.get("objective")).trim();
      if(objective)onStart(`/goal long ${Number(data.get("tokens"))} ${Number(data.get("minutes"))} ${Number(data.get("turns"))} ${+data.has("retry")} ${+data.has("auto")} ${objective}`);
    }}>
      <label className={css["field-label"]}>{t("任务目标")}<Textarea required rows={3} name="objective" maxLength={4000} defaultValue={draft}/></label>
      <div className={css["goal-budgets"]}>
        <label className={css["field-label"]}>{t("Token 上限")}<Input required type="number" name="tokens" min={1} max={999999999} defaultValue={500000}/></label>
        <label className={css["field-label"]}>{t("时限（分钟）")}<Input required type="number" name="minutes" min={1} max={20160} defaultValue={720}/></label>
        <label className={css["field-label"]}>{t("最大轮数")}<Input required type="number" name="turns" min={1} max={9999} defaultValue={100}/></label>
      </div>
      <label><input type="checkbox" name="auto"/> {t("重启后自动继续此目标")}</label>
      <label><input type="checkbox" name="retry"/> {t("限流后等待重试（最多连续 3 次）")}</label>
      <DialogFooter><Button variant="outline" onClick={onClose}>{t("取消")}</Button><Button type="submit">{t("开始任务")}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

function GoalCard({lines,record,eligible}:{lines:string[];record:SessionRecord;eligible:boolean}) {
  const {id:sessionId,archived,autoResumeGoal}=record;
  const interrupted=record.outcome==="interrupted";
  const [pending,setPending] = useState(false);
  // The widget places the heading, status, iteration and token usage before the objective.
  const objective = lines.slice(4).join("\n");
  if (!objective) return null;
  const status = lines[1].slice("status:".length);
  const task=record.longGoal;
  const canResume = !interrupted && canResumeGoal(lines) && status!=="budget_limited" && (!task||task.deadline>Date.now());
  const changeGoal = async (operation:"pause"|"resume"|"clear"|"enableAutoResume"|"disableAutoResume") => {
    setPending(true);
    try { await api(`/sessions/${sessionId}/goal`, {operation}); }
    catch (error) { const app = useApp.getState(); if (app.activeId===sessionId) app.fail(error); }
    finally { setPending(false); }
  };
  return <section className={css["session-goal"]} aria-label={t("会话目标")}>
    <header><Sparkles size={14}/><span>{task?t("长期任务"):t("目标")}</span><Badge className={css["goal-status"]} role="status"><span className={css["sr-only"]}>{t("目标状态：")}</span><span>{task?.retryAt?t("等待限流解除"):goalStatuses.get(status) ?? status}</span></Badge>
      {autoResumeGoal&&<small>{t("重启后自动继续")}</small>}
      <Menu label={t("目标操作")} className={css["goal-menu"]} trigger={<MoreHorizontal size={16}/>} buttonProps={{disabled:archived,"aria-busy":pending}}>
        {(eligible||autoResumeGoal)&&<MenuItem disabled={pending} onClick={()=>void changeGoal(autoResumeGoal?"disableAutoResume":"enableAutoResume")}>{autoResumeGoal?t("关闭重启后自动继续"):t("重启后自动继续此目标")}</MenuItem>}
        {(status==="active"||task?.retryAt)&&<MenuItem disabled={pending} onClick={()=>void changeGoal("pause")}>{t("暂停目标")}</MenuItem>}
        {canResume&&<MenuItem disabled={pending} onClick={()=>void changeGoal("resume")}>{t("继续目标")}</MenuItem>}
        <MenuItem disabled={pending} onClick={()=>void changeGoal("clear")}>{t("清除目标")}</MenuItem>
      </Menu>
    </header>
    {task&&<p><small>{t("{0}/{1} 轮",lines[2].slice(10),task.maxTurns)} · {lines[3].slice(7)} tok · {t("截止 {0}",new Date(task.deadline).toLocaleString())}
      {task.retryAt&&<> · {t("下次重试 {0}",new Date(task.retryAt).toLocaleString())}</>}</small></p>}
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
    <summary><List size={14}/><span>{t("待办清单")}</span><span className={css["todo-progress"]} aria-live="polite">{completed}/{items.length} {t("已完成")}</span><ChevronRight size={14}/></summary>
    <ul role="list">{items.map(item=><li key={item.id} data-done={item.done||undefined}>
      <span className={css["todo-marker"]} aria-hidden="true">{item.done&&<Check size={12}/>}</span>
      <span className={css["sr-only"]}>{item.done?t("已完成："):t("未完成：")}</span>
      <span className={css["todo-text"]}>{item.text}</span>
    </li>)}</ul>
  </details>;
}

function checkImageBudget(text:string, images:DraftImage[], incomingBytes=0) {
  if (images.length>20) throw Error(t("每条消息最多添加 20 张图片"));
  const metadata=images.map(image=>({...image,data:""}));
  const bytes=new Blob([JSON.stringify({draft:text,draftImages:metadata,behavior:"followUp"})]).size;
  if (images.reduce((n,image)=>n+(image.data?.length||0),bytes+incomingBytes)>maxRequestBytes)
    throw Error(t("文字和图片编码后超过 32 MiB，请减少图片或分次发送。"));
}

type ComposerDraft = {text:string; images:DraftImage[]; files?:DraftFile[]};
type DraftBuffer = {value:ComposerDraft; saved:string; version:number; cached?:DraftImage[]; writing?:Promise<void>; conflict?:boolean};
const draftBuffers = new Map<string,DraftBuffer>();
const draftKey = (draft:ComposerDraft) => JSON.stringify([draft.text,draft.files??[],draft.images.map(image=>image.id)]);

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
  finally {buffer.writing=undefined;}
}

function ConversationTurn({round,defer,children}:{round:ChatMessage[];defer:boolean;children:()=>ReactNode}) {
  const host=useRef<HTMLDivElement>(null),first=round[0];
  const [visible,setVisible]=useState(!defer || typeof ContentVisibilityAutoStateChangeEvent==="undefined");
  useLayoutEffect(()=>{
    if(typeof ContentVisibilityAutoStateChangeEvent==="undefined")return;
    const el=host.current!;
    const update=(event:Event)=>{
      if(!(event instanceof ContentVisibilityAutoStateChangeEvent)||event.target!==el||!el.isConnected)return;
      if(event.skipped&&el.querySelector('details[open],[aria-expanded="true"]'))return;
      setVisible(!event.skipped);
    };
    el.addEventListener("contentvisibilityautostatechange",update);
    return ()=>el.removeEventListener("contentvisibilityautostatechange",update);
  },[]);
  // Keep anchors and searchable text even when the browser skips layout for this turn.
  return <div ref={host} className={css["conversation-turn"]} data-message-role={first.role} data-message-time={first.timestamp} data-message-id={first.entryId||String(first.timestamp)}>
    {!defer||visible?children():<div className={css["turn-placeholder"]}>{round.map(m=>m.role==="user"||m.role==="assistant"?traceParts(m).map(p=>p.type==="text"?p.text:"").join(""):"").join("\n")}</div>}
  </div>;
}

// Keep the three most recently visited transcripts, including their expanded messages.
function RecentTranscript({id,children}:{id:string;children:ReactNode}){
  const host=useRef<HTMLDivElement>(null);
  const recent=useRef<{id:string;node:HTMLDivElement;children:ReactNode}[]>([]);
  const node=useMemo(()=>recent.current.find(entry=>entry.id===id)?.node??document.createElement("div"),[id]);
  const switching=recent.current[0]?.id!==id;
  // A menu or dialog portaled to document.body must close with its originating session.
  const previous=switching && document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') ? [] : recent.current.filter(entry=>entry.id!==id).slice(0,2);
  const entries=[{id,node,children},...previous];
  useLayoutEffect(()=>{recent.current=entries;});
  useLayoutEffect(()=>{host.current!.replaceChildren(node);},[node]);
  return <div ref={host}>{entries.map(entry=>createPortal(entry.children,entry.node,entry.id))}</div>;
}

function Conversation({ questionTarget, workspace, onAddWorkspace, onSettings, historyLimit, onHistoryLimitChange }: { questionTarget?: { id: string; focusAnswer?:boolean }; workspace?: Workspace; onAddWorkspace: () => void; onSettings: () => void; historyLimit:number;onHistoryLimitChange:(limit:number)=>void }) {
  const app = useApp(({traces,subagentSnapshot,...conversation})=>conversation); const snapshot = app.snapshot; const record = app.state?.sessions.find(s => s.id === app.activeId);
  const [draftMode,setDraftMode]=useState<Mode>();
  const mode = record?.mode ?? draftMode ?? app.state?.preferences.defaultModeId ?? "standard";
  const onModeChange=(value:Mode)=>{if(record)void api(`/sessions/${record.id}`,{mode:value},"PATCH").then(()=>app.refresh()).catch(app.fail);else setDraftMode(value);};
  const resources = snapshot?.resources, pluginOverrides = app.state?.preferences.pluginOverrides;
  const [draftPrompts,setDraftPrompts]=useState<{key:string;items:NonNullable<typeof resources>["prompts"]}>();
  const draftPromptUrl=!app.activeId && workspace ? `/resources/${workspace.id}?view=prompts&mode=${encodeURIComponent(mode)}` : "";
  useEffect(()=>{
    if(!draftPromptUrl)return;
    const controller=new AbortController(),{signal}=controller;
    void api<NonNullable<typeof resources>["prompts"]>(draftPromptUrl,undefined,"GET",signal)
      .then(items=>{if(!signal.aborted)setDraftPrompts({key:draftPromptUrl,items});})
      .catch(error=>{if(!signal.aborted)app.fail(error);});
    return ()=>controller.abort();
  },[draftPromptUrl,workspace?.path,app.promptRevision,app.connected]);
  const prompts=resources?.prompts ?? (draftPrompts?.key===draftPromptUrl ? draftPrompts.items : undefined);
  const modePlugins = agentModes(app.state?.preferences.modes).find(item=>item.id===mode)?.plugins;
  const commands = useMemo<CommandOption[]>(()=>{
    const isCommandPlugin = (path:string,name:string) => path.replaceAll("\\","/").split("/").at(-1) === "pi-desk-"+name+".ts";
    const registered = new Set(resources?.commands?.map(command=>command.name));
    const builtins = sessionCommands.filter(command=>resources?.commands ? registered.has(command.name)
      : modePlugins !== undefined && (modePlugins === null || modePlugins.some(path=>isCommandPlugin(path,command.name))) &&
        !Object.entries(pluginOverrides ?? {}).some(([path,enabled])=>!enabled && isCommandPlugin(path,command.name)));
    return [
      ...builtins,
      ...(prompts ?? []).filter(prompt=>!registered.has(prompt.name)&&!builtins.some(command=>command.name===prompt.name)).map(prompt=>({...prompt,type:t("提示词模板")})),
      ...(resources?.skills ?? []).map(skill=>({...skill,name:"skill:"+skill.name,type:t("技能")})).filter(skill=>!registered.has(skill.name)),
      ...(resources?.commands ?? []).filter(command=>!builtins.some(builtin=>builtin.name===command.name)).map(command=>({...command,type:t("扩展指令")})),
    ];
  },[resources,modePlugins,pluginOverrides,prompts]);
  const [draft, setDraft] = useState(""); const [images, setImages] = useState<DraftImage[]>([]); const [editingQueues,setEditingQueues]=useState<string[]>([]);
  const creating=useRef(new Map<string,Promise<SessionRecord>>()), sendTails=useRef(new Map<string,Promise<unknown>>());
  const sending=editingQueues.includes(app.activeId),draftEdits=useRef(0);
  const currentImages=useRef(images);currentImages.current=images;
  const appendImages=(added:DraftImage[],text:string)=>{
    const next=[...currentImages.current,...added];
    checkImageBudget(text,next);
    draftEdits.current++;currentImages.current=next;setImages(next);
  };
  const [draftRoleId, setDraftRoleId] = useState<string>();
  const [changingRole, setChangingRole] = useState(false);
  const roles = app.state?.preferences.roles?.filter(role => role.id !== "default") || [];
  const role = roles.find(role => role.id === (record ? record.roleId : draftRoleId ?? app.state?.preferences.defaultRoleId));
  const changeRole = async (id?: string) => {
    if (id === role?.id) return;
    if (!record) { setDraftRoleId(id ?? "default"); return; }
    setChangingRole(true);
    try {
      await api(`/sessions/${record.id}/role`, { roleId: id ?? null });
      await app.refresh();
    } catch (error) { app.fail(error); }
    finally { setChangingRole(false); }
  };
  const [queueDrag, setQueueDrag] = useState<{id: string; targetId: string}>();
  const [composerReady, setComposerReady] = useState("");
  const [draftFiles,setDraftFiles]=useState<DraftFile[]>();
  const [conflict,setConflict]=useState(false);
  const [model, setModel] = useState("");const [thinking,setThinking]=useState<string>();const [changing,setChanging]=useState(false);
  const composerArea = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null); const follow = useRef(true),lastTop=useRef(0),returnFrame=useRef(0); const attach = useRef<HTMLInputElement>(null); const insertFiles=useRef<((files:File[])=>void)|null>(null); const draftRef = useRef(""); const pendingNew = useRef<string | undefined>(undefined);
  const scope=record?.id||workspace?.id;
  const lastComposerScope=useRef(scope);
  const editorMount=useRef({scope,key:scope});
  if(editorMount.current.scope!==scope){
    const adopting=record && pendingNew.current===record.id && editorMount.current.scope===workspace?.id;
    editorMount.current={scope,key:adopting||(!editorMount.current.scope&&!record)?editorMount.current.key:localId()};
  }
  const readingPositions=useRef(new Map<string,{top:number;messageId?:string;offset:number}>());
  const [atBottom,setAtBottom]=useState(true);
  const pauseFollow=useCallback(()=>{
    cancelAnimationFrame(returnFrame.current);returnFrame.current=0;follow.current=false;
    const el=scroll.current;if(el)setAtBottom(el.scrollHeight-el.scrollTop-el.clientHeight<100);
  },[]);
  const enteringMessage=useRef(""),outgoingRow=useRef<HTMLDivElement>(null);
  const interruptReturn=()=>{if(returnFrame.current)pauseFollow();};
  const backToLatest=()=>{
    const el=scroll.current;if(!el)return;
    if(record)readingPositions.current.delete(record.id);
    follow.current=true;setAtBottom(true);
    cancelAnimationFrame(returnFrame.current);returnFrame.current=0;
    const start=el.scrollTop,distance=el.scrollHeight-el.clientHeight-start;
    const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
    if(reduced||distance>2*el.clientHeight){
      el.scrollTop=el.scrollHeight;lastTop.current=el.scrollTop;
      const last=el.querySelector(`.${css["message-column"]}`)?.lastElementChild;
      const turn=last?.hasAttribute("data-message-id")?last:last?.previousElementSibling;
      if(!reduced)turn?.animate([{backgroundColor:"var(--dsw-alias-interactive-bg-hover)"},{backgroundColor:"transparent"}],{duration:180,easing:"ease-out"});
      return;
    }
    const started=performance.now(),duration=160+60*Math.min(1,distance/el.clientHeight);
    const move=(now:number)=>{
      const progress=Math.max(0,Math.min(1,(now-started)/duration)),bottom=el.scrollHeight-el.clientHeight;
      el.scrollTop=start+(bottom-start)*(1-(1-progress)**3);
      const reached=Math.abs(bottom-el.scrollTop)<=1;
      if(reached)el.scrollTop=bottom;
      lastTop.current=el.scrollTop;
      returnFrame.current=progress<1&&!reached?requestAnimationFrame(move):0;
    };
    returnFrame.current=requestAnimationFrame(move);
  };
  const hasTranscript=Boolean(snapshot?.messages.length||app.history?.length);
  useLayoutEffect(()=>{
    const el=scroll.current;
    if(!el||app.page!=="workbench")return;
    const position=record && readingPositions.current.get(record.id);
    follow.current=!position;
    if(position&&hasTranscript)el.scrollTop=position.top;
    const align=()=>{
      if(returnFrame.current)return;
      if(follow.current){
        el.scrollTop=el.scrollHeight;lastTop.current=el.scrollTop;
      }else if(record){
        const current=readingPositions.current.get(record.id);
        if(current?.messageId){
          const key=CSS.escape(current.messageId);
          const anchor=el.querySelector<HTMLElement>(`[data-message-id="${key}"],[data-message-time="${key}"]`);
          if(anchor){
            el.scrollTop+=anchor.getBoundingClientRect().top-el.getBoundingClientRect().top-current.offset;
            lastTop.current=current.top=el.scrollTop;
          }
        }
      }
      setAtBottom(follow.current||el.scrollHeight-el.scrollTop-el.clientHeight<100);
    };
    align();
    // Offscreen turns replace their estimated heights during layout, before paint.
    const observer=new ResizeObserver(align);
    observer.observe(el);if(el.firstElementChild)observer.observe(el.firstElementChild);
    return ()=>{observer.disconnect();cancelAnimationFrame(returnFrame.current);returnFrame.current=0;};
  },[record?.id,app.page,hasTranscript,Boolean(snapshot)]);
  useLayoutEffect(() => {
    setQueueDrag(undefined);
    const id = record?.id;
    setConflict(false);
    const display=(value:ComposerDraft)=>{setDraft(value.text);draftRef.current=value.text;setDraftFiles(value.files);setImages(value.images);currentImages.current=value.images;};
    const empty:ComposerDraft={text:"",files:[],images:[]};
    const previousScope=lastComposerScope.current;lastComposerScope.current=scope;
    if (!id) {if(previousScope&&previousScope!==scope)display(empty);setComposerReady("");return;}
    const flush = () => {
      const buffer=draftBuffers.get(id);
      if(buffer && useApp.getState().state?.sessions.some(r=>r.id===id))void saveDraft(id,buffer).catch(app.fail);
      if(draftBuffers.size>8)for(const [key,entry] of draftBuffers){
        if(key!==id&&!entry.conflict&&!entry.writing&&entry.saved===draftKey(entry.value))draftBuffers.delete(key);
        if(draftBuffers.size<=8)break;
      }
    };
    if (pendingNew.current===id) {
      pendingNew.current=undefined;draftBuffers.set(id,{value:empty,saved:draftKey(empty),version:0});setComposerReady(id);return flush;
    }
    const controller=new AbortController();
    const cached=draftBuffers.get(id);
    const initial=cached?.value??{text:record.draft||"",files:record.draftFiles,images:record.draftImages||[]};
    const buffer:DraftBuffer=cached??{value:initial,saved:draftKey(initial),version:record.draftVersion??0};
    draftBuffers.delete(id);draftBuffers.set(id,buffer);
    display(initial);setConflict(Boolean(cached?.conflict));setComposerReady(id);
    const revision=draftEdits.current;
    void api<ComposerDraft & {version:number}>(`/sessions/${id}/composer`,undefined,"GET",controller.signal).then(remote=>{
      if(controller.signal.aborted)return;
      if(draftBuffers.get(id)!==buffer)return;
      if(remote.version>=buffer.version&&revision===draftEdits.current&&!buffer.writing&&buffer.saved===draftKey(buffer.value)&&!buffer.conflict){
        buffer.value=remote;buffer.saved=draftKey(remote);buffer.version=remote.version;display(remote);
      }else{
        // Hydrate only attachments that still belong to the edited draft.
        const hydrated=currentImages.current.map(image=>image.data?image:remote.images.find(item=>item.id===image.id)??image);
        currentImages.current=hydrated;setImages(hydrated);
        if(remote.version>buffer.version&&!buffer.writing){buffer.conflict=true;setConflict(true);}
      }
    }).catch(error=>{if(!controller.signal.aborted)app.fail(error);});
    return ()=>{controller.abort();flush();};
  },[record?.id,workspace?.id]);
  const configuration=app.configuration?.sessionId===record?.id?app.configuration:undefined;
  useEffect(() => { if (record&&!changing) { setModel(configuration?.model||snapshot?.model||record.model||"");setThinking(configuration?.thinking||snapshot?.thinking||record.thinking); } }, [record?.id, record?.mode, snapshot?.model, snapshot?.thinking, record?.model, record?.thinking, configuration, changing]);
  useEffect(()=>{if(!record){setModel("");setThinking(undefined);}},[record?.id,workspace?.id,workspace?.path]);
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
  const children=record?app.state?.sessions.filter(s=>s.parentId===record.id)??[]:[];
  const childRecords=children.filter(s=>s.status==="running");
  const childBatch=children.filter(s=>s.parentToolCallId&&childRecords.some(c=>c.parentToolCallId===s.parentToolCallId));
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
    const context = t("网页元素\n页面：{0}\n选择器：{1}", capture.url, capture.selector);
    const text = draftRef.current ? `${draftRef.current}\n\n${context}` : context;
    const image: DraftImage = { type: "image", id: localId(), name: t("网页元素截图"), mimeType: "image/jpeg", data: capture.image };
    useApp.setState({ browserCapture: undefined });
    try { appendImages([image],text); } catch(error){app.fail(error);return;}
    draftRef.current = text;setDraft(text);
    requestAnimationFrame(() => {
      if (useApp.getState().activeId === capture.sessionId) composerArea.current?.querySelector<HTMLElement>(t("[role=\"textbox\"][aria-label=\"任务输入\"]"))?.focus();
    });
  }, [app.browserCapture, app.activeId, app.page, workspace?.id, composerReady, sending]);
  const history = !record && workspace ? (app.state?.sessions || []).filter(s=>s.workspaceId===workspace.id&&!s.parentId&&!s.archived).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)) : [];
  const setText = (text: string, files:DraftFile[] = []) => { if(text!==draftRef.current)draftEdits.current++;setDraft(text); draftRef.current = text; setDraftFiles(files); };
  const addFiles = async (files: File[]):Promise<string[]> => {
    const staged=files.map(file=>({
      file, image:["image/png","image/jpeg","image/webp","image/gif"].includes(file.type)
        ? {type:"image",id:localId(),mimeType:file.type,name:file.name} as DraftImage : undefined,
    }));
    if(!workspace && staged.some(item=>!item.image))throw Error(t("请先选择工作区，再添加文件。"));
    if(files.some(file=>file.size>10*1024*1024))throw Error(t("单个文件不能超过 10 MiB"));
    const pictures=staged.flatMap(({image})=>image?[image]:[]);
    checkImageBudget(draftRef.current,[...currentImages.current,...pictures],staged.reduce((n,{file,image})=>n+(image?4*Math.ceil(file.size/3):0),0));
    const paths:string[]=[];
    const sameDraft=()=>useApp.getState().activeId===app.activeId && useApp.getState().workspaceId===app.workspaceId;
    for(const {file,image} of staged){
      if(!sameDraft())return [];
      try {
        const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(Error(t("无法读取 {0}", file.name)));reader.readAsDataURL(file);});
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
  const modelUnavailable = Boolean(workspace && !snapshot?.model && !record?.model && (app.modelsError || !app.catalog?.models.length || app.loading || app.modelsLoading));
  const unauthenticatedModels = useMemo(()=>{
    if (!app.catalog) return [];
    const {providers, allModels, selection} = app.catalog;
    const providersWithoutAuth = new Set(providers.filter(p=>!p.configured).map(p=>p.id));
    return (allModels || []).filter(m=>providersWithoutAuth.has(m.provider) && selection?.[m.provider]?.includes(m.id));
  },[app.catalog]);
  const [longTask,setLongTask]=useState(false);
  const send = async (retry?:LocalSubmission, command?:string) => {
    if (!workspace) { onAddWorkspace(); return; } if (modelUnavailable || conflict || record && composerReady!==record.id) return; if (sending || changingRole) return;
    const {text,images:attachments,files}=retry?.draft??{text:command??draftRef.current,images:currentImages.current,files:draftFiles};
    if(!text.trim()&&!attachments.length || attachments.some(i=>!i.data&&i.cacheKey&&!i.missing))return;
    if (attachments.some(i => i.missing || !i.data)) { app.fail(t("图片附件已丢失，请移除缺失图片后再发送。草稿文本已保留。")); return; }
    const message: ChatMessage = {role:"user", timestamp:Date.now(), content:[{type:"text", text}, ...attachments]};
    let targetId = app.activeId;
    const stillHere = () => useApp.getState().activeId === targetId && useApp.getState().workspaceId === workspace.id;
    const waiting=targetId?sendTails.current.has(targetId):creating.current.has(workspace.id);
    const restored=app.submissions.find(s=>s.sessionId===targetId && s.workspaceId===workspace.id && s.restoredRevision===draftEdits.current && draftKey(s.draft)===draftKey({text:draft,images,files:draftFiles}));
    const clientId = retry?.id ?? restored?.id ?? localId();
    const outgoing:LocalSubmission={id:clientId,waiting,workspaceId:workspace.id,sessionId:targetId,message,draft:{text,images:attachments,files}};
    if(record)readingPositions.current.delete(record.id);
    cancelAnimationFrame(returnFrame.current);returnFrame.current=0;follow.current=true;
    enteringMessage.current=clientId;
    useApp.setState(s=>({submissions:[...s.submissions.filter(item=>item.id!==(retry||restored)?.id),outgoing]}));

    if(!retry || retry===restored){setText("");currentImages.current=[];setImages([]);}
    const revision=draftEdits.current;
    composerArea.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus({preventScroll:true});
    const original=targetId && draftBuffers.get(targetId);
    if(original&&!retry)original.value={text,images:attachments,files};
    const saved=original ? saveDraft(targetId,original).then(()=>undefined,error=>error as Error) : undefined;
    try {
      if(attachments.length)checkImageBudget(text,attachments);
      if (!targetId) {
        let creation=creating.current.get(workspace.id);
        if(!creation){
          creation=api<SessionRecord>("/sessions",{workspaceId:workspace.id,mode,model:selectedModelId,thinking:thinkingLevel,roleId:role?.id ?? null})
            .then(created=>{
              if(stillHere()){pendingNew.current=created.id;void app.select(created.id);setDraftMode(undefined);setDraftRoleId(undefined);}
              return created;
            }).finally(()=>creating.current.delete(workspace.id));
          creating.current.set(workspace.id,creation);
        }
        targetId=(await creation).id;
        useApp.setState(s=>({submissions:s.submissions.map(item=>item.id===clientId?{...item,sessionId:targetId}:item)}));
      }
      const previous=sendTails.current.get(targetId);
      const delivery=(async()=>{
        await previous?.catch(()=>{});
        const error=await saved;if(error)throw error;
        if(waiting)useApp.setState(s=>({submissions:s.submissions.map(item=>item.id===clientId?{...item,waiting:false}:item)}));
        if(draftBuffers.get(targetId)?.conflict)throw Error(t("其他窗口已更改草稿，本窗口的编辑已保留。"));
        return api<{message?:ChatMessage;queuedItem?:PendingPrompt;duplicate?:boolean}>(`/sessions/${targetId}/prompt`,{clientId,text,files,preserveDraft:true,images:attachments.map(({type,data,mimeType})=>({type,data,mimeType})),behavior:"followUp"});
      })();
      sendTails.current.set(targetId,delivery);
      const receipt=await delivery.finally(()=>{if(sendTails.current.get(targetId)===delivery)sendTails.current.delete(targetId);});
      const current=useApp.getState();
      if (receipt.duplicate) {
        useApp.setState(s=>({submissions:s.submissions.filter(item=>item.id!==clientId)}));
        if (stillHere()) await current.refresh().catch(current.fail);
        return;
      }
      if (current.submissions.some(s=>s.id===clientId)) {
        if (receipt.message && stillHere()) current.receive({type:"event",sessionId:targetId,data:{type:"message_start",clientId,message:receipt.message}});
        else if (receipt.queuedItem && current.state) {
          const item=receipt.queuedItem;
          current.receive({type:"state",data:{...current.state,sessions:current.state.sessions.map(r=>r.id===targetId?{...r,pending:[...(r.pending||[]).filter(p=>p.id!==item.id),item]}:r)}});
        } else useApp.setState(s=>({submissions:s.submissions.filter(item=>item.id!==clientId)}));
      }
    } catch (error) {
      if ((error as {uncertain?:boolean}).uncertain) {
        useApp.setState(s=>({submissions:s.submissions.filter(item=>item.id!==clientId)}));
        app.fail(error);return;
      }
      if(useApp.getState().submissions.some(s=>s.id===clientId)){
        const restore=(!retry || retry===restored) && stillHere() && revision===draftEdits.current && !draftRef.current && !currentImages.current.length;
        if(restore){setText(text,files);setImages(attachments);}
        useApp.setState(s=>({submissions:s.submissions.map(item=>item.id===clientId?{...item,failed:true,error:error instanceof Error?error.message:String(error),restoredRevision:restore?draftEdits.current:undefined}:item)}));
        if(stillHere() && draftBuffers.get(targetId)?.conflict)setConflict(true);
      }
    }
  };
  const queueAction = async (id: string, operation: "edit" | "send" | "delete" | "move", targetId?: string) => {
    if (!record || sending || changingRole || composerReady !== record.id) return;
    const sessionId = record.id; setEditingQueues(ids=>[...ids,sessionId]);
    try {
      const buffer=draftBuffers.get(sessionId);
      if(operation==="edit" && buffer){await saveDraft(sessionId,buffer);if(buffer.conflict){setConflict(true);return;}}
      const composer = await api<ComposerDraft & {version:number}>(`/sessions/${sessionId}/queue`, { operation, id, targetId, ...(operation === "edit" ? { draft, images, draftFiles, draftVersion:buffer?.version } : {}) });
      if (operation === "edit" && useApp.getState().activeId === sessionId) {
        setText(composer.text,composer.files); setImages(composer.images);
        draftBuffers.set(sessionId,{value:composer,saved:draftKey(composer),version:composer.version});
        requestAnimationFrame(()=>document.querySelector<HTMLElement>(t("[role=\"textbox\"][aria-label=\"任务输入\"]"))?.focus());
      }
    } catch (error) {
      const buffer=draftBuffers.get(sessionId);
      if(buffer && (error as {status?:number}).status===409){buffer.conflict=true;if(useApp.getState().activeId===sessionId)setConflict(true);}else app.fail(error);
    } finally { setEditingQueues(ids=>ids.filter(id=>id!==sessionId)); }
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
  const availableThinkingLevels=selectedModel?.thinkingLevels||(!changing&&configuration?.model===selectedModelId?configuration.thinkingLevels:undefined)||(sessionModelMatches?snapshot!.thinkingLevels:undefined);
  const thinkingLevels=availableThinkingLevels||[];
  const thinkingLoading=!availableThinkingLevels&&app.modelsLoading;
  const savedThinking=thinking||(!changing&&configuration?.model===selectedModelId?configuration.thinking:undefined)||(!changing&&sessionModelMatches?snapshot!.thinking:undefined)||(!changing?record?.thinking:undefined);
  const thinkingLevel=savedThinking&&thinkingLevels.includes(savedThinking)?savedThinking:selectedModel?.thinking||"off";
  const tasks = Math.max(record?.userTurns || 0, snapshot?.stats?.userMessages || 0);
  const {messages,rounds,calls,results}=useTranscript(snapshot?.messages??app.history,busy);
  const goalLines = snapshot?.widgets["pi-desk-goal"];
  const incomingDraft=record && composerReady!==record.id && pendingNew.current!==record.id ? draftBuffers.get(record.id)?.value??{text:record.draft||"",files:record.draftFiles} : undefined;
  const localMessages=app.submissions.filter(s=>s.workspaceId===workspace?.id && (s.sessionId===app.activeId || !app.activeId && s.sessionId===pendingNew.current));
  const outgoing=localMessages.at(-1);
  useLayoutEffect(()=>{
    const el=scroll.current;
    if(!el||enteringMessage.current!==outgoing?.id)return;
    enteringMessage.current="";
    if(follow.current)el.scrollTop=el.scrollHeight;
    if(!matchMedia("(prefers-reduced-motion: reduce)").matches)
      outgoingRow.current?.firstElementChild?.animate([{transform:"translateY(3px)"},{transform:"none"}],{duration:120,easing:"ease-out"});
  },[outgoing?.id]);
  const loadingHistory=app.loading&&!app.history&&!snapshot&&!outgoing;
  const lastUserId=messages.findLast(m=>m.role==="user")?.entryId;
  const turns=useMemo(()=>rounds.map((round,index)=>{
        if(round[0].role==="compactionSummary")return <Message key={round[0].entryId||round[0].timestamp} message={round[0]} calls={calls} results={results}/>;
        return <ConversationTurn key={round[0].timestamp??round[0].entryId??index} round={round} defer={messages.length>40&&index<rounds.length-2}>{()=>{
        const last=round.findLast(m=>m.role==="assistant"),finished=index<rounds.length-1||!busy;
        const output=round.filter(m=>m.role!=="user").map(message=>{
          const parts=traceParts(message),activity=parts.some(p=>p.type!=="text"&&p.type!=="image");
          const reply=message===last && (Boolean(message.errorMessage) || (
            !parts.some(p=>p.type==="toolCall") && parts.some(p=>p.type==="image" || p.type==="text"&&p.text?.trim())
          ));
          return {message,reply,activity:activity||!reply};
        });
        const status=!finished?t("正在处理"):record?.outcome==="interrupted"&&index===rounds.length-1?t("已中断"):last?.stopReason==="aborted"||record?.status==="paused"&&index===rounds.length-1?t("已暂停"):(last?.stopReason==="length"||index===rounds.length-1&&record?.outcome==="truncated")?t("达到输出上限"):last?.errorMessage||record?.status==="error"&&index===rounds.length-1?t("需要处理"):t("已完成");
        const start=(round[0].role==="user"?round[0]:messages.slice(0,messages.indexOf(round[0])).findLast(m=>m.role==="user"))?.timestamp,end=last?.completedAt??(last?.timestamp!==undefined&&last.durationMs!==undefined?last.timestamp+last.durationMs:undefined);
        const elapsed=index===rounds.length-1&&snapshot?.metrics?.durationMs!==undefined&&end!==undefined&&Date.parse(snapshot.metrics.endedAt||"")>=end?snapshot.metrics.durationMs:start!==undefined&&end!==undefined&&end>=start?end-start:undefined;
        const duration=elapsed===undefined?"":elapsed<60000?t("{0} 秒", Math.max(1,Math.round(elapsed/1000))):t("{0} 分 {1} 秒", Math.floor(elapsed/60000), Math.floor(elapsed%60000/1000));
        const label=`${status}${finished&&duration?t("，用时 {0}", duration):""}`;
        const render=(message:ChatMessage,i:number,activityOnly=false,footer?:ChatMessage[])=> <Message key={`${message.role}/${message.toolCallId||""}/${message.timestamp??message.entryId??i}/${activityOnly?i:""}`} message={message} sessionId={record?.id} cwd={record?.cwd} canResend={message.role==="user"&&Boolean(message.entryId)&&message.entryId===lastUserId} execution={snapshot?.execution} activityOnly={activityOnly} footer={footer} busy={busy} calls={calls} results={results}/>;
        return <>
          {round[0].role==="user"&&render(round[0],0)}
          {output.length>0&&<TurnOutput label={label} finished={finished} hasActivity={output.some(item=>item.activity)}>
            {showActivity=>output.map(({message,reply},i)=>(reply||showActivity)&&render(message,i,!reply,finished&&reply?round:undefined))}
          </TurnOutput>}
        </>;
        }}</ConversationTurn>;
      }),[rounds,messages,busy,record?.id,record?.cwd,record?.status,record?.outcome,snapshot?.metrics,snapshot?.execution,lastUserId,calls,results]);
  return <section id="panel-workbench" role="tabpanel" aria-labelledby="tab-workbench" className={classes("conversation")} hidden={app.page!=="workbench"}>
    <div className={css["message-stage"]}>
    {!loadingHistory&&<ConversationOutline key={record?.id} messages={messages} scroll={scroll} onNavigate={pauseFollow}/>}
    <div className={classes("messages")} data-transcript={messages.length>0||undefined} ref={scroll} onWheelCapture={e=>{if(!e.ctrlKey&&(returnFrame.current||follow.current&&e.deltaY<0))pauseFollow();}} onPointerDown={interruptReturn} onTouchMove={interruptReturn} onKeyDown={interruptReturn} onScroll={e=>{
      const el=e.currentTarget;
      if(!el.clientHeight||!el.hasAttribute("data-transcript")||el.scrollTop===lastTop.current)return;
      const gap=el.scrollHeight-el.scrollTop-el.clientHeight;
      if(!returnFrame.current){
        if(gap<=1)follow.current=true;
        else if(el.scrollTop<lastTop.current)follow.current=false;
        setAtBottom(follow.current||gap<100);
      }
      if(record){
        if(follow.current)readingPositions.current.delete(record.id);
        else {
          const turns=el.querySelector(`.${css["message-column"]}`)!.children,top=el.getBoundingClientRect().top;
          // Find the first visible turn without walking the entire transcript on scroll.
          let lo=0,hi=turns.length;
          while(lo<hi){
            const mid=(lo+hi)>>>1;
            if(turns[mid].getBoundingClientRect().bottom<=top)lo=mid+1;else hi=mid;
          }
          const anchor=turns[lo] as HTMLElement|undefined;
          readingPositions.current.set(record.id,{top:el.scrollTop,messageId:anchor?.dataset.messageId,offset:anchor?anchor.getBoundingClientRect().top-top:0});
        }
      }
      lastTop.current=el.scrollTop;
    }}>
      <RecentTranscript id={app.activeId}>{loadingHistory ? <Empty icon={LoaderCircle} title={t("正在加载会话…")} /> : !messages.length && !outgoing ? <div className={classes("welcome")}><h1>{t("从想法，到实现")}</h1>{!record&&workspace&&<section className={css["workspace-history"]} aria-label={t("{0} 的历史会话", workspace.name)}><header><h2>{t("历史会话")}</h2><span>{history.length} {t("个")}</span></header>{history.length?<><div className={css["workspace-history-list"]} role="radiogroup" aria-label={t("选择历史会话")}>{history.slice(0,historyLimit).map(session=><label key={session.id} title={session.title}><input type="radio" name="workspace-history" aria-label={t("打开会话：{0}", session.title)} checked={app.activeId===session.id} onChange={()=>void app.select(session.id)}/><span>{session.title}</span><small>{relativeTime(session.updatedAt)}</small></label>)}</div>{history.length>historyLimit&&<Button variant="ghost" size="sm" aria-label={t("展开 {0} 的更多历史会话", workspace.name)} onClick={()=>onHistoryLimitChange(historyLimit+10)}><ChevronDown size={12}/>{t("展开更多（剩余")} {history.length-historyLimit} {t("条）")}</Button>}{historyLimit>10&&<Button variant="ghost" size="sm" aria-label={t("收起 {0} 的历史会话", workspace.name)} onClick={()=>onHistoryLimitChange(10)}><ArrowUp size={12}/>{t("收起")}</Button>}</>:<p>{t("这个工作区还没有历史会话。")}</p>}</section>}</div> : <div className={classes("message-column")}>{turns}{busy && (snapshot?.execution?.retry || !rounds.at(-1)?.some(m=>m.role==="assistant" && (m.errorMessage || m.content?.length))) && <RunningIndicator retry={snapshot?.execution?.retry}/>}
        {localMessages.map(item=><div key={item.id} ref={item===outgoing?outgoingRow:undefined} className={css["conversation-turn"]} data-message-role="user" data-message-id={item.id}><Message message={item.message} readOnly calls={calls} results={results}/><small title={item.error} className={item.failed?css["inline-error"]:css.muted} role="status">{item.failed?t("发送失败"):item.waiting?t("等待发送"):t("发送中…")}</small>{item.failed&&<Button size="sm" variant="ghost" disabled={sending||conflict} onClick={()=>void send(item)}>{t("重试")}</Button>}</div>)}
      </div>}</RecentTranscript>
    </div>{(messages.length>0||outgoing)&&<Button className={css["jump-latest"]} data-visible={!atBottom||undefined} disabled={atBottom} variant="outline" size="sm" onClick={backToLatest}><ChevronDown size={14}/>{t("回到最新")}</Button>}</div>
    {childRecords.length > 0 && <div className={classes("child-strip")}><GitFork size={14} /><span>{childBatch.length>1?t("{0}/{1} 已结束",childBatch.filter(c=>!!c.outcome).length,childBatch.length):t("子任务")}</span>{childRecords.map(child => <SubagentEntry key={child.id} child={child} compact/>)}</div>}
    <div ref={composerArea} className={classes("composer-area")} onCompositionStartCapture={()=>{draftEdits.current++;}}><QuestionCard key={question?.id} request={question} focusTarget={questionTarget?.id === question?.id ? questionTarget : undefined}/><div className={css["composer-context"]} role="group" aria-label={t("任务项目、运行模式与角色")}><Menu label={t("选择工作区")} buttonProps={{title:record?.cwd||workspace?.path}} trigger={<><FolderOpen size={14}/><span>{workspace?.name||t("选择工作区")}</span><ChevronDown size={12}/></>}>{record&&<MenuLabel>{t("切换项目以新建任务")}</MenuLabel>}<MenuItem onClick={onAddWorkspace}><Plus size={14}/>{t("添加工作区")}</MenuItem>{app.state?.workspaces.filter(w=>!w.hidden).map(w=><MenuItem key={w.id} selected={w.id===workspace?.id} onClick={()=>{if(w.id!==workspace?.id)openWorkspace(w.id);}} title={w.path}><span className={css["workspace-option-name"]}>{w.name}</span></MenuItem>)}</Menu><AgentModeMenu mode={mode} onChange={onModeChange} disabled={busy||sending}/><Menu label={t("选择角色")} buttonProps={{disabled:busy||sending||changingRole,title:busy?t("等待当前运行结束后切换角色"):role?.name}} trigger={<><span>{role ? t("角色：{0}", role.id==="default"?defaultRoleName:role.name) : defaultRoleName}</span><ChevronDown size={12}/></>}>
      <MenuItem selected={!role} onClick={()=>void changeRole()}>{defaultRoleName}</MenuItem>
      {roles.map(item=><MenuItem key={item.id} title={item.name} selected={role?.id===item.id} onClick={()=>void changeRole(item.id)}><span className={css["workspace-option-name"]}>{item.name}</span></MenuItem>)}
    </Menu></div>
    {workspace && (app.modelsError || !app.modelsLoading && !snapshot?.model && !app.catalog?.models.length) &&
      <div className={css["composer-model-status"]} role={app.modelsError?"alert":"status"}>
        <span>{app.modelsError || t("尚无可用模型。请接入供应商并启用模型。")}</span>
        {app.modelsError ? <Button size="sm" variant="outline" onClick={()=>void app.loadModels().catch(()=>{})}>{t("重新加载模型")}</Button>
          : <Button size="sm" variant="outline" onClick={onSettings}>{t("模型设置")}</Button>}
      </div>}
    <PendingTools names={snapshot?.resources.pendingTools}/>
    {longTask&&<LongGoalDialog draft={draft} onClose={()=>setLongTask(false)} onStart={command=>{setLongTask(false);void send(undefined,command);}}/>}
    {record&&<GoalCard key={`goal-${record.id}`} record={record} lines={goalLines??[]} eligible={!!snapshot?.widgets["pi-desk-goal-resume"]?.length}/>}
    <TodoList key={`todo-${record?.id}`} lines={snapshot?.widgets["pi-desk-todo"] ?? []}/>
    {Boolean(record?.pending?.length) && <section className={css["queued-inputs"]} aria-label={t("待发送队列")}><div className={css["queue-heading"]}><Workflow size={12}/><span>{t("待发送 ·")} {record!.pending!.length}</span></div><div className={css["queue-items"]}>{record!.pending!.map((item,index)=><div className={css["queued-input"]} key={item.id} data-dragging={queueDrag?.id===item.id||undefined} data-drop-position={queueDrag?.targetId===item.id&&queueDrag.id!==item.id?(record!.pending!.findIndex(p=>p.id===queueDrag.id)<index?"after":"before"):undefined}
        onDragOver={e=>{if(!queueDrag||sending)return;e.preventDefault();e.dataTransfer.dropEffect="move";if(queueDrag.targetId!==item.id)setQueueDrag({...queueDrag,targetId:item.id});}}
        onDrop={e=>{if(!queueDrag)return;e.preventDefault();const id=queueDrag.id;setQueueDrag(undefined);if(id!==item.id)void queueAction(id,"move",item.id);}}>
        <Menu label={t("调整第 {0} 条待发送消息顺序", index+1)} className={css["queue-sort-handle"]} trigger={<GripVertical size={14}/>} buttonProps={{title:t("拖动排序，或点击上移 / 下移"),draggable:!sending,disabled:sending||record!.pending!.length<2,onDragStart:e=>{e.dataTransfer.setData("application/x-pi-desk-queue",item.id);e.dataTransfer.effectAllowed="move";setQueueDrag({id:item.id,targetId:item.id});},onDragEnd:()=>setQueueDrag(undefined)}}><MenuItem disabled={sending||index===0} onClick={()=>void queueAction(item.id,"move",record!.pending![index-1].id)}>{t("上移")}</MenuItem><MenuItem disabled={sending||index===record!.pending!.length-1} onClick={()=>void queueAction(item.id,"move",record!.pending![index+1].id)}>{t("下移")}</MenuItem></Menu><span className={css["queue-text"]} title={item.text}><small>{index+1}.</small><span>{item.text||t("图片任务")}</span>{item.images.length>0&&<small>{item.images.length} {t("张图片")}</small>}{item.paused&&<small>{t("已暂停")}</small>}</span><div className={css["queue-actions"]}><IconButton icon={Edit} label={t("重新编辑第 {0} 条待发送消息", index+1)} disabled={sending||composerReady!==record!.id} onClick={()=>void queueAction(item.id,"edit")}/><IconButton icon={ArrowUp} label={t("立即发送第 {0} 条待发送消息", index+1)} title={t("立即发送，在当前工具调用结束后处理")} disabled={sending} onClick={()=>void queueAction(item.id,"send")}/><IconButton icon={Trash2} label={t("删除第 {0} 条待发送消息", index+1)} disabled={sending} onClick={()=>void queueAction(item.id,"delete")}/></div></div>)}</div></section>}<div className={classes("composer")} onDragOver={e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); insertFiles.current?.(Array.from(e.dataTransfer.files)); } }}>
      {images.length > 0 && <div className={classes("attachment-list")}>{images.map((image,i) => <div key={image.id}>{image.missing ? <span className={classes("inline-error")}>{t("图片丢失：")}{image.name}</span> : image.data ? <ImagePreview src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} /> : <span role="status">{image.name} · {t("加载中")}</span>}<IconButton icon={X} label={t("移除 {0}", image.name)} onClick={() => setImages(images.filter((_,j) => i !== j))} /></div>)}</div>}
      {conflict&&<div className={css["draft-conflict"]} role="alert"><span>{t("其他窗口已更改草稿，本窗口的编辑已保留。")}</span><div><Button size="sm" onClick={()=>void resolveDraft(true)}>{t("保存此窗口草稿")}</Button><Button size="sm" variant="outline" onClick={()=>void resolveDraft(false)}>{t("使用最新草稿")}</Button></div></div>}
      <Editor key={editorMount.current.key} workspaceId={workspace?.id} insertFiles={insertFiles} value={incomingDraft?incomingDraft.text:draft} files={incomingDraft?incomingDraft.files:draftFiles} disabled={sending||Boolean(record&&composerReady!==record.id&&pendingNew.current!==record.id)} commands={commands} onChange={setText} onSend={()=>void send()} onFiles={addFiles} onError={app.fail} placeholder={busy?t("补充说明或创建下一条任务，/ 调用指令"):t("发消息或创建任务，/ 调用指令")}/>
      <div className={classes("composer-controls")}><div className={classes("composer-leading")}><Menu label={t("添加文件或调用指令")} trigger={<Plus size={18}/>}><MenuItem disabled={sending} onClick={()=>attach.current?.click()}><Paperclip size={16}/>{t("添加文件或图片")}</MenuItem><MenuSeparator/><MenuLabel>{t("调用指令")}</MenuLabel>{(prompts||[]).map(prompt=><MenuItem key={prompt.name} onClick={()=>setText("/"+prompt.name+" ")}>/{prompt.name}</MenuItem>)}{commands.some(command=>command.name==="goal")&&<><MenuItem disabled={busy||sending||changingRole||modelUnavailable||conflict||!workspace||!!images.length||!!draftFiles?.length||record?.outcome==="interrupted"||!!goalLines?.length} onClick={()=>setLongTask(true)}><Sparkles size={16}/>{t("长期任务")}</MenuItem><MenuItem onClick={()=>setText("/goal ")}><Sparkles size={16}/>{t("设置目标 /goal")}</MenuItem></>}{commands.some(command=>command.name==="todo")&&<MenuItem onClick={()=>setText("/todo")}><List size={16}/>{t("待办 /todo")}</MenuItem>}</Menu></div><div className={classes("composer-options")}><Menu label={t("选择模型")} buttonProps={{"aria-busy":changing}} trigger={<><span>{selectedModel?.name||t("选择模型")}</span>{!thinkingLoading&&thinkingLevels.length>0&&thinkingLevel!=="off"&&<small>{thinkingLabel(thinkingLevel)}</small>}{changing&&<small role="status">{t("保存中")}</small>}<ChevronDown size={12}/></>}><Menu label={t("模型")} buttonProps={{disabled:changing||sending}} trigger={<><span>{t("模型")}</span><span className={css["model-menu-value"]}>{selectedModel?.name||t("未选择")}</span><ChevronRight size={14}/></>}>{app.catalog?.models.map(m=><MenuItem key={`${m.provider}/${m.id}`} selected={selectedModelId===`${m.provider}/${m.id}`} disabled={changing||sending} onClick={()=>{const value=`${m.provider}/${m.id}`;if(value!==selectedModelId){if(record)void change({model:value});else setModel(value);}}}>{m.name}<small>{m.provider}</small></MenuItem>)}{unauthenticatedModels.map(m=><MenuItem key={`${m.provider}/${m.id}`} disabled>{m.name}<small>{m.provider} {t("· 未认证")}</small></MenuItem>)}{!app.catalog?.models.length&&<MenuLabel>{app.modelsLoading?t("正在加载模型…"):app.modelsError?t("模型加载失败"):t("尚无可用模型")}</MenuLabel>}<MenuSeparator/><MenuItem onClick={onSettings}><Settings2 size={14}/>{t("模型设置")}</MenuItem></Menu><Menu label={t("推理等级")} buttonProps={{disabled:thinkingLoading||sending||!thinkingLevels.length,"aria-busy":thinkingLoading||changing}} trigger={<><span>{t("推理等级")}</span><span className={css["model-menu-value"]}>{thinkingLoading?t("加载中"):thinkingLevels.length?thinkingLabel(thinkingLevel):app.modelsError?t("加载失败"):t("不可用")}</span>{changing&&<small role="status">{t("保存中")}</small>}<ChevronRight size={14}/></>}>{thinkingLevels.map(level=><MenuItem key={level} selected={thinkingLevel===level} disabled={changing||sending} onClick={()=>{if(level!==(record?savedThinking:thinkingLevel)){if(record)void change({thinking:level});else setThinking(level);}}}>{thinkingLabel(level)}</MenuItem>)}</Menu></Menu><input type="file" ref={attach} hidden multiple onChange={e=>{insertFiles.current?.(Array.from(e.target.files||[]));e.target.value="";}}/>{(busy||childRecords.length>0)&&<button className={classes("send-button stop-button")} aria-label={t("停止运行及所有子任务")} onClick={()=>record&&void api(`/sessions/${record.id}/stop`,{}).catch(app.fail)}><Square size={16}/></button>}{(!busy||draft.trim()||images.length>0)&&<button className={classes("send-button")} aria-label={busy?t("加入发送队列"):t("发送任务")} disabled={sending||changingRole||conflict||modelUnavailable||images.some(i=>!i.data&&i.cacheKey&&!i.missing)||!draft.trim()&&!images.length} onClick={()=>void send()}>{sending?<LoaderCircle size={18} className={classes("spin")}/>:<ArrowUp size={22}/>}</button>}</div></div>
    </div>
      {record && (snapshot||app.loading) && <Stats key={record.id} snapshot={snapshot} tasks={tasks} />}
    </div>

  </section>;
}

function FileChanges({messages,cwd,summary}:{messages:ChatMessage[];cwd?:string;summary?:boolean}) {
  const [review,setReview]=useState(false);
  const root=cwd?.replaceAll("\\","/").replace(/\/?$/,"/")||"";
  const results=new Map(messages.filter(m=>m.role==="toolResult"&&!m.isError).map(m=>[m.toolCallId,m]));
  const files=new Map<string,{edit:number;write:number;added:number;removed:number;diffs:string[]}>();
  for(const message of messages) for(const part of Array.isArray(message.content)?message.content:[]) {
    if(part.type!=="toolCall" || !part.id || !["edit","write"].includes(part.name||"") || !results.has(part.id)) continue;
    const args=part.arguments as {path?:string;file_path?:string;content?:string};
    const path=(args?.path||args?.file_path)?.replaceAll("\\","/");if(!path)continue;
    const key=/^(?:[a-z]:\/|\/|~\/)/i.test(path)?path:root+path.replace(/^\.\//,"");
    const file=files.get(key)||{edit:0,write:0,added:0,removed:0,diffs:[]};
    if(summary){files.set(key,file);continue;}
    if(part.name==="edit")file.edit++;else file.write++;
    const diff=results.get(part.id)?.details?.diff;
    if(diff){
      file.diffs.push(diff);
      file.added+=diff.match(/^\+/gm)?.length||0;
      file.removed+=diff.match(/^-/gm)?.length||0;
    }else if(part.name==="write"&&typeof args.content==="string"){
      const content=args.content.replace(/\r\n?/g,"\n"),lines=content?content.replace(/\n$/,"").split("\n"):[];
      file.added+=lines.length;
      file.diffs.push(t("整文件写入内容\n@@ -0,0 +{0},{1} @@\n", lines.length?1:0, lines.length)+lines.map(line=>"+"+line).join("\n"));
    }
    files.set(key,file);
  }
  if(!files.size)return null;
  const title=files.size===1?t("已编辑 1 个文件"):t("已编辑 {0} 个文件",files.size);
  if(summary)return <details><summary>{title}</summary>{Array.from(files.keys(),path=><div key={path}>{path}</div>)}</details>;
  let added=0,removed=0;
  const rows=[...files].map(([path,file])=>{
    added+=file.added;removed+=file.removed;
    const relative=path.startsWith(root)?path.slice(root.length):path,slash=relative.lastIndexOf("/")+1;
    const actions=[file.edit?t("编辑 {0} 次",file.edit):"",file.write?t("写入 {0} 次",file.write):""].filter(Boolean).join(" · ");
    const open=()=>{if(review)setReview(false);previewFile(path,file.diffs.join("\n\n"));};
    const row=<button type="button" key={path} title={path+"\n"+actions} aria-label={t("预览文件：{0}",path)} onClick={open}>
      <span><small>{relative.slice(0,slash)}</small>{relative.slice(slash)}</span>
      <ins>+{file.added}</ins><del>−{file.removed}</del>
    </button>;
    return {path,relative,file,open,row};
  });
  return <section className={css["changed-files"]} aria-label={t("本轮修改文件")}>
    <header>
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <rect x="2" y="2" width="16" height="16" rx="3"/><path d="M7.5 8h5M10 5.5v5M7.5 14h5"/>
      </svg>
      <div><strong>{title}</strong><div><ins>+{added}</ins> <del>−{removed}</del></div></div>
      <Button variant="outline" size="sm" onClick={()=>setReview(true)}>{t("查看变更")}</Button>
    </header>
    {rows.slice(0,3).map(item=>item.row)}
    {rows.length>3&&<details data-more-files><summary><span>{t("再显示 {0} 个文件",rows.length-3)}</span><span>{t("收起")}</span><ChevronDown size={14}/></summary>{rows.slice(3).map(item=>item.row)}</details>}
    {review&&<Dialog open onOpenChange={()=>setReview(false)}><DialogContent className={css["changes-preview"]}>
      <DialogTitle>{title}</DialogTitle>
      {rows.map(({path,relative,open,file})=><div key={path}>
        <Button variant="ghost" onClick={open}>{relative}<ChevronRight size={14}/></Button>
        {file.diffs.length>0&&<Code text={file.diffs.join("\n\n")} path={path} diff/>}
      </div>)}
    </DialogContent></Dialog>}
  </section>;
}
function openSubagent(id:string) {if(useApp.getState().subagentId!==id)useApp.setState({subagentId:id,subagentSnapshot:undefined,browserRequest:undefined,followBrowser:useApp.getState().agentTab?false:undefined});}
function sessionStatus(child:SessionRecord) {
  return child.outcome==="interrupted"?t("已中断"):child.outcome==="cancelled"?t("已取消"):child.outcome==="truncated"?t("达到输出上限"):child.status==="idle"&&!child.outcome&&!child.sessionPath?t("等待执行"):{running:t("执行中"),idle:t("已完成"),paused:t("已暂停"),error:t("失败")}[child.status];
}
function ChildUsage({child,stats=child.lastStats}:{child:SessionRecord;stats?:SessionRecord["lastStats"]}){
  const run=child.lastRun;
  return <small>{child.status==="running"?<Elapsed start={Date.parse(run?.startedAt??child.createdAt)}/>:time(run?.durationMs)} · {(stats?.tokens.total??0).toLocaleString()} tok · {t("{0} 次工具调用",stats?.toolCalls??0)}</small>;
}
function SubagentEntry({ child, compact = false }: { child: SessionRecord; compact?: boolean }) {
  const status = sessionStatus(child);
  const waiting = useApp(s => s.requests.some(request => questionSessions(request, s.state?.sessions).some(r => r.id === child.id)));
  const progress = useApp(s => s.subagentProgress[child.id]);
  const summary = waiting ? t("待回复") : child.status === "running" ? progress : undefined;
  return <button type="button" aria-label={t("查看子任务：{0}{1}", child.title, summary ? `，${summary}` : compact ? "" : `，${status}`)} onClick={() => openSubagent(child.id)}>
    <span className={classes(`tiny-dot ${child.status}`)} aria-hidden="true"/>
    <span className={css["subagent-entry"]}><span>{child.title}</span>{summary && <small title={summary}>{summary}</small>}{!compact&&<ChildUsage child={child}/>}</span>
    {!compact && !waiting && <small>{status}</small>}<ChevronRight size={12} aria-hidden="true"/>
  </button>;
}
function SubagentCall({call,result,parentId}:{call:Content;result?:ChatMessage;parentId:string}) {
  const app=useApp(({state})=>({state}));
  let outcomes:{id?:string;status?:string;result?:string;started?:boolean;reused?:boolean}[]=[];
  try {const content=typeof result?.content==="string"?result.content:result?.content.filter(part=>part.type==="text").map(part=>part.text).join("\n");const value=JSON.parse(content||"[]");outcomes=(Array.isArray(value)?value:[value]).filter(item=>item && typeof item==="object");}catch{}
  const ids=outcomes.map(item=>item.id);
  const children=(app.state?.sessions||[]).filter(record=>record.parentId===parentId&&(record.parentToolCallId===call.id&&Boolean(call.id)||ids.includes(record.id)));
  return <div className={classes("tool-call subagent-call")}><button type="button" disabled={!children.length} aria-label={t("查看 subagent 对话")} onClick={()=>openSubagent(children[0].id)}><GitFork size={14}/><code>subagent</code><span>{children.length?children.length===1?t("{0} 个子任务",1):t("{0}/{1} 已结束",children.filter(c=>c.status==="paused"||c.status==="error"||!!c.outcome).length,children.length):result?.isError?t("委派失败"):result?t("委派已结束"):t("正在创建子任务…")}</span><ChevronRight size={14}/></button>{children.map(child=><SubagentEntry key={child.id} child={child}/>)}
    {outcomes.map((item,index)=>(item.status==="skipped"||item.started===false||item.reused)&&<p key={index}>{t("第")} {index+1} {t("项 ·")} {item.result}</p>)}
    {result?.isError&&<p role="alert" className={css["inline-error"]}>{typeof result.content==="string"?result.content:result.content.map(part=>part.text||"").join("\n")}</p>}</div>;
}
function RunningIndicator({retry,children=t("正在处理任务…")}:{retry?:TraceEntry;children?:ReactNode}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{if(!retry)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[retry?.id]);
  const data=retry?.data as {attempt:number;maxAttempts:number;delayMs:number;errorMessage:string}|undefined;
  const seconds=data?Math.max(0,Math.ceil((Date.parse(retry!.at)+data.delayMs-now)/1000)):0;
  const spinner=<LoaderCircle size={14} className={css.spin}/>;
  return <div role="status" className={css["running-indicator"]}>{data?
    <details className={css.thinking}><summary>{spinner}{seconds>0?t("{0} 秒后重试（{1}/{2}）",seconds,data.attempt,data.maxAttempts):t("正在重试（{0}/{1}）",data.attempt,data.maxAttempts)}<ChevronDown size={12}/></summary>
      <div>{data.errorMessage}</div>
    </details>:<>{spinner}<span>{children}</span></>}</div>;
}
function Elapsed({start}:{start:number}){
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  return <>{time(Math.max(0,now-start))}</>;
}
function PendingTools({names}:{names?:string[]}) {
  const pending=names?.filter(name=>!name.startsWith("MCP · "));
  return pending?.length?<div className={css["tool-status"]}><RunningIndicator>{t("正在连接工具 {0}，其他工具可正常使用",new Intl.ListFormat(document.documentElement.lang||"zh-CN").format(pending))}</RunningIndicator></div>:null;
}
function McpStatus({snapshot}:{snapshot?:ReturnType<typeof useApp.getState>["snapshot"]}) {
  const [retry,setRetry]=useState("");
  const servers=snapshot?.mcp;
  if(!snapshot||!servers?.length)return null;
  const ready=servers.filter(s=>s.state==="connected").length;
  const labels={connecting:t("连接中"),connected:t("已就绪"),failed:t("连接失败"),"needs-auth":t("需要登录"),disconnected:t("已断开")};
  return <Menu role="dialog" align="end" label={t("MCP 连接状态")} className={classes("stats-pill mcp-trigger")} panelClassName={css["stats-panel"]} trigger={<Plugin size={16}/>}>
    <div className={css["stats-heading"]}>{t("MCP 连接状态")}<strong>{ready}/{servers.length} {t("已就绪")}</strong></div>
    {servers.map(s=><div key={s.name} className={css["mcp-server"]}>
      <strong>{s.name}</strong><span data-state={s.state}>{labels[s.state]}</span>
      <div>{s.state==="connected"&&<>{t("{0} 个工具",s.tools)} · </>}{s.durationMs===undefined?<Elapsed start={s.startedAt}/>:time(s.durationMs)}
        {s.error&&<div className={css["inline-error"]}>{s.error}</div>}
      </div>
      {s.state!=="connected"&&s.state!=="connecting"&&<Button size="sm" variant="outline" disabled={!!retry} aria-label={t("重新连接 {0}",s.name)} onClick={async()=>{
        setRetry(s.name);
        try{await api("/sessions/"+snapshot.record.id+"/mcp-reconnect",{name:s.name});}catch(e){useApp.getState().fail(e);}finally{setRetry("");}
      }}>{retry===s.name?<LoaderCircle className={css.spin} size={13}/>:<RotateCcw size={13}/>}{t("重连")}</Button>}
      {s.waitingSince!==undefined&&<RunningIndicator>{t("正在等待 MCP · {0}",s.name)} · <Elapsed start={s.waitingSince}/></RunningIndicator>}
    </div>)}
  </Menu>;
}
function SubagentPanel({onClose}:{onClose?:()=>void}) {
  const app=useApp(({snapshot,traces,...subagent})=>subagent),id=app.subagentId,snapshot=app.subagentSnapshot,record=app.state?.sessions.find(record=>record.id===id);
  const [error,setError]=useState("");const scroll=useRef<HTMLDivElement>(null),follow=useRef(true);
  useEffect(()=>{const controller=new AbortController();setError("");follow.current=true;let request=0;const load=()=>{const token=++request,before=useApp.getState().subagentSnapshot;return api<NonNullable<typeof snapshot>>(`/sessions/${id}`,undefined,"GET",controller.signal).then(value=>{const current=useApp.getState();if(!controller.signal.aborted&&request===token&&current.subagentId===id&&current.subagentSnapshot===before){setError("");useApp.setState({subagentSnapshot:value});}}).catch(error=>{if(!controller.signal.aborted&&request===token)setError(error.message);});};void load();const reconnect=()=>{if(document.visibilityState==="visible")void load();};window.addEventListener("focus",reconnect);return()=>{controller.abort();window.removeEventListener("focus",reconnect);};},[id,app.connected]);
  useEffect(()=>{if(follow.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[snapshot]);
  useEffect(()=>{if(record?.unread&&document.visibilityState==="visible")void api(`/sessions/${id}/read`,{}).catch(app.fail);},[id,record?.unread]);
  const {messages,calls,results}=useTranscript(snapshot?.messages,record?.status==="running");
  const [retrying,setRetrying]=useState(false);
  const retry=async()=>{
    if(!record||retrying)return;
    if(!record.readOnly&&!window.confirm(t("请先核对上次写入和外部操作。确认仅重试此子任务？")))return;
    setRetrying(true);
    try {const next=await api<{id:string}>(`/sessions/${id}/retry`,{verified:true});if(useApp.getState().subagentId===id)openSubagent(next.id);}
    catch(e){app.fail(e);}finally{setRetrying(false);}
  };
  const active=record&&(record.status==="running"||record.status==="idle"&&!record.outcome&&!record.sessionPath);
  return <aside className={classes("inspector subagent-panel")} aria-label={t("子 Agent 对话")}><header><div><strong>{record?.title||t("子 Agent")}</strong><small>{record&&sessionStatus(record)}{snapshot?.model?` · ${snapshot.model}`:""}</small>{record&&<ChildUsage child={record} stats={snapshot?.stats}/>}</div>
    {record?.retryId?<Button variant="outline" size="sm" onClick={()=>openSubagent(record.retryId!)}>{t("查看重试")}</Button>:
      record&&["failed","truncated","interrupted"].includes(record.outcome??"")&&<Button variant="outline" size="sm" disabled={retrying||record.resuming} onClick={()=>void retry()}>{t("重试子任务")}</Button>}
    {active&&<Button variant="outline" size="sm" aria-label={t("停止此子任务")} onClick={()=>void api("/sessions/"+id+"/stop",{}).catch(app.fail)}><Square size={12}/>{t("停止")}</Button>}
    <McpStatus snapshot={snapshot}/>
    {onClose&&<IconButton icon={X} label={t("关闭子 Agent 对话")} onClick={onClose}/>}</header><PendingTools names={snapshot?.resources.pendingTools}/>{record?.parentId!==app.activeId&&record?.parentId&&<Button variant="ghost" size="sm" onClick={()=>openSubagent(record.parentId!)}><ArrowLeft size={14}/>{t("返回上一级子任务")}</Button>}<div ref={scroll} className={css["subagent-messages"]} onScroll={event=>{const element=event.currentTarget;follow.current=element.scrollHeight-element.scrollTop-element.clientHeight<100;}}>{error&&!snapshot?<p role="alert" className={css["inline-error"]}>{error}</p>:!snapshot?<p role="status" className={css.muted}>{t("正在加载子任务…")}</p>:<>{messages.map((message,index)=><Message key={`${message.entryId||message.timestamp}/${index}`} message={message} sessionId={id} readOnly execution={snapshot.execution} busy={record?.status==="running"} calls={calls} results={results}/>)}{record?.status==="running"&&<RunningIndicator retry={snapshot.execution?.retry}>{t("正在执行子任务…")}</RunningIndicator>}{!messages.length&&<p className={css.muted}>{record?.status==="paused"&&!record.userTurns?t("任务已暂停，尚无执行记录。"):t("子任务尚无消息。")}</p>}</>}</div></aside>;
}
function ToolCall({call,result,running}:{call?:Content;result?:ChatMessage;running?:boolean}) {
  const args=call?.arguments as Record<string,unknown>|undefined;
  const parts:Content[]=typeof result?.content==="string"?[{type:"text",text:result.content}]:result?.content||[];
  return <details open={Boolean(running&&!result)} className={css[call?"tool-call":"tool-result"]}><summary><TerminalSquare size={14}/><code>{call?.name||result?.toolName||t("工具结果")}</code><span className={css["tool-detail"]}>{String(args?.command||args?.path||args?.file_path||args?.pattern||"")}</span><span>{result?result.isError?t("失败"):t("完成"):running?t("执行中"):t("未完成")}</span><ChevronDown size={12}/></summary>
    {call&&<pre>{t("调用参数")}{"\n"}{JSON.stringify(call.arguments,null,2)}</pre>}
    {result&&<><pre>{t("执行结果")}{"\n"}{parts.map(p=>p.text||"").join("\n")||t("（无文本输出）")}</pre>{parts.filter(p=>p.type==="image").map((p,i)=><ImagePreview key={i} src={`data:${p.mimeType};base64,${p.data}`} alt={t("工具返回图片")}/>)}</>}
  </details>;
}
function TurnOutput({label,finished,hasActivity,children}:{label:string;finished:boolean;hasActivity:boolean;children:(showActivity:boolean)=>ReactNode}) {
  const id=useId(),[expanded,setExpanded]=useState(!finished),opened=useRef(false);
  useLayoutEffect(()=>setExpanded(!finished),[finished]);
  // Mount the execution details on first use, then keep open tool rows across toggles.
  useLayoutEffect(()=>{if(expanded)opened.current=true;},[expanded]);
  return <>{hasActivity?<button type="button" className={css["turn-status"]} aria-expanded={expanded} aria-controls={id} aria-label={t("{0}，展开或收起执行过程",label)} onClick={()=>setExpanded(!expanded)}>{label}<ChevronDown size={12}/></button>:<div className={css["turn-status"]}>{label}</div>}
    <div id={id} className={css["turn-output"]} data-collapsed={!expanded||undefined}>{children(expanded||opened.current)}</div></>;
}
const messageTime=new Intl.DateTimeFormat(document.documentElement.lang,{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
// Keep plain text available for find until a closed section first needs Markdown.
function MarkdownDetails({text="",sessionId,bodyClass,children,...props}:React.ComponentPropsWithoutRef<"details">&{text?:string;sessionId?:string;bodyClass?:string}) {
  const [opened,setOpened]=useState(false);
  const body=opened||props.open?<Markdown text={text} sessionId={sessionId}/>:text;
  return <details {...props} onToggle={e=>{if(e.currentTarget.open)setOpened(true);}}>{children}{bodyClass?<div className={bodyClass}>{body}</div>:body}</details>;
}
const Message=memo(function Message({message,execution,footer,busy,calls,results,sessionId,cwd,readOnly,canResend,activityOnly}:{message:DisplayMessage;execution?:ExecutionState;footer?:ChatMessage[];busy?:boolean;calls:Map<string,Content>;results:Map<string,ChatMessage>;sessionId?:string;cwd?:string;readOnly?:boolean;canResend?:boolean;activityOnly?:boolean}) {
  const [copied,setCopied]=useState(false);const [action,setAction]=useState<"edit"|"delete"|"exclude">();const [text,setText]=useState("");const [pending,setPending]=useState(false);const [error,setError]=useState("");
  const parts:Content[]=typeof message.content==="string"?[{type:"text",text:message.content}]:message.content||[];
  const streaming=execution?.streaming?.timestamp===message.timestamp?execution?.streaming:undefined;
  const allText=parts.filter(p=>p.type==="text").map(p=>p.text||"").join("\n");
  const user=message.role==="user",noun=user?t("消息"):t("回复");
  const mutate=async(resend=false)=>{const app=useApp.getState();if(!action||!message.entryId||pending)return;setPending(true);setError("");try{await api(`/sessions/${app.activeId}/message`,{operation:resend?"resend":action,entryId:message.entryId,text:action==="edit"?text:undefined});setAction(undefined);await app.refresh();}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(message.role==="compactionSummary")return <MarkdownDetails text={message.summary} bodyClass={css["compaction-summary"]} className={css["compaction-divider"]} data-message-role={message.role} data-message-id={message.entryId}><summary aria-label={t("上下文已压缩，展开或收起压缩摘要")}><span className={css["compaction-label"]}><ChevronRight size={14}/><strong>{t("上下文已压缩")}</strong>{message.tokensBefore!==undefined&&<span>{t("· 压缩前")} {message.tokensBefore.toLocaleString(document.documentElement.lang)}</span>}{message.estimatedTokensAfter!==undefined&&<span>{t("· 压缩后约")} {message.estimatedTokensAfter.toLocaleString(document.documentElement.lang)}</span>}{message.timestamp!==undefined&&<time dateTime={new Date(message.timestamp).toISOString()}>· {new Date(message.timestamp).toLocaleString(document.documentElement.lang,{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false})}</time>}</span></summary></MarkdownDetails>;
  if(message.role==="toolResult")return calls.has(message.toolCallId||"")?null:<ToolCall result={message}/>;
  return <article data-activity-only={activityOnly||undefined} className={classes(`message message-${message.role} ${message.contextExcluded?"message-excluded":""}`)}><div className={classes("message-body")}>{parts.map((part,i)=>part.type==="text"?<Markdown key={i} text={part.text||""} sessionId={sessionId} streaming={Boolean(streaming)}/>:part.type==="thinking"?<MarkdownDetails text={part.thinking} sessionId={sessionId} open={Boolean(busy&&streaming?.thinkingIndex===i)} className={classes("thinking")} key={i}><summary><Think size={14}/>{t("思考过程")}<ChevronDown size={12}/></summary></MarkdownDetails>:part.type==="toolCall"&&part.name==="subagent"&&!["list_roles","list_modes"].includes((part.arguments as {action?:string}|undefined)?.action||"")?<SubagentCall key={i} call={part} result={results.get(part.id||"")} parentId={sessionId||useApp.getState().activeId}/>:part.type==="toolCall"?<ToolCall key={i} call={part} result={results.get(part.id||"")} running={Boolean(busy&&(execution?.runningTools.includes(part.id||"")||streaming))}/>:part.type==="image"?<ImagePreview className={classes("message-image")} key={i} src={`data:${part.mimeType};base64,${part.data}`} alt={t("消息附件")}/>:null)}{message.errorMessage&&<p className={classes("inline-error")}>{message.errorMessage}</p>}</div>
    {message.manuallyExcluded&&<p className={css["excluded-note"]}>{t("已从上下文排除")}</p>}
    {footer&&<FileChanges messages={footer} cwd={cwd}/>}{!readOnly&&(footer||user)&&<div className={classes("message-actions reply-actions")} role="toolbar" aria-label={user?t("用户消息操作"):t("回复操作")}><IconButton icon={copied?Check:Copy} label={copied?t("已复制"):t("复制")} disabled={!allText} onClick={()=>void copyText(allText).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1500);}).catch(useApp.getState().fail)}/><IconButton icon={Edit} label={t("编辑")} disabled={busy||!message.entryId||message.contextExcluded} onClick={()=>{setText(allText);setError("");setAction("edit");}}/><IconButton icon={Trash2} label={t("删除")} disabled={busy||!message.entryId} onClick={()=>{setError("");setAction("delete");}}/><IconButton icon={ArchiveOff} label={t("从上下文中排除")} disabled={busy||!message.entryId||message.contextExcluded} onClick={()=>{setError("");setAction("exclude");}}/><span><IconButton icon={GitFork} label="fork" title={t("从此{0}创建分支", noun)} disabled={!message.entryId} onClick={()=>{const app=useApp.getState();void api<SessionRecord>(`/sessions/${app.activeId}/fork`,{entryId:message.entryId}).then(r=>app.select(r.id)).catch(app.fail);}}/>{message.timestamp&&<time dateTime={new Date(message.timestamp).toISOString()}>{messageTime.format(message.timestamp)}</time>}</span></div>}
    {action&&<Dialog open onOpenChange={open=>{if(!pending&&!open)setAction(undefined);}}><DialogContent><DialogHeader><DialogTitle>{action==="edit"?t("编辑{0}", noun):action==="delete"?t("删除{0}", noun):t("从上下文中排除")}</DialogTitle><DialogDescription>{action==="edit"?canResend?t("保存并重发会用修改后的消息重新生成本轮回复，保留图片和原始记录。已执行的文件修改不会撤销。"):t("保存后，后续轮次将使用修改后的内容，不会自动重新执行。"):action==="delete"?t("从当前对话及后续上下文移除这条{0}。Pi 原始历史记录仍会保留。", noun):t("保留这条{0}在页面中的显示，后续模型请求不再使用它。", noun)}</DialogDescription></DialogHeader>{action==="edit"&&<Textarea aria-label={t("{0}内容", noun)} value={text} onChange={e=>setText(e.target.value)} disabled={pending} rows={10}/>} {error&&<p className={css["inline-error"]} role="alert">{error}</p>}<DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setAction(undefined)}>{t("取消")}</Button><Button variant={action==="delete"?"destructive":action==="edit"&&canResend?"outline":"default"} disabled={pending||busy||action==="edit"&&!text.trim()} onClick={()=>void mutate()}>{pending?t("正在保存…"):action==="edit"?t("保存修改"):action==="delete"?t("确认删除"):t("确认排除")}</Button>{action==="edit"&&canResend&&<Button disabled={pending||busy||!text.trim()} onClick={()=>void mutate(true)}>{t("保存并重发")}</Button>}</DialogFooter></DialogContent></Dialog>}
  </article>;
}, (a,b)=>{
  if(a.message!==b.message || a.busy!==b.busy || a.activityOnly!==b.activityOnly || a.canResend!==b.canResend ||
    a.readOnly!==b.readOnly || a.sessionId!==b.sessionId || a.cwd!==b.cwd)return false;
  if(a.footer!==b.footer && (!a.footer || !b.footer || a.footer.length!==b.footer.length || a.footer.some((m,i)=>m!==b.footer![i])))return false;
  const m=a.message;
  if(m.role==="toolResult")return a.calls.has(m.toolCallId||"")===b.calls.has(m.toolCallId||"");
  if(a.execution!==b.execution && (a.execution?.streaming?.timestamp===m.timestamp || b.execution?.streaming?.timestamp===m.timestamp))return false;
  return !Array.isArray(m.content) || m.content.every(part=>part.type!=="toolCall" || (
    a.results.get(part.id||"")===b.results.get(part.id||"") &&
    a.execution?.runningTools.includes(part.id||"")===b.execution?.runningTools.includes(part.id||"")
  ));
});
function StatPill({label,icon,reading,value,heading,children}:{label:string;icon:ReactNode;reading:ReactNode;value?:ReactNode;heading?:ReactNode;children:ReactNode}) {
  return <Menu role="dialog" modal={false} label={label} className={css["stats-pill"]} panelClassName={css["stats-panel"]} trigger={<>{icon}<span>{reading}</span></>}><div className={css["stats-heading"]}><span>{heading||<>{icon}{label}</>}</span><strong>{value}</strong></div>{children}</Menu>;
}
function Stats({snapshot,tasks}:{snapshot?:ReturnType<typeof useApp.getState>["snapshot"];tasks:number}) {
  if(!snapshot)return <div className={classes("stats-bar")}>{t("统计加载中…")}</div>;
  const {stats}=snapshot, {tokens,performance:perf}=stats;
  const compact=(n:number)=>n>=1000000?`${Number((n/1000000).toFixed(1))}M`:n>=1000?`${Number((n/1000).toFixed(1))}K`:Math.round(n).toLocaleString(document.documentElement.lang);
  const input=tokens.input+tokens.cacheRead+tokens.cacheWrite, ratio=input?tokens.cacheRead/input:undefined;
  const cache=ratio===undefined?"—":`${ratio===1?100:Math.min(99.9,Math.round(ratio*1000)/10)}%`;
  const exact=(n:number)=>`${n.toLocaleString(document.documentElement.lang)} tok`, duration=(n?:number)=>n===undefined?t("未记录"):n<60000?t("{0}秒", (n/1000).toFixed(1)):time(n);
  const speed=perf?.tokensPerSecond===undefined?undefined:`${Math.round(perf.tokensPerSecond)} tok/s`, counts=t("{0} 轮 {1} 步", tasks, stats.assistantMessages);
  const context=stats.contextUsage, known=context?.tokens!=null&&context.contextWindow>0;
  const percent=known?Math.max(0,context.tokens!/context.contextWindow*100):0, reading=known?`${Math.round(percent)}%`:"—";
  const parts=context?.breakdown&&Object.entries(context.breakdown).map(([key,value])=>({key,value,label:({system:t("系统提示词"),tools:t("工具定义"),messages:t("对话消息")} as Record<string,string>)[key]}));
  const compression=snapshot.messages.findLast(m=>m.role==="compactionSummary");
  const phase:Record<string,string>={"runtime.load":t("会话初始化"),"history.open":t("历史读取"),"resources.reload":t("插件和资源加载"),"plugins.discover":t("插件发现"),"models.load":t("模型目录"),"sdk.create":t("SDK 初始化"),"plugins.bind":t("插件初始化")};
  const timings=[...(snapshot.timings??[]),...(snapshot.mcp??[]).filter(s=>s.durationMs!==undefined).map(s=>({phase:"mcp",plugin:"MCP · "+s.name,ms:s.durationMs!}))];
  return <div className={classes("stats-bar")} aria-label={t("会话用量统计")}>
    <StatPill label={t("会话统计")} icon={<Activity size={14}/>} reading={<>{counts}{speed&&` · ${speed}`}</>} value={counts}>
      <dl className={css["stats-details"]}><dt>{t("模型用时")}</dt><dd>{duration(perf?.modelMs)}</dd>{perf?.toolMs!==undefined&&<><dt>{t("工具用时")}</dt><dd>{duration(perf.toolMs)}</dd></>}<dt>{t("首 token 平均（TTFT）")}</dt><dd>{perf?.firstTokenMs===undefined?t("未记录"):time(perf.firstTokenMs)}</dd><dt>{t("输出速度（TPS）")}</dt><dd>{speed||t("未记录")}</dd></dl>
      <p className={css["stats-note"]}>{t("当前会话累计；一步为一次模型回复。耗时与速度仅统计有计时记录的响应。模型调用")} {stats.modelRequestsEstimated?t("约 "):""}{stats.modelRequests} {t("次，工具调用")} {stats.toolCalls} {t("次。")}</p>
      <details className={css.diagnostics}><summary>{t("性能诊断")}</summary>
        <dl className={css["stats-details"]}><dt>{t("最近一次首 Token")}</dt><dd>{time(perf?.lastFirstTokenMs??snapshot.metrics?.firstTokenMs)}</dd>
          {timings.map(({phase:key,plugin,ms},i)=><div key={i} data-slow={ms>=1000||undefined}><dt>{plugin||phase[key]||key}{key.startsWith("plugin.")&&<small> · {key==="plugin.load"?t("加载"):key==="plugin.session_start"?t("初始化"):key.slice(7)}</small>}</dt><dd>{ms>=1000&&t("较慢 · ")}{time(ms)}</dd></div>)}
        </dl><p className={css["stats-note"]}>{t("最近一次加载的耗时，包含并行和嵌套步骤。已标记耗时达到 1 秒的步骤。")}</p>
      </details>
    </StatPill>
    <StatPill label={t("Token 用量")} icon={<Database size={14}/>} reading={t("{0} tok · 缓存命中 {1}", compact(tokens.total), cache)} value={exact(tokens.total)}>
      {snapshot.aggregate?.sessions>1&&<p className={css["stats-note"]}>{t("含子任务共 {0} 个会话，合计 {1}，工具调用 {2} 次。",snapshot.aggregate.sessions,exact(snapshot.aggregate.tokens.total),snapshot.aggregate.toolCalls)}</p>}
      <dl className={css["stats-details"]}><dt>{t("缓存命中")}</dt><dd>{cache}</dd><dt>{t("未缓存输入")}</dt><dd>{exact(tokens.input)}</dd><dt>{t("缓存读取")}</dt><dd>{exact(tokens.cacheRead)}</dd>{tokens.cacheWrite>0&&<><dt>{t("缓存写入")}</dt><dd>{exact(tokens.cacheWrite)}</dd></>}<dt>{t("输出")}</dt><dd>{exact(tokens.output)}</dd></dl>
      <p className={css["stats-note"]}>{t("当前会话累计，不含子 agent。缓存命中率按缓存读取 / 全部输入计算，全部输入包含缓存写入。")}</p>
    </StatPill>
    <div className={css["stats-tail"]}>
    <StatPill label={t("上下文")} heading={<><span>{t("上下文已用")}</span><strong>{reading}</strong></>} icon={<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" opacity=".2" strokeWidth="2"/><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${34.56*Math.min(100,percent)/100} 34.56`} transform="rotate(-90 7 7)"/></svg>} reading={percent>=85?<strong className={css["inline-error"]}>{t("上下文 {0}",reading)}</strong>:reading} value={known?`~${compact(context.tokens!)} / ${compact(context.contextWindow)}`:context?.contextWindow?t("未知 / {0}", compact(context.contextWindow)):t("未知")}>
      {percent>=85&&<p role="status" className={css["inline-error"]}>{t("上下文即将用满，可以压缩对话或开启新会话。")}</p>}
      {compression?.tokensBefore!=null&&<p>{t("最近一次压缩")} · {exact(compression.tokensBefore)}{compression.estimatedTokensAfter!=null&&<> → ~{exact(compression.estimatedTokensAfter)}</>}</p>}
      {known?<><div className={css["context-bar"]} role="meter" aria-label={t("上下文已用")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,percent)} aria-valuetext={t("{0}，约 {1} / {2} token", reading, context.tokens!.toLocaleString(document.documentElement.lang), context.contextWindow.toLocaleString(document.documentElement.lang))}>{parts?parts.filter(p=>p.value>0).map(p=><span key={p.key} data-part={p.key} style={{width:`${p.value/context.contextWindow*100}%`}}/>):<span style={{width:`${Math.min(100,percent)}%`}}/>}</div>{parts&&<dl className={css["stats-details"]}>{parts.map(p=><div className={css["context-part"]} key={p.key}><dt><i data-part={p.key}/>{p.label}</dt><dd>~{compact(p.value)}</dd></div>)}</dl>}<p className={css["stats-note"]}>{t("总量沿用 Pi SDK 估算，")}{parts?t("各部分按当前提示词、工具定义与消息的估算比例分摊。"):t("当前服务未提供拆分估算。")}{t("上下文占用与累计 Token 用量不同。")}</p></>:<p className={css["stats-note"]}>{context?.contextWindow?t("当前占用未知；压缩后需等待下一次模型响应，由 Pi SDK 更新估算。"):t("选择模型并获取会话数据后显示上下文占用。")}</p>}
    </StatPill>
    <McpStatus snapshot={snapshot}/>
    </div>
  </div>;
}
type TrajectoryRow={id:string;kind:string;label:string;data:unknown;sessionId:string;round?:number;step?:number;duration?:number;at?:number;message?:ChatMessage;call?:Content;result?:ChatMessage;trace?:TraceEntry};
const traceJSON=(value:unknown)=>typeof value==="string"?value:JSON.stringify(value,(_key,v)=>v?.type==="image"&&typeof v.data==="string"?{...v,data:t("[图片编码已省略]")}:v,2);
const traceParts=(message?:ChatMessage)=>typeof message?.content==="string"?[{type:"text",text:message.content}]:Array.isArray(message?.content)?message.content:[];
function TraceContent({message,plain=false}:{message:ChatMessage;plain?:boolean}) {
  if(!traceParts(message).some(p=>p.text||p.thinking||p.type==="image"||p.type==="toolCall"))return <pre>{traceJSON(message)}</pre>;
  return <>{traceParts(message).map((part,i)=><section key={i}>{part.type==="thinking"?<><h3>{t("推理记录")}</h3><pre>{part.thinking}</pre></>:part.type==="text"?(plain?<pre>{part.text}</pre>:<Markdown text={part.text||""}/>):part.type==="image"&&part.data&&/^image\/(png|jpeg|webp|gif)$/.test(part.mimeType||"")?<ImagePreview className={css["trace-image"]} src={`data:${part.mimeType};base64,${part.data}`} alt={t("消息图片附件")}/>:part.type==="toolCall"?<><h3>{part.name}</h3><pre>{traceJSON(part.arguments)}</pre></>:<p className={css.muted}>{part.type==="image"?t("图片附件不可预览"):part.type}</p>}</section>)}</>;
}
function TraceDetail({row,onClose}:{row:TrajectoryRow;onClose?:()=>void}) {
  const app=useApp(),[tab,setTab]=useState("overview"),id=useId();
  const message=row.result||row.message,record=app.state?.sessions.find(r=>r.id===row.sessionId),preview=typeof row.data==="string"?row.data:row.label;
  const status=row.call?(row.result?(row.result.isError?t("执行失败"):t("已完成")):app.snapshot?.execution?.runningTools.includes(row.call.id||"")?t("执行中"):t("未记录结果")):message?.isError||message?.errorMessage?t("失败"):row.trace?.type.endsWith("_start")?t("开始事件"):row.trace?.type.endsWith("_error")||row.trace?.type==="error"?t("失败事件"):row.message?.role==="assistant"&&app.snapshot?.execution?.streaming?.timestamp!==undefined&&app.snapshot.execution.streaming.timestamp===row.message.timestamp?t("输出中"):row.message?t("已记录"):undefined;
  const fields:[[string,ReactNode],...[string,ReactNode][]]=[[t("来源"),row.trace?t("Pi Desk 运行事件"):row.id==="system"?t("当前会话状态"):t("Pi 原生消息")],[t("会话"),record?.title||row.sessionId],[t("轮次"),row.round?t("第 {0} 轮", row.round):undefined],[t("步骤"),row.step?t("第 {0} 步", row.step):undefined],[t("状态"),status],[t("记录时间"),row.at!==undefined&&Number.isFinite(row.at)?new Date(row.at).toLocaleString(document.documentElement.lang,{hour12:false}):undefined],[t("时长"),row.duration!==undefined?time(row.duration):undefined],[t("工具"),row.call?.name||row.message?.toolName],[t("模型"),row.message?.model],[t("提供商"),row.message?.provider],[t("历史文件"),!row.trace&&row.id!=="system"?record?.sessionPath:undefined],[t("条目 ID"),row.message?.entryId],[t("工具调用 ID"),row.call?.id||row.message?.toolCallId],[t("结果条目 ID"),row.result?.entryId],[t("上下文状态"),row.message?.contextExcluded?t("已排除"):undefined],[t("事件 ID"),row.trace?.id],[t("运行 ID"),row.trace?.runId||undefined]];
  return <><div className={css["trace-detail-header"]}><span className={classes(`trace-kind kind-${row.kind}`)}>{row.kind}</span><span>{row.round?t("第 {0} 轮", row.round):t("记录详情")}{row.step?t(" · 第 {0} 步", row.step):""}</span>{onClose&&<IconButton icon={X} label={t("关闭轨迹详情")} onClick={onClose}/>}</div><div className={css["trace-detail-tabs"]} role="tablist" aria-label={t("轨迹详情视图")} onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();const tabs=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')],index=tabs.indexOf(document.activeElement as HTMLButtonElement),next=tabs[e.key==="Home"?0:e.key==="End"?tabs.length-1:(index+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length];next?.click();next?.focus();}}>{[["overview",t("概述")],["content",t("内容")],["raw",t("原始记录")]].map(([value,label])=><button key={value} type="button" role="tab" id={id+value} aria-controls={id+"panel"} aria-selected={tab===value} tabIndex={tab===value?0:-1} onClick={()=>setTab(value)}>{label}</button>)}</div><div className={css["trace-detail-content"]} role="tabpanel" id={id+"panel"} aria-labelledby={id+tab} tabIndex={0}>
    {tab==="overview"?<><dl className={css["trace-metadata"]}>{fields.filter(([,value])=>value!==undefined&&value!=="").map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{row.message?.usage&&<><h3>{row.call?t("关联模型响应用量"):t("Token 用量")}</h3><dl className={css["trace-metadata"]}>{[[t("未缓存输入"),row.message.usage.input],[t("缓存读取"),row.message.usage.cacheRead],[t("缓存写入"),row.message.usage.cacheWrite],[t("输出"),row.message.usage.output]].filter(([,value])=>value!==undefined).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{Number(value).toLocaleString(document.documentElement.lang)} tok</dd></div>)}</dl></>}<h3>{t("内容摘要")}</h3><p className={css["trace-preview"]}>{preview.slice(0,300)}{preview.length>300?"…":""}</p></>:tab==="raw"?<><pre>{traceJSON(row.data)}</pre>{traceJSON(row.data)?.includes(t("[图片编码已省略]"))&&<p className={css.muted}>{t("原始记录省略图片编码；内容页可查看支持的图片附件。")}</p>}</>:row.call?<><h3>{t("调用参数 ·")} {row.call.name}</h3><pre>{traceJSON(row.call.arguments??{})}</pre><h3>{t("执行结果")}</h3>{row.result?<><TraceContent message={row.result} plain/>{row.result.details?.diff&&<><h3>{t("文件差异")}</h3><Code diff text={row.result.details.diff}/></>}</>:<p className={css.muted}>{t("尚无对应结果记录。")}</p>}</>:row.message?<TraceContent message={row.message} plain={row.message.role==="toolResult"||row.message.role==="system"}/>:<pre>{traceJSON(row.data)}</pre>}
  </div></>;
}
function TaskTree({root,sessions}:{root:SessionRecord;sessions:SessionRecord[]}) {
  const children=new Map<string,SessionRecord[]>();
  for(const r of sessions)if(r.parentId){
    const group=children.get(r.parentId)??[];
    group.push(r);children.set(r.parentId,group);
  }
  const branch=(parent:SessionRecord):ReactNode=>{
    const batches=new Map<string,SessionRecord[]>();
    for(const r of children.get(parent.id)??[]){
      const id=r.parentToolCallId||r.id,group=batches.get(id)??[];
      group.push(r);batches.set(id,group);
    }
    return Array.from(batches,([id,group])=>{
      group.sort((a,b)=>(a.delegation?.index??0)-(b.delegation?.index??0));
      const last=group.at(-1)!,batch=last.delegation,chain=batch?.mode==="chain";
      const remaining=batch?batch.total-group.length:0;
      return <div key={id} className={css["task-branch"]}>
        <small>{chain?t("依次执行"):batch?.mode==="parallel"?t("并行执行"):t("子任务")} · {group.filter(r=>r.outcome).length}/{batch?.total??group.length}</small>
        {group.map(child=><div key={child.id} className={css["subagent-call"]}>
          <SubagentEntry child={child}/>{branch(child)}
        </div>)}
        {remaining>0&&<small>{parent.status!=="running"||chain&&last.outcome&&last.outcome!=="completed"?t("{0} 项未启动",remaining):chain?t("后续 {0} 项等待上一步完成",remaining):t("{0} 项尚未启动",remaining)}</small>}
      </div>;
    });
  };
  return <details className={css["task-tree"]} open>
    <summary>{t("子任务图")} · {root.title}</summary>
    {branch(root)}
  </details>;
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
  if(app.snapshot?.systemPrompt)rows.push({id:"system",kind:t("系统"),label:t("当前系统提示词"),data:app.snapshot.systemPrompt,sessionId:app.activeId});
  for(const [i,m] of messages.entries()){
    if(m.role==="user"){round++;step=0;}if(m.role==="assistant")step++;
    if(m.role==="toolResult"&&m.toolCallId&&callIds.has(m.toolCallId))continue;
    const parts=traceParts(m),content=parts.filter(p=>p.type!=="toolCall"&&(p.type!=="text"||Boolean(p.text?.trim()))&&(p.type!=="thinking"||Boolean(p.thinking?.trim()))),trace=own.find(t=>m.toolCallId?(t.data as {toolCallId?:string})?.toolCallId===m.toolCallId&&["tool_end","tool_error"].includes(t.type):m.role==="assistant"&&m.timestamp!==undefined&&t.type==="assistant"&&(t.data as {messageTimestamp?:number})?.messageTimestamp===m.timestamp);
    if(content.length||m.errorMessage||!parts.some(p=>p.type==="toolCall"))rows.push({id:`message-${m.entryId||m.timestamp||i}-${i}`,kind:m.role==="system"?t("系统"):m.role==="user"?t("用户"):m.role==="assistant"?t("助手"):m.role==="toolResult"?t("工具"):t("上下文"),label:m.role==="system"?t("系统上下文与工具配置"):content.map(p=>p.text||p.thinking||(p.type==="image"?t("[图片附件]"):"")).join(" ")||m.errorMessage||(m.role==="assistant"?t("模型响应（无正文）"):t("空内容记录")),data:m,message:m,duration:measured(m.durationMs)?m.durationMs:measured(trace?.durationMs)?trace?.durationMs:undefined,round,step:step||undefined,at:m.timestamp,sessionId:app.activeId});
    for(const [j,part] of parts.entries())if(part.type==="toolCall"){
      const result=results.get(part.id),end=own.find(t=>["tool_end","tool_error"].includes(t.type)&&(t.data as {toolCallId?:string})?.toolCallId===part.id),start=own.find(t=>t.type==="tool_start"&&(t.data as {toolCallId?:string})?.toolCallId===part.id);
      const output=traceParts(result).map(p=>p.text||(p.type==="image"?t("[图片附件]"):"")).join(" ");
      rows.push({id:`tool-${m.entryId||i}-${part.id||j}`,kind:t("工具"),label:`${part.name||t("工具")} · ${JSON.stringify(part.arguments??{})}${output?" → "+output:""}`,data:{message:m,result},message:m,call:part,result,duration:measured(result?.durationMs)?result?.durationMs:measured(end?.durationMs)?end?.durationMs:undefined,round,step,at:start?Date.parse(start.at):result?.timestamp,sessionId:app.activeId});
    }
  }
  for(const trace of traces){const child=trace.sessionId!==app.activeId||trace.type.startsWith("subagent_");if(child||["error","compaction_start","compaction_end","auto_retry_start","auto_retry_end"].includes(trace.type))rows.push({id:trace.id,kind:child?t("子调用"):t("事件"),label:trace.sessionId!==app.activeId?`${app.state?.sessions.find(r=>r.id===trace.sessionId)?.title||t("子任务")} · ${trace.label}`:trace.label,data:trace,trace,duration:measured(trace.durationMs)?trace.durationMs:undefined,at:Date.parse(trace.at),sessionId:trace.sessionId});}
  const filtered=rows.filter(row=>!search||`${row.label} ${traceJSON(row.data)}`.toLowerCase().includes(search.toLowerCase())),selected=rows.find(row=>row.id===selectedId);
  const close=()=>{setSelectedId(undefined);requestAnimationFrame(()=>{if(anchor.current?.isConnected)anchor.current.focus({preventScroll:true});});};
  return <section id="panel-trajectory" role="tabpanel" aria-labelledby="tab-trajectory" className={classes("trajectory")} aria-label={t("轨迹")}><div className={css["trace-controls"]}><span>{search?`${filtered.length} / ${rows.length}`:rows.length} {t("条记录")}</span><div className={css["trace-search"]}><Search size={14}/><Input aria-label={t("搜索轨迹")} placeholder={t("搜索")} value={search} onChange={e=>setSearch(e.target.value)}/></div></div>
    {ids.length>1&&app.snapshot&&<TaskTree root={app.snapshot.record} sessions={app.state?.sessions??[]}/>}
    <div className={css["trace-body"]} ref={bodyRef}><div className={css["trace-rows"]} role="list" aria-label={t("轨迹记录")}>{!filtered.length&&<Empty icon={Workflow} title={search?t("没有匹配的记录"):t("当前会话暂无轨迹")}><p>{t("发送任务后，可在这里检查模型消息与工具调用。")}</p></Empty>}{filtered.slice(0,visible).map(row=><div className={css["trace-row"]} role="listitem" key={row.id}><button type="button" data-trace-id={row.id} className={selected?.id===row.id?css["trace-selected"]:undefined} aria-expanded={selected?.id===row.id} title={row.label.slice(0,1000)} onClick={e=>{anchor.current=e.currentTarget;if(selected?.id===row.id)close();else setSelectedId(row.id);}}><small className={css["trace-round"]}>{row.round?t("第 {0} 轮", row.round):""}</small><span className={classes(`trace-kind kind-${row.kind}`)}>{row.kind}</span><span className={css["trace-label"]}>{row.label}</span>{measured(row.duration)&&<small className={css["trace-duration"]}>{time(row.duration)}</small>}</button></div>)}{filtered.length>visible&&<Button variant="ghost" onClick={()=>setVisible(n=>n+200)}>{t("加载更多（剩余")} {filtered.length-visible} {t("条）")}</Button>}</div>{selected&&wide&&<><ResizeHandle label={t("调整轨迹详情宽度")} value={detailWidth} min={280} max={640} direction={-1} onChange={setDetailWidth}/><aside className={css["trace-detail"]} style={{width:detailWidth}} ref={detailRef} tabIndex={-1} aria-label={t("轨迹详情")} onKeyDown={e=>{if(e.key==="Escape"&&!e.defaultPrevented){e.preventDefault();close();}}}><TraceDetail key={selected.id} row={selected} onClose={close}/></aside></>}</div><Dialog open={Boolean(selected&&!wide)} onOpenChange={open=>{if(!open)close();}}><DialogContent className={css["trace-detail-dialog"]}><DialogHeader><DialogTitle>{t("轨迹详情")}</DialogTitle><DialogDescription>{t("已保存的 Pi 消息与运行事件")}</DialogDescription></DialogHeader>{selected&&<TraceDetail key={selected.id} row={selected}/>}</DialogContent></Dialog></section>;
}
type FileData={path:string;canCopy?:boolean;error?:string;html?:string;name?:string;size?:number;text?:string;image?:string;pdfUrl?:string;excel?:string;officeUrl?:string;unsupported?:string;entries?:{name:string;path:string;directory:boolean;mtime?:number}[]};
function inspectorLayout(id?:string){try{const saved=JSON.parse(localStorage.getItem("pi-desk.layout."+id)||"{}");return {paths:Array.isArray(saved.paths)?saved.paths.filter((p:unknown)=>typeof p==="string").slice(0,20) as string[]:[],pages:saved.pages&&typeof saved.pages==="object"?Object.fromEntries(Object.entries(saved.pages).filter(([p,n])=>typeof p==="string"&&typeof n==="number"&&Number.isFinite(n)&&n>=1).map(([p,n])=>[p,Math.floor(n as number)])):{} as Record<string,number>,active:typeof saved.active==="string"&&(!saved.tab||saved.tab==="files")?saved.active:"",view:saved.view==="source"?"source":"preview",expanded:Array.isArray(saved.expanded)?saved.expanded.filter((p:unknown)=>typeof p==="string").slice(0,100) as string[]:[]};}catch{return {paths:[] as string[],pages:{} as Record<string,number>,active:"",view:"preview",expanded:[] as string[]};}}
const normalizeFile=(file:FileData)=>({...file,html:file.html&&base+file.html,pdfUrl:file.pdfUrl&&base+file.pdfUrl,officeUrl:file.officeUrl&&base+file.officeUrl,path:file.path.replace(/\\/g,"/"),entries:file.entries?.map(entry=>({...entry,path:entry.path.replace(/\\/g,"/")}))});
interface BrowserTab {id:string;title:string;url:string;requestedUrl?:string}
function ExcelPreview({base64}:{base64:string}) {
  const [index,setIndex]=useState<number>(),[sheet,setSheet]=useState<SheetPreview>(),[error,setError]=useState("");
  useEffect(()=>{
    const worker=new Worker(new URL("./excel.worker.ts",import.meta.url),{type:"module"});
    const stop=()=>{clearTimeout(timer);worker.onmessage=null;worker.onerror=null;worker.terminate();};
    const timer=setTimeout(()=>{stop();setError("工作簿解析超时。");},10000);
    worker.onmessage=({data}:MessageEvent<SheetPreview|{error:string}>)=>{
      stop();if("error" in data)setError(data.error);else setSheet(data);
    };
    worker.onerror=event=>{event.preventDefault();stop();setError("无法读取此 Excel 文件。");};
    worker.postMessage({base64,index:index??0});
    return stop;
  },[base64,index]);
  const loading=!sheet||index!==undefined&&sheet.index!==index;
  return <div className={css["excel-preview"]}>
    <div key={index} className={css["excel-grid"]}>{error?<p className={css["file-error"]} role="alert">{t(error)}</p>:
      loading?<p className={css["file-loading"]} role="status">{t("正在读取…")}</p>:
      !sheet.rows.length?<p className={css["file-loading"]}>{t("空工作表")}</p>:
      <table aria-label={sheet.sheets.find(s=>s.index===sheet.index)?.name}><thead><tr><td/>{sheet.columns.map(col=><th scope="col" key={col}>{col}</th>)}</tr></thead>
        <tbody>{sheet.rows.map((row,r)=><tr key={r}><th scope="row">{r+1}</th>{row.map((cell,c)=>cell&&<td key={c} rowSpan={cell.rowSpan} colSpan={cell.colSpan}>{cell.text}</td>)}</tr>)}</tbody></table>}
    </div>
    {sheet&&<footer><label>{t("工作表")} <select aria-label={t("工作表")} value={index??sheet.index} onChange={e=>{setError("");setIndex(Number(e.target.value));}}>
      {sheet.sheets.map(s=><option key={s.index} value={s.index}>{s.name}</option>)}</select></label>
      {!error&&!loading&&sheet.truncated&&<small>{t("仅预览前 200 行、50 列")}</small>}</footer>}
  </div>;
}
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
  return <section className={css["browser-panel"]} role="tabpanel" aria-label={t("浏览器")}>
    <form className={css["browser-toolbar"]} onSubmit={e=>{e.preventDefault();const value=address.trim();if(value)command("navigate",{url:/^https?:\/\//i.test(value)?value:(/^(?:localhost|127(?:\.\d+){3}|\[::1\])(?=[:/]|$)/i.test(value)?"http://":"https://")+value});}}><IconButton icon={ArrowLeft} label={t("浏览器后退")} disabled={!selected||pending} onClick={()=>command("back")}/><IconButton icon={ArrowRight} label={t("浏览器前进")} disabled={!selected||pending} onClick={()=>command("forward")}/><IconButton icon={RotateCcw} label={t("刷新浏览器页面")} disabled={!selected||pending} onClick={()=>command("reload")}/><IconButton icon={Search} label={t("点选网页元素")} aria-pressed={picking} disabled={!canPick||pending||!frame||frame.url==="about:blank"} onClick={()=>{setPicking(!picking);setError("");if(!picking)screen.current?.focus();}}/><Input aria-label={t("浏览器地址")} placeholder={t("输入网址")} value={address} onChange={e=>setAddress(e.target.value)} disabled={!available}/><IconButton icon={ArrowRight} label={t("打开网址")} type="submit" disabled={!available||!address.trim()||pending}/></form>
    {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
    <div ref={viewport} className={css["browser-viewport"]}>
      {picking&&<p className={css["browser-pick-hint"]} role="status">{pending?t("正在截取元素…"):t("点击网页元素以添加到草稿。Enter 选中画面中心，Esc 退出。")}</p>}
      {frame?.id===selected&&frame.url==="about:blank"?<div className={css["browser-blank"]}><Search size={22}/><span>{t("在地址栏输入网址")}</span></div>:frame?.id===selected?<textarea ref={screen} className={css["browser-screen"]} data-picking={picking||undefined} aria-label={picking?t("点选元素，或按 Enter 选中画面中心"):t("浏览器页面，点击后可输入或滚动")} defaultValue="" spellCheck={false} style={{backgroundImage:`url("${frame.image}")`}}
        onPointerDown={e=>{if(e.button!==0)return;const rect=e.currentTarget.getBoundingClientRect();const x=(e.clientX-rect.left)*frame.width/rect.width,y=(e.clientY-rect.top)*frame.height/rect.height;if(picking){e.preventDefault();void pick(x,y);}else command("pointer",{x,y});}}
        onChange={e=>{if((e.nativeEvent as InputEvent).isComposing)return;if(e.target.value&&!picking)command("keyboard",{text:e.target.value});e.target.value="";}}
        onKeyDown={e=>{if(picking){if(e.key==="Tab")return;e.stopPropagation();e.preventDefault();if(e.key==="Escape"&&!pending){setPicking(false);setError("");}else if(e.key==="Enter")void pick(frame.width/2,frame.height/2);return;}if(e.nativeEvent.isComposing||["Shift","Control","Alt","Meta","Dead","Process"].includes(e.key))return;if(e.key==="Tab"||(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="v")return;e.stopPropagation();if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey)return;e.preventDefault();command("keyboard",{key:[e.ctrlKey?"Control":"",e.metaKey?"Meta":"",e.altKey?"Alt":"",e.shiftKey?"Shift":"",e.key===" "?"Space":e.key].filter(Boolean).join("+")});}}
        onWheel={e=>{if(!captureRequest.current)command("scroll",{x:e.deltaX,y:e.deltaY});}}/>:<div className={css["file-loading"]}>{!available?t("未找到 Chrome / Edge / Chromium，请先安装浏览器。"):selected?<><LoaderCircle size={20} className={css.spin}/><span>{t("正在加载网页…")}</span></>:<span>{t("输入网址，或等待 Agent 打开网页。")}</span>}</div>}
    </div>
  </section>;
}
const retryImport=<T,>(load:()=>Promise<T>,attempt=0):Promise<T>=>load().catch(error=>attempt<2?new Promise<void>(resolve=>setTimeout(resolve,800*2**attempt)).then(()=>retryImport(load,attempt+1)):Promise.reject(error));
const TerminalPanel=lazy(()=>retryImport(()=>import("./Terminal")).catch(()=>({default:()=>
  <Empty icon={TerminalSquare} title={t("加载失败")}><Button onClick={()=>location.reload()}>{t("刷新")}</Button></Empty>
})));
function Inspector({workspace,onClose,onExpand,full,request,onRequestHandled,onBrowserCapture}:{workspace?:Workspace;onBrowserCapture:(capture:ComposerCapture)=>void;onClose?:()=>void;onExpand?:()=>void;full?:boolean;request?:FileRequest;onRequestHandled?:()=>void}) {
  const app=useApp(),browserEnabled=app.state?.preferences.pluginOverrides?.["builtin:browser"]!==false;
  const [selectedPanel,setPanel]=useState("start"),[filesOpen,setFilesOpen]=useState(false),[browsers,setBrowsers]=useState<BrowserTab[]>([]);
  const [files,setFiles]=useState<(FileData&{id:string;version:number;pageRef:{current:number};diff?:string;showDiff?:boolean})[]>([]),[active,setActive]=useState(""),[directories,setDirectories]=useState<Record<string,FileData>>({}),[expanded,setExpanded]=useState<string[]>([]),[fileView,setFileView]=useState("preview"),[error,setError]=useState(""),[pending,setPending]=useState(false),[loadingDirs,setLoadingDirs]=useState<string[]>([]),[ready,setReady]=useState("");
  const connected=!workspace?.remote||workspace.remote.connected;
  const openingFile=request?.path&&workspace?.id===request.workspaceId;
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
    void opening.then(tab=>{if(!controller.signal.aborted&&tab)showBrowser(tab);}).catch(e=>{if(!controller.signal.aborted)request.url?openExternal(request.url):app.fail(e);}).finally(()=>{if(!controller.signal.aborted&&useApp.getState().browserRequest===request)useApp.setState({browserRequest:undefined});});return()=>controller.abort();
  },[app.browserRequest,browserEnabled]);
  useEffect(()=>{if(!browserEnabled&&panel.startsWith("browser:"))setPanel("start");},[browserEnabled,panel]);
  const file=files.find(f=>f.id===active),path=file?.path||"",isMarkdown=/\.(?:md|markdown|mdown)$/i.test(path),isHtml=/\.html?$/i.test(path);
  const inspectorRef=useRef<HTMLElement>(null);
  const [showTree,setShowTree]=useState(false);const treeId=useId(),previewTree=useRef<HTMLElement>(null);
  const sortKey=app.activeId&&"pi-desk.file-sort."+app.activeId;
  const [byTime,setByTime]=useState(false);
  useEffect(()=>setByTime(!!sortKey&&localStorage.getItem(sortKey)==="mtime"),[sortKey,workspace?.id]);
  const sortFiles=(time:boolean)=>{
    setByTime(time);
    if(sortKey)time?localStorage.setItem(sortKey,"mtime"):localStorage.removeItem(sortKey);
  };
  const treeEntries=useMemo(()=>Object.fromEntries(Object.entries(directories).map(([dir,{entries}])=>[
    dir,byTime?entries?.toSorted((a,b)=>Number(b.directory)-Number(a.directory)||(b.mtime??0)-(a.mtime??0)):entries
  ])),[directories,byTime]);
  const [nativePdf,setNativePdf]=useState(false);
  const [viewer,setViewer]=useState<PDFViewer|WordViewer>();
  const epoch=useRef(0),selection=useRef(0),lastPath=useRef("");const tabList=useRef<HTMLDivElement>(null);
  useEffect(()=>{tabList.current?.querySelector('[role="tab"][aria-selected="true"]')?.parentElement?.scrollIntoView({block:"nearest",inline:"nearest"});},[active,files.length,panel,browsers.length]);
  const newBrowser=async()=>{if(app.agentTab)useApp.setState({followBrowser:false});setPending(true);try{const tab=await api<{id:string;url:string}>("/browser",{action:"open"});showBrowser({...tab,title:""});}catch(e){app.fail(e);}finally{setPending(false);}};
  const closeBrowser=async(id:string)=>{try{await api("/browser",{action:"close",id});setBrowsers(tabs=>tabs.filter(t=>t.id!==id));if(panel===`browser:${id}`)setPanel("start");}catch(e){app.fail(e);}};
  const syncBrowsers=(tabs:BrowserTab[])=>{setBrowsers(current=>current.flatMap(tab=>{const next=tabs.find(t=>t.id===tab.id);return next?[next]:[];}));if(panel.startsWith("browser:")&&!tabs.some(tab=>panel===`browser:${tab.id}`))setPanel("start");};
  const read=async(path:string)=>normalizeFile(await api<FileData>(`/files/${workspace!.id}/preview`,{path}));
  const openArtifact=async()=>{if(!workspace)return;setPending(true);try{const result=await api<{matches:string[]}>(`/files/${workspace.id}?search=html`);const path=result.matches.find(item=>/\.html?$/i.test(item));if(!path)throw new Error(t("没有找到 HTML 成果文件"));await open(path);setPanel("file");}catch(e){app.fail(e);}finally{setPending(false);}};
  const directoryRequests=useRef<AbortController|null>(null);
  const resetDirectories=()=>{
    directoryRequests.current?.abort();directoryRequests.current=null;
    setDirectories({});setLoadingDirs([]);setError("");
  };
  const loadDirectory=async(path:string)=>{
    if(!workspace)return;
    const {signal}=directoryRequests.current??=new AbortController();
    setLoadingDirs(value=>[...value,path]);
    try{
      const result=normalizeFile(await api<FileData>(`/files/${workspace.id}?path=${encodeURIComponent(path)}${byTime?"&mtime=1":""}`,undefined,"GET",signal));
      if(!signal.aborted)setDirectories(value=>({...value,[path]:result}));
    }catch(e){if(!signal.aborted){lastPath.current=path;setError((e as Error).message);}}
    finally{if(!signal.aborted)setLoadingDirs(value=>value.filter(p=>p!==path));}
  };
  useEffect(()=>{if(!showTree||!path||!workspace||/^(?:[A-Za-z]:|\/)/.test(path))return;const parts=path.split("/").slice(0,-1),parents=parts.map((_,i)=>parts.slice(0,i+1).join("/"));setExpanded(value=>[...new Set([...value,...parents])]);},[showTree,path,workspace?.id]);
  useEffect(()=>{if(showTree)previewTree.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({block:"nearest"});},[showTree,active,directories]);
  const open=async(target:string,{diff,showDiff=Boolean(diff)}:{diff?:string;showDiff?:boolean}={})=>{
    if(!workspace)return;
    if(target&&(request||inspectorRef.current?.contains(document.activeElement)))inspectorRef.current?.focus({preventScroll:true});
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
        const item={...data,id:existing?.id||localId(),pageRef:existing?.pageRef??{current:1},version:Date.now(),diff,showDiff};
        setFiles(value=>existing?value.map(f=>f.id===existing.id?item:f):[...value,item]);setActive(item.id);
        if(!existing&&/\.html?$/i.test(data.path))setFileView("preview");
      }
    }catch(e){
      if(generation!==epoch.current||token!==selection.current)return;
      const message=(e as Error).message;
      if(!target)setError(message);
      else{
        const item={path:target,id:current?.id||localId(),pageRef:current?.pageRef??{current:1},version:-1,error:message,diff,showDiff};
        setFiles(value=>current?value.map(f=>f.id===current.id?item:f):[...value,item]);setActive(item.id);
      }
    }finally{if(generation===epoch.current&&token===selection.current)setPending(false);}
  };
  useEffect(()=>{
    ++epoch.current;setReady("");setFiles([]);setActive("");setFilesOpen(false);setShowTree(false);setPanel(current=>current==="file"||current==="files"||current==="terminal"?"start":current);resetDirectories();setPending(false);
    if(!workspace)return;
    const saved=inspectorLayout(workspace.id),interrupted=sessionStorage.getItem("pi-desk.preview."+workspace.id);
    const tabs=saved.paths.map(p=>{const path=p.replace(/\\/g,"/");return {path,id:localId(),pageRef:{current:saved.pages[path]||1},version:path===interrupted?-1:0,error:path===interrupted?t("上次预览意外中断，已暂停自动加载。"):undefined};});
    setFiles(tabs);setActive((tabs.find(f=>f.path===saved.active.replace(/\\/g,"/"))||tabs.at(-1))?.id||"");
    setFileView(saved.view);setExpanded(saved.expanded);setReady(workspace.id);
    return()=>{epoch.current++;directoryRequests.current?.abort();};
  },[workspace?.id,workspace?.path]);
  // A renderer crash skips pagehide. Leave that preview paused until an explicit retry.
  useEffect(()=>{
    if(!ready||panel!=="file"||!path)return;
    const key="pi-desk.preview."+ready,clear=()=>sessionStorage.removeItem(key);
    sessionStorage.setItem(key,path);
    window.addEventListener("pagehide",clear);
    return()=>{window.removeEventListener("pagehide",clear);clear();};
  },[ready,panel,path]);
  useEffect(()=>{
    if(ready!==workspace?.id||request)return;
    if(connected&&!pending&&panel==="file"&&file?.version===0)void open(file.path);
  },[panel,active,ready,request,file?.version,pending,connected]);
  useEffect(()=>{
    if(connected&&!pending&&ready && ready===workspace?.id && (panel==="files" || panel==="file"&&showTree)){
      for(const dir of ["",...expanded.filter(Boolean)]){
        const data=directories[dir];
        if(!loadingDirs.includes(dir)&&(!data||byTime&&data.entries?.some(e=>e.mtime===undefined)))void loadDirectory(dir);
      }
    }
  },[panel,showTree,ready,expanded,connected,pending,byTime,directories]);
  const rememberPage=(id:string,page:number)=>setFiles(tabs=>{
    const tab=tabs.find(item=>item.id===id);
    if(!tab)return tabs;
    tab.pageRef.current=page;
    return [...tabs];
  });
  const saveLayout=(tabs=files,selectedPath=path)=>{if(workspace&&ready===workspace.id)localStorage.setItem("pi-desk.layout."+workspace.id,JSON.stringify({tab:"files",paths:tabs.map(f=>f.path).slice(-20),pages:Object.fromEntries(tabs.map(f=>[f.path,f.pageRef.current])),active:selectedPath,view:fileView,expanded}));};
  useEffect(()=>saveLayout(),[workspace?.id,ready,files,active,fileView,expanded]);
  useEffect(()=>{if(request&&request.workspaceId===workspace?.id&&ready===workspace.id){if(!request.path){setFilesOpen(true);setPanel("files");}void open(request.path,request);onRequestHandled?.();}},[request,ready,workspace?.id]);
  const absolute=path&&workspace?(resolveLink(path,workspace.path) as {path?:string})?.path||path:workspace?.path||"";
  const shownPath=workspace?.path.includes("\\")?absolute.replace(/\//g,"\\"):absolute;
  const closeFile=(id:string)=>{
    if(files.length===1&&!filesOpen&&!lastBrowser&&onClose){saveLayout([],"");onClose();return;}
    selection.current++;setPending(false);setError("");setFiles(value=>value.filter(f=>f.id!==id));
    if(id===active){const index=files.findIndex(f=>f.id===id);const next=files[index-1]?.id||files[index+1]?.id||"";setActive(next);if(!next&&panel==="file")setPanel("start");}
  };
  const select=(id:string)=>{
    if(app.agentTab)useApp.setState({followBrowser:false});if(id)setActive(id);else setFilesOpen(true);
    setPanel(id?"file":"files");selection.current++;setPending(false);setError("");
    const tab=files.find(f=>f.id===id);
    if(!connected&&(!id||tab?.version===0))void open(tab?.path||"");
  };
  const activeDiff=panel==="file"&&!pending&&file?.showDiff&&file.diff;
  const pdfFrame=file?.pdfUrl&&<iframe className={css["pdf-preview"]} title={t("PDF 文件预览")} src={file.pdfUrl}/>;
  const previewError=panel==="file"?file?.error||(!connected&&!pending&&file?.version===0&&t("SSH 未连接，连接后可浏览远端文件。")):error;
   const tree=(directory:string):ReactNode=><ul className={css["file-tree"]}>{treeEntries[directory]?.map(entry=><li key={entry.path}><button className={classes(`file-row ${entry.path===path?"file-row-active":""}`)} title={entry.path} data-resource-path={entry.path} aria-current={entry.path===path?"true":undefined} aria-expanded={entry.directory?expanded.includes(entry.path):undefined} aria-busy={loadingDirs.includes(entry.path)} onClick={()=>{setError("");if(entry.directory){if(!connected&&!expanded.includes(entry.path)&&!directories[entry.path])void loadDirectory(entry.path);setExpanded(value=>value.includes(entry.path)?value.filter(p=>p!==entry.path):[...value,entry.path]);}else void open(entry.path);}}>{entry.directory&&<ChevronRight size={12} className={css["folder-chevron"]}/>} {loadingDirs.includes(entry.path)?<LoaderCircle size={16} className={css.spin}/>:entry.directory?(expanded.includes(entry.path)?<FolderOpen size={16}/>:<Folder size={16}/>):<File size={16}/>}<span>{entry.name}</span></button>{entry.directory&&expanded.includes(entry.path)&&(directories[entry.path]?tree(entry.path):!loadingDirs.includes(entry.path)&&<p className={css["file-tree-note"]}>{t("无法读取目录，请刷新后重试。")}</p>)}</li>)}{treeEntries[directory]?.length===0&&<li className={css["file-tree-note"]}>{t("空文件夹")}</li>}</ul>;
  return <aside ref={inspectorRef} tabIndex={-1} className={css.inspector} aria-label={t("右侧文件与浏览器面板")} onKeyDown={e=>{if(e.key==="Escape"&&panel==="file"&&showTree){e.preventDefault();e.stopPropagation();setShowTree(false);document.getElementById(treeId+"-toggle")?.focus();}}}><div className={css["document-header"]}><div className={css["document-tabs"]} ref={tabList} role="tablist" aria-label={t("工具标签")} onKeyDown={e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)||(e.target as HTMLElement).getAttribute("role")!=="tab")return;e.preventDefault();const tabs=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')],index=tabs.indexOf(e.target as HTMLButtonElement),next=e.key==="Home"?0:e.key==="End"?tabs.length-1:(index+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;tabs[next].click();tabs[next].focus();}}>
    {panel==="terminal"&&<div className={css.active}><button role="tab" aria-selected="true"><TerminalSquare size={16}/><span>{t("终端")}</span></button><IconButton icon={X} label={t("关闭终端标签")} onClick={()=>setPanel("start")}/></div>}
    {panel==="start"&&<div className={css.active}><button role="tab" aria-selected="true"><Activity size={16}/><span>{t("开始")}</span></button><IconButton icon={X} label={t("关闭开始页")} onClick={onClose}/></div>}
    {filesOpen&&<div className={panel==="files"?css.active:""}><button role="tab" aria-selected={panel==="files"} tabIndex={panel==="files"?0:-1} onClick={()=>select("")}><Folder size={16}/><span>{t("工作区文件")}</span></button><IconButton icon={X} label={t("关闭工作区文件")} onClick={()=>{setFilesOpen(false);if(panel==="files")setPanel("start");}}/></div>}
    {files.map(f=><div key={f.id} className={panel==="file"&&f.id===active?css.active:""}><button role="tab" aria-selected={panel==="file"&&f.id===active} tabIndex={panel==="file"&&f.id===active?0:-1} title={f.path} onClick={()=>select(f.id)}>{/\.(?:md|markdown)$/i.test(f.path)?<span aria-hidden="true" className={css["file-type-icon"]}>MD</span>:<File size={15}/>}<span>{f.name||f.path.split("/").at(-1)}</span></button><IconButton icon={X} label={t("关闭 {0}", f.name||f.path)} onClick={()=>closeFile(f.id)}/></div>)}
    {browserEnabled&&browsers.map(tab=><div key={tab.id} className={browser?.id===tab.id?css.active:""}><button role="tab" aria-selected={browser?.id===tab.id} tabIndex={browser?.id===tab.id?0:-1} title={tab.url} onClick={()=>{useApp.setState({followBrowser:tab.id===app.agentTab});setPanel(`browser:${tab.id}`);}}><LayoutPanelLeft size={15}/><span>{tab.title||t("新建浏览器")}</span></button><IconButton icon={X} label={t("关闭浏览器：{0}", tab.title||t("新建浏览器"))} onClick={()=>void closeBrowser(tab.id)}/></div>)}
    </div><Menu label={t("打开工具")} className={css["document-add"]} trigger={<Plus size={16}/>}>{app.agentTab&&browserEnabled&&<MenuItem selected={app.followBrowser!==false} onClick={()=>useApp.setState({followBrowser:true,browserRequest:{id:app.agentTab,version:Date.now()}})}>{t("跟随 Agent 浏览器")}</MenuItem>}<MenuItem disabled={!workspace} onClick={()=>select("")}><FolderOpen size={16}/>{t("工作区文件")}</MenuItem><MenuItem disabled={!workspace||!connected} onClick={()=>setPanel("terminal")}><TerminalSquare size={16}/>{t("终端")}</MenuItem>{browserEnabled&&<MenuItem disabled={pending} onClick={()=>void newBrowser()}><LayoutPanelLeft size={16}/>{t("新建浏览器")}</MenuItem>}</Menu><div className={css["document-actions"]}>{onExpand&&<IconButton icon={Expand} label={full?t("还原右侧面板"):t("最大化右侧面板")} onClick={onExpand}/>} {onClose&&<IconButton icon={PanelRightClose} label={t("收起右侧面板")} onClick={onClose}/>}</div></div>
    {panel==="start"?<section className={css["inspector-start"]} role="tabpanel" aria-label={t("开始")}><div className={css["inspector-start-actions"]}><button disabled={!workspace} onClick={()=>select("")}><FolderOpen size={25}/><span><strong>{t("工作区文件")}</strong><small>{t("浏览会话工作区的文件")}</small></span><ChevronRight size={18}/></button><button disabled={!workspace||pending} onClick={()=>void openArtifact()}><Sparkles size={25}/><span><strong>{t("打开成果页面")}</strong><small>{t("预览工作区中的 HTML 成果")}</small></span><ChevronRight size={18}/></button><button disabled={!workspace||!connected} onClick={()=>setPanel("terminal")}><TerminalSquare size={25}/><span><strong>{t("终端")}</strong><small>{t("在工作区运行命令")}</small></span><ChevronRight size={18}/></button>{browserEnabled&&<button disabled={pending} onClick={()=>void newBrowser()}><LayoutPanelLeft size={25}/><span><strong>{t("新建浏览器")}</strong><small>{t("打开网页，与 Agent 协同操作")}</small></span><Plus size={18}/></button>}</div></section>:panel==="terminal"&&workspace?<Suspense fallback={null}><TerminalPanel key={workspace.id} id={workspace.id} close={()=>setPanel("start")}/></Suspense>:browser?<BrowserPanel key={browser.id} tab={browser} onTabs={syncBrowsers} onCapture={onBrowserCapture}/>:!workspace?<Empty icon={FolderOpen} title={t("尚未选择工作区")}/>:<>
    <div className={css["document-path"]}>
      {panel==="file"&&<IconButton id={treeId+"-toggle"} icon={showTree?FolderOpen:Folder} label={showTree?t("隐藏目录树"):t("显示目录树")} aria-expanded={showTree} aria-controls={treeId} className={showTree?css["file-tree-toggle-active"]:undefined} onClick={()=>{
        if(!showTree){resetDirectories();if(!connected)void loadDirectory("");}
        setShowTree(!showTree);
      }}/>}
      <span title={panel==="files"?workspace.path:shownPath}>{panel==="files"?workspace.name:path}</span>{panel==="file"&&path&&(file?.diff?<Button size="sm" variant="ghost" className={css["diff-toggle"]} disabled={pending} onClick={()=>setFiles(tabs=>tabs.map(tab=>tab.id===file.id?{...tab,showDiff:!tab.showDiff}:tab))}>{file.showDiff?t("完整文件"):t("本轮修改")}</Button>:file?.pdfUrl?<Menu label={t("文件显示方式")} className={css["document-display"]} trigger={<>PDF<ChevronDown size={10}/></>}>
      <MenuItem selected={!nativePdf} onClick={()=>setNativePdf(false)}>{t("分页预览")}</MenuItem>
      <MenuItem selected={nativePdf} onClick={()=>setNativePdf(true)}>{t("浏览器原生预览")}</MenuItem>
    </Menu>:<small>{file?.image?t("图片"):isMarkdown?"Markdown":path.split(".").at(-1)?.toUpperCase()||t("文本")}</small>)}
      {panel==="files"&&<Menu label={t("文件排序")} align="end" trigger={byTime?<Clock size={16}/>:<List size={16}/>}>
        <MenuItem selected={!byTime} onClick={()=>sortFiles(false)}><List size={16}/>{t("按名称排序")}</MenuItem>
        <MenuItem selected={byTime} onClick={()=>sortFiles(true)}><Clock size={16}/>{t("按修改时间排序")}</MenuItem>
      </Menu>}
      <IconButton icon={RotateCcw} label={panel==="file"?t("刷新文件"):t("刷新文件列表")} disabled={pending} onClick={()=>{setError("");if(panel==="file")void open(path,file);else for(const path of ["",...expanded])void loadDirectory(path);}}/>{panel==="file"&&file&&!activeDiff&&(isMarkdown||isHtml)&&<Menu label={t("文件显示方式")} className={css["document-display"]} trigger={<><span>T</span><ChevronDown size={10}/></>}><MenuItem selected={fileView==="preview"} disabled={isHtml&&!file.html} title={isHtml&&!file.html?workspace.remote?t("远端 HTML 暂不支持网页效果"):file.unsupported||t("当前文件不支持网页效果"):undefined} onClick={()=>setFileView("preview")}>{isHtml?t("网页效果"):t("Markdown 预览")}</MenuItem><MenuItem selected={fileView==="source"} onClick={()=>setFileView("source")}>{t("源代码")}</MenuItem></Menu>}{panel==="file"&&<OpenWith workspace={workspace} filePath={path}/>}</div>
    {panel==="file"&&file&&!pending&&!previewError&&<FindBar key={active+fileView+Boolean(activeDiff)+nativePdf} inspector={inspectorRef} viewer={viewer}/>}
    <div className={css["file-preview-body"]}>{activeDiff?<section className={css["file-content"]} role="tabpanel" aria-label={t("本轮修改")}><Code text={activeDiff} diff/></section>:previewError?<div className={css["file-error"]} role="alert"><p>{t("无法预览文件：")}{previewError}</p><Button variant="outline" size="sm" onClick={()=>void open(panel==="file"?path:lastPath.current,file)}>{!connected?t("连接并预览"):t("重试")}</Button></div>:pending?<div className={css["file-loading"]} role="status"><LoaderCircle size={20} className={css.spin}/><span>{t("正在读取…")}</span></div>:<section className={css["file-content"]} role="tabpanel" aria-label={panel==="file"?(file?.name||path):t("工作区文件")}>{panel==="files"?tree(""):file?.unsupported?<Empty icon={File} title={file.unsupported}><p>{file.name} · {format(file.size)} B</p></Empty>:file?.officeUrl?<Suspense fallback={<p className={css["file-loading"]}>{t("正在读取…")}</p>}><OfficePreview key={file.id+file.version} name={file.name||file.path} url={file.officeUrl} onViewer={setViewer} onPage={page=>rememberPage(file.id,page)} pageRef={file.pageRef}/></Suspense>:file?.excel!==undefined?<ExcelPreview key={file.id+file.version} base64={file.excel}/>:file?.pdfUrl?nativePdf?pdfFrame:<Suspense fallback={<p className={css["file-loading"]}>{t("正在读取…")}</p>}>
      <PdfPreview key={file.id+file.version} url={file.pdfUrl} pageRef={file.pageRef} size={file.size!} name={file.name||file.path} onViewer={setViewer}>{pdfFrame}</PdfPreview>
    </Suspense>:file?.image?<div className={css["image-preview"]}><img src={file.image} alt={file.name||file.path}/></div>:file&&(isHtml&&file.html&&fileView==="preview"?<iframe key={file.id+file.version} className={css["pdf-preview"]} title={t("HTML 网页预览")} sandbox="allow-scripts" src={file.html}/>:isMarkdown&&fileView==="preview"?<div className={css["document-markdown"]}><Markdown text={file.text||""} base={absolute.replace(/[/\\][^/\\]*$/,"")}/></div>:<Code path={file.path} text={file.text||""}/>)}</section>}
    {panel==="file"&&showTree&&<aside id={treeId} ref={previewTree} className={css["preview-tree"]} aria-label={t("目录树")}>{error&&!directories[""]?<p className={css["file-tree-note"]} role="alert">{error}</p>:tree("")}</aside>}</div>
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
  const save=()=>mutate(async()=>{if(!validModel)throw Error(t("请选择可用的模型和推理等级"));await api(editing?.id?`/schedules/${editing.id}`:"/schedules",editing,editing?.id?"PATCH":"POST");setEditing(undefined);});
  const status:Record<string,string>={running:t("运行中"),idle:t("已完成"),paused:t("已中断"),error:t("失败"),skipped:t("已跳过"),truncated:t("达到输出上限")};
  return <><Dialog open={open} onOpenChange={value=>{if(!pending){onOpenChange(value);if(!value){setEditing(undefined);setError("");}}}}><DialogContent className={css["schedules-dialog"]}><DialogHeader><DialogTitle>{t("定时任务")}</DialogTitle><DialogDescription>{t("按")} {timezone||t("服务主机时区")} {t("运行。服务停机期间错过的计划可手动补跑一次。")}</DialogDescription></DialogHeader>{error&&<p role="alert" className={css["inline-error"]}>{error}</p>}
    {editing?<form onSubmit={e=>{e.preventDefault();void save();}} className={css["schedule-form"]}>
      <label className={css["field-label"]}>{t("任务名称")}<Input aria-label={t("任务名称")} required maxLength={200} value={editing.name||""} onChange={e=>update({name:e.target.value})}/></label>
      <label className={css["field-label"]}>{t("工作区")}<Select aria-label={t("任务工作区")} value={editing.workspaceId||""} onValueChange={value=>{setModelOptions(undefined);setError("");update({workspaceId:value,model:"",thinking:undefined});}}><option value="">{t("选择工作区")}</option>{app.state?.workspaces.filter(w=>!w.hidden).map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</Select></label>
      <label className={css["field-label"]}>{t("任务内容")}<Textarea aria-label={t("任务内容")} required rows={4} value={editing.prompt||""} onChange={e=>update({prompt:e.target.value})}/></label>
      <label className={css["field-label"]}>{t("模型")}<Select aria-label={t("任务模型")} value={editing.model||""} disabled={!modelOptions?.length} onValueChange={value=>update({model:value,thinking:modelOptions?.find(m=>`${m.provider}/${m.id}`===value)?.thinking})}><option value="">{workspaceId&&!modelOptions?t("正在加载模型…"):modelOptions?.length?t("选择可用模型"):t("没有可用模型")}</option>{modelOptions&&editing.model&&!taskModel&&<option disabled value={editing.model}>{editing.model} {t("· 不可用")}</option>}{modelOptions?.map(m=><option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>{m.name} · {m.provider}</option>)}</Select></label>
      <label className={css["field-label"]}>{t("运行模式")}<Select aria-label={t("任务模式")} value={editing.mode||"standard"} onValueChange={value=>update({mode:value as Mode})}>{agentModes(app.state?.preferences.modes).map(mode=><option key={mode.id} value={mode.id}>{modeName(mode)}</option>)}</Select></label>
      <label className={css["field-label"]}>{t("推理等级")}<Select aria-label={t("任务推理等级")} value={taskThinking} disabled={!taskModel} onValueChange={value=>update({thinking:value})}>{!validModel&&<option disabled value={taskThinking}>{taskModel?t("请选择支持的等级"):t("请先选择模型")}</option>}{taskModel?.thinkingLevels.map(value=><option value={value} key={value}>{thinkingLabel(value)}</option>)}</Select></label>
      <label className={css["field-label"]}>{t("频率")}<Select aria-label={t("任务频率")} value={editing.frequency||"daily"} onValueChange={value=>update({frequency:value as ScheduledTask["frequency"]})}><option value="once">{t("单次")}</option><option value="daily">{t("每天")}</option><option value="weekly">{t("每周")}</option></Select></label>
      {editing.frequency==="once"?<label className={css["field-label"]}>{t("运行日期")}<Input aria-label={t("运行日期")} required type="datetime-local" value={editing.runAt?new Date(Date.parse(editing.runAt)-new Date(editing.runAt).getTimezoneOffset()*60000).toISOString().slice(0,16):""} onChange={e=>update({runAt:e.target.value?new Date(e.target.value).toISOString():undefined})}/></label>:<label className={css["field-label"]}>{t("运行时间")}<Input aria-label={t("运行时间")} required type="time" value={editing.time||"09:00"} onChange={e=>update({time:e.target.value})}/></label>}
      {editing.frequency==="weekly"&&<label className={css["field-label"]}>{t("星期")}<Select aria-label={t("运行星期")} value={editing.weekday??1} onValueChange={value=>update({weekday:Number(value)})}>{[t("日"),t("一"),t("二"),t("三"),t("四"),t("五"),t("六")].map((name,i)=><option key={i} value={i}>{t("星期")}{name}</option>)}</Select></label>}
      <DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setEditing(undefined)}>{t("返回列表")}</Button><Button type="submit" disabled={pending||!validModel}>{t("保存任务")}</Button></DialogFooter>
    </form>:<><div className={css["schedule-list"]}>{!tasks.length&&<p className={css.muted}>{t("还没有定时任务。")}</p>}{tasks.map(task=><section key={task.id} className={css["schedule-card"]}><header><strong>{task.name}</strong><span>{task.lastStatus==="running"?status.running:task.enabled?t("已启用"):t("已暂停")}</span></header><p>{app.state?.workspaces.find(w=>w.id===task.workspaceId)?.name||t("工作区已移除")} · {task.frequency==="once"?t("单次"):task.frequency==="daily"?t("每天"):t("每周{0}", [t("日"),t("一"),t("二"),t("三"),t("四"),t("五"),t("六")][task.weekday??1])} {task.frequency==="once"?new Date(task.runAt||0).toLocaleString(document.documentElement.lang):task.time}</p><p>{task.model} · {thinkingLabel(task.thinking||"off")}</p>{task.nextRunAt&&<p>{t("下次：")}{new Date(task.nextRunAt).toLocaleString(document.documentElement.lang)}</p>}{task.lastStatus&&<p>{t("上次：")}{status[task.lastStatus]} {task.lastRunAt&&new Date(task.lastRunAt).toLocaleString(document.documentElement.lang)}</p>}{task.lastError&&<p className={css["inline-error"]}>{task.lastError}</p>}
      {task.missedSlot&&<><p>{t("自 {0} 起有计划未执行",new Date(task.missedSlot).toLocaleString(document.documentElement.lang))}</p>
        <div className={css["settings-actions"]}>{(["run","dismiss"] as const).map(action=><Button key={action} size="sm" variant={action==="run"?"outline":"ghost"} disabled={pending||task.lastStatus==="running"} onClick={()=>void mutate(()=>api(`/schedules/${task.id}/${action}`,{missedSlot:task.missedSlot}))}>{action==="run"?t("补跑一次"):t("忽略")}</Button>)}</div></>}
      <div className={css["settings-actions"]}><Button size="sm" variant="outline" disabled={pending||task.lastStatus==="running"} onClick={()=>edit(task)}>{t("编辑")}</Button><Button size="sm" variant="outline" disabled={pending||task.lastStatus==="running"} onClick={()=>void mutate(()=>api(`/schedules/${task.id}`,{enabled:!task.enabled},"PATCH"))}>{task.enabled?t("暂停"):t("启用")}</Button><Button size="sm" variant="outline" disabled={pending||task.lastStatus==="running"} onClick={()=>void mutate(()=>api(`/schedules/${task.id}/run`,{}))}>{t("立即运行")}</Button>{task.lastStatus==="running"&&<Button size="sm" variant="outline" onClick={()=>void mutate(()=>api(`/schedules/${task.id}/stop`,{}))}>{t("停止")}</Button>}{task.lastSessionId&&app.state?.sessions.some(s=>s.id===task.lastSessionId)&&<Button size="sm" variant="ghost" onClick={()=>{onOpenChange(false);void app.select(task.lastSessionId!);}}>{t("查看会话")}</Button>}<Button size="sm" variant="ghost" disabled={pending||task.lastStatus==="running"} onClick={()=>setRemoving(task)}>{t("删除")}</Button></div></section>)}</div><DialogFooter><Button onClick={()=>edit()}>{t("新建定时任务")}</Button></DialogFooter></>}
    </DialogContent></Dialog><Dialog open={Boolean(removing)} onOpenChange={value=>{if(!value&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("删除定时任务？")}</DialogTitle><DialogDescription>{t("删除“")}{removing?.name}{t("”的计划，已生成的会话会保留。")}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>{t("取消")}</Button><Button variant="destructive" disabled={pending} onClick={()=>void mutate(async()=>{await api(`/schedules/${removing!.id}`,undefined,"DELETE");setRemoving(undefined);})}>{t("确认删除")}</Button></DialogFooter></DialogContent></Dialog></>;
}
function openWorkspace(workspaceId:string) {
  useApp.getState().setPage("workbench");
  useApp.setState({workspaceId,activeId:"",snapshot:undefined,configuration:undefined,history:undefined,loading:false,error:""});
}

function WorkspaceDialog({defaultPath,editing,onAdded,onOpenChange}:{defaultPath:string;editing?:Workspace;onAdded:(id:string,initialSessionId?:string)=>void;onOpenChange:(value:boolean)=>void}) {
  const [path,setPath]=useState(defaultPath), [remote,setRemote]=useState(Boolean(editing?.remote)), [target,setTarget]=useState(editing?.remote?.target||""), [port,setPort]=useState("");
  const [addError,setAddError]=useState("");
  const [error,setError]=useState(""), [pending,setPending]=useState(false), [loading,setLoading]=useState(false);
  const browsing=useRef<AbortController>(), opened=useRef(true);
  const changePath=(value:string)=>{
    browsing.current?.abort();setPath(value);setError("");setLoading(false);
  };
  const chooseDirectory=async()=>{
    const controller=browsing.current=new AbortController();
    setLoading(true);setError("");
    try {
      const native=window.piDeskChooseDirectory;
      const result=await api<{path?:string|null;start?:string}>("/browse",{desktop:Boolean(native),path:editing?.path},"POST",controller.signal);
      if(controller.signal.aborted)return;
      const selected=native&&result.start?await native(result.start):result.path;
      if(!selected||controller.signal.aborted)return;
      setPath(selected);
      await api("/preferences",{lastWorkspaceDirectory:selected});
    } catch(e){if(!controller.signal.aborted)setError(t((e as Error).message));}
    finally{if(!controller.signal.aborted)setLoading(false);}
  };
  useEffect(()=>{
    opened.current=true;
    return ()=>{opened.current=false;browsing.current?.abort();};
  },[]);
  const disabled=pending||loading||!path.trim()||remote&&!target.trim()||path.trim()===editing?.path;
  const save=async()=>{
    if(disabled)return;
    browsing.current?.abort();setLoading(false);setPending(true);setError("");
    try {
      if(editing){
        await api(`/workspaces/${editing.id}`,{path},"PATCH");
        const app=useApp.getState();
        onOpenChange(false);
        void app.refresh().catch(app.fail);
        if(app.workspaceId===editing.id)void app.loadModels().catch(()=>{});
        return;
      }
      const w=await api<Workspace & {initialSessionId?:string}>("/workspaces",{path,remote,target,port:port?Number(port):undefined,startSession:true});
      if(opened.current){onAdded(w.id,w.initialSessionId);onOpenChange(false);}
    } catch(e){if(opened.current)(editing?setError:setAddError)(t((e as Error).message));}
    finally{if(opened.current)setPending(false);}
  };
  return <><Dialog open onOpenChange={open=>{if(!editing||!pending)onOpenChange(open);}}><DialogContent className={css["workspace-dialog"]}>
    <DialogHeader><DialogTitle>{editing?t("修改工作区目录"):t("添加工作区")}</DialogTitle><DialogDescription>{editing?t("请选择已有目录。会话和定时任务将使用新目录，项目文件不会被移动或删除。"):remote?t("使用已有 SSH 配置、密钥和 known_hosts 校验连接；首次连接会上传独立 Go helper；Pi、模型认证与会话历史在本机运行，远端无需 Node。"):t("输入项目路径，或点击「浏览」选择文件夹。缺少的目录会在添加时创建。")}</DialogDescription></DialogHeader>
    <form onSubmit={e=>{e.preventDefault();void save();}}>
      {editing?<div className={css["field-label"]}>{t("当前目录")}<span className={css["settings-path"]}>{remote?target+":"+defaultPath:defaultPath}</span></div>:<label className={css["field-label"]}>{t("工作区类型")}<Select aria-label={t("工作区类型")} value={remote?"ssh":"local"} disabled={pending} onValueChange={value=>{setRemote(value==="ssh");changePath(value==="ssh"?"":defaultPath);}}><option value="local">{t("本地")}</option><option value="ssh">SSH</option></Select></label>}
      {!editing&&remote&&<><label className={css["field-label"]}>{t("SSH 主机别名")}<Input aria-label={t("SSH 主机别名")} value={target} onChange={e=>setTarget(e.target.value)} disabled={pending} placeholder={t("~/.ssh/config 中的 Host")}/></label><label className={css["field-label"]}>{t("端口（留空使用 SSH 配置）")}<Input aria-label={t("SSH 端口")} type="number" min={1} max={65535} value={port} onChange={e=>setPort(e.target.value)} disabled={pending}/></label></>}
      <label className={css["field-label"]} htmlFor="workspace-path">{editing?(remote?t("新远端目录（绝对路径）"):t("新目录")):remote?t("远端项目绝对路径"):t("项目路径")}</label>
      <div className={css["input-action"]}><Input id="workspace-path" value={path} disabled={pending} placeholder={remote?"/home/user/project":undefined} onChange={e=>changePath(e.target.value)}/>{!remote&&<Button variant="outline" disabled={pending||loading} onClick={()=>void chooseDirectory()}>{t("浏览")}</Button>}</div>
      {loading&&<p role="status" className={css.muted}>{t("正在等待选择文件夹…")}</p>}
      {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}
      {pending&&remote&&<p role="status">{editing?t("正在验证远端目录…"):t("正在连接并准备远端环境。关闭窗口后，连接仍会继续。")}</p>}
      <DialogFooter><Button variant="outline" disabled={Boolean(editing)&&pending} onClick={()=>onOpenChange(false)}>{t("取消")}</Button><Button type="submit" disabled={disabled}>{pending&&<LoaderCircle size={14} className={css.spin}/>}{editing?t("确认修改"):t("添加工作区")}</Button></DialogFooter>
    </form></DialogContent></Dialog>
    <Dialog open={Boolean(addError)} onOpenChange={()=>setAddError("")}><DialogContent><DialogHeader><DialogTitle>{t("无法添加工作区")}</DialogTitle><DialogDescription role="alert">{addError}</DialogDescription></DialogHeader><DialogFooter><Button onClick={()=>setAddError("")}>{t("关闭")}</Button></DialogFooter></DialogContent></Dialog></>;
}

function WorkspaceAgentDialog({workspace,onOpenChange}:{workspace:Workspace;onOpenChange:()=>void}) {
  const app=useApp(), [draft,setDraft]=useState({...workspace.agent}), [models,setModels]=useState<Catalog["models"]>([]), [pending,setPending]=useState(false), [error,setError]=useState("");
  const roles=app.state?.preferences.roles||[], modes=agentModes(app.state?.preferences.modes);
  useEffect(()=>{let alive=true;void api<Catalog>(`/models?workspaceId=${encodeURIComponent(workspace.id)}`).then(value=>{if(alive)setModels(value.models);}).catch(()=>{});return()=>{alive=false;}},[workspace.id]);
  const save=async()=>{setPending(true);setError("");try{await api(`/workspaces/${workspace.id}`,{agent:{mode:draft.mode||null,roleId:draft.roleId||null,model:draft.model||null,thinking:draft.thinking||null,instructions:draft.instructions||null}},"PATCH");await app.refresh();onOpenChange();}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  return <Dialog open onOpenChange={open=>{if(!open&&!pending)onOpenChange();}}><DialogContent className={css["workspace-dialog"]}><DialogHeader><DialogTitle>{t("Agent 配置 · {0}",workspace.name)}</DialogTitle><DialogDescription>{t("仅影响此工作区新建的会话，已有会话保持原配置。")}</DialogDescription></DialogHeader>
    <label className={css["field-label"]}>{t("默认模式")}<Select value={draft.mode||""} onValueChange={value=>setDraft({...draft,mode:value||undefined})}><option value="">{t("跟随全局默认")}</option>{modes.map(mode=><option key={mode.id} value={mode.id}>{modeName(mode)}</option>)}</Select></label>
    <label className={css["field-label"]}>{t("默认角色")}<Select value={draft.roleId||""} onValueChange={value=>setDraft({...draft,roleId:value||undefined})}><option value="">{t("跟随全局默认")}</option>{roles.map(role=><option key={role.id} value={role.id}>{role.name}</option>)}</Select></label>
    <label className={css["field-label"]}>{t("默认模型")}<Select value={draft.model||""} onValueChange={value=>setDraft({...draft,model:value||undefined})}><option value="">{t("跟随项目默认")}</option>{models.map(model=><option key={`${model.provider}/${model.id}`} value={`${model.provider}/${model.id}`}>{model.name||model.id}</option>)}</Select></label>
    <label className={css["field-label"]}>{t("默认思考强度")}<Select value={draft.thinking||""} onValueChange={value=>setDraft({...draft,thinking:value||undefined})}><option value="">{t("跟随模型默认")}</option>{["off","minimal","low","medium","high","xhigh","max"].map(value=><option key={value} value={value}>{thinkingLabel(value)}</option>)}</Select></label>
    <label className={css["field-label"]}>{t("工作区提示词")}<Textarea rows={5} value={draft.instructions||""} onChange={event=>setDraft({...draft,instructions:event.target.value||undefined})} placeholder={t("只对这个工作区的新会话生效")}/></label>
    {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}<DialogFooter><Button variant="outline" disabled={pending} onClick={onOpenChange}>{t("取消")}</Button><Button disabled={pending} onClick={()=>void save()}>{pending&&<LoaderCircle size={14} className={css.spin}/>} {t("保存配置")}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

type UpdateAction = "check" | "download" | "install";
type Release = {tag:string;url:string;notes?:string;downloaded?:boolean;diskImage?:boolean};
const desktopUpdate=(window as Window & {piDeskUpdate?:(action:UpdateAction,progress?:(percent:number)=>void)=>Promise<{version?:string;releaseNotes?:string;downloaded?:boolean;diskImage?:boolean;error?:string}>}).piDeskUpdate;

function releaseItems(notes:string) {
  // GitHub's Atom feed contains HTML, the releases API returns Markdown. Omit the installation appendix.
  const changes=notes.split(/^###\s+安装\s*$|<h3\b[^>]*>安装<\/h3>/im,1)[0].trim();
  if(changes.startsWith("<")){
    const template=document.createElement("template");
    template.innerHTML=changes;
    const items=Array.from(template.content.querySelectorAll("li,p"),item=>item.textContent.trim());
    return items.length?items:[template.content.textContent?.trim()].filter(Boolean);
  }
  return changes.split(/\r?\n/).filter(Boolean).map(markdownText).filter(Boolean);
}

function downloadWebUpdate(tag:string,progress:(percent:number)=>void) {
  return new Promise<void>((resolve,reject)=>{
    const request=new XMLHttpRequest();
    request.open("GET",base+"/api/version/download?tag="+encodeURIComponent(tag));
    request.responseType="blob";
    request.onprogress=e=>{if(e.lengthComputable)progress(e.loaded/e.total*100);};
    request.onloadend=()=>{
      if(request.status!==200||!request.response?.size){reject(new Error(t("下载更新失败，请重试。")));return;}
      const link=document.createElement("a");
      link.href=URL.createObjectURL(request.response);
      link.download="pi-desk.tgz";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      resolve();
    };
    request.send();
  });
}

function SettingsFooter({open,onOpenChange,tab,setTab}:{open:boolean;onOpenChange:(value:boolean)=>void;tab:string;setTab:(tab:string)=>void}) {
  const access=useMobile(open&&tab==="mobile");
  const app=useApp();const [pending,setPending]=useState(false);
  const [error,setError]=useState("");const fail=(error:unknown)=>setError(error instanceof Error?error.message:String(error));
  useEffect(()=>setError(""),[open,tab]);
  const [maxRetries,setMaxRetries]=useState(String(app.state?.preferences.maxRetries??3));
  useEffect(()=>setMaxRetries(String(app.state?.preferences.maxRetries??3)),[open,app.state?.preferences.maxRetries]);
  const [notifications,setNotifications]=useState(()=>localStorage.getItem("pi-desk.notifications")==="true");
  const [release,setRelease]=useState<Release>(),[updateOpen,setUpdateOpen]=useState(false);
  const [busy,setBusy]=useState<UpdateAction>(),[updateError,setUpdateError]=useState(""),[progress,setProgress]=useState<number>();
  const checkTimer=useRef<number>(),later=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    checkTimer.current=window.setTimeout(()=>void runUpdate("check"),1000);
    return ()=>clearTimeout(checkTimer.current);
  },[]);
  async function runUpdate(action:UpdateAction) {
    clearTimeout(checkTimer.current);
    if(busy)return;
    setBusy(action);setUpdateError("");setProgress(undefined);
    try {
      if(desktopUpdate){
        const result=await desktopUpdate(action,action==="download"?setProgress:undefined);
        if(result.error)throw new Error(t(result.error));
        if(action==="check"){
          setRelease(result.version?{tag:result.version,url:"https://github.com/saucer-man/pi-desk/releases/tag/"+result.version,notes:result.releaseNotes,downloaded:result.downloaded,diskImage:result.diskImage}:undefined);
        }else if(action==="download"&&release){
          if(!result.downloaded)throw new Error(t("下载更新失败，请重试。"));
          setRelease({...release,downloaded:true});
        }
      }else if(action==="check"){
        const {latest}=await api<{latest:Release}>("/version?check=1");
        if(!latest.tag)throw new Error(t("当前没有公开发布版本"));
        const next=latest.tag.replace(/^v/,"");
        setRelease(/^\d+\.\d+\.\d+$/.test(next)&&next.localeCompare(version,"en",{numeric:true})>0?latest:undefined);
      }else if(action==="download"&&release){
        await downloadWebUpdate(release.tag,setProgress);
        setRelease({...release,downloaded:true});
      }
    }catch(error){
      if(action==="check")setRelease(undefined);
      setUpdateError(error instanceof Error?error.message:String(error));
    }finally{setBusy(undefined);}
  }
  const notes=useMemo(()=>releaseItems(release?.notes||""),[release?.notes]);
  const ready=release?.downloaded,latest=release?.tag.replace(/^v/,"");
  useLayoutEffect(()=>{if(updateOpen&&ready)later.current?.focus();},[updateOpen,ready,busy]);
  const checkUpdate=()=>{setUpdateOpen(true);if(!busy&&!ready)void runUpdate("check");};
  const closeUpdate=()=>setUpdateOpen(false);
  const updateTitle=busy==="check"?t("正在检查更新…"):busy==="download"?t("正在下载更新…"):busy==="install"?t("正在重启…"):ready?t("更新已下载"):release?t("软件有更新"):updateError?t("检查更新失败"):t("当前已是最新版本");
  const openAbout=()=>{onOpenChange(true);setTab("about");};
  const enableNotifications=async()=>{setError("");if(window.piDeskWindows){try{await api("/preferences",{windowsNotifications:!app.state?.preferences.windowsNotifications});await app.refresh();}catch(error){fail(error);}return;}if(notifications){setNotifications(false);localStorage.setItem("pi-desk.notifications","false");return;}try{if(!("Notification" in window))throw Error(t("当前浏览器不支持通知"));const permission=await Notification.requestPermission();if(permission!=="granted")throw Error(t("未获得通知权限，请在浏览器站点设置中允许通知"));setNotifications(true);localStorage.setItem("pi-desk.notifications","true");}catch(error){fail(error);}};
  const [fontSize,setFontSize]=useState(()=>Math.max(12,Math.min(18,Number(localStorage.getItem("pi-desk.font-size"))||14)));const [textFont,setTextFont]=useState(readTextFont);const [enter,setEnter]=useState(()=>localStorage.getItem("pi-desk.enter")||"enter");
  useEffect(()=>{if(open && tab==="models")void app.loadModels().catch(fail);},[open,tab]);
  const titles:Record<string,string>={appearance:t("外观"),agent:t("Agent 设置"),modes:t("模式管理"),roles:t("角色管理"),models:t("模型管理"),prompts:t("提示词管理"),skills:t("技能管理"),mcp:t("MCP 管理"),plugins:t("插件管理"),mobile:t("远程访问"),about:t("关于软件")};
  const size=(value:number)=>{const n=Math.max(12,Math.min(18,value));setFontSize(n);document.body.style.setProperty("--ui-font-scale",String(n/14));localStorage.setItem("pi-desk.font-size",String(n));document.body.style.setProperty("--dsh-content-font-size",n+"px");document.body.style.setProperty("--dsh-content-font-delta",n-14+"px");};
  const font=(value:string)=>{localStorage.setItem("pi-desk.text-font",value);applyTextFont(value);};
  return <><footer className={css["sidebar-footer"]}>
    <Button variant="ghost" size="sm" onClick={()=>onOpenChange(true)}><Settings2 size={18}/>{t("设置")}</Button>
    <MobileLink access={access} copy={copyText} settings={()=>{onOpenChange(true);setTab("mobile");}}/>
    {release?<div className={css["update-badge"]}>
      <button type="button" className={css.version} aria-label={t("版本 {0}", version)} onClick={openAbout}>v{version}</button>
      <button type="button" className={css["update-status"]} aria-haspopup="dialog" onClick={()=>setUpdateOpen(true)}><strong>{busy==="download"?t("下载中"):ready?t("已下载"):t("有更新")}</strong></button>
    </div>:<button type="button" className={css.version} aria-label={t("版本 {0}", version)} onClick={openAbout}>v{version}</button>}
  </footer>
  <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className={classes("settings-dialog")}><DialogTitle className={classes("settings-title")}>{t("设置")}</DialogTitle><DialogDescription className={classes("sr-only")}>{t("Pi Desk 的外观、agent、模式、角色、模型、prompt、skills、MCP、插件与软件信息。")}</DialogDescription><nav className={classes("settings-nav")} aria-label={t("设置")}>{[["appearance",Sliders],["agent",Sparkles],["modes",Sliders],["roles",MessageSquare],["models",Database],["prompts",FileCode2],["skills",Sparkles],["mcp",Workflow],["plugins",Plugin],["mobile",PhoneIcon],["about",Activity]].map(([id,Icon])=>{const I=Icon as IconComponent;return <button key={String(id)} aria-current={tab===id?"page":undefined} className={tab===id?css.active:""} onClick={()=>setTab(String(id))}><I size={16}/>{titles[String(id)]}</button>;})}</nav><header className={classes("settings-header")}><h3>{titles[tab]}</h3></header><div className={css["settings-content"]}>
    {tab==="mobile"&&<MobileSettings access={access}/>}
    {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
    {tab==="appearance"&&<>
      <section className={css["agent-settings-section"]}><h3>{t("界面设置")}</h3>
        <div className={css["setting-row"]}><div><strong>{t("主题")}</strong><p>{t("选择浅色、深色或跟随系统的工作界面")}</p></div><Select aria-label={t("主题")} value={app.state?.preferences.theme||"light"} onValueChange={value=>void api("/preferences",{theme:value}).catch(fail)}><option value="light">{t("浅色")}</option><option value="dark">{t("深色")}</option><option value="system">{t("跟随系统")}</option></Select></div>
        <div className={css["setting-row"]}><div><strong>{t("语言")}</strong><p>{t("选择 Pi Desk 的界面语言")}</p></div><Select aria-label={t("语言")} value={document.documentElement.lang} disabled={pending} onValueChange={async language=>{setPending(true);try{await api("/preferences",{language});sessionStorage.setItem("pi-desk.language-settings","open");location.reload();}catch(error){fail(error);setPending(false);}}}><option value="zh-CN">简体中文</option><option value="en">English</option></Select></div>
        <div className={css["setting-row"]}><div><strong>{t("字体")}</strong><p>{t("用于界面和对话正文，代码使用独立字体")}</p></div><Select aria-label={t("字体")} value={textFont} onValueChange={value=>{setTextFont(value);font(value);}}>{FONT_OPTIONS.map(([value,label])=><option value={value} key={value}>{label}</option>)}{textFont&&!FONT_OPTIONS.some(([value])=>value===textFont)&&<option value={textFont}>{t("自定义字体")}</option>}</Select></div>
        <div className={css["setting-row"]}><div><strong>{t("字号")}</strong><p>{t("调整界面文字的整体大小")}</p></div><Select aria-label={t("字号")} value={fontSize} onValueChange={value=>size(Number(value))}>{[12,13,14,15,16,17,18].map(n=><option value={n} key={n}>{n} px</option>)}</Select></div>
      </section>
      <section className={css["agent-settings-section"]}><h3>{t("代码设置")}</h3><p className={css.muted}>{t("设置文件与差异视图使用的主题、字号和显示方式。")}</p>
        <div className={css["setting-row"]}><div><strong>{t("浅色代码主题")}</strong><p>{t("浅色界面下代码内容使用的高亮主题。")}</p></div><Select aria-label={t("浅色代码主题")} value={app.code.lightTheme} onValueChange={value=>app.setCode({lightTheme:value})}>{CODE_THEMES.map(([value,label])=><option value={value} key={value}>{label}</option>)}</Select></div>
        <div className={css["setting-row"]}><div><strong>{t("深色代码主题")}</strong><p>{t("深色界面下代码内容使用的高亮主题。")}</p></div><Select aria-label={t("深色代码主题")} value={app.code.darkTheme} onValueChange={value=>app.setCode({darkTheme:value})}>{CODE_THEMES.map(([value,label])=><option value={value} key={value}>{label}</option>)}</Select></div>
        <div className={css["setting-row"]}><div><strong>{t("显示行号")}</strong><p>{t("在文件内容和差异视图中显示行号。")}</p></div><input className={css["appearance-switch"]} role="switch" type="checkbox" aria-label={t("显示行号")} checked={app.code.lineNumbers} onChange={e=>app.setCode({lineNumbers:e.target.checked})}/></div>
        <div className={css["setting-row"]}><div><strong>{t("长行自动换行")}</strong><p>{t("代码内容过长时自动换行。")}</p></div><input className={css["appearance-switch"]} role="switch" type="checkbox" aria-label={t("长行自动换行")} checked={app.code.wrap} onChange={e=>app.setCode({wrap:e.target.checked})}/></div>
        <div className={css["setting-row"]}><div><strong>{t("代码字号")}</strong><p>{t("调整文件预览和差异视图的默认字号。")}</p></div><Select aria-label={t("代码字号")} value={app.code.fontSize} onValueChange={value=>app.setCode({fontSize:Number(value)})}>{[10,11,12,13,14,15,16,17,18].map(n=><option value={n} key={n}>{n} px</option>)}</Select></div>
      </section>
    </>}
    {tab==="modes"&&<ModeSettings/>}
    {tab==="roles"&&<RoleSettings/>}
    {tab==="models"&&<ModelSettings/>}
    {tab==="skills"&&<SkillList key={app.workspaceId}/>}
    {tab==="mcp"&&<McpManager key={app.workspaceId}/>}
    {tab==="prompts"&&<ResourceManager/>}
    {tab==="plugins"&&<PluginManager/>}
    {tab==="agent"&&<><section className={css["agent-settings-section"]}><h3>{t("模型请求")}</h3><div className={css["setting-row"]}><div><label htmlFor="max-retries"><strong>{t("最大重试次数")}</strong></label><p>{t("网络失败、限流或服务暂时不可用时自动重试，耗尽后停止。默认 3 次，设为 0 不重试。")}</p></div><Input id="max-retries" style={{width:88,flexShrink:0}} type="number" min={0} max={100} step={1} required value={maxRetries} disabled={pending} onChange={e=>setMaxRetries(e.target.value)} onBlur={e=>{if(!e.currentTarget.reportValidity()){setMaxRetries(String(app.state?.preferences.maxRetries??3));return;}const value=e.currentTarget.valueAsNumber;if(value===app.state?.preferences.maxRetries)return;setPending(true);setError("");void api("/preferences",{maxRetries:value}).catch(error=>{setMaxRetries(String(app.state?.preferences.maxRetries??3));fail(error);}).finally(()=>setPending(false));}}/></div></section><section className={css["agent-settings-section"]}><h3>{t("任务通知")}</h3><div className={css["setting-row"]}><div><strong>{window.piDeskWindows?t("Windows 托盘通知"):t("浏览器通知")}</strong><p>{window.piDeskWindows?t("窗口隐藏到托盘后仍会通知。点击通知返回对应会话。"):t("页面保持打开时，其他会话完成后发送通知；关闭浏览器后可通过未读标记查看结果。")}</p></div><Button variant="outline" onClick={()=>void enableNotifications()}>{(window.piDeskWindows?app.state?.preferences.windowsNotifications:notifications)?t("关闭通知"):t("启用通知")}</Button></div></section><section className={css["agent-settings-section"]}><h3>{t("输入与会话设置")}</h3><div className={classes("setting-row")}><div><strong>{t("发送消息")}</strong><p>{t("换行不会发送；中文输入法组合期间不触发发送")}</p></div><Select aria-label={t("发送消息按键")} value={enter} onValueChange={value=>{setEnter(value);localStorage.setItem("pi-desk.enter",value);}}><option value="enter">{t("Enter 发送")}</option><option value="ctrl-enter">{t("Ctrl / ⌘ + Enter 发送")}</option></Select></div></section></>}
    {tab==="about"&&<><div className={css["about-brand"]}><span>π</span><div><h3>Pi Desk</h3><p>{desktopUpdate ? t("桌面版") : t("Node.js + Web · Pi SDK 本地工作台")}</p></div></div><dl className={css["about-versions"]}><div><dt>{t("软件版本")}</dt><dd aria-label={t("软件版本")}>v{version}</dd></div><div><dt>{t("Pi SDK 版本")}</dt><dd aria-label={t("Pi SDK 版本")}>v{piVersion}</dd></div></dl><div className={classes("settings-actions about-actions")}><Button variant="outline" onClick={checkUpdate}>{t("检查更新")}</Button></div></>}
    </div></DialogContent></Dialog>
    <Dialog open={updateOpen} onOpenChange={setUpdateOpen}><DialogContent className={css["update-dialog"]}>
      <DialogHeader className={css["update-header"]}>
        <img src={brandLogo} width={42} height={42} alt=""/>
        <div><DialogTitle>{updateTitle}</DialogTitle>
          <DialogDescription>{t("当前版本号：{0}","v"+version)}{release&&busy!=="check"&&<strong>{t("最新版本号：{0}","v"+latest)}</strong>}</DialogDescription>
        </div>
      </DialogHeader>
      {busy==="download"&&<div className={css["update-progress"]}>
        <progress aria-label={t("下载进度")} max={100} value={progress}/>{progress!==undefined&&<span>{Math.floor(progress)}%</span>}
      </div>}
      {release&&!busy&&!ready&&<div className={css["update-notes"]}>
        <strong>{t("更新说明")}</strong>
        {!!notes.length&&<ul>{notes.map((note,i)=><li key={i}>{note}</li>)}</ul>}
        <a href={release.url} target="_blank" rel="noreferrer">{t("查看发布与升级说明")} ↗</a>
      </div>}
      {ready&&!busy&&<p>{!desktopUpdate?t("请在终端停止旧服务，再从下载目录运行 npx ./pi-desk.tgz web。"):release.diskImage?t("打开安装包后，Pi Desk 将退出。将新版本拖入「应用程序」完成更新。"):t("点击「确定」重启并安装更新。重启会暂停正在运行的任务。")}</p>}
      {updateError&&<p role="alert" className={css["inline-error"]}>{updateError}</p>}
      <DialogFooter>
        {busy?<Button variant="outline" disabled={busy==="install"} onClick={closeUpdate}>{busy==="download"?t("在后台下载"):t("关闭")}</Button>
          :ready&&desktopUpdate?<><Button variant="outline" ref={later} data-modal-autofocus onClick={closeUpdate}>{release.diskImage?t("稍后"):t("暂不重启")}</Button><Button onClick={()=>void runUpdate("install")}>{release.diskImage?t("打开安装包"):t("确定")}</Button></>
          :release&&!ready?<><Button variant="outline" data-modal-autofocus onClick={closeUpdate}>{t("取消")}</Button><Button onClick={()=>void runUpdate("download")}>{t("更新")}</Button></>
          :updateError?<><Button variant="outline" onClick={closeUpdate}>{t("取消")}</Button><Button onClick={checkUpdate}>{t("重试")}</Button></>
          :<Button data-modal-autofocus onClick={closeUpdate}>{t("确定")}</Button>}
      </DialogFooter>
    </DialogContent></Dialog></>;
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
  const save=async(data:Record<string,unknown>)=>{setPending(true);setError("");setNotice("");try{const proxy=await api<NonNullable<typeof config>>("/proxy",data);useApp.setState(({state})=>state?{state:{...state,preferences:{...state.preferences,proxy}}}:{});setNotice(t("代理已保存，将用于后续模型请求。"));}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(provider!==undefined)return <section className={classes("settings-section proxy-settings")} aria-label={t("供应商代理设置")}><p className={css["model-help"]}>{provider||t("先填写或选择供应商")} {t("· 供应商代理优先，未设置时继承全局代理。")}</p><label className={css["field-label"]} htmlFor={id+"-mode"}>{t("供应商连接方式")}</label><Select id={id+"-mode"} aria-label={t("供应商连接方式")} value={mode} disabled={pending||!provider.trim()} onValueChange={setMode}><option value="inherit">{t("继承全局代理")}</option><option value="custom">{t("单独设置代理")}</option><option value="direct">{t("直连（不使用代理）")}</option></Select>{mode==="custom"&&<><label className={css["field-label"]} htmlFor={id+"-address"}>{t("供应商代理地址")}</label><Input id={id+"-address"} aria-label={t("供应商代理地址")} type="url" maxLength={2048} value={address} disabled={pending} onChange={event=>setAddress(event.target.value)} placeholder="http://127.0.0.1:7890"/></>}<p className={css["model-help"]}>{t("保存后用于该供应商的认证、拉取、测试和模型请求，无需重启。")}</p><Button variant="outline" size="sm" disabled={pending||!provider.trim()||mode==="custom"&&!address.trim()} onClick={()=>void save({provider,proxy:mode==="direct"?null:mode==="custom"?address:""})}>{pending&&<LoaderCircle size={14} className={css.spin}/>}{t("保存供应商代理")}</Button>{error&&<p role="alert" className={css["inline-error"]}>{error}</p>}{notice&&<p role="status" className={css["model-help"]}>{notice}</p>}</section>;
  return <section className={classes("settings-section proxy-settings")} aria-label={t("代理设置")}><h3>{t("代理设置")}</h3><p className={css["model-help"]}>{t("用于模型请求（含压缩和子任务），支持 HTTP / HTTPS 代理。优先级：供应商设置、全局设置；保存后无需重启。")}</p>
    <form onSubmit={e=>{e.preventDefault();void save({proxy:global});}}><label className={css["field-label"]} htmlFor="global-proxy">{t("全局代理")}</label><Input id="global-proxy" type="url" maxLength={2048} value={global} disabled={pending} onChange={e=>setGlobal(e.target.value)} placeholder="http://127.0.0.1:7890"/><p className={css["model-help"]}>{t("留空时直连。代理地址支持填写认证信息。")}</p><Button size="sm" variant="outline" type="submit" disabled={pending}>{t("保存全局代理")}</Button></form>
    {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}{notice&&<p role="status" className={css["model-help"]}>{notice}</p>}
  </section>;
}

function ModelTestDialog({target,onClose}:{target?:{provider:string;model:string;draft?:{provider:ManagedProvider;model:ManagedModel}};onClose:()=>void}) {
  const [prompt,setPrompt]=useState(t("请只回复 OK。")),[logs,setLogs]=useState<ModelProbeLog[]>([]),[reply,setReply]=useState(""),[pending,setPending]=useState(false);
  const controller=useRef<AbortController>(),logRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{setPrompt(t("请只回复 OK。"));setLogs([]);setReply("");setPending(false);return()=>{controller.current?.abort();controller.current=undefined;};},[target]);
  useEffect(()=>{const element=logRef.current;if(element)element.scrollTop=element.scrollHeight;},[logs.length]);
  const receive=(event:ModelProbeLog)=>{setLogs(items=>[...items,event]);if(event.kind==="output")setReply(value=>value+String(event.data));};
  const send=async()=>{
    if(!target||pending||!prompt.trim())return;const abort=new AbortController();controller.current=abort;setPending(true);setReply("");
    const accept=(event:ModelProbeLog)=>{if(controller.current===abort)receive(event);};
    try{const response=await fetch(base+"/api/models/test?stream=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...target,prompt}),signal:abort.signal});
      if(!response.ok)throw new Error((await response.json()).error||`HTTP ${response.status}`);
      const reader=response.body!.getReader(),decoder=new TextDecoder();let buffer="";
      for(;;){const {done,value}=await reader.read();buffer+=decoder.decode(value,{stream:!done});const lines=buffer.split("\n");buffer=lines.pop()||"";for(const line of lines)if(line.trim())accept(JSON.parse(line));if(done){if(buffer.trim())accept(JSON.parse(buffer));break;}}
    }catch(error){accept({at:new Date().toISOString(),kind:"error",data:{message:abort.signal.aborted?t("测试已取消"):(error as Error).message}});}finally{if(controller.current===abort){controller.current=undefined;setPending(false);}}
  };
  const labels:Record<ModelProbeLog["kind"],string>={info:t("开始测试"),request:t("发送请求"),response:t("收到响应"),output:t("模型输出"),result:t("测试完成"),error:t("测试失败")};
  return <Dialog open={Boolean(target)} onOpenChange={open=>{if(!open){controller.current?.abort();onClose();}}}><DialogContent className={css["model-test-dialog"]}><DialogHeader><DialogTitle>{t("测试模型连接")}</DialogTitle><DialogDescription>{target?.provider} / {target?.model} {t("· 显示原始请求、响应、错误链和生效代理，含认证凭据。")}</DialogDescription></DialogHeader>
    <label className={css["model-test-prompt"]}>{t("测试提示词")}<Textarea aria-label={t("测试提示词")} maxLength={10000} value={prompt} disabled={pending} onChange={event=>setPrompt(event.target.value)}/></label>
    <div className={css["model-probe-logs"]} ref={logRef} role="log" aria-label={t("请求与响应日志")} aria-live="polite" tabIndex={0}>{logs.length?logs.map((event,index)=><div className={css["model-probe-event"]} key={index}><div><time>{new Date(event.at).toLocaleTimeString()}</time><strong className={event.kind==="error"?css["inline-error"]:undefined}>{labels[event.kind]}</strong></div><pre>{typeof event.data==="string"?event.data:JSON.stringify(event.data,null,2)}</pre></div>):<p className={css.muted}>{t("填写提示词并发送，查看连接过程和响应。")}</p>}</div>
    {reply&&<div className={css["model-probe-reply"]}><strong>{t("模型回复")}</strong><pre>{reply}</pre></div>}
    <DialogFooter className={css["model-dialog-actions"]}>{pending?<Button variant="outline" onClick={()=>controller.current?.abort()}>{t("停止测试")}</Button>:<Button variant="outline" onClick={onClose}>{t("关闭")}</Button>}<Button disabled={pending||!prompt.trim()} onClick={()=>void send()}>{pending?<LoaderCircle size={14} className={css.spin}/>:<Zap size={14}/>} {pending?t("测试中…"):logs.length?t("重新发送"):t("发送测试")}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function ModelSettings() {
  const app=useApp();const [config,setConfig]=useState<ModelConfig>(),[query,setQuery]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [access,setAccess]=useState<"api"|"api_key"|"oauth">("api"),[oauthProvider,setOauthProvider]=useState("");
  const [keyAuth,setKeyAuth]=useState<{provider:string;key:string;saved?:string;baseUrl?:string}>({provider:"",key:""});
  const [editor,setEditor]=useState<{providerOnly:boolean;newProvider:boolean;originalProvider:string;originalModel:string;provider:ManagedProvider;model:ManagedModel;key:string;providerJSON:string;modelJSON:string;reserve:string;recent:string;discovered:ManagedModel[];picks:string[]}>();
  const [selecting,setSelecting]=useState<{provider:string;picks:string[]}>(),[removing,setRemoving]=useState<{provider:string;model?:string}>(),[test,setTest]=useState<Parameters<typeof ModelTestDialog>[0]["target"]>(),[settingsProvider,setSettingsProvider]=useState<Catalog["providers"][number]>();
  const errorRef=useRef<HTMLParagraphElement>(null);const endpoint="/model-config";
  const load=async()=>{setConfig(await api<ModelConfig>(endpoint));};
  useEffect(()=>{void load().catch(e=>setError(e.message));},[]);
  useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
  const run=async(operation:()=>Promise<void>)=>{setPending(true);setError("");setNotice("");try{await operation();if(!useApp.getState().connected)await app.loadModels();}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  const begin=(provider?:ManagedProvider,model?:ManagedModel,providerOnly=false)=>{
    const p=provider||{id:"",baseUrl:"",api:"openai-completions",models:[]},m=model||{id:""} as ManagedModel;
    const {id:_id,baseUrl:_url,api:_api,apiKey:_key,hasApiKey:_has,models:_models,...pExtra}=p;
    const {id:_mid,name:_name,contextWindow:_context,maxTokens:_max,reasoning:_reason,input:_input,compaction,...mExtra}=m;
    setAccess("api");setOauthProvider("");setKeyAuth({provider:"",key:""});setError("");setNotice("");
    setEditor({providerOnly,newProvider:!provider,originalProvider:provider?.id||"",originalModel:model?.id||"",provider:{...p},model:{...m},key:p.apiKey||"",providerJSON:JSON.stringify(pExtra,null,2),modelJSON:JSON.stringify(mExtra,null,2),reserve:String(compaction?.reserveTokens??""),recent:String(compaction?.keepRecentTokens??""),discovered:p.models.map(m=>({...m})),picks:app.catalog?.selection?.[p.id]||p.models.map(m=>m.id)});
  };
  const updateProvider=(key:string,value:unknown)=>setEditor(e=>e&&({...e,provider:{...e.provider,[key]:value}}));
  const [match,setMatch]=useState<{provider:string;contextWindow:number;maxTokens:number;reasoning:boolean;input:string[]}>();
  const lookup=editor&&!editor.originalModel&&access==="api"&&editor.model.id.trim()&&editor.provider.api?
    new URLSearchParams({api:editor.provider.api,id:editor.model.id.trim()}).toString():"";
  useEffect(()=>{
    setMatch(undefined);if(!lookup)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>void api<typeof match>("/models/capabilities?"+lookup,undefined,"GET",controller.signal).then(value=>{if(!controller.signal.aborted)setMatch(value);}).catch(()=>{}),180);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[lookup]);
  const updateModel=(key:string,value:unknown)=>setEditor(e=>e&&({...e,model:{...e.model,[key]:value}}));
  const draft=()=>{
    if(!editor)throw Error(t("请先打开模型配置"));
    const object=(text:string,label:string)=>{const value=JSON.parse(text||"{}");if(!value||typeof value!=="object"||Array.isArray(value))throw Error(t("{0}必须是 JSON 对象", label));return value;};
    const p=editor.provider,m=editor.model;
    const provider={...object(editor.providerJSON,t("提供商高级配置")),id:p.id.trim(),...(p.baseUrl?.trim()?{baseUrl:p.baseUrl.trim()}:{}),...(p.api?{api:p.api}:{}),...(editor.key.trim()?{apiKey:editor.key.trim()}:{}),models:[]} as ManagedProvider;
    const model={...object(editor.modelJSON,t("模型高级配置")),id:m.id.trim()||"connection-test",...(m.name?{name:m.name}:{}),...(m.contextWindow!==undefined&&{contextWindow:Number(m.contextWindow)}),...(m.maxTokens!==undefined&&{maxTokens:Number(m.maxTokens)}),...(m.reasoning!==undefined&&{reasoning:m.reasoning}),...(m.input&&{input:m.input})} as ManagedModel;
    return {provider,model,originalProvider:editor.originalProvider};
  };
  const mutate=async(data:Record<string,unknown>)=>{const result=await api<ModelConfig&{catalog:Catalog}>(endpoint,data);setConfig(result);setEditor(undefined);setRemoving(undefined);setNotice(data.operation==="delete_model"||data.operation==="delete_provider"?t("配置已删除，已有会话记录保留"):t("模型配置已保存"));};
  const saveKey=()=>api<Catalog>("/models",{operation:"api_key",provider:keyAuth.provider,key:keyAuth.key.trim(),baseUrl:keyAuth.baseUrl?.trim()});
  const save=()=>void run(async()=>{
    if(!editor)return;
    if(access==="api_key") {
      const {provider}=keyAuth;
      const catalog=await saveKey();
      setKeyAuth({provider:"",key:""});setEditor(undefined);
      setSelecting({provider,picks:catalog.selection?.[provider]??catalog.models.filter(model=>model.provider===provider).map(model=>model.id)});
      setNotice(llama?t("连接成功"):t("API Key 已保存"));
      return;
    }
    if(access==="oauth") {if(!oauthProvider)throw Error(t("请选择 OAuth 供应商"));await api("/models/selection",{provider:oauthProvider,models:editor.picks});setEditor(undefined);return;}
    const {provider,model}=draft();
    if(editor.providerOnly){await mutate({operation:"save_provider",originalProvider:editor.originalProvider,provider});return;}
    if(editor.originalModel){if(!editor.model.id.trim())throw Error(t("请填写模型 ID"));await mutate({operation:"save",originalProvider:editor.originalProvider,originalModel:editor.originalModel,provider,model,compaction:{...(editor.reserve!==""?{reserveTokens:Number(editor.reserve)}:{}),...(editor.recent!==""?{keepRecentTokens:Number(editor.recent)}:{})}});return;}
    const models=new Map(editor.discovered.filter(m=>editor.picks.includes(m.id)).map(m=>[m.id,m]));if(editor.model.id.trim())models.set(model.id,model);
    await mutate({operation:"import",createProvider:editor.newProvider,provider,models:[...models.values()]});
  });
  const discover=()=>void run(async()=>{const models=await api<ManagedModel[]>("/models/discover",draft());setEditor(e=>e&&({...e,discovered:[...new Map([...e.discovered,...models].map(m=>[m.id,m])).values()]}));setNotice(t("已拉取 {0} 个模型，请勾选后保存。", models.length));});
  const preview=()=>{try{const value=draft();if(!editor?.model.id.trim())throw Error(t("请先填写要测试的模型 ID，或点击拉取结果中的测试"));setTest({provider:value.provider.id,model:value.model.id,draft:value});}catch(e){setError((e as Error).message);}};
  const candidates=(id:string):ManagedModel[]=>{
    const models=new Map<string,ManagedModel>((app.catalog?.allModels||[]).filter(m=>m.provider===id).map(m=>[m.id,m]));
    for(const m of config?.providers.find(p=>p.id===id)?.models||[])models.set(m.id,{...models.get(m.id),...m});
    return [...models.values()];
  };
  const isDefault=(provider:string,model:string)=>app.catalog?.globalDefault===`${provider}/${model}`;
  const toggle=(picks:string[],id:string,checked:boolean,provider:string)=>{if(!checked&&isDefault(provider,id)){setError(t("请先更换默认模型，再移除"));return picks;}return checked?[...new Set([...picks,id])]:picks.filter(value=>value!==id);};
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
  const oauth=()=>void run(async()=>{await api("/models",{operation:"oauth",provider:oauthProvider,selectModels:true});setNotice(t("请在浏览器中完成登录，完成后可拉取并勾选模型。"));});
  const choices=(models:ManagedModel[],picks:string[],provider:string,onChange:(ids:string[])=>void,asDraft=false)=><div className={css["model-import-list"]}>{models.map(model=><div key={model.id} className={css["model-import-row"]}><label><input type="checkbox" checked={picks.includes(model.id)} disabled={pending} onChange={event=>onChange(toggle(picks,model.id,event.target.checked,provider))}/><span><strong>{model.name||model.id}</strong><small>{model.id}</small></span></label><Button variant="ghost" size="sm" disabled={pending} aria-label={t("测试 {0}/{1}", provider, model.id)} onClick={()=>{if(asDraft){try{const value=draft();setTest({provider:value.provider.id,model:model.id,draft:{...value,model:{...model,contextWindow:model.contextWindow||128000,maxTokens:model.maxTokens||16384}}});}catch(e){setError((e as Error).message);}}else setTest({provider,model:model.id});}}>{t("测试")}</Button></div>)}</div>;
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
    void api<{key:string;baseUrl?:string}>(`/models/api-key?provider=${encodeURIComponent(keyProvider)}`,undefined,"GET",controller.signal)
      .then(({key,baseUrl})=>{if(!controller.signal.aborted)setKeyAuth({provider:keyProvider,key,saved:key,baseUrl});})
      .catch(e=>{if(!controller.signal.aborted){setError(e.message);setKeyAuth({provider:keyProvider,key:"",saved:""});}});
    return ()=>controller.abort();
  },[keyProvider]);
  const llama=keyProvider==="llama.cpp";
  const validKey=keyAuth.saved!==undefined&&(llama?keyAuth.baseUrl?.trim():keyAuth.key.trim());
  const keyField=<>
    {llama&&<label className={css["model-test-prompt"]}>{t("llama.cpp 服务地址")}<Input type="url" required maxLength={2048} disabled={keyAuth.saved===undefined} value={keyAuth.baseUrl??""} onChange={event=>setKeyAuth({...keyAuth,baseUrl:event.target.value,key:""})}/></label>}
    <label className={css["model-test-prompt"]}>{llama?t("API Key（可选）"):"API Key"}<Input type={llama?"password":"text"} required={!llama} maxLength={20000} autoComplete="off" spellCheck={false} disabled={!keyProvider||keyAuth.saved===undefined} placeholder={keyProvider&&keyAuth.saved===undefined?t("正在读取 API Key…"):undefined} value={keyAuth.key} onChange={event=>{setKeyAuth({...keyAuth,key:event.target.value});setError("");setNotice("");}}/></label>
  </>;
  const feedback=<>{error&&<p ref={errorRef} tabIndex={-1} className={css["inline-error"]} role="alert">{error}</p>}{notice&&<p className={css["model-help"]} role="status">{notice}</p>}</>;
  return <section className={css["model-settings"]} aria-label={t("模型管理")}>
    <div className={css["section-heading"]}><div><h3>{t("当前模型")}</h3><p className={css["model-help"]}>{t("已启用且已认证的模型可用于会话和定时任务。全局默认模型用于新任务，工作区可指定自己的默认模型。")}</p></div><Button variant="outline" disabled={pending} onClick={refresh}>{pending?<LoaderCircle size={14} className={css.spin}/>:<RotateCcw size={14}/>}{t("刷新")}</Button></div>
    <Input aria-label={t("搜索模型")} placeholder={t("搜索供应商、模型名称或 ID")} value={query} onChange={event=>setQuery(event.target.value)}/>
    {!editor&&!selecting&&!removing&&!settingsProvider&&feedback}{app.catalog?.warning&&<p className={css["inline-error"]}>{app.catalog.warning}</p>}
    <div className={css["model-provider-list"]}>{visibleProviders.map(({provider,models,filtered})=>{
      const configured=config?.providers.find(p=>p.id===provider.id);
      return <section key={provider.id} className={css["model-provider"]} aria-label={t("{0} 模型", provider.name)}><header><div><strong>{provider.name}</strong><small>{provider.id} · {models.length} {t("个模型")}</small></div><Badge>{provider.authType==="oauth"?"OAuth":provider.configured?"API":t("未认证")}</Badge><Menu label={t("管理供应商 {0}", provider.id)} className={css["model-provider-menu"]} panelClassName={css["model-menu"]} trigger={<MoreHorizontal size={16}/>} buttonProps={{disabled:pending}}><MenuItem onClick={()=>configured&&!provider.builtinKeyStored?begin(configured,undefined,true):openProvider(provider)}>{t("供应商设置")}</MenuItem>{configured&&provider.builtinKeyStored&&<MenuItem onClick={()=>begin(configured,undefined,true)}>{t("编辑 API 连接")}</MenuItem>}<MenuItem onClick={()=>{setError("");setSelecting({provider:provider.id,picks:selectedIds(provider.id)});}}>{t("选择启用模型")}</MenuItem>{configured&&<MenuItem onClick={()=>begin(configured)}>{t("添加 / 导入模型")}</MenuItem>}{provider.oauth&&<MenuItem onClick={()=>{begin();setAccess("oauth");setOauthProvider(provider.id);setEditor(e=>e&&({...e,picks:selectedIds(provider.id)}));}}>{t("OAuth 登录 / 重新登录")}</MenuItem>}{provider.configured&&(provider.authType==="oauth"||provider.builtinKeyStored||!configured?.hasApiKey)&&<><MenuSeparator/><MenuItem onClick={()=>void run(async()=>{await api("/models",{operation:"logout",provider:provider.id});})}>{t("退出认证")}</MenuItem></>}{configured&&<><MenuSeparator/><MenuItem style={{color:"var(--dsw-alias-state-error-primary)"}} onClick={()=>setRemoving({provider:provider.id})}>{t("删除供应商")}</MenuItem></>}</Menu></header>
        <div className={css["provider-models"]}>{filtered.map(model=><div className={css["provider-model-row"]} key={model.id}><div><strong>{model.name||model.id}</strong><small>{model.id}{model.contextWindow?t(" · 上下文 {0}", format(model.contextWindow)):""} · {configured?.models.some(m=>m.id===model.id)?model.sdkMatch?t("用户配置 · 匹配 SDK {0}",model.sdkMatch):t("用户配置"):provider.id==="llama.cpp"?t("服务返回"):t("SDK 目录")}</small></div><div className={css["provider-model-actions"]}>{isDefault(provider.id,model.id)?<Badge>{t("默认模型")}</Badge>:<Button variant="outline" disabled={pending||!app.catalog?.models.some(m=>m.provider===provider.id&&m.id===model.id)} onClick={()=>setDefault(provider.id,model.id)}>{t("设为默认")}</Button>}<Button variant="outline" aria-label={t("测试 {0}/{1}", provider.id, model.id)} onClick={()=>setTest({provider:provider.id,model:model.id})}>{t("测试")}</Button>{configured?.models.some(m=>m.id===model.id)&&<Button variant="outline" disabled={pending} aria-label={t("编辑 {0}/{1}", provider.id, model.id)} onClick={()=>begin(configured,configured.models.find(m=>m.id===model.id))}>{t("编辑")}</Button>}</div></div>)}{!models.length&&<p className={css["model-help"]}>{t("尚未导入模型，请在供应商菜单中选择。")}</p>}</div>
      </section>;
    })}</div>
    {!visibleProviders.length&&<p className={css.muted} role="status">{app.modelsLoading?t("正在加载模型…"):app.modelsError||error?t("加载失败，请点击刷新。"):query.trim()?t("没有匹配的模型或供应商。"):t("还没有接入供应商，点击底部“接入供应商”开始。")}</p>}
    <details className={css["model-proxy-settings"]}><summary>{t("代理设置")}</summary><ProxySettings/></details>
    <Button className={css["model-add"]} variant="outline" disabled={pending} onClick={()=>begin()}><Plus size={16}/>{t("接入供应商")}</Button>
    <Dialog open={Boolean(editor)} onOpenChange={open=>{if(!open&&!pending)setEditor(undefined);}}><DialogContent className={css["model-access-dialog"]}><DialogHeader><DialogTitle>{editor?.providerOnly?t("供应商设置"):editor?.originalModel?t("编辑模型"):access==="api_key"?t("内置供应商认证"):t("添加 / 导入模型")}</DialogTitle><DialogDescription>{editor?.providerOnly?t("管理该供应商共用的 API 连接信息与代理。"):editor?.originalModel?t("修改当前模型参数；连接信息由供应商统一管理。"):llama?t("请连接以路由模式运行的 llama.cpp 服务，然后选择要启用的对话模型。"):access==="api_key"?t("保存 API Key 后，选择要在会话中启用的模型。"):t("手动填写模型，或拉取列表后勾选导入。")}</DialogDescription></DialogHeader>{editor&&<form aria-label={t("模型配置编辑")} onSubmit={event=>{event.preventDefault();save();}}>
      {editor.newProvider&&<div className={css["model-methods"]} role="group" aria-label={t("模型接入方式")}>
        <button type="button" aria-pressed={access==="api"} disabled={pending} onClick={()=>setAccess("api")}><Database size={17}/><span>{t("API 供应商")}<small>{t("自定义地址与 API Key")}</small></span></button>
        <button type="button" aria-pressed={access==="api_key"} disabled={pending} onClick={()=>setAccess("api_key")}><ShieldCheck size={17} aria-hidden="true"/><span>{t("内置 API Key")}<small>{t("使用 Pi 内置模型")}</small></span></button>
        <button type="button" aria-pressed={access==="oauth"} disabled={pending} onClick={()=>setAccess("oauth")}><ShieldCheck size={17}/><span>OAuth<small>{t("浏览器授权登录")}</small></span></button>
      </div>}
      <fieldset disabled={pending} className={css["model-access-fields"]}>
      {access==="api"?<>
        {!editor.originalModel&&!editor.newProvider&&!editor.providerOnly&&<label className={css["model-test-prompt"]}>{t("提供商")}<Select aria-label={t("模型提供商")} value={editor.provider.id} onValueChange={value=>begin(config?.providers.find(p=>p.id===value))}><option value="">{t("新建提供商")}</option>{config?.providers.map(p=><option value={p.id} key={p.id}>{p.id}</option>)}</Select></label>}
        {(editor.newProvider||editor.providerOnly)?<div className={css["model-form-grid"]}>
        <label>{t("提供商 ID")}<Input aria-label={t("提供商 ID")} required maxLength={256} value={editor.provider.id} onChange={e=>updateProvider("id",e.target.value)} placeholder="my-provider"/></label>
        <label>{t("API 协议")}<Select aria-label={t("API 协议")} value={editor.provider.api||""} onValueChange={value=>updateProvider("api",value)}><option value="">{t("继承 Pi 内置协议")}</option>{Array.from(new Set(["openai-completions","openai-responses","anthropic-messages","google-generative-ai",editor.provider.api].filter(Boolean) as string[])).map(api=><option value={api} key={api}>{api}</option>)}</Select></label>
        <label className={css["model-field-wide"]}>{t("API 地址")}<Input aria-label={t("API 地址")} type="url" required={editor.newProvider} value={editor.provider.baseUrl||""} onChange={e=>updateProvider("baseUrl",e.target.value)} placeholder="https://api.example.com/v1"/></label>
        <label className={css["model-field-wide"]}>{fallbackKey?t("备用 API Key"):t("提供商 API Key")}<Input aria-label={fallbackKey?t("备用 API Key"):t("提供商 API Key")} type="text" autoComplete="off" spellCheck={false} value={editor.key} onChange={e=>setEditor({...editor,key:e.target.value})} placeholder={t("API Key、$环境变量或 !命令")}/><small>{fallbackKey?t("退出内置认证后使用此密钥。留空保留原值。"):t("同一供应商下的模型共用地址、协议和密钥。留空保留原密钥。")}</small></label>
        </div>:<p className={css["model-help"]}>{editor.provider.id} · {editor.provider.baseUrl||t("Pi 内置 API 地址")}</p>}
        {!editor.providerOnly&&<div className={css["model-form-grid"]}>
        <label>{t("模型 ID")}<Input aria-label={t("模型 ID")} required={Boolean(editor.originalModel)} maxLength={256} value={editor.model.id} onChange={e=>updateModel("id",e.target.value)} placeholder="model-id"/></label>
        <label>{t("上下文窗口")}<Input aria-label={t("上下文窗口")} type="number" required min={1} max={10000000} step={1} value={editor.model.contextWindow??match?.contextWindow??128000} onChange={e=>updateModel("contextWindow",e.target.value)}/></label>
        <label>{t("最大输出 Token")}<Input aria-label={t("最大输出 Token")} type="number" required min={1} max={10000000} step={1} value={editor.model.maxTokens??Math.min(Number(editor.model.contextWindow||match?.contextWindow||128000),match?.maxTokens??16384)} onChange={e=>updateModel("maxTokens",e.target.value)}/></label>
        <label className={classes("trust-checkbox")}><input type="checkbox" checked={editor.model.reasoning??match?.reasoning??false} onChange={e=>updateModel("reasoning",e.target.checked)}/>{t("支持思考")}</label>
        <label className={classes("trust-checkbox")}><input type="checkbox" checked={(editor.model.input??match?.input)?.includes("image")||false} onChange={e=>updateModel("input",e.target.checked?["text","image"]:["text"])}/>{t("支持图片输入")}</label>
      </div>}
      {match&&<p className={css["model-help"]}>{t("匹配 SDK 模型 {0}，手动设置优先。",match.provider+"/"+editor.model.id.trim())}</p>}
      {editor.providerOnly&&<p className={css["model-help"]}>{t("修改提供商 ID 将重命名整个提供商及其模型配置；Auth 凭据保留在原提供商下。")}</p>}
      <details className={css["model-advanced"]}><summary>{t("高级配置")}</summary><p className={css["model-help"]}>{t("保留 Pi 原生配置字段。请求头中的 [已保存] 保留原值，填写新值可替换。")}</p>
        {(editor.newProvider||editor.providerOnly)&&<label>{t("提供商高级配置（JSON）")}<Textarea aria-label={t("提供商高级配置")} className={css["resource-editor"]} value={editor.providerJSON} onChange={e=>setEditor({...editor,providerJSON:e.target.value})}/></label>}
        {!editor.providerOnly&&<><label>{t("模型高级配置（JSON）")}<Textarea aria-label={t("模型高级配置")} className={css["resource-editor"]} value={editor.modelJSON} onChange={e=>setEditor({...editor,modelJSON:e.target.value})}/></label><div className={css["model-form-grid"]}><label>{t("压缩预留 Token")}<Input aria-label={t("压缩预留 Token")} type="number" min={0} max={10000000} step={1} placeholder={t("继承全局设置")} value={editor.reserve} onChange={e=>setEditor({...editor,reserve:e.target.value})}/></label><label>{t("保留最近 Token")}<Input aria-label={t("保留最近 Token")} type="number" min={0} max={10000000} step={1} placeholder={t("继承全局设置")} value={editor.recent} onChange={e=>setEditor({...editor,recent:e.target.value})}/></label></div></>}
      </details>

      {!editor.providerOnly&&<div className={css["model-row-actions"]}>{!editor.originalModel&&<Button variant="outline" disabled={!editor.provider.id||!editor.provider.baseUrl} onClick={discover}>{pending&&<LoaderCircle size={14} className={css.spin}/>}{t("拉取模型")}</Button>}<Button variant="outline" onClick={preview}>{t("测试连通性")}</Button></div>}
      {!editor.providerOnly&&!editor.originalModel&&editor.discovered.length>0&&<><div className={css["section-heading"]}><h3>{t("选择要导入的模型")}</h3><Button variant="ghost" onClick={()=>setEditor({...editor,picks:editor.discovered.map(m=>m.id)})}>{t("全选")}</Button></div>{choices(editor.discovered,editor.picks,editor.provider.id,picks=>setEditor({...editor,picks}),true)}</>}
      </>:access==="api_key"?<>
        <label className={css["model-test-prompt"]}>{t("内置供应商")}<Select aria-label={t("内置供应商")} value={keyAuth.provider} onValueChange={provider=>setKeyAuth({provider,key:""})}>
          <option value="">{t("选择供应商")}</option>
          {app.catalog?.providers.filter(provider=>provider.builtinApiKey).map(provider=><option key={provider.id} value={provider.id}>{provider.name} ({provider.id})</option>)}
        </Select></label>
        {keyField}
      </>:<>
        <label className={css["model-test-prompt"]}>{t("OAuth 供应商")}<Select aria-label={t("OAuth 供应商")} value={oauthProvider} onValueChange={value=>{setOauthProvider(value);setEditor({...editor,picks:app.catalog?.selection?.[value]||app.catalog?.models.filter(m=>m.provider===value).map(m=>m.id)||[]});}}><option value="">{t("选择供应商")}</option>{app.catalog?.providers.filter(p=>p.oauth).map(p=><option key={p.id} value={p.id}>{p.name}{p.configured?t(" · 已认证"):""}</option>)}</Select></label>
        <div className={css["model-row-actions"]}><Button disabled={!oauthProvider} onClick={oauth}><ShieldCheck size={14}/>{t("登录 / 重新登录")}</Button><Button variant="outline" disabled={!oauthProvider||!app.catalog?.providers.find(p=>p.id===oauthProvider)?.configured} onClick={refresh}>{t("拉取模型")}</Button></div>
        {choices(oauthModels,editor.picks,oauthProvider,picks=>setEditor({...editor,picks}))}
      </>}
      {(editor.newProvider||editor.providerOnly)&&<details className={css["model-proxy-settings"]}><summary>{t("供应商代理")}</summary><ProxySettings provider={access==="oauth"?oauthProvider:access==="api_key"?keyAuth.provider:editor.originalProvider||editor.provider.id}/></details>}
      </fieldset>{feedback}<DialogFooter className={css["model-dialog-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setEditor(undefined)}>{t("取消")}</Button>{editor.originalModel&&<Button variant="destructive" disabled={pending} onClick={()=>{setRemoving({provider:editor.originalProvider,model:editor.originalModel});setEditor(undefined);}}>{t("删除模型")}</Button>}<Button type="submit" disabled={pending||(access==="api_key"&&!validKey)||(access==="oauth"&&(!oauthProvider||!app.catalog?.providers.find(p=>p.id===oauthProvider)?.configured))}>{pending&&<LoaderCircle size={14} className={css.spin}/>} {editor.providerOnly?t("保存供应商"):editor.originalModel?t("保存修改"):llama?t("连接并获取模型"):access==="api_key"?t("保存 API Key"):t("保存并导入")}</Button></DialogFooter>
    </form>}</DialogContent></Dialog>
    <Dialog open={Boolean(selecting)} onOpenChange={open=>{if(!open&&!pending)setSelecting(undefined);}}><DialogContent className={css["model-access-dialog"]}><DialogHeader><DialogTitle>{t("选择启用模型")}</DialogTitle><DialogDescription>{selecting?.provider} {t("· 默认模型需先更换后才能移除；已有会话保留原选择。")}</DialogDescription></DialogHeader>{selecting&&<><div className={css["model-row-actions"]}><Button variant="ghost" disabled={pending} onClick={refresh}>{t("刷新可用模型")}</Button><Button variant="ghost" disabled={pending} onClick={()=>setSelecting({...selecting,picks:candidates(selecting.provider).map(m=>m.id)})}>{t("全选")}</Button></div>{choices(candidates(selecting.provider),selecting.picks,selecting.provider,picks=>setSelecting({...selecting,picks}))}{feedback}<DialogFooter className={css["model-dialog-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setSelecting(undefined)}>{t("取消")}</Button><Button disabled={pending} onClick={()=>void run(async()=>{await api("/models/selection",{provider:selecting.provider,models:selecting.picks});setSelecting(undefined);})}>{t("保存选择")}</Button></DialogFooter></>}</DialogContent></Dialog>
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("删除")} {removing?.model?t("模型"):t("供应商")}</DialogTitle><DialogDescription>{t("确认删除")} {removing?.provider}{removing?.model?` / ${removing.model}`:t(" 及其全部 API 模型配置")}{t("？已有会话记录保留。")}</DialogDescription></DialogHeader>{feedback}<DialogFooter className={css["model-dialog-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>{t("取消")}</Button><Button variant="destructive" disabled={pending} onClick={()=>void run(()=>mutate({operation:removing?.model?"delete_model":"delete_provider",provider:removing?.provider,model:removing?.model}))}>{t("确认删除")}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(settingsProvider)} onOpenChange={open=>{if(!open&&!pending){setSettingsProvider(undefined);setKeyAuth({provider:"",key:""});setError("");setNotice("");}}}><DialogContent className={css["model-proxy-dialog"]}><DialogHeader><DialogTitle>{t("供应商设置")}</DialogTitle><DialogDescription>{settingsProvider?.name} {t("下的所有模型共用")}{canEditKey?t("此密钥和连接设置"):t("此连接设置")}。</DialogDescription></DialogHeader>
      {canEditKey&&<form onSubmit={event=>{event.preventDefault();const key=keyAuth.key.trim();if(!pending&&validKey)void run(async()=>{await saveKey();setKeyAuth({...keyAuth,key,saved:key});setNotice(llama?t("连接成功"):t("API Key 已更新，将用于下一次请求。"));});}}>
        <fieldset className={css["model-access-fields"]} disabled={pending}>{keyField}<Button type="submit" disabled={!validKey||!llama&&keyAuth.key.trim()===keyAuth.saved}>{llama?t("连接并获取模型"):t("更新 API Key")}</Button></fieldset>{feedback}
      </form>}
      {settingsProvider&&(canEditKey?<details className={css["model-proxy-settings"]}><summary>{t("供应商代理")}</summary><ProxySettings provider={settingsProvider.id}/></details>:<ProxySettings provider={settingsProvider.id}/>)}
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
  const mutate=async(skill:NonNullable<typeof skills>[number],enabled?:boolean)=>{setPending(true);if(enabled!==undefined)setChanging({name:skill.name,enabled});setError("");setNotice("");try{const result=await api<{skills:NonNullable<typeof skills>;disabledSkills:string[]}>(endpoint,{operation:enabled===undefined?"delete":"toggle",path:skill.path,...(enabled===undefined?{}:{enabled})});setSkills(result.skills);const state=useApp.getState().state;if(state)useApp.setState({state:{...state,preferences:{...state.preferences,disabledSkills:result.disabledSkills}}});setRemoving(undefined);setNotice(enabled===undefined?t("已删除技能文件：{0}", skill.name):t("已全局{0} {1}", enabled?t("启用"):t("停用"), skill.name));}catch(e){setError((e as Error).message);}finally{setPending(false);setChanging(undefined);}};
  if(!workspace)return <p className={classes("muted")}>{t("请先在左侧选择工作区，再管理 skills。")}</p>;
  if(error&&!skills)return <p className={classes("inline-error")} role="alert">{error}</p>;
  if(!skills)return <p className={classes("muted")} role="status">{t("正在读取 skills…")}</p>;
  return <>{error&&!removing&&<p ref={errorRef} tabIndex={-1} className={classes("inline-error")} role="alert">{error}</p>}<p className={classes("muted")}>{t("启用设置对所有会话和子 agent 生效；正在运行的任务在本轮结束后应用新设置。")}</p>{skills.length?<div className={css["skill-list"]} aria-label={t("Skill 列表")}>{skills.map(skill=><div key={skill.path} className={css["skill-row"]}><details className={css["skill-item"]} onToggle={e=>{if(e.currentTarget.open)void expand(skill.path);}}><summary><span><strong>{skill.name}</strong><span title={skill.description}>{skill.description}</span></span><ChevronRight size={16}/></summary><div className={css["skill-detail"]}><div className={css["skill-path"]}><span>{t("路径")}</span><code>{skill.path}</code></div>{contents[skill.path]?.loading?<p className={classes("muted")} role="status">{t("正在读取内容…")}</p>:contents[skill.path]?.error?<p className={classes("inline-error")} role="alert">{contents[skill.path].error}</p>:contents[skill.path]?.text!==undefined&&<pre className={css["skill-content"]} tabIndex={0} aria-label={t("Skill 内容：{0}", skill.name)}>{contents[skill.path].text}</pre>}</div></details><div className={css["skill-actions"]}><label className={css["skill-enable"]}><input type="checkbox" role="switch" className={css["appearance-switch"]} aria-label={t("启用 {0}", skill.name)} title={t("对所有会话{0} {1}", app.state?.preferences.disabledSkills?.includes(skill.name)?t("启用"):t("停用"), skill.name)} checked={changing?.name===skill.name?changing.enabled:!app.state?.preferences.disabledSkills?.includes(skill.name)} disabled={pending} onChange={e=>void mutate(skill,e.target.checked)}/></label><IconButton icon={Trash2} label={t("删除 {0}", skill.name)} disabled={pending} onClick={()=>{setRemoving(skill);setError("");setNotice("");}}/></div></div>)}</div>:<p className={classes("muted")}>{t("未发现可用的 skill。")}</p>}{notice&&<p className={classes("muted")} role="status">{notice}</p>}<Dialog open={Boolean(removing)} onOpenChange={value=>{if(!value&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("删除 Skill")}</DialogTitle><DialogDescription>{t("确认永久删除")} {removing?.name} {t("的技能文件？此操作无法撤销。")}</DialogDescription></DialogHeader><p className={css["skill-path"]}><code>{removing?.path}</code></p>{error&&<p ref={errorRef} tabIndex={-1} className={classes("inline-error")} role="alert">{error}</p>}<DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>{t("取消")}</Button><Button variant="destructive" disabled={pending} onClick={()=>removing&&void mutate(removing)}>{pending&&<LoaderCircle size={14} className={css.spin}/>}{t("确认删除")}</Button></DialogFooter></DialogContent></Dialog></>;
}
function useDefaultButton(key: "defaultModeId" | "defaultRoleId", setError: (text: string) => void, setNotice: (text: string) => void) {
  const selected = useApp(s => s.state?.preferences[key]) ?? (key === "defaultModeId" ? "standard" : "default");
  const [saving, setSaving] = useState(false);
  const save = async (id: string) => {
    setSaving(true);
    setError("");
    setNotice("");
    try { await api("/preferences", { [key]: id }); }
    catch (error) { setError((error as Error).message); }
    finally { setSaving(false); }
  };
  return (id: string, name: string, disabled = false) => id === selected
    ? <Badge className={css["default-badge"]}><Check size={14}/>{t("默认")}</Badge>
    : <Button size="sm" variant="outline" aria-description={name} disabled={disabled || saving} onClick={() => void save(id)}>{t("设为默认")}</Button>;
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
  const defaultButton = useDefaultButton("defaultModeId", setError, setNotice);
  const editing = Boolean(draft);
  const groups = [["skills","Skills"],["plugins",t("插件")],["mcp","MCP"]] as const;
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
      setDraft(undefined);setNotice(t("已保存模式"));
    } catch(e) { setError((e as Error).message); }
    finally { setSaving(false); }
  };
  if(!draft){
    const summary = (mode:AgentMode) => {
      if(groups.every(([key])=>mode[key]===null))return t("加载全部可用资源");
      return groups.flatMap(([key,label])=>mode[key]===null?[t("全部 ")+label]:
        mode[key].length?[mode[key].length+t(" 个 ")+label]:[]).join(" · ")||t("未选择扩展资源");
    };
    return <>
      <div className={classes("section-heading settings-list-intro")}><p>{t("为会话和定时任务配置要加载的资源。设为默认仅影响新会话。")}</p><Button size="sm" variant="outline" onClick={()=>open()}><Plus size={14}/>{t("新建模式")}</Button></div>
      {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
      {notice&&<p className={css.muted} role="status">{notice}</p>}
      {([[modes.slice(0,2),t("内置模式")],[modes.slice(2),t("自定义模式")]] as const).map(([rows,label])=>{
        if(!rows.length)return null;
        return <section className={css["settings-list-group"]} key={label}>
          <h3>{label}</h3><div className={css["skill-list"]}>
            {rows.map(mode=><div className={classes("skill-row settings-item")} key={mode.id}>
              <button type="button" className={css["settings-list-row"]} onClick={()=>open(mode)}>
                <span><strong>{modeName(mode)}</strong><span>{summary(mode)}</span></span><ChevronRight size={16} aria-hidden="true"/>
              </button>
              {defaultButton(mode.id,modeName(mode))}
            </div>)}
          </div>
        </section>;
      })}
    </>;
  }
  const builtin = modes.slice(0,2).some(mode=>mode.id===draft.id);
  return <form className={css["mode-editor"]} onSubmit={e=>{e.preventDefault();void save();}}>
    <div className={css["section-heading"]}><h3>{draft.id?t("编辑模式：")+draft.name:t("新建模式")}</h3>
      <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={()=>setDraft(undefined)}><ArrowLeft size={14}/>{t("返回列表")}</Button></div>
    {!builtin&&<label className={css["field-label"]}>{t("模式名称")}<Input value={draft.name} maxLength={80} required disabled={saving} onChange={e=>setDraft({...draft,name:e.target.value})}/>
    </label>}
    <p className={css.muted}>{workspace?t("当前工作区：")+workspace.name:t("显示用户资源")}</p>
    {catalogError&&<p className={css["inline-error"]} role="alert">{catalogError}</p>}
    {!catalog&&!catalogError&&<p className={css.muted} role="status">{t("正在读取资源…")}</p>}
    {catalog?.errors.map(message=><p className={css["inline-error"]} role="alert" key={message}>{message}</p>)}
    {groups.map(([key,label])=>{
      const selection = draft[key];
      const available = catalog?.[key] ?? [];
      const missing = catalog ? (selection ?? []).filter(id=>!available.some(item=>item.id===id)) : [];
      return <section className={css["agent-settings-section"]} aria-label={label} key={key}>
        <div className={css["section-heading"]}><h3>{label}</h3>
          <Select aria-label={label+t("加载范围")} value={selection===null?"all":"selected"} disabled={saving}
            onValueChange={value=>setDraft({...draft,[key]:value==="all"?null:[]})}>
            <option value="all">{t("全部可用")}</option><option value="selected">{t("仅加载选中项")}</option>
          </Select>
        </div>
        {key==="mcp"&&catalog&&!catalog.mcpEnabled&&<p className={css.muted}>{t("MCP 插件已全局关闭。")}</p>}
        {catalog&&!available.length&&!missing.length&&<p className={css.muted}>{t("未发现可选资源。")}</p>}
        {(available.length>0||missing.length>0)&&<div className={css["skill-list"]}>
          {[...available,...missing.map(id=>({id,name:id.split(/[/\\]/).at(-1)!,source:t("当前工作区未发现"),enabled:true}))].map(item=>{
            const availableHere = !missing.includes(item.id);
            const blocked = availableHere&&(!item.enabled||key==="mcp"&&!catalog?.mcpEnabled);
            return <label className={css["mode-row"]+" "+css["skill-row"]} key={item.id}>
              <span><strong>{item.name}</strong><small>{item.source}{blocked?" · "+(key==="mcp"&&catalog?.mcpEnabled?t("已停用"):t("全局已关闭")):""}</small></span>
              <input type="checkbox" aria-label={item.name} checked={modeIncludes(selection,item.id)}
                disabled={saving||blocked||selection===null} onChange={e=>setDraft({...draft,[key]:e.target.checked
                  ? [...(selection??[]),item.id] : selection?.filter(id=>id!==item.id)})}/>
            </label>;
          })}
        </div>}
      </section>;
    })}
    {error&&<p className={css["inline-error"]} role="alert">{error}</p>}
    <div className={css["settings-actions"]}><Button type="submit" disabled={saving||!draft.name.trim()}>{saving?t("正在保存…"):t("保存模式")}</Button>
      <Button type="button" variant="outline" disabled={saving} onClick={()=>setDraft(undefined)}>{t("取消")}</Button></div>
  </form>;
}

function parseMcpJson(text: string): { name?: string; definition: McpDefinition["definition"] } {
  const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw Error(t("JSON 格式有误，请检查引号、逗号和括号。")); }
  if (!object(value)) throw Error(t("{0}必须是 JSON 对象", t("MCP 配置")));
  if (!("mcpServers" in value)) {
    const fields = Object.keys(value);
    if (!fields.length || fields.some(key => key === "toolExposure" || !object(value[key]))) return { definition: value };
  }
  const servers = "mcpServers" in value ? value.mcpServers : value;
  if (!object(servers) || Object.keys(servers).length !== 1) throw Error(t("请填写一个 MCP 服务的配置。"));
  const [[name, definition]] = Object.entries(servers);
  if (!object(definition)) throw Error(t("请填写一个 MCP 服务的配置。"));
  return { name, definition };
}

function mcpFields(config: McpDefinition["definition"]) {
  const http = config.url !== undefined || config.type === "http" || config.type === "streamable-http";
  const entries = (value: unknown) => {
    if (value === undefined) return [];
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some(item => typeof item !== "string"))
      throw Error(t("环境变量和请求头必须是字符串键值对。"));
    return Object.entries(value) as [string,string][];
  };
  if (!http && !("command" in config) && config.type !== "stdio") throw Error(t("项目覆盖配置请使用 JSON 编辑。"));
  if (config.args !== undefined && (!Array.isArray(config.args) || config.args.some(arg => typeof arg !== "string")))
    throw Error(t("参数必须是字符串数组。"));
  // Keep each transport's draft separate so switching back restores its fields.
  const {type,command,args,cwd,env,url,headers,auth,oauth,...shared} = config;
  const other: McpDefinition["definition"] = http ? {...shared,command:"",args:[]} : {...shared,url:""};
  return { config, other, http, env: entries(env), headers: entries(headers) };
}

function mcpFormDefinition(form: ReturnType<typeof mcpFields>) {
  const { http, config } = form, definition = { ...config };
  const key = http ? "headers" : "env";
  const pairs = form[key].filter(([k,v]) => k || v);
  if (pairs.some(([k]) => !k.trim()) || new Set(pairs.map(([k]) => k)).size !== pairs.length)
    throw Error(t("请填写键名，且不要重复。"));
  if (pairs.length || key in config) definition[key] = Object.fromEntries(pairs);
  return definition;
}

function McpManager() {
  const app=useApp(), workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId);
  const [catalog,setCatalog]=useState<McpCatalog>(), [editor,setEditor]=useState<McpDefinition>();
  const [name,setName]=useState(""), [draft,setDraft]=useState<ReturnType<typeof mcpFields> | string>("");
  const [pending,setPending]=useState(false), [debugging,setDebugging]=useState(false), [error,setError]=useState(""), [notice,setNotice]=useState("");
  const [result,setResult]=useState<McpDebugResult>(), [removing,setRemoving]=useState<McpSummary>(), [changing,setChanging]=useState<{name:string;scope:string;enabled:boolean}>();
  const [discarding,setDiscarding]=useState(false);
  const detailRef=useRef<HTMLElement>(null), resultRef=useRef<HTMLElement>(null), controller=useRef<AbortController>(), errorRef=useRef<HTMLParagraphElement>(null);
  const endpoint=`/mcp/${workspace?.id}?scope=all`, load=async()=>setCatalog(await api<McpCatalog>(endpoint));
  useEffect(()=>{let alive=true;setCatalog(undefined);setError("");if(workspace)void api<McpCatalog>(endpoint).then(c=>{if(alive)setCatalog(c);}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;controller.current?.abort();};},[endpoint,workspace?.id]);
  useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
  useEffect(()=>{detailRef.current?.scrollIntoView({block:"start"});detailRef.current?.focus({preventScroll:true});},[Boolean(editor)]);
  useEffect(()=>{if(result){resultRef.current?.scrollIntoView({block:"start"});resultRef.current?.focus({preventScroll:true});}},[result]);
  const leave=()=>{controller.current?.abort();setEditor(undefined);setDraft("");setResult(undefined);setError("");setNotice("");setDiscarding(false);};
  const reset = (item: McpDefinition, json = false) => {
    setEditor(item); setName(item.name);
    if (!json) {
      try { setDraft(mcpFields(item.definition)); return; }
      catch { /* Project overrides and other JSON-only definitions stay editable. */ }
    }
    setDraft(JSON.stringify(item.definition,null,2));
  };
  const read = (scope: McpDefinition["scope"], name: string) =>
    api<McpDefinition>(`/mcp/${workspace!.id}?scope=${scope}&name=${encodeURIComponent(name)}`);
  const open=async(server?:McpSummary)=>{
    setPending(true);setError("");setNotice("");setResult(undefined);
    try { reset(server ? await read(server.scope,server.name) :
      {name:"",scope:"global",source:catalog!.paths.global,definition:{command:"",args:[]},revision:""}); }
    catch(e){setError((e as Error).message);} finally{setPending(false);}
  };
  const form = typeof draft === "string" ? undefined : draft;
  let parsed: ReturnType<typeof parseMcpJson> | undefined, invalid = "";
  if (editor) {
    try { parsed = typeof draft === "string" ? parseMcpJson(draft) : {definition:mcpFormDefinition(draft)}; }
    catch(e) { invalid = (e as Error).message; }
  }
  const serverName = parsed?.name ?? name;
  const definitionJson = JSON.stringify(parsed?.definition);
  const dirty = editor && (serverName !== editor.name || definitionJson !== JSON.stringify(editor.definition));
  const busy = pending || debugging;
  const clearFeedback=()=>{setError("");setNotice("");setResult(undefined);};
  const change=(next:typeof draft)=>{clearFeedback();setDraft(next);};
  const switchEditor=()=>{
    if (!parsed) { setError(invalid); return; }
    try {
      change(form ? JSON.stringify(parsed.definition,null,2) : mcpFields(parsed.definition));
      setName(serverName);
    } catch(e) {setError((e as Error).message);}
  };
  const payload=()=>{
    if(!parsed) throw Error(invalid);
    if(!serverName.trim()) throw Error(t("请填写 MCP 名称。"));
    return {scope:editor!.scope,name:serverName,original:editor!.name||undefined,definition:parsed.definition,revision:editor!.revision||undefined};
  };
  const mutate=async(data:Record<string,unknown>)=>{
    setPending(true);setError("");setNotice("");
    try {
      setCatalog(await api<McpCatalog>(endpoint,data));
      if(data.operation==="save")reset(await read(editor!.scope,serverName),!form);
      setRemoving(undefined);
      setNotice(data.operation==="delete"?t("已删除所选文件中的配置；同名用户配置可能恢复生效"):t("已保存。正在运行的会话将在本轮结束后应用。"));
    } catch(e){setError((e as Error).message);}
    finally{setPending(false);setChanging(undefined);}
  };
  const save=()=>{try{void mutate({operation:"save",...payload()});}catch(e){setError((e as Error).message);}};
  const debug=async()=>{setError("");setNotice("");setResult(undefined);const abort=new AbortController();controller.current=abort;try{const data=payload();setDebugging(true);setResult(await api<McpDebugResult>(endpoint,{operation:"debug",...data},"POST",abort.signal));}catch(e){if(abort.signal.aborted)setNotice(t("调试已停止"));else setError((e as Error).message);}finally{setDebugging(false);if(controller.current===abort)controller.current=undefined;}};
  if(!workspace)return <p className={css.muted}>{t("请先选择工作区，再管理 MCP。")}</p>;
  const feedback=<>{error&&<p ref={errorRef} tabIndex={-1} className={css["inline-error"]} role="alert">{error}</p>}{notice&&<p className={css.muted} role="status">{notice}</p>}</>;
  if (editor) {
    const config = form?.config;
    const update = (patch: McpDefinition["definition"]) => change({...form!, config:{...config,...patch}});
    const key = form?.http ? "headers" : "env";
    const pairs = form?.[key] ?? [];
    const pairLabel = form?.http ? t("请求头") : t("环境变量");
    const setPairs = (values: typeof pairs) => change({...form!, [key]:values});
    const setPair = (index:number, field:number, value:string) => {
      const next = pairs.slice();
      next[index] = [...next[index]];
      next[index][field] = value;
      setPairs(next);
    };
    const target = parsed?.definition.url ?? parsed?.definition.command;
    const canSave = !busy && Boolean(serverName.trim() || invalid) && (typeof target !== "string" || Boolean(target.trim()));
    return <section ref={detailRef} className={css["mcp-editor"]} aria-label={t("MCP 详情")} tabIndex={-1}>
      <header>
        <IconButton icon={ArrowLeft} label={t("返回列表")} disabled={pending} onClick={()=>dirty?setDiscarding(true):leave()}/>
        <h3>{editor.name?t("编辑 MCP"):t("新增 MCP")}</h3>
        <div className={css["mcp-switch"]} role="group" aria-label={t("编辑方式")}>
          <Button size="sm" variant="ghost" aria-pressed={Boolean(form)} disabled={busy} onClick={()=>!form&&switchEditor()}><List size={14}/>{t("表单")}</Button>
          <Button size="sm" variant="ghost" aria-pressed={!form} disabled={busy} onClick={()=>form&&switchEditor()}><span aria-hidden="true">{"{ }"}</span>JSON</Button>
        </div>
      </header>
      <div className={classes("model-form-grid mcp-fields")}>
        <label>{t("名称")}<Input aria-label={t("MCP 名称")} value={serverName} disabled={busy} readOnly={parsed?.name!==undefined}
          placeholder="my-mcp" onChange={e=>{setName(e.target.value);clearFeedback();}}/></label>
        <label>{t("保存位置")}<Select aria-label={t("MCP 配置作用域")} value={editor.scope} disabled={Boolean(editor.name)||busy}
          onValueChange={value=>{const scope=value as McpDefinition["scope"];setEditor({...editor,scope,source:catalog!.paths[scope]});clearFeedback();}}>
          <option value="global">{t("用户配置")}</option><option value="project">{t("项目配置")}</option>
        </Select></label>
        {form ? <>
          <label>{t("连接方式")}<Select aria-label={t("连接方式")} value={form.http?"http":"stdio"} disabled={busy}
            onValueChange={value=>{
              const http = value==="http";
              if (http!==form.http) change({...form,http,config:{...form.other,timeout:form.config.timeout},other:form.config});
            }}>
            <option value="stdio">{t("本地命令 (stdio)")}</option><option value="http">{t("远程服务 (HTTP)")}</option>
          </Select></label>
          <label>{t("超时时间（秒）")}<Input type="number" min="0" step="any" disabled={busy} value={String(config?.timeout??"")} placeholder={t("使用默认值")}
            onChange={e=>update({timeout:e.target.value?Number(e.target.value):undefined})}/></label>
          {form.http ? <label className={css["mcp-wide"]}>{t("服务地址")}<Input type="url" spellCheck={false} disabled={busy} placeholder="https://example.com/mcp"
            value={String(config?.url??"")} onChange={e=>update({url:e.target.value})}/></label> : <>
            <label>{t("启动命令")}<Input disabled={busy} spellCheck={false} placeholder="npx" value={String(config?.command??"")} onChange={e=>update({command:e.target.value})}/></label>
            <label>{t("工作目录")}<Input disabled={busy} spellCheck={false} placeholder={t("当前工作区")} value={String(config?.cwd??"")} onChange={e=>update({cwd:e.target.value||undefined})}/></label>
            <label className={css["mcp-wide"]}><span>{t("参数")}<small>{t("每行一个")}</small></span>
              <Textarea aria-label={t("参数")} rows={2} disabled={busy} spellCheck={false} placeholder={"-y\n@modelcontextprotocol/server-memory"}
                value={(config?.args as string[] | undefined)?.join("\n")??""} onChange={e=>update({args:e.target.value?e.target.value.split("\n"):[]})}/>
            </label>
          </>}
          <div className={classes("mcp-wide mcp-pairs")}>
            <div><span>{pairLabel}</span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>setPairs([...pairs,["",""]])}>
              <Plus size={14}/>{t("添加")}</Button></div>
            {pairs.map(([k,v],i)=><div key={i}>
              <Input aria-label={t("{0} {1} 键名",pairLabel,i+1)} placeholder={form.http?"Authorization":"API_KEY"} spellCheck={false} disabled={busy} value={k} onChange={e=>setPair(i,0,e.target.value)}/>
              <Input aria-label={t("{0} {1} 值",pairLabel,i+1)} placeholder={t("值")} spellCheck={false} autoComplete="off" disabled={busy} value={v} onChange={e=>setPair(i,1,e.target.value)}/>
              <IconButton icon={X} label={t("移除{0} {1}",pairLabel,i+1)} disabled={busy} onClick={()=>setPairs(pairs.filter((_,j)=>j!==i))}/>
            </div>)}
          </div>
        </> : <label className={css["mcp-wide"]}>{t("配置 JSON")}
          <Textarea id="mcp-definition" aria-label={t("MCP 配置 JSON")} className={css["resource-editor"]} spellCheck={false} value={String(draft)}
            disabled={busy} onChange={e=>change(e.target.value)}/>
          <span className={css.muted}>{t("支持单个服务定义、带服务名的对象或 mcpServers 配置，每次编辑一个服务。")}</span>
        </label>}
      </div>
      {definitionJson?.includes("[已保存]") && <p className={css.muted}>{t("保留 [已保存] 可继续使用原密钥。")}</p>}
      {feedback}
      <footer>
        <span className={css["settings-path"]} title={editor.source}><File size={14}/><span><bdi dir="ltr">{editor.source}</bdi></span></span>
        {debugging?<Button variant="outline" onClick={()=>controller.current?.abort()}>{t("停止调试")}</Button>:<Button variant="outline" disabled={!canSave} title={t("使用当前配置检查连接和工具列表，不保存修改。")} onClick={()=>void debug()}><Workflow size={14}/>{t("调试 MCP")}</Button>}
        <Button disabled={!canSave} onClick={save}>{t("保存配置")}</Button>
      </footer>
      {debugging&&<p role="status" className={css.muted}>{t("正在连接 MCP，最长等待 60 秒…")}</p>}{result&&<section ref={resultRef} tabIndex={-1} className={css["mcp-debug"]} aria-label={t("MCP 调试结果")}><h3>{result.error?t("调试失败"):t("连接成功")} · {result.durationMs} ms</h3>{result.error?<p className={css["inline-error"]} role="alert">{result.error}</p>:<>{result.serverInfo&&<p>{result.serverInfo.name} · {result.serverInfo.version}</p>}<h4>{t("服务说明")}</h4><pre>{result.instructions||t("此 MCP 未提供服务器说明。")}</pre><h4>{t("函数列表（")}{result.tools.length}）</h4>{!result.tools.length&&<p className={css.muted}>{t("此 MCP 未公开工具。")}</p>}{result.tools.map(tool=><details key={tool.name} className={css["mcp-tool"]}><summary>{tool.name}<ChevronRight size={14}/></summary><p>{tool.description||t("此函数未提供说明。")}</p><pre>{JSON.stringify(tool.inputSchema,null,2)}</pre></details>)}</>}</section>}
      <Dialog open={discarding} onOpenChange={setDiscarding}><DialogContent><DialogHeader><DialogTitle>{t("放弃未保存的修改？")}</DialogTitle><DialogDescription>{t("当前编辑内容尚未写入配置文件。")}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={()=>setDiscarding(false)}>{t("继续编辑")}</Button><Button variant="destructive" onClick={leave}>{t("放弃修改")}</Button></DialogFooter></DialogContent></Dialog>
    </section>;
  }
  return <div><div className={css["section-heading"]}><p>{t("用户和项目 MCP；点击条目查看或编辑。项目同名配置优先。各模式的加载范围可在「模式管理」中设置。")}</p><div className={css["resource-controls"]}><Button variant="ghost" size="sm" disabled={pending||debugging} onClick={()=>void load().catch(e=>setError(e.message))}><RotateCcw size={14}/>{t("刷新")}</Button><Button size="sm" disabled={pending||debugging||!catalog} onClick={()=>void open()}><Plus size={14}/>{t("新增 MCP")}</Button></div></div>{catalog?.errors.map((message,i)=><p className={css["inline-error"]} role="alert" key={i}>{message}</p>)}{!removing&&feedback}{!catalog&&!error&&<p className={css.muted} role="status">{t("正在读取 MCP…")}</p>}{catalog?.servers.length?<div className={css["skill-list"]} aria-label={t("MCP 列表")}>{catalog.servers.map(server=><div className={css["skill-row"]} key={server.scope+server.name}><div className={css["skill-item"]}><button type="button" className={css["mcp-row"]} aria-label={t("{0} MCP 详情：{1}", server.scope==="global"?t("用户"):t("项目"), server.name)} disabled={pending||debugging} onClick={()=>void open(server)}><span><strong>{server.name}</strong><span title={server.description}>{server.scope==="global"?catalog?.servers.some(s=>s.scope==="project"&&s.name===server.name)?t("用户（项目同名配置优先）"):t("用户"):server.overridden?t("项目覆盖"):t("项目")} · {server.description}</span></span><ChevronRight size={16}/></button></div><div className={css["skill-actions"]}><label className={css["skill-enable"]}><input type="checkbox" role="switch" className={css["appearance-switch"]} aria-label={t("启用{0} MCP：{1}", server.scope==="global"?t("用户"):t("项目"), server.name)} checked={changing?.name===server.name&&changing.scope===server.scope?changing.enabled:server.enabled} disabled={pending||debugging} onChange={e=>{const enabled=e.target.checked;setChanging({name:server.name,scope:server.scope,enabled});void mutate({operation:"toggle",scope:server.scope,name:server.name,enabled});}}/></label><IconButton icon={Trash2} label={t("删除{0} MCP：{1}", server.scope==="global"?t("用户"):t("项目"), server.name)} disabled={pending||debugging} onClick={()=>{setRemoving(server);setError("");}}/></div></div>)}</div>:catalog&&<p className={css.muted}>{t("未发现可用的 MCP。")}</p>}
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("删除 MCP")}</DialogTitle><DialogDescription>{t("删除")} {removing?.name} {t("在所选文件中的定义，不删除 MCP 程序或认证。同名用户配置可能恢复生效。")}</DialogDescription></DialogHeader><p className={css["settings-path"]}>{removing?.source}</p>{feedback}<DialogFooter><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>{t("取消")}</Button><Button variant="destructive" disabled={pending} onClick={()=>removing&&void mutate({operation:"delete",scope:removing.scope,name:removing.name})}>{t("确认删除")}</Button></DialogFooter></DialogContent></Dialog></div>;
}
function PluginManager() {
  const app=useApp(),workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId),endpoint=`/plugins/${workspace?.id}`;
  const [plugins,setPlugins]=useState<PluginSummary[]>(),[contents,setContents]=useState<Record<string,{loading?:boolean;text?:string;error?:string}>>({});
  const [pending,setPending]=useState(false),[changing,setChanging]=useState<{id:string;enabled:boolean}>(),[error,setError]=useState(""),[notice,setNotice]=useState("");
  useEffect(()=>{let alive=true;setPlugins(undefined);setContents({});setError("");setNotice("");if(workspace){setPending(true);void api<PluginSummary[]>(endpoint).then(result=>{if(alive)setPlugins(result);}).catch(e=>{if(alive)setError(e.message);}).finally(()=>{if(alive)setPending(false);});}return()=>{alive=false;};},[endpoint,workspace?.id]);
  const expand=async(id:string)=>{if(contents[id])return;setContents(value=>({...value,[id]:{loading:true}}));try{const detail=await api<PluginSummary&{text:string}>(endpoint+`?id=${encodeURIComponent(id)}`);setContents(value=>({...value,[id]:{text:detail.text}}));}catch(e){setContents(value=>({...value,[id]:{error:(e as Error).message}}));}};
  const toggle=async(plugin:PluginSummary,enabled:boolean)=>{
    setPending(true);setChanging({id:plugin.id,enabled});setError("");setNotice("");
    try{const result=await api<{plugins:PluginSummary[];overrides:Record<string,boolean>;warnings:string[]}>(endpoint,{id:plugin.id,enabled});setPlugins(result.plugins);const state=useApp.getState().state;if(state)useApp.setState({state:{...state,preferences:{...state.preferences,pluginOverrides:result.overrides}}});setNotice(t("已全局{0} {1}", enabled?t("启用"):t("禁用"), plugin.name));if(result.warnings.length)setError(t("部分会话重载失败：")+result.warnings.join("；"));await app.refresh();}catch(e){setError((e as Error).message);}finally{setPending(false);setChanging(undefined);}
  };
  if(!workspace)return <p className={css.muted}>{t("请先选择工作区，再查看用户和项目插件。")}</p>;
  return <><p className={css.muted}>{t("开关对所有模式生效。正在运行的任务结束本轮后应用。")}</p>{error&&<p className={css["inline-error"]} role="alert">{error}</p>}{!plugins&&!error&&<p className={css.muted} role="status">{t("正在发现插件…")}</p>}{plugins?.length?<div className={css["skill-list"]} aria-label={t("插件列表")}>{plugins.map(plugin=><div key={plugin.id} className={css["skill-row"]}><details className={css["skill-item"]} onToggle={e=>{const item=e.currentTarget;if(item.open)void expand(plugin.id).then(()=>requestAnimationFrame(()=>{if(item.isConnected&&item.open)item.scrollIntoView({block:"start"});}));}}><summary aria-label={t("插件详情：{0}", plugin.name)}><span><strong>{plugin.name}</strong><span title={plugin.description}>{plugin.description}</span></span><ChevronRight size={16}/></summary><div className={css["skill-detail"]}><div className={css["skill-path"]}><span>{t("类型")}</span><span>{plugin.type}</span><span>{t("来源")}</span><code>{plugin.source}</code><span>{t("路径")}</span><code>{plugin.path}</code></div>{contents[plugin.id]?.loading?<p className={css.muted} role="status">{t("正在读取详情…")}</p>:contents[plugin.id]?.error?<p className={css["inline-error"]} role="alert">{contents[plugin.id].error}</p>:contents[plugin.id]?.text!==undefined&&<pre className={css["skill-content"]} tabIndex={0} aria-label={t("插件内容：{0}", plugin.name)}>{contents[plugin.id].text}</pre>}</div></details><div className={css["skill-actions"]}><label className={css["skill-enable"]}><input type="checkbox" role="switch" className={css["appearance-switch"]} aria-label={t("启用 {0}", plugin.name)} title={t("对所有会话启用或禁用 {0}", plugin.name)} checked={changing?.id===plugin.id?changing.enabled:app.state?.preferences.pluginOverrides?.[plugin.id]??plugin.enabled} disabled={pending} onChange={e=>void toggle(plugin,e.target.checked)}/></label></div></div>)}</div>:plugins&&<p className={css.muted}>{t("未发现可用插件。")}</p>}{notice&&<p className={css.muted} role="status">{notice}</p>}</>;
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
  const defaultButton = useDefaultButton("defaultRoleId", setError, setNotice);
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
      setNotice({ save: t("已保存角色"), delete: t("已删除角色"), restore: t("已恢复默认提示词") }[operation]);
      const app = useApp.getState();
      void app.refresh().catch(app.fail);
    } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  };

  const sourceEditor = draft && <form className={css["role-editor"]} aria-label={draft.id ? t("编辑角色 {0}", editor?.original.name ?? draft.name) : undefined} onSubmit={event => {
    event.preventDefault();
    void mutate(draft);
  }}>
    {draft.id !== "default" && <><label className={css["field-label"]} htmlFor="conversation-role-name">{t("角色名称")}</label>
    <Input id="conversation-role-name" required maxLength={80} value={draft.name} disabled={pending} autoFocus={creating}
      onChange={event => updateDraft({ name: event.target.value })}/></>}
    <label className={css["field-label"]} htmlFor="conversation-role-prompt">{t("角色提示词")}</label>
    <Textarea id="conversation-role-prompt" className={css["resource-editor"]} required maxLength={64 * 1024} value={draft.prompt}
      disabled={pending} onChange={event => updateDraft({ prompt: event.target.value })}/>
    <div className={css["settings-actions"]}>
      <Button type="submit" disabled={pending || !dirty || !draft.name.trim() || !draft.prompt.trim()}>
        {pending && !removing && <LoaderCircle size={14} className={css.spin}/>}
        {draft.id ? t("保存修改") : t("创建角色")}
      </Button>
      {creating && <Button variant="outline" disabled={pending} onClick={closeEditor}>{t("取消")}</Button>}
      {draft.id === "default" && <Button variant="outline" disabled={pending || !defaultOverride && !dirty}
        onClick={() => void mutate(draft, "restore")}>{t("恢复默认")}</Button>}
    </div>
  </form>;
  const groups: [string, (ConversationRole | "default")[]][] = [
    [t("内置角色"), ["default"]],
    [t("自定义角色"), (roles ?? []).filter(role => role.id !== "default")],
  ];
  return <div className={css["resource-manager"]}>
    <div className={classes("section-heading settings-list-intro")}>
      <p>{t("点击角色可编辑提示词，修改从下一轮请求生效。设为默认仅影响新会话。")}</p>
      <Button size="sm" variant="outline" disabled={pending || creating} onClick={() => openRole({ id: "", name: "", prompt: "" })}><Plus size={14}/>{t("新建角色")}</Button>
    </div>
    {error && !removing && <p className={css["inline-error"]} role="alert">{error}</p>}
    {creating && <section className={css["resource-create"]} aria-label={t("新建角色")}>{sourceEditor}</section>}
    <div aria-label={t("角色列表")}>
      {groups.map(([label, rows]) => rows.length > 0 && <section className={css["settings-list-group"]} key={label}>
        <h3>{label}</h3>
        <div className={css["skill-list"]}>
          {rows.map(role => {
            const builtin = role === "default";
            const id = builtin ? role : role.id;
            const name = builtin ? defaultRoleName : role.name;
            const summary = builtin ? defaultOverride?.prompt || t("Pi SDK 默认系统提示词") : role.prompt;
            return <div className={css["skill-row"]} key={id}>
              <div className={css["settings-item"]}>
                <button type="button" className={css["settings-list-row"]} aria-label={builtin ? name : t("展开角色 {0}", name)} aria-expanded={expanded === id} disabled={pending} onClick={() => openRole(role)}>
                  <span><strong title={name}>{name}</strong><span>{summary}</span></span><ChevronRight size={16}/>
                </button>
                {defaultButton(id, name, pending)}
                {!builtin && <IconButton icon={Trash2} label={t("删除角色 {0}", name)} disabled={pending} onClick={() => { setRemoving(role); setError(""); }}/>}
              </div>
              {expanded === id && <div className={css["skill-detail"]} style={{ paddingTop: 12 }}>{sourceEditor ||
                (defaultPreview?.error ? <p className={css["inline-error"]} role="alert">{defaultPreview.error}</p> :
                  <p className={css.muted} role="status">{t("正在读取提示词…")}</p>)}</div>}
            </div>;
          })}
        </div>
      </section>)}
    </div>
    <Dialog open={Boolean(removing)} onOpenChange={open => { if (!open && !pending) { setRemoving(undefined); setError(""); } }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("删除角色")}</DialogTitle><DialogDescription>{t("删除「")}{removing?.name}{t("」后，使用该角色的会话将切回默认角色。")}</DialogDescription></DialogHeader>
        {error && <p className={css["inline-error"]} role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => { setRemoving(undefined); setError(""); }}>{t("取消")}</Button>
          <Button variant="destructive" disabled={pending} onClick={() => removing && void mutate(removing, "delete")}>
            {pending && <LoaderCircle size={14} className={css.spin}/>}{t("确认删除")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={nextRole !== undefined} onOpenChange={open => { if (!open) setNextRole(undefined); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("放弃未保存的修改？")}</DialogTitle><DialogDescription>{t("当前修改尚未保存，切换条目会丢弃这些修改。")}</DialogDescription></DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setNextRole(undefined)}>{t("继续编辑")}</Button>
          <Button variant="destructive" onClick={() => { if (nextRole) showRole(nextRole); setNextRole(undefined); }}>{t("放弃修改")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {notice && <p className={css["resource-status"]} role="status">{notice}</p>}
  </div>;
}

function ResourceManager() {
  const app=useApp();const workspace=app.state?.workspaces.find(w=>w.id===app.workspaceId);const [scope,setScope]=useState("project");
  const [data,setData]=useState<Record<string,{root:string;files:string[]}>>();const [path,setPath]=useState("");const [content,setContent]=useState("");const [pending,setPending]=useState(false);const [error,setError]=useState("");const [notice,setNotice]=useState("");const [overwriting,setOverwriting]=useState(false);const [removing,setRemoving]=useState<{file:string;scope:string}>();const [expanded,setExpanded]=useState(""),[creating,setCreating]=useState(false),[original,setOriginal]=useState("");const [nextFile,setNextFile]=useState<{file:string;scope:string}>();const readVersion=useRef(0);
  const [name,setName]=useState("");
  const commandName=name.trim();
  const nameError=commandName && (!/^[\w\u4e00-\u9fff-]+(?:\.[\w\u4e00-\u9fff-]+)*$/.test(commandName) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(commandName))
    ? t("请输入有效的命令名称，例如 test 或 code-review。") : "";
  const endpoint=(source:string)=>`/resources/${workspace?.id}?scope=${source}`;
  useEffect(()=>{let alive=true;readVersion.current++;setExpanded("");setCreating(false);setNextFile(undefined);setOriginal("");setData(undefined);setPath("");setContent("");setOverwriting(false);setRemoving(undefined);setError("");setNotice("");if(workspace){setPending(true);void Promise.all(["project","user"].map(async source=>[source,await api<{root:string;files:string[]}>(endpoint(source))] as const)).then(entries=>{if(alive)setData(Object.fromEntries(entries));}).catch(e=>{if(alive)setError(e.message);}).finally(()=>{if(alive)setPending(false);});}return()=>{alive=false;readVersion.current++;};},[workspace?.id]);
  const selectFile=async(value:string,source=scope)=>{const version=++readVersion.current;setScope(source);setPath(value);setOverwriting(false);setContent("");setOriginal("");setNotice("");setError("");if(!value)return;setPending(true);try{const result=await api<{text:string}>(endpoint(source)+`&path=${encodeURIComponent(value)}`);if(version===readVersion.current){setContent(result.text);setOriginal(result.text);setOverwriting(true);}}catch(e){if(version===readVersion.current)setError((e as Error).message);}finally{if(version===readVersion.current)setPending(false);}};
  const showFile=(file:string,source=scope)=>{if(!file)setName("");setCreating(!file);setExpanded(file?source+":"+file:"");if(!file||file!==path||source!==scope)void selectFile(file,source);};
  const openFile=(file:string,source=scope)=>{if((file!==path||source!==scope||creating)&&(overwriting&&content!==original||creating&&Boolean(name||content)))setNextFile({file,scope:source});else showFile(file,source);};
  const fullPath=(file:string,source=scope)=>{const root=data?.[source]?.root;return root?root+(root.includes("\\")?"\\":"/")+file.replaceAll("/",root.includes("\\")?"\\":"/"):file;};
  const mutate=async(value:Record<string,unknown>,source=scope)=>{setPending(true);setError("");setNotice("");try{if((value.operation==="save"||value.operation==="delete")&&!String(value.path).startsWith("prompts/"))throw Error(t("相对路径必须位于 prompts/ 内"));const result=await api<{root:string;files:string[]}>(endpoint(source),value);setData(current=>({...current,[source]:result}));setRemoving(undefined);if(value.operation==="delete"&&value.path===path&&source===scope){setExpanded("");setPath("");setContent("");setOriginal("");setOverwriting(false);}if(value.operation==="save"){setPath(String(value.path));setOriginal(content);setOverwriting(true);setCreating(false);setExpanded(source+":"+String(value.path));}setNotice(value.operation==="delete"?t("已移除"):t("已保存"));}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(!workspace)return <p className={classes("muted")}>{t("请先在左侧选择工作区，再管理全局或项目资源。")}</p>;
  const files=Object.entries(data||{}).flatMap(([source,group])=>group.files.filter(file=>file.startsWith("prompts/")).map(file=>({file,scope:source})));
  const confirmRemove=<><p>{t("确认永久删除")} {removing?.file}？</p><div className={css["settings-actions"]}><Button variant="outline" disabled={pending} onClick={()=>setRemoving(undefined)}>{t("取消")}</Button><Button variant="destructive" disabled={pending} onClick={()=>removing&&void mutate({operation:"delete",path:removing.file},removing.scope)}>{t("确认删除")}</Button></div></>;
  const sourceEditor=<form onSubmit={event=>{event.preventDefault();void mutate({operation:"save",path:creating?`prompts/${commandName}.md`:path,text:content,overwrite:overwriting});}}>
    {creating&&<><label className={css["field-label"]} htmlFor="prompt-name">{t("提示词名称")}</label><Input id="prompt-name" value={name} required disabled={pending} placeholder="test" aria-invalid={Boolean(nameError)} aria-describedby={nameError?"prompt-name-error":undefined} onChange={event=>setName(event.target.value)}/>{nameError&&<p id="prompt-name-error" className={css["inline-error"]}>{nameError}</p>}</>}
    <label className={css["field-label"]} htmlFor="resource-source">{t("源码")}</label><Textarea id="resource-source" aria-label={t("prompt源码")} className={css["resource-editor"]} value={content} disabled={pending} onChange={event=>setContent(event.target.value)}/><div className={css["settings-actions"]}><Button type="submit" disabled={pending||!data||(creating?!commandName||Boolean(nameError):!overwriting)}>{overwriting?t("保存修改"):t("创建资源")}</Button>{creating&&<Button variant="outline" disabled={pending} onClick={()=>{setCreating(false);void selectFile("");}}>{t("取消")}</Button>}</div></form>;
  return <div className={css["resource-manager"]}><div className={css["section-heading"]}><p>{t("保存后，在消息开头输入 /名称 即可调用提示词。")}</p><Button size="sm" variant="outline" disabled={pending||!data||creating} onClick={()=>openFile("")}><Plus size={14}/>{t("新建prompt")}</Button></div>
    {creating&&<section className={css["resource-create"]} aria-label={t("新建prompt")}><div className={css["resource-controls"]}><label>{t("保存位置")}<Select aria-label={t("prompt保存位置")} value={scope} disabled={pending} onValueChange={setScope}><option value="project">{t("项目 .pi")}</option><option value="user">{t("用户 ~/.pi/agent")}</option></Select></label></div>{sourceEditor}</section>}
    {files.length?<div className={css["skill-list"]} aria-label={t("prompt列表")}>{files.map(({file,scope:source})=>{const key=source+":"+file;return <div key={key} className={classes("skill-row resource-file-row")}><details className={css["skill-item"]} open={expanded===key}><summary aria-label={t("展开{0}prompt：{1}", source==="user"?t("用户"):t("项目"), file)} aria-disabled={pending} onClick={e=>{e.preventDefault();if(!pending){if(expanded===key)setExpanded("");else openFile(file,source);}}}><span><strong title={file}>{file.split("/").at(-1)}</strong><span title={fullPath(file,source)}>{source==="user"?t("用户"):t("项目")} · {file}</span></span><ChevronRight size={16}/></summary>{expanded===key&&<div className={css["skill-detail"]}><div className={css["skill-path"]}><span>{t("路径")}</span><code>{fullPath(file,source)}</code></div>{pending&&!overwriting?<p role="status" className={css.muted}>{t("正在读取内容…")}</p>:overwriting?sourceEditor:error&&<p className={css["inline-error"]} role="alert">{error}</p>}</div>}</details><div className={css["skill-actions"]}><IconButton icon={Trash2} label={t("删除{0}prompt：{1}", source==="user"?t("用户"):t("项目"), file)} disabled={pending} onClick={()=>{setRemoving({file,scope:source});setError("");}}/></div></div>;})}</div>:data?<p className={css.muted}>{t("未发现可用的prompt。")}</p>:!error&&<p className={css.muted} role="status">{t("正在读取prompt…")}</p>}
    <Dialog open={Boolean(removing)} onOpenChange={open=>{if(!open&&!pending)setRemoving(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("删除prompt")}</DialogTitle><DialogDescription>{t("永久删除所选prompt文件。")}</DialogDescription></DialogHeader><p className={css["settings-path"]}>{removing&&fullPath(removing.file,removing.scope)}</p>{confirmRemove}{error&&<p className={css["inline-error"]} role="alert">{error}</p>}</DialogContent></Dialog><Dialog open={nextFile!==undefined} onOpenChange={open=>{if(!open)setNextFile(undefined);}}><DialogContent><DialogHeader><DialogTitle>{t("放弃未保存的修改？")}</DialogTitle><DialogDescription>{t("当前修改尚未保存，切换条目会丢弃这些修改。")}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={()=>setNextFile(undefined)}>{t("继续编辑")}</Button><Button variant="destructive" onClick={()=>{const next=nextFile!;setNextFile(undefined);showFile(next.file,next.scope);}}>{t("放弃修改")}</Button></DialogFooter></DialogContent></Dialog>
    {error&&<p className={classes("inline-error")} role="alert">{error}</p>}{notice&&<p className={classes("resource-status")} role="status">{notice}</p>}
  </div>;
}
function QuestionCard({request,focusTarget,onAnswer}:{request?:UiRequest;onAnswer?:(value?:string)=>Promise<void>;focusTarget?:{id:string;focusAnswer?:boolean}}) {
  const [value,setValue]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState("");
  const [custom,setCustom]=useState(false);
  const title=useRef<HTMLHeadingElement>(null),input=useRef<HTMLInputElement>(null);
  const writing=custom||!request?.options?.length;
  useEffect(()=>{(input.current??(focusTarget?.focusAnswer?title.current?.parentElement?.querySelector<HTMLButtonElement>("button"):undefined)??title.current)?.focus({preventScroll:true});},[request?.id,focusTarget,writing]);
  const respond=async(answer?:string)=>{if(!request||pending)return;setPending(true);setError("");try{if(onAnswer)await onAnswer(answer);else await api(`/ui/${request.id}`,{value:answer});}catch(e){setError((e as Error).message);}finally{setPending(false);}};
  if(!request)return null;
  return <form className={css["question-card"]} aria-label={t("助手提问")} onSubmit={e=>{e.preventDefault();if(value.trim())void respond(value.trim());}}>
    <div className={css["question-body"]}>
      <h3 ref={title} tabIndex={-1}><MessageSquare size={16}/><span>{request.title}</span></h3>
      {!!request.options?.length&&<div className={css["question-options"]}>{request.options.map((option,index)=>
        <Button variant="ghost" key={index} disabled={pending} onClick={()=>void respond(option)}><span>{option}</span><ChevronRight size={14}/></Button>
      )}</div>}
    </div>
    <footer>
      {writing ? <>
        <Input ref={input} aria-label={t("提问回答")} placeholder={t("你的回答")} value={value} disabled={pending} onChange={e=>setValue(e.target.value)}/>
        <Button type="submit" disabled={pending||!value.trim()}>{pending?t("提交中…"):t("提交回答")}</Button>
      </> : <Button variant="ghost" disabled={pending} onClick={()=>setCustom(true)}><Edit size={14}/>{t("自定义回答")}</Button>}
      {!onAnswer&&<Button variant="ghost" disabled={pending} onClick={()=>void respond()}>{t("取消提问")}</Button>}
      {error&&<p role="alert" className={css["inline-error"]}>{error}</p>}
    </footer>
  </form>;
}
function InteractionDialog({ request }: { request?: UiRequest }) {
  const [value, setValue] = useState(""); const app = useApp(); useEffect(() => setValue(""), [request?.id]);
  const respond = (value?: unknown) => request && void api(`/ui/${request.id}`, { value }).catch(app.fail);
  return <Dialog open={Boolean(request&&!request.oauth)} onOpenChange={open => { if (!open) respond(); }}><DialogContent><DialogHeader><DialogTitle>{request?.title || t("扩展请求")}</DialogTitle><DialogDescription>{request?.message || t("来自当前 Pi 认证或扩展的交互请求。")}</DialogDescription></DialogHeader>{request?.type === "select" ? <div className={classes("interaction-options")}>{request.options?.map(option => <Button variant="outline" key={option} onClick={() => respond(option)}>{option}</Button>)}</div> : request?.type !== "confirm" && <Input type={request?.type === "secret" ? "password" : "text"} aria-label={t("请求输入")} value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === "Enter") respond(value); }} />}<DialogFooter><Button variant="outline" onClick={() => respond(request?.type === "confirm" ? false : undefined)}>{t("取消")}</Button>{request?.type !== "select" && <Button onClick={() => respond(request?.type === "confirm" ? true : value)}>{t("确认")}</Button>}</DialogFooter></DialogContent></Dialog>;
}
function OAuthLoginDialog() {
  const app=useApp(),request=app.requests.find(r=>r.oauth),auth=app.auth,provider=auth?.provider||request?.oauth?.provider||"";
  const name=app.catalog?.providers.find(p=>p.id===provider)?.name||provider;
  const [value,setValue]=useState(""),[pending,setPending]=useState(false),[error,setError]=useState("");
  useEffect(()=>{setValue("");setPending(false);setError("");},[request?.id,auth?.url]);
  const url=auth?.url||request?.url,complete=auth?.status==="complete",failed=auth?.status==="error";
  const manual=request?.oauth?.kind==="manual_code",callback=manual&&/^https?:\/\//.test(request?.oauth?.placeholder||""),copilot=provider==="github-copilot"&&request?.oauth?.kind==="text";
  const label=callback?t("完整回调 URL"):manual?t("授权码"):copilot?t("GitHub Enterprise 域名（可选）"):request?.title||t("授权信息");
  const close=async()=>{try{if(!complete&&!failed&&provider)await api("/models",{operation:"cancel_oauth",provider});useApp.setState({auth:undefined});}catch(e){setError((e as Error).message);}};
  const respond=async(result:string)=>{if(!request||pending)return;setPending(true);setError("");try{await api(`/ui/${request.id}`,{value:result.trim()});}catch(e){setError((e as Error).message);setPending(false);}};
  const input=<form onSubmit={e=>{e.preventDefault();if(value.trim()||copilot)void respond(value);}}><label className={css["field-label"]} htmlFor="oauth-result">{label}</label><Input id="oauth-result" type={request?.type==="secret"?"password":"text"} autoComplete="off" spellCheck={false} value={value} disabled={pending} onChange={e=>setValue(e.target.value)} placeholder={callback?`${request?.oauth?.placeholder}?code=…&state=…`:request?.oauth?.placeholder} aria-describedby="oauth-input-help"/><p id="oauth-input-help" className={css["model-help"]}>{callback?t("复制授权后浏览器地址栏中的整个地址，保留 code、state 等全部参数。这里不填写账号密码或 API Key。"):copilot?t("使用 github.com 账号时留空，直接点击继续；企业账号填写公司提供的 GitHub 域名。"):manual?t("复制授权页面显示的完整授权码，再粘贴到这里。这里不填写账号密码或 API Key。"):request?.message||t("按供应商的提示填写以上信息。")}</p><Button type="submit" disabled={pending||(!value.trim()&&!copilot)}>{pending?t("正在提交…"):callback?t("提交回调地址"):manual?t("提交授权码"):t("继续")}</Button></form>;
  return <Dialog open={Boolean(auth||request)} onOpenChange={open=>{if(!open)void close();}}><DialogContent className={css["oauth-dialog"]}><DialogHeader><DialogTitle>{complete?t("{0} 登录成功", name):failed?t("{0} 登录失败", name):t("登录 {0}", name)}</DialogTitle><DialogDescription>{complete?t("授权已保存。关闭此窗口后，拉取并勾选要加入列表的模型。"):failed?t("本次授权未完成。关闭此窗口后，可以重新发起登录。"):t("使用供应商账号在浏览器中授权，完成后回到 Pi Desk。")}</DialogDescription></DialogHeader>
    {!complete&&!failed&&<>{url&&/^https?:\/\//.test(url)&&<><a className={css["oauth-link"]} href={url} target="_blank" rel="noopener noreferrer">{t("打开")} {name} {t("授权页面")}<ArrowRight size={16}/></a><ol className={css["oauth-steps"]}><li>{t("点击上方按钮，在新标签页打开授权页面。")}</li><li>{auth?.userCode?t("输入下方设备验证码，然后登录账号并同意授权。"):t("登录供应商账号，按页面提示同意授权。")}</li><li>{auth?.userCode?t("完成授权后回到 Pi Desk，等待登录结果。"):callback?t("授权后通常会自动完成登录，无需填写下方输入框。若未自动完成，展开下方说明，粘贴完整回调 URL。"):manual?t("复制授权页面提供的授权码，回到此窗口粘贴并提交。"):t("完成授权后回到 Pi Desk，按下方提示操作或等待登录结果。")}</li></ol></>}
      {auth?.userCode&&<div className={css["oauth-device-code"]}><span>{t("设备验证码")}</span><strong>{auth.userCode}</strong><small>{t("在供应商授权页面输入此验证码。")}</small></div>}
      {request?.type==="select"?<><p>{t("选择登录方式。浏览器登录适合在当前电脑操作；设备验证码适合在其他设备上完成授权。")}</p><div className={css["interaction-options"]}>{request.options?.map((option,index)=><Button variant="outline" key={option} disabled={pending} onClick={()=>void respond(option)}>{option==="browser"?t("浏览器登录（推荐）"):option==="device_code"?t("设备验证码登录"):option==="copy_code"?t("复制授权码登录"):request.oauth?.labels?.[index]||option}</Button>)}</div></>:request&&(callback?<details className={css["oauth-fallback"]}><summary>{t("未自动完成？手动粘贴回调地址")}</summary><p>{t("如果授权后浏览器跳转到本地地址，但 Pi Desk 仍在等待，请从地址栏复制完整 URL。即使页面显示无法访问，也可以复制该地址。")}</p>{input}</details>:input)}
      {!request&&<p role="status" className={css["model-help"]}><LoaderCircle size={14} className={css.spin}/> {t("正在等待浏览器授权或处理登录结果…")}</p>}
      {auth?.message&&<details className={css["oauth-fallback"]}><summary>{t("供应商原始提示")}</summary><p>{auth.message}</p></details>}
    </>}
    {(failed||error)&&<p role="alert" className={css["inline-error"]}>{error||auth?.message}</p>}<DialogFooter><Button variant="outline" onClick={()=>void close()}>{complete||failed?t("关闭"):t("取消登录")}</Button></DialogFooter></DialogContent></Dialog>;
}
