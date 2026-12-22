// 第 412 批守卫：代码图谱跨语言第三十九步 Cairo（本地假仓库）。
// 覆盖：mod/struct/enum/trait/impl/fn/const/type 定义、pub 导出
// 判定、use 导入边与 pub use 再导出、注释/短字符串/ByteArray
// 不误报、字段标签/成员/属性名引用口径、多行签名、合约模块、
// inspect code 收 .cairo、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "pub mod vault {", // 1
  "    use core::array::ArrayTrait;", // 2
  "    use super::helper::{self, assist as help};", // 3
  "    pub use super::helper::assist;", // 4
  "    pub const LIMIT: u256 = 3;", // 5
  "    #[derive(Drop, Serde)]", // 6
  "    pub struct Widget { pub amount: u256, owner: felt252 }", // 7
  "    struct Secret { amount: u256 }", // 8
  "    #[derive(Drop)]", // 9
  "    pub enum State { Idle, Active: u256 }", // 10
  "    pub trait VaultTrait<T> {", // 11
  "        fn deposit(ref self: T, amount: u256);", // 12
  "        fn balance(self: @T) -> u256;", // 13
  "    }", // 14
  "    #[abi(embed_v0)]", // 15
  "    impl VaultImpl of VaultTrait<Widget> {", // 16
  "        fn deposit(ref self: Widget, amount: u256) {", // 17
  "            let w = Widget { amount, owner: 0 };", // 18
  "            let total = assist(amount) + helper::assist(amount) + help(amount);", // 19
  "            assert!(total > LIMIT, 'too small');", // 20
  "            let _ = w.amount;", // 21
  "        }", // 22
  "        fn balance(self: @Widget) -> u256 { *self.amount }", // 23
  "    }", // 24
  "    pub fn assist(amount: u256) -> u256 { amount + LIMIT }", // 25
  "    fn hidden(amount: u256) -> u256 { amount }", // 26
  "}", // 27
  "// fn ghost() {} use fake::thing;", // 28
  "const NOTE: felt252 = 'fn phantom()';", // 29
].join("\n");

