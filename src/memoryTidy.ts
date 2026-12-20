// src/memoryTidy.ts — 记忆整理（nanoMuse 第 10 件：记忆变更可见 + Undo）。
//
// 原则：整理只做“看得见、撤得回”的事。
//   - 改了什么能看到：每一次整理先出一份改动清单（改动账本
//     `memory-tidy.jsonl`，append-only，0600），列出每条改了什么、
//     改前改后各是什么，`nyra memory changes` 随时可看。
//   - Undo：每条改动都能撤回。被合并掉的旧条目按原内容恢复
//     （memoryGate.restoreMemoryEntry），恢复本身也记进账本。
//   - 只做稳妥的合并：第 1 版只合并内容完全相同或只差空白/标点的
//     重复条目（留最新的一条，旧的标删除）。不猜语义、不拼新句子：
//     留下的那条正文就是原来某一条的原样，一个字不改；不删单条
//     （单条删除走做梦的旧候选拒绝流程，启发式删用户记忆太激进）。
//   - 每轮删除上限：最多删掉已确认条目的 1/5；超了的留到下一轮，
//     不一次清光（组是原子的：第一组即使超上限也整组处理，其余组须在上限内）。
import { mkdirSync, appendFileSync, readFileSync, statSync } from "node:fs";
import {
  appendFile as appendFileAsync, mkdir as mkdirAsync,
  readFile as readFileAsync, stat as statAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import {
  listMemoryGateEntries, listMemoryGateEntriesAsync,
  updateMemoryEntry, updateMemoryEntryAsync,
  restoreMemoryEntry, restoreMemoryEntryAsync,
  type MemoryGateEntry,
} from "./memoryGate.ts";
import { EvidenceStore } from "./evidence.ts";
import { atomicWriteFileAsync, atomicWriteFileSync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts";
import { limitFromEnv, optInLimitFromEnv } from "./resourceLimits.ts";
import { canonicalPathKey } from "./pathGuard.ts";

/** 每轮最多删掉已确认条目的几分之一（1/5）。 */
export const TIDY_MAX_DELETE_FRACTION = 5;

export type TidyChangeStatus = "proposed" | "applied" | "undone";

export interface TidyChange {
  id: string;
  kind: "merged";
  /** 被合并掉（标删除）的那条。 */
  entryId: string;
  /** 留下的那条。 */
  keptEntryId: string;
  subject: string;
  /** 改前：被删那条的原内容。 */
  before: string;
  /** 改后：留下那条的原内容（原样，未拼新句子）。 */
  after: string;
  at: string;
  by: string;
  status: TidyChangeStatus;
}

export const MEMORY_TIDY_LEDGER = "memory-tidy.jsonl";

function ledgerPath(home: string): string {
  return join(resolveNyraHome(home), MEMORY_TIDY_LEDGER);
}

/**
 * 全部改动记录（新在后）。账本不存在回空；读错误（权限/IO）抛错
 * （第 43 批：第 42 批口径）——旧口径回空后，apply/undo 拿空账
 * rewriteLedger 会整本覆盖。JSONL 坏行跳过照旧（无害吞没口径），
 * 且 rewriteLedger 原样保留坏行，见下。
 * @deprecated 第 98 批登记：async 路径改用 listTidyChangesAsync；同步版保留兼容。
 */
export function listTidyChanges(home: string, limit = 50): TidyChange[] {
  let raw: string;
  try {
    raw = readFileSync(ledgerPath(home), "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
  return parseTidyChanges(raw, limit);
}

/** listTidyChanges 的 async 等价（第 98 批）：不存在回空、其余读失败
 * 抛错口径一致，解析核共用。 */
export async function listTidyChangesAsync(home: string, limit = 50): Promise<TidyChange[]> {
  let raw: string;
  try {
    raw = await readFileAsync(ledgerPath(home), "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
  return parseTidyChanges(raw, limit);
}

/** 账本解析核（第 98 批抽出，sync/async 共用）：坏行跳过、尾部 limit。 */
function parseTidyChanges(raw: string, limit: number): TidyChange[] {
  const out: TidyChange[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const c = JSON.parse(t) as TidyChange;
      if (c && c.id && c.kind) out.push(c);
    } catch { continue; }
  }
  return out.slice(-Math.max(1, limit));
}

/** 同 home async 整理互斥链（98）：按 home 串行，防并发拿旧账本
 * 快照互相覆盖；跨进程靠 memory-tidy 文件锁。109 键改别名同链。 */
const tidyAsyncChains = new Map<string, Promise<unknown>>();
function withTidyAsyncChain<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalPathKey(resolveNyraHome(home));
  const prev = tidyAsyncChains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  tidyAsyncChains.set(key, run.then(() => undefined, () => undefined));
  return run;
}

function appendLedger(home: string, change: TidyChange): void {
  // 第 43 批：追加写失败直接抛（第 42 批纪律明文）——旧 fallback 用
  // writeFileSync 截断整本账只写一行，一次追加失败就抹掉全部改动史。
  mkdirSync(resolveNyraHome(home), { recursive: true });
  appendFileSync(ledgerPath(home), JSON.stringify(change) + "\n", { mode: 0o600 });
  void scheduleCoalescedFsyncAsync(ledgerPath(home));
}

/** appendLedger 的 async 等价（第 98 批）：追加失败直接抛、0600 与
 * 合并 fsync 登记口径一致。 */
async function appendLedgerAsync(home: string, change: TidyChange): Promise<void> {
  await mkdirAsync(resolveNyraHome(home), { recursive: true });
  await appendFileAsync(ledgerPath(home), JSON.stringify(change) + "\n", { mode: 0o600 });
  void scheduleCoalescedFsyncAsync(ledgerPath(home));
}

/**
 * 账本改 status 重写：只替换 changes 里 id 对应的行，其余行（含坏行、
 * 超出 listTidyChanges limit 的旧账）原样保留——旧口径拿读到的子集
 * 整本重写，超过 1000 条时旧账被截掉、坏行被抹掉（第 43 批）。
 * 账本读不到（非 ENOENT）抛错，绝不拿子集覆盖。
 * 第 58 批只修崩溃安全：读-改-写整段套 memory-tidy 锁（多进程
 * apply/undo 不互相覆盖），落盘改 atomicWriteFileSync sync 档
 * 0600（旧 writeFileSync 原地截断，崩溃/断电能把整本账写成半截；
 * 账本是符号链接时 rename 换掉链接本身、不跟随写目标）。
 * 保留裁剪第 60 批落地为机主 opt-in（见 tidyRetentionSweep）：
 * 默认不删、只警告；机主设 NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP
 * 才裁最旧 applied 行，裁掉即永久失去该条 undo（明示）。
 */
function rewriteLedger(home: string, changes: TidyChange[]): void {
  withFileLock(resolveNyraHome(home), "memory-tidy",
    () => rewriteLedgerLocked(home, changes), { label: "记忆整理账本" });
}

/** rewriteLedger 的 async 等价（第 98 批）：同一把 memory-tidy 锁整段
 * 读-改-写、合并核共用、atomicWriteFileAsync sync 档 0600。 */
async function rewriteLedgerAsync(home: string, changes: TidyChange[]): Promise<void> {
  await withFileLockAsync(resolveNyraHome(home), "memory-tidy",
    () => rewriteLedgerLockedAsync(home, changes), { label: "记忆整理账本" });
}

function rewriteLedgerLocked(home: string, changes: TidyChange[]): void {
  const path = ledgerPath(home);
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    raw = "";
  }
  mkdirSync(resolveNyraHome(home), { recursive: true });
  atomicWriteFileSync(path, mergeLedgerLines(raw, changes), { durability: "sync", mode: 0o600 });
}

async function rewriteLedgerLockedAsync(home: string, changes: TidyChange[]): Promise<void> {
  const path = ledgerPath(home);
  let raw: string;
  try {
    raw = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    raw = "";
  }
  await mkdirAsync(resolveNyraHome(home), { recursive: true });
  await atomicWriteFileAsync(path, mergeLedgerLines(raw, changes), { durability: "sync", mode: 0o600 });
}

/** 账本合并核（第 98 批抽出，sync/async 共用）：只替换对应 id 行，
 * 坏行/旧账原样保留、账本里没有的改动补末尾。 */
function mergeLedgerLines(raw: string, changes: TidyChange[]): string {
  const byId = new Map(changes.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const lines = raw.split("\n").map((line) => {
    const t = line.trim();
    if (!t) return line;
    try {
      const c = JSON.parse(t) as TidyChange;
      const updated = c && c.id ? byId.get(c.id) : undefined;
      if (updated) {
        seen.add(updated.id);
        return JSON.stringify(updated);
      }
    } catch { /* 坏行原样保留 */ }
    return line;
  });
  // 账本里还没有的改动（正常流程不会发生）补在末尾，不静默丢。
  for (const c of changes) {
    if (!seen.has(c.id)) lines.push(JSON.stringify(c));
  }
  return lines.join("\n").replace(/\n*$/, "\n");
}

/** 审计行组装核（第 97 批抽出，sync/async 共用）：字段截断口径一致。 */
function tidyEventLines(type: string, fields: Record<string, unknown>): string[] {
  const lines = [`事件：${type}`, `时间：${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== null && v !== undefined) lines.push(`${k}：${String(v).slice(0, 200)}`);
  }
  return lines;
}

function recordTidyEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "memory-tidy").save(
      "memory-tidy",
      `memory-tidy://${new Date().toISOString().slice(0, 10)}`,
      tidyEventLines(type, fields).join("\n"),
    );
  } catch { /* 审计写盘失败不拦操作 */ }
}

/** recordTidyEvent 的 async 等价（第 97 批）：证据走 createAsync+saveAsync，失败不拦口径一致。 */
async function recordTidyEventAsync(home: string, type: string, fields: Record<string, unknown>): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "memory-tidy")).saveAsync(
      "memory-tidy",
      `memory-tidy://${new Date().toISOString().slice(0, 10)}`,
      tidyEventLines(type, fields).join("\n"),
    );
  } catch { /* 审计写盘失败不拦操作 */ }
}

