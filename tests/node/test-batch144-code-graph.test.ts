// 第 144 批守卫：代码图谱/符号检索（本地假仓库，不引 tree-sitter）。
// 覆盖：定义/导入/引用解析、谁调用谁+别名映射、导入关系与未解析、
// 增量更新、注释字符串不误报、状态往返与校验拒绝。
import { describe, expect, test } from "bun:test";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";

const UTIL = [
  "export function helper(x: number): number {",
  "  return x + 1;",
  "}",
  "export class Widget {",
  "  render(): string { return helper(1).toString(); }",
  "}",
  "const secret = 42;",
].join("\n");

const MAIN = [
  'import { helper as assist, Widget } from "./util.ts";',
  'import fs from "node:fs";',
  'import { missing } from "./nowhere.ts";',
  "export function run(): number {",
  "  const w = new Widget();",
  "  return assist(2) + missing();",
  "}",
  "// helper 在注释里不算引用",
  'const s = "helper 在字符串里不算";',
].join("\n");

function fixture(): CodeGraph {
  const g = new CodeGraph();
  g.syncFiles({ "src/util.ts": UTIL, "src/main.ts": MAIN });
  return g;
}

describe("batch144 code graph", () => {
  test("定义解析：函数/类/方法/const 与导出标记", () => {
    const f = parseFileSymbols("src/util.ts", UTIL);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["helper", "function", true],
      ["Widget", "class", true],
      ["render", "method", false],
      ["secret", "const", false],
    ]);
    expect(f.defs[0]!.line).toBe(1);
  });

  test("谁调用谁：别名导入映射回原名、注释字符串不误报", () => {
    const g = fixture();
    const callers = g.callersOf("helper");
    // util.render 内 helper( + main 内 assist(（别名），注释/字符串不计
    expect(callers.map((c) => [c.file, c.enclosing])).toEqual([
      ["src/main.ts", "run"],
      ["src/util.ts", "render"],
    ]);
    expect(callers[0]!.approximate).toBe(true);
    expect(g.calleesOf("src/main.ts", "run")).toEqual(["Widget", "assist", "missing"]);
    expect(g.definitionsOf("helper")).toHaveLength(1);
    expect(g.referencesOf("Widget").map((r) => r.line)).toEqual([5]);
  });

  test("导入关系：解析到索引内、外部标记、未解析明示", () => {
    const g = fixture();
    const imports = g.importsOf("src/main.ts");
    expect(imports.map((i) => [i.specifier, i.external, i.inIndex])).toEqual([
      ["./util.ts", false, "src/util.ts"],
      ["node:fs", true, null],
      ["./nowhere.ts", false, null],
    ]);
    expect(g.importersOf("src/util.ts")).toEqual([
      { file: "src/main.ts", line: 1, specifier: "./util.ts", dynamic: false },
    ]);
    expect(g.unresolvedImports()).toEqual([
      { file: "src/main.ts", line: 3, specifier: "./nowhere.ts", dynamic: false },
    ]);
    expect(g.exportSummary()).toContain("未解析的相对导入");
  });

  test("增量更新：哈希不变不涨修订、快照同步删已删文件", () => {
    const g = fixture();
    expect(g.upsertFile("src/util.ts", UTIL)).toEqual({ changed: false, revision: 1 });
    const changed = g.upsertFile("src/util.ts", UTIL + "\nexport const extra = 1;");
    expect(changed).toEqual({ changed: true, revision: 2 });
    expect(g.definitionsOf("extra")).toHaveLength(1);
    const sync = g.syncFiles({ "src/main.ts": MAIN });
    expect(sync).toEqual({ added: 0, changed: 0, removed: 1, unchanged: 1 });
    expect(g.stats().files).toBe(1);
    expect(g.removeFile("src/main.ts")).toBe(true);
    expect(g.removeFile("src/main.ts")).toBe(false);
  });

  test("Python：def/class/from import 与调用", () => {
    const g = new CodeGraph();
    g.syncFiles({
      "pkg/core.py": "def compute(x):\n    return x * 2\n\nclass Engine:\n    def start(self):\n        return compute(3)\n",
      "pkg/app.py": "from .core import compute as calc\n\ndef main():\n    return calc(1)\n",
    });
    expect(g.definitionsOf("compute")[0]).toMatchObject({ kind: "function", exported: true });
    expect(g.definitionsOf("start")[0]).toMatchObject({ kind: "method" });
    expect(g.callersOf("compute").map((c) => c.file).sort()).toEqual(["pkg/app.py", "pkg/core.py"]);
  });

  test("校验拒绝：不支持扩展名/穿越路径/超限/坏状态", () => {
    expect(() => parseFileSymbols("a.md", "# hi")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("../a.ts", "")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.ts", "x".repeat(300 * 1024))).toThrow(CodeGraphError);
    const g = fixture();
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.stats()).toEqual(g.stats());
    expect(() => CodeGraph.fromState({ version: 2, files: [] } as never)).toThrow(CodeGraphError);
    const dup = g.toState();
    dup.files.push(dup.files[0]!);
    expect(() => CodeGraph.fromState(dup)).toThrow(CodeGraphError);
    expect(() => g.calleesOf("src/nope.ts", "run")).toThrow(CodeGraphError);
  });
});
