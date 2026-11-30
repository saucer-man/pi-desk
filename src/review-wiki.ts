import { createHash, randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { link, lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import nativePaths, { dirname, join, posix } from "node:path";
import { createReadTool, createLsTool, createFindTool, createGrepTool, defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Runtime } from "./runtime.ts";
import type { SessionRecord, Workspace } from "./types.ts";
import { reviewRoleId, serial } from "./storage.ts";
import { remoteTools } from "./remote-tools.ts";

type Intent = NonNullable<SessionRecord["reviewIntent"]>;
const casePattern = "^S-[0-9]{1,12}$";
const recordPattern = "^[AFCIV]-[0-9]{1,12}$";
export const intentSchema = Type.Object({ caseId: Type.String({ pattern: casePattern }), intentId: Type.String({ pattern: "^I-[0-9]{1,12}$" }) });

export function reviewKey(runtime: Runtime, record: SessionRecord, caseId: string, intentId?: string) {
  const w = runtime.store.state.workspaces.find(w => w.id === record.workspaceId)!;
  const root = !w.remote && process.platform === "win32" ? w.path.toLowerCase() : w.path;
  return JSON.stringify(["wiki", w.remote?.target, w.remote?.port, root, caseId, intentId]);
}

// A fork keeps its checkout for source material. Wiki paths and receipts always refer to the workspace's shared Wiki.
export function reviewReaders(runtime: Runtime, w: Workspace, record: SessionRecord, anchor: string, remote?: ToolDefinition[]): ToolDefinition[] {
  if (record.cwd === w.path) return remote ?? [];
  const checkout = remote ?? [createReadTool(record.cwd), createLsTool(record.cwd), createFindTool(record.cwd), createGrepTool(record.cwd)] as ToolDefinition[];
  const workspaceTools = w.remote ? remoteTools(runtime, w, { ...record, cwd: w.path }, anchor, () => []).tools : checkout;
  const paths = w.remote ? posix : nativePaths;
  return checkout.filter(tool => ["read","ls","find","grep"].includes(tool.name)).map(tool => {
    const shared = workspaceTools.find(other => other.name === tool.name)!;
    return { ...tool, execute(id, params, signal, onUpdate, ctx) {
      if (params && typeof params === "object" && "path" in params && typeof params.path === "string") {
        for (const root of [w.path, record.cwd]) {
          const rel = paths.relative(root, paths.resolve(root, params.path));
          if (rel === "llm-wiki" || rel.startsWith("llm-wiki" + paths.sep)) return shared.execute(id, { ...params, path: paths.join(w.path, rel) }, signal, onUpdate, ctx);
        }
      }
      return tool.execute(id, params, signal, onUpdate, ctx);
    } };
  });
}

function recordPath(caseId: string, id: string, report = false) {
  if (!new RegExp(casePattern).test(caseId) || !new RegExp(recordPattern).test(id) || report && !id.startsWith("I-")) throw Error("事项或记录编号无效");
  return posix.join("llm-wiki/安全审阅", caseId, report ? "回报" : "", id + ".md");
}

export function reviewIntentPath(intent: Intent) {
  if (!intent.intentId.startsWith("I-")) throw Error("意图编号无效");
  return recordPath(intent.caseId, intent.intentId);
}

// All paths are derived from validated IDs. Publish complete, immutable files so concurrent
// writers can retry without overwriting another session's evidence.
async function wikiFile(runtime: Runtime, record: SessionRecord, path: string, body?: string, withExcerpt = false) {
  const workspace = runtime.store.state.workspaces.find(w => w.id === record.workspaceId)!;
  const invalid = () => Error("Wiki 记录为空或不是有效的 UTF-8 文本，请检查原文件：" + path);
  if (body !== undefined && (!body.trim() || body.includes("\0"))) throw invalid();
  const bytes = body === undefined ? undefined : Buffer.from(body);
  let saved: Buffer;
  if (workspace.remote) {
    if (bytes) {
      await runtime.remote.operation(workspace, "file.mkdir", { path: posix.dirname(path) });
      try { await runtime.remote.operation(workspace, "file.write", { path, expectedAbsent: true }, { blob: bytes }); }
      catch (error) { if (!String(error).includes("REMOTE_FILE_CONFLICT")) throw error; }
    }
    saved = await runtime.remote.content(workspace, path);
  } else {
    let dir = workspace.path;
    for (const part of posix.dirname(path).split("/")) {
      dir = join(dir, part);
      if (bytes) await mkdir(dir).catch(error => { if (error.code !== "EEXIST") throw error; });
      if (!(await lstat(dir)).isDirectory()) throw Error("Wiki 目录必须为项目内的普通目录");
    }
    const file = join(workspace.path, path);
    if (bytes) {
      const temp = join(dirname(file), "." + randomUUID() + ".tmp");
      try {
        await writeFile(temp, bytes, { flag: "wx" });
        await link(temp, file).catch(error => { if (error.code !== "EEXIST") throw error; });
      } finally { await unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; }); }
    }
    if (!(await lstat(file)).isFile()) throw Error("Wiki 记录必须为普通文件");
    saved = await readFile(file);
  }
  const text = saved.toString("utf8").trim();
  if (!isUtf8(saved) || saved.includes(0) || !text) throw invalid();
  if (bytes && !saved.equals(bytes)) throw Error("Wiki 编号冲突，已保留原文：" + path);
  const excerpt = withExcerpt ? text.match(/^.{1,320}/su)![0] : "";
  return {
    path, ...(record.cwd !== workspace.path && { absolutePath: (workspace.remote ? posix.join : join)(workspace.path, path) }),
    bytes: saved.length, sha256: createHash("sha256").update(saved).digest("hex"),
    ...(withExcerpt && { excerpt: excerpt.length === text.length ? excerpt : excerpt + "…" }),
  };
}

