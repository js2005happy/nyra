# 代码图谱 / 符号检索

本地零依赖符号索引（`src/codeGraph.ts`，第 144 批）。repoMap 只抽
签名拼文本，LSP 查询依赖外部语言服务器；本模块补定义、引用、调用、
导入关系的本地图谱与增量更新。

## 能力

- `parseFileSymbols(file, source, opts?)`：单文件解析定义（函数/类/接口/
  类型/枚举/const/方法，含导出标记与行号）、导入边（命名/默认/
  命名空间/再导出、别名、相对路径候选解析、外部标记）、引用与调用点。
  注释与字符串先剥离，导入行与定义行不计引用，属性访问不冒充顶层引用。
- 动态边（第 158 批）：`import("...")`/`require("...")` 字面量登记为
  `dynamic: true` 导入边，解构/赋值本地名可查引用；注释/字符串里的
  `import(`、成员调用 `obj.import()`、模板插值 `import(\`./x/${"${y}"}.ts\`)`
  不登记（非字面量不猜）。
- paths 别名（第 158 批）：`CodeGraph({ pathAliases })` 按 tsconfig
  paths 口径解析（精确优先、通配最长前缀、多目标候选逐个试）；
  `parseTsconfigPaths(text)` 容忍注释/尾逗号、baseUrl 前缀并入，
  坏 JSON 明示拒绝；带 extends 时明示拒绝须走链解析。
- extends 链（第 159 批）：`parseTsconfigPathsWithExtends(text,
  resolveExtends)` 沿相对 extends 继承（口径同 TS：paths/baseUrl
  各取链上最近定义、子 paths 整表替换、数组后者优先、相对路径按
  声明文件目录解析；成环/超 10 层/解析不到明示拒绝）。
  `nyra inspect code` 自动读根目录 tsconfig.json 并沿根内相对
  extends 解析（拒软链与逃逸、可省 .json 后缀），明示别名条数与
  未解析导入。
- 包名 extends（第 160 批）：相对与包名 extends 都交解析器定位，
  绝对路径/反斜杠/包名含 `..` 段明示拒绝；`inspect code` 包名
  沿声明目录向上逐级 `node_modules` 查找（不越根、裸包名认
  `tsconfig.json`、子路径可省 .json、路径中间段软链拒绝不跟随），
  缺包明示解析不到。
- project references（第 161 批）：`parseTsconfigPathsWithReferences`
  沿 references 递归合并各子项目 paths（本项目优先、声明序、
  嵌套紧随父、菱形只收一次；同 pattern 先到者赢不覆盖——统一
  索引只有一个别名表，冲突不猜；成环/超 10 层/项目超 50/
  坏形状/解析不到明示拒绝；子项目自身仍沿 extends 链）。
  `inspect code` 的 references path 可指子项目目录（认其
  tsconfig.json）或配置 文件本身，限根内、拒软链、缺失明示。
- `CodeGraph`：`upsertFile` 内容哈希增量（不变不重解析、不涨修订）、
  `syncFiles` 整仓快照同步（快照外删除）、`removeFile`。
- 查询：`definitionsOf`、`referencesOf`（别名导入映射回原名）、
  `callersOf`（谁调用谁）、`calleesOf`（某定义调用谁）、
  `importsOf` / `importersOf`、`unresolvedImports`（相对导入索引内
  找不到目标时明示，不猜）、`exportSummary` Markdown 摘要。
- Go（第 341 批，跨语言第一步）：`.go` 定义解析函数/接收者方法/
  结构体（class）/接口/类型别名/单条 const·var，导出标记认首字母
  大写，泛型类型参数跳过；导入认单条与 `import ( ... )` 分组块
  （别名覆盖本地名、`.`/`_` 不登记本地名、路径末段 `vN` 时包名取
  前一段）。无 go.mod 模块名，包路径不猜本地目录：导入边
  `external: true`、`resolvedFile: null`，本地包同样如此。注释/
  字符串/跨行原始字符串先剥离不误报；`inspect code` 收 `.go`。
- Rust（第 342 批，跨语言第二步）：`.rs` 定义解析函数/方法（缩进
  fn）/结构体与 union（class）/枚举/trait（interface）/类型别名/
  const·static/宏（function），导出标记认裸 `pub`（`pub(crate)` 等
  受限可见不算），原始标识符 `r#match` 按裸名登记；`use` 导入认
  分组/嵌套花括号/`self`/`*`/`as` 别名/`as _`、跨行，`pub use`
  为再导出。无 Cargo/mod 树不猜本地文件：`crate`/`self`/`super`
  与外部 crate 同样 `external: true`、`resolvedFile: null`。注释
  （含嵌套块注释）/字符串/原始字符串/字节字符串/char 字面量/
  生命周期先剥离不误报；路径限定调用 `util::helper()`、宏调用
  `shout!()`、turbofish `generic::<u32>()` 计调用，点方法
  `w.render()` 不计；`inspect code` 收 `.rs`。
- Java（第 343 批，跨语言第三步）：`.java` 定义解析类/接口/枚举/
  record/@interface（interface）/构造器/方法/static final 字段
  （const），导出标记认 `public`，注解行方法认、泛型返回与
  throws 认；`import`/`import static`/通配导入登记（通配不登记
  本地名）。无源码根不猜本地文件：导入边 `external: true`、
  `resolvedFile: null`。注释/字符串/文本块/char 字面量先剥离
  不误报，裸关键字不计引用；`this`/`super` 方法调用计引用，
  点方法 `w.render()`、`Util.helper()` 成员名不计；裸调用不
  冒充定义；`inspect code` 收 `.java`。
- Kotlin（第 344 批，跨语言第四步）：`.kt` 定义解析类/接口/枚举/
  object/typealias/函数/方法（缩进 fun）/顶层 val·var 与
  const val（const），导出标记认默认可见（`private`/`protected`/
  `internal` 不算），扩展函数、密封/数据类、`fun interface`、
  注解行方法认，反引号标识符按裸名登记；`import`/`as` 别名/
  通配导入登记（通配不登记本地名）。无源码根不猜本地文件：
  导入边 `external: true`、`resolvedFile: null`。注释（含嵌套
  块注释）/字符串/原始字符串/char 字面量先剥离不误报，裸关键
  字不计引用；`this`/`super` 方法调用计引用，点方法
  `w.render()` 成员名不计，局部 val/var 不登记；`inspect code`
  收 `.kt`。
- C#（第 345 批，跨语言第五步）：`.cs` 定义解析类/接口/枚举/
  struct/record/delegate（type）/方法/构造器/const 字段，导出
  标记认 `public`，扩展方法、泛型、异步、特性行方法认，逐字
  标识符 `@class` 按裸名登记；`using`/`global using`/`using
  static`/别名导入登记（普通与 static using 不登记本地名、别名
  才登记，局部 `using var` 不算导入）。无项目引用不猜本地
  文件：导入边 `external: true`、`resolvedFile: null`。注释/
  字符串/逐字字符串/插值字符串/原始字符串/char 字面量先剥离
  不误报，裸关键字不计引用；`this`/`base` 方法调用计引用，
  点方法 `w.Render()` 成员名不计；裸调用不冒充定义；
  `inspect code` 收 `.cs`。
- PHP（第 346 批，跨语言第六步）：`.php` 定义解析类/接口/
  trait（class）/枚举/函数/方法（缩进 function）/const，
  顶层定义默认导出，方法与类 const 无修饰默认 public、
  `private`/`protected` 不算导出，属性行方法认，匿名类/闭包/
  箭头函数不冒充定义；`use`/分组 `use`/`use function`/
  `use const`/类内 trait use 登记，字面量 `require`/`include`
  只登记路径（`__DIR__` 相对与 `./`/`../` 相对才解析候选）。
  无 Composer autoload 映射不猜本地文件：use 边
  `external: true`、`resolvedFile: null`。heredoc/nowdoc/
  `#` 注释/字符串/混排 HTML 先剥离不误报，裸关键字不计
  引用；`$this->`/`self::`/`static::`/`parent::` 调用计引用，
  `$w->render()`、`Util::helper()` 成员名与变量 `$helper`
  不计；`inspect code` 收 `.php`。
- Ruby（第 347 批，跨语言第七步）：`.rb` 定义解析类/模块
  （class）/def（缩进按方法、顶层按函数）/单例方法
  `def self.x`/常量赋值/`attr_accessor·reader·writer` 符号
  （方法），默认可见即导出、`private def` 不算，方法名
  `?`/`!`/`=` 后缀按裸名登记，`class << self` 内 def 认、
  `define_method`/`alias` 不冒充定义；`require` 只登记路径，
  `require_relative` 相对本文件解析候选（省 `.rb` 后缀补上），
  `autoload :Name, "path"` 登记常量名。无 $LOAD_PATH/gem
  解析不猜本地文件：require 边 `external: true`、
  `resolvedFile: null`。heredoc/`%w` 等百分字面量/`=begin`
  块注释/`__END__` 后 DATA/`#` 注释/字符串/符号先剥离
  不误报，裸关键字不计引用；`self.` 方法调用计引用，
  `w.render()` 成员名、符号、哈希标签、实例变量不计；
  `inspect code` 收 `.rb`。
- Swift（第 348 批，跨语言第八步）：`.swift` 定义解析类/结构体/
  actor（class）/协议（interface）/枚举/typealias/func（缩进
  按方法）/init·deinit·subscript（方法）/顶层 let·var 与
  static·class 存储属性（const），导出标记认 `public`/`open`
  （internal 默认不算），属性行方法、extension 内方法、泛型
  func 认，反引号标识符按裸名登记，枚举 case/运算符函数/
  闭包不冒充定义；`import`/`@testable import`/`@_exported
  import`（再导出）/限定导入登记。无模块映射不猜本地文件：
  导入边 `external: true`、`resolvedFile: null`。嵌套块注释/
  多行与原始字符串先剥离不误报，裸关键字不计引用；
  `self`/`Self`/`super` 方法调用计引用，点方法 `w.render()`
  成员名、参数标签、属性名不计；`inspect code` 收 `.swift`。
- Scala（第 350 批，跨语言第九步）：`.scala` 定义解析类/
  trait（interface）/object/枚举/type/def（缩进按方法）/
  given 命名实例/顶层与 final 的 val·var（const），默认可见
  即导出、private/protected（含作用域限定）不算，extension
  同行 def、反引号标识符认，枚举 case/运算符 def/模式 val
  不冒充定义；`import` 花括号/别名（`=>` 与 `as`）/通配/
  given 与 `export`（再导出）登记，通配与改名隐藏不登记
  本地名。无构建工具包映射不猜本地文件：导入边
  `external: true`、`resolvedFile: null`。嵌套块注释/三引号
  与插值字符串/符号字面量先剥离不误报，裸关键字不计引用；
  `this`/`super` 方法调用计引用，点方法 `w.render()` 成员名、
  命名参数标签、注解名不计；`inspect code` 收 `.scala`。
- Dart（第 355 批，跨语言第十步）：`.dart` 定义解析类/mixin/
  extension（class）/枚举/typedef/函数（顶层）/方法（缩进，
  含构造器/getter·setter）/顶层 const·final 与 static const
  （const），导出认非下划线开头（下划线为库私有），注解行
  方法认，枚举值/字段/运算符/闭包不冒充定义，裸调用不冒充；
  `import`/`export`（再导出）/`part` 登记，相对 URI 按本文件
  目录解析候选，`dart:`/`package:` 无 pubspec 包映射不猜本地
  文件（external、resolvedFile 为 null），`as` 前缀与 `show`
  名登记本地名、`hide` 不登记，`part of` 不登记导入边。嵌套
  块注释/原始与三引号字符串先剥离不误报，裸关键字不计引用；
  `this`/`super` 方法调用计引用，点方法 `w.render()` 与级联
  `w..render()` 成员名、命名参数标签、参数声明名、注解名不计；
  `inspect code` 收 `.dart`。
- Lua（第 357 批，跨语言第十一步）：`.lua` 定义解析全局
  function/表方法（`function T.m`、`function T:m`、
  `T.m = function`）认导出，`local function`/`local 名 =
  function` 不算导出，全大写赋值（含 `local <const>`）按
  const 计；表构造字段函数、匿名函数、元表类模拟不登记，
  裸调用不冒充定义；`require`/`dofile`/`loadfile` 字面量
  登记，赋值才登记本地名、裸 require 不登记。无
  package.path 解析不猜本地文件：导入边 `external: true`、
  `resolvedFile: null`。`--` 行注释、`--[==[ ]==]` 长注释、
  `[==[ ]==]` 长字符串先剥离不误报，裸关键字不计引用；
  `self:` 方法调用计引用，点/冒号成员 `w.render()`/
  `w:render()`、表构造键、goto 标签不计；
  `inspect code` 收 `.lua`。
