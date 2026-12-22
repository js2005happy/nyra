// 第 414 批守卫：代码图谱跨语言第四十步 Tact（本地假仓库）。
// 覆盖：contract/trait/struct/message/fun/const 定义、顶层全
// 导出与成员导出判定、import 整文件边、注释/字符串不误报、
// 字段标签/成员引用口径、多行签名、inspect code 收 .tact、
// 其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  'import "./helper.tact";', // 1
  'import "@stdlib/deploy";', // 2
  "const LIMIT: Int = 3;", // 3
  "struct Widget { amount: Int; owner: Address; }", // 4
  "message(0x123) Deposit { amount: Int; }", // 5
  "trait VaultTrait {", // 6
  "    virtual fun balance(): Int;", // 7
  "}", // 8
  "contract Vault with VaultTrait {", // 9
  "    total: Int;", // 10
  "    const FEE: Int = 1;", // 11
  "    init(owner: Address) { self.total = 0; }", // 12
  "    receive(msg: Deposit) { self.total = self.total + msg.amount + LIMIT; }", // 13
  '    receive("reset") { self.total = 0; }', // 14
  "    get fun balance(): Int { return self.total; }", // 15
  "    fun helper(amount: Int): Int { let w: Widget = Widget{amount: amount, owner: myAddress()}; return w.amount + assist(amount); }", // 16
  "}", // 17
  "fun assist(amount: Int): Int { return amount + LIMIT; }", // 18
  "extends fun double(self: Int): Int { return self * 2; }", // 19
  "native fun now(): Int;", // 20
  '// fun ghost() {} import "./fake.tact";', // 21
  'const NOTE: String = "fun phantom()";', // 22
].join("\n");