export async function reviewReport(runtime: Runtime, record: SessionRecord, intent: Intent) {
  await wikiFile(runtime, record, reviewIntentPath(intent));
  const path = recordPath(intent.caseId, intent.intentId, true);
  try { return await wikiFile(runtime, record, path, undefined, true); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !String(error).includes("REMOTE_FILE_NOT_FOUND")) throw error; }
}

const requiredText = Type.String({ minLength: 1, pattern: "\\S" });
const receipt = (value: Awaited<ReturnType<typeof wikiFile>>) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value });
export function wikiTool(runtime: Runtime, record: SessionRecord) {
  const intent = record.reviewIntent;
  if (intent) return defineTool({
    name: "wiki_submit", label: "提交意图回报", description: "Save the complete report in the assigned intent's Wiki file. Identical retries are safe. Returns a verified receipt.",
    parameters: Type.Object({ report: requiredText }),
    execute: (_id, { report }) => serial(reviewKey(runtime, record, intent.caseId), async () => {
      if (record.roleId !== reviewRoleId) throw Error("材料审阅角色已变更");
      await wikiFile(runtime, record, reviewIntentPath(intent));
      return receipt(await wikiFile(runtime, record, recordPath(intent.caseId, intent.intentId, true), report));
    }),
  });
  return defineTool({
    name: "wiki_record", label: "登记 Wiki 对象", description: "Create one immutable record. IDs start with A (asset), F (fact), C (conclusion), I (intent) or V (finding). References must already exist in this case. A/F require source, I requires source and acceptance, C references F, I references C, V references A and C.",
    parameters: Type.Object({ caseId: Type.String({ pattern: casePattern }), id: Type.String({ pattern: recordPattern }), body: requiredText, scope: requiredText,
      refs: Type.Array(Type.String({ pattern: recordPattern })), source: Type.Optional(requiredText), acceptance: Type.Optional(requiredText) }),
    execute: (_id, { caseId, id, body, scope, refs, source, acceptance }) => serial(reviewKey(runtime, record, caseId), async () => {
      if (record.roleId !== reviewRoleId || record.parentId || record.readOnly) throw Error("仅材料审阅主会话可以登记对象");
      const path = recordPath(caseId, id), kind = id[0];
      if (["A", "F", "I"].includes(kind) && !source || kind === "I" && !acceptance) throw Error("缺少来源、指定材料或验收条件");
      const required = kind === "C" ? ["F"] : kind === "I" ? ["C"] : kind === "V" ? ["A", "C"] : [];
      if (required.some(prefix => !refs.some(ref => ref.startsWith(prefix + "-"))) || refs.includes(id)) throw Error("记录的前置引用无效或不完整");
      for (const ref of new Set(refs)) await wikiFile(runtime, record, recordPath(caseId, ref));
      const contents = [`# ${id}`, body, "适用范围：" + scope, source && "材料：" + source, acceptance && "验收条件：" + acceptance, refs.length && "引用：" + [...new Set(refs)].sort().join("、")].filter(Boolean).join("\n\n") + "\n";
      return receipt(await wikiFile(runtime, record, path, contents));
    }),
  });
}
