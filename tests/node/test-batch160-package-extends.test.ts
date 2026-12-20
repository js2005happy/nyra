// 第 160 批守卫：tsconfig 包名 extends 沿 node_modules 解析（159 批残余）。
// 覆盖：核心包名交解析器、坏形状拒绝、inspect 裸包/子路径/向上查找、
// 缺包明示、软链包目录拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTsconfigPathsWithExtends } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

function scaffold(): string {
  const dir = mkdtempSync(join(tmpdir(), "nyra-batch160-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "util.ts"),
    "export function helper(): number { return 1; }\n");
  writeFileSync(join(dir, "src", "main.ts"), [
    'import { helper } from "@/util.ts";',
    "export const total = helper();",
  ].join("\n"));
  return dir;
}

describe("batch160 package extends", () => {
  test("核心：包名 extends 交解析器，目标相对包目录", () => {
    const aliases = parseTsconfigPathsWithExtends(
      '{"extends":"@acme/base/tsconfig.json"}',
      (spec, fromDir) => spec === "@acme/base/tsconfig.json" && fromDir === ""
        ? {
          text: '{"compilerOptions":{"paths":{"@/*":["../../../src/*"]}}}',
          dir: "node_modules/@acme/base", id: "node_modules/@acme/base/tsconfig.json",
        }
        : null,
    );
    expect(aliases).toEqual({ "@/*": ["src/*"] });
  });

  test("核心：坏形状包名拒绝（.. 段/绝对/反斜杠/空段）", () => {
    for (const spec of ["pkg/../../etc/passwd", "/abs/base.json", "pkg\\base.json", "pkg//base.json", "./ok/../x.json"]) {
      // ./ 相对形状合法、交解析器；其余明示拒绝
      if (spec.startsWith("./")) continue;
      expect(() => parseTsconfigPathsWithExtends(
        JSON.stringify({ extends: spec }), () => null,
      )).toThrow(/形状不合法/);
    }
  });

  test("inspect：裸包名认 node_modules/<包>/tsconfig.json", async () => {
    const dir = scaffold();
    try {
      mkdirSync(join(dir, "node_modules", "@acme", "base"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "@acme", "base", "tsconfig.json"),
        '{"compilerOptions":{"paths":{"@/*":["../../../src/*"]}}}');
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"@acme/base"}');
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("paths 别名：1 条");
      expect(out).toContain("未解析导入：0");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("inspect：子路径省 .json，包内再 extends 相对链", async () => {
    const dir = scaffold();
    try {
      mkdirSync(join(dir, "node_modules", "acme-base"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "acme-base", "shared.json"),
        '{"compilerOptions":{"paths":{"@/*":["../../src/*"]}}}');
      writeFileSync(join(dir, "node_modules", "acme-base", "strict.json"),
        '{"extends":"./shared.json","compilerOptions":{"strict":true}}');
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"acme-base/strict"}');
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("paths 别名：1 条");
      expect(out).toContain("未解析导入：0");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("inspect：缺包明示解析不到，不静默当无别名", async () => {
    const dir = scaffold();
    try {
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"@acme/missing"}');
      await expect(inspectCode(dir, "helper")).rejects.toThrow(/解析不到/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("inspect：软链包目录拒绝（不跟随 pnpm 式链接）", async () => {
    const dir = scaffold();
    try {
      mkdirSync(join(dir, "real-base"));
      writeFileSync(join(dir, "real-base", "tsconfig.json"),
        '{"compilerOptions":{"paths":{"@/*":["../src/*"]}}}');
      mkdirSync(join(dir, "node_modules"));
      symlinkSync(join(dir, "real-base"), join(dir, "node_modules", "acme-base"));
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"acme-base"}');
      await expect(inspectCode(dir, "helper")).rejects.toThrow(/符号链接/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
