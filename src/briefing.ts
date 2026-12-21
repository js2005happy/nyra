// src/briefing.ts — 缺口 45：晨间简报（不调模型、零 token）：昨夜进展/今日
// 待决策/异常提醒拼自已有证据，先记证据链；三节全空回 NO_REPLY 只推进
// 账本；正文存 ~/.nyra/briefings/<日期>.md（0600）。
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync,
  readdirSync, rmSync, writeFileSync, writeSync,
} from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, readdir as readdirAsync, rm as rmAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { EvidenceStore } from "./evidence.ts";
import { RunStore, type RunState } from "./runs.ts";
import { loadReviewQueue, loadReviewQueueAsync, type ReviewItem } from "./reviewQueue.ts";
import { loadResponsibilities, loadResponsibilitiesAsync, type Responsibility } from "./responsibilities.ts";
import { appendInbox, appendInboxAsync, nyraHome, TASKS_DIR } from "./tasks.ts";
import { dreamBriefLines, readDreamState, readDreamStateAsync } from "./dream.ts";
import { canonicalPathKey, canonicalizePath } from "./pathGuard.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts";

export class BriefingError extends Error {
  constructor(message: string) { super(message); this.name = "BriefingError"; }
}

export const BRIEFINGS_FILE = "briefings.json";
export const BRIEFINGS_DIR = "briefings";
export const MAX_RUNS_SCANNED = 200;
export const MAX_DECISIONS_LISTED = 20;

export interface BriefingLedger { last_brief_at: string | null; }

export function briefingsPath(home?: string): string {
  return join(nyraHome(home), BRIEFINGS_FILE);
}

/** 损坏备份名核（第 98 批抽出，sync/async 共用）。 */
function corruptBackupPath(path: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}

function backupCorrupt(path: string, fp: string): void {
  try {
    copyCorruptIfUnchangedSync(path, corruptBackupPath(path), fp);
  } catch { /* ignore */ }
}

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    await copyCorruptIfUnchangedAsync(path, corruptBackupPath(path), fp);
  } catch { /* ignore */ }
}

/** 简报账本校验核（第 98 批抽出，sync/async 共用）：格式无效回 null，
 * 调用方备份后抛错（文案在调用方，逐字一致）。 */
function decodeBriefingLedger(raw: unknown): BriefingLedger | null {
  const at = (raw as Record<string, unknown>)["last_brief_at"];
  if (at !== null && at !== undefined && (typeof at !== "string" || Number.isNaN(new Date(at).getTime()))) {
    return null;
  }
  return { last_brief_at: (at as string | null) ?? null };
}

/** @deprecated 第 98 批登记：async 路径改用 loadBriefingLedgerAsync；同步版保留兼容。 */
export function loadBriefingLedger(path?: string): BriefingLedger {
  const p = path ?? briefingsPath();
  if (!existsSync(p)) return { last_brief_at: null };
  let raw: unknown;
  const fp = fileFingerprintSync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(p, "utf-8"));
  } catch {
    backupCorrupt(p, fp);
    throw new BriefingError("简报账本损坏，已备份，请检查后重试");
  }
  const ledger = decodeBriefingLedger(raw);
  if (!ledger) {
    backupCorrupt(p, fp);
    throw new BriefingError("简报账本格式无效，已备份");
  }
  return ledger;
}

/**
 * loadBriefingLedger 的 async 等价（第 98 批）：不存在回空账本、损坏
 * 先备份再抛、校验核共用，文案逐字一致。
 */
export async function loadBriefingLedgerAsync(path?: string): Promise<BriefingLedger> {
  const p = path ?? briefingsPath();
  let raw: unknown;
  const fp = await fileFingerprintAsync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(p, "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { last_brief_at: null };
    await backupCorruptAsync(p, fp);
    throw new BriefingError("简报账本损坏，已备份，请检查后重试");
  }
  const ledger = decodeBriefingLedger(raw);
  if (!ledger) {
    await backupCorruptAsync(p, fp);
    throw new BriefingError("简报账本格式无效，已备份");
  }
  return ledger;
}

