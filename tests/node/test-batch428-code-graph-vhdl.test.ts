// 第 428 批守卫：代码图谱跨语言第四十七步 VHDL
// （本地假仓库）。覆盖：entity/package/architecture/
// component/function/procedure/type/constant 定义与
// 导出、use/context 导入边、例化与选中名引用、大小写
// 不敏感、注释/字符串/字符与位串字面量不误报、多行
// 签名、protected/generate、inspect code 收
// .vhd/.vhdl、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "library ieee;", // 1
  "use ieee.std_logic_1164.all;", // 2
  "use work.util_pkg.clamp;", // 3
  "package util_pkg is", // 4
  "  constant WIDTH : natural := 8;", // 5
  "  type state_t is (IDLE, RUN, DONE);", // 6
  "  type packet_t is record", // 7
  "    data : std_logic_vector(WIDTH - 1 downto 0);", // 8
  "    valid : std_logic;", // 9
  "  end record;", // 10
  "  subtype byte_t is std_logic_vector(7 downto 0);", // 11
  "  function clamp(v : integer) return integer;", // 12
  "  procedure drive(signal s : out std_logic; v : std_logic);", // 13
  "  component counter is", // 14
  "    generic (W : natural := WIDTH);", // 15
  "    port (clk : in std_logic; q : out std_logic_vector(W - 1 downto 0));", // 16
  "  end component;", // 17
  "end package;", // 18
  "package body util_pkg is", // 19
  "  function clamp(v : integer) return integer is", // 20
  "  begin", // 21
  "    return v;", // 22
  "  end function;", // 23
  "end package body;", // 24
  "entity top is", // 25
  "  generic (DEPTH : natural := 16);", // 26
  "  port (clk : in std_logic; rst : in std_logic);", // 27
  "end entity;", // 28
  "architecture rtl of top is", // 29
  "  signal state : state_t := IDLE;", // 30
  "  signal cnt : integer := clamp(3);", // 31
  "begin", // 32
  "  u_cnt : entity work.counter", // 33
  "    generic map (W => WIDTH)", // 34
  "    port map (clk => clk, q => open);", // 35
  "  p_seq : process(clk)", // 36
  "  begin", // 37
  "    if rising_edge(clk) then", // 38
  "      state <= RUN;", // 39
  "    end if;", // 40
  "  end process;", // 41
  "end architecture;", // 42
].join("\n");

