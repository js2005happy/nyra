// tests/node/test-batch90-display-async.test.ts — 第 90 批子任务 D 守卫。
//
// 同步显示面 async 化（89 批登记收口）：
//   - handleBotStatus：本批补 handleBotStatusAsync（四渠道 async
//     token 解析 + 电脑账本 async 双生），`nyra bot status` 生产
//     路径（handleBot 的 status 分支）切 async；同步版保留作公开
//     兼容面、标 @deprecated，输出文案逐字一致（行为等价实测）。
//     loadConfig 与 pidfile 仍是同步小读（无 async 双生，残余登记）。
//   - sessionsView / listChiefRuns：84 批已有 sessionsViewAsync /
//     listChiefRunsAsync 且 GET /api/sessions 已切生产路径，本批
//     只钉死不回潮（同步版保留兼容、内部同步读计数一处）。
//   - buildChannelAdapter：88 批已有 buildChannelAdapterAsync 且
//     网关 start / channels health 已切生产路径，本批只钉死不
//     回潮（同步版保留兼容、内部四渠道同步解析各一处）。
// 同步版删除一律不在本批：须机主确认无外部同步调用方。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleBotStatus, handleBotStatusAsync } from "../../src/bot/index.ts";
import { listChiefRuns, listChiefRunsAsync } from "../../src/chiefGroup.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;

const TOKEN_ENVS = [
  "TELEGRAM_BOT_TOKEN", "DISCORD_BOT_TOKEN",
  "SLACK_APP_TOKEN", "SLACK_BOT_TOKEN",
  "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET",
] as const;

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

async function captureStdout(fn: () => number | Promise<number>): Promise<{ code: number; text: string }> {
  const out: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await fn();
    return { code, text: out.join("") };
  } finally {
    process.stdout.write = orig;
  }
}

// ---- handleBotStatusAsync 双生 ----

test("batch90: handleBotStatusAsync 与同步版输出逐字一致（全渠道已配）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b90-bot-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ bot: { agent: "nyra" } }));
  await withEnv({
    TELEGRAM_BOT_TOKEN: "tg-token-0123456789",
    DISCORD_BOT_TOKEN: "dc-token-0123456789",
    SLACK_APP_TOKEN: "xapp-0123456789",
    SLACK_BOT_TOKEN: "xoxb-0123456789",
    WHATSAPP_ACCESS_TOKEN: "wa-token-0123456789",
    WHATSAPP_PHONE_NUMBER_ID: "1234567890",
    WHATSAPP_APP_SECRET: null,
  }, async () => {
    const sync = await captureStdout(() => handleBotStatus(home));
    const asyncOut = await captureStdout(() => handleBotStatusAsync(home));
    expect(asyncOut.code).toBe(0);
    expect(asyncOut.text).toBe(sync.text);
    expect(asyncOut.text).toContain("Telegram Bot：未运行，Token：已配置（env，");
    expect(asyncOut.text).toContain("Discord Bot：未运行，Token：已配置（env，");
    expect(asyncOut.text).toContain("Slack Bot：未运行，Token：已配置（env，");
    expect(asyncOut.text).toContain("WhatsApp Bot：未运行，Token：已配置（env，");
    expect(asyncOut.text).toContain("号码 1234567890）");
    expect(asyncOut.text).toContain("渠道网关：未运行（nyra channels status 看详情）");
    expect(asyncOut.text).toContain("电脑：0 台（醒着 0，休眠 0）");
    expect(asyncOut.text).toContain("详情见 docs/bot.md 与 docs/bot-computer.md。");
    // 明文 token 不回显。
    expect(asyncOut.text).not.toContain("tg-token-0123456789");
    expect(asyncOut.text).not.toContain("wa-token-0123456789");
  });
});

test("batch90: handleBotStatusAsync 与同步版输出逐字一致（全未配 + 连接器来源）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b90-bot2-"));
  const cleared = Object.fromEntries(TOKEN_ENVS.map((k) => [k, null]));
  await withEnv(cleared, async () => {
    const sync = await captureStdout(() => handleBotStatus(home));
    const asyncOut = await captureStdout(() => handleBotStatusAsync(home));
    expect(asyncOut).toEqual(sync);
    expect(asyncOut.text).toContain("Telegram Bot：未运行，Token：未配置");
    expect(asyncOut.text).toContain("Slack Bot：未运行，Token：未配置（需 app token + bot token）");
    expect(asyncOut.text).toContain("WhatsApp Bot：未运行，Token：未配置（需 access token + 号码 id）");
  });
  // 连接器来源：只报已配置、不交换 surrogate、不回显（async 同口径）。
  writeFileSync(join(home, "config.json"),
    JSON.stringify({ bot: { telegram: { token_source: "connector" } } }));
  await withEnv(cleared, async () => {
    const sync = await captureStdout(() => handleBotStatus(home));
    const asyncOut = await captureStdout(() => handleBotStatusAsync(home));
    expect(asyncOut).toEqual(sync);
    expect(asyncOut.text).toContain("启动时交换，不回显");
  });
});

