// 第 438 批守卫：代码图谱跨语言第五十二步 Assembly
// （本地假仓库）。覆盖：NASM 标签按段分 function/
// const、global 导出、equ/%define/%macro/struc、
// 无冒号数据标签、局部标签不登记、%include 与
// extern 导入边、GAS .globl/.equ/.section/$立即数/
// name(%rip)、ARM bl/ldr =label、注释/字符串不
// 误报、宏调用与 call/jmp 计调用、跨文件谁调用谁
// 与状态往返、inspect code 收 .asm/.s、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '%include "helper.inc"', // 1
  "extern printf, helper_ext", // 2
  "global _start", // 3
  "MAX_ROWS equ 100", // 4
  "%define SCALE 2", // 5
  "%macro SAVE_REGS 0", // 6
  "  push rbx", // 7
  "%endmacro", // 8
  "section .data", // 9
  'msg db "hello helper", 0', // 10
  "count dd MAX_ROWS", // 11
  "section .text", // 12
  "_start:", // 13
  "  SAVE_REGS", // 14
  "  mov rax, MAX_ROWS", // 15
  "  lea rdi, [rel msg]", // 16
  "  call helper", // 17
  "  call printf", // 18
  ".loop:", // 19
  "  dec rax", // 20
  "  jnz .loop", // 21
  "  jmp done", // 22
  "helper:", // 23
  "  mov eax, SCALE", // 24
  "  ret", // 25
  "done:", // 26
  "  syscall", // 27
  "; call ghost", // 28
].join("\n");

