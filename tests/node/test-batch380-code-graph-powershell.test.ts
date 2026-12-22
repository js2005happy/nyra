// 第 380 批守卫：代码图谱跨语言第二十三步 PowerShell（本地假仓库）。
// 覆盖：function/filter/class/enum/方法/alias/顶层变量定义与
// Export-ModuleMember 导出判定、Import-Module/using/点源/
// #Requires 导入边、块注释/here-string/引号不误报、命令位置
// 调用与 $变量引用口径（大小写不敏感）、inspect code 收
// .ps1/.psm1、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "#Requires -Modules Pester",
  "using namespace System.Collections.Generic",
  "using module ./lib/Widget.psm1",
  "Import-Module ./lib/util.psm1",
  "Import-Module Pester",
  ". ./lib/extra.ps1",
  ". $PSScriptRoot\\dyn.ps1",
  ". $other\\skip.ps1",
  "$script:MaxSize = 10",
  "$global:AppHome = 'C:\\app'",
  "$Limit = 3",
  "$env:PATH = 'x'",
  "class Base {",
  "}",
  "function Get-Widget {",
  "  param([string]$Name)",
  "  $tmp = $script:MaxSize",
  "  return (New-Object Widget)",
  "}",
  "function Invoke-Run {",
  "  Get-Widget -Name 'x'",
  "  $x = Get-Widget",
  "  get-widget | Out-Null",
  "  if (Get-Widget) { Write-Host Get-Widget }",
  "  Write-Host $MaxSize ${Limit} $script:MaxSize",
  "  $cmd = Get-Command Get-Widget",
  "  & Get-Widget",
  "  $w = [Widget]::new()",
  "  $w.Render()",
  "  $h = @{ Limit = 1 }",
  '  $s = "Get-Widget in string $MaxSize"',
  "  # Get-Widget comment",
  "  <# block Get-Widget #>",
  '  $here = @"',
  "Get-Widget in here-string",
  '"@',
  "}",
  "class Widget : Base {",
  "  [string] $Title",
  "  hidden [int] $Count",
  "  Widget() { $this.Render() }",
  "  [string] Render() { return $this.Title }",
  "  static [Widget] Create() { return [Widget]::new() }",
  "}",
  "enum Color { Red; Green }",
  "Set-Alias gw Get-Widget",
  "Export-ModuleMember -Function Get-Widget, Invoke-Run -Alias gw -Variable MaxSize",
  "Invoke-Run",
].join("\n");

