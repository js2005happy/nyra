// src/codeGraph.ts — 代码图谱/符号检索（第 144 批，缺口第四梯队）。
//
// 审计：repoMap 只抽签名拼文本（无定义定位/引用/导入关系），LSP 符号
// 查询依赖外部语言服务器进程。本模块补本地零依赖符号索引：定义、
// 引用、调用、导入关系 + 内容哈希增量更新 + 谁调用谁查询。
//
// 纪律：正则启发式（同 repoMap，不引 tree-sitter），宁可少报不可错报——
// 注释/字符串先剥离再扫引用；拿不准的构造跳过。引用归属的 enclosing
// 定义按「同文件最近的前置定义」近似并明示 approximate，不冒充 AST
// 精确作用域。支持 TS/JS、Python、Go（第 341 批）、Rust
// （第 342 批）、Java（第 343 批）、Kotlin（第 344 批）、
// C#（第 345 批）、PHP（第 346 批）、Ruby（第 347 批）、
// Swift（第 348 批）、Scala（第 350 批）、Dart（第 355 批）、
// Lua（第 357 批）、Elixir（第 359 批）、Erlang
// （第 360 批）、Haskell（第 362 批）、Clojure
// （第 364 批）、OCaml（第 366 批）、R
// （第 368 批）、Julia（第 370 批）、C
// （第 372 批）、C++（第 374 批）、Perl
// （第 376 批）、Shell（第 378 批）、PowerShell
// （第 380 批）、Groovy（第 382 批）、Zig
// （第 384 批）、Nim（第 386 批）、Crystal
// （第 388 批）、D（第 390 批）与 V
// （第 392 批跨语言第二十九步），其余扩展名
// 明示拒绝。Go 包路径无
// go.mod 模块名不猜本地目录，导入边只登记包路径与本地名
// （external、resolvedFile 为 null）；type/const/var 分组块内
// 条目、接收者方法调用（s.Method()）未做。Rust use 路径无
// Cargo/mod 树不猜本地文件（crate/self/super 同样 external、
// resolvedFile 为 null）；内联 mod 内定义、trait 关联项、
// #[macro_export] 导出标记、点方法调用（s.method()）未做，
// 路径限定调用（util::helper()）计引用。Java 包路径无源码根
// 不猜本地文件（导入边 external、resolvedFile 为 null）；
// 枚举常量、注解元素默认值、点方法调用（w.render() 与
// Util.helper() 的成员名）未做，this/super 方法调用计引用。
// Kotlin 包路径无源码根不猜本地文件（导入边 external、
// resolvedFile 为 null）；枚举条目、次构造器、属性访问器、
// 字符串模板内引用、点方法调用未做，this/super 调用计引用；
// 默认可见即导出，private/protected/internal 不算导出。
// C# 命名空间无项目引用不猜本地文件（using 边 external、
// resolvedFile 为 null，普通/static using 不登记本地名、
// 别名 using 登记）；枚举成员、属性/事件/索引器/运算符、
// 插值字符串洞内引用、点方法调用未做，this/base 调用计引用；
// 导出认 public。PHP 命名空间无 Composer autoload 映射不猜
// 本地文件（use 边 external、resolvedFile 为 null；字面量
// require/include 只登记路径，__DIR__ 相对路径才解析候选）；
// 枚举 case、属性/构造器提升参数、define() 常量、字符串
// 插值洞内引用、点方法（$w->render()）与静态成员
// （Util::helper()）未做，$this->/self::/static::/parent::
// 调用计引用；顶层定义默认导出，方法/类 const 认 public
// 或无修饰（默认 public）；函数/类名大小写不敏感口径未做。
// Ruby 无 $LOAD_PATH/gem 解析不猜本地文件（require 边 external、
// resolvedFile 为 null，require_relative 才解析相对候选并补 .rb）；
// private/protected 可见性段追踪、define_method/alias、字符串
// 插值洞内引用、正则字面量剥离、点方法调用（w.render()）未做，
// self. 方法调用计引用；导出认默认可见（private def 不算），
// 符号/标签/实例变量不计引用。Swift 无模块映射不猜本地文件
// （import 边 external、resolvedFile 为 null，@_exported import
// 为再导出）；枚举 case、属性/下标细节、字符串插值洞内引用、
// 点方法调用（w.render()）未做，self/Self/super 调用计引用；
// 导出认 public/open，参数标签与属性名不计引用。Scala 无
// 构建工具包映射不猜本地文件（import/export 边 external、
// resolvedFile 为 null，export 为再导出）；枚举 case、
// extension 块外细节、字符串插值洞内引用、点方法调用
// （w.render()）未做，this/super 调用计引用；默认可见即
// 导出，private/protected（含作用域限定）不算，命名参数
// 标签与注解名不计引用。Dart 相对 URI 按本文件目录解析候选，
// dart:/package: 无 pubspec 包映射不猜本地文件（external、
// resolvedFile 为 null）；枚举值、字段/属性细节、字符串插值洞
// 内引用、点方法与级联调用（w.render()/w..render()）未做，
// this/super 调用计引用；导出认非下划线开头（下划线为库私有），
// 命名参数标签与注解名不计引用。Lua 无 package.path 解析不猜
// 本地文件（require/dofile/loadfile 边 external、resolvedFile
// 为 null，local 赋值才登记本地名）；元表/类模拟、表字段函数
// （{ run = function() end }）、字符串调用参数、点/冒号成员
// 调用（w.render()/w:render()）未做，self: 方法调用计引用；
// 全局 function 与表方法认导出，local function 不算，
// 全大写赋值按 const 计，表构造键与 goto 标签不计引用。
// Elixir 无 Mix 项目映射不猜本地文件（alias/import/require/use
// 边 external、resolvedFile 为 null，import 只登记 only: 名）；
// defimpl/结构体字段、字符串插值洞内引用、远程调用成员名
// （Mod.helper()）未做，模块末段与裸调用计引用；def/defmacro/
// defguard/defdelegate 认导出，defp/defmacrop/defguardp 不算，
// 模块属性按 const 计（不导出），原子/关键字键/@spec 行不计引用。
// Erlang 无 rebar3/OTP 应用映射不猜本地文件（-import/-behaviour
// 边 external、resolvedFile 为 null，-include 相对路径才解析
// 候选、-include_lib 不猜）；多行函数头、记录字段、宏展开、
// 远程调用成员名（mod:helper()）未做，本地调用/fun 引用/宏/
// 记录名计引用、裸原子不计；导出认 -export 清单（export_all
// 全导出），-record/-type 认 -export_type，-define 按 const 计。
// Haskell 无 Cabal/Stack 包映射不猜本地文件（import 边 external、
// resolvedFile 为 null，qualified/as/hiding/清单名登记口径见
// 导入分支）；导出认 module 导出清单（无清单全导出、无 module
// 头只导出 main），data 构造器/记录字段、instance 方法实现、
// 运算符定义、准引用（QuasiQuotes）未做，限定成员名
// （Map.lookup 的 lookup）不计、限定段计，记录标签与签名首名
// 不计引用；应用调用按表达式位置启发式判定。
// Clojure 无 deps.edn/Leiningen classpath 映射不猜本地文件
// （ns 的 :require/:use/:import 与独立 require/use/import 边
// external、resolvedFile 为 null，:as 别名与 :refer 名登记
// 本地名）；.cljs/.cljc、#_ 丢弃形式、defrecord 方法实现、
// 绑定/参数名同名误报、命名空间限定成员名（bar/helper 的
// helper）未做，限定段 bar 计引用；导出认默认公开
// （defn-、^:private 与 {:private true} 不算），关键字/
// 引号符号不计引用，#'helper 计引用不算调用。
// OCaml 无 dune/opam 库映射不猜本地文件（open/include/
// module 别名边 external、resolvedFile 为 null，登记模块
// 末段本地名）；.mli 接口文件、module struct 内缩进定义、
// 构造器/记录字段、functor 参数、PPX 扩展内引用、限定
// 成员名（Helpers.helper 的 helper）未做，限定段 Helpers
// 计引用；顶层定义默认导出（.mli 收窄未知不猜），标签
// ~name/?name 与多态变体 `Foo 不计引用，应用调用按表达式
// 位置启发式判定、管道 |> helper 计调用。R 无包库路径解析
// 不猜本地文件（library/require/requireNamespace 边 external、
// resolvedFile 为 null，登记包名本地名；source 字面量相对
// 路径按本文件目录解析候选）；NAMESPACE 导出清单/roxygen
// @export、S3 方法与普通点名函数区分、box::use 与
// import::from、反引号名、右赋值 -> name、参数/局部变量
// 同名遮蔽未做，顶层赋值默认导出、点开头不算（包内约定），
// pkg::helper 成员名/$ 字段/@ 槽位/命名参数标签/%op% 运算
// 符名不计、包名计，管道 %>% 与 |> 目标计调用。Julia 无
// Project.toml/Manifest 包映射不猜本地文件（using/import 边
// external、resolvedFile 为 null，相对模块 .Helpers 同样不猜；
// include 字面量相对路径按本文件目录解析候选）；导出认
// export/public 清单（无清单默认导出），同名多方法只登记
// 首个，运算符定义、@enum 值、字符串插值洞内引用、限定
// 成员名（Helpers.helper 的 helper）未做，限定段计，管道
// |> helper、广播 helper.(xs)、宏 @helper 计调用，符号
// :name/关键字标签/for 与 catch 变量/赋值目标不计引用。
// C 的 #include <...> 无 include 路径不猜本地文件（external、
// resolvedFile 为 null），#include "..." 按本文件目录解析
// 候选，宏 include 不登记；条件编译不求值（#ifdef 块内定义
// 照登记）、K&R 函数定义、函数指针返回类型、枚举值/结构体
// 字段定义、局部变量同名遮蔽未做，函数/变量导出认非 static，
// 类型/宏导出认在头文件（.h），成员访问 w.helper/w->helper、
// 指定初始化 .size、标签与声明符名不计引用。C++ 同走
// #include 口径（无编译数据库/include 路径不猜本地文件）；
// namespace/class 内成员按作用域栈登记，方法导出认 public
// 段（struct 默认 public、class 默认 private），匿名
// namespace 与 static 不导出、命名空间 const/constexpr
// 内部链接不导出；模板实参/特化、运算符重载名、lambda
// 捕获与参数细节、using 声明的来源解析未做，成员
// w.render()/w->render() 不计、this->render() 与限定
// ns::helper()/Widget::render() 计引用，原始字符串与
// 数字分隔符先剥离/识别不误报。Perl 无 @INC 映射不猜本地
// 文件（use/require 模块边 external、resolvedFile 为 null，
// qw 清单名登记本地名、无清单登记包末段，use parent/base
// 与 extends/with 登记父类末段，require 字面量路径按本文件
// 目录解析候选）；导出认非下划线开头（下划线为私有约定，
// @EXPORT 清单收窄未做），package 末段按 class、sub 按
// function、use constant/our 变量按 const、Moose has 按
// method 登记，my/state 词法变量、匿名 sub、类型球别名
// 以外构造未做；POD/heredoc/q 系字面量/正则先剥离，裸
// 关键字与内建函数不计引用，$self->method() 计引用，
// $obj->method()/Foo::Bar->method() 成员名、哈希键、标签
// 不计，限定调用 Foo::helper() 与包末段计，&helper 与
// 裸词调用 helper $x 计调用。Shell 的 source/. 字面量
// 路径含 / 才按本文件目录解析候选，裸名走 PATH 不猜本地
// 文件（external、resolvedFile 为 null），$ 变量拼路径
// 非字面量不登记；函数/alias 按 function、顶层赋值与
// export/readonly/declare 按 const 登记，导出认非下划线
// 开头（source 后可见约定，export -f 收窄未做），local
// 变量、for/select 循环变量、case 模式不冒充定义；
// # 注释（词首才算）、单/双引号与 heredoc 整段剥离，
// 双引号与 $() 插值洞随字符串剥离、反引号内命令照扫；
// 裸词只在命令位置算函数调用、$NAME 只算变量引用，
// 裸参数词是字面量不计，trap/export -f 的函数名参数
// 计引用不算调用。PowerShell 的 Import-Module/using
// module/点源相对路径（含 $PSScriptRoot 前缀）按本文件
// 目录解析候选，裸模块名与 using namespace 无模块路径
// 映射不猜本地文件（external、resolvedFile 为 null）；
// function/filter、class/enum（方法认 public、hidden
// 不导出）、Set/New-Alias、顶层变量（const）登记，
// Export-ModuleMember 清单收窄函数/alias/变量导出
// （无清单函数/alias 默认导出、.psm1 变量默认不导出），
// 嵌套函数、类属性、枚举值不冒充定义；<# #> 块注释、
// here-string、单/双引号整段剥离，插值洞随字符串剥离；
// 裸词只在命令位置算调用、$Name 只算变量引用，裸参数
// 词是字面量不计，-Parameter 标签/哈希键/成员名不计，
// $this.Method() 与 [Type] 字面量计引用，名字大小写
// 不敏感归一到定义名。Groovy 无源码根/Grape 依赖映射不猜
// 本地文件（import 边 external、resolvedFile 为 null，
// as 别名与 static 成员登记本地名，通配不登记）；默认
// 可见即 public 导出，private/protected 不算，脚本顶层
// def/类型方法按 function、缩进按 method，顶层变量与
// static final/final 字段按 const，闭包赋值按函数登记，
// 普通字段/属性、枚举值、局部变量不冒充定义；三引号、
// GString 与 slashy 字符串整段剥离，插值洞随字符串剥离；
// 点/安全导航/展开成员名、命名参数与 map 键、注解名不计，
// this./super. 与方法指针 this.&name 计引用，命令式调用
// helper arg（语句位置、无括号）计调用。Zig 的
// @import("...") 字面量登记导入边：带 .zig 后缀或含 /
// 的相对路径按本文件目录解析候选，裸包名（std/builtin
// 等）无 build.zig 包映射不猜本地文件（external、
// resolvedFile 为 null），pub const 再导出；@cInclude
// 同样 external。顶层/容器内 fn（容器内按 method）、
// const Name = struct/enum/union/opaque/error
// （class/enum/type）、其余 const/var（const）登记，
// 导出认 pub/export，字段/枚举成员/局部变量不冒充定义
// （花括号上下文栈区分容器与函数体）；// 注释、字符串/
// 字符字面量与 \\ 多行字符串整段剥离，@"引号标识符"
// 保留名字；成员 w.render()、枚举字面量 .foo、字段
// 初始化 .name =、内建 @name、标签 name:/:name、参数
// 名 name: 不计，self.render() 计引用。Nim 的
// import/from...import/include/export 登记导入边：
// ./ 与 ../ 相对模块按本文件目录解析候选（补 .nim），
// 裸模块与 std/ 等包路径无 Nimble 包路径映射不猜本地
// 文件（external、resolvedFile 为 null），export 为再
// 导出，from...import 登记导入名、import 登记模块末段
// （as 别名覆盖、except 名不登记）。顶层 proc/func/
// iterator/template/macro/converter（function）、method
// （method）、type 段与单行 type（object 按 class、enum
// 按 enum、concept 按 interface、其余按 type）、顶层与
// const/var/let 段条目（const）登记，导出认名字后 *；
// 字段/枚举值/局部变量/嵌套 proc 不冒充定义（缩进与段
// 状态区分）。# 行注释、#[ ]# 嵌套块注释、三引号与
// r"..." 原始字符串整段剥离，反引号标识符保留名字；
// 成员 w.render()（含 UFCS）、命名参数/字段标签
// name: 与 name =、pragma {.name.} 内名不计，限定段
// helper.assist() 的 helper 计。标识符风格不敏感
// （大小写/下划线等价）口径未做，按原文登记。Crystal 的
// require "..." 登记导入边：./ 与 ../ 相对路径按本文件
// 目录解析候选（补 .cr，glob 的 * 未展开、resolvedFile
// 为 null），裸路径（标准库/shard）无 shard 映射不猜
// 本地文件（external、resolvedFile 为 null）；require
// 不引入本地绑定，names 为空。module/class/struct/enum/
// lib/annotation/record（class/enum）、alias 与 lib 内
// type/union（type）、def/macro/fun、getter/property 一类
// 宏、常量赋值登记，缩进 def 按 method、顶层按 function，
// 同名同 kind 只登记首个（重载不逐个登记）；导出认默认
// 公开，private/protected 修饰不算，枚举成员/字段/局部
// 变量/实例与类变量不冒充定义。# 注释、heredoc、
// %w/%i/%q/%Q/%r 与 %(...) 百分字面量、正则字面量、
// 符号 :name 整段剥离，插值洞随字符串整段剥离；成员
// w.render()/Widget.build() 成员名、命名参数与哈希标签
// name:、注解 @[Name] 名、@name/@@name/$name 变量不计，
// self.render()、限定末段 Foo::Widget 的 Widget 计，
// 命令式调用 helper arg（语句位置、无括号）计调用。D 无
// dub 包映射不猜本地文件（import 边 external、resolvedFile
// 为 null，public import 为再导出，选择性导入只登记导入名、
// 改名导入登记别名、static import 登记模块末段）；module
// 末段（class）、class/struct/union/template（class）、
// interface（interface）、enum（enum）、alias（type）、
// 函数/方法/构造器（构造器按所属类型名登记）、模块级变量
// 与 static/const/immutable/enum 清单常量（const）登记，
// 同名同 kind 只登记首个（重载不逐个登记）；导出认默认
// public/export，private/protected/package（含可见性段
// 标签与块）不算，枚举成员/普通字段/局部变量不冒充定义
// （花括号上下文栈区分类型/枚举/函数体）。// 与 /* */
// 注释、/+ +/ 嵌套注释、普通/所见即所得（`...` 与
// r"..."）/十六进制 x"..." /词元 q{...}/定界 q"..." 字符串
// 整段剥离；成员 w.render()（含 UFCS）成员名、注解 @Name
// 名、标签与 goto 标签、参数声明名不计，this./super.
// 调用与限定段计引用。运算符重载（opCall 一类普通名照
// 登记）、mixin 模板实例化细节、字符串 mixin、条件编译
// 求值（version/static if 块内定义照登记）未做。V 无
// v.mod/模块目录映射不猜本地文件（import 边 external、
// resolvedFile 为 null，别名 import 登记别名、选择性
// import 只登记导入名、普通 import 登记模块末段）；
// module（class）、struct/union（class）、interface
// （interface）、enum（enum）、type 别名/和类型（type）、
// fn/接收者方法、const（含 const 块）与 __global（const）
// 登记，同名同 kind 只登记首个；导出认 pub，结构体字段/
// 接口方法签名/枚举成员/局部变量不冒充定义（花括号
// 上下文栈区分类型/枚举/函数体，$if 块内定义照登记、
// 条件不求值）。// 与 /* */（可嵌套）注释、普通/原始
// r'...' 字符串与 `x` rune 整段剥离，插值洞随字符串
// 整段剥离；成员 w.render() 成员名、结构体初始化字段
// 标签 name:、属性 @[Name] 名、参数声明名不计，限定段
// mod.helper() 的 mod 与泛型调用 assist[int]() 计引用。
// 运算符重载、comptime 块内定义细节、条件编译求值、
// C 互操作 fn C.name 声明、成员调用引用未做。

import { createHash } from "node:crypto";

export class CodeGraphError extends Error {}

export type SymbolKind = "function" | "class" | "interface" | "type" | "enum" | "const" | "method";
export interface SymbolDef {
  name: string;
  kind: SymbolKind;
  file: string;
  line: number; // 1 基
  exported: boolean;
}
export interface ImportEdge {
  file: string;
  line: number;
  specifier: string;
  /** 相对导入解析出的候选文件（索引内存在才算 resolved）。 */
  resolvedFile: string | null;
  external: boolean;
  names: { imported: string; local: string }[];
  reexport: boolean;
  /** import("...")/require("...") 动态边（第 158 批）。 */
  dynamic?: boolean;
  /** paths 别名多目标候选（resolvedFile 为首个）。 */
  aliasCandidates?: string[];
}

/** tsconfig paths 形状：模式（至多一个 *）→ 目标模板清单。 */
export type PathAliases = Record<string, string[]>;

export interface CodeGraphOptions {
  pathAliases?: PathAliases | undefined;
}
export interface SymbolRef {
  name: string;
  file: string;
  line: number;
  call: boolean;
  /** 最近前置定义名（近似归属），无则 null。 */
  enclosing: string | null;
}
export interface FileSymbols {
  file: string;
  hash: string;
  defs: SymbolDef[];
  imports: ImportEdge[];
  refs: SymbolRef[];
}

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_DEFS_PER_FILE = 1000;
const MAX_REFS_PER_FILE = 20000;
const TS_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn",
  "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
  "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return",
  "self", "Self", "static", "struct", "super", "trait", "true", "type",
  "use", "where", "while", "yield",
]);
const JAVA_KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char",
  "class", "const", "continue", "do", "double", "else", "enum",
  "exports", "extends", "final", "finally", "float", "for", "goto", "if",
  "import", "instanceof", "int", "interface", "long", "module",
  "native", "new", "opens", "package", "permits", "private", "protected",
  "provides", "public", "record", "return", "sealed", "short",
  "static", "strictfp", "super", "switch", "synchronized", "this", "throw",
  "throws", "transient", "transitive", "try", "uses", "var", "void",
  "volatile", "while", "with", "yield", "true", "false", "null",
]);
const KOTLIN_KEYWORDS = new Set([
  "as", "break", "class", "continue", "do", "else", "false", "for", "fun",
  "if", "in", "interface", "is", "null", "object", "package", "return",
  "super", "this", "throw", "true", "try", "typealias", "typeof", "val",
  "var", "when", "while", "public", "private", "protected", "internal",
  "open", "final", "abstract", "sealed", "data", "value", "inner",
  "override", "suspend", "inline", "noinline", "crossinline", "tailrec",
  "operator", "infix", "external", "actual", "expect", "lateinit", "const",
  "reified", "vararg", "companion", "constructor", "init", "get", "set",
  "field", "property", "receiver", "param", "delegate", "file", "it",
  "enum", "annotation", "by", "catch", "finally", "out", "dynamic",
]);
const CSHARP_KEYWORDS = new Set([
  "abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char",
  "checked", "class", "const", "continue", "decimal", "default", "delegate",
  "do", "double", "else", "enum", "event", "explicit", "extern", "false",
  "finally", "fixed", "float", "for", "foreach", "goto", "if", "implicit",
  "in", "int", "interface", "internal", "is", "lock", "long", "namespace",
  "new", "null", "object", "operator", "out", "override", "params",
  "private", "protected", "public", "record", "ref", "return",
  "sbyte", "sealed", "short", "sizeof", "stackalloc", "static", "string",
  "struct", "switch", "this", "throw", "true", "try", "typeof", "uint",
  "ulong", "unchecked", "unsafe", "ushort", "using", "virtual", "void",
  "volatile", "while", "async", "await", "var", "dynamic", "global",
  "partial", "where", "yield", "get", "set", "init", "add", "remove",
  "value", "when", "and", "or", "not", "required", "scoped", "file",
]);
const PHP_KEYWORDS = new Set([
  "abstract", "and", "array", "as", "break", "callable", "case", "catch",
  "class", "clone", "const", "continue", "declare", "default", "do", "echo",
  "else", "elseif", "empty", "enddeclare", "endfor", "endforeach", "endif",
  "endswitch", "endwhile", "enum", "eval", "exit", "die", "extends",
  "final", "finally", "fn", "for", "foreach", "function", "global", "goto",
  "if", "implements", "include", "include_once", "instanceof",
  "insteadof", "interface", "isset", "list", "match", "namespace", "new",
  "or", "print", "private", "protected", "public", "readonly", "require",
  "require_once", "return", "static", "switch", "throw", "trait", "try",
  "unset", "use", "var", "while", "xor", "yield", "from", "int", "float",
  "bool", "string", "true", "false", "null", "void", "iterable", "object",
  "mixed", "resource", "numeric", "self", "parent", "this",
]);
const RUBY_KEYWORDS = new Set([
  "alias", "and", "begin", "BEGIN", "break", "case", "class", "def",
  "defined", "do", "else", "elsif", "end", "END", "ensure", "false",
  "for", "if", "in", "module", "next", "nil", "not", "or", "redo",
  "rescue", "retry", "return", "self", "super", "then", "true", "undef",
  "unless", "until", "when", "while", "yield", "require", "require_relative",
  "attr_accessor", "attr_reader", "attr_writer", "private", "protected",
  "public", "include", "extend", "prepend", "autoload", "raise", "puts",
  "print", "p", "lambda", "proc", "loop", "attr",
]);
const SWIFT_KEYWORDS = new Set([
  "associatedtype", "class", "deinit", "enum", "extension", "fileprivate",
  "func", "import", "init", "inout", "internal", "let", "open", "operator",
  "private", "precedencegroup", "protocol", "public", "rethrows", "static",
  "struct", "subscript", "typealias", "var", "break", "case", "continue",
  "default", "defer", "do", "else", "fallthrough", "for", "guard", "if",
  "in", "repeat", "return", "switch", "where", "while", "as", "Any",
  "catch", "false", "is", "nil", "super", "self", "Self", "throw",
  "throws", "true", "try", "actor", "async", "await", "some", "any",
  "final", "override", "required", "convenience", "dynamic", "optional",
  "weak", "unowned", "lazy", "mutating", "nonmutating", "indirect",
  "prefix", "postfix", "infix", "get", "set", "willSet", "didSet",
]);
const SCALA_KEYWORDS = new Set([
  "abstract", "as", "case", "catch", "class", "def", "derives", "do",
  "else", "enum", "export", "extends", "extension", "false", "final",
  "finally", "for", "given", "if", "implicit", "import", "infix",
  "inline", "lazy", "match", "new", "null", "object", "opaque", "open",
  "override", "package", "private", "protected", "return", "sealed",
  "super", "then", "this", "throw", "trait", "transparent", "true",
  "try", "type", "using", "val", "var", "while", "with", "yield",
]);
const DART_KEYWORDS = new Set([
  "abstract", "as", "assert", "async", "await", "base", "break", "case",
  "catch", "class", "const", "continue", "covariant", "default",
  "deferred", "do", "dynamic", "else", "enum", "export", "extends",
  "extension", "external", "factory", "false", "final", "finally", "for",
  "Function", "get", "hide", "if", "implements", "import", "in",
  "interface", "is", "late", "library", "mixin", "new", "null", "of",
  "on", "operator", "part", "required", "rethrow", "return", "sealed",
  "set", "show", "static", "super", "switch", "sync", "this", "throw",
  "true", "try", "type", "typedef", "var", "void", "when", "while",
  "with", "yield",
]);
const LUA_KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for",
  "function", "goto", "if", "in", "nil", "not", "or",
  "repeat", "return", "then", "true", "until", "while", "require",
  "dofile", "loadfile", "load", "loadstring", "print", "pairs",
  "ipairs", "tostring", "tonumber", "type", "pcall", "xpcall",
  "error", "assert", "select", "rawget", "rawset", "rawequal",
  "setmetatable", "getmetatable", "next", "unpack", "collectgarbage",
  "_G", "_VERSION", "self",
]);
const ELIXIR_KEYWORDS = new Set([
  "alias", "and", "case", "catch", "cond", "def", "defmodule",
  "defprotocol", "defimpl", "defmacro", "defmacrop", "defguard",
  "defguardp", "defdelegate", "defp", "defstruct", "do", "else",
  "end", "fn", "for", "if", "import", "in", "nil", "not", "or",
  "quote", "receive", "require", "rescue", "super", "try", "unless",
  "unquote", "use", "when", "with", "true", "false", "__MODULE__",
  "__DIR__", "__ENV__", "__CALLER__",
]);
const ERLANG_KEYWORDS = new Set([
  "after", "and", "andalso", "band", "begin", "bnot", "bor", "bsl",
  "bsr", "bxor", "case", "catch", "cond", "div", "end", "fun", "if",
  "let", "not", "of", "or", "orelse", "query", "receive", "rem", "try",
  "when", "xor", "maybe", "else",
]);
const HASKELL_KEYWORDS = new Set([
  "as", "case", "class", "data", "default", "deriving", "do", "else",
  "foreign", "hiding", "if", "import", "in", "infix", "infixl", "infixr",
  "instance", "let", "module", "newtype", "of", "qualified", "then",
  "type", "where", "family", "forall", "mdo", "proc", "rec", "pattern",
  "safe", "interruptible", "ccall", "stdcall", "capi", "prim", "javascript",
]);
const CLOJURE_KEYWORDS = new Set([
  "def", "defn", "defn-", "defmacro", "defmethod", "defmulti",
  "defprotocol", "defrecord", "deftype", "definterface", "defonce",
  "definline", "deftest", "ns", "require", "use", "import", "refer",
  "alias", "let", "letfn", "fn", "if", "when", "when-not", "cond",
  "case", "do", "loop", "recur", "quote", "var", "throw", "try",
  "catch", "finally", "new", "set!", "monitor-enter", "monitor-exit",
  "true", "false", "nil", "this", "super", "reify", "proxy", "extend",
  "extend-protocol", "extend-type", "deftype", "binding", "with-open",
  "doseq", "dotimes", "for", "while", "and", "or", "not", "in-ns",
  "create-ns", "the-ns", "declare", "comment",
]);
const OCAML_KEYWORDS = new Set([
  "and", "as", "assert", "asr", "begin", "class", "constraint", "do",
  "done", "downto", "else", "end", "exception", "external", "false",
  "for", "fun", "function", "functor", "if", "in", "include", "inherit",
  "initializer", "land", "lazy", "let", "lor", "lsl", "lsr", "lxor",
  "match", "method", "mod", "module", "mutable", "new", "nonrec",
  "object", "of", "open", "or", "private", "rec", "sig", "struct",
  "then", "to", "true", "try", "type", "val", "virtual", "when",
  "while", "with",
]);
const R_KEYWORDS = new Set([
  "if", "else", "repeat", "while", "function", "for", "in", "next",
  "break", "TRUE", "FALSE", "NULL", "Inf", "NaN", "NA", "NA_integer_",
  "NA_real_", "NA_complex_", "NA_character_", "library", "require",
  "requireNamespace", "loadNamespace", "source", "setClass",
  "setGeneric", "setMethod", "setRefClass", "R6Class",
]);
const JULIA_KEYWORDS = new Set([
  "abstract", "as", "baremodule", "begin", "break", "catch", "const",
  "continue", "do", "else", "elseif", "end", "export", "false",
  "finally", "for", "function", "global", "if", "import", "in", "isa",
  "let", "local", "macro", "missing", "module", "mutable", "new",
  "nothing", "primitive", "public", "quote", "return", "struct",
  "true", "try", "type", "undef", "using", "where", "while",
]);
const C_KEYWORDS = new Set([
  "auto", "break", "case", "char", "const", "continue", "default", "do",
  "double", "else", "enum", "extern", "float", "for", "goto", "if",
  "inline", "int", "long", "register", "restrict", "return", "short",
  "signed", "sizeof", "static", "struct", "switch", "typedef", "union",
  "unsigned", "void", "volatile", "while", "_Alignas", "_Alignof",
  "_Atomic", "_Bool", "_Complex", "_Generic", "_Imaginary", "_Noreturn",
  "_Static_assert", "_Thread_local", "bool", "true", "false",
]);
const CPP_KEYWORDS = new Set([
  ...C_KEYWORDS,
  "alignas", "alignof", "and", "and_eq", "asm", "bitand", "bitor", "catch",
  "class", "compl", "concept", "consteval", "constexpr", "constinit",
  "co_await", "co_return", "co_yield", "decltype", "delete", "explicit",
  "export", "false", "friend", "mutable", "namespace", "new", "noexcept",
  "not", "not_eq", "nullptr", "operator", "or", "or_eq", "override",
  "private", "protected", "public", "reflexpr", "requires", "static_assert",
  "template", "this", "thread_local", "throw", "true", "try", "typeid",
  "typename", "using", "virtual", "wchar_t", "xor", "xor_eq", "final",
  "char8_t", "char16_t", "char32_t",
]);
const CUDA_KEYWORDS = new Set([
  // C++ 词表 + CUDA 执行/内存空间限定符（引用口径
  // 排除；定义同名时仍登记，引用不计）。
  ...CPP_KEYWORDS,
  "__global__", "__device__", "__host__", "__shared__",
  "__constant__", "__managed__", "__restrict__",
  "__forceinline__", "__launch_bounds__",
  "__grid_constant__", "__align__", "__threadfence",
  "__syncthreads", "__shfl_sync", "__ballot_sync",
]);
const OPENCL_KEYWORDS = new Set([
  // C 词表 + OpenCL kernel/地址空间限定符（引用口径
  // 排除；定义同名时仍登记，引用不计）。
  ...C_KEYWORDS,
  "__kernel", "__global", "__local", "__constant",
  "__private", "__generic", "__read_only",
  "__write_only", "__read_write", "__attribute__",
  "kernel", "reqd_work_group_size",
  "work_group_size_hint", "vec_type_hint", "intel_reqd_sub_group_size",
]);
const ISPC_KEYWORDS = new Set([
  // C 词表 + ISPC export/uniform/varying/task 限定符
  // 与 foreach/launch/sync 构造、内建变量（引用口径
  // 排除；定义同名时仍登记，引用不计）。
  ...C_KEYWORDS,
  "export", "uniform", "varying", "task", "noinline",
  "foreach", "foreach_active", "foreach_tiled",
  "cforeach", "launch", "sync", "in",
  "programIndex", "programCount", "threadIndex",
  "threadCount", "taskIndex", "taskCount",
]);
const MODELICA_KEYWORDS = new Set([
  // Modelica 保留字与内建函数/变量（引用口径排除；
  // 定义同名时仍登记，引用不计）。
  "algorithm", "and", "annotation", "assert", "block",
  "break", "class", "connect", "connector", "constant",
  "constrainedby", "der", "discrete", "each", "else",
  "elseif", "elsewhen", "encapsulated", "end", "enumeration",
  "equation", "expandable", "extends", "external", "false",
  "final", "flow", "for", "function", "if", "import",
  "impure", "in", "initial", "inner", "input", "loop",
  "model", "not", "operator", "or", "outer", "output",
  "package", "parameter", "partial", "protected", "public",
  "pure", "record", "redeclare", "replaceable", "return",
  "stream", "then", "true", "type", "when", "while",
  "within", "Real", "Integer", "Boolean", "String",
  "time", "pre", "edge", "change", "reinit", "terminate",
  "abs", "sign", "sqrt", "sin", "cos", "tan", "exp",
  "log", "log10", "min", "max", "sum", "product",
  "size", "ndims", "scalar", "vector", "matrix",
  "identity", "diagonal", "zeros", "ones", "fill",
  "linspace", "transpose", "outerProduct", "symmetric",
  "cross", "skew", "div", "mod", "rem", "ceil",
  "floor", "integer", "delay", "cardinality",
  "inStream", "actualStream", "getInstanceName",
]);
const OPENSCAD_KEYWORDS = new Set([
  // OpenSCAD 保留字与内建模块/函数/特殊变量
  // （引用口径排除；定义同名时仍登记，引用不计）。
  "module", "function", "include", "use", "let",
  "for", "if", "else", "each", "true", "false",
  "undef", "echo", "assert", "children",
  "cube", "sphere", "cylinder", "polyhedron",
  "square", "circle", "polygon", "text",
  "linear_extrude", "rotate_extrude", "translate",
  "rotate", "scale", "mirror", "resize",
  "multmatrix", "color", "offset", "hull",
  "minkowski", "union", "difference",
  "intersection", "render", "projection",
  "surface", "import",
  "sin", "cos", "tan", "asin", "acos", "atan",
  "atan2", "abs", "ceil", "floor", "ln", "log",
  "pow", "sqrt", "exp", "min", "max", "rands",
  "sign", "round", "len", "str", "chr", "ord",
  "search", "lookup", "version", "version_num",
  "norm", "cross", "concat", "is_undef",
  "is_bool", "is_num", "is_string", "is_list",
  "is_function", "parent_module",
  "$fn", "$fa", "$fs", "$t", "$vpr", "$vpt",
  "$vpd", "$children", "$preview",
]);
const CADENCE_KEYWORDS = new Set([
  // Cadence 保留字、内建类型与内建函数
  // （引用口径排除，同名不登记定义）。
  "access", "all", "self", "contract", "interface",
  "struct", "resource", "enum", "event", "fun",
  "let", "var", "import", "from", "init",
  "prepare", "execute", "pre", "post", "transaction",
  "if", "else", "for", "in", "while", "switch",
  "case", "default", "return", "break", "continue",
  "emit", "create", "destroy", "as", "is",
  "nil", "true", "false", "pub", "priv",
  "auth", "entitlement", "view", "static",
  "panic", "assert", "log", "getCurrentBlock",
  "getAccount", "getAuthAccount", "getBlock",
  "Int", "UInt", "Int8", "Int16", "Int32",
  "Int64", "Int128", "Int256", "UInt8", "UInt16",
  "UInt32", "UInt64", "UInt128", "UInt256",
  "Word8", "Word16", "Word32", "Word64",
  "Fix64", "UFix64", "String", "Bool", "Address",
  "Character", "Void", "Never", "AnyStruct",
  "AnyResource", "Any", "Capability", "PublicPath",
  "PrivatePath", "StoragePath", "Path", "Type",
  "AuthAccount", "PublicAccount", "Account",
  "Block", "Storage", "Contracts", "Keys",
]);
const SWAY_KEYWORDS = new Set([
  // Sway 保留字、内建类型与内建函数
  // （引用口径排除，同名不登记定义）。
  "script", "contract", "library", "predicate",
  "mod", "use", "pub", "fn", "struct", "enum",
  "trait", "abi", "impl", "storage", "configurable",
  "const", "type", "let", "mut", "ref", "where",
  "if", "else", "match", "while", "for", "in",
  "return", "break", "continue", "as", "true",
  "false", "self", "Self", "super", "asm",
  "bool", "u8", "u16", "u32", "u64", "u256",
  "b256", "str", "Address", "ContractId", "Identity",
  "Option", "Result", "Vec", "String", "Bytes",
  "log", "revert", "assert", "assert_eq", "require",
  "msg_sender", "msg_amount", "msg_asset_id",
]);
const CLARITY_KEYWORDS = new Set([
  // Clarity 定义形式、特殊形式、内建函数与类型
  // （引用口径排除，同名不登记定义）。
  "define-constant", "define-data-var", "define-map",
  "define-fungible-token", "define-non-fungible-token",
  "define-trait", "use-trait", "impl-trait",
  "define-public", "define-read-only", "define-private",
  "let", "if", "begin", "match", "try!", "unwrap!",
  "unwrap-panic", "unwrap-err!", "unwrap-err-panic",
  "asserts!", "as-contract", "contract-call?",
  "contract-of?", "principal-of?", "is-standard",
  "ok", "err", "some", "none", "true", "false",
  "is-ok", "is-err", "is-some", "is-none", "default-to",
  "and", "or", "not", "is-eq", "mod", "pow", "sqrti",
  "log2", "xor", "concat", "len", "element-at",
  "element-at?", "index-of", "index-of?", "fold",
  "map", "filter", "append", "hash160", "sha256",
  "sha512", "sha512/256", "keccak256", "secp256k1-recover?",
  "secp256k1-verify", "print", "get", "merge", "tuple",
  "list", "var-get", "var-set", "map-get?", "map-set",
  "map-insert", "map-delete", "ft-get-balance",
  "ft-get-supply", "ft-mint?", "ft-burn?", "ft-transfer?",
  "nft-get-owner?", "nft-mint?", "nft-burn?", "nft-transfer?",
  "stx-get-balance", "stx-transfer?", "stx-burn?",
  "tx-sender", "contract-caller", "block-height",
  "burn-block-height", "stacks-block-height",
  "to-int", "to-uint", "int-to-ascii", "int-to-utf8",
  "string-to-int?", "string-to-uint?", "buff-to-int-be",
  "buff-to-uint-be", "buff-to-int-le", "buff-to-uint-le",
  "int-to-buff", "uint", "int", "bool", "principal",
  "response", "optional", "buff", "string-ascii",
  "string-utf8", "trait_reference",
]);
const RACKET_KEYWORDS = new Set([
  // Racket 定义形式、特殊形式、内建函数与类型
  // （引用口径排除，同名不登记定义）。
  "define", "define-values", "define-syntax", "define-syntax-rule",
  "define-struct", "struct", "define/contract", "define-syntaxes",
  "lambda", "case-lambda", "let", "let*", "letrec", "let-values",
  "let*-values", "letrec-values", "let-syntax", "letrec-syntax",
  "if", "cond", "case", "else", "when", "unless", "begin",
  "begin0", "set!", "quote", "quasiquote", "unquote",
  "unquote-splicing", "syntax", "quasisyntax", "unsyntax",
  "require", "provide", "module", "module+", "module*",
  "for-syntax", "for-template", "for-label", "for-meta",
  "only-in", "except-in", "prefix-in", "rename-in", "lib",
  "file", "planet", "all-defined-out", "all-from-out",
  "struct-out", "rename-out", "contract-out", "protect-out",
  "and", "or", "not", "void", "values", "apply", "map",
  "filter", "foldl", "foldr", "for-each", "length", "append",
  "reverse", "list", "cons", "car", "cdr", "first", "rest",
  "second", "third", "null?", "pair?", "list?", "empty?",
  "number?", "string?", "symbol?", "boolean?", "procedure?",
  "equal?", "eq?", "eqv?", "display", "displayln", "printf",
  "format", "error", "raise", "with-handlers", "parameterize",
  "make-parameter", "current-output-port", "open-input-file",
  "read", "write", "newline", "string-append", "string-length",
  "substring", "number->string", "string->number",
  "symbol->string", "string->symbol", "add1", "sub1",
  "zero?", "positive?", "negative?", "even?", "odd?",
  "max", "min", "abs", "sqrt", "expt", "modulo", "remainder",
  "quotient", "floor", "ceiling", "round", "exact->inexact",
  "hash", "hash-ref", "hash-set", "hash-has-key?",
  "vector", "vector-ref", "vector-length", "make-vector",
  "class", "interface", "new", "send", "super-new",
  "init-field", "field", "public", "private", "override",
  "define/public", "define/private", "define/override",
  "match", "match-define", "match-let", "for", "for/list",
  "for/fold", "for/and", "for/or", "for/sum", "in-list",
  "in-range", "in-naturals", "stream-cons", "delay", "force",
  "true", "false", "null", "eof", "void?", "gensym",
  "syntax-rules", "syntax-case", "datum->syntax",
  "syntax->datum", "expand", "eval", "namespace-require",
  "call/cc", "call-with-current-continuation", "dynamic-wind",
  "thread", "channel-put", "channel-get", "make-channel",
  "semaphore-post", "semaphore-wait", "make-semaphore",
  "sleep", "exit", "command-line", "current-command-line-arguments",
]);
const SCHEME_KEYWORDS = new Set([
  // Scheme 定义形式、特殊形式、内建函数与类型
  // （引用口径排除，同名不登记定义）。
  "define", "define-values", "define-syntax", "define-syntax-rule",
  "define-record-type", "define-library", "define-record",
  "lambda", "case-lambda", "let", "let*", "letrec", "let-values",
  "let*-values", "letrec-values", "let-syntax", "letrec-syntax",
  "letrec*", "if", "cond", "case", "else", "when", "unless",
  "begin", "set!", "quote", "quasiquote", "unquote",
  "unquote-splicing", "import", "export", "only", "except",
  "prefix", "rename", "include", "include-ci", "load",
  "cond-expand", "syntax-rules", "syntax-case", "syntax-error",
  "and", "or", "not", "void", "values", "call-with-values",
  "apply", "map", "for-each", "length", "append", "reverse",
  "list", "cons", "car", "cdr", "caar", "cadr", "cdar", "cddr",
  "null?", "pair?", "list?", "number?", "string?", "symbol?",
  "boolean?", "procedure?", "char?", "vector?", "port?",
  "equal?", "eq?", "eqv?", "display", "write", "newline",
  "read", "error", "raise", "with-exception-handler", "guard",
  "parameterize", "make-parameter", "current-input-port",
  "current-output-port", "open-input-file", "open-output-file",
  "close-port", "eof-object?", "read-char", "write-char",
  "string-append", "string-length", "substring", "string->number",
  "number->string", "symbol->string", "string->symbol",
  "zero?", "positive?", "negative?", "even?", "odd?",
  "max", "min", "abs", "sqrt", "expt", "modulo", "remainder",
  "quotient", "floor", "ceiling", "round", "exact", "inexact",
  "vector", "vector-ref", "vector-length", "make-vector",
  "make-list", "list-ref", "list-tail", "member", "assoc",
  "assq", "assv", "memq", "memv", "string=?", "char=?",
  "call/cc", "call-with-current-continuation", "dynamic-wind",
  "eval", "environment", "interaction-environment",
  "force", "delay", "make-promise", "promise?",
  "exit", "emergency-exit", "command-line", "get-environment-variable",
  "features", "exact-integer?", "finite?", "infinite?", "nan?",
  "square", "exact-integer-sqrt", "boolean=?", "symbol=?",
  "bytevector", "make-bytevector", "u8-ready?", "read-u8", "write-u8",
]);
const COMMON_LISP_KEYWORDS = new Set([
  // Common Lisp 定义形式、特殊形式与内建函数
  // （引用口径排除，同名不登记定义；大小写不敏感）。
  "defun", "defmacro", "defgeneric", "defmethod", "defvar",
  "defparameter", "defconstant", "defclass", "defstruct",
  "deftype", "define-condition", "defpackage", "in-package",
  "export", "import", "use-package", "load", "require",
  "lambda", "let", "let*", "flet", "labels", "macrolet",
  "symbol-macrolet", "if", "when", "unless", "cond", "case",
  "ecase", "typecase", "progn", "prog1", "prog2", "block",
  "return-from", "tagbody", "go", "catch", "throw",
  "unwind-protect", "handler-case", "handler-bind",
  "restart-case", "multiple-value-bind", "destructuring-bind",
  "setf", "setq", "psetf", "incf", "decf", "push", "pop",
  "quote", "function", "eval-when", "declare", "the",
  "loop", "do", "do*", "dolist", "dotimes", "mapcar", "mapc",
  "map", "reduce", "apply", "funcall", "values",
  "multiple-value-call", "car", "cdr", "caar", "cadr", "cdar",
  "cddr", "cons", "list", "list*", "append", "reverse",
  "length", "nth", "elt", "member", "assoc", "find", "position",
  "remove", "substitute", "sort", "copy-list", "null", "atom",
  "consp", "listp", "numberp", "stringp", "symbolp", "keywordp",
  "functionp", "typep", "eq", "eql", "equal", "equalp",
  "format", "print", "princ", "prin1", "terpri", "read",
  "write", "write-line", "write-string", "error", "warn",
  "signal", "break", "assert", "check-type", "etypecase",
  "make-instance", "slot-value", "slot-boundp", "with-slots",
  "with-accessors", "make-hash-table", "gethash", "remhash",
  "make-array", "aref", "vector", "make-string", "subseq",
  "concatenate", "string-upcase", "string-downcase",
  "parse-integer", "write-to-string", "read-from-string",
  "gensym", "intern", "symbol-name", "find-package",
  "package-name", "make-pathname", "merge-pathnames",
  "probe-file", "with-open-file", "open", "close",
  "truename", "directory", "delete-file", "rename-file",
  "sleep", "get-universal-time", "random", "make-random-state",
  "floor", "ceiling", "round", "truncate", "mod", "rem",
  "abs", "sqrt", "expt", "log", "sin", "cos", "tan",
  "min", "max", "gcd", "lcm", "zerop", "plusp", "minusp",
  "evenp", "oddp", "integerp", "floatp", "rationalp",
  "complexp", "realp", "characterp", "char=", "string=",
  "string<", "string>", "char-upcase", "char-downcase",
  "t", "nil", "otherwise", "declare", "special", "ignore",
  "ignorable", "inline", "notinline", "optimize", "type",
  "ftype", "dynamic-extent", "&optional", "&rest", "&key",
  "&aux", "&allow-other-keys", "&body", "&whole",
  "&environment", "quickload", "load-system",
]);
const EMACS_LISP_KEYWORDS = new Set([
  // Emacs Lisp 定义形式、特殊形式与内建函数
  // （引用口径排除，同名不登记定义；大小写敏感）。
  "defun", "defmacro", "defsubst", "cl-defun", "cl-defmacro",
  "define-inline", "cl-defmethod", "defmethod", "defgeneric",
  "cl-defgeneric", "defvar", "defvar-local", "defconst",
  "defcustom", "defclass", "cl-defstruct", "define-derived-mode",
  "define-minor-mode", "define-globalized-minor-mode",
  "cl-deftype", "deftype", "defgroup", "defalias", "defadvice",
  "provide", "require", "load", "load-file", "autoload",
  "lambda", "let", "let*", "if", "when", "unless", "cond",
  "pcase", "pcase-let", "progn", "prog1", "prog2", "while",
  "dolist", "dotimes", "catch", "throw", "unwind-protect",
  "condition-case", "handler-case", "save-excursion",
  "save-restriction", "save-current-buffer", "with-current-buffer",
  "with-temp-buffer", "with-temp-file", "quote", "function",
  "setq", "setq-default", "setf", "push", "pop", "incf", "decf",
  "cl-incf", "cl-decf", "message", "format", "error", "warn",
  "signal", "user-error", "apply", "funcall", "mapcar", "mapc",
  "mapcan", "seq-map", "seq-filter", "seq-remove", "dolist",
  "car", "cdr", "caar", "cadr", "cdar", "cddr", "cons", "list",
  "append", "reverse", "length", "nth", "elt", "aref", "aset",
  "gethash", "puthash", "remhash", "make-hash-table", "intern",
  "symbol-name", "symbol-value", "fboundp", "boundp", "featurep",
  "eq", "eql", "equal", "zerop", "plusp", "minusp", "numberp",
  "integerp", "floatp", "stringp", "symbolp", "listp", "consp",
  "atom", "null", "not", "and", "or", "concat", "substring",
  "string=", "string<", "string-equal", "upcase", "downcase",
  "capitalize", "number-to-string", "string-to-number",
  "princ", "prin1", "print", "terpri", "read", "eval",
  "mod", "rem", "abs", "min", "max", "floor", "ceiling",
  "round", "truncate", "sqrt", "expt", "log", "sin", "cos",
  "tan", "point", "point-min", "point-max", "buffer-string",
  "insert", "delete-region", "goto-char", "search-forward",
  "re-search-forward", "looking-at", "match-string",
  "replace-match", "buffer-name", "current-buffer",
  "set-buffer", "switch-to-buffer", "find-file", "save-buffer",
  "kill-buffer", "add-hook", "remove-hook", "run-hooks",
  "define-key", "global-set-key", "local-set-key",
  "interactive", "declare", "doc", "nil", "t",
  "&optional", "&rest", "&key", "&aux", "&allow-other-keys",
  "&body", "&whole", "&environment", "load-path", "features",
]);
const FENNEL_KEYWORDS = new Set([
  // Fennel 特殊形式、宏与 Lua 内建（引用口径排除，
  // 同名不登记定义；大小写敏感）。
  "fn", "lambda", "λ", "macro", "macrodebug", "let",
  "local", "var", "global", "set", "tset", "if", "when",
  "while", "each", "for", "match", "case", "try", "catch",
  "do", "values", "comment", "quote", "quasiquote",
  "unquote", "include", "import-macros", "require-macros",
  "require", "pick-values", "pick-args", "doto", "with-open",
  "accumulate", "collect", "icollect", "fcollect",
  "faccumulate", "and", "or", "not", "true", "false", "nil",
  "print", "pairs", "ipairs", "next", "tostring", "tonumber",
  "type", "pcall", "xpcall", "error", "assert", "select",
  "rawget", "rawset", "rawequal", "rawlen", "setmetatable",
  "getmetatable", "load", "loadstring", "dofile",
  "collectgarbage", "table", "string", "math", "io", "os",
  "coroutine", "utf8", "debug", "package", "arg", "self",
]);
const JANET_KEYWORDS = new Set([
  // Janet 特殊形式、宏与核心内建（引用口径排除，
  // 同名不登记定义；大小写敏感）。
  "def", "def-", "var", "var-", "defn", "defn-",
  "defmacro", "defmacro-", "defglobal", "defdyn",
  "fn", "let", "if", "when", "when-not", "cond",
  "case", "match", "do", "while", "for", "each",
  "loop", "repeat", "break", "try", "catch",
  "throw", "error", "assert", "quote", "quasiquote",
  "unquote", "splice", "import", "use", "require",
  "dofile", "load", "apply", "map", "filter",
  "reduce", "print", "prn", "string", "length",
  "get", "put", "keys", "values", "pairs", "type",
  "compare", "inc", "dec", "max", "min", "abs",
  "floor", "ceil", "round", "sqrt", "pow", "sin",
  "cos", "tan", "log", "exp", "random", "true",
  "false", "nil", "and", "or", "not", "set",
  "put-in", "get-in", "update", "merge", "freeze",
  "thaw", "tuple", "array", "table", "buffer",
  "keyword", "symbol", "int", "number", "parse",
  "eval", "compile", "disasm", "fiber", "resume",
  "yield", "signal", "protect", "defer", "with",
  "with-syms", "gensym", "macex", "macex1",
]);
const HY_KEYWORDS = new Set([
  // Hy 特殊形式、宏与 Python 内建（引用口径
  // 排除，同名不登记定义；大小写敏感）。
  "defn", "defn/a", "defmacro", "defreader",
  "defclass", "setv", "setx", "fn", "fn/a",
  "let", "let/a", "if", "when", "unless",
  "cond", "case", "match", "do", "do-mac",
  "while", "for", "for/a", "try", "except",
  "finally", "with", "with/a", "yield",
  "yield-from", "return", "break", "continue",
  "quote", "quasiquote", "unquote",
  "unquote-splice", "import", "require",
  "export", "print", "len", "range", "list",
  "dict", "set", "tuple", "str", "int",
  "float", "bool", "type", "isinstance",
  "issubclass", "getattr", "setattr",
  "hasattr", "delattr", "globals", "locals",
  "vars", "dir", "id", "hash", "repr",
  "format", "input", "open", "enumerate",
  "zip", "map", "filter", "sorted",
  "reversed", "sum", "min", "max", "abs",
  "round", "any", "all", "next", "iter",
  "chr", "ord", "hex", "bin", "oct", "pow",
  "divmod", "True", "False", "None", "and",
  "or", "not", "in", "is", "as", "assert",
  "del", "global", "nonlocal", "lambda",
  "pass", "raise", "await", "async", "def",
  "class", "self", "cls", "super", "object",
  "Exception", "ValueError", "TypeError",
  "KeyError", "IndexError", "RuntimeError",
  "StopIteration", "NotImplementedError",
  "hy", "eval", "exec", "compile", "bytes",
  "bytearray", "complex", "frozenset",
  "memoryview", "property", "staticmethod",
  "classmethod", "slice", "super",
]);
const PERL_KEYWORDS = new Set([
  "my", "our", "local", "state", "sub", "package", "use", "require",
  "no", "return", "last", "next", "redo", "goto", "if", "elsif",
  "else", "unless", "while", "until", "for", "foreach", "given",
  "when", "default", "BEGIN", "END", "INIT", "CHECK", "UNITCHECK",
  "and", "or", "not", "xor", "eq", "ne", "lt", "gt", "le", "ge",
  "cmp", "isa", "try", "catch", "finally", "print", "printf", "say",
  "sprintf", "push", "pop", "shift", "unshift", "splice", "keys",
  "values", "scalar", "defined", "undef", "delete", "exists",
  "bless", "ref", "wantarray", "caller", "eval", "die", "warn",
  "exit", "sleep", "time", "localtime", "gmtime", "int", "abs",
  "sqrt", "exp", "log", "sin", "cos", "atan2", "rand", "srand",
  "length", "substr", "rindex", "lc", "uc", "lcfirst",
  "ucfirst", "quotemeta", "chomp", "chop", "split", "join",
  "reverse", "sort", "grep", "map", "open", "close", "binmode",
  "readline", "seek", "tell", "eof", "fileno", "stat",
  "lstat", "unlink", "rename", "mkdir", "rmdir", "chmod", "chown",
  "symlink", "link", "readlink", "truncate", "umask", "system",
  "exec", "fork", "wait", "waitpid", "kill", "alarm", "getppid",
  "prototype", "tied", "tie", "untie", "format", "select",
  "vec", "pack", "unpack", "hex", "oct", "chr", "ord", "pos",
  "study", "reset", "dump", "dbmopen", "dbmclose",
]);
const SHELL_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "case", "esac", "for", "while",
  "until", "do", "done", "function", "select", "time", "coproc", "in",
  "echo", "printf", "read", "cd", "pwd", "export", "local", "declare",
  "typeset", "readonly", "unset", "shift", "return", "exit", "break",
  "continue", "set", "trap", "source", "eval", "exec", "command",
  "builtin", "type", "hash", "test", "true", "false", "let", "getopts",
  "umask", "wait", "jobs", "fg", "bg", "kill", "alias", "unalias",
  "dirs", "pushd", "popd", "history", "fc", "bind", "enable", "help",
  "logout", "suspend", "disown", "compgen", "complete", "mapfile",
  "readarray", "shopt", "caller", "suspend",
]);
const POWERSHELL_KEYWORDS = new Set([
  "function", "filter", "workflow", "configuration", "class", "enum",
  "if", "else", "elseif", "switch", "while", "do", "until", "for",
  "foreach", "in", "try", "catch", "finally", "throw", "return",
  "break", "continue", "param", "begin", "process", "end",
  "dynamicparam", "data", "hidden", "static", "using", "namespace",
  "module", "assembly", "trap", "parallel", "sequence", "inlineScript",
  "true", "false", "null", "this", "args", "input", "psitem",
  "psscriptroot", "myinvocation", "error", "host", "profile", "pid",
  "home", "pwd", "matches", "foreach", "switch", "lastexitcode",
  "psversiontable", "executioncontext", "pscmdlet", "psboundparameters",
]);
const GROOVY_KEYWORDS = new Set([
  "abstract", "as", "assert", "boolean", "break", "byte", "case", "catch",
  "char", "class", "const", "continue", "def", "default", "do", "double",
  "else", "enum", "extends", "final", "finally", "float", "for", "goto",
  "if", "implements", "import", "in", "instanceof", "int", "interface",
  "long", "native", "new", "package", "private", "protected", "public",
  "return", "short", "static", "strictfp", "super", "switch",
  "synchronized", "this", "threadsafe", "throw", "throws", "trait",
  "transient", "try", "var", "void", "volatile", "while", "true",
  "false", "null", "it",
]);
const ZIG_KEYWORDS = new Set([
  "addrspace", "align", "allowzero", "and", "anyframe", "anytype", "asm",
  "async", "await", "break", "callconv", "catch", "comptime", "const",
  "continue", "defer", "else", "enum", "errdefer", "error", "export",
  "extern", "false", "fn", "for", "if", "inline", "linksection",
  "noalias", "noinline", "nosuspend", "null", "opaque", "or", "orelse",
  "packed", "pub", "resume", "return", "struct", "suspend", "switch",
  "test", "threadlocal", "true", "try", "type", "undefined", "union",
  "unreachable", "usingnamespace", "var", "volatile", "while",
  "bool", "void", "noreturn", "usize", "isize", "f16", "f32", "f64",
  "f80", "f128", "c_char", "c_short", "c_ushort", "c_int", "c_uint",
  "c_long", "c_ulong", "c_longlong", "c_ulonglong", "c_longdouble",
]);
const NIM_KEYWORDS = new Set([
  "addr", "and", "as", "asm", "atomic", "bind", "block", "break",
  "case", "cast", "concept", "const", "continue", "converter",
  "defer", "discard", "distinct", "div", "do", "elif", "else",
  "end", "enum", "except", "export", "finally", "for", "from",
  "func", "if", "import", "in", "include", "interface", "is",
  "isnot", "iterator", "let", "macro", "method", "mixin", "mod",
  "nil", "not", "notin", "object", "of", "or", "out", "proc",
  "ptr", "raise", "ref", "result", "return", "shl", "shr",
  "static", "struct", "subtype", "template", "try", "tuple",
  "type", "typeof", "using", "var", "when", "while", "xor",
  "yield", "true", "false",
]);
const CRYSTAL_KEYWORDS = new Set([
  "abstract", "alias", "annotation", "as", "as?", "asm", "begin", "break",
  "case", "class", "def", "do", "else", "elsif", "end", "ensure", "enum",
  "extend", "false", "for", "fun", "if", "in", "include", "instance_sizeof",
  "is_a?", "lib", "macro", "module", "next", "nil", "nil?", "of",
  "offsetof", "out", "pointerof", "private", "protected", "require",
  "rescue", "responds_to?", "return", "select", "self", "sizeof", "struct",
  "super", "then", "true", "type", "typeof", "union", "unless", "until",
  "verbatim", "when", "while", "with", "yield",
  "raise", "puts", "print", "spawn", "sleep", "loop",
]);
const D_KEYWORDS = new Set([
  "abstract", "alias", "align", "asm", "assert", "auto", "body", "bool",
  "break", "byte", "case", "cast", "catch", "cdouble", "cent", "cfloat",
  "char", "class", "const", "continue", "creal", "dchar", "debug",
  "default", "delegate", "delete", "do", "double", "else",
  "enum", "export", "extern", "false", "final", "finally", "float",
  "for", "foreach", "foreach_reverse", "function", "goto", "idouble",
  "if", "ifloat", "immutable", "import", "in", "inout", "int",
  "interface", "invariant", "ireal", "is", "lazy", "long", "mixin",
  "module", "new", "nothrow", "null", "out", "override", "package",
  "pragma", "private", "protected", "public", "pure", "real", "ref",
  "return", "scope", "shared", "short", "static", "struct", "super",
  "switch", "synchronized", "template", "this", "throw", "true", "try",
  "typeid", "typeof", "ubyte", "ucent", "uint", "ulong", "union",
  "unittest", "ushort", "version", "void", "wchar", "while", "with",
  "string", "wstring", "dstring", "size_t", "ptrdiff_t",
]);
const V_KEYWORDS = new Set([
  "as", "asm", "assert", "atomic", "break", "comptime", "const",
  "continue", "defer", "else", "enum", "false", "fn", "for", "go",
  "goto", "if", "implements", "import", "in", "interface", "is",
  "lock", "match", "module", "mut", "none", "or", "pub", "return",
  "rlock", "select", "shared", "sizeof", "spawn", "static", "struct",
  "true", "type", "typeof", "union", "unsafe", "volatile",
  "bool", "string", "rune", "byte", "i8", "i16", "int", "i64",
  "u8", "u16", "u32", "u64", "f32", "f64", "isize", "usize",
  "voidptr", "charptr", "byteptr", "any", "println", "print",
  "eprintln", "eprint", "panic", "exit", "len", "cap", "isnil",
]);
const ODIN_KEYWORDS = new Set([
  "asm", "auto_cast", "bit_field", "bit_set", "break", "case", "cast",
  "context", "continue", "defer", "distinct", "do", "dynamic", "else",
  "enum", "fallthrough", "for", "foreign", "if", "import", "in",
  "map", "matrix", "not_in", "or_break", "or_continue", "or_else",
  "or_return", "package", "proc", "return", "struct", "switch",
  "transmute", "typeid", "union", "using", "when", "where",
  "true", "false", "nil", "iota",
  "bool", "b8", "b16", "b32", "b64", "int", "uint", "uintptr",
  "i8", "i16", "i32", "i64", "i128", "u8", "u16", "u32", "u64",
  "u128", "f16", "f32", "f64", "complex32", "complex64",
  "complex128", "quaternion64", "quaternion128", "quaternion256",
  "rune", "string", "cstring", "rawptr", "any", "byte",
  "len", "cap", "size_of", "align_of", "offset_of", "type_of",
  "type_info_of", "swizzle", "complex", "real", "imag", "conj",
  "min", "max", "abs", "clamp", "new", "make", "delete", "free",
  "clear", "reserve", "resize", "append", "pop", "ordered_remove",
  "unordered_remove", "assert", "panic", "unreachable", "copy",
]);
const HAXE_KEYWORDS = new Set([
  "abstract", "break", "case", "cast", "catch", "class", "continue",
  "default", "do", "dynamic", "else", "enum", "extends", "extern",
  "false", "final", "for", "function", "if", "implements", "import",
  "in", "inline", "interface", "macro", "new", "null", "operator",
  "overload", "override", "package", "private", "public", "return",
  "static", "super", "switch", "this", "throw", "true", "try",
  "typedef", "untyped", "using", "var", "while",
  "Int", "Float", "Bool", "String", "Void", "Dynamic", "Any",
  "Array", "Map", "Null", "trace", "Std", "Math", "Reflect",
  "Type", "Lambda", "StringTools", "EReg", "Date", "Sys",
]);
const GLEAM_KEYWORDS = new Set([
  "as", "assert", "auto", "case", "const", "delegate", "derive", "echo",
  "else", "fn", "if", "implement", "import", "let", "opaque", "panic",
  "pub", "test", "todo", "type", "use",
  "Int", "Float", "String", "Bool", "Nil", "List", "Result",
  "True", "False", "Ok", "Error",
]);
const RESCRIPT_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "catch", "constraint",
  "else", "exception", "external", "false", "for", "if", "in",
  "include", "lazy", "let", "module", "mutable", "of", "open",
  "private", "rec", "switch", "true", "try", "type", "when",
  "while", "with",
  "Some", "None", "Ok", "Error",
]);
const PURESCRIPT_KEYWORDS = new Set([
  "ado", "as", "case", "class", "data", "derive", "do", "else", "false",
  "forall", "foreign", "hiding", "if", "import", "in", "infix", "infixl",
  "infixr", "instance", "let", "module", "newtype", "of", "then", "true",
  "type", "where",
]);
const ELM_KEYWORDS = new Set([
  "alias", "as", "case", "effect", "else", "exposing", "if", "import",
  "in", "let", "module", "of", "port", "then", "type", "where",
]);
const FSHARP_KEYWORDS = new Set([
  "abstract", "and", "as", "assert", "base", "begin", "class", "default",
  "delegate", "do", "done", "downcast", "downto", "elif", "else", "end",
  "exception", "extern", "false", "finally", "fixed", "for", "fun",
  "function", "global", "if", "in", "inherit", "inline", "interface",
  "internal", "lazy", "let", "match", "member", "module", "mutable",
  "namespace", "new", "not", "null", "of", "open", "or", "override",
  "private", "public", "rec", "return", "sig", "static", "struct",
  "then", "to", "true", "try", "type", "upcast", "use", "val", "void",
  "when", "while", "with", "yield",
]);
const SOLIDITY_KEYWORDS = new Set([
  "abstract", "anonymous", "as", "assembly", "break", "calldata", "catch",
  "constant", "constructor", "continue", "contract", "delete", "do", "else",
  "emit", "enum", "error", "event", "external", "fallback", "false", "for",
  "function", "if", "immutable", "import", "indexed", "interface",
  "internal", "is", "library", "mapping", "memory", "modifier", "new",
  "override", "payable", "pragma", "private", "public", "pure", "receive",
  "require", "return", "revert", "storage", "struct", "super", "this",
  "transient", "true", "try", "type", "unchecked", "unicode", "using",
  "view", "virtual", "while",
]);
const MOVE_KEYWORDS = new Set([
  "abort", "acquires", "address", "as", "assert", "bool", "break",
  "const", "continue", "copy", "drop", "else", "entry", "enum", "false",
  "for", "friend", "fun", "has", "if", "inline", "key", "let", "loop",
  "macro", "match", "module", "mut", "native", "phantom", "public",
  "return", "script", "Self", "signer", "spec", "store", "struct",
  "true", "use", "u8", "u16", "u32", "u64", "u128", "u256", "vector",
  "while",
]);
const CAIRO_KEYWORDS = new Set([
  "as", "assert", "break", "const", "continue", "else", "enum", "extern",
  "false", "fn", "for", "if", "impl", "let", "loop", "match", "mod", "mut",
  "of", "pub", "ref", "return", "self", "Self", "struct", "super", "trait",
  "true", "type", "use", "while",
  "bool", "felt252", "u8", "u16", "u32", "u64", "u128", "u256", "usize",
  "i8", "i16", "i32", "i64", "i128", "ByteArray", "Array", "Span", "Box",
  "Option", "Result", "Some", "None", "Ok", "Err", "Drop", "Copy", "Clone",
  "Serde", "PartialEq", "Default", "panic", "assert_eq", "assert_ne",
]);
const TACT_KEYWORDS = new Set([
  "abstract", "as", "asm", "bounced", "catch", "const", "contract", "do",
  "else", "extends", "external", "false", "foreach", "fun", "get", "if",
  "import", "in", "init", "let", "map", "mutates", "native",
  "null", "override", "receive", "repeat", "return", "self", "struct",
  "trait", "true", "try", "until", "virtual", "while", "with",
  "Int", "Bool", "Address", "Cell", "Slice", "String", "StringBuilder",
]);
const NOIR_KEYWORDS = new Set([
  "as", "assert", "break", "comptime", "continue", "crate", "dep", "else",
  "false", "fn", "for", "global", "if", "impl", "in", "let", "loop", "mod",
  "mut", "pub", "return", "self", "Self", "struct", "super", "trait",
  "true", "type", "unconstrained", "unsafe", "use", "where", "while",
  "Field", "bool", "u8", "u16", "u32", "u64", "u128", "i8", "i16", "i32",
  "i64", "i128", "str", "fmtstr",
]);
const VYPER_KEYWORDS = new Set([
  "and", "as", "assert", "break", "constant", "continue", "def", "elif",
  "else", "event", "exports", "flag", "for", "from", "if", "immutable",
  "import", "in", "initializes", "interface", "is", "log", "not", "or",
  "pass", "raise", "return", "self", "struct", "enum", "uses", "while",
  "True", "False", "empty", "max_value", "min_value", "convert", "len",
  "external", "internal", "deploy", "payable", "nonpayable", "view",
  "pure", "nonreentrant", "uint256", "int256", "address", "bool",
  "bytes32", "decimal", "String", "Bytes", "DynArray", "HashMap",
]);
const FE_KEYWORDS = new Set([
  "as", "break", "const", "contract", "continue", "else", "emit", "enum",
  "false", "fn", "for", "if", "impl", "in", "let", "loop", "mod", "mut",
  "pub", "return", "self", "Self", "struct", "super", "trait", "true",
  "type", "use", "where", "while",
  "address", "bool", "u8", "u16", "u32", "u64", "u128", "u256", "i8",
  "i16", "i32", "i64", "i128", "i256", "Array", "Map",
]);
const HUFF_KEYWORDS = new Set([
  "define", "include", "macro", "fn", "constant", "table",
  "jumptable", "jumptable__packed", "function", "event", "error",
  "takes", "returns", "view", "pure", "payable", "nonpayable",
  "indexed", "anonymous", "memory", "calldata", "storage",
  "stop", "add", "mul", "sub", "div", "sdiv", "mod", "smod",
  "addmod", "mulmod", "exp", "signextend", "lt", "gt", "slt",
  "sgt", "eq", "iszero", "and", "or", "xor", "not", "byte",
  "shl", "shr", "sar", "sha3", "keccak256", "address", "balance",
  "origin", "caller", "callvalue", "calldataload", "calldatasize",
  "calldatacopy", "codesize", "codecopy", "gasprice", "extcodesize",
  "extcodecopy", "returndatasize", "returndatacopy", "extcodehash",
  "blockhash", "coinbase", "timestamp", "number", "prevrandao",
  "difficulty", "gaslimit", "chainid", "selfbalance", "basefee",
  "blobhash", "blobbasefee", "pop", "mload", "mstore", "mstore8",
  "sload", "sstore", "jump", "jumpi", "pc", "msize", "gas",
  "jumpdest", "tload", "tstore", "mcopy", "log0", "log1", "log2",
  "log3", "log4", "create", "call", "callcode", "return",
  "delegatecall", "create2", "staticcall", "revert", "invalid",
  "selfdestruct", "bool", "string", "bytes", "byte", "uint", "int",
  "__FUNC_SIG", "__EVENT_HASH", "__ERROR", "__codesize",
  "__tablestart", "__tablesize", "__RIGHTPAD", "__LEFTPAD",
  "FREE_STORAGE_POINTER",
  ...Array.from({ length: 33 }, (_, i) => `push${i}`),
  ...Array.from({ length: 16 }, (_, i) => `dup${i + 1}`),
  ...Array.from({ length: 16 }, (_, i) => `swap${i + 1}`),
  ...Array.from({ length: 32 }, (_, i) => `uint${(i + 1) * 8}`),
  ...Array.from({ length: 32 }, (_, i) => `int${(i + 1) * 8}`),
  ...Array.from({ length: 32 }, (_, i) => `bytes${i + 1}`),
].flatMap((w) => [w, w.toUpperCase()]));
const YUL_KEYWORDS = new Set([
  "object", "code", "data", "function", "let", "if", "switch",
  "case", "default", "for", "break", "continue", "leave",
  "true", "false", "hex", "datasize", "dataoffset", "datacopy",
  "setimmutable", "loadimmutable", "linkersymbol", "memoryguard",
  "stop", "add", "mul", "sub", "div", "sdiv", "mod", "smod",
  "addmod", "mulmod", "exp", "signextend", "lt", "gt", "slt",
  "sgt", "eq", "iszero", "and", "or", "xor", "not", "byte",
  "shl", "shr", "sar", "keccak256", "address", "balance",
  "origin", "caller", "callvalue", "calldataload", "calldatasize",
  "calldatacopy", "codesize", "codecopy", "gasprice", "extcodesize",
  "extcodecopy", "returndatasize", "returndatacopy", "extcodehash",
  "blockhash", "coinbase", "timestamp", "number", "prevrandao",
  "difficulty", "gaslimit", "chainid", "selfbalance", "basefee",
  "blobhash", "blobbasefee", "pop", "mload", "mstore", "mstore8",
  "sload", "sstore", "jump", "jumpi", "pc", "msize", "gas",
  "jumpdest", "tload", "tstore", "mcopy", "log0", "log1", "log2",
  "log3", "log4", "create", "call", "callcode", "return",
  "delegatecall", "create2", "staticcall", "revert", "invalid",
  "selfdestruct",
]);
const SV_KEYWORDS = new Set([
  "accept_on", "alias", "always", "always_comb", "always_ff", "always_latch",
  "and", "assert", "assign", "assume", "automatic", "before", "begin", "bind",
  "bins", "binsof", "bit", "break", "buf", "bufif0", "bufif1", "byte", "case",
  "casex", "casez", "cell", "chandle", "checker", "class", "clocking", "cmos",
  "config", "const", "constraint", "context", "continue", "cover", "covergroup",
  "coverpoint", "cross", "deassign", "default", "defparam", "design", "disable",
  "dist", "do", "edge", "else", "end", "endcase", "endchecker", "endclass",
  "endclocking", "endconfig", "endfunction", "endgenerate", "endgroup",
  "endinterface", "endmodule", "endpackage", "endprimitive", "endprogram",
  "endproperty", "endspecify", "endsequence", "endtable", "endtask", "enum",
  "event", "eventually", "expect", "export", "extends", "extern", "final",
  "first_match", "for", "force", "foreach", "forever", "fork", "forkjoin",
  "function", "generate", "genvar", "global", "highz0", "highz1", "if",
  "iff", "ifnone", "ignore_bins", "illegal_bins", "implements", "implies",
  "import", "incdir", "include", "initial", "inout", "input", "inside",
  "instance", "int", "integer", "interconnect", "interface", "intersect",
  "join", "join_any", "join_none", "large", "let", "liblist", "library",
  "local", "localparam", "logic", "longint", "macromodule", "matches",
  "medium", "modport", "module", "nand", "negedge", "nettype", "new",
  "nexttime", "nmos", "nor", "noshowcancelled", "not", "notif0", "notif1",
  "null", "or", "output", "package", "packed", "parameter", "pmos",
  "posedge", "primitive", "priority", "program", "property", "protected",
  "pull0", "pull1", "pulldown", "pullup", "pulsestyle_ondetect",
  "pulsestyle_onevent", "pure", "rand", "randc", "randcase", "randsequence",
  "rcmos", "real", "realtime", "ref", "reg", "reject_on", "release",
  "repeat", "restrict", "return", "rnmos", "rpmos", "rtran", "rtranif0",
  "rtranif1", "s_always", "s_eventually", "s_nexttime", "s_until",
  "s_until_with", "scalared", "sequence", "shortint", "shortreal", "showcancelled",
  "signed", "small", "soft", "solve", "specify", "specparam", "static",
  "string", "strong", "strong0", "strong1", "struct", "super", "supply0",
  "supply1", "sync_accept_on", "sync_reject_on", "table", "tagged", "task",
  "this", "throughout", "time", "timeprecision", "timeunit", "tran",
  "tranif0", "tranif1", "tri", "tri0", "tri1", "triand", "trior", "trireg",
  "type", "typedef", "union", "unique", "unique0", "until", "until_with",
  "untyped", "use", "uwire", "var", "vectored", "virtual", "void", "wait",
  "wait_order", "wand", "weak", "weak0", "weak1", "while", "wildcard",
  "wire", "with", "within", "wor", "xnor", "xor",
  "define", "undef", "ifdef", "ifndef", "elsif", "endif", "timescale",
  "default_nettype", "celldefine", "endcelldefine", "unconnected_drive",
  "nounconnected_drive", "pragma", "line", "begin_keywords", "end_keywords",
  "resetall", "accelerate", "autoexpand_vectornets", "disable_portfaults",
  "enable_portfaults", "expand_vectornets", "noaccelerate",
  "noexpand_vectornets", "noremove_gatenames", "noremove_netnames",
  "nosuppress_faults", "remove_gatenames", "remove_netnames",
  "suppress_faults", "delay_mode_distributed", "delay_mode_path",
  "delay_mode_unit", "delay_mode_zero",
]);
const VHDL_KEYWORDS = new Set([
  "abs", "access", "after", "alias", "all", "and", "architecture", "array",
  "assert", "attribute", "begin", "block", "body", "buffer", "bus", "case",
  "component", "configuration", "constant", "context", "cover", "default",
  "disconnect", "downto", "else", "elsif", "end", "entity", "exit", "fairness",
  "file", "for", "force", "function", "generate", "generic", "group",
  "guarded", "if", "impure", "in", "inertial", "inout", "is", "label",
  "library", "linkage", "literal", "loop", "map", "mod", "nand", "new",
  "next", "nor", "not", "null", "of", "on", "open", "or", "others", "out",
  "package", "parameter", "port", "postponed", "procedure", "process",
  "property", "protected", "pure", "range", "record", "register", "reject",
  "release", "rem", "report", "restrict", "return", "rol", "ror", "select",
  "sequence", "severity", "shared", "signal", "sla", "sll", "sra", "srl",
  "strong", "subtype", "then", "to", "transport", "type", "unaffected",
  "units", "until", "use", "variable", "view", "vmode", "vprop", "vunit",
  "wait", "when", "while", "with", "xnor", "xor",
  // 预定义类型/子类型与属性名（引用口径同关键字排除）。
  "bit", "bit_vector", "boolean", "character", "integer", "natural",
  "positive", "real", "severity_level", "string", "time", "delay_length",
  "file_open_kind", "file_open_status", "std_logic", "std_logic_vector",
  "std_ulogic", "std_ulogic_vector", "signed", "unsigned", "unresolved_signed",
  "unresolved_unsigned", "u_signed", "u_unsigned",
]);
const ADA_KEYWORDS = new Set([
  "abort", "abs", "abstract", "accept", "access", "aliased", "all", "and",
  "array", "at", "begin", "body", "case", "constant", "declare", "delay",
  "delta", "digits", "do", "else", "elsif", "end", "entry", "exception",
  "exit", "for", "from", "function", "generic", "goto", "if", "in",
  "interface", "is", "limited", "loop", "mod", "new", "not", "null", "of",
  "or", "others", "out", "overriding", "package", "parallel", "pragma",
  "private", "procedure", "protected", "raise", "range", "record", "rem",
  "renames", "requeue", "return", "reverse", "select", "separate", "some",
  "subtype", "synchronized", "tagged", "task", "terminate", "then", "type",
  "until", "use", "when", "while", "with", "xor",
  // 预定义类型名（引用口径同关键字排除）。
  "boolean", "character", "wide_character", "wide_wide_character",
  "integer", "natural", "positive", "float", "duration", "string",
  "wide_string", "wide_wide_string",
]);
const FORTRAN_KEYWORDS = new Set([
  "abstract", "action", "advance", "all", "allocatable", "allocate", "and",
  "assign", "associate", "asynchronous", "backspace", "bind", "block",
  "call", "case", "change", "character", "class", "close", "codimension",
  "common", "complex", "concurrent", "contiguous", "continue",
  "critical", "cycle", "data", "deallocate", "default", "deferred",
  "dimension", "do", "double", "elemental", "else", "elseif", "end",
  "endassociate", "endblock", "endcritical", "enddo", "endenum",
  "endfile", "endforall", "endfunction", "endif", "endinterface",
  "endmodule", "endprogram", "endselect", "endsubmodule", "endsubroutine",
  "endteam", "endtype", "endwhere", "entry", "enum", "enumerator", "eq",
  "eqv", "errmsg", "error", "exit", "explicit", "extends", "external",
  "false", "file", "final", "forall", "form", "format", "function",
  "generic", "goto", "if", "implicit", "import", "in", "include", "inout",
  "inquire", "integer", "intent", "interface", "intrinsic", "kind", "le",
  "len", "local", "local_init", "logical", "lt", "module", "mold", "name",
  "namelist", "ne", "neqv", "none", "non_intrinsic", "non_overridable",
  "non_recursive", "nopass", "not", "nullify", "only", "open", "operator",
  "optional", "or", "out", "parameter", "pass", "pause", "pointer",
  "precision", "print", "private", "procedure", "program", "protected",
  "public", "pure", "read", "real", "recursive", "reduce", "result",
  "return", "rewind", "save", "select", "sequence", "shared", "source",
  "stat", "stop", "submodule", "subroutine", "sync", "target", "team",
  "then", "true", "type", "use", "value", "volatile", "wait", "where",
  "while", "write",
]);
const COBOL_KEYWORDS = new Set([
  "accept", "access", "add", "address", "advancing", "after", "all",
  "alphabet", "alphabetic", "alphanumeric", "also", "alter", "alternate",
  "and", "any", "are", "area", "areas", "assign", "at", "author",
  "before", "binary", "blank", "block", "by", "call", "cancel", "cd",
  "cf", "ch", "character", "characters", "class", "class-id", "close",
  "cobol", "code", "code-set", "collating", "column", "comma", "common",
  "communication", "comp", "comp-1", "comp-2", "comp-3", "comp-4",
  "comp-5", "compute", "configuration", "constant", "contains",
  "content", "continue", "control", "controls", "converting", "copy",
  "corresponding", "count", "currency", "data", "date", "date-compiled",
  "date-written", "day", "de", "debug-contents", "debug-item",
  "debug-line", "debug-name", "debug-sub-1", "debug-sub-2",
  "debug-sub-3", "debugging", "decimal-point", "declaratives",
  "delete", "delimited", "delimiter", "depending", "descending",
  "destination", "detail", "disable", "display", "divide", "division",
  "down", "duplicates", "dynamic", "egi", "else", "emi", "enable",
  "end", "end-accept", "end-add", "end-call", "end-compute",
  "end-delete", "end-display", "end-divide", "end-evaluate",
  "end-function", "end-if", "end-interface", "end-invoke",
  "end-method", "end-multiply", "end-perform", "end-program",
  "end-read", "end-receive", "end-return", "end-rewrite", "end-search",
  "end-start", "end-string", "end-subtract", "end-unstring",
  "end-write", "entry", "environment", "equal", "error", "esi",
  "evaluate", "every", "exception", "exit", "extend", "external",
  "false", "fd", "file", "file-control", "filler", "final", "first",
  "footing", "for", "from", "function", "function-id", "generate",
  "giving", "global", "go", "goback", "greater", "group", "heading",
  "high-value", "high-values", "i-o", "i-o-control", "identification",
  "if", "in", "index", "indexed", "indicator", "initial", "initialize",
  "initiate", "input", "input-output", "inspect", "installation",
  "into", "invalid", "invoke", "is", "just", "justified", "key",
  "label", "last", "leading", "left", "length", "less", "limit",
  "limits", "linage", "linage-counter", "line", "lines", "linkage",
  "local-storage", "lock", "low-value", "low-values", "memory",
  "merge", "message", "method", "method-id", "mode", "modules",
  "more-labels", "move", "multiple", "multiply", "native", "negative",
  "next", "no", "not", "null", "nulls", "number", "numeric",
  "numeric-edited", "object", "object-computer", "occurs", "of", "off",
  "omitted", "on", "open", "optional", "or", "order", "organization",
  "other", "output", "overflow", "packed-decimal", "padding", "page",
  "perform", "pf", "ph", "pic", "picture", "plus", "pointer",
  "position", "positive", "printing", "procedure", "procedures",
  "proceed", "processing", "program", "program-id", "purge", "queue",
  "quote", "quotes", "random", "rd", "read", "receive", "record",
  "records", "recursive", "redefines", "reel", "reference",
  "references", "relative", "release", "remainder", "removal",
  "renames", "replace", "replacing", "report", "reporting", "reports",
  "repository", "rerun", "reserve", "reset", "return", "returning",
  "reversed", "rewind", "rewrite", "rf", "rh", "right", "rounded",
  "run", "same", "sd", "search", "section", "security", "segment",
  "segment-limit", "select", "send", "sentence", "separate", "sequence",
  "sequential", "set", "sign", "size", "sort", "sort-merge", "source",
  "source-computer", "space", "spaces", "special-names", "standard",
  "standard-1", "standard-2", "start", "status", "stop", "string",
  "sub-queue-1", "sub-queue-2", "sub-queue-3", "subtract", "sum",
  "suppress", "symbolic", "sync", "synchronized", "table", "tallying",
  "tape", "terminate", "test", "than", "then", "through", "thru",
  "time", "times", "to", "top", "trailing", "true", "type", "typedef",
  "unit", "unstring", "until", "up", "upon", "usage", "use", "using",
  "value", "values", "varying", "when", "with", "within", "words",
  "working-storage", "write", "zero", "zeroes", "zeros",
]);
const PASCAL_KEYWORDS = new Set([
  "absolute", "abstract", "and", "array", "as", "asm", "assembler",
  "begin", "case", "cdecl", "class", "const", "constructor",
  "destructor", "div", "do", "downto", "dynamic", "else", "end", "except", "export", "exports", "external", "false", "far", "file", "final",
  "finalization", "finally", "for", "forward", "function", "goto", "if", "implementation", "in", "inherited",
  "initialization", "inline", "interface", "is", "label", "library",
  "mod", "nil", "not", "object",
  "of", "on", "operator", "or", "out", "overload", "override", "package",
  "packed", "pascal", "private", "procedure", "program",
  "property", "protected", "public", "published", "raise", "record", "register", "reintroduce", "repeat", "resourcestring", "result", "safecall", "sealed", "self",
  "set", "shl", "shr", "static", "stdcall", "strict", "then",
  "threadvar", "to", "true", "try", "type", "unit", "until",
  "uses", "var", "varargs", "virtual", "while", "with", "xor", "exit",
  // 预定义类型名（引用口径同关键字排除）。
  "ansichar", "ansistring", "boolean", "byte", "cardinal", "char",
  "currency", "double", "extended", "int64", "integer", "longint",
  "longword", "nativeint", "nativeuint", "pansichar", "pchar", "pointer",
  "pwidechar", "shortint", "single", "smallint", "string", "uint64",
  "unicodestring", "widechar", "widestring", "word",
]);
const ASM_KEYWORDS = new Set([
  // 指令/伪指令/寄存器名（引用口径排除；定义同名时
  // 仍登记，引用不计）。
  "section", "segment", "global", "extern", "bits", "org", "align",
  "default", "rel", "abs", "equ", "times", "db", "dw", "dd", "dq",
  "dt", "resb", "resw", "resd", "resq", "byte", "word", "dword",
  "qword", "ptr", "offset", "short", "near", "far", "struc", "endstruc",
  "mov", "lea", "push", "pop", "call", "ret", "jmp", "je", "jne",
  "jz", "jnz", "ja", "jb", "jae", "jbe", "jg", "jl", "jge", "jle",
  "jo", "jno", "js", "jns", "loop", "add", "sub", "cmp", "test",
  "xor", "and", "or", "shl", "shr", "sar", "inc", "dec", "mul",
  "imul", "div", "idiv", "neg", "not", "nop", "syscall", "int",
  "hlt", "cli", "sti", "cld", "std", "xchg", "movzx", "movsx",
  "rax", "rbx", "rcx", "rdx", "rsi", "rdi", "rbp", "rsp", "rip",
  "eax", "ebx", "ecx", "edx", "esi", "edi", "ebp", "esp", "eip",
  "ax", "bx", "cx", "dx", "si", "di", "bp", "sp", "al", "bl", "cl",
  "dl", "ah", "bh", "ch", "dh", "sil", "dil", "bpl", "spl",
  "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15",
  "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7",
  "sp", "lr", "pc", "fp", "xzr", "wzr", "wsp",
  "ldr", "str", "ldp", "stp", "adrp", "adr", "bl", "blr", "br",
  "cbz", "cbnz", "tbz", "tbnz", "svc", "ret", "b",
]);
const GLSL_KEYWORDS = new Set([
  // 关键词/限定符/内建类型与内建函数（引用口径排除；
  // 定义同名时仍登记，引用不计）。
  "attribute", "const", "uniform", "varying", "buffer", "shared",
  "coherent", "volatile", "restrict", "readonly", "writeonly",
  "break", "continue", "do", "for", "while", "if", "else", "in",
  "out", "inout", "float", "int", "void", "bool", "true", "false",
  "invariant", "centroid", "discard", "return", "lowp", "mediump",
  "highp", "precision", "sampler2D", "sampler3D", "samplerCube",
  "sampler1D", "sampler2DShadow", "samplerCubeShadow", "struct",
  "layout", "flat", "smooth", "noperspective", "patch", "sample",
  "subroutine", "common", "partition", "active", "asm", "class",
  "union", "enum", "typedef", "template", "this", "goto", "switch",
  "case", "default", "inline", "noinline", "public", "static",
  "extern", "external", "interface", "long", "short", "half",
  "fixed", "unsigned", "superp", "input", "output", "filter",
  "vec2", "vec3", "vec4", "ivec2", "ivec3", "ivec4", "bvec2",
  "bvec3", "bvec4", "uvec2", "uvec3", "uvec4", "mat2", "mat3",
  "mat4", "mat2x2", "mat2x3", "mat2x4", "mat3x2", "mat3x3",
  "mat3x4", "mat4x2", "mat4x3", "mat4x4", "uint", "double",
  "dvec2", "dvec3", "dvec4", "dmat2", "dmat3", "dmat4",
  "sampler2DRect", "samplerBuffer", "sampler2DMS", "image2D",
  "texture", "texture2D", "textureProj", "textureLod", "texelFetch",
  "normalize", "length", "distance", "dot", "cross", "reflect",
  "refract", "mix", "clamp", "min", "max", "pow", "exp", "log",
  "exp2", "log2", "sqrt", "inversesqrt", "abs", "sign", "floor",
  "ceil", "fract", "mod", "step", "smoothstep", "sin", "cos",
  "tan", "asin", "acos", "atan", "radians", "degrees", "dFdx",
  "dFdy", "fwidth", "gl_Position", "gl_FragColor", "gl_FragCoord",
  "gl_PointSize", "gl_VertexID", "gl_InstanceID", "gl_FrontFacing",
  "gl_PointCoord", "gl_FragDepth", "gl_WorkGroupID",
  "gl_LocalInvocationID", "gl_GlobalInvocationID", "gl_NumWorkGroups",
]);
const HLSL_KEYWORDS = new Set([
  // 关键词/限定符/内建类型与内建函数（引用口径排除；
  // 定义同名时仍登记，引用不计）。
  "const", "static", "uniform", "extern", "volatile", "precise",
  "groupshared", "row_major", "column_major", "in", "out", "inout",
  "break", "continue", "do", "for", "while", "if", "else", "switch",
  "case", "default", "return", "discard", "struct", "class",
  "interface", "cbuffer", "tbuffer", "namespace", "typedef", "enum",
  "void", "bool", "int", "uint", "float", "half", "double", "string",
  "vector", "matrix", "true", "false", "register", "packoffset",
  "bool1", "bool2", "bool3", "bool4", "int1", "int2", "int3", "int4",
  "uint1", "uint2", "uint3", "uint4", "float1", "float2", "float3",
  "float4", "half1", "half2", "half3", "half4", "double1", "double2",
  "double3", "double4", "min16float", "min10float", "min16int",
  "min12int", "min16uint", "float2x2", "float3x3", "float4x4",
  "float2x3", "float2x4", "float3x2", "float3x4", "float4x2",
  "float4x3", "half4x4", "int4x4", "bool4x4", "double4x4",
  "Texture1D", "Texture2D", "Texture3D", "TextureCube",
  "Texture1DArray", "Texture2DArray", "TextureCubeArray",
  "Texture2DMS", "Texture2DMSArray", "RWTexture1D", "RWTexture2D",
  "RWTexture3D", "RWTexture1DArray", "RWTexture2DArray",
  "SamplerState", "SamplerComparisonState", "Buffer", "RWBuffer",
  "StructuredBuffer", "RWStructuredBuffer", "AppendStructuredBuffer",
  "ConsumeStructuredBuffer", "ByteAddressBuffer",
  "RWByteAddressBuffer", "RasterizerOrderedBuffer",
  "RasterizerOrderedStructuredBuffer", "RasterizerOrderedTexture2D",
  "texture", "sampler", "sampler1D", "sampler2D", "sampler3D",
  "samplerCUBE", "technique", "pass", "compile", "asm",
  "SV_Position", "SV_Target", "SV_Target0", "SV_Target1", "SV_Depth",
  "SV_VertexID", "SV_InstanceID", "SV_PrimitiveID", "SV_IsFrontFace",
  "SV_DispatchThreadID", "SV_GroupID", "SV_GroupThreadID",
  "SV_GroupIndex", "POSITION", "NORMAL", "TEXCOORD", "TEXCOORD0",
  "TEXCOORD1", "COLOR", "COLOR0", "TANGENT", "BINORMAL",
  "mul", "dot", "cross", "normalize", "length", "distance", "lerp",
  "clamp", "saturate", "min", "max", "pow", "sqrt", "rsqrt", "abs",
  "sign", "floor", "ceil", "frac", "fmod", "exp", "exp2", "log",
  "log2", "sin", "cos", "tan", "asin", "acos", "atan", "atan2",
  "radians", "degrees", "reflect", "refract", "step", "smoothstep",
  "transpose", "determinant", "ddx", "ddy", "fwidth", "tex2D",
  "tex2Dproj", "texCUBE", "clip", "asfloat", "asint", "asuint",
  "firstbithigh", "firstbitlow", "countbits", "reversebits",
  "AllMemoryBarrier", "GroupMemoryBarrier",
  "AllMemoryBarrierWithGroupSync", "GroupMemoryBarrierWithGroupSync",
  "DeviceMemoryBarrier", "InterlockedAdd", "InterlockedMax",
  "InterlockedMin", "numthreads", "maxvertexcount", "unroll",
  "loop", "branch", "flatten", "allow_uav_condition",
]);
const METAL_KEYWORDS = new Set([
  // 关键词/地址空间/内建类型与内建函数（引用口径
  // 排除；定义同名时仍登记，引用不计）。
  "kernel", "vertex", "fragment", "device", "constant",
  "threadgroup", "thread", "threadgroup_imageblock",
  "ray_data", "object_data", "mesh", "visible", "constexpr",
  "const", "static", "inline", "volatile", "restrict",
  "struct", "class", "enum", "union", "namespace", "using",
  "typedef", "template", "typename", "public", "private",
  "protected", "virtual", "override", "final", "friend",
  "operator", "this", "new", "delete", "sizeof", "alignof",
  "static_cast", "reinterpret_cast", "const_cast",
  "dynamic_cast", "auto", "decltype", "noexcept", "nullptr",
  "true", "false", "void", "bool", "char", "short", "int",
  "long", "float", "half", "bfloat", "unsigned", "signed",
  "size_t", "ptrdiff_t", "int8_t", "int16_t", "int32_t",
  "int64_t", "uint8_t", "uint16_t", "uint32_t", "uint64_t",
  "uchar", "ushort", "uint", "ulong", "break", "continue",
  "do", "for", "while", "if", "else", "switch", "case",
  "default", "return", "goto", "metal",
  "bool2", "bool3", "bool4", "char2", "char3", "char4",
  "uchar2", "uchar3", "uchar4", "short2", "short3", "short4",
  "ushort2", "ushort3", "ushort4", "int2", "int3", "int4",
  "uint2", "uint3", "uint4", "long2", "long3", "long4",
  "ulong2", "ulong3", "ulong4", "float2", "float3", "float4",
  "half2", "half3", "half4", "bfloat2", "bfloat3", "bfloat4",
  "float2x2", "float2x3", "float2x4", "float3x2", "float3x3",
  "float3x4", "float4x2", "float4x3", "float4x4", "half4x4",
  "packed_float2", "packed_float3", "packed_float4",
  "texture1d", "texture2d", "texture3d", "texturecube",
  "texture1d_array", "texture2d_array", "texturecube_array",
  "texture2d_ms", "texture_buffer", "depth2d", "depthcube",
  "depth2d_array", "depthcube_array", "sampler",
  "access", "read", "write", "read_write", "sample",
  "coord", "normalized", "pixel", "address", "clamp_to_edge",
  "clamp_to_zero", "clamp_to_border", "repeat",
  "mirrored_repeat", "filter", "nearest", "linear", "mip_filter",
  "buffer", "texture", "stage_in", "position", "color",
  "point_size", "point_coord", "front_facing", "clip_distance",
  "vertex_id", "instance_id", "primitive_id", "thread_position_in_grid",
  "thread_position_in_threadgroup", "threads_per_threadgroup",
  "threads_per_grid", "thread_index_in_threadgroup",
  "threadgroup_position_in_grid", "simdgroup_index_in_threadgroup",
  "thread_index_in_simdgroup", "threads_per_simdgroup",
  "quadgroup_index_in_threadgroup", "thread_index_in_quadgroup",
  "render_target_array_index", "viewport_array_index",
  "barycentric_coord", "sample_id", "sample_mask",
  "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sinh",
  "cosh", "tanh", "exp", "exp2", "exp10", "log", "log2", "log10",
  "pow", "sqrt", "rsqrt", "abs", "fabs", "floor", "ceil", "trunc",
  "round", "fract", "fmod", "min", "max", "clamp", "saturate",
  "mix", "step", "smoothstep", "sign", "length", "distance",
  "dot", "cross", "normalize", "reflect", "refract", "transpose",
  "determinant", "inverse", "radians", "degrees", "fma", "mad",
  "dfdx", "dfdy", "fwidth", "discard_fragment",
  "threadgroup_barrier", "simd_sum", "simd_max", "simd_min",
  "mem_flags", "mem_none", "mem_threadgroup", "mem_device",
  "mem_texture", "atomic_fetch_add_explicit",
  "atomic_fetch_max_explicit", "atomic_fetch_min_explicit",
  "memory_order_relaxed",
]);
const WGSL_KEYWORDS = new Set([
  // 关键词/地址空间/属性/内建类型与内建函数（引用
  // 口径排除；定义同名时仍登记，引用不计）。
  "fn", "struct", "alias", "const", "var", "override",
  "let", "if", "else", "for", "while", "loop", "switch",
  "case", "default", "return", "break", "continue",
  "discard", "true", "false", "enable", "requires",
  "diagnostic", "uniform", "storage", "workgroup",
  "private", "function", "read", "write", "read_write",
  "vertex", "fragment", "compute", "group", "binding",
  "location", "builtin", "workgroup_size", "align",
  "size", "interpolate", "invariant", "flat", "linear",
  "perspective", "centroid", "sample", "first",
  "either", "must_use", "bool", "i32", "u32", "f32",
  "f16", "vec2", "vec3", "vec4", "mat2x2", "mat2x3",
  "mat2x4", "mat3x2", "mat3x3", "mat3x4", "mat4x2",
  "mat4x3", "mat4x4", "array", "ptr", "atomic",
  "sampler", "sampler_comparison", "texture_1d",
  "texture_2d", "texture_2d_array", "texture_3d",
  "texture_cube", "texture_cube_array",
  "texture_multisampled_2d", "texture_storage_1d",
  "texture_storage_2d", "texture_storage_2d_array",
  "texture_storage_3d", "texture_depth_2d",
  "texture_depth_2d_array", "texture_depth_cube",
  "texture_depth_cube_array",
  "texture_depth_multisampled_2d", "rgba8unorm",
  "rgba8snorm", "rgba8uint", "rgba8sint", "rgba16uint",
  "rgba16sint", "rgba16float", "rgba32uint",
  "rgba32sint", "rgba32float", "position",
  "vertex_index", "instance_index", "front_facing",
  "frag_depth", "sample_index", "sample_mask",
  "local_invocation_id", "local_invocation_index",
  "global_invocation_id", "workgroup_id",
  "num_workgroups", "subgroup_size", "subgroup_id",
  "abs", "acos", "acosh", "asin", "asinh", "atan",
  "atanh", "atan2", "ceil", "clamp", "cos", "cosh",
  "countLeadingZeros", "countOneBits",
  "countTrailingZeros", "cross", "degrees",
  "determinant", "distance", "dot", "exp", "exp2",
  "extractBits", "faceForward", "firstLeadingBit",
  "firstTrailingBit", "floor", "fma", "fract",
  "frexp", "insertBits", "inverseSqrt", "ldexp",
  "length", "log", "log2", "max", "min", "mix",
  "modf", "normalize", "pow", "quantizeToF16",
  "radians", "reflect", "refract", "reverseBits",
  "round", "saturate", "sign", "sin", "sinh",
  "smoothstep", "sqrt", "step", "tan", "tanh",
  "transpose", "trunc", "all", "any", "select",
  "arrayLength", "atomicLoad", "atomicStore",
  "atomicAdd", "atomicSub", "atomicMax", "atomicMin",
  "atomicAnd", "atomicOr", "atomicXor",
  "atomicExchange", "atomicCompareExchangeWeak",
  "dpdx", "dpdxCoarse", "dpdxFine", "dpdy",
  "dpdyCoarse", "dpdyFine", "fwidth", "fwidthCoarse",
  "fwidthFine", "textureDimensions", "textureGather",
  "textureGatherCompare", "textureLoad",
  "textureNumLayers", "textureNumLevels",
  "textureNumSamples", "textureSample",
  "textureSampleBias", "textureSampleCompare",
  "textureSampleCompareLevel", "textureSampleGrad",
  "textureSampleLevel", "textureSampleBaseClampToEdge",
  "textureStore", "workgroupBarrier",
  "storageBarrier", "textureBarrier",
  "pack2x16float", "pack2x16snorm", "pack2x16unorm",
  "pack4x8snorm", "pack4x8unorm", "unpack2x16float",
  "unpack2x16snorm", "unpack2x16unorm",
  "unpack4x8snorm", "unpack4x8unorm",
]);
const SLANG_KEYWORDS = new Set([
  // HLSL 词表 + Slang 模块/泛型/接口词（引用口径
  // 排除；定义同名时仍登记，引用不计）。
  ...HLSL_KEYWORDS,
  "module", "import", "implementing", "extension",
  "property", "get", "set", "associatedtype",
  "let", "var", "mutating", "override", "public",
  "private", "internal", "protected", "virtual",
  "abstract", "sealed", "where", "generic",
  "ParameterBlock", "ConstantBuffer", "TextureBuffer",
  "SamplerState", "shader", "Differentiable",
  "IDifferentiable", "fwd_diff", "bwd_diff",
  "no_diff", "detach", "require", "capability",
  "target", "stage", "entrypoint", "export",
  "include", "__include", "extern", "global",
  "shared", "precise", "dynamic", "this",
]);
const GO_KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else",
  "fallthrough", "for", "func", "go", "goto", "if", "import", "interface",
  "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
]);
const KEYWORDS = new Set([
  "if", "for", "while", "switch", "catch", "return", "new", "typeof", "instanceof",
  "function", "class", "const", "let", "var", "import", "export", "from", "await",
  "async", "yield", "delete", "void", "in", "of", "do", "else", "throw", "case",
  "def", "print", "len", "range", "str", "int", "list", "dict", "set", "super", "self",
]);

function extOf(file: string): string {
  const dot = file.lastIndexOf(".");
  return dot >= 0 ? file.slice(dot).toLowerCase() : "";
}
/** 路径键归一（440）：反斜杠统一正斜杠。 */
export function normalizeCodeGraphFile(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}
function checkFile(file: string): string {
  file = normalizeCodeGraphFile(file);
  if (!file || file.startsWith("/") || /^[a-zA-Z]:\//.test(file) || file.split("/").includes("..")) {
    throw new CodeGraphError(`文件路径不合法：${file}`);
  }
  const ext = extOf(file);
  if (!TS_EXTS.includes(ext) && ext !== ".py" && ext !== ".go" && ext !== ".rs" && ext !== ".java" && ext !== ".kt" && ext !== ".cs" && ext !== ".php" && ext !== ".rb" && ext !== ".swift" && ext !== ".scala" && ext !== ".dart" && ext !== ".lua" && ext !== ".ex" && ext !== ".erl" && ext !== ".hs" && ext !== ".clj" && ext !== ".ml" && ext !== ".r" && ext !== ".jl" && ext !== ".c" && ext !== ".h" && ext !== ".cpp" && ext !== ".cc" && ext !== ".cxx" && ext !== ".c++" && ext !== ".hpp" && ext !== ".hh" && ext !== ".hxx" && ext !== ".pl" && ext !== ".pm" && ext !== ".sh" && ext !== ".bash" && ext !== ".ps1" && ext !== ".psm1" && ext !== ".groovy" && ext !== ".gvy" && ext !== ".zig" && ext !== ".nim" && ext !== ".cr" && ext !== ".d" && ext !== ".v" && ext !== ".odin" && ext !== ".hx" && ext !== ".gleam" && ext !== ".res" && ext !== ".resi" && ext !== ".purs" && ext !== ".elm" && ext !== ".fs" && ext !== ".fsx" && ext !== ".fsi" && ext !== ".sol" && ext !== ".move" && ext !== ".cairo" && ext !== ".tact" && ext !== ".nr" && ext !== ".vy" && ext !== ".fe" && ext !== ".huff" && ext !== ".yul" && ext !== ".sv" && ext !== ".vhd" && ext !== ".vhdl" && ext !== ".ads" && ext !== ".adb" && ext !== ".ada" && ext !== ".f90" && ext !== ".f95" && ext !== ".f03" && ext !== ".f08" && ext !== ".cob" && ext !== ".cbl" && ext !== ".cpy" && ext !== ".pas" && ext !== ".pp" && ext !== ".dpr" && ext !== ".asm" && ext !== ".s" && ext !== ".wat" && ext !== ".glsl" && ext !== ".vert" && ext !== ".frag" && ext !== ".hlsl" && ext !== ".hlsli" && ext !== ".metal" && ext !== ".wgsl" && ext !== ".slang" && ext !== ".cu" && ext !== ".cuh" && ext !== ".cl" && ext !== ".ispc" && ext !== ".mo" && ext !== ".scad" && ext !== ".cdc" && ext !== ".sw" && ext !== ".clar" && ext !== ".rkt" && ext !== ".scm" && ext !== ".ss" && ext !== ".lisp" && ext !== ".lsp" && ext !== ".el" && ext !== ".fnl" && ext !== ".janet" && ext !== ".hy") {
    throw new CodeGraphError(`不支持的语言扩展名：${file}（只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy）`);
  }
  return ext;
}

/** 剥离注释与字符串字面量（保留换行与长度量级，避免误报引用）。 */
function stripCommentsAndStrings(source: string, python: boolean, go = false, rust = false, java = false, kotlin = false, csharp = false, php = false, ruby = false, swift = false, scala = false, dart = false, lua = false, elixir = false, erlang = false, haskell = false, clojure = false, ocaml = false, rlang = false, julia = false, cpp = false, perl = false, shell = false, powershell = false, groovy = false, zig = false, nim = false, crystal = false, dlang = false, vlang = false, odin = false, haxe = false, gleam = false, rescript = false, purescript = false, fsharp = false, move = false, sv = false, vhdl = false, ada = false, fortran = false, cobol = false, pascal = false, asm = false, wat = false, wgsl = false, janet = false, hy = false): string {
  let out = "";
  let i = 0;
  const n = source.length;
  // Shell heredoc 待剥队列：<<EOF 所在行代码保留，换行后
  // 整段剥到定界行（含定界行）；<<- 定界行可带 tab 缩进。
  const shellHeredocs: { tag: string; stripTabs: boolean }[] = [];
  // PHP 混排 HTML：有 <?php/<?= 时标签外整段剥离，无标签按纯 PHP 扫。
  let inPhp = !php || !/<\?(?:php|=)/.test(source);
  const blankTo = (end: number) => {
    while (i < Math.min(end, n)) { out += source[i] === "\n" ? "\n" : " "; i++; }
  };
  // Perl 配对定界字面量扫描：返回收尾定界符之后的位置，
  // 无收尾回 -1。regex 时 [...] 字符类内的定界符不收尾。
  const scanDelimited = (start: number, regex = false): number => {
    const open = source[start]!;
    const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
    const close = pairs[open] ?? open;
    let depth = 0;
    let inClass = false;
    for (let j = start; j < n; j++) {
      const ch = source[j]!;
      if (ch === "\\") { j++; continue; }
      if (regex && ch === "[") inClass = true;
      else if (regex && ch === "]") inClass = false;
      if (inClass) continue;
      if (open !== close && ch === open) depth++;
      else if (ch === close) {
        if (open === close) { if (j > start) return j + 1; }
        else { depth--; if (depth === 0) return j + 1; }
      }
    }
    return -1;
  };
  while (i < n) {
    const c = source[i]!;
    const next = source[i + 1] ?? "";
    const prevIdent = i > 0 && /[A-Za-z0-9_$]/.test(source[i - 1]!);
    if (wat && c === ";" && next === ";") {
      // WebAssembly 行注释 ;; 到行尾。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (wat && c === "(" && next === ";") {
      // WebAssembly 块注释 (; ;) 可嵌套，整段剥离
      // （字符串内的 (; 由通用字符串分支先吃）。
      let depth = 0;
      while (i < n) {
        if (source.startsWith("(;", i)) { depth++; out += "  "; i += 2; }
        else if (source.startsWith(";)", i)) {
          depth--; out += "  "; i += 2;
          if (depth === 0) break;
        } else { out += source[i] === "\n" ? "\n" : " "; i++; }
      }
      continue;
    }
    if (asm && c === ";") {
      // Assembly（NASM）行注释 ; 到行尾（GAS x86 的 ;
      // 语句分隔同剥，宁可少报）。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (asm && c === "#" && /^[ \t]*$/.test(out.slice(out.lastIndexOf("\n") + 1))) {
      // Assembly 行首 # 注释/预处理行（ARM 立即数
      // #imm 不在行首，不剥）。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (asm && (c === "'" || c === "`")) {
      // Assembly 字符串/字符字面量 '...' 与 NASM
      // 反引号字符串整段剥离（双引号走通用分支）。
      const quote = c;
      out += " "; i++;
      while (i < n && source[i] !== "\n") {
        if (source[i] === "\\" && quote === "`") {
          out += "  "; i += 2; continue;
        }
        if (source[i] === quote) { out += " "; i++; break; }
        out += " "; i++;
      }
      continue;
    }
    if (pascal && c === "{") {
      // Pascal 花括号注释 { ... }（{$...} 编译指令同
      // 剥，include 指令在导入扫描从原文抽）。
      while (i < n && source[i] !== "}") {
        out += source[i] === "\n" ? "\n" : " "; i++;
      }
      if (i < n) { out += " "; i++; }
      continue;
    }
    if (pascal && c === "(" && next === "*") {
      // Pascal 括号星注释 (* ... *)。
      out += "  "; i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === ")")) {
        out += source[i] === "\n" ? "\n" : " "; i++;
      }
      if (i < n) { out += "  "; i += 2; }
      continue;
    }
    if (pascal && c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (pascal && c === "'") {
      // Pascal 字符串：单引号双写转义（'it''s'），反
      // 斜杠不是转义符；整段剥离不误报。
      out += " "; i++;
      while (i < n && source[i] !== "\n") {
        if (source[i] === "'") {
          if (source[i + 1] === "'") { out += "  "; i += 2; continue; }
          out += " "; i++; break;
        }
        out += " "; i++;
      }
      continue;
    }
    if (cobol && (c === "'" || c === '"')) {
      // COBOL 字符串：同种引号双写转义，反斜杠不是
      // 转义符；整段剥离不误报。排在 *> 注释之前，
      // 字符串内的 *> 不误作注释。
      const quote = c;
      out += " "; i++;
      while (i < n && source[i] !== "\n") {
        if (source[i] === quote) {
          if (source[i + 1] === quote) { out += "  "; i += 2; continue; }
          out += " "; i++; break;
        }
        out += " "; i++;
      }
      continue;
    }
    if (cobol && c === "*" && next === ">") {
      // COBOL 浮动注释 *> 到行尾。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (cobol && (i === 0 || source[i - 1] === "\n")
      && /^[\d ]{6}[*\/]/.test(source.slice(i, i + 7))) {
      // COBOL 固定格式注释行：第 1-6 列序号区后第 7 列
      // 为 * 或 /，整行剥离（自由格式代码缩进 7 列以
      // * 起头的续行会被误剥，固定格式口径优先）。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (fortran && c === "!") {
      // Fortran 行注释 !（字符串内的 ! 由字符串分支先吃）。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (fortran && (c === "'" || c === '"')) {
      // Fortran 字符串：同种引号双写转义（'it''s'），
      // 反斜杠不是转义符；整段剥离不误报。
      const quote = c;
      out += " "; i++;
      while (i < n && source[i] !== "\n") {
        if (source[i] === quote) {
          if (source[i + 1] === quote) { out += "  "; i += 2; continue; }
          out += " "; i++; break;
        }
        out += " "; i++;
      }
      continue;
    }
    if ((vhdl || ada) && c === "-" && next === "-") {
      // VHDL/Ada 行注释 --（VHDL 块注释 /* */ 走通用分支）。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (vhdl && /[xXbBoO]/.test(c) && next === '"' && !prevIdent) {
      // 位串字面量 x"FF"/b"1010"/o"17" 整段剥离，
      // 前缀字母不算引用。
      out += "  "; i += 2;
      while (i < n && source[i] !== '"' && source[i] !== "\n") {
        out += " "; i++;
      }
      if (i < n && source[i] === '"') { out += " "; i++; }
      continue;
    }
    if ((vhdl || ada) && c === "'" && source[i + 2] === "'" && !prevIdent) {
      // 字符字面量 '1'/'A' 整段剥离；属性 tick
      // （clk'event、Integer'Image）前跟标识符，不剥。
      out += "   "; i += 3;
      continue;
    }
    if (php && !inPhp) {
      if (source.startsWith("<?php", i) || source.startsWith("<?=", i)) {
        blankTo(i + (source.startsWith("<?php", i) ? 5 : 3));
        inPhp = true;
      } else {
        out += c === "\n" ? "\n" : " "; i++;
      }
      continue;
    }
    if (php && inPhp && source.startsWith("?>", i)) {
      blankTo(i + 2);
      inPhp = false;
      continue;
    }
    if (php) {
      // heredoc/nowdoc <<<EOT ... EOT（可带引号标签、闭合可缩进）。
      const heredoc = /^<<<[ \t]*(['"]?)([A-Za-z_]\w*)\1[ \t]*\r?\n/.exec(source.slice(i));
      if (heredoc) {
        const closeRe = new RegExp(`\\n[ \\t]*${heredoc[2]}(?![A-Za-z0-9_])`);
        const rest = source.slice(i + heredoc[0].length);
        const close = closeRe.exec(rest);
        const emptyClose = new RegExp(`^[ \\t]*${heredoc[2]}(?![A-Za-z0-9_])`).exec(rest);
        blankTo(emptyClose
          ? i + heredoc[0].length + emptyClose[0].length
          : close ? i + heredoc[0].length + close.index + close[0].length : n);
        continue;
      }
      // # 行注释（#[...] 是 PHP 8 属性，不是注释）。
      if (c === "#" && next !== "[") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
    }
    if (ruby) {
      // __END__ 后整段是 DATA，不扫；=begin/=end 块注释须行首。
      const atLineStart = i === 0 || source[i - 1] === "\n";
      if (atLineStart && /^__END__[ \t]*\r?\n/.test(source.slice(i))) { blankTo(n); continue; }
      if (atLineStart && /^=begin\b/.test(source.slice(i))) {
        const endAt = source.indexOf("\n=end", i);
        if (endAt >= 0) {
          const lineEnd = source.indexOf("\n", endAt + 1);
          blankTo(lineEnd < 0 ? n : lineEnd);
        } else blankTo(n);
        continue;
      }
      // # 行注释（#{...} 插值只出现在字符串内，已随字符串整段剥离）。
      if (c === "#") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      // heredoc <<~EOS / <<-EOS / <<EOS / <<"EOS" / <<'EOS'：标签行后
      // 整段剥离到闭合标签行。<< 后紧跟标识符且前为运算符/括号/逗号
      // 等才认，避免把 a << b 移位误认（b 后无换行标签闭合时不剥）。
      const heredoc = /^<<([~-]?)(['"]?)([A-Za-z_]\w*)\2/.exec(source.slice(i));
      if (heredoc && /(?:^|[\s(=,+\-*\/%<>!&|?:;\[(])$/.test(source.slice(0, i))) {
        const lineEnd = source.indexOf("\n", i);
        if (lineEnd >= 0) {
          const rest = source.slice(lineEnd + 1);
          const closeRe = new RegExp(`(?:^|\\n)[ \\t]*${heredoc[3]}(?![A-Za-z0-9_])`);
          const close = closeRe.exec(rest);
          if (close) {
            // 只剥标签行之后到闭合行（含闭合标签），标签行本身保留代码。
            out += source.slice(i, lineEnd + 1);
            i = lineEnd + 1;
            blankTo(i + close.index + close[0].length);
            continue;
          }
        }
      }
      // %w/%i/%q/%Q/%r 等百分字面量：配对定界符整段剥离。
      const pct = /^%[wWiIqQrsx]([([{<|!#\/])/.exec(source.slice(i));
      if (pct && !prevIdent) {
        const open = pct[1]!;
        const closeCh = open === "(" ? ")" : open === "[" ? "]" : open === "{" ? "}" : open === "<" ? ">" : open;
        let depth = 0;
        let j = i + pct[0].length;
        while (j < n) {
          if (source[j] === "\\") { j += 2; continue; }
          if (source[j] === open && open !== closeCh) depth++;
          else if (source[j] === closeCh) {
            if (depth === 0) { j++; break; }
            depth--;
          }
          j++;
        }
        blankTo(j);
        continue;
      }
      // 符号 :name / :name? / :@name 整段剥离不计引用（:: 作用域不剥）。
      const sym = /^:(?:@@?|\$)?[A-Za-z_]\w*[?!=]?/.exec(source.slice(i));
      if (sym && next !== ":" && source[i - 1] !== ":") { blankTo(i + sym[0].length); continue; }
    }
    if (lua) {
      // shebang 首行、-- 行注释、--[==[ ]==] 长注释与
      // [==[ ]==] 长字符串（等号个数配对收尾）整段剥离；
      // 普通引号字符串走下方通用分支。
      if (i === 0 && source.startsWith("#!")) {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      const longComment = /^--\[(=*)\[/.exec(source.slice(i));
      if (longComment) {
        const close = source.indexOf(`]${longComment[1]}]`, i + longComment[0].length);
        blankTo(close < 0 ? n : close + longComment[1]!.length + 2);
        continue;
      }
      if (c === "-" && next === "-") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      const longString = /^\[(=*)\[/.exec(source.slice(i));
      if (longString) {
        const close = source.indexOf(`]${longString[1]}]`, i + longString[0].length);
        blankTo(close < 0 ? n : close + longString[1]!.length + 2);
        continue;
      }
    }
    if (elixir) {
      // # 行注释（字符串插值 #{...} 随字符串整段剥离）、
      // """/''' heredoc、~s(...) 等 sigil、原子 :name 与
      // 字符 ?a 整段剥离不误报；关键字键 name: 不是原子。
      if (c === "#") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (source.startsWith('"""', i) || source.startsWith("'''", i)) {
        const q = source.slice(i, i + 3);
        const close = source.indexOf(q, i + 3);
        blankTo(close < 0 ? n : close + 3);
        continue;
      }
      const heredocSigil = /^~[A-Za-z]("""|''')/.exec(source.slice(i));
      if (heredocSigil && !prevIdent) {
        const q = heredocSigil[1]!;
        const close = source.indexOf(q, i + heredocSigil[0].length);
        blankTo(close < 0 ? n : close + 3);
        continue;
      }
      const sigil = /^~[A-Za-z]([([{<|\/#"'])/.exec(source.slice(i));
      if (sigil && !prevIdent) {
        const open = sigil[1]!;
        if (open === '"' || open === "'") {
          // ~s"..." 单行 sigil；三引号 heredoc sigil 上方已剥引号段，
          // 这里只处理单行形态，收尾同引号。
          let j = i + sigil[0].length;
          while (j < n && source[j] !== open && source[j] !== "\n") {
            if (source[j] === "\\") j++;
            j++;
          }
          blankTo(Math.min(j + 1, n));
          continue;
        }
        const closeCh = open === "(" ? ")" : open === "[" ? "]" : open === "{" ? "}" : open === "<" ? ">" : open;
        let depth = 0;
        let j = i + sigil[0].length;
        while (j < n) {
          if (source[j] === "\\") { j += 2; continue; }
          if (source[j] === open && open !== closeCh) depth++;
          else if (source[j] === closeCh) {
            if (depth === 0) { j++; break; }
            depth--;
          }
          j++;
        }
        // sigil 修饰符字母（如 ~r/foo/i 的 i）一并剥离。
        while (j < n && /[A-Za-z]/.test(source[j]!)) j++;
        blankTo(j);
        continue;
      }
      const atom = /^:[A-Za-z_]\w*[?!]?/.exec(source.slice(i));
      if (atom && next !== ":" && source[i - 1] !== ":") { blankTo(i + atom[0].length); continue; }
      if (c === "?" && !prevIdent && /[A-Za-z0-9_]/.test(next)) {
        blankTo(i + 2);
        continue;
      }
    }
    if (erlang) {
      // % 行注释、三引号字符串、字符字面量 $a/$\\n 整段剥离；
      // 普通字符串与引号原子 '...' 走下方通用分支。
      if (c === "%") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (source.startsWith('"""', i)) {
        const close = source.indexOf('"""', i + 3);
        blankTo(close < 0 ? n : close + 3);
        continue;
      }
      if (c === "$" && next) {
        blankTo(i + (next === "\\" ? 3 : 2));
        continue;
      }
    }
    if (haskell) {
      // shebang 首行、-- 行注释（-- 后跟运算符符号如 --> 是
      // 运算符不是注释）、{- -} 嵌套块注释（含 {-# #-} pragma）
      // 与字符字面量 'x'/'\n' 整段剥离；标识符 prime（helper'）
      // 与类型变量 'a 不是字符字面量。普通字符串走通用分支。
      if (i === 0 && source.startsWith("#!")) {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (source.startsWith("{-", i)) {
        let depth = 0;
        while (i < n) {
          if (source.startsWith("{-", i)) { depth++; out += "  "; i += 2; }
          else if (source.startsWith("-}", i)) {
            depth--; out += "  "; i += 2;
            if (depth <= 0) break;
          } else { out += source[i] === "\n" ? "\n" : " "; i++; }
        }
        continue;
      }
      if (c === "-" && next === "-" && !/[!#$%&*+.\/<=>?@\\^|~:]/.test(source[i + 2] ?? "")) {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (c === "'" && !prevIdent) {
        const ch = /^'(?:\\(?:x[0-9a-fA-F]+|o[0-7]+|\d+|.)|[^\\'\n])'/.exec(source.slice(i));
        if (ch) { blankTo(i + ch[0].length); continue; }
      }
    }
    if (clojure) {
      // #| |# 嵌套块注释（Racket）整段剥离。
      if (source.startsWith("#|", i)) {
        let depth = 0;
        while (i < n) {
          if (source.startsWith("#|", i)) { depth++; out += "  "; i += 2; }
          else if (source.startsWith("|#", i)) {
            depth--; out += "  "; i += 2;
            if (depth <= 0) break;
          } else { out += source[i] === "\n" ? "\n" : " "; i++; }
        }
        continue;
      }
      // ; 行注释与字符字面量 \a/\newline/\( 整段剥离；
      // 字符串与正则 #"..." 走通用双引号分支，关键字 :name
      // 保留供 ns 子句解析、引用处再排除。
      if (c === ";") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (c === "\\" && next && !prevIdent) {
        const ch = /^\\(?:[A-Za-z][A-Za-z0-9]*|.)/.exec(source.slice(i));
        if (ch) { blankTo(i + ch[0].length); continue; }
      }
    }
    if (janet) {
      // # 行注释与反引号长字符串（n 个反引号开、
      // 同数收，可跨行，@`...` 长缓冲区同理）
      // 整段剥离；普通字符串走通用双引号分支，
      // 关键字 :name 保留供 import 子句解析、
      // 引用处再排除，引号 'name 保留同理。
      if (c === "#") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (c === "`") {
        let ticks = 0;
        while (i + ticks < n && source[i + ticks] === "`") ticks++;
        const fence = "`".repeat(ticks);
        const close = source.indexOf(fence, i + ticks);
        blankTo(close < 0 ? n : close + ticks);
        continue;
      }
    }
    if (hy) {
      // ; 行注释、shebang 与括号字符串
      // #[[ ... ]] / #[tag[ ... ]tag] 整段
      // 剥离；普通字符串走通用双引号分支，
      // 关键字 :name 与引号 'name 保留供
      // 导入解析、引用处再排除。
      if (c === ";" || source.startsWith("#!", i)) {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (source.startsWith("#[", i)) {
        const openM = /^#\[([^\[\]]*)\[/.exec(source.slice(i));
        if (openM) {
          const close = "]" + openM[1]! + "]";
          const at = source.indexOf(close, i + openM[0].length);
          blankTo(at < 0 ? n : at + close.length);
          continue;
        }
      }
    }
    if (ocaml) {
      // (* *) 嵌套注释、{id|...|id} 引用字符串、字符字面量
      // 'a'/'\n' 与 [@@...] 属性整段剥离；类型变量 'a 与
      // prime 标识符 helper' 不是字符字面量。普通字符串走
      // 通用分支。注释内字符串按嵌套计数近似（残余）。
      if (source.startsWith("(*", i)) {
        let depth = 0;
        while (i < n) {
          if (source.startsWith("(*", i)) { depth++; out += "  "; i += 2; }
          else if (source.startsWith("*)", i)) {
            depth--; out += "  "; i += 2;
            if (depth <= 0) break;
          } else { out += source[i] === "\n" ? "\n" : " "; i++; }
        }
        continue;
      }
      const quoted = /^\{([A-Za-z_]\w*)?\|/.exec(source.slice(i));
      if (quoted) {
        const close = source.indexOf(`|${quoted[1] ?? ""}}`, i + quoted[0].length);
        blankTo(close < 0 ? n : close + (quoted[1]?.length ?? 0) + 2);
        continue;
      }
      if (source.startsWith("[@@", i) || source.startsWith("[@", i)) {
        let depth = 0;
        while (i < n) {
          if (source[i] === "[") depth++;
          else if (source[i] === "]") {
            depth--;
            out += " "; i++;
            if (depth <= 0) break;
            continue;
          }
          out += source[i] === "\n" ? "\n" : " "; i++;
        }
        continue;
      }
      if (c === "'" && !prevIdent) {
        const ch = /^'(?:\\(?:x[0-9a-fA-F]{2}|o[0-7]{3}|\d{3}|.)|[^\\'\n])'/.exec(source.slice(i));
        if (ch) { blankTo(i + ch[0].length); continue; }
      }
    }
    if (fsharp) {
      // (* *) 嵌套块注释、[<...>] 属性、逐字字符串
      // @"..."/$@"..."/@$"..."（"" 转义）与字符字面量
      // 'a'/'\n' 整段剥离；类型变量 'T 与 prime 标识符
      // helper' 不是字符字面量。// 行注释、三引号与
      // 普通/插值字符串走通用分支（插值洞随字符串剥离）。
      if (source.startsWith("(*", i)) {
        let depth = 0;
        while (i < n) {
          if (source.startsWith("(*", i)) { depth++; out += "  "; i += 2; }
          else if (source.startsWith("*)", i)) {
            depth--; out += "  "; i += 2;
            if (depth <= 0) break;
          } else { out += source[i] === "\n" ? "\n" : " "; i++; }
        }
        continue;
      }
      if (source.startsWith("[<", i)) {
        const close = source.indexOf(">]", i + 2);
        blankTo(close < 0 ? n : close + 2);
        continue;
      }
      const verbatim = /^(?:\$@|@\$|@)"/.exec(source.slice(i));
      if (verbatim) {
        let j = i + verbatim[0].length;
        while (j < n) {
          if (source[j] === '"') {
            if (source[j + 1] === '"') { j += 2; continue; }
            j++;
            break;
          }
          j++;
        }
        blankTo(j);
        continue;
      }
      if (c === "'" && !prevIdent) {
        const ch = /^'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)|[^\\'\n])'/.exec(source.slice(i));
        if (ch) { blankTo(i + ch[0].length); continue; }
      }
    }
    if (perl) {
      // POD（行首 =word 到 =cut）、__END__/__DATA__ 后整段、
      // heredoc、q/qq/qw/qx/qr/m/s/tr/y 定界字面量、=~ 后裸
      // 正则与 # 注释整段剥离不误报；$#array 的 # 不是注释，
      // 普通引号字符串走下方通用分支，插值洞随字符串整段剥离。
      const atLineStart = i === 0 || source[i - 1] === "\n";
      if (atLineStart && /^__(?:END|DATA)__\b/.test(source.slice(i))) { blankTo(n); continue; }
      if (atLineStart && /^=[A-Za-z]/.test(source.slice(i))) {
        const cut = /^=cut\b/m.exec(source.slice(i));
        if (cut) {
          const lineEnd = source.indexOf("\n", i + cut.index);
          blankTo(lineEnd < 0 ? n : lineEnd);
        } else blankTo(n);
        continue;
      }
      const heredoc = /^<<(~)?[ \t]*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|([A-Za-z_]\w*))/.exec(source.slice(i));
      if (heredoc && /(?:^|[\s(=,;+\-*\/%<>!&|?:\[{]|\b(?:print|say|return|die|warn))$/.test(source.slice(0, i).trimEnd() + (source[i - 1] === " " ? " " : ""))) {
        const tag = (heredoc[2] ?? heredoc[3] ?? heredoc[4])!;
        const lineEnd = source.indexOf("\n", i);
        if (lineEnd >= 0) {
          const rest = source.slice(lineEnd + 1);
          const closeRe = new RegExp(`(?:^|\n)[ \\t]*${tag}(?![A-Za-z0-9_])`);
          const close = closeRe.exec(rest);
          if (close) {
            out += source.slice(i, lineEnd + 1);
            i = lineEnd + 1;
            blankTo(i + close.index + close[0].length);
            continue;
          }
        }
      }
      const qop = /^(qq|qw|qr|qx|q|m|s|tr|y)(?![A-Za-z0-9_])[ \t]*([^\w\s=;:,.-])/.exec(source.slice(i));
      if (qop && !prevIdent && !/[$@%&]$/.test(source.slice(0, i).trimEnd())
        && !/(?:->|::)$/.test(source.slice(0, i).trimEnd())
        && !/\b(?:sub|package|use|require|goto|last|next|redo)$/.test(source.slice(0, i).trimEnd())) {
        const delimAt = i + qop[0].length - 1;
        const isRegex = qop[1] === "qr" || qop[1] === "m" || qop[1] === "s";
        const firstEnd = scanDelimited(delimAt, isRegex);
        if (firstEnd > 0) {
          let end = firstEnd;
          let ok = true;
          if (qop[1] === "s" || qop[1] === "tr" || qop[1] === "y") {
            let j = firstEnd;
            while (j < n && (source[j] === " " || source[j] === "\t")) j++;
            // s/foo/bar/ 同定界符：第二段与第一段共用中间的
            // 定界符，从 firstEnd-1 起扫（s{foo}{bar} 配对式
            // 则第二段自带开定界符）。
            if (j === firstEnd && !"([{<".includes(source[delimAt]!)) j = firstEnd - 1;
            if (j < n && /[^\w\s=;:,]/.test(source[j]!)) {
              const secondEnd = scanDelimited(j, false);
              if (secondEnd > 0) end = secondEnd;
              else ok = false;
            } else ok = false;
          }
          if (ok) {
            while (end < n && /[a-z]/.test(source[end]!)) end++;
            blankTo(end);
            continue;
          }
        }
      }
      if (c === "/" && /(?:=~|!~|=(?![=~>])|\(|,|\{|&&|\|\||!|\?|\breturn|\bgrep|\bmap)$/.test(source.slice(0, i).trimEnd())) {
        const end = scanDelimited(i, true);
        if (end > 0) {
          let j = end;
          while (j < n && /[a-z]/.test(source[j]!)) j++;
          blankTo(j);
          continue;
        }
      }
      if (c === "#" && source[i - 1] !== "$") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
    }
    if (powershell) {
      // PowerShell：<# #> 块注释、here-string（@"..."@ /
      // @'...'@，收尾定界须在行首）、单引号（'' 转义）与
      // 双引号（`" 与 "" 转义，插值洞随字符串整段剥离）、
      // # 行注释（词首才算，a#b 是参数字面量）、反引号
      // 转义整段剥离不误报。
      if (source.startsWith("<#", i)) {
        const close = source.indexOf("#>", i + 2);
        blankTo(close < 0 ? n : close + 2);
        continue;
      }
      const here = /^@(["'])[ \t]*\r?\n/.exec(source.slice(i));
      if (here) {
        const closeRe = new RegExp(`\\n${here[1]}@`);
        const rest = source.slice(i + here[0].length);
        const close = closeRe.exec(rest);
        blankTo(close ? i + here[0].length + close.index + 3 : n);
        continue;
      }
      if (c === "#" && (i === 0 || /[\s;{}()|&]/.test(source[i - 1]!))) {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < n) {
          if (c === '"' && source[j] === "`") { j += 2; continue; }
          if (source[j] === c) {
            // '' / "" 是转义引号（后跟非分隔符才认，避免把
            // "a" "b" 两串误并；单引号 '' 同理）。
            if (source[j + 1] === c && !/[\s;|&(){}]/.test(source[j + 2] ?? " ")) {
              j += 2; continue;
            }
            j++; break;
          }
          j++;
        }
        blankTo(Math.min(j, n));
        continue;
      }
      if (c === "`" && next) {
        blankTo(i + 2);
        continue;
      }
    }
    if (shell) {
      // Shell：# 只在词首（行首或空白/;|&() 之后）是注释，
      // ${#arr[@]}、$#、a#b 不是；单引号无转义可跨行，
      // $'...' 按转义扫；双引号可跨行整段剥离（插值洞
      // 随之剥离）；heredoc 正文整段剥离；反引号内是命令
      // 不剥（下方通用分支已排除 shell）。算术 (( a << b ))
      // 的移位不是 heredoc，<<< 是 herestring 不是 heredoc。
      if (c === "\n" && shellHeredocs.length) {
        out += "\n"; i++;
        for (const hd of shellHeredocs.splice(0)) {
          while (i < n) {
            const lineEnd = source.indexOf("\n", i);
            const lineText = source.slice(i, lineEnd < 0 ? n : lineEnd);
            const cmp = hd.stripTabs ? lineText.replace(/^\t+/, "") : lineText;
            blankTo(lineEnd < 0 ? n : lineEnd);
            if (cmp === hd.tag) break;
            if (lineEnd < 0) break;
            out += "\n"; i++;
          }
        }
        continue;
      }
      if (c === "#" && (i === 0 || /[\s;|&()]/.test(source[i - 1]!))) {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      if (c === "'" || c === '"') {
        const ansiC = c === "'" && source[i - 1] === "$";
        let j = i + 1;
        while (j < n) {
          if ((ansiC || c === '"') && source[j] === "\\") { j += 2; continue; }
          if (source[j] === c) { j++; break; }
          j++;
        }
        blankTo(Math.min(j, n));
        continue;
      }
      if (c === "<" && next === "<" && source[i + 2] !== "<" && source[i - 1] !== "<") {
        const hd = /^<<(-)?[ \t]*(?:'([A-Za-z_][\w-]*)'|"([A-Za-z_][\w-]*)"|\\?([A-Za-z_][\w-]*))/.exec(source.slice(i));
        const lineStart = source.lastIndexOf("\n", i - 1) + 1;
        const prefix = source.slice(lineStart, i);
        const arith = prefix.lastIndexOf("((") > prefix.lastIndexOf("))");
        if (hd && !arith) {
          shellHeredocs.push({
            tag: (hd[2] ?? hd[3] ?? hd[4])!,
            stripTabs: hd[1] === "-",
          });
          out += hd[0]; i += hd[0].length;
          continue;
        }
      }
    }
    if (julia && source.startsWith("#=", i)) {
      // Julia 块注释 #= ... =# 可嵌套，整段剥离不误报。
      let depth = 0;
      while (i < n) {
        if (source.startsWith("#=", i)) { depth++; out += "  "; i += 2; }
        else if (source.startsWith("=#", i)) {
          depth--; out += "  "; i += 2;
          if (depth <= 0) break;
        } else { out += source[i] === "\n" ? "\n" : " "; i++; }
      }
      continue;
    }
    if (julia && c === "'" && !prevIdent && !/[)\]}0-9]/.test(source[i - 1] ?? "")) {
      // Julia 字符字面量 'x'/'\n'/'\u1234' 整段剥离；A' 是
      // 转置运算符（前跟标识符/括号），不按字符剥离。
      const ch = /^'(?:\\(?:u[0-9a-fA-F]{1,6}|U[0-9a-fA-F]{1,8}|x[0-9a-fA-F]{1,2}|.)|[^\\'\n])'/.exec(source.slice(i));
      if (ch) { blankTo(i + ch[0].length); continue; }
    }
    if (rlang && !prevIdent && (c === "r" || c === "R")) {
      // R 原始字符串 r"(...)" / r"--[...]--"（4.0+）：括号
      // ()/[]/{} 配对、横线数配对，内容整段剥离不误报。
      const raw = /^[rR](["'])(-*)(\(|\[|\{)/.exec(source.slice(i));
      if (raw) {
        const closeBracket = raw[3] === "(" ? ")" : raw[3] === "[" ? "]" : "}";
        const close = `${closeBracket}${raw[2]}${raw[1]}`;
        const end = source.indexOf(close, i + raw[0].length);
        blankTo(end < 0 ? n : end + close.length);
        continue;
      }
    }
    if (dart && !prevIdent) {
      // Dart 原始字符串 r'...'/r"..."（含三引号）无转义整段剥离；
      // 三引号字符串可跨行，插值洞随字符串整段剥离。
      const raw = /^r('''|"""|'|")/.exec(source.slice(i));
      if (raw) {
        const q = raw[1]!;
        const close = source.indexOf(q, i + raw[0].length);
        blankTo(close < 0 ? n : close + q.length);
        continue;
      }
      if (source.startsWith("'''", i) || source.startsWith('"""', i)) {
        const q = source.slice(i, i + 3);
        const close = source.indexOf(q, i + 3);
        blankTo(close < 0 ? n : close + 3);
        continue;
      }
    }
    if (scala && c === "'" && !prevIdent) {
      // Scala 符号字面量 'name 整段剥离不计引用；char 字面量
      // 'x' 后跟收尾引号，走下方通用单引号分支。
      const sym = /^'[A-Za-z_]\w*/.exec(source.slice(i));
      if (sym && source[i + sym[0].length] !== "'") { blankTo(i + sym[0].length); continue; }
    }
    if (swift && !prevIdent) {
      // Swift 原始字符串（# 个数配对收尾）整段剥离；普通/多行
      // 字符串走下方通用分支，插值洞随字符串整段剥离。
      const raw = /^(#+)"""/.exec(source.slice(i)) ?? /^(#+)"/.exec(source.slice(i));
      if (raw) {
        const hashes = raw[1]!;
        const triple = raw[0].endsWith('"""');
        const close = source.indexOf(triple ? `"""${hashes}` : `"${hashes}`, i + raw[0].length);
        blankTo(close < 0 ? n : close + (triple ? 3 : 1) + hashes.length);
        continue;
      }
    }
    if (rust && !prevIdent) {
      const rest = source.slice(i);
      // 原始字符串 r"..." / r#"..."# / br#"..."#：同数 # 收尾，无转义。
      let m = /^(?:b)?r(#+)"/.exec(rest) ?? /^(?:b)?r"/.exec(rest);
      if (m) {
        const hashes = m[1] ?? "";
        const close = source.indexOf(`"${hashes}`, i + m[0].length);
        blankTo(close < 0 ? n : close + 1 + hashes.length);
        continue;
      }
      // 字节字符串 b"..."（普通字符串走下方通用分支）。
      if (/^b"/.test(rest)) {
        blankTo(i + 1);
        continue; // 下一轮通用字符串分支剥离引号内
      }
      // char/字节 char 字面量 'x'、'\n'、'\u{...}'、b'x' 整段剥离；
      // 生命周期/标签 'a 不是字面量，只剥 'a 本身防误报引用。
      m = /^b?'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/.exec(rest);
      if (m) { blankTo(i + m[0].length); continue; }
      m = /^'[A-Za-z_]\w*/.exec(rest);
      if (m) { blankTo(i + m[0].length); continue; }
      // 原始标识符 r#type 保留前缀，定义/引用处按裸名登记。
    }
    if (csharp && !prevIdent) {
      const rest = source.slice(i);
      // C# 原始字符串 """..."""（可带 $/$$ 插值前缀）：整段剥离。
      let m = /^(?:\$\$?)?"""/.exec(rest);
      if (m) {
        const close = source.indexOf('"""', i + m[0].length);
        blankTo(close < 0 ? n : close + 3);
        continue;
      }
      // 逐字字符串 @"..." / $@"..." / @$"..."："" 为转义引号，无反斜杠转义。
      m = /^(?:\$@|@\$|@)"/.exec(rest);
      if (m) {
        let j = i + m[0].length;
        while (j < n) {
          if (source[j] === '"') {
            if (source[j + 1] === '"') { j += 2; continue; }
            j++; break;
          }
          j++;
        }
        blankTo(j);
        continue;
      }
      // 插值字符串 $"..."：只剥 $，引号内（含洞）走通用字符串分支整段剥离。
      if (/^\$"/.test(rest)) { out += " "; i++; continue; }
      // 逐字标识符 @class：剥 @、保留名字本身供定义/引用登记。
      m = /^@([A-Za-z_]\w*)/.exec(rest);
      if (m) { out += ` ${m[1]}`; i += m[0].length; continue; }
    }
    if (cpp && !prevIdent) {
      // C++ 原始字符串 R"delim( ... )delim"（可带 u8/u/U/L
      // 前缀）：整段剥离，定界符内含 )" 也不误收尾。
      const raw = /^(?:u8|u|U|L)?R"([^ \t()\\]{0,16})\(/.exec(source.slice(i));
      if (raw) {
        const close = `)${raw[1]}"`;
        const endAt = source.indexOf(close, i + raw[0].length);
        blankTo(endAt < 0 ? n : endAt + close.length);
        continue;
      }
    }
    if (dlang && !prevIdent) {
      // D：/+ +/ 嵌套注释、所见即所得字符串 `...` 与
      // r"..."、十六进制字符串 x"..."、词元字符串
      // q{...}（花括号配平）、定界字符串 q"DELIM ... DELIM"
      // 与 q"(...)" 一类括号定界整段剥离不误报；普通
      // 字符串/字符字面量与 //、/* */ 注释走下方通用分支。
      const rest = source.slice(i);
      if (rest.startsWith("/+")) {
        let depth = 0;
        while (i < n) {
          if (source.startsWith("/+", i)) { depth++; out += "  "; i += 2; }
          else if (source.startsWith("+/", i)) {
            depth--; out += "  "; i += 2;
            if (depth <= 0) break;
          } else {
            out += source[i] === "\n" ? "\n" : " "; i++;
          }
        }
        continue;
      }
      if (c === "`") {
        const close = source.indexOf("`", i + 1);
        blankTo(close < 0 ? n : close + 1);
        continue;
      }
      let m = /^[rx]"/.exec(rest);
      if (m) {
        const close = source.indexOf('"', i + 2);
        blankTo(close < 0 ? n : close + 1);
        continue;
      }
      if (rest.startsWith("q{")) {
        let depth = 0;
        let j = i + 1;
        while (j < n) {
          if (source[j] === "{") depth++;
          else if (source[j] === "}") {
            depth--;
            if (depth === 0) { j++; break; }
          }
          j++;
        }
        blankTo(j);
        continue;
      }
      m = /^q"([A-Za-z_]\w*)\n/.exec(rest);
      if (m) {
        const closeTag = `\n${m[1]}"`;
        const close = source.indexOf(closeTag, i + m[0].length);
        blankTo(close < 0 ? n : close + closeTag.length);
        continue;
      }
      m = /^q"([([{<])/.exec(rest);
      if (m) {
        const open = m[1]!;
        const closeCh = open === "(" ? ")" : open === "["
          ? "]" : open === "{" ? "}" : ">";
        let depth = 0;
        let j = i + 2;
        while (j < n) {
          if (source[j] === open) depth++;
          else if (source[j] === closeCh) {
            depth--;
            if (depth === 0) { j++; break; }
          }
          j++;
        }
        if (source[j] === '"') j++;
        blankTo(j);
        continue;
      }
    }
    if (vlang && !prevIdent) {
      // V 原始字符串 r'...' / r"..."：无转义、无插值，
      // 首个同引号收尾；普通字符串/rune/注释走通用分支
      // （块注释可嵌套，见下方嵌套名单）。
      const raw = /^r(['"])/.exec(source.slice(i));
      if (raw) {
        const close = source.indexOf(raw[1]!, i + 2);
        blankTo(close < 0 ? n : close + 1);
        continue;
      }
    }
    if (crystal) {
      // Crystal：# 行注释、heredoc <<-TAG（标签可带引号）、
      // %w/%i/%q/%Q/%r 与 %(...) 百分字面量、符号 :name、
      // 表达式位置的正则字面量 /.../ 整段剥离不误报；
      // 普通字符串/字符字面量走下方通用分支，插值洞随
      // 字符串整段剥离。a / b 除法不误剥（前跟标识符/
      // 括号/数字时不是正则起头）。
      if (c === "#") {
        while (i < n && source[i] !== "\n") { out += " "; i++; }
        continue;
      }
      const heredoc = /^<<-(['"]?)([A-Za-z_]\w*)\1/.exec(source.slice(i));
      if (heredoc && /(?:^|[\s(=,+*\/%<>!&|?:;\[(])$/.test(source.slice(0, i))) {
        const lineEnd = source.indexOf("\n", i);
        if (lineEnd >= 0) {
          const rest = source.slice(lineEnd + 1);
          const closeRe = new RegExp(`(?:^|\\n)[ \\t]*${heredoc[2]}(?![A-Za-z0-9_])`);
          const close = closeRe.exec(rest);
          if (close) {
            out += source.slice(i, lineEnd + 1);
            i = lineEnd + 1;
            blankTo(i + close.index + close[0].length);
            continue;
          }
        }
      }
      const pct = /^%[wWiIqQr]?([([{<|!#\/])/.exec(source.slice(i));
      if (pct && !prevIdent && !/[)\]}]/.test(source[i - 1] ?? "")) {
        const open = pct[1]!;
        const closeCh = open === "(" ? ")" : open === "[" ? "]" : open === "{" ? "}" : open === "<" ? ">" : open;
        let depth = 0;
        let j = i + pct[0].length;
        while (j < n) {
          if (source[j] === "\\") { j += 2; continue; }
          if (source[j] === open && open !== closeCh) depth++;
          else if (source[j] === closeCh) {
            if (depth === 0) { j++; break; }
            depth--;
          }
          j++;
        }
        while (j < n && /[imx]/.test(source[j]!)) j++;
        blankTo(j);
        continue;
      }
      const sym = /^:(?:@@?|\$)?[A-Za-z_]\w*[?!=]?/.exec(source.slice(i));
      if (sym && next !== ":" && source[i - 1] !== ":") { blankTo(i + sym[0].length); continue; }
      if (c === "/" && next !== "/" && next !== "*" && next !== "=") {
        const prev = out.trimEnd();
        const prevChar = prev[prev.length - 1] ?? "";
        if (prev === "" || /[=(:,[!&|?;{+\-*\/%<>~^]/.test(prevChar)
          || /\b(?:return|when|case|raise)$/.test(prev)) {
          let j = i + 1;
          let closed = false;
          let inClass = false;
          while (j < n && source[j] !== "\n") {
            if (source[j] === "\\") { j += 2; continue; }
            if (source[j] === "[") inClass = true;
            else if (source[j] === "]") inClass = false;
            else if (source[j] === "/" && !inClass) { closed = true; j++; break; }
            j++;
          }
          if (closed) {
            while (j < n && /[imx]/.test(source[j]!)) j++;
            blankTo(j);
            continue;
          }
        }
      }
    }
    if (nim && c === "#") {
      // Nim # 行注释（## 文档注释同理）与 #[ ]# 块注释
      // （可嵌套，##[ ]## 文档块同理）整段剥离不误报。
      if (source.startsWith("#[", i) || source.startsWith("##[", i)) {
        let depth = 0;
        while (i < n) {
          if (source.startsWith("#[", i)) { depth++; out += "  "; i += 2; }
          else if (source.startsWith("]#", i)) {
            depth--; out += "  "; i += 2;
            if (depth <= 0) break;
          } else {
            out += source[i] === "\n" ? "\n" : " "; i++;
          }
        }
        continue;
      }
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (nim && !prevIdent && (source.startsWith('r"""', i)
      || source.startsWith('"""', i))) {
      // Nim 三引号字符串（可带 r 原始前缀）可跨行，内容
      // 整段剥离；收尾为首个 """（原始串内 "" 不收尾）。
      const openLen = source.startsWith('r"""', i) ? 4 : 3;
      const close = source.indexOf('"""', i + openLen);
      blankTo(close < 0 ? n : close + 3);
      continue;
    }
    if (nim && !prevIdent && source.startsWith('r"', i)) {
      // Nim 原始字符串 r"..."：无转义，首个 " 收尾
      // （"" 为转义引号、内容的一部分）。
      let j = i + 2;
      while (j < n && source[j] !== "\n") {
        if (source[j] === '"') {
          if (source[j + 1] === '"') { j += 2; continue; }
          j++; break;
        }
        j++;
      }
      blankTo(j);
      continue;
    }
    if (nim && c === "`") {
      // Nim 反引号标识符 `name`：剥反引号、保留名字本身
      // 供定义/引用登记；运算符 `+` 一类非标识符整段剥离。
      const close = source.indexOf("`", i + 1);
      const inner = close >= 0 ? source.slice(i + 1, close) : "";
      if (close >= 0 && /^[A-Za-z_]\w*$/.test(inner)
        && !inner.includes("\n")) {
        out += ` ${inner} `;
        i = close + 1;
      } else {
        blankTo(close < 0 ? n : close + 1);
      }
      continue;
    }
    if (zig && c === "\\" && next === "\\"
      && /^[ \t]*$/.test(source.slice(source.lastIndexOf("\n", i - 1) + 1, i))) {
      // Zig 多行字符串：行首（可缩进）\\ 起整行是字符串内容，
      // 逐行整段剥离不误报（续行同理逐行命中本分支）。
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (zig && c === "@" && next === '"') {
      // Zig 引号标识符 @"name"：剥 @ 与引号、保留名字本身
      // 供定义/引用登记；非标识符形状整段剥离不猜。
      const close = source.indexOf('"', i + 2);
      const inner = close >= 0 ? source.slice(i + 2, close) : "";
      if (close >= 0 && /^[A-Za-z_]\w*$/.test(inner)) {
        out += `  ${inner} `;
        i = close + 1;
      } else {
        blankTo(close < 0 ? n : close + 1);
      }
      continue;
    }
    if (haxe && c === "~" && next === "/") {
      // Haxe 正则字面量 ~/pattern/flags：整段剥离不误报
      // （\/ 转义跳过，flags 字母一并剥）。
      let j = i + 2;
      while (j < n && source[j] !== "\n") {
        if (source[j] === "\\") { j += 2; continue; }
        if (source[j] === "/") { j++; break; }
        j++;
      }
      while (j < n && /[a-z]/.test(source[j]!)) j++;
      blankTo(j);
      continue;
    }
    if (groovy && (source.startsWith("'''", i) || source.startsWith('"""', i))) {
      // Groovy 三引号字符串（单/双）可跨行，GString 插值洞
      // 随字符串整段剥离不误报。
      const quote = source.slice(i, i + 3);
      const close = source.indexOf(quote, i + 3);
      blankTo(close < 0 ? n : close + 3);
      continue;
    }
    if (groovy && source.startsWith("$/", i)) {
      // Groovy dollar-slashy 字符串 $/.../$：整段剥离。
      const close = source.indexOf("/$", i + 2);
      blankTo(close < 0 ? n : close + 2);
      continue;
    }
    if (groovy && c === "/" && next !== "/" && next !== "*" && next !== "=") {
      // Groovy slashy 字符串 /.../：只在表达式位置（赋值/括号/
      // 逗号/运算符/return 等之后）认，除法 a / b 不误剥；
      // 同行须有收尾 /（\/ 转义跳过）。
      const prev = out.trimEnd();
      const prevChar = prev[prev.length - 1] ?? "";
      if (prev === "" || /[=(:,[!&|?;{+\-*\/%<>~^]/.test(prevChar)
        || /\b(?:return|case|assert)$/.test(prev)) {
        let j = i + 1;
        let closed = false;
        while (j < n && source[j] !== "\n") {
          if (source[j] === "\\") { j += 2; continue; }
          if (source[j] === "/") { closed = true; j++; break; }
          j++;
        }
        if (closed) { blankTo(j); continue; }
      }
    }
    if (!python && !ruby && !lua && !elixir && !erlang && !haskell && !clojure && !ocaml && !rlang && !julia && !perl && !shell && !powershell && !nim && !crystal && !rescript && !janet && !hy && c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") { out += " "; i++; }
    } else if (!python && !ruby && !lua && !elixir && !erlang && !haskell && !clojure && !ocaml && !rlang && !julia && !perl && !shell && !powershell && !nim && !crystal && !gleam && !fsharp && !janet && !hy && c === "/" && next === "*") {
      // Rust/Kotlin/Swift/Scala/Dart/V/Odin/ReScript/Move 块注释可嵌套，其余语言首个 */ 收尾。
      let depth = 0;
      while (i < n) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++; out += "  "; i += 2;
          if (!rust && !kotlin && !swift && !scala && !dart && !vlang && !odin && !rescript && !move && !wgsl) {
            while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
              out += source[i] === "\n" ? "\n" : " "; i++;
            }
            if (i < n) { out += "  "; i += 2; }
            break;
          }
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth--; out += "  "; i += 2;
          if (depth <= 0) break;
        } else {
          out += source[i] === "\n" ? "\n" : " "; i++;
        }
      }
    } else if ((python || rlang || julia) && c === "#") {
      while (i < n && source[i] !== "\n") { out += " "; i++; }
    } else if ((java || kotlin || swift || scala || julia || purescript || fsharp) && source.startsWith('"""', i)) {
      // Java 文本块/Kotlin 原始字符串/Swift 多行/Scala/PureScript 三引号字符串：""" ... """ 可跨行，内容整段剥离。
      const close = source.indexOf('"""', i + 3);
      blankTo(close < 0 ? n : close + 3);
    } else if ((kotlin || swift || scala) && c === "`") {
      // Kotlin/Swift/Scala 反引号标识符：剥反引号、保留名字本身供定义/引用登记。
      out += " "; i++;
      while (i < n && source[i] !== "`" && source[i] !== "\n") { out += source[i]; i++; }
      if (i < n && source[i] === "`") { out += " "; i++; }
    } else if ((go || odin) && c === "`") {
      // Go/Odin 原始字符串：无转义、可跨行，内容整段剥离。
      out += " "; i++;
      while (i < n && source[i] !== "`") { out += source[i] === "\n" ? "\n" : " "; i++; }
      if (i < n) { out += " "; i++; }
    } else if (rescript && c === "`") {
      // ReScript 模板字符串可跨行，插值洞随字符串整段剥离。
      out += " "; i++;
      while (i < n && source[i] !== "`") {
        if (source[i] === "\\") { out += source[i + 1] === "\n" ? " \n" : "  "; i += 2; continue; }
        out += source[i] === "\n" ? "\n" : " "; i++;
      }
      if (i < n) { out += " "; i++; }
    } else if (c === '"' || (c === "'" && !sv && !vhdl && !ada && !rust && !haskell && !clojure && !janet && !hy && !ocaml && !julia && !gleam && !rescript && !fsharp && !move
      // C++ 数字分隔符 1'000'000 的 ' 不是字符字面量起头。
      && !(cpp && /[0-9]/.test(source[i - 1] ?? "") && /[0-9]/.test(next)))
      || (!sv && !python && !rust && !lua && !elixir && !erlang && !haskell && !clojure && !janet && !hy && !ocaml && !shell && !powershell && !gleam && c === "`")) {
      const quote = c;
      const triple = python && source.startsWith(quote.repeat(3), i);
      out += " "; i += triple ? 3 : 1;
      while (i < n) {
        if (triple && source.startsWith(quote.repeat(3), i)) { out += "   "; i += 3; break; }
        if (!triple && source[i] === quote) { out += " "; i++; break; }
        if (!triple && source[i] === "\n") break;
        if (source[i] === "\\") { out += source[i + 1] === "\n" ? " \n" : "  "; i += 2; continue; }
        out += source[i] === "\n" ? "\n" : " "; i++;
      }
    } else {
      out += c; i++;
    }
  }
  return out;
}

function parseImportNames(clause: string): { imported: string; local: string }[] {
  const names: { imported: string; local: string }[] = [];
  const brace = /\{([^}]*)\}/.exec(clause);
  if (brace) {
    for (const part of brace[1]!.split(",")) {
      const p = part.trim().replace(/^type\s+/, "");
      if (!p) continue;
      const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(p);
      if (m) names.push({ imported: m[1]!, local: m[2] ?? m[1]! });
    }
  }
  const ns = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
  if (ns) names.push({ imported: "*", local: ns[1]! });
  const head = clause.replace(/\{[^}]*\}/, "").replace(/\*\s+as\s+[A-Za-z_$][\w$]*/, "")
    .replace(/,/g, " ").trim();
  const def = /^([A-Za-z_$][\w$]*)$/.exec(head);
  if (def) names.push({ imported: "default", local: def[1]! });
  return names;
}

function normalizeRel(parts: string[]): string | null {
  const stack: string[] = [];
  for (const p of parts) {
    if (p === "." || p === "") continue;
    if (p === "..") {
      if (!stack.length) return null; // 逃出索引根，不猜
      stack.pop();
    } else stack.push(p);
  }
  return stack.join("/");
}

function resolveSpecifier(
  file: string, specifier: string, aliases?: PathAliases,
): { resolvedFile: string | null; external: boolean; aliasCandidates?: string[] } {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const resolved = normalizeRel((dir ? dir.split("/") : []).concat(specifier.split("/")));
    return { resolvedFile: resolved, external: false };
  }
  if (aliases) {
    // tsconfig paths：精确模式优先，其次最长前缀的 * 模式（同 TS 口径）。
    let best: { pattern: string; captured: string; prefixLen: number } | null = null;
    for (const pattern of Object.keys(aliases)) {
      const star = pattern.indexOf("*");
      if (star < 0) {
        if (pattern === specifier) { best = { pattern, captured: "", prefixLen: Infinity }; break; }
        continue;
      }
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (specifier.startsWith(prefix) && specifier.endsWith(suffix)
        && specifier.length >= prefix.length + suffix.length
        && (!best || prefix.length > best.prefixLen)) {
        best = {
          pattern,
          captured: specifier.slice(prefix.length, specifier.length - suffix.length),
          prefixLen: prefix.length,
        };
      }
    }
    if (best) {
      const candidates: string[] = [];
      for (const target of aliases[best.pattern]!) {
        const substituted = target.includes("*") ? target.replace("*", best.captured) : target;
        const normalized = normalizeRel(substituted.split("/"));
        if (normalized) candidates.push(normalized);
      }
      if (candidates.length) {
        return { resolvedFile: candidates[0]!, external: false, aliasCandidates: candidates };
      }
      return { resolvedFile: null, external: false, aliasCandidates: [] };
    }
  }
  return { resolvedFile: null, external: true };
}

/** 校验 paths 别名形状（模式至多一个 *、目标非空字符串清单、无反斜杠/绝对路径）。 */
export function validatePathAliases(aliases: PathAliases): PathAliases {
  if (!aliases || typeof aliases !== "object" || Array.isArray(aliases)) {
    throw new CodeGraphError("pathAliases 必须是对象");
  }
  const entries = Object.entries(aliases);
  if (entries.length > 200) throw new CodeGraphError("pathAliases 模式超过上限 200");
  for (const [pattern, targets] of entries) {
    if (!pattern || pattern.split("*").length > 2 || pattern.includes("\\")) {
      throw new CodeGraphError(`pathAliases 模式不合法：${pattern}`);
    }
    if (!Array.isArray(targets) || !targets.length || targets.length > 20) {
      throw new CodeGraphError(`pathAliases 目标清单不合法：${pattern}`);
    }
    for (const t of targets) {
      if (typeof t !== "string" || !t || t.startsWith("/") || t.includes("\\")
        || t.split("*").length > 2 || (pattern.includes("*") !== t.includes("*"))) {
        throw new CodeGraphError(`pathAliases 目标不合法：${pattern} → ${String(t)}`);
      }
    }
  }
  return aliases;
}

/** tsconfig extends 解析结果：文本 + 相对索引根的目录（posix，根为 ""）。 */
export interface TsconfigExtendsSource { text: string; dir: string; id?: string | undefined }
export type TsconfigExtendsResolver =
  (spec: string, fromDir: string) => TsconfigExtendsSource | null;

function parseTsconfigObject(text: string): Record<string, unknown> {
  if (Buffer.byteLength(text, "utf-8") > 256 * 1024) {
    throw new CodeGraphError("tsconfig 超过 256KiB 上限，拒绝解析");
  }
  // 剥注释（字符串内 // 不动）+ 尾逗号。
  let cleaned = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') { if (text[j] === "\\") j++; j++; }
      cleaned += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else { cleaned += c; i++; }
  }
  cleaned = cleaned.replace(/,(\s*[}\]])/g, "$1");
  let parsed: unknown;
  try { parsed = JSON.parse(cleaned); } catch {
    throw new CodeGraphError("tsconfig 不是合法 JSON（注释/尾逗号已容忍），拒绝解析 paths");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CodeGraphError("tsconfig 顶层不是对象，拒绝解析 paths");
  }
  return parsed as Record<string, unknown>;
}

function joinPosix(...parts: string[]): string {
  const out: string[] = [];
  for (const part of parts) {
    for (const seg of part.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (out.length && out[out.length - 1] !== "..") out.pop();
        else out.push("..");
      } else out.push(seg);
    }
  }
  return out.join("/");
}

interface TsconfigNode { parsed: Record<string, unknown>; dir: string }

/**
 * 抽 compilerOptions.paths 并沿 extends 链继承（第 159 批）。
 * 口径同 TS：paths/baseUrl 各自取链上最近定义（浅合并，子 paths
 * 整表替换父 paths、不逐条合并）；extends 数组后者优先于前者；
 * 相对路径按声明该选项的配置文件目录解析。相对与包名 extends
 * 都交解析器定位（第 160 批：包名由调用方沿 node_modules 解析），
 * 绝对路径/反斜杠/包名含 .. 段明示拒绝；环/超深/解析不到
 * 一律明示抛错，不静默当无别名。
 */
export function parseTsconfigPathsWithExtends(
  text: string,
  resolveExtends: TsconfigExtendsResolver,
  dir = "",
): PathAliases {
  const collect = (
    nodeText: string, nodeDir: string, id: string, depth: number, stack: string[],
  ): TsconfigNode[] => {
    if (depth > 10) throw new CodeGraphError("tsconfig extends 链超过 10 层，拒绝解析");
    if (stack.includes(id)) {
      throw new CodeGraphError(`tsconfig extends 成环：${[...stack, id].join(" → ")}`);
    }
    const parsed = parseTsconfigObject(nodeText);
    const node: TsconfigNode = { parsed, dir: nodeDir };
    const rawExtends = parsed["extends"];
    if (rawExtends === undefined) return [node];
    const specs = Array.isArray(rawExtends) ? rawExtends : [rawExtends];
    if (!specs.length || specs.length > 10 || specs.some((x) => typeof x !== "string" || !x)) {
      throw new CodeGraphError("tsconfig extends 不是非空字符串/字符串清单，拒绝解析");
    }
    const parents: TsconfigNode[] = [];
    // 数组后者优先：逆序展开，collect 结果即优先级序。
    for (const spec of [...specs].reverse() as string[]) {
      const relative = spec.startsWith("./") || spec.startsWith("../");
      if (spec.includes("\\") || spec.startsWith("/") || /^[A-Za-z]:/.test(spec)
        || (!relative && spec.split("/").some((s) => !s || s === "." || s === ".."))) {
        throw new CodeGraphError(`tsconfig extends 形状不合法：${spec}`);
      }
      const src = resolveExtends(spec, nodeDir);
      if (!src) throw new CodeGraphError(`tsconfig extends 解析不到：${spec}（自 ${nodeDir || "."}）`);
      parents.push(...collect(src.text, src.dir, src.id ?? joinPosix(src.dir, spec), depth + 1, [...stack, id]));
    }
    return [node, ...parents];
  };
  const chain = collect(text, dir, joinPosix(dir, "tsconfig.json"), 0, []);
  let pathsNode: TsconfigNode | undefined;
  let baseNode: TsconfigNode | undefined;
  let baseUrl = "";
  for (const node of chain) {
    const opts = node.parsed["compilerOptions"];
    if (opts !== undefined && (!opts || typeof opts !== "object" || Array.isArray(opts))) {
      throw new CodeGraphError("tsconfig compilerOptions 不是对象，拒绝解析");
    }
    const o = (opts ?? {}) as Record<string, unknown>;
    if (!pathsNode && o["paths"] !== undefined) pathsNode = node;
    if (!baseNode && o["baseUrl"] !== undefined) {
      if (typeof o["baseUrl"] !== "string") {
        throw new CodeGraphError("tsconfig compilerOptions.baseUrl 不是字符串，拒绝解析");
      }
      baseNode = node;
      baseUrl = o["baseUrl"];
    }
  }
  if (!pathsNode) return {};
  const rawPaths = (pathsNode.parsed["compilerOptions"] as Record<string, unknown>)["paths"];
  if (!rawPaths || typeof rawPaths !== "object" || Array.isArray(rawPaths)) {
    throw new CodeGraphError("tsconfig compilerOptions.paths 不是对象，拒绝解析");
  }
  // paths 目标相对 baseUrl（按其声明目录）或 paths 声明目录解析。
  const prefix = baseNode ? joinPosix(baseNode.dir, baseUrl) : pathsNode.dir;
  const aliases: PathAliases = {};
  for (const [pattern, targets] of Object.entries(rawPaths as Record<string, unknown>)) {
    if (!Array.isArray(targets)) throw new CodeGraphError(`tsconfig paths 目标不是清单：${pattern}`);
    aliases[pattern] = targets.map((t) => {
      if (typeof t !== "string") throw new CodeGraphError(`tsconfig paths 目标不是字符串：${pattern}`);
      return joinPosix(prefix, t) || ".";
    });
  }
  return validatePathAliases(aliases);
}

/** tsconfig project references 解析器：path 相对声明目录，定位到子项目配置。 */
export type TsconfigReferenceResolver =
  (path: string, fromDir: string) => TsconfigExtendsSource | null;

/**
 * 沿 project references 递归合并 paths 别名（第 161 批）。
 * 统一索引只有一个别名表，合并口径：本项目优先、references 按
 * 声明序、嵌套引用紧随其父；同 pattern 先到者赢不覆盖（各子项目
 * 本有自己的 paths，冲突时不猜哪份对全部文件生效，取声明序在前
 * 者并在 docs 明示）。菱形引用只收一次；成环/超 10 层/项目总数
 * 超 50/单配置引用超 50/形状不合法/解析不到一律明示抛错，
 * 不静默漏掉子项目别名。每个子项目自身仍沿 extends 链解析。
 */
export function parseTsconfigPathsWithReferences(
  text: string,
  resolveExtends: TsconfigExtendsResolver,
  resolveReference: TsconfigReferenceResolver,
  dir = "",
): PathAliases {
  const visited = new Set<string>();
  const merged: PathAliases = {};
  const visit = (
    nodeText: string, nodeDir: string, id: string, depth: number, stack: string[],
  ): void => {
    if (depth > 10) throw new CodeGraphError("tsconfig project references 超过 10 层，拒绝解析");
    if (stack.includes(id)) {
      throw new CodeGraphError(`tsconfig project references 成环：${[...stack, id].join(" → ")}`);
    }
    if (visited.has(id)) return;
    visited.add(id);
    if (visited.size > 50) throw new CodeGraphError("tsconfig project references 项目总数超过 50，拒绝解析");
    for (const [pattern, targets] of Object.entries(
      parseTsconfigPathsWithExtends(nodeText, resolveExtends, nodeDir),
    )) {
      if (!(pattern in merged)) merged[pattern] = targets;
    }
    const parsed = parseTsconfigObject(nodeText);
    const rawRefs = parsed["references"];
    if (rawRefs === undefined) return;
    if (!Array.isArray(rawRefs) || rawRefs.length > 50) {
      throw new CodeGraphError("tsconfig references 不是清单或超过 50 条，拒绝解析");
    }
    for (const ref of rawRefs) {
      if (!ref || typeof ref !== "object" || Array.isArray(ref)) {
        throw new CodeGraphError("tsconfig references 条目不是对象，拒绝解析");
      }
      const path = (ref as Record<string, unknown>)["path"];
      if (typeof path !== "string" || !path || path.includes("\\") || path.includes("\0")
        || path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
        throw new CodeGraphError(`tsconfig references path 形状不合法：${String(path)}`);
      }
      const src = resolveReference(path, nodeDir);
      if (!src) {
        throw new CodeGraphError(`tsconfig references 解析不到：${path}（自 ${nodeDir || "."}）`);
      }
      visit(src.text, src.dir, src.id ?? joinPosix(src.dir, "tsconfig.json"), depth + 1, [...stack, id]);
    }
  };
  visit(text, dir, joinPosix(dir, "tsconfig.json"), 0, []);
  return validatePathAliases(merged);
}

/**
 * 从 tsconfig 文本抽 compilerOptions.paths（容忍注释与尾逗号，baseUrl 前缀并入目标）。
 * 带 extends 时明示拒绝（须 parseTsconfigPathsWithExtends 给解析器），
 * 不静默漏掉父配置别名。解析不了明示抛错，不静默当无别名。
 */
export function parseTsconfigPaths(text: string): PathAliases {
  return parseTsconfigPathsWithExtends(text, () => {
    throw new CodeGraphError("tsconfig 带 extends，须用 parseTsconfigPathsWithExtends 解析链");
  });
}

/** 解析单文件符号（纯函数）。source 超上限明示拒绝，不截断冒充完整。 */
export function parseFileSymbols(file: string, source: string, opts?: CodeGraphOptions): FileSymbols {
  file = normalizeCodeGraphFile(file);
  const aliases = opts?.pathAliases ? validatePathAliases(opts.pathAliases) : undefined;
  const ext = checkFile(file);
  if (Buffer.byteLength(source, "utf-8") > MAX_FILE_BYTES) {
    throw new CodeGraphError(`文件超过 ${MAX_FILE_BYTES} 字节上限，拒绝索引：${file}`);
  }
  const python = ext === ".py";
  const go = ext === ".go";
  const rust = ext === ".rs";
  const java = ext === ".java";
  const kotlin = ext === ".kt";
  const csharp = ext === ".cs";
  const php = ext === ".php";
  const ruby = ext === ".rb";
  const swift = ext === ".swift";
  const scala = ext === ".scala";
  const dart = ext === ".dart";
  const lua = ext === ".lua";
  const elixir = ext === ".ex";
  const erlang = ext === ".erl";
  const haskell = ext === ".hs";
  const clojure = ext === ".clj";
  const ocaml = ext === ".ml";
  const rlang = ext === ".r";
  const julia = ext === ".jl";
  const perl = ext === ".pl" || ext === ".pm";
  const shell = ext === ".sh" || ext === ".bash";
  const powershell = ext === ".ps1" || ext === ".psm1";
  const groovy = ext === ".groovy" || ext === ".gvy";
  const zig = ext === ".zig";
  const nim = ext === ".nim";
  const crystal = ext === ".cr";
  const dlang = ext === ".d";
  const vlang = ext === ".v";
  const odin = ext === ".odin";
  const haxe = ext === ".hx";
  const gleam = ext === ".gleam";
  const rescript = ext === ".res" || ext === ".resi";
  const purescript = ext === ".purs";
  const elm = ext === ".elm";
  const fsharp = ext === ".fs" || ext === ".fsx" || ext === ".fsi";
  const solidity = ext === ".sol";
  const move = ext === ".move";
  const cairo = ext === ".cairo";
  const tact = ext === ".tact";
  const noir = ext === ".nr";
  const vyper = ext === ".vy";
  const fe = ext === ".fe";
  const huff = ext === ".huff";
  const yul = ext === ".yul";
  const sv = ext === ".sv";
  const vhdl = ext === ".vhd" || ext === ".vhdl";
  const ada = ext === ".ads" || ext === ".adb" || ext === ".ada";
  const fortran = ext === ".f90" || ext === ".f95"
    || ext === ".f03" || ext === ".f08";
  const cobol = ext === ".cob" || ext === ".cbl" || ext === ".cpy";
  const pascal = ext === ".pas" || ext === ".pp" || ext === ".dpr";
  const asm = ext === ".asm" || ext === ".s";
  const wat = ext === ".wat";
  const glsl = ext === ".glsl" || ext === ".vert" || ext === ".frag";
  const hlsl = ext === ".hlsl" || ext === ".hlsli";
  const metal = ext === ".metal";
  const wgsl = ext === ".wgsl";
  const slang = ext === ".slang";
  const cuda = ext === ".cu" || ext === ".cuh";
  const opencl = ext === ".cl";
  const ispc = ext === ".ispc";
  const modelica = ext === ".mo";
  const openscad = ext === ".scad";
  const cadence = ext === ".cdc";
  const sway = ext === ".sw";
  const clarity = ext === ".clar";
  const racket = ext === ".rkt";
  const scheme = ext === ".scm" || ext === ".ss";
  const commonLisp = ext === ".lisp" || ext === ".lsp";
  const emacsLisp = ext === ".el";
  const fennel = ext === ".fnl";
  const janet = ext === ".janet";
  const hy = ext === ".hy";
  const cpp = [".cpp", ".cc", ".cxx", ".c++", ".hpp", ".hh", ".hxx", ".cu", ".cuh"].includes(ext);
  const clang = ext === ".c" || ext === ".h" || opencl || ispc || cpp;
  const hash = createHash("sha256").update(source).digest("hex");
  // 导入的 specifier 在字符串里：先从原文抽导入，再剥离扫定义/引用。
  const imports: ImportEdge[] = [];
  const rawLines = source.split("\n");
  const stripped = stripCommentsAndStrings(source, python || vyper, go, rust, java, kotlin, csharp, php, ruby, swift, scala, dart, lua || fennel, elixir, erlang, haskell || purescript || elm, clojure || clarity || racket || scheme || commonLisp || emacsLisp || fennel, ocaml, rlang, julia, cpp, perl, shell, powershell, groovy, zig, nim, crystal, dlang, vlang, odin, haxe, gleam, rescript, purescript || elm, fsharp, move, sv, vhdl, ada, fortran, cobol, pascal, asm, wat, wgsl, janet, hy);
  const lines = stripped.split("\n");
  // Haskell module 头预扫：导出清单决定 exported（无清单全导出，
  // 无 module 头按 Main 只导出 main）；Widget(..) 记入
  // exportAllOf 供 class 方法判定。头可跨行，行号记入
  // haskellHeaderLines 供引用扫描跳过。
  let haskellExports: Set<string> | null = null;
  const haskellExportAllOf = new Set<string>();
  const haskellHeaderLines = new Set<number>();
  const haskellImportLines = new Set<number>();
  if (haskell) {
    const header = /^[ \t]*module\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)\s*(\((?:[^()]|\([^()]*\))*\))?\s*where\b/m.exec(stripped);
    if (!header) {
      haskellExports = new Set(["main"]);
    } else {
      const startLine = stripped.slice(0, header.index).split("\n").length;
      const lineCount = header[0].split("\n").length;
      for (let ln = startLine; ln < startLine + lineCount; ln++) haskellHeaderLines.add(ln);
      if (header[2] !== undefined) {
        haskellExports = new Set();
        const inner = header[2].slice(1, -1);
        for (const rawItem of inner.split(",")) {
          const item = rawItem.trim().replace(/^(?:pattern|type)\s+/, "");
          const m = /^([A-Za-z_][\w']*)\s*(?:\((.*)\))?$/.exec(item);
          if (!m) continue;
          haskellExports.add(m[1]!);
          if (m[2] !== undefined) {
            if (m[2].trim() === "..") haskellExportAllOf.add(m[1]!);
            else {
              for (const sub of m[2].split(",")) {
                const s = sub.trim();
                if (/^[A-Za-z_][\w']*$/.test(s)) haskellExports.add(s);
              }
            }
          }
        }
      }
    }
  }
  // PureScript module 头预扫：导出清单决定 exported（无清单
  // 全导出，无 module 头同样全导出）；Widget(..) 与
  // class Widget 记入 exportAllOf 供 class 方法判定，
  // module Foo.Bar 记入再导出模块集供导入边 reexport
  // 判定。头可跨行，行号记入 purescriptHeaderLines。
  let purescriptExports: Set<string> | null = null;
  const purescriptExportAllOf = new Set<string>();
  const purescriptReexportModules = new Set<string>();
  const purescriptHeaderLines = new Set<number>();
  const purescriptImportLines = new Set<number>();
  if (purescript) {
    const header = /^[ \t]*module\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)\s*(\((?:[^()]|\([^()]*\))*\))?\s*where\b/m.exec(stripped);
    if (header) {
      const startLine = stripped.slice(0, header.index).split("\n").length;
      const lineCount = header[0].split("\n").length;
      for (let ln = startLine; ln < startLine + lineCount; ln++) purescriptHeaderLines.add(ln);
      if (header[2] !== undefined) {
        purescriptExports = new Set();
        const inner = header[2].slice(1, -1);
        // 顶层逗号分项（Widget(MkWidget, Other) 内逗号不分）。
        const items: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of inner) {
          if (ch === "(") depth++;
          if (ch === ")") depth--;
          if (ch === "," && depth === 0) { items.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) items.push(cur);
        for (const rawItem of items) {
          const item = rawItem.trim();
          const mod = /^module\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)$/.exec(item);
          if (mod) {
            purescriptReexportModules.add(mod[1]!);
            purescriptExports.add(mod[1]!.split(".").pop()!);
            continue;
          }
          const cls = /^class\s+([A-Z][\w']*)$/.exec(item);
          if (cls) {
            purescriptExports.add(cls[1]!);
            purescriptExportAllOf.add(cls[1]!);
            continue;
          }
          const m = /^([A-Za-z_][\w']*)\s*(?:\((.*)\))?$/.exec(item);
          if (!m) continue;
          purescriptExports.add(m[1]!);
          if (m[2] !== undefined) {
            if (m[2].trim() === "..") purescriptExportAllOf.add(m[1]!);
            else {
              for (const sub of m[2].split(",")) {
                const t = sub.trim();
                if (/^[A-Za-z_][\w']*$/.test(t)) purescriptExports.add(t);
              }
            }
          }
        }
      }
    }
  }
  // Elm module 头预扫：exposing 清单决定 exported
  // （exposing (..) 或无 module 头全导出，头无 exposing
  // 清单则不导出）；Msg(..) 记入 exportAllOf，头可跨行，
  // 行号记入 elmHeaderLines 供引用扫描跳过。
  let elmExports: Set<string> | null = null;
  const elmExportAllOf = new Set<string>();
  const elmHeaderLines = new Set<number>();
  const elmImportLines = new Set<number>();
  // F# 跳过行：open/#load/#r 与 namespace/module 头行
  // 不算引用（导入边与定义本身另行登记）。
  const fsharpSkipLines = new Set<number>();
  if (elm) {
    const header = /^[ \t]*(?:port\s+|effect\s+)?module\s+([A-Z]\w*(?:\.[A-Z]\w*)*)\s*(?:exposing\s*(\((?:[^()]|\([^()]*\))*\)))?/m.exec(stripped);
    if (header) {
      const startLine = stripped.slice(0, header.index).split("\n").length;
      const lineCount = header[0].split("\n").length;
      for (let ln = startLine; ln < startLine + lineCount; ln++) elmHeaderLines.add(ln);
      if (header[2] === undefined) {
        elmExports = new Set();
      } else if (header[2].slice(1, -1).trim() !== "..") {
        elmExports = new Set();
        const items: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of header[2].slice(1, -1)) {
          if (ch === "(") depth++;
          if (ch === ")") depth--;
          if (ch === "," && depth === 0) { items.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) items.push(cur);
        for (const rawItem of items) {
          const m = /^([A-Za-z_]\w*)\s*(?:\((.*)\))?$/.exec(rawItem.trim());
          if (!m) continue; // 运算符 (..) 一类不登记
          elmExports.add(m[1]!);
          if (m[2]?.trim() === "..") elmExportAllOf.add(m[1]!);
        }
      }
    }
  }
  // Julia export/public 清单预扫：决定 exported（无清单默认
  // 导出）；清单行记入 juliaSkipLines 供引用扫描跳过。
  const juliaExports = new Set<string>();
  const juliaSkipLines = new Set<number>();
  if (julia) {
    lines.forEach((line, idx) => {
      const m = /^\s*(?:export|public)\s+(.+?)\s*$/.exec(line);
      if (!m) return;
      juliaSkipLines.add(idx + 1);
      for (const part of m[1]!.split(",")) {
        const nm = /^\s*@?([A-Za-z_]\w*!?)\s*$/.exec(part);
        if (nm) juliaExports.add(nm[1]!);
      }
    });
  }
  // PowerShell Export-ModuleMember 清单预扫：决定函数/
  // alias/变量 exported（无清单默认口径见定义分支）；
  // 清单行记入 psSkipLines 供引用扫描跳过。清单名在
  // 字符串里从原文抽、关键词用剥离文本核对。
  const psExports = {
    has: false,
    function: new Set<string>(),
    alias: new Set<string>(),
    variable: new Set<string>(),
  };
  const psSkipLines = new Set<number>();
  if (powershell) {
    rawLines.forEach((raw, idx) => {
      if (!/^\s*Export-ModuleMember\b/i.test(lines[idx]!)) return;
      psExports.has = true;
      psSkipLines.add(idx + 1);
      const body = raw.replace(/^\s*Export-ModuleMember\b/i, "");
      const paramRe = /-(Function|Alias|Variable|Cmdlet)\b/gi;
      const hits = [...body.matchAll(paramRe)];
      hits.forEach((hit, h) => {
        const seg = body.slice(hit.index + hit[0].length,
          h + 1 < hits.length ? hits[h + 1]!.index : undefined);
        const set = hit[1]!.toLowerCase() === "alias" ? psExports.alias
          : hit[1]!.toLowerCase() === "variable" ? psExports.variable
          : psExports.function;
        for (const tok of seg.split(/[\s,;()]+/)) {
          const name = tok.replace(/^@/, "").replace(/^['"]|['"]$/g, "");
          if (/^(?:\*|[A-Za-z_][\w-]*)$/.test(name)) set.add(name.toLowerCase());
        }
      });
    });
  }
  const cSkipLines = new Set<number>();
  const groovySkipLines = new Set<number>();
  const nimSkipLines = new Set<number>();
  const clojureSkipLines = new Set<number>();
  const dSkipLines = new Set<number>();
  const vSkipLines = new Set<number>();
  const odinSkipLines = new Set<number>();
  const haxeSkipLines = new Set<number>();
  const gleamSkipLines = new Set<number>();
  const rescriptSkipLines = new Set<number>();
  const soliditySkipLines = new Set<number>();
  const moveSkipLines = new Set<number>();
  const cairoSkipLines = new Set<number>();
  const tactSkipLines = new Set<number>();
  const noirSkipLines = new Set<number>();
  const vyperSkipLines = new Set<number>();
  const feSkipLines = new Set<number>();
  const huffSkipLines = new Set<number>();
  const svSkipLines = new Set<number>();
  const vhdlSkipLines = new Set<number>();
  const adaSkipLines = new Set<number>();
  const fortranSkipLines = new Set<number>();
  const cobolSkipLines = new Set<number>();
  const pascalSkipLines = new Set<number>();
  const asmSkipLines = new Set<number>();
  const asmGlobals = new Set<string>();
  const watSkipLines = new Set<number>();
  const watExports = new Set<string>();
  const glslSkipLines = new Set<number>();
  const hlslSkipLines = new Set<number>();
  const metalSkipLines = new Set<number>();
  const wgslSkipLines = new Set<number>();
  const slangSkipLines = new Set<number>();
  const modelicaSkipLines = new Set<number>();
  const openscadSkipLines = new Set<number>();
  const racketSkipLines = new Set<number>();
  const racketExports = new Set<string>();
  let racketAllDefinedOut = false;
  if (racket) {
    // Racket 导入/导出：(require spec...) spec 可为
    // 模块路径符号 racket/list、相对字符串
    // "util.rkt"（按本文件目录解析本地文件）、
    // (only-in mod name...) / (rename-in mod
    // [old new]) 登记名字、(prefix-in pre: mod) /
    // (except-in mod ...) 整模块不逐名登记、
    // (for-syntax mod) 等相位包装递归、
    // (lib "path") / (file "path") 记路径原文。
    // 裸模块路径无包映射不猜本地文件 external。
    // (provide name... / (all-defined-out) /
    // (struct-out name) / (rename-out [old new]) /
    // (contract-out [name 契约]...)) 决定导出
    // （无 provide 全不导出，同 Racket 模块口径）。
    // #lang 行与 require/provide 形式整段行号记入
    // racketSkipLines 供引用扫描跳过。关键词与
    // 符号用剥离文本核对，字符串路径从原文同段抽
    // （剥离保长对齐）。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const splitItems = (text: string, base: number): { text: string; pos: number }[] => {
      const items: { text: string; pos: number }[] = [];
      let j = 0;
      while (j < text.length) {
        while (j < text.length && /[\s,]/.test(text[j]!)) j++;
        if (j >= text.length) break;
        const start = j;
        const ch = text[j]!;
        if (ch === "(" || ch === "[" || ch === "{") {
          let depth = 0;
          while (j < text.length) {
            const c2 = text[j]!;
            if (c2 === "(" || c2 === "[" || c2 === "{") depth++;
            else if (c2 === ")" || c2 === "]" || c2 === "}") {
              depth--;
              if (depth <= 0) { j++; break; }
            }
            j++;
          }
        } else {
          while (j < text.length && !/[\s,()\[\]{}]/.test(text[j]!)) j++;
        }
        items.push({ text: text.slice(start, j), pos: base + start });
      }
      return items;
    };
    const symRe = /^[A-Za-z_][\w\-+*\/?!<>=]*$/;
    const rawSlice = (item: { text: string; pos: number }) =>
      source.slice(item.pos, item.pos + item.text.length);
    const pushImport = (pos: number, specifier: string,
      names: { imported: string; local: string }[]) => {
      const rel = specifier.startsWith("./") || specifier.startsWith("../")
        ? specifier
        : /^[^/]+\.rkt$/.test(specifier) || specifier.includes("/")
          && specifier.endsWith(".rkt") ? `./${specifier}` : null;
      const resolved = rel ? resolveSpecifier(file, rel) : null;
      imports.push({
        file, line: lineAt(pos), specifier,
        resolvedFile: resolved?.resolvedFile ?? null,
        external: resolved ? resolved.external : true,
        names, reexport: false,
      });
    };
    const parseRequireSpec = (item: { text: string; pos: number }): void => {
      const raw = rawSlice(item);
      const strM = /^"([^"]+)"$/.exec(raw.trim());
      if (strM) { pushImport(item.pos, strM[1]!, []); return; }
      const text = item.text.trim();
      if (!text.startsWith("(")) {
        if (/^[A-Za-z][\w-]*(?:\/[\w-]+)*$/.test(text)) {
          pushImport(item.pos, text, []);
        }
        return;
      }
      const inner = text.slice(1, text.endsWith(")") ? -1 : undefined);
      const parts = splitItems(inner, item.pos + 1);
      if (!parts.length) return;
      const head = parts[0]!.text;
      if (head === "only-in" && parts.length >= 2) {
        const names = parts.slice(2)
          .filter((x) => symRe.test(x.text))
          .map((x) => ({ imported: x.text, local: x.text }));
        const sub = parts[1]!;
        const subRaw = rawSlice(sub);
        const sm = /^"([^"]+)"$/.exec(subRaw.trim());
        pushImport(item.pos, sm ? sm[1]! : sub.text, names);
      } else if (head === "rename-in" && parts.length >= 2) {
        const names: { imported: string; local: string }[] = [];
        for (const x of parts.slice(2)) {
          const pair = splitItems(
            x.text.replace(/^[\[(]/, "").replace(/[\])]$/, ""), 0);
          if (pair.length >= 2 && symRe.test(pair[0]!.text)
            && symRe.test(pair[1]!.text)) {
            names.push({ imported: pair[0]!.text, local: pair[1]!.text });
          }
        }
        const sub = parts[1]!;
        const sm = /^"([^"]+)"$/.exec(rawSlice(sub).trim());
        pushImport(item.pos, sm ? sm[1]! : sub.text, names);
      } else if ((head === "prefix-in" || head === "except-in")
        && parts.length >= 2) {
        const sub = head === "prefix-in" ? parts[2] : parts[1];
        if (sub) {
          const sm = /^"([^"]+)"$/.exec(rawSlice(sub).trim());
          pushImport(item.pos, sm ? sm[1]! : sub.text, []);
        }
      } else if (["for-syntax", "for-template", "for-label"].includes(head)) {
        for (const x of parts.slice(1)) parseRequireSpec(x);
      } else if (head === "for-meta" && parts.length >= 3) {
        for (const x of parts.slice(2)) parseRequireSpec(x);
      } else if ((head === "lib" || head === "file" || head === "planet")
        && parts.length >= 2) {
        const sm = /^"([^"]+)"$/.exec(rawSlice(parts[1]!).trim());
        pushImport(item.pos, sm ? sm[1]! : parts[1]!.text, []);
      } else if (head === "submod" && parts.length >= 2) {
        parseRequireSpec(parts[1]!);
      }
    };
    const markSkip = (start: number, end: number) => {
      for (let ln = lineAt(start); ln <= lineAt(Math.max(start, end - 1)); ln++) {
        racketSkipLines.add(ln);
      }
    };
    lines.forEach((line, idx) => {
      if (/^\s*#lang\b/.test(line)) racketSkipLines.add(idx + 1);
    });
    for (const formM of stripped.matchAll(/\(\s*(require|provide)\b/g)) {
      // 只认顶格形式（行首括号），缩进 require 是
      // module+ 等子模块内形式，不冒充顶层导入/导出。
      const lineStart = stripped.lastIndexOf("\n", formM.index) + 1;
      if (stripped.slice(lineStart, formM.index).trim() !== "") continue;
      const end = balancedEnd(formM.index);
      markSkip(formM.index, end);
      // 字符串路径在剥离文本里是空白：按原文字符串
      // 段回填，其余位置用剥离文本（注释不算）。
      const rawInner = source.slice(formM.index + formM[0].length, end - 1);
      const stripInner = stripped.slice(formM.index + formM[0].length, end - 1);
      let inner = "";
      let inStr = false;
      for (let k = 0; k < rawInner.length; k++) {
        const ch = rawInner[k]!;
        if (inStr) {
          inner += ch;
          if (ch === "\\") { inner += rawInner[k + 1] ?? ""; k++; }
          else if (ch === '"') inStr = false;
        } else if (ch === '"' && stripInner[k] === " ") {
          inStr = true;
          inner += ch;
        } else inner += stripInner[k]!;
      }
      const items = splitItems(inner, formM.index + formM[0].length);
      if (formM[1] === "require") {
        for (const item of items) parseRequireSpec(item);
      } else {
        for (const item of items) {
          const text = item.text.trim();
          if (symRe.test(text)) { racketExports.add(text); continue; }
          if (!text.startsWith("(")) continue;
          const parts = splitItems(
            text.slice(1, text.endsWith(")") ? -1 : undefined), 0);
          if (!parts.length) continue;
          const head = parts[0]!.text;
          if (head === "all-defined-out") racketAllDefinedOut = true;
          else if (head === "struct-out" && parts[1]) {
            racketExports.add(parts[1]!.text);
          } else if (head === "rename-out" || head === "contract-out") {
            for (const x of parts.slice(1)) {
              const pair = splitItems(
                x.text.replace(/^[\[(]/, "").replace(/[\])]$/, ""), 0);
              if (pair.length && symRe.test(pair[0]!.text)) {
                racketExports.add(pair[0]!.text);
              }
            }
          }
        }
      }
    }
  }
  const schemeSkipLines = new Set<number>();
  const schemeExports = new Set<string>();
  if (scheme) {
    // Scheme 导入/导出：(import (scheme base)
    // (only (srfi 1) fold) (rename (foo) (old new))
    // (prefix (foo) pre:) (except (foo) x))，库名
    // 各段以 / 连记 specifier（scheme/base、
    // srfi/1），无库搜索路径映射不猜本地文件
    // external；only/rename 登记名字，prefix/
    // except 整库不逐名登记，修饰可嵌套递归。
    // (export name (rename old new)) 决定导出
    // （无 export 不导出）；(load "util.scm") /
    // (include "util.scm") 相对字符串按本文件
    // 目录解析本地文件。import/export 可在
    // define-library 内缩进，行首形式即认；
    // 整段行号记入 schemeSkipLines 跳过引用。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const splitItems = (text: string, base: number): { text: string; pos: number }[] => {
      const items: { text: string; pos: number }[] = [];
      let j = 0;
      while (j < text.length) {
        while (j < text.length && /[\s,]/.test(text[j]!)) j++;
        if (j >= text.length) break;
        const start = j;
        const ch = text[j]!;
        if (ch === "(" || ch === "[" || ch === "{") {
          let depth = 0;
          while (j < text.length) {
            const c2 = text[j]!;
            if (c2 === "(" || c2 === "[" || c2 === "{") depth++;
            else if (c2 === ")" || c2 === "]" || c2 === "}") {
              depth--;
              if (depth <= 0) { j++; break; }
            }
            j++;
          }
        } else {
          while (j < text.length && !/[\s,()\[\]{}]/.test(text[j]!)) j++;
        }
        items.push({ text: text.slice(start, j), pos: base + start });
      }
      return items;
    };
    const symRe = /^[A-Za-z_][\w\-+*\/?!<>=]*$/;
    const innerOf = (item: { text: string; pos: number }) =>
      splitItems(item.text.slice(1, item.text.endsWith(")") ? -1 : undefined),
        item.pos + 1);
    const libName = (item: { text: string; pos: number }): string | null => {
      const text = item.text.trim();
      if (!text.startsWith("(")) return null;
      const parts = innerOf(item).map((x) => x.text);
      if (!parts.length
        || !parts.every((x) => /^[A-Za-z0-9_][\w\-+]*$/.test(x))) return null;
      return parts.join("/");
    };
    const parseImportSpec = (
      item: { text: string; pos: number },
      names: { imported: string; local: string }[],
    ): void => {
      const text = item.text.trim();
      if (!text.startsWith("(")) return;
      const parts = innerOf(item);
      if (!parts.length) return;
      const head = parts[0]!.text;
      if (head === "only" && parts.length >= 2) {
        const sub = parts.slice(2).filter((x) => symRe.test(x.text))
          .map((x) => ({ imported: x.text, local: x.text }));
        parseImportSpec(parts[1]!, [...names, ...sub]);
      } else if (head === "rename" && parts.length >= 2) {
        const sub: { imported: string; local: string }[] = [];
        for (const x of parts.slice(2)) {
          const pair = innerOf(x);
          if (pair.length >= 2 && symRe.test(pair[0]!.text)
            && symRe.test(pair[1]!.text)) {
            sub.push({ imported: pair[0]!.text, local: pair[1]!.text });
          }
        }
        parseImportSpec(parts[1]!, [...names, ...sub]);
      } else if ((head === "except" || head === "prefix")
        && parts.length >= 2) {
        parseImportSpec(parts[1]!, names);
      } else {
        const specifier = libName(item);
        if (specifier) {
          imports.push({
            file, line: lineAt(item.pos), specifier,
            resolvedFile: null, external: true, names, reexport: false,
          });
        }
      }
    };
    const markSkip = (start: number, end: number) => {
      for (let ln = lineAt(start); ln <= lineAt(Math.max(start, end - 1)); ln++) {
        schemeSkipLines.add(ln);
      }
    };
    for (const formM of stripped.matchAll(
      /^[ \t]*\(\s*(import|export|load|include|include-ci)\b/gm)) {
      const open = formM.index + formM[0].indexOf("(");
      const end = balancedEnd(open);
      markSkip(open, end);
      const rawInner = source.slice(open + formM[0].length
        - formM[0].indexOf("("), end - 1);
      const stripInner = stripped.slice(open + formM[0].length
        - formM[0].indexOf("("), end - 1);
      let inner = "";
      let inStr = false;
      for (let k = 0; k < rawInner.length; k++) {
        const ch = rawInner[k]!;
        if (inStr) {
          inner += ch;
          if (ch === "\\") { inner += rawInner[k + 1] ?? ""; k++; }
          else if (ch === '"') inStr = false;
        } else if (ch === '"' && stripInner[k] === " ") {
          inStr = true;
          inner += ch;
        } else inner += stripInner[k]!;
      }
      const items = splitItems(inner, open + formM[0].length
        - formM[0].indexOf("("));
      if (formM[1] === "import") {
        for (const item of items) parseImportSpec(item, []);
      } else if (formM[1] === "export") {
        for (const item of items) {
          const text = item.text.trim();
          if (symRe.test(text)) { schemeExports.add(text); continue; }
          if (!text.startsWith("(")) continue;
          const parts = innerOf(item);
          if (parts[0]?.text === "rename" && parts[1]
            && symRe.test(parts[1]!.text)) {
            schemeExports.add(parts[1]!.text);
          }
        }
      } else {
        for (const item of items) {
          const sm = /^"([^"]+)"$/.exec(item.text.trim());
          if (!sm) continue;
          const specifier = sm[1]!;
          const rel = specifier.startsWith("./")
            || specifier.startsWith("../") ? specifier
            : /^[^/]+\.(?:scm|ss)$/.test(specifier)
              || (specifier.includes("/")
                && /\.(?:scm|ss)$/.test(specifier))
              ? `./${specifier}` : null;
          const resolved = rel ? resolveSpecifier(file, rel) : null;
          imports.push({
            file, line: lineAt(open), specifier,
            resolvedFile: resolved?.resolvedFile ?? null,
            external: resolved ? resolved.external : true,
            names: [], reexport: false,
          });
        }
      }
    }
  }
  const commonLispSkipLines = new Set<number>();
  const commonLispExports = new Set<string>();
  if (commonLisp) {
    // Common Lisp 导入/导出：(defpackage :foo
    // (:use :cl) (:export :bar #:baz)
    // (:import-from :acme :helper)) 的 export
    // 清单与 (export '(bar baz)) / (export 'bar)
    // 决定导出（无清单不导出，defpackage 本身
    // 导出）；(ql:quickload :alexandria) /
    // (asdf:load-system "x") / (require :sb-posix)
    // / (use-package :foo) 登记外部导入边（无
    // ASDF/Quicklisp 系统映射不猜本地文件）；
    // (load "helper.lisp") 相对字符串按本文件
    // 目录解析本地文件。整段行号记入 skip 跳过
    // 引用。注 .cl 已属 OpenCL，不收。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const markSkip = (start: number, end: number) => {
      for (let ln = lineAt(start); ln <= lineAt(Math.max(start, end - 1)); ln++) {
        commonLispSkipLines.add(ln);
      }
    };
    const symOf = (raw: string): string | null => {
      const m = /^(?:#?:)?([A-Za-z_*+][\w\-+*/!?<>=]*)$/.exec(raw.trim());
      return m ? m[1]! : null;
    };
    for (const formM of stripped.matchAll(
      /^[ \t]*\(\s*(defpackage|export|load|require|use-package|ql:quickload|asdf:load-system)\b/gm)) {
      const open = formM.index + formM[0].indexOf("(");
      const end = balancedEnd(open);
      markSkip(open, end);
      const head = formM[1]!;
      const stripInner = stripped.slice(open, end);
      const rawInner = source.slice(open, end);
      if (head === "defpackage") {
        for (const impM of stripInner.matchAll(
          /\(\s*:import-from\s+#?:([A-Za-z][\w\-]*)((?:\s+#?:[A-Za-z_*+][\w\-+*/!?<>=]*)+)\s*\)/g)) {
          const names = impM[2]!.trim().split(/\s+/)
            .map((tok) => symOf(tok))
            .filter((x): x is string => !!x)
            .map((x) => ({ imported: x, local: x }));
          imports.push({
            file, line: lineAt(open), specifier: impM[1]!,
            resolvedFile: null, external: true,
            names, reexport: false,
          });
        }
        const expM = /\(\s*:export\b([^)]*)\)/.exec(stripInner);
        if (expM) {
          for (const tok of expM[1]!.split(/\s+/)) {
            const sym = symOf(tok);
            if (sym) commonLispExports.add(sym);
          }
        }
      } else if (head === "export") {
        for (const tok of stripInner.replace(/[()']/g, " ").split(/\s+/)) {
          if (tok === "export") continue;
          const sym = symOf(tok);
          if (sym) commonLispExports.add(sym);
        }
      } else if (head === "load") {
        const sm = /\(\s*load\s+"([^"]+)"/.exec(rawInner);
        if (sm && stripInner.startsWith("(load")) {
          const specifier = sm[1]!;
          const rel = specifier.startsWith("./")
            || specifier.startsWith("../") ? specifier
            : /\.(?:lisp|lsp)$/.test(specifier)
              ? `./${specifier}` : null;
          const resolved = rel ? resolveSpecifier(file, rel) : null;
          imports.push({
            file, line: lineAt(open), specifier,
            resolvedFile: resolved?.resolvedFile ?? null,
            external: resolved ? resolved.external : true,
            names: [], reexport: false,
          });
        }
      } else {
        const km = /#?:([A-Za-z][\w\-]*)/.exec(stripInner.slice(head.length + 1));
        const sm = /"([^"]+)"/.exec(rawInner);
        const specifier = km?.[1] ?? sm?.[1] ?? null;
        if (specifier) {
          imports.push({
            file, line: lineAt(open), specifier,
            resolvedFile: null, external: true,
            names: [], reexport: false,
          });
        }
      }
    }
  }
  const emacsLispSkipLines = new Set<number>();
  const emacsLispAutoloadLines = new Set<number>();
  let emacsLispProvide = false;
  if (emacsLisp) {
    // Emacs Lisp 导入/导出：无模块私有，顶格
    // (provide 'feature) 在场时顶格定义全导出
    // （provide 本身按 class 登记、名字为
    // feature）；无 provide 时仅 ;;;###autoload
    // cookie 紧邻前一行的定义导出。(require
    // 'feature) 登记外部导入边（无 load-path/
    // feature 映射不猜本地文件，specifier 记
    // feature）；(require 'feature "file") 的
    // specifier 仍记 feature、resolvedFile 按
    // 字符串路径解析；(load "file")/(load-file
    // "file") specifier 记字符串；(autoload
    // 'name "file" ...) 登记导入名。字符串路径
    // 口径：.el 后缀按本文件目录解析（裸名按
    // ./ 处理），无后缀补 .el 后解析，其余后缀
    // 与绝对路径不猜、external。导入/导出形式
    // 整段行号记入 skip 跳过引用；注释/字符串
    // 里的形式不算（剥离文本核对关键词、原文
    // 抽字符串，同 Common Lisp load 口径）。
    rawLines.forEach((raw, idx) => {
      if (/^[ \t]*;;;###autoload\b/.test(raw)) {
        emacsLispAutoloadLines.add(idx + 2);
      }
    });
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const markSkip = (start: number, end: number) => {
      for (let ln = lineAt(start); ln <= lineAt(Math.max(start, end - 1)); ln++) {
        emacsLispSkipLines.add(ln);
      }
    };
    const resolveElPath = (specifier: string) => {
      if (specifier.startsWith("/") || specifier.startsWith("~")) return null;
      const base = specifier.split("/").pop() ?? "";
      const withExt = base.endsWith(".el") ? specifier
        : !base.includes(".") ? `${specifier}.el` : null;
      if (!withExt) return null;
      const rel = withExt.startsWith("./") || withExt.startsWith("../")
        ? withExt : `./${withExt}`;
      return resolveSpecifier(file, rel);
    };
    const sym = "([A-Za-z_*+][\\w\\-+*/!?<>=]*)";
    for (const formM of stripped.matchAll(
      /^[ \t]*\(\s*(provide|require|load-file|load|autoload)\b/gm)) {
      const open = formM.index + formM[0].indexOf("(");
      const end = balancedEnd(open);
      markSkip(open, end);
      const head = formM[1]!;
      const stripInner = stripped.slice(open, end);
      const rawInner = source.slice(open, end);
      if (head === "provide") {
        if (formM[0].indexOf("(") === 0
          && new RegExp(`^\\(\\s*provide\\s+'${sym}`).test(stripInner)) {
          emacsLispProvide = true;
        }
      } else if (head === "require") {
        const fm = new RegExp(`^\\(\\s*require\\s+'${sym}`).exec(stripInner);
        if (fm) {
          const sm = new RegExp(
            `^\\(\\s*require\\s+'${sym}\\s+"([^"]+)"`).exec(rawInner);
          const resolved = sm ? resolveElPath(sm[2]!) : null;
          imports.push({
            file, line: lineAt(open), specifier: fm[1]!,
            resolvedFile: resolved?.resolvedFile ?? null,
            external: resolved ? resolved.external : true,
            names: [], reexport: false,
          });
        }
      } else if (head === "autoload") {
        const am = new RegExp(
          `^\\(\\s*autoload\\s+'${sym}\\s+"([^"]+)"`).exec(rawInner);
        if (am && new RegExp(`^\\(\\s*autoload\\s+'${sym}`).test(stripInner)) {
          const resolved = resolveElPath(am[2]!);
          imports.push({
            file, line: lineAt(open), specifier: am[2]!,
            resolvedFile: resolved?.resolvedFile ?? null,
            external: resolved ? resolved.external : true,
            names: [{ imported: am[1]!, local: am[1]! }],
            reexport: false,
          });
        }
      } else {
        const sm = /^\(\s*load(?:-file)?\s+"([^"]+)"/.exec(rawInner);
        if (sm && /^\(\s*load(?:-file)?\b/.test(stripInner)) {
          const resolved = resolveElPath(sm[1]!);
          imports.push({
            file, line: lineAt(open), specifier: sm[1]!,
            resolvedFile: resolved?.resolvedFile ?? null,
            external: resolved ? resolved.external : true,
            names: [], reexport: false,
          });
        }
      }
    }
  }
  const fennelSkipLines = new Set<number>();
  const fennelExports = new Set<string>();
  if (fennel) {
    // Fennel 导入/导出：(require :mod) /
    // (require "mod") / (include :mod) /
    // (require-macros :mod) 登记导入边，无
    // fennel.path 搜索路径映射不猜本地文件
    // （同 Lua require 口径），external、
    // resolvedFile 为 null；(local name
    // (require ...)) 登记本地名，解构
    // (local {: helper} (require ...)) 登记
    // 解构名，(import-macros {: name} :mod)
    // 登记宏名。导入形式整段行号记入 skip
    // 跳过引用；注释/字符串里的形式不算
    // （剥离文本核对关键词、原文抽字符串）。
    // 导出认文件末尾顶格表字面量（模块返回
    // 表）：{: name} 简写与 {:key name} 的
    // 值名导出，嵌套表内名字不算；末尾裸
    // 符号（模块表变量）本身导出。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const markSkip = (start: number, end: number) => {
      for (let ln = lineAt(start); ln <= lineAt(Math.max(start, end - 1)); ln++) {
        fennelSkipLines.add(ln);
      }
    };
    const sym = "([A-Za-z_][\\w\\-?!]*)";
    const destructureNames = (inner: string): string[] => {
      const names: string[] = [];
      const toks = inner.split(/[\s,]+/).filter(Boolean);
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i]!;
        if (t === ":") {
          const nx = toks[i + 1];
          if (nx && new RegExp(`^${sym}$`).test(nx)
            && !FENNEL_KEYWORDS.has(nx)) names.push(nx);
          i++;
        } else if (/^:[A-Za-z_]/.test(t)) {
          const nx = toks[i + 1];
          if (nx && new RegExp(`^${sym}$`).test(nx)
            && !FENNEL_KEYWORDS.has(nx)) { names.push(nx); i++; }
        } else if (t === "&") {
          const nx = toks[i + 1];
          if (nx && new RegExp(`^${sym}$`).test(nx)
            && !FENNEL_KEYWORDS.has(nx)) { names.push(nx); i++; }
        } else if (new RegExp(`^${sym}$`).test(t)
          && !FENNEL_KEYWORDS.has(t)) {
          names.push(t);
        }
      }
      return names;
    };
    for (const formM of stripped.matchAll(
      /\(\s*(require-macros|import-macros|require|include)\b/g)) {
      const open = formM.index + formM[0].indexOf("(");
      const end = balancedEnd(open);
      markSkip(open, end);
      const head = formM[1]!;
      const stripInner = stripped.slice(open, end);
      const rawInner = source.slice(open, end);
      const kwM = new RegExp(
        `^\\(\\s*${head}\\s+(?:\\{[^}]*\\}\\s+)?:([A-Za-z0-9_][\\w.\\-/]*)`).exec(stripInner);
      const strM = new RegExp(
        `^\\(\\s*${head}\\s+(?:\\{[^}]*\\}\\s+)?"([^"]+)"`).exec(rawInner);
      const specifier = kwM?.[1] ?? (strM
        && new RegExp(`^\\(\\s*${head}\\b`).test(stripInner)
        ? strM[1]! : null);
      if (!specifier) continue;
      const names: { imported: string; local: string }[] = [];
      if (head === "import-macros") {
        const brace = /\{([^}]*)\}/.exec(stripInner);
        if (brace) {
          for (const n of destructureNames(brace[1]!)) {
            names.push({ imported: n, local: n });
          }
        }
      } else {
        const lineStart = stripped.lastIndexOf("\n", open) + 1;
        const prefix = stripped.slice(lineStart, open);
        const bindM = new RegExp(
          `\\(\\s*(?:local|var)\\s+${sym}\\s+$`).exec(prefix);
        const destM = /\(\s*(?:local|var)\s+\{([^}]*)\}\s+$/.exec(prefix);
        if (bindM && !FENNEL_KEYWORDS.has(bindM[1]!)) {
          const leaf = specifier.split(/[./]/).filter(Boolean).pop()
            ?? specifier;
          names.push({ imported: leaf, local: bindM[1]! });
        } else if (destM) {
          for (const n of destructureNames(destM[1]!)) {
            names.push({ imported: n, local: n });
          }
        }
      }
      imports.push({
        file, line: lineAt(open), specifier,
        resolvedFile: null, external: true,
        names, reexport: false,
      });
    }
    // 末尾顶格表字面量为模块导出表（取最后一个）。
    let exportSpan: [number, number] | null = null;
    for (const tableM of stripped.matchAll(/^\{/gm)) {
      exportSpan = [tableM.index, balancedEnd(tableM.index)];
    }
    if (exportSpan) {
      const inner = stripped.slice(exportSpan[0] + 1, exportSpan[1] - 1);
      let depth = 0;
      const toks: string[] = [];
      for (const t of inner.split(/(\s+|[()[\]{}])/)) {
        if (!t || /^\s+$/.test(t)) continue;
        if (t === "(" || t === "[" || t === "{") { depth++; continue; }
        if (t === ")" || t === "]" || t === "}") { depth--; continue; }
        if (depth === 0) toks.push(t);
      }
      for (const n of destructureNames(toks.join(" "))) {
        fennelExports.add(n);
      }
    }
    const lastLine = [...lines].reverse()
      .find((l) => l.trim() !== "")?.trim() ?? "";
    const bareM = new RegExp(`^${sym}$`).exec(lastLine);
    if (bareM && !FENNEL_KEYWORDS.has(bareM[1]!)) {
      fennelExports.add(bareM[1]!);
    }
  }
  const janetSkipLines = new Set<number>();
  if (janet) {
    // Janet 导入：(import ./helper :as h) /
    // (import spork/json) / (use ./helper) /
    // (require "mod") / (dofile "file") 登记
    // 导入边；相对路径（./ ../）按本文件目录
    // 解析本地 .janet 文件（无后缀补 .janet），
    // 裸模块路径无 JANET_PATH 搜索映射不猜、
    // external、resolvedFile 为 null。:as 别名
    // 与 :only 清单登记名字，无选项 import
    // 登记模块末段（默认前缀 mod/name 的基名），
    // :prefix 与 use 整环境不逐名登记；
    // (def name (require ...)) 登记本地名。
    // 导入形式整段行号记入 skip 跳过引用；
    // 注释/字符串里的形式不算（剥离文本核对
    // 关键词、原文抽字符串路径）。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const resolveJanetPath = (spec: string):
      { resolvedFile: string; external: boolean } | null => {
      if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
      const dir = file.includes("/")
        ? file.slice(0, file.lastIndexOf("/")) : "";
      const parts = (dir ? dir.split("/") : []).concat(spec.split("/"));
      const out: string[] = [];
      for (const part of parts) {
        if (part === "" || part === ".") continue;
        if (part === "..") out.pop();
        else out.push(part);
      }
      let resolved = out.join("/");
      if (!resolved.endsWith(".janet")) resolved += ".janet";
      return { resolvedFile: resolved, external: false };
    };
    const sym = "([A-Za-z_][\\w\\-?!*+]*)";
    for (const formM of stripped.matchAll(
      /\(\s*(import|use|require|dofile)\b/g)) {
      const open = formM.index + formM[0].indexOf("(");
      const end = balancedEnd(open);
      for (let ln = lineAt(open);
        ln <= lineAt(Math.max(open, end - 1)); ln++) {
        janetSkipLines.add(ln);
      }
      const head = formM[1]!;
      const stripInner = stripped.slice(open, end);
      const rawInner = source.slice(open, end);
      const symM = new RegExp(
        `^\\(\\s*${head}\\s+([A-Za-z0-9_.][\\w.\\-/]*)`).exec(stripInner);
      const strM = new RegExp(
        `^\\(\\s*${head}\\s+"([^"]+)"`).exec(rawInner);
      const specifier = symM?.[1] ?? (strM
        && new RegExp(`^\\(\\s*${head}\\b`).test(stripInner)
        ? strM[1]! : null);
      if (!specifier) continue;
      const leaf = specifier.split("/").filter((x) => x && x !== ".")
        .pop()?.replace(/\.janet$/, "") ?? specifier;
      const names: { imported: string; local: string }[] = [];
      const asM = new RegExp(`:as\\s+${sym}`).exec(stripInner);
      const onlyM = /:only\s+\[([^\]]*)\]/.exec(stripInner);
      if (asM && !JANET_KEYWORDS.has(asM[1]!)) {
        names.push({ imported: leaf, local: asM[1]! });
      } else if (onlyM) {
        for (const t of onlyM[1]!.split(/[\s,]+/).filter(Boolean)) {
          if (new RegExp(`^${sym}$`).test(t)
            && !JANET_KEYWORDS.has(t)) {
            names.push({ imported: t, local: t });
          }
        }
      } else if (head === "import" && !/:prefix\b/.test(stripInner)) {
        names.push({ imported: leaf, local: leaf });
      } else if (head === "require") {
        const lineStart = stripped.lastIndexOf("\n", open) + 1;
        const prefix = stripped.slice(lineStart, open);
        const bindM = new RegExp(
          `\\(\\s*(?:def|def-|var|var-)\\s+${sym}\\s+$`).exec(prefix);
        if (bindM && !JANET_KEYWORDS.has(bindM[1]!)) {
          names.push({ imported: leaf, local: bindM[1]! });
        }
      }
      const resolved = resolveJanetPath(specifier);
      imports.push({
        file, line: lineAt(open), specifier,
        resolvedFile: resolved?.resolvedFile ?? null,
        external: resolved ? resolved.external : true,
        names, reexport: false,
      });
    }
  }
  const hySkipLines = new Set<number>();
  let hyExports: Set<string> | null = null;
  if (hy) {
    // Hy 导入：(import mod) / (import mod
    // :as alias) / (import mod [a [b :as c]])
    // / (import .helper [x]) / (import
    // ..pkg.mod) / (require mod [macro])
    // 登记导入边；相对导入（前导点）按本
    // 文件目录解析本地 .hy 文件（一点同
    // 目录、每多一点上一级），裸模块无
    // Python sys.path 搜索映射不猜、
    // external、resolvedFile 为 null。
    // 裸 import 登记首段名（a.b.c 绑定 a），
    // :as 别名与方括号清单逐名登记，* 整
    // 模块不逐名登记。导出预扫 (export
    // [name ...]) 清单（无清单按 Python
    // 约定下划线前缀不导出）。导入/导出
    // 形式整段行号记入 skip 跳过引用；
    // 注释/字符串里的形式不算（剥离文本
    // 核对关键词）。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const sym = "([A-Za-z_][\\w\\-?!*+]*)";
    for (const formM of stripped.matchAll(
      /\(\s*(import|require|export)\b/g)) {
      const open = formM.index + formM[0].indexOf("(");
      const end = balancedEnd(open);
      for (let ln = lineAt(open);
        ln <= lineAt(Math.max(open, end - 1)); ln++) {
        hySkipLines.add(ln);
      }
      const head = formM[1]!;
      const inner = stripped.slice(open, end);
      if (head === "export") {
        hyExports = hyExports ?? new Set<string>();
        for (const t of inner.replace(/^\(\s*export\b/, "")
          .split(/[\s()[\]{}]+/).filter(Boolean)) {
          if (new RegExp(`^${sym}$`).test(t)
            && !HY_KEYWORDS.has(t)) hyExports.add(t);
        }
        continue;
      }
      const body = inner.replace(
        new RegExp(`^\\(\\s*${head}\\b`), "").replace(/\)\s*$/, "");
      const toks = body.match(/\[|\]|:[A-Za-z][\w-]*|\*|\.+[\w.\-]*|[A-Za-z_][\w.\-?!*+]*/g) ?? [];
      let i = 0;
      while (i < toks.length) {
        const specifier = toks[i++]!;
        if (specifier === "[" || specifier === "]"
          || specifier.startsWith(":")) continue;
        const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
        const segs = specifier.slice(dots).split(".").filter(Boolean);
        if (!segs.length) continue;
        const leaf = segs[segs.length - 1]!;
        const names: { imported: string; local: string }[] = [];
        if (toks[i] === ":as" && toks[i + 1]) {
          const alias = toks[i + 1]!;
          if (!HY_KEYWORDS.has(alias)) {
            names.push({ imported: leaf, local: alias });
          }
          i += 2;
        } else if (toks[i] === "[") {
          i++;
          while (i < toks.length && toks[i] !== "]") {
            const t = toks[i++]!;
            if (t === "[") {
              const nm = toks[i++];
              if (nm && toks[i] === ":as" && toks[i + 1]) {
                if (!HY_KEYWORDS.has(toks[i + 1]!)) {
                  names.push({ imported: nm, local: toks[i + 1]! });
                }
                i += 2;
              } else if (nm && !HY_KEYWORDS.has(nm)) {
                names.push({ imported: nm, local: nm });
              }
              while (i < toks.length && toks[i] !== "]") i++;
              i++;
            } else if (t !== "*" && !t.startsWith(":")
              && !HY_KEYWORDS.has(t)) {
              names.push({ imported: t, local: t });
            }
          }
          i++;
        } else if (toks[i] === "*") {
          i++;
        } else if (!HY_KEYWORDS.has(segs[0]!)) {
          names.push({ imported: leaf, local: segs[0]! });
        }
        let resolvedFile: string | null = null;
        if (dots > 0) {
          const dir = file.includes("/")
            ? file.slice(0, file.lastIndexOf("/")) : "";
          const parts = dir ? dir.split("/") : [];
          for (let d = 1; d < dots; d++) parts.pop();
          resolvedFile = parts.concat(segs).join("/") + ".hy";
        }
        imports.push({
          file, line: lineAt(open), specifier,
          resolvedFile,
          external: resolvedFile === null,
          names, reexport: false,
        });
      }
    }
  }
  if (clojure) {
    // Clojure 导入：ns 形式内 (:require [foo.bar :as bar]
    // [foo.baz :refer [helper]] foo.plain [foo [bar :as b]])
    // / (:use ...) / (:import [java.util Date] java.io.File)，
    // 与独立 (require '[foo.bar :as bar]) / (use ...) /
    // (import ...) 形式。无 deps.edn/Leiningen classpath 映射
    // 不猜本地文件，external、resolvedFile 为 null；:as 别名
    // 与 :refer 名登记本地名，无 :as 时登记命名空间末段
    // （近似），:refer :all 与 :exclude 不逐名登记。用剥离
    // 文本扫（注释/字符串不算），ns/require 形式整段行号记入
    // clojureSkipLines 供引用扫描跳过。
    const lineAt = (pos: number) => stripped.slice(0, pos).split("\n").length;
    const balancedEnd = (start: number): number => {
      let depth = 0;
      for (let j = start; j < stripped.length; j++) {
        const ch = stripped[j]!;
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth--;
          if (depth <= 0) return j + 1;
        }
      }
      return stripped.length;
    };
    const splitItems = (text: string, base: number): { text: string; pos: number }[] => {
      const items: { text: string; pos: number }[] = [];
      let j = 0;
      while (j < text.length) {
        while (j < text.length && /[\s,]/.test(text[j]!)) j++;
        if (j >= text.length) break;
        const start = j;
        const ch = text[j]!;
        if (ch === "(" || ch === "[" || ch === "{") {
          let depth = 0;
          while (j < text.length) {
            const c2 = text[j]!;
            if (c2 === "(" || c2 === "[" || c2 === "{") depth++;
            else if (c2 === ")" || c2 === "]" || c2 === "}") {
              depth--;
              if (depth <= 0) { j++; break; }
            }
            j++;
          }
        } else {
          while (j < text.length && !/[\s,()\[\]{}]/.test(text[j]!)) j++;
        }
        items.push({ text: text.slice(start, j), pos: base + start });
      }
      return items;
    };
    const pushLib = (pos: number, specifier: string, names: { imported: string; local: string }[]) => {
      imports.push({
        file, line: lineAt(pos), specifier, resolvedFile: null,
        external: true, names, reexport: false,
      });
    };
    const parseLibspec = (item: { text: string; pos: number }, prefix: string) => {
      const text = item.text.replace(/^'+/, "");
      const pos = item.pos + (item.text.length - text.length);
      if (!text.startsWith("[")) {
        if (/^[A-Za-z][\w.-]*$/.test(text)) {
          const specifier = prefix ? `${prefix}.${text}` : text;
          pushLib(pos, specifier, [{ imported: text.split(".").pop()!, local: text.split(".").pop()! }]);
        }
        return;
      }
      const inner = text.slice(1, text.endsWith("]") ? -1 : undefined);
      const parts = splitItems(inner, pos + 1);
      if (!parts.length) return;
      const head = parts[0]!.text.replace(/^'+/, "");
      if (!/^[A-Za-z][\w.-]*$/.test(head)) return;
      const rest = parts.slice(1);
      const hasOptions = rest.some((part) => part.text.startsWith(":"));
      if (!hasOptions && rest.length) {
        // 前缀表 [foo [bar :as b] baz]：逐项拼前缀递归。
        for (const part of rest) parseLibspec(part, prefix ? `${prefix}.${head}` : head);
        return;
      }
      const specifier = prefix ? `${prefix}.${head}` : head;
      const leaf = head.split(".").pop()!;
      const names: { imported: string; local: string }[] = [];
      let alias: string | null = null;
      for (let k = 0; k < rest.length; k++) {
        const opt = rest[k]!.text;
        const val = rest[k + 1]?.text ?? "";
        if (opt === ":as" && /^[A-Za-z_][\w-]*$/.test(val)) { alias = val; k++; }
        else if ((opt === ":refer" || opt === ":only") && val.startsWith("[")) {
          for (const refItem of splitItems(val.slice(1, val.endsWith("]") ? -1 : undefined), 0)) {
            const refName = refItem.text.replace(/^'+/, "");
            if (/^[A-Za-z_*+][\w*+!?'<>=-]*$/.test(refName)) {
              names.push({ imported: refName, local: refName });
            }
          }
          k++;
        } else if (opt.startsWith(":")) k++;
      }
      names.push({ imported: leaf, local: alias ?? leaf });
      pushLib(pos, specifier, names);
    };
    const parseImportSpec = (item: { text: string; pos: number }) => {
      const text = item.text.replace(/^'+/, "");
      const pos = item.pos + (item.text.length - text.length);
      if (!text.startsWith("[")) {
        if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(text)) {
          pushLib(pos, text, [{ imported: text.split(".").pop()!, local: text.split(".").pop()! }]);
        }
        return;
      }
      const inner = text.slice(1, text.endsWith("]") ? -1 : undefined);
      const parts = splitItems(inner, pos + 1);
      if (parts.length < 2) return;
      const pkg = parts[0]!.text;
      if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(pkg)) return;
      for (const part of parts.slice(1)) {
        if (/^[A-Z][\w$]*$/.test(part.text)) {
          pushLib(part.pos, `${pkg}.${part.text}`, [{ imported: part.text, local: part.text }]);
        }
      }
    };
    const markSkip = (start: number, end: number) => {
      for (let ln = lineAt(start); ln <= lineAt(Math.max(start, end - 1)); ln++) {
        clojureSkipLines.add(ln);
      }
    };
    const nsForm = /\(\s*ns\s/.exec(stripped);
    if (nsForm) {
      const end = balancedEnd(nsForm.index);
      markSkip(nsForm.index, end);
      const body = stripped.slice(nsForm.index, end);
      const clauseRe = /\(\s*:(require|use|import)\b/g;
      let cm: RegExpExecArray | null;
      while ((cm = clauseRe.exec(body)) !== null) {
        const clauseStart = nsForm.index + cm.index;
        const clauseEnd = balancedEnd(clauseStart);
        const inner = stripped.slice(clauseStart + cm[0].length, clauseEnd - 1);
        for (const item of splitItems(inner, clauseStart + cm[0].length)) {
          if (cm[1] === "import") parseImportSpec(item);
          else parseLibspec(item, "");
        }
        clauseRe.lastIndex = clauseEnd - nsForm.index;
      }
    }
    const standaloneRe = /\(\s*(require|use|import)\s/g;
    let sm: RegExpExecArray | null;
    while ((sm = standaloneRe.exec(stripped)) !== null) {
      const end = balancedEnd(sm.index);
      markSkip(sm.index, end);
      const inner = stripped.slice(sm.index + sm[0].length, end - 1);
      for (const item of splitItems(inner, sm.index + sm[0].length)) {
        if (sm[1] === "import") parseImportSpec(item);
        else parseLibspec(item, "");
      }
      standaloneRe.lastIndex = end;
    }
    imports.sort((a, b) => a.line - b.line);
  }
  if (perl) {
    // Perl 导入：use Foo::Bar [版本] [qw(名...)] 登记 qw 清单
    // 名本地名、无清单登记包末段；use parent/base 与 Moose
    // extends/with 登记父类末段；require Foo::Bar 同 use，
    // require "path.pl" 字面量相对路径按本文件目录解析候选。
    // 无 @INC 映射不猜本地文件，模块边 external、resolvedFile
    // 为 null；strict/warnings/lib/constant 等 pragma 不登记
    // 导入边。多行 qw 清单未做（只认同行）。specifier 与清单
    // 在字符串/qw 里从原文抽、关键词用剥离文本核对。
    const pragmas = new Set([
      "strict", "warnings", "utf8", "feature", "lib", "constant",
      "vars", "subs", "fields", "integer", "locale", "bytes", "re",
      "overload", "attributes", "autodie", "mro",
      "open", "charnames", "encoding", "sigtrap", "sort", "threads",
      "vmsish", "bigint", "bignum", "bigrat", "diagnostics", "less",
      "if", "subs", "UNIVERSAL",
    ]);
    const qwNames = (text: string): string[] => {
      const m = /\bqw\s*(?:\(([^)]*)\)|\[([^\]]*)\]|\{([^}]*)\}|<([^>]*)>|\/([^/]*)\/|\|([^|]*)\|)/.exec(text);
      if (!m) return [];
      const inner = m.slice(1).find((x) => x !== undefined) ?? "";
      return inner.split(/\s+/).map((x) => x.replace(/^[&$@%]/, ""))
        .filter((x) => /^[A-Za-z_]\w*$/.test(x));
    };
    const quotedClasses = (text: string): string[] => {
      const out: string[] = [];
      for (const m of text.matchAll(/(['"])([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\1/g)) out.push(m[2]!);
      for (const name of qwNames(text)) out.push(name);
      return out;
    };
    rawLines.forEach((raw, idx) => {
      const strippedLine = lines[idx]!;
      let m = /^\s*use\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\b(.*)$/.exec(raw);
      if (m && /^\s*use\s+/.test(strippedLine)) {
        const mod = m[1]!;
        const rest = m[2]!;
        if (mod === "parent" || mod === "base") {
          for (const cls of quotedClasses(rest)) {
            const leaf = cls.split("::").pop()!;
            imports.push({
              file, line: idx + 1, specifier: cls, resolvedFile: null,
              external: true, names: [{ imported: leaf, local: leaf }],
              reexport: false,
            });
          }
          return;
        }
        if (pragmas.has(mod)) return;
        const names = qwNames(rest);
        const leaf = mod.split("::").pop()!;
        imports.push({
          file, line: idx + 1, specifier: mod, resolvedFile: null,
          external: true,
          names: names.length
            ? names.map((n) => ({ imported: n, local: n }))
            : [{ imported: leaf, local: leaf }],
          reexport: false,
        });
        return;
      }
      m = /^\s*(?:extends|with)\s+(.+)$/.exec(raw);
      if (m && /^\s*(?:extends|with)\s+/.test(strippedLine)) {
        for (const cls of quotedClasses(m[1]!)) {
          const leaf = cls.split("::").pop()!;
          imports.push({
            file, line: idx + 1, specifier: cls, resolvedFile: null,
            external: true, names: [{ imported: leaf, local: leaf }],
            reexport: false,
          });
        }
        return;
      }
      m = /^\s*require\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)+)\s*;/.exec(raw);
      if (m && /^\s*require\s+/.test(strippedLine)) {
        const leaf = m[1]!.split("::").pop()!;
        imports.push({
          file, line: idx + 1, specifier: m[1]!, resolvedFile: null,
          external: true, names: [{ imported: leaf, local: leaf }],
          reexport: false,
        });
        return;
      }
      m = /^\s*require\s*(?:\(\s*)?(['"])([^'"]+)\1/.exec(raw);
      if (m && /^\s*require\b/.test(strippedLine)) {
        const path = m[2]!;
        if (/^(?:[A-Za-z][\w+.-]*:\/\/|\/|~)/.test(path)) {
          imports.push({
            file, line: idx + 1, specifier: path, resolvedFile: null,
            external: true, names: [], reexport: false,
          });
        } else {
          const spec = path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
          imports.push({
            file, line: idx + 1, specifier: path,
            resolvedFile: resolveSpecifier(file, spec).resolvedFile,
            external: false, names: [], reexport: false,
          });
        }
      }
    });
  }
  if (shell) {
    // Shell 导入：source path / . path 字面量登记；含 /
    // 的相对路径按本文件目录解析候选，裸名走 PATH、绝对
    // 路径与 ~ 路径不猜本地文件（external、resolvedFile
    // 为 null），$ 变量/命令替换拼路径非字面量不登记。
    // specifier 在引号里从原文抽、命令位置用剥离文本
    // 核对（注释/字符串里的 source 不算）。
    rawLines.forEach((raw, idx) => {
      const m = /(?:^|[;&|]\s*|\b(?:then|do|else)\s+)(?:source|\.)[ \t]+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(raw);
      if (!m) return;
      if (!/(?:^|[;&|]\s*|\b(?:then|do|else)\s+)(?:source|\.)[ \t]/.test(lines[idx]!)) return;
      const path = (m[1] ?? m[2] ?? m[3])!;
      if (/[$`*?[\]{}()<>]/.test(path)) return; // 非字面量不猜
      if (!path.includes("/") || /^(?:\/|~)/.test(path)) {
        imports.push({
          file, line: idx + 1, specifier: path, resolvedFile: null,
          external: true, names: [], reexport: false,
        });
      } else {
        const spec = path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
        imports.push({
          file, line: idx + 1, specifier: path,
          resolvedFile: resolveSpecifier(file, spec).resolvedFile,
          external: false, names: [], reexport: false,
        });
      }
    });
  }
  if (powershell) {
    // PowerShell 导入：Import-Module/using module/点源
    // （. path）相对路径按本文件目录解析候选（$PSScriptRoot
    // 前缀同理，反斜杠归一），裸模块名、绝对路径与 using
    // namespace 无模块路径映射不猜本地文件（external、
    // resolvedFile 为 null，登记模块末段本地名）；$ 变量
    // 拼路径（$PSScriptRoot 除外）非字面量不登记。
    // #Requires -Modules 登记模块名。specifier 在引号里从
    // 原文抽、命令位置用剥离文本核对（注释/字符串不算，
    // #Requires 本身是注释指令只认行首）。
    const pushPath = (lineNo: number, path: string, names: { imported: string; local: string }[]) => {
      const rootPrefix = /^\$PSScriptRoot[\\/]+(.+)$/i.exec(path);
      if (rootPrefix) {
        const rel = rootPrefix[1]!.replace(/\\/g, "/");
        imports.push({
          file, line: lineNo, specifier: path,
          resolvedFile: resolveSpecifier(file, `./${rel}`).resolvedFile,
          external: false, names, reexport: false,
        });
        return;
      }
      if (/[$`*?[\]{}()<>]/.test(path)) return; // 非字面量不猜
      if (/^(?:[A-Za-z]:[\\/]|\\\\|\/|~)/.test(path)) {
        imports.push({
          file, line: lineNo, specifier: path, resolvedFile: null,
          external: true, names, reexport: false,
        });
        return;
      }
      if (/[\\/]/.test(path) || /\.ps[dm]1$/i.test(path)) {
        const rel = path.replace(/\\/g, "/");
        const spec = rel.startsWith("./") || rel.startsWith("../") ? rel : `./${rel}`;
        imports.push({
          file, line: lineNo, specifier: path,
          resolvedFile: resolveSpecifier(file, spec).resolvedFile,
          external: false, names, reexport: false,
        });
        return;
      }
      const leaf = path.split(/[\\/]/).pop()!.replace(/\.ps[dm]1$/i, "");
      imports.push({
        file, line: lineNo, specifier: path, resolvedFile: null,
        external: true,
        names: names.length ? names : [{ imported: leaf, local: leaf }],
        reexport: false,
      });
    };
    const argTokens = (text: string): string[] => {
      // 命令参数段：到首个 -Parameter/; /| 为止，逗号分隔，
      // 引号剥掉；@(...) 数组字面量逐项取。
      const seg = text.split(/\s+-[A-Za-z]|[;|]/)[0]!;
      const out: string[] = [];
      for (const tok of seg.split(/[\s,]+/)) {
        const name = tok.replace(/^@\(/, "").replace(/\)$/, "")
          .replace(/^['"]|['"]$/g, "");
        if (name) out.push(name);
      }
      return out;
    };
    rawLines.forEach((raw, idx) => {
      const lineNo = idx + 1;
      const strippedLine = lines[idx]!;
      let m = /^\s*#Requires\s+-Modules?\s+(.+)$/i.exec(raw);
      if (m) {
        for (const part of m[1]!.split(",")) {
          const named = /ModuleName\s*=\s*['"]([^'"]+)['"]/i.exec(part);
          const name = named ? named[1]!
            : part.trim().replace(/^['"]|['"]$/g, "").split(/\s+/)[0]!;
          if (/^[A-Za-z][\w.-]*$/.test(name)) {
            imports.push({
              file, line: lineNo, specifier: name, resolvedFile: null,
              external: true, names: [{ imported: name, local: name }],
              reexport: false,
            });
          }
        }
        return;
      }
      m = /^\s*using\s+(namespace|module)\s+(.+?)\s*;?\s*$/i.exec(raw);
      if (m && /^\s*using\s+(?:namespace|module)\b/i.test(strippedLine)) {
        const target = m[2]!.replace(/^['"]|['"]$/g, "");
        if (m[1]!.toLowerCase() === "namespace") {
          const leaf = target.split(".").pop()!;
          imports.push({
            file, line: lineNo, specifier: target, resolvedFile: null,
            external: true, names: [{ imported: leaf, local: leaf }],
            reexport: false,
          });
        } else {
          pushPath(lineNo, target, []);
        }
        return;
      }
      m = /(?:^|[;|&{]\s*)Import-Module\s+(?:-Name\s+)?(.+)$/i.exec(raw);
      if (m && /(?:^|[;|&{]\s*)Import-Module\b/i.test(strippedLine)) {
        for (const target of argTokens(m[1]!)) pushPath(lineNo, target, []);
        return;
      }
      m = /(?:^|[;|&{]\s*)\.\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))/.exec(raw);
      if (m && /(?:^|[;|&{]\s*)\.\s+\S/.test(strippedLine)) {
        const path = (m[1] ?? m[2] ?? m[3])!;
        // 点源只认路径形态（. Get-Widget 是调用不是导入）。
        if (/[\\/]/.test(path) || /\.ps[dm]1$/i.test(path) || /^\$PSScriptRoot\b/i.test(path)) {
          pushPath(lineNo, path, []);
        }
      }
    });
  }
  if (clang) {
    // C 导入：#include <path> 无 include 路径不猜本地文件
    // （external、resolvedFile 为 null）；#include "path" 按
    // 本文件目录解析候选（C 先查本地目录口径），宏 include
    // （#include CONFIG_H）不登记。specifier 在尖括号/引号里
    // 从原文抽、指令位置用剥离文本核对（注释里的不算）。
    rawLines.forEach((raw, idx) => {
      const m = /^\s*#\s*include\s*(?:<([^>]+)>|"([^"]+)")/.exec(raw);
      if (!m || !/^\s*#\s*include\b/.test(lines[idx]!)) return;
      if (m[1] !== undefined) {
        imports.push({
          file, line: idx + 1, specifier: m[1], resolvedFile: null,
          external: true, names: [], reexport: false,
        });
      } else {
        const path = m[2]!;
        const spec = path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
        imports.push({
          file, line: idx + 1, specifier: path,
          resolvedFile: resolveSpecifier(file, spec).resolvedFile,
          external: false, names: [], reexport: false,
        });
      }
    });
  }
  if (julia) {
    // Julia 导入：using/import Mod.Path（可多个逗号分隔、相对
    // 模块 .Helpers/..Pkg 同认）与 using Mod: name, name as
    // alias（宏 @name 剥 @ 登记）；无 Project.toml/Manifest
    // 包映射不猜本地文件，external、resolvedFile 为 null，
    // 登记模块末段或冒号清单名本地名。include("path.jl") 与
    // include(joinpath(@__DIR__, "path.jl")) 字面量相对路径
    // 按本文件目录解析候选，绝对路径/URL 不猜。用剥离文本
    // 核对关键词，注释/字符串里的 using 不算。
    lines.forEach((line, idx) => {
      const m = /^\s*(?:using|import)\s+(.+?)\s*$/.exec(line);
      if (!m) return;
      const body = m[1]!;
      const colon = body.indexOf(":");
      if (colon >= 0) {
        const mod = body.slice(0, colon).trim();
        if (!/^\.*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(mod)) return;
        const names: { imported: string; local: string }[] = [];
        for (const part of body.slice(colon + 1).split(",")) {
          const nm = /^\s*@?([A-Za-z_]\w*!?)(?:\s+as\s+@?([A-Za-z_]\w*!?))?\s*$/.exec(part);
          if (nm) names.push({ imported: nm[1]!, local: nm[2] ?? nm[1]! });
        }
        imports.push({
          file, line: idx + 1, specifier: mod, resolvedFile: null,
          external: true, names, reexport: false,
        });
        return;
      }
      for (const part of body.split(",")) {
        const mod = part.trim();
        if (!/^\.*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(mod)) continue;
        const leaf = mod.split(".").pop()!;
        imports.push({
          file, line: idx + 1, specifier: mod, resolvedFile: null,
          external: true, names: [{ imported: leaf, local: leaf }],
          reexport: false,
        });
      }
    });
    rawLines.forEach((raw, idx) => {
      const m = /^\s*include\s*\(\s*(?:joinpath\s*\(\s*@__DIR__\s*,\s*)?"([^"]+)"/.exec(raw);
      if (!m || !/^\s*include\s*\(/.test(lines[idx]!)) return;
      const path = m[1]!;
      if (/^(?:[A-Za-z][\w+.-]*:\/\/|\/|~)/.test(path)) {
        imports.push({
          file, line: idx + 1, specifier: path, resolvedFile: null,
          external: true, names: [], reexport: false,
        });
      } else {
        const spec = path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
        imports.push({
          file, line: idx + 1, specifier: path,
          resolvedFile: resolveSpecifier(file, spec).resolvedFile,
          external: false, names: [], reexport: false,
        });
      }
    });
    imports.sort((a, b) => a.line - b.line);
  }
  if (rlang) {
    // R 导入：library(pkg)/require("pkg")/requireNamespace/
    // loadNamespace 登记包名（可带赋值前缀）；无包库路径解析
    // 不猜本地文件，external、resolvedFile 为 null，包名登记
    // 本地名供 pkg::helper 的包名引用。source("path.R") 字面
    // 量相对路径按本文件目录解析候选（近似：R 实际按工作
    // 目录），绝对路径/URL 不猜。specifier 在字符串里从原文
    // 抽、关键词位置用剥离文本核对（注释/字符串里的不算）。
    rawLines.forEach((raw, idx) => {
      let m = /^\s*(?:\.?[A-Za-z][\w.]*\s*(?:<-|=)\s*)?(library|require|requireNamespace|loadNamespace)\s*\(\s*(?:(["'])([A-Za-z][\w.]*)\2|([A-Za-z][\w.]*))\s*[,)]/.exec(raw);
      if (m && new RegExp(`\\b${m[1]}\\s*\\(`).test(lines[idx]!)) {
        const pkg = (m[3] ?? m[4])!;
        imports.push({
          file, line: idx + 1, specifier: pkg, resolvedFile: null,
          external: true, names: [{ imported: pkg, local: pkg }],
          reexport: false,
        });
        return;
      }
      m = /^\s*source\s*\(\s*(["'])([^"']+)\1/.exec(raw);
      if (m && /^\s*source\s*\(/.test(lines[idx]!)) {
        const path = m[2]!;
        if (/^(?:[A-Za-z][\w+.-]*:\/\/|\/|~)/.test(path)) {
          imports.push({
            file, line: idx + 1, specifier: path, resolvedFile: null,
            external: true, names: [], reexport: false,
          });
        } else {
          const spec = path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
          imports.push({
            file, line: idx + 1, specifier: path,
            resolvedFile: resolveSpecifier(file, spec).resolvedFile,
            external: false, names: [], reexport: false,
          });
        }
      }
    });
  }
  if (ocaml) {
    // OCaml 导入：open[!] Mod.Path / include Mod.Path /
    // module Alias = Mod.Path（别名）。无 dune/opam 库映射不猜
    // 本地文件，external、resolvedFile 为 null；open/include
    // 登记末段本地名，别名登记别名。module Name = struct/sig
    // 是定义不是导入边。用剥离文本扫，注释里的 open 不算。
    lines.forEach((line, idx) => {
      let m = /^\s*(?:open!?|include)\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)\b/.exec(line);
      if (m) {
        const leaf = m[1]!.split(".").pop()!;
        imports.push({
          file, line: idx + 1, specifier: m[1]!, resolvedFile: null,
          external: true, names: [{ imported: leaf, local: leaf }],
          reexport: /^\s*include\b/.test(line),
        });
        return;
      }
      m = /^module\s+([A-Z][\w']*)\s*=\s*([A-Z][\w']*(?:\.[A-Z][\w']*)*)\s*$/.exec(line);
      if (m && !/^(?:struct|sig|functor)$/.test(m[2]!)) {
        imports.push({
          file, line: idx + 1, specifier: m[2]!, resolvedFile: null,
          external: true,
          names: [{ imported: m[2]!.split(".").pop()!, local: m[1]! }],
          reexport: false,
        });
      }
    });
  }
  if (haskell) {
    // Haskell 导入：import [safe] [qualified] Mod [as Alias]
    // [(names)] / [hiding (names)]，清单可跨行。无 Cabal/Stack
    // 包映射不猜本地文件，external、resolvedFile 为 null。
    // 非 qualified 清单名登记本地名；qualified 只登记限定段
    // （as 别名或模块末段），清单名不冒充裸名；无清单/hiding
    // 登记别名或末段。用剥离文本扫，注释里的 import 不算。
    for (let idx = 0; idx < lines.length; idx++) {
      if (!/^\s*import\s/.test(lines[idx]!)) continue;
      let text = lines[idx]!;
      let depth = (text.match(/\(/g) ?? []).length - (text.match(/\)/g) ?? []).length;
      let end = idx;
      while (depth > 0 && end + 1 < lines.length) {
        end++;
        text += ` ${lines[end]!.trim()}`;
        depth += (lines[end]!.match(/\(/g) ?? []).length - (lines[end]!.match(/\)/g) ?? []).length;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) haskellImportLines.add(ln);
      const startLine = idx + 1;
      idx = end;
      const m = /^\s*import\s+(?:safe\s+)?(qualified\s+)?([A-Z][\w']*(?:\.[A-Z][\w']*)*)(?:\s+as\s+([A-Z][\w']*))?\s*(hiding\s*)?(?:\((.*)\))?\s*$/.exec(text.trim());
      if (!m) continue;
      const specifier = m[2]!;
      const leaf = specifier.split(".").pop()!;
      const names: { imported: string; local: string }[] = [];
      if (m[1] || m[4] || m[5] === undefined) {
        names.push({ imported: leaf, local: m[3] ?? leaf });
      } else {
        for (const rawItem of m[5].split(",")) {
          const item = rawItem.trim().replace(/^(?:pattern|type)\s+/, "");
          const im = /^([A-Za-z_][\w']*)\s*(?:\((.*)\))?$/.exec(item);
          if (!im) continue;
          names.push({ imported: im[1]!, local: im[1]! });
          if (im[2] !== undefined && im[2].trim() !== "..") {
            for (const sub of im[2].split(",")) {
              const s = sub.trim();
              if (/^[A-Za-z_][\w']*$/.test(s)) names.push({ imported: s, local: s });
            }
          }
        }
        if (m[3]) names.push({ imported: leaf, local: m[3] });
      }
      imports.push({
        file, line: startLine, specifier,
        resolvedFile: null, external: true, names, reexport: false,
      });
    }
  } else if (erlang) {
    // Erlang 导入：-import(mod, [f/1, g/2]) 登记函数名；
    // -behaviour(mod) 登记模块名；无 rebar3/OTP 应用映射不猜
    // 本地文件，external、resolvedFile 为 null。-include("x.hrl")
    // 相对路径按本文件目录解析候选，-include_lib 不猜。
    // 属性用剥离文本扫（注释/字符串不算），include 路径在原文抽。
    lines.forEach((line, idx) => {
      let m = /^\s*-import\(\s*([a-z][\w@]*)\s*,\s*\[([^\]]*)\]\s*\)\s*\./.exec(line);
      if (m) {
        const names: { imported: string; local: string }[] = [];
        for (const item of m[2]!.split(",")) {
          const fn = /^\s*([a-z][\w@]*)\s*\/\s*\d+\s*$/.exec(item);
          if (fn) names.push({ imported: fn[1]!, local: fn[1]! });
        }
        imports.push({
          file, line: idx + 1, specifier: m[1]!, resolvedFile: null,
          external: true, names, reexport: false,
        });
        return;
      }
      m = /^\s*-behaviou?r\(\s*([a-z][\w@]*)\s*\)\s*\./.exec(line);
      if (m) {
        imports.push({
          file, line: idx + 1, specifier: m[1]!, resolvedFile: null,
          external: true, names: [{ imported: m[1]!, local: m[1]! }],
          reexport: false,
        });
      }
    });
    rawLines.forEach((raw, idx) => {
      const m = /^\s*-include(_lib)?\s*\(\s*"([^"]+)"\s*\)\s*\./.exec(raw);
      if (!m || !lines[idx]!.trimStart().startsWith("-include")) return;
      const specifier = m[2]!;
      const r = m[1]
        ? { resolvedFile: null, external: true }
        : resolveSpecifier(file, specifier.startsWith("./") || specifier.startsWith("../")
          ? specifier : `./${specifier}`);
      imports.push({
        file, line: idx + 1, specifier, ...r, names: [], reexport: false,
      });
    });
    imports.sort((a, b) => a.line - b.line);
  } else if (elixir) {
    // Elixir 导入：alias Foo.Bar[, as: Baz] / alias Foo.{Bar, Baz.Qux} /
    // import Foo.Bar[, only: [helper: 1]] / require Foo.Bar / use Foo.Bar。
    // 无 Mix 项目映射不猜本地文件，external、resolvedFile 为 null；
    // alias/require/use 登记末段（或 as:）本地名，import 只登记
    // only: 名（except: 与无 only 时不登记，不冒充已导入函数集）。
    // 用剥离文本扫，注释/字符串里的 alias 不算；跨行花括号未做。
    lines.forEach((line, idx) => {
      const m = /^\s*(alias|import|require|use)\s+(.+?)\s*$/.exec(line);
      if (!m) return;
      const kind = m[1]!;
      const body = m[2]!.trim();
      const names: { imported: string; local: string }[] = [];
      const grouped = /^([A-Z]\w*(?:\.[A-Z]\w*)*)\.\{(.+)\}$/.exec(body);
      if (grouped && kind === "alias") {
        for (const item of grouped[2]!.split(",")) {
          const leaf = item.trim().split(".").filter(Boolean).pop();
          if (leaf && /^[A-Z]\w*$/.test(leaf)) names.push({ imported: leaf, local: leaf });
        }
      } else {
        const mod = /^(__MODULE__(?:\.[A-Z]\w*)+|[A-Z]\w*(?:\.[A-Z]\w*)*)\b(.*)$/.exec(body);
        if (!mod) return;
        const leaf = mod[1]!.split(".").pop()!;
        const tail = mod[2]!;
        if (kind === "import") {
          const only = /\bonly:\s*\[([^\]]*)\]/.exec(tail);
          if (only) {
            for (const item of only[1]!.split(",")) {
              const fn = /^\s*([a-z_]\w*)[?!]?\s*:/.exec(item);
              if (fn) names.push({ imported: fn[1]!, local: fn[1]! });
            }
          }
        } else {
          const asM = /\bas:\s*([A-Z]\w*)/.exec(tail);
          names.push({ imported: leaf, local: asM ? asM[1]! : leaf });
        }
      }
      imports.push({
        file, line: idx + 1,
        specifier: body.replace(/\s+/g, " "),
        resolvedFile: null, external: true, names, reexport: false,
      });
    });
  } else if (lua) {
    // Lua 导入：[local] 名 = require "mod" / require("mod") /
    // require 'mod'，dofile/loadfile 字面量路径同口径。无
    // package.path 解析不猜本地文件，external、resolvedFile
    // 为 null；赋值才登记本地名，裸 require 不登记。字符串在
    // 原文抽，关键词位置用剥离文本核对（注释/字符串不算）。
    const reqRe = /\b(require|dofile|loadfile)\b\s*\(?\s*(["'])([^"']+)\2/g;
    rawLines.forEach((raw, idx) => {
      let m: RegExpExecArray | null;
      reqRe.lastIndex = 0;
      while ((m = reqRe.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith(m[1]!, m.index)) continue;
        const before = raw.slice(0, m.index);
        if (before.trimEnd().endsWith(".") || before.trimEnd().endsWith(":")) continue;
        const assign = /(?:^|;)\s*(?:local\s+)?([A-Za-z_]\w*)\s*=\s*$/.exec(before);
        const specifier = m[3]!;
        const leaf = (specifier.split(/[/\\]/).filter(Boolean).pop() ?? specifier)
          .replace(/\.lua$/i, "").split(".").filter(Boolean).pop() ?? specifier;
        imports.push({
          file, line: idx + 1, specifier, resolvedFile: null, external: true,
          names: assign ? [{ imported: leaf, local: assign[1]! }] : [],
          reexport: false,
        });
      }
    });
  } else if (dart) {
    // Dart 导入：import 'uri' [as prefix] [show A, B] [hide C]；
    // export 'uri' [show/hide] 为再导出；part 'file.dart' 登记分片。
    // 相对 URI（含无 ./ 前缀的相对路径）按本文件目录解析候选；
    // dart:/package: 无 pubspec 包映射不猜本地文件，external、
    // resolvedFile 为 null。as 前缀与 show 名登记本地名，hide 不登记。
    // URI 在原文抽，关键词位置用剥离文本核对（注释/字符串不算）。
    const directiveRe = /^\s*(import|export|part)\s+(?:of\s+)?(['"])([^'"]+)\2([^;]*);/;
    rawLines.forEach((raw, idx) => {
      const m = directiveRe.exec(raw);
      if (!m || !lines[idx]!.trimStart().startsWith(m[1]!)) return;
      if (/^\s*part\s+of\b/.test(raw)) return; // part of 属本库声明，不是导入边
      const specifier = m[3]!;
      const tail = m[4]!;
      const names: { imported: string; local: string }[] = [];
      const asM = /\bas\s+([A-Za-z_]\w*)/.exec(tail);
      if (asM) names.push({ imported: "*", local: asM[1]! });
      const showM = /\bshow\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)/.exec(tail);
      if (showM && !asM) {
        for (const n of showM[1]!.split(",")) {
          const name = n.trim();
          if (name) names.push({ imported: name, local: name });
        }
      }
      const external = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier);
      const r = external ? { resolvedFile: null, external: true }
        : resolveSpecifier(file, specifier.startsWith("./") || specifier.startsWith("../")
          ? specifier : `./${specifier}`);
      imports.push({
        file, line: idx + 1, specifier, ...r, names,
        reexport: m[1] === "export",
      });
    });
  } else if (scala) {
    // Scala 导入：import a.b.C / import a.b.{C, D => E, F as G, _} /
    // import a.b.* / import a.b.C as D；export 同形为再导出。
    // 通配 _/*、given 与改名隐藏 => _ 不登记本地名。无构建工具
    // 包映射不猜本地文件，external、resolvedFile 为 null。
    // 用剥离文本扫，注释里的 import 不算；跨行花括号未做。
    const splitTop = (text: string): string[] => {
      const parts: string[] = [];
      let depth = 0;
      let cur = "";
      for (const ch of text) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
        else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      return parts;
    };
    lines.forEach((line, idx) => {
      const m = /^\s*(import|export)\s+(.+?)\s*;?\s*$/.exec(line);
      if (!m) return;
      const names: { imported: string; local: string }[] = [];
      const addName = (imported: string, local: string) => {
        if (imported === "_" || imported === "*" || imported === "given") return;
        if (local === "_" || local === "*") return;
        names.push({ imported, local });
      };
      for (const part of splitTop(m[2]!)) {
        const text = part.trim();
        const brace = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.\{(.+)\}$/.exec(text);
        if (brace) {
          for (const item of brace[2]!.split(",")) {
            const it = /^\s*(?:given\s+)?([A-Za-z_]\w*|_|\*)(?:\s*(?:=>|as)\s*([A-Za-z_]\w*|_))?\s*$/.exec(item);
            if (it && !/^\s*given\b/.test(item)) addName(it[1]!, it[2] ?? it[1]!);
          }
          continue;
        }
        const plain = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\.(?:_|\*))?)(?:\s+(?:as|=>)\s+([A-Za-z_]\w*|_))?$/.exec(text);
        if (plain) {
          const leaf = plain[1]!.split(".").pop()!;
          addName(leaf, plain[2] ?? leaf);
        }
      }
      imports.push({
        file, line: idx + 1,
        specifier: m[2]!.trim().replace(/\s+/g, " "),
        resolvedFile: null, external: true, names,
        reexport: m[1] === "export",
      });
    });
  } else if (swift) {
    // Swift 导入：import Module / @testable import Module /
    // @_exported import Module（再导出）/ import struct Module.Name
    // 等限定导入。无模块映射不猜本地文件，external、resolvedFile
    // 为 null，只登记模块路径与末段本地名。用剥离文本扫，
    // 注释里的 import 不算。
    lines.forEach((line, idx) => {
      const m = /^\s*(@_exported\s+|@testable\s+)?import\s+(?:(?:struct|class|enum|protocol|func|var|let|typealias)\s+)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*;?\s*$/.exec(line);
      if (!m) return;
      const specifier = m[2]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier, resolvedFile: null, external: true,
        names: [{ imported: leaf, local: leaf }],
        reexport: !!m[1] && m[1].includes("@_exported"),
      });
    });
  } else if (ruby) {
    // Ruby 导入：require "x"（$LOAD_PATH/gem 解析不猜，external）；
    // require_relative "x" 相对本文件解析候选（省 .rb 后缀时补上）；
    // autoload :Name, "path" 登记常量名，路径非 ./ ../ 不猜本地。
    // 字符串在原文里抽，关键词位置用剥离文本核对（注释/字符串不算）。
    const reqRe = /\b(require_relative|require)\b\s*\(?\s*(["'])([^"']+)\2/g;
    const autoloadRe = /\bautoload\b\s*\(?\s*:([A-Za-z_]\w*)\s*,\s*(["'])([^"']+)\2/g;
    rawLines.forEach((raw, idx) => {
      let m: RegExpExecArray | null;
      reqRe.lastIndex = 0;
      while ((m = reqRe.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith(m[1]!, m.index)) continue;
        const path = m[3]!;
        if (m[1] === "require_relative") {
          const specifier = path.startsWith("./") || path.startsWith("../") ? path : `./${path}`;
          const r = resolveSpecifier(file, specifier);
          imports.push({
            file, line: idx + 1, specifier, external: r.external,
            resolvedFile: r.resolvedFile && !/\.[A-Za-z]+$/.test(r.resolvedFile)
              ? `${r.resolvedFile}.rb` : r.resolvedFile,
            names: [], reexport: false,
          });
        } else {
          imports.push({
            file, line: idx + 1, specifier: path, resolvedFile: null,
            external: true, names: [], reexport: false,
          });
        }
      }
      autoloadRe.lastIndex = 0;
      while ((m = autoloadRe.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith("autoload", m.index)) continue;
        const path = m[3]!;
        const relative = path.startsWith("./") || path.startsWith("../");
        const r = relative ? resolveSpecifier(file, path) : null;
        imports.push({
          file, line: idx + 1, specifier: path,
          resolvedFile: r?.resolvedFile && !/\.[A-Za-z]+$/.test(r.resolvedFile)
            ? `${r.resolvedFile}.rb` : r?.resolvedFile ?? null,
          external: !relative,
          names: [{ imported: m[1]!, local: m[1]! }],
          reexport: false,
        });
      }
    });
    imports.sort((a, b) => a.line - b.line);
  } else if (php) {
    // PHP use：use A\B\C [as Alias]; / use function A\helper; /
    // use const A\BAZ; / 分组 use A\{B, C as D}; / 多条 use A, B;
    // 类内 trait use 同口径登记。无 Composer autoload 映射不猜本地
    // 文件，external、resolvedFile null。闭包 use ($x) 不是导入。
    // 字面量 require/include 只登记路径；__DIR__ 相对与 ./ ../
    // 相对路径才解析候选，其余路径受 include_path 影响不猜。
    const pushPhpUse = (lineNo: number, specifier: string, alias?: string) => {
      const leaf = specifier.split("\\").pop()!;
      imports.push({
        file, line: lineNo, specifier, resolvedFile: null, external: true,
        names: [{ imported: leaf, local: alias ?? leaf }],
        reexport: false,
      });
    };
    lines.forEach((line, idx) => {
      const m = /^\s*use\s+(?:function\s+|const\s+)?(.+?);\s*$/.exec(line);
      if (!m || m[1]!.trimStart().startsWith("(")) return;
      const body = m[1]!.trim();
      const grouped = /^\\?([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*)\\\{(.+)\}$/.exec(body);
      if (grouped) {
        for (const part of grouped[2]!.split(",")) {
          const item = /^\s*(?:function\s+|const\s+)?\\?([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/.exec(part);
          if (item) pushPhpUse(idx + 1, `${grouped[1]}\\${item[1]}`, item[2]);
        }
        return;
      }
      for (const part of body.split(",")) {
        const item = /^\s*\\?([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/.exec(part);
        if (item) pushPhpUse(idx + 1, item[1]!, item[2]);
      }
    });
    const includeRe = /\b(require_once|require|include_once|include)\b\s*\(?\s*(?:(__DIR__)\s*\.\s*)?(["'])([^"']+)\3/g;
    rawLines.forEach((raw, idx) => {
      let m: RegExpExecArray | null;
      includeRe.lastIndex = 0;
      while ((m = includeRe.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith(m[1]!, m.index)) continue;
        const path = m[4]!;
        if (m[2]) {
          const specifier = path.startsWith("/") ? `.${path}` : `./${path}`;
          const r = resolveSpecifier(file, specifier);
          imports.push({ file, line: idx + 1, specifier, ...r, names: [], reexport: false });
        } else if (path.startsWith("./") || path.startsWith("../")) {
          const r = resolveSpecifier(file, path);
          imports.push({ file, line: idx + 1, specifier: path, ...r, names: [], reexport: false });
        } else {
          imports.push({
            file, line: idx + 1, specifier: path, resolvedFile: null,
            external: true, names: [], reexport: false,
          });
        }
      }
    });
    imports.sort((a, b) => a.line - b.line);
  } else if (csharp) {
    // C# using：using A.B; / global using A.B; / using static A.B; /
    // using Alias = A.B.C;（别名目标可带泛型实参）。无项目引用不猜
    // 本地文件，external、resolvedFile null；普通/static using 引入的
    // 是命名空间/静态成员集，不登记本地名，别名才登记。局部
    // using var x = ... / using (res) 不是导入。用剥离文本扫，
    // 注释里的 using 不算。
    lines.forEach((line, idx) => {
      const m = /^\s*(?:global\s+)?using\s+(?:static\s+)?(?:([A-Za-z_]\w*)\s*=\s*)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(?:<[^;{}]*>)?\s*;/.exec(line);
      if (!m) return;
      const specifier = m[2]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier, resolvedFile: null, external: true,
        names: m[1] ? [{ imported: leaf, local: m[1] }] : [],
        reexport: false,
      });
    });
  } else if (groovy) {
    // Groovy 导入：import a.b.C [as Alias] / import a.b.* /
    // import static a.b.C.member [as Alias]。无源码根/Grape
    // 依赖映射不猜本地文件，external、resolvedFile null；
    // 通配不登记本地名，static 末段为成员名。package 行记入
    // groovySkipLines 供引用扫描跳过。用剥离文本扫，
    // 注释/字符串里的 import 不算。
    lines.forEach((line, idx) => {
      if (/^\s*package\s+[A-Za-z_][\w.]*\s*;?\s*$/.test(line)) {
        groovySkipLines.add(idx + 1);
        return;
      }
      const m = /^\s*import\s+(?:static\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\.\*)?)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*;?\s*$/.exec(line);
      if (!m) return;
      const specifier = m[1]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier, resolvedFile: null, external: true,
        names: leaf === "*" ? [] : [{ imported: leaf, local: m[2] ?? leaf }],
        reexport: false,
      });
    });
  } else if (zig) {
    // Zig 导入：@import("...") 字面量（const name = @import(...)
    // 登记本地名，pub const 为再导出；裸 @import 不登记本地名）
    // 与 @cInclude("...")。带 .zig 后缀或含 / 的相对路径按本
    // 文件目录解析候选，裸包名（std/builtin/root 与 build.zig
    // 包名）无包映射不猜本地文件（external、resolvedFile
    // null）。specifier 在字符串里从原文抽，@import 位置用
    // 剥离文本核对，注释/字符串里的不算。
    rawLines.forEach((raw, idx) => {
      const re = /@(import|cInclude)\s*\(\s*"([^"]+)"/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith(`@${m[1]}`, m.index)) continue;
        const specifier = m[2]!;
        const before = raw.slice(0, m.index);
        const assign = /(pub\s+)?(?:const|var)\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*$/.exec(before);
        const leaf = specifier.split("/").pop()!.replace(/\.zig$/, "");
        const names = assign ? [{ imported: leaf, local: assign[2]! }] : [];
        const relative = specifier.endsWith(".zig") || specifier.includes("/");
        if (m[1] === "import" && relative && !specifier.startsWith("/")) {
          const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
          const resolved = normalizeRel(
            (dir ? dir.split("/") : []).concat(specifier.split("/")));
          imports.push({
            file, line: idx + 1, specifier, resolvedFile: resolved,
            external: false, names, reexport: !!assign?.[1] || /\bpub\s+usingnamespace\s*$/.test(before),
          });
        } else {
          imports.push({
            file, line: idx + 1, specifier, resolvedFile: null,
            external: true, names, reexport: !!assign?.[1] || /\bpub\s+usingnamespace\s*$/.test(before),
          });
        }
      }
    });
    imports.sort((a, b) => a.line - b.line);
  } else if (nim) {
    // Nim 导入：import a, std/[b, c] [as Alias] [except 名] /
    // from m import x, y [as Alias]（nil 只登记模块名）/
    // include m / export m（再导出）。./ 与 ../ 相对模块按
    // 本文件目录解析候选（补 .nim），裸模块与 std/ 等包
    // 路径无 Nimble 包路径映射不猜本地文件（external、
    // resolvedFile null）。括号清单与尾逗号可跨行，语句行
    // 记入 nimSkipLines 供引用扫描跳过。用剥离文本扫，
    // 注释/字符串里的 import 不算；引号模块名未做。
    const splitTopComma = (text: string): string[] => {
      const parts: string[] = [];
      let depth = 0;
      let cur = "";
      for (const ch of text) {
        if (ch === "[" || ch === "(") depth++;
        if (ch === "]" || ch === ")") depth--;
        if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
        else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      return parts.map((p) => p.trim()).filter(Boolean);
    };
    const pushNimEdge = (
      lineNo: number, specifier: string,
      names: { imported: string; local: string }[], reexport: boolean,
    ) => {
      if (/^\.\.?\//.test(specifier)) {
        const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
        const resolved = normalizeRel(
          (dir ? dir.split("/") : []).concat(specifier.split("/")));
        imports.push({
          file, line: lineNo, specifier,
          resolvedFile: resolved
            ? resolved.endsWith(".nim") ? resolved : `${resolved}.nim`
            : null,
          external: false, names, reexport,
        });
      } else {
        imports.push({
          file, line: lineNo, specifier, resolvedFile: null,
          external: true, names, reexport,
        });
      }
    };
    const leafOf = (specifier: string) =>
      specifier.split("/").pop()!.replace(/\.nim$/, "");
    // 模块清单项展开：std/[a, b] → std/a、std/b；单项
    // path [as Alias] 原样。展开不了的项跳过不猜。
    const expandModules = (list: string):
      { specifier: string; alias: string | null }[] => {
      const out: { specifier: string; alias: string | null }[] = [];
      for (const item of splitTopComma(list)) {
        const bracket = /^(.+?)\/\[([^\]]*)\]$/.exec(item);
        if (bracket) {
          for (const sub of splitTopComma(bracket[2]!)) {
            const sm = /^([A-Za-z_][\w/.-]*)(?:\s+as\s+([A-Za-z_]\w*))?$/.exec(sub);
            if (sm) {
              out.push({
                specifier: `${bracket[1]}/${sm[1]}`,
                alias: sm[2] ?? null,
              });
            }
          }
          continue;
        }
        const m = /^(\.\.?(?:\/[A-Za-z_][\w.-]*)+|[A-Za-z_][\w.-]*(?:\/[A-Za-z_][\w.-]*)*)(?:\s+as\s+([A-Za-z_]\w*))?$/.exec(item);
        if (m) out.push({ specifier: m[1]!, alias: m[2] ?? null });
      }
      return out;
    };
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*(import|from|include|export)\b/.exec(lines[idx]!);
      if (!head) continue;
      let stmt = lines[idx]!.trim();
      const firstLine = idx + 1;
      nimSkipLines.add(idx + 1);
      // 括号未闭合或尾逗号：续行并入同一语句。
      while (idx + 1 < lines.length
        && ((stmt.match(/\[/g) ?? []).length
          > (stmt.match(/\]/g) ?? []).length
          || stmt.endsWith(","))) {
        idx++;
        nimSkipLines.add(idx + 1);
        stmt += ` ${lines[idx]!.trim()}`;
      }
      if (head[1] === "from") {
        const m = /^from\s+(\.\.?(?:\/[A-Za-z_][\w.-]*)+|[A-Za-z_][\w.-]*(?:\/[A-Za-z_][\w.-]*)*)\s+import\s+(.+)$/.exec(stmt);
        if (!m) continue;
        const specifier = m[1]!;
        const names = m[2]!.trim() === "nil"
          ? [{ imported: leafOf(specifier), local: leafOf(specifier) }]
          : splitTopComma(m[2]!).flatMap((part) => {
            const nm = /^([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?$/.exec(part);
            return nm ? [{ imported: nm[1]!, local: nm[2] ?? nm[1]! }] : [];
          });
        pushNimEdge(firstLine, specifier, names, false);
      } else if (head[1] === "import") {
        const m = /^import\s+(.+?)(?:\s+except\s+.+)?$/.exec(stmt);
        if (!m) continue;
        for (const mod of expandModules(m[1]!)) {
          pushNimEdge(firstLine, mod.specifier,
            [{ imported: leafOf(mod.specifier), local: mod.alias ?? leafOf(mod.specifier) }],
            false);
        }
      } else if (head[1] === "include") {
        const m = /^include\s+(.+)$/.exec(stmt);
        if (!m) continue;
        for (const mod of expandModules(m[1]!)) {
          pushNimEdge(firstLine, mod.specifier, [], false);
        }
      } else {
        const m = /^export\s+(.+)$/.exec(stmt);
        if (!m) continue;
        for (const mod of expandModules(m[1]!)) {
          pushNimEdge(firstLine, mod.specifier,
            [{ imported: leafOf(mod.specifier), local: mod.alias ?? leafOf(mod.specifier) }],
            true);
        }
      }
    }
  } else if (crystal) {
    // Crystal 导入：require "..." 字面量。./ 与 ../ 相对
    // 路径按本文件目录解析候选（省 .cr 后缀时补上，glob
    // 的 * 未展开、resolvedFile 为 null）；裸路径是标准库/
    // shard，无 shard 映射不猜本地文件（external、
    // resolvedFile null）。require 不引入本地绑定，names
    // 为空。字符串从原文抽，关键词位置用剥离文本核对
    // （注释/字符串里的 require 不算）；插值路径非字面量
    // 不登记。
    const reqRe = /\brequire\b\s*\(?\s*(["'])([^"']+)\1/g;
    rawLines.forEach((raw, idx) => {
      let m: RegExpExecArray | null;
      reqRe.lastIndex = 0;
      while ((m = reqRe.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith("require", m.index)) continue;
        const specifier = m[2]!;
        if (specifier.includes("#{")) continue;
        if (specifier.startsWith("./") || specifier.startsWith("../")) {
          if (specifier.includes("*")) {
            imports.push({
              file, line: idx + 1, specifier, resolvedFile: null,
              external: false, names: [], reexport: false,
            });
            continue;
          }
          const r = resolveSpecifier(file, specifier);
          imports.push({
            file, line: idx + 1, specifier, external: r.external,
            resolvedFile: r.resolvedFile && !/\.[A-Za-z]+$/.test(r.resolvedFile)
              ? `${r.resolvedFile}.cr` : r.resolvedFile,
            names: [], reexport: false,
          });
        } else {
          imports.push({
            file, line: idx + 1, specifier, resolvedFile: null,
            external: true, names: [], reexport: false,
          });
        }
      }
    });
    imports.sort((a, b) => a.line - b.line);
  } else if (dlang) {
    // D 导入：[public|static] import a.b, c = d.e,
    // f.g : name, local = orig; 无 dub 包映射不猜本地
    // 文件（external、resolvedFile null），public 为
    // 再导出。普通导入登记模块末段、改名登记别名、
    // 选择性导入只登记导入名（不绑模块名），static
    // 同普通登记末段（须限定使用）。可跨行到 ;，
    // 导入行记入 dSkipLines 供引用扫描跳过；函数内
    // import 同样登记。注释/字符串里的 import 已剥离。
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*(public\s+|static\s+)?import\s+(.+)$/.exec(lines[idx]!);
      if (!head) continue;
      let stmt = head[2]!;
      const firstLine = idx + 1;
      dSkipLines.add(idx + 1);
      while (!stmt.includes(";") && idx + 1 < lines.length) {
        idx++;
        dSkipLines.add(idx + 1);
        stmt += ` ${lines[idx]!.trim()}`;
      }
      const reexport = !!head[1] && head[1].trim() === "public";
      const body = stmt.slice(0, stmt.indexOf(";") >= 0
        ? stmt.indexOf(";") : undefined);
      // 选择性导入的冒号只属于最后一个模块段：先按顶层
      // 逗号切段，带冒号的段再拆模块与名字清单（名字
      // 清单本身含逗号，须先定位冒号段起点）。
      const colonAt = body.indexOf(":");
      const modulesPart = colonAt >= 0 ? body.slice(0, colonAt) : body;
      const selective = colonAt >= 0 ? body.slice(colonAt + 1) : null;
      const moduleSegs = modulesPart.split(",")
        .map((s) => s.trim()).filter(Boolean);
      moduleSegs.forEach((seg, segIdx) => {
        const renamed = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_][\w.]*)$/.exec(seg);
        const plain = /^([A-Za-z_][\w.]*)$/.exec(seg);
        const specifier = renamed ? renamed[2]! : plain?.[1];
        if (!specifier) return;
        const leaf = specifier.split(".").pop()!;
        let names: { imported: string; local: string }[];
        if (selective !== null && segIdx === moduleSegs.length - 1) {
          names = selective.split(",").flatMap((part) => {
            const nm = /^\s*(?:([A-Za-z_]\w*)\s*=\s*)?([A-Za-z_]\w*)\s*$/
              .exec(part);
            return nm ? [{ imported: nm[2]!, local: nm[1] ?? nm[2]! }] : [];
          });
        } else {
          names = [{ imported: leaf, local: renamed ? renamed[1]! : leaf }];
        }
        imports.push({
          file, line: firstLine, specifier, resolvedFile: null,
          external: true, names, reexport,
        });
      });
    }
  } else if (vlang) {
    // V 导入：import mod[.sub] [as alias] /
    // import mod { sym1, sym2 }（选择清单可跨行）。
    // 无 v.mod/模块目录映射不猜本地文件（external、
    // resolvedFile null）；普通导入登记模块末段、别名
    // 登记别名、选择性导入只登记导入名。导入行记入
    // vSkipLines 供引用扫描跳过；注释/字符串里的
    // import 已剥离不算。
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*import\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*(.*)$/
        .exec(lines[idx]!);
      if (!head) continue;
      const specifier = head[1]!;
      const firstLine = idx + 1;
      vSkipLines.add(idx + 1);
      let rest = head[2]!.trim();
      while (rest.startsWith("{") && !rest.includes("}")
        && idx + 1 < lines.length) {
        idx++;
        vSkipLines.add(idx + 1);
        rest += ` ${lines[idx]!.trim()}`;
      }
      const leaf = specifier.split(".").pop()!;
      let names: { imported: string; local: string }[];
      const alias = /^as\s+([A-Za-z_]\w*)$/.exec(rest);
      const selective = /^\{([^}]*)\}$/.exec(rest);
      if (alias) {
        names = [{ imported: leaf, local: alias[1]! }];
      } else if (selective) {
        names = selective[1]!.split(",").flatMap((part) => {
          const nm = /^\s*([A-Za-z_]\w*)\s*$/.exec(part);
          return nm ? [{ imported: nm[1]!, local: nm[1]! }] : [];
        });
      } else if (rest === "") {
        names = [{ imported: leaf, local: leaf }];
      } else {
        continue;
      }
      imports.push({
        file, line: firstLine, specifier, resolvedFile: null,
        external: true, names, reexport: false,
      });
    }
  } else if (odin) {
    // Odin 导入：import "core:fmt" / import alias "core:os" /
    // import "./sub"（相对包目录）/ foreign import lib
    // "system:foo"。specifier 在字符串里，从原文抽、剥离
    // 文本核对 import 位置（注释/字符串里的 import 不算）；
    // 集合路径（core:/vendor: 等带冒号）与裸包名无集合
    // 映射不猜本地文件（external、resolvedFile null），
    // 相对路径（./ ../ 或含 / 且无冒号）按本文件目录解析
    // 候选；本地名认别名、否则路径末段。导入行记入
    // odinSkipLines 供引用扫描跳过。
    rawLines.forEach((raw, idx) => {
      const m = /^\s*(?:(foreign)\s+)?import\s+(?:([A-Za-z_]\w*)\s+)?"([^"]+)"/
        .exec(raw);
      if (!m || !/^\s*(?:foreign\s+)?import\b/.test(lines[idx]!)) return;
      const specifier = m[3]!;
      const leaf = specifier.split("/").filter(Boolean).pop()!
        .replace(/^[^:]*:/, "");
      const relative = !specifier.includes(":")
        && (specifier.startsWith("./") || specifier.startsWith("../")
          || specifier.includes("/"));
      odinSkipLines.add(idx + 1);
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: relative
          ? resolveSpecifier(file, specifier.startsWith(".")
            ? specifier : `./${specifier}`).resolvedFile
          : null,
        external: !relative,
        names: [{ imported: leaf, local: m[2] ?? leaf }],
        reexport: false,
      });
    });
  } else if (haxe) {
    // Haxe 导入：import a.b.C [as Alias | in Alias] /
    // import a.b.*（通配不登记本地名）/ using a.b.C
    // （静态扩展，同登记导入边）。无 classpath/haxelib
    // 包映射不猜本地文件（external、resolvedFile null）；
    // package 行不算引用，#if 条件编译行记入
    // haxeSkipLines 供引用扫描跳过。用剥离文本扫，
    // 注释/字符串里的 import 不算。
    lines.forEach((line, idx) => {
      if (/^\s*#(if|elseif|else|end|error)\b/.test(line)) {
        haxeSkipLines.add(idx + 1);
        return;
      }
      if (/^\s*package\s+[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*;/.test(line)
        || /^\s*package\s*;/.test(line)) {
        haxeSkipLines.add(idx + 1);
        return;
      }
      const m = /^\s*(import|using)\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\.\*)?)(?:\s+(?:as|in)\s+([A-Za-z_]\w*))?\s*;/.exec(line);
      if (!m) return;
      const specifier = m[2]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier, resolvedFile: null, external: true,
        names: leaf === "*" ? [] : [{ imported: leaf, local: m[3] ?? leaf }],
        reexport: false,
      });
    });
  } else if (gleam) {
    // Gleam 导入：import gleam/list [as alias] /
    // import gleam/option.{type Option, Some as Just}
    // [as alias]（未限定清单可跨行，type 前缀与 as
    // 别名认）。无 gleam.toml 包/模块目录映射不猜本地
    // 文件（external、resolvedFile null）；模块末段
    // （或别名）与未限定名都登记本地名。导入行记入
    // gleamSkipLines 供引用扫描跳过；注释/字符串里的
    // import 已剥离不算。
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*import\s+([a-z_]\w*(?:\/[a-z_]\w*)*)\s*(.*)$/
        .exec(lines[idx]!);
      if (!head) continue;
      const specifier = head[1]!;
      const firstLine = idx + 1;
      gleamSkipLines.add(idx + 1);
      let rest = head[2]!.trim();
      while (rest.startsWith(".{") && !rest.includes("}")
        && idx + 1 < lines.length) {
        idx++;
        gleamSkipLines.add(idx + 1);
        rest += ` ${lines[idx]!.trim()}`;
      }
      const leaf = specifier.split("/").pop()!;
      const names: { imported: string; local: string }[] = [];
      let moduleLocal = leaf;
      const brace = /^\.\{([^}]*)\}\s*(?:as\s+([a-z_]\w*))?$/.exec(rest);
      const alias = /^as\s+([a-z_]\w*)$/.exec(rest);
      if (brace) {
        if (brace[2]) moduleLocal = brace[2];
        for (const part of brace[1]!.split(",")) {
          const nm = /^\s*(?:type\s+)?([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/
            .exec(part);
          if (nm) names.push({ imported: nm[1]!, local: nm[2] ?? nm[1]! });
        }
      } else if (alias) {
        moduleLocal = alias[1]!;
      } else if (rest !== "") {
        continue;
      }
      names.unshift({ imported: leaf, local: moduleLocal });
      imports.push({
        file, line: firstLine, specifier, resolvedFile: null,
        external: true, names, reexport: false,
      });
    }
  } else if (rescript) {
    // ReScript 导入：open/open!/include Module.Path 与
    // module Alias = Module.Path（别名）登记导入边，
    // include 为再导出。无 bsconfig/rescript.json 源码
    // 目录映射不猜本地文件（external、resolvedFile
    // null）；open 登记模块末段（打开的名字不逐名猜），
    // 别名登记本地名。导入行记入 rescriptSkipLines 供
    // 引用扫描跳过；注释/字符串里的 open 已剥离不算。
    lines.forEach((line, idx) => {
      let m = /^\s*(open!?|include)\s+([A-Z]\w*(?:\.[A-Z]\w*)*)\s*$/.exec(line);
      if (m) {
        rescriptSkipLines.add(idx + 1);
        const leaf = m[2]!.split(".").pop()!;
        imports.push({
          file, line: idx + 1, specifier: m[2]!, resolvedFile: null,
          external: true, names: [{ imported: leaf, local: leaf }],
          reexport: m[1] === "include",
        });
        return;
      }
      m = /^\s*module\s+([A-Z]\w*)\s*=\s*([A-Z]\w*(?:\.[A-Z]\w*)*)\s*$/.exec(line);
      if (m) {
        rescriptSkipLines.add(idx + 1);
        const leaf = m[2]!.split(".").pop()!;
        imports.push({
          file, line: idx + 1, specifier: m[2]!, resolvedFile: null,
          external: true, names: [{ imported: leaf, local: m[1]! }],
          reexport: false,
        });
      }
    });
  } else if (purescript) {
    // PureScript 导入：import Mod [(names)] [as Alias] /
    // import Mod hiding (names) [as Alias]，清单可跨行。无
    // spago/包配置源码目录映射不猜本地文件，external、
    // resolvedFile 为 null。as 别名只登记别名（限定访问，
    // 清单名不冒充裸名）；无别名清单名登记本地名（构造器
    // 子名同登记，.. 不逐名）；无清单/hiding 登记模块末段。
    // 导出清单 module Mod 再导出的导入边 reexport 为真。
    // 用剥离文本扫，注释里的 import 不算。
    for (let idx = 0; idx < lines.length; idx++) {
      if (!/^\s*import\s/.test(lines[idx]!)) continue;
      let text = lines[idx]!;
      let depth = (text.match(/\(/g) ?? []).length - (text.match(/\)/g) ?? []).length;
      let end = idx;
      while (end + 1 < lines.length
        && (depth > 0 || /^\s+\(/.test(lines[end + 1]!))) {
        end++;
        text += ` ${lines[end]!.trim()}`;
        depth += (lines[end]!.match(/\(/g) ?? []).length - (lines[end]!.match(/\)/g) ?? []).length;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) purescriptImportLines.add(ln);
      const startLine = idx + 1;
      idx = end;
      const m = /^\s*import\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)\s*(hiding\s*)?(?:\((.*)\))?\s*(?:as\s+([A-Z][\w']*))?\s*$/.exec(text.trim());
      if (!m) continue;
      const specifier = m[1]!;
      const leaf = specifier.split(".").pop()!;
      const names: { imported: string; local: string }[] = [];
      if (m[4]) {
        names.push({ imported: leaf, local: m[4] });
      } else if (m[2] || m[3] === undefined) {
        names.push({ imported: leaf, local: leaf });
      } else {
        const items: string[] = [];
        let d = 0;
        let cur = "";
        for (const ch of m[3]) {
          if (ch === "(") d++;
          if (ch === ")") d--;
          if (ch === "," && d === 0) { items.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) items.push(cur);
        for (const rawItem of items) {
          const item = rawItem.trim().replace(/^class\s+/, "");
          const im = /^([A-Za-z_][\w']*)\s*(?:\((.*)\))?$/.exec(item);
          if (!im) continue;
          names.push({ imported: im[1]!, local: im[1]! });
          if (im[2] !== undefined && im[2].trim() !== "..") {
            for (const sub of im[2].split(",")) {
              const t = sub.trim();
              if (/^[A-Za-z_][\w']*$/.test(t)) names.push({ imported: t, local: t });
            }
          }
        }
      }
      imports.push({
        file, line: startLine, specifier,
        resolvedFile: null, external: true, names,
        reexport: purescriptReexportModules.has(specifier)
          || (m[4] !== undefined && purescriptReexportModules.has(m[4])),
      });
    }
  } else if (elm) {
    // Elm 导入：import Mod [as Alias] [exposing (names|..)]，
    // exposing 清单可跨行。无 elm.json 源码目录映射不猜
    // 本地文件，external、resolvedFile 为 null。限定段
    // （或 as 别名）与 exposing 名都登记本地名，exposing
    // (..) 不逐名登记，Msg(..) 只登记 Msg，运算符不登记。
    // 用剥离文本扫，注释里的 import 不算。
    for (let idx = 0; idx < lines.length; idx++) {
      if (!/^\s*import\s/.test(lines[idx]!)) continue;
      let text = lines[idx]!;
      let depth = (text.match(/\(/g) ?? []).length - (text.match(/\)/g) ?? []).length;
      let end = idx;
      while (end + 1 < lines.length
        && (depth > 0 || /^\s+exposing\b/.test(lines[end + 1]!))) {
        end++;
        text += ` ${lines[end]!.trim()}`;
        depth += (lines[end]!.match(/\(/g) ?? []).length - (lines[end]!.match(/\)/g) ?? []).length;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) elmImportLines.add(ln);
      const startLine = idx + 1;
      idx = end;
      const m = /^\s*import\s+([A-Z]\w*(?:\.[A-Z]\w*)*)(?:\s+as\s+([A-Z]\w*))?(?:\s+exposing\s*\((.*)\))?\s*$/.exec(text.trim());
      if (!m) continue;
      const specifier = m[1]!;
      const leaf = specifier.split(".").pop()!;
      const names: { imported: string; local: string }[] = [
        { imported: leaf, local: m[2] ?? leaf },
      ];
      if (m[3] !== undefined && m[3].trim() !== "..") {
        const items: string[] = [];
        let d = 0;
        let cur = "";
        for (const ch of m[3]) {
          if (ch === "(") d++;
          if (ch === ")") d--;
          if (ch === "," && d === 0) { items.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) items.push(cur);
        for (const rawItem of items) {
          const im = /^([A-Za-z_]\w*)\s*(?:\(.*\))?$/.exec(rawItem.trim());
          if (im && !names.some((n) => n.local === im[1]))
            names.push({ imported: im[1]!, local: im[1]! });
        }
      }
      imports.push({
        file, line: startLine, specifier,
        resolvedFile: null, external: true, names, reexport: false,
      });
    }
  } else if (fsharp) {
    // F# 导入：open Mod.Path / open type Mod.Type 登记
    // 导入边（本地名登记末段），无项目/程序集映射不猜
    // 本地文件，external、resolvedFile 为 null。脚本
    // #load "./Helper.fsx" 相对路径按本文件目录解析
    // 候选，#r "nuget: ..." 登记 external，names 为空；
    // specifier 从原文抽、关键词用剥离文本核对，注释/
    // 字符串里的 open/#load 不算。open 行记入
    // fsharpSkipLines 供引用扫描跳过。
    lines.forEach((line, idx) => {
      const m = /^\s*open\s+(?:type\s+)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*$/.exec(line);
      if (m) {
        fsharpSkipLines.add(idx + 1);
        const leaf = m[1]!.split(".").pop()!;
        imports.push({
          file, line: idx + 1, specifier: m[1]!,
          resolvedFile: null, external: true,
          names: [{ imported: leaf, local: leaf }], reexport: false,
        });
        return;
      }
      const hash = /^\s*#(load|r)\b/.exec(line);
      if (hash) {
        const raw = /^\s*#(load|r)\s+"([^"]+)"/.exec(rawLines[idx]!);
        if (!raw) return;
        fsharpSkipLines.add(idx + 1);
        if (raw[1] === "load" && (raw[2]!.startsWith("./") || raw[2]!.startsWith("../"))) {
          const r = resolveSpecifier(file, raw[2]!);
          imports.push({
            file, line: idx + 1, specifier: raw[2]!,
            resolvedFile: r.resolvedFile, external: r.external,
            names: [], reexport: false,
          });
        } else {
          imports.push({
            file, line: idx + 1, specifier: raw[2]!,
            resolvedFile: null, external: true,
            names: [], reexport: false,
          });
        }
      }
    });
  } else if (solidity) {
    // Solidity 导入：import "path"; / import * as Alias
    // from "path"; / import {A, B as C} from "path";
    // （清单可跨行）/ import "path" as Alias;（旧式）。
    // ./ 与 ../ 相对路径按本文件目录解析候选；裸路径
    // （@openzeppelin/...、hardhat/console.sol 一类）无
    // remapping/包映射不猜本地文件，external、resolvedFile
    // 为 null。specifier 从原文抽、import 关键词用剥离
    // 文本核对，注释/字符串里的 import 不算；导入行与
    // pragma 行记入 soliditySkipLines 供引用扫描跳过。
    for (let idx = 0; idx < lines.length; idx++) {
      if (/^\s*pragma\b/.test(lines[idx]!)) {
        soliditySkipLines.add(idx + 1);
        continue;
      }
      if (!/^\s*import\b/.test(lines[idx]!)) continue;
      let text = rawLines[idx]!;
      let end = idx;
      while (!text.includes(";") && end + 1 < lines.length) {
        end++;
        text += ` ${rawLines[end]!.trim()}`;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) soliditySkipLines.add(ln);
      const startLine = idx + 1;
      idx = end;
      const specM = /"([^"]+)"|'([^']+)'/.exec(text);
      if (!specM) continue;
      const specifier = (specM[1] ?? specM[2])!;
      const names: { imported: string; local: string }[] = [];
      const star = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(text);
      const oldAlias = /\bas\s+([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(text.trim());
      const brace = /\{([^}]*)\}/.exec(text);
      if (star) {
        const leaf = specifier.split("/").pop()!.replace(/\.sol$/, "");
        names.push({ imported: leaf, local: star[1]! });
      } else if (brace) {
        for (const part of brace[1]!.split(",")) {
          const nm = /^\s*([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/
            .exec(part);
          if (nm) names.push({ imported: nm[1]!, local: nm[2] ?? nm[1]! });
        }
      } else if (oldAlias) {
        const leaf = specifier.split("/").pop()!.replace(/\.sol$/, "");
        names.push({ imported: leaf, local: oldAlias[1]! });
      }
      const relative = specifier.startsWith("./") || specifier.startsWith("../");
      imports.push({
        file, line: startLine, specifier,
        resolvedFile: relative
          ? resolveSpecifier(file, specifier).resolvedFile : null,
        external: !relative, names, reexport: false,
      });
    }
  } else if (move) {
    // Move 导入：use addr::module; / use addr::module::{Self,
    // Foo, bar as baz}; / use addr::module::Foo as Bar;
    // （清单可跨行、嵌套花括号），public use 为再导出；
    // friend addr::module; 同登记导入边。无 Move.toml 包/
    // 地址映射不猜本地文件，external、resolvedFile 为
    // null；Self 登记模块末段，as _ 不登记本地名。
    // use fun helper as Widget.render; 是方法别名不是
    // 导入，只跳过不登记。导入行记入 moveSkipLines。
    const splitTop = (text: string): string[] => {
      const parts: string[] = [];
      let depth = 0;
      let cur = "";
      for (const ch of text) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
        else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      return parts;
    };
    const expandUse = (
      prefix: string, rest: string,
      names: { imported: string; local: string }[],
    ) => {
      const text = rest.trim();
      if (!text) return;
      const braceAt = text.indexOf("{");
      if (braceAt >= 0 && text.endsWith("}")) {
        const head = text.slice(0, braceAt).replace(/::$/, "").trim();
        const nextPrefix = [prefix, head].filter(Boolean).join("::");
        for (const item of splitTop(text.slice(braceAt + 1, -1))) {
          expandUse(nextPrefix, item, names);
        }
        return;
      }
      const alias = /^(.+?)\s+as\s+([A-Za-z_]\w*|_)$/.exec(text);
      const path = (alias ? alias[1]! : text).trim();
      const segs = [prefix, path].filter(Boolean).join("::")
        .split("::").filter(Boolean);
      const leaf = segs[segs.length - 1] ?? "";
      if (!/^[A-Za-z_]\w*$/.test(leaf)) return;
      const imported = leaf === "Self"
        ? (segs[segs.length - 2] ?? leaf) : leaf;
      const local = alias ? alias[2]! : imported;
      if (local !== "_") names.push({ imported, local });
    };
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*(public\s+)?(use|friend)\b/.exec(lines[idx]!);
      if (!head) continue;
      let text = lines[idx]!.trim();
      let end = idx;
      while (!text.includes(";") && end + 1 < lines.length) {
        end++;
        text += ` ${lines[end]!.trim()}`;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) moveSkipLines.add(ln);
      const startLine = idx + 1;
      idx = end;
      const body = text.replace(/^(?:public\s+)?(?:use|friend)\s+/, "")
        .replace(/;\s*$/, "").trim();
      if (head[2] === "use" && /^fun\b/.test(body)) continue;
      if (!/^[A-Za-z0-9_][\w:,{}\s]*$/.test(body)) continue;
      const names: { imported: string; local: string }[] = [];
      expandUse("", body, names);
      imports.push({
        file, line: startLine,
        specifier: body.replace(/\s*::\s*/g, "::")
          .replace(/\s*,\s*/g, ", ").replace(/\{\s+/g, "{")
          .replace(/,\s*\}/g, "}").replace(/\s+\}/g, "}")
          .replace(/\s+/g, " "),
        resolvedFile: null, external: true, names,
        reexport: !!head[1] && head[2] === "use",
      });
    }
  } else if (cairo || noir || fe) {
    // Cairo/Noir/Fe 导入：use core::array::ArrayTrait; /
    // use super::helper::{Self, assist as help};（清单可
    // 跨行、嵌套花括号），pub use 为再导出。无 Scarb 包/
    // 模块目录映射不猜本地文件（crate/super/core 与外部
    // 包同样 external、resolvedFile 为 null）；self 登记
    // 模块末段，* 与 as _ 不登记本地名。导入行记入
    // cairoSkipLines/noirSkipLines。Noir 同形（use
    // crate::helper::{assist as help}; / use dep::std;），
    // 无 Nargo 包/模块目录映射同样不猜本地文件。
    const splitTop = (text: string): string[] => {
      const parts: string[] = [];
      let depth = 0;
      let cur = "";
      for (const ch of text) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
        else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      return parts;
    };
    const expandUse = (
      prefix: string, rest: string,
      names: { imported: string; local: string }[],
    ) => {
      const text = rest.trim();
      if (!text) return;
      const braceAt = text.indexOf("{");
      if (braceAt >= 0 && text.endsWith("}")) {
        const head = text.slice(0, braceAt).replace(/::$/, "").trim();
        const nextPrefix = [prefix, head].filter(Boolean).join("::");
        for (const item of splitTop(text.slice(braceAt + 1, -1))) {
          expandUse(nextPrefix, item, names);
        }
        return;
      }
      const alias = /^(.+?)\s+as\s+([A-Za-z_]\w*|_)$/.exec(text);
      const path = (alias ? alias[1]! : text).trim();
      const segs = [prefix, path].filter(Boolean).join("::")
        .split("::").filter(Boolean);
      const leaf = segs[segs.length - 1] ?? "";
      if (!leaf || leaf === "*") return;
      const imported = leaf === "self"
        ? (segs[segs.length - 2] ?? leaf) : leaf;
      const local = alias ? alias[2]! : imported;
      if (local !== "_") names.push({ imported, local });
    };
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*(pub\s+)?use\b/.exec(lines[idx]!);
      if (!head) continue;
      let text = lines[idx]!.trim();
      let end = idx;
      while (!text.includes(";") && end + 1 < lines.length) {
        end++;
        text += ` ${lines[end]!.trim()}`;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) (fe ? feSkipLines : noir ? noirSkipLines : cairoSkipLines).add(ln);
      const startLine = idx + 1;
      idx = end;
      const body = text.replace(/^(?:pub\s+)?use\s+/, "")
        .replace(/;\s*$/, "").trim();
      if (!/^[A-Za-z_][\w:,{}\s*]*$/.test(body)) continue;
      const names: { imported: string; local: string }[] = [];
      expandUse("", body, names);
      imports.push({
        file, line: startLine,
        specifier: body.replace(/\s*::\s*/g, "::")
          .replace(/\s*,\s*/g, ", ").replace(/\{\s+/g, "{")
          .replace(/,\s*\}/g, "}").replace(/\s+\}/g, "}")
          .replace(/\s+/g, " "),
        resolvedFile: null, external: true, names,
        reexport: !!head[1],
      });
    }
  } else if (vyper) {
    // Vyper 导入：from . import helper [as h] /
    // from .helper import assist as help（清单可跨行
    // 括号）/ from vyper.interfaces import ERC20 /
    // import helper。相对导入按本文件目录解析候选
    // .vy 文件（from . import x 指同目录 x.vy，
    // from .helper import y 指同目录 helper.vy）；
    // 裸模块无包映射不猜本地文件（external、
    // resolvedFile 为 null）。导入行记入
    // vyperSkipLines，注释/字符串里的 import 不算
    // （剥离文本核对）。
    for (let idx = 0; idx < lines.length; idx++) {
      const head = /^\s*(from\s+([\w.]+)\s+import\b|import\s+([\w.]+))/.exec(lines[idx]!);
      if (!head) continue;
      let text = lines[idx]!.trim();
      let end = idx;
      const depth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      while (depth(text) > 0 && end + 1 < lines.length) {
        end++;
        text += ` ${lines[end]!.trim()}`;
      }
      for (let ln = idx + 1; ln <= end + 1; ln++) vyperSkipLines.add(ln);
      const startLine = idx + 1;
      idx = end;
      if (head[3] !== undefined) {
        const specifier = head[3];
        const alias = /\bas\s+([A-Za-z_]\w*)/.exec(text);
        imports.push({
          file, line: startLine, specifier,
          resolvedFile: null, external: true,
          names: [{ imported: specifier.split(".")[0]!,
            local: alias ? alias[1]! : specifier.split(".")[0]! }],
          reexport: false,
        });
        continue;
      }
      const specifier = head[2]!;
      const listText = text.replace(/^from\s+[\w.]+\s+import\s*/, "")
        .replace(/[()]/g, " ");
      const names: { imported: string; local: string }[] = [];
      for (const part of listText.split(",")) {
        const mm = /^\s*([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/
          .exec(part);
        if (mm) names.push({ imported: mm[1]!, local: mm[2] ?? mm[1]! });
      }
      let resolvedFile: string | null = null;
      if (specifier.startsWith(".")) {
        const dots = /^\.+/.exec(specifier)![0].length;
        const rest = specifier.slice(dots);
        const ups = "../".repeat(dots - 1);
        const modPath = rest
          ? `${ups}./${rest.replace(/\./g, "/")}.vy`
          : names.length === 1
            ? `${ups}./${names[0]!.imported}.vy` : null;
        if (modPath) {
          resolvedFile = resolveSpecifier(file, modPath).resolvedFile;
        }
      }
      imports.push({
        file, line: startLine, specifier, resolvedFile,
        external: !specifier.startsWith("."), names, reexport: false,
      });
    }
  } else if (sv) {
    // SystemVerilog 导入：import pkg::name, pkg2::*;（通配
    // 不登记本地名）/ export pkg::*;（再导出）登记导入边，
    // 无包映射不猜本地文件（external、resolvedFile 为
    // null）；`include "./defs.svh" 整文件导入，./ 与 ../
    // 相对路径按本文件目录解析候选，裸路径 external。
    // import 清单可跨行累积到 ;，注释/字符串里的不算；
    // 导入行记入 svSkipLines。DPI import "DPI-C" 不是包
    // 导入，不登记边、不跳行（函数定义照登记）。
    let pendingImport: { text: string; line: number } | null = null;
    lines.forEach((line, idx) => {
      const inc = /^\s*`include\b/.test(line);
      if (inc) {
        svSkipLines.add(idx + 1);
        const specM = /"([^"]+)"/.exec(rawLines[idx]!);
        if (!specM) return;
        const specifier = specM[1]!;
        const relative = specifier.startsWith("./")
          || specifier.startsWith("../");
        imports.push({
          file, line: idx + 1, specifier,
          resolvedFile: relative
            ? resolveSpecifier(file, specifier).resolvedFile : null,
          external: !relative, names: [], reexport: false,
        });
        return;
      }
      if (pendingImport) {
        pendingImport.text += ` ${line.trim()}`;
        svSkipLines.add(idx + 1);
      } else if (/^\s*(?:module|macromodule|interface|program|checker)\b[^;]*\bimport\b[^;]*::/.test(line)) {
        // 模块头 import pkg::*; 登记边但不跳行（同行
        // module 名/参数引用照计）。
        const seg = /\bimport\b([^;]*);/.exec(line)![1]!;
        const byPkg = new Map<string, { imported: string; local: string }[]>();
        for (const m of seg.matchAll(/([A-Za-z_]\w*)::(\*|[A-Za-z_]\w*)/g)) {
          const names = byPkg.get(m[1]!) ?? [];
          if (m[2] !== "*") names.push({ imported: m[2]!, local: m[2]! });
          byPkg.set(m[1]!, names);
        }
        for (const [pkg, names] of byPkg) {
          imports.push({
            file, line: idx + 1, specifier: pkg, resolvedFile: null,
            external: true, names, reexport: false,
          });
        }
        return;
      } else if (/^\s*(?:import|export)\b/.test(line)
        && /::/.test(line)) {
        pendingImport = { text: line.trim(), line: idx + 1 };
        svSkipLines.add(idx + 1);
      } else {
        return;
      }
      if (!pendingImport.text.includes(";")) return;
      const text = pendingImport.text.split(";")[0]!;
      const startLine = pendingImport.line;
      pendingImport = null;
      const reexport = /^export\b/.test(text);
      const byPkg = new Map<string, { imported: string; local: string }[]>();
      for (const m of text.matchAll(
        /([A-Za-z_]\w*)::(\*|[A-Za-z_]\w*)/g)) {
        const names = byPkg.get(m[1]!) ?? [];
        if (m[2] !== "*") names.push({ imported: m[2]!, local: m[2]! });
        byPkg.set(m[1]!, names);
      }
      for (const [pkg, names] of byPkg) {
        imports.push({
          file, line: startLine, specifier: pkg, resolvedFile: null,
          external: true, names, reexport,
        });
      }
    });
  } else if (vhdl) {
    // VHDL 导入：use lib.pkg.name / use lib.pkg.all
    // （可逗号多项、跨行累积到 ;）登记导入边，
    // specifier 记 lib.pkg，all 不登记本地名；context
    // lib.ctx; 引用同样登记。无库映射不猜本地文件
    // （external、resolvedFile 为 null）；library 子句
    // 只跳行不登记边。注释/字符串里的 use 不算；
    // use entity 配置规格不是导入，不跳行（实体名照计）。
    let pendingUse: { text: string; line: number } | null = null;
    lines.forEach((line, idx) => {
      if (pendingUse) {
        pendingUse.text += ` ${line.trim()}`;
        vhdlSkipLines.add(idx + 1);
      } else if (/^\s*library\b/i.test(line)) {
        vhdlSkipLines.add(idx + 1);
        return;
      } else if (/^\s*context\s+[A-Za-z_]\w*\s*\.\s*[A-Za-z_]\w*\s*;/i
        .test(line)) {
        vhdlSkipLines.add(idx + 1);
        const cm = /^\s*context\s+([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*;/i
          .exec(line)!;
        imports.push({
          file, line: idx + 1, specifier: `${cm[1]}.${cm[2]}`,
          resolvedFile: null, external: true,
          names: [{ imported: cm[2]!, local: cm[2]! }], reexport: false,
        });
        return;
      } else if (/^\s*use\b/i.test(line)
        && !/^\s*use\s+entity\b/i.test(line)) {
        pendingUse = { text: line.trim(), line: idx + 1 };
        vhdlSkipLines.add(idx + 1);
      } else {
        return;
      }
      if (!pendingUse.text.includes(";")) return;
      const text = pendingUse.text.split(";")[0]!
        .replace(/^\s*use\b/i, "");
      const startLine = pendingUse.line;
      pendingUse = null;
      const byPkg = new Map<string,
        { imported: string; local: string }[]>();
      for (const part of text.split(",")) {
        const segs = part.split(".").map((x) => x.trim())
          .filter((x) => /^[A-Za-z_]\w*$/.test(x));
        if (segs.length < 2) continue;
        const specifier = `${segs[0]}.${segs[1]}`;
        const names = byPkg.get(specifier) ?? [];
        const last = segs[segs.length - 1]!;
        if (segs.length >= 3 && last.toLowerCase() !== "all") {
          names.push({ imported: last, local: last });
        }
        byPkg.set(specifier, names);
      }
      for (const [specifier, names] of byPkg) {
        imports.push({
          file, line: startLine, specifier, resolvedFile: null,
          external: true, names, reexport: false,
        });
      }
    });
  } else if (ada) {
    // Ada 导入：with / limited with / private with
    // 单元名清单（可逗号多项、跨行累积到 ;）登记
    // 导入边，specifier 记全限定名、本地名登记末段；
    // use / use type / use all type 只跳行不登记边
    // （with 已登记）。无 GNAT 工程/源码目录映射不猜
    // 本地文件（external、resolvedFile 为 null）。
    // aspect 子句的 with Pre => ... 不是 context
    // clause（要求整行只由限定名与逗号组成）。
    // 注释/字符串里的 with 不算。
    let pendingWith: { text: string; line: number } | null = null;
    const dottedList = /^[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*(?:\s*,\s*[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)*\s*,?\s*;?\s*$/;
    lines.forEach((line, idx) => {
      if (pendingWith) {
        pendingWith.text += ` ${line.trim()}`;
        adaSkipLines.add(idx + 1);
      } else if (/^\s*use\s+(?:all\s+)?(?:type\s+)?[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*(?:\s*,\s*[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)*\s*;/i
        .test(line)) {
        adaSkipLines.add(idx + 1);
        return;
      } else if (/^\s*(?:limited\s+|private\s+)?with\b/i.test(line)) {
        const rest = line.replace(
          /^\s*(?:limited\s+|private\s+)?with\b/i, "").trim();
        if (!dottedList.test(rest)) return;
        pendingWith = { text: rest, line: idx + 1 };
        adaSkipLines.add(idx + 1);
      } else {
        return;
      }
      if (!pendingWith.text.includes(";")) return;
      const text = pendingWith.text.split(";")[0]!;
      const startLine = pendingWith.line;
      pendingWith = null;
      for (const part of text.split(",")) {
        const segs = part.split(".").map((x) => x.trim())
          .filter((x) => /^[A-Za-z_]\w*$/.test(x));
        if (!segs.length) continue;
        const specifier = segs.join(".");
        const last = segs[segs.length - 1]!;
        imports.push({
          file, line: startLine, specifier, resolvedFile: null,
          external: true,
          names: [{ imported: last, local: last }], reexport: false,
        });
      }
    });
  } else if (fortran) {
    // Fortran 导入：use [, intrinsic|non_intrinsic] ::
    // 模块名 [, only: 名单]（only 名单可 local => use-name
    // 改名、operator(...) 不登记本地名；无 only 整模块
    // 可见、不登记本地名），续行 & 累积。无 .mod/模块
    // 目录映射不猜本地文件（external、resolvedFile 为
    // null）。include 'file' 整文件包含，./ 与 ../ 相对
    // 路径按本文件目录解析候选、裸路径 external；
    // specifier 从原文抽、关键词用剥离文本核对，注释/
    // 字符串里的 use/include 不算；行号记入
    // fortranSkipLines。
    let pendingUse: { text: string; line: number } | null = null;
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (/^include\b/i.test(trimmed)) {
        fortranSkipLines.add(idx + 1);
        const specM = /['"]([^'"]+)['"]/.exec(rawLines[idx]!);
        if (!specM) return;
        const specifier = specM[1]!;
        const relative = specifier.startsWith("./")
          || specifier.startsWith("../");
        imports.push({
          file, line: idx + 1, specifier,
          resolvedFile: relative
            ? resolveSpecifier(file, specifier).resolvedFile : null,
          external: !relative, names: [], reexport: false,
        });
        return;
      }
      if (pendingUse) {
        pendingUse.text += ` ${trimmed.replace(/^&/, "")}`;
        fortranSkipLines.add(idx + 1);
      } else if (/^use\b/i.test(trimmed)) {
        pendingUse = { text: trimmed, line: idx + 1 };
        fortranSkipLines.add(idx + 1);
      } else {
        return;
      }
      if (pendingUse.text.trimEnd().endsWith("&")) return;
      const text = pendingUse.text.replace(/&/g, " ");
      const startLine = pendingUse.line;
      pendingUse = null;
      const m = /^use\s*(?:,\s*(?:non_)?intrinsic\s*)?(?:::)?\s*([A-Za-z_]\w*)\s*(?:,\s*only\s*:\s*(.+))?$/i
        .exec(text.trim());
      if (!m) return;
      const names: { imported: string; local: string }[] = [];
      if (m[2]) {
        for (const part of m[2].split(",")) {
          const item = part.trim();
          const rename = /^([A-Za-z_]\w*)\s*=>\s*([A-Za-z_]\w*)$/
            .exec(item);
          if (rename) {
            names.push({ imported: rename[2]!, local: rename[1]! });
          } else if (/^[A-Za-z_]\w*$/.test(item)) {
            names.push({ imported: item, local: item });
          }
        }
      }
      imports.push({
        file, line: startLine, specifier: m[1]!,
        resolvedFile: null, external: true, names, reexport: false,
      });
    });
  } else if (cobol) {
    // COBOL 导入：COPY copybook [IN|OF library]
    // [REPLACING ...] 整文件包含、无名字清单（被包含
    // 的数据项/段落直接可见，不登记本地名），语句可
    // 跨行到句点收尾。COPY "path" 带 ./ 与 ../ 相对
    // 路径按本文件目录解析候选；裸 copybook 名与库名
    // 无 copybook 搜索路径映射不猜本地文件（external、
    // resolvedFile 为 null）。specifier 从原文抽、
    // COPY 关键词用剥离文本核对，注释/字符串里的
    // COPY 不算；语句各行记入 cobolSkipLines。
    let pendingCopy: { text: string; raw: string; line: number } | null = null;
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (pendingCopy) {
        pendingCopy.text += ` ${trimmed}`;
        pendingCopy.raw += ` ${rawLines[idx]!.trim()}`;
        cobolSkipLines.add(idx + 1);
      } else if (/^copy\b/i.test(trimmed)) {
        pendingCopy = { text: trimmed, raw: rawLines[idx]!.trim(), line: idx + 1 };
        cobolSkipLines.add(idx + 1);
      } else {
        return;
      }
      if (!pendingCopy.text.includes(".")) return;
      const { text, raw, line: startLine } = pendingCopy;
      pendingCopy = null;
      const quoted = /^copy\s+['"]([^'"]+)['"]/i.exec(raw);
      const named = /^copy\s+([A-Za-z0-9][A-Za-z0-9-]*)/i.exec(text);
      const specifier = quoted?.[1] ?? named?.[1];
      if (!specifier || COBOL_KEYWORDS.has(specifier.toLowerCase())) return;
      const relative = specifier.startsWith("./")
        || specifier.startsWith("../");
      imports.push({
        file, line: startLine, specifier,
        resolvedFile: relative
          ? resolveSpecifier(file, specifier).resolvedFile : null,
        external: !relative, names: [], reexport: false,
      });
    });
  } else if (wgsl) {
    // WGSL 无 import/include 标准语法，不登记导入
    // 边；enable/requires/diagnostic 指令行不算
    // 引用（扩展名不猜本地文件）。
    lines.forEach((line, idx) => {
      if (/^\s*(?:enable|requires|diagnostic)\b/.test(line)) {
        wgslSkipLines.add(idx + 1);
      }
    });
  } else if (glsl || hlsl || metal || slang) {
    // GLSL/HLSL/Metal 导入：#include "path" / #include <path>
    // （GLSL 本身无标准 include，着色器工具链扩展，
    // 整文件包含、无名字清单）。引号路径按本文件
    // 目录解析候选（裸文件名同口径），尖括号无
    // 包含搜索路径映射不猜本地文件（external、
    // resolvedFile 为 null）。其余预处理行
    // （#version/#extension/#pragma 等）记入
    // glslSkipLines/hlslSkipLines/metalSkipLines
    // 不算引用；
    // #define 名在定义扫描登记 const。关键词用
    // 剥离文本核对，注释里的 #include 不算，
    // 路径从原文抽。
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("#")) return;
      (glsl ? glslSkipLines : metal ? metalSkipLines
        : slang ? slangSkipLines : hlslSkipLines).add(idx + 1);
      if (!/^#\s*include\b/.test(trimmed)) return;
      const specM = /"([^"]+)"|<([^>]+)>/.exec(rawLines[idx]!);
      if (!specM) return;
      const specifier = (specM[1] ?? specM[2])!;
      if (specM[2] !== undefined) {
        imports.push({
          file, line: idx + 1, specifier,
          resolvedFile: null, external: true,
          names: [], reexport: false,
        });
        return;
      }
      const rel = specifier.replace(/\\/g, "/");
      const relative = rel.startsWith("./") || rel.startsWith("../")
        ? rel : `./${rel}`;
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: resolveSpecifier(file, relative).resolvedFile,
        external: false, names: [], reexport: false,
      });
    });
  } else if (wat) {
    // WebAssembly 导入：(import "模块" "名" (func
    // $本地名 ...)) 与内联 (func $本地名 (import
    // "模块" "名") ...) 两种形态，memory/table/
    // global/tag 同口径；无宿主模块映射不猜本地
    // 文件（external、resolvedFile 为 null），
    // specifier 记 "模块.名"，无 $id 时本地名取
    // 导入名。模块/名字符串从原文抽，import 关键
    // 词用剥离文本同偏移核对，注释/字符串里的
    // 不算。(export "名" (func $x)) 导出清单预扫
    // 决定 exported，导出语句各行记入 watSkipLines
    // 不算引用。
    const lineAt = (pos: number) => source.slice(0, pos).split("\n").length;
    const pushImport = (pos: number, mod: string, nm: string,
      id: string | undefined) => {
      const local = id ? id.slice(1) : nm;
      imports.push({
        file, line: lineAt(pos), specifier: `${mod}.${nm}`,
        resolvedFile: null, external: true,
        names: [{ imported: nm, local }], reexport: false,
      });
    };
    for (const m of source.matchAll(
      /\(\s*import\s+"([^"]*)"\s+"([^"]*)"\s*\(\s*(?:func|memory|table|global|tag)\s+(\$[^\s()]+)?/g)) {
      if (!stripped.slice(m.index, m.index + 16).includes("import")) continue;
      pushImport(m.index, m[1]!, m[2]!, m[3]);
    }
    for (const m of source.matchAll(
      /\(\s*(?:func|memory|table|global|tag)\s+(\$[^\s()]+)?\s*\(\s*import\s+"([^"]*)"\s+"([^"]*)"\s*\)/g)) {
      if (!stripped.slice(m.index, m.index + 16).match(/func|memory|table|global|tag/)) continue;
      pushImport(m.index, m[2]!, m[3]!, m[1]);
    }
    for (const m of source.matchAll(
      /\(\s*export\s+"[^"]*"\s*\(\s*(?:func|memory|table|global|tag)\s+(\$[^\s()]+)/g)) {
      if (!stripped.slice(m.index, m.index + 16).includes("export")) continue;
      watExports.add(m[1]!.slice(1));
      let depth = 0;
      let end = m.index;
      for (let j = m.index; j < stripped.length; j++) {
        if (stripped[j] === "(") depth++;
        else if (stripped[j] === ")") { depth--; if (depth === 0) { end = j; break; } }
        end = j;
      }
      for (let ln = lineAt(m.index); ln <= lineAt(end); ln++) {
        watSkipLines.add(ln);
      }
    }
  } else if (asm) {
    // Assembly 导入：.include "file"（GAS）/ %include
    // "file"（NASM）整文件包含、无名字清单，相对
    // 路径按本文件目录解析候选（裸文件名同口径）；
    // extern/.extern 名字清单登记导入边（无链接器
    // 映射不猜本地文件，external、resolvedFile 为
    // null）。global/.globl/.global 导出清单预扫
    // （决定标签 exported），.type/.size 与段/对齐
    // 指令行记入 asmSkipLines 不算引用。关键词用
    // 剥离文本核对，注释/字符串里的不算，路径从
    // 原文抽。
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (/^(?:\.include|%include)\b/i.test(trimmed)) {
        asmSkipLines.add(idx + 1);
        const specM = /["']([^"']+)["']/.exec(rawLines[idx]!);
        if (!specM) return;
        const specifier = specM[1]!;
        const rel = specifier.replace(/\\/g, "/");
        const relative = rel.startsWith("./") || rel.startsWith("../")
          ? rel : `./${rel}`;
        imports.push({
          file, line: idx + 1, specifier,
          resolvedFile: resolveSpecifier(file, relative).resolvedFile,
          external: false, names: [], reexport: false,
        });
        return;
      }
      const extM = /^(?:extern|\.extern)\s+(.+)$/i.exec(trimmed);
      if (extM) {
        asmSkipLines.add(idx + 1);
        for (const part of extM[1]!.split(",")) {
          const nm = part.trim().split(/\s+/)[0]!;
          if (/^[A-Za-z_$][\w$]*$/.test(nm)
            && !ASM_KEYWORDS.has(nm.toLowerCase())) {
            imports.push({
              file, line: idx + 1, specifier: nm,
              resolvedFile: null, external: true,
              names: [{ imported: nm, local: nm }], reexport: false,
            });
          }
        }
        return;
      }
      const globM = /^(?:global|\.globl|\.global)\s+(.+)$/i.exec(trimmed);
      if (globM) {
        asmSkipLines.add(idx + 1);
        for (const part of globM[1]!.split(",")) {
          const nm = part.trim().split(/\s+/)[0]!;
          if (/^[A-Za-z_$][\w$]*$/.test(nm)) asmGlobals.add(nm);
        }
        return;
      }
      if (/^\.(?:type|size|section|text|data|bss|rodata|align|p2align|balign|org|code16|code32|code64|intel_syntax|att_syntax|file|ident|comm|lcomm)\b/i
        .test(trimmed)
        || /^(?:section|segment|bits|default|org|align)\b/i.test(trimmed)) {
        asmSkipLines.add(idx + 1);
      }
    });
  } else if (pascal) {
    // Pascal 导入：uses 单元清单（可跨行到 ;，项可
    // 带 in 'path' 指定文件，点分命名空间名登记末段
    // 本地名供限定引用）；无 in 路径时无单元搜索路径
    // 映射不猜本地文件（external、resolvedFile 为
    // null），in 路径按本文件目录解析候选。{$I file}
    // / {$INCLUDE file} 整文件包含同口径。uses 关键词
    // 用剥离文本核对，注释/字符串里的 uses 不算；
    // include 指令本身在注释形态里，从原文抽。语句
    // 各行记入 pascalSkipLines。
    let pendingUses: { text: string; raw: string; line: number } | null = null;
    lines.forEach((line, idx) => {
      const raw = rawLines[idx]!;
      const inc = /\{\$\s*(?:I|INCLUDE)\s+([^}\s]+)\s*\}/i.exec(raw)
        ?? /\(\*\$\s*(?:I|INCLUDE)\s+([^*)\s]+)\s*\*\)/i.exec(raw);
      if (inc && !pendingUses) {
        pascalSkipLines.add(idx + 1);
        const specifier = inc[1]!.replace(/^['"]|['"]$/g, "");
        const rel = specifier.replace(/\\/g, "/");
        const relative = rel.startsWith("./") || rel.startsWith("../")
          ? rel : `./${rel}`;
        imports.push({
          file, line: idx + 1, specifier,
          resolvedFile: resolveSpecifier(file, relative).resolvedFile,
          external: false, names: [], reexport: false,
        });
        return;
      }
      const trimmed = line.trim();
      if (pendingUses) {
        pendingUses.text += ` ${trimmed}`;
        pendingUses.raw += ` ${raw.trim()}`;
        pascalSkipLines.add(idx + 1);
      } else if (/^uses\b/i.test(trimmed)) {
        pendingUses = { text: trimmed, raw: raw.trim(), line: idx + 1 };
        pascalSkipLines.add(idx + 1);
      } else {
        return;
      }
      if (!pendingUses.text.includes(";")) return;
      const { raw: rawText, line: startLine } = pendingUses;
      pendingUses = null;
      const body = rawText.replace(/^uses\b/i, "").split(";")[0]!;
      for (const part of body.split(",")) {
        const item = part.trim();
        const m = /^([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)(?:\s+in\s+'([^']+)')?/i
          .exec(item);
        if (!m) continue;
        const segs = m[1]!.split(".").map((x) => x.trim());
        const last = segs[segs.length - 1]!;
        if (PASCAL_KEYWORDS.has(last.toLowerCase())) continue;
        const path = m[2];
        if (path) {
          const rel = path.replace(/\\/g, "/");
          const relative = rel.startsWith("./") || rel.startsWith("../")
            ? rel : `./${rel}`;
          imports.push({
            file, line: startLine, specifier: path,
            resolvedFile: resolveSpecifier(file, relative).resolvedFile,
            external: false,
            names: [{ imported: last, local: last }], reexport: false,
          });
        } else {
          imports.push({
            file, line: startLine, specifier: segs.join("."),
            resolvedFile: null, external: true,
            names: [{ imported: last, local: last }], reexport: false,
          });
        }
      }
    });
  } else if (modelica) {
    // Modelica 导入：import A.B.C; / import alias =
    // A.B.C; / import A.B.*;（通配不登记本地名）。
    // 无包目录映射不猜本地文件，external、
    // resolvedFile 为 null，本地名登记别名或末段。
    // within A.B; 包归属行记入 modelicaSkipLines
    // 不算引用。用剥离文本扫，注释/字符串里的
    // import 不算。
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (/^within\b/.test(trimmed)) {
        modelicaSkipLines.add(idx + 1);
        return;
      }
      const m = /^import\s+(?:([A-Za-z_]\w*)\s*=\s*)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\.\*)?)\s*;/
        .exec(trimmed);
      if (!m) return;
      modelicaSkipLines.add(idx + 1);
      const specifier = m[2]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: null, external: true,
        names: leaf === "*" ? []
          : [{ imported: leaf, local: m[1] ?? leaf }],
        reexport: false,
      });
    });
  } else if (openscad) {
    // OpenSCAD 导入：include <path>; 与 use <path>;
    // 整文件导入、无名字清单（被导入文件的顶层
    // 定义直接可见，不登记本地名）。不猜搜索路径
    // 映射本地文件，external、resolvedFile 为
    // null，specifier 为 <> 内路径原文。关键词
    // 位置用剥离文本核对（注释/字符串里的
    // include/use 不算），路径从原文同列抽（剥离
    // 保长对齐，路径含 // 时剥离文本会误剥）；
    // 导入行记入 openscadSkipLines 不算引用。
    lines.forEach((line, idx) => {
      for (const km of line.matchAll(/\b(include|use)\s*</g)) {
        const at = km.index!;
        if (!rawLines[idx]!.startsWith(km[1]!, at)) continue;
        const specM = /^(?:include|use)\s*<([^>]*)>\s*;/
          .exec(rawLines[idx]!.slice(at));
        if (!specM) continue;
        openscadSkipLines.add(idx + 1);
        imports.push({
          file, line: idx + 1, specifier: specM[1]!.trim(),
          resolvedFile: null, external: true,
          names: [], reexport: false,
        });
      }
    });
  } else if (clarity) {
    // Clarity 导入：(use-trait alias .contract.trait)
    // / (impl-trait .contract.trait)，来源也可为
    // 'SP....contract.trait 全 principal。不猜
    // Clarinet/合约地址映射本地文件，external、
    // resolvedFile 为 null，specifier 记来源原文，
    // use-trait 别名登记本地名、impl-trait 登记
    // trait 名；导入行由 importLines 跳过引用。
    lines.forEach((line, idx) => {
      const m = /^\s*\((use-trait|impl-trait)\s+(?:([A-Za-z_][\w-]*[?!]?)\s+)?'?([.\w-]+)/.exec(line);
      if (!m) return;
      const specifier = m[3]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: null, external: true,
        names: [{ imported: leaf, local: m[2] ?? leaf }],
        reexport: false,
      });
    });
  } else if (cadence) {
    // Cadence 导入：import Name[, Name2] from
    // 0x地址 / import Name from "path"。不猜地址/
    // 路径映射本地文件，external、resolvedFile
    // 为 null，specifier 记地址或路径原文，名字
    // 登记本地名。关键词与名字用剥离文本核对
    // （注释/字符串里的 import 不算），路径从
    // 原文同行抽；导入行由 importLines 跳过引用。
    lines.forEach((line, idx) => {
      const m = /^\s*import\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+from\s+(0x[0-9a-fA-F]+)?/
        .exec(line);
      if (!m) return;
      let specifier = m[2];
      if (!specifier) {
        const sm = /"([^"]+)"/.exec(rawLines[idx]!);
        if (!sm) return;
        specifier = sm[1]!;
      }
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: null, external: true,
        names: m[1]!.split(",").map((x) => x.trim())
          .filter(Boolean)
          .map((n) => ({ imported: n, local: n })),
        reexport: false,
      });
    });
  } else if (tact) {
    // Tact 导入：import "./helper.tact"; 整文件导入、无
    // 名字清单（被导入文件的顶层定义直接可见，不登记
    // 本地名）。./ 与 ../ 相对路径按本文件目录解析候选；
    // @stdlib/... 一类裸路径无包映射不猜本地文件，
    // external、resolvedFile 为 null。specifier 从原文
    // 抽、import 关键词用剥离文本核对，注释/字符串里的
    // import 不算；导入行记入 tactSkipLines。
    lines.forEach((line, idx) => {
      if (!/^\s*import\b/.test(line)) return;
      tactSkipLines.add(idx + 1);
      const specM = /"([^"]+)"/.exec(rawLines[idx]!);
      if (!specM) return;
      const specifier = specM[1]!;
      const relative = specifier.startsWith("./")
        || specifier.startsWith("../");
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: relative
          ? resolveSpecifier(file, specifier).resolvedFile : null,
        external: !relative, names: [], reexport: false,
      });
    });
  } else if (huff) {
    // Huff 导入：#include "./helper.huff" 整文件导入、无
    // 名字清单（被导入文件的宏/常量直接可见，不登记
    // 本地名）。./ 与 ../ 相对路径按本文件目录解析候选；
    // 裸路径与 @scope/... 一类 remapping 路径无映射不猜
    // 本地文件，external、resolvedFile 为 null。specifier
    // 从原文抽、#include 关键词用剥离文本核对，注释/
    // 字符串里的 include 不算；导入行记入 huffSkipLines。
    lines.forEach((line, idx) => {
      if (!/^\s*#include\b/.test(line)) return;
      huffSkipLines.add(idx + 1);
      const specM = /"([^"]+)"/.exec(rawLines[idx]!);
      if (!specM) return;
      const specifier = specM[1]!;
      const relative = specifier.startsWith("./")
        || specifier.startsWith("../");
      imports.push({
        file, line: idx + 1, specifier,
        resolvedFile: relative
          ? resolveSpecifier(file, specifier).resolvedFile : null,
        external: !relative, names: [], reexport: false,
      });
    });
  } else if (kotlin) {
    // Kotlin 导入：import a.b.C [as Alias] / import a.b.*（通配不登记
    // 本地名）。无源码根不猜本地文件，external、resolvedFile null。
    // 用剥离文本扫，注释里的 import 不算。
    lines.forEach((line, idx) => {
      const m = /^\s*import\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\.\*)?)(?:\s+as\s+([A-Za-z_]\w*))?\s*;?\s*$/.exec(line);
      if (!m) return;
      const specifier = m[1]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier, resolvedFile: null, external: true,
        names: leaf === "*" ? [] : [{ imported: leaf, local: m[2] ?? leaf }],
        reexport: false,
      });
    });
  } else if (java) {
    // Java 导入：import [static] a.b.C; / import a.b.*; / import static
    // a.b.C.member; 无源码根不猜本地文件，external、resolvedFile null；
    // * 不登记本地名，static 末段为成员名。
    rawLines.forEach((line, idx) => {
      const m = /^\s*import\s+(static\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\.\*)?)\s*;/.exec(line);
      if (!m) return;
      const specifier = m[2]!;
      const leaf = specifier.split(".").pop()!;
      imports.push({
        file, line: idx + 1, specifier, resolvedFile: null, external: true,
        names: leaf === "*" ? [] : [{ imported: leaf, local: leaf }],
        reexport: false,
      });
    });
  } else if (rust || sway) {
    // Rust/Sway use：use a::b::{c, d as e, self, *}; 可跨行、嵌套花括号；
    // pub use 为再导出（pub(crate) 等受限可见不算）。无 Cargo/mod 树
    // 不猜本地文件：crate/self/super 与外部 crate 同样 external、
    // resolvedFile 为 null，只登记路径与本地名；* 与 as _ 不登记本地名。
    const splitTop = (text: string): string[] => {
      const parts: string[] = [];
      let depth = 0;
      let cur = "";
      for (const ch of text) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
        else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      return parts;
    };
    const expandUse = (prefix: string, rest: string, names: { imported: string; local: string }[]) => {
      const text = rest.trim();
      if (!text) return;
      const braceAt = text.indexOf("{");
      if (braceAt >= 0 && text.endsWith("}")) {
        const head = text.slice(0, braceAt).replace(/::$/, "").trim();
        const nextPrefix = [prefix, head].filter(Boolean).join("::");
        for (const item of splitTop(text.slice(braceAt + 1, -1))) {
          expandUse(nextPrefix, item, names);
        }
        return;
      }
      const alias = /^(.+?)\s+as\s+((?:r#)?[A-Za-z_]\w*|_)$/.exec(text);
      const path = (alias ? alias[1]! : text).trim();
      const segs = [prefix, path].filter(Boolean).join("::").split("::").filter(Boolean);
      const leaf = segs[segs.length - 1] ?? "";
      if (!leaf || leaf === "*") return;
      const imported = (leaf === "self" ? (segs[segs.length - 2] ?? leaf) : leaf).replace(/^r#/, "");
      const local = alias ? alias[2]!.replace(/^r#/, "") : imported;
      if (local !== "_") names.push({ imported, local });
    };
    const useRe = /(^|\n)([ \t]*)(pub(?:\s*\([^)]*\))?\s+)?use\s+([^;]+);/g;
    let um: RegExpExecArray | null;
    while ((um = useRe.exec(stripped)) !== null) {
      const names: { imported: string; local: string }[] = [];
      expandUse("", um[4]!, names);
      imports.push({
        file,
        line: stripped.slice(0, um.index + um[1]!.length).split("\n").length,
        specifier: um[4]!.trim().replace(/\s*::\s*/g, "::").replace(/\s*,\s*/g, ", ")
          .replace(/\{\s+/g, "{").replace(/\s+\}/g, "}").replace(/\s+/g, " "),
        resolvedFile: null, external: true, names,
        reexport: !!um[3] && !um[3].includes("("),
      });
    }
    if (sway) {
      // Sway mod helper; 声明子模块：无 Forc.toml
      // 模块树映射不猜本地文件，external、
      // resolvedFile 为 null，名字登记本地名；
      // 导入行由 importLines 跳过引用。
      lines.forEach((line, idx) => {
        const m = /^\s*(pub\s+)?mod\s+([A-Za-z_]\w*)\s*;/.exec(line);
        if (!m) return;
        imports.push({
          file, line: idx + 1, specifier: m[2]!,
          resolvedFile: null, external: true,
          names: [{ imported: m[2]!, local: m[2]! }],
          reexport: !!m[1],
        });
      });
    }
  } else if (go) {
    // Go 导入：单条 import [别名|.|_] "路径" 与 import ( ... ) 分组块。
    // 包名取路径末段（末段为 vN 版本号时取前一段）；别名覆盖本地名；
    // . 与 _ 不登记本地名。无 go.mod 模块名，本地包也不猜目录。
    const entryRe = /^\s*(?:([A-Za-z_]\w*|\.|_)\s+)?["`]([^"`]+)["`]\s*(?:\/\/.*)?$/;
    let inBlock = false;
    const pushGoImport = (lineNo: number, alias: string | undefined, specifier: string) => {
      const segs = specifier.split("/").filter(Boolean);
      let pkg = segs[segs.length - 1] ?? specifier;
      if (/^v\d+$/.test(pkg) && segs.length >= 2) pkg = segs[segs.length - 2]!;
      const names = alias === "." || alias === "_"
        ? []
        : [{ imported: pkg, local: alias ?? pkg }];
      imports.push({
        file, line: lineNo, specifier, resolvedFile: null, external: true,
        names, reexport: false,
      });
    };
    rawLines.forEach((line, idx) => {
      if (inBlock) {
        if (/^\s*\)/.test(line)) { inBlock = false; return; }
        const m = entryRe.exec(line);
        if (m) pushGoImport(idx + 1, m[1], m[2]!);
        return;
      }
      if (/^\s*import\s*\(\s*(?:\/\/.*)?$/.test(line)) { inBlock = true; return; }
      const m = /^\s*import\s+(?:([A-Za-z_]\w*|\.|_)\s+)?["`]([^"`]+)["`]/.exec(line);
      if (m) pushGoImport(idx + 1, m[1], m[2]!);
    });
  } else if (!python && !clang) {
    const importRe = /^\s*import\s+(.+?)\s+from\s+["']([^"']+)["']/;
    const sideRe = /^\s*import\s+["']([^"']+)["']/;
    const reexportRe = /^\s*export\s+(\{[^}]*\}|\*)\s+from\s+["']([^"']+)["']/;
    rawLines.forEach((line, idx) => {
      let m = importRe.exec(line);
      if (m) {
        const r = resolveSpecifier(file, m[2]!, aliases);
        imports.push({ file, line: idx + 1, specifier: m[2]!, ...r, names: parseImportNames(m[1]!), reexport: false });
        return;
      }
      m = reexportRe.exec(line);
      if (m) {
        const r = resolveSpecifier(file, m[2]!, aliases);
        imports.push({ file, line: idx + 1, specifier: m[2]!, ...r, names: parseImportNames(m[1]!), reexport: true });
        return;
      }
      m = sideRe.exec(line);
      if (m) {
        const r = resolveSpecifier(file, m[1]!, aliases);
        imports.push({ file, line: idx + 1, specifier: m[1]!, ...r, names: [], reexport: false });
      }
    });
  } else if (python) {
    const fromRe = /^\s*from\s+([\w.]+)\s+import\s+(.+)$/;
    const importRe = /^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?/;
    rawLines.forEach((line, idx) => {
      let m = fromRe.exec(line);
      if (m) {
        const names = m[2]!.replace(/[()]/g, "").split(",").map((p) => p.trim()).filter(Boolean)
          .map((p) => {
            const mm = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(p);
            return mm ? { imported: mm[1]!, local: mm[2] ?? mm[1]! } : null;
          }).filter((x): x is { imported: string; local: string } => x !== null);
        imports.push({
          file, line: idx + 1, specifier: m[1]!,
          resolvedFile: m[1]!.startsWith(".") ? resolveSpecifier(file, m[1]!.replace(/\./g, "/")).resolvedFile : null,
          external: !m[1]!.startsWith("."), names, reexport: false,
        });
        return;
      }
      m = importRe.exec(line);
      if (m) {
        imports.push({
          file, line: idx + 1, specifier: m[1]!, resolvedFile: null, external: true,
          names: [{ imported: m[1]!, local: m[2] ?? m[1]!.split(".")[0]! }], reexport: false,
        });
      }
    });
  }

  if (slang) {
    // Slang 模块：import Name; / import a.b; 登记
    // 导入边（无模块搜索路径映射不猜本地文件，
    // external）；module Name; 声明行不算引用。
    // #include 已在上方分支登记。
    lines.forEach((line, idx) => {
      const im = /^\s*import\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*;/.exec(line);
      if (im) {
        slangSkipLines.add(idx + 1);
        imports.push({
          file, line: idx + 1, specifier: im[1]!,
          resolvedFile: null, external: true,
          names: [], reexport: false,
        });
      } else if (/^\s*module\s+[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*;/.test(line)) {
        slangSkipLines.add(idx + 1);
      }
    });
  }

  if (!python && !go && !rust && !java && !kotlin && !csharp && !php && !ruby && !swift && !scala && !dart && !lua && !elixir && !erlang && !haskell && !clojure && !ocaml && !rlang && !julia && !clang && !groovy && !zig && !nim && !crystal && !dlang && !vlang && !odin && !haxe && !purescript && !elm && !fsharp && !solidity && !move && !cairo && !glsl && !hlsl && !metal && !wgsl && !slang && !modelica && !openscad && !cadence && !sway && !clarity && !racket && !scheme && !commonLisp && !emacsLisp && !fennel && !janet && !hy) {
    // 动态边 import("...")/require("...")（第 158 批）：specifier 从原文抽，
    // 关键词位置用剥离文本核对（注释/字符串里的 import( 不算）；模板插值
    // import(`./x/${y}`) 不是字面量，跳过不猜。一行多处逐个登记。
    const dynRe = /\b(import|require)\s*\(\s*(["'`])([^"'`$]+)\2\s*\)/g;
    rawLines.forEach((raw, idx) => {
      let m: RegExpExecArray | null;
      dynRe.lastIndex = 0;
      while ((m = dynRe.exec(raw)) !== null) {
        if (!lines[idx]!.startsWith(m[1]!, m.index)) continue;
        const before = raw.slice(0, m.index);
        if (before.trimEnd().endsWith(".")) continue; // obj.import()/obj.require() 非模块加载
        // const { a, b: c } = await import(...) / const x = require(...) 抽本地名。
        const names: { imported: string; local: string }[] = [];
        const destructure = /\{\s*([^}]*)\}\s*=\s*(?:await\s*)?$/.exec(before);
        const assign = /([A-Za-z_$][\w$]*)\s*=\s*(?:await\s*)?$/.exec(before);
        if (destructure) {
          for (const part of destructure[1]!.split(",")) {
            const mm = /^\s*([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
            if (mm) names.push({ imported: mm[1]!, local: mm[2] ?? mm[1]! });
          }
        } else if (assign) {
          names.push({ imported: "default", local: assign[1]! });
        }
        const r = resolveSpecifier(file, m[3]!, aliases);
        imports.push({
          file, line: idx + 1, specifier: m[3]!, ...r, names, reexport: false, dynamic: true,
        });
      }
    });
    imports.sort((a, b) => a.line - b.line);
  }
  const defs: SymbolDef[] = [];
  const defLineNames = new Map<number, string>();
  // Erlang 导出清单预扫：-export([f/1]) / -compile(export_all) /
  // -export_type([t/0])，决定函数与类型定义的 exported 标记。
  const erlangExports = new Set<string>();
  const erlangExportTypes = new Set<string>();
  let erlangExportAll = false;
  const erlangSeenFn = new Set<string>();
  if (erlang) {
    for (const line of lines) {
      if (/^\s*-compile\(\s*export_all\s*\)/.test(line)) erlangExportAll = true;
      const exp = /^\s*-export\(\s*\[([^\]]*)\]\s*\)/.exec(line);
      if (exp) {
        for (const item of exp[1]!.split(",")) {
          const fn = /^\s*([a-z][\w@]*)\s*\/\s*\d+\s*$/.exec(item);
          if (fn) erlangExports.add(fn[1]!);
        }
      }
      const expT = /^\s*-export_type\(\s*\[([^\]]*)\]\s*\)/.exec(line);
      if (expT) {
        for (const item of expT[1]!.split(",")) {
          const fn = /^\s*([a-z][\w@]*)\s*\/\s*\d+\s*$/.exec(item);
          if (fn) erlangExportTypes.add(fn[1]!);
        }
      }
    }
  }
  // Haskell 定义扫描状态：class 块内签名按方法登记，instance/
  // data 块内缩进行不登记；同名多方程只登记首个。
  const haskellSeen = new Set<string>();
  // Clojure 定义扫描状态：defprotocol 块内签名按方法登记，
  // defmulti/defmethod 同名只登记首个。
  const clojureSeen = new Set<string>();
  const rSeen = new Set<string>();
  const perlSeen = new Set<string>();
  let perlConstBlock = false;
  // Shell 定义扫描状态：花括号深度区分顶层赋值与函数体
  // 内赋值（${var} 与 {a,b} 花括号会扰动深度，近似口径
  // 明示）；同名只登记首个。
  const shellSeen = new Set<string>();
  let shellDepth = 0;
  // PowerShell 定义扫描状态：花括号上下文栈区分顶层/
  // class/enum/函数体（Allman 式 { 在下一行用 pending
  // 衔接）；名字大小写不敏感，同名只登记首个。
  const psSeen = new Set<string>();
  let psDepth = 0;
  const psStack: { kind: "class" | "enum" | "function" | "block"; name: string | null; depth: number }[] = [];
  let psPending: { kind: "class" | "enum" | "function"; name: string | null } | null = null;
  // Julia 定义扫描状态：块栈追踪 module/struct/function 等
  // 上下文（module 内缩进定义照登记，函数体内局部不登记），
  // 同名多方法只登记首个。
  const groovySeen = new Set<string>();
  const groovyClassNames = new Set<string>();
  // Zig 定义扫描状态：花括号上下文栈区分容器（struct/enum/
  // union/opaque 字面量）与函数体/普通块，顶层与容器内才
  // 登记定义；同名只登记首个。
  const zigSeen = new Set<string>();
  // Nim 定义扫描状态：type/const/var/let 段（段条目缩进
  // 首行定 entryIndent，更深行是字段/枚举值/段内体不
  // 登记）；同名同 kind 只登记首个（重载不逐个登记）。
  const nimSeen = new Set<string>();
  let nimSection: { kind: string; entryIndent: number | null } | null = null;
  // Crystal 定义扫描状态：enum/lib 块缩进（枚举成员带值
  // 不冒充常量、lib 内 fun/type/union 才登记）；同名同
  // kind 只登记首个（重载不逐个登记）。
  const crystalSeen = new Set<string>();
  let crystalEnumIndent: number | null = null;
  let crystalLibIndent: number | null = null;
  // D 定义扫描状态：花括号上下文栈区分类型/枚举/函数体/
  // 普通块（version/static if/保护块），Allman 式 { 在
  // 下一行用 pending 衔接；可见性段标签改当前上下文
  // access；同名同 kind 只登记首个（重载不逐个登记）。
  const dSeen = new Set<string>();
  let dDepth = 0;
  const dStack: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
    depth: number;
    access: string;
  }[] = [];
  let dPending: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
    access: string;
  } | null = null;
  let dModuleAccess = "public";
  // V 定义扫描状态：花括号上下文栈区分类型/枚举/函数体/
  // 普通块（$if 块内定义照登记），{ 在下一行用 pending
  // 衔接；const/__global 括号块条目逐个登记；同名同
  // kind 只登记首个。
  const vSeen = new Set<string>();
  let vDepth = 0;
  const vStack: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let vPending: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
  } | null = null;
  let vParenBlock: { kind: "const" | "global"; exported: boolean } | null = null;
  // Odin 定义扫描状态：花括号上下文栈区分类型/枚举/
  // 函数体/普通块（when/foreign 块内定义照登记、条件
  // 不求值），{ 在下一行用 pending 衔接；@(private)
  // 属性行作用于下一声明；同名同 kind 只登记首个。
  const odinSeen = new Set<string>();
  let odinDepth = 0;
  const odinStack: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let odinPending: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
  } | null = null;
  let odinPrivate = false;
  // Haxe 定义扫描状态：花括号上下文栈区分类型/枚举/
  // 函数体/普通块（#if 块内定义照登记、条件不求值），
  // { 在下一行用 pending 衔接；同名同 kind 只登记首个。
  const haxeSeen = new Set<string>();
  let haxeDepth = 0;
  const haxeStack: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let haxePending: {
    kind: "type" | "enum" | "function" | "block";
    name: string | null;
  } | null = null;
  // Gleam 定义扫描状态：花括号上下文栈区分自定义类型/
  // 函数体/普通块（顶层声明才登记，类型构造器与字段
  // 标签不冒充定义），{ 在下一行用 pending 衔接；
  // 同名同 kind 只登记首个。
  const gleamSeen = new Set<string>();
  let gleamDepth = 0;
  const gleamStack: {
    kind: "type" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let gleamPending: {
    kind: "type" | "function" | "block";
    name: string | null;
  } | null = null;
  // ReScript 定义扫描状态：花括号上下文栈区分 module/
  // 类型/函数体/普通块（顶层与 module 内声明登记，
  // 构造器/字段标签/局部变量/参数不冒充定义），
  // { 在下一行用 pending 衔接；同名同 kind 只登记首个。
  const rescriptSeen = new Set<string>();
  let rescriptDepth = 0;
  const rescriptStack: {
    kind: "module" | "type" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let rescriptPending: {
    kind: "module" | "type" | "function" | "block";
    name: string | null;
  } | null = null;
  let rescriptLastDecl: "type" | "value" | null = null;
  let zigDepth = 0;
  const zigStack: { kind: "container" | "function" | "block"; depth: number }[] = [];
  const juliaSeen = new Set<string>();
  const juliaStack: string[] = [];
  // C 定义扫描状态：花括号深度区分顶层声明与函数体/类型体/
  // 初始化体，顶层多行声明累积到 ; 或 { 再解析；同名原型与
  // 定义只登记首个。
  const cSeen = new Set<string>();
  let cDepth = 0;
  // C++ 作用域栈：namespace/class 内成员照登记（C 只有顶层
  // 一层，栈深至多 1）；depth 为打开该作用域后的花括号深度。
  type CScope = {
    body: "function" | "type" | "init" | "namespace" | "class";
    name: string | null;
    access: "public" | "private" | "protected";
    anon: boolean;
    depth: number;
    enum: boolean;
    pendingTypedef: SymbolKind | null;
    varExported: boolean;
  };
  const cStack: CScope[] = [];
  let cPending: { text: string; line: number; lines: number[] } | null = null;
  let clojureProtocolDepth: number | null = null;
  let haskellContext: "class" | "instance" | "data" | null = null;
  let haskellClassName: string | null = null;
  // PureScript 定义扫描状态：class 块内签名按 method 登记，
  // instance/data 块内缩进行不登记；同名同 kind 只登记首个。
  const purescriptSeen = new Set<string>();
  let purescriptContext: "class" | "instance" | "data" | null = null;
  let purescriptClassName: string | null = null;
  // Elm 定义扫描状态：type 块内续行构造器不登记；
  // 同名同 kind 只登记首个。
  const elmSeen = new Set<string>();
  const elmAnnotationLines = new Set<number>();
  let elmContext: "type" | null = null;
  // F# 定义扫描状态：缩进上下文栈区分 module/type/
  // 函数体（成员与模块内 let 照登记，函数体内局部
  // let 与类型内 let/val 字段不登记）；同名同 kind
  // 只登记首个（重载不逐个登记）。
  const fsharpSeen = new Set<string>();
  const fsharpStack: { kind: "module" | "type" | "function"; indent: number }[] = [];
  let fsharpPendingType: { name: string; line: number } | null = null;
  // Solidity 定义扫描状态：花括号上下文栈区分合约/类型/
  // 枚举/函数体（顶层与合约内声明登记，结构体字段/枚举
  // 成员/局部变量不冒充定义）；同名同 kind 只登记首个
  // （重载不逐个登记）。
  const soliditySeen = new Set<string>();
  let solidityDepth = 0;
  const solidityStack: {
    kind: "contract" | "type" | "enum" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let solidityPending: {
    kind: "contract" | "type" | "enum" | "function" | "block";
    name: string | null;
  } | null = null;
  let solidityPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let solidityAssemblyUntil = -1;
  // Move 定义扫描状态：花括号上下文栈区分 module/script/
  // 类型/枚举/函数体/spec（模块内声明登记，字段/枚举
  // 变体/局部变量不冒充定义，spec 块内不登记定义、
  // 标识符不算引用）；module addr::name; 分号形态
  // module 上下文 depth 为 0 覆盖余下文件。同名同
  // kind 只登记首个。
  const moveSeen = new Set<string>();
  let moveDepth = 0;
  const moveStack: {
    kind: "module" | "script" | "type" | "enum" | "function" | "spec" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let movePending: {
    kind: "module" | "script" | "type" | "enum" | "function" | "spec" | "block";
    name: string | null;
  } | null = null;
  let movePendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let moveSpecUntil = -1;
  // Cairo 定义扫描状态：花括号上下文栈区分 module/
  // 类型/枚举/trait/impl/函数体（模块内声明登记，
  // trait/impl 内 fn 按 method，字段/枚举变体/局部
  // 变量不冒充定义）；同名同 kind 只登记首个。
  const cairoSeen = new Set<string>();
  let cairoDepth = 0;
  const cairoStack: {
    kind: "module" | "type" | "enum" | "trait" | "impl" | "function" | "block";
    name: string | null;
    depth: number;
    exported: boolean;
  }[] = [];
  let cairoPending: {
    kind: "module" | "type" | "enum" | "trait" | "impl" | "function" | "block";
    name: string | null;
    exported: boolean;
  } | null = null;
  let cairoPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  // Tact 定义扫描状态：花括号上下文栈区分 contract/
  // trait/类型/函数体（顶层声明全导出，contract/trait
  // 内 get/receive/external/bounced/init 按 method
  // 导出、普通 fun 不导出，字段/存储变量/局部变量/
  // 参数不冒充定义）；同名同 kind 按所属 contract/
  // trait 区分、只登记首个。
  const tactSeen = new Set<string>();
  let tactDepth = 0;
  const tactStack: {
    kind: "contract" | "trait" | "type" | "function" | "block";
    name: string | null;
    depth: number;
  }[] = [];
  let tactPending: {
    kind: "contract" | "trait" | "type" | "function" | "block";
    name: string | null;
  } | null = null;
  let tactPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  // Noir/Fe 定义扫描状态：花括号上下文栈区分 module/
  // 类型/trait/impl/函数体（模块内声明登记，trait/impl
  // 内 fn 按 method，字段/局部变量不冒充定义）；同名
  // 同 kind 按所属 module/trait/impl 区分、只登记首个。
  const noirSeen = new Set<string>();
  let noirDepth = 0;
  const noirStack: {
    kind: "module" | "type" | "trait" | "impl" | "function" | "block";
    name: string | null;
    depth: number;
    exported: boolean;
  }[] = [];
  let noirPending: {
    kind: "module" | "type" | "trait" | "impl" | "function" | "block";
    name: string | null;
    exported: boolean;
  } | null = null;
  let noirPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  // Vyper 定义扫描状态：缩进上下文（interface/类型块/
  // 函数体）+ 待生效装饰器集（@external/@deploy 定
  // 导出）+ 多行 def 签名累积。
  const vyperSeen = new Set<string>();
  const vyperDecorators = new Set<string>();
  let vyperBlock: { kind: "interface" | "type" | "function"; name: string }
    | null = null;
  let vyperPendingSig: { text: string; lines: number[] } | null = null;
  // Huff 定义扫描状态：花括号深度区分顶层 #define 与
  // 宏/表体内（体内标签不登记定义）；同名同 kind 只
  // 登记首个，多行签名累积到括号闭合。
  const huffSeen = new Set<string>();
  let huffDepth = 0;
  let huffPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  // Yul 定义扫描状态：object 花括号栈区分所属 object
  // （同名 function/data 按所属 object 区分、只登记
  // 首个，顶层 object 导出、嵌套 object/function/data
  // 不导出）；多行 function 签名累积到 { 为止，签名段
  // 标识符不算引用。
  const yulSeen = new Set<string>();
  let yulDepth = 0;
  const yulStack: { name: string; depth: number }[] = [];
  let yulPendingObject: string | null = null;
  let yulPendingSig = false;
  // SystemVerilog 定义扫描状态：module/package/class/
  // interface/program/function 等关键字块栈区分所属
  // 作用域（同名同 kind 按作用域路径区分、只登记首个）；
  // function/task/typedef 签名可跨行累积到 ;，签名段
  // 标识符不算引用。
  const svSeen = new Set<string>();
  const svStack: { kind: string; name: string }[] = [];
  let svPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  // VHDL 定义扫描状态：entity/architecture/package/
  // component/function/process 等关键字块栈区分所属
  // 作用域（同名同 kind 按作用域路径区分、只登记
  // 首个，名字大小写不敏感）；声明签名可跨行累积，
  // generic/port 子句括号深度内不登记定义。
  const vhdlSeen = new Set<string>();
  const vhdlStack: { kind: string; name: string; begun: boolean }[] = [];
  let vhdlPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let vhdlClauseDepth = 0;
  // Ada 定义扫描状态：package/body/subprogram/task/
  // protected/record 等关键字块栈区分所属作用域
  // （同名同 kind 按作用域路径区分、只登记首个，
  // 名字大小写不敏感）；声明签名可跨行累积，
  // generic 形式部与 subunit 标记另行追踪。
  const adaSeen = new Set<string>();
  const adaStack: { kind: string; name: string; begun: boolean;
    privatePart: boolean }[] = [];
  let adaPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let adaGeneric = false;
  let adaSubunit = false;
  // Fortran 定义扫描状态：program/module/submodule/
  // subprogram/type/interface 关键字块栈区分所属作用域
  // （同名同 kind 按作用域路径区分、只登记首个，名字
  // 大小写不敏感）；声明签名续行 & 累积。模块可见性
  // 预扫：private 裸语句定默认、public/private :: 名单
  // 逐名覆盖（只认 module 规格部、contains 前，type 内
  // 组件可见性不混入）。
  // COBOL 定义扫描状态：program/function/class/
  // interface/method 单元栈区分所属作用域（同名同
  // kind 按作用域路径区分、只登记首个，名字大小写
  // 不敏感）+ 当前 division（段落/节只认 PROCEDURE
  // DIVISION 内）。
  const cobolSeen = new Set<string>();
  const cobolStack: { kind: string; name: string }[] = [];
  let cobolDivision = "";
  // Pascal 定义扫描状态：unit 的 interface/
  // implementation 段、type/const/var 声明段与
  // class/record/interface/object/routine/block
  // 关键字栈区分所属作用域（同名同 kind 按作用域
  // 路径区分、只登记首个，名字大小写不敏感）；
  // 声明签名可跨行累积到 ;。
  const pascalSeen = new Set<string>();
  let pascalUnitSection = "";
  let pascalDeclSection = "";
  const pascalStack: { kind: string; name: string;
    visibility: string; begun: boolean; declSection: string;
    routineBody: boolean; exported: boolean }[] = [];
  let pascalPending: { text: string; line: number;
    lines: number[]; kind: string } | null = null;
  // Assembly 定义扫描状态：当前段（text/data）决定
  // 标签按 function 还是 const 登记，同名同 kind
  // 只登记首个。
  const asmSeen = new Set<string>();
  let asmSection = "text";
  // WebAssembly 定义扫描状态：同名同 kind 只登记
  // 首个；括号深度区分模块层定义与函数内使用
  // （(type $t) 用法在深度 2 不冒充定义）。
  const watSeen = new Set<string>();
  const watLineDepth: number[] = [];
  // Modelica 定义扫描状态：package/model/class/
  // record/block/connector/function/type 关键字
  // 块栈区分所属作用域（同名同 kind 按作用域路径
  // 区分、只登记首个），protected 段内嵌套定义
  // 不导出。
  const modelicaSeen = new Set<string>();
  const modelicaStack: { name: string; isProtected: boolean }[] = [];
  // OpenSCAD 定义扫描状态：花括号深度区分顶层
  // 与嵌套定义（顶层导出、嵌套不导出），同名同
  // kind 只登记首个。
  const openscadSeen = new Set<string>();
  let openscadDepth = 0;
  // Cadence 定义扫描状态：花括号帧栈区分声明层
  // （contract/struct/resource/enum/interface 体）
  // 与代码层（fun/init/prepare/execute/pre/post
  // 与控制流体，帧内局部不登记），同名同 kind
  // 只登记首个；pendingCode 记签名行已见代码
  // 关键词、{ 在后续行才出现的情形。
  const cadenceSeen = new Set<string>();
  const cadenceStack: ("code" | "decl")[] = [];
  let cadencePendingCode = false;
  // Sway 定义扫描状态：花括号帧栈区分声明层
  // （struct/enum/trait/abi/impl/mod 体）、
  // storage/configurable 体与代码层（fn 与
  // 控制流体，帧内局部不登记），同名同 kind
  // 只登记首个；pendingFrame 记签名行已见
  // 声明关键词、{ 在后续行才出现的情形。
  const swaySeen = new Set<string>();
  const swayStack: string[] = [];
  let swayPendingFrame = "decl";
  // Clarity trait 块深度：define-trait 内缩进
  // 方法签名按 method 登记，深度归零退出。
  let clarityTraitDepth: number | null = null;
  const claritySeen = new Set<string>();
  const racketSeen = new Set<string>();
  const schemeSeen = new Set<string>();
  const commonLispSeen = new Set<string>();
  const emacsLispSeen = new Set<string>();
  const fennelSeen = new Set<string>();
  const janetSeen = new Set<string>();
  const hySeen = new Set<string>();
  let hyClassDepth: number | null = null;
  // GLSL 定义扫描状态：花括号深度区分顶层声明与
  // 函数体/结构体字段（顶层登记，字段/局部/参数
  // 不冒充定义），同名同 kind 只登记首个（重载
  // 不逐个登记）。
  const glslSeen = new Set<string>();
  let glslDepth = 0;
  let glslPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let glslPendingInstance: boolean | null = null;
  // HLSL 定义扫描状态：花括号深度 + namespace
  // 基准深度区分顶层声明与函数体/结构体字段，
  // 同名同 kind 只登记首个（重载不逐个登记）。
  const hlslSeen = new Set<string>();
  let hlslDepth = 0;
  const hlslNsDepths: number[] = [];
  let hlslPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let hlslPendingInstance: boolean | "type" | null = null;
  // WGSL 定义扫描状态：花括号深度区分顶层声明与
  // 函数体/结构体字段，同名同 kind 只登记首个；
  // 入口属性（@vertex 等）可独立成行，记 pending。
  const wgslSeen = new Set<string>();
  let wgslDepth = 0;
  let wgslPendingSig: { text: string; line: number; lines: number[] }
    | null = null;
  let wgslPendingEntry = false;
  let slangPendingEntry = false;
  if (wat) {
    let depth = 0;
    for (const raw of lines) {
      watLineDepth.push(depth);
      for (const ch of raw) {
        if (ch === "(") depth++;
        else if (ch === ")") depth = Math.max(0, depth - 1);
      }
    }
  }
  const fortranSeen = new Set<string>();
  const fortranStack: { kind: string; name: string;
    contains: boolean }[] = [];
  let fortranPendingSig: { text: string; line: number;
    lines: number[] } | null = null;
  const fortranVisibility = new Map<string, {
    defaultPrivate: boolean;
    publicNames: Set<string>;
    privateNames: Set<string>;
  }>();
  if (fortran) {
    let curModule: string | null = null;
    let inType = false;
    let pastContains = false;
    for (const raw of lines) {
      const t = raw.trim();
      const modM = /^module\s+([A-Za-z_]\w*)\s*$/i.exec(t);
      if (modM && !/^(?:procedure|function|subroutine)$/i
        .test(modM[1]!)) {
        curModule = modM[1]!.toLowerCase();
        inType = false;
        pastContains = false;
        if (!fortranVisibility.has(curModule)) {
          fortranVisibility.set(curModule, {
            defaultPrivate: false,
            publicNames: new Set(), privateNames: new Set(),
          });
        }
        continue;
      }
      if (/^end\s*module\b/i.test(t) || /^endmodule\b/i.test(t)) {
        curModule = null;
        continue;
      }
      if (!curModule) continue;
      if (/^contains\s*$/i.test(t) && !inType) pastContains = true;
      if (/^type\s*(?:,[^:]*)?::/i.test(t)
        || /^type\s+[A-Za-z_]\w*\s*$/i.test(t)) inType = true;
      if (/^end\s*type\b/i.test(t) || /^endtype\b/i.test(t)) {
        inType = false;
      }
      if (inType || pastContains) continue;
      const vis = fortranVisibility.get(curModule)!;
      if (/^private\s*$/i.test(t)) vis.defaultPrivate = true;
      else if (/^public\s*$/i.test(t)) vis.defaultPrivate = false;
      const listM = /^(public|private)\s*::\s*(.+)$/i.exec(t);
      if (listM) {
        const set = listM[1]!.toLowerCase() === "public"
          ? vis.publicNames : vis.privateNames;
        for (const part of listM[2]!.split(",")) {
          const nm = part.trim();
          if (/^[A-Za-z_]\w*$/.test(nm)) set.add(nm.toLowerCase());
        }
      }
    }
  }
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    let name: string | null = null;
    let kind: SymbolKind = "function";
    let exported = false;
    if (clang) {
      // C：顶层函数定义/原型（function）、struct/union（class）/
      // enum（enum）、typedef（type，struct/enum 别名按 class/
      // enum）、#define 宏（对象式 const、函数式 function）、
      // 全局变量（含函数指针变量，按 const）登记；同名原型与
      // 定义只登记首个，结构体字段/枚举值/局部变量不冒充定义。
      // 函数/变量导出认非 static，类型/宏导出认在头文件。
      // 条件编译不求值，#ifdef 块内定义照登记；K&R 定义、
      // 函数指针返回类型未做。定义行参数名/字段名不算引用。
      const inHeader = [".h", ".hpp", ".hh", ".hxx", ".cuh"].includes(ext);
      const keywords = cuda ? CUDA_KEYWORDS : opencl ? OPENCL_KEYWORDS : ispc ? ISPC_KEYWORDS : cpp ? CPP_KEYWORDS : C_KEYWORDS;
      const scope = () => cStack[cStack.length - 1];
      const ctxExported = () => !cStack.some((x) => x.anon)
        && (scope()?.body !== "class" || scope()!.access === "public");
      const typeExported = () => inHeader && ctxExported();
      const trimmed = line.trim();
      const delta = (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      let declLines: number[] = [];
      const registerAt = (ln: number, n: string, k: SymbolKind, exp: boolean) => {
        // 多行签名（template 前缀/跨行参数）定义名在
        // 续行出现，整个签名行集都跳过防误计引用。
        for (const l of declLines) skipNameAt(l, n);
        skipNameAt(ln, n);
        if (cSeen.has(n) || keywords.has(n)) return;
        cSeen.add(n);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let start = 0;
        for (let j = 0; j < text.length; j++) {
          const ch = text[j]!;
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]" || ch === "}") depth--;
          else if (ch === "," && depth === 0) {
            parts.push(text.slice(start, j));
            start = j + 1;
          }
        }
        parts.push(text.slice(start));
        return parts;
      };
      const splitSemi = (text: string): string[] => {
        // 单行体（namespace/class { ... }）内层声明按顶层 ; 切分。
        const parts: string[] = [];
        let depth = 0;
        let start = 0;
        for (let j = 0; j < text.length; j++) {
          const ch = text[j]!;
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]" || ch === "}") depth--;
          else if (ch === ";" && depth === 0) {
            parts.push(text.slice(start, j));
            start = j + 1;
          }
        }
        parts.push(text.slice(start));
        return parts.map((x) => x.trim()).filter(Boolean);
      };
      const declaratorName = (part: string): string | null => {
        const p = part.trim();
        let m = /^\(\s*\*\s*([A-Za-z_]\w*)\s*\)/.exec(p);
        if (m) return m[1]!;
        m = /^[*&]+\s*(?:(?:const|restrict|volatile)\s+)*([A-Za-z_]\w*)/.exec(p);
        if (m) return m[1]!;
        m = /^([A-Za-z_]\w*)/.exec(p);
        return m && !keywords.has(m[1]!) ? m[1]! : null;
      };
      const skipParams = (lns: number[], params: string) => {
        for (const part of splitTop(params)) {
          const p = part.trim();
          if (!p || p === "void" || p === "...") continue;
          const fp = /\(\s*\*\s*([A-Za-z_]\w*)\s*\)/.exec(p);
          if (fp) { for (const ln of lns) skipNameAt(ln, fp[1]!); continue; }
          // 参数名是末个标识符且前面还有类型/指针；只有类型名
          // （int、Widget）时不跳过，类型引用照计。
          const idents = [...p.matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && idents.length >= 2 && !keywords.has(last)
            && !new RegExp(`\\b(?:struct|union|enum)\\s+${last}\\b`).test(p)) {
            for (const ln of lns) skipNameAt(ln, last);
          }
        }
      };
      const stripAttrs = (text: string) => text
        .replace(/\b__attribute__\s*\(\((?:[^()]|\([^()]*\))*\)\)/g, " ")
        .replace(/\b__declspec\s*\([^()]*\)/g, " ");
      // 解析一条顶层声明（已累积完整，以 ; 或 { 结尾）。
      // 返回打开的块类型（function/type/init）或 null。
      const parseDecl = (rawText: string, ln: number, lns: number[]): Omit<CScope, "depth"> | null => {
        declLines = lns;
        let text = stripAttrs(rawText).replace(/\s+/g, " ").trim();
        if (cuda) {
          // CUDA 执行/内存空间限定符与 __launch_bounds__(...)
          // 不占定义名，剥掉后按 C++ 声明解析（kernel
          // __global__、__device__ 函数、__constant__/
          // __managed__ 全局变量同口径）。
          text = text
            .replace(/\b__launch_bounds__\s*\([^()]*\)/g, " ")
            .replace(/\b__(?:global|device|host|shared|constant|managed|restrict|forceinline|grid_constant)__\b/g, " ")
            .replace(/\s+/g, " ").trim();
        }
        if (opencl) {
          // OpenCL kernel/地址空间限定符不占定义名，剥掉后
          // 按 C 声明解析（__kernel 入口、__constant 全局
          // 变量同口径）；裸 kernel 只认声明首词，避免误剥
          // 同名变量。__attribute__((...)) 已由 stripAttrs 剥。
          text = text
            .replace(/\b__(?:kernel|global|local|constant|private|generic|read_only|write_only|read_write)\b/g, " ")
            .replace(/^kernel\b/, " ")
            .replace(/\s+/g, " ").trim();
        }
        if (ispc) {
          // ISPC export/uniform/varying/task/noinline
          // 限定符不占定义名，剥掉后按 C 声明解析
          // （export 入口、uniform 全局变量、varying
          // 返回/参数、task 函数同口径）。
          text = text
            .replace(/\b(?:export|uniform|varying|task|noinline)\b/g, " ")
            .replace(/\s+/g, " ").trim();
        }
        if (cpp) {
          // [[nodiscard]] 一类属性与 template <...> 前缀剥掉再解析
          // （模板实参/特化细节未做，定义名照登记）。
          text = text.replace(/\[\[[^\]]*\]\]/g, " ").replace(/\s+/g, " ").trim();
          for (;;) {
            const tpl = /^template\s*</.exec(text);
            if (!tpl) break;
            let depth = 0;
            let j = tpl[0].length - 1;
            for (; j < text.length; j++) {
              if (text[j] === "<") depth++;
              else if (text[j] === ">") { depth--; if (depth === 0) { j++; break; } }
            }
            if (depth !== 0) break;
            text = text.slice(j).trim();
          }
          text = text.replace(/^export\s+(?=template\b|class\b|struct\b|concept\b)/, "");
        }
        if (!text || text === ";" || text === "{") {
          return text === "{" ? { body: "init", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true } : null;
        }
        const isStatic = /\bstatic\b/.test(text.split(/[({;=]/)[0]!);
        const inClass = scope()?.body === "class";
        const fnExported = (!isStatic || inClass) && ctxExported();
        let m: RegExpExecArray | null;
        if (cpp) {
          // namespace foo::bar { / namespace {（匿名不导出）/
          // inline namespace v1 {：末段按 class 登记。
          m = /^(?:inline\s+)?namespace\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)?\s*\{$/.exec(text);
          if (m) {
            const leaf = m[1]?.split("::").pop() ?? null;
            if (leaf) registerAt(ln, leaf, "class", ctxExported());
            return { body: "namespace", name: leaf, access: "public", anon: !m[1], enum: false, pendingTypedef: null, varExported: true };
          }
          // namespace foo { ... } 单行体：内层声明逐条递归解析。
          m = /^(?:inline\s+)?namespace\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)?\s*\{(.*)\}\s*;?$/.exec(text);
          if (m) {
            const leaf = m[1]?.split("::").pop() ?? null;
            if (leaf) registerAt(ln, leaf, "class", ctxExported());
            cStack.push({ body: "namespace", name: leaf, access: "public", anon: !m[1], depth: cDepth + 1, enum: false, pendingTypedef: null, varExported: true });
            for (const decl of splitSemi(m[2]!)) parseDecl(decl.endsWith("}") ? decl : `${decl};`, ln, lns);
            cStack.pop();
            return null;
          }
          // namespace alias = foo::bar;
          m = /^namespace\s+([A-Za-z_]\w*)\s*=\s*[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*\s*;$/.exec(text);
          if (m) { registerAt(ln, m[1]!, "type", typeExported()); return null; }
          // extern "C" {（字符串已剥离，只剩 extern {）
          if (/^extern\s*\{$/.test(text)) {
            return { body: "namespace", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true };
          }
          // using 别名 / using 声明（来源解析未做，末段登记）；
          // using namespace 不登记定义。
          m = /^using\s+([A-Za-z_]\w*)\s*=\s*(.+);$/.exec(text);
          if (m) { registerAt(ln, m[1]!, "type", typeExported()); return null; }
          m = /^using\s+(?:typename\s+)?(?:[A-Za-z_]\w*::)+([A-Za-z_]\w*)\s*;$/.exec(text);
          if (m) { registerAt(ln, m[1]!, inClass ? "method" : "type", ctxExported()); return null; }
          if (/^using\s+namespace\s+/.test(text)) return null;
          if (/^static_assert\s*\(/.test(text)) return null;
          // concept Name = ...;
          m = /^concept\s+([A-Za-z_]\w*)\s*=/.exec(text);
          if (m) { registerAt(ln, m[1]!, "type", typeExported()); return null; }
          // friend 声明不登记定义（友元函数定义另行出现时照登记），
          // 名字跳过引用扫描防误报。
          m = /^friend\s+(?:class|struct|union|enum)\s+([A-Za-z_]\w*)\s*;?$/.exec(text);
          if (m) { skipNameAt(ln, m[1]!); return null; }
          if (/^friend\s+/.test(text)) {
            const fm = /([A-Za-z_]\w*)\s*\(/.exec(text);
            if (fm) skipNameAt(ln, fm[1]!);
            return text.endsWith("{")
              ? { body: "function", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true }
              : null;
          }
          // 结构化绑定 auto [a, b] = pair;（含 const&/&& 形态）
          m = /^(?:(?:static|constexpr|const|volatile)\s+)*auto\s*(?:&|&&)?\s*\[([^\]]+)\]\s*(?:=|\{|\()/.exec(text);
          if (m) {
            for (const part of m[1]!.split(",")) {
              const n = part.trim();
              if (/^[A-Za-z_]\w*$/.test(n)) registerAt(ln, n, "const", fnExported && !/\b(?:const|constexpr)\b/.test(text));
            }
            return text.endsWith("{") ? { body: "init", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true } : null;
          }
        }
        // typedef struct/union/enum [Tag] { ... } 别名;（单行体）
        m = /^typedef\s+(struct|union|enum|class)\s*(?:class\s+|struct\s+)?([A-Za-z_]\w*)?\s*(?:final\s*)?(?::[^{]*)?\{(.*)\}\s*(.+?);$/.exec(text);
        if (m) {
          const k: SymbolKind = m[1] === "enum" ? "enum" : "class";
          if (m[2]) registerAt(ln, m[2], k, typeExported());
          if (cpp && (m[1] === "class" || m[1] === "struct")) {
            cStack.push({ body: "class", name: m[2] ?? null, access: m[1] === "struct" ? "public" : "private", anon: false, depth: cDepth + 1, enum: false, pendingTypedef: null, varExported: true });
            for (const decl of splitSemi(m[3]!)) {
              const access = /^(public|private|protected)\s*:\s*(.*)$/.exec(decl);
              if (access) {
                scope()!.access = access[1] as CScope["access"];
                if (access[2]) parseDecl(access[2].endsWith("}") ? access[2] : `${access[2]};`, ln, lns);
              } else parseDecl(decl.endsWith("}") ? decl : `${decl};`, ln, lns);
            }
            cStack.pop();
          }
          for (const part of splitTop(m[4]!)) {
            const n = declaratorName(part);
            if (n) registerAt(ln, n, k, typeExported());
          }
          return null;
        }
        // struct/union/enum/class Tag { ... } [变量];（单行体）
        m = /^(?:(static|extern)\s+)?(struct|union|enum|class)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)\s*(?:final\s*)?(?::[^{]*)?\{(.*)\}\s*(.*?);$/.exec(text);
        if (m) {
          registerAt(ln, m[3]!, m[2] === "enum" ? "enum" : "class", typeExported());
          if (cpp && (m[2] === "class" || m[2] === "struct")) {
            cStack.push({ body: "class", name: m[3]!, access: m[2] === "struct" ? "public" : "private", anon: false, depth: cDepth + 1, enum: false, pendingTypedef: null, varExported: true });
            for (const decl of splitSemi(m[4]!)) {
              const access = /^(public|private|protected)\s*:\s*(.*)$/.exec(decl);
              if (access) {
                scope()!.access = access[1] as CScope["access"];
                if (access[2]) parseDecl(access[2].endsWith("}") ? access[2] : `${access[2]};`, ln, lns);
              } else parseDecl(decl.endsWith("}") ? decl : `${decl};`, ln, lns);
            }
            cStack.pop();
          } else if (m[2] === "enum") {
            for (const part of splitTop(m[4]!)) {
              const vn = /^\s*([A-Za-z_]\w*)/.exec(part);
              if (vn) skipNameAt(ln, vn[1]!);
            }
          }
          if (m[5]) {
            for (const part of splitTop(m[5])) {
              const n = declaratorName(part);
              if (n) registerAt(ln, n, "const", m[1] !== "static" && ctxExported());
            }
          }
          return null;
        }
        // typedef struct/union/enum [Tag] {（多行体打开）
        m = /^typedef\s+(struct|union|enum|class)\s*(?:class\s+|struct\s+)?([A-Za-z_]\w*)?\s*(?:final\s*)?(?::[^{]*)?\{$/.exec(text);
        if (m) {
          const k: SymbolKind = m[1] === "enum" ? "enum" : "class";
          if (m[2]) registerAt(ln, m[2], k, typeExported());
          const isClassBody = cpp && (m[1] === "class" || m[1] === "struct");
          return { body: isClassBody ? "class" : "type", name: m[2] ?? null, access: m[1] === "struct" ? "public" : "private", anon: false, enum: m[1] === "enum", pendingTypedef: k, varExported: true };
        }
        // struct/union/enum Tag {（多行体打开）
        m = /^(?:(static|extern)\s+)?(struct|union|enum|class)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)\s*(?:final\s*)?(?::[^{]*)?\{$/.exec(text);
        if (m) {
          registerAt(ln, m[3]!, m[2] === "enum" ? "enum" : "class", typeExported());
          const isClassBody = cpp && (m[2] === "class" || m[2] === "struct");
          return { body: isClassBody ? "class" : "type", name: m[3]!, access: m[2] === "struct" ? "public" : "private", anon: false, enum: m[2] === "enum", pendingTypedef: null, varExported: m[1] !== "static" };
        }
        // struct/union/enum Tag;（前向声明）
        m = /^(struct|union|enum|class)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)\s*(?::[^;]*)?;$/.exec(text);
        if (m) {
          registerAt(ln, m[2]!, m[1] === "enum" ? "enum" : "class", typeExported());
          return null;
        }
        // typedef 其余：函数指针/数组/普通别名，可多声明符。
        m = /^typedef\s+(.+);$/.exec(text);
        if (m) {
          const body = m[1]!;
          const tag = /^(struct|union|enum)\s+([A-Za-z_]\w*)\s+(.+)$/.exec(body);
          const rest = tag ? tag[3]! : body;
          const k: SymbolKind = tag
            ? (tag[1] === "enum" ? "enum" : "class") : "type";
          // 首声明符前是基类型：取末个标识符为别名，其余声明符
          // 逐个取声明符名（typedef int A, *B;）。
          const parts = splitTop(rest);
          parts.forEach((part, pi) => {
            const p = part.trim();
            const fp = /\(\s*\*\s*([A-Za-z_]\w*)\s*\)/.exec(p);
            if (fp) { registerAt(ln, fp[1]!, "type", typeExported()); return; }
            if (pi === 0) {
              const idents = [...p.matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]);
              const last = idents[idents.length - 1];
              if (last && (idents.length >= 2 || tag)) registerAt(ln, last, k, typeExported());
            } else {
              const n = declaratorName(p);
              if (n) registerAt(ln, n, k, typeExported());
            }
          });
          return null;
        }
        if (cpp) {
          // C++ 函数/方法/构造/析构/类外定义：名字可带限定
          // Widget::render、~Widget，尾随 const/noexcept/
          // override/= default/= delete/= 0/尾随返回/构造
          // 初始化表认；运算符重载名不登记（作用域照打开）。
          const parenAt = text.indexOf("(");
          if (parenAt > 0 && /\boperator\b/.test(text.slice(0, parenAt))) {
            return text.endsWith("{")
              ? { body: "function", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true }
              : null;
          }
          const nameMatch = parenAt > 0
            ? /(~?[A-Za-z_]\w*(?:\s*::\s*~?[A-Za-z_]\w*)*)\s*$/.exec(text.slice(0, parenAt))
            : null;
          if (nameMatch) {
            const qualified = nameMatch[1]!.replace(/\s+/g, "");
            const leaf = qualified.split("::").pop()!.replace(/^~/, "");
            const prefix = text.slice(0, parenAt - nameMatch[0].length).trim();
            // 匹配右括号（参数可含嵌套括号/模板尖括号）。
            let depth = 0;
            let closeAt = -1;
            for (let j = parenAt; j < text.length; j++) {
              if (text[j] === "(") depth++;
              else if (text[j] === ")") { depth--; if (depth === 0) { closeAt = j; break; } }
            }
            const params = closeAt > parenAt ? text.slice(parenAt + 1, closeAt) : "";
            const suffix = closeAt > parenAt ? text.slice(closeAt + 1).trim() : "";
            const suffixCore = suffix.replace(/;\s*$/, "").replace(/\{.*\}\s*$/, "").replace(/\{\s*$/, "").trim();
            const suffixOk = suffixCore === ""
              || /^(?:(?:const|volatile|mutable|noexcept(?:\s*\([^)]*\))?|override|final|&|&&|constexpr|consteval)\s*)+$/.test(suffixCore)
              || /^(?:(?:const|volatile|mutable|noexcept(?:\s*\([^)]*\))?|override|final|&|&&)\s*)*(?:->\s*.+|:\s*.+|=\s*(?:default|delete|0)|requires\b.*)$/.test(suffixCore);
            const prefixOk = !/[=;]/.test(prefix)
              && !/\b(?:return|if|while|for|switch|sizeof|case|goto|new|delete|throw)\b/.test(prefix)
              && (prefix !== "" || inClass || qualified.includes("::"));
            // Widget w(1); 是变量构造不是函数声明（参数以字面量起头）。
            const varConstruct = /^\d/.test(params.trim()) && !qualified.includes("::");
            if (!keywords.has(leaf) && prefixOk && suffixOk && !varConstruct
              && (suffix.endsWith(";") || suffix.endsWith("{") || suffix.endsWith("}"))) {
              skipParams(lns, params);
              registerAt(ln, leaf, inClass || qualified.includes("::") ? "method" : "function", fnExported);
              return suffix.endsWith("{")
                ? { body: "function", name: leaf, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true }
                : null;
            }
          }
        }
        // 函数定义/原型：返回类型 名字(参数) 以 { 或 ; 结尾。
        // 前缀含 ( 或 = 的是函数指针变量/初始化，不算函数。
        m = /^([A-Za-z_][\w\s*]*?)\b([A-Za-z_]\w*)\s*\((.*)\)\s*(\{.*\}|;|\{)$/.exec(text);
        if (!cpp && m && !keywords.has(m[2]!) && !/[=;]/.test(m[1]!)
          && !/\b(?:return|if|while|for|switch|sizeof)\b/.test(m[1]!)) {
          skipParams(lns, m[3]!);
          registerAt(ln, m[2]!, "function", !isStatic);
          return m[4] === "{" ? { body: "function", name: m[2]!, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true } : null;
        }
        // 函数指针变量 int (*handler)(int) = fn;
        m = /^([A-Za-z_][\w\s*]*?)\(\s*\*\s*([A-Za-z_]\w*)\s*\)\s*\([^;]*\)\s*(?:=.*)?;$/.exec(text);
        if (m && !keywords.has(m[2]!)) {
          if (inClass && !isStatic) skipNameAt(ln, m[2]!);
          else registerAt(ln, m[2]!, "const", fnExported);
          return null;
        }
        // 全局变量（含数组/初始化）：基类型后跟声明符表。
        const stmt = text.endsWith("{") ? text.slice(0, -1).trim() : text;
        m = /^(.+?)\s+([*&]+\s*(?:(?:const|restrict|volatile)\s+)*[A-Za-z_]\w*|[A-Za-z_]\w*)\s*(?=[=;,\[{(]|$)/.exec(stmt);
        if (m && !/[({;=]/.test(m[1]!)
          && !/^(?:return|if|while|for|switch|sizeof|case|goto)$/.test(m[1]!.trim())) {
          const firstAt = stmt.indexOf(m[2]!, m[1]!.length);
          const declarators = stmt.slice(firstAt).replace(/;$/, "");
          // C++ 类内非 static 变量是字段：不登记定义、名字跳过
          // 引用；命名空间 const/constexpr 内部链接不导出
          // （extern 与类内 static 除外）。
          const internalConst = cpp && !inClass && !/\bextern\b/.test(m[1]!)
            && /\b(?:const|constexpr|constinit)\b/.test(m[1]!);
          for (const part of splitTop(declarators)) {
            const n = declaratorName(part);
            if (!n) continue;
            if (inClass && !isStatic) skipNameAt(ln, n);
            else registerAt(ln, n, "const", fnExported && !internalConst);
          }
          return text.endsWith("{") ? { body: "init", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true } : null;
        }
        return text.endsWith("{") ? { body: "init", name: null, access: "public", anon: false, enum: false, pendingTypedef: null, varExported: true } : null;
      };
      const skipFieldNames = () => {
        if (scope()?.enum) {
          // 枚举值名不登记不算引用，= 后表达式照计。
          for (const mm of line.matchAll(/(?:^|[,{])\s*([A-Za-z_]\w*)\s*(?=[,}=])/g)) {
            skipNameAt(lineNo, mm[1]!);
          }
          return;
        }
        // 结构体字段声明符名不算引用，字段类型照计。
        for (const mm of line.matchAll(/\(\s*\*\s*([A-Za-z_]\w*)\s*\)/g)) {
          skipNameAt(lineNo, mm[1]!);
        }
        for (const mm of line.matchAll(/(?:\*|\b[A-Za-z_]\w*\s+)([A-Za-z_]\w*)\s*(?=[;,\[:=])/g)) {
          if (!keywords.has(mm[1]!)) skipNameAt(lineNo, mm[1]!);
        }
      };
      if (/^\s*#/.test(line)) {
        const def = /^\s*#\s*define\s+([A-Za-z_]\w*)(\(([^)]*)\))?/.exec(line);
        if (def) {
          // 函数式宏的 ( 须紧贴名字，空格后是对象式宏的值。
          const fnLike = def[2] !== undefined
            && line[def.index + def[0].indexOf(def[1]!) + def[1]!.length] === "(";
          if (fnLike) {
            for (const p of def[3]!.split(",")) {
              const pn = p.trim().replace(/\.\.\.$/, "");
              if (/^[A-Za-z_]\w*$/.test(pn)) skipNameAt(lineNo, pn);
            }
          }
          registerAt(lineNo, def[1]!, fnLike ? "function" : "const", inHeader);
        } else if (/^\s*#\s*(?:undef|error|pragma|line)\b/.test(line)) {
          cSkipLines.add(lineNo);
        }
        return;
      }
      const popScopes = () => {
        // 深度回落到作用域打开深度以下即弹出；类型/类体关闭行
        // 的 } 别名; / } 变量; 在此登记（typedef 别名或变量）。
        while (cStack.length && cStack[cStack.length - 1]!.depth > cDepth) {
          const popped = cStack.pop()!;
          if (popped.body !== "type" && popped.body !== "class") continue;
          const close = /^\s*\}\s*(.+?);?\s*$/.exec(line);
          if (!close || !close[1]!.trim()) continue;
          for (const part of splitTop(close[1]!)) {
            const n = declaratorName(part);
            if (!n) continue;
            if (popped.pendingTypedef) registerAt(lineNo, n, popped.pendingTypedef, typeExported());
            else registerAt(lineNo, n, "const", popped.varExported && ctxExported());
          }
        }
      };
      const directScope = scope()
        && (scope()!.body === "namespace" || scope()!.body === "class")
        && cDepth === scope()!.depth;
      if (cDepth > 0 && !directScope) {
        if (scope()?.body === "type") skipFieldNames();
        cDepth += delta;
        if (cDepth < 0) cDepth = 0;
        popScopes();
        return;
      }
      if (trimmed.startsWith("}")) {
        cDepth += delta;
        if (cDepth < 0) cDepth = 0;
        popScopes();
        return;
      }
      if (cpp && scope()?.body === "class") {
        const access = /^(public|private|protected)\s*:$/.exec(trimmed);
        if (access) {
          scope()!.access = access[1] as CScope["access"];
          return;
        }
      }
      if (!trimmed || trimmed === ";") return;
      const finishDecl = (text: string, ln: number, lns: number[]) => {
        const opened = parseDecl(text, ln, lns);
        const net = (text.match(/\{/g) ?? []).length
          - (text.match(/\}/g) ?? []).length;
        if (opened && net > 0) cStack.push({ ...opened, depth: cDepth + net });
        cDepth = Math.max(0, cDepth + net);
        popScopes();
      };
      if (cPending) {
        cPending.text += ` ${trimmed}`;
        cPending.lines.push(lineNo);
        if (!/[;{]\s*$/.test(trimmed) && !trimmed.endsWith("}")) return;
        const pending = cPending;
        cPending = null;
        finishDecl(pending.text, pending.line, pending.lines);
        return;
      }
      if (/[;{]\s*$/.test(trimmed) || /\}\s*;?\s*$/.test(trimmed)) {
        finishDecl(trimmed, lineNo, [lineNo]);
        return;
      }
      cPending = { text: trimmed, line: lineNo, lines: [lineNo] };
    } else if (perl) {
      // Perl：package 末段按 class、sub（原型/属性、限定名
      // Foo::helper 取末段）按 function、use constant（单名
      // 与哈希块）与 our 包变量按 const、Moose has 按 method、
      // 类型球别名 *alias = \&helper 按 function 登记；同名
      // 只登记首个。导出认非下划线开头（私有约定，@EXPORT
      // 清单收窄未做）；my/state 词法变量、匿名 sub 不冒充
      // 定义。定义行名字本身不算引用。
      const register = (n: string, k: SymbolKind) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (perlSeen.has(n) || PERL_KEYWORDS.has(n)) return;
        perlSeen.add(n);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: !n.startsWith("_") });
        }
      };
      const rawLine = rawLines[idx]!;
      let m: RegExpExecArray | null;
      if (perlConstBlock) {
        m = /^\s*([A-Za-z_]\w*)\s*=>/.exec(line);
        if (m) register(m[1]!, "const");
        if (line.includes("}")) perlConstBlock = false;
      } else if ((m = /^\s*package\s+(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)\b/.exec(line)) !== null) {
        register(m[1]!, "class");
      } else if ((m = /^\s*sub\s+(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)\b/.exec(line)) !== null) {
        register(m[1]!, "function");
      } else if (/^\s*use\s+constant\s*\{/.test(line)) {
        for (const km of line.matchAll(/([A-Za-z_]\w*)\s*=>/g)) register(km[1]!, "const");
        if (!line.includes("}")) perlConstBlock = true;
      } else if ((m = /^\s*use\s+constant\s+([A-Za-z_]\w*)\s*=>/.exec(line)) !== null) {
        register(m[1]!, "const");
      } else if (/^\s*our\s*\(/.test(line)) {
        const inner = /^\s*our\s*\(([^)]*)\)/.exec(line);
        if (inner) {
          for (const vm of inner[1]!.matchAll(/[$@%]([A-Za-z_]\w*)/g)) register(vm[1]!, "const");
        }
      } else if ((m = /^\s*our\s+[$@%]([A-Za-z_]\w*)\b/.exec(line)) !== null) {
        register(m[1]!, "const");
      } else if ((m = /^\s*\*([A-Za-z_]\w*)\s*=\s*\\&/.exec(line)) !== null) {
        register(m[1]!, "function");
      } else if ((m = /^\s*has\s+(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|([A-Za-z_]\w*))\s*=>/.exec(rawLine)) !== null
        && /^\s*has\s+/.test(line)) {
        register((m[1] ?? m[2] ?? m[3])!, "method");
      }
    } else if (shell) {
      // Shell：function name / name() 按 function、alias
      // 按 function、顶层赋值（花括号深度 0）与 export/
      // readonly/declare·typeset（-g 或顶层）赋值按 const
      // 登记；同名只登记首个。导出认非下划线开头（source
      // 后可见约定，export -f 收窄未做）；local 变量、for/
      // select 循环变量、case 模式、环境前缀赋值
      // （FOO=bar cmd）不冒充定义。定义行名字本身不算引用。
      const register = (n: string, k: SymbolKind, exp?: boolean) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (shellSeen.has(n) || SHELL_KEYWORDS.has(n)) return;
        shellSeen.add(n);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({
            name: n, kind: k, file, line: lineNo,
            exported: exp ?? !n.startsWith("_"),
          });
        }
      };
      const depthBefore = shellDepth;
      shellDepth = Math.max(0, shellDepth
        + (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length);
      let m: RegExpExecArray | null;
      if ((m = /^\s*function\s+([A-Za-z_][\w-]*)\s*(?:\(\s*\))?\s*(?:\{|\(|$)/.exec(line)) !== null
        || (m = /^\s*([A-Za-z_][\w-]*)\s*\(\s*\)\s*(?:\{|$)/.exec(line)) !== null) {
        if (!SHELL_KEYWORDS.has(m[1]!)) register(m[1]!, "function");
      } else if ((m = /^\s*alias\s+([A-Za-z_][\w-]*)=/.exec(line)) !== null) {
        register(m[1]!, "function");
      } else if ((m = /^\s*(export|readonly)\s+((?:-[A-Za-z]+\s+)*)([A-Za-z_]\w*)\s*(?:\+?=|\s*(?:;|$))/.exec(line)) !== null) {
        // export -f 是函数导出标记、-n 是取消导出，都不登记变量。
        if (!/(?:^|\s)-[A-Za-z]*[fn]/.test(m[2]!)) {
          register(m[3]!, "const", m[1] === "export" ? true : undefined);
          // export A=1 B=2 多名赋值逐个登记。
          for (const am of line.matchAll(/\s([A-Za-z_]\w*)\+?=/g)) {
            register(am[1]!, "const", m[1] === "export" ? true : undefined);
          }
        }
      } else if ((m = /^\s*(?:declare|typeset)\s+((?:-[A-Za-z]+\s+)*)([A-Za-z_]\w*)\s*(?:\+?=|\s*(?:;|$))/.exec(line)) !== null) {
        // declare 在函数内默认 local：顶层或 -g 才登记。
        if (depthBefore === 0 || /(?:^|\s)-[A-Za-z]*g/.test(m[1]!)) {
          register(m[2]!, "const");
        }
      } else if (depthBefore === 0
        && /^\s*[A-Za-z_]\w*\+?=/.test(line)
        && !/^\s*(?:[A-Za-z_]\w*\+?=(?:\([^)]*\)|[^\s;&|]*)\s+)+[A-Za-z_][\w./-]*(?:\s|;|$)/.test(line)) {
        // 顶层赋值（可多个）：FOO=1 BAR=2；后跟命令词的
        // 环境前缀赋值不登记。值里的 $(...) 已保留、引号
        // 已剥离，赋值名逐个登记。
        for (const am of line.matchAll(/(?:^|\s)([A-Za-z_]\w*)\+?=/g)) {
          register(am[1]!, "const");
          if (!/^\s*(?:[A-Za-z_]\w*\+?=(?:\([^)]*\)|[^\s;&|]*)\s*)+$/.test(line.slice(0, am.index + am[0].length))) break;
        }
      }
    } else if (powershell) {
      // PowerShell：顶层 function/filter（function）、class
      // （class，方法按 method、hidden 不导出，属性不登记）、
      // enum（enum，值不登记）、Set/New-Alias（function）、
      // 顶层变量与 Set/New-Variable（const，RHS 为脚本块按
      // function）登记；同名（大小写不敏感）只登记首个。
      // 导出：Export-ModuleMember 清单在场时函数/alias/
      // 变量只认清单（* 全认），无清单函数/alias 默认导出、
      // 变量 .ps1 默认导出/.psm1 默认不导出（global 作用域
      // 除外），class/enum 认导出（using module 可见）。
      // 嵌套函数、局部变量、param 参数、foreach 变量不
      // 冒充定义。定义行名字与参数名不算引用，基类名照计。
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipName(n);
        const key = n.toLowerCase();
        if (psSeen.has(key) || POWERSHELL_KEYWORDS.has(key)) return;
        psSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const listed = (set: Set<string>, n: string) =>
        set.has("*") || set.has(n.toLowerCase());
      const fnExported = (n: string) =>
        !psExports.has || listed(psExports.function, n);
      const depthBefore = psDepth;
      const delta = (line.match(/\{/g) ?? []).length
        - (line.match(/\}/g) ?? []).length;
      psDepth = Math.max(0, psDepth + delta);
      while (psStack.length && psStack[psStack.length - 1]!.depth > depthBefore) {
        psStack.pop();
      }
      const context = psStack[psStack.length - 1] ?? null;
      const atTop = depthBefore === 0 && psStack.length === 0;
      const trimmed = line.trim();
      let opened: { kind: "class" | "enum" | "function"; name: string | null } | null = null;
      let m: RegExpExecArray | null;
      if (atTop && (m = /^(function|filter)\s+([A-Za-z_][\w-]*)\b/i.exec(trimmed)) !== null) {
        register(m[2]!, "function", fnExported(m[2]!));
        // 签名括号内 $参数名不算引用（同行函数体里的
        // $变量照计），[Type] 参数类型照计。
        const sig = /^[A-Za-z]+\s+[A-Za-z_][\w-]*\s*\(([^)]*)\)/.exec(trimmed);
        if (sig) {
          for (const pm of sig[1]!.matchAll(/\$([A-Za-z_]\w*)/g)) skipName(pm[1]!);
        }
        opened = { kind: "function", name: m[2]! };
      } else if (atTop && (m = /^class\s+([A-Za-z_]\w*)\b/i.exec(trimmed)) !== null) {
        register(m[1]!, "class", true);
        opened = { kind: "class", name: m[1]! };
      } else if (atTop && (m = /^enum\s+([A-Za-z_]\w*)\b/i.exec(trimmed)) !== null) {
        register(m[1]!, "enum", true);
        opened = { kind: "enum", name: m[1]! };
        // 同行枚举值不登记也不算引用。
        const brace = /\{(.*)\}/.exec(trimmed);
        if (brace) {
          for (const tok of brace[1]!.split(/[\s;,]+/)) {
            if (/^[A-Za-z_]\w*$/.test(tok)) skipName(tok);
          }
        }
      } else if (context?.kind === "class" && depthBefore === context.depth
        && (m = /^((?:hidden\s+|static\s+)*)(?:\[[^\]]+\]\s*)?([A-Za-z_]\w*)\s*\(/.exec(trimmed)) !== null
        && !POWERSHELL_KEYWORDS.has(m[2]!.toLowerCase())) {
        register(m[2]!, "method", !/\bhidden\b/i.test(m[1]!));
        const sig = /\(([^)]*)\)/.exec(trimmed);
        if (sig) {
          for (const pm of sig[1]!.matchAll(/\$([A-Za-z_]\w*)/g)) skipName(pm[1]!);
        }
        opened = { kind: "function", name: m[2]! };
      } else if (context?.kind === "class" && depthBefore === context.depth
        && (m = /^(?:hidden\s+|static\s+)*(?:\[[^\]]+\]\s*)?\$([A-Za-z_]\w*)\b/.exec(trimmed)) !== null) {
        skipName(m[1]!); // 类属性不登记，属性名不算引用
      } else if (context?.kind === "enum" && depthBefore === context.depth) {
        for (const tok of trimmed.split(/[\s;,=]+/)) {
          if (/^[A-Za-z_]\w*$/.test(tok) && !/^\d+$/.test(tok)) skipName(tok);
        }
      } else if (atTop && (m = /^(?:Set|New)-Alias\s+(?:-Name\s+)?([A-Za-z_][\w-]*)\b/i.exec(trimmed)) !== null) {
        register(m[1]!, "function",
          !psExports.has || listed(psExports.alias, m[1]!));
      } else if (atTop && (m = /^(?:Set|New)-Variable\s+(?:-Name\s+)?([A-Za-z_]\w*)\b/i.exec(trimmed)) !== null) {
        const global = /-Scope\s+['"]?Global\b/i.test(rawLines[idx]!);
        register(m[1]!, "const", psExports.has
          ? listed(psExports.variable, m[1]!)
          : global || ext === ".ps1");
      } else if (atTop
        && (m = /^(?:\[[^\]]+\]\s*)?\$(?:(script|global|local|private):)?([A-Za-z_]\w*)\s*(?:,\s*\$(?:[A-Za-z]+:)?[A-Za-z_]\w*\s*)*=(?!=)\s*(.*)$/i.exec(trimmed)) !== null
        && !POWERSHELL_KEYWORDS.has(m[2]!.toLowerCase())) {
        const isScriptBlock = /^\{/.test(m[3]!);
        const varExported = (n: string) => psExports.has
          ? listed(psExports.variable, n)
          : (m![1]?.toLowerCase() === "global" || ext === ".ps1");
        register(m[2]!, isScriptBlock ? "function" : "const",
          isScriptBlock ? fnExported(m[2]!) : varExported(m[2]!));
        // 多重赋值 $a, $b = ... 逐个登记。
        for (const vm of trimmed.slice(0, trimmed.indexOf("="))
          .matchAll(/\$(?:[A-Za-z]+:)?([A-Za-z_]\w*)/g)) {
          if (vm[1]!.toLowerCase() !== m[2]!.toLowerCase()) {
            register(vm[1]!, "const", varExported(vm[1]!));
          }
        }
      }
      // 花括号上下文入栈：定义行同行开块直接入栈，Allman
      // 式下一行 { 用 pending 衔接，其余块按 block 入栈
      // （同行开合的块不入栈）。
      if (delta > 0) {
        const ctx = opened ?? (trimmed.startsWith("{") ? psPending : null)
          ?? { kind: "block" as const, name: null };
        psStack.push({ kind: ctx.kind, name: ctx.name, depth: psDepth });
        psPending = null;
      } else if (opened && !trimmed.includes("{")) {
        psPending = opened;
      } else if (trimmed && !trimmed.startsWith("{")) {
        psPending = null;
      }
    } else if (julia) {
      // Julia：module/baremodule（class）/struct·mutable struct
      // （class）/abstract type（interface）/primitive type
      // （type）/@enum（enum）/function·macro（function，限定
      // Mod.name 按 method）/短式 name(args) = ...（function，
      // 限定按 method）/const 与顶层赋值（const，RHS 为
      // function 或 -> 按 function）登记；只在顶层或 module
      // 内登记（块栈判定，缩进不限），struct 内字段不登记、
      // 内构造器按 method，函数体内局部赋值/匿名函数不冒充
      // 定义。同名多方法只登记首个；导出认 export/public
      // 清单，无清单默认导出，限定扩展不算导出。定义行参数
      // 名与 where 类型参数不算引用，超类型名照计。
      const trimmed = line.trim();
      const context = juliaStack[juliaStack.length - 1] ?? null;
      const atTop = juliaStack.length === 0 || context === "module";
      const isExported = (n: string) => juliaExports.size === 0 || juliaExports.has(n);
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        if (juliaSeen.has(n)) { skipName(n); return; }
        juliaSeen.add(n);
        name = n; kind = k; exported = exp;
      };
      const skipParams = (text: string) => {
        const open = text.indexOf("(");
        if (open < 0) return;
        let depth = 0;
        let close = -1;
        for (let j = open; j < text.length; j++) {
          if (text[j] === "(") depth++;
          else if (text[j] === ")") { depth--; if (depth === 0) { close = j; break; } }
        }
        if (close < 0) return;
        for (const part of text.slice(open + 1, close).split(/[;,]/)) {
          const pm = /^\s*(?:\.\.\.)?([A-Za-z_]\w*!?)\s*(?:::|=|\.\.\.|$)/.exec(part);
          if (pm && !JULIA_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
        }
        const where = /\bwhere\s*\{([^}]*)\}/.exec(text.slice(close));
        if (where) {
          for (const part of where[1]!.split(",")) {
            const wm = /^\s*([A-Za-z_]\w*)/.exec(part);
            if (wm) skipName(wm[1]!);
          }
        }
      };
      let m: RegExpExecArray | null = null;
      if (atTop) {
        m = /^(?:bare)?module\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        if (m) register(m[1]!, "class", true);
      }
      if (!name && atTop) {
        m = /^(?:mutable\s+)?struct\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        if (m) register(m[1]!, "class", isExported(m[1]!));
      }
      if (!name && atTop) {
        m = /^abstract\s+type\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        if (m) register(m[1]!, "interface", isExported(m[1]!));
      }
      if (!name && atTop) {
        m = /^primitive\s+type\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        if (m) register(m[1]!, "type", isExported(m[1]!));
      }
      if (!name && atTop) {
        m = /^@enum\s+([A-Za-z_]\w*)\b(.*)$/.exec(trimmed);
        if (m) {
          register(m[1]!, "enum", isExported(m[1]!));
          // @enum 值不登记定义，同行值名也不算引用。
          for (const tok of m[2]!.split(/[\s,]+/)) {
            if (/^[A-Za-z_]\w*$/.test(tok)) skipName(tok);
          }
        }
      }
      if (!name && (atTop || context === "struct")) {
        m = /^function\s+(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*!?)\s*(?:\{[^}]*\})?\s*\(/.exec(trimmed)
          ?? /^function\s+([A-Za-z_]\w*!?)\s+end\s*$/.exec(trimmed);
        if (m) {
          const qualified = m[1] !== undefined && m[2] !== undefined
            && /^function\s+[A-Za-z_]\w*\./.test(trimmed);
          const fnName = m[2] ?? m[1]!;
          skipParams(trimmed);
          register(fnName, qualified || context === "struct" ? "method" : "function",
            qualified ? false : isExported(fnName));
        }
      }
      if (!name && atTop) {
        m = /^macro\s+([A-Za-z_]\w*!?)\s*\(/.exec(trimmed);
        if (m) { skipParams(trimmed); register(m[1]!, "function", isExported(m[1]!)); }
      }
      if (!name && (atTop || context === "struct")) {
        // 短式定义 name(args) [::Ret] [where {...}] = body；
        // 限定 Mod.name(args) = ... 按 method。== 比较不算。
        m = /^(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*!?)\s*(?:\{[^}]*\})?\s*\(.*\)\s*(?:::[^=]*?)?(?:where\s*(?:\{[^}]*\}|[A-Za-z_]\w*)\s*)?=(?![=>])/.exec(trimmed);
        if (m && !JULIA_KEYWORDS.has(m[2]!)) {
          skipParams(trimmed);
          register(m[2]!, m[1] || context === "struct" ? "method" : "function",
            m[1] ? false : isExported(m[2]!));
        }
      }
      if (!name && atTop) {
        m = /^const\s+(?:global\s+)?([A-Za-z_]\w*!?)\s*(?:::.*)?=(?![=>])/.exec(trimmed);
        if (m) register(m[1]!, "const", isExported(m[1]!));
      }
      if (!name && atTop) {
        m = /^(?:global\s+)?([A-Za-z_]\w*!?)\s*=(?![=>])\s*(.*)$/.exec(trimmed);
        if (m && !JULIA_KEYWORDS.has(m[1]!)) {
          const rhs = m[2]!;
          const isFn = /^function\b/.test(rhs)
            || /^(?:\([^)]*\)|[A-Za-z_]\w*)\s*->/.test(rhs);
          register(m[1]!, isFn ? "function" : "const", isExported(m[1]!));
        }
      }
      if (!name && context === "struct") {
        // struct 字段（含 const 字段）不登记，字段名不算引用。
        m = /^(?:const\s+)?([A-Za-z_]\w*)\s*(?:::.*)?$/.exec(trimmed);
        if (m && !JULIA_KEYWORDS.has(m[1]!)) skipName(m[1]!);
      }
      // 块栈更新：行首块关键字开块，end 行关块；单行
      // function f(x) x end / struct Foo end 不压栈。
      if (/^end\b/.test(trimmed)) {
        juliaStack.pop();
      } else {
        let opener: string | null = null;
        if (/^(?:bare)?module\b/.test(trimmed)) opener = "module";
        else if (/^(?:mutable\s+)?struct\b/.test(trimmed)) opener = "struct";
        else if (/^(?:abstract|primitive)\s+type\b/.test(trimmed)) opener = "type";
        else if (/^function\b/.test(trimmed)) opener = "function";
        else if (/^macro\b/.test(trimmed)) opener = "macro";
        else if (/^(?:if|for|while|let|begin|quote|try)\b/.test(trimmed)) opener = "block";
        else if (/(?:^|=|->)\s*begin\b/.test(trimmed) || /\)\s*do\b/.test(trimmed)) opener = "block";
        if (opener && !/\bend\s*[;)\]]?\s*$/.test(trimmed)) juliaStack.push(opener);
      }
    } else if (rlang) {
      // R：顶格赋值 name <- function(...) 按 function、其余
      // 顶格赋值按 const 登记（= 与 <<- 同认，RHS 为
      // R6Class/setRefClass/setClass 按 class、setGeneric 按
      // function）；setClass/setRefClass/R6Class("Name") 按
      // class、setGeneric 按 function、setMethod 按 method
      // 登记（名字在字符串里从原文抽）；同名只登记首个。
      // 导出认非点开头（点开头为包内约定）；缩进赋值（局部
      // 变量）、匿名函数、右赋值不冒充定义，赋值目标与函数
      // 参数名在定义行不算引用。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const rawRest = rawLines[idx]!.slice(indent);
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      let m = /^(\.?[A-Za-z][\w.]*)\s*(?:<-|<<-|=(?!=))\s*(.*)$/.exec(rest);
      if (m && !R_KEYWORDS.has(m[1]!)) {
        const target = m[1]!.replace(/\.+$/, "");
        const rhs = m[2]!;
        if (indent === 0 && !rSeen.has(target)) {
          rSeen.add(target);
          name = target;
          kind = /^function\s*\(/.test(rhs) || /^setGeneric\s*\(/.test(rhs) ? "function"
            : /^(?:R6Class|setRefClass|setClass)\s*\(/.test(rhs) ? "class" : "const";
          exported = !target.startsWith(".");
          const params = /^function\s*\(([^)]*)\)/.exec(rhs);
          if (params) {
            for (const part of params[1]!.split(",")) {
              const pm = /^\s*(\.?[A-Za-z][\w.]*)/.exec(part);
              if (pm) skipName(pm[1]!);
            }
          }
        } else {
          skipName(target);
        }
      }
      if (!name && indent === 0) {
        m = /^(setClass|setRefClass|R6Class|setGeneric|setMethod)\s*\(\s*(["'])([A-Za-z.][\w.]*)\2/.exec(rawRest);
        if (m && new RegExp(`^${m[1]}\\s*\\(`).test(rest) && !rSeen.has(m[3]!)) {
          rSeen.add(m[3]!);
          name = m[3]!;
          kind = m[1] === "setMethod" ? "method" : m[1] === "setGeneric" ? "function" : "class";
          exported = !name.startsWith(".");
        }
      }
    } else if (ocaml) {
      // OCaml：顶格 module（class）/module type（interface）/
      // class（class，缩进 method 按 method）/type（type，
      // 含 'a 与 ('a,'b) 参数）/exception（type）/let·let rec·
      // and（带参数 function、无参数 const，类型标注后仍认）/
      // external（function）登记，默认导出（.mli 收窄未知）。
      // 局部 let（缩进）、模式 let (a, b)、运算符 let ( + )、
      // 构造器/记录字段、module struct 内缩进定义不登记。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = /^module\s+type\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "interface"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^module\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^class\s+(?:virtual\s+)?(?:\[[^\]]*\]\s*)?([a-z_][\w']*)\b/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = true; }
      }
      if (!name && indent > 0) {
        m = /^method\s+(?:private\s+|virtual\s+)*([a-z_][\w']*)\b/.exec(rest);
        if (m) {
          kind = "method"; name = m[1]!;
          exported = !/\bprivate\b/.test(rest.slice(0, rest.indexOf(name)));
        }
      }
      if (!name && indent === 0) {
        m = /^type\s+(?:nonrec\s+)?(?:'[A-Za-z_]\w*\s+|\([^)]*\)\s*)?([a-z_][\w']*)\b/.exec(rest);
        if (m && !OCAML_KEYWORDS.has(m[1]!)) { kind = "type"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^exception\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^external\s+([a-z_][\w']*)\s*:/.exec(rest);
        if (m) { kind = "function"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^(?:let\s+(?:rec\s+)?|and\s+)([a-z_][\w']*)(.*)$/.exec(rest);
        if (m && !OCAML_KEYWORDS.has(m[1]!)) {
          const tail = m[2]!;
          const eq = /(?:^|\s)=(?![=>])/.exec(tail);
          if (eq) {
            const params = tail.slice(0, eq.index).trim();
            // 参数段含 : 时是类型标注（let x : int = .. 按 const），
            // 标注前有参数才算 function。
            const beforeColon = params.split(":")[0]!.trim();
            kind = beforeColon ? "function" : "const";
            name = m[1]!; exported = true;
          }
        }
      }
    } else if (clarity) {
      // Clarity（.clar）：顶格 define-constant/
      // define-data-var/define-map/define-*-token
      // 按 const、define-trait 按 interface（块内
      // 缩进方法签名按 method）、define-public/
      // define-read-only 按 function 导出、
      // define-private 按 function 不导出登记，
      // 同名同 kind 只登记首个。let 局部绑定与
      // 缩进 define 不登记；定义行参数名不算引用
      // （参数类型照计，内建类型不计）。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const delta = (line.match(/[(\[{]/g) ?? []).length
        - (line.match(/[)\]}]/g) ?? []).length;
      const inTrait = clarityTraitDepth !== null
        && clarityTraitDepth > 0;
      const sym = "([A-Za-z_][\\w-]*[?!]?)";
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = new RegExp(
          `^\\((define-public|define-read-only|define-private)\\s+\\(${sym}`).exec(rest);
        if (m && !CLARITY_KEYWORDS.has(m[2]!)) {
          kind = "function"; name = m[2]!;
          exported = m[1] !== "define-private";
          // 参数 (名字 类型) 的名字不算引用。
          const params = rest.slice(m[0].length);
          const locals: string[] = [];
          for (const pm of params.matchAll(
            /\(([A-Za-z_][\w-]*[?!]?)\s/g)) {
            locals.push(pm[1]!);
          }
          if (locals.length) {
            defLineNames.set(lineNo, locals.join("\0"));
          }
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((define-constant|define-data-var|define-map|define-fungible-token|define-non-fungible-token|define-trait)\\s+${sym}`).exec(rest);
        if (m && !CLARITY_KEYWORDS.has(m[2]!)) {
          kind = m[1] === "define-trait" ? "interface" : "const";
          name = m[2]!; exported = true;
          if (m[1] === "define-trait") clarityTraitDepth = 0;
        }
      }
      if (!name && indent > 0 && inTrait) {
        m = new RegExp(`^\\(+${sym}\\s`).exec(rest);
        if (m && !CLARITY_KEYWORDS.has(m[1]!)) {
          kind = "method"; name = m[1]!; exported = true;
        }
      }
      if (name) {
        const key = `${kind}\0${name}`;
        if (claritySeen.has(key)) {
          defLineNames.set(lineNo, name);
          name = null;
        } else claritySeen.add(key);
      }
      if (clarityTraitDepth !== null) {
        clarityTraitDepth += delta;
        if (clarityTraitDepth <= 0) clarityTraitDepth = null;
      }
    } else if (racket) {
      // Racket（.rkt）：顶格 (define (name args) ...)
      // 与 (define name (lambda ...)) 按 function、
      // (define name value) 按 const、(struct name
      // (fields)) / (define-struct name (fields))
      // 按 class、(define-syntax-rule (name ...) ...)
      // 与 (define-syntax name ...) 按 function、
      // (define/contract (name ...) 契约 ...) 按
      // function 登记，同名同 kind 只登记首个。
      // 导出认 (provide ...) 清单 /
      // (all-defined-out)，无 provide 不导出。
      // let 局部、缩进 define（module+ 内等）与
      // 参数名不登记/不算引用，struct 字段名
      // 不算引用。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const sym = "([A-Za-z_][\\w\\-+*/!?<>=]*)";
      const isExported = (n: string) =>
        racketAllDefinedOut || racketExports.has(n);
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = new RegExp(
          `^\\((?:define|define/contract|define-syntax-rule)\\s+\\(${sym}`).exec(rest);
        if (m && !RACKET_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!;
          exported = isExported(name);
          const params = rest.slice(m[0].length);
          const close = params.indexOf(")");
          const locals = (close >= 0 ? params.slice(0, close) : params)
            .split(/[\s()\[\]]+/)
            .map((x) => x.replace(/^#:[\w-]+$/, ""))
            .filter((x) => /^[A-Za-z_][\w\-+*/!?<>=]*$/.test(x)
              && !RACKET_KEYWORDS.has(x));
          if (locals.length) defLineNames.set(lineNo, locals.join("\0"));
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((?:struct|define-struct)\\s+${sym}(?:\\s+${sym})?\\s*\\(([^)]*)\\)`).exec(rest);
        if (m && !RACKET_KEYWORDS.has(m[1]!)) {
          kind = "class"; name = m[1]!;
          exported = isExported(name);
          const fields = (m[3] ?? "").split(/[\s()\[\]]+/)
            .filter((x) => /^[A-Za-z_][\w\-+*/!?<>=]*$/.test(x));
          if (fields.length) defLineNames.set(lineNo, fields.join("\0"));
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\(define-syntax\\s+${sym}`).exec(rest);
        if (m && !RACKET_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!;
          exported = isExported(name);
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((?:define|define/contract)\\s+${sym}(\\s+.*)?$`).exec(rest);
        if (m && !RACKET_KEYWORDS.has(m[1]!)) {
          const tail = (m[2] ?? "").trim();
          kind = /^\((?:lambda|case-lambda)\b/.test(tail)
            || tail.startsWith("(\u03bb") ? "function" : "const";
          name = m[1]!;
          exported = isExported(name);
        }
      }
      if (name) {
        const key = `${kind}\0${name}`;
        if (racketSeen.has(key)) {
          defLineNames.set(lineNo, name);
          name = null;
        } else racketSeen.add(key);
      }
    } else if (scheme) {
      // Scheme（.scm/.ss）：顶格 (define (name
      // args) ...) 与 (define name (lambda ...))
      // 按 function、(define name value) 按 const、
      // (define-record-type name (ctor fields...)
      // pred (field accessor)...) 按 class、
      // (define-syntax-rule (name ...) ...) 与
      // (define-syntax name ...) 按 function、
      // (define-library (foo bar) ...) 按 class
      // （末段名）登记，同名同 kind 只登记首个。
      // 导出认 (export ...) 清单（define-library
      // 内缩进 export 亦认），无 export 不导出
      // （define-library 本身导出）。let 局部、
      // 缩进 define（define-library begin 内等）
      // 与参数/字段名不登记/不算引用。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const sym = "([A-Za-z_][\\w\\-+*/!?<>=]*)";
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = new RegExp(
          `^\\((?:define|define-syntax-rule)\\s+\\(${sym}`).exec(rest);
        if (m && !SCHEME_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!;
          exported = schemeExports.has(name);
          const params = rest.slice(m[0].length);
          const close = params.indexOf(")");
          const locals = (close >= 0 ? params.slice(0, close) : params)
            .split(/[\s()\[\].]+/)
            .filter((x) => /^[A-Za-z_][\w\-+*/!?<>=]*$/.test(x)
              && !SCHEME_KEYWORDS.has(x));
          if (locals.length) defLineNames.set(lineNo, locals.join("\0"));
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\(define-record-type\\s+${sym}`).exec(rest);
        if (m && !SCHEME_KEYWORDS.has(m[1]!)) {
          kind = "class"; name = m[1]!;
          exported = schemeExports.has(name);
          const tail = rest.slice(m[0].length);
          const locals = (tail.match(/[A-Za-z_][\w\-+*/!?<>=]*/g) ?? [])
            .filter((x) => x !== name && !SCHEME_KEYWORDS.has(x));
          if (locals.length) defLineNames.set(lineNo, locals.join("\0"));
        }
      }
      if (!name && indent === 0) {
        m = /^\(define-library\s+\(([^)]*)\)/.exec(rest);
        if (m) {
          const parts = m[1]!.trim().split(/\s+/).filter(Boolean);
          const last = parts[parts.length - 1];
          if (last && /^[A-Za-z_][\w\-+]*$/.test(last)) {
            kind = "class"; name = last; exported = true;
            const others = parts.slice(0, -1);
            if (others.length) defLineNames.set(lineNo, others.join("\0"));
          }
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\(define-syntax\\s+${sym}`).exec(rest);
        if (m && !SCHEME_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!;
          exported = schemeExports.has(name);
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\(define\\s+${sym}(\\s+.*)?$`).exec(rest);
        if (m && !SCHEME_KEYWORDS.has(m[1]!)) {
          const tail = (m[2] ?? "").trim();
          kind = /^\((?:lambda|case-lambda)\b/.test(tail)
            ? "function" : "const";
          name = m[1]!;
          exported = schemeExports.has(name);
        }
      }
      if (name) {
        const key = `${kind}\0${name}`;
        if (schemeSeen.has(key)) {
          defLineNames.set(lineNo, name);
          name = null;
        } else schemeSeen.add(key);
      }
    } else if (commonLisp) {
      // Common Lisp（.lisp/.lsp；.cl 已属
      // OpenCL）：顶格 (defun/defmacro/defgeneric
      // name ...) 按 function、(defmethod name ...)
      // 按 method、(defvar/defparameter/defconstant
      // *name* ...) 按 const、(defclass/defstruct/
      // define-condition name ...) 按 class、
      // (deftype name ...) 按 type、(defpackage
      // :name ...) 按 class（包名）登记，同名同
      // kind 只登记首个。导出认 defpackage 的
      // (:export ...) 与 (export ...) 清单，无
      // 清单不导出（defpackage 本身导出）；缩进
      // 定义（let/flet 内）与参数名不登记。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const sym = "([A-Za-z_*+][\\w\\-+*/!?<>=]*)";
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = new RegExp(
          `^\\((defun|defmacro|defgeneric|defmethod)\\s+${sym}`).exec(rest);
        if (m && !COMMON_LISP_KEYWORDS.has(m[2]!.toLowerCase())) {
          kind = m[1] === "defmethod" ? "method" : "function";
          name = m[2]!;
          exported = commonLispExports.has(name);
          const tail = rest.slice(m[0].length);
          const open = tail.indexOf("(");
          const close = open >= 0 ? tail.indexOf(")", open) : -1;
          if (open >= 0) {
            const locals = tail.slice(open + 1, close >= 0 ? close : undefined)
              .split(/[\s()]+/)
              .filter((x) => /^[A-Za-z_*+][\w\-+*/!?<>=]*$/.test(x)
                && !COMMON_LISP_KEYWORDS.has(x.toLowerCase())
                && x !== name);
            if (locals.length) defLineNames.set(lineNo, locals.join("\0"));
          }
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((defclass|defstruct|define-condition)\\s+${sym}`).exec(rest);
        if (m && !COMMON_LISP_KEYWORDS.has(m[2]!.toLowerCase())) {
          kind = "class"; name = m[2]!;
          exported = commonLispExports.has(name);
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\(deftype\\s+${sym}`).exec(rest);
        if (m && !COMMON_LISP_KEYWORDS.has(m[1]!.toLowerCase())) {
          kind = "type"; name = m[1]!;
          exported = commonLispExports.has(name);
        }
      }
      if (!name && indent === 0) {
        m = /^\(defpackage\s+#?:([A-Za-z][\w\-]*)/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((?:defvar|defparameter|defconstant)\\s+${sym}`).exec(rest);
        if (m && !COMMON_LISP_KEYWORDS.has(m[1]!.toLowerCase())) {
          kind = "const"; name = m[1]!;
          exported = commonLispExports.has(name);
        }
      }
      if (name) {
        const key = `${kind}\0${name}`;
        if (commonLispSeen.has(key)) {
          defLineNames.set(lineNo, name);
          name = null;
        } else commonLispSeen.add(key);
      }
    } else if (emacsLisp) {
      // Emacs Lisp（.el）：顶格 (defun/defmacro/
      // defsubst/cl-defun/cl-defmacro/define-inline
      // name ...) 按 function、(cl-defmethod/
      // defmethod name ...) 按 method、(defvar/
      // defvar-local/defconst/defcustom name ...)
      // 按 const、(defclass/cl-defstruct/
      // define-derived-mode/define-minor-mode/
      // define-globalized-minor-mode/defgroup
      // name ...) 按 class、(cl-deftype/deftype
      // name ...) 按 type、(defalias 'name ...)
      // 按 function、(provide 'feature) 按 class
      // （feature 名）登记，同名同 kind 只登记
      // 首个；名字可含 / 与 -（acme/increment）。
      // 导出：有顶格 provide 时顶格定义全导出，
      // 无 provide 时仅 ;;;###autoload cookie
      // 紧邻前一行的定义导出（provide 本身恒
      // 导出）；缩进定义与参数名不登记。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const sym = "([A-Za-z_*+][\\w\\-+*/!?<>=]*)";
      const isExported = () => emacsLispProvide
        || emacsLispAutoloadLines.has(lineNo);
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = new RegExp(
          `^\\((defun|defmacro|defsubst|cl-defun|cl-defmacro|define-inline|cl-defmethod|defmethod)\\s+${sym}`).exec(rest);
        if (m && !EMACS_LISP_KEYWORDS.has(m[2]!)) {
          kind = m[1]!.endsWith("defmethod") ? "method" : "function";
          name = m[2]!;
          exported = isExported();
          const tail = rest.slice(m[0].length);
          const open = tail.indexOf("(");
          const close = open >= 0 ? tail.indexOf(")", open) : -1;
          if (open >= 0) {
            const locals = tail.slice(open + 1, close >= 0 ? close : undefined)
              .split(/[\s()]+/)
              .filter((x) => /^[A-Za-z_*+][\w\-+*/!?<>=]*$/.test(x)
                && !EMACS_LISP_KEYWORDS.has(x)
                && x !== name);
            if (locals.length) defLineNames.set(lineNo, locals.join("\0"));
          }
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((?:defclass|cl-defstruct|define-derived-mode|define-minor-mode|define-globalized-minor-mode|defgroup)\\s+${sym}`).exec(rest);
        if (m && !EMACS_LISP_KEYWORDS.has(m[1]!)) {
          kind = "class"; name = m[1]!;
          exported = isExported();
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\((?:cl-deftype|deftype)\\s+${sym}`).exec(rest);
        if (m && !EMACS_LISP_KEYWORDS.has(m[1]!)) {
          kind = "type"; name = m[1]!;
          exported = isExported();
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\(defalias\\s+'${sym}`).exec(rest);
        if (m && !EMACS_LISP_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!;
          exported = isExported();
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\(provide\\s+'${sym}`).exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((?:defvar|defvar-local|defconst|defcustom)\\s+${sym}`).exec(rest);
        if (m && !EMACS_LISP_KEYWORDS.has(m[1]!)) {
          kind = "const"; name = m[1]!;
          exported = isExported();
        }
      }
      if (name) {
        const key = `${kind}\0${name}`;
        if (emacsLispSeen.has(key)) {
          defLineNames.set(lineNo, name);
          name = null;
        } else emacsLispSeen.add(key);
      }
    } else if (fennel) {
      // Fennel（.fnl）：顶格 (fn/lambda/λ name
      // [params] ...) 与 (macro name [params]
      // ...) 按 function 登记，name 可为多重
      // 符号 M.foo/M:foo（登记末段、字段定义
      // 导出）；(local/var/global name value)
      // 按 const 登记、value 为匿名 fn/lambda/
      // λ/#(...) 时按 function；解构
      // (local {: a :b c} ...) / (local [x y]
      // ...) 逐名按 const 登记。同名同 kind
      // 只登记首个；缩进定义、参数名不登记。
      // 导出：末尾导出表内名字、多重符号字段
      // 定义与 global 定义导出，其余不导出。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const sym = "([A-Za-z_][\\w\\-?!]*)";
      const addDef = (n: string, k: SymbolKind, exp: boolean) => {
        if (FENNEL_KEYWORDS.has(n)) return;
        const key = `${k}\0${n}`;
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (fennelSeen.has(key) || defs.length >= MAX_DEFS_PER_FILE) return;
        fennelSeen.add(key);
        defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
      };
      const skipParams = (tail: string) => {
        const open = tail.indexOf("[");
        const close = open >= 0 ? tail.indexOf("]", open) : -1;
        if (open < 0) return;
        const locals = tail.slice(open + 1, close >= 0 ? close : undefined)
          .split(/[\s()[\]{}]+/)
          .filter((x) => /^[A-Za-z_][\w\-?!]*$/.test(x)
            && !FENNEL_KEYWORDS.has(x));
        if (locals.length) {
          const prior = defLineNames.get(lineNo);
          defLineNames.set(lineNo,
            prior ? `${prior}\0${locals.join("\0")}` : locals.join("\0"));
        }
      };
      if (indent === 0) {
        let m = new RegExp(
          `^\\((?:fn|lambda|λ|macro)\\s+${sym}((?:\\s*[.:]${sym})*)\\s*(?=\\[|\\{)`).exec(rest);
        if (m) {
          const multi = m[2]!.trim() !== "";
          const leaf = multi
            ? m[2]!.split(/[.:]/).filter(Boolean).pop()! : m[1]!;
          addDef(leaf, "function", multi || fennelExports.has(leaf));
          if (multi) {
            const prior = defLineNames.get(lineNo);
            defLineNames.set(lineNo, prior ? `${prior}\0${m[1]!}` : m[1]!);
          }
          skipParams(rest.slice(m[0].length));
        } else if ((m = new RegExp(
          `^\\((local|var|global)\\s+${sym}\\s+(.*)$`).exec(rest))) {
          const value = m[3]!.trimStart();
          const isFn = /^\(\s*(?:fn|lambda|λ)\s*\[/.test(value)
            || value.startsWith("#(");
          addDef(m[2]!, isFn ? "function" : "const",
            m[1] === "global" || fennelExports.has(m[2]!));
          if (isFn) skipParams(value);
        } else if ((m = /^\((local|var|global)\s+([[{])([^\]}]*)/.exec(rest))) {
          const toks = m[3]!.split(/[\s,]+/).filter(Boolean);
          for (let i = 0; i < toks.length; i++) {
            const t = toks[i]!;
            if (t === ":" || t === "&" || /^:[A-Za-z_]/.test(t)) {
              const nx = toks[i + 1];
              if (nx && /^[A-Za-z_][\w\-?!]*$/.test(nx)) {
                addDef(nx, "const",
                  m[1] === "global" || fennelExports.has(nx));
                i++;
              }
            } else if (/^[A-Za-z_][\w\-?!]*$/.test(t)) {
              addDef(t, "const",
                m[1] === "global" || fennelExports.has(t));
            }
          }
        }
      }
    } else if (janet) {
      // Janet（.janet）：顶格 (defn/defn-/
      // defmacro/defmacro- name [params] ...)
      // 按 function 登记；(def/def-/var/var-/
      // defglobal/defdyn name value) 按 const
      // 登记、value 为匿名 (fn [params] ...)
      // 或 |( ...) 短函数时按 function；解构
      // (def {:a a} ...) / (def [x y] ...)
      // 逐名按 const 登记。同名同 kind 只
      // 登记首个；缩进定义、参数名不登记。
      // 导出认默认公开，- 后缀形式与
      // :private 元数据不导出。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const sym = "(\\*?[A-Za-z_][\\w\\-?!*+]*)";
      const addDef = (n: string, k: SymbolKind, exp: boolean) => {
        if (JANET_KEYWORDS.has(n)) return;
        const key = `${k}\0${n}`;
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (janetSeen.has(key) || defs.length >= MAX_DEFS_PER_FILE) return;
        janetSeen.add(key);
        defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
      };
      const skipParams = (tail: string) => {
        const open = tail.indexOf("[");
        const close = open >= 0 ? tail.indexOf("]", open) : -1;
        if (open < 0) return;
        const locals = tail.slice(open + 1, close >= 0 ? close : undefined)
          .split(/[\s()[\]{}]+/)
          .filter((x) => /^\*?[A-Za-z_][\w\-?!*+]*$/.test(x)
            && !JANET_KEYWORDS.has(x));
        if (locals.length) {
          const prior = defLineNames.get(lineNo);
          defLineNames.set(lineNo,
            prior ? `${prior}\0${locals.join("\0")}` : locals.join("\0"));
        }
      };
      if (indent === 0) {
        let m = new RegExp(
          `^\\((defn-|defn|defmacro-|defmacro)\\s+${sym}\\b(.*)$`).exec(rest);
        if (m) {
          const headSeg = m[3]!.split("[")[0]!;
          addDef(m[2]!, "function",
            !m[1]!.endsWith("-") && !/:private\b/.test(headSeg));
          skipParams(m[3]!);
        } else if ((m = new RegExp(
          `^\\((def-|def|var-|var|defglobal|defdyn)\\s+${sym}\\s+(.*)$`).exec(rest))) {
          let value = m[3]!.trimStart();
          let priv = m[1]!.endsWith("-");
          while (/^:[A-Za-z][\w-]*\s+/.test(value)) {
            if (/^:private\b/.test(value)) priv = true;
            value = value.replace(/^:[A-Za-z][\w-]*\s+/, "");
          }
          const isFn = /^\(\s*fn\s+(?:[A-Za-z_][\w\-?!*+]*\s+)?\[/.test(value)
            || value.startsWith("|(");
          addDef(m[2]!, isFn ? "function" : "const", !priv);
          if (isFn) skipParams(value);
        } else if ((m = /^\((def-|def|var-|var)\s+([[{])([^\]}]*)/.exec(rest))) {
          const toks = m[3]!.split(/[\s,]+/).filter(Boolean);
          for (let i = 0; i < toks.length; i++) {
            const t = toks[i]!;
            if (/^:[A-Za-z_]/.test(t)) {
              const nx = toks[i + 1];
              if (nx && /^[A-Za-z_][\w\-?!*+]*$/.test(nx)) {
                addDef(nx, "const", !m[1]!.endsWith("-"));
                i++;
              }
            } else if (/^[A-Za-z_][\w\-?!*+]*$/.test(t)) {
              addDef(t, "const", !m[1]!.endsWith("-"));
            }
          }
        }
      }
    } else if (hy) {
      // Hy（.hy）：顶格 (defn/defn/a/defmacro/
      // defreader [装饰器] name [params] ...)
      // 按 function 登记；(defclass [装饰器]
      // Name [基类] ...) 按 class 登记、块内
      // 缩进 (defn method [self] ...) 按
      // method 登记；(setv/setx name value)
      // 按 const 登记、value 为匿名 (fn
      // [params] ...) / (fn/a ...) 时按
      // function，解构 (setv [a b] ...)
      // 逐名按 const 登记。同名同 kind 只
      // 登记首个；函数内缩进定义与参数名
      // 不登记。导出认 (export [name ...])
      // 清单，无清单按 Python 约定下划线
      // 前缀不导出（方法同口径）。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const delta = (line.match(/[(\[{]/g) ?? []).length
        - (line.match(/[)\]}]/g) ?? []).length;
      const inClass = hyClassDepth !== null && hyClassDepth > 0;
      const sym = "(\\*?[A-Za-z_][\\w\\-?!*+]*)";
      const exportedOf = (n: string) => hyExports
        ? hyExports.has(n) : !n.startsWith("_");
      const addDef = (n: string, k: SymbolKind, exp: boolean) => {
        if (HY_KEYWORDS.has(n)) return;
        const key = `${k}\0${n}`;
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (hySeen.has(key) || defs.length >= MAX_DEFS_PER_FILE) return;
        hySeen.add(key);
        defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
      };
      const skipParams = (tail: string) => {
        const open = tail.indexOf("[");
        const close = open >= 0 ? tail.indexOf("]", open) : -1;
        if (open < 0) return;
        const locals = tail.slice(open + 1, close >= 0 ? close : undefined)
          .split(/[\s()[\]{}]+/)
          .filter((x) => /^\*?[A-Za-z_][\w\-?!*+]*$/.test(x)
            && !HY_KEYWORDS.has(x));
        if (locals.length) {
          const prior = defLineNames.get(lineNo);
          defLineNames.set(lineNo,
            prior ? `${prior}\0${locals.join("\0")}` : locals.join("\0"));
        }
      };
      const deco = "(?:\\[[^\\]]*\\]\\s*)?";
      let m: RegExpExecArray | null = null;
      if (indent === 0
        && (m = new RegExp(
          `^\\((?:defn/a|defn|defmacro|defreader)\\s+${deco}${sym}\\b(.*)$`)
          .exec(rest))) {
        addDef(m[1]!, "function", exportedOf(m[1]!));
        skipParams(m[2]!);
      } else if (indent === 0
        && (m = new RegExp(
          `^\\(defclass\\s+${deco}${sym}\\b(.*)$`).exec(rest))) {
        addDef(m[1]!, "class", exportedOf(m[1]!));
        hyClassDepth = 0;
        skipParams(m[2]!);
      } else if (inClass && indent > 0
        && (m = new RegExp(
          `^\\((?:defn/a|defn)\\s+${deco}${sym}\\b(.*)$`).exec(rest))) {
        addDef(m[1]!, "method", !m[1]!.startsWith("_")
          || m[1]!.startsWith("__"));
        skipParams(m[2]!);
      } else if (indent === 0
        && (m = new RegExp(
          `^\\((?:setv|setx)\\s+${sym}\\s+(.*)$`).exec(rest))) {
        const value = m[2]!.trimStart();
        const isFn = /^\(\s*(?:fn\/a|fn)\s+\[/.test(value);
        addDef(m[1]!, isFn ? "function" : "const", exportedOf(m[1]!));
        if (isFn) skipParams(value);
      } else if (indent === 0
        && (m = /^\((?:setv|setx)\s+\[([^\]]*)\]/.exec(rest))) {
        for (const t of m[1]!.split(/[\s,]+/).filter(Boolean)) {
          if (/^[A-Za-z_][\w\-?!*+]*$/.test(t)) {
            addDef(t, "const", exportedOf(t));
          }
        }
      }
      if (hyClassDepth !== null) {
        hyClassDepth += delta;
        if (hyClassDepth <= 0) hyClassDepth = null;
      }
    } else if (clojure) {
      // Clojure：顶格 (ns ...) 末段按 class、defrecord/deftype
      // 按 class、defprotocol/definterface 按 interface（块内
      // 缩进签名按 method）、defn/defmacro/definline/defmulti/
      // deftest 按 function、defmethod 按 method（同名多派发
      // 只登记首个）、def/defonce 按 const 登记；导出认默认
      // 公开，defn-、^:private 元数据与 {:private true}
      // 属性表不算。缩进 def（let/comment 内）与匿名 fn 不登记。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const delta = (line.match(/[(\[{]/g) ?? []).length
        - (line.match(/[)\]}]/g) ?? []).length;
      const inProtocol = clojureProtocolDepth !== null && clojureProtocolDepth > 0;
      const meta = "(?:\\^:private\\s+|\\^[A-Za-z][\\w.-]*\\s+|\\^\\{[^}]*\\}\\s+)*";
      const sym = "([A-Za-z_*+][\\w*+!?'<>=-]*)";
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = /^\(ns\s+(?:\^:?[\w.-]+\s+|\^\{[^}]*\}\s+)*([A-Za-z][\w.-]*)/.exec(rest);
        if (m) { kind = "class"; name = m[1]!.split(".").pop()!; exported = true; }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\((defrecord|deftype)\\s+${meta}([A-Za-z][\\w-]*)`).exec(rest);
        if (m) {
          kind = "class"; name = m[2]!;
          exported = !rest.slice(0, rest.indexOf(name)).includes(":private");
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(`^\\((defprotocol|definterface)\\s+${meta}([A-Za-z][\\w-]*)`).exec(rest);
        if (m) {
          kind = "interface"; name = m[2]!;
          exported = !rest.slice(0, rest.indexOf(name)).includes(":private");
          clojureProtocolDepth = 0;
        }
      }
      if (!name && indent === 0) {
        m = new RegExp(
          `^\\((defn-|defn|defmacro|definline|defmulti|defmethod|deftest|defonce|def)\\s+${meta}${sym}`,
        ).exec(rest);
        if (m && !CLOJURE_KEYWORDS.has(m[2]!)) {
          const head = m[1]!;
          const after = rest.slice(m[0].length);
          const priv = head === "defn-"
            || rest.slice(0, rest.indexOf(m[2]!)).includes(":private")
            || /^\s*\{[^}]*:private\s+true/.test(after);
          if (head === "defmethod" || head === "defmulti") {
            if (!clojureSeen.has(m[2]!)) {
              clojureSeen.add(m[2]!);
              kind = head === "defmethod" ? "method" : "function";
              name = m[2]!; exported = !priv;
            } else {
              defLineNames.set(lineNo, m[2]!);
            }
          } else {
            kind = head === "def" || head === "defonce" ? "const" : "function";
            name = m[2]!; exported = !priv;
          }
        }
      }
      if (!name && indent > 0 && inProtocol) {
        m = /^\(([a-z][\w*+!?'<>=-]*)\s*(?:\[|\()/.exec(rest);
        if (m && !CLOJURE_KEYWORDS.has(m[1]!)) {
          kind = "method"; name = m[1]!; exported = true;
        }
      }
      if (name) {
        // 定义行上的字段/参数名不算引用（defrecord [size label]
        // 的 label、defn [helper] 的 helper）。
        const bracket = /\[([^\]]*)\]/.exec(rest.slice(rest.indexOf(name) + name.length));
        if (bracket) {
          const locals = bracket[1]!.split(/[\s,]+/).filter(Boolean);
          if (locals.length) defLineNames.set(lineNo, locals.join("\0"));
        }
      }
      if (clojureProtocolDepth !== null) {
        clojureProtocolDepth += delta;
        if (clojureProtocolDepth <= 0) clojureProtocolDepth = null;
      }
    } else if (haskell) {
      // Haskell：module 末段（class）认导出；data/newtype（class）/
      // type（type，含 family）/class（interface，上下文 =>
      // 后取类名）；顶格方程 name args = 按 function、name =
      // 按 const 登记，同名多方程只登记首个，签名行本身不登记；
      // class 块内缩进签名按 method 登记。导出认 module 导出
      // 清单（class 方法另认 ClassName(..)），无清单全导出、
      // 无 module 头只导出 main。data 构造器/记录字段、instance
      // 方法实现、运算符定义、where 局部绑定不冒充定义。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const isExported = (n: string) => haskellExports === null || haskellExports.has(n);
      if (indent === 0 && rest.trim()) {
        if (/^class\b/.test(rest)) haskellContext = "class";
        else if (/^instance\b/.test(rest)) haskellContext = "instance";
        else if (/^(?:data|newtype)\b/.test(rest)) haskellContext = "data";
        else haskellContext = null;
      }
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = /^module\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)\b/.exec(rest);
        if (m) { kind = "class"; name = m[1]!.split(".").pop()!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^(?:data|newtype)(?:\s+family)?\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = isExported(name); }
      }
      if (!name && indent === 0) {
        m = /^type(?:\s+family)?\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = isExported(name); }
      }
      if (!name && indent === 0) {
        m = /^class\s+(?:.*=>\s*)?([A-Z][\w']*)\b/.exec(rest);
        if (m) {
          kind = "interface"; name = m[1]!; exported = isExported(name);
          haskellClassName = name;
        }
      }
      if (!name && indent > 0 && haskellContext === "class") {
        m = /^([a-z_][\w']*)\s*::/.exec(rest);
        if (m && !HASKELL_KEYWORDS.has(m[1]!) && !haskellSeen.has(m[1]!)) {
          haskellSeen.add(m[1]!);
          kind = "method"; name = m[1]!;
          exported = isExported(name)
            || (haskellClassName !== null && haskellExportAllOf.has(haskellClassName));
        }
      }
      if (!name && indent === 0) {
        m = /^([a-z_][\w']*)(.*)$/.exec(rest);
        if (m && !HASKELL_KEYWORDS.has(m[1]!) && !haskellSeen.has(m[1]!)) {
          const tail = m[2]!;
          // 方程须有顶层 =（==/<=/>=//= 不算），签名 :: 不登记；
          // 守卫方程首行无 = 时不猜（残余）。
          const eq = /(?:^|\s)=(?![=>])/.exec(tail);
          if (eq && !/^\s*::/.test(tail)) {
            haskellSeen.add(m[1]!);
            const args = tail.slice(0, eq.index).trim();
            kind = args ? "function" : "const";
            name = m[1]!; exported = isExported(name);
          }
        }
      }
    } else if (erlang) {
      // Erlang：-module（class）认导出；顶格函数头 name(...) ->
      // （含 when 守卫）按 function 登记，同名多子句只登记首个，
      // exported 认 -export 清单/export_all；-record/-type/-opaque
      // 按 type 登记，exported 认 -export_type；-define 按 const
      // 登记（不导出）；-callback 按 function 认导出。匿名 fun、
      // 记录字段、-spec 行不冒充定义；多行函数头未做。
      const rest = line.trimStart();
      let m = /^-module\(\s*([a-z][\w@]*)\s*\)\s*\./.exec(rest);
      if (m) { kind = "class"; name = m[1]!; exported = true; }
      if (!name) {
        m = /^-record\(\s*([a-z][\w@]*)\s*,/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = erlangExportTypes.has(name); }
      }
      if (!name) {
        m = /^-(?:type|opaque)\s+([a-z][\w@]*)\s*\(/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = erlangExportTypes.has(name); }
      }
      if (!name) {
        m = /^-define\(\s*([A-Z_]\w*)\b/.exec(rest);
        if (m) { kind = "const"; name = m[1]!; exported = false; }
      }
      if (!name) {
        m = /^-callback\s+([a-z][\w@]*)\s*\(/.exec(rest);
        if (m) { kind = "function"; name = m[1]!; exported = true; }
      }
      if (!name && line === rest) {
        m = /^([a-z][\w@]*)\s*\(.*\)\s*(?:when\b.*)?->/.exec(rest);
        if (m && !ERLANG_KEYWORDS.has(m[1]!) && !erlangSeenFn.has(m[1]!)) {
          erlangSeenFn.add(m[1]!);
          kind = "function"; name = m[1]!;
          exported = erlangExportAll || erlangExports.has(name);
        }
      }
    } else if (elixir) {
      // Elixir：defmodule（class）/defprotocol（interface）末段登记，
      // def/defmacro/defguard/defdelegate 认导出，defp/defmacrop/
      // defguardp 不算；函数名 ?/! 后缀按裸名登记，守卫与 do: 单行
      // 形态认。@type/@opaque 认导出、@typep 不算；模块属性赋值
      // 按 const 登记（不导出，@doc/@spec/@impl 等已知属性不登记）；
      // defimpl/结构体字段/匿名函数/运算符 def 不冒充定义。
      const rest = line.trimStart();
      let m = /^defmodule\s+([A-Z]\w*(?:\.[A-Z]\w*)*)\b/.exec(rest);
      if (m) { kind = "class"; name = m[1]!.split(".").pop()!; exported = true; }
      if (!name) {
        m = /^defprotocol\s+([A-Z]\w*(?:\.[A-Z]\w*)*)\b/.exec(rest);
        if (m) { kind = "interface"; name = m[1]!.split(".").pop()!; exported = true; }
      }
      if (!name) {
        m = /^(defp|defmacrop|defguardp|def|defmacro|defguard|defdelegate)\s+([a-z_]\w*)[?!]?\s*(?:\(|,|\s+when\b|\s+do\b|$)/.exec(rest);
        if (m && !ELIXIR_KEYWORDS.has(m[2]!)) {
          kind = "function"; name = m[2]!;
          exported = !m[1]!.endsWith("p");
        }
      }
      if (!name) {
        m = /^@(typep|type|opaque)\s+([a-z_]\w*)\b/.exec(rest);
        if (m) { kind = "type"; name = m[2]!; exported = m[1] !== "typep"; }
      }
      if (!name) {
        m = /^@([a-z_]\w*)\s+(?![\s:])(.+)$/.exec(rest);
        const knownAttrs = new Set([
          "moduledoc", "doc", "spec", "callback", "macrocallback", "impl",
          "behaviour", "derive", "compile", "external_resource", "before_compile",
          "after_compile", "on_definition", "on_load", "vsn", "deprecated",
          "enforce_keys", "optional_callbacks", "typedoc", "type", "typep", "opaque",
        ]);
        if (m && !knownAttrs.has(m[1]!) && !/^::/.test(m[2]!)) {
          kind = "const"; name = m[1]!; exported = false;
        }
      }
    } else if (lua) {
      // Lua：全局 function 与表方法（function T.m / T:m、
      // T.m = function）认导出，local function / local 名 =
      // function 不算；全大写赋值（含 local <const>）按 const
      // 计。表构造字段函数 { run = function() end }、匿名
      // 函数、元表类模拟不登记；裸调用 helper() 不冒充定义。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      let m = /^local\s+function\s+([A-Za-z_]\w*)\s*\(/.exec(rest);
      if (m) { kind = "function"; name = m[1]!; exported = false; }
      if (!name) {
        m = /^function\s+[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*[.:]([A-Za-z_]\w*)\s*\(/.exec(rest);
        if (m) { kind = "method"; name = m[1]!; exported = true; }
      }
      if (!name) {
        m = /^function\s+([A-Za-z_]\w*)\s*\(/.exec(rest);
        if (m) { kind = "function"; name = m[1]!; exported = true; }
      }
      if (!name) {
        m = /^local\s+([A-Za-z_]\w*)\s*=\s*function\s*\(/.exec(rest);
        if (m) { kind = "function"; name = m[1]!; exported = false; }
      }
      if (!name) {
        m = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\.([A-Za-z_]\w*)\s*=\s*function\s*\(/.exec(rest);
        if (m) { kind = "method"; name = m[1]!; exported = true; }
      }
      if (!name && indent === 0) {
        m = /^([A-Za-z_]\w*)\s*=\s*function\s*\(/.exec(rest);
        if (m && !LUA_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!; exported = true;
        }
      }
      if (!name) {
        m = /^(local\s+)?([A-Z][A-Z0-9_]*)\s*(?:<const>)?\s*=(?!=)/.exec(rest);
        if (m && (m[1] || indent === 0)) {
          kind = "const"; name = m[2]!; exported = !m[1];
        }
      }
    } else if (dart) {
      // Dart：导出认非下划线开头（下划线为库私有）。注解先剥；
      // 类/mixin/extension（class）、枚举、typedef、函数（顶层）/
      // 方法（缩进，含构造器/getter/setter）、顶层 const/final 与
      // static const（const）。枚举值、字段、运算符、闭包不登记；
      // 裸调用 helper(); 无返回类型佐证不冒充定义。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent)
        .replace(/^(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s+)+/, "");
      const pub = (n: string) => !n.startsWith("_");
      let m = /^(?:(?:abstract|sealed|base|final|interface)\s+)*(?:class|mixin(?:\s+class)?)\s+([A-Za-z_]\w*)/.exec(rest);
      if (m) { kind = "class"; name = m[1]!; exported = pub(name); }
      if (!name) {
        m = /^extension\s+(?:type\s+)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*(?:\(|on\b)/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = pub(name); }
      }
      if (!name) {
        m = /^enum\s+([A-Za-z_]\w*)/.exec(rest);
        if (m) { kind = "enum"; name = m[1]!; exported = pub(name); }
      }
      if (!name) {
        m = /^typedef\s+(?:[A-Za-z_][\w.]*(?:<[^;{}()]*>)?\??\s+)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*(?:=|\()/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = pub(name); }
      }
      if (!name) {
        // static const / 顶层 const·final 按 const 登记。
        m = /^(?:static\s+)?(?:const|final)\s+(?:[A-Za-z_][\w.]*(?:<[^;{}()]*>)?\??\s+)?([A-Za-z_]\w*)\s*(?:=|;)/.exec(rest);
        if (m && (indent === 0 || /^static\b/.test(rest))) {
          kind = "const"; name = m[1]!; exported = pub(name);
        }
      }
      if (!name) {
        // getter/setter：[static] 类型 get 名 / set 名(参数)。
        m = /^(?:static\s+)?(?:[A-Za-z_][\w.]*(?:<[^;{}()]*>)?\??\s+)?(get|set)\s+([A-Za-z_]\w*)\s*(?:\(|=>|\{|;|$)/.exec(rest);
        if (m && indent > 0) { kind = "method"; name = m[2]!; exported = pub(name); }
      }
      if (!name) {
        // 函数/方法：[static] [返回类型] 名[类型参数](参数) 后跟
        // {、=>、; 或 async/sync*。返回类型可为泛型/可空/函数类型名。
        m = /^(?:static\s+)?(?:external\s+)?(?:factory\s+)?([A-Za-z_][\w.]*(?:<[^;{}()]*>)?\??)\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\((?:[^;()]|\{[^}]*\}|\[[^\]]*\])*\)\s*(?:async\*?\s*)?(?:\{|=>|;|:|$)/.exec(rest);
        if (m && !DART_KEYWORDS.has(m[2]!)) {
          kind = indent > 0 ? "method" : "function"; name = m[2]!;
          exported = pub(name);
        }
      }
      if (!name && indent > 0) {
        // 构造器：大写名[.命名](参数) 后跟 {、;、: 或 =（重定向）。
        m = /^(?:const\s+|factory\s+)?([A-Z]\w*)(?:\.[A-Za-z_]\w*)?\s*\([^;{}]*\)\s*(?:\{|;|:|=|$)/.exec(rest);
        if (m) { kind = "method"; name = m[1]!; exported = pub(name); }
      }
    } else if (scala) {
      // Scala：默认可见即导出，private/protected（含 [this]/[x]
      // 作用域限定）不算。注解先剥；缩进 def 按方法计，顶层
      // def 按函数计；顶层与 final 的 val/var 按 const 计（类内
      // 普通 val/var 与局部变量不登记），given 命名实例按 const
      // 计，extension 同行 def 按方法计；枚举 case、运算符 def、
      // 模式 val (a, b) 不登记。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent)
        .replace(/^(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s+)+/, "");
      const mods = "((?:(?:(?:private|protected)(?:\\[[^\\]]*\\])?|sealed|final|abstract|case|opaque|open|inline|transparent|lazy|override|implicit|infix|erased)\\s+)*)";
      const notExported = (modText: string) => /\b(?:private|protected)\b/.test(modText);
      let m = new RegExp(`^${mods}enum\\s+([A-Za-z_]\\w*)`).exec(rest);
      if (m) { kind = "enum"; name = m[2]!; exported = !notExported(m[1]!); }
      if (!name) {
        m = new RegExp(`^${mods}trait\\s+([A-Za-z_]\\w*)`).exec(rest);
        if (m) { kind = "interface"; name = m[2]!; exported = !notExported(m[1]!); }
      }
      if (!name) {
        m = new RegExp(`^${mods}(?:class|object)\\s+([A-Za-z_]\\w*)`).exec(rest);
        if (m) { kind = "class"; name = m[2]!; exported = !notExported(m[1]!); }
      }
      if (!name) {
        m = new RegExp(`^${mods}type\\s+([A-Za-z_]\\w*)\\s*(?:\\[[^\\]]*\\])?\\s*(?:=|:|$)`).exec(rest);
        if (m) { kind = "type"; name = m[2]!; exported = !notExported(m[1]!); }
      }
      if (!name) {
        m = /^extension\b.*\bdef\s+([A-Za-z_]\w*)\s*(?:\[|\(|:)/.exec(rest);
        if (m) { kind = "method"; name = m[1]!; exported = true; }
      }
      if (!name) {
        m = new RegExp(`^${mods}def\\s+([A-Za-z_]\\w*)(?:_=)?\\s*(?:\\[[^\\]]*\\])?\\s*(?:\\(|:|=|$)`).exec(rest);
        if (m) {
          kind = indent > 0 ? "method" : "function"; name = m[2]!;
          exported = !notExported(m[1]!);
        }
      }
      if (!name) {
        m = new RegExp(`^${mods}given\\s+([A-Za-z_]\\w*)\\s*:`).exec(rest);
        if (m) { kind = "const"; name = m[2]!; exported = !notExported(m[1]!); }
      }
      if (!name) {
        m = new RegExp(`^${mods}(?:val|var)\\s+([A-Za-z_]\\w*)\\s*(?::|=)`).exec(rest);
        if (m && (indent === 0 || /\bfinal\b/.test(m[1]!))) {
          kind = "const"; name = m[2]!; exported = !notExported(m[1]!);
        }
      }
    } else if (swift) {
      // Swift：导出认 public/open（internal 默认不算）。属性
      // @MainActor 等先剥；缩进 func 按方法计，init/deinit/
      // subscript 按方法计，顶层 let/var 与 static/class 存储
      // 属性按 const 计（实例属性、枚举 case、运算符函数、
      // 闭包不登记）；extension 行本身不登记，内里方法照常认。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent)
        .replace(/^(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s+)+/, "");
      const mods = "((?:(?:public|private|fileprivate|internal|open|final|override|static|class|weak|unowned|lazy|mutating|nonmutating|required|convenience|dynamic|optional|indirect|prefix|postfix|infix)\\s+)*)";
      let m = new RegExp(`^${mods}typealias\\s+([A-Za-z_]\\w*)`).exec(rest);
      if (m) { kind = "type"; name = m[2]!; exported = /\b(?:public|open)\b/.test(m[1]!); }
      if (!name) {
        m = new RegExp(`^${mods}protocol\\s+([A-Za-z_]\\w*)`).exec(rest);
        if (m) { kind = "interface"; name = m[2]!; exported = /\b(?:public|open)\b/.test(m[1]!); }
      }
      if (!name) {
        m = new RegExp(`^${mods}enum\\s+([A-Za-z_]\\w*)`).exec(rest);
        if (m) { kind = "enum"; name = m[2]!; exported = /\b(?:public|open)\b/.test(m[1]!); }
      }
      if (!name) {
        m = new RegExp(`^${mods}(?:struct|actor|class)\\s+([A-Za-z_]\\w*)`).exec(rest);
        if (m && !/^(?:func|var|let)$/.test(m[2]!)) {
          kind = "class"; name = m[2]!; exported = /\b(?:public|open)\b/.test(m[1]!);
        }
      }
      if (!name) {
        m = new RegExp(`^${mods}func\\s+([A-Za-z_]\\w*)\\s*(?:<[^>]*>)?\\s*\\(`).exec(rest);
        if (m) {
          kind = indent > 0 ? "method" : "function"; name = m[2]!;
          exported = /\b(?:public|open)\b/.test(m[1]!);
        }
      }
      if (!name) {
        m = new RegExp(`^${mods}(init|deinit|subscript)\\s*[?!]?\\s*\\(`).exec(rest);
        if (m) {
          kind = "method"; name = m[2]!;
          exported = /\b(?:public|open)\b/.test(m[1]!);
        }
      }
      if (!name) {
        m = new RegExp(`^${mods}(?:let|var)\\s+([A-Za-z_]\\w*)\\b`).exec(rest);
        if (m && (indent === 0 || /\b(?:static|class)\b/.test(m[1]!))) {
          kind = "const"; name = m[2]!;
          exported = /\b(?:public|open)\b/.test(m[1]!);
        }
      }
    } else if (ruby) {
      // Ruby：class/module（class）/def/常量赋值默认导出，
      // private def/protected def 不算导出（可见性段追踪未做）；
      // 缩进 def 按方法计，def self.x 单例方法同样计方法，
      // 方法名 ?/!/= 后缀按裸名登记；attr_accessor/reader/writer
      // 符号逐个登记方法；class << self、define_method/alias、
      // 运算符方法不登记。符号在剥离层已去掉，attr 行从原文抽。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      let m = /^\s*(class|module)\s+([A-Z]\w*)/.exec(line);
      if (m) { kind = "class"; name = m[2]!; exported = true; }
      if (!name) {
        m = /^\s*(private|protected)?\s*def\s+(?:(?:self|[A-Z]\w*)\.)?([A-Za-z_]\w*)[?!=]?\s*(?:\(|=|\s|$)/.exec(line);
        if (m && !RUBY_KEYWORDS.has(m[2]!)) {
          kind = indent > 0 ? "method" : "function"; name = m[2]!;
          exported = !m[1];
        }
      }
      if (!name) {
        m = /^\s*([A-Z]\w*)\s*=(?![=>~])/.exec(line);
        if (m) { kind = "const"; name = m[1]!; exported = true; }
      }
      if (!name && /^\s*attr_(?:accessor|reader|writer)\b/.test(line)) {
        const raw = rawLines[idx]!;
        for (const sym of raw.matchAll(/:([A-Za-z_]\w*)/g)) {
          if (defs.length < MAX_DEFS_PER_FILE) {
            defs.push({ name: sym[1]!, kind: "method", file, line: lineNo, exported: true });
          }
        }
        defLineNames.set(lineNo, "");
      }
    } else if (php) {
      // PHP：顶层类/接口/trait（class）/枚举/函数/const 默认导出；
      // 缩进 function 按方法计，方法与类 const 无修饰默认 public、
      // private/protected 不算导出。属性 #[Attr] 先剥；匿名类
      // new class、闭包 function ($x)、箭头 fn、枚举 case、属性与
      // 构造器提升参数不登记。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.replace(/^\s*(?:#\[[^\]]*\]\s*)+/, " ");
      let m = /^\s*(?:(?:abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+([A-Za-z_]\w*)/.exec(rest);
      if (m) {
        kind = m[1] === "interface" ? "interface" : m[1] === "enum" ? "enum" : "class";
        name = m[2]!; exported = true;
      }
      if (!name) {
        m = /^\s*((?:(?:public|private|protected|final)\s+)*)const\s+([A-Za-z_]\w*)\s*=/.exec(rest);
        if (m) {
          kind = "const"; name = m[2]!;
          exported = !/\b(?:private|protected)\b/.test(m[1]!);
        }
      }
      if (!name) {
        m = /^\s*((?:(?:public|private|protected|abstract|final|static)\s+)*)function\s+&?\s*([A-Za-z_]\w*)\s*\(/.exec(rest);
        if (m) {
          kind = indent > 0 ? "method" : "function"; name = m[2]!;
          exported = indent === 0 || !/\b(?:private|protected)\b/.test(m[1]!);
        }
      }
    } else if (csharp) {
      // C#：导出 = public 修饰。特性 [Attr] 先剥。方法须有返回类型、
      // 构造器须带修饰符，裸调用 Helper(); 不冒充定义；属性/事件/
      // 索引器/运算符、枚举成员未做。逐字标识符 @class 已在剥离层
      // 去 @，按裸名登记。
      const rest = line.replace(/^\s*(?:\[[^\]]*\]\s*)+/, " ");
      const mods = "(?:(?:public|private|protected|internal|static|abstract|virtual|override|sealed|async|partial|readonly|ref|unsafe|extern|new|volatile|required|file)\\s+)*";
      const type = "[A-Za-z_][\\w.]*(?:<[^;{}()]*>)?(?:\\[\\])*\\??";
      let m = new RegExp(`^\\s*(${mods})(class|interface|enum|struct)\\s+([A-Za-z_]\\w*)`).exec(rest);
      if (m) {
        kind = m[2] === "struct" ? "class" : m[2] as SymbolKind;
        name = m[3]!; exported = /\bpublic\b/.test(m[1]!);
      }
      if (!name) {
        m = new RegExp(`^\\s*(${mods})record\\s+(?:class\\s+|struct\\s+)?([A-Za-z_]\\w*)`).exec(rest);
        if (m) { kind = "class"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!); }
      }
      if (!name) {
        m = new RegExp(`^\\s*(${mods})delegate\\s+${type}\\s+([A-Za-z_]\\w*)\\s*(?:<[^>]*>)?\\s*\\(`).exec(rest);
        if (m) { kind = "type"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!); }
      }
      if (!name) {
        // const 字段按 const 登记（其余字段/属性不登记）。
        m = new RegExp(`^\\s*(${mods})const\\s+${type}\\s+([A-Za-z_]\\w*)\\s*(?:=[^;]*)?;`).exec(rest);
        if (m) { kind = "const"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!); }
      }
      if (!name) {
        // 方法：修饰符* 返回类型 名[类型参数](参数) [where ...] ({|;|=>)
        // 扩展方法 this 参数、泛型返回/方法、表达式体都认；接口内
        // 无修饰符方法同样认（返回类型佐证），裸调用无返回类型不认。
        m = new RegExp(
          `^\\s*(${mods})(?!${"(?:public|private|protected|internal|static|abstract|virtual|override|sealed|async|partial|readonly|ref|unsafe|extern|new|volatile|required|file|return|if|for|foreach|while|switch|catch|lock|using|fixed|checked|unchecked)"}\\b)${type}\\s+([A-Za-z_]\\w*)\\s*(?:<[^>]*>)?\\s*\\([^;{}]*\\)` +
          `\\s*(?:where\\s+[^;{]+?)?(?:\\{|;|=>|$)`,
        ).exec(rest);
        // 返回类型已佐证是定义，逐字标识符 @class 等关键字名照登记。
        if (m) {
          kind = "method"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!);
        }
      }
      if (!name) {
        // 构造器：修饰符+ 大写名(参数) [: base/this(...)] ({|=>)
        m = new RegExp(
          `^\\s*(${mods})([A-Z]\\w*)\\s*\\([^;{}]*\\)` +
          `\\s*(?::\\s*(?:base|this)\\s*\\([^;{}]*\\))?\\s*(?:\\{|=>|$)`,
        ).exec(rest);
        if (m && m[1]!.trim()) {
          kind = "method"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!);
        }
      }
    } else if (kotlin) {
      // Kotlin：默认可见即导出，private/protected/internal 不算。
      // 注解先剥（@Override、@JvmStatic 等）；缩进 fun 按方法计，
      // 顶层 val/var 与 const val 按 const 计（属性/局部变量不登记，
      // 枚举条目、次构造器、访问器未做）。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent)
        .replace(/^(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s+)+/, "");
      const modRe = /^((?:(?:public|private|protected|internal|open|final|abstract|sealed|data|value|inner|override|suspend|inline|noinline|crossinline|tailrec|operator|infix|external|actual|expect|lateinit|const|reified)\s+)*)(.*)$/;
      const mm = modRe.exec(rest)!;
      const mods = mm[1]!;
      const body = mm[2]!;
      exported = !/\b(?:private|protected|internal)\b/.test(mods);
      let m = /^enum\s+class\s+([A-Za-z_]\w*)/.exec(body);
      if (m) { kind = "enum"; name = m[1]!; }
      if (!name) {
        m = /^(?:annotation\s+class|class|object)\s+([A-Za-z_]\w*)/.exec(body);
        if (m) { kind = "class"; name = m[1]!; }
      }
      if (!name) {
        m = /^(?:fun\s+)?interface\s+([A-Za-z_]\w*)/.exec(body);
        if (m) { kind = "interface"; name = m[1]!; }
      }
      if (!name) {
        m = /^companion\s+object\s+([A-Za-z_]\w*)/.exec(body);
        if (m) { kind = "class"; name = m[1]!; }
      }
      if (!name) {
        m = /^typealias\s+([A-Za-z_]\w*)/.exec(body);
        if (m) { kind = "type"; name = m[1]!; }
      }
      if (!name) {
        // fun [类型参数] [接收者.]名(参数)：扩展函数接收者可带泛型。
        m = /^fun\s+(?:<[^>]*>\s*)?(?:[A-Za-z_][\w.]*(?:<[^>]*>)?\s*\.\s*)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/.exec(body);
        // 反引号标识符可与关键字同名（`when`），fun 前缀已佐证是定义。
        if (m) {
          kind = indent > 0 ? "method" : "function"; name = m[1]!;
        }
      }
      if (!name && (indent === 0 || /\bconst\b/.test(mods))) {
        m = /^(?:val|var)\s+([A-Za-z_]\w*)\b/.exec(body);
        if (m) { kind = "const"; name = m[1]!; }
      }
    } else if (groovy) {
      // Groovy：默认可见即 public 导出，private/protected
      // 不算。class/interface/trait/enum/@interface 登记；
      // def/类型方法顶层按 function、缩进按 method（构造器
      // 须缩进且与已见类名同名，裸调用不冒充）；顶层变量与
      // static final/final 字段按 const，闭包赋值按函数
      // 登记；普通字段/属性、枚举值、局部变量不登记。
      // 同名只登记首个（重载不逐个登记）。注解同行先剥。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent)
        .replace(/^(?:@(?!interface\b)[A-Za-z_$][\w$.]*(?:\([^)]*\))?\s+)+/, "");
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (groovySeen.has(`${k}:${n}`) || GROOVY_KEYWORDS.has(n)) return;
        groovySeen.add(`${k}:${n}`);
        if (k === "class" || k === "interface" || k === "enum") {
          groovyClassNames.add(n);
        }
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const mods = "((?:(?:public|private|protected|static|final|abstract|synchronized|native|strictfp|transient|volatile)\\s+)*)";
      // 类型须大写类名/基本类型/def（println limit 是命令式
      // 调用不是声明，小写类型名不猜）。
      const typePat = "(?:def|void|boolean|byte|char|short|int|long|float|double|var|[A-Z][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*|[a-z_$][\\w$]*(?:\\.[a-z_$][\\w$]*)*\\.[A-Z][\\w$]*)(?:<[^;{}()]*>)?(?:\\[\\])?";
      const visible = (m: string) => !/\b(?:private|protected)\b/.test(m);
      let m: RegExpExecArray | null;
      if ((m = new RegExp(`^${mods}(class|interface|trait|enum)\\s+([A-Za-z_$][\\w$]*)`).exec(rest)) !== null) {
        register(m[3]!, m[2] === "trait" ? "interface" : m[2] as SymbolKind, visible(m[1]!));
      } else if ((m = new RegExp(`^${mods}@interface\\s+([A-Za-z_$][\\w$]*)`).exec(rest)) !== null) {
        register(m[2]!, "interface", visible(m[1]!));
      } else if ((m = new RegExp(
        `^${mods}(?:<[^>]+>\\s*)?` +
        `(?!(?:public|private|protected|static|final|abstract|synchronized|native|strictfp|transient|volatile|return|if|for|while|switch|catch|new|throw|assert)\\b)` +
        `${typePat}\\s+([A-Za-z_$][\\w$]*)\\s*\\([^;{}]*\\)` +
        `\\s*(?:throws\\s+[A-Za-z_$][\\w$.,\\s]*)?(?:default\\s+[^;{]*)?(?:\\{|;|$)`,
      ).exec(rest)) !== null) {
        // 类型方法/函数（返回类型佐证，裸调用不认）。
        register(m[2]!, indent > 0 ? "method" : "function", visible(m[1]!));
      } else if ((m = new RegExp(
        `^${mods}def\\s+([A-Za-z_$][\\w$]*)\\s*\\([^;{}]*\\)` +
        `\\s*(?:throws\\s+[A-Za-z_$][\\w$.,\\s]*)?(?:\\{|;|$)`,
      ).exec(rest)) !== null) {
        register(m[2]!, indent > 0 ? "method" : "function", visible(m[1]!));
      } else if ((m = new RegExp(`^${mods}([A-Z][\\w$]*)\\s*\\([^;{}]*\\)\\s*(?:throws\\s+[A-Za-z_$][\\w$.,\\s]*)?\\{`).exec(rest)) !== null
        && indent > 0 && groovyClassNames.has(m[2]!)) {
        // 构造器：缩进且与已见类名同名。
        register(m[2]!, "method", visible(m[1]!));
      } else if ((m = new RegExp(
        `^${mods}${typePat}\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*\\{`,
      ).exec(rest)) !== null) {
        // 闭包赋值 def helper = { ... } 按函数登记。
        register(m[2]!, indent > 0 ? "method" : "function", visible(m[1]!));
      } else if (indent === 0
        && (m = /^([A-Za-z_$][\w$]*)\s*=\s*\{/.exec(rest)) !== null) {
        // 脚本绑定闭包 helper = { ... } 按 function 登记。
        register(m[1]!, "function", true);
      } else if ((m = new RegExp(
        `^${mods}${typePat}\\s+([A-Za-z_$][\\w$]*)\\s*(?:=[^;]*)?;?\\s*$`,
      ).exec(rest)) !== null
        && (indent === 0 || /\bfinal\b/.test(m[1]!))) {
        // 顶层脚本变量 / final 字段按 const（普通字段不登记）。
        register(m[2]!, "const", visible(m[1]!));
      } else if (indent === 0
        && (m = /^([A-Za-z_$][\w$]*)\s*=(?![=>])/.exec(rest)) !== null) {
        // 脚本绑定变量 limit = 3 按 const 登记（首个为准）。
        register(m[1]!, "const", true);
      }
    } else if (zig) {
      // Zig：顶层与容器（struct/enum/union/opaque 字面量）内
      // 才登记定义，花括号上下文栈区分容器与函数体/普通块，
      // 局部 const/var、字段、枚举成员不冒充定义。fn 顶层按
      // function、容器内按 method；const Name = struct/union/
      // opaque 按 class、enum 按 enum、error 集按 type、其余
      // const/var 按 const；@import 赋值只登记导入边不登记
      // 定义。导出认 pub/export。同名只登记首个。
      while (zigStack.length
        && zigStack[zigStack.length - 1]!.depth > zigDepth) zigStack.pop();
      const ctx = zigStack[zigStack.length - 1]?.kind;
      const inDecl = ctx === undefined || ctx === "container";
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (zigSeen.has(`${k}:${n}`) || ZIG_KEYWORDS.has(n)) return;
        zigSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const rest = line.trimStart();
      let m: RegExpExecArray | null;
      if (inDecl && (m = /^(pub\s+)?(?:(?:inline|noinline|extern|export)\s+)*fn\s+([A-Za-z_]\w*)\s*\(/.exec(rest)) !== null) {
        register(m[2]!, ctx === "container" ? "method" : "function",
          !!m[1] || /^export\b/.test(rest));
      } else if (inDecl && (m = /^(pub\s+)?(?:threadlocal\s+)?(?:const|var)\s+([A-Za-z_]\w*)\s*(?::[^=;]+)?=\s*(.*)$/.exec(rest)) !== null) {
        const rhs = m[3]!;
        if (!/^@import\s*\(/.test(rhs)) {
          const container = /^(?:packed\s+|extern\s+)?(struct|enum|union|opaque|error)\b/.exec(rhs);
          register(m[2]!,
            container
              ? container[1] === "enum" ? "enum"
                : container[1] === "error" ? "type" : "class"
              : "const",
            !!m[1]);
        }
      } else if (inDecl && (m = /^(pub\s+)?(?:(?:extern|threadlocal)\s+)*(?:const|var)\s+([A-Za-z_]\w*)\s*:/.exec(rest)) !== null) {
        // extern var errno: c_int; 一类无初始化声明。
        register(m[2]!, "const", !!m[1]);
      }
      // 花括号上下文推进：逐个 { 按行内前缀分类（容器字面量/
      // fn 与 test 体/普通块），} 回退深度并弹出已结束上下文。
      for (let j = 0; j < line.length; j++) {
        if (line[j] === "{") {
          const prefix = line.slice(0, j);
          const kind = /(?:^|[=:(,]\s*|\breturn\s+)(?:packed\s+|extern\s+)?(?:struct|enum|union|opaque)\s*(?:\([^)]*\))?\s*$/.test(prefix)
            || /\berror\s*$/.test(prefix)
            ? "container" as const
            : /\bfn\s+[A-Za-z_]\w*\s*\([^)]*\)[^;{]*$/.test(prefix)
              || /^\s*test\b[^;{]*$/.test(prefix)
              ? "function" as const
              : "block" as const;
          zigDepth++;
          zigStack.push({ kind, depth: zigDepth });
        } else if (line[j] === "}") {
          zigDepth = Math.max(0, zigDepth - 1);
          while (zigStack.length
            && zigStack[zigStack.length - 1]!.depth > zigDepth) zigStack.pop();
        }
      }
    } else if (nim) {
      // Nim：导出认名字后 *。顶层 proc/func/iterator/
      // template/macro/converter 按 function、method 按
      // method；type 段/单行 type 按 RHS 分 class/enum/
      // interface/type；顶层与 const/var/let 段条目按
      // const（多名逐个登记）。字段/枚举值/局部变量/嵌套
      // proc 不冒充定义（缩进与段状态区分，when 块内缩进
      // 定义未做）。同名同 kind 只登记首个（重载不逐个
      // 登记）。运算符 proc（反引号名）未做。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (nimSeen.has(`${k}:${n}`) || NIM_KEYWORDS.has(n)) return;
        nimSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const typeKindOf = (rhs: string): SymbolKind => {
        const m = /^(?:(?:ref|ptr|var)\s+)*(object|enum|concept|tuple)\b/
          .exec(rhs.trim());
        if (!m) return "type";
        return m[1] === "enum" ? "enum"
          : m[1] === "concept" ? "interface" : "class";
      };
      const registerType = (text: string) => {
        const m = /^([A-Za-z_]\w*)(\*)?\s*(?:\[[^\]]*\])?\s*(?:\{\.[^}]*\.\}\s*)?=\s*(.*)$/
          .exec(text);
        if (m) register(m[1]!, typeKindOf(m[3]!), !!m[2]);
      };
      const registerVars = (text: string) => {
        const m = /^([A-Za-z_]\w*\*?(?:\s*,\s*[A-Za-z_]\w*\*?)*)\s*(?:\{\.[^}]*\.\}\s*)?(?::|=|$)/
          .exec(text);
        if (!m) return;
        for (const part of m[1]!.split(",")) {
          const nm = /^\s*([A-Za-z_]\w*)(\*)?\s*$/.exec(part);
          if (nm) register(nm[1]!, "const", !!nm[2]);
        }
      };
      let m: RegExpExecArray | null;
      if (!rest.trim()) {
        // 空行不关段（段内可空行分隔）。
      } else if (indent === 0) {
        nimSection = null;
        if ((m = /^(type|const|var|let)\s*$/.exec(rest.trim())) !== null) {
          nimSection = { kind: m[1]!, entryIndent: null };
        } else if ((m = /^(proc|func|method|iterator|template|macro|converter)\s+([A-Za-z_]\w*)(\*)?\s*(?:\{\.[^}]*\.\}\s*)?(?:\[|\(|:|=|$)/.exec(rest)) !== null) {
          register(m[2]!, m[1] === "method" ? "method" : "function", !!m[3]);
        } else if ((m = /^type\s+(.+)$/.exec(rest)) !== null) {
          registerType(m[1]!);
        } else if ((m = /^(?:const|var|let)\s+(.+)$/.exec(rest)) !== null) {
          registerVars(m[1]!);
        }
      } else if (nimSection) {
        if (nimSection.entryIndent === null) {
          nimSection.entryIndent = indent;
        }
        if (indent === nimSection.entryIndent) {
          if (nimSection.kind === "type") registerType(rest);
          else registerVars(rest);
        } else if (indent < nimSection.entryIndent) {
          nimSection = null;
        }
        // 更深缩进是字段/枚举值/段条目体，不登记。
      }
    } else if (crystal) {
      // Crystal：module/class/struct/lib/annotation/record
      // 按 class、enum 按 enum、alias 与 lib 内 type/union
      // 按 type、def/macro 与 lib 内 fun、getter/property
      // 一类宏、常量赋值登记；缩进 def 按 method、顶层按
      // function，def self.x 按 method，方法名 ?/!/= 后缀
      // 按裸名登记。同名同 kind 只登记首个（重载与重开类
      // 不逐个登记）。导出认默认公开，private/protected
      // 修饰不算（可见性段追踪未做）；枚举成员（带值亦然）、
      // 字段/局部变量/@实例变量/@@类变量、运算符 def、
      // 嵌套 def 与顶层同口径近似（缩进区分）不冒充/未做。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
        if (crystalSeen.has(`${k}:${n}`) || CRYSTAL_KEYWORDS.has(n)) return;
        crystalSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      if (/^end\b/.test(rest)) {
        if (crystalEnumIndent === indent) crystalEnumIndent = null;
        if (crystalLibIndent === indent) crystalLibIndent = null;
      }
      const mods = /^((?:(?:private|protected|abstract)\s+)*)(.*)$/.exec(rest)!;
      const visible = !/\b(?:private|protected)\b/.test(mods[1]!);
      const body = mods[2]!;
      let m: RegExpExecArray | null;
      if ((m = /^(module|class|struct|lib|annotation)\s+(?:[A-Z]\w*::)*([A-Z]\w*)/.exec(body)) !== null) {
        register(m[2]!, "class", visible);
        if (m[1] === "lib" && !/\bend\s*$/.test(rest)) crystalLibIndent = indent;
      } else if ((m = /^enum\s+(?:[A-Z]\w*::)*([A-Z]\w*)/.exec(body)) !== null) {
        register(m[1]!, "enum", visible);
        if (!/\bend\s*$/.test(rest)) crystalEnumIndent = indent;
      } else if ((m = /^record\s+([A-Z]\w*)/.exec(body)) !== null) {
        register(m[1]!, "class", visible);
      } else if ((m = /^alias\s+([A-Z]\w*)\s*=/.exec(body)) !== null) {
        register(m[1]!, "type", visible);
      } else if (crystalLibIndent !== null && indent > crystalLibIndent
        && (m = /^(?:type|union)\s+([A-Z]\w*)/.exec(body)) !== null) {
        register(m[1]!, "type", true);
      } else if (crystalLibIndent !== null && indent > crystalLibIndent
        && (m = /^fun\s+([A-Za-z_]\w*)/.exec(body)) !== null) {
        register(m[1]!, "method", true);
      } else if ((m = /^(?:def|macro)\s+(?:(?:self|[A-Z]\w*(?:::[A-Z]\w*)*)\.)?([A-Za-z_]\w*)[?!=]?\s*(?:\(|=|\s|$)/.exec(body)) !== null) {
        register(m[1]!, indent > 0 ? "method" : "function", visible);
      } else if ((m = /^(?:getter\?|getter|setter|property\?|property|class_getter|class_setter|class_property)\s+([A-Za-z_]\w*)/.exec(body)) !== null) {
        register(m[1]!, "method", visible);
      } else if (crystalEnumIndent === null
        && (m = /^([A-Z]\w*)\s*(?::\s*[A-Z][\w:<> ,|?()]*?)?=(?![=>~])/.exec(body)) !== null) {
        register(m[1]!, "const", visible);
      }
    } else if (dlang) {
      // D：module 末段（class）、class/struct/union/template
      // （class）、interface（interface）、enum（enum）、alias
      // （type）、函数/方法/构造器（构造器按所属类型名登记）、
      // 模块级变量与 static/const/immutable/enum 清单常量
      // （const）登记；同名同 kind 只登记首个（重载不逐个
      // 登记）。导出认默认 public/export，private/protected/
      // package（含可见性段标签与保护块）不算；枚举成员/
      // 普通字段/局部变量/嵌套函数不冒充定义（花括号上下文
      // 栈区分类型/枚举/函数体，version/static if 块内定义
      // 照登记、条件不求值）。定义行参数名/声明符名不算引用。
      const trimmed = line.trim();
      while (dStack.length && dStack[dStack.length - 1]!.depth > dDepth) {
        dStack.pop();
      }
      const ctx = dStack[dStack.length - 1];
      const inFunction = dStack.some((s) => s.kind === "function");
      const inEnum = ctx?.kind === "enum";
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipName(n);
        if (dSeen.has(`${k}:${n}`) || D_KEYWORDS.has(n)) return;
        dSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const ctxExported = () => dModuleAccess === "public"
        && dStack.every((s) => s.access === "public");
      type DDecl = {
        kind: "type" | "enum" | "function" | "block";
        name: string | null;
        access: string;
      };
      let declared: DDecl | null = null;
      if (dPending && (trimmed.startsWith("{") || trimmed.startsWith(":")
        || /^(?:in|out|body|do)\b/.test(trimmed))) {
        if (trimmed.includes("{")) {
          declared = dPending;
          dPending = null;
        }
      } else if (dPending && trimmed.endsWith(";")) {
        dPending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && !inEnum && trimmed && !dSkipLines.has(lineNo)) {
        let rest = trimmed;
        // 可见性段标签 private: / public: 等改当前上下文。
        if ((m = /^(private|protected|public|export|package(?:\([^)]*\))?)\s*:\s*(.*)$/
          .exec(rest)) !== null
          && !/^(?:case|default)\b/.test(rest)) {
          const access = /^(?:public|export)$/.test(m[1]!)
            ? "public" : "private";
          if (ctx) ctx.access = access;
          else dModuleAccess = access;
          rest = m[2]!;
        }
        // 前缀修饰符/属性逐个剥（@safe/@property/UDA、
        // extern(C)、align(8)、deprecated("...") 等）。
        let mods = "";
        for (;;) {
          const mm = /^(@[A-Za-z_]\w*(?:\([^)]*\))?|private|protected|public|export|package(?:\([^)]*\))?|static|final|abstract|override|synchronized|deprecated(?:\([^)]*\))?|extern\s*\([^)]*\)|align\s*\([^)]*\)|const|immutable|shared|inout|pure|nothrow|ref|scope|lazy|auto)\b\s*/
            .exec(rest);
          if (!mm) break;
          mods += `${mm[1]} `;
          rest = rest.slice(mm[0].length);
        }
        const ownAccess = /\b(?:private|protected|package)\b/.test(mods)
          ? "private" : "public";
        const exportedHere = ctxExported() && ownAccess === "public";
        const declAccess = /\b(?:private|protected|package|public|export)\b/
          .test(mods) ? ownAccess : (ctx?.access ?? dModuleAccess);
        if (!rest && /\b(?:private|protected|public|export|package)\b/
          .test(mods)) {
          // 保护块 Allman 形态：private 独占一行，{ 在下一行。
          declared = { kind: "block", name: null, access: ownAccess };
        } else if ((m = /^module\s+([A-Za-z_][\w.]*)\s*;/.exec(rest)) !== null) {
          register(m[1]!.split(".").pop()!, "class", true);
          dSkipLines.add(lineNo);
        } else if (/^(?:version|debug)\s*(?:\([^)]*\))?\s*(?:\{|$)/.test(rest)
          || /^static\s+if\s*\(/.test(rest)) {
          declared = { kind: "block", name: null, access: declAccess };
        } else if (/^(?:unittest|invariant)\b/.test(rest)) {
          declared = { kind: "function", name: null, access: declAccess };
        } else if ((m = /^mixin\s+template\s+([A-Za-z_]\w*)/.exec(rest)) !== null) {
          register(m[1]!, "class", exportedHere);
          declared = { kind: "type", name: m[1]!, access: declAccess };
        } else if ((m = /^(class|interface|struct|union|template)\s+([A-Za-z_]\w*)/.exec(rest)) !== null) {
          register(m[2]!, m[1] === "interface" ? "interface" : "class",
            exportedHere);
          // 单行类型体内的成员声明名不算引用。
          for (const inner of rest.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
            if (!D_KEYWORDS.has(inner[1]!)) skipName(inner[1]!);
          }
          if (!rest.includes(";") || rest.includes("{")) {
            declared = { kind: "type", name: m[2]!, access: declAccess };
          }
        } else if (/^(?:struct|union)\s*\{/.test(rest)) {
          declared = { kind: "type", name: null, access: declAccess };
        } else if ((m = /^enum\s+([A-Za-z_]\w*)\s*(?::[^={;]+)?(?:\{|;|$)/.exec(rest)) !== null) {
          register(m[1]!, "enum", exportedHere);
          if (!rest.includes(";") || rest.includes("{")) {
            declared = { kind: "enum", name: m[1]!, access: declAccess };
          }
        } else if (/^enum\s*(?::[^{;]+)?\{/.test(rest)) {
          declared = { kind: "enum", name: null, access: declAccess };
        } else if ((m = /^enum\s+(?:[A-Za-z_][\w.]*\s+)?([A-Za-z_]\w*)\s*=(?!=)/.exec(rest)) !== null) {
          register(m[1]!, "const", exportedHere);
        } else if ((m = /^alias\s+([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*=/.exec(rest)) !== null) {
          register(m[1]!, "type", exportedHere);
        } else if ((m = /^alias\s+.+?\s+([A-Za-z_]\w*)\s*;/.exec(rest)) !== null) {
          register(m[1]!, "type", exportedHere);
        } else if (/^~?this\s*\(/.test(rest)) {
          const typeName = [...dStack].reverse()
            .find((s) => s.kind === "type" && s.name)?.name;
          if (typeName) register(typeName, "method", exportedHere);
          if (!rest.includes(";") || rest.includes("{")) {
            declared = { kind: "function", name: null, access: declAccess };
          }
        } else if (rest.startsWith("{") && !declared) {
          declared = { kind: "block", name: null, access: declAccess };
        } else {
          // 函数/方法：返回类型 名(参数) [模板参数组]
          // [属性/契约] ({|;|=>|in|out|body|do|if 约束)。
          const fn = /^(.+?)\b([A-Za-z_]\w*)\s*(?:!\s*(?:\([^)]*\)|[A-Za-z_]\w*))?\s*\(([^)]*)\)\s*(?:\([^)]*\)\s*)?(.*)$/
            .exec(rest);
          // auto 返回类型在修饰符里剥掉：auto name(...) 形态。
          const autoFn = /\bauto\b/.test(mods)
            ? /^([A-Za-z_]\w*)\s*(?:!\s*(?:\([^)]*\)|[A-Za-z_]\w*))?\s*\(([^)]*)\)\s*(?:\([^)]*\)\s*)?(.*)$/
              .exec(rest)
            : null;
          const autoFnOk = autoFn !== null && !D_KEYWORDS.has(autoFn[1]!)
            && /^(?:\{|;|=>|in\b|out\b|body\b|do\b|const\b|immutable\b|shared\b|pure\b|nothrow\b|@|if\s*\(|$)/
              .test(autoFn[3]!);
          if (autoFn && autoFnOk) {
            register(autoFn[1]!,
              ctx?.kind === "type" ? "method" : "function", exportedHere);
            for (const param of autoFn[2]!.split(",")) {
              const pm = /([A-Za-z_]\w*)\s*(?:\.\.\.)?\s*(?:=[^,]*)?$/
                .exec(param.trim());
              if (pm && param.trim() !== pm[1]) skipName(pm[1]!);
            }
            if (!/^(?:;|=>)/.test(autoFn[3]!)) {
              declared = {
                kind: "function", name: autoFn[1]!, access: declAccess,
              };
            }
          }
          const fnSuffixOk = fn !== null
            && /^(?:\{|;|=>|in\b|out\b|body\b|do\b|const\b|immutable\b|shared\b|pure\b|nothrow\b|@|if\s*\(|$)/
              .test(fn[4]!);
          if (!autoFnOk && fn && fnSuffixOk && !D_KEYWORDS.has(fn[2]!)
            && !/[=;{}]/.test(fn[1]!)
            && !/^(?:return|if|while|for|foreach|switch|catch|assert|pragma|mixin)\b/
              .test(fn[1]!.trim())) {
            register(fn[2]!, ctx?.kind === "type" ? "method" : "function",
              exportedHere);
            for (const param of fn[3]!.split(",")) {
              const pm = /([A-Za-z_]\w*)\s*(?:\.\.\.)?\s*(?:=[^,]*)?$/
                .exec(param.trim());
              if (pm && param.trim() !== pm[1]) skipName(pm[1]!);
            }
            if (!/^(?:;|=>)/.test(fn[4]!)) {
              declared = { kind: "function", name: fn[2]!, access: declAccess };
            }
          } else if (!autoFnOk) {
            // 变量/字段：类型 名 [= 初值] (, 名 [= 初值])* ;
            // 模块级全登记，类型内只登记 static/const/
            // immutable（普通字段不登记、声明符名不算引用）。
            const varDecl = /^(.+?)\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:=[^;]*)?(?:\s*,\s*[A-Za-z_]\w*\s*(?:\[[^\]]*\])?\s*(?:=[^;,]*)?)*;\s*$/
              .exec(rest);
            const autoDecl = /^([A-Za-z_]\w*)\s*(?:=[^;]*)?;\s*$/.exec(rest);
            const names: string[] = [];
            if (varDecl && !D_KEYWORDS.has(varDecl[2]!)
              && !/[{}]/.test(varDecl[1]!)
              && (!varDecl[1]!.includes("(")
                || /\b(?:function|delegate)\b/.test(varDecl[1]!)
                || /^(?:const|immutable|shared|inout)\s*\(/.test(varDecl[1]!.trim()))) {
              names.push(varDecl[2]!);
              const tail = rest.slice(rest.indexOf(varDecl[2]!)
                + varDecl[2]!.length);
              for (const extra of tail.matchAll(
                /,\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?==|,|;)/g)) {
                names.push(extra[1]!);
              }
            } else if (autoDecl && /\b(?:auto|const|immutable)\b/.test(mods)
              && !D_KEYWORDS.has(autoDecl[1]!)) {
              names.push(autoDecl[1]!);
            }
            if (names.length) {
              const inType = dStack.some((s) => s.kind === "type");
              const registerVar = !inType
                || /\b(?:static|const|immutable)\b/.test(mods);
              for (const n of names) {
                if (registerVar) register(n, "const", exportedHere);
                else skipName(n);
              }
            }
          }
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > 0) {
        let depth = dDepth;
        for (let k = 0; k < opens; k++) {
          depth++;
          if (k === 0 && declared) {
            dStack.push({ ...declared, depth });
          } else {
            dStack.push({
              kind: "block", name: null, depth,
              access: ctx?.access ?? dModuleAccess,
            });
          }
        }
        dPending = null;
      } else if (declared && !trimmed.endsWith(";")
        && !trimmed.includes("=>")) {
        dPending = declared;
      }
      dDepth = Math.max(0, dDepth + opens - closes);
    } else if (vlang) {
      // V：module（class）、struct/union（class）、interface
      // （interface）、enum（enum）、type 别名/和类型
      // （type）、fn/接收者方法、const（含 const 块）与
      // __global（const）登记；同名同 kind 只登记首个。
      // 导出认 pub；结构体字段/接口方法签名/枚举成员/
      // 局部变量不冒充定义（花括号上下文栈区分类型/枚举/
      // 函数体，$if/comptime 块内定义照登记、条件不
      // 求值）。定义行参数名/字段名不算引用，运算符重载
      // 与 fn C.name 声明不登记。
      const trimmed = line.trim();
      while (vStack.length && vStack[vStack.length - 1]!.depth > vDepth) {
        vStack.pop();
      }
      const ctx = vStack[vStack.length - 1];
      const inFunction = vStack.some((s) => s.kind === "function");
      const inType = vStack.some(
        (s) => s.kind === "type" || s.kind === "enum");
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipName(n);
        if (vSeen.has(`${k}:${n}`) || V_KEYWORDS.has(n)) return;
        vSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      type VDecl = {
        kind: "type" | "enum" | "function" | "block";
        name: string | null;
      };
      let declared: VDecl | null = null;
      if (vPending && trimmed.startsWith("{")) {
        declared = vPending;
        vPending = null;
      }
      let m: RegExpExecArray | null;
      if (vParenBlock && vDepth === 0) {
        if (trimmed.startsWith(")")) {
          vParenBlock = null;
        } else if (vParenBlock.kind === "const"
          && (m = /^(?:pub\s+)?([A-Za-z_]\w*)\s*=/.exec(trimmed)) !== null) {
          register(m[1]!, "const", vParenBlock.exported);
        } else if (vParenBlock.kind === "global"
          && (m = /^(?:mut\s+)?([A-Za-z_]\w*)\b/.exec(trimmed)) !== null
          && !V_KEYWORDS.has(m[1]!)) {
          register(m[1]!, "const", false);
        }
      } else if (!inFunction && !inType && trimmed
        && !vSkipLines.has(lineNo)) {
        let rest = trimmed;
        // 属性 @[...] 前缀逐个剥（@[deprecated]、@[flag] 等）。
        while ((m = /^@\[[^\]]*\]\s*/.exec(rest)) !== null) {
          rest = rest.slice(m[0].length);
        }
        if ((m = /^module\s+([A-Za-z_]\w*)\s*$/.exec(rest)) !== null) {
          register(m[1]!, "class", true);
          vSkipLines.add(lineNo);
        } else if (/^\$(?:if|else)\b/.test(rest)
          || /^comptime\b/.test(rest)) {
          declared = { kind: "block", name: null };
        } else if ((m = /^(pub\s+)?const\s*\((.*)$/.exec(rest)) !== null) {
          const inner = m[2]!.trim();
          const entry = /^([A-Za-z_]\w*)\s*=/.exec(inner);
          if (entry) register(entry[1]!, "const", !!m[1]);
          if (!inner.includes(")")) {
            vParenBlock = { kind: "const", exported: !!m[1] };
          }
        } else if ((m = /^__global\s*\((.*)$/.exec(rest)) !== null) {
          const inner = m[1]!.trim();
          const entry = /^(?:mut\s+)?([A-Za-z_]\w*)\b/.exec(inner);
          if (entry && !inner.startsWith(")")) {
            register(entry[1]!, "const", false);
          }
          if (!inner.includes(")")) {
            vParenBlock = { kind: "global", exported: false };
          }
        } else if ((m = /^__global\s+(?:mut\s+)?([A-Za-z_]\w*)\b/
          .exec(rest)) !== null) {
          register(m[1]!, "const", false);
        } else if ((m = /^(pub\s+)?(struct|union|interface|enum)\s+([A-Za-z_]\w*)/
          .exec(rest)) !== null) {
          const kind: SymbolKind = m[2] === "interface" ? "interface"
            : m[2] === "enum" ? "enum" : "class";
          register(m[3]!, kind, !!m[1]);
          // 单行类型体内的字段/方法签名名不算引用。
          const braceAt = rest.indexOf("{");
          if (braceAt >= 0) {
            const inner = rest.slice(braceAt + 1, rest.lastIndexOf("}"));
            for (const seg of inner.split(";")) {
              const fm = /^\s*(?:pub\s+mut|pub|mut)?\s*:?\s*([a-z_]\w*)\b/
                .exec(seg);
              if (fm && !V_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
            }
          }
          declared = {
            kind: m[2] === "enum" ? "enum" : "type", name: m[3]!,
          };
        } else if ((m = /^(pub\s+)?type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*=/
          .exec(rest)) !== null) {
          register(m[2]!, "type", !!m[1]);
        } else if ((m = /^(pub\s+)?fn\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\((.*)$/
          .exec(rest)) !== null && !V_KEYWORDS.has(m[3]!)) {
          register(m[3]!, m[2] !== undefined ? "method" : "function", !!m[1]);
          if (m[2] !== undefined) {
            const recv = m[2].trim().split(/\s+/);
            if (recv.length > 1 && /^[a-z_]\w*$/.test(recv[0]!)
              && !/^(?:mut|shared|atomic)$/.test(recv[0]!)) {
              skipName(recv[0]!);
            }
          }
          for (const param of m[4]!.split(",")) {
            const pm = /^\s*(?:mut\s+)?([a-z_]\w*)\b/.exec(param);
            if (pm && !V_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
          }
          declared = { kind: "function", name: m[3]! };
        } else if ((m = /^(pub\s+)?const\s+([A-Za-z_]\w*)\s*=/
          .exec(rest)) !== null) {
          register(m[2]!, "const", !!m[1]);
        }
      } else if (inType && ctx && trimmed
        && !/^(?:pub\s+mut|pub|mut)\s*:$/.test(trimmed)) {
        // 类型/枚举体内字段、接口方法签名、枚举成员名
        // 不算引用（嵌入类型大写名单独成行照计）。
        const body = trimmed.replace(/^(?:@\[[^\]]*\]\s*)+/, "");
        const fm = /^([a-z_]\w*)\b/.exec(body);
        if (fm && !V_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > 0) {
        for (let k = 0; k < opens; k++) {
          vStack.push(k === 0 && declared
            ? { ...declared, depth: vDepth + k + 1 }
            : { kind: "block", name: null, depth: vDepth + k + 1 });
        }
        vPending = null;
      } else if (declared) {
        vPending = declared;
      }
      vDepth = Math.max(0, vDepth + opens - closes);
    } else if (odin) {
      // Odin：package（class）、Name :: struct/union/
      // bit_set/bit_field（class）、enum（enum）、
      // distinct/别名/proc 类型（type）、proc 字面量与
      // proc 组（function）、其余 :: 常量与顶层变量
      // （const）登记；同名同 kind 只登记首个。导出认
      // 默认包可见，@(private) 不算；结构体字段/枚举
      // 成员/局部变量不冒充定义（花括号上下文栈区分
      // 类型/枚举/函数体，when/foreign 块内定义照
      // 登记、条件不求值，foreign 块内 proc 声明
      // --- 照登记）。定义行参数名/字段名不算引用。
      const trimmed = line.trim();
      while (odinStack.length
        && odinStack[odinStack.length - 1]!.depth > odinDepth) {
        odinStack.pop();
      }
      const inFunction = odinStack.some((x) => x.kind === "function");
      const inType = odinStack.some(
        (x) => x.kind === "type" || x.kind === "enum");
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipName(n);
        if (odinSeen.has(`${k}:${n}`) || ODIN_KEYWORDS.has(n)) return;
        odinSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      type OdinDecl = {
        kind: "type" | "enum" | "function" | "block";
        name: string | null;
      };
      let declared: OdinDecl | null = null;
      if (odinPending && trimmed.startsWith("{")) {
        declared = odinPending;
        odinPending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && !inType && trimmed
        && !odinSkipLines.has(lineNo)) {
        let rest = trimmed;
        // 属性 @(...) 前缀（可单独成行作用于下一声明，
        // 也可与声明同行）；@(private...) 不导出。
        let priv = odinPrivate;
        odinPrivate = false;
        let sawAttr = false;
        while ((m = /^@\(([^)]*)\)\s*/.exec(rest)) !== null) {
          sawAttr = true;
          if (/^private\b/.test(m[1]!.trim())) priv = true;
          rest = rest.slice(m[0].length);
        }
        if (sawAttr && !rest) {
          odinPrivate = priv;
        } else if ((m = /^package\s+([A-Za-z_]\w*)\s*$/.exec(rest)) !== null) {
          register(m[1]!, "class", true);
          odinSkipLines.add(lineNo);
        } else if (/^(?:when\b.*|foreign(?:\s+[A-Za-z_]\w*)?\s*)$/.test(rest)
          && !rest.includes("::")) {
          declared = { kind: "block", name: null };
        } else if ((m = /^([A-Za-z_]\w*)\s*::\s*(.*)$/.exec(rest)) !== null
          && !ODIN_KEYWORDS.has(m[1]!)) {
          const name = m[1]!;
          let rhs = m[2]!.trim()
            .replace(/^#(?:force_inline|force_no_inline)\s+/, "");
          const distinct = /^distinct\s+(.*)$/.exec(rhs);
          if (distinct) rhs = distinct[1]!.trim();
          if (/^(?:struct|union|bit_set|bit_field)\b/.test(rhs)) {
            register(name, "class", !priv);
            declared = { kind: "type", name };
          } else if (/^enum\b/.test(rhs)) {
            register(name, "enum", !priv);
            declared = { kind: "enum", name };
          } else if (/^proc\s*\{/.test(rhs)) {
            // proc 组（重载组）：成员名照计引用。
            register(name, "function", !priv);
            declared = { kind: "block", name: null };
          } else if (/^proc\b/.test(rhs)) {
            // proc 字面量有体（{ 或 foreign ---）按
            // function，纯签名按 proc 类型别名。
            const parenAt = rhs.indexOf("(");
            let closeAt = -1;
            if (parenAt >= 0) {
              let depth = 0;
              for (let j = parenAt; j < rhs.length; j++) {
                if (rhs[j] === "(") depth++;
                else if (rhs[j] === ")") {
                  depth--;
                  if (depth === 0) { closeAt = j; break; }
                }
              }
            }
            const tail = closeAt >= 0 ? rhs.slice(closeAt + 1) : "";
            const params = parenAt >= 0 && closeAt > parenAt
              ? rhs.slice(parenAt + 1, closeAt) : "";
            for (const param of params.split(",")) {
              const pm = /^\s*([a-z_]\w*)\s*:/.exec(param);
              if (pm && !ODIN_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
            }
            if (tail.includes("{") || tail.includes("---")) {
              register(name, "function", !priv);
              declared = { kind: "function", name };
            } else if (tail.trim() === "" || /^->/.test(tail.trim())) {
              // 签名未完或纯类型：{ 在下一行才是有体，
              // pending 先按 function 衔接；纯类型别名
              // 单行收尾（-> 类型）直接按 type 登记。
              if (/^->\s*\S/.test(tail.trim()) && !tail.includes("{")) {
                register(name, "type", !priv);
              } else {
                register(name, "function", !priv);
                declared = { kind: "function", name };
              }
            } else {
              register(name, "type", !priv);
            }
          } else if (distinct || /^(?:\[\]|map\[|\^|\[\d+\]|\[\*\]|\[dynamic\])/
            .test(rhs) || /^[A-Z]\w*(?:\.[A-Z]\w*)?$/.test(rhs)) {
            register(name, "type", !priv);
          } else {
            register(name, "const", !priv);
          }
        } else if ((m = /^([A-Za-z_]\w*)\s*:\s*(?:[^:=].*)?$/.exec(rest)) !== null
          && !ODIN_KEYWORDS.has(m[1]!)
          && !/^(?:case|else|defer|return|using)\b/.test(rest)) {
          // 顶层变量 name: type [= value] / name : type : value。
          register(m[1]!, "const", !priv);
        }
      } else if (inType && trimmed) {
        // 类型/枚举体内字段、枚举成员名不算引用
        // （using 嵌入字段的被嵌类型照计）。
        const fm = /^([a-z_]\w*)\s*:/.exec(trimmed)
          ?? /^([A-Za-z_]\w*)\s*(?:=|,|$)/.exec(trimmed);
        if (fm && !ODIN_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > 0) {
        for (let k = 0; k < opens; k++) {
          odinStack.push(k === 0 && declared
            ? { ...declared, depth: odinDepth + k + 1 }
            : { kind: "block", name: null, depth: odinDepth + k + 1 });
        }
        odinPending = null;
      } else if (declared) {
        odinPending = declared;
      }
      odinDepth = Math.max(0, odinDepth + opens - closes);
    } else if (haxe) {
      // Haxe：class/interface/enum/abstract/typedef 类型
      // （abstract 按 class、typedef 按 type）与类型内
      // function（method）、static var/final（const）
      // 登记；同名同 kind 只登记首个（重载不逐个登记）。
      // 类型导出认非 private（默认公开），成员导出认
      // public（Haxe 成员默认 private）；字段/枚举构造器/
      // 局部变量/参数不冒充定义（花括号上下文栈区分
      // 类型/枚举/函数体，#if 块内定义照登记、条件不
      // 求值）。定义行参数名/字段名不算引用。
      const trimmed = line.trim();
      while (haxeStack.length
        && haxeStack[haxeStack.length - 1]!.depth > haxeDepth) {
        haxeStack.pop();
      }
      const inFunction = haxeStack.some((x) => x.kind === "function");
      const ctx = haxeStack[haxeStack.length - 1];
      const inType = ctx?.kind === "type" && ctx.depth === haxeDepth;
      const inEnum = ctx?.kind === "enum" && ctx.depth === haxeDepth;
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipName(n);
        if (haxeSeen.has(`${k}:${n}`) || HAXE_KEYWORDS.has(n)) return;
        haxeSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      type HaxeDecl = {
        kind: "type" | "enum" | "function" | "block";
        name: string | null;
      };
      let declared: HaxeDecl | null = null;
      if (haxePending && trimmed.startsWith("{")) {
        declared = haxePending;
        haxePending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && trimmed && !haxeSkipLines.has(lineNo)) {
        // 元数据 @:name / @:name(args) 前缀剥掉（可单独
        // 成行，也可与声明同行）；参数里的类型名照计引用
        // （引用口径只排除 @: 后的元数据名本身）。
        let rest = trimmed;
        while ((m = /^@:[A-Za-z_]\w*(?:\([^)]*\))?\s*/.exec(rest)) !== null
          && rest.length > m[0].length) {
          rest = rest.slice(m[0].length);
        }
        if (haxeDepth === 0
          && (m = /^(private\s+)?(?:(?:final|abstract|extern)\s+)*(enum\s+abstract|class|interface|enum|abstract)\s+([A-Z]\w*)/.exec(rest)) !== null) {
          const kind: SymbolKind = m[2] === "interface" ? "interface"
            : m[2]!.startsWith("enum") ? "enum" : "class";
          register(m[3]!, kind, !m[1]);
          declared = { kind: m[2]!.startsWith("enum") ? "enum" : "type", name: m[3]! };
          // 同行类体 class A { public function f() {} } 的
          // 成员照登记（枚举构造器不登记）。
          const braceAt = rest.indexOf("{");
          if (braceAt >= 0 && declared.kind === "type") {
            const body = rest.slice(braceAt + 1);
            for (const fm of body.matchAll(/((?:(?:public|private|static|inline|override|dynamic|macro|final|extern|abstract)\s+)*)function\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/g)) {
              if (fm[2] !== "new") register(fm[2]!, "method", /\bpublic\b/.test(fm[1]!));
            }
            for (const vm of body.matchAll(/((?:(?:public|private|static|inline|final|extern)\s+)*)(?:var|final)\s+([A-Za-z_]\w*)/g)) {
              skipName(vm[2]!);
              if (/\bstatic\b/.test(vm[1]!)) {
                register(vm[2]!, "const", /\bpublic\b/.test(vm[1]!));
              }
            }
          }
        } else if (haxeDepth === 0
          && (m = /^(private\s+)?typedef\s+([A-Z]\w*)/.exec(rest)) !== null) {
          register(m[2]!, "type", !m[1]);
          // 匿名结构 typedef Name = { ... } 体内字段/签名
          // 不登记定义，按普通块衔接。
          if (/=\s*\{/.test(rest)) declared = { kind: "block", name: null };
        } else if (inType
          && (m = /^((?:(?:public|private|static|inline|override|dynamic|macro|final|extern|abstract)\s+)*)function\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(rest)) !== null) {
          for (const param of m[3]!.split(",")) {
            const pm = /^\s*\??([A-Za-z_]\w*)\s*(?::|=|$)/.exec(param);
            if (pm && !HAXE_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
          }
          if (m[2] !== "new") {
            register(m[2]!, "method", /\bpublic\b/.test(m[1]!));
          } else {
            skipName(m[2]!);
          }
          declared = { kind: "function", name: m[2] === "new" ? null : m[2]! };
        } else if (inType
          && (m = /^((?:(?:public|private|static|inline|final|extern)\s+)*)(?:var|final)\s+([A-Za-z_]\w*)/.exec(rest)) !== null) {
          skipName(m[2]!);
          if (/\bstatic\b/.test(m[1]!)) {
            register(m[2]!, "const", /\bpublic\b/.test(m[1]!));
          }
        } else if (inEnum) {
          // 枚举构造器名不登记定义、不算引用（参数类型照计）。
          const em = /^([A-Z]\w*)\s*(?:\(|;|$)/.exec(rest)
            ?? /^(?:(?:public|private|static|inline|final)\s+)*(?:var|final)\s+([A-Za-z_]\w*)/.exec(rest);
          if (em && !HAXE_KEYWORDS.has(em[1]!)) skipName(em[1]!);
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > 0) {
        for (let k = 0; k < opens; k++) {
          haxeStack.push(k === 0 && declared
            ? { ...declared, depth: haxeDepth + k + 1 }
            : { kind: "block", name: null, depth: haxeDepth + k + 1 });
        }
        haxePending = null;
      } else if (declared) {
        haxePending = declared;
      }
      haxeDepth = Math.max(0, haxeDepth + opens - closes);
    } else if (gleam) {
      // Gleam：顶层 pub/opaque type（自定义类型按 class、
      // 别名按 type）、fn（function）、const（const）登记，
      // 同名同 kind 只登记首个；导出认 pub，构造器/字段
      // 标签/局部变量/参数不冒充定义（花括号上下文栈区分
      // 类型/函数体/普通块）。external/deprecated 属性一类
      // 属性行不登记，属性名不算引用。定义行参数标签与
      // 参数名不算引用，参数/返回类型名照计。
      const trimmed = line.trim();
      while (gleamStack.length
        && gleamStack[gleamStack.length - 1]!.depth > gleamDepth) {
        gleamStack.pop();
      }
      const ctx = gleamStack[gleamStack.length - 1];
      const inType = ctx?.kind === "type" && ctx.depth === gleamDepth;
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipName(n);
        if (gleamSeen.has(`${k}:${n}`) || GLEAM_KEYWORDS.has(n)) return;
        gleamSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      type GleamDecl = {
        kind: "type" | "function" | "block";
        name: string | null;
      };
      let declared: GleamDecl | null = null;
      if (gleamPending && trimmed.startsWith("{")) {
        declared = gleamPending;
        gleamPending = null;
      }
      let m: RegExpExecArray | null;
      if (gleamDepth === 0 && trimmed && !gleamSkipLines.has(lineNo)
        && !trimmed.startsWith("@")) {
        if ((m = /^(pub\s+)?(opaque\s+)?type\s+([A-Z]\w*)\s*(?:\([^)]*\))?\s*(=|\{|$)/.exec(trimmed)) !== null) {
          // 别名 type X = ... 按 type，自定义类型 { ... }
          // 按 class；opaque 只影响构造器可见性不影响导出。
          register(m[3]!, m[4] === "=" ? "type" : "class", !!m[1]);
          if (m[4] !== "=") declared = { kind: "type", name: m[3]! };
        } else if ((m = /^(pub\s+)?fn\s+([a-z_]\w*)\s*\((.*)$/.exec(trimmed)) !== null) {
          register(m[2]!, "function", !!m[1]);
          declared = { kind: "function", name: m[2]! };
          // 参数标签与参数名不算引用：参数清单可跨行，
          // 只处理本行内顶层逗号分隔的每段冒号前标识符
          // （label name: Type / name: Type / _name: Type）。
          let depth = 0;
          let seg = "";
          const flush = () => {
            const colonAt = seg.indexOf(":");
            const headPart = colonAt >= 0 ? seg.slice(0, colonAt) : seg;
            for (const tok of headPart.matchAll(/[A-Za-z_]\w*/g)) {
              if (!GLEAM_KEYWORDS.has(tok[0])) skipName(tok[0]);
            }
            seg = "";
          };
          for (const ch of m[3]!) {
            if (ch === "(" || ch === "[" || ch === "{") depth++;
            else if (ch === ")" || ch === "]" || ch === "}") {
              if (depth === 0) break;
              depth--;
            }
            if (ch === "," && depth === 0) flush();
            else seg += ch;
          }
          flush();
        } else if ((m = /^(pub\s+)?const\s+([a-z_]\w*)\b/.exec(trimmed)) !== null) {
          register(m[2]!, "const", !!m[1]);
        }
      } else if (inType) {
        // 构造器名不登记定义、不算引用（字段类型照计）；
        // 字段标签由引用口径的冒号规则排除。
        const cm = /^([A-Z]\w*)\s*(?:\(|$)/.exec(trimmed);
        if (cm && !GLEAM_KEYWORDS.has(cm[1]!)) skipName(cm[1]!);
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          gleamStack.push(k === 0 && declared
            ? { ...declared, depth: gleamDepth + k + 1 }
            : { kind: "block", name: null, depth: gleamDepth + k + 1 });
        }
        gleamPending = null;
      } else if (declared && opens === 0) {
        gleamPending = declared;
      } else if (declared) {
        gleamPending = null;
      }
      gleamDepth = Math.max(0, gleamDepth + opens - closes);
    } else if (rescript) {
      // ReScript：顶层与 module 内 module（class）/
      // module type（interface）/type（type）/exception
      // （class）/let·let rec·external（箭头 RHS 按
      // function、其余 const）登记，同名同 kind 只登记
      // 首个；.res 顶层默认导出（.resi 收窄未知不猜，
      // 照登记导出），构造器/字段标签/局部变量/参数
      // 不冒充定义（花括号上下文栈区分 module/类型/
      // 函数体/普通块）。属性 @name 同行或单独成行不
      // 登记，属性名不算引用。定义行参数名不算引用，
      // 参数/返回类型名照计。.resi 的 let name: type
      // 无等号声明照登记（类型含 => 按 function）。
      const trimmed = line.trim();
      while (rescriptStack.length
        && rescriptStack[rescriptStack.length - 1]!.depth > rescriptDepth) {
        rescriptStack.pop();
      }
      const ctx = rescriptStack[rescriptStack.length - 1];
      const inModule = rescriptDepth === 0
        || (ctx?.kind === "module" && ctx.depth === rescriptDepth);
      const inType = ctx?.kind === "type" && ctx.depth === rescriptDepth;
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind) => {
        skipName(n);
        if (rescriptSeen.has(`${k}:${n}`) || RESCRIPT_KEYWORDS.has(n)) return;
        rescriptSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: true });
        }
      };
      type RescriptDecl = {
        kind: "module" | "type" | "function" | "block";
        name: string | null;
      };
      let declared: RescriptDecl | null = null;
      if (rescriptPending && trimmed.startsWith("{")) {
        declared = rescriptPending;
        rescriptPending = null;
      }
      // 同行属性 @react.component / @val 等先剥再认声明。
      const rest = trimmed.replace(/^(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s+)+/, "");
      let m: RegExpExecArray | null;
      if (inModule && rest && !rescriptSkipLines.has(lineNo)
        && !rest.startsWith("@")) {
        if ((m = /^module\s+type\s+([A-Z]\w*)\b/.exec(rest)) !== null) {
          register(m[1]!, "interface");
          declared = { kind: "module", name: m[1]! };
          rescriptLastDecl = "value";
        } else if ((m = /^module\s+([A-Z]\w*)\s*(?::[^=]+)?=/.exec(rest)) !== null
          || (m = /^module\s+([A-Z]\w*)\s*:\s*\{/.exec(rest)) !== null) {
          register(m[1]!, "class");
          declared = { kind: "module", name: m[1]! };
          rescriptLastDecl = "value";
        } else if ((m = /^type\s+(?:rec\s+)?([a-z_]\w*)\b/.exec(rest)) !== null) {
          register(m[1]!, "type");
          declared = { kind: "type", name: m[1]! };
          rescriptLastDecl = "type";
        } else if ((m = /^exception\s+([A-Z]\w*)\b/.exec(rest)) !== null) {
          register(m[1]!, "class");
          rescriptLastDecl = "value";
        } else if ((m = /^(?:let\s+(?:rec\s+)?|external\s+)([a-z_]\w*)\s*(:.*?)?\s*=(?![>])\s*(.*)$/.exec(rest)) !== null
          || (ext === ".resi"
            && (m = /^let\s+([a-z_]\w*)\s*:(.*)$/.exec(rest)) !== null)) {
          const rhs = (m[3] ?? m[2] ?? "").trim();
          const isFn = /^(?:async\s+)?(?:\([^)]*\)|[a-z_]\w*|~\w+)\s*=>/.test(rhs)
            || (/^external\b/.test(rest) && (m[2] ?? "").includes("=>"))
            || (ext === ".resi" && m[3] === undefined && rhs.includes("=>"));
          register(m[1]!, isFn ? "function" : "const");
          if (isFn) declared = { kind: "function", name: m[1]! };
          rescriptLastDecl = "value";
          // 参数名不算引用：箭头前括号内每段冒号前标识符
          // （name / ~label / ~label=name / name: type）。
          const arrowAt = rhs.indexOf("=>");
          if (isFn && arrowAt > 0) {
            const headPart = rhs.slice(0, arrowAt);
            for (const seg of headPart.split(",")) {
              const head = seg.split(/[:=]/)[0]!;
              for (const tok of head.matchAll(/[A-Za-z_]\w*/g)) {
                if (!RESCRIPT_KEYWORDS.has(tok[0])
                  && !/^[A-Z]/.test(tok[0])) skipName(tok[0]);
              }
            }
          }
        } else if ((m = /^and\s+([a-z_]\w*)\s*(:.*?)?\s*=(?![>])\s*(.*)$/.exec(rest)) !== null) {
          // let rec ... and / type ... and 续行：按上一
          // 声明种类登记。
          if (rescriptLastDecl === "type") {
            register(m[1]!, "type");
            declared = { kind: "type", name: m[1]! };
          } else {
            const rhs = (m[3] ?? "").trim();
            const isFn = /^(?:async\s+)?(?:\([^)]*\)|[a-z_]\w*|~\w+)\s*=>/.test(rhs);
            register(m[1]!, isFn ? "function" : "const");
            if (isFn) declared = { kind: "function", name: m[1]! };
          }
        }
      } else if (inType || /^\|\s*[A-Z]/.test(trimmed)) {
        // 变体构造器名不登记定义、不算引用（参数类型照计）。
        const cm = /^\|?\s*([A-Z]\w*)\s*(?:\(|$)/.exec(trimmed);
        if (cm && !RESCRIPT_KEYWORDS.has(cm[1]!)) skipName(cm[1]!);
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          rescriptStack.push(k === 0 && declared
            ? { ...declared, depth: rescriptDepth + k + 1 }
            : { kind: "block", name: null, depth: rescriptDepth + k + 1 });
        }
        rescriptPending = null;
      } else if (declared && opens === 0) {
        rescriptPending = declared;
      } else if (declared) {
        rescriptPending = null;
      }
      rescriptDepth = Math.max(0, rescriptDepth + opens - closes);
    } else if (purescript) {
      // PureScript：module 末段（class）认导出；data/newtype
      // （class）/type（type，type role 不登记）/class
      // （interface，超类约束 <= 后取类名）；foreign import
      // data（class）/foreign import 名（类型含 -> 按
      // function、其余 const）；顶格方程 name args = 按
      // function、name = \x -> 按 function、其余 name =
      // 按 const 登记，同名同 kind 只登记首个，签名行本身
      // 不登记；class 块内缩进签名按 method 登记。导出认
      // module 导出清单（class 方法另认 class Widget），
      // 无清单全导出。data 构造器/记录字段、instance 方法
      // 实现、运算符定义、where/let 局部绑定不冒充定义。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const isExported = (n: string) =>
        purescriptExports === null || purescriptExports.has(n);
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      let moduleDef = false;
      if (indent === 0 && rest.trim()) {
        if (/^class\b/.test(rest)) purescriptContext = "class";
        else if (/^(?:derive\s+(?:newtype\s+)?)?instance\b/.test(rest)) purescriptContext = "instance";
        else if (/^(?:data|newtype)\b/.test(rest)) purescriptContext = "data";
        else purescriptContext = null;
      }
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = /^module\s+([A-Z][\w']*(?:\.[A-Z][\w']*)*)\b/.exec(rest);
        if (m) {
          kind = "class"; name = m[1]!.split(".").pop()!; exported = true;
          moduleDef = true;
        }
      }
      if (!name && indent === 0) {
        m = /^foreign\s+import\s+data\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; exported = isExported(name); }
      }
      if (!name && indent === 0) {
        m = /^foreign\s+import\s+([a-z_][\w']*)\s*::(.*)$/.exec(rest);
        if (m && !PURESCRIPT_KEYWORDS.has(m[1]!)) {
          kind = m[2]!.includes("->") ? "function" : "const";
          name = m[1]!; exported = isExported(name);
        }
      }
      if (!name && indent === 0) {
        m = /^(?:data|newtype)\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) {
          kind = "class"; name = m[1]!; exported = isExported(name);
          // 同行构造器名不登记、不算引用（参数类型照计）。
          const eqAt = rest.indexOf("=");
          if (eqAt >= 0) {
            for (const part of rest.slice(eqAt + 1).split("|")) {
              const cm = /^\s*([A-Z][\w']*)\b/.exec(part);
              if (cm) skipName(cm[1]!);
            }
          }
        }
      }
      if (!name && indent === 0 && !/^type\s+role\b/.test(rest)) {
        m = /^type\s+([A-Z][\w']*)\b/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = isExported(name); }
      }
      if (!name && indent === 0) {
        m = /^class\s+(?:.*<=\s*)?([A-Z][\w']*)\b/.exec(rest);
        if (m) {
          kind = "interface"; name = m[1]!; exported = isExported(name);
          purescriptClassName = name;
        }
      }
      if (!name && indent > 0 && purescriptContext === "class") {
        m = /^([a-z_][\w']*)\s*::/.exec(rest);
        if (m && !PURESCRIPT_KEYWORDS.has(m[1]!)
          && !purescriptSeen.has(`method:${m[1]!}`)) {
          kind = "method"; name = m[1]!;
          exported = isExported(name)
            || (purescriptClassName !== null
              && purescriptExportAllOf.has(purescriptClassName));
        }
      }
      if (!name && indent > 0 && purescriptContext === "data") {
        // 续行构造器名不登记、不算引用。
        const cm = /^\|?\s*([A-Z][\w']*)\b/.exec(rest);
        if (cm) skipName(cm[1]!);
      }
      if (!name && indent > 0 && purescriptContext === "instance") {
        // instance 方法实现头不登记、不算引用（方法名本身）。
        const im = /^([a-z_][\w']*)\b/.exec(rest);
        if (im) skipName(im[1]!);
      }
      if (!name && indent === 0) {
        m = /^([a-z_][\w']*)(.*)$/.exec(rest);
        if (m && !PURESCRIPT_KEYWORDS.has(m[1]!)) {
          const tail = m[2]!;
          // 方程须有顶层 =（==/<=/>= 不算），签名 :: 不登记；
          // 守卫方程 | cond = 同行有 = 照登记。
          const eq = /(?:^|\s)=(?![=>])/.exec(tail);
          if (eq && !/^\s*::/.test(tail)) {
            const args = tail.slice(0, eq.index).trim();
            const rhs = tail.slice(eq.index + eq[0].length).trim();
            const k: SymbolKind = args || rhs.startsWith("\\")
              ? "function" : "const";
            if (!purescriptSeen.has(`${k}:${m[1]!}`)) {
              kind = k; name = m[1]!; exported = isExported(name);
            }
          }
        }
      }
      if (name && !moduleDef) {
        // 同名同 kind 只登记首个（module 末段与同名类型
        // 分属不同命名空间，不互相顶掉）。
        const key = `${kind}:${name}`;
        if (purescriptSeen.has(key)) name = null;
        else purescriptSeen.add(key);
      }
    } else if (elm) {
      // Elm：module 末段（class）认导出；type alias（type）/
      // type 自定义类型（class）/port 名（function）；顶格
      // 方程 name args = 按 function、name = \x -> 按
      // function、其余 name = 按 const 登记，同名同 kind
      // 只登记首个，类型标注行 name : Type 本身不登记
      // （标注名不算引用，类型名照计）。导出认 module
      // exposing 清单（exposing (..) 或无 module 头全
      // 导出，头无 exposing 不导出）。构造器/记录字段/
      // let·case 局部绑定/模式定义不冒充定义。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const isExported = (n: string) =>
        elmExports === null || elmExports.has(n);
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      let moduleDef = false;
      if (indent === 0 && rest.trim()) {
        elmContext = /^type\s+(?!alias\b)/.test(rest) ? "type" : null;
      }
      let m: RegExpExecArray | null = null;
      if (indent === 0) {
        m = /^(?:port\s+|effect\s+)?module\s+([A-Z]\w*(?:\.[A-Z]\w*)*)\b/.exec(rest);
        if (m) {
          kind = "class"; name = m[1]!.split(".").pop()!; exported = true;
          moduleDef = true;
        }
      }
      if (!name && indent === 0) {
        m = /^type\s+alias\s+([A-Z]\w*)\b/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; exported = isExported(name); }
      }
      if (!name && indent === 0) {
        m = /^type\s+([A-Z]\w*)\b/.exec(rest);
        if (m) {
          kind = "class"; name = m[1]!; exported = isExported(name);
          // 同行构造器名不登记、不算引用（参数类型照计）。
          const eqAt = rest.indexOf("=");
          if (eqAt >= 0) {
            for (const part of rest.slice(eqAt + 1).split("|")) {
              const cm = /^\s*([A-Z]\w*)\b/.exec(part);
              if (cm) skipName(cm[1]!);
            }
          }
        }
      }
      if (!name && indent === 0) {
        m = /^port\s+([a-z_]\w*)\s*:/.exec(rest);
        if (m && !ELM_KEYWORDS.has(m[1]!)) {
          kind = "function"; name = m[1]!; exported = isExported(name);
        }
      }
      if (!name && indent > 0 && elmContext === "type") {
        // 续行构造器名不登记、不算引用。
        const cm = /^\|\s*([A-Z]\w*)\b/.exec(rest);
        if (cm) skipName(cm[1]!);
      }
      if (!name && indent === 0) {
        m = /^([a-z_]\w*)(.*)$/.exec(rest);
        if (m && !ELM_KEYWORDS.has(m[1]!)) {
          const tail = m[2]!;
          if (/^\s*:(?!:)/.test(tail)) {
            skipName(m[1]!); // 类型标注行不登记、不算引用
            elmAnnotationLines.add(lineNo);
          } else {
            const eq = /(?:^|\s)=(?![=>])/.exec(tail);
            if (eq) {
              const args = tail.slice(0, eq.index).trim();
              const rhs = tail.slice(eq.index + eq[0].length).trim();
              const k: SymbolKind = args || rhs.startsWith("\\")
                ? "function" : "const";
              if (!elmSeen.has(`${k}:${m[1]!}`)) {
                kind = k; name = m[1]!; exported = isExported(name);
              } else skipName(m[1]!);
            }
          }
        }
      }
      if (name && !moduleDef) {
        const key = `${kind}:${name}`;
        if (elmSeen.has(key)) { skipName(name); name = null; }
        else elmSeen.add(key);
      }
    } else if (fsharp) {
      // F#：namespace/module 末段（class）；type 自定义
      // 类型（class，= interface 按 interface、枚举值
      // 形状按 enum、单类型/函数类型 RHS 按 type 别名）、
      // exception（class）；member/abstract member/
      // override（method）；let（带参数或 fun RHS 按
      // function、其余 const，static let 在类型内按
      // 私有登记）；签名 val（类型含 -> 按 function、
      // 其余 const）登记，同名同 kind 只登记首个。
      // 导出认默认公开，private/internal 不算；DU
      // 构造器/记录字段/局部 let/参数/模式不冒充定义
      // （缩进上下文栈区分 module/type/函数体）。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      const rest = line.slice(indent);
      const skipName = (n: string) => {
        const prior = defLineNames.get(lineNo);
        defLineNames.set(lineNo, prior ? `${prior}\0${n}` : n);
      };
      if (rest.trim()) {
        while (fsharpStack.length
          && indent <= fsharpStack[fsharpStack.length - 1]!.indent) {
          fsharpStack.pop();
        }
      }
      const inKind = (k: string) => fsharpStack.some((x) => x.kind === k);
      let moduleDef = false;
      let m: RegExpExecArray | null = null;
      m = /^namespace\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*$/.exec(rest);
      if (m) {
        kind = "class"; name = m[1]!.split(".").pop()!; exported = true;
        moduleDef = true;
        fsharpSkipLines.add(lineNo);
      }
      if (!name) {
        m = /^module\s+(?:rec\s+)?(private\s+|internal\s+|public\s+)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*(=)?\s*$/.exec(rest);
        if (m) {
          kind = "class"; name = m[2]!.split(".").pop()!;
          exported = !/private|internal/.test(m[1] ?? "");
          moduleDef = true;
          fsharpSkipLines.add(lineNo);
          fsharpStack.push({ kind: "module", indent: m[3] ? indent : indent - 1 });
        }
      }
      if (!name) {
        m = /^(?:type|and)\s+(private\s+|internal\s+|public\s+)?([A-Z][\w']*)\b(.*)$/.exec(rest);
        if (m && (rest.startsWith("type") || inKind("type") || indent === 0)) {
          const tail = m[3]!;
          const eq = /(?:^|\s)=(?![=>])/.exec(tail);
          const rhs = eq ? tail.slice(eq.index + eq[0].length).trim() : "";
          if (/^interface\b/.test(rhs)) kind = "interface";
          else if (/(?:^|\|)\s*[A-Z]\w*\s*=\s*-?\d/.test(rhs)) kind = "enum";
          else if (rhs && !rhs.startsWith("|") && !rhs.startsWith("{")
            && (/^[A-Za-z_][\w.']*(?:<[^>]*>)?$/.test(rhs)
              || (rhs.includes("->") && !/\bof\b/.test(rhs)))) kind = "type";
          else kind = "class";
          name = m[2]!;
          exported = !/private|internal/.test(m[1] ?? "");
          fsharpPendingType = kind === "class" && !rhs
            ? { name, line: lineNo } : null;
          fsharpStack.push({ kind: "type", indent });
          // 同行 DU 构造器名不登记、不算引用。
          if (kind === "class" && rhs.includes("|")) {
            for (const part of rhs.split("|")) {
              const cm = /^\s*([A-Z]\w*)\b/.exec(part);
              if (cm) skipName(cm[1]!);
            }
          }
        }
      }
      if (!name) {
        m = /^exception\s+(private\s+|internal\s+|public\s+)?([A-Z]\w*)\b/.exec(rest);
        if (m) {
          kind = "class"; name = m[2]!;
          exported = !/private|internal/.test(m[1] ?? "");
        }
      }
      if (!name) {
        m = /^(?:(?:static|abstract|override|default)\s+)*member\s+(private\s+|internal\s+|public\s+)?(?:val\s+)?(?:[A-Za-z_]\w*\s*\.\s*)?([A-Za-z_]\w*)\b(.*)$/.exec(rest)
          ?? /^(?:override|default)\s+(private\s+|internal\s+|public\s+)?(?:[A-Za-z_]\w*\s*\.\s*)?([A-Za-z_]\w*)\b(.*)$/.exec(rest);
        if (m && !FSHARP_KEYWORDS.has(m[2]!)) {
          if (/^abstract\b/.test(rest) && fsharpPendingType) {
            const pd = defs.find((d) => d.name === fsharpPendingType!.name
              && d.line === fsharpPendingType!.line);
            if (pd) pd.kind = "interface";
            fsharpPendingType = null;
          }
          kind = "method"; name = m[2]!;
          exported = !/private|internal/.test(m[1] ?? "");
          // 参数名只跳签名括号内的（函数体同行引用照计）。
          const sigTail = m[3]!.split(/(?:^|\s)=(?![=>])/)[0]!;
          for (const grp of sigTail.matchAll(/\(([^)]*)\)/g)) {
            for (const pm of grp[1]!.matchAll(/\b([a-z_]\w*)\b/g)) {
              if (!FSHARP_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
            }
          }
          fsharpStack.push({ kind: "function", indent });
        }
      }
      if (!name) {
        m = /^(static\s+)?let\s+((?:(?:rec|private|internal|public|mutable|inline)\s+)*)([A-Za-z_]\w*)\b(.*)$/.exec(rest);
        if (m && !FSHARP_KEYWORDS.has(m[3]!)) {
          const tail = m[4]!;
          const eq = /(?:^|\s)=(?![=>])/.exec(tail);
          if (eq || tail.trim() === "") {
            const args = eq ? tail.slice(0, eq.index).trim() : tail.trim();
            const rhs = eq ? tail.slice(eq.index + eq[0].length).trim() : "";
            const k: SymbolKind = (args && !args.startsWith(":"))
              || (args.startsWith(":") && args.includes("->"))
              || /^(?:fun|function)\b/.test(rhs) ? "function" : "const";
            const isStatic = !!m[1];
            if (isStatic && inKind("type")) {
              kind = k; name = m[3]!; exported = false;
            } else if (!isStatic && !inKind("function") && !inKind("type")) {
              kind = k; name = m[3]!;
              exported = !/\b(?:private|internal)\b/.test(m[2]!);
            }
            if (name) {
              for (const pm of args.matchAll(/\b([a-z_]\w*)\b/g)) {
                if (!FSHARP_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
              }
            }
            fsharpStack.push({ kind: "function", indent });
          }
        }
      }
      if (!name) {
        m = /^and\s+([a-z_]\w*)\b(.*)$/.exec(rest);
        if (m && !FSHARP_KEYWORDS.has(m[1]!) && !inKind("function")) {
          const tail = m[2]!;
          const eq = /(?:^|\s)=(?![=>])/.exec(tail);
          if (eq) {
            const args = tail.slice(0, eq.index).trim();
            const rhs = tail.slice(eq.index + eq[0].length).trim();
            kind = (args && !args.startsWith(":"))
              || /^(?:fun|function)\b/.test(rhs) ? "function" : "const";
            name = m[1]!; exported = true;
            fsharpStack.push({ kind: "function", indent });
          }
        }
      }
      if (!name && !inKind("type")) {
        m = /^val\s+(?:mutable\s+)?(private\s+|internal\s+|public\s+)?([A-Za-z_]\w*)\s*:(.*)$/.exec(rest);
        if (m && !FSHARP_KEYWORDS.has(m[2]!)) {
          kind = m[3]!.includes("->") ? "function" : "const";
          name = m[2]!;
          exported = !/private|internal/.test(m[1] ?? "");
        }
      }
      if (!name) {
        // DU 构造器/匹配臂构造器名不登记、不算引用。
        const cm = /^\|\s*([A-Z]\w*)\b/.exec(rest);
        if (cm) skipName(cm[1]!);
      }
      if (name && !moduleDef) {
        const key = `${kind}:${name}`;
        if (fsharpSeen.has(key)) { skipName(name); name = null; }
        else fsharpSeen.add(key);
      }
    } else if (solidity) {
      // Solidity：contract/library（class）/interface/
      // struct（class）/enum/type 别名/error（class）/
      // event（合约内 method、文件级 function）/function
      // （文件级 function、合约内 method）/modifier
      // （method）/状态变量与文件级常量（const）登记，
      // 同名同 kind 只登记首个（重载不逐个登记）。类型
      // 与 error/event 默认导出，函数导出认 public/
      // external，状态变量导出认 public（文件级常量
      // 默认导出）；结构体字段/枚举成员/局部变量/参数
      // 不冒充定义（花括号上下文栈区分合约/类型/枚举/
      // 函数体，assembly 块内不登记定义）。定义行参数名/
      // 字段名不算引用，参数/基类/using 类型名照计。
      const trimmed = line.trim();
      // assembly 块内是 Yul，标识符不算 Solidity 引用：
      // 整块行记入跳过集（块内也不登记定义）。
      const assemblyStart = /\bassembly\b/.test(trimmed)
        && solidityStack.some((x) => x.kind === "function");
      if (solidityAssemblyUntil >= 0 || assemblyStart) {
        soliditySkipLines.add(lineNo);
      }
      while (solidityStack.length
        && solidityStack[solidityStack.length - 1]!.depth > solidityDepth) {
        solidityStack.pop();
      }
      const ctx = solidityStack[solidityStack.length - 1];
      const inContract = ctx?.kind === "contract"
        && ctx.depth === solidityDepth;
      const inType = (ctx?.kind === "type" || ctx?.kind === "enum")
        && ctx.depth === solidityDepth;
      const inFunction = solidityStack.some((x) => x.kind === "function");
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      // 多行签名累积：function/modifier/event/error/
      // constructor 签名跨行时攒到 { 或 ; 再解析，定义
      // 行号记签名首行，参数名在各签名行都不算引用。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const sigStart = /^(?:function|modifier|event|error|constructor|receive|fallback)\b/
        .test(trimmed) && (solidityDepth === 0 || inContract);
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (solidityPendingSig) {
        solidityPendingSig.text += ` ${trimmed}`;
        solidityPendingSig.lines.push(lineNo);
        sigLines = solidityPendingSig.lines;
        if (parenDepth(solidityPendingSig.text) > 0
          || (!solidityPendingSig.text.includes("{")
            && !solidityPendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = solidityPendingSig.text;
          declLine = solidityPendingSig.line;
          solidityPendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        solidityPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = declLine) => {
        skipNameAt(ln, n);
        if (soliditySeen.has(`${k}:${n}`) || SOLIDITY_KEYWORDS.has(n)) return;
        soliditySeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const skipParams = (params: string) => {
        for (const part of params.split(",")) {
          const idents = [...part.matchAll(/[A-Za-z_$][\w$]*/g)]
            .map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && idents.length >= 2 && !SOLIDITY_KEYWORDS.has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      type SolidityDecl = {
        kind: "contract" | "type" | "enum" | "function" | "block";
        name: string | null;
      };
      let declared: SolidityDecl | null = null;
      if (solidityPending && trimmed.includes("{")) {
        declared = solidityPending;
        solidityPending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && declText && !soliditySkipLines.has(lineNo)) {
        if (solidityDepth === 0
          && (m = /^(?:abstract\s+)?(contract|interface|library)\s+([A-Za-z_$][\w$]*)\b/.exec(declText)) !== null) {
          register(m[2]!, m[1] === "interface" ? "interface" : "class", true);
          declared = { kind: "contract", name: m[2]! };
          // 同行合约体 contract A { function f() public {} }
          // 的成员照登记。
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            const body = declText.slice(braceAt + 1);
            for (const fm of body.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)([^{;]*)/g)) {
              skipParams(fm[2]!);
              register(fm[1]!, "method", /\b(?:public|external)\b/.test(fm[3]!));
            }
            for (const em of body.matchAll(/\b(event|error)\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g)) {
              skipParams(em[3]!);
              register(em[2]!, em[1] === "error" ? "class" : "method", true);
            }
          }
        } else if ((solidityDepth === 0 || inContract)
          && (m = /^(struct|enum)\s+([A-Za-z_$][\w$]*)\b/.exec(declText)) !== null) {
          register(m[2]!, m[1] === "enum" ? "enum" : "class", true);
          declared = { kind: m[1] === "enum" ? "enum" : "type", name: m[2]! };
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            // 同行结构体字段/枚举成员名不算引用。
            const body = declText.slice(braceAt + 1).replace(/\}\s*;?\s*$/, "");
            for (const seg of body.split(/[;,]/)) {
              const idents = [...seg.matchAll(/[A-Za-z_$][\w$]*/g)]
                .map((x) => x[0]);
              const last = idents[idents.length - 1];
              if (last && !SOLIDITY_KEYWORDS.has(last)) skipName(last);
            }
          }
        } else if ((solidityDepth === 0 || inContract)
          && (m = /^type\s+([A-Za-z_$][\w$]*)\s+is\b/.exec(declText)) !== null) {
          register(m[1]!, "type", true);
        } else if ((solidityDepth === 0 || inContract)
          && (m = /^(event|error)\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(declText)) !== null) {
          skipParams(m[3]!);
          register(m[2]!, m[1] === "error" ? "class"
            : inContract ? "method" : "function", true);
        } else if ((solidityDepth === 0 || inContract)
          && (m = /^function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)(.*)$/.exec(declText)) !== null) {
          skipParams(m[2]!);
          register(m[1]!, inContract ? "method" : "function",
            inContract ? /\b(?:public|external)\b/.test(m[3]!) : true);
          if (!trimmed.endsWith(";")) {
            declared = { kind: "function", name: m[1]! };
          }
        } else if (inContract
          && (m = /^modifier\s+([A-Za-z_$][\w$]*)\s*(?:\(([^)]*)\))?/.exec(declText)) !== null) {
          if (m[2]) skipParams(m[2]);
          register(m[1]!, "method", false);
          if (!trimmed.endsWith(";")) {
            declared = { kind: "function", name: m[1]! };
          }
        } else if (inContract
          && /^(?:constructor|receive|fallback)\s*\(/.test(declText)) {
          const cm = /^(constructor|receive|fallback)\s*\(([^)]*)\)/.exec(declText);
          if (cm) { skipName(cm[1]!); skipParams(cm[2]!); }
          if (!trimmed.endsWith(";")) {
            declared = { kind: "function", name: null };
          }
        } else if ((solidityDepth === 0 || inContract)
          && !/^using\b/.test(declText)
          && (m = /^(.+?)\b([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\])?\s*(?:=(?![>])[^;]*)?;$/.exec(declText)) !== null
          && !SOLIDITY_KEYWORDS.has(m[2]!)
          && /[A-Za-z_$]/.test(m[1]!)
          && !/[(){}]/.test(m[1]!.replace(/\([^)]*\)/g, ""))) {
          // 状态变量/文件级常量：类型 [可见性] [constant/
          // immutable] 名 [= 初值];（mapping 与函数类型
          // 的括号先去掉再判形状）。using 指令不登记，
          // 被用类型名照计引用。
          register(m[2]!, "const",
            solidityDepth === 0 || /\bpublic\b/.test(m[1]!));
        } else if (inType) {
          // 结构体字段/枚举成员名不登记定义、不算引用
          // （字段类型照计）。
          const fm = /([A-Za-z_$][\w$]*)\s*(?:;|,|=|$)/.exec(
            trimmed.replace(/^(?:[A-Za-z_$][\w$.]*(?:\[[^\]]*\])?\s+)+/, ""));
          const first = /^([A-Za-z_$][\w$]*)/.exec(trimmed);
          if (ctx?.kind === "enum") {
            if (first && !SOLIDITY_KEYWORDS.has(first[1]!)) skipName(first[1]!);
          } else if (fm && !SOLIDITY_KEYWORDS.has(fm[1]!)) {
            skipName(fm[1]!);
          }
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          solidityStack.push(k === 0 && declared
            ? { ...declared, depth: solidityDepth + k + 1 }
            : { kind: "block", name: null, depth: solidityDepth + k + 1 });
        }
        solidityPending = null;
      } else if (declared && opens === 0) {
        solidityPending = declared;
      } else if (declared) {
        solidityPending = null;
      }
      solidityDepth = Math.max(0, solidityDepth + opens - closes);
      if (assemblyStart && opens > closes) {
        solidityAssemblyUntil = solidityDepth;
      } else if (solidityAssemblyUntil >= 0
        && solidityDepth < solidityAssemblyUntil) {
        solidityAssemblyUntil = -1;
      }
    } else if (move) {
      // Move：module 末段（class）/struct（class）/enum/
      // fun（function）/const（const）登记，同名同 kind
      // 只登记首个。导出认 public struct/enum 与裸
      // public/entry fun（public(package)/public(friend)
      // 不算），const 模块私有不导出；字段/枚举变体/
      // 局部变量/参数不冒充定义（花括号上下文栈区分
      // module/script/类型/枚举/函数体，spec 块内不登记
      // 定义、标识符不算引用），多行签名累积解析、定义
      // 行号记签名首行。定义行参数名/字段名/类型参数名
      // 不算引用，参数/泛型实参类型名照计。
      const trimmed = line.trim()
        .replace(/^(?:#\[(?:[^\[\]]|\[[^\]]*\])*\]\s*)+/, "");
      const specStart = /^spec\b/.test(trimmed);
      if (moveSpecUntil >= 0 || specStart) {
        moveSkipLines.add(lineNo);
      }
      while (moveStack.length
        && moveStack[moveStack.length - 1]!.depth > moveDepth) {
        moveStack.pop();
      }
      const ctx = moveStack[moveStack.length - 1];
      const inModuleBody = ctx?.kind === "module"
        && ctx.depth === moveDepth;
      const inScriptBody = ctx?.kind === "script"
        && ctx.depth === moveDepth;
      const inType = moveStack.some((x) => x.kind === "type");
      const inEnum = moveStack.some((x) => x.kind === "enum");
      const inFunction = moveStack.some((x) => x.kind === "function");
      const declLevel = !inFunction && !inType && !inEnum
        && (inModuleBody || inScriptBody || moveDepth === 0
          || (ctx?.kind === "block" && ctx.depth === moveDepth));
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      // 多行签名累积：fun/struct/enum/const 签名跨行时
      // 攒到 { 或 ; 再解析，定义行号记签名首行，参数名
      // 在各签名行都不算引用。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const sigStart = declLevel && !specStart
        && /^(?:(?:public(?:\s*\([^)]*\))?|entry|inline|macro|native)\s+)*(?:fun|struct|enum)\b|^const\b/
          .test(trimmed);
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (movePendingSig) {
        movePendingSig.text += ` ${trimmed}`;
        movePendingSig.lines.push(lineNo);
        sigLines = movePendingSig.lines;
        if (parenDepth(movePendingSig.text) > 0
          || (!movePendingSig.text.includes("{")
            && !movePendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = movePendingSig.text;
          declLine = movePendingSig.line;
          movePendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        movePendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = declLine) => {
        skipNameAt(ln, n);
        if (moveSeen.has(`${k}:${n}`) || MOVE_KEYWORDS.has(n)) return;
        moveSeen.add(`${k}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of text) {
          if (ch === "(" || ch === "[" || ch === "{" || ch === "<") depth++;
          else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") depth--;
          if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        return parts;
      };
      const skipParams = (params: string) => {
        for (const part of splitTop(params)) {
          const colon = part.indexOf(":");
          if (colon < 0) continue;
          const idents = [...part.slice(0, colon)
            .matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && !MOVE_KEYWORDS.has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      const skipGenerics = (text: string, afterName: number) => {
        const rest = text.slice(afterName).trimStart();
        if (!rest.startsWith("<")) return;
        let depth = 0;
        let end = 0;
        for (; end < rest.length; end++) {
          if (rest[end] === "<") depth++;
          else if (rest[end] === ">") { depth--; if (depth === 0) break; }
        }
        for (const part of splitTop(rest.slice(1, end))) {
          // phantom T: drop 一类：参数名与能力名都不算引用。
          for (const gm of part.matchAll(/[A-Za-z_]\w*/g)) {
            if (!MOVE_KEYWORDS.has(gm[0])) {
              for (const ln of sigLines) skipNameAt(ln, gm[0]);
            }
          }
        }
      };
      const funExported = (mods: string) => {
        const restricted = /\bpublic\s*\(/.test(mods);
        return !restricted
          && (/\bpublic\b/.test(mods) || /\bentry\b/.test(mods));
      };
      const scanInline = (body: string) => {
        // 同行 module/script 体内的成员照登记（Move 函数
        // 体内不能再声明 fun/struct/enum/const，不误报）。
        for (const fm of body.matchAll(/\b((?:public(?:\s*\([^)]*\))?\s+|entry\s+|inline\s+|macro\s+|native\s+)*)fun\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g)) {
          skipParams(fm[3]!);
          register(fm[2]!, "function", funExported(fm[1]!));
        }
        for (const tm of body.matchAll(/\b(public\s+)?(struct|enum)\s+([A-Za-z_]\w*)/g)) {
          register(tm[3]!, tm[2] === "enum" ? "enum" : "class", !!tm[1]);
        }
        for (const cm of body.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*:/g)) {
          register(cm[1]!, "const", false);
        }
      };
      type MoveDecl = {
        kind: "module" | "script" | "type" | "enum" | "function" | "spec" | "block";
        name: string | null;
      };
      let declared: MoveDecl | null = null;
      if (movePending && trimmed.includes("{")) {
        declared = movePending;
        movePending = null;
      }
      let m: RegExpExecArray | null;
      if (specStart) {
        if (trimmed.includes("{")) declared = { kind: "spec", name: null };
      } else if (!inFunction && declText && !moveSkipLines.has(lineNo)) {
        if (declLevel
          && (m = /^module\s+([A-Za-z0-9_]+)::([A-Za-z_]\w*)\s*([;{])?/.exec(declText)) !== null) {
          if (/^[A-Za-z_]\w*$/.test(m[1]!)) skipName(m[1]!);
          register(m[2]!, "class", true);
          if (m[3] === ";") {
            // Move 2024 分号形态：余下文件都在 module 内。
            moveStack.push({ kind: "module", name: m[2]!, depth: 0 });
          } else {
            declared = { kind: "module", name: m[2]! };
            const braceAt = declText.indexOf("{");
            if (braceAt >= 0) scanInline(declText.slice(braceAt + 1));
          }
        } else if (declLevel && /^script\b/.test(declText)) {
          declared = { kind: "script", name: null };
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) scanInline(declText.slice(braceAt + 1));
        } else if (declLevel
          && (m = /^address\s+([A-Za-z_]\w*|0x[0-9a-fA-F]+)\s*\{/.exec(declText)) !== null) {
          if (/^[A-Za-z_]\w*$/.test(m[1]!)) skipName(m[1]!);
          declared = { kind: "block", name: null };
          const body = declText.slice(declText.indexOf("{") + 1);
          const mm = /\bmodule\s+([A-Za-z0-9_]+)::([A-Za-z_]\w*)/.exec(body);
          if (mm) {
            register(mm[2]!, "class", true);
            scanInline(body.slice(mm.index + mm[0].length));
          }
        } else if (declLevel
          && (m = /^(public\s+)?(struct|enum)\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[3]!, m[2] === "enum" ? "enum" : "class", !!m[1]);
          skipGenerics(declText, m[0].length);
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            declared = {
              kind: m[2] === "enum" ? "enum" : "type", name: m[3]!,
            };
            // 同行字段/变体名不算引用。
            const body = declText.slice(braceAt + 1)
              .replace(/\}\s*;?\s*$/, "");
            for (const seg of body.split(/[;,]/)) {
              const fm = /^\s*([A-Za-z_]\w*)\s*(?::|\{|\(|$)/.exec(seg);
              if (fm && !MOVE_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
              for (const inner of seg.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*:/g)) {
                if (!MOVE_KEYWORDS.has(inner[1]!)) skipName(inner[1]!);
              }
            }
          }
        } else if (declLevel
          && (m = /^((?:public(?:\s*\([^)]*\))?\s+|entry\s+|inline\s+|macro\s+|native\s+)*)fun\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, "function", funExported(m[1]!));
          skipGenerics(declText, m[0].length);
          const parenAt = declText.indexOf("(", m[0].length);
          if (parenAt >= 0) {
            let depth = 0;
            let end = parenAt;
            for (; end < declText.length; end++) {
              if (declText[end] === "(") depth++;
              else if (declText[end] === ")") {
                depth--;
                if (depth === 0) break;
              }
            }
            skipParams(declText.slice(parenAt + 1, end));
            if (declText.slice(end).includes("{")) {
              declared = { kind: "function", name: m[2]! };
            }
          }
        } else if (declLevel
          && (m = /^const\s+([A-Za-z_]\w*)\s*:/.exec(declText)) !== null) {
          register(m[1]!, "const", false);
        } else if (inType) {
          // 结构体字段名不登记定义、不算引用（字段类型照计）。
          const fm = /^([A-Za-z_]\w*)\s*:/.exec(trimmed);
          if (fm && !MOVE_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
        } else if (inEnum) {
          // 枚举变体名与变体字段名不登记、不算引用。
          const vm = /^([A-Za-z_]\w*)\b/.exec(trimmed);
          if (vm && !MOVE_KEYWORDS.has(vm[1]!)) skipName(vm[1]!);
          for (const inner of trimmed.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*:/g)) {
            if (!MOVE_KEYWORDS.has(inner[1]!)) skipName(inner[1]!);
          }
          const fm = /^([A-Za-z_]\w*)\s*:/.exec(trimmed);
          if (fm && !MOVE_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          moveStack.push(k === 0 && declared
            ? { ...declared, depth: moveDepth + k + 1 }
            : { kind: "block", name: null, depth: moveDepth + k + 1 });
        }
        movePending = null;
      } else if (declared && opens === 0) {
        movePending = declared;
      } else if (declared) {
        movePending = null;
      }
      moveDepth = Math.max(0, moveDepth + opens - closes);
      if (specStart && opens > closes) {
        moveSpecUntil = moveDepth;
      } else if (moveSpecUntil >= 0 && moveDepth < moveSpecUntil) {
        moveSpecUntil = -1;
      }
    } else if (cairo) {
      // Cairo：mod（class）/struct（class）/enum/trait
      // （interface）/impl 名（class）/fn（function，
      // trait/impl 内 method）/const/type 登记，同名同
      // kind 只登记首个。导出认 pub（trait/impl 内方法
      // 认所属 trait/impl 的 pub），字段/枚举变体/局部
      // 变量/参数不冒充定义（花括号上下文栈区分
      // module/类型/枚举/trait/impl/函数体），多行签名
      // 累积解析、定义行号记签名首行，属性 #[...] 先剥。
      // 定义行参数名/字段名/类型参数名不算引用，参数/
      // 泛型实参类型名照计。
      const trimmed = line.trim()
        .replace(/^(?:#\[(?:[^\[\]]|\[[^\]]*\])*\]\s*)+/, "");
      while (cairoStack.length
        && cairoStack[cairoStack.length - 1]!.depth > cairoDepth) {
        cairoStack.pop();
      }
      const ctx = cairoStack[cairoStack.length - 1];
      const inModuleBody = ctx?.kind === "module"
        && ctx.depth === cairoDepth;
      const inTraitBody = ctx?.kind === "trait"
        && ctx.depth === cairoDepth;
      const inImplBody = ctx?.kind === "impl"
        && ctx.depth === cairoDepth;
      const inType = cairoStack.some((x) => x.kind === "type");
      const inEnum = cairoStack.some((x) => x.kind === "enum");
      const inFunction = cairoStack.some((x) => x.kind === "function");
      const declLevel = !inFunction && !inType && !inEnum
        && !inTraitBody && !inImplBody
        && (inModuleBody || cairoDepth === 0
          || (ctx?.kind === "block" && ctx.depth === cairoDepth));
      const methodLevel = !inFunction && (inTraitBody || inImplBody);
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      // 多行签名累积：fn/struct/enum/trait/impl/const/
      // type 签名跨行时攒到 { 或 ; 再解析，定义行号记
      // 签名首行，参数名在各签名行都不算引用。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const sigStart = (declLevel || methodLevel)
        && /^(?:(?:pub|extern)\s+)*(?:fn|struct|enum|trait|impl|const|type)\b/
          .test(trimmed);
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (cairoPendingSig) {
        cairoPendingSig.text += ` ${trimmed}`;
        cairoPendingSig.lines.push(lineNo);
        sigLines = cairoPendingSig.lines;
        if (parenDepth(cairoPendingSig.text) > 0
          || (!cairoPendingSig.text.includes("{")
            && !cairoPendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = cairoPendingSig.text;
          declLine = cairoPendingSig.line;
          cairoPendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        cairoPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      // 同名同 kind 只登记首个，但按所属 module/trait/
      // impl 区分（trait 签名与 impl 实现同名方法都登记，
      // 不同 module 同名 fn 都登记）。
      const scopeKey = methodLevel || inModuleBody
        ? ctx?.name ?? "" : "";
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = declLine, scope = scopeKey) => {
        skipNameAt(ln, n);
        if (cairoSeen.has(`${k}:${scope}:${n}`) || CAIRO_KEYWORDS.has(n)) return;
        cairoSeen.add(`${k}:${scope}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of text) {
          if (ch === "(" || ch === "[" || ch === "{" || ch === "<") depth++;
          else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") depth--;
          if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        return parts;
      };
      const skipParams = (params: string) => {
        for (const part of splitTop(params)) {
          const colon = part.indexOf(":");
          if (colon < 0) continue;
          const idents = [...part.slice(0, colon)
            .matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && !CAIRO_KEYWORDS.has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      const skipGenerics = (text: string, afterName: number) => {
        const rest = text.slice(afterName).trimStart();
        if (!rest.startsWith("<")) return;
        let depth = 0;
        let end = 0;
        for (; end < rest.length; end++) {
          if (rest[end] === "<") depth++;
          else if (rest[end] === ">") { depth--; if (depth === 0) break; }
        }
        for (const part of splitTop(rest.slice(1, end))) {
          // T, +Drop<T> 一类：参数名与约束名都不算引用。
          for (const gm of part.matchAll(/[A-Za-z_]\w*/g)) {
            if (!CAIRO_KEYWORDS.has(gm[0])) {
              for (const ln of sigLines) skipNameAt(ln, gm[0]);
            }
          }
        }
      };
      const scanMethods = (body: string, exp: boolean, scope: string) => {
        for (const fm of body.matchAll(/\bfn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g)) {
          skipParams(fm[2]!);
          register(fm[1]!, "method", exp, declLine, scope);
        }
      };
      const scanInline = (body: string, scope: string) => {
        // 同行 module 体内的成员照登记（函数体内不能再
        // 声明 fn/struct/enum/trait/impl，不误报）。
        for (const fm of body.matchAll(/\b(pub\s+)?(?:extern\s+)?fn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g)) {
          skipParams(fm[3]!);
          register(fm[2]!, "function", !!fm[1], declLine, scope);
        }
        for (const tm of body.matchAll(/\b(pub\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/g)) {
          register(tm[3]!, tm[2] === "enum" ? "enum"
            : tm[2] === "trait" ? "interface" : "class", !!tm[1],
            declLine, scope);
        }
        for (const cm of body.matchAll(/\b(pub\s+)?const\s+([A-Za-z_]\w*)\s*:/g)) {
          register(cm[2]!, "const", !!cm[1], declLine, scope);
        }
        for (const tm of body.matchAll(/\b(pub\s+)?type\s+([A-Za-z_]\w*)/g)) {
          register(tm[2]!, "type", !!tm[1], declLine, scope);
        }
      };
      type CairoDecl = {
        kind: "module" | "type" | "enum" | "trait" | "impl" | "function" | "block";
        name: string | null;
        exported: boolean;
      };
      let declared: CairoDecl | null = null;
      if (cairoPending && trimmed.includes("{")) {
        declared = cairoPending;
        cairoPending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && declText && !cairoSkipLines.has(lineNo)) {
        if (declLevel
          && (m = /^(pub\s+)?mod\s+([A-Za-z_]\w*)\s*([;{])?/.exec(declText)) !== null) {
          register(m[2]!, "class", !!m[1]);
          if (m[3] !== ";") {
            declared = { kind: "module", name: m[2]!, exported: !!m[1] };
            const braceAt = declText.indexOf("{");
            if (braceAt >= 0) scanInline(declText.slice(braceAt + 1), m[2]!);
          }
        } else if (declLevel
          && (m = /^(pub\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[3]!, m[2] === "enum" ? "enum"
            : m[2] === "trait" ? "interface" : "class", !!m[1]);
          skipGenerics(declText, m[0].length);
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0 || !declText.endsWith(";")) {
            declared = {
              kind: m[2] === "enum" ? "enum"
                : m[2] === "trait" ? "trait" : "type",
              name: m[3]!, exported: !!m[1],
            };
          }
          if (braceAt >= 0) {
            const body = declText.slice(braceAt + 1)
              .replace(/\}\s*;?\s*$/, "");
            if (m[2] === "trait") {
              scanMethods(body, !!m[1], m[3]!);
            } else {
              // 同行字段/变体名不算引用。
              for (const seg of body.split(/[;,]/)) {
                const fm = /^\s*(?:pub\s+)?([A-Za-z_]\w*)\s*(?::|\{|\(|$)/.exec(seg);
                if (fm && !CAIRO_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
                for (const inner of seg.matchAll(/[{,]\s*(?:pub\s+)?([A-Za-z_]\w*)\s*:/g)) {
                  if (!CAIRO_KEYWORDS.has(inner[1]!)) skipName(inner[1]!);
                }
              }
            }
          }
        } else if (declLevel
          && (m = /^(pub\s+)?impl\s*(?:<[^>]*>)?\s*([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, "class", !!m[1]);
          declared = { kind: "impl", name: m[2]!, exported: !!m[1] };
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            scanMethods(declText.slice(braceAt + 1), !!m[1], m[2]!);
          }
        } else if ((declLevel || methodLevel)
          && (m = /^(pub\s+)?(?:extern\s+)?fn\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, methodLevel ? "method" : "function",
            methodLevel ? !!ctx?.exported : !!m[1]);
          skipGenerics(declText, m[0].length);
          const parenAt = declText.indexOf("(", m[0].length);
          if (parenAt >= 0) {
            let depth = 0;
            let end = parenAt;
            for (; end < declText.length; end++) {
              if (declText[end] === "(") depth++;
              else if (declText[end] === ")") {
                depth--;
                if (depth === 0) break;
              }
            }
            skipParams(declText.slice(parenAt + 1, end));
            if (declText.slice(end).includes("{")
              || !declText.endsWith(";")) {
              declared = { kind: "function", name: m[2]!, exported: false };
            }
          }
        } else if ((declLevel || methodLevel)
          && (m = /^(pub\s+)?const\s+([A-Za-z_]\w*)\s*:/.exec(declText)) !== null) {
          register(m[2]!, "const",
            methodLevel ? !!ctx?.exported : !!m[1]);
        } else if ((declLevel || methodLevel)
          && (m = /^(pub\s+)?type\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, "type",
            methodLevel ? !!ctx?.exported : !!m[1]);
          skipGenerics(declText, m[0].length);
        } else if (inType) {
          // 结构体字段名不登记定义、不算引用（字段类型照计）。
          const fm = /^(?:pub\s+)?([A-Za-z_]\w*)\s*:/.exec(trimmed);
          if (fm && !CAIRO_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
        } else if (inEnum) {
          // 枚举变体名与变体字段名不登记、不算引用。
          const vm = /^([A-Za-z_]\w*)\b/.exec(trimmed);
          if (vm && !CAIRO_KEYWORDS.has(vm[1]!)) skipName(vm[1]!);
          for (const inner of trimmed.matchAll(/[{,]\s*(?:pub\s+)?([A-Za-z_]\w*)\s*:/g)) {
            if (!CAIRO_KEYWORDS.has(inner[1]!)) skipName(inner[1]!);
          }
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          cairoStack.push(k === 0 && declared
            ? { ...declared, depth: cairoDepth + k + 1 }
            : { kind: "block", name: null, depth: cairoDepth + k + 1, exported: false });
        }
        cairoPending = null;
      } else if (declared && opens === 0) {
        cairoPending = declared;
      } else if (declared) {
        cairoPending = null;
      }
      cairoDepth = Math.max(0, cairoDepth + opens - closes);
    } else if (tact) {
      // Tact：contract（class）/trait（interface）/struct
      // （class）/message（class，含 message(0x..) 操作码
      // 形态）/fun（function，extends/native/asm 修饰同
      // 收）/const 登记，顶层定义全导出（无可见性修饰，
      // import 整文件可见）；contract/trait 内 get fun 与
      // init/receive/external/bounced 按 method 导出
      // （ABI 入口），普通 fun（virtual/override/abstract
      // 同）按 method 不导出，成员 const 不导出。字段/
      // 存储变量/局部变量/参数不冒充定义（花括号上下文
      // 栈区分 contract/trait/类型/函数体），多行签名
      // 累积解析、定义行号记签名首行。定义行参数名/字段
      // 名不算引用，参数类型名与 with 的 trait 名照计。
      const trimmed = line.trim();
      while (tactStack.length
        && tactStack[tactStack.length - 1]!.depth > tactDepth) {
        tactStack.pop();
      }
      const ctx = tactStack[tactStack.length - 1];
      const inMemberBody = (ctx?.kind === "contract"
        || ctx?.kind === "trait") && ctx.depth === tactDepth;
      const inType = tactStack.some((x) => x.kind === "type");
      const inFunction = tactStack.some((x) => x.kind === "function");
      const declLevel = !inFunction && !inType && !inMemberBody
        && tactDepth === 0;
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      // 多行签名累积：声明签名跨行时攒到 { 或 ; 再解析，
      // 定义行号记签名首行，参数名在各签名行都不算引用。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const sigStart = (declLevel || inMemberBody)
        && /^(?:(?:extends|native|asm|virtual|override|abstract|get|mutates)\s+)*(?:contract|trait|struct|message|fun|const|init|receive|external|bounced)\b/
          .test(trimmed);
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (tactPendingSig) {
        tactPendingSig.text += ` ${trimmed}`;
        tactPendingSig.lines.push(lineNo);
        sigLines = tactPendingSig.lines;
        if (parenDepth(tactPendingSig.text) > 0
          || (!tactPendingSig.text.includes("{")
            && !tactPendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = tactPendingSig.text;
          declLine = tactPendingSig.line;
          tactPendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        tactPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      const scopeKey = inMemberBody ? ctx?.name ?? "" : "";
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = declLine, scope = scopeKey, force = false) => {
        skipNameAt(ln, n);
        if (tactSeen.has(`${k}:${scope}:${n}`)
          || (!force && TACT_KEYWORDS.has(n))) return;
        tactSeen.add(`${k}:${scope}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of text) {
          if (ch === "(" || ch === "[" || ch === "{" || ch === "<") depth++;
          else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") depth--;
          if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        return parts;
      };
      const skipParams = (params: string) => {
        for (const part of splitTop(params)) {
          const colon = part.indexOf(":");
          if (colon < 0) continue;
          const idents = [...part.slice(0, colon)
            .matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && !TACT_KEYWORDS.has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      const scanInlineMembers = (body: string, scope: string) => {
        // 同行 contract/trait 体内的成员照登记。
        for (const fm of body.matchAll(/\b(get\s+)?(?:(?:virtual|override|abstract)\s+)?fun\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/g)) {
          skipParams(fm[3]!);
          register(fm[2]!, "method", !!fm[1], declLine, scope);
        }
        for (const sm of body.matchAll(/\b(init|receive|external|bounced)\s*\(([^)]*)\)/g)) {
          skipParams(sm[2]!);
          register(sm[1]!, "method", true, declLine, scope, true);
        }
        for (const cm of body.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*:/g)) {
          register(cm[1]!, "const", false, declLine, scope);
        }
      };
      const skipFieldLabels = (body: string) => {
        for (const seg of body.split(";")) {
          const fm = /^\s*([A-Za-z_]\w*)\s*:/.exec(seg);
          if (fm && !TACT_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
        }
      };
      type TactDecl = {
        kind: "contract" | "trait" | "type" | "function" | "block";
        name: string | null;
      };
      let declared: TactDecl | null = null;
      if (tactPending && trimmed.includes("{")) {
        declared = tactPending;
        tactPending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && declText && !tactSkipLines.has(lineNo)) {
        if (declLevel
          && (m = /^(contract|trait)\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, m[1] === "trait" ? "interface" : "class", true);
          declared = {
            kind: m[1] === "trait" ? "trait" : "contract",
            name: m[2]!,
          };
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            scanInlineMembers(declText.slice(braceAt + 1), m[2]!);
          }
        } else if (declLevel
          && (m = /^(struct|message)\s*(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, "class", true);
          declared = { kind: "type", name: m[2]! };
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            skipFieldLabels(declText.slice(braceAt + 1)
              .replace(/\}\s*;?\s*$/, ""));
          }
        } else if ((declLevel || inMemberBody)
          && (m = /^((?:(?:extends|native|asm|virtual|override|abstract|get|mutates)\s+)*)fun\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, inMemberBody ? "method" : "function",
            inMemberBody ? /\bget\b/.test(m[1]!) : true);
          const parenAt = declText.indexOf("(", m[0].length);
          if (parenAt >= 0) {
            let depth = 0;
            let end = parenAt;
            for (; end < declText.length; end++) {
              if (declText[end] === "(") depth++;
              else if (declText[end] === ")") {
                depth--;
                if (depth === 0) break;
              }
            }
            skipParams(declText.slice(parenAt + 1, end));
            if (declText.slice(end).includes("{")
              || !declText.endsWith(";")) {
              declared = { kind: "function", name: m[2]! };
            }
          }
        } else if (inMemberBody
          && (m = /^(init|receive|external|bounced)\s*\(/.exec(declText)) !== null) {
          register(m[1]!, "method", true, declLine, scopeKey, true);
          const parenAt = declText.indexOf("(");
          let depth = 0;
          let end = parenAt;
          for (; end < declText.length; end++) {
            if (declText[end] === "(") depth++;
            else if (declText[end] === ")") {
              depth--;
              if (depth === 0) break;
            }
          }
          skipParams(declText.slice(parenAt + 1, end));
          if (declText.slice(end).includes("{")
            || !declText.endsWith(";")) {
            declared = { kind: "function", name: m[1]! };
          }
        } else if ((declLevel || inMemberBody)
          && (m = /^const\s+([A-Za-z_]\w*)\s*:/.exec(declText)) !== null) {
          register(m[1]!, "const", declLevel);
        } else if (inType || inMemberBody) {
          // 字段/存储变量名不登记定义、不算引用（类型照计）。
          const fm = /^([A-Za-z_]\w*)\s*:/.exec(trimmed);
          if (fm && !TACT_KEYWORDS.has(fm[1]!)) skipName(fm[1]!);
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          tactStack.push(k === 0 && declared
            ? { ...declared, depth: tactDepth + k + 1 }
            : { kind: "block", name: null, depth: tactDepth + k + 1 });
        }
        tactPending = null;
      } else if (declared && opens === 0) {
        tactPending = declared;
      } else if (declared) {
        tactPending = null;
      }
      tactDepth = Math.max(0, tactDepth + opens - closes);
    } else if (huff) {
      // Huff：#define macro/fn（function，MAIN/CONSTRUCTOR
      // 入口导出、其余宏不导出）/constant（const）/table/
      // jumptable/jumptable__packed（const）/function
      // （function，ABI 导出）/event/error（class，ABI
      // 导出）登记，同名同 kind 只登记首个；宏体内标签
      // 不登记定义，宏实参名/ABI 参数名不算引用（签名
      // 段标识符整段跳过，同行宏体在 { 之后照计），多行
      // 签名累积解析、定义行号记签名首行。宏调用
      // NAME(...)、常量 [NAME]、__FUNC_SIG(name) 一类
      // 内建参数名照计引用，操作码/内建名/标签定义行
      // 不计。
      const trimmed = line.trim();
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (huffPendingSig) {
        huffPendingSig.text += ` ${trimmed}`;
        huffPendingSig.lines.push(lineNo);
        sigLines = huffPendingSig.lines;
        if (parenDepth(huffPendingSig.text) > 0) {
          declText = "";
        } else {
          declText = huffPendingSig.text;
          declLine = huffPendingSig.line;
          huffPendingSig = null;
        }
      } else if (huffDepth === 0 && /^#define\b/.test(trimmed)
        && parenDepth(trimmed) > 0) {
        huffPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      if (huffDepth === 0 && declText) {
        const m = /^#define\s+(macro|fn|constant|table|jumptable__packed|jumptable|function|event|error)\s+([A-Za-z_]\w*)/
          .exec(declText);
        if (m && !HUFF_KEYWORDS.has(m[2]!)) {
          const declKind = m[1]!;
          const k: SymbolKind = declKind === "macro" || declKind === "fn"
            || declKind === "function" ? "function"
            : declKind === "event" || declKind === "error" ? "class"
            : "const";
          const exp = declKind === "function" || declKind === "event"
            || declKind === "error"
            || ((declKind === "macro" || declKind === "fn")
              && (m[2] === "MAIN" || m[2] === "CONSTRUCTOR"));
          if (!huffSeen.has(`${k}:${m[2]}`)) {
            huffSeen.add(`${k}:${m[2]}`);
            if (defs.length < MAX_DEFS_PER_FILE) {
              defs.push({
                name: m[2]!, kind: k, file, line: declLine, exported: exp,
              });
            }
          }
          if (declKind === "constant" || declKind === "table"
            || declKind.startsWith("jumptable")) {
            skipNameAt(declLine, m[2]!);
          } else {
            const sig = declText.split("{")[0]!;
            for (const im of sig.matchAll(/[A-Za-z_]\w*/g)) {
              for (const ln of sigLines) skipNameAt(ln, im[0]);
            }
          }
        }
      }
      // 宏体内标签定义行不算引用（标签本身不登记定义）。
      const label = /^([A-Za-z_]\w*):(?!\w)/.exec(trimmed);
      if (label && huffDepth > 0) skipNameAt(lineNo, label[1]!);
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      huffDepth = Math.max(0, huffDepth + opens - closes);
    } else if (yul) {
      // Yul：object "Name"（class，顶层导出、嵌套不
      // 导出）/function（function，不导出）/data "name"
      // （const，不导出）登记，同名同 kind 按所属
      // object 区分、只登记首个（不同 object 同名
      // function 都登记）；let 变量/参数/返回值不冒充
      // 定义，多行 function 签名累积到 { 为止、定义
      // 行号记签名首行，签名段标识符不算引用（同行
      // 函数体在 { 之后照计）。无导入机制，不登记导入
      // 边。注释/字符串（含 hex"..."）整段剥离不误报；
      // 函数调用 name(...) 与 datasize/dataoffset
      // ("Name") 的 object/data 名照计引用，关键字/
      // EVM 内建名不计。
      const raw = rawLines[idx]!;
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean,
        scope: string) => {
        skipNameAt(lineNo, n);
        if (yulSeen.has(`${k}:${scope}:${n}`) || YUL_KEYWORDS.has(n)) {
          return;
        }
        yulSeen.add(`${k}:${scope}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const events: { at: number; kind: string; name: string }[] = [];
      for (let j = 0; j < line.length; j++) {
        if (line[j] === "{" || line[j] === "}") {
          events.push({ at: j, kind: line[j]!, name: "" });
        }
      }
      for (const m of line.matchAll(/\b(object|data)\b/g)) {
        const nm = /^(?:object|data)\s+"([^"]+)"/.exec(raw.slice(m.index));
        if (nm && /^[A-Za-z_$][\w$]*$/.test(nm[1]!)) {
          events.push({ at: m.index, kind: m[1]!, name: nm[1]! });
        }
      }
      const fnDecls: number[] = [];
      for (const m of line.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
        events.push({ at: m.index, kind: "function", name: m[1]! });
        fnDecls.push(m.index);
      }
      events.sort((a, b) => a.at - b.at);
      for (const ev of events) {
        if (ev.kind === "{") {
          yulDepth++;
          if (yulPendingObject !== null) {
            yulStack.push({ name: yulPendingObject, depth: yulDepth });
            yulPendingObject = null;
          }
        } else if (ev.kind === "}") {
          yulDepth = Math.max(0, yulDepth - 1);
          while (yulStack.length
            && yulStack[yulStack.length - 1]!.depth > yulDepth) {
            yulStack.pop();
          }
        } else if (ev.kind === "object") {
          const scope = yulStack[yulStack.length - 1]?.name ?? "";
          register(ev.name, "class", yulStack.length === 0, scope);
          yulPendingObject = ev.name;
        } else if (ev.kind === "data") {
          const scope = yulStack[yulStack.length - 1]?.name ?? "";
          register(ev.name, "const", false, scope);
        } else {
          const scope = yulStack[yulStack.length - 1]?.name ?? "";
          register(ev.name, "function", false, scope);
        }
      }
      // 签名段标识符（函数名/参数/返回值）不算引用。
      const skipIdents = (text: string) => {
        for (const im of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
          skipNameAt(lineNo, im[0]);
        }
      };
      if (yulPendingSig) {
        skipIdents(line.split("{")[0]!);
        if (line.includes("{")) yulPendingSig = false;
      }
      for (const at of fnDecls) {
        const braceAt = line.indexOf("{", at);
        skipIdents(braceAt >= 0 ? line.slice(at, braceAt) : line.slice(at));
        if (braceAt < 0) yulPendingSig = true;
      }
      // let 声明的变量名不算引用（同名遮蔽不追踪）。
      for (const m of line.matchAll(
        /\blet\s+([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)/g)) {
        for (const n of m[1]!.split(",")) skipNameAt(lineNo, n.trim());
      }
    } else if (sv) {
      // SystemVerilog：module/macromodule/interface/
      // program/package/checker/primitive/config/class
      // （含 interface class）/covergroup/clocking（class）、
      // function/task（class 内 method，其余 function）、
      // typedef（enum 按 enum、struct/union/class 按
      // class、其余 type）、parameter/localparam（const，
      // parameter type 按 type）、`define 宏（函数式
      // function、对象式 const）、constraint（method）、
      // property/sequence（function）登记，同名同 kind
      // 按所属作用域路径区分、只登记首个。顶层与
      // package 内定义导出，class 成员除 local/protected
      // 外导出，module/interface/program 内 function/task/
      // typedef 不导出，parameter 导出、localparam 只在
      // package/顶层导出。字段/端口/变量/枚举成员不冒充
      // 定义（关键字块栈区分作用域），function/task/
      // typedef 签名可跨行累积到 ;、定义行号记签名首行，
      // 签名段标识符不算引用。注释/字符串整段剥离不误报；
      // 模块例化 submod u1(...) 计调用，pkg::name 两段
      // 照计，命名端口 .clk(...) 的端口名、标签名、
      // 基于字面量尾段、属性 (* ... *) 内名不计。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo) => {
        skipNameAt(ln, n);
        const scope = svStack.map((x) => x.name).join("/");
        const key = `${k}:${scope}:${n}`;
        if (svSeen.has(key) || SV_KEYWORDS.has(n)) return;
        svSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const container = () => svStack[svStack.length - 1]?.kind;
      const inFunction = () => svStack.some((x) => x.kind === "function");
      const memberExported = (prefix: string) =>
        !/\b(?:local|protected)\b/.test(prefix);
      const trimmed = line.trim();
      const isDirective = trimmed.startsWith("`");
      if (isDirective) {
        const dm = /^`define\s+([A-Za-z_]\w*)(\()?/.exec(trimmed);
        if (dm) register(dm[1]!, dm[2] ? "function" : "const", true);
      } else {
        // 块关键字扫描（endfunction/endtask 延后到签名
        // 解析之后，同行 class 体 method 照登记）。
        const blockRe = /\b(endmodule|endclass|endpackage|endinterface|endprogram|endchecker|endprimitive|endconfig|endgroup|endproperty|endsequence|endclocking|module|macromodule|interface|program|package|checker|primitive|config|class|covergroup|clocking|property|sequence)\b/g;
        let bm: RegExpExecArray | null;
        while ((bm = blockRe.exec(line)) !== null) {
          const kw = bm[1]!;
          const beforeKw = line.slice(0, bm.index);
          if (kw.startsWith("end")) {
            const want: Record<string, string[]> = {
              endmodule: ["module"], endclass: ["class", "interfaceclass"],
              endpackage: ["package"], endinterface: ["interface"],
              endprogram: ["program"], endchecker: ["checker"],
              endprimitive: ["primitive"], endconfig: ["config"],
              endgroup: ["covergroup"], endproperty: ["property"],
              endsequence: ["sequence"], endclocking: ["clocking"],
            };
            const kinds = want[kw]!;
            for (let i = svStack.length - 1; i >= 0; i--) {
              if (kinds.includes(svStack[i]!.kind)) {
                svStack.length = i;
                break;
              }
            }
            const label = /^\s*:\s*([A-Za-z_]\w*)/.exec(
              line.slice(bm.index + kw.length));
            if (label) skipName(label[1]!);
            continue;
          }
          if (inFunction()) continue;
          const rest = line.slice(bm.index + kw.length);
          const nm = /^\s+([A-Za-z_]\w*)/.exec(rest);
          if (!nm || SV_KEYWORDS.has(nm[1]!)) continue;
          const afterName = rest.slice(nm[0].length).trimStart();
          if (kw === "class") {
            if (/\btypedef\s*$/.test(beforeKw)) continue;
            const isIface = /\binterface\s*$/.test(beforeKw);
            const exp = svStack.length === 0 || container() === "package"
              || (container() === "class" && memberExported(beforeKw));
            register(nm[1]!, "class", exp);
            svStack.push({
              kind: isIface ? "interfaceclass" : "class", name: nm[1]!,
            });
          } else if (kw === "interface") {
            if (/\bvirtual\s*$/.test(beforeKw)) continue;
            if (!/^[#(;]/.test(afterName) && !/^import\b/.test(afterName)) {
              continue;
            }
            register(nm[1]!, "class",
              svStack.length === 0 || container() === "package");
            svStack.push({ kind: "interface", name: nm[1]! });
          } else if (kw === "covergroup" || kw === "clocking"
            || kw === "property" || kw === "sequence") {
            if (!/^[(@;]/.test(afterName)) continue;
            register(nm[1]!,
              kw === "property" || kw === "sequence" ? "function" : "class",
              false);
            svStack.push({ kind: kw, name: nm[1]! });
          } else {
            if (!/^[#(;]/.test(afterName) && !/^import\b/.test(afterName)) {
              continue;
            }
            register(nm[1]!, "class",
              svStack.length === 0 || container() === "package");
            svStack.push({
              kind: kw === "macromodule" ? "module" : kw, name: nm[1]!,
            });
          }
        }
        // function/task/typedef 签名累积到首个 ;。
        let declText: string | null = null;
        let declLine = lineNo;
        let sigLines = [lineNo];
        const skipIdents = (text: string, ln: number) => {
          for (const im of text.matchAll(/[A-Za-z_]\w*/g)) {
            skipNameAt(ln, im[0]);
          }
        };
        if (svPendingSig) {
          svPendingSig.text += ` ${trimmed}`;
          svPendingSig.lines.push(lineNo);
          const braceDepth = (svPendingSig.text.match(/\{/g) ?? []).length
            - (svPendingSig.text.match(/\}/g) ?? []).length;
          if (trimmed.includes(";") && braceDepth <= 0) {
            declText = svPendingSig.text;
            declLine = svPendingSig.line;
            sigLines = svPendingSig.lines;
            svPendingSig = null;
          } else {
            skipIdents(line, lineNo);
          }
        } else if (!inFunction()
          && /(?:^|[\s;}])(?:(?:extern|virtual|pure|static|automatic|protected|local|const|import|export)\s+)*(?:function|task|typedef)\b/
            .test(line)) {
          const braceDepth = (line.match(/\{/g) ?? []).length
            - (line.match(/\}/g) ?? []).length;
          if (line.includes(";") && braceDepth <= 0) {
            declText = trimmed;
          } else {
            svPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
            skipIdents(line, lineNo);
          }
        }
        if (declText) {
          const sigPart = /\btypedef\b/.test(declText)
            ? declText : declText.split(";")[0]!;
          for (const ln of sigLines) skipIdents(sigPart, ln);
          const fm = /(?:^|[;{}])\s*((?:(?:extern|virtual|pure|static|automatic|protected|local|const|import|export)\s+)*)(function|task)\b([^;]*);/
            .exec(declText);
          const tm = /\btypedef\b([\s\S]*);/.exec(declText);
          if (fm) {
            const head = fm[3]!.split("(")[0]!
              .replace(/\[[^\]]*\]/g, " ");
            const idents = [...head.matchAll(/[A-Za-z_]\w*/g)]
              .map((x) => x[0])
              .filter((x) => !SV_KEYWORDS.has(x));
            const fname = idents[idents.length - 1];
            if (fname) {
              const inClass = container() === "class"
                || container() === "interfaceclass";
              const exp = svStack.length === 0
                || container() === "package"
                || (inClass && memberExported(fm[1]!));
              register(fname, inClass ? "method" : "function", exp,
                declLine);
              const prototype = /\b(?:extern|pure)\b/.test(fm[1]!)
                || /\bimport\b/.test(fm[1]!)
                || container() === "interfaceclass";
              if (!prototype) {
                svStack.push({ kind: "function", name: fname });
              }
            }
          } else if (tm) {
            const idents = [...tm[1]!.matchAll(/[A-Za-z_]\w*/g)]
              .map((x) => x[0]);
            const tname = idents[idents.length - 1];
            if (tname && !SV_KEYWORDS.has(tname)) {
              const k: SymbolKind = /\benum\b/.test(tm[1]!) ? "enum"
                : /\b(?:struct|union|class)\b/.test(tm[1]!) ? "class"
                : "type";
              const exp = svStack.length === 0
                || container() === "package"
                || (container() === "class"
                  && memberExported(declText.split("typedef")[0]!));
              register(tname, k, exp, declLine);
            }
          }
        }
        if (/\b(?:endfunction|endtask)\b/.test(line)) {
          for (let i = svStack.length - 1; i >= 0; i--) {
            if (svStack[i]!.kind === "function") {
              svStack.length = i;
              break;
            }
          }
          const label = /\b(?:endfunction|endtask)\s*:\s*([A-Za-z_]\w*)/
            .exec(line);
          if (label) skipName(label[1]!);
        }
        if (!svPendingSig) {
          // parameter/localparam（模块头 #() 内同认）。
          for (const pm of line.matchAll(
            /\b(localparam|parameter)\b\s+(type\s+)?(?:([A-Za-z_]\w*)\s+(?:\[[^\]]*\]\s*)?|\[[^\]]*\]\s*)?([A-Za-z_]\w*)\s*(?=[=,;)])/g)) {
            const pname = pm[4]!;
            if (SV_KEYWORDS.has(pname)) continue;
            if (inFunction()) { skipName(pname); continue; }
            const exp = pm[1] === "parameter"
              ? container() !== "covergroup"
              : svStack.length === 0 || container() === "package";
            register(pname, pm[2] ? "type" : "const", exp);
          }
          const cm = /^\s*((?:(?:extern|pure|static|local|protected)\s+)*)constraint\s+([A-Za-z_]\w*)\s*(?:\{|;)/
            .exec(line);
          if (cm && container() === "class") {
            register(cm[2]!, "method", memberExported(cm[1]!));
          }
          const mm = /\bmodport\s+([A-Za-z_]\w*)/.exec(line);
          if (mm) skipName(mm[1]!);
          // 端口名/例化实例名/简单变量名不算引用（类型照计）。
          for (const pm of line.matchAll(
            /\b(?:input|output|inout|ref)\b[^,;()]*?([A-Za-z_]\w*)\s*(?=[,)])/g)) {
            if (!SV_KEYWORDS.has(pm[1]!)) skipName(pm[1]!);
          }
          const inst = /^\s*([A-Za-z_]\w*(?:::[A-Za-z_]\w*)?)\s+(?:#\s*\((?:[^()]|\([^()]*\))*\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)?(?=[=;,()])/
            .exec(line);
          if (inst && !SV_KEYWORDS.has(inst[1]!.split("::")[0]!)
            && !SV_KEYWORDS.has(inst[2]!)) {
            skipName(inst[2]!);
          }
          const closeInst = /^\s*\)\s*([A-Za-z_]\w*)\s*\(/.exec(line);
          if (closeInst && !SV_KEYWORDS.has(closeInst[1]!)) {
            skipName(closeInst[1]!);
          }
          // 标签名不算引用。
          for (const lm of line.matchAll(
            /\b(?:begin|fork|generate|end|join|join_any|join_none)\s*:\s*([A-Za-z_]\w*)/g)) {
            skipName(lm[1]!);
          }
          const leadLabel = /^\s*([A-Za-z_]\w*)\s*:(?!:)/.exec(line);
          if (leadLabel && !SV_KEYWORDS.has(leadLabel[1]!)) {
            skipName(leadLabel[1]!);
          }
        }
      }
    } else if (vhdl) {
      // VHDL：entity/package/context/configuration
      // （class，导出）、architecture/package body
      // （class，不导出）、component（class，package 内
      // 导出）、function/procedure（protected 内 method，
      // package 内声明导出）、type（枚举 enum、record/
      // protected class、其余 type）/subtype（type）、
      // constant/alias/attribute 声明（const，package 内
      // 导出）登记，同名同 kind 按所属作用域路径区分、
      // 只登记首个（名字大小写不敏感，引用归一到定义
      // 名）。信号/变量/端口/generic 参数/记录字段/枚举
      // 字面量不冒充定义（关键字块栈区分声明区与语句
      // 区），声明签名可跨行累积、定义行号记签名首行，
      // 参数名/端口名/标签名/命名关联名/属性名不算
      // 引用。注释/字符串/字符与位串字面量整段剥离
      // 不误报；选中名 lib.pkg.name 各段照计，例化
      // label : entity work.counter 计调用。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo, scopeExtra = "") => {
        skipNameAt(ln, n);
        const scope = vhdlStack.map((x) => `${x.kind}:${x.name.toLowerCase()}`).join("/")
          + (scopeExtra ? `/${scopeExtra}` : "");
        const key = `${k}:${scope}:${n.toLowerCase()}`;
        if (vhdlSeen.has(key) || VHDL_KEYWORDS.has(n.toLowerCase())) return;
        vhdlSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const container = () => vhdlStack[vhdlStack.length - 1];
      const trimmed = line.trim();
      const parenDelta = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      // 名单 : 类型 段（参数/端口/信号/字段）冒号前
      // 名字不算引用，类型名照计。
      const skipDeclNames = (text: string, ln: number) => {
        for (const m of text.matchAll(
          /(?:^|[;(,])\s*(?:(?:signal|variable|constant|file|shared|in|out|inout|buffer|linkage)\s+)*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:(?!=)/gi)) {
          for (const n of m[1]!.split(",")) {
            const name = n.trim();
            if (!VHDL_KEYWORDS.has(name.toLowerCase())) {
              skipNameAt(ln, name);
            }
          }
        }
      };
      const popKind = (kinds: string[]) => {
        for (let i = vhdlStack.length - 1; i >= 0; i--) {
          if (kinds.includes(vhdlStack[i]!.kind)) {
            vhdlStack.length = i;
            return;
          }
        }
      };
      const endScan = (text: string) => {
        for (const m of text.matchAll(
          /\bend\s+(entity|architecture|package\s+body|package|component|context|configuration|function|procedure|process|generate|block|protected\s+body|protected|record|units)\b/gi)) {
          const kw = m[1]!.toLowerCase().replace(/\s+/g, " ");
          popKind([kw === "package body" ? "packagebody"
            : kw === "protected body" ? "protectedbody" : kw]);
        }
      };
      const parseDecl = (text: string, ln: number, sigLines: number[]) => {
        const t = text.trim();
        const pkgExport = container()?.kind === "package"
          || (container()?.kind === "protected"
            && vhdlStack[vhdlStack.length - 2]?.kind === "package");
        let pushed: { kind: string; name: string; begun: boolean }
          | null = null;
        const push = (kind: string, name: string) => {
          pushed = { kind, name, begun: false };
          vhdlStack.push(pushed);
        };
        let m: RegExpExecArray | null;
        if ((m = /^entity\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "class", true, ln);
          push("entity", m[1]!);
        } else if ((m = /^architecture\s+([A-Za-z_]\w*)\s+of\s+([A-Za-z_]\w*)/i
          .exec(t))) {
          register(m[1]!, "class", false, ln, m[2]!.toLowerCase());
          push("architecture", m[1]!);
        } else if ((m = /^package\s+body\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "class", false, ln, "body");
          push("packagebody", m[1]!);
        } else if ((m = /^package\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "class", true, ln);
          if (!/\bis\s+new\b/i.test(t)) push("package", m[1]!);
        } else if ((m = /^component\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "class", pkgExport, ln);
          for (const sl of sigLines) skipDeclNames(t, sl);
          push("component", m[1]!);
        } else if ((m = /^context\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "class", true, ln);
          push("context", m[1]!);
        } else if ((m = /^configuration\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "class", true, ln);
          push("configuration", m[1]!);
        } else if ((m = /^(?:(?:pure|impure)\s+)?(function|procedure)\s+([A-Za-z_]\w*)?/i
          .exec(t))) {
          const inProtected = container()?.kind === "protected"
            || container()?.kind === "protectedbody";
          if (m[2] && !VHDL_KEYWORDS.has(m[2].toLowerCase())) {
            register(m[2], inProtected ? "method" : "function",
              pkgExport, ln);
          }
          for (const sl of sigLines) skipDeclNames(t, sl);
          if (/\bis\b/i.test(t) && !/\bis\s+new\b/i.test(t)) {
            push(m[1]!.toLowerCase(), m[2] ?? "");
          }
        } else if ((m = /^type\s+([A-Za-z_]\w*)\s+is\s+protected\s+body\b/i
          .exec(t))) {
          register(m[1]!, "class", false, ln, "body");
          push("protectedbody", m[1]!);
        } else if ((m = /^type\s+([A-Za-z_]\w*)\s+is\s+protected\b/i
          .exec(t))) {
          register(m[1]!, "class", pkgExport, ln);
          push("protected", m[1]!);
        } else if ((m = /^type\s+([A-Za-z_]\w*)\s+is\s+record\b/i
          .exec(t))) {
          register(m[1]!, "class", pkgExport, ln);
          push("record", m[1]!);
        } else if ((m = /^type\s+([A-Za-z_]\w*)\s+is\s*\(([^)]*)\)/i
          .exec(t))) {
          register(m[1]!, "enum", pkgExport, ln);
          for (const lit of m[2]!.matchAll(/[A-Za-z_]\w*/g)) {
            for (const sl of sigLines) skipNameAt(sl, lit[0]);
          }
        } else if ((m = /^type\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "type", pkgExport, ln);
          if (/\bunits\b/i.test(t)) push("units", m[1]!);
        } else if ((m = /^subtype\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "type", pkgExport, ln);
        } else if ((m = /^constant\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:/i
          .exec(t))) {
          for (const n of m[1]!.split(",")) {
            register(n.trim(), "const", pkgExport, ln);
          }
        } else if ((m = /^(?:alias|attribute)\s+([A-Za-z_]\w*)\s*:/i
          .exec(t))) {
          register(m[1]!, "const", pkgExport, ln);
        }
        const pushedEntry = pushed as { begun: boolean } | null;
        if (pushedEntry && /\bbegin\b/i.test(t)) {
          pushedEntry.begun = true;
        }
        endScan(t);
      };
      const declStart = /^(?:entity|architecture|package|component|context|configuration|type|subtype|constant|alias|attribute|(?:(?:pure|impure)\s+)?(?:function|procedure))\b/i;
      const declComplete = (text: string) => {
        if (parenDelta(text) > 0) return false;
        if (/^(?:entity|architecture|package|context|configuration)\b/i
          .test(text)) {
          return /\bis\b/i.test(text) || text.includes(";");
        }
        if (/^(?:(?:pure|impure)\s+)?(?:function|procedure)\b/i
          .test(text)) {
          return /\bis\b/i.test(text) || text.includes(";");
        }
        if (/^type\b/i.test(text)) {
          return /\bis\s+(?:record|protected|units)\b/i.test(text)
            || text.includes(";");
        }
        return text.includes(";");
      };
      const top = container();
      const declContext = !top
        || ["package", "packagebody", "entity", "component", "context",
          "configuration", "protected", "protectedbody"]
          .includes(top.kind)
        || (["architecture", "function", "procedure", "process",
          "generate", "block"].includes(top.kind) && !top.begun);
      if (vhdlClauseDepth > 0 || /^(?:generic|port)\s*\(/i.test(trimmed)) {
        // generic/port 子句内是接口声明，不登记定义，
        // 端口/generic 名不算引用、类型名照计。
        skipDeclNames(line, lineNo);
        vhdlClauseDepth = Math.max(0, vhdlClauseDepth + parenDelta(line));
      } else if (vhdlPendingSig) {
        vhdlPendingSig.text += ` ${trimmed}`;
        vhdlPendingSig.lines.push(lineNo);
        if (declComplete(vhdlPendingSig.text)) {
          parseDecl(vhdlPendingSig.text, vhdlPendingSig.line,
            vhdlPendingSig.lines);
          vhdlPendingSig = null;
        } else if (/^type\b/i.test(vhdlPendingSig.text)
          && vhdlPendingSig.text.includes("(")) {
          for (const im of line.matchAll(/[A-Za-z_]\w*/g)) {
            skipName(im[0]);
          }
        } else {
          skipDeclNames(line, lineNo);
        }
      } else if (/^end\b/i.test(trimmed)) {
        const endM = /^end\s+(entity|architecture|package\s+body|package|component|context|configuration|function|procedure|process|generate|block|protected\s+body|protected|record|units|loop|case|if)\b\s*([A-Za-z_]\w*)?/i
          .exec(trimmed);
        if (endM) {
          if (endM[2] && !VHDL_KEYWORDS.has(endM[2].toLowerCase())) {
            skipName(endM[2]);
          }
          endScan(trimmed);
        } else {
          const named = /^end\s+([A-Za-z_]\w*)\s*;/i.exec(trimmed);
          if (named && !VHDL_KEYWORDS.has(named[1]!.toLowerCase())) {
            skipName(named[1]!);
            if (top && (top.name.toLowerCase()
              === named[1]!.toLowerCase()
              || ["function", "procedure", "process", "generate",
                "block"].includes(top.kind))) {
              vhdlStack.pop();
            }
          } else if (/^end\s*;/.test(trimmed) && top
            && ["process", "generate", "block"].includes(top.kind)) {
            vhdlStack.pop();
          }
        }
      } else if (/^begin\b/i.test(trimmed)) {
        if (top) top.begun = true;
      } else if (/(?:^|;\s*)(?:([A-Za-z_]\w*)\s*:\s*)?(?:postponed\s+)?process\b/i
        .test(trimmed)
        && (!top || ["architecture", "generate", "block", "entity"]
          .includes(top.kind))) {
        const pm = /(?:^|;\s*)(?:([A-Za-z_]\w*)\s*:\s*)?(?:postponed\s+)?process\b/i
          .exec(trimmed)!;
        if (pm[1]) skipName(pm[1]);
        const entry = { kind: "process", name: pm[1] ?? "",
          begun: /\bbegin\b/i.test(trimmed) };
        vhdlStack.push(entry);
        endScan(trimmed);
      } else if (/^[A-Za-z_]\w*\s*:\s*(?:for|if|case)\b[^;]*\bgenerate\b/i
        .test(trimmed)) {
        const gm = /^([A-Za-z_]\w*)\s*:\s*(?:for\s+([A-Za-z_]\w*)\s+in\b|if\b|case\b)/i
          .exec(trimmed)!;
        skipName(gm[1]!);
        if (gm[2]) skipName(gm[2]);
        vhdlStack.push({ kind: "generate", name: gm[1]!,
          begun: /\bbegin\b/i.test(trimmed) });
        endScan(trimmed);
      } else if (/^[A-Za-z_]\w*\s*:\s*block\b/i.test(trimmed)) {
        const bm = /^([A-Za-z_]\w*)\s*:\s*block\b/i.exec(trimmed)!;
        skipName(bm[1]!);
        vhdlStack.push({ kind: "block", name: bm[1]!,
          begun: /\bbegin\b/i.test(trimmed) });
        endScan(trimmed);
      } else if (declContext && declStart.test(trimmed)
        && !/^attribute\s+[A-Za-z_]\w*\s+of\b/i.test(trimmed)
        && !/^context\s+[A-Za-z_]\w*\s*\./i.test(trimmed)) {
        if (declComplete(trimmed)) {
          parseDecl(trimmed, lineNo, [lineNo]);
        } else {
          vhdlPendingSig = { text: trimmed, line: lineNo,
            lines: [lineNo] };
          skipDeclNames(line, lineNo);
        }
      } else {
        // 信号/变量/文件声明名、记录字段名、标签名、
        // 循环参数名、属性规格名不算引用。
        if (/^(?:signal|variable|shared\s+variable|file)\b/i
          .test(trimmed) || top?.kind === "record") {
          skipDeclNames(line, lineNo);
        }
        if (top?.kind === "units") {
          const um = /^([A-Za-z_]\w*)\b/.exec(trimmed);
          if (um) skipName(um[1]!);
        }
        const label = /^([A-Za-z_]\w*)\s*:(?!=)/.exec(trimmed);
        if (label && !VHDL_KEYWORDS.has(label[1]!.toLowerCase())) {
          skipName(label[1]!);
        }
        for (const fm of line.matchAll(
          /\bfor\s+([A-Za-z_]\w*)\s+(?:in\b|:)/gi)) {
          skipName(fm[1]!);
        }
        const attrSpec = /^attribute\s+([A-Za-z_]\w*)\s+of\b/i
          .exec(trimmed);
        if (attrSpec) skipName(attrSpec[1]!);
      }
    } else if (ada) {
      // Ada：package（class，spec 可见部导出、body 与
      // private 部不导出）、procedure/function（protected
      // 内 method，顶层与 package spec 可见部导出）、
      // entry（method）、type（枚举 enum、record/tagged/
      // interface/protected/task class、其余 type）/
      // subtype（type）、constant/renames（const）、
      // exception（class）、task/protected（class）、
      // generic 实例化与 renames 同名登记；同名同 kind
      // 按所属作用域路径区分、只登记首个（重载不区分，
      // 名字大小写不敏感、引用归一到定义名）。变量/
      // 参数/记录组件/枚举字面量/generic 形式参数不
      // 冒充定义（关键字块栈区分声明区与语句区），
      // 声明签名可跨行累积、定义行号记签名首行，
      // 参数名/组件名/标签名/命名关联名/属性名不算
      // 引用。注释/字符串/字符字面量整段剥离不误报；
      // 选中名 Pkg.Name 各段照计，裸过程调用计调用。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      const top = () => adaStack[adaStack.length - 1];
      // 可见导出：顶层，或祖先全是未进 private 部的
      // package spec / task / protected spec。
      const visibleExport = () => !adaSubunit
        && adaStack.every((x) => (x.kind === "package"
          || x.kind === "task" || x.kind === "protected")
          && !x.privatePart && !x.begun);
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo, scopeExtra = "") => {
        skipNameAt(ln, n);
        const scope = adaStack.map(
          (x) => `${x.kind}:${x.name.toLowerCase()}`).join("/")
          + (scopeExtra ? `/${scopeExtra}` : "");
        const key = `${k}:${scope}:${n.toLowerCase()}`;
        if (adaSeen.has(key) || ADA_KEYWORDS.has(n.toLowerCase())) return;
        adaSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const trimmed = line.trim();
      const parenDelta = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      // 名单 : 类型 段（参数/组件/变量/判别式）冒号前
      // 名字不算引用，类型名照计。
      const skipDeclNames = (text: string, ln: number) => {
        for (const m of text.matchAll(
          /(?:^|[;(,])\s*(?:(?:in\s+out|in|out|access|aliased|constant|not\s+null)\s+)*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:(?!=)/gi)) {
          for (const n of m[1]!.split(",")) {
            const name = n.trim();
            if (!ADA_KEYWORDS.has(name.toLowerCase())) {
              skipNameAt(ln, name);
            }
          }
        }
      };
      const popKind = (kinds: string[]) => {
        for (let i = adaStack.length - 1; i >= 0; i--) {
          if (kinds.includes(adaStack[i]!.kind)) {
            adaStack.length = i;
            return;
          }
        }
      };
      // 行内 end X; / end record; 等收尾（同行体）。
      const endScan = (text: string, ln: number) => {
        for (const m of text.matchAll(
          /\bend\s+(?:(record|loop|if|case|select)\b\s*)?([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)?\s*;/gi)) {
          const endName = m[2]?.split(".").map((x) => x.trim()).pop();
          if (m[2]) {
            for (const seg of m[2].split(".")) {
              const name = seg.trim();
              if (!ADA_KEYWORDS.has(name.toLowerCase())) {
                skipNameAt(ln, name);
              }
            }
          }
          if (m[1]) {
            popKind([m[1].toLowerCase()]);
          } else if (endName) {
            const t = top();
            if (t && (t.name.toLowerCase() === endName.toLowerCase()
              || ["subprogram", "block", "task", "protected",
                "package", "packagebody", "taskbody",
                "protectedbody"].includes(t.kind))) {
              adaStack.pop();
            }
          } else {
            const t = top();
            if (t && ["block", "loop", "if", "case", "select"]
              .includes(t.kind)) {
              adaStack.pop();
            }
          }
        }
      };
      const parseDecl = (text: string, ln: number,
        sigLines: number[]) => {
        const t = text.trim();
        const exp = visibleExport();
        let pushed: { kind: string; name: string; begun: boolean;
          privatePart: boolean } | null = null;
        const push = (kind: string, name: string) => {
          pushed = { kind, name, begun: false, privatePart: false };
          adaStack.push(pushed);
        };
        let m: RegExpExecArray | null;
        const lastSeg = (dotted: string) =>
          dotted.split(".").map((x) => x.trim()).pop()!;
        if (/^separate\s*\(/i.test(t)) {
          adaSubunit = true;
        } else if ((m = /^package\s+body\s+([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)/i
          .exec(t))) {
          register(lastSeg(m[1]!), "class", false, ln, "body");
          if (!/\bis\s+separate\b/i.test(t)) {
            push("packagebody", lastSeg(m[1]!));
          }
        } else if ((m = /^(?:private\s+)?package\s+([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)/i
          .exec(t))) {
          register(lastSeg(m[1]!), "class", exp, ln);
          if (!/\bis\s+new\b/i.test(t) && !/\brenames\b/i.test(t)) {
            push("package", lastSeg(m[1]!));
          }
        } else if ((m = /^(task|protected)\s+body\s+([A-Za-z_]\w*)/i
          .exec(t))) {
          register(m[2]!, "class", false, ln, "body");
          push(`${m[1]!.toLowerCase()}body`, m[2]!);
        } else if ((m = /^(?:task\s+type|task|protected\s+type|protected)\s+([A-Za-z_]\w*)/i
          .exec(t))) {
          const kind = /^task\b/i.test(t) ? "task" : "protected";
          register(m[1]!, "class", exp, ln);
          for (const sl of sigLines) skipDeclNames(t, sl);
          if (/\bis\b/i.test(t) && !/;\s*$/.test(t)) push(kind, m[1]!);
        } else if ((m = /^entry\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "method", exp, ln);
          for (const sl of sigLines) skipDeclNames(t, sl);
          if (/\bis\s*$/.test(t) || /\bis\s+begin\b/i.test(t)) {
            push("subprogram", m[1]!);
          }
        } else if ((m = /^(?:(?:not\s+)?overriding\s+)?(procedure|function)\s+([A-Za-z_]\w*)?/i
          .exec(t))) {
          const inProtected = top()?.kind === "protected"
            || top()?.kind === "protectedbody";
          if (m[2] && !ADA_KEYWORDS.has(m[2].toLowerCase())) {
            register(m[2], inProtected ? "method" : "function",
              exp, ln);
          }
          for (const sl of sigLines) skipDeclNames(t, sl);
          if ((/\bis\s*$/.test(t) || /\bis\s+begin\b/i.test(t))
            && !/\bis\s+(?:new|separate|abstract|null)\b/i.test(t)) {
            push("subprogram", m[2] ?? "");
          }
        } else if ((m = /^type\s+([A-Za-z_]\w*)/i.exec(t))) {
          let k: SymbolKind = "type";
          if (/\bis\s*\(/i.test(t)) k = "enum";
          else if (/\b(?:record|tagged|interface|protected|task)\b/i
            .test(t)) k = "class";
          register(m[1]!, k, exp, ln);
          for (const sl of sigLines) skipDeclNames(t, sl);
          if (k === "enum") {
            const inner = /\(([^)]*)\)/.exec(t);
            if (inner) {
              for (const lit of inner[1]!.matchAll(/[A-Za-z_]\w*/g)) {
                for (const sl of sigLines) skipNameAt(sl, lit[0]);
              }
            }
          }
          if (/\brecord\b/i.test(t) && !/\bnull\s+record\b/i.test(t)
            && !/;\s*$/.test(t)) {
            push("record", m[1]!);
          }
        } else if ((m = /^subtype\s+([A-Za-z_]\w*)/i.exec(t))) {
          register(m[1]!, "type", exp, ln);
        } else if ((m = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(?:aliased\s+)?constant\b/i
          .exec(t))) {
          for (const n of m[1]!.split(",")) {
            register(n.trim(), "const", exp, ln);
          }
        } else if ((m = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*exception\b/i
          .exec(t))) {
          for (const n of m[1]!.split(",")) {
            register(n.trim(), "class", exp, ln);
          }
        } else if ((m = /^([A-Za-z_]\w*)\s*:[^;]*\brenames\b/i
          .exec(t))) {
          register(m[1]!, "const", exp, ln);
        }
        const pushedEntry = pushed as { begun: boolean } | null;
        if (pushedEntry && /\bbegin\b/i.test(t)) {
          pushedEntry.begun = true;
        }
        endScan(t, ln);
      };
      const declStart = /^(?:separate\s*\(|(?:private\s+)?package|task|protected|entry|(?:(?:not\s+)?overriding\s+)?(?:procedure|function)|type|subtype|[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*:\s*(?:(?:aliased\s+)?constant|exception)\b|[A-Za-z_]\w*\s*:[^;]*\brenames\b)/i;
      const declComplete = (text: string) => {
        if (parenDelta(text) > 0) return false;
        if (/^separate\s*\(/i.test(text)) return text.includes(")");
        if (/^(?:(?:private\s+)?package|task|protected)\b/i.test(text)) {
          return /\bis\b/i.test(text) || text.includes(";");
        }
        if (/^(?:entry|(?:(?:not\s+)?overriding\s+)?(?:procedure|function))\b/i
          .test(text)) {
          return text.includes(";") || /\bis\s*$/.test(text)
            || /\bis\s+begin\b/i.test(text);
        }
        if (/^type\b/i.test(text)) {
          return /\brecord\b/i.test(text) || text.includes(";");
        }
        return text.includes(";");
      };
      const t0 = top();
      const declContext = !t0
        || ["package", "packagebody", "task", "protected",
          "taskbody", "protectedbody"]
          .includes(t0.kind)
        || (["subprogram", "block"].includes(t0.kind) && !t0.begun);
      if (adaPendingSig) {
        adaPendingSig.text += ` ${trimmed}`;
        adaPendingSig.lines.push(lineNo);
        if (declComplete(adaPendingSig.text)) {
          parseDecl(adaPendingSig.text, adaPendingSig.line,
            adaPendingSig.lines);
          adaPendingSig = null;
        } else {
          skipDeclNames(line, lineNo);
          if (/^type\b/i.test(adaPendingSig.text)
            && adaPendingSig.text.includes("(")) {
            for (const im of line.matchAll(/[A-Za-z_]\w*/g)) {
              if (!ADA_KEYWORDS.has(im[0].toLowerCase())) {
                skipName(im[0]);
              }
            }
          }
        }
      } else if (/^generic\b/i.test(trimmed)
        && !/^generic\s*;/i.test(trimmed)) {
        // generic 形式部：形式参数不登记定义，攒到
        // 泛型单元声明行再正常解析。
        adaGeneric = true;
        skipDeclNames(line, lineNo);
        const gm = /^generic\s+(?:type|with|package|procedure|function)\s+([A-Za-z_]\w*)/i
          .exec(trimmed);
        if (gm) skipName(gm[1]!);
      } else if (adaGeneric
        && !/^(?:package|procedure|function)\b/i.test(trimmed)) {
        skipDeclNames(line, lineNo);
        const fm = /^(?:type|with\s+(?:package|procedure|function)|[A-Za-z_]\w*\s*:)\s*([A-Za-z_]\w*)?/i
          .exec(trimmed);
        if (fm?.[1]) skipName(fm[1]);
        const lead = /^([A-Za-z_]\w*)\s*:/.exec(trimmed);
        if (lead) skipName(lead[1]!);
      } else if (/^end\b/i.test(trimmed)) {
        adaGeneric = false;
        endScan(trimmed, lineNo);
        const named = /^end\s+([A-Za-z_]\w*)\s*;/i.exec(trimmed);
        if (!named && /^end\s*;/.test(trimmed)) {
          const t = top();
          if (t && ["subprogram", "block"].includes(t.kind)) {
            adaStack.pop();
          }
        }
      } else if (/^private\s*$/.test(trimmed)
        || /^private\s*--/.test(trimmed)) {
        if (t0 && ["package", "task", "protected"].includes(t0.kind)) {
          t0.privatePart = true;
        }
      } else if (/^begin\b/i.test(trimmed)) {
        if (t0 && !t0.begun
          && ["subprogram", "packagebody", "task", "protected",
            "taskbody", "protectedbody", "block"].includes(t0.kind)) {
          t0.begun = true;
        } else {
          adaStack.push({ kind: "block", name: "", begun: true,
            privatePart: false });
        }
        endScan(trimmed, lineNo);
      } else if (/^(?:[A-Za-z_]\w*\s*:\s*)?declare\b/i.test(trimmed)) {
        const lm = /^([A-Za-z_]\w*)\s*:/.exec(trimmed);
        if (lm) skipName(lm[1]!);
        adaStack.push({ kind: "block", name: lm?.[1] ?? "",
          begun: false, privatePart: false });
      } else if (declContext && declStart.test(trimmed)) {
        adaGeneric = false;
        if (declComplete(trimmed)) {
          parseDecl(trimmed, lineNo, [lineNo]);
        } else {
          adaPendingSig = { text: trimmed, line: lineNo,
            lines: [lineNo] };
          skipDeclNames(line, lineNo);
        }
      } else {
        // 声明区变量名、记录组件名、标签名、循环变量、
        // pragma 名不算引用；语句块入栈供 end 对齐。
        if (declContext || t0?.kind === "record") {
          skipDeclNames(line, lineNo);
        }
        const label = /^(?:<<\s*([A-Za-z_]\w*)\s*>>|([A-Za-z_]\w*)\s*:(?!=))/
          .exec(trimmed);
        if (label) skipName((label[1] ?? label[2])!);
        for (const fm of line.matchAll(
          /\bfor\s+(?:all\s+|some\s+)?([A-Za-z_]\w*)\s+(?:in|of)\b/gi)) {
          skipName(fm[1]!);
        }
        const pragma = /^pragma\s+([A-Za-z_]\w*)/i.exec(trimmed);
        if (pragma) skipName(pragma[1]!);
        const blockM = /^(?:[A-Za-z_]\w*\s*:\s*)?(loop|if|case|select)\b/i
          .exec(trimmed)
          ?? /^(?:while|for)\b[^;]*\bloop\b/i.exec(trimmed);
        if (blockM && t0?.begun !== false) {
          const kind = /^(?:while|for)\b/i.test(trimmed)
            ? "loop" : blockM[1]!.toLowerCase();
          if (kind !== "if" || /\bthen\b/i.test(trimmed)) {
            adaStack.push({ kind, name: "", begun: true,
              privatePart: false });
          }
        }
        endScan(trimmed, lineNo);
      }
    } else if (fortran) {
      // Fortran（自由格式）：program/module（class，导出）、
      // submodule/block data（class，不导出）、subroutine/
      // function（pure/elemental/recursive/module 前缀与
      // 类型前缀同收，module 内认 public/private 可见性、
      // 顶层外部导出、contains 后内部过程不导出、submodule
      // 的 module procedure 实现导出）、type 派生类型
      // （class，module 内认可见性）、interface 通用名
      // （interface）、type contains 内 procedure/generic
      // 绑定（method，private 属性不导出）、parameter
      // 常量（const，module 内认可见性）登记；同名同 kind
      // 按所属作用域路径区分、只登记首个（重载不区分，
      // 名字大小写不敏感、引用归一到定义名）。变量/参数/
      // 组件/enumerator/构造名不冒充定义（关键字块栈区分
      // 作用域），续行 & 累积签名、定义行号记签名首行，
      // 参数名/声明名/标签名/命名实参名不算引用。! 注释、
      // 单/双引号字符串（双写转义）整段剥离不误报；
      // 组件 p%x 与成员调用 p%render() 成员名不计，
      // call helper 裸调用计调用，类型构造 point(...)
      // 计调用。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const top = () => fortranStack[fortranStack.length - 1];
      const moduleExported = (n: string) => {
        for (let i = fortranStack.length - 1; i >= 0; i--) {
          const x = fortranStack[i]!;
          if (x.kind !== "module") continue;
          const vis = fortranVisibility.get(x.name.toLowerCase());
          if (!vis) return true;
          const key = n.toLowerCase();
          if (vis.privateNames.has(key)) return false;
          if (vis.publicNames.has(key)) return true;
          return !vis.defaultPrivate;
        }
        return false;
      };
      const inModule = () => fortranStack.some((x) => x.kind === "module");
      let curSigLines: number[] = [lineNo];
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln: number) => {
        for (const sl of curSigLines) skipNameAt(sl, n);
        const scope = fortranStack.map(
          (x) => `${x.kind}:${x.name.toLowerCase()}`).join("/");
        const key = `${k}:${scope}:${n.toLowerCase()}`;
        if (fortranSeen.has(key)
          || FORTRAN_KEYWORDS.has(n.toLowerCase())) return;
        fortranSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string, onSemi = false): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of text) {
          if (ch === "(" || ch === "[") depth++;
          else if (ch === ")" || ch === "]") depth--;
          if ((onSemi ? ch === ";" : ch === ",") && depth === 0) {
            parts.push(cur); cur = "";
          } else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        return parts;
      };
      const skipDeclaredNames = (list: string, sigLines: number[]) => {
        for (const part of splitTop(list)) {
          const nm = /^\s*([A-Za-z_]\w*)/.exec(part);
          if (nm && !FORTRAN_KEYWORDS.has(nm[1]!.toLowerCase())) {
            for (const ln of sigLines) skipNameAt(ln, nm[1]!);
          }
        }
      };
      const skipParams = (text: string, nameEnd: number,
        sigLines: number[]) => {
        const rest = text.slice(nameEnd);
        const parenAt = rest.indexOf("(");
        if (parenAt >= 0 && /^\s*$/.test(rest.slice(0, parenAt))) {
          let depth = 0;
          let end = parenAt;
          for (; end < rest.length; end++) {
            if (rest[end] === "(") depth++;
            else if (rest[end] === ")") {
              depth--;
              if (depth === 0) break;
            }
          }
          for (const part of splitTop(rest.slice(parenAt + 1, end))) {
            const nm = /^\s*([A-Za-z_]\w*)\s*$/.exec(part);
            if (nm && !FORTRAN_KEYWORDS.has(nm[1]!.toLowerCase())) {
              for (const ln of sigLines) skipNameAt(ln, nm[1]!);
            }
          }
        }
        const resultM = /\bresult\s*\(\s*([A-Za-z_]\w*)\s*\)/i.exec(text);
        if (resultM) {
          for (const ln of sigLines) skipNameAt(ln, resultM[1]!);
        }
      };
      const popKind = (kinds: string[]) => {
        for (let i = fortranStack.length - 1; i >= 0; i--) {
          if (kinds.includes(fortranStack[i]!.kind)) {
            fortranStack.length = i;
            return;
          }
        }
      };
      const processSegment = (segRaw: string, ln: number,
        sigLines: number[]) => {
        curSigLines = sigLines;
        let seg = segRaw.trim().replace(/^\d+\s+/, "");
        if (!seg) return;
        const construct = /^([A-Za-z_]\w*)\s*:\s*(do|if|select|where|forall|associate|block|critical)\b/i
          .exec(seg);
        if (construct) {
          skipNameAt(ln, construct[1]!);
          seg = seg.slice(construct[0].length - construct[2]!.length);
        }
        let m: RegExpExecArray | null;
        if (/^end\s*(?:do|if|select|where|forall|associate|block|critical|team)\b/i
          .test(seg) && !/^end\s*block\s+data\b/i.test(seg)) {
          return;
        }
        if ((m = /^end\s*(program|module|submodule|subroutine|function|procedure|type|interface|enum|block\s+data)?\b\s*([A-Za-z_]\w*)?/i
          .exec(seg)) && /^end\b/i.test(seg)) {
          if (m[2] && !FORTRAN_KEYWORDS.has(m[2].toLowerCase())) {
            skipNameAt(ln, m[2]);
          }
          const kindWord = (m[1] ?? "").toLowerCase().replace(/\s+/g, "");
          if (!kindWord) {
            if (fortranStack.length) fortranStack.pop();
          } else if (kindWord === "blockdata") {
            popKind(["blockdata"]);
          } else if (kindWord === "subroutine" || kindWord === "function"
            || kindWord === "procedure") {
            popKind(["subprogram"]);
          } else {
            popKind([kindWord]);
          }
          return;
        }
        if (/^contains\s*$/i.test(seg)) {
          const t = top();
          if (t) t.contains = true;
          return;
        }
        if ((m = /^program\s+([A-Za-z_]\w*)/i.exec(seg))) {
          register(m[1]!, "class", true, ln);
          fortranStack.push({ kind: "program", name: m[1]!,
            contains: false });
          return;
        }
        if ((m = /^submodule\s*\(([^)]*)\)\s*([A-Za-z_]\w*)/i.exec(seg))) {
          for (const segName of m[1]!.split(":")) {
            const parentName = segName.trim();
            if (/^[A-Za-z_]\w*$/.test(parentName)) {
              skipNameAt(ln, parentName);
            }
          }
          register(m[2]!, "class", false, ln);
          fortranStack.push({ kind: "submodule", name: m[2]!,
            contains: false });
          return;
        }
        if ((m = /^module\s+([A-Za-z_]\w*)\s*$/i.exec(seg))
          && !/^(?:procedure|function|subroutine)$/i.test(m[1]!)) {
          register(m[1]!, "class", true, ln);
          fortranStack.push({ kind: "module", name: m[1]!,
            contains: false });
          return;
        }
        if ((m = /^block\s+data\s*([A-Za-z_]\w*)?/i.exec(seg))) {
          if (m[1]) register(m[1], "class", false, ln);
          fortranStack.push({ kind: "blockdata", name: m[1] ?? "",
            contains: false });
          return;
        }
        if ((m = /^module\s+procedure\s*(?:::)?\s*(.+)$/i.exec(seg))) {
          const t = top();
          if (t?.kind === "submodule") {
            const nm = /^([A-Za-z_]\w*)/.exec(m[1]!.trim());
            if (nm) {
              register(nm[1]!, "function", true, ln);
              fortranStack.push({ kind: "subprogram", name: nm[1]!,
                contains: false });
            }
          } else {
            // 通用 interface 内的具体过程清单：已在他处
            // 登记，清单名不算引用。
            skipDeclaredNames(m[1]!, sigLines);
          }
          return;
        }
        const prefix = "(?:(?:pure|elemental|recursive|non_recursive|impure|module)\\s+)*";
        const typeSpec = "(?:(?:integer|real|complex|logical|character|double\\s+precision)(?:\\s*\\([^)]*\\))?|(?:type|class)\\s*\\([^)]*\\))";
        const subM = new RegExp(
          `^${prefix}subroutine\\s+([A-Za-z_]\\w*)`, "i").exec(seg);
        const funM = subM ? null : new RegExp(
          `^(?:${prefix}|${typeSpec}\\s+)*function\\s+([A-Za-z_]\\w*)`,
          "i").exec(seg);
        if (subM || funM) {
          const mm = (subM ?? funM)!;
          const parent = top();
          let exp: boolean;
          if (!parent) exp = true;
          else if (parent.kind === "module") {
            exp = moduleExported(mm[1]!);
          } else if (parent.kind === "submodule") exp = true;
          else if (parent.kind === "interface") {
            exp = inModule() && moduleExported(mm[1]!);
          } else exp = false;
          register(mm[1]!, "function", exp, ln);
          skipParams(seg, mm[0].length, sigLines);
          fortranStack.push({ kind: "subprogram", name: mm[1]!,
            contains: false });
          return;
        }
        if ((m = /^entry\s+([A-Za-z_]\w*)/i.exec(seg))) {
          register(m[1]!, "function", false, ln);
          skipParams(seg, m[0].length, sigLines);
          return;
        }
        if (/^abstract\s+interface\b/i.test(seg)
          || /^interface\s+(?:operator|assignment|read|write)\b/i
            .test(seg)) {
          fortranStack.push({ kind: "interface", name: "",
            contains: false });
          return;
        }
        if ((m = /^interface\s+([A-Za-z_]\w*)/i.exec(seg))) {
          register(m[1]!, "interface",
            inModule() && moduleExported(m[1]!), ln);
          fortranStack.push({ kind: "interface", name: m[1]!,
            contains: false });
          return;
        }
        if (/^enum\b/i.test(seg)) {
          fortranStack.push({ kind: "enum", name: "", contains: false });
          return;
        }
        if ((m = /^type\s*(?:,[^:]*)?::\s*([A-Za-z_]\w*)/i.exec(seg))
          || (m = /^type\s+([A-Za-z_]\w*)\s*$/i.exec(seg))) {
          register(m[1]!, "class",
            inModule() && moduleExported(m[1]!), ln);
          fortranStack.push({ kind: "type", name: m[1]!,
            contains: false });
          return;
        }
        const t = top();
        if (t?.kind === "type" && t.contains
          && (m = /^(procedure|generic)\b([^:]*)::\s*([A-Za-z_]\w*)/i
            .exec(seg))) {
          register(m[3]!, "method", !/\bprivate\b/i.test(m[2]!), ln);
          return;
        }
        if (t?.kind === "interface"
          && (m = /^procedure\s*(?:::)?\s*(.+)$/i.exec(seg))) {
          skipDeclaredNames(m[1]!, sigLines);
          return;
        }
        if ((m = /^(?:public|private)\s*::\s*(.+)$/i.exec(seg))) {
          skipDeclaredNames(m[1]!, sigLines);
          return;
        }
        if (/\bparameter\b/i.test(seg)
          && (m = /::\s*(.+)$/.exec(seg))) {
          for (const part of splitTop(m[1]!)) {
            const nm = /^\s*([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*=/
              .exec(part);
            if (nm) {
              register(nm[1]!, "const",
                inModule() && moduleExported(nm[1]!), ln);
            }
          }
          return;
        }
        if ((m = /^parameter\s*\((.+)\)\s*$/i.exec(seg))) {
          for (const part of splitTop(m[1]!)) {
            const nm = /^\s*([A-Za-z_]\w*)\s*=/.exec(part);
            if (nm) {
              register(nm[1]!, "const",
                inModule() && moduleExported(nm[1]!), ln);
            }
          }
          return;
        }
        if ((m = /^(?:enumerator|common|namelist)\b\s*(?:\/[A-Za-z_]\w*\/)?\s*(?:::)?\s*(.+)$/i
          .exec(seg))) {
          skipDeclaredNames(m[1]!, sigLines);
          return;
        }
        // 声明语句：声明名不算引用，类型名照计。
        const declM = new RegExp(
          `^(?:${typeSpec}|procedure\\s*\\([^)]*\\))(?:\\s*,[^:]*)?::\\s*(.+)$`,
          "i").exec(seg)
          ?? /^(?:allocatable|dimension|intent|optional|pointer|target|save|volatile|asynchronous|contiguous|codimension|value|external|intrinsic)(?:\s*\([^)]*\))?\s*::\s*(.+)$/i
            .exec(seg);
        if (declM) {
          skipDeclaredNames(declM[1]!, sigLines);
          return;
        }
        const oldDecl = new RegExp(
          `^${typeSpec}\\s+([A-Za-z_]\\w*(?:\\s*\\([^)]*\\))?(?:\\s*,\\s*[A-Za-z_]\\w*(?:\\s*\\([^)]*\\))?)*)\\s*$`,
          "i").exec(seg);
        if (oldDecl) {
          skipDeclaredNames(oldDecl[1]!, sigLines);
          return;
        }
        const loopVar = /^do\s+(?:concurrent\s*)?\(?\s*([A-Za-z_]\w*)\s*=/i
          .exec(seg)
          ?? /^forall\s*\(\s*([A-Za-z_]\w*)\s*=/i.exec(seg)
          ?? /^associate\s*\(\s*([A-Za-z_]\w*)\s*=>/i.exec(seg);
        if (loopVar) skipNameAt(ln, loopVar[1]!);
      };
      const trimmed = line.trim();
      let logical = trimmed;
      let logicalLine = lineNo;
      let sigLines = [lineNo];
      if (fortranPendingSig) {
        fortranPendingSig.text += ` ${trimmed.replace(/^&/, "")}`;
        fortranPendingSig.lines.push(lineNo);
        if (trimmed.endsWith("&")) {
          logical = "";
        } else {
          logical = fortranPendingSig.text;
          logicalLine = fortranPendingSig.line;
          sigLines = fortranPendingSig.lines;
          fortranPendingSig = null;
        }
      } else if (trimmed.endsWith("&")) {
        fortranPendingSig = { text: trimmed.replace(/&$/, ""),
          line: lineNo, lines: [lineNo] };
        logical = "";
      }
      if (logical) {
        for (const seg of splitTop(logical.replace(/&/g, " "), true)) {
          processSegment(seg, logicalLine, sigLines);
        }
      }
    } else if (cobol) {
      // COBOL（自由格式为主，固定格式注释行已在剥离
      // 层处理）：PROGRAM-ID（class，顶层导出、嵌套
      // 认 COMMON 导出）/FUNCTION-ID（function，导出）/
      // CLASS-ID（class，导出）/INTERFACE-ID
      // （interface，导出）/METHOD-ID（method，导出）/
      // ENTRY 入口（function，导出）/PROCEDURE
      // DIVISION 内节与段落（function，不导出）/
      // 01·77 CONSTANT 与 78 常量（const，不导出）/
      // 01 TYPEDEF（type，不导出）登记，同名同 kind
      // 按所属单元作用域路径区分、只登记首个，名字
      // 大小写不敏感、连字符名整段认、引用归一到定义
      // 名。数据项/文件/条件名不冒充定义（声明名不算
      // 引用），PROCEDURE DIVISION USING 参数名不算
      // 引用。*> 浮动注释、固定格式 *·/ 注释行、单/
      // 双引号字符串（双写转义）整段剥离不误报；
      // PERFORM 段落、GO TO 段落、CALL 标识符与
      // CALL "程序名" 计调用，限定名 NAME OF/IN
      // GROUP 两段照计。
      const NAME = "[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*";
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipNameAt(lineNo, n);
        if (!/[A-Za-z]/.test(n)) return;
        const scope = cobolStack.map(
          (x) => `${x.kind}:${x.name.toLowerCase()}`).join("/");
        const key = `${k}:${scope}:${n.toLowerCase()}`;
        if (cobolSeen.has(key)
          || COBOL_KEYWORDS.has(n.toLowerCase())) return;
        cobolSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const trimmed = line.trim();
      let m: RegExpExecArray | null;
      if ((m = new RegExp(
        `^(identification|id|environment|data|procedure)\\s+division\\b(.*)$`,
        "i").exec(trimmed))) {
        cobolDivision = m[1]!.toLowerCase() === "id"
          ? "identification" : m[1]!.toLowerCase();
        // PROCEDURE DIVISION USING/BY/RETURNING 参数名
        // 是声明不算引用，类型名照计（此处无类型名）。
        if (cobolDivision === "procedure") {
          for (const tok of m[2]!.split(/[\s,.]+/)) {
            if (new RegExp(`^${NAME}$`).test(tok)
              && !COBOL_KEYWORDS.has(tok.toLowerCase())) {
              skipNameAt(lineNo, tok);
            }
          }
        }
      } else if ((m = new RegExp(
        `^end\\s+(program|function|class|interface|method)\\b\\s*(${NAME})?`,
        "i").exec(trimmed))) {
        if (m[2]) skipNameAt(lineNo, m[2]);
        const kindWord = m[1]!.toLowerCase();
        for (let i = cobolStack.length - 1; i >= 0; i--) {
          if (cobolStack[i]!.kind === kindWord) {
            cobolStack.length = i;
            break;
          }
        }
        cobolDivision = "";
      } else if ((m = new RegExp(
        `^program-id\\s*\\.\\s*(${NAME})\\b(.*)$`, "i").exec(trimmed))) {
        register(m[1]!, "class",
          cobolStack.length === 0 || /\bcommon\b/i.test(m[2]!));
        cobolStack.push({ kind: "program", name: m[1]! });
      } else if ((m = new RegExp(
        `^function-id\\s*\\.\\s*(${NAME})\\b`, "i").exec(trimmed))) {
        register(m[1]!, "function", true);
        cobolStack.push({ kind: "function", name: m[1]! });
      } else if ((m = new RegExp(
        `^class-id\\s*\\.\\s*(${NAME})\\b`, "i").exec(trimmed))) {
        register(m[1]!, "class", true);
        cobolStack.push({ kind: "class", name: m[1]! });
      } else if ((m = new RegExp(
        `^interface-id\\s*\\.\\s*(${NAME})\\b`, "i").exec(trimmed))) {
        register(m[1]!, "interface", true);
        cobolStack.push({ kind: "interface", name: m[1]! });
      } else if ((m = new RegExp(
        `^method-id\\s*\\.\\s*(${NAME})\\b`, "i").exec(trimmed))) {
        register(m[1]!, "method", true);
        cobolStack.push({ kind: "method", name: m[1]! });
      } else if (/^entry\b/i.test(trimmed)) {
        const quoted = /^entry\s+['"]([^'"]+)['"]/i
          .exec(rawLines[lineNo - 1]!.trim());
        const named = new RegExp(`^entry\\s+(${NAME})\\b`, "i")
          .exec(trimmed);
        const entryName = quoted?.[1] ?? named?.[1];
        if (entryName) register(entryName, "function", true);
      } else if (cobolDivision === "procedure"
        && (m = new RegExp(`^(${NAME})\\s+section\\s*\\.`, "i")
          .exec(trimmed))) {
        register(m[1]!, "function", false);
      } else if (cobolDivision === "procedure"
        && (m = new RegExp(`^(${NAME})\\s*\\.(?:\\s|$)`, "i")
          .exec(trimmed))
        && !COBOL_KEYWORDS.has(m[1]!.toLowerCase())) {
        register(m[1]!, "function", false);
      } else if ((m = new RegExp(
        `^(01|77)\\s+(${NAME})\\b(.*)$`, "i").exec(trimmed))) {
        if (/\bconstant\b/i.test(m[3]!)) {
          register(m[2]!, "const", false);
        } else if (/\btypedef\b/i.test(m[3]!)) {
          register(m[2]!, "type", false);
        } else {
          skipNameAt(lineNo, m[2]!);
        }
      } else if ((m = new RegExp(`^78\\s+(${NAME})\\b`, "i")
        .exec(trimmed))) {
        register(m[1]!, "const", false);
      } else if ((m = new RegExp(`^\\d{1,2}\\s+(${NAME})\\b`, "i")
        .exec(trimmed))) {
        skipNameAt(lineNo, m[1]!);
      } else if ((m = new RegExp(
        `^(?:fd|sd|select(?:\\s+optional)?)\\s+(${NAME})\\b`, "i")
        .exec(trimmed))) {
        skipNameAt(lineNo, m[1]!);
      }
    } else if (pascal) {
      // Pascal（Object Pascal/Delphi/FPC）：program/
      // unit/library/package 名（class，导出）、type
      // 段类型（class/record/object 按 class、interface
      // 按 interface、枚举按 enum、别名按 type，泛型
      // 同收）、const/resourcestring 段常量（const）、
      // procedure/function/constructor/destructor/
      // operator（类内与限定实现按 method，其余
      // function）登记，同名同 kind 按所属作用域路径
      // 区分、只登记首个（重载不区分），名字大小写不
      // 敏感、引用归一到定义名。导出认 unit interface
      // 段与类成员 public/published（private/protected
      // 不导出，implementation 段与嵌套例程不导出，
      // interface 声明与实现同名只登记首个）。字段/
      // 属性/变量/参数/枚举成员/标签不冒充定义（声明
      // 名不算引用，类型名照计），声明签名可跨行累积
      // 到 ;、定义行号记签名首行。uses 单元清单与
      // {$I} 包含登记导入边（见导入扫描）；{ }、(* *)、
      // // 注释与单引号字符串（双写转义）整段剥离不
      // 误报；成员 w.Render() 已由通用点访问排除，限定
      // 段 Unit.Helper 的 Unit 与类型名照计，裸过程
      // 调用 Helper; 计调用（见 call 口径）。
      const trimmed0 = line.trim();
      if (!pascalSkipLines.has(lineNo) && trimmed0) {
        const skipNameAt = (ln: number, n: string) => {
          const prior = defLineNames.get(ln);
          defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
        };
        const top = () => pascalStack[pascalStack.length - 1];
        const inTypeBody = () => {
          const t = top();
          return !!t && (t.kind === "class" || t.kind === "record"
            || t.kind === "interface" || t.kind === "object");
        };
        const scopePath = () => pascalStack
          .filter((x) => x.kind !== "block")
          .map((x) => x.name.toLowerCase()).join("/");
        const enclosingRoutine = () => pascalStack
          .some((x) => x.kind === "routine");
        const register = (n: string, k: SymbolKind, exp: boolean,
          ln = lineNo, scope = scopePath()) => {
          skipNameAt(ln, n);
          const key = `${k}:${scope}:${n.toLowerCase()}`;
          if (pascalSeen.has(key)
            || PASCAL_KEYWORDS.has(n.toLowerCase())) return;
          pascalSeen.add(key);
          if (defs.length < MAX_DEFS_PER_FILE) {
            defs.push({ name: n, kind: k, file, line: ln, exported: exp });
          }
        };
        const depthOf = (text: string) => {
          let d = 0;
          for (const ch of text) {
            if (ch === "(" || ch === "[") d++;
            else if (ch === ")" || ch === "]") d--;
          }
          return d;
        };
        const splitTop = (text: string, sep: string): string[] => {
          const parts: string[] = [];
          let depth = 0;
          let cur = "";
          for (const ch of text) {
            if (ch === "(" || ch === "[" || ch === "<") depth++;
            else if (ch === ")" || ch === "]" || ch === ">") depth--;
            if (ch === sep && depth === 0) { parts.push(cur); cur = ""; }
            else cur += ch;
          }
          if (cur.trim()) parts.push(cur);
          return parts;
        };
        const skipGenericParams = (text: string, lns: number[]) => {
          for (const gm of text.matchAll(/<([^<>]*)>/g)) {
            for (const part of gm[1]!.split(",")) {
              const nm = part.trim().split(/[:\s]/)[0]!;
              if (/^[A-Za-z_]\w*$/.test(nm)
                && !PASCAL_KEYWORDS.has(nm.toLowerCase())) {
                for (const ln of lns) skipNameAt(ln, nm);
              }
            }
          }
        };
        const skipParams = (text: string, lns: number[]) => {
          const open = text.indexOf("(");
          if (open < 0) return;
          let depth = 0;
          let end = text.length;
          for (let j = open; j < text.length; j++) {
            if (text[j] === "(") depth++;
            else if (text[j] === ")") {
              depth--;
              if (depth === 0) { end = j; break; }
            }
          }
          const inner = text.slice(open + 1, end);
          for (const part of splitTop(inner, ";")) {
            const colon = part.indexOf(":");
            if (colon < 0) continue;
            const namesPart = part.slice(0, colon)
              .replace(/\b(?:var|const|out|ref)\b/gi, " ");
            for (const nm of namesPart.split(",")) {
              const name = nm.trim();
              if (/^[A-Za-z_]\w*$/.test(name)
                && !PASCAL_KEYWORDS.has(name.toLowerCase())) {
                for (const ln of lns) skipNameAt(ln, name);
              }
            }
          }
        };
        const skipDeclNames = (text: string, lns: number[]) => {
          for (const seg of splitTop(text, ";")) {
            const m = /^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::|=)/.exec(seg);
            if (!m) continue;
            for (const nm of m[1]!.split(",")) {
              const name = nm.trim();
              if (!PASCAL_KEYWORDS.has(name.toLowerCase())) {
                for (const ln of lns) skipNameAt(ln, name);
              }
            }
          }
        };
        const processBlockTokens = (text: string) => {
          for (const tm of text.matchAll(/\b(begin|case|try|asm|end)\b/gi)) {
            const word = tm[1]!.toLowerCase();
            if (word === "begin") {
              const t = top();
              if (t?.kind === "routine" && !t.begun) {
                t.begun = true;
                t.declSection = "";
                pascalStack.push({ kind: "block", name: t.name,
                  visibility: "", begun: true, declSection: "",
                  routineBody: true, exported: false });
              } else {
                pascalStack.push({ kind: "block", name: "",
                  visibility: "", begun: true, declSection: "",
                  routineBody: false, exported: false });
              }
            } else if (word === "case") {
              // record 变体 case 不另开 end 块（record 的
              // end 收尾）；语句 case 才开块。
              if (top()?.kind !== "record"
                && pascalStack.some((x) => x.kind === "block")) {
                pascalStack.push({ kind: "block", name: "",
                  visibility: "", begun: true, declSection: "",
                  routineBody: false, exported: false });
              }
            } else if (word === "try" || word === "asm") {
              pascalStack.push({ kind: "block", name: "",
                visibility: "", begun: true, declSection: "",
                routineBody: false, exported: false });
            } else if (word === "end") {
              const t = top();
              if (t && t.kind !== "routine") {
                pascalStack.pop();
                if (t.routineBody && top()?.kind === "routine") {
                  pascalStack.pop();
                }
              }
            }
          }
        };
        const memberExported = () => {
          const t = top()!;
          return t.exported && t.visibility !== "private"
            && t.visibility !== "protected";
        };
        const declExported = () => inTypeBody() ? memberExported()
          : pascalUnitSection === "interface" && !enclosingRoutine();
        const finishRoutine = (text: string, ln: number, lns: number[]) => {
          const m = /^(?:class\s+)?(procedure|function|constructor|destructor|operator)\s+([A-Za-z_]\w*(?:\s*<[^<>]*>)?(?:\s*\.\s*[A-Za-z_]\w*(?:\s*<[^<>]*>)?)*)/i
            .exec(text);
          if (!m) return;
          skipParams(text, lns);
          skipGenericParams(m[2]!, lns);
          const chain = m[2]!.replace(/<[^<>]*>/g, " ")
            .split(".").map((x) => x.trim())
            .filter((x) => /^[A-Za-z_]\w*$/.test(x));
          const semi = text.indexOf(";");
          const remainder = semi >= 0 ? text.slice(semi + 1) : "";
          const noBody = /\b(?:forward|external)\b/i.test(remainder);
          if (chain.length >= 2) {
            const name = chain[chain.length - 1]!;
            const scope = chain.slice(0, -1)
              .map((x) => x.toLowerCase()).join("/");
            register(name, "method",
              pascalUnitSection === "interface", ln, scope);
            if (!noBody && pascalUnitSection !== "interface") {
              pascalStack.push({ kind: "routine", name,
                visibility: "", begun: false, declSection: "",
                routineBody: false, exported: false });
            }
          } else if (inTypeBody()) {
            register(chain[0]!, "method", memberExported(), ln,
              scopePath());
          } else {
            const exp = pascalUnitSection === "interface"
              && !enclosingRoutine();
            register(chain[0]!, "function", exp, ln, scopePath());
            if (!noBody && pascalUnitSection !== "interface") {
              pascalStack.push({ kind: "routine", name: chain[0]!,
                visibility: "", begun: false, declSection: "",
                routineBody: false, exported: false });
            }
          }
          if (remainder) processBlockTokens(remainder);
        };
        const finishType = (text: string, ln: number, lns: number[]) => {
          const m = /^([A-Za-z_]\w*)\s*(<[^<>]*>)?\s*=\s*(.*)$/.exec(text);
          if (!m) return;
          if (m[2]) skipGenericParams(m[2], lns);
          const name = m[1]!;
          const rhs = m[3]!.trim();
          const exp = declExported();
          const scope = scopePath();
          if (rhs.startsWith("(")) {
            register(name, "enum", exp, ln, scope);
            const inner = rhs.slice(1, rhs.lastIndexOf(")"));
            for (const part of splitTop(inner, ",")) {
              const nm = part.trim().split(/[\s=]/)[0]!;
              if (/^[A-Za-z_]\w*$/.test(nm)
                && !PASCAL_KEYWORDS.has(nm.toLowerCase())) {
                for (const l of lns) skipNameAt(l, nm);
              }
            }
            return;
          }
          const bodyM = /^(?:packed\s+)?(class|record|interface|object)\b(.*)$/i
            .exec(rhs);
          if (bodyM && !/^class\s+of\b/i.test(rhs)) {
            const word = bodyM[1]!.toLowerCase();
            register(name, word === "interface" ? "interface" : "class",
              exp, ln, scope);
            const rest = bodyM[2]!.trim();
            if (/^;/.test(rest)) return; // 前向声明 class;
            if (/\bend\b/i.test(rest)) {
              // 同行体：内层方法照登记，字段名不算引用。
              for (const fm of rest.matchAll(/\b(?:class\s+)?(?:procedure|function|constructor|destructor)\s+([A-Za-z_]\w*)/gi)) {
                register(fm[1]!, "method", exp, ln,
                  scope ? `${scope}/${name.toLowerCase()}`
                    : name.toLowerCase());
              }
              return;
            }
            pascalStack.push({ kind: word, name,
              visibility: "public", begun: true, declSection: "",
              routineBody: false, exported: exp });
            return;
          }
          if (/^(?:reference\s+to\s+)?(?:procedure|function)\b/i.test(rhs)) {
            skipParams(rhs, lns);
          }
          register(name, "type", exp, ln, scope);
        };
        const finishConst = (text: string, ln: number, lns: number[]) => {
          const m = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=/.exec(text);
          if (!m) return;
          register(m[1]!, "const", declExported(), ln, scopePath());
          void lns;
        };
        const processDecl = (section: string, text: string,
          ln: number, lns: number[]) => {
          const isBodyType = section === "type"
            && /^[A-Za-z_]\w*\s*(?:<[^<>]*>)?\s*=\s*(?:packed\s+)?(?:class|record|interface|object)\b/i
              .test(text)
            && !/=\s*class\s+of\b/i.test(text);
          if (!isBodyType && depthOf(text) > 0) {
            pascalPending = { text, line: ln, lines: lns, kind: section };
            return;
          }
          if (!isBodyType && !text.includes(";")) {
            pascalPending = { text, line: ln, lines: lns, kind: section };
            return;
          }
          if (isBodyType) {
            if (depthOf(text) > 0) {
              pascalPending = { text, line: ln, lines: lns, kind: section };
              return;
            }
            finishType(text, ln, lns);
            return;
          }
          for (const seg of splitTop(text, ";")) {
            const decl = seg.trim();
            if (!decl) continue;
            if (section === "type") finishType(decl, ln, lns);
            else if (section === "const" || section === "resourcestring") {
              finishConst(decl, ln, lns);
            } else if (section === "label") {
              for (const nm of decl.split(",")) {
                const name = nm.trim();
                if (/^[A-Za-z_]\w*$/.test(name)) {
                  for (const l of lns) skipNameAt(l, name);
                }
              }
            } else {
              skipDeclNames(decl, lns);
            }
          }
        };
        const currentSection = () => {
          const t = top();
          if (t && (t.kind === "routine" || inTypeBody())) {
            return t.declSection;
          }
          return pascalDeclSection;
        };
        const setSection = (section: string) => {
          const t = top();
          if (t && (t.kind === "routine" || inTypeBody())) {
            t.declSection = section;
          } else {
            pascalDeclSection = section;
          }
        };
        // 跨行签名累积：攒到 ;（括号深度归零）再解析，
        // 定义行号记签名首行。
        if (pascalPending) {
          pascalPending.text += ` ${trimmed0}`;
          pascalPending.lines.push(lineNo);
          const pending = pascalPending;
          if (depthOf(pending.text) > 0
            || !pending.text.includes(";")) {
            // 仍未攒完，本行不另行解析。
          } else {
            pascalPending = null;
            if (pending.kind === "routine") {
              finishRoutine(pending.text, pending.line, pending.lines);
            } else {
              processDecl(pending.kind, pending.text,
                pending.line, pending.lines);
            }
          }
        } else {
          // 属性 [Attr] 前缀剥掉再分发（属性名照计引用）。
          let trimmed = trimmed0.replace(
            /^(?:\[[^\]]*\]\s*)+/, "");
          let m: RegExpExecArray | null;
          if (/^interface\s*;?$/.test(trimmed)
            && pascalStack.length === 0) {
            pascalUnitSection = "interface";
            pascalDeclSection = "";
          } else if (/^implementation\b/i.test(trimmed)
            && pascalStack.length === 0) {
            pascalUnitSection = "implementation";
            pascalDeclSection = "";
          } else if (/^(?:initialization|finalization)\b/i.test(trimmed)
            && pascalStack.length === 0) {
            pascalUnitSection = "implementation";
            pascalDeclSection = "";
          } else if ((m = /^(program|unit|library|package)\s+([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*;/i
            .exec(trimmed))) {
            const segs = m[2]!.split(".").map((x) => x.trim());
            register(segs[segs.length - 1]!, "class", true, lineNo, "");
            pascalDeclSection = "";
          } else if (inTypeBody()) {
            const visM = /^(?:strict\s+)?(private|protected|public|published)\b\s*(.*)$/i
              .exec(trimmed);
            if (visM) {
              top()!.visibility = visM[1]!.toLowerCase();
              top()!.declSection = "";
              trimmed = visM[2]!.trim();
            }
            if (trimmed) {
              const secM = /^(?:class\s+)?(const|type|var|threadvar|resourcestring)\b\s*(.*)$/i
                .exec(trimmed);
              if (/^(?:class\s+)?(?:procedure|function|constructor|destructor|operator)\b/i
                .test(trimmed)) {
                top()!.declSection = "";
                if (depthOf(trimmed) > 0 || !trimmed.includes(";")) {
                  pascalPending = { text: trimmed, line: lineNo,
                    lines: [lineNo], kind: "routine" };
                } else {
                  finishRoutine(trimmed, lineNo, [lineNo]);
                }
              } else if (secM) {
                top()!.declSection = secM[1]!.toLowerCase();
                if (secM[2]!.trim()) {
                  processDecl(top()!.declSection, secM[2]!.trim(),
                    lineNo, [lineNo]);
                }
              } else if ((m = /^(?:class\s+)?property\s+([A-Za-z_]\w*)/i
                .exec(trimmed))) {
                skipNameAt(lineNo, m[1]!);
                const bracket = /\[([^\]]*)\]/.exec(trimmed);
                if (bracket) {
                  skipDeclNames(bracket[1]!, [lineNo]);
                }
              } else if (currentSection()) {
                processDecl(currentSection(), trimmed, lineNo, [lineNo]);
              } else if (/^case\b/i.test(trimmed)) {
                const tag = /^case\s+([A-Za-z_]\w*)\s*:/i.exec(trimmed);
                if (tag) skipNameAt(lineNo, tag[1]!);
              } else if (/^end\b/i.test(trimmed)) {
                processBlockTokens(trimmed);
              } else {
                // 字段/变体分支字段：声明名不算引用，
                // 类型名照计。
                skipDeclNames(trimmed, [lineNo]);
                for (const seg of trimmed.matchAll(/\(([^()]*)\)/g)) {
                  skipDeclNames(seg[1]!, [lineNo]);
                }
              }
            }
          } else if (/^(?:class\s+)?(?:procedure|function|constructor|destructor|operator)\b/i
            .test(trimmed)
            && !(top()?.kind === "block")) {
            setSection("");
            if (depthOf(trimmed) > 0 || !trimmed.includes(";")) {
              pascalPending = { text: trimmed, line: lineNo,
                lines: [lineNo], kind: "routine" };
            } else {
              finishRoutine(trimmed, lineNo, [lineNo]);
            }
          } else if ((m = /^(type|const|var|threadvar|resourcestring|label)\b\s*(.*)$/i
            .exec(trimmed))
            && !(top()?.kind === "block")) {
            setSection(m[1]!.toLowerCase());
            if (m[2]!.trim()) {
              processDecl(currentSection(), m[2]!.trim(),
                lineNo, [lineNo]);
            }
          } else if (/^(?:forward|external|overload|virtual|dynamic|abstract|override|reintroduce|static|inline|assembler|cdecl|stdcall|safecall|register|pascal|export|deprecated|platform|experimental|unsafe|varargs|local|dispid|message|implements|index|name|nodefault|stored|default|read|write|readonly|writeonly)\b[^;]*;?\s*$/i
            .test(trimmed)
            && top()?.kind === "routine" && !top()!.begun) {
            // 例程指令行：forward/external 无体，弹出
            // 例程上下文，其余指令忽略。
            if (/^(?:forward|external)\b/i.test(trimmed)) {
              pascalStack.pop();
            }
          } else if (/^(?:begin|end|case|try|asm)\b/i.test(trimmed)
            && !(top()?.kind === "block")) {
            setSection("");
            processBlockTokens(trimmed);
          } else if (currentSection()
            && !(top()?.kind === "block")) {
            processDecl(currentSection(), trimmed, lineNo, [lineNo]);
          } else {
            // 语句区：内联 var/const 声明名不算引用；
            // begin/case/try/asm/end 维护块栈（匿名方法
            // 体同口径平衡）。
            const inlineVar = /^(?:var|const)\s+([A-Za-z_]\w*)\s*(?::=|=|:)/i
              .exec(trimmed);
            if (inlineVar) skipNameAt(lineNo, inlineVar[1]!);
            const forVar = /\bfor\s+var\s+([A-Za-z_]\w*)\b/i.exec(trimmed);
            if (forVar) skipNameAt(lineNo, forVar[1]!);
            processBlockTokens(trimmed);
          }
        }
      }
    } else if (modelica) {
      // Modelica（.mo）：package/model/class/record/
      // block/connector（class）/function（function）/
      // type（type）定义登记，partial/encapsulated/
      // final/operator/expandable/pure/impure 前缀
      // 不占定义名；短类定义（type V = Real(...); /
      // model M = Base(...);）同登记不入栈。顶层
      // 定义导出，嵌套（含 protected 段）不导出，
      // 同名同 kind 按作用域路径区分只登记首个。
      // 组件/变量/参数声明不登记定义（类型名照计
      // 引用），extends 基类照计引用，connect/der
      // 等内建不计；end Name; 与栈顶同名才弹出
      // （end if/for/when 不误弹）。
      const trimmed = line.trim();
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const top = modelicaStack[modelicaStack.length - 1];
      if (/^protected\b/.test(trimmed)) {
        if (top) top.isProtected = true;
      } else if (/^public\b/.test(trimmed)) {
        if (top) top.isProtected = false;
      } else {
        const endM = /^end\s+([A-Za-z_]\w*)\s*;/.exec(trimmed);
        if (endM) {
          skipNameAt(lineNo, endM[1]!);
          if (top && top.name === endM[1]) modelicaStack.pop();
        } else {
          const m = /^(?:(?:partial|encapsulated|final|operator|expandable|pure|impure)\s+)*(package|model|class|record|block|connector|function|type)\s+([A-Za-z_]\w*)\b(.*)$/
            .exec(trimmed);
          if (m && !MODELICA_KEYWORDS.has(m[2]!)) {
            const kind: SymbolKind = m[1] === "function"
              ? "function" : m[1] === "type" ? "type" : "class";
            skipNameAt(lineNo, m[2]!);
            const scopePath = modelicaStack.map((x) => x.name)
              .join(".");
            const key = `${scopePath}\0${kind}\0${m[2]}`;
            if (!modelicaSeen.has(key)) {
              modelicaSeen.add(key);
              if (defs.length < MAX_DEFS_PER_FILE) {
                defs.push({
                  name: m[2]!, kind, file, line: lineNo,
                  exported: modelicaStack.length === 0,
                });
              }
            }
            // 短类定义（= ...;）无 end，不入栈；同行
            // 写完 end Name; 的一类也不入栈。
            const rest = m[3] ?? "";
            const shortDef = /^\s*(?:\([^)]*\))?\s*=/.test(rest)
              || new RegExp(`\\bend\\s+${m[2]}\\s*;`).test(rest);
            if (!shortDef) {
              modelicaStack.push({ name: m[2]!, isProtected: false });
            }
          }
        }
      }
    } else if (openscad) {
      // OpenSCAD（.scad）：module name(...) 登记
      // class、function name(...) = ... 登记
      // function，顶层（花括号深度 0）变量赋值
      // name = ...; 登记 const；嵌套 module/
      // function（深度 >0）登记但不导出，顶层
      // 导出，同名同 kind 只登记首个。$fn 等 $
      // 特殊变量、参数、let/for 变量不登记定义；
      // 定义行名字与参数名不算引用（参数默认值
      // 里的变量照计），内建模块/函数不计。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipNameAt(lineNo, n);
        const key = `${k}\0${n}`;
        if (openscadSeen.has(key) || OPENSCAD_KEYWORDS.has(n)) return;
        openscadSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const depthAt = (pos: number) => openscadDepth
        + (line.slice(0, pos).match(/\{/g) ?? []).length
        - (line.slice(0, pos).match(/\}/g) ?? []).length;
      for (const m of line.matchAll(
        /\b(module|function)\s+([A-Za-z_]\w*)\s*\(/g)) {
        const kind: SymbolKind = m[1] === "function" ? "function" : "class";
        register(m[2]!, kind, depthAt(m.index!) === 0);
        // 参数名不算引用：参数表内顶层逗号分段，
        // 每段首个标识符为参数名（$ 特殊变量除外）。
        const open = m.index! + m[0].length;
        let depth = 1;
        let end = open;
        while (end < line.length && depth > 0) {
          if (line[end] === "(") depth++;
          else if (line[end] === ")") depth--;
          end++;
        }
        const params = line.slice(open, depth === 0 ? end - 1 : end);
        let seg = "";
        let nest = 0;
        const segs: string[] = [];
        for (const ch of params) {
          if (ch === "(" || ch === "[" || ch === "{") nest++;
          else if (ch === ")" || ch === "]" || ch === "}") nest--;
          if (ch === "," && nest === 0) { segs.push(seg); seg = ""; }
          else seg += ch;
        }
        segs.push(seg);
        for (const part of segs) {
          const pm = /^\s*([A-Za-z_]\w*)\s*(?:=|$)/.exec(part);
          if (pm) skipNameAt(lineNo, pm[1]!);
        }
      }
      for (const m of line.matchAll(
        /(?:^|[;{}])\s*([A-Za-z_]\w*)\s*=(?!=)/g)) {
        if (depthAt(m.index! + m[0].indexOf(m[1]!)) !== 0) continue;
        if (OPENSCAD_KEYWORDS.has(m[1]!)) continue;
        register(m[1]!, "const", true);
      }
      openscadDepth = Math.max(0, openscadDepth
        + (line.match(/\{/g) ?? []).length
        - (line.match(/\}/g) ?? []).length);
    } else if (cadence) {
      // Cadence（.cdc）：contract/struct/resource
      // （class）/contract interface（interface）/
      // enum（enum）/event 与类型内 fun（method）/
      // 顶层 fun（function）/let·var 字段与顶层
      // 常量（const）登记，同名同 kind 只登记首个。
      // access(all)/pub 导出，access(self) 等不
      // 导出，无修饰顶层导出。代码帧内（函数体等）
      // 局部 let/var 与嵌套声明不登记；定义名与
      // 参数名/标签不算引用（参数/字段类型照计），
      // 内建类型/函数不计。逐 token 扫以处理单行
      // 多声明与 { 跨行。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipNameAt(lineNo, n);
        const key = `${k}\0${n}`;
        if (cadenceSeen.has(key) || CADENCE_KEYWORDS.has(n)) return;
        cadenceSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const skipParams = (open: number) => {
        // 参数表内顶层逗号分段，每段 [标签] 名字:
        // 类型，标签与名字不算引用，类型照计。
        let depth = 0;
        let end = open;
        while (end < line.length) {
          if (line[end] === "(") depth++;
          else if (line[end] === ")") {
            depth--;
            if (depth === 0) break;
          }
          end++;
        }
        const params = line.slice(open + 1, end);
        let seg = "";
        let nest = 0;
        const segs: string[] = [];
        for (const ch of params) {
          if (ch === "(" || ch === "[" || ch === "{") nest++;
          else if (ch === ")" || ch === "]" || ch === "}") nest--;
          if (ch === "," && nest === 0) { segs.push(seg); seg = ""; }
          else seg += ch;
        }
        segs.push(seg);
        for (const part of segs) {
          const pm = /^\s*(?:([A-Za-z_]\w*)\s+)?([A-Za-z_]\w*)\s*:/
            .exec(part);
          if (!pm) continue;
          if (pm[1]) skipNameAt(lineNo, pm[1]);
          skipNameAt(lineNo, pm[2]!);
        }
      };
      const inCode = () => cadenceStack.includes("code");
      let pendingCode = cadencePendingCode;
      const tokenRe = /\b(contract\s+interface|contract|struct|resource|enum|event|fun|let|var|init|prepare|execute|pre|post|if|else|for|while|switch)\b|[{}]/g;
      let tm: RegExpExecArray | null;
      while ((tm = tokenRe.exec(line)) !== null) {
        const tok = tm[0];
        if (tok === "{") {
          cadenceStack.push(pendingCode ? "code" : "decl");
          pendingCode = false;
          continue;
        }
        if (tok === "}") {
          cadenceStack.pop();
          continue;
        }
        const kw = tok.replace(/\s+/g, " ");
        if (kw === "init" || kw === "prepare" || kw === "execute"
          || kw === "pre" || kw === "post" || kw === "if"
          || kw === "else" || kw === "for" || kw === "while"
          || kw === "switch") {
          pendingCode = true;
          if (kw === "init" || kw === "prepare") {
            const open = line.indexOf("(", tm.index + tok.length);
            if (open >= 0) skipParams(open);
          }
          continue;
        }
        // 新声明出现而上一签名仍无 {：上一 fun 是
        // 接口声明一类无体签名，pending 作废。
        pendingCode = false;
        if (inCode()) continue;
        const rest = line.slice(tm.index + tok.length);
        const nm = /^\s+([A-Za-z_]\w*)/.exec(rest);
        if (!nm) continue;
        const name = nm[1]!;
        const afterName = rest.slice(nm[0].length);
        const segStart = Math.max(
          line.lastIndexOf(";", tm.index),
          line.lastIndexOf("{", tm.index),
          line.lastIndexOf("}", tm.index)) + 1;
        const prefix = line.slice(segStart, tm.index);
        const exported = /access\(\s*all\s*\)/.test(prefix)
          || /\bpub\b/.test(prefix)
          || (!/access\(/.test(prefix) && !/\bpriv\b/.test(prefix)
            && cadenceStack.length === 0);
        if (kw === "fun" || kw === "event") {
          if (!/^\s*\(/.test(afterName)) continue;
          register(name,
            cadenceStack.length > 0 ? "method" : "function",
            exported);
          skipParams(tm.index + tok.length + nm[0].length
            + afterName.indexOf("("));
          if (kw === "fun") pendingCode = true;
        } else if (kw === "let" || kw === "var") {
          if (!/^\s*[:=]/.test(afterName)) continue;
          register(name, "const", exported);
        } else {
          register(name,
            kw === "contract interface" ? "interface"
              : kw === "enum" ? "enum" : "class",
            exported);
        }
      }
      cadencePendingCode = pendingCode;
    } else if (sway) {
      // Sway（.sw）：struct（class）/enum（enum）/
      // trait·abi（interface）/impl 内 fn 与
      // trait·abi 内 fn（method）/顶层 fn
      // （function）/const 与 struct 字段、
      // storage·configurable 变量（const）/type
      // 别名（type）登记，同名同 kind 只登记首个。
      // pub 导出，abi/trait 方法与 configurable
      // 变量导出，其余不导出。代码帧内（函数体
      // 等）局部 let 与嵌套声明不登记；定义名与
      // 参数名不算引用（参数/字段类型照计），
      // 内建类型/函数不计。逐 token 扫以处理单行
      // 多声明与 { 跨行。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipNameAt(lineNo, n);
        const key = `${k}\0${n}`;
        if (swaySeen.has(key) || SWAY_KEYWORDS.has(n)) return;
        swaySeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      const skipParams = (open: number) => {
        // 参数表内顶层逗号分段，每段 [ref] [mut]
        // 名字: 类型，名字不算引用，类型照计；
        // self 参数无冒号同样跳过。
        let depth = 0;
        let end = open;
        while (end < line.length) {
          if (line[end] === "(") depth++;
          else if (line[end] === ")") {
            depth--;
            if (depth === 0) break;
          }
          end++;
        }
        const params = line.slice(open + 1, end);
        let seg = "";
        let nest = 0;
        const segs: string[] = [];
        for (const ch of params) {
          if (ch === "(" || ch === "[" || ch === "{") nest++;
          else if (ch === ")" || ch === "]" || ch === "}") nest--;
          if (ch === "," && nest === 0) { segs.push(seg); seg = ""; }
          else seg += ch;
        }
        segs.push(seg);
        for (const part of segs) {
          const pm = /^\s*(?:ref\s+)?(?:mut\s+)?([A-Za-z_]\w*)\s*(?::|$)/.exec(part);
          if (pm) skipNameAt(lineNo, pm[1]!);
        }
      };
      const inCode = () => swayStack.includes("code");
      const scanFields = (text: string, frame: string) => {
        for (const fm of text.matchAll(
          /(?:^|[{,;])\s*(pub\s+)?([A-Za-z_]\w*)\s*:/g)) {
          if (SWAY_KEYWORDS.has(fm[2]!)) continue;
          register(fm[2]!, "const",
            !!fm[1] || frame === "configurable");
        }
      };
      let pendingFrame = swayPendingFrame;
      const tokenRe = /\b(struct|enum|trait|abi|impl|fn|const|type|storage|configurable|mod|if|else|match|while|for|asm)\b|[{}]/g;
      let tm: RegExpExecArray | null;
      while ((tm = tokenRe.exec(line)) !== null) {
        const tok = tm[0];
        if (tok === "{") {
          swayStack.push(pendingFrame);
          // 单行 struct/storage/configurable 体：
          // { 后同行字段当场扫（行末帧已弹出）。
          if (pendingFrame === "struct"
            || pendingFrame === "storage"
            || pendingFrame === "configurable") {
            scanFields(
              line.slice(tm.index + 1).split("{")[0]!,
              pendingFrame);
          }
          pendingFrame = "decl";
          continue;
        }
        if (tok === "}") {
          swayStack.pop();
          continue;
        }
        if (tok === "if" || tok === "else" || tok === "match"
          || tok === "while" || tok === "for" || tok === "asm") {
          // impl Trait for Type 的 for 不是循环。
          if (!(tok === "for" && pendingFrame === "impl")) {
            pendingFrame = "code";
          }
          continue;
        }
        if (inCode()) continue;
        const rest = line.slice(tm.index + tok.length);
        const segStart = Math.max(
          line.lastIndexOf(";", tm.index),
          line.lastIndexOf("{", tm.index),
          line.lastIndexOf("}", tm.index)) + 1;
        const prefix = line.slice(segStart, tm.index);
        const isPub = /\bpub\b/.test(prefix);
        if (tok === "storage" || tok === "configurable") {
          if (/^\s*\{/.test(rest) || rest.trim() === "") {
            pendingFrame = tok;
          }
          continue;
        }
        if (tok === "impl") {
          pendingFrame = "impl";
          continue;
        }
        if (tok === "mod") {
          pendingFrame = "decl";
          const mm = /^\s+([A-Za-z_]\w*)/.exec(rest);
          if (mm) skipNameAt(lineNo, mm[1]!);
          continue;
        }
        const nm = /^\s+([A-Za-z_]\w*)/.exec(rest);
        if (!nm) continue;
        const name = nm[1]!;
        const afterName = rest.slice(nm[0].length);
        if (tok === "fn") {
          const gen = /^\s*<[^>]*>/.exec(afterName);
          const afterGen = gen ? afterName.slice(gen[0].length) : afterName;
          if (!/^\s*\(/.test(afterGen)) continue;
          const frame = swayStack[swayStack.length - 1];
          const isMethod = swayStack.length > 0;
          register(name, isMethod ? "method" : "function",
            isPub || frame === "abi" || frame === "trait");
          skipParams(tm.index + tok.length + nm[0].length
            + (gen ? gen[0].length : 0) + afterGen.indexOf("("));
          pendingFrame = "code";
        } else if (tok === "const") {
          if (!/^\s*:/.test(afterName)) continue;
          register(name, "const", isPub);
          pendingFrame = "decl";
        } else if (tok === "type") {
          if (!/^\s*(?:<[^>]*>)?\s*=/.test(afterName)) continue;
          register(name, "type", isPub);
          pendingFrame = "decl";
        } else {
          register(name,
            tok === "enum" ? "enum"
              : tok === "struct" ? "class" : "interface",
            isPub);
          pendingFrame = tok;
        }
      }
      // struct/storage/configurable 帧内字段：
      // [pub] 名字: 类型 [,|=]，逐个登记 const；
      // enum 变体不登记（帧为 enum 时跳过）。
      const topFrame = swayStack[swayStack.length - 1];
      if (!inCode() && topFrame !== undefined
        && (topFrame === "struct" || topFrame === "storage"
          || topFrame === "configurable")) {
        scanFields(line, topFrame);
      }
      swayPendingFrame = pendingFrame;
    } else if (glsl) {
      // GLSL（.glsl/.vert/.frag）：顶层 struct
      // （class）/uniform·buffer 块（class）/函数
      // （function，原型与定义同口径）/uniform·in·
      // out·buffer·const 与普通全局变量（const）/
      // #define 宏名（const）登记，同名同 kind 只
      // 登记首个（重载不逐个登记）。导出认宿主
      // 接口面：uniform/in/out/buffer 变量与块、
      // struct、main 函数；其余函数/全局/#define
      // 不导出。结构体/块字段、局部变量、参数不
      // 冒充定义（花括号深度区分顶层与函数体），
      // 函数签名可跨行累积、定义行号记签名首行，
      // 参数名不算引用，类型名照计。
      const trimmed = line.trim();
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo) => {
        skipNameAt(ln, n);
        const key = `${k}\0${n}`;
        if (glslSeen.has(key) || GLSL_KEYWORDS.has(n)) return;
        glslSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const skipParams = (params: string, sigLines: number[]) => {
        for (const part of params.split(",")) {
          const idents = [...part.matchAll(/[A-Za-z_]\w*/g)]
            .map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && idents.length >= 2 && !GLSL_KEYWORDS.has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      const defineM = /^#\s*define\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (defineM) register(defineM[1]!, "const", false);
      if (slang && /^\[\s*shader\b/.test(trimmed)) {
        slangPendingEntry = true;
      }
      // 多行签名累积：顶层函数/struct/块签名跨行
      // 时攒到 { 或 ; 再解析。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      const sigStart = glslDepth === 0 && !trimmed.startsWith("#")
        && /^(?:layout\s*\(|struct\b|uniform\b|buffer\b|[A-Za-z_]\w*\s+[A-Za-z_]\w*\s*\()/
          .test(trimmed);
      if (glslPendingSig) {
        glslPendingSig.text += ` ${trimmed}`;
        glslPendingSig.lines.push(lineNo);
        sigLines = glslPendingSig.lines;
        if (parenDepth(glslPendingSig.text) > 0
          || (!glslPendingSig.text.includes("{")
            && !glslPendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = glslPendingSig.text;
          declLine = glslPendingSig.line;
          glslPendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        glslPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      let m: RegExpExecArray | null;
      if (glslDepth === 0 && declText && !declText.startsWith("#")) {
        if ((m = /^struct\s+([A-Za-z_]\w*)\s*\{/.exec(declText))) {
          register(m[1]!, "class", true, declLine);
          const inst = /\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(declText);
          if (inst) register(inst[1]!, "const", false, declLine);
          else glslPendingInstance = false;
        } else if ((m = /^(?:layout\s*\([^)]*\)\s*)?(?:uniform|buffer)\s+([A-Za-z_]\w*)\s*\{/
          .exec(declText))) {
          register(m[1]!, "class", true, declLine);
          const inst = /\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(declText);
          if (inst) register(inst[1]!, "const", true, declLine);
          else glslPendingInstance = true;
        } else if ((m = /^(?:layout\s*\([^)]*\)\s*)?([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:\{|;)/
          .exec(declText))) {
          skipParams(m[3]!, sigLines);
          register(m[2]!, "function", m[2] === "main", declLine);
        } else if ((m = /^((?:(?:layout\s*\([^)]*\)|uniform|in|out|inout|buffer|shared|const|varying|attribute|flat|smooth|centroid|invariant|highp|mediump|lowp|patch|sample|coherent|volatile|restrict|readonly|writeonly)\s+)*)([A-Za-z_]\w*)\s+(.+);\s*$/
          .exec(declText))) {
          const exported = /\b(?:uniform|in|out|buffer)\b/.test(m[1]!);
          // 声明符清单逗号分项（初始化式内逗号按
          // 括号深度不分）。
          const parts: string[] = [];
          let depth = 0;
          let cur = "";
          for (const ch of m[3]!) {
            if (ch === "(" || ch === "[") depth++;
            if (ch === ")" || ch === "]") depth--;
            if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
            else cur += ch;
          }
          if (cur.trim()) parts.push(cur);
          for (const part of parts) {
            const dm = /^\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:=.*)?$/
              .exec(part);
            if (dm) register(dm[1]!, "const", exported, declLine);
          }
        }
      }
      if (glslPendingInstance !== null && glslDepth === 1) {
        const inst = /^\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(trimmed);
        if (inst) {
          register(inst[1]!, "const", glslPendingInstance);
          glslPendingInstance = null;
        } else if (trimmed.startsWith("}")) {
          glslPendingInstance = null;
        }
      }
      glslDepth = Math.max(0, glslDepth
        + (line.match(/\{/g) ?? []).length
        - (line.match(/\}/g) ?? []).length);
    } else if (wgsl) {
      // WGSL（.wgsl，WebGPU 着色语言）：顶层
      // struct（class）/alias（type）/fn（function，
      // @vertex/@fragment/@compute 入口导出）/
      // const·override·var<地址空间> 全局（const，
      // override 与 uniform/storage 绑定导出，
      // workgroup/private/const 不导出）登记，
      // 同名同 kind 只登记首个。字段/局部变量/
      // 参数不冒充定义（花括号深度区分），签名
      // 可跨行累积、定义行号记签名首行，@属性
      // （可独立成行）不占定义，参数名不算引用、
      // 类型名照计。无 import/include 标准语法。
      const trimmed = line.trim();
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo) => {
        skipNameAt(ln, n);
        const key = `${k}\0${n}`;
        if (wgslSeen.has(key) || WGSL_KEYWORDS.has(n)) return;
        wgslSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const skipParams = (params: string, sigLines: number[]) => {
        // 参数形如 @location(0) name: type，逗号分项
        // 须按 <>/() 深度（array<vec4<f32>, 4>）。
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of params) {
          if (ch === "<" || ch === "(") depth++;
          if (ch === ">" || ch === ")") depth--;
          if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        for (const part of parts) {
          const pm = /^\s*(?:@[A-Za-z_]\w*(?:\([^)]*\))?\s*)*([A-Za-z_]\w*)\s*:/.exec(part);
          if (pm && !WGSL_KEYWORDS.has(pm[1]!)) {
            for (const ln of sigLines) skipNameAt(ln, pm[1]!);
          }
        }
      };
      // 属性行（@vertex/@group(0) @binding(0) 等）
      // 独立成行时记入口标记，不占定义行号。
      const attrOnly = wgslDepth === 0
        && /^(?:@[A-Za-z_]\w*(?:\([^)]*\))?\s*)+$/.test(trimmed);
      if (attrOnly) {
        if (/@(?:vertex|fragment|compute)\b/.test(trimmed)) {
          wgslPendingEntry = true;
        }
      } else {
        let declText = trimmed;
        let declLine = lineNo;
        let sigLines = [lineNo];
        const parenDepth = (t: string) =>
          (t.match(/\(/g) ?? []).length
          - (t.match(/\)/g) ?? []).length;
        const sigStart = wgslDepth === 0
          && /^(?:@|fn\b|struct\b|alias\b|const\b|override\b|var\b)/
            .test(trimmed);
        if (wgslPendingSig) {
          wgslPendingSig.text += ` ${trimmed}`;
          wgslPendingSig.lines.push(lineNo);
          sigLines = wgslPendingSig.lines;
          if (parenDepth(wgslPendingSig.text) > 0
            || (!wgslPendingSig.text.includes("{")
              && !wgslPendingSig.text.endsWith(";"))) {
            declText = "";
          } else {
            declText = wgslPendingSig.text;
            declLine = wgslPendingSig.line;
            wgslPendingSig = null;
          }
        } else if (sigStart && (parenDepth(trimmed) > 0
          || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
          wgslPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
          declText = "";
        }
        if (wgslDepth === 0 && declText) {
          const entry = wgslPendingEntry
            || /@(?:vertex|fragment|compute)\b/.test(declText);
          // 去掉 @属性（含参数）再解析声明。
          const bare = declText
            .replace(/@[A-Za-z_]\w*(?:\([^)]*\))?/g, " ")
            .replace(/\s+/g, " ").trim();
          let m: RegExpExecArray | null;
          if ((m = /^struct\s+([A-Za-z_]\w*)\s*\{/.exec(bare))) {
            register(m[1]!, "class", true, declLine);
          } else if ((m = /^alias\s+([A-Za-z_]\w*)\s*=/.exec(bare))) {
            register(m[1]!, "type", true, declLine);
          } else if ((m = /^fn\s+([A-Za-z_]\w*)\s*\((.*)\)\s*(?:->\s*[^{]+)?\{\s*$/.exec(bare))
            || (m = /^fn\s+([A-Za-z_]\w*)\s*\((.*)\)\s*(?:->\s*[^{]+)?\{/.exec(bare))) {
            skipParams(m[2]!, sigLines);
            register(m[1]!, "function", entry, declLine);
            wgslPendingEntry = false;
          } else if ((m = /^override\s+([A-Za-z_]\w*)\s*(?::[^=;]+)?(?:=.*)?;\s*$/.exec(bare))) {
            register(m[1]!, "const", true, declLine);
          } else if ((m = /^const\s+([A-Za-z_]\w*)\s*(?::[^=;]+)?(?:=.*)?;\s*$/.exec(bare))) {
            register(m[1]!, "const", false, declLine);
          } else if ((m = /^var\s*(?:<([^>]*)>)?\s*([A-Za-z_]\w*)\s*(?::[^=;]+)?(?:=.*)?;\s*$/.exec(bare))) {
            const exported = /\b(?:uniform|storage)\b/.test(m[1] ?? "")
              || /@binding\b/.test(declText);
            register(m[2]!, "const", exported, declLine);
          }
          if (!/^fn\b/.test(bare)) wgslPendingEntry = false;
        }
      }
      wgslDepth = Math.max(0, wgslDepth
        + (line.match(/\{/g) ?? []).length
        - (line.match(/\}/g) ?? []).length);
    } else if (hlsl || metal || slang) {
      // HLSL（.hlsl/.hlsli）/ Metal（.metal，
      // C++ 式着色器：kernel/vertex/fragment
      // 入口导出，device/constant/threadgroup
      // 地址空间与 [[属性]] 标注不占定义，
      // using 别名按 type、using namespace 不
      // 登记，texture/sampler 资源按 const）：顶层 struct/class
      // （class）/interface（interface）/enum
      // （enum）/namespace（class）/cbuffer·
      // tbuffer 块（class，实例名 const）/函数
      // （function，原型与定义同口径）/typedef
      // （type）/全局变量含 Texture/Sampler/
      // Buffer 资源（const）/#define 宏名
      // （const）登记，同名同 kind 只登记首个
      // （重载不逐个登记）。导出认宿主接口面：
      // 非 static 全局变量与资源、cbuffer/
      // tbuffer、struct/class/interface/enum/
      // typedef/namespace、main 与 *Main 入口
      // 函数；static 全局、其余函数、#define
      // 不导出。字段/局部变量/参数/枚举成员不
      // 冒充定义（花括号深度 + namespace 基准
      // 区分），函数签名可跨行累积、定义行号
      // 记签名首行，参数名不算引用，类型名照计。
      const trimmed = line.trim();
      const base = hlslNsDepths.length;
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo) => {
        skipNameAt(ln, n);
        const key = `${k}\0${n}`;
        if (hlslSeen.has(key)
          || (metal ? METAL_KEYWORDS : slang ? SLANG_KEYWORDS : HLSL_KEYWORDS).has(n)) return;
        hlslSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const skipParams = (params: string, sigLines: number[]) => {
        for (const part of params.split(",")) {
          const head = part.split(":")[0]!.split("=")[0]!;
          const idents = [...head.matchAll(/[A-Za-z_]\w*/g)]
            .map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && idents.length >= 2
            && !(metal ? METAL_KEYWORDS : slang ? SLANG_KEYWORDS : HLSL_KEYWORDS).has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      const defineM = /^#\s*define\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (defineM) register(defineM[1]!, "const", false);
      if (slang && /^\[\s*shader\b/.test(trimmed)) {
        slangPendingEntry = true;
      }
      // 多行签名累积：顶层函数/struct/cbuffer
      // 签名跨行时攒到 { 或 ; 再解析。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      const sigStart = hlslDepth === base && !trimmed.startsWith("#")
        && !/^\[[^\]]*\]$/.test(trimmed)
        && /^(?:\[|struct\b|class\b|interface\b|cbuffer\b|tbuffer\b|namespace\b|enum\b|typedef\b|using\b|extension\b|kernel\b|vertex\b|fragment\b|constexpr\b|constant\b|device\b|threadgroup\b|[A-Za-z_]\w*(?:\s*<[^>]*>)?\s+[A-Za-z_]\w*\s*(?:\(|;|:|=|\[))/
          .test(trimmed);
      if (hlslPendingSig) {
        hlslPendingSig.text += ` ${trimmed}`;
        hlslPendingSig.lines.push(lineNo);
        sigLines = hlslPendingSig.lines;
        if (parenDepth(hlslPendingSig.text) > 0
          || (!hlslPendingSig.text.includes("{")
            && !hlslPendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = hlslPendingSig.text;
          declLine = hlslPendingSig.line;
          hlslPendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        hlslPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      // 属性 [numthreads(...)] 等不参与声明解析。
      declText = declText.replace(/^(?:\[[^\]]*\]\s*)+/, "")
        .replace(/\[\[[^\]]*\]\]/g, " ");
      if (slang && /^(?:module|import)\b/.test(declText)) declText = "";
      const quals = "(?:(?:static|const|uniform|extern|volatile|precise|groupshared|row_major|column_major|in|out|inout|kernel|vertex|fragment|device|constant|threadgroup|thread|constexpr|inline|visible)\\s+)*";
      const typeRe = "(?:(?:unsigned|signed)\\s+)?[A-Za-z_]\\w*(?:::[A-Za-z_]\\w*)*(?:\\s*<[^;{}()]*>)?";
      let m: RegExpExecArray | null;
      if (hlslDepth === base && declText && !declText.startsWith("#")) {
        if ((m = /^namespace\s+([A-Za-z_]\w*)\s*\{/.exec(declText))) {
          register(m[1]!, "class", true, declLine);
          hlslNsDepths.push(hlslDepth);
        } else if ((m = /^(struct|class|interface)\s+([A-Za-z_]\w*)\s*(?:<[^>{};]*>)?\s*(?::[^{;]*)?(\{|;)/.exec(declText))) {
          register(m[2]!, m[1] === "interface" ? "interface" : "class",
            true, declLine);
          if (m[3] === "{") {
            const inst = /\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(declText);
            if (inst) register(inst[1]!, "const", false, declLine);
            else hlslPendingInstance = false;
          }
        } else if ((m = /^typedef\s+(?:struct|class|enum)(?:\s+[A-Za-z_]\w*)?\s*(?::[^{;]*)?\{/.exec(declText))) {
          const inst = /\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(declText);
          if (inst) register(inst[1]!, "type", true, declLine);
          else hlslPendingInstance = "type";
        } else if ((m = /^(?:cbuffer|tbuffer)\s+([A-Za-z_]\w*)\s*(?::\s*register\([^)]*\)\s*)?\{/.exec(declText))) {
          register(m[1]!, "class", true, declLine);
          const inst = /\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(declText);
          if (inst) register(inst[1]!, "const", true, declLine);
          else hlslPendingInstance = true;
        } else if ((m = /^enum(?:\s+class)?\s+([A-Za-z_]\w*)\s*(?::[^{;]*)?(\{|;)/.exec(declText))) {
          register(m[1]!, "enum", true, declLine);
          if (m[2] === "{") hlslPendingInstance = false;
        } else if (metal && (m = /^using\s+([A-Za-z_]\w*)\s*=/.exec(declText))) {
          register(m[1]!, "type", true, declLine);
        } else if ((m = /^(?:SamplerState|SamplerComparisonState)\s+([A-Za-z_]\w*)\s*\{/.exec(declText))) {
          register(m[1]!, "const", true, declLine);
        } else if (metal && (m = new RegExp(`^(${quals})(?:sampler|texture\\w*|depth\\w*)\\s+([A-Za-z_]\\w*)\\s*\\([^)]*\\)\\s*;\\s*$`).exec(declText))) {
          // constexpr sampler 名(参数); 构造式资源
          register(m[2]!, "const", !/\bstatic\b/.test(m[1]!), declLine);
        } else if ((m = new RegExp(`^(${quals})(${typeRe})\\s+([A-Za-z_]\\w*)\\s*(?:<[^>{};()]*>)?\\s*\\(([^)]*)\\)\\s*(?::\\s*[A-Za-z_]\\w*\\s*)?(?:\\{|;)`).exec(declText))) {
          skipParams(m[4]!, sigLines);
          register(m[3]!, "function",
            metal ? /\b(?:kernel|vertex|fragment)\b/.test(m[1]!)
              : slangPendingEntry || m[3] === "main"
                || /[A-Z]Main$/.test(m[3]!), declLine);
          slangPendingEntry = false;
        } else if ((m = /^typedef\s+.+?\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*;\s*$/.exec(declText))) {
          register(m[1]!, "type", true, declLine);
        } else if ((m = new RegExp(`^(${quals})(${typeRe})\\s+(.+);\\s*$`).exec(declText))) {
          const exported = !/\bstatic\b/.test(m[1]!);
          // 声明符清单逗号分项（初始化式内逗号按
          // 括号深度不分）。
          const parts: string[] = [];
          let depth = 0;
          let cur = "";
          for (const ch of m[3]!) {
            if (ch === "(" || ch === "[") depth++;
            if (ch === ")" || ch === "]") depth--;
            if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
            else cur += ch;
          }
          if (cur.trim()) parts.push(cur);
          for (const part of parts) {
            const dm = /^\s*[*&]*\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?::\s*(?:register\([^)]*\)|[A-Za-z_]\w*)\s*)?(?:=.*|\([^)]*\))?$/
              .exec(part);
            if (dm) register(dm[1]!, "const", exported, declLine);
          }
        }
      }
      if (hlslPendingInstance !== null && hlslDepth === base + 1) {
        const inst = /^\}\s*([A-Za-z_]\w*)\s*;\s*$/.exec(trimmed);
        if (inst) {
          register(inst[1]!,
            hlslPendingInstance === "type" ? "type" : "const",
            hlslPendingInstance !== false);
          hlslPendingInstance = null;
        } else if (trimmed.startsWith("}")) {
          hlslPendingInstance = null;
        }
      }
      hlslDepth = Math.max(0, hlslDepth
        + (line.match(/\{/g) ?? []).length
        - (line.match(/\}/g) ?? []).length);
      while (hlslNsDepths.length
        && hlslDepth <= hlslNsDepths[hlslNsDepths.length - 1]!) {
        hlslNsDepths.pop();
      }
    } else if (wat) {
      // WebAssembly（.wat 文本格式）：模块层
      // (module $名) 按 class、(func $名) 按
      // function、(type $名) 按 class、(memory/
      // table/global/tag/elem/data $名) 按 const
      // 登记（名字去掉 $ 前缀），同名同 kind 只
      // 登记首个。导出认 (export "名" (func $x))
      // 清单预扫与内联 (func $x (export "名") ...)
      // 形态。参数/局部 $名、块标签 $名不登记
      // 定义；函数内 (type $t)/(call $f) 等用法
      // 按括号深度排除、不冒充定义。无 $id 的
      // 匿名定义不登记（无名字可引用）。
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const kindOf: Record<string, SymbolKind> = {
        module: "class", func: "function", type: "class",
        memory: "const", table: "const", global: "const",
        tag: "const", elem: "const", data: "const",
      };
      const matches = [...line.matchAll(
        /\(\s*(module|func|type|memory|table|global|tag|elem|data)\s+(\$[^\s()]+)/g)];
      matches.forEach((m, mi) => {
        let depth = watLineDepth[idx] ?? 0;
        for (const ch of line.slice(0, m.index)) {
          if (ch === "(") depth++;
          else if (ch === ")") depth = Math.max(0, depth - 1);
        }
        const kw = m[1]!;
        if (kw === "module" ? depth !== 0 : depth > 1) return;
        const nm = m[2]!.slice(1);
        skipNameAt(lineNo, nm);
        const kind = kindOf[kw]!;
        const key = `${kind}\0${nm}`;
        if (watSeen.has(key)) return;
        watSeen.add(key);
        const segEnd = mi + 1 < matches.length
          ? matches[mi + 1]!.index : line.length;
        const inlineExport = /\(\s*export\s+"/.test(
          rawLines[idx]!.slice(m.index, segEnd));
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({
            name: nm, kind, file, line: lineNo,
            exported: watExports.has(nm) || inlineExport,
          });
        }
      });
    } else if (asm) {
      // Assembly（GAS/NASM）：标签 name: 按当前段
      // 登记（.text 段 function、.data/.bss/.rodata
      // 段 const，导出认 global/.globl 清单预扫），
      // 局部标签 .L1:/.loop: 与数字标签不登记；
      // NAME equ/=、.equ/.set NAME、%define/%assign
      // 按 const（函数式 %define NAME(x) 按
      // function），%macro 按 function，struc 按
      // class，无冒号数据标签 name db/dd/resb 按
      // const，.comm 按 const 导出。同名同 kind
      // 只登记首个，寄存器/指令名不冒充定义。
      const trimmed = line.trim();
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean) => {
        skipNameAt(lineNo, n);
        const key = `${k}\0${n}`;
        if (asmSeen.has(key) || ASM_KEYWORDS.has(n.toLowerCase())) return;
        asmSeen.add(key);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: lineNo, exported: exp });
        }
      };
      let m: RegExpExecArray | null;
      if ((m = /^(?:section|segment)\s+\.?([A-Za-z_][\w.]*)/i.exec(trimmed))
        || (m = /^\.section\s+\.?([A-Za-z_][\w.]*)/i.exec(trimmed))
        || (m = /^\.(text|data|bss|rodata)\b/i.exec(trimmed))) {
        const sec = m[1]!.toLowerCase();
        asmSection = sec.includes("text") ? "text"
          : /(?:data|bss|rodata)/.test(sec) ? "data" : "other";
      } else if ((m = /^%macro\s+([A-Za-z_$][\w$]*)/i.exec(trimmed))) {
        register(m[1]!, "function", asmGlobals.has(m[1]!));
      } else if ((m = /^%define\s+([A-Za-z_$][\w$]*)(\()?/i.exec(trimmed))) {
        register(m[1]!, m[2] ? "function" : "const",
          asmGlobals.has(m[1]!));
      } else if ((m = /^%assign\s+([A-Za-z_$][\w$]*)/i.exec(trimmed))) {
        register(m[1]!, "const", asmGlobals.has(m[1]!));
      } else if ((m = /^\.(?:equ|set|equiv)\s+([A-Za-z_$][\w$]*)\s*,/i
        .exec(trimmed))) {
        register(m[1]!, "const", asmGlobals.has(m[1]!));
      } else if ((m = /^\.comm\s+([A-Za-z_$][\w$]*)\s*,/i.exec(trimmed))) {
        register(m[1]!, "const", true);
      } else if ((m = /^struc\s+([A-Za-z_$][\w$]*)/i.exec(trimmed))) {
        register(m[1]!, "class", asmGlobals.has(m[1]!));
      } else if ((m = /^([A-Za-z_$][\w$]*)\s+(?:equ|=)\s+/i.exec(trimmed))) {
        register(m[1]!, "const", asmGlobals.has(m[1]!));
      } else if ((m = /^([A-Za-z_$][\w$]*)\s+(?:db|dw|dd|dq|dt|resb|resw|resd|resq)\b/i
        .exec(trimmed))) {
        register(m[1]!, "const", asmGlobals.has(m[1]!));
      } else {
        // 标签（可同行多个 name: name2: 指令）。
        let rest = trimmed;
        let lm: RegExpExecArray | null;
        while ((lm = /^([A-Za-z_$][\w$]*)\s*::?\s*/.exec(rest)) !== null
          && !ASM_KEYWORDS.has(lm[1]!.toLowerCase())) {
          register(lm[1]!, asmSection === "data" ? "const" : "function",
            asmGlobals.has(lm[1]!));
          rest = rest.slice(lm[0].length);
          if (!rest) break;
        }
      }
    } else if (noir || fe) {
      // Noir/Fe：mod（class）/struct（class）/trait
      // （interface）/impl 目标类型（class）/fn
      // （function，trait/impl 内 method，pub/
      // unconstrained/comptime 修饰同收）/global
      // （const）/type 登记，同名同 kind 按所属
      // module/trait/impl 区分、只登记首个。导出认
      // pub（trait 内方法认所属 trait 的 pub，impl
      // 内方法认自身 pub），字段/局部变量/参数不
      // 冒充定义（花括号上下文栈区分 module/类型/
      // trait/impl/函数体），多行签名累积解析、定义
      // 行号记签名首行，属性 #[...] 先剥。定义行
      // 参数名/字段名/类型参数名不算引用，参数/
      // 泛型实参类型名照计。
      const KW = fe ? FE_KEYWORDS : NOIR_KEYWORDS;
      const trimmed = line.trim()
        .replace(/^(?:#\[(?:[^\[\]]|\[[^\]]*\])*\]\s*)+/, "");
      while (noirStack.length
        && noirStack[noirStack.length - 1]!.depth > noirDepth) {
        noirStack.pop();
      }
      const ctx = noirStack[noirStack.length - 1];
      const inModuleBody = ctx?.kind === "module"
        && ctx.depth === noirDepth;
      const inTraitBody = ctx?.kind === "trait"
        && ctx.depth === noirDepth;
      const inImplBody = ctx?.kind === "impl"
        && ctx.depth === noirDepth;
      const inType = noirStack.some((x) => x.kind === "type");
      const inFunction = noirStack.some((x) => x.kind === "function");
      const declLevel = !inFunction && !inType
        && !inTraitBody && !inImplBody
        && (inModuleBody || noirDepth === 0
          || (ctx?.kind === "block" && ctx.depth === noirDepth));
      const methodLevel = !inFunction && (inTraitBody || inImplBody);
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const skipName = (n: string) => skipNameAt(lineNo, n);
      // 多行签名累积：fn/struct/trait/impl/global/
      // type 签名跨行时攒到 { 或 ; 再解析，定义行号
      // 记签名首行，参数名在各签名行都不算引用。
      let declText = trimmed;
      let declLine = lineNo;
      let sigLines = [lineNo];
      const sigStart = (declLevel || methodLevel)
        && /^(?:(?:pub|unconstrained|comptime)\s+)*(?:fn|struct|trait|impl|global|const|type|mod|contract|enum)\b/
          .test(trimmed);
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (noirPendingSig) {
        noirPendingSig.text += ` ${trimmed}`;
        noirPendingSig.lines.push(lineNo);
        sigLines = noirPendingSig.lines;
        if (parenDepth(noirPendingSig.text) > 0
          || (!noirPendingSig.text.includes("{")
            && !noirPendingSig.text.endsWith(";"))) {
          declText = "";
        } else {
          declText = noirPendingSig.text;
          declLine = noirPendingSig.line;
          noirPendingSig = null;
        }
      } else if (sigStart && (parenDepth(trimmed) > 0
        || (!trimmed.includes("{") && !trimmed.endsWith(";")))) {
        noirPendingSig = { text: trimmed, line: lineNo, lines: [lineNo] };
        declText = "";
      }
      const scopeKey = methodLevel || inModuleBody
        ? ctx?.name ?? "" : "";
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = declLine, scope = scopeKey) => {
        skipNameAt(ln, n);
        if (noirSeen.has(`${k}:${scope}:${n}`) || KW.has(n)) return;
        noirSeen.add(`${k}:${scope}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of text) {
          if (ch === "(" || ch === "[" || ch === "{" || ch === "<") depth++;
          else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") depth--;
          if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        return parts;
      };
      const skipParams = (params: string) => {
        for (const part of splitTop(params)) {
          const colon = part.indexOf(":");
          if (colon < 0) continue;
          const idents = [...part.slice(0, colon)
            .matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]);
          const last = idents[idents.length - 1];
          if (last && !KW.has(last)) {
            for (const ln of sigLines) skipNameAt(ln, last);
          }
        }
      };
      const skipGenerics = (text: string, afterName: number) => {
        const rest = text.slice(afterName).trimStart();
        if (!rest.startsWith("<")) return;
        let depth = 0;
        let end = 0;
        for (; end < rest.length; end++) {
          if (rest[end] === "<") depth++;
          else if (rest[end] === ">") { depth--; if (depth === 0) break; }
        }
        for (const part of splitTop(rest.slice(1, end))) {
          for (const gm of part.matchAll(/[A-Za-z_]\w*/g)) {
            if (!KW.has(gm[0])) {
              for (const ln of sigLines) skipNameAt(ln, gm[0]);
            }
          }
        }
      };
      const scanMethods = (body: string, exp: boolean, scope: string) => {
        for (const fm of body.matchAll(/\b((?:(?:pub|unconstrained|comptime)\s+)*)fn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g)) {
          skipParams(fm[3]!);
          register(fm[2]!, "method", exp || /\bpub\b/.test(fm[1]!), declLine, scope);
        }
        for (const tm of body.matchAll(/\btype\s+([A-Za-z_]\w*)/g)) {
          register(tm[1]!, "type", exp, declLine, scope);
        }
      };
      const scanInline = (body: string, scope: string) => {
        // 同行 module 体内的成员照登记（函数体内不能
        // 再声明 fn/struct/trait/impl，不误报）。
        for (const fm of body.matchAll(/\b((?:(?:pub|unconstrained|comptime)\s+)*)fn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g)) {
          skipParams(fm[3]!);
          register(fm[2]!, "function", /\bpub\b/.test(fm[1]!), declLine, scope);
        }
        for (const tm of body.matchAll(/\b(pub\s+)?(struct|trait|enum|contract)\s+([A-Za-z_]\w*)/g)) {
          register(tm[3]!, tm[2] === "trait" ? "interface"
            : tm[2] === "enum" ? "enum" : "class",
            !!tm[1], declLine, scope);
        }
        for (const cm of body.matchAll(/\b((?:(?:pub|comptime)\s+)*)(?:global|const)\s+([A-Za-z_]\w*)\s*:/g)) {
          register(cm[2]!, "const", /\bpub\b/.test(cm[1]!), declLine, scope);
        }
        for (const tm of body.matchAll(/\b(pub\s+)?type\s+([A-Za-z_]\w*)/g)) {
          register(tm[2]!, "type", !!tm[1], declLine, scope);
        }
      };
      type NoirDecl = {
        kind: "module" | "type" | "trait" | "impl" | "function" | "block";
        name: string | null;
        exported: boolean;
      };
      let declared: NoirDecl | null = null;
      if (noirPending && trimmed.includes("{")) {
        declared = noirPending;
        noirPending = null;
      }
      let m: RegExpExecArray | null;
      if (!inFunction && declText && !(fe ? feSkipLines : noirSkipLines).has(lineNo)) {
        if (declLevel
          && (m = /^(pub\s+)?mod\s+([A-Za-z_]\w*)\s*([;{])?/.exec(declText)) !== null) {
          register(m[2]!, "class", !!m[1]);
          if (m[3] !== ";") {
            declared = { kind: "module", name: m[2]!, exported: !!m[1] };
            const braceAt = declText.indexOf("{");
            if (braceAt >= 0) scanInline(declText.slice(braceAt + 1), m[2]!);
          }
        } else if (declLevel
          && (m = /^(pub\s+)?(struct|trait|enum|contract)\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[3]!, m[2] === "trait" ? "interface"
            : m[2] === "enum" ? "enum" : "class", !!m[1]);
          skipGenerics(declText, m[0].length);
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0 || !declText.endsWith(";")) {
            declared = {
              kind: m[2] === "trait" ? "trait"
                : m[2] === "contract" ? "impl" : "type",
              name: m[3]!, exported: !!m[1],
            };
          }
          if (braceAt >= 0) {
            const body = declText.slice(braceAt + 1)
              .replace(/\}\s*;?\s*$/, "");
            if (m[2] === "trait" || m[2] === "contract") {
              // trait 方法认所属 trait 的 pub，contract
              // 方法认自身 pub。
              scanMethods(body, m[2] === "trait" && !!m[1], m[3]!);
            } else {
              // 同行字段名不算引用。
              for (const seg of body.split(/[;,]/)) {
                const fm = /^\s*(?:pub\s+)?([A-Za-z_]\w*)\s*(?::|\{|\(|$)/.exec(seg);
                if (fm && !KW.has(fm[1]!)) skipName(fm[1]!);
                for (const inner of seg.matchAll(/[{,]\s*(?:pub\s+)?([A-Za-z_]\w*)\s*:/g)) {
                  if (!KW.has(inner[1]!)) skipName(inner[1]!);
                }
              }
            }
          }
        } else if (declLevel
          && (m = /^impl\s*(?:<[^>]*>)?\s*([A-Za-z_]\w*)/.exec(declText)) !== null) {
          // impl Trait for Type 登记目标类型（与 struct
          // 同名同 kind 去重），固有 impl 登记类型本身；
          // trait 名照计引用。方法作用域按目标类型。
          const forM = /\bfor\s+([A-Za-z_]\w*)/.exec(declText);
          const target = forM ? forM[1]! : m[1]!;
          if (!forM) register(target, "class", false);
          else skipNameAt(declLine, target);
          declared = { kind: "impl", name: target, exported: false };
          const braceAt = declText.indexOf("{");
          if (braceAt >= 0) {
            scanMethods(declText.slice(braceAt + 1), false, target);
          }
        } else if ((declLevel || methodLevel)
          && (m = /^((?:(?:pub|unconstrained|comptime)\s+)*)fn\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, methodLevel ? "method" : "function",
            /\bpub\b/.test(m[1]!)
              || (methodLevel && ctx?.kind === "trait" && !!ctx?.exported));
          skipGenerics(declText, m[0].length);
          const parenAt = declText.indexOf("(", m[0].length);
          if (parenAt >= 0) {
            let depth = 0;
            let end = parenAt;
            for (; end < declText.length; end++) {
              if (declText[end] === "(") depth++;
              else if (declText[end] === ")") {
                depth--;
                if (depth === 0) break;
              }
            }
            skipParams(declText.slice(parenAt + 1, end));
            if (declText.slice(end).includes("{")
              || !declText.endsWith(";")) {
              declared = { kind: "function", name: m[2]!, exported: false };
            }
          }
        } else if (declLevel
          && (m = /^((?:(?:pub|comptime)\s+)*)(?:global|const)\s+([A-Za-z_]\w*)\s*:/.exec(declText)) !== null) {
          register(m[2]!, "const", /\bpub\b/.test(m[1]!));
        } else if ((declLevel || methodLevel)
          && (m = /^(pub\s+)?type\s+([A-Za-z_]\w*)/.exec(declText)) !== null) {
          register(m[2]!, "type",
            !!m[1] || (methodLevel && ctx?.kind === "trait" && !!ctx?.exported));
          skipGenerics(declText, m[0].length);
        } else if (inType) {
          // 结构体字段名不登记定义、不算引用（字段
          // 类型照计）。
          const fm = /^(?:pub\s+)?([A-Za-z_]\w*)\s*(?::|,|\(|$)/.exec(trimmed);
          if (fm && !KW.has(fm[1]!)) skipName(fm[1]!);
        }
      }
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > closes) {
        for (let k = 0; k < opens; k++) {
          noirStack.push(k === 0 && declared
            ? { ...declared, depth: noirDepth + k + 1 }
            : { kind: "block", name: null, depth: noirDepth + k + 1, exported: false });
        }
        noirPending = null;
      } else if (declared && opens === 0) {
        noirPending = declared;
      } else if (declared) {
        noirPending = null;
      }
      noirDepth = Math.max(0, noirDepth + opens - closes);
    } else if (vyper) {
      // Vyper：顶层（零缩进）def（function，导出认
      // @external/@deploy 装饰器，@internal 不导出）、
      // struct/event（class）/interface（interface，
      // 内缩进 def 按 method 全导出，ABI 入口）/
      // enum/flag（enum）/NAME: constant(...)（const，
      // 不进 ABI 不导出）登记，同名同 kind 按所属
      // interface 区分、只登记首个。字段/事件字段/
      // 枚举成员/状态变量/局部变量/参数不冒充定义
      // （缩进上下文区分 interface/类型块/函数体），
      // 多行 def 签名累积解析、定义行号记签名首行。
      // 参数名/字段名/成员名/状态变量名不算引用，
      // 参数与返回类型名照计，self.method() 计方法
      // 引用，成员 w.amount 不计。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "")
        .replace(/\t/g, "    ").length;
      const trimmed = line.trim();
      const skipNameAt = (ln: number, n: string) => {
        const prior = defLineNames.get(ln);
        defLineNames.set(ln, prior ? `${prior}\0${n}` : n);
      };
      const register = (n: string, k: SymbolKind, exp: boolean,
        ln = lineNo, scope = "") => {
        skipNameAt(ln, n);
        if (vyperSeen.has(`${k}:${scope}:${n}`)
          || VYPER_KEYWORDS.has(n)) return;
        vyperSeen.add(`${k}:${scope}:${n}`);
        if (defs.length < MAX_DEFS_PER_FILE) {
          defs.push({ name: n, kind: k, file, line: ln, exported: exp });
        }
      };
      const splitTop = (text: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let cur = "";
        for (const ch of text) {
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]" || ch === "}") depth--;
          if (ch === "," && depth === 0) { parts.push(cur); cur = ""; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        return parts;
      };
      const skipParams = (params: string, sigLines: number[]) => {
        for (const part of splitTop(params)) {
          const mm = /^\s*([A-Za-z_]\w*)\s*(?::|=|$)/.exec(part);
          if (mm && !VYPER_KEYWORDS.has(mm[1]!)) {
            for (const ln of sigLines) skipNameAt(ln, mm[1]!);
          }
        }
      };
      const parenDepth = (t: string) => (t.match(/\(/g) ?? []).length
        - (t.match(/\)/g) ?? []).length;
      if (!trimmed) {
        // 空行不结束块/装饰器。
      } else if (vyperPendingSig) {
        vyperPendingSig.text += ` ${trimmed}`;
        vyperPendingSig.lines.push(lineNo);
        if (parenDepth(vyperPendingSig.text) <= 0) {
          const sig = vyperPendingSig;
          vyperPendingSig = null;
          const parenAt = sig.text.indexOf("(");
          let depth = 0;
          let end = parenAt;
          for (; end < sig.text.length; end++) {
            if (sig.text[end] === "(") depth++;
            else if (sig.text[end] === ")") {
              depth--;
              if (depth === 0) break;
            }
          }
          skipParams(sig.text.slice(parenAt + 1, end), sig.lines);
        }
      } else if (indent === 0) {
        vyperBlock = null;
        let m: RegExpExecArray | null;
        if ((m = /^@([A-Za-z_]\w*)/.exec(trimmed)) !== null) {
          vyperDecorators.add(m[1]!);
          skipNameAt(lineNo, m[1]!);
        } else if ((m = /^def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed)) !== null) {
          register(m[1]!, "function",
            vyperDecorators.has("external")
              || vyperDecorators.has("deploy"));
          vyperDecorators.clear();
          vyperBlock = { kind: "function", name: m[1]! };
          if (parenDepth(trimmed) > 0) {
            vyperPendingSig = { text: trimmed, lines: [lineNo] };
          } else {
            const parenAt = trimmed.indexOf("(");
            let depth = 0;
            let end = parenAt;
            for (; end < trimmed.length; end++) {
              if (trimmed[end] === "(") depth++;
              else if (trimmed[end] === ")") {
                depth--;
                if (depth === 0) break;
              }
            }
            skipParams(trimmed.slice(parenAt + 1, end), [lineNo]);
          }
        } else if ((m = /^(struct|event|interface|enum|flag)\s+([A-Za-z_]\w*)\s*:/.exec(trimmed)) !== null) {
          const k: SymbolKind = m[1] === "interface" ? "interface"
            : m[1] === "enum" || m[1] === "flag" ? "enum" : "class";
          register(m[2]!, k, true);
          vyperDecorators.clear();
          vyperBlock = {
            kind: m[1] === "interface" ? "interface" : "type",
            name: m[2]!,
          };
        } else if ((m = /^([A-Za-z_]\w*)\s*:\s*constant\s*\(/.exec(trimmed)) !== null) {
          register(m[1]!, "const", false);
          vyperDecorators.clear();
        } else {
          vyperDecorators.clear();
          // 状态变量/exports:/initializes: 等顶层声明名
          // 不登记、不算引用（冒号后类型/模块名照计）。
          const sm = /^([A-Za-z_]\w*)\s*:/.exec(trimmed);
          if (sm && !VYPER_KEYWORDS.has(sm[1]!)) {
            skipNameAt(lineNo, sm[1]!);
          }
        }
      } else if (vyperBlock?.kind === "interface") {
        const m = /^def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed);
        if (m) {
          register(m[1]!, "method", true, lineNo, vyperBlock.name);
          if (parenDepth(trimmed) > 0) {
            vyperPendingSig = { text: trimmed, lines: [lineNo] };
          } else {
            const parenAt = trimmed.indexOf("(");
            let depth = 0;
            let end = parenAt;
            for (; end < trimmed.length; end++) {
              if (trimmed[end] === "(") depth++;
              else if (trimmed[end] === ")") {
                depth--;
                if (depth === 0) break;
              }
            }
            skipParams(trimmed.slice(parenAt + 1, end), [lineNo]);
          }
        }
      } else if (vyperBlock?.kind === "type") {
        // struct/event 字段、enum/flag 成员不登记、
        // 不算引用（字段类型照计）。
        const fm = /^([A-Za-z_]\w*)\s*(?::|$)/.exec(trimmed);
        if (fm && !VYPER_KEYWORDS.has(fm[1]!)) {
          skipNameAt(lineNo, fm[1]!);
        }
      }
    } else if (java) {
      // Java：导出 = public 修饰。注解行先剥（@Override 等，含参数的
      // 注解单独成行时整行跳过不猜）。方法须有返回类型或为构造器
      // （修饰符 + 大写名），裸调用 helper(); 不冒充定义。
      const rest = line.replace(/^\s*(?:@(?!interface\b)[A-Za-z_$][\w$.]*(?:\([^)]*\))?\s+)+/, " ");
      const mods = "(?:(?:public|private|protected|static|final|abstract|synchronized|native|strictfp|default|sealed|non-sealed)\\s+)*";
      let m = new RegExp(`^\\s*(${mods})(class|interface|enum|record)\\s+([A-Za-z_$][\\w$]*)`).exec(rest);
      if (m) {
        kind = m[2] === "class" || m[2] === "record" ? "class" : m[2] as SymbolKind;
        name = m[3]!; exported = /\bpublic\b/.test(m[1]!);
      }
      if (!name) {
        m = new RegExp(`^\\s*(${mods})@interface\\s+([A-Za-z_$][\\w$]*)`).exec(rest);
        if (m) { kind = "interface"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!); }
      }
      if (!name) {
        // static final 字段按 const 登记（其余字段不登记）。
        m = /^\s*((?:(?:public|private|protected|static|final|transient|volatile)\s+)+)[A-Za-z_$][\w$.]*(?:<[^;{}]*>)?(?:\[\])?\s+([A-Za-z_$][\w$]*)\s*(?:=[^;]*)?;/.exec(rest);
        if (m && /\bstatic\b/.test(m[1]!) && /\bfinal\b/.test(m[1]!)) {
          kind = "const"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!);
        }
      }
      if (!name) {
        // 方法：修饰符* [类型参数] 返回类型 名(参数) [throws ...] ({|;)
        m = new RegExp(
          `^\\s*(${mods})(?:<[^>]+>\\s*)?` +
          `(?!(?:public|private|protected|static|final|abstract|synchronized|native|strictfp|default|sealed|non-sealed)\\b)[A-Za-z_$][\\w$.]*(?:<[^;{}()]*>)?(?:\\[\\])?\\s+([A-Za-z_$][\\w$]*)\\s*\\([^;{}]*\\)` +
          `\\s*(?:throws\\s+[A-Za-z_$][\\w$.,\\s]*)?(?:\\{|;|$)`,
        ).exec(rest);
        if (m && !JAVA_KEYWORDS.has(m[2]!)) {
          kind = "method"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!);
        }
      }
      if (!name) {
        // 构造器：修饰符+ 大写名(参数) ({|;)，无返回类型。
        m = new RegExp(
          `^\\s*(${mods})([A-Z][\\w$]*)\\s*\\([^;{}]*\\)` +
          `\\s*(?:throws\\s+[A-Za-z_$][\\w$.,\\s]*)?(?:\\{|;|$)`,
        ).exec(rest);
        if (m && m[1]!.trim()) {
          kind = "method"; name = m[2]!; exported = /\bpublic\b/.test(m[1]!);
        }
      }
    } else if (rust) {
      // Rust：导出 = 裸 pub（pub(crate)/pub(super) 等受限可见不算）；
      // 缩进 fn 按 impl/trait 方法计（内联 mod 内定义未做，见文件头）。
      const indent = (/^[ \t]*/.exec(line)?.[0] ?? "").length;
      let rest = line.slice(indent);
      if (/^pub\s+/.test(rest)) { exported = true; rest = rest.replace(/^pub\s+/, ""); }
      else rest = rest.replace(/^pub\s*\([^)]*\)\s+/, "");
      let m = /^(?:(?:const|async|unsafe)\s+)*(?:extern\s+)?fn\s+(?:r#)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/.exec(rest);
      if (m) { kind = indent > 0 ? "method" : "function"; name = m[1]!; }
      if (!name) {
        m = /^(?:unsafe\s+|auto\s+)?trait\s+(?:r#)?([A-Za-z_]\w*)\b/.exec(rest);
        if (m) { kind = "interface"; name = m[1]!; }
      }
      if (!name) {
        m = /^(?:struct|union)\s+(?:r#)?([A-Za-z_]\w*)\b/.exec(rest);
        if (m) { kind = "class"; name = m[1]!; }
      }
      if (!name) {
        m = /^enum\s+(?:r#)?([A-Za-z_]\w*)\b/.exec(rest);
        if (m) { kind = "enum"; name = m[1]!; }
      }
      if (!name) {
        m = /^type\s+(?:r#)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*=/.exec(rest);
        if (m) { kind = "type"; name = m[1]!; }
      }
      if (!name) {
        m = /^(?:const|static)\s+(?:mut\s+)?(?:r#)?([A-Za-z_]\w*)\s*:/.exec(rest);
        if (m) { kind = "const"; name = m[1]!; }
      }
      if (!name) {
        // 宏定义按 function 登记；#[macro_export] 导出标记未追踪。
        m = /^macro_rules!\s+(?:r#)?([A-Za-z_]\w*)\b/.exec(rest);
        if (m) { kind = "function"; name = m[1]!; exported = false; }
      }
    } else if (go) {
      // Go：导出 = 首字母大写（Unicode Lu）。泛型类型参数 [T any] 跳过。
      const goExported = (n: string) => /^\p{Lu}/u.test(n);
      let m = /^func\s+\([^)]*\)\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/.exec(line);
      if (m) { kind = "method"; name = m[1]!; exported = goExported(name); }
      if (!name) {
        m = /^func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/.exec(line);
        if (m) { kind = "function"; name = m[1]!; exported = goExported(name); }
      }
      if (!name) {
        m = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s+(interface|struct)\b/.exec(line);
        if (m) {
          kind = m[2] === "interface" ? "interface" : "class";
          name = m[1]!; exported = goExported(name);
        }
      }
      if (!name) {
        m = /^type\s+([A-Za-z_]\w*)\b/.exec(line);
        if (m) { kind = "type"; name = m[1]!; exported = goExported(name); }
      }
      if (!name) {
        m = /^(?:const|var)\s+([A-Za-z_]\w*)\b/.exec(line);
        if (m) { kind = "const"; name = m[1]!; exported = goExported(name); }
      }
    } else if (!python) {
      let m = /^(\s*)(export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface|enum)\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (m) { exported = !!m[2]; kind = m[3] as SymbolKind; name = m[4]!; }
      if (!name) {
        m = /^(\s*)(export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(<[^>]*>)?\s*=/.exec(line);
        if (m) { exported = !!m[2]; kind = "type"; name = m[3]!; }
      }
      if (!name) {
        m = /^(\s*)(export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/.exec(line);
        if (m) { exported = !!m[2]; kind = "function"; name = m[3]!; }
      }
      if (!name) {
        m = /^(\s*)(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(line);
        if (m) { exported = !!m[2]; kind = "function"; name = m[3]!; }
      }
      if (!name) {
        m = /^(\s*)(export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/.exec(line);
        if (m) { exported = !!m[2]; kind = "const"; name = m[3]!; }
      }
      if (!name && /^\s{2,}/.test(line)) {
        m = /^\s+(?:(?:public|private|protected|static|async|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{]+)?\{/.exec(line);
        if (m && !KEYWORDS.has(m[1]!)) { kind = "method"; name = m[1]!; }
      }
    } else {
      let m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line);
      if (m) { kind = m[1]!.length >= 4 ? "method" : "function"; name = m[2]!; exported = !name.startsWith("_"); }
      if (!name) {
        m = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(line);
        if (m) { kind = "class"; name = m[2]!; exported = !name.startsWith("_"); }
      }
    }
    if (name && defs.length < MAX_DEFS_PER_FILE) {
      defs.push({ name, kind, file, line: lineNo, exported });
      const priorSkip = defLineNames.get(lineNo);
      defLineNames.set(lineNo, priorSkip ? `${priorSkip}\0${name}` : name);
    }
  });

  // 引用：已知定义名 + 导入本地名的出现（定义行本身不算引用）。
  // COBOL CALL/CANCEL "程序名" 无导入声明，被调程序
  // 名直接纳入 watched，跨文件 callersOf 才不断链
  // （关键词用剥离文本核对，注释里的不算）。
  const cobolCallNames = new Set<string>();
  if (cobol) {
    lines.forEach((line, idx) => {
      if (!/\b(?:call|cancel)\b/i.test(line)) return;
      for (const cm of rawLines[idx]!.matchAll(
        /\b(?:call|cancel)\s+['"]([^'"]+)['"]/gi)) {
        if (/[A-Za-z]/.test(cm[1]!)
          && !COBOL_KEYWORDS.has(cm[1]!.toLowerCase())) {
          cobolCallNames.add(cm[1]!);
        }
      }
    });
  }
  // Clarity contract-call? .contract fn 无导入
  // 声明，被调函数名直接纳入 watched，跨文件
  // callersOf 才不断链（同 COBOL CALL 口径）。
  const clarityCallNames = new Set<string>();
  if (clarity) {
    for (const line of lines) {
      for (const cm of line.matchAll(
        /contract-call\?\s+\S+\s+([A-Za-z_][\w-]*[?!]?)/g)) {
        if (!CLARITY_KEYWORDS.has(cm[1]!)) {
          clarityCallNames.add(cm[1]!);
        }
      }
    }
  }
  const watched = new Set<string>([
    ...defs.map((d) => d.name),
    ...imports.flatMap((i) => i.names.map((n) => n.local)),
    ...cobolCallNames,
    ...clarityCallNames,
  ]);
  const refs: SymbolRef[] = [];
  // Shell 名字空间分离：函数名只在命令位置/函数名参数
  // 位置算引用，变量名只在 $NAME/算术位置算引用。
  const shellKinds = new Map<string, Set<SymbolKind>>();
  if (shell) {
    for (const d of defs) {
      if (!shellKinds.has(d.name)) shellKinds.set(d.name, new Set());
      shellKinds.get(d.name)!.add(d.kind);
    }
  }
  // Pascal 裸调用只认 function/method 定义（const/
  // type 裸出现不是调用）；导入本地名种类未知照认。
  const asmKinds = new Map<string, Set<SymbolKind>>();
  if (asm) {
    for (const d of defs) {
      if (!asmKinds.has(d.name)) asmKinds.set(d.name, new Set());
      asmKinds.get(d.name)!.add(d.kind);
    }
  }
  const pascalKinds = new Map<string, Set<SymbolKind>>();
  if (pascal) {
    for (const d of defs) {
      if (!pascalKinds.has(d.name)) pascalKinds.set(d.name, new Set());
      pascalKinds.get(d.name)!.add(d.kind);
    }
  }
  // PowerShell 名字空间分离同 Shell（函数裸词命令位置、
  // 变量 $Name），另名字大小写不敏感：引用归一到定义名。
  const psKinds = new Map<string, Set<SymbolKind>>();
  const psCanon = new Map<string, string>();
  if (powershell) {
    for (const d of defs) {
      if (!psKinds.has(d.name)) psKinds.set(d.name, new Set());
      psKinds.get(d.name)!.add(d.kind);
      if (!psCanon.has(d.name.toLowerCase())) {
        psCanon.set(d.name.toLowerCase(), d.name);
      }
    }
    for (const imp of imports) {
      for (const nm of imp.names) {
        if (!psCanon.has(nm.local.toLowerCase())) {
          psCanon.set(nm.local.toLowerCase(), nm.local);
        }
      }
    }
  }
  // VHDL 名字大小写不敏感：引用归一到定义名（同
  // PowerShell 口径）。
  const vhdlCanon = new Map<string, string>();
  if (vhdl || ada || fortran || cobol || pascal) {
    for (const d of defs) {
      if (!vhdlCanon.has(d.name.toLowerCase())) {
        vhdlCanon.set(d.name.toLowerCase(), d.name);
      }
    }
    for (const imp of imports) {
      for (const nm of imp.names) {
        if (!vhdlCanon.has(nm.local.toLowerCase())) {
          vhdlCanon.set(nm.local.toLowerCase(), nm.local);
        }
      }
    }
    for (const nm of cobolCallNames) {
      if (!vhdlCanon.has(nm.toLowerCase())) {
        vhdlCanon.set(nm.toLowerCase(), nm);
      }
    }
  }
  if (watched.size) {
    const sortedDefs = defs
      .filter((d) => d.kind === "function" || d.kind === "method" || d.kind === "class")
      .sort((a, b) => a.line - b.line);
    const importLines = new Set(imports.filter((i) => !i.dynamic).map((i) => i.line));
    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      if (importLines.has(lineNo)) return; // 导入行本身不是引用
      if (haskell && (haskellHeaderLines.has(lineNo) || haskellImportLines.has(lineNo))) return;
      if (clojure && clojureSkipLines.has(lineNo)) return;
      if (racket && racketSkipLines.has(lineNo)) return;
      if (scheme && schemeSkipLines.has(lineNo)) return;
      if (commonLisp && commonLispSkipLines.has(lineNo)) return;
      if (emacsLisp && emacsLispSkipLines.has(lineNo)) return;
      if (fennel && fennelSkipLines.has(lineNo)) return;
      if (janet && janetSkipLines.has(lineNo)) return;
      if (hy && hySkipLines.has(lineNo)) return;
      if (julia && juliaSkipLines.has(lineNo)) return;
      if (powershell && psSkipLines.has(lineNo)) return;
      if (groovy && groovySkipLines.has(lineNo)) return;
      if (nim && nimSkipLines.has(lineNo)) return;
      if (clang && cSkipLines.has(lineNo)) return;
      if (dlang && dSkipLines.has(lineNo)) return;
      if (vlang && vSkipLines.has(lineNo)) return;
      if (odin && odinSkipLines.has(lineNo)) return;
      if (haxe && haxeSkipLines.has(lineNo)) return;
      if (gleam && gleamSkipLines.has(lineNo)) return;
      if (rescript && rescriptSkipLines.has(lineNo)) return;
      if (purescript && (purescriptHeaderLines.has(lineNo) || purescriptImportLines.has(lineNo))) return;
      if (elm && (elmHeaderLines.has(lineNo) || elmImportLines.has(lineNo))) return;
      if (fsharp && fsharpSkipLines.has(lineNo)) return;
      if (solidity && soliditySkipLines.has(lineNo)) return;
      if (move && moveSkipLines.has(lineNo)) return;
      if (cairo && cairoSkipLines.has(lineNo)) return;
      if (tact && tactSkipLines.has(lineNo)) return;
      if (noir && noirSkipLines.has(lineNo)) return;
      if (vyper && vyperSkipLines.has(lineNo)) return;
      if (fe && feSkipLines.has(lineNo)) return;
      if (huff && huffSkipLines.has(lineNo)) return;
      if (sv && svSkipLines.has(lineNo)) return;
      if (vhdl && vhdlSkipLines.has(lineNo)) return;
      if (ada && adaSkipLines.has(lineNo)) return;
      if (fortran && fortranSkipLines.has(lineNo)) return;
      if (cobol && cobolSkipLines.has(lineNo)) return;
      if (pascal && pascalSkipLines.has(lineNo)) return;
      if (asm && asmSkipLines.has(lineNo)) return;
      if (wat && watSkipLines.has(lineNo)) return;
      if (glsl && glslSkipLines.has(lineNo)) return;
      if (hlsl && hlslSkipLines.has(lineNo)) return;
      if (metal && metalSkipLines.has(lineNo)) return;
      if (wgsl && wgslSkipLines.has(lineNo)) return;
      if (slang && slangSkipLines.has(lineNo)) return;
      if (modelica && modelicaSkipLines.has(lineNo)) return;
      if (openscad && openscadSkipLines.has(lineNo)) return;
      if (refs.length >= MAX_REFS_PER_FILE) return;
      if (yul && /\b(?:datasize|dataoffset)\b/.test(line)) {
        // datasize/dataoffset("Name") 的 object/data 名
        // 在字符串里，从原文抽计引用（关键词用剥离文本
        // 核对，注释里的不算）。
        for (const dm of rawLines[idx]!.matchAll(
          /\b(?:datasize|dataoffset)\s*\(\s*"([^"]+)"/g)) {
          const nm = dm[1]!;
          if (!watched.has(nm) || refs.length >= MAX_REFS_PER_FILE) {
            continue;
          }
          let enclosing: string | null = null;
          for (const d of sortedDefs) {
            if (d.line <= lineNo) enclosing = d.name;
            else break;
          }
          refs.push({ name: nm, file, line: lineNo, call: false, enclosing });
        }
      }
      if (cobol && /\b(?:call|cancel)\b/i.test(line)) {
        // CALL/CANCEL "程序名" 的名字在字符串里，从
        // 原文抽计调用（关键词用剥离文本核对，注释里
        // 的不算）；大小写不敏感归一到定义名。
        for (const cm of rawLines[idx]!.matchAll(
          /\b(?:call|cancel)\s+['"]([^'"]+)['"]/gi)) {
          const nm = vhdlCanon.get(cm[1]!.toLowerCase());
          if (!nm || !watched.has(nm)
            || refs.length >= MAX_REFS_PER_FILE) continue;
          let enclosing: string | null = null;
          for (const d of sortedDefs) {
            if (d.line <= lineNo) enclosing = d.name;
            else break;
          }
          refs.push({ name: nm, file, line: lineNo, call: true, enclosing });
        }
      }
      const identRe = rust ? /(?:r#)?[A-Za-z_]\w*/g
        : haskell || purescript ? /[A-Za-z_][\w']*/g
        : racket || scheme ? /[A-Za-z_][\w\-+*/!?<>=]*/g
        : commonLisp || emacsLisp ? /[A-Za-z_*+][\w\-+*/!?<>=]*/g
        : fennel ? /[A-Za-z_][\w\-?!]*/g
        : janet || hy ? /\*?[A-Za-z_][\w\-?!*+]*/g
        : clarity ? /[A-Za-z_][\w-]*[?!]?/g
        : clojure ? /\*?[A-Za-z_][\w\-*+!?'<>]*/g
        : ocaml || fsharp ? /[A-Za-z_][\w']*/g
        : rlang ? /\.?[A-Za-z][\w.]*/g
        : julia ? /[A-Za-z_]\w*(?:!(?!=))?/g
        : shell || powershell ? /[A-Za-z_]\w*(?:-[A-Za-z_]\w*)*/g
        : cobol ? /[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g
        : wat ? /\$[A-Za-z0-9_][\w$.-]*/g : /[A-Za-z_$][\w$]*/g;
      let m: RegExpExecArray | null;
      while ((m = identRe.exec(line)) !== null) {
        const rawIdent = m[0].startsWith("r#");
        let name = (rawIdent ? m[0].slice(2) : m[0]).replace(/\.+$/, "");
        if (asm && name.startsWith("$") && /[A-Za-z_]/.test(name[1] ?? "")) {
          name = name.slice(1); // GAS 立即数 $name
        }
        if (wat && name.startsWith("$")) name = name.slice(1);
        if (powershell) name = psCanon.get(name.toLowerCase()) ?? name;
        if (vhdl || ada || fortran || cobol || pascal) name = vhdlCanon.get(name.toLowerCase()) ?? name;
        if (!watched.has(name)
          || (!rawIdent && ((!gleam && !rescript && !purescript && !elm && !fsharp && !solidity && !move && !cairo && !tact && !noir && !vyper && !fe && !huff && !yul && !sv && !vhdl && !ada && !fortran && !cobol && !pascal && !asm && !wat && !glsl && !hlsl && !metal && !wgsl && !slang && !modelica && !openscad && !cadence && !sway && !clarity && !racket && !scheme && !commonLisp && !emacsLisp && !fennel && !janet && !hy && KEYWORDS.has(name))
            || (powershell && POWERSHELL_KEYWORDS.has(name.toLowerCase()) && !psKinds.has(name))
            || (go && GO_KEYWORDS.has(name)) || (rust && RUST_KEYWORDS.has(name)) || (java && JAVA_KEYWORDS.has(name)) || (kotlin && KOTLIN_KEYWORDS.has(name)) || (csharp && CSHARP_KEYWORDS.has(name)) || (php && PHP_KEYWORDS.has(name)) || (ruby && RUBY_KEYWORDS.has(name)) || (swift && SWIFT_KEYWORDS.has(name)) || (scala && SCALA_KEYWORDS.has(name)) || (dart && DART_KEYWORDS.has(name)) || (lua && LUA_KEYWORDS.has(name)) || (elixir && ELIXIR_KEYWORDS.has(name)) || (erlang && ERLANG_KEYWORDS.has(name)) || (haskell && HASKELL_KEYWORDS.has(name)) || (clojure && CLOJURE_KEYWORDS.has(name)) || (ocaml && OCAML_KEYWORDS.has(name)) || (rlang && R_KEYWORDS.has(name)) || (julia && JULIA_KEYWORDS.has(name)) || (perl && PERL_KEYWORDS.has(name)) || (shell && SHELL_KEYWORDS.has(name) && !shellKinds.has(name)) || (groovy && GROOVY_KEYWORDS.has(name)) || (zig && ZIG_KEYWORDS.has(name)) || (nim && NIM_KEYWORDS.has(name)) || (crystal && CRYSTAL_KEYWORDS.has(name)) || (dlang && D_KEYWORDS.has(name)) || (vlang && V_KEYWORDS.has(name)) || (odin && ODIN_KEYWORDS.has(name)) || (haxe && HAXE_KEYWORDS.has(name)) || (gleam && GLEAM_KEYWORDS.has(name)) || (rescript && RESCRIPT_KEYWORDS.has(name)) || (purescript && PURESCRIPT_KEYWORDS.has(name)) || (elm && ELM_KEYWORDS.has(name)) || (fsharp && FSHARP_KEYWORDS.has(name)) || (solidity && SOLIDITY_KEYWORDS.has(name)) || (move && MOVE_KEYWORDS.has(name)) || (cairo && CAIRO_KEYWORDS.has(name)) || (tact && TACT_KEYWORDS.has(name)) || (noir && NOIR_KEYWORDS.has(name)) || (vyper && VYPER_KEYWORDS.has(name)) || (fe && FE_KEYWORDS.has(name)) || (huff && HUFF_KEYWORDS.has(name)) || (yul && YUL_KEYWORDS.has(name)) || (sv && SV_KEYWORDS.has(name)) || (vhdl && VHDL_KEYWORDS.has(name.toLowerCase())) || (ada && ADA_KEYWORDS.has(name.toLowerCase())) || (fortran && FORTRAN_KEYWORDS.has(name.toLowerCase())) || (cobol && COBOL_KEYWORDS.has(name.toLowerCase())) || (pascal && PASCAL_KEYWORDS.has(name.toLowerCase())) || (asm && ASM_KEYWORDS.has(name.toLowerCase())) || (glsl && GLSL_KEYWORDS.has(name)) || (hlsl && HLSL_KEYWORDS.has(name)) || (metal && METAL_KEYWORDS.has(name)) || (wgsl && WGSL_KEYWORDS.has(name)) || (slang && SLANG_KEYWORDS.has(name)) || (cuda && CUDA_KEYWORDS.has(name)) || (opencl && OPENCL_KEYWORDS.has(name)) || (ispc && ISPC_KEYWORDS.has(name)) || (modelica && MODELICA_KEYWORDS.has(name)) || (openscad && OPENSCAD_KEYWORDS.has(name)) || (cadence && CADENCE_KEYWORDS.has(name)) || (sway && SWAY_KEYWORDS.has(name)) || (clarity && CLARITY_KEYWORDS.has(name)) || (racket && RACKET_KEYWORDS.has(name)) || (scheme && SCHEME_KEYWORDS.has(name)) || (commonLisp && COMMON_LISP_KEYWORDS.has(name.toLowerCase())) || (emacsLisp && EMACS_LISP_KEYWORDS.has(name)) || (fennel && FENNEL_KEYWORDS.has(name)) || (janet && JANET_KEYWORDS.has(name)) || (hy && HY_KEYWORDS.has(name)) || (clang && (cpp ? CPP_KEYWORDS : C_KEYWORDS).has(name))))) continue;
        if ((defLineNames.get(lineNo) ?? "").split("\0")
          .some((x) => powershell || vhdl || ada || fortran || cobol || pascal
            ? x.toLowerCase() === name.toLowerCase() : x === name)) continue;
        // 属性访问 obj.name 不是对顶层符号的引用（this.name 除外计方法引用；
        // Elixir 模块末段 Example.Widget 大写名除外计模块引用）。
        const before = line.slice(0, m.index).trimEnd();
        if (before.endsWith(".") && !powershell && !vhdl && !ada && !fortran && !cobol && !((elixir || haskell || purescript || elm) && /^[A-Z]/.test(name)) && !(fsharp && /^[A-Z]/.test(name) && /[A-Z][\w']*\.$/.test(before)) && !(haxe && /^[A-Z]/.test(name) && /(?:^|[^\w.])(?:[a-z_]\w*\.)+$/.test(before)) && !(sway && /\bstorage$/.test(before.slice(0, -1).trimEnd())) && !/\bthis$/.test(before.slice(0, -1).trimEnd()) && !/\bself$/.test(before.slice(0, -1).trimEnd()) && !/\bSelf$/.test(before.slice(0, -1).trimEnd()) && !/\bsuper$/.test(before.slice(0, -1).trimEnd()) && !/\bbase$/.test(before.slice(0, -1).trimEnd())) continue;
        const after = line.slice(m.index + m[0].length).trimStart();
        let shellCall = false;
        let psCall = false;
        if (shell) {
          // Shell 引用口径：$NAME/${NAME...} 只算变量引用
          // （const 定义）；裸词只在命令位置算函数调用
          // （行首/;|&()/$(/反引号/then·do·else·elif·!·
          // time·command·exec·env·sudo·xargs 等之后），
          // trap/export -f/declare -f/type 的函数名参数计
          // 引用不算调用；裸参数词是字面量不计，赋值目标/
          // for·select 变量/case 模式/数组字面量元素不计；
          // 算术 (( NAME )) 内只算变量引用。
          const kinds = shellKinds.get(name);
          const isFn = !!kinds?.has("function");
          const isVar = !!kinds?.has("const");
          const rawBefore = line.slice(0, m.index);
          if (/\$\{?[#!]?$/.test(rawBefore) || /\$\{[^}]*$/.test(rawBefore) && /\$\{/.test(rawBefore.slice(rawBefore.lastIndexOf("${")))) {
            if (!isVar) continue;
          } else if (/^\+?=/.test(after)
            && (before === "" || /[;|&({]$/.test(before)
              || /\b(?:local|declare|typeset|export|readonly)$/.test(before)
              || /(?:^|\s)-[A-Za-z]+$/.test(before))) {
            continue; // 赋值目标
          } else if (/\b(?:for|select)$/.test(before)) {
            continue;
          } else if (after.startsWith(")") && (before === "" || /[;|]$/.test(before))) {
            continue; // case 模式
          } else {
            const arithAt = Math.max(rawBefore.lastIndexOf("(("), rawBefore.lastIndexOf("$["));
            const arithEnd = rawBefore.lastIndexOf("))");
            if (arithAt > arithEnd && arithAt >= 0) {
              if (!isVar) continue;
            } else if (/\b(?:trap|type|hash)$/.test(before)
              || /(?:export|declare|typeset)\s+-[A-Za-z]*f$/.test(before)
              || /\bcommand\s+-[A-Za-z]*[vV]$/.test(before)) {
              if (!isFn) continue;
            } else if (before === "" || /[;|&({`]$/.test(before)
              || /^\s*[^\s()]+\s*\)\s*$/.test(rawBefore)
              || /(?:^\s*|[;|&({]\s*)(?:[A-Za-z_]\w*\+?=[^\s]*\s+)+$/.test(rawBefore)
              || before.endsWith("$(") || before.endsWith("<(") || before.endsWith(">(")
              || before.endsWith("&&") || before.endsWith("||")
              || /\b(?:then|do|else|elif|if|while|until|time|command|builtin|exec|env|sudo|nohup|nice|xargs)$/.test(before)
              || before.endsWith("!")
              || /\benv(?:\s+[A-Za-z_]\w*=[^\s]*)+$/.test(before)) {
              if (!isFn) continue;
              if (/=\(\s*$/.test(rawBefore)) continue; // 数组字面量首元素
              shellCall = true;
            } else {
              continue; // 裸参数词是字面量
            }
          }
        }
        if (powershell) {
          // PowerShell 引用口径：$Name/${Name}/$script:Name
          // 只算变量引用（const/脚本块 function 定义），赋值
          // 目标/param 参数/foreach 变量不计；裸词只在命令
          // 位置算函数调用（行首/;|&{}/$(/@(/赋值 RHS/return
          // 等之后），裸参数词是字面量不计，Get-Command 等
          // 的名字参数与 Set-Alias 目标计引用不算调用；
          // -Parameter 标签、哈希键、$obj.Method() 与
          // [Type]::Member 成员名、:label 标签不计，
          // $this.Method()、[Type] 字面量、基类名、
          // New-Object 类型名计引用。
          const kinds = psKinds.get(name);
          const isFn = !!kinds?.has("function");
          const isVar = !!kinds?.has("const");
          const isType = !!kinds && [...kinds].some(
            (k) => k === "class" || k === "enum" || k === "interface" || k === "type");
          const isMethod = !!kinds?.has("method");
          const rawBefore = line.slice(0, m.index);
          const varPrefix = /\$(?:[A-Za-z]+:)?\{?$/.test(rawBefore)
            || /\$\{$/.test(rawBefore);
          if (varPrefix) {
            if (!isVar && !isFn) continue;
            // param([string]$Name) 参数声明与 foreach 变量不计。
            if (/(?:\(|,)\s*(?:\[[^\]]+\]\s*)?\$\{?$/.test(rawBefore)
              && /\bparam\s*\(/i.test(line.slice(0, m.index))) continue;
            if (/\bforeach\s*\(\s*\$\{?$/i.test(rawBefore)) continue;
            // 赋值目标 $Name = ...（语句位置）不计，RHS 照计。
            if (/^(?:\+=|-=|\*=|\/=|%=|=(?!=))/.test(after)
              && /(?:^|[;{]\s*)\$(?:[A-Za-z]+:)?\{?$/.test(rawBefore)) continue;
            if (isFn && /(?:^|[;|&{(]\s*|=\s*)\.?&?\s*\$$/.test(rawBefore)) {
              psCall = true; // & $Helper / . $Helper 调用脚本块
            }
          } else if (line[m.index - 1] === "-"
            && (m.index < 2 || /[\s(,;|&{]/.test(line[m.index - 2]!))) {
            continue; // -Parameter 标签与 -eq 一类运算符
          } else if (line[m.index - 1] === ".") {
            // 成员访问紧贴点：$this.Method() 计，其余不计。
            if (!/\$this\s*\.$/i.test(rawBefore) || !isMethod) continue;
            psCall = after.startsWith("(");
          } else if (before.endsWith("::")) {
            continue; // [Type]::Member 成员名不计
          } else if (before.endsWith("@")) {
            if (!isVar) continue; // @params splatting 变量引用
          } else if (before.endsWith("[") || /\[[\w.]+\[$/.test(before)) {
            if (!isType) continue; // [Type] 字面量
          } else if (/^\s*class\s+[A-Za-z_]\w*\s*:$/.test(before)) {
            if (!isType) continue; // 基类名
          } else if (/\bNew-Object(?:\s+-TypeName)?$/i.test(before)) {
            if (!isType) continue;
          } else if (/\b(?:Get-Command|Get-Help|Get-Alias|Remove-Alias)$/i.test(before)
            || /^\s*(?:Set|New)-Alias\s+(?:-Name\s+)?[A-Za-z_][\w-]*\s+(?:-Value\s+)?$/i.test(rawBefore)) {
            if (!isFn) continue; // 名字参数计引用不算调用
          } else if (/^=(?!=)/.test(after)
            && (before.endsWith("@{") || before.endsWith("{") || before.endsWith(";"))
            && line.slice(0, m.index).includes("@{")) {
            continue; // 哈希键
          } else if (before.endsWith(":")
            && !/\$(?:script|global|local|private):$/i.test(before)) {
            continue; // :label 循环标签
          } else if (before === "" || /[;|&{}(]$/.test(before)
            || before.endsWith("$(") || before.endsWith("@(")
            || before.endsWith("&&") || before.endsWith("||")
            || /=(?!=)$/.test(before)
            || /\b(?:return|throw|else|try|catch|finally|begin|process|end)$/i.test(before)
            || /(?:^|[;|&{]\s*)\.$/.test(before)) {
            if (!isFn) continue;
            psCall = true;
          } else {
            continue; // 裸参数词是字面量
          }
        }
        if (tact) {
          // 结构体字面量字段标签 { amount: 1 } 的标签名不计
          // （成员 w.amount 已在通用点访问排除里处理，
          // self.method() 计方法引用）。
          if ((before.endsWith("{") || before.endsWith(","))
            && line[m.index + m[0].length] === ":") continue;
        }
        if (ruby) {
          // @name/@@name/$name 是变量不计；w.render() 成员名不计，
          // self.render() 计；命名空间段 A::Widget 的 A（后跟 ::）
          // 不计、末段计；哈希标签 name: 不计（符号已在剥离层去掉）。
          if (before.endsWith("@") || before.endsWith("$")) continue;
          if (before.endsWith(".") && !/\bself$/.test(before.slice(0, -1).trimEnd())) continue;
          if (after.startsWith("::")) continue;
          if (/^:(?!:)/.test(after)) continue;
        }
        if (swift) {
          // @Name 是属性名不计；w.render() 成员名不计，
          // self/Self/super.render() 计；参数标签 name:（冒号
          // 紧贴）不计；$name 闭包简写不计。
          if (before.endsWith("@") || before.endsWith("$")) continue;
          if (before.endsWith(".") && !/\b(?:self|Self|super)$/.test(before.slice(0, -1).trimEnd())) continue;
          if (line[m.index + m[0].length] === ":" && line[m.index + m[0].length + 1] !== ":") continue;
        }
        if (scala) {
          // @Name 是注解名不计；w.render() 成员名不计（this./
          // super. 已在上方通用点访问排除里放行）；命名参数
          // 标签 name = 与参数名 name:（前跟 ( 或 ,）不计。
          if (before.endsWith("@")) continue;
          if (before.endsWith(".") && !/\b(?:this|super)$/.test(before.slice(0, -1).trimEnd())) continue;
          if ((before.endsWith("(") || before.endsWith(",")) && /^=(?![=>])/.test(after)) continue;
          if ((before.endsWith("(") || before.endsWith(","))
            && line[m.index + m[0].length] === ":" && line[m.index + m[0].length + 1] !== ":") continue;
        }
        if (dart) {
          // @Name 注解名不计；w.render()/w..render() 成员名不计
          // （this./super. 已在通用点访问排除里放行，级联 .. 不放行）；
          // 命名参数标签 name:（冒号紧贴且前跟 ( 或 ,）不计。
          if (before.endsWith("@")) continue;
          if (before.endsWith("..")) continue;
          if (before.endsWith(".") && !/\b(?:this|super)$/.test(before.slice(0, -1).trimEnd())) continue;
          if ((before.endsWith("(") || before.endsWith(","))
            && line[m.index + m[0].length] === ":" && line[m.index + m[0].length + 1] !== ":") continue;
          // 参数声明 int size = 0 / {int size} 的参数名本身不计引用
          // （用未修剪前缀，类型与参数名之间须有空格，foo(Widget) 不误伤）。
          if (/(?:\(|,|\{)\s*(?:required\s+)?[A-Za-z_][\w.]*\??\s+$/.test(line.slice(0, m.index))
            && /^(?:=|,|\)|\})/.test(after)) continue;
        }
        if (lua) {
          // w.render()/w:render() 成员名不计（self. 通用点访问
          // 已放行，self:render() 在此放行）；::label:: 的 goto
          // 标签不计；表构造键 { name = 1 } 的键名不计。
          if (before.endsWith("::") || after.startsWith("::")) continue;
          if (before.endsWith(":") && !/\bself\s*:$/.test(before)) continue;
          if ((before.endsWith("{") || before.endsWith(",") || before.endsWith(";"))
            && /^=(?!=)/.test(after)) continue;
        }
        if (elixir) {
          // @spec/@callback 行函数名不计；关键字键 name: 不计；
          // 模块段 Foo.Bar 的 Foo（后跟 .大写）不计、末段计；
          // 远程/成员调用 Mod.helper()/w.render() 成员名不计，
          // 裸调用、捕获 &helper/1、结构体 %Widget{} 计引用。
          if (/^\s*@(spec|callback|macrocallback)\b/.test(line)) continue;
          if (line[m.index + m[0].length] === ":" && line[m.index + m[0].length + 1] !== ":") continue;
          if (/^\.[A-Z]/.test(after)) continue;
          if (before.endsWith(".") && !/^[A-Z]/.test(name)) continue;
        }
        if (erlang) {
          // 只计本地调用 name(、fun 引用 fun name/1、宏 ?NAME 与
          // 记录 #name{}/#name.field；裸原子不计，远程调用
          // mod:helper() 成员名不计（模块名本身计），-spec/-type/
          // 属性行不计引用。
          if (/^\s*-(spec|type|opaque|export|export_type|import|module|record|behaviou?r|compile)\b/.test(line)) continue;
          if (before.endsWith(":")) continue;
          // 同名后续子句函数头本身不是引用。
          if (m.index === 0 && /^[a-z][\w@]*\s*\(.*\)\s*(?:when\b.*)?->/.test(line)) continue;
          const isMacro = before.endsWith("?");
          const isRecord = before.endsWith("#");
          const isFunRef = /\bfun$/.test(before) && /^\/\d/.test(after);
          if (!after.startsWith("(") && !isMacro && !isRecord && !isFunRef) continue;
        }
        if (haskell) {
          // 签名首名 name :: 不计（类型名照计）；记录标签
          // { size = 1 } 的键名与记录字段签名 { size :: Int }
          // 不计；限定成员 Map.lookup 的 lookup 已由通用点访问
          // 排除、限定段 Map 计。顶格后续方程头（同名多方程
          // 第二条起）不是引用。
          if (m.index === 0 && /^[a-z_]/.test(name)
            && (after.startsWith("::") || /(?:^|\s)=(?![=>])/.test(after))) continue;
          if ((/^\s*$/.test(before) || before.endsWith("{") || before.endsWith(","))
            && after.startsWith("::")) continue;
          if ((before.endsWith("{") || before.endsWith(","))
            && /^=(?![=>])/.test(after)) continue;
        }
        if (purescript) {
          // 签名首名 name :: 不计（类型名照计）；记录标签
          // { size: 1 } 的键名与记录类型 { size :: Int }
          // 不计；限定成员 Map.lookup 的 lookup 已由通用点
          // 访问排除、限定段 Map 计。顶格后续方程头（同名
          // 多方程第二条起）不是引用。
          if (m.index === 0 && /^[a-z_]/.test(name)
            && (after.startsWith("::") || /(?:^|\s)=(?![=>])/.test(after))) continue;
          if ((before.endsWith("{") || before.endsWith(",") || before.endsWith("("))
            && (after.startsWith("::")
              || (line[m.index + m[0].length] === ":"
                && line[m.index + m[0].length + 1] !== ":"))) continue;
        }
        if (commonLisp) {
          // 引号符号 'name、关键字 :name 与包限定
          // 成员 pkg:name 不计；#'name 函数引用计
          // 引用（函数位置 (name ...) 计调用）。
          if (before.endsWith("'") && !before.endsWith("#'")) continue;
          if (before.endsWith(":")) continue;
          if (before.endsWith("#\\")) continue;
        }
        if (emacsLisp) {
          // 引号符号 'name、准引用 `name、关键字
          // :name 与字符字面量 ?a/?\\n 不计；
          // #'name 函数引用计引用（函数位置
          // (name ...) 计调用）。
          if (before.endsWith("'") && !before.endsWith("#'")) continue;
          if (before.endsWith("`")) continue;
          if (before.endsWith(":")) continue;
          if (before.endsWith("?")) continue;
        }
        if (fennel) {
          // 关键字 :name、引号符号 'name、准引用
          // `name 与多重符号成员 obj:method 的
          // method 不计（obj.method 成员已由通用
          // 点访问排除，基名照计）；函数位置
          // (name ...) 计调用（见 call 口径），
          // 变量用法计引用。
          const prevCh = line[m.index - 1] ?? "";
          if (prevCh === ":" || prevCh === "'" || prevCh === "`") continue;
        }
        if (janet) {
          // 关键字 :name、引号符号 'name、准引用
          // ~name、splice ;name 与模块限定成员
          // mod/name 的 name 不计（基名 mod 照
          // 计）；函数位置 (name ...) 计调用
          // （见 call 口径），变量用法计引用。
          const prevCh = line[m.index - 1] ?? "";
          if (prevCh === ":" || prevCh === "'" || prevCh === "~"
            || prevCh === ";" || prevCh === "/") continue;
        }
        if (hy) {
          // 关键字 :name、引号符号 'name、准
          // 引用 `name、unquote ~name 与读
          // 入宏 #name 不计；属性成员
          // obj.method 的 method 已由通用点
          // 访问排除、基名 obj 照计；函数位
          // 置 (name ...) 计调用（见 call 口
          // 径），变量用法计引用。
          const prevCh = line[m.index - 1] ?? "";
          if (prevCh === ":" || prevCh === "'" || prevCh === "`"
            || prevCh === "~" || prevCh === "#") continue;
        }
        if (racket || scheme) {
          // 引号符号 'name/`name、关键字实参 #:name
          // （Scheme 另字符字面量 #\name）不计；
          // 函数位置 (name ...) 计调用（见 call
          // 口径），变量用法计引用。
          if (before.endsWith("'") || before.endsWith("`")) continue;
          if (before.endsWith("#:")) continue;
          if (scheme && before.endsWith("#\\")) continue;
        }
        if (clojure) {
          // 关键字 :name/::name、命名空间限定成员 bar/helper
          // 的 helper、引号符号 'name 不计；#'name 变量引用计
          // 引用不算调用；限定段 bar 与函数位置 (name ...)
          // 计引用/调用。Java 互操作 (.render w) 成员名已由
          // 通用点访问排除。
          if (before.endsWith(":")) continue;
          if (before.endsWith("/")) continue;
          if (before.endsWith("'") && !before.endsWith("#'")) continue;
        }
        if (ocaml) {
          // 标签 ~name/?name、多态变体 `Foo、记录字段
          // { size = 1 } 的键名不计；限定成员 Helpers.helper
          // 的 helper 已由通用点访问排除、限定段 Helpers 计。
          // 顶格 and 后续定义头不是引用（defLineNames 已覆盖
          // 首名），type 行类型名本身同理。
          if (before.endsWith("~") || before.endsWith("?") || before.endsWith("`")) continue;
          if ((before.endsWith("{") || before.endsWith(";"))
            && /^=(?![=>])/.test(after)) continue;
        }
        if (rlang) {
          // pkg::helper/pkg:::helper 成员名、obj$field 字段、
          // obj@slot 槽位、命名参数标签 name =（前跟 ( 或 ,）、
          // %op% 运算符名、for 循环变量、赋值目标不计；包名
          // pkg 本身计引用，公式 y ~ helper 与裸名照计。
          if (before.endsWith("::") || before.endsWith("$") || before.endsWith("@")) continue;
          if (before.endsWith("%") && after.startsWith("%")) continue;
          if ((before.endsWith("(") || before.endsWith(",")) && /^=(?![=>])/.test(after)) continue;
          if (/\bfor\s*\($/.test(before)) continue;
          if (/^(?:<<-|<-|=(?!=))/.test(after) && (before === "" || /[({;]$/.test(before))) continue;
        }
        if (julia) {
          // 符号 :name（冒号紧贴且非 :: 类型标注）、关键字参数
          // 标签 name =（前跟 ( , ;）、for/catch 变量、赋值
          // 目标、参数标注 name::Type 的参数名不计；限定成员
          // Helpers.helper 的 helper 已由通用点访问排除、限定
          // 段计，字段 w.render 同理；宏 @helper 计引用。
          if (line[m.index - 1] === ":" && line[m.index - 2] !== ":") continue;
          if ((before.endsWith("(") || before.endsWith(",") || before.endsWith(";"))
            && /^=(?![=>])/.test(after)) continue;
          if (/\b(?:for|catch)$/.test(before)) continue;
          if (/^=(?![=>])/.test(after)
            && (before === "" || /[;({]$/.test(before)
              || /\b(?:let|global|local|const)$/.test(before))) continue;
          if (after.startsWith("::")
            && (before === "" || /[(,;]$/.test(before))) continue;
        }
        if (clang) {
          // w->helper 成员名、指定初始化 .size（通用点访问已排）、
          // 标签 name:/goto name、声明符名（int helper; /
          // Widget *helper; / 参数 int helper)）不计；类型名、
          // 宏名、函数指针取值 (*handler)() 照计。
          if (before.endsWith("->") && !(cpp && /\bthis\s*->$/.test(before))) continue;
          if (/\bgoto$/.test(before)) continue;
          if (/^:(?!:)/.test(after)
            && (before === "" || /[{;}]$/.test(before))) continue;
          if (before.endsWith("(*") && after.startsWith(")")
            && !/(?:^|[=(:,;{]\s*|\breturn\s*)$/.test(before.slice(0, -2))) continue;
          const prevToken = /([A-Za-z_]\w*|\*)$/.exec(before)?.[1];
          if (prevToken && !before.endsWith("(*") && /^[;,)=:\[]/.test(after)
            && !/^(?:return|case|sizeof|goto|else|do)$/.test(prevToken)) continue;
        }
        if (perl) {
          // $name/@name/%name 变量、哈希键 name => 与
          // $h{name}、标签 name: 与 goto/last 标签不计；
          // $obj->method()/Foo::Bar->method() 成员名不计，
          // $self->method() 计；命名空间段 Foo::Bar 的 Foo
          // （后跟 ::）不计，限定调用 Foo::helper() 与包
          // 末段 Foo::Bar->new() 的 Bar 计。
          if (/[$@%]$/.test(before) || before.endsWith("$#")) continue;
          if (before.endsWith("->") && !/\$self\s*->$/.test(before)) continue;
          if (after.startsWith("::")) continue;
          if (before.endsWith("::")
            && !/^(?:\(|->|;|,|\)|\]|}|[-+*\/%<>=!&|?:])/.test(after)) continue;
          if (after.startsWith("=>")) continue;
          if (before.endsWith("{") && after.startsWith("}")) continue;
          if (/^:(?!:)/.test(after) && (before === "" || /[{;}]$/.test(before))) continue;
          if (/\b(?:goto|last|next|redo)$/.test(before)) continue;
        }
        if (php) {
          // $name 是变量不是符号引用；$w->render()/Util::helper()
          // 成员名不计，$this->/self::/static::/parent:: 计引用；
          // A\B\Widget 的命名空间段（后跟 \）不计，末段计。
          if (before.endsWith("$")) continue;
          if (/(?:->|\?->)$/.test(before) && !/\$this\s*(?:->|\?->)$/.test(before)) continue;
          if (before.endsWith("::") && !/\b(?:self|static|parent)\s*::$/.test(before)) continue;
          if (after.startsWith("\\")) continue;
        }
        if (groovy) {
          // @Name 注解名不计；w.render()/w?.render()/w*.render()
          // 成员名已由通用点访问排除，this./super. 计；
          // 方法指针 w.&render 成员名不计、this.&render 计；
          // 命名参数/map 键 name:（前跟 ( , [）不计。
          if (before.endsWith("@")) continue;
          if (before.endsWith(".&") && !/\b(?:this|super)\s*\.\&$/.test(before)) continue;
          if ((before.endsWith("(") || before.endsWith(",") || before.endsWith("["))
            && line[m.index + m[0].length] === ":"
            && line[m.index + m[0].length + 1] !== ":") continue;
        }
        if (zig) {
          // @name 内建不计（@"引号标识符" 已在剥离层保留名字、
          // 前缀不再是 @）；成员 w.render()/枚举字面量 .foo/
          // 字段初始化 .name = 已由通用点访问排除，self.render()
          // 计；参数名/字段名/标签 name:（冒号紧贴）与
          // break/continue :label 不计。
          if (before.endsWith("@")) continue;
          if (line[m.index + m[0].length] === ":") continue;
          if (line[m.index - 1] === ":"
            && /\b(?:break|continue)\s*:$/.test(before)) continue;
        }
        if (nim) {
          // pragma {.name.} 内名、命名参数/字段标签
          // name:（前跟 ( 或 ,）与 name =（前跟 ( 或 ,）、
          // 导出字段名 name*: 不计；成员 w.render()（含
          // UFCS）已由通用点访问排除，限定段 helper 计。
          if (before.lastIndexOf("{.") > before.lastIndexOf(".}")) continue;
          if ((before.endsWith("(") || before.endsWith(","))
            && line[m.index + m[0].length] === ":") continue;
          if ((before.endsWith("(") || before.endsWith(","))
            && /^=(?![=>])/.test(after)) continue;
          if (/^\*:/.test(after)) continue;
        }
        if (crystal) {
          // @name/@@name/$name 变量、注解 @[Name] 名不计；
          // w.render()/Widget.build() 成员名不计，self.render()
          // 计；命名空间段 Foo::Widget 的 Foo（后跟 ::）不计、
          // 末段计；命名参数/哈希标签 name:（冒号紧贴）不计；
          // def 参数声明名与块参数 |name| 不计（默认值里的
          // 引用照计）。
          if (before.endsWith("@") || before.endsWith("$")) continue;
          if (before.endsWith("@[")) continue;
          if (before.endsWith(".") && !/\bself$/.test(before.slice(0, -1).trimEnd())) continue;
          if (after.startsWith("::")) continue;
          if (line[m.index + m[0].length] === ":"
            && line[m.index + m[0].length + 1] !== ":") continue;
          if (/^\s*(?:(?:private|protected|abstract)\s+)*(?:def|macro|fun)\b/.test(line)
            && (before.endsWith("(") || before.endsWith(","))
            && /^(?:\s*:|[,)])/.test(after)) continue;
          if (before.endsWith("|") && /^\s*(?:\||,)/.test(after)) continue;
        }
        if (dlang) {
          // @name 注解/UDA 名不计；成员 w.render()（含
          // UFCS）已由通用点访问排除，this./super. 计；
          // 标签 name: 与 goto name 不计；参数/声明符名
          // 已由 defLineNames 跳过。
          if (before.endsWith("@")) continue;
          if (/\bgoto$/.test(before)) continue;
          if (/^:(?!:)/.test(after)
            && (before === "" || /[{;}]$/.test(before))) continue;
        }
        if (odin) {
          // 属性 @(name) 名、复合字面量/命名实参标签
          // { name = value } 的 name、枚举简写 .Red 与
          // 成员 w.count 已由通用点访问排除；限定段
          // fmt.println 的 fmt 计，参数/字段声明名已由
          // defLineNames 跳过。
          if (before.endsWith("@") || before.endsWith("@(")) continue;
          if (/^=(?!=)/.test(after)
            && (before.endsWith("{") || before.endsWith(",")
              || before.endsWith("("))) continue;
        }
        if (haxe) {
          // 元数据 @:name 名、对象字面量字段标签
          // { name: value } 的 name（前跟 { 或 ,）不计；
          // 成员 w.render()/Widget.build() 已由通用点访问
          // 排除，this./super. 计，限定段 pkg.Widget 的
          // Widget 照计（点前为包名小写段时末段计）。
          if (before.endsWith("@:")) continue;
          if ((before.endsWith("{") || before.endsWith(","))
            && line[m.index + m[0].length] === ":"
            && line[m.index + m[0].length + 1] !== ":") continue;
        }
        if (gleam) {
          // 属性 external/deprecated 名、参数/字段/调用
          // 标签 name:（冒号紧贴）不计；成员 w.size 与
          // 模块成员 list.map/option.Some 已由通用点访问
          // 排除，限定段 list/option 计；构造器与类型名
          // 照计，管道 |> helper 计调用（见 call 口径）。
          if (before.endsWith("@")) continue;
          if (line[m.index + m[0].length] === ":") continue;
        }
        if (rescript) {
          // 属性 @name、标签 ~name、多态变体 #red、
          // 记录/类型字段标签 name: 与 JSX 属性
          // name= 不计；成员 w.size 与模块成员
          // Belt.List.map 已由通用点访问排除，限定段
          // Belt/List 计，构造器与类型名照计，管道
          // -> helper 计调用（见 call 口径）。
          if (before.endsWith("@") || before.endsWith("@@")) continue;
          if (before.endsWith("~") || before.endsWith("#")) continue;
          if (line[m.index + m[0].length] === ":"
            && (before.endsWith("{") || before.endsWith(","))) continue;
          if (/^=(?![=>])/.test(after)
            && /^[a-z_]/.test(name) && before !== ""
            && !/[=(:,;{[]$/.test(before)) continue;
        }
        if (elm) {
          // 记录字段标签 { count : Int } / { count = 1 } 与
          // 记录更新 { model | count = 2 } 的字段名不计；
          // 成员 model.count 与模块成员 Html.text 已由通用
          // 点访问排除，限定段 Html 与类型名照计，管道
          // |> helper 计调用（见 call 口径）。
          if (/^:(?!:)/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
          if (/^=(?![=>])/.test(after) && /^[a-z_]/.test(name)
            && (before.endsWith("{") || before.endsWith(",")
              || before.endsWith("|"))) continue;
        }
        if (fsharp) {
          // 记录字段标签 { Count = 1 } / { Count: int }
          // 与可选参数标签 ?count 不计；类型变量 'T 的
          // T 不计；成员 w.Render() 与模块成员
          // Widget.create 已由通用点访问排除，限定段与
          // 大写类型名照计，this.Render() 计方法引用，
          // 属性 [<...>] 已在剥离阶段整段去掉。
          if (before.endsWith("'") || before.endsWith("?")) continue;
          if ((/^=(?![=>])/.test(after) || /^:(?!:)/.test(after))
            && (before.endsWith("{") || before.endsWith(";")
              || /\bwith$/.test(before))) continue;
        }
        if (solidity) {
          // 命名实参/结构体初始化标签 { amount: 1 } 的
          // amount（前跟 { 或 ,）不计；成员 w.render() 与
          // 库成员 Lib.assist() 已由通用点访问排除，限定
          // 段 Lib 与类型名照计，this.render()/super.render()
          // 计方法引用（通用口径）。
          if (/^:(?!:)/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
        }
        if (move) {
          // 结构体字面量/模式字段标签 { amount: 1 } 的
          // amount（前跟 { 或 ,）不计；命名地址 @vault 与
          // 属性 #[name] 内名不计；成员 w.amount 已由
          // 通用点访问排除，限定段 helper::assist() 的
          // helper 与 assist、类型名照计。
          if (before.endsWith("@")) continue;
          if (before.lastIndexOf("#[") > before.lastIndexOf("]")) continue;
          if (/^:(?!:)/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
        }
        if (cairo || noir || fe) {
          // 属性 #[name] 内名、结构体字面量/模式字段
          // 标签 { amount: 1 } 的 amount（前跟 { 或 ,）
          // 不计；成员 w.amount 已由通用点访问排除，
          // self.render() 计方法引用，限定段
          // helper::assist() 的 helper 与 assist、类型名
          // 照计，宏 name!(...) 计调用（见 call 口径）。
          if (before.lastIndexOf("#[") > before.lastIndexOf("]")) continue;
          if (/^:(?!:)/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
        }
        if (sv) {
          // 基于字面量尾段（8'hFF 的 hFF、1'b0 的 b0）、
          // 属性 (* keep *) 内名不计；模块例化与宏调用
          // 计调用（见 call 口径），pkg::name 两段照计，
          // 命名端口 .clk(...) 已由通用点访问排除。
          if (/[\d']$/.test(before)) continue;
          if (before.lastIndexOf("(*") > before.lastIndexOf("*)")) continue;
        }
        if (ada) {
          // 属性名（Integer'Image 的 Image）、命名关联名
          // （Value => ... 的 Value）、基于字面量尾段
          // （16#FF# 的 FF）不计；选中名 Pkg.Name 各段
          // 照计（通用点访问口径已放行），裸过程调用
          // Helper; 计调用（见 call 口径）。
          if (before.endsWith("'")) continue;
          if (after.startsWith("=>")) continue;
          if (/[\d#]$/.test(before)) continue;
        }
        if (vhdl) {
          // 属性名（clk'event 的 event）、命名关联名
          // （clk => ... 的 clk）、基于字面量尾段
          // （16#FF# 的 FF）不计；选中名 lib.pkg.name
          // 各段照计（通用点访问口径已放行），例化
          // label : entity work.counter 计调用（见
          // call 口径）。
          if (before.endsWith("'")) continue;
          if (after.startsWith("=>")) continue;
          if (/[\d#]$/.test(before)) continue;
        }
        if (fortran) {
          // 组件/成员 p%x、p%render() 成员名不计；命名
          // 实参 name=... 的 name（前跟 ( 或 ,）不计；
          // 数值字面量尾段（1.0d0 的 d0、1e5 的 e5）不计；
          // call helper 裸调用计调用（见 call 口径）。
          if (before.endsWith("%")) continue;
          if (/^=(?!=)/.test(after)
            && (before.endsWith("(") || before.endsWith(","))) continue;
          if (/\d$/.test(before)) continue;
        }
        if (huff || yul) {
          // 标签定义 name: 与十六进制字面量尾段（0xabc 的
          // xabc）不计；宏调用 NAME(...)、常量 [NAME]、
          // __FUNC_SIG(name) 参数名照计，操作码/内建名已
          // 由 HUFF_KEYWORDS/YUL_KEYWORDS 排除。
          if (/^:(?!:)/.test(after) && before === "") continue;
          if (/\d$/.test(before)) continue;
        }
        if (pascal) {
          // 命名实参式记录字段/属性标签不计的口径同
          // 通用点访问（成员 w.Render() 不计，限定段
          // Unit.Helper 的 Unit 照计，Self.Render() 计
          // 方法引用）；数值字面量尾段（$FF 的 FF、
          // 1e5 的 e5）与字符码 #65 不计。
          if (/[\d$#]$/.test(before)) continue;
        }
        if (wat) {
          // 只认 $名引用（裸词是指令/类型名）；块
          // 标签 $label 未登记定义不在 watched 内。
          if (line[m.index] !== "$") continue;
        }
        if (asm) {
          // 十六进制字面量尾段（0xFF 的 xFF、$FF 的
          // FF）不计；$name 立即数、name(%rip)、
          // [name]、dd name 照计，局部标签 .loop
          // 已由通用点访问排除。
          if (/\d$/.test(before)) continue;
          if (line[m.index] === "$" && /^[0-9A-Fa-f]+$/.test(name)
            && /\d/.test(name)) continue;
          if (/^:(?!:)/.test(after) && before === "") continue;
        }
        if (vlang) {
          // 属性 @[Name] 名、结构体初始化字段标签
          // { name: value } 的 name、枚举简写 .red 与
          // 成员 w.render() 已由通用点访问排除；限定段
          // mod.helper() 的 mod 计，参数/字段声明名已由
          // defLineNames 跳过。
          if (before.endsWith("@") || before.endsWith("@[")) continue;
          if (/^:(?!:)/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
        }
        if (openscad) {
          // 命名实参/let·for 绑定标签 name = value
          // 的 name（前跟 ( 或 ,）不计；$ 特殊变量
          // 不在 watched 内，模块例化与函数调用计
          // 调用（见 call 口径），变量用法计引用。
          if (/^=(?!=)/.test(after)
            && (before.endsWith("(") || before.endsWith(","))) continue;
        }
        if (cadence) {
          // 命名实参/字典键标签 name: value（前跟
          // ( 或 , 或 {）不计；成员 obj.f() 已由
          // 通用点访问排除，函数调用计调用（见
          // call 口径），类型名用法计引用。
          if (/^:/.test(after)
            && (before.endsWith("(") || before.endsWith(",")
              || before.endsWith("{"))) continue;
        }
        if (sway) {
          // 结构体初始化字段标签 name: value（前跟
          // { 或 ,）不计，值照计；成员 obj.f() 已由
          // 通用点访问排除（storage.counter 的
          // counter 照计），路径段 mod::name() 的
          // mod 计、name 计调用（见 call 口径），
          // 类型名用法计引用。属性行
          // #[storage(read, write)] 名字不计。
          if (/^\s*#\[/.test(line)) continue;
          if (/^:(?!:)/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
        }
        if (clarity) {
          // tuple 键标签 {key: value} 不计，值照计；
          // 函数调用 (name args) 与 contract-call?
          // 的目标函数名计调用（见 call 口径），
          // .contract 合约名由通用点访问排除。
          if (/^:/.test(after)
            && (before.endsWith("{") || before.endsWith(","))) continue;
        }
        let enclosing: string | null = null;
        for (const d of sortedDefs) {
          if (d.line <= lineNo) enclosing = d.name;
          else break;
        }
        // Rust 宏调用 name!()/![]/!{} 与 turbofish name::<T>() 也算调用；
        // 路径限定 util::helper() 计引用（点方法 s.method() 仍不计）。
        // Haskell 应用无括号：表达式位置（行首/运算符/括号/
        // then·else·do 等之后）且后跟实参才算调用，作实参
        // 传入（map helper xs）不算；中缀 `helper` 算调用。
        const haskellCall = haskell && (
          (before.endsWith("`") && after.startsWith("`"))
          || ((before === ""
            || (/[=([{,;$+\-*\/%<>!&|:]$/.test(before) && !before.endsWith("::"))
            || /\b(?:then|else|do|let|in|of|if|return)$/.test(before))
            && (/^[A-Za-z_(\[\d"']/.test(after) || after.startsWith("$"))
            && !/^(?:then|else|of|in|where|do|let)\b/.test(after))
        );
        const clojureCall = clojure && before.endsWith("(") && !after.startsWith("/");
        const racketCall = (racket || scheme || commonLisp || emacsLisp) && before.endsWith("(");
        const fennelCall = fennel && before.endsWith("(") && !/^[.:]/.test(after);
        const janetCall = janet && before.endsWith("(") && !after.startsWith("/");
        const hyCall = hy && before.endsWith("(") && !after.startsWith(".");
        const clarityCall = clarity && (before.endsWith("(")
          || /contract-call\?\s+\S+$/.test(before));
        // PureScript 应用无括号同 Haskell 口径，另管道
        // x # helper 与中缀 `helper` 算调用。
        const purescriptCall = purescript && (
          (before.endsWith("`") && after.startsWith("`"))
          || before.endsWith("#")
          || ((before === ""
            || (/[=([{,;$+\-*\/%<>!&|]$/.test(before) && !before.endsWith("::"))
            || /\b(?:then|else|do|let|in|of|if|ado)$/.test(before))
            && (/^[A-Za-z_(\[\d"']/.test(after) || after.startsWith("$"))
            && !/^(?:then|else|of|in|where|do|let)\b/.test(after))
        );
        // OCaml 应用无括号同 Haskell 口径，另管道 |> helper
        // 与标签实参 helper ~size:1 计调用。
        const ocamlCall = ocaml && (
          before.endsWith("|>")
          || ((before === ""
            || (/[=([{,;:+\-*\/%<>!&|]$/.test(before) && !before.endsWith("::"))
            || /\b(?:then|else|begin|in|do|match|with|when|try)$/.test(before))
            && (/^[A-Za-z_(\[\d"~?]/.test(after))
            && !/^(?:then|else|in|with|do|done|end)\b/.test(after))
        );
        const perlCall = perl && (
          (before.endsWith("&") && !before.endsWith("\\&"))
          || ((before === "" || /[;{}=(,]$/.test(before)
            || /\b(?:return|print|say|die|warn)$/.test(before))
            && (/^[$@%\\0-9]/.test(after)
              || /^['"]/.test(rawLines[idx]!.slice(m.index + m[0].length).trimStart())))
        );
        // Groovy 命令式调用 helper arg / helper 'x'（语句
        // 位置、无括号）计调用；类型声明 Widget widget 与
        // 赋值/比较不算（小写名 + 后跟实参形状才认）。
        const groovyCall = groovy && /^[a-z_$]/.test(name)
          && (before === "" || /[;{]$/.test(before))
          && (/^[A-Za-z_$(\[\d]/.test(after)
            || /^['"]/.test(rawLines[idx]!.slice(m.index + m[0].length).trimStart()))
          && !/^(?:instanceof|in|as)\b/.test(after);
        // Nim 命令式调用 helper arg（语句位置、无括号）
        // 计调用；后跟运算符/关键字（and/or/div/mod/in/
        // is/of 等）是表达式不是命令实参，不算。
        const nimCall = nim
          && (before === "" || /[=(:,;]$/.test(before)
            || /\b(?:return|discard|yield|raise|echo)$/.test(before))
          && (/^[A-Za-z_(\[\d]/.test(after)
            || /^['"]/.test(rawLines[idx]!.slice(m.index + m[0].length).trimStart()))
          && !/^(?:and|or|div|mod|in|is|isnot|of|as|shl|shr|xor)\b/.test(after);
        // Crystal 命令式调用 helper arg / helper @x /
        // helper :sym（语句位置、无括号）与谓词/ bang
        // 后缀 ready?/save! 计调用；后跟运算符/关键字
        // （and/or/is_a?/as/then/do 等）是表达式不算。
        const crystalCall = crystal && (
          (/^[?!](?![=~])/.test(after) && /^[a-z_]/.test(name))
          || ((before === "" || /[=(:,;]$/.test(before)
            || /\b(?:return|raise|yield|then|else|do)$/.test(before))
            && (/^[A-Za-z_@$\[(\d]/.test(after)
              || /^['":]/.test(rawLines[idx]!.slice(m.index + m[0].length).trimStart()))
            && !/^(?:and|or|is_a\?|as\??|then|do|end|else|elsif|when|in|of)\b/.test(after))
        );
        // Elm 应用无括号同 Haskell 口径，另管道
        // x |> helper 与 helper <| x 算调用。
        const elmCall = elm && !elmAnnotationLines.has(lineNo) && (
          before.endsWith("|>") || after.startsWith("<|")
          || ((before === ""
            || (/[=([{,;$+\-*\/%<>!&|]$/.test(before) && !before.endsWith("::"))
            || /\b(?:then|else|let|in|of|if)$/.test(before))
            && (/^[A-Za-z_([\d"']/.test(after))
            && !/^(?:then|else|of|in|let)\b/.test(after))
        );
        // F# 应用无括号同 Elm 口径，另管道 x |> helper
        // 与 helper <| x 算调用；作实参传入不算。
        const fsharpCall = fsharp && (
          before.endsWith("|>") || after.startsWith("<|")
          || ((before === ""
            || (/[=([{,;$+\-*\/%<>!&|]$/.test(before) && !before.endsWith("::"))
            || /\b(?:then|else|do|let|in|match|with|if|elif|return|yield|raise|new|use|while|for)$/.test(before))
            && (/^[A-Za-z_([\d]/.test(after)
              || /^['"]/.test(rawLines[idx]!.slice(m.index + m[0].length).trimStart()))
            && !/^(?:then|else|with|and|or|do|done|end|in|of|as)\b/.test(after))
        );
        const pascalCall = pascal
          && (!pascalKinds.has(name)
            || pascalKinds.get(name)!.has("function")
            || pascalKinds.get(name)!.has("method"))
          && (before === "" || /[;:=([\]]$/.test(before)
            || /\b(?:begin|then|else|do|and|or|not|to|downto|inherited)$/i.test(before))
          && /^(?:;|\)|,|\bthen\b|\bdo\b|\bend\b|$)/i.test(after);
        const watCall = wat && /\b(?:call|return_call)$/.test(before);
        const cudaCall = cuda && (/^<<</.test(after)
          || /^<[^;{}()]*>\s*<<</.test(after));
        const asmCall = asm
          && (/\b(?:call|bl|blr|jmp|je|jne|jz|jnz|ja|jb|jae|jbe|jg|jl|jge|jle|jo|jno|js|jns|loop|cbz|cbnz|tbz|tbnz|b)\s*\*?$/i
            .test(before)
            || (before === "" && !!asmKinds.get(name)?.has("function")));
        const call = cudaCall || watCall || asmCall || pascalCall || fsharpCall || elmCall || clojureCall || clarityCall || racketCall || fennelCall || janetCall || hyCall || perlCall || shellCall || psCall || groovyCall || nimCall || crystalCall
          || (!clojure && !clarity && !racket && !scheme && !commonLisp && !emacsLisp && !fennel && !janet && !hy && !wat && after.startsWith("(")
            && !(asm && /^\(\s*%/.test(after)))
          || haskellCall || ocamlCall || purescriptCall
          || (lua && after.startsWith("{"))
          || (rlang && (before.endsWith("%>%") || before.endsWith("|>")))
          || (gleam && before.endsWith("|>"))
          || (rescript && before.endsWith("->"))
          || (julia && (before.endsWith("|>") || before.endsWith("@") || after.startsWith(".(")))
          || (elixir && before.endsWith("&") && /^\/\d/.test(after))
          || (erlang && /\bfun$/.test(before) && /^\/\d/.test(after))
          || (rust && (/^!(?:\(|\[|\{)/.test(after) || /^::\s*<.*>\s*\(/.test(after)))
          || (dlang && /^!\s*(?:\([^)]*\)|[A-Za-z_]\w*)\s*\(/.test(after))
          || (vlang && /^\[[^\]]*\]\s*\(/.test(after))
          || (cairo && /^!(?:\(|\[|\{)/.test(after))
          || (vhdl && /^\s*[A-Za-z_]\w*\s*:\s*(?:entity\s+)?(?:[A-Za-z_]\w*\s*\.\s*)*$/i
            .test(line.slice(0, m.index))
            && (/^\s*(?:\([^\)]*\)\s*)?(?:(?:generic|port)\s+map\b|;)/i
              .test(after)
              || (/^\s*(?:\([^\)]*\)\s*)?$/.test(after)
                && /^(?:(?:generic|port)\s+map\b|;)/i
                  .test((lines[idx + 1] ?? "").trim()))))
          || (ada && (before === "" || before.endsWith(";"))
            && after.startsWith(";"))
          || (fortran && /\bcall$/i.test(before))
          || (cobol && /\b(?:perform|thru|through|call|cancel)$/i.test(before)
            || cobol && /\bgo\s+to$/i.test(before))
          || (sv && (before === "" || /[;{}]$/.test(before)
            || /\b(?:begin|end|generate|else)$/.test(before))
            && (/^#\s*\(/.test(after)
              || /^[A-Za-z_]\w*\s*(?:\[[^\]]*\]\s*)?\(/.test(after)));
        refs.push({ name, file, line: lineNo, call, enclosing });
        if (refs.length >= MAX_REFS_PER_FILE) break;
      }
    });
  }
  return { file, hash, defs, imports, refs };
}

export interface CodeGraphState {
  version: 1;
  files: FileSymbols[];
  pathAliases?: PathAliases;
}

export class CodeGraph {
  private files = new Map<string, FileSymbols>();
  private revisions = new Map<string, number>();
  private readonly pathAliases: PathAliases | undefined;

  constructor(opts?: CodeGraphOptions) {
    this.pathAliases = opts?.pathAliases ? validatePathAliases(opts.pathAliases) : undefined;
  }

  /** 增量更新单文件：内容哈希不变不重解析、不涨修订。 */
  upsertFile(file: string, source: string): { changed: boolean; revision: number } {
    file = normalizeCodeGraphFile(file);
    checkFile(file);
    const hash = createHash("sha256").update(source).digest("hex");
    const existing = this.files.get(file);
    if (existing && existing.hash === hash) {
      return { changed: false, revision: this.revisions.get(file) ?? 1 };
    }
    if (!existing && this.files.size >= MAX_FILES) {
      throw new CodeGraphError(`索引文件数超过上限 ${MAX_FILES}`);
    }
    this.files.set(file, parseFileSymbols(file, source, { pathAliases: this.pathAliases }));
    const revision = (this.revisions.get(file) ?? 0) + 1;
    this.revisions.set(file, revision);
    return { changed: true, revision };
  }

  removeFile(file: string): boolean {
    file = normalizeCodeGraphFile(file);
    this.revisions.delete(file);
    return this.files.delete(file);
  }

  /** 整仓快照同步：快照外文件删除，返回增/改/删计数。 */
  syncFiles(snapshot: Record<string, string>): { added: number; changed: number; removed: number; unchanged: number } {
    let added = 0, changed = 0, removed = 0, unchanged = 0;
    const normalized: Record<string, string> = {};
    for (const [k, v] of Object.entries(snapshot)) normalized[normalizeCodeGraphFile(k)] = v;
    snapshot = normalized;
    for (const file of [...this.files.keys()]) {
      if (!(file in snapshot)) { this.removeFile(file); removed++; }
    }
    for (const [file, source] of Object.entries(snapshot)) {
      const existed = this.files.has(file);
      const r = this.upsertFile(file, source);
      if (!r.changed) unchanged++;
      else if (existed) changed++;
      else added++;
    }
    return { added, changed, removed, unchanged };
  }

  stats(): { files: number; defs: number; refs: number; imports: number } {
    let defs = 0, refs = 0, imports = 0;
    for (const f of this.files.values()) {
      defs += f.defs.length; refs += f.refs.length; imports += f.imports.length;
    }
    return { files: this.files.size, defs, refs, imports };
  }

  definitionsOf(name: string): SymbolDef[] {
    const out: SymbolDef[] = [];
    for (const f of this.files.values()) {
      for (const d of f.defs) if (d.name === name) out.push(d);
    }
    return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  /** 引用（含别名导入映射回原名）；不含定义行本身。 */
  referencesOf(name: string): SymbolRef[] {
    const out: SymbolRef[] = [];
    for (const f of this.files.values()) {
      const aliasLocals = new Set(
        f.imports.flatMap((i) => i.names.filter((n) => n.imported === name).map((n) => n.local)),
      );
      for (const r of f.refs) {
        if (r.name === name || aliasLocals.has(r.name)) out.push(r);
      }
    }
    return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  /** 谁调用 name：调用点 + 近似归属定义（enclosing 明示近似）。 */
  callersOf(name: string): { file: string; line: number; enclosing: string | null; approximate: true }[] {
    return this.referencesOf(name)
      .filter((r) => r.call)
      .map((r) => ({ file: r.file, line: r.line, enclosing: r.enclosing, approximate: true as const }));
  }

  /** 某定义（file 内 name）调用了谁：归属近似同 callersOf。 */
  calleesOf(file: string, name: string): string[] {
    file = normalizeCodeGraphFile(file);
    const f = this.files.get(file);
    if (!f) throw new CodeGraphError(`文件不在索引中：${file}`);
    const out = new Set<string>();
    for (const r of f.refs) {
      if (r.call && r.enclosing === name && r.name !== name) out.add(r.name);
    }
    return [...out].sort();
  }

  private resolveInIndex(edge: ImportEdge): string | null {
    if (edge.external) return null;
    const bases = edge.aliasCandidates?.length ? edge.aliasCandidates
      : edge.resolvedFile ? [edge.resolvedFile] : [];
    for (const base of bases) {
      const candidates = [
        base,
        ...TS_EXTS.map((e) => base + e),
        base + ".py",
        ...TS_EXTS.map((e) => `${base}/index${e}`),
        `${base}/__init__.py`,
      ];
      for (const c of candidates) if (this.files.has(c)) return c;
    }
    return null;
  }

  importsOf(file: string): (ImportEdge & { inIndex: string | null })[] {
    file = normalizeCodeGraphFile(file);
    const f = this.files.get(file);
    if (!f) throw new CodeGraphError(`文件不在索引中：${file}`);
    return f.imports.map((i) => ({ ...i, inIndex: this.resolveInIndex(i) }));
  }

  importersOf(file: string): { file: string; line: number; specifier: string; dynamic: boolean }[] {
    file = normalizeCodeGraphFile(file);
    const out: { file: string; line: number; specifier: string; dynamic: boolean }[] = [];
    for (const f of this.files.values()) {
      for (const i of f.imports) {
        if (this.resolveInIndex(i) === file) {
          out.push({ file: f.file, line: i.line, specifier: i.specifier, dynamic: !!i.dynamic });
        }
      }
    }
    return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  /** 相对导入但索引内找不到目标（明示，不猜）。 */
  unresolvedImports(): { file: string; line: number; specifier: string; dynamic: boolean }[] {
    const out: { file: string; line: number; specifier: string; dynamic: boolean }[] = [];
    for (const f of this.files.values()) {
      for (const i of f.imports) {
        if (!i.external && !this.resolveInIndex(i)) {
          out.push({ file: f.file, line: i.line, specifier: i.specifier, dynamic: !!i.dynamic });
        }
      }
    }
    return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  exportSummary(): string {
    const s = this.stats();
    const lines = [
      "# 代码图谱摘要",
      "",
      `文件 ${s.files}、定义 ${s.defs}、引用 ${s.refs}、导入 ${s.imports}。`,
      "",
      "## 文件",
    ];
    for (const f of [...this.files.values()].sort((a, b) => a.file.localeCompare(b.file))) {
      const exported = f.defs.filter((d) => d.exported).map((d) => d.name);
      lines.push(`- ${f.file}：定义 ${f.defs.length}（导出 ${exported.length ? exported.join(", ") : "无"}）、导入 ${f.imports.length}`);
    }
    const unresolved = this.unresolvedImports();
    lines.push("", "## 未解析的相对导入", "");
    if (!unresolved.length) lines.push("无");
    for (const u of unresolved) lines.push(`- ${u.file}:${u.line} → ${u.specifier}`);
    return lines.join("\n") + "\n";
  }

  toState(): CodeGraphState {
    return {
      version: 1,
      files: [...this.files.values()].sort((a, b) => a.file.localeCompare(b.file)),
      ...(this.pathAliases ? { pathAliases: this.pathAliases } : {}),
    };
  }

  static fromState(state: CodeGraphState): CodeGraph {
    if (!state || state.version !== 1 || !Array.isArray(state.files)) {
      throw new CodeGraphError("代码图谱状态版本不认识，拒绝载入");
    }
    const graph = new CodeGraph({ pathAliases: state.pathAliases });
    const seen = new Set<string>();
    for (const f of state.files) {
      f.file = normalizeCodeGraphFile(f.file);
      checkFile(f.file);
      if (seen.has(f.file)) throw new CodeGraphError(`状态里文件重复：${f.file}`);
      seen.add(f.file);
      if (!/^[0-9a-f]{64}$/.test(f.hash)) throw new CodeGraphError(`状态哈希不合法：${f.file}`);
      if (!Array.isArray(f.defs) || !Array.isArray(f.imports) || !Array.isArray(f.refs)) {
        throw new CodeGraphError(`状态结构不完整：${f.file}`);
      }
      graph.files.set(f.file, f);
      graph.revisions.set(f.file, 1);
    }
    return graph;
  }
}
