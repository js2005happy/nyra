// 第 422 批守卫：代码图谱跨语言第四十四步 Huff（本地假仓库）。
// 覆盖：macro/fn/constant/table/jumptable/function/event/error
// 定义、MAIN/CONSTRUCTOR 与 ABI 导出、#include 导入边、
// 注释/字符串不误报、标签/操作码引用口径、多行签名、
// inspect code 收 .huff、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '#include "./helper.huff"', // 1
  '#include "@openzeppelin/token.huff"', // 2
  "#define function transfer(address to, uint256 amount) nonpayable returns ()", // 3
  "#define event Transfer(address indexed from, address indexed to, uint256 value)", // 4
  "#define error Unauthorized()", // 5
  "#define constant OWNER_SLOT = FREE_STORAGE_POINTER()", // 6
  "#define table JUMP_TABLE { 0x01 0x02 }", // 7
  "#define macro HELPER(x) = takes(1) returns(1) { <x> [OWNER_SLOT] sload }", // 8
  "#define macro MAIN() = takes(0) returns(0) {", // 9
  "    __FUNC_SIG(transfer) calldataload", // 10
  "    HELPER(0x00)", // 11
  "    loop:", // 12
  "        0x01 add", // 13
  "        loop jump", // 14
  "    stop", // 15
  "}", // 16
  "// HELPER OWNER_SLOT", // 17
  '#define macro NOTE() = takes(0) returns(0) { "HELPER" }', // 18
].join("\n");

describe("第422批 code graph Huff", () => {
  test("macro/constant/table/ABI 定义与导出", () => {
    const f = parseFileSymbols("src/main.huff", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("function:transfer:3")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Transfer:4")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Unauthorized:5")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:OWNER_SLOT:6")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:JUMP_TABLE:7")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:HELPER:8")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:MAIN:9")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:NOTE:18")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("loop");
    expect(names).not.toContain("to");
    expect(names).not.toContain("amount");
  });

  test("导入边：相对 include 解析候选、remapping 不猜本地文件", () => {
    const f = parseFileSymbols("src/main.huff", MAIN);
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "./helper.huff", resolvedFile: "src/helper.huff",
      external: false, names: [],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "@openzeppelin/token.huff",
      resolvedFile: null, external: true, names: [],
    });
  });

  test("引用：宏调用/常量/内建参数计，标签/操作码不计", () => {
    const f = parseFileSymbols("src/main.huff", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("OWNER_SLOT")).toEqual([
      expect.objectContaining({ line: 8, call: false, enclosing: "HELPER" }),
    ]);
    expect(refs("transfer")).toEqual([
      expect.objectContaining({ line: 10, call: false, enclosing: "MAIN" }),
    ]);
    expect(refs("HELPER")).toEqual([
      expect.objectContaining({ line: 11, call: true, enclosing: "MAIN" }),
    ]);
    expect(refs("loop")).toEqual([]);
  });

  test("变体：fn/CONSTRUCTOR/jumptable/同名只登记首个", () => {
    const f = parseFileSymbols("src/lib.huff", [
      "#define fn COMPUTE() = takes(0) returns(1) { 0x01 }",
      "#define macro CONSTRUCTOR() = takes(0) returns(0) { COMPUTE() }",
      "#define jumptable DISPATCH { first second }",
      "#define jumptable__packed PACKED { first }",
      "#define macro COMPUTE() = takes(0) returns(1) { 0x02 }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("COMPUTE")).toMatchObject({
      kind: "function", line: 1, exported: false,
    });
    expect(byName.get("CONSTRUCTOR")).toMatchObject({ exported: true });
    expect(byName.get("DISPATCH")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("PACKED")).toMatchObject({ kind: "const", exported: false });
    expect(f.defs.filter((d) => d.name === "COMPUTE")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "COMPUTE")).toEqual([
      expect.objectContaining({ line: 2, call: true, enclosing: "CONSTRUCTOR" }),
    ]);
  });

  test("多行签名：macro 跨行，行号记签名首行、实参不算引用", () => {
    const f = parseFileSymbols("src/main.huff", [
      "#define constant LIMIT = 0x03", // 1
      "#define macro CHECK(", // 2
      "    LIMIT", // 3
      ") = takes(1) returns(0) {", // 4
      "    [LIMIT] gt", // 5
      "}", // 6
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("CHECK")).toMatchObject({ line: 2, exported: false });
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([5]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/main.huff", [
      "#define constant LIMIT = 0x03",
      "#define macro RUN() = takes(0) returns(0) {",
      "    // LIMIT",
      "    /* LIMIT */",
      '    "LIMIT"',
      "    [LIMIT] pop",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([6]);
  });

  test("导入变体：../ 相对、裸路径 external、注释里的 include 不算", () => {
    const f = parseFileSymbols("src/deep/main.huff", [
      '#include "../shared.huff"',
      '#include "utils/Math.huff"',
      '// #include "./ghost.huff"',
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "../shared.huff", resolvedFile: "src/shared.huff",
      external: false,
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "utils/Math.huff", resolvedFile: null, external: true,
    });
  });

  test("同行宏体调用照计", () => {
    const f = parseFileSymbols("src/main.huff", [
      "#define macro INNER() = takes(0) returns(1) { 0x01 }",
      "#define macro OUTER() = takes(0) returns(1) { INNER() }",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "INNER")).toEqual([
      expect.objectContaining({ line: 2, call: true, enclosing: "OUTER" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.huff", [
      "#define macro HELPER() = takes(0) returns(1) { 0x01 }",
      "#define macro MAIN() = takes(0) returns(0) { HELPER() pop }",
    ].join("\n"));
    expect(graph.definitionsOf("HELPER")).toHaveLength(1);
    const callers = graph.callersOf("HELPER").map((c) => c.enclosing);
    expect(callers).toContain("MAIN");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("HELPER")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .huff", async () => {
    expect(() => parseFileSymbols("a.wasm", "object \"A\" {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "object \"A\" {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch422-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.huff"), MAIN);
      writeFileSync(join(dir, "Extra.huff"),
        "#define macro ASSIST2() = takes(0) returns(1) { 0x01 }");
      const out = await inspectCode(dir, "ASSIST2");
      expect(out).toContain("ASSIST2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
