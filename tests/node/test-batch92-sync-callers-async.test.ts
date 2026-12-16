// tests/node/test-batch92-sync-callers-async.test.ts — 第 92 批子任务 C 守卫。
//
// 三处同步调用方切 async（91 批登记残余收口）：
//   1) 四渠道 async 解析内的 getFileKey 文件钥匙同步小读 →
//      getFileKeyAsync（telegram resolve/describe、discord、slack、
//      whatsapp 含 app secret 急切解析）；同步解析保留兼容。
//   2) makeTieredCapCheck 同步回调 → makeTieredCapCheckAsync
//      （evaluateTieredCapsAsync + pauseForCapAsync +
//      tieredReserveLimitsAsync），生产调用方 cli/bot 切走；Agent 全链
//      await（checkCost/reserveNextCall/checkTieredPreCall/预留层/
//      子任务透传/并行线程预留/自动压缩记账），同步回调仍可传。
//   3) cli 守护循环同步调用方 → runDueReconciliationsAsync +
//      loadConfigAsync（守护段六处）；无 Async 双生的轮询器
//      （responsibilities/dream/proactivity/eventTriggers 的账本读）
//      保留同步并登记残余，不假装整链 async。
// 文案/fail-closed 与同步版逐字一致。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import {
  describeTelegramToken, describeTelegramTokenAsync,
  resolveTelegramToken, resolveTelegramTokenAsync,
} from "../../src/bot/telegramToken.ts";
import {
  resolveDiscordToken, resolveDiscordTokenAsync,
  resolveSlackTokens, resolveSlackTokensAsync,
  resolveWhatsAppCredentials, resolveWhatsAppCredentialsAsync,
} from "../../src/bot/index.ts";
import { keysPath } from "../../src/keystore.ts";
import {
  listPauses, makeTieredCapCheck, makeTieredCapCheckAsync, setCap,
  tieredReserveLimits, tieredReserveLimitsAsync, type TieredCtxHolder,
} from "../../src/costCaps.ts";
import { UsageLedger } from "../../src/usageLedger.ts";
import { summarizeWithProvider } from "../../src/compact.ts";
import { runParallelDelegate, type ParallelThreadOutcome } from "../../src/parallelDelegate.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
function cleanup(home: string): void {
  rmSync(home, { recursive: true, force: true });
}