- Elixir（第 359 批，跨语言第十二步）：`.ex` 定义解析
  defmodule（class）/defprotocol（interface）末段、def/defmacro/
  defguard/defdelegate 认导出，defp/defmacrop/defguardp 不算，
  函数名 `?`/`!` 后缀按裸名登记，守卫与 `do:` 单行形态认；
  `@type`/`@opaque` 认导出、`@typep` 不算，模块属性赋值按
  const 登记（不导出，已知属性不登记）；defimpl/结构体字段/
  匿名函数/运算符 def 不冒充定义。`alias`（分组/`as:`）/
  `import`（只登记 `only:` 名）/`require`/`use` 登记；无 Mix
  项目映射不猜本地文件：导入边 `external: true`、
  `resolvedFile: null`。`#` 注释/heredoc/sigil/原子/字符串
  先剥离不误报，裸关键字不计引用；模块末段、裸调用、捕获
  `&helper/1`、结构体 `%Widget{}` 计引用，远程/成员调用
  `Mod.helper()`/`w.render()` 成员名、关键字键、原子、
  `@spec` 行不计；`inspect code` 收 `.ex`。
- Erlang（第 360 批，跨语言第十三步）：`.erl` 定义解析
  `-module`（class）/顶格函数头（含 `when` 守卫，同名多子句
  只登记首个）/`-record`·`-type`·`-opaque`（type）/`-define`
  （const）/`-callback`，导出认 `-export` 清单（`export_all`
  全导出）、类型认 `-export_type`；匿名 fun、记录字段、`-spec`
  行不冒充定义，多行函数头未做。`-import`/`-behaviour` 登记，
  无 rebar3/OTP 应用映射不猜本地文件（external、resolvedFile
  为 null）；`-include` 相对路径按本文件目录解析候选，
  `-include_lib` 不猜。`%` 注释/字符串/字符/引号原子先剥离
  不误报，裸关键字不计引用；本地调用、`fun name/1` 引用、宏
  `?NAME`、记录 `#name{}` 计引用，裸原子、远程调用
  `mod:helper()` 成员名、`-spec` 行不计；`inspect code` 收 `.erl`。
- Haskell（第 362 批，跨语言第十四步）：`.hs` 定义解析
  module 末段（class）/data·newtype（class）/type（type，
  含 family）/class（interface，上下文 `=>` 后取类名，块内
  缩进签名按 method）/顶格方程（带参数 function、无参数
  const，同名多方程只登记首个，签名行本身不登记）；导出认
  module 导出清单（`Widget(..)` 含 class 方法），无清单全
  导出、无 module 头只导出 main；data 构造器/记录字段、
  instance 方法实现、运算符定义、where 局部绑定不冒充定义。
  `import` 清单/qualified/as/hiding 登记；无 Cabal/Stack
  包映射不猜本地文件（external、resolvedFile 为 null），
  qualified 只登记限定段、清单名不冒充裸名。`--` 行注释
  （`-->` 运算符不误剥）/`{- -}` 嵌套块注释（含 pragma）/
  字符串/字符先剥离不误报，prime 标识符按全名登记，裸关键
  字不计引用；应用调用按表达式位置启发式判定（作实参传入
  不算调用），限定成员名 `Map.lookup` 的 lookup、记录标签、
  签名首名不计、限定段计；`inspect code` 收 `.hs`。
- Clojure（第 364 批，跨语言第十五步）：`.clj` 定义解析
  ns 末段（class）/defrecord·deftype（class）/defprotocol·
  definterface（interface，块内缩进签名按 method）/defn·
  defmacro·definline·defmulti·deftest（function）/defmethod
  （method，同名多派发只登记首个）/def·defonce（const）；
  导出认默认公开（defn-、^:private 与 {:private true}
  不算），缩进 def、匿名 fn 不冒充定义。ns 的
  :require/:use/:import 与独立 require/use/import 登记
  （含前缀表、:as 别名、:refer 名、Java 类清单）；无
  deps.edn/Leiningen classpath 映射不猜本地文件
  （external、resolvedFile 为 null）。`;` 注释/字符串/
  正则字面量/字符字面量先剥离不误报，裸关键字不计引用；
  裸调用、命名空间限定段、`#'name` 计引用，限定成员名
  `bar/helper` 的 helper、关键字、引号符号不计；
  `inspect code` 收 `.clj`。
- OCaml（第 366 批，跨语言第十六步）：`.ml` 定义解析顶格
  module（class）/module type（interface）/class（class，
  缩进 method 按 method，private 不导出）/type（type，含
  `'a` 与 `('a, 'b)` 参数）/exception（type）/let·let rec·
  and（带参数 function、无参数 const，类型标注认）/external
  （function），默认导出（.mli 收窄未知不猜）；局部 let、
  模式/运算符 let、构造器/记录字段、module struct 内缩进
  定义不冒充定义。`open`/`open!`/`include`（再导出）/
  `module Alias = Mod.Path` 别名登记；无 dune/opam 库映射
  不猜本地文件（external、resolvedFile 为 null）。`(* *)`
  嵌套注释/`{id|...|id}` 引用字符串/字符字面量/`[@@...]`
  属性先剥离不误报，裸关键字不计引用；应用调用按表达式
  位置启发式判定、管道 `|> helper` 计调用，限定成员名
  `Helpers.helper` 的 helper、标签 `~name`/`?name`、多态
  变体 `` `Foo ``、记录键不计、限定段计；`inspect code`
  收 `.ml`。
- R（第 368 批，跨语言第十七步）：`.r`/`.R` 定义解析顶格
  赋值（`name <- function(...)` 按 function、其余顶格赋值按
  const，`=`/`<<-` 同认，RHS 为 R6Class/setRefClass/setClass
  按 class）/setClass·setRefClass·R6Class（class）/setGeneric
  （function）/setMethod（method），同名只登记首个，导出认
  非点开头（点开头为包内约定），缩进局部赋值、匿名函数、
  右赋值不冒充定义。`library`/`require`/`requireNamespace`/
  `loadNamespace` 登记包名，无包库路径解析不猜本地文件
  （external、resolvedFile 为 null）；`source("path.R")`
  字面量相对路径按本文件目录解析候选，绝对路径/URL 不猜。
  `#` 注释/字符串/原始字符串 `r"(...)"`/反引号名先剥离不
  误报，裸关键字不计引用；管道 `%>%`/`|>` 目标计调用，
  `pkg::helper` 成员名、`obj$field` 字段、`obj@slot` 槽位、
  命名参数标签、`%op%` 运算符名、for 循环变量不计、包名
  计；`inspect code` 收 `.r`/`.R`。
- Julia（第 370 批，跨语言第十八步）：`.jl` 定义解析
  module/baremodule（class）/struct·mutable struct（class）/
  abstract type（interface）/primitive type（type）/@enum
  （enum）/function·macro（function，限定 `Mod.name` 按
  method）/短式 `name(args) = ...`（function，限定按
  method）/const 与顶层赋值（const，RHS 为 function 或
  `->` 按 function），只在顶层或 module 内登记（块栈判定、
  缩进不限），struct 字段/@enum 值/函数体内局部不冒充
  定义，同名多方法只登记首个；导出认 export/public 清单，
  无清单默认导出，限定扩展不算。`using`/`import` 登记
  （多模块、相对模块 `.Helpers`、冒号清单与 `as` 别名），
  无 Project.toml/Manifest 包映射不猜本地文件（external、
  resolvedFile 为 null）；`include("path.jl")` 与
  `include(joinpath(@__DIR__, "path.jl"))` 字面量相对路径
  按本文件目录解析候选。`#` 注释/`#= =#` 嵌套块注释/
  字符串/三引号字符串/字符字面量先剥离不误报（`A'` 转置
  不误剥），裸关键字不计引用；管道 `|> helper`、广播
  `helper.(xs)`、宏 `@helper` 计调用，符号 `:name`、关键
  字参数标签、for/catch 变量、赋值目标、限定成员名
  `Helpers.helper` 的 helper 不计、限定段计；
  `inspect code` 收 `.jl`。
- C（第 372 批，跨语言第十九步）：`.c`/`.h` 定义解析顶层
  函数定义/原型（function，同名只登记首个）/struct·union
  （class）/enum（enum）/typedef（type，struct/enum 别名按
  class/enum，含函数指针 typedef）/`#define` 宏（对象式
  const、函数式 function）/全局变量（含多声明符、数组与
  函数指针变量，按 const），花括号深度区分顶层与函数体/
  类型体/初始化体、多行声明累积解析，结构体字段/枚举值/
  局部变量不冒充定义；函数/变量导出认非 static，类型/宏
  导出认在头文件。`#include <path>` 无 include 路径不猜
  本地文件（external、resolvedFile 为 null），
  `#include "path"` 按本文件目录解析候选，宏 include
  不登记。`//`/`/* */` 注释、字符串/字符字面量先剥离不
  误报，裸关键字不计引用；成员 `w.helper`/`w->helper`、
  指定初始化 `.size`、标签与声明符名不计，类型名/宏名/
  函数指针调用照计；`inspect code` 收 `.c`/`.h`。
- C++（第 374 批，跨语言第二十步）：`.cpp`/`.cc`/`.cxx`/
  `.c++`/`.hpp`/`.hh`/`.hxx` 在 C 口径上加 namespace
  （含嵌套 `app::ui`/匿名/inline/别名）/class·struct
  （继承/final）/enum class/using 别名与声明/concept/
  模板前缀/方法与构造析构/类外定义（`Widget::render`）/
  结构化绑定登记，作用域栈区分 namespace/class 成员与
  函数体；方法导出认 public 段（struct 默认 public、class
  默认 private），匿名 namespace 与 static 不导出、命名
  空间 const/constexpr 内部链接不导出，类型/宏导出认在
  头文件。`#include` 同 C 口径（无编译数据库/include
  路径不猜本地文件）。原始字符串与数字分隔符先剥离/识别
  不误报；成员 `w.render()`/`w->render()` 不计，
  `this->render()` 与限定 `ns::helper()`/
  `Widget::render()` 计引用；`inspect code` 收
  `.cpp`/`.cc`/`.cxx`/`.hpp`/`.hh`/`.hxx`。
- Perl（第 376 批，跨语言第二十一步）：`.pl`/`.pm` 定义
  解析 package 末段（class）/sub（function，原型/属性、
  限定名取末段）/use constant 单名与哈希块（const）/our
  包变量（const）/Moose has（method）/类型球别名
  `*alias = \&helper`（function），同名只登记首个，导出
  认非下划线开头（私有约定，@EXPORT 清单收窄未做），
  my/state 词法变量、匿名 sub 不冒充定义。`use Foo::Bar`
  登记 qw 清单名、无清单登记包末段，use parent/base 与
  extends/with 登记父类末段，require 模块同 use、require
  字面量路径按本文件目录解析候选；无 @INC 映射不猜本地
  文件（模块边 external、resolvedFile 为 null），pragma
  不登记导入边。POD/heredoc/q 系字面量/正则先剥离不误报，
  裸关键字与内建函数不计引用；`$self->method()`、限定
  调用 `Foo::helper()`、包末段 `Foo::Bar->new()`、`&helper`
  与裸词调用 `helper $x` 计引用/调用，`$obj->method()`/
  `Foo::Bar->method()` 成员名、哈希键、标签、变量同名
  不计；`inspect code` 收 `.pl`/`.pm`。
- Shell（第 378 批，跨语言第二十二步）：`.sh`/`.bash` 定义
  解析 `function name`/`name()`（function，含连字符名）/
  alias（function）/顶层赋值与 export·readonly·declare
  赋值（const，多名赋值逐个登记），同名只登记首个，导出
  认非下划线开头（source 后可见约定，`export -f` 收窄
  未做），local 变量、函数内 declare、for/select 循环
  变量、case 模式、环境前缀赋值不冒充定义。`source path`/
  `. path` 字面量登记导入边：含 `/` 的相对路径按本文件
  目录解析候选，裸名走 PATH、绝对路径不猜本地文件
  （external、resolvedFile 为 null），`$` 变量/命令替换
  拼路径非字面量不登记。`#` 注释（词首才算）、单/双引号
  （可跨行）与 heredoc 整段剥离不误报，双引号插值洞随
  字符串剥离、反引号内命令照扫；裸词只在命令位置算
  函数调用、`$NAME` 只算变量引用，裸参数词是字面量不计，
  trap/`export -f`/type 的函数名参数计引用不算调用；
  `inspect code` 收 `.sh`/`.bash`。
