// 第 410 批守卫：代码图谱跨语言第三十八步 Move（本地假仓库）。
// 覆盖：module/struct/enum/fun/const 定义、public/entry 导出
// 判定、use/friend 导入边与 public use 再导出、注释/字符串/
// spec 不误报、字段标签/成员引用口径、多行签名、inspect
// code 收 .move、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module example::vault {", // 1
  "    use std::vector;", // 2
  "    use std::string::{Self, String};", // 3
  "    use example::helper::{Self as helper, assist as help};", // 4
  "    friend example::friend_mod;", // 5
  "    const LIMIT: u64 = 3;", // 6
  "    public struct Widget has key, store { id: UID, amount: u64 }", // 7
  "    struct Secret has drop { amount: u64 }", // 8
  "    public enum State has drop { Idle, Active { amount: u64 } }", // 9
  "    public fun assist(x: u64): u64 { x + LIMIT }", // 10
  "    fun hidden(x: u64): u64 { x }", // 11
  "    public(package) fun packaged(x: u64): u64 { x }", // 12
  "    public entry fun deposit(amount: u64, ctx: &mut TxContext) {", // 13
  "        let w = Widget { id: object::new(ctx), amount };", // 14
  "        let total = assist(amount) + helper::assist(amount) + help(amount);", // 15
  "        let _ = w.amount + total;", // 16
  "    }", // 17
  "    spec { invariant LIMIT > 0; }", // 18
  "}", // 19
].join("\n");

