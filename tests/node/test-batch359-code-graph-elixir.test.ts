// 第 359 批守卫：代码图谱跨语言第十二步 Elixir（本地假仓库）。
// 覆盖：defmodule/defprotocol/def/defp/defmacro/defdelegate/@type/
// 模块属性定义与导出标记、alias/import/require/use 导入（无 Mix
// 映射 external、only: 名登记）、引用与谁调用谁（模块末段/裸调用/
// 捕获计，远程成员/关键字键/原子/@spec 不计）、注释/heredoc/
// sigil/原子不误报、inspect code 收 .ex、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "defmodule Example.Widget do",
  "  @moduledoc \"Widget.\"",
  "  @max_size 10",
  "  @type size :: pos_integer()",
  "  @typep secret :: atom()",
  "  alias Example.Util",
  "  import Example.Helpers, only: [helper: 1]",
  "",
  "  @spec render(map()) :: binary()",
  "  def render(widget) do",
  "    helper(widget.size)",
  "    Util.format(widget)",
  "    shout(widget)",
  "  end",
  "",
  "  def empty?(widget), do: widget.size == 0",
  "  defp shout(widget), do: helper(@max_size)",
  "  defmacro logged(expr), do: expr",
  "  defmacrop hidden(expr), do: expr",
  "  defdelegate format(widget), to: Example.Util",
  "end",
  "",
  "defprotocol Example.Renderable do",
  "  def render(data)",
  "end",
].join("\n");

const MAIN = [
  "defmodule Example.Main do",
  "  alias Example.Widget",
  "  alias Example.{Util, Helpers.Extra}",
  "  alias Example.Long.Name, as: Short",
  "  import Example.Helpers, only: [helper: 1, render: 2]",
  "  import Example.Other, except: [skip: 1]",
  "  require Example.Macros",
  "  use Example.Server",
  "  # alias Example.Fake",
  "",
  "  def main(widget) do",
  "    helper(widget)",
  "    Widget.render(widget)",
  "    Short.go()",
  "  end",
  "end",
].join("\n");

