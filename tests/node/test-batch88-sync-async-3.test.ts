// tests/node/test-batch88-sync-async-3.test.ts — 第 88 批子任务 A 守卫。
//
// 87 批登记残余的同步调用方迁移：tools（groupSession/连接器/writeGate）、
// gateway（gmail 状态）、mailInbox（gmail 回信）、tasks（notifier）、
// channels（适配器 async 解析、status/health token 判定）、team
// （handleTeam/prepare + 本批补 create/add/remove/dissolve/
// verifyCharterCompliance/teamApprovalRequired async 双生）、agent
// （Soul 预载/requireCharter/writeGate/Charter 抽查）、teamHandover
// （本批补 send/list/read/ack async 双生、handle 切 async）。
// 同步版全部保留兼容；残余只剩同步定义内部互调、gateway 同步
// sessionsView 的 listChiefRuns、channels 同步 buildChannelAdapter、
// describeTelegramToken 同步显示（无 async 双生），在守卫里钉死。
// 文案/判定/fail-closed 口径逐字不变。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSoul, saveSoul, setCharter } from "../../src/soul.ts";
import {
  addTeamMemberAsync, createTeam, createTeamAsync, dissolveTeamAsync,
  getTeamAsync, removeTeamMemberAsync, teamApprovalRequired,
  teamApprovalRequiredAsync, verifyCharterCompliance,
  verifyCharterComplianceAsync,
} from "../../src/team.ts";
import {
  ackHandoverAsync, listHandoversAsync, readHandoverAsync, sendHandoverAsync,
} from "../../src/teamHandover.ts";
import { buildChannelAdapterAsync } from "../../src/channels/gateway.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function charter(own: string): Record<string, unknown> {
  return { own, sources: ["任务板"], output: "以 `## 结论` 开头", approval: "对外发送前须人批", stop: "缺数据时停下问人" };
}

