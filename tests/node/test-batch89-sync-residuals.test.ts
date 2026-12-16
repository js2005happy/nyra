// tests/node/test-batch89-sync-residuals.test.ts — 第 89 批子任务 B 守卫。
//
// 88 批登记残余（gateway/channels/team 同步面）逐项处置：
//   - gateway 同步 sessionsView 内 listChiefRuns 一处：真同步契约
//     保留（生产零调用、HTTP 走 sessionsViewAsync、同步签名无法
//     await），标 @deprecated，计数钉死。
//   - channels 同步 buildChannelAdapter 内四渠道同步解析各一处：
//     真同步契约保留（生产零调用、网关/health 走 Async 版），
//     登记理由写在定义处，计数钉死。
//   - describeTelegramToken 同步显示：本批补 async 双生
//     describeTelegramTokenAsync（连接器来源不交换 surrogate、
//     不做网络请求，文案与同步版逐字一致），channels cli 与 bot
//     单渠道 status 两个 async 调用方切走；同步版只剩
//     handleBotStatus 同步显示一处（其含电脑账本同步段，不归本批）。
//   - team 同步定义内部互调：补 saveTeamStoreAsync，四个 async
//     双生落盘切走；同步导出逐个标 @deprecated 指向 async 双生，
//     内部互调计数钉死。appendTeamAudit（账本轮转无 async 原语）
//     与 checkAutoAllowed（governance 无 async 面）登记残余。
//   - teamHandover 同步定义内部互调：同步四件生产零调用、只剩
//     ack 内 readHandover 一处；共用核同步小段（契约/beads/审计/
//     包文件读写）无 async 原语登记残余，计数钉死。
//     resolveBotComputer 与电脑账本调用点不归本批，不在此钉。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  describeTelegramToken, describeTelegramTokenAsync,
} from "../../src/bot/telegramToken.ts";
import {
  loadTeamStoreAsync, saveTeamStoreAsync, teamsPath,
} from "../../src/team.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;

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

// ---- describeTelegramTokenAsync 双生 ----

test("batch89: describeTelegramTokenAsync 与同步版等价（env/缺失/连接器）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b89-tg-"));
  await withEnv({ TELEGRAM_BOT_TOKEN: "123456:fake-token-for-test", NYRA_VAULT_PASSWORD: null }, async () => {
    expect(await describeTelegramTokenAsync(home)).toEqual(describeTelegramToken(home));
    expect((await describeTelegramTokenAsync(home)).source).toBe("env");
  });
  await withEnv({ TELEGRAM_BOT_TOKEN: null, NYRA_VAULT_PASSWORD: null }, async () => {
    expect(await describeTelegramTokenAsync(home)).toEqual(describeTelegramToken(home));
    expect(await describeTelegramTokenAsync(home)).toEqual({
      present: false, source: "missing", detail: "未配置",
    });
  });
  // 连接器来源：只报已配置，不交换 surrogate、不做网络请求（无 authd 也秒回）。
  const connectorConfig = { bot: { telegram: { token_source: "connector" } } };
  await withEnv({ TELEGRAM_BOT_TOKEN: null, NYRA_VAULT_PASSWORD: null }, async () => {
    const desc = await describeTelegramTokenAsync(home, connectorConfig);
    expect(desc).toEqual(describeTelegramToken(home, connectorConfig));
    expect(desc.present).toBe(true);
    expect(desc.source).toBe("connector");
  });
});

test("batch89: describeTelegramToken async 调用方已切、同步只剩 handleBotStatus", () => {
  const chCli = read("src/channels/cli.ts");
  expect(count(chCli, "describeTelegramToken")).toBe(0);
  expect(chCli).toContain("await describeTelegramTokenAsync(home, config)");

  const bot = read("src/bot/index.ts");
  // 同步一处（handleBotStatus 同步显示）+ async 一处（单渠道 status）。
  expect(count(bot, "describeTelegramToken")).toBe(1);
  expect(bot).toContain("tokenLine = describeTelegramToken(resolvedHome, config).detail;");
  expect(bot).toContain("const desc = await describeTelegramTokenAsync(resolvedHome, config);");
  expect(bot).toContain("describeTelegramTokenAsync,");

  const tg = read("src/bot/telegramToken.ts");
  expect(tg).toContain("export async function describeTelegramTokenAsync(");
  // async 双生绝不交换 surrogate。
  const asyncBody = tg.slice(tg.indexOf("export async function describeTelegramTokenAsync("));
  expect(asyncBody).not.toContain("fetchConnectorSurrogate");
  expect(asyncBody).toContain("await getCredentialAsync(TELEGRAM_TOKEN_KEY, home)");
});

// ---- saveTeamStoreAsync 双生 ----

