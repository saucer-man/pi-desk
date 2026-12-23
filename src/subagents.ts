import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import nativePaths, { join, posix } from "node:path";
import {quote} from "./remote.ts";
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { deskDir, safeError, serial } from "./storage.ts";
import type { Runtime } from "./runtime.ts";
import { agentModes, modeIncludes, type SessionRecord } from "./types.ts";

const exec = promisify(execFile);
export async function git(cwd: string, args: string[], signal?: AbortSignal) { return (await exec("git", ["-C", cwd, ...args], { windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024 })).stdout.trim(); }

interface Task { role?: string; roleId?: string; task: string; access?: "read" | "write"; mode?: string; model?: string }
interface Input { mode?: "single" | "parallel" | "chain"; tasks?: Task[]; task?: string; role?: string; roleId?: string; access?: "read" | "write"; action?: "run" | "integrate" | "list_roles" | "list_modes"; id?: string }

function gitFor(runtime: Runtime, workspaceId: string) {
  const workspace = runtime.remote.workspaceFor(workspaceId);
  return (cwd: string, args: string[], signal?: AbortSignal) => workspace ? runtime.remote.git(workspace, cwd, args, signal) : git(cwd, args, signal);
}

export function cleanupWorktree(runtime: Runtime, child: SessionRecord, deleting: Set<string>) {
  return serial("git:" + child.workspaceId, () => removeCleanWorktree(runtime, child, deleting));
}
async function removeCleanWorktree(runtime: Runtime, child: SessionRecord, deleting: Set<string>) {
  const tree = child.worktree;
  if (!tree) return;
  const path = tree.path ?? child.cwd;
  if (!tree.integrated) return path;
  const remote = runtime.remote.workspaceFor(child.workspaceId);
  if (remote && !remote.remote?.connected) return path;
  const paths = remote ? posix : nativePaths;
  const expected = remote ? await runtime.remote.worktreePath(remote, child.id) : join(deskDir, "worktrees", child.id);
  if (paths.resolve(path) !== paths.resolve(expected) || tree.branch !== "pi-desk/" + child.id) return path;
  const usesTree = (cwd: string) => {
    const rel = paths.relative(path, cwd);
    return rel !== ".." && !rel.startsWith(".." + paths.sep) && !paths.isAbsolute(rel);
  };
  const sameHost = runtime.store.state.workspaces.filter(w => w.remote?.target === remote?.remote?.target && w.remote?.port === remote?.remote?.port);
  if (sameHost.some(w => usesTree(w.path)) || runtime.store.state.sessions.some(r => !deleting.has(r.id) && sameHost.some(w => w.id === r.workspaceId) && usesTree(r.cwd))) return path;
  const runGit = gitFor(runtime, child.workspaceId);
  const commit = tree.commit ?? tree.baseHead;
  const listing = await runGit(tree.root, ["worktree", "list", "--porcelain", "-z"]);
  const entries = listing.split("\0\0");
  const entry = entries.find(item => item.split("\0").some(line => line.startsWith("worktree ") && paths.resolve(line.slice(9)) === paths.resolve(path)));
  if (entries.some(item => item !== entry && item.split("\0").includes("branch refs/heads/" + tree.branch))) return path;
  if (entry) {
    if (!entry.split("\0").includes("branch refs/heads/" + tree.branch) || await runGit(path, ["rev-parse", "HEAD"]) !== commit || await runGit(path, ["status", "--porcelain", "--ignored"])) return path;
    await runGit(tree.root, ["worktree", "remove", path]);
  }
  const ref = "refs/heads/" + tree.branch;
  const tip = await runGit(tree.root, ["for-each-ref", "--format=%(objectname)", ref]);
  if (tip && tip !== commit) return path;
  if (tip) await runGit(tree.root, ["update-ref", "-d", ref, commit]);
}

