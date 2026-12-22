// 第 453 批守卫：代码图谱跨语言第六十四步
// Cadence（本地假仓库）。
// 覆盖：地址/路径导入边、contract/interface/
// struct/resource/enum/event/fun/let·var 定义
// 与导出、函数内局部不登记、函数调用计调用、
// 类型名用法计引用、成员调用不计、命名实参
// 标签不计、内建不计、注释/字符串不误报、
// 同名同 kind 只登记首个、跨文件谁调用谁与
// 状态往返、inspect code 收 .cdc、其余扩展名
// 拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "import NonFungibleToken from 0x1d7e57aa55817448", // 1
  'import Helper, Util from "./Helper.cdc"', // 2
  "access(all) contract interface TokenInterface {", // 3
  "    access(all) fun total(): UFix64", // 4
  "    access(all) struct Info {", // 5
  "        access(all) let amount: UFix64", // 6
  "        init(amount: UFix64) { self.amount = amount }", // 7
  "    }", // 8
  "}", // 9
  "access(all) contract MyToken: TokenInterface {", // 10
  "    access(all) var totalSupply: UFix64", // 11
  "    access(self) var secret: Int", // 12
  "    access(all) event Minted(amount: UFix64, to: Address)", // 13
  "    access(all) enum Color: UInt8 {", // 14
  "        access(all) case red", // 15
  "    }", // 16
  "    access(all) resource Vault {", // 17
  "        access(all) var balance: UFix64", // 18
  "        init(balance: UFix64) { self.balance = balance }", // 19
  "        access(all) fun deposit(amount: UFix64) {", // 20
  "            self.balance = self.balance + amount", // 21
  "            let localThing = amount", // 22
  "            log(localThing)", // 23
  "        }", // 24
  "    }", // 25
  "    access(all) fun mint(amount: UFix64): @Vault {", // 26
  "        self.totalSupply = self.totalSupply + amount", // 27
  "        emit Minted(amount: amount, to: 0x1)", // 28
  "        let info = Info(amount: amount)", // 29
  "        let helper = Helper.make()", // 30
  "        return <- create Vault(balance: amount)", // 31
  "    }", // 32
  "    init() { self.totalSupply = 0.0; self.secret = 1 }", // 33
  "}", // 34
  "access(all) fun main(): UFix64 {", // 35
  "    let t = MyToken.totalSupply", // 36
  '    panic("Minted Ghost")', // 37
  "    return t", // 38
  "}", // 39
  "// access(all) contract Ghost {} import Fake from 0x0", // 40
  "/* access(all) fun phantom() {} */", // 41
].join("\n");

