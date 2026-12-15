// tests/node/test-approval-suite.test.ts — 第 3 批审批套件（Poki 第 2/3/4/11 件
// + Mika P5 交接）：审批绑定、倒计时读数、自动分类器四档、交接 Done 环、
// 锁屏审批卡、密码框输入变交接。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  abandonHandover,
  bindApproval,
  checkHandoverTimeout,
  classifierMayApprove,
  controlsFromSnapshot,
  createApprovalCard,
  createHandoverSession,
  createRuleClassifier,
  decideApprovalCard,
  isCountdownConsistent,
  markHandoverDone,
  pendingApprovalCards,
  readHandoverDoneSignal,
  typeActionNeedsHandover,
  verifyApprovalBinding,
  waitForHandoverDone,
  writeHandoverDoneSignal,
  HANDOVER_RESUME_NOTE,
  type BoundControl,
} from "../../src/approval.ts";
import type { PhoneScreenSnapshot } from "../../src/phone.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function snapshot(app: string, controls: { id: string; text: string; kind: "button" | "input" | "password" | "text" }[]): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: "com.example", name: app },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: controls.map((c) => ({
      id: c.id, text: c.text,
      bounds: { left: 0, top: 0, right: 100, bottom: 50 },
      clickable: true, kind: c.kind,
    })),
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

// —— 审批绑定 ——

test("A1 审批绑定：App 与控件完全一致才放行，任一变化重问", () => {
  const snap = snapshot("微信", [
    { id: "btn-pay", text: "确认支付", kind: "button" },
    { id: "txt-amount", text: "¥99", kind: "text" },
  ]);
  const controls: BoundControl[] = controlsFromSnapshot(snap);
  const binding = bindApproval({ tool: "phone_tap", app: "微信", action: "tap", controls, summary: "点确认支付" });
  expect(verifyApprovalBinding(binding, { app: "微信", controls }).ok).toBe(true);
  // App 变了。
  expect(verifyApprovalBinding(binding, { app: "支付宝", controls }).ok).toBe(false);
  // 控件文字变了。
  const changedText = controls.map((c) => (c.id === "txt-amount" ? { ...c, text: "¥199" } : c));
  const r1 = verifyApprovalBinding(binding, { app: "微信", controls: changedText });
  expect(r1.ok).toBe(false);
  expect(r1.reason).toContain("文字变了");
  // 控件少了。
  expect(verifyApprovalBinding(binding, { app: "微信", controls: controls.slice(0, 1) }).ok).toBe(false);
  // 控件多了。
  expect(verifyApprovalBinding(binding, { app: "微信", controls: [...controls, { id: "btn-x", label: "x", text: "x", kind: "button" }] }).ok).toBe(false);
  // 控件类型变了。
  const changedKind = controls.map((c) => (c.id === "btn-pay" ? { ...c, kind: "text" } : c));
  expect(verifyApprovalBinding(binding, { app: "微信", controls: changedKind }).ok).toBe(false);
});

// —— 倒计时读数 ——

test("A2 倒计时读数：变小且符合经过的秒数才放行，变大就重问", () => {
  // 60 → 55，过了 5 秒：放行。
  expect(isCountdownConsistent(60, 55, 5000)).toBe(true);
  // 60 → 50，过了 5 秒：减少 10 秒，超了 5 + 2 容差：不放行。
  expect(isCountdownConsistent(60, 50, 5000)).toBe(false);
  // 60 → 61（变大）：不放行。
  expect(isCountdownConsistent(60, 61, 5000)).toBe(false);
  // 60 → 60，没变：放行。
  expect(isCountdownConsistent(60, 60, 5000)).toBe(true);
});

// —— 自动分类器四档 ——

test("A3 分类器四档：off/ask-all 什么都不批；strict 只批写文件；balanced 加读网；permissive 除敏感工具外都批", () => {
  expect(classifierMayApprove("off", { tool: "write_file", summary: "写" })).toBe(false);
  expect(classifierMayApprove("ask-all", { tool: "write_file", summary: "写" })).toBe(false);
  expect(classifierMayApprove("strict", { tool: "write_file", summary: "写" })).toBe(true);
  expect(classifierMayApprove("strict", { tool: "shell", summary: "跑" })).toBe(false);
  expect(classifierMayApprove("balanced", { tool: "write_file", summary: "写" })).toBe(true);
  expect(classifierMayApprove("balanced", { tool: "web_fetch", summary: "读" })).toBe(true);
  expect(classifierMayApprove("balanced", { tool: "shell", summary: "跑" })).toBe(false);
  // 第 52 批 A 区：shell 任何档位都批不了（通用逃生口，只能人工）。
  expect(classifierMayApprove("permissive", { tool: "shell", summary: "跑" })).toBe(false);
  expect(classifierMayApprove("permissive", { tool: "save_skill", summary: "存" })).toBe(false);
  expect(classifierMayApprove("permissive", { tool: "skill_market_install", summary: "装" })).toBe(false);
  // 任何档位都批不了敏感工具与保护文件（http_post 是常问集工具，分类器批不了）。
  expect(classifierMayApprove("permissive", { tool: "gmail_send", summary: "发" })).toBe(false);
  expect(classifierMayApprove("permissive", { tool: "http_post", summary: "发", target: "https://api.github.com/x" })).toBe(false);
  expect(classifierMayApprove("permissive", { tool: "write_file", summary: "写", protectedTarget: true })).toBe(false);
  // 规则版分类器：可批的放行，其余问人。
  expect(createRuleClassifier("strict")({ tool: "write_file", summary: "写" })).toBe("allow");
  expect(createRuleClassifier("strict")({ tool: "shell", summary: "跑" })).toBe("ask");
  expect(createRuleClassifier("ask-all")({ tool: "write_file", summary: "写" })).toBe("ask");
});