async function integrate(runtime: Runtime, parent: SessionRecord, id: string) {
  return serial("git:" + parent.workspaceId, () => applyWorktree(runtime, parent, id));
}
async function applyWorktree(runtime: Runtime, parent: SessionRecord, id: string) {
  const child = runtime.store.record(id);
  if (child.parentId !== parent.id || !child.worktree) throw new Error("只能整合当前会话的直接写入子任务");
  if (child.status === "idle" && !child.outcome && child.sessionPath) await runtime.get(child.id);
  if (child.status !== "idle" || child.outcome !== "completed") throw new Error("子任务尚未成功完成");
  const tree = child.worktree;
  const origin = parent.cwd;
  const runGit = gitFor(runtime, parent.workspaceId);
  const targetHead = await runGit(origin, ["rev-parse", "HEAD"]);
  const branch = await runGit(origin, ["branch", "--show-current"]);
  if (branch !== tree.baseBranch) throw new Error("主工作区分支已改变，请手动检查子任务变更再整合");
  const checkpoint = tree.integrationBase ?? tree.baseHead;
  for (const base of new Set([checkpoint, tree.baseHead])) {
    await runGit(origin, ["merge-base", "--is-ancestor", base, targetHead]).catch(() => { throw Error("主工作区已偏离整合基线，请检查目标版本"); });
  }
  if (!branch && targetHead !== checkpoint) {
    // A successful pick can advance detached HEAD just before its state is persisted.
    const lastMessage = await runGit(origin, ["log", "-1", "--format=%B"]);
    if (!tree.commit || !lastMessage.endsWith(`(cherry picked from commit ${tree.commit})`)) throw Error("主工作区的 detached HEAD 已改变，请检查目标版本");
  }
  const sourceBase = tree.integratedCommit ?? (tree.integrated ? tree.commit : undefined) ?? tree.baseHead;
  const sourceHead = await runGit(child.cwd, ["rev-parse", "HEAD"]);
  const dirty = await runGit(child.cwd, ["status", "--porcelain"]);
  if (tree.integrated && sourceHead === sourceBase && !dirty) return { id, result: "已整合" };
  if (await runGit(origin, ["status", "--porcelain"])) throw new Error("主工作区有未提交修改。请先整理变更，子任务 worktree 已保留。");
  for (const ref of ["CHERRY_PICK_HEAD", "MERGE_HEAD", "REVERT_HEAD", "REBASE_HEAD", "sequencer/head"]) if (await runGit(origin, ["rev-parse", "--verify", ref]).then(() => true, () => false)) throw new Error("主工作区已有未结束的 Git 操作，请先完成该操作");
  await runGit(child.cwd, ["merge-base", "--is-ancestor", sourceBase, sourceHead]).catch(() => { throw Error("子任务历史已改变，请检查上次整合的提交"); });
  if (dirty) {
    await runGit(child.cwd, ["add", "--all"]);
    await runGit(child.cwd, ["-c", "user.name=Pi Desk", "-c", "user.email=pi-desk@localhost", "commit", "-m", `Subagent: ${child.title.slice(0, 100)}`]);
  }
  const commit = dirty ? await runGit(child.cwd, ["rev-parse", "HEAD"]) : sourceHead;
  const sourceRange = `${sourceBase}..${commit}`;
  const history = (await runGit(child.cwd, ["rev-list", "--reverse", "--parents", sourceRange])).split(/\r?\n/).filter(Boolean).map(line => line.split(" "));
  if (history.some(entry => entry.length > 2)) throw Error("子任务包含合并提交，请手动整合；主工作区尚未修改");
  const commits = history.map(([sha]) => sha);
  const integrationBase = tree.integrated ? targetHead : tree.integrationBase ?? targetHead;
  const messages = integrationBase === targetHead ? "" : await runGit(origin, ["log", "--format=%B", integrationBase + ".." + targetHead]);
  const applied = new Set([...messages.matchAll(/^\(cherry picked from commit ([a-f0-9]+)\)\r?$/gm)].map(match => match[1]));
  const remaining = commits.filter(sha => !applied.has(sha));
  const attempt = { ...tree, commit, integrationBase, integratedCommit: sourceBase, integrated: false };
  child.worktree = attempt;
  try { runtime.changed(child); } catch (error) { child.worktree = tree; throw error; }
  try { if (remaining.length) await runGit(origin, ["cherry-pick", "-x", ...(remaining.length === commits.length ? [sourceRange] : remaining)]); }
  catch (error) {
    const stoppedAt = await runGit(origin, ["rev-parse", "--verify", "CHERRY_PICK_HEAD"]).catch(() => "");
    const sequenceBase = await runGit(origin, ["rev-parse", "--verify", "sequencer/head"]).catch(() => "");
    if (remaining.includes(stoppedAt) || sequenceBase === targetHead) await runGit(origin, ["cherry-pick", "--abort"]);
    throw new Error(`整合发生冲突，worktree 和提交 ${commit} 已保留。${safeError(error)}`);
  }
  const landed = remaining.length ? await runGit(origin, ["rev-parse", "HEAD"]) : targetHead;
  child.worktree = { ...attempt, integrated: true, integratedCommit: commit, integrationBase: landed };
  try { runtime.changed(child); } catch (error) { child.worktree = attempt; throw error; }
  runtime.trace(parent.id, "subagent_integrated", "子任务变更已整合", { id, commit });
  return { id, commit, result: commits.length ? "变更已整合" : "子任务没有文件变更" };
}