describe("batch438 code graph assembly", () => {
  test("NASM 定义与导出：标签按段、equ/%define/%macro", () => {
    const f = parseFileSymbols("src/main.asm", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("_start")).toMatchObject(
      { kind: "function", line: 13, exported: true });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 23, exported: false });
    expect(byName.get("msg")).toMatchObject(
      { kind: "const", line: 10, exported: false });
    expect(byName.get("count")).toMatchObject({ kind: "const", line: 11 });
    expect(byName.get("MAX_ROWS")).toMatchObject(
      { kind: "const", line: 4 });
    expect(byName.get("SCALE")).toMatchObject({ kind: "const", line: 5 });
    expect(byName.get("SAVE_REGS")).toMatchObject(
      { kind: "function", line: 6 });
    expect(byName.has("loop")).toBe(false);
    expect(byName.has("ghost")).toBe(false);
  });

  test("导入边：%include 解析候选、extern 外部名", () => {
    const f = parseFileSymbols("src/main.asm", MAIN);
    expect(f.imports).toContainEqual(expect.objectContaining({
      specifier: "helper.inc", resolvedFile: "src/helper.inc",
      external: false, names: [],
    }));
    expect(f.imports).toContainEqual(expect.objectContaining({
      specifier: "printf", resolvedFile: null, external: true,
      names: [{ imported: "printf", local: "printf" }],
    }));
    expect(f.imports.map((i) => i.specifier)).toContain("helper_ext");
  });

  test("引用口径：call/jmp/宏调用计调用，数据与常量不计", () => {
    const f = parseFileSymbols("src/main.asm", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "_start" }),
    ]);
    expect(ref("printf")[0]).toMatchObject({ line: 18, call: true });
    expect(ref("done")[0]).toMatchObject({ line: 22, call: true });
    expect(ref("SAVE_REGS")[0]).toMatchObject({ line: 14, call: true });
    expect(ref("msg")[0]).toMatchObject({ line: 16, call: false });
    expect(ref("MAX_ROWS").map((r) => r.line)).toEqual([11, 15]);
    expect(ref("SCALE")[0]).toMatchObject({ line: 24, call: false });
    expect(ref("ghost")).toEqual([]);
    expect(ref("loop")).toEqual([]);
  });

  test("GAS：.globl/.extern/.equ/.section/$立即数/name(%rip)", () => {
    const f = parseFileSymbols("src/main.s", [
      '.include "defs.inc"', // 1
      "  .globl main", // 2
      "  .extern puts", // 3
      "  .equ LIMIT, 42", // 4
      "  .section .rodata", // 5
      'greeting: .asciz "hi main"', // 6
      "  .text", // 7
      "main:", // 8
      "  lea greeting(%rip), %rdi", // 9
      "  call puts", // 10
      "  mov $LIMIT, %eax", // 11
      "  call helper", // 12
      "helper: ret", // 13
      "# call ghost", // 14
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 8, exported: true });
    expect(byName.get("greeting")).toMatchObject(
      { kind: "const", line: 6 });
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", line: 4 });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 13 });
    expect(f.imports.map((i) => i.specifier)).toEqual(["defs.inc", "puts"]);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("greeting")[0]).toMatchObject({ line: 9, call: false });
    expect(ref("LIMIT")[0]).toMatchObject({ line: 11, call: false });
    expect(ref("puts")[0]).toMatchObject({ line: 10, call: true });
    expect(ref("ghost")).toEqual([]);
  });

  test("ARM：bl 计调用、ldr =label 计引用、.global 导出", () => {
    const f = parseFileSymbols("src/boot.s", [
      "  .global _reset", // 1
      "  .text", // 2
      "_reset:", // 3
      "  ldr x0, =stack_top", // 4
      "  bl init_uart", // 5
      "  b hang", // 6
      "init_uart:", // 7
      "  ret", // 8
      "hang:", // 9
      "  b hang", // 10
      "  .data", // 11
      "stack_top: .quad 0", // 12
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("_reset")).toMatchObject(
      { kind: "function", exported: true });
    expect(byName.get("stack_top")).toMatchObject({ kind: "const" });
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("init_uart")[0]).toMatchObject({ line: 5, call: true });
    expect(ref("stack_top")[0]).toMatchObject({ line: 4, call: false });
    expect(ref("hang").map((r) => r.line)).toEqual([6, 10]);
  });

  test("变体：struc/.comm/函数式 %define/同行多标签", () => {
    const f = parseFileSymbols("src/var.asm", [
      "struc Point", // 1
      "  .x resd 1", // 2
      "endstruc", // 3
      "%define TWICE(x) ((x) * 2)", // 4
      "  .comm buffer, 64", // 5
      "section .text", // 6
      "entry: worker:", // 7
      "  mov eax, TWICE(3)", // 8
      "  lea rdi, [rel buffer]", // 9
      "  ret", // 10
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Point")).toMatchObject({ kind: "class", line: 1 });
    expect(byName.get("TWICE")).toMatchObject(
      { kind: "function", line: 4 });
    expect(byName.get("buffer")).toMatchObject(
      { kind: "const", exported: true });
    expect(byName.get("entry")).toMatchObject({ kind: "function" });
    expect(byName.get("worker")).toMatchObject({ kind: "function" });
    expect(f.refs.filter((r) => r.name === "buffer")[0])
      .toMatchObject({ line: 9, call: false });
  });

  test("注释与字符串不误报，十六进制尾段不计", () => {
    const f = parseFileSymbols("src/noise.asm", [
      "section .text", // 1
      "worker:", // 2
      "  mov eax, 0xFF", // 3
      "  mov ebx, $1F", // 4
      '  db "call worker"', // 5
      "  ; jmp worker", // 6
      "  // call worker", // 7
      "  /* call worker */", // 8
      "  ret", // 9
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["worker"]);
    expect(f.refs.filter((r) => r.name === "worker")).toEqual([]);
  });

  test("同名只登记首个，寄存器/指令名不冒充定义", () => {
    const f = parseFileSymbols("src/dup.asm", [
      "section .text", // 1
      "worker:", // 2
      "  ret", // 3
      "worker:", // 4
      "  ret", // 5
      "main:", // 6
      "  call worker", // 7
      "  mov rax, rbx", // 8
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "worker")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).toEqual(["worker", "main"]);
    expect(f.refs.filter((r) => r.name === "worker")).toEqual([
      expect.objectContaining({ line: 7, call: true }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.asm", MAIN);
    graph.upsertFile("src/helper.asm", [
      "global helper_ext",
      "section .text",
      "helper_ext:",
      "  ret",
    ].join("\n"));
    expect(graph.definitionsOf("helper_ext")).toHaveLength(1);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toContain("src/main.asm");
    expect(graph.calleesOf("src/main.asm", "_start"))
      .toEqual(expect.arrayContaining(["helper", "printf"]));
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper_ext")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .asm/.s", async () => {
    expect(() => parseFileSymbols("a.wasm", "(module)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "(module)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch438-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.asm"), MAIN);
      writeFileSync(join(dir, "boot.s"), [
        "  .global _reset",
        "_reset:",
        "  ret",
      ].join("\n"));
      expect(await inspectCode(dir, "_start")).toContain("_start");
      expect(await inspectCode(dir, "_reset")).toContain("_reset");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