describe("batch453 code graph cadence", () => {
  test("定义与导出", () => {
    const f = parseFileSymbols("src/MyToken.cdc", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("TokenInterface")).toMatchObject(
      { kind: "interface", line: 3, exported: true });
    expect(byName.get("total")).toMatchObject(
      { kind: "method", line: 4, exported: true });
    expect(byName.get("Info")).toMatchObject(
      { kind: "class", line: 5, exported: true });
    expect(byName.get("amount")).toMatchObject(
      { kind: "const", line: 6, exported: true });
    expect(byName.get("MyToken")).toMatchObject(
      { kind: "class", line: 10, exported: true });
    expect(byName.get("totalSupply")).toMatchObject(
      { kind: "const", line: 11, exported: true });
    expect(byName.get("secret")).toMatchObject(
      { kind: "const", line: 12, exported: false });
    expect(byName.get("Minted")).toMatchObject(
      { kind: "method", line: 13, exported: true });
    expect(byName.get("Color")).toMatchObject(
      { kind: "enum", line: 14, exported: true });
    expect(byName.get("Vault")).toMatchObject(
      { kind: "class", line: 17, exported: true });
    expect(byName.get("balance")).toMatchObject(
      { kind: "const", line: 18, exported: true });
    expect(byName.get("deposit")).toMatchObject(
      { kind: "method", line: 20, exported: true });
    expect(byName.get("mint")).toMatchObject(
      { kind: "method", line: 26, exported: true });
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 35, exported: true });
    expect(byName.has("localThing")).toBe(false);
    expect(byName.has("red")).toBe(false);
    expect(byName.has("Ghost")).toBe(false);
    expect(byName.has("phantom")).toBe(false);
  });

  test("地址与路径导入边", () => {
    const f = parseFileSymbols("src/MyToken.cdc", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "0x1d7e57aa55817448",
        resolvedFile: null, external: true,
        names: [{ imported: "NonFungibleToken", local: "NonFungibleToken" }],
      }),
      expect.objectContaining({
        line: 2, specifier: "./Helper.cdc",
        resolvedFile: null, external: true,
        names: [
          { imported: "Helper", local: "Helper" },
          { imported: "Util", local: "Util" },
        ],
      }),
    ]);
  });

  test("引用口径：调用计调用，类型/字段计引用", () => {
    const f = parseFileSymbols("src/MyToken.cdc", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("Minted")).toEqual([
      expect.objectContaining({ line: 28, call: true, enclosing: "mint" }),
    ]);
    expect(ref("Info")).toEqual([
      expect.objectContaining({ line: 29, call: true, enclosing: "mint" }),
    ]);
    expect(ref("Vault")).toEqual([
      expect.objectContaining({ line: 26, call: false }),
      expect.objectContaining({ line: 31, call: true, enclosing: "mint" }),
    ]);
    expect(ref("TokenInterface")).toEqual([
      expect.objectContaining({ line: 10, call: false }),
    ]);
    expect(ref("Helper")).toEqual([
      expect.objectContaining({ line: 30, call: false, enclosing: "mint" }),
    ]);
    expect(ref("totalSupply").map((r) => r.line)).toEqual([27, 27, 33]);
    expect(ref("balance").map((r) => r.line)).toEqual([21, 21]);
    expect(ref("MyToken")).toEqual([
      expect.objectContaining({ line: 36, call: false, enclosing: "main" }),
    ]);
  });

  test("成员调用与命名实参标签不计，内建不计", () => {
    const f = parseFileSymbols("src/MyToken.cdc", MAIN);
    // Helper.make() 的 make、MyToken.totalSupply
    // 的 totalSupply（36 行）成员名不计。
    expect(f.refs.filter((r) => r.name === "make")).toEqual([]);
    expect(f.refs.filter(
      (r) => r.name === "totalSupply" && r.line === 36)).toEqual([]);
    // Minted(amount: amount) 标签不计、值照计：
    // amount 引用只出现在值/表达式位置。
    expect(f.refs.filter((r) => r.name === "amount")
      .map((r) => r.line)).toEqual([21, 22, 27, 28, 29, 31]);
    for (const n of ["log", "panic", "UFix64", "Address", "UInt8", "Int"]) {
      expect(f.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("函数内局部与嵌套声明不登记", () => {
    const f = parseFileSymbols("src/local.cdc", [
      "access(all) contract Counter {", // 1
      "    access(all) var count: Int", // 2
      "    access(all) fun bump() {", // 3
      "        var step = 1", // 4
      "        if step > 0 {", // 5
      "            let inner = step", // 6
      "            self.count = self.count + inner", // 7
      "        }", // 8
      "    }", // 9
      "    init() { self.count = 0 }", // 10
      "}", // 11
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Counter")).toMatchObject(
      { kind: "class", line: 1, exported: true });
    expect(byName.get("count")).toMatchObject(
      { kind: "const", line: 2, exported: true });
    expect(byName.get("bump")).toMatchObject(
      { kind: "method", line: 3, exported: true });
    expect(byName.has("step")).toBe(false);
    expect(byName.has("inner")).toBe(false);
  });

  test("同名同 kind 只登记首个", () => {
    const f = parseFileSymbols("src/dup.cdc", [
      "access(all) contract First {", // 1
      "    access(all) fun mint() {}", // 2
      "    access(all) var total: Int", // 3
      "    init() { self.total = 0 }", // 4
      "}", // 5
      "access(all) contract Second {", // 6
      "    access(all) fun mint() {}", // 7
      "    access(all) var total: Int", // 8
      "    init() { self.total = 0 }", // 9
      "}", // 10
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "mint")!.line).toBe(2);
    expect(f.defs.filter((d) => d.name === "total")).toHaveLength(1);
    expect(f.defs.filter((d) => d.kind === "class")).toHaveLength(2);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.cdc", [
      "// import Ghost from 0x0", // 1
      "/* import Phantom from 0x1 */", // 2
      'access(all) let note: String = "import Mirage from 0x2"', // 3
      "import Real from 0x3", // 4
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["0x3"]);
    expect(f.defs.map((d) => d.name)).toEqual(["note"]);
  });

  test("旧式 pub 修饰与无修饰顶层导出", () => {
    const f = parseFileSymbols("src/legacy.cdc", [
      "pub contract Legacy {", // 1
      "    pub let supply: Int", // 2
      "    priv var hidden: Int", // 3
      "    init() { self.supply = 0; self.hidden = 0 }", // 4
      "}", // 5
      "fun helper(): Int { return 1 }", // 6
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Legacy")).toMatchObject(
      { kind: "class", exported: true });
    expect(byName.get("supply")).toMatchObject(
      { kind: "const", exported: true });
    expect(byName.get("hidden")).toMatchObject(
      { kind: "const", exported: false });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", exported: true });
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/MyToken.cdc", MAIN);
    graph.upsertFile("src/Other.cdc", [
      "import MyToken from 0x1",
      "access(all) fun run(): @MyToken.Vault {",
      "    return <- MyToken.mint(amount: 1.0)",
      "}",
    ].join("\n"));
    expect(graph.definitionsOf("Vault")).toHaveLength(1);
    expect(graph.callersOf("Minted").map((c) => c.file))
      .toEqual(["src/MyToken.cdc"]);
    expect(graph.calleesOf("src/MyToken.cdc", "mint"))
      .toEqual(["Info", "Minted", "Vault"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Vault")).toHaveLength(1);
    expect(restored.importsOf("src/MyToken.cdc")
      .find((i) => i.specifier === "0x1d7e57aa55817448"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("拒绝其余扩展名，inspect code 收 .cdc", async () => {
    expect(() => parseFileSymbols("a.cad", "access(all) contract Foo {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "access(all) contract Foo {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch453-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "MyToken.cdc"), MAIN);
      expect(await inspectCode(dir, "Vault")).toContain("Vault");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