test("batch89: saveTeamStoreAsync 原子落盘、loadTeamStoreAsync 读回一致", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b89-team-"));
  const store = {
    version: 1 as const,
    teams: [{
      id: "team_0123456789ab", name: "alpha", chief: "chief1",
      members: ["member1"], created_at: "2026-01-01T00:00:00.000Z",
      created_by: "cli", status: "active" as const,
    }],
  };
  await saveTeamStoreAsync(home, store);
  expect(await loadTeamStoreAsync(home)).toEqual(store);
  if (process.platform !== "win32") {
    expect(statSync(teamsPath(home)).mode & 0o777).toBe(0o600);
  }
  // 覆写同样原子（无 tmp 残留口径与同步版一致）。
  await saveTeamStoreAsync(home, { version: 1, teams: [] });
  expect((await loadTeamStoreAsync(home)).teams).toEqual([]);
});

test("batch89: team async 双生落盘已切 saveTeamStoreAsync、同步计数钉死", () => {
  const team = read("src/team.ts");
  expect(team).toContain("export async function saveTeamStoreAsync(");
  // saveTeamStore：定义一处 + 同步四件内部各一处；Async：定义 + 双生四处。
  expect(count(team, "saveTeamStore")).toBe(5);
  expect(count(team, "saveTeamStoreAsync")).toBe(5);
  expect(team.match(/await saveTeamStoreAsync\(home, store\)/g)).toHaveLength(4);
});

// ---- 真同步契约残余钉死 ----

test("batch89: gateway sessionsView / channels buildChannelAdapter 同步契约钉死", () => {
  const gateway = read("src/gateway.ts");
  expect(count(gateway, "listChiefRuns")).toBe(1);
  expect(gateway).toContain("@deprecated 第 89 批登记：async 路径改用 sessionsViewAsync。");
  expect(gateway).toContain("sessionsView(): Record<string, unknown>");
  expect(gateway).toContain("async sessionsViewAsync(): Promise<Record<string, unknown>>");
  expect(gateway).toContain("await this.sessionsViewAsync()");

  const chGateway = read("src/channels/gateway.ts");
  expect(count(chGateway, "buildChannelAdapter")).toBe(1);
  for (const name of [
    "resolveTelegramToken", "resolveDiscordToken",
    "resolveSlackTokens", "resolveWhatsAppCredentials",
  ]) {
    expect(count(chGateway, name), name).toBe(1);
    expect(count(chGateway, `${name}Async`), `${name}Async`).toBe(1);
  }
  expect(chGateway).toContain("第 89 批登记（真同步契约，保留）");
});

test("batch89: team 同步导出标 deprecated、内部互调计数钉死", () => {
  const team = read("src/team.ts");
  for (const name of [
    "loadTeamStore", "saveTeamStore", "requireCharter", "createTeam",
    "listTeams", "getTeam", "addTeamMember", "removeTeamMember",
    "dissolveTeam", "verifyCharterCompliance", "teamApprovalRequired",
    "planTeamDispatch",
  ]) {
    expect(team, name).toContain(`export function ${name}(`);
    expect(team, `${name}Async`).toContain(`export async function ${name}Async(`);
  }
  // 第 89 批新标：save/requireCharter/create/add/remove/dissolve/
  // verify/teamApproval/plan 共九处（86 批已标 load/list/get 三处）。
  expect(team.match(/@deprecated 第 89 批登记/g)).toHaveLength(9);
  // 内部互调（含定义处）：load 定义+同步六处、requireCharter 定义+五处、
  // getTeam 定义+两处、loadSoul/soulExists 各两处（require/verify 同步版）。
  expect(count(team, "loadTeamStore")).toBe(7);
  expect(count(team, "requireCharter")).toBe(6);
  expect(count(team, "getTeam")).toBe(3);
  expect(count(team, "loadSoul")).toBe(2);
  expect(count(team, "soulExists")).toBe(2);
  // 90 批：appendTeamAuditAsync/checkAutoAllowedAsync 已备，同步残余
  // appendTeamAudit 定义+同步四处、checkAutoAllowed 只剩 plan 同步一处。
  expect(count(team, "appendTeamAudit")).toBe(5);
  expect(count(team, "checkAutoAllowed")).toBe(1);
});

test("batch89: teamHandover 同步四件与共用核同步小段计数钉死", () => {
  const handover = read("src/teamHandover.ts");
  for (const name of ["sendHandover", "listHandovers", "readHandover", "ackHandover"]) {
    expect(handover, name).toContain(`export function ${name}(`);
    expect(handover, `${name}Async`).toContain(`export async function ${name}Async(`);
  }
  // 同步互调只剩 ack 同步版内 readHandover 一处（+定义一处）。
  expect(count(handover, "readHandover")).toBe(2);
  expect(count(handover, "sendHandover")).toBe(1);
  expect(count(handover, "listHandovers")).toBe(1);
  expect(count(handover, "ackHandover")).toBe(1);
  // 第 91 批契约/beads async 双生已备、async 面全切，
  // 同步名只剩同步四件共用核各一处。
  expect(count(handover, "getHandoverContract")).toBe(1);
  expect(count(handover, "linkHandoverPackage")).toBe(1);
  expect(count(handover, "checkHandoverContract")).toBe(1);
  expect(count(handover, "appendBead")).toBe(1);
  expect(count(handover, "appendTeamAudit")).toBe(3);
  expect(handover).toContain("第 89 批登记（真同步契约，保留）");
});