export async function retrySubagent(runtime: Runtime, child: SessionRecord, verified=false) {
  if (!child.parentId || child.retryId || child.resuming || !["failed","truncated","interrupted"].includes(child.outcome??"")) throw Error("当前子任务无法重试");
  const parent=runtime.store.record(child.parentId);
  if (parent.archived || child.archived || parent.status==="running" || runtime.delegations.has(parent.id)) throw Error("请先恢复会话并等待任务结束");
  if (!child.readOnly && !verified) throw Error("请先核对中断操作的执行结果");
  child.resuming=true;
  try {
    const content=(await runtime.snapshot(child.id)).messages.find(m=>m.role==="user")?.content;
    const task=typeof content==="string"?content:content?.filter(p=>p.type==="text").map(p=>p.text).join("\n");
    if (!task || task.startsWith("/")) throw Error("缺少可重试的原始任务");
    await delegate(runtime,parent,{tasks:[{task,roleId:child.roleId??"default",mode:child.mode,model:child.model,access:child.readOnly?"read":"write"}]},undefined,child.parentToolCallId,child);
    return {id:child.retryId};
  } finally {
    delete child.resuming;runtime.changed(child);
  }
}

export async function delegate(runtime: Runtime, parent: SessionRecord, input: Input, signal?: AbortSignal, toolCallId?:string, retry?:SessionRecord) {
  const controller = new AbortController();
  const group = runtime.delegations.get(parent.id) ?? new Set<AbortController>();
  runtime.delegations.set(parent.id, group);
  group.add(controller);
  try {
    return await runDelegation(runtime, parent, input, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal, toolCallId, retry);
  } finally {
    group.delete(controller);
    if (!group.size) runtime.delegations.delete(parent.id);
  }
}

