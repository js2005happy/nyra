// tests/node/test-batch71-gmail-seen-cancel.test.ts — 第 71 批 D：
// Gmail 轮询取消/失败不记 seen。两条轮询线同口径：
// - 事件触发 pollGmailTriggers（src/eventTriggers.ts）；
// - 邮件入口 pollMailInbox（src/mailInbox.ts，本批补 signal）。
// seen 只在成功派发（或明确决定跳过）后记；取消/限流/读失败/派发
// 抛错的邮件不记 seen、下轮重处理；整轮未跑完不推进 lastPollAt；
// 已派发的靠投递记录/入队账本去重，不重复入队。
// 全部假 Gmail 源注入，不连真网、不调模型；派发用真实 addTask（临时 home）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateEventTrigger, saveEventTriggers, eventTriggersPath,
  pollGmailTriggers, saveGmailPollState, loadGmailPollState,
  resetEventDispatchRateLimit, type EventTrigger,
} from "../../src/eventTriggers.ts";
import {
  saveMailInboxSettings, pollMailInbox, loadMailInboxPollState,
  saveMailInboxPollState, loadMailInboxRuns, type MailInboxSettings,
} from "../../src/mailInbox.ts";
import { RunStore } from "../../src/runs.ts";
import { listTasks } from "../../src/tasks.ts";
import type { GmailMessage, GmailMessageSummary, GmailTransport } from "../../src/connectors/gmail.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b71-"));
}

function summary(id: string, subject: string, from = "a@example.com"): GmailMessageSummary {
  return {
    id, threadId: `th-${id}`, from, to: "me@example.com", subject,
    date: "2026-12-16T08:00:00Z", snippet: "摘要", labels: ["INBOX"],
  };
}

interface StubHooks {
  onSearch?: () => void;
  onGet?: (id: string) => void;
  failGet?: Set<string>;
}

function stubTransport(messages: GmailMessageSummary[], hooks: StubHooks = {}): GmailTransport {
  return {
    search: async () => { hooks.onSearch?.(); return { messages }; },
    get: async (id: string) => {
      hooks.onGet?.(id);
      if (hooks.failGet?.has(id)) throw new Error("读信失败");
      const s = messages.find((m) => m.id === id)!;
      const msg: GmailMessage = { ...s, bodyText: `正文 ${id}` };
      return msg;
    },
    send: async () => { throw new Error("not used"); },
    createDraft: async () => { throw new Error("not used"); },
  } as unknown as GmailTransport;
}

function gmailTrigger(home: string, over: Record<string, unknown> = {}): EventTrigger {
  return validateEventTrigger({
    name: "inv", source: "gmail", event: "gmail.new_mail",
    task: "处理邮件 {{event.summary}}", mode: "auto", enabled: true,
    workdir: home, max_turns: 5, ...over,
  });
}

function seedGmailPoll(home: string, seenIds: string[] = []): string {
  const lastPollAt = new Date(Date.now() - 600_000).toISOString();
  saveGmailPollState(home, { lastPollAt, seenIds });
  return lastPollAt;
}

function seedMailInbox(home: string, seenIds: string[] = []): string {
  const settings = {
    enabled: true, allowlist: ["boss@company.com"], reply_results: true,
    mode: "auto", max_body_chars: 4000,
  } as MailInboxSettings;
  saveMailInboxSettings(settings, home);
  const lastPollAt = new Date(Date.now() - 600_000).toISOString();
  saveMailInboxPollState(home, { lastPollAt, seenIds });
  return lastPollAt;
}

const boss = (id: string, subject: string) => summary(id, subject, "Boss <boss@company.com>");

// ---- 事件触发轮询 ----

