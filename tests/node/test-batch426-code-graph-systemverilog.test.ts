// 第 426 批守卫：代码图谱跨语言第四十六步 SystemVerilog
// （本地假仓库）。覆盖：module/package/class/interface/
// function/task/typedef/parameter/`define 定义与导出、
// import 与 `include 边、模块例化与 pkg::name 引用、
// 注释/字符串/基于字面量不误报、多行签名、inspect
// code 收 .sv、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "`define WIDTH 8", // 1
  "`define MAX(a, b) ((a) > (b) ? (a) : (b))", // 2
  "package pkg;", // 3
  "  parameter int DEPTH = 16;", // 4
  "  typedef enum logic [1:0] {IDLE, RUN, DONE} state_t;", // 5
  "  typedef struct packed { logic [7:0] data; } packet_t;", // 6
  "  function automatic int clamp(input int v);", // 7
  "    return `MAX(v, DEPTH);", // 8
  "  endfunction", // 9
  "endpackage", // 10
  "interface bus_if(input logic clk);", // 11
  "  logic [7:0] data;", // 12
  "  modport master(output data);", // 13
  "endinterface", // 14
  "class driver extends base_driver;", // 15
  "  constraint c_range { value inside {[0:10]}; }", // 16
  "  virtual function void run();", // 17
  "    int v = pkg::clamp(3);", // 18
  "  endfunction", // 19
  "  protected function void hide();", // 20
  "  endfunction", // 21
  "endclass", // 22
  "module submod #(parameter W = 8) (input logic clk);", // 23
  "endmodule", // 24
  "module top import pkg::*; (", // 25
  "  input logic clk, bus_if.master bus);", // 26
  "  localparam int LIMIT = pkg::DEPTH;", // 27
  "  pkg::state_t state;", // 28
  "  submod #(.W(`WIDTH)) u_sub (.clk(clk));", // 29
  "  always_ff @(posedge clk) begin : seq", // 30
  "    state <= pkg::RUN;", // 31
  "  end", // 32
  "endmodule", // 33
].join("\n");

