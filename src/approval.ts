// src/approval.ts — 审批套件（Poki 第 2 件 + Mika P5 交接 + nanoMuse 审批回原设备）。
//
// 1. 审批绑定：一次审批只绑定一个动作 + 一个 App + 一组所见控件；
//    App 变了、控件的文字/类型变了、控件少了或多了，都重问。
// 2. 倒计时读数例外：读数变小且符合经过的秒数才放行，变大就重问。
// 3. 自动分类器：Permissive / Balanced / Strict / Ask All 四档，默认关。
//    分类器只是“建议放行”的另一只手——它批不了敏感工具，批不了被保护
//    的文件，警告一旦出现它也失效；最终放行仍由 checkApproval 里的硬护栏
//    决定。本批先给规则版分类器（按档位与工具风险判定），模型版由调用方
//    通过 ctx.autoClassifier.decide 注入。
// 4. 交接 Done 环：交接后等用户点 Done，最长 10 分钟；Done 后重截图，
//    并告诉模型“用户接手了一会，再看一遍”；超时则作废。
// 5. 锁屏审批卡：不用打开 App 也能批（允许 / 拒绝 / 停止），等最多 115 秒。
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ALWAYS_ASK_TOOLS } from "./mode.ts";
import type { PhoneScreenSnapshot } from "./phone.ts";
import { APPROVAL_CARD_WAIT_MS } from "./hub.ts";
import { recordStandaloneEvent } from "./runs.ts";
import { atomicWriteFileSync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { withFileLock } from "./fileLock.ts";
import { approvalCardTtlMs, limitFromEnv } from "./resourceLimits.ts";

// ---------------------------------------------------------------- 审批绑定

export interface BoundControl {
  id: string;
  label: string;
  text: string;
  kind: string;
}

export interface ApprovalBinding {
  approvalId: string;
  tool: string;
  /** 动作发生时所在的 App。 */
  app: string;
  /** 动作本身，如 tap / type / submit。 */
  action: string;
  /** 审批时看到的控件集合（id + 文字 + 类型）。 */
  controls: BoundControl[];
  summary: string;
  grantedAt: string;
}

export function bindApproval(input: {
  tool: string;
  app: string;
  action: string;
  controls: BoundControl[];
  summary: string;
}): ApprovalBinding {
  return {
    approvalId: randomUUID(),
    tool: input.tool,
    app: input.app,
    action: input.action,
    controls: input.controls,
    summary: input.summary,
    grantedAt: new Date().toISOString(),
  };
}

export interface BindingCheckResult {
  ok: boolean;
  reason: string;
}

/**
 * 复核审批绑定：App 必须相同，控件集合必须完全一致（id + 文字 + 类型）。
 * 任一变化都重问——审批批的是“在那个屏幕上按那个按钮”，不是“随便按”。
 */
export function verifyApprovalBinding(
  binding: ApprovalBinding,
  current: { app: string; controls: BoundControl[] },
): BindingCheckResult {
  if (current.app !== binding.app) {
    return { ok: false, reason: `App 变了（${binding.app} → ${current.app}），须重问` };
  }
  if (current.controls.length !== binding.controls.length) {
    return { ok: false, reason: `控件数量变了（${binding.controls.length} → ${current.controls.length}），须重问` };
  }
  const byId = new Map(current.controls.map((c) => [c.id, c]));
  for (const c of binding.controls) {
    const now = byId.get(c.id);
    if (!now) return { ok: false, reason: `控件 ${c.id}（${c.label}）不见了，须重问` };
    if (now.text !== c.text) return { ok: false, reason: `控件 ${c.id} 的文字变了（${c.text} → ${now.text}），须重问` };
    if (now.kind !== c.kind) return { ok: false, reason: `控件 ${c.id} 的类型变了（${c.kind} → ${now.kind}），须重问` };
  }
  return { ok: true, reason: "" };
}

/** 从一次读屏快照里取“所见控件”集合，供绑定用。 */
export function controlsFromSnapshot(snapshot: PhoneScreenSnapshot): BoundControl[] {
  return snapshot.elements.map((e) => ({
    id: e.id,
    label: e.text || e.kind,
    text: e.text,
    kind: e.kind,
  }));
}

// ---------------------------------------------------------------- 倒计时读数

/**
 * 倒计时读数一致性：读数变小、且减少的秒数不超过经过的秒数 + 2 秒容差，
 * 才放行；读数变大（倒计时往回走）一律重问——那不是倒计时，是别的数。
 */
export function isCountdownConsistent(
  prev: number,
  now: number,
  elapsedMs: number,
  toleranceMs = 2000,
): boolean {
  if (now > prev) return false;
  const elapsedSec = elapsedMs / 1000;
  const decreasedSec = prev - now;
  return decreasedSec <= elapsedSec + toleranceMs / 1000;
}

// ---------------------------------------------------------------- 自动分类器

export type ClassifierTier = "off" | "permissive" | "balanced" | "strict" | "ask-all";

export type ClassifierDecision = "allow" | "ask" | "deny";

export interface ClassifierInput {
  tool: string;
  summary: string;
  /** 目标：文件路径、URL、命令等。 */
  target?: string | null;
  /** 目标是不是被保护的文件（checkApproval 算好传进来）。 */
  protectedTarget?: boolean;
}

export type AutoClassifier = (input: ClassifierInput) => ClassifierDecision | Promise<ClassifierDecision>;

/**
 * 档位能批什么（规则版）：
 * - ask-all：什么都不批，分类器只记录不决策。
 * - strict：只批写文件 / 改文件（非保护路径）。
 * - balanced：strict + 读网（web_fetch，只读拉网）。
 * - permissive：balanced + 除敏感工具外的所有变更工具。
 * - off：分类器关了，不调用。
 * 敏感工具（ALWAYS_ASK_TOOLS，含 http_post）任何档位都批不了；
 * 被保护的文件任何档位都批不了。
 * 第 52 批 A 区：shell（通用逃生口，命令语义分类器看不全）、
 * save_skill / memory_append（把指令写进长期生效的技能/记忆，
 * 一次误批长期污染）、skill_market_install（第三方内容进本机）
 * 同样任何档位都批不了，只能人工。
 */
export const CLASSIFIER_NEVER_APPROVE_TOOLS: ReadonlySet<string> = new Set([
  "shell",
  "save_skill",
  "memory_append",
  "skill_market_install",
]);

export function classifierMayApprove(tier: ClassifierTier, input: ClassifierInput): boolean {
  if (tier === "off" || tier === "ask-all") return false;
  if (ALWAYS_ASK_TOOLS.has(input.tool)) return false;
  if (CLASSIFIER_NEVER_APPROVE_TOOLS.has(input.tool)) return false;
  if (input.protectedTarget) return false;
  if (tier === "strict") {
    return input.tool === "write_file" || input.tool === "edit_file";
  }
  if (tier === "balanced") {
    if (input.tool === "write_file" || input.tool === "edit_file") return true;
    if (input.tool === "web_fetch") return true;
    return false;
  }
  // permissive：除敏感工具与保护文件外都可批。
  return true;
}

/** 规则版分类器：档位内可批的放行，其余一律交给人问。 */
export function createRuleClassifier(tier: ClassifierTier): AutoClassifier {
  return (input: ClassifierInput): ClassifierDecision => {
    if (tier === "off" || tier === "ask-all") return "ask";
    return classifierMayApprove(tier, input) ? "allow" : "ask";
  };
}

// ---------------------------------------------------------------- 交接 Done 环

export type HandoverSessionStatus = "waiting" | "done" | "timeout" | "abandoned";

/** 交接最长等 10 分钟（Poki handover timeout）。 */
export const HANDOVER_WAIT_MS = 10 * 60 * 1000;

/** 交还后告诉模型的那句话：用户刚接手过，别按交接前的屏幕继续想。 */
export const HANDOVER_RESUME_NOTE = "用户接手了一会，再看一遍";

export interface HandoverSession {
  handoverId: string;
  app: string;
  /** 交接原因（登录 / 验证码 / 支付 / 用户选择 / 权限）。 */
  reason: string;
  detail: string;
  status: HandoverSessionStatus;
  createdAt: string;
  deadlineAt: string;
  doneAt: string | null;
  resumeNote: string | null;
}

export function createHandoverSession(input: {
  app: string;
  reason: string;
  detail: string;
  now?: number;
}): HandoverSession {
  const now = input.now ?? Date.now();
  return {
    handoverId: randomUUID(),
    app: input.app,
    reason: input.reason,
    detail: input.detail,
    status: "waiting",
    createdAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + HANDOVER_WAIT_MS).toISOString(),
    doneAt: null,
    resumeNote: null,
  };
}