describe("batch359 code graph elixir", () => {
  test("定义解析：模块/协议/def/defp/宏/委托/类型/属性与导出标记", () => {
    const f = parseFileSymbols("lib/widget.ex", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Widget", "class", true],
      ["max_size", "const", false],
      ["size", "type", true],
      ["secret", "type", false],
      ["render", "function", true],
      ["empty", "function", true],
      ["shout", "function", false],
      ["logged", "function", true],
      ["hidden", "function", false],
      ["format", "function", true],
      ["Renderable", "interface", true],
      ["render", "function", true],
    ]);
  });

  test("导入：alias 分组/as、import only、require/use external", () => {
    const f = parseFileSymbols("lib/main.ex", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile, i.external, i.reexport])).toEqual([
      ["Example.Widget", null, true, false],
      ["Example.{Util, Helpers.Extra}", null, true, false],
      ["Example.Long.Name, as: Short", null, true, false],
      ["Example.Helpers, only: [helper: 1, render: 2]", null, true, false],
      ["Example.Other, except: [skip: 1]", null, true, false],
      ["Example.Macros", null, true, false],
      ["Example.Server", null, true, false],
    ]);
    expect(f.imports[0]!.names).toEqual([{ imported: "Widget", local: "Widget" }]);
    expect(f.imports[1]!.names).toEqual([
      { imported: "Util", local: "Util" },
      { imported: "Extra", local: "Extra" },
    ]);
    expect(f.imports[2]!.names).toEqual([{ imported: "Name", local: "Short" }]);
    expect(f.imports[3]!.names).toEqual([
      { imported: "helper", local: "helper" },
      { imported: "render", local: "render" },
    ]);
    expect(f.imports[4]!.names).toEqual([]);
    expect(f.imports[5]!.names).toEqual([{ imported: "Macros", local: "Macros" }]);
  });

  test("引用与谁调用谁：裸调用/属性计，远程成员与 @spec 不计", () => {
    const f = parseFileSymbols("lib/widget.ex", WIDGET);
    // helper 来自 import only，render/shout 内各调用一次。
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(2);
    expect(helperRefs.every((r) => r.call)).toBe(true);
    // Util.format 与 defdelegate to: Example.Util 末段各计一次，
    // format 成员名不计（defdelegate 行 format 是定义）。
    expect(f.refs.filter((r) => r.name === "Util")).toHaveLength(2);
    expect(f.refs.filter((r) => r.name === "format")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "max_size")).toHaveLength(1);
    // @spec render 行不计，def render 定义行不计。
    expect(f.refs.filter((r) => r.name === "render")).toHaveLength(0);
    const g = new CodeGraph();
    g.syncFiles({ "lib/widget.ex": WIDGET });
    expect(g.callersOf("helper")).toHaveLength(2);
    expect(g.calleesOf("lib/widget.ex", "render")).toEqual(["helper", "shout"]);
  });

  test("模块末段、关键字键、原子与捕获引用口径", () => {
    const src = [
      "defmodule Example.Main do",
      "  alias Example.Widget",
      "  def helper(x), do: x",
      "  def main(widget) do",
      "    a = %Widget{size: 1}",
      "    b = %{helper: 1, state: :helper}",
      "    c = &helper/1",
      "    d = Example.Widget.render(widget)",
      "    e = widget.render()",
      "    {a, b, c, d, e}",
      "  end",
      "end",
    ].join("\n");
    const f = parseFileSymbols("lib/main.ex", src);
    // %Widget{} 与 Example.Widget 末段各计一次，alias 行不计。
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(2);
    // 关键字键与原子 :helper 不计，捕获 &helper/1 计且算调用。
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(1);
    expect(helperRefs[0]!.call).toBe(true);
    // 远程/成员 render 不计。
    expect(f.refs.filter((r) => r.name === "render")).toHaveLength(0);
  });

  test("注释、heredoc、sigil 与字符串不误报", () => {
    const src = [
      "defmodule Example.A do",
      "  def helper, do: :ok",
      "  # helper()",
      "  @doc \"\"\"",
      "  helper()",
      "  \"\"\"",
      "  def main do",
      "    a = ~s(helper())",
      "    b = ~w(helper other)a",
      "    c = \"helper()\"",
      "    d = ~r/helper/",
      "    {a, b, c, d, helper()}",
      "  end",
      "end",
    ].join("\n");
    const f = parseFileSymbols("lib/a.ex", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "helper", "main"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("守卫、do: 单行与无括号 def 认，匿名函数不冒充定义", () => {
    const src = [
      "defmodule Example.A do",
      "  def guard_ok(x) when is_integer(x), do: x",
      "  def no_parens, do: :ok",
      "  def plain do",
      "    fun = fn y -> guard_ok(y) end",
      "    fun.(1)",
      "  end",
      "end",
    ].join("\n");
    const f = parseFileSymbols("lib/a.ex", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "guard_ok", "no_parens", "plain"]);
    expect(f.refs.filter((r) => r.name === "guard_ok")).toHaveLength(1);
  });

  test("defimpl 与结构体字段不冒充定义，内里 def 照常认", () => {
    const src = [
      "defmodule Example.Widget do",
      "  defstruct [:size, name: \"x\"]",
      "end",
      "defimpl Example.Renderable, for: Example.Widget do",
      "  def render(widget), do: widget.size",
      "end",
    ].join("\n");
    const f = parseFileSymbols("lib/widget.ex", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["Widget", "class"],
      ["render", "function"],
    ]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "main = pure ()")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "main = pure ()"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .ex 文件、状态往返含 Elixir 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch359-"));
    try {
      writeFileSync(join(dir, "widget.ex"), WIDGET);
      const out = await inspectCode(dir, "render");
      expect(out).toContain("render");
      expect(out).toContain("widget.ex");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "lib/widget.ex": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(2);
    expect(restored.stats().files).toBe(1);
  });
});
