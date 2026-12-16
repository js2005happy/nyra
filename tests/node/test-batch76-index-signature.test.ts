// tests/node/test-batch76-index-signature.test.ts — 第 76 批守卫：
// noPropertyAccessFromIndexSignature 推进一档（timeline.ts）。
//
// 背景：该严格项此前登记 6012 处未开（第 29-32 批留档）。第 76 批
// 基底 488c91f 实测全仓 6264 处 TS4111 / 223 文件。本档选叶子文件
// src/timeline.ts（事件解析/渲染，578 处全仓最多）：ev / summary 是
// Record<string, unknown>、state.usage_summary 来自索引签名，按 tsc
// 诊断位置机械改 ev.foo → ev["foo"]（真属性如 state.created_at 不动），
// 运行时语义不变。改后实测：timeline.ts 该类错误 578 → 0，全仓
// 6264 → 5686（正好 -578）。未全清，tsconfig 不开该选项；全清那批
// 开启时同步改本守卫的第二项。
//
// 守卫构造：不跑 tsc（全仓约 7-10s，拖慢套件），改锁源码形态——
// 本文件里 ev / summary 恒为 Record<string, unknown>，任何 ev.foo /
// summary.foo 点访问必是 TS4111 回潮。若将来这两者的类型改成具名
// 接口（真属性可点访问），同步改这里。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deriveRunStage, formatDurationMs } from "../../src/timeline.ts";

const root = join(import.meta.dir, "..", "..");

test("timeline.ts 索引签名访问全走括号（第 76 批 578 处清零）", () => {
  const src = readFileSync(join(root, "src", "timeline.ts"), "utf8");
  // 点访问回潮即红（a.ev.foo / b.ev.foo 也被 \bev\. 捕获）。
  expect(src).not.toMatch(/\bev\.[A-Za-z_$]/);
  expect(src).not.toMatch(/\bsummary\.[A-Za-z_$]/);
  expect(src).not.toContain("state.usage_summary");
  // 括号形态在位（第 76 批实测 ev 567 / summary 10 / state 1；
  // 用下限容新增字段读取，删减读取须有意识地同步改这里）。
  expect(src.match(/\bev\["/g)?.length ?? 0).toBeGreaterThanOrEqual(567);
  expect(src.match(/\bsummary\["/g)?.length ?? 0).toBeGreaterThanOrEqual(10);
  expect(src).toContain('state["usage_summary"]');
});

test("tsconfig 暂不开 noPropertyAccessFromIndexSignature（未全清）", () => {
  const cfg = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  // 第 76 批后仍余 5686 处 / 222 文件；全清开启那批改本项为 true。
  expect(cfg.compilerOptions.noPropertyAccessFromIndexSignature).toBeUndefined();
});

test("timeline 纯函数行为不变（阶段判定 / 时长格式）", () => {
  const idle = deriveRunStage({
    status: "verified",
    approvalsPending: [],
    delegatesPending: [],
    toolsPending: [],
    lastFailureTitle: null,
  });
  expect(idle.stage).toBe("idle");
  const waiting = deriveRunStage({
    status: "running",
    approvalsPending: ["审批甲"],
    delegatesPending: [],
    toolsPending: [],
    lastFailureTitle: null,
  });
  expect(waiting.stage).toBe("waiting-answer");
  expect(formatDurationMs(null)).toBe("未知");
  expect(formatDurationMs(1500)).toBe("1.5s");
});
