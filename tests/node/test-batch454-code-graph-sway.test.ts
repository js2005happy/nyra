// 第 454 批守卫：代码图谱跨语言第六十五步
// Sway（本地假仓库）。
// 覆盖：mod/use 导入边、struct/enum/trait/abi/
// fn/const/type/storage·configurable 变量定义
// 与导出、函数内局部不登记、函数调用计调用、
// 类型名用法计引用、成员调用不计、结构体
// 初始化字段标签不计、内建不计、注释/字符串
// 不误报、同名同 kind 只登记首个、跨文件谁
// 调用谁与状态往返、inspect code 收 .sw、
// 其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "contract;", // 1
  "mod helper;", // 2
  "use helper::Helper;", // 3
  "use std::{context::msg_sender, storage::storage_api::{read, write}};", // 4
  "pub const MAX: u64 = 100;", // 5
  "configurable {", // 6
  "    FEE: u64 = 1,", // 7
  "}", // 8
  "storage {", // 9
  "    counter: u64 = 0,", // 10
  "    owner: Identity = Identity::Address(Address::from(0x0)),", // 11
  "}", // 12
  "pub struct Vault {", // 13
  "    pub balance: u64,", // 14
  "    secret: u64,", // 15
  "}", // 16
  "pub enum Color {", // 17
  "    Red: (),", // 18
  "    Blue: u64,", // 19
  "}", // 20
  "pub trait Greeter {", // 21
  "    fn greet(self) -> u64;", // 22
  "}", // 23
  "abi Counter {", // 24
  "    #[storage(read, write)]", // 25
  "    fn increment() -> u64;", // 26
  "    #[storage(read)]", // 27
  "    fn count() -> u64;", // 28
  "}", // 29
  "impl Greeter for Vault {", // 30
  "    fn greet(self) -> u64 { self.balance }", // 31
  "}", // 32
  "impl Counter for Contract {", // 33
  "    fn increment() -> u64 {", // 34
  "        storage.counter.write(storage.counter.read() + 1);", // 35
  "        storage.counter.read()", // 36
  "    }", // 37
  "    fn count() -> u64 { storage.counter.read() }", // 38
  "}", // 39
  "fn helper_fn(amount: u64) -> u64 {", // 40
  "    let local_thing = amount + MAX;", // 41
  "    log(local_thing);", // 42
  "    local_thing", // 43
  "}", // 44
  "pub fn main() -> u64 {", // 45
  "    let v = Vault { balance: helper_fn(FEE), secret: 0 };", // 46
  "    let c = Color::Blue(1);", // 47
  '    let note = "fn phantom() {}";', // 48
  "    v.greet()", // 49
  "}", // 50
  "// pub struct Ghost {} use fake::Phantom;", // 51
  "/* fn mirage() {} */", // 52
].join("\n");