- PowerShell（第 380 批，跨语言第二十三步）：`.ps1`/`.psm1`
  定义解析顶层 function/filter（function）/class（class，
  方法按 method、hidden 不导出，属性不登记）/enum（enum，
  值不登记）/Set·New-Alias（function）/顶层变量与
  Set·New-Variable（const，脚本块赋值按 function），同名
  （大小写不敏感）只登记首个；`Export-ModuleMember` 清单
  在场时函数/alias/变量只认清单，无清单函数/alias 默认
  导出、变量 `.ps1` 默认导出/`.psm1` 默认不导出（global
  除外），嵌套函数、局部变量、param 参数不冒充定义。
  `Import-Module`/`using module`/点源相对路径（含
  `$PSScriptRoot` 前缀）按本文件目录解析候选，裸模块名、
  绝对路径与 `using namespace` 无模块路径映射不猜本地
  文件（external、resolvedFile 为 null），`#Requires
  -Modules` 登记模块名，变量拼路径不登记。`<# #>` 块
  注释、here-string、单/双引号整段剥离不误报，插值洞
  随字符串剥离；裸词只在命令位置算函数调用、`$Name`
  只算变量引用，裸参数词是字面量不计，`-Parameter`
  标签/哈希键/成员名不计，`$this.Method()`、`[Type]`
  字面量、基类名、New-Object 类型名计引用，引用大小写
  不敏感归一到定义名；`inspect code` 收 `.ps1`/`.psm1`。
- Groovy（第 382 批，跨语言第二十四步）：`.groovy`/`.gvy`
  定义解析 class/interface/trait（interface）/enum/
  `@interface`（interface）、def 与类型方法（顶层按
  function、缩进按 method，构造器须缩进且与已见类名
  同名）、闭包赋值（function/method）、顶层与脚本绑定
  变量和 final 字段（const），同名同 kind 只登记首个
  （重载不逐个登记）；默认可见即 public 导出，
  private/protected 不算，普通字段/属性、枚举值、局部
  变量不冒充定义，类型须大写类名/基本类型/def
  （`println limit` 是命令式调用不是声明）。`import
  a.b.C [as Alias]`/`import static a.b.C.member`/
  `import a.b.*` 登记导入边，无源码根/Grape 依赖映射
  不猜本地文件（external、resolvedFile 为 null），
  通配不登记本地名。三引号、GString、slashy 与
  dollar-slashy 字符串整段剥离不误报，插值洞随字符串
  剥离；点/安全导航/展开成员名、命名参数与 map 键、
  注解名不计，`this.`/`super.` 与方法指针 `this.&name`
  计引用，命令式调用 `helper arg`（语句位置、无括号）
  计调用；`inspect code` 收 `.groovy`/`.gvy`。
- Zig（第 384 批，跨语言第二十五步）：`.zig` 定义解析
  顶层/容器内 fn（顶层 function、容器内 method）、
  `const Name = struct/enum/union/opaque/error`
  （class/enum/type）、其余 const/var（const），同名只
  登记首个；导出认 pub/export，字段/枚举成员/局部变量
  不冒充定义（花括号上下文栈区分容器与函数体），
  `@import` 赋值只登记导入边。`@import("...")` 带
  `.zig` 后缀或含 `/` 的相对路径按本文件目录解析候选，
  裸包名（std/builtin 等）无 build.zig 包映射不猜本地
  文件（external、resolvedFile 为 null），pub const 与
  pub usingnamespace 为再导出，`@cInclude` 同样
  external。`//` 注释、字符串/字符字面量与 `\\` 多行
  字符串整段剥离不误报，`@"引号标识符"` 保留名字；
  成员/枚举字面量/字段初始化/内建 `@name`/标签/参数名
  不计，`self.render()` 计引用；`inspect code` 收 `.zig`。
- Nim（第 386 批，跨语言第二十六步）：`.nim` 定义解析
  顶层 proc/func/iterator/template/macro/converter
  （function）、method（method）、type 段与单行 type
  （object 按 class、enum 按 enum、concept 按
  interface、其余按 type）、顶层与 const/var/let 段
  条目（const，多名逐个登记），同名同 kind 只登记首个
  （重载不逐个登记）；导出认名字后 `*`，字段/枚举值/
  局部变量/嵌套 proc 不冒充定义（缩进与段状态区分）。
  `import a, std/[b, c] [as Alias] [except 名]`/
  `from m import x [as Alias]`（nil 只登记模块名）/
  `include m`/`export m`（再导出）登记导入边，括号
  清单可跨行；`./` 与 `../` 相对模块按本文件目录解析
  候选（补 `.nim`），裸模块与 `std/` 等包路径无
  Nimble 包路径映射不猜本地文件（external、
  resolvedFile 为 null）。`#` 行注释、`#[ ]#` 嵌套块
  注释、三引号与 `r"..."` 原始字符串整段剥离不误报，
  反引号标识符保留名字；成员/UFCS、命名参数与字段
  标签、pragma 内名不计，限定段计，命令式调用
  `helper arg`（语句位置、无括号）计调用；
  `inspect code` 收 `.nim`。
- Crystal（第 388 批，跨语言第二十七步）：`.cr` 定义解析
  module/class/struct/lib/annotation/record（class）、
  enum、alias 与 lib 内 type/union（type）、def/macro 与
  lib 内 fun、getter/property 一类宏、常量赋值，缩进 def
  按 method、顶层按 function，同名同 kind 只登记首个
  （重载不逐个登记）；导出认默认公开，private/protected
  修饰不算，枚举成员（带值亦然）/字段/局部变量/@实例
  变量/@@类变量不冒充定义。`require "..."` 登记导入边：
  `./` 与 `../` 相对路径按本文件目录解析候选（补 `.cr`，
  glob 的 `*` 未展开、resolvedFile 为 null），裸路径
  （标准库/shard）无 shard 映射不猜本地文件（external、
  resolvedFile 为 null），require 不引入本地绑定、
  names 为空。`#` 注释、heredoc、%w/%i/%q/%Q/%r 与
  `%(...)` 百分字面量、正则字面量、符号 `:name` 整段
  剥离不误报，插值洞随字符串整段剥离；成员
  `w.render()`/`Widget.build()` 成员名、命名参数与哈希
  标签 `name:`、注解 `@[Name]` 名、变量不计，
  `self.render()` 与限定末段计，命令式调用 `helper arg`
  （语句位置、无括号）计调用；`inspect code` 收 `.cr`。
- D（第 390 批，跨语言第二十八步）：`.d` 定义解析
  module 末段（class）、class/struct/union/template
  （class）、interface（interface）、enum（enum）、alias
  （type）、函数/方法/构造器（构造器按所属类型名登记）、
  模块级变量与 static/const/immutable/enum 清单常量
  （const），同名同 kind 只登记首个（重载不逐个登记）；
  导出认默认 public/export，private/protected/package
  （含可见性段标签与保护块）不算，枚举成员/普通字段/
  局部变量/嵌套函数不冒充定义（花括号上下文栈区分
  类型/枚举/函数体，version/static if 块内定义照登记、
  条件不求值）。`import` 登记导入边（多模块、选择性
  只登记导入名、改名登记别名、public 为再导出、static
  登记模块末段），无 dub 包映射不猜本地文件
  （external、resolvedFile 为 null）。`//` 与 `/* */`
  注释、`/+ +/` 嵌套注释、普通/所见即所得（`` `...` ``
  与 `r"..."`）/十六进制 `x"..."`/词元 `q{...}`/定界
  `q"..."` 字符串整段剥离不误报；成员 `w.render()`
  （含 UFCS）成员名、注解 `@Name` 名、标签与 goto
  标签、参数声明名不计，`this.`/`super.` 调用与限定段
  计，模板实例化 `assist!int(...)` 计调用；
  `inspect code` 收 `.d`。
- V（第 392 批，跨语言第二十九步）：`.v` 定义解析
  module（class）、struct/union（class）、interface
  （interface）、enum（enum）、type 别名/和类型
  （type）、fn/接收者方法、const（含 const 块）与
  __global（const），同名同 kind 只登记首个；导出认
  `pub`，结构体字段/接口方法签名/枚举成员/局部变量
  不冒充定义（花括号上下文栈区分类型/枚举/函数体，
  `$if`/`comptime` 块内定义照登记、条件不求值）。
  `import` 登记导入边（别名登记别名、选择性
  `import mod { sym }` 只登记导入名、普通登记模块
  末段），无 v.mod/模块目录映射不猜本地文件
  （external、resolvedFile 为 null）。`//` 与
  `/* */`（可嵌套）注释、普通/原始 `r'...'` 字符串
  与 `` `x` `` rune 整段剥离不误报，插值洞随字符串
  整段剥离；成员 `w.render()` 成员名、结构体初始化
  字段标签 `name:`、属性 `@[Name]` 名、参数声明名
  不计，限定段 `mod.helper()` 的 mod 与泛型调用
  `assist[int]()` 计引用；`inspect code` 收 `.v`。
- Odin（第 394 批，跨语言第三十步）：`.odin` 定义解析
  package（class）、`Name :: struct/union/bit_set/
  bit_field`（class）、enum（enum）、distinct/别名/
  proc 类型（type）、proc 字面量与 proc 组
  （function）、其余 `::` 常量与顶层变量（const），
  同名同 kind 只登记首个；导出认默认包可见，
  `@(private)` 不算，结构体字段/枚举成员/局部变量
  不冒充定义（花括号上下文栈区分类型/枚举/函数体，
  `when`/`foreign` 块内定义照登记、条件不求值，
  foreign 块内 proc 声明 `---` 照登记）。
  `import "core:fmt"` 登记导入边（别名登记别名、
  普通登记路径末段、相对路径按本文件目录解析候选、
  `foreign import` 同登记），集合路径无集合映射不猜
  本地文件（external、resolvedFile 为 null）。`//` 与
  `/* */`（可嵌套）注释、普通/原始字符串与 rune
  整段剥离不误报；成员 `w.count`、复合字面量字段
  标签 `name = value`、属性 `@(name)` 名、参数声明
  名不计，限定段 `fmt.println` 的 fmt 计引用；
  `inspect code` 收 `.odin`。
- Haxe（第 396 批，跨语言第三十一步）：`.hx` 定义解析
  class/interface/enum/enum abstract/abstract（按
  class）/typedef（type）类型与类型内 function
  （method）、static var/final（const），同名同 kind
  只登记首个（重载不逐个登记）；类型导出认非
  private（默认公开），成员导出认 `public`（Haxe
  成员默认 private），字段/枚举构造器/局部变量/
  参数不冒充定义（花括号上下文栈区分类型/枚举/
  函数体，`#if` 块内定义照登记、条件不求值，同行
  类体成员照登记）。`import a.b.C [as/in Alias]`/
  `import a.b.*`/`using a.b.C` 登记导入边（通配不
  登记本地名），无 classpath/haxelib 包映射不猜
  本地文件（external、resolvedFile 为 null）。
  `//` 与 `/* */` 注释、单/双引号字符串（插值洞
  随字符串剥离）与 `~/.../flags` 正则字面量整段
  剥离不误报；成员 `w.render()`、对象字面量字段
  标签、元数据 `@:name` 名、参数声明名不计，
  `this.`/`super.` 调用、限定段与包限定类型末段
  计引用；`inspect code` 收 `.hx`。
- Gleam（第 398 批，跨语言第三十二步）：`.gleam` 定义
  解析顶层 `pub`/`opaque type`（自定义类型按 class、
  别名按 type）、`fn`（function）、`const`（const），
  同名同 kind 只登记首个；导出认 `pub`，构造器/字段
  标签/局部变量/参数不冒充定义（花括号上下文栈区分
  类型/函数体/普通块，`@external` 无函数体声明照
  登记）。`import gleam/list [as alias]`/
  `import gleam/option.{type Option, Some as Just}`
  登记导入边（未限定清单可跨行，模块末段与未限定名
  都登记本地名），无 gleam.toml 包/模块目录映射不猜
  本地文件（external、resolvedFile 为 null）。`//`
  注释与双引号字符串整段剥离不误报；属性名、参数/
  字段/调用标签、成员 `w.size` 与模块成员
  `list.map`/`option.Some` 成员名不计，限定段
  `list`/`option` 与构造器/类型名照计，管道
  `|> helper` 计调用；`inspect code` 收 `.gleam`。