/** 用户点了 Done：交还，resumeNote 告诉模型重看一遍。 */
export function markHandoverDone(session: HandoverSession, now = Date.now()): HandoverSession {
  if (session.status !== "waiting") return session;
  return { ...session, status: "done", doneAt: new Date(now).toISOString(), resumeNote: HANDOVER_RESUME_NOTE };
}

/** 超过 10 分钟没点 Done：交接作废，任务不续跑。 */
export function checkHandoverTimeout(session: HandoverSession, now = Date.now()): HandoverSession {
  if (session.status !== "waiting") return session;
  if (now > new Date(session.deadlineAt).getTime()) {
    return { ...session, status: "timeout" };
  }
  return session;
}

export function abandonHandover(session: HandoverSession): HandoverSession {
  if (session.status !== "waiting") return session;
  return { ...session, status: "abandoned" };
}

// Done 信号文件：手机端 / 桥在用户点 Done 后写这个文件（与 phone-stop.json 同一做法）。
const HANDOVER_DONE_FILE = "phone-handover-done.json";

export function writeHandoverDoneSignal(home: string, handoverId: string): void {
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, HANDOVER_DONE_FILE);
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ handover_id: handoverId, done: true, at: new Date().toISOString() }) + "\n", { mode: 0o600 });
  renameRetrySync(tmp, path);
}