/** @deprecated 第 98 批登记：async 路径改用 saveBriefingLedgerAsync；同步版保留兼容。 */
export function saveBriefingLedger(data: BriefingLedger, path?: string): string {
  const p = path ?? briefingsPath();
  mkdirSync(join(p, ".."), { recursive: true });
  const tmp = join(join(p, ".."), `.briefings-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2), null, "utf-8");
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try { renameRetrySync(tmp, p); } catch (err) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
  return p;
}

/** saveBriefingLedger 的 async 等价（第 98 批）：tmp 0600 + fsync +
 * rename、失败清 tmp 口径逐字一致。 */
export async function saveBriefingLedgerAsync(data: BriefingLedger, path?: string): Promise<string> {
  const p = path ?? briefingsPath();
  await mkdirAsync(join(p, ".."), { recursive: true });
  const tmp = join(join(p, ".."), `.briefings-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2), "utf-8");
    await fh.sync();
  } finally { await fh.close(); }
  try { await renameRetryAsync(tmp, p); } catch (err) { try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
  return p;
}

export interface MorningBrief {
  date: string;
  since: string;
  progress: string[];
  decisions: string[];
  anomalies: string[];
  /** H3：昨夜做梦小结（上次做梦在窗口内时才有，否则不写这一节）。 */
  dream?: string[];
  patrolRuns: number;
  patrolFindings: number;
  quiet: boolean;
  text: string;
  savedPath: string | null;
}

function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function inWindow(at: string | null | undefined, sinceMs: number): boolean {
  if (!at) return false;
  const t = new Date(at).getTime();
  return !Number.isNaN(t) && t >= sinceMs;
}

function section(title: string, lines: string[]): string {
  const body = lines.length ? lines.map((l) => `- ${l}`).join("\n") : "- （无）";
  return `## ${title}\n${body}`;
}

/** 拼一份简报的正文：三节 + 每条结论的来源，不写推测。做梦小结有内容时多一节。 */
export function renderBriefingText(brief: MorningBrief, now: Date = new Date()): string {
  const lines = [
    `# 晨间简报 ${brief.date}`,
    ``,
    `窗口：${brief.since} → ${now.toISOString()}（自上次简报起，最多回溯 24 小时）`,
    ``,
    section("昨夜进展", brief.progress),
    ``,
    section("今日待决策", brief.decisions),
    ``,
  ];
  if (brief.dream && brief.dream.length) {
    lines.push(section("昨夜做梦小结", brief.dream), ``);
  }
  lines.push(
    section("异常提醒", brief.anomalies),
    ``,
    `窗口内共巡查 ${brief.patrolRuns} 次，其中有发现 ${brief.patrolFindings} 次。`,
  );
  return lines.join("\n") + "\n";
}

/** 简报窗口核（第 98 批抽出，sync/async 共用）：起点口径逐字一致。 */
function briefingWindow(
  ledger: BriefingLedger,
  opts: { since?: string | undefined; now?: Date },
  now: Date,
): { sinceMs: number; since: string } {
  let sinceMs = now.getTime() - 24 * 3600 * 1000;
  if (ledger.last_brief_at) sinceMs = Math.max(sinceMs, new Date(ledger.last_brief_at).getTime());
  if (opts.since) {
    const t = new Date(opts.since).getTime();
    if (Number.isNaN(t)) throw new BriefingError("--since 须是 ISO 时间");
    sinceMs = t;
  }
  // 账本丢了/太久没简报时窗口最多回溯 7 天。
  sinceMs = Math.max(sinceMs, now.getTime() - 7 * 24 * 3600 * 1000);
  return { sinceMs, since: new Date(sinceMs).toISOString() };
}

