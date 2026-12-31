#!/usr/bin/env node
import { createServer, type IncomingMessage } from "node:http";
import { createHmac, randomBytes, scryptSync } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createReadStream, mkdirSync, watch } from "node:fs";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { isIP, isIPv6, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { resolve, extname, sep, dirname } from "node:path";
import { openExternal } from "./browser.ts";
import {attachTerminals} from "./terminals.ts";
import { Runtime } from "./runtime.ts";
import { api, body, json } from "./api.ts";
import { Mobile, matches } from "./mobile.ts";
import { inside, safeError, sessionRoot } from "./storage.ts";
import { parseArgs } from "node:util";
import { installSessionTiming } from "./session-timing.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { host: { type: "string" }, port: { type: "string" }, secret: { type: "string" }, "no-open": { type: "boolean" }, desktop: { type: "boolean" }, dev: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" } } });
if (values.help || values.version) {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  console.log(values.version ? pkg.version : `Pi Desk\n\nUsage: pi-desk [web] [options]\n\n  --host <ip>         Listen address (default: 127.0.0.1, all IPv4 interfaces: 0.0.0.0)\n  --port <number>     Port (default: 30140)\n  --secret <value>    Login secret (random by default)\n  --no-open           Do not open a browser\n  -h, --help          Show help\n  -v, --version       Show version`);
  process.exit(0);
}
if (positionals.length && (positionals.length !== 1 || positionals[0] !== "web")) throw new Error("仅支持 web 命令，使用 --help 查看用法");
const host = values.host === "localhost" ? "127.0.0.1" : values.host ?? "127.0.0.1";
const desktop = values.desktop && typeof process.send === "function";
if (!isIP(host) || host.includes("%")) throw new Error("--host 需要 IPv4 或不带区域标识的 IPv6 地址");
let port = Number(values.port ?? (process.env.PORT || process.env.PI_DESK_PORT || 30140));
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("无效端口");
const launchSecret = values.secret ?? randomBytes(32).toString("base64url");
if (!launchSecret.trim()) throw new Error("--secret 需要非空口令");
const sessionKey = scryptSync(launchSecret, "pi-desk-session-v1", 32);
await installSessionTiming();
const runtime = new Runtime();
mkdirSync(sessionRoot, { recursive: true });
let syncTimer: ReturnType<typeof setTimeout> | undefined;
const sessionChanges = new Set<string | null>();
const sessionWatcher = watch(sessionRoot, { recursive: true }, (_event, filename) => {
  sessionChanges.add(filename || null);
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    void runtime.discover(sessionChanges).catch(error => runtime.emit({ type: "notice", data: { message: safeError(error) } }));
    sessionChanges.clear();
  }, 300);
});
sessionWatcher.on("error", error => console.error(safeError(error)));
await runtime.discover();
const root = resolve(fileURLToPath(new URL("../frontend/dist/", import.meta.url)));
const dev = values.dev;
// Forward authenticated HMR upgrades from the Desk listener instead of opening a second port.
const hmr = dev ? createServer() : undefined;
const vite = hmr ? await (await import("vite")).createServer({ configLoader: "native", configFile: fileURLToPath(new URL("../frontend/vite.config.ts", import.meta.url)), server: { middlewareMode: true, hmr: { server: hmr } } }) : undefined;
const mime: Record<string,string> = { ".html": "text/html; charset=utf-8", ".htm":"text/html; charset=utf-8", ".js": "text/javascript", ".mjs":"text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff":"font/woff", ".ttf":"font/ttf", ".png": "image/png", ".ico": "image/x-icon", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".gif":"image/gif", ".webp":"image/webp", ".json":"application/json", ".wasm":"application/wasm" };
function authority(address: string) {
  return `${isIPv6(address) ? `[${address}]` : address}${port === 80 ? "" : `:${port}`}`;
}
function requestOrigin(req: IncomingMessage) {
  const remote=mobile.origin(req);
  if(remote!==undefined)return remote;
  const requested = req.headers.host, local = req.socket.localAddress;
  if (local && (requested === authority(local) || ((local === "127.0.0.1" || local === "::1") && requested === authority("localhost")))) return `http://${requested}`;
}
function trusted(req: IncomingMessage, origin: string, navigation = false) {
  return (!req.headers.origin || req.headers.origin === origin) && (req.headers["sec-fetch-site"] !== "cross-site" || navigation);
}
function sessionCookie(origin: string) {
  return createHmac("sha256", sessionKey).update(origin).digest("base64url");
}
function authenticated(req: IncomingMessage, origin: string) {
  const remote=mobile.origin(req)!==undefined;
  const prefix = (remote?mobile.cookie:`pi-desk-${port}`)+"=";
  const cookie = req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith(prefix));
  if(remote)return !!cookie&&mobile.authenticate(req,cookie.slice(prefix.length));
  return matches(cookie?.slice(prefix.length), sessionCookie(origin));
}
const server = createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "no-referrer"); res.setHeader("X-Frame-Options", "DENY"); res.setHeader("Cache-Control", "no-store");
  const origin = requestOrigin(req);
  if (!origin) { json(res, { error: "访问地址未配置" }, 403); return; }
  try {
    const url = new URL(req.url || "/", origin);
    if (url.origin !== origin) { res.writeHead(400).end(); return; }
    const remote=mobile.origin(req)!==undefined;
    const navigation = req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document" && !url.pathname.startsWith("/api/");
    // Sandboxed previews use their own unguessable URL instead of browser cookies.
    const previewRequest = url.pathname.startsWith("/preview/") && ["GET", "HEAD"].includes(req.method || "");
    if (!previewRequest || remote && req.headers.origin!=="null" && req.headers["sec-fetch-site"]!=="cross-site") {
      if (!trusted(req, origin, navigation)) { json(res, { error: "只允许同源访问" }, 403); return; }
      if(remote&&req.method==="POST"&&url.pathname==="/api/login"){
        const {secret,device}=await body(req);
        const name=typeof device==="string"?device:"";
        const auth=sessionCookie(origin+"#"+String(secret));
        const info=mobile.login(secret,name,auth);
        if(!info){json(res,{error:"链接已失效，请重新扫码"},401);return;}
        if(name){
          const age=info.expires?Math.ceil((info.expires-Date.now())/1000):34560000;
          res.setHeader("Set-Cookie",`${mobile.cookie}=${auth}; Path=/; HttpOnly; SameSite=Strict;${origin.startsWith("https:")?" Secure;":""} Max-Age=${age}`);
        }
        json(res,{...info,language:runtime.store.state.preferences.language});return;
      }
      const exchange = !remote && req.method === "GET" && url.pathname === "/" && url.searchParams.has("secret");
      if (exchange && (!req.headers["sec-fetch-dest"] || navigation) && matches(url.searchParams.get("secret"), launchSecret)) {
        url.searchParams.delete("secret");
        res.writeHead(303, {
          Location: "/" + url.search,
          "Set-Cookie": `pi-desk-${port}=${sessionCookie(origin)}; Path=/; HttpOnly; SameSite=Lax`,
        }).end();
        return;
      }
      const loginPage=remote&&req.method==="GET"&&(url.pathname==="/"||/^\/assets\/[\w.-]+$/.test(url.pathname));
      if (!loginPage&&(exchange || !authenticated(req, origin))) { json(res, { error: "访问口令无效或会话已失效，请打开启动时输出的完整链接" }, 401); return; }
    }
    if(url.pathname.startsWith("/preview/")){
      const [, ,token,...parts]=url.pathname.split("/"),file=runtime.htmlPreviews.get(token);if(!file||!["GET","HEAD"].includes(req.method||"")){res.writeHead(404).end();return;}
      const folder=dirname(file),target=await realpath(resolve(folder,decodeURIComponent(parts.join("/"))));
      if(!inside(folder,target)||!mime[extname(target).toLowerCase()]||!(await stat(target)).isFile()){res.writeHead(403).end();return;}
      res.removeHeader("X-Frame-Options");res.setHeader("Access-Control-Allow-Origin","null");res.setHeader("Content-Security-Policy","sandbox allow-scripts; default-src 'self' data: blob: http: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: http: https:; style-src 'self' 'unsafe-inline' http: https:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'");res.setHeader("Cache-Control","no-store");res.setHeader("Content-Type",mime[extname(target).toLowerCase()]);
      if(req.method==="HEAD")res.end();else await pipeline(createReadStream(target),res);
      return;
    }
    if (url.pathname==="/api/mobile" && (req.method==="GET"||req.method==="POST")) {
      if(req.method==="POST")await mobile.update(await body(req));
      const localSettings=!remote&&url.searchParams.has("settings")&&["127.0.0.1","::1"].includes(req.socket.remoteAddress||"");
      json(res,mobile.status(localSettings));return;
    }
    if (url.pathname.startsWith("/api/")) { await api(runtime, req, res, url,remote); return; }
    if (vite&&!remote) { vite.middlewares(req, res); return; }
    if (!["GET", "HEAD"].includes(req.method || "")) { res.writeHead(405).end(); return; }
    const path = resolve(root, "." + decodeURIComponent(url.pathname));
    if (path !== root && !path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    const target = extname(path) ? path : resolve(root, "index.html");
    res.setHeader("Content-Security-Policy", `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ${origin.replace(/^http/, "ws")}; frame-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`);
    res.setHeader("Content-Type", mime[extname(target)] || "application/octet-stream");
    if(remote&&url.pathname.startsWith("/assets/")){
      res.setHeader("Cache-Control","private, max-age=31536000, immutable");
      if(/\bgzip\b/.test(req.headers["accept-encoding"]||"")&&/\.(js|css|svg)$/.test(target)){
        res.setHeader("Content-Encoding","gzip");res.setHeader("Vary","Accept-Encoding");
        await pipeline(createReadStream(target),createGzip(),res);return;
      }
    }
    res.end(await readFile(target));
  } catch (error) { if (!res.headersSent) json(res, { error: safeError(error) }, 400); else res.end(); }
});
const mobile = new Mobile(server);
const closeTerminals = attachTerminals(server, runtime, req => {
  const origin = requestOrigin(req);
  return Boolean(origin && trusted(req, origin) && authenticated(req, origin));
}, hmr);
server.listen({ port, host, ipv6Only: isIPv6(host) }, () => {
  const bound = server.address() as AddressInfo;
  port = bound.port;
  runtime.resumeGoals();
  mobile.start();
  if (desktop) {
    const origin = "http://" + authority(bound.address);
    if (process.connected) process.send?.({ origin, cookie: sessionCookie(origin) });
    return;
  }
  const wildcard = bound.address === "0.0.0.0" || bound.address === "::";
  const loginUrl = (address: string) => `http://${authority(address)}/?secret=${encodeURIComponent(launchSecret)}`;
  const url = loginUrl(wildcard ? (bound.family === "IPv4" ? "127.0.0.1" : "::1") : bound.address);
  console.log(`Pi Desk ${url}`);
  if (wildcard) {
    for (const iface of Object.values(networkInterfaces()).flat()) {
      if (iface && !iface.internal && iface.family === bound.family && !("scopeid" in iface && iface.scopeid)) console.log(`Pi Desk (LAN) ${loginUrl(iface.address)}`);
    }
  }
  if (!values["no-open"]) void openExternal(url).catch(error=>console.error(safeError(error)));
});
server.on("error", error => { console.error(safeError(error)); process.exitCode = 1; if (desktop) stopDesktop(); else void shutdown(); });
let shutdownTask: Promise<void> | undefined;
function shutdown() {
  return shutdownTask ??= (async () => {
    sessionWatcher.close();
    clearTimeout(syncTimer);
    closeTerminals();
    mobile.close();
    await runtime.shutdown();
    await vite?.close();
    server.close();
    server.closeAllConnections();
  })();
}
function stopDesktop() {
  void shutdown().then(() => process.exit(process.exitCode ?? 0), error => { console.error(safeError(error)); process.exit(1); });
}
if (desktop) {
  process.on("message", message => { if (message === "shutdown") stopDesktop(); });
  process.once("disconnect", stopDesktop);
  if (!process.connected) stopDesktop();
}
process.on("SIGINT", () => void shutdown()); process.on("SIGTERM", () => void shutdown());