export function readHandoverDoneSignal(home: string, handoverId: string): boolean {
  const path = join(home, ".nyra", HANDOVER_DONE_FILE);
  if (!existsSync(path)) return false;
  try {
    const data = JSON.parse(readFileSync(path, "utf-8")) as { handover_id?: string; done?: boolean };
    return data.handover_id === handoverId && data.done === true;
  } catch {
    return false;
  }
}

/**
 * 等用户点 Done：每 500ms 看一次信号文件，最多等到 deadline。
 * 返回 "done" 或 "timeout"；信号回调由调用方注入（测试用假信号，不碰文件）。
 */
export async function waitForHandoverDone(
  session: HandoverSession,
  signal: () => boolean,
  now: () => number = Date.now,
): Promise<"done" | "timeout"> {
  const deadline = new Date(session.deadlineAt).getTime();
  while (true) {
    if (signal()) return "done";
    if (now() >= deadline) return "timeout";
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** 输入动作遇上密码框：输入自动变交接（Poki secure-field 规则），别替用户输密码。 */
export function typeActionNeedsHandover(snapshot: PhoneScreenSnapshot, elementId: string): boolean {
  const el = snapshot.elements.find((e) => e.id === elementId);
  if (!el) return false;
  return el.kind === "password";
}

// ---------------------------------------------------------------- 锁屏审批卡

export type ApprovalCardDecision = "allowed" | "denied" | "stopped";
/** expired（第 59 批）：pending 超 TTL 的终态，不得再批准。 */
export type ApprovalCardStatus = "pending" | ApprovalCardDecision | "expired";

export interface ApprovalCard {
  approvalId: string;
  tool: string;
  summary: string;
  target: string | null;
  /** 提问的那台设备（锁屏卡就出现在它上面）。 */
  originDevice: string;
  status: ApprovalCardStatus;
  createdAt: string;
  /** 第 59 批：pending 过期时刻（createdAt+TTL，默认 15 分钟，
   * NYRA_LIMIT_APPROVAL_CARD_TTL_MS，与 Hub 审批 expiresAt 同
   * 口径）；旧账本没有这个字段，过期判断按 createdAt+TTL 推导
   * （approvalCardExpiresAtMs）。 */
  expiresAt?: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

const APPROVAL_CARDS_FILE = "approval-cards.jsonl";

export function readApprovalCards(home: string): ApprovalCard[] {
  const path = join(home, ".nyra", APPROVAL_CARDS_FILE);
  if (!existsSync(path)) return [];
  // 账本是 append-only：同一 approvalId 有多条记录时，后一条覆盖前一条。
  const latest = new Map<string, ApprovalCard>();
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const card = JSON.parse(t) as ApprovalCard;
      latest.set(card.approvalId, card);
    } catch {
      continue;
    }
  }
  return [...latest.values()];
}

function appendApprovalCard(home: string, card: ApprovalCard): void {
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, APPROVAL_CARDS_FILE);
  try {
    appendFileSync(path, JSON.stringify(card) + "\n", { mode: 0o600 });
    void scheduleCoalescedFsyncAsync(path);
  } catch (err) {
    // 第 45 批：删掉 append 失败时 writeFileSync 整本截断的
    // fallback——那会把全部历史审批卡账删到只剩本条。审批卡是
    // 状态账不是纯审计，写不进去就抛错让调用方知道卡没落盘
    // （fail-closed），同时 stderr 警告留痕。
    warnAuditWriteFailure(APPROVAL_CARDS_FILE, err);
    throw new Error(`审批卡账本写入失败（${APPROVAL_CARDS_FILE}）：${err instanceof Error ? err.message : String(err)}；本次审批卡没有落盘，请检查账本目录权限后重试`);
  }
}