describe("第410批 code graph Move", () => {
  test("module/struct/enum/fun/const 定义与导出", () => {
    const f = parseFileSymbols("sources/vault.move", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:vault")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: false, line: 6 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:Secret")).toMatchObject({ exported: false, line: 8 });
    expect(byNameKind.get("enum:State")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 11 });
    expect(byNameKind.get("function:packaged")).toMatchObject({ exported: false, line: 12 });
    expect(byNameKind.get("function:deposit")).toMatchObject({ exported: true, line: 13 });
    // 字段、枚举变体、局部变量、参数不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("id");
    expect(names).not.toContain("Idle");
    expect(names).not.toContain("Active");
    expect(names).not.toContain("total");
  });

  test("导入边：use 清单/Self 别名/friend，包映射不猜", () => {
    const f = parseFileSymbols("sources/vault.move", MAIN);
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std::vector")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "vector", local: "vector" }],
    });
    expect(bySpec.get("std::string::{Self, String}")).toMatchObject({
      names: [
        { imported: "string", local: "string" },
        { imported: "String", local: "String" },
      ],
    });
    expect(bySpec.get("example::helper::{Self as helper, assist as help}"))
      .toMatchObject({
        names: [
          { imported: "helper", local: "helper" },
          { imported: "assist", local: "help" },
        ],
      });
    expect(bySpec.get("example::friend_mod")).toMatchObject({
      names: [{ imported: "friend_mod", local: "friend_mod" }],
    });
  });

  test("引用：成员/字段标签/spec 不计，限定段与裸调用计", () => {
    const f = parseFileSymbols("sources/vault.move", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([10]);
    expect(refs("Widget").map((r) => r.line)).toEqual([14]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "deposit" }),
      expect.objectContaining({ line: 15, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("helper").map((r) => r.line)).toEqual([15]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("amount")).toEqual([]);
  });

  test("变体：分号 module/public use/use fun/macro/native/位置结构体", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault;",
      "use std::vector;",
      "public use example::helper;",
      "use fun assist as Widget.render;",
      "const LIMIT: u64 = 3;",
      "public struct Pair(u64, u64) has drop;",
      "public fun assist<T: drop>(x: T): u64 { LIMIT }",
      "macro fun twice($x: u64): u64 { $x }",
      "native fun native_assist(x: u64): u64;",
      "#[test]",
      "fun test_assist() { assist(1); }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("vault")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Pair")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("assist")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("twice")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("native_assist")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("test_assist")).toMatchObject({ kind: "function", exported: false });
    expect(f.imports).toHaveLength(2);
    expect(f.imports[1]).toMatchObject({
      specifier: "example::helper", reexport: true,
    });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "test_assist" }),
    ]);
  });

  test("script/address 块与同行 module 成员", () => {
    const f = parseFileSymbols("scripts/main.move", [
      "script {",
      "    use example::vault;",
      "    fun main(account: &signer) { vault::deposit(account, 1); }",
      "}",
      "address 0x1 {",
      "    module example::other { public fun assist2(): u64 { 1 } }",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("other")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("assist2")).toMatchObject({ kind: "function", exported: true });
    expect(f.refs.filter((r) => r.name === "vault").map((r) => r.line))
      .toEqual([3]);
  });

  test("多行 use/struct/enum/fun 与 spec 块", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault {", // 1
      "    use std::{", // 2
      "        vector,", // 3
      "        string::{Self, String},", // 4
      "    };", // 5
      "    public struct Widget has key, store {", // 6
      "        id: UID,", // 7
      "        amount: u64,", // 8
      "    }", // 9
      "    public enum State has drop {", // 10
      "        Idle,", // 11
      "        Active {", // 12
      "            amount: u64,", // 13
      "        },", // 14
      "        Done(u64),", // 15
      "    }", // 16
      "    public fun deposit(", // 17
      "        amount: u64,", // 18
      "        ctx: &mut TxContext,", // 19
      "    ) {", // 20
      "        assist(amount);", // 21
      "    }", // 22
      "    fun assist(x: u64): u64 { x }", // 23
      "    spec fun assist(x: u64): u64 {", // 24
      "        ensures result == x;", // 25
      "    }", // 26
      "    spec {", // 27
      "        invariant assist(1) == 1;", // 28
      "    }", // 29
      "}", // 30
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class", line: 6 });
    expect(byName.get("State")).toMatchObject({ kind: "enum", line: 10 });
    expect(byName.get("deposit")).toMatchObject({ kind: "function", line: 17 });
    expect(f.imports).toHaveLength(1);
    expect(f.imports[0]).toMatchObject({
      specifier: "std::{vector, string::{Self, String}}",
      names: [
        { imported: "vector", local: "vector" },
        { imported: "string", local: "string" },
        { imported: "String", local: "String" },
      ],
    });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 21, call: true, enclosing: "deposit" }),
    ]);
    expect(f.defs.map((d) => d.name)).not.toContain("amount");
  });

  test("注释/字节与十六进制字符串不误报，块注释可嵌套", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault {",
      "    const LIMIT: u64 = 3;",
      "    fun assist(x: u64): u64 { x }",
      "    fun run(): u64 {",
      "        // assist LIMIT",
      "        /* assist /* LIMIT */ assist */",
      '        let label = b"assist LIMIT";',
      '        let raw = x"cafe";',
      "        assist(LIMIT)",
      "    }",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([9]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([9]);
  });

  test("导入变体：as _ 不登记、注释里的 use 不算", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault {",
      "    use std::vector as _;",
      "    // use example::fake;",
      "    use example::helper::assist;",
      "}",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "std::vector as _", names: [],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "example::helper::assist",
      names: [{ imported: "assist", local: "assist" }],
    });
  });

  test("同名只登记首个，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("sources/vault.move", [
      "module example::vault {",
      "    use example::helper;",
      "    public fun assist(x: u64): u64 { x }",
      "    public fun assist(x: u64, y: u64): u64 { x + y }",
      "    public fun render(): u64 { assist(1) }",
      "}",
    ].join("\n"));
    graph.upsertFile("sources/helper.move",
      "module example::helper { public fun assist(x: u64): u64 { x } }");
    expect(graph.definitionsOf("assist")).toHaveLength(2);
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    expect(restored.importsOf("sources/vault.move")
      .find((i) => i.specifier === "example::helper"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .move", async () => {
    expect(() => parseFileSymbols("a.wasm", "module a {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "module a {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-move-"));
    try {
      mkdirSync(join(dir, "sources"));
      writeFileSync(join(dir, "sources", "vault.move"), MAIN);
      writeFileSync(join(dir, "Extra.move"),
        "module example::extra { public fun assist2(): u64 { 1 } }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.move");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