/** 归一化比较：先统一全角标点，再去掉标点两侧的空白、压连续空白、统一大小写（中文不受影响）。 */
export function normalizeMemoryContent(content: string): string {
  return content
    .trim()
    .replace(/[，。；：！？、（）【】《》]/g, (ch) => {
      const map: Record<string, string> = {
        "，": ",", "。": ".", "；": ";", "：": ":", "！": "!", "？": "?",
        "、": ",", "（": "(", "）": ")", "【": "[", "】": "]", "《": "<", "》": ">",
      };
      return map[ch] ?? ch;
    })
    .replace(/\s*([,.;:!?()[\]<>])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** 找重复组：同一归一化内容 ≥2 条已确认条目。组内按 updatedAt 升序（最新的在最后，留它）。 */
export function findDuplicateGroups(entries: MemoryGateEntry[]): MemoryGateEntry[][] {
  const groups = new Map<string, MemoryGateEntry[]>();
  for (const e of entries) {
    if (e.status !== "confirmed") continue;
    const key = normalizeMemoryContent(e.content);
    if (!key) continue;
    const g = groups.get(key) ?? [];
    g.push(e);
    groups.set(key, g);
  }
  const out: MemoryGateEntry[][] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    out.push([...g].sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0)));
  }
  // 改动多的组先排（同一轮上限内先清大组）。
  out.sort((a, b) => b.length - a.length);
  return out;
}