/** 卡的过期时刻（ms）：新账本读 expiresAt，旧 pending 没有该字段时按 createdAt+TTL 推导（与 Hub hubApprovalExpiresAtMs 同口径）。 */
export function approvalCardExpiresAtMs(card: ApprovalCard): number {
  const declared = card.expiresAt ? Date.parse(card.expiresAt) : Number.NaN;
  if (Number.isFinite(declared)) return declared;
  const created = Date.parse(card.createdAt);
  const base = Number.isFinite(created) ? created : 0;
  return base + approvalCardTtlMs();
}

/** pending 卡是否已过 TTL（终态不算过期，终态不可迁出）。时钟注入不断墙钟。 */
export function isApprovalCardExpired(card: ApprovalCard, now = Date.now()): boolean {
  return card.status === "pending" && now >= approvalCardExpiresAtMs(card);
}

/**
 * 锁内过期收尾（第 59 批，调用方须已持 approval-cards 锁）：
 * 过 TTL 的 pending 追加 expired 终态行（decidedBy 置 null，
 * 不冒充用户决定），只追加不改旧行。返回收尾后的卡列表与
 * 本次过期数，create/decide/pending 在同锁内先收尾再判，
 * 过期卡不得批准、也不再出现在 pending 列表。
 */
function sweepExpiredApprovalCardsLocked(home: string, now: number): { cards: ApprovalCard[]; expired: number } {
  let expired = 0;
  const cards = readApprovalCards(home).map((card) => {
    if (!isApprovalCardExpired(card, now)) return card;
    const next: ApprovalCard = { ...card, status: "expired", decidedAt: new Date(now).toISOString(), decidedBy: null };
    appendApprovalCard(home, next);
    expired += 1;
    return next;
  });
  return { cards, expired };
}

