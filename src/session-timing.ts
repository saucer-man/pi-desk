import { AsyncLocalStorage } from "node:async_hooks";
import { findPackageJSON } from "node:module";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DefaultPackageManager, ExtensionRunner, getPackageDir, type DefaultResourceLoader } from "@earendil-works/pi-coding-agent";

import type { LoadTiming, McpStatus } from "./types.ts";
import { safeError } from "./storage.ts";
import type { McpServerConnection } from "../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";

export interface SessionDiagnostics {
  timings:LoadTiming[];
  servers:Map<string,{connection:McpServerConnection;status:McpStatus}>;
  changed:()=>void;
}
interface TimingContext { sessionId: string; traceId: number; server?: string; capture?:SessionDiagnostics }
const context = new AsyncLocalStorage<TimingContext>();
const enabled = process.env.PI_DESK_SESSION_TIMING === "1";
let serial = 0;

export function traceSessionLoad<T>(sessionId: string, run: () => T,capture?:SessionDiagnostics): T {
  if (!capture && (!enabled || context.getStore()?.sessionId === sessionId)) return run();
  return context.run({ sessionId, traceId: ++serial, capture }, run);
}

export function measureSessionLoad<T>(phase: string, run: () => T, detail?: Record<string, string>): T {
  const active = context.getStore();
  if (!active) return run();
  const spanId = ++serial;
  const started = performance.now();
  const {capture,...fields}=active;
  const log = (event: string) => enabled && console.error("[session-timing] " + JSON.stringify({
    at: new Date().toISOString(), ...fields, ...detail, spanId, phase, event,
    elapsedMs: Math.round(performance.now() - started),
  }));
  log("start");
  const timer = enabled ? setInterval(() => log("pending"), 5000).unref() : undefined;
  const finish = (event: string) => {
    clearInterval(timer); log(event);
    if(capture && (detail?.plugin || ["runtime.load","history.open","resources.reload","plugins.discover","plugins.bind","models.load","sdk.create"].includes(phase)))
      capture.timings.push({phase,plugin:detail?.plugin,ms:Math.round(performance.now()-started)});
  };
  try {
    const result = run();
    if (result instanceof Promise) {
      void result.then(() => finish("end"), () => finish("error"));
    } else finish("end");
    return result;
  } catch (error) {
    finish("error");
    throw error;
  }
}

type SdkMethod = (this: object, ...args: unknown[]) => unknown;
function instrument(target: object, name: string, around: (self: object, args: unknown[], next: () => unknown) => unknown, scoped=true) {
  const methods = target as Record<string, SdkMethod>;
  const original = methods[name];
  if (typeof original !== "function") return;
  methods[name] = function (...args) {
    const next = () => original.apply(this, args);
    return !scoped||context.getStore() ? around(this, args, next) : next();
  };
}

function pluginName(path:string) {
  const file=basename(path);
  return /^index\.[cm]?[jt]s$/.test(file)?`${basename(dirname(path))}/${file}`:file;
}

// Keep the SDK's serial order (files before builtins) and its shared extension runtime.
export function timeExtensionLoads(loader:DefaultResourceLoader) {
  const load=loader["loadExtensionPaths"].bind(loader);
  loader["loadExtensionPaths"]=async (paths:string[],runtime?:ReturnType<DefaultResourceLoader["getExtensions"]>["runtime"])=>{
    const result=await load([],runtime);
    for(const path of [...paths].sort((a,b)=>Number(a.startsWith("builtin:"))-Number(b.startsWith("builtin:")))){
      const part=await measureSessionLoad("plugin.load",()=>load([path],result.runtime),{plugin:pluginName(path)});
      result.extensions.push(...part.extensions);
      result.errors.push(...part.errors);
      result.warnings.push(...part.warnings);
    }
    return result;
  };
}

