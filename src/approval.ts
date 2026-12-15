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
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ALWAYS_ASK_TOOLS } from "./mode.ts";
import type { PhoneScreenSnapshot } from "./phone.ts";
import { APPROVAL_CARD_WAIT_MS } from "./hub.ts";
import { recordStandaloneEvent } from "./runs.ts";
import { scheduleCoalescedFsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";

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
  renameSync(tmp, path);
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
export type ApprovalCardStatus = "pending" | ApprovalCardDecision;

export interface ApprovalCard {
  approvalId: string;
  tool: string;
  summary: string;
  target: string | null;
  /** 提问的那台设备（锁屏卡就出现在它上面）。 */
  originDevice: string;
  status: ApprovalCardStatus;
  createdAt: string;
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
    scheduleCoalescedFsync(path);
  } catch (err) {
    // 第 45 批：删掉 append 失败时 writeFileSync 整本截断的
    // fallback——那会把全部历史审批卡账删到只剩本条。审批卡是
    // 状态账不是纯审计，写不进去就抛错让调用方知道卡没落盘
    // （fail-closed），同时 stderr 警告留痕。
    warnAuditWriteFailure(APPROVAL_CARDS_FILE, err);
    throw new Error(`审批卡账本写入失败（${APPROVAL_CARDS_FILE}）：${err instanceof Error ? err.message : String(err)}；本次审批卡没有落盘，请检查账本目录权限后重试`);
  }
}

/** 建一张锁屏审批卡：不用打开 App 就能批（允许 / 拒绝 / 停止）。 */
export function createApprovalCard(home: string, input: {
  tool: string;
  summary: string;
  target?: string | null;
  originDevice: string;
}): ApprovalCard {
  const card: ApprovalCard = {
    approvalId: randomUUID(),
    tool: input.tool,
    summary: input.summary,
    target: input.target ?? null,
    originDevice: input.originDevice,
    status: "pending",
    createdAt: new Date().toISOString(),
    decidedAt: null,
    decidedBy: null,
  };
  appendApprovalCard(home, card);
  return card;
}

/** 决定一张卡；已决定的卡不再改（第二次决定返回 null）。 */
export function decideApprovalCard(
  home: string,
  approvalId: string,
  decision: ApprovalCardDecision,
  decidedBy = "user",
): ApprovalCard | null {
  const cards = readApprovalCards(home);
  const card = cards.find((c) => c.approvalId === approvalId);
  if (!card || card.status !== "pending") return null;
  const updated: ApprovalCard = { ...card, status: decision, decidedAt: new Date().toISOString(), decidedBy };
  appendApprovalCard(home, updated);
  recordStandaloneEvent(home, "approval_card_decided", {
    approval_id: updated.approvalId,
    decision: updated.status,
  });
  return updated;
}

export function pendingApprovalCards(home: string): ApprovalCard[] {
  return readApprovalCards(home).filter((c) => c.status === "pending");
}

/** 审批卡最长等多久（115 秒，见 hub.ts 的 APPROVAL_CARD_WAIT_MS）。 */
export { APPROVAL_CARD_WAIT_MS };