/**
 * 审批卡账本压缩（第 58 批状态账本保留）：按 approvalId 去重
 * （只留每张卡最新一条，旧 pending 行与重复决定行删掉）；
 * pending 与未知 status 全留（非终态永不删），终态
 * （allowed/denied/stopped/expired，第 59 批 expired 入终态）
 * 按决定时间只留最新 keep 张，默认
 * 1000，机主可调 NYRA_LIMIT_APPROVAL_CARDS_KEEP（下限钳 10）。
 * 坏行/无 id 行原样保留。自动触发（create/decide 写后）须能删
 * 的行数攒够 max(10, keep/10) 才真重写，防每决定一张就全量
 * 重写；显式 compactApprovalCards 不看攒量、能删就压。调用方
 * 须已持 approval-cards 锁；重写原子写 sync 档 0600。账本是
 * 符号链接时不压（不拿 rename 换掉链接本身）。返回删掉的行数。
 */
function compactApprovalCardsLocked(home: string, force: boolean): number {
  const path = join(home, ".nyra", APPROVAL_CARDS_FILE);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return 0;
  const keep = limitFromEnv("APPROVAL_CARDS_KEEP", 1000, 10, 10_000_000);
  const lines = readFileSync(path, "utf-8").split("\n");
  const latest = new Map<string, { index: number; card: ApprovalCard }>();
  let nonBlank = 0;
  lines.forEach((line, index) => {
    const t = line.trim();
    if (!t) return;
    nonBlank += 1;
    try {
      const card = JSON.parse(t) as ApprovalCard;
      if (card && typeof card === "object" && typeof card.approvalId === "string") {
        latest.set(card.approvalId, { index, card });
      }
    } catch { /* 坏行原样保留 */ }
  });
  const terminal = [...latest.values()].filter(({ card }) =>
    card.status === "allowed" || card.status === "denied" || card.status === "stopped" || card.status === "expired");
  const newestFirst = [...terminal].sort((a, b) => {
    const atA = a.card.decidedAt || a.card.createdAt || "";
    const atB = b.card.decidedAt || b.card.createdAt || "";
    return atA === atB ? b.index - a.index : atA < atB ? 1 : -1;
  });
  const dropIds = new Set(newestFirst.slice(keep).map(({ card }) => card.approvalId));
  const keepIndexes = new Set<number>();
  lines.forEach((line, index) => {
    const t = line.trim();
    if (!t) return;
    try {
      const card = JSON.parse(t) as ApprovalCard;
      if (!card || typeof card !== "object" || typeof card.approvalId !== "string") {
        keepIndexes.add(index); // 坏形状行原样保留
        return;
      }
      if (latest.get(card.approvalId)?.index === index && !dropIds.has(card.approvalId)) {
        keepIndexes.add(index);
      }
    } catch {
      keepIndexes.add(index); // 坏行原样保留
    }
  });
  const removed = nonBlank - keepIndexes.size;
  if (removed <= 0) return 0;
  if (!force && removed < Math.max(10, Math.ceil(keep / 10))) return 0;
  const kept = lines.filter((_line, index) => keepIndexes.has(index));
  atomicWriteFileSync(path, kept.length ? kept.join("\n") + "\n" : "", { durability: "sync", mode: 0o600 });
  return removed;
}

/** 写后自动压缩：失败只 stderr 警告，不拦建卡/决定本身（卡已落盘）。 */
function autoCompactApprovalCardsLocked(home: string): void {
  try {
    compactApprovalCardsLocked(home, false);
  } catch (err) {
    process.stderr.write(`警告：审批卡账本压缩失败（${APPROVAL_CARDS_FILE}）：${err instanceof Error ? err.message : String(err)}；卡本身已落盘，账本暂未压缩。\n`);
  }
}

/** 审批卡锁：先按 0700 建 .nyra 再拿锁（锁目录创建不能把目录权限放宽）。 */
function withApprovalCardsLock<T>(home: string, fn: () => T): T {
  mkdirSync(join(home, ".nyra"), { recursive: true, mode: 0o700 });
  return withFileLock(join(home, ".nyra"), "approval-cards", fn, { label: "审批卡账本" });
}

/** 显式压缩审批卡账本（与 create/decide 同一把 approval-cards 锁）。返回删掉的行数。 */
export function compactApprovalCards(home: string): number {
  return withApprovalCardsLock(home, () => compactApprovalCardsLocked(home, true));
}

