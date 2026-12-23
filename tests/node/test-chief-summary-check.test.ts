// tests/node/test-chief-summary-check.test.ts — 总指挥汇总自检（Self-Refine 思路，纯规则）。
import { test, expect } from "bun:test";
import { summaryChecks, type ChiefRun } from "../../src/chiefGroup.ts";

function run(steps: Partial<ChiefRun["steps"][number]>[]): ChiefRun {
  return {
    members: [{ id: "a", name: "小A" }, { id: "b", name: "小B" }, { id: "c", name: "小C" }],
    steps: steps.map((s, i) => ({ id: `s${i}`, review: "accepted", ...s })),
  } as unknown as ChiefRun;
}

test("全部交回且已验收：自检通过", () => {
  expect(summaryChecks(run([{ member: "a", status: "done", output: "甲" }, { member: "b", status: "done", output: "乙" }]))).toEqual([]);
});

test("没交回 / 已停止 / 空内容 / 串稿 / 待验收 / 被打回都会指出", () => {
  const r = run([
    { member: "a", status: "failed" },
    { member: "b", status: "stopped" },
    { member: "c", status: "done", output: "  ", review: "pending" },
  ]);
  expect(summaryChecks(r)).toEqual(["小A 没交回", "小B 已停止", "小C 交回的内容为空"]);
  const r2 = run([
    { member: "a", status: "done", output: "同一段  话" },
    { member: "b", status: "done", output: "同一段 话", review: "pending" },
    { member: "c", status: "done", output: "不同", review: "rejected" },
  ]);
  expect(summaryChecks(r2)).toEqual(["小B 与 小A 交回的内容一字不差", "小B 的产出待你验收", "小C 的产出被打回"]);
});

test("自检标签：桌面与手机界面脚本、样式、中英文案都在", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (f: string) => readFileSync(new URL(`../../src/assets/${f}`, import.meta.url), "utf8");
  expect(src("desktop-app.js.txt")).toContain("d.grp.chkOk");
  expect(src("mobile-app.js.txt")).toContain("m.group.chkOk");
  expect(src("desktop-app.css.txt")).toContain(".gsum .chk");
  expect(src("mobile-app.css.txt")).toContain(".sum .chk");
  const i18n = readFileSync(new URL("../../src/i18n.ts", import.meta.url), "utf8");
  for (const k of ["d.grp.chkOk", "d.grp.chkN", "m.group.chkOk", "m.group.chkN"]) expect(i18n.split(`"${k}"`).length - 1).toBe(2); // 中英各一条
});
