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
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { listMemoryGateEntries, updateMemoryEntry, restoreMemoryEntry, type MemoryGateEntry } from "./memoryGate.ts";
import { EvidenceStore } from "./evidence.ts";
import { atomicWriteFileSync, scheduleCoalescedFsync } from "./fsyncCoalesce.ts";
import { withFileLock } from "./fileLock.ts";
import { limitFromEnv, optInLimitFromEnv } from "./resourceLimits.ts";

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
 */
export function listTidyChanges(home: string, limit = 50): TidyChange[] {
  const path = ledgerPath(home);
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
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

function appendLedger(home: string, change: TidyChange): void {
  // 第 43 批：追加写失败直接抛（第 42 批纪律明文）——旧 fallback 用
  // writeFileSync 截断整本账只写一行，一次追加失败就抹掉全部改动史。
  mkdirSync(resolveNyraHome(home), { recursive: true });
  appendFileSync(ledgerPath(home), JSON.stringify(change) + "\n", { mode: 0o600 });
  scheduleCoalescedFsync(ledgerPath(home));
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

function rewriteLedgerLocked(home: string, changes: TidyChange[]): void {
  const path = ledgerPath(home);
  const byId = new Map(changes.map((c) => [c.id, c]));
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    raw = "";
  }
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
  mkdirSync(resolveNyraHome(home), { recursive: true });
  atomicWriteFileSync(path, lines.join("\n").replace(/\n*$/, "\n"), { durability: "sync", mode: 0o600 });
}

function recordTidyEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    const lines = [`事件：${type}`, `时间：${new Date().toISOString()}`];
    for (const [k, v] of Object.entries(fields)) {
      if (v !== null && v !== undefined) lines.push(`${k}：${String(v).slice(0, 200)}`);
    }
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "memory-tidy").save(
      "memory-tidy",
      `memory-tidy://${new Date().toISOString().slice(0, 10)}`,
      lines.join("\n"),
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
export function proposeTidy(home: string, opts?: { by?: string }): TidyProposal {
  const entries = listMemoryGateEntries(home, { status: "confirmed" });
  const groups = findDuplicateGroups(entries);
  const cap = Math.max(1, Math.floor(entries.length / TIDY_MAX_DELETE_FRACTION));
  const now = new Date().toISOString();
  // 已拟好还没执行的改动不再重复记（反复 dry-run 不往账本里堆重复项）。
  const existingProposed = listTidyChanges(home, Number.POSITIVE_INFINITY).filter((c) => c.status === "proposed");
  const changes: TidyChange[] = [];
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
      appendLedger(home, change);
    }
  }
  if (changes.length > 0) {
    recordTidyEvent(home, "memory_tidy_proposed", { changes: changes.length, deletions: changes.length });
  }
  return { changes, deferredGroups, scanned: entries.length };
}

/**
 * 执行已拟好的清单：把每条 proposed 的旧条目标删除
 * （updateMemoryEntry 只改 status，不动正文），账本 status 改 applied。
 * 找不到条目或已被删的跳过（不报错、不停轮）。
 */
export function applyTidy(home: string, opts?: { by?: string }): { applied: number; skipped: number } {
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
    recordTidyEvent(home, "memory_tidy_applied", { changes: applied, deletions: applied });
  }
  return { applied, skipped };
}

/** 拟 + 执行一次（`nyra memory tidy --apply` 用）。 */
export function tidyNow(home: string, opts?: { by?: string }): TidyProposal & { applied: number; skipped: number } {
  const proposal = proposeTidy(home, opts);
  const { applied, skipped } = applyTidy(home, opts);
  return { ...proposal, applied, skipped };
}

/**
 * Undo 一条已执行的改动：把被合并掉的旧条目按账本里的 before 原内容
 * 恢复成 confirmed（revision+1，修订链可查），账本里那条改动
 * applied → undone（同一条记录改状态，不另起记录，免得账本里一条改动两条账）。
 * 恢复本身已在记忆修订链与审计事件里可见。
 */
export function undoTidyChange(home: string, changeId: string, opts?: { by?: string }): TidyChange | null {
  const all = listTidyChanges(home, Number.POSITIVE_INFINITY);
  const change = all.find((c) => c.id === changeId || c.id.startsWith(changeId));
  if (!change || change.status !== "applied") return null;
  const restored = restoreMemoryEntry(home, change.entryId, change.before, { actor: opts?.by ?? "cli" });
  if (!restored) return null;
  const undone: TidyChange = { ...change, status: "undone" };
  rewriteLedger(home, all.map((c) => (c.id === change.id ? undone : c)));
  recordTidyEvent(home, "memory_tidy_undone", { change_id: change.id.slice(0, 8) });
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
      if (excess <= Math.max(10, Math.floor(keep / 10))) return 0;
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
      if (drop.size === 0) return 0;
      const kept = lines.filter((_, i) => !drop.has(i));
      atomicWriteFileSync(path, kept.join("\n").replace(/\n*$/, "\n"), { durability: "sync", mode: 0o600 });
      return drop.size;
    }, { label: "记忆整理账本" });
    try { bytes = statSync(path).size; } catch { /* 忽略 */ }
  }
  const warning = warnLimit > 0 && bytes > warnLimit
    ? `memory-tidy 账本约 ${(bytes / (1024 * 1024)).toFixed(1)} MiB，超过警告线 ${(warnLimit / (1024 * 1024)).toFixed(1)} MiB（NYRA_LIMIT_MEMORY_TIDY_WARN_BYTES，0 为禁用）。默认不删（applied 行是 undo 依据）；机主可设 NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP=<保留条数> 裁最旧 applied 行，裁掉即永久失去对应 undo。`
    : null;
  return { removed, warning };
}
