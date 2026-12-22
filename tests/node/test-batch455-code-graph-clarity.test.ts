// 第 455 批守卫：代码图谱跨语言第六十六步
// Clarity（本地假仓库）。
// 覆盖：use-trait/impl-trait 导入边、
// define-constant/data-var/map/token/trait
// 与 trait 方法、define-public/read-only/
// private 定义与导出、let 局部不登记、函数
// 调用与 contract-call? 目标计调用、变量
// 用法计引用、tuple 键标签不计、内建不计、
// 注释/字符串不误报、同名同 kind 只登记
// 首个、跨文件谁调用谁与状态往返、
// inspect code 收 .clar、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  ";; counter contract", // 1
  "(use-trait ft-trait .sip-010-trait.sip-010-trait)", // 2
  "(impl-trait .sip-010-trait.sip-010-trait)", // 3
  "(define-constant contract-owner tx-sender)", // 4
  "(define-constant err-owner-only (err u100))", // 5
  "(define-data-var counter uint u0)", // 6
  "(define-map balances principal uint)", // 7
  "(define-fungible-token vault-token)", // 8
  "(define-non-fungible-token badge uint)", // 9
  "(define-trait vault-trait", // 10
  "  ((deposit (uint) (response bool uint))", // 11
  "   (withdraw (uint) (response bool uint))))", // 12
  "(define-private (check-owner)", // 13
  "  (is-eq tx-sender contract-owner))", // 14
  "(define-read-only (get-counter)", // 15
  "  (var-get counter))", // 16
  "(define-public (increment (amount uint))", // 17
  "  (begin", // 18
  "    (asserts! (check-owner) err-owner-only)", // 19
  "    (var-set counter (+ (var-get counter) amount))", // 20
  "    (map-set balances tx-sender amount)", // 21
  "    (ok (get-counter))))", // 22
  "(define-public (deposit (amount uint))", // 23
  '  (let ((note "(define-public (phantom) (ok true))"))', // 24
  "    (contract-call? .other-vault increment amount)))", // 25
  ";; (define-public (ghost) (ok true))", // 26
].join("\n");