test("Batch71GmailSeen.test_gmail_precancelled_no_search_no_state_advance", async () => {
  const home = tmpHome();
  saveEventTriggers({ triggers: [gmailTrigger(home)] }, eventTriggersPath(home));
  const lastPollAt = seedGmailPoll(home);
  let searches = 0;
  const ctl = new AbortController();
  ctl.abort();
  const r = await pollGmailTriggers(
    stubTransport([summary("m1", "发票一")], { onSearch: () => { searches += 1; } }),
    { home, force: true, signal: ctl.signal },
  );
  expect(r.skipped).toBe("cancelled");
  expect(r.dispatched).toBe(0);
  expect(searches).toBe(0);
  const state = loadGmailPollState(home);
  expect(state.seenIds).toEqual([]);
  expect(state.lastPollAt).toBe(lastPollAt);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(0);
});

test("Batch71GmailSeen.test_gmail_cancel_mid_round_keeps_undispatched_unseen", async () => {
  const home = tmpHome();
  resetEventDispatchRateLimit();
  saveEventTriggers({ triggers: [gmailTrigger(home)] }, eventTriggersPath(home));
  const lastPollAt = seedGmailPoll(home);
  const mails = [summary("m1", "发票一"), summary("m2", "发票二"), summary("m3", "发票三")];
  // 派发是同步的、没有可挂的钩子：用计数信号在第二封的轮首检查处
  // 翻成已取消。访问序：入口预检 → 搜索后检查 → m1 轮首 → 工作流
  // 触发入口 → m1 工作流后检查 → m2 轮首（第 6 次起 aborted）。
  let checks = 0;
  const signal = {
    get aborted() { checks += 1; return checks > 5; },
  } as unknown as AbortSignal;
  const r = await pollGmailTriggers(stubTransport(mails), { home, force: true, signal });
  expect(r.skipped).toBe("cancelled");
  expect(r.dispatched).toBe(1);
  const state = loadGmailPollState(home);
  expect(state.seenIds).toEqual(["m1"]);
  expect(state.lastPollAt).toBe(lastPollAt);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(1);
  // 下轮无取消：只补派 m2/m3，m1 不重复，整轮跑完才推进 lastPollAt。
  const r2 = await pollGmailTriggers(stubTransport(mails), { home, force: true });
  expect(r2.skipped).toBeNull();
  expect(r2.newMail).toBe(2);
  expect(r2.dispatched).toBe(2);
  const tasks = listTasks(new RunStore(join(home, "tasks")));
  expect(tasks.length).toBe(3);
  expect(new Set(tasks.map((t) => t.task)).size).toBe(3);
  const state2 = loadGmailPollState(home);
  expect([...state2.seenIds].sort()).toEqual(["m1", "m2", "m3"]);
  expect(state2.lastPollAt).not.toBe(lastPollAt);
});

test("Batch71GmailSeen.test_gmail_no_match_is_explicit_skip_and_seen", async () => {
  const home = tmpHome();
  resetEventDispatchRateLimit();
  saveEventTriggers(
    { triggers: [gmailTrigger(home, { match: { subject_contains: "发票" } })] },
    eventTriggersPath(home),
  );
  const lastPollAt = seedGmailPoll(home);
  const mails = [summary("m1", "发票一"), summary("m2", "周报")];
  const r = await pollGmailTriggers(stubTransport(mails), { home, force: true });
  expect(r.dispatched).toBe(1);
  expect(r.skipped).toBeNull();
  const state = loadGmailPollState(home);
  // 不命中是明确决定跳过：照常记 seen，lastPollAt 照常推进（旧语义不变）。
  expect([...state.seenIds].sort()).toEqual(["m1", "m2"]);
  expect(state.lastPollAt).not.toBe(lastPollAt);
});