async function runDelegation(runtime: Runtime, parent: SessionRecord, input: Input, signal: AbortSignal, toolCallId?: string, retry?:SessionRecord) {
  const live = await runtime.get(parent.id);
  signal.throwIfAborted();
  if (!live.session.getAllTools().some(tool => tool.name === "subagent")) {
    const mode = runtime.resolveMode(parent.mode);
    if (runtime.store.state.preferences.pluginOverrides?.["builtin:subagent"] === false) throw new Error("子 Agent 插件已禁用");
    if (!modeIncludes(mode.plugins, "builtin:subagent")) throw new Error(
      mode.id === "minimal" && mode.plugins?.length === 0 ? "Minimal 模式未启用子 Agent 插件" : "当前模式未启用子 Agent 插件");
  }
  if (input.action === "list_modes") return agentModes(runtime.store.state.preferences.modes).map(({id,name})=>({id,name}));
  if (input.action === "list_roles") {
    const roles = runtime.store.state.preferences.roles || [];
    return ["默认角色", ...roles.filter(role => role.id !== "default").map(role => role.name)];
  }
  if (input.action === "integrate") { if (parent.readOnly) throw Error("当前会话不能整合写入"); if (!input.id) throw new Error("需要子任务 id"); return integrate(runtime, parent, input.id); }
  const hasUnknownField = (value: object, properties: object) => Object.keys(value).some(key => key !== "roleId" && !Object.hasOwn(properties, key));
  if (hasUnknownField(input, delegateSchema.properties) || input.tasks?.some(task => hasUnknownField(task, taskSchema.properties))) throw Error("子任务包含不支持的参数");
  if (parent.depth >= 2) throw new Error("子 agent 最多嵌套两层");
  if (input.mode !== undefined && !["single","parallel","chain"].includes(input.mode)) throw Error("无效委派模式");
  const tasks = (input.tasks || (input.task ? [{ task: input.task, role: input.role, roleId: input.roleId, access: input.access }] : [])).map((task: Task,index) => {
    const choice = task.role ?? task.roleId;
    const roleId = choice === undefined ? parent.roleId ?? "default" : runtime.resolveRoleId(choice) ?? "default";
    return { ...task, roleId, index };
  });
  if (!tasks.length || tasks.some(t => !t.task.trim())) throw new Error("至少需要一个非空子任务");
  const workspace=runtime.remote.workspaceFor(parent.id);
  const runGit = gitFor(runtime, parent.workspaceId);
  for (const task of tasks) {
    runtime.resolveRoleId(task.roleId);
    if (task.access !== undefined && task.access !== "read" && task.access !== "write") throw Error("无效子任务访问权限");
    if (task.mode !== undefined) runtime.resolveMode(task.mode);
  }
  const batch = toolCallId ?? randomUUID();
  const run = async (task: typeof tasks[number], id: string, signal:AbortSignal, previous = "") => {
    signal?.throwIfAborted();
    runtime.resolveRoleId(task.roleId);
    const readOnly = Boolean(parent.readOnly || task.access === "read");
    let cwd = parent.cwd; let worktree: SessionRecord["worktree"];
    let isGit = false;
    if (!readOnly) try {
      isGit = await runGit(parent.cwd, ["rev-parse", "--is-inside-work-tree"], signal) === "true";
      if (!isGit) throw Error("此 Git 目录没有可隔离的工作树");
    }
    catch (error) { if (!/fatal: not a git repository\b/i.test(String(error))) throw error; }
    if (!readOnly && isGit) {
      const root = parent.cwd;
      const baseHead = await runGit(parent.cwd, ["rev-parse", "HEAD"]);
      const baseBranch = await runGit(parent.cwd, ["branch", "--show-current"]);
      const prefix = await runGit(parent.cwd, ["rev-parse", "--show-prefix"]);
      if(workspace){cwd=await runtime.remote.worktreePath(workspace,id);const result=await runtime.remote.shell(workspace,"mkdir -p "+quote(posix.dirname(cwd)),{signal});if(result.exitCode!==0)throw Error("无法创建远端 worktree 目录");}
      else {cwd = join(deskDir, "worktrees", id); await mkdir(join(deskDir, "worktrees"), { recursive: true });}
      const branch = `pi-desk/${id}`; await runGit(parent.cwd, ["worktree", "add", "-b", branch, cwd, baseHead], signal);
      worktree = { root, path: cwd, baseHead, baseBranch, branch };
      if (prefix) cwd = (workspace ? posix.join : join)(cwd, prefix);
    }
    if (!readOnly && !isGit && parent.depth > 0 && !parent.readOnly) throw new Error("非 Git 目录中的嵌套子任务请使用只读访问；写入由当前子 agent 完成");
    const instructions = worktree && `Your isolated Git worktree is based on commit ${worktree.baseHead}. Uncommitted changes in the parent checkout are not included. Do not merge or remove this worktree. Report the validation commands and result to the parent.`;
    const roleId = task.roleId;
    const role = runtime.store.state.preferences.roles?.find(item => item.id === roleId);
    const label = role?.name ?? "默认角色";
    let child: SessionRecord;
    try {
      signal?.throwIfAborted(); runtime.resolveRoleId(roleId);
      child = runtime.create(parent.workspaceId, task.mode ?? parent.mode, { id, cwd, roleId, parentId: parent.id, parentToolCallId:batch,
        delegation:{mode:input.mode??"single",index:task.index,total:tasks.length}, depth: parent.depth + 1, title: `${label} · ${task.task.slice(0, 55)}`, readOnly, model: task.model || parent.model, instructions, worktree });
    }
    catch (error) {
      if (worktree) {
        const retained = await cleanupWorktree(runtime, { ...parent, id, cwd, worktree: { ...worktree, integrated: true } }, new Set()).catch(cause => `${worktree.path}（${safeError(cause)}）`);
        if (retained) throw Error(`${safeError(error)}；已保留工作区：${retained}`);
      }
      throw error;
    }
    if (retry) { retry.retryId=id; runtime.changed(retry); }
    runtime.trace(parent.id, "subagent_start", retry?"重试子任务":"委派子任务", { id, retryOf:retry?.id });
    const execute = async () => {
      const abort = () => { void runtime.stop(id); }; signal?.addEventListener("abort", abort, { once: true });
      try {
        const message = [task.task, previous && "上一任务结果：\n" + previous].filter(Boolean).join("\n\n");
        signal?.throwIfAborted(); await runtime.prompt(id, message, undefined, "followUp", signal, false, roleId);
        signal?.throwIfAborted();
        const snapshot = await runtime.snapshot(id);
        signal.throwIfAborted();
        // The SDK can omit an interrupted reply from model context. Report the recorded turn.
        const content=snapshot.messages.findLast(message=>message.role==="assistant")?.content;
        const reply=typeof content==="string"?content:content?.filter(part=>part.type==="text").map(part=>part.text).join("")||"";
        const result=child.status==="idle"?reply.trim():child.error||"子任务未成功完成";
        const status = child.outcome === "truncated" ? "truncated" as const : child.status;
        const value = { id, status, result, cwd, worktree, stats: snapshot.stats };
        runtime.trace(parent.id, "subagent_end", "子任务结束", { id, status }); return value;
      } catch (error) { child.status = signal?.aborted ? "paused" : "error"; child.outcome = signal.aborted ? "cancelled" : "failed"; child.error = safeError(error); runtime.changed(child); runtime.trace(parent.id,"subagent_error","子任务未完成",{id,status:child.status,error:child.error}); throw error; }
      finally { signal?.removeEventListener("abort", abort); }
    };
    if (!readOnly && !isGit) {
      // ponytail: non-Git writes serialize; nested non-Git writers must stay in the current writer instead of deadlocking a second lease.
      try { return await serial("write:" + parent.workspaceId + ":" + parent.cwd.toLowerCase(), execute, signal); }
      catch(error){
        if(signal.aborted && !child.outcome){
          child.status="paused";child.outcome="cancelled";runtime.changed(child);
          runtime.trace(parent.id,"subagent_end","已取消排队的子任务",{id,status:child.status});
        }
        throw error;
      }
    }
    return execute();
  };
  const executeTask = async (task: typeof tasks[number], previous = "") => {
    const id = randomUUID(),controller=new AbortController(),group=new Set([controller]);
    runtime.delegations.set(id,group);
    const childSignal=AbortSignal.any([signal,controller.signal]);
    try {
      return await run(task, id, childSignal, previous);
    } catch (error) {
      if (!controller.signal.aborted&&input.mode !== "parallel" && input.mode !== "chain") throw error;
      const started = runtime.store.state.sessions.some(r => r.id === id);
      return { ...(started && { id }), status: childSignal.aborted ? "paused" as const : "error" as const, result: safeError(error), started };
    } finally {
      group.delete(controller);
      if(!group.size)runtime.delegations.delete(id);
    }
  };
  if (input.mode === "parallel") return Promise.all(tasks.map(task => executeTask(task)));
  const results: (Awaited<ReturnType<typeof executeTask>> | {status:"skipped"; result:string})[] = [];
  for (const task of tasks) {
    const previous = results.at(-1);
    if (input.mode === "chain" && (signal?.aborted || previous && (previous.status !== "idle" || !previous.result))) {
      results.push({ status: "skipped", result: "任务链已中止，此项未启动" });
    } else {
      signal?.throwIfAborted();
      const context = input.mode === "chain" ? previous?.result : undefined;
      results.push(await executeTask(task, context));
    }
  }
  return results;
}