describe("batch455 code graph clarity", () => {
  test("定义与导出", () => {
    const f = parseFileSymbols("contracts/counter.clar", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:contract-owner")).toMatchObject(
      { line: 4, exported: true });
    expect(byName.get("const:counter")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("const:balances")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("const:vault-token")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("const:badge")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("interface:vault-trait")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("method:deposit")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("method:withdraw")).toMatchObject(
      { line: 12, exported: true });
    expect(byName.get("function:check-owner")).toMatchObject(
      { line: 13, exported: false });
    expect(byName.get("function:get-counter")).toMatchObject(
      { line: 15, exported: true });
    expect(byName.get("function:increment")).toMatchObject(
      { line: 17, exported: true });
    expect(byName.get("function:deposit")).toMatchObject(
      { line: 23, exported: true });
    expect(f.defs.some((d) => d.name === "note")).toBe(false);
    expect(f.defs.some((d) => d.name === "amount")).toBe(false);
    expect(f.defs.some((d) => d.name === "phantom")).toBe(false);
    expect(f.defs.some((d) => d.name === "ghost")).toBe(false);
  });

  test("use-trait 与 impl-trait 导入边", () => {
    const f = parseFileSymbols("contracts/counter.clar", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 2, specifier: ".sip-010-trait.sip-010-trait",
        resolvedFile: null, external: true,
        names: [{ imported: "sip-010-trait", local: "ft-trait" }],
      }),
      expect.objectContaining({
        line: 3, specifier: ".sip-010-trait.sip-010-trait",
        resolvedFile: null, external: true,
        names: [{ imported: "sip-010-trait", local: "sip-010-trait" }],
      }),
    ]);
  });

  test("引用口径：调用计调用，变量计引用", () => {
    const f = parseFileSymbols("contracts/counter.clar", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("increment")).toEqual([
      expect.objectContaining({ line: 25, call: true, enclosing: "deposit" }),
    ]);
    expect(ref("check-owner")).toEqual([
      expect.objectContaining({ line: 19, call: true, enclosing: "increment" }),
    ]);
    expect(ref("get-counter")).toEqual([
      expect.objectContaining({ line: 22, call: true, enclosing: "increment" }),
    ]);
    expect(ref("contract-owner").map((r) => r.line)).toEqual([14]);
    expect(ref("err-owner-only").map((r) => r.line)).toEqual([19]);
    expect(ref("counter").map((r) => r.line)).toEqual([16, 20, 20]);
    expect(ref("balances").map((r) => r.line)).toEqual([21]);
  });

  test("tuple 键标签与内建不计", () => {
    const f = parseFileSymbols("contracts/tuple.clar", [
      "(define-data-var counter uint u0)", // 1
      "(define-constant limits {counter: u100, other: u1})", // 2
      "(define-read-only (read-limits)", // 3
      "  (get counter limits))", // 4
    ].join("\n"));
    // {counter: ...} 键标签不计；(get counter ...)
    // 的 counter 是 tuple 键名位置，照计引用
    // （键名与变量同名遮蔽为登记残余）。
    expect(f.refs.filter((r) => r.name === "counter")
      .map((r) => r.line)).toEqual([4]);
    const g = parseFileSymbols("contracts/counter.clar", MAIN);
    for (const n of ["tx-sender", "var-get", "var-set", "map-set",
      "asserts!", "is-eq", "uint", "principal", "ok", "err",
      "contract-call?", "other-vault"]) {
      expect(g.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("同名同 kind 只登记首个", () => {
    const f = parseFileSymbols("contracts/dup.clar", [
      "(define-public (mint (amount uint)) (ok amount))", // 1
      "(define-public (mint (amount uint)) (ok amount))", // 2
      "(define-constant cap u10)", // 3
      "(define-constant cap u20)", // 4
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "cap")).toHaveLength(1);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("contracts/noise.clar", [
      ";; (use-trait ghost .ghost.ghost)", // 1
      '(define-constant note "(impl-trait .mirage.mirage)")', // 2
      "(use-trait real-trait .real.real-trait)", // 3
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier))
      .toEqual([".real.real-trait"]);
    expect(f.defs.map((d) => d.name)).toEqual(["note"]);
  });

  test("全 principal trait 来源", () => {
    const f = parseFileSymbols("contracts/full.clar", [
      "(impl-trait 'SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9.nft-trait.nft-trait)",
    ].join("\n"));
    expect(f.imports[0]).toMatchObject({
      specifier:
        "SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9.nft-trait.nft-trait",
      external: true, resolvedFile: null,
      names: [{ imported: "nft-trait", local: "nft-trait" }],
    });
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("contracts/counter.clar", MAIN);
    graph.upsertFile("contracts/other.clar", [
      "(define-public (run)",
      "  (contract-call? .counter increment u1))",
    ].join("\n"));
    expect(graph.definitionsOf("counter")).toHaveLength(1);
    expect(graph.callersOf("increment").map((c) => c.file).sort())
      .toEqual(["contracts/counter.clar", "contracts/other.clar"]);
    expect(graph.calleesOf("contracts/counter.clar", "deposit"))
      .toEqual(["increment"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("counter")).toHaveLength(1);
    expect(restored.importsOf("contracts/counter.clar")
      .find((i) => i.specifier === ".sip-010-trait.sip-010-trait"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("拒绝其余扩展名，inspect code 收 .clar", async () => {
    expect(() => parseFileSymbols("a.carp", "(define x 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(define x 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch455-"));
    try {
      mkdirSync(join(dir, "contracts"), { recursive: true });
      writeFileSync(join(dir, "contracts", "counter.clar"), MAIN);
      expect(await inspectCode(dir, "counter")).toContain("counter");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