interface PatrolScan {
  progress: string[];
  anomalies: string[];
  patrolRuns: number;
  patrolFindings: number;
}

/** 巡查事件扫描核（第 98 批抽出，sync/async 共用）：条目文案/计数
 * 逐字一致；调用方按原顺序喂入窗口内运行的事件。 */
function scanPatrolEvents(
  runs: { state: RunState; events: Record<string, unknown>[] }[],
): PatrolScan {
  const progress: string[] = [];
  const anomalies: string[] = [];
  let patrolRuns = 0;
  let patrolFindings = 0;
  for (const { state, events } of runs) {
    let sawPatrol = false;
    for (const ev of events) {
      if (ev["type"] === "patrol_report") {
        sawPatrol = true;
        const name = String(ev["responsibility_name"] ?? "?");
        if (ev["findings"] === true) {
          patrolFindings++;
          progress.push(`巡查「${name}」有发现（来源：巡查「${name}」，run ${state.run_id}）`);
        }
      } else if (ev["type"] === "responsibility_escalated") {
        anomalies.push(`责任「${String(ev["responsibility_name"] ?? "?")}」命中升级条件「${String(ev["condition"] ?? "?")}」，已进审阅队列 ${String(ev["item_id"] ?? "?")}（来源：巡查升级，run ${state.run_id}）`);
      }
    }
    if (sawPatrol) patrolRuns++;
  }
  return { progress, anomalies, patrolRuns, patrolFindings };
}

/** 简报收集组装核（第 98 批抽出，sync/async 共用）：三节顺序/文案/
 * quiet 判定逐字一致；输入为调用方按原顺序读到的数据。 */
function assembleMorningBrief(input: {
  now: Date;
  sinceMs: number;
  since: string;
  patrol: PatrolScan;
  responsibilities: Responsibility[];
  pending: ReviewItem[];
  dream: string[];
}): Omit<MorningBrief, "text" | "savedPath"> {
  const { now, sinceMs, since, patrol, responsibilities, pending, dream } = input;
  const progress = [...patrol.progress];
  const anomalies = [...patrol.anomalies];
  const decisions: string[] = [];

  // 昨夜进展之二：窗口里完成的责任；异常之二：窗口里过期失效与巡查失败的责任。
  for (const resp of responsibilities) {
    if (inWindow(resp.completed_at, sinceMs)) {
      progress.push(`责任「${resp.name}」已完成，验收标准全过（来源：责任「${resp.name}」）`);
    }
    if (inWindow(resp.expired_at, sinceMs)) {
      anomalies.push(`责任「${resp.name}」已过期失效（来源：责任「${resp.name}」）`);
    }
    if (resp.last_status === "error" && inWindow(resp.last_check, sinceMs)) {
      anomalies.push(`责任「${resp.name}」巡查失败：${(resp.last_summary ?? "").slice(0, 120)}（来源：责任「${resp.name}」）`);
    }
  }

  // 今日待决策：审阅队列里所有待批项（每项都须人批，不由模型代劳）。
  for (const item of pending.slice(0, MAX_DECISIONS_LISTED)) {
    decisions.push(`[${item.source}] ${item.title}（来源：审阅队列 ${item.id}）`);
  }
  if (pending.length > MAX_DECISIONS_LISTED) {
    decisions.push(`另有 ${pending.length - MAX_DECISIONS_LISTED} 项待批未列出，请跑 nyra review list 看全`);
  }

  const quiet = progress.length === 0 && decisions.length === 0 && anomalies.length === 0 && dream.length === 0;
  return {
    date: dateStr(now), since, progress, decisions, anomalies, dream,
    patrolRuns: patrol.patrolRuns, patrolFindings: patrol.patrolFindings, quiet,
  };
}

