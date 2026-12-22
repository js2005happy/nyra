// 第 346 批守卫：代码图谱跨语言第六步 PHP（本地假仓库）。
// 覆盖：类/接口/trait/枚举/函数/方法/const 定义与默认导出标记、
// use/分组 use/use function/use const 与 require/include 导入、
// 引用与谁调用谁（$this->/self:: 计、$w->/Util:: 成员不计）、
// heredoc/nowdoc/# 注释/字符串/混排 HTML 不误报、属性行与
// 匿名类/闭包不冒充定义、inspect code 收 .php、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "<?php",
  "declare(strict_types=1);",
  "namespace Example;",
  "const MAX_SIZE = 10;",
  "function make_widget(): Widget { return new Widget(MAX_SIZE); }",
  "final class Widget {",
  "    public const VERSION = '1';",
  "    private const SECRET = 'x';",
  "    public function __construct(private int $size) {}",
  "    public function render(): int { return $this->helper($this->size); }",
  "    private function helper(int $x): int { return $x + 1; }",
  "    public static function create(): static { return new static(); }",
  "    function legacy() { return 1; }",
  "}",
  "interface Runner {",
  "    public function run(): int;",
  "}",
  "trait Loggable {",
  "    public function log(): void {}",
  "}",
  "enum Mode { case On; case Off; }",
  "abstract class Base {}",
  "readonly class Point {",
  "    public function __construct(public int $x) {}",
  "}",
].join("\n");

const MAIN = [
  "<?php",
  "namespace App;",
  "use Example\\Widget;",
  "use Example\\{Runner, Mode as ModeAlias};",
  "use function Example\\make_widget;",
  "use const Example\\MAX_SIZE;",
  "require_once __DIR__ . '/bootstrap.php';",
  "require 'vendor/autoload.php';",
  "$w = new Widget(3);",
  '$s = "helper 在字符串里不算";',
  "$t = <<<EOT",
  "helper 在 heredoc 里也不算",
  "EOT;",
  "# helper 在注释里不算",
  "$a = $w->render();",
  "$b = make_widget();",
  "$c = MAX_SIZE;",
  "$d = ModeAlias::On;",
].join("\n");

describe("batch346 code graph php", () => {
  test("定义解析：类/接口/trait/枚举/函数/方法/const 与默认导出标记", () => {
    const f = parseFileSymbols("src/Widget.php", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["MAX_SIZE", "const", true],
      ["make_widget", "function", true],
      ["Widget", "class", true],
      ["VERSION", "const", true],
      ["SECRET", "const", false],
      ["__construct", "method", true],
      ["render", "method", true],
      ["helper", "method", false],
      ["create", "method", true],
      ["legacy", "method", true],
      ["Runner", "interface", true],
      ["run", "method", true],
      ["Loggable", "class", true],
      ["log", "method", true],
      ["Mode", "enum", true],
      ["Base", "class", true],
      ["Point", "class", true],
      ["__construct", "method", true],
    ]);
  });

  test("use/分组/function/const 与 require/include 导入：无 autoload 不猜、__DIR__ 解析候选", () => {
    const f = parseFileSymbols("src/Main.php", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["Example\\Widget", true, null, [{ imported: "Widget", local: "Widget" }]],
      ["Example\\Runner", true, null, [{ imported: "Runner", local: "Runner" }]],
      ["Example\\Mode", true, null, [{ imported: "Mode", local: "ModeAlias" }]],
      ["Example\\make_widget", true, null, [{ imported: "make_widget", local: "make_widget" }]],
      ["Example\\MAX_SIZE", true, null, [{ imported: "MAX_SIZE", local: "MAX_SIZE" }]],
      ["./bootstrap.php", false, "src/bootstrap.php", []],
      ["vendor/autoload.php", true, null, []],
    ]);
  });

  test("引用与谁调用谁：直接调用计、对象/静态成员不冒充、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.php": WIDGET, "src/Main.php": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.php", "render"],
    ]);
    expect(g.calleesOf("src/Widget.php", "render")).toEqual(["helper"]);
    expect(g.referencesOf("Widget").filter((r) => r.file === "src/Main.php")).toHaveLength(1);
    expect(g.referencesOf("Mode").filter((r) => r.file === "src/Main.php")).toHaveLength(1);
    expect(g.callersOf("make_widget").map((c) => c.file)).toEqual(["src/Main.php"]);
  });

  test("$this->/self::/static::/parent:: 调用计引用，变量不冒充", () => {
    const src = [
      "<?php",
      "class Base {",
      "    protected function helper(): int { return 1; }",
      "    protected static function make(): int { return 2; }",
      "}",
      "class Sub extends Base {",
      "    public function run(): int {",
      "        $helper = 3;",
      "        return $this->helper() + self::make() + static::make() + parent::helper() + $helper;",
      "    }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Sub.php", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([[9, true, "run"], [9, true, "run"]]);
    expect(f.refs.filter((r) => r.name === "make")).toHaveLength(2);
  });

  test("trait use 登记、闭包 use 不算导入、裸调用不冒充定义", () => {
    const src = [
      "<?php",
      "use Vendor\\Loggable;",
      "class A {",
      "    use Loggable;",
      "    public function run(): int {",
      "        $y = 1;",
      "        $f = function ($x) use ($y) { return $x + $y; };",
      "        return helper();",
      "    }",
      "    private function helper(): int { return 1; }",
      "}",
      "function helper(): int { return 2; }",
    ].join("\n");
    const f = parseFileSymbols("src/A.php", src);
    expect(f.imports.map((i) => i.specifier)).toEqual(["Vendor\\Loggable", "Loggable"]);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("属性行方法认、匿名类与箭头函数不冒充定义", () => {
    const src = [
      "<?php",
      "#[Route('/api')]",
      "class Controller {",
      "    #[Route('/index', methods: ['GET'])]",
      "    public function index(): int { return $this->helper(); }",
      "    #[Route('/show')] public function show(): int { return 1; }",
      "    private function helper(): int {",
      "        $g = fn($x) => $x + 1;",
      "        $o = new class extends Controller {};",
      "        return $g(1);",
      "    }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Controller.php", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["Controller", "class"],
      ["index", "method"],
      ["show", "method"],
      ["helper", "method"],
    ]);
  });

  test("heredoc/nowdoc/# 注释/混排 HTML 不误报", () => {
    const src = [
      "<html>helper 在 HTML 里不算</html>",
      "<?php",
      "class A {",
      "    public function run(): int {",
      "        $s = <<<'TXT'",
      "        helper 在 nowdoc 里不算",
      "        TXT;",
      "        # helper 在注释里不算",
      "        return $this->helper();",
      "    }",
      "    private function helper(): int { return 1; }",
      "}",
      "?>",
      "<p>helper 还是 HTML</p>",
    ].join("\n");
    const f = parseFileSymbols("src/A.php", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .php 文件、状态往返含 PHP 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch346-"));
    try {
      writeFileSync(join(dir, "Widget.php"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("Widget.php");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.php": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