export interface TidyProposal {
  changes: TidyChange[];
  /** 本轮上限内没清完的重复组数（留到下一轮）。 */
  deferredGroups: number;
  /** 本轮扫到的已确认条目总数。 */
  scanned: number;
}

/**
 * 拟一份整理清单（只拟、不动记忆）：重复组里留最新一条、其余标删除；
 * 每轮删除数 ≤ 已确认条目的 1/5（向下取整，至少 1 条），超了的组留到下一轮
 * （组是原子的，第一组即使超上限也整组处理）。
 * 清单写进账本（status proposed），`nyra memory changes` 可看。
 * 合并后正文就是留下那条的原样——函数里不拼任何新句子（测试断言）。
 */
/** proposeTidy 同步核：只拟清单写账本，不记审计事件。 */
function proposeTidyCore(home: string, opts?: { by?: string }): TidyProposal {
  const entries = listMemoryGateEntries(home, { status: "confirmed" });
  const existingProposed = listTidyChanges(home, Number.POSITIVE_INFINITY).filter((c) => c.status === "proposed");
  const { proposal, toAppend } = planProposeTidy(entries, existingProposed, opts);
  for (const change of toAppend) appendLedger(home, change);
  return proposal;
}

/** proposeTidy async 核（第 98 批）：条目/账本读与追加全走 async 面，
 * 追加按计划顺序逐条落（失败即停、已追加的不回滚，与同步版一致）。 */