/**
 * 生成晨间简报（只读拼证据，不调模型、不写业务文件、不对外发）。
 * 窗口起点：opts.since > 上次简报时间 > 24 小时前（取最近者，上限 7 天，避免账本丢了之后无限回溯）。
 * @deprecated 第 98 批登记：async 路径改用 collectMorningBriefAsync；同步版保留兼容。
 * 第 100 批登记：内部 readEvents 同步残余不切，async 版已走 readEventsAsync。
 */
export function collectMorningBrief(
  home: string,
  opts: { since?: string | undefined; now?: Date } = {},
): Omit<MorningBrief, "text" | "savedPath"> {
  const now = opts.now ?? new Date();
  const { sinceMs, since } = briefingWindow(loadBriefingLedger(briefingsPath(home)), opts, now);
  // 昨夜进展与异常之一：窗口里各次巡查的 patrol_report 事件（只读扫描，最多 200 个最新运行）。
  const store = new RunStore(join(nyraHome(home), TASKS_DIR));
  const runs: { state: RunState; events: Record<string, unknown>[] }[] = [];
  for (const state of store.list().slice(0, MAX_RUNS_SCANNED)) {
    if (!inWindow(state.created_at, sinceMs)) continue;
    runs.push({ state, events: store.readEvents(state.run_id) });
  }
  return assembleMorningBrief({
    now,
    sinceMs,
    since,
    patrol: scanPatrolEvents(runs),
    responsibilities: loadResponsibilities(join(nyraHome(home), "responsibilities.json")).responsibilities,
    pending: loadReviewQueue(home).filter((it) => it.status === "pending"),
    // H3：昨夜做梦小结——上次做梦在窗口内时写一节；没做梦或没内容就不写。
    dream: dreamBriefLines(readDreamState(home), sinceMs),
  });
}

/**
 * collectMorningBrief 的 async 等价（第 98 批）：窗口/扫描/组装核
 * 共用，账本/运行/事件/责任/审阅队列/做梦状态全走 async 面；
 * 读取顺序与同步版一致（账本→运行事件→责任→队列→做梦），
 * 报错顺序不变。
 */
export async function collectMorningBriefAsync(
  home: string,
  opts: { since?: string | undefined; now?: Date } = {},
): Promise<Omit<MorningBrief, "text" | "savedPath">> {
  const now = opts.now ?? new Date();
  const { sinceMs, since } = briefingWindow(await loadBriefingLedgerAsync(briefingsPath(home)), opts, now);
  const store = new RunStore(join(nyraHome(home), TASKS_DIR));
  const runs: { state: RunState; events: Record<string, unknown>[] }[] = [];
  for (const state of (await store.listAsync()).slice(0, MAX_RUNS_SCANNED)) {
    if (!inWindow(state.created_at, sinceMs)) continue;
    runs.push({ state, events: await store.readEventsAsync(state.run_id) });
  }
  const patrol = scanPatrolEvents(runs);
  const responsibilities = (await loadResponsibilitiesAsync(join(nyraHome(home), "responsibilities.json"))).responsibilities;
  const pending = (await loadReviewQueueAsync(home)).filter((it) => it.status === "pending");
  const dream = dreamBriefLines(await readDreamStateAsync(home), sinceMs);
  return assembleMorningBrief({ now, sinceMs, since, patrol, responsibilities, pending, dream });
}

/** 简报存盘路径（带日期，同一天重跑会覆盖当天的那一份）。 */
export function briefingFilePath(home: string, date: string): string {
  return join(nyraHome(home), BRIEFINGS_DIR, `${date}.md`);
}

/** @deprecated 第 98 批登记：async 路径改用 latestBriefingPathAsync；同步版保留兼容。 */
export function latestBriefingPath(home: string): string | null {
  const dir = join(nyraHome(home), BRIEFINGS_DIR);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
  return files.length ? join(dir, files[files.length - 1]!) : null;
}

/** latestBriefingPath 的 async 等价（第 98 批）：目录不存在回 null
 * 口径一致（其余读失败照样抛）。 */