describe("第412批 code graph Cairo", () => {
  test("mod/struct/enum/trait/impl/fn/const 定义与导出", () => {
    const f = parseFileSymbols("src/vault.cairo", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("class:vault:1")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:LIMIT:5")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Widget:7")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Secret:8")).toMatchObject({ exported: false });
    expect(byNameKind.get("enum:State:10")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:VaultTrait:11")).toMatchObject({ exported: true });
    // trait 签名与 impl 实现同名方法都登记，导出认所属 trait/impl。
    expect(byNameKind.get("method:deposit:12")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:balance:13")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:VaultImpl:16")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:deposit:17")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:balance:23")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:assist:25")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:hidden:26")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:NOTE:29")).toMatchObject({ exported: false });
    // 字段、枚举变体、局部变量、参数、注释/字符串内不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("owner");
    expect(names).not.toContain("Idle");
    expect(names).not.toContain("Active");
    expect(names).not.toContain("total");
    expect(names).not.toContain("ghost");
    expect(names).not.toContain("phantom");
  });

  test("导入边：use 清单/self 别名/pub use 再导出，包映射不猜", () => {
    const f = parseFileSymbols("src/vault.cairo", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("core::array::ArrayTrait")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "ArrayTrait", local: "ArrayTrait" }],
    });
    expect(bySpec.get("super::helper::{self, assist as help}"))
      .toMatchObject({
        names: [
          { imported: "helper", local: "helper" },
          { imported: "assist", local: "help" },
        ],
      });
    expect(bySpec.get("super::helper::assist")).toMatchObject({
      reexport: true,
      names: [{ imported: "assist", local: "assist" }],
    });
  });

  test("引用：成员/字段标签/属性名不计，限定段与裸调用计", () => {
    const f = parseFileSymbols("src/vault.cairo", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([20, 25]);
    expect(refs("Widget").map((r) => r.line)).toEqual([16, 17, 18, 23]);
    expect(refs("VaultTrait").map((r) => r.line)).toEqual([16]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 19, call: true, enclosing: "deposit" }),
      expect.objectContaining({ line: 19, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("helper").map((r) => r.line)).toEqual([19]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 19, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("amount")).toEqual([]);
    expect(refs("State")).toEqual([]);
  });

  test("变体：mod 声明/type 别名/元组与单元结构体/泛型/关联类型/同行 module", () => {
    const f = parseFileSymbols("src/lib.cairo", [
      "pub mod helper;",
      "pub type Amount = u256;",
      "struct Pair(u256, felt252);",
      "struct Marker;",
      "pub trait Store {",
      "    type Value;",
      "    fn get(self: @u256) -> u256;",
      "}",
      "#[generate_trait]",
      "pub impl WidgetImpl of WidgetTrait {",
      "    fn render(self: @u256) -> u256 { assist2() }",
      "}",
      "pub fn id<T, +Drop<T>>(x: T) -> T { x }",
      "pub mod inner { pub fn assist2() -> u256 { 1 } }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("helper")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Amount")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("Pair")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Marker")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Store")).toMatchObject({ kind: "interface", exported: true });
    expect(byName.get("Value")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("get")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("WidgetImpl")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("render")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("id")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("inner")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("assist2")).toMatchObject({ kind: "function", exported: true });
    expect(f.refs.filter((r) => r.name === "assist2")).toEqual([
      expect.objectContaining({ call: true, enclosing: "render" }),
    ]);
  });

  test("合约模块：storage/event/constructor/abi impl", () => {
    const f = parseFileSymbols("src/vault.cairo", [
      "#[starknet::interface]",
      "pub trait IVault<T> {",
      "    fn balance(self: @T) -> u256;",
      "}",
      "#[starknet::contract]",
      "mod Vault {",
      "    #[storage]",
      "    struct Storage { amount: u256 }",
      "    #[event]",
      "    #[derive(Drop, starknet::Event)]",
      "    enum Event { Deposited: Deposited }",
      "    #[derive(Drop, starknet::Event)]",
      "    struct Deposited { amount: u256 }",
      "    #[constructor]",
      "    fn constructor(ref self: ContractState, amount: u256) {",
      "        self.amount.write(amount);",
      "    }",
      "    #[abi(embed_v0)]",
      "    impl VaultImpl of super::IVault<ContractState> {",
      "        fn balance(self: @ContractState) -> u256 { self.amount.read() }",
      "    }",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("IVault")).toMatchObject({ kind: "interface", exported: true });
    expect(byName.get("Vault")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Storage")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Event")).toMatchObject({ kind: "enum", exported: false });
    expect(byName.get("Deposited")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("constructor")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("VaultImpl")).toMatchObject({ kind: "class", exported: false });
    // 属性里的 starknet::Event 不算 Event 引用，变体类型同行不计。
    expect(f.refs.filter((r) => r.name === "Event")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "IVault").map((r) => r.line))
      .toEqual([19]);
    expect(f.defs.map((d) => d.name)).not.toContain("amount");
  });

  test("多行 use/struct/trait/fn 签名", () => {
    const f = parseFileSymbols("src/vault.cairo", [
      "pub mod vault {", // 1
      "    use core::{", // 2
      "        array::ArrayTrait,", // 3
      "        option::OptionTrait,", // 4
      "    };", // 5
      "    pub struct Widget {", // 6
      "        pub amount: u256,", // 7
      "        owner: felt252,", // 8
      "    }", // 9
      "    pub trait VaultTrait {", // 10
      "        fn deposit(", // 11
      "            ref self: Widget,", // 12
      "            amount: u256,", // 13
      "        );", // 14
      "    }", // 15
      "    pub fn deposit_all(", // 16
      "        amount: u256,", // 17
      "    ) -> u256 {", // 18
      "        assist(amount)", // 19
      "    }", // 20
      "    fn assist(amount: u256) -> u256 { amount }", // 21
      "}", // 22
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class", line: 6 });
    expect(byName.get("deposit")).toMatchObject({ kind: "method", line: 11 });
    expect(byName.get("deposit_all")).toMatchObject({ kind: "function", line: 16 });
    expect(f.imports).toHaveLength(1);
    expect(f.imports[0]).toMatchObject({
      specifier: "core::{array::ArrayTrait, option::OptionTrait}",
      names: [
        { imported: "ArrayTrait", local: "ArrayTrait" },
        { imported: "OptionTrait", local: "OptionTrait" },
      ],
    });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 19, call: true, enclosing: "deposit_all" }),
    ]);
    expect(f.refs.filter((r) => r.name === "Widget").map((r) => r.line))
      .toEqual([12]);
    expect(f.defs.map((d) => d.name)).not.toContain("amount");
  });

  test("注释/短字符串/ByteArray 不误报", () => {
    const f = parseFileSymbols("src/vault.cairo", [
      "pub mod vault {",
      "    pub const LIMIT: u256 = 3;",
      "    fn assist(x: u256) -> u256 { x }",
      "    fn run() -> u256 {",
      "        // assist LIMIT",
      "        /* assist LIMIT */",
      "        let label: felt252 = 'assist LIMIT';",
      '        let text: ByteArray = "assist LIMIT";',
      "        assist(LIMIT)",
      "    }",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([9]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([9]);
  });

  test("导入变体：as _ 与通配不登记、注释里的 use 不算", () => {
    const f = parseFileSymbols("src/vault.cairo", [
      "pub mod vault {",
      "    use core::array::ArrayTrait as _;",
      "    // use fake::thing;",
      "    use core::option::*;",
      "    use super::helper::assist;",
      "}",
    ].join("\n"));
    expect(f.imports).toHaveLength(3);
    expect(f.imports[0]).toMatchObject({
      specifier: "core::array::ArrayTrait as _", names: [],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "core::option::*", names: [],
    });
    expect(f.imports[2]).toMatchObject({
      specifier: "super::helper::assist",
      names: [{ imported: "assist", local: "assist" }],
    });
  });

  test("同名按 module 区分，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/vault.cairo", [
      "pub mod vault {",
      "    use super::helper;",
      "    pub fn assist(x: u256) -> u256 { x }",
      "    pub fn assist(x: u256, y: u256) -> u256 { x + y }",
      "    pub fn render() -> u256 { assist(1) }",
      "}",
      "pub mod other {",
      "    pub fn assist(x: u256) -> u256 { x }",
      "}",
    ].join("\n"));
    graph.upsertFile("src/helper.cairo",
      "pub mod helper { pub fn assist(x: u256) -> u256 { x } }");
    // vault 内重载只登记首个，other/helper 同名各登记。
    expect(graph.definitionsOf("assist")).toHaveLength(3);
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(3);
    expect(restored.importsOf("src/vault.cairo")
      .find((i) => i.specifier === "super::helper"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .cairo", async () => {
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-cairo-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "vault.cairo"), MAIN);
      writeFileSync(join(dir, "Extra.cairo"),
        "pub mod extra { pub fn assist2() -> u256 { 1 } }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.cairo");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
