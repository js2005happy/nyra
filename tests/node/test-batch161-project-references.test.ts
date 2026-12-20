// 第 161 批守卫：tsconfig project references 别名合并（160 批残余）。
// 覆盖：本项目优先合并、嵌套/菱形、成环与坏形状拒绝、inspect
// 目录引用/文件引用/缺失明示/软链拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTsconfigPathsWithReferences } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const noExtends = () => null;

function scaffold(): string {
  const dir = mkdtempSync(join(tmpdir(), "nyra-batch161-"));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "packages", "lib", "src"), { recursive: true });
  writeFileSync(join(dir, "packages", "lib", "src", "util.ts"),
    "export function helper(): number { return 1; }\n");
  writeFileSync(join(dir, "src", "main.ts"), [
    'import { helper } from "@lib/util.ts";',
    "export const total = helper();",
  ].join("\n"));
  return dir;
}

describe("batch161 project references", () => {
  test("核心：本项目优先，子项目别名相对其目录合并", () => {
    const aliases = parseTsconfigPathsWithReferences(
      JSON.stringify({
        compilerOptions: { paths: { "@lib/*": ["src/own/*"] } },
        references: [{ path: "./packages/lib" }],
      }),
      noExtends,
      (path, fromDir) => path === "./packages/lib" && fromDir === ""
        ? {
          text: '{"compilerOptions":{"paths":{"@lib/*":["src/*"],"@shared/*":["../shared/*"]}}}',
          dir: "packages/lib", id: "packages/lib/tsconfig.json",
        }
        : null,
    );
    expect(aliases).toEqual({
      "@lib/*": ["src/own/*"],
      "@shared/*": ["packages/shared/*"],
    });
  });

  test("核心：嵌套引用紧随父、菱形只收一次", () => {
    const projects: Record<string, { text: string; dir: string; id: string }> = {
      "./a": {
        text: '{"compilerOptions":{"paths":{"@a/*":["src/*"]}},"references":[{"path":"../c"}]}',
        dir: "a", id: "a/tsconfig.json",
      },
      "./b": {
        text: '{"compilerOptions":{"paths":{"@b/*":["src/*"]}},"references":[{"path":"../c"}]}',
        dir: "b", id: "b/tsconfig.json",
      },
      "../c": {
        text: '{"compilerOptions":{"paths":{"@c/*":["src/*"]}}}',
        dir: "c", id: "c/tsconfig.json",
      },
    };
    const aliases = parseTsconfigPathsWithReferences(
      '{"references":[{"path":"./a"},{"path":"./b"}]}',
      noExtends,
      (path) => projects[path] ?? null,
    );
    expect(Object.keys(aliases)).toEqual(["@a/*", "@c/*", "@b/*"]);
    expect(aliases["@c/*"]).toEqual(["c/src/*"]);
  });

  test("核心：成环、坏形状、解析不到明示拒绝", () => {
    expect(() => parseTsconfigPathsWithReferences(
      '{"references":[{"path":"./a"}]}', noExtends,
      () => ({ text: '{"references":[{"path":".."}]}', dir: "a", id: "a/tsconfig.json" }),
    )).toThrow(/成环/);
    for (const bad of [
      '{"references":{}}',
      '{"references":[{}]}',
      '{"references":[{"path":"/abs/lib"}]}',
      '{"references":[{"path":"a\\\\b"}]}',
    ]) {
      expect(() => parseTsconfigPathsWithReferences(bad, noExtends, () => null))
        .toThrow(/references/);
    }
    expect(() => parseTsconfigPathsWithReferences(
      '{"references":[{"path":"./missing"}]}', noExtends, () => null,
    )).toThrow(/解析不到/);
  });

  test("inspect：references 指子项目目录，别名生效", async () => {
    const dir = scaffold();
    try {
      writeFileSync(join(dir, "packages", "lib", "tsconfig.json"),
        '{"compilerOptions":{"paths":{"@lib/*":["src/*"]}}}');
      writeFileSync(join(dir, "tsconfig.json"),
        '{"files":[],"references":[{"path":"./packages/lib"}]}');
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("paths 别名：1 条");
      expect(out).toContain("未解析导入：0");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("inspect：references 指配置 文件，子项目再 extends", async () => {
    const dir = scaffold();
    try {
      writeFileSync(join(dir, "packages", "lib", "base.json"),
        '{"compilerOptions":{"paths":{"@lib/*":["src/*"]}}}');
      writeFileSync(join(dir, "packages", "lib", "tsconfig.lib.json"),
        '{"extends":"./base.json"}');
      writeFileSync(join(dir, "tsconfig.json"),
        '{"references":[{"path":"./packages/lib/tsconfig.lib.json"}]}');
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("paths 别名：1 条");
      expect(out).toContain("未解析导入：0");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("inspect：引用缺失明示、软链子项目拒绝", async () => {
    const dir = scaffold();
    try {
      writeFileSync(join(dir, "tsconfig.json"),
        '{"references":[{"path":"./packages/missing"}]}');
      await expect(inspectCode(dir, "helper")).rejects.toThrow(/解析不到/);
      symlinkSync(join(dir, "packages", "lib"), join(dir, "packages", "link"));
      writeFileSync(join(dir, "packages", "lib", "tsconfig.json"), "{}");
      writeFileSync(join(dir, "tsconfig.json"),
        '{"references":[{"path":"./packages/link"}]}');
      await expect(inspectCode(dir, "helper")).rejects.toThrow(/符号链接/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