- ReScript（第 400 批，跨语言第三十三步）：`.res`/`.resi`
  定义解析顶层与 module 内 `module`（class）/
  `module type`（interface）/`type`（type）/
  `exception`（class）/`let`·`let rec`·`external`
  （箭头 RHS 按 function、其余 const），同名同 kind
  只登记首个；`.res` 顶层默认导出（`.resi` 收窄未知
  不猜），构造器/字段标签/局部变量/参数不冒充定义
  （花括号上下文栈区分 module/类型/函数体/普通块，
  `.resi` 的 `let name: type` 声明照登记）。
  `open`/`open!`/`include Module.Path` 与
  `module Alias = Module.Path` 登记导入边（include
  为再导出），无 bsconfig/rescript.json 源码目录映射
  不猜本地文件（external、resolvedFile 为 null）。
  `/* */`（可嵌套）注释、双引号字符串与模板字符串
  整段剥离不误报；属性 `@name`、标签 `~name`、
  多态变体 `#red`、字段标签与 JSX 属性名、成员
  `w.size` 与模块成员 `Belt.List.map` 成员名不计，
  限定段 `Belt`/`List` 与构造器/类型名照计，管道
  `-> helper` 计调用；`inspect code` 收 `.res`/`.resi`。
- PureScript（第 402 批，跨语言第三十四步）：`.purs`
  定义解析 module 末段（class）/data·newtype（class）/
  type（type，type role 不登记）/class（interface，超类
  约束 `<=` 后取类名，块内缩进签名按 method）/foreign
  import data（class）与 foreign import 名（类型含 `->`
  按 function、其余 const）/顶格方程（带参数或 lambda
  RHS 按 function、其余 const），同名同 kind 只登记首个
  （module 末段与同名类型不互相顶掉）；导出认 module
  导出清单（class 方法另认 `class Widget`，无清单全
  导出），构造器/记录字段/局部变量/instance 方法实现
  不冒充定义。`import Mod [(names)] [as Alias]`/
  `import Mod hiding (names)` 登记导入边（清单可跨行，
  as 别名只登记别名、无别名清单名登记本地名、hiding
  登记模块末段，导出清单 `module Mod` 再导出的导入边
  reexport 为真），无 spago/包配置源码目录映射不猜本地
  文件（external、resolvedFile 为 null）。`--` 行注释、
  `{- -}` 嵌套块注释、三引号字符串与字符字面量整段
  剥离不误报；记录标签、限定成员 `Map.lookup` 成员名
  不计，限定段 `Map` 与类型名照计，应用与管道
  `x # helper`、中缀 `` `helper` `` 计调用；`inspect
  code` 收 `.purs`。
- Elm（第 404 批，跨语言第三十五步）：`.elm` 定义解析
  module 末段（class）/type alias（type）/type 自定义
  类型（class）/port 名（function）/顶格方程（带参数或
  lambda RHS 按 function、其余 const），同名同 kind
  只登记首个；导出认 module exposing 清单（exposing
  (..) 或无 module 头全导出，头无 exposing 不导出），
  构造器/记录字段/let·case 局部绑定/模式定义不冒充
  定义，类型标注行本身不登记。`import Mod [as Alias]
  [exposing (names|..)]` 登记导入边（exposing 清单可
  跨行，限定段或别名与 exposing 名都登记本地名，
  exposing (..) 不逐名登记），无 elm.json 源码目录
  映射不猜本地文件（external、resolvedFile 为
  null）。`--` 行注释、`{- -}` 嵌套块注释、三引号
  字符串与字符字面量整段剥离不误报；记录字段标签、
  限定成员 `Html.text` 成员名不计，限定段与类型名
  照计，应用与管道 `|> helper`、`helper <| x` 计
  调用；`inspect code` 收 `.elm`。
- F#（第 406 批，跨语言第三十六步）：`.fs`/`.fsx`/`.fsi`
  定义解析 namespace/module 末段（class）/type 自定义
  类型（class，= interface 按 interface、枚举值形状按
  enum、单类型/函数类型 RHS 按 type 别名，abstract
  member 首现时无 RHS 的 type 升级 interface）/
  exception（class）/member·abstract member·override
  （method）/let（带参数或 fun RHS 按 function、其余
  const，static let 在类型内按私有登记）/签名 val
  （类型含 -> 按 function、其余 const），同名同 kind
  只登记首个；导出认默认公开，private/internal 不算，
  DU 构造器/记录字段/局部 let/参数不冒充定义（缩进
  上下文栈区分 module/type/函数体）。`open Mod.Path`/
  `open type Mod.Type` 登记导入边（本地名登记末段），
  无项目/程序集映射不猜本地文件（external、
  resolvedFile 为 null）；脚本 `#load "./Helper.fsx"`
  相对路径按本文件目录解析候选、`#r "nuget: ..."`
  登记 external。`//` 行注释、`(* *)` 嵌套块注释、
  `[<...>]` 属性、逐字/三引号/普通字符串与字符字面量
  整段剥离不误报（插值洞随字符串剥离）；记录字段
  标签、实例成员 `w.Render()`/`model.Count`、可选
  参数标签不计，限定静态成员 `Widget.Create()` 与
  大写类型名照计，`this.Helper()` 计方法引用，应用
  与管道 `|> helper`、`helper <| x` 计调用；
  `inspect code` 收 `.fs`/`.fsx`/`.fsi`。
- Solidity（第 408 批，跨语言第三十七步）：`.sol` 定义解析
  contract/library（class）/interface/struct（class）/enum/
  type 别名/error（class）/event（合约内 method、文件级
  function）/function（文件级 function、合约内 method）/
  modifier（method）/状态变量与文件级常量（const），同名
  同 kind 只登记首个（重载不逐个登记）；类型与 error/event
  默认导出，函数导出认 public/external，状态变量导出认
  public，结构体字段/枚举成员/局部变量/参数不冒充定义
  （花括号上下文栈区分合约/类型/枚举/函数体，assembly
  块内不登记定义、Yul 标识符不算引用），多行签名累积
  解析、定义行号记签名首行。`import "path";`/
  `import * as Alias from "path";`/
  `import {A, B as C} from "path";`（清单可跨行）/
  `import "path" as Alias;` 登记导入边，`./` 与 `../`
  相对路径按本文件目录解析候选，裸路径无 remapping/包
  映射不猜本地文件（external、resolvedFile 为 null）。
  `//` 与 `/* */` 注释、字符串整段剥离不误报；成员
  `w.render()`/库成员 `Lib.assist()` 成员名、命名实参/
  结构体初始化标签不计，限定段与类型名照计，
  `this.render()`/`super.render()` 计方法引用；
  `inspect code` 收 `.sol`。
- Move（第 410 批，跨语言第三十八步）：`.move` 定义解析
  module 末段（class）/struct（class）/enum/fun
  （function）/const（const），同名同 kind 只登记首个；
  module 恒导出，struct/enum 导出认 public，fun 导出认
  裸 public/entry（public(package)/public(friend) 不算），
  const 模块私有不导出，结构体字段/枚举变体/局部变量/
  参数不冒充定义（花括号上下文栈区分 module/script/
  类型/枚举/函数体，spec 块内不登记定义、标识符不算
  引用），多行签名累积解析、定义行号记签名首行，
  Move 2024 分号 module 与旧 address/script 形态同收。
  `use addr::module;`/`use addr::module::{Self, Foo,
  bar as baz};`（清单可跨行、嵌套花括号）/`friend
  addr::module;` 登记导入边，`public use` 为再导出，
  `use fun` 方法别名不登记导入；无 Move.toml 包/地址
  映射不猜本地文件（external、resolvedFile 为 null）。
  `//` 与可嵌套 `/* */` 注释、字符串/字节/十六进制
  字符串整段剥离不误报；成员 `w.amount`、结构体字面量
  字段标签、命名地址与属性名不计，限定段
  `helper::assist()` 与类型名照计；
  `inspect code` 收 `.move`。
- Cairo（第 412 批，跨语言第三十九步）：`.cairo` 定义解析
  mod（class）/struct（class）/enum/trait（interface）/
  impl 名（class）/fn（function，trait/impl 内 method）/
  const/type，同名同 kind 按所属 module/trait/impl 区分、
  只登记首个（trait 签名与 impl 实现同名方法都登记）；
  导出认 pub（trait/impl 内方法认所属 trait/impl 的 pub），
  结构体字段/枚举变体/局部变量/参数不冒充定义（花括号
  上下文栈区分 module/类型/枚举/trait/impl/函数体），
  多行签名累积解析、定义行号记签名首行，属性 `#[...]`
  先剥（合约模块 storage/event/constructor/abi impl 同收）。
  `use core::array::ArrayTrait;`/
  `use super::helper::{self, assist as help};`（清单可跨行、
  嵌套花括号）登记导入边，`pub use` 为再导出；无 Scarb
  包/模块目录映射不猜本地文件（external、resolvedFile
  为 null）。`//` 与 `/* */` 注释、短字符串/ByteArray
  整段剥离不误报；成员 `w.amount`、结构体字面量字段
  标签与属性名不计，限定段 `helper::assist()` 与类型名
  照计，`self.render()` 计方法引用，宏 `name!(...)`
  计调用；`inspect code` 收 `.cairo`。
- Tact（第 414 批，跨语言第四十步）：`.tact` 定义解析
  contract（class）/trait（interface）/struct（class）/
  message（class，含 `message(0x..)` 操作码形态）/fun
  （function，extends/native/asm 修饰同收）/const，顶层
  定义全导出（无可见性修饰、import 整文件可见）；
  contract/trait 内 `get fun` 与 init/receive/external/
  bounced 按 method 导出（ABI 入口），普通 fun
  （virtual/override/abstract 同）按 method 不导出，
  成员 const 不导出，同名同 kind 按所属 contract/trait
  区分、只登记首个（receive 重载只登记首个）。字段/
  存储变量/局部变量/参数不冒充定义（花括号上下文栈
  区分 contract/trait/类型/函数体），多行签名累积
  解析、定义行号记签名首行。`import "./helper.tact";`
  整文件导入、无名字清单，相对路径按本文件目录解析
  候选，`@stdlib/...` 一类裸路径无包映射不猜本地文件
  （external、resolvedFile 为 null）。`//` 与 `/* */`
  注释、字符串整段剥离不误报；成员 `w.amount` 与
  结构体字面量字段标签不计，`with` 的 trait 名、参数
  类型名与裸调用照计，`self.method()` 计方法引用；
  `inspect code` 收 `.tact`。
- Noir（第 416 批，跨语言第四十一步）：`.nr` 定义解析
  mod（class）/struct（class）/trait（interface）/impl
  目标类型（class）/fn（function，trait/impl 内 method，
  pub/unconstrained/comptime 修饰同收）/global（const）/
  type，同名同 kind 按所属 module/trait/impl 区分、只
  登记首个（trait 签名与 impl 实现同名方法都登记）；
  导出认 pub（trait 内方法认所属 trait 的 pub，impl 内
  方法认自身 pub），字段/局部变量/参数不冒充定义
  （花括号上下文栈区分 module/类型/trait/impl/函数
  体），多行签名累积解析、定义行号记签名首行，属性
  `#[...]` 先剥。`use crate::helper::{assist as help};`/
  `use dep::std;`（清单可跨行、嵌套花括号）登记导入
  边，`pub use` 为再导出；无 Nargo 包/模块目录映射
  不猜本地文件（external、resolvedFile 为 null）。
  `//` 与 `/* */` 注释、字符串整段剥离不误报；成员
  `v.render()`、结构体字面量字段标签与属性名不计，
  限定段与类型名照计，`self.render()` 计方法引用；
  `inspect code` 收 `.nr`。
- Vyper（第 418 批，跨语言第四十二步）：`.vy` 定义解析
  顶层 def（function，导出认 `@external`/`@deploy`
  装饰器，`@internal`/无装饰器不导出）/struct/event
  （class）/interface（interface，内缩进 def 按 method
  全导出，ABI 入口）/enum/flag（enum）/
  `NAME: constant(...)`（const，不进 ABI 不导出），
  同名同 kind 按所属 interface 区分、只登记首个；
  字段/事件字段/枚举成员/状态变量/局部变量/参数不
  冒充定义（缩进上下文区分 interface/类型块/函数
  体），多行 def 签名累积解析、定义行号记签名首行。
  `from . import helper`/`from .helper import assist
  as help`（清单可跨行括号）相对导入按本文件目录
  解析候选 `.vy`，`from vyper.interfaces import
  ERC20` 一类裸模块无包映射不猜本地文件（external、
  resolvedFile 为 null）。`#` 注释、字符串整段剥离
  不误报；字段标签/成员 `w.amount`/状态变量名不计，
  类型名与裸调用照计，`self.method()` 计方法引用，
  `exports:`/`initializes:` 的模块名照计；
  `inspect code` 收 `.vy`。