// —— 交接 Done 环 ——

test("A4 交接 Done：点 Done 后交还并带“再看一遍”的提示；10 分钟没点就超时作废", async () => {
  const now = Date.now();
  const session = createHandoverSession({ app: "微信", reason: "支付", detail: "须用户支付", now });
  expect(session.status).toBe("waiting");
  const done = markHandoverDone(session, now + 60 * 1000);
  expect(done.status).toBe("done");
  expect(done.resumeNote).toBe(HANDOVER_RESUME_NOTE);
  // 已 Done 的不再变。
  expect(markHandoverDone(done, now + 120 * 1000).status).toBe("done");
  // 超时：10 分钟没点 Done。
  const waiting = createHandoverSession({ app: "微信", reason: "登录", detail: "须用户登录", now });
  expect(checkHandoverTimeout(waiting, now + 9 * 60 * 1000).status).toBe("waiting");
  expect(checkHandoverTimeout(waiting, now + 11 * 60 * 1000).status).toBe("timeout");
  // 放弃。
  expect(abandonHandover(waiting).status).toBe("abandoned");
});

test("A5 交接等待：信号一到就 Done；等不到就 timeout", async () => {
  const now = Date.now();
  const session = createHandoverSession({ app: "微信", reason: "验证码", detail: "须用户填码", now });
  let signal = false;
  setTimeout(() => { signal = true; }, 100);
  expect(await waitForHandoverDone(session, () => signal)).toBe("done");
  // 短 deadline 的会话：信号一直不来，超时。
  const short = { ...createHandoverSession({ app: "微信", reason: "验证码", detail: "须用户填码", now }), deadlineAt: new Date(now + 100).toISOString() };
  expect(await waitForHandoverDone(short, () => false)).toBe("timeout");
});

test("A6 交接 Done 信号文件：写了才能读到，没写读不到", () => {
  const home = tmpHome("approval-a6-");
  expect(readHandoverDoneSignal(home, "h-1")).toBe(false);
  writeHandoverDoneSignal(home, "h-1");
  expect(readHandoverDoneSignal(home, "h-1")).toBe(true);
  expect(readHandoverDoneSignal(home, "h-2")).toBe(false);
});

// —— 密码框输入变交接 ——

test("A7 密码框：输入动作遇上密码框变交接，普通输入框不变", () => {
  const snap = snapshot("微信", [
    { id: "pwd", text: "", kind: "password" },
    { id: "name", text: "张三", kind: "input" },
  ]);
  expect(typeActionNeedsHandover(snap, "pwd")).toBe(true);
  expect(typeActionNeedsHandover(snap, "name")).toBe(false);
  expect(typeActionNeedsHandover(snap, "不存在的元素")).toBe(false);
});

// —— 锁屏审批卡 ——

test("A8 锁屏审批卡：不用开 App 就能批（允许/拒绝/停止），已决定的不再改", () => {
  const home = tmpHome("approval-a8-");
  const card = createApprovalCard(home, {
    tool: "http_post", summary: "发个请求", target: "https://example.com", originDevice: "vivo",
  });
  expect(card.status).toBe("pending");
  expect(pendingApprovalCards(home)).toHaveLength(1);
  const decided = decideApprovalCard(home, card.approvalId, "allowed");
  expect(decided?.status).toBe("allowed");
  expect(decided?.decidedAt).not.toBeNull();
  expect(pendingApprovalCards(home)).toHaveLength(0);
  expect(decideApprovalCard(home, card.approvalId, "denied")).toBeNull();
  // 停止是第三种决定：整个任务停下，不只是拒绝这一次。
  const card2 = createApprovalCard(home, { tool: "shell", summary: "跑命令", originDevice: "vivo" });
  expect(decideApprovalCard(home, card2.approvalId, "stopped")?.status).toBe("stopped");
  expect(decideApprovalCard(home, "不存在的 id", "allowed")).toBeNull();
});
