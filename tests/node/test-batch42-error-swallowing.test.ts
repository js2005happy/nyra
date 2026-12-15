// tests/node/test-batch42-error-swallowing.test.ts — 第 42 批：错误吞没守卫。
// 关键路径错误必须可见 / fail-closed，不能静默放行或覆盖原数据。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTieredCapCheck } from "../../src/costCaps.ts";
import { checkAutoAllowed } from "../../src/governance.ts";
import { isPhoneStopped, readPhoneStop, setPhoneStop } from "../../src/phoneGuard.ts";
import { isComputerStopped, setComputerStop } from "../../src/computerGuard.ts";
import { loadConfig, saveConfig } from "../../src/config.ts";
import { evaluatePolicyCall, policyPath } from "../../src/policy.ts";
import { isBotMutedForSession } from "../../src/hitl.ts";
import { runDaemon } from "../../src/scheduler.ts";
import { readHubDevices } from "../../src/hub.ts";
import { listSessions, saveSession } from "../../src/memory.ts";

function home(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch42-home-"));
}

test("成本上限判定失败 fail-closed，不当未超限放行", () => {
  const h = home();
  // 非法 agent id 让 evaluateTieredCaps 抛错，模拟账本损坏类判定失败。
  const check = makeTieredCapCheck(h, "!!bad id!!");
  const verdict = check(0, 0);
  expect(verdict?.exceeded).toBe(true);
  expect(verdict?.message).toContain("判定失败");
  const auto = checkAutoAllowed(h, "!!bad id!!");
  expect(auto.allowed).toBe(false);
  expect(auto.reason).toContain("判定失败");
});

test("紧急停止文件损坏仍是已停机，不静默解除", () => {
  const h = home();
  setPhoneStop(h, { reason: "测试" });
  expect(isPhoneStopped(h)).toBe(true);
  writeFileSync(join(h, "phone-stop.json"), "{损坏");
  expect(isPhoneStopped(h)).toBe(true);
  expect(readPhoneStop(h)?.reason).toContain("损坏");
  // 读过之后文件还在（不被备份移走），第二次仍停机。
  expect(isPhoneStopped(h)).toBe(true);

  setComputerStop(h, { reason: "测试" });
  writeFileSync(join(h, "computer-stop.json"), "不是 json");
  expect(isComputerStopped(h)).toBe(true);
  expect(isComputerStopped(h)).toBe(true);
});

test("config 损坏：saveConfig 拒绝覆盖，原文件保留", () => {
  const h = home();
  writeFileSync(join(h, "config.json"), "{损坏的配置");
  expect(loadConfig(h)).toBeDefined();
  expect(() => saveConfig(h, { model: "x" })).toThrow("拒绝覆盖");
  expect(readFileSync(join(h, "config.json"), "utf-8")).toBe("{损坏的配置");
});

test("策略账本损坏：求值一律 ask，不当无策略", () => {
  const h = home();
  mkdirSync(h, { recursive: true });
  writeFileSync(policyPath(h), "{损坏");
  const result = evaluatePolicyCall(h, { tool: "shell", target: "ls" } as never);
  expect(result.corrupt).toBe(true);
  expect(result.decision).toBe("ask");
});

test("HITL 账本损坏：fail-closed 不只静默一轮", () => {
  const h = home();
  writeFileSync(join(h, "hitl.json"), "{损坏");
  expect(isBotMutedForSession(h, "s1")).toBe(true);
  // 原文件不被移走，第二次仍 fail-closed。
  expect(existsSync(join(h, "hitl.json"))).toBe(true);
  expect(isBotMutedForSession(h, "s1")).toBe(true);
});

test("定时任务表损坏：守护进程不回写空表覆盖", async () => {
  const h = home();
  const path = join(h, "schedule.json");
  writeFileSync(path, "{损坏的任务表");
  const rounds = await runDaemon(async () => "ok", { path, stopAfter: 1, interval: 0.01 });
  expect(rounds).toBe(1);
  expect(readFileSync(path, "utf-8")).toBe("{损坏的任务表");
});

test("Hub 设备账本损坏抛错，不当空账", () => {
  const h = home();
  mkdirSync(join(h, ".nyra"), { recursive: true });
  writeFileSync(join(h, ".nyra", "hub-devices.json"), "{损坏");
  expect(() => readHubDevices(h)).toThrow("损坏");
  // 原文件保留，没有被空账覆盖。
  expect(readFileSync(join(h, ".nyra", "hub-devices.json"), "utf-8")).toBe("{损坏");
});

test("listSessions 同 mtime 按 id 降序，不随 readdir 抖动", () => {
  const h = home();
  saveSession("20261118-000000-aaa1", [{ role: "user", content: "第一个" }], h);
  saveSession("20261118-000001-bbb2", [{ role: "user", content: "第二个" }], h);
  const list = listSessions(h);
  expect(list[0]?.id).toBe("20261118-000001-bbb2");
});