- Fe（第 420 批，跨语言第四十三步）：`.fe` 定义解析
  contract（class，内 fn 按 method）/struct（class）/
  enum/trait（interface，内 fn 按 method）/impl 目标
  类型（class）/fn（function）/const/type/mod（class），
  同名同 kind 按所属 contract/trait/impl 区分、只登记
  首个（trait 签名与 impl 实现同名方法都登记）；导出
  认 pub（trait 内方法认所属 trait 的 pub，contract/
  impl 内方法认自身 pub），字段/枚举变体/局部变量/
  参数不冒充定义（花括号上下文栈区分 module/类型/
  trait/impl/函数体），多行签名累积解析、定义行号记
  签名首行，属性 `#[...]` 先剥。`use
  helper::{assist as help, Vault};`（清单可跨行、嵌套
  花括号）登记导入边，`pub use` 为再导出；无包/模块
  目录映射不猜本地文件（external、resolvedFile 为
  null）。`//` 与 `/* */` 注释、字符串整段剥离不误
  报；成员 `w.amount`、结构体字面量字段标签与属性
  名不计，限定段与类型名照计，`self.render()` 计方
  法引用；`inspect code` 收 `.fe`。
- Huff（第 422 批，跨语言第四十四步）：`.huff` 定义解析
  `#define macro`/`fn`（function，MAIN/CONSTRUCTOR
  入口导出、其余宏不导出）/`constant`（const）/
  `table`/`jumptable`/`jumptable__packed`（const）/
  `function`（function，ABI 导出）/`event`/`error`
  （class，ABI 导出），同名同 kind 只登记首个；宏体
  内标签不登记定义，宏实参名/ABI 参数名不算引用，
  多行签名累积解析、定义行号记签名首行。`#include
  "./helper.huff"` 整文件导入、无名字清单，相对路径
  按本文件目录解析候选，裸路径与 `@scope/...` 一类
  remapping 路径无映射不猜本地文件（external、
  resolvedFile 为 null）。`//` 与 `/* */` 注释、字符串
  整段剥离不误报；标签定义行、操作码与内建名不计，
  宏调用 `NAME(...)`、常量 `[NAME]`、
  `__FUNC_SIG(name)` 参数名照计；`inspect code` 收
  `.huff`。
- Yul（第 424 批，跨语言第四十五步）：`.yul` 定义解析
  `object "Name"`（class，顶层导出、嵌套不导出）/
  `function`（function，不导出）/`data "name"`
  （const，不导出），同名同 kind 按所属 object
  区分、只登记首个（不同 object 同名 function 都
  登记）；let 变量/参数/返回值不冒充定义，多行
  function 签名累积到 `{` 为止、定义行号记签名
  首行，签名段标识符不算引用。无导入机制，不登记
  导入边。`//` 与 `/* */` 注释、字符串（含
  `hex"..."`）整段剥离不误报；函数调用
  `name(...)` 与 `datasize`/`dataoffset("Name")`
  的 object/data 名照计引用，关键字/EVM 内建名
  不计；`inspect code` 收 `.yul`。
- SystemVerilog（第 426 批，跨语言第四十六步）：`.sv`
  定义解析 module/macromodule/interface/program/
  package/checker/primitive/config/class（含 interface
  class）/covergroup/clocking（class）、function/task
  （class 内 method，其余 function）、typedef（enum 按
  enum、struct/union/class 按 class、其余 type）、
  parameter/localparam（const，parameter type 按
  type）、`define 宏（函数式 function、对象式
  const）、constraint（method）、property/sequence
  （function），同名同 kind 按所属作用域路径区分、只
  登记首个。顶层与 package 内定义导出，class 成员除
  local/protected 外导出，module/interface/program 内
  function/task/typedef 不导出，parameter 导出、
  localparam 只在 package/顶层导出。字段/端口/变量/
  枚举成员不冒充定义（关键字块栈区分作用域），
  function/task/typedef 签名可跨行累积、定义行号记
  签名首行，签名段标识符不算引用。import pkg::name
  与模块头 import 登记导入边（通配不登记本地名，无包
  映射 external），`include 相对路径按本文件目录解析
  候选、裸路径 external。`//` 与 `/* */` 注释、字符串
  整段剥离不误报；模块例化 `submod u1(...)` 计调用，
  `pkg::name` 两段照计，命名端口名、标签名、基于
  字面量尾段、属性 `(* ... *)` 内名不计；`inspect
  code` 收 `.sv`。
- VHDL（第 428 批，跨语言第四十七步）：`.vhd`/
  `.vhdl` 定义解析 entity/package/context/
  configuration（class，导出）、architecture/package
  body（class，不导出）、component（class，package
  内导出）、function/procedure（protected 内 method，
  package 内声明导出）、type（枚举 enum、record/
  protected class、其余 type）/subtype（type）、
  constant/alias/attribute 声明（const，package 内
  导出），同名同 kind 按所属作用域路径区分、只登记
  首个，名字大小写不敏感、引用归一到定义名。信号/
  变量/端口/generic 参数/记录字段/枚举字面量不冒充
  定义（关键字块栈区分声明区与语句区），声明签名可
  跨行累积、定义行号记签名首行，参数名/端口名/
  标签名/命名关联名/属性名不算引用。use lib.pkg.name
  与 context lib.ctx 引用登记导入边（all 不登记本地
  名，无库映射 external），library 子句只跳行。`--`
  与 `/* */` 注释、字符串、字符与位串字面量整段
  剥离不误报；选中名 `lib.pkg.name` 各段照计，例化
  `label : entity work.counter` 计调用；`inspect
  code` 收 `.vhd`/`.vhdl`。
- Ada（第 430 批，跨语言第四十八步）：`.ads`/
  `.adb`/`.ada` 定义解析 package（class，spec 可见部
  导出、body 与 private 部不导出）、procedure/
  function（protected 内 method，顶层与 package spec
  可见部导出）、entry（method）、type（枚举 enum、
  record/tagged/interface/protected/task class、其余
  type）/subtype（type）、constant/renames（const）、
  exception（class）、task/protected（class）、generic
  实例化与 renames，同名同 kind 按所属作用域路径
  区分、只登记首个（重载不区分），名字大小写不
  敏感、引用归一到定义名。变量/参数/记录组件/枚举
  字面量/generic 形式参数不冒充定义（关键字块栈
  区分声明区与语句区），声明签名可跨行累积、定义
  行号记签名首行，参数名/组件名/标签名/命名关联名/
  属性名不算引用。with/limited with/private with
  单元名清单（可逗号多项、跨行）登记导入边（本地名
  登记末段，无 GNAT 工程/源码目录映射 external），
  use/use type 只跳行，aspect 的 with Pre => 不是
  context clause。`--` 注释、字符串、字符字面量
  整段剥离不误报；选中名 `Pkg.Name` 各段照计，裸
  过程调用 `Helper;` 计调用；`inspect code` 收
  `.ads`/`.adb`/`.ada`。
- Fortran（第 432 批，跨语言第四十九步）：`.f90`/
  `.f95`/`.f03`/`.f08` 自由格式定义解析 program/module
  （class，导出）、submodule/block data（class，不导出）、
  subroutine/function（pure/elemental/recursive/module
  前缀与类型前缀同收，module 内认 public/private
  可见性、顶层外部导出、contains 后内部过程不导出、
  submodule 的 module procedure 实现导出）、type 派生
  类型（class，module 内认可见性）、interface 通用名
  （interface）、type contains 内 procedure/generic
  绑定（method，private 属性不导出）、parameter 常量
  （const，module 内认可见性），同名同 kind 按所属
  作用域路径区分、只登记首个（重载不区分），名字大小写
  不敏感、引用归一到定义名。变量/参数/组件/enumerator/
  构造名不冒充定义（关键字块栈区分作用域），续行 &
  累积签名、定义行号记签名首行，参数名/声明名/标签名/
  命名实参名不算引用。use [, intrinsic] :: 模块名
  [, only: 名单] 登记导入边（only 可 local => use-name
  改名、无 only 不登记本地名，无 .mod/模块目录映射
  external），include 'file' 相对路径解析候选、裸路径
  external。`!` 注释、单/双引号字符串（双写转义）整段
  剥离不误报；组件 p%x 与成员调用 p%render() 成员名
  不计，call helper 裸调用与类型构造 point(...) 计
  调用；`inspect code` 收 `.f90`/`.f95`/`.f03`/`.f08`。
- COBOL（第 434 批，跨语言第五十步）：`.cob`/`.cbl`/
  `.cpy` 自由格式定义解析 PROGRAM-ID（class，顶层
  导出、嵌套认 COMMON 导出）、FUNCTION-ID（function，
  导出）、CLASS-ID（class，导出）、INTERFACE-ID
  （interface，导出）、METHOD-ID（method，导出）、
  ENTRY 入口（function，导出）、PROCEDURE DIVISION
  内节与段落（function，不导出，含 DECLARATIVES 与
  数字段落名）、01·77 CONSTANT 与 78 常量（const，
  不导出）、01 TYPEDEF（type，不导出），同名同 kind
  按所属单元作用域路径区分、只登记首个，名字大小写
  不敏感、连字符名整段认、引用归一到定义名。数据项/
  文件/条件名不冒充定义（声明名不算引用），PROCEDURE
  DIVISION USING 参数名不算引用。COPY copybook
  [IN|OF library] [REPLACING ...] 登记导入边（可跨
  行到句点，裸名与库名无 copybook 搜索路径映射
  external），COPY "path" 相对路径解析候选。`*>`
  浮动注释、固定格式第 7 列 *·/ 注释行、单/双引号
  字符串（双写转义）整段剥离不误报；PERFORM 段落
  （含 THRU 与 OF/IN 限定）、GO TO 段落、CALL 标识
  符与 CALL/CANCEL "程序名" 计调用，被调程序名纳入
  watched 跨文件 callersOf 不断链；`inspect code` 收
  `.cob`/`.cbl`/`.cpy`。
- Pascal（第 436 批，跨语言第五十一步）：`.pas`/
  `.pp`/`.dpr` 定义解析 program/unit/library/package
  名（class，导出）、type 段类型（class/record/
  object 按 class、interface 按 interface、枚举按
  enum、别名按 type，泛型/helper/前向声明同收）、
  const/resourcestring 段常量（const）、procedure/
  function/constructor/destructor/operator（类内与
  限定实现按 method，其余 function，嵌套例程同收），
  同名同 kind 按所属作用域路径区分、只登记首个
  （重载不区分），名字大小写不敏感、引用归一到定义
  名。导出认 unit interface 段与类成员 public/
  published（private/protected 不导出，implementation
  段与嵌套例程不导出，interface 声明与实现同名只
  登记首个）。字段/属性/变量/参数/枚举成员/标签不
  冒充定义（声明名不算引用，类型名照计），声明签名
  可跨行累积到 ;、定义行号记签名首行。uses 单元
  清单登记导入边（可跨行，in 'path' 按本文件目录
  解析候选、无 in 路径无单元搜索路径映射 external，
  点分名登记末段本地名），{$I file} 整文件包含同
  口径。{ }、(* *)、// 注释与单引号字符串（双写
  转义）整段剥离不误报；成员 w.Render() 不计，限定
  段 Unit.Helper 的 Unit 与类型名照计，Self.Render()
  计方法引用，裸过程调用 Helper; 计调用；`inspect
  code` 收 `.pas`/`.pp`/`.dpr`。
- Assembly（第 438 批，跨语言第五十二步）：`.asm`/
  `.s` 定义解析标签 `name:`（按当前段登记，.text
  段 function、.data/.bss/.rodata 段 const，导出
  认 global/.globl/.global 清单预扫，局部标签
  .L1:/.loop: 与数字标签不登记）、NAME equ/=、
  .equ/.set NAME、%define/%assign（const，函数式
  %define NAME(x) 按 function）、%macro
  （function）、struc（class）、无冒号数据标签
  name db/dd/resb（const）、.comm（const 导出），
  同名同 kind 只登记首个，寄存器/指令名不冒充
  定义。.include/%include 整文件包含登记导入边
  （相对路径按本文件目录解析候选），extern/
  .extern 名字清单登记导入边（无链接器映射
  external）。;、行首 #、//、/* */ 注释与字符串
  整段剥离不误报；call/jmp/条件跳转/bl/b 目标
  与宏调用计调用，$name 立即数、name(%rip)、
  [name]、dd name、ldr =label 计引用，十六进制
  尾段不计；`inspect code` 收 `.asm`/`.s`。
