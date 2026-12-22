// 第 408 批守卫：代码图谱跨语言第三十七步 Solidity（本地假仓库）。
// 覆盖：contract/interface/library/struct/enum/type/error/event/
// function/modifier/状态变量定义、public/external 导出判定、
// import 相对解析与裸路径不猜、注释/字符串/assembly 不误报、
// 成员/标签引用口径、多行签名、inspect code 收 .sol、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "// SPDX-License-Identifier: MIT", // 1
  "pragma solidity ^0.8.20;", // 2
  'import "./Helper.sol";', // 3
  'import * as Lib from "./Lib.sol";', // 4
  'import {Widget, assist as help} from "@openzeppelin/contracts/Widget.sol";', // 5
  "uint256 constant LIMIT = 3;", // 6
  "type Price is uint256;", // 7
  "error TooBig(uint256 amount);", // 8
  "interface IWidget { function render() external returns (uint256); }", // 9
  "contract Base { function assist(uint256 x) public pure returns (uint256) { return x + LIMIT; } }", // 10
  "contract Vault is Base {", // 11
  "    using Lib for uint256;", // 12
  "    uint256 public total;", // 13
  "    mapping(address => uint256) public balances;", // 14
  "    address private owner;", // 15
  "    struct Item { uint256 amount; address owner; }", // 16
  "    enum State { Idle, Active }", // 17
  "    event Changed(address indexed from, uint256 amount);", // 18
  "    modifier onlyOwner() { _; }", // 19
  "    constructor() { owner = msg.sender; }", // 20
  "    function deposit(uint256 amount) public onlyOwner {", // 21
  "        total += assist(amount);", // 22
  "        balances[msg.sender] += amount;", // 23
  "        emit Changed(msg.sender, amount);", // 24
  "        if (amount > LIMIT) revert TooBig(amount);", // 25
  "    }", // 26
  "    function run(Widget w) public returns (uint256) {", // 27
  "        Item memory item = Item({amount: total, owner: msg.sender});", // 28
  "        return w.render() + this.deposit2() + Lib.assist(total) + help(item.amount);", // 29
  "    }", // 30
  "    function deposit2() public pure returns (uint256) { return 1; }", // 31
  "}", // 32
].join("\n");

