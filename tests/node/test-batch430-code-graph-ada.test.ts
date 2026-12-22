// 第 430 批守卫：代码图谱跨语言第四十八步 Ada
// （本地假仓库）。覆盖：package/body/private 部、
// procedure/function/type/subtype/constant/exception
// 定义与导出、with/use 导入边、选中名与裸调用引用、
// 大小写不敏感、task/protected/entry、generic 形式部
// 与实例化/renames、注释/字符串/字符字面量不误报、
// 多行签名、inspect code 收 .ads/.adb/.ada、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "with Ada.Text_IO;", // 1
  "use Ada.Text_IO;", // 2
  "with Helper, Util.Config;", // 3
  "package Util is", // 4
  "   Width : constant := 8;", // 5
  "   type Color is (Red, Green, Blue);", // 6
  "   type Packet is record", // 7
  "      Data : Integer;", // 8
  "      Valid : Boolean;", // 9
  "   end record;", // 10
  "   subtype Byte is Integer range 0 .. 255;", // 11
  "   function Clamp (Value : Integer) return Integer;", // 12
  "   procedure Drive (Value : Integer);", // 13
  "   Overflow : exception;", // 14
  "private", // 15
  "   type Secret is record", // 16
  "      Hidden : Integer;", // 17
  "   end record;", // 18
  "end Util;", // 19
  "package body Util is", // 20
  "   function Clamp (Value : Integer) return Integer is", // 21
  "   begin", // 22
  "      return Value;", // 23
  "   end Clamp;", // 24
  "   procedure Drive (Value : Integer) is", // 25
  "      Local : Integer := Clamp (Value);", // 26
  "   begin", // 27
  "      Helper.Assist (Local);", // 28
  "   end Drive;", // 29
  "end Util;", // 30
].join("\n");