- WebAssembly（第 439 批，跨语言第五十三步）：
  `.wat` 文本格式模块层定义解析 `(module $名)`
  （class）、`(func $名)`（function）、`(type
  $名)`（class）、`(memory/table/global/tag/
  elem/data $名)`（const），名字去掉 `$` 前缀，
  同名同 kind 只登记首个，匿名定义不登记；导出
  认 `(export "名" (func $x))` 清单预扫与内联
  `(func $x (export "名") ...)` 形态。参数/局部
  `$名`、块标签 `$名` 不登记定义，函数内
  `(type $t)` 等用法按括号深度排除、不冒充
  定义。`(import "模块" "名" (func $本地名))`
  与内联 `(func $本地名 (import "模块" "名"))`
  登记导入边（specifier 记 "模块.名"，无宿主
  模块映射 external）。`;;` 行注释、`(; ;)`
  嵌套块注释与字符串整段剥离不误报；只认
  `$名` 引用，call/return_call 目标计调用，
  ref.func、global.get、type 用法、start、elem
  目标计引用；`inspect code` 收 `.wat`。
- GLSL（第 441 批，跨语言第五十四步）：
  `.glsl`/`.vert`/`.frag` 顶层定义解析 struct
  （class）/uniform·buffer 块（class，实例名
  const）/函数（function，原型与定义同口径）/
  uniform·in·out·buffer·const 与普通全局变量
  （const）/#define 宏名（const），同名同 kind
  只登记首个（重载不逐个登记）；导出认宿主
  接口面（uniform/in/out/buffer 变量与块、
  struct、main 函数）。字段/局部变量/参数不
  登记定义，函数签名可跨行。`#include "path"`
  整文件包含登记导入边（相对路径按本文件目录
  解析候选），`#include <path>` 无包含搜索
  路径映射 external；其余预处理行不算引用。
  `//`、`/* */` 注释整段剥离不误报；函数
  调用计调用，变量/类型用法计引用，内建
  类型/函数与 gl_ 变量不计；`inspect code`
  收 `.glsl`/`.vert`/`.frag`。
- HLSL（第 442 批，跨语言第五十五步）：
  `.hlsl`/`.hlsli` 顶层定义解析 struct/class
  （class）/interface（interface）/enum
  （enum）/namespace（class，内含定义同收）/
  cbuffer·tbuffer 块（class，实例名 const）/
  函数（function，原型与定义同口径）/typedef
  （type）/全局变量与 Texture/Sampler/Buffer
  资源（const）/#define 宏名（const），同名
  同 kind 只登记首个（重载不逐个登记）；导出
  认宿主接口面（非 static 全局与资源、
  cbuffer/tbuffer、struct/class/interface/
  enum/typedef/namespace、main 与 *Main 入口
  函数）。字段/局部变量/参数/枚举成员不登记
  定义，函数签名可跨行，属性行不占定义行号。
  `#include "path"` 整文件包含登记导入边
  （相对路径按本文件目录解析候选），
  `#include <path>` 无包含搜索路径映射
  external；其余预处理行不算引用。`//`、
  `/* */` 注释整段剥离不误报；函数调用计
  调用，变量/类型用法计引用，内建类型/函数
  与语义名不计；`inspect code` 收
  `.hlsl`/`.hlsli`。
- Metal（第 444 批，跨语言第五十六步）：
  `.metal` 顶层定义解析 struct/class（class）/
  enum（enum）/namespace（class，内含定义同收）/
  函数（function，原型与定义同口径，kernel/
  vertex/fragment 入口导出）/typedef 与 using
  别名（type，using namespace 不登记）/全局变量
  与 texture/sampler 资源（const，含 constexpr
  sampler 构造式）/#define 宏名（const），同名
  同 kind 只登记首个（重载不逐个登记）；导出认
  宿主接口面（非 static 全局与资源、struct/
  class/enum/typedef/using/namespace、kernel/
  vertex/fragment 入口函数）。字段/局部变量/
  参数/枚举成员不登记定义，函数签名可跨行，
  device/constant/threadgroup 地址空间与
  [[属性]] 标注不占定义。`#include "path"` 整
  文件包含登记导入边（相对路径按本文件目录解析
  候选），`#include <path>`（如 metal_stdlib）
  无包含搜索路径映射 external；其余预处理行
  不算引用。`//`、`/* */` 注释整段剥离不误报；
  函数调用计调用，变量/类型用法计引用，内建
  类型/函数与属性名不计；`inspect code` 收
  `.metal`。
- WGSL（第 445 批，跨语言第五十七步）：
  `.wgsl` 顶层定义解析 struct（class）/alias
  （type）/fn（function，@vertex/@fragment/
  @compute 入口导出）/const·override·
  var<地址空间> 全局（const，override 与
  uniform/storage/@binding 绑定导出，
  workgroup/private/const 不导出），同名同
  kind 只登记首个。字段/局部变量/参数不登记
  定义，函数签名可跨行，@属性（可独立成行）
  不占定义。WGSL 无 import/include 标准语法，
  不登记导入边；enable/requires/diagnostic
  指令行不算引用。`//` 与可嵌套 `/* */`
  注释整段剥离不误报；函数调用计调用，变量/
  类型用法计引用，内建类型/函数与属性名不计；
  `inspect code` 收 `.wgsl`。
- Slang（第 446 批，跨语言第五十八步）：
  `.slang` 顶层定义解析 struct/class（class，
  含泛型）/interface（interface）/enum（enum）/
  namespace（class，内含定义同收）/cbuffer·
  tbuffer 块（class）/函数（function，含泛型，
  [shader("...")] 入口与 main/*Main 导出）/
  typedef（type）/全局变量含 ParameterBlock/
  Texture/Sampler 资源（const，static 不导出）/
  #define 宏名（const），同名同 kind 只登记
  首个。字段/局部变量/参数/接口方法不登记
  定义，函数签名可跨行，[属性]（可独立成行）
  不占定义。`import Name;` 模块导入登记导入
  边（无模块搜索路径映射 external），
  `#include "path"` 按本文件目录解析候选、
  `#include <path>` external，`module Name;`
  声明行不算引用。`//`、`/* */` 注释整段
  剥离不误报；函数调用计调用，变量/类型
  用法计引用，内建类型/函数与属性名不计；
  `inspect code` 收 `.slang`。
- CUDA（第 448 批，跨语言第五十九步）：
  `.cu`/`.cuh` 按 C++ 口径解析顶层定义
  struct/class（class）/enum（enum）/namespace
  （class，内含定义同收）/函数（function，含
  模板，__global__ kernel、__device__/__host__
  函数同登记）/typedef·using（type）/全局变量
  含 __constant__/__managed__（const，static
  不导出）/#define 宏名（const），同名只登记
  首个。执行/内存空间限定符与
  __launch_bounds__(...) 不占定义，字段/局部
  变量（含 __shared__）/参数不登记定义，函数
  签名可跨行。`#include "path"` 按本文件目录
  解析候选、`#include <path>`（如
  cuda_runtime.h）external。`//`、`/* */`
  注释整段剥离不误报；函数调用与 kernel 启动
  `name<<<grid, block>>>(...)`（含模板
  `name<T><<<...>>>`）计调用，变量/类型用法
  计引用，限定符与内建不计；`inspect code`
  收 `.cu`/`.cuh`。
- OpenCL（第 449 批，跨语言第六十步）：
  `.cl` 按 C 口径解析顶层定义 struct/union
  （class）/enum（enum）/函数（function，
  __kernel 入口与辅助函数同登记）/typedef
  （type）/全局变量含 __constant__（const，
  static 不导出）/#define 宏名（const），同名
  只登记首个。kernel/地址空间限定符
  （__kernel/__global/__local/__constant__/
  __private 等）与 __attribute__((...)) 不占
  定义，裸 kernel 只认声明首词；字段/局部
  变量（含 __local）/参数不登记定义，函数
  签名可跨行。`#include "path"` 按本文件目录
  解析候选、`#include <path>` external。
  `//`、`/* */` 注释整段剥离不误报；函数
  调用计调用，变量/类型用法计引用，限定符
  与内建不计；`inspect code` 收 `.cl`。
- ISPC（第 450 批，跨语言第六十一步）：
  `.ispc` 按 C 口径解析顶层定义 struct/union
  （class）/enum（enum）/函数（function，
  export 入口、task 函数与辅助函数同登记）/
  typedef（type）/全局变量含 uniform（const，
  static 不导出）/#define 宏名（const），同名
  只登记首个。export/uniform/varying/task/
  noinline 限定符不占定义；字段/局部变量/
  参数不登记定义，函数签名可跨行。
  `#include "path"` 按本文件目录解析候选、
  `#include <path>` external。`//`、`/* */`
  注释整段剥离不误报；函数调用与 launch
  目标计调用，变量/类型用法计引用，foreach/
  sync 构造与 programIndex 等内建不计；
  `inspect code` 收 `.ispc`。
- Modelica（第 451 批，跨语言第六十二步）：
  `.mo` 解析 package/model/class/record/block/
  connector（class）/function（function）/type
  （type）定义，partial/encapsulated/final/
  operator/expandable/pure/impure 前缀不占定义
  名，短类定义（type V = Real(...);）同登记；
  顶层定义导出、嵌套（含 protected 段）不导出，
  同名同 kind 按作用域路径区分只登记首个。
  组件/变量/参数声明不登记定义。`import A.B.C;`
  / `import alias = A.B.C;` 登记导入边（无包
  目录映射 external），`within` 行不算引用。
  `//`、`/* */` 注释与字符串整段剥离不误报；
  extends 基类与组件类型计引用，函数调用计
  调用，connect/der 等内建不计；`inspect code`
  收 `.mo`。
- OpenSCAD（第 452 批，跨语言第六十三步）：
  `.scad` 解析 module（class）/function
  （function）定义与顶层变量赋值（const）；
  嵌套 module/function（花括号深度 >0）登记
  但不导出，顶层导出，同名同 kind 只登记
  首个。$fn 等 $ 特殊变量、参数、let/for
  变量不登记定义。`include <path>;` /
  `use <path>;` 登记导入边（整文件导入、
  无名字清单，不猜搜索路径 external），
  导入行不算引用。`//`、`/* */` 注释与
  字符串整段剥离不误报；模块例化与函数
  调用计调用，变量用法计引用，cube/echo/
  sin 等内建不计；`inspect code` 收 `.scad`。
- Cadence（第 453 批，跨语言第六十四步）：
  `.cdc` 解析 contract/struct/resource
  （class）/contract interface（interface）/
  enum（enum）/event 与类型内 fun（method）/
  顶层 fun（function）/let·var 字段与顶层
  常量（const）定义，同名同 kind 只登记首个；
  access(all)/pub 导出，access(self) 等不
  导出，无修饰顶层导出。花括号帧栈区分声明
  层与函数体，函数内局部 let/var 不登记。
  `import Name from 0x地址` /
  `import Name from "path"` 登记导入边（不猜
  地址/路径映射本地文件 external，specifier
  记来源原文），导入行不算引用。`//`、
  `/* */` 注释与字符串整段剥离不误报；函数
  调用计调用，类型名用法计引用，成员调用
  `obj.f()` 成员名与命名实参标签不计，
  panic/log/UFix64 等内建不计；
  `inspect code` 收 `.cdc`。
- Sway（第 454 批，跨语言第六十五步）：
  `.sw` 解析 struct（class）/enum（enum）/
  trait·abi（interface）/impl 与 trait·abi
  内 fn（method）/顶层 fn（function）/const
  与 struct 字段、storage·configurable 变量
  （const）/type 别名（type）定义，同名同
  kind 只登记首个；pub 导出，abi/trait 方法
  与 configurable 变量导出，其余不导出。
  花括号帧栈区分声明层与函数体，函数内
  局部 let 不登记，enum 变体不登记。
  `use a::b::{c, d};` / `pub use`（再导出）/
  `mod helper;` 登记导入边（不猜 Forc.toml
  模块树映射本地文件 external，specifier
  记路径原文），导入行不算引用。`//`、
  `/* */` 注释与字符串整段剥离不误报；函数
  调用计调用，类型名用法计引用，成员调用
  `obj.f()` 成员名与结构体初始化字段标签
  不计（`storage.counter` 照计），
  log/Identity/u64 等内建不计；
  `inspect code` 收 `.sw`。
