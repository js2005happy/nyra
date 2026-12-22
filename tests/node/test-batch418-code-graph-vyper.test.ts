// 第 418 批守卫：代码图谱跨语言第四十二步 Vyper（本地假仓库）。
// 覆盖：def/struct/event/interface/enum/flag/constant 定义、装饰器
// 导出判定、from/import 导入边、注释/字符串不误报、字段/成员引用
// 口径、多行签名、inspect code 收 .vy、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "from . import helper", // 1
  "from .helper import assist as help", // 2
  "from vyper.interfaces import ERC20", // 3
  "LIMIT: constant(uint256) = 3", // 4
  "balances: HashMap[address, uint256]", // 5
  "struct Vault:", // 6
  "    amount: uint256", // 7
  "    owner: address", // 8
  "event Transfer:", // 9
  "    sender: indexed(address)", // 10
  "    value: uint256", // 11
  "interface Token:", // 12
  "    def transfer(to: address, amount: uint256) -> bool: nonpayable", // 13
  "    def balanceOf(owner: address) -> uint256: view", // 14
  "enum Color:", // 15
  "    RED", // 16
  "    BLUE", // 17
  "@deploy", // 18
  "def __init__():", // 19
  "    self.balances[msg.sender] = LIMIT", // 20
  "@external", // 21
  "def deposit(amount: uint256):", // 22
  "    v: Vault = Vault(amount=amount, owner=msg.sender)", // 23
  "    self.balances[msg.sender] += help(amount)", // 24
  "    log Transfer(msg.sender, amount)", // 25
  "@internal", // 26
  "def _calc(x: uint256) -> uint256:", // 27
  "    return x + LIMIT", // 28
  "@external", // 29
  "@view", // 30
  "def total() -> uint256:", // 31
  "    return self._calc(LIMIT)", // 32
  "# def ghost():", // 33
  'NOTE: constant(String[16]) = "def phantom():"', // 34
].join("\n");

