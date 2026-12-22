// 第 416 批守卫：代码图谱跨语言第四十一步 Noir（本地假仓库）。
// 覆盖：mod/struct/trait/impl/fn/global/type 定义、pub 导出判定、
// use 导入边、注释/字符串不误报、字段标签/成员引用口径、多行
// 签名、inspect code 收 .nr、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "use crate::helper::{assist as help, Widget};", // 1
  "use dep::std;", // 2
  "pub use crate::helper::assist;", // 3
  "global LIMIT: Field = 3;", // 4
  "pub global CAP: u32 = 9;", // 5
  "pub struct Vault { amount: Field, owner: Field }", // 6
  "pub trait Render { fn render(self) -> Field; type Output; }", // 7
  "impl Render for Vault { fn render(self) -> Field { self.amount + LIMIT } type Output = Field; }", // 8
  "impl Vault { pub fn balance(self) -> Field { help(self.amount) } fn hidden(self) -> Field { 0 } }", // 9
  "pub fn main(x: Field, y: pub Field) { assert(x != y); let v = Vault { amount: x, owner: y }; assert(v.render() == assist(x)); }", // 10
  "unconstrained fn fetch(key: Field) -> Field { key + CAP }", // 11
  "pub unconstrained fn oracle() -> Field { fetch(LIMIT) }", // 12
  "mod inner { pub fn deep() -> Field { 1 } fn shallow() -> Field { 2 } }", // 13
  "mod outer;", // 14
  "pub type Amount = Field;", // 15
  "// fn ghost() {}", // 16
  'global NOTE: str<12> = "fn phantom()";', // 17
].join("\n");

