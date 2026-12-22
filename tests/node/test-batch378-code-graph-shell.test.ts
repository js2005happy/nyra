// 第 378 批守卫：代码图谱跨语言第二十二步 Shell（本地假仓库）。
// 覆盖：function/name()/alias/顶层赋值/export/readonly/declare
// 定义与下划线私有导出判定、source/. 导入边、注释/引号/heredoc
// 不误报、命令位置调用与 $变量引用口径、inspect code 收
// .sh/.bash、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "#!/usr/bin/env bash",
  "source ./lib/util.sh",
  ". lib/extra.sh",
  "source bare.sh",
  'source "/abs/path.sh"',
  'source "$(dirname "$0")/dyn.sh"',
  "MAX_SIZE=10",
  "export APP_HOME=/opt/app",
  "readonly LIMIT=3",
  "declare -A CACHE=()",
  "_secret=1",
  "helper() {",
  "  local tmp=$MAX_SIZE",
  '  compute "$tmp"',
  "}",
  "function compute { echo $((MAX_SIZE + LIMIT)); }",
  "function run() {",
  "  helper arg",
  "  if helper; then echo ok; fi",
  "  x=$(helper)",
  "  y=`helper`",
  "  echo helper MAX_SIZE",
  "  echo $helper ${MAX_SIZE} ${#CACHE[@]}",
  "  trap helper EXIT",
  "  FOO=bar helper",
  "  helper | compute",
  "  cat <<EOF",
  "helper in heredoc $MAX_SIZE",
  "EOF",
  "  echo 'helper in sq' \"helper in dq\" # helper comment",
  "}",
  "alias ll='ls -la'",
  "_private() { helper; }",
  "run",
].join("\n");