test("Batch71GmailSeen.test_gmail_dispatch_failure_unseen_and_no_duplicate_on_retry", async () => {
  const home = tmpHome();
  resetEventDispatchRateLimit();
  const good = gmailTrigger(home, { name: "good" });
  // 第二个触发器工作目录不存在：addTask 抛错，派发中途失败。
  const bad = gmailTrigger(home, { name: "bad", workdir: join(home, "no-such-dir") });
  saveEventTriggers({ triggers: [good, bad] }, eventTriggersPath(home));
  const lastPollAt = seedGmailPoll(home);
  const mails = [summary("m1", "发票一")];
  await expect(pollGmailTriggers(stubTransport(mails), { home, force: true })).rejects.toThrow();
  // 失败邮件不记 seen、lastPollAt 不推进；但 good 已入队且投递记录已落盘。
  const state = loadGmailPollState(home);
  expect(state.seenIds).toEqual([]);
  expect(state.lastPollAt).toBe(lastPollAt);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(1);
  // 修好触发器后重试：good 走 duplicate 不重复入队，这封记 seen。
  saveEventTriggers({ triggers: [good] }, eventTriggersPath(home));
  const r2 = await pollGmailTriggers(stubTransport(mails), { home, force: true });
  expect(r2.dispatched).toBe(0);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(1);
  expect(loadGmailPollState(home).seenIds).toEqual(["m1"]);
});

test("Batch71GmailSeen.test_gmail_rate_limited_mail_unseen_and_retried", async () => {
  const home = tmpHome();
  resetEventDispatchRateLimit();
  saveEventTriggers({ triggers: [gmailTrigger(home)] }, eventTriggersPath(home));
  const lastPollAt = seedGmailPoll(home);
  // 每分钟派发上限 20：第 21 封被限流，是暂时性失败，不记 seen。
  const mails = Array.from({ length: 21 }, (_, i) => summary(`m${i + 1}`, `发票${i + 1}`));
  const r = await pollGmailTriggers(stubTransport(mails), { home, force: true });
  expect(r.dispatched).toBe(20);
  const state = loadGmailPollState(home);
  expect(state.seenIds.length).toBe(20);
  expect(state.seenIds).not.toContain("m21");
  expect(state.lastPollAt).toBe(lastPollAt);
  resetEventDispatchRateLimit();
  const r2 = await pollGmailTriggers(stubTransport(mails), { home, force: true });
  expect(r2.newMail).toBe(1);
  expect(r2.dispatched).toBe(1);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(21);
  expect(loadGmailPollState(home).seenIds).toContain("m21");
});

test("Batch71GmailSeen.test_cancel_during_search_does_not_baseline", async () => {
  // 两条线首轮（无 lastPollAt）取消落在搜索期间：基线不落、seen 不记。
  const home = tmpHome();
  saveEventTriggers({ triggers: [gmailTrigger(home)] }, eventTriggersPath(home));
  const ctl = new AbortController();
  const r = await pollGmailTriggers(
    stubTransport([summary("m1", "发票一")], { onSearch: () => ctl.abort() }),
    { home, force: true, signal: ctl.signal },
  );
  expect(r.skipped).toBe("cancelled");
  expect(loadGmailPollState(home)).toEqual({ lastPollAt: null, seenIds: [] });

  const home2 = tmpHome();
  saveMailInboxSettings({
    enabled: true, allowlist: ["boss@company.com"], reply_results: true,
    mode: "auto", max_body_chars: 4000,
  } as MailInboxSettings, home2);
  const ctl2 = new AbortController();
  const r2 = await pollMailInbox(
    stubTransport([boss("m1", "任务一")], { onSearch: () => ctl2.abort() }),
    { home: home2, force: true, signal: ctl2.signal },
  );
  expect(r2.skipped).toBe("cancelled");
  expect(loadMailInboxPollState(home2)).toEqual({ lastPollAt: null, seenIds: [] });
});

// ---- 邮件入口轮询 ----

test("Batch71GmailSeen.test_mail_inbox_precancelled_no_search_no_state_advance", async () => {
  const home = tmpHome();
  const lastPollAt = seedMailInbox(home);
  let searches = 0;
  const ctl = new AbortController();
  ctl.abort();
  const r = await pollMailInbox(
    stubTransport([boss("m1", "任务一")], { onSearch: () => { searches += 1; } }),
    { home, force: true, signal: ctl.signal },
  );
  expect(r.skipped).toBe("cancelled");
  expect(r.enqueued).toBe(0);
  expect(searches).toBe(0);
  const state = loadMailInboxPollState(home);
  expect(state.seenIds).toEqual([]);
  expect(state.lastPollAt).toBe(lastPollAt);
});

