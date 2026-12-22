// 第 376 批守卫：代码图谱跨语言第二十一步 Perl（本地假仓库）。
// 覆盖：package/sub/use constant/our/has/typeglob 定义与下划线
// 私有导出判定、use/require/extends 导入边、POD/heredoc/q 系/
// 正则不误报、$self-> 与限定调用引用、inspect code 收 .pl/.pm、
// 其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "package App::Widget;",
  "use strict;",
  "use warnings;",
  "use Carp qw(croak confess);",
  "use List::Util qw(sum max);",
  "use parent 'App::Base';",
  "use constant MAX_SIZE => 10;",
  "use constant {",
  "  MIN_SIZE => 1,",
  "  _SECRET => 2,",
  "};",
  "our $VERSION = '1.00';",
  "our @EXPORT_OK = qw(render helper);",
  "my $cache = {};",
  "sub new { my ($class, %args) = @_; return bless {}, $class; }",
  "sub render { my ($self) = @_; return $self->compute() + helper(1); }",
  "sub compute { return MAX_SIZE; }",
  "sub helper ($$) { return sum(@_); }",
  "sub _private { return 1; }",
  "sub run {",
  "  my $w = App::Widget->new;",
  "  my $x = $w->render();",
  "  my $y = helper $x;",
  "  croak 'bad' if $x > MAX_SIZE;",
  "  my %opts = (helper => 1, size => MAX_SIZE);",
  "  my $z = $opts{helper};",
  "  &helper;",
  "  return App::Widget::helper(2);",
  "}",
  "1;",
  "__END__",
  "=head1 NAME",
  "helper() in pod",
  "=cut",
].join("\n");