describe("第430批 code graph Ada", () => {
  test("定义与导出：package/private 部/body/type/constant/exception", () => {
    const f = parseFileSymbols("src/util.ads", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:Util:4")).toMatchObject({ exported: true });
    expect(byKey.get("const:Width:5")).toMatchObject({ exported: true });
    expect(byKey.get("enum:Color:6")).toMatchObject({ exported: true });
    expect(byKey.get("class:Packet:7")).toMatchObject({ exported: true });
    expect(byKey.get("type:Byte:11")).toMatchObject({ exported: true });
    expect(byKey.get("function:Clamp:12")).toMatchObject({ exported: true });
    expect(byKey.get("function:Drive:13")).toMatchObject({ exported: true });
    expect(byKey.get("class:Overflow:14")).toMatchObject({ exported: true });
    expect(byKey.get("class:Secret:16")).toMatchObject({ exported: false });
    expect(byKey.get("class:Util:20")).toMatchObject({ exported: false });
    expect(byKey.get("function:Clamp:21")).toMatchObject({ exported: false });
    expect(byKey.get("function:Drive:25")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Data");
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Value");
    expect(names).not.toContain("Local");
    expect(names).not.toContain("Hidden");
  });

  test("引用与导入：with 登记边、use 只跳行、选中名照计", () => {
    const f = parseFileSymbols("src/util.ads", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "Ada.Text_IO", external: true, resolvedFile: null,
        names: [{ imported: "Text_IO", local: "Text_IO" }],
      }),
      expect.objectContaining({
        specifier: "Helper", external: true, resolvedFile: null,
        names: [{ imported: "Helper", local: "Helper" }],
      }),
      expect.objectContaining({
        specifier: "Util.Config", external: true, resolvedFile: null,
        names: [{ imported: "Config", local: "Config" }],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "Clamp")).toEqual([
      expect.objectContaining({ line: 26, call: true, enclosing: "Drive" }),
    ]);
    expect(f.refs.filter((r) => r.name === "Helper")).toEqual([
      expect.objectContaining({ line: 28, call: false, enclosing: "Drive" }),
    ]);
    expect(f.refs.filter((r) => r.name === "Util")).toEqual([]);
  });

  test("大小写不敏感：引用归一到定义名", () => {
    const f = parseFileSymbols("src/p.ads", [
      "PACKAGE P IS",
      "   FUNCTION Helper RETURN Integer;",
      "END P;",
      "package body P is",
      "   function Helper return Integer is",
      "   begin",
      "      return HELPER;",
      "   end Helper;",
      "end P;",
    ].join("\n"));
    expect(f.defs.find((d) => d.name === "Helper")).toMatchObject({
      kind: "function", line: 2, exported: true,
    });
    expect(f.refs.filter((r) => r.name === "Helper").map((r) => r.line))
      .toEqual([7]);
  });

  test("with 多项跨行/limited/private 与 use type", () => {
    const f = parseFileSymbols("src/main.adb", [
      "limited with Ada.Text_IO,",
      "   Helper;",
      "private with Secret;",
      "use type Util.Color;",
      "procedure Main is",
      "begin",
      "   Helper.Assist;",
      "end Main;",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual([
      "Ada.Text_IO", "Helper", "Secret",
    ]);
    expect(f.imports.every((i) => i.external && i.resolvedFile === null))
      .toBe(true);
    expect(f.refs.filter((r) => r.name === "Helper")).toEqual([
      expect.objectContaining({ line: 7, enclosing: "Main" }),
    ]);
  });

  test("task/protected/entry 与 body", () => {
    const f = parseFileSymbols("src/work.ads", [
      "package Work is", // 1
      "   protected type Counter is", // 2
      "      entry Inc;", // 3
      "      function Get return Integer;", // 4
      "   private", // 5
      "      Value : Integer := 0;", // 6
      "   end Counter;", // 7
      "   task type Worker is", // 8
      "      entry Start (Value : Integer);", // 9
      "   end Worker;", // 10
      "end Work;", // 11
      "package body Work is", // 12
      "   protected body Counter is", // 13
      "      entry Inc when Value < 10 is", // 14
      "      begin", // 15
      "         Value := Value + 1;", // 16
      "      end Inc;", // 17
      "      function Get return Integer is", // 18
      "      begin", // 19
      "         return Value;", // 20
      "      end Get;", // 21
      "   end Counter;", // 22
      "   task body Worker is", // 23
      "   begin", // 24
      "      accept Start (Value : Integer) do", // 25
      "         null;", // 26
      "      end Start;", // 27
      "   end Worker;", // 28
      "end Work;", // 29
    ].join("\n"));
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:Counter:2")).toMatchObject({ exported: true });
    expect(byKey.get("method:Inc:3")).toMatchObject({ exported: true });
    expect(byKey.get("method:Get:4")).toMatchObject({ exported: true });
    expect(byKey.get("class:Worker:8")).toMatchObject({ exported: true });
    expect(byKey.get("method:Start:9")).toMatchObject({ exported: true });
    expect(byKey.get("class:Counter:13")).toMatchObject({ exported: false });
    expect(byKey.get("method:Inc:14")).toMatchObject({ exported: false });
    expect(byKey.get("method:Get:18")).toMatchObject({ exported: false });
    expect(byKey.get("class:Worker:23")).toMatchObject({ exported: false });
    expect(f.defs.map((d) => d.name)).not.toContain("Value");
  });

  test("generic 形式部不登记、实例化与 renames 登记", () => {
    const f = parseFileSymbols("src/gen.ads", [
      "generic",
      "   type Element is private;",
      "   with procedure Process (Item : Element);",
      "   Size : Positive := 10;",
      "package Lists is",
      "   procedure Add (Item : Element);",
      "end Lists;",
      "package Int_Lists is new Lists;",
      "package Alias renames Lists;",
      "procedure Run renames Add;",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Lists")).toMatchObject({
      kind: "class", line: 5, exported: true,
    });
    expect(byName.get("Add")).toMatchObject({ kind: "function" });
    expect(byName.get("Int_Lists")).toMatchObject({
      kind: "class", exported: true,
    });
    expect(byName.get("Alias")).toMatchObject({ kind: "class" });
    expect(byName.get("Run")).toMatchObject({ kind: "function" });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Element");
    expect(names).not.toContain("Process");
    expect(names).not.toContain("Size");
    expect(f.refs.filter((r) => r.name === "Lists").map((r) => r.line))
      .toEqual([8, 9]);
  });

  test("注释/字符串/字符字面量不误报，命名关联与属性名不计", () => {
    const f = parseFileSymbols("src/main.adb", [
      "with Util;",
      "procedure Main is",
      "   procedure Drive is",
      "   begin",
      "      null;",
      "   end Drive;",
      "   X : Integer := 0;",
      "   S : String := \"Drive\";",
      "   C : Character := 'D';",
      "begin",
      "   -- Drive in comment",
      "   Drive;",
      "   Outer : loop",
      "      exit Outer when X > 16#FF#;",
      "   end loop Outer;",
      "   Util.Assist (Value => X);",
      "end Main;",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "Drive")).toEqual([
      expect.objectContaining({ line: 12, call: true }),
    ]);
    expect(f.refs.filter((r) => r.name === "Util").map((r) => r.line))
      .toEqual([16]);
    expect(f.refs.filter((r) => r.name === "Value")).toEqual([]);
  });

  test("多行签名、tagged/interface、overriding 与 child package", () => {
    const f = parseFileSymbols("src/m.ads", [
      "package M is", // 1
      "   function Scale (", // 2
      "      Value : Integer;", // 3
      "      Factor : Integer)", // 4
      "      return Integer;", // 5
      "   type Shape is abstract tagged null record;", // 6
      "   type Drawable is interface;", // 7
      "   overriding procedure Draw (S : Shape);", // 8
      "end M;", // 9
      "private package M.Config is", // 10
      "   procedure Load", // 11
      "      with Pre => True;", // 12
      "end M.Config;", // 13
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Scale")).toMatchObject({
      kind: "function", line: 2, exported: true,
    });
    expect(byName.get("Shape")).toMatchObject({ kind: "class" });
    expect(byName.get("Drawable")).toMatchObject({ kind: "class" });
    expect(byName.get("Draw")).toMatchObject({ kind: "function" });
    expect(byName.get("Config")).toMatchObject({
      kind: "class", line: 10, exported: true,
    });
    expect(byName.get("Load")).toMatchObject({
      kind: "function", line: 11, exported: true,
    });
    expect(f.imports).toEqual([]);
    expect(f.refs.filter((r) => r.name === "Config")).toEqual([]);
    expect(f.defs.map((d) => d.name)).not.toContain("Value");
  });

  test("同名按作用域区分只登记首个、separate subunit、谁调用谁", () => {
    const f = parseFileSymbols("src/p.ads", [
      "package P is",
      "   function Helper return Integer;",
      "   function Helper (X : Integer) return Integer;",
      "end P;",
      "package Q is",
      "   function Helper return Integer;",
      "end Q;",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "Helper").map((d) => d.line))
      .toEqual([2, 6]);
    const sub = parseFileSymbols("src/p-helper.adb", [
      "separate (P)",
      "procedure Helper is",
      "begin",
      "   null;",
      "end Helper;",
    ].join("\n"));
    expect(sub.defs).toEqual([
      expect.objectContaining({
        name: "Helper", kind: "function", exported: false,
      }),
    ]);
    const graph = new CodeGraph();
    graph.upsertFile("src/util.ads", MAIN);
    expect(graph.definitionsOf("Clamp")).toHaveLength(2);
    expect(graph.callersOf("Clamp").map((c) => c.enclosing))
      .toContain("Drive");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Clamp")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .ads/.adb/.ada", async () => {
    expect(() => parseFileSymbols("a.wasm", "program A\nend program A"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "program A\nend program A"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch430-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "util.ads"), MAIN);
      writeFileSync(join(dir, "extra.adb"), [
        "package body Extra is",
        "   function Assist2 return Integer is",
        "   begin",
        "      return 1;",
        "   end Assist2;",
        "end Extra;",
      ].join("\n"));
      writeFileSync(join(dir, "plain.ada"), [
        "package Plain is",
        "   function Assist3 return Integer;",
        "end Plain;",
      ].join("\n"));
      const out = await inspectCode(dir, "Assist2");
      expect(out).toContain("Assist2");
      const out3 = await inspectCode(dir, "Assist3");
      expect(out3).toContain("Assist3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