function hookExtensions(runner: object, event: string, next: () => unknown) {
  // Pi SDK 1.4 snapshots the handler arrays synchronously before awaiting a handler.
  const { extensions } = runner as { extensions: { path: string; handlers: Map<string, SdkMethod[]> }[] };
  const restore: (() => void)[] = [];
  for (const { path, handlers } of extensions) {
    const original = handlers.get(event);
    if (!original?.length) continue;
    const plugin = pluginName(path);
    handlers.set(event, original.map(handler => function (...args) {
      return measureSessionLoad(`plugin.${event}`, () => handler.apply(this, args), { plugin });
    }));
    restore.push(() => handlers.set(event, original));
  }
  try { return next(); } finally { restore.forEach(reset => reset()); }
}

export async function installSessionTiming() {
  instrument(DefaultPackageManager.prototype, "resolve", (_self, _args, next) => measureSessionLoad("packages.resolve", next));
  instrument(DefaultPackageManager.prototype, "installParsedSource", (_self, [source], next) => {
    const { type, name } = source as { type: string; name?: string };
    return measureSessionLoad("packages.install", next, {
      sourceType: type, ...(type === "npm" && name && /^[@a-z0-9._/-]+$/i.test(name) ? { package: name } : {}),
    });
  });
  instrument(ExtensionRunner.prototype, "emit", (self, [event], next) => {
    const { type } = event as { type: string };
    return ["session_start", "session_shutdown", "model_select"].includes(type) ? hookExtensions(self, type, next) : next();
  });
  instrument(ExtensionRunner.prototype, "emitResourcesDiscover", (self, _args, next) => hookExtensions(self, "resources_discover", next));

  // Use the same package resolution as Pi SDK, including when npm nests its dependencies.
  const mcpRuntime = pathToFileURL(join(getPackageDir(), "dist/extensions/mcp/runtime.js"));
  const { McpServerConnection } = await import(mcpRuntime.href) as typeof import("../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js");
  // Subsequent disconnects and reconnects can occur outside the session_start async context.
  const owners=new WeakMap<object,SessionDiagnostics>();
  instrument(McpServerConnection.prototype,"changed",(self,_args,next)=>{
    const connection=self as McpServerConnection;
    const capture=owners.get(self)??context.getStore()?.capture;
    if(capture){
      const {name,state,error}=connection,previous=capture.servers.get(name);
      if(!owners.has(self))owners.set(self,capture);
      else if(previous?.connection!==connection)return next();
      if(state==="closed")capture.servers.delete(name);
      else {
        const startedAt=state==="connecting"||!previous?Date.now():previous.status.startedAt;
        const status:McpStatus={name,state,startedAt,tools:connection.tools.length};
        if(state!=="connecting")status.durationMs=previous?.status.durationMs??Date.now()-startedAt;
        if(error&&state!=="connecting")status.error=safeError(error.split(/\r?\n/)[0]).replace(/https?:\/\/\S+/g,"[URL]").slice(0,240);
        capture.servers.set(name,{connection,status});
      }
      capture.changed();
    }
    return next();
  },false);
  if(!enabled)return;
  const mcpPackage = findPackageJSON("@earendil-works/pi-mcp", mcpRuntime);
  if (!mcpPackage) return;
  const client = pathToFileURL(join(dirname(mcpPackage), "dist/index.js"));
  const { McpClient, StdioTransport, StreamableHttpTransport } = await import(client.href) as typeof import("@earendil-works/pi-mcp");
  for (const method of ["open", "connectOnce", "close"]) {
    instrument(McpServerConnection.prototype, method, (self, _args, next) => {
      const active = context.getStore()!;
      return context.run({ ...active, server: (self as { name: string }).name }, () => measureSessionLoad(`mcp.${method}`, next));
    });
  }
  for (const [transport, phase] of [[StdioTransport, "mcp.stdio.start"], [StreamableHttpTransport, "mcp.http.start"]] as const) {
    instrument(transport.prototype, "start", (_self, _args, next) => context.getStore()?.server ? measureSessionLoad(phase, next) : next());
  }
  instrument(McpClient.prototype, "requestInternal", (_self, [method], next) => {
    return context.getStore()?.server && (method === "initialize" || method === "tools/list")
      ? measureSessionLoad(`mcp.${method}`, next)
      : next();
  });
}
