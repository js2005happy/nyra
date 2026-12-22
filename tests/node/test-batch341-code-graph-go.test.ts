// 第 341 批守卫：代码图谱跨语言第一步 Go（本地假仓库）。
// 覆盖：函数/方法/类型/接口/const 定义与导出标记、单条与分组
// 导入（别名/./_、vN 包名）、引用与谁调用谁、注释/字符串/原始
// 字符串不误报、泛型函数、inspect code 收 .go、其余扩展名仍拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const UTIL = [
  "package util",
  "",
  "type Widget struct { Size int }",
  "type Runner interface { Run() }",
  "type Alias = Widget",
  "const MaxSize = 10",
  "var defaultWidget = Widget{}",
  "",
  "func Helper(x int) int { return x + 1 }",
  "func (w *Widget) Render() int { return Helper(w.Size) }",
  "func Map[T any](in []T) []T { return in }",
].join("\n");

const MAIN = [
  "package main",
  "",
  "import (",
  '\t"fmt"',
  '\tutil "example.com/app/util"',
  '\t_ "example.com/app/driver"',
  '\t. "example.com/app/dot"',
  '\tredis "github.com/redis/go-redis/v9"',
  ")",
  "",
  "func run() int {",
  "\tw := util.Widget{Size: util.MaxSize}",
  "\tfmt.Println(w, redis.Nil)",
  "\treturn util.Helper(2)",
  "}",
  "// Helper 在注释里不算引用",
  'const s = "Helper 在字符串里不算"',
  "const raw = `Helper 在原始字符串里",
  "也不算引用`",
].join("\n");

describe("batch341 code graph go", () => {
  test("定义解析：函数/方法/结构体/接口/别名/const 与导出标记", () => {
    const f = parseFileSymbols("util/util.go", UTIL);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Widget", "class", true],
      ["Runner", "interface", true],
      ["Alias", "type", true],
      ["MaxSize", "const", true],
      ["defaultWidget", "const", false],
      ["Helper", "function", true],
      ["Render", "method", true],
      ["Map", "function", true],
    ]);
  });

  test("导入解析：分组块、别名、./_ 不登记本地名、vN 取前段包名", () => {
    const f = parseFileSymbols("main.go", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["fmt", true, null, [{ imported: "fmt", local: "fmt" }]],
      ["example.com/app/util", true, null, [{ imported: "util", local: "util" }]],
      ["example.com/app/driver", true, null, []],
      ["example.com/app/dot", true, null, []],
      ["github.com/redis/go-redis/v9", true, null, [{ imported: "go-redis", local: "redis" }]],
    ]);
  });

  test("单条导入与默认包名", () => {
    const f = parseFileSymbols("a.go", 'package a\nimport "net/http"\nimport alias "os"\n');
    expect(f.imports.map((i) => i.names)).toEqual([
      [{ imported: "http", local: "http" }],
      [{ imported: "os", local: "alias" }],
    ]);
  });

  test("引用与谁调用谁：同包调用计、包限定访问不冒充、注释字符串不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "util/util.go": UTIL, "main.go": MAIN });
    // Helper 调用点只有 util.Render 内同包调用；main 里 util.Helper
    // 是包限定访问，不冒充顶层引用（登记残余）。
    expect(g.callersOf("Helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["util/util.go", "Render"],
    ]);
    expect(g.definitionsOf("Widget")).toHaveLength(1);
    expect(g.calleesOf("util/util.go", "Render")).toEqual(["Helper"]);
  });

  test("原始字符串跨行内容不误报、其后定义仍解析", () => {
    const src = [
      "package a",
      "const raw = `func Fake() {}",
      "Helper()`",
      "func Real() int { return 1 }",
    ].join("\n");
    const f = parseFileSymbols("a.go", src);
    expect(f.defs.map((d) => d.name)).toEqual(["raw", "Real"]);
    expect(f.refs).toEqual([]);
  });

  test("Go 关键字不计引用（同名本地定义除外口径）", () => {
    const src = [
      "package a",
      "func run(ch chan int) {",
      "\tselect {",
      "\tcase v := <-ch:",
      "\t\t_ = v",
      "\tdefault:",
      "\t}",
      "}",
    ].join("\n");
    const f = parseFileSymbols("a.go", src);
    expect(f.defs.map((d) => d.name)).toEqual(["run"]);
    expect(f.refs).toEqual([]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .go 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch341-"));
    try {
      writeFileSync(join(dir, "util.go"), UTIL);
      const out = await inspectCode(dir, "Helper");
      expect(out).toContain("Helper");
      expect(out).toContain("util.go");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("状态往返含 Go 文件", () => {
    const g = new CodeGraph();
    g.syncFiles({ "util/util.go": UTIL });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("Render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
