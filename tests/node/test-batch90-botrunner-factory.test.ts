// tests/node/test-batch90-botrunner-factory.test.ts — 第 90 批子任务 A 守卫。
//
// BotRunner 构造器改工厂方法：static async create 预载电脑绑定
// （resolveBotComputerAsync）与团队校验（getTeamAsync/requireCharterAsync），
// 校验顺序（电脑绑定 → 团队存在/状态/成员 → Charter）与抛错文案和同步
// 构造器逐字一致、团队不满足照样 fail-closed；同步构造器标 @deprecated
// 保留兼容。生产调用方（handleBot、渠道网关 defaultCreateRunner）已切
// 工厂；预载结果经不导出符号键传递，外部伪造字段不能绕过团队校验。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotRunner, type AgentRunResult } from "../../src/bot/index.ts";
import { COMPUTER_STORE_FILE, listComputers } from "../../src/bot/computer.ts";
import type { ChannelAdapter, InboundMessage, OutgoingMessage } from "../../src/bot/types.ts";
import { clearCharter, defaultSoul, saveSoul, setCharter } from "../../src/soul.ts";
import { createTeam, dissolveTeam } from "../../src/team.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

class FakeAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  botUsername: string | null = "FakeBot";
  async getMe(): Promise<{ id: number; username: string | null }> {
    return { id: 1, username: "FakeBot" };
  }
  async pollOnce(): Promise<InboundMessage[]> {
    return [];
  }
  async sendText(_msg: OutgoingMessage): Promise<string> {
    return "1";
  }
  async editText(_chatId: string, _messageId: string, _text: string): Promise<void> {}
}

const agentRun = async (): Promise<AgentRunResult> => ({ text: "ok", promptTokens: 0, completionTokens: 0, spentUsd: 0 });

function opts(home: string, config: Record<string, unknown> = {}) {
  return { home, workdir: join(home, "launch-dir"), config, adapter: new FakeAdapter(), agentRun };
}

function teamConfig(agent: string, team = "alpha"): Record<string, unknown> {
  return { bot: { owner: "telegram:7", agent, team } };
}

function makeSoul(home: string, agent: string, withCharter = true): void {
  saveSoul(home, defaultSoul(agent));
  if (withCharter) {
    setCharter(home, agent, {
      own: "负责写周报",
      sources: ["任务板"],
      output: "以结论开头",
      approval: "对外发送前须人批",
      stop: "缺关键数据时停下问人",
    });
  }
}

/** 建 chief1 + member1 团队 alpha（都有完整 Charter）。 */
function makeTeam(home: string) {
  makeSoul(home, "chief1");
  makeSoul(home, "member1");
  return createTeam(home, { name: "alpha", chief: "chief1", members: ["member1"] });
}

test("batch90: create 无 Soul 无团队——降级启动口径同同步构造器", async () => {
  const homeAsync = tmpHome("nyra-b90-plain-async-");
  const homeSync = tmpHome("nyra-b90-plain-sync-");
  try {
    const runner = await BotRunner.create(opts(homeAsync));
    expect(runner.boundComputer).toBeNull();
    expect(runner.agentWorkdir).toBe(join(homeAsync, "launch-dir"));
    expect(runner.teamId).toBeNull();
    expect(runner.teamRole).toBeNull();
    expect(runner.agent).toBe("nyra");

    const sync = new BotRunner(opts(homeSync));
    expect(sync.boundComputer).toBeNull();
    expect(sync.agentWorkdir).toBe(join(homeSync, "launch-dir"));
    expect(sync.teamId).toBeNull();
    expect(sync.teamRole).toBeNull();
  } finally {
    rmSync(homeAsync, { recursive: true, force: true });
    rmSync(homeSync, { recursive: true, force: true });
  }
});