function makeSoul(home: string, agent: string): void {
  saveSoul(home, defaultSoul(agent));
  setCharter(home, agent, charter(agent));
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

// ---- team async 双生 ----

test("batch88: team create/add/remove/dissolve async 与同步版等价、文案不变", async () => {
  const home = tmpHome("nyra-b88-team-");
  for (const agent of ["chief1", "member1", "member2", "member3"]) makeSoul(home, agent);

  const team = await createTeamAsync(home, { name: "alpha", chief: "chief1", members: ["member1", "member2"] });
  expect(team.status).toBe("active");
  expect((await getTeamAsync(home, "alpha"))?.id).toBe(team.id);
  await expect(createTeamAsync(home, { name: "alpha", chief: "chief1", members: ["member1"] }))
    .rejects.toThrow("已有同名 active 团队 alpha");
  await expect(createTeamAsync(home, { name: "beta", chief: "chief1", members: ["ghost1"] }))
    .rejects.toThrow("建团队：ghost1 还没有 Soul");

  const added = await addTeamMemberAsync(home, team.id, "member3");
  expect(added.members).toEqual(["member1", "member2", "member3"]);
  await expect(addTeamMemberAsync(home, team.id, "member3")).rejects.toThrow("member3 已经是团队 alpha 的成员");
  await expect(addTeamMemberAsync(home, "team_nope", "member3")).rejects.toThrow("找不到团队 team_nope");

  const removed = await removeTeamMemberAsync(home, team.id, "member3");
  expect(removed.members).toEqual(["member1", "member2"]);
  await expect(removeTeamMemberAsync(home, team.id, "member3")).rejects.toThrow("member3 不是团队 alpha 的成员");

  const dissolved = await dissolveTeamAsync(home, team.id);
  expect(dissolved.status).toBe("dissolved");
  // 已解散再解散直接返回、不重复记账（与同步版同口径）。
  expect((await dissolveTeamAsync(home, team.id)).status).toBe("dissolved");
  await expect(dissolveTeamAsync(home, "team_nope")).rejects.toThrow("找不到团队 team_nope");
  // 同步版保留兼容且读得到 async 落的账本。
  expect(createTeam(home, { name: "gamma", chief: "chief1", members: ["member1"] }).status).toBe("active");
});

test("batch88: verifyCharterComplianceAsync / teamApprovalRequiredAsync 与同步版等价", async () => {
  const home = tmpHome("nyra-b88-charter-");
  for (const agent of ["chief1", "member1"]) makeSoul(home, agent);
  const team = await createTeamAsync(home, { name: "alpha", chief: "chief1", members: ["member1"] });

  const deliverable = "## 结论\n做完了。";
  expect(await verifyCharterComplianceAsync(home, "member1", deliverable))
    .toEqual(verifyCharterCompliance(home, "member1", deliverable));
  expect((await verifyCharterComplianceAsync(home, "member1", deliverable)).passed).toBe(true);
  expect(await verifyCharterComplianceAsync(home, "ghost1", ""))
    .toEqual(verifyCharterCompliance(home, "ghost1", ""));

  // 成员对外工具进门；参谋长/本地活/没进团队不进（fail-open 口径不变）。
  const gate = await teamApprovalRequiredAsync(home, team.id, "member1", "gmail_send");
  expect(gate?.chief).toBe("chief1");
  expect(gate).toEqual(teamApprovalRequired(home, team.id, "member1", "gmail_send"));
  expect(await teamApprovalRequiredAsync(home, team.id, "chief1", "gmail_send")).toBeNull();
  expect(await teamApprovalRequiredAsync(home, team.id, "member1", "read_file")).toBeNull();
  expect(await teamApprovalRequiredAsync(home, null, "member1", "gmail_send")).toBeNull();
  expect(await teamApprovalRequiredAsync(home, "team_nope", "member1", "gmail_send")).toBeNull();
  expect(await teamApprovalRequiredAsync(null, team.id, "member1", "gmail_send")).toBeNull();
});

// ---- teamHandover async 双生 ----

test("batch88: handover send/list/read/ack async 等价、文案不变", async () => {
  const home = tmpHome("nyra-b88-handover-");
  makeSoul(home, "from1");
  makeSoul(home, "to1");

  const pkg = await sendHandoverAsync(home, { from: "from1", to: "to1", task: "请看一下" });
  expect(pkg.id).toMatch(/^ho_[0-9a-f]{12}$/);
  expect(pkg.status).toBe("sent");
  expect(await listHandoversAsync(home, "to1", "inbox")).toHaveLength(1);
  expect(await listHandoversAsync(home, "from1", "outbox")).toHaveLength(1);
  expect((await readHandoverAsync(home, "to1", pkg.id)).box).toBe("inbox");

  await expect(ackHandoverAsync(home, "from1", pkg.id)).rejects.toThrow("不是发给");
  expect((await ackHandoverAsync(home, "to1", pkg.id)).status).toBe("accepted");
  expect((await ackHandoverAsync(home, "to1", pkg.id)).status).toBe("accepted");
  await expect(readHandoverAsync(home, "to1", "ho_000000000000")).rejects.toThrow("找不到交接包");
  await expect(readHandoverAsync(home, "to1", "bad-id")).rejects.toThrow("交接包 id 格式不对");

  await expect(sendHandoverAsync(home, { from: "from1", to: "ghost1", task: "x" })).rejects.toThrow("还没有 Soul");
  await expect(sendHandoverAsync(home, { from: "ghost1", to: "to1", task: "x" })).rejects.toThrow("还没有 Soul");
  await expect(sendHandoverAsync(home, { from: "from1", to: "from1", task: "x" })).rejects.toThrow("不能给自己交接");
  await expect(sendHandoverAsync(home, { from: "from1", to: "to1", task: "  " })).rejects.toThrow("一句话任务");
  await expect(listHandoversAsync(home, "ghost1", "inbox")).rejects.toThrow("还没有 Soul");
});

// ---- channels 适配器 async 解析 ----

test("batch88: buildChannelAdapterAsync 四渠道走 async 解析、缺 token 回 null", async () => {
  const home = tmpHome("nyra-b88-channels-");
  const clear = {
    TELEGRAM_BOT_TOKEN: null, DISCORD_BOT_TOKEN: null,
    SLACK_APP_TOKEN: null, SLACK_BOT_TOKEN: null,
    WHATSAPP_ACCESS_TOKEN: null, WHATSAPP_PHONE_NUMBER_ID: null, WHATSAPP_APP_SECRET: null,
    NYRA_VAULT_PASSWORD: null,
  };
  await withEnv(clear, async () => {
    for (const channel of ["telegram", "discord", "slack", "whatsapp"] as const) {
      expect(await buildChannelAdapterAsync(channel, home)).toBeNull();
    }
  });
  await withEnv({
    ...clear,
    TELEGRAM_BOT_TOKEN: "tg-env", DISCORD_BOT_TOKEN: "dc-env",
    SLACK_APP_TOKEN: "xapp-env", SLACK_BOT_TOKEN: "xoxb-env",
    WHATSAPP_ACCESS_TOKEN: "wa-env", WHATSAPP_PHONE_NUMBER_ID: "12345",
  }, async () => {
    for (const channel of ["telegram", "discord", "slack", "whatsapp"] as const) {
      expect(await buildChannelAdapterAsync(channel, home), channel).not.toBeNull();
    }
  });
  // slack 只配一半仍回 null（判定口径不变）。
  await withEnv({ ...clear, SLACK_APP_TOKEN: "xapp-env" }, async () => {
    expect(await buildChannelAdapterAsync("slack", home)).toBeNull();
  });
});

// ---- 生产调用已切 ----

test("batch88: tools/gateway/mailInbox/tasks 生产同步调用已切 async", () => {
  const tools = read("src/tools.ts");
  expect(tools).toContain("await createGroupSessionAsync(home, room");
  expect(tools).not.toMatch(/\bcreateGroupSession\(/);
  expect(tools).toContain("return createGmailTransportAsync(home, loadConfig(home))");
  expect(tools).toContain("return createShopifyClientAsync(home, loadConfig(home))");
  expect(tools).toContain("return createSlackClientAsync(home, loadConfig(home))");
  expect(tools).not.toMatch(/\b(?:createGmailTransport|createShopifyClient|createSlackClient)\(/);
  expect(tools).toContain("await checkWriteGateAsync(ctx.home, ctx.teamId, gateFile");
  expect(tools).toContain("await appendWriteGateAuditAsync(ctx.home");
  expect(tools).toContain("await acquireWriteLeaseAsync(pendingGateGrant.home");
  expect(tools).not.toMatch(/\b(?:checkWriteGate|appendWriteGateAudit|acquireWriteLease)\(/);
  expect(tools).toContain("team.teamApprovalRequiredAsync(ctx.home ?? null");
  expect(tools).not.toContain("team.teamApprovalRequired(ctx.home");

  const gateway = read("src/gateway.ts");
  expect(gateway.match(/getGmailStatusAsync\(this\.home, this\.config\)/g)).toHaveLength(2);
  expect(gateway).not.toMatch(/\.getGmailStatus\(/);

  const mailInbox = read("src/mailInbox.ts");
  expect(mailInbox).toContain("transport = await createGmailTransportAsync(home, await loadConfigAsync(home))");
  expect(mailInbox).not.toMatch(/\bcreateGmailTransport\(/);

  const tasks = read("src/tasks.ts");
  expect(tasks).toContain("taskNotifier = await buildNotifierFromConfigAsync(resolveHome()");
  expect(tasks).not.toMatch(/\bbuildNotifierFromConfig\(/);
});

test("batch88: channels/agent/team/teamHandover 生产同步调用已切 async", () => {
  const chGateway = read("src/channels/gateway.ts");
  expect(chGateway).toContain("await resolveDiscordTokenAsync(home)");
  expect(chGateway).toContain("await resolveSlackTokensAsync(home)");
  expect(chGateway).toContain("await resolveWhatsAppCredentialsAsync(home)");
  expect(chGateway).not.toContain("return buildChannelAdapter(channel, home)");

  const chCli = read("src/channels/cli.ts");
  expect(chCli).toContain("await resolveDiscordTokenAsync(home)");
  expect(chCli).toContain("await resolveSlackTokensAsync(home)");
  expect(chCli).toContain("await resolveWhatsAppCredentialsAsync(home)");
  expect(chCli).toContain("async function handleStatus(");
  expect(chCli).toContain("await buildChannelAdapterAsync(kind.kind, home, config)");
  expect(chCli).not.toMatch(/\b(?:resolveDiscordToken|resolveSlackTokens|resolveWhatsAppCredentials)\(/);
  expect(chCli).not.toContain("buildChannelAdapter(kind.kind, home)");

  const agent = read("src/agent.ts");
  expect(agent).toContain("buildSoulSection(await loadSoulAsync(this.home, this.soulAgent))");
  expect(agent).not.toMatch(/\bloadSoul\(/);
  expect(agent).toContain("await requireCharterAsync(this.home, opts.agent");
  expect(agent).not.toMatch(/\brequireCharter\(/);
  expect(agent).toContain("await transferWriteLeaseAsync(this.home, this.teamId");
  expect(agent).toContain("await releaseAllWriterLeasesAsync(this.home, this.teamId");
  expect(agent).toContain("await releaseLeasedFiles()");
  expect(agent).not.toMatch(/\b(?:transferWriteLease|releaseAllWriterLeases)\(/);
  expect(agent).toContain("await verifyCharterComplianceAsync(this.home, opts.agent, summary)");
  expect(agent).not.toMatch(/\bverifyCharterCompliance\(/);

  const team = read("src/team.ts");
  for (const name of [
    "createTeamAsync", "addTeamMemberAsync", "removeTeamMemberAsync", "dissolveTeamAsync",
    "verifyCharterComplianceAsync", "teamApprovalRequiredAsync",
  ]) {
    expect(team, name).toContain(`export async function ${name}(`);
  }
  expect(team).toContain("const team = await createTeamAsync(home");
  expect(team).toContain("const teams = await listTeamsAsync(home, all)");
  // planTeamDispatchAsync 一处（86 批）+ handleTeam show/dissolve/writer/lead 四处。
  expect(team.match(/const team = await getTeamAsync\(home, idOrName\)/g)).toHaveLength(5);
  expect(team).toContain("const team = await addTeamMemberAsync(home, idOrName, agent)");
  expect(team).toContain("const team = await removeTeamMemberAsync(home, idOrName, agent)");
  expect(team).toContain("await dissolveTeamAsync(home, idOrName)");
  expect(team).toContain("const plan = await planTeamDispatchAsync(home, idOrName, task)");
  expect(team).toContain("prepared = await prepareTeamDispatchAsync(home, idOrName, task)");
  expect(team).toContain("const leases = await listWriteLeasesAsync(home, team.id)");
  expect(team).toContain("const res = await transferWriteLeaseAsync(home, team.id");
  expect(team).toContain("const released = await releaseWriteLeaseAsync(home, team.id");
  expect(team).not.toMatch(/\b(?:listWriteLeases|transferWriteLease|releaseWriteLease)\(/);

  const handover = read("src/teamHandover.ts");
  for (const name of ["sendHandoverAsync", "listHandoversAsync", "readHandoverAsync", "ackHandoverAsync"]) {
    expect(handover, name).toContain(`export async function ${name}(`);
  }
  expect(handover).toContain("const pkg = await sendHandoverAsync(home");
  expect(handover).toContain("const pkgs = await listHandoversAsync(home, agent, box)");
  expect(handover).toContain("await readHandoverAsync(home, agent, id)");
  expect(handover).toContain("const pkg = await ackHandoverAsync(home, agent, id");
});

// ---- 残余钉死 ----

test("batch88: 同步兼容面保留、残余调用方钉死不回潮", () => {
  // gateway 同步 sessionsView 内部 listChiefRuns 一处（公开兼容面）。
  const gateway = read("src/gateway.ts");
  expect(gateway.match(/\blistChiefRuns\(/g)).toHaveLength(1);
  expect(gateway).toContain("sessionsView(): Record<string, unknown>");
  expect(gateway).toContain("async sessionsViewAsync(): Promise<Record<string, unknown>>");

  // channels 同步 buildChannelAdapter 内部四渠道同步解析各一处；
  // describeTelegramToken 第 89 批补 async 双生后 cli 已切 async
  // （同步显示残余只剩 bot handleBotStatus，见 batch89 守卫）。
  const chGateway = read("src/channels/gateway.ts");
  expect(chGateway).toContain("export function buildChannelAdapter(channel: BotChannel, home: string)");
  for (const name of ["resolveTelegramToken", "resolveDiscordToken", "resolveSlackTokens", "resolveWhatsAppCredentials"]) {
    expect(chGateway.match(new RegExp(`\\b${name}\\(home\\)`, "g")), name).toHaveLength(1);
  }
  const chCli = read("src/channels/cli.ts");
  expect(chCli.match(/\bdescribeTelegramToken\(/g) ?? []).toHaveLength(0);
  expect(chCli.match(/\bdescribeTelegramTokenAsync\(/g)).toHaveLength(1);

  // team 同步定义保留；同步调用只剩同步定义内部互调：
  // getTeam 两处（teamApprovalRequired/planTeamDispatch）、
  // requireCharter 四处（createTeam 两处/addTeamMember/planTeamDispatch 两处共五处以实测为准）。
  const team = read("src/team.ts");
  for (const name of [
    "loadTeamStore", "requireCharter", "createTeam", "listTeams", "getTeam",
    "addTeamMember", "removeTeamMember", "dissolveTeam",
    "verifyCharterCompliance", "teamApprovalRequired", "planTeamDispatch",
  ]) {
    expect(team, name).toContain(`export function ${name}(`);
  }
  expect(team.match(/\bgetTeam\(home,/g)).toHaveLength(2);
  expect(team.match(/\brequireCharter\(home,/g)).toHaveLength(5);
  expect(team.match(/\bloadSoul\(home,/g)).toHaveLength(2);
  expect(team.match(/\bsoulExists\(home,/g)).toHaveLength(2);

  // teamHandover 同步定义保留；resolveBotComputer 同步调用只剩同步四件内部八处。
  const handover = read("src/teamHandover.ts");
  for (const name of ["sendHandover", "listHandovers", "readHandover", "ackHandover"]) {
    expect(handover, name).toContain(`export function ${name}(`);
  }
  expect(handover.match(/\bresolveBotComputer\(home,/g)).toHaveLength(8);
  expect(handover.match(/\bresolveBotComputerAsync\(home,/g)).toHaveLength(8);
});