describe("第418批 code graph Vyper", () => {
  test("def/struct/event/interface/enum/constant 定义与导出", () => {
    const f = parseFileSymbols("src/main.vy", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("const:LIMIT:4")).toMatchObject({ exported: false });
    expect(byNameKind.get("class:Vault:6")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Transfer:9")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Token:12")).toMatchObject({ exported: true });
    // interface 方法全导出（ABI 入口）。
    expect(byNameKind.get("method:transfer:13")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:balanceOf:14")).toMatchObject({ exported: true });
    expect(byNameKind.get("enum:Color:15")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:__init__:19")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:deposit:22")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:_calc:27")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:total:31")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:NOTE:34")).toMatchObject({ exported: false });
    // 字段、成员、状态变量、参数、注释/字符串内不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("owner");
    expect(names).not.toContain("RED");
    expect(names).not.toContain("balances");
    expect(names).not.toContain("ghost");
    expect(names).not.toContain("phantom");
  });

  test("导入边：相对解析候选 .vy、裸模块不猜", () => {
    const f = parseFileSymbols("src/main.vy", MAIN);
    expect(f.imports).toHaveLength(3);
    expect(f.imports[0]).toMatchObject({
      specifier: ".", resolvedFile: "src/helper.vy", external: false,
      names: [{ imported: "helper", local: "helper" }],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: ".helper", resolvedFile: "src/helper.vy", external: false,
      names: [{ imported: "assist", local: "help" }],
    });
    expect(f.imports[2]).toMatchObject({
      specifier: "vyper.interfaces", resolvedFile: null, external: true,
      names: [{ imported: "ERC20", local: "ERC20" }],
    });
  });

  test("引用：字段标签/成员不计，类型/裸调用/self 方法计", () => {
    const f = parseFileSymbols("src/main.vy", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([20, 28, 32]);
    expect(refs("Vault").map((r) => r.line)).toEqual([23, 23]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 24, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("Transfer")).toEqual([
      expect.objectContaining({ line: 25, call: true }),
    ]);
    expect(refs("_calc")).toEqual([
      expect.objectContaining({ line: 32, call: true, enclosing: "total" }),
    ]);
    expect(refs("amount")).toEqual([]);
    expect(refs("owner")).toEqual([]);
    expect(refs("balances")).toEqual([]);
  });

  test("变体：flag/immutable 不登记、无装饰器 def 不导出、payable", () => {
    const f = parseFileSymbols("src/lib.vy", [
      "flag Roles:",
      "    ADMIN",
      "    USER",
      "owner: immutable(address)",
      "def plain() -> uint256:",
      "    return 1",
      "@external",
      "@payable",
      "def fund():",
      "    pass",
      "@internal",
      "@pure",
      "def _double(x: uint256) -> uint256:",
      "    return x * 2",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("enum:Roles")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:plain")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:fund")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:_double")).toMatchObject({ exported: false });
    expect(f.defs.map((d) => d.name)).not.toContain("ADMIN");
    expect(f.defs.map((d) => d.name)).not.toContain("owner");
  });

  test("多行签名：def 跨行，行号记签名首行、参数不算引用", () => {
    const f = parseFileSymbols("src/main.vy", [
      "struct Vault:", // 1
      "    amount: uint256", // 2
      "@external", // 3
      "def deposit(", // 4
      "    amount: uint256,", // 5
      "    vault: Vault,", // 6
      "):", // 7
      "    self._store(amount)", // 8
      "@internal", // 9
      "def _store(amount: uint256):", // 10
      "    pass", // 11
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("deposit")).toMatchObject({
      kind: "function", line: 4, exported: true,
    });
    expect(byName.get("_store")).toMatchObject({ line: 10, exported: false });
    // 参数类型 Vault 照计引用，参数名 amount 不计。
    expect(f.refs.filter((r) => r.name === "Vault").map((r) => r.line))
      .toEqual([6]);
    expect(f.refs.filter((r) => r.name === "amount")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "_store")).toEqual([
      expect.objectContaining({ line: 8, call: true, enclosing: "deposit" }),
    ]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/main.vy", [
      "LIMIT: constant(uint256) = 3",
      "@internal",
      "def _calc(x: uint256) -> uint256:",
      "    return x",
      "@external",
      "def run() -> uint256:",
      "    # _calc LIMIT",
      '    label: String[16] = "_calc LIMIT"',
      "    return self._calc(LIMIT)",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "_calc").map((r) => r.line))
      .toEqual([9]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([9]);
  });

  test("导入变体：跨行清单、父级相对、注释里的 import 不算", () => {
    const f = parseFileSymbols("src/pkg/main.vy", [
      "from .helper import (",
      "    assist,",
      "    deep as deeper,",
      ")",
      "# from .fake import ghost",
      "from ..shared import run",
      "import os",
    ].join("\n"));
    expect(f.imports).toHaveLength(3);
    expect(f.imports[0]).toMatchObject({
      line: 1, specifier: ".helper",
      resolvedFile: "src/pkg/helper.vy", external: false,
      names: [
        { imported: "assist", local: "assist" },
        { imported: "deep", local: "deeper" },
      ],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "..shared", resolvedFile: "src/shared.vy",
      names: [{ imported: "run", local: "run" }],
    });
    expect(f.imports[2]).toMatchObject({
      specifier: "os", external: true, resolvedFile: null,
      names: [{ imported: "os", local: "os" }],
    });
  });

  test("exports/initializes 顶层声明：模块名照计引用", () => {
    const f = parseFileSymbols("src/main.vy", [
      "from . import helper",
      "initializes: helper",
      "exports: helper.__interface__",
      "@external",
      "def run():",
      "    helper.assist()",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper").map((r) => r.line))
      .toEqual([2, 3, 6]);
  });

  test("同名按 interface 区分，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.vy", [
      "interface TokenA:",
      "    def transfer(to: address) -> bool: nonpayable",
      "interface TokenB:",
      "    def transfer(to: address) -> bool: nonpayable",
      "@external",
      "def transfer(to: address) -> bool:",
      "    return True",
      "@external",
      "def run(to: address) -> bool:",
      "    return self.transfer(to)",
    ].join("\n"));
    // 两个 interface 的 transfer 与顶层 transfer 各登记。
    expect(graph.definitionsOf("transfer")).toHaveLength(3);
    const callers = graph.callersOf("transfer").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("transfer")).toHaveLength(3);
  });

  test("拒绝其余扩展名，inspect code 收 .vy", async () => {
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch418-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.vy"), MAIN);
      writeFileSync(join(dir, "Extra.vy"),
        "@external\ndef assist2() -> uint256:\n    return 1");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.vy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