describe("第408批 code graph Solidity", () => {
  test("contract/interface/struct/enum/函数/状态变量定义与导出", () => {
    const f = parseFileSymbols("src/Vault.sol", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("type:Price")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:TooBig")).toMatchObject({ exported: true, line: 8 });
    expect(byNameKind.get("interface:IWidget")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("class:Base")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("method:assist")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("class:Vault")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("const:total")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("const:balances")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("const:owner")).toMatchObject({ exported: false, line: 15 });
    expect(byNameKind.get("class:Item")).toMatchObject({ exported: true, line: 16 });
    expect(byNameKind.get("enum:State")).toMatchObject({ exported: true, line: 17 });
    expect(byNameKind.get("method:Changed")).toMatchObject({ exported: true, line: 18 });
    expect(byNameKind.get("method:onlyOwner")).toMatchObject({ exported: false, line: 19 });
    expect(byNameKind.get("method:deposit")).toMatchObject({ exported: true, line: 21 });
    // 结构体字段、枚举成员、局部变量、参数不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("Idle");
    expect(names).not.toContain("Active");
    expect(names).not.toContain("item");
    expect(names).not.toContain("constructor");
  });

  test("导入边：相对解析、星号/命名别名、裸路径不猜", () => {
    const f = parseFileSymbols("src/Vault.sol", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("./Helper.sol")).toMatchObject({
      external: false, resolvedFile: "src/Helper.sol", names: [],
    });
    expect(bySpec.get("./Lib.sol")).toMatchObject({
      external: false, resolvedFile: "src/Lib.sol",
      names: [{ imported: "Lib", local: "Lib" }],
    });
    expect(bySpec.get("@openzeppelin/contracts/Widget.sol")).toMatchObject({
      external: true, resolvedFile: null,
      names: [
        { imported: "Widget", local: "Widget" },
        { imported: "assist", local: "help" },
      ],
    });
  });

  test("引用：成员/标签不计，this/限定段/裸调用计", () => {
    const f = parseFileSymbols("src/Vault.sol", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // w.render() 与 Lib.assist() 成员名不计，限定段 Lib 计。
    expect(refs("render")).toEqual([]);
    expect(refs("Lib").map((r) => r.line)).toEqual([12, 29]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 22, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("deposit2")).toEqual([
      expect.objectContaining({ line: 29, call: true, enclosing: "run" }),
    ]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 29, call: true, enclosing: "run" }),
    ]);
    // 结构体初始化标签 amount:/owner: 不计，owner 只计构造器赋值处。
    expect(refs("owner").map((r) => r.line)).toEqual([20]);
    expect(refs("balances").map((r) => r.line)).toEqual([23]);
    expect(refs("Changed")).toEqual([
      expect.objectContaining({ line: 24, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("TooBig")).toEqual([
      expect.objectContaining({ line: 25, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("Base").map((r) => r.line)).toEqual([11]);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([10, 25]);
  });

  test("变体：abstract/library/文件级函数/多行签名与导入", () => {
    const f = parseFileSymbols("src/Vault.sol", [
      "pragma solidity ^0.8.20;",
      'import "./Old.sol" as Old;',
      "import {",
      "  Alpha,",
      "  Beta as B",
      '} from "./AB.sol";',
      "function assist(uint256 x) pure returns (uint256) { return x; }",
      "library MathLib { function add(uint256 a, uint256 b) internal pure returns (uint256) { return a + b; } }",
      "abstract contract Shape { function area() public virtual returns (uint256); }",
      "contract Vault is",
      "    Shape",
      "{",
      "  uint256 public immutable cap;",
      "  function deposit(",
      "      uint256 amount,",
      "      address to",
      "  ) public {",
      "      cap2(amount, to);",
      "  }",
      "  function cap2(uint256 a, address b) internal {}",
      "  event Changed(",
      "      address indexed from,",
      "      uint256 amount",
      "  );",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("assist")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("MathLib")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("add")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("Shape")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("area")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("cap")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("deposit")).toMatchObject({ kind: "method", exported: true, line: 14 });
    expect(byName.get("Changed")).toMatchObject({ kind: "method", exported: true, line: 21 });
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("./Old.sol")).toMatchObject({
      external: false, resolvedFile: "src/Old.sol",
      names: [{ imported: "Old", local: "Old" }],
    });
    expect(bySpec.get("./AB.sol")).toMatchObject({
      names: [
        { imported: "Alpha", local: "Alpha" },
        { imported: "Beta", local: "B" },
      ],
    });
    expect(f.refs.filter((r) => r.name === "Shape").map((r) => r.line))
      .toEqual([11]);
  });

  test("注释/字符串/assembly 不误报", () => {
    const f = parseFileSymbols("src/A.sol", [
      "contract A {", // 1
      "    uint256 public limit;", // 2
      "    function assist(uint256 x) public pure returns (uint256) { return x; }", // 3
      "    function run() public returns (uint256) { return assist(limit); }", // 4
      "    // assist limit", // 5
      "    /* assist limit */", // 6
      '    string public label = "assist limit";', // 7
      "    function raw() public {", // 8
      "        assembly {", // 9
      "            let x := add(assist, limit)", // 10
      "        }", // 11
      "    }", // 12
      "}", // 13
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([4]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([4]);
  });

  test("导入变体：裸路径 external、注释里的 import 不算", () => {
    const f = parseFileSymbols("src/A.sol", [
      'import "hardhat/console.sol";',
      '// import "./Fake.sol";',
      'import "../Shared.sol";',
      "contract A {}",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "hardhat/console.sol", external: true, resolvedFile: null,
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "../Shared.sol", external: false, resolvedFile: "Shared.sol",
    });
  });

  test("modifier/constructor/receive/fallback 与 internal/private", () => {
    const f = parseFileSymbols("src/A.sol", [
      "contract A {",
      "    function hidden() internal pure returns (uint256) { return 1; }",
      "    function secret() private pure returns (uint256) { return 2; }",
      "    function shown() external pure returns (uint256) { return 3; }",
      "    receive() external payable {}",
      "    fallback() external payable {}",
      "    function run() public pure returns (uint256) { return hidden(); }",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("hidden")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("secret")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("shown")).toMatchObject({ kind: "method", exported: true });
    expect(byName.has("receive")).toBe(false);
    expect(byName.has("fallback")).toBe(false);
    expect(f.refs.filter((r) => r.name === "hidden")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test("同名只登记首个（重载不逐个登记）", () => {
    const f = parseFileSymbols("src/A.sol", [
      "contract A {",
      "    function assist(uint256 x) public pure returns (uint256) { return x; }",
      "    function assist(uint256 x, uint256 y) public pure returns (uint256) { return x + y; }",
      "    function run() public pure returns (uint256) { return assist(1); }",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Vault.sol", [
      'import "./Helper.sol";',
      "contract Vault {",
      "    function assist(uint256 x) public pure returns (uint256) { return x; }",
      "    function render() public pure returns (uint256) { return assist(1); }",
      "}",
    ].join("\n"));
    graph.upsertFile("src/Helper.sol",
      "contract Helper { function assist(uint256 x) public pure returns (uint256) { return x; } }");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    expect(restored.importsOf("src/Vault.sol")
      .find((i) => i.specifier === "./Helper.sol"))
      .toMatchObject({ external: false, resolvedFile: "src/Helper.sol", inIndex: "src/Helper.sol" });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .sol", async () => {
    expect(() => parseFileSymbols("a.wasm", "module a {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "module a {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-solidity-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "Vault.sol"), MAIN);
      writeFileSync(join(dir, "Extra.sol"),
        "contract Extra { function assist2() public pure returns (uint256) { return 1; } }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.sol");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