const taskOptions = { role: Type.Optional(Type.String({ description: "Role name from settings" })), access: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("write")])) };
const taskSchema = Type.Object({ task: Type.String({ minLength: 1 }), ...taskOptions, mode: Type.Optional(Type.String({description: "Mode ID from list_modes"})), model: Type.Optional(Type.String()) });
const delegateSchema = Type.Object({ action: Type.Optional(Type.Union([Type.Literal("run"), Type.Literal("integrate"), Type.Literal("list_roles"), Type.Literal("list_modes")])), id: Type.Optional(Type.String()), mode: Type.Optional(Type.Union([Type.Literal("single"), Type.Literal("parallel"), Type.Literal("chain")])), tasks: Type.Optional(Type.Array(taskSchema, { minItems: 1 })), task: Type.Optional(Type.String()), ...taskOptions });
export function subagentTool(runtime: Runtime, parent: SessionRecord) {
  return defineTool({ name: "subagent", label: "子 agent", executionMode: "sequential",
    description: "Delegate SDK tasks. By default children inherit the parent's role and mode. Use list_roles for role names and list_modes for mode IDs. Each tasks[] entry accepts role, mode, model and access (read/write). Parallel waits for every result. Chain stops after a truncated, cancelled, failed or empty result. Git writers use worktrees; integrate a successful direct child by id. Maximum nesting: two levels.",
    parameters: delegateSchema,
    execute: async (id, params, signal) => {
      const result = await delegate(runtime, parent, params, signal, id);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
}