/** 建一张锁屏审批卡：不用打开 App 就能批（允许 / 拒绝 / 停止）。now 为时钟注入（第 59 批，测试不断墙钟）。 */
export function createApprovalCard(home: string, input: {
  tool: string;
  summary: string;
  target?: string | null;
  originDevice: string;
  now?: number;
}): ApprovalCard {
  const now = input.now ?? Date.now();
  const card: ApprovalCard = {
    approvalId: randomUUID(),
    tool: input.tool,
    summary: input.summary,
    target: input.target ?? null,
    originDevice: input.originDevice,
    status: "pending",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + approvalCardTtlMs()).toISOString(),
    decidedAt: null,
    decidedBy: null,
  };
  // 第 58 批：追加与压缩同锁，多进程建卡/决定/压缩不互相覆盖。
  // 第 59 批：同锁先把过期 pending 收尾成 expired 再追加新卡，
  // 账本里不长期挂着假 pending。
  withApprovalCardsLock(home, () => {
    sweepExpiredApprovalCardsLocked(home, now);
    appendApprovalCard(home, card);
    autoCompactApprovalCardsLocked(home);
  });
  return card;
}

/** 显式过期收尾（与 create/decide 同一把 approval-cards 锁）。返回本次标 expired 的张数。 */
export function sweepExpiredApprovalCards(home: string, now = Date.now()): number {
  if (!existsSync(join(home, ".nyra", APPROVAL_CARDS_FILE))) return 0;
  return withApprovalCardsLock(home, () => {
    const { expired } = sweepExpiredApprovalCardsLocked(home, now);
    if (expired > 0) autoCompactApprovalCardsLocked(home);
    return expired;
  });
}

/**
 * 决定一张卡；已决定的卡不再改（第二次决定返回 null）。
 * 第 59 批：过期 pending 不得批准——decide 时同锁先过期收尾
 * （目标卡过期即追加 expired 终态行），再判，返回 null（与已
 * 决定同口径，与 Hub decideHubApproval 对齐）。now 为时钟注入。
 */
export function decideApprovalCard(
  home: string,
  approvalId: string,
  decision: ApprovalCardDecision,
  decidedBy = "user",
  now = Date.now(),
): ApprovalCard | null {
  // 第 58 批：读-判-追加-压缩同锁（并发双决定只有先到者落盘）；
  // 运行事件镜像在锁外记，不拿锁等它建 run 目录。
  const updated = withApprovalCardsLock(home, () => {
    const { cards } = sweepExpiredApprovalCardsLocked(home, now);
    const card = cards.find((c) => c.approvalId === approvalId);
    if (!card || card.status !== "pending") return null;
    const next: ApprovalCard = { ...card, status: decision, decidedAt: new Date(now).toISOString(), decidedBy };
    appendApprovalCard(home, next);
    autoCompactApprovalCardsLocked(home);
    return next;
  });
  if (!updated) return null;
  recordStandaloneEvent(home, "approval_card_decided", {
    approval_id: updated.approvalId,
    decision: updated.status,
  });
  return updated;
}

/**
 * 待批卡列表（第 59 批）：先同锁过期收尾再列，过期卡标
 * expired 落盘且不出现在列表里（不再是假 pending）。
 * readApprovalCards 仍是纯读原始账本，不收尾。now 为时钟注入。
 */
export function pendingApprovalCards(home: string, now = Date.now()): ApprovalCard[] {
  if (!existsSync(join(home, ".nyra", APPROVAL_CARDS_FILE))) return [];
  return withApprovalCardsLock(home, () => {
    const { cards, expired } = sweepExpiredApprovalCardsLocked(home, now);
    if (expired > 0) autoCompactApprovalCardsLocked(home);
    return cards.filter((c) => c.status === "pending");
  });
}

/** 审批卡最长等多久（115 秒，见 hub.ts 的 APPROVAL_CARD_WAIT_MS）。 */
export { APPROVAL_CARD_WAIT_MS };