describe("第380批 code graph PowerShell", () => {
  test("函数/类/枚举/方法/alias/变量定义与导出清单判定", () => {
    const f = parseFileSymbols("scripts/main.psm1", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    // Export-ModuleMember 清单收窄：MaxSize 在清单内，
    // AppHome/Limit 不在清单不算导出。
    expect(byName.get("MaxSize")).toMatchObject({ kind: "const", exported: true, line: 9 });
    expect(byName.get("AppHome")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("Limit")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("Get-Widget")).toMatchObject({ kind: "function", exported: true, line: 15 });
    expect(byName.get("Invoke-Run")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true, line: 38 });
    expect(byName.get("Base")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Render")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Create")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Color")).toMatchObject({ kind: "enum", exported: true });
    expect(byName.get("gw")).toMatchObject({ kind: "function", exported: true });
    // 类属性、枚举值、局部变量、$env: 不登记。
    expect(byName.get("Title")).toBeUndefined();
    expect(byName.get("Count")).toBeUndefined();
    expect(byName.get("Red")).toBeUndefined();
    expect(byName.get("tmp")).toBeUndefined();
    expect(byName.get("PATH")).toBeUndefined();
  });

  test("导入边：相对解析、裸模块与 namespace external、动态不登记", () => {
    const f = parseFileSymbols("scripts/main.psm1", MAIN);
    const bySpec = new Map(f.imports.map((i) => [`${i.line}:${i.specifier}`, i]));
    expect(bySpec.get("3:./lib/Widget.psm1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/Widget.psm1" });
    expect(bySpec.get("4:./lib/util.psm1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/util.psm1" });
    expect(bySpec.get("6:./lib/extra.ps1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/extra.ps1" });
    // $PSScriptRoot 前缀按本文件目录解析。
    expect(bySpec.get("7:$PSScriptRoot\\dyn.ps1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/dyn.ps1" });
    // 裸模块名、using namespace 不猜本地文件。
    expect(bySpec.get("5:Pester")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("1:Pester")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("2:System.Collections.Generic"))
      .toMatchObject({ external: true, resolvedFile: null });
    // $other 变量拼路径非字面量，不登记。
    expect(f.imports).toHaveLength(7);
  });

  test("引用：命令位置计调用、$变量计引用、裸参数词不计、大小写不敏感", () => {
    const f = parseFileSymbols("scripts/main.psm1", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // Get-Widget：直调/赋值 RHS/小写管道/if 条件/& 调用计
    // 调用，Get-Command 名字参数与 Set-Alias 目标计引用不算
    // 调用；Write-Host 裸参数、字符串、注释、块注释、
    // here-string 里的都不计。
    expect(refs("Get-Widget").map((r) => r.line)).toEqual([21, 22, 23, 24, 26, 27, 46]);
    expect(refs("Get-Widget").filter((r) => r.call)).toHaveLength(5);
    expect(refs("Get-Widget").find((r) => r.line === 26)).toMatchObject({ call: false });
    expect(refs("Get-Widget").find((r) => r.line === 21))
      .toMatchObject({ call: true, enclosing: "Invoke-Run" });
    // MaxSize：$script: 与裸 $ 都计，字符串内插值不计。
    expect(refs("MaxSize").map((r) => r.line)).toEqual([17, 25, 25]);
    // Limit：${Limit} 计，哈希键 Limit = 不计。
    expect(refs("Limit").map((r) => r.line)).toEqual([25]);
    // Widget：New-Object 类型名、[Widget] 字面量、静态方法
    // 返回类型与 [Widget]::new() 计；基类 Base 计。
    expect(refs("Widget").map((r) => r.line)).toEqual([18, 28, 43, 43]);
    expect(refs("Base").map((r) => r.line)).toEqual([38]);
    // Render：$this.Render() 计调用，$w.Render() 成员名不计。
    expect(refs("Render")).toEqual([
      expect.objectContaining({ line: 41, call: true }),
    ]);
    expect(refs("Invoke-Run")).toEqual([
      expect.objectContaining({ line: 48, call: true }),
    ]);
  });

  test("Allman 花括号/filter/脚本块变量/嵌套函数不登记", () => {
    const f = parseFileSymbols("a.ps1", [
      "$Limit = 3",
      "$Helper = { param($x) $x * $Limit }",
      "filter Select-Big { $_ -gt $Limit }",
      "function Get-Thing",
      "{",
      "  param(",
      "    [Widget]$Item,",
      "    [int]$Size = $Limit",
      "  )",
      "  function Inner-Hidden { Get-Thing }",
      "  & $Helper 2",
      "  if ($Size -eq $Limit) { Select-Big }",
      "}",
      "class Widget {",
      "  hidden [void] Secret() { }",
      "  [void] Open() { $this.Secret() }",
      "}",
      "Get-Thing -Size $Limit",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    // .ps1 无导出清单：函数/变量默认导出。
    expect(byName.get("Limit")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("Helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Select-Big")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Get-Thing")).toMatchObject({ kind: "function", exported: true, line: 4 });
    // 嵌套函数不登记；hidden 方法不导出。
    expect(byName.get("Inner-Hidden")).toBeUndefined();
    expect(byName.get("Secret")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("Open")).toMatchObject({ kind: "method", exported: true });
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // param 类型 [Widget] 与默认值 $Limit 照计，参数名不计。
    expect(refs("Widget").map((r) => r.line)).toEqual([7]);
    expect(refs("Limit").map((r) => r.line)).toEqual([2, 3, 8, 12, 18]);
    expect(refs("Helper")).toEqual([expect.objectContaining({ line: 11, call: true })]);
    expect(refs("Select-Big")).toEqual([expect.objectContaining({ line: 12, call: true })]);
    expect(refs("Secret")).toEqual([expect.objectContaining({ line: 16, call: true })]);
  });

  test("单引号转义/单引号 here-string/枚举类型字面量不误报", () => {
    const f = parseFileSymbols("a.ps1", [
      "function Get-Thing { }",
      "enum Color {",
      "  Red",
      "  Green = 2",
      "}",
      "function Invoke-Run {",
      "  $s = 'it''s Get-Thing'",
      "  $t = @'",
      "Get-Thing here",
      "'@",
      "  $c = [Color]::Red",
      "  try { Get-Thing } catch [Color] { Write-Host $_ }",
      "  switch (1) { 1 { Get-Thing } default { } }",
      "}",
      "Invoke-Run",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "Get-Thing").map((r) => r.line))
      .toEqual([12, 13]);
    // [Color] 字面量计引用，::Red 成员名与枚举值不计。
    expect(f.refs.filter((r) => r.name === "Color").map((r) => r.line))
      .toEqual([11, 12]);
    expect(f.defs.map((d) => d.name)).not.toContain("Red");
  });

  test("无清单模块变量默认不导出、通配清单全导出", () => {
    const f = parseFileSymbols("m.psm1", [
      "$script:Cache = @{}",
      "$global:Shared = 1",
      "function Foo { }",
      "function Bar { }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Cache")).toMatchObject({ exported: false });
    expect(byName.get("Shared")).toMatchObject({ exported: true });
    expect(byName.get("Foo")).toMatchObject({ exported: true });
    const g = parseFileSymbols("m.psm1",
      "function Foo { }\nExport-ModuleMember -Function *\n");
    expect(g.defs.find((d) => d.name === "Foo")?.exported).toBe(true);
  });

  test("Set/New-Variable 与多重赋值登记", () => {
    const f = parseFileSymbols("a.ps1", [
      "Set-Variable -Name Cache -Value @{}",
      "New-Variable -Name Count2 -Value 0 -Scope Global",
      "$a, $b = 1, 2",
      "Write-Host $Cache $Count2 $a $b",
    ].join("\n"));
    const names = f.defs.map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(["Cache", "Count2", "a", "b"]));
    expect(f.refs.map((r) => r.name)).toEqual(["Cache", "Count2", "a", "b"]);
  });

  test("谁调用谁与 Import-Module 路径索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("scripts/lib/util.psm1", "function Get-Widget { }");
    graph.upsertFile("scripts/main.psm1", MAIN);
    const callers = graph.callersOf("Get-Widget").map((c) => c.enclosing);
    expect(callers).toContain("Invoke-Run");
    const edge = graph.importsOf("scripts/main.psm1")
      .find((i) => i.specifier === "./lib/util.psm1");
    expect(edge?.inIndex).toBe("scripts/lib/util.psm1");
    expect(graph.importersOf("scripts/lib/util.psm1")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "def helper() {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "def helper() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .ps1/.psm1 文件、状态往返含 PowerShell 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-powershell-"));
    try {
      mkdirSync(join(dir, "scripts"));
      writeFileSync(join(dir, "scripts", "main.psm1"), MAIN);
      writeFileSync(join(dir, "extra.ps1"), "function Assist-Thing { }");
      const out = await inspectCode(dir, "Get-Widget");
      expect(out).toContain("Get-Widget");
      expect(out).toContain("main.psm1");
      const graph = new CodeGraph();
      graph.upsertFile("main.psm1", MAIN);
      graph.upsertFile("extra.ps1", "function Assist-Thing { }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("Get-Widget")).toHaveLength(1);
      expect(restored.definitionsOf("Assist-Thing")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