async function proposeTidyCoreAsync(home: string, opts?: { by?: string }): Promise<TidyProposal> {
  const entries = await listMemoryGateEntriesAsync(home, { status: "confirmed" });
  const existingProposed = (await listTidyChangesAsync(home, Number.POSITIVE_INFINITY))
    .filter((c) => c.status === "proposed");
  const { proposal, toAppend } = planProposeTidy(entries, existingProposed, opts);
  for (const change of toAppend) await appendLedgerAsync(home, change);
  return proposal;
}

/** 拟清单计划核（第 98 批抽出，sync/async 共用）：上限/组原子/去重口径
 * 逐字一致；toAppend 是本轮新拟、须按序追加进账本的改动。 */
function planProposeTidy(
  entries: MemoryGateEntry[],
  existingProposed: TidyChange[],
  opts?: { by?: string },
): { proposal: TidyProposal; toAppend: TidyChange[] } {
  const groups = findDuplicateGroups(entries);
  const cap = Math.max(1, Math.floor(entries.length / TIDY_MAX_DELETE_FRACTION));
  const now = new Date().toISOString();
  // 已拟好还没执行的改动不再重复记（反复 dry-run 不往账本里堆重复项）。
  const changes: TidyChange[] = [];
  const toAppend: TidyChange[] = [];
  let deferredGroups = 0;
  for (const g of groups) {
    const kept = g[g.length - 1]!;
    const toDelete = g.slice(0, -1);
    // 组是原子的：要么整组合并、要么整组留到下一轮。第一组即使超上限也整组
    // 处理（一组就是同一内容、留一条，合并本身不丢信息；拆半组会留半合并的
    // 烂摊子）；其余组须在上限内，否则留到下一轮。
    if (changes.length > 0 && changes.length + toDelete.length > cap) {
      deferredGroups += 1;
      continue;
    }
    for (const old of toDelete) {
      const existing = existingProposed.find((c) => c.entryId === old.id && c.keptEntryId === kept.id);
      if (existing) {
        changes.push(existing);
        continue;
      }
      const change: TidyChange = {
        id: randomUUID(),
        kind: "merged",
        entryId: old.id,
        keptEntryId: kept.id,
        subject: old.subject,
        before: old.content,
        after: kept.content,
        at: now,
        by: opts?.by ?? "cli",
        status: "proposed",
      };
      changes.push(change);
      toAppend.push(change);
    }
  }
  return { proposal: { changes, deferredGroups, scanned: entries.length }, toAppend };
}

/** @deprecated 第 98 批登记：async 路径改用 proposeTidyAsync；同步版保留兼容。 */
export function proposeTidy(home: string, opts?: { by?: string }): TidyProposal {
  const proposal = proposeTidyCore(home, opts);
  if (proposal.changes.length > 0) {
    recordTidyEvent(home, "memory_tidy_proposed", { changes: proposal.changes.length, deletions: proposal.changes.length });
  }
  return proposal;
}

/** proposeTidy 的 async 等价（第 97 批证据点、第 98 批账本收口）：
 * 计划核共用，账本/条目走 async 面、同 home 串行链，审计事件走
 * recordTidyEventAsync；同步版保留兼容。 */
export async function proposeTidyAsync(home: string, opts?: { by?: string }): Promise<TidyProposal> {
  const proposal = await withTidyAsyncChain(home, () => proposeTidyCoreAsync(home, opts));
  if (proposal.changes.length > 0) {
    await recordTidyEventAsync(home, "memory_tidy_proposed", { changes: proposal.changes.length, deletions: proposal.changes.length });
  }
  return proposal;
}

/**
 * 执行已拟好的清单：把每条 proposed 的旧条目标删除
 * （updateMemoryEntry 只改 status，不动正文），账本 status 改 applied。
 * 找不到条目或已被删的跳过（不报错、不停轮）。
 */
