// 第 424 批守卫：代码图谱跨语言第四十五步 Yul（本地假仓库）。
// 覆盖：object/function/data 定义与导出、datasize/dataoffset
// 字符串名引用、注释/字符串不误报、let/参数引用口径、多行
// 签名、inspect code 收 .yul、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  'object "Token" {', // 1
  "  code {", // 2
  '    datacopy(0, dataoffset("Runtime"), datasize("Runtime"))', // 3
  '    return(0, datasize("Runtime"))', // 4
  "    function helper(x) -> y { y := add(x, 1) }", // 5
  "    let v := helper(2)", // 6
  "  }", // 7
  '  object "Runtime" {', // 8
  "    code {", // 9
  "      function helper(x) -> y { y := mul(x, 2) }", // 10
  "      let w := helper(3)", // 11
  "    }", // 12
  '    data "meta" hex"abcd"', // 13
  "  }", // 14
  "}", // 15
].join("\n");

describe("第424批 code graph Yul", () => {
  test("object/function/data 定义与导出，同名按 object 区分", () => {
    const f = parseFileSymbols("src/token.yul", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("class:Token:1")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:helper:5")).toMatchObject({ exported: false });
    expect(byNameKind.get("class:Runtime:8")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:helper:10")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:meta:13")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("v");
    expect(names).not.toContain("x");
    expect(names).not.toContain("y");
    expect(f.imports).toEqual([]);
  });

  test("引用：函数调用与 datasize/dataoffset 字符串名计", () => {
    const f = parseFileSymbols("src/token.yul", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("Runtime").map((r) => r.line)).toEqual([3, 3, 4]);
    expect(refs("Runtime")[0]).toMatchObject({ call: false, enclosing: "Token" });
    expect(refs("helper")).toEqual([
      expect.objectContaining({ line: 6, call: true }),
      expect.objectContaining({ line: 11, call: true }),
    ]);
    expect(refs("meta")).toEqual([]);
  });

  test("变体：无 object 裸 code、同名只登记首个", () => {
    const f = parseFileSymbols("src/lib.yul", [
      "function compute() -> r { r := 1 }",
      "function compute() -> r { r := 2 }",
      "let a := compute()",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "compute")).toHaveLength(1);
    expect(f.defs[0]).toMatchObject({ kind: "function", line: 1, exported: false });
    expect(f.refs.filter((r) => r.name === "compute")).toEqual([
      expect.objectContaining({ line: 3, call: true }),
    ]);
  });

  test("多行签名：行号记签名首行、参数不算引用", () => {
    const f = parseFileSymbols("src/main.yul", [
      'object "Vault" {', // 1
      "  code {", // 2
      "    function check(", // 3
      "      Vault", // 4
      "    ) -> ok {", // 5
      "      ok := gt(Vault, 0)", // 6
      "    }", // 7
      "  }", // 8
      "}", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("check")).toMatchObject({ line: 3, exported: false });
    expect(f.refs.filter((r) => r.name === "Vault").map((r) => r.line))
      .toEqual([6]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/main.yul", [
      'object "Box" {',
      "  code {",
      "    function run() {",
      "      // run Box",
      "      /* run */",
      '      let s := "run"',
      '      let h := hex"abcd"',
      "      run()",
      "    }",
      "  }",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "run").map((r) => r.line))
      .toEqual([8]);
    expect(f.refs.filter((r) => r.name === "Box")).toEqual([]);
  });

  test("控制流与内建不计引用，let 同名不算", () => {
    const f = parseFileSymbols("src/main.yul", [
      'object "Loop" {',
      "  code {",
      "    function tick(n) -> r {",
      "      for { let i := 0 } lt(i, n) { i := add(i, 1) } {",
      "        if gt(i, 2) { continue }",
      "        switch i case 0 { r := 1 } default { r := 2 }",
      "      }",
      "    }",
      "    let out := tick(3)",
      "  }",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "tick")).toEqual([
      expect.objectContaining({ line: 9, call: true }),
    ]);
  });

  test("同行 object 体定义照登记", () => {
    const f = parseFileSymbols("src/main.yul", [
      'object "A" { code { function inner() -> r { r := inner2() }',
      "  function inner2() -> r { r := 1 } } }",
    ].join("\n"));
    const names = f.defs.map((d) => `${d.kind}:${d.name}`);
    expect(names).toContain("class:A");
    expect(names).toContain("function:inner");
    expect(names).toContain("function:inner2");
    expect(f.refs.filter((r) => r.name === "inner2")).toEqual([
      expect.objectContaining({ line: 1, call: true, enclosing: "inner" }),
    ]);
  });

  test("data 名经 datasize 引用", () => {
    const f = parseFileSymbols("src/main.yul", [
      'object "A" {',
      "  code {",
      '    let n := datasize("blob")',
      "  }",
      '  data "blob" hex"00ff"',
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "blob")).toEqual([
      expect.objectContaining({ line: 3, call: false, enclosing: "A" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.yul", [
      'object "A" { code {',
      "  function helper() -> r { r := 1 }",
      "  function main() { let v := helper() }",
      "} }",
    ].join("\n"));
    expect(graph.definitionsOf("helper")).toHaveLength(1);
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("main");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .yul", async () => {
    expect(() => parseFileSymbols("a.wasm", "module A; endmodule"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "module A; endmodule"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch424-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "token.yul"), MAIN);
      writeFileSync(join(dir, "Extra.yul"),
        'object "Extra" { code { function assist2() -> r { r := 1 } } }');
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
