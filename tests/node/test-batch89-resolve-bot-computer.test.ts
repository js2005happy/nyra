// tests/node/test-batch89-resolve-bot-computer.test.ts — 第 89 批子任务 C 守卫。
//
// resolveBotComputer 同步面 async 双生收尾：87 批已补
// resolveBotComputerAsync/resolveAgentWorkdirAsync，但 async 面内部仍走
// 同步账本读（computerForAgent/getComputer/wakeComputer）；88 批补齐电脑
// 账本 async 双生后，本批把 binding async 链全切 async 面、抽共用核心
// bindingFor，校验顺序（已有电脑 → Soul → 建 → 竞态重读）与降级/抛错
// 文案逐字不变。BotRunner 构造器同步面（resolveBotComputer/getTeam/
// requireCharter）保留并登记理由：构造器不能 await、绑定构造时定死、
// 团队校验须同步 fail-closed；teamHandover 同步定义内部互调亦保留，
// async 四件与 handleTeamHandover 走 async 面。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveAgentWorkdir, resolveAgentWorkdirAsync,
  resolveBotComputer, resolveBotComputerAsync,
} from "../../src/bot/binding.ts";
import { COMPUTER_STORE_FILE, getComputer, sleepComputer } from "../../src/bot/computer.ts";
import { defaultSoul, saveSoul, soulFilePath } from "../../src/soul.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

test("batch89: resolveBotComputerAsync 三态与同步版等价、互通同一账本", async () => {
  const home = tmpHome("nyra-b89-binding-");
  // 没 Soul：两面都回 null（降级不抛错）。
  expect(await resolveBotComputerAsync(home, "ghost1")).toBeNull();
  expect(resolveBotComputer(home, "ghost1")).toBeNull();

  // 有 Soul 没电脑：async 自动建；再解析回同一台、created 翻 false。
  saveSoul(home, defaultSoul("bot1"));
  const created = await resolveBotComputerAsync(home, "bot1");
  expect(created?.created).toBe(true);
  const again = await resolveBotComputerAsync(home, "bot1");
  expect(again?.created).toBe(false);
  expect(again?.computer.id).toBe(created?.computer.id);
  expect(again?.workdir).toBe(created?.workdir);

  // 同步版读得到 async 落的账本，结果逐字段一致。
  expect(resolveBotComputer(home, "bot1")).toEqual(again);

  // 校验顺序：已有电脑优先于 Soul 存在性——Soul 文件删掉仍回已有电脑。
  rmSync(soulFilePath(home, "bot1"));
  expect((await resolveBotComputerAsync(home, "bot1"))?.computer.id).toBe(created?.computer.id);
  expect(resolveBotComputer(home, "bot1")?.computer.id).toBe(created?.computer.id);
});

test("batch89: resolveAgentWorkdirAsync 休眠唤醒与回退口径同同步版", async () => {
  const home = tmpHome("nyra-b89-workdir-");
  // 没指定 agent / 没 Soul：回退目录、computerId 为 null。
  expect(await resolveAgentWorkdirAsync(home, null, "/fallback"))
    .toEqual({ workdir: "/fallback", computerId: null });
  expect(await resolveAgentWorkdirAsync(home, "ghost1", "/fallback"))
    .toEqual(resolveAgentWorkdir(home, "ghost1", "/fallback"));

  saveSoul(home, defaultSoul("bot1"));
  const binding = await resolveBotComputerAsync(home, "bot1");
  sleepComputer(home, binding!.computer.id);
  expect(getComputer(home, binding!.computer.id).state).toBe("sleeping");

  // async 面复查+唤醒走 async 账本：回电脑 workspace 且电脑已醒。
  const resolved = await resolveAgentWorkdirAsync(home, "bot1", "/fallback");
  expect(resolved).toEqual({ workdir: binding!.workdir, computerId: binding!.computer.id });
  expect(getComputer(home, binding!.computer.id).state).toBe("active");
});

test("batch89: 电脑账本损坏 async 面同样抛错不降级、文案不变", async () => {
  const homeAsync = tmpHome("nyra-b89-corrupt-async-");
  writeFileSync(join(homeAsync, COMPUTER_STORE_FILE), "{坏 json");
  await expect(resolveBotComputerAsync(homeAsync, "bot1"))
    .rejects.toThrow("电脑账本损坏，已备份到");

  const homeSync = tmpHome("nyra-b89-corrupt-sync-");
  writeFileSync(join(homeSync, COMPUTER_STORE_FILE), "{坏 json");
  expect(() => resolveBotComputer(homeSync, "bot1"))
    .toThrow("电脑账本损坏，已备份到");
});

test("batch89: binding async 链全走 async 面、同步面只剩同步定义内部", () => {
  const binding = read("src/bot/binding.ts");
  // async 双生都在，共用核心一处。
  expect(binding).toContain("export async function resolveBotComputerAsync(");
  expect(binding).toContain("export async function resolveAgentWorkdirAsync(");
  expect(binding).toContain("function bindingFor(");
  // 账本读/建/唤醒：async 面各走 async 双生，同步调用只剩同步两件内部。
  expect(binding.match(/\bcomputerForAgentAsync\(home,/g)).toHaveLength(2);
  expect(binding.match(/\bcomputerForAgent\(home,/g)).toHaveLength(2);
  expect(binding.match(/\bcreateComputerAsync\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bcreateComputer\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bsoulExistsAsync\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bsoulExists\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bgetComputerAsync\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bgetComputer\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bwakeComputerAsync\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bwakeComputer\(home,/g)).toHaveLength(1);
  // 同步 resolveBotComputer 调用只剩同步 resolveAgentWorkdir 内部一处。
  expect(binding.match(/\bresolveBotComputer\(home,/g)).toHaveLength(1);
  expect(binding.match(/\bresolveBotComputerAsync\(home,/g)).toHaveLength(1);
  // 同步面登记保留理由（构造器不能 await）。
  expect(binding).toContain("@deprecated 第 89 批登记：async 路径改用 resolveBotComputerAsync");
  expect(binding).toContain("BotRunner 构造器不能 await");
});

test("batch89: async 调用方已切、构造器与 teamHandover 同步残余钉死", () => {
  // BotRunner 构造器：同步 resolveBotComputer/getTeam 各一处，登记理由在场。
  const botIndex = read("src/bot/index.ts");
  expect(botIndex.match(/\bresolveBotComputer\(/g)).toHaveLength(1);
  expect(botIndex.match(/\bgetTeam\(/g)).toHaveLength(1);
  expect(botIndex).toContain("第 89 批登记：构造器不能 await");
  expect(botIndex).toContain("resolveBotComputerAsync/getTeamAsync");

  // getTeamAsync 链路在（86 批），async 上下文走它。
  expect(read("src/team.ts")).toContain("export async function getTeamAsync(");

  // teamHandover：同步四件内部八处、async 四件八处，handle 走 async。
  const handover = read("src/teamHandover.ts");
  expect(handover.match(/\bresolveBotComputer\(home,/g)).toHaveLength(8);
  expect(handover.match(/\bresolveBotComputerAsync\(home,/g)).toHaveLength(8);
  expect(handover).toContain("const pkg = await sendHandoverAsync(home");
  expect(handover).toContain("const pkg = await ackHandoverAsync(home, agent, id");

  // cli 的 Routine/chief 落电脑走 async 面，不回落同步版。
  const cli = read("src/cli.ts");
  expect(cli).toContain("await resolveAgentWorkdirAsync(");
  expect(cli).not.toMatch(/\bresolveAgentWorkdir\(/);
});