/** applyTidy 同步核：执行+改账本，不记审计事件。 */
function applyTidyCore(home: string, opts?: { by?: string }): { applied: number; skipped: number } {
  const all = listTidyChanges(home, Number.POSITIVE_INFINITY);
  let applied = 0;
  let skipped = 0;
  const updated = all.map((c) => {
    if (c.status !== "proposed") return c;
    try {
      updateMemoryEntry(home, c.entryId, { status: "deleted" }, null, { actor: opts?.by ?? "cli", checkVerbatim: false });
      applied += 1;
      return { ...c, status: "applied" as TidyChangeStatus };
    } catch {
      skipped += 1;
      return c;
    }
  });
  if (applied > 0) {
    rewriteLedger(home, updated);
  }
  return { applied, skipped };
}

/** applyTidy async 核（第 98 批）：账本读/条目更新/账本重写全走 async
 * 面，逐条顺序与跳过口径与同步版一致。 */
async function applyTidyCoreAsync(home: string, opts?: { by?: string }): Promise<{ applied: number; skipped: number }> {
  const all = await listTidyChangesAsync(home, Number.POSITIVE_INFINITY);
  let applied = 0;
  let skipped = 0;
  const updated: TidyChange[] = [];
  for (const c of all) {
    if (c.status !== "proposed") {
      updated.push(c);
      continue;
    }
    try {
      await updateMemoryEntryAsync(home, c.entryId, { status: "deleted" }, null, { actor: opts?.by ?? "cli", checkVerbatim: false });
      applied += 1;
      updated.push({ ...c, status: "applied" as TidyChangeStatus });
    } catch {
      skipped += 1;
      updated.push(c);
    }
  }
  if (applied > 0) {
    await rewriteLedgerAsync(home, updated);
  }
  return { applied, skipped };
}

/** @deprecated 第 98 批登记：async 路径改用 applyTidyAsync；同步版保留兼容。 */
export function applyTidy(home: string, opts?: { by?: string }): { applied: number; skipped: number } {
  const result = applyTidyCore(home, opts);
  if (result.applied > 0) {
    recordTidyEvent(home, "memory_tidy_applied", { changes: result.applied, deletions: result.applied });
  }
  return result;
}

/** applyTidy 的 async 等价（第 97 批证据点、第 98 批账本收口）：
 * async 核 + 同 home 串行链，审计事件走 recordTidyEventAsync。 */
export async function applyTidyAsync(home: string, opts?: { by?: string }): Promise<{ applied: number; skipped: number }> {
  const result = await withTidyAsyncChain(home, () => applyTidyCoreAsync(home, opts));
  if (result.applied > 0) {
    await recordTidyEventAsync(home, "memory_tidy_applied", { changes: result.applied, deletions: result.applied });
  }
  return result;
}

/** 拟 + 执行一次（`nyra memory tidy --apply` 用）。
 * @deprecated 第 98 批登记：async 路径改用 tidyNowAsync；同步版保留兼容。 */
export function tidyNow(home: string, opts?: { by?: string }): TidyProposal & { applied: number; skipped: number } {
  const proposal = proposeTidy(home, opts);
  const { applied, skipped } = applyTidy(home, opts);
  return { ...proposal, applied, skipped };
}

/** tidyNow 的 async 等价（第 97 批）：拟/执行都走 Async 双生；同步版保留兼容。 */
export async function tidyNowAsync(home: string, opts?: { by?: string }): Promise<TidyProposal & { applied: number; skipped: number }> {
  const proposal = await proposeTidyAsync(home, opts);
  const { applied, skipped } = await applyTidyAsync(home, opts);
  return { ...proposal, applied, skipped };
}

/**
 * Undo 一条已执行的改动：把被合并掉的旧条目按账本里的 before 原内容
 * 恢复成 confirmed（revision+1，修订链可查），账本里那条改动
 * applied → undone（同一条记录改状态，不另起记录，免得账本里一条改动两条账）。
 * 恢复本身已在记忆修订链与审计事件里可见。
 */
/** undo 判定核（第 98 批抽出，sync/async 共用）：前缀匹配、只撤 applied。 */
function planUndoTidyChange(
  all: TidyChange[], changeId: string,
): { change: TidyChange; undone: TidyChange; updated: TidyChange[] } | null {
  const change = all.find((c) => c.id === changeId || c.id.startsWith(changeId));
  if (!change || change.status !== "applied") return null;
  const undone: TidyChange = { ...change, status: "undone" };
  return { change, undone, updated: all.map((c) => (c.id === change.id ? undone : c)) };
}