describe("第414批 code graph Tact", () => {
  test("contract/trait/struct/message/fun/const 定义与导出", () => {
    const f = parseFileSymbols("src/vault.tact", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("const:LIMIT:3")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Widget:4")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Deposit:5")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:VaultTrait:6")).toMatchObject({ exported: true });
    // trait 虚拟方法不导出，contract 内 get 方法导出，同名都登记。
    expect(byNameKind.get("method:balance:7")).toMatchObject({ exported: false });
    expect(byNameKind.get("class:Vault:9")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:FEE:11")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:init:12")).toMatchObject({ exported: true });
    // receive 重载只登记首个。
    expect(byNameKind.get("method:receive:13")).toMatchObject({ exported: true });
    expect(f.defs.filter((d) => d.name === "receive")).toHaveLength(1);
    expect(byNameKind.get("method:balance:15")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:helper:16")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:assist:18")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:double:19")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:now:20")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:NOTE:22")).toMatchObject({ exported: true });
    // 字段、存储变量、局部变量、参数、注释/字符串内不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("owner");
    expect(names).not.toContain("total");
    expect(names).not.toContain("ghost");
    expect(names).not.toContain("phantom");
  });

  test("导入边：相对路径解析候选、@stdlib 不猜、整文件无名字清单", () => {
    const f = parseFileSymbols("src/vault.tact", MAIN);
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "./helper.tact", resolvedFile: "src/helper.tact",
      external: false, names: [], reexport: false,
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "@stdlib/deploy", resolvedFile: null,
      external: true, names: [], reexport: false,
    });
  });

  test("引用：字段标签/成员不计，类型/with trait/裸调用计", () => {
    const f = parseFileSymbols("src/vault.tact", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("VaultTrait").map((r) => r.line)).toEqual([9]);
    expect(refs("Deposit")).toEqual([
      expect.objectContaining({ line: 13, enclosing: "receive" }),
    ]);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([13, 18]);
    expect(refs("Widget").map((r) => r.line)).toEqual([16, 16]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 16, call: true, enclosing: "helper" }),
    ]);
    expect(refs("amount")).toEqual([]);
    expect(refs("total")).toEqual([]);
  });

  test("变体：message 无操作码/asm/extends mutates/abstract/override", () => {
    const f = parseFileSymbols("src/lib.tact", [
      "message Ping { seq: Int; }",
      "asm fun raw(x: Int): Int;",
      "extends mutates fun bump(self: Int): Int { return self + 1; }",
      "trait Base {",
      "    abstract fun value(): Int;",
      "    virtual fun label(): String { return \"base\"; }",
      "}",
      "contract Impl with Base {",
      "    override fun value(): Int { return 1; }",
      "    external(msg: Ping) { }",
      "    bounced(msg: Ping) { }",
      "}",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Ping")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:raw")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:bump")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Base")).toMatchObject({ exported: true });
    // abstract/virtual/override 方法同名按所属 trait/contract 区分。
    expect(f.defs.filter((d) => d.name === "value")).toHaveLength(2);
    expect(f.defs.filter((d) => d.name === "value")
      .every((d) => d.kind === "method" && !d.exported)).toBe(true);
    expect(byNameKind.get("method:external")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:bounced")).toMatchObject({ exported: true });
    expect(f.refs.filter((r) => r.name === "Base").map((r) => r.line))
      .toEqual([8]);
    expect(f.refs.filter((r) => r.name === "Ping").map((r) => r.line))
      .toEqual([10, 11]);
  });

  test("多行签名：contract/struct/fun 跨行，行号记签名首行", () => {
    const f = parseFileSymbols("src/vault.tact", [
      "struct Widget {", // 1
      "    amount: Int;", // 2
      "    owner: Address;", // 3
      "}", // 4
      "contract Vault", // 5
      "    with Ownable", // 6
      "{", // 7
      "    get fun balance(", // 8
      "        amount: Int", // 9
      "    ): Int {", // 10
      "        return assist(amount);", // 11
      "    }", // 12
      "}", // 13
      "fun assist(amount: Int): Int { return amount; }", // 14
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class", line: 1 });
    expect(byName.get("Vault")).toMatchObject({ kind: "class", line: 5 });
    expect(byName.get("balance")).toMatchObject({
      kind: "method", line: 8, exported: true,
    });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 11, call: true, enclosing: "balance" }),
    ]);
    expect(f.defs.map((d) => d.name)).not.toContain("amount");
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/vault.tact", [
      "const LIMIT: Int = 3;",
      "fun assist(x: Int): Int { return x; }",
      "fun run(): Int {",
      "    // assist LIMIT",
      "    /* assist LIMIT */",
      '    let label: String = "assist LIMIT";',
      "    return assist(LIMIT);",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([7]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([7]);
  });

  test("导入变体：../ 相对、注释里的 import 不算", () => {
    const f = parseFileSymbols("src/sub/vault.tact", [
      'import "../helper.tact";',
      '// import "./fake.tact";',
      'import "@stdlib/ownable";',
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "../helper.tact", resolvedFile: "src/helper.tact",
      external: false,
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "@stdlib/ownable", external: true, resolvedFile: null,
    });
  });

  test("同行 contract 体成员照登记", () => {
    const f = parseFileSymbols("src/vault.tact",
      "contract Vault { const FEE: Int = 1; get fun balance(): Int { return 1; } fun hidden(): Int { return 2; } }");
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Vault")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("FEE")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("balance")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("hidden")).toMatchObject({ kind: "method", exported: false });
  });

  test("同名按 contract 区分，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/vault.tact", [
      'import "./helper.tact";',
      "contract Vault {",
      "    fun assist(x: Int): Int { return x; }",
      "    get fun render(): Int { return assist(1); }",
      "}",
      "contract Other {",
      "    fun assist(x: Int): Int { return x; }",
      "}",
    ].join("\n"));
    graph.upsertFile("src/helper.tact",
      "fun assist(x: Int): Int { return x; }");
    // 两个 contract 的 assist 与顶层 assist 各登记。
    expect(graph.definitionsOf("assist")).toHaveLength(3);
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(3);
    expect(restored.importsOf("src/vault.tact")
      .find((i) => i.specifier === "./helper.tact"))
      .toMatchObject({ external: false, resolvedFile: "src/helper.tact" });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .tact", async () => {
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-tact-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "vault.tact"), MAIN);
      writeFileSync(join(dir, "Extra.tact"),
        "fun assist2(): Int { return 1; }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.tact");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