- Clarity（第 455 批，跨语言第六十六步）：
  `.clar` 解析 define-constant/data-var/map/
  fungible·non-fungible-token（const）/
  define-trait（interface，块内方法签名
  method）/define-public·read-only
  （function 导出）/define-private（function
  不导出）定义，同名同 kind 只登记首个；
  let 局部与缩进 define 不登记，定义行参数
  名不算引用。`(use-trait alias .c.t)` /
  `(impl-trait .c.t)` 登记导入边（不猜
  Clarinet/合约地址映射本地文件 external，
  specifier 记来源原文），导入行不算引用。
  `;;` 注释与字符串整段剥离不误报；函数
  调用 `(name args)` 与 `contract-call?`
  目标函数名计调用（被调名纳入 watched，
  跨文件 callersOf 不断链），变量用法计
  引用，tuple 键标签 `{key: value}` 与
  `.contract` 合约名不计，tx-sender/
  var-get/uint 等内建不计；
  `inspect code` 收 `.clar`。
- Racket（第 456 批，跨语言第六十七步）：
  `.rkt` 解析顶格 `(define (name args) ...)`
  与 `(define name (lambda ...))`（function）/
  `(define name value)`（const）/`(struct name
  (fields))`·`(define-struct ...)`（class）/
  `(define-syntax-rule (name ...) ...)`·
  `(define-syntax name ...)`（function）定义，
  同名同 kind 只登记首个；导出认
  `(provide ...)` 清单 / `(all-defined-out)`
  （无 provide 不导出），let 局部、缩进 define
  与参数/字段名不登记。`(require racket/list
  "util.rkt" (only-in mod name...) (rename-in
  mod [old new]) (prefix-in pre: mod))` 登记
  导入边（相对字符串按本文件目录解析本地
  文件，裸模块路径无包映射 external），
  `#lang` 行与 require/provide 形式不算引用。
  `;`/`#| |#` 注释与字符串整段剥离不误报；
  函数调用 `(name args)` 计调用，变量用法计
  引用，引号符号 `'name`、`#:keyword` 与
  displayln/lambda 等内建不计；
  `inspect code` 收 `.rkt`。
- Scheme（第 457 批，跨语言第六十八步）：
  `.scm`/`.ss` 解析顶格 `(define (name args)
  ...)` 与 `(define name (lambda ...))`
  （function）/`(define name value)`（const）/
  `(define-record-type name (ctor fields...)
  pred ...)`（class）/`(define-syntax-rule
  (name ...) ...)`·`(define-syntax name ...)`
  （function）/`(define-library (foo bar) ...)`
  （class，末段名）定义，同名同 kind 只登记
  首个；导出认 `(export ...)` 清单（含
  define-library 内缩进 export 与 rename，
  无 export 不导出，define-library 本身导出），
  let 局部、缩进 define 与参数/字段名不登记。
  `(import (scheme base) (only (srfi 1) fold)
  (rename (acme util) (old new)) (prefix
  (acme text) txt:))` 登记导入边（库名各段
  以 / 连记 specifier，无库搜索路径映射
  external），`(load "helper.scm")` /
  `(include ...)` 相对字符串按本文件目录
  解析本地文件，import/export/load 形式不算
  引用。`;`/`#| |#` 注释与字符串整段剥离
  不误报；函数调用 `(name args)` 计调用，
  变量用法计引用，引号符号 `'name`、字符
  字面量 `#\a` 与 display/lambda 等内建不计；
  `inspect code` 收 `.scm`/`.ss`。
- Common Lisp（第 458 批，跨语言第六十九步）：
  `.lisp`/`.lsp` 解析顶格 `(defun/defmacro/
  defgeneric name ...)`（function）/`(defmethod
  name ...)`（method）/`(defvar/defparameter/
  defconstant *name* ...)`（const）/`(defclass/
  defstruct/define-condition name ...)`（class）/
  `(deftype name ...)`（type）/`(defpackage
  :name ...)`（class，包名）定义，同名同 kind
  只登记首个；导出认 defpackage 的
  `(:export ...)` 与 `(export ...)` 清单
  （无清单不导出，defpackage 本身导出），缩进
  定义与参数名不登记。`(ql:quickload :x)` /
  `(asdf:load-system "x")` / `(require :x)` /
  `(use-package :x)` 登记外部导入边，
  defpackage 的 `(:import-from :acme :helper)`
  登记导入名，`(load "helper.lisp")` 相对
  字符串按本文件目录解析本地文件，导入/导出
  形式不算引用。`;`/`#| |#` 注释与字符串
  整段剥离不误报；函数调用 `(name args)` 计
  调用，变量用法与 `#'name` 计引用，引号符号
  `'name`、关键字 `:name`、包限定成员
  `pkg:name` 与 funcall/lambda 等内建不计；
  `inspect code` 收 `.lisp`/`.lsp`（`.cl`
  已属 OpenCL）。
- Emacs Lisp（第 459 批，跨语言第七十步）：
  `.el` 解析顶格 `(defun/defmacro/defsubst/
  cl-defun/cl-defmacro/define-inline name ...)`
  （function）/`(cl-defmethod/defmethod
  name ...)`（method）/`(defvar/defvar-local/
  defconst/defcustom name ...)`（const）/
  `(defclass/cl-defstruct/define-derived-mode/
  define-minor-mode/define-globalized-minor-mode/
  defgroup name ...)`（class）/`(cl-deftype/
  deftype name ...)`（type）/`(defalias 'name
  ...)`（function）/`(provide 'feature)`
  （class，feature 名）定义，同名同 kind 只
  登记首个，名字可含 `/` 与 `-`
  （`acme/increment`）；缩进定义与参数名不
  登记。导出：有顶格 `(provide 'feature)`
  时顶格定义全导出（provide 本身恒导出），
  无 provide 时仅 `;;;###autoload` cookie
  紧邻前一行的定义导出。`(require 'feature)`
  登记外部导入边（specifier 记 feature、无
  load-path/feature 映射不猜本地文件、
  names 为空）；`(require 'feature "file")`
  specifier 仍记 feature、resolvedFile 按
  字符串路径解析；`(load "file")`/
  `(load-file "file")` specifier 记字符串；
  `(autoload 'name "file" ...)` 登记导入名。
  字符串路径口径：`.el` 后缀按本文件目录
  解析（裸名按 `./` 处理），无后缀补 `.el`
  后解析，其余后缀与绝对路径不猜、external。
  导入/导出形式与 autoload cookie 行不算
  引用。`;` 注释与字符串整段剥离不误报；
  函数调用 `(name args)` 计调用，变量用法
  与 `#'name` 计引用，引号符号 `'name`、
  准引用 `` `name ``、关键字 `:name`、字符
  字面量 `?a`/`?\n` 与 lambda/let/setq/
  message/format 等内建不计；`inspect code`
  收 `.el`。
- Fennel（第 460 批，跨语言第七十一步）：
  `.fnl` 解析顶格 `(fn/lambda/λ name
  [params] ...)` 与 `(macro name [params]
  ...)`（function，name 可为多重符号
  `M.foo`/`M:foo`，登记末段、字段定义
  导出）/`(local/var/global name value)`
  （const，value 为匿名 fn/lambda/λ/`#(...)`
  时 function）/解构 `(local {: a :b c}
  ...)`·`(local [x y] ...)`（逐名 const）
  定义，同名同 kind 只登记首个；缩进定义
  与参数名不登记。导出认文件末尾顶格表
  字面量（模块返回表，`{: name}` 简写与
  `{:key name}` 值名，嵌套表内不算）、
  末尾裸模块表符号、多重符号字段定义与
  global 定义。`(require :mod)` /
  `(require "mod")` / `(include :mod)` /
  `(require-macros :mod)` 登记导入边（无
  fennel.path 搜索路径映射不猜本地文件，
  external、resolvedFile 为 null），
  `(local name (require ...))` 登记本地名、
  解构绑定登记解构名，`(import-macros
  {: name} :mod)` 登记宏名；导入形式不算
  引用。`;` 注释、字符串与 `[[ ]]` 长
  字符串整段剥离不误报；函数调用
  `(name args)` 计调用，变量用法计引用，
  多重符号基名 `util.setup`/`M.render`
  计引用不算调用、成员名不计，关键字
  `:name`、引号符号 `'name`、准引用
  `` `name `` 与 fn/let/set/print/table 等
  内建不计；`inspect code` 收 `.fnl`。
- Janet（第 461 批，跨语言第七十二步）：
  `.janet` 解析顶格 `(defn/defn-/defmacro/
  defmacro- name [params] ...)`（function）/
  `(def/def-/var/var-/defglobal/defdyn name
  value)`（const，value 为匿名 `(fn
  [params] ...)` 或 `|( ...)` 短函数时
  function）/解构 `(def {:a a} ...)`·
  `(def [x y] ...)`（逐名 const）定义，
  同名同 kind 只登记首个；缩进定义与参数
  名不登记。导出认默认公开，`-` 后缀形式
  与 `:private` 元数据不导出。`(import
  ./helper :as h)` / `(import spork/json)`
  / `(use ./shared)` / `(require "mod")` /
  `(dofile "file")` 登记导入边：相对路径
  按本文件目录解析本地 `.janet` 文件（无
  后缀补 `.janet`），裸模块路径无
  JANET_PATH 搜索映射不猜、external；
  `:as` 别名与 `:only` 清单登记名字，无
  选项 import 登记模块末段，`:prefix` 与
  use 整环境不逐名登记，`(def name
  (require ...))` 登记本地名；导入形式不
  算引用。`#` 注释、字符串与反引号长字符
  串整段剥离不误报；函数调用 `(name
  args)` 计调用，变量用法计引用，模块限
  定基名 `helper/run` 计引用不算调用、成
  员名不计，关键字 `:name`、引号符号
  `'name`、准引用 `~name` 与
  defn/let/print/string 等内建不计；
  `inspect code` 收 `.janet`。
- Hy（第 462 批，跨语言第七十三步）：
  `.hy` 解析顶格 `(defn/defn/a/defmacro/
  defreader [装饰器] name [params] ...)`
  （function）/`(defclass [装饰器] Name
  [基类] ...)`（class，块内缩进 defn
  按 method）/`(setv/setx name value)`
  （const，value 为匿名 `(fn [params]
  ...)` / `(fn/a ...)` 时 function）/
  解构 `(setv [a b] ...)`（逐名 const）
  定义，同名同 kind 只登记首个；函数内
  缩进定义与参数名不登记。导出认
  `(export [name ...])` 清单，无清单按
  Python 约定下划线前缀不导出。`(import
  .helper [a [b :as c]])` / `(import
  ..pkg.mod)` / `(import mod :as alias)`
  / `(require .macros [macro])` 登记导入
  边：相对导入（前导点）按本文件目录
  解析本地 `.hy` 文件，裸模块无 Python
  sys.path 搜索映射不猜、external；裸
  import 登记首段名，`:as` 别名与方括
  号清单逐名登记，`*` 整模块不逐名登
  记；导入/导出形式不算引用。`;` 注释、
  字符串与括号字符串 `#[[ ... ]]` 整段
  剥离不误报；函数调用 `(name args)` 计
  调用，变量用法计引用，属性基名
  `util.setup` 计引用不算调用、成员名不
  计，关键字 `:name`、引号符号 `'name`、
  准引用与 defn/let/print/len 等内建不
  计；`inspect code` 收 `.hy`。
- 状态 `toState` / `fromState` 往返校验（版本、重复文件、哈希形状）。

## 口径与限制

- 支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy，其余扩展名明示拒绝；单文件 256KiB、
  索引 5000 文件上限，超限拒绝不截断冒充完整。
- 正则启发式（不引 tree-sitter），宁可少报不可错报；引用归属的
  enclosing 定义按同文件最近前置函数/方法/类近似，`callersOf`
  结果带 `approximate: true` 明示，不冒充 AST 精确作用域。