test("batch90: create 有 Soul 自动建电脑、再建回同一台，同步面互通同一账本", async () => {
  const home = tmpHome("nyra-b90-computer-");
  try {
    makeSoul(home, "bot1", false);
    const runner = await BotRunner.create(opts(home, { bot: { owner: "telegram:7", agent: "bot1" } }));
    expect(runner.boundComputer?.agent).toBe("bot1");
    expect(runner.agentWorkdir).not.toBe(join(home, "launch-dir"));
    expect(runner.agentWorkdir).toContain(runner.boundComputer!.id);

    const again = await BotRunner.create(opts(home, { bot: { owner: "telegram:7", agent: "bot1" } }));
    expect(again.boundComputer?.id).toBe(runner.boundComputer?.id);
    expect(listComputers(home)).toHaveLength(1);

    // 同步构造器读得到工厂落的账本，绑同一台。
    const sync = new BotRunner(opts(home, { bot: { owner: "telegram:7", agent: "bot1" } }));
    expect(sync.boundComputer?.id).toBe(runner.boundComputer?.id);
    expect(sync.agentWorkdir).toBe(runner.agentWorkdir);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch90: 电脑账本损坏 create 同样降级不拒绝启动（同同步面）", async () => {
  const homeAsync = tmpHome("nyra-b90-corrupt-async-");
  const homeSync = tmpHome("nyra-b90-corrupt-sync-");
  try {
    writeFileSync(join(homeAsync, COMPUTER_STORE_FILE), "{坏 json");
    const runner = await BotRunner.create(opts(homeAsync));
    expect(runner.boundComputer).toBeNull();
    expect(runner.agentWorkdir).toBe(join(homeAsync, "launch-dir"));

    writeFileSync(join(homeSync, COMPUTER_STORE_FILE), "{坏 json");
    const sync = new BotRunner(opts(homeSync));
    expect(sync.boundComputer).toBeNull();
    expect(sync.agentWorkdir).toBe(join(homeSync, "launch-dir"));
  } finally {
    rmSync(homeAsync, { recursive: true, force: true });
    rmSync(homeSync, { recursive: true, force: true });
  }
});

test("batch90: create 团队模式参谋长/成员判定同同步面", async () => {
  const home = tmpHome("nyra-b90-team-ok-");
  try {
    const team = makeTeam(home);
    const chief = await BotRunner.create(opts(home, teamConfig("chief1")));
    expect(chief.teamId).toBe(team.id);
    expect(chief.teamRole).toBe("chief");

    const member = await BotRunner.create(opts(home, teamConfig("member1")));
    expect(member.teamId).toBe(team.id);
    expect(member.teamRole).toBe("member");

    const sync = new BotRunner(opts(home, teamConfig("member1")));
    expect(sync.teamId).toBe(team.id);
    expect(sync.teamRole).toBe("member");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch90: create 团队不存在/已解散 fail-closed，文案逐字同同步面", async () => {
  const homeAsync = tmpHome("nyra-b90-team-missing-async-");
  const homeSync = tmpHome("nyra-b90-team-missing-sync-");
  const homeDissolved = tmpHome("nyra-b90-team-dissolved-");
  try {
    const missing = "Bot 团队模式启动失败：找不到团队 nope（先跑 nyra team create 建团队，或把 config.json 的 bot.team 清掉）";
    await expect(BotRunner.create(opts(homeAsync, teamConfig("chief1", "nope")))).rejects.toThrow(missing);
    expect(() => new BotRunner(opts(homeSync, teamConfig("chief1", "nope")))).toThrow(missing);

    makeTeam(homeDissolved);
    dissolveTeam(homeDissolved, "alpha");
    await expect(BotRunner.create(opts(homeDissolved, teamConfig("chief1"))))
      .rejects.toThrow("Bot 团队模式启动失败：团队 alpha 已解散");
    expect(() => new BotRunner(opts(homeDissolved, teamConfig("chief1"))))
      .toThrow("Bot 团队模式启动失败：团队 alpha 已解散");
  } finally {
    rmSync(homeAsync, { recursive: true, force: true });
    rmSync(homeSync, { recursive: true, force: true });
    rmSync(homeDissolved, { recursive: true, force: true });
  }
});

test("batch90: create 非成员先于 Charter 拒绝、电脑绑定先于团队校验（顺序不变）", async () => {
  const homeAsync = tmpHome("nyra-b90-outsider-async-");
  const homeSync = tmpHome("nyra-b90-outsider-sync-");
  try {
    makeTeam(homeAsync);
    makeTeam(homeSync);
    // outsider 有 Soul（无 Charter）：成员判定在 Charter 门之前，报非成员；
    // 且电脑绑定在团队校验之前——拒绝启动时 outsider 的电脑已自动建好，
    // 与同步构造器原顺序一致。
    makeSoul(homeAsync, "outsider", false);
    makeSoul(homeSync, "outsider", false);
    const message = "Bot 团队模式启动失败：agent outsider 不是团队 alpha 的参谋长也不是成员（参谋长 chief1，成员 member1）";
    await expect(BotRunner.create(opts(homeAsync, teamConfig("outsider")))).rejects.toThrow(message);
    expect(listComputers(homeAsync).some((c) => c.agent === "outsider")).toBe(true);

    expect(() => new BotRunner(opts(homeSync, teamConfig("outsider")))).toThrow(message);
    expect(listComputers(homeSync).some((c) => c.agent === "outsider")).toBe(true);
  } finally {
    rmSync(homeAsync, { recursive: true, force: true });
    rmSync(homeSync, { recursive: true, force: true });
  }
});

test("batch90: create Charter 不完整 fail-closed，包装文案逐字同同步面", async () => {
  const home = tmpHome("nyra-b90-charter-");
  try {
    makeTeam(home);
    clearCharter(home, "member1");
    const message = "Bot 团队模式启动失败：Bot 团队模式：member1 的角色契约（Charter）不完整（先跑 nyra soul charter set member1 写一份五项齐全的契约）";
    await expect(BotRunner.create(opts(home, teamConfig("member1")))).rejects.toThrow(message);
    expect(() => new BotRunner(opts(home, teamConfig("member1")))).toThrow(message);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch90: 伪造预载字段不能绕过团队校验（符号键不导出）", async () => {
  const home = tmpHome("nyra-b90-forge-");
  try {
    const forged = {
      ...opts(home, teamConfig("chief1", "nope")),
      preloaded: { binding: null, teamId: "team_fake", teamRole: "chief" },
    };
    await expect(BotRunner.create(forged as never)).rejects.toThrow("找不到团队 nope");
    expect(() => new BotRunner(forged as never)).toThrow("找不到团队 nope");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch90: 工厂/同步面计数钉死、生产调用方已切工厂", () => {
  const botIndex = read("src/bot/index.ts");
  // async 工厂在，预载三件各一处 async 调用。
  expect(botIndex).toContain("static async create(opts: BotRunnerOptions): Promise<BotRunner>");
  expect(botIndex.match(/\bresolveBotComputerAsync\(/g)).toHaveLength(1);
  expect(botIndex.match(/\bgetTeamAsync\(/g)).toHaveLength(1);
  expect(botIndex.match(/\brequireCharterAsync\(/g)).toHaveLength(1);
  // 同步构造器保留兼容并标 deprecated，同步三件只剩构造器兼容路径各一处。
  expect(botIndex).toContain("@deprecated 第 90 批登记：async 上下文改用 BotRunner.create");
  expect(botIndex.match(/\bresolveBotComputer\(/g)).toHaveLength(1);
  expect(botIndex.match(/\bgetTeam\(/g)).toHaveLength(1);
  expect(botIndex.match(/\brequireCharter\(/g)).toHaveLength(1);
  // 预载符号不导出；new BotRunner 只剩工厂内部一处，handleBot 走工厂。
  expect(botIndex).toContain('const BOT_RUNNER_PRELOADED = Symbol("BotRunner.preloaded")');
  expect(botIndex).not.toContain("export const BOT_RUNNER_PRELOADED");
  expect(botIndex.match(/\bnew BotRunner\(/g)).toHaveLength(1);
  expect(botIndex).toContain("runner = await BotRunner.create({");

  // 渠道网关：defaultCreateRunner 走工厂、调用点 await，不再同步构造。
  const gateway = read("src/channels/gateway.ts");
  expect(gateway).toContain("return BotRunner.create({");
  expect(gateway).toContain("const runner = await this.createRunnerFn(binding, adapter)");
  expect(gateway).not.toMatch(/\bnew BotRunner\(/);
});
