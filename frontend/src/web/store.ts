import { t } from "./i18n.ts";
import { useRef, useSyncExternalStore } from "react";
import type { BrowserCapture, DraftFile, DraftImage, State, SessionSnapshot, SessionConfiguration, ServerEvent, ChatMessage, TraceEntry, UiRequest, ModelInfo, ExecutionState, OAuthState } from "../../../src/types";

export async function api<T = unknown>(path: string, data?: unknown, method = data === undefined ? "GET" : "POST", signal?:AbortSignal): Promise<T> {
  const res = await fetch("/api" + path, { method, signal, headers: data === undefined ? undefined : { "Content-Type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data) });
  const body = await res.json(); if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`),{status:res.status}); return body;
}
export interface Catalog { globalDefault?:string; defaultProvider?: string; defaultModel?: string; models: ModelInfo[]; allModels?: ModelInfo[]; selection?:Record<string,string[]>; providers: { id: string; name: string; configured: boolean; oauth: boolean; apiKey: boolean; builtinApiKey?: boolean; builtinKeyStored?:boolean; authType?:"api_key"|"oauth" }[]; warning?: string; agentDir: string }
export const CODE_THEMES = [["github-light","GitHub Light"],["github-dark","GitHub Dark"],["vitesse-light","Vitesse Light"],["vitesse-dark","Vitesse Dark"],["minimal-light","Minimal Light"],["minimal-dark","Minimal Dark"],["github-hc-light","GitHub HC Light"],["github-hc-dark","GitHub HC Dark"],["catppuccin-latte","Catppuccin Latte"],["catppuccin-mocha","Catppuccin Mocha"]] as const;
interface CodePreferences { lightTheme: string; darkTheme: string; lineNumbers: boolean; wrap: boolean; fontSize: number }
function readCodePreferences(): CodePreferences {
  let saved: Partial<CodePreferences> = {}; try { saved = JSON.parse(localStorage.getItem("pi-desk.code") || "{}") || {}; } catch {}
  const theme = (value: unknown, fallback: string) => CODE_THEMES.some(([id])=>id===value) ? String(value) : fallback;
  return { lightTheme:theme(saved.lightTheme,"github-light"), darkTheme:theme(saved.darkTheme,"github-dark"), lineNumbers:saved.lineNumbers!==false, wrap:saved.wrap!==false, fontSize:typeof saved.fontSize==="number"&&Number.isInteger(saved.fontSize)&&saved.fontSize>=10&&saved.fontSize<=18?saved.fontSize:12 };
}
type HistoryMode = "push" | "replace";
const missingSession = t("会话不存在或已删除。");
const sessionIdFromUrl = () => typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("sessionId") || "";
function updateSessionUrl(id: string, mode: HistoryMode) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (url.searchParams.get("sessionId") === (id || null)) return;
  if (id) url.searchParams.set("sessionId", id); else url.searchParams.delete("sessionId");
  window.history[mode === "push" ? "pushState" : "replaceState"](window.history.state, "", url);
}
export interface LocalSubmission {
  id:string; workspaceId:string; sessionId:string; message:ChatMessage;
  draft:{text:string; images:DraftImage[]; files?:DraftFile[]}; waiting?:boolean; failed?:boolean; error?:string; restoredRevision?:number;
}
interface AppState {
  submissions: LocalSubmission[];
  code: CodePreferences; setCode: (update: Partial<CodePreferences>) => void;
  state?: State; activeId: string; workspaceId: string; page: "workbench" | "trajectory"; connected: boolean; promptRevision?: number;
  snapshot?: SessionSnapshot; history?: ChatMessage[]; loading: boolean; error: string; catalog?: Catalog; traces: Record<string, TraceEntry[]>;
  modelsLoading:boolean; modelsError:string; configuration?:SessionConfiguration & {sessionId:string};
  subagentId:string; subagentSnapshot?:SessionSnapshot;
  agentTab?:string; followBrowser?:boolean;
  browserRequest?: { id?:string; url?:string; fresh?:boolean; version:number };
  browserCapture?: BrowserCapture & { sessionId: string; workspaceId: string };
  requests: UiRequest[]; subagentProgress: Record<string, string | undefined>; auth?: OAuthState;
  select: (id: string, mode?: HistoryMode) => Promise<void>; refresh: () => Promise<void>; loadModels: (refresh?: boolean) => Promise<void>;
  setPage: (page: "workbench" | "trajectory") => void; fail: (error: unknown) => void;
  receive: (event: ServerEvent) => void;
}
type Update = Partial<AppState> | ((state: AppState) => Partial<AppState>);
// Keep recent transcripts available while the selected session catches up with the server.
const recentHistory = new Map<string, ChatMessage[]>();
const listeners = new Set<() => void>();
let cancelNotification: (() => void) | undefined;
let selection: { id: string; controller: AbortController } | undefined;
let modelsController: AbortController | undefined;
const notify = () => { cancelNotification?.(); cancelNotification = undefined; for (const listener of listeners) listener(); };
const set = (update: Update, streaming=false, mode?: HistoryMode) => {
  const previous = state;
  const previousId = state.subagentId || state.activeId;
  state = { ...state, ...(typeof update === "function" ? update(state) : update) };
  if (previous.activeId && previous.activeId !== state.activeId) {
    const messages = previous.snapshot?.messages ?? previous.history;
    if (messages && state.state?.sessions.some(record => record.id === previous.activeId)) {
      recentHistory.delete(previous.activeId);
      recentHistory.set(previous.activeId, messages);
      if (recentHistory.size > 8) recentHistory.delete(recentHistory.keys().next().value!);
    }
  }
  if (previous.workspaceId !== state.workspaceId || previous.activeId !== state.activeId) {
    modelsController?.abort();
    modelsController = undefined;
    state.browserRequest = undefined;state.agentTab=undefined;state.followBrowser=undefined;
    state.catalog = undefined;
    state.modelsError = "";
    state.modelsLoading = true;
  }
  if (!state.activeId && state.subagentId) { state.subagentId = ""; state.subagentSnapshot = undefined; }
  const id = state.subagentId || state.activeId;
  if (mode || id !== previousId) updateSessionUrl(id, mode ?? "push");
  if(selection&&selection.id!==state.activeId){selection.controller.abort();selection=undefined;}
  if(!streaming)notify();
  else if(!cancelNotification){
    if(typeof requestAnimationFrame==="function" && document.visibilityState==="visible"){
      const frame=requestAnimationFrame(notify);
      cancelNotification=()=>cancelAnimationFrame(frame);
    }else{
      const timer=setTimeout(notify,32);
      cancelNotification=()=>clearTimeout(timer);
    }
  }
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
const get = () => state;
const notified=new Set<string>();
let snapshotRevision=0;
const loadError=(error:unknown,timeoutMessage:string)=>error instanceof DOMException&&error.name==="TimeoutError"?new Error(timeoutMessage):error;
let state: AppState = ({
  submissions: [],
  code: readCodePreferences(),
  modelsLoading:true,modelsError:"",
  setCode: update => { const code = { ...get().code, ...update }; localStorage.setItem("pi-desk.code", JSON.stringify(code)); set({ code }); },
  activeId: localStorage.getItem("pi-desk.active") || "", subagentId:"", workspaceId: "", page: localStorage.getItem("pi-desk.page")==="trajectory"?"trajectory":"workbench", connected: false, loading: false, history:undefined, error: "", traces: {}, requests: [], subagentProgress: {},
  fail: error => set({ error: error instanceof Error ? error.message : String(error) }),
  setPage: page => { localStorage.setItem("pi-desk.page",page);set({ page }); },
  select: async (id, mode) => {
    let record = get().state?.sessions.find(r => r.id === id);const subagentId=record?.parentId?id:"";
    while(record?.parentId){const parent=get().state?.sessions.find(r=>r.id===record!.parentId);if(!parent)break;record=parent;}
    id=record?.id||id;localStorage.setItem("pi-desk.active", id);
    if (mode === "replace" && id === get().activeId && get().snapshot) {
      set({ subagentId, subagentSnapshot: undefined, error: "" }, false, mode);
      return;
    }
    const revision=++snapshotRevision;
    selection?.controller.abort();modelsController?.abort();
    const current={id,controller:new AbortController()};selection=current;
    const signal=AbortSignal.any([current.controller.signal,AbortSignal.timeout(15000)]);
    const history = id === get().activeId ? get().snapshot?.messages ?? get().history : recentHistory.get(id);
    set({ activeId: id, subagentId, subagentSnapshot:undefined, workspaceId: record?.workspaceId || get().workspaceId, snapshot: undefined, configuration:undefined, history, loading: true, error: "" }, false, mode);
    if (!history && record && record.status!=="running") {
      void api<ChatMessage[]|null>(`/sessions/${id}?history=1`,undefined,"GET",signal).then(history=>{
        if (Array.isArray(history) && !signal.aborted && get().activeId===id && snapshotRevision===revision && !get().snapshot) set({history});
      }).catch(()=>{});
    }
    try {
      // Show saved history immediately, and let quick switches skip unused SDK loads.
      await new Promise(resolve=>setTimeout(resolve,80));
      if(selection!==current)return;
      signal.throwIfAborted();
      void get().loadModels().catch(()=>{});
      const snapshot=await api<SessionSnapshot>(`/sessions/${id}`,undefined,"GET",signal);
      if(selection===current&&!signal.aborted&&snapshotRevision===revision)set({snapshot,history:undefined});
    } catch(error) {
      if(selection===current&&snapshotRevision===revision)get().fail(loadError(error,t("会话加载超时，请重新打开会话。")));
    } finally {
      if(selection===current){
        if(get().snapshot){current.controller.abort();selection=undefined;}
        set({loading:false});
      }
    }
  },
  refresh: async () => {
    const id=get().activeId;
    const signal=AbortSignal.timeout(15000);
    const state=await api<State>("/state",undefined,"GET",signal).catch(error=>{throw loadError(error,t("会话列表刷新超时，请重试。"));});
    set({state});
    if(!id||get().activeId!==id)return;
    if(!state.sessions.some(r=>r.id===id)){localStorage.removeItem("pi-desk.active");set({activeId:"",snapshot:undefined,history:undefined,loading:false},false,"replace");return;}
    if(get().subagentId&&!state.sessions.some(r=>r.id===get().subagentId))set({subagentId:"",subagentSnapshot:undefined},false,"replace");
    if(get().loading)return;
    const revision=++snapshotRevision;
    try{const snapshot=await api<SessionSnapshot>(`/sessions/${id}`,undefined,"GET",signal);if(get().activeId===id&&snapshotRevision===revision)set({snapshot,history:undefined});}
    catch(error){if(get().activeId===id&&snapshotRevision===revision)throw loadError(error,t("会话刷新超时，请重试。"));}
  },
  loadModels: async (refresh=false) => {
    modelsController?.abort();const controller=modelsController=new AbortController();
    const id=get().state?.sessions.some(r=>r.id===get().activeId)?get().activeId:"",workspaceId=get().workspaceId,context=id||workspaceId;
    set({modelsLoading:true,modelsError:""});
    try{const catalog=await api<Catalog>("/models"+(context?`?${id?"sessionId":"workspaceId"}=${encodeURIComponent(context)}`:"")+(refresh?(context?"&":"?")+"refresh=1":""),undefined,"GET",AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));if(!controller.signal.aborted&&workspaceId===get().workspaceId)set({catalog});}
    catch(error){if(controller.signal.aborted)return;const failure=loadError(error,t("模型列表加载超时，请重试。"));set({modelsError:failure instanceof Error?failure.message:String(failure)});throw failure;}
    finally{if(modelsController===controller){modelsController=undefined;set({modelsLoading:false});}}
  },
  receive: event => {
    if (event.type === "state") {
      const state = event.data as State; const current = get();
      const submissions=current.submissions.filter(s=>!state.sessions.find(r=>r.id===s.sessionId)?.pending?.some(item=>item.id===s.id));
      const linkedId = current.state ? "" : sessionIdFromUrl();
      const record = state.sessions.find(r => r.id === (linkedId || current.activeId))
        ?? (!current.state && !linkedId ? state.sessions.find(r => !r.parentId && !r.archived) : undefined);
      const workspaceId = record?.workspaceId || state.workspaces.find(w=>w.id===current.workspaceId&&!w.hidden)?.id || state.workspaces.find(w=>!w.hidden)?.id || "";
      if (!current.state && record) {
        set({ state, workspaceId, ...(linkedId ? { page: "workbench" } : {}) });
        void get().select(record.id, "replace");
        return;
      }
      const subagentId = record && state.sessions.some(r => r.id === current.subagentId) ? current.subagentId : "";
      set({ state, ...(submissions.length!==current.submissions.length ? {submissions} : {}), activeId: record?.id || "", subagentId, subagentSnapshot: subagentId ? current.subagentSnapshot : undefined, workspaceId, snapshot: current.snapshot && record ? { ...current.snapshot, record } : undefined, history:record?current.history:undefined, loading:Boolean(record&&current.loading), ...(linkedId ? { error: missingSession } : {}) }, false, "replace");
      if (record && !current.snapshot && !current.loading && !current.error) void get().select(subagentId || record.id, "replace");
    }
    const snapshotKey=event.sessionId===get().activeId?"snapshot":event.sessionId===get().subagentId?"subagentSnapshot":undefined;
    if(event.type==="configuration"){
      const configuration=event.data as SessionConfiguration;
      if(snapshotKey==="snapshot"&&get().snapshot)snapshotRevision++;
      set(s=>({...(s.state?{state:{...s.state,sessions:s.state.sessions.map(r=>r.id===event.sessionId?{...r,model:configuration.model,thinking:configuration.thinking}:r)}}:{}),...(snapshotKey?{[snapshotKey]:s[snapshotKey]?{...s[snapshotKey],...configuration,record:{...s[snapshotKey]!.record,model:configuration.model,thinking:configuration.thinking}}:undefined}:{}),...(snapshotKey==="snapshot"?{configuration:{...configuration,sessionId:event.sessionId!}}:{})}));
    }
    if (snapshotKey==="snapshot" && (event.type==="snapshot" || event.type==="event" && get().snapshot)) snapshotRevision++;
    if (event.type === "snapshot" && snapshotKey) {const snapshot=event.data as SessionSnapshot,configuration=get().configuration;set({ [snapshotKey]: snapshot, ...(snapshotKey==="snapshot"?{history:undefined,...(configuration&&configuration.sessionId===event.sessionId&&configuration.model===snapshot.model&&configuration.thinking===snapshot.thinking?{configuration:undefined}:{})}:{}) });}
    if (event.type === "event" && snapshotKey) {
      const data = event.data as { type: string; clientId?: string; message?: ChatMessage; steering?: string[]; followUp?: string[]; toolCallId?: string; assistantMessageEvent?: { type: string; contentIndex?: number } };
      const confirmed=data.clientId && get().submissions.some(s=>s.id===data.clientId);
      const settled=confirmed?{submissions:get().submissions.filter(s=>s.id!==data.clientId)}:{};
      const snapshot = get()[snapshotKey];
      if (!snapshot) {
        if (confirmed && data.message && snapshotKey === "snapshot") set({...settled, history:[...(get().history || []), data.message]});
        return;
      }
      if (data.type === "queue_update") { set({ [snapshotKey]: { ...snapshot, queue: { steering: data.steering || [], followUp: data.followUp || [] } } }); return; }
      const execution: ExecutionState = { runningTools: [], ...snapshot.execution };
      if (data.message?.role === "assistant") {
        const delta = data.assistantMessageEvent;
        if (data.type === "message_start" || data.type === "message_update") execution.streaming = { timestamp: data.message.timestamp!, thinkingIndex: delta?.type === "thinking_start" || delta?.type === "thinking_delta" ? delta.contentIndex : undefined };
        if (delta && ["text_delta", "thinking_delta", "toolcall_delta"].includes(delta.type)) execution.retry = undefined;
        if (data.type === "message_end") execution.streaming = undefined;
      }
      if (data.type === "tool_execution_start" && data.toolCallId) execution.runningTools = [...new Set([...execution.runningTools, data.toolCallId])];
      if (data.type === "tool_execution_end") execution.runningTools = execution.runningTools.filter(id => id !== data.toolCallId);
      if (data.type === "agent_settled") { execution.streaming = undefined; execution.runningTools = []; execution.retry = undefined; }
      let messages = snapshot.messages;
      if (data.message && ["message_start", "message_update", "message_end"].includes(data.type)) {
        messages = [...snapshot.messages]; const last = messages.at(-1); const message = data.message;
        const same = last && last.role === message.role && (message.toolCallId ? last.toolCallId === message.toolCallId : last.timestamp === message.timestamp);
        if (same) messages[messages.length - 1] = message;
        else if (message.role !== "user" || !messages.some(m => m.role === "user" && m.timestamp === message.timestamp)) messages.push(message);
      }
      set({ [snapshotKey]: { ...snapshot, messages, execution }, ...settled }, data.type === "message_update");
    }
    if (event.type === "trace" && event.sessionId) {
      const trace = event.data as TraceEntry; const id = event.sessionId;
      if(trace.type==="settled"&&!notified.has(trace.id)){
        notified.add(trace.id);if(notified.size>500)notified.delete(notified.values().next().value!);
        const record=get().state?.sessions.find(r=>r.id===id);
        if(record&&(document.visibilityState!=="visible"||id!==get().activeId||(window.piDeskWindows&&!document.hasFocus()))){
          if(window.piDeskWindows){if(get().state?.preferences.windowsNotifications)window.piDeskWindows.notify(id,record.title,t(trace.label));}
          else if(localStorage.getItem("pi-desk.notifications")==="true"&&"Notification" in window&&Notification.permission==="granted")
          try{const notification=new Notification(record.title,{body:t(trace.label),tag:"pi-desk-"+id});notification.onclick=()=>{window.focus();get().setPage("workbench");void get().select(id);notification.close();};}catch{}
        }
      }
      set(s => ({ traces: { ...s.traces, [id]: [...(s.traces[id] || []), trace] } }));
      if(snapshotKey&&["auto_retry_start","auto_retry_end","settled","run_start"].includes(trace.type)){
        const snapshot=get()[snapshotKey];if(snapshot)set({[snapshotKey]:{...snapshot,execution:{runningTools:[],...snapshot.execution,retry:trace.type==="auto_retry_start"?trace:undefined}}});
      }
      if (trace.type === "run_start" && id === get().activeId && get().snapshot) set(s => ({ snapshot: { ...s.snapshot!, metrics: { startedAt: trace.at } } }));
    }
    if (event.type === "notice") { const notice = event.data as { message: string }; set({ error: notice.message }); }
    if (event.type === "browser" && event.sessionId) {
      const {state,activeId}=get(), id=(event.data as {id?:string})?.id;
      let owner=event.sessionId;
      while(owner!==activeId){
        const parent=state?.sessions.find(r=>r.id===owner)?.parentId;
        if(!parent)break;
        owner=parent;
      }
      if(id && owner===activeId && id!==get().agentTab)set(s=>({agentTab:id,...(s.followBrowser===false?{}:{browserRequest:{id,version:(s.browserRequest?.version||0)+1}})}));
    }
    if (event.type === "activity") {
      const { requestIds, subagentProgress } = event.data as { requestIds: string[]; subagentProgress: AppState["subagentProgress"] };
      set(s => ({ requests: s.requests.filter(request => requestIds.includes(request.id)), subagentProgress }));
    }
    if (event.type === "ui") { const request = event.data as UiRequest; set(s => ({ requests: s.requests.some(r => r.id === request.id) ? s.requests : [...s.requests, request], ...(request.oauth&&(!s.auth||s.auth.provider!==request.oauth.provider||s.auth.status!=="waiting")?{auth:{provider:request.oauth.provider,url:request.url,status:"waiting" as const}}:{}) })); }
    if (event.type === "subagent_progress" && event.sessionId && event.data !== get().subagentProgress[event.sessionId]) {
      const progress = { ...get().subagentProgress };
      if (typeof event.data === "string") progress[event.sessionId] = event.data;
      else delete progress[event.sessionId];
      set({ subagentProgress: progress });
    }
    if (event.type === "ui_done") set(s => ({ requests: s.requests.filter(r => r.id !== (event.data as { id: string }).id) }));
    if (event.type === "models") void get().loadModels().catch(()=>{});
    if (event.type === "prompts_changed" && !get().activeId && (!event.data || event.data===get().workspaceId)) set(s=>({promptRevision:(s.promptRevision??0)+1}));
    if (event.type === "widget" && event.sessionId === get().activeId && get().snapshot) { const widget = event.data as { key: string; lines: string[] }; set(s => ({ snapshot: { ...s.snapshot!, widgets: { ...s.snapshot!.widgets, [widget.key]: widget.lines } } })); }
    if (event.type === "auth") { const auth=event.data as OAuthState; set({auth:auth.status==="cancelled"?undefined:auth}); }
  },
});
export const useApp = Object.assign(function useApp<T=AppState>(select:(state:AppState)=>T = state=>state as unknown as T) {
  const previous=useRef<T>();
  return useSyncExternalStore(subscribe,()=>{
    const value=select(get()),before=previous.current;
    if(Object.is(value,before))return value;
    if(value&&before&&typeof value==="object"&&typeof before==="object"&&Object.keys(value).length===Object.keys(before).length&&Object.entries(value).every(([key,item])=>Object.is(item,(before as Record<string,unknown>)[key])))return before;
    previous.current=value;return value;
  });
}, { getState: get, setState: set, subscribe });
export function connect() {
  let events: EventSource | undefined, subscription = "";
  const navigate = () => {
    const { state, activeId, subagentId } = get();
    const id = sessionIdFromUrl();
    if (!state || id === (subagentId || activeId)) return;
    if (id && state.sessions.some(record => record.id === id)) {
      get().setPage("workbench");
      void get().select(id, "replace");
    } else {
      localStorage.removeItem("pi-desk.active");
      set({ activeId: "", snapshot: undefined, configuration: undefined, history: undefined, loading: false, error: id ? missingSession : "" }, false, "replace");
    }
  };
  const open = () => {
    const { activeId, subagentId } = get();
    const query = new URLSearchParams([["sessionId", activeId], ["sessionId", subagentId]]).toString();
    if (events && subscription === query) return;
    subscription = query; events?.close();
    const source = events = new EventSource("/api/events?" + query);
    let reconnecting=false;
    source.onopen = () => {
      if (events !== source) return;
      set({connected:true});
      if (reconnecting) {
        const {state,activeId,loading}=get();
        void get().loadModels().catch(()=>{});
        if(state?.sessions.some(r=>r.id===activeId)&&!loading)void get().refresh().catch(get().fail);
        reconnecting=false;
      }
    };
    source.onmessage = message => { if (events !== source) return; try { get().receive(JSON.parse(message.data)); } catch (error) { get().fail(error); } };
    source.onerror = () => { if (events === source) {reconnecting=true;set({ connected: false });} };
  };
  if (typeof window !== "undefined") window.addEventListener("popstate", navigate);
  listeners.add(open); open();
  return () => { if (typeof window !== "undefined") window.removeEventListener("popstate", navigate); listeners.delete(open); events?.close(); events = undefined; };
}
