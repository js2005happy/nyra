// src/sheetCalc.ts — 第 145 批：电子表格公式求值子集 + 透视汇总
// （缺口第二梯队办公）。
//
// 此前 officeEdit 只读公式原文与缓存值、不重算，改了输入格后
// 公式结果仍是旧缓存。本模块补本地求值：四则/幂/百分/拼接/
// 比较、单元格与区域引用（含跨表）、SUM/AVERAGE/COUNT/COUNTA/
// MIN/MAX/IF（惰性分支），循环引用明示报错带链。第 349 批扩
// 函数子集：逻辑 AND/OR/NOT/XOR/TRUE/FALSE、错误处理
// IFERROR/IFNA/NA/ISERROR/ISNA/ISBLANK/ISNUMBER/ISTEXT/
// ISLOGICAL（IFERROR/IFNA 惰性回退，循环引用不被吞）、数值
// ABS/INT/ROUND/ROUNDUP/ROUNDDOWN/MOD/POWER/SQRT/COUNTBLANK、
// 文本 LEN/LEFT/RIGHT/MID/UPPER/LOWER/TRIM/CONCAT/TEXTJOIN/
// VALUE/EXACT/REPT/FIND（按 Unicode 码点计数）。第 351 批加
// 条件聚合 COUNTIF/SUMIF/AVERAGEIF 与 COUNTIFS/SUMIFS/
// AVERAGEIFS/MINIFS/MAXIFS（条件认比较符前缀、文本通配
// * ? 与 ~ 转义、"=" 空格、"<>" 非空；SUMIF 求和区按条件区
// 尺寸自左上角锚定扩区，IFS 各区尺寸须一致）。第 352 批加
// 查找引用 INDEX/MATCH/VLOOKUP/HLOOKUP/XLOOKUP/XMATCH
// （精确同类型才等、文本通配、近似取最接近者重复取末位、
// 命中空格回 0、整行/多列溢出明示不支持、XLOOKUP 回退惰性）。
// 第 353 批加日期/时间 DATE/TIME/YEAR/MONTH/DAY/HOUR/MINUTE/
// SECOND/WEEKDAY/WEEKNUM/ISOWEEKNUM/EDATE/EOMONTH/DATEDIF/
// DATEVALUE/TIMEVALUE/NETWORKDAYS/WORKDAY（Excel 1900 日期
// 系统，含假闰日 1900-02-29 序列 60；DATEVALUE 只认年月日
// 在前的写法，月/日/年歧义写法不猜）。第 356 批补 LOOKUP 向量/数组式与
// NETWORKDAYS.INTL/WORKDAY.INTL（周末认数字代码 1–7/11–17
// 与七位 0/1 字符串，周一至周日）/YEARFRAC（basis 0–4：
// 美式/欧式 30/360、实际/实际按年分段、实际/360、实际/365，
// 开始晚于结束时交换）。
// 第 354 批加 TEXT 格式码与 FIXED/DOLLAR（正/负/零/文本
// 四段、0/#/? 占位、千分位与尾随逗号缩放、百分号、科学
// 计数、引号字面量、日期/时间码与 [h]/[m]/[s] 累计时长、
// AM/PM；DBNum 明示 #VALUE! 不猜，月/星期名英文）。第 358
// 批补 TEXT 条件段（段首 [>100] 一类，最多两条件 + else 段
// + 文本段，负号须在格式里明写、无 else 且不命中明示报错）
// 与分数格式（# ?/? 带分数、?/? 假分数、# ?/8 固定分母，
// 分母位数决定逼近上限）。第 361 批补 TEXT 区域语言
// （[$-804] 一类 LCID 区域码定月/星期名与 AM/PM，
// [$¥-804] 货币符号与区域码并存；认不出的区域码明示
// #VALUE! 不猜，[$-x-sysdate] 系统区域未知按英文）。第 363
// 批补 TEXT 区域分隔符：区域码同时定小数点/千分位（德/法/
// 西/意/葡/荷/俄/波/瑞/土小数逗号，千分位点或空格；中/英/
// 日/韩小数点、千分位逗号），格式串里的 . 与 , 仍是规范
// 语法、只换输出分隔符；日期段小数秒同理。第 437 批扩
// 区域表：捷/丹/希/芬/匈/挪/乌/越/印尼/马来十区域，
// 及 de-CH/AT、fr-BE/CA/CH、it-CH、nl-BE、pt-PT、
// zh-HK/MO/SG、en-NZ/IE/ZA 地区变体别名（名字同语言，
// 分隔符按地区，瑞士千分位撇号）。第 365 批加定义名
// （工作簿级与表级作用域，表级优先于工作簿级；定义可为常量/
// 单格/区域/表达式，区域定义保留行列尺寸供 INDEX/VLOOKUP/
// 条件聚合用，Sheet!Name 限定引用认，名字循环报 #CYCLE!；
// xlsx 的 workbook.xml definedNames 由 officeEdit 解析传入，
// _xlnm. 内置名跳过）。第 369 批加整列/整行引用求值
// （A:B、$1:$2、表名!A:B、'表 名'!1:2）：只展开到目标表
// 已用范围（范围外全是空格，聚合/查找/条件聚合结果与
// 全展开一致），INDEX/VLOOKUP/HLOOKUP 越过已用范围但未越
// Excel 边界回空格 0，COUNTBLANK 按全尺寸（整列 1048576
// 行、整行 16384 列）算空格；混合端 A1:B 与越界端
// （XFE 列、0 行）明示 #REF!。第 371 批加统计函数
// PRODUCT/SUMSQ/SUMPRODUCT/MEDIAN/MODE.SNGL/STDEV.S·P/
// VAR.S·P/DEVSQ/AVEDEV/GEOMEAN/HARMEAN/TRIMMEAN/LARGE/
// SMALL/PERCENTILE.INC·EXC/QUARTILE.INC·EXC/RANK.EQ·AVG/
// SKEW/KURT（旧名 MODE/STDEV/STDEVP/VAR/VARP/PERCENTILE/
// QUARTILE/RANK 同认；样本/总体口径、百分位插值、并列名次
// 按 Excel；SUMPRODUCT 各区尺寸须一致、区内非数值按 0）。
// 第 373 批补统计第二步：A 变体 AVERAGEA/MINA/MAXA/
// STDEVA/STDEVPA/VARA/VARPA（区内文本按 0、TRUE 按 1、
// FALSE 按 0、空格忽略）、PERCENTRANK.INC·EXC（旧名
// PERCENTRANK 同 INC，significance 截断不四舍五入）、
// CORREL/COVARIANCE.S·P（旧名 COVAR 同 P）与回归
// RSQ/SLOPE/INTERCEPT/STEYX/FORECAST.LINEAR（旧名
// FORECAST 同认；成对只认两边都是数值格的对，尺寸
// 不一致 #N/A）。第 375 批加分布函数 NORM.S.DIST·INV/
// NORM.DIST·INV/STANDARDIZE/PHI/GAUSS、T.DIST·RT·2T/
// T.INV·2T、CHISQ.DIST·RT/CHISQ.INV·RT、F.DIST·RT/
// F.INV·RT、EXPON.DIST、LOGNORM.DIST·INV、GAMMA.DIST·
// INV、BETA.DIST·INV、WEIBULL.DIST、BINOM.DIST·INV、
// POISSON.DIST、NEGBINOM.DIST（旧名 NORMSDIST/TDIST/
// CHIDIST/FDIST/EXPONDIST/LOGNORMDIST/GAMMADIST/
// BETADIST/WEIBULL/BINOMDIST/CRITBINOM/POISSON/
// NEGBINOMDIST 等同认；自由度/计数向零截断，参数域外
// #NUM!；数值核心为不完全伽马/贝塔连分式与二分求逆，
// 不引外部库）。第 377 批补其余分布与检验函数
// HYPGEOM.DIST/BINOM.DIST.RANGE/CONFIDENCE.NORM·T/
// Z.TEST/T.TEST（配对/等方差/Welch 不等方差，Welch 自由度
// 不取整）/F.TEST/CHISQ.TEST 与 GAMMA/GAMMALN·PRECISE/
// FISHER/FISHERINV（旧名 HYPGEOMDIST/CONFIDENCE/ZTEST/
// TTEST/FTEST/CHITEST 同认；检验的区域内只认数值格，
// CHISQ.TEST 两区尺寸须一致、自由度按行列数算）。
// 第 381 批加债券类 COUPDAYBS/COUPDAYS/COUPDAYSNC/
// COUPNCD/COUPNUM/COUPPCD、PRICE/YIELD/ACCRINT/
// ACCRINTM/DURATION/MDURATION、DISC/INTRATE/RECEIVED/
// PRICEDISC/YIELDDISC/PRICEMAT/YIELDMAT、TBILLEQ/
// TBILLPRICE/TBILLYIELD（付息日自到期日锚定、basis 0–4
// 计日、frequency 只认 1/2/4）。第 399 批补不规则首/末期
// ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD（准付息期分段
// 求和、末期单利折现，首期恰一整期明示 #NUM!）。第 383
// 批加数学/三角与工程函数（三角/双曲/
// 对数/CEILING·FLOOR 各口径/GCD·LCM/阶乘组合/进制
// 补码/ERF 等）。第 385 批加复数函数 COMPLEX/IM*（x+yi
// 与 x+yj 文本、i/j 混用明示 #VALUE!）与贝塞尔函数
// BESSELI/BESSELJ/BESSELK/BESSELY（Miller 向下递推、
// 级数、Hankel 渐近式与积分表示，不引外部库）。第 387
// 批补其余标量函数：选择 IFS/SWITCH/CHOOSE（惰性分支）、
// 文本 SUBSTITUTE/REPLACE/SEARCH（通配）/PROPER/CHAR/
// CODE（ANSI/CP1252 口径）/UNICHAR/UNICODE/CLEAN/
// NUMBERVALUE/TEXTBEFORE/TEXTAFTER/T、信息 TYPE/
// ISNONTEXT/ISREF/ISFORMULA/FORMULATEXT/N、位运算
// BITAND/BITOR/BITXOR/BITLSHIFT/BITRSHIFT 与 BASE/
// DECIMAL、日期差 DAYS/DAYS360（美式/欧式 30/360）。
// 第 389 批加三维引用与双端表名：Sheet1:Sheet3!A1:B2、
// '表 1:表 3'!A1、Sheet1!A1:Sheet3!B2 按工作簿表序展开
// 两端表之间全部表（端点顺序反了照认，含整列/整行形态）；
// 聚合类函数跨表扁平收集，COUNTBLANK 整列/整行按表数乘
// 全尺寸；需要行列尺寸的函数（VLOOKUP/条件聚合/
// SUMPRODUCT/成对统计等）对三维引用明示 #VALUE! 不猜，
// ISFORMULA/FORMULATEXT 同样明示。端点表不存在 #REF!。
// 第 391 批加 INDEX area_num 与联合引用：(A1:B2,D1:E2)
// 括号内逗号分隔多区，INDEX 按区序选区、三维引用按
// 表序选表（缺省第一区、越界 #REF!、只求值选中区），
// 聚合类函数对联合扁平收集（重叠重复计），COUNTBLANK
// 逐区按全尺寸求和；需要行列尺寸的其余函数对联合明示
// #VALUE!，联合区非引用明示 #VALUE!。第 393 批加交集
// 运算符（空格）：A1:C3 B2:D4 取重叠区，整列/整行、
// 三维表集、联合分配（空区丢弃）、定义名都认，空交集
// #NULL!，单区交集保留行列尺寸供 INDEX/VLOOKUP/条件
// 聚合用，多区交集 INDEX 按 area_num 选区。第 395 批加隐式
// 交集 @ 运算符：@A1:A10 按公式所在行取格、@A1:J1 按
// 公式所在列取格、二维区域按行列交点取格，公式行/列
// 落在区域外 #VALUE!（同 Excel）；整列/整行、跨表、
// 定义名、联合/交集都认，多区同时命中明示 #VALUE!
// 不猜，@ 标量/标量函数结果原样透传；结构化引用
// 第 401 批加结构化引用：Table[列]、Table[[#All]/
// [#Data]/[#Headers]/[#Totals]]、Table[@列] 与
// [[#This Row],[列]] 本行、[[列1]:[列2]] 列区间、裸
// 表名回数据区；列名特殊字符单引号转义认，表/列不存在
// 与规格不合明示 #REF!，本行公式格不在数据区明示
// #VALUE!。表格元数据由调用方传入（xlsx 的
// tableParts/tableColumn 由 officeEdit 解析），列名缺省
// 读表头行、空表头按 ColumnN。第 403 批补表内隐式表名
// （[@列]/[列]/[[#Totals],[列]] 按公式格所在表格解析，
// 公式格不在任何表格内 #REF!、落在多张重叠表格内明示
// #VALUE! 不猜）与 SUBTOTAL（function_num 1–11/101–111，
// 忽略引用区内顶层为 SUBTOTAL 的嵌套小计格）。第 405 批加
// AGGREGATE：function_num 1–19（1–13 多引用、14–19 单数组
// 加 k：LARGE/SMALL/PERCENTILE·QUARTILE 的 INC/EXC），
// options 0–7 认忽略嵌套 SUBTOTAL/AGGREGATE（0–3）与忽略
// 错误值（2/3/6/7，循环引用不吞）。第 407 批补隐藏行/筛选
// 元数据：SheetInput 的 hiddenRows（手工隐藏）与
// filteredRows（筛选隐藏）分开记，SUBTOTAL 1–11 只忽略
// 筛选行、101–111 两者都忽略，AGGREGATE 奇数 options
// （1/3/5/7）两者都忽略、偶数照计（同 Excel）；xlsx 的
// row hidden 与 autoFilter 区域由 officeEdit 解析传入
// （筛选区内的隐藏行按筛选行计，文件里分不出手工隐藏与
// 筛选隐藏的同区行）。第 409 批 officeEdit 再按 autoFilter
// 条件（filters/customFilters/top10/平均类 dynamicFilter，
// 第 421 批加日期类 dynamicFilter 以求值时钟为锚）
// 用求值值重算筛选行，通过筛选却 hidden 的行记手工隐藏，
// 不支持的条件退回 hidden 口径。第 411 批补易失函数
// TODAY/NOW/RAND/RANDBETWEEN：时钟与随机源可经
// SheetEvalOptions 注入（now/random），缺省系统本地时钟与
// Math.random；整簿求值开始时定格 now，同一次求值内
// TODAY/NOW 一致，RAND 每次调用独立抽取（同格备忘使被
// 引用格只抽一次），RANDBETWEEN 参数向零截断、下限大于
// 上限 #NUM!，注入随机源回 [0,1) 之外明示 #NUM! 不猜。
// 第 413 批加数组常量 {1,2;3,4}：逗号分列、分号分行，
// 元素只认数值（可带正负号与百分号）/文本/TRUE/FALSE/
// 错误字面量，引用/定义名/函数调用/嵌套数组/空元素明示
// #VALUE! 不猜，各行列数须一致。聚合类函数扁平收集，
// INDEX/VLOOKUP/条件聚合/SUMPRODUCT 等经 gridArg 保留
// 行列尺寸，定义名可指向数组常量；错误元素整组求值时
// 按原错误码传播（同区域内错误格口径，未做逐元素错误
// 值）；溢出结果仍不支持、明示 #VALUE!。第 415 批加
// 数组运算：二元/一元运算符对数组常量/区域/结构化引用/
// 定义名逐元素运算（四则/幂/百分/拼接/比较），标量与
// 单行/单列广播（{1;2}+{10,20} 得 2×2），尺寸对不上
// 的位置同 Excel 回 #N/A（整组传播，未做逐元素错误值）；
// 结果保留行列尺寸供 INDEX/VLOOKUP/条件聚合/SUMPRODUCT
// 对齐，聚合类扁平收集，定义名可指向数组运算表达式；
// 整列/整行概念尺寸过大、数组运算明示 #VALUE! 不猜。
// 第 417 批加数组结果/数组参数函数 MODE.MULT/
// FREQUENCY/RANDARRAY 与数组条件 IF：结果保留行列尺寸
// 供 INDEX/VLOOKUP/条件聚合/SUMPRODUCT 对齐、聚合扁平
// 收集、定义名可指向、作运算对象逐元素照算；裸公式格
// 无溢出口径明示 #VALUE!。RANDARRAY 随机源同第 411 批
// 注入点，行列/区间不合明示 #VALUE!。第 419 批加回归
// 数组函数 TREND/GROWTH/LINEST/LOGEST：多元最小二乘
// （正规方程部分主元消元），known_y 单列/单行定自变量
// 方向，known_x 省略按 1..n，const/stats 口径同 Excel，
// 共线明示 #NUM! 不剔除；溢出仍未做。
// 第 397 批补条件聚合整列/整行全尺寸
// 口径：认空格的条件（"="、""、"<>x"）对 COUNTIF/
// COUNTIFS 按概念全尺寸计数（整列 1048576 行、整行
// 16384 列），跨表整列/整行已用范围不同时短边补空格
// 对齐，SUMIF/AVERAGEIF 求和区在条件区已用范围之外的
// 值照常计入。
// 透视汇总按
// 行字段（可选列字段）分组聚合 sum/count/average/min/max，
// 总计从原始值算（average 不拿组均值再平均）。
//
// 第 435 批加外部链接：[1]表!A1、'[1]表 名'!A1、
// [簿名.xlsx]表!A1（簿名不分大小写、路径前缀认）、外部三维
// '[1]表1:表3'!A1、外部定义名 [1]!名/'[1]表'!名，值取
// SheetEvalOptions.externalBooks 传入的缓存（xlsx 的
// externalLinks 部件由 officeEdit 解析传入，含表名清单、
// sheetDataSet 缓存值与外部定义名）；外部格只认缓存值、
// 不重算外部公式（同 Excel 未打开源簿口径），无缓存/表名
// 对不上明示 #REF!、外部定义名不存在 #NAME?，不猜。
// 诚实边界：不是 Excel 全兼容。函数只支持上面子集，未知函数
// 回 #NAME? 明示不猜（_xlfn. 前缀的新函数名先剥前缀再认）；
// 数组公式不支持，
// 定义名里的相对引用按调用表解析（xlsx 定义通常带表名限定），
// TEXT 条件段无 else 且
// 不命中时明示报错（不猜 Excel 的回退显示），
// 条件里的日期文本不按日期解析（只按文本比较）；
// 文本与布尔的强转只按本文件口径（区域内文本在 SUM 等聚合里
// 忽略、直接标量参数尝试数值强转）。错误以 Excel 风格错误码
// 返回并附说明，不抛掉整表。
export const SHEET_CALC_MAX_FORMULA_CHARS = 8192;
export const SHEET_CALC_MAX_RANGE_CELLS = 100_000;
export const SHEET_CALC_MAX_DEPTH = 100;
export const SHEET_PIVOT_MAX_ROWS = 100_000;

export interface SheetCellInput {
  ref: string;
  value: string | number | null;
  formula?: string;
}

export interface SheetInput {
  name: string;
  cells: SheetCellInput[];
  /**
   * 手工隐藏行（1 起行号，第 407 批）：SUBTOTAL 101–111 与
   * AGGREGATE 奇数 options 忽略，SUBTOTAL 1–11 照计。
   */
  hiddenRows?: number[];
  /**
   * 筛选隐藏行（1 起行号，第 407 批）：SUBTOTAL 全部编号与
   * AGGREGATE 奇数 options 忽略，偶数 options 照计。
   */
  filteredRows?: number[];
}

/** 定义名（第 365 批）：sheet 给定为表级作用域，缺省工作簿级。 */
export interface DefinedNameInput {
  name: string;
  /** 定义公式：常量/单格/区域/表达式，可带或不带前导 =。 */
  formula: string;
  sheet?: string;
}

/**
 * 表格（结构化引用，第 401 批）：ref 为含表头/汇总行的整表
 * 区域（如 A1:C5）；headerRow 缺省 true、totalsRow 缺省
 * false；columns 缺省读表头行单元格文本（空表头按 ColumnN，
 * 无表头时整列按 ColumnN）。
 */
export interface TableInput {
  name: string;
  sheet: string;
  ref: string;
  headerRow?: boolean;
  totalsRow?: boolean;
  columns?: string[];
}

/**
 * 求值选项（第 411 批）：易失函数的时钟与随机源注入点。
 * now 缺省取整簿求值开始时的系统本地时间（TODAY/NOW 按
 * 本地年月日时分秒换算，同 Excel）；random 缺省
 * Math.random，须回 [0,1) 的数，RAND/RANDBETWEEN 每次
 * 调用抽一次。注入固定值即可让重算可复现（守卫与审计用）。
 */
export interface SheetEvalOptions {
  now?: Date;
  random?: () => number;
  /**
   * 外部链接缓存（第 435 批）：数组序即公式里 [1]、[2] 的
   * 序号；name 给定后 [簿名.xlsx]表!A1 形态按簿名（不分
   * 大小写、只比文件名段）匹配同一簿。外部格只认缓存值，
   * formula 字段忽略、不重算（源簿未打开口径）。
   */
  externalBooks?: ExternalBookInput[];
}

/** 外部工作簿缓存（第 435 批）：表清单顺序即外部三维引用表序。 */
export interface ExternalBookInput {
  /** 簿名（如 预算.xlsx）；缺省只认 [序号] 形态。 */
  name?: string;
  sheets: SheetInput[];
  /**
   * 外部定义名：sheet 给定为该外部表表级作用域，缺省簿级；
   * 定义公式里的裸表名按本簿解析（如 表1!$A$1）。
   */
  definedNames?: DefinedNameInput[];
}

export type SheetValue = number | string | boolean | null;

export interface SheetCellResult {
  ref: string;
  formula?: string;
  value: SheetValue;
  /** Excel 风格错误码，如 #DIV/0!；有错误时 value 为 null。 */
  error?: string;
  detail?: string;
}

export interface SheetEvalResult {
  sheets: { name: string; cells: SheetCellResult[] }[];
  errors: { sheet: string; ref: string; error: string; detail: string }[];
}

class CalcError extends Error {
  constructor(readonly code: string, detail: string) {
    super(detail);
  }
}

function colToIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function indexToCol(n: number): string {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

interface RefParts { sheet: string | null; col: number; row: number }

function parseRefText(text: string): RefParts | null {
  const m = /^(?:'((?:[^']|'')+)'|([A-Za-z0-9_.\u4e00-\u9fff]+))?!?\$?([A-Za-z]{1,3})\$?([0-9]+)$/.exec(text);
  if (!m) return null;
  const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : (m[2] ?? null);
  // 无 ! 时第 2 组其实是列字母的一部分已被正则拆开：只有带 ! 才有表名。
  const hasBang = text.includes("!");
  return {
    sheet: hasBang ? sheet : null,
    col: colToIndex((m[3] as string).toUpperCase()),
    row: Number(m[4]),
  };
}

/** 区域一端：整列端只有 col、整行端只有 row（第 369 批）。 */
interface RangeEnd { sheet: string | null; col: number | null; row: number | null }

function parseRangeEnd(text: string): RangeEnd | null {
  const m = /^(?:'((?:[^']|'')+)'|([A-Za-z0-9_.\u4e00-\u9fff]+))?!(.+)$/.exec(text)
    ?? /^(?:()())(.+)$/.exec(text) as RegExpExecArray;
  const sheet = text.includes("!")
    ? (m[1] !== undefined ? m[1].replace(/''/g, "'") : (m[2] ?? null))
    : null;
  const rest = m[3] as string;
  const full = /^\$?([A-Za-z]{1,3})\$?([0-9]+)$/.exec(rest);
  if (full) {
    return { sheet, col: colToIndex((full[1] as string).toUpperCase()), row: Number(full[2]) };
  }
  const colOnly = /^\$?([A-Za-z]{1,3})$/.exec(rest);
  if (colOnly) return { sheet, col: colToIndex((colOnly[1] as string).toUpperCase()), row: null };
  const rowOnly = /^\$?([0-9]+)$/.exec(rest);
  if (rowOnly) return { sheet, col: null, row: Number(rowOnly[1]) };
  return null;
}

// ---------- 词法 ----------
type Token = (
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "err"; v: string }
  | { t: "ref"; v: string }
  | { t: "ident"; v: string }
  | { t: "name"; v: string; sheet: string }
  | { t: "tref"; v: string; spec: string }
  | { t: "op"; v: string }
) & {
  /** 前面有空白：交集运算符就是引用之间的空格（第 393 批）。 */
  spaceBefore?: boolean;
};

/**
 * 外部表内部键（第 435 批）：`\u0001<簿键>\u0000<表名>`，
 * 簿键序号形 `#1`、簿名形 `@预算.xlsx`（小写文件名段）。
 * 词法把 [1]表!A1 / '[簿名.xlsx]表'!A1 归一成带引号的
 * 内部键引用，求值按内部键查 external 缓存；簿级语境键
 * 表名段为空。内部表名不含 \u0001，不会撞键。
 */
const EXT_MARK = "\u0001";

function extBookKey(book: string): string {
  const t = book.trim();
  if (/^[0-9]+$/.test(t)) return `#${Number(t)}`;
  const base = t.split(/[\\/]/).pop() as string;
  return `@${base.toLowerCase()}`;
}

function extSheetKey(book: string, sheet: string): string {
  return `${EXT_MARK}${extBookKey(book)}\u0000${sheet}`;
}

function isExternalSheet(sheet: string): boolean {
  return sheet.startsWith(EXT_MARK);
}

/** 外部键的簿级语境键（表名段清空）。 */
function extBookScope(sheetKey: string): string {
  return sheetKey.slice(0, sheetKey.indexOf("\u0000") + 1);
}

function extKeyBook(sheetKey: string): string {
  return sheetKey.slice(1, sheetKey.indexOf("\u0000"));
}

/** 表名显示：外部键还原 [1]表 / [簿名.xlsx]表 供错误说明。 */
function displaySheet(sheet: string): string {
  if (!isExternalSheet(sheet)) return sheet;
  const book = extKeyBook(sheet).slice(1);
  const name = sheet.slice(sheet.indexOf("\u0000") + 1);
  return name ? `[${book}]${name}` : `[${book}]`;
}

const EXT_CELL_PART = String.raw`\$?[A-Za-z]{1,3}\$?[0-9]+(?::\$?[A-Za-z]{1,3}\$?[0-9]+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]+:\$?[0-9]+`;
const EXT_NAME_PART = String.raw`[A-Za-z_\u3400-\u9fff][A-Za-z0-9_.\u3400-\u9fff?]*`;

/**
 * 外部引用尾部（! 之后）解析（第 435 批）：book 为方括号内
 * 原文，sheet 为表名（空串为簿级）、spanTo 为三维第二端表名。
 * 回 token 与消费长度；形态不合明示 #REF! 不猜。
 */
function externalTail(
  book: string, sheet: string, spanTo: string | undefined, rest: string,
): { tok: Token; len: number } {
  const cellM = new RegExp(`^(?:${EXT_CELL_PART})(?![A-Za-z0-9_.])`).exec(rest);
  if (spanTo !== undefined) {
    if (!cellM) {
      throw new CalcError("#REF!", `外部三维引用不合法：[${book}]${sheet}:${spanTo}!${rest.slice(0, 12)}`);
    }
    const m1 = extSheetKey(book, sheet);
    const m2 = extSheetKey(book, spanTo);
    return { tok: { t: "ref", v: `'${m1}:${m2}'!${cellM[0]}` }, len: cellM[0].length };
  }
  if (sheet && cellM) {
    return {
      tok: { t: "ref", v: `'${extSheetKey(book, sheet)}'!${cellM[0]}` },
      len: cellM[0].length,
    };
  }
  const nameM = new RegExp(`^${EXT_NAME_PART}`).exec(rest);
  if (nameM && rest[nameM[0].length] !== "("
    && !/^\$?[A-Za-z]{1,3}\$?[0-9]+$/.test(nameM[0])) {
    return {
      tok: {
        t: "name",
        v: nameM[0],
        sheet: sheet
          ? extSheetKey(book, sheet)
          : `${EXT_MARK}${extBookKey(book)}\u0000`,
      },
      len: nameM[0].length,
    };
  }
  throw new CalcError(
    "#REF!",
    `外部引用不合法：[${book}]${sheet}!${rest.slice(0, 12)}`,
  );
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let pendingSpace = false;
  const push = (tok: Token): void => {
    if (pendingSpace) tok.spaceBefore = true;
    pendingSpace = false;
    out.push(tok);
  };
  while (i < src.length) {
    const ch = src[i] as string;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      pendingSpace = true;
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let s = "";
      for (;;) {
        if (j >= src.length) throw new CalcError("#VALUE!", "公式里字符串未闭合");
        if (src[j] === '"') {
          if (src[j + 1] === '"') { s += '"'; j += 2; continue; }
          break;
        }
        s += src[j]; j++;
      }
      push({ t: "str", v: s });
      i = j + 1;
      continue;
    }
    if (ch === "#") {
      // 错误字面量（第 367 批）：共享公式平移越界产出的 #REF! 与
      // 文件里写死的 #N/A 等按原错误码求值，不当不支持字符。
      const m = /^#(?:REF!|VALUE!|DIV\/0!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!)/i
        .exec(src.slice(i));
      if (!m) throw new CalcError("#VALUE!", `公式里有不支持的字符：${ch}`);
      push({ t: "err", v: m[0].toUpperCase() });
      i += m[0].length;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      // 整行引用 1:3 / 1:$3（第 369 批）优先于数值。
      const wholeRow = /^[0-9]+:\$?[0-9]+(?![0-9.])/.exec(src.slice(i));
      if (wholeRow) {
        push({ t: "ref", v: wholeRow[0] });
        i += wholeRow[0].length;
        continue;
      }
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i)) as RegExpExecArray;
      push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (ch === "'") {
      // 外部引用引号形态（第 435 批）：'[1]表 名'!A1、
      // '[簿名.xlsx]表'!A1、'路径\[簿名.xlsx]表'!A1、
      // '[1]表1:表3'!A1、'[1]表'!定义名、'[1]'!定义名。
      // Excel 表名不含方括号，引号内出现 [ 即外部形态；
      // 簿级（表名段空）后跟单元格形态不认（[1]!A1 不合法，
      // 交回下面普通引号表名口径报错）。
      const extQ = /^'(?:[^']*\[([^\]]+)\]((?:[^']|'')*))'!/.exec(src.slice(i));
      if (extQ) {
        const inner = (extQ[2] as string).replace(/''/g, "'");
        const rest = src.slice(i + extQ[0].length);
        const colonAt = inner.indexOf(":");
        const cellLike = new RegExp(`^(?:${EXT_CELL_PART})(?![A-Za-z0-9_.])`)
          .test(rest);
        if (inner !== "" || !cellLike) {
          const { tok, len } = colonAt > 0
            ? externalTail(
              extQ[1] as string, inner.slice(0, colonAt),
              inner.slice(colonAt + 1), rest,
            )
            : externalTail(extQ[1] as string, inner, undefined, rest);
          push(tok);
          i += extQ[0].length + len;
          continue;
        }
      }
      // 带引号三维引用（第 389 批）：'表 1:表 3'!A1:B2、
      // '表 1:表 3'!A:B，引号内冒号分两端表名（表名本身
      // 不含冒号，Excel 口径）。
      const span = /^'((?:[^']|'')+:(?:[^']|'')+)'!(?:\$?[A-Za-z]{1,3}\$?[0-9]+(?::\$?[A-Za-z]{1,3}\$?[0-9]+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]+:\$?[0-9]+)(?![A-Za-z0-9_.])/
        .exec(src.slice(i));
      if (span) {
        push({ t: "ref", v: span[0] });
        i += span[0].length;
        continue;
      }
      // 带引号表名整列/整行：'表 名'!A:B、'表 名'!$1:$2。
      const whole = /^'((?:[^']|'')+)'!(?:\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]+:\$?[0-9]+)(?![A-Za-z0-9_.])/
        .exec(src.slice(i));
      if (whole) {
        push({ t: "ref", v: whole[0] });
        i += whole[0].length;
        continue;
      }
      // 带引号表名引用：'表 名'!A1，或表级定义名 '表 名'!Name。
      const m = /^'((?:[^']|'')+)'!\$?[A-Za-z]{1,3}\$?[0-9]+/.exec(src.slice(i));
      if (m) {
        push({ t: "ref", v: m[0] });
        i += m[0].length;
        continue;
      }
      const nm = /^'((?:[^']|'')+)'!([A-Za-z_\u3400-\u9fff][A-Za-z0-9_.\u3400-\u9fff?]*)/.exec(src.slice(i));
      if (!nm) throw new CalcError("#REF!", `引用不合法：${src.slice(i, i + 16)}`);
      push({ t: "name", v: nm[2] as string, sheet: (nm[1] as string).replace(/''/g, "'") });
      i += nm[0].length;
      continue;
    }
    if (ch === "[") {
      // 外部引用裸形态（第 435 批）：[1]表!A1、[簿名.xlsx]表!A1、
      // [1]表1:表3!A1、[1]表!定义名、[1]!定义名。须 ] 后
      // （可选表名）紧跟 ! 才算，结构化引用 [@列]/[[#Totals],…]
      // 不误认。
      const extU = /^\[([^\]]+)\](?:([A-Za-z0-9_.\u4e00-\u9fff]+)(?::([A-Za-z0-9_.\u4e00-\u9fff]+))?)?!/
        .exec(src.slice(i));
      if (extU) {
        const rest = src.slice(i + extU[0].length);
        const { tok, len } = externalTail(
          extU[1] as string, extU[2] ?? "", extU[3], rest,
        );
        push(tok);
        i += extU[0].length + len;
        continue;
      }
      // 表内隐式结构化引用（第 403 批）：[@列]/[列]/
      // [[#Totals],[列]]，表名省略、按公式格所在表格解析
      // （tableRect）。规格内嵌套方括号与单引号转义同
      // Table[规格] 口径。外部工作簿形态已在上面拦截。
      let depth = 0;
      let j = i;
      for (; j < src.length; j++) {
        const c = src[j] as string;
        if (c === "'" && j + 1 < src.length) { j++; continue; }
        if (c === "[") depth++;
        else if (c === "]") {
          depth--;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) {
        throw new CalcError("#REF!", "结构化引用方括号未闭合：[");
      }
      if (/^(?:'[^']+'|[A-Za-z0-9_.\u4e00-\u9fff]+)!/.test(src.slice(j + 1))) {
        throw new CalcError("#REF!", "外部工作簿引用形态不合法");
      }
      push({ t: "tref", v: "", spec: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) > 127) {
      const rest = src.slice(i);
      // 三维引用（第 389 批）：Sheet1:Sheet3!A1:B2、
      // Sheet1:Sheet3!A:B，优先于整列/表名引用。
      const span = /^[A-Za-z0-9_.\u4e00-\u9fff]+:[A-Za-z0-9_.\u4e00-\u9fff]+!(?:\$?[A-Za-z]{1,3}\$?[0-9]+(?::\$?[A-Za-z]{1,3}\$?[0-9]+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]+:\$?[0-9]+)(?![A-Za-z0-9_.])/
        .exec(rest);
      if (span) {
        push({ t: "ref", v: span[0] });
        i += span[0].length;
        continue;
      }
      // 整列/整行引用（第 369 批）：表名!A:B、表名!$1:$2、
      // 裸 $A:$B、$1:$2，优先于表名!定义名与裸名。
      const whole = /^(?:[A-Za-z0-9_.\u4e00-\u9fff]+!(?:\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]+:\$?[0-9]+)|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$[0-9]+:\$?[0-9]+)(?![A-Za-z0-9_.])/
        .exec(rest);
      if (whole) {
        push({ t: "ref", v: whole[0] });
        i += whole[0].length;
        continue;
      }
      // 表名!引用 优先于函数名/裸引用。
      const sheetRef = /^[A-Za-z0-9_.\u4e00-\u9fff]+!\$?[A-Za-z]{1,3}\$?[0-9]+/.exec(rest);
      if (sheetRef) {
        push({ t: "ref", v: sheetRef[0] });
        i += sheetRef[0].length;
        continue;
      }
      // 表名!定义名（表级作用域限定引用）。
      const sheetName = /^([A-Za-z0-9_.\u4e00-\u9fff]+)!([A-Za-z_\u3400-\u9fff][A-Za-z0-9_.\u3400-\u9fff?]*)/.exec(rest);
      if (sheetName && rest[sheetName[0].length] !== "(") {
        push({ t: "name", v: sheetName[2] as string, sheet: sheetName[1] as string });
        i += sheetName[0].length;
        continue;
      }
      const word = /^[A-Za-z_$\u3400-\u9fff][A-Za-z0-9_.$\u3400-\u9fff?]*/.exec(rest) as RegExpExecArray;
      const after = rest[word[0].length];
      if (after === "[") {
        // 结构化引用（第 401 批）：表名[规格]，规格内可嵌套
        // 方括号（[[#Data],[列]]），列名里的特殊字符以单引号
        // 转义（']、'[、'#、'@、''），转义后的括号不计深度。
        let depth = 0;
        let j = word[0].length;
        for (; j < rest.length; j++) {
          const c = rest[j] as string;
          if (c === "'" && j + 1 < rest.length) { j++; continue; }
          if (c === "[") depth++;
          else if (c === "]") {
            depth--;
            if (depth === 0) break;
          }
        }
        if (depth !== 0) {
          throw new CalcError("#REF!", `结构化引用方括号未闭合：${word[0]}[`);
        }
        push({ t: "tref", v: word[0], spec: rest.slice(word[0].length + 1, j) });
        i += j + 1;
        continue;
      }
      if (after === "(") {
        push({ t: "ident", v: word[0].toUpperCase() });
        i += word[0].length;
        continue;
      }
      if (/^\$?[A-Za-z]{1,3}\$?[0-9]+$/.test(word[0])) {
        push({ t: "ref", v: word[0] });
        i += word[0].length;
        continue;
      }
      push({ t: "ident", v: word[0].toUpperCase() });
      i += word[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      push({ t: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/^&(),:<>%=@{};".includes(ch)) {
      push({ t: "op", v: ch });
      i++;
      continue;
    }
    throw new CalcError("#VALUE!", `公式里有不支持的字符：${ch}`);
  }
  return out;
}

// ---------- 语法（AST） ----------
type Ast =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "err"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "ref"; v: string }
  | { k: "range"; from: string; to: string; sheetSpan?: [string, string] }
  | { k: "name"; v: string; sheet?: string }
  | { k: "tref"; table: string; spec: string }
  | { k: "array"; rows: (SheetValue | { err: string })[][] }
  | { k: "union"; parts: Ast[] }
  | { k: "intersect"; a: Ast; b: Ast }
  | { k: "implicit"; a: Ast }
  | { k: "call"; name: string; args: Ast[] }
  | { k: "unary"; op: string; a: Ast }
  | { k: "binary"; op: string; a: Ast; b: Ast };

/**
 * 三维引用词法形态拆解（第 389 批）：Sheet1:Sheet3!A1:B2、
 * Sheet1:Sheet3!A:B、'表 1:表 3'!A1。回 range 节点（from
 * 带首端表名、to 为格区域末端、sheetSpan 为两端表名），
 * 不是三维形态回 null。单格形态 from/to 同格。
 */
function parseSheetSpanRef(v: string): Ast | null {
  let first: string;
  let second: string;
  let cells: string;
  const quoted = /^'((?:[^']|'')+)'!(.+)$/.exec(v);
  if (quoted) {
    const inner = (quoted[1] as string).replace(/''/g, "'");
    const at = inner.indexOf(":");
    if (at <= 0 || at === inner.length - 1) return null;
    first = inner.slice(0, at);
    second = inner.slice(at + 1);
    cells = quoted[2] as string;
  } else {
    const m = /^([A-Za-z0-9_.\u4e00-\u9fff]+):([A-Za-z0-9_.\u4e00-\u9fff]+)!(.+)$/.exec(v);
    if (!m) return null;
    first = m[1] as string;
    second = m[2] as string;
    cells = m[3] as string;
  }
  const colon = cells.indexOf(":");
  const fromCell = colon >= 0 ? cells.slice(0, colon) : cells;
  const toCell = colon >= 0 ? cells.slice(colon + 1) : cells;
  return {
    k: "range",
    from: `'${first.replace(/'/g, "''")}'!${fromCell}`,
    to: toCell,
    sheetSpan: [first, second],
  };
}

class Parser {
  private pos = 0;
  constructor(private tokens: Token[], private depth = 0) {}

  private peek(): Token | undefined { return this.tokens[this.pos]; }
  private next(): Token | undefined { return this.tokens[this.pos++]; }
  private eatOp(op: string): boolean {
    const t = this.peek();
    if (t?.t === "op" && t.v === op) { this.pos++; return true; }
    return false;
  }

  parse(): Ast {
    const ast = this.comparison();
    if (this.pos < this.tokens.length) {
      throw new CalcError("#VALUE!", "公式尾部有多余内容，无法解析");
    }
    return ast;
  }

  private comparison(): Ast {
    let a = this.concat();
    for (;;) {
      const t = this.peek();
      if (t?.t === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(t.v)) {
        this.pos++;
        a = { k: "binary", op: t.v, a, b: this.concat() };
      } else return a;
    }
  }

  private concat(): Ast {
    let a = this.addSub();
    while (this.eatOp("&")) a = { k: "binary", op: "&", a, b: this.addSub() };
    return a;
  }

  private addSub(): Ast {
    let a = this.mulDiv();
    for (;;) {
      if (this.eatOp("+")) a = { k: "binary", op: "+", a, b: this.mulDiv() };
      else if (this.eatOp("-")) a = { k: "binary", op: "-", a, b: this.mulDiv() };
      else return a;
    }
  }

  private mulDiv(): Ast {
    let a = this.power();
    for (;;) {
      if (this.eatOp("*")) a = { k: "binary", op: "*", a, b: this.power() };
      else if (this.eatOp("/")) a = { k: "binary", op: "/", a, b: this.power() };
      else return a;
    }
  }

  private power(): Ast {
    // Excel 口径：一元负号比 ^ 结合更紧（-2^2=4），^ 左结合。
    let a = this.unary();
    while (this.eatOp("^")) a = { k: "binary", op: "^", a, b: this.unary() };
    return a;
  }

  private unary(): Ast {
    if (this.eatOp("-")) return { k: "unary", op: "-", a: this.unary() };
    if (this.eatOp("+")) return this.unary();
    // 隐式交集 @（第 395 批）：前缀运算符，@@ 叠写认；
    // @A1:A10% 的百分号作用在交集结果上（postfix 先把
    // % 挂到区域上，这里挪到 @ 外层）。
    if (this.eatOp("@")) {
      const inner = this.unary();
      if (inner.k === "unary" && inner.op === "%") {
        return { k: "unary", op: "%", a: { k: "implicit", a: inner.a } };
      }
      return { k: "implicit", a: inner };
    }
    return this.postfix();
  }

  private postfix(): Ast {
    let a = this.primary();
    for (;;) {
      if (this.eatOp("%")) {
        a = { k: "unary", op: "%", a };
        continue;
      }
      // 交集运算符（第 393 批）：两个引用之间的空格，
      // 如 SUM(A1:C3 B2:D4)。引用运算符结合最紧，先于
      // 一元/百分之外的运算；空格后不是引用开头（运算符、
      // 逗号、右括号等）时只是普通空白，不算交集。
      const t = this.peek();
      const refLike = (x: Ast): boolean =>
        x.k === "ref" || x.k === "range" || x.k === "name"
        || x.k === "tref"
        || x.k === "union" || x.k === "intersect"
        || x.k === "implicit";
      const startsRef = t !== undefined && t.spaceBefore === true && (
        t.t === "ref" || t.t === "name" || t.t === "tref"
        || (t.t === "op" && t.v === "(")
        || (t.t === "ident" && t.v !== "TRUE" && t.v !== "FALSE"
          && !(this.tokens[this.pos + 1]?.t === "op"
            && this.tokens[this.pos + 1]?.v === "("))
      );
      if (!refLike(a) || !startsRef) return a;
      const b = this.primary();
      if (!refLike(b)) {
        throw new CalcError("#VALUE!", "交集运算符两端须是引用/区域");
      }
      a = { k: "intersect", a, b };
    }
  }

  /**
   * 数组常量（第 413 批）：{1,2;3,4} 逗号分列、分号分行。
   * 元素只认字面量：数值（可带正负号、百分号）、文本、
   * TRUE/FALSE、错误字面量；引用/定义名/函数调用/嵌套
   * 数组/空元素明示 #VALUE!（同 Excel 数组常量口径）。
   * 各行列数须一致，不合明示报错不补齐猜测。
   */
  private arrayConstant(): Ast {
    const rows: (SheetValue | { err: string })[][] = [];
    let row: (SheetValue | { err: string })[] = [];
    let total = 0;
    for (;;) {
      row.push(this.arrayElement());
      if (++total > SHEET_CALC_MAX_RANGE_CELLS) {
        throw new CalcError(
          "#VALUE!",
          `数组常量共超过上限 ${SHEET_CALC_MAX_RANGE_CELLS} 格`,
        );
      }
      if (this.eatOp(",")) continue;
      if (this.eatOp(";")) {
        rows.push(row);
        row = [];
        continue;
      }
      if (this.eatOp("}")) {
        rows.push(row);
        break;
      }
      throw new CalcError("#VALUE!", "数组常量分隔不合法（列用逗号、行用分号、} 闭合）");
    }
    const cols = (rows[0] as (SheetValue | { err: string })[]).length;
    for (const r of rows) {
      if (r.length !== cols) {
        throw new CalcError(
          "#VALUE!",
          `数组常量各行列数须一致（首行 ${cols} 列，有行 ${r.length} 列）`,
        );
      }
    }
    return { k: "array", rows };
  }

  private arrayElement(): SheetValue | { err: string } {
    let sign = 1;
    let signed = false;
    if (this.eatOp("-")) { sign = -1; signed = true; }
    else if (this.eatOp("+")) signed = true;
    const t = this.next();
    if (!t) throw new CalcError("#VALUE!", "数组常量不完整");
    if (t.t === "num") {
      const v = sign * t.v;
      return this.eatOp("%") ? v / 100 : v;
    }
    if (signed) {
      throw new CalcError("#VALUE!", "数组常量里正负号只认数值元素");
    }
    if (t.t === "str") return t.v;
    if (t.t === "err") return { err: t.v };
    if (t.t === "ident" && (t.v === "TRUE" || t.v === "FALSE")) {
      return t.v === "TRUE";
    }
    throw new CalcError(
      "#VALUE!",
      "数组常量元素只认数值/文本/TRUE/FALSE/错误字面量，不认引用/定义名/函数调用",
    );
  }

  private primary(): Ast {
    if (++this.depth > SHEET_CALC_MAX_DEPTH) {
      throw new CalcError("#VALUE!", `公式嵌套超过上限 ${SHEET_CALC_MAX_DEPTH} 层`);
    }
    try {
      const t = this.next();
      if (!t) throw new CalcError("#VALUE!", "公式不完整");
      if (t.t === "num") return { k: "num", v: t.v };
      if (t.t === "str") return { k: "str", v: t.v };
      if (t.t === "err") return { k: "err", v: t.v };
      if (t.t === "ref") {
        // 三维引用（第 389 批）：Sheet1:Sheet3!A1:B2 与
        // '表 1:表 3'!A1，拆出两端表名与格区域两端。
        const spanAst = parseSheetSpanRef(t.v);
        if (spanAst) return spanAst;
        // 整列/整行引用词法已含冒号（A:B、表名!1:2），拆两端。
        const bang = t.v.indexOf("!");
        const colon = t.v.indexOf(":", bang + 1);
        if (colon >= 0) {
          return { k: "range", from: t.v.slice(0, colon), to: t.v.slice(colon + 1) };
        }
        if (this.eatOp(":")) {
          const end = this.next();
          if (end?.t !== "ref") throw new CalcError("#REF!", "区域引用结束端不合法");
          return { k: "range", from: t.v, to: end.v };
        }
        return { k: "ref", v: t.v };
      }
      if (t.t === "name") return { k: "name", v: t.v, sheet: t.sheet };
      if (t.t === "tref") return { k: "tref", table: t.v, spec: t.spec };
      if (t.t === "ident") {
        // TRUE/FALSE 裸写是布尔字面量，带括号是函数 TRUE()/FALSE()。
        if ((t.v === "TRUE" || t.v === "FALSE")
          && !(this.peek()?.t === "op" && this.peek()?.v === "(")) {
          return { k: "bool", v: t.v === "TRUE" };
        }
        // 裸标识符是定义名引用，求值时查不到报 #NAME?。
        if (!(this.peek()?.t === "op" && this.peek()?.v === "(")) {
          return { k: "name", v: t.v };
        }
        this.eatOp("(");
        const args: Ast[] = [];
        if (!this.eatOp(")")) {
          for (;;) {
            args.push(this.comparison());
            if (this.eatOp(",")) continue;
            if (this.eatOp(")")) break;
            throw new CalcError("#VALUE!", `函数 ${t.v} 参数分隔不合法`);
          }
        }
        return { k: "call", name: t.v, args };
      }
      if (t.t === "op" && t.v === "{") {
        return this.arrayConstant();
      }
      if (t.t === "op" && t.v === "(") {
        const inner = this.comparison();
        // 联合引用（第 391 批）：(A1:B2,D1:E2) 括号内逗号
        // 分隔多个区域，INDEX 的 area_num 按序选区、聚合类
        // 函数扁平收集。函数参数的逗号在参数层已分开，
        // 这里只认括号内的逗号。
        if (this.eatOp(",")) {
          const parts = [inner];
          for (;;) {
            parts.push(this.comparison());
            if (this.eatOp(",")) continue;
            if (this.eatOp(")")) break;
            throw new CalcError("#VALUE!", "联合引用括号未闭合");
          }
          return { k: "union", parts };
        }
        if (!this.eatOp(")")) throw new CalcError("#VALUE!", "公式括号未闭合");
        return inner;
      }
      throw new CalcError("#VALUE!", "公式结构不合法");
    } finally {
      this.depth--;
    }
  }
}

// ---------- 求值 ----------
type EvalValue = SheetValue | SheetValue[]; // 数组 = 区域

interface Workbook {
  sheets: Map<string, Map<string, SheetCellInput>>;
  memo: Map<string, SheetValue>;
  visiting: string[];
  /** 定义名：键 `${作用域表名或空}\0${大写名}`。 */
  names: Map<string, DefinedNameInput>;
  nameVisiting: string[];
  /** 表已用范围缓存（整列/整行引用展开用，第 369 批）。 */
  extentCache: Map<string, { maxRow: number; maxCol: number }>;
  /** 表格（结构化引用，第 401 批）：键为大写表名。 */
  tables: Map<string, ResolvedTable>;
  /** 行可见性（第 407 批）：手工隐藏与筛选隐藏分开记。 */
  rowVisibility: Map<string, { hidden: Set<number>; filtered: Set<number> }>;
  /** 易失函数时钟（第 411 批）：求值开始时定格。 */
  now: Date;
  /** 易失函数随机源（第 411 批）：须回 [0,1)。 */
  random: () => number;
  /**
   * 外部表缓存（第 435 批）：键为外部内部键（序号形与簿名形
   * 别名同指一份格表），与内部 sheets 分开记，内部三维引用
   * 表序不受污染。
   */
  external: Map<string, Map<string, SheetCellInput>>;
  /** 外部簿表序（第 435 批）：簿键 → 该形态内部键清单。 */
  externalOrder: Map<string, string[]>;
}

/** 表格表查找：内部表与外部缓存表同口径（第 435 批）。 */
function sheetCells(
  wb: Workbook, sheet: string,
): Map<string, SheetCellInput> | undefined {
  return wb.sheets.get(sheet) ?? wb.external.get(sheet);
}

/** 表不存在错误：外部键明示外部工作簿（第 435 批）。 */
function sheetMissing(sheet: string): CalcError {
  return isExternalSheet(sheet)
    ? new CalcError(
      "#REF!",
      `外部工作簿表不存在：${displaySheet(sheet)}（无外部链接缓存或表名对不上）`,
    )
    : new CalcError("#REF!", `表不存在：${sheet}`);
}

/**
 * 表名语境解析（第 435 批）：外部定义名公式里的裸表名
 * （表1!A1）按所在外部簿解析；内部语境与已是外部键的
 * 原样回。
 */
function resolveSheetKey(wb: Workbook, context: string, name: string): string {
  void wb;
  if (isExternalSheet(name) || !isExternalSheet(context)) return name;
  return extBookScope(context) + name;
}

/** 已解析表格：整表边界 + 表头/汇总行 + 列名清单。 */
interface ResolvedTable {
  name: string;
  sheet: string;
  c1: number; r1: number; c2: number; r2: number;
  header: boolean;
  totals: boolean;
  columns: string[];
}

function cellKey(sheet: string, ref: string): string {
  return `${sheet}\u0000${ref}`;
}

function resolveCell(wb: Workbook, sheet: string, col: number, row: number): SheetValue {
  if (row < 1 || row > 1048576 || col < 1 || col > 16384) {
    throw new CalcError("#REF!", `引用越界：${indexToCol(Math.max(col, 1))}${row}`);
  }
  const ref = `${indexToCol(col)}${row}`;
  const cells = sheetCells(wb, sheet);
  if (!cells) throw sheetMissing(sheet);
  const key = cellKey(sheet, ref);
  const hit = wb.memo.get(key);
  if (hit !== undefined) return hit;
  const cell = cells.get(ref);
  if (!cell) return null;
  // 外部格只认缓存值、不重算外部公式（第 435 批）。
  if (isExternalSheet(sheet)
    || cell.formula === undefined || cell.formula === "") {
    wb.memo.set(key, cell.value);
    return cell.value;
  }
  const at = wb.visiting.indexOf(key);
  if (at >= 0) {
    const chain = [...wb.visiting.slice(at), key]
      .map((k) => {
        const cut = k.lastIndexOf("\u0000");
        return `${displaySheet(k.slice(0, cut))}!${k.slice(cut + 1)}`;
      }).join(" → ");
    throw new CalcError("#CYCLE!", `循环引用：${chain}`);
  }
  wb.visiting.push(key);
  try {
    const value = evalFormula(wb, sheet, cell.formula);
    wb.memo.set(key, value);
    return value;
  } finally {
    wb.visiting.pop();
  }
}

/**
 * 定义名查找（第 365 批）：限定引用先查该表表级、再工作簿级；
 * 裸名先查当前表表级、再工作簿级（Excel 口径）。名字不分大小写。
 * 第 435 批：外部限定（[1]!名/'[1]表'!名）与外部语境裸名
 * 只查该外部簿的表级/簿级作用域，不回落内部定义名；
 * 外部定义名公式里的裸表限定按所在簿解析。
 */
function lookupDefinedName(
  wb: Workbook, sheet: string, name: string, qualifier?: string,
): { def: DefinedNameInput; key: string } | null {
  let scopes: string[];
  if (qualifier !== undefined) {
    const q = resolveSheetKey(wb, sheet, qualifier);
    scopes = isExternalSheet(q) ? [q, extBookScope(q)] : [q, ""];
  } else if (isExternalSheet(sheet)) {
    scopes = [sheet, extBookScope(sheet)];
  } else {
    scopes = [sheet, ""];
  }
  for (const scope of scopes) {
    const key = `${scope}\u0000${name.toUpperCase()}`;
    const def = wb.names.get(key);
    if (def) return { def, key };
  }
  return null;
}

/** 定义公式解析（第 435 批起外部引用照常解析、按缓存求值）。 */
function definedNameAst(def: DefinedNameInput): Ast {
  const src = def.formula.startsWith("=") ? def.formula.slice(1) : def.formula;
  if (src.length > SHEET_CALC_MAX_FORMULA_CHARS) {
    throw new CalcError("#VALUE!", `定义名 ${def.name} 公式超过上限 ${SHEET_CALC_MAX_FORMULA_CHARS} 字`);
  }
  return new Parser(tokenize(src)).parse();
}

function evalDefinedName(
  wb: Workbook, sheet: string, name: string, qualifier?: string,
): EvalValue {
  const hit = lookupDefinedName(wb, sheet, name, qualifier);
  if (!hit) {
    // 裸表名回数据区值（第 401 批，聚合扁平收集）；外部语境不认。
    const t = qualifier === undefined && !isExternalSheet(sheet)
      ? wb.tables.get(name.toUpperCase()) : undefined;
    if (t) return rectValues(wb, tableDataRect(t));
    throw new CalcError(
      "#NAME?",
      `定义名不存在：${qualifier ? `${displaySheet(qualifier)}!` : ""}${name}`,
    );
  }
  const at = wb.nameVisiting.indexOf(hit.key);
  if (at >= 0) {
    const chain = [...wb.nameVisiting.slice(at), hit.key]
      .map((k) => {
        const cut = k.lastIndexOf("\u0000");
        const scope = k.slice(0, cut);
        return scope
          ? `${displaySheet(scope)}!${k.slice(cut + 1)}`
          : k.slice(cut + 1);
      }).join(" → ");
    throw new CalcError("#CYCLE!", `定义名循环引用：${chain}`);
  }
  wb.nameVisiting.push(hit.key);
  try {
    // 表级定义在所属表语境求值；工作簿级未限定引用按调用表解析。
    return evalAst(wb, hit.def.sheet ?? sheet, definedNameAst(hit.def));
  } finally {
    wb.nameVisiting.pop();
  }
}

function toNumber(v: SheetValue, what: string): number {
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = v.trim();
  if (s === "") return 0;
  if (/^true$/i.test(s)) return 1;
  if (/^false$/i.test(s)) return 0;
  const n = Number(s.replace(/%$/, ""));
  if (Number.isFinite(n) && /^[+-]?[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?%?$/.test(s)) {
    return s.endsWith("%") ? n / 100 : n;
  }
  throw new CalcError("#VALUE!", `${what}不是数值：${v}`);
}

function toBool(v: SheetValue): boolean {
  if (typeof v === "boolean") return v;
  if (v === null) return false;
  if (typeof v === "number") return v !== 0;
  if (/^true$/i.test(v.trim())) return true;
  if (/^false$/i.test(v.trim())) return false;
  throw new CalcError("#VALUE!", `条件不是布尔值：${v}`);
}

function toText(v: SheetValue): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

function scalar(v: EvalValue, what: string): SheetValue {
  if (Array.isArray(v)) throw new CalcError("#VALUE!", `${what}不能直接用区域引用`);
  return v;
}

function compare(op: string, a: SheetValue, b: SheetValue): boolean {
  // Excel 类型序：数值 < 文本 < 布尔；文本比较不分大小写。
  const rank = (v: SheetValue): number =>
    v === null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : 3;
  const norm = (v: SheetValue, other: SheetValue): SheetValue =>
    v === null ? (typeof other === "string" ? "" : typeof other === "boolean" ? false : 0) : v;
  const x = norm(a, b);
  const y = norm(b, a);
  let c: number;
  if (rank(x) !== rank(y)) c = rank(x) - rank(y);
  else if (typeof x === "number" && typeof y === "number") c = x - y;
  else if (typeof x === "boolean" && typeof y === "boolean") c = Number(x) - Number(y);
  else {
    const xs = String(x).toLowerCase();
    const ys = String(y).toLowerCase();
    c = xs < ys ? -1 : xs > ys ? 1 : 0;
  }
  switch (op) {
    case "=": return c === 0;
    case "<>": return c !== 0;
    case "<": return c < 0;
    case ">": return c > 0;
    case "<=": return c <= 0;
    default: return c >= 0;
  }
}

/** 聚合函数收集数值：区域内只认数值格，直接标量参数尝试强转。 */
function collectNumbers(wb: Workbook, sheet: string, args: Ast[], fn: string): number[] {
  const nums: number[] = [];
  for (const arg of args) {
    const v = evalAst(wb, sheet, arg);
    if (Array.isArray(v)) {
      for (const item of v) if (typeof item === "number") nums.push(item);
    } else if (v !== null) {
      nums.push(toNumber(v, `${fn} 参数`));
    }
  }
  return nums;
}

/**
 * A 变体收集（第 373 批，AVERAGEA/MINA/MAXA/STDEVA 等）：
 * 区域内数值照认、TRUE 按 1、FALSE 与文本（含数值文本）
 * 按 0、空格忽略（Excel 口径，与 collectNumbers 只认数值
 * 格不同）；直接标量参数数值文本强转、布尔按 1/0、其余
 * 文本按 0，空格引用忽略。
 */
function collectNumbersA(wb: Workbook, sheet: string, args: Ast[], fn: string): number[] {
  const nums: number[] = [];
  for (const arg of args) {
    const v = evalAst(wb, sheet, arg);
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item === null) continue;
        nums.push(typeof item === "number" ? item
          : typeof item === "boolean" ? (item ? 1 : 0) : 0);
      }
    } else if (v !== null) {
      try {
        nums.push(toNumber(v, `${fn} 参数`));
      } catch (e) {
        if (!(e instanceof CalcError) || e.code !== "#VALUE!") throw e;
        nums.push(0);
      }
    }
  }
  return nums;
}

function arity(name: string, args: Ast[], min: number, max: number): void {
  if (args.length < min || args.length > max) {
    throw new CalcError("#VALUE!", `${name} 需要 ${min === max ? min : `${min}–${max}`} 个参数，收到 ${args.length} 个`);
  }
}

function numArg(wb: Workbook, sheet: string, arg: Ast, name: string): number {
  return toNumber(scalar(evalAst(wb, sheet, arg), `${name} 参数`), `${name} 参数`);
}

function textArg(wb: Workbook, sheet: string, arg: Ast, name: string): string {
  return toText(scalar(evalAst(wb, sheet, arg), `${name} 参数`));
}

/** 计数类参数：Excel 口径向零截断为整数。 */
function intArg(wb: Workbook, sheet: string, arg: Ast, name: string): number {
  return Math.trunc(numArg(wb, sheet, arg, name));
}

function finiteResult(name: string, v: number): number {
  if (!Number.isFinite(v)) throw new CalcError("#NUM!", `${name} 结果不是有限数值`);
  return v;
}

/**
 * 十进制位舍入（ROUND 半值远离零 / ROUNDUP 远离零 / ROUNDDOWN
 * 向零）：按最短十进制表示的数字串舍入，避开二进制浮点让
 * ROUND(2.675,2) 误得 2.67（Excel 得 2.68）。
 */
function roundDecimal(x: number, digits: number, mode: "nearest" | "up" | "down"): number {
  if (x === 0) return 0;
  if (digits > 308 || digits < -308) {
    throw new CalcError("#NUM!", `舍入位数超出可表示范围：${digits}`);
  }
  const sign = x < 0 ? -1 : 1;
  const [mant, expText] = Math.abs(x).toExponential().split("e") as [string, string];
  const exp = Number(expText);
  const digitStr = mant.replace(".", "").replace(/0+$/, "") || "0";
  // 舍入点前保留的数字个数（可为负：整个数都在舍入点之后）。
  const keep = exp + 1 + digits;
  if (keep >= digitStr.length) return x;
  let kept = keep > 0 ? digitStr.slice(0, keep) : "";
  const rest = keep > 0 ? digitStr.slice(keep) : digitStr;
  const firstDiscarded = keep === 0 ? (rest[0] as string) : keep < 0 ? "0" : (rest[0] as string);
  const inc = mode === "up"
    ? /[1-9]/.test(rest)
    : mode === "nearest" && firstDiscarded >= "5";
  if (inc) {
    const chars = kept.split("");
    let i = chars.length - 1;
    for (; i >= 0; i--) {
      if (chars[i] !== "9") { chars[i] = String(Number(chars[i]) + 1); break; }
      chars[i] = "0";
    }
    if (i < 0) chars.unshift("1");
    kept = chars.join("");
  }
  if (kept === "" || /^0+$/.test(kept)) return 0;
  return finiteResult("ROUND", sign * Number(`${kept}e${-digits}`));
}

/**
 * 逻辑函数收集：区域内只认布尔/数值格（文本与空格忽略，同
 * Excel 引用口径），直接标量参数按 toBool 强转；一个逻辑值都
 * 没有回 #VALUE! 明示。
 */
function collectLogicals(wb: Workbook, sheet: string, args: Ast[], fn: string): boolean[] {
  const out: boolean[] = [];
  for (const arg of args) {
    const v = evalAst(wb, sheet, arg);
    if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "boolean") out.push(item);
        else if (typeof item === "number") out.push(item !== 0);
      }
    } else if (v !== null) {
      out.push(toBool(v));
    }
  }
  if (out.length === 0) throw new CalcError("#VALUE!", `${fn} 没有可判断的逻辑值`);
  return out;
}

/** 文本函数按 Unicode 码点切分（中文/emoji 不按 UTF-16 单元拆）。 */
function codePoints(s: string): string[] {
  return Array.from(s);
}

/**
 * 条件聚合的区域网格：引用/区域按行优先展开并保留行列尺寸
 * （扁平数组对不齐 SUMIF 求和区与 IFS 多条件区）。forceDims
 * 给定时自左上角锚定按该尺寸扩区（SUMIF 求和区口径）；标量
 * 只在单格尺寸时认，多格明示报错不猜。
 */
interface RangeGrid {
  values: SheetValue[]; rows: number; cols: number;
  /** 整列/整行引用：网格只展开到表已用范围，范围外是空格。 */
  wholeCol?: boolean; wholeRow?: boolean;
  /** 整列/整行概念行列数上限（交集可不从 1 起，第 393 批）。 */
  rowLimit?: number | undefined; colLimit?: number | undefined;
}

const MAX_ROW = 1048576;
const MAX_COL = 16384;

/** 表已用范围（有格子的最大行/列，空表为 0）。 */
function sheetExtent(wb: Workbook, sheet: string): { maxRow: number; maxCol: number } {
  const hit = wb.extentCache.get(sheet);
  if (hit) return hit;
  const cells = sheetCells(wb, sheet);
  if (!cells) throw sheetMissing(sheet);
  let maxRow = 0;
  let maxCol = 0;
  for (const ref of cells.keys()) {
    const r = parseRefText(ref);
    if (!r) continue;
    if (r.row > maxRow) maxRow = r.row;
    if (r.col > maxCol) maxCol = r.col;
  }
  const extent = { maxRow, maxCol };
  wb.extentCache.set(sheet, extent);
  return extent;
}

interface RangeBounds {
  /** 首张目标表（targets[0]）。 */
  target: string;
  /** 全部目标表：普通区域一张，三维引用为两端之间全部表。 */
  targets: string[];
  c1: number; r1: number; c2: number; r2: number;
  wholeCol: boolean; wholeRow: boolean;
}

/**
 * 区域两端解析为具体边界（第 369 批）：整列 A:B 展开到
 * 目标表已用最大行、整行 1:3 展开到已用最大列（范围外
 * 全是空格，聚合/查找结果与全展开一致；COUNTBLANK 与
 * INDEX 越界空格另行按全尺寸算）。混合端（A1:B）不合法。
 * 第 389 批：三维引用（sheetSpan 给定，或双端表名不同
 * 如 Sheet1!A1:Sheet3!B2）按工作簿表序展开两端表之间
 * 全部表（端点顺序反了照认）；整列/整行已用范围取各表
 * 最大者。端点表不存在 #REF!。
 */
function rangeBounds(
  wb: Workbook, sheet: string, from: string, to: string,
  sheetSpan?: [string, string],
): RangeBounds {
  const a = parseRangeEnd(from);
  const b = parseRangeEnd(to);
  if (!a || !b) throw new CalcError("#REF!", `区域引用不合法：${from}:${to}`);
  // 外部定义名公式里的裸表名按所在簿解析（第 435 批）。
  if (a.sheet !== null) a.sheet = resolveSheetKey(wb, sheet, a.sheet);
  if (b.sheet !== null) b.sheet = resolveSheetKey(wb, sheet, b.sheet);
  const span = sheetSpan
    ? [resolveSheetKey(wb, sheet, sheetSpan[0]),
      resolveSheetKey(wb, sheet, sheetSpan[1])] as [string, string]
    : (a.sheet !== null && b.sheet !== null && a.sheet !== b.sheet
      ? [a.sheet, b.sheet] as [string, string]
      : undefined);
  let targets: string[];
  if (span) {
    if (isExternalSheet(span[0]) || isExternalSheet(span[1])) {
      // 外部三维（第 435 批）：两端须同一外部簿，按该簿表序展开。
      if (!isExternalSheet(span[0]) || !isExternalSheet(span[1])
        || extBookScope(span[0]) !== extBookScope(span[1])) {
        throw new CalcError(
          "#REF!",
          `三维引用两端须在同一工作簿：${displaySheet(span[0])}:${displaySheet(span[1])}`,
        );
      }
      const order = wb.externalOrder.get(extKeyBook(span[0])) ?? [];
      const i = order.indexOf(span[0]);
      const j = order.indexOf(span[1]);
      if (i < 0) throw sheetMissing(span[0]);
      if (j < 0) throw sheetMissing(span[1]);
      targets = order.slice(Math.min(i, j), Math.max(i, j) + 1);
    } else {
      const order = [...wb.sheets.keys()];
      const i = order.indexOf(span[0]);
      const j = order.indexOf(span[1]);
      if (i < 0) throw new CalcError("#REF!", `表不存在：${span[0]}`);
      if (j < 0) throw new CalcError("#REF!", `表不存在：${span[1]}`);
      targets = order.slice(Math.min(i, j), Math.max(i, j) + 1);
    }
  } else {
    targets = [a.sheet ?? b.sheet ?? sheet];
  }
  const target = targets[0] as string;
  for (const end of [a, b]) {
    if (end.col !== null && (end.col < 1 || end.col > MAX_COL)) {
      throw new CalcError("#REF!", `引用列越界：${from}:${to}`);
    }
    if (end.row !== null && (end.row < 1 || end.row > MAX_ROW)) {
      throw new CalcError("#REF!", `引用行越界：${from}:${to}`);
    }
  }
  if (a.row === null && b.row === null && a.col !== null && b.col !== null) {
    const maxRow = Math.max(...targets.map((t) => sheetExtent(wb, t).maxRow));
    return {
      target, targets, c1: Math.min(a.col, b.col), c2: Math.max(a.col, b.col),
      r1: 1, r2: maxRow, wholeCol: true, wholeRow: false,
    };
  }
  if (a.col === null && b.col === null && a.row !== null && b.row !== null) {
    const maxCol = Math.max(...targets.map((t) => sheetExtent(wb, t).maxCol));
    return {
      target, targets, r1: Math.min(a.row, b.row), r2: Math.max(a.row, b.row),
      c1: 1, c2: maxCol, wholeCol: false, wholeRow: true,
    };
  }
  if (a.col === null || a.row === null || b.col === null || b.row === null) {
    throw new CalcError("#REF!", `区域引用不合法：${from}:${to}`);
  }
  return {
    target, targets,
    c1: Math.min(a.col, b.col), c2: Math.max(a.col, b.col),
    r1: Math.min(a.row, b.row), r2: Math.max(a.row, b.row),
    wholeCol: false, wholeRow: false,
  };
}

/**
 * 引用矩形（第 393 批，交集运算符用）：整列矩形行界为
 * 1..MAX_ROW、整行矩形列界为 1..MAX_COL，wholeCol/
 * wholeRow 标记该维无界（展开时只到表已用范围，
 * COUNTBLANK 按全尺寸算）；显式大区域不带标记、照常
 * 受区域格数上限约束。
 */
interface RefRect {
  sheet: string;
  c1: number; r1: number; c2: number; r2: number;
  wholeCol: boolean; wholeRow: boolean;
}

/** 表格数据区矩形（裸表名与 Table[#Data] 口径，第 401 批）。 */
function tableDataRect(t: ResolvedTable): RefRect {
  return {
    sheet: t.sheet, c1: t.c1, c2: t.c2,
    r1: t.r1 + (t.header ? 1 : 0),
    r2: t.r2 - (t.totals ? 1 : 0),
    wholeCol: false, wholeRow: false,
  };
}

/** 结构化引用列名反转义：']、'[、'#、'@、'' 还原（第 401 批）。 */
function unescapeColumnName(s: string): string {
  return s.replace(/'([\[\]#@'])/g, "$1");
}

/** 规格顶层逗号拆项（嵌套方括号与单引号转义内不拆）。 */
function splitSpecItems(spec: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i] as string;
    if (c === "'" && i + 1 < spec.length) {
      cur += c + spec[++i];
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]") depth--;
    if (c === "," && depth === 0) {
      items.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  items.push(cur);
  return items;
}

/**
 * 结构化引用解析为矩形（第 401 批）：Table[列] 数据区单列、
 * [[#All]/[#Data]/[#Headers]/[#Totals]] 整段、[@列] 与
 * [[#This Row],[列]] 本行、[[列1]:[列2]] 列区间，段与列
 * 可组合（[[#Totals],[列]]）。表/列不存在、规格不合明示
 * #REF!；本行公式格不在该表数据区明示 #VALUE!（同 Excel
 * 隐式交集无交点口径）。列名不分大小写。表名为空是表内
 * 隐式引用（第 403 批）：按公式格（visiting 栈顶）所在的
 * 表格解析，含表头/汇总行；不在任何表格内 #REF!、落在
 * 多张重叠表格内 #VALUE! 明示不猜（Excel 本不许表格重叠，
 * 本引擎登记时未拦，解析时明示）。
 */
function tableRect(wb: Workbook, tableName: string, spec: string): RefRect {
  let t = tableName === "" ? undefined : wb.tables.get(tableName.toUpperCase());
  if (tableName === "") {
    const top = wb.visiting[wb.visiting.length - 1] ?? "";
    const at = top.indexOf("\u0000");
    const hereSheet = at < 0 ? null : top.slice(0, at);
    const here = at < 0 ? null : parseRefText(top.slice(at + 1));
    const hits = here && hereSheet !== null
      ? [...wb.tables.values()].filter((x) => x.sheet === hereSheet
        && here.col >= x.c1 && here.col <= x.c2
        && here.row >= x.r1 && here.row <= x.r2)
      : [];
    if (hits.length === 0) {
      throw new CalcError(
        "#REF!",
        `表内隐式结构化引用 [${spec}] 的公式格不在任何表格内`,
      );
    }
    if (hits.length > 1) {
      throw new CalcError(
        "#VALUE!",
        `表内隐式结构化引用 [${spec}] 的公式格落在多张重叠表格内（${hits.map((x) => x.name).join("、")}），不猜取哪张`,
      );
    }
    t = hits[0];
  }
  if (!t) throw new CalcError("#REF!", `表格不存在：${tableName}`);
  type Section = "all" | "data" | "headers" | "totals" | "thisrow";
  let section: Section | null = null;
  let cols: [string, string] | null = null;
  const setSection = (s: Section): void => {
    if (section !== null && section !== s) {
      throw new CalcError("#REF!", `结构化引用规格冲突：${tableName}[${spec}]`);
    }
    section = s;
  };
  const setCols = (a: string, b: string): void => {
    if (cols !== null) {
      throw new CalcError("#REF!", `结构化引用规格重复给列：${tableName}[${spec}]`);
    }
    cols = [a, b];
  };
  for (const rawItem of splitSpecItems(spec)) {
    const item = rawItem.trim();
    if (item === "") {
      throw new CalcError("#REF!", `结构化引用规格为空：${tableName}[${spec}]`);
    }
    // 列区间 [列1]:[列2]（两端各自带方括号）。
    const rangeM = /^\[([\s\S]*)\]:\[([\s\S]*)\]$/.exec(item);
    if (rangeM) {
      setCols(
        unescapeColumnName((rangeM[1] as string).trim()),
        unescapeColumnName((rangeM[2] as string).trim()),
      );
      continue;
    }
    const bracketed = item.startsWith("[") && item.endsWith("]");
    const content = (bracketed ? item.slice(1, -1) : item).trim();
    const low = content.toLowerCase();
    if (low === "#all") { setSection("all"); continue; }
    if (low === "#data") { setSection("data"); continue; }
    if (low === "#headers") { setSection("headers"); continue; }
    if (low === "#totals") { setSection("totals"); continue; }
    if (low === "#this row") { setSection("thisrow"); continue; }
    if (content === "@") { setSection("thisrow"); continue; }
    if (content.startsWith("@") && content.length > 1) {
      // [@列] 本行单列简写。
      setSection("thisrow");
      const col = unescapeColumnName(content.slice(1).trim());
      setCols(col, col);
      continue;
    }
    if (content.startsWith("#")) {
      throw new CalcError("#REF!", `结构化引用规格不认：${content}`);
    }
    const col = unescapeColumnName(content);
    setCols(col, col);
  }
  if (section === null && cols === null) {
    throw new CalcError("#REF!", `结构化引用规格为空：${tableName}[${spec}]`);
  }
  const data = tableDataRect(t);
  let r1: number;
  let r2: number;
  const sec: Section = (section as Section | null) ?? "data";
  switch (sec) {
    case "all": r1 = t.r1; r2 = t.r2; break;
    case "headers":
      if (!t.header) {
        throw new CalcError("#REF!", `表格 ${t.name} 没有表头行，#Headers 无所指`);
      }
      r1 = t.r1; r2 = t.r1;
      break;
    case "totals":
      if (!t.totals) {
        throw new CalcError("#REF!", `表格 ${t.name} 没有汇总行，#Totals 无所指`);
      }
      r1 = t.r2; r2 = t.r2;
      break;
    case "thisrow": {
      const top = wb.visiting[wb.visiting.length - 1] ?? "";
      const at = top.indexOf("\u0000");
      const hereSheet = at < 0 ? null : top.slice(0, at);
      const here = at < 0 ? null : parseRefText(top.slice(at + 1));
      if (!here || hereSheet !== t.sheet
        || here.row < data.r1 || here.row > data.r2) {
        throw new CalcError(
          "#VALUE!",
          `结构化引用本行 @ 的公式格不在表格 ${t.name} 的数据区内`,
        );
      }
      r1 = here.row; r2 = here.row;
      break;
    }
    default: r1 = data.r1; r2 = data.r2;
  }
  let c1 = t.c1;
  let c2 = t.c2;
  const colPair = cols as [string, string] | null;
  if (colPair !== null) {
    const idx = (name: string): number => {
      const i = t.columns.findIndex(
        (c) => c.toLowerCase() === name.toLowerCase(),
      );
      if (i < 0) {
        throw new CalcError(
          "#REF!",
          `表格 ${t.name} 没有列：${name}（现有列：${t.columns.join("、")}）`,
        );
      }
      return t.c1 + i;
    };
    const a = idx(colPair[0]);
    const b = idx(colPair[1]);
    c1 = Math.min(a, b);
    c2 = Math.max(a, b);
  }
  return { sheet: t.sheet, c1, c2, r1, r2, wholeCol: false, wholeRow: false };
}

/**
 * 引用形状拆为矩形清单：单格/区域/三维（逐表）/联合
 * （各区）/交集（两两重叠，联合分配、空区丢弃）/定义名
 * （指向引用形状时递归）。非引用形状（标量表达式、常量
 * 定义名等）回 null 由调用方决定口径；交集两端非引用
 * 明示 #VALUE!，交集为空 #NULL!（Excel 口径）。
 */
function refRects(wb: Workbook, sheet: string, arg: Ast): RefRect[] | null {
  if (arg.k === "ref") {
    const r = parseRefText(arg.v);
    if (!r) throw new CalcError("#REF!", `引用不合法：${arg.v}`);
    if (r.col < 1 || r.col > MAX_COL || r.row < 1 || r.row > MAX_ROW) {
      throw new CalcError("#REF!", `引用越界：${arg.v}`);
    }
    return [{
      sheet: resolveSheetKey(wb, sheet, r.sheet ?? sheet),
      c1: r.col, c2: r.col, r1: r.row, r2: r.row,
      wholeCol: false, wholeRow: false,
    }];
  }
  if (arg.k === "range") {
    const bounds = rangeBounds(wb, sheet, arg.from, arg.to, arg.sheetSpan);
    return bounds.targets.map((target) => ({
      sheet: target,
      c1: bounds.c1, r1: bounds.r1,
      c2: bounds.wholeRow ? MAX_COL : bounds.c2,
      r2: bounds.wholeCol ? MAX_ROW : bounds.r2,
      wholeCol: bounds.wholeCol, wholeRow: bounds.wholeRow,
    }));
  }
  if (arg.k === "tref") {
    return [tableRect(wb, arg.table, arg.spec)];
  }
  if (arg.k === "union") {
    const out: RefRect[] = [];
    for (const part of arg.parts) {
      const sub = refRects(wb, sheet, part);
      if (!sub) return null;
      out.push(...sub);
    }
    return out;
  }
  if (arg.k === "name") {
    const hit = lookupDefinedName(wb, sheet, arg.v, arg.sheet);
    if (!hit) {
      // 裸表名回数据区（第 401 批，Excel 口径）；外部语境不认。
      const t = arg.sheet === undefined && !isExternalSheet(sheet)
        ? wb.tables.get(arg.v.toUpperCase()) : undefined;
      if (t) return [tableDataRect(t)];
      throw new CalcError(
        "#NAME?",
        `定义名不存在：${arg.sheet ? `${displaySheet(arg.sheet)}!` : ""}${arg.v}`,
      );
    }
    if (wb.nameVisiting.includes(hit.key)) {
      throw new CalcError("#CYCLE!", `定义名循环引用：${arg.v}`);
    }
    const defAst = definedNameAst(hit.def);
    if (defAst.k !== "ref" && defAst.k !== "range" && defAst.k !== "name"
      && defAst.k !== "tref"
      && defAst.k !== "union" && defAst.k !== "intersect"
      && defAst.k !== "implicit") return null;
    wb.nameVisiting.push(hit.key);
    try {
      return refRects(wb, hit.def.sheet ?? sheet, defAst);
    } finally {
      wb.nameVisiting.pop();
    }
  }
  if (arg.k === "implicit") {
    // 隐式交集是单格引用（第 395 批）：交集/联合/COUNTBLANK
    // 全尺寸等按这一格算；非引用内层（@标量）回 null。
    const cell = implicitCell(wb, sheet, arg.a);
    if (!cell) return null;
    return [{
      sheet: cell.sheet, c1: cell.col, c2: cell.col,
      r1: cell.row, r2: cell.row, wholeCol: false, wholeRow: false,
    }];
  }
  if (arg.k === "intersect") {
    const left = refRects(wb, sheet, arg.a);
    const right = refRects(wb, sheet, arg.b);
    if (!left || !right) {
      throw new CalcError("#VALUE!", "交集运算符两端须是引用/区域");
    }
    const out: RefRect[] = [];
    for (const x of left) {
      for (const y of right) {
        if (x.sheet !== y.sheet) continue;
        const c1 = Math.max(x.c1, y.c1);
        const c2 = Math.min(x.c2, y.c2);
        const r1 = Math.max(x.r1, y.r1);
        const r2 = Math.min(x.r2, y.r2);
        if (c1 > c2 || r1 > r2) continue;
        out.push({
          sheet: x.sheet, c1, c2, r1, r2,
          wholeCol: x.wholeCol && y.wholeCol,
          wholeRow: x.wholeRow && y.wholeRow,
        });
      }
    }
    if (out.length === 0) {
      throw new CalcError("#NULL!", "交集为空（两区域不重叠）");
    }
    return out;
  }
  return null;
}

/**
 * 隐式交集取格（第 395 批）：@区域 按公式所在格取交点
 * ——单列区域按公式行、单行区域按公式列、二维区域按
 * 行列交点（单格区域即该格）；公式行/列落在区域外
 * #VALUE!（同 Excel）。公式所在格取 visiting 栈顶（被
 * 引用的公式格求值时栈顶是它自己，@ 用它自己的行列）。
 * 联合/三维/多区交集逐区试，多区同时命中明示 #VALUE!
 * 不猜（Excel 口径未定处不编）；非引用形状（标量表达式、
 * 常量定义名）回 null 由调用方按标量处理。
 */
function implicitCell(
  wb: Workbook, sheet: string, arg: Ast,
): { sheet: string; col: number; row: number } | null {
  const rects = refRects(wb, sheet, arg);
  if (!rects) return null;
  const top = wb.visiting[wb.visiting.length - 1] ?? "";
  const at = top.lastIndexOf("\u0000");
  const here = at < 0 ? null : parseRefText(top.slice(at + 1));
  if (!here) {
    throw new CalcError("#VALUE!", "隐式交集 @ 需要公式所在格，当前无公式语境");
  }
  const hits: { sheet: string; col: number; row: number }[] = [];
  for (const rect of rects) {
    const row = rect.r1 === rect.r2 ? rect.r1
      : here.row >= rect.r1 && here.row <= rect.r2 ? here.row : null;
    const col = rect.c1 === rect.c2 ? rect.c1
      : here.col >= rect.c1 && here.col <= rect.c2 ? here.col : null;
    if (row !== null && col !== null) hits.push({ sheet: rect.sheet, col, row });
  }
  if (hits.length === 0) {
    throw new CalcError(
      "#VALUE!",
      `隐式交集 @ 无交点：公式格 ${indexToCol(here.col)}${here.row} 的行/列不在区域内`,
    );
  }
  if (hits.length > 1) {
    throw new CalcError("#VALUE!", "隐式交集 @ 多区同时命中，不猜取哪一区");
  }
  return hits[0] as { sheet: string; col: number; row: number };
}

/** 矩形展开值（整列/整行只到表已用范围，范围外空格不列）。 */
function rectValues(wb: Workbook, rect: RefRect): SheetValue[] {
  const extent = sheetExtent(wb, rect.sheet);
  const r2 = rect.wholeCol ? Math.min(rect.r2, extent.maxRow) : rect.r2;
  const c2 = rect.wholeRow ? Math.min(rect.c2, extent.maxCol) : rect.c2;
  const count = Math.max(c2 - rect.c1 + 1, 0) * Math.max(r2 - rect.r1 + 1, 0);
  if (count > SHEET_CALC_MAX_RANGE_CELLS) {
    throw new CalcError(
      "#VALUE!",
      `区域共 ${count} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
    );
  }
  const out: SheetValue[] = [];
  for (let row = rect.r1; row <= r2; row++) {
    for (let col = rect.c1; col <= c2; col++) {
      out.push(resolveCell(wb, rect.sheet, col, row));
    }
  }
  return out;
}

function gridArg(
  wb: Workbook, sheet: string, arg: Ast, name: string,
  forceDims?: { rows: number; cols: number },
): RangeGrid {
  if (arg.k === "name") {
    // 定义名区域：定义是引用/区域/另一名字时递归保留行列尺寸
    // （INDEX/VLOOKUP/条件聚合对齐用）；表达式定义只认标量。
    const hit = lookupDefinedName(wb, sheet, arg.v, arg.sheet);
    if (!hit) {
      // 裸表名按数据区网格收（第 401 批）；外部语境不认。
      const t = arg.sheet === undefined && !isExternalSheet(sheet)
        ? wb.tables.get(arg.v.toUpperCase()) : undefined;
      if (t) {
        return gridArg(wb, sheet, { k: "tref", table: t.name, spec: "#Data" }, name, forceDims);
      }
      throw new CalcError("#NAME?", `定义名不存在：${arg.sheet ? `${displaySheet(arg.sheet)}!` : ""}${arg.v}`);
    }
    if (wb.nameVisiting.includes(hit.key)) {
      throw new CalcError("#CYCLE!", `定义名循环引用：${arg.v}`);
    }
    const defAst = definedNameAst(hit.def);
    wb.nameVisiting.push(hit.key);
    try {
      const ctx = hit.def.sheet ?? sheet;
      if (defAst.k === "ref" || defAst.k === "range" || defAst.k === "name"
        || defAst.k === "tref" || defAst.k === "array"
        || defAst.k === "union" || defAst.k === "intersect"
        || defAst.k === "binary" || defAst.k === "unary"
        || defAst.k === "call") {
        return gridArg(wb, ctx, defAst, name, forceDims);
      }
      const v = evalAst(wb, ctx, defAst);
      if (Array.isArray(v)) {
        throw new CalcError("#VALUE!", `${name} 定义名 ${arg.v} 不是引用/区域，无法确定行列尺寸`);
      }
      if (forceDims && forceDims.rows * forceDims.cols > 1) {
        throw new CalcError("#VALUE!", `${name} 求和区须是引用/区域，不能用标量对多格条件区`);
      }
      return { values: [v], rows: 1, cols: 1 };
    } finally {
      wb.nameVisiting.pop();
    }
  }
  if (arg.k === "ref" || arg.k === "range") {
    const bounds = rangeBounds(
      wb, sheet,
      arg.k === "ref" ? arg.v : arg.from,
      arg.k === "ref" ? arg.v : arg.to,
      arg.k === "range" ? arg.sheetSpan : undefined,
    );
    if (bounds.targets.length > 1) {
      // 需要行列尺寸的函数认不了跨多表区域（第 389 批）：
      // Excel 里 COUNTIF/VLOOKUP 等同样不支持三维引用；
      // INDEX 先按 area_num 选表（第 391 批）再走这里。
      throw new CalcError(
        "#VALUE!",
        `${name} 不支持三维引用（跨多表区域 ${bounds.targets[0]}:${bounds.targets[bounds.targets.length - 1]}）`,
      );
    }
    const rows = forceDims?.rows ?? Math.max(bounds.r2 - bounds.r1 + 1, 0);
    const cols = forceDims?.cols ?? Math.max(bounds.c2 - bounds.c1 + 1, 0);
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError("#VALUE!", `${name} 区域共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`);
    }
    const values: SheetValue[] = [];
    for (let row = bounds.r1; row < bounds.r1 + rows; row++) {
      for (let col = bounds.c1; col < bounds.c1 + cols; col++) {
        values.push(resolveCell(wb, bounds.target, col, row));
      }
    }
    return {
      values, rows, cols,
      wholeCol: bounds.wholeCol, wholeRow: bounds.wholeRow,
      rowLimit: bounds.wholeCol ? MAX_ROW - bounds.r1 + 1 : undefined,
      colLimit: bounds.wholeRow ? MAX_COL - bounds.c1 + 1 : undefined,
    };
  }
  if (arg.k === "intersect" || arg.k === "tref") {
    // 交集单区保留行列尺寸（第 393 批）：INDEX/VLOOKUP/
    // 条件聚合等照常对齐；多区（联合分配/跨表）无单一
    // 尺寸，INDEX 先按 area_num 选区，其余明示不猜。
    const rects = refRects(wb, sheet, arg);
    if (!rects || rects.length !== 1) {
      throw new CalcError(
        "#VALUE!",
        `${name} 不支持多区交集引用（无单一的行列尺寸）`,
      );
    }
    const rect = rects[0] as RefRect;
    const extent = sheetExtent(wb, rect.sheet);
    const effRows = rect.wholeCol
      ? Math.max(Math.min(rect.r2, extent.maxRow) - rect.r1 + 1, 0)
      : rect.r2 - rect.r1 + 1;
    const effCols = rect.wholeRow
      ? Math.max(Math.min(rect.c2, extent.maxCol) - rect.c1 + 1, 0)
      : rect.c2 - rect.c1 + 1;
    const rows = forceDims?.rows ?? effRows;
    const cols = forceDims?.cols ?? effCols;
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError("#VALUE!", `${name} 区域共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`);
    }
    const values: SheetValue[] = [];
    for (let row = rect.r1; row < rect.r1 + rows; row++) {
      for (let col = rect.c1; col < rect.c1 + cols; col++) {
        values.push(resolveCell(wb, rect.sheet, col, row));
      }
    }
    return {
      values, rows, cols,
      wholeCol: rect.wholeCol, wholeRow: rect.wholeRow,
      rowLimit: rect.wholeCol ? rect.r2 - rect.r1 + 1 : undefined,
      colLimit: rect.wholeRow ? rect.c2 - rect.c1 + 1 : undefined,
    };
  }
  if (arg.k === "array") {
    // 数组常量保留行列尺寸（第 413 批）：INDEX/VLOOKUP/
    // 条件聚合/SUMPRODUCT 等照常对齐；forceDims 给定时
    // 自左上角锚定（SUMIF 求和区口径），超出常量尺寸的
    // 位置按空格计。错误元素整组传播（同 evalAst 口径）。
    const naturalRows = arg.rows.length;
    const naturalCols = (arg.rows[0] as (SheetValue | { err: string })[]).length;
    const rows = forceDims?.rows ?? naturalRows;
    const cols = forceDims?.cols ?? naturalCols;
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError("#VALUE!", `${name} 区域共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`);
    }
    const values: SheetValue[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = r < naturalRows && c < naturalCols
          ? (arg.rows[r] as (SheetValue | { err: string })[])[c] as SheetValue | { err: string }
          : null;
        if (v !== null && typeof v === "object") {
          throw new CalcError(v.err, `数组常量含错误元素 ${v.err}`);
        }
        values.push(v);
      }
    }
    return { values, rows, cols };
  }
  if (arg.k === "binary" || arg.k === "unary") {
    // 数组运算结果保留行列尺寸（第 415 批）：INDEX/
    // VLOOKUP/条件聚合/SUMPRODUCT 等照常对齐；forceDims
    // 给定时自左上角锚定（SUMIF 求和区口径），超出结果
    // 尺寸的位置按空格计；标量表达式对多格条件区仍明示。
    const operand = evalOperand(wb, sheet, arg);
    if (!operand.isArray && forceDims && forceDims.rows * forceDims.cols > 1) {
      throw new CalcError("#VALUE!", `${name} 求和区须是引用/区域，不能用标量对多格条件区`);
    }
    const rows = forceDims?.rows ?? operand.rows;
    const cols = forceDims?.cols ?? operand.cols;
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError("#VALUE!", `${name} 区域共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`);
    }
    const values: SheetValue[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        values.push(r < operand.rows && c < operand.cols
          ? operand.values[r * operand.cols + c] as SheetValue
          : null);
      }
    }
    return { values, rows, cols };
  }
  if (arg.k === "call") {
    // 数组结果/数组参数函数保留行列尺寸（第 417 批）：
    // MODE.MULT/FREQUENCY/RANDARRAY/TREND/GROWTH/LINEST/
    // LOGEST 与数组条件 IF 照常
    // 对齐；forceDims 自左上角锚定同数组运算口径。标量
    // 函数结果按单格收，对多格条件区明示。
    const operand = arrayCallGrid(wb, sheet, arg);
    if (operand) {
      if (!operand.isArray && forceDims && forceDims.rows * forceDims.cols > 1) {
        throw new CalcError("#VALUE!", `${name} 求和区须是引用/区域，不能用标量对多格条件区`);
      }
      const rows = forceDims?.rows ?? operand.rows;
      const cols = forceDims?.cols ?? operand.cols;
      if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
        throw new CalcError("#VALUE!", `${name} 区域共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`);
      }
      const values: SheetValue[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          values.push(r < operand.rows && c < operand.cols
            ? operand.values[r * operand.cols + c] as SheetValue
            : null);
        }
      }
      return { values, rows, cols };
    }
  }
  if (arg.k === "union") {
    // 联合引用多区没有单一的行列尺寸（第 391 批）：INDEX
    // 先按 area_num 选区再走 gridArg，其余需要尺寸的函数
    // 明示不猜（聚合类走 evalAst 扁平收集，不经这里）。
    throw new CalcError(
      "#VALUE!",
      `${name} 不支持联合引用多区（无单一的行列尺寸）`,
    );
  }
  if (forceDims && forceDims.rows * forceDims.cols > 1) {
    throw new CalcError("#VALUE!", `${name} 求和区须是引用/区域，不能用标量对多格条件区`);
  }
  return { values: [scalar(evalAst(wb, sheet, arg), `${name} 区域`)], rows: 1, cols: 1 };
}

/** 标量二元运算（第 415 批抽出，数组运算逐元素同口径）。 */
function applyBinary(op: string, x: SheetValue, y: SheetValue): SheetValue {
  if (op === "&") return toText(x) + toText(y);
  if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
    return compare(op, x, y);
  }
  const a = toNumber(x, "运算左值");
  const b = toNumber(y, "运算右值");
  let result: number;
  switch (op) {
    case "+": result = a + b; break;
    case "-": result = a - b; break;
    case "*": result = a * b; break;
    case "/":
      if (b === 0) throw new CalcError("#DIV/0!", "除数为零");
      result = a / b;
      break;
    case "^":
      if (a === 0 && b < 0) throw new CalcError("#DIV/0!", "零的负幂");
      result = Math.pow(a, b);
      break;
    default: throw new CalcError("#VALUE!", `不支持的运算符：${op}`);
  }
  if (!Number.isFinite(result)) throw new CalcError("#NUM!", "运算结果不是有限数值");
  return result;
}

interface OperandGrid {
  values: SheetValue[]; rows: number; cols: number;
  /** 真数组（多格或数组常量/区域形态）；单格引用与标量为假。 */
  isArray: boolean;
}

/**
 * 运算操作数求值（第 415 批数组运算）：数组常量/区域/
 * 结构化引用/交集/定义名经 gridArg 保留行列尺寸，二元/
 * 一元运算递归逐元素，标量与单行/单列广播；尺寸对不上
 * 的位置同 Excel 回 #N/A（整组传播，未做逐元素错误值，
 * 同数组常量错误元素口径）。整列/整行概念尺寸过大，
 * 数组运算明示 #VALUE! 不猜（已用范围展开会算错）。
 * 每侧只求值一次（RAND 等易失函数不重复抽取）。
 */
function evalOperand(wb: Workbook, sheet: string, ast: Ast): OperandGrid {
  if (ast.k === "binary") {
    const left = evalOperand(wb, sheet, ast.a);
    const right = evalOperand(wb, sheet, ast.b);
    if (!left.isArray && !right.isArray) {
      return {
        values: [applyBinary(ast.op, left.values[0] as SheetValue, right.values[0] as SheetValue)],
        rows: 1, cols: 1, isArray: false,
      };
    }
    const rows = Math.max(left.rows, right.rows);
    const cols = Math.max(left.cols, right.cols);
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError(
        "#VALUE!",
        `数组运算结果共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
      );
    }
    const pick = (o: OperandGrid, r: number, c: number): SheetValue => {
      const rr = o.rows === 1 ? 0 : r;
      const cc = o.cols === 1 ? 0 : c;
      if (rr >= o.rows || cc >= o.cols) {
        throw new CalcError("#N/A", "数组运算两边尺寸对不上，超出位置无值");
      }
      return o.values[rr * o.cols + cc] as SheetValue;
    };
    const values: SheetValue[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        values.push(applyBinary(ast.op, pick(left, r, c), pick(right, r, c)));
      }
    }
    return { values, rows, cols, isArray: true };
  }
  if (ast.k === "unary") {
    const inner = evalOperand(wb, sheet, ast.a);
    const apply = (v: SheetValue): number => {
      const n = toNumber(v, "一元运算对象");
      return ast.op === "%" ? n / 100 : -n;
    };
    return {
      values: inner.values.map(apply),
      rows: inner.rows, cols: inner.cols, isArray: inner.isArray,
    };
  }
  if (ast.k === "array" || ast.k === "range" || ast.k === "tref"
    || ast.k === "intersect" || ast.k === "union" || ast.k === "name"
    || ast.k === "ref") {
    const grid = gridArg(wb, sheet, ast, "数组运算");
    if (grid.wholeCol || grid.wholeRow) {
      throw new CalcError(
        "#VALUE!",
        "整列/整行引用不支持数组运算（概念尺寸过大，不按已用范围猜）",
      );
    }
    // 结构化引用/交集单格（本行单列等）按标量计，
    // Table[@列]+1 回标量；区域/数组常量单格仍是数组。
    const isArray = grid.rows * grid.cols > 1
      || ast.k === "array" || ast.k === "range" || ast.k === "union";
    return { values: grid.values, rows: grid.rows, cols: grid.cols, isArray };
  }
  if (ast.k === "call") {
    // 数组结果函数作运算对象保留尺寸（第 417 批）：
    // MODE.MULT(...)+1、IF(数组条件,...)*2 逐元素照算。
    const operand = arrayCallGrid(wb, sheet, ast);
    if (operand) return operand;
  }
  const v = evalAst(wb, sheet, ast);
  if (Array.isArray(v)) {
    throw new CalcError("#VALUE!", "运算对象是区域，无法确定行列尺寸");
  }
  return { values: [v], rows: 1, cols: 1, isArray: false };
}

/**
 * 回归数组函数（第 419 批）：TREND/GROWTH/LINEST/LOGEST
 * 多元最小二乘（正规方程加部分主元高斯消元，同步求逆供
 * 标准误）。known_y 单列时 known_x 每列一个自变量，单行
 * 时每行一个；known_y 行列都大于 1 明示 #VALUE!。known_x
 * 省略（只能尾随省略，中间省略同全引擎 #VALUE!）按
 * 1..n 序列，new_x 省略按 known_x。y 或任一 x 非数值的
 * 观测整行忽略（同成对统计口径）；new_x 非数值 #VALUE!。
 * const 缺省 TRUE，FALSE 强制截距 0（LOGEST/GROWTH 为
 * b=1）。GROWTH/LOGEST 的 y 须为正，否则 #NUM!（对 ln y
 * 回归后指数还原，stats 标准误为 ln 系数口径同 Excel）。
 * LINEST/LOGEST 系数行按 m_k..m_1、b 序，stats=TRUE 回
 * 五行（系数/标准误/r² 与 se_y/F 与 df/ssreg 与 ssresid，
 * 其余位置 Excel 为 #N/A、逐元素错误值未做回空格；完美
 * 拟合 F 同理回空格）。自变量共线（正规方程奇异）明示
 * #NUM!，不做 Excel 的共线列剔除。观测数少于参数数
 * #NUM!，stats 时自由度不大于 0 #DIV/0!。
 */
function regressionArgGrid(
  wb: Workbook, sheet: string, arg: Ast, name: string,
): RangeGrid {
  if (arg.k === "ref" || arg.k === "range" || arg.k === "name"
    || arg.k === "tref" || arg.k === "array" || arg.k === "union"
    || arg.k === "intersect" || arg.k === "binary"
    || arg.k === "unary" || arg.k === "call") {
    return gridArg(wb, sheet, arg, name);
  }
  return {
    values: [scalar(evalAst(wb, sheet, arg), `${name} 参数`)] as SheetValue[],
    rows: 1, cols: 1,
  };
}

interface RegressionFit {
  /** 自变量系数 m_1..m_k（LOGEST/GROWTH 为 ln 口径）。 */
  coeffs: number[];
  intercept: number;
  /** 系数标准误（同 coeffs 序）与截距标准误。 */
  coeffSe: number[];
  interceptSe: number;
  r2: number;
  seY: number;
  f: number | null;
  df: number;
  ssReg: number;
  ssResid: number;
}

function fitRegression(
  ys: number[], xRows: number[][], withConst: boolean, name: string,
): RegressionFit {
  const n = ys.length;
  const k = (xRows[0] as number[]).length;
  const p = k + (withConst ? 1 : 0);
  if (n === 0) {
    throw new CalcError("#DIV/0!", `${name} 没有成对数值`);
  }
  if (n < p) {
    throw new CalcError(
      "#NUM!", `${name} 观测数 ${n} 少于参数数 ${p}，无法拟合`,
    );
  }
  // 设计矩阵列序：x_1..x_k、常数列（const 时）。
  const design = xRows.map((row) => (withConst ? [...row, 1] : [...row]));
  // 正规方程 A^T A β = A^T y，增广单位阵同步求逆。
  const ata: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
  const aty: number[] = new Array(p).fill(0);
  for (let i = 0; i < n; i++) {
    const row = design[i] as number[];
    for (let a = 0; a < p; a++) {
      aty[a] = (aty[a] as number) + (row[a] as number) * (ys[i] as number);
      for (let b = 0; b < p; b++) {
        (ata[a] as number[])[b] =
          ((ata[a] as number[])[b] as number)
          + (row[a] as number) * (row[b] as number);
      }
    }
  }
  const scale = Math.max(...ata.map((row, i) => Math.abs(row[i] as number)), 0);
  const aug = ata.map((row, i) => [
    ...row,
    aty[i] as number,
    ...Array.from({ length: p }, (_, j) => (i === j ? 1 : 0)),
  ]);
  for (let col = 0; col < p; col++) {
    let pivot = col;
    for (let r = col + 1; r < p; r++) {
      if (Math.abs((aug[r] as number[])[col] as number)
        > Math.abs((aug[pivot] as number[])[col] as number)) pivot = r;
    }
    const pivotVal = (aug[pivot] as number[])[col] as number;
    if (!Number.isFinite(pivotVal)
      || Math.abs(pivotVal) <= scale * 1e-12) {
      throw new CalcError(
        "#NUM!", `${name} 自变量共线或退化，无法拟合（不做共线列剔除）`,
      );
    }
    if (pivot !== col) {
      const tmp = aug[col] as number[];
      aug[col] = aug[pivot] as number[];
      aug[pivot] = tmp;
    }
    const pivotRow = aug[col] as number[];
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const factor = ((aug[r] as number[])[col] as number) / pivotVal;
      if (factor === 0) continue;
      const row = aug[r] as number[];
      for (let c = col; c < row.length; c++) {
        row[c] = (row[c] as number) - factor * (pivotRow[c] as number);
      }
    }
  }
  const beta: number[] = [];
  const invDiag: number[] = [];
  for (let i = 0; i < p; i++) {
    const row = aug[i] as number[];
    const diag = row[i] as number;
    beta.push(finiteResult(name, (row[p] as number) / diag));
    invDiag.push((row[p + 1 + i] as number) / diag);
  }
  const coeffs = beta.slice(0, k);
  const intercept = withConst ? (beta[k] as number) : 0;
  let ssResid = 0;
  let ssReg = 0;
  const yMean = meanOf(ys);
  for (let i = 0; i < n; i++) {
    const row = xRows[i] as number[];
    let fitted = intercept;
    for (let j = 0; j < k; j++) {
      fitted += (coeffs[j] as number) * (row[j] as number);
    }
    const resid = (ys[i] as number) - fitted;
    ssResid += resid * resid;
    const reg = withConst ? fitted - yMean : fitted;
    ssReg += reg * reg;
  }
  const ssTot = ssReg + ssResid;
  const df = n - p;
  const seY = df > 0 ? Math.sqrt(ssResid / df) : 0;
  const seOf = (idx: number): number =>
    seY * Math.sqrt(Math.max(invDiag[idx] as number, 0));
  return {
    coeffs,
    intercept,
    coeffSe: coeffs.map((_, j) => seOf(j)),
    interceptSe: withConst ? seOf(k) : 0,
    r2: ssTot === 0 ? (ssResid === 0 ? 1 : 0) : ssReg / ssTot,
    seY,
    f: df > 0 && ssResid > 0 && k > 0
      ? (ssReg / k) / (ssResid / df)
      : null,
    df,
    ssReg,
    ssResid,
  };
}

/**
 * 数组结果/数组参数函数（第 417 批）：MODE.MULT/
 * FREQUENCY/RANDARRAY 回竖向或矩形网格，IF 条件为数组
 * 时逐元素选分支（三方广播，口径同数组运算，尺寸对不
 * 上 #N/A 整组传播）；IF 条件标量时只求选中分支（惰性
 * 不变），选中分支为数组才回网格。结果经 gridArg 保留
 * 行列尺寸供 INDEX/VLOOKUP/条件聚合/SUMPRODUCT 对齐，
 * 聚合类经 evalAst 扁平收集；裸公式格落单格无溢出口径
 * 明示 #VALUE!（同数组常量）。非数组函数回 null。
 * 第 419 批加 TREND/GROWTH/LINEST/LOGEST（见上）。
 */
function arrayCallGrid(
  wb: Workbook, sheet: string, ast: Ast,
): OperandGrid | null {
  if (ast.k !== "call") return null;
  const name = ast.name.replace(/^_XLFN\./, "");
  const args = ast.args;
  if (name === "MODE.MULT") {
    arity(name, args, 1, Number.MAX_SAFE_INTEGER);
    const nums = collectNumbers(wb, sheet, args, name);
    const counts = new Map<number, number>();
    for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1);
    const best = Math.max(0, ...counts.values());
    if (best < 2) {
      throw new CalcError("#N/A", "MODE.MULT 没有重复出现的数值");
    }
    // 并列众数按首次出现序竖向回（Excel 口径）。
    const modes = [...counts.entries()]
      .filter(([, c]) => c === best).map(([n]) => n);
    return { values: modes, rows: modes.length, cols: 1, isArray: true };
  }
  if (name === "FREQUENCY") {
    arity(name, args, 2, 2);
    const data = collectNumbers(wb, sheet, [args[0] as Ast], name);
    const bins = collectNumbers(wb, sheet, [args[1] as Ast], name);
    // 结果比 bins 多一格：最后一格数大于最大 bin 者；
    // bins 按给定序逐段数 (上一 bin, 本 bin]（同 Excel，
    // bins 未排序时后段可能为 0，不替用户排序）。
    const values: SheetValue[] = [];
    let prev = -Infinity;
    for (const bin of bins) {
      values.push(data.filter((n) => n > prev && n <= bin).length);
      prev = bin;
    }
    values.push(data.filter((n) => n > prev).length);
    return { values, rows: values.length, cols: 1, isArray: true };
  }
  if (name === "RANDARRAY") {
    arity(name, args, 0, 5);
    const rows = args.length >= 1 ? intArg(wb, sheet, args[0] as Ast, name) : 1;
    const cols = args.length >= 2 ? intArg(wb, sheet, args[1] as Ast, name) : 1;
    const min = args.length >= 3 ? numArg(wb, sheet, args[2] as Ast, name) : 0;
    const max = args.length >= 4 ? numArg(wb, sheet, args[3] as Ast, name) : 1;
    const integer = args.length >= 5
      ? toBool(scalar(evalAst(wb, sheet, args[4] as Ast), "RANDARRAY 是否整数"))
      : false;
    if (rows < 1 || cols < 1) {
      throw new CalcError("#VALUE!", `RANDARRAY 行列数须至少 1：${rows}×${cols}`);
    }
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError(
        "#VALUE!",
        `RANDARRAY 结果共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
      );
    }
    if (min > max) {
      throw new CalcError("#VALUE!", `RANDARRAY 下限 ${min} 大于上限 ${max}`);
    }
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (integer && lo > hi) {
      throw new CalcError("#VALUE!", `RANDARRAY 区间 [${min},${max}] 内没有整数`);
    }
    const values: SheetValue[] = [];
    for (let i = 0; i < rows * cols; i++) {
      const r = wb.random();
      if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r >= 1) {
        throw new CalcError("#NUM!", `RANDARRAY 随机源回值须在 [0,1)：${r}`);
      }
      values.push(integer
        ? lo + Math.floor(r * (hi - lo + 1))
        : min + r * (max - min));
    }
    return { values, rows, cols, isArray: true };
  }
  if (name === "TREND" || name === "GROWTH"
    || name === "LINEST" || name === "LOGEST") {
    const predict = name === "TREND" || name === "GROWTH";
    const exponential = name === "GROWTH" || name === "LOGEST";
    arity(name, args, 1, 4);
    const yGrid = regressionArgGrid(wb, sheet, args[0] as Ast, name);
    if (yGrid.rows > 1 && yGrid.cols > 1) {
      throw new CalcError(
        "#VALUE!",
        `${name} known_y's 须是单行或单列（收到 ${yGrid.rows}×${yGrid.cols}）`,
      );
    }
    const yIsRow = yGrid.rows === 1 && yGrid.cols > 1;
    const nObs = yIsRow ? yGrid.cols : yGrid.rows;
    const yAt = (i: number): SheetValue => yGrid.values[i] as SheetValue;
    // known_x 网格转观测行：y 单列时每列一变量，单行时
    // 每行一变量；省略按 1..n 序列单变量。
    const xRowsOf = (arg: Ast | undefined, what: string): number[][] => {
      if (arg === undefined) {
        return Array.from({ length: nObs }, (_, i) => [i + 1]);
      }
      const g = regressionArgGrid(wb, sheet, arg, name);
      const rows: number[][] = [];
      if (yIsRow) {
        if (g.cols !== nObs && what === "known_x's") {
          throw new CalcError(
            "#N/A",
            `${name} ${what} 列数须与 known_y's 一致（${g.cols} 与 ${nObs}）`,
          );
        }
        for (let c = 0; c < g.cols; c++) {
          const row: number[] = [];
          for (let r = 0; r < g.rows; r++) {
            const v = g.values[r * g.cols + c] as SheetValue;
            row.push(typeof v === "number" ? v : Number.NaN);
          }
          rows.push(row);
        }
      } else {
        if (g.rows !== nObs && what === "known_x's") {
          throw new CalcError(
            "#N/A",
            `${name} ${what} 行数须与 known_y's 一致（${g.rows} 与 ${nObs}）`,
          );
        }
        for (let r = 0; r < g.rows; r++) {
          const row: number[] = [];
          for (let c = 0; c < g.cols; c++) {
            const v = g.values[r * g.cols + c] as SheetValue;
            row.push(typeof v === "number" ? v : Number.NaN);
          }
          rows.push(row);
        }
      }
      return rows;
    };
    const knownX = xRowsOf(args[1], "known_x's");
    const k = (knownX[0] as number[]).length;
    // const 位：TREND/GROWTH 第四参，LINEST/LOGEST 第三参
    // （第四参是 stats）。
    const constIdx = predict ? 3 : 2;
    const withConst = args.length > constIdx
      ? toBool(scalar(
        evalAst(wb, sheet, args[constIdx] as Ast), `${name} const`,
      ))
      : true;
    const ys: number[] = [];
    const xRows: number[][] = [];
    for (let i = 0; i < nObs; i++) {
      const y = yAt(i);
      const row = knownX[i] as number[];
      if (typeof y !== "number" || row.some((v) => Number.isNaN(v))) {
        continue;
      }
      if (exponential && y <= 0) {
        throw new CalcError(
          "#NUM!", `${name} known_y's 须为正数（收到 ${y}）`,
        );
      }
      ys.push(exponential ? Math.log(y) : y);
      xRows.push(row);
    }
    const fit = fitRegression(ys, xRows, withConst, name);
    if (!predict) {
      const stats = args.length >= 4
        ? toBool(scalar(evalAst(wb, sheet, args[3] as Ast), `${name} stats`))
        : false;
      // 注意：LINEST/LOGEST 第四参是 stats，第三参 const。
      const coeffRow: SheetValue[] = [
        ...[...fit.coeffs].reverse().map((c) =>
          exponential ? finiteResult(name, Math.exp(c)) : c),
        exponential
          ? finiteResult(name, Math.exp(fit.intercept))
          : fit.intercept,
      ];
      if (!stats) {
        return {
          values: coeffRow, rows: 1, cols: coeffRow.length, isArray: true,
        };
      }
      if (fit.df <= 0) {
        throw new CalcError(
          "#DIV/0!", `${name} stats 自由度须大于 0（观测 ${ys.length}）`,
        );
      }
      const width = coeffRow.length;
      const blankRow = (): SheetValue[] => new Array(width).fill(null);
      const seRow = blankRow();
      [...fit.coeffSe].reverse().forEach((se, i) => { seRow[i] = se; });
      seRow[width - 1] = fit.interceptSe;
      const r2Row = blankRow();
      r2Row[0] = fit.r2;
      if (width > 1) r2Row[1] = fit.seY;
      const fRow = blankRow();
      fRow[0] = fit.f;
      if (width > 1) fRow[1] = fit.df;
      const ssRow = blankRow();
      ssRow[0] = fit.ssReg;
      if (width > 1) ssRow[1] = fit.ssResid;
      return {
        values: [...coeffRow, ...seRow, ...r2Row, ...fRow, ...ssRow],
        rows: 5, cols: width, isArray: true,
      };
    }
    const newX = args.length >= 3
      ? xRowsOf(args[2], "new_x's")
      : knownX;
    if (newX.length * 1 > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError(
        "#VALUE!",
        `${name} 结果共 ${newX.length} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
      );
    }
    const values: SheetValue[] = newX.map((row) => {
      if (row.length !== k) {
        throw new CalcError(
          "#N/A",
          `${name} new_x's 自变量个数须与 known_x's 一致（${row.length} 与 ${k}）`,
        );
      }
      if (row.some((v) => Number.isNaN(v))) {
        throw new CalcError("#VALUE!", `${name} new_x's 须全为数值`);
      }
      let v = fit.intercept;
      for (let j = 0; j < k; j++) {
        v += (fit.coeffs[j] as number) * (row[j] as number);
      }
      return finiteResult(name, exponential ? Math.exp(v) : v);
    });
    return yIsRow
      ? { values, rows: 1, cols: values.length, isArray: true }
      : { values, rows: values.length, cols: 1, isArray: true };
  }
  if (name === "IF") {
    if (args.length < 2 || args.length > 3) {
      throw new CalcError("#VALUE!", "IF 需要 2–3 个参数");
    }
    const cond = evalOperand(wb, sheet, args[0] as Ast);
    if (!cond.isArray) {
      // 标量条件只求选中分支（惰性同此前）；分支为数组
      // 时回网格，标量时回标量网格由 evalAst 解包。
      const picked = toBool(cond.values[0] as SheetValue)
        ? evalOperand(wb, sheet, args[1] as Ast)
        : args.length === 3
          ? evalOperand(wb, sheet, args[2] as Ast)
          : { values: [false] as SheetValue[], rows: 1, cols: 1, isArray: false };
      return picked;
    }
    const yes = evalOperand(wb, sheet, args[1] as Ast);
    const no = args.length === 3
      ? evalOperand(wb, sheet, args[2] as Ast)
      : { values: [false] as SheetValue[], rows: 1, cols: 1, isArray: false };
    const rows = Math.max(cond.rows, yes.rows, no.rows);
    const cols = Math.max(cond.cols, yes.cols, no.cols);
    if (rows * cols > SHEET_CALC_MAX_RANGE_CELLS) {
      throw new CalcError(
        "#VALUE!",
        `IF 数组结果共 ${rows * cols} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
      );
    }
    const pick = (o: OperandGrid, r: number, c: number): SheetValue => {
      const rr = o.rows === 1 ? 0 : r;
      const cc = o.cols === 1 ? 0 : c;
      if (rr >= o.rows || cc >= o.cols) {
        throw new CalcError("#N/A", "IF 数组参数尺寸对不上，超出位置无值");
      }
      return o.values[rr * o.cols + cc] as SheetValue;
    };
    const values: SheetValue[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        values.push(toBool(pick(cond, r, c)) ? pick(yes, r, c) : pick(no, r, c));
      }
    }
    return { values, rows, cols, isArray: true };
  }
  return null;
}

/** 条件数值文本解析（百分号认），认不出回 null。 */
function criteriaNumber(s: string): number | null {
  const t = s.trim();
  if (!/^[+-]?[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?%?$/.test(t)) return null;
  const n = Number(t.replace(/%$/, ""));
  return Number.isFinite(n) ? (t.endsWith("%") ? n / 100 : n) : null;
}

interface Criteria { op: string; operand: SheetValue }

function parseCriteria(raw: SheetValue): Criteria {
  if (typeof raw !== "string") return { op: "=", operand: raw };
  const m = /^(>=|<=|<>|>|<|=)([\s\S]*)$/.exec(raw);
  if (!m) {
    // 裸条件：数值/布尔文本按值认，其余按文本（通配）认；
    // 空串认空格（同 Excel COUNTIF(range,"")）。
    if (raw === "") return { op: "=", operand: null };
    const n = criteriaNumber(raw);
    if (n !== null) return { op: "=", operand: n };
    if (/^true$/i.test(raw.trim())) return { op: "=", operand: true };
    if (/^false$/i.test(raw.trim())) return { op: "=", operand: false };
    return { op: "=", operand: raw };
  }
  const rest = m[2] as string;
  if (rest === "") return { op: m[1] as string, operand: null };
  const n = criteriaNumber(rest);
  if (n !== null) return { op: m[1] as string, operand: n };
  if (/^true$/i.test(rest.trim())) return { op: m[1] as string, operand: true };
  if (/^false$/i.test(rest.trim())) return { op: m[1] as string, operand: false };
  return { op: m[1] as string, operand: rest };
}

/** 文本通配匹配：* 任意串、? 单字、~ 转义其后字符，不分大小写。 */
function wildcardMatch(pattern: string, text: string): boolean {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] as string;
    if (ch === "~" && i + 1 < pattern.length) {
      re += (pattern[++i] as string).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "*") re += "[\\s\\S]*";
    else if (ch === "?") re += "[\\s\\S]";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${re}$`, "i").test(text);
}

function criteriaEquals(cell: SheetValue, operand: SheetValue): boolean {
  if (operand === null) return cell === null || cell === "";
  if (typeof operand === "number") {
    if (typeof cell === "number") return cell === operand;
    // 数值文本格与数值条件相等（同 Excel COUNTIF "5" 认文本 5）。
    return typeof cell === "string" && criteriaNumber(cell) === operand;
  }
  if (typeof operand === "boolean") return cell === operand;
  return typeof cell === "string" && wildcardMatch(operand, cell);
}

function criteriaMatches(cell: SheetValue, c: Criteria): boolean {
  if (c.op === "=") return criteriaEquals(cell, c.operand);
  if (c.op === "<>") {
    // "<>" 认非空；"<>x" 认一切不等于 x 者（含空格，同 Excel）。
    return c.operand === null
      ? !(cell === null || cell === "")
      : !criteriaEquals(cell, c.operand);
  }
  // 关系比较只在同类型内比：数值条件只比数值格（文本/布尔/
  // 空格不计），文本条件只比文本格（不通配），布尔只比布尔。
  // 裸 ">" 等空操作数按 0 比（同 Excel）。
  const operand = c.operand ?? 0;
  let cmp: number;
  if (typeof operand === "number") {
    if (typeof cell !== "number") return false;
    cmp = cell - operand;
  } else if (typeof operand === "boolean") {
    if (typeof cell !== "boolean") return false;
    cmp = Number(cell) - Number(operand);
  } else {
    if (typeof cell !== "string") return false;
    const a = cell.toLowerCase();
    const b = operand.toLowerCase();
    cmp = a < b ? -1 : a > b ? 1 : 0;
  }
  switch (c.op) {
    case ">": return cmp > 0;
    case "<": return cmp < 0;
    case ">=": return cmp >= 0;
    default: return cmp <= 0;
  }
}

/**
 * 条件聚合：COUNTIF/SUMIF/AVERAGEIF（求和区可省、尺寸不同自
 * 左上角锚定扩区）与 COUNTIFS/SUMIFS/AVERAGEIFS/MINIFS/
 * MAXIFS（各条件区与值区尺寸须一致，不合 #VALUE! 明示）。
 * 值区只认数值格；SUM 无命中回 0、AVERAGE 无命中 #DIV/0!、
 * MINIFS/MAXIFS 无命中回 0（同 Excel）。
 * 第 397 批：整列/整行按概念全尺寸对齐——网格只展开到表
 * 已用范围，范围外全是空格；认空格的条件（"="、"" 与
 * "<>x" 一类不等条件）对 COUNTIF/COUNTIFS 按全尺寸计数
 * （整列 1048576 行、整行 16384 列，同 COUNTBLANK 口径），
 * 不再只数已用范围内的空格。跨表整列/整行已用范围不同
 * 时短边补空格对齐（概念尺寸一致即认），SUMIF/AVERAGEIF
 * 求和区在条件区已用范围之外的值（条件格为空格且命中）
 * 照常计入；范围外值格为空格、非数值，对 SUM/AVERAGE/
 * MIN/MAX 无影响，不逐格展开全尺寸。
 */
function evalConditional(wb: Workbook, sheet: string, name: string, args: Ast[]): SheetValue {
  const isIfs = name.endsWith("IFS");
  let valueArg: Ast | null = null;
  let pairArgs: Ast[];
  if (!isIfs) {
    arity(name, args, name === "COUNTIF" ? 2 : 2, name === "COUNTIF" ? 2 : 3);
    pairArgs = [args[0] as Ast, args[1] as Ast];
    valueArg = args.length === 3 ? (args[2] as Ast) : null;
  } else if (name === "COUNTIFS") {
    if (args.length < 2 || args.length % 2 !== 0) {
      throw new CalcError("#VALUE!", `COUNTIFS 需要成对的条件区与条件，收到 ${args.length} 个参数`);
    }
    pairArgs = args;
  } else {
    if (args.length < 3 || args.length % 2 === 0) {
      throw new CalcError("#VALUE!", `${name} 需要值区加成对的条件区与条件，收到 ${args.length} 个参数`);
    }
    valueArg = args[0] as Ast;
    pairArgs = args.slice(1);
  }
  const pairs: { grid: RangeGrid; criteria: Criteria }[] = [];
  for (let i = 0; i < pairArgs.length; i += 2) {
    const grid = gridArg(wb, sheet, pairArgs[i] as Ast, name);
    const raw = scalar(evalAst(wb, sheet, pairArgs[i + 1] as Ast), `${name} 条件`);
    pairs.push({ grid, criteria: parseCriteria(raw) });
  }
  const dims = pairs[0]?.grid as RangeGrid;
  // 概念全尺寸：整列行数/整行列数按 Excel 全尺寸（交集
  // 截断的整列/整行按重叠区尺寸，rowLimit/colLimit 给定）。
  const fullRows = (g: RangeGrid) => g.wholeCol ? (g.rowLimit ?? MAX_ROW) : g.rows;
  const fullCols = (g: RangeGrid) => g.wholeRow ? (g.colLimit ?? MAX_COL) : g.cols;
  // 尺寸一致认两种口径：展开尺寸一致（既有口径），或概念
  // 全尺寸一致（跨表整列/整行已用范围不同，短边补空格）。
  const sizeOk = (g: RangeGrid) =>
    (g.rows === dims.rows && g.cols === dims.cols)
    || (fullRows(g) === fullRows(dims) && fullCols(g) === fullCols(dims));
  for (const p of pairs.slice(1)) {
    if (!sizeOk(p.grid)) {
      throw new CalcError("#VALUE!", `${name} 各条件区尺寸须一致（${dims.rows}×${dims.cols} 与 ${p.grid.rows}×${p.grid.cols}）`);
    }
  }
  let valueGrid: RangeGrid;
  if (valueArg === null) {
    valueGrid = dims;
  } else if (isIfs) {
    valueGrid = gridArg(wb, sheet, valueArg, name);
    if (!sizeOk(valueGrid)) {
      throw new CalcError("#VALUE!", `${name} 值区尺寸须与条件区一致（${dims.rows}×${dims.cols} 与 ${valueGrid.rows}×${valueGrid.cols}）`);
    }
  } else {
    // SUMIF/AVERAGEIF 锚定扩区：目标尺寸取条件区展开尺寸与
    // 求和区自身展开尺寸的较大者（封顶条件区概念全尺寸），
    // 条件区已用范围之外的求和值（条件格为空格）不被截掉。
    const natural = gridArg(wb, sheet, valueArg, name);
    const rows = Math.max(dims.rows, Math.min(natural.rows, fullRows(dims)));
    const cols = Math.max(dims.cols, Math.min(natural.cols, fullCols(dims)));
    valueGrid = gridArg(wb, sheet, valueArg, name, { rows, cols });
  }
  // 展开区逐格对齐：任一网格展开范围外、概念范围内的位置
  // 按空格读（整列/整行范围外全是空格）。
  const iterRows = Math.max(...pairs.map((p) => p.grid.rows), valueGrid.rows);
  const iterCols = Math.max(...pairs.map((p) => p.grid.cols), valueGrid.cols);
  const cellAt = (g: RangeGrid, row: number, col: number): SheetValue =>
    row < g.rows && col < g.cols
      ? g.values[row * g.cols + col] as SheetValue
      : null;
  const matched: number[] = [];
  for (let row = 0; row < iterRows; row++) {
    for (let col = 0; col < iterCols; col++) {
      if (!pairs.every((p) => criteriaMatches(cellAt(p.grid, row, col), p.criteria))) continue;
      const v = cellAt(valueGrid, row, col);
      if (typeof v === "number") matched.push(v);
      else if (name.startsWith("COUNT")) matched.push(1);
    }
  }
  if (name.startsWith("COUNT")) {
    // 展开区之外的概念区全是空格：全部条件都认空格时按
    // 面积解析式补齐，不逐格展开整列/整行全尺寸。
    let extra = 0;
    if (pairs.every((p) => criteriaMatches(null, p.criteria))) {
      const capRows = Math.min(...pairs.map((p) => fullRows(p.grid)));
      const capCols = Math.min(...pairs.map((p) => fullCols(p.grid)));
      extra = capRows * capCols
        - Math.min(capRows, iterRows) * Math.min(capCols, iterCols);
    }
    return matched.length + extra;
  }
  if (name.startsWith("SUM")) return matched.reduce((a, b) => a + b, 0);
  if (name.startsWith("AVERAGE")) {
    if (matched.length === 0) throw new CalcError("#DIV/0!", `${name} 没有命中条件的数值`);
    return matched.reduce((a, b) => a + b, 0) / matched.length;
  }
  if (matched.length === 0) return 0;
  return name === "MINIFS" ? Math.min(...matched) : Math.max(...matched);
}

/**
 * 查找引用（第 352 批）：INDEX/MATCH/VLOOKUP/HLOOKUP/
 * XLOOKUP/XMATCH。精确匹配同类型才等（数值文本不等于数值，
 * 文本不分大小写，通配只对文本查找值）；近似匹配按 Excel
 * 类型序找不大于（或不小于）查找值的最接近者、重复取末位
 * ——Excel 假定已排序用二分，未排序时结果未定义，本实现
 * 全扫取最接近者，确定性口径明示。命中空格回 0（同 Excel
 * 引用空格）；整行/整列与多列返回的溢出结果不支持，明示
 * #VALUE! 不猜。XLOOKUP 未找到回退分支惰性求值。
 */
function lookupEquals(cell: SheetValue, lookup: SheetValue, wildcard: boolean): boolean {
  if (typeof lookup === "string" && typeof cell === "string") {
    return wildcard ? wildcardMatch(lookup, cell)
      : lookup.toLowerCase() === cell.toLowerCase();
  }
  return cell === lookup;
}

/** 一维查找：回命中下标（0 起），未命中 -1。mode 见各函数。 */
function findLookup(
  values: SheetValue[], lookup: SheetValue,
  mode: "exact" | "wildcard" | "atMost" | "atLeast",
  fromLast: boolean,
): number {
  if (mode === "exact" || mode === "wildcard") {
    const order = values.map((_, i) => i);
    if (fromLast) order.reverse();
    for (const i of order) {
      if (lookupEquals(values[i] as SheetValue, lookup, mode === "wildcard")) return i;
    }
    return -1;
  }
  // 近似：atMost 找 <= 查找值的最大值，atLeast 找 >= 的最小值；
  // 同值重复按搜索方向取首/末位。空格不参与（Excel 排序序外）。
  let best = -1;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as SheetValue;
    if (v === null) continue;
    const ok = mode === "atMost" ? compare("<=", v, lookup) : compare(">=", v, lookup);
    if (!ok) continue;
    if (best < 0) { best = i; continue; }
    const cur = values[best] as SheetValue;
    const better = mode === "atMost" ? compare(">", v, cur) : compare("<", v, cur);
    if (better || (compare("=", v, cur) && fromLast)) best = i;
  }
  return best;
}

function vectorArg(wb: Workbook, sheet: string, arg: Ast, name: string): SheetValue[] {
  const g = gridArg(wb, sheet, arg, name);
  if (g.rows !== 1 && g.cols !== 1) {
    throw new CalcError("#VALUE!", `${name} 查找区须是一行或一列，收到 ${g.rows}×${g.cols}`);
  }
  return g.values;
}

function lookupResult(v: SheetValue): SheetValue {
  return v === null ? 0 : v;
}

/**
 * INDEX 选区清单（第 391 批）：联合引用各区、三维引用
 * 各表、定义名指向的联合/三维/区域，展开为按序的单区
 * 引用（带各自语境表）；只拆形状不求值，未选中的区不
 * 触发其格子求值。非引用形态（标量表达式等）回 null，
 * 由调用方按单区处理。定义名循环照常 #CYCLE!。
 */
function indexAreas(
  wb: Workbook, sheet: string, arg: Ast,
): { ast: Ast; sheet: string }[] | null {
  if (arg.k === "union") {
    const out: { ast: Ast; sheet: string }[] = [];
    for (const part of arg.parts) {
      const sub = indexAreas(wb, sheet, part);
      if (!sub) {
        throw new CalcError("#VALUE!", "联合引用的每一区须是引用/区域");
      }
      out.push(...sub);
    }
    return out;
  }
  if (arg.k === "name") {
    const hit = lookupDefinedName(wb, sheet, arg.v, arg.sheet);
    if (!hit) {
      // 裸表名一区（数据区，第 401 批）。
      if (arg.sheet === undefined && !isExternalSheet(sheet)
        && wb.tables.has(arg.v.toUpperCase())) {
        return [{ ast: arg, sheet }];
      }
      throw new CalcError("#NAME?", `定义名不存在：${arg.sheet ? `${displaySheet(arg.sheet)}!` : ""}${arg.v}`);
    }
    if (wb.nameVisiting.includes(hit.key)) {
      throw new CalcError("#CYCLE!", `定义名循环引用：${arg.v}`);
    }
    const defAst = definedNameAst(hit.def);
    if (defAst.k !== "ref" && defAst.k !== "range"
      && defAst.k !== "name" && defAst.k !== "tref" && defAst.k !== "union"
      && defAst.k !== "intersect" && defAst.k !== "implicit") return null;
    wb.nameVisiting.push(hit.key);
    try {
      return indexAreas(wb, hit.def.sheet ?? sheet, defAst);
    } finally {
      wb.nameVisiting.pop();
    }
  }
  if (arg.k === "intersect") {
    // 交集各矩形一区（第 393 批）：联合分配/跨表交集
    // area_num 按矩形序选，单区交集只有一区。
    const rects = refRects(wb, sheet, arg);
    if (!rects) return null;
    return rects.map((rect) => {
      const quoted = `'${rect.sheet.replace(/'/g, "''")}'!`;
      const ast: Ast = rect.wholeCol
        ? {
          k: "range",
          from: `${quoted}${indexToCol(rect.c1)}`,
          to: indexToCol(rect.c2),
        }
        : rect.wholeRow
          ? { k: "range", from: `${quoted}${rect.r1}`, to: `${rect.r2}` }
          : {
            k: "range",
            from: `${quoted}${indexToCol(rect.c1)}${rect.r1}`,
            to: `${indexToCol(rect.c2)}${rect.r2}`,
          };
      return { ast, sheet };
    });
  }
  if (arg.k === "range") {
    const bounds = rangeBounds(wb, sheet, arg.from, arg.to, arg.sheetSpan);
    if (bounds.targets.length <= 1) return [{ ast: arg, sheet }];
    // 三维引用：每张表一区，area_num 按表序选表。
    return bounds.targets.map((target) => {
      const quoted = `'${target.replace(/'/g, "''")}'!`;
      const ast: Ast = bounds.wholeCol
        ? {
          k: "range",
          from: `${quoted}${indexToCol(bounds.c1)}`,
          to: indexToCol(bounds.c2),
        }
        : bounds.wholeRow
          ? { k: "range", from: `${quoted}${bounds.r1}`, to: `${bounds.r2}` }
          : {
            k: "range",
            from: `${quoted}${indexToCol(bounds.c1)}${bounds.r1}`,
            to: `${indexToCol(bounds.c2)}${bounds.r2}`,
          };
      return { ast, sheet };
    });
  }
  if (arg.k === "ref") return [{ ast: arg, sheet }];
  // 结构化引用一区（第 401 批），gridArg 保留行列尺寸。
  if (arg.k === "tref") return [{ ast: arg, sheet }];
  // 隐式交集是单格一区（第 395 批），gridArg 按标量收。
  if (arg.k === "implicit") return [{ ast: arg, sheet }];
  return null;
}

function evalLookup(wb: Workbook, sheet: string, name: string, args: Ast[]): SheetValue {
  const scalarArg = (i: number, what: string): SheetValue =>
    scalar(evalAst(wb, sheet, args[i] as Ast), `${name} ${what}`);
  if (name === "INDEX") {
    arity(name, args, 2, 4);
    // area_num 选区（第 391 批）：联合引用按区序、三维
    // 引用按表序，缺省 1；越界 #REF!。只求值选中区。
    const areaNum = args.length === 4
      ? intArg(wb, sheet, args[3] as Ast, name) : 1;
    const areas = indexAreas(wb, sheet, args[0] as Ast);
    let g: RangeGrid;
    if (areas) {
      if (areaNum < 1 || areaNum > areas.length) {
        throw new CalcError(
          "#REF!",
          `INDEX area_num ${areaNum} 超出区域数 ${areas.length}`,
        );
      }
      const picked = areas[areaNum - 1] as { ast: Ast; sheet: string };
      g = gridArg(wb, picked.sheet, picked.ast, name);
    } else {
      if (areaNum !== 1) {
        throw new CalcError("#REF!", "INDEX 只支持单个区域（area_num 须为 1）");
      }
      g = gridArg(wb, sheet, args[0] as Ast, name);
    }
    let row = intArg(wb, sheet, args[1] as Ast, name);
    let col = args.length >= 3 ? intArg(wb, sheet, args[2] as Ast, name) : null;
    if (col === null) {
      if (g.rows === 1) { col = row; row = 1; }
      else if (g.cols === 1) col = 1;
      else throw new CalcError("#VALUE!", "INDEX 二维区域须给行号与列号（整行返回不支持）");
    }
    if (row === 0 || col === 0) {
      throw new CalcError("#VALUE!", "INDEX 整行/整列返回不支持（无溢出）");
    }
    // 整列/整行引用只展开到已用范围，范围外（未越 Excel
    // 边界）是空格回 0，不报 #REF!。
    if (g.wholeCol && row > g.rows && row <= (g.rowLimit ?? MAX_ROW) && col >= 1 && col <= g.cols) return 0;
    if (g.wholeRow && col > g.cols && col <= (g.colLimit ?? MAX_COL) && row >= 1 && row <= g.rows) return 0;
    if (row < 0 || col < 0 || row > g.rows || col > g.cols) {
      throw new CalcError("#REF!", `INDEX 位置 ${row},${col} 超出区域 ${g.rows}×${g.cols}`);
    }
    return lookupResult(g.values[(row - 1) * g.cols + (col - 1)] as SheetValue);
  }
  if (name === "MATCH" || name === "XMATCH") {
    arity(name, args, 2, name === "MATCH" ? 3 : 4);
    const lookup = scalarArg(0, "查找值");
    const values = vectorArg(wb, sheet, args[1] as Ast, name);
    let idx: number;
    if (name === "MATCH") {
      const type = args.length === 3 ? intArg(wb, sheet, args[2] as Ast, name) : 1;
      if (![-1, 0, 1].includes(type)) {
        throw new CalcError("#VALUE!", `MATCH 匹配类型须是 -1/0/1，收到 ${type}`);
      }
      idx = findLookup(values, lookup,
        type === 0 ? "wildcard" : type === 1 ? "atMost" : "atLeast", type !== 0);
    } else {
      const mode = args.length >= 3 ? intArg(wb, sheet, args[2] as Ast, name) : 0;
      const search = args.length === 4 ? intArg(wb, sheet, args[3] as Ast, name) : 1;
      if (![-1, 0, 1, 2].includes(mode)) {
        throw new CalcError("#VALUE!", `XMATCH 匹配模式须是 -1/0/1/2，收到 ${mode}`);
      }
      if (![-2, -1, 1, 2].includes(search)) {
        throw new CalcError("#VALUE!", `XMATCH 搜索模式须是 -2/-1/1/2，收到 ${search}`);
      }
      // 二分模式（±2）假定已排序，结果与线性最接近口径一致。
      idx = findLookup(values, lookup,
        mode === 0 ? "exact" : mode === 2 ? "wildcard" : mode === -1 ? "atMost" : "atLeast",
        search === -1);
    }
    if (idx < 0) throw new CalcError("#N/A", `${name} 未找到查找值`);
    return idx + 1;
  }
  if (name === "VLOOKUP" || name === "HLOOKUP") {
    arity(name, args, 3, 4);
    const lookup = scalarArg(0, "查找值");
    const g = gridArg(wb, sheet, args[1] as Ast, name);
    const nth = intArg(wb, sheet, args[2] as Ast, name);
    const approx = args.length === 4 ? toBool(scalarArg(3, "近似匹配")) : true;
    const limit = name === "VLOOKUP" ? g.cols : g.rows;
    if (nth < 1) throw new CalcError("#VALUE!", `${name} 序号须不小于 1，收到 ${nth}`);
    // 整行/整列引用展开外是空格：序号越过已用范围但未越
    // Excel 边界时命中回 0，不报 #REF!。
    const beyondBlank = nth > limit && (name === "VLOOKUP"
      ? g.wholeRow === true && nth <= (g.colLimit ?? MAX_COL)
      : g.wholeCol === true && nth <= (g.rowLimit ?? MAX_ROW));
    if (nth > limit && !beyondBlank) {
      throw new CalcError("#REF!", `${name} 序号 ${nth} 超出区域${name === "VLOOKUP" ? "列" : "行"}数 ${limit}`);
    }
    const keys = name === "VLOOKUP"
      ? Array.from({ length: g.rows }, (_, r) => g.values[r * g.cols] as SheetValue)
      : g.values.slice(0, g.cols);
    const idx = findLookup(keys, lookup, approx ? "atMost" : "wildcard", approx);
    if (idx < 0) throw new CalcError("#N/A", `${name} 未找到查找值`);
    if (beyondBlank) return 0;
    return lookupResult(name === "VLOOKUP"
      ? g.values[idx * g.cols + (nth - 1)] as SheetValue
      : g.values[(nth - 1) * g.cols + idx] as SheetValue);
  }
  if (name === "LOOKUP") {
    // 向量式 LOOKUP(值, 查找向量[, 结果向量]) 与数组式
    // LOOKUP(值, 数组)：数组宽于高时搜首行、回末行同列，
    // 否则搜首列、回末列同行（Excel 口径）。一律近似匹配
    // （不大于查找值的最接近者，重复取末位），小于全部 #N/A。
    arity(name, args, 2, 3);
    const lookup = scalarArg(0, "查找值");
    if (args.length === 3) {
      const keys = vectorArg(wb, sheet, args[1] as Ast, name);
      const results = vectorArg(wb, sheet, args[2] as Ast, name);
      if (results.length !== keys.length) {
        throw new CalcError("#VALUE!",
          `LOOKUP 结果向量长度 ${results.length} 与查找向量 ${keys.length} 不一致`);
      }
      const idx = findLookup(keys, lookup, "atMost", true);
      if (idx < 0) throw new CalcError("#N/A", "LOOKUP 查找值小于向量全部值");
      return lookupResult(results[idx] as SheetValue);
    }
    const g = gridArg(wb, sheet, args[1] as Ast, name);
    if (g.cols > g.rows) {
      const keys = g.values.slice(0, g.cols);
      const idx = findLookup(keys, lookup, "atMost", true);
      if (idx < 0) throw new CalcError("#N/A", "LOOKUP 查找值小于数组首行全部值");
      return lookupResult(g.values[(g.rows - 1) * g.cols + idx] as SheetValue);
    }
    const keys = Array.from({ length: g.rows }, (_, r) => g.values[r * g.cols] as SheetValue);
    const idx = findLookup(keys, lookup, "atMost", true);
    if (idx < 0) throw new CalcError("#N/A", "LOOKUP 查找值小于数组首列全部值");
    return lookupResult(g.values[idx * g.cols + (g.cols - 1)] as SheetValue);
  }
  // XLOOKUP
  arity(name, args, 3, 6);
  const lookup = scalarArg(0, "查找值");
  const lookupGrid = gridArg(wb, sheet, args[1] as Ast, name);
  if (lookupGrid.rows !== 1 && lookupGrid.cols !== 1) {
    throw new CalcError("#VALUE!", `XLOOKUP 查找区须是一行或一列，收到 ${lookupGrid.rows}×${lookupGrid.cols}`);
  }
  const returnGrid = gridArg(wb, sheet, args[2] as Ast, name);
  const vertical = lookupGrid.rows > 1 || (lookupGrid.rows === 1 && lookupGrid.cols === 1);
  const lookupLen = vertical ? lookupGrid.rows : lookupGrid.cols;
  const returnLen = vertical ? returnGrid.rows : returnGrid.cols;
  const returnWidth = vertical ? returnGrid.cols : returnGrid.rows;
  if (returnLen !== lookupLen) {
    throw new CalcError("#VALUE!", `XLOOKUP 返回区长度 ${returnLen} 与查找区 ${lookupLen} 不一致`);
  }
  if (returnWidth !== 1) {
    throw new CalcError("#VALUE!", "XLOOKUP 多列/多行返回不支持（无溢出）");
  }
  const mode = args.length >= 5 ? intArg(wb, sheet, args[4] as Ast, name) : 0;
  const search = args.length === 6 ? intArg(wb, sheet, args[5] as Ast, name) : 1;
  if (![-1, 0, 1, 2].includes(mode)) {
    throw new CalcError("#VALUE!", `XLOOKUP 匹配模式须是 -1/0/1/2，收到 ${mode}`);
  }
  if (![-2, -1, 1, 2].includes(search)) {
    throw new CalcError("#VALUE!", `XLOOKUP 搜索模式须是 -2/-1/1/2，收到 ${search}`);
  }
  const idx = findLookup(lookupGrid.values, lookup,
    mode === 0 ? "exact" : mode === 2 ? "wildcard" : mode === -1 ? "atMost" : "atLeast",
    search === -1);
  if (idx < 0) {
    if (args.length >= 4) return scalarArg(3, "未找到回退");
    throw new CalcError("#N/A", "XLOOKUP 未找到查找值");
  }
  return lookupResult(returnGrid.values[idx] as SheetValue);
}

/**
 * 日期/时间（第 353 批）：Excel 1900 日期系统。序列 1 =
 * 1900-01-01，序列 60 是不存在的 1900-02-29（Excel 假闰日，
 * 与真实文件里已存的序列值对齐，不按真实历法纠正），
 * 序列 61 = 1900-03-01 起与真实历法一致；上限 2958465 =
 * 9999-12-31。DATEVALUE 只认年月日在前的写法
 * （2024-01-31 / 2024/1/31 / 2024年1月31日，可带时分秒），
 * 月/日/年这类依赖区域设置的歧义写法不猜、报 #VALUE!。
 */
const MAX_SERIAL = 2958465;

/** 公历日数（Howard Hinnant 算法，1970-01-01 为 0）。 */
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z0: number): { y: number; m: number; d: number } {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: m <= 2 ? y + 1 : y, m, d };
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) {
    // Excel 假闰日：1900 年 2 月按 29 天算（序列 60）。
    if (y === 1900) return 29;
    return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] as number;
}

/** 年月（已归一）1 日的序列 + (d-1)：d 越界自然滚动，含假闰日。 */
function serialFromYmd(y: number, m: number, d: number): number {
  let first = daysFromCivil(y, m, 1) - daysFromCivil(1899, 12, 31);
  if (y > 1900 || (y === 1900 && m > 2)) first += 1;
  return first + d - 1;
}

function ymdFromSerial(serialInt: number): { y: number; m: number; d: number } {
  if (serialInt === 0) return { y: 1900, m: 1, d: 0 };
  if (serialInt === 60) return { y: 1900, m: 2, d: 29 };
  const adj = serialInt > 60 ? serialInt - 1 : serialInt;
  return civilFromDays(daysFromCivil(1899, 12, 31) + adj);
}

/** 0=周日 … 6=周六；假闰日与 1900-03-01 同为周四（Excel 口径）。 */
function weekdayOf(y: number, m: number, d: number): number {
  const days = d === 0 ? daysFromCivil(y - 1, 12, 31) : daysFromCivil(y, m, d);
  // 1970-01-01 为周四（4）。
  return (((days + 4) % 7) + 7) % 7;
}

function parseTimeText(s: string): number | null {
  const m = /^(\d{1,3}):(\d{2})(?::(\d{1,2}(?:\.\d+)?))?\s*(AM|PM)?$/i.exec(s.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] === undefined ? 0 : Number(m[3]);
  if (min > 59 || sec >= 60) return null;
  const ap = m[4]?.toUpperCase();
  if (ap !== undefined) {
    if (h < 1 || h > 12) return null;
    if (ap === "PM" && h !== 12) h += 12;
    if (ap === "AM" && h === 12) h = 0;
  }
  return ((h * 3600 + min * 60 + sec) % 86400) / 86400;
}

function parseDateText(s: string): number | null {
  const t = s.trim();
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}:\d{2}(?::\d{1,2}(?:\.\d+)?)?\s*(?:AM|PM)?))?$/i
    .exec(t)
    ?? /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(t);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  let frac = 0;
  if (m[4] !== undefined) {
    const f = parseTimeText(m[4]);
    if (f === null) return null;
    frac = f;
  }
  return serialFromYmd(y, mo, d) + frac;
}

/** 日期参数：数值序列，或年月日在前的日期文本/时间文本强转。 */
function serialArg(wb: Workbook, sheet: string, arg: Ast, name: string): number {
  const v = scalar(evalAst(wb, sheet, arg), `${name} 参数`);
  let serial: number;
  if (typeof v === "string" && v.trim() !== "" && Number.isNaN(Number(v.trim()))) {
    const parsed = parseDateText(v) ?? parseTimeText(v);
    if (parsed === null) throw new CalcError("#VALUE!", `${name} 参数不是日期：${v}`);
    serial = parsed;
  } else {
    serial = toNumber(v, `${name} 参数`);
  }
  if (!Number.isFinite(serial) || serial < 0 || serial > MAX_SERIAL + 1) {
    throw new CalcError("#NUM!", `${name} 日期序列越界：${serial}`);
  }
  return serial;
}

function holidaySerials(wb: Workbook, sheet: string, arg: Ast | undefined, name: string): Set<number> {
  const out = new Set<number>();
  if (arg === undefined) return out;
  const v = evalAst(wb, sheet, arg);
  for (const item of Array.isArray(v) ? v : [v]) {
    if (item === null || item === "") continue;
    if (typeof item === "number") out.add(Math.floor(item));
    else if (typeof item === "string" && parseDateText(item) !== null) {
      out.add(Math.floor(parseDateText(item) as number));
    } else {
      throw new CalcError("#VALUE!", `${name} 假期不是日期：${toText(item)}`);
    }
  }
  return out;
}

/** 周末集合（0=周日 … 6=周六）；缺省周六/周日。 */
const DEFAULT_WEEKEND: ReadonlySet<number> = new Set([0, 6]);

/**
 * INTL 周末参数（第 356 批）：数字代码 1–7（连续两天，
 * 1=周六/周日 … 7=周五/周六）、11–17（单天，11=周日 …
 * 17=周六），或七位 0/1 字符串（周一至周日，1=周末）。
 * 空格按缺省；代码/字符串不合明示 #VALUE! 不猜。
 */
function weekendArg(
  wb: Workbook, sheet: string, arg: Ast | undefined, name: string,
): ReadonlySet<number> {
  if (arg === undefined) return DEFAULT_WEEKEND;
  const v = scalar(evalAst(wb, sheet, arg), `${name} 周末参数`);
  if (v === null || v === "") return DEFAULT_WEEKEND;
  if (typeof v === "string" && /^[01]{7}$/.test(v.trim())) {
    const out = new Set<number>();
    const s = v.trim();
    for (let i = 0; i < 7; i++) {
      if (s[i] === "1") out.add((i + 1) % 7); // 字符串自周一起
    }
    return out;
  }
  const code = typeof v === "number" ? Math.trunc(v) : NaN;
  const pairs: Record<number, number[]> = {
    1: [6, 0], 2: [0, 1], 3: [1, 2], 4: [2, 3],
    5: [3, 4], 6: [4, 5], 7: [5, 6],
    11: [0], 12: [1], 13: [2], 14: [3], 15: [4], 16: [5], 17: [6],
  };
  const days = pairs[code];
  if (days === undefined) {
    throw new CalcError("#VALUE!",
      `${name} 周末参数不合：${toText(v)}（只认代码 1–7/11–17 或七位 0/1 字符串）`);
  }
  return new Set(days);
}

function isWorkday(
  serialInt: number, holidays: Set<number>,
  weekend: ReadonlySet<number> = DEFAULT_WEEKEND,
): boolean {
  const { y, m, d } = ymdFromSerial(serialInt);
  return !weekend.has(weekdayOf(y, m, d)) && !holidays.has(serialInt);
}

function evalDateTime(wb: Workbook, sheet: string, name: string, args: Ast[]): SheetValue {
  switch (name) {
    case "TODAY":
    case "NOW": {
      arity(name, args, 0, 0);
      // 第 411 批：时钟求值开始时定格（wb.now），按本地
      // 年月日时分秒换算（同 Excel）；TODAY 只回日期序列，
      // NOW 带日内小数（含毫秒）。
      const t = wb.now;
      const serial = serialFromYmd(
        t.getFullYear(), t.getMonth() + 1, t.getDate(),
      );
      if (serial < 0 || serial > MAX_SERIAL) {
        throw new CalcError("#NUM!", `${name} 当前日期超出 1900-01-00 至 9999-12-31`);
      }
      if (name === "TODAY") return serial;
      const frac = (t.getHours() * 3600 + t.getMinutes() * 60
        + t.getSeconds() + t.getMilliseconds() / 1000) / 86400;
      return serial + frac;
    }
    case "DATE": {
      arity(name, args, 3, 3);
      let y = intArg(wb, sheet, args[0] as Ast, name);
      const mo = intArg(wb, sheet, args[1] as Ast, name);
      const d = intArg(wb, sheet, args[2] as Ast, name);
      if (y < 0 || y >= 10000) throw new CalcError("#NUM!", `DATE 年份越界：${y}`);
      // Excel 口径：0–1899 年自动加 1900。
      if (y <= 1899) y += 1900;
      const totalMonths = y * 12 + (mo - 1);
      const ny = Math.floor(totalMonths / 12);
      const nm = totalMonths - ny * 12 + 1;
      const serial = serialFromYmd(ny, nm, d);
      if (serial < 0 || serial > MAX_SERIAL) {
        throw new CalcError("#NUM!", `DATE 结果超出 1900-01-00 至 9999-12-31`);
      }
      return serial;
    }
    case "TIME": {
      arity(name, args, 3, 3);
      const h = intArg(wb, sheet, args[0] as Ast, name);
      const mi = intArg(wb, sheet, args[1] as Ast, name);
      const s = intArg(wb, sheet, args[2] as Ast, name);
      if (h < 0 || mi < 0 || s < 0) throw new CalcError("#NUM!", "TIME 参数不能为负");
      // 超过一天的部分按 Excel 口径回绕。
      return ((h * 3600 + mi * 60 + s) % 86400) / 86400;
    }
    case "YEAR":
    case "MONTH":
    case "DAY": {
      arity(name, args, 1, 1);
      const { y, m, d } = ymdFromSerial(Math.floor(serialArg(wb, sheet, args[0] as Ast, name)));
      return name === "YEAR" ? y : name === "MONTH" ? m : d;
    }
    case "HOUR":
    case "MINUTE":
    case "SECOND": {
      arity(name, args, 1, 1);
      const serial = serialArg(wb, sheet, args[0] as Ast, name);
      // 加微小容差再截断：TIME(12,0,0) 的二进制表示略小于半天，
      // 直接截断会把整点读成上一秒。
      const totalSec = Math.floor((serial - Math.floor(serial)) * 86400 + 1e-6) % 86400;
      if (name === "HOUR") return Math.floor(totalSec / 3600);
      if (name === "MINUTE") return Math.floor((totalSec % 3600) / 60);
      return totalSec % 60;
    }
    case "WEEKDAY": {
      arity(name, args, 1, 2);
      const { y, m, d } = ymdFromSerial(Math.floor(serialArg(wb, sheet, args[0] as Ast, name)));
      const type = args.length === 2 ? intArg(wb, sheet, args[1] as Ast, name) : 1;
      const wd = weekdayOf(y, m, d); // 0=周日
      // type 1：周日=1；2：周一=1；3：周一=0；11–17：周一至周日依次为 1。
      if (type === 1) return wd + 1;
      if (type === 2) return ((wd + 6) % 7) + 1;
      if (type === 3) return (wd + 6) % 7;
      if (type >= 11 && type <= 17) {
        const first = type - 10; // 一周首日（0=周日口径下周一=1…周日=0）
        const start = first === 7 ? 0 : first;
        return ((wd - start + 7) % 7) + 1;
      }
      throw new CalcError("#NUM!", `WEEKDAY 类型不合：${type}`);
    }
    case "WEEKNUM":
    case "ISOWEEKNUM": {
      arity(name, args, name === "ISOWEEKNUM" ? 1 : 1, name === "ISOWEEKNUM" ? 1 : 2);
      const { y, m, d } = ymdFromSerial(Math.floor(serialArg(wb, sheet, args[0] as Ast, name)));
      const type = name === "ISOWEEKNUM" ? 21
        : args.length === 2 ? intArg(wb, sheet, args[1] as Ast, name) : 1;
      const dayNum = d === 0 ? daysFromCivil(y - 1, 12, 31) : daysFromCivil(y, m, d);
      if (type === 21) {
        // ISO：周一为首日，含 1 月 4 日的那周为第 1 周。
        const isoYear = civilFromDays(dayNum - ((weekdayOf(y, m, d) + 6) % 7) + 3).y;
        const jan4 = daysFromCivil(isoYear, 1, 4);
        const week1Monday = jan4 - ((weekdayOf(isoYear, 1, 4) + 6) % 7);
        return Math.floor((dayNum - week1Monday) / 7) + 1;
      }
      let start: number; // 一周首日，0=周日
      if (type === 1) start = 0;
      else if (type === 2) start = 1;
      else if (type >= 11 && type <= 17) start = type === 17 ? 0 : type - 10;
      else throw new CalcError("#NUM!", `WEEKNUM 类型不合：${type}`);
      // 第 1 周是含 1 月 1 日的那周（Excel 口径，年末可到 54）。
      const jan1 = daysFromCivil(y, 1, 1);
      const week1Start = jan1 - ((weekdayOf(y, 1, 1) - start + 7) % 7);
      return Math.floor((dayNum - week1Start) / 7) + 1;
    }
    case "EDATE":
    case "EOMONTH": {
      arity(name, args, 2, 2);
      const serial = serialArg(wb, sheet, args[0] as Ast, name);
      const months = intArg(wb, sheet, args[1] as Ast, name);
      const { y, m, d } = ymdFromSerial(Math.floor(serial));
      const totalMonths = y * 12 + (m - 1) + months;
      const ny = Math.floor(totalMonths / 12);
      const nm = totalMonths - ny * 12 + 1;
      if (ny < 1900 || ny > 9999) throw new CalcError("#NUM!", `${name} 结果年份越界`);
      const nd = name === "EOMONTH" ? daysInMonth(ny, nm) : Math.min(Math.max(d, 1), daysInMonth(ny, nm));
      const result = serialFromYmd(ny, nm, nd) + (serial - Math.floor(serial));
      if (result < 1 || result > MAX_SERIAL + 1) {
        throw new CalcError("#NUM!", `${name} 结果超出日期范围`);
      }
      return result;
    }
    case "DATEDIF": {
      arity(name, args, 3, 3);
      const start = Math.floor(serialArg(wb, sheet, args[0] as Ast, name));
      const end = Math.floor(serialArg(wb, sheet, args[1] as Ast, name));
      const unit = textArg(wb, sheet, args[2] as Ast, name).toUpperCase();
      if (start > end) throw new CalcError("#NUM!", "DATEDIF 开始日期晚于结束日期");
      const a = ymdFromSerial(start);
      const b = ymdFromSerial(end);
      const fullMonths = (b.y - a.y) * 12 + (b.m - a.m) - (b.d < a.d ? 1 : 0);
      switch (unit) {
        case "D": return end - start;
        case "M": return fullMonths;
        case "Y": return Math.floor(fullMonths / 12);
        case "YM": return fullMonths % 12;
        case "YD": {
          // 自最近一个周年日起的天数（2 月 29 日周年在平年按 2 月 28 日）。
          let anniv = serialFromYmd(b.y, a.m, Math.min(a.d, daysInMonth(b.y, a.m)));
          if (anniv > end) {
            anniv = serialFromYmd(b.y - 1, a.m, Math.min(a.d, daysInMonth(b.y - 1, a.m)));
          }
          return end - anniv;
        }
        case "MD": {
          if (b.d >= a.d) return b.d - a.d;
          const prev = b.m === 1 ? { y: b.y - 1, m: 12 } : { y: b.y, m: b.m - 1 };
          return b.d + daysInMonth(prev.y, prev.m) - a.d;
        }
        default:
          throw new CalcError("#NUM!", `DATEDIF 单位不合：${unit}（只认 Y/M/D/YM/YD/MD）`);
      }
    }
    case "DATEVALUE": {
      arity(name, args, 1, 1);
      const v = scalar(evalAst(wb, sheet, args[0] as Ast), "DATEVALUE 参数");
      if (typeof v === "number") return Math.floor(v);
      const parsed = typeof v === "string" ? parseDateText(v) : null;
      if (parsed === null) {
        throw new CalcError("#VALUE!", `DATEVALUE 只认年月日在前的日期文本：${toText(v)}`);
      }
      return Math.floor(parsed);
    }
    case "TIMEVALUE": {
      arity(name, args, 1, 1);
      const v = scalar(evalAst(wb, sheet, args[0] as Ast), "TIMEVALUE 参数");
      if (typeof v === "number") return v - Math.floor(v);
      const parsed = typeof v === "string" ? (parseTimeText(v) ?? parseDateText(v)) : null;
      if (parsed === null) throw new CalcError("#VALUE!", `TIMEVALUE 参数不是时间文本：${toText(v)}`);
      return parsed - Math.floor(parsed);
    }
    case "NETWORKDAYS":
    case "NETWORKDAYS.INTL": {
      const intl = name.endsWith(".INTL");
      arity(name, args, 2, intl ? 4 : 3);
      const start = Math.floor(serialArg(wb, sheet, args[0] as Ast, name));
      const end = Math.floor(serialArg(wb, sheet, args[1] as Ast, name));
      const weekend = intl ? weekendArg(wb, sheet, args[2], name) : DEFAULT_WEEKEND;
      const holidays = holidaySerials(wb, sheet, args[intl ? 3 : 2], name);
      const step = start <= end ? 1 : -1;
      let count = 0;
      for (let s = start; step > 0 ? s <= end : s >= end; s += step) {
        if (isWorkday(s, holidays, weekend)) count += step;
      }
      return count;
    }
    case "WORKDAY":
    case "WORKDAY.INTL": {
      const intl = name.endsWith(".INTL");
      arity(name, args, 2, intl ? 4 : 3);
      let serial = Math.floor(serialArg(wb, sheet, args[0] as Ast, name));
      let remaining = intArg(wb, sheet, args[1] as Ast, name);
      const weekend = intl ? weekendArg(wb, sheet, args[2], name) : DEFAULT_WEEKEND;
      const holidays = holidaySerials(wb, sheet, args[intl ? 3 : 2], name);
      if (Math.abs(remaining) > 1_000_000) {
        throw new CalcError("#NUM!", `${name} 天数过大：${remaining}`);
      }
      if (remaining !== 0 && weekend.size >= 7) {
        throw new CalcError("#NUM!", `${name} 一周七天全是周末，无工作日可数`);
      }
      const step = remaining >= 0 ? 1 : -1;
      while (remaining !== 0) {
        serial += step;
        if (serial < 1 || serial > MAX_SERIAL) {
          throw new CalcError("#NUM!", `${name} 结果超出日期范围`);
        }
        if (isWorkday(serial, holidays, weekend)) remaining -= step;
      }
      return serial;
    }
    case "YEARFRAC": {
      // basis 0 美式 30/360、1 实际/实际（按年分段：每段天数
      // 除以该年天数，整年恰为 1）、2 实际/360、3 实际/365、
      // 4 欧式 30/360。开始晚于结束时交换（Excel 口径）。
      arity(name, args, 2, 3);
      let start = Math.floor(serialArg(wb, sheet, args[0] as Ast, name));
      let end = Math.floor(serialArg(wb, sheet, args[1] as Ast, name));
      const basis = args.length === 3 ? intArg(wb, sheet, args[2] as Ast, name) : 0;
      if (basis < 0 || basis > 4) {
        throw new CalcError("#NUM!", `YEARFRAC basis 须是 0–4，收到 ${basis}`);
      }
      if (start > end) [start, end] = [end, start];
      if (basis === 2) return (end - start) / 360;
      if (basis === 3) return (end - start) / 365;
      if (basis === 1) {
        let total = 0;
        let cursor = start;
        while (cursor < end) {
          const { y } = ymdFromSerial(cursor);
          const yearStart = serialFromYmd(y, 1, 1);
          const nextYear = serialFromYmd(y + 1, 1, 1);
          const segEnd = Math.min(end, nextYear);
          total += (segEnd - cursor) / (nextYear - yearStart);
          cursor = segEnd;
        }
        return total;
      }
      const a = ymdFromSerial(start);
      const b = ymdFromSerial(end);
      let d1 = a.d;
      let d2 = b.d;
      if (basis === 0) {
        // 美式（NASD）：2 月末与 31 日的调整。
        const aFebEnd = a.m === 2 && a.d === daysInMonth(a.y, 2);
        const bFebEnd = b.m === 2 && b.d === daysInMonth(b.y, 2);
        if (aFebEnd && bFebEnd) d2 = 30;
        if (aFebEnd) d1 = 30;
        if (d1 === 31) d1 = 30;
        if (d1 === 30 && d2 === 31) d2 = 30;
      } else {
        if (d1 === 31) d1 = 30;
        if (d2 === 31) d2 = 30;
      }
      return ((b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1)) / 360;
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

/**
 * TEXT 格式码（第 354 批）：TEXT/FIXED/DOLLAR。格式串按 ; 分
 * 正/负/零/文本四段（引号与方括号内分号不分段）；数值段认
 * 0/#/? 占位、千分位逗号、尾随逗号缩放（每逗号除 1000）、
 * 百分号、科学计数 E+/E-、引号字面量、反斜杠转义、_x 留
 * 空格宽、*x 填充（文本语境零宽）、颜色/区域方括号忽略、
 * [$¥-804] 一类货币符号保留；日期段认 yyyy/yy、mmmm/mmm/
 * mm/m（h 后或 s 前的 m 是分钟）、dddd/ddd/dd/d、h/hh、
 * s/ss 与 .000 小数秒、AM/PM 与 A/P、[h]/[m]/[s] 累计时长
 * （月/星期名默认英文）。DBNum 等不支持的格式码
 * 明示 #VALUE! 不猜；负数套日期格式回 ########（Excel
 * 口径）。FIXED/DOLLAR 按 #,##0.00 一类口径，小数位可为
 * 负（按十/百位舍入）。第 358 批补条件段与分数格式：
 * 段首 [>100]/[<=-1.5]/[<>0] 一类条件（可与颜色方括号
 * 任意先后），最多两条件，第三段为 else、第四段为文本；
 * 条件模式下负号不自动加，须在格式里明写；无 else 且
 * 不命中明示 #VALUE! 不猜回退显示。分数 # ?/?（带分数）、
 * ?/?（假分数）、# ??/??（分母至多两位数逼近）、# ?/8
 * （固定分母）认，逼近取误差最小者、并列取分母小者；
 * 分数与百分号/小数点/科学计数混用明示不支持。
 * 第 361 批补区域语言：[$-804]/[$¥-804] 一类方括号里的
 * LCID 十六进制区域码定月/星期名（mmmm/mmm/dddd/ddd/
 * mmmmm 首字）与 AM/PM（中/日/韩本地化，其余区域仍
 * AM/PM）；同段两个不同区域码、认不出的区域码明示
 * #VALUE! 不猜；[$-x-sysdate]/[$-x-systime] 系统区域
 * 未知按英文。第 363 批区域再管分隔符：小数点/千分位
 * 按区域交换（格式串里的 . 与 , 仍是规范语法），日期段
 * 小数秒的点同理；分数斜杠、百分号不随区域变。
 */
type FmtToken =
  | { t: "lit"; v: string }
  | { t: "locale"; v: string }
  | { t: "code"; v: string }
  | { t: "ph"; v: string }
  | { t: "dot" | "comma" | "pct" | "at" | "slash"; v: string }
  | { t: "exp"; v: string };

function splitFormatSections(format: string): string[] {
  const sections: string[] = [];
  let cur = "";
  let i = 0;
  while (i < format.length) {
    const ch = format[i] as string;
    if (ch === '"') {
      const end = format.indexOf('"', i + 1);
      const stop = end === -1 ? format.length : end + 1;
      cur += format.slice(i, stop);
      i = stop;
    } else if (ch === "[") {
      const end = format.indexOf("]", i + 1);
      const stop = end === -1 ? format.length : end + 1;
      cur += format.slice(i, stop);
      i = stop;
    } else if (ch === "\\" && i + 1 < format.length) {
      cur += format.slice(i, i + 2);
      i += 2;
    } else if (ch === ";") {
      sections.push(cur);
      cur = "";
      i++;
    } else {
      cur += ch;
      i++;
    }
  }
  sections.push(cur);
  return sections;
}

const FMT_COLORS = new Set([
  "black", "blue", "cyan", "green", "magenta", "red", "white", "yellow",
]);

function tokenizeFormat(section: string): FmtToken[] {
  const out: FmtToken[] = [];
  const lit = (v: string) => {
    const last = out[out.length - 1];
    if (last?.t === "lit") last.v += v;
    else out.push({ t: "lit", v });
  };
  let i = 0;
  while (i < section.length) {
    const ch = section[i] as string;
    const rest = section.slice(i);
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      if (end === -1) throw new CalcError("#VALUE!", "TEXT 格式引号未闭合");
      lit(section.slice(i + 1, end));
      i = end + 1;
    } else if (ch === "\\") {
      if (i + 1 >= section.length) throw new CalcError("#VALUE!", "TEXT 格式反斜杠后缺字符");
      lit(section[i + 1] as string);
      i += 2;
    } else if (ch === "_" || ch === "*") {
      if (i + 1 >= section.length) throw new CalcError("#VALUE!", `TEXT 格式 ${ch} 后缺字符`);
      // _x 留一个空格宽；*x 填充在文本语境无列宽，零宽。
      if (ch === "_") lit(" ");
      i += 2;
    } else if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      if (end === -1) throw new CalcError("#VALUE!", "TEXT 格式方括号未闭合");
      const inner = section.slice(i + 1, end);
      const lower = inner.toLowerCase();
      if (/^(h+|m+|s+)$/.test(lower)) {
        out.push({ t: "code", v: `[${lower}]` });
      } else if (FMT_COLORS.has(lower)) {
        // 颜色忽略。
      } else if (inner.startsWith("$")) {
        // [$¥-804] / [$-804] / [$USD ]：保留货币符号，
        // 尾随 -804 一类 LCID 区域码登记为 locale token；
        // [$-x-sysdate] 系统区域未知，不登记（按英文）。
        const rest = inner.slice(1);
        if (/^-x-(sysdate|systime)$/i.test(rest)) {
          // 系统日期/时间区域：本机区域未知，名字按英文。
        } else {
          const m = /^(.*?)-([0-9a-f]{3,5})$/i.exec(rest);
          const symbol = (m === null ? rest : (m[1] as string)).trimEnd();
          if (symbol !== "") lit(symbol);
          if (m !== null) {
            out.push({ t: "locale", v: (m[2] as string).toUpperCase() });
          }
        }
      } else {
        throw new CalcError("#VALUE!", `TEXT 不支持的格式码：[${inner}]`);
      }
      i = end + 1;
    } else if (/^am\/pm/i.test(rest)) {
      out.push({ t: "code", v: "am/pm" });
      i += 5;
    } else if (/^a\/p/i.test(rest)) {
      out.push({ t: "code", v: "a/p" });
      i += 3;
    } else if (/[ymdhHsS]/.test(ch)) {
      const run = /^[ymdhHsS]+/.exec(rest) as RegExpExecArray;
      // 同字母连写是一个码；ym 这类混写逐字母拆。
      let j = 0;
      const text = run[0].toLowerCase();
      while (j < text.length) {
        let k = j + 1;
        while (k < text.length && text[k] === text[j]) k++;
        out.push({ t: "code", v: text.slice(j, k) });
        j = k;
      }
      i += run[0].length;
    } else if (ch === "0" || ch === "#" || ch === "?") {
      out.push({ t: "ph", v: ch });
      i++;
    } else if (ch === ".") {
      out.push({ t: "dot", v: ch });
      i++;
    } else if (ch === ",") {
      out.push({ t: "comma", v: ch });
      i++;
    } else if (ch === "%") {
      out.push({ t: "pct", v: ch });
      i++;
    } else if (ch === "@") {
      out.push({ t: "at", v: ch });
      i++;
    } else if (ch === "/") {
      out.push({ t: "slash", v: ch });
      i++;
    } else if ((ch === "e" || ch === "E") && /^[eE][+-]0+/.test(rest)
      && out.some((t) => t.t === "ph")) {
      const m = /^[eE]([+-])(0+)/.exec(rest) as RegExpExecArray;
      out.push({ t: "exp", v: `${m[1]}${(m[2] as string).length}` });
      i += m[0].length;
    } else if (/[a-zA-Z]/.test(ch)) {
      throw new CalcError("#VALUE!", `TEXT 不支持的格式字母：${ch}（字面量请加引号）`);
    } else {
      lit(ch);
      i++;
    }
  }
  return out;
}

function generalText(v: number): string {
  if (Object.is(v, -0)) return "0";
  return String(v);
}

interface FmtLocale {
  monthFull: string[];
  monthAbbr: string[];
  weekdayFull: string[]; // 周日起
  weekdayAbbr: string[];
  am: string;
  pm: string;
  amShort: string;
  pmShort: string;
}

const MONTH_FULL = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const MONTH_ABBR = MONTH_FULL.map((s) => s.slice(0, 3));
const WEEKDAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday",
  "Thursday", "Friday", "Saturday"];
const WEEKDAY_ABBR = WEEKDAY_FULL.map((s) => s.slice(0, 3));
const LOCALE_EN: FmtLocale = {
  monthFull: MONTH_FULL, monthAbbr: MONTH_ABBR,
  weekdayFull: WEEKDAY_FULL, weekdayAbbr: WEEKDAY_ABBR,
  am: "AM", pm: "PM", amShort: "A", pmShort: "P",
};

function fmtLocale(
  monthFull: string[], monthAbbr: string[],
  weekdayFull: string[], weekdayAbbr: string[],
  am = "AM", pm = "PM", amShort = "A", pmShort = "P",
): FmtLocale {
  return { monthFull, monthAbbr, weekdayFull, weekdayAbbr, am, pm, amShort, pmShort };
}

const ZH_MONTH_FULL = ["一月", "二月", "三月", "四月", "五月", "六月",
  "七月", "八月", "九月", "十月", "十一月", "十二月"];
const ZH_MONTH_ABBR = ["1月", "2月", "3月", "4月", "5月", "6月",
  "7月", "8月", "9月", "10月", "11月", "12月"];
const ZH_WEEKDAY_FULL = ["星期日", "星期一", "星期二", "星期三",
  "星期四", "星期五", "星期六"];

// LCID 十六进制区域码 → 名字表。只收下表区域，认不出的
// 区域码明示报错不猜（见 formatWithSection）。
const FMT_LOCALES: Record<string, FmtLocale> = {
  "409": LOCALE_EN, "809": LOCALE_EN, "C09": LOCALE_EN, "1009": LOCALE_EN,
  "804": fmtLocale(ZH_MONTH_FULL, ZH_MONTH_ABBR, ZH_WEEKDAY_FULL,
    ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
    "上午", "下午", "上", "下"),
  "404": fmtLocale(ZH_MONTH_FULL, ZH_MONTH_ABBR, ZH_WEEKDAY_FULL,
    ["週日", "週一", "週二", "週三", "週四", "週五", "週六"],
    "上午", "下午", "上", "下"),
  "411": fmtLocale(ZH_MONTH_ABBR, ZH_MONTH_ABBR,
    ["日曜日", "月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日"],
    ["日", "月", "火", "水", "木", "金", "土"],
    "午前", "午後", "午前", "午後"),
  "412": fmtLocale(
    ["1월", "2월", "3월", "4월", "5월", "6월",
      "7월", "8월", "9월", "10월", "11월", "12월"],
    ["1월", "2월", "3월", "4월", "5월", "6월",
      "7월", "8월", "9월", "10월", "11월", "12월"],
    ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"],
    ["일", "월", "화", "수", "목", "금", "토"],
    "오전", "오후", "오전", "오후"),
  "407": fmtLocale(
    ["Januar", "Februar", "März", "April", "Mai", "Juni",
      "Juli", "August", "September", "Oktober", "November", "Dezember"],
    ["Jan", "Feb", "Mrz", "Apr", "Mai", "Jun",
      "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
    ["Sonntag", "Montag", "Dienstag", "Mittwoch",
      "Donnerstag", "Freitag", "Samstag"],
    ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"]),
  "40C": fmtLocale(
    ["janvier", "février", "mars", "avril", "mai", "juin",
      "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
    ["janv.", "févr.", "mars", "avr.", "mai", "juin",
      "juil.", "août", "sept.", "oct.", "nov.", "déc."],
    ["dimanche", "lundi", "mardi", "mercredi",
      "jeudi", "vendredi", "samedi"],
    ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."]),
  "C0A": fmtLocale(
    ["enero", "febrero", "marzo", "abril", "mayo", "junio",
      "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
    ["ene", "feb", "mar", "abr", "may", "jun",
      "jul", "ago", "sept", "oct", "nov", "dic"],
    ["domingo", "lunes", "martes", "miércoles",
      "jueves", "viernes", "sábado"],
    ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"]),
  "410": fmtLocale(
    ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno",
      "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"],
    ["gen", "feb", "mar", "apr", "mag", "giu",
      "lug", "ago", "set", "ott", "nov", "dic"],
    ["domenica", "lunedì", "martedì", "mercoledì",
      "giovedì", "venerdì", "sabato"],
    ["dom", "lun", "mar", "mer", "gio", "ven", "sab"]),
  "416": fmtLocale(
    ["janeiro", "fevereiro", "março", "abril", "maio", "junho",
      "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"],
    ["jan", "fev", "mar", "abr", "mai", "jun",
      "jul", "ago", "set", "out", "nov", "dez"],
    ["domingo", "segunda-feira", "terça-feira", "quarta-feira",
      "quinta-feira", "sexta-feira", "sábado"],
    ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"]),
  "413": fmtLocale(
    ["januari", "februari", "maart", "april", "mei", "juni",
      "juli", "augustus", "september", "oktober", "november", "december"],
    ["jan", "feb", "mrt", "apr", "mei", "jun",
      "jul", "aug", "sep", "okt", "nov", "dec"],
    ["zondag", "maandag", "dinsdag", "woensdag",
      "donderdag", "vrijdag", "zaterdag"],
    ["zo", "ma", "di", "wo", "do", "vr", "za"]),
  "419": fmtLocale(
    ["январь", "февраль", "март", "апрель", "май", "июнь",
      "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"],
    ["янв", "фев", "мар", "апр", "май", "июн",
      "июл", "авг", "сен", "окт", "ноя", "дек"],
    ["воскресенье", "понедельник", "вторник", "среда",
      "четверг", "пятница", "суббота"],
    ["вс", "пн", "вт", "ср", "чт", "пт", "сб"]),
  "415": fmtLocale(
    ["styczeń", "luty", "marzec", "kwiecień", "maj", "czerwiec",
      "lipiec", "sierpień", "wrzesień", "październik", "listopad", "grudzień"],
    ["sty", "lut", "mar", "kwi", "maj", "cze",
      "lip", "sie", "wrz", "paź", "lis", "gru"],
    ["niedziela", "poniedziałek", "wtorek", "środa",
      "czwartek", "piątek", "sobota"],
    ["niedz.", "pon.", "wt.", "śr.", "czw.", "pt.", "sob."]),
  "41D": fmtLocale(
    ["januari", "februari", "mars", "april", "maj", "juni",
      "juli", "augusti", "september", "oktober", "november", "december"],
    ["jan", "feb", "mar", "apr", "maj", "jun",
      "jul", "aug", "sep", "okt", "nov", "dec"],
    ["söndag", "måndag", "tisdag", "onsdag",
      "torsdag", "fredag", "lördag"],
    ["sön", "mån", "tis", "ons", "tor", "fre", "lör"]),
  "41F": fmtLocale(
    ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
      "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"],
    ["Oca", "Şub", "Mar", "Nis", "May", "Haz",
      "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"],
    ["Pazar", "Pazartesi", "Salı", "Çarşamba",
      "Perşembe", "Cuma", "Cumartesi"],
    ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"]),
  // 第 437 批扩表：捷/丹/希/芬/匈/挪/乌/越/印尼/马来。
  "405": fmtLocale(
    ["leden", "únor", "březen", "duben", "květen", "červen",
      "červenec", "srpen", "září", "říjen", "listopad", "prosinec"],
    ["led", "úno", "bře", "dub", "kvě", "čvn",
      "čvc", "srp", "zář", "říj", "lis", "pro"],
    ["neděle", "pondělí", "úterý", "středa",
      "čtvrtek", "pátek", "sobota"],
    ["ne", "po", "út", "st", "čt", "pá", "so"],
    "dop.", "odp.", "dop.", "odp."),
  "406": fmtLocale(
    ["januar", "februar", "marts", "april", "maj", "juni",
      "juli", "august", "september", "oktober", "november", "december"],
    ["jan", "feb", "mar", "apr", "maj", "jun",
      "jul", "aug", "sep", "okt", "nov", "dec"],
    ["søndag", "mandag", "tirsdag", "onsdag",
      "torsdag", "fredag", "lørdag"],
    ["søn", "man", "tir", "ons", "tor", "fre", "lør"]),
  "408": fmtLocale(
    ["Ιανουάριος", "Φεβρουάριος", "Μάρτιος", "Απρίλιος",
      "Μάιος", "Ιούνιος", "Ιούλιος", "Αύγουστος",
      "Σεπτέμβριος", "Οκτώβριος", "Νοέμβριος", "Δεκέμβριος"],
    ["Ιαν", "Φεβ", "Μαρ", "Απρ", "Μάι", "Ιουν",
      "Ιουλ", "Αύγ", "Σεπ", "Οκτ", "Νοε", "Δεκ"],
    ["Κυριακή", "Δευτέρα", "Τρίτη", "Τετάρτη",
      "Πέμπτη", "Παρασκευή", "Σάββατο"],
    ["Κυρ", "Δευ", "Τρί", "Τετ", "Πέμ", "Παρ", "Σάβ"],
    "π.μ.", "μ.μ.", "π.μ.", "μ.μ."),
  "40B": fmtLocale(
    ["tammikuu", "helmikuu", "maaliskuu", "huhtikuu",
      "toukokuu", "kesäkuu", "heinäkuu", "elokuu",
      "syyskuu", "lokakuu", "marraskuu", "joulukuu"],
    ["tammi", "helmi", "maalis", "huhti", "touko", "kesä",
      "heinä", "elo", "syys", "loka", "marras", "joulu"],
    ["sunnuntai", "maanantai", "tiistai", "keskiviikko",
      "torstai", "perjantai", "lauantai"],
    ["su", "ma", "ti", "ke", "to", "pe", "la"],
    "ap.", "ip.", "ap.", "ip."),
  "40E": fmtLocale(
    ["január", "február", "március", "április", "május", "június",
      "július", "augusztus", "szeptember", "október",
      "november", "december"],
    ["jan", "febr", "márc", "ápr", "máj", "jún",
      "júl", "aug", "szept", "okt", "nov", "dec"],
    ["vasárnap", "hétfő", "kedd", "szerda",
      "csütörtök", "péntek", "szombat"],
    ["V", "H", "K", "Sze", "Cs", "P", "Szo"],
    "de.", "du.", "de.", "du."),
  "414": fmtLocale(
    ["januar", "februar", "mars", "april", "mai", "juni",
      "juli", "august", "september", "oktober", "november", "desember"],
    ["jan", "feb", "mar", "apr", "mai", "jun",
      "jul", "aug", "sep", "okt", "nov", "des"],
    ["søndag", "mandag", "tirsdag", "onsdag",
      "torsdag", "fredag", "lørdag"],
    ["søn", "man", "tir", "ons", "tor", "fre", "lør"]),
  "422": fmtLocale(
    ["січень", "лютий", "березень", "квітень", "травень", "червень",
      "липень", "серпень", "вересень", "жовтень", "листопад", "грудень"],
    ["січ", "лют", "бер", "квіт", "трав", "черв",
      "лип", "серп", "вер", "жовт", "лист", "груд"],
    ["неділя", "понеділок", "вівторок", "середа",
      "четвер", "п'ятниця", "субота"],
    ["нд", "пн", "вт", "ср", "чт", "пт", "сб"],
    "дп", "пп", "дп", "пп"),
  "42A": fmtLocale(
    ["tháng một", "tháng hai", "tháng ba", "tháng tư",
      "tháng năm", "tháng sáu", "tháng bảy", "tháng tám",
      "tháng chín", "tháng mười", "tháng mười một", "tháng mười hai"],
    ["thg 1", "thg 2", "thg 3", "thg 4", "thg 5", "thg 6",
      "thg 7", "thg 8", "thg 9", "thg 10", "thg 11", "thg 12"],
    ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư",
      "Thứ Năm", "Thứ Sáu", "Thứ Bảy"],
    ["CN", "Th 2", "Th 3", "Th 4", "Th 5", "Th 6", "Th 7"],
    "SA", "CH", "SA", "CH"),
  "421": fmtLocale(
    ["Januari", "Februari", "Maret", "April", "Mei", "Juni",
      "Juli", "Agustus", "September", "Oktober", "November", "Desember"],
    ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
      "Jul", "Agu", "Sep", "Okt", "Nov", "Des"],
    ["Minggu", "Senin", "Selasa", "Rabu",
      "Kamis", "Jumat", "Sabtu"],
    ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"]),
  "43E": fmtLocale(
    ["Januari", "Februari", "Mac", "April", "Mei", "Jun",
      "Julai", "Ogos", "September", "Oktober", "November", "Disember"],
    ["Jan", "Feb", "Mac", "Apr", "Mei", "Jun",
      "Jul", "Ogos", "Sep", "Okt", "Nov", "Dis"],
    ["Ahad", "Isnin", "Selasa", "Rabu",
      "Khamis", "Jumaat", "Sabtu"],
    ["Ahd", "Isn", "Sel", "Rab", "Kha", "Jum", "Sab"]),
};
FMT_LOCALES["80A"] = FMT_LOCALES["C0A"] as FmtLocale;
// 第 437 批地区变体别名：名字表同语言，分隔符见
// FMT_SEPARATORS（瑞士千分位撇号、法加千分位不换行空格）。
for (const [alias, base] of [
  ["807", "407"], ["C07", "407"], // de-CH / de-AT
  ["80C", "40C"], ["C0C", "40C"], ["100C", "40C"], // fr-BE/CA/CH
  ["810", "410"], // it-CH
  ["813", "413"], // nl-BE
  ["816", "416"], // pt-PT
  ["C04", "404"], ["1404", "404"], ["1004", "804"], // zh-HK/MO/SG
  ["1409", "409"], ["1809", "409"], ["1C09", "409"], // en-NZ/IE/ZA
] as const) {
  FMT_LOCALES[alias] = FMT_LOCALES[base] as FmtLocale;
}

interface FmtSeparators { decimal: string; thousands: string }
const SEP_DOT_COMMA: FmtSeparators = { decimal: ".", thousands: "," };
// 区域码 → 小数点/千分位（第 363 批）。未列区域（中/英/
// 日/韩）小数点、千分位逗号；法/俄/波/瑞千分位为空格
// （法窄不换行空格、其余不换行空格），其余逗号小数区域
// 千分位为点。格式串语法不变，只换输出分隔符。
const FMT_SEPARATORS: Record<string, FmtSeparators> = {
  "407": { decimal: ",", thousands: "." },
  "40C": { decimal: ",", thousands: "\u202f" },
  "C0A": { decimal: ",", thousands: "." },
  "80A": { decimal: ",", thousands: "." },
  "410": { decimal: ",", thousands: "." },
  "416": { decimal: ",", thousands: "." },
  "413": { decimal: ",", thousands: "." },
  "419": { decimal: ",", thousands: "\u00a0" },
  "415": { decimal: ",", thousands: "\u00a0" },
  "41D": { decimal: ",", thousands: "\u00a0" },
  "41F": { decimal: ",", thousands: "." },
  // 第 437 批新区域与地区变体。
  "405": { decimal: ",", thousands: "\u00a0" },
  "406": { decimal: ",", thousands: "." },
  "408": { decimal: ",", thousands: "." },
  "40B": { decimal: ",", thousands: "\u00a0" },
  "40E": { decimal: ",", thousands: "\u00a0" },
  "414": { decimal: ",", thousands: "\u00a0" },
  "422": { decimal: ",", thousands: "\u00a0" },
  "42A": { decimal: ",", thousands: "." },
  "421": { decimal: ",", thousands: "." },
  // 43E 马来小数点、千分位逗号，同缺省，不列。
  "807": { decimal: ".", thousands: "'" },
  "C07": { decimal: ",", thousands: "." },
  "80C": { decimal: ",", thousands: "\u202f" },
  "C0C": { decimal: ",", thousands: "\u00a0" },
  "100C": { decimal: ",", thousands: "'" },
  "810": { decimal: ".", thousands: "'" },
  "813": { decimal: ",", thousands: "." },
  "816": { decimal: ",", thousands: "\u00a0" },
};

function formatDateSection(
  value: number, tokens: FmtToken[], locale: FmtLocale = LOCALE_EN,
  sep: FmtSeparators = SEP_DOT_COMMA,
): string {
  if (value < 0 || value > MAX_SERIAL + 1) return "########";
  // 小数秒位数：s 码后 .000 一类。
  let fracDigits = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as FmtToken;
    if (t.t === "code" && (t.v === "s" || t.v === "ss" || t.v === "[s]" || t.v === "[ss]")) {
      let j = i + 1;
      if (tokens[j]?.t === "dot") {
        j++;
        while (tokens[j]?.t === "ph" && tokens[j]?.v === "0") { fracDigits++; j++; }
      }
    }
  }
  const hasSecond = tokens.some((t) => t.t === "code" && t.v.includes("s"));
  let serial = value;
  if (hasSecond) {
    const unit = 10 ** -fracDigits / 86400;
    serial = Math.round(value / unit) * unit;
    if (serial > MAX_SERIAL + 1) return "########";
  }
  const dayInt = Math.floor(serial);
  let secOfDay = Math.round((serial - dayInt) * 86400 * 10 ** fracDigits) / 10 ** fracDigits;
  let dateSerial = dayInt;
  if (secOfDay >= 86400) { secOfDay -= 86400; dateSerial += 1; }
  const { y, m, d } = ymdFromSerial(Math.min(dateSerial, MAX_SERIAL));
  const wd = weekdayOf(y, m, d);
  const totalSec = dateSerial * 86400 + secOfDay;
  const hour24 = Math.floor(secOfDay / 3600);
  const minute = Math.floor((secOfDay % 3600) / 60);
  const second = Math.floor(secOfDay % 60);
  const hasAmPm = tokens.some((t) => t.t === "code" && (t.v === "am/pm" || t.v === "a/p"));
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const pad = (n: number, len: number) => String(n).padStart(len, "0");
  const codeIdx = tokens.map((t, i) => (t.t === "code" ? i : -1)).filter((i) => i >= 0);
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as FmtToken;
    if (t.t === "lit") { out += t.v; continue; }
    if (t.t === "at") { out += generalText(value); continue; }
    if (t.t !== "code") {
      // s 后的 .000 在 s 码处一并输出，这里跳过；逗号等标点照原样。
      if (t.t === "dot" || t.t === "ph") continue;
      out += t.v;
      continue;
    }
    const prevCode = codeIdx.filter((j) => j < i).pop();
    const nextCode = codeIdx.find((j) => j > i);
    const prevV = prevCode === undefined ? "" : (tokens[prevCode] as FmtToken).v;
    const nextV = nextCode === undefined ? "" : (tokens[nextCode] as FmtToken).v;
    const v = t.v;
    if (v.startsWith("y")) {
      out += v.length >= 3 ? pad(y, 4) : pad(y % 100, 2);
    } else if (v.startsWith("d")) {
      out += v.length >= 4 ? (locale.weekdayFull[wd] as string)
        : v.length === 3 ? (locale.weekdayAbbr[wd] as string)
        : v.length === 2 ? pad(d, 2) : String(d);
    } else if (v.startsWith("m") || v === "[m]" || v === "[mm]") {
      const isMinute = v.startsWith("[")
        || prevV.startsWith("h") || prevV === "[h]" || prevV === "[hh]"
        || nextV.startsWith("s") || nextV === "[s]" || nextV === "[ss]";
      if (!isMinute) {
        out += v.length >= 5 ? (locale.monthFull[m - 1] as string).charAt(0)
          : v.length === 4 ? (locale.monthFull[m - 1] as string)
          : v.length === 3 ? (locale.monthAbbr[m - 1] as string)
          : v.length === 2 ? pad(m, 2) : String(m);
      } else if (v.startsWith("[")) {
        out += pad(Math.floor(totalSec / 60), v.length - 2);
      } else {
        out += v.length >= 2 ? pad(minute, 2) : String(minute);
      }
    } else if (v.startsWith("h") || v === "[h]" || v === "[hh]") {
      if (v.startsWith("[")) out += pad(Math.floor(totalSec / 3600), v.length - 2);
      else out += v.length >= 2 ? pad(hasAmPm ? hour12 : hour24, 2)
        : String(hasAmPm ? hour12 : hour24);
    } else if (v.startsWith("s") || v === "[s]" || v === "[ss]") {
      const base = v.startsWith("[")
        ? pad(Math.floor(totalSec), v.length - 2)
        : v.length >= 2 ? pad(second, 2) : String(second);
      out += base;
      if (fracDigits > 0) {
        const frac = secOfDay - Math.floor(secOfDay);
        out += sep.decimal + pad(Math.round(frac * 10 ** fracDigits), fracDigits);
      }
    } else if (v === "am/pm") {
      out += hour24 < 12 ? locale.am : locale.pm;
    } else if (v === "a/p") {
      out += hour24 < 12 ? locale.amShort : locale.pmShort;
    }
  }
  return out;
}

function expandFixed(v: number, fracLen: number): string {
  // v 已按 fracLen 舍入；大数 toFixed 会转科学计数，改走指数展开。
  if (Math.abs(v) < 1e21) return v.toFixed(fracLen);
  const [mant, expText] = v.toExponential(fracLen).split("e") as [string, string];
  const exp = Number(expText);
  const digits = mant.replace(".", "").replace("-", "");
  const intLen = exp + 1;
  const intPart = digits.padEnd(intLen, "0").slice(0, intLen);
  const fracPart = digits.slice(intLen).padEnd(fracLen, "0");
  return fracLen > 0 ? `${intPart}.${fracPart}` : intPart;
}

function formatNumberPattern(
  absValue: number, pattern: string, sep: FmtSeparators = SEP_DOT_COMMA,
): string {
  const expAt = pattern.search(/E[+-]\d/);
  const mantissaPat = expAt === -1 ? pattern : pattern.slice(0, expAt);
  const expPat = expAt === -1 ? null : pattern.slice(expAt);
  const pctCount = (mantissaPat.match(/%/g) ?? []).length;
  const core = mantissaPat.replace(/%/g, "");
  const dotAt = core.indexOf(".");
  if (dotAt !== -1 && core.indexOf(".", dotAt + 1) !== -1) {
    throw new CalcError("#VALUE!", `TEXT 数值格式小数点重复：${pattern}`);
  }
  const intPat = dotAt === -1 ? core : core.slice(0, dotAt);
  const fracPat = dotAt === -1 ? "" : core.slice(dotAt + 1);
  if (fracPat.includes(",")) {
    throw new CalcError("#VALUE!", `TEXT 数值格式小数部逗号不支持：${pattern}`);
  }
  const grouping = /[0#?],[0#?]/.test(intPat);
  const scaleCommas = (/,+$/.exec(intPat.replace(/,$/, (s) => s))?.[0].length ?? 0);
  const intPh = intPat.replace(/,/g, "");
  const fracPh = fracPat;
  let scaled = absValue * 100 ** pctCount / 1000 ** scaleCommas;
  let exponent = 0;
  if (expPat !== null && scaled !== 0) {
    exponent = Math.floor(Math.log10(scaled));
    scaled = scaled / 10 ** exponent;
  }
  let rounded = roundDecimal(scaled, fracPh.length, "nearest");
  if (expPat !== null && rounded >= 10) {
    rounded = roundDecimal(rounded / 10, fracPh.length, "nearest");
    exponent++;
  }
  const fixed = expandFixed(rounded, fracPh.length);
  const [intDigitsRaw, fracDigitsRaw = ""] = fixed.split(".") as [string, string?];
  let intDigits = intDigitsRaw;
  if (intDigits === "0" && !/[0?]/.test(intPh)) intDigits = "";
  const requiredZeros = (intPh.match(/0/g) ?? []).length;
  if (intDigits !== "") intDigits = intDigits.padStart(requiredZeros, "0");
  else if (requiredZeros > 0) intDigits = "0".repeat(requiredZeros);
  if (grouping && intDigits.length > 3) {
    intDigits = intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, sep.thousands);
  }
  const qCount = (intPh.match(/\?/g) ?? []).length;
  const digitCount = intDigits.replace(/[^0-9]/g, "").length;
  if (digitCount < qCount + requiredZeros) {
    intDigits = " ".repeat(qCount + requiredZeros - digitCount) + intDigits;
  }
  let fracOut = "";
  if (dotAt !== -1) {
    let keep = 0;
    for (let i = 0; i < fracPh.length; i++) {
      if (fracPh[i] === "0" || (fracDigitsRaw[i] !== undefined && fracDigitsRaw[i] !== "0")) {
        keep = i + 1;
      }
    }
    fracOut = fracDigitsRaw.slice(0, keep).padEnd(keep, "0");
    for (let i = keep; i < fracPh.length; i++) {
      if (fracPh[i] === "?") fracOut += " ";
    }
    fracOut = sep.decimal + fracOut;
  }
  let out = intDigits + fracOut;
  if (expPat !== null) {
    const sign = expPat[1] as string;
    const digits = Number(expPat.slice(2));
    const expText = String(Math.abs(exponent)).padStart(digits, "0");
    out += "E" + (exponent < 0 ? "-" : sign === "+" ? "+" : "") + expText;
  }
  const pctAt = mantissaPat.indexOf("%");
  if (pctCount > 0) {
    const pctText = "%".repeat(pctCount);
    out = pctAt < mantissaPat.search(/[0#?]/) ? pctText + out : out + pctText;
  }
  return out;
}

function padFractionPart(n: number, group: string): string {
  const text = String(n);
  if (group.includes("?")) return text.padStart(group.length, " ");
  if (/^0+$/.test(group)) return text.padStart(group.length, "0");
  return text;
}

function bestFraction(frac: number, maxDen: number): [number, number] {
  let bestP = 0;
  let bestQ = 1;
  let bestErr = Math.abs(frac);
  for (let q = 1; q <= maxDen; q++) {
    const p = Math.round(frac * q);
    const err = Math.abs(frac - p / q);
    if (err < bestErr - 1e-12) {
      bestErr = err;
      bestP = p;
      bestQ = q;
    }
  }
  return [bestP, bestQ];
}

function formatFractionSection(
  value: number, tokens: FmtToken[], slashAt: number,
): string {
  if (tokens.some((t) => t.t === "dot" || t.t === "comma" || t.t === "pct"
    || t.t === "exp" || t.t === "at" || t.t === "code")) {
    throw new CalcError("#VALUE!", "TEXT 分数格式与小数点/逗号/百分号/科学计数混用不支持");
  }
  if (tokens.filter((t) => t.t === "slash").length !== 1) {
    throw new CalcError("#VALUE!", "TEXT 分数格式斜杠不止一个");
  }
  // 斜杠前：占位组（空格分隔），一组为分子、两组为整数部+分子。
  const groups: string[] = [];
  let i = 0;
  let prefix = "";
  while (i < slashAt && tokens[i]?.t === "lit") {
    prefix += (tokens[i] as FmtToken).v;
    i++;
  }
  while (i < slashAt) {
    let group = "";
    while (i < slashAt && tokens[i]?.t === "ph") {
      group += (tokens[i] as FmtToken).v;
      i++;
    }
    if (group === "") {
      throw new CalcError("#VALUE!", "TEXT 分数格式分子缺占位");
    }
    groups.push(group);
    if (i < slashAt) {
      const sep = tokens[i] as FmtToken;
      if (sep.t !== "lit" || !/^ +$/.test(sep.v)) {
        throw new CalcError("#VALUE!", "TEXT 分数格式整数部与分子之间只认空格");
      }
      i++;
      if (i >= slashAt) {
        throw new CalcError("#VALUE!", "TEXT 分数格式分子缺占位");
      }
    }
  }
  if (groups.length < 1 || groups.length > 2) {
    throw new CalcError("#VALUE!", "TEXT 分数格式占位组数不合");
  }
  // 斜杠后：占位组（分母位数上限）或固定分母数字，其余为后缀字面量。
  let j = slashAt + 1;
  if (tokens[j]?.t === "lit" && /^ +$/.test((tokens[j] as FmtToken).v)) j++;
  let denGroup = "";
  let fixedDen: number | null = null;
  let suffix = "";
  if (tokens[j]?.t === "ph") {
    while (tokens[j]?.t === "ph") {
      denGroup += (tokens[j] as FmtToken).v;
      j++;
    }
  } else if (tokens[j]?.t === "lit"
    && /^\d+/.test((tokens[j] as FmtToken).v)) {
    // 固定分母数字串：1–9 是字面量、0 是占位 token，交替拼回
    // （# ?/10、# ??/100）；纯占位组走上面的变量分母分支。
    let digits = "";
    while (j < tokens.length) {
      const t = tokens[j] as FmtToken;
      if (t.t === "ph" && t.v === "0") {
        digits += "0";
        j++;
      } else if (t.t === "lit" && /^\d+/.test(t.v)) {
        const run = (/^\d+/.exec(t.v) as RegExpExecArray)[0];
        digits += run;
        suffix += t.v.slice(run.length);
        j++;
        if (t.v.length > run.length) break;
      } else {
        break;
      }
    }
    fixedDen = Number(digits);
  } else {
    throw new CalcError("#VALUE!", "TEXT 分数格式分母缺占位或固定数字");
  }
  for (; j < tokens.length; j++) {
    const t = tokens[j] as FmtToken;
    if (t.t !== "lit") {
      throw new CalcError("#VALUE!", "TEXT 分数格式分母后只认字面量");
    }
    suffix += t.v;
  }
  if (fixedDen !== null && (fixedDen <= 0 || fixedDen > 1_000_000)) {
    throw new CalcError("#VALUE!", `TEXT 分数固定分母不合：${fixedDen}`);
  }
  const abs = Math.abs(value);
  const numGroup = groups[groups.length - 1] as string;
  const intGroup = groups.length === 2 ? (groups[0] as string) : null;
  const maxDen = fixedDen ?? 10 ** denGroup.length - 1;
  let body: string;
  if (intGroup === null) {
    const [p, q] = fixedDen !== null
      ? [Math.round(abs * fixedDen), fixedDen]
      : bestFraction(abs, maxDen);
    body = p === 0
      ? "0"
      : `${padFractionPart(p, numGroup)}/${fixedDen !== null ? String(q) : padFractionPart(q, denGroup)}`;
  } else {
    let intPart = Math.floor(abs);
    const frac = abs - intPart;
    let [p, q] = fixedDen !== null
      ? [Math.round(frac * fixedDen), fixedDen]
      : bestFraction(frac, maxDen);
    if (p === q) {
      intPart++;
      p = 0;
    }
    const fracText = p === 0
      ? ""
      : `${padFractionPart(p, numGroup)}/${fixedDen !== null ? String(q) : padFractionPart(q, denGroup)}`;
    if (intPart === 0 && fracText !== "" && !intGroup.includes("0")) {
      body = fracText;
    } else if (fracText === "") {
      body = padFractionPart(intPart, intGroup).trimStart() || "0";
      if (intPart === 0) body = "0";
    } else {
      body = `${padFractionPart(intPart, intGroup)} ${fracText}`;
    }
  }
  return prefix + body + suffix;
}

function formatNumericSection(
  value: number, tokens: FmtToken[], sep: FmtSeparators = SEP_DOT_COMMA,
): string {
  const slashAt = tokens.findIndex((t) => t.t === "slash");
  if (slashAt !== -1) return formatFractionSection(value, tokens, slashAt);
  const coreIdx = tokens
    .map((t, i) => (t.t === "ph" || t.t === "dot" || t.t === "comma"
      || t.t === "pct" || t.t === "exp" ? i : -1))
    .filter((i) => i >= 0);
  if (coreIdx.length === 0) {
    return tokens.map((t) => (t.t === "at" ? generalText(value) : t.v)).join("");
  }
  const first = coreIdx[0] as number;
  const last = coreIdx[coreIdx.length - 1] as number;
  for (let i = first; i <= last; i++) {
    const t = tokens[i] as FmtToken;
    if (t.t === "lit") {
      throw new CalcError("#VALUE!", "TEXT 数值占位之间混有字面量不支持");
    }
    if (t.t === "at") throw new CalcError("#VALUE!", "TEXT @ 与数值占位混用不支持");
  }
  const pattern = tokens.slice(first, last + 1).map((t) =>
    t.t === "exp" ? `E${t.v[0]}${t.v.slice(1)}` : t.v).join("");
  const number = formatNumberPattern(Math.abs(value), pattern, sep);
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    if (i === first) out += number;
    if (i >= first && i <= last) continue;
    const t = tokens[i] as FmtToken;
    out += t.t === "at" ? generalText(value) : t.v;
  }
  return out;
}

function formatWithSection(value: number, section: string): string {
  if (/^\s*general\s*$/i.test(section)) return generalText(value);
  const allTokens = tokenizeFormat(section);
  // 区域码：同段只认一个，认不出的明示报错不猜；区域定
  // 名字与分隔符（第 363 批），格式串语法仍是规范写法。
  let locale = LOCALE_EN;
  let localeCode: string | null = null;
  for (const t of allTokens) {
    if (t.t !== "locale") continue;
    if (localeCode !== null && localeCode !== t.v) {
      throw new CalcError(
        "#VALUE!", `TEXT 一段里区域码不止一个：${localeCode} 与 ${t.v}`,
      );
    }
    localeCode = t.v;
    const found = FMT_LOCALES[t.v];
    if (found === undefined) {
      throw new CalcError("#VALUE!", `TEXT 不支持的区域码：[$-${t.v}]`);
    }
    locale = found;
  }
  const tokens = allTokens.filter((t) => t.t !== "locale");
  const sep = localeCode === null
    ? SEP_DOT_COMMA
    : (FMT_SEPARATORS[localeCode] ?? SEP_DOT_COMMA);
  const isDate = tokens.some((t) => t.t === "code");
  if (isDate) {
    const stray = tokens.filter((t) => t.t === "ph"
      && !(t.v === "0"));
    if (stray.length > 0) {
      throw new CalcError("#VALUE!", "TEXT 日期格式里混有数值占位");
    }
    return formatDateSection(value, tokens, locale, sep);
  }
  return formatNumericSection(value, tokens, sep);
}

interface FormatCondition {
  op: string;
  limit: number;
}

function parseSectionCondition(
  section: string,
): { cond: FormatCondition | null; body: string } {
  let rest = section;
  let keep = "";
  let cond: FormatCondition | null = null;
  while (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end === -1) break;
    const inner = rest.slice(1, end);
    const m = /^(>=|<=|<>|>|<|=)\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)$/
      .exec(inner);
    if (m !== null) {
      if (cond !== null) {
        throw new CalcError("#VALUE!", "TEXT 一段里条件不止一个");
      }
      cond = { op: m[1] as string, limit: Number(m[2]) };
    } else if (/^[<>=]/.test(inner)) {
      throw new CalcError("#VALUE!", `TEXT 条件段不合：[${inner}]`);
    } else {
      // 颜色/区域/货币/累计时长等方括号留在段里，后续口径不变；
      // 但条件只认段首连续方括号，停在第一个非条件后若再有
      // 条件方括号，tokenizeFormat 会明示不支持。
      keep += rest.slice(0, end + 1);
      rest = rest.slice(end + 1);
      if (!rest.startsWith("[")) break;
      continue;
    }
    rest = rest.slice(end + 1);
  }
  return { cond, body: keep + rest };
}

function conditionMatches(cond: FormatCondition, num: number): boolean {
  switch (cond.op) {
    case ">": return num > cond.limit;
    case ">=": return num >= cond.limit;
    case "<": return num < cond.limit;
    case "<=": return num <= cond.limit;
    case "=": return num === cond.limit;
    default: return num !== cond.limit;
  }
}

function formatTextSection(text: string, section: string): string {
  const tokens = tokenizeFormat(section);
  for (const t of tokens) {
    if (t.t === "locale" && FMT_LOCALES[t.v] === undefined) {
      throw new CalcError("#VALUE!", `TEXT 不支持的区域码：[$-${t.v}]`);
    }
  }
  return tokens.map((t) =>
    t.t === "at" ? text : t.t === "lit" || t.t === "slash" ? t.v : "").join("");
}

function evalTextFormat(value: SheetValue, format: string): string {
  if (format.length > 255) {
    throw new CalcError("#VALUE!", "TEXT 格式串超过 255 字符");
  }
  const rawSections = splitFormatSections(format);
  if (rawSections.length > 4) {
    throw new CalcError("#VALUE!", `TEXT 格式段数 ${rawSections.length} 超过 4 段`);
  }
  const parsed = rawSections.map(parseSectionCondition);
  const sections = parsed.map((p) => p.body);
  const hasCondition = parsed.some((p) => p.cond !== null);
  if (hasCondition) {
    parsed.forEach((p, idx) => {
      if (p.cond !== null && idx >= 2) {
        throw new CalcError(
          "#VALUE!", "TEXT 条件只认前两段（第三段为 else、第四段为文本）",
        );
      }
    });
  }
  // 数值文本与日期文本先强转（同 Excel），其余文本走文本段/原样。
  let num: number | null = null;
  if (typeof value === "number") num = value;
  else if (value === null) num = 0;
  else if (typeof value === "string" && value.trim() !== ""
    && !Number.isNaN(Number(value.trim()))) {
    num = Number(value.trim());
  } else if (typeof value === "string" && parseDateText(value) !== null
    && sections.some((s) => /[ymdhHsS]/.test(s.replace(/"[^"]*"/g, "")))) {
    num = parseDateText(value);
  }
  if (num === null) {
    const text = toText(value);
    if (sections.length === 4) {
      return formatTextSection(text, sections[3] as string);
    }
    if (sections.length === 1 && (sections[0] as string).includes("@")) {
      return formatTextSection(text, sections[0] as string);
    }
    return text;
  }
  if (!Number.isFinite(num)) throw new CalcError("#NUM!", "TEXT 值不是有限数值");
  if (hasCondition) {
    // 条件模式：前两段按条件、第三段 else（四段时第四段文本）；
    // 负号不自动加，须在格式里明写。无 else 且不命中明示报错。
    const numericSections = sections.length === 4 ? parsed.slice(0, 3) : parsed;
    for (const p of numericSections) {
      if (p.cond === null || conditionMatches(p.cond, num)) {
        return formatWithSection(num, p.body);
      }
    }
    throw new CalcError("#VALUE!", "TEXT 条件段无 else 且值不命中任何条件");
  }
  if (num > 0 || (num === 0 && sections.length < 3)) {
    return formatWithSection(num, sections[0] as string);
  }
  if (num === 0) return formatWithSection(0, sections[2] as string);
  if (sections.length >= 2) return formatWithSection(num, sections[1] as string);
  const body = formatWithSection(num, sections[0] as string);
  return body === "########" ? body : "-" + body;
}

function evalFixedDollar(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): string {
  arity(name, args, 1, name === "FIXED" ? 3 : 2);
  const x = numArg(wb, sheet, args[0] as Ast, name);
  const decimals = args.length >= 2 ? intArg(wb, sheet, args[1] as Ast, name) : 2;
  if (decimals > 100 || decimals < -100) {
    throw new CalcError("#NUM!", `${name} 小数位超出范围：${decimals}`);
  }
  const noCommas = name === "FIXED" && args.length === 3
    ? toBool(scalar(evalAst(wb, sheet, args[2] as Ast), "FIXED 是否去逗号"))
    : false;
  const rounded = roundDecimal(x, decimals, "nearest");
  const pattern = (noCommas ? "0" : "#,##0")
    + (decimals > 0 ? "." + "0".repeat(decimals) : "");
  const body = formatNumberPattern(Math.abs(rounded), pattern);
  const prefix = name === "DOLLAR" ? "$" : "";
  return (rounded < 0 ? "-" : "") + prefix + body;
}

/**
 * 统计函数（第 371 批）：样本（.S，n-1）/总体（.P，n）口径、
 * 百分位线性插值、并列名次、TRIMMEAN 剔除数向下取偶数，
 * 均按 Excel；区域内只认数值格（collectNumbers 口径），
 * SUMPRODUCT 区内非数值按 0（Excel 口径，单独处理）。
 * 方差两遍算（先均值后离差平方和），避开大数相消。
 */
function statsNumbers(
  wb: Workbook, sheet: string, args: Ast[], name: string,
): number[] {
  arity(name, args, 1, Number.MAX_SAFE_INTEGER);
  return collectNumbers(wb, sheet, args, name);
}

function meanOf(nums: number[]): number {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function devSqOf(nums: number[]): number {
  const m = meanOf(nums);
  return nums.reduce((a, b) => a + (b - m) * (b - m), 0);
}

function sortedCopy(nums: number[]): number[] {
  return [...nums].sort((a, b) => a - b);
}

/** 百分位插值：rank 为 1 起的实数名次，越界由调用方先拦。 */
function percentileAt(sorted: number[], rank: number): number {
  const lo = Math.floor(rank);
  const frac = rank - lo;
  const lowVal = sorted[lo - 1] as number;
  if (frac === 0 || lo >= sorted.length) return lowVal;
  return lowVal + frac * ((sorted[lo] as number) - lowVal);
}

/**
 * 成对数值（第 373 批，CORREL/COVARIANCE/回归）：两区尺寸
 * 须一致、不合 #N/A（Excel 口径）；整列/整行跨表已用范围
 * 不同时短边补空格对齐（同 SUMPRODUCT）；只保留两边都是
 * 数值格的对，文本/布尔/空格所在对整对忽略。
 */
function pairedNumbers(
  wb: Workbook, sheet: string, a: Ast, b: Ast, name: string,
): { xs: number[]; ys: number[] } {
  const grid = (arg: Ast): RangeGrid => {
    if (arg.k === "ref" || arg.k === "range" || arg.k === "name" || arg.k === "tref" || arg.k === "array" || arg.k === "union" || arg.k === "intersect" || arg.k === "binary" || arg.k === "unary" || arg.k === "call") {
      return gridArg(wb, sheet, arg, name);
    }
    return {
      values: [scalar(evalAst(wb, sheet, arg), `${name} 参数`)] as SheetValue[],
      rows: 1, cols: 1,
    };
  };
  let ga = grid(a);
  let gb = grid(b);
  const pad = (g: RangeGrid, rows: number, cols: number): RangeGrid => {
    if (g.rows === rows && g.cols === cols) return g;
    const values: SheetValue[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        values.push(r < g.rows && c < g.cols
          ? (g.values[r * g.cols + c] as SheetValue) : null);
      }
    }
    return { values, rows, cols };
  };
  if (ga.wholeCol && gb.wholeCol) {
    const rows = Math.max(ga.rows, gb.rows);
    ga = pad(ga, rows, ga.cols);
    gb = pad(gb, rows, gb.cols);
  } else if (ga.wholeRow && gb.wholeRow) {
    const cols = Math.max(ga.cols, gb.cols);
    ga = pad(ga, ga.rows, cols);
    gb = pad(gb, gb.rows, cols);
  }
  if (ga.rows !== gb.rows || ga.cols !== gb.cols) {
    throw new CalcError(
      "#N/A",
      `${name} 两区域尺寸须一致（${ga.rows}×${ga.cols} 与 ${gb.rows}×${gb.cols}）`,
    );
  }
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < ga.values.length; i++) {
    const x = ga.values[i];
    const y = gb.values[i];
    if (typeof x === "number" && typeof y === "number") {
      xs.push(x);
      ys.push(y);
    }
  }
  return { xs, ys };
}

/** 成对离差和：sxy/sxx/syy 两遍算（先均值），避大数相消。 */
function pairSums(xs: number[], ys: number[]): {
  mx: number; my: number; sxy: number; sxx: number; syy: number;
} {
  const mx = meanOf(xs);
  const my = meanOf(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return { mx, my, sxy, sxx, syy };
}

/**
 * 分布函数数值核心（第 375 批）：logGamma（Lanczos）、正则化
 * 不完全伽马 P/Q（级数/连分式）、正则化不完全贝塔（连分式），
 * 正态 CDF 经 erf 与不完全伽马关系、逆函数经有理逼近加
 * Halley 精修，其余逆函数对单调 CDF 二分求解。不引外部库，
 * 精度对守卫样本约 1e-9 量级；参数域外按 Excel 口径 #NUM!。
 */
function logGamma(x: number): number {
  const c = [
    0.9999999999998099, 676.5203681218851, -1259.1392167224028,
    771.3234287776531, -176.6150291621406, 12.507343278686905,
    -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const z = x - 1;
  let acc = c[0] as number;
  for (let i = 1; i < c.length; i++) acc += (c[i] as number) / (z + i);
  const t = z + c.length - 1.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t
    + Math.log(acc);
}

/** 正则化下不完全伽马 P(a,x)，a>0、x>=0。 */
function gammaP(a: number, x: number): number {
  if (x === 0) return 0;
  if (x < a + 1) {
    // 级数展开。
    let ap = a;
    let sum = 1 / a;
    let delta = sum;
    for (let n = 0; n < 1000; n++) {
      ap += 1;
      delta *= x / ap;
      sum += delta;
      if (Math.abs(delta) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  return 1 - gammaQ(a, x);
}

/** 正则化上不完全伽马 Q(a,x)=1-P(a,x)，连分式（Lentz）。 */
function gammaQ(a: number, x: number): number {
  if (x === 0) return 1;
  if (x < a + 1) return 1 - gammaP(a, x);
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

/** 正则化不完全贝塔 I_x(a,b)，连分式（Lentz）。 */
function betaI(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b)
    + a * Math.log(x) + b * Math.log(1 - x),
  );
  const contFrac = (aa: number, bb: number, xx: number): number => {
    const tiny = 1e-300;
    const qab = aa + bb;
    const qap = aa + 1;
    const qam = aa - 1;
    let c = 1;
    let d = 1 - (qab * xx) / qap;
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 1000; m++) {
      const m2 = 2 * m;
      let aaTerm = (m * (bb - m) * xx) / ((qam + m2) * (aa + m2));
      d = 1 + aaTerm * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aaTerm / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      h *= d * c;
      aaTerm = (-(aa + m) * (qab + m) * xx) / ((aa + m2) * (qap + m2));
      d = 1 + aaTerm * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aaTerm / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      const delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 1e-15) break;
    }
    return h;
  };
  if (x < (a + 1) / (a + b + 2)) return (bt * contFrac(a, b, x)) / a;
  return 1 - (bt * contFrac(b, a, 1 - x)) / b;
}

function normPdf(z: number): number {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

function normCdf(z: number): number {
  // Φ(z) = 0.5·(1+erf(z/√2))，erf 经 P(1/2, z²/2)；
  // 负侧用 Q 避免相消。
  const t = 0.5 * z * z;
  return z >= 0 ? 0.5 * (1 + gammaP(0.5, t)) : 0.5 * gammaQ(0.5, t);
}

function normInv(p: number): number {
  // Acklam 有理逼近 + 两步 Halley 精修。
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const pLow = 0.02425;
  let z: number;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    z = (((((c[0] as number) * q + (c[1] as number)) * q + (c[2] as number)) * q
      + (c[3] as number)) * q + (c[4] as number)) * q + (c[5] as number);
    z /= ((((d[0] as number) * q + (d[1] as number)) * q + (d[2] as number)) * q
      + (d[3] as number)) * q + 1;
  } else if (p <= 1 - pLow) {
    const q = p - 0.5;
    const r = q * q;
    z = ((((((a[0] as number) * r + (a[1] as number)) * r + (a[2] as number)) * r
      + (a[3] as number)) * r + (a[4] as number)) * r + (a[5] as number)) * q;
    z /= (((((b[0] as number) * r + (b[1] as number)) * r + (b[2] as number)) * r
      + (b[3] as number)) * r + (b[4] as number)) * r + 1;
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    z = (((((c[0] as number) * q + (c[1] as number)) * q + (c[2] as number)) * q
      + (c[3] as number)) * q + (c[4] as number)) * q + (c[5] as number);
    z = -z / ((((d[0] as number) * q + (d[1] as number)) * q + (d[2] as number)) * q
      + (d[3] as number)) * q + 1;
  }
  for (let i = 0; i < 2; i++) {
    const err = normCdf(z) - p;
    const u = err / normPdf(z);
    z -= u / (1 + 0.5 * z * u);
  }
  return z;
}

/** 对单调递增 CDF 二分求逆，[lo,hi] 须夹住 p。 */
function invertCdf(
  cdf: (x: number) => number, p: number, lo: number, hi: number,
): number {
  for (let i = 0; i < 200; i++) {
    const mid = lo + (hi - lo) / 2;
    if (mid === lo || mid === hi) break;
    if (cdf(mid) < p) lo = mid;
    else hi = mid;
  }
  return lo + (hi - lo) / 2;
}

/** 非负支撑分布的逆：上界指数扩张后二分。 */
function invertCdfNonNeg(cdf: (x: number) => number, p: number): number {
  let hi = 1;
  while (cdf(hi) < p && hi < 1e308) hi *= 2;
  return invertCdf(cdf, p, 0, hi);
}

function tCdf(t: number, df: number): number {
  const ib = betaI(df / (df + t * t), df / 2, 0.5);
  return t >= 0 ? 1 - 0.5 * ib : 0.5 * ib;
}

/** T.INV.2T 的数值核心：双尾概率 p 对应的正临界值。 */
function tInv2T(p: number, df: number): number {
  if (p === 1) return 0;
  return invertCdfNonNeg((t) => tCdf(t, df), 1 - p / 2);
}

function logChoose(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/**
 * 超几何分布（第 377 批）：总体 pop、成功 popS、抽样 sample。
 * PMF 经 logChoose；CDF 从众数（或 x）锚点用递推向两边求和，
 * 避开远尾 PMF 下溢后递推全零。求和项数设上限明示，
 * 不对超大样本静默近似。
 */
function hypergeomPmf(
  k: number, sample: number, popS: number, pop: number,
): number {
  const lo = Math.max(0, sample - (pop - popS));
  const hi = Math.min(sample, popS);
  if (k < lo || k > hi) return 0;
  return Math.exp(
    logChoose(popS, k) + logChoose(pop - popS, sample - k)
    - logChoose(pop, sample),
  );
}

function hypergeomCdf(
  x: number, sample: number, popS: number, pop: number,
): number {
  const lo = Math.max(0, sample - (pop - popS));
  const hi = Math.min(sample, popS);
  if (x < lo) return 0;
  if (x >= hi) return 1;
  if (x - lo + 1 > 5_000_000) {
    throw new CalcError(
      "#NUM!",
      `HYPGEOM.DIST 累积求和项数超过上限 5000000（${x - lo + 1} 项），明示不支持`,
    );
  }
  const mode = Math.floor(((sample + 1) * (popS + 1)) / (pop + 2));
  const anchor = Math.min(Math.max(mode, lo), x);
  let sum = hypergeomPmf(anchor, sample, popS, pop);
  let pmf = sum;
  for (let k = anchor; k > lo; k--) {
    // P(k-1)/P(k) = k·(pop-popS-sample+k) / ((popS-k+1)·(sample-k+1))
    pmf *= (k * (pop - popS - sample + k))
      / ((popS - k + 1) * (sample - k + 1));
    sum += pmf;
  }
  pmf = hypergeomPmf(anchor, sample, popS, pop);
  for (let k = anchor; k < x; k++) {
    // P(k+1)/P(k) = (popS-k)·(sample-k) / ((k+1)·(pop-popS-sample+k+1))
    pmf *= ((popS - k) * (sample - k))
      / ((k + 1) * (pop - popS - sample + k + 1));
    sum += pmf;
  }
  return Math.min(sum, 1);
}

function evalDist(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  const num = (i: number): number => numArg(wb, sheet, args[i] as Ast, name);
  const int = (i: number): number => intArg(wb, sheet, args[i] as Ast, name);
  const cum = (i: number): boolean =>
    toBool(scalar(evalAst(wb, sheet, args[i] as Ast), `${name} cumulative 参数`));
  const numErr = (detail: string): never => {
    throw new CalcError("#NUM!", detail);
  };
  const prob = (p: number, open: boolean): number => {
    if (open ? p <= 0 || p >= 1 : p < 0 || p > 1) {
      numErr(`${name} 概率须在 ${open ? "0 与 1 之间（不含端点）" : "0–1 之间"}：${p}`);
    }
    return p;
  };
  const dfArg = (i: number): number => {
    const df = int(i);
    if (df < 1) numErr(`${name} 自由度须至少为 1：${df}`);
    return df;
  };
  switch (name) {
    case "NORM.S.DIST":
    case "NORMSDIST": {
      arity(name, args, name === "NORMSDIST" ? 1 : 2, name === "NORMSDIST" ? 1 : 2);
      const z = num(0);
      return finiteResult(name,
        name === "NORMSDIST" || cum(1) ? normCdf(z) : normPdf(z));
    }
    case "NORM.S.INV":
    case "NORMSINV": {
      arity(name, args, 1, 1);
      return finiteResult(name, normInv(prob(num(0), true)));
    }
    case "PHI": {
      arity(name, args, 1, 1);
      return finiteResult(name, normPdf(num(0)));
    }
    case "GAUSS": {
      arity(name, args, 1, 1);
      return finiteResult(name, normCdf(num(0)) - 0.5);
    }
    case "NORM.DIST":
    case "NORMDIST": {
      arity(name, args, 4, 4);
      const [x, mean, sd] = [num(0), num(1), num(2)];
      if (sd <= 0) numErr(`${name} 标准差须为正：${sd}`);
      const z = (x - mean) / sd;
      return finiteResult(name, cum(3) ? normCdf(z) : normPdf(z) / sd);
    }
    case "NORM.INV":
    case "NORMINV": {
      arity(name, args, 3, 3);
      const [p, mean, sd] = [prob(num(0), true), num(1), num(2)];
      if (sd <= 0) numErr(`${name} 标准差须为正：${sd}`);
      return finiteResult(name, mean + sd * normInv(p));
    }
    case "STANDARDIZE": {
      arity(name, args, 3, 3);
      const [x, mean, sd] = [num(0), num(1), num(2)];
      if (sd <= 0) numErr(`${name} 标准差须为正：${sd}`);
      return finiteResult(name, (x - mean) / sd);
    }
    case "T.DIST": {
      arity(name, args, 3, 3);
      const [x, df] = [num(0), dfArg(1)];
      if (cum(2)) return finiteResult(name, tCdf(x, df));
      const pdf = Math.exp(
        logGamma((df + 1) / 2) - logGamma(df / 2)
        - 0.5 * Math.log(df * Math.PI)
        - ((df + 1) / 2) * Math.log(1 + (x * x) / df),
      );
      return finiteResult(name, pdf);
    }
    case "T.DIST.RT": {
      arity(name, args, 2, 2);
      return finiteResult(name, 1 - tCdf(num(0), dfArg(1)));
    }
    case "T.DIST.2T":
    case "TDIST": {
      arity(name, args, name === "TDIST" ? 3 : 2, name === "TDIST" ? 3 : 2);
      const x = num(0);
      const df = dfArg(1);
      if (x < 0) numErr(`${name} x 不能为负：${x}`);
      const twoTail = 2 * (1 - tCdf(x, df));
      if (name === "TDIST") {
        const tails = int(2);
        if (tails !== 1 && tails !== 2) {
          numErr(`TDIST tails 须为 1 或 2：${tails}`);
        }
        return finiteResult(name, tails === 1 ? twoTail / 2 : twoTail);
      }
      return finiteResult(name, twoTail);
    }
    case "T.INV": {
      arity(name, args, 2, 2);
      const p = prob(num(0), true);
      const df = dfArg(1);
      return finiteResult(name, p === 0.5 ? 0
        : p > 0.5
          ? invertCdfNonNeg((t) => tCdf(t, df), p)
          : -invertCdfNonNeg((t) => tCdf(t, df), 1 - p));
    }
    case "T.INV.2T":
    case "TINV": {
      arity(name, args, 2, 2);
      const p = num(0);
      if (p <= 0 || p > 1) numErr(`${name} 概率须在 0 与 1 之间（含 1）：${p}`);
      const df = dfArg(1);
      return finiteResult(name, tInv2T(p, df));
    }
    case "CHISQ.DIST":
    case "CHISQ.DIST.RT":
    case "CHIDIST": {
      arity(name, args, name === "CHISQ.DIST" ? 3 : 2,
        name === "CHISQ.DIST" ? 3 : 2);
      const [x, df] = [num(0), dfArg(1)];
      if (x < 0) numErr(`${name} x 不能为负：${x}`);
      if (name !== "CHISQ.DIST") {
        return finiteResult(name, gammaQ(df / 2, x / 2));
      }
      if (cum(2)) return finiteResult(name, gammaP(df / 2, x / 2));
      if (x === 0) return df === 2 ? 0.5 : df < 2 ? numErr(
        "CHISQ.DIST 自由度小于 2 时 x=0 处密度无界") : 0;
      const pdf = Math.exp(
        (df / 2 - 1) * Math.log(x) - x / 2
        - (df / 2) * Math.log(2) - logGamma(df / 2),
      );
      return finiteResult(name, pdf);
    }
    case "CHISQ.INV":
    case "CHISQ.INV.RT":
    case "CHIINV": {
      arity(name, args, 2, 2);
      const p = prob(num(0), true);
      const df = dfArg(1);
      const leftP = name === "CHISQ.INV" ? p : 1 - p;
      return finiteResult(name,
        invertCdfNonNeg((x) => gammaP(df / 2, x / 2), leftP));
    }
    case "F.DIST":
    case "F.DIST.RT":
    case "FDIST": {
      arity(name, args, name === "F.DIST" ? 4 : 3, name === "F.DIST" ? 4 : 3);
      const [x, d1, d2] = [num(0), dfArg(1), dfArg(2)];
      if (x < 0) numErr(`${name} x 不能为负：${x}`);
      const cdf = betaI((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2);
      if (name !== "F.DIST") return finiteResult(name, 1 - cdf);
      if (cum(3)) return finiteResult(name, cdf);
      if (x === 0) return d1 === 2 ? 1 : d1 < 2 ? numErr(
        "F.DIST 分子自由度小于 2 时 x=0 处密度无界") : 0;
      const pdf = Math.exp(
        logGamma((d1 + d2) / 2) - logGamma(d1 / 2) - logGamma(d2 / 2)
        + (d1 / 2) * Math.log(d1 / d2)
        + (d1 / 2 - 1) * Math.log(x)
        - ((d1 + d2) / 2) * Math.log(1 + (d1 * x) / d2),
      );
      return finiteResult(name, pdf);
    }
    case "F.INV":
    case "F.INV.RT":
    case "FINV": {
      arity(name, args, 3, 3);
      const p = prob(num(0), true);
      const [d1, d2] = [dfArg(1), dfArg(2)];
      const leftP = name === "F.INV" ? p : 1 - p;
      return finiteResult(name, invertCdfNonNeg(
        (x) => betaI((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2), leftP,
      ));
    }
    case "EXPON.DIST":
    case "EXPONDIST": {
      arity(name, args, 3, 3);
      const [x, lambda] = [num(0), num(1)];
      if (x < 0) numErr(`${name} x 不能为负：${x}`);
      if (lambda <= 0) numErr(`${name} lambda 须为正：${lambda}`);
      return finiteResult(name, cum(2)
        ? 1 - Math.exp(-lambda * x)
        : lambda * Math.exp(-lambda * x));
    }
    case "LOGNORM.DIST":
    case "LOGNORMDIST": {
      arity(name, args, name === "LOGNORMDIST" ? 3 : 4,
        name === "LOGNORMDIST" ? 3 : 4);
      const [x, mean, sd] = [num(0), num(1), num(2)];
      if (x <= 0) numErr(`${name} x 须为正：${x}`);
      if (sd <= 0) numErr(`${name} 标准差须为正：${sd}`);
      const z = (Math.log(x) - mean) / sd;
      if (name === "LOGNORMDIST" || cum(3)) {
        return finiteResult(name, normCdf(z));
      }
      return finiteResult(name, normPdf(z) / (x * sd));
    }
    case "LOGNORM.INV":
    case "LOGINV": {
      arity(name, args, 3, 3);
      const [p, mean, sd] = [prob(num(0), true), num(1), num(2)];
      if (sd <= 0) numErr(`${name} 标准差须为正：${sd}`);
      return finiteResult(name, Math.exp(mean + sd * normInv(p)));
    }
    case "GAMMA.DIST":
    case "GAMMADIST": {
      arity(name, args, 4, 4);
      const [x, alpha, beta] = [num(0), num(1), num(2)];
      if (x < 0) numErr(`${name} x 不能为负：${x}`);
      if (alpha <= 0 || beta <= 0) {
        numErr(`${name} alpha/beta 须为正：${alpha}/${beta}`);
      }
      if (cum(3)) return finiteResult(name, gammaP(alpha, x / beta));
      if (x === 0) return alpha === 1 ? 1 / beta : alpha < 1 ? numErr(
        "GAMMA.DIST alpha 小于 1 时 x=0 处密度无界") : 0;
      const pdf = Math.exp(
        (alpha - 1) * Math.log(x) - x / beta
        - alpha * Math.log(beta) - logGamma(alpha),
      );
      return finiteResult(name, pdf);
    }
    case "GAMMA.INV":
    case "GAMMAINV": {
      arity(name, args, 3, 3);
      const [p, alpha, beta] = [prob(num(0), true), num(1), num(2)];
      if (alpha <= 0 || beta <= 0) {
        numErr(`${name} alpha/beta 须为正：${alpha}/${beta}`);
      }
      return finiteResult(name,
        beta * invertCdfNonNeg((x) => gammaP(alpha, x), p));
    }
    case "BETA.DIST":
    case "BETADIST": {
      arity(name, args, name === "BETADIST" ? 3 : 4, 6);
      const [x, alpha, beta] = [num(0), num(1), num(2)];
      if (alpha <= 0 || beta <= 0) {
        numErr(`${name} alpha/beta 须为正：${alpha}/${beta}`);
      }
      const base = name === "BETADIST" ? 3 : 4;
      const lo = args.length > base ? num(base) : 0;
      const hi = args.length > base + 1 ? num(base + 1) : 1;
      if (lo >= hi) numErr(`${name} 下界须小于上界：${lo}/${hi}`);
      if (x < lo || x > hi) {
        numErr(`${name} x 须在 ${lo}–${hi} 之间：${x}`);
      }
      const y = (x - lo) / (hi - lo);
      if (name === "BETADIST" || cum(3)) {
        return finiteResult(name, betaI(y, alpha, beta));
      }
      if (y === 0 || y === 1) {
        const shape = y === 0 ? alpha : beta;
        return shape === 1 ? 1 / (hi - lo) : shape < 1 ? numErr(
          "BETA.DIST 端点处密度无界（形状参数小于 1）") : 0;
      }
      const pdf = Math.exp(
        (alpha - 1) * Math.log(y) + (beta - 1) * Math.log(1 - y)
        - (logGamma(alpha) + logGamma(beta) - logGamma(alpha + beta)),
      ) / (hi - lo);
      return finiteResult(name, pdf);
    }
    case "BETA.INV":
    case "BETAINV": {
      arity(name, args, 3, 5);
      const [p, alpha, beta] = [prob(num(0), true), num(1), num(2)];
      if (alpha <= 0 || beta <= 0) {
        numErr(`${name} alpha/beta 须为正：${alpha}/${beta}`);
      }
      const lo = args.length > 3 ? num(3) : 0;
      const hi = args.length > 4 ? num(4) : 1;
      if (lo >= hi) numErr(`${name} 下界须小于上界：${lo}/${hi}`);
      const y = invertCdf((v) => betaI(v, alpha, beta), p, 0, 1);
      return finiteResult(name, lo + y * (hi - lo));
    }
    case "WEIBULL.DIST":
    case "WEIBULL": {
      arity(name, args, 4, 4);
      const [x, alpha, beta] = [num(0), num(1), num(2)];
      if (x < 0) numErr(`${name} x 不能为负：${x}`);
      if (alpha <= 0 || beta <= 0) {
        numErr(`${name} alpha/beta 须为正：${alpha}/${beta}`);
      }
      const t = (x / beta) ** alpha;
      if (cum(3)) return finiteResult(name, 1 - Math.exp(-t));
      if (x === 0) return alpha === 1 ? 1 / beta : alpha < 1 ? numErr(
        "WEIBULL.DIST alpha 小于 1 时 x=0 处密度无界") : 0;
      return finiteResult(name,
        (alpha / beta) * (x / beta) ** (alpha - 1) * Math.exp(-t));
    }
    case "BINOM.DIST":
    case "BINOMDIST": {
      arity(name, args, 4, 4);
      const [k, n, p] = [int(0), int(1), prob(num(2), false)];
      if (n < 0) numErr(`${name} 试验次数不能为负：${n}`);
      if (k < 0 || k > n) numErr(`${name} 成功次数须在 0–${n} 之间：${k}`);
      if (cum(3)) {
        if (k >= n) return 1;
        return finiteResult(name, betaI(1 - p, n - k, k + 1));
      }
      const pmf = Math.exp(
        logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1)
        + (k === 0 ? 0 : k * Math.log(p))
        + (k === n ? 0 : (n - k) * Math.log(1 - p)),
      );
      return finiteResult(name, p === 0 && k > 0 || p === 1 && k < n ? 0 : pmf);
    }
    case "BINOM.INV":
    case "CRITBINOM": {
      arity(name, args, 3, 3);
      const [n, p, alpha] = [int(0), prob(num(1), false), prob(num(2), false)];
      if (n < 0) numErr(`${name} 试验次数不能为负：${n}`);
      // 最小的 k 使 P(X<=k) >= alpha（Excel 口径）。
      let lo = 0;
      let hi = n;
      const cdfAt = (k: number): number =>
        k >= n ? 1 : betaI(1 - p, n - k, k + 1);
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        // alpha 恰等某 CDF 值时浮点误差不应把 k 推高一格。
        if (cdfAt(mid) >= alpha - 1e-12) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    }
    case "POISSON.DIST":
    case "POISSON": {
      arity(name, args, 3, 3);
      const [k, mean] = [int(0), num(1)];
      if (k < 0) numErr(`${name} 事件数不能为负：${k}`);
      if (mean < 0) numErr(`${name} 均值不能为负：${mean}`);
      if (cum(2)) {
        return finiteResult(name, mean === 0 ? 1 : gammaQ(k + 1, mean));
      }
      if (mean === 0) return k === 0 ? 1 : 0;
      return finiteResult(name, Math.exp(
        k * Math.log(mean) - mean - logGamma(k + 1),
      ));
    }
    case "NEGBINOM.DIST":
    case "NEGBINOMDIST": {
      arity(name, args, name === "NEGBINOMDIST" ? 3 : 4,
        name === "NEGBINOMDIST" ? 3 : 4);
      const [x, r, p] = [int(0), int(1), prob(num(2), false)];
      if (x < 0) numErr(`${name} 失败次数不能为负：${x}`);
      if (r < 1) numErr(`${name} 成功次数须至少为 1：${r}`);
      if (name === "NEGBINOM.DIST" && cum(3)) {
        return finiteResult(name, betaI(p, r, x + 1));
      }
      if (p === 0) return 0;
      if (p === 1) return x === 0 ? 1 : 0;
      const pmf = Math.exp(
        logGamma(x + r) - logGamma(r) - logGamma(x + 1)
        + r * Math.log(p) + (x === 0 ? 0 : x * Math.log(1 - p)),
      );
      return finiteResult(name, Math.min(pmf, 1));
    }
    case "HYPGEOM.DIST":
    case "HYPGEOMDIST": {
      arity(name, args, name === "HYPGEOMDIST" ? 4 : 5,
        name === "HYPGEOMDIST" ? 4 : 5);
      const [x, sample, popS, pop] = [int(0), int(1), int(2), int(3)];
      if (pop < 1) numErr(`${name} 总体大小须至少为 1：${pop}`);
      if (sample < 1 || sample > pop) {
        numErr(`${name} 样本大小须在 1–${pop} 之间：${sample}`);
      }
      if (popS < 1 || popS > pop) {
        numErr(`${name} 总体成功次数须在 1–${pop} 之间：${popS}`);
      }
      if (x < 0 || x > Math.min(sample, popS)) {
        numErr(`${name} 样本成功次数须在 0–${Math.min(sample, popS)} 之间：${x}`);
      }
      return finiteResult(name, name === "HYPGEOM.DIST" && cum(4)
        ? hypergeomCdf(x, sample, popS, pop)
        : hypergeomPmf(x, sample, popS, pop));
    }
    case "BINOM.DIST.RANGE": {
      arity(name, args, 3, 4);
      const [n, p, s] = [int(0), prob(num(1), false), int(2)];
      const s2 = args.length === 4 ? int(3) : s;
      if (n < 0) numErr(`${name} 试验次数不能为负：${n}`);
      if (s < 0 || s > n) numErr(`${name} 成功次数须在 0–${n} 之间：${s}`);
      if (s2 < s || s2 > n) {
        numErr(`${name} 成功次数上限须在 ${s}–${n} 之间：${s2}`);
      }
      const cdfAt = (k: number): number =>
        k < 0 ? 0 : k >= n ? 1 : betaI(1 - p, n - k, k + 1);
      return finiteResult(name, cdfAt(s2) - cdfAt(s - 1));
    }
    case "CONFIDENCE.NORM":
    case "CONFIDENCE.T":
    case "CONFIDENCE": {
      arity(name, args, 3, 3);
      const [alpha, sd, size] = [prob(num(0), true), num(1), int(2)];
      if (sd <= 0) numErr(`${name} 标准差须为正：${sd}`);
      if (name === "CONFIDENCE.T") {
        if (size < 2) numErr(`${name} 样本大小须至少为 2：${size}`);
        return finiteResult(name,
          (tInv2T(alpha, size - 1) * sd) / Math.sqrt(size));
      }
      if (size < 1) numErr(`${name} 样本大小须至少为 1：${size}`);
      return finiteResult(name,
        (normInv(1 - alpha / 2) * sd) / Math.sqrt(size));
    }
    case "GAMMA": {
      arity(name, args, 1, 1);
      const x = num(0);
      if (x <= 0 && Number.isInteger(x)) {
        numErr(`GAMMA 在非正整数处无定义：${x}`);
      }
      // 负非整数经反射公式 Γ(x)=π/(sin(πx)·Γ(1-x))。
      const v = x > 0
        ? Math.exp(logGamma(x))
        : Math.PI / (Math.sin(Math.PI * x) * Math.exp(logGamma(1 - x)));
      return finiteResult(name, v);
    }
    case "GAMMALN":
    case "GAMMALN.PRECISE": {
      arity(name, args, 1, 1);
      const x = num(0);
      if (x <= 0) numErr(`${name} 参数须为正：${x}`);
      return finiteResult(name, logGamma(x));
    }
    case "FISHER": {
      arity(name, args, 1, 1);
      const x = num(0);
      if (x <= -1 || x >= 1) numErr(`FISHER 参数须在 -1 与 1 之间：${x}`);
      return finiteResult(name, Math.atanh(x));
    }
    case "FISHERINV": {
      arity(name, args, 1, 1);
      return finiteResult(name, Math.tanh(num(0)));
    }
    case "Z.TEST":
    case "ZTEST": {
      arity(name, args, 2, 3);
      const nums = collectNumbers(wb, sheet, [args[0] as Ast], name);
      if (nums.length === 0) {
        throw new CalcError("#N/A", `${name} 数组没有数值`);
      }
      const x = num(1);
      let sigma: number;
      if (args.length === 3) {
        sigma = num(2);
        if (sigma <= 0) numErr(`${name} sigma 须为正：${sigma}`);
      } else {
        if (nums.length < 2) {
          throw new CalcError("#DIV/0!", `${name} 省略 sigma 时至少需要 2 个数值`);
        }
        sigma = Math.sqrt(devSqOf(nums) / (nums.length - 1));
        if (sigma === 0) {
          throw new CalcError("#DIV/0!", `${name} 数组数值全部相同`);
        }
      }
      const z = (meanOf(nums) - x) / (sigma / Math.sqrt(nums.length));
      return finiteResult(name, 1 - normCdf(z));
    }
    case "T.TEST":
    case "TTEST": {
      arity(name, args, 4, 4);
      const tails = int(2);
      const type = int(3);
      if (tails !== 1 && tails !== 2) {
        numErr(`${name} tails 须为 1 或 2：${tails}`);
      }
      if (type < 1 || type > 3) numErr(`${name} type 须为 1、2 或 3：${type}`);
      let t: number;
      let df: number;
      if (type === 1) {
        const { xs, ys } = pairedNumbers(
          wb, sheet, args[0] as Ast, args[1] as Ast, name,
        );
        if (xs.length < 2) {
          throw new CalcError("#DIV/0!", `${name} 配对检验至少需要 2 对数值`);
        }
        const diffs = xs.map((v, i) => v - (ys[i] as number));
        const dev = devSqOf(diffs);
        if (dev === 0) {
          throw new CalcError("#DIV/0!", `${name} 配对差值全部相同`);
        }
        t = meanOf(diffs)
          / Math.sqrt(dev / (diffs.length - 1) / diffs.length);
        df = diffs.length - 1;
      } else {
        const a = collectNumbers(wb, sheet, [args[0] as Ast], name);
        const b = collectNumbers(wb, sheet, [args[1] as Ast], name);
        if (a.length < 2 || b.length < 2) {
          throw new CalcError("#DIV/0!", `${name} 两组各至少需要 2 个数值`);
        }
        const varA = devSqOf(a) / (a.length - 1);
        const varB = devSqOf(b) / (b.length - 1);
        if (type === 2) {
          const pooled = ((a.length - 1) * varA + (b.length - 1) * varB)
            / (a.length + b.length - 2);
          if (pooled === 0) {
            throw new CalcError("#DIV/0!", `${name} 两组数值各自全部相同`);
          }
          t = (meanOf(a) - meanOf(b))
            / Math.sqrt(pooled * (1 / a.length + 1 / b.length));
          df = a.length + b.length - 2;
        } else {
          const seA = varA / a.length;
          const seB = varB / b.length;
          if (seA + seB === 0) {
            throw new CalcError("#DIV/0!", `${name} 两组数值各自全部相同`);
          }
          t = (meanOf(a) - meanOf(b)) / Math.sqrt(seA + seB);
          // Welch 自由度不取整（T.TEST 口径，与分析工具包不同）。
          df = (seA + seB) ** 2
            / (seA ** 2 / (a.length - 1) + seB ** 2 / (b.length - 1));
        }
      }
      const twoTail = 2 * (1 - tCdf(Math.abs(t), df));
      return finiteResult(name, tails === 1 ? twoTail / 2 : twoTail);
    }
    case "F.TEST":
    case "FTEST": {
      arity(name, args, 2, 2);
      const a = collectNumbers(wb, sheet, [args[0] as Ast], name);
      const b = collectNumbers(wb, sheet, [args[1] as Ast], name);
      if (a.length < 2 || b.length < 2) {
        throw new CalcError("#DIV/0!", `${name} 两组各至少需要 2 个数值`);
      }
      const varA = devSqOf(a) / (a.length - 1);
      const varB = devSqOf(b) / (b.length - 1);
      if (varA === 0 && varB === 0) {
        throw new CalcError("#DIV/0!", `${name} 两组数值各自全部相同`);
      }
      if (varA === 0 || varB === 0) return 0;
      const f = varA / varB;
      const d1 = a.length - 1;
      const d2 = b.length - 1;
      const cdf = betaI((d1 * f) / (d1 * f + d2), d1 / 2, d2 / 2);
      return finiteResult(name, Math.min(2 * Math.min(cdf, 1 - cdf), 1));
    }
    case "CHISQ.TEST":
    case "CHITEST": {
      arity(name, args, 2, 2);
      const gridOf = (arg: Ast): RangeGrid =>
        arg.k === "ref" || arg.k === "range" || arg.k === "name" || arg.k === "tref" || arg.k === "array" || arg.k === "union" || arg.k === "intersect" || arg.k === "binary" || arg.k === "unary" || arg.k === "call"
          ? gridArg(wb, sheet, arg, name)
          : {
            values: [scalar(evalAst(wb, sheet, arg), `${name} 参数`)],
            rows: 1, cols: 1,
          };
      const actual = gridOf(args[0] as Ast);
      const expected = gridOf(args[1] as Ast);
      if (actual.rows !== expected.rows || actual.cols !== expected.cols) {
        throw new CalcError(
          "#N/A",
          `${name} 两区域尺寸须一致（${actual.rows}×${actual.cols} 与 ${expected.rows}×${expected.cols}）`,
        );
      }
      const df = (actual.rows - 1) * (actual.cols - 1);
      if (df < 1) numErr(`${name} 至少需要 2 行 2 列（自由度 ${df}）`);
      let stat = 0;
      let pairs = 0;
      for (let i = 0; i < actual.values.length; i++) {
        const av = actual.values[i];
        const ev = expected.values[i];
        if (typeof av !== "number" || typeof ev !== "number") continue;
        if (ev === 0) {
          throw new CalcError("#DIV/0!", `${name} 期望值不能为 0`);
        }
        if (ev < 0) numErr(`${name} 期望值不能为负：${ev}`);
        stat += ((av - ev) ** 2) / ev;
        pairs++;
      }
      if (pairs === 0) {
        throw new CalcError("#N/A", `${name} 没有成对数值`);
      }
      return finiteResult(name, gammaQ(df / 2, stat / 2));
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

function evalStats(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  switch (name) {
    case "PRODUCT": {
      const nums = statsNumbers(wb, sheet, args, name);
      if (nums.length === 0) return 0;
      return finiteResult(name, nums.reduce((a, b) => a * b, 1));
    }
    case "SUMSQ": {
      const nums = statsNumbers(wb, sheet, args, name);
      return finiteResult(name, nums.reduce((a, b) => a + b * b, 0));
    }
    case "SUMPRODUCT": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const grids = args.map((arg) => {
        if (arg.k === "ref" || arg.k === "range" || arg.k === "name" || arg.k === "tref" || arg.k === "array" || arg.k === "union" || arg.k === "intersect" || arg.k === "binary" || arg.k === "unary" || arg.k === "call") {
          return gridArg(wb, sheet, arg, name);
        }
        return {
          values: [numArg(wb, sheet, arg, name)] as SheetValue[],
          rows: 1, cols: 1,
        };
      });
      // 整列/整行只展开到各表已用范围：同向整列（行）之间
      // 短的一边补空格对齐（范围外本就是空格），其余尺寸
      // 不一致明示 #VALUE!（Excel 同）。
      const pad = (g: RangeGrid, rows: number, cols: number): RangeGrid => {
        if (g.rows === rows && g.cols === cols) return g;
        const values: SheetValue[] = [];
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            values.push(r < g.rows && c < g.cols
              ? (g.values[r * g.cols + c] as SheetValue) : null);
          }
        }
        return { values, rows, cols };
      };
      let aligned = grids;
      if (grids.every((g) => g.wholeCol)) {
        const rows = Math.max(...grids.map((g) => g.rows));
        aligned = grids.map((g) => pad(g, rows, g.cols));
      } else if (grids.every((g) => g.wholeRow)) {
        const cols = Math.max(...grids.map((g) => g.cols));
        aligned = grids.map((g) => pad(g, g.rows, cols));
      }
      const first = aligned[0] as RangeGrid;
      for (const g of aligned) {
        if (g.rows !== first.rows || g.cols !== first.cols) {
          throw new CalcError(
            "#VALUE!",
            `SUMPRODUCT 各区域尺寸须一致（${first.rows}×${first.cols} 与 ${g.rows}×${g.cols}）`,
          );
        }
      }
      let total = 0;
      for (let i = 0; i < first.values.length; i++) {
        let prod = 1;
        for (const g of aligned) {
          const v = g.values[i];
          prod *= typeof v === "number" ? v : 0;
        }
        total += prod;
      }
      return finiteResult(name, total);
    }
    case "MEDIAN": {
      const nums = statsNumbers(wb, sheet, args, name);
      if (nums.length === 0) {
        throw new CalcError("#NUM!", "MEDIAN 没有可取中位数的数值");
      }
      const s = sortedCopy(nums);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 === 1
        ? (s[mid] as number)
        : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
    }
    case "MODE":
    case "MODE.SNGL": {
      const nums = statsNumbers(wb, sheet, args, name);
      // 并列众数取最先出现者（Excel 口径）；无重复值 #N/A。
      const counts = new Map<number, number>();
      let best: number | null = null;
      let bestCount = 1;
      for (const n of nums) {
        const c = (counts.get(n) ?? 0) + 1;
        counts.set(n, c);
        if (c > bestCount) { best = n; bestCount = c; }
      }
      if (best === null) throw new CalcError("#N/A", `${name} 没有重复出现的数值`);
      return best;
    }
    case "STDEV":
    case "STDEV.S":
    case "STDEVP":
    case "STDEV.P":
    case "VAR":
    case "VAR.S":
    case "VARP":
    case "VAR.P": {
      const nums = statsNumbers(wb, sheet, args, name);
      const sample = name === "STDEV" || name === "STDEV.S"
        || name === "VAR" || name === "VAR.S";
      if (nums.length === 0 || (sample && nums.length < 2)) {
        throw new CalcError(
          "#DIV/0!",
          sample ? `${name} 样本至少需要 2 个数值` : `${name} 没有数值`,
        );
      }
      const variance = devSqOf(nums) / (sample ? nums.length - 1 : nums.length);
      return finiteResult(
        name, name.startsWith("STDEV") ? Math.sqrt(variance) : variance,
      );
    }
    case "DEVSQ": {
      const nums = statsNumbers(wb, sheet, args, name);
      if (nums.length === 0) throw new CalcError("#NUM!", "DEVSQ 没有数值");
      return finiteResult(name, devSqOf(nums));
    }
    case "AVEDEV": {
      const nums = statsNumbers(wb, sheet, args, name);
      if (nums.length === 0) throw new CalcError("#NUM!", "AVEDEV 没有数值");
      const m = meanOf(nums);
      return nums.reduce((a, b) => a + Math.abs(b - m), 0) / nums.length;
    }
    case "GEOMEAN":
    case "HARMEAN": {
      const nums = statsNumbers(wb, sheet, args, name);
      if (nums.length === 0 || nums.some((n) => n <= 0)) {
        throw new CalcError("#NUM!", `${name} 需要全部为正的数值`);
      }
      return finiteResult(name, name === "GEOMEAN"
        ? Math.exp(meanOf(nums.map((n) => Math.log(n))))
        : nums.length / nums.reduce((a, b) => a + 1 / b, 0));
    }
    case "TRIMMEAN": {
      arity(name, args, 2, 2);
      const nums = collectNumbers(wb, sheet, [args[0] as Ast], name);
      const percent = numArg(wb, sheet, args[1] as Ast, name);
      if (percent < 0 || percent > 1) {
        throw new CalcError("#NUM!", `TRIMMEAN 百分比须在 0–1 之间：${percent}`);
      }
      if (nums.length === 0) throw new CalcError("#NUM!", "TRIMMEAN 没有数值");
      // 剔除总数向下取到偶数（两端各半，Excel 口径）。
      const exclude = Math.floor((nums.length * percent) / 2) * 2;
      const kept = sortedCopy(nums).slice(exclude / 2, nums.length - exclude / 2);
      if (kept.length === 0) {
        throw new CalcError("#NUM!", "TRIMMEAN 剔除后没有剩余数值");
      }
      return meanOf(kept);
    }
    case "LARGE":
    case "SMALL": {
      arity(name, args, 2, 2);
      const nums = collectNumbers(wb, sheet, [args[0] as Ast], name);
      const k = intArg(wb, sheet, args[1] as Ast, name);
      if (k < 1 || k > nums.length) {
        throw new CalcError("#NUM!", `${name} 名次 ${k} 超出数值个数 ${nums.length}`);
      }
      const s = sortedCopy(nums);
      return name === "LARGE" ? (s[s.length - k] as number) : (s[k - 1] as number);
    }
    case "PERCENTILE":
    case "PERCENTILE.INC":
    case "PERCENTILE.EXC":
    case "QUARTILE":
    case "QUARTILE.INC":
    case "QUARTILE.EXC": {
      arity(name, args, 2, 2);
      const nums = collectNumbers(wb, sheet, [args[0] as Ast], name);
      if (nums.length === 0) throw new CalcError("#NUM!", `${name} 没有数值`);
      const exc = name.endsWith(".EXC");
      let k: number;
      if (name.startsWith("QUARTILE")) {
        const quart = intArg(wb, sheet, args[1] as Ast, name);
        if (quart < (exc ? 1 : 0) || quart > (exc ? 3 : 4)) {
          throw new CalcError(
            "#NUM!", `${name} 四分位须在 ${exc ? "1–3" : "0–4"} 之间：${quart}`,
          );
        }
        k = quart / 4;
      } else {
        k = numArg(wb, sheet, args[1] as Ast, name);
      }
      const s = sortedCopy(nums);
      if (exc) {
        if (k <= 0 || k >= 1) {
          throw new CalcError("#NUM!", `${name} 百分比须在 0 与 1 之间（不含端点）：${k}`);
        }
        const rank = k * (s.length + 1);
        if (rank < 1 || rank > s.length) {
          throw new CalcError("#NUM!", `${name} 百分比 ${k} 对 ${s.length} 个数值越界`);
        }
        return percentileAt(s, rank);
      }
      if (k < 0 || k > 1) {
        throw new CalcError("#NUM!", `${name} 百分比须在 0–1 之间：${k}`);
      }
      return percentileAt(s, 1 + k * (s.length - 1));
    }
    case "RANK":
    case "RANK.EQ":
    case "RANK.AVG": {
      arity(name, args, 2, 3);
      const x = numArg(wb, sheet, args[0] as Ast, name);
      const nums = collectNumbers(wb, sheet, [args[1] as Ast], name);
      const ascending = args.length === 3
        && numArg(wb, sheet, args[2] as Ast, name) !== 0;
      // 名次不要求 x 在区域内（Excel 按位置排名）。
      const better = nums.filter((n) => (ascending ? n < x : n > x)).length;
      if (name !== "RANK.AVG") return better + 1;
      const ties = nums.filter((n) => n === x).length;
      return ties === 0 ? better + 1 : better + (ties + 1) / 2;
    }
    case "SKEW":
    case "KURT": {
      const nums = statsNumbers(wb, sheet, args, name);
      const n = nums.length;
      const min = name === "SKEW" ? 3 : 4;
      if (n < min) {
        throw new CalcError("#DIV/0!", `${name} 至少需要 ${min} 个数值`);
      }
      const m = meanOf(nums);
      const devSq = devSqOf(nums);
      if (devSq === 0) throw new CalcError("#DIV/0!", `${name} 数值全部相同`);
      const s = Math.sqrt(devSq / (n - 1));
      if (name === "SKEW") {
        const cube = nums.reduce((a, b) => a + ((b - m) / s) ** 3, 0);
        return finiteResult(name, (n / ((n - 1) * (n - 2))) * cube);
      }
      const fourth = nums.reduce((a, b) => a + ((b - m) / s) ** 4, 0);
      return finiteResult(name,
        ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * fourth
        - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3)));
    }
    case "AVERAGEA":
    case "MINA":
    case "MAXA":
    case "STDEVA":
    case "STDEVPA":
    case "VARA":
    case "VARPA": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const nums = collectNumbersA(wb, sheet, args, name);
      if (name === "AVERAGEA") {
        if (nums.length === 0) {
          throw new CalcError("#DIV/0!", "AVERAGEA 没有可平均的值");
        }
        return meanOf(nums);
      }
      if (name === "MINA" || name === "MAXA") {
        if (nums.length === 0) return 0;
        return name === "MINA" ? Math.min(...nums) : Math.max(...nums);
      }
      const sample = name === "STDEVA" || name === "VARA";
      if (nums.length === 0 || (sample && nums.length < 2)) {
        throw new CalcError(
          "#DIV/0!",
          sample ? `${name} 样本至少需要 2 个值` : `${name} 没有值`,
        );
      }
      const variance = devSqOf(nums) / (sample ? nums.length - 1 : nums.length);
      return finiteResult(
        name, name.startsWith("STDEV") ? Math.sqrt(variance) : variance,
      );
    }
    case "PERCENTRANK":
    case "PERCENTRANK.INC":
    case "PERCENTRANK.EXC": {
      arity(name, args, 2, 3);
      const nums = collectNumbers(wb, sheet, [args[0] as Ast], name);
      if (nums.length === 0) throw new CalcError("#NUM!", `${name} 没有数值`);
      const x = numArg(wb, sheet, args[1] as Ast, name);
      const significance = args.length === 3
        ? intArg(wb, sheet, args[2] as Ast, name) : 3;
      if (significance < 1) {
        throw new CalcError("#NUM!", `${name} 有效位数须至少为 1：${significance}`);
      }
      const s = sortedCopy(nums);
      const lo = s[0] as number;
      const hi = s[s.length - 1] as number;
      if (x < lo || x > hi) {
        throw new CalcError("#N/A", `${name} 值 ${x} 不在区域数值范围内`);
      }
      // 名次（1 起，实数）：x 在两值之间按线性插值，恰等
      // 重复值取首个位置（count-below 口径）。
      let rank: number;
      const below = s.filter((n) => n < x).length;
      if (below >= s.length || (s[below] as number) === x) {
        rank = below + 1;
      } else {
        const lowVal = s[below - 1] as number;
        const highVal = s[below] as number;
        rank = below + (x - lowVal) / (highVal - lowVal);
      }
      const exc = name.endsWith(".EXC");
      if (!exc && s.length === 1) {
        throw new CalcError("#DIV/0!", `${name} 只有一个数值，名次分母为零`);
      }
      const value = exc
        ? rank / (s.length + 1)
        : (rank - 1) / (s.length - 1);
      // significance 是截断位数（Excel 口径，不四舍五入）。
      const factor = 10 ** significance;
      return Math.trunc(value * factor) / factor;
    }
    case "CORREL":
    case "COVAR":
    case "COVARIANCE.P":
    case "COVARIANCE.S": {
      arity(name, args, 2, 2);
      const { xs, ys } = pairedNumbers(
        wb, sheet, args[0] as Ast, args[1] as Ast, name,
      );
      if (xs.length === 0) {
        throw new CalcError("#DIV/0!", `${name} 没有成对数值`);
      }
      const { sxy, sxx, syy } = pairSums(xs, ys);
      if (name === "CORREL") {
        if (sxx === 0 || syy === 0) {
          throw new CalcError("#DIV/0!", "CORREL 一侧数值全部相同");
        }
        return finiteResult(name, sxy / Math.sqrt(sxx * syy));
      }
      if (name === "COVARIANCE.S" && xs.length < 2) {
        throw new CalcError("#DIV/0!", "COVARIANCE.S 样本至少需要 2 对数值");
      }
      return finiteResult(
        name, sxy / (name === "COVARIANCE.S" ? xs.length - 1 : xs.length),
      );
    }
    case "RSQ":
    case "SLOPE":
    case "INTERCEPT":
    case "STEYX":
    case "FORECAST":
    case "FORECAST.LINEAR": {
      const forecast = name.startsWith("FORECAST");
      arity(name, args, forecast ? 3 : 2, forecast ? 3 : 2);
      const yArg = args[forecast ? 1 : 0] as Ast;
      const xArg = args[forecast ? 2 : 1] as Ast;
      const { xs, ys } = pairedNumbers(wb, sheet, xArg, yArg, name);
      if (xs.length === 0) {
        throw new CalcError("#DIV/0!", `${name} 没有成对数值`);
      }
      const { mx, my, sxy, sxx, syy } = pairSums(xs, ys);
      if (name === "RSQ") {
        if (sxx === 0 || syy === 0) {
          throw new CalcError("#DIV/0!", "RSQ 一侧数值全部相同");
        }
        const r = sxy / Math.sqrt(sxx * syy);
        return finiteResult(name, r * r);
      }
      if (sxx === 0) {
        throw new CalcError("#DIV/0!", `${name} 自变量数值全部相同`);
      }
      const slope = sxy / sxx;
      if (name === "SLOPE") return finiteResult(name, slope);
      const intercept = my - slope * mx;
      if (name === "INTERCEPT") return finiteResult(name, intercept);
      if (forecast) {
        const x = numArg(wb, sheet, args[0] as Ast, name);
        return finiteResult(name, intercept + slope * x);
      }
      // STEYX：残差标准误，分母 n-2。
      if (xs.length <= 2) {
        throw new CalcError("#DIV/0!", "STEYX 至少需要 3 对数值");
      }
      const resid = Math.max(syy - slope * sxy, 0);
      return finiteResult(name, Math.sqrt(resid / (xs.length - 2)));
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

/**
 * 财务函数（第 379 批）：年金 PV/FV/PMT/IPMT/PPMT/
 * CUMIPMT/CUMPRINC/NPER/RATE、现金流 NPV/IRR/MIRR/
 * XNPV/XIRR、利率换算 EFFECT/NOMINAL、折旧 SLN/SYD/
 * DDB/DB/VDB、FVSCHEDULE、DOLLARDE/DOLLARFR。此前全回
 * `#NAME?`。口径：nper/per/计数类参数向零截断；type 非零
 * 按期末/期初的期初（1）算；现金流区域内只认数值格
 * （文本/布尔/空格忽略，与 collectNumbers 一致，直接
 * 标量强转）；XNPV/XIRR 的值与日期按位置配对、只认数值
 * 格（空格值按 0、空格日期按序列 0），日期向零截断、
 * 早于首个日期报 `#NUM!`，两区个数不一致 `#VALUE!`。
 * RATE/IRR/XIRR 先按 Excel 口径自 guess 牛顿迭代，不收敛
 * 再在 (-1, ∞) 扫描变号区间二分（多根取扫描首个变号
 * 区间），无根报 `#NUM!` 不猜。债券类见第 381 批
 * evalBonds。
 */
function optNumArg(
  wb: Workbook, sheet: string, args: Ast[], idx: number,
  name: string, fallback: number,
): number {
  const arg = args[idx];
  return arg === undefined ? fallback : numArg(wb, sheet, arg, name);
}

/** type 参数：0 期末、非零期初（缺省 0）。 */
function typeArg(
  wb: Workbook, sheet: string, args: Ast[], idx: number, name: string,
): number {
  return optNumArg(wb, sheet, args, idx, name, 0) !== 0 ? 1 : 0;
}

function pvOf(rate: number, nper: number, pmt: number, fv: number, type: number): number {
  if (rate === 0) return -(fv + pmt * nper);
  const q = 1 + rate;
  return -(fv / q ** nper + pmt * (1 + rate * type) * (1 - q ** -nper) / rate);
}

function fvOf(rate: number, nper: number, pmt: number, pv: number, type: number): number {
  if (rate === 0) return -(pv + pmt * nper);
  const q = 1 + rate;
  return -(pv * q ** nper + pmt * (1 + rate * type) * (q ** nper - 1) / rate);
}

function pmtOf(
  name: string, rate: number, nper: number, pv: number, fv: number, type: number,
): number {
  if (nper === 0) throw new CalcError("#DIV/0!", `${name} 期数不能为 0`);
  if (rate === 0) return -(pv + fv) / nper;
  const q = 1 + rate;
  return -(pv * q ** nper + fv) * rate / ((1 + rate * type) * (q ** nper - 1));
}

/** 付完 m 期后的欠款余额（pv 为正、pmt 为负时为正）。 */
function balanceAfter(
  rate: number, m: number, pmt: number, pv: number, type: number,
): number {
  if (rate === 0) return pv + pmt * m;
  const q = 1 + rate;
  if (type === 0) return pv * q ** m + pmt * (q ** m - 1) / rate;
  if (m === 0) return pv;
  return (pv + pmt) * q ** (m - 1) + pmt * (q ** (m - 1) - 1) / rate;
}

function ipmtOf(
  rate: number, per: number, pmt: number, pv: number, type: number,
): number {
  // 期初付：首期付款在计息前，利息部分为 0。
  if (rate === 0 || (type === 1 && per === 1)) return 0;
  return -rate * balanceAfter(rate, per - 1, pmt, pv, type);
}

/**
 * 解 f(r)=0（r>-1）：先自 guess 牛顿迭代（数值导数），
 * 不收敛再按 (1+r) 几何网格扫描变号区间二分；无根回 null。
 */
function solveRate(f: (r: number) => number, guess: number): number | null {
  let r = guess;
  const fGuessAbs = Math.abs(f(guess));
  for (let i = 0; i < 100; i++) {
    const fr = f(r);
    if (!Number.isFinite(fr)) break;
    if (fr === 0) return r;
    const h = 1e-7 * (1 + Math.abs(r));
    const d = (f(r + h) - f(r - h)) / (2 * h);
    if (!Number.isFinite(d) || d === 0) break;
    let next = r - fr / d;
    if (!Number.isFinite(next)) break;
    if (next <= -1) next = -1 + (r + 1) / 2;
    if (Math.abs(next - r) <= 1e-13 * (1 + Math.abs(r))) {
      // 步长小不等于收敛（导数大时残差仍可很大）：残差
      // 相对 guess 处量级足够小才认，否则转扫描找变号区间。
      const cand = Math.abs(f(next)) <= Math.abs(fr) ? next : r;
      if (Math.abs(f(cand)) <= 1e-9 * (1 + fGuessAbs)) return cand;
      break;
    }
    r = next;
  }
  let prevR = -1 + 1e-9;
  let prevF = f(prevR);
  for (let k = -20; k <= 60; k++) {
    const curR = 1.5 ** k - 1;
    if (curR <= prevR) continue;
    const curF = f(curR);
    if (Number.isFinite(prevF) && Number.isFinite(curF)
      && (prevF === 0 || (prevF < 0) !== (curF < 0))) {
      let lo = prevR;
      let hi = curR;
      let flo = prevF;
      for (let i = 0; i < 200; i++) {
        const mid = (lo + hi) / 2;
        const fm = f(mid);
        if (fm === 0 || hi - lo <= 1e-15 * (1 + Math.abs(mid))) return mid;
        if ((flo < 0) === (fm < 0)) { lo = mid; flo = fm; } else hi = mid;
      }
      return (lo + hi) / 2;
    }
    prevR = curR;
    prevF = curF;
  }
  return null;
}

/** XNPV/XIRR 值与日期配对：只认数值格，个数须一致。 */
function datedCashflows(
  wb: Workbook, sheet: string, name: string, valuesArg: Ast, datesArg: Ast,
): { values: number[]; days: number[] } {
  const valuesGrid = gridArg(wb, sheet, valuesArg, name);
  const datesGrid = gridArg(wb, sheet, datesArg, name);
  if (valuesGrid.values.length !== datesGrid.values.length
    || valuesGrid.values.length === 0) {
    throw new CalcError("#VALUE!", `${name} 值与日期个数不一致`);
  }
  const values: number[] = [];
  const days: number[] = [];
  for (let i = 0; i < valuesGrid.values.length; i++) {
    const v = valuesGrid.values[i] as SheetValue;
    const d = datesGrid.values[i] as SheetValue;
    if (v !== null && typeof v !== "number") {
      throw new CalcError("#VALUE!", `${name} 现金流不是数值：${toText(v)}`);
    }
    if (d !== null && typeof d !== "number") {
      throw new CalcError("#VALUE!", `${name} 日期不是数值序列：${toText(d)}`);
    }
    values.push(v ?? 0);
    days.push(Math.trunc(d ?? 0));
  }
  const first = days[0] as number;
  for (const d of days) {
    if (d < first) throw new CalcError("#NUM!", `${name} 日期早于首个日期`);
  }
  return { values, days: days.map((d) => d - first) };
}

function evalFinance(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  const num = (idx: number) => numArg(wb, sheet, args[idx] as Ast, name);
  const int = (idx: number) => Math.trunc(num(idx));
  switch (name) {
    case "PV": {
      arity(name, args, 3, 5);
      return finiteResult(name, pvOf(
        num(0), int(1), num(2),
        optNumArg(wb, sheet, args, 3, name, 0),
        typeArg(wb, sheet, args, 4, name),
      ));
    }
    case "FV": {
      arity(name, args, 3, 5);
      return finiteResult(name, fvOf(
        num(0), int(1), num(2),
        optNumArg(wb, sheet, args, 3, name, 0),
        typeArg(wb, sheet, args, 4, name),
      ));
    }
    case "PMT": {
      arity(name, args, 3, 5);
      return finiteResult(name, pmtOf(
        name, num(0), int(1), num(2),
        optNumArg(wb, sheet, args, 3, name, 0),
        typeArg(wb, sheet, args, 4, name),
      ));
    }
    case "IPMT":
    case "PPMT": {
      arity(name, args, 4, 6);
      const rate = num(0);
      const per = int(1);
      const nper = int(2);
      const pv = num(3);
      const fv = optNumArg(wb, sheet, args, 4, name, 0);
      const type = typeArg(wb, sheet, args, 5, name);
      if (per < 1 || per > nper) {
        throw new CalcError("#NUM!", `${name} 期次 ${per} 不在 1–${nper} 内`);
      }
      const pmt = pmtOf(name, rate, nper, pv, fv, type);
      const ipmt = ipmtOf(rate, per, pmt, pv, type);
      return finiteResult(name, name === "IPMT" ? ipmt : pmt - ipmt);
    }
    case "CUMIPMT":
    case "CUMPRINC": {
      arity(name, args, 6, 6);
      const rate = num(0);
      const nper = int(1);
      const pv = num(2);
      const start = int(3);
      const end = int(4);
      const type = typeArg(wb, sheet, args, 5, name);
      if (rate <= 0 || nper <= 0 || start < 1 || end < start || end > nper) {
        throw new CalcError("#NUM!", `${name} 参数域外（rate/nper 须为正，1≤start≤end≤nper）`);
      }
      const pmt = pmtOf(name, rate, nper, pv, 0, type);
      const q = 1 + rate;
      // B_m = α·q^m + β（期末）或 α'·q^(m-1) + β（期初，m≥1，
      // 首期利息为 0 不计 m=0）；利息和 = -rate × Σ B_{k-1}。
      const beta = -pmt / rate;
      let sumB: number;
      if (type === 0) {
        const alpha = pv + pmt / rate;
        const count = end - start + 1;
        sumB = alpha * q ** (start - 1) * (q ** count - 1) / rate + beta * count;
      } else {
        const alpha = pv + pmt + pmt / rate;
        const lo = Math.max(start - 1, 1);
        const count = Math.max(end - lo, 0);
        sumB = count === 0 ? 0
          : alpha * q ** (lo - 1) * (q ** count - 1) / rate + beta * count;
      }
      const cumIpmt = -rate * sumB;
      return finiteResult(name, name === "CUMIPMT"
        ? cumIpmt
        : pmt * (end - start + 1) - cumIpmt);
    }
    case "NPER": {
      arity(name, args, 3, 5);
      const rate = num(0);
      const pmt = num(1);
      const pv = num(2);
      const fv = optNumArg(wb, sheet, args, 3, name, 0);
      const type = typeArg(wb, sheet, args, 4, name);
      if (rate === 0) {
        if (pmt === 0) throw new CalcError("#DIV/0!", "NPER 利率与每期付款均为 0");
        return finiteResult(name, -(pv + fv) / pmt);
      }
      if (rate <= -1) throw new CalcError("#NUM!", "NPER 利率须大于 -1");
      const a = pmt * (1 + rate * type);
      const ratio = (a - fv * rate) / (pv * rate + a);
      if (!(ratio > 0)) throw new CalcError("#NUM!", "NPER 无解（对数参数非正）");
      return finiteResult(name, Math.log(ratio) / Math.log(1 + rate));
    }
    case "RATE": {
      arity(name, args, 3, 6);
      const nper = int(0);
      const pmt = num(1);
      const pv = num(2);
      const fv = optNumArg(wb, sheet, args, 3, name, 0);
      const type = typeArg(wb, sheet, args, 4, name);
      const guess = optNumArg(wb, sheet, args, 5, name, 0.1);
      if (nper <= 0) throw new CalcError("#NUM!", "RATE 期数须为正");
      if (guess <= -1) throw new CalcError("#NUM!", "RATE 猜测值须大于 -1");
      const f = (r: number) => r === 0
        ? pv + pmt * nper + fv
        : pv * (1 + r) ** nper
          + pmt * (1 + r * type) * ((1 + r) ** nper - 1) / r + fv;
      const root = solveRate(f, guess);
      if (root === null) throw new CalcError("#NUM!", "RATE 迭代不收敛");
      return finiteResult(name, root);
    }
    case "NPV": {
      arity(name, args, 2, Number.MAX_SAFE_INTEGER);
      const rate = num(0);
      if (rate === -1) throw new CalcError("#DIV/0!", "NPV 利率不能为 -1");
      const values = collectNumbers(wb, sheet, args.slice(1), name);
      let sum = 0;
      values.forEach((v, i) => { sum += v / (1 + rate) ** (i + 1); });
      return finiteResult(name, sum);
    }
    case "IRR": {
      arity(name, args, 1, 2);
      const values = collectNumbers(wb, sheet, [args[0] as Ast], name);
      const guess = optNumArg(wb, sheet, args, 1, name, 0.1);
      if (guess <= -1) throw new CalcError("#NUM!", "IRR 猜测值须大于 -1");
      if (!values.some((v) => v > 0) || !values.some((v) => v < 0)) {
        throw new CalcError("#NUM!", "IRR 现金流须含正负值");
      }
      const f = (r: number) => values.reduce(
        (s, v, i) => s + v / (1 + r) ** i, 0,
      );
      const root = solveRate(f, guess);
      if (root === null) throw new CalcError("#NUM!", "IRR 迭代不收敛");
      return finiteResult(name, root);
    }
    case "MIRR": {
      arity(name, args, 3, 3);
      const values = collectNumbers(wb, sheet, [args[0] as Ast], name);
      const financeRate = num(1);
      const reinvestRate = num(2);
      if (financeRate <= -1 || reinvestRate <= -1) {
        throw new CalcError("#NUM!", "MIRR 融资/再投资利率须大于 -1");
      }
      const n = values.length;
      let fvPos = 0;
      let pvNeg = 0;
      values.forEach((v, i) => {
        if (v > 0) fvPos += v * (1 + reinvestRate) ** (n - 1 - i);
        else if (v < 0) pvNeg += v / (1 + financeRate) ** i;
      });
      if (fvPos === 0 || pvNeg === 0 || n < 2) {
        throw new CalcError("#DIV/0!", "MIRR 现金流须含正负值");
      }
      return finiteResult(name, (fvPos / -pvNeg) ** (1 / (n - 1)) - 1);
    }
    case "XNPV": {
      arity(name, args, 3, 3);
      const rate = num(0);
      if (rate <= -1) throw new CalcError("#NUM!", "XNPV 利率须大于 -1");
      const { values, days } = datedCashflows(
        wb, sheet, name, args[1] as Ast, args[2] as Ast,
      );
      let sum = 0;
      values.forEach((v, i) => { sum += v / (1 + rate) ** ((days[i] as number) / 365); });
      return finiteResult(name, sum);
    }
    case "XIRR": {
      arity(name, args, 2, 3);
      const { values, days } = datedCashflows(
        wb, sheet, name, args[0] as Ast, args[1] as Ast,
      );
      const guess = optNumArg(wb, sheet, args, 2, name, 0.1);
      if (guess <= -1) throw new CalcError("#NUM!", "XIRR 猜测值须大于 -1");
      if (!values.some((v) => v > 0) || !values.some((v) => v < 0)) {
        throw new CalcError("#NUM!", "XIRR 现金流须含正负值");
      }
      const f = (r: number) => values.reduce(
        (s, v, i) => s + v / (1 + r) ** ((days[i] as number) / 365), 0,
      );
      const root = solveRate(f, guess);
      if (root === null) throw new CalcError("#NUM!", "XIRR 迭代不收敛");
      return finiteResult(name, root);
    }
    case "EFFECT": {
      arity(name, args, 2, 2);
      const nominal = num(0);
      const npery = int(1);
      if (nominal <= 0 || npery < 1) {
        throw new CalcError("#NUM!", "EFFECT 名义利率须为正、年付息次数至少 1");
      }
      return finiteResult(name, (1 + nominal / npery) ** npery - 1);
    }
    case "NOMINAL": {
      arity(name, args, 2, 2);
      const effect = num(0);
      const npery = int(1);
      if (effect <= 0 || npery < 1) {
        throw new CalcError("#NUM!", "NOMINAL 实际利率须为正、年付息次数至少 1");
      }
      return finiteResult(name, npery * ((1 + effect) ** (1 / npery) - 1));
    }
    case "SLN": {
      arity(name, args, 3, 3);
      const life = num(2);
      if (life === 0) throw new CalcError("#DIV/0!", "SLN 寿命不能为 0");
      return finiteResult(name, (num(0) - num(1)) / life);
    }
    case "SYD": {
      arity(name, args, 4, 4);
      const cost = num(0);
      const salvage = num(1);
      const life = int(2);
      const per = int(3);
      if (life <= 0 || per < 1 || per > life) {
        throw new CalcError("#NUM!", "SYD 寿命须为正、期次在 1–life 内");
      }
      return finiteResult(name,
        (cost - salvage) * (life - per + 1) * 2 / (life * (life + 1)));
    }
    case "DDB": {
      arity(name, args, 4, 5);
      const cost = num(0);
      const salvage = num(1);
      const life = int(2);
      const period = int(3);
      const factor = optNumArg(wb, sheet, args, 4, name, 2);
      if (life <= 0 || period < 1 || period > life || factor <= 0) {
        throw new CalcError("#NUM!", "DDB 寿命/factor 须为正、期次在 1–life 内");
      }
      const rate = factor / life;
      // 闭式账面值：rate≥1 时首期即折到残值，其后为 0。
      const book = rate >= 1
        ? (period === 1 ? cost : Math.min(cost, salvage))
        : Math.max(cost * (1 - rate) ** (period - 1), Math.min(cost, salvage));
      return finiteResult(name,
        Math.max(0, Math.min(book * rate, book - salvage)));
    }
    case "DB": {
      arity(name, args, 4, 5);
      const cost = num(0);
      const salvage = num(1);
      const life = int(2);
      const period = int(3);
      const month = args[4] === undefined ? 12 : int(4);
      const maxPeriod = month < 12 ? life + 1 : life;
      if (cost <= 0 || salvage < 0 || life <= 0
        || month < 1 || month > 12 || period < 1 || period > maxPeriod) {
        throw new CalcError("#NUM!", "DB 参数域外（cost 为正、salvage 非负、month 1–12、期次在寿命内）");
      }
      // Excel 口径：折旧率四舍五入到千分位。
      const rate = roundDecimal(1 - (salvage / cost) ** (1 / life), 3, "nearest");
      const bookAfterFirst = cost * (1 - rate * month / 12);
      if (period === 1) return finiteResult(name, cost * rate * month / 12);
      const book = bookAfterFirst * (1 - rate) ** (period - 2);
      const dep = period === life + 1
        ? book * rate * (12 - month) / 12
        : book * rate;
      return finiteResult(name, dep);
    }
    case "VDB": {
      arity(name, args, 5, 7);
      const cost = num(0);
      const salvage = num(1);
      const life = int(2);
      const start = num(3);
      const end = num(4);
      const factor = optNumArg(wb, sheet, args, 5, name, 2);
      const noSwitch = args[6] === undefined
        ? false
        : toBool(scalar(evalAst(wb, sheet, args[6] as Ast), "VDB 参数"));
      if (life <= 0 || start < 0 || end < start || end > life || factor <= 0) {
        throw new CalcError("#NUM!", "VDB 参数域外（life/factor 为正，0≤start≤end≤life）");
      }
      if (life > 1000000) {
        throw new CalcError("#NUM!", "VDB 寿命超过 1000000 期上限");
      }
      const rate = factor / life;
      let book = cost;
      let switched = false;
      let total = 0;
      for (let period = 1; period <= Math.ceil(end); period++) {
        if (book <= salvage) break;
        let dep = Math.min(book * rate, book - salvage);
        if (!noSwitch && !switched) {
          const straightLine = (book - salvage) / (life - period + 1);
          if (straightLine > dep) {
            switched = true;
            dep = Math.min(straightLine, book - salvage);
          }
        } else if (switched) {
          dep = Math.min((book - salvage) / (life - period + 1), book - salvage);
        }
        dep = Math.max(0, dep);
        const segStart = Math.max(start, period - 1);
        const segEnd = Math.min(end, period);
        if (segEnd > segStart) total += dep * (segEnd - segStart);
        book -= dep;
      }
      return finiteResult(name, total);
    }
    case "FVSCHEDULE": {
      arity(name, args, 2, 2);
      const principal = num(0);
      const schedule = collectNumbers(wb, sheet, [args[1] as Ast], name);
      if (schedule.length === 0) {
        throw new CalcError("#VALUE!", "FVSCHEDULE 利率表为空");
      }
      return finiteResult(name,
        schedule.reduce((acc, r) => acc * (1 + r), principal));
    }
    case "DOLLARDE":
    case "DOLLARFR": {
      arity(name, args, 2, 2);
      const value = num(0);
      const fraction = int(1);
      if (fraction === 0) throw new CalcError("#DIV/0!", `${name} 分母不能为 0`);
      if (fraction < 0) throw new CalcError("#NUM!", `${name} 分母须为正`);
      const whole = Math.trunc(value);
      const part = value - whole;
      return finiteResult(name, name === "DOLLARDE"
        ? whole + part * 100 / fraction
        : whole + part * fraction / 100);
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

/**
 * 债券类函数（第 381 批）：付息日 COUPDAYBS/COUPDAYS/
 * COUPDAYSNC/COUPNCD/COUPNUM/COUPPCD、PRICE/YIELD/
 * ACCRINT/ACCRINTM/DURATION/MDURATION、折价证券 DISC/
 * INTRATE/RECEIVED/PRICEDISC/YIELDDISC/PRICEMAT/
 * YIELDMAT、国库券 TBILLEQ/TBILLPRICE/TBILLYIELD。此前
 * 全回 `#NAME?`。口径：付息日自到期日按 12/frequency
 * 个月向前锚定（月末钳制、锚定日保留，如 8/31 的上一
 * 付息日为 2/28 或 2/29、再上一期仍回 8/31）；basis
 * 0 美式 30/360、1 实际/实际、2 实际/360、3 实际/365、
 * 4 欧式 30/360，付息期天数 E 按 basis 取 360/f（0/2/4）、
 * 365/f（3）或实际期长（1），应计天数 A 与距下一付息日
 * 天数 DSC 按 basis 计日；frequency 只认 1/2/4、basis
 * 只认 0–4，向零截断；结算日不早于到期日、利率/价格/
 * 面值等域外报 `#NUM!`。PRICE 只剩一期付息时按 Excel
 * 单利折现式，YIELD 对 PRICE 单调二分求逆（可为负）。
 * ACCRINT 的 calc_method 为真（缺省）自发行日计、为假
 * 自 first_interest 计（晚于结算日时为负，Excel 口径），
 * 按 first_interest 锚定的准付息期分段 A_i/NL_i 求和。
 * 第 399 批补不规则首/末期 ODDFPRICE/ODDLPRICE/
 * ODDFYIELD/ODDLYIELD：首期按 first_coupon 锚定的准
 * 付息期分段（短首期为一段、长首期多段），首期付息额与
 * 应计利息都按 Σ 段天数/准付息期天数（basis 口径）折算，
 * 折现指数为结算日至首期付息的准付息期数（整段加段内
 * 分数）再加后续整期；首期恰为一整期、first_coupon 不在
 * 到期日付息表上明示 `#NUM!`。末期只剩一笔到期付款，
 * 按 last_interest 锚定的准付息期分段折算末期付息额与
 * 应计利息，折现按单利（同 PRICE 只剩一期口径），指数
 * 分数为结算日至到期日的分段天数比之和。ODDFYIELD 对
 * ODDFPRICE 二分求逆（可为负），ODDLYIELD 代数求逆。
 */
interface CouponInfo {
  prev: number;
  next: number;
  /** 结算日后（含到期日）的付息次数。 */
  n: number;
  /** 上一付息日至结算日的应计天数（basis 口径）。 */
  a: number;
  /** 结算日至下一付息日的天数（basis 口径）。 */
  dsc: number;
  /** 结算日所在付息期的天数（basis 口径）。 */
  e: number;
}

function bondDateArg(
  wb: Workbook, sheet: string, arg: Ast, name: string,
): number {
  const serial = Math.trunc(serialArg(wb, sheet, arg, name));
  if (serial < 1 || serial > MAX_SERIAL) {
    throw new CalcError("#NUM!", `${name} 日期序列越界：${serial}`);
  }
  return serial;
}

function basisArg(
  wb: Workbook, sheet: string, args: Ast[], idx: number, name: string,
): number {
  const basis = Math.trunc(optNumArg(wb, sheet, args, idx, name, 0));
  if (basis < 0 || basis > 4) {
    throw new CalcError("#NUM!", `${name} basis 须是 0–4，收到 ${basis}`);
  }
  return basis;
}

function freqArg(
  wb: Workbook, sheet: string, args: Ast[], idx: number, name: string,
): number {
  const freq = Math.trunc(numArg(wb, sheet, args[idx] as Ast, name));
  if (freq !== 1 && freq !== 2 && freq !== 4) {
    throw new CalcError("#NUM!", `${name} frequency 只认 1/2/4，收到 ${freq}`);
  }
  return freq;
}

/** 30/360 天数差（basis 0 美式 NASD / 4 欧式），start≤end。 */
function days360Diff(start: number, end: number, basis: number): number {
  const a = ymdFromSerial(start);
  const b = ymdFromSerial(end);
  let d1 = a.d;
  let d2 = b.d;
  if (basis === 0) {
    const aFebEnd = a.m === 2 && a.d === daysInMonth(a.y, 2);
    const bFebEnd = b.m === 2 && b.d === daysInMonth(b.y, 2);
    if (aFebEnd && bFebEnd) d2 = 30;
    if (aFebEnd) d1 = 30;
    if (d1 === 31) d1 = 30;
    if (d1 === 30 && d2 === 31) d2 = 30;
  } else {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  }
  return (b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1);
}

/** basis 口径天数差，start≤end（0/4 为 30/360，其余实际）。 */
function dayCountDiff(start: number, end: number, basis: number): number {
  return basis === 0 || basis === 4
    ? days360Diff(start, end, basis)
    : end - start;
}

/** basis 口径一年天数 B（basis 1 取参考日所在年的实际天数）。 */
function yearDays(basis: number, refSerial: number): number {
  if (basis === 3) return 365;
  if (basis !== 1) return 360;
  const { y } = ymdFromSerial(refSerial);
  return serialFromYmd(y + 1, 1, 1) - serialFromYmd(y, 1, 1);
}

/** 自锚定日平移 months 个月（月末钳制，锚定日本身不变）。 */
function addMonthsClamped(serial: number, months: number): number {
  const { y, m, d } = ymdFromSerial(serial);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12 + 1;
  return serialFromYmd(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

function couponInfo(
  name: string, settlement: number, maturity: number,
  freq: number, basis: number,
): CouponInfo {
  if (settlement >= maturity) {
    throw new CalcError("#NUM!", `${name} 结算日须早于到期日`);
  }
  const months = 12 / freq;
  // 自到期日向前数：首个不晚于结算日的付息日为上一付息日，
  // 其序号即结算日后的付息次数。
  let p = 0;
  while (addMonthsClamped(maturity, -p * months) > settlement) p++;
  const prev = addMonthsClamped(maturity, -p * months);
  const next = addMonthsClamped(maturity, -(p - 1) * months);
  const e = basis === 1 ? next - prev : basis === 3 ? 365 / freq : 360 / freq;
  return {
    prev,
    next,
    n: p,
    a: dayCountDiff(prev, settlement, basis),
    dsc: dayCountDiff(settlement, next, basis),
    e,
  };
}

/** PRICE 公式本体（YIELD 求逆共用，yld 可为负但须大于 -freq）。 */
function bondPriceOf(
  info: CouponInfo, rate: number, yld: number,
  redemption: number, freq: number,
): number {
  const coupon = 100 * rate / freq;
  const accrued = coupon * info.a / info.e;
  const w = info.dsc / info.e;
  if (info.n === 1) {
    // 只剩一期付息：Excel 按单利折现，不按复利分数期。
    return (redemption + coupon) / (1 + w * yld / freq) - accrued;
  }
  const q = 1 + yld / freq;
  let dirty = redemption / q ** (info.n - 1 + w);
  for (let k = 1; k <= info.n; k++) {
    dirty += coupon / q ** (k - 1 + w);
  }
  return dirty - accrued;
}

/** 准付息期天数（basis 1 取实际期长，其余取 360/f 或 365/f）。 */
function quasiPeriodDays(
  start: number, end: number, freq: number, basis: number,
): number {
  return basis === 1 ? end - start : basis === 3 ? 365 / freq : 360 / freq;
}

/**
 * ODDFPRICE 公式本体（ODDFYIELD 求逆共用，yld 可为负但
 * 须大于 -freq）。准付息日自 first_coupon 按 12/freq 个月
 * 向前锚定，发行日至首期付息切成 NC 段（短首期 NC=1）。
 */
function oddFirstPriceOf(
  name: string, settlement: number, maturity: number, issue: number,
  first: number, rate: number, yld: number, redemption: number,
  freq: number, basis: number,
): number {
  if (!(maturity > first && first > settlement && settlement > issue)) {
    throw new CalcError("#NUM!",
      `${name} 须到期日>首期付息日>结算日>发行日`);
  }
  const months = 12 / freq;
  if (issue === addMonthsClamped(first, -months)) {
    throw new CalcError("#NUM!", `${name} 首期恰为一整期，请用 PRICE/YIELD`);
  }
  // 首期付息日须在到期日的付息表上；m 为首期之后的付息次数。
  let m = 0;
  while (addMonthsClamped(first, (m + 1) * months) <= maturity) m++;
  if (m < 1 || addMonthsClamped(first, m * months) !== maturity) {
    throw new CalcError("#NUM!", `${name} 首期付息日不在到期日付息表上`);
  }
  let nc = 1;
  while (addMonthsClamped(first, -nc * months) > issue) nc++;
  const bounds: number[] = [];
  for (let i = 0; i <= nc; i++) {
    bounds.push(addMonthsClamped(first, (i - nc) * months));
  }
  let firstRatio = 0;
  let accruedRatio = 0;
  for (let i = 1; i <= nc; i++) {
    const segStart = bounds[i - 1] as number;
    const segEnd = bounds[i] as number;
    const nl = quasiPeriodDays(segStart, segEnd, freq, basis);
    // 首段自发行日起算，其余段为整段。
    firstRatio += dayCountDiff(Math.max(issue, segStart), segEnd, basis) / nl;
    const overlapStart = Math.max(issue, segStart);
    const overlapEnd = Math.min(settlement, segEnd);
    if (overlapEnd > overlapStart) {
      accruedRatio += dayCountDiff(overlapStart, overlapEnd, basis) / nl;
    }
  }
  // 结算日所在准付息段：段内分数加其后整段数即距首期付息的期数。
  let s = 1;
  while (settlement >= (bounds[s] as number)) s++;
  const segEnd = bounds[s] as number;
  const e = quasiPeriodDays(bounds[s - 1] as number, segEnd, freq, basis);
  const w = nc - s + dayCountDiff(settlement, segEnd, basis) / e;
  const coupon = 100 * rate / freq;
  const q = 1 + yld / freq;
  let dirty = redemption / q ** (m + w) + coupon * firstRatio / q ** w;
  for (let k = 1; k <= m; k++) dirty += coupon / q ** (k + w);
  return dirty - coupon * accruedRatio;
}

/**
 * ODDLPRICE/ODDLYIELD 共用分段：准付息日自 last_interest
 * 向前锚定至覆盖到期日，末期付息额、应计利息与单利折现
 * 分数都按 Σ 段天数/准付息期天数折算。
 */
function oddLastParts(
  name: string, settlement: number, maturity: number, last: number,
  rate: number, freq: number, basis: number,
): { coupon: number; finalRatio: number; accruedRatio: number; discount: number } {
  if (!(maturity > settlement && settlement > last)) {
    throw new CalcError("#NUM!", `${name} 须到期日>结算日>末期付息日`);
  }
  const months = 12 / freq;
  let nc = 1;
  while (addMonthsClamped(last, nc * months) < maturity) nc++;
  let finalRatio = 0;
  let accruedRatio = 0;
  let discount = 0;
  for (let i = 1; i <= nc; i++) {
    const segStart = addMonthsClamped(last, (i - 1) * months);
    const segEnd = addMonthsClamped(last, i * months);
    const nl = quasiPeriodDays(segStart, segEnd, freq, basis);
    finalRatio += dayCountDiff(segStart, Math.min(segEnd, maturity), basis) / nl;
    const accruedEnd = Math.min(settlement, segEnd);
    if (accruedEnd > segStart) {
      accruedRatio += dayCountDiff(segStart, accruedEnd, basis) / nl;
    }
    const discountStart = Math.max(settlement, segStart);
    const discountEnd = Math.min(segEnd, maturity);
    if (discountEnd > discountStart) {
      discount += dayCountDiff(discountStart, discountEnd, basis) / nl;
    }
  }
  return { coupon: 100 * rate / freq, finalRatio, accruedRatio, discount };
}

function evalBonds(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  const num = (idx: number) => numArg(wb, sheet, args[idx] as Ast, name);
  const date = (idx: number) => bondDateArg(wb, sheet, args[idx] as Ast, name);
  switch (name) {
    case "COUPDAYBS":
    case "COUPDAYS":
    case "COUPDAYSNC":
    case "COUPNCD":
    case "COUPNUM":
    case "COUPPCD": {
      arity(name, args, 3, 4);
      const info = couponInfo(
        name, date(0), date(1), freqArg(wb, sheet, args, 2, name),
        basisArg(wb, sheet, args, 3, name),
      );
      if (name === "COUPDAYBS") return info.a;
      if (name === "COUPDAYS") return info.e;
      if (name === "COUPDAYSNC") return info.dsc;
      if (name === "COUPNCD") return info.next;
      if (name === "COUPNUM") return info.n;
      return info.prev;
    }
    case "PRICE":
    case "YIELD": {
      arity(name, args, 6, 7);
      const settlement = date(0);
      const maturity = date(1);
      const rate = num(2);
      const freq = freqArg(wb, sheet, args, 5, name);
      const basis = basisArg(wb, sheet, args, 6, name);
      const redemption = num(4);
      if (rate < 0 || redemption <= 0) {
        throw new CalcError("#NUM!", `${name} 利率须非负、赎回价须为正`);
      }
      const info = couponInfo(name, settlement, maturity, freq, basis);
      if (name === "PRICE") {
        const yld = num(3);
        if (yld < 0) throw new CalcError("#NUM!", "PRICE 收益率须非负");
        return finiteResult(name, bondPriceOf(info, rate, yld, redemption, freq));
      }
      const pr = num(3);
      if (pr <= 0) throw new CalcError("#NUM!", "YIELD 价格须为正");
      // 价格对收益率单调递减，二分求逆；下界为折现因子趋零处。
      const w = info.dsc / info.e;
      if (info.n === 1 && w <= 0) {
        throw new CalcError("#NUM!", "YIELD 距到期天数口径为 0，无解");
      }
      let lo = (info.n === 1 ? -freq / w : -freq) + 1e-10;
      let hi = 1;
      while (bondPriceOf(info, rate, hi, redemption, freq) > pr) {
        hi *= 2;
        if (hi > 1e15) throw new CalcError("#NUM!", "YIELD 迭代不收敛");
      }
      for (let i = 0; i < 200; i++) {
        const mid = (lo + hi) / 2;
        if (bondPriceOf(info, rate, mid, redemption, freq) > pr) lo = mid;
        else hi = mid;
      }
      return finiteResult(name, (lo + hi) / 2);
    }
    case "ACCRINT": {
      arity(name, args, 4, 8);
      const issue = date(0);
      const first = date(1);
      const settlement = date(2);
      const rate = num(3);
      const par = optNumArg(wb, sheet, args, 4, name, 1000);
      const freq = args[5] === undefined ? 2 : freqArg(wb, sheet, args, 5, name);
      const basis = basisArg(wb, sheet, args, 6, name);
      const calcMethod = args[7] === undefined
        ? true
        : toBool(scalar(evalAst(wb, sheet, args[7] as Ast), "ACCRINT 参数"));
      if (rate <= 0 || par <= 0) {
        throw new CalcError("#NUM!", "ACCRINT 利率与面值须为正");
      }
      if (issue >= settlement) {
        throw new CalcError("#NUM!", "ACCRINT 发行日须早于结算日");
      }
      const start = calcMethod ? issue : first;
      const sign = start <= settlement ? 1 : -1;
      const lo = Math.min(start, settlement);
      const hi = Math.max(start, settlement);
      const months = 12 / freq;
      // first_interest 锚定的准付息日，覆盖 [lo, hi] 两端外各一期。
      const coupons: number[] = [];
      for (let k = 0; ; k--) {
        const c = addMonthsClamped(first, k * months);
        coupons.push(c);
        if (c <= lo) break;
      }
      for (let k = 1; ; k++) {
        const c = addMonthsClamped(first, k * months);
        coupons.push(c);
        if (c >= hi) break;
      }
      coupons.sort((x, y) => x - y);
      const bounds = [lo, ...coupons.filter((c) => c > lo && c < hi), hi];
      let sum = 0;
      for (let i = 0; i + 1 < bounds.length; i++) {
        const segStart = bounds[i] as number;
        const segEnd = bounds[i + 1] as number;
        if (segEnd <= segStart) continue;
        const qStart = [...coupons].reverse().find((c) => c <= segStart) as number;
        const qEnd = coupons.find((c) => c >= segEnd) as number;
        const nl = basis === 1 ? qEnd - qStart : basis === 3 ? 365 / freq : 360 / freq;
        sum += dayCountDiff(segStart, segEnd, basis) / nl;
      }
      return finiteResult(name, sign * par * rate / freq * sum);
    }
    case "ACCRINTM": {
      arity(name, args, 3, 5);
      const issue = date(0);
      const maturity = date(1);
      const rate = num(2);
      const par = optNumArg(wb, sheet, args, 3, name, 1000);
      const basis = basisArg(wb, sheet, args, 4, name);
      if (rate <= 0 || par <= 0 || issue >= maturity) {
        throw new CalcError("#NUM!", "ACCRINTM 利率/面值须为正、发行日须早于到期日");
      }
      return finiteResult(name,
        par * rate * dayCountDiff(issue, maturity, basis) / yearDays(basis, issue));
    }
    case "DURATION":
    case "MDURATION": {
      arity(name, args, 5, 6);
      const settlement = date(0);
      const maturity = date(1);
      const couponRate = num(2);
      const yld = num(3);
      const freq = freqArg(wb, sheet, args, 4, name);
      const basis = basisArg(wb, sheet, args, 5, name);
      if (couponRate < 0 || yld < 0) {
        throw new CalcError("#NUM!", `${name} 票面利率与收益率须非负`);
      }
      const info = couponInfo(name, settlement, maturity, freq, basis);
      const coupon = 100 * couponRate / freq;
      const w = info.dsc / info.e;
      const q = 1 + yld / freq;
      let dirty = 0;
      let weighted = 0;
      for (let k = 1; k <= info.n; k++) {
        const cash = coupon + (k === info.n ? 100 : 0);
        const pv = cash / q ** (k - 1 + w);
        dirty += pv;
        weighted += (k - 1 + w) / freq * pv;
      }
      if (!(dirty > 0)) throw new CalcError("#NUM!", `${name} 现值非正`);
      const duration = weighted / dirty;
      return finiteResult(name,
        name === "DURATION" ? duration : duration / q);
    }
    case "DISC":
    case "INTRATE":
    case "RECEIVED":
    case "PRICEDISC":
    case "YIELDDISC": {
      arity(name, args, 4, 5);
      const settlement = date(0);
      const maturity = date(1);
      const basis = basisArg(wb, sheet, args, 4, name);
      if (settlement >= maturity) {
        throw new CalcError("#NUM!", `${name} 结算日须早于到期日`);
      }
      const dsm = dayCountDiff(settlement, maturity, basis);
      const b = yearDays(basis, settlement);
      if (dsm <= 0) {
        throw new CalcError("#NUM!", `${name} basis 口径距到期天数为 0`);
      }
      if (name === "DISC" || name === "YIELDDISC") {
        const pr = num(2);
        const redemption = num(3);
        if (pr <= 0 || redemption <= 0) {
          throw new CalcError("#NUM!", `${name} 价格与赎回价须为正`);
        }
        return finiteResult(name, name === "DISC"
          ? (redemption - pr) / redemption * b / dsm
          : (redemption - pr) / pr * b / dsm);
      }
      if (name === "INTRATE") {
        const investment = num(2);
        const redemption = num(3);
        if (investment <= 0 || redemption <= 0) {
          throw new CalcError("#NUM!", "INTRATE 投资额与赎回价须为正");
        }
        return finiteResult(name,
          (redemption - investment) / investment * b / dsm);
      }
      if (name === "RECEIVED") {
        const investment = num(2);
        const discount = num(3);
        if (investment <= 0 || discount <= 0) {
          throw new CalcError("#NUM!", "RECEIVED 投资额与折现率须为正");
        }
        const denom = 1 - discount * dsm / b;
        if (denom <= 0) throw new CalcError("#NUM!", "RECEIVED 折现超过面值");
        return finiteResult(name, investment / denom);
      }
      const discount = num(2);
      const redemption = num(3);
      if (discount <= 0 || redemption <= 0) {
        throw new CalcError("#NUM!", "PRICEDISC 折现率与赎回价须为正");
      }
      return finiteResult(name, redemption - discount * redemption * dsm / b);
    }
    case "PRICEMAT":
    case "YIELDMAT": {
      arity(name, args, 5, 6);
      const settlement = date(0);
      const maturity = date(1);
      const issue = date(2);
      const rate = num(3);
      const basis = basisArg(wb, sheet, args, 5, name);
      if (settlement >= maturity || issue >= settlement || rate < 0) {
        throw new CalcError("#NUM!",
          `${name} 须发行日<结算日<到期日、利率非负`);
      }
      const dsm = dayCountDiff(settlement, maturity, basis);
      const dim = dayCountDiff(issue, maturity, basis);
      const a = dayCountDiff(issue, settlement, basis);
      const b = yearDays(basis, settlement);
      if (dsm <= 0) {
        throw new CalcError("#NUM!", `${name} basis 口径距到期天数为 0`);
      }
      const maturityValue = 100 + dim / b * rate * 100;
      const accrued = a / b * rate * 100;
      if (name === "PRICEMAT") {
        const yld = num(4);
        if (yld < 0) throw new CalcError("#NUM!", "PRICEMAT 收益率须非负");
        return finiteResult(name,
          maturityValue / (1 + dsm / b * yld) - accrued);
      }
      const pr = num(4);
      if (pr <= 0) throw new CalcError("#NUM!", "YIELDMAT 价格须为正");
      return finiteResult(name,
        b / dsm * (maturityValue / (pr + accrued) - 1));
    }
    case "TBILLEQ":
    case "TBILLPRICE":
    case "TBILLYIELD": {
      arity(name, args, 3, 3);
      const settlement = date(0);
      const maturity = date(1);
      const dsm = maturity - settlement;
      if (dsm <= 0 || dsm > 365) {
        throw new CalcError("#NUM!", `${name} 到期须在结算后 1–365 天内`);
      }
      if (name === "TBILLYIELD") {
        const pr = num(2);
        if (pr <= 0) throw new CalcError("#NUM!", "TBILLYIELD 价格须为正");
        return finiteResult(name, (100 - pr) / pr * 360 / dsm);
      }
      const discount = num(2);
      if (discount <= 0) {
        throw new CalcError("#NUM!", `${name} 折现率须为正`);
      }
      if (name === "TBILLPRICE") {
        return finiteResult(name, 100 * (1 - discount * dsm / 360));
      }
      if (dsm <= 182) {
        const denom = 360 - discount * dsm;
        if (denom <= 0) throw new CalcError("#NUM!", "TBILLEQ 折现超过面值");
        return finiteResult(name, 365 * discount / denom);
      }
      // 超半年：债券等值收益率按半年复利加零头单利解二次方程
      // (1+i/2)(1+i(DSM/365-1/2)) = 100/价格。
      const priceRatio = 1 - discount * dsm / 360;
      if (priceRatio <= 0) throw new CalcError("#NUM!", "TBILLEQ 折现超过面值");
      const t = dsm / 365;
      const stub = t - 0.5;
      return finiteResult(name,
        (-t + Math.sqrt(t * t + 2 * stub * (1 / priceRatio - 1))) / stub);
    }
    case "ODDFPRICE":
    case "ODDFYIELD": {
      arity(name, args, 8, 9);
      const settlement = date(0);
      const maturity = date(1);
      const issue = date(2);
      const first = date(3);
      const rate = num(4);
      const redemption = num(6);
      const freq = freqArg(wb, sheet, args, 7, name);
      const basis = basisArg(wb, sheet, args, 8, name);
      if (rate < 0 || redemption <= 0) {
        throw new CalcError("#NUM!", `${name} 利率须非负、赎回价须为正`);
      }
      const priceOf = (yld: number) => oddFirstPriceOf(
        name, settlement, maturity, issue, first,
        rate, yld, redemption, freq, basis,
      );
      if (name === "ODDFPRICE") {
        const yld = num(5);
        if (yld < 0) throw new CalcError("#NUM!", "ODDFPRICE 收益率须非负");
        return finiteResult(name, priceOf(yld));
      }
      const pr = num(5);
      if (pr <= 0) throw new CalcError("#NUM!", "ODDFYIELD 价格须为正");
      // 价格对收益率单调递减，二分求逆（同 YIELD 口径，可为负）。
      let lo = -freq + 1e-10;
      let hi = 1;
      // 先跑一次校验日期口径，避免扩界时把 #NUM! 吞进循环。
      priceOf(0);
      while (priceOf(hi) > pr) {
        hi *= 2;
        if (hi > 1e15) throw new CalcError("#NUM!", "ODDFYIELD 迭代不收敛");
      }
      for (let i = 0; i < 200; i++) {
        const mid = (lo + hi) / 2;
        if (priceOf(mid) > pr) lo = mid;
        else hi = mid;
      }
      return finiteResult(name, (lo + hi) / 2);
    }
    case "ODDLPRICE":
    case "ODDLYIELD": {
      arity(name, args, 7, 8);
      const settlement = date(0);
      const maturity = date(1);
      const last = date(2);
      const rate = num(3);
      const redemption = num(5);
      const freq = freqArg(wb, sheet, args, 6, name);
      const basis = basisArg(wb, sheet, args, 7, name);
      if (rate < 0 || redemption <= 0) {
        throw new CalcError("#NUM!", `${name} 利率须非负、赎回价须为正`);
      }
      const parts = oddLastParts(
        name, settlement, maturity, last, rate, freq, basis,
      );
      const finalCash = redemption + parts.coupon * parts.finalRatio;
      const accrued = parts.coupon * parts.accruedRatio;
      if (name === "ODDLPRICE") {
        const yld = num(4);
        if (yld < 0) throw new CalcError("#NUM!", "ODDLPRICE 收益率须非负");
        // 只剩一笔到期付款，按单利折现（同 PRICE 单期口径）。
        return finiteResult(name,
          finalCash / (1 + parts.discount * yld / freq) - accrued);
      }
      const pr = num(4);
      if (pr <= 0) throw new CalcError("#NUM!", "ODDLYIELD 价格须为正");
      if (parts.discount <= 0) {
        throw new CalcError("#NUM!", "ODDLYIELD 距到期天数口径为 0，无解");
      }
      return finiteResult(name,
        freq / parts.discount * (finalCash / (pr + accrued) - 1));
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

/**
 * 数学/三角与工程函数（第 383 批）：三角/双曲/对数/舍入/
 * GCD·LCM/阶乘组合/级数/成对平方和，工程进制转换
 * （二/八/十/十六进制互转，负数按目标位宽补码）、
 * DELTA/GESTEP、ERF/ERFC（经不完全伽马）。计数类参数
 * 向零截断，域外按 Excel 口径 #NUM!、除零 #DIV/0!。
 * 第 411 批补 RAND/RANDBETWEEN（随机源可注入，见
 * SheetEvalOptions）；复数与贝塞尔函数第 385 批补
 * （见 evalComplex/evalBessel）。
 */
function evalMath(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  const num = (idx: number) => numArg(wb, sheet, args[idx] as Ast, name);
  const int = (idx: number) => intArg(wb, sheet, args[idx] as Ast, name);
  const one = (): number => {
    arity(name, args, 1, 1);
    return num(0);
  };
  const domain = (msg: string): never => {
    throw new CalcError("#NUM!", `${name} ${msg}`);
  };
  // 浮点商贴近整数时吸附，避免 CEILING(2.1,0.1) 多进一位。
  const snap = (q: number): number => {
    const r = Math.round(q);
    return Math.abs(q - r) <= 1e-9 * Math.max(1, Math.abs(q)) ? r : q;
  };
  // 随机抽取（第 411 批）：注入源须回 [0,1)，回界外/非
  // 数明示 #NUM! 不钳制不猜。
  const draw = (): number => {
    const r = wb.random();
    if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r >= 1) {
      throw new CalcError("#NUM!", `${name} 随机源回值须在 [0,1)：${r}`);
    }
    return r;
  };
  switch (name) {
    case "PI": {
      arity(name, args, 0, 0);
      return Math.PI;
    }
    case "RAND": {
      arity(name, args, 0, 0);
      return draw();
    }
    case "RANDBETWEEN": {
      arity(name, args, 2, 2);
      const bottom = int(0);
      const top = int(1);
      if (bottom > top) domain(`下限 ${bottom} 大于上限 ${top}`);
      const span = top - bottom + 1;
      if (!Number.isSafeInteger(span)) domain("区间过大");
      return bottom + Math.floor(draw() * span);
    }
    case "SIN": return Math.sin(one());
    case "COS": return Math.cos(one());
    case "TAN": return finiteResult(name, Math.tan(one()));
    case "ASIN": {
      const x = one();
      if (x < -1 || x > 1) domain("参数须在 -1 与 1 之间");
      return Math.asin(x);
    }
    case "ACOS": {
      const x = one();
      if (x < -1 || x > 1) domain("参数须在 -1 与 1 之间");
      return Math.acos(x);
    }
    case "ATAN": return Math.atan(one());
    case "ATAN2": {
      arity(name, args, 2, 2);
      const x = num(0);
      const y = num(1);
      if (x === 0 && y === 0) {
        throw new CalcError("#DIV/0!", "ATAN2 两参数不能同为零");
      }
      // Excel 参数序为 ATAN2(x_num, y_num)，与 Math.atan2 相反。
      return Math.atan2(y, x);
    }
    case "ACOT": {
      const x = one();
      // Excel ACOT 值域 (0, π)。
      return Math.PI / 2 - Math.atan(x);
    }
    case "SEC": {
      const c = Math.cos(one());
      if (c === 0) throw new CalcError("#DIV/0!", "SEC 余弦为零");
      return finiteResult(name, 1 / c);
    }
    case "CSC": {
      const s = Math.sin(one());
      if (s === 0) throw new CalcError("#DIV/0!", "CSC 正弦为零");
      return finiteResult(name, 1 / s);
    }
    case "COT": {
      const t = Math.tan(one());
      if (t === 0) throw new CalcError("#DIV/0!", "COT 正切为零");
      return finiteResult(name, 1 / t);
    }
    case "SINH": return finiteResult(name, Math.sinh(one()));
    case "COSH": return finiteResult(name, Math.cosh(one()));
    case "TANH": return Math.tanh(one());
    case "ASINH": return Math.asinh(one());
    case "ACOSH": {
      const x = one();
      if (x < 1) domain("参数须不小于 1");
      return Math.acosh(x);
    }
    case "ATANH": {
      const x = one();
      if (x <= -1 || x >= 1) domain("参数须在 -1 与 1 之间（不含端点）");
      return Math.atanh(x);
    }
    case "ACOTH": {
      const x = one();
      if (x >= -1 && x <= 1) domain("参数绝对值须大于 1");
      return Math.atanh(1 / x);
    }
    case "SECH": return finiteResult(name, 1 / Math.cosh(one()));
    case "CSCH": {
      const x = one();
      if (x === 0) throw new CalcError("#DIV/0!", "CSCH 参数不能为零");
      return finiteResult(name, 1 / Math.sinh(x));
    }
    case "COTH": {
      const x = one();
      if (x === 0) throw new CalcError("#DIV/0!", "COTH 参数不能为零");
      return finiteResult(name, 1 / Math.tanh(x));
    }
    case "DEGREES": return one() * 180 / Math.PI;
    case "RADIANS": return one() * Math.PI / 180;
    case "EXP": return finiteResult(name, Math.exp(one()));
    case "LN": {
      const x = one();
      if (x <= 0) domain("参数须为正数");
      return Math.log(x);
    }
    case "LOG10": {
      const x = one();
      if (x <= 0) domain("参数须为正数");
      return Math.log10(x);
    }
    case "LOG": {
      arity(name, args, 1, 2);
      const x = num(0);
      const base = args.length === 2 ? num(1) : 10;
      if (x <= 0 || base <= 0) domain("参数与底数须为正数");
      if (base === 1) throw new CalcError("#DIV/0!", "LOG 底数不能为 1");
      return Math.log(x) / Math.log(base);
    }
    case "SQRTPI": {
      const x = one();
      if (x < 0) domain("参数不能为负数");
      return Math.sqrt(x * Math.PI);
    }
    case "SIGN": {
      const x = one();
      return x > 0 ? 1 : x < 0 ? -1 : 0;
    }
    case "TRUNC": {
      arity(name, args, 1, 2);
      const digits = args.length === 2 ? int(1) : 0;
      return roundDecimal(num(0), digits, "down");
    }
    case "EVEN": {
      const x = one();
      return Math.sign(x) * Math.ceil(Math.abs(x) / 2) * 2;
    }
    case "ODD": {
      const x = one();
      if (x === 0) return 1;
      let n = Math.ceil(Math.abs(x));
      if (n % 2 === 0) n++;
      return Math.sign(x) * n;
    }
    case "CEILING":
    case "FLOOR":
    case "CEILING.PRECISE":
    case "ISO.CEILING":
    case "FLOOR.PRECISE":
    case "CEILING.MATH":
    case "FLOOR.MATH":
    case "MROUND": {
      const precise = name.includes("PRECISE") || name === "ISO.CEILING";
      const math = name.includes("MATH");
      arity(name, args, precise || math ? 1 : 2, math ? 3 : 2);
      const x = num(0);
      const sig = args.length >= 2 ? num(1) : 1;
      if (sig === 0) return 0;
      const mode = math && args.length === 3 ? num(2) : 0;
      const a = Math.abs(sig);
      const q = snap(x / a);
      if (name === "MROUND") {
        if (x * sig < 0) domain("数值与倍数符号须相同");
        const r = Math.floor(Math.abs(q) + 0.5
          + 1e-12 * Math.max(1, Math.abs(q)));
        return finiteResult(name, Math.sign(x) * r * a);
      }
      if (!precise && !math && x > 0 && sig < 0) {
        domain("正数不能配负的舍入基数");
      }
      const up = name.startsWith("CEILING");
      let units: number;
      if (precise) {
        units = up ? Math.ceil(q) : Math.floor(q);
      } else if (math) {
        // mode 非零时负数反向：CEILING.MATH 远离零、
        // FLOOR.MATH 向零；缺省 CEILING 向零、FLOOR 远离零
        // （即一律向 +∞ / -∞ 取整）。
        units = up
          ? (mode !== 0 && x < 0 ? Math.floor(q) : Math.ceil(q))
          : (mode !== 0 && x < 0 ? Math.ceil(q) : Math.floor(q));
      } else if (sig > 0) {
        units = up ? Math.ceil(q) : Math.floor(q);
      } else {
        // 旧口径负基数（此时 x<=0）：CEILING 远离零、
        // FLOOR 向零。
        units = up ? Math.floor(q) : Math.ceil(q);
      }
      return finiteResult(name, units * a);
    }
    case "QUOTIENT": {
      arity(name, args, 2, 2);
      const d = num(1);
      if (d === 0) throw new CalcError("#DIV/0!", "QUOTIENT 除数为零");
      return Math.trunc(num(0) / d);
    }
    case "GCD":
    case "LCM": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const nums = collectNumbers(wb, sheet, args, name)
        .map((v) => Math.trunc(v));
      for (const v of nums) {
        if (v < 0) domain("参数不能为负数");
      }
      if (name === "GCD") {
        let g = 0;
        for (const v of nums) {
          let a = g;
          let b = v;
          while (b !== 0) {
            const t = a % b;
            a = b;
            b = t;
          }
          g = a;
        }
        return g;
      }
      let l = nums.length === 0 ? 0 : 1;
      for (const v of nums) {
        if (v === 0) return 0;
        let a = l;
        let b = v;
        while (b !== 0) {
          const t = a % b;
          a = b;
          b = t;
        }
        l = finiteResult(name, (l / a) * v);
      }
      return l;
    }
    case "FACT": {
      const n = Math.trunc(one());
      if (n < 0) domain("参数不能为负数");
      if (n > 170) domain("阶乘超出可表示范围");
      let r = 1;
      for (let i = 2; i <= n; i++) r *= i;
      return r;
    }
    case "FACTDOUBLE": {
      const n = Math.trunc(one());
      if (n < 0) domain("参数不能为负数");
      let r = 1;
      for (let i = n; i >= 2; i -= 2) {
        r *= i;
        if (!Number.isFinite(r)) domain("双阶乘超出可表示范围");
      }
      return r;
    }
    case "COMBIN":
    case "COMBINA":
    case "PERMUT":
    case "PERMUTATIONA": {
      arity(name, args, 2, 2);
      const n = int(0);
      const k = int(1);
      if (n < 0 || k < 0) domain("参数不能为负数");
      if (name === "PERMUTATIONA") {
        return finiteResult(name, Math.pow(n, k));
      }
      if (name === "COMBINA") {
        if (k === 0) return 1;
        if (n === 0) domain("COMBINA 首参数为零时次参数须为零");
        // COMBINA(n,k) = COMBIN(n+k-1, k)，走下方精确乘除。
        const total = n + k - 1;
        const kk = Math.min(k, total - k);
        if (kk > 100000) {
          return finiteResult(name, Math.exp(
            logGamma(total + 1) - logGamma(k + 1) - logGamma(total - k + 1),
          ));
        }
        let r = 1;
        for (let i = 1; i <= kk; i++) {
          r = (r * (total - kk + i)) / i;
          if (!Number.isFinite(r)) domain("组合数超出可表示范围");
        }
        return r;
      }
      if (k > n) domain("次参数不能大于首参数");
      if (name === "PERMUT") {
        if (k > 100000) {
          return finiteResult(name, Math.exp(logGamma(n + 1) - logGamma(n - k + 1)));
        }
        let r = 1;
        for (let i = 0; i < k; i++) {
          r *= n - i;
          if (!Number.isFinite(r)) domain("排列数超出可表示范围");
        }
        return r;
      }
      const kk = Math.min(k, n - k);
      if (kk > 100000) {
        return finiteResult(name, Math.exp(
          logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1),
        ));
      }
      let r = 1;
      for (let i = 1; i <= kk; i++) {
        r = (r * (n - kk + i)) / i;
        if (!Number.isFinite(r)) domain("组合数超出可表示范围");
      }
      return r;
    }
    case "MULTINOMIAL": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const nums = collectNumbers(wb, sheet, args, name)
        .map((v) => Math.trunc(v));
      let total = 0;
      let denom = 0;
      for (const v of nums) {
        if (v < 0) domain("参数不能为负数");
        total += v;
        denom += logGamma(v + 1);
      }
      return finiteResult(name, Math.exp(logGamma(total + 1) - denom));
    }
    case "SERIESSUM": {
      arity(name, args, 4, 4);
      const x = num(0);
      const n = num(1);
      const m = num(2);
      const coeffs = collectNumbers(wb, sheet, [args[3] as Ast], name);
      let sum = 0;
      for (let i = 0; i < coeffs.length; i++) {
        sum += (coeffs[i] as number) * Math.pow(x, n + i * m);
      }
      return finiteResult(name, sum);
    }
    case "SUMX2MY2":
    case "SUMX2PY2":
    case "SUMXMY2": {
      arity(name, args, 2, 2);
      const { xs, ys } = pairedNumbers(
        wb, sheet, args[0] as Ast, args[1] as Ast, name,
      );
      let sum = 0;
      for (let i = 0; i < xs.length; i++) {
        const x = xs[i] as number;
        const y = ys[i] as number;
        sum += name === "SUMX2MY2" ? x * x - y * y
          : name === "SUMX2PY2" ? x * x + y * y : (x - y) * (x - y);
      }
      return finiteResult(name, sum);
    }
    case "DELTA": {
      arity(name, args, 1, 2);
      return num(0) === (args.length === 2 ? num(1) : 0) ? 1 : 0;
    }
    case "GESTEP": {
      arity(name, args, 1, 2);
      return num(0) >= (args.length === 2 ? num(1) : 0) ? 1 : 0;
    }
    case "ERF":
    case "ERF.PRECISE": {
      arity(name, args, name === "ERF" ? 1 : 1, name === "ERF" ? 2 : 1);
      const erfOf = (x: number): number =>
        Math.sign(x) * gammaP(0.5, x * x);
      const lower = num(0);
      if (args.length === 2) return erfOf(num(1)) - erfOf(lower);
      return erfOf(lower);
    }
    case "ERFC":
    case "ERFC.PRECISE": {
      const x = one();
      // erfc(x) = Q(1/2, x²)（x>=0）；负参数为 2 - Q。
      const q = gammaQ(0.5, x * x);
      return x >= 0 ? q : 2 - q;
    }
    case "DEC2BIN":
    case "DEC2OCT":
    case "DEC2HEX":
    case "BIN2DEC":
    case "OCT2DEC":
    case "HEX2DEC":
    case "BIN2OCT":
    case "BIN2HEX":
    case "OCT2BIN":
    case "OCT2HEX":
    case "HEX2BIN":
    case "HEX2OCT": {
      // 位宽：二进制 10 位、八进制 30 位、十六进制 40 位，
      // 负数以目标位宽补码的 10 位数字串表示（Excel 口径）。
      const spec = (kind: string): { radix: number; bits: number } =>
        kind === "BIN" ? { radix: 2, bits: 10 }
          : kind === "OCT" ? { radix: 8, bits: 30 }
            : { radix: 16, bits: 40 };
      const from = name.slice(0, 3);
      const to = name.slice(4);
      arity(name, args, 1, to === "DEC" ? 1 : 2);
      let value: number;
      if (from === "DEC") {
        value = int(0);
        const { bits } = spec(to);
        if (value < -(2 ** (bits - 1)) || value > 2 ** (bits - 1) - 1) {
          domain(`参数超出 ${to} 可表示范围`);
        }
      } else {
        const { radix, bits } = spec(from);
        const text = textArg(wb, sheet, args[0] as Ast, name)
          .trim().toUpperCase();
        const valid = from === "BIN" ? /^[01]{1,10}$/
          : from === "OCT" ? /^[0-7]{1,10}$/ : /^[0-9A-F]{1,10}$/;
        if (!valid.test(text)) domain(`参数不是合法的 ${from} 数字串`);
        const unsigned = parseInt(text, radix);
        // 满 10 位且最高位为 1 时按补码读作负数。
        value = text.length === 10 && unsigned >= 2 ** (bits - 1)
          ? unsigned - 2 ** bits : unsigned;
      }
      if (to === "DEC") return value;
      const { radix, bits } = spec(to);
      const places = args.length === 2 ? int(1) : undefined;
      if (places !== undefined && places < 0) {
        domain("places 不能为负数");
      }
      if (value < 0) {
        // 负数 places 忽略，恒出 10 位补码。
        return (value + 2 ** bits).toString(radix).toUpperCase()
          .padStart(10, "0");
      }
      const digits = value.toString(radix).toUpperCase();
      if (places !== undefined && places < digits.length) {
        domain("places 小于所需位数");
      }
      return places === undefined ? digits : digits.padStart(places, "0");
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

/**
 * 复数与贝塞尔函数（第 385 批）：COMPLEX/IMREAL/IMAGINARY/
 * IMABS/IMARGUMENT/IMCONJUGATE/IMSUM/IMSUB/IMPRODUCT/
 * IMDIV/IMPOWER/IMSQRT/IMEXP/IMLN/IMLOG10/IMLOG2/IMSIN/
 * IMCOS/IMTAN/IMSINH/IMCOSH/IMSEC/IMCSC/IMCOT/IMSECH/
 * IMCSCH 与 BESSELI/BESSELJ/BESSELK/BESSELY，此前全回
 * `#NAME?`。复数文本认 x+yi / x+yj（纯实数、纯虚数、系数
 * 1 可省、科学计数认，后缀大小写不敏感、输出小写）；
 * 同一调用里 i 与 j 混用明示 `#VALUE!`，输出后缀随参数
 * （纯实数参数缺省 i）；格式不合 `#VALUE!`，IMARGUMENT(0)
 * `#DIV/0!`，IMDIV 除零与 IMLN(0) 等域外 `#NUM!`，结果
 * 分量按 15 位有效数字格式化、相对量级 1e-15 以下的
 * 分量归零。贝塞尔阶数 n 向零截断、n<0 `#NUM!`；
 * BESSELJ/BESSELI 负 x 按 (-1)^n 奇偶性，BESSELK/
 * BESSELY 的 x 须为正。数值核心：J 用 Miller 向下递推
 * （大 x 用 Hankel 渐近式），Y 的 Y0/Y1 用级数（大 x
 * 渐近式）再向上递推，I 用对数域级数求和，K 的
 * K0/K1 小 x 用级数、大 x 用积分表示自适应 Simpson，
 * 再向上递推；不引外部库。极大阶/参数（递推步数超
 * 200 万）明示 `#NUM!` 不近似。
 */
interface ComplexNum {
  re: number;
  im: number;
  suffix: "i" | "j" | null;
}

const COMPLEX_SIGNED = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";
const COMPLEX_UNSIGNED = "(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";

function parseComplex(name: string, v: SheetValue): ComplexNum {
  if (typeof v === "number") return { re: v, im: 0, suffix: null };
  if (v === null) return { re: 0, im: 0, suffix: null };
  if (typeof v === "boolean") {
    throw new CalcError("#VALUE!", `${name} 参数不是复数文本：${v}`);
  }
  const s = v.trim();
  const bad = (): never => {
    throw new CalcError("#VALUE!", `${name} 参数不是 x+yi 格式：${v}`);
  };
  const finite = (z: ComplexNum): ComplexNum => {
    if (!Number.isFinite(z.re) || !Number.isFinite(z.im)) {
      throw new CalcError("#NUM!", `${name} 复数分量超出可表示范围：${v}`);
    }
    return z;
  };
  let m = new RegExp(
    `^(${COMPLEX_SIGNED})([+-])(${COMPLEX_UNSIGNED})?([iIjJ])$`,
  ).exec(s);
  if (m) {
    const coeff = m[3] === undefined ? 1 : Number(m[3]);
    return finite({
      re: Number(m[1]),
      im: (m[2] === "-" ? -1 : 1) * coeff,
      suffix: (m[4] as string).toLowerCase() as "i" | "j",
    });
  }
  m = new RegExp(`^([+-])?(${COMPLEX_UNSIGNED})?([iIjJ])$`).exec(s);
  if (m) {
    const coeff = m[2] === undefined ? 1 : Number(m[2]);
    return finite({
      re: 0,
      im: (m[1] === "-" ? -1 : 1) * coeff,
      suffix: (m[3] as string).toLowerCase() as "i" | "j",
    });
  }
  if (new RegExp(`^${COMPLEX_SIGNED}$`).test(s)) {
    return finite({ re: Number(s), im: 0, suffix: null });
  }
  return bad();
}

function formatComplex(name: string, re: number, im: number, suffix: "i" | "j"): string {
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new CalcError("#NUM!", `${name} 结果不是有限数值`);
  }
  const mag = Math.max(Math.abs(re), Math.abs(im));
  if (Math.abs(re) <= 1e-15 * mag) re = 0;
  if (Math.abs(im) <= 1e-15 * mag) im = 0;
  const fmt = (v: number): string =>
    String(Number(v.toPrecision(15))).replace("e", "E");
  if (im === 0) return fmt(re);
  if (re === 0) {
    if (im === 1) return suffix;
    if (im === -1) return `-${suffix}`;
    return `${fmt(im)}${suffix}`;
  }
  const coeff = Math.abs(im) === 1 ? "" : fmt(Math.abs(im));
  return `${fmt(re)}${im < 0 ? "-" : "+"}${coeff}${suffix}`;
}

function evalComplex(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  const cx = (idx: number): ComplexNum =>
    parseComplex(name, scalar(evalAst(wb, sheet, args[idx] as Ast), `${name} 参数`));
  const suffixOf = (list: ComplexNum[]): "i" | "j" => {
    let seen: "i" | "j" | null = null;
    for (const z of list) {
      if (z.suffix === null) continue;
      if (seen !== null && seen !== z.suffix) {
        throw new CalcError("#VALUE!", `${name} 参数后缀 i 与 j 不能混用`);
      }
      seen = z.suffix;
    }
    return seen ?? "i";
  };
  const out = (z: ComplexNum, list: ComplexNum[]): string =>
    formatComplex(name, z.re, z.im, suffixOf(list));
  const one = (): ComplexNum => {
    arity(name, args, 1, 1);
    return cx(0);
  };
  const recip = (z: ComplexNum): ComplexNum => {
    const d = z.re * z.re + z.im * z.im;
    if (d === 0) throw new CalcError("#NUM!", `${name} 除数为零`);
    return { re: z.re / d, im: -z.im / d, suffix: z.suffix };
  };
  switch (name) {
    case "COMPLEX": {
      arity(name, args, 2, 3);
      const re = numArg(wb, sheet, args[0] as Ast, name);
      const im = numArg(wb, sheet, args[1] as Ast, name);
      let suffix: "i" | "j" = "i";
      if (args.length === 3) {
        const s = textArg(wb, sheet, args[2] as Ast, name).trim().toLowerCase();
        if (s !== "i" && s !== "j") {
          throw new CalcError("#VALUE!", `COMPLEX 后缀须为 i 或 j：${s}`);
        }
        suffix = s;
      }
      return formatComplex(name, re, im, suffix);
    }
    case "IMREAL": return one().re;
    case "IMAGINARY": return one().im;
    case "IMABS": {
      const z = one();
      return finiteResult(name, Math.hypot(z.re, z.im));
    }
    case "IMARGUMENT": {
      const z = one();
      if (z.re === 0 && z.im === 0) {
        throw new CalcError("#DIV/0!", "IMARGUMENT(0) 无定义");
      }
      return Math.atan2(z.im, z.re);
    }
    case "IMCONJUGATE": {
      const z = one();
      return out({ re: z.re, im: -z.im, suffix: z.suffix }, [z]);
    }
    case "IMSUM": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const list = args.map((_, i) => cx(i));
      const sum = list.reduce(
        (a, z) => ({ re: a.re + z.re, im: a.im + z.im, suffix: null }),
        { re: 0, im: 0, suffix: null } as ComplexNum,
      );
      return out(sum, list);
    }
    case "IMSUB": {
      arity(name, args, 2, 2);
      const a = cx(0);
      const b = cx(1);
      return out({ re: a.re - b.re, im: a.im - b.im, suffix: null }, [a, b]);
    }
    case "IMPRODUCT": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const list = args.map((_, i) => cx(i));
      const prod = list.reduce(
        (a, z) => ({
          re: a.re * z.re - a.im * z.im,
          im: a.re * z.im + a.im * z.re,
          suffix: null,
        }),
        { re: 1, im: 0, suffix: null } as ComplexNum,
      );
      return out(prod, list);
    }
    case "IMDIV": {
      arity(name, args, 2, 2);
      const a = cx(0);
      const b = cx(1);
      const r = recip(b);
      return out(
        { re: a.re * r.re - a.im * r.im, im: a.re * r.im + a.im * r.re, suffix: null },
        [a, b],
      );
    }
    case "IMPOWER": {
      arity(name, args, 2, 2);
      const z = cx(0);
      const p = numArg(wb, sheet, args[1] as Ast, name);
      const r = Math.hypot(z.re, z.im);
      if (r === 0) {
        if (p <= 0) throw new CalcError("#NUM!", "IMPOWER 零的非正次幂无定义");
        return out({ re: 0, im: 0, suffix: null }, [z]);
      }
      if (Number.isInteger(p) && Math.abs(p) <= 10000) {
        // 整数次幂走二分乘法，避免极坐标形式带出浮点尾差。
        let result: ComplexNum = { re: 1, im: 0, suffix: null };
        let base: ComplexNum = { re: z.re, im: z.im, suffix: null };
        let e = Math.abs(p);
        while (e > 0) {
          if (e % 2 === 1) {
            result = {
              re: result.re * base.re - result.im * base.im,
              im: result.re * base.im + result.im * base.re,
              suffix: null,
            };
          }
          e = Math.floor(e / 2);
          if (e > 0) {
            base = {
              re: base.re * base.re - base.im * base.im,
              im: 2 * base.re * base.im,
              suffix: null,
            };
          }
        }
        return out(p < 0 ? recip(result) : result, [z]);
      }
      const mag = Math.pow(r, p);
      const ang = p * Math.atan2(z.im, z.re);
      return out(
        { re: mag * Math.cos(ang), im: mag * Math.sin(ang), suffix: null },
        [z],
      );
    }
    case "IMSQRT": {
      const z = one();
      const r = Math.sqrt(Math.hypot(z.re, z.im));
      const ang = Math.atan2(z.im, z.re) / 2;
      return out({ re: r * Math.cos(ang), im: r * Math.sin(ang), suffix: null }, [z]);
    }
    case "IMEXP": {
      const z = one();
      const e = Math.exp(z.re);
      return out({ re: e * Math.cos(z.im), im: e * Math.sin(z.im), suffix: null }, [z]);
    }
    case "IMLN":
    case "IMLOG10":
    case "IMLOG2": {
      const z = one();
      const r = Math.hypot(z.re, z.im);
      if (r === 0) throw new CalcError("#NUM!", `${name}(0) 无定义`);
      const base = name === "IMLN" ? 1 : name === "IMLOG10" ? Math.LN10 : Math.LN2;
      return out(
        { re: Math.log(r) / base, im: Math.atan2(z.im, z.re) / base, suffix: null },
        [z],
      );
    }
    case "IMSIN": {
      const z = one();
      return out({
        re: Math.sin(z.re) * Math.cosh(z.im),
        im: Math.cos(z.re) * Math.sinh(z.im),
        suffix: null,
      }, [z]);
    }
    case "IMCOS": {
      const z = one();
      return out({
        re: Math.cos(z.re) * Math.cosh(z.im),
        im: -Math.sin(z.re) * Math.sinh(z.im),
        suffix: null,
      }, [z]);
    }
    case "IMTAN": {
      const z = one();
      const d = Math.cos(2 * z.re) + Math.cosh(2 * z.im);
      if (d === 0) throw new CalcError("#NUM!", "IMTAN 在该点无定义");
      return out({
        re: Math.sin(2 * z.re) / d,
        im: Math.sinh(2 * z.im) / d,
        suffix: null,
      }, [z]);
    }
    case "IMSINH": {
      const z = one();
      return out({
        re: Math.sinh(z.re) * Math.cos(z.im),
        im: Math.cosh(z.re) * Math.sin(z.im),
        suffix: null,
      }, [z]);
    }
    case "IMCOSH": {
      const z = one();
      return out({
        re: Math.cosh(z.re) * Math.cos(z.im),
        im: Math.sinh(z.re) * Math.sin(z.im),
        suffix: null,
      }, [z]);
    }
    case "IMSEC":
    case "IMCSC":
    case "IMCOT":
    case "IMSECH":
    case "IMCSCH": {
      const z = one();
      const base: ComplexNum =
        name === "IMSEC"
          ? { re: Math.cos(z.re) * Math.cosh(z.im), im: -Math.sin(z.re) * Math.sinh(z.im), suffix: null }
          : name === "IMCSC"
            ? { re: Math.sin(z.re) * Math.cosh(z.im), im: Math.cos(z.re) * Math.sinh(z.im), suffix: null }
            : name === "IMSECH"
              ? { re: Math.cosh(z.re) * Math.cos(z.im), im: Math.sinh(z.re) * Math.sin(z.im), suffix: null }
              : name === "IMCSCH"
                ? { re: Math.sinh(z.re) * Math.cos(z.im), im: Math.cosh(z.re) * Math.sin(z.im), suffix: null }
                : (() => {
                    const d = Math.cos(2 * z.re) + Math.cosh(2 * z.im);
                    if (d === 0) throw new CalcError("#NUM!", "IMCOT 在该点无定义");
                    return {
                      re: Math.sin(2 * z.re) / d,
                      im: Math.sinh(2 * z.im) / d,
                      suffix: null,
                    } as ComplexNum;
                  })();
      return out(recip(base), [z]);
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

const BESSEL_MAX_STEPS = 2_000_000;
const EULER_GAMMA = 0.5772156649015329;

/** Hankel 渐近式：大 x 时的 J_n/Y_n（n 远小于 x 时用）。 */
function besselHankel(n: number, x: number): { j: number; y: number } {
  let p = 1;
  let q = 0;
  let a = 1;
  let prevTerm = Infinity;
  for (let k = 1; k <= 200; k++) {
    a *= (4 * n * n - (2 * k - 1) * (2 * k - 1)) / (k * 8);
    const term = a / Math.pow(x, k);
    if (Math.abs(term) > prevTerm) break;
    prevTerm = Math.abs(term);
    const sign = Math.floor(k / 2) % 2 === 0 ? 1 : -1;
    if (k % 2 === 0) p += sign * term;
    else q += sign * term;
    if (Math.abs(term) < 1e-18) break;
  }
  const omega = x - (n / 2 + 0.25) * Math.PI;
  const amp = Math.sqrt(2 / (Math.PI * x));
  return {
    j: amp * (p * Math.cos(omega) - q * Math.sin(omega)),
    y: amp * (p * Math.sin(omega) + q * Math.cos(omega)),
  };
}

/** J_n(x)，x>=0：Miller 向下递推 + 归一化恒等式。 */
function besselJ(n: number, x: number): number {
  if (x === 0) return n === 0 ? 1 : 0;
  if (x > 1000 && n < x / 2) return besselHankel(n, x).j;
  const m = Math.max(n, Math.ceil(x)) + 40
    + Math.ceil(15 * Math.log10(Math.max(n, x) + 10));
  if (m > BESSEL_MAX_STEPS) {
    throw new CalcError("#NUM!", "BESSELJ 阶数或参数过大，不近似");
  }
  let jNext = 0;
  let jCur = 1;
  let sum = 0;
  let captured = 0;
  for (let k = m; k >= 0; k--) {
    if (Math.abs(jCur) > 1e100) {
      jCur *= 1e-100;
      jNext *= 1e-100;
      sum *= 1e-100;
      captured *= 1e-100;
    }
    if (k === n) captured = jCur;
    if (k === 0) sum += jCur;
    else if (k % 2 === 0) sum += 2 * jCur;
    if (k === 0) break;
    const jPrev = (2 * k / x) * jCur - jNext;
    jNext = jCur;
    jCur = jPrev;
  }
  return captured / sum;
}

/** I_n(x)，x>=0：级数在对数域求和，避溢出/下溢。 */
function besselI(n: number, x: number): number {
  if (x === 0) return n === 0 ? 1 : 0;
  const halfLog = Math.log(x / 2);
  let logTerm = n * halfLog - logGamma(n + 1);
  const logs: number[] = [logTerm];
  let maxLog = logTerm;
  for (let k = 1; k <= BESSEL_MAX_STEPS; k++) {
    logTerm += 2 * halfLog - Math.log(k) - Math.log(k + n);
    logs.push(logTerm);
    if (logTerm > maxLog) maxLog = logTerm;
    const decreasing = k * (k + n) > (x / 2) * (x / 2);
    if (decreasing && logTerm < maxLog - 45) break;
    if (k === BESSEL_MAX_STEPS) {
      throw new CalcError("#NUM!", "BESSELI 阶数或参数过大，不近似");
    }
  }
  let scaled = 0;
  for (const l of logs) scaled += Math.exp(l - maxLog);
  const totalLog = maxLog + Math.log(scaled);
  if (totalLog > 709.78) {
    throw new CalcError("#NUM!", "BESSELI 结果超出可表示范围");
  }
  return Math.exp(totalLog);
}

/** Y0/Y1（x>0）：小 x 级数、大 x Hankel 渐近式。 */
function besselY01(x: number): { y0: number; y1: number } {
  if (x > 15) {
    return { y0: besselHankel(0, x).y, y1: besselHankel(1, x).y };
  }
  const u = (x * x) / 4;
  let mk = 1;
  let harmonic = 0;
  let s = 0;
  let sPrime = 0;
  for (let k = 1; k <= 10000; k++) {
    mk *= u / (k * k);
    harmonic += 1 / k;
    const sign = k % 2 === 1 ? 1 : -1;
    s += sign * harmonic * mk;
    sPrime += sign * harmonic * mk * (2 * k / x);
    if (k > x && mk < 1e-18) break;
  }
  const l = EULER_GAMMA + Math.log(x / 2);
  const j0 = besselJ(0, x);
  const j1 = besselJ(1, x);
  const y0 = (2 / Math.PI) * (l * j0 + s);
  const y1 = -(2 / Math.PI) * (j0 / x - l * j1 + sPrime);
  return { y0, y1 };
}

/** K0/K1（x>0）：小 x 级数、大 x 积分表示自适应 Simpson。 */
function besselK01(x: number): { k0: number; k1: number } {
  if (x <= 2) {
    const u = (x * x) / 4;
    let mk = 1;
    let harmonic = 0;
    let t = 0;
    let tPrime = 0;
    for (let k = 1; k <= 10000; k++) {
      mk *= u / (k * k);
      harmonic += 1 / k;
      t += harmonic * mk;
      tPrime += harmonic * mk * (2 * k / x);
      if (mk < 1e-18) break;
    }
    const l = EULER_GAMMA + Math.log(x / 2);
    const i0 = besselI(0, x);
    const i1 = besselI(1, x);
    return { k0: -l * i0 + t, k1: i0 / x + l * i1 - tPrime };
  }
  const upper = Math.acosh(1 + 60 / x);
  const estimate = Math.sqrt(Math.PI / (2 * x)) * Math.exp(-x);
  const integrate = (nu: number): number => {
    const f = (t: number): number =>
      Math.exp(-x * Math.cosh(t)) * Math.cosh(nu * t);
    const simpson = (a: number, b: number, fa: number, fm: number, fb: number): number =>
      ((b - a) / 6) * (fa + 4 * fm + fb);
    const recurse = (
      a: number, b: number, fa: number, fm: number, fb: number,
      whole: number, tol: number, depth: number,
    ): number => {
      const mid = (a + b) / 2;
      const lm = (a + mid) / 2;
      const rm = (mid + b) / 2;
      const flm = f(lm);
      const frm = f(rm);
      const left = simpson(a, mid, fa, flm, fm);
      const right = simpson(mid, b, fm, frm, fb);
      const delta = left + right - whole;
      if (depth <= 0 || Math.abs(delta) <= 15 * tol) {
        return left + right + delta / 15;
      }
      return recurse(a, mid, fa, flm, fm, left, tol / 2, depth - 1)
        + recurse(mid, b, fm, frm, fb, right, tol / 2, depth - 1);
    };
    const fa = f(0);
    const fb = f(upper);
    const fm = f(upper / 2);
    return recurse(
      0, upper, fa, fm, fb,
      simpson(0, upper, fa, fm, fb),
      estimate * 1e-13, 25,
    );
  };
  return { k0: integrate(0), k1: integrate(1) };
}

function evalBessel(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  arity(name, args, 2, 2);
  const x = numArg(wb, sheet, args[0] as Ast, name);
  const n = intArg(wb, sheet, args[1] as Ast, name);
  if (n < 0) throw new CalcError("#NUM!", `${name} 阶数不能为负：${n}`);
  if (name === "BESSELJ" || name === "BESSELI") {
    const v = name === "BESSELJ" ? besselJ(n, Math.abs(x)) : besselI(n, Math.abs(x));
    return finiteResult(name, x < 0 && n % 2 === 1 ? -v : v);
  }
  if (x <= 0) throw new CalcError("#NUM!", `${name} 参数须为正：${x}`);
  if (n > BESSEL_MAX_STEPS) {
    throw new CalcError("#NUM!", `${name} 阶数过大，不近似`);
  }
  // Y/K 向上递推稳定；n=0/1 直接取基值。
  let prev: number;
  let cur: number;
  if (name === "BESSELY") {
    const { y0, y1 } = besselY01(x);
    prev = y0;
    cur = y1;
  } else {
    const { k0, k1 } = besselK01(x);
    prev = k0;
    cur = k1;
  }
  if (n === 0) return finiteResult(name, prev);
  if (n === 1) return finiteResult(name, cur);
  for (let k = 1; k < n; k++) {
    const next = name === "BESSELY"
      ? (2 * k / x) * cur - prev
      : prev + (2 * k / x) * cur;
    prev = cur;
    cur = next;
    if (!Number.isFinite(cur)) {
      throw new CalcError("#NUM!", `${name} 结果超出可表示范围`);
    }
  }
  return finiteResult(name, cur);
}

/**
 * 其余标量函数（第 387 批）：选择 IFS/SWITCH/CHOOSE
 * （惰性：未选分支不求值，IFS 无真条件与 SWITCH 无匹配
 * 且无缺省回 #N/A）、文本 SUBSTITUTE/REPLACE/SEARCH
 * （通配 * ? 与 ~ 转义、不分大小写）/PROPER/CHAR/CODE
 * （CHAR/CODE 按 Windows ANSI 口径，128–159 段认
 * CP1252 映射）/UNICHAR/UNICODE/CLEAN/NUMBERVALUE
 * （小数点/千分位分隔符可指定，尾随 % 逐个除 100）/
 * TEXTBEFORE/TEXTAFTER（实例数可为负自末尾数，
 * match_mode 1 不分大小写，match_end 1 把文本末尾当
 * 分隔符，未找到无 if_not_found 回 #N/A）/T、信息
 * TYPE（数值 1/文本 2/逻辑 4/错误 16/区域 64，空格按
 * 数值 1）/ISNONTEXT/ISREF（只看引用形状不求值）/
 * ISFORMULA/FORMULATEXT（区域取左上角，整列/整行与
 * 非引用明示 #VALUE!）/N、位运算 BITAND/BITOR/
 * BITXOR/BITLSHIFT/BITRSHIFT（参数须在 0–2^48-1，
 * 移位量为负反向，结果越界 #NUM!）与 BASE/DECIMAL
 * （进制 2–36）、日期差 DAYS/DAYS360（method 真为
 * 欧式、假为美式 30/360，开始晚于结束回负数）。
 * 此前全回 `#NAME?`。文本按 Unicode 码点计数。
 */
const CP1252_HIGH: Record<number, string> = {
  128: "€", 130: "‚", 131: "ƒ", 132: "„", 133: "…",
  134: "†", 135: "‡", 136: "ˆ", 137: "‰", 138: "Š",
  139: "‹", 140: "Œ", 142: "Ž", 145: "‘", 146: "’",
  147: "“", 148: "”", 149: "•", 150: "–", 151: "—",
  152: "˜", 153: "™", 154: "š", 155: "›", 156: "œ",
  158: "ž", 159: "Ÿ",
};

function refCellFormula(
  wb: Workbook, sheet: string, arg: Ast, name: string,
): string | undefined {
  let target = sheet;
  let col: number;
  let row: number;
  if (arg.k === "ref") {
    const r = parseRefText(arg.v);
    if (!r) throw new CalcError("#REF!", `${name} 引用不合法：${arg.v}`);
    target = resolveSheetKey(wb, sheet, r.sheet ?? sheet);
    col = r.col;
    row = r.row;
  } else if (arg.k === "range") {
    const end = parseRangeEnd(arg.from);
    const endTo = parseRangeEnd(arg.to);
    if ((arg.sheetSpan && arg.sheetSpan[0] !== arg.sheetSpan[1])
      || (end?.sheet && endTo?.sheet && end.sheet !== endTo.sheet)) {
      throw new CalcError("#VALUE!", `${name} 不认三维引用`);
    }
    if (!end || end.col === null || end.row === null) {
      throw new CalcError("#VALUE!", `${name} 不认整列/整行引用`);
    }
    target = resolveSheetKey(wb, sheet, end.sheet ?? sheet);
    col = end.col;
    row = end.row;
  } else if (arg.k === "intersect") {
    // 交集取左上角（第 393 批，同区域口径）；多区交集
    // 与整列/整行交集（非单格）明示不认，空交集 #NULL!。
    const rects = refRects(wb, sheet, arg);
    if (!rects || rects.length !== 1) {
      throw new CalcError("#VALUE!", `${name} 不认多区交集引用`);
    }
    const rect = rects[0] as RefRect;
    const single = rect.c1 === rect.c2 && rect.r1 === rect.r2;
    if ((rect.wholeCol || rect.wholeRow) && !single) {
      throw new CalcError("#VALUE!", `${name} 不认整列/整行引用`);
    }
    target = rect.sheet;
    col = rect.c1;
    row = rect.r1;
  } else if (arg.k === "tref") {
    // 结构化引用取矩形左上角（第 401 批，同区域口径）。
    const rect = tableRect(wb, arg.table, arg.spec);
    target = rect.sheet;
    col = rect.c1;
    row = rect.r1;
  } else if (arg.k === "implicit") {
    // 隐式交集取交点格（第 395 批）；@标量非引用明示。
    const cell = implicitCell(wb, sheet, arg.a);
    if (!cell) {
      throw new CalcError("#VALUE!", `${name} 参数须是单元格引用`);
    }
    target = cell.sheet;
    col = cell.col;
    row = cell.row;
  } else {
    throw new CalcError("#VALUE!", `${name} 参数须是单元格引用`);
  }
  const cells = sheetCells(wb, target);
  if (!cells) throw sheetMissing(target);
  const cell = cells.get(`${indexToCol(col)}${row}`);
  // 外部格只有缓存值，ISFORMULA 回假（第 435 批）。
  if (isExternalSheet(target)) return undefined;
  return cell?.formula === "" ? undefined : cell?.formula;
}

function evalMisc(
  wb: Workbook, sheet: string, name: string, args: Ast[],
): SheetValue {
  switch (name) {
    case "IFS": {
      if (args.length < 2 || args.length % 2 !== 0) {
        throw new CalcError("#VALUE!", "IFS 需要成对的条件与值参数");
      }
      for (let i = 0; i < args.length; i += 2) {
        const cond = toBool(scalar(evalAst(wb, sheet, args[i] as Ast), "IFS 条件"));
        if (cond) return scalar(evalAst(wb, sheet, args[i + 1] as Ast), "IFS 结果");
      }
      throw new CalcError("#N/A", "IFS 没有为真的条件");
    }
    case "SWITCH": {
      arity(name, args, 3, Number.MAX_SAFE_INTEGER);
      const expr = scalar(evalAst(wb, sheet, args[0] as Ast), "SWITCH 表达式");
      const rest = args.slice(1);
      const pairCount = Math.floor(rest.length / 2);
      for (let i = 0; i < pairCount; i++) {
        const candidate = scalar(
          evalAst(wb, sheet, rest[i * 2] as Ast), "SWITCH 匹配值",
        );
        if (compare("=", expr, candidate)) {
          return scalar(evalAst(wb, sheet, rest[i * 2 + 1] as Ast), "SWITCH 结果");
        }
      }
      if (rest.length % 2 === 1) {
        return scalar(evalAst(wb, sheet, rest[rest.length - 1] as Ast), "SWITCH 缺省值");
      }
      throw new CalcError("#N/A", "SWITCH 没有匹配项且无缺省值");
    }
    case "CHOOSE": {
      arity(name, args, 2, Number.MAX_SAFE_INTEGER);
      const index = intArg(wb, sheet, args[0] as Ast, name);
      if (index < 1 || index > args.length - 1) {
        throw new CalcError("#VALUE!", `CHOOSE 序号越界：${index}`);
      }
      return scalar(evalAst(wb, sheet, args[index] as Ast), "CHOOSE 结果");
    }
    case "SUBSTITUTE": {
      arity(name, args, 3, 4);
      const text = textArg(wb, sheet, args[0] as Ast, name);
      const oldText = textArg(wb, sheet, args[1] as Ast, name);
      const newText = textArg(wb, sheet, args[2] as Ast, name);
      if (oldText === "") return text;
      const instance = args.length === 4
        ? intArg(wb, sheet, args[3] as Ast, name) : null;
      if (instance !== null && instance < 1) {
        throw new CalcError("#VALUE!", `SUBSTITUTE 实例序号须从 1 起：${instance}`);
      }
      let out = "";
      let rest = text;
      let seen = 0;
      for (;;) {
        const at = rest.indexOf(oldText);
        if (at < 0) return out + rest;
        seen++;
        const replace = instance === null || seen === instance;
        out += rest.slice(0, at) + (replace ? newText : oldText);
        rest = rest.slice(at + oldText.length);
        if (instance !== null && seen === instance) return out + rest;
      }
    }
    case "REPLACE": {
      arity(name, args, 4, 4);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      const start = intArg(wb, sheet, args[1] as Ast, name);
      const count = intArg(wb, sheet, args[2] as Ast, name);
      const newText = textArg(wb, sheet, args[3] as Ast, name);
      if (start < 1) throw new CalcError("#VALUE!", `REPLACE 起始位置须从 1 起：${start}`);
      if (count < 0) throw new CalcError("#VALUE!", `REPLACE 字符数不能为负：${count}`);
      return chars.slice(0, start - 1).join("") + newText
        + chars.slice(start - 1 + count).join("");
    }
    case "SEARCH": {
      arity(name, args, 2, 3);
      const needle = textArg(wb, sheet, args[0] as Ast, name);
      const hay = codePoints(textArg(wb, sheet, args[1] as Ast, name));
      const start = args.length === 3 ? intArg(wb, sheet, args[2] as Ast, name) : 1;
      if (start < 1 || start > hay.length + 1) {
        throw new CalcError("#VALUE!", `SEARCH 起始位置越界：${start}`);
      }
      if (needle === "") return start;
      let re = "";
      for (let i = 0; i < needle.length; i++) {
        const ch = needle[i] as string;
        if (ch === "~" && i + 1 < needle.length) {
          re += (needle[++i] as string).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        } else if (ch === "*") re += ".*";
        else if (ch === "?") re += ".";
        else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
      const tail = hay.slice(start - 1).join("");
      const m = new RegExp(re, "isu").exec(tail);
      if (!m) throw new CalcError("#VALUE!", "SEARCH 未找到子串");
      return start + codePoints(tail.slice(0, m.index)).length;
    }
    case "PROPER": {
      arity(name, args, 1, 1);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      let prevLetter = false;
      return chars.map((ch) => {
        const letter = /\p{L}/u.test(ch);
        const out = letter && !prevLetter ? ch.toUpperCase() : ch.toLowerCase();
        prevLetter = letter;
        return out;
      }).join("");
    }
    case "CHAR": {
      arity(name, args, 1, 1);
      const n = intArg(wb, sheet, args[0] as Ast, name);
      if (n < 1 || n > 255) {
        throw new CalcError("#VALUE!", `CHAR 编号须在 1–255：${n}`);
      }
      return CP1252_HIGH[n] ?? String.fromCodePoint(n);
    }
    case "CODE": {
      arity(name, args, 1, 1);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      if (chars.length === 0) throw new CalcError("#VALUE!", "CODE 参数为空文本");
      const first = chars[0] as string;
      for (const [code, ch] of Object.entries(CP1252_HIGH)) {
        if (ch === first) return Number(code);
      }
      return first.codePointAt(0) as number;
    }
    case "UNICHAR": {
      arity(name, args, 1, 1);
      const n = intArg(wb, sheet, args[0] as Ast, name);
      if (n < 1 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) {
        throw new CalcError("#VALUE!", `UNICHAR 编号越界：${n}`);
      }
      return String.fromCodePoint(n);
    }
    case "UNICODE": {
      arity(name, args, 1, 1);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      if (chars.length === 0) throw new CalcError("#VALUE!", "UNICODE 参数为空文本");
      return (chars[0] as string).codePointAt(0) as number;
    }
    case "CLEAN": {
      arity(name, args, 1, 1);
      return codePoints(textArg(wb, sheet, args[0] as Ast, name))
        .filter((ch) => (ch.codePointAt(0) as number) > 31)
        .join("");
    }
    case "NUMBERVALUE": {
      arity(name, args, 1, 3);
      let s = textArg(wb, sheet, args[0] as Ast, name).trim();
      const decimalSep = args.length >= 2
        ? codePoints(textArg(wb, sheet, args[1] as Ast, name))[0] : ".";
      const groupSep = args.length >= 3
        ? codePoints(textArg(wb, sheet, args[2] as Ast, name))[0] : ",";
      if (!decimalSep || !groupSep || decimalSep === groupSep) {
        throw new CalcError("#VALUE!", "NUMBERVALUE 分隔符不合法");
      }
      if (s === "") return 0;
      let percents = 0;
      while (s.endsWith("%")) {
        percents++;
        s = s.slice(0, -1).trimEnd();
      }
      s = s.replace(/\s+/g, "");
      const sign = s.startsWith("-") ? -1 : 1;
      if (s.startsWith("-") || s.startsWith("+")) s = s.slice(1);
      const expAt = s.search(/[eE]/);
      const mantissa = expAt >= 0 ? s.slice(0, expAt) : s;
      const exponent = expAt >= 0 ? s.slice(expAt + 1) : "";
      if (expAt >= 0 && !/^[+-]?[0-9]+$/.test(exponent)) {
        throw new CalcError("#VALUE!", `NUMBERVALUE 文本不合法：${s}`);
      }
      const parts = mantissa.split(decimalSep);
      if (parts.length > 2) {
        throw new CalcError("#VALUE!", `NUMBERVALUE 文本不合法：${s}`);
      }
      const intPart = (parts[0] as string).split(groupSep).join("");
      const fracPart = parts[1] ?? "";
      if (!/^[0-9]*$/.test(intPart) || !/^[0-9]*$/.test(fracPart)
        || (intPart === "" && fracPart === "")) {
        throw new CalcError("#VALUE!", `NUMBERVALUE 文本不合法：${s}`);
      }
      const value = Number(
        `${intPart || "0"}.${fracPart || "0"}${expAt >= 0 ? `e${exponent}` : ""}`,
      );
      return finiteResult(name, sign * value / 100 ** percents);
    }
    case "TEXTBEFORE":
    case "TEXTAFTER": {
      arity(name, args, 2, 6);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      const delim = codePoints(textArg(wb, sheet, args[1] as Ast, name));
      const instance = args.length >= 3
        ? intArg(wb, sheet, args[2] as Ast, name) : 1;
      const matchMode = args.length >= 4
        ? intArg(wb, sheet, args[3] as Ast, name) : 0;
      const matchEnd = args.length >= 5
        ? intArg(wb, sheet, args[4] as Ast, name) : 0;
      if (instance === 0) {
        throw new CalcError("#VALUE!", `${name} 实例序号不能为零`);
      }
      if (matchMode !== 0 && matchMode !== 1) {
        throw new CalcError("#VALUE!", `${name} match_mode 只认 0/1：${matchMode}`);
      }
      if (matchEnd !== 0 && matchEnd !== 1) {
        throw new CalcError("#VALUE!", `${name} match_end 只认 0/1：${matchEnd}`);
      }
      const fold = (ch: string): string =>
        matchMode === 1 ? ch.toLowerCase() : ch;
      const hits: number[] = [];
      if (delim.length > 0) {
        for (let i = 0; i + delim.length <= chars.length;) {
          if (delim.every((d, j) => fold(chars[i + j] as string) === fold(d))) {
            hits.push(i);
            i += delim.length;
          } else i++;
        }
      }
      const at = instance > 0 ? hits[instance - 1] : hits[hits.length + instance];
      if (at === undefined) {
        if (delim.length === 0) {
          // 空分隔符按文本边界匹配：正序在开头、倒序在末尾。
          if (name === "TEXTBEFORE") {
            return instance > 0 ? "" : chars.join("");
          }
          return instance > 0 ? chars.join("") : "";
        }
        if (matchEnd === 1) {
          if (instance > 0) return name === "TEXTBEFORE" ? chars.join("") : "";
          return name === "TEXTBEFORE" ? "" : chars.join("");
        }
        if (args.length === 6) {
          return scalar(evalAst(wb, sheet, args[5] as Ast), `${name} 未找到回退值`);
        }
        throw new CalcError("#N/A", `${name} 未找到分隔符`);
      }
      return name === "TEXTBEFORE"
        ? chars.slice(0, at).join("")
        : chars.slice(at + delim.length).join("");
    }
    case "T": {
      arity(name, args, 1, 1);
      const v = scalar(evalAst(wb, sheet, args[0] as Ast), "T 参数");
      return typeof v === "string" ? v : "";
    }
    case "TYPE": {
      arity(name, args, 1, 1);
      const arg = args[0] as Ast;
      if (arg.k === "range" || arg.k === "union" || arg.k === "intersect"
        || arg.k === "array") return 64;
      // 结构化引用单格回值类型、多格回 64（第 401 批，
      // evalAst 单格回标量、多格回数组，下方口径同）。
      try {
        const v = evalAst(wb, sheet, arg);
        if (Array.isArray(v)) return 64;
        if (v === null || typeof v === "number") return 1;
        if (typeof v === "string") return 2;
        return 4;
      } catch (e) {
        if (!(e instanceof CalcError) || e.code === "#CYCLE!" || e.code === "#NAME?") {
          throw e;
        }
        return 16;
      }
    }
    case "ISNONTEXT": {
      arity(name, args, 1, 1);
      return typeof scalar(evalAst(wb, sheet, args[0] as Ast), "ISNONTEXT 参数") !== "string";
    }
    case "ISREF": {
      arity(name, args, 1, 1);
      const isRefAst = (a: Ast): boolean => {
        if (a.k === "ref" || a.k === "range" || a.k === "tref") return true;
        if (a.k === "union") return a.parts.every(isRefAst);
        if (a.k === "intersect") return isRefAst(a.a) && isRefAst(a.b);
        // 隐式交集回单格引用（第 395 批），内层是引用才算。
        if (a.k === "implicit") return isRefAst(a.a);
        if (a.k === "name") {
          const hit = lookupDefinedName(wb, sheet, a.v, a.sheet);
          if (!hit) {
            // 裸表名是引用（数据区，第 401 批）。
            if (a.sheet === undefined && wb.tables.has(a.v.toUpperCase())) {
              return true;
            }
            throw new CalcError("#NAME?", `定义名不存在：${a.v}`);
          }
          const defAst = definedNameAst(hit.def);
          return defAst.k === "ref" || defAst.k === "range"
            || defAst.k === "name" || defAst.k === "tref" || defAst.k === "union"
            || defAst.k === "intersect" || defAst.k === "implicit";
        }
        return false;
      };
      return isRefAst(args[0] as Ast);
    }
    case "ISFORMULA": {
      arity(name, args, 1, 1);
      return refCellFormula(wb, sheet, args[0] as Ast, name) !== undefined;
    }
    case "FORMULATEXT": {
      arity(name, args, 1, 1);
      const formula = refCellFormula(wb, sheet, args[0] as Ast, name);
      if (formula === undefined) {
        throw new CalcError("#N/A", "FORMULATEXT 引用的单元格没有公式");
      }
      return formula.startsWith("=") ? formula : `=${formula}`;
    }
    case "N": {
      arity(name, args, 1, 1);
      const v = scalar(evalAst(wb, sheet, args[0] as Ast), "N 参数");
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      return 0;
    }
    case "BITAND":
    case "BITOR":
    case "BITXOR":
    case "BITLSHIFT":
    case "BITRSHIFT": {
      arity(name, args, 2, 2);
      const x = intArg(wb, sheet, args[0] as Ast, name);
      const y = intArg(wb, sheet, args[1] as Ast, name);
      const limit = 2 ** 48;
      if (x < 0 || x >= limit) {
        throw new CalcError("#NUM!", `${name} 数值须在 0–2^48-1：${x}`);
      }
      if (name === "BITLSHIFT" || name === "BITRSHIFT") {
        // 移位量为负即反向；先按方向归一再判越界，防巨移位。
        const left = name === "BITLSHIFT" ? y : -y;
        if (left >= 0) {
          if (x !== 0 && left >= 48) {
            throw new CalcError("#NUM!", `${name} 结果超出 2^48-1`);
          }
          const result = Number(BigInt(x) << BigInt(left));
          if (result >= limit) {
            throw new CalcError("#NUM!", `${name} 结果超出 2^48-1`);
          }
          return result;
        }
        return -left >= 48 ? 0 : Number(BigInt(x) >> BigInt(-left));
      }
      if (y < 0 || y >= limit) {
        throw new CalcError("#NUM!", `${name} 数值须在 0–2^48-1：${y}`);
      }
      const a = BigInt(x);
      const b = BigInt(y);
      return Number(name === "BITAND" ? a & b : name === "BITOR" ? a | b : a ^ b);
    }
    case "BASE": {
      arity(name, args, 2, 3);
      const x = intArg(wb, sheet, args[0] as Ast, name);
      const radix = intArg(wb, sheet, args[1] as Ast, name);
      const minLength = args.length === 3
        ? intArg(wb, sheet, args[2] as Ast, name) : 0;
      if (x < 0) throw new CalcError("#NUM!", `BASE 数值不能为负：${x}`);
      if (radix < 2 || radix > 36) {
        throw new CalcError("#NUM!", `BASE 进制须在 2–36：${radix}`);
      }
      if (minLength < 0) {
        throw new CalcError("#NUM!", `BASE 最小长度不能为负：${minLength}`);
      }
      if (minLength > 255) {
        throw new CalcError("#VALUE!", `BASE 最小长度超过 255：${minLength}`);
      }
      return x.toString(radix).toUpperCase().padStart(minLength, "0");
    }
    case "DECIMAL": {
      arity(name, args, 2, 2);
      const text = textArg(wb, sheet, args[0] as Ast, name);
      const radix = intArg(wb, sheet, args[1] as Ast, name);
      if (radix < 2 || radix > 36) {
        throw new CalcError("#NUM!", `DECIMAL 进制须在 2–36：${radix}`);
      }
      if (text.length > 255) {
        throw new CalcError("#VALUE!", "DECIMAL 文本超过 255 字符");
      }
      if (text === "") throw new CalcError("#VALUE!", "DECIMAL 文本为空");
      let result = 0n;
      for (const ch of text) {
        const digit = parseInt(ch, 36);
        if (Number.isNaN(digit) || digit >= radix) {
          throw new CalcError("#NUM!", `DECIMAL 文本含进制外字符：${text}`);
        }
        result = result * BigInt(radix) + BigInt(digit);
      }
      return finiteResult(name, Number(result));
    }
    case "DAYS": {
      arity(name, args, 2, 2);
      const end = serialArg(wb, sheet, args[0] as Ast, name);
      const start = serialArg(wb, sheet, args[1] as Ast, name);
      return end - start;
    }
    case "DAYS360": {
      arity(name, args, 2, 3);
      const start = Math.trunc(serialArg(wb, sheet, args[0] as Ast, name));
      const end = Math.trunc(serialArg(wb, sheet, args[1] as Ast, name));
      if (start < 1 || end < 1 || start > MAX_SERIAL || end > MAX_SERIAL) {
        throw new CalcError("#NUM!", `${name} 日期序列越界`);
      }
      const european = args.length === 3
        && toBool(scalar(evalAst(wb, sheet, args[2] as Ast), "DAYS360 method"));
      const basis = european ? 4 : 0;
      return start <= end
        ? days360Diff(start, end, basis)
        : -days360Diff(end, start, basis);
    }
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}`);
  }
}

/**
 * SUBTOTAL（第 403 批）：function_num 1–11 与 101–111 分别
 * AVERAGE/COUNT/COUNTA/MAX/MIN/PRODUCT/STDEV/STDEVP/SUM/
 * VAR/VARP（样本/总体口径同 STDEV.S/STDEV.P/VAR.S/VAR.P）。
 * 引用区内顶层为 SUBTOTAL 调用的格是嵌套小计，整格忽略
 * 且不求值（其错误不污染外层，Excel 口径）；直接标量参数
 * 与表达式结果照常计。行可见性（第 407 批）：1–11 忽略
 * 筛选隐藏行、照计手工隐藏行，101–111 两者都忽略；被
 * 忽略行整行不求值（行内错误不污染外层）。隐藏列不影响
 * （Excel 只认行）。
 */
function rowExcluded(
  wb: Workbook, sheet: string, row: number,
  mode: "filtered" | "hiddenOrFiltered",
): boolean {
  const vis = wb.rowVisibility.get(sheet);
  if (!vis) return false;
  if (vis.filtered.has(row)) return true;
  return mode === "hiddenOrFiltered" && vis.hidden.has(row);
}
function isNestedAggregateCell(
  wb: Workbook, sheet: string, col: number, row: number, names: string[],
): boolean {
  // 外部格只认缓存值，不算嵌套小计（第 435 批）。
  if (isExternalSheet(sheet)) return false;
  const cell = sheetCells(wb, sheet)?.get(`${indexToCol(col)}${row}`);
  if (!cell?.formula) return false;
  // 自引用不靠嵌套忽略掩盖：正在求值的格照常走循环检出。
  if (wb.visiting.includes(cellKey(sheet, `${indexToCol(col)}${row}`))) return false;
  try {
    const src = cell.formula.startsWith("=") ? cell.formula.slice(1) : cell.formula;
    const ast = new Parser(tokenize(src)).parse();
    return ast.k === "call" && names.includes(ast.name.replace(/^_XLFN\./, ""));
  } catch {
    return false; // 公式本身不合法时由 resolveCell 明示报错。
  }
}

function isNestedSubtotalCell(wb: Workbook, sheet: string, col: number, row: number): boolean {
  return isNestedAggregateCell(wb, sheet, col, row, ["SUBTOTAL"]);
}

function evalSubtotal(wb: Workbook, sheet: string, args: Ast[]): SheetValue {
  arity("SUBTOTAL", args, 2, Number.MAX_SAFE_INTEGER);
  const rawCode = intArg(wb, sheet, args[0] as Ast, "SUBTOTAL");
  const code = rawCode >= 101 && rawCode <= 111 ? rawCode - 100 : rawCode;
  const excludeMode = rawCode >= 101 ? "hiddenOrFiltered" : "filtered";
  if (code < 1 || code > 11) {
    throw new CalcError("#VALUE!", `SUBTOTAL function_num 只认 1–11/101–111：${rawCode}`);
  }
  const values: SheetValue[] = [];
  for (const arg of args.slice(1)) {
    const rects = refRects(wb, sheet, arg);
    if (rects) {
      for (const rect of rects) {
        const extent = sheetExtent(wb, rect.sheet);
        const r2 = rect.wholeCol ? Math.min(rect.r2, extent.maxRow) : rect.r2;
        const c2 = rect.wholeRow ? Math.min(rect.c2, extent.maxCol) : rect.c2;
        const count = Math.max(c2 - rect.c1 + 1, 0) * Math.max(r2 - rect.r1 + 1, 0);
        if (count > SHEET_CALC_MAX_RANGE_CELLS) {
          throw new CalcError(
            "#VALUE!",
            `SUBTOTAL 区域共 ${count} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
          );
        }
        for (let row = rect.r1; row <= r2; row++) {
          if (rowExcluded(wb, rect.sheet, row, excludeMode)) continue;
          for (let col = rect.c1; col <= c2; col++) {
            if (isNestedSubtotalCell(wb, rect.sheet, col, row)) continue;
            values.push(resolveCell(wb, rect.sheet, col, row));
          }
        }
      }
      continue;
    }
    const v = evalAst(wb, sheet, arg);
    if (Array.isArray(v)) values.push(...v);
    // 直接标量参数同 collectNumbers 口径尝试数值强转
    // （SUBTOTAL(9,"5")=5）；COUNTA 只计数、原样收。
    else if (code !== 3 && v !== null) values.push(toNumber(v, "SUBTOTAL 参数"));
    else values.push(v);
  }
  if (code === 3) {
    // COUNTA：同既有 COUNTA 口径（空格与空串不计）。
    return values.filter((x) => x !== null && x !== "").length;
  }
  const nums: number[] = [];
  for (const v of values) if (typeof v === "number") nums.push(v);
  switch (code) {
    case 1:
      if (nums.length === 0) throw new CalcError("#DIV/0!", "SUBTOTAL AVERAGE 没有可平均的数值");
      return meanOf(nums);
    case 2: return nums.length;
    case 4: return nums.length === 0 ? 0 : Math.max(...nums);
    case 5: return nums.length === 0 ? 0 : Math.min(...nums);
    case 6: return nums.length === 0 ? 0 : nums.reduce((a, b) => a * b, 1);
    case 7:
    case 10:
      if (nums.length < 2) throw new CalcError("#DIV/0!", "SUBTOTAL 样本统计至少需要 2 个数值");
      return code === 7
        ? Math.sqrt(devSqOf(nums) / (nums.length - 1))
        : devSqOf(nums) / (nums.length - 1);
    case 8:
    case 11:
      if (nums.length === 0) throw new CalcError("#DIV/0!", "SUBTOTAL 总体统计没有数值");
      return code === 8
        ? Math.sqrt(devSqOf(nums) / nums.length)
        : devSqOf(nums) / nums.length;
    default: return nums.reduce((a, b) => a + b, 0); // 9 SUM
  }
}

/**
 * AGGREGATE（第 405 批）：function_num 1–13 认多引用
 * （AVERAGE/COUNT/COUNTA/MAX/MIN/PRODUCT/STDEV.S/STDEV.P/
 * SUM/VAR.S/VAR.P/MEDIAN/MODE.SNGL），14–19 认单数组加 k
 * （LARGE/SMALL/PERCENTILE.INC/QUARTILE.INC/
 * PERCENTILE.EXC/QUARTILE.EXC，k 必填）。options 0–7：
 * 0–3 忽略引用区内顶层为 SUBTOTAL/AGGREGATE 的嵌套格
 * （整格忽略且不求值），2/3/6/7 忽略错误值（引用区内
 * 公式格的错误与直接标量表达式的错误都忽略，循环引用
 * #CYCLE! 不吞、照常检出）；奇数 options（1/3/5/7）忽略
 * 手工隐藏行与筛选隐藏行（整行不求值），偶数照计
 * （第 407 批行可见性元数据）。编号与 options 向零
 * 截断、不合 #VALUE!。
 * 区内只认数值格（COUNTA 只计数、原样收），直接标量
 * 参数尝试数值强转，同 SUBTOTAL 口径。
 */
function evalAggregate(wb: Workbook, sheet: string, args: Ast[]): SheetValue {
  arity("AGGREGATE", args, 3, Number.MAX_SAFE_INTEGER);
  const code = intArg(wb, sheet, args[0] as Ast, "AGGREGATE");
  if (code < 1 || code > 19) {
    throw new CalcError("#VALUE!", `AGGREGATE function_num 只认 1–19：${code}`);
  }
  const options = intArg(wb, sheet, args[1] as Ast, "AGGREGATE");
  if (options < 0 || options > 7) {
    throw new CalcError("#VALUE!", `AGGREGATE options 只认 0–7：${options}`);
  }
  const needsK = code >= 14;
  if (needsK && args.length !== 4) {
    throw new CalcError(
      "#VALUE!", `AGGREGATE function_num ${code} 需要数组与 k 两个参数，收到 ${args.length - 2} 个`,
    );
  }
  const ignoreNested = options <= 3;
  const ignoreErrors = options === 2 || options === 3 || options === 6 || options === 7;
  const rethrowUnlessIgnored = (e: unknown): void => {
    if (!ignoreErrors || !(e instanceof CalcError) || e.code === "#CYCLE!") throw e;
  };
  const refArgs = needsK ? [args[2] as Ast] : args.slice(2);
  const values: SheetValue[] = [];
  for (const arg of refArgs) {
    const rects = refRects(wb, sheet, arg);
    if (rects) {
      for (const rect of rects) {
        const extent = sheetExtent(wb, rect.sheet);
        const r2 = rect.wholeCol ? Math.min(rect.r2, extent.maxRow) : rect.r2;
        const c2 = rect.wholeRow ? Math.min(rect.c2, extent.maxCol) : rect.c2;
        const count = Math.max(c2 - rect.c1 + 1, 0) * Math.max(r2 - rect.r1 + 1, 0);
        if (count > SHEET_CALC_MAX_RANGE_CELLS) {
          throw new CalcError(
            "#VALUE!",
            `AGGREGATE 区域共 ${count} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`,
          );
        }
        for (let row = rect.r1; row <= r2; row++) {
          if (options % 2 === 1
            && rowExcluded(wb, rect.sheet, row, "hiddenOrFiltered")) continue;
          for (let col = rect.c1; col <= c2; col++) {
            if (ignoreNested
              && isNestedAggregateCell(wb, rect.sheet, col, row, ["SUBTOTAL", "AGGREGATE"])) {
              continue;
            }
            try {
              values.push(resolveCell(wb, rect.sheet, col, row));
            } catch (e) {
              rethrowUnlessIgnored(e);
            }
          }
        }
      }
      continue;
    }
    // 数组常量逐元素收集（第 413 批）：忽略错误时只跳过
    // 错误元素，其余元素照计，不整组吞掉；定义名指向
    // 数组常量同样。 不忽略错误时错误元素照常传播。
    const arrayAst = arg.k === "array" ? arg
      : arg.k === "name"
        ? (() => {
          const hit = lookupDefinedName(wb, sheet, arg.v, arg.sheet);
          if (!hit || wb.nameVisiting.includes(hit.key)) return null;
          const defAst = definedNameAst(hit.def);
          return defAst.k === "array" ? defAst : null;
        })()
        : null;
    if (arrayAst) {
      for (const row of arrayAst.rows) {
        for (const item of row) {
          if (item !== null && typeof item === "object") {
            if (!ignoreErrors) {
              throw new CalcError(item.err, `数组常量含错误元素 ${item.err}`);
            }
            continue;
          }
          values.push(item);
        }
      }
      continue;
    }
    let v: EvalValue;
    try {
      v = evalAst(wb, sheet, arg);
    } catch (e) {
      rethrowUnlessIgnored(e);
      continue;
    }
    if (Array.isArray(v)) values.push(...v);
    // 直接标量参数同 collectNumbers 口径尝试数值强转
    // （AGGREGATE(9,4,"5")=5）；COUNTA 只计数、原样收。
    else if (code !== 3 && v !== null) values.push(toNumber(v, "AGGREGATE 参数"));
    else values.push(v);
  }
  if (code === 3) {
    // COUNTA：同既有 COUNTA 口径（空格与空串不计，忽略
    // 错误时错误格已在收集阶段跳过、不计数）。
    return values.filter((x) => x !== null && x !== "").length;
  }
  const nums: number[] = [];
  for (const v of values) if (typeof v === "number") nums.push(v);
  switch (code) {
    case 1:
      if (nums.length === 0) throw new CalcError("#DIV/0!", "AGGREGATE AVERAGE 没有可平均的数值");
      return meanOf(nums);
    case 2: return nums.length;
    case 4: return nums.length === 0 ? 0 : Math.max(...nums);
    case 5: return nums.length === 0 ? 0 : Math.min(...nums);
    case 6: return nums.length === 0 ? 0 : finiteResult("AGGREGATE", nums.reduce((a, b) => a * b, 1));
    case 7:
    case 10:
      if (nums.length < 2) throw new CalcError("#DIV/0!", "AGGREGATE 样本统计至少需要 2 个数值");
      return code === 7
        ? Math.sqrt(devSqOf(nums) / (nums.length - 1))
        : devSqOf(nums) / (nums.length - 1);
    case 8:
    case 11:
      if (nums.length === 0) throw new CalcError("#DIV/0!", "AGGREGATE 总体统计没有数值");
      return code === 8
        ? Math.sqrt(devSqOf(nums) / nums.length)
        : devSqOf(nums) / nums.length;
    case 9: return nums.reduce((a, b) => a + b, 0);
    case 12: {
      if (nums.length === 0) throw new CalcError("#NUM!", "AGGREGATE MEDIAN 没有可取中位数的数值");
      const s = sortedCopy(nums);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 === 1
        ? (s[mid] as number)
        : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
    }
    case 13: {
      // MODE.SNGL 并列取最先出现者、无重复 #N/A（同 MODE 口径）。
      const counts = new Map<number, number>();
      let best: number | null = null;
      let bestCount = 1;
      for (const n of nums) {
        const c = (counts.get(n) ?? 0) + 1;
        counts.set(n, c);
        if (c > bestCount) { best = n; bestCount = c; }
      }
      if (best === null) throw new CalcError("#N/A", "AGGREGATE MODE.SNGL 没有重复出现的数值");
      return best;
    }
    case 14:
    case 15: {
      const k = intArg(wb, sheet, args[3] as Ast, "AGGREGATE");
      if (k < 1 || k > nums.length) {
        throw new CalcError(
          "#NUM!", `AGGREGATE ${code === 14 ? "LARGE" : "SMALL"} 名次 ${k} 超出数值个数 ${nums.length}`,
        );
      }
      const s = sortedCopy(nums);
      return code === 14 ? (s[s.length - k] as number) : (s[k - 1] as number);
    }
    default: {
      // 16–19 PERCENTILE/QUARTILE 的 INC/EXC，同 evalStats 口径。
      if (nums.length === 0) throw new CalcError("#NUM!", "AGGREGATE 百分位/四分位没有数值");
      const exc = code >= 18;
      const quartile = code === 17 || code === 19;
      let k: number;
      if (quartile) {
        const quart = intArg(wb, sheet, args[3] as Ast, "AGGREGATE");
        if (quart < (exc ? 1 : 0) || quart > (exc ? 3 : 4)) {
          throw new CalcError(
            "#NUM!", `AGGREGATE QUARTILE.${exc ? "EXC" : "INC"} 四分位须在 ${exc ? "1–3" : "0–4"} 之间：${quart}`,
          );
        }
        k = quart / 4;
      } else {
        k = numArg(wb, sheet, args[3] as Ast, "AGGREGATE");
      }
      const s = sortedCopy(nums);
      if (exc) {
        if (k <= 0 || k >= 1) {
          throw new CalcError("#NUM!", `AGGREGATE PERCENTILE.EXC 百分比须在 0 与 1 之间（不含端点）：${k}`);
        }
        const rank = k * (s.length + 1);
        if (rank < 1 || rank > s.length) {
          throw new CalcError("#NUM!", `AGGREGATE 百分比 ${k} 对 ${s.length} 个数值越界`);
        }
        return percentileAt(s, rank);
      }
      if (k < 0 || k > 1) {
        throw new CalcError("#NUM!", `AGGREGATE PERCENTILE.INC 百分比须在 0–1 之间：${k}`);
      }
      return percentileAt(s, 1 + k * (s.length - 1));
    }
  }
}

const SHEET_FUNCTIONS = "SUM/AVERAGE/COUNT/COUNTA/COUNTBLANK/MIN/MAX/SUBTOTAL/AGGREGATE/IF/IFERROR/IFNA/NA/"
  + "PRODUCT/SUMSQ/SUMPRODUCT/MEDIAN/MODE.SNGL/STDEV.S/STDEV.P/VAR.S/VAR.P/"
  + "DEVSQ/AVEDEV/GEOMEAN/HARMEAN/TRIMMEAN/LARGE/SMALL/"
  + "PERCENTILE.INC/PERCENTILE.EXC/QUARTILE.INC/QUARTILE.EXC/RANK.EQ/RANK.AVG/SKEW/KURT/"
  + "AVERAGEA/MINA/MAXA/STDEVA/STDEVPA/VARA/VARPA/PERCENTRANK.INC/PERCENTRANK.EXC/"
  + "CORREL/COVARIANCE.S/COVARIANCE.P/RSQ/SLOPE/INTERCEPT/STEYX/FORECAST.LINEAR/"
  + "NORM.S.DIST/NORM.S.INV/NORM.DIST/NORM.INV/STANDARDIZE/PHI/GAUSS/"
  + "T.DIST/T.DIST.RT/T.DIST.2T/T.INV/T.INV.2T/CHISQ.DIST/CHISQ.DIST.RT/"
  + "CHISQ.INV/CHISQ.INV.RT/F.DIST/F.DIST.RT/F.INV/F.INV.RT/EXPON.DIST/"
  + "LOGNORM.DIST/LOGNORM.INV/GAMMA.DIST/GAMMA.INV/BETA.DIST/BETA.INV/"
  + "WEIBULL.DIST/BINOM.DIST/BINOM.INV/BINOM.DIST.RANGE/POISSON.DIST/NEGBINOM.DIST/"
  + "HYPGEOM.DIST/CONFIDENCE.NORM/CONFIDENCE.T/Z.TEST/T.TEST/F.TEST/CHISQ.TEST/"
  + "GAMMA/GAMMALN/GAMMALN.PRECISE/FISHER/FISHERINV/"
  + "INDEX/MATCH/VLOOKUP/HLOOKUP/XLOOKUP/XMATCH/LOOKUP/"
  + "COUNTIF/SUMIF/AVERAGEIF/COUNTIFS/SUMIFS/AVERAGEIFS/MINIFS/MAXIFS/"
  + "AND/OR/NOT/XOR/TRUE/FALSE/ISERROR/ISNA/ISBLANK/ISNUMBER/ISTEXT/ISLOGICAL/"
  + "DATE/TIME/YEAR/MONTH/DAY/HOUR/MINUTE/SECOND/WEEKDAY/WEEKNUM/ISOWEEKNUM/"
  + "EDATE/EOMONTH/DATEDIF/DATEVALUE/TIMEVALUE/NETWORKDAYS/WORKDAY/"
  + "NETWORKDAYS.INTL/WORKDAY.INTL/YEARFRAC/"
  + "PV/FV/PMT/IPMT/PPMT/CUMIPMT/CUMPRINC/NPER/RATE/NPV/IRR/MIRR/XNPV/XIRR/"
  + "EFFECT/NOMINAL/SLN/SYD/DDB/DB/VDB/FVSCHEDULE/DOLLARDE/DOLLARFR/"
  + "COUPDAYBS/COUPDAYS/COUPDAYSNC/COUPNCD/COUPNUM/COUPPCD/"
  + "PRICE/YIELD/ACCRINT/ACCRINTM/DURATION/MDURATION/"
  + "DISC/INTRATE/RECEIVED/PRICEDISC/YIELDDISC/PRICEMAT/YIELDMAT/"
  + "TBILLEQ/TBILLPRICE/TBILLYIELD/ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD/"
  + "ABS/INT/ROUND/ROUNDUP/ROUNDDOWN/MOD/POWER/SQRT/"
  + "PI/SIN/COS/TAN/ASIN/ACOS/ATAN/ATAN2/ACOT/SEC/CSC/COT/"
  + "SINH/COSH/TANH/ASINH/ACOSH/ATANH/ACOTH/SECH/CSCH/COTH/"
  + "DEGREES/RADIANS/EXP/LN/LOG/LOG10/SQRTPI/SIGN/TRUNC/EVEN/ODD/"
  + "CEILING/FLOOR/CEILING.PRECISE/FLOOR.PRECISE/CEILING.MATH/FLOOR.MATH/MROUND/"
  + "QUOTIENT/GCD/LCM/FACT/FACTDOUBLE/COMBIN/COMBINA/PERMUT/PERMUTATIONA/"
  + "MULTINOMIAL/SERIESSUM/SUMX2MY2/SUMX2PY2/SUMXMY2/"
  + "DELTA/GESTEP/ERF/ERFC/DEC2BIN/DEC2OCT/DEC2HEX/BIN2DEC/OCT2DEC/HEX2DEC/"
  + "BIN2OCT/BIN2HEX/OCT2BIN/OCT2HEX/HEX2BIN/HEX2OCT/"
  + "COMPLEX/IMREAL/IMAGINARY/IMABS/IMARGUMENT/IMCONJUGATE/IMSUM/IMSUB/IMPRODUCT/"
  + "IMDIV/IMPOWER/IMSQRT/IMEXP/IMLN/IMLOG10/IMLOG2/IMSIN/IMCOS/IMTAN/IMSINH/IMCOSH/"
  + "IMSEC/IMCSC/IMCOT/IMSECH/IMCSCH/BESSELI/BESSELJ/BESSELK/BESSELY/"
  + "LEN/LEFT/RIGHT/MID/UPPER/LOWER/TRIM/CONCAT/TEXTJOIN/VALUE/EXACT/REPT/FIND/TEXT/FIXED/DOLLAR/"
  + "IFS/SWITCH/CHOOSE/SUBSTITUTE/REPLACE/SEARCH/PROPER/CHAR/CODE/UNICHAR/UNICODE/CLEAN/"
  + "NUMBERVALUE/TEXTBEFORE/TEXTAFTER/T/TYPE/ISNONTEXT/ISREF/ISFORMULA/FORMULATEXT/N/"
  + "BITAND/BITOR/BITXOR/BITLSHIFT/BITRSHIFT/BASE/DECIMAL/DAYS/DAYS360";

function evalCall(wb: Workbook, sheet: string, rawName: string, args: Ast[]): SheetValue {
  // xlsx 里新函数常带 _xlfn. 前缀，剥掉再认（认不出仍 #NAME?）。
  const name = rawName.replace(/^_XLFN\./, "");
  if (["SUM", "AVERAGE", "COUNT", "COUNTA", "MIN", "MAX"].includes(name)) {
    arity(name, args, 1, Number.MAX_SAFE_INTEGER);
  }
  switch (name) {
    case "IF": {
      if (args.length < 2 || args.length > 3) {
        throw new CalcError("#VALUE!", "IF 需要 2–3 个参数");
      }
      const cond = toBool(scalar(evalAst(wb, sheet, args[0] as Ast), "IF 条件"));
      // 惰性：未选分支不求值（IF(FALSE,1/0,2)=2）。
      if (cond) return scalar(evalAst(wb, sheet, args[1] as Ast), "IF 结果");
      if (args.length === 3) return scalar(evalAst(wb, sheet, args[2] as Ast), "IF 结果");
      return false;
    }
    case "SUM": {
      return collectNumbers(wb, sheet, args, name).reduce((a, b) => a + b, 0);
    }
    case "SUBTOTAL": {
      return evalSubtotal(wb, sheet, args);
    }
    case "AGGREGATE": {
      return evalAggregate(wb, sheet, args);
    }
    case "AVERAGE": {
      const nums = collectNumbers(wb, sheet, args, name);
      if (nums.length === 0) throw new CalcError("#DIV/0!", "AVERAGE 没有可平均的数值");
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    }
    case "COUNT": {
      return collectNumbers(wb, sheet, args, name).length;
    }
    case "COUNTA": {
      let n = 0;
      for (const arg of args) {
        const v = evalAst(wb, sheet, arg);
        if (Array.isArray(v)) n += v.filter((x) => x !== null && x !== "").length;
        else if (v !== null && v !== "") n++;
      }
      return n;
    }
    case "MIN":
    case "MAX": {
      const nums = collectNumbers(wb, sheet, args, name);
      if (nums.length === 0) return 0;
      return name === "MIN" ? Math.min(...nums) : Math.max(...nums);
    }
    case "TRUE":
    case "FALSE": {
      arity(name, args, 0, 0);
      return name === "TRUE";
    }
    case "NA": {
      arity(name, args, 0, 0);
      throw new CalcError("#N/A", "NA() 无可用值");
    }
    case "AND":
    case "OR":
    case "XOR": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      const vals = collectLogicals(wb, sheet, args, name);
      if (name === "AND") return vals.every(Boolean);
      if (name === "OR") return vals.some(Boolean);
      return vals.filter(Boolean).length % 2 === 1;
    }
    case "NOT": {
      arity(name, args, 1, 1);
      return !toBool(scalar(evalAst(wb, sheet, args[0] as Ast), "NOT 参数"));
    }
    case "IFERROR":
    case "IFNA": {
      arity(name, args, 2, 2);
      try {
        return scalar(evalAst(wb, sheet, args[0] as Ast), `${name} 值`);
      } catch (e) {
        // 循环引用不是可回退的错误值：吞掉会掩盖环并污染备忘。
        if (!(e instanceof CalcError) || e.code === "#CYCLE!") throw e;
        if (name === "IFNA" && e.code !== "#N/A") throw e;
        // 惰性：只在出错时才求回退分支。
        return scalar(evalAst(wb, sheet, args[1] as Ast), `${name} 回退值`);
      }
    }
    case "ISERROR":
    case "ISNA": {
      arity(name, args, 1, 1);
      try {
        const v = evalAst(wb, sheet, args[0] as Ast);
        if (Array.isArray(v)) throw new CalcError("#VALUE!", `${name} 参数不能直接用区域引用`);
        return false;
      } catch (e) {
        if (!(e instanceof CalcError) || e.code === "#CYCLE!") throw e;
        return name === "ISERROR" || e.code === "#N/A";
      }
    }
    case "ISBLANK":
    case "ISNUMBER":
    case "ISTEXT":
    case "ISLOGICAL": {
      arity(name, args, 1, 1);
      const v = scalar(evalAst(wb, sheet, args[0] as Ast), `${name} 参数`);
      if (name === "ISBLANK") return v === null;
      if (name === "ISNUMBER") return typeof v === "number";
      if (name === "ISTEXT") return typeof v === "string";
      return typeof v === "boolean";
    }
    case "COUNTBLANK": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      let n = 0;
      for (const arg of args) {
        const v = evalAst(wb, sheet, arg);
        if (Array.isArray(v)) {
          // 整列/整行引用只展开到已用范围，空格数按全尺寸
          // 算（整列 1048576 行、整行 16384 列，Excel 口径）。
          // 联合引用逐区算全尺寸再求和（第 391 批）。
          const fullTotal = (a: Ast): number | null => {
            // 矩形全尺寸求和（第 393 批）：整列/整行按
            // MAX_ROW/MAX_COL，联合逐区、交集按重叠区、
            // 定义名指向区域同样认。
            const rects = refRects(wb, sheet, a);
            if (!rects) return null;
            return rects.reduce(
              (sum, r) => sum + (r.c2 - r.c1 + 1) * (r.r2 - r.r1 + 1), 0,
            );
          };
          const total = fullTotal(arg) ?? v.length;
          n += total - v.filter((x) => x !== null && x !== "").length;
        } else if (v === null || v === "") n++;
      }
      return n;
    }
    case "ABS":
    case "INT":
    case "SQRT": {
      arity(name, args, 1, 1);
      const x = numArg(wb, sheet, args[0] as Ast, name);
      if (name === "ABS") return Math.abs(x);
      if (name === "INT") return Math.floor(x);
      if (x < 0) throw new CalcError("#NUM!", "SQRT 参数为负数");
      return Math.sqrt(x);
    }
    case "ROUND":
    case "ROUNDUP":
    case "ROUNDDOWN": {
      arity(name, args, 1, 2);
      const x = numArg(wb, sheet, args[0] as Ast, name);
      const digits = args.length === 2 ? intArg(wb, sheet, args[1] as Ast, name) : 0;
      return roundDecimal(x, digits, name === "ROUND" ? "nearest" : name === "ROUNDUP" ? "up" : "down");
    }
    case "MOD":
    case "POWER": {
      arity(name, args, 2, 2);
      const x = numArg(wb, sheet, args[0] as Ast, name);
      const y = numArg(wb, sheet, args[1] as Ast, name);
      if (name === "MOD") {
        if (y === 0) throw new CalcError("#DIV/0!", "MOD 除数为零");
        // Excel 口径：结果符号随除数。
        return finiteResult(name, x - y * Math.floor(x / y));
      }
      if (x === 0 && y < 0) throw new CalcError("#DIV/0!", "零的负幂");
      return finiteResult(name, Math.pow(x, y));
    }
    case "LEN":
    case "UPPER":
    case "LOWER":
    case "TRIM": {
      arity(name, args, 1, 1);
      const s = textArg(wb, sheet, args[0] as Ast, name);
      if (name === "LEN") return codePoints(s).length;
      if (name === "UPPER") return s.toUpperCase();
      if (name === "LOWER") return s.toLowerCase();
      // Excel TRIM 只处理半角空格：去首尾、内部连续空格压成一个。
      return s.replace(/^ +| +$/g, "").replace(/ {2,}/g, " ");
    }
    case "LEFT":
    case "RIGHT": {
      arity(name, args, 1, 2);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      const n = args.length === 2 ? intArg(wb, sheet, args[1] as Ast, name) : 1;
      if (n < 0) throw new CalcError("#VALUE!", `${name} 字符数不能为负：${n}`);
      return (name === "LEFT" ? chars.slice(0, n) : chars.slice(Math.max(chars.length - n, 0))).join("");
    }
    case "MID": {
      arity(name, args, 3, 3);
      const chars = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      const start = intArg(wb, sheet, args[1] as Ast, name);
      const n = intArg(wb, sheet, args[2] as Ast, name);
      if (start < 1) throw new CalcError("#VALUE!", `MID 起始位置须从 1 起：${start}`);
      if (n < 0) throw new CalcError("#VALUE!", `MID 字符数不能为负：${n}`);
      return chars.slice(start - 1, start - 1 + n).join("");
    }
    case "CONCAT": {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      let out = "";
      for (const arg of args) {
        const v = evalAst(wb, sheet, arg);
        if (Array.isArray(v)) out += v.map(toText).join("");
        else out += toText(v);
      }
      return out;
    }
    case "TEXTJOIN": {
      arity(name, args, 3, Number.MAX_SAFE_INTEGER);
      const delim = textArg(wb, sheet, args[0] as Ast, name);
      const ignoreEmpty = toBool(scalar(evalAst(wb, sheet, args[1] as Ast), "TEXTJOIN 是否忽略空值"));
      const parts: string[] = [];
      for (const arg of args.slice(2)) {
        const v = evalAst(wb, sheet, arg);
        const items = Array.isArray(v) ? v : [v];
        for (const item of items) {
          if (ignoreEmpty && (item === null || item === "")) continue;
          parts.push(toText(item));
        }
      }
      return parts.join(delim);
    }
    case "VALUE": {
      arity(name, args, 1, 1);
      const v = scalar(evalAst(wb, sheet, args[0] as Ast), "VALUE 参数");
      if (typeof v === "number") return v;
      if (typeof v !== "string" || v.trim() === "" || /^(true|false)$/i.test(v.trim())) {
        throw new CalcError("#VALUE!", `VALUE 参数不是数值文本：${toText(v)}`);
      }
      return toNumber(v, "VALUE 参数");
    }
    case "EXACT": {
      arity(name, args, 2, 2);
      return textArg(wb, sheet, args[0] as Ast, name) === textArg(wb, sheet, args[1] as Ast, name);
    }
    case "REPT": {
      arity(name, args, 2, 2);
      const s = textArg(wb, sheet, args[0] as Ast, name);
      const n = intArg(wb, sheet, args[1] as Ast, name);
      if (n < 0) throw new CalcError("#VALUE!", `REPT 次数不能为负：${n}`);
      // Excel 单元格上限 32767 字符，超限明示不生成巨串。
      if (codePoints(s).length * n > 32767) {
        throw new CalcError("#VALUE!", "REPT 结果超过 32767 字符上限");
      }
      return s.repeat(n);
    }
    case "FIND": {
      arity(name, args, 2, 3);
      const needle = codePoints(textArg(wb, sheet, args[0] as Ast, name));
      const hay = codePoints(textArg(wb, sheet, args[1] as Ast, name));
      const start = args.length === 3 ? intArg(wb, sheet, args[2] as Ast, name) : 1;
      if (start < 1 || start > hay.length + 1) {
        throw new CalcError("#VALUE!", `FIND 起始位置越界：${start}`);
      }
      if (needle.length === 0) return start;
      for (let i = start - 1; i + needle.length <= hay.length; i++) {
        if (needle.every((c, j) => hay[i + j] === c)) return i + 1;
      }
      throw new CalcError("#VALUE!", "FIND 未找到子串");
    }
    case "COUNTIF":
    case "SUMIF":
    case "AVERAGEIF":
    case "COUNTIFS":
    case "SUMIFS":
    case "AVERAGEIFS":
    case "MINIFS":
    case "MAXIFS":
      return evalConditional(wb, sheet, name, args);
    case "INDEX":
    case "MATCH":
    case "VLOOKUP":
    case "HLOOKUP":
    case "XLOOKUP":
    case "XMATCH":
    case "LOOKUP":
      return evalLookup(wb, sheet, name, args);
    case "TODAY":
    case "NOW":
    case "DATE":
    case "TIME":
    case "YEAR":
    case "MONTH":
    case "DAY":
    case "HOUR":
    case "MINUTE":
    case "SECOND":
    case "WEEKDAY":
    case "WEEKNUM":
    case "ISOWEEKNUM":
    case "EDATE":
    case "EOMONTH":
    case "DATEDIF":
    case "DATEVALUE":
    case "TIMEVALUE":
    case "NETWORKDAYS":
    case "WORKDAY":
    case "NETWORKDAYS.INTL":
    case "WORKDAY.INTL":
    case "YEARFRAC":
      return evalDateTime(wb, sheet, name, args);
    case "PRODUCT":
    case "SUMSQ":
    case "SUMPRODUCT":
    case "MEDIAN":
    case "MODE":
    case "MODE.SNGL":
    case "STDEV":
    case "STDEV.S":
    case "STDEVP":
    case "STDEV.P":
    case "VAR":
    case "VAR.S":
    case "VARP":
    case "VAR.P":
    case "DEVSQ":
    case "AVEDEV":
    case "GEOMEAN":
    case "HARMEAN":
    case "TRIMMEAN":
    case "LARGE":
    case "SMALL":
    case "PERCENTILE":
    case "PERCENTILE.INC":
    case "PERCENTILE.EXC":
    case "QUARTILE":
    case "QUARTILE.INC":
    case "QUARTILE.EXC":
    case "RANK":
    case "RANK.EQ":
    case "RANK.AVG":
    case "SKEW":
    case "KURT":
    case "AVERAGEA":
    case "MINA":
    case "MAXA":
    case "STDEVA":
    case "STDEVPA":
    case "VARA":
    case "VARPA":
    case "PERCENTRANK":
    case "PERCENTRANK.INC":
    case "PERCENTRANK.EXC":
    case "CORREL":
    case "COVAR":
    case "COVARIANCE.P":
    case "COVARIANCE.S":
    case "RSQ":
    case "SLOPE":
    case "INTERCEPT":
    case "STEYX":
    case "FORECAST":
    case "FORECAST.LINEAR":
      return evalStats(wb, sheet, name, args);
    case "NORM.S.DIST":
    case "NORMSDIST":
    case "NORM.S.INV":
    case "NORMSINV":
    case "PHI":
    case "GAUSS":
    case "NORM.DIST":
    case "NORMDIST":
    case "NORM.INV":
    case "NORMINV":
    case "STANDARDIZE":
    case "T.DIST":
    case "T.DIST.RT":
    case "T.DIST.2T":
    case "TDIST":
    case "T.INV":
    case "T.INV.2T":
    case "TINV":
    case "CHISQ.DIST":
    case "CHISQ.DIST.RT":
    case "CHIDIST":
    case "CHISQ.INV":
    case "CHISQ.INV.RT":
    case "CHIINV":
    case "F.DIST":
    case "F.DIST.RT":
    case "FDIST":
    case "F.INV":
    case "F.INV.RT":
    case "FINV":
    case "EXPON.DIST":
    case "EXPONDIST":
    case "LOGNORM.DIST":
    case "LOGNORMDIST":
    case "LOGNORM.INV":
    case "LOGINV":
    case "GAMMA.DIST":
    case "GAMMADIST":
    case "GAMMA.INV":
    case "GAMMAINV":
    case "BETA.DIST":
    case "BETADIST":
    case "BETA.INV":
    case "BETAINV":
    case "WEIBULL.DIST":
    case "WEIBULL":
    case "BINOM.DIST":
    case "BINOMDIST":
    case "BINOM.INV":
    case "CRITBINOM":
    case "POISSON.DIST":
    case "POISSON":
    case "NEGBINOM.DIST":
    case "NEGBINOMDIST":
    case "HYPGEOM.DIST":
    case "HYPGEOMDIST":
    case "BINOM.DIST.RANGE":
    case "CONFIDENCE.NORM":
    case "CONFIDENCE.T":
    case "CONFIDENCE":
    case "GAMMA":
    case "GAMMALN":
    case "GAMMALN.PRECISE":
    case "FISHER":
    case "FISHERINV":
    case "Z.TEST":
    case "ZTEST":
    case "T.TEST":
    case "TTEST":
    case "F.TEST":
    case "FTEST":
    case "CHISQ.TEST":
    case "CHITEST":
      return evalDist(wb, sheet, name, args);
    case "PV":
    case "FV":
    case "PMT":
    case "IPMT":
    case "PPMT":
    case "CUMIPMT":
    case "CUMPRINC":
    case "NPER":
    case "RATE":
    case "NPV":
    case "IRR":
    case "MIRR":
    case "XNPV":
    case "XIRR":
    case "EFFECT":
    case "NOMINAL":
    case "SLN":
    case "SYD":
    case "DDB":
    case "DB":
    case "VDB":
    case "FVSCHEDULE":
    case "DOLLARDE":
    case "DOLLARFR":
      return evalFinance(wb, sheet, name, args);
    case "COUPDAYBS":
    case "COUPDAYS":
    case "COUPDAYSNC":
    case "COUPNCD":
    case "COUPNUM":
    case "COUPPCD":
    case "PRICE":
    case "YIELD":
    case "ACCRINT":
    case "ACCRINTM":
    case "DURATION":
    case "MDURATION":
    case "DISC":
    case "INTRATE":
    case "RECEIVED":
    case "PRICEDISC":
    case "YIELDDISC":
    case "PRICEMAT":
    case "YIELDMAT":
    case "TBILLEQ":
    case "TBILLPRICE":
    case "TBILLYIELD":
    case "ODDFPRICE":
    case "ODDLPRICE":
    case "ODDFYIELD":
    case "ODDLYIELD":
      return evalBonds(wb, sheet, name, args);
    case "PI":
    case "SIN":
    case "COS":
    case "TAN":
    case "ASIN":
    case "ACOS":
    case "ATAN":
    case "ATAN2":
    case "ACOT":
    case "SEC":
    case "CSC":
    case "COT":
    case "SINH":
    case "COSH":
    case "TANH":
    case "ASINH":
    case "ACOSH":
    case "ATANH":
    case "ACOTH":
    case "SECH":
    case "CSCH":
    case "COTH":
    case "DEGREES":
    case "RADIANS":
    case "EXP":
    case "LN":
    case "LOG":
    case "LOG10":
    case "SQRTPI":
    case "SIGN":
    case "TRUNC":
    case "EVEN":
    case "ODD":
    case "CEILING":
    case "FLOOR":
    case "CEILING.PRECISE":
    case "ISO.CEILING":
    case "FLOOR.PRECISE":
    case "CEILING.MATH":
    case "FLOOR.MATH":
    case "MROUND":
    case "QUOTIENT":
    case "GCD":
    case "LCM":
    case "FACT":
    case "FACTDOUBLE":
    case "COMBIN":
    case "COMBINA":
    case "PERMUT":
    case "PERMUTATIONA":
    case "MULTINOMIAL":
    case "SERIESSUM":
    case "SUMX2MY2":
    case "SUMX2PY2":
    case "SUMXMY2":
    case "DELTA":
    case "GESTEP":
    case "ERF":
    case "ERF.PRECISE":
    case "ERFC":
    case "ERFC.PRECISE":
    case "DEC2BIN":
    case "DEC2OCT":
    case "DEC2HEX":
    case "BIN2DEC":
    case "OCT2DEC":
    case "HEX2DEC":
    case "BIN2OCT":
    case "BIN2HEX":
    case "OCT2BIN":
    case "OCT2HEX":
    case "HEX2BIN":
    case "HEX2OCT":
    case "RAND":
    case "RANDBETWEEN":
      return evalMath(wb, sheet, name, args);
    case "COMPLEX":
    case "IMREAL":
    case "IMAGINARY":
    case "IMABS":
    case "IMARGUMENT":
    case "IMCONJUGATE":
    case "IMSUM":
    case "IMSUB":
    case "IMPRODUCT":
    case "IMDIV":
    case "IMPOWER":
    case "IMSQRT":
    case "IMEXP":
    case "IMLN":
    case "IMLOG10":
    case "IMLOG2":
    case "IMSIN":
    case "IMCOS":
    case "IMTAN":
    case "IMSINH":
    case "IMCOSH":
    case "IMSEC":
    case "IMCSC":
    case "IMCOT":
    case "IMSECH":
    case "IMCSCH":
      return evalComplex(wb, sheet, name, args);
    case "BESSELI":
    case "BESSELJ":
    case "BESSELK":
    case "BESSELY":
      return evalBessel(wb, sheet, name, args);
    case "TEXT": {
      arity(name, args, 2, 2);
      const value = scalar(evalAst(wb, sheet, args[0] as Ast), "TEXT 值");
      const format = textArg(wb, sheet, args[1] as Ast, name);
      return evalTextFormat(value, format);
    }
    case "FIXED":
    case "DOLLAR":
      return evalFixedDollar(wb, sheet, name, args);
    case "IFS":
    case "SWITCH":
    case "CHOOSE":
    case "SUBSTITUTE":
    case "REPLACE":
    case "SEARCH":
    case "PROPER":
    case "CHAR":
    case "CODE":
    case "UNICHAR":
    case "UNICODE":
    case "CLEAN":
    case "NUMBERVALUE":
    case "TEXTBEFORE":
    case "TEXTAFTER":
    case "T":
    case "TYPE":
    case "ISNONTEXT":
    case "ISREF":
    case "ISFORMULA":
    case "FORMULATEXT":
    case "N":
    case "BITAND":
    case "BITOR":
    case "BITXOR":
    case "BITLSHIFT":
    case "BITRSHIFT":
    case "BASE":
    case "DECIMAL":
    case "DAYS":
    case "DAYS360":
      return evalMisc(wb, sheet, name, args);
    default:
      throw new CalcError("#NAME?", `不支持的函数：${name}（只支持 ${SHEET_FUNCTIONS}）`);
  }
}

function evalAst(wb: Workbook, sheet: string, ast: Ast): EvalValue {
  switch (ast.k) {
    case "num": return ast.v;
    case "str": return ast.v;
    case "err": throw new CalcError(ast.v, `公式含错误字面量 ${ast.v}`);
    case "bool": return ast.v;
    case "ref": {
      const r = parseRefText(ast.v);
      if (!r) throw new CalcError("#REF!", `引用不合法：${ast.v}`);
      return resolveCell(
        wb, resolveSheetKey(wb, sheet, r.sheet ?? sheet), r.col, r.row,
      );
    }
    case "range": {
      const bounds = rangeBounds(wb, sheet, ast.from, ast.to, ast.sheetSpan);
      const count = Math.max(bounds.c2 - bounds.c1 + 1, 0)
        * Math.max(bounds.r2 - bounds.r1 + 1, 0)
        * bounds.targets.length;
      if (count > SHEET_CALC_MAX_RANGE_CELLS) {
        throw new CalcError("#VALUE!", `区域 ${ast.from}:${ast.to} 共 ${count} 格，超过上限 ${SHEET_CALC_MAX_RANGE_CELLS}`);
      }
      // 三维引用逐表展开（表序、表内行优先），聚合扁平收集。
      const out: SheetValue[] = [];
      for (const target of bounds.targets) {
        for (let row = bounds.r1; row <= bounds.r2; row++) {
          for (let col = bounds.c1; col <= bounds.c2; col++) {
            out.push(resolveCell(wb, target, col, row));
          }
        }
      }
      return out;
    }
    case "union": {
      // 联合引用（第 391 批）：各区扁平收集（区序、区内
      // 行优先），聚合类函数与三维引用同口径；每一区须是
      // 引用/区域/定义名，标量表达式明示 #VALUE! 不猜。
      const out: SheetValue[] = [];
      for (const part of ast.parts) {
        if (part.k !== "ref" && part.k !== "range"
          && part.k !== "name" && part.k !== "tref" && part.k !== "union"
          && part.k !== "intersect" && part.k !== "implicit") {
          throw new CalcError("#VALUE!", "联合引用的每一区须是引用/区域");
        }
        const v = evalAst(wb, sheet, part);
        if (Array.isArray(v)) out.push(...v);
        else out.push(v);
        if (out.length > SHEET_CALC_MAX_RANGE_CELLS) {
          throw new CalcError(
            "#VALUE!",
            `联合引用共超过上限 ${SHEET_CALC_MAX_RANGE_CELLS} 格`,
          );
        }
      }
      return out;
    }
    case "intersect": {
      // 交集（第 393 批）：重叠矩形逐区行优先扁平收集，
      // 聚合类函数与联合/三维同口径；空交集 #NULL!、
      // 两端非引用 #VALUE!（refRects 明示）。
      const rects = refRects(wb, sheet, ast) as RefRect[];
      const out: SheetValue[] = [];
      for (const rect of rects) {
        out.push(...rectValues(wb, rect));
        if (out.length > SHEET_CALC_MAX_RANGE_CELLS) {
          throw new CalcError(
            "#VALUE!",
            `交集引用共超过上限 ${SHEET_CALC_MAX_RANGE_CELLS} 格`,
          );
        }
      }
      return out;
    }
    case "implicit": {
      // 隐式交集（第 395 批）：引用形状按公式所在格取交点
      // 单格值；标量/标量函数结果原样透传（@SUM(...) 等）。
      const cell = implicitCell(wb, sheet, ast.a);
      if (cell) return resolveCell(wb, cell.sheet, cell.col, cell.row);
      const v = evalAst(wb, sheet, ast.a);
      if (Array.isArray(v)) {
        throw new CalcError("#VALUE!", "隐式交集 @ 的参数不是引用/区域，无法取交点");
      }
      return v;
    }
    case "tref": {
      // 结构化引用（第 401 批）：单格（本行单列等）回标量
      // 供运算，多格回数组供聚合扁平收集。
      const rect = tableRect(wb, ast.table, ast.spec);
      if (rect.c1 === rect.c2 && rect.r1 === rect.r2) {
        return resolveCell(wb, rect.sheet, rect.c1, rect.r1);
      }
      return rectValues(wb, rect);
    }
    case "array": {
      // 数组常量（第 413 批）：行优先扁平收集供聚合类函数；
      // 错误元素整组按原错误码传播（同区域内错误格口径，
      // 未做逐元素错误值，INDEX 选非错误元素同样传播）。
      const out: SheetValue[] = [];
      for (const row of ast.rows) {
        for (const v of row) {
          if (v !== null && typeof v === "object") {
            throw new CalcError(v.err, `数组常量含错误元素 ${v.err}`);
          }
          out.push(v);
        }
      }
      return out;
    }
    case "name": return evalDefinedName(wb, sheet, ast.v, ast.sheet);
    case "call": {
      // 数组结果/数组参数函数（第 417 批）：回扁平数组供
      // 聚合收集（行列尺寸经 gridArg 保留），标量 IF 解包
      // 回标量；裸公式格由 scalar 明示 #VALUE! 无溢出。
      const operand = arrayCallGrid(wb, sheet, ast);
      if (operand) {
        return operand.isArray
          ? operand.values
          : operand.values[0] as SheetValue;
      }
      return evalCall(wb, sheet, ast.name, ast.args);
    }
    case "unary":
    case "binary": {
      // 数组运算（第 415 批）：任一侧为数组时逐元素运算
      // 并广播，回扁平数组供聚合收集（行列尺寸经 gridArg
      // 保留）；两侧皆标量回标量，口径同此前。
      const operand = evalOperand(wb, sheet, ast);
      return operand.isArray ? operand.values : operand.values[0] as SheetValue;
    }
  }
}

function evalFormula(wb: Workbook, sheet: string, formula: string): SheetValue {
  const src = formula.startsWith("=") ? formula.slice(1) : formula;
  if (src.length > SHEET_CALC_MAX_FORMULA_CHARS) {
    throw new CalcError("#VALUE!", `公式超过上限 ${SHEET_CALC_MAX_FORMULA_CHARS} 字`);
  }
  const ast = new Parser(tokenize(src)).parse();
  return scalar(evalAst(wb, sheet, ast), "公式结果");
}

/**
 * 整簿求值：公式格重算（不信缓存值），非公式格原样；单格错误
 * 进 errors 清单不拖垮整表。循环引用相关格都报 #CYCLE!。
 * definedNames 为工作簿级/表级定义名（第 365 批）：名字不合法
 * （引用形状/TRUE/FALSE/R/C）、同作用域重复、表级作用域表不
 * 存在都明示抛错，不静默覆盖。
 */
/** 定义名合法性（第 365 批，内部/外部定义名共用）。 */
function checkDefinedName(raw: string): string {
  const name = raw.trim();
  if (!/^[A-Za-z_\\\u3400-\u9fff][A-Za-z0-9_.\\\u3400-\u9fff?]*$/.test(name)
    || /^\$?[A-Za-z]{1,3}\$?[0-9]+$/.test(name)
    || /^[RC]$/i.test(name) || /^[RC][0-9]+$/i.test(name)
    || /^R[0-9]+C[0-9]+$/i.test(name)
    || /^(TRUE|FALSE)$/i.test(name)) {
    throw new Error(`定义名不合法：${raw}`);
  }
  return name;
}

export function evaluateWorkbook(
  sheets: SheetInput[], definedNames: DefinedNameInput[] = [],
  tables: TableInput[] = [], options: SheetEvalOptions = {},
): SheetEvalResult {
  // 易失函数注入点（第 411 批）：now 定格在求值开始，
  // 不合法的 Date 明示抛错，不静默换系统时钟。
  const given = options.now ?? new Date();
  if (!(given instanceof Date) || Number.isNaN(given.getTime())) {
    throw new Error(`求值选项 now 不是合法日期：${options.now}`);
  }
  // 复制定格：求值途中调用方改原 Date 对象不影响本轮。
  const now = new Date(given.getTime());
  const wb: Workbook = {
    sheets: new Map(), memo: new Map(), visiting: [],
    names: new Map(), nameVisiting: [], extentCache: new Map(),
    tables: new Map(), rowVisibility: new Map(),
    now, random: options.random ?? Math.random,
    external: new Map(), externalOrder: new Map(),
  };
  for (const s of sheets) {
    if (wb.sheets.has(s.name)) throw new Error(`表名重复：${s.name}`);
    const map = new Map<string, SheetCellInput>();
    for (const c of s.cells) map.set(c.ref.toUpperCase(), c);
    wb.sheets.set(s.name, map);
    // 行可见性（第 407 批）：行号须为 1–1048576 整数，
    // 重复行号去重；同一行同时在两清单时筛选口径优先
    // （SUBTOTAL 全部编号都忽略，见 rowExcluded）。
    const rowSet = (rows: number[] | undefined, what: string): Set<number> => {
      const set = new Set<number>();
      for (const r of rows ?? []) {
        if (!Number.isInteger(r) || r < 1 || r > MAX_ROW) {
          throw new Error(`表 ${s.name} 的${what}行号不合法：${r}`);
        }
        set.add(r);
      }
      return set;
    };
    wb.rowVisibility.set(s.name, {
      hidden: rowSet(s.hiddenRows, "隐藏"),
      filtered: rowSet(s.filteredRows, "筛选隐藏"),
    });
  }
  // 外部链接缓存登记（第 435 批）：数组序即 [1]、[2] 序号，
  // 簿名形别名同指一份格表；簿名重复、簿内表名重复、外部
  // 定义名作用域表不存在/同作用域重复都明示抛错。
  const seenBookNames = new Set<string>();
  (options.externalBooks ?? []).forEach((book, idx) => {
    const indexKey = `#${idx + 1}`;
    const nameKey = book.name?.trim()
      ? `@${(book.name.trim().split(/[\\/]/).pop() as string).toLowerCase()}`
      : null;
    if (nameKey) {
      if (seenBookNames.has(nameKey)) {
        throw new Error(`外部工作簿名重复：${book.name}`);
      }
      seenBookNames.add(nameKey);
    }
    const orderIndex: string[] = [];
    const orderName: string[] = [];
    const seenSheets = new Set<string>();
    for (const s of book.sheets) {
      if (seenSheets.has(s.name)) {
        throw new Error(
          `外部工作簿 [${idx + 1}]${book.name ? ` ${book.name}` : ""} 表名重复：${s.name}`,
        );
      }
      seenSheets.add(s.name);
      const map = new Map<string, SheetCellInput>();
      for (const c of s.cells) map.set(c.ref.toUpperCase(), c);
      const keyIndex = `${EXT_MARK}${indexKey}\u0000${s.name}`;
      wb.external.set(keyIndex, map);
      orderIndex.push(keyIndex);
      if (nameKey) {
        const keyName = `${EXT_MARK}${nameKey}\u0000${s.name}`;
        wb.external.set(keyName, map);
        orderName.push(keyName);
      }
    }
    wb.externalOrder.set(indexKey, orderIndex);
    if (nameKey) wb.externalOrder.set(nameKey, orderName);
    for (const def of book.definedNames ?? []) {
      const name = checkDefinedName(def.name);
      if (!def.formula.trim()) {
        throw new Error(`外部定义名 ${name} 公式为空`);
      }
      if (def.sheet !== undefined && !seenSheets.has(def.sheet)) {
        throw new Error(
          `外部定义名 ${name} 的作用域表不存在：[${idx + 1}]${def.sheet}`,
        );
      }
      // sheet 字段存外部语境键：定义公式里的裸表名按本簿解析。
      const scopeIndex = def.sheet !== undefined
        ? `${EXT_MARK}${indexKey}\u0000${def.sheet}`
        : `${EXT_MARK}${indexKey}\u0000`;
      const keyIndex = `${scopeIndex}\u0000${name.toUpperCase()}`;
      if (wb.names.has(keyIndex)) {
        throw new Error(
          `外部定义名重复：${displaySheet(scopeIndex)}!${name}`,
        );
      }
      const stored: DefinedNameInput = { ...def, name, sheet: scopeIndex };
      wb.names.set(keyIndex, stored);
      if (nameKey) {
        const scopeName = def.sheet !== undefined
          ? `${EXT_MARK}${nameKey}\u0000${def.sheet}`
          : `${EXT_MARK}${nameKey}\u0000`;
        wb.names.set(`${scopeName}\u0000${name.toUpperCase()}`, stored);
      }
    }
  });
  for (const def of definedNames) {
    const name = checkDefinedName(def.name);
    if (!def.formula.trim()) throw new Error(`定义名 ${name} 公式为空`);
    if (def.sheet !== undefined && !wb.sheets.has(def.sheet)) {
      throw new Error(`定义名 ${name} 的作用域表不存在：${def.sheet}`);
    }
    const key = `${def.sheet ?? ""}\u0000${name.toUpperCase()}`;
    if (wb.names.has(key)) {
      throw new Error(`定义名重复：${def.sheet ? `${def.sheet}!` : ""}${name}`);
    }
    wb.names.set(key, { ...def, name });
  }
  for (const table of tables) {
    // 表格登记（第 401 批）：名字口径同定义名，与工作簿级
    // 定义名/另一表格重名、所在表不存在、区域不合法、列名
    // 个数对不上或重复都明示抛错，不静默覆盖/猜。
    const name = table.name.trim();
    if (!/^[A-Za-z_\\\u3400-\u9fff][A-Za-z0-9_.\\\u3400-\u9fff?]*$/.test(name)
      || /^\$?[A-Za-z]{1,3}\$?[0-9]+$/.test(name)
      || /^[RC]$/i.test(name) || /^[RC][0-9]+$/i.test(name)
      || /^R[0-9]+C[0-9]+$/i.test(name)
      || /^(TRUE|FALSE)$/i.test(name)) {
      throw new Error(`表格名不合法：${table.name}`);
    }
    if (wb.tables.has(name.toUpperCase())) {
      throw new Error(`表格名重复：${name}`);
    }
    if (wb.names.has(`\u0000${name.toUpperCase()}`)) {
      throw new Error(`表格名与工作簿级定义名重名：${name}`);
    }
    const cells = wb.sheets.get(table.sheet);
    if (!cells) throw new Error(`表格 ${name} 所在表不存在：${table.sheet}`);
    const m = /^\$?([A-Za-z]{1,3})\$?([0-9]+)(?::\$?([A-Za-z]{1,3})\$?([0-9]+))?$/
      .exec(table.ref.trim());
    if (!m) throw new Error(`表格 ${name} 区域不合法：${table.ref}`);
    const cA = colToIndex((m[1] as string).toUpperCase());
    const rA = Number(m[2]);
    const cB = m[3] === undefined ? cA : colToIndex((m[3] as string).toUpperCase());
    const rB = m[4] === undefined ? rA : Number(m[4]);
    const c1 = Math.min(cA, cB);
    const c2 = Math.max(cA, cB);
    const r1 = Math.min(rA, rB);
    const r2 = Math.max(rA, rB);
    if (c2 > MAX_COL || r1 < 1 || r2 > MAX_ROW) {
      throw new Error(`表格 ${name} 区域越界：${table.ref}`);
    }
    const header = table.headerRow ?? true;
    const totals = table.totalsRow ?? false;
    if (r2 - r1 + 1 < (header ? 1 : 0) + (totals ? 1 : 0) + 1) {
      throw new Error(`表格 ${name} 区域 ${table.ref} 没有数据行`);
    }
    const width = c2 - c1 + 1;
    let columns: string[];
    if (table.columns !== undefined) {
      if (table.columns.length !== width) {
        throw new Error(
          `表格 ${name} 列名个数 ${table.columns.length} 与区域宽度 ${width} 对不上`,
        );
      }
      columns = table.columns.map((c) => c.trim());
      if (columns.some((c) => c === "")) {
        throw new Error(`表格 ${name} 列名为空`);
      }
    } else if (header) {
      columns = [];
      for (let col = c1; col <= c2; col++) {
        const v = cells.get(`${indexToCol(col)}${r1}`)?.value;
        columns.push(
          v === null || v === undefined || v === ""
            ? `Column${col - c1 + 1}` : String(v),
        );
      }
    } else {
      columns = Array.from({ length: width }, (_, i) => `Column${i + 1}`);
    }
    const seen = new Set<string>();
    for (const c of columns) {
      if (seen.has(c.toLowerCase())) {
        throw new Error(`表格 ${name} 列名重复：${c}`);
      }
      seen.add(c.toLowerCase());
    }
    wb.tables.set(name.toUpperCase(), {
      name, sheet: table.sheet, c1, r1, c2, r2, header, totals, columns,
    });
  }
  const errors: SheetEvalResult["errors"] = [];
  const outSheets = sheets.map((s) => ({
    name: s.name,
    cells: s.cells.map((c): SheetCellResult => {
      const ref = c.ref.toUpperCase();
      const base: SheetCellResult = { ref, value: null };
      if (c.formula !== undefined) base.formula = c.formula;
      try {
        const r = parseRefText(ref);
        if (!r) throw new CalcError("#REF!", `单元格引用不合法：${c.ref}`);
        base.value = resolveCell(wb, s.name, r.col, r.row);
      } catch (e) {
        if (!(e instanceof CalcError)) throw e;
        base.error = e.code;
        base.detail = e.message;
        errors.push({ sheet: s.name, ref, error: e.code, detail: e.message });
      }
      return base;
    }),
  }));
  return { sheets: outSheets, errors };
}

// ---------- 透视汇总 ----------
export type PivotAgg = "sum" | "count" | "average" | "min" | "max";

export interface PivotSpec {
  /** 行字段：表头文本或列字母（如 A）。 */
  rowField: string;
  /** 可选列字段：表头文本或列字母。 */
  columnField?: string;
  /** 值字段：表头文本或列字母（count 时可省略，数记录数）。 */
  valueField?: string;
  agg: PivotAgg;
  /** 表头行号（1 起，默认 1）。 */
  headerRow?: number;
}

export interface PivotResult {
  sheet: string;
  agg: PivotAgg;
  rowField: string;
  columnField: string | null;
  valueField: string | null;
  rowKeys: string[];
  columnKeys: string[];
  /** cells[row][col]，无数据为 null；无列字段时每行只有一列。 */
  cells: (number | null)[][];
  rowTotals: (number | null)[];
  columnTotals: (number | null)[];
  grandTotal: number | null;
  /** 参与汇总的数据行数（表头以下、行字段非空）。 */
  records: number;
  /** 值字段非数值被忽略的行数（count 不计）。 */
  ignoredValues: number;
}

function keySort(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && a.trim() !== "" && b.trim() !== "") return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

function aggregate(values: number[], records: number, agg: PivotAgg): number | null {
  if (agg === "count") return records;
  if (values.length === 0) return null;
  switch (agg) {
    case "sum": return values.reduce((a, b) => a + b, 0);
    case "average": return values.reduce((a, b) => a + b, 0) / values.length;
    case "min": return Math.min(...values);
    case "max": return Math.max(...values);
  }
}

/**
 * 透视汇总：先整簿求值（公式格用重算值），再按字段分组。
 * 字段按表头文本匹配，匹配不到且是列字母则按列取；都对不上
 * 明示报错并列出现有表头。总计从原始记录算。
 */
export function pivotWorkbook(
  sheets: SheetInput[], sheetName: string, spec: PivotSpec,
  definedNames: DefinedNameInput[] = [],
  tables: TableInput[] = [], options: SheetEvalOptions = {},
): PivotResult {
  if (!["sum", "count", "average", "min", "max"].includes(spec.agg)) {
    throw new Error(`透视聚合不合法：${spec.agg}`);
  }
  if (spec.agg !== "count" && !spec.valueField) {
    throw new Error(`透视 ${spec.agg} 需要 valueField`);
  }
  const evaluated = evaluateWorkbook(sheets, definedNames, tables, options);
  const sheet = evaluated.sheets.find((s) => s.name === sheetName);
  if (!sheet) {
    throw new Error(`没有表「${sheetName}」（现有：${evaluated.sheets.map((s) => s.name).join("、")}）`);
  }
  const headerRow = spec.headerRow ?? 1;
  if (!Number.isInteger(headerRow) || headerRow < 1) throw new Error(`表头行不合法：${headerRow}`);
  const byRef = new Map<string, SheetCellResult>();
  let maxRow = headerRow;
  for (const c of sheet.cells) {
    byRef.set(c.ref, c);
    const r = parseRefText(c.ref);
    if (r && r.row > maxRow) maxRow = r.row;
  }
  if (maxRow - headerRow > SHEET_PIVOT_MAX_ROWS) {
    throw new Error(`透视数据行超过上限 ${SHEET_PIVOT_MAX_ROWS}`);
  }
  const headers = new Map<string, number>();
  for (const c of sheet.cells) {
    const r = parseRefText(c.ref);
    if (!r || r.row !== headerRow || c.value === null) continue;
    const text = String(c.value);
    if (headers.has(text)) throw new Error(`表头重复，无法按名透视：${text}`);
    headers.set(text, r.col);
  }
  const fieldCol = (field: string, what: string): number => {
    const byHeader = headers.get(field);
    if (byHeader !== undefined) return byHeader;
    if (/^[A-Za-z]{1,3}$/.test(field)) return colToIndex(field.toUpperCase());
    throw new Error(`${what}「${field}」对不上表头（现有：${[...headers.keys()].join("、") || "无"}）`);
  };
  const rowCol = fieldCol(spec.rowField, "行字段");
  const colCol = spec.columnField ? fieldCol(spec.columnField, "列字段") : null;
  const valCol = spec.valueField ? fieldCol(spec.valueField, "值字段") : null;

  interface Bucket { values: number[]; records: number }
  const buckets = new Map<string, Bucket>();
  const rowTotalsRaw = new Map<string, Bucket>();
  const colTotalsRaw = new Map<string, Bucket>();
  const grand: Bucket = { values: [], records: 0 };
  const rowKeySet = new Set<string>();
  const colKeySet = new Set<string>();
  let records = 0;
  let ignoredValues = 0;
  const push = (map: Map<string, Bucket>, key: string, value: number | null): void => {
    let b = map.get(key);
    if (!b) { b = { values: [], records: 0 }; map.set(key, b); }
    b.records++;
    if (value !== null) b.values.push(value);
  };

  for (let row = headerRow + 1; row <= maxRow; row++) {
    const rowCell = byRef.get(`${indexToCol(rowCol)}${row}`);
    if (!rowCell || rowCell.value === null || rowCell.value === "") continue;
    const rowKey = toText(rowCell.value);
    const colKey = colCol === null
      ? ""
      : toText(byRef.get(`${indexToCol(colCol)}${row}`)?.value ?? null);
    let value: number | null = null;
    if (valCol !== null) {
      const vc = byRef.get(`${indexToCol(valCol)}${row}`);
      if (vc && typeof vc.value === "number") value = vc.value;
      else if (spec.agg !== "count") ignoredValues++;
    }
    records++;
    rowKeySet.add(rowKey);
    if (colCol !== null) colKeySet.add(colKey);
    push(buckets, `${rowKey}\u0000${colKey}`, value);
    push(rowTotalsRaw, rowKey, value);
    push(colTotalsRaw, colKey, value);
    grand.records++;
    if (value !== null) grand.values.push(value);
  }

  const rowKeys = [...rowKeySet].sort(keySort);
  const columnKeys = colCol === null ? [""] : [...colKeySet].sort(keySort);
  const cells = rowKeys.map((rk) => columnKeys.map((ck) => {
    const b = buckets.get(`${rk}\u0000${ck}`);
    return b ? aggregate(b.values, b.records, spec.agg) : null;
  }));
  return {
    sheet: sheetName,
    agg: spec.agg,
    rowField: spec.rowField,
    columnField: spec.columnField ?? null,
    valueField: spec.valueField ?? null,
    rowKeys,
    columnKeys: colCol === null ? [] : columnKeys,
    cells,
    rowTotals: rowKeys.map((rk) => {
      const b = rowTotalsRaw.get(rk) as Bucket;
      return aggregate(b.values, b.records, spec.agg);
    }),
    columnTotals: columnKeys.map((ck) => {
      const b = colTotalsRaw.get(ck);
      return b ? aggregate(b.values, b.records, spec.agg) : null;
    }),
    grandTotal: aggregate(grand.values, grand.records, spec.agg),
    records,
    ignoredValues,
  };
}

/** 透视结果 Markdown 表（空组写 —，总计单列）。 */
export function exportPivotMarkdown(p: PivotResult): string {
  const fmt = (v: number | null): string => v === null ? "—" : String(Math.round(v * 1e10) / 1e10);
  const cols = p.columnKeys.length > 0 ? p.columnKeys : [`${p.agg}(${p.valueField ?? "记录"})`];
  const lines = [
    `| ${p.rowField} | ${cols.join(" | ")} | 总计 |`,
    `| --- | ${cols.map(() => "---").join(" | ")} | --- |`,
  ];
  p.rowKeys.forEach((rk, i) => {
    lines.push(`| ${rk} | ${(p.cells[i] as (number | null)[]).map(fmt).join(" | ")} | ${fmt(p.rowTotals[i] ?? null)} |`);
  });
  lines.push(`| 总计 | ${p.columnTotals.map(fmt).join(" | ")} | ${fmt(p.grandTotal)} |`);
  return lines.join("\n");
}