- 残余：工具/网关接线、落盘增量监听、跨语言其余（Carp 等）、Hy 的 Python sys.path 搜索路径映射解析本地文件、setv 多对赋值与属性赋值定义登记、参数/局部变量同名遮蔽、成员调用引用（`obj.method()` 成员名不计）、Janet 的 JANET_PATH 搜索路径映射解析本地文件、元数据表 `{:private true}` 导出判定、参数/局部变量同名遮蔽、成员调用引用（`mod/name` 成员名不计）、Fennel 的 fennel.path 搜索路径映射解析本地文件、set/tset 字段赋值定义登记、参数/局部变量同名遮蔽、成员调用引用（`obj.method()`/`obj:method()` 成员名不计）、Emacs Lisp 的 load-path/feature 映射解析本地文件、require 导入名登记（跨文件引用靠 autoload 名与同文件定义纳入 watched）、参数/局部变量同名遮蔽、Common Lisp 的 ASDF/Quicklisp 系统映射解析本地文件、setf 函数名与槽位访问器定义登记、参数/局部变量同名遮蔽、Scheme 的库搜索路径映射解析本地文件、define-library begin 内定义登记、define-values 多值与 record 构造器/访问器定义登记、参数/局部变量同名遮蔽、Racket 的包/集合路径映射解析本地文件、module+ 子模块内定义登记、define-values 多值与 class 方法定义登记、参数/局部变量同名遮蔽、Clarity 的 Clarinet/合约地址映射解析本地文件、tuple 键名与变量同名遮蔽（`(get key ...)` 照计）、参数/局部变量同名遮蔽、Sway 的 Forc.toml 模块树映射解析本地文件、enum 变体定义登记、参数/局部变量同名遮蔽、成员调用引用（`obj.f()` 成员名不计）、Cadence 的地址/合约映射解析本地文件、entitlement 与枚举 case 定义登记、参数/局部变量同名遮蔽、成员调用引用（`obj.f()` 成员名不计）、OpenSCAD 的 include/use 搜索路径映射解析本地文件、$ 特殊变量作用域、参数/局部变量同名遮蔽、children 细节、Modelica 的包目录映射解析本地文件、replaceable/redeclare 与 constrainedby 细节、枚举字面量定义登记、参数/局部变量同名遮蔽、成员调用引用（`obj.f()` 成员名不计）、ISPC 的包含搜索路径映射解析本地文件、export 与非 export 函数导出区分、foreach 迭代变量作用域、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、OpenCL 的包含搜索路径映射解析本地文件、sub-group 与 pipe/image 引用细节、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、CUDA 的包含搜索路径映射解析本地文件、动态并行与 cooperative groups 细节、texture/surface 引用细节、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、Slang 的模块搜索路径映射解析本地文件、泛型约束与 extension/property 细节、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、WGSL 的宿主绑定组映射解析本地文件、预处理/模板拼接、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、Metal 的包含搜索路径映射解析本地文件、模板与类方法细节、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、HLSL 的包含搜索路径映射解析本地文件、technique/pass 与类方法细节、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、GLSL 的包含搜索路径映射解析本地文件、subroutine 与接口块细节、宏展开、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、WebAssembly 的宿主模块映射解析本地文件、参数/局部变量同名遮蔽、块标签作用域、组件模型（component）与 GC 类型细节、Assembly 的链接器/包含搜索路径映射解析本地文件、宏实参同名遮蔽、局部标签作用域、成员式限定名细节、Pascal 的单元搜索路径映射解析本地文件、重载区分、运算符符号名与 exports 清单、参数/局部变量同名遮蔽、成员调用引用（`w.Render()` 成员名不计）、COBOL 的 copybook 搜索路径映射解析本地文件、固定格式序号区与 73 列后注释区解析、数据项定义登记、参数/局部变量同名遮蔽、成员式限定名细节、Fortran 的 .mod/模块目录映射解析本地文件、固定格式（.f/.for）解析、子程序重载区分、参数/局部变量同名遮蔽、成员调用引用（`p%render()` 成员名不计）、Ada 的 GNAT 工程/源码目录映射解析本地文件、子程序重载区分、枚举字面量定义登记、参数/局部变量同名遮蔽、记录组件访问引用细节、VHDL 的库映射解析本地文件、子程序重载区分、枚举字面量定义登记、参数/局部变量同名遮蔽、记录字段访问引用细节、SystemVerilog 的包映射解析本地文件、参数/局部变量同名遮蔽、成员调用引用（`obj.method()` 成员名不计）、Yul 的参数/局部变量同名遮蔽、成员式标识符细节、Huff 的 remapping/包映射解析本地文件、标签定义登记、宏实参同名遮蔽、Fe 的包/模块目录映射解析本地文件、字段/枚举变体定义登记、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、Vyper 的包映射解析本地文件、字段/成员定义登记、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、Noir 的 Nargo 包/模块目录映射解析本地文件、字段定义登记、参数/局部变量同名遮蔽、成员调用引用（`v.render()` 成员名不计）、Tact 的 @stdlib 包映射解析本地文件、字段/存储变量定义登记、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、Cairo 的 Scarb 包/模块目录映射解析本地文件、宏定义与展开、字段/枚举变体定义登记、参数/局部变量同名遮蔽、成员调用引用、Move 的 Move.toml 包/地址映射解析本地文件、spec/schema 语义、`use fun` 方法别名解析、字段/枚举变体定义登记、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、Solidity 的 remapping/包映射解析本地文件、构造器定义登记、运算符与 using 绑定细节、参数/局部变量同名遮蔽、成员调用引用（`w.render()` 成员名不计）、F# 的项目/程序集映射解析本地文件、构造器定义登记、运算符与活动模式 let、参数/局部变量同名遮蔽、实例成员调用引用（`w.Render()` 成员名不计）、Elm 的 elm.json 源码目录映射解析本地文件、构造器定义登记、运算符 exposing 清单、参数/局部变量同名遮蔽、限定成员调用引用（`Html.text` 成员名不计）、PureScript 的 spago/包配置源码目录映射解析本地文件、构造器定义登记、运算符别名（infix 声明）、参数/局部变量同名遮蔽、限定成员调用引用（`Map.lookup` 成员名不计）、ReScript 的 bsconfig/rescript.json 源码目录映射解析本地文件、构造器定义登记、JSX 组件与属性细节、参数/局部变量同名遮蔽、模块成员调用引用（`Belt.List.map` 成员名不计）、Gleam 的 gleam.toml 包/模块目录映射解析本地文件、构造器定义登记、记录更新与字段访问函数细节、参数/局部变量同名遮蔽、模块成员调用引用（`list.map` 成员名不计）、
  Haxe 的 classpath/haxelib 包映射解析本地文件、宏与 `$type`/`$v` 重化细节、条件编译求值、属性访问器 get/set 细节、成员调用引用（`w.render()` 成员名不计）、
  Odin 的集合路径映射解析本地文件、using 嵌入字段细节、条件编译求值、成员调用引用（`w.count` 成员名不计）、
  V 的 v.mod/模块目录映射解析本地文件、运算符重载、comptime 块内定义细节、条件编译求值、C 互操作 `fn C.name` 声明、成员调用引用（`w.render()` 成员名不计）、
  D 的 dub 包映射解析本地文件、mixin 模板实例化细节、字符串 mixin、条件编译求值、成员/UFCS 调用引用（`w.render()` 成员名不计）、
  Crystal 的 shard 映射解析本地文件、require glob 展开、可见性段追踪、运算符 def、字符串插值洞内引用、成员调用引用（`w.render()` 成员名不计）、
  Nim 的 Nimble 包路径解析本地文件、标识符风格不敏感
  （大小写/下划线等价）口径、when 块内缩进定义、
  运算符 proc、引号模块名、成员/UFCS 调用引用
  （`w.render()` 成员名不计）、.nims/.nimble 文件、
  Zig 的 build.zig 包映射解析本地文件、comptime 类型
  工厂内定义细节、字段/枚举成员定义、参数/局部变量同名
  遮蔽、成员调用引用（`w.render()` 成员名不计）、
  Groovy 的源码根/Grape 依赖解析本地文件、GString 与
  slashy 插值洞内引用、命令位置 slashy 字符串、引号
  方法名、小写类型名、参数/局部变量同名遮蔽、
  PowerShell 的模块路径（PSModulePath）解析本地文件、
  .psd1 模块清单、workflow/configuration（DSC）、
  字符串插值洞内引用、动态调用（`& $name`/Invoke-Expression）、
  参数/局部变量同名遮蔽、花括号深度近似（`@{}`/`${}` 扰动）、
  Shell 的 PATH/source 动态路径解析本地文件、`export -f`
  清单收窄、双引号与 `$()` 插值洞内引用、eval/间接展开
  `${!name}`、局部变量同名遮蔽、花括号深度近似
  （`${var}`/`{a,b}` 扰动顶层判定）、
  Perl 的 @INC 映射解析本地文件、@EXPORT 清单收窄、多行
  qw 清单、Moose/Moo 其余构造、字符串插值洞内引用、
  AUTOLOAD/符号表动态定义、局部变量同名遮蔽、
  C++ 的编译数据库/include 路径解析本地文件、模板实参/
  特化、运算符重载名、lambda 捕获与参数细节、using 声明
  来源解析、friend 定义、局部变量同名遮蔽、
  C 的 include 路径解析本地文件、条件编译求值（#ifdef 块内
  定义照登记）、K&R 函数定义、函数指针返回类型、枚举值/
  结构体字段定义、宏 include、局部变量同名遮蔽、
  Julia 的 Project.toml/Manifest 包映射解析本地文件、运算符
  定义、@enum 值、字符串插值洞内引用、限定成员名
  （`Helpers.helper` 的 helper 不计）、多行 using/export
  清单、参数/局部变量同名遮蔽、
  R 的包库路径解析本地文件、NAMESPACE 导出清单/roxygen
  @export、S3 方法与普通点名函数区分、box::use 与
  import::from、反引号名、右赋值、参数/局部变量同名遮蔽、
  pkg::helper 成员名（不计）、
  OCaml 的 dune/opam 库映射解析本地文件、.mli 接口文件、
  module struct 内缩进定义、构造器/记录字段、functor 参数、
  PPX 扩展内引用、限定成员名（`Helpers.helper` 的 helper
  不计）、注释内字符串嵌套近似、
  Clojure 的 deps.edn/Leiningen classpath 解析本地文件、
  .cljs/.cljc、#_ 丢弃形式、defrecord 方法实现、绑定/参数
  名同名误报、命名空间限定成员名（`bar/helper` 的 helper
  不计）、
  Haskell 的 Cabal/Stack 包映射解析本地文件、data 构造器/
  记录字段、instance 方法实现、运算符定义、准引用
  （QuasiQuotes）、限定成员名（`Map.lookup` 的 lookup 不计）、
  Erlang 的 rebar3/OTP 应用映射解析本地文件、多行函数头、
  记录字段、宏展开、远程调用成员名（`mod:helper()` 不计）、
  Elixir 的 Mix 项目映射解析本地文件、defimpl/结构体字段、
  字符串插值洞内引用、远程调用成员名（`Mod.helper()` 不计）、
  Lua 的 package.path 解析本地文件、元表/类模拟、表字段函数、
  字符串调用参数、点/冒号成员调用引用（`w.render()`/
  `w:render()` 成员名不计）、
  Dart 的 pubspec 包映射解析本地文件、枚举值、字段/属性细节、
  字符串插值洞内引用、点方法与级联调用引用（`w.render()`、
  `w..render()` 成员名不计）、
  Scala 的构建工具包映射解析本地文件、枚举 case、extension
  块内细节、跨行花括号导入、字符串插值洞内引用、点方法调用
  引用（`w.render()` 成员名不计）、
  Swift 的模块映射解析本地文件、枚举 case、实例属性/下标细节、
  字符串插值洞内引用、点方法调用引用（`w.render()` 成员名不计）、
  Ruby 的 $LOAD_PATH/gem 解析本地文件、private/protected
  可见性段追踪、define_method/alias、字符串插值洞内引用、
  正则字面量剥离、点方法调用引用（`w.render()` 成员名不计）、
  PHP 的 Composer autoload 解析本地文件、枚举 case、属性/
  构造器提升参数、`define()` 常量、字符串插值洞内引用、
  点方法/静态成员调用引用（`$w->render()`、`Util::helper()`
  成员名不计）、函数/类名大小写不敏感口径、
  C# 的项目引用解析本地文件、命名空间直写类型引用（普通 using
  不登记本地名，跨文件直写类型名不在本文件 watched 集内）、
  枚举成员、属性/事件/索引器/
  运算符、插值字符串洞内引用、点方法调用引用（`w.Render()`
  成员名不计）、
  Kotlin 的源码根解析本地文件、枚举条目、次构造器、属性访问器、
  字符串模板内引用、点方法调用引用（`w.render()` 成员名不计）、
  Go 的 go.mod 模块名解析本地包、type/const/var 分组块内条目、
  接收者/包限定方法调用引用（`s.Method()`、`util.Helper()` 不计）、
  Rust 的 Cargo/mod 树解析本地文件、内联 mod 内定义、trait 关联项、
  `#[macro_export]` 导出标记、点方法调用引用（`w.render()` 不计）、
  Java 的源码根解析本地文件、枚举常量、注解元素默认值、点方法
  调用引用（`w.render()`、`Util.helper()` 成员名不计）、
  package.json exports/tsconfig 字段解析、pnpm 软链布局、
  非字面量动态导入、类型级引用未做。
