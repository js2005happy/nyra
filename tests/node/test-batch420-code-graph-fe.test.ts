// 第 420 批守卫：代码图谱跨语言第四十三步 Fe（本地假仓库）。
// 覆盖：contract/struct/enum/trait/impl/fn/const 定义、pub 导出、
// use 导入边、注释/字符串不误报、字段/成员引用口径、多行签名、
// inspect code 收 .fe、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "use std::context::Context;", // 1
  "use helper::{assist as help, Vault};", // 2
  "pub const LIMIT: u256 = 3;", // 3
  "pub struct Point { pub x: u256, y: u256 }", // 4
  "pub enum Color { Red, Green }", // 5
  "pub trait Render { fn render(self) -> u256; }", // 6
  "pub contract Counter {", // 7
  "    pub count: u256,", // 8
  "    pub fn increment(mut self, ctx: Context) { self.count = help(self.count) }", // 9
  "    fn calc(self) -> u256 { return LIMIT }", // 10
  "}", // 11
  "impl Point { pub fn sum(self) -> u256 { return self.x } }", // 12
  "pub fn main(ctx: Context) { let p = Point { x: 1, y: 2 }; let c = Color::Red; }", // 13
  "// fn ghost() {}", // 14
  'const NOTE: u256 = 1; // "fn phantom() {}"', // 15
].join("\n");

describe("第420批 code graph Fe", () => {
  test("contract/struct/enum/trait/fn/const 定义与导出", () => {
    const f = parseFileSymbols("src/main.fe", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("const:LIMIT:3")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Point:4")).toMatchObject({ exported: true });
    expect(byNameKind.get("enum:Color:5")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Render:6")).toMatchObject({ exported: true });
    // trait 内方法认所属 trait 的 pub。
    expect(byNameKind.get("method:render:6")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Counter:7")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:increment:9")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:calc:10")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:sum:12")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:main:13")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:NOTE:15")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("count");
    expect(names).not.toContain("Red");
    expect(names).not.toContain("ghost");
    expect(names).not.toContain("phantom");
  });

  test("导入边：use 清单登记、无包映射不猜本地文件", () => {
    const f = parseFileSymbols("src/main.fe", MAIN);
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "std::context::Context", resolvedFile: null, external: true,
      names: [{ imported: "Context", local: "Context" }],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "helper::{assist as help, Vault}",
      resolvedFile: null, external: true,
      names: [
        { imported: "assist", local: "help" },
        { imported: "Vault", local: "Vault" },
      ],
    });
  });

  test("引用：字段标签/成员不计，类型/裸调用计", () => {
    const f = parseFileSymbols("src/main.fe", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("Context").map((r) => r.line)).toEqual([9, 13]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 9, call: true, enclosing: "increment" }),
    ]);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([10]);
    expect(refs("Point").map((r) => r.line)).toEqual([13]);
    expect(refs("Color").map((r) => r.line)).toEqual([13]);
    expect(refs("count")).toEqual([]);
    expect(refs("x")).toEqual([]);
  });

  test("变体：mod/type/无 pub 不导出、impl trait for", () => {
    const f = parseFileSymbols("src/lib.fe", [
      "mod helper;",
      "pub type Amount = u256;",
      "struct Hidden { pub v: u256 }",
      "fn plain() -> u256 { return 1 }",
      "trait Show { fn show(self) -> u256; }",
      "impl Show for Hidden { fn show(self) -> u256 { return self.v } }",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:helper")).toMatchObject({ exported: false });
    expect(byNameKind.get("type:Amount")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Hidden")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:plain")).toMatchObject({ exported: false });
    expect(byNameKind.get("interface:Show")).toMatchObject({ exported: false });
    // trait 签名与 impl 实现同名方法都登记。
    expect(f.defs.filter((d) => d.name === "show")).toHaveLength(2);
  });

  test("多行签名：fn 跨行，行号记签名首行、参数不算引用", () => {
    const f = parseFileSymbols("src/main.fe", [
      "pub struct Vault { pub amount: u256 }", // 1
      "pub contract Bank {", // 2
      "    pub fn deposit(", // 3
      "        mut self,", // 4
      "        amount: u256,", // 5
      "        vault: Vault,", // 6
      "    ) { self.store(amount) }", // 7
      "    fn store(mut self, amount: u256) {}", // 8
      "}", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("deposit")).toMatchObject({
      kind: "method", line: 3, exported: true,
    });
    expect(byName.get("store")).toMatchObject({ line: 8, exported: false });
    expect(f.refs.filter((r) => r.name === "Vault").map((r) => r.line))
      .toEqual([6]);
    expect(f.refs.filter((r) => r.name === "amount")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "store")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "deposit" }),
    ]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/main.fe", [
      "pub const LIMIT: u256 = 3;",
      "fn calc(x: u256) -> u256 { return x }",
      "pub fn run() -> u256 {",
      "    // calc LIMIT",
      '    let label = "calc LIMIT";',
      "    return calc(LIMIT);",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "calc").map((r) => r.line))
      .toEqual([6]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([6]);
  });

  test("导入变体：跨行清单、pub use 再导出、注释里的 use 不算", () => {
    const f = parseFileSymbols("src/main.fe", [
      "use helper::{",
      "    assist,",
      "    deep as deeper,",
      "};",
      "// use fake::ghost;",
      "pub use shared::run;",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      line: 1, external: true, resolvedFile: null, reexport: false,
      names: [
        { imported: "assist", local: "assist" },
        { imported: "deep", local: "deeper" },
      ],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "shared::run", reexport: true,
      names: [{ imported: "run", local: "run" }],
    });
  });

  test("同行 contract 体成员照登记", () => {
    const f = parseFileSymbols("src/main.fe",
      "pub contract Token { pub total: u256, pub fn mint(mut self) {}, fn burn(mut self) {} }");
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Token")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("mint")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("burn")).toMatchObject({ kind: "method", exported: false });
    expect(byName.has("total")).toBe(false);
  });

  test("同名按 contract 区分，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.fe", [
      "pub contract TokenA { pub fn transfer(mut self) {} }",
      "pub contract TokenB { pub fn transfer(mut self) {} }",
      "pub fn transfer() {}",
      "pub fn run() { transfer(); }",
    ].join("\n"));
    expect(graph.definitionsOf("transfer")).toHaveLength(3);
    const callers = graph.callersOf("transfer").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("transfer")).toHaveLength(3);
  });

  test("拒绝其余扩展名，inspect code 收 .fe", async () => {
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch420-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.fe"), MAIN);
      writeFileSync(join(dir, "Extra.fe"),
        "pub fn assist2() -> u256 { return 1 }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