describe("batch454 code graph sway", () => {
  test("定义与导出", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX")).toMatchObject(
      { kind: "const", line: 5, exported: true });
    expect(byName.get("FEE")).toMatchObject(
      { kind: "const", line: 7, exported: true });
    expect(byName.get("counter")).toMatchObject(
      { kind: "const", line: 10, exported: false });
    expect(byName.get("owner")).toMatchObject(
      { kind: "const", line: 11, exported: false });
    expect(byName.get("Vault")).toMatchObject(
      { kind: "class", line: 13, exported: true });
    expect(byName.get("balance")).toMatchObject(
      { kind: "const", line: 14, exported: true });
    expect(byName.get("secret")).toMatchObject(
      { kind: "const", line: 15, exported: false });
    expect(byName.get("Color")).toMatchObject(
      { kind: "enum", line: 17, exported: true });
    expect(byName.get("Greeter")).toMatchObject(
      { kind: "interface", line: 21, exported: true });
    expect(byName.get("greet")).toMatchObject(
      { kind: "method", line: 22, exported: true });
    expect(byName.get("Counter")).toMatchObject(
      { kind: "interface", line: 24, exported: false });
    expect(byName.get("increment")).toMatchObject(
      { kind: "method", line: 26, exported: true });
    expect(byName.get("count")).toMatchObject(
      { kind: "method", line: 28, exported: true });
    expect(byName.get("helper_fn")).toMatchObject(
      { kind: "function", line: 40, exported: false });
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 45, exported: true });
    expect(byName.has("local_thing")).toBe(false);
    expect(byName.has("Red")).toBe(false);
    expect(byName.has("Blue")).toBe(false);
    expect(byName.has("Ghost")).toBe(false);
    expect(byName.has("phantom")).toBe(false);
    expect(byName.has("mirage")).toBe(false);
  });

  test("mod 与 use 导入边", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 3, specifier: "helper::Helper",
        resolvedFile: null, external: true,
        names: [{ imported: "Helper", local: "Helper" }],
      }),
      expect.objectContaining({
        line: 4,
        specifier: "std::{context::msg_sender, storage::storage_api::{read, write}}",
        resolvedFile: null, external: true,
        names: [
          { imported: "msg_sender", local: "msg_sender" },
          { imported: "read", local: "read" },
          { imported: "write", local: "write" },
        ],
      }),
      expect.objectContaining({
        line: 2, specifier: "helper",
        resolvedFile: null, external: true,
        names: [{ imported: "helper", local: "helper" }],
      }),
    ]);
  });

  test("引用口径：调用计调用，类型/字段计引用", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper_fn")).toEqual([
      expect.objectContaining({ line: 46, call: true, enclosing: "main" }),
    ]);
    expect(ref("Vault").map((r) => r.line)).toEqual([30, 46]);
    expect(ref("Greeter")).toEqual([
      expect.objectContaining({ line: 30, call: false }),
    ]);
    expect(ref("Counter")).toEqual([
      expect.objectContaining({ line: 33, call: false }),
    ]);
    expect(ref("Color")).toEqual([
      expect.objectContaining({ line: 47, call: false, enclosing: "main" }),
    ]);
    expect(ref("MAX")).toEqual([
      expect.objectContaining({ line: 41, call: false, enclosing: "helper_fn" }),
    ]);
    expect(ref("FEE")).toEqual([
      expect.objectContaining({ line: 46, call: false, enclosing: "main" }),
    ]);
    expect(ref("counter").map((r) => r.line)).toEqual([35, 35, 36, 38]);
    expect(ref("balance").map((r) => r.line)).toEqual([31]);
  });

  test("成员调用与字段标签不计，内建不计", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    // v.greet() 成员名不计；Vault { balance: ...,
    // secret: ... } 标签不计、值照计。
    expect(f.refs.filter((r) => r.name === "greet")).toEqual([]);
    expect(f.refs.filter(
      (r) => r.name === "secret" && r.line === 46)).toEqual([]);
    for (const n of ["log", "Identity", "Address", "u64", "read", "write"]) {
      expect(f.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("函数内局部与嵌套声明不登记", () => {
    const f = parseFileSymbols("src/local.sw", [
      "script;", // 1
      "fn main() -> u64 {", // 2
      "    let step = 1;", // 3
      "    if step > 0 {", // 4
      "        let inner = step;", // 5
      "        inner", // 6
      "    } else { 0 }", // 7
      "}", // 8
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 2, exported: false });
    expect(byName.has("step")).toBe(false);
    expect(byName.has("inner")).toBe(false);
  });

  test("同名同 kind 只登记首个", () => {
    const f = parseFileSymbols("src/dup.sw", [
      "library;", // 1
      "pub struct First { pub total: u64 }", // 2
      "pub struct Second { pub total: u64 }", // 3
      "impl First { fn mint(self) -> u64 { self.total } }", // 4
      "impl Second { fn mint(self) -> u64 { self.total } }", // 5
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "mint")!.line).toBe(4);
    expect(f.defs.filter((d) => d.name === "total")).toHaveLength(1);
    expect(f.defs.filter((d) => d.kind === "class")).toHaveLength(2);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.sw", [
      "// use ghost::Ghost;", // 1
      "/* mod phantom; */", // 2
      'pub const NOTE: str = "use mirage::Mirage;";', // 3
      "use real::Real;", // 4
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["real::Real"]);
    expect(f.defs.map((d) => d.name)).toEqual(["NOTE"]);
  });

  test("type 别名与 pub use 再导出", () => {
    const f = parseFileSymbols("src/alias.sw", [
      "library;", // 1
      "pub use helper::Helper;", // 2
      "pub type Amount = u64;", // 3
      "type Hidden = u64;", // 4
      "pub fn get() -> Amount { 1 }", // 5
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Amount")).toMatchObject(
      { kind: "type", line: 3, exported: true });
    expect(byName.get("Hidden")).toMatchObject(
      { kind: "type", line: 4, exported: false });
    expect(f.imports[0]).toMatchObject({ reexport: true });
    expect(f.refs.filter((r) => r.name === "Amount")
      .map((r) => r.line)).toEqual([5]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.sw", MAIN);
    graph.upsertFile("src/other.sw", [
      "script;",
      "use helper::helper_fn;",
      "fn run() -> u64 { helper_fn(1) }",
    ].join("\n"));
    expect(graph.definitionsOf("Vault")).toHaveLength(1);
    expect(graph.callersOf("helper_fn").map((c) => c.file).sort())
      .toEqual(["src/main.sw", "src/other.sw"]);
    expect(graph.calleesOf("src/main.sw", "main"))
      .toEqual(["helper_fn"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Vault")).toHaveLength(1);
    expect(restored.importsOf("src/main.sw")
      .find((i) => i.specifier === "helper::Helper"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("拒绝其余扩展名，inspect code 收 .sw", async () => {
    expect(() => parseFileSymbols("a.carp", "contract;"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "contract;"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch454-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.sw"), MAIN);
      expect(await inspectCode(dir, "Vault")).toContain("Vault");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