/** undoTidyChange 同步核：恢复+改账本，不记审计事件。 */
function undoTidyChangeCore(home: string, changeId: string, opts?: { by?: string }): TidyChange | null {
  const plan = planUndoTidyChange(listTidyChanges(home, Number.POSITIVE_INFINITY), changeId);
  if (!plan) return null;
  const restored = restoreMemoryEntry(home, plan.change.entryId, plan.change.before, { actor: opts?.by ?? "cli" });
  if (!restored) return null;
  rewriteLedger(home, plan.updated);
  return plan.undone;
}

/** undoTidyChange async 核（第 98 批）：判定核共用，账本读/恢复/重写
 * 全走 async 面（恢复走 restoreMemoryEntryAsync）。 */
async function undoTidyChangeCoreAsync(home: string, changeId: string, opts?: { by?: string }): Promise<TidyChange | null> {
  const plan = planUndoTidyChange(await listTidyChangesAsync(home, Number.POSITIVE_INFINITY), changeId);
  if (!plan) return null;
  const restored = await restoreMemoryEntryAsync(home, plan.change.entryId, plan.change.before, { actor: opts?.by ?? "cli" });
  if (!restored) return null;
  await rewriteLedgerAsync(home, plan.updated);
  return plan.undone;
}

/** @deprecated 第 98 批登记：async 路径改用 undoTidyChangeAsync；同步版保留兼容。 */
export function undoTidyChange(home: string, changeId: string, opts?: { by?: string }): TidyChange | null {
  const undone = undoTidyChangeCore(home, changeId, opts);
  if (undone) {
    recordTidyEvent(home, "memory_tidy_undone", { change_id: undone.id.slice(0, 8) });
  }
  return undone;
}

/** undoTidyChange 的 async 等价（第 97 批证据点、第 98 批账本收口）：
 * async 核 + 同 home 串行链，审计事件走 recordTidyEventAsync。 */
export async function undoTidyChangeAsync(home: string, changeId: string, opts?: { by?: string }): Promise<TidyChange | null> {
  const undone = await withTidyAsyncChain(home, () => undoTidyChangeCoreAsync(home, changeId, opts));
  if (undone) {
    await recordTidyEventAsync(home, "memory_tidy_undone", { change_id: undone.id.slice(0, 8) });
  }
  return undone;
}

/**
 * tidy 账本保留清扫（第 60 批，机主口径保守默认）：
 * - 默认不删：账本超 NYRA_LIMIT_MEMORY_TIDY_WARN_BYTES（默认 8MiB，
 *   0 禁用）只回警告文案，启动清扫 stderr 一行；
 * - opt-in 裁剪：NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP 未设/写坏 =
 *   no-op；设了只裁最旧 applied 行（proposed/undone/坏行/未知
 *   status 原样保留），可叠 NYRA_LIMIT_MEMORY_TIDY_DAYS 取交集
 *   （超 keep 且超龄才删）。带滞后：超出量 ≤ max(10, keep/10)
 *   不动手，免每次启动全量重写。裁掉的 applied 行永久失去 undo。
 * 执行在 memory-tidy 锁内整本重写（坏行原样保留），返回删数与警告。
 * @deprecated 第 98 批登记：async 路径改用 tidyRetentionSweepAsync；同步版保留兼容。
 */
export function tidyRetentionSweep(
  home: string, opts?: { nowMs?: number },
): { removed: number; warning: string | null } {
  const path = ledgerPath(home);
  let bytes = 0;
  try { bytes = statSync(path).size; } catch { return { removed: 0, warning: null }; }
  const warnLimit = limitFromEnv("MEMORY_TIDY_WARN_BYTES", 8 * 1024 * 1024, 0, 1024 ** 4);
  const keep = optInLimitFromEnv("MEMORY_TIDY_APPLIED_KEEP", 10, 10_000_000);
  let removed = 0;
  if (keep !== null) {
    const days = optInLimitFromEnv("MEMORY_TIDY_DAYS", 1, 36_500);
    const nowMs = opts?.nowMs ?? Date.now();
    removed = withFileLock(resolveNyraHome(home), "memory-tidy", () => {
      let raw: string;
      try { raw = readFileSync(path, "utf-8"); } catch { return 0; }
      const plan = planTidyRetention(raw, keep, days, nowMs);
      if (plan.writeText === null) return 0;
      atomicWriteFileSync(path, plan.writeText, { durability: "sync", mode: 0o600 });
      return plan.removed;
    }, { label: "记忆整理账本" });
    try { bytes = statSync(path).size; } catch { /* 忽略 */ }
  }
  return { removed, warning: tidyRetentionWarning(bytes, warnLimit) };
}