describe("第378批 code graph Shell", () => {
  test("函数/alias/赋值定义与导出判定", () => {
    const f = parseFileSymbols("scripts/main.sh", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: true, line: 7 });
    expect(byName.get("APP_HOME")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("CACHE")).toMatchObject({ kind: "const", exported: true });
    // 下划线开头为私有约定，不算导出。
    expect(byName.get("_secret")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true, line: 12 });
    expect(byName.get("compute")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("run")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("ll")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("_private")).toMatchObject({ kind: "function", exported: false });
    // local 变量不登记。
    expect(byName.get("tmp")).toBeUndefined();
  });

  test("source/. 导入边：相对解析、裸名与绝对 external、动态不登记", () => {
    const f = parseFileSymbols("scripts/main.sh", MAIN);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("./lib/util.sh"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/util.sh" });
    expect(bySpec.get("lib/extra.sh"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/extra.sh" });
    // 裸名走 PATH、绝对路径不猜本地文件。
    expect(bySpec.get("bare.sh")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("/abs/path.sh")).toMatchObject({ external: true, resolvedFile: null });
    // $ 变量/命令替换拼路径非字面量，不登记。
    expect(f.imports).toHaveLength(4);
  });

  test("引用：命令位置计调用、$变量计引用、裸参数词不计", () => {
    const f = parseFileSymbols("scripts/main.sh", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // helper：run 内直调/if/$( )/反引号/环境前缀/管道/_private 内，
    // trap 计引用不算调用；echo 参数、$helper 变量、heredoc、
    // 引号与注释里的都不计。
    expect(refs("helper").map((r) => r.line)).toEqual([18, 19, 20, 21, 24, 25, 26, 33]);
    expect(refs("helper").filter((r) => r.call)).toHaveLength(7);
    expect(refs("helper").find((r) => r.line === 24)).toMatchObject({ call: false });
    expect(refs("compute").map((r) => r.line)).toEqual([14, 26]);
    expect(refs("compute")[0]).toMatchObject({ call: true, enclosing: "helper" });
    // MAX_SIZE：$MAX_SIZE、算术内、${MAX_SIZE} 计引用，
    // echo 裸参数与 heredoc 内不计。
    expect(refs("MAX_SIZE").map((r) => r.line)).toEqual([13, 16, 23]);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([16]);
    expect(refs("CACHE").map((r) => r.line)).toEqual([23]);
    expect(refs("run")).toEqual([expect.objectContaining({ line: 34, call: true })]);
  });

  test("连字符函数名/case/for/数组/算术/进程替换口径", () => {
    const f = parseFileSymbols("a.bash", [
      "MAX=5",
      "my-helper() { echo hi; }",
      "helper() { echo hi; }",
      "run() {",
      "  local MAX=1",
      "  declare inner=2",
      "  for helper in a b; do echo $helper; done",
      "  case $1 in",
      "    helper) echo x ;;",
      "    *) my-helper ;;",
      "  esac",
      "  arr=(helper MAX)",
      "  echo ${arr[0]} $((MAX - 1)) $((1 << MAX))",
      "  ((MAX++))",
      "  diff <(helper) >(my-helper)",
      "  export -f helper",
      "  type my-helper",
      "  [[ $MAX -gt 1 ]] && helper",
      "}",
      "run",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("my-helper")).toMatchObject({ kind: "function", exported: true });
    // 函数内 declare 默认 local、for 变量不登记。
    expect(byName.get("inner")).toBeUndefined();
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // case 模式 helper) 与数组元素、for 变量、$helper 都不计；
    // 进程替换、export -f、[[ ]] 后 && 计。
    expect(refs("helper").map((r) => r.line)).toEqual([15, 16, 18]);
    expect(refs("helper").filter((r) => r.call)).toHaveLength(2);
    expect(refs("my-helper").map((r) => r.line)).toEqual([10, 15, 17]);
    // 算术移位 << 不是 heredoc，MAX 照计。
    expect(refs("MAX").map((r) => r.line)).toEqual([13, 13, 14, 18]);
  });

  test("多行引号/heredoc 缩进定界/注释词首口径不误报", () => {
    const f = parseFileSymbols("a.sh", [
      "helper() { echo hi; }",
      "run() {",
      "  x='multi",
      "helper in string",
      "line'",
      '  y="double',
      "helper in double",
      'line"',
      "  cat <<-'EOF'",
      "\thelper in heredoc",
      "\tEOF",
      "  echo a#b ${#x} $#",
      "  helper # trailing comment",
      "}",
      "run",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper").map((r) => r.line)).toEqual([13]);
  });

  test("顶层多赋值与环境前缀赋值区分", () => {
    const f = parseFileSymbols("a.sh", [
      "helper() { echo hi; }",
      "A=1 B=2",
      "C=3 helper",
      "export D=4 E=5",
      "helper",
    ].join("\n"));
    const names = f.defs.map((d) => d.name);
    expect(names).toContain("A");
    expect(names).toContain("B");
    // C=3 helper 是环境前缀，不登记 C；helper 计调用。
    expect(names).not.toContain("C");
    expect(names).toContain("D");
    expect(names).toContain("E");
    expect(f.refs.filter((r) => r.name === "helper" && r.call)).toHaveLength(2);
  });

  test("谁调用谁与 source 路径索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("scripts/lib/util.sh", "helper() { echo hi; }");
    graph.upsertFile("scripts/main.sh", MAIN);
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("run");
    expect(callers).toContain("_private");
    const edge = graph.importsOf("scripts/main.sh")
      .find((i) => i.specifier === "./lib/util.sh");
    expect(edge?.inIndex).toBe("scripts/lib/util.sh");
    expect(graph.importersOf("scripts/lib/util.sh")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "function helper { }")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "function helper { }"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .sh/.bash 文件、状态往返含 Shell 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-shell-"));
    try {
      mkdirSync(join(dir, "scripts"));
      writeFileSync(join(dir, "scripts", "main.sh"), MAIN);
      writeFileSync(join(dir, "extra.bash"), "assist() { echo hi; }");
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("main.sh");
      const graph = new CodeGraph();
      graph.upsertFile("main.sh", MAIN);
      graph.upsertFile("extra.bash", "assist() { echo hi; }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("helper")).toHaveLength(1);
      expect(restored.definitionsOf("assist")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
