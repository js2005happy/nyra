// 第 158 批守卫：代码图谱动态导入 + tsconfig paths 别名（144 批残余）。
// 覆盖：import()/require() 动态边与本地名、注释/字符串/成员调用不误报、
// 模板插值跳过、别名解析（精确/通配/多目标/baseUrl）、别名校验拒绝、
// tsconfig 解析（注释/尾逗号/坏 JSON）、inspect code 接线、状态往返。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CodeGraph, CodeGraphError, parseFileSymbols, parseTsconfigPaths,
} from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const LAZY = "export function lazyHelper(): number { return 1; }\n";
const MAIN = [
  "export async function run(): Promise<number> {",
  '  const { lazyHelper: lh } = await import("./lazy.ts");',
  '  const other = require("./lazy.ts");',
  "  return lh() + other.lazyHelper();",
  "}",
  '// import("./ghost.ts") 注释里不算',
  'const s = "import(\\"./ghost2.ts\\") 字符串里不算";',
  "const name = \"x\";",
  "export async function dyn(): Promise<unknown> { return import(`./mod-${name}.ts`); }",
  "export function member(o: { import: (p: string) => unknown }): unknown { return o.import(\"./ghost3.ts\"); }",
].join("\n");

describe("batch158 code graph dynamic + alias", () => {
  test("动态边：import()/require() 登记、解构/赋值本地名、引用可查", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/lazy.ts": LAZY, "src/main.ts": MAIN });
    const edges = g.importsOf("src/main.ts");
    expect(edges.map((e) => [e.specifier, e.dynamic, e.inIndex])).toEqual([
      ["./lazy.ts", true, "src/lazy.ts"],
      ["./lazy.ts", true, "src/lazy.ts"],
    ]);
    expect(edges[0]!.names).toEqual([{ imported: "lazyHelper", local: "lh" }]);
    expect(edges[1]!.names).toEqual([{ imported: "default", local: "other" }]);
    // 别名 lh 调用映射回 lazyHelper
    expect(g.callersOf("lazyHelper").map((c) => [c.file, c.enclosing]))
      .toEqual([["src/main.ts", "run"]]);
    expect(g.importersOf("src/lazy.ts").every((i) => i.dynamic)).toBe(true);
  });

  test("不误报：注释/字符串/成员调用/模板插值都不登记动态边", () => {
    const f = parseFileSymbols("src/main.ts", MAIN);
    expect(f.imports.map((i) => i.specifier)).toEqual(["./lazy.ts", "./lazy.ts"]);
    expect(f.imports.some((i) => i.specifier.includes("ghost"))).toBe(false);
  });

  test("别名解析：通配/精确/多目标候选/最长前缀优先", () => {
    const g = new CodeGraph({
      pathAliases: {
        "@/*": ["src/*"],
        "@/lib/*": ["vendor/lib/*", "src/lib/*"],
        "@config": ["src/config.ts"],
      },
    });
    g.syncFiles({
      "src/util.ts": "export const u = 1;\n",
      "src/lib/deep.ts": "export const d = 1;\n",
      "src/config.ts": "export const c = 1;\n",
      "src/main.ts": [
        'import { u } from "@/util.ts";',
        'import { d } from "@/lib/deep.ts";',
        'import { c } from "@config";',
        'import { x } from "@/missing.ts";',
        'import fs from "node:fs";',
        "export const total = u + d + c + x;",
      ].join("\n"),
    });
    const edges = g.importsOf("src/main.ts");
    expect(edges.map((e) => [e.specifier, e.external, e.inIndex])).toEqual([
      ["@/util.ts", false, "src/util.ts"],
      ["@/lib/deep.ts", false, "src/lib/deep.ts"], // 首目标不存在、次目标命中
      ["@config", false, "src/config.ts"],
      ["@/missing.ts", false, null],
      ["node:fs", true, null],
    ]);
    expect(g.unresolvedImports()).toEqual([
      { file: "src/main.ts", line: 4, specifier: "@/missing.ts", dynamic: false },
    ]);
    expect(g.importersOf("src/util.ts")).toHaveLength(1);
  });

  test("别名校验：坏模式/目标与状态往返", () => {
    expect(() => new CodeGraph({ pathAliases: { "@/**": ["src/*"] } })).toThrow(CodeGraphError);
    expect(() => new CodeGraph({ pathAliases: { "@/*": ["src/"] } })).toThrow(CodeGraphError);
    expect(() => new CodeGraph({ pathAliases: { "@/*": ["/abs/*"] } })).toThrow(CodeGraphError);
    expect(() => new CodeGraph({ pathAliases: { "@x": [] } })).toThrow(CodeGraphError);
    const g = new CodeGraph({ pathAliases: { "@/*": ["src/*"] } });
    g.upsertFile("src/main.ts", 'import { u } from "@/util.ts";\nexport const t = u;\n');
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.toState().pathAliases).toEqual({ "@/*": ["src/*"] });
    expect(restored.unresolvedImports()).toHaveLength(1);
    expect(() => CodeGraph.fromState({ version: 1, files: [], pathAliases: { "@/**": ["x/*"] } }))
      .toThrow(CodeGraphError);
  });

  test("tsconfig 解析：注释/尾逗号/baseUrl，坏 JSON 明示拒绝", () => {
    const text = [
      "{",
      "  // 注释",
      '  "compilerOptions": {',
      '    "baseUrl": "src", /* 块注释 */',
      '    "paths": { "@/*": ["./*"], "@lib/*": ["lib/*", "vendor/*"], },',
      "  },",
      "}",
    ].join("\n");
    expect(parseTsconfigPaths(text)).toEqual({
      "@/*": ["src/*"],
      "@lib/*": ["src/lib/*", "src/vendor/*"],
    });
    expect(parseTsconfigPaths("{}")).toEqual({});
    expect(parseTsconfigPaths('{"compilerOptions":{"strict":true}}')).toEqual({});
    expect(() => parseTsconfigPaths("{oops")).toThrow(CodeGraphError);
    expect(() => parseTsconfigPaths('{"compilerOptions":{"paths":{"@/*":"src/*"}}}'))
      .toThrow(CodeGraphError);
  });

  test("inspect code 接线：读 tsconfig 别名、未解析导入明示", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch158-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "tsconfig.json"),
        '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}');
      writeFileSync(join(dir, "src", "util.ts"), "export function helper(): number { return 1; }\n");
      writeFileSync(join(dir, "src", "main.ts"), [
        'import { helper } from "@/util.ts";',
        'import { gone } from "@/gone.ts";',
        "export const total = helper() + gone;",
      ].join("\n"));
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("paths 别名：1 条");
      expect(out).toContain("未解析导入：1");
      expect(out).toContain("@/gone.ts");
      expect(out).toContain("src/util.ts:1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