export async function latestBriefingPathAsync(home: string): Promise<string | null> {
  const dir = join(nyraHome(home), BRIEFINGS_DIR);
  let names: string[];
  try {
    names = await readdirAsync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw err;
  }
  const files = names.filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
  return files.length ? join(dir, files[files.length - 1]!) : null;
}

/**
 * 生成并交付一份晨间简报：先记证据链（证据文件里留全文），再汇报。
 * 无事安静时（quiet）：不写收件箱、不建 task 记录、不发消息，只留一条审计，
 * 账本照常推进窗口。交付时收件箱只写一条 ≤200 字的指针，正文在简报文件里。
 */
type MorningBriefPlan = {
  now: Date;
  collected: Omit<MorningBrief, "text" | "savedPath">;
  brief: MorningBrief;
  evidenceText: string;
};

/** 简报组装核（第 98 批抽出，sync/async 共用）：正文+证据文本口径逐字一致。 */
function planFromCollected(
  now: Date,
  collected: Omit<MorningBrief, "text" | "savedPath">,
): MorningBriefPlan {
  const brief: MorningBrief = {
    ...collected,
    text: "",
    savedPath: null,
  };
  brief.text = collected.quiet
    ? `# 晨间简报 ${collected.date}\n\n无事安静：窗口内无进展、无待决策、无异常，未打扰。\n`
    : renderBriefingText(brief, now);
  const evidenceText = [
    `晨间简报 ${collected.date}（quiet=${collected.quiet}）`,
    `窗口：${collected.since}`,
    `进展 ${collected.progress.length} 条、待决策 ${collected.decisions.length} 项、异常 ${collected.anomalies.length} 条`,
    ``,
    brief.text,
  ].join("\n");
  return { now, collected, brief, evidenceText };
}

function planMorningBrief(
  home: string,
  opts: { since?: string | undefined; now?: Date },
): MorningBriefPlan {
  const now = opts.now ?? new Date();
  return planFromCollected(now, collectMorningBrief(home, opts));
}

async function planMorningBriefAsync(
  home: string,
  opts: { since?: string | undefined; now?: Date },
): Promise<MorningBriefPlan> {
  const now = opts.now ?? new Date();
  return planFromCollected(now, await collectMorningBriefAsync(home, opts));
}

/** 简报收件箱指针文案核（第 98 批抽出，sync/async 共用，逐字一致）。 */
function briefingInboxSummary(collected: Omit<MorningBrief, "text" | "savedPath">): string {
  return `晨间简报（${collected.date}）：进展 ${collected.progress.length} 条、待决策 ${collected.decisions.length} 项、异常 ${collected.anomalies.length} 条，详见简报文件。`;
}

/** 简报交付收尾同步核：证据记完后的落盘/收件箱/账本推进。
 * 第 100 批登记：内部 appendInbox 同步残余不切，async 核已走 appendInboxAsync。 */
function finishMorningBriefLocked(
  home: string,
  plan: MorningBriefPlan,
): MorningBrief {
  const { now, collected, brief } = plan;
  if (!collected.quiet) {
    const dir = join(nyraHome(home), BRIEFINGS_DIR);
    mkdirSync(dir, { recursive: true });
    const path = briefingFilePath(home, collected.date);
    writeFileSync(path, brief.text, { encoding: "utf-8", mode: 0o600 });
    brief.savedPath = path;
    appendInbox(
      `briefing-${collected.date}`,
      "briefing",
      briefingInboxSummary(collected),
      home,
    );
  }
  saveBriefingLedger({ last_brief_at: now.toISOString() }, briefingsPath(home));
  return brief;
}

/**
 * 简报交付收尾 async 核（第 98 批）：落盘顺序与同步版逐字一致——
 * 非 quiet 先写简报文件（0600）、再 appendInboxAsync、最后推进
 * 账本；quiet 只推进账本。
 */