async function withEnv<T>(vars: Record<string, string | null>, fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    if (v === null) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const CLEAR_CHANNEL_ENV: Record<string, string | null> = {
  TELEGRAM_BOT_TOKEN: null,
  DISCORD_BOT_TOKEN: null,
  SLACK_APP_TOKEN: null,
  SLACK_BOT_TOKEN: null,
  WHATSAPP_ACCESS_TOKEN: null,
  WHATSAPP_PHONE_NUMBER_ID: null,
  WHATSAPP_APP_SECRET: null,
  NYRA_VAULT_PASSWORD: null,
};

function writeKeys(home: string, keys: Record<string, string>): void {
  writeFileSync(keysPath(home), JSON.stringify({ version: 1, keys }, null, 2) + "\n", { mode: 0o600 });
}

function recordUsage(home: string, agent: string, tokens: number, spentUsd: number | null): void {
  new UsageLedger(home).recordDelta({
    calls: 1, reported_calls: 1, missing_calls: 0,
    prompt_tokens: tokens, completion_tokens: 0, total_tokens: tokens,
    prompt_samples: 0, completion_samples: 0, total_samples: 0,
    last_prompt_tokens: tokens, context_window_tokens: null, context_remaining_tokens: null,
  } as never, null, spentUsd, null, "fake-1", new Date(), agent);
}

// ---------------------------------------------------------------------------
// 1) 四渠道文件来源 async 解析
// ---------------------------------------------------------------------------

test("batch92: 四渠道 async 解析文件来源与同步版逐字等价", async () => {
  const home = tmpHome("nyra-b92-channels-");
  try {
    writeKeys(home, {
      TELEGRAM_BOT_TOKEN: "tg-file",
      DISCORD_BOT_TOKEN: "dc-file",
      SLACK_APP_TOKEN: "xapp-file",
      SLACK_BOT_TOKEN: "xoxb-file",
      WHATSAPP_ACCESS_TOKEN: "wa-file",
      WHATSAPP_PHONE_NUMBER_ID: "15550001",
      WHATSAPP_APP_SECRET: "wa-secret-file",
    });
    await withEnv(CLEAR_CHANNEL_ENV, async () => {
      expect(await resolveTelegramTokenAsync(home)).toEqual(resolveTelegramToken(home));
      expect(await resolveTelegramTokenAsync(home)).toEqual({ token: "tg-file", source: "file" });
      expect(await describeTelegramTokenAsync(home)).toEqual(describeTelegramToken(home));
      expect((await describeTelegramTokenAsync(home)).source).toBe("file");
      expect(await resolveDiscordTokenAsync(home)).toEqual(resolveDiscordToken(home));
      expect(await resolveDiscordTokenAsync(home)).toEqual({ token: "dc-file", source: "file" });
      expect(await resolveSlackTokensAsync(home)).toEqual(resolveSlackTokens(home));
      expect(await resolveSlackTokensAsync(home))
        .toEqual({ appToken: "xapp-file", botToken: "xoxb-file", source: "file" });
      expect(await resolveWhatsAppCredentialsAsync(home)).toEqual(resolveWhatsAppCredentials(home));
      expect(await resolveWhatsAppCredentialsAsync(home)).toEqual({
        token: "wa-file", phoneNumberId: "15550001", appSecret: "wa-secret-file", source: "file",
      });
    });
    // env 来源时 whatsapp app secret 仍急切从文件补（口径不变）。
    await withEnv({
      ...CLEAR_CHANNEL_ENV,
      WHATSAPP_ACCESS_TOKEN: "wa-env",
      WHATSAPP_PHONE_NUMBER_ID: "15550002",
    }, async () => {
      expect(await resolveWhatsAppCredentialsAsync(home)).toEqual({
        token: "wa-env", phoneNumberId: "15550002", appSecret: "wa-secret-file", source: "env",
      });
    });
  } finally {
    cleanup(home);
  }
});

test("batch92: 四渠道 async 解析缺失/半缺口径与同步版一致", async () => {
  const home = tmpHome("nyra-b92-channels-missing-");
  try {
    await withEnv(CLEAR_CHANNEL_ENV, async () => {
      expect(await resolveTelegramTokenAsync(home)).toEqual({ token: null, source: "missing" });
      expect(await describeTelegramTokenAsync(home))
        .toEqual({ present: false, source: "missing", detail: "未配置" });
      expect(await resolveDiscordTokenAsync(home)).toEqual({ token: null, source: "missing" });
      expect(await resolveSlackTokensAsync(home))
        .toEqual({ appToken: null, botToken: null, source: "missing" });
      expect(await resolveWhatsAppCredentialsAsync(home))
        .toEqual({ token: null, phoneNumberId: null, appSecret: null, source: "missing" });
    });
    // slack 只凑齐一个文件 token：能拼一个算一个、source 仍 missing。
    writeKeys(home, { SLACK_APP_TOKEN: "xapp-only" });
    await withEnv(CLEAR_CHANNEL_ENV, async () => {
      expect(await resolveSlackTokensAsync(home)).toEqual(resolveSlackTokens(home));
      expect(await resolveSlackTokensAsync(home))
        .toEqual({ appToken: "xapp-only", botToken: null, source: "missing" });
    });
  } finally {
    cleanup(home);
  }
});

// ---------------------------------------------------------------------------
// 2) 分层回调 async
// ---------------------------------------------------------------------------

test("batch92: makeTieredCapCheckAsync 未超回 null、触顶文案与同步版一致并建暂停", async () => {
  const home = tmpHome("nyra-b92-tiered-");
  try {
    const checkAsync = makeTieredCapCheckAsync(home, "bot-a", { runId: "run-b92-1" });
    expect(await checkAsync(0, 0)).toBeNull();
    recordUsage(home, "bot-a", 150, null);
    setCap(home, "agent:bot-a", { dayTokens: 100, reason: "测试" });
    const verdict = await checkAsync(null, 0);
    expect(verdict?.exceeded).toBe(true);
    expect(verdict?.message).toContain("分层成本上限已超");
    // 同步版同一口径（同 agent 同层同日暂停去重，不重复建）。
    const syncVerdict = makeTieredCapCheck(home, "bot-a", { runId: "run-b92-1" })(null, 0);
    expect(syncVerdict).toEqual(verdict);
    const pauses = listPauses(home);
    expect(pauses.length).toBe(1);
    expect(pauses[0]!.runId).toBe("run-b92-1");
    expect(pauses[0]!.agent).toBe("bot-a");
  } finally {
    cleanup(home);
  }
});

test("batch92: makeTieredCapCheckAsync 判定失败 fail-closed、文案与同步版一致", async () => {
  const home = tmpHome("nyra-b92-tiered-bad-");
  try {
    const verdict = await makeTieredCapCheckAsync(home, "!!bad id!!")(0, 0);
    expect(verdict?.exceeded).toBe(true);
    expect(verdict?.message).toContain("成本上限判定失败，已按超限中止");
    expect(makeTieredCapCheck(home, "!!bad id!!")(0, 0)).toEqual(verdict);
  } finally {
    cleanup(home);
  }
});

test("batch92: tieredReserveLimitsAsync 与同步版等价、校验文案不变", async () => {
  const home = tmpHome("nyra-b92-reserve-");
  try {
    expect(await tieredReserveLimitsAsync(home, "bot-a")).toEqual([]);
    recordUsage(home, "bot-a", 10, 0.03);
    setCap(home, "agent:bot-a", { dayUsd: 1, reason: "测试" });
    const asyncLimits = await tieredReserveLimitsAsync(home, "bot-a");
    expect(asyncLimits).toEqual(tieredReserveLimits(home, "bot-a"));
    expect(asyncLimits).toEqual([{ scope: "tiered:agent:bot-a:day", limitUsd: 1, spentUsd: 0.03 }]);
    // 回调挂载的预留层同样走 async 面。
    const check = makeTieredCapCheckAsync(home, "bot-a");
    expect(await check.reserveLimits!()).toEqual(asyncLimits);
    await expect(tieredReserveLimitsAsync(home, "!!bad id!!"))
      .rejects.toThrow("判定分层上限须给合法的 agent id");
  } finally {
    cleanup(home);
  }
});

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: "你好", tool_calls: [] } }] };
  }
}

