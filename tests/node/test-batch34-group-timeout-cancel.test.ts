// tests/node/test-batch34-group-timeout-cancel.test.ts — 第 34 批：
// 群聊 bot 超时真取消（第 33 批审计附带发现的泄漏修复）。
//
// 背景：groups.ts runBot 与 groupSession.ts 受邀成员发言的超时以前
// 只 reject 上层，底层 Agent 没收到信号、继续跑完（模型照花钱、
// 工具照执行、会话照写），结果没人接。本批接统一取消信号：到点
// abort 传到 Agent/runner，等宽限期确认停下，迟到结果丢弃。
// 断言全用计数/事件，不看墙钟（第 33 批计时纪律）；构造里的
// 小超时只是触发条件，不是被断言的量。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWithTimeoutCancel } from "../../src/cancel.ts";
import { GroupStore, type BotRunner } from "../../src/groups.ts";
import {
  createGroupSession,
  inviteToSession,
  runSessionRound,
} from "../../src/groupSession.ts";
import { generateSigningKeypair, signAgentCard } from "../../src/cardSignature.ts";

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch34-"));
}

function signedCardText(card: Record<string, unknown>): string {
  const keypair = generateSigningKeypair();
  const sig = signAgentCard(card, keypair);
  return JSON.stringify({ ...card, signature: sig.jws, public_key: sig.publicKey });
}

/** 配合取消的 runner：挂起直到信号 abort，记 abort/落定计数后才返回迟到文本。 */
function cooperativeRunner(counts: { aborted: number; settled: number }): BotRunner {
  return async (_bot, _prompt, ctx) => {
    await new Promise<void>((resolveWait) => {
      if (ctx.signal?.aborted) {
        counts.aborted += 1;
        resolveWait();
        return;
      }
      ctx.signal?.addEventListener(
        "abort",
        () => {
          counts.aborted += 1;
          resolveWait();
        },
        { once: true },
      );
    });
    counts.settled += 1;
    return { text: "迟到回复不该进群记录" };
  };
}

test("runWithTimeoutCancel：到点发 abort、确认停下、迟到结果丢弃", async () => {
  let aborted = 0;
  const err = await runWithTimeoutCancel(
    (signal) =>
      new Promise<string>((resolveWait) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted += 1;
            resolveWait("迟到结果");
          },
          { once: true },
        );
      }),
    {
      timeoutMs: 30,
      graceMs: 1000,
      makeTimeoutError: (stopConfirmed) =>
        new Error(stopConfirmed ? "超时-已确认停下" : "超时-未确认"),
    },
  ).then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(aborted).toBe(1);
  expect(err?.message).toBe("超时-已确认停下");
});

test("runWithTimeoutCancel：不理信号时宽限后如实未确认，迟到拒绝有人接", async () => {
  let release: ((err: Error) => void) | null = null;
  const err = await runWithTimeoutCancel(
    () =>
      new Promise<string>((_resolveWait, rejectWait) => {
        release = rejectWait;
      }),
    {
      timeoutMs: 30,
      graceMs: 50,
      makeTimeoutError: (stopConfirmed) =>
        new Error(stopConfirmed ? "超时-已确认停下" : "超时-未确认"),
    },
  ).then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err?.message).toBe("超时-未确认");
  // 迟到拒绝不能变成未处理拒绝（helper 已挂 catch）。
  release!(new Error("迟到失败"));
  await new Promise((r) => setTimeout(r, 10));
});

test("群聊超时真取消：abort 到达 runner、send 返回前底层已落定、迟到文本不进记录", async () => {
  const root = tmpRoot();
  try {
    const counts = { aborted: 0, settled: 0 };
    const store = new GroupStore(join(root, "groups"), {
      home: root,
      botRunner: cooperativeRunner(counts),
      botTimeoutSeconds: 0.05,
    });
    store.create("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "Own ideas" },
      { id: "bot2", name: "Two", role: "R", instructions: "Own ideas" },
    ]);
    const result = await store.send("dev", "@bot1 回答");
    expect(counts.aborted).toBe(1);
    // 停止确认：send 返回时底层已经落定，不是还在后台跑。
    expect(counts.settled).toBe(1);
    const entry = result.messages.find((m) => m.sender === "bot1");
    expect(entry?.error).toBe(true);
    expect(entry?.content).toBe("机器人执行失败（TimeoutError）");
    const room = store.get("dev");
    expect(room.messages.some((m) => m.content.includes("迟到回复"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("群聊超时不理信号：宽限后先记 error 返回，迟到落定不追加记录", async () => {
  const root = tmpRoot();
  try {
    let release: (() => void) | null = null;
    let settled = 0;
    const store = new GroupStore(join(root, "groups"), {
      home: root,
      botRunner: async () => {
        await new Promise<void>((resolveWait) => {
          release = resolveWait;
        });
        settled += 1;
        return { text: "迟到回复不该进群记录" };
      },
      botTimeoutSeconds: 0.05,
    });
    store.create("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "Own ideas" },
      { id: "bot2", name: "Two", role: "R", instructions: "Own ideas" },
    ]);
    const result = await store.send("dev", "@bot1 回答");
    const entry = result.messages.find((m) => m.sender === "bot1");
    expect(entry?.error).toBe(true);
    // 宽限烧满仍未落定：如实先返回，不无限等。
    expect(settled).toBe(0);
    const before = store.get("dev").messages.length;
    release!();
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(1);
    const room = store.get("dev");
    expect(room.messages.length).toBe(before);
    expect(room.messages.some((m) => m.content.includes("迟到回复"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);

test("受邀成员超时真取消：abort 到达注入 runner、迟到文本不进记录", async () => {
  const home = tmpRoot();
  try {
    const counts = { aborted: 0, settled: 0 };
    const runner = cooperativeRunner(counts);
    const store = new GroupStore(join(home, "groups"), { home, botRunner: runner });
    store.create("room-1", "测试房间", [
      { id: "bot-a", name: "bot-a", role: "测试", instructions: "你是测试机器人 bot-a。" },
      { id: "bot-b", name: "bot-b", role: "测试", instructions: "你是测试机器人 bot-b。" },
    ]);
    const session = createGroupSession(home, "room-1", { store }).session;
    const goodCard = {
      name: "Card Bot",
      description: "受邀测试机器人",
      version: "1.0",
      skills: [{ id: "chat", name: "聊天", description: "聊天" }],
      authentication: { schemes: ["bearer"] },
      endpoints: { mcp: null },
    };
    await inviteToSession(home, session.id, "https://example.com/.well-known/agent-card.json", {
      fetchDeps: {
        fetchFn: async () => ({ ok: true, status: 200, text: async () => signedCardText(goodCard) }),
      },
    });
    const result = await runSessionRound(home, session.id, "@card-bot 你好", {
      store,
      botRunner: runner,
      ledger: null,
      rounds: 1,
      botTimeoutSeconds: 0.05,
    });
    expect(counts.aborted).toBe(1);
    expect(counts.settled).toBe(1);
    expect(result.turns[0]?.speaker).toBe("card-bot");
    expect(result.turns[0]?.content).not.toContain("迟到回复");
    const room = store.get("room-1");
    expect(room.messages.some((m) => m.content.includes("迟到回复"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