test("batch90: bot status 生产路径切 async、同步版保留兼容计数钉死", () => {
  const bot = read("src/bot/index.ts");
  expect(bot).toContain("export function handleBotStatus(home: string): number {");
  expect(bot).toContain("export async function handleBotStatusAsync(home: string): Promise<number> {");
  expect(bot).toContain("@deprecated 第 90 批登记：async 路径改用 handleBotStatusAsync。");
  // 生产调用方只剩 async 一处（定义处不算调用）。
  expect(bot).toContain("return handleBotStatusAsync(resolvedHome);");
  expect(count(bot, "handleBotStatus")).toBe(1); // 仅同步定义
  expect(count(bot, "handleBotStatusAsync")).toBe(2); // 定义 + 生产调用
  // async 双生内部走 async 解析与电脑账本 async 双生。
  const asyncBody = bot.slice(
    bot.indexOf("export async function handleBotStatusAsync("),
    bot.indexOf("export function handleApprovals("),
  );
  for (const name of [
    "describeTelegramTokenAsync", "resolveDiscordTokenAsync",
    "resolveSlackTokensAsync", "resolveWhatsAppCredentialsAsync",
    "computerResourceSummaryAsync", "listComputersAsync",
  ]) {
    expect(asyncBody, name).toContain(`await ${name}(`);
  }
  // 同步版内部同步读各一处不回潮（87/89 批计数口径不变）。
  expect(count(bot, "describeTelegramToken")).toBe(1);
  expect(bot.match(/\bresolveSlackTokens\(resolvedHome\)/g)).toHaveLength(1);
  expect(bot.match(/\bresolveWhatsAppCredentials\(resolvedHome\)/g)).toHaveLength(1);
  expect(bot.match(/\bresolveDiscordToken\(resolvedHome\)/g)).toHaveLength(1);
  expect(count(bot, "computerResourceSummary")).toBe(1);
  expect(count(bot, "listComputers")).toBe(1);
});

// ---- sessionsView / listChiefRuns（84 批已切，本批钉死） ----

test("batch90: sessionsViewAsync/listChiefRunsAsync 生产路径已切、同步保留", async () => {
  const gateway = read("src/gateway.ts");
  expect(gateway).toContain("sessionsView(): Record<string, unknown>");
  expect(gateway).toContain("async sessionsViewAsync(): Promise<Record<string, unknown>>");
  expect(gateway).toContain("await this.sessionsViewAsync()");
  // 同步 sessionsView 内部 listChiefRuns 一处；生产零同步调用。
  expect(count(gateway, "listChiefRuns")).toBe(1);
  expect(gateway.match(/\b(?:this|gw|gateway)\.sessionsView\(/g) ?? []).toHaveLength(0);

  const chief = read("src/chiefGroup.ts");
  expect(chief).toContain("export function listChiefRuns(home: string, roomId?: string): ChiefRun[]");
  expect(chief).toContain("export async function listChiefRunsAsync(home: string, roomId?: string): Promise<ChiefRun[]>");

  const home = mkdtempSync(join(tmpdir(), "nyra-b90-chief-"));
  expect(await listChiefRunsAsync(home)).toEqual(listChiefRuns(home));
  expect(await listChiefRunsAsync(home)).toEqual([]);
});

// ---- buildChannelAdapter（88 批已切，本批钉死） ----

test("batch90: buildChannelAdapterAsync 生产路径已切、同步保留", () => {
  const chGateway = read("src/channels/gateway.ts");
  expect(chGateway).toContain("export function buildChannelAdapter(channel: BotChannel, home: string)");
  expect(chGateway).toContain("export async function buildChannelAdapterAsync(");
  // 同步定义一处、生产零调用；网关默认构造走 async。
  expect(count(chGateway, "buildChannelAdapter")).toBe(1);
  expect(chGateway).toContain("return buildChannelAdapterAsync(channel, this.home, this.config);");
  for (const name of [
    "resolveTelegramToken", "resolveDiscordToken",
    "resolveSlackTokens", "resolveWhatsAppCredentials",
  ]) {
    expect(count(chGateway, name), name).toBe(1);
    expect(count(chGateway, `${name}Async`), `${name}Async`).toBe(1);
  }

  const chCli = read("src/channels/cli.ts");
  expect(count(chCli, "buildChannelAdapter")).toBe(0);
  expect(chCli).toContain("await buildChannelAdapterAsync(kind.kind, home, config)");
});
