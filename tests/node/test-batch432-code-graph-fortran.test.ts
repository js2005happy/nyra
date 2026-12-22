// 第 432 批守卫：代码图谱跨语言第四十九步 Fortran
// （本地假仓库）。覆盖：module 可见性（private 默认/
// public 名单）、type/type-bound procedure、interface
// 通用名与具体过程清单、parameter 常量、use only
// 改名/intrinsic/include 导入边、program 内部过程与
// 外部子程序、大小写不敏感、abstract type/extends/
// deferred/generic/final、abstract interface 与
// submodule module procedure、注释/字符串/成员/命名
// 实参不误报、续行签名、同名按作用域区分、inspect
// code 收 .f90/.f95/.f03/.f08、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module util", // 1
  "  implicit none", // 2
  "  private", // 3
  "  public :: clamp, point, width", // 4
  "  integer, parameter :: width = 8", // 5
  "  integer, parameter :: secret = 1", // 6
  "  type :: point", // 7
  "    real :: x, y", // 8
  "  contains", // 9
  "    procedure :: norm => point_norm", // 10
  "    procedure, private :: helper_m", // 11
  "  end type point", // 12
  "  interface clamp", // 13
  "    module procedure clamp_int, clamp_real", // 14
  "  end interface clamp", // 15
  "contains", // 16
  "  pure integer function clamp_int(value) result(res)", // 17
  "    integer, intent(in) :: value", // 18
  "    res = value", // 19
  "  end function clamp_int", // 20
  "  subroutine drive(value)", // 21
  "    integer, intent(in) :: value", // 22
  "    integer :: local", // 23
  "    local = clamp_int(value)", // 24
  "    call assist(local)", // 25
  "  end subroutine drive", // 26
  "end module util", // 27
].join("\n");

