// tests/node/test-batch55-queue-caps.test.ts — 第 55 批守卫：入队放大与
// 队列容量。Bot 会话/全局排队、预处理并发、附件总数/总字节、语音时长/
// 转写截断、workQueue 积压/终态剪裁、scheduler 认领封顶、群共享委派
// 预算与房间发送队列。全部假适配器/假 runner/临时 home，确定性断言、
// 不断墙钟（堵住的任务一律 deferred 手动放行）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionQueue } from "../../src/bot/sessionQueue.ts";
import { processAttachments } from "../../src/bot/attachments.ts";
import { BotRunner, type AgentRunResult } from "../../src/bot/index.ts";
import type { ChannelAdapter, InboundMessage, OutgoingMessage } from "../../src/bot/types.ts";
import {
  WorkQueueError,
  enqueueTask,
  listTasks,
  type WorkTask,
} from "../../src/workQueue.ts";
import {
  ScheduleError,
  addScheduleTask,
  claimDueScheduleTasks,
  loadSchedule,
  saveSchedule,
  validateTask,
  type ScheduleData,
} from "../../src/scheduler.ts";
import {
  GroupError,
  GroupStore,
  type BotConfig,
  type BotTurnContext,
} from "../../src/groups.ts";
import { createGroupSession, runSessionRound } from "../../src/groupSession.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T> | T): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((r) => { release = r; });
  return { promise, release };
}

/**
 * 等条件成立；条件永不成立就抛错而不是挂死。
 * 用墙钟期限不用空转次数：被等的是带真实 IO（账本 fsync）的 async 链，
 * Windows 慢盘上 2000 次 setImmediate 空转会在 IO 落定前耗尽（CI 实证）。
 */
async function until(cond: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`等不到条件：${label}`);
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}

class FakeAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  botUsername: string | null = "FakeBot";
  sent: { chatId: string; threadId: string | null; text: string; id: string }[] = [];
  edited: { chatId: string; messageId: string; text: string }[] = [];
  downloads: string[] = [];
  files = new Map<string, Buffer>();
  /** 设了就堵住所有下载，直到 release（预处理并发测试用）。 */
  downloadGate: Promise<void> | null = null;
  private nextId = 1;

  async getMe(): Promise<{ id: number; username: string | null }> {
    return { id: 1, username: "FakeBot" };
  }
  async pollOnce(): Promise<InboundMessage[]> {
    return [];
  }
  async sendText(msg: OutgoingMessage): Promise<string> {
    const id = String(this.nextId++);
    this.sent.push({ chatId: msg.chatId, threadId: msg.threadId, text: msg.text, id });
    return id;
  }
  async editText(chatId: string, messageId: string, text: string): Promise<void> {
    this.edited.push({ chatId, messageId, text });
  }
  async downloadFile(fileId: string): Promise<{ bytes: Buffer; fileName?: string; mimeType?: string }> {
    this.downloads.push(fileId);
    if (this.downloadGate) await this.downloadGate;
    const bytes = this.files.get(fileId);
    if (!bytes) throw new Error("文件不存在");
    return { bytes };
  }
}

function makeMsg(over: Partial<InboundMessage>): InboundMessage {
  return {
    channel: "telegram",
    chatId: "7",
    threadId: null,
    senderId: "7",
    senderRole: "member",
    isMentioned: false,
    messageId: "1",
    text: "你好",
    attachments: [],
    chatType: "private",
    timestamp: Date.now(),
    ...over,
  };
}

function okRun(text = "收到"): AgentRunResult {
  return { text, promptTokens: 0, completionTokens: 0, spentUsd: null };
}

function quotaCount(home: string, senderKey: string): number {
  const raw = JSON.parse(readFileSync(join(home, "bot-quota.json"), "utf-8")) as {
    perUser: Record<string, number>;
  };
  return raw.perUser[senderKey] ?? 0;
}

// ---- 1. Bot sessionQueue：单会话 + 全局上限，full 区别于 cancelled ----