describe("第416批 code graph Noir", () => {
  test("mod/struct/trait/impl/fn/global/type 定义与导出", () => {
    const f = parseFileSymbols("src/main.nr", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("const:LIMIT:4")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:CAP:5")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Vault:6")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Render:7")).toMatchObject({ exported: true });
    // trait 方法认所属 trait 的 pub，impl 实现认自身 pub，同名都登记。
    expect(byNameKind.get("method:render:7")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:render:8")).toMatchObject({ exported: false });
    expect(byNameKind.get("type:Output:7")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:balance:9")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:hidden:9")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:main:10")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:fetch:11")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:oracle:12")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:inner:13")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:deep:13")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:shallow:13")).toMatchObject({ exported: false });
    expect(byNameKind.get("class:outer:14")).toMatchObject({ exported: false });
    expect(byNameKind.get("type:Amount:15")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:NOTE:17")).toMatchObject({ exported: false });
    // 字段、局部变量、参数、注释/字符串内不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("owner");
    expect(names).not.toContain("ghost");
    expect(names).not.toContain("phantom");
  });

  test("导入边：use 清单/别名、pub use 再导出、无包映射不猜", () => {
    const f = parseFileSymbols("src/main.nr", MAIN);
    expect(f.imports).toHaveLength(3);
    expect(f.imports[0]).toMatchObject({
      specifier: "crate::helper::{assist as help, Widget}",
      resolvedFile: null, external: true, reexport: false,
      names: [
        { imported: "assist", local: "help" },
        { imported: "Widget", local: "Widget" },
      ],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "dep::std", resolvedFile: null, external: true,
      names: [{ imported: "std", local: "std" }], reexport: false,
    });
    expect(f.imports[2]).toMatchObject({
      specifier: "crate::helper::assist", reexport: true,
      names: [{ imported: "assist", local: "assist" }],
    });
  });

  test("引用：字段标签/成员不计，trait 名/类型/裸调用计", () => {
    const f = parseFileSymbols("src/main.nr", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("Render").map((r) => r.line)).toEqual([8]);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([8, 12]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 9, call: true }),
    ]);
    expect(refs("Vault").map((r) => r.line)).toEqual([10]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 10, call: true, enclosing: "main" }),
    ]);
    expect(refs("fetch")).toEqual([
      expect.objectContaining({ line: 12, call: true, enclosing: "oracle" }),
    ]);
    expect(refs("amount")).toEqual([]);
    expect(refs("owner")).toEqual([]);
  });

  test("变体：comptime global/fn、泛型 struct/impl、属性剥离", () => {
    const f = parseFileSymbols("src/lib.nr", [
      "comptime global SEED: Field = 1;",
      "pub comptime fn build() -> Field { SEED }",
      "struct Pair<T> { first: T, second: T }",
      "impl<T> Pair<T> { fn swap(self) -> Pair<T> { self } }",
      "#[test]",
      "fn test_pair() { let p = Pair { first: 1, second: 2 }; assert(p.first == 1); }",
      "#[oracle(fetch)]",
      "unconstrained fn fetch_oracle() -> Field { 0 }",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:SEED")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:build")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Pair")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:swap")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:test_pair")).toMatchObject({ line: 6 });
    expect(byNameKind.get("function:fetch_oracle")).toMatchObject({ line: 8 });
    expect(f.defs.map((d) => d.name)).not.toContain("first");
    expect(f.defs.map((d) => d.name)).not.toContain("T");
  });

  test("多行签名：struct/trait/fn 跨行，行号记签名首行", () => {
    const f = parseFileSymbols("src/main.nr", [
      "struct Vault {", // 1
      "    amount: Field,", // 2
      "    owner: Field,", // 3
      "}", // 4
      "pub trait Render {", // 5
      "    fn render(", // 6
      "        self,", // 7
      "    ) -> Field;", // 8
      "}", // 9
      "pub fn main(", // 10
      "    x: Field,", // 11
      ") {", // 12
      "    assert(assist(x) == x);", // 13
      "}", // 14
      "fn assist(x: Field) -> Field { x }", // 15
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Vault")).toMatchObject({ kind: "class", line: 1 });
    expect(byName.get("Render")).toMatchObject({ kind: "interface", line: 5 });
    expect(byName.get("render")).toMatchObject({
      kind: "method", line: 6, exported: true,
    });
    expect(byName.get("main")).toMatchObject({ kind: "function", line: 10 });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 13, call: true, enclosing: "main" }),
    ]);
    expect(f.defs.map((d) => d.name)).not.toContain("amount");
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/main.nr", [
      "global LIMIT: Field = 3;",
      "fn assist(x: Field) -> Field { x }",
      "fn run() -> Field {",
      "    // assist LIMIT",
      "    /* assist LIMIT */",
      '    let label = "assist LIMIT";',
      "    assist(LIMIT)",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([7]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([7]);
  });

  test("导入变体：跨行清单、嵌套花括号、注释里的 use 不算", () => {
    const f = parseFileSymbols("src/main.nr", [
      "use crate::helper::{",
      "    assist,",
      "    nested::{deep as deeper},",
      "};",
      "// use crate::fake::ghost;",
      "use super::sibling::run;",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      line: 1, external: true, resolvedFile: null,
      names: [
        { imported: "assist", local: "assist" },
        { imported: "deep", local: "deeper" },
      ],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "super::sibling::run",
      names: [{ imported: "run", local: "run" }],
    });
  });

  test("同行 module 体成员照登记", () => {
    const f = parseFileSymbols("src/main.nr",
      "pub mod vault { pub global FEE: Field = 1; pub fn balance() -> Field { FEE } fn hidden() -> Field { 0 } }");
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("vault")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("FEE")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("balance")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("hidden")).toMatchObject({ kind: "function", exported: false });
  });

  test("同名按 module/impl 区分，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.nr", [
      "mod a { pub fn assist(x: Field) -> Field { x } }",
      "mod b { pub fn assist(x: Field) -> Field { x } }",
      "fn assist(x: Field) -> Field { x }",
      "pub fn main(x: Field) { assert(assist(x) == x); }",
    ].join("\n"));
    // 两个 module 的 assist 与顶层 assist 各登记。
    expect(graph.definitionsOf("assist")).toHaveLength(3);
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("main");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(3);
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .nr", async () => {
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-noir-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.nr"), MAIN);
      writeFileSync(join(dir, "Extra.nr"),
        "pub fn assist2() -> Field { 1 }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.nr");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