/**
 * tidyRetentionSweep 的 async 等价（第 98 批）：同一把 memory-tidy 锁、
 * 计划/警告核共用，stat/读/原子写走 async 面、同 home 串行链；
 * 账本不存在回 {0,null}、锁内读失败回 0 口径一致。
 */
export async function tidyRetentionSweepAsync(
  home: string, opts?: { nowMs?: number },
): Promise<{ removed: number; warning: string | null }> {
  return withTidyAsyncChain(home, async () => {
    const path = ledgerPath(home);
    let bytes = 0;
    try { bytes = (await statAsync(path)).size; } catch { return { removed: 0, warning: null }; }
    const warnLimit = limitFromEnv("MEMORY_TIDY_WARN_BYTES", 8 * 1024 * 1024, 0, 1024 ** 4);
    const keep = optInLimitFromEnv("MEMORY_TIDY_APPLIED_KEEP", 10, 10_000_000);
    let removed = 0;
    if (keep !== null) {
      const days = optInLimitFromEnv("MEMORY_TIDY_DAYS", 1, 36_500);
      const nowMs = opts?.nowMs ?? Date.now();
      removed = await withFileLockAsync(resolveNyraHome(home), "memory-tidy", async () => {
        let raw: string;
        try { raw = await readFileAsync(path, "utf-8"); } catch { return 0; }
        const plan = planTidyRetention(raw, keep, days, nowMs);
        if (plan.writeText === null) return 0;
        await atomicWriteFileAsync(path, plan.writeText, { durability: "sync", mode: 0o600 });
        return plan.removed;
      }, { label: "记忆整理账本" });
      try { bytes = (await statAsync(path)).size; } catch { /* 忽略 */ }
    }
    return { removed, warning: tidyRetentionWarning(bytes, warnLimit) };
  });
}

/** 保留警告文案核（第 98 批抽出，sync/async 共用，逐字一致）。 */
function tidyRetentionWarning(bytes: number, warnLimit: number): string | null {
  return warnLimit > 0 && bytes > warnLimit
    ? `memory-tidy 账本约 ${(bytes / (1024 * 1024)).toFixed(1)} MiB，超过警告线 ${(warnLimit / (1024 * 1024)).toFixed(1)} MiB（NYRA_LIMIT_MEMORY_TIDY_WARN_BYTES，0 为禁用）。默认不删（applied 行是 undo 依据）；机主可设 NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP=<保留条数> 裁最旧 applied 行，裁掉即永久失去对应 undo。`
    : null;
}

/** 保留裁剪计划核（第 98 批抽出，sync/async 共用）：滞后/opt-in/坏行
 * 保留口径逐字一致；writeText 为 null 表示不动手。 */
function planTidyRetention(
  raw: string, keep: number, days: number | null, nowMs: number,
): { removed: number; writeText: string | null } {
  const lines = raw.split("\n");
  const appliedIdx: number[] = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    try {
      const c = JSON.parse(t) as TidyChange;
      if (c && c.id && c.status === "applied") appliedIdx.push(i);
    } catch { /* 坏行保留 */ }
  });
  const excess = appliedIdx.length - keep;
  if (excess <= Math.max(10, Math.floor(keep / 10))) return { removed: 0, writeText: null };
  const drop = new Set<number>();
  for (const i of appliedIdx.slice(0, excess)) {
    if (days !== null) {
      try {
        const c = JSON.parse(lines[i]!.trim()) as TidyChange;
        const at = Date.parse(c.at);
        if (!Number.isFinite(at) || nowMs - at < days * 86_400_000) continue;
      } catch { continue; }
    }
    drop.add(i);
  }
  if (drop.size === 0) return { removed: 0, writeText: null };
  const kept = lines.filter((_, i) => !drop.has(i));
  return { removed: drop.size, writeText: kept.join("\n").replace(/\n*$/, "\n") };
}
