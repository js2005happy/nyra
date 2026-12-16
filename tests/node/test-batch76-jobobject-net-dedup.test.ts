// tests/node/test-batch76-jobobject-net-dedup.test.ts — 第 76 批守卫：
// tools 判定副本删除（75 批登记）。
//
// 锁的口径：
//   · 判定唯一实现在 windowsSandbox.ts；tools.ts 不再有副本（工具集常量、
//     两个辅助函数、函数定义全删），只 import + re-export 保既有路径
//   · windowsSandbox 不 import tools.ts（无循环 import），故不抽叶子文件
//   · tools.ts 引出的与 windowsSandbox 的是同一个函数引用（不是包装层）
//   · 判定行为/拒绝文案/allowNet 语义逐字不变（75 批 parity 语料继续过，
//     本文件再抽样锁文案与回环/certutil 特例）
//   · 诚实边界不变：命令名黑名单非内核级拦截；Windows 真机未在本机验
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkJobObjectNetworkDenied } from "../../src/windowsSandbox.ts";
import { checkJobObjectNetworkDenied as toolsCheck } from "../../src/tools.ts";

const SRC = join(import.meta.dir, "../../src");
const toolsSrc = readFileSync(join(SRC, "tools.ts"), "utf-8");
const wsSrc = readFileSync(join(SRC, "windowsSandbox.ts"), "utf-8");

test("batch76: tools.ts 判定副本已删，只 import + re-export windowsSandbox 那份", () => {
  // 副本的标志物一个不剩：工具集常量、辅助函数、函数定义。
  expect(toolsSrc).not.toContain("JOBOBJECT_NETWORK_TOOLS");
  expect(toolsSrc).not.toContain("jobobjectNetworkToolName");
  expect(toolsSrc).not.toContain("isLocalhostTarget");
  expect(toolsSrc).not.toContain("function checkJobObjectNetworkDenied");
  // 改引 + re-export（保 tests 从 tools.ts 引的既有路径）。
  expect(toolsSrc).toContain(
    'import { runWindowsSandboxed, WindowsSandboxUnavailableError, checkJobObjectNetworkDenied } from "./windowsSandbox.ts";',
  );
  expect(toolsSrc).toContain("export { checkJobObjectNetworkDenied };");
  // shell jobobject 分支仍按 allowNet 预检（语义不变）。
  expect(toolsSrc).toContain("const netDenied = checkJobObjectNetworkDenied(command);");
});

test("batch76: windowsSandbox 是唯一实现且不回引 tools.ts（无循环 import）", () => {
  expect(wsSrc.match(/export function checkJobObjectNetworkDenied/g)).toHaveLength(1);
  expect(wsSrc).toContain("const JOBOBJECT_NETWORK_TOOLS");
  expect(wsSrc).not.toContain('from "./tools.ts"');
  // execDaemon 分支同样引唯一实现，不引工具层。
  const daemonSrc = readFileSync(join(SRC, "execDaemonSandbox.ts"), "utf-8");
  expect(daemonSrc).not.toContain('from "./tools.ts"');
});

test("batch76: tools.ts 引出的是同一函数引用，不是包装层", () => {
  expect(toolsCheck).toBe(checkJobObjectNetworkDenied);
});

test("batch76: 判定行为与拒绝文案逐字不变（抽样）", () => {
  // 拒绝文案一字不差（含放行指引）。
  expect(toolsCheck("curl https://example.com")).toBe(
    "断网沙箱（Job Object）下禁止联网工具 curl（allowNet=false；本地回环除外）。如需联网请放开网络（--sandbox-allow-net）或改回 --sandbox local",
  );
  expect(toolsCheck("echo ok; wget https://example.com/x")).toMatch("禁止联网工具 wget");
  expect(toolsCheck("powershell -Command \"iwr https://example.com\"")).toMatch("禁止联网工具 iwr");
  expect(toolsCheck("certutil -urlcache https://example.com x")).toMatch("禁止联网工具 certutil");
  // 回环豁免与非联网用法放行；混合目标仍拦。
  expect(toolsCheck("curl http://localhost:3000/x")).toBeNull();
  expect(toolsCheck("curl http://127.0.0.1:8080")).toBeNull();
  expect(toolsCheck("nc localhost 8080")).toBeNull();
  expect(toolsCheck("certutil -hashfile foo SHA256")).toBeNull();
  expect(toolsCheck("curl --version")).toBeNull();
  expect(toolsCheck("echo hello")).toBeNull();
  expect(toolsCheck("curl http://localhost:3000 https://example.com")).toMatch("禁止联网工具 curl");
});