test("SessionQueue：单会话排队到顶回 full（不是 cancelled）", async () => {
  await withEnv({ NYRA_LIMIT_BOT_SESSION_QUEUE: "2" }, async () => {
    const q = new SessionQueue();
    const gate = deferred();
    const first = q.enqueue("s", async () => { await gate.promise; });
    const q1 = q.enqueue("s", async () => {});
    const q2 = q.enqueue("s", async () => {});
    expect(q.queuedDepth("s")).toBe(2);
    expect(await q.enqueue("s", async () => {})).toBe("full");
    gate.release();
    expect(await first).toBe("done");
    expect(await q1).toBe("done");
    expect(await q2).toBe("done");
  });
});

test("SessionQueue：全局深度到顶回 full（在跑+排队都算）", async () => {
  await withEnv({ NYRA_LIMIT_BOT_GLOBAL_QUEUE: "10" }, async () => {
    const q = new SessionQueue();
    const gate = deferred();
    const running: Promise<string>[] = [];
    for (let i = 0; i < 10; i++) {
      running.push(q.enqueue(`s${i}`, async () => { await gate.promise; }));
    }
    expect(q.totalDepth()).toBe(10);
    // 新会话也进不来；已有会话排队同样进不来。
    expect(await q.enqueue("s-new", async () => {})).toBe("full");
    expect(await q.enqueue("s0", async () => {})).toBe("full");
    gate.release();
    expect(await Promise.all(running)).toEqual(Array(10).fill("done"));
  });
});

