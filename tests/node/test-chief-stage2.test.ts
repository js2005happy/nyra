// tests/node/test-chief-stage2.test.ts — 总指挥第 2 阶段（src/chiefGroup.ts 下半部分 + 网关 /api/chief/runs/:id/…）：
// 停止（单个成员 / 整群）、改向（补一句指令重派）、验收通过 / 打回（submission_id 防旧结果、打回上限）、
// 成员“写入前先问”的群内审批（走网关审批桥，出现在群事件与 /api/approvals，同一个 POST /api/approvals/:id 决定）。
// 全部临时 home + 假机器人，不连真模型、不花钱。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GroupStore, GroupError, type BotRunner } from "../../src/groups.ts";
import {
  createChiefGroup, runChiefGroup, getChiefRun, stopChiefRun, redirectChiefStep, reviewChiefStep,
  ChiefError, ChiefConflictError, CHIEF_MAX_REVISIONS, chiefRunLive, recentChiefReflectionsAsync, reflectionNote,
} from "../../src/chiefGroup.ts";
import { Gateway } from "../../src/gateway.ts";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

async function waitFor<T>(fn: () => T | null | undefined | false | Promise<T | null | undefined | false>, timeoutMs = 10000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() - start > timeoutMs) throw new Error("等待超时");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** 假机器人：hold 里的成员一直跑到被取消（模拟长任务）；其他成员立刻交回。记下每次收到的提示词。 */
function holdingRunner(hold: Set<string>, prompts: Record<string, string[]>): BotRunner {
  return async (bot, prompt, ctx) => {
    (prompts[bot.id] ??= []).push(prompt);
    if (hold.has(bot.id)) {
      await new Promise<void>((_, reject) => {
        if (ctx.signal?.aborted) reject(new Error("aborted"));
        ctx.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    return { text: `${bot.id} 做完了（第 ${prompts[bot.id].length} 次）。`, switches: [] };
  };
}

test("权限：方案里可以逐个设“写入前先问”（群成员 mode auto），不开放完全访问；普通建群仍只许只读", () => {
  const home = tmp("nyra-c2-perm-");
  const groups = new GroupStore(join(home, "groups"), { botRunner: holdingRunner(new Set(), {}) });
  const { run, room } = createChiefGroup(home, groups, { task: "改登录页", members: ["builder", "reviewer"], permissions: { builder: "ask" } });
  expect(room.bots.find((b) => b.id === "builder")!.mode).toBe("auto");
  expect(room.bots.find((b) => b.id === "reviewer")!.mode).toBe("readonly");
  expect(run.members.map((m) => m.permission)).toEqual(["ask", "readonly"]);
  expect(() => createChiefGroup(home, groups, { task: "x", members: ["builder", "reviewer"], permissions: { builder: "full" } })).toThrow(/不开放完全访问/);
  expect(() => createChiefGroup(home, groups, { task: "x", members: ["builder", "reviewer"], permissions: { nobody: "ask" } })).toThrow(ChiefError);
  // 不经总指挥的普通建群：auto / full 都拒绝（不从主界面静默继承）
  expect(() => groups.create("plain", "p", [{ id: "a", name: "A", role: "r", instructions: "i", mode: "auto" }, { id: "b", name: "B", role: "r", instructions: "i" }])).toThrow(GroupError);
  expect(() => groups.create("plain2", "p", [{ id: "a", name: "A", role: "r", instructions: "i", mode: "full" }, { id: "b", name: "B", role: "r", instructions: "i" }], { allowAsk: true })).toThrow(GroupError);
});

test("停止：只停一位成员（真取消信号），后面的照常跑；汇总写“已停止”；已结束的再停是幂等的", async () => {
  const home = tmp("nyra-c2-stop-");
  const prompts: Record<string, string[]> = {};
  const groups = new GroupStore(join(home, "groups"), { botRunner: holdingRunner(new Set(["builder"]), prompts) });
  const { run } = createChiefGroup(home, groups, { task: "改登录页", members: ["builder", "reviewer"] });
  const events: string[] = [];
  const p = runChiefGroup(home, groups, run.id, (t) => events.push(t));
  const builderStep = run.steps[0].id;
  await waitFor(() => getChiefRun(home, run.id)!.steps[0].status === "running" && prompts.builder?.length === 1);
  const out = stopChiefRun(home, groups, run.id, builderStep, (t) => events.push(t));
  expect(out.state).toBe("stopping");
  const done = await p;
  expect(done.steps.map((s) => s.status)).toEqual(["stopped", "done"]);
  expect(done.summary!.lines[0].text).toBe("已停止");
  expect(done.status).toBe("failed");
  expect(events).toContain("chief_step_stopping");
  expect(events).toContain("chief_step_stopped");
  expect(groups.get(run.room_id).messages.some((m) => m.sender === "chief" && m.content.includes("不会自动撤回"))).toBe(true);
  expect(stopChiefRun(home, groups, run.id, builderStep).state).toBe("idle");
  expect(chiefRunLive(run.id)).toBe(false);
});

test("整群停止：在跑的掐掉、没轮到的不再派，任务记“已停止”", async () => {
  const home = tmp("nyra-c2-stopall-");
  const prompts: Record<string, string[]> = {};
  const groups = new GroupStore(join(home, "groups"), { botRunner: holdingRunner(new Set(["builder"]), prompts) });
  const { run } = createChiefGroup(home, groups, { task: "改登录页", members: ["builder", "reviewer", "verifier"] });
  const p = runChiefGroup(home, groups, run.id);
  await waitFor(() => prompts.builder?.length === 1);
  expect(stopChiefRun(home, groups, run.id, null).state).toBe("stopping");
  const done = await p;
  expect(done.status).toBe("stopped");
  expect(done.steps.every((s) => s.status === "stopped")).toBe(true);
  expect(prompts.reviewer).toBeUndefined();
  expect(prompts.verifier).toBeUndefined();
});

test("改向：在跑的掐掉这一轮、带着补充指令重派；已交回的改向后重派并换新的 submission_id", async () => {
  const home = tmp("nyra-c2-redirect-");
  const prompts: Record<string, string[]> = {};
  const hold = new Set(["builder"]);
  const groups = new GroupStore(join(home, "groups"), { botRunner: holdingRunner(hold, prompts) });
  const { run } = createChiefGroup(home, groups, { task: "改登录页", members: ["builder", "reviewer"] });
  const events: string[] = [];
  const p = runChiefGroup(home, groups, run.id, (t) => events.push(t));
  await waitFor(() => prompts.builder?.length === 1);
  hold.delete("builder");
  expect(() => redirectChiefStep(home, groups, run.id, run.steps[0].id, "  ")).toThrow(/不能为空/);
  expect(redirectChiefStep(home, groups, run.id, run.steps[0].id, "只改按钮颜色，别动布局", (t) => events.push(t)).state).toBe("redirecting");
  const done = await p;
  expect(prompts.builder.length).toBe(2);
  expect(prompts.builder[1]).toContain("补充指令（优先照这个来）：只改按钮颜色，别动布局");
  expect(done.steps.map((s) => s.status)).toEqual(["done", "done"]);
  expect(events).toContain("chief_step_redirected");
  const firstSub = done.steps[1].submission_id!;
  expect(firstSub).toMatch(/^sub_[0-9a-f]{12}$/);
  // 已结束的那一步改向：后台重派一次，汇总写“汇总（更新）”
  expect(redirectChiefStep(home, groups, run.id, run.steps[1].id, "再补一条慢网络的用例", (t) => events.push(t)).state).toBe("queued");
  const again = await waitFor(() => { const r = getChiefRun(home, run.id)!; return r.status !== "running" && r.steps[1].submission_id && r.steps[1].submission_id !== firstSub ? r : null; });
  expect(again.steps[1].status).toBe("done");
  expect(prompts.reviewer.length).toBe(2);
  expect(groups.get(run.room_id).messages.at(-1)!.content.startsWith("汇总（更新）：")).toBe(true);
});

test("验收：要带当前 submission_id（旧的 409），通过后不能再改向；打回带说明重做，超过上限记失败", async () => {
  const home = tmp("nyra-c2-review-");
  const prompts: Record<string, string[]> = {};
  const groups = new GroupStore(join(home, "groups"), { botRunner: holdingRunner(new Set(), prompts) });
  const { run } = createChiefGroup(home, groups, { task: "改登录页", members: ["builder", "reviewer"] });
  const done = await runChiefGroup(home, groups, run.id);
  const [a, b] = done.steps;
  expect(a.review).toBe("pending");
  expect(() => reviewChiefStep(home, groups, run.id, a.id, { accept: true, submission_id: "sub_000000000000" })).toThrow(ChiefConflictError);
  expect(() => reviewChiefStep(home, groups, run.id, a.id, { accept: "yes", submission_id: a.submission_id })).toThrow(ChiefError);
  expect(reviewChiefStep(home, groups, run.id, a.id, { accept: true, submission_id: a.submission_id }).state).toBe("accepted");
  expect(getChiefRun(home, run.id)!.steps[0].review).toBe("accepted");
  expect(() => reviewChiefStep(home, groups, run.id, a.id, { accept: true, submission_id: a.submission_id })).toThrow(ChiefConflictError);
  expect(() => redirectChiefStep(home, groups, run.id, a.id, "再改改")).toThrow(ChiefConflictError);
  // 打回：带说明重做
  let cur = b;
  for (let i = 1; i <= CHIEF_MAX_REVISIONS; i++) {
    expect(reviewChiefStep(home, groups, run.id, b.id, { accept: false, submission_id: cur.submission_id, note: "缺慢网络用例" }).state).toBe("rejected");
    cur = await waitFor(() => { const s = getChiefRun(home, run.id)!.steps[1]; return s.status === "done" && s.review === "pending" && !chiefRunLive(run.id) ? s : null; });
    expect(cur.revisions).toBe(i);
    expect(prompts.reviewer.at(-1)).toContain(`打回重做（第 ${i} 次）：缺慢网络用例`);
  }
  expect(reviewChiefStep(home, groups, run.id, b.id, { accept: false, submission_id: cur.submission_id }).state).toBe("failed");
  const final = getChiefRun(home, run.id)!;
  expect(final.steps[1].status).toBe("failed");
  expect(final.steps[1].excerpt).toBe(`打回 ${CHIEF_MAX_REVISIONS} 次仍未通过`);
  expect(final.status).toBe("failed");
});

test("网关：写入前先问的成员要写文件时，审批卡进群事件与 /api/approvals（写清谁替谁申请），同一个接口批准；停止 / 改向 / 验收接口与错误码", async () => {
  const home = tmp("nyra-c2-gw-");
  const gw = new Gateway({ home, workdir: tmp("nyra-c2-gw-wd-"), host: "127.0.0.1", port: 0, config: { mcp_enabled: false } });
  const answers: Record<string, unknown> = {};
  gw.groups = new GroupStore(join(home, "groups"), {
    botRunner: async (bot, _prompt, ctx) => {
      if (bot.mode === "auto") {
        // 成员要写文件：只走审批桥，不自己放行
        expect(typeof ctx.approveFn).toBe("function");
        answers[bot.id] = await ctx.approveFn!("write_file", "写入 docs/login.md（+12 −3）", { fileTarget: "docs/login.md" });
        return { text: answers[bot.id] ? `${bot.id}：已写入。` : `${bot.id}：被拒绝，没写。`, switches: [] };
      }
      expect(ctx.approveFn ?? null).toBeNull();
      return { text: `${bot.id}：看完了。`, switches: [] };
    },
  });
  const info = await gw.start();
  try {
    const base = `http://127.0.0.1:${info.port}`;
    const h = { "X-Nyra-Token": gw.token, "Content-Type": "application/json" };
    const meta = await (await fetch(`${base}/api/chief`, { headers: h })).json() as { permissions: string[]; max_revisions: number };
    expect(meta.permissions).toEqual(["readonly", "ask"]);
    expect(meta.max_revisions).toBe(CHIEF_MAX_REVISIONS);
    const bad = await fetch(`${base}/api/chief/groups`, { method: "POST", headers: h, body: JSON.stringify({ task: "改登录页", members: ["builder", "reviewer"], permissions: { builder: "full" } }) });
    expect(bad.status).toBe(400);
    const created = await fetch(`${base}/api/chief/groups`, { method: "POST", headers: h, body: JSON.stringify({ task: "改登录页", members: ["builder", "reviewer"], permissions: { builder: "ask" } }) });
    expect(created.status).toBe(201);
    const { run, room } = await created.json() as { run: { id: string; steps: { id: string }[] }; room: { id: string } };
    // 审批卡：群事件 + 待你决定
    const appr = await waitFor(async () => {
      const d = await (await fetch(`${base}/api/approvals`, { headers: h })).json() as { approvals: { id: string; group?: string; member?: string; summary: string; always: boolean }[] };
      return d.approvals.find((a) => a.group === room.id) ?? null;
    });
    expect(appr.member).toBe("builder");
    expect(appr.summary).toContain(`成员 @builder`);
    expect(appr.summary).toContain("申请");
    expect(appr.always).toBe(false);
    const view = await (await fetch(`${base}/api/groups/${room.id}/view`, { headers: h })).json() as { approvals: { id: string }[] };
    expect(view.approvals.map((a) => a.id)).toEqual([appr.id]);
    const ev = await (await fetch(`${base}/api/groups/${room.id}/events?format=json&since=0`, { headers: h })).json() as { events: { type: string; data: Record<string, unknown> }[] };
    expect(ev.events.some((e) => e.type === "approval_requested" && e.data.id === appr.id && e.data.member === "builder")).toBe(true);
    // 群成员审批只能单次允许
    expect((await fetch(`${base}/api/approvals/${appr.id}`, { method: "POST", headers: h, body: JSON.stringify({ approve: true, scope: "project" }) })).status).toBe(400);
    expect((await fetch(`${base}/api/approvals/${appr.id}`, { method: "POST", headers: h, body: JSON.stringify({ approve: true }) })).status).toBe(200);
    const done = await waitFor(async () => {
      const r = await (await fetch(`${base}/api/chief/runs/${run.id}`, { headers: h })).json() as { status: string; steps: { id: string; status: string; review: string; submission_id: string; output: string }[] };
      return r.status !== "running" ? r : null;
    });
    expect(answers.builder).toBe(true);
    expect(done.steps[0].output).toBe("builder：已写入。");
    const after = await (await fetch(`${base}/api/groups/${room.id}/events?format=json&since=0`, { headers: h })).json() as { events: { type: string; data: Record<string, unknown> }[] };
    expect(after.events.some((e) => e.type === "approval_decided" && e.data.approved === true)).toBe(true);
    // 验收：旧编号 409，对的 200；不认识的任务 404；没有的步骤 404
    const step = done.steps[1];
    expect((await fetch(`${base}/api/chief/runs/${run.id}/steps/${step.id}/review`, { method: "POST", headers: h, body: JSON.stringify({ accept: true, submission_id: "sub_000000000000" }) })).status).toBe(409);
    const ok = await fetch(`${base}/api/chief/runs/${run.id}/steps/${step.id}/review`, { method: "POST", headers: h, body: JSON.stringify({ accept: true, submission_id: step.submission_id }) });
    expect(ok.status).toBe(200);
    expect((await ok.json() as { state: string }).state).toBe("accepted");
    expect((await fetch(`${base}/api/chief/runs/chief_000000000000/stop`, { method: "POST", headers: h, body: "{}" })).status).toBe(404);
    expect((await fetch(`${base}/api/chief/runs/${run.id}/steps/cs_00000000/stop`, { method: "POST", headers: h, body: "{}" })).status).toBe(404);
    expect((await fetch(`${base}/api/chief/runs/${run.id}/steps/${step.id}/redirect`, { method: "POST", headers: h, body: JSON.stringify({ text: "x" }) })).status).toBe(409);
    // 整群停止：已经结束的是幂等的
    const st = await fetch(`${base}/api/chief/runs/${run.id}/stop`, { method: "POST", headers: h, body: "{}" });
    expect(st.status).toBe(200);
    expect((await st.json() as { state: string }).state).toBe("idle");
    // 鉴权
    expect((await fetch(`${base}/api/chief/runs/${run.id}/stop`, { method: "POST", body: "{}" })).status).toBe(403);
  } finally { await gw.stop(); }
});

test("网关：停止某位成员时，他还挂着的审批按拒绝了结，不留悬空的审批卡", async () => {
  const home = tmp("nyra-c2-gw-stop-");
  const gw = new Gateway({ home, workdir: tmp("nyra-c2-gw-stop-wd-"), host: "127.0.0.1", port: 0, config: { mcp_enabled: false } });
  let answer: unknown = "unset";
  gw.groups = new GroupStore(join(home, "groups"), {
    botRunner: async (bot, _prompt, ctx) => {
      if (bot.mode === "auto") answer = await ctx.approveFn!("shell", "运行 rm -rf build", { command: "rm -rf build" });
      return { text: `${bot.id}：好。`, switches: [] };
    },
  });
  const info = await gw.start();
  try {
    const base = `http://127.0.0.1:${info.port}`;
    const h = { "X-Nyra-Token": gw.token, "Content-Type": "application/json" };
    const { run, room } = await (await fetch(`${base}/api/chief/groups`, { method: "POST", headers: h, body: JSON.stringify({ task: "清理构建", members: ["builder", "reviewer"], permissions: { builder: "ask" } }) })).json() as { run: { id: string; steps: { id: string }[] }; room: { id: string } };
    await waitFor(async () => ((await (await fetch(`${base}/api/approvals`, { headers: h })).json()) as { approvals: { group?: string }[] }).approvals.some((a) => a.group === room.id));
    const st = await fetch(`${base}/api/chief/runs/${run.id}/steps/${run.steps[0].id}/stop`, { method: "POST", headers: h, body: "{}" });
    expect(st.status).toBe(200);
    expect(((await (await fetch(`${base}/api/approvals`, { headers: h })).json()) as { approvals: unknown[] }).approvals).toEqual([]);
    const done = await waitFor(async () => {
      const r = await (await fetch(`${base}/api/chief/runs/${run.id}`, { headers: h })).json() as { status: string; steps: { status: string }[] };
      return r.status !== "running" ? r : null;
    });
    expect(done.steps.map((s) => s.status)).toEqual(["stopped", "done"]);
    expect(answer === "unset" || (typeof answer === "object" && (answer as { approved: boolean }).approved === false)).toBe(true);
  } finally { await gw.stop(); }
});

test("打回说明沉淀（Reflexion）：同一位成员下次被派活时带上最近的打回教训，别的成员不带，无打回则不带", async () => {
  const home = tmp("nyra-c2-reflect-");
  const prompts: Record<string, string[]> = {};
  const groups = new GroupStore(join(home, "groups"), { botRunner: holdingRunner(new Set(), prompts) });
  const first = createChiefGroup(home, groups, { task: "改登录页", members: ["builder", "reviewer"] });
  const done = await runChiefGroup(home, groups, first.run.id);
  expect(prompts.reviewer[0]).not.toContain("过往被打回的教训");
  const b = done.steps[1];
  reviewChiefStep(home, groups, first.run.id, b.id, { accept: false, submission_id: b.submission_id, note: "缺慢网络用例" });
  await waitFor(() => { const s = getChiefRun(home, first.run.id)!.steps[1]; return s.status === "done" && s.review === "pending" && !chiefRunLive(first.run.id) ? s : null; });
  const lessons = await recentChiefReflectionsAsync(home, "reviewer");
  expect(lessons.map((l) => l.reason)).toEqual(["缺慢网络用例"]);
  expect(await recentChiefReflectionsAsync(home, "builder")).toEqual([]);
  expect(reflectionNote(lessons)).toBe("过往被打回的教训（别重犯）：缺慢网络用例");
  expect(reflectionNote([])).toBeNull();
  // 新一单：reviewer 首次派发就带教训，builder 不带
  const second = createChiefGroup(home, groups, { task: "改注册页", members: ["builder", "reviewer"] });
  await runChiefGroup(home, groups, second.run.id);
  expect(prompts.reviewer.at(-1)).toContain("过往被打回的教训（别重犯）：缺慢网络用例");
  expect(prompts.builder.at(-1)).not.toContain("过往被打回的教训");
});
