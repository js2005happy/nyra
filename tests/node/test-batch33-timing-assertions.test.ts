// tests/node/test-batch33-timing-assertions.test.ts — 第 33 批：
// 计时断言审计与去抖守卫。
//
// 背景：第 29 批 Node CI 在 windows-latest 两条墙钟阈值断言超限
// （groups <900 实测 1089、parallel-delegate <1500 实测 3794）。
// 审计全仓 18 条墙钟上界断言：能改事件/计数断言的改掉（并行度
// 用在途计数、预算用调用序列、缓存用派生计数），其余放宽到仍
// 低于回归地板的阈值，余量足的保留。剩下 12 条逐条登记在下面，
// 新增墙钟上界必须先过 docs/governance.md 的计时断言纪律并登记。
import { test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const testsDir = join(root, "tests", "node");

// 第 33 批审计后保留的墙钟上界（文件:阈值毫秒），每条阈值都贴在
// 回归地板之下、正常构造耗时之上留数量级或秒级余量。
// 第 69 批新增一条：batch69-async-spawn-tree:4500——验证命令
// 1 秒超时+1 秒宽限整组 SIGKILL 收尾，构造耗时约 2 秒、阈值
// 4500 留秒级余量，回归地板是杀不掉孙进程拖到测试超时。
// 第 70 批新增一条：batch70-optimizer-async-tree:4500——同口径
// （1.2 秒超时+1 秒宽限补 SIGKILL，构造耗时约 2.2 秒）。
// 第 71 批新增一条：batch71-scheduler-signal:2500——慢任务
// 构造 3000ms、关停宽限 50ms，构造耗时约 70ms，阈值 2500
// （修复批由 1500 放宽，windows 时序实证；仍低于回归地板
// 等任务自然落定约 3000ms）。groups:2500 同批放宽：挂起 bot
// 延迟 2000→4000ms 抬高地板，构造耗时约 200ms。
// 第 72 批新增两条：batch72-sync-async-tree:4500×2——voice 与
// skills 内联命令 400ms 超时+1 秒宽限整组 SIGKILL，构造耗时
// 约 1.4 秒，阈值 4500 留秒级余量。
// 第 73 批新增四条：batch73-probe-async:10000×3——探针超时
// 整组杀收尾，构造耗时秒级、阈值 10000 留足余量；
// batch73-shadow-async:6000——async 快照不阻塞事件循环，
// 构造耗时远低于阈值，回归地板是同步阻塞拖满 git 超时。
// 第 74 批新增两条：batch74-clone-async:6000——git 超时整组杀
// 收尾构造约 1.3 秒；batch74-execdaemon-sandbox:4000——沙箱
// 超时杀构造约 0.5 秒，均留秒级余量。
const ALLOWED = [
  "test-batch74-clone-async.test.ts:6000",
  "test-batch74-execdaemon-sandbox.test.ts:4000",
  "test-batch73-probe-async.test.ts:10000",
  "test-batch73-probe-async.test.ts:10000",
  "test-batch73-probe-async.test.ts:10000",
  "test-batch73-shadow-async.test.ts:6000",
  "test-batch72-sync-async-tree.test.ts:4500",
  "test-batch72-sync-async-tree.test.ts:4500",
  "test-batch69-async-spawn-tree.test.ts:4500",
  "test-batch70-optimizer-async-tree.test.ts:4500",
  "test-batch71-scheduler-signal.test.ts:2500",
  "test-exec-daemon.test.ts:4000",
  "test-groups.test.ts:2500",
  "test-hooks.test.ts:5000",
  "test-hooks.test.ts:10000",
  "test-parallel-delegate.test.ts:3500",
  "test-parallel-delegate.test.ts:4000",
  "test-poppy.test.ts:5000",
  "test-session-hooks.test.ts:10000",
  "test-session-hooks.test.ts:10000",
  "test-session-hooks.test.ts:20000",
  "test-session-hooks.test.ts:30000",
  "test-windows-compat.test.ts:5000",
].sort();

test("墙钟上界断言清单与第 33 批审计一致（新增须登记）", () => {
  const found: string[] = [];
  const re =
    /expect\((?:Date\.now\(\) - \w+|performance\.now\(\) - \w+|elapsed)\)\.toBeLessThan\((\d+)\)/g;
  for (const name of readdirSync(testsDir)) {
    if (!name.endsWith(".test.ts")) continue;
    if (name === "test-batch33-timing-assertions.test.ts") continue;
    const text = readFileSync(join(testsDir, name), "utf8");
    for (const m of text.matchAll(re)) found.push(`${name}:${m[1]}`);
  }
  expect(found.sort()).toEqual(ALLOWED);
});

test("保留的墙钟阈值不低于 1500ms（亚秒级阈值必抖）", () => {
  for (const entry of ALLOWED) {
    const ms = Number(entry.split(":")[1]);
    expect(ms).toBeGreaterThanOrEqual(1500);
  }
  const gov = readFileSync(join(root, "docs", "governance.md"), "utf8");
  expect(gov).toContain("计时断言纪律");
});
