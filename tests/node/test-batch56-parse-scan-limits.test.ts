// tests/node/test-batch56-parse-scan-limits.test.ts — 第 56 批守卫：
// 解析深度与扫描放大。glob memo、正则复杂度、JSON 形状预检、
// repoMap 软链、teamPack/workflow 深嵌套、账本分段接入、eval 封顶。
// 全部确定性断言，不断墙钟（病理输入只断言返回/拒绝，不测耗时）。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsonShapeProblem, regexPatternProblem } from "../../src/resourceLimits.ts";
import { matchGlob } from "../../src/skills.ts";
import { matchPathGlob } from "../../src/permissionRules.ts";
import { globMatch } from "../../src/policy.ts";
import { listRepoMapFiles } from "../../src/repoMap.ts";
import { parseWorkflowText } from "../../src/workflow.ts";
import { parseTeamPack } from "../../src/teamPack.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("Batch56.test_glob_pathological_patterns_return", () => {
  const deep = Array.from({ length: 30 }, (_, i) => `d${i}`).join("/");
  expect(matchGlob("**/".repeat(10) + "zzz", deep)).toBe(false);
  expect(matchPathGlob("**/".repeat(10) + "zzz", deep)).toBe(false);
  expect(globMatch("*".repeat(8) + "z", "a".repeat(60))).toBe(false);
  // 语义不变：正常匹配仍命中。
  expect(matchGlob("src/**/*.ts", "src/a/b.ts")).toBe(true);
  expect(matchPathGlob("src/*.ts", "src/a.ts")).toBe(true);
  expect(globMatch("a*c", "abbbc")).toBe(true);
});

test("Batch56.test_regex_pattern_problem", () => {
  expect(regexPatternProblem("(a+)+$")).not.toBeNull();
  expect(regexPatternProblem("(a|aa)+$")).not.toBeNull();
  expect(regexPatternProblem("(a)\\1")).not.toBeNull();
  expect(regexPatternProblem("^foo.*bar$")).toBeNull();
  expect(regexPatternProblem("(ab|cd)+")).not.toBeNull(); // 交替组被量词修饰：粗判拒绝，明示改写
  expect(regexPatternProblem("[a-z]+@[a-z]+\\.[a-z]+")).toBeNull();
});

test("Batch56.test_json_shape_problem", () => {
  let deep: unknown = 1;
  for (let i = 0; i < 100; i++) deep = [deep];
  expect(jsonShapeProblem(deep, 32, 20000)).toContain("深度");
  expect(jsonShapeProblem(Array.from({ length: 100 }, () => 1), 32, 50)).toContain("节点");
  expect(jsonShapeProblem({ a: [1, 2, { b: "x" }] }, 32, 20000)).toBeNull();
});

test("Batch56.test_repo_map_symlink_loop_and_escape", () => {
  const root = tmp("nyra56-repo-");
  const outside = tmp("nyra56-out-");
  writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(outside, "secret.ts"), "export const s = 1;\n");
  try {
    symlinkSync(root, join(root, "loop1"), "dir");
    symlinkSync(root, join(root, "loop2"), "dir");
    symlinkSync(outside, join(root, "escape"), "dir");
  } catch {
    return; // 平台不许建软链时跳过（Windows 无权限）
  }
  const files = listRepoMapFiles(root);
  expect(files).toContain("a.ts");
  expect(files.some((f) => f.includes("secret"))).toBe(false);
  expect(files.length).toBeLessThan(10);
});

test("Batch56.test_workflow_json_deep_nesting_rejected", () => {
  const deep = "[".repeat(200) + "]".repeat(200);
  expect(() => parseWorkflowText(deep, "deep.json")).toThrow();
  const huge = JSON.stringify({ name: "x", steps: Array.from({ length: 5000 }, () => ({ id: "a" })) });
  expect(() => parseWorkflowText(huge, "huge.json")).not.toThrow(); // 形状过闸，步数闸在 validate
});

test("Batch56.test_team_pack_flow_deep_nesting_rejected", () => {
  const text = `name: t\nbots:\n  - name: a\n    skills: ${"[".repeat(200)}${"]".repeat(200)}\n`;
  expect(() => parseTeamPack(text)).toThrow();
});

test("Batch56.test_ledger_segmentation_wired", async () => {
  // admission 账本已接分段：段上限调到最小 64KiB，写满触发轮转，
  // 读者读回全部（归档段+当前段），缺段计 skipped 不静默。
  const home = tmp("nyra56-home-");
  const prevSeg = process.env.NYRA_LIMIT_LEDGER_SEGMENT_BYTES;
  process.env.NYRA_LIMIT_LEDGER_SEGMENT_BYTES = "65536";
  try {
    const { appendAdmission, readAdmissions } = await import("../../src/admission.ts");
    for (let i = 0; i < 300; i++) {
      appendAdmission(home, { kind: "member_joined", actor: "owner", subject: `s${i}`, detail: "x".repeat(200) });
    }
    expect(existsSync(join(home, "admission-ledger.jsonl.000001"))).toBe(true);
    const { entries, skipped } = readAdmissions(home);
    expect(entries.length).toBe(300);
    expect(skipped).toBe(0);
  } finally {
    if (prevSeg === undefined) delete process.env.NYRA_LIMIT_LEDGER_SEGMENT_BYTES; else process.env.NYRA_LIMIT_LEDGER_SEGMENT_BYTES = prevSeg;
  }
}, 30000);