describe("第428批 code graph VHDL", () => {
  test("定义与导出：package/entity/architecture/component/type/constant", () => {
    const f = parseFileSymbols("src/top.vhd", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:util_pkg:4")).toMatchObject({ exported: true });
    expect(byKey.get("const:WIDTH:5")).toMatchObject({ exported: true });
    expect(byKey.get("enum:state_t:6")).toMatchObject({ exported: true });
    expect(byKey.get("class:packet_t:7")).toMatchObject({ exported: true });
    expect(byKey.get("type:byte_t:11")).toMatchObject({ exported: true });
    expect(byKey.get("function:clamp:12")).toMatchObject({ exported: true });
    expect(byKey.get("function:drive:13")).toMatchObject({ exported: true });
    expect(byKey.get("class:counter:14")).toMatchObject({ exported: true });
    expect(byKey.get("class:util_pkg:19")).toMatchObject({ exported: false });
    expect(byKey.get("function:clamp:20")).toMatchObject({ exported: false });
    expect(byKey.get("class:top:25")).toMatchObject({ exported: true });
    expect(byKey.get("class:rtl:29")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("clk");
    expect(names).not.toContain("data");
    expect(names).not.toContain("IDLE");
    expect(names).not.toContain("state");
    expect(names).not.toContain("u_cnt");
    expect(names).not.toContain("DEPTH");
  });

  test("引用：例化计调用、选中名照计、命名关联与标签不计", () => {
    const f = parseFileSymbols("src/top.vhd", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("WIDTH").map((r) => r.line)).toEqual([8, 15, 34]);
    expect(refs("top").map((r) => r.line)).toEqual([29]);
    expect(refs("state_t").map((r) => r.line)).toEqual([30]);
    expect(refs("clamp")).toEqual([
      expect.objectContaining({ line: 31, call: true, enclosing: "rtl" }),
    ]);
    expect(refs("counter")).toEqual([
      expect.objectContaining({ line: 33, call: true, enclosing: "rtl" }),
    ]);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "ieee.std_logic_1164", external: true,
        resolvedFile: null, names: [],
      }),
      expect.objectContaining({
        specifier: "work.util_pkg", external: true, resolvedFile: null,
        names: [{ imported: "clamp", local: "clamp" }],
      }),
    ]);
  });

  test("大小写不敏感：引用归一到定义名", () => {
    const f = parseFileSymbols("src/main.vhdl", [
      "PACKAGE P IS",
      "  FUNCTION Helper RETURN INTEGER;",
      "END PACKAGE;",
      "entity E is end entity;",
      "architecture RTL of E is",
      "  signal x : integer := HELPER;",
      "begin",
      "  x <= helper + 1;",
      "end architecture;",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Helper")).toMatchObject({
      kind: "function", line: 2, exported: true,
    });
    expect(f.refs.filter((r) => r.name === "Helper").map((r) => r.line))
      .toEqual([6, 8]);
  });

  test("use 多项跨行与 context 引用", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "context my_ctx is",
      "  library ieee;",
      "  use ieee.std_logic_1164.all;",
      "end context;",
      "context work.my_ctx;",
      "use work.alpha_pkg.helper,",
      "    work.beta_pkg.all;",
      "entity e is end entity;",
      "architecture rtl of e is",
      "  signal x : integer := helper(1);",
      "begin",
      "end architecture;",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "ieee.std_logic_1164", external: true, names: [],
      }),
      expect.objectContaining({
        specifier: "work.my_ctx", external: true,
        names: [{ imported: "my_ctx", local: "my_ctx" }],
      }),
      expect.objectContaining({
        specifier: "work.alpha_pkg", external: true,
        names: [{ imported: "helper", local: "helper" }],
      }),
      expect.objectContaining({
        specifier: "work.beta_pkg", external: true, names: [],
      }),
    ]);
    expect(f.defs.map((d) => d.name)).toContain("my_ctx");
    expect(f.defs.map((d) => d.name)).not.toContain("work");
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 10, call: true }),
    ]);
  });

  test("多行签名与多名 constant/alias/attribute：行号记首行", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package p is", // 1
      "  function scale(", // 2
      "    value : integer;", // 3
      "    factor : integer)", // 4
      "    return integer;", // 5
      "  constant A, B : natural := 1;", // 6
      "  alias byte_alias : integer is A;", // 7
      "  attribute keep : boolean;", // 8
      "end package;", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("scale")).toMatchObject({
      kind: "function", line: 2, exported: true,
    });
    expect(byName.get("A")).toMatchObject({ kind: "const", line: 6 });
    expect(byName.get("B")).toMatchObject({ kind: "const", line: 6 });
    expect(byName.get("byte_alias")).toMatchObject({ kind: "const" });
    expect(byName.get("keep")).toMatchObject({ kind: "const" });
    expect(f.defs.map((d) => d.name)).not.toContain("value");
    expect(f.refs.filter((r) => r.name === "A").map((r) => r.line))
      .toEqual([7]);
  });

  test("注释/字符串/字符与位串字面量不误报，属性名不计", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package p is",
      "  function helper return integer;",
      "end package;",
      "entity e is end entity;",
      "architecture rtl of e is",
      "  signal s : string := \"helper\";",
      "  signal b : bit := '1';",
      "  signal v : bit_vector(7 downto 0) := x\"FF\";",
      "  -- helper in comment",
      "  /* helper block */",
      "begin",
      "  p1 : process",
      "  begin",
      "    if b'event then",
      "      report \"x\";",
      "    end if;",
      "  end process;",
      "end architecture;",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "e").map((r) => r.line))
      .toEqual([5]);
  });

  test("protected 方法与 generate 例化", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package p is",
      "  type counter_t is protected",
      "    procedure inc;",
      "    impure function get return integer;",
      "  end protected;",
      "end package;",
      "package body p is",
      "  type counter_t is protected body",
      "    variable value : integer := 0;",
      "    procedure inc is",
      "    begin",
      "      value := value + 1;",
      "    end procedure;",
      "    impure function get return integer is",
      "    begin",
      "      return value;",
      "    end function;",
      "  end protected body;",
      "end package body;",
      "entity e is end entity;",
      "architecture rtl of e is",
      "  component sub is",
      "    port (clk : in bit);",
      "  end component;",
      "  signal clk : bit;",
      "begin",
      "  gen : for i in 0 to 3 generate",
      "    u : sub port map (clk => clk);",
      "  end generate;",
      "end architecture;",
    ].join("\n"));
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:counter_t:2")).toMatchObject({ exported: true });
    expect(byKey.get("method:inc:3")).toMatchObject({ exported: true });
    expect(byKey.get("method:get:4")).toMatchObject({ exported: true });
    expect(byKey.get("class:counter_t:8")).toMatchObject({ exported: false });
    expect(byKey.get("method:inc:10")).toMatchObject({ exported: false });
    expect(byKey.get("class:sub:22")).toMatchObject({ exported: false });
    expect(f.refs.filter((r) => r.name === "sub")).toEqual([
      expect.objectContaining({ line: 28, call: true }),
    ]);
  });

  test("同名按作用域区分、只登记首个", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package a_pkg is",
      "  function helper return integer;",
      "  function helper return integer;",
      "end package;",
      "package b_pkg is",
      "  function helper return integer;",
      "end package;",
      "configuration cfg of e is",
      "  for rtl",
      "  end for;",
      "end configuration;",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper").map((d) => d.line))
      .toEqual([2, 6]);
    expect(f.defs.find((d) => d.name === "cfg")).toMatchObject({
      kind: "class", exported: true,
    });
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.vhd", [
      "package p is",
      "  function helper(v : integer) return integer;",
      "  function main_fn return integer;",
      "end package;",
      "package body p is",
      "  function helper(v : integer) return integer is",
      "  begin",
      "    return 1;",
      "  end function;",
      "  function main_fn return integer is",
      "  begin",
      "    return helper(1);",
      "  end function;",
      "end package body;",
    ].join("\n"));
    expect(graph.definitionsOf("helper")).toHaveLength(2);
    expect(graph.callersOf("helper").map((c) => c.enclosing))
      .toContain("main_fn");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .vhd/.vhdl", async () => {
    expect(() => parseFileSymbols("a.wasm", "entity A is end entity;"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "entity A is end entity;"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch428-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "top.vhd"), MAIN);
      writeFileSync(join(dir, "Extra.vhdl"),
        "package extra_pkg is function assist2 return integer; end package;");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