describe("第376批 code graph Perl", () => {
  test("package/sub/constant/our 定义与导出判定", () => {
    const f = parseFileSymbols("lib/App/Widget.pm", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true, line: 1 });
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("MIN_SIZE")).toMatchObject({ kind: "const", exported: true });
    // 下划线开头为私有约定，不算导出。
    expect(byName.get("_SECRET")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("VERSION")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("EXPORT_OK")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("new")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("render")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("_private")).toMatchObject({ kind: "function", exported: false });
    // my 词法变量不登记。
    expect(byName.get("cache")).toBeUndefined();
  });

  test("use/parent 导入边：qw 清单名、pragma 不登记", () => {
    const f = parseFileSymbols("lib/App/Widget.pm", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Carp")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("Carp")?.names.map((n) => n.local)).toEqual(["croak", "confess"]);
    expect(bySpec.get("List::Util")?.names.map((n) => n.local)).toEqual(["sum", "max"]);
    expect(bySpec.get("App::Base")?.names).toEqual([{ imported: "Base", local: "Base" }]);
    expect(bySpec.get("strict")).toBeUndefined();
    expect(bySpec.get("warnings")).toBeUndefined();
    expect(bySpec.get("constant")).toBeUndefined();
  });

  test("引用：$self->/限定/裸词/& 计、成员与哈希键不计", () => {
    const f = parseFileSymbols("lib/App/Widget.pm", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("compute")).toHaveLength(1);
    expect(refs("compute")[0]).toMatchObject({ call: true, enclosing: "render" });
    // helper：render 内直调、裸词 helper $x、&helper、限定调用。
    expect(refs("helper")).toHaveLength(4);
    expect(refs("helper").filter((r) => r.call)).toHaveLength(4);
    // render 只在定义与 @EXPORT_OK qw 清单出现，$w->render() 不计。
    expect(refs("render")).toHaveLength(0);
    expect(refs("MAX_SIZE")).toHaveLength(3);
    expect(refs("sum")).toHaveLength(1);
    expect(refs("croak")).toHaveLength(1);
    expect(refs("croak")[0]).toMatchObject({ call: true });
    // 包末段 App::Widget->new 计 Widget，限定段 App 不计。
    expect(refs("Widget")).toHaveLength(1);
  });

  test("require 模块/路径与 use 无清单登记末段", () => {
    const f = parseFileSymbols("main.pl", [
      "#!/usr/bin/perl",
      "use Helper qw(assist);",
      "use Foo::Bar;",
      "require 'lib/extra.pl';",
      "require Baz::Qux;",
      "sub helper { return assist(); }",
    ].join("\n"));
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Helper")?.names).toEqual([{ imported: "assist", local: "assist" }]);
    expect(bySpec.get("Foo::Bar")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("Foo::Bar")?.names).toEqual([{ imported: "Bar", local: "Bar" }]);
    expect(bySpec.get("lib/extra.pl"))
      .toMatchObject({ external: false, resolvedFile: "lib/extra.pl" });
    expect(bySpec.get("Baz::Qux")?.names).toEqual([{ imported: "Qux", local: "Qux" }]);
  });

  test("q 系/heredoc/正则/注释/POD 不误报", () => {
    const f = parseFileSymbols("main.pl", [
      "use Helper qw(assist);",
      "sub helper { return assist(); }",
      "my $s = q{helper() in q};",
      "my $t = qq(helper() in qq);",
      "my @w = qw(helper assist);",
      "my $re = qr/helper\\(\\d+\\)/;",
      "$s =~ s/helper/assist/g;",
      "$s =~ m{helper};",
      "$s =~ /helper/;",
      "my $doc = <<'EOF';",
      "helper() in heredoc",
      "EOF",
      "print helper(); # helper() comment",
      "my $n = $#w;",
      "helper $n;",
      "=pod",
      "helper() in pod",
      "=cut",
      "my $after = helper();",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs.map((r) => r.line)).toEqual([13, 15, 19]);
    expect(refs.filter((r) => r.call)).toHaveLength(3);
    expect(f.refs.filter((r) => r.name === "assist")).toHaveLength(1);
  });

  test("Moose has/extends/with 与 typeglob 别名", () => {
    const f = parseFileSymbols("lib/Thing.pm", [
      "package Thing;",
      "use Moose;",
      "extends 'App::Base';",
      "with 'App::Role';",
      "has 'size' => (is => 'ro', isa => 'Int');",
      "has name => (is => 'rw');",
      "has _cache => (is => 'lazy');",
      "sub helper { return 1; }",
      "*assist = \\&helper;",
      "sub run { my ($self) = @_; return $self->size + assist(); }",
      "1;",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("size")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("name")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("_cache")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("assist")).toMatchObject({ kind: "function", exported: true });
    const specs = f.imports.map((i) => i.specifier);
    expect(specs).toContain("App::Base");
    expect(specs).toContain("App::Role");
    // \&helper 是引用不是调用，assist() 是调用，$self->size 计引用。
    expect(f.refs.filter((r) => r.name === "helper"))
      .toEqual([expect.objectContaining({ line: 9, call: false })]);
    expect(f.refs.filter((r) => r.name === "assist" && r.call)).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(1);
  });

  test("匿名 sub/标签/变量同名不冒充", () => {
    const f = parseFileSymbols("a.pl", [
      "sub helper { return 1; }",
      "my $fn = sub { return helper(); };",
      "my $helper = 2;",
      "LOOP: for my $i (1..3) { next LOOP if $i == 2; }",
      "goto DONE;",
      "DONE: print helper();",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "helper" && r.call)).toHaveLength(2);
  });

  test("谁调用谁与 require 路径索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("lib/App/Widget.pm", WIDGET);
    graph.upsertFile("main.pl", "require 'lib/App/Widget.pm';\nsub main { return helper(); }");
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("render");
    expect(callers).toContain("run");
    const edge = graph.importsOf("main.pl")
      .find((i) => i.specifier === "lib/App/Widget.pm");
    expect(edge?.inIndex).toBe("lib/App/Widget.pm");
    expect(graph.importersOf("lib/App/Widget.pm")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "helper() { echo hi; }")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "helper() { echo hi; }"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .pl/.pm 文件、状态往返含 Perl 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-perl-"));
    try {
      writeFileSync(join(dir, "Widget.pm"), WIDGET);
      writeFileSync(join(dir, "main.pl"), "sub assist { return 1; }");
      const out = await inspectCode(dir, "render");
      expect(out).toContain("render");
      expect(out).toContain("Widget.pm");
      const graph = new CodeGraph();
      graph.upsertFile("Widget.pm", WIDGET);
      graph.upsertFile("main.pl", "sub assist { return 1; }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("render")).toHaveLength(1);
      expect(restored.definitionsOf("assist")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