async function finishMorningBriefAsyncLocked(
  home: string,
  plan: MorningBriefPlan,
): Promise<MorningBrief> {
  const { now, collected, brief } = plan;
  if (!collected.quiet) {
    const dir = join(nyraHome(home), BRIEFINGS_DIR);
    await mkdirAsync(dir, { recursive: true });
    const path = briefingFilePath(home, collected.date);
    await writeFileAsync(path, brief.text, { encoding: "utf-8", mode: 0o600 });
    brief.savedPath = path;
    await appendInboxAsync(
      `briefing-${collected.date}`,
      "briefing",
      briefingInboxSummary(collected),
      home,
    );
  }
  await saveBriefingLedgerAsync({ last_brief_at: now.toISOString() }, briefingsPath(home));
  return brief;
}

// 112 交付段跨进程锁，114 扩到整单：收集→证据→文件→收件箱→账本
// 同锁（sync/async 同锁、基目录 canonical），跨进程并发不再各收一份
// 同窗口简报重复交付/重复记证据，后到者等先到者推进账本后再收
// （窗口随之推进）。收集扫描有界（≤200 运行），锁等待/ stale 相应
// 放宽；锁序 briefing→inbox，拿不到超时明示抛错。
export const BRIEFING_LOCK_TIMEOUT_MS = 60_000;
export const BRIEFING_LOCK_STALE_MS = 120_000;
const briefingLockOpts = { label: "晨间简报", timeoutMs: BRIEFING_LOCK_TIMEOUT_MS, staleMs: BRIEFING_LOCK_STALE_MS };

/** 同 home async 简报互斥链（98）：按 home 串行整单，防并发两单
 * 交错覆盖账本；112 起交付段另有跨进程锁。109 键改别名同链。 */
const briefingAsyncChains = new Map<string, Promise<unknown>>();
function withBriefingAsyncChain<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalPathKey(nyraHome(home));
  const prev = briefingAsyncChains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  briefingAsyncChains.set(key, run.then(() => undefined, () => undefined));
  return run;
}

/** @deprecated 第 98 批登记：async 路径改用 buildMorningBriefAsync；同步版保留兼容。 */
export function buildMorningBrief(
  home: string,
  opts: { since?: string | undefined; now?: Date } = {},
): MorningBrief {
  return withFileLock(canonicalizePath(nyraHome(home)), "briefing", () => {
    const plan = planMorningBrief(home, opts);
    // 先记证据链：全文进 evidence/briefing/，只记元数据与来源，不记目标全文以外的东西。
    new EvidenceStore(join(nyraHome(home), "evidence"), "briefing").save(
      "briefing",
      `briefing://${plan.collected.date}`,
      plan.evidenceText,
    );
    return finishMorningBriefLocked(home, plan);
  }, briefingLockOpts);
}

/**
 * buildMorningBrief 的 async 等价（第 97 批证据点、第 98 批收集落盘
 * 收口）：收集/交付全走 async 面，证据走 createAsync+saveAsync，
 * 同 home 整单串行链；顺序（收集→证据→文件→收件箱→账本）不变。
 */
export async function buildMorningBriefAsync(
  home: string,
  opts: { since?: string | undefined; now?: Date } = {},
): Promise<MorningBrief> {
  return withBriefingAsyncChain(home, () =>
    withFileLockAsync(canonicalizePath(nyraHome(home)), "briefing", async () => {
      const plan = await planMorningBriefAsync(home, opts);
      // 先记证据链：全文进 evidence/briefing/，只记元数据与来源，不记目标全文以外的东西。
      await (await EvidenceStore.createAsync(join(nyraHome(home), "evidence"), "briefing")).saveAsync(
        "briefing",
        `briefing://${plan.collected.date}`,
        plan.evidenceText,
      );
      return finishMorningBriefAsyncLocked(home, plan);
    }, briefingLockOpts));
}
