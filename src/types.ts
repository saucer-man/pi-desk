export type Mode = string;
export type ResourceSelection = string[] | null;
export interface AgentMode {
  id: Mode;
  name: string;
  skills: ResourceSelection;
  plugins: ResourceSelection;
  mcp: ResourceSelection;
}

const builtinModes: AgentMode[] = [
  { id: "standard", name: "默认模式", skills: null, plugins: null, mcp: null },
  { id: "minimal", name: "极简模式", skills: [], plugins: [], mcp: [] },
];
export function agentModes(saved: readonly AgentMode[] = []) {
  return [...builtinModes.map(mode => saved.find(item => item.id === mode.id) ?? mode),
    ...saved.filter(mode => mode.id !== "standard" && mode.id !== "minimal")];
}
export function modeIncludes(selection: ResourceSelection, id: string) {
  return selection === null || selection.includes(id);
}
export interface ConversationRole { id: string; name: string; prompt: string }
export interface ModeResource { id: string; name: string; source: string; enabled: boolean }
export interface ModeCatalog {
  skills: ModeResource[];
  plugins: ModeResource[];
  mcp: ModeResource[];
  mcpEnabled: boolean;
  errors: string[];
}
export interface PluginSummary { id:string;name:string;type:string;path:string;description:string;source:string;scope?:"user"|"project"|"temporary";enabled:boolean }
export interface McpSummary { name:string;scope:"global"|"project";source:string;description:string;enabled:boolean;overridden:boolean }
export interface McpCatalog { paths:{global:string;project:string};servers:McpSummary[];errors:string[] }
export interface McpDefinition { name:string;scope:"global"|"project";source:string;definition:Record<string,unknown>;revision:string }
export interface McpDebugResult { state:string;error?:string;durationMs:number;serverInfo?:{name:string;version:string};instructions?:string;tools:{name:string;description?:string;inputSchema:unknown}[] }
export type Status = "idle" | "running" | "paused" | "error";
export const mobileMinutes=[10,60,1440,10080,43200,0];
export interface MobileStatus {
  enabled:boolean; address:string; lan:string; interfaces:string[]; minutes:number; savedKey:boolean;
  key?:string; verifying:boolean; log:{time:number;message:string;error?:boolean}[];
  connected:boolean; error?:string; link?:string; expires?:number; fingerprint?:string;
  devices:{id:string;name:string;expires:number;lastSeen?:number;online:boolean}[];
}
export interface Workspace { id: string; name: string; path: string; trusted: boolean; hidden?:boolean; pinned?:boolean; archived?:boolean; agent?: { mode?:Mode; roleId?:string; model?:string; thinking?:string; instructions?:string }; remote?: {target:string;port?:number;identity?:string;configFingerprint?:string;hostFingerprint?:string;hostFingerprints?:string[];workspaceId?:string;connected?:boolean;error?:string;execution?:"local-sdk";historyImported?:boolean} }
export const maxRequestBytes = 32 * 1024 * 1024;
export interface DraftFile { offset: number; path: string }
export interface DraftImage { type: "image"; id: string; name: string; mimeType: string; cacheKey?: string; data?: string; missing?: boolean }
export interface BrowserCapture { url: string; selector: string; image: string }
export interface PendingPrompt { id: string; text: string; files?: DraftFile[]; images: DraftImage[]; behavior: "steer" | "followUp"; paused: boolean; queuedText?: string }
export type RunOutcome = "completed" | "truncated" | "cancelled" | "failed" | "interrupted";
export interface Submission { id: string; state: "claimed" | "accepted" }
export interface SessionRecord {
  id: string; title: string; workspaceId: string; cwd: string; mode: Mode;
  status: Status; outcome?: RunOutcome; sessionPath?: string; listingVersion?: string; parentId?: string; depth: number;
  createdAt: string; updatedAt: string; draft: string; archived?: boolean; pinned?: boolean;
  draftVersion?: number; draftFiles?: DraftFile[]; draftImages?: DraftImage[]; pending?: PendingPrompt[]; unread?: boolean; scheduledTaskId?: string;
  error?: string; readOnly?: boolean; model?: string; thinking?: string; instructions?: string; roleId?: string;
  remoteHistory?: {sourcePath:string;sha256:string;importedAt:string};
  modelRequests?: number; modelRequestsEstimated?: boolean;
  recentSubmissions?: Submission[];
  autoResumeGoal?: { id: string; attempted?: string };
  resuming?: boolean;
  longGoal?: { id: string; deadline: number; maxTurns: number; retryAt?: number };
  approvals?: UiRequest[];
  retryId?: string;
  provisionalTitleId?: string;
  delegation?: { mode: "single" | "parallel" | "chain"; index: number; total: number };
  userTurns?: number; lastStats?: Stats; lastRun?: RunMetrics;
  parentToolCallId?: string;
  worktree?: { root: string; path?: string; branch: string; baseHead: string; baseBranch: string; commit?: string; integrationBase?: string; integratedCommit?: string; integrated?: boolean };
}
export interface Content { type: string; text?: string; thinking?: string; name?: string; id?: string; arguments?: unknown; data?: string; mimeType?: string }
export interface ChatMessage { model?: string; provider?: string; entryId?: string; completedAt?: number; contextExcluded?: boolean; manuallyExcluded?: boolean; details?: { diff?: string }; role: string; content: string | Content[]; summary?: string; tokensBefore?: number; estimatedTokensAfter?: number; timestamp?: number; durationMs?: number; toolCallId?: string; toolName?: string; isError?: boolean; errorMessage?: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number } }
export interface TraceEntry { id: string; sessionId: string; runId: string; type: string; label: string; at: string; durationMs?: number; data?: unknown }
export interface RunMetrics { startedAt?: string; endedAt?: string; durationMs?: number; firstTokenMs?: number; tokensPerSecond?: number }
export interface Stats {
  userMessages: number; assistantMessages: number; modelRequests: number; modelRequestsEstimated?: boolean; toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  performance?: { modelMs?: number; toolMs?: number; firstTokenMs?: number; lastFirstTokenMs?: number; tokensPerSecond?: number; timedResponses: number };
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null; breakdown?: { system: number; tools: number; messages: number } };
}
export interface ExecutionState { streaming?: { timestamp: number; thinkingIndex?: number }; runningTools: string[]; retry?: TraceEntry }
export interface SlashCommandInfo { name: string; description?: string }
export interface LoadTiming { phase:string; ms:number; plugin?:string }
export interface McpStatus { name:string; state:"connecting"|"connected"|"failed"|"needs-auth"|"disconnected"; startedAt:number; durationMs?:number; tools:number; error?:string; waitingSince?:number }
export function canResumeGoal(lines?: string[], input?: ChatMessage["content"], goalId?: string) {
  if (!/^status:(paused|blocked|usage_limited|budget_limited)$/.test(lines?.[1] ?? "")) return false;
  // A previously paused goal may coexist with a later, unrelated task.
  const marker = "<!-- pi-desk-goal:" + (goalId ? goalId + ":" : "");
  return input===undefined || (typeof input==="string" ? input.includes(marker) : input.some(p=>p.text?.includes(marker)));
}
export interface SessionSnapshot {
  interruptedTools?: { name: string; detail: string; safe: boolean }[];
  timings?: LoadTiming[]; mcp?: McpStatus[];
  transcript?: { version: string; length: number };
  record: SessionRecord; messages: ChatMessage[]; stats: Stats; metrics: RunMetrics; execution?: ExecutionState;
  tools: string[]; resources: { skills: { name: string; description: string }[]; extensions: string[]; pendingTools?: string[]; prompts: { name: string; description: string }[]; commands: SlashCommandInfo[] };
  model?: string; thinking: string; queue: { steering: readonly string[]; followUp: readonly string[] };
  widgets: Record<string, string[]>;
  aggregate: Stats & { sessions: number };
  thinkingLevels: string[]; systemPrompt: string;
}
export type SessionConfiguration = Pick<SessionSnapshot, "model" | "thinking" | "thinkingLevels"> & Partial<Pick<SessionSnapshot, "systemPrompt" | "tools" | "stats">>;
export interface ModelInfo { id: string; provider: string; name: string; sdkMatch?:string; contextWindow: number; reasoning: boolean; thinkingLevels: string[]; thinking: string }
export interface ModelProbeLog { at:string; kind:"info"|"request"|"response"|"output"|"result"|"error"; data:unknown }
export interface OAuthState { provider: string; url?: string; message?: string; userCode?: string; status: "waiting" | "complete" | "error" | "cancelled" }
export interface UiRequest { id: string; sessionId?: string; type: string; title: string; message?: string; options?: string[]; url?: string; oauth?: { provider: string; kind: string; placeholder?: string; labels?: string[] } }
export interface ScheduledTask { id:string;name:string;prompt:string;workspaceId:string;model:string;thinking?:string;mode:Mode;frequency:"once"|"daily"|"weekly";time?:string;weekday?:number;runAt?:string;enabled:boolean;nextRunAt?:string;lastRunAt?:string;lastSessionId?:string;lastStatus?:"running"|"idle"|"paused"|"error"|"skipped"|"truncated";lastError?:string;lastSlot?:string;missedSlot?:string;createdAt:string;updatedAt:string }
export interface ProxyConfig { global?: string; providers?:Record<string,string|null> }
export interface State { sshLegacyImported?:boolean; schedules?: ScheduledTask[]; version: 1; workspaces: Workspace[]; sessions: SessionRecord[]; preferences: { lastWorkspaceDirectory?: string; language?: "zh-CN" | "en"; windowsNotifications?: boolean; theme: "light" | "dark" | "system"; maxRetries?: number; disabledSkills?: string[]; pluginOverrides?:Record<string,boolean>; proxy?: ProxyConfig; modelSelection?:Record<string,string[]>; roles?: ConversationRole[]; defaultRoleId?: string; modes?: AgentMode[]; defaultModeId?: Mode }; migratedFrom?: string }
export interface ServerEvent { type: string; sessionId?: string; data?: unknown }

export interface ManagedModel { id: string; name?: string; contextWindow?: number; maxTokens?: number; reasoning?: boolean; input?: string[]; compaction?: Record<string, number>; [key: string]: any }
export interface ManagedProvider { id: string; baseUrl?: string; api?: string; hasApiKey?: boolean; models: ManagedModel[]; [key: string]: any }
export interface ModelConfig { path: string; providers: ManagedProvider[] }