describe("第426批 code graph SystemVerilog", () => {
  test("定义与导出：宏/package/class/module/typedef/parameter", () => {
    const f = parseFileSymbols("src/top.sv", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("const:WIDTH:1")).toMatchObject({ exported: true });
    expect(byKey.get("function:MAX:2")).toMatchObject({ exported: true });
    expect(byKey.get("class:pkg:3")).toMatchObject({ exported: true });
    expect(byKey.get("const:DEPTH:4")).toMatchObject({ exported: true });
    expect(byKey.get("enum:state_t:5")).toMatchObject({ exported: true });
    expect(byKey.get("class:packet_t:6")).toMatchObject({ exported: true });
    expect(byKey.get("function:clamp:7")).toMatchObject({ exported: true });
    expect(byKey.get("class:bus_if:11")).toMatchObject({ exported: true });
    expect(byKey.get("class:driver:15")).toMatchObject({ exported: true });
    expect(byKey.get("method:c_range:16")).toMatchObject({ exported: true });
    expect(byKey.get("method:run:17")).toMatchObject({ exported: true });
    expect(byKey.get("method:hide:20")).toMatchObject({ exported: false });
    expect(byKey.get("class:submod:23")).toMatchObject({ exported: true });
    expect(byKey.get("const:W:23")).toMatchObject({ exported: true });
    expect(byKey.get("class:top:25")).toMatchObject({ exported: true });
    expect(byKey.get("const:LIMIT:27")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("clk");
    expect(names).not.toContain("data");
    expect(names).not.toContain("IDLE");
    expect(names).not.toContain("u_sub");
    expect(names).not.toContain("seq");
  });

  test("引用：宏调用/pkg::name/例化计调用，端口名与标签不计", () => {
    const f = parseFileSymbols("src/top.sv", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("MAX")).toEqual([
      expect.objectContaining({ line: 8, call: true, enclosing: "clamp" }),
    ]);
    expect(refs("DEPTH").map((r) => r.line)).toEqual([8, 27]);
    expect(refs("clamp")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "run" }),
    ]);
    expect(refs("bus_if").map((r) => r.line)).toEqual([26]);
    expect(refs("state_t").map((r) => r.line)).toEqual([28]);
    expect(refs("submod")).toEqual([
      expect.objectContaining({ line: 29, call: true, enclosing: "top" }),
    ]);
    expect(refs("WIDTH").map((r) => r.line)).toEqual([29]);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "pkg", external: true, resolvedFile: null, names: [],
      }),
    ]);
  });

  test("import 清单跨行与 `include 相对路径", () => {
    const f = parseFileSymbols("src/top.sv", [
      '`include "./defs.svh"',
      "import alpha_pkg::helper,",
      "       beta_pkg::*;",
      "module top;",
      "  int v = helper(1);",
      "endmodule",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "./defs.svh", external: false,
        resolvedFile: "src/defs.svh", names: [],
      }),
      expect.objectContaining({
        specifier: "alpha_pkg", external: true, resolvedFile: null,
        names: [{ imported: "helper", local: "helper" }],
      }),
      expect.objectContaining({
        specifier: "beta_pkg", external: true, names: [],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 5, call: true }),
    ]);
  });

  test("多行签名与多行 typedef struct：行号记首行、字段不冒充", () => {
    const f = parseFileSymbols("src/main.sv", [
      "package p;", // 1
      "  typedef struct packed {", // 2
      "    logic [7:0] payload;", // 3
      "    logic valid;", // 4
      "  } frame_t;", // 5
      "  function automatic int scale(", // 6
      "    input int frame_t,", // 7
      "    input int factor", // 8
      "  );", // 9
      "    return frame_t * factor;", // 10
      "  endfunction", // 11
      "endpackage", // 12
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("frame_t")).toMatchObject({ kind: "class", line: 2 });
    expect(byName.get("scale")).toMatchObject({ kind: "function", line: 6 });
    expect(f.defs.map((d) => d.name)).not.toContain("payload");
    expect(f.refs.filter((r) => r.name === "frame_t").map((r) => r.line))
      .toEqual([10]);
  });

  test("注释/字符串/基于字面量不误报", () => {
    const f = parseFileSymbols("src/main.sv", [
      "module top;",
      "  function automatic int helper();",
      "    return 1;",
      "  endfunction",
      "  initial begin",
      "    // helper top",
      "    /* helper */",
      '    string s = "helper";',
      "    logic [7:0] b = 8'hFF;",
      "    int v = helper();",
      "  end",
      "endmodule",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper").map((r) => r.line))
      .toEqual([10]);
    expect(f.refs.filter((r) => r.name === "top")).toEqual([]);
  });

  test("interface class 纯虚方法与 extern 原型不吞后续定义", () => {
    const f = parseFileSymbols("src/main.sv", [
      "interface class shape;",
      "  pure virtual function real area();",
      "endclass",
      "class circle implements shape;",
      "  extern function real area();",
      "  function real perimeter();",
      "    return 0.0;",
      "  endfunction",
      "endclass",
      "module top;",
      "endmodule",
    ].join("\n"));
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:shape:1")).toMatchObject({ exported: true });
    expect(byKey.get("method:area:2")).toMatchObject({ exported: true });
    expect(byKey.get("class:circle:4")).toMatchObject({ exported: true });
    expect(byKey.get("method:area:5")).toMatchObject({ exported: true });
    expect(byKey.get("method:perimeter:6")).toMatchObject({ exported: true });
    expect(byKey.get("class:top:10")).toMatchObject({ exported: true });
  });

  test("同名按作用域区分、只登记首个", () => {
    const f = parseFileSymbols("src/main.sv", [
      "package a_pkg;",
      "  function automatic int helper(); return 1; endfunction",
      "  function automatic int helper(); return 2; endfunction",
      "endpackage",
      "package b_pkg;",
      "  function automatic int helper(); return 3; endfunction",
      "endpackage",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper").map((d) => d.line))
      .toEqual([2, 6]);
  });

  test("task 与 covergroup/property 登记", () => {
    const f = parseFileSymbols("src/main.sv", [
      "module top(input logic clk);",
      "  task automatic drive(input int n);",
      "    repeat (n) @(posedge clk);",
      "  endtask",
      "  covergroup cg @(posedge clk);",
      "  endgroup",
      "  property p_stable;",
      "    @(posedge clk) 1 |-> 1;",
      "  endproperty",
      "  initial drive(2);",
      "endmodule",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("drive")).toMatchObject({
      kind: "function", line: 2, exported: false,
    });
    expect(byName.get("cg")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("p_stable")).toMatchObject({
      kind: "function", exported: false,
    });
    expect(f.refs.filter((r) => r.name === "drive")).toEqual([
      expect.objectContaining({ line: 10, call: true }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.sv", [
      "package p;",
      "  function automatic int helper(); return 1; endfunction",
      "  function automatic int main_fn(); return helper(); endfunction",
      "endpackage",
    ].join("\n"));
    expect(graph.definitionsOf("helper")).toHaveLength(1);
    expect(graph.callersOf("helper").map((c) => c.enclosing))
      .toContain("main_fn");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .sv", async () => {
    expect(() => parseFileSymbols("a.wasm", "entity A is end entity;"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "entity A is end entity;"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch426-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "top.sv"), MAIN);
      writeFileSync(join(dir, "Extra.sv"),
        "package extra_pkg; function automatic int assist2(); return 1; endfunction endpackage");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
