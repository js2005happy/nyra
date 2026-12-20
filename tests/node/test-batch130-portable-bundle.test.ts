// tests/node/test-batch130-portable-bundle.test.ts — 第 130 批：可迁移导出包。
// 假数据守卫：清单+校验和、脱敏、导入预检（版本/冲突/大小）、可检查目录。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  collectPortableEntries, exportPortableBundle, formatPortableSummary,
  inspectPortableBundle, previewPortableImport, validatePortablePath,
} from "../../src/portableBundle.ts";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch130-"));
}

const ENTRIES = [
  { category: "memory" as const, path: "MEMORY.md", content: "# 记忆\n- 喜欢茶\napi_key: sk-1234567890abcdef\n" },
  { category: "skills" as const, path: "demo/SKILL.md", content: "# demo\n做事步骤\n" },
  { category: "rules" as const, path: "SOUL.md", content: "说话直接\n" },
  { category: "history" as const, path: "2026-12-17.jsonl", content: "{\"token\":\"abc\",\"note\":\"hi\"}\n" },
];

test("导出：清单+目录结构+校验和，凭据行脱敏", () => {
  const dir = join(tmp(), "bundle");
  const manifest = exportPortableBundle(dir, ENTRIES, { now: "2026-12-17T00:00:00.000Z" });
  expect(manifest.format).toBe("nyra-portable-bundle");
  expect(manifest.files.length).toBe(4);
  const memory = readFileSync(join(dir, "files/memory/MEMORY.md"), "utf-8");
  expect(memory).toContain("喜欢茶");
  expect(memory).not.toContain("sk-1234567890abcdef");
  const record = manifest.files.find((f) => f.path === "MEMORY.md")!;
  expect(record.redactions).toBeGreaterThan(0);
  expect(record.sha256).toBe(createHash("sha256").update(memory, "utf-8").digest("hex"));
  expect(existsSync(join(dir, "manifest.json"))).toBe(true);
  expect(formatPortableSummary(manifest)).toContain("memory/");
  const inspected = inspectPortableBundle(dir);
  expect(inspected.ok).toBe(true);
  expect(inspected.errors).toEqual([]);
});

test("JSON 敏感键剔除、PEM 整块删除", () => {
  const dir = join(tmp(), "bundle");
  exportPortableBundle(dir, [
    { category: "rules", path: "prefs.json", content: JSON.stringify({ theme: "dark", api_key: "x", nested: { password: "y", keep: 1 } }) },
    { category: "memory", path: "k.md", content: "前\n-----BEGIN PRIVATE KEY-----\nSECRETLINE\n-----END PRIVATE KEY-----\n后\n" },
  ]);
  const prefs = JSON.parse(readFileSync(join(dir, "files/rules/prefs.json"), "utf-8")) as Record<string, unknown>;
  expect(prefs["theme"]).toBe("dark");
  expect("api_key" in prefs).toBe(false);
  expect((prefs["nested"] as Record<string, unknown>)["keep"]).toBe(1);
  const k = readFileSync(join(dir, "files/memory/k.md"), "utf-8");
  expect(k).not.toContain("SECRETLINE");
  expect(k).toContain("前");
  expect(k).toContain("后");
});

test("路径穿越/重复/非空目标/超限拒绝", () => {
  expect(() => validatePortablePath("../evil.md")).toThrow();
  expect(() => validatePortablePath("/abs.md")).toThrow();
  expect(() => validatePortablePath("a//b.md")).toThrow();
  const dir = join(tmp(), "bundle");
  expect(() => exportPortableBundle(dir, [
    { category: "memory", path: "a.md", content: "1" },
    { category: "memory", path: "a.md", content: "2" },
  ])).toThrow("重复");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "old.txt"), "x");
  expect(() => exportPortableBundle(dir, ENTRIES)).toThrow("非空");
  expect(() => exportPortableBundle(join(tmp(), "b2"), ENTRIES, { maxFileBytes: 4 })).toThrow("太大");
  expect(() => exportPortableBundle(join(tmp(), "b3"), ENTRIES, { maxTotalBytes: 8 })).toThrow("总大小");
});

test("inspect：篡改/缺失/多余文件/高版本明示", () => {
  const dir = join(tmp(), "bundle");
  exportPortableBundle(dir, ENTRIES);
  writeFileSync(join(dir, "files/rules/SOUL.md"), "被改过\n");
  writeFileSync(join(dir, "files/memory/extra.md"), "多余\n");
  const inspected = inspectPortableBundle(dir);
  expect(inspected.ok).toBe(false);
  expect(inspected.errors.join()).toContain("大小与清单不符");
  expect(inspected.extraFiles).toContain("memory/extra.md");

  const dir2 = join(tmp(), "bundle2");
  const manifest = exportPortableBundle(dir2, ENTRIES);
  writeFileSync(join(dir2, "manifest.json"), JSON.stringify({ ...manifest, version: 99 }));
  const future = inspectPortableBundle(dir2);
  expect(future.ok).toBe(false);
  expect(future.errors.join()).toContain("高于本程序支持");
});

test("导入预检：新增/冲突/相同分类，不写目标", () => {
  const dir = join(tmp(), "bundle");
  const manifest = exportPortableBundle(dir, ENTRIES);
  const soul = manifest.files.find((f) => f.path === "SOUL.md")!;
  const skill = manifest.files.find((f) => f.category === "skills")!;
  const existing = new Map<string, string>([
    [`rules/${soul.path}`, soul.sha256],
    [`skills/${skill.path}`, "0".repeat(64)],
  ]);
  const preview = previewPortableImport(dir, existing);
  expect(preview.ok).toBe(true);
  expect(preview.identical).toEqual(["rules/SOUL.md"]);
  expect(preview.conflicts).toEqual(["skills/demo/SKILL.md"]);
  expect(preview.willAdd).toContain("memory/MEMORY.md");
  expect(preview.totalBytes).toBe(manifest.total_bytes);
});

test("collect：从 home 有界收集四类，配置不收集", () => {
  const home = tmp();
  writeFileSync(join(home, "MEMORY.md"), "- 事实\n");
  mkdirSync(join(home, "memory"), { recursive: true });
  writeFileSync(join(home, "memory/2026-12-17.md"), "- 日记\n");
  mkdirSync(join(home, "skills/demo"), { recursive: true });
  writeFileSync(join(home, "skills/demo/SKILL.md"), "# demo\n");
  writeFileSync(join(home, "SOUL.md"), "直接\n");
  mkdirSync(join(home, "history"), { recursive: true });
  writeFileSync(join(home, "history/a.jsonl"), "{}\n");
  writeFileSync(join(home, "config.json"), "{\"api_key\":\"x\"}");
  const entries = collectPortableEntries(home);
  const keys = entries.map((e) => `${e.category}/${e.path}`).sort();
  expect(keys).toEqual([
    "history/a.jsonl", "memory/MEMORY.md", "memory/memory/2026-12-17.md",
    "rules/SOUL.md", "skills/demo/SKILL.md",
  ]);
  const dir = join(tmp(), "bundle");
  const manifest = exportPortableBundle(dir, entries);
  expect(inspectPortableBundle(dir).ok).toBe(true);
  expect(manifest.files.some((f) => f.path.includes("config"))).toBe(false);
});