test("batch92: Agent 接 async 分层回调触顶中止并建暂停（不 fail-open）", async () => {
  const home = tmpHome("nyra-b92-agent-");
  const workdir = tmpHome("nyra-b92-agent-wd-");
  try {
    recordUsage(home, "bot-a", 150, null);
    setCap(home, "agent:bot-a", { dayTokens: 100, reason: "测试" });
    const ctx: TieredCtxHolder = { runId: "run-b92-agent" };
    const agent = new Agent(new FakeProvider() as never, {
      workdir, home, mode: "full", skillsDirs: [],
      tieredCapCheck: makeTieredCapCheckAsync(home, "bot-a", ctx),
    });
    await expect(agent.run("说你好")).rejects.toThrow("分层成本上限已超");
    const pauses = listPauses(home);
    expect(pauses.length).toBe(1);
    expect(pauses[0]!.runId).toBe("run-b92-agent");
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch92: Agent 接 async 分层回调未超正常跑完", async () => {
  const home = tmpHome("nyra-b92-agent-ok-");
  const workdir = tmpHome("nyra-b92-agent-ok-wd-");
  try {
    const agent = new Agent(new FakeProvider() as never, {
      workdir, home, mode: "full", skillsDirs: [],
      tieredCapCheck: makeTieredCapCheckAsync(home, "bot-a", {}),
    });
    expect(await agent.run("说你好")).toContain("你好");
    expect(listPauses(home).length).toBe(0);
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch92: compact onResponse async 被 await、抛错仍上抛", async () => {
  const provider = {
    async chat(): Promise<Record<string, unknown>> {
      return { choices: [{ message: { content: "摘要" } }] };
    },
  };
  let accounted = false;
  const summary = await summarizeWithProvider(provider, [{ role: "user", content: "旧消息" }], async () => {
    await new Promise((r) => setTimeout(r, 1));
    accounted = true;
  });
  expect(summary).toBe("摘要");
  expect(accounted).toBe(true);
  await expect(summarizeWithProvider(provider, [{ role: "user", content: "旧消息" }], async () => {
    throw new Error("分层成本上限已超");
  })).rejects.toThrow("分层成本上限已超");
});

test("batch92: parallelDelegate reserveThread async 结论被 await", async () => {
  const started: number[] = [];
  const result = await runParallelDelegate(
    async (_spec, index): Promise<ParallelThreadOutcome> => {
      started.push(index);
      return { ok: true, summary: `线程 ${index} 完成`, spentUsd: 0, model: "fake-1" };
    },
    [{ task: "线程 0" }, { task: "线程 1" }, { task: "线程 2" }],
    {
      maxConcurrency: 3,
      reserveThread: async (_spec, index) => {
        await new Promise((r) => setTimeout(r, 1));
        if (index === 1) return { ok: false, reason: "分层成本上限已超" };
        if (index === 2) throw new Error("判定炸了");
        return { ok: true, reservationId: `rsv-${index}` };
      },
    },
  );
  expect(result.succeeded).toBe(1);
  expect(result.rejected).toBe(2);
  expect(started).toEqual([0]);
  const errors = result.results.map((r) => r.error ?? "");
  expect(errors[1]).toContain("分层成本上限已超");
  expect(errors[2]).toContain("预算预留检查失败：判定炸了");
});

// ---------------------------------------------------------------------------
// 静态守卫：生产调用已切、同步版保留、残余钉死
// ---------------------------------------------------------------------------

test("batch92 静态守卫: 四渠道 async 解析只剩同步版用 getFileKey", () => {
  const telegram = read("src/bot/telegramToken.ts");
  expect(count(telegram, "getFileKey")).toBe(1); // resolveTelegramToken 同步版
  expect(count(telegram, "getFileKeyAsync")).toBe(2); // resolve/describe async
  const bot = read("src/bot/index.ts");
  expect(count(bot, "getFileKey")).toBe(6); // discord1+slack2+whatsapp3 同步版
  expect(count(bot, "getFileKeyAsync")).toBe(6); // 同三渠道 async 版
});

test("batch92 静态守卫: 分层回调生产调用已切 async、Agent 全链 await", () => {
  const costCaps = read("src/costCaps.ts");
  expect(costCaps).toContain("export function makeTieredCapCheckAsync(");
  expect(costCaps).toContain("export async function tieredReserveLimitsAsync(");
  expect(costCaps).toContain("export function makeTieredCapCheck("); // 同步版保留
  expect(costCaps).toContain("export function tieredReserveLimits(");
  for (const path of ["src/cli.ts", "src/bot/index.ts"]) {
    const src = read(path);
    expect(count(src, "makeTieredCapCheck"), path).toBe(0);
    expect(count(src, "makeTieredCapCheckAsync"), path).toBe(1);
  }
  const agent = read("src/agent.ts");
  expect(count(agent, "pauseForUnknownAmount")).toBe(0);
  expect(agent).toContain("await pauseForUnknownAmountAsync(this.home");
  // checkCost 定义 1 处 + await 调用 6 处（自动压缩/主轮/重试/语音/回读/
  // 视觉）+ emitCostUpdate 注释 1 处。
  expect(count(agent, "checkCost")).toBe(8);
  expect(agent.match(/await this\.checkCost\(\)/g)?.length ?? 0).toBe(6);
  expect(agent.match(/await this\.reserveNextCall\(/g)?.length ?? 0).toBe(2);
  expect(agent.match(/await this\.checkTieredPreCall\(/g)?.length ?? 0).toBe(5);
  expect(agent).toContain("verdict = await this.tieredCapCheck(");
  const compact = read("src/compact.ts");
  expect(compact).toContain("await onResponse?.(response);");
  const parallel = read("src/parallelDelegate.ts");
  expect(parallel).toContain("verdict = await opts.reserveThread(spec, index);");
});

test("batch92 静态守卫: cli 守护循环切 Async 面、残余同步读钉死", () => {
  const cli = read("src/cli.ts");
  expect(count(cli, "runDueReconciliations")).toBe(0);
  expect(cli).toContain("const report = await runDueReconciliationsAsync(home);");
  // 守护段（事件源轮询装配 → runDaemon）内 loadConfig 全切 async。
  const start = cli.indexOf("守护进程每轮顺带跑应用事件源轮询");
  const end = cli.indexOf("const done = await runDaemon(");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const daemon = cli.slice(start, end);
  expect(count(daemon, "loadConfig")).toBe(0);
  expect(count(daemon, "loadConfigAsync")).toBe(6);
  // 第 93 批：轮询器账本读已切 Async 双生，守护段同步读清零。
  for (const name of ["loadResponsibilities", "loadProactivityConfig", "readDreamState"]) {
    expect(count(daemon, name), name).toBe(0);
    expect(count(daemon, `${name}Async`), name).toBeGreaterThan(0);
  }
  // 本批新改文件用户可见文字不含 angel 子串（cli 既有迁移别名导入除外，
  // 不在本批改动面）。
  for (const path of ["src/agent.ts", "src/bot/index.ts", "src/bot/telegramToken.ts",
    "src/costCaps.ts", "src/compact.ts", "src/parallelDelegate.ts"]) {
    expect(read(path).toLowerCase(), path).not.toContain("angel");
  }
});