describe("第432批 code graph Fortran", () => {
  test("定义与导出：module 可见性/type/绑定/interface/parameter", () => {
    const f = parseFileSymbols("src/util.f90", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:util:1")).toMatchObject({ exported: true });
    expect(byKey.get("const:width:5")).toMatchObject({ exported: true });
    expect(byKey.get("const:secret:6")).toMatchObject({ exported: false });
    expect(byKey.get("class:point:7")).toMatchObject({ exported: true });
    expect(byKey.get("method:norm:10")).toMatchObject({ exported: true });
    expect(byKey.get("method:helper_m:11")).toMatchObject({ exported: false });
    expect(byKey.get("interface:clamp:13")).toMatchObject({ exported: true });
    expect(byKey.get("function:clamp_int:17")).toMatchObject({ exported: false });
    expect(byKey.get("function:drive:21")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("x");
    expect(names).not.toContain("value");
    expect(names).not.toContain("local");
    expect(names).not.toContain("res");
    expect(f.refs.filter((r) => r.name === "clamp_int")).toEqual([
      expect.objectContaining({ line: 24, call: true, enclosing: "drive" }),
    ]);
    expect(f.refs.filter((r) => r.name === "util")).toEqual([]);
  });

  test("导入：use only 改名/intrinsic/整模块/include", () => {
    const f = parseFileSymbols("src/main.f90", [
      "use util, only: clamp, drive_it => drive, width",
      "use, intrinsic :: iso_fortran_env, only: real64",
      "use helper",
      "include './defs.inc'",
      "program main",
      "  integer :: local",
      "  local = clamp(width)",
      "  call drive_it(local)",
      "end program main",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "util", external: true, resolvedFile: null,
        names: [
          { imported: "clamp", local: "clamp" },
          { imported: "drive", local: "drive_it" },
          { imported: "width", local: "width" },
        ],
      }),
      expect.objectContaining({
        specifier: "iso_fortran_env", external: true,
        resolvedFile: null,
        names: [{ imported: "real64", local: "real64" }],
      }),
      expect.objectContaining({
        specifier: "helper", external: true, resolvedFile: null,
        names: [],
      }),
      expect.objectContaining({
        specifier: "./defs.inc", external: false,
        resolvedFile: "src/defs.inc", names: [],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "clamp")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "main" }),
    ]);
    expect(f.refs.filter((r) => r.name === "drive_it")).toEqual([
      expect.objectContaining({ line: 8, call: true }),
    ]);
  });

  test("program 内部过程不导出、外部子程序导出、裸 call 计调用", () => {
    const f = parseFileSymbols("src/main.f90", [
      "program main",
      "  call inner",
      "  call outer(1)",
      "contains",
      "  subroutine inner",
      "  end subroutine inner",
      "end program main",
      "subroutine outer(value)",
      "  integer :: value",
      "end subroutine outer",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("inner")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("outer")).toMatchObject({ kind: "function", exported: true });
    expect(f.refs.filter((r) => r.name === "inner")).toEqual([
      expect.objectContaining({ line: 2, call: true, enclosing: "main" }),
    ]);
    expect(f.refs.filter((r) => r.name === "outer")).toEqual([
      expect.objectContaining({ line: 3, call: true }),
    ]);
  });

  test("大小写不敏感：引用归一到定义名", () => {
    const f = parseFileSymbols("src/p.f90", [
      "MODULE P",
      "CONTAINS",
      "  FUNCTION Helper() RESULT(R)",
      "    INTEGER :: R",
      "    R = HELPER2()",
      "  END FUNCTION Helper",
      "  FUNCTION Helper2() RESULT(R)",
      "    INTEGER :: R",
      "    R = 1",
      "  END FUNCTION Helper2",
      "END MODULE P",
    ].join("\n"));
    expect(f.defs.find((d) => d.name === "Helper")).toMatchObject({
      kind: "function", line: 3, exported: true,
    });
    expect(f.refs.filter((r) => r.name === "Helper2")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "Helper" }),
    ]);
  });

  test("abstract type/extends/deferred/generic/final 与 submodule", () => {
    const f = parseFileSymbols("src/m.f90", [
      "module shapes", // 1
      "  type, abstract :: shape", // 2
      "  contains", // 3
      "    procedure(area_iface), deferred :: area", // 4
      "    generic :: render => render_a", // 5
      "    final :: cleanup", // 6
      "  end type shape", // 7
      "  type, extends(shape) :: circle", // 8
      "    real :: radius", // 9
      "  end type circle", // 10
      "  abstract interface", // 11
      "    function area_iface(self) result(r)", // 12
      "      import :: shape", // 13
      "      class(shape) :: self", // 14
      "      real :: r", // 15
      "    end function area_iface", // 16
      "  end interface", // 17
      "  interface", // 18
      "    module subroutine draw(s)", // 19
      "      import :: shape", // 20
      "      class(shape) :: s", // 21
      "    end subroutine draw", // 22
      "  end interface", // 23
      "end module shapes", // 24
      "submodule (shapes) shapes_impl", // 25
      "contains", // 26
      "  module procedure draw", // 27
      "  end procedure draw", // 28
      "end submodule shapes_impl", // 29
    ].join("\n"));
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:shape:2")).toMatchObject({ exported: true });
    expect(byKey.get("method:area:4")).toMatchObject({ exported: true });
    expect(byKey.get("method:render:5")).toMatchObject({ exported: true });
    expect(byKey.get("class:circle:8")).toMatchObject({ exported: true });
    expect(byKey.get("function:area_iface:12")).toMatchObject({ exported: true });
    expect(byKey.get("function:draw:19")).toMatchObject({ exported: true });
    expect(byKey.get("class:shapes_impl:25")).toMatchObject({ exported: false });
    expect(byKey.get("function:draw:27")).toMatchObject({ exported: true });
    expect(f.defs.map((d) => d.name)).not.toContain("radius");
    expect(f.refs.filter((r) => r.name === "shape").map((r) => r.line))
      .toEqual([8, 13, 14, 20, 21]);
    expect(f.refs.filter((r) => r.name === "draw")).toEqual([]);
  });

  test("注释/字符串/成员/命名实参不误报", () => {
    const f = parseFileSymbols("src/main.f90", [
      "program main",
      "  type :: point",
      "    real :: x",
      "  contains",
      "    procedure :: render => point_render",
      "  end type point",
      "  type(point) :: p",
      "  character(len=20) :: msg",
      "  msg = 'render in string'",
      "  msg = \"it''s render\"",
      "  ! render in comment",
      "  call p%render()",
      "  call drive(value=1, other=2)",
      "  if (.true.) call drive(1)",
      "contains",
      "  subroutine drive(value, other)",
      "    integer :: value, other",
      "  end subroutine drive",
      "  subroutine point_render(self)",
      "    class(point) :: self",
      "  end subroutine point_render",
      "end program main",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "render")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "drive").map((r) => r.line))
      .toEqual([13, 14]);
    expect(f.refs.filter((r) => r.name === "value")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "point_render").map((r) => r.line))
      .toEqual([5]);
  });

  test("续行签名与 parameter 旧式", () => {
    const f = parseFileSymbols("src/m.f90", [
      "module m",
      "  integer, parameter :: width = 8, &",
      "    height = 4",
      "  parameter (depth = 2)",
      "contains",
      "  character(len=8) function label(value, &",
      "      factor) result(res)",
      "    integer :: value, factor",
      "    character(len=8) :: res",
      "    res = 'x'",
      "  end function label",
      "end module m",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("width")).toMatchObject({ kind: "const", line: 2, exported: true });
    expect(byName.get("height")).toMatchObject({ kind: "const", line: 2, exported: true });
    expect(byName.get("depth")).toMatchObject({ kind: "const", line: 4, exported: true });
    expect(byName.get("label")).toMatchObject({ kind: "function", line: 6, exported: true });
    expect(f.refs.filter((r) => r.name === "height")).toEqual([]);
    expect(f.defs.map((d) => d.name)).not.toContain("factor");
  });

  test("use 续行与 only 清单跨行", () => {
    const f = parseFileSymbols("src/main.f08", [
      "use util, only: clamp, &",
      "  drive",
      "program main",
      "  call drive(clamp(1))",
      "end program main",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "util", line: 1,
        names: [
          { imported: "clamp", local: "clamp" },
          { imported: "drive", local: "drive" },
        ],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "drive")).toEqual([
      expect.objectContaining({ line: 4, call: true }),
    ]);
  });

  test("同名按作用域区分只登记首个、谁调用谁与状态往返", () => {
    const f = parseFileSymbols("src/p.f90", [
      "module p",
      "contains",
      "  function helper() result(r)",
      "    integer :: r",
      "    r = 1",
      "  end function helper",
      "  function helper(x) result(r)",
      "    integer :: x, r",
      "    r = x",
      "  end function helper",
      "end module p",
      "module q",
      "contains",
      "  function helper() result(r)",
      "    integer :: r",
      "    r = 2",
      "  end function helper",
      "end module q",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper").map((d) => d.line))
      .toEqual([3, 14]);
    const graph = new CodeGraph();
    graph.upsertFile("src/util.f90", MAIN);
    expect(graph.definitionsOf("clamp_int")).toHaveLength(1);
    expect(graph.callersOf("clamp_int").map((c) => c.enclosing))
      .toContain("drive");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("clamp_int")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .f90/.f95/.f03/.f08", async () => {
    expect(() => parseFileSymbols("a.wasm", "program A\nend program A"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "program A\nend program A"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch432-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "util.f90"), MAIN);
      writeFileSync(join(dir, "extra.f95"), [
        "module extra",
        "contains",
        "  subroutine assist2",
        "  end subroutine assist2",
        "end module extra",
      ].join("\n"));
      writeFileSync(join(dir, "plain.f03"), [
        "module plain",
        "contains",
        "  subroutine assist3",
        "  end subroutine assist3",
        "end module plain",
      ].join("\n"));
      writeFileSync(join(dir, "newer.f08"), [
        "module newer",
        "contains",
        "  subroutine assist4",
        "  end subroutine assist4",
        "end module newer",
      ].join("\n"));
      expect(await inspectCode(dir, "assist2")).toContain("assist2");
      expect(await inspectCode(dir, "assist3")).toContain("assist3");
      expect(await inspectCode(dir, "assist4")).toContain("assist4");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