test("Batch71GmailSeen.test_mail_inbox_cancel_during_get_keeps_mail_unseen", async () => {
  const home = tmpHome();
  const lastPollAt = seedMailInbox(home);
  const mails = [boss("m1", "任务一"), boss("m2", "任务二"), boss("m3", "任务三")];
  const ctl = new AbortController();
  // 读 m2 时取消：m1 已入队记 seen，m2 未入队不记，m3 没轮到不记。
  const t = stubTransport(mails, { onGet: (id) => { if (id === "m2") ctl.abort(); } });
  const r = await pollMailInbox(t, { home, force: true, signal: ctl.signal });
  expect(r.skipped).toBe("cancelled");
  expect(r.enqueued).toBe(1);
  const state = loadMailInboxPollState(home);
  expect(state.seenIds).toEqual(["m1"]);
  expect(state.lastPollAt).toBe(lastPollAt);
  expect(loadMailInboxRuns(home).map((x) => x.messageId)).toEqual(["m1"]);
  // 下轮无取消：补入 m2/m3，m1 不重复，整轮跑完推进 lastPollAt。
  const r2 = await pollMailInbox(stubTransport(mails), { home, force: true });
  expect(r2.skipped).toBeNull();
  expect(r2.newMail).toBe(2);
  expect(r2.enqueued).toBe(2);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(3);
  const state2 = loadMailInboxPollState(home);
  expect([...state2.seenIds].sort()).toEqual(["m1", "m2", "m3"]);
  expect(state2.lastPollAt).not.toBe(lastPollAt);
});

test("Batch71GmailSeen.test_mail_inbox_get_failure_unseen_and_retried", async () => {
  const home = tmpHome();
  const lastPollAt = seedMailInbox(home);
  const mails = [
    boss("m1", "任务一"),
    summary("m2", "中奖了", "stranger@evil.com"),
    boss("m3", "任务三"),
  ];
  const r = await pollMailInbox(
    stubTransport(mails, { failGet: new Set(["m1"]) }),
    { home, force: true },
  );
  expect(r.errors).toBe(1);
  expect(r.enqueued).toBe(1);
  expect(r.skippedNotAllowlisted).toBe(1);
  const state = loadMailInboxPollState(home);
  // 读失败的 m1 不记 seen；非白名单 m2 是明确跳过、记 seen；m3 入队记 seen。
  expect([...state.seenIds].sort()).toEqual(["m2", "m3"]);
  expect(state.lastPollAt).toBe(lastPollAt);
  // 下轮读信恢复：只补 m1，m3 不重复入队。
  const r2 = await pollMailInbox(stubTransport(mails), { home, force: true });
  expect(r2.newMail).toBe(1);
  expect(r2.enqueued).toBe(1);
  expect(r2.errors).toBe(0);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(2);
  expect([...loadMailInboxPollState(home).seenIds].sort()).toEqual(["m1", "m2", "m3"]);
});

test("Batch71GmailSeen.test_mail_inbox_poll_state_save_merges_seen_and_last_poll", () => {
  const home = tmpHome();
  const newer = new Date(Date.now() - 60_000).toISOString();
  const older = new Date(Date.now() - 600_000).toISOString();
  saveMailInboxPollState(home, { lastPollAt: newer, seenIds: ["m1"] });
  // 并发轮询的旧快照回写：seen 取并集、lastPollAt 只进不退。
  saveMailInboxPollState(home, { lastPollAt: older, seenIds: ["m2"] });
  const state = loadMailInboxPollState(home);
  expect([...state.seenIds].sort()).toEqual(["m1", "m2"]);
  expect(state.lastPollAt).toBe(newer);
  // 落盘文件与读回一致（不是只在内存里合并）。
  const raw = JSON.parse(readFileSync(join(home, "event-sources", "mail-inbox.json"), "utf-8")) as { seenIds: string[] };
  expect([...raw.seenIds].sort()).toEqual(["m1", "m2"]);
});
