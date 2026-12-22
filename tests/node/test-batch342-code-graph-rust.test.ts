// 第 342 批守卫：代码图谱跨语言第二步 Rust（本地假仓库）。
// 覆盖：函数/方法/结构体/枚举/trait/别名/const·static/宏定义与
// pub 导出标记、use 导入（分组/嵌套/self/*/as _/pub use/跨行）、
// 引用与谁调用谁（路径限定计、点方法不计）、字符串/原始字符串/
// 嵌套块注释/生命周期/char 不误报、宏与 turbofish 调用、原始
// 标识符、inspect code 收 .rs、其余扩展名仍拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const UTIL = [
  "pub struct Widget { pub size: u32 }",
  "pub enum Mode { On, Off }",
  "pub trait Runner {",
  "    fn run(&self) -> u32;",
  "}",
  "pub type Alias = Widget;",
  "pub const MAX_SIZE: u32 = 10;",
  "static mut COUNTER: u32 = 0;",
  "pub fn helper(x: u32) -> u32 { x + 1 }",
  "impl Widget {",
  "    pub fn render(&self) -> u32 { helper(self.size) }",
  "    fn hidden(&self) {}",
  "}",
  "pub(crate) fn internal() {}",
  "pub async fn fetch_it() {}",
  "macro_rules! shout { () => {} }",
].join("\n");

const MAIN = [
  "use std::collections::{HashMap, HashSet as Set};",
  "use crate::util::{self, helper, Widget as W};",
  "pub use crate::util::Mode;",
  "use std::fmt::*;",
  "use std::io::Read as _;",
  "fn run<'a>(w: &'a W) -> u32 {",
  '    let s = "helper 在字符串里不算";',
  '    let r = r#"helper 在原始字符串里也不算"#;',
  "    let ch = 'h';",
  "    // helper 在注释里不算",
  "    /* 外层 /* helper 嵌套 */ 仍是注释 helper */",
  "    util::helper(1) + helper(2) + w.render()",
  "}",
].join("\n");

describe("batch342 code graph rust", () => {
  test("定义解析：函数/方法/结构体/枚举/trait/别名/const/宏与 pub 标记", () => {
    const f = parseFileSymbols("src/util.rs", UTIL);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Widget", "class", true],
      ["Mode", "enum", true],
      ["Runner", "interface", true],
      ["run", "method", false],
      ["Alias", "type", true],
      ["MAX_SIZE", "const", true],
      ["COUNTER", "const", false],
      ["helper", "function", true],
      ["render", "method", true],
      ["hidden", "method", false],
      ["internal", "function", false],
      ["fetch_it", "function", true],
      ["shout", "function", false],
    ]);
  });

  test("use 导入：分组/别名/self/*/as _/pub use 再导出", () => {
    const f = parseFileSymbols("src/main.rs", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.reexport, i.names])).toEqual([
      ["std::collections::{HashMap, HashSet as Set}", true, null, false, [
        { imported: "HashMap", local: "HashMap" },
        { imported: "HashSet", local: "Set" },
      ]],
      ["crate::util::{self, helper, Widget as W}", true, null, false, [
        { imported: "util", local: "util" },
        { imported: "helper", local: "helper" },
        { imported: "Widget", local: "W" },
      ]],
      ["crate::util::Mode", true, null, true, [{ imported: "Mode", local: "Mode" }]],
      ["std::fmt::*", true, null, false, []],
      ["std::io::Read as _", true, null, false, []],
    ]);
  });

  test("use 跨行与嵌套花括号、pub(crate) use 不算再导出", () => {
    const src = [
      "use a::{",
      "    b::{c, d as e},",
      "    f,",
      "};",
      "pub(crate) use crate::util::helper;",
    ].join("\n");
    const f = parseFileSymbols("src/lib.rs", src);
    expect(f.imports.map((i) => [i.line, i.reexport, i.names])).toEqual([
      [1, false, [
        { imported: "c", local: "c" },
        { imported: "d", local: "e" },
        { imported: "f", local: "f" },
      ]],
      [5, false, [{ imported: "helper", local: "helper" }]],
    ]);
  });

  test("引用与谁调用谁：路径限定与直接调用计、点方法不冒充、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/util.rs": UTIL, "src/main.rs": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/main.rs", "run"],
      ["src/main.rs", "run"],
      ["src/util.rs", "render"],
    ]);
    expect(g.calleesOf("src/util.rs", "render")).toEqual(["helper"]);
    // 别名 W 映射回 Widget 定义的引用。
    expect(g.referencesOf("Widget").some((r) => r.file === "src/main.rs")).toBe(true);
  });

  test("宏调用与 turbofish 算调用", () => {
    const src = [
      "macro_rules! shout { () => {} }",
      "fn generic<T>(x: T) -> T { x }",
      "fn run() -> u32 { shout!(); generic::<u32>(1) }",
    ].join("\n");
    const f = parseFileSymbols("src/lib.rs", src);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing])).toEqual([
      ["shout", true, "run"],
      ["generic", true, "run"],
    ]);
  });

  test("原始标识符定义与引用按裸名计、裸关键字不误报", () => {
    const src = [
      "fn r#match(x: u32) -> u32 { x }",
      "fn run() -> u32 {",
      "    let y = match 1 { _ => 2 };",
      "    r#match(y)",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/lib.rs", src);
    expect(f.defs.map((d) => d.name)).toEqual(["match", "run"]);
    expect(f.refs.map((r) => [r.name, r.line, r.call])).toEqual([["match", 4, true]]);
  });

  test("原始字符串含引号与字节字符串不截断、其后定义仍解析", () => {
    const src = [
      'const S: &str = r#"a "helper" b"#;',
      'const B: &[u8] = b"helper";',
      "pub fn real() -> u32 { 1 }",
    ].join("\n");
    const f = parseFileSymbols("src/lib.rs", src);
    expect(f.defs.map((d) => d.name)).toEqual(["S", "B", "real"]);
    expect(f.refs).toEqual([]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .rs 文件、状态往返含 Rust 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch342-"));
    try {
      writeFileSync(join(dir, "util.rs"), UTIL);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("util.rs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/util.rs": UTIL });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
