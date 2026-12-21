// tests/node/test-batch440-ci-platform.test.ts — 第 440 批 CI 平台修复守卫。
// 远程 b2b94f51 CI 红：Windows codeGraph 反斜杠路径被拒、锁释放
// rename 失败残留、rename EPERM、macOS /var canonical、Windows
// 权限位/relative 分隔符。本文件钉生产归一与重试口径。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, normalizeCodeGraphFile, parseFileSymbols } from "../../src/codeGraph.ts";
import { acquireLeafLock, acquireLeafLockAsync, renameRetryAsync, renameRetrySync } from "../../src/leafLock.ts";

test("batch440: codeGraph 反斜杠路径归一为 posix 键", () => {
  expect(normalizeCodeGraphFile("src\\main.ts")).toBe("src/main.ts");
  expect(normalizeCodeGraphFile("./src\\a\\b.ts")).toBe("src/a/b.ts");
  const g = new CodeGraph();
  g.upsertFile("src\\main.ts", "export function main() { return 1; }\n");
  g.upsertFile("src/util.ts", "export function util() { return 2; }\n");
  expect(g.stats().files).toBe(2);
  expect(g.definitionsOf("main")[0]?.file).toBe("src/main.ts");
  // 同文件两种拼写同一条、不涨修订（内容不变）。
  expect(g.upsertFile("src/main.ts", "export function main() { return 1; }\n").changed).toBe(false);
  expect(parseFileSymbols("src\\x.ts", "export const x = 1;\n").file).toBe("src/x.ts");
  expect(g.removeFile("src\\main.ts")).toBe(true);
  expect(() => g.upsertFile("..\\evil.ts", "export const e = 1;\n")).toThrow("文件路径不合法");
  expect(() => g.upsertFile("C:\\evil.ts", "export const e = 1;\n")).toThrow("文件路径不合法");
});

test("batch440: rename 重试助手与锁释放不残留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b440-"));
  const a = join(dir, "a.txt"); const b = join(dir, "b.txt");
  writeFileSync(a, "x", "utf-8");
  renameRetrySync(a, b);
  expect(readFileSync(b, "utf-8")).toBe("x");
  await renameRetryAsync(b, a);
  expect(existsSync(a)).toBe(true);
  const release = acquireLeafLock(dir, "t440", { label: "测试锁" });
  release();
  expect(existsSync(join(dir, ".t440.lock"))).toBe(false);
  const releaseAsync = await acquireLeafLockAsync(dir, "t440", { label: "测试锁" });
  await releaseAsync();
  expect(existsSync(join(dir, ".t440.lock"))).toBe(false);
});