test("BotRunner：排队已满回「排队已满，请稍后再发」并退还配额", async () => {
  const home = tmpHome("nyra-b55-queuefull-");
  try {
    await withEnv({ NYRA_LIMIT_BOT_SESSION_QUEUE: "1" }, async () => {
      const adapter = new FakeAdapter();
      const gate = deferred();
      let agentCalls = 0;
      const runner = new BotRunner({
        home, workdir: home, config: {}, adapter,
        agentRun: async () => { agentCalls++; await gate.promise; return okRun(); },
      });
      const p1 = runner.handleMessage(makeMsg({ messageId: "1", text: "第一条" }));
      await until(() => agentCalls === 1, "第一条进模型");
      const p2 = runner.handleMessage(makeMsg({ messageId: "2", text: "第二条" }));
      await until(() => runner.queue.totalDepth() === 2, "第二条排队");
      await runner.handleMessage(makeMsg({ messageId: "3", text: "第三条" }));
      const replies = [...adapter.sent.map((s) => s.text), ...adapter.edited.map((e) => e.text)];
      expect(replies.some((t) => t.includes("排队已满，请稍后再发"))).toBe(true);
      // 第三条的配额退了：账上只有前两条。
      expect(quotaCount(home, "telegram:7")).toBe(2);
      gate.release();
      await p1;
      await p2;
      expect(agentCalls).toBe(2);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- 2. Bot 预处理并发信号量 ----

test("BotRunner：附件预处理并发到顶明示拒绝并退还配额，不等待", async () => {
  const home = tmpHome("nyra-b55-preprocess-");
  try {
    await withEnv({ NYRA_LIMIT_BOT_PREPROCESS_CONCURRENCY: "1" }, async () => {
      const adapter = new FakeAdapter();
      adapter.files.set("f1", Buffer.from("文档内容", "utf-8"));
      adapter.files.set("f2", Buffer.from("另一份", "utf-8"));
      const gate = deferred();
      adapter.downloadGate = gate.promise;
      let agentCalls = 0;
      const runner = new BotRunner({
        home, workdir: home, config: {}, adapter,
        agentRun: async () => { agentCalls++; return okRun(); },
      });
      const doc = (fileId: string) => [{ kind: "document", fileId, name: "a.txt" }];
      const p1 = runner.handleMessage(makeMsg({ messageId: "1", chatId: "7", attachments: doc("f1") }));
      await until(() => adapter.downloads.length === 1, "第一条开始下载");
      // 第二条（不同会话）预处理已满：立刻回拒绝，不排队等下载。
      await runner.handleMessage(makeMsg({ messageId: "2", chatId: "8", attachments: doc("f2") }));
      expect(adapter.downloads).toEqual(["f1"]);
      const sentTo8 = adapter.sent.filter((s) => s.chatId === "8").map((s) => s.text).join("\n");
      expect(sentTo8).toContain("附件处理排队已满");
      expect(sentTo8).toContain("最多处理 1 条");
      expect(quotaCount(home, "telegram:7")).toBe(1); // 第二条退还
      gate.release();
      adapter.downloadGate = null;
      await p1;
      expect(agentCalls).toBe(1);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- 3. 附件总数（含语音）与总字节 ----

test("processAttachments：个数上限超出的跳过并明示", async () => {
  await withEnv({ NYRA_LIMIT_BOT_ATTACHMENTS_PER_MESSAGE: "2" }, async () => {
    const adapter = new FakeAdapter();
    for (const id of ["a", "b", "c"]) adapter.files.set(id, Buffer.from(`内容${id}`, "utf-8"));
    const res = await processAttachments(adapter, [
      { kind: "document", fileId: "a", name: "a.txt" },
      { kind: "document", fileId: "b", name: "b.txt" },
      { kind: "document", fileId: "c", name: "c.txt" },
    ], { maxBytes: 1024 * 1024, textChars: 20000 });
    expect(res.outcomes.length).toBe(2);
    expect(adapter.downloads).toEqual(["a", "b"]);
    expect(res.notices.join("\n")).toContain("只处理了前 2 个");
  });
});

test("processAttachments：总字节累计超限，剩余跳过不下载并明示上限", async () => {
  await withEnv({ NYRA_LIMIT_BOT_ATTACHMENT_TOTAL_BYTES: String(1024 * 1024) }, async () => {
    const adapter = new FakeAdapter();
    for (const id of ["a", "b", "c"]) adapter.files.set(id, Buffer.from(`内容${id}`, "utf-8"));
    const att = (fileId: string) => ({
      kind: "document", fileId, name: `${fileId}.txt`, sizeBytes: 400 * 1024,
    });
    const res = await processAttachments(adapter, [att("a"), att("b"), att("c")], {
      maxBytes: 10 * 1024 * 1024, textChars: 20000,
    });
    // 400K+400K=800K 在限内，第三个将超 1MiB：跳过且不下载。
    expect(res.outcomes.length).toBe(2);
    expect(adapter.downloads).toEqual(["a", "b"]);
    expect(res.totalBytes).toBe(800 * 1024);
    expect(res.notices.join("\n")).toContain("其余 1 个已跳过");
    expect(res.notices.join("\n")).toContain("上限");
  });
});

test("BotRunner：附件总数含语音——语音排在上限外明示跳过、不转写", async () => {
  const home = tmpHome("nyra-b55-attcount-");
  try {
    await withEnv({ NYRA_LIMIT_BOT_ATTACHMENTS_PER_MESSAGE: "2" }, async () => {
      const adapter = new FakeAdapter();
      adapter.files.set("f1", Buffer.from("文档一", "utf-8"));
      adapter.files.set("f2", Buffer.from("文档二", "utf-8"));
      adapter.files.set("v1", Buffer.from("fake-ogg"));
      let transcribeCalls = 0;
      let agentText = "";
      const runner = new BotRunner({
        home, workdir: home, config: {}, adapter,
        agentRun: async (_key, text) => { agentText = text; return okRun(); },
        voiceTranscribe: async () => { transcribeCalls++; return { text: "语音文字", engine: "fake" }; },
      });
      await runner.handleMessage(makeMsg({
        messageId: "1",
        attachments: [
          { kind: "document", fileId: "f1", name: "a.txt" },
          { kind: "document", fileId: "f2", name: "b.txt" },
          { kind: "voice", fileId: "v1", mimeType: "audio/ogg", durationSeconds: 5 },
        ],
      }));
      expect(adapter.downloads).toEqual(["f1", "f2"]);
      expect(transcribeCalls).toBe(0);
      expect(agentText).toContain("文档一");
      const replies = adapter.edited.map((e) => e.text).join("\n");
      expect(replies).toContain("含语音");
      expect(replies).toContain("上限 2 个");
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- 4. 语音时长预检与转写截断 ----

test("BotRunner：语音时长 601 秒下载前拒绝，明示 600 秒上限", async () => {
  const home = tmpHome("nyra-b55-voice-long-");
  try {
    const adapter = new FakeAdapter();
    adapter.files.set("v1", Buffer.from("fake-ogg"));
    let agentCalls = 0;
    const runner = new BotRunner({
      home, workdir: home, config: {}, adapter,
      agentRun: async () => { agentCalls++; return okRun(); },
      voiceTranscribe: async () => ({ text: "不该转写", engine: "fake" }),
    });
    await runner.handleMessage(makeMsg({
      messageId: "1", text: "",
      attachments: [{ kind: "voice", fileId: "v1", mimeType: "audio/ogg", durationSeconds: 601 }],
    }));
    expect(adapter.downloads).toEqual([]);
    expect(agentCalls).toBe(0);
    expect(adapter.sent.map((s) => s.text).join("\n")).toContain("600 秒上限");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("BotRunner：转写 25000 字截到 20000 并明示", async () => {
  const home = tmpHome("nyra-b55-voice-cut-");
  try {
    const adapter = new FakeAdapter();
    adapter.files.set("v1", Buffer.from("fake-ogg"));
    let agentText = "";
    const runner = new BotRunner({
      home, workdir: home, config: {}, adapter,
      agentRun: async (_key, text) => { agentText = text; return okRun(); },
      voiceTranscribe: async () => ({ text: "字".repeat(25000), engine: "fake" }),
    });
    await runner.handleMessage(makeMsg({
      messageId: "1", text: "",
      attachments: [{ kind: "voice", fileId: "v1", mimeType: "audio/ogg", durationSeconds: 60 }],
    }));
    expect(agentText).toContain("字".repeat(20000));
    expect(agentText).not.toContain("字".repeat(20001));
    expect(adapter.edited.map((e) => e.text).join("\n")).toContain("只取前 20000 字");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- 5. workQueue ----

test("workQueue：积压到顶新任务抛错，幂等命中不占名额", async () => {
  const home = tmpHome("nyra-b55-wq-");
  try {
    await withEnv({ NYRA_LIMIT_WORK_QUEUE_TASKS: "2" }, async () => {
      const t1 = enqueueTask(home, "k1", "p1");
      enqueueTask(home, "k2", "p2");
      // 幂等命中回已有任务，不因积压满被拒。
      expect(enqueueTask(home, "k1", "p1").id).toBe(t1.id);
      expect(() => enqueueTask(home, "k3", "p3")).toThrow(WorkQueueError);
      expect(() => enqueueTask(home, "k3", "p3")).toThrow("积压已满");
      expect(() => enqueueTask(home, "k3", "p3")).toThrow("2 条上限");
      expect(listTasks(home).length).toBe(2);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("workQueue：key/幂等键/payload 超长抛错明示上限", async () => {
  const home = tmpHome("nyra-b55-wq-len-");
  try {
    expect(() => enqueueTask(home, "k".repeat(201), "p")).toThrow("200 字符上限");
    expect(() => enqueueTask(home, "k", "p", "i".repeat(201))).toThrow("幂等键太长");
    expect(() => enqueueTask(home, "k", "p".repeat(65537))).toThrow("65536 字符上限");
    expect(listTasks(home).length).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("workQueue：入队时剪最旧终态（幂等窗口随之缩短）", async () => {
  const home = tmpHome("nyra-b55-wq-prune-");
  try {
    const seed = (i: number): WorkTask => ({
      id: `t${i}`,
      key: `k${i}`,
      payload_hash: "abc123abc123",
      idempotency_key: `idem-t${i}`,
      status: "completed",
      node: "node-a",
      lease_token: null,
      lease_token_hash: null,
      lease_until: null,
      epoch: 1,
      retries: 0,
      created_at: `2026-12-0${i}T00:00:00.000Z`,
      claimed_at: `2026-12-0${i}T00:00:00.000Z`,
      completed_at: `2026-12-0${i}T01:00:00.000Z`,
    });
    writeFileSync(
      join(home, "work-queue.json"),
      JSON.stringify({ version: 1, tasks: [seed(1), seed(2), seed(3), seed(4)] }),
    );
    await withEnv({ NYRA_LIMIT_WORK_QUEUE_TERMINAL_KEEP: "2" }, async () => {
      const fresh = enqueueTask(home, "k-new", "p-new");
      expect(listTasks(home).map((t) => t.id)).toEqual(["t3", "t4", fresh.id]);
      // t1 已被剪：同一幂等键再提交是新任务，不再命中旧终态。
      const again = enqueueTask(home, "k1", "p1", "idem-t1");
      expect(again.id).not.toBe("t1");
      expect(again.status).toBe("queued");
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- 6. scheduler ----

test("scheduler：任务总数到顶 add 抛错，存量 load 不丢", async () => {
  const home = tmpHome("nyra-b55-sched-");
  try {
    await withEnv({ NYRA_LIMIT_SCHEDULE_TASKS: "2" }, async () => {
      const data: ScheduleData = { tasks: [] };
      addScheduleTask(data, { name: "a", prompt: "x", every_seconds: 60 });
      addScheduleTask(data, { name: "b", prompt: "x", every_seconds: 60 });
      expect(() => addScheduleTask(data, { name: "c", prompt: "x", every_seconds: 60 }))
        .toThrow(ScheduleError);
      expect(() => addScheduleTask(data, { name: "c", prompt: "x", every_seconds: 60 }))
        .toThrow("2 条上限");
      // 存量 3 条超过上限 2：load 照常全读，不丢。
      const path = join(home, "schedule.json");
      saveSchedule({
        tasks: ["a", "b", "c"].map((name) =>
          validateTask({ name, prompt: "x", every_seconds: 60 })),
      }, path);
      expect(loadSchedule(path).tasks.map((t) => t.name)).toEqual(["a", "b", "c"]);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("scheduler：max_turns 超上限 validate 抛错，env 放宽后可过", async () => {
  expect(() => validateTask({ name: "a", prompt: "x", every_seconds: 60, max_turns: 101 }))
    .toThrow("1–100");
  await withEnv({ NYRA_LIMIT_SCHEDULE_TASK_MAX_TURNS: "200" }, async () => {
    expect(validateTask({ name: "a", prompt: "x", every_seconds: 60, max_turns: 150 }).max_turns)
      .toBe(150);
  });
});

test("scheduler：单轮只认领前 N 条、最旧优先，未认领 last_run 不变", async () => {
  const home = tmpHome("nyra-b55-sched-claim-");
  try {
    await withEnv({ NYRA_LIMIT_SCHEDULE_DUE_PER_TICK: "2" }, async () => {
      const path = join(home, "schedule.json");
      const now = new Date("2026-12-16T10:00:00.000Z");
      const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
      // 文件序与新旧序故意打乱：b 最旧(5h)、e 次之(4h)。
      const spec: [string, number][] = [["a", 1], ["b", 5], ["c", 3], ["d", 2], ["e", 4]];
      saveSchedule({
        tasks: spec.map(([name, h]) => ({
          ...validateTask({ name, prompt: "x", every_seconds: 60 }),
          last_run: hoursAgo(h),
        })),
      }, path);
      const stderrChunks: string[] = [];
      const origWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string) => {
        stderrChunks.push(String(chunk));
        return true;
      }) as typeof process.stderr.write;
      let claimed;
      try {
        claimed = claimDueScheduleTasks(path, now);
      } finally {
        process.stderr.write = origWrite;
      }
      expect(claimed.map((t) => t.name)).toEqual(["b", "e"]);
      expect(stderrChunks.join("")).toContain("延后");
      expect(stderrChunks.join("")).toContain("3 条");
      const after = loadSchedule(path).tasks;
      const byName = new Map(after.map((t) => [t.name, t]));
      expect(byName.get("b")!.last_run).toBe(now.toISOString());
      expect(byName.get("e")!.last_run).toBe(now.toISOString());
      // 未认领的保持到期、last_run 原样。
      expect(byName.get("a")!.last_run).toBe(hoursAgo(1));
      expect(byName.get("c")!.last_run).toBe(hoursAgo(3));
      expect(byName.get("d")!.last_run).toBe(hoursAgo(2));
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- 7/8. 群共享预算、发送队列、房间数 ----

function twoBots(): BotConfig[] {
  return [
    { id: "bot1", name: "One", role: "R", instructions: "Own ideas" },
    { id: "bot2", name: "Two", role: "R", instructions: "Own ideas" },
  ];
}

test("groups：一条机主消息全体成员共用同一份委派预算对象，下一条换新", async () => {
  const home = tmpHome("nyra-b55-group-budget-");
  try {
    const ctxs: BotTurnContext[] = [];
    const store = new GroupStore(join(home, "groups"), {
      home,
      botRunner: async (bot, _prompt, ctx) => {
        ctxs.push(ctx);
        return { text: `${bot.id} 回复` };
      },
    });
    store.create("dev", "开发群", twoBots());
    await store.send("dev", "大家说说");
    expect(ctxs.length).toBe(2);
    expect(ctxs[0]!.delegateBudget).toBeDefined();
    expect(ctxs[0]!.delegateBudget).toBe(ctxs[1]!.delegateBudget);
    const firstBudget = ctxs[0]!.delegateBudget;
    await store.send("dev", "再说一次");
    expect(ctxs.length).toBe(4);
    expect(ctxs[2]!.delegateBudget).toBe(ctxs[3]!.delegateBudget);
    expect(ctxs[2]!.delegateBudget).not.toBe(firstBudget);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("groupSession：每条机主消息全体成员共用同一份委派预算对象", async () => {
  const home = tmpHome("nyra-b55-session-budget-");
  try {
    const ctxs: BotTurnContext[] = [];
    const store = new GroupStore(join(home, "groups"), {
      home,
      botRunner: async (bot, _prompt, ctx) => {
        ctxs.push(ctx);
        return { text: `${bot.id} 的想法` };
      },
    });
    store.create("room-1", "测试房间", twoBots());
    const { session } = createGroupSession(home, "room-1", { store });
    await runSessionRound(home, session.id, "@所有人 大家说说想法", {
      store, ledger: null, rounds: 2,
    });
    expect(ctxs.length).toBe(2);
    expect(ctxs[0]!.delegateBudget).toBeDefined();
    expect(ctxs[0]!.delegateBudget).toBe(ctxs[1]!.delegateBudget);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("groups：每房间发送队列到顶抛 GroupError 明示排队已满，空后可再发", async () => {
  const home = tmpHome("nyra-b55-group-queue-");
  try {
    await withEnv({ NYRA_LIMIT_GROUP_SEND_QUEUE_PER_ROOM: "2" }, async () => {
      const gate = deferred();
      let runnerCalls = 0;
      const store = new GroupStore(join(home, "groups"), {
        home,
        botRunner: async (bot) => {
          runnerCalls++;
          await gate.promise;
          return { text: `${bot.id} 回复` };
        },
      });
      store.create("dev", "开发群", twoBots());
      const p1 = store.send("dev", "第一条");
      await until(() => runnerCalls >= 1, "第一条开始跑");
      // 同房间再占一个串行槽（深度 2 = 上限），第三条 send 应被拒。
      const p2 = store.appendTranscript("dev", [
        { sender: "user", content: "占位", time: new Date().toISOString() },
      ]);
      await expect(store.send("dev", "第三条")).rejects.toThrow(GroupError);
      await expect(store.send("dev", "第三条")).rejects.toThrow("排队已满");
      gate.release();
      await p1;
      await p2;
      // 队列空了深度归零、Map 条目已删：再发照常。
      const again = await store.send("dev", "队列空后再发");
      expect(again.messages.length).toBeGreaterThan(0);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("groups：房间数到顶 create 抛错明示上限", async () => {
  const home = tmpHome("nyra-b55-group-rooms-");
  try {
    await withEnv({ NYRA_LIMIT_GROUP_ROOMS: "2" }, async () => {
      const store = new GroupStore(join(home, "groups"), { home });
      store.create("r1", "一号群", twoBots());
      store.create("r2", "二号群", twoBots());
      expect(() => store.create("r3", "三号群", twoBots())).toThrow(GroupError);
      expect(() => store.create("r3", "三号群", twoBots())).toThrow("2 个上限");
      expect(store.listRooms().length).toBe(2);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
