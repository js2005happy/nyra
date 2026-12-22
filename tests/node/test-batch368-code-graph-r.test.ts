// 第 368 批守卫：代码图谱跨语言第十七步 R（本地假仓库）。
// 覆盖：顶格赋值 function/const、点开头不导出、R6Class/
// setClass/setGeneric/setMethod 定义、library/require/
// requireNamespace 与 source 导入、引用与谁调用谁（管道计
// 调用、pkg:: 成员/$ 字段/@ 槽位/命名标签/%op% 不计、包名
// 计）、注释/字符串/原始字符串不误报、inspect code 收
// .r/.R、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "library(stats)",
  'require("utils")',
  'ns <- requireNamespace("tools")',
  'source("helper.R")',
  'source("./sub/extra.R")',
  "",
  "MAX_SIZE <- 10",
  ".hidden_value <- 1",
  "format_name <- function(size) {",
  '  paste0("size:", size)',
  "}",
  "make_widget <- function(size = MAX_SIZE, label = format_name(size)) {",
  '  structure(list(size = size, label = label), class = "widget")',
  "}",
  "print.widget <- function(x, ...) {",
  "  cat(format_name(x$size))",
  "}",
  'Widget <- R6Class("Widget", public = list(',
  "  render = function() format_name(MAX_SIZE)",
  "))",
  'setClass("Gadget", slots = c(size = "numeric"))',
  'setGeneric("render_gadget", function(x) standardGeneric("render_gadget"))',
  'setMethod("render_gadget", "Gadget", function(x) format_name(x@size))',
  "render_widget <- function(widget) {",
  "  local_value <- make_widget(widget$size)",
  "  stats::median(local_value$size)",
  "  utils::head(local_value)",
  "  widget %>% print.widget()",
  "  widget |> print.widget",
  "  lapply(list(local_value), format_name)",
  "  helper_named(MAX_SIZE = 1)",
  "  x <- obj$format_name",
  "  y <- obj@make_widget",
  "  z <- a %format_name% b",
  "  format_name",
  "}",
  "# make_widget in comment",
  'caption <- "make_widget in string"',
  'raw_caption <- r"(make_widget in raw)"',
].join("\n");

describe("第368批 code graph R", () => {
  test("顶格赋值/R6/S4 定义与点开头不导出", () => {
    const f = parseFileSymbols("widget.R", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get(".hidden_value")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("format_name")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("make_widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("print.widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Gadget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("render_gadget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("render_widget")).toMatchObject({ kind: "function", exported: true });
    // 缩进局部赋值不登记。
    expect(byName.get("local_value")).toBeUndefined();
    expect(byName.get("render")).toBeUndefined();
  });

  test("= 赋值/setMethod 单独登记/同名只登记首个", () => {
    const f = parseFileSymbols("a.r", [
      "helper = function(x) x + 1",
      "helper <- function(x) x + 2",
      'setMethod("show_it", "Gadget", function(x) helper(x))',
      "fit <- lm(y ~ helper, data = df)",
      "for (helper in list(1)) print(helper)",
      "val <- helper(1)",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("helper")).toMatchObject({ kind: "function", line: 1 });
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(byName.get("show_it")).toMatchObject({ kind: "method", exported: true });
    // 公式里的 helper 照计引用；for 循环变量本身不计、体里照计。
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(4);
    expect(refs.filter((r) => r.call)).toHaveLength(2);
  });

  test("library/require/requireNamespace 与 source 导入边", () => {
    const f = parseFileSymbols("widget.R", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("stats")).toMatchObject({ external: true, resolvedFile: null, line: 1 });
    expect(bySpec.get("stats")?.names).toContainEqual({ imported: "stats", local: "stats" });
    expect(bySpec.get("utils")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("tools")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("helper.R")).toMatchObject({ external: false, resolvedFile: "helper.R" });
    expect(bySpec.get("./sub/extra.R")).toMatchObject({ external: false, resolvedFile: "sub/extra.R" });
  });

  test("注释/字符串里的 library 不算导入", () => {
    const f = parseFileSymbols("a.r", [
      "# library(fake)",
      's <- "library(fake2)"',
      'source("https://example.com/x.R")',
    ].join("\n"));
    expect(f.imports).toHaveLength(1);
    expect(f.imports[0]).toMatchObject({ external: true, resolvedFile: null });
  });

  test("引用：管道计调用，成员/字段/槽位/标签/%op% 不计", () => {
    const f = parseFileSymbols("widget.R", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // make_widget 只在 render_widget 内真调用一次；注释/字符串/
    // 原始字符串/@ 槽位里的同名不算。
    expect(refs("make_widget")).toHaveLength(1);
    expect(refs("make_widget")[0]?.call).toBe(true);
    // format_name：默认值/print.widget/R6/setMethod 四次调用，
    // lapply 实参与裸名两次非调用引用；$ 字段与 %op% 不算。
    expect(refs("format_name")).toHaveLength(6);
    expect(refs("format_name").filter((r) => r.call)).toHaveLength(4);
    // MAX_SIZE：默认值与 R6 内两次；命名参数标签不算。
    expect(refs("MAX_SIZE")).toHaveLength(2);
    // pkg::helper 包名计引用。
    expect(refs("stats")).toHaveLength(1);
    expect(refs("utils")).toHaveLength(1);
    // 管道 %>% 与 |> 目标都计调用。
    expect(refs("print.widget")).toHaveLength(2);
    expect(refs("print.widget").filter((r) => r.call)).toHaveLength(2);
  });

  test("谁调用谁：make_widget/format_name 调用归属", () => {
    const graph = new CodeGraph();
    graph.upsertFile("widget.R", WIDGET);
    expect(graph.callersOf("make_widget").map((c) => c.enclosing)).toContain("render_widget");
    const callers = graph.callersOf("format_name").map((c) => c.enclosing);
    expect(callers).toContain("make_widget");
    expect(callers).toContain("print.widget");
    expect(callers).toContain("Widget");
  });

  test("source 相对导入在索引内可解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("widget.R", WIDGET);
    graph.upsertFile("helper.R", "helper <- function() 1");
    const edge = graph.importsOf("widget.R").find((i) => i.specifier === "helper.R");
    expect(edge?.inIndex).toBe("helper.R");
    expect(graph.importersOf("helper.R")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "x = 1")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "x = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .r/.R 文件、状态往返含 R 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-r-"));
    try {
      writeFileSync(join(dir, "widget.R"), WIDGET);
      writeFileSync(join(dir, "extra.r"), "extra_helper <- function() make_widget(1)");
      const out = await inspectCode(dir, "make_widget");
      expect(out).toContain("make_widget");
      expect(out).toContain("widget.R");
      const graph = new CodeGraph();
      graph.upsertFile("widget.R", WIDGET);
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("make_widget")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
