// src/pdfText.ts — 第 141 批：PDF 输入结构（缺口第二梯队办公）。
//
// 只做文本层提取：解析内容流（FlateDecode 解压）里的 Tj/TJ/'/"
// 文本绘制操作，还原字面量/十六进制字符串。没有文本层（扫描件/
// 图片型 PDF）明示 needsOcr=true——OCR 未接，不假装能读图。
//
// 第 173 批：接 ToUnicode CMap（pdfCmap 叶模块，与 knowledge 共用
// 解析）——按内容流 Tf 当前字体、Resources 字体名→字体对象→
// /ToUnicode 引用定位映射，十六进制/字面量串按 CMap 解码；映射
// 不到且非 ASCII 的串跳过并计数明示，不返回乱码。无字体名映射
// 的 ToUnicode 明示警告。
//
// 第 174 批：接 /Differences 自定义编码——字体 /Encoding 内联
// dict 或引用对象里的 Differences 数组（码→字形名），字形名按
// uniXXXX/uXXXXX/单字/常用名表解 Unicode；ToUnicode 优先，
// 未知字形名跳过计数不返回乱码。第 203 批扩字形名表
// （Latin-1/拉丁扩展/标点/数学/希腊全表）并认「_」合字名。
//
// 第 192 批：接压缩对象流 /ObjStm——现代 PDF 常把字体/页面/
// 信息等非流对象压进 ObjStm，此前字体名映射、页数、标题会
// 系统性漏读。展开后与普通对象同口径参与定位；形状/过滤器/
// 上限不合的整流明示失败计数，不部分展开冒充完整。
//
// 第 193 批：接 xref 表/流权威定位——增量更新后被删除（free
// 条目）或被新世代取代的旧对象此前仍被全文件扫描读到，旧内容
// 流/旧页/旧标题会冒充现行。解析 startxref 链（xref 表、xref
// 流含 PNG/TIFF predictor、/Prev 链、混合文件 /XRefStm），按
// 条目选对象：type1 认偏移处出现、type2 认指定 ObjStm 展开、
// type0 与未登记对象排除；trailer /Info 定位标题/作者。xref
// 缺失/首段坏/条目全对不上时回退全文件扫描并明示警告。
//
// 第 194 批：xref 偏移整体平移修复——文件被加前缀/截断拼接后
// startxref 与条目偏移整体错位同一字节数，此前只能回退全文件
// 扫描（被删对象冒充现行）。按候选段位置/startxref 差与条目
// 偏移/实际出现位置差投票推平移量，多条目佐证才采用，结果带
// xrefOffsetShift 明示；佐证不足不猜、维持回退口径。
//
// 第 212 批：xref 非整体错位修复——文件中间插入/删除字节后，
// 插入点之前的条目偏移仍对、之后整体错位同一差值，194 批
// 整体平移试算会把对的条目试坏而放弃，错位对象整批未读。
// 现要求已有条目按原偏移对上作锚点，错位条目按「实际唯一
// 出现位置与登记偏移之差」分组，同差值 ≥2 条才整组修复
// （对象号/世代须精确、全文只出现一次，多出现可能是被取代
// 旧版不猜；单条错位/各差不同不猜）；ObjStm 本体修复后其
// type2 压缩对象随之定位。结果带 xrefRecoveredEntries 明示，
// free/未登记口径不变。
//
// 第 195 批：文本版面行重建（基础）——此前 Td/TD 一律换行
// （同行横向移位也断行）、Tm 绝对定位被忽略（生成器逐行 Tm
// 定位的行全部粘连）、'/\" 换行落在文本之后。现跟踪行矩阵
// 近似位置（Td/TD/Tm/T*/TL/BT）与字号，移动先记 pending
// 分隔、下一段文本前才落：纵向移位或 Tm 的 y 变化超过半个
// 字号判换行，同行大横向间隔判空格，'/\" 换行在文本之前；
// 结果带 layoutLineBreaks 明示插入的换行数。
//
// 第 196 批：双栏阅读顺序重排——双栏版面常按行交错绘制
// （左1 右1 左2 右2…），按绘制顺序拼会左右串行。片段位置
// 证据足时（x 起点聚成两簇、簇间大间隔、两栏 y 范围重叠、
// 绘制顺序在两栏间多次交错、栏内 y 单调下行）按左栏自上而
// 下、再右栏重排，结果带 layoutColumns=2 明示；证据不足
// （单栏、已是栏序绘制、位置未知、片段含内嵌换行）不猜、
// 维持绘制顺序。两列表格与双栏几何上难区分，行数多时可能
// 按栏重排，登记残余。
//
// 第 197 批：多栏阅读顺序重排——196 批只认双栏，三栏报纸式
// 版面按行交错绘制（左1 中1 右1 左2…）仍左右串行。泛化为
// 2–4 栏：x 起点按大间隔切簇、每簇同 196 批口径（≥3 片段、
// 散布 ≤48 且小于相邻间隔、≥3 个不同 y、栏内 y 单调下行），
// 相邻栏 y 范围须重叠，绘制交错切换 ≥2×栏数−1 次才重排
// （栏数越多证据门槛越高），结果带 layoutColumns=栏数明示；
// 5 栏以上/任一簇证据不足不猜、维持绘制顺序。
//
// 第 201 批：五至六栏——197 批 5 簇以上一律不猜，窄栏报纸/
// 期刊式五六栏仍串行。栏数上限放宽到 6，但 5 栏以上门槛
// 更高：每栏 ≥4 片段且 ≥4 个不同 y（2–4 栏仍 ≥3），其余
// 口径不变；7 栏以上/任一栏不足不猜。无框线表格仍优先于
// 分栏（短单元格整齐对齐先认表），不冒充栏。
//
// 第 208 批：七至八栏——201 批 7 簇以上一律不猜，窄栏
// 报纸式七八栏仍串行。栏数上限放宽到 8，但 7 栏以上门槛
// 再抬一档：每栏 ≥5 片段且 ≥5 个不同 y（5–6 栏 ≥4、
// 2–4 栏 ≥3），其余口径不变；9 栏以上/任一栏不足不猜。
//
// 第 210 批：九至十栏——208 批 9 簇以上一律不猜，窄栏
// 报纸式九十栏仍串行。栏数上限放宽到 10，但 9 栏以上门槛
// 再抬一档：每栏 ≥6 片段且 ≥6 个不同 y（7–8 栏 ≥5、
// 5–6 栏 ≥4、2–4 栏 ≥3），其余口径不变；11 栏以上/
// 任一栏不足不猜。无框线表格仍优先于分栏。
//
// 第 211 批：十一至十二栏——210 批 11 簇以上一律不猜，窄栏
// 报纸式十一十二栏仍串行。栏数上限放宽到 12，但 11 栏以上
// 门槛再抬一档：每栏 ≥7 片段且 ≥7 个不同 y（9–10 栏 ≥6、
// 7–8 栏 ≥5、5–6 栏 ≥4、2–4 栏 ≥3），其余口径不变；
// 13 栏以上/任一栏不足不猜。无框线表格仍优先于分栏。
//
// 第 338 批：十三至十六栏——211 批 13 簇以上一律不猜，
// 宽幅窄栏版面十三至十六栏仍串行。栏数上限放宽到 16，但
// 13–14 栏门槛再抬一档（每栏 ≥8 片段且 ≥8 个不同 y）、
// 15–16 栏再抬一档（每栏 ≥9 片段且 ≥9 个不同 y），其余
// 口径不变；17 栏以上/任一栏不足不猜。无框线表格仍优先
// 于分栏。
//
// 第 339 批：十七至二十栏——338 批 17 簇以上一律不猜，
// 超宽幅窄栏版面十七至二十栏仍串行。栏数上限放宽到 20，
// 但 17–18 栏门槛再抬一档（每栏 ≥10 片段且 ≥10 个不同
// y）、19–20 栏再抬一档（每栏 ≥11 片段且 ≥11 个不同
// y），其余口径不变；21 栏以上/任一栏不足不猜。无框线
// 表格仍优先于分栏。
//
// 第 198 批：表格结构重建（带框线）——多列表格与多栏几何
// 难区分，此前带框线表格也可能被按栏重排。现以描边线段
// （m/l 直线与 re 矩形）为强证据：横线 ≥3 条、竖线 ≥2 条
// 围出网格且全部文本片段落在网格内时，按行（y 聚类）与列
// （竖线分界）重建为制表符分隔行，空格保留，结果带
// layoutTables 明示；无框线不猜（无框线表格仍可能按栏
// 重排，登记残余）。
//
// 第 199 批：混排页整表重建——网格外有标题/脚注时此前整表
// 放弃。现网格内片段成表，网格外片段整段在网格上方或下方
// 时按行聚类拼在表前/表后；与网格纵向重叠的侧边文本阅读
// 顺序难定，仍不猜。
//
// 第 200 批：无框线表格重建——此前无框线表格可能被分栏
// 重排按栏拼。现以行列几何为证据：连续 ≥4 行同 y 多片段、
// x 起点聚成 2–8 个紧簇（簇内散布 ≤12）、每行片段分属不同
// 列、单元格填充率 ≥70% 且每列出现于 ≥60% 行、至少半数行
// 占满全部列、单元格文本 ≤64 字时，按行制表符重建（空位
// 保留），表前/表后单片段行作标题/脚注保留；结果带
// layoutBorderlessTables 明示。证据不足（长文本栏、列散布
// 大、填充稀疏、多段候选）不猜、维持原口径。
//
// 第 213 批：同页多内容流合并——/Contents 数组按规范是
// 一条逻辑流，此前逐流抽取，片段拆在两条流里的分栏/表格
// 证据被切开无法重建。现页树排定后同页流内容按引用序
// 拼接再抽取（streams 一页一项），结果带
// mergedPageContentStreams 明示合并页数；无页树/未引用流
// 仍逐流。跨页栏续排仍不做（页间顺序即阅读顺序）。
//
// 第 214 批：书签大纲——Catalog→/Outlines→/First 沿
// /Next//First 遍历，标题/层级/折叠明示，目标页只认
// /Dest 或 GoTo /D 数组页引用按页序换算，命名目标不猜
// 页号；成环/超深/超上限/引用缺失明示截断，inspect pdf
// 展示大纲段。
//
// 第 221 批：文档元数据——此前只读 Info 标题/作者，主题/
// 关键词/生成工具/日期与 XMP 整批不可见，研究/办公溯源
// 无据。现 Info 全字段 + 自定义条目、Catalog→/Metadata
// XMP 常用字段分开列（不一致不合并猜测），日期规范化，
// 引用缺失/Subtype 非 XML/结构损坏明示，inspect pdf 展示。
//
// 第 224 批：XMP 其余命名空间——221 批只认 dc/pdf/xmp
// 常用十项，dc 其余项与 xmpRights 版权/xmpMM 文档标识/
// photoshop 等整批不可见。现按本地名映射常用字段，
// 其余条目进 xmp.custom（上限 100，结构型无文本值不列），
// xmlns 声明不再当属性。
//
// 第 225 批：XMP 结构型条目字段级展开——History 版本
// 历史/DerivedFrom 派生来源/ManagedFrom/Versions/
// Ingredients 此前整批不列，溯源链断裂。现按 struct
// 字段逐项展开（parseType Resource/内嵌 Description/
// 属性形态都认，嵌套 struct 以点号前缀展平），清单
// 上限 100 超限明示，空结构不列不猜。
//
// 第 226 批：XMP 其余 struct 型条目通用展开——xmpTPg
// 色板/字体清单、MaxPageSize 页面尺寸等未点名的结构型
// 条目此前整批不列。现清单 struct（Bag/Seq/Alt 的 li
// 全为 struct 形态）与单 struct（子字段/内嵌 Description/
// 纯属性形态）按本地名进 xmp.structs 字段级展开，纯
// 文本清单仍走 custom，混合形态不猜、维持 custom。
//
// 第 228 批：图片清单——此前图片 XObject 整批不可见，
// 扫描件/图文混排 PDF 看不到有几张图、多大、什么编码，
// 且图片流混在流清单里、字节含 Tj 字样时会冒充页面文本。
// 现按页树顺序读各页 Resources（可继承）→/XObject 的
// /Subtype/Image 条目（Form XObject 嵌套递归、页 /Thumb
// 缩略图、未被页面引用的孤儿图附后页属不明），列尺寸/
// 位深/色彩空间/过滤器/编码字节数/掩膜/图层，只列不导出
// 不解码；图片流从正文抽取排除。清单是资源引用口径，
// 不保证每张都被 Do 绘制；内嵌图片 BI/EI 只警告未列。
//
// 第 229 批：图片绘制位置与内嵌图片——228 批清单是资源
// 引用口径，看不到图实际画在哪、多大，BI/EI 内嵌图也
// 整批未列。现扫页内容流 q/Q/cm/Do 追踪 CTM（Form
// XObject 按其 Matrix 与 Resources 递归），给图片条目
// 带 placements（页/包围盒 pt/变换矩阵）；BI…ID…EI
// 内嵌图按缩写字典（W/H/BPC/CS/F/IM 等）入清单并带
// 绘制位置，内嵌数据从文本抽取剥离（字节含 Tj 不冒充
// 文本层）。批注外观/备选图仍未读。
//
// 第 236 批：批注外观绘制位置与内嵌图——235 批只列
// 外观 Resources 图片，看不到外观流内 Do 实际画在哪、
// 多大，BI/EI 内嵌图也整批未列。现扫挂页批注 /AP
// 外观流（N/R/D 与状态子字典）q/Q/cm/Do 与 BI…EI，
// 基变换为外观 Matrix 后平移到批注 Rect 左下（Rect
// 形状不合明示、按外观坐标列），placements 记到
// annotation 图片条目，内嵌图带 annotation 标记归页；
// 同流同 Rect 只扫一次（N/R/D 共用不重复记），同流
// 不同 Rect 逐处记。未挂页/无页树外观仍不扫。
//
// 第 237 批：未挂页/无页树批注外观字体与图片——孤儿
// 批注、只在 AcroForm /Fields 里的 Widget、无页树时
// 外观 Resources 字体/图片此前只能孤儿列页属不明，
// 外观 Do/BI 绘制也不扫。现全对象扫未挂页批注 /AP
// （挂页批注与页 /Annots 数组不重复扫，只认 N/R/D 与
// 状态子字典），字体/图片带 annotation 标记、页属
// 不明明示，外观绘制位置同样记（placement 页缺省
// 不猜），内嵌图带 annotation 标记；同名同对象去重、
// 同流同 Rect 只扫一次口径不变。
//
// 第 232 批：内嵌图数据精确界定——229 批按空白+EI 扫描
// 定界，数据内恰含空白+EI 会提前结束、余下字节冒充
// 内容流。现先认声明长度 /L（或 /Length）：该处恰为
// 空白+EI 才按声明长度精确截取；无声明且无过滤器时按
// 宽/高/位深/色彩空间分量算原始字节数（行按字节对齐）
// 同样须与 EI 位置吻合才用。声明长度形状不合或与 EI
// 位置对不上时明示警告、回退空白+EI 扫描不猜。
//
// 第 246 批：Catalog 文档设置/输出意图/文章线索——
// /Version//PageMode//PageLayout//ViewerPreferences/
// /URI /Base//NeedsRendering 此前整批不可见，打开方式与
// 打印偏好无从核对；/OutputIntents 色彩条件与 ICC
// profile 不可见；/Threads bead 链阅读顺序不可见。现
// 只读列明：名字原样、未知枚举明示警告，偏好已知键按
// 类型校验、未知键 custom，ICC 只报对象号/字节数/分量
// 不导出且流排除正文，线索沿 /F→/N 走、未挂 Catalog
// 的 Thread 标 unattached；不应用设置、不跟随线索。
//
// 第 256 批：加密字典清单与精确定位——此前全文任意位置
// 出现 /Encrypt 字样（正文/元数据提及也算）就整份拒绝，
// 且拒绝时看不到加密方式/权限位。现只认最新 trailer
// （xref 首段或回退时最后一个 trailer 字典）的 /Encrypt
// （引用或内联字典），describePdfEncryption 只读列明
// Filter/SubFilter/V/R/Length/P 权限位解码/EncryptMetadata/
// StmF·StrF·EFF 与 CF 密码过滤器，O/U/OE/UE/Perms 只报
// 字节数绝不导出密钥材料、不试密码不解密；extractPdfText
// 仍明示拒绝，错误信息带加密摘要。
//
// 诚实边界：不做二十一栏以上/跨页栏续排，行
// 分隔与分栏为位置近似判定；加密 PDF 明示拒绝。
// 假文件守卫，未在真 PDF 语料上全量验证。
import { inflateSync } from "node:zlib";
import { decodeWithCmap, parseToUnicodeCMap, type PdfCmap } from "./pdfCmap.ts";

export const PDF_TEXT_MAX_BYTES = 64 * 1024 * 1024;
export const PDF_TEXT_MAX_STREAMS = 2000;
export const PDF_TEXT_MAX_CHARS = 1_000_000;
/** 第 192 批：单个 ObjStm 最多展开对象数 / 全文展开总数上限。 */
export const PDF_OBJSTM_MAX_PER_STREAM = 10_000;
export const PDF_OBJSTM_MAX_TOTAL = 20_000;
/** 第 193 批：xref 链段数 / 条目总数上限。 */
export const PDF_XREF_MAX_SECTIONS = 32;
export const PDF_XREF_MAX_ENTRIES = 1_000_000;

export interface PdfTextStream {
  index: number;
  text: string;
}

/** 书签大纲条目（第 214 批）：depth 从 0 起，page 为目标页
 *  （1 起，按页树顺序；命名目标经第 215 批名字树解析，
 *  解析不到时缺省不猜）。第 259 批带条目细节与目标视图：
 *  /Count、/C 颜色、/F 样式、/SE 结构元素、/A 动作类型，
 *  目标名与 XYZ/Fit 等视图及参数只列不应用，认不出时
 *  缺省并明示警告。 */
export interface PdfOutlineEntry {
  title: string;
  depth: number;
  /** 大纲条目对象号。 */
  objectNum?: number;
  page?: number;
  /** /Count 原值（正=展开时可见后代数，负=折叠且绝对值
   *  为后代总数；无子条目时通常缺省）。 */
  count?: number;
  /** /Count 为负：该节点在阅读器里折叠（子条目仍列出）。 */
  collapsed?: boolean;
  /** /C RGB 颜色分量（三个 0..1 数）。 */
  color?: [number, number, number];
  /** /F 样式标志解码（1=italic、2=bold；显式 0 为空数组）。 */
  style?: string[];
  /** /F 中未识别的样式位（原样保留数值，不猜含义）。 */
  styleUnknownBits?: number;
  /** /SE 关联结构元素对象号（只列不展开）。 */
  structureElement?: number;
  /** /A 动作 /S 类型（只列不执行；GoTo 以外不换算本地页）。 */
  actionType?: string;
  /** 名字/字符串目标原名（解析不到也保留，不猜页号）。 */
  destName?: string;
  /** 显式目标视图名（XYZ/Fit/FitH/FitV/FitR/FitB/FitBH/
   *  FitBV；未知视图原样列并警告）。 */
  destView?: string;
  /** 视图参数（数或 null 保留当前值；个数与形态合规才列）。 */
  destParameters?: Array<number | null>;
}

/** 大纲根 /Outlines 清单（第 286 批，只列不应用）：根
 *  对象号（内嵌字典标 inline）、/Type、/First 与 /Last
 *  对象号、/Count 声明值与实际条目/顶层条目/最深层级
 *  对照，未识别键只列名不列值；声明与实际对不上明示
 *  警告不改写。无 /Outlines 时结果缺省。 */
export interface PdfOutlineRoot {
  objectNum?: number;
  inline?: boolean;
  /** /Type 名字原样（不是 Outlines 原样列并警告）。 */
  type?: string;
  firstObjectNum?: number;
  lastObjectNum?: number;
  /** /Count 声明值原样（可见条目数口径，不与实际总数
   *  强行对齐；绝对值超过实际条目数明示警告）。 */
  declaredCount?: number;
  /** 实际列出的条目总数（上限截断时为已列数）。 */
  entryCount: number;
  /** 顶层（depth 0）条目数。 */
  topLevelCount: number;
  /** 最深层级（0 起；无条目缺省）。 */
  maxDepth?: number;
  /** 未识别根键（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** 命名目标清单条目（第 260 批）：名字树与旧式 /Dests
 *  逐条列名/来源/目标页/视图，只列不应用；解析不到时
 *  page/view 缺省并明示警告，不猜。 */
export interface PdfNamedDestination {
  name: string;
  /** 来源：/Names 名字树或旧式 Catalog /Dests 字典。 */
  source: "name-tree" | "legacy-dests";
  /** 目标值是间接引用时的对象号。 */
  objectNum?: number;
  /** 换算的目标页（1 起，页树顺序；解析不到缺省）。 */
  page?: number;
  /** 值是名字/字符串别名时指向的另一命名目标名。 */
  aliasOf?: string;
  /** 显式目标视图名（未知视图原样列并警告）。 */
  view?: string;
  /** 视图参数（数或 null；个数与形态合规才列）。 */
  parameters?: Array<number | null>;
}

/** 批注一处外观流（第 230 批，只读列明不渲染）：kind 为
 *  /AP 的 N（正常）/R（悬停）/D（按下），state 为外观状态
 *  子字典的键（/AP /N 为子字典时逐状态列），bbox/matrix/
 *  encodedBytes 取外观流字典，认不出时缺省不猜。 */
export interface PdfAnnotationAppearance {
  kind: "normal" | "rollover" | "down";
  state?: string;
  objectNum?: number;
  bbox?: [number, number, number, number];
  matrix?: [number, number, number, number, number, number];
  encodedBytes?: number;
}

/** 媒体批注细节（第 263 批，只列不播放不导出）：Sound 列
 *  采样率/声道/位深/编码/压缩与流字节；Movie 列文件/宽高比/
 *  旋转/海报与激活模式；Screen 列呈现名/剪辑内容类型与
 *  文件/标题；RichMedia 列资产名/配置数/激活·停用条件；
 *  3D 列流字节/视图名/激活·停用条件/工具栏·导航器。
 *  认不出时字段缺省，不猜。 */
export interface PdfAnnotationMedia {
  kind: "sound" | "movie" | "screen" | "richMedia" | "threeD";
  /** 媒体流/字典对象号（Sound 流、3DD 流、Movie 字典、
   *  RichMediaContent、Screen 呈现字典）。 */
  objectNum?: number;
  /** 媒体流 /Length 编码字节数（内容不导出）。 */
  encodedBytes?: number;
  /** Sound /R 采样率（Hz）。 */
  sampleRate?: number;
  /** Sound /C 声道数。 */
  channels?: number;
  /** Sound /B 每采样位深。 */
  bitsPerSample?: number;
  /** Sound /E 编码名（Raw/Signed/Unsigned/muLaw/ALaw 原样）。 */
  encoding?: string;
  /** Sound /CO 压缩名原样。 */
  compression?: string;
  /** Movie/Screen 剪辑文件名（filespec /UF 优先于 /F）。 */
  fileName?: string;
  /** Movie /Aspect [宽 高]。 */
  aspect?: [number, number];
  /** Movie /Rotate（0/90/180/270）。 */
  rotate?: number;
  /** Movie /Poster 是否带海报（布尔或流都算带）。 */
  poster?: boolean;
  /** 激活模式/条件名（Movie /A /Mode；RichMedia/3D 激活
   *  /Condition 或 /A 原样）。 */
  activationMode?: string;
  /** 停用条件名（RichMedia/3D 原样）。 */
  deactivationMode?: string;
  /** Screen 呈现 /N 名。 */
  renditionName?: string;
  /** Screen 媒体剪辑 /CT 内容类型。 */
  clipContentType?: string;
  /** Screen /MK /CA 正常标题。 */
  caption?: string;
  /** RichMedia 资产名清单（上限 100 个，内容不导出）。 */
  assetNames?: string[];
  /** RichMedia /Configurations 配置数。 */
  configurationCount?: number;
  /** 3D 视图名（/3DV /XN 外部名优先于 /IN 内部名，
   *  或 /3DV 本身为名字/字符串）。 */
  viewName?: string;
  /** 3D /3DA /TB 是否显示工具栏。 */
  toolbar?: boolean;
  /** 3D /3DA /NP 是否显示导航器。 */
  navigator?: boolean;
}

/** 批注外观特征 /MK（第 267 批，只列不应用不渲染）：
 *  Widget 按钮/Screen 等的旋转、边框与背景色、三态标题、
 *  图标适配与三态图标；图标为 Form 流只报对象号与编码
 *  字节、内容不导出，流从正文抽取排除。认不出字段缺省。 */
export interface PdfAnnotationAppearanceCharacteristics {
  /** /R 旋转（0/90/180/270）。 */
  rotation?: number;
  /** /BC 边框颜色分量（0/1/3/4 个 0..1 数）。 */
  borderColor?: number[];
  /** /BG 背景颜色分量（同 borderColor 口径）。 */
  backgroundColor?: number[];
  /** /CA 正常标题。 */
  caption?: string;
  /** /RC 悬停标题。 */
  rolloverCaption?: string;
  /** /AC 按下标题。 */
  downCaption?: string;
  /** /TP 标题相对图标位置（0 无标题…6 标题覆盖图标）。 */
  textPosition?: number;
  /** /IF 图标适配：/SW 缩放时机（A/B/S/N）、/S 缩放
   *  方式（A/P）、/A 剩余空间对齐 [x y]（各 0..1）、
   *  /FB 是否贴合边框；未知枚举原样列并警告。 */
  iconFit?: {
    scaleCondition?: string;
    scaleType?: string;
    leftover?: [number, number];
    fitBounds?: boolean;
  };
  /** /I 正常图标 Form 流（只报对象号/编码字节）。 */
  normalIcon?: { objectNum?: number; encodedBytes?: number };
  /** /RI 悬停图标 Form 流（同 normalIcon 口径）。 */
  rolloverIcon?: { objectNum?: number; encodedBytes?: number };
  /** /IX 按下图标 Form 流（同 normalIcon 口径）。 */
  downIcon?: { objectNum?: number; encodedBytes?: number };
  /** 未识别的 /MK 键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** 批注几何与线条/FreeText 细节（第 268 批，只列不应用
 *  不渲染）：Line 端点/线端/引线、FreeText 引出线与默认
 *  外观/样式、矩形差、Popup 关联、Redact 覆盖文本、
 *  Watermark 固定打印。认不出时字段缺省，不猜。 */
export interface PdfAnnotationGeometry {
  /** /L 线段端点 [x1 y1 x2 y2]（Line）。 */
  line?: [number, number, number, number];
  /** /LE 两端线端样式名（未知原样列并警告）。 */
  lineEndings?: [string, string];
  /** /LL 引线长度（非负数）。 */
  leaderLineLength?: number;
  /** /LLE 引线延伸（非负数）。 */
  leaderLineExtension?: number;
  /** /CO 标题偏移 [x y]。 */
  captionOffset?: [number, number];
  /** /Cap 标题是否居中在线上。 */
  captionCentered?: boolean;
  /** /Measure /S 测量子类型名（只列不换算）。 */
  measureSubtype?: string;
  /** /CL 引出线点列（4 或 6 个数，FreeText）。 */
  callout?: number[];
  /** /RD 矩形差 [左 上 右 下]（非负数）。 */
  rectDiff?: [number, number, number, number];
  /** /DA 默认外观串（FreeText/Redact，有界截断）。 */
  defaultAppearance?: string;
  /** /Q 对齐（0 左/1 中/2 右）。 */
  quadding?: number;
  /** /DS 默认样式串（FreeText，有界截断）。 */
  defaultStyle?: string;
  /** /Popup 关联弹出批注对象号。 */
  popupObject?: number;
  /** /Parent 父批注对象号（Popup）。 */
  parentObject?: number;
  /** /OverlayText 覆盖文本（Redact，有界截断）。 */
  overlayText?: string;
  /** /Repeat 是否重复覆盖文本（Redact）。 */
  repeatOverlay?: boolean;
  /** /FixedPrint 固定打印（Watermark）：矩阵与横/纵
   *  位置分数（0..1），只列不应用。 */
  fixedPrint?: {
    matrix?: [number, number, number, number, number, number];
    horizontal?: number;
    vertical?: number;
  };
}

/** 批注通用键细节（第 269 批，只列不应用不执行不打开）：
 *  图层 /OC、关联文件 /AF 计数（内嵌流排除正文）、动作
 *  /A 与附加动作 /AA 类型、Link /PA 与目标名/视图、边框
 *  效果 /BE、语言 /Lang、富文本 /RC 字数（标记内容不列）、
 *  扩展数据 /ExData 键名。认不出时字段缺省，不猜。 */
export interface PdfAnnotationCommon {
  /** /OC 图层名（OCG /Name；OCMD 无名缺省）。 */
  layerName?: string;
  /** /OC 图层对象号。 */
  layerObject?: number;
  /** /OC /Type（OCG/OCMD，未知原样列并警告）。 */
  layerKind?: string;
  /** OCMD /OCGs 图层组个数。 */
  layerGroupCount?: number;
  /** /AF 关联文件数（只计数不打开，内嵌流排除正文）。 */
  associatedFileCount?: number;
  /** /A 动作 /S 类型名（只列不执行）。 */
  actionType?: string;
  /** /AA 附加动作：触发键与动作 /S 类型（只列不执行，
   *  上限 100 条）。 */
  additionalActions?: Array<{ trigger: string; actionType?: string }>;
  /** Link /PA 页动作 /S 类型名（只列不执行）。 */
  pageActionType?: string;
  /** Link 目标名（/Dest 或 GoTo /D 为名字/字符串时原名）。 */
  destName?: string;
  /** Link 显式目标视图名（XYZ/Fit 等，未知原样列）。 */
  destView?: string;
  /** /BE 边框效果：/S 样式（S 实线/C 云形）、/I 强度 0..2。 */
  borderEffect?: { style?: string; intensity?: number };
  /** /Lang 语言标识。 */
  language?: string;
  /** /RC 富文本字数（标记内容不列）。 */
  richTextChars?: number;
  /** /ExData 扩展数据键名（只列名不列值，上限 100）。 */
  exDataKeys?: string[];
}

/** 页批注条目（第 216 批）：page 为所在页（1 起，页树顺序）；
 *  subtype 为 /Subtype 名（缺失明示 Unknown 不猜）；
 *  title/contents/uri/destPage/rect/hidden 认不出时缺省；
 *  appearanceState/appearance 为第 230 批 /AS 与 /AP 外观。 */
export interface PdfAnnotation {
  page: number;
  subtype: string;
  /** /T 作者/标题。 */
  title?: string;
  /** /Contents 批注文本（有界截断明示）。 */
  contents?: string;
  /** Link 动作 /A /S/URI 的 /URI（只读列出，不打开）。 */
  uri?: string;
  /** Link /Dest 或 /A GoTo /D 换算的目标页（1 起，含命名目标）。 */
  destPage?: number;
  /** /Rect [x1 y1 x2 y2]。 */
  rect?: [number, number, number, number];
  /** /F 含 Hidden(2) 或 NoView(32) 位。 */
  hidden?: boolean;
  /** /AS 当前外观状态名（第 230 批）。 */
  appearanceState?: string;
  /** /AP 外观流清单（第 230 批；无 /AP 缺省，只列不渲染）。 */
  appearance?: PdfAnnotationAppearance[];
  /** /NM 批注名（第 258 批，唯一标识，只列不应用）。 */
  name?: string;
  /** /Subj 主题（第 258 批）。 */
  subject?: string;
  /** /M 最后修改日期（第 258 批，规范化）。 */
  modified?: string;
  /** /CreationDate 创建日期（第 258 批，规范化）。 */
  creationDate?: string;
  /** /C 颜色分量（第 258 批，0/1/3/4 个 0..1 数）。 */
  color?: number[];
  /** /IC 内部颜色分量（第 258 批，同 color 口径）。 */
  interiorColor?: number[];
  /** /CA 不透明度（第 258 批，0..1）。 */
  opacity?: number;
  /** /Border [横圆角 纵圆角 线宽] 与可选虚线数组（第 258 批）。 */
  border?: { cornerRadiusX: number; cornerRadiusY: number; width: number; dash?: number[] };
  /** /BS 边框样式（第 258 批：线宽/样式名/虚线）。 */
  borderStyle?: { width?: number; style?: string; dash?: number[] };
  /** /F 标志位解码（第 258 批：invisible/hidden/print/
   *  noZoom/noRotate/noView/readOnly/locked/toggleNoView/
   *  lockedContents，只列不应用）。 */
  flags?: string[];
  /** /QuadPoints 四边形个数（第 258 批，每 8 数一个）。 */
  quadCount?: number;
  /** /Vertices 顶点数（第 258 批，每 2 数一个）。 */
  vertexCount?: number;
  /** /InkList 笔画数与总点数（第 258 批）。 */
  inkStrokes?: number;
  inkPoints?: number;
  /** /H 高亮模式名（第 258 批，Link/Widget）。 */
  highlightMode?: string;
  /** /Name 图标名（第 258 批，Text/Stamp 等）。 */
  icon?: string;
  /** /IT 意图名（第 258 批）。 */
  intent?: string;
  /** /Open 是否展开（第 258 批，Text/Popup）。 */
  open?: boolean;
  /** /State 与 /StateModel 审阅状态（第 258 批）。 */
  state?: string;
  stateModel?: string;
  /** /RT 回复类型与 /IRT 所回复批注对象号（第 258 批）。 */
  replyType?: string;
  inReplyTo?: number;
  /** /StructParent 结构父键（第 258 批，非负整数）。 */
  structParent?: number;
  /** 媒体批注细节（第 263 批：Sound/Movie/Screen/
   *  RichMedia/3D，只列不播放不导出）。 */
  media?: PdfAnnotationMedia;
  /** 外观特征 /MK（第 267 批：旋转/边框与背景色/三态
   *  标题/图标适配与三态图标，只列不应用不渲染）。 */
  appearanceCharacteristics?: PdfAnnotationAppearanceCharacteristics;
  /** 几何与线条/FreeText 细节（第 268 批，只列不应用）。 */
  geometry?: PdfAnnotationGeometry;
  /** 通用键细节（第 269 批：图层/关联文件/动作/边框
   *  效果/语言/富文本字数/扩展数据键，只列不执行）。 */
  common?: PdfAnnotationCommon;
}

/** AcroForm 表单字段（第 217 批）：name 为全名（祖先 /T 以
 *  "." 连接），type 为 /FT（可继承，缺失明示 Unknown 不猜）；
 *  value/defaultValue/tooltip/options/pages 认不出时缺省。
 *  只列终端字段（无子字段者），父字段属性向下继承。 */
export interface PdfFormField {
  name: string;
  /** /FT：Tx/Btn/Ch/Sig 等原样保留。 */
  type: string;
  /** /V 当前值（字符串/名字/数字/数组拼串，有界截断明示）。 */
  value?: string;
  /** /DV 默认值（同 value 口径）。 */
  defaultValue?: string;
  /** /TU 提示文本（字段说明）。 */
  tooltip?: string;
  /** /Ff bit1 只读。 */
  readOnly?: boolean;
  /** /Ff bit2 必填。 */
  required?: boolean;
  /** /Ff bit3 不导出。 */
  noExport?: boolean;
  /** /Opt 选项（Ch/B 字段，[导出值 显示值] 取显示值，上限 100）。 */
  options?: string[];
  /** Widget 所在页（1 起，页树顺序，经 /P 换算，去重升序）。 */
  pages?: number[];
  /** /DA 默认外观串（第 257 批，祖先/AcroForm 继承，只列不渲染）。 */
  defaultAppearance?: string;
  /** /Q 对齐（第 257 批，0 左/1 中/2 右，祖先/AcroForm 继承）。 */
  quadding?: number;
  /** /MaxLen 最大输入长度（第 257 批，Tx 字段，正整数才列）。 */
  maxLen?: number;
  /** /TM 导出映射名（第 257 批）。 */
  mappingName?: string;
  /** /Ff 类型专属标志解码（第 257 批：multiline/password/
   *  comb/radio/pushbutton/combo 等英文名，只列不应用）。 */
  flags?: string[];
  /** /I 选中项下标（第 270 批，Ch 字段，单数或数组归一，
   *  非负整数，上限 100，只列不应用）。 */
  selectedIndices?: number[];
  /** /TI 首个可见项下标（第 270 批，Ch 字段，非负整数）。 */
  topIndex?: number;
  /** /Lock 签名字段锁定（第 270 批，Sig 字段，只列不锁定）。 */
  signatureLock?: PdfSignatureFieldLock;
  /** /SV 签名种子值（第 270 批，Sig 字段，只列不应用）。 */
  seedValue?: PdfSignatureSeedValue;
}

/** 签名字段锁定字典（第 270 批，只列不应用不锁定）。 */
export interface PdfSignatureFieldLock {
  /** /Type（SigFieldLock 等原样保留）。 */
  type?: string;
  /** /Action：All/Include/Exclude，未知原样保留并警告。 */
  action?: string;
  /** /Fields 字段全名清单（Include/Exclude，上限 100）。 */
  fields?: string[];
  /** 未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** 签名种子值字典（第 270 批，只列不应用不签名）。 */
export interface PdfSignatureSeedValue {
  /** /Type（SV 等原样保留）。 */
  type?: string;
  /** /Filter 签名处理器名。 */
  filter?: string;
  /** /SubFilter 子过滤器名。 */
  subFilter?: string;
  /** /DigestMethod 摘要方法名清单（单名或数组，上限 100）。 */
  digestMethods?: string[];
  /** /Reasons 签名原因清单（上限 100）。 */
  reasons?: string[];
  /** /MDP /P 认证签名允许修改级别（整数原样列）。 */
  mdpPermission?: number;
  /** /Ff 种子值标志原值（不解码猜测）。 */
  flags?: number;
  /** 未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** AcroForm 文档级设置（第 257 批，只列不应用不填表；
 *  第 307 批扩字典对象号/内嵌、/Fields 对象与顶层计数、
 *  /SigFlags 解码、/XFA 形态、/CO 原始条数、/DR 类别
 *  计数与未识别键，未识别键嵌套流排除正文）。 */
export interface PdfAcroFormSettings {
  /** AcroForm 字典为间接引用时的对象号（第 307 批）。 */
  objectNum?: number;
  /** AcroForm 字典为 Catalog 内嵌字典（第 307 批）。 */
  inline?: boolean;
  /** /Fields 数组为间接引用时的对象号（第 307 批）。 */
  fieldsObjectNum?: number;
  /** /Fields 顶层条目数（第 307 批；非数组缺省）。 */
  fieldsCount?: number;
  /** /SigFlags 原值（第 307 批；与顶层 acroFormSigFlags
   *  同源，只列不应用）。 */
  sigFlags?: number;
  /** /SigFlags 已知位解码（第 307 批：1 containsSignatures、
   *  2 appendOnly，未知位原样警告不解码）。 */
  sigFlagsDecoded?: string[];
  /** /XFA 形态（第 307 批：stream 单流整份 XDP、
   *  array 包数组；形状认不出缺省明示）。 */
  xfaForm?: "stream" | "array";
  /** /XFA 单流对象号（第 307 批；包数组缺省，包细节
   *  见 xfaPackets）。 */
  xfaObjectNum?: number;
  /** /XFA 包数组原始条目数（第 307 批，含包名与流
   *  引用逐条计；单流缺省）。 */
  xfaEntryCount?: number;
  /** /NeedAppearances：阅读器是否须重建字段外观。 */
  needAppearances?: boolean;
  /** /DA 文档级默认外观串。 */
  defaultAppearance?: string;
  /** /Q 文档级对齐（0 左/1 中/2 右）。 */
  quadding?: number;
  /** /CO 计算顺序（字段全名，引用定位不到明示跳过，上限 1000）。 */
  calculationOrder?: string[];
  /** /CO 原始条目数（第 307 批，含定位不到被跳过者；
   *  非数组缺省）。 */
  calculationOrderCount?: number;
  /** /DR 默认资源字典为间接引用时的对象号（第 307 批）。 */
  defaultResourcesObjectNum?: number;
  /** /DR 默认资源字典为内嵌字典（第 307 批）。 */
  defaultResourcesInline?: boolean;
  /** /DR 已知资源类别逐类条目数（第 307 批，固定序
   *  Font/XObject/ExtGState/ColorSpace/Pattern/Shading/
   *  Properties/ProcSet，只计数不导出）。 */
  defaultResourceCategories?: { category: string; count: number }[];
  /** /DR 未识别键名（第 307 批，只列名不列值，上限 100，
   *  嵌套流排除正文）。 */
  defaultResourceCustomKeys?: string[];
  /** /DR 默认资源字体名清单（上限 100，只列名不导出字体）。 */
  defaultResourceFonts?: string[];
  /** 未识别的 AcroForm 键名（只列名不列值，上限 100，
   *  嵌套流排除正文）。 */
  customKeys?: string[];
}

/** AcroForm 字段树节点（第 289 批，只列不填表）：先序逐
 *  节点列全名/部分名/深度/对象号（内嵌字典标 inline）/
 *  父对象号（/Parent 声明优先，与实际树父不一致明示警告）/
 *  有效 /FT（祖先继承标 typeInherited）/是否终端/是否与
 *  Widget 合并/直接子项与子字段·Widget 计数/Widget 页/
 *  未识别键（只列名不列值，上限 100，嵌套流排除正文）。
 *  此前只列终端字段，中间节点层级整批不可见。 */
export interface PdfFormFieldNode {
  name: string;
  partialName?: string;
  depth: number;
  objectNum?: number;
  inline?: boolean;
  parentObjectNum?: number;
  type?: string;
  typeInherited?: boolean;
  terminal: boolean;
  widget?: boolean;
  kidsCount: number;
  subfieldCount: number;
  widgetCount: number;
  pages?: number[];
  customKeys?: string[];
}

/** XFA datasets 数据集字段（第 218 批）：name 为数据组路径
 *  （祖先元素名以 "." 连接，命名空间前缀剥离），value 为
 *  叶子元素文本（实体/CDATA 解码、首尾空白裁剪，空元素
 *  为 ""，有界截断明示）；重复元素逐个列出、同名不合并。 */
export interface PdfXfaField {
  name: string;
  value: string;
}

/** XFA template 模板字段定义（第 219 批）：name 为 subform 路径
 *  以 "." 连接，type 为 ui 子元素名（textEdit/choiceList/
 *  checkButton 等，exclGroup 原样，缺失明示 Unknown 不猜）；
 *  caption/tooltip/defaultValue/options/saveValues/access/
 *  presence/dataBinding/occur/formatPicture 认不出时缺省；
 *  required 来自 validate nullTest=error/warning，validation
 *  列校验规则（nullTest/formatTest/scriptTest/picture/message/
 *  校验脚本存在性），脚本只列存在性不执行。只读不填表。 */
export interface PdfXfaTemplateField {
  name: string;
  type: string;
  caption?: string;
  tooltip?: string;
  defaultValue?: string;
  /** items 显示选项（exclGroup 为子字段名，上限 100）。 */
  options?: string[];
  /** items save=1 保存值（exclGroup 为子字段 caption）。 */
  saveValues?: string[];
  /** access 属性：open/readOnly/protected/nonInteractive 等原样。 */
  access?: string;
  /** presence 属性：visible/hidden/invisible/inactive 等原样。 */
  presence?: string;
  /** bind match/ref：数据绑定方式（none=不绑定）。 */
  dataBinding?: string;
  /** occur min..max（重复出现范围，缺一端以 ? 明示）。 */
  occur?: string;
  /** format/picture 显示格式串。 */
  formatPicture?: string;
  required?: boolean;
  validation?: string[];
}

/** XFA template 脚本/事件清单（第 220 批，只读列明绝不执行）：
 *  owner 为所属 subform/field 路径（模板根为（模板根）），kind 为
 *  event（activity 明示触发时机）/calculate/validate/script
 *  （variables 脚本对象或直写 script）；name 为 script name 属性，
 *  contentType/ref 原样，text 为脚本原文（有界截断明示），
 *  textLength 为原文全长。 */
export interface PdfXfaScript {
  owner: string;
  kind: "event" | "calculate" | "validate" | "script";
  activity?: string;
  name?: string;
  contentType?: string;
  ref?: string;
  text?: string;
  textLength: number;
}

/** XFA template 动态子表单清单（第 220 批，只读不实例化）：
 *  name 为 subform 路径，occur 为重复范围（动态增删实例的
 *  依据，max=-1 为不限），layout/access/presence/dataBinding
 *  原样，fieldCount/subformCount 为直接子字段/子表单数。 */
export interface PdfXfaSubform {
  name: string;
  occur?: string;
  layout?: string;
  access?: string;
  presence?: string;
  dataBinding?: string;
  fieldCount: number;
  subformCount: number;
}

/** XFA 包清单（第 302 批，只列不解析其余包）：包数组
 *  逐对列包名（重复包名标 duplicate、解析认先到者，
 *  未知包名原样列并警告）与流对象号，单流形态一条
 *  singleStream（整份 XDP，childElements 为根元素直属
 *  子元素名即内含包名，上限 100）；bytes 为解压后流
 *  字节数，encodedBytes 为流字典 /Length，filters 为
 *  /Filter 名清单，bom 为字节序标记（无标记缺省、
 *  解码按 UTF-8 不冒充声明），rootElement 为 XML 根
 *  元素本地名（与包名对不上明示警告），customKeys 为
 *  流字典未识别键（只列名不列值，上限 100）。包流
 *  不是页面文本，从正文抽取排除。 */
export interface PdfXfaPacket {
  name?: string;
  objectNum?: number;
  singleStream?: boolean;
  duplicate?: boolean;
  bytes?: number;
  encodedBytes?: number;
  filters?: string[];
  hasDecodeParms?: boolean;
  bom?: string;
  rootElement?: string;
  childElements?: string[];
  customKeys?: string[];
}

/** XMP 元数据（第 221 批，Catalog→/Metadata XML 流，只读）：
 *  与 Info 字典分开列、不合并（两处不一致时都保留原样，
 *  不猜哪处为准）；creators/subjects 为 rdf Seq/Bag 清单。 */
export interface PdfXmpMetadata {
  title?: string;
  creators?: string[];
  description?: string;
  subjects?: string[];
  keywords?: string;
  producer?: string;
  creatorTool?: string;
  createDate?: string;
  modifyDate?: string;
  metadataDate?: string;
  /** dc 其余常用项（第 224 批）。 */
  format?: string;
  languages?: string[];
  types?: string[];
  dates?: string[];
  rights?: string;
  identifier?: string;
  publishers?: string[];
  contributors?: string[];
  source?: string;
  relations?: string[];
  coverage?: string;
  /** xmp Label/Rating/Nickname（第 224 批，原样字符串）。 */
  label?: string;
  rating?: string;
  nickname?: string;
  /** xmpRights 版权项（第 224 批）：marked 原样 True/False。 */
  marked?: string;
  usageTerms?: string;
  webStatement?: string;
  certificate?: string;
  owners?: string[];
  /** xmpMM 文档标识（第 224 批）。 */
  documentId?: string;
  instanceId?: string;
  originalDocumentId?: string;
  versionId?: string;
  renditionClass?: string;
  /** pdf PDFVersion/Trapped（第 224 批）。 */
  pdfVersion?: string;
  trapped?: string;
  /** photoshop 常用项（第 224 批）。 */
  credit?: string;
  headline?: string;
  captionWriter?: string;
  instructions?: string;
  transmissionReference?: string;
  authorsPosition?: string;
  city?: string;
  state?: string;
  country?: string;
  dateCreated?: string;
  /** xmpMM:History 版本历史（第 225 批）：每条为 struct
   *  字段表（action/when/softwareAgent/instanceID/changed
   *  等本地名→值，嵌套 struct 以点号前缀展平，上限 100）。 */
  history?: Array<Record<string, string>>;
  /** xmpMM:DerivedFrom 派生来源 struct 字段表（第 225 批）。 */
  derivedFrom?: Record<string, string>;
  /** xmpMM:ManagedFrom 受管来源 struct 字段表（第 225 批）。 */
  managedFrom?: Record<string, string>;
  /** xmpMM:Versions 版本清单 struct 字段表（第 225 批，上限 100）。 */
  versions?: Array<Record<string, string>>;
  /** xmpMM:Ingredients 成分清单 struct 字段表（第 225 批，上限 100）。 */
  ingredients?: Array<Record<string, string>>;
  /** 其余 struct 型条目（第 226 批，本地名→字段表或
   *  字段表清单，如 xmpTPg Colorants/Fonts/MaxPageSize；
   *  条目名上限 100、清单上限 100，超限明示）。 */
  structs?: Record<string,
    Record<string, string> | Array<Record<string, string>>>;
  /** 其余命名空间条目（第 224 批，本地名→值/清单，上限
   *  100；结构型条目见 structs，不拼文本冒充）。 */
  custom?: Record<string, string | string[]>;
}

/** 文档元数据（第 221 批）：trailer /Info 字典全字段
 *  （无 xref 时认含 ≥2 个已知键且无 /Type 的字典，并列不猜）；
 *  日期认 PDF D: 格式规范化为 ISO 式串，认不出原样保留；
 *  custom 为其余字符串条目（上限 100）；xmp 见上。 */
export interface PdfDocumentMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  creationDate?: string;
  modificationDate?: string;
  /** /Trapped 名字：True/False/Unknown 原样。 */
  trapped?: string;
  custom?: Record<string, string>;
  xmp?: PdfXmpMetadata;
}

/** 文档元数据来源（第 303 批，只列不应用）：Info 字典
 *  此前只列字段值，看不到来自 trailer /Info 还是无 xref
 *  回退扫描、对象号与非字符串条目（此前静默丢弃）；
 *  Catalog /Metadata XMP 流此前只解析内容，流对象号/
 *  类型/字节/过滤器/未识别键整批不可见，流字节含 Tj
 *  字样还会冒充页面文本。kind=info 时 source 为
 *  trailer（trailer /Info 定位）/fallback（回退扫描认出），
 *  fieldCount 为字典条目总数、knownFieldCount 为已知
 *  字段数、customKeys 为其余键名（只列名不列值，上限
 *  100）、unreadKeys 为值不是字符串/名字而未读的键名
 *  （只列名，上限 100，嵌套流排除正文）；kind=xmp 时
 *  列流对象号（内嵌字典标 inline、只列不解析）、
 *  type/subtype 原样、bytes 解压后字节数、encodedBytes
 *  流字典 /Length、filters、hasDecodeParms、bom（无
 *  标记缺省不冒充声明）、rootElement XML 根元素本地名、
 *  customKeys 流字典未识别键（只列名不列值，上限 100，
 *  嵌套流排除正文）。XMP 流本身排除正文抽取。 */
export interface PdfMetadataSource {
  kind: "info" | "xmp";
  objectNum?: number;
  inline?: boolean;
  source?: "trailer" | "fallback";
  fieldCount?: number;
  knownFieldCount?: number;
  customKeys?: string[];
  unreadKeys?: string[];
  type?: string;
  subtype?: string;
  bytes?: number;
  encodedBytes?: number;
  filters?: string[];
  hasDecodeParms?: boolean;
  bom?: string;
  rootElement?: string;
}

/** 内嵌附件条目（第 222 批，只读列明不打开不导出）：
 *  name 为 EmbeddedFiles 名字树键（/AF 关联文件无树键时
 *  取文件名），fileName 取 /UF 优先于 /F，mimeType 为内嵌
 *  流 /Subtype（#2F 已解码），size 取 /Params /Size（缺失
 *  时取解压后流长），checksum 为 /Params /CheckSum 十六进制；
 *  embedded=false 表示只有外部文件引用（无 /EF）或内嵌流
 *  对象缺失，明示不冒充已内嵌。 */
/** 附件一条内嵌流（第 288 批，/EF 的 /F 或 /UF，只读
 *  列明不打开不导出）：encodedBytes 为流字典 /Length
 *  编码字节（与解压后 size 区分），filters 为 /Filter
 *  名清单，paramsCustomKeys/streamCustomKeys 为 /Params
 *  与流字典未识别键（只列名不列值）。 */
export interface PdfAttachmentStream {
  key: "F" | "UF";
  objectNum: number;
  encodedBytes?: number;
  filters?: string[];
  hasDecodeParms?: boolean;
  mimeType?: string;
  paramsCustomKeys?: string[];
  customKeys?: string[];
}

/** 附件 filespec 细节（第 288 批，只读列明）：objectNum
 *  为 filespec 对象号（内嵌字典标 inline），type 为
 *  /Type 原样，customKeys/efCustomKeys 为 filespec 与
 *  /EF 字典未识别键（只列名不列值，上限 100），streams
 *  为 /EF 双流逐条（此前只读 /UF 优先的一条，另一条
 *  整批不可见且未排除正文）。 */
export interface PdfAttachmentSpec {
  objectNum?: number;
  inline?: boolean;
  type?: string;
  customKeys?: string[];
  efCustomKeys?: string[];
  streams?: PdfAttachmentStream[];
}

export interface PdfAttachment {
  name: string;
  fileName?: string;
  description?: string;
  mimeType?: string;
  size?: number;
  creationDate?: string;
  modificationDate?: string;
  checksum?: string;
  /** /AFRelationship：Source/Data/Alternative/Supplement/Unspecified 等原样。 */
  relationship?: string;
  /** FileAttachment 批注所在页（1 起，第 223 批；名字树//AF 来源无此项，
   *  同一 filespec 两处都出现时补记批注页）。 */
  page?: number;
  /** 作品集条目字段值（第 248 批，filespec /CI）：字段名→
   *  有界字符串值，日期型字段（Schema /Type D/ModDate/
   *  CreationDate）规范化；字段不在 /Collection /Schema
   *  时明示警告仍原样列，形状不合的字段跳过不猜。 */
  collectionItem?: Record<string, string>;
  /** filespec 细节（第 288 批）：对象号/Type/未识别键与
   *  /EF 双流逐条，只列不打开。 */
  spec?: PdfAttachmentSpec;
  embedded: boolean;
}

/** 单页几何与页码标签（第 227 批，只读）：page 为页序
 *  （1 起），label 为 Catalog /PageLabels 算出的显示页码
 *  （无 /PageLabels 时缺省，不拿页序冒充）；mediaBox/
 *  cropBox/rotate 按规范从页树祖先继承，bleedBox/trimBox/
 *  artBox/userUnit 只认本页；widthPt/heightPt 为裁剪框
 *  （缺失取媒体框）乘 userUnit 后的显示尺寸（pt），
 *  rotate 为 90/270 时宽高互换。框形状不合明示警告并
 *  缺省，不猜尺寸。 */
export interface PdfPageInfo {
  page: number;
  label?: string;
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
  bleedBox?: [number, number, number, number];
  trimBox?: [number, number, number, number];
  artBox?: [number, number, number, number];
  /** /Rotate 规范化到 0–359（非 90 倍数明示警告、原样保留规范化值）。 */
  rotate?: number;
  userUnit?: number;
  widthPt?: number;
  heightPt?: number;
}

/** 页码标签区间一项（第 304 批，只列不应用）：startIndex
 *  为数字树键（0 起），startPage 为 1 起起始页，endPage/
 *  coveredPages 为实际覆盖（下一区间或末页截断，起始
 *  超出页数时缺省并标 beyondPageCount）；style 为 /S
 *  （D/R/r/A/a，缺省只有前缀），prefix 为 /P（空缺省），
 *  startAt 为 /St（缺省 1）；objectNum/inline 为区间字典
 *  来源，nodeObjectNum/nodeInline/nodeLimits 为所在数字树
 *  节点与 /Limits，customKeys 为区间字典未识别键（只列
 *  名不列值，上限 100，嵌套流排除正文）；firstLabel/
 *  lastLabel 为覆盖首末页显示标签（算不出缺省不猜）。 */
export interface PdfPageLabelRangeEntry {
  startIndex: number;
  startPage: number;
  endPage?: number;
  coveredPages?: number;
  beyondPageCount?: boolean;
  style?: string;
  prefix?: string;
  startAt: number;
  objectNum?: number;
  inline?: boolean;
  nodeObjectNum?: number;
  nodeInline?: boolean;
  nodeLimits?: [number, number];
  customKeys?: string[];
  firstLabel?: string;
  lastLabel?: string;
}

/** 图片一处绘制位置（第 229 批）：page 为所在页（1 起，
 *  未挂页批注外观第 237 批页属不明时缺省不猜），
 *  x/y/widthPt/heightPt 为单位正方形经 CTM 变换后的包围
 *  盒（pt，页坐标系原点左下），matrix 为变换矩阵
 *  [a b c d e f] 原样（旋转/斜切看它）。 */
export interface PdfImagePlacement {
  page?: number;
  x: number;
  y: number;
  widthPt: number;
  heightPt: number;
  matrix: [number, number, number, number, number, number];
}

/** 图片一幅备选图（第 230 批，/Alternates 条目，只读列明
 *  不导出不解码）：defaultForPrinting 为 /DefaultForPrinting
 *  （打印时用备选图替代），layer 为 /OC 图层名；其余字段
 *  同主图口径，认不出时缺省不猜。 */
export interface PdfImageAlternate {
  objectNum?: number;
  width?: number;
  height?: number;
  bitsPerComponent?: number;
  colorSpace?: string;
  filters?: string[];
  encodedBytes?: number;
  defaultForPrinting?: boolean;
  layer?: string;
}

/** 第 266 批：图片一层过滤器解码参数（/DecodeParms
 *  或 /DP，只列不解码）：predictor/colors/columns 为
 *  Flate/LZW 预测参数，quality/colorTransform 为
 *  DCT 参数，unknownKeys 只列名不列值。 */
export interface PdfImageDecodeParms {
  predictor?: number;
  colors?: number;
  bitsPerComponent?: number;
  columns?: number;
  earlyChange?: number;
  quality?: number;
  colorTransform?: number;
  unknownKeys?: string[];
}

/** 第 266 批：图片 /Mask（只列不应用）：color-key 为
 *  颜色键范围数组（每分量一对 min/max），stencil 为
 *  模板掩膜图（尺寸/过滤器/编码字节，内容不导出）。 */
export interface PdfImageMask {
  kind: "color-key" | "stencil";
  ranges?: number[];
  objectNum?: number;
  width?: number;
  height?: number;
  filters?: string[];
  encodedBytes?: number;
  decode?: number[];
}

/** 图片 XObject 条目（第 228 批，只读列明不导出不解码）：
 *  page 为所在页（1 起，页树顺序；孤儿图缺省页属不明），
 *  name 为资源名（缩略图/孤儿图缺省），width/height 为
 *  像素尺寸，colorSpace 为名字或数组首名（Indexed 带基
 *  色彩空间），filters 为 /Filter 名清单（缩写原样），
 *  encodedBytes 为 /Length 编码字节数。清单是资源引用
 *  口径；placements（第 229 批，批注外观第 236 批）为
 *  内容流/外观流 Do 实际绘制位置（未被绘制则缺省），
 *  inline 为 BI/EI 内嵌图。
 *  形状不合的字段明示警告并缺省，不猜。 */
export interface PdfImage {
  page?: number;
  name?: string;
  objectNum?: number;
  width?: number;
  height?: number;
  bitsPerComponent?: number;
  colorSpace?: string;
  filters?: string[];
  encodedBytes?: number;
  /** /ImageMask true：1 位掩膜图。 */
  imageMask?: boolean;
  interpolate?: boolean;
  /** 含 /SMask 软掩膜（掩膜图本身不单独列）。 */
  softMask?: boolean;
  /** /Intent 渲染意图名。 */
  intent?: string;
  /** /OC 图层名（可选内容组 /Name）。 */
  layer?: string;
  /** 页 /Thumb 缩略图（非正文图）。 */
  thumbnail?: boolean;
  /** BI/EI 内嵌图片（第 229 批，无资源名/对象号；批注
   *  外观内嵌图第 236 批带 annotation 标记）。 */
  inline?: boolean;
  /** 内容流/批注外观流实际绘制位置（第 229/236 批；
   *  未被 Do 绘制缺省）。 */
  placements?: PdfImagePlacement[];
  /** /Alternates 备选图（第 230 批；无备选缺省，备选图
   *  不再单列为孤儿图）。 */
  alternates?: PdfImageAlternate[];
  /** 来自批注 /AP 外观流 Resources（第 235 批挂页、page
   *  为批注所在页；第 237 批未挂页/无页树 page 缺省）。 */
  annotation?: boolean;
  /** /Decode 分量映射范围（第 266 批，偶数个数）。 */
  decode?: number[];
  /** /DecodeParms 逐过滤器参数（第 266 批；null 占位
   *  表示该层无参数，与 filters 同序）。 */
  decodeParms?: (PdfImageDecodeParms | null)[];
  /** /Mask 颜色键或模板掩膜（第 266 批）。 */
  mask?: PdfImageMask;
  /** /SMaskInData（第 266 批，0/1/2）。 */
  softMaskInData?: number;
  /** /OPI 版本键清单（第 266 批，如 1.3/2.0；只列版本
   *  与有无外部文件引用，路径不导出）。 */
  opiVersions?: string[];
  opiHasFile?: boolean;
  /** /ID 图片标识（第 266 批，有界截断）。 */
  id?: string;
  /** /StructParent 结构父键（第 266 批）。 */
  structParent?: number;
  /** /Metadata 元数据流字节数（第 266 批，内容不导出）。 */
  metadataBytes?: number;
  /** /PieceInfo 应用数（第 266 批，私有内容不导出）。 */
  pieceInfoApps?: number;
  /** /AF 关联文件数（第 266 批，只计数不打开）。 */
  associatedFiles?: number;
}

/**
 * 第 265 批：字体描述符细节（只列不应用；字体文件
 * 内容不导出）。字段缺省不猜，形状不合明示警告。
 */
export interface PdfFontDescriptor {
  /** /FontName 名字。 */
  fontName?: string;
  /** /FontFamily 字族（字符串或名字）。 */
  fontFamily?: string;
  /** /FontStretch 伸缩名（如 Condensed/Expanded）。 */
  fontStretch?: string;
  /** /FontWeight 粗细（正数，常见 100..900）。 */
  fontWeight?: number;
  /** /Flags 已知位解码（fixedPitch/serif/symbolic/
   *  script/nonsymbolic/italic/allCap/smallCap/forceBold）。 */
  flagNames?: string[];
  /** /Flags 未知位原值（有未知位才列，不猜含义）。 */
  unknownFlagBits?: number;
  /** /FontBBox 四数。 */
  fontBBox?: number[];
  italicAngle?: number;
  ascent?: number;
  descent?: number;
  leading?: number;
  capHeight?: number;
  xHeight?: number;
  stemV?: number;
  stemH?: number;
  avgWidth?: number;
  maxWidth?: number;
  /** /CharSet 声明字形名数（只计数不列名）。 */
  charSetGlyphs?: number;
  /** 未识别键（有界字符串化）。 */
  custom?: Record<string, string>;
}

export interface PdfFont {
  page?: number;
  name?: string;
  objectNum?: number;
  subtype?: string;
  baseFont?: string;
  /** BaseFont 带 ABCDEF+ 子集前缀。 */
  subset?: boolean;
  /** /Encoding 名字或编码字典 /BaseEncoding。 */
  encoding?: string;
  /** 编码字典 /Differences 字形名数。 */
  differences?: number;
  /** 第 296 批：/Differences 覆盖的最小/最大码（0..255，
   *  无合法码位缺省不猜）。 */
  differencesFirstCode?: number;
  differencesLastCode?: number;
  /** /Differences 字形名中可解 Unicode 的个数。 */
  differencesResolved?: number;
  /** /Differences 字形名中认不出的个数（占码不猜）。 */
  differencesUnresolved?: number;
  /** 编码字典未识别键（只列名不列值，上限 100）。 */
  encodingCustomKeys?: string[];
  /** 含 /ToUnicode CMap。 */
  toUnicode?: boolean;
  /** 第 296 批：/ToUnicode CMap 对象号/流字节数
   *  （只计数不导出映射内容）。 */
  toUnicodeObjectNum?: number;
  toUnicodeBytes?: number;
  /** CMap 码长（字节，由 codespacerange 推断）。 */
  toUnicodeCodeSize?: number;
  /** CMap 成功映射的码数（bfchar+bfrange 展开后）。 */
  toUnicodeMappedCodes?: number;
  /** CMap bfchar 条目数/bfrange 条目数/codespace 区间数。 */
  toUnicodeBfChar?: number;
  toUnicodeBfRange?: number;
  toUnicodeCodespaces?: number;
  /** 字体字典未识别键（只列名不列值，上限 100）。 */
  customKeys?: string[];
  /** FontDescriptor 含 FontFile/FontFile2/FontFile3；
   *  有描述符无字体文件为 false，无描述符缺省不猜。 */
  embedded?: boolean;
  fontFileKind?: string;
  /** 字体文件流字节数（第 265 批；只计数不导出）。 */
  fontFileBytes?: number;
  /** FontFile3 流 /Subtype（如 Type1C/CIDFontType0C）。 */
  fontFileSubtype?: string;
  /** 字体文件流 /Length1（明文字节数声明）。 */
  fontFileLength1?: number;
  descriptorFlags?: number;
  /** 第 265 批描述符细节（无描述符缺省）。 */
  descriptor?: PdfFontDescriptor;
  missingWidth?: number;
  firstChar?: number;
  lastChar?: number;
  widthsCount?: number;
  /** Type0/CID 字体 /DW 缺省宽度。 */
  defaultWidth?: number;
  descendantSubtype?: string;
  cidRegistry?: string;
  cidOrdering?: string;
  cidSupplement?: number;
  /** Type3 /CharProcs 字形数。 */
  charProcs?: number;
  /** CID /W 宽度组数（第 265 批；数组组与区间组）。 */
  cidWidthGroups?: number;
  /** CID /W 声明宽度的 CID 总数。 */
  cidWidthsSpecified?: number;
  /** CID /DW2 竖排缺省 [vy, w1y]。 */
  defaultWidth2?: number[];
  /** /CIDToGIDMap：Identity 或 stream（流只计数不导出）。 */
  cidToGidMap?: string;
  cidToGidMapBytes?: number;
  /** Type3 /FontBBox 四数、/FontMatrix 六数。 */
  fontBBox?: number[];
  fontMatrix?: number[];
  /** 来自 AcroForm /DR 默认资源（非页面资源）。 */
  acroForm?: boolean;
  /** 来自批注 /AP 外观流 Resources（第 234 批挂页、page
   *  为批注所在页；第 237 批未挂页/无页树 page 缺省）。 */
  annotation?: boolean;
}

/** PDF 函数字典摘要（第 297 批：传递/黑版/底色/网点/
 *  软掩膜函数只列不求值不导出流内容；名字形态
 *  Identity/Default 等只列名，字典形态列类型与
 *  Domain/Range/C0/C1/Encode/Decode/Bounds 计数、
 *  指数、采样尺寸与流字节，未识别键只列名不列值）。 */
export interface PdfFunctionSummary {
  /** 名字形态（Identity/Default 等）。 */
  name?: string;
  objectNum?: number;
  inline?: boolean;
  /** /FunctionType（0 采样/2 指数/3 缝合/4 计算器）。 */
  functionType?: number;
  domainCount?: number;
  rangeCount?: number;
  c0Count?: number;
  c1Count?: number;
  /** Type 2 /N 指数。 */
  exponent?: number;
  encodeCount?: number;
  decodeCount?: number;
  /** Type 0 /Size 各维采样数（上限 100）。 */
  size?: number[];
  bitsPerSample?: number;
  order?: number;
  /** Type 3 /Bounds 数与 /Functions 子函数数。 */
  boundsCount?: number;
  subfunctionCount?: number;
  /** Type 0/4 函数流解压后字节数（不导出内容）。 */
  streamBytes?: number;
  customKeys?: string[];
}

/** 半色调色剂子字典（第 297 批：HalftoneType 5 逐色剂，
 *  只列不应用）。 */
export interface PdfHalftoneColorant {
  name: string;
  objectNum?: number;
  halftoneType?: number;
  frequency?: number;
  angle?: number;
  spotFunctionName?: string;
  spotFunction?: PdfFunctionSummary;
  accurateScreens?: boolean;
  customKeys?: string[];
}

/** ExtGState /HT 半色调细节（第 297 批，只列不应用；
 *  /Default 名字形态只列名，字典形态列类型/频率/角度/
 *  网点函数/精确网屏/传递函数，Type 5 逐色剂，
 *  Type 6/10/16 阈值流只报尺寸与字节不导出）。 */
export interface PdfHalftone {
  name?: string;
  objectNum?: number;
  inline?: boolean;
  type?: string;
  halftoneType?: number;
  frequency?: number;
  angle?: number;
  spotFunctionName?: string;
  spotFunction?: PdfFunctionSummary;
  accurateScreens?: boolean;
  transferFunction?: PdfFunctionSummary;
  colorants?: PdfHalftoneColorant[];
  width?: number;
  height?: number;
  streamBytes?: number;
  customKeys?: string[];
}

/** ExtGState /SMask 软掩膜细节（第 297 批，只列不应用；
 *  名字形态只列名，字典形态列子类型/透明度组对象号/
 *  背景色分量/传递函数，未识别键只列名不列值）。 */
export interface PdfSoftMask {
  name?: string;
  objectNum?: number;
  inline?: boolean;
  subtype?: string;
  groupObjectNum?: number;
  backdropColor?: number[];
  transferFunction?: PdfFunctionSummary;
  customKeys?: string[];
}

/** 渐变细节（第 299 批：Shading 条目与 PatternType 2
 *  内嵌 /Shading 共用，只列不渲染不求值；函数逐条摘要、
 *  Coords/Domain/Decode 列实际数值有界截断，网格类型
 *  4-7 的位宽/每行顶点数，流内容不导出）。 */
export interface PdfShadingDetail {
  objectNum?: number;
  inline?: boolean;
  shadingType?: number;
  colorSpace?: string;
  background?: number[];
  bbox?: number[];
  antiAlias?: boolean;
  functions?: PdfFunctionSummary[];
  functionCount?: number;
  coords?: number[];
  coordsCount?: number;
  domain?: number[];
  domainCount?: number;
  extend?: boolean[];
  bitsPerCoordinate?: number;
  bitsPerComponent?: number;
  bitsPerFlag?: number;
  verticesPerRow?: number;
  decode?: number[];
  decodeCount?: number;
  streamBytes?: number;
  customKeys?: string[];
}

/**
 * 第 261 批：图形资源清单条目（只列不应用不渲染）。
 * kind 区分四类页面资源：ExtGState 扩展图形状态、
 * ColorSpace 色彩空间、Pattern 图案、Shading 渐变；
 * 其余字段按 kind 取用，无关字段缺省。
 */
export interface PdfGraphicResource {
  kind: "ExtGState" | "ColorSpace" | "Pattern" | "Shading";
  /** 所在页（1 起）；孤儿/未挂页批注外观缺省不猜。 */
  page?: number;
  /** Resources 里的资源名；孤儿条目缺省。 */
  name?: string;
  objectNum?: number;
  /** 来自 AcroForm /DR 默认资源（非页面资源）。 */
  acroForm?: boolean;
  /** 来自批注 /AP 外观流 Resources（挂页时 page 为批注所在页）。 */
  annotation?: boolean;
  // ExtGState
  /** /CA 描边不透明度（0..1，越界明示缺省）。 */
  alphaStroke?: number;
  /** /ca 填充不透明度（0..1，越界明示缺省）。 */
  alphaFill?: number;
  /** /BM 混合模式名清单（名字或名字数组）。 */
  blendModes?: string[];
  /** /OP 描边叠印。 */
  overprintStroke?: boolean;
  /** /op 填充叠印。 */
  overprintFill?: boolean;
  /** /OPM 叠印模式（0/1）。 */
  overprintMode?: number;
  /** /SA 自动描边调整。 */
  strokeAdjustment?: boolean;
  /** /AIS alpha 是否为形状。 */
  alphaSource?: boolean;
  /** /TK 文字镂空。 */
  textKnockout?: boolean;
  /** /SMask：None 或软掩膜字典 /S 子类型名。 */
  softMask?: string;
  /** /RI 渲染意图名。 */
  renderingIntent?: string;
  /** /FL 平坦度。 */
  flatness?: number;
  /** /SM 平滑度。 */
  smoothness?: number;
  /** /LW 线宽。 */
  lineWidth?: number;
  /** /LC 线帽（0/1/2）。 */
  lineCap?: number;
  /** /LJ 线连接（0/1/2）。 */
  lineJoin?: number;
  /** /ML 斜接限制。 */
  miterLimit?: number;
  /** /D 虚线图案数组部分。 */
  dashPattern?: number[];
  /** /D 虚线相位。 */
  dashPhase?: number;
  /** 含 /TR 传递函数（只标有无，不导出函数）。 */
  transferFunction?: boolean;
  /** 含 /HT 半色调（只标有无）。 */
  halftone?: boolean;
  /** 含 /BG 黑版生成函数（只标有无）。 */
  blackGeneration?: boolean;
  /** 含 /UCR 底色去除函数（只标有无）。 */
  undercolorRemoval?: boolean;
  /** /TR 传递函数逐条摘要（第 297 批；数组形态逐条，
   *  名字/单函数一条，只列不求值）。 */
  transferFunctions?: PdfFunctionSummary[];
  /** /TR2 传递函数逐条摘要（第 297 批）。 */
  transferFunctions2?: PdfFunctionSummary[];
  /** /BG、/BG2 黑版生成函数摘要（第 297 批）。 */
  blackGenerationFunction?: PdfFunctionSummary;
  blackGenerationFunction2?: PdfFunctionSummary;
  /** /UCR、/UCR2 底色去除函数摘要（第 297 批）。 */
  undercolorRemovalFunction?: PdfFunctionSummary;
  undercolorRemovalFunction2?: PdfFunctionSummary;
  /** /HT 半色调细节（第 297 批）。 */
  halftoneDetail?: PdfHalftone;
  /** /SMask 软掩膜细节（第 297 批）。 */
  softMaskDetail?: PdfSoftMask;
  /** /Font [字体 字号] 的 BaseFont/对象号/字号（第 297 批）。 */
  fontBaseFont?: string;
  fontObjectNum?: number;
  fontSize?: number;
  /** 未识别键名清单（只列名不列值，上限 100；
   *  ExtGState 字典，或第 298 批起 ColorSpace 参数/
   *  ICC profile/DeviceN 属性字典，第 299 批起
   *  Pattern/Shading 字典）。 */
  customKeys?: string[];
  // ColorSpace
  /** 色彩空间族名（数组首名或名字本身）。 */
  colorSpace?: string;
  /** 备用/基色彩空间族名（ICCBased /Alternate、Separation/
   *  DeviceN/Indexed/Pattern 的基空间）。 */
  alternate?: string;
  /** 分量数（ICCBased /N、Separation 1、DeviceN 色剂数）。 */
  components?: number;
  /** /Range 数值个数（ICCBased/CalRGB 等）。 */
  rangeCount?: number;
  /** ICC profile 流对象号与解压后字节数（不导出内容）。 */
  profileObjectNum?: number;
  profileBytes?: number;
  /** Indexed 查找表字节数（字符串长或流解压长，不导出）。 */
  lookupBytes?: number;
  /** Indexed 最高索引 /Hival。 */
  lookupHigh?: number;
  /** Separation/DeviceN 色剂名清单（上限 100）。 */
  colorants?: string[];
  /** 含色调变换函数（Separation/DeviceN，只标有无）。 */
  tintFunction?: boolean;
  /** CalGray/CalRGB/Lab /WhitePoint 三元组。 */
  whitePoint?: number[];
  /** CalGray /Gamma。 */
  gamma?: number;
  /** 色调变换函数摘要（第 298 批，Separation/DeviceN
   *  数组第 4 项，只列不求值）。 */
  tintTransformFunction?: PdfFunctionSummary;
  /** CalGray/CalRGB/Lab /BlackPoint 三元组（第 298 批）。 */
  blackPoint?: number[];
  /** CalRGB /Gamma 三元组（第 298 批）。 */
  gammaValues?: number[];
  /** CalRGB /Matrix 九元组（第 298 批）。 */
  calMatrix?: number[];
  /** /Range 实际数值（第 298 批，上限 8 个，
   *  ICCBased/CalRGB/Lab）。 */
  rangeValues?: number[];
  /** DeviceN 属性字典 /Subtype（第 298 批，如
   *  DeviceN/NChannel，未知原样列并警告）。 */
  deviceNSubtype?: string;
  /** DeviceN 属性 /Colorants 字典键名（第 298 批，
   *  上限 100，只列名不列各色剂空间）。 */
  attributeColorants?: string[];
  /** DeviceN 属性 /Process /ColorSpace 族名（第 298 批）。 */
  processColorSpace?: string;
  /** DeviceN 属性 /Process /Colorants 名清单（第 298 批，
   *  上限 100）。 */
  processColorants?: string[];
  /** DeviceN 属性 /MixingHints 键名（第 298 批，
   *  上限 100，只列名不列提示值）。 */
  mixingHints?: string[];
  /** Indexed 查找表流对象号（第 298 批）。 */
  lookupObjectNum?: number;
  // Pattern
  /** /PatternType（1 平铺、2 渐变）。 */
  patternType?: number;
  /** /PaintType（1 着色、2 无着色）。 */
  paintType?: number;
  /** /TilingType（1/2/3）。 */
  tilingType?: number;
  /** /BBox 四元组（Pattern/Shading 共用）。 */
  bbox?: number[];
  xStep?: number;
  yStep?: number;
  /** /Matrix 六元组。 */
  matrix?: number[];
  /** PatternType 2 内嵌 /Shading 的 /ShadingType。 */
  shadingType?: number;
  /** 内嵌 /Shading 细节（第 299 批，Pattern 条目）或
   *  本条目渐变细节（Shading 条目）。 */
  shadingDetail?: PdfShadingDetail;
  /** 平铺图案 /Resources 类别名与各类别条目数
   *  （第 299 批，上限 100 类）。 */
  resourceCategories?: string[];
  resourceCounts?: Record<string, number>;
  /** PatternType 2 含 /ExtGState（第 299 批，只标有无
   *  与对象号，不展开状态）。 */
  patternExtGState?: boolean;
  patternExtGStateObjectNum?: number;
  /** 图案流解压后字节数（不导出内容）。 */
  streamBytes?: number;
  // Shading
  /** /Background 背景色分量。 */
  background?: number[];
  /** /AntiAlias 抗锯齿。 */
  antiAlias?: boolean;
  /** /Function 个数（单个为 1，只计数不导出）。 */
  functionCount?: number;
  /** /Coords 数值个数。 */
  coordsCount?: number;
  /** /Extend 两端延伸标志。 */
  extend?: boolean[];
  /** /Domain 数值个数。 */
  domainCount?: number;
}

/**
 * 第 262 批：Form XObject 清单条目（只列不渲染不执行）。
 * 页/Form/图案/批注外观/AcroForm Resources 里
 * /Subtype/Form 的 XObject 与批注 /AP 外观流本身，
 * 未被引用的 Form 对象附末尾页属不明。
 */
export interface PdfFormXObject {
  /** 所在页（1 起）；孤儿/未挂页批注外观缺省不猜。 */
  page?: number;
  /** Resources 里的资源名；外观流/孤儿条目缺省。 */
  name?: string;
  objectNum?: number;
  /** 来自 AcroForm /DR 默认资源（非页面资源）。 */
  acroForm?: boolean;
  /** 来自批注 /AP 外观（挂页时 page 为批注所在页）。 */
  annotation?: boolean;
  /** 外观种类（N 正常/R 悬停/D 按下；仅外观流条目）。 */
  appearance?: string;
  /** 外观状态名（状态子字典的键；仅外观流条目）。 */
  appearanceState?: string;
  /** /BBox 四元组。 */
  bbox?: number[];
  /** /Matrix 六元组。 */
  matrix?: number[];
  /** 流解压后字节数（不导出内容）。 */
  streamBytes?: number;
  /** /Resources 类别名清单（上限 100）。 */
  resourceCategories?: string[];
  /** 各类别字典条目数（只计数）。 */
  resourceCounts?: Record<string, number>;
  /** /Group /S 子类型（如 Transparency）。 */
  groupSubtype?: string;
  /** /Group /CS 色彩空间族名。 */
  groupColorSpace?: string;
  /** /Group /I 孤立组。 */
  groupIsolated?: boolean;
  /** /Group /K 镂空组。 */
  groupKnockout?: boolean;
  /** /OC 图层名（可选内容组 /Name）。 */
  layer?: string;
  /** /StructParents 结构父键。 */
  structParents?: number;
  /** /StructParent 结构父键（单数形态）。 */
  structParent?: number;
  /** /LastModified 最后修改（日期规范化）。 */
  lastModified?: string;
  /** 含 /Metadata 元数据流（只标有无，不导出）。 */
  metadata?: boolean;
  /** /PieceInfo 应用名清单（上限 100，内容不导出）。 */
  pieceInfoApps?: string[];
  /** 未识别键名清单（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/**
 * 第 300 批：其余 XObject 清单条目（只列不执行不渲染）。
 * Resources /XObject 里 /Subtype 不是 Form/Image 的条目
 * （PostScript /PS、未知子类型、缺 /Subtype）与未被
 * 引用的 /Type/XObject 孤儿对象；此前整批不可见，
 * 流字节含 Tj 字样还会冒充页面文本。
 */
export interface PdfOtherXObject {
  /** 所在页（1 起）；孤儿/未挂页批注外观缺省不猜。 */
  page?: number;
  /** Resources 里的资源名；孤儿条目缺省。 */
  name?: string;
  objectNum?: number;
  /** 内嵌字典（非间接对象）。 */
  inline?: boolean;
  /** 来自 AcroForm /DR 默认资源（非页面资源）。 */
  acroForm?: boolean;
  /** 来自批注 /AP 外观流 Resources。 */
  annotation?: boolean;
  /** /Subtype 原样（PS 或未知子类型；缺失缺省不猜）。 */
  subtype?: string;
  /** /Type 原样（应为 XObject，未知原样列并警告）。 */
  type?: string;
  /** PS /Level1（仅 Level 1 PostScript）。 */
  level1?: boolean;
  /** 流解压后字节数（不导出内容）。 */
  streamBytes?: number;
  /** /Filter 名清单。 */
  filters?: string[];
  /** 含 /DecodeParms（只标有无）。 */
  decodeParms?: boolean;
  /** 含 /F 外部文件引用（只标有无，路径不导出）。 */
  externalFile?: boolean;
  /** /FFilter 外部文件过滤器名清单。 */
  externalFilters?: string[];
  /** /BBox 四元组（未知子类型带时列）。 */
  bbox?: number[];
  /** /Matrix 六元组（未知子类型带时列）。 */
  matrix?: number[];
  /** /Resources 类别名与各类别条目数（上限 100 类）。 */
  resourceCategories?: string[];
  resourceCounts?: Record<string, number>;
  /** /OC 图层名（可选内容组 /Name）。 */
  layer?: string;
  /** /StructParents、/StructParent 结构父键。 */
  structParents?: number;
  structParent?: number;
  /** /LastModified 最后修改（日期规范化）。 */
  lastModified?: string;
  /** 含 /Metadata 元数据流（只标有无，不导出）。 */
  metadata?: boolean;
  /** /PieceInfo 应用名清单（上限 100，内容不导出）。 */
  pieceInfoApps?: string[];
  /** /AF 关联文件计数（只计数不打开）。 */
  associatedFiles?: number;
  /** 未识别键名清单（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** 签名构建属性一项（第 273 批：/Prop_Build 的 /Filter
 *  处理器或 /App 应用，只列不应用；/Name 名字或字符串、
 *  /R 修订号、/Date 日期规范化，App 另有 /OS 与
 *  /NonEFontNoWarn，未识别键只列名不列值）。 */
export interface PdfSignatureBuildEntry {
  name?: string;
  revision?: number;
  date?: string;
  os?: string;
  nonEmbeddedFontWarning?: boolean;
  customKeys?: string[];
}

/** 签名 /Prop_Build 构建属性（第 273 批，只列不应用）。 */
export interface PdfSignatureBuildProperties {
  filter?: PdfSignatureBuildEntry;
  app?: PdfSignatureBuildEntry;
  customKeys?: string[];
}

/** 签名引用变换参数（第 273 批：/TransformParams 只列
 *  不应用不锁定；DocMDP /P 允许修改级别、FieldMDP
 *  /Action 与 /Fields、UR/UR3 允许操作名字清单、
 *  /Msg 提示，未识别键只列名不列值）。 */
export interface PdfSignatureTransformParams {
  type?: string;
  version?: string;
  permissionLevel?: number;
  action?: string;
  fields?: string[];
  allowed?: Record<string, string[]>;
  message?: string;
  customKeys?: string[];
}

/** 签名 /Reference 一条（第 273 批，只列不验证不应用；
 *  /DigestValue 只报字节数不导出摘要值）。 */
export interface PdfSignatureReference {
  type?: string;
  transformMethod?: string;
  dataObjectNum?: number;
  digestMethod?: string;
  digestValueBytes?: number;
  digestLocation?: number[];
  transformParams?: PdfSignatureTransformParams;
}

export interface PdfSignature {
  /** AcroForm Sig 字段全名（未挂字段的孤儿签名字典为空串）。 */
  fieldName: string;
  /** 字段 /V 指向签名字典（已签）；无 /V 或 /V 目标缺失为 false。 */
  signed: boolean;
  /** 签名字典对象号（/V 为间接引用时）。 */
  objectNum?: number;
  /** Widget 所在页（1 起，页树顺序）。 */
  pages?: number[];
  /** 签名字典 /Type：Sig / DocTimeStamp 等原样。 */
  sigType?: string;
  /** /Filter 处理器名。 */
  filter?: string;
  /** /SubFilter 子过滤器名（adbe.pkcs7.detached 等）。 */
  subFilter?: string;
  /** /Name 签署人。 */
  signerName?: string;
  /** /Reason 签署原因。 */
  reason?: string;
  /** /Location 签署地点。 */
  location?: string;
  /** /ContactInfo 联系信息。 */
  contactInfo?: string;
  /** /M 签署日期（D: 格式规范化为 ISO 式串）。 */
  signingDate?: string;
  /** /ByteRange 四元组（形状合规时原样）。 */
  byteRange?: number[];
  /** ByteRange 恰覆盖全文件（首段从 0 起、末段止于文件尾）。 */
  coversWholeFile?: boolean;
  /** /Contents 签名值字符串字节数（只报长度，不导出内容）。 */
  contentsBytes?: number;
  /** /Reference 变换方法名清单（DocMDP/FieldMDP/UR3 等）。 */
  transformMethods?: string[];
  /** /Reference 逐条细节（第 273 批，只列不验证不应用）。 */
  references?: PdfSignatureReference[];
  /** /R 处理器修订号（第 273 批，原样列）。 */
  handlerRevision?: number;
  /** /Prop_AuthTime 认证耗时（第 273 批，原样列）。 */
  authTime?: number;
  /** /Prop_AuthType 认证方式（第 273 批：0/1/2 原样，
   *  未知值明示警告仍列）。 */
  authType?: number;
  /** /Prop_Build 构建属性（第 273 批，只列不应用）。 */
  buildProperties?: PdfSignatureBuildProperties;
  /** 认证签名：Catalog /Perms /DocMDP 指向本签名或含 DocMDP 变换。 */
  certification?: boolean;
  /** 文档时间戳：/Type DocTimeStamp 或 SubFilter ETSI.RFC3161。 */
  timestamp?: boolean;
  /** 未挂 AcroForm 字段的签名字典（页属/字段名不明）。 */
  unattached?: boolean;
}

export interface PdfAction {
  /** 动作挂载处：目录/页/批注/大纲/表单字段/文档级脚本名/未挂载。 */
  source: "catalog" | "page" | "annotation" | "outline" | "field"
    | "javascript-name" | "unattached";
  /** 触发键：OpenAction、A，或 /AA 子键（O/C/D/U/K/F 等原样）。 */
  trigger: string;
  /** 所在页（1 起，页树顺序；目录/大纲/未挂载缺省）。 */
  page?: number;
  /** 批注类型或标题、大纲标题、字段全名、脚本名等挂载者标识。 */
  owner?: string;
  /** /S 动作类型（缺失明示 Unknown 不猜）；OpenAction 目标数组为 Destination。 */
  type: string;
  /** 动作字典对象号（间接引用时）。 */
  objectNum?: number;
  /** /Next 动作链序号（0 为首个；无链缺省）。 */
  chainIndex?: number;
  /** URI 动作 /URI（只列不打开）。 */
  uri?: string;
  /** GoToR/Launch/SubmitForm/ImportData 的文件（/F 字符串或 filespec /UF、/F）。 */
  file?: string;
  /** GoTo/OpenAction 目标页（1 起；解析不到缺省不猜）。 */
  destPage?: number;
  /** GoTo 命名目标名（名字/字符串目标原样）。 */
  namedDestination?: string;
  /** Named 动作 /N 命名命令。 */
  namedAction?: string;
  /** JavaScript 动作 /JS 原文（有界截断，只列不执行）。 */
  javascript?: string;
  /** /JS 全长（字符串或脚本流解压后长度）。 */
  javascriptBytes?: number;
  /** SubmitForm/ResetForm /Fields 字段数。 */
  fieldsCount?: number;
  /** Hide 动作 /T 目标批注名清单（有界）。 */
  hideTargets?: string[];
  /** Launch /Win /P 参数、/D 目录（只列不启动）。 */
  launchParams?: string;
  launchDir?: string;
  /** /D 目标视图（第 301 批：XYZ/Fit 等，未知原样列，
   *  口径同大纲目标，只列不跳转）。 */
  destView?: string;
  /** /D 目标视图参数（第 301 批：合规数/null 才列）。 */
  destParameters?: Array<number | null>;
  /** URI /IsMap 是否坐标映射链接（第 301 批）。 */
  isMap?: boolean;
  /** GoToR/GoToE/Launch /NewWindow 是否新窗口（第 301 批）。 */
  newWindow?: boolean;
  /** Hide /H（第 301 批：true 显示、false 隐藏）。 */
  hideShow?: boolean;
  /** SubmitForm /Flags 原值（第 301 批，非负整数才列）。 */
  submitFlags?: number;
  /** SubmitForm /Flags 已知位解码（第 301 批，只列不提交）。 */
  submitFlagNames?: string[];
  /** SubmitForm /Flags 未知位原值（第 301 批）。 */
  submitUnknownFlagBits?: number;
  /** SubmitForm/ResetForm /Fields 字段名清单（第 301 批，
   *  上限 100；字段字典引用认 /T，认不出以对象号明示）。 */
  fieldNames?: string[];
  /** SetOCGState /State 逐组状态与图层（第 301 批：
   *  ON/OFF/Toggle 未知原样列并警告，图层认 /Name，
   *  认不出以对象号明示，只列不切换）。 */
  ocgState?: Array<{ state: string; layers: string[] }>;
  /** SetOCGState /PreserveRB 是否保留单选组（第 301 批）。 */
  preserveRadioButtons?: boolean;
  /** Sound /Sound 声音流对象号（第 301 批，只列不播放）。 */
  soundObjectNum?: number;
  /** Sound /Volume 音量（第 301 批：-1..1 才列）。 */
  soundVolume?: number;
  /** Sound /Synchronous、/Repeat、/Mix（第 301 批）。 */
  soundSynchronous?: boolean;
  soundRepeat?: boolean;
  soundMix?: boolean;
  /** Movie /Operation 操作（第 301 批：Play/Stop/Pause/
   *  Resume，未知原样列并警告，只列不播放）。 */
  movieOperation?: string;
  /** Movie /Annotation 批注对象号（第 301 批）。 */
  movieAnnotationObjectNum?: number;
  /** Rendition /OP 操作码（第 301 批：0..4 才列，
   *  只列不播放）。 */
  renditionOperation?: number;
  /** Rendition /R 呈现对象号、/AN 批注对象号（第 301 批）。 */
  renditionObjectNum?: number;
  renditionAnnotationObjectNum?: number;
  /** GoTo3DView /TA 批注对象号（第 301 批）。 */
  goTo3dAnnotationObjectNum?: number;
  /** GoTo3DView /V 视图名（第 301 批：名字/字符串原样）。 */
  goTo3dViewName?: string;
  /** GoTo3DView /V 视图对象号（第 301 批：引用形态）。 */
  goTo3dViewObjectNum?: number;
  /** GoTo3DView /V 视图序号（第 301 批：整数形态）。 */
  goTo3dViewIndex?: number;
  /** Thread /B bead 对象号或序号（第 301 批，二者分列
   *  不混淆，只列不跟随）。 */
  threadBeadObjectNum?: number;
  threadBeadIndex?: number;
  /** GoToE /T 目标关系/内嵌文件名/页号（第 301 批，
   *  只列不打开）。 */
  embeddedTargetRelation?: string;
  embeddedTargetName?: string;
  embeddedTargetPage?: number;
  /** Launch /Mac、/Unix 文件（第 301 批，只列不启动）。 */
  launchMacFile?: string;
  launchUnixFile?: string;
  /** 动作字典未识别键名（第 301 批，只列名不列值，
   *  上限 100，嵌套流排除正文抽取）。 */
  customKeys?: string[];
}

export interface PdfLayerUsage {
  /** /Usage /CreatorInfo /Creator 创建者。 */
  creator?: string;
  /** /Usage /CreatorInfo /Subtype 创建者子类型。 */
  creatorSubtype?: string;
  /** /Usage /Language /Lang 语言。 */
  language?: string;
  /** /Usage /Language /Preferred 是否首选语言（第 272 批）。 */
  languagePreferred?: boolean;
  /** /Usage /Zoom /min、/max 缩放范围。 */
  zoomMin?: number;
  zoomMax?: number;
  /** /Usage /Print /Subtype 打印子类型（第 272 批）。 */
  printSubtype?: string;
  /** /Usage /Print /PrintState 打印状态（ON/OFF，未知原样列并警告）。 */
  printState?: string;
  /** /Usage /View /ViewState 查看状态（ON/OFF）。 */
  viewState?: string;
  /** /Usage /Export /ExportState 导出状态（ON/OFF）。 */
  exportState?: string;
  /** /Usage /PageElement 页面元素类型名（未知原样列并警告）。 */
  pageElement?: string;
  /** /Usage /User /Type 用户类型（第 272 批：Ind/Title/Org，
   *  未知原样列并警告，只列不按用户切换图层）。 */
  userType?: string;
  /** /Usage /User /Name 用户名清单（第 272 批：单字符串
   *  或字符串数组归一，上限 100）。 */
  userNames?: string[];
  /** /Usage 未识别键名（第 272 批，只列名不列值，上限 100）。 */
  customKeys?: string[];
}

export interface PdfLayer {
  /** OCG /Name 图层名（缺失为空串明示，不猜）。 */
  name: string;
  /** OCG 对象号（间接引用时）。 */
  objectNum?: number;
  /** /Intent 意图名清单（View/Design 等）。 */
  intent?: string[];
  /** 默认配置 /D 下的初始状态（BaseState + ON/OFF 换算；
   *  BaseState Unchanged 或无默认配置时缺省不猜）。 */
  defaultState?: "on" | "off";
  /** 在默认配置 /Locked 清单里（界面不可切换）。 */
  locked?: boolean;
  /** /Order 顺序树里的分组路径（组名以 / 连接；顶层缺省）。 */
  orderGroup?: string;
  /** /Usage 用途字典摘要。 */
  usage?: PdfLayerUsage;
  /** 被哪些页引用（页 Resources /Properties、批注/XObject /OC，1 起）。 */
  pages?: number[];
  /** 未挂 /OCProperties /OCGs 的 OCG 对象（附末尾）。 */
  unattached?: boolean;
}

export interface PdfLayerAutoState {
  /** /D /AS 条目 /Event（View/Print/Export）。 */
  event?: string;
  /** /Category 用途类别名清单。 */
  categories?: string[];
  /** 受影响图层名清单（引用换算，认不出以对象号明示）。 */
  layers?: string[];
}

/** 图层配置字典细节（第 271 批，只列不应用不切换）：
 *  默认配置 /D 与备选配置 /Configs 同口径，isDefault
 *  标默认者。on/off/locked 为图层名清单（引用不在
 *  /OCGs 时以对象号明示），orderGroups 为 /Order 顺序
 *  树里的分组名，radioGroups 为 /RBGroups 单选组
 *  （组内图层名），autoStateCount 为 /AS 条目数（默认
 *  配置条目细节另见 layerAutoStates）。形状不合明示
 *  警告、字段缺省不猜。 */
export interface PdfLayerConfig {
  /** 是否默认配置 /D（备选配置缺省）。 */
  isDefault?: boolean;
  /** /Name 配置名（无名缺省不猜）。 */
  name?: string;
  /** /Creator 创建者。 */
  creator?: string;
  /** /BaseState 原样（ON/OFF/Unchanged，未知原样列并警告）。 */
  baseState?: string;
  /** /Intent 意图名清单。 */
  intent?: string[];
  /** /ListMode 图层面板列示模式名（AllPages/VisiblePages）。 */
  listMode?: string;
  /** /ON 明示开的图层名（上限 100）。 */
  onLayers?: string[];
  /** /OFF 明示关的图层名（上限 100）。 */
  offLayers?: string[];
  /** /Locked 锁定图层名（上限 100）。 */
  lockedLayers?: string[];
  /** /Order 顺序树分组名（上限 100）。 */
  orderGroups?: string[];
  /** /RBGroups 单选组（组内图层名，上限 100 组）。 */
  radioGroups?: string[][];
  /** /AS 自动状态条目数。 */
  autoStateCount?: number;
  /** 未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** Catalog /OCProperties 图层根字典（第 308 批，只列
 *  不应用不切换）：根与 /OCGs、/D、/Configs 是间接对象
 *  还是内嵌、/OCGs 原始条数与实际列出/重复/无效/未挂载
 *  图层数对照、备选配置原始条数、未识别键（只列名
 *  不列值，上限 100，嵌套流排除正文抽取）。形状不合/
 *  引用缺失明示警告、字段缺省不猜；无 /OCProperties
 *  或根形状不合时结果缺省。 */
export interface PdfLayerRoot {
  /** 根字典对象号（间接引用时）。 */
  objectNum?: number;
  /** 根字典内嵌在 Catalog 里（间接引用时缺省）。 */
  inline?: boolean;
  /** /OCGs 数组对象号（间接引用时）。 */
  ocgsObjectNum?: number;
  /** /OCGs 原始条数（不是数组/引用缺失时缺省不猜）。 */
  ocgsCount?: number;
  /** 实际列出的挂载图层数（重复/无效/超上限不计）。 */
  listedLayerCount: number;
  /** /OCGs 中重复出现的图层引用数（只列一次）。 */
  duplicateLayerCount?: number;
  /** /OCGs 中缺失或不是字典的条目数（跳过不猜）。 */
  invalidLayerCount?: number;
  /** 未挂 /OCGs 的 OCG 对象数（附 layers 末尾）。 */
  unattachedLayerCount: number;
  /** 默认配置 /D 对象号（间接引用时）。 */
  defaultConfigObjectNum?: number;
  /** 默认配置 /D 内嵌在根字典里（间接引用时缺省）。 */
  defaultConfigInline?: boolean;
  /** 备选配置 /Configs 数组对象号（间接引用时）。 */
  alternateConfigsObjectNum?: number;
  /** /Configs 原始条数（不是数组/引用缺失时缺省不猜）。 */
  alternateConfigCount?: number;
  /** 未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

export interface PdfLayerMembership {
  /** OCMD 来源：页 Resources /Properties 资源名、批注 /OC、
   *  XObject /OC、未被引用的 OCMD 对象（unattached）。
   *  第 243 批：Form XObject 与批注外观 Resources
   *  /Properties 里的 OCMD 同样单列（source=property，
   *  container 标明所在容器）。 */
  source: "property" | "annotation" | "xobject" | "unattached";
  /** /Properties 资源名（source=property 时）。 */
  name?: string;
  /** 所在容器（第 243 批）：Form XObject Resources 内为
   *  form，批注外观流 Resources 内为 annotation；页
   *  Resources 与批注/XObject 自身 /OC 缺省。 */
  container?: "form" | "annotation";
  /** 所在页（1 起；unattached 与未挂页批注外观缺省不猜）。 */
  page?: number;
  /** OCMD 对象号（间接引用时）。 */
  objectNum?: number;
  /** /P 可见性策略（AnyOn/AllOn/AnyOff/AllOff；缺省
   *  按规范 AnyOn 求值、此处缺省不冒充已声明）。 */
  policy?: string;
  /** /OCGs 成员图层名清单（认不出以对象号明示）。 */
  layers: string[];
  /** /VE 可见性表达式渲染（如 And(A, Not(B))；有 /VE
   *  时按表达式求值、/P 不再生效）。 */
  expression?: string;
  /** 按默认配置初始状态求值的可见性；任一成员状态
   *  不明且不足以判定、或表达式/策略形状不合时缺省不猜。 */
  visible?: boolean;
}

export interface PdfLayerMarkedContent {
  /** 所在页（1 起；未挂页批注外观缺省不猜，第 242 批）。 */
  page?: number;
  /** 段来源（第 242 批）：页内容流缺省，Form XObject
   *  内为 form，批注外观流内为 annotation。 */
  source?: "form" | "annotation";
  /** /OC BDC/DP 的 /Properties 资源名；内嵌字典形态
   *  （/OC <<…>> BDC，第 242 批按字典求值）缺省。 */
  property?: string;
  /** 该资源名/内嵌字典对应的成员图层名清单（查不到缺省）。 */
  layers?: string[];
  /** 与外层 /OC 段及 Form/批注自身 /OC 叠加（逻辑与）
   *  后的默认可见性；状态不明/资源查不到时缺省不猜。 */
  visible?: boolean;
  /** /OC 段嵌套深度（1 起；DP 点为当前深度，Form 内
   *  段接续调用处深度）。 */
  depth: number;
}

/** 内容流通用 marked-content 段/点一项（第 295 批：
 *  BDC/BMC/DP/MP 全标签，只列不应用；/OC 段显隐仍见
 *  layerMarkedContent）。property 为 /Properties 资源名，
 *  inline 为内嵌属性字典，propertyObjectNum 为资源名
 *  指向的对象号；属性摘要口径同 PdfPageProperty
 *  （Type/Subtype/OC 引用/文本/BBox/Attached/MCID，
 *  未识别键只列名不列值上限 100）；closed 仅
 *  BDC/BMC 有（EMC 是否配对关闭，DP/MP 点缺省）。 */
export interface PdfMarkedContentSegment {
  page?: number;
  source?: "form" | "annotation";
  tag: string;
  operator: "BDC" | "BMC" | "DP" | "MP";
  /** 通用嵌套深度（1 起；DP/MP 点为所在层级，
   *  Form 内段接续调用处深度）。 */
  depth: number;
  property?: string;
  inline?: boolean;
  propertyObjectNum?: number;
  type?: string;
  subtype?: string;
  ocObjectNum?: number;
  ocType?: string;
  layerName?: string;
  ocgCount?: number;
  alt?: string;
  actualText?: string;
  expansion?: string;
  lang?: string;
  bbox?: number[];
  attached?: string[];
  mcid?: number;
  customKeys?: string[];
  closed?: boolean;
}

export interface PdfStructureMarkedContent {
  /** marked-content 标识 /MCID（整数）。 */
  id: number;
  /** 所在页（1 起；MCR /Pg 或元素 /Pg 换算，认不出缺省）。 */
  page?: number;
  /** MCR /Stm 内容流对象号（第 291 批，只列不解码）。 */
  streamObjectNum?: number;
  /** MCR /StmOwn 内容流所属对象号（第 291 批）。 */
  streamOwnerObjectNum?: number;
  /** MCR 未识别键（只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

export interface PdfStructureObjectRef {
  /** OBJR /Obj 指向的对象号（批注等，只列不打开）。 */
  objectNum: number;
  /** 所在页（1 起；OBJR /Pg 或元素 /Pg 换算，认不出缺省）。 */
  page?: number;
  /** OBJR 未识别键（只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** 结构属性对象一项（第 292 批：元素 /A 或 ClassMap 类的
 *  一个属性字典，只列不应用；数组形态中字典后的修订号
 *  归该字典，展平 attributes 口径不变）。 */
export interface PdfStructureAttributeObject {
  /** 属性字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 属性字典为内嵌字典时 true。 */
  inline?: boolean;
  /** /O 属性归属名字原样（如 Layout/List/Table，缺失缺省）。 */
  owner?: string;
  /** 数组形态中紧跟该字典的修订号（非负整数，缺失缺省）。 */
  revision?: number;
  /** 属性键名清单（含 /O，上限 100，只列名）。 */
  keys: string[];
}

export interface PdfStructureClass {
  /** ClassMap 属性类名。 */
  name: string;
  /** 属性字典展平（/O 归属与其余键，值有界字符串化）。 */
  attributes: Record<string, string>;
  /** 该类的属性对象逐条清单（第 292 批）。 */
  attributeObjects?: PdfStructureAttributeObject[];
}

export interface PdfStructureParentElement {
  /** StructElem 对象号（直写字典缺省）。 */
  objectNum?: number;
  /** /S 结构类型（对象缺失/无 /S 缺省不猜）。 */
  type?: string;
  /** /Pg 所在页（1 起，页引用按页树顺序换算）。 */
  page?: number;
  /** 是否确在结构树 /K 递归中（未挂树不冒充）。 */
  inTree: boolean;
}

export interface PdfStructureParentEntry {
  /** ParentTree 数字键（页 /StructParents 或批注 /StructParent）。 */
  key: number;
  /** 该键对应的页（页 /StructParents 换算，认不出缺省）。 */
  page?: number;
  /** 按 MCID 下标的元素清单（null=该槽为空）；单元素形态为一项。 */
  elements: (PdfStructureParentElement | null)[];
}

export interface PdfStructureIdEntry {
  /** IDTree 键（元素 /ID）。 */
  id: string;
  /** StructElem 对象号（直写字典缺省）。 */
  objectNum?: number;
  /** /S 结构类型（认不出缺省）。 */
  type?: string;
  /** /Pg 所在页（1 起）。 */
  page?: number;
  /** 是否确在结构树 /K 递归中。 */
  inTree: boolean;
}

export interface PdfStructureElement {
  /** 结构树深度（根元素 0 起）。 */
  depth: number;
  /** StructElem 对象号（直写字典缺省）。 */
  objectNum?: number;
  /** /S 结构类型（缺失明示 Unknown 不猜）。 */
  type: string;
  /** RoleMap 映射到的标准类型（与 type 不同时列）。 */
  standardType?: string;
  /** /T 标题（有界截断）。 */
  title?: string;
  /** /Alt 替代文本（无障碍描述，有界截断）。 */
  alt?: string;
  /** /ActualText 实际文本（有界截断）。 */
  actualText?: string;
  /** /E 缩略语展开文本（有界截断）。 */
  expansion?: string;
  /** /Lang 语言标识。 */
  lang?: string;
  /** /ID 元素标识。 */
  id?: string;
  /** /C 属性类名清单。 */
  classes?: string[];
  /** 属性（第 245 批：/C 类经 ClassMap 解析后与 /A
   *  属性字典合并，/A 同名键优先；值有界字符串化）。 */
  attributes?: Record<string, string>;
  /** /A 属性对象逐条清单（第 292 批，只列不应用；类属性
   *  对象见 structureClassMap 各类的 attributeObjects）。 */
  attributeObjects?: PdfStructureAttributeObject[];
  /** /R 修订号。 */
  revision?: number;
  /** /Pg 所在页（1 起，页引用按页树顺序换算）。 */
  page?: number;
  /** /K 中的 marked-content 引用（整数 MCID 与 MCR 字典）。 */
  markedContent?: PdfStructureMarkedContent[];
  /** /K 中的 OBJR 对象引用。 */
  objectRefs?: PdfStructureObjectRef[];
  /** /Type 名字原样（第 291 批，应为 StructElem，未知明示）。 */
  elementType?: string;
  /** /P 声明的父元素/根对象号（与实际树父对照，不改写）。 */
  parentObjectNum?: number;
  /** /Phoneme 发音文本（有界截断，只列不朗读）。 */
  phoneme?: string;
  /** /PhoneticAlphabet 发音字母表标识。 */
  phoneticAlphabet?: string;
  /** /AF 关联文件数（只计数不打开，嵌套流排除正文）。 */
  associatedFiles?: number;
  /** 未识别键（只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** Catalog /MarkInfo 标记信息（第 290 批：只列不应用；
 *  无 /MarkInfo 缺省，形状不合字段缺省明示不猜）。 */
export interface PdfMarkInfo {
  /** MarkInfo 为间接引用时的对象号。 */
  objectNum?: number;
  /** MarkInfo 为 Catalog 内嵌字典时 true。 */
  inline?: boolean;
  /** /Marked（有 MarkInfo 无 /Marked 按规范缺省 false；
   *  形状不合缺省不明不猜）。 */
  marked?: boolean;
  /** /UserProperties：含用户属性（缺失/形状不合缺省）。 */
  userProperties?: boolean;
  /** /Suspects：含可疑标记内容（缺失/形状不合缺省）。 */
  suspects?: boolean;
  /** 未识别键（只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** Catalog /StructTreeRoot 结构树根（第 290 批：只列不
 *  应用，根声明与实际元素/各表计数对照；无根缺省）。 */
export interface PdfStructureRoot {
  /** 结构树根为间接引用时的对象号。 */
  objectNum?: number;
  /** 结构树根为 Catalog 内嵌字典时 true。 */
  inline?: boolean;
  /** /Type 名字原样（应为 StructTreeRoot，未知明示）。 */
  type?: string;
  /** /K 直接子项数（数组长度或单项 1；无 /K 为 0，
   *  形状不合缺省）。 */
  rootKids?: number;
  /** 实际列出的结构元素总数（与 structure 同源）。 */
  elementCount: number;
  /** 实际元素最深层级（根元素 0 起；无元素缺省）。 */
  maxDepth?: number;
  /** 是否带 /RoleMap（条数见 structureRoleMap）。 */
  hasRoleMap: boolean;
  /** 是否带 /ClassMap（类数见 structureClassMap）。 */
  hasClassMap: boolean;
  /** 是否带 /ParentTree（条数见 structureParentTree）。 */
  hasParentTree: boolean;
  /** 是否带 /IDTree（条数见 structureIdTree）。 */
  hasIdTree: boolean;
  /** 未识别键（只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** Catalog /ViewerPreferences（第 246 批：只列不应用；
 *  形状不合的已知键缺省并明示，未知键进 custom 有界列）。 */
/** Catalog /Extensions 开发者扩展一项（第 274 批：只列
 *  不应用，/URL 只列不打开，未识别键只列名不列值）。 */
export interface PdfDeveloperExtension {
  /** 开发者前缀名（如 ADBE，字典键原样）。 */
  prefix: string;
  /** 扩展字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 扩展条目为内嵌值（非间接引用，第 313 批）。 */
  inline?: true;
  /** /Type 名字原样（应为 DeveloperExtensions，未知明示）。 */
  type?: string;
  /** /BaseVersion 基础 PDF 版本名字原样（未知明示）。 */
  baseVersion?: string;
  /** /ExtensionLevel 扩展级别（非负整数）。 */
  extensionLevel?: number;
  /** /ExtensionRevision 扩展修订标识（字符串/名字）。 */
  extensionRevision?: string;
  /** /URL 扩展说明地址（只列不打开）。 */
  url?: string;
  /** 未识别键名清单（上限 100，只列名不列值）。 */
  customKeys?: string[];
  /** 条目不是字典时只列形态。 */
  valueKind?: string;
}

/** Catalog /Extensions 根字典（第 313 批：只列不应用；
 *  prefixCount 为原始前缀数，与实际列出对照，超上限
 *  截断差额可见；无 /Extensions 或根形状不合缺省）。 */
export interface PdfExtensionsRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为内嵌字典。 */
  inline?: true;
  /** 根字典原始开发者前缀数。 */
  prefixCount: number;
}

/** Catalog /URI 根字典（第 313 批：只列不打开；
 *  未识别键只列名不列值，嵌套流排除正文；无 /URI
 *  或根形状不合缺省，基址见 uriBase）。 */
export interface PdfUriRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为内嵌字典。 */
  inline?: true;
  /** 未识别键名清单（上限 100，只列名不列值）。 */
  customKeys?: string[];
}

/** Catalog /Names 中一棵名字树根（第 314 批：只列不应用；
 *  known 为已知标准树，未识别树只列名、嵌套流排除正文）。 */
export interface PdfNameTreeRootEntry {
  /** 名字树键名（如 Dests/AP）。 */
  key: string;
  /** 树根为间接引用时的对象号。 */
  objectNum?: number;
  /** 树根为内嵌字典。 */
  inline?: true;
  /** 已知标准名字树（其余为厂商自加，只列名不列值）。 */
  known?: true;
}

/** Catalog /Names 根字典（第 314 批：只列不应用；
 *  treeCount 为原始名字树数，与实际列出对照，超上限
 *  截断差额可见；无 /Names 或根形状不合缺省）。 */
export interface PdfNamesRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为内嵌字典。 */
  inline?: true;
  /** 根字典原始名字树数。 */
  treeCount: number;
  /** 逐树根清单（上限 100 棵，截断明示）。 */
  trees: PdfNameTreeRootEntry[];
}

/** Catalog 旧式 /Dests 根字典（第 314 批：只列不跳转；
 *  entryCount 为原始条目数，与命名目标清单对照；
 *  无 /Dests 或根形状不合缺省）。 */
export interface PdfLegacyDestsRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为内嵌字典。 */
  inline?: true;
  /** 根字典原始命名目标条目数。 */
  entryCount: number;
}

/** Catalog 根字典本身（第 315 批：只列不应用；此前只读
 *  各子字典，根对象号/键数/已知与未识别键对照、多个
 *  /Type/Catalog 对象时其余对象整批不可见。无 Catalog
 *  缺省）。 */
export interface PdfCatalogRoot {
  /** Catalog 对象号（首个 /Type/Catalog 对象）。 */
  objectNum: number;
  /** /Type 名字原样（应为 Catalog）。 */
  type?: string;
  /** 根字典原始键数。 */
  keyCount: number;
  /** 已知标准键数（与 presentKeys 对照）。 */
  knownKeyCount: number;
  /** 未识别键数（明细见 catalogCustomKeys，上限 100）。 */
  customKeyCount: number;
  /** 在场的已知标准键（按字典序出现顺序）。 */
  presentKeys: string[];
  /** /Type/Catalog 对象总数（>1 时只读首个，其余明示）。 */
  catalogCount: number;
  /** 其余 Catalog 对象号（上限 100，截断明示）。 */
  otherObjectNums?: number[];
}

/** Catalog /AF 关联文件数组根（第 315 批：只列不打开；
 *  entryCount 为原始条目数，与附件清单对照；无 /AF
 *  或根形状不合缺省，坏形状警告见附件段）。 */
export interface PdfAssociatedFilesRoot {
  /** 数组为间接引用时的对象号。 */
  objectNum?: number;
  /** 数组为 Catalog 内嵌数组。 */
  inline?: true;
  /** 数组原始条目数。 */
  entryCount: number;
}

/** Catalog /OpenAction 根（第 315 批：只列不执行不跳转；
 *  字典形态为动作、数组形态为目标，count 为字典键数
 *  或目标数组条目数；无 /OpenAction 或形状不合缺省）。 */
export interface PdfOpenActionRoot {
  /** 根为间接引用时的对象号。 */
  objectNum?: number;
  /** 根为 Catalog 内嵌字典/数组。 */
  inline?: true;
  /** 根形态：动作字典或目标数组。 */
  valueKind: "dict" | "array";
  /** 字典形态 /S 动作类型原样（缺失/形状不合缺省）。 */
  actionType?: string;
  /** 字典键数或目标数组条目数。 */
  count: number;
}

/** Catalog /AA 附加动作根（第 315 批：只列不执行；
 *  triggers 为触发键清单上限 100、triggerCount 为原始
 *  触发数对照，未知触发键进 customKeys 只列名；
 *  无 /AA 或根形状不合缺省，坏形状警告见动作段）。 */
export interface PdfCatalogAdditionalActionsRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为 Catalog 内嵌字典。 */
  inline?: true;
  /** 原始触发键数。 */
  triggerCount: number;
  /** 触发键清单（上限 100，截断明示）。 */
  triggers: string[];
  /** 未知触发键名（上限 100，只列名不列值）。 */
  customKeys?: string[];
}

/** 根数组/数字树坏条目定位（第 318 批：此前三根
 *  （/Threads、/OutputIntents、/PageLabels）原始与列出
 *  差异只给计数，坏条目在哪一位、什么形态、为何跳过
 *  无从定位；本批逐条列位置与原因，只列不修复）。 */
export interface PdfRootBadEntry {
  /** 原始数组中的位置（1 起；页码标签为 /Nums 条目
   *  位置，配对坏条目指索引条目位置）。 */
  index: number;
  /** 条目为间接引用时的对象号。 */
  objectNum?: number;
  /** 条目为内嵌字典。 */
  inline?: true;
  /** 原始条目形态（dict/array/name/string/number/
   *  word/ref，只列形态不列值）。 */
  valueKind: string;
  /** 跳过原因：missing 引用缺失、not-dict 不是字典、
   *  truncated 超上限未列；页码标签 /Nums 另有
   *  bad-index 索引不合、bad-spec 区间字典不合、
   *  bad-style 样式认不出、bad-start 起始值不合、
   *  odd-tail 奇数末条无配对、duplicate 重复区间索引
   *  被先到者胜淘汰（第 319 批）。 */
  reason: "missing" | "not-dict" | "truncated"
    | "bad-index" | "bad-spec" | "bad-style"
    | "bad-start" | "odd-tail" | "duplicate";
  /** 页码标签坏条目的区间索引原值（索引合规才列）。 */
  rangeIndex?: number;
  /** duplicate 时先到者（胜者）在其节点 /Nums 中的
   *  位置（1 起，第 319 批）。 */
  keptIndex?: number;
  /** duplicate 时胜者区间字典为间接引用时的对象号。 */
  keptObjectNum?: number;
  /** duplicate 时胜者区间字典为内嵌字典。 */
  keptInline?: true;
  /** duplicate 时胜者所在数字树节点为间接引用时的
   *  对象号。 */
  keptNodeObjectNum?: number;
  /** duplicate 时胜者所在数字树节点为内嵌字典。 */
  keptNodeInline?: true;
}

/** Catalog /OutputIntents 数组根（第 316 批：只列不应用
 *  色彩管理；entryCount 为原始条目数，与实际列出对照，
 *  坏条目/超上限差额可见；无 /OutputIntents 或根形状
 *  不合缺省，引用缺失与形状不合分别明示）。 */
export interface PdfOutputIntentsRoot {
  /** 数组为间接引用时的对象号。 */
  objectNum?: number;
  /** 数组为 Catalog 内嵌数组。 */
  inline?: true;
  /** 数组原始条目数。 */
  entryCount: number;
  /** 坏/截断条目总数（第 318 批，无坏条目缺省）。 */
  badEntryCount?: number;
  /** 坏/截断条目逐条定位（上限 100 个，截断明示）。 */
  badEntries?: PdfRootBadEntry[];
}

/** Catalog /Threads 数组根（第 316 批：只列不跟随阅读；
 *  entryCount 为原始条目数，与实际列出对照，未挂
 *  Catalog 的线索另计 unattachedCount；无 /Threads 或
 *  根形状不合缺省，引用缺失与形状不合分别明示）。 */
export interface PdfThreadsRoot {
  /** 数组为间接引用时的对象号。 */
  objectNum?: number;
  /** 数组为 Catalog 内嵌数组。 */
  inline?: true;
  /** 数组原始条目数。 */
  entryCount: number;
  /** 未挂 Catalog /Threads 的 /Type/Thread 对象数。 */
  unattachedCount: number;
  /** 坏/截断条目总数（第 318 批，无坏条目缺省；
   *  未挂载线索不在数组内，不计入）。 */
  badEntryCount?: number;
  /** 坏/截断条目逐条定位（上限 100 个，截断明示）。 */
  badEntries?: PdfRootBadEntry[];
}

/** Catalog /PageLabels 数字树根（第 316 批：只列不应用；
 *  nodeCount 为实际读到的数字树节点数，rangeCount 为
 *  实际列出的区间数，根 /Nums//Kids 原始条数与根
 *  未识别键（只列名不列值）一并列；无 /PageLabels 或
 *  根形状不合缺省，引用缺失与形状不合分别明示）。 */
export interface PdfPageLabelsRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为 Catalog 内嵌字典。 */
  inline?: true;
  /** 根字典原始键数。 */
  keyCount: number;
  /** 根 /Nums 原始条目数（非数组/缺失缺省）。 */
  numsCount?: number;
  /** 根 /Kids 原始条目数（非数组/缺失缺省）。 */
  kidsCount?: number;
  /** 实际读到的数字树节点数（无页树未读时缺省）。 */
  nodeCount?: number;
  /** 实际列出的页码标签区间数。 */
  rangeCount: number;
  /** 根未识别键名（上限 100，只列名不列值）。 */
  customKeys?: string[];
}

/** Catalog /PageLabels 数字树节点（第 317 批：先序逐
 *  节点只列不应用；第 316 批只给节点计数，本批列各
 *  节点深度/来源//Limits 原值//Nums//Kids 原始条数/
 *  区间索引与未识别键，缺失/非字典/重复节点留占位
 *  条目定位坏处；清单上限 1000 个明示截断）。 */
export interface PdfPageLabelNode {
  /** 数字树深度（根 0 起）。 */
  depth: number;
  /** 节点字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 节点字典为内嵌字典。 */
  inline?: true;
  /** 节点字典原始键数（不可读占位缺省）。 */
  keyCount?: number;
  /** /Limits 原值（形状合规才列，坏形状明示警告）。 */
  limits?: [number, number];
  /** /Nums 原始条目数（非数组/缺失缺省）。 */
  numsCount?: number;
  /** /Kids 原始条目数（非数组/缺失缺省）。 */
  kidsCount?: number;
  /** /Nums 中合规区间索引总数。 */
  rangeIndexCount?: number;
  /** /Nums 中合规区间索引（上限 100 个）。 */
  rangeIndices?: number[];
  /** 节点未识别键名（上限 100，只列名不列值）。 */
  customKeys?: string[];
  /** /Nums 坏/截断/重复淘汰条目总数（第 318 批，
   *  重复淘汰第 319 批并入，无坏条目缺省）。 */
  badEntryCount?: number;
  /** /Nums 坏/截断/重复淘汰条目逐条定位（上限
   *  100 个，截断明示；重复淘汰带胜者定位）。 */
  badEntries?: PdfRootBadEntry[];
  /** 节点不存在/不是字典/超深，未读占位。 */
  unreadable?: true;
  /** 节点重复出现（成环或共享），只读一次占位。 */
  duplicate?: true;
}

/** 坏条目清单上限（第 318 批，三根共用）。 */
const PDF_ROOT_BAD_ENTRY_MAX = 100;

/** 坏条目收集器（第 318 批）：总数全计、清单上限
 *  100 个，超限明示一次；只列位置/形态/原因不列值。 */
function badEntryCollector(label: string, warnings: string[]): {
  add: (index: number, raw: PdfValue | undefined,
    reason: PdfRootBadEntry["reason"], rangeIndex?: number,
    kept?: {
      index: number;
      raw: PdfValue | undefined;
      nodeRaw: PdfValue | undefined;
    }) => void;
  count: () => number;
  entries: PdfRootBadEntry[];
} {
  const entries: PdfRootBadEntry[] = [];
  let total = 0;
  let warned = false;
  return {
    add(index, raw, reason, rangeIndex, kept) {
      total += 1;
      if (entries.length >= PDF_ROOT_BAD_ENTRY_MAX) {
        if (!warned) {
          warned = true;
          warnings.push(
            `${label}坏条目清单超过 ${PDF_ROOT_BAD_ENTRY_MAX} 个，其余未逐条定位`);
        }
        return;
      }
      entries.push({
        index,
        ...(raw?.kind === "ref" ? { objectNum: raw.num } : {}),
        ...(raw?.kind === "dict" ? { inline: true as const } : {}),
        valueKind: raw?.kind ?? "missing",
        reason,
        ...(rangeIndex !== undefined ? { rangeIndex } : {}),
        // 第 319 批：重复淘汰带胜者定位（位置/字典/
        // 所在节点，只列定位不列值）。
        ...(kept ? {
          keptIndex: kept.index,
          ...(kept.raw?.kind === "ref"
            ? { keptObjectNum: kept.raw.num } : {}),
          ...(kept.raw?.kind === "dict"
            ? { keptInline: true as const } : {}),
          ...(kept.nodeRaw?.kind === "ref"
            ? { keptNodeObjectNum: kept.nodeRaw.num } : {}),
          ...(kept.nodeRaw?.kind === "dict"
            ? { keptNodeInline: true as const } : {}),
        } : {}),
      });
    },
    count: () => total,
    entries,
  };
}

/** Catalog /DPartRoot 文档部件一项（第 275 批：只列
 *  不应用，/DPM 元数据有界列，页引用按页树换算）。 */
export interface PdfDocumentPart {
  /** 部件树深度（根部件 0 起）。 */
  depth: number;
  /** 部件字典为间接引用时的对象号。 */
  objectNum?: number;
  /** /Type 名字原样（应为 DPart，未知明示）。 */
  type?: string;
  /** /Start 起始页（1 起，页引用按页树换算）。 */
  startPage?: number;
  /** /End 结束页（1 起）。 */
  endPage?: number;
  /** /DParts 中直接挂的页数（页引用不展开为部件）。 */
  pageChildren?: number;
  /** /DPM 元数据有界字符串化（上限 100 键）。 */
  metadata?: Record<string, string>;
  /** 未识别键名清单（上限 100，只列名不列值）。 */
  customKeys?: string[];
}

/** Catalog /DPartRoot 文档部件层级（第 275 批）。 */
export interface PdfDocumentPartRoot {
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** /Type 名字原样（应为 DPartRoot，未知明示）。 */
  type?: string;
  /** /RecordLevel 记录层级数（非负整数）。 */
  recordLevel?: number;
  /** /NodeNameList 各层级名（上限 100）。 */
  nodeNames?: string[];
  /** 部件清单（深度优先，上限 1000 个）。 */
  parts: PdfDocumentPart[];
  /** 未识别键名清单（上限 100，只列名不列值）。 */
  customKeys?: string[];
}

export interface PdfViewerPreferences {
  /** 偏好字典为间接引用时的对象号（第 306 批）。 */
  objectNum?: number;
  /** 偏好字典为 Catalog 内嵌字典（第 306 批）。 */
  inline?: boolean;
  hideToolbar?: boolean;
  hideMenubar?: boolean;
  hideWindowUI?: boolean;
  fitWindow?: boolean;
  centerWindow?: boolean;
  displayDocTitle?: boolean;
  /** /NonFullScreenPageMode 名字原样（未知值明示警告）。 */
  nonFullScreenPageMode?: string;
  /** /Direction 名字原样（L2R/R2L，未知值明示警告）。 */
  direction?: string;
  viewArea?: string;
  viewClip?: string;
  printArea?: string;
  printClip?: string;
  printScaling?: string;
  duplex?: string;
  pickTrayByPdfSize?: boolean;
  /** /PrintPageRange 页号对（0 起，偶数个非负整数）。 */
  printPageRange?: number[];
  numCopies?: number;
  /** 未知键有界字符串化（上限 100；仅标量/数组形态，
   *  字典/引用形态只进 customKeys 只列名）。 */
  custom?: Record<string, string>;
  /** 未识别键名清单（第 306 批：含字典/引用形态，
   *  只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** Catalog /OutputIntents 一项（第 246 批：只列不应用色彩管理；
 *  /DestOutputProfile ICC 流只报对象号/字节数/分量，不导出。
 *  第 305 批扩条目对象号/内嵌、/Type、ICC 编码字节/过滤器/
 *  解码参数有无、/DestOutputProfileRef 与未识别键只列名）。 */
export interface PdfOutputIntent {
  objectNum?: number;
  inline?: boolean;
  /** /Type 名字原样（不是 OutputIntent 原样列并警告）。 */
  type?: string;
  /** /S 子类型名字原样（如 GTS_PDFX/GTS_PDFA1，缺失缺省）。 */
  subtype?: string;
  outputConditionIdentifier?: string;
  outputCondition?: string;
  registryName?: string;
  info?: string;
  /** /DestOutputProfile 流对象号（直写流缺省）。 */
  profileObjectNum?: number;
  /** ICC 流解压后字节数（只计数不导出）。 */
  profileBytes?: number;
  /** ICC 流字典 /N 色彩分量数。 */
  profileComponents?: number;
  /** ICC 流字典 /Alternate 备用色彩空间名字。 */
  profileAlternate?: string;
  /** ICC 流字典 /Length 编码字节数（第 305 批）。 */
  profileEncodedBytes?: number;
  /** ICC 流字典 /Filter 名清单（第 305 批，只列不解码）。 */
  profileFilters?: string[];
  /** ICC 流字典是否带 /DecodeParms（第 305 批，只标有无）。 */
  profileHasDecodeParms?: boolean;
  /** ICC 流字典未识别键（第 305 批，只列名不列值，上限 100）。 */
  profileCustomKeys?: string[];
  /** /DestOutputProfileRef 对象号（第 305 批，只列不解析）。 */
  profileRefObjectNum?: number;
  /** /DestOutputProfileRef 为内嵌字典（第 305 批，只列不解析）。 */
  profileRefInline?: boolean;
  /** 条目字典未识别键（第 305 批，只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** 文章线索 bead 一项（第 287 批，只列不跟随阅读）：
 *  对象号（内嵌字典标 inline）、/Type、/T 线索对象号、
 *  /N 与 /V 前后 bead 对象号、/P 页（页树换算，页对象号
 *  原样保留）、/R 矩形，未识别键只列名不列值。 */
export interface PdfArticleBead {
  objectNum?: number;
  inline?: boolean;
  /** /Type 名字原样（不是 Bead 原样列并警告）。 */
  type?: string;
  threadObjectNum?: number;
  nextObjectNum?: number;
  prevObjectNum?: number;
  page?: number;
  pageObjectNum?: number;
  rect?: [number, number, number, number];
  customKeys?: string[];
}

/** Catalog /Threads 文章线索（第 246 批：只列不跟随阅读；
 *  bead 沿 /N 链走，页按页树顺序换算。第 287 批扩线索
 *  对象号/内嵌/Type、信息字典与线索未识别键（只列名）、
 *  beads 逐条清单）。 */
export interface PdfArticleThread {
  objectNum?: number;
  inline?: boolean;
  /** /Type 名字原样（不是 Thread 原样列并警告）。 */
  type?: string;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creationDate?: string;
  modificationDate?: string;
  /** /I 信息字典未识别键（只列名不列值，上限 100）。 */
  infoCustomKeys?: string[];
  /** 线索字典未识别键（只列名不列值，上限 100）。 */
  customKeys?: string[];
  /** bead 数（/F 起沿 /N，成环/上限明示截断）。 */
  beadCount: number;
  /** bead 逐条清单（第 287 批，与 beadCount 同口径）。 */
  beads: PdfArticleBead[];
  /** bead 所在页（1 起，按线索顺序去重；页不在页树明示跳过）。 */
  pages: number[];
  /** 未挂 Catalog /Threads 的 /Type/Thread 对象。 */
  unattached?: boolean;
}

/** Catalog /Collection /Schema 一字段（第 247 批；
 *  第 309 批带字段字典对象号/内嵌与未识别键）。 */
export interface PdfCollectionField {
  /** Schema 字典键（字段名）。 */
  name: string;
  /** 字段字典对象号（间接引用时）。 */
  objectNum?: number;
  /** 字段字典内嵌在 /Schema 里（间接引用时缺省）。 */
  inline?: boolean;
  /** /Type 名字原样（S/D/N/F/Desc/ModDate/CreationDate/Size）。 */
  type?: string;
  /** /N 显示名。 */
  displayName?: string;
  /** /O 列顺序。 */
  order?: number;
  /** /V 是否可见（缺失缺省，规范缺省 true 不冒充明示）。 */
  visible?: boolean;
  /** 未识别键名（只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** Catalog /Collection 作品集（第 247 批：只列不打开条目；
 *  条目文件本身走 attachments 清单，/CI 字段值第 248 批
 *  并入附件条目 collectionItem；第 309 批带根与
 *  Schema/Sort/Navigator/Colors/Split 子字典对象号/内嵌、
 *  /Type、Schema 原始字段数与各层未识别键，只列名不列值，
 *  上限 100，嵌套流排除正文抽取）。 */
export interface PdfCollection {
  /** 根字典对象号（间接引用时）。 */
  objectNum?: number;
  /** 根字典内嵌在 Catalog 里（间接引用时缺省）。 */
  inline?: boolean;
  /** /Type 名字原样（应为 Collection，未知原样列并警告）。 */
  type?: string;
  /** /Schema 字典对象号（间接引用时）。 */
  schemaObjectNum?: number;
  /** /Schema 内嵌在根字典里（间接引用时缺省）。 */
  schemaInline?: boolean;
  /** /Schema 原始字段数（形状不合/引用缺失时缺省不猜）。 */
  schemaFieldCount?: number;
  schema: PdfCollectionField[];
  /** /D 初始打开的条目名。 */
  initialDocument?: string;
  /** /View 名字原样（D/T/H，未知值明示警告）。 */
  view?: string;
  /** /Sort /S 排序字段名清单。 */
  sortFields?: string[];
  /** /Sort /A 升序标记（与 sortFields 对应，单值一项）。 */
  sortAscending?: boolean[];
  /** /Navigator /Layout 名字原样。 */
  navigatorLayout?: string;
  /** /Colors 已知键的 RGB 三元组（0–1）。 */
  colors?: Record<string, number[]>;
  /** /Split /Direction 名字原样（H/V）。 */
  splitDirection?: string;
  /** /Split /Position 分隔位置（百分比）。 */
  splitPosition?: number;
  /** /Sort 字典对象号（间接引用时）。 */
  sortObjectNum?: number;
  /** /Sort 内嵌在根字典里（间接引用时缺省）。 */
  sortInline?: boolean;
  /** /Sort 未识别键名（只列名不列值，上限 100）。 */
  sortCustomKeys?: string[];
  /** /Navigator 字典对象号（间接引用时）。 */
  navigatorObjectNum?: number;
  /** /Navigator 内嵌在根字典里（间接引用时缺省）。 */
  navigatorInline?: boolean;
  /** /Navigator 未识别键名（只列名不列值，上限 100）。 */
  navigatorCustomKeys?: string[];
  /** /Colors 字典对象号（间接引用时）。 */
  colorsObjectNum?: number;
  /** /Colors 内嵌在根字典里（间接引用时缺省）。 */
  colorsInline?: boolean;
  /** /Colors 未识别键名（只列名不列值，上限 100）。 */
  colorsCustomKeys?: string[];
  /** /Split 字典对象号（间接引用时）。 */
  splitObjectNum?: number;
  /** /Split 内嵌在根字典里（间接引用时缺省）。 */
  splitInline?: boolean;
  /** /Split 未识别键名（只列名不列值，上限 100）。 */
  splitCustomKeys?: string[];
  /** 根字典未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** Catalog /DSS /VRI 一条（第 247 批：键为签名哈希十六进制；
 *  证书/OCSP/CRL 只计数，时间戳流只报字节数，不导出。
 *  第 310 批带条目对象号/内嵌、各数组原始条数与实际计数
 *  对照、/TS 对象号与未识别键，只列名不列值）。 */
export interface PdfDssVriEntry {
  key: string;
  /** 条目字典对象号（内嵌字典标 inline）。 */
  objectNum?: number;
  inline?: boolean;
  certificates: number;
  ocsps: number;
  crls: number;
  /** /Cert 数组原始条数（与 certificates 对照，坏条目差额
   *  可见；数组形状不合/缺失缺省）。 */
  certificateEntryCount?: number;
  /** /OCSP 数组原始条数（口径同上）。 */
  ocspEntryCount?: number;
  /** /CRL 数组原始条数（口径同上）。 */
  crlEntryCount?: number;
  /** /TU 更新日期（规范化）。 */
  updated?: string;
  /** /TS 时间戳流对象号。 */
  timestampObjectNum?: number;
  /** /TS 时间戳流字节数（只计数不导出）。 */
  timestampBytes?: number;
  /** 条目未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
}

/** Catalog /DSS 文档安全存储（第 247 批：长效签名验证材料
 *  只计数/计字节，绝不导出证书内容、不做密码学验证。
 *  第 310 批带根对象号/内嵌、/Type、各数组与 /VRI 对象号/
 *  内嵌和原始条数、根未识别键，只列名不列值）。 */
export interface PdfDocumentSecurityStore {
  /** 根字典对象号（内嵌字典标 inline）。 */
  objectNum?: number;
  inline?: boolean;
  /** /Type 名字原样（不是 DSS 明示警告仍列）。 */
  type?: string;
  certificates: number;
  certificateBytes: number;
  ocsps: number;
  ocspBytes: number;
  crls: number;
  crlBytes: number;
  /** /Certs 数组对象号（内嵌数组标 certsInline）。 */
  certsObjectNum?: number;
  certsInline?: boolean;
  /** /Certs 数组原始条数（与 certificates 对照）。 */
  certificateEntryCount?: number;
  /** /OCSPs 数组对象号（内嵌数组标 ocspsInline）。 */
  ocspsObjectNum?: number;
  ocspsInline?: boolean;
  /** /OCSPs 数组原始条数（与 ocsps 对照）。 */
  ocspEntryCount?: number;
  /** /CRLs 数组对象号（内嵌数组标 crlsInline）。 */
  crlsObjectNum?: number;
  crlsInline?: boolean;
  /** /CRLs 数组原始条数（与 crls 对照）。 */
  crlEntryCount?: number;
  /** /VRI 字典对象号（内嵌字典标 vriInline）。 */
  vriObjectNum?: number;
  vriInline?: boolean;
  /** /VRI 原始条数（与 vri 实际列出对照）。 */
  vriEntryCount?: number;
  /** 根字典未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
  vri: PdfDssVriEntry[];
}

/** Catalog /Perms 根（第 311 批：只列不验证不应用；
 *  无 /Perms 或根形状不合缺省）。 */
export interface PdfPermissionsRoot {
  /** 根字典对象号（直写字典缺省）。 */
  objectNum?: number;
  /** 根字典直写在 Catalog 里。 */
  inline?: boolean;
  /** 根字典原始键数（与实际列出对照）。 */
  entryCount: number;
}

/** Catalog /Perms 一项（第 249 批：DocMDP/UR/UR3 权限签名
 *  只列不验证不应用；签名值 /Contents 绝不导出，密码学
 *  有效性不验证。变换参数 /TransformParams 的允许操作
 *  名字清单原样列，未知键进 custom。第 311 批扩内嵌
 *  标记、/Reference 原始条数与各层未识别键只列名）。 */
export interface PdfDocumentPermission {
  /** /Perms 键原样（DocMDP/UR/UR3，未知键明示警告仍列）。 */
  kind: string;
  /** 签名字典对象号（直写字典缺省）。 */
  objectNum?: number;
  /** 签名字典直写在 /Perms 里（第 311 批）。 */
  inline?: boolean;
  /** /Reference 数组对象号（直写数组缺省，第 311 批）。 */
  referenceObjectNum?: number;
  /** /Reference 原始条数（第 311 批，与变换方法对照）。 */
  referenceEntryCount?: number;
  /** 签名字典未识别键名（只列名不列值，上限 100）。 */
  customKeys?: string[];
  /** /Reference 条目未识别键名（去重，只列名，上限 100）。 */
  referenceCustomKeys?: string[];
  /** 变换参数未识别键名（去重，只列名，上限 100）。 */
  transformParamsCustomKeys?: string[];
  /** 签名字典 /Filter 名字。 */
  filter?: string;
  /** 签名字典 /SubFilter 名字。 */
  subFilter?: string;
  /** 签名字典 /Name 签署人。 */
  signerName?: string;
  /** /Reference 变换方法名字清单（如 DocMDP/UR3）。 */
  transformMethods?: string[];
  /** 变换参数 /V 版本名字（如 1.2/2.2/3.0）。 */
  transformVersion?: string;
  /** DocMDP 变换参数 /P 允许修改级别（1/2/3，原样列）。 */
  docMdpLevel?: number;
  /** UR/UR3 变换参数允许操作：键→名字清单
   *  （Document/Form/Annots/Signature/EmbeddedFiles 等）。 */
  allowed?: Record<string, string[]>;
  /** 变换参数 /Msg 提示文本。 */
  message?: string;
  /** 变换参数未知键有界字符串化（上限 100）。 */
  custom?: Record<string, string>;
}

/** Catalog /Legal 法律声明（第 249 批：只列不核实；已知键
 *  为非负整数计数，/Attestation 为声明文本，未知键 custom。
 *  第 311 批扩对象号/内嵌、原始键数与未识别键只列名）。 */
export interface PdfLegalAttestations {
  /** 字典对象号（直写字典缺省，第 311 批）。 */
  objectNum?: number;
  /** 字典直写在 Catalog 里（第 311 批）。 */
  inline?: boolean;
  /** 字典原始键数（第 311 批）。 */
  entryCount?: number;
  /** 已知计数键→计数（JavaScriptActions 等）。 */
  counts: Record<string, number>;
  /** /Attestation 声明文本。 */
  attestation?: string;
  /** 未知键有界字符串化（上限 100）。 */
  custom?: Record<string, string>;
  /** 未识别键名（只列名不列值，上限 100，第 311 批）。 */
  customKeys?: string[];
}

/** Catalog /Requirements 根（第 311 批：只列不满足；
 *  无 /Requirements 或根形状不合缺省）。 */
export interface PdfRequirementsRoot {
  /** 根数组对象号（直写数组缺省）。 */
  objectNum?: number;
  /** 根数组原始条数（与实际列出对照，超上限差额可见）。 */
  entryCount: number;
}

/** Catalog /Requirements 一条（第 249 批：阅读器要求只列
 *  不满足不跟随；/A 动作只标有无、绝不执行。第 311 批
 *  扩对象号/内嵌、/RH 原始条数与各层未识别键只列名）。 */
export interface PdfReaderRequirement {
  /** 条目字典对象号（直写字典缺省，第 311 批）。 */
  objectNum?: number;
  /** 条目字典直写在数组里（第 311 批）。 */
  inline?: boolean;
  /** /S 要求类型名字原样（缺失/形状不合缺省明示）。 */
  type?: string;
  /** /V 版本（字符串/名字/数字有界字符串化）。 */
  version?: string;
  /** /RH 处理器 /S 名字清单（无名为空串明示）。 */
  handlers?: string[];
  /** /RH 数组对象号（直写数组缺省，第 311 批）。 */
  handlersObjectNum?: number;
  /** /RH 原始条数（第 311 批，与处理器清单对照）。 */
  handlerEntryCount?: number;
  /** /RH 条目未识别键名（去重，只列名，上限 100）。 */
  handlerCustomKeys?: string[];
  /** 是否带 /A 动作（只标有无不执行）。 */
  hasAction?: boolean;
  /** 未知键有界字符串化（上限 100）。 */
  custom?: Record<string, string>;
  /** 未识别键名（只列名不列值，上限 100，第 311 批）。 */
  customKeys?: string[];
}

/** Catalog /PieceInfo 一项（第 250 批：应用私有数据只列
 *  不导出；/Private 内容绝不列出，只报有无/形态/流字节，
 *  私有流从正文抽取排除）。 */
export interface PdfPieceInfoEntry {
  /** PieceInfo 字典键（应用名原样）。 */
  application: string;
  /** 页级 /PieceInfo 所在页（1 起，第 251 批；Catalog 级缺省）。 */
  page?: number;
  /** piece-info 字典对象号（直写字典缺省）。 */
  objectNum?: number;
  /** piece-info 字典为内嵌字典（第 312 批）。 */
  inline?: boolean;
  /** /LastModified 日期（规范化）。 */
  lastModified?: string;
  /** 是否带 /Private 私有数据（内容不导出）。 */
  hasPrivate?: boolean;
  /** /Private 形态（stream/dict/array/string/name/number/word）。 */
  privateKind?: string;
  /** /Private 为流引用时的对象号。 */
  privateObjectNum?: number;
  /** /Private 流解压后字节数（只计数不导出）。 */
  privateBytes?: number;
  /** piece-info 未知键有界字符串化（上限 100）。 */
  custom?: Record<string, string>;
  /** 未识别键名清单（第 312 批：含字典/引用形态，
   *  只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** /PieceInfo 根字典（第 312 批：Catalog 级与页级同口径，
 *  只列不导出；原始应用数与实际列出对照，超上限差额可见）。 */
export interface PdfPieceInfoRoot {
  /** 页级 /PieceInfo 所在页（1 起；Catalog 级缺省）。 */
  page?: number;
  /** 根字典为间接引用时的对象号。 */
  objectNum?: number;
  /** 根字典为内嵌字典。 */
  inline?: boolean;
  /** 根字典原始应用数。 */
  applicationCount: number;
  /** 实际列出应用数（上限截断时小于原始数）。 */
  listedCount: number;
}

/** Catalog /SpiderInfo /C 一条网页捕获命令（第 250 批：
 *  只列不抓取；/P POST 数据与 /H 请求头可能含凭证，
 *  只报字数、绝不导出原文）。 */
export interface PdfWebCaptureCommand {
  /** 命令字典对象号（直写字典缺省）。 */
  objectNum?: number;
  /** 命令字典为内嵌字典（第 312 批）。 */
  inline?: boolean;
  /** /URL 抓取地址（只列不打开）。 */
  url?: string;
  /** /L 跟随链接层级（非负整数原样列）。 */
  levels?: number;
  /** /F 遍历标志位（非负整数原样列，不解码猜测）。 */
  flags?: number;
  /** /CT POST 数据内容类型。 */
  contentType?: string;
  /** 是否带 /P POST 数据（原文不导出）。 */
  hasPostData?: boolean;
  /** /P POST 数据字符数（只计数）。 */
  postDataChars?: number;
  /** 是否带 /H 额外请求头（原文不导出）。 */
  hasHeaders?: boolean;
  /** /H 请求头字符数（只计数）。 */
  headersChars?: number;
  /** 命令未知键有界字符串化（上限 100）。 */
  custom?: Record<string, string>;
  /** 未识别键名清单（第 312 批：含字典/引用形态，
   *  只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** Catalog /SpiderInfo 网页捕获信息（第 250 批：只列
 *  不抓取不跟随；内容集 IDS/URLS 名字树第 251 批另列）。 */
export interface PdfSpiderInfo {
  /** 根字典为间接引用时的对象号（第 312 批）。 */
  objectNum?: number;
  /** 根字典为内嵌字典（第 312 批）。 */
  inline?: boolean;
  /** /V 网页捕获数据模型版本（数字原样字符串化）。 */
  version?: string;
  /** /C 数组为间接引用时的对象号（第 312 批）。 */
  commandsObjectNum?: number;
  /** /C 为内嵌数组（第 312 批）。 */
  commandsInline?: boolean;
  /** /C 原始命令条数（第 312 批，与实际列出对照，
   *  坏条目/超上限差额可见；/C 形状不合缺省）。 */
  commandCount?: number;
  /** /C 抓取命令清单（上限 1000 条）。 */
  commands: PdfWebCaptureCommand[];
  /** 未知键有界字符串化（上限 100）。 */
  custom?: Record<string, string>;
  /** 未识别键名清单（第 312 批：含字典/引用形态，
   *  只列名不列值，上限 100，嵌套流排除正文）。 */
  customKeys?: string[];
}

/** 网页捕获内容集名字树一条（第 251 批：Catalog /Names
 *  /IDS 与 /URLS，只列不抓取不跟随；值按形态分类列，
 *  不猜生成器语义——页引用换算页号、字符串/名字/数字
 *  项原样列、非页引用列对象号、其余形态只计数）。 */
export interface PdfWebCaptureNameEntry {
  /** 名字树键（IDS 为内容集标识、URLS 为 URL，原样有界）。 */
  key: string;
  /** 值中页引用换算的页号（1 起，按值内顺序）。 */
  pages?: number[];
  /** 值中字符串/名字/数字项（有界字符串化）。 */
  values?: string[];
  /** 值中非页引用对象号。 */
  objectNums?: number[];
  /** 值中其余形态（字典/数组/布尔等）项数，只计数不展开。 */
  otherItems?: number;
  /** 值不是数组/页引用/字符串时的形态（dict/number 等）。 */
  valueKind?: string;
}

/** /Names /AP 命名外观流一条（第 252 批：只列不渲染，
 *  外观流从正文抽取排除，内容不导出）。 */
export interface PdfNamedAppearance {
  key: string;
  objectNum?: number;
  subtype?: string;
  bbox?: number[];
  matrix?: number[];
  /** 外观流解压后字节数（只计数）。 */
  bytes?: number;
  valueKind?: string;
}

/** /Names /Templates 命名页模板一条（第 252 批：只列
 *  不实例化不生成新页；值引用页树内页时换算页号）。 */
export interface PdfNamedTemplate {
  key: string;
  objectNum?: number;
  page?: number;
  type?: string;
  valueKind?: string;
}

/** /Names /Pages 命名页一条（第 277 批：只列不跳转；
 *  值引用页树内页时换算页号，引用页树外对象明示）。 */
export interface PdfNamedPage {
  key: string;
  objectNum?: number;
  page?: number;
  type?: string;
  valueKind?: string;
}

/** Catalog 未识别键一条（第 278 批：厂商自加键只列
 *  键名/值形态/对象号/字典·数组计数，值绝不导出）。 */
export interface PdfCatalogCustomKey {
  key: string;
  valueKind: string;
  objectNum?: number;
  count?: number;
}

/** /Names /Renditions 命名呈现一条（第 252 批：只列
 *  不播放，媒体内容不导出、嵌套流排除正文）。 */
export interface PdfNamedRendition {
  key: string;
  objectNum?: number;
  subtype?: string;
  name?: string;
  hasMediaClip?: boolean;
  valueKind?: string;
}

/** 测量数字格式一条（第 264 批：/Measure 的
 *  /X、/Y、/D、/A、/T 数组元素，只列不换算）。 */
export interface PdfNumberFormat {
  /** /C 换算系数（非零有限数）。 */
  conversionFactor?: number;
  /** /D 分母（正整数）。 */
  denominator?: number;
  /** /F 显示形式名（D/F/R 等，原样列）。 */
  format?: string;
  /** /FD 小数位数（非负整数）。 */
  fractionalDigits?: number;
  /** /RD 舍入分母（正整数）。 */
  roundDenominator?: number;
  /** /U 单位标签。 */
  unitLabel?: string;
  /** /PS 前缀（空串原样列）。 */
  prefix?: string;
  /** /SS 后缀（空串原样列）。 */
  suffix?: string;
  custom?: Record<string, string>;
}

/** 地理坐标系（第 264 批：/Measure /GCS，只列不投影）。 */
export interface PdfGeographicCoordinateSystem {
  /** /Type 类型名（GEOGCS/PROJCS 等，原样列）。 */
  type?: string;
  /** /EPSG 代码（正整数）。 */
  epsg?: number;
  /** /WKT 坐标系文本（有界截断）。 */
  wkt?: string;
  custom?: Record<string, string>;
}

/** 视口测量字典（第 264 批：/VP /Measure，只列
 *  不换算比例、不投影；未知子类型原样列并警告）。 */
export interface PdfMeasure {
  /** /Subtype 子类型（RL/GEO 已知，其余原样列）。 */
  subtype?: string;
  /** /S 比例说明文本（如 1 in = 1 ft）。 */
  scale?: string;
  /** /X 横轴数字格式（上限 100 条）。 */
  xFormats?: PdfNumberFormat[];
  /** /Y 纵轴数字格式（上限 100 条）。 */
  yFormats?: PdfNumberFormat[];
  /** /D 距离数字格式（上限 100 条）。 */
  distanceFormats?: PdfNumberFormat[];
  /** /A 面积数字格式（上限 100 条）。 */
  areaFormats?: PdfNumberFormat[];
  /** /T 角度数字格式（上限 100 条）。 */
  angleFormats?: PdfNumberFormat[];
  /** /GCS 地理坐标系。 */
  geographicCoordinateSystem?: PdfGeographicCoordinateSystem;
  /** /GPTS 地理点列（纬经成对，上限 1000 个数）。 */
  geoPoints?: number[];
  /** /LPTS 局部点列（成对，上限 1000 个数）。 */
  localPoints?: number[];
  /** /Bounds 边界点列（成对，上限 1000 个数）。 */
  bounds?: number[];
  /** /PCSM 投影坐标系矩阵（16 个有限数）。 */
  projectedMatrix?: number[];
  custom?: Record<string, string>;
}

/** 页级 /VP 视口一条（第 252 批只列不应用；
 *  第 264 批 /Measure 细节见 measure）。 */
export interface PdfPageViewport {
  page: number;
  name?: string;
  bbox?: number[];
  measureSubtype?: string;
  hasMeasure?: boolean;
  measure?: PdfMeasure;
  custom?: Record<string, string>;
}

/** 页级 /PresSteps 演示步骤（第 252 批：只列不播放，
 *  /NA、/PA 动作只列类型、绝不执行）。 */
export interface PdfPresentationStep {
  page: number;
  duration?: number;
  nextActionType?: string;
  prevActionType?: string;
  hasNextAction?: boolean;
  hasPrevAction?: boolean;
  custom?: Record<string, string>;
}

/** /Names /AlternatePresentations 命名备选呈现一条
 *  （第 253 批：只列不播放，嵌套流排除正文）。 */
export interface PdfAlternatePresentation {
  key: string;
  objectNum?: number;
  type?: string;
  subtype?: string;
  name?: string;
  hasPresentationSteps?: boolean;
  valueKind?: string;
}

/** 页级 /Trans 过渡效果（第 253 批：只列不播放）。 */
export interface PdfPageTransition {
  style?: string;
  duration?: number;
  dimension?: string;
  motion?: string;
  direction?: number | string;
  scale?: number;
  custom?: Record<string, string>;
}

/** 页级显示设置一条（第 253 批：/Tabs 跳转顺序、
 *  /Dur 显示时长、/Trans 过渡；只列不应用不播放，
 *  仅含三键之一的页才列）。 */
export interface PdfPageDisplay {
  page: number;
  tabs?: string;
  duration?: number;
  transition?: PdfPageTransition;
}

/** 页级 /Group 透明度组（第 254 批：只列不渲染）。 */
export interface PdfPageGroup {
  subtype?: string;
  colorSpace?: string;
  isolated?: boolean;
  knockout?: boolean;
  custom?: Record<string, string>;
}

/** 页级 /SeparationInfo 分色信息（第 254 批：只列不分色）。 */
export interface PdfPageSeparation {
  /** /Pages 分色页引用按页树换算的页号（不在页树不猜）。 */
  pages?: number[];
  deviceColorant?: string;
  custom?: Record<string, string>;
}

/** 页级 /BoxColorInfo 单个框的框线信息（第 279 批：
 *  /C RGB 颜色、/W 线宽、/S 样式、/D 虚线；只列不绘制）。 */
export interface PdfPageBoxColor {
  /** 框名（CropBox/BleedBox/TrimBox/ArtBox）。 */
  box: string;
  /** /C 三个 0..1 RGB 分量。 */
  color?: number[];
  /** /W 线宽（点，非负数）。 */
  width?: number;
  /** /S 样式名（S 实线/D 虚线，未知原样列）。 */
  style?: string;
  /** /D 虚线段长数组（非负数，上限 100 个）。 */
  dash?: number[];
  custom?: Record<string, string>;
}

/** 页级未识别键一条（第 280 批：厂商自加页键只列
 *  键名/值形态/对象号/字典·数组计数，值绝不导出，
 *  嵌套流排除正文抽取）。 */
export interface PdfPageCustomKey {
  key: string;
  valueKind: string;
  objectNum?: number;
  count?: number;
}

/** 页级其余页键一条（第 254 批：/Group、/SeparationInfo、
 *  /TemplateInstantiated、/ID、/PZ、/LastModified、
 *  /Metadata、/B、/AF、/OutputIntents；第 279 批加
 *  /BoxColorInfo；第 280 批加 /StructParents 与未识别
 *  页键；只列不应用，
 *  仅含其中一键的页才列，页元数据流排除正文不导出）。 */
export interface PdfPageExtra {
  page: number;
  /** /StructParents 结构父键（第 280 批，非负整数才列，
   *  与 ParentTree 对照，只列不应用）。 */
  structParents?: number;
  /** 未识别页键（第 280 批，只列名不列值，上限 100）。 */
  customKeys?: PdfPageCustomKey[];
  /** /BoxColorInfo 各框框线（第 279 批；无缺省）。 */
  boxColorInfo?: PdfPageBoxColor[];
  /** /BoxColorInfo 未识别顶层键（第 279 批，未知键进 custom）。 */
  boxColorInfoCustom?: Record<string, string>;
  group?: PdfPageGroup;
  separationInfo?: PdfPageSeparation;
  templateInstantiated?: string;
  id?: string;
  preferredZoom?: number;
  lastModified?: string;
  metadataObjectNum?: number;
  metadataBytes?: number;
  beadCount?: number;
  associatedFileCount?: number;
  outputIntentCount?: number;
}

/** 页树中间节点一条（第 281 批：Catalog /Pages 起
 *  /Type/Pages 节点先序逐条，只列不应用；declaredCount
 *  为 /Count 声明页数、leafCount 为实际叶子页数，两者
 *  不一致明示警告不改写；firstPage/lastPage 为该子树
 *  首末叶子页序（1 起）；inherited 为节点上带的可继承
 *  键名（Resources/MediaBox/CropBox/Rotate）；customKeys
 *  为未识别节点键（只列名不列值，嵌套流排除正文）。 */
export interface PdfPageTreeNode {
  /** 节点对象号（内嵌字典缺省）。 */
  objectNum?: number;
  /** 深度（根节点 0 起）。 */
  depth: number;
  /** /Count 声明页数（非负整数才列，形状不合明示缺省）。 */
  declaredCount?: number;
  /** /Kids 直接子项数。 */
  kidCount: number;
  /** 子树实际叶子页数。 */
  leafCount: number;
  /** 子树首个叶子页序（1 起，无叶子/页序不明缺省）。 */
  firstPage?: number;
  /** 子树末个叶子页序（1 起）。 */
  lastPage?: number;
  /** 节点上带的可继承键名清单。 */
  inherited?: string[];
  /** 未识别节点键（只列名不列值，上限 100）。 */
  customKeys?: PdfPageCustomKey[];
}

/** 页内容流一条（第 282 批：只列不解码；encodedBytes
 *  为流字典 /Length 编码字节数，filters 为 /Filter 名
 *  清单，hasDecodeParms 标 /DecodeParms 或 /DP 有无，
 *  sharedPages 为引用同一流对象的全部页序（多于一页
 *  才列）；对象缺失/无流只列对象号明示不猜）。 */
export interface PdfPageContentStream {
  /** 流对象号（非引用条目缺省）。 */
  objectNum?: number;
  /** /Length 编码字节数（非负整数才列）。 */
  encodedBytes?: number;
  /** /Filter 过滤器名清单（无过滤器缺省）。 */
  filters?: string[];
  /** 含 /DecodeParms 或 /DP 解码参数。 */
  hasDecodeParms?: boolean;
  /** 引用同一流对象的全部页序（1 起，多页共享才列）。 */
  sharedPages?: number[];
}

/** 每页 /Contents 内容流清单（第 282 批，按页序逐页
 *  列，无 /Contents 或空数组为空清单表示空白页；
 *  totalEncodedBytes 仅当每条流编码字节都认得出且
 *  未截断时列，只列不解码不改抽取口径）。 */
export interface PdfPageContents {
  /** 页序（1 起）。 */
  page: number;
  /** 内容流逐条（单引用一条、数组按序，上限 100 条）。 */
  streams: PdfPageContentStream[];
  /** 编码字节合计（全部认得出才列）。 */
  totalEncodedBytes?: number;
}

/** 页资源字典一类（第 283 批：Font/XObject/ExtGState/
 *  ColorSpace/Pattern/Shading/Properties，names 为资源名
 *  清单上限 100 个，total 为该类资源总数）。 */
export interface PdfPageResourceCategory {
  /** 类别名（资源字典键）。 */
  category: string;
  /** 资源名清单（字典序原样，上限 100 个）。 */
  names: string[];
  /** 该类资源总数（截断时大于 names 长度）。 */
  total: number;
}

/** 每页 /Resources 资源字典清单（第 283 批，按页序逐页
 *  列；source 标本页自带/祖先继承/无，objectNum 为资源
 *  字典引用对象号、sourceObjectNum 为提供该字典的页或
 *  祖先节点对象号，sharedPages 为引用同一资源字典对象
 *  的全部页序（多于一页才列）；procSet 为 /ProcSet 名
 *  清单，customKeys 为未识别顶层键（只列名不列值）；
 *  只列不应用不渲染）。 */
export interface PdfPageResources {
  /** 页序（1 起）。 */
  page: number;
  /** 资源来源：own 本页/inherited 祖先/none 无。 */
  source: "own" | "inherited" | "none";
  /** 资源字典对象号（内嵌字典/无缺省）。 */
  objectNum?: number;
  /** 提供资源字典的页/祖先节点对象号（无缺省）。 */
  sourceObjectNum?: number;
  /** 引用同一资源字典对象的全部页序（多页共享才列）。 */
  sharedPages?: number[];
  /** /ProcSet 过程集名清单（上限 100 个）。 */
  procSet?: string[];
  /** 已知类别逐类资源名（仅列字典中出现的类别）。 */
  categories: PdfPageResourceCategory[];
  /** 未识别顶层键（只列名不列值，上限 100）。 */
  customKeys?: PdfPageCustomKey[];
}

/** 页 /Annots 数组一条批注引用（第 284 批：只列不应用；
 *  objectNum 为批注对象号（内嵌字典缺省并标 inline），
 *  subtype 为 /Subtype 名（认不出缺省不猜），duplicate
 *  标同一对象在本页数组重复出现，sharedPages 为引用
 *  同一对象的全部页序（多于一页才列））。 */
export interface PdfPageAnnotationRef {
  objectNum?: number;
  subtype?: string;
  inline?: boolean;
  duplicate?: boolean;
  sharedPages?: number[];
}

/** 每页 /Annots 数组清单（第 284 批，按页序逐页列；
 *  arrayObjectNum 为间接数组对象号（内嵌数组/无缺省），
 *  sharedArrayPages 为引用同一数组对象的全部页序（多于
 *  一页才列），total 为数组条目总数（annotations 上限
 *  100 条截断明示）；无 /Annots 或空数组 total 为 0，
 *  只列不应用不渲染，批注细节见 annotations）。 */
export interface PdfPageAnnots {
  page: number;
  arrayObjectNum?: number;
  sharedArrayPages?: number[];
  total: number;
  annotations: PdfPageAnnotationRef[];
}

/** 每页 /Thumb 缩略图清单（第 285 批，仅列带 /Thumb 的
 *  页；objectNum 为缩略图流对象号（内嵌字典标 inline），
 *  sharedPages 为引用同一对象的全部页序（多于一页才
 *  列），width/height/bitsPerComponent/colorSpace/filters/
 *  encodedBytes 与图片清单同口径，subtype 非 Image 原样
 *  列并警告；只列不解码不导出，细节亦见 images 的
 *  thumbnail 条目）。 */
export interface PdfPageThumb {
  page: number;
  objectNum?: number;
  inline?: boolean;
  sharedPages?: number[];
  subtype?: string;
  width?: number;
  height?: number;
  bitsPerComponent?: number;
  colorSpace?: string;
  filters?: string[];
  encodedBytes?: number;
  imageMask?: boolean;
}

/** 页 /Properties 一条标记内容属性表（第 293 批：只列
 *  不应用；name 为资源名，objectNum 为属性字典对象号
 *  （内嵌字典标 inline），sharedPages 为同一对象被
 *  多页 /Properties 引用的全部页序（多于一页才列）；
 *  type/subtype 为 /Type、/Subtype 名原样，ocObjectNum/
 *  ocType 为 /OC 指向的图层对象与类型，layerName 为
 *  OCG /Name，ocgCount 为 OCMD /OCGs 条目数，alt/
 *  actualText/expansion/lang 为 Span 等属性文本（有界
 *  截断），bbox/attached/mcid 为 Artifact 框/附着边/
 *  标记内容标识，customKeys 为未识别键（只列名不列
 *  值，上限 100））。 */
export interface PdfPageProperty {
  name: string;
  objectNum?: number;
  inline?: boolean;
  sharedPages?: number[];
  type?: string;
  subtype?: string;
  ocObjectNum?: number;
  ocType?: string;
  layerName?: string;
  ocgCount?: number;
  alt?: string;
  actualText?: string;
  expansion?: string;
  lang?: string;
  bbox?: number[];
  attached?: string[];
  mcid?: number;
  customKeys?: string[];
}

/** 每页 /Resources /Properties 属性表清单（第 293 批，
 *  仅列带 /Properties 的页；source 标资源字典本页自带/
 *  祖先继承，sourceObjectNum 为提供资源字典的页或祖先
 *  节点对象号，propertiesObjectNum 为 /Properties 字典
 *  引用对象号，total 为属性表总数（properties 上限
 *  100 条截断明示）；只列不应用，图层细节见 layers）。 */
export interface PdfPageProperties {
  page: number;
  source: "own" | "inherited";
  sourceObjectNum: number;
  propertiesObjectNum?: number;
  total: number;
  properties: PdfPageProperty[];
}

/** Form/图案/批注外观/AcroForm 默认资源一处
 *  /Resources /Properties 属性表（第 294 批，仅列带
 *  /Properties 的容器，只列不应用；container 标容器
 *  种类，page 为所在页（孤儿/未挂页批注外观/AcroForm
 *  缺省不猜），name 为容器在父 Resources 里的资源名
 *  （外观流/AcroForm 默认资源缺省），objectNum 为容器
 *  对象号（内嵌字典标 inline），annotation/acroForm
 *  标来源，appearance/appearanceState 为外观种类与
 *  状态名，propertiesObjectNum 为 /Properties 字典
 *  引用对象号，total 为属性表总数（properties 上限
 *  100 条截断明示，条目口径同 PdfPageProperty 但不带
 *  sharedPages）；图层成员关系见 layerMemberships）。 */
export interface PdfContainerProperties {
  container: "form" | "pattern" | "annotation-appearance"
    | "acroForm";
  page?: number;
  name?: string;
  objectNum?: number;
  inline?: boolean;
  annotation?: boolean;
  acroForm?: boolean;
  appearance?: string;
  appearanceState?: string;
  propertiesObjectNum?: number;
  total: number;
  properties: PdfPageProperty[];
}

/** 线性化字典（第 255 批：文件头后首个对象，只列不按
 *  线性化顺序读取；/L 与实际长度不一致明示警告）。 */
export interface PdfLinearization {
  /** /Linearized 版本号（如 1.0）。 */
  version: number;
  /** /L 声明的文件总长字节。 */
  declaredLength?: number;
  /** /H 提示表偏移/长度（2 或 4 个非负整数）。 */
  hintOffsets?: number[];
  /** /O 第一页对象号。 */
  firstPageObject?: number;
  /** /E 第一页结束偏移。 */
  firstPageEnd?: number;
  /** /N 页数。 */
  pageCount?: number;
  /** /T 主 xref 表偏移。 */
  mainXrefOffset?: number;
}

/** 重复定义的对象号（第 320 批：同一对象号在文件里
 *  出现多次，增量更新旧版或重复写入，只列不修复）。 */
export interface PdfDuplicateObject {
  /** 对象号。 */
  num: number;
  /** 文件里 `N G obj` 出现次数。 */
  occurrences: number;
  /** 各次出现的代号（文件顺序，上限 100 个）。 */
  generations: number[];
  /** 选中对象的代号（压缩对象为 0）。 */
  selectedGeneration?: number;
  /** 选中对象来自压缩对象流时其 ObjStm 对象号。 */
  selectedCompressedFrom?: number;
}

/** 流数据内 `N G obj` 字样（第 326 批：落在已接受对象
 *  流数据区间内的同字样属流内容、不是对象出现，不计入
 *  出现/重复/选中，逐条定位到所在流对象，只列不修复）。 */
export interface PdfStreamEmbeddedOccurrence {
  /** 字样里的对象号。 */
  num: number;
  /** 字样里的代号。 */
  gen: number;
  /** 所在流的对象号。 */
  ownerNum: number;
}

/** 词法区域内 `N G obj` 字样（第 327 批：落在字面
 *  字符串/注释/十六进制字符串/名称/裸词内的同字样
 *  属词法内容、不是对象出现，不计入出现/重复/选中，
 *  逐条定位到所在区域与所属对象，只列不修复）。 */
export interface PdfLexicalEmbeddedOccurrence {
  /** 字样里的对象号。 */
  num: number;
  /** 字样里的代号。 */
  gen: number;
  /** 所在词法区域。 */
  kind: "literal-string" | "comment" | "hex-string"
    | "name" | "word";
  /** 区域始于某对象字典内时其对象号（trailer 字符串/
   *  对象外注释等无所属对象时缺省）。 */
  ownerNum?: number;
}

/** 字典/数组内裸 `N G obj` 字样（第 328 批：落在
 *  `<< >>`/`[ ]` 容器内的同字样不是对象出现——obj
 *  关键字只在顶层合法——不计入出现/重复/选中，逐条
 *  定位到最内层容器与所属对象，只列不修复）。 */
export interface PdfContainerEmbeddedOccurrence {
  /** 字样里的对象号。 */
  num: number;
  /** 字样里的代号。 */
  gen: number;
  /** 最内层容器。 */
  kind: "dictionary" | "array";
  /** 容器嵌套深度（最外层为 1）。 */
  depth: number;
  /** 最内层容器始于某对象内时其对象号（trailer
   *  字典等无所属对象时缺省）。 */
  ownerNum?: number;
}

/** 对象清单（第 320 批：选中对象/文件出现/被取代旧版/
 *  流对象/压缩对象/代号/重复定义//Type 分布与 trailer
 *  /Size 对照，只列不修复；出现次数按文件里 `N G obj`
 *  扫描计数，第 326 批起落在流数据区间内的同字样
 *  不计入、另列 streamEmbedded，第 327 批起落在
 *  字符串/注释等词法区域内的同字样不计入、另列
 *  lexicalEmbedded，第 328 批起落在字典/数组容器内
 *  的裸同字样不计入、另列 containerEmbedded）。 */
export interface PdfObjectInventory {
  /** 选中口径：xref 条目定位或回退全文件扫描。 */
  source: "xref" | "scan";
  /** 选中对象数（实际参与解析的对象）。 */
  selectedObjects: number;
  /** 文件里 `N G obj` 出现总次数（流数据内同字样不计，
   *  见 streamEmbeddedOccurrences）。 */
  occurrences: number;
  /** 流数据内 `N G obj` 字样数（属流内容，未计入
   *  occurrences/重复定义/选中）。 */
  streamEmbeddedOccurrences: number;
  /** 流数据内字样清单（上限 100 个，文件顺序）。 */
  streamEmbedded: PdfStreamEmbeddedOccurrence[];
  /** 字符串/注释等词法区域内 `N G obj` 字样数（属
   *  词法内容，未计入 occurrences/重复定义/选中）。 */
  lexicalEmbeddedOccurrences: number;
  /** 词法区域内字样清单（上限 100 个，文件顺序）。 */
  lexicalEmbedded: PdfLexicalEmbeddedOccurrence[];
  /** 字典/数组容器内裸 `N G obj` 字样数（未计入
   *  occurrences/重复定义/选中）。 */
  containerEmbeddedOccurrences: number;
  /** 容器内字样清单（上限 100 个，文件顺序）。 */
  containerEmbedded: PdfContainerEmbeddedOccurrence[];
  /** 未被选中的出现数（增量更新旧版/xref 未登记等）。 */
  supersededOccurrences: number;
  /** 选中对象里带可读流数据的数。 */
  streamObjects: number;
  /** 选中对象里来自压缩对象流的数。 */
  selectedCompressedObjects: number;
  /** 选中对象里 /Type/ObjStm 数。 */
  objectStreamObjects: number;
  /** 选中对象里 /Type/XRef 数。 */
  xrefStreamObjects: number;
  /** 选中对象最高对象号（无对象缺省）。 */
  highestObjectNum?: number;
  /** 选中对象最高代号（无对象缺省）。 */
  maxGeneration?: number;
  /** 代号非 0 的选中对象（上限 100 个，对象号序）。 */
  nonzeroGeneration: Array<{ num: number; gen: number }>;
  /** 代号非 0 的选中对象总数。 */
  nonzeroGenerationCount: number;
  /** 重复定义的对象号清单（上限 100 个，对象号序）。 */
  duplicateObjects: PdfDuplicateObject[];
  /** 重复定义的对象号总数。 */
  duplicateObjectCount: number;
  /** 1..最高对象号之间未选中的对象号数（free/缺失）。 */
  missingObjectNums: number;
  /** trailer /Size 已知时，1..Size-1 未选中的对象号数。 */
  missingWithinTrailerSize?: number;
  /** 选中对象字典首个 /Type 分布（上限 100 类，
   *  计数降序、同数名字序；无 /Type 不计）。 */
  typeCounts: Array<{ type: string; count: number }>;
  /** 有 /Type 的选中对象数。 */
  typedObjects: number;
}

/** xref 对不上条目逐条定位（第 322 批：归属到最终
 *  采用条目的来源段——新段覆盖旧段同号时只算新段，
 *  旧段被覆盖条目不重复计；整体/分组平移修复后
 *  对上的不算对不上。只列不修复）。 */
export interface PdfXrefMismatchEntry {
  /** 对象号。 */
  num: number;
  /** 条目类型：1 在用（偏移定位）/ 2 压缩（ObjStm 内）。 */
  type: 1 | 2;
  /** 条目 field2 原样（type1 为声明偏移、type2 为
   *  ObjStm 对象号；平移修复时为声明值不加平移量）。 */
  field2: number;
  /** 条目 field3 原样（type1 为代号、type2 为
   *  ObjStm 内序号）。 */
  field3: number;
  /** 对不上原因：声明偏移处无对象 / 偏移处对象号
   *  或代号对不上 / ObjStm 本体不可用（未选中或
   *  展开失败）/ ObjStm 内序号处对象对不上。 */
  reason: "offset-no-object" | "offset-object-mismatch"
    | "objstm-unavailable" | "objstm-index-mismatch";
  /** offset-object-mismatch 时偏移处实际对象号。 */
  foundNum?: number;
  /** offset-object-mismatch 时偏移处实际代号。 */
  foundGeneration?: number;
}

/** 被覆盖的 xref 条目本身对不上（第 323 批：322 批
 *  残余旧段被新段覆盖的同号条目本身对不上不逐条
 *  定位，只算最终采用条目；现被覆盖者也逐条定位到
 *  其所在段，并标最终采用条目的来源段。段内重复
 *  子段先到者被同段后到者覆盖同样在此列。free、
 *  本身对得上、分组平移同差值可对上的不算。只列
 *  不修复，不计入 xrefMismatches）。 */
export interface PdfXrefShadowedMismatchEntry
  extends PdfXrefMismatchEntry {
  /** 最终采用同号条目的来源段解析顺序（段内覆盖
   *  且最终胜者仍在本段时与所在段相同）。 */
  shadowedByOrder: number;
}

/** 被覆盖的 xref 条目本身对得上（第 324 批：323 批
 *  残余被覆盖条目本身对得上者不逐条列，只列对不上
 *  者，被覆盖总数无从与对上/对不上/free 对照；现
 *  对得上者也逐条定位到所在段并标对上方式。只列
 *  不修复，不计入 xrefMismatches）。 */
export interface PdfXrefShadowedMatchEntry {
  /** 对象号。 */
  num: number;
  /** 条目类型：1 在用（偏移定位）/ 2 压缩（ObjStm 内）。 */
  type: 1 | 2;
  /** 条目 field2 原样（type1 为声明偏移、type2 为
   *  ObjStm 对象号；平移修复时为声明值不加平移量）。 */
  field2: number;
  /** 条目 field3 原样（type1 为代号、type2 为
   *  ObjStm 内序号）。 */
  field3: number;
  /** 对上方式：声明偏移处正是该对象 / 分组平移同
   *  差值可对上 / 任一同号 ObjStm 出现展开对上。 */
  match: "exact" | "group-shift" | "objstm";
  /** 最终采用同号条目的来源段解析顺序（段内覆盖
   *  且最终胜者仍在本段时与所在段相同）。 */
  shadowedByOrder: number;
}

/** 被覆盖的 xref free 条目（第 325 批：324 批残余
 *  被覆盖 free 条目只计数不逐条列，free 的对象号与
 *  覆盖段无从定位；现逐条定位到所在段。只列不修复，
 *  不计入 xrefMismatches）。 */
export interface PdfXrefShadowedFreeEntry {
  /** 对象号。 */
  num: number;
  /** 条目类型：0 free（已删除）。 */
  type: 0;
  /** 条目 field2 原样（free 链表下一号）。 */
  field2: number;
  /** 条目 field3 原样（代号）。 */
  field3: number;
  /** 最终采用同号条目的来源段解析顺序（段内覆盖
   *  且最终胜者仍在本段时与所在段相同）。 */
  shadowedByOrder: number;
}

/** xref 逐段清单（第 321 批：此前只有段数/条目总数，
 *  看不到每段是表还是流、补充段、子段区间、条目分类
 *  与 trailer 对照，段读不出也无从定位；只列不修复，
 *  顺序为解析顺序：最新段在前、/Prev 旧段在后，
 *  /XRefStm 补充段紧随其主段。第 322 批补成环/段数
 *  超上限占位与逐段对不上条目定位）。 */
export interface PdfXrefSectionDetail {
  /** 解析顺序（1 起，最新段为 1）。 */
  order: number;
  /** 段在文件里的实际偏移（平移修复后口径）。 */
  offset: number;
  /** startxref//Prev//XRefStm 声明偏移（与实际不同
   *  即整体平移修复时才列，差值见 xrefOffsetShift）。 */
  declaredOffset?: number;
  /** 段形态：xref 表 / xref 流 / 未能解析 / 成环未继续 /
   *  段数超上限未继续（后三者为占位定位，第 322 批）。 */
  kind: "table" | "stream" | "unreadable" | "cycle"
    | "section-limit";
  /** kind=cycle 时偏移与哪一段重复（解析顺序）。 */
  duplicateOfOrder?: number;
  /** 混合文件 /XRefStm 补充段标记（主段缺省）。 */
  supplement?: true;
  /** xref 流对象号（表/未能解析缺省）。 */
  objectNum?: number;
  /** 本段条目数（段内同号后到者胜去重后）。 */
  entryCount: number;
  /** 本段 free（已删除，type0）条目数。 */
  freeEntries: number;
  /** 本段在用（type1）条目数。 */
  inUseEntries: number;
  /** 本段压缩（type2，指向 ObjStm）条目数。 */
  compressedEntries: number;
  /** 子段（表）//Index 区间（流）总数。 */
  subsectionCount: number;
  /** 子段区间清单（上限 100 个，文件顺序；区间条目
   *  合计与 entryCount 对照，子段重叠时合计更大）。 */
  subsections: Array<{ first: number; count: number }>;
  /** xref 流 /W 三字段宽度（表/未能解析缺省）。 */
  widths?: [number, number, number];
  /** 本段 trailer/流字典 /Size 原样（缺失缺省）。 */
  trailerSize?: number;
  /** 本段 /Prev 上一旧段声明偏移原样（缺失缺省）。 */
  prevOffset?: number;
  /** 本段 /XRefStm 补充段声明偏移原样（缺失缺省）。 */
  xrefStmOffset?: number;
  /** 本段 /Root 对象号（缺失缺省，只列不打开）。 */
  rootObjectNum?: number;
  /** 本段 /Info 对象号（缺失缺省，只列不打开）。 */
  infoObjectNum?: number;
  /** 本段最终采用条目中与文件对象对不上的总数
   *  （第 322 批；无对不上缺省，各段合计与
   *  xrefMismatches 对照）。 */
  mismatchCount?: number;
  /** 对不上条目逐条定位（上限 100 个，对象号序；
   *  无对不上缺省，超上限差额见 mismatchCount）。 */
  mismatches?: PdfXrefMismatchEntry[];
  /** 本段被覆盖条目中本身对不上的总数（第 323 批；
   *  无缺省，不计入 xrefMismatches）。 */
  shadowedMismatchCount?: number;
  /** 被覆盖对不上条目逐条定位（上限 100 个，对象号
   *  序；无缺省，超上限差额见 shadowedMismatchCount）。 */
  shadowedMismatches?: PdfXrefShadowedMismatchEntry[];
  /** 本段被覆盖条目总数（第 324 批；无被覆盖缺省，
   *  与 shadowedFreeCount + shadowedMatchCount +
   *  shadowedMismatchCount 对照，缺省项按 0 计）。 */
  shadowedCount?: number;
  /** 本段被覆盖条目中 free（type0）数（第 324 批；
   *  无缺省）。 */
  shadowedFreeCount?: number;
  /** 被覆盖 free 条目逐条定位（第 325 批；上限 100 个，
   *  对象号序；无缺省，超上限差额见 shadowedFreeCount）。 */
  shadowedFrees?: PdfXrefShadowedFreeEntry[];
  /** 本段被覆盖条目中本身对得上的总数（第 324 批；
   *  无缺省，不计入 xrefMismatches）。 */
  shadowedMatchCount?: number;
  /** 被覆盖对得上条目逐条定位（上限 100 个，对象号
   *  序；无缺省，超上限差额见 shadowedMatchCount）。 */
  shadowedMatches?: PdfXrefShadowedMatchEntry[];
}

/** 文件结构（第 255 批：头偏移/二进制注释/%%EOF 与增量
 *  更新/startxref/trailer /Size·/ID·/Root/线性化字典，
 *  只列不修复不重写；%%EOF 按行首标记计数，流内行首
 *  同字样可能多计，增量更新数据此推导并明示口径）。 */
export interface PdfFileStructure {
  /** 文件总字节数。 */
  fileBytes: number;
  /** %PDF- 头之前的字节数（0=文件头在最前）。 */
  headerOffset: number;
  /** 头后第二行含 ≥4 个高位字节的二进制注释标记。 */
  binaryComment: boolean;
  /** 行首 %%EOF 标记数。 */
  eofMarkers: number;
  /** 增量更新数（%%EOF 标记数-1，下限 0）。 */
  incrementalUpdates: number;
  /** startxref 出现次数。 */
  startxrefCount: number;
  /** 最后一个 startxref 值（无缺省）。 */
  lastStartxref?: number;
  /** 最新 trailer /Size（对象号上限；无 trailer/形状不合缺省）。 */
  trailerSize?: number;
  /** 最新 trailer /ID 两段（小写十六进制：永久标识/当前标识）。 */
  trailerId?: [string, string];
  /** 最新 trailer /Root 对象号（Catalog；缺失缺省）。 */
  rootObjectNum?: number;
  /** 最新 trailer /Info 对象号（文档信息字典；缺失缺省，
   *  第 276 批，只列不打开）。 */
  infoObjectNum?: number;
  /** 最新 trailer /Prev 上一 xref 段偏移原样（增量更新链；
   *  缺失缺省，第 276 批）。 */
  prevOffset?: number;
  /** 最新 trailer /XRefStm 混合文件补充 xref 流偏移原样
   *  （缺失缺省，第 276 批）。 */
  xrefStmOffset?: number;
  /** 最新 trailer 未识别键名清单（上限 100，只列名不列值，
   *  第 276 批）。 */
  trailerCustomKeys?: string[];
  /** 线性化字典（无缺省）。 */
  linearization?: PdfLinearization;
}

/** 密码过滤器（第 256 批：/CF 字典逐个，只列不应用）。 */
export interface PdfCryptFilter {
  /** 过滤器名（/CF 键）。 */
  name: string;
  /** /CFM 方法名（None/V2/AESV2/AESV3 等，原样列）。 */
  method?: string;
  /** /Length 密钥长度（字节，规范口径；形状不合缺省）。 */
  lengthBytes?: number;
  /** /AuthEvent 触发时机名（DocOpen/EFOpen，原样列）。 */
  authEvent?: string;
  /** /Recipients 收件人数（只计数，证书内容不导出）。 */
  recipients?: number;
}

/** 加密字典清单（第 256 批：最新 trailer /Encrypt，只读
 *  列明、不试密码不解密；O/U/OE/UE/Perms 只报字节数，
 *  密钥材料绝不导出）。 */
export interface PdfEncryption {
  /** 加密字典对象号（内联字典缺省）。 */
  objectNum?: number;
  /** /Filter 安全处理器名（如 Standard/PubSec）。 */
  filter?: string;
  /** /SubFilter 子过滤器名。 */
  subFilter?: string;
  /** /V 算法版本。 */
  version?: number;
  /** /R 修订号。 */
  revision?: number;
  /** /Length 密钥长度（位）。 */
  lengthBits?: number;
  /** /P 权限原始值（有符号 32 位整数原样）。 */
  permissionsRaw?: number;
  /** /P 权限位解码（位 3–6、9–12；/P 缺失/形状不合缺省）。 */
  permissions?: {
    print: boolean;
    modify: boolean;
    copy: boolean;
    annotate: boolean;
    fillForms: boolean;
    extractAccessibility: boolean;
    assemble: boolean;
    printHighQuality: boolean;
  };
  /** /EncryptMetadata 是否加密元数据（缺省按规范 true，
   *  此处只列明示值，缺失缺省不猜）。 */
  encryptMetadata?: boolean;
  /** /StmF 流过滤器名。 */
  streamFilter?: string;
  /** /StrF 字符串过滤器名。 */
  stringFilter?: string;
  /** /EFF 内嵌文件过滤器名。 */
  embeddedFileFilter?: string;
  /** /CF 密码过滤器清单（上限 100 个）。 */
  cryptFilters: PdfCryptFilter[];
  /** /O 所有者口令条目字节数（内容不导出）。 */
  ownerKeyBytes?: number;
  /** /U 用户口令条目字节数（内容不导出）。 */
  userKeyBytes?: number;
  /** /OE 所有者加密密钥字节数（内容不导出）。 */
  ownerEncryptionKeyBytes?: number;
  /** /UE 用户加密密钥字节数（内容不导出）。 */
  userEncryptionKeyBytes?: number;
  /** /Perms 权限校验串字节数（内容不导出）。 */
  permsBytes?: number;
  /** 形状不合/引用缺失/超上限明示。 */
  warnings: string[];
}

export interface PdfTextResult {
  version: string;
  /** /Type /Page 计数（拿不到时回退 /Count，再拿不到为 0 明示）。 */
  pageCount: number;
  hasTextLayer: boolean;
  /** 无文本层时 true：需要 OCR，本模块不做。 */
  needsOcr: boolean;
  text: string;
  truncated: boolean;
  streams: PdfTextStream[];
  /** 成功解析的 ToUnicode CMap 数（第 173 批）。 */
  toUnicodeCmaps: number;
  /** 成功解析并定位到字体名的 /Differences 编码数（第 174 批）。 */
  differencesEncodings: number;
  /** 成功展开的压缩对象流 /ObjStm 数（第 192 批）。 */
  objectStreams: number;
  /** 从 ObjStm 展开的对象总数（第 192 批）。 */
  compressedObjects: number;
  /** 形状/过滤器/上限不合而未能展开的 ObjStm 数（第 192 批）。 */
  objectStreamFailures: number;
  /** 成功解析的 xref 段数（表/流含 /Prev 链与 /XRefStm，第 193 批；0=回退全文件扫描）。 */
  xrefSections: number;
  /** xref 条目总数（新段优先去重后，第 193 批）。 */
  xrefEntries: number;
  /** xref 中 free（已删除）条目数（第 193 批）。 */
  xrefFreeEntries: number;
  /** xref 条目与文件实际对象对不上的数（第 193 批）。 */
  xrefMismatches: number;
  /** 修复采用的 xref 偏移整体平移量字节（第 194 批；0=未平移）。 */
  xrefOffsetShift: number;
  /** 非整体错位按同差值分组修复定位的 xref 条目数（第 212 批）。 */
  xrefRecoveredEntries: number;
  /** xref 逐段清单（第 321 批，解析顺序最新段在前；
   *  无 startxref 为空，段读不出留占位定位，只列不修复；
   *  与 xrefSections 对照：后者只计实际采用定位的段）。 */
  xrefSectionDetails: PdfXrefSectionDetail[];
  /** 版面行重建插入的换行数（第 195 批；位置近似判定）。 */
  layoutLineBreaks: number;
  /** 检测并重排的栏数（第 196/197/201/208/210/211/338/339 批；0=未判定分栏，2–20=栏数）。 */
  layoutColumns: number;
  /** 按页树（Catalog→Pages→Kids→Contents）顺序排定的内容流数（第 204 批；0=无可用页树、按文件位置）。 */
  pageOrderedStreams: number;
  /** 同页多条内容流合并抽取的页数（第 213 批；/Contents 数组为一条逻辑流）。 */
  mergedPageContentStreams: number;
  /** 检测并按行列重建的表格数（第 198 批带框线 + 第 200 批无框线）。 */
  layoutTables: number;
  /** 其中无框线表格数（第 200 批，几何证据判定）。 */
  layoutBorderlessTables: number;
  /** 书签大纲条目（第 214 批；无大纲为空数组）。 */
  outline: PdfOutlineEntry[];
  /** 大纲根 /Outlines 清单（第 286 批；无 /Outlines
   *  缺省，根声明与实际条目对照只列不应用）。 */
  outlineRoot?: PdfOutlineRoot;
  /** 解析到的命名目标数（第 215 批：/Names 名字树 + 旧式 /Dests）。 */
  namedDestinations: number;
  /** 命名目标清单（第 260 批：逐条名/来源/目标页/视图，
   *  与 namedDestinations 计数同源，只列不应用）。 */
  namedDestinationEntries: PdfNamedDestination[];
  /** 页批注（第 216 批：按页树顺序读各页 /Annots；无页树为空并明示；第 230 批带 /AS 与 /AP 外观）。 */
  annotations: PdfAnnotation[];
  /** AcroForm 表单字段（第 217 批：终端字段全名/类型/值，只读不填；
   *  第 257 批带 /DA、/Q、/MaxLen、/TM 与类型标志解码）。 */
  formFields: PdfFormField[];
  /** AcroForm 字段树节点（第 289 批：先序中间+终端节点，
   *  深度/对象号/父对象/有效类型/子项计数，只列不填表；
   *  无 AcroForm/Fields 为空）。 */
  formFieldNodes: PdfFormFieldNode[];
  /** AcroForm 文档级设置（第 257 批；无 AcroForm 缺省，只列不应用）。 */
  acroForm?: PdfAcroFormSettings;
  /** XFA datasets 数据集字段值（第 218 批；无 XFA/datasets 为空并明示）。 */
  xfaFields: PdfXfaField[];
  /** XFA template 模板字段定义（第 219 批；无 XFA/template 为空并明示）。 */
  xfaTemplateFields: PdfXfaTemplateField[];
  /** XFA template 脚本/事件清单（第 220 批；只列不执行）。 */
  xfaScripts: PdfXfaScript[];
  /** XFA template 动态子表单清单（第 220 批；只列不实例化）。 */
  xfaSubforms: PdfXfaSubform[];
  /** XFA 包清单（第 302 批：包数组逐对/单流整份 XDP，
   *  其余包只列不解析，包流排除正文；无 XFA 为空）。 */
  xfaPackets: PdfXfaPacket[];
  /** 文档元数据（第 221 批：Info 全字段 + XMP 分开列；无为空对象）。 */
  metadata: PdfDocumentMetadata;
  /** 文档元数据来源（第 303 批：Info 字典来源/对象号/
   *  条目计数/未读键 + Catalog /Metadata XMP 流对象/
   *  字节/过滤器/未识别键，只列不应用；无来源为空，
   *  XMP 流排除正文抽取）。 */
  metadataSources: PdfMetadataSource[];
  /** 内嵌附件清单（第 222 批名字树 + /AF，第 223 批并入 FileAttachment 批注 /FS，只列不导出）。 */
  attachments: PdfAttachment[];
  /** 每页几何与页码标签（第 227 批，按页树顺序；无页树为空并明示）。 */
  pages: PdfPageInfo[];
  /** 页码标签区间清单（第 304 批：Catalog /PageLabels
   *  数字树逐区间起始/覆盖/样式/前缀/起始值/首末标签，
   *  只列不应用；无 /PageLabels 或无页树为空）。 */
  pageLabelRanges: PdfPageLabelRangeEntry[];
  /** Catalog /PageLabels 数字树根（第 316 批；无缺省，
   *  只列不应用，节点/区间数与原始条数对照）。 */
  pageLabelsRoot?: PdfPageLabelsRoot;
  /** 页码标签数字树节点清单（第 317 批：先序逐节点
   *  深度/来源/Limits/Nums·Kids 原始条数/区间索引/
   *  未识别键，缺失/非字典/重复节点留占位，只列不
   *  应用；无 /PageLabels 或无页树为空）。 */
  pageLabelNodes: PdfPageLabelNode[];
  /** 图片清单（第 228 批页资源 XObject + 缩略图 + 孤儿图，第 229 批加绘制位置与内嵌图，第 230 批加 /Alternates 备选图，第 235/236/237 批批注外观，只列不导出）。 */
  images: PdfImage[];
  /** 字体清单（第 233 批：页资源/Form 嵌套/AcroForm 默认资源 + 孤儿字体，第 234/237 批批注外观资源，只列不导出）。 */
  fonts: PdfFont[];
  /** 图形资源清单（第 261 批：页/Form/批注外观/AcroForm
   *  Resources 的 ExtGState/ColorSpace/Pattern/Shading
   *  + 未被引用的孤儿对象，只列不应用不渲染）。 */
  graphicResources: PdfGraphicResource[];
  /** Form XObject 清单（第 262 批：页/Form/图案/批注外观/
   *  AcroForm Resources 的 /Subtype/Form 与批注外观流
   *  本身 + 未被引用的孤儿 Form，只列不渲染）。 */
  formXObjects: PdfFormXObject[];
  /** 其余 XObject 清单（第 300 批：Resources /XObject 里
   *  /Subtype 不是 Form/Image 的条目——PostScript /PS、
   *  未知子类型、缺 /Subtype——与未被引用的孤儿对象，
   *  只列不执行不渲染，流排除正文抽取）。 */
  otherXObjects: PdfOtherXObject[];
  /** 数字签名清单（第 238 批：AcroForm Sig 字段 + 未挂字段签名字典，
   *  只列元数据与 ByteRange，不导出 /Contents、不做密码学验证）。 */
  signatures: PdfSignature[];
  /** AcroForm /SigFlags（1=含签名，2=仅追加增量更新；缺失缺省）。 */
  acroFormSigFlags?: number;
  /** 动作与文档级 JavaScript 清单（第 239 批：OpenAction/AA/A
   *  与 /Next 链、/Names JavaScript 名字树，只列不执行）。 */
  actions: PdfAction[];
  /** 图层清单（第 240 批：/OCProperties /OCGs + 默认配置
   *  状态/锁定/顺序分组/用途 + 未挂载 OCG，只列不切换）。 */
  layers: PdfLayer[];
  /** 默认配置 /D /BaseState（ON/OFF/Unchanged；缺省缺省）。 */
  layerBaseState?: string;
  /** 默认配置 /D /AS 自动状态应用条目（只列不应用）。 */
  layerAutoStates?: PdfLayerAutoState[];
  /** 备选配置 /Configs 名称清单（无名为空串明示）。 */
  layerAlternateConfigs?: string[];
  /** 图层配置细节（第 271 批：默认配置 /D 在前、备选
   *  配置 /Configs 随后，名称/创建者/BaseState/ON/OFF/
   *  Locked/Order 分组/RBGroups 单选组/AS 条目数，
   *  只列不应用不切换；无配置缺省）。 */
  layerConfigs?: PdfLayerConfig[];
  /** Catalog /OCProperties 图层根字典（第 308 批：根/
   *  OCGs/D/Configs 对象与内嵌、原始条数与实际列出/
   *  重复/无效/未挂载对照、未识别键，只列不应用；
   *  无 /OCProperties 或根形状不合缺省）。 */
  layerRoot?: PdfLayerRoot;
  /** OCMD 成员关系与默认可见性求值（第 241 批：/P 策略
   *  与 /VE 表达式三值求值；第 243 批扩 Form XObject 与
   *  批注外观 Resources /Properties，只列不切换图层状态）。 */
  layerMemberships: PdfLayerMembership[];
  /** 内容流 /OC marked-content 段（第 241 批页内容流，
   *  第 242 批扩 Form XObject/批注外观与内嵌字典求值；
   *  按默认配置求显隐，嵌套逻辑与；只列不改文本抽取）。 */
  layerMarkedContent: PdfLayerMarkedContent[];
  /** 内容流通用 marked-content 段/点（第 295 批：
   *  BDC/BMC/DP/MP 全标签，页/Form/批注外观同一遍历，
   *  属性资源名/内嵌字典摘要与 EMC 配对，只列不应用；
   *  上限 1000 处明示截断）。 */
  markedContentSegments: PdfMarkedContentSegment[];
  /** 标记 PDF 结构树元素（第 244 批：Catalog
   *  /StructTreeRoot /K 递归，类型/标题/Alt/ActualText/
   *  语言/MCID/OBJR 只列不改阅读顺序；无结构树为空）。 */
  structure: PdfStructureElement[];
  /** Catalog /MarkInfo /Marked（无 /MarkInfo 缺省不猜；
   *  有 /MarkInfo 无 /Marked 按规范缺省 false）。 */
  marked?: boolean;
  /** Catalog /Lang 文档语言标识。 */
  documentLang?: string;
  /** Catalog /MarkInfo 标记信息（第 290 批：Marked/
   *  UserProperties/Suspects 与未识别键，只列不应用；
   *  无 /MarkInfo 缺省）。 */
  markInfo?: PdfMarkInfo;
  /** Catalog /StructTreeRoot 结构树根（第 290 批：对象号/
   *  类型/根子项与实际元素、各表有无对照，只列不应用；
   *  无根或根形状不合缺省）。 */
  structureRoot?: PdfStructureRoot;
  /** StructTreeRoot /RoleMap 自定义类型→标准类型（上限 100）。 */
  structureRoleMap?: Record<string, string>;
  /** StructTreeRoot /ClassMap 属性类清单（第 245 批，上限 100 类）。 */
  structureClassMap?: PdfStructureClass[];
  /** StructTreeRoot /ParentTree（第 245 批：数字树键→
   *  按 MCID 下标的元素，只列不改阅读顺序；无为空）。 */
  structureParentTree: PdfStructureParentEntry[];
  /** StructTreeRoot /ParentTreeNextKey（缺失/形状不合缺省）。 */
  structureParentTreeNextKey?: number;
  /** StructTreeRoot /IDTree（第 245 批：名字树 ID→元素；无为空）。 */
  structureIdTree: PdfStructureIdEntry[];
  /** Catalog /Version 名字（覆盖文件头版本；缺失缺省，第 246 批）。 */
  catalogVersion?: string;
  /** Catalog /PageMode 名字原样（未知值明示警告；缺失缺省）。 */
  pageMode?: string;
  /** Catalog /PageLayout 名字原样（未知值明示警告；缺失缺省）。 */
  pageLayout?: string;
  /** Catalog /ViewerPreferences（只列不应用；无缺省）。 */
  viewerPreferences?: PdfViewerPreferences;
  /** Catalog /URI /Base 相对链接基址（只列不打开）。 */
  uriBase?: string;
  /** Catalog /URI 根字典（第 313 批；无缺省，只列不打开）。 */
  uriRoot?: PdfUriRoot;
  /** Catalog /Extensions 开发者扩展（第 274 批；无缺省，
   *  只列不应用，/URL 不打开）。 */
  developerExtensions?: PdfDeveloperExtension[];
  /** Catalog /Extensions 根字典（第 313 批；无缺省，
   *  只列不应用，原始前缀数与实际列出对照）。 */
  extensionsRoot?: PdfExtensionsRoot;
  /** Catalog /DPartRoot 文档部件层级（第 275 批；无缺省，
   *  只列不应用）。 */
  documentPartRoot?: PdfDocumentPartRoot;
  /** Catalog /NeedsRendering（缺失/形状不合缺省）。 */
  needsRendering?: boolean;
  /** Catalog /OutputIntents（第 246 批；无为空，只列不应用。
   *  第 305 批扩条目对象号/Type、ICC 编码/过滤器与未识别键）。 */
  outputIntents: PdfOutputIntent[];
  /** Catalog /OutputIntents 数组根（第 316 批；无缺省，
   *  只列不应用，原始条目数对照）。 */
  outputIntentsRoot?: PdfOutputIntentsRoot;
  /** Catalog /Threads 文章线索（第 246 批；无为空，只列不跟随）。 */
  threads: PdfArticleThread[];
  /** Catalog /Threads 数组根（第 316 批；无缺省，
   *  只列不跟随，原始条目数与未挂载数对照）。 */
  threadsRoot?: PdfThreadsRoot;
  /** Catalog /Collection 作品集（第 247 批；无缺省，只列不打开）。 */
  collection?: PdfCollection;
  /** Catalog /DSS 文档安全存储（第 247 批；无缺省，只计数
   *  不导出。第 310 批带根/子字典对象与内嵌、/Type、原始
   *  条数对照与未识别键）。 */
  documentSecurityStore?: PdfDocumentSecurityStore;
  /** Catalog /Perms 根（第 311 批；无缺省，只列不验证不应用）。 */
  permissionsRoot?: PdfPermissionsRoot;
  /** Catalog /Perms 权限签名（第 249 批；无为空，只列不验证不应用）。 */
  permissions: PdfDocumentPermission[];
  /** Catalog /Legal 法律声明（第 249 批；无缺省，只列不核实）。 */
  legalAttestations?: PdfLegalAttestations;
  /** Catalog /Requirements 根（第 311 批；无缺省，只列不满足）。 */
  requirementsRoot?: PdfRequirementsRoot;
  /** Catalog /Requirements 阅读器要求（第 249 批；无为空，只列不满足）。 */
  requirements: PdfReaderRequirement[];
  /** Catalog /PieceInfo 应用私有数据（第 250 批；无为空，
   *  /Private 内容不导出、私有流排除正文）。 */
  pieceInfo: PdfPieceInfoEntry[];
  /** /PieceInfo 根字典清单（第 312 批：Catalog 级在前、
   *  页级按页序随后；无为空，只列不导出）。 */
  pieceInfoRoots: PdfPieceInfoRoot[];
  /** Catalog /SpiderInfo 网页捕获（第 250 批；无缺省，
   *  只列不抓取，POST 数据/请求头只报字数）。 */
  spiderInfo?: PdfSpiderInfo;
  /** 页级 /PieceInfo 应用私有数据（第 251 批，按页序；
   *  无为空，/Private 内容不导出、私有流排除正文）。 */
  pagePieceInfo: PdfPieceInfoEntry[];
  /** 网页捕获内容集 /Names /IDS 名字树（第 251 批；无为空，只列不抓取）。 */
  webCaptureIds: PdfWebCaptureNameEntry[];
  /** 网页捕获内容集 /Names /URLS 名字树（第 251 批；无为空，只列不打开）。 */
  webCaptureUrls: PdfWebCaptureNameEntry[];
  /** /Names /AP 命名外观流（第 252 批；无为空，只列不渲染）。 */
  namedAppearances: PdfNamedAppearance[];
  /** /Names /Templates 命名页模板（第 252 批；无为空，只列不实例化）。 */
  namedTemplates: PdfNamedTemplate[];
  /** /Names /Pages 命名页（第 277 批；无为空，只列不跳转）。 */
  namedPages: PdfNamedPage[];
  /** /Names 未识别名字树键（第 277 批，只列名不列值，
   *  上限 100；无未识别键缺省）。 */
  nameTreeCustomKeys?: string[];
  /** Catalog /Names 根字典（第 314 批；无缺省，只列不应用，
   *  原始名字树数与逐树根清单对照）。 */
  namesRoot?: PdfNamesRoot;
  /** Catalog 旧式 /Dests 根字典（第 314 批；无缺省，
   *  只列不跳转，原始条目数对照）。 */
  legacyDestsRoot?: PdfLegacyDestsRoot;
  /** Catalog 根字典本身（第 315 批；无 Catalog 缺省，
   *  只列不应用，键数/已知与未识别对照/多 Catalog 明示）。 */
  catalogRoot?: PdfCatalogRoot;
  /** Catalog /AF 关联文件数组根（第 315 批；无缺省，
   *  只列不打开，原始条目数对照）。 */
  associatedFilesRoot?: PdfAssociatedFilesRoot;
  /** Catalog /OpenAction 根（第 315 批；无缺省，
   *  只列不执行不跳转）。 */
  openActionRoot?: PdfOpenActionRoot;
  /** Catalog /AA 附加动作根（第 315 批；无缺省，
   *  只列不执行，触发键清单对照）。 */
  catalogAdditionalActionsRoot?: PdfCatalogAdditionalActionsRoot;
  /** Catalog 未识别键（第 278 批，只列键名/形态不列值，
   *  上限 100；无未识别键缺省）。 */
  catalogCustomKeys?: PdfCatalogCustomKey[];
  /** /Names /Renditions 命名呈现（第 252 批；无为空，只列不播放）。 */
  namedRenditions: PdfNamedRendition[];
  /** 页级 /VP 视口（第 252 批，按页序；无为空，只列不应用）。 */
  pageViewports: PdfPageViewport[];
  /** 页级 /PresSteps 演示步骤（第 252 批，按页序；无为空，只列不播放）。 */
  presentationSteps: PdfPresentationStep[];
  /** /Names /AlternatePresentations 命名备选呈现（第 253 批；无为空，只列不播放）。 */
  alternatePresentations: PdfAlternatePresentation[];
  /** 页级 /Tabs、/Dur、/Trans 显示设置（第 253 批，按页序；无为空，只列不应用）。 */
  pageDisplays: PdfPageDisplay[];
  /** 页级其余页键（第 254 批，按页序；无为空，只列不应用）。 */
  pageExtras: PdfPageExtra[];
  /** 页树中间节点（第 281 批，先序；无页树为空，
   *  /Count 声明与实际叶子页数不一致明示，只列不应用）。 */
  pageTreeNodes: PdfPageTreeNode[];
  /** 每页 /Contents 内容流清单（第 282 批，按页序；
   *  无页树为空，只列不解码）。 */
  pageContents: PdfPageContents[];
  /** 每页 /Resources 资源字典清单（第 283 批，按页序；
   *  无页树为空，来源/类别资源名/ProcSet/未识别键
   *  只列不应用不渲染）。 */
  pageResources: PdfPageResources[];
  /** 每页 /Annots 数组清单（第 284 批，按页序；无页树
   *  为空，数组对象/条目对象与 Subtype/内嵌/重复/跨页
   *  共享只列不应用，批注细节见 annotations）。 */
  pageAnnots: PdfPageAnnots[];
  /** 每页 /Thumb 缩略图清单（第 285 批，仅带 /Thumb 的
   *  页；对象/尺寸/过滤器/跨页共享只列不解码不导出）。 */
  pageThumbs: PdfPageThumb[];
  /** 每页 /Resources /Properties 属性表清单（第 293 批，
   *  仅带 /Properties 的页；Span/Artifact 属性与图层
   *  引用只列不应用，图层细节见 layers）。 */
  pageProperties: PdfPageProperties[];
  /** Form/图案/批注外观/AcroForm 默认资源 /Properties
   *  属性表清单（第 294 批，仅带 /Properties 的容器；
   *  Span/Artifact 属性与图层引用只列不应用，页级见
   *  pageProperties，图层成员关系见 layerMemberships）。 */
  containerProperties: PdfContainerProperties[];
  /** 文件结构（第 255 批：头偏移/%%EOF/增量更新/
   *  trailer/线性化，只列不修复不重写）。 */
  fileStructure: PdfFileStructure;
  /** 对象清单（第 320 批：选中/出现/被取代/流/压缩/
   *  代号/重复定义//Type 分布，只列不修复）。 */
  objectInventory: PdfObjectInventory;
  title?: string;
  author?: string;
  warnings: string[];
}

/** PDF 字面量字符串解码：转义与八进制。输入不含外层括号。 */
function decodeLiteral(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    if (ch !== "\\") { out += ch; continue; }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (next >= "0" && next <= "7") {
      let oct = next;
      for (let k = 0; k < 2; k++) {
        const d = raw[i + 1];
        if (d !== undefined && d >= "0" && d <= "7") { oct += d; i++; } else break;
      }
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (next === "\n" || next === "\r") {
      if (next === "\r" && raw[i + 1] === "\n") i++;
    } else out += next;
  }
  return out;
}

function hexBytes(raw: string): number[] {
  const hex = raw.replace(/\s+/g, "");
  const padded = hex.length % 2 ? hex + "0" : hex;
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 2) bytes.push(parseInt(padded.slice(i, i + 2), 16));
  return bytes;
}

/** 十六进制字符串解码：FEFF 开头按 UTF-16BE，否则 latin1。 */
function decodeHex(raw: string): string {
  const bytes = hexBytes(raw);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] as number) << 8) | (bytes[i + 1] as number));
    }
    return out;
  }
  return bytes.map((b) => String.fromCharCode(b)).join("");
}

/** 常用字形名→Unicode（第 174 批）：Adobe 命名子集，只收确定
 *  映射；认不出的返回 null 由调用方跳过计数，不猜。 */
const GLYPH_NAMES: Record<string, string> = {
  space: " ", exclam: "!", quotedbl: '"', numbersign: "#", dollar: "$",
  percent: "%", ampersand: "&", quotesingle: "'", parenleft: "(", parenright: ")",
  asterisk: "*", plus: "+", comma: ",", hyphen: "-", minus: "-", period: ".",
  slash: "/", colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">",
  question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]",
  asciicircum: "^", underscore: "_", grave: "`", braceleft: "{", bar: "|",
  braceright: "}", asciitilde: "~",
  zero: "0", one: "1", two: "2", three: "3", four: "4",
  five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  bullet: "•", ellipsis: "…", endash: "–", emdash: "—",
  quoteleft: "‘", quoteright: "’", quotedblleft: "“", quotedblright: "”",
  guilsinglleft: "‹", guilsinglright: "›", guillemotleft: "«", guillemotright: "»",
  Euro: "€", sterling: "£", yen: "¥", cent: "¢", currency: "¤",
  copyright: "©", registered: "®", trademark: "™", degree: "°",
  plusminus: "±", multiply: "×", divide: "÷", minus2: "−",
  fi: "ﬁ", fl: "ﬂ", ffi: "ﬃ", ffl: "ﬄ", ff: "ﬀ",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε",
  theta: "θ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ",
  tau: "τ", phi: "φ", omega: "ω", Delta: "Δ", Omega: "Ω",
  arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓",
  checkmark: "✓", heart: "♥", star: "★",
  // 第 203 批扩表：Latin-1/拉丁扩展字母、标点符号、数学与
  // 希腊全表（Adobe 字形命名确定映射，码位逐个核对）。
  Agrave: "\u00C0", Aacute: "\u00C1", Acircumflex: "\u00C2", Atilde: "\u00C3",
  Adieresis: "\u00C4", Aring: "\u00C5", AE: "\u00C6", Ccedilla: "\u00C7",
  Egrave: "\u00C8", Eacute: "\u00C9", Ecircumflex: "\u00CA", Edieresis: "\u00CB",
  Igrave: "\u00CC", Iacute: "\u00CD", Icircumflex: "\u00CE", Idieresis: "\u00CF",
  Eth: "\u00D0", Ntilde: "\u00D1", Ograve: "\u00D2", Oacute: "\u00D3",
  Ocircumflex: "\u00D4", Otilde: "\u00D5", Odieresis: "\u00D6", Oslash: "\u00D8",
  Ugrave: "\u00D9", Uacute: "\u00DA", Ucircumflex: "\u00DB", Udieresis: "\u00DC",
  Yacute: "\u00DD", Thorn: "\u00DE", germandbls: "\u00DF", agrave: "\u00E0",
  aacute: "\u00E1", acircumflex: "\u00E2", atilde: "\u00E3", adieresis: "\u00E4",
  aring: "\u00E5", ae: "\u00E6", ccedilla: "\u00E7", egrave: "\u00E8",
  eacute: "\u00E9", ecircumflex: "\u00EA", edieresis: "\u00EB", igrave: "\u00EC",
  iacute: "\u00ED", icircumflex: "\u00EE", idieresis: "\u00EF", eth: "\u00F0",
  ntilde: "\u00F1", ograve: "\u00F2", oacute: "\u00F3", ocircumflex: "\u00F4",
  otilde: "\u00F5", odieresis: "\u00F6", oslash: "\u00F8", ugrave: "\u00F9",
  uacute: "\u00FA", ucircumflex: "\u00FB", udieresis: "\u00FC", yacute: "\u00FD",
  thorn: "\u00FE", ydieresis: "\u00FF", OE: "\u0152", oe: "\u0153",
  Scaron: "\u0160", scaron: "\u0161", Ydieresis: "\u0178", Zcaron: "\u017D",
  zcaron: "\u017E", Lslash: "\u0141", lslash: "\u0142", Scedilla: "\u015E",
  scedilla: "\u015F", Tcedilla: "\u0162", tcedilla: "\u0163", Gbreve: "\u011E",
  gbreve: "\u011F", Idotaccent: "\u0130", dotlessi: "\u0131", longs: "\u017F",
  Amacron: "\u0100", amacron: "\u0101", Abreve: "\u0102", abreve: "\u0103",
  Aogonek: "\u0104", aogonek: "\u0105", Cacute: "\u0106", cacute: "\u0107",
  Ccaron: "\u010C", ccaron: "\u010D", Dcaron: "\u010E", dcaron: "\u010F",
  Ecaron: "\u011A", ecaron: "\u011B", Edotaccent: "\u0116", edotaccent: "\u0117",
  Eogonek: "\u0118", eogonek: "\u0119", Gdotaccent: "\u0120", gdotaccent: "\u0121",
  Hbar: "\u0126", hbar: "\u0127", Iogonek: "\u012E", iogonek: "\u012F",
  Lacute: "\u0139", lacute: "\u013A", Lcaron: "\u013D", lcaron: "\u013E",
  Nacute: "\u0143", nacute: "\u0144", Ncaron: "\u0147", ncaron: "\u0148",
  Ohungarumlaut: "\u0150", ohungarumlaut: "\u0151", Racute: "\u0154", racute: "\u0155",
  Rcaron: "\u0158", rcaron: "\u0159", Sacute: "\u015A", sacute: "\u015B",
  Tcaron: "\u0164", tcaron: "\u0165", Uhungarumlaut: "\u0170", uhungarumlaut: "\u0171",
  Uring: "\u016E", uring: "\u016F", Zacute: "\u0179", zacute: "\u017A",
  Zdotaccent: "\u017B", zdotaccent: "\u017C", exclamdown: "\u00A1", brokenbar: "\u00A6",
  section: "\u00A7", ordfeminine: "\u00AA", logicalnot: "\u00AC", softhyphen: "\u00AD",
  ordmasculine: "\u00BA", onequarter: "\u00BC", onehalf: "\u00BD", threequarters: "\u00BE",
  questiondown: "\u00BF", periodcentered: "\u00B7", macron: "\u00AF", acute: "\u00B4",
  dieresis: "\u00A8", cedilla: "\u00B8", dagger: "\u2020", daggerdbl: "\u2021",
  perthousand: "\u2030", prime: "\u2032", second: "\u2033", fraction: "\u2044",
  quotesinglbase: "\u201A", quotedblbase: "\u201E", circumflex: "\u02C6", tilde: "\u02DC",
  caron: "\u02C7", breve: "\u02D8", dotaccent: "\u02D9", ring: "\u02DA",
  ogonek: "\u02DB", hungarumlaut: "\u02DD", florin: "\u0192", club: "\u2663",
  diamond: "\u2666", spade: "\u2660", female: "\u2640", male: "\u2642",
  musicalnote: "\u266A", musicalnotedbl: "\u266B", partialdiff: "\u2202", product: "\u220F",
  summation: "\u2211", radical: "\u221A", infinity: "\u221E", integral: "\u222B",
  approxequal: "\u2248", notequal: "\u2260", lessequal: "\u2264", greaterequal: "\u2265",
  lozenge: "\u25CA", element: "\u2208", notelement: "\u2209", angle: "\u2220",
  existential: "\u2203", universal: "\u2200", emptyset: "\u2205", nabla: "\u2207",
  aleph: "\u2135", imaginary: "\u2111", real: "\u211C", weierstrass: "\u2118",
  circlemultiply: "\u2297", circleplus: "\u2295", therefore: "\u2234", because: "\u2235",
  proportional: "\u221D", perpendicular: "\u22A5", similar: "\u223C", congruent: "\u2245",
  arrowboth: "\u2194", arrowdblleft: "\u21D0", arrowdblright: "\u21D2", arrowdblup: "\u21D1",
  arrowdbldown: "\u21D3", arrowdblboth: "\u21D4", carriagereturn: "\u21B5", Alpha: "\u0391",
  Beta: "\u0392", Gamma: "\u0393", Epsilon: "\u0395", Zeta: "\u0396",
  Eta: "\u0397", Theta: "\u0398", Iota: "\u0399", Kappa: "\u039A",
  Lambda: "\u039B", Mu: "\u039C", Nu: "\u039D", Xi: "\u039E",
  Omicron: "\u039F", Pi: "\u03A0", Rho: "\u03A1", Sigma: "\u03A3",
  Tau: "\u03A4", Upsilon: "\u03A5", Phi: "\u03A6", Chi: "\u03A7",
  Psi: "\u03A8", zeta: "\u03B6", eta: "\u03B7", iota: "\u03B9",
  kappa: "\u03BA", nu: "\u03BD", xi: "\u03BE", omicron: "\u03BF",
  rho: "\u03C1", sigma1: "\u03C2", upsilon: "\u03C5", chi: "\u03C7",
  psi: "\u03C8", epsilon1: "\u03F5", theta1: "\u03D1", phi1: "\u03D5",
  omega1: "\u03D6", Upsilon1: "\u03D2",
  // 第 340 批扩表：Latin Extended-A 其余字母（带帽/长音/短音/
  // 鼻音符/逗号下加等）、罗马尼亚逗号下加、货币与数学符号
  // （Adobe 字形命名确定映射，码位逐个核对）。
  Ccircumflex: "\u0108", ccircumflex: "\u0109", Cdotaccent: "\u010A",
  cdotaccent: "\u010B", Dcroat: "\u0110", dcroat: "\u0111",
  Emacron: "\u0112", emacron: "\u0113", Ebreve: "\u0114", ebreve: "\u0115",
  Gcircumflex: "\u011C", gcircumflex: "\u011D", Gcommaaccent: "\u0122",
  gcommaaccent: "\u0123", Hcircumflex: "\u0124", hcircumflex: "\u0125",
  Itilde: "\u0128", itilde: "\u0129", Imacron: "\u012A", imacron: "\u012B",
  Ibreve: "\u012C", ibreve: "\u012D", IJ: "\u0132", ij: "\u0133",
  Jcircumflex: "\u0134", jcircumflex: "\u0135", Kcommaaccent: "\u0136",
  kcommaaccent: "\u0137", kra: "\u0138", Lcommaaccent: "\u013B",
  lcommaaccent: "\u013C", Ldot: "\u013F", ldot: "\u0140",
  Ncommaaccent: "\u0145", ncommaaccent: "\u0146", napostrophe: "\u0149",
  Eng: "\u014A", eng: "\u014B", Omacron: "\u014C", omacron: "\u014D",
  Obreve: "\u014E", obreve: "\u014F", Rcommaaccent: "\u0156",
  rcommaaccent: "\u0157", Scircumflex: "\u015C", scircumflex: "\u015D",
  Tbar: "\u0166", tbar: "\u0167", Utilde: "\u0168", utilde: "\u0169",
  Umacron: "\u016A", umacron: "\u016B", Ubreve: "\u016C", ubreve: "\u016D",
  Uogonek: "\u0172", uogonek: "\u0173", Wcircumflex: "\u0174",
  wcircumflex: "\u0175", Ycircumflex: "\u0176", ycircumflex: "\u0177",
  Scommaaccent: "\u0218", scommaaccent: "\u0219", Tcommaaccent: "\u021A",
  tcommaaccent: "\u021B", Schwa: "\u018F", schwa: "\u0259",
  onesuperior: "\u00B9", twosuperior: "\u00B2", threesuperior: "\u00B3",
  mu1: "\u00B5", Ohm: "\u2126", franc: "\u20A3", lira: "\u20A4",
  peseta: "\u20A7", rupee: "\u20A8", won: "\u20A9", sheqel: "\u20AA",
  dong: "\u20AB", interrobang: "\u203D", pertenthousand: "\u2031",
  third: "\u2034", figuredash: "\u2012", horizontalbar: "\u2015",
  underscoredbl: "\u2017", onethird: "\u2153", twothirds: "\u2154",
  oneeighth: "\u215B", threeeighths: "\u215C", fiveeighths: "\u215D",
  seveneighths: "\u215E", arrowupdn: "\u2195", arrowhookleft: "\u21A9",
  arrowhookright: "\u21AA", increment: "\u2206", gradient: "\u2207",
  asteriskmath: "\u2217", logicaland: "\u2227", logicalor: "\u2228",
  intersection: "\u2229", union: "\u222A", parallel: "\u2225",
  notparallel: "\u2226", equivalence: "\u2261", muchless: "\u226A",
  muchgreater: "\u226B", propersubset: "\u2282", propersuperset: "\u2283",
  notsubset: "\u2284", subset: "\u2286", superset: "\u2287",
  circleminus: "\u2296", circledot: "\u2299", integraltp: "\u2320",
  integralbt: "\u2321", angleleft: "\u2329", angleright: "\u232A",
};

/** ITC Zapf Dingbats 字形名（第 206 批）：a1..a206 编号名，
 *  按 Adobe ITC Zapf Dingbats Glyph List 全表 201 条（a80、
 *  a113–a116 表中无此名，不猜）；紧凑串「编号:码位」解析。 */
const ZAPF_DINGBATS: Map<string, string> = new Map(
  ("1:2701 2:2702 3:2704 4:260E 5:2706 6:271D 7:271E 8:271F 9:2720 10:2721 "
  + "11:261B 12:261E 13:270C 14:270D 15:270E 16:270F 17:2711 18:2712 19:2713 20:2714 "
  + "21:2715 22:2716 23:2717 24:2718 25:2719 26:271A 27:271B 28:271C 29:2722 30:2723 "
  + "31:2724 32:2725 33:2726 34:2727 35:2605 36:2729 37:272A 38:272B 39:272C 40:272D "
  + "41:272E 42:272F 43:2730 44:2731 45:2732 46:2733 47:2734 48:2735 49:2736 50:2737 "
  + "51:2738 52:2739 53:273A 54:273B 55:273C 56:273D 57:273E 58:273F 59:2740 60:2741 "
  + "61:2742 62:2743 63:2744 64:2745 65:2746 66:2747 67:2748 68:2749 69:274A 70:274B "
  + "71:25CF 72:274D 73:25A0 74:274F 75:2751 76:25B2 77:25BC 78:25C6 79:2756 81:25D7 "
  + "82:2758 83:2759 84:275A 85:276F 86:2771 87:2772 88:2773 89:2768 90:2769 91:276C "
  + "92:276D 93:276A 94:276B 95:2774 96:2775 97:275B 98:275C 99:275D 100:275E 101:2761 "
  + "102:2762 103:2763 104:2764 105:2710 106:2765 107:2766 108:2767 109:2660 110:2665 111:2666 112:2663 "
  + "117:2709 118:2708 119:2707 120:2460 121:2461 122:2462 123:2463 124:2464 125:2465 126:2466 "
  + "127:2467 128:2468 129:2469 130:2776 131:2777 132:2778 133:2779 134:277A 135:277B 136:277C "
  + "137:277D 138:277E 139:277F 140:2780 141:2781 142:2782 143:2783 144:2784 145:2785 146:2786 "
  + "147:2787 148:2788 149:2789 150:278A 151:278B 152:278C 153:278D 154:278E 155:278F 156:2790 "
  + "157:2791 158:2792 159:2793 160:2794 161:2192 162:27A3 163:2194 164:2195 165:2799 166:279B "
  + "167:279C 168:279D 169:279E 170:279F 171:27A0 172:27A1 173:27A2 174:27A4 175:27A5 176:27A6 "
  + "177:27A7 178:27A8 179:27A9 180:27AB 181:27AD 182:27AF 183:27B2 184:27B3 185:27B5 186:27B8 "
  + "187:27BA 188:27BB 189:27BC 190:27BD 191:27BE 192:279A 193:27AA 194:27B6 195:27B9 196:2798 "
  + "197:27B4 198:27B7 199:27AC 200:27AE 201:27B1 202:2703 203:2750 204:2752 205:276E 206:2770")
    .split(" ")
    .map((pair) => {
      const [num, hex] = pair.split(":") as [string, string];
      return [`a${num}`, String.fromCharCode(parseInt(hex, 16))] as [string, string];
    }),
);

function glyphNameToUnicode(name: string): string | null {
  const base = name.split(".")[0] as string; // 变体后缀 .alt 等取基名
  if (base.length === 1) return base;
  // 第 203 批：Adobe 合字命名以「_」连接组分名（如 f_f_i、
  // A_E），组分逐个可解才拼，任一组分认不出整名不猜。
  if (base.includes("_")) {
    const parts = base.split("_");
    if (parts.length < 2 || parts.length > 8) return null;
    let out = "";
    for (const part of parts) {
      if (!part) return null;
      const decoded = glyphNameToUnicode(part);
      if (decoded === null) return null;
      out += decoded;
    }
    return out;
  }
  const uni = /^uni([0-9a-fA-F]{4})+$/.exec(base);
  if (uni) {
    let out = "";
    for (let i = 3; i + 4 <= base.length; i += 4) {
      out += String.fromCharCode(parseInt(base.slice(i, i + 4), 16));
    }
    return out;
  }
  const u = /^u([0-9a-fA-F]{4,6})$/.exec(base);
  if (u) {
    const cp = parseInt(u[1] as string, 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : null;
  }
  return GLYPH_NAMES[base] ?? ZAPF_DINGBATS.get(base) ?? null;
}

/** 解析 /Differences 数组（第 174 批）：整数设当前码，其后每个
 *  字形名依次占一码。码须 0..255、名字数有界；形状不对返回
 *  null 不猜。未知字形名占码但不进映射（解码时跳过计数）。 */
function parseDifferences(dict: string): Map<number, string | null> | null {
  const arr = /\/Differences\s*\[([\s\S]*?)\]/.exec(dict);
  if (!arr) return null;
  const tokens = (arr[1] as string).match(/\/[^\s/\[\]<>()%]+|-?\d+|[^\s]+/g) ?? [];
  if (tokens.length > 1024) return null;
  const out = new Map<number, string | null>();
  let code: number | null = null;
  for (const tok of tokens) {
    if (/^-?\d+$/.test(tok)) {
      code = Number(tok);
      if (code < 0 || code > 255) return null;
      continue;
    }
    if (!tok.startsWith("/") || code === null) return null;
    if (code > 255) return null;
    const name = tok.slice(1).replace(/#([0-9a-fA-F]{2})/g,
      (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    out.set(code, glyphNameToUnicode(name)); // null=未知字形名占码，解码跳过
    code++;
  }
  return [...out.values()].some((v) => v !== null) ? out : null;
}

/** 从一段内容流文本里抽 Tj/TJ/'/" 绘制的字符串（绘制顺序）。
 * 第 173 批：跟踪 Tf 当前字体，有 ToUnicode CMap 时按映射解码；
 * 解不出且非 ASCII 的串跳过并计入 unmapped，不返回乱码。
 * 第 195 批：跟踪 Td/TD/Tm/T 星/TL/BT 行位置近似重建行分隔，
 * 插入换行计入 stats.breaks。 */
function extractStreamText(
  content: string,
  fontCmaps: Map<string, PdfCmap>,
  fontDifferences: Map<string, Map<number, string | null>>,
  stats: { unmapped: number; breaks: number; columns: number; tables: number; borderlessTables: number },
): string {
  let out = "";
  let currentFont: string | null = null;
  const decodeBytes = (bytes: number[], fallback: () => string): string => {
    const cmap = currentFont ? fontCmaps.get(currentFont) : undefined;
    if (cmap) {
      const mapped = decodeWithCmap(bytes, cmap);
      if (mapped !== null) return mapped;
      if (bytes.every((b) => (b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09)) return fallback();
      stats.unmapped++;
      return "";
    }
    // 第 174 批：无 ToUnicode 时走 /Differences 单字节编码；
    // 码不在表内时可打印 ASCII 回退原文，其余跳过计数。
    const diff = currentFont ? fontDifferences.get(currentFont) : undefined;
    if (!diff) return fallback();
    let text = "";
    let skipped = false;
    for (const b of bytes) {
      const g = diff.get(b);
      if (typeof g === "string") text += g;
      else if (g === null) skipped = true; // 未知字形名，不回退 ASCII 冒充
      else if ((b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09) text += String.fromCharCode(b);
      else skipped = true;
    }
    if (skipped) stats.unmapped++;
    return text;
  };
  const decodeLit = (raw: string): string => {
    const text = decodeLiteral(raw);
    return decodeBytes([...text].map((c) => c.charCodeAt(0) & 0xff), () => text);
  };
  const decodeHx = (raw: string): string => decodeBytes(hexBytes(raw), () => decodeHex(raw));
  // 第 195 批版面状态：行矩阵近似位置 + pending 分隔。移动算子
  // 只记 pending，下一段非空文本前才落，避免尾随/连续空行。
  let fontSize = 12;
  let leading = 0;
  let lineX = 0;
  let lineY = 0;
  let posKnown = false;
  let prevTextY: number | null = null;
  let prevTextX = 0;
  let pending: "" | " " | "\n" = "";
  // 第 196 批：留片段位置供双栏判定（x/y 为绘制时行矩阵近似）。
  const fragments: Array<{ text: string; x: number | null; y: number | null }> = [];
  const breaksBefore = stats.breaks;
  const appendText = (s: string): void => {
    if (!s) return;
    if (out && pending && !out.endsWith(pending) && !(pending === " " && out.endsWith("\n"))) {
      out += pending;
      if (pending === "\n") stats.breaks++;
    }
    pending = "";
    out += s;
    fragments.push({ text: s, x: posKnown ? lineX : null, y: posKnown ? lineY : null });
    if (posKnown) { prevTextY = lineY; prevTextX = lineX; }
  };
  // TJ 数组：[ (a) -120 (b) <6869> ] TJ —— 间距 ≤-250 视为词间空格。
  const num = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)";
  const tokenRe = new RegExp([
    `\\/([A-Za-z0-9_+.-]+)\\s+(${num})\\s+Tf\\b`,
    `\\[((?:[^\\[\\]]|\\((?:\\\\.|[^\\\\()])*\\))*)\\]\\s*TJ\\b`,
    `(${num})\\s+(${num})\\s+(Td|TD)\\b`,
    `(?:${num}\\s+){4}(${num})\\s+(${num})\\s+Tm\\b`,
    `(${num})\\s+TL\\b`,
    `\\((?:\\\\.|[^\\\\()])*\\)\\s*(?:Tj|'|")`,
    `<([0-9a-fA-F\\s]+)>\\s*(?:Tj|'|")`,
    `\\bT\\*`, `\\bBT\\b`, `\\bET\\b`,
  ].join("|"), "g");
  for (const m of content.matchAll(tokenRe)) {
    const whole = m[0];
    if (m[1] !== undefined) {
      currentFont = m[1];
      const size = Math.abs(Number(m[2]));
      if (size > 0) fontSize = size;
      continue;
    }
    if (m[4] !== undefined) { // Td/TD：纵向移位换行，同行大横移空格
      const tx = Number(m[4]);
      const ty = Number(m[5]);
      if (!posKnown) { lineX = 0; lineY = 0; posKnown = true; }
      lineX += tx;
      lineY += ty;
      if (m[6] === "TD") leading = -ty;
      if (Math.abs(ty) > 0.01) pending = "\n";
      else if (tx > fontSize * 2 && pending !== "\n") pending = " ";
      continue;
    }
    if (m[7] !== undefined) { // Tm：绝对定位，y 变判换行
      const e = Number(m[7]);
      const f = Number(m[8]);
      lineX = e;
      lineY = f;
      posKnown = true;
      if (prevTextY === null) pending = "";
      else if (Math.abs(f - prevTextY) > Math.max(2, fontSize * 0.5)) pending = "\n";
      else pending = e > prevTextX + fontSize * 2 ? " " : "";
      continue;
    }
    if (m[9] !== undefined) { leading = Number(m[9]); continue; }
    if (whole === "T*") {
      if (posKnown) lineY -= leading || fontSize * 1.2;
      pending = "\n";
      continue;
    }
    if (whole === "BT") {
      lineX = 0;
      lineY = 0;
      posKnown = false;
      // 新文本对象默认另起一行；随后 Tm 同 y 会改判（见上）。
      if (out && !out.endsWith("\n")) pending = "\n";
      continue;
    }
    if (whole === "ET") continue;
    const nextLine = whole.endsWith("'") || whole.endsWith("\"");
    if (nextLine) pending = "\n"; // '/" 是先换行再绘制
    if (m[3] !== undefined) {
      let seg = "";
      const partRe = /\((?:\\.|[^\\()])*\)|<([0-9a-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g;
      for (const pm of (m[3] as string).matchAll(partRe)) {
        if (pm[2] !== undefined) {
          if (Number(pm[2]) <= -250 && seg && !seg.endsWith(" ")) seg += " ";
        } else if (pm[1] !== undefined) seg += decodeHx(pm[1]);
        else seg += decodeLit(pm[0].slice(1, -1));
      }
      appendText(seg);
      continue;
    }
    if (m[10] !== undefined) { appendText(decodeHx(m[10])); continue; }
    const lit = /^\(((?:\\.|[^\\()])*)\)/.exec(whole);
    if (lit) appendText(decodeLit(lit[1] as string));
  }
  // 第 198 批：带框线表格优先于分栏重排（框线是强证据）。
  const table = rebuildRuledTable(content, fragments, fontSize);
  if (table !== null) {
    stats.breaks = breaksBefore + table.rows - 1;
    stats.tables++;
    return table.text;
  }
  // 第 200 批：无框线表格（几何证据）次于带框线、优先于分栏。
  const borderless = rebuildBorderlessTable(fragments, fontSize);
  if (borderless !== null) {
    stats.breaks = breaksBefore + borderless.rows - 1;
    stats.tables++;
    stats.borderlessTables++;
    return borderless.text;
  }
  const reordered = reorderColumns(fragments, fontSize);
  if (reordered !== null) {
    stats.breaks = breaksBefore + fragments.length - 1;
    stats.columns = Math.max(stats.columns, reordered.columns);
    return reordered.text;
  }
  return out;
}

/** 第 196/197/201/208/210/211/338/339 批多栏判定：证据足才重排（逐栏
 *  自上而下、栏序左→右），否则返回 null 维持绘制顺序。判据：
 *  片段位置全知、无内嵌换行；x 起点按 ≥ max(60, 5 倍字号)
 *  的间隔切成 2–20 簇（21 簇以上不猜），每簇片段数/不同 y
 *  数 2–4 栏 ≥3、5–6 栏 ≥4、7–8 栏 ≥5、9–10 栏 ≥6、
 *  11–12 栏 ≥7、13–14 栏 ≥8、15–16 栏 ≥9、17–18 栏
 *  ≥10、19–20 栏 ≥11，簇内
 *  x 散布 ≤48 且小于相邻间隔、栏内 y
 *  随绘制单调不升；相邻栏 y 范围重叠；绘制顺序在栏间交错
 *  切换 ≥2×栏数−1 次（已是栏序绘制不重排）。 */
function reorderColumns(
  fragments: Array<{ text: string; x: number | null; y: number | null }>,
  fontSize: number,
): { text: string; columns: number } | null {
  if (fragments.length < 6) return null;
  if (fragments.some((f) => f.x === null || f.y === null || f.text.includes("\n"))) return null;
  const frags = fragments as Array<{ text: string; x: number; y: number }>;
  const minGap = Math.max(60, fontSize * 5);
  const xs = [...new Set(frags.map((f) => f.x))].sort((a, b) => a - b);
  // 按大间隔切簇：bounds 为簇间分界（相邻 x 中点），gaps 为间隔。
  const bounds: number[] = [];
  const gaps: number[] = [];
  for (let i = 1; i < xs.length; i++) {
    const g = (xs[i] as number) - (xs[i - 1] as number);
    if (g >= minGap) { bounds.push(((xs[i] as number) + (xs[i - 1] as number)) / 2); gaps.push(g); }
  }
  const colCount = bounds.length + 1;
  if (colCount < 2 || colCount > 20) return null;
  // 第 201/208/210/211/338/339 批：栏数越多每栏证据门槛越高
  // （5–6 栏 ≥4 行、7–8 栏 ≥5 行、9–10 栏 ≥6 行、11–12
  // 栏 ≥7 行、13–14 栏 ≥8 行、15–16 栏 ≥9 行、17–18
  // 栏 ≥10 行、19–20 栏 ≥11 行），窄栏短片段与表格/目录
  // 几何更易混同，证据不足不猜。
  const minRows = colCount >= 19 ? 11 : colCount >= 17 ? 10 : colCount >= 15 ? 9 : colCount >= 13 ? 8 : colCount >= 11 ? 7 : colCount >= 9 ? 6 : colCount >= 7 ? 5 : colCount >= 5 ? 4 : 3;
  if (frags.length < colCount * minRows) return null;
  const colOf = (x: number): number => bounds.filter((b) => x >= b).length;
  const cols: Array<typeof frags> = Array.from({ length: colCount }, () => []);
  for (const f of frags) (cols[colOf(f.x)] as typeof frags).push(f);
  for (let c = 0; c < colCount; c++) {
    const col = cols[c] as typeof frags;
    if (col.length < minRows) return null;
    const spread = Math.max(...col.map((f) => f.x)) - Math.min(...col.map((f) => f.x));
    const adjacent = [gaps[c - 1], gaps[c]].filter((g): g is number => g !== undefined);
    if (spread > 48 || adjacent.some((g) => spread >= g)) return null;
    const ys = [...new Set(col.map((f) => Math.round(f.y)))];
    if (ys.length < minRows) return null;
    for (let i = 1; i < col.length; i++) {
      if ((col[i] as { y: number }).y > (col[i - 1] as { y: number }).y + 2) return null;
    }
    if (c > 0) {
      const prev = cols[c - 1] as typeof frags;
      const overlap = Math.min(Math.max(...prev.map((f) => f.y)), Math.max(...col.map((f) => f.y)))
        - Math.max(Math.min(...prev.map((f) => f.y)), Math.min(...col.map((f) => f.y)));
      if (overlap <= 0) return null;
    }
  }
  let switches = 0;
  let prevCol = -1;
  for (const f of frags) {
    const c = colOf(f.x);
    if (prevCol !== -1 && c !== prevCol) switches++;
    prevCol = c;
  }
  if (switches < colCount * 2 - 1) return null;
  const byYDesc = (col: typeof frags): string[] =>
    col.map((f, i) => ({ f, i })).sort((a, b) => b.f.y - a.f.y || a.i - b.i).map(({ f }) => f.text);
  return { text: cols.flatMap(byYDesc).join("\n"), columns: colCount };
}

/** 第 198/199/202 批带框线表格重建：描边线段（m/l 与 re）围出
 *  网格（横线 ≥3 条不同 y、竖线 ≥2 条不同 x、横线跨度覆盖
 *  竖线区间、列数 1–8）且全部片段位置已知、无内嵌换行时，
 *  网格内片段按 y 聚类成行、竖线分界定列，输出制表符分隔
 *  行（空格保留、同格多片段空格拼接）；网格外片段整段在
 *  网格上方/下方时按行聚类拼在表前/表后（混排页）；与网格
 *  纵向重叠的侧边文本须成栏（同侧 ≥2 片段、≥2 个不同 y、
 *  x 散布 ≤48、与网格间隔 ≥12，左栏估宽不侵入网格）才按
 *  左栏→表→右栏拼，单个侧注/贴边/散布过大返回 null 不猜。
 *  无框线表格与多栏几何难区分，不冒充识别。 */
function rebuildRuledTable(
  content: string,
  fragments: Array<{ text: string; x: number | null; y: number | null }>,
  fontSize: number,
): { text: string; rows: number } | null {
  if (fragments.length < 4) return null;
  if (fragments.some((f) => f.x === null || f.y === null || f.text.includes("\n"))) return null;
  const frags = fragments as Array<{ text: string; x: number; y: number }>;
  const num = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)";
  const horiz: Array<{ y: number; x0: number; x1: number }> = [];
  const vert: Array<{ x: number; y0: number; y1: number }> = [];
  const seg = (x0: number, y0: number, x1: number, y1: number): void => {
    if (Math.abs(y1 - y0) <= 1 && Math.abs(x1 - x0) >= 60) {
      horiz.push({ y: (y0 + y1) / 2, x0: Math.min(x0, x1), x1: Math.max(x0, x1) });
    } else if (Math.abs(x1 - x0) <= 1 && Math.abs(y1 - y0) >= 24) {
      vert.push({ x: (x0 + x1) / 2, y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
    }
  };
  for (const m of content.matchAll(new RegExp(`(${num})\\s+(${num})\\s+m\\s+(${num})\\s+(${num})\\s+l\\b`, "g"))) {
    seg(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]));
  }
  for (const m of content.matchAll(new RegExp(`(${num})\\s+(${num})\\s+(${num})\\s+(${num})\\s+re\\b`, "g"))) {
    const x = Number(m[1]); const y = Number(m[2]);
    const w = Number(m[3]); const h = Number(m[4]);
    seg(x, y, x + w, y); seg(x, y + h, x + w, y + h);
    seg(x, y, x, y + h); seg(x + w, y, x + w, y + h);
  }
  const cluster = (vals: number[]): number[] => {
    const out: number[] = [];
    for (const v of [...vals].sort((a, b) => a - b)) {
      if (out.length === 0 || v - (out[out.length - 1] as number) > 2) out.push(v);
    }
    return out;
  };
  const hys = cluster(horiz.map((h) => h.y));
  const vxs = cluster(vert.map((v) => v.x));
  if (hys.length < 3 || vxs.length < 2 || vxs.length > 9) return null;
  const left = vxs[0] as number;
  const right = vxs[vxs.length - 1] as number;
  const bottom = hys[0] as number;
  const top = hys[hys.length - 1] as number;
  // 横线须大体覆盖竖线区间、竖线须大体覆盖横线区间，才算网格。
  const hCover = horiz.filter((h) => h.x0 <= left + 2 && h.x1 >= right - 2).length;
  const vCover = vert.filter((v) => v.y0 <= bottom + 2 && v.y1 >= top - 2).length;
  if (hCover < 3 || vCover < 2) return null;
  // 第 199 批混排页：网格内片段成表，网格外片段整段在网格
  // 上方（标题）或下方（脚注）的拼在表前/表后。第 202 批：
  // 与网格纵向重叠的侧边文本须成栏才认——同侧 ≥2 片段、
  // ≥2 个不同 y、x 起点散布 ≤48、与网格间隔 ≥12（左栏按
  // 估宽 0.6 字号/字核不侵入网格），按左栏→表→右栏拼；
  // 单个侧注、贴边或散布过大仍不猜。
  const inside = frags.filter((f) => f.x >= left - 2 && f.x < right
    && f.y >= bottom - fontSize && f.y <= top + 2);
  const outside = frags.filter((f) => !inside.includes(f));
  const side = outside.filter((f) => f.y >= bottom - fontSize && f.y <= top + 2);
  const sideLeft = side.filter((f) => f.x < left - 2);
  const sideRight = side.filter((f) => f.x >= right);
  if (sideLeft.length + sideRight.length !== side.length) return null;
  const sideColumnOk = (part: typeof frags, isLeft: boolean): boolean => {
    if (part.length === 0) return true;
    if (part.length < 2) return false;
    if (new Set(part.map((f) => Math.round(f.y))).size < 2) return false;
    const xs = part.map((f) => f.x);
    if (Math.max(...xs) - Math.min(...xs) > 48) return false;
    return isLeft
      ? part.every((f) => f.x + f.text.length * fontSize * 0.6 <= left - 12)
      : part.every((f) => f.x >= right + 12);
  };
  if (!sideColumnOk(sideLeft, true) || !sideColumnOk(sideRight, false)) return null;
  if (inside.length < 4) return null;
  const colOf = (x: number): number => {
    let c = 0;
    for (let i = 1; i < vxs.length - 1; i++) if (x >= (vxs[i] as number)) c = i;
    return c;
  };
  // 按 y 聚类成行（容差半个字号），行序自上而下。
  const tol = Math.max(2, fontSize * 0.5);
  const rows: Array<Array<{ text: string; x: number; y: number }>> = [];
  for (const f of [...inside].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.find((r) => Math.abs((r[0] as { y: number }).y - f.y) <= tol);
    if (row) row.push(f); else rows.push([f]);
  }
  if (rows.length < 2) return null;
  if (rows.filter((r) => new Set(r.map((f) => colOf(f.x))).size >= 2).length < 2) return null;
  const colCount = vxs.length - 1;
  const lines = rows.map((row) => {
    const cells: string[] = Array.from({ length: colCount }, () => "");
    for (const f of [...row].sort((a, b) => a.x - b.x)) {
      const c = colOf(f.x);
      cells[c] = cells[c] ? `${cells[c]} ${f.text}` : f.text;
    }
    return cells.join("\t");
  });
  // 网格外文本按 y 聚类成行（同行片段空格拼接），上方行在表
  // 前、下方行在表后，各自自上而下。
  const outsideLines = (part: typeof frags): string[] => {
    const grouped: Array<Array<{ text: string; x: number; y: number }>> = [];
    for (const f of [...part].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const row = grouped.find((r) => Math.abs((r[0] as { y: number }).y - f.y) <= tol);
      if (row) row.push(f); else grouped.push([f]);
    }
    return grouped.map((row) => [...row].sort((a, b) => a.x - b.x).map((f) => f.text).join(" "));
  };
  const all = [
    ...outsideLines(outside.filter((f) => f.y > top + 2)),
    ...outsideLines(sideLeft),
    ...lines,
    ...outsideLines(sideRight),
    ...outsideLines(outside.filter((f) => f.y < bottom - fontSize)),
  ];
  return { text: all.join("\n"), rows: all.length };
}

/** 第 200/207/209 批无框线表格重建：无描边网格时以行列几何为证据。
 * 判据（全满足才认，任一不合返回 null 不猜）：全部片段位置
 * 已知、无内嵌换行；按 y 聚类成行后存在唯一一段连续 ≥4 行
 * 的多片段行（其余多片段行段 <4 行，单片段行只作表前标题/
 * 表后脚注）；段内 x 起点按 ≥ max(48, 4 倍字号) 间隔聚成
 * 2–8 列、每列散布 ≤12（段落缩进的栏散布更大、不冒充）；每行片段分属不同列；单元格填充率
 * ≥70%、每列出现于 ≥60% 行、至少半数行占满全部列；单元格
 * 文本 ≤64 字（长文本栏不冒充表格）。第 207 批：恰 3 行的
 * 唯一多片段行段也可认，但证据更严——须 ≥3 列、每行满格
 * （填充率 100%）、每列散布 ≤4、单元格 ≤32 字、至少一列
 * ≥2 格为纯数值（与短行分栏几何同形，无数值列证据不足），
 * 且全文只有这一段多片段行；2 列/缺格/散布大/长单元格/
 * 无数值列/多段候选仍不猜。第 209 批：恰 2 行（表头+1 行
 * 数据）的唯一多片段行段也可认，门槛再抬一档——须 ≥4 列、
 * 每行满格、每列散布 ≤2、单元格 ≤24 字、首行无纯数值格
 * 且次行 ≥2 格纯数值（表头/数据形态）；3 列/缺格/散布大/
 * 长单元格/首行带数值/次行数值不足仍不猜。输出制表符分隔行，
 * 空位保留，标题/脚注行拼在表前/表后。 */
function rebuildBorderlessTable(
  fragments: Array<{ text: string; x: number | null; y: number | null }>,
  fontSize: number,
): { text: string; rows: number } | null {
  if (fragments.length < 6) return null;
  if (fragments.some((f) => f.x === null || f.y === null || f.text.includes("\n"))) return null;
  const frags = fragments as Array<{ text: string; x: number; y: number }>;
  const tol = Math.max(2, fontSize * 0.5);
  const rows: Array<Array<{ text: string; x: number; y: number }>> = [];
  for (const f of [...frags].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.find((r) => Math.abs((r[0] as { y: number }).y - f.y) <= tol);
    if (row) row.push(f); else rows.push([f]);
  }
  // 找连续多片段行段：唯一一段 ≥3 行才认（多段候选不猜）。
  const runs: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < rows.length;) {
    if ((rows[i] as typeof frags).length < 2) { i++; continue; }
    let j = i;
    while (j < rows.length && (rows[j] as typeof frags).length >= 2) j++;
    runs.push({ start: i, end: j });
    i = j;
  }
  const big = runs.filter((r) => r.end - r.start >= 4);
  // 第 207/209 批：无 ≥4 行段时，唯一一段恰 3 行或恰 2 行
  // 也可作候选，但走下方更严口径（strict，2 行为 twoRow
  // 再抬一档）；多段候选不猜。
  const strict = big.length === 0;
  const strictLen = strict && runs.length === 1
    ? (runs[0] as { start: number; end: number }).end
      - (runs[0] as { start: number; end: number }).start
    : 0;
  if (strict && strictLen !== 3 && strictLen !== 2) return null;
  const twoRow = strictLen === 2;
  if (!strict && big.length !== 1) return null;
  const run = (strict ? runs[0] : big[0]) as { start: number; end: number };
  const tableRows = rows.slice(run.start, run.end);
  const cells = tableRows.flat();
  if (cells.some((f) => f.text.length > (twoRow ? 24 : strict ? 32 : 64))) return null;
  const minGap = Math.max(48, fontSize * 4);
  const xs = [...new Set(cells.map((f) => f.x))].sort((a, b) => a - b);
  const bounds: number[] = [];
  for (let i = 1; i < xs.length; i++) {
    if ((xs[i] as number) - (xs[i - 1] as number) >= minGap) {
      bounds.push(((xs[i] as number) + (xs[i - 1] as number)) / 2);
    }
  }
  const colCount = bounds.length + 1;
  if (colCount < (twoRow ? 4 : strict ? 3 : 2) || colCount > 8) return null;
  const colOf = (x: number): number => bounds.filter((b) => x >= b).length;
  for (let c = 0; c < colCount; c++) {
    const colXs = cells.filter((f) => colOf(f.x) === c).map((f) => f.x);
    if (colXs.length === 0) return null;
    if (Math.max(...colXs) - Math.min(...colXs) > (twoRow ? 2 : strict ? 4 : 12)) return null;
    if (colXs.length < tableRows.length * (strict ? 1 : 0.6)) return null;
  }
  let filled = 0;
  let fullRows = 0;
  const lines: string[] = [];
  for (const row of tableRows) {
    const cols = row.map((f) => colOf(f.x));
    if (new Set(cols).size !== cols.length) return null;
    filled += cols.length;
    if (cols.length === colCount) fullRows++;
    const line: string[] = Array.from({ length: colCount }, () => "");
    for (const f of row) line[colOf(f.x)] = f.text;
    lines.push(line.join("\t"));
  }
  if (filled < tableRows.length * colCount * (strict ? 1 : 0.7)) return null;
  if (fullRows < (strict ? tableRows.length : tableRows.length / 2)) return null;
  // 第 207 批：3 行与短行分栏几何同形，须至少一列 ≥2 格纯
  // 数值才认表（全文本三栏维持分栏口径，batch197 守卫）。
  // 第 209 批：2 行须表头/数据形态——首行无纯数值格、次行
  // ≥2 格纯数值，两行数值或全文本都不认。
  if (strict) {
    const numeric = /^[+-]?[\d][\d.,]*%?$/;
    if (twoRow) {
      const headNumeric = (tableRows[0] as typeof frags)
        .filter((f) => numeric.test(f.text.trim())).length;
      const dataNumeric = (tableRows[1] as typeof frags)
        .filter((f) => numeric.test(f.text.trim())).length;
      if (headNumeric !== 0 || dataNumeric < 2) return null;
    }
    let hasNumericColumn = twoRow;
    for (let c = 0; !twoRow && c < colCount; c++) {
      const colCells = cells.filter((f) => colOf(f.x) === c);
      if (colCells.filter((f) => numeric.test(f.text.trim())).length >= 2) {
        hasNumericColumn = true;
        break;
      }
    }
    if (!hasNumericColumn) return null;
  }
  const outsideLine = (row: typeof frags): string =>
    [...row].sort((a, b) => a.x - b.x).map((f) => f.text).join(" ");
  const all = [
    ...rows.slice(0, run.start).map(outsideLine),
    ...lines,
    ...rows.slice(run.end).map(outsideLine),
  ];
  return { text: all.join("\n"), rows: all.length };
}

interface PdfObject {
  num: number;
  gen: number;
  dict: string;
  stream: string | null;
  pos: number;
  /** 压缩对象来源 ObjStm 对象号（第 193 批 xref type2 核对）。 */
  compressedFrom?: number;
}

interface CollectedObjects {
  objects: Map<number, PdfObject>;
  /** 对象清单（第 320 批，只列不修复）。 */
  inventory: PdfObjectInventory;
  objectStreams: number;
  compressedObjects: number;
  objectStreamFailures: number;
  xrefSections: number;
  xrefEntries: number;
  xrefFreeEntries: number;
  xrefMismatches: number;
  xrefOffsetShift: number;
  xrefRecoveredEntries: number;
  /** xref 逐段清单（第 321 批，只列不修复）。 */
  xrefSectionDetails: PdfXrefSectionDetail[];
  /** trailer /Info 对象号（第 193 批，定位标题/作者）。 */
  infoRef?: number;
  /** 最新 trailer /Size（第 255 批文件结构）。 */
  trailerSize?: number;
  /** 最新 trailer /ID 两段小写十六进制（第 255 批）。 */
  trailerId?: [string, string];
  /** 最新 trailer /Root 对象号（第 255 批）。 */
  rootObjectNum?: number;
  /** 最新 trailer 其余字段（第 276 批：/Info、/Prev、
   *  /XRefStm 与未识别键名，只列不应用）。 */
  infoObjectNum?: number;
  prevOffset?: number;
  xrefStmOffset?: number;
  trailerCustomKeys?: string[];
  /** 最新 trailer /Encrypt 值（第 256 批，引用或内联字典；
   *  无加密缺省）。 */
  encryptValue?: PdfValue;
  warnings: string[];
}

/** 第 192 批：展开一个 /ObjStm。流头 /N 对「对象号 偏移」，
 * 偏移相对 /First 处的正文区。形状/过滤器/上限任一不合返回
 * null 整流不展开（不部分展开冒充完整）。 */
function expandObjectStream(obj: PdfObject): Array<{ num: number; body: string }> | null {
  const filter = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(obj.dict)?.[1];
  if (filter && !/^\/?\[?\s*\/?FlateDecode\s*\]?$/.test(filter.replace(/\s+/g, " "))) return null;
  const predictor = /\/Predictor\s+(\d+)/.exec(obj.dict)?.[1];
  if (predictor && Number(predictor) !== 1) return null;
  const nRaw = /\/N\s+(\d+)/.exec(obj.dict)?.[1];
  const firstRaw = /\/First\s+(\d+)/.exec(obj.dict)?.[1];
  if (nRaw === undefined || firstRaw === undefined || obj.stream === null) return null;
  const n = Number(nRaw);
  const first = Number(firstRaw);
  if (!Number.isSafeInteger(n) || n > PDF_OBJSTM_MAX_PER_STREAM) return null;
  if (!Number.isSafeInteger(first) || first < 0 || first > obj.stream.length) return null;
  const header = obj.stream.slice(0, first).trim();
  const tokens = header ? header.split(/\s+/) : [];
  if (tokens.length !== n * 2 || tokens.some((t) => !/^\d+$/.test(t))) return null;
  const body = obj.stream.slice(first);
  const out: Array<{ num: number; body: string }> = [];
  let prevOffset = 0;
  for (let i = 0; i < n; i++) {
    const num = Number(tokens[i * 2]);
    const offset = Number(tokens[i * 2 + 1]);
    if (num <= 0 || offset < prevOffset || offset > body.length) return null;
    prevOffset = offset;
    const end = i + 1 < n ? Number(tokens[(i + 1) * 2 + 1]) : body.length;
    if (end < offset || end > body.length) return null;
    out.push({ num, body: body.slice(offset, end) });
  }
  return out;
}

interface XrefEntry { type: number; field2: number; field3: number }

interface XrefChain {
  entries: Map<number, XrefEntry>;
  /** 最终采用条目的来源段解析顺序（第 322 批，
   *  新段优先；对不上条目据此归属到段）。 */
  entrySection: Map<number, number>;
  /** 被覆盖条目（第 323 批：旧段同号被新段覆盖、
   *  补充段同号被主段覆盖、段内重复子段先到者被
   *  后到者覆盖；sectionOrder 为其所在段解析顺序，
   *  本身对不上时逐条定位到该段）。 */
  shadowedEntries: Array<{
    num: number; entry: XrefEntry; sectionOrder: number;
  }>;
  sections: number;
  /** 逐段清单（第 321 批，含读不出占位）。 */
  sectionDetails: PdfXrefSectionDetail[];
  infoRef?: number;
  trailerSize?: number;
  trailerId?: [string, string];
  rootObjectNum?: number;
  infoObjectNum?: number;
  prevOffset?: number;
  xrefStmOffset?: number;
  trailerCustomKeys?: string[];
  encryptValue?: PdfValue;
  warnings: string[];
}

/** 最新 trailer 其余字段（第 276 批，只列不应用）：/Info
 * 对象号、/Prev 与 /XRefStm 偏移原样、未识别键只列名
 * （已知键含 xref 流字典键）；形状不合明示警告不猜。 */
function parseTrailerExtras(
  dict: Map<string, PdfValue>,
  warnings: string[],
): {
  infoObjectNum?: number;
  prevOffset?: number;
  xrefStmOffset?: number;
  trailerCustomKeys?: string[];
} {
  const out: ReturnType<typeof parseTrailerExtras> = {};
  const info = dict.get("Info");
  if (info !== undefined) {
    if (info.kind === "ref") out.infoObjectNum = info.num;
    else warnings.push("trailer /Info 不是间接引用，信息字典对象号未读不猜");
  }
  for (const [key, field] of [["Prev", "prevOffset"],
    ["XRefStm", "xrefStmOffset"]] as const) {
    const v = dict.get(key);
    if (v === undefined) continue;
    if (v.kind === "number" && Number.isInteger(v.value) && v.value >= 0) {
      out[field] = v.value;
    } else {
      warnings.push(`trailer /${key} 不是非负整数，偏移未读不猜`);
    }
  }
  const known = new Set(["Size", "Prev", "Root", "Encrypt",
    "Info", "ID", "XRefStm", "Type", "W", "Index", "Filter",
    "DecodeParms", "Length", "DL"]);
  const custom = [...dict.keys()].filter((k) => !known.has(k));
  if (custom.length) {
    out.trailerCustomKeys = custom.slice(0, 100);
    if (custom.length > 100) {
      warnings.push("trailer 未识别键超过 100 个，已截断列示");
    }
  }
  return out;
}

/** 配平取 <<...>> dict（第 193 批 trailer/xref 流 dict）。 */
function balancedDict(text: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i + 1 < text.length; i++) {
    if (text.startsWith("<<", i)) { depth++; i++; }
    else if (text.startsWith(">>", i)) {
      depth--; i++;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return null;
}

function dictInt(dict: string, key: string): number | undefined {
  const v = new RegExp(`/${key}\\s+(\\d+)`).exec(dict)?.[1];
  return v === undefined ? undefined : Number(v);
}

function dictRef(dict: string, key: string): number | undefined {
  const v = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict)?.[1];
  return v === undefined ? undefined : Number(v);
}

/** trailer /ID 两段字符串（第 255 批）：十六进制或字面量
 *  形态都认，统一转小写十六进制；无 /ID 返回空对象，
 *  有而形状不合（非两段字符串/空段/超长）标 bad 不猜。 */
function parseTrailerId(dict: string): { id?: [string, string]; bad?: boolean } {
  const start = /\/ID\s*\[/.exec(dict);
  if (!start) return {};
  let pos = start.index + start[0].length;
  const parts: string[] = [];
  for (let n = 0; n < 2; n++) {
    while (pos < dict.length && /\s/.test(dict[pos] as string)) pos++;
    if (dict[pos] === "<" && dict[pos + 1] !== "<") {
      const end = dict.indexOf(">", pos);
      if (end < 0) return { bad: true };
      const hex = dict.slice(pos + 1, end).replace(/\s+/g, "");
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length > 512) return { bad: true };
      parts.push((hex.length % 2 ? hex + "0" : hex).toLowerCase());
      pos = end + 1;
    } else if (dict[pos] === "(") {
      let depth = 1;
      let raw = "";
      pos++;
      while (pos < dict.length && depth > 0) {
        const ch = dict[pos] as string;
        if (ch === "\\" && pos + 1 < dict.length) { raw += ch + dict[pos + 1]; pos += 2; continue; }
        if (ch === "(") depth++;
        else if (ch === ")") { depth--; if (depth === 0) { pos++; break; } }
        raw += ch;
        pos++;
      }
      if (depth !== 0) return { bad: true };
      const bytes = decodeLiteral(raw);
      if (!bytes || bytes.length > 256) return { bad: true };
      parts.push([...bytes].map((c) =>
        c.charCodeAt(0).toString(16).padStart(2, "0")).join(""));
    } else return { bad: true };
  }
  while (pos < dict.length && /\s/.test(dict[pos] as string)) pos++;
  if (dict[pos] !== "]") return { bad: true };
  return { id: [parts[0] as string, parts[1] as string] };
}

/** xref 流 predictor 解码（第 193 批）：PNG 10-15 逐行过滤字节、
 * TIFF 2 按列差分；Colors/BitsPerComponent 非 1/8 不猜返回 null。 */
function decodePredictor(data: Buffer, dict: string): Buffer | null {
  const predictor = dictInt(dict, "Predictor") ?? 1;
  if (predictor === 1) return data;
  const columns = dictInt(dict, "Columns") ?? 1;
  const colors = dictInt(dict, "Colors") ?? 1;
  const bpc = dictInt(dict, "BitsPerComponent") ?? 8;
  if (colors !== 1 || bpc !== 8 || columns <= 0 || columns > 65536) return null;
  if (predictor === 2) {
    if (data.length % columns !== 0) return null;
    const out = Buffer.from(data);
    for (let r = 0; r < out.length; r += columns) {
      for (let c = 1; c < columns; c++) {
        out[r + c] = ((out[r + c] as number) + (out[r + c - 1] as number)) & 0xff;
      }
    }
    return out;
  }
  if (predictor < 10 || predictor > 15) return null;
  const rowLen = columns + 1;
  if (data.length % rowLen !== 0) return null;
  const out = Buffer.alloc((data.length / rowLen) * columns);
  let prev = Buffer.alloc(columns);
  for (let r = 0; r < data.length / rowLen; r++) {
    const filter = data[r * rowLen] as number;
    const row = Buffer.from(data.subarray(r * rowLen + 1, (r + 1) * rowLen));
    for (let c = 0; c < columns; c++) {
      const left = c > 0 ? (row[c - 1] as number) : 0;
      const up = prev[c] as number;
      const upLeft = c > 0 ? (prev[c - 1] as number) : 0;
      let v = row[c] as number;
      if (filter === 0) { /* None */ }
      else if (filter === 1) v = (v + left) & 0xff;
      else if (filter === 2) v = (v + up) & 0xff;
      else if (filter === 3) v = (v + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        v = (v + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 0xff;
      } else return null;
      row[c] = v;
    }
    row.copy(out, r * columns);
    prev = row;
  }
  return out;
}

/** 解析一段 xref（表或流，第 193 批）。形状不合返回 null。
 *  第 321 批带段形态/子段区间//W/流对象号供逐段清单；
 *  第 323 批段内重复子段先到者记 shadowedWithin
 *  （后到者胜口径不变），本身对不上时逐条定位。 */
function parseXrefSection(
  latin: string,
  offset: number,
  byPos: Map<number, PdfObject>,
): {
  entries: Map<number, XrefEntry>;
  shadowedWithin: Array<{ num: number; entry: XrefEntry }>;
  dict: string;
  kind: "table" | "stream";
  subsections: Array<{ first: number; count: number }>;
  widths?: [number, number, number];
  objectNum?: number;
} | null {
  if (offset < 0 || offset >= latin.length) return null;
  const entries = new Map<number, XrefEntry>();
  const shadowedWithin: Array<{ num: number; entry: XrefEntry }> = [];
  const setEntry = (num: number, entry: XrefEntry): void => {
    const prev = entries.get(num);
    if (prev) shadowedWithin.push({ num, entry: prev });
    entries.set(num, entry);
  };
  const subsections: Array<{ first: number; count: number }> = [];
  if (latin.startsWith("xref", offset) && !/[A-Za-z]/.test(latin[offset + 4] ?? "")) {
    let pos = offset + 4;
    for (;;) {
      const rest = latin.slice(pos);
      const ws = /^\s+/.exec(rest)?.[0].length ?? 0;
      pos += ws;
      if (latin.startsWith("trailer", pos)) {
        const open = latin.indexOf("<<", pos);
        if (open < 0) return null;
        const dict = balancedDict(latin, open);
        return dict
          ? { entries, shadowedWithin, dict, kind: "table", subsections }
          : null;
      }
      const sub = /^(\d+)\s+(\d+)[ \t]*\r?\n/.exec(latin.slice(pos));
      if (!sub) return null;
      const first = Number(sub[1]);
      const count = Number(sub[2]);
      subsections.push({ first, count });
      if (count > PDF_XREF_MAX_ENTRIES || entries.size + count > PDF_XREF_MAX_ENTRIES) return null;
      pos += sub[0].length;
      for (let i = 0; i < count; i++) {
        const line = /^(\d+)\s+(\d+)\s+([nf])\b[ \t]*\r?\n?/.exec(latin.slice(pos));
        if (!line) return null;
        pos += line[0].length;
        setEntry(first + i, {
          type: line[3] === "n" ? 1 : 0,
          field2: Number(line[1]),
          field3: Number(line[2]),
        });
      }
    }
  }
  // xref 流：offset 处须是 /Type /XRef 对象。
  const obj = byPos.get(offset);
  if (!obj || !/\/Type\s*\/XRef\b/.test(obj.dict) || obj.stream === null) return null;
  const wRaw = /\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(obj.dict);
  if (!wRaw) return null;
  const widths = [Number(wRaw[1]), Number(wRaw[2]), Number(wRaw[3])];
  if (widths.some((w) => w > 8) || widths[1] === 0) return null;
  const entrySize = (widths[0] as number) + (widths[1] as number) + (widths[2] as number);
  if (entrySize <= 0) return null;
  const size = dictInt(obj.dict, "Size");
  if (size === undefined || size > PDF_XREF_MAX_ENTRIES) return null;
  let index: Array<[number, number]> = [[0, size]];
  const indexRaw = /\/Index\s*\[([^\]]*)\]/.exec(obj.dict)?.[1];
  if (indexRaw !== undefined) {
    const nums = indexRaw.trim() ? indexRaw.trim().split(/\s+/).map(Number) : [];
    if (nums.length % 2 !== 0 || nums.some((n) => !Number.isSafeInteger(n) || n < 0)) return null;
    index = [];
    for (let i = 0; i < nums.length; i += 2) index.push([nums[i] as number, nums[i + 1] as number]);
  }
  const total = index.reduce((s, [, c]) => s + c, 0);
  if (total > PDF_XREF_MAX_ENTRIES) return null;
  const filter = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(obj.dict)?.[1];
  if (filter && !/^\/?\[?\s*\/?FlateDecode\s*\]?$/.test(filter.replace(/\s+/g, " "))) return null;
  const data = decodePredictor(Buffer.from(obj.stream, "latin1"), obj.dict);
  if (!data || data.length < total * entrySize) return null;
  let p = 0;
  const readField = (w: number): number => {
    let v = 0;
    for (let i = 0; i < w; i++) v = v * 256 + (data[p++] as number);
    return v;
  };
  for (const [first, count] of index) {
    for (let i = 0; i < count; i++) {
      const type = widths[0] === 0 ? 1 : readField(widths[0] as number);
      const field2 = readField(widths[1] as number);
      const field3 = readField(widths[2] as number);
      if (type !== 0 && type !== 1 && type !== 2) return null;
      setEntry(first + i, { type, field2, field3 });
    }
  }
  return {
    entries, shadowedWithin, dict: obj.dict, kind: "stream",
    subsections: index.map(([first, count]) => ({ first, count })),
    widths: widths as [number, number, number],
    objectNum: obj.num,
  };
}

/** 最后一个 startxref 值（第 194 批平移修复候选推导用）。 */
function lastStartxref(latin: string): number | undefined {
  let start: number | undefined;
  for (const m of latin.matchAll(/startxref\s+(\d+)/g)) start = Number(m[1]);
  return start;
}

/** 沿 startxref 解析 xref 链（第 193 批）：新段优先、/Prev 向旧、
 * 混合文件 /XRefStm 补充段不覆盖主表。无 startxref 返回 null
 * 无警告；首段坏返回 null 带警告（调用方回退扫描）。
 * 第 194 批：shift 为整体平移量，startxref//Prev//XRefStm
 * 三处段偏移一并加 shift（条目偏移由选择侧同加）。 */
function parseXrefChain(latin: string, byPos: Map<number, PdfObject>, shift = 0): XrefChain | null {
  const startRaw = lastStartxref(latin);
  if (startRaw === undefined) return null;
  const start = startRaw + shift;
  const warnings: string[] = [];
  const entries = new Map<number, XrefEntry>();
  const entrySection = new Map<number, number>();
  // 第 323 批：被覆盖条目逐条留存（所在段顺序），
  // 本身对不上时定位到该段，不计入最终对不上总数。
  const shadowedEntries: XrefChain["shadowedEntries"] = [];
  // 第 322 批：visited 记偏移→首次解析顺序，成环占位
  // 据此指出与哪一段重复。
  const visited = new Map<number, number>();
  const sectionDetails: PdfXrefSectionDetail[] = [];
  // 第 321 批：逐段清单。声明偏移=实际偏移-shift，
  // 与实际不同（整体平移修复）才列；子段清单上限
  // 100 个超限明示，条目分类按段内去重后计数。
  const pushDetail = (
    section: ReturnType<typeof parseXrefSection>,
    offset: number,
    supplement: boolean,
    stopped?: "cycle" | "section-limit",
    duplicateOfOrder?: number,
  ): void => {
    const detail: PdfXrefSectionDetail = {
      order: sectionDetails.length + 1,
      offset,
      ...(shift !== 0 ? { declaredOffset: offset - shift } : {}),
      kind: section ? section.kind : (stopped ?? "unreadable"),
      ...(duplicateOfOrder !== undefined ? { duplicateOfOrder } : {}),
      ...(supplement ? { supplement: true as const } : {}),
      ...(section?.objectNum !== undefined
        ? { objectNum: section.objectNum } : {}),
      entryCount: section ? section.entries.size : 0,
      freeEntries: 0, inUseEntries: 0, compressedEntries: 0,
      subsectionCount: section ? section.subsections.length : 0,
      subsections: section ? section.subsections.slice(0, 100) : [],
      ...(section?.widths ? { widths: section.widths } : {}),
    };
    if (section) {
      for (const e of section.entries.values()) {
        if (e.type === 0) detail.freeEntries++;
        else if (e.type === 2) detail.compressedEntries++;
        else detail.inUseEntries++;
      }
      if (section.subsections.length > 100) {
        warnings.push(
          `xref 第 ${detail.order} 段子段 ${section.subsections.length} 个，清单只列前 100 个`);
      }
      const size = dictInt(section.dict, "Size");
      if (size !== undefined) detail.trailerSize = size;
      const prev = dictInt(section.dict, "Prev");
      if (prev !== undefined) detail.prevOffset = prev;
      const stm = dictInt(section.dict, "XRefStm");
      if (stm !== undefined) detail.xrefStmOffset = stm;
      const root = dictRef(section.dict, "Root");
      if (root !== undefined) detail.rootObjectNum = root;
      const info = dictRef(section.dict, "Info");
      if (info !== undefined) detail.infoObjectNum = info;
    }
    sectionDetails.push(detail);
  };
  // 第 323 批：吸收一段条目（pushDetail 后调用，
  // sectionDetails.length 即本段顺序）。段内先到者与
  // 同号已被新段采用者都记被覆盖，新段优先口径不变。
  const absorb = (
    section: NonNullable<ReturnType<typeof parseXrefSection>>,
  ): void => {
    const order = sectionDetails.length;
    for (const s of section.shadowedWithin) {
      shadowedEntries.push({ ...s, sectionOrder: order });
    }
    for (const [num, e] of section.entries) {
      if (!entries.has(num)) {
        entries.set(num, e);
        entrySection.set(num, order);
      } else {
        shadowedEntries.push({ num, entry: e, sectionOrder: order });
      }
    }
  };
  let sections = 0;
  let infoRef: number | undefined;
  let trailerSize: number | undefined;
  let trailerId: [string, string] | undefined;
  let rootObjectNum: number | undefined;
  let trailerExtras: ReturnType<typeof parseTrailerExtras> = {};
  let encryptValue: PdfValue | undefined;
  let offset: number | undefined = start;
  let first = true;
  while (offset !== undefined) {
    // 第 322 批：成环/段数超上限留占位定位（此前只警告，
    // 停在哪一段无从定位），警告文案不变。
    if (visited.has(offset)) {
      pushDetail(null, offset, false, "cycle", visited.get(offset));
      warnings.push("xref 链成环或段数超上限，旧段未继续解析");
      break;
    }
    if (sections >= PDF_XREF_MAX_SECTIONS) {
      pushDetail(null, offset, false, "section-limit");
      warnings.push("xref 链成环或段数超上限，旧段未继续解析");
      break;
    }
    visited.set(offset, sectionDetails.length + 1);
    const section = parseXrefSection(latin, offset, byPos);
    if (!section) {
      pushDetail(null, offset, false);
      if (first) {
        warnings.push("startxref 指向的 xref 段未能解析，回退全文件扫描对象");
        return {
          entries: new Map(), entrySection: new Map(),
          shadowedEntries: [],
          sections: 0, sectionDetails, warnings,
        };
      }
      warnings.push("xref 链旧段未能解析，旧段独有对象可能漏读");
      break;
    }
    if (first) {
      // 第 255 批：最新 trailer 的 /Size、/ID、/Root 只认
      // 首段（增量更新后旧段 trailer 已被取代，不混列）。
      trailerSize = dictInt(section.dict, "Size");
      rootObjectNum = dictRef(section.dict, "Root");
      // 第 256 批：/Encrypt 只认最新 trailer（首段），旧段
      // 已被增量更新取代、不混列；正文提及不算加密。
      const trailerDict = parsePdfValue(section.dict);
      if (trailerDict?.kind === "dict") {
        encryptValue = trailerDict.entries.get("Encrypt");
        // 第 276 批：最新 trailer 其余字段同认首段。
        trailerExtras = parseTrailerExtras(trailerDict.entries, warnings);
      }
      const parsedId = parseTrailerId(section.dict);
      if (parsedId.id) trailerId = parsedId.id;
      else if (parsedId.bad) {
        warnings.push("trailer /ID 形状不合（须两段字符串），文件标识未读");
      }
    }
    first = false;
    sections++;
    pushDetail(section, offset, false);
    absorb(section);
    if (infoRef === undefined) infoRef = dictRef(section.dict, "Info");
    const xrefStmRaw = dictInt(section.dict, "XRefStm");
    const xrefStm = xrefStmRaw === undefined ? undefined : xrefStmRaw + shift;
    if (xrefStm !== undefined && visited.has(xrefStm)) {
      // 第 322 批：补充段与已解析段重复此前静默跳过，
      // 现留成环占位并明示。
      pushDetail(null, xrefStm, true, "cycle", visited.get(xrefStm));
      warnings.push(
        "混合文件 /XRefStm 补充段与已解析段偏移重复，未继续解析");
    } else if (xrefStm !== undefined
      && sections >= PDF_XREF_MAX_SECTIONS) {
      pushDetail(null, xrefStm, true, "section-limit");
      warnings.push(
        "混合文件 /XRefStm 补充段因段数超上限未继续解析");
    } else if (xrefStm !== undefined) {
      visited.set(xrefStm, sectionDetails.length + 1);
      const supplement = parseXrefSection(latin, xrefStm, byPos);
      pushDetail(supplement, xrefStm, true);
      if (supplement) {
        sections++;
        absorb(supplement);
      } else warnings.push("混合文件 /XRefStm 补充段未能解析，压缩对象可能漏读");
    }
    if (entries.size > PDF_XREF_MAX_ENTRIES) {
      warnings.push("xref 条目超过上限，回退全文件扫描对象");
      return {
        entries: new Map(), entrySection: new Map(),
        shadowedEntries: [],
        sections: 0, sectionDetails, warnings,
      };
    }
    const prevRaw = dictInt(section.dict, "Prev");
    offset = prevRaw === undefined ? undefined : prevRaw + shift;
  }
  const chain: XrefChain = {
    entries, entrySection, shadowedEntries,
    sections, sectionDetails, warnings,
  };
  if (infoRef !== undefined) chain.infoRef = infoRef;
  if (trailerSize !== undefined) chain.trailerSize = trailerSize;
  if (trailerId !== undefined) chain.trailerId = trailerId;
  if (rootObjectNum !== undefined) chain.rootObjectNum = rootObjectNum;
  Object.assign(chain, trailerExtras);
  if (encryptValue !== undefined) chain.encryptValue = encryptValue;
  return chain;
}

interface XrefSelection {
  selected: Map<number, PdfObject>;
  matched: number;
  wanted: number;
  mismatches: number;
}

/** 按 xref 条目选现行对象（第 193 批，194 批抽出供平移试算）：
 * type1 认 field2+shift 偏移处出现（对象号/世代须对上），
 * type2 认条目指定 ObjStm 现行出现展开出的第 field3 个，
 * free 不计 wanted。shift 为整体平移修复量（默认 0）。 */
function selectByXref(
  xref: XrefChain,
  occurrences: PdfObject[],
  byPos: Map<number, PdfObject>,
  expansions: Map<number, PdfObject[] | null>,
  shift = 0,
): XrefSelection {
  const selected = new Map<number, PdfObject>();
  let matched = 0;
  let wanted = 0;
  let mismatches = 0;
  for (const [num, e] of xref.entries) {
    if (e.type === 0) continue;
    wanted++;
    if (e.type === 1) {
      const occ = byPos.get(e.field2 + shift);
      if (occ && occ.num === num && occ.gen === e.field3) { selected.set(num, occ); matched++; }
      else mismatches++;
    } else {
      const stmEntry = xref.entries.get(e.field2);
      const stmOcc = stmEntry?.type === 1
        ? byPos.get(stmEntry.field2 + shift)
        : [...occurrences].reverse().find((o) => o.num === e.field2);
      const list = stmOcc ? expansions.get(stmOcc.pos) : undefined;
      const hit = list?.[e.field3];
      if (hit && hit.num === num && hit.compressedFrom === e.field2) { selected.set(num, hit); matched++; }
      else mismatches++;
    }
  }
  return { selected, matched, wanted, mismatches };
}

/** 容器栈（第 332 批）：种类/起始位置各存一条紧凑
 * 类型数组（Uint8/Int32，容量翻倍），深度不再封顶
 * 1000——此前超深只计数，最内层种类按栈顶近似，
 * 超深处不配对关闭符还会误减深度（1001 层数组后
 * 一个 >> 被当成关数组），容器内字样种类/深度与
 * 体边界回退候选深度都可能报错。内存与输入同阶
 * （每层 5 字节），不配对关闭符不弹错容器。 */
class PdfContainerStack {
  private kinds = new Uint8Array(64);
  private starts = new Int32Array(64);
  depth = 0;
  push(kind: "dictionary" | "array", start: number): void {
    if (this.depth === this.kinds.length) {
      const kinds = new Uint8Array(this.kinds.length * 2);
      kinds.set(this.kinds); this.kinds = kinds;
      const starts = new Int32Array(this.starts.length * 2);
      starts.set(this.starts); this.starts = starts;
    }
    this.kinds[this.depth] = kind === "dictionary" ? 1 : 2;
    this.starts[this.depth] = start;
    this.depth++;
  }
  /** 栈顶种类与本种关闭符配对才弹，返回是否弹了。 */
  popIf(kind: "dictionary" | "array"): boolean {
    if (this.depth === 0) return false;
    if (this.kinds[this.depth - 1] !== (kind === "dictionary" ? 1 : 2)) {
      return false;
    }
    this.depth--;
    return true;
  }
  get topKind(): "dictionary" | "array" {
    return this.kinds[this.depth - 1] === 1 ? "dictionary" : "array";
  }
  get topStart(): number {
    return this.starts[this.depth - 1] as number;
  }
  clear(): void { this.depth = 0; }
}

/** 对象体边界（第 327 批词法定位，第 329 批容器感知）：
 * 从 obj 关键字后词法扫描，找容器外首个 stream（须后
 * 跟换行）或 endobj——字典字符串/注释/名称内同字样
 * 不算（此前按子串定位，/Title (endobj) 会截断字典、
 * (stream\n) 会误认流），字典/数组容器内裸同字样也
 * 不算（此前 /A[stream\n] 误认流、/A[endobj] 截断
 * 字典，其后键整批丢失）。容器内裸词只记首个回退
 * 候选：容器正常关闭后顶层词胜出；不平衡容器（缺
 * >>/]）遇 trailer/xref/startxref/下一 `N G obj`
 * 或文件尾时回退候选即真边界，不吞后续真对象。
 * 第 330 批：回退候选带记录时深度，容器关闭到该
 * 深度以下说明候选所在容器已平衡关闭，撤销候选
 * （此前平衡容器内裸词的候选残留，后续另一不平衡
 * 容器遇结构词/文件尾时会被误认作边界，截断字典
 * 或误认流）；撤销后后续容器内裸词可重新记候选。
 * 缺 endobj 时体止于 trailer/xref/startxref/下一
 * 对象头（endObjIdx 记该处），都没有返回 -1/-1
 * （体到文件尾）。 */
function pdfBodyBoundary(
  latin: string, bodyStart: number,
): { streamIdx: number; endObjIdx: number } {
  let pos = bodyStart;
  let mode: "normal" | "string" | "comment" | "hex" = "normal";
  let depth = 0;
  // 第 329 批：容器栈（口径同第 328 批 advanceLex，
  // 不配对关闭符不弹错容器；第 332 批深度不再封顶）
  // 与容器内首个裸 stream/endobj 回退候选。
  const containerStack = new PdfContainerStack();
  let fallback: {
    streamIdx: number; endObjIdx: number; depth: number;
  } | null = null;
  // 容器内结构词/下一对象头先记待定体尾：容器随后
  // 关闭到其深度以下说明只是平衡容器内裸字样，撤销；
  // 到文件尾仍未关闭说明容器不平衡/缺 endobj，体
  // 止于待定处（第 327 批平衡字典内裸 obj 字样守卫）。
  let pending: { endIdx: number; depth: number } | null = null;
  const containerDepth = (): number => containerStack.depth;
  const inContainer = (): boolean => containerDepth() > 0;
  const afterPop = (): void => {
    if (pending && containerDepth() < pending.depth) pending = null;
    // 第 330 批：候选所在容器已平衡关闭，撤销残留候选。
    if (fallback && containerDepth() < fallback.depth) fallback = null;
  };
  const normalRe = /[%(/<>\[\]A-Za-z]/g;
  const stringRe = /[()\\]/g;
  const tokenRe = /[^\s()<>[\]{}/%]+/y;
  while (pos < latin.length) {
    if (mode === "string") {
      stringRe.lastIndex = pos;
      const m = stringRe.exec(latin);
      if (!m) break;
      if (m[0] === "\\") pos = m.index + 2;
      else if (m[0] === "(") { depth++; pos = m.index + 1; }
      else {
        depth--;
        pos = m.index + 1;
        if (depth === 0) mode = "normal";
      }
      continue;
    }
    if (mode === "comment") {
      const nl = /[\r\n]/.exec(latin.slice(pos));
      if (!nl) break;
      pos = pos + nl.index + 1;
      mode = "normal";
      continue;
    }
    if (mode === "hex") {
      const gt = latin.indexOf(">", pos);
      if (gt < 0) break;
      pos = gt + 1;
      mode = "normal";
      continue;
    }
    normalRe.lastIndex = pos;
    const m = normalRe.exec(latin);
    if (!m) break;
    const c = m[0];
    if (c === "%") { mode = "comment"; pos = m.index + 1; continue; }
    if (c === "(") { mode = "string"; depth = 1; pos = m.index + 1; continue; }
    if (c === "<") {
      if (latin[m.index + 1] === "<") {
        containerStack.push("dictionary", m.index);
        pos = m.index + 2;
      } else { mode = "hex"; pos = m.index + 1; }
      continue;
    }
    if (c === ">") {
      if (latin[m.index + 1] === ">") {
        containerStack.popIf("dictionary");
        afterPop();
        pos = m.index + 2;
      } else pos = m.index + 1;
      continue;
    }
    if (c === "[") {
      containerStack.push("array", m.index);
      pos = m.index + 1;
      continue;
    }
    if (c === "]") {
      containerStack.popIf("array");
      afterPop();
      pos = m.index + 1;
      continue;
    }
    // 名称（/ 起）整 token 跳过，/stream、/endobj 不算关键字；
    // 裸词整 token 读，stream/endobj 须独立成词（前一字符
    // 不是字母/数字/连字符，如 octet-stream、9endobj 不算）。
    tokenRe.lastIndex = c === "/" ? m.index + 1 : m.index;
    const tok = tokenRe.exec(latin);
    const word = tok ? tok[0] : "";
    pos = (c === "/" ? m.index + 1 : m.index) + word.length;
    if (c === "/") continue;
    const prev = m.index > 0 ? latin[m.index - 1] as string : "";
    if (/[A-Za-z0-9-]/.test(prev)) continue;
    const isStream = word === "stream"
      && (latin[pos] === "\r" || latin[pos] === "\n");
    if (isStream || word === "endobj") {
      const hit = isStream
        ? { streamIdx: m.index, endObjIdx: -1 }
        : { streamIdx: -1, endObjIdx: m.index };
      if (!inContainer()) return hit;
      // 容器内裸词先记回退候选（带深度，见 afterPop），
      // 容器关闭后顶层词胜出。
      fallback ??= { ...hit, depth: containerDepth() };
      continue;
    }
    // 结构词/下一对象头：顶层出现说明本对象缺
    // endobj，体止于此处不吞后续真对象/trailer；
    // 容器内出现先记待定（见 pending 注释），已有
    // 回退候选且无待定时认候选（不平衡字典的
    // stream/endobj 是真边界）。容器内裸 `N G obj`
    // 已另列 containerEmbedded（第 328 批）。
    if (word === "trailer" || word === "xref"
      || word === "startxref") {
      if (!inContainer()) {
        return { streamIdx: -1, endObjIdx: m.index };
      }
      if (fallback && !pending) {
        return {
          streamIdx: fallback.streamIdx, endObjIdx: fallback.endObjIdx,
        };
      }
      pending ??= { endIdx: m.index, depth: containerDepth() };
      continue;
    }
    if (word === "obj") {
      const lookFrom = Math.max(bodyStart, m.index - 40);
      const head = /(\d+)\s+(\d+)\s+$/.exec(
        latin.slice(lookFrom, m.index));
      if (head) {
        const headerStart = m.index - (head[0] as string).length;
        if (!inContainer()) {
          return { streamIdx: -1, endObjIdx: headerStart };
        }
        if (fallback && !pending) {
          return {
            streamIdx: fallback.streamIdx, endObjIdx: fallback.endObjIdx,
          };
        }
        pending ??= { endIdx: headerStart, depth: containerDepth() };
        continue;
      }
    }
  }
  // 待定未撤销说明容器始终未关闭，体止于待定处；
  // 否则文件尾仍在容器内回退候选即真边界，容器已
  // 关闭只是缺 endobj，体到文件尾。
  if (pending) return { streamIdx: -1, endObjIdx: pending.endIdx };
  if (inContainer() && fallback) {
    return {
      streamIdx: fallback.streamIdx, endObjIdx: fallback.endObjIdx,
    };
  }
  return { streamIdx: -1, endObjIdx: -1 };
}

/** 收集对象（第 192/193 批）：先扫全部出现并展开 ObjStm，
 * 有可用 xref 时按条目选现行对象（free/未登记/被取代排除），
 * 否则同号按文件位置后到者胜。压缩对象无流，dict 即正文。 */
function collectPdfObjects(latin: string): CollectedObjects {
  const occurrences: PdfObject[] = [];
  // 第 326 批：已接受对象的流数据区间。落在区间内的
  // `N G obj` 字样属流内容（如内容流文本、附件字节），
  // 不是对象出现——此前按全文件扫描多计，扫描回退时
  // 还可能被选成现行对象。区间终点认首个 endstream；
  // /Length（直接整数或间接引用，第 331 批）与其后的
  // endstream 对得上时认 /Length 终点（流内含 endstream
  // 字样不提前截断区间，假长度不吞后续真对象）。
  const streamSpans: Array<{ start: number; end: number; ownerNum: number }> = [];
  const streamEmbedded: PdfStreamEmbeddedOccurrence[] = [];
  // 第 327 批：非流区域词法状态。字面字符串（嵌套/转义）、
  // 注释、十六进制字符串、名称/裸词 token 内的 `N G obj`
  // 字样属词法内容（如 /Title (see 9 0 obj)、% 注释），
  // 不是对象出现——此前多计，扫描回退时高代号字样还可能
  // 被选成现行对象。扫描器随字样位置单调推进，流数据
  // 区间整段跳过不词法化（流内字样归 streamEmbedded）。
  const lexicalEmbedded: PdfLexicalEmbeddedOccurrence[] = [];
  // 第 328 批：字典/数组容器栈。`<< >>`/`[ ]` 内的裸
  // `N G obj` 字样不是对象出现（obj 只在顶层合法）——
  // 此前多计，扫描回退时高代号字样还可能被选成现行
  // 对象。不平衡容器不吞后续真对象：裸词 endobj/
  // trailer/xref/startxref 或后跟换行的 stream 出现时
  // 整栈重置（这些词在容器内本就不合法，出现即说明
  // 容器已坏/已结束）；流数据区间跳过后同样重置。
  // 第 332 批：深度不再封顶（紧凑类型数组栈），
  // 最内层种类/深度/起始位置超深也精确。
  const containerEmbedded: PdfContainerEmbeddedOccurrence[] = [];
  const containerStack = new PdfContainerStack();
  const objectRegions: Array<{ start: number; end: number; num: number }> = [];
  let lexPos = 0;
  let lexMode: "normal" | "string" | "comment" | "hex"
    | "name" | "word" = "normal";
  let lexDepth = 0;
  let lexSpanStart = -1;
  let lexTokenEnd = -1;
  let lexSpanIdx = 0;
  const lexNormalRe = /[%(/<>\[\]A-Za-z]/g;
  const lexStringRe = /[()\\]/g;
  const lexTokenRe = /[^\s()<>[\]{}/%]+/y;
  const advanceLex = (to: number): void => {
    while (lexPos < to) {
      while (lexSpanIdx < streamSpans.length
        && (streamSpans[lexSpanIdx] as { end: number }).end <= lexPos) {
        lexSpanIdx++;
      }
      const span = streamSpans[lexSpanIdx];
      if (span && span.start <= lexPos && lexPos < span.end) {
        if (span.end > to) { lexPos = to; return; }
        lexPos = span.end;
        lexMode = "normal";
        lexDepth = 0;
        containerStack.clear();
        continue;
      }
      let limit = to;
      if (span && span.start > lexPos && span.start < limit) {
        limit = span.start;
      }
      if (lexMode === "name" || lexMode === "word") {
        lexPos = Math.min(limit, lexTokenEnd);
        if (lexPos >= lexTokenEnd) lexMode = "normal";
        continue;
      }
      if (lexMode === "string") {
        lexStringRe.lastIndex = lexPos;
        const sm = lexStringRe.exec(latin);
        if (!sm || sm.index >= limit) { lexPos = limit; continue; }
        if (sm[0] === "\\") lexPos = Math.min(limit, sm.index + 2);
        else if (sm[0] === "(") { lexDepth++; lexPos = sm.index + 1; }
        else {
          lexDepth--;
          lexPos = sm.index + 1;
          if (lexDepth === 0) lexMode = "normal";
        }
        continue;
      }
      if (lexMode === "comment") {
        const nl = /[\r\n]/.exec(latin.slice(lexPos, limit));
        if (!nl) { lexPos = limit; continue; }
        lexPos = lexPos + nl.index + 1;
        lexMode = "normal";
        continue;
      }
      if (lexMode === "hex") {
        const gt = latin.indexOf(">", lexPos);
        if (gt < 0 || gt >= limit) { lexPos = limit; continue; }
        lexPos = gt + 1;
        lexMode = "normal";
        continue;
      }
      lexNormalRe.lastIndex = lexPos;
      const nm = lexNormalRe.exec(latin);
      if (!nm || nm.index >= limit) { lexPos = limit; continue; }
      const c = nm[0];
      if (c === "%") {
        lexMode = "comment"; lexSpanStart = nm.index;
        lexPos = nm.index + 1;
      } else if (c === "(") {
        lexMode = "string"; lexDepth = 1; lexSpanStart = nm.index;
        lexPos = nm.index + 1;
      } else if (c === "<") {
        if (latin[nm.index + 1] === "<") {
          containerStack.push("dictionary", nm.index);
          lexPos = nm.index + 2;
        } else {
          lexMode = "hex"; lexSpanStart = nm.index;
          lexPos = nm.index + 1;
        }
      } else if (c === ">") {
        // `>>` 关字典（栈顶不是字典属不配对，忽略不猜）；
        // 单个 `>` 是游离分隔符，跳过。
        if (latin[nm.index + 1] === ">") {
          containerStack.popIf("dictionary");
          lexPos = nm.index + 2;
        } else lexPos = nm.index + 1;
      } else if (c === "[") {
        containerStack.push("array", nm.index);
        lexPos = nm.index + 1;
      } else if (c === "]") {
        containerStack.popIf("array");
        lexPos = nm.index + 1;
      } else {
        const tokStart = c === "/" ? nm.index + 1 : nm.index;
        lexTokenRe.lastIndex = tokStart;
        const tok = lexTokenRe.exec(latin);
        lexMode = c === "/" ? "name" : "word";
        lexSpanStart = nm.index;
        lexTokenEnd = tokStart + (tok ? tok[0].length : 0);
        // 第 328 批：顶层结构词重置容器栈，防不平衡
        // 字典吞后续真对象（见 containerStack 注释）。
        // 只认完整读到的裸词，截断在 limit 处不算。
        if (c !== "/" && lexTokenEnd <= limit && tok
          && (tok[0] === "endobj" || tok[0] === "trailer"
            || tok[0] === "xref" || tok[0] === "startxref"
            || (tok[0] === "stream"
              && (latin[lexTokenEnd] === "\r"
                || latin[lexTokenEnd] === "\n")))) {
          containerStack.clear();
        }
        lexPos = Math.min(limit, lexTokenEnd);
        if (lexPos >= lexTokenEnd) lexMode = "normal";
      }
    }
  };
  let spanFloor = 0;
  // 第 337 批：被判为流内/词法/容器内字样的对象头位置。
  // /Length 间接引用的长度对象定义若落在这些位置，是
  // 假定义（如附件字节、/Title 字符串里恰有
  // `9 0 obj 5 endobj`），不认——此前全文件字样扫描
  // 会认，假值对齐流内假 endstream 时截断流内容、
  // 且排在真长度对象之后时顶掉真值。
  const embeddedObjPositions = new Set<number>();
  for (const m of latin.matchAll(/(\d+)\s+(\d+)\s+obj\b/g)) {
    const pos = m.index as number;
    while (spanFloor < streamSpans.length
      && (streamSpans[spanFloor] as { end: number }).end <= pos) spanFloor++;
    const owner = streamSpans.slice(spanFloor)
      .find((s) => s.start <= pos && pos < s.end);
    if (owner) {
      embeddedObjPositions.add(pos);
      streamEmbedded.push({
        num: Number(m[1]), gen: Number(m[2]), ownerNum: owner.ownerNum,
      });
      continue;
    }
    advanceLex(pos);
    if (lexMode !== "normal") {
      const kind: PdfLexicalEmbeddedOccurrence["kind"] =
        lexMode === "string" ? "literal-string"
          : lexMode === "hex" ? "hex-string" : lexMode;
      const region = [...objectRegions].reverse()
        .find((r) => r.start <= lexSpanStart && lexSpanStart < r.end);
      embeddedObjPositions.add(pos);
      lexicalEmbedded.push({
        num: Number(m[1]), gen: Number(m[2]), kind,
        ...(region ? { ownerNum: region.num } : {}),
      });
      continue;
    }
    if (containerStack.depth > 0) {
      const innerKind = containerStack.topKind;
      const innerStart = containerStack.topStart;
      const region = [...objectRegions].reverse()
        .find((r) => r.start <= innerStart && innerStart < r.end);
      embeddedObjPositions.add(pos);
      containerEmbedded.push({
        num: Number(m[1]), gen: Number(m[2]), kind: innerKind,
        depth: containerStack.depth,
        ...(region ? { ownerNum: region.num } : {}),
      });
      continue;
    }
    const bodyStart = pos + m[0].length;
    // 第 327 批：体边界词法定位，字典字符串/注释/名称内
    // stream/endobj 字样不误定位（此前子串定位会截断字典
    // 或误认流）；流关键字仍须独立成词后跟换行（字典值如
    // /Subtype/application#2Foctet-stream 含子串，第 222 批）。
    // 第 329 批：容器感知，字典/数组内裸同字样不误定位，
    // 不平衡容器回退候选、缺 endobj 不吞后续真对象。
    const boundary = pdfBodyBoundary(latin, bodyStart);
    const bodyEnd = boundary.endObjIdx < 0
      ? latin.length : boundary.endObjIdx;
    const streamIdx = boundary.streamIdx;
    let regionEnd = bodyEnd;
    let dict = latin.slice(bodyStart, bodyEnd);
    let stream: string | null = null;
    if (streamIdx >= 0 && streamIdx < bodyEnd) {
      dict = latin.slice(bodyStart, streamIdx);
      let dataStart = streamIdx + 6;
      if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2;
      else if (latin[dataStart] === "\n" || latin[dataStart] === "\r") dataStart += 1;
      const dataEnd = latin.indexOf("endstream", dataStart);
      // endstream 缺失（坏文件）时区间只到其后首个 endobj，
      // 不吞后续真对象（第 327 批体边界不再预定位 endobj）。
      let spanEnd = dataEnd >= 0 ? dataEnd
        : (() => {
          const eo = latin.indexOf("endobj", dataStart);
          return eo < 0 ? latin.length : eo;
        })();
      // 第 333 批：endstream 候选结构佐证。/Length 缺失或
      // 声明值对不上时此前认首个 endstream，流内同字样
      // （未压缩内容文本、二进制字节）截断流内容、其后
      // `N G obj` 字样多计出现。真 endstream 其后（跳过
      // 空白/注释）应跟 endobj、下一对象头、trailer/xref/
      // startxref/%%EOF 或文件尾；认首个有佐证的候选，
      // 都没有回退首个（不猜）。搜索以首个候选后第一个
      // endobj/trailer/xref/startxref 为界，界外 endstream
      // 属后续对象、不吞。声明长度对齐仍优先于佐证
      // （流内恰有 endstream+endobj 字样时长度说了算）。
      const corroboratedAt = (cand: number): boolean => {
        let after = cand + 9;
        for (;;) {
          while (after < latin.length && /\s/.test(latin[after] as string)) after++;
          if (latin[after] !== "%" || latin.startsWith("%%EOF", after)) break;
          const nl = latin.indexOf("\n", after);
          after = nl < 0 ? latin.length : nl + 1;
        }
        return after >= latin.length
          || /^(?:endobj\b|trailer\b|xref\b|startxref\b|%%EOF|\d+\s+\d+\s+obj\b)/
            .test(latin.slice(after, after + 32));
      };
      let corroboratedEnd = -1;
      if (dataEnd >= 0) {
        const boundM = /\b(?:endobj|trailer|xref|startxref)\b/
          .exec(latin.slice(dataEnd + 9));
        const bound = boundM ? dataEnd + 9 + boundM.index : latin.length;
        for (let cand = dataEnd; cand >= 0 && cand < bound;
          cand = latin.indexOf("endstream", cand + 9)) {
          if (corroboratedAt(cand)) {
            corroboratedEnd = cand;
            break;
          }
        }
      }
      // 第 331 批：/Length 间接引用（真实文件常见）同样认
      // 声明终点——此前只认直接整数，间接时区间停在首个
      // endstream，流内 endstream 字样截断流内容、其后
      // `N G obj` 字样多计出现。长度对象可在流前或流后，
      // 全文件找其整数定义（同号多版取最后一个对得上者，
      // 增量更新新版在后）；仍须声明终点后恰为 endstream
      // 才认，假长度/缺失/非整数不吞后续真对象、不猜。
      const declaredValues: number[] = [];
      const direct = /\/Length\s+(\d+)\b(?!\s+\d+\s+R\b)/.exec(dict)?.[1];
      if (direct !== undefined) declaredValues.push(Number(direct));
      else {
        const ref = /\/Length\s+(\d+)\s+(\d+)\s+R\b/.exec(dict);
        if (ref) {
          const defRe = new RegExp(
            `(?:^|[^0-9])${ref[1]}\\s+${ref[2]}\\s+obj\\s*(\\d+)\\s*endobj`,
            "g");
          for (const dm of latin.matchAll(defRe)) {
            // 第 337 批：假定义排除。对象头落在已接受流
            // 数据区间、已被判流内/词法/容器内字样、或
            // 本流首个 endstream 候选之前的流数据内者，
            // 不是长度对象定义，不认（真长度对象在流前
            // 或流后顶层，照常认；同号多版取最后一个
            // 对得上者口径不变）。本流假 endstream 之后、
            // 或后续流数据内的假定义此时尚无从判定，
            // 仍靠声明终点对齐 endstream 佐证（残余）。
            const headerPos = (dm.index as number)
              + dm[0].indexOf(ref[1] as string);
            if (embeddedObjPositions.has(headerPos)) continue;
            if (headerPos >= dataStart && headerPos < spanEnd) continue;
            if (streamSpans.some(
              (s) => s.start <= headerPos && headerPos < s.end)) continue;
            declaredValues.push(Number(dm[1]));
          }
        }
      }
      let declaredEnd = -1;
      for (const value of declaredValues) {
        const cand = dataStart + value;
        if (cand >= dataStart && cand <= latin.length
          && /^(?:\r\n|\r|\n)?endstream\b/.test(latin.slice(cand, cand + 12))) {
          declaredEnd = cand;
        }
      }
      // 第 334/335 批：FlateDecode 解压精确佐证。流内
      // endstream 字样其后恰跟结构词且无声明长度对齐时
      // 结构佐证会误认终点；真终点无结构佐证（如
      // endstream 后跟垃圾词）时只试有佐证候选也够不着。
      // 第 336 批改二分定位精确终点，去掉候选扫描
      // 256 处、两阶段各试 16 个的上限：inflate 对前缀
      // 长度单调——短于 zlib 流终点必失败（不完整或
      // 校验对不上），达到终点后尾随垃圾被忽略必成功
      // （流损坏/非 zlib 起头/校验错则全长都失败），故
      // 最小成功前缀长即 zlib 精确终点。先指数扩大上界
      // 找到成功前缀（成本与流长同阶，不扫全文件），
      // 再二分。精确终点后恰跟 endstream（可隔一个
      // 分隔换行）才认该候选：有结构佐证直接认；
      // 无佐证时其前已有假佐证候选、或其后结构界
      // （endobj/对象头/trailer/xref/startxref）内无
      // 有佐证候选才认——无佐证精确候选排在有佐证
      // 候选之前且界内有有佐证者时两义不猜（内嵌完整
      // zlib 与真终点无佐证），回退 333 批口径。终点
      // 与候选不对齐（zlib 后填充）同样回退，不猜。
      // 声明长度对齐仍优先于精确佐证。
      let flateEnd = -1;
      let flateStream: string | null = null;
      if (declaredEnd < 0 && dataEnd >= 0
        && /\/FlateDecode\b/.test(dict)) {
        const maxLen = latin.length - dataStart;
        const tryInflate = (len: number): string | null => {
          try {
            return inflateSync(
              Buffer.from(latin.slice(dataStart, dataStart + len), "latin1"),
              { maxOutputLength: PDF_TEXT_MAX_BYTES }).toString("latin1");
          } catch { return null; }
        };
        const acceptCand = (cand: number, inflated: string): void => {
          let accept = corroboratedAt(cand);
          if (!accept) {
            let corroboratedBefore = false;
            for (let c = dataEnd; c >= 0 && c < cand;
              c = latin.indexOf("endstream", c + 9)) {
              if (corroboratedAt(c)) { corroboratedBefore = true; break; }
            }
            if (corroboratedBefore) accept = true;
            else {
              const boundM = /\b(?:endobj|trailer|xref|startxref)\b|\d+\s+\d+\s+obj\b/
                .exec(latin.slice(cand + 9));
              const bound = boundM
                ? cand + 9 + boundM.index : latin.length;
              accept = true;
              for (let c = latin.indexOf("endstream", cand + 9);
                c >= 0 && c < bound;
                c = latin.indexOf("endstream", c + 9)) {
                if (corroboratedAt(c)) { accept = false; break; }
              }
            }
          }
          if (accept) {
            flateEnd = cand;
            flateStream = inflated;
          }
        };
        // 快速路径：首候选即真终点（常见）时两次试解压
        // 定案，不走二分；首候选精确但两义被拒同样定案
        // （二分只会找到同一候选）。不精确才二分定位。
        const rawFirst = latin.slice(dataStart, dataEnd);
        const variants = [...new Set([
          rawFirst,
          rawFirst.replace(/\r\n$/, ""),
          rawFirst.replace(/\n$/, ""),
          rawFirst.replace(/\r$/, ""),
        ])];
        let firstExact: string | null = null;
        for (const variant of variants) {
          if (!variant) continue;
          const inflated = tryInflate(variant.length);
          if (inflated === null) continue;
          if (tryInflate(variant.length - 1) === null) {
            firstExact = inflated;
            break;
          }
        }
        if (firstExact !== null) acceptCand(dataEnd, firstExact);
        else {
          let lo = 0;
          let hi = Math.min(maxLen, Math.max(1, dataEnd - dataStart));
          let hiOut = tryInflate(hi);
          while (hiOut === null && hi < maxLen) {
            lo = hi;
            hi = Math.min(maxLen, hi * 2);
            hiOut = tryInflate(hi);
          }
          if (hiOut !== null) {
            while (hi - lo > 1) {
              const mid = lo + Math.floor((hi - lo) / 2);
              const out = tryInflate(mid);
              if (out !== null) { hi = mid; hiOut = out; }
              else lo = mid;
            }
            const exactPos = dataStart + hi;
            let cand = -1;
            if (latin.startsWith("endstream", exactPos)) cand = exactPos;
            else if (latin[exactPos] === "\r"
              && latin[exactPos + 1] === "\n"
              && latin.startsWith("endstream", exactPos + 2)) {
              cand = exactPos + 2;
            } else if ((latin[exactPos] === "\n" || latin[exactPos] === "\r")
              && latin.startsWith("endstream", exactPos + 1)) {
              cand = exactPos + 1;
            }
            if (cand >= 0) acceptCand(cand, hiOut);
          }
        }
      }
      if (declaredEnd >= 0) spanEnd = declaredEnd;
      else if (flateEnd >= 0) spanEnd = flateEnd;
      else if (corroboratedEnd >= 0) spanEnd = corroboratedEnd;
      if (flateStream !== null) stream = flateStream;
      else if (dataEnd >= 0 || declaredEnd >= 0) {
        const rawEnd = spanEnd;
        // 声明终点精确到字节，raw 不含 endstream 前分隔
        // 换行，不剥尾换行（压缩数据末字节恰为换行时
        // 剥掉会损坏 inflate，第 333 批守卫外回归）；
        // 佐证/首个候选 raw 含分隔换行，仍剥。
        const raw = declaredEnd >= 0
          ? latin.slice(dataStart, rawEnd)
          : latin.slice(dataStart, rawEnd).replace(/\r?\n$/, "");
        if (/\/FlateDecode\b/.test(dict)) {
          try { stream = inflateSync(Buffer.from(raw, "latin1"), { maxOutputLength: PDF_TEXT_MAX_BYTES }).toString("latin1"); }
          catch { stream = null; }
        } else stream = raw;
      }
      streamSpans.push({ start: dataStart, end: spanEnd, ownerNum: Number(m[1]) });
      regionEnd = spanEnd;
    }
    objectRegions.push({ start: pos, end: regionEnd, num: Number(m[1]) });
    occurrences.push({ num: Number(m[1]), gen: Number(m[2]), dict, stream, pos });
  }
  const byPos = new Map(occurrences.map((o) => [o.pos, o]));
  // 每个 ObjStm 出现都尝试展开（选中口径在下面定），失败记 null。
  const expansions = new Map<number, PdfObject[] | null>();
  for (const obj of occurrences) {
    if (!/\/Type\s*\/ObjStm\b/.test(obj.dict)) continue;
    const expanded = expandObjectStream(obj);
    expansions.set(obj.pos, expanded
      ? expanded.map((e) => ({ num: e.num, gen: 0, dict: e.body, stream: null, pos: obj.pos, compressedFrom: obj.num }))
      : null);
  }
  const warnings: string[] = [];
  if (streamEmbedded.length) {
    warnings.push(
      `流数据内 ${streamEmbedded.length} 处 N G obj 字样属流内容，`
      + "未计入对象出现（清单见对象清单 streamEmbedded）");
  }
  if (lexicalEmbedded.length) {
    warnings.push(
      `字符串/注释等词法区域内 ${lexicalEmbedded.length} 处 `
      + "N G obj 字样属词法内容，未计入对象出现"
      + "（清单见对象清单 lexicalEmbedded）");
  }
  if (containerEmbedded.length) {
    warnings.push(
      `字典/数组容器内 ${containerEmbedded.length} 处 `
      + "N G obj 裸字样不是对象出现，未计入对象出现"
      + "（清单见对象清单 containerEmbedded）");
  }
  let xref = parseXrefChain(latin, byPos);
  let objects = new Map<number, PdfObject>();
  let xrefSections = 0;
  let xrefEntries = 0;
  let xrefFreeEntries = 0;
  let xrefMismatches = 0;
  let xrefOffsetShift = 0;
  let xrefRecoveredEntries = 0;
  let infoRef: number | undefined;
  let usedXref = false;
  // 第 194 批：整体平移修复。佐证口径：平移后对上的条目数须
  // 比不平移多，且新增对上 ≥2 条或全部对上——单条巧合不猜。
  const corroborated = (gain: number, matched: number, wanted: number): boolean =>
    gain > 0 && (gain >= 2 || matched === wanted);
  if (xref && xref.sections === 0) {
    // startxref 本身错位：候选段位置（xref 关键字行首 / XRef 流
    // 对象）与 startxref 的差即候选平移量，逐个试解析+试选择，
    // 取对上最多者（同数取位置靠后者，增量更新新段在后）。
    const startRaw = lastStartxref(latin) as number;
    const candidates = new Set<number>();
    for (const m of latin.matchAll(/(?:^|\n)xref(?=[\s])/g)) {
      candidates.add((m.index as number) + (m[0].startsWith("\n") ? 1 : 0));
    }
    for (const o of occurrences) if (/\/Type\s*\/XRef\b/.test(o.dict)) candidates.add(o.pos);
    let best: { chain: XrefChain; sel: XrefSelection; shift: number; pos: number } | null = null;
    for (const pos of candidates) {
      const shift = pos - startRaw;
      if (shift === 0) continue;
      const chain = parseXrefChain(latin, byPos, shift);
      if (!chain || chain.sections === 0 || chain.entries.size === 0) continue;
      const sel = selectByXref(chain, occurrences, byPos, expansions, shift);
      if (!best || sel.matched > best.sel.matched
        || (sel.matched === best.sel.matched && pos > best.pos)) {
        best = { chain, sel, shift, pos };
      }
    }
    if (best && corroborated(best.sel.matched, best.sel.matched, best.sel.wanted)) {
      xref = best.chain;
      xrefOffsetShift = best.shift;
      warnings.push(`xref 偏移整体平移 ${best.shift} 字节已修复定位（${best.sel.matched}/${best.sel.wanted} 条目对上）`);
    }
  }
  if (xref) warnings.push(...xref.warnings);
  if (xref && xref.sections > 0 && xref.entries.size > 0) {
    xrefEntries = xref.entries.size;
    xrefFreeEntries = [...xref.entries.values()].filter((e) => e.type === 0).length;
    infoRef = xref.infoRef;
    let sel = selectByXref(xref, occurrences, byPos, expansions, xrefOffsetShift);
    if (xrefOffsetShift === 0 && sel.mismatches > 0) {
      // 段位置对、条目偏移整体错位：对不上条目的实际出现位置与
      // field2 的差投票，逐个候选平移量试选择。
      const votes = new Map<number, number>();
      for (const [num, e] of xref.entries) {
        if (e.type !== 1) continue;
        const occ = byPos.get(e.field2);
        if (occ && occ.num === num && occ.gen === e.field3) continue;
        for (const o of occurrences) {
          if (o.num === num && o.gen === e.field3) {
            const d = o.pos - e.field2;
            if (d !== 0) votes.set(d, (votes.get(d) ?? 0) + 1);
          }
        }
      }
      let bestShift = 0;
      let bestSel: XrefSelection | null = null;
      for (const d of votes.keys()) {
        const trial = selectByXref(xref, occurrences, byPos, expansions, d);
        if (!bestSel || trial.matched > bestSel.matched) { bestSel = trial; bestShift = d; }
      }
      if (bestSel && corroborated(bestSel.matched - sel.matched, bestSel.matched, bestSel.wanted)) {
        xrefOffsetShift = bestShift;
        warnings.push(`xref 条目偏移整体平移 ${bestShift} 字节已修复定位（${bestSel.matched}/${bestSel.wanted} 条目对上）`);
        sel = bestSel;
      }
    }
    // 第 323 批：分组修复成立的差值，被覆盖条目同差值
    // 可对上时不算本身对不上（与最终条目同口径）。
    const recoveredDeltas = new Set<number>();
    // 第 212 批：非整体错位分组修复（口径见文件头）。须有
    // 条目已按登记偏移对上作锚点——全部对不上时维持回退
    // 扫描，不凭唯一出现猜整表。
    if (sel.matched > 0 && sel.mismatches > 0) {
      const byNumGen = new Map<string, PdfObject[]>();
      for (const o of occurrences) {
        const key = `${o.num}/${o.gen}`;
        const list = byNumGen.get(key);
        if (list) list.push(o); else byNumGen.set(key, [o]);
      }
      const groups = new Map<number, Array<{ num: number; occ: PdfObject }>>();
      for (const [num, e] of xref.entries) {
        if (e.type !== 1 || sel.selected.has(num)) continue;
        const occs = byNumGen.get(`${num}/${e.field3}`) ?? [];
        if (occs.length !== 1) continue; // 多出现可能是被取代旧版
        const occ = occs[0] as PdfObject;
        const delta = occ.pos - (e.field2 + xrefOffsetShift);
        if (delta === 0) continue;
        const group = groups.get(delta);
        if (group) group.push({ num, occ }); else groups.set(delta, [{ num, occ }]);
      }
      for (const [delta, group] of groups) {
        if (group.length < 2) continue; // 单条同差值无佐证不猜
        recoveredDeltas.add(delta);
        for (const { num, occ } of group) {
          sel.selected.set(num, occ);
          sel.matched++;
          sel.mismatches--;
          xrefRecoveredEntries++;
        }
      }
      if (xrefRecoveredEntries > 0) {
        // ObjStm 本体被修复后，其 type2 压缩对象随之定位；
        // 本体未选中/展开对不上仍不猜。
        for (const [num, e] of xref.entries) {
          if (e.type !== 2 || sel.selected.has(num)) continue;
          const stm = sel.selected.get(e.field2);
          if (!stm || stm.num !== e.field2) continue;
          const hit = expansions.get(stm.pos)?.[e.field3];
          if (hit && hit.num === num && hit.compressedFrom === e.field2) {
            sel.selected.set(num, hit);
            sel.matched++;
            sel.mismatches--;
            xrefRecoveredEntries++;
          }
        }
        warnings.push(`${xrefRecoveredEntries} 个 xref 条目偏移非整体错位，已按同差值分组修复定位`);
      }
    }
    // 第 322 批：对不上条目逐条定位到来源段（平移/分组
    // 修复后对上的不算；free 不算；新段覆盖旧段同号只
    // 算最终采用条目的来源段）。各段 mismatchCount
    // 合计与 xrefMismatches 对照，清单上限 100 个。
    {
      const bySection = new Map<number, PdfXrefMismatchEntry[]>();
      for (const [num, e] of xref.entries) {
        if (e.type === 0 || sel.selected.has(num)) continue;
        const order = xref.entrySection.get(num);
        if (order === undefined) continue;
        const entry: PdfXrefMismatchEntry = {
          num, type: e.type as 1 | 2,
          field2: e.field2, field3: e.field3,
          reason: "offset-no-object",
        };
        if (e.type === 1) {
          const occ = byPos.get(e.field2 + xrefOffsetShift);
          if (occ) {
            entry.reason = "offset-object-mismatch";
            entry.foundNum = occ.num;
            entry.foundGeneration = occ.gen;
          }
        } else {
          // 与 selectByXref 同口径定位 ObjStm 本体；
          // 本体经分组修复选中时以选中者为准。
          const stmEntry = xref.entries.get(e.field2);
          const stmOcc = sel.selected.get(e.field2)
            ?? (stmEntry?.type === 1
              ? byPos.get(stmEntry.field2 + xrefOffsetShift)
              : [...occurrences].reverse()
                .find((o) => o.num === e.field2));
          const list = stmOcc && stmOcc.num === e.field2
            ? expansions.get(stmOcc.pos) : undefined;
          entry.reason = list
            ? "objstm-index-mismatch" : "objstm-unavailable";
        }
        const list = bySection.get(order);
        if (list) list.push(entry); else bySection.set(order, [entry]);
      }
      for (const [order, list] of bySection) {
        const detail = xref.sectionDetails[order - 1];
        if (!detail) continue;
        list.sort((a, b) => a.num - b.num);
        detail.mismatchCount = list.length;
        detail.mismatches = list.slice(0, 100);
        if (list.length > 100) {
          warnings.push(
            `xref 第 ${order} 段对不上条目 ${list.length} 个，`
            + "清单只列前 100 个");
        }
      }
      // 第 323 批：被覆盖条目本身对不上逐条定位到所在
      // 段（322 批残余；不计入 xrefMismatches）。type2
      // 认任一同号 ObjStm 出现展开对上（旧版本体仍在
      // 文件里时不误报），无任一展开为不可用。
      // 第 324 批：本身对得上者也逐条列（323 批残余），
      // 并给被覆盖总数/free 数对照——总数 = free +
      // 对得上 + 对不上，缺省项按 0 计。
      // 第 325 批：被覆盖 free 也逐条列（324 批残余
      // 只计数），free 数由清单长度导出。
      const shadowedBySection = new Map<
        number, PdfXrefShadowedMismatchEntry[]>();
      const shadowedMatchBySection = new Map<
        number, PdfXrefShadowedMatchEntry[]>();
      const shadowedFreeBySection = new Map<
        number, PdfXrefShadowedFreeEntry[]>();
      const shadowedTotalBySection = new Map<number, number>();
      const pushShadowed = <T,>(
        map: Map<number, T[]>, order: number, item: T,
      ): void => {
        const list = map.get(order);
        if (list) list.push(item); else map.set(order, [item]);
      };
      for (const { num, entry: e, sectionOrder }
        of xref.shadowedEntries) {
        shadowedTotalBySection.set(sectionOrder,
          (shadowedTotalBySection.get(sectionOrder) ?? 0) + 1);
        if (e.type === 0) {
          pushShadowed(shadowedFreeBySection, sectionOrder, {
            num, type: 0, field2: e.field2, field3: e.field3,
            shadowedByOrder: xref.entrySection.get(num)
              ?? sectionOrder,
          });
          continue;
        }
        const matchEntry = (
          match: PdfXrefShadowedMatchEntry["match"],
        ): PdfXrefShadowedMatchEntry => ({
          num, type: e.type as 1 | 2,
          field2: e.field2, field3: e.field3, match,
          shadowedByOrder: xref.entrySection.get(num)
            ?? sectionOrder,
        });
        const entry: PdfXrefShadowedMismatchEntry = {
          num, type: e.type as 1 | 2,
          field2: e.field2, field3: e.field3,
          reason: "offset-no-object",
          shadowedByOrder: xref.entrySection.get(num)
            ?? sectionOrder,
        };
        if (e.type === 1) {
          const occ = byPos.get(e.field2 + xrefOffsetShift);
          if (occ && occ.num === num && occ.gen === e.field3) {
            pushShadowed(shadowedMatchBySection, sectionOrder,
              matchEntry("exact"));
            continue;
          }
          if (recoveredDeltas.size) {
            const same = occurrences.filter(
              (o) => o.num === num && o.gen === e.field3);
            if (same.length === 1 && recoveredDeltas.has(
              (same[0] as PdfObject).pos
                - (e.field2 + xrefOffsetShift))) {
              pushShadowed(shadowedMatchBySection, sectionOrder,
                matchEntry("group-shift"));
              continue;
            }
          }
          if (occ) {
            entry.reason = "offset-object-mismatch";
            entry.foundNum = occ.num;
            entry.foundGeneration = occ.gen;
          }
        } else {
          let anyList = false;
          let hit = false;
          for (const o of occurrences) {
            if (o.num !== e.field2) continue;
            const list = expansions.get(o.pos);
            if (!list) continue;
            anyList = true;
            const item = list[e.field3];
            if (item && item.num === num
              && item.compressedFrom === e.field2) {
              hit = true;
              break;
            }
          }
          if (hit) {
            pushShadowed(shadowedMatchBySection, sectionOrder,
              matchEntry("objstm"));
            continue;
          }
          entry.reason = anyList
            ? "objstm-index-mismatch" : "objstm-unavailable";
        }
        pushShadowed(shadowedBySection, sectionOrder, entry);
      }
      for (const [order, list] of shadowedBySection) {
        const detail = xref.sectionDetails[order - 1];
        if (!detail) continue;
        list.sort((a, b) => a.num - b.num
          || a.field2 - b.field2 || a.field3 - b.field3);
        detail.shadowedMismatchCount = list.length;
        detail.shadowedMismatches = list.slice(0, 100);
        if (list.length > 100) {
          warnings.push(
            `xref 第 ${order} 段被覆盖条目对不上 `
            + `${list.length} 个，清单只列前 100 个`);
        }
      }
      for (const [order, list] of shadowedMatchBySection) {
        const detail = xref.sectionDetails[order - 1];
        if (!detail) continue;
        list.sort((a, b) => a.num - b.num
          || a.field2 - b.field2 || a.field3 - b.field3);
        detail.shadowedMatchCount = list.length;
        detail.shadowedMatches = list.slice(0, 100);
        if (list.length > 100) {
          warnings.push(
            `xref 第 ${order} 段被覆盖条目对得上 `
            + `${list.length} 个，清单只列前 100 个`);
        }
      }
      for (const [order, list] of shadowedFreeBySection) {
        const detail = xref.sectionDetails[order - 1];
        if (!detail) continue;
        list.sort((a, b) => a.num - b.num
          || a.field2 - b.field2 || a.field3 - b.field3);
        detail.shadowedFreeCount = list.length;
        detail.shadowedFrees = list.slice(0, 100);
        if (list.length > 100) {
          warnings.push(
            `xref 第 ${order} 段被覆盖 free 条目 `
            + `${list.length} 个，清单只列前 100 个`);
        }
      }
      for (const [order, total] of shadowedTotalBySection) {
        const detail = xref.sectionDetails[order - 1];
        if (!detail) continue;
        detail.shadowedCount = total;
      }
    }
    xrefMismatches = sel.mismatches;
    if (sel.wanted > 0 && sel.matched === 0) {
      warnings.push("xref 条目与文件对象全部对不上（偏移可能已损坏），回退全文件扫描对象");
    } else {
      usedXref = true;
      xrefSections = xref.sections;
      objects = sel.selected;
      if (xrefMismatches > 0) {
        warnings.push(`${xrefMismatches} 个 xref 条目与文件对象对不上，相应对象未读`);
      }
    }
  }
  if (!usedXref) {
    for (const occ of occurrences) objects.set(occ.num, occ);
    const expandedAll = [...expansions.values()]
      .filter((l): l is PdfObject[] => l !== null)
      .flat()
      .sort((a, b) => a.pos - b.pos);
    for (const e of expandedAll) {
      const existing = objects.get(e.num);
      if (!existing || existing.pos <= e.pos) objects.set(e.num, e);
    }
  }
  // ObjStm 计数只认选中对象里的 ObjStm（第 193 批口径）。
  let objectStreams = 0;
  let compressedObjects = 0;
  let objectStreamFailures = 0;
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/ObjStm\b/.test(obj.dict)) continue;
    const list = expansions.get(obj.pos);
    if (!list || compressedObjects + list.length > PDF_OBJSTM_MAX_TOTAL) {
      objectStreamFailures++;
      continue;
    }
    objectStreams++;
    compressedObjects += list.length;
  }
  // 第 320 批：对象清单。出现按文件扫描计数（第 326 批
  // 起流数据内同字样不计、另列，第 327 批起词法区域内
  // 同字样不计、另列），选中按 xref/回退扫描口径；
  // 重复定义逐号列代号与选中者，只列不修复。
  if (streamEmbedded.length > 100) {
    warnings.push(
      `流数据内 N G obj 字样 ${streamEmbedded.length} 处，清单只列前 100 处`);
  }
  if (lexicalEmbedded.length > 100) {
    warnings.push(
      `词法区域内 N G obj 字样 ${lexicalEmbedded.length} 处，清单只列前 100 处`);
  }
  if (containerEmbedded.length > 100) {
    warnings.push(
      `容器内 N G obj 字样 ${containerEmbedded.length} 处，清单只列前 100 处`);
  }
  const selectedRefs = new Set(objects.values());
  const occByNum = new Map<number, PdfObject[]>();
  for (const occ of occurrences) {
    const list = occByNum.get(occ.num);
    if (list) list.push(occ); else occByNum.set(occ.num, [occ]);
  }
  const dupNums = [...occByNum.entries()]
    .filter(([, list]) => list.length > 1)
    .sort((a, b) => a[0] - b[0]);
  if (dupNums.length > 100) {
    warnings.push(
      `重复定义的对象号 ${dupNums.length} 个，清单只列前 100 个`);
  }
  const nonzeroGen = [...objects.values()]
    .filter((o) => o.gen !== 0)
    .sort((a, b) => a.num - b.num);
  if (nonzeroGen.length > 100) {
    warnings.push(
      `代号非 0 的选中对象 ${nonzeroGen.length} 个，清单只列前 100 个`);
  }
  const typeCountMap = new Map<string, number>();
  let typedObjects = 0;
  for (const obj of objects.values()) {
    const t = /\/Type\s*\/([A-Za-z0-9][A-Za-z0-9+_.-]*)/.exec(obj.dict)?.[1];
    if (t === undefined) continue;
    typedObjects++;
    typeCountMap.set(t, (typeCountMap.get(t) ?? 0) + 1);
  }
  const typeCountsAll = [...typeCountMap.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  if (typeCountsAll.length > 100) {
    warnings.push(
      `选中对象 /Type 共 ${typeCountsAll.length} 类，清单只列前 100 类`);
  }
  const selectedNums = [...objects.keys()];
  const highestObjectNum = selectedNums.length
    ? Math.max(...selectedNums) : undefined;
  const trailerSizeKnown = xref && xref.sections > 0
    ? xref.trailerSize : undefined;
  if (highestObjectNum !== undefined && trailerSizeKnown !== undefined
    && highestObjectNum >= trailerSizeKnown) {
    warnings.push(
      `选中对象最高号 ${highestObjectNum} 不小于 trailer /Size `
      + `${trailerSizeKnown}（/Size 应为最高对象号+1），只列不修复`);
  }
  const missingWithin = (limit: number): number =>
    Math.max(0, limit - 1
      - selectedNums.filter((n) => n >= 1 && n < limit).length);
  const inventory: PdfObjectInventory = {
    source: usedXref ? "xref" : "scan",
    selectedObjects: objects.size,
    occurrences: occurrences.length,
    streamEmbeddedOccurrences: streamEmbedded.length,
    streamEmbedded: streamEmbedded.slice(0, 100),
    lexicalEmbeddedOccurrences: lexicalEmbedded.length,
    lexicalEmbedded: lexicalEmbedded.slice(0, 100),
    containerEmbeddedOccurrences: containerEmbedded.length,
    containerEmbedded: containerEmbedded.slice(0, 100),
    supersededOccurrences: occurrences
      .filter((o) => !selectedRefs.has(o)).length,
    streamObjects: [...objects.values()]
      .filter((o) => o.stream !== null).length,
    selectedCompressedObjects: [...objects.values()]
      .filter((o) => o.compressedFrom !== undefined).length,
    objectStreamObjects: [...objects.values()]
      .filter((o) => /\/Type\s*\/ObjStm\b/.test(o.dict)).length,
    xrefStreamObjects: [...objects.values()]
      .filter((o) => /\/Type\s*\/XRef\b/.test(o.dict)).length,
    ...(highestObjectNum !== undefined ? { highestObjectNum } : {}),
    ...(objects.size
      ? { maxGeneration: Math.max(...[...objects.values()].map((o) => o.gen)) }
      : {}),
    nonzeroGeneration: nonzeroGen.slice(0, 100)
      .map((o) => ({ num: o.num, gen: o.gen })),
    nonzeroGenerationCount: nonzeroGen.length,
    duplicateObjects: dupNums.slice(0, 100).map(([num, list]) => {
      const sel = objects.get(num);
      return {
        num,
        occurrences: list.length,
        generations: list.slice(0, 100).map((o) => o.gen),
        ...(sel ? { selectedGeneration: sel.gen } : {}),
        ...(sel?.compressedFrom !== undefined
          ? { selectedCompressedFrom: sel.compressedFrom } : {}),
      };
    }),
    duplicateObjectCount: dupNums.length,
    missingObjectNums: highestObjectNum !== undefined
      ? missingWithin(highestObjectNum + 1) : 0,
    ...(trailerSizeKnown !== undefined
      ? { missingWithinTrailerSize: missingWithin(trailerSizeKnown) }
      : {}),
    typeCounts: typeCountsAll.slice(0, 100),
    typedObjects,
  };
  const out: CollectedObjects = {
    objects, inventory, objectStreams, compressedObjects, objectStreamFailures,
    xrefSections, xrefEntries, xrefFreeEntries, xrefMismatches, xrefOffsetShift, xrefRecoveredEntries,
    // 第 321 批：逐段清单认最终采用的链（含平移修复链/
    // 首段读不出占位）；无 startxref 为空。
    xrefSectionDetails: xref ? xref.sectionDetails : [],
    warnings,
  };
  if (usedXref && infoRef !== undefined) out.infoRef = infoRef;
  if (xref && xref.sections > 0) {
    if (xref.trailerSize !== undefined) out.trailerSize = xref.trailerSize;
    if (xref.trailerId !== undefined) out.trailerId = xref.trailerId;
    if (xref.rootObjectNum !== undefined) out.rootObjectNum = xref.rootObjectNum;
    if (xref.infoObjectNum !== undefined) out.infoObjectNum = xref.infoObjectNum;
    if (xref.prevOffset !== undefined) out.prevOffset = xref.prevOffset;
    if (xref.xrefStmOffset !== undefined) out.xrefStmOffset = xref.xrefStmOffset;
    if (xref.trailerCustomKeys !== undefined) {
      out.trailerCustomKeys = xref.trailerCustomKeys;
    }
    if (xref.encryptValue !== undefined) out.encryptValue = xref.encryptValue;
  } else {
    // 第 256 批：无可用 xref 时回退认最后一个 trailer 字典
    // 的 /Encrypt（增量更新后以最新 trailer 为准）；正文/
    // 元数据里提及 /Encrypt 字样不算加密。
    let lastTrailer: string | null = null;
    for (const m of latin.matchAll(/(?<![A-Za-z])trailer\s*<</g)) {
      const dict = balancedDict(latin, (m.index as number) + m[0].length - 2);
      if (dict) lastTrailer = dict;
    }
    if (lastTrailer) {
      const trailerDict = parsePdfValue(lastTrailer);
      if (trailerDict?.kind === "dict") {
        const enc = trailerDict.entries.get("Encrypt");
        if (enc !== undefined) out.encryptValue = enc;
        // 第 276 批：回退时最新 trailer 其余字段同口径列。
        Object.assign(out,
          parseTrailerExtras(trailerDict.entries, warnings));
      }
    }
  }
  return out;
}

/** 第 173/174 批：字体名 → ToUnicode CMap / Differences 编码。
 * 字体对象 dict 里的 /ToUnicode N 0 R 定位 CMap 流，/Encoding
 * 内联 dict 或 N 0 R 引用对象定位 Differences 数组，Resources
 * /Font 字典把内容流用的字体名映射到字体对象。解析不到不猜。
 * 第 192 批起 objects 含 ObjStm 展开对象。 */
function buildFontCmaps(objects: Map<number, PdfObject>): {
  fontCmaps: Map<string, PdfCmap>;
  cmapCount: number;
  fontDifferences: Map<string, Map<number, string | null>>;
} {
  const cmapByObj = new Map<number, PdfCmap>();
  const fontCmapObj = new Map<number, number>();
  for (const [num, obj] of objects) {
    const ref = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
    if (ref) fontCmapObj.set(num, Number(ref[1]));
  }
  for (const cmapNum of new Set(fontCmapObj.values())) {
    const obj = objects.get(cmapNum);
    if (obj?.stream && /beginbf(?:char|range)/.test(obj.stream)) {
      cmapByObj.set(cmapNum, parseToUnicodeCMap(obj.stream));
    }
  }
  // 第 174 批：字体对象 → Differences。/Encoding 可为内联 dict
  // （含嵌套 <<>>，按配平取段）或引用对象；/Encoding /WinAnsiEncoding
  // 一类具名编码无 Differences，不处理。
  const diffByFontObj = new Map<number, Map<number, string | null>>();
  for (const [num, obj] of objects) {
    let encDict: string | null = null;
    const encRef = /\/Encoding\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
    if (encRef) encDict = objects.get(Number(encRef[1]))?.dict ?? null;
    else {
      const encIdx = obj.dict.indexOf("/Encoding");
      const open = encIdx >= 0 ? obj.dict.indexOf("<<", encIdx) : -1;
      if (open >= 0 && /^\/Encoding\s*$/.test(obj.dict.slice(encIdx, open))) {
        let depth = 0;
        for (let i = open; i + 1 < obj.dict.length; i++) {
          if (obj.dict.startsWith("<<", i)) { depth++; i++; }
          else if (obj.dict.startsWith(">>", i)) {
            depth--; i++;
            if (depth === 0) { encDict = obj.dict.slice(open, i + 1); break; }
          }
        }
      }
    }
    if (encDict) {
      const diff = parseDifferences(encDict);
      if (diff) diffByFontObj.set(num, diff);
    }
  }
  const fontCmaps = new Map<string, PdfCmap>();
  const fontDifferences = new Map<string, Map<number, string | null>>();
  for (const obj of objects.values()) {
    const fontDict = /\/Font\s*<<([\s\S]*?)>>/.exec(obj.dict);
    if (!fontDict) continue;
    for (const e of (fontDict[1] as string).matchAll(/\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
      const cmapNum = fontCmapObj.get(Number(e[2]));
      const cmap = cmapNum !== undefined ? cmapByObj.get(cmapNum) : undefined;
      if (cmap) fontCmaps.set(e[1] as string, cmap);
      const diff = diffByFontObj.get(Number(e[2]));
      if (diff) fontDifferences.set(e[1] as string, diff);
    }
  }
  return { fontCmaps, cmapCount: cmapByObj.size, fontDifferences };
}

/** 信息字段只认对象 dict（含 ObjStm 展开对象，第 192 批），
 * 不认内容流里同名字面量；字面量与十六进制（UTF-16BE）都认。
 * 第 193 批：trailer /Info 已定位时只认该对象。 */
function infoField(objects: Map<number, PdfObject>, key: string, onlyNum?: number): string | undefined {
  const pool = onlyNum !== undefined
    ? [objects.get(onlyNum)].filter((o): o is PdfObject => o !== undefined)
    : [...objects.values()];
  for (const obj of pool) {
    const lit = new RegExp(`/${key}\\s*\\(((?:\\\\.|[^\\\\()])*)\\)`).exec(obj.dict);
    if (lit) {
      const v = decodeLiteral(lit[1] as string).trim();
      if (v) return v;
      continue;
    }
    const hex = new RegExp(`/${key}\\s*<([0-9a-fA-F\\s]+)>`).exec(obj.dict);
    if (hex) {
      const v = decodeHex(hex[1] as string).trim();
      if (v) return v;
    }
  }
  return undefined;
}

/** dict 里某键的间接引用对象号（单引用或引用数组），无则空。 */
function dictRefs(dict: string, key: string): number[] {
  const m = new RegExp(`/${key}\\s*(\\[[^\\]]*\\]|\\d+\\s+\\d+\\s+R)`).exec(dict);
  if (!m) return [];
  return [...(m[1] as string).matchAll(/(\d+)\s+\d+\s+R/g)].map((r) => Number(r[1]));
}

/**
 * 第 204 批：按页树排内容流。文件里对象顺序与页序无关（增量
 * 更新/生成器乱序时按文件位置拼会跨页串行），故沿
 * Catalog→/Pages→/Kids 递归到页、按 /Contents 引用序排流；
 * 同一流被多页引用按引用次数出现。无可用页树返回空（调用方
 * 回退文件位置）；成环/超深明示截断不猜。
 */
function pageTreeContentOrder(objects: Map<number, PdfObject>): { order: PdfObject[]; pages: PdfObject[][]; pageNums: number[]; pageAncestors: number[][]; warnings: string[] } {
  const warnings: string[] = [];
  let root: number | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      root = dictRefs(obj.dict, "Pages")[0];
      if (root !== undefined) break;
    }
  }
  if (root === undefined) {
    const kidNums = new Set<number>();
    for (const obj of objects.values()) for (const k of dictRefs(obj.dict, "Kids")) kidNums.add(k);
    const roots = [...objects.values()]
      .filter((o) => /\/Type\s*\/Pages\b/.test(o.dict) && !kidNums.has(o.num));
    if (roots.length === 1) root = (roots[0] as PdfObject).num;
  }
  if (root === undefined || !objects.has(root)) return { order: [], pages: [], pageNums: [], pageAncestors: [], warnings };
  const order: PdfObject[] = [];
  const pages: PdfObject[][] = [];
  const pageNums: number[] = []; // 第 214 批：页对象号按页序（大纲目标页解析）
  const pageAncestors: number[][] = []; // 第 227 批：每页祖先节点号（根→父，几何继承）
  const visited = new Set<number>();
  const walk = (num: number, depth: number, ancestors: number[]): void => {
    if (depth > 32) { warnings.push("页树深度超过 32，更深页面未按页序排"); return; }
    if (visited.has(num)) { warnings.push(`页树节点 ${num} 重复出现（成环或共享），只排一次`); return; }
    visited.add(num);
    const obj = objects.get(num);
    if (!obj) { warnings.push(`页树引用对象 ${num} 不存在，该页跳过`); return; }
    const kids = dictRefs(obj.dict, "Kids");
    const isPage = /\/Type\s*\/Page(?![a-zA-Z])/.test(obj.dict) || (kids.length === 0 && dictRefs(obj.dict, "Contents").length > 0);
    if (isPage && !/\/Type\s*\/Pages\b/.test(obj.dict)) {
      pageNums.push(num);
      pageAncestors.push(ancestors);
      const pageStreams: PdfObject[] = [];
      for (const c of dictRefs(obj.dict, "Contents")) {
        const streamObj = objects.get(c);
        if (streamObj && streamObj.stream !== null) { order.push(streamObj); pageStreams.push(streamObj); }
        else warnings.push(`页 ${num} 的内容流 ${c} 不存在或无流，该流跳过`);
      }
      if (pageStreams.length > 0) pages.push(pageStreams);
      return;
    }
    for (const k of kids) walk(k, depth + 1, [...ancestors, num]);
  };
  walk(root, 0, []);
  return { order, pages, pageNums, pageAncestors, warnings };
}

export const PDF_PAGE_INFO_MAX = 10_000;
const PDF_PAGE_LABEL_MAX_RANGES = 1000;
const PDF_PAGE_LABEL_MAX_CHARS = 200;

interface PdfPageLabelRange {
  startIndex: number;
  style?: string;
  prefix: string;
  startAt: number;
  objectNum?: number;
  inline?: boolean;
  nodeObjectNum?: number;
  nodeInline?: boolean;
  nodeLimits?: [number, number];
  customKeys?: string[];
  /** 第 319 批内部定位：读到顺序、/Nums 位置、区间
   *  字典与节点原始值、节点条目与坏条目收集器，
   *  供重复淘汰回填定位（不进结果）。 */
  seq: number;
  numsIndex: number;
  specRaw: PdfValue | undefined;
  nodeRaw: PdfValue | undefined;
  nodeEntry: PdfPageLabelNode;
  nodeBad: ReturnType<typeof badEntryCollector>;
}

/** 页码标签数值格式化：D 十进制、R/r 罗马、A/a 字母
 *  （A–Z、AA–ZZ、AAA…，同字母重复，PDF 规范口径）。 */
function formatPageLabelNumber(style: string, value: number): string {
  if (style === "D") return String(value);
  if (style === "R" || style === "r") {
    const table: [number, string][] = [
      [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"],
      [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"],
      [5, "V"], [4, "IV"], [1, "I"],
    ];
    let rest = value;
    let out = "";
    for (const [n, glyph] of table) {
      while (rest >= n) { out += glyph; rest -= n; }
    }
    return style === "r" ? out.toLowerCase() : out;
  }
  // A/a：每档 26 个（同字母重复档数次）
  let rest = value;
  let len = 1;
  while (rest > 26) { rest -= 26; len++; }
  const ch = String.fromCharCode((style === "a" ? 97 : 65) + rest - 1);
  return ch.repeat(len);
}

/** 标签前缀字符串：字面量 UTF-16BE（FEFF 头）也认。 */
function pageLabelPrefix(value: string): string {
  if (value.charCodeAt(0) === 0xfe && value.charCodeAt(1) === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < value.length; i += 2) {
      out += String.fromCharCode(
        (value.charCodeAt(i) << 8) | value.charCodeAt(i + 1));
    }
    return out;
  }
  return value;
}

/**
 * 第 227 批：每页几何与页码标签（只读）。几何按页树顺序，
 * MediaBox/CropBox/Rotate 从祖先继承（近者胜），其余框与
 * UserUnit 只认本页；框须为 4 个有限数且宽高为正，形状
 * 不合明示警告并缺省。页码标签沿 Catalog /PageLabels
 * 数字树（/Nums 键值对 + /Kids 子节点）收集区间，按
 * /S 样式（D/R/r/A/a，缺省只有前缀）、/P 前缀、/St
 * 起始值算每页显示页码；区间形状不合/样式认不出明示
 * 跳过不猜，无 /PageLabels 时 label 缺省（不拿页序冒充）。
 */
function extractPageInfos(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): {
  pages: PdfPageInfo[];
  pageLabelRanges: PdfPageLabelRangeEntry[];
  pageLabelsRoot?: PdfPageLabelsRoot;
  pageLabelNodes: PdfPageLabelNode[];
  labelStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const labelStreamNums = new Set<number>();
  // 页码标签区间
  const ranges: PdfPageLabelRange[] = [];
  let rangeSeq = 0;
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      catalog = parsePdfValue(obj.dict);
      if (catalog?.kind === "dict") break;
    }
  }
  const labelsRoot = catalog?.kind === "dict"
    ? catalog.entries.get("PageLabels") : undefined;
  // 第 316 批：/PageLabels 数字树根（对象号/内嵌、根
  // 键数、/Nums//Kids 原始条数、根未识别键只列名；
  // 引用缺失与形状不合分别明示，此前混在一起）。
  let pageLabelsRoot: PdfPageLabelsRoot | undefined;
  let labelsReadable = false;
  if (labelsRoot !== undefined) {
    const rootDict = derefPdfValue(objects, labelsRoot, new Set());
    if (rootDict?.kind === "dict") {
      labelsReadable = true;
      pageLabelsRoot = {
        keyCount: rootDict.entries.size,
        rangeCount: 0,
      };
      if (labelsRoot.kind === "ref") {
        pageLabelsRoot.objectNum = labelsRoot.num;
      } else pageLabelsRoot.inline = true;
      const rootNums = derefPdfValue(objects,
        rootDict.entries.get("Nums"), new Set());
      if (rootNums?.kind === "array") {
        pageLabelsRoot.numsCount = rootNums.items.length;
      }
      const rootKids = derefPdfValue(objects,
        rootDict.entries.get("Kids"), new Set());
      if (rootKids?.kind === "array") {
        pageLabelsRoot.kidsCount = rootKids.items.length;
      }
      const rootCustom = [...rootDict.entries.keys()].filter(
        (k) => k !== "Nums" && k !== "Kids" && k !== "Limits");
      if (rootCustom.length) {
        if (rootCustom.length > 100) {
          warnings.push(
            "Catalog /PageLabels 根未识别键超过 100 个，其余未列");
        }
        pageLabelsRoot.customKeys = rootCustom.slice(0, 100);
      }
    } else if (labelsRoot.kind === "ref"
      && !objects.has(labelsRoot.num)) {
      warnings.push(
        `Catalog /PageLabels 对象 ${labelsRoot.num} 不存在，页码标签未读`);
      collectPrivateStreams(objects, labelsRoot, 0, new Set(),
        labelStreamNums);
    } else {
      warnings.push("Catalog /PageLabels 不是数字树字典，页码标签未读");
      collectPrivateStreams(objects, labelsRoot, 0, new Set(),
        labelStreamNums);
    }
  }
  if (labelsReadable && pageNums.length === 0) {
    warnings.push("含 /PageLabels 但无可用页树，页码标签未读");
    // 第 304 批：未读也不让其嵌套流冒充页面文本。
    collectPrivateStreams(objects, labelsRoot, 0, new Set(), labelStreamNums);
  }
  let labelNodeCount = 0;
  // 第 317 批：数字树节点清单（先序，缺失/非字典/
  // 重复/超深节点留占位定位，上限 1000 个明示截断；
  // 区间读取口径不变）。
  const pageLabelNodes: PdfPageLabelNode[] = [];
  if (labelsReadable && pageNums.length > 0) {
    const visited = new Set<number>();
    let truncated = false;
    let nodeListTruncated = false;
    const pushNode = (entry: PdfPageLabelNode): void => {
      if (pageLabelNodes.length >= 1000) {
        if (!nodeListTruncated) {
          nodeListTruncated = true;
          warnings.push("页码标签数字树节点清单超过 1000 个，已截断（区间读取不受影响）");
        }
        return;
      }
      pageLabelNodes.push(entry);
    };
    const nodeSource = (
      node: PdfValue | undefined,
    ): Pick<PdfPageLabelNode, "objectNum" | "inline"> =>
      node?.kind === "ref" ? { objectNum: node.num }
        : node?.kind === "dict" ? { inline: true } : {};
    const walkTree = (node: PdfValue | undefined, depth: number): void => {
      if (depth > 32) {
        warnings.push("页码标签数字树深度超过 32，更深区间未读");
        pushNode({ depth, ...nodeSource(node), unreadable: true });
        return;
      }
      if (node?.kind === "ref") {
        if (visited.has(node.num)) {
          warnings.push(`页码标签数字树节点 ${node.num} 重复出现（成环或共享），只读一次`);
          pushNode({ depth, objectNum: node.num, duplicate: true });
          return;
        }
        visited.add(node.num);
      }
      const dict = derefPdfValue(objects, node, new Set());
      if (dict?.kind !== "dict") {
        warnings.push("页码标签数字树节点不存在或不是字典，该节点跳过");
        pushNode({ depth, ...nodeSource(node), unreadable: true });
        return;
      }
      labelNodeCount += 1;
      // 第 304 批：节点 /Limits 与未识别键（只列名不列值，
      // 嵌套流排除正文）；Limits 形状不合明示不猜。
      let nodeLimits: [number, number] | undefined;
      const limitsRaw = dict.entries.get("Limits");
      if (limitsRaw !== undefined) {
        const limits = derefPdfValue(objects, limitsRaw, new Set());
        const vals = limits?.kind === "array" && limits.items.length === 2
          ? limits.items.map((item) =>
            derefPdfValue(objects, item, new Set()))
          : undefined;
        if (vals && vals.every((v) => v?.kind === "number"
          && Number.isInteger(v.value) && v.value >= 0)
          && (vals[0] as { value: number }).value
            <= (vals[1] as { value: number }).value) {
          nodeLimits = [(vals[0] as { value: number }).value,
            (vals[1] as { value: number }).value];
        } else {
          warnings.push("页码标签数字树节点 /Limits 形状不合（须两个非负整数且下限不大于上限），该字段缺省不猜");
        }
      }
      const nodeCustomKeys: string[] = [];
      for (const [key, raw] of dict.entries) {
        if (key === "Nums" || key === "Kids" || key === "Limits") continue;
        if (nodeCustomKeys.length < 100) nodeCustomKeys.push(key);
        collectPrivateStreams(objects, raw, 0, new Set(), labelStreamNums);
      }
      if (depth > 0 && [...dict.entries.keys()].filter(
        (k) => k !== "Nums" && k !== "Kids" && k !== "Limits").length > 100) {
        warnings.push("页码标签数字树节点未识别键超过 100 个，其余未列");
      }
      // 第 317 批：节点清单条目（Nums/Kids 原始条数与
      // 合规区间索引只计数列名，坏形状警告仍在下方
      // 原位置发出，顺序不变）。
      const nodeNums = derefPdfValue(objects,
        dict.entries.get("Nums"), new Set());
      const nodeKids = derefPdfValue(objects,
        dict.entries.get("Kids"), new Set());
      const rangeIndices: number[] = [];
      let rangeIndexCount = 0;
      if (nodeNums?.kind === "array") {
        for (let i = 0; i + 1 < nodeNums.items.length; i += 2) {
          const index = nodeNums.items[i];
          if (index?.kind === "number" && Number.isInteger(index.value)
            && index.value >= 0) {
            rangeIndexCount += 1;
            if (rangeIndices.length < 100) rangeIndices.push(index.value);
          }
        }
      }
      // 第 318 批：保留节点条目引用，/Nums 解析后把
      // 坏条目定位回填（清单截断时条目未入列，回填
      // 无副作用）。
      const nodeEntry: PdfPageLabelNode = {
        depth,
        ...nodeSource(node),
        keyCount: dict.entries.size,
        ...(nodeLimits ? { limits: nodeLimits } : {}),
        ...(nodeNums?.kind === "array"
          ? { numsCount: nodeNums.items.length } : {}),
        ...(nodeKids?.kind === "array"
          ? { kidsCount: nodeKids.items.length } : {}),
        ...(nodeNums?.kind === "array" ? {
          rangeIndexCount,
          ...(rangeIndices.length ? { rangeIndices } : {}),
        } : {}),
        ...(nodeCustomKeys.length ? { customKeys: nodeCustomKeys } : {}),
      };
      pushNode(nodeEntry);
      const nodeBad = badEntryCollector("页码标签节点 ", warnings);
      const numsRaw = dict.entries.get("Nums");
      const nums = derefPdfValue(objects, numsRaw, new Set());
      if (numsRaw !== undefined && nums?.kind !== "array") {
        warnings.push("页码标签数字树节点 /Nums 不是数组，该节点区间未读不猜");
      }
      if (nums?.kind === "array") {
        if (nums.items.length % 2 === 1) {
          warnings.push("页码标签 /Nums 条目数为奇数，末条无配对字典已跳过不猜");
        }
        for (let i = 0; i + 1 < nums.items.length; i += 2) {
          if (ranges.length >= PDF_PAGE_LABEL_MAX_RANGES) {
            if (!truncated) {
              truncated = true;
              warnings.push(`页码标签区间超过 ${PDF_PAGE_LABEL_MAX_RANGES} 个，已截断`);
            }
            // 第 318 批：截断后剩余配对逐条定位（只数
            // 位置不解析字典）。
            for (let j = i; j + 1 < nums.items.length; j += 2) {
              nodeBad.add(j + 1, nums.items[j], "truncated");
            }
            break;
          }
          const index = nums.items[i];
          const spec = derefPdfValue(objects, nums.items[i + 1], new Set());
          if (index?.kind !== "number" || !Number.isInteger(index.value)
            || index.value < 0 || spec?.kind !== "dict") {
            warnings.push("页码标签区间形状不合（索引或字典），该区间跳过");
            // 第 318 批：坏索引与坏区间字典分开定位。
            if (index?.kind !== "number"
              || !Number.isInteger(index.value) || index.value < 0) {
              nodeBad.add(i + 1, index, "bad-index");
            } else {
              const specRawBad = nums.items[i + 1];
              nodeBad.add(i + 1, specRawBad,
                specRawBad?.kind === "ref"
                  && !objects.has(specRawBad.num)
                  ? "missing" : "bad-spec", index.value);
            }
            continue;
          }
          const style = derefPdfValue(objects, spec.entries.get("S"), new Set());
          if (style !== undefined
            && !(style.kind === "name" && ["D", "R", "r", "A", "a"].includes(style.value))) {
            warnings.push(`页码标签样式认不出（第 ${index.value + 1} 页起），该区间跳过不猜`);
            nodeBad.add(i + 1, nums.items[i + 1], "bad-style",
              index.value);
            continue;
          }
          const startAt = derefPdfValue(objects, spec.entries.get("St"), new Set());
          if (startAt !== undefined
            && !(startAt.kind === "number" && Number.isInteger(startAt.value)
              && startAt.value >= 1)) {
            warnings.push(`页码标签起始值不合（第 ${index.value + 1} 页起），该区间跳过不猜`);
            nodeBad.add(i + 1, nums.items[i + 1], "bad-start",
              index.value);
            continue;
          }
          const prefix = derefPdfValue(objects, spec.entries.get("P"), new Set());
          if (prefix !== undefined && prefix.kind !== "string") {
            warnings.push(`页码标签前缀不是字符串（第 ${index.value + 1} 页起），前缀缺省不猜`);
          }
          // 第 304 批：区间字典来源与未识别键（只列名
          // 不列值，上限 100，嵌套流排除正文）。
          const customKeys: string[] = [];
          for (const [key, raw] of spec.entries) {
            if (key === "S" || key === "P" || key === "St") continue;
            if (customKeys.length < 100) customKeys.push(key);
            collectPrivateStreams(objects, raw, 0, new Set(), labelStreamNums);
          }
          if ([...spec.entries.keys()].filter(
            (k) => k !== "S" && k !== "P" && k !== "St").length > 100) {
            warnings.push(`页码标签区间未识别键超过 100 个（第 ${index.value + 1} 页起），其余未列`);
          }
          const specRaw = nums.items[i + 1];
          ranges.push({
            startIndex: index.value,
            ...(style?.kind === "name" ? { style: style.value } : {}),
            prefix: prefix?.kind === "string"
              ? pageLabelPrefix(prefix.value).slice(0, PDF_PAGE_LABEL_MAX_CHARS)
              : "",
            startAt: startAt?.kind === "number" ? startAt.value : 1,
            ...(specRaw?.kind === "ref"
              ? { objectNum: specRaw.num } : { inline: true }),
            ...(node?.kind === "ref"
              ? { nodeObjectNum: node.num } : { nodeInline: true }),
            ...(nodeLimits ? { nodeLimits } : {}),
            ...(customKeys.length ? { customKeys } : {}),
            seq: rangeSeq++,
            numsIndex: i + 1,
            specRaw,
            nodeRaw: node,
            nodeEntry,
            nodeBad,
          });
        }
        // 第 318 批：奇数末条定位（警告已在上方原位置
        // 发出，此处只回填清单，位置序不乱）。
        if (nums.items.length % 2 === 1) {
          nodeBad.add(nums.items.length,
            nums.items[nums.items.length - 1], "odd-tail");
        }
      }
      if (nodeBad.count() > 0) {
        nodeEntry.badEntryCount = nodeBad.count();
        nodeEntry.badEntries = nodeBad.entries;
      }
      const kidsRaw = dict.entries.get("Kids");
      const kids = derefPdfValue(objects, kidsRaw, new Set());
      if (kidsRaw !== undefined && kids?.kind !== "array") {
        warnings.push("页码标签数字树节点 /Kids 不是数组，子节点未读不猜");
      }
      if (kids?.kind === "array") {
        for (const kid of kids.items) walkTree(kid, depth + 1);
      }
    };
    walkTree(labelsRoot, 0);
    ranges.sort((a, b) => a.startIndex - b.startIndex);
    // 第 319 批：重复淘汰逐条定位回填到淘汰者所在
    // 节点的坏条目清单（带胜者位置/字典/节点定位）；
    // 胜者为同索引读到顺序最先者，警告文案与顺序
    // 不变，淘汰清单按读到顺序回填。
    const firstByIndex = new Map<number, PdfPageLabelRange>();
    for (const range of ranges) {
      const kept = firstByIndex.get(range.startIndex);
      if (!kept || range.seq < kept.seq) {
        firstByIndex.set(range.startIndex, range);
      }
    }
    const eliminated: PdfPageLabelRange[] = [];
    for (let i = ranges.length - 1; i > 0; i--) {
      if ((ranges[i] as PdfPageLabelRange).startIndex
        === (ranges[i - 1] as PdfPageLabelRange).startIndex) {
        warnings.push(`页码标签区间索引 ${(ranges[i] as PdfPageLabelRange).startIndex} 重复，先到者胜`);
        eliminated.push(ranges[i] as PdfPageLabelRange);
        ranges.splice(i, 1);
      }
    }
    eliminated.sort((a, b) => a.seq - b.seq);
    const touchedNodes = new Set<PdfPageLabelNode>();
    for (const range of eliminated) {
      const kept = firstByIndex.get(range.startIndex) as PdfPageLabelRange;
      range.nodeBad.add(range.numsIndex, range.specRaw,
        "duplicate", range.startIndex, {
          index: kept.numsIndex,
          raw: kept.specRaw,
          nodeRaw: kept.nodeRaw,
        });
      touchedNodes.add(range.nodeEntry);
    }
    for (const nodeEntry of touchedNodes) {
      const range = eliminated.find(
        (r) => r.nodeEntry === nodeEntry) as PdfPageLabelRange;
      nodeEntry.badEntryCount = range.nodeBad.count();
      nodeEntry.badEntries = range.nodeBad.entries;
    }
    if (ranges.length > 0 && (ranges[0] as PdfPageLabelRange).startIndex > 0) {
      warnings.push("页码标签首区间不从第 1 页起，之前页面无标签不猜");
    }
    for (const range of ranges) {
      if (range.startIndex >= pageNums.length) {
        warnings.push(`页码标签区间起始索引 ${range.startIndex} 超出页数 ${pageNums.length}，该区间不覆盖任何页`);
      }
    }
  }
  if (pageLabelsRoot && labelsReadable && pageNums.length > 0) {
    pageLabelsRoot.nodeCount = labelNodeCount;
    pageLabelsRoot.rangeCount = ranges.length;
  }
  const labelFor = (pageIdx: number): string | undefined => {
    let range: PdfPageLabelRange | undefined;
    for (const r of ranges) {
      if (r.startIndex <= pageIdx) range = r;
      else break;
    }
    if (!range) return undefined;
    const value = range.startAt + (pageIdx - range.startIndex);
    const label = range.prefix
      + (range.style ? formatPageLabelNumber(range.style, value) : "");
    return label.slice(0, PDF_PAGE_LABEL_MAX_CHARS) || undefined;
  };
  // 第 304 批：区间清单（覆盖按下一区间/末页截断，
  // 首末标签同 labelFor 口径，只列不应用）。
  const pageLabelRanges: PdfPageLabelRangeEntry[] = ranges.map((range, i) => {
    const beyond = range.startIndex >= pageNums.length;
    const nextStart = ranges[i + 1]?.startIndex ?? pageNums.length;
    const endIndex = Math.min(nextStart, pageNums.length) - 1;
    const entry: PdfPageLabelRangeEntry = {
      startIndex: range.startIndex,
      startPage: range.startIndex + 1,
      ...(beyond ? { beyondPageCount: true } : {
        endPage: endIndex + 1,
        coveredPages: endIndex - range.startIndex + 1,
      }),
      ...(range.style ? { style: range.style } : {}),
      ...(range.prefix ? { prefix: range.prefix } : {}),
      startAt: range.startAt,
      ...(range.objectNum !== undefined
        ? { objectNum: range.objectNum } : {}),
      ...(range.inline ? { inline: true } : {}),
      ...(range.nodeObjectNum !== undefined
        ? { nodeObjectNum: range.nodeObjectNum } : {}),
      ...(range.nodeInline ? { nodeInline: true } : {}),
      ...(range.nodeLimits ? { nodeLimits: range.nodeLimits } : {}),
      ...(range.customKeys?.length
        ? { customKeys: range.customKeys } : {}),
    };
    if (!beyond) {
      const first = labelFor(range.startIndex);
      const last = labelFor(endIndex);
      if (first !== undefined) entry.firstLabel = first;
      if (last !== undefined) entry.lastLabel = last;
    }
    return entry;
  });
  // 每页几何
  const pages: PdfPageInfo[] = [];
  const boxOf = (
    dicts: (PdfValue | undefined)[],
    key: string,
    page: number,
  ): [number, number, number, number] | undefined => {
    for (const dict of dicts) {
      if (dict?.kind !== "dict" || !dict.entries.has(key)) continue;
      const box = derefPdfValue(objects, dict.entries.get(key), new Set());
      const nums = box?.kind === "array" && box.items.length === 4
        ? box.items.map((item) => derefPdfValue(objects, item, new Set()))
        : undefined;
      if (!nums || nums.some((v) => v?.kind !== "number"
        || !Number.isFinite(v.value))) {
        warnings.push(`第 ${page} 页 /${key} 形状不合（须 4 个有限数），该框缺省不猜`);
        return undefined;
      }
      const [x1, y1, x2, y2] = nums.map(
        (v) => (v as { value: number }).value) as [number, number, number, number];
      if (!(x2 > x1) || !(y2 > y1)) {
        warnings.push(`第 ${page} 页 /${key} 宽高不为正，该框缺省不猜`);
        return undefined;
      }
      return [x1, y1, x2, y2];
    }
    return undefined;
  };
  const cappedNums = pageNums.slice(0, PDF_PAGE_INFO_MAX);
  if (pageNums.length > PDF_PAGE_INFO_MAX) {
    warnings.push(`页数超过 ${PDF_PAGE_INFO_MAX}，页面几何只列前 ${PDF_PAGE_INFO_MAX} 页`);
  }
  for (const [idx, pageNum] of cappedNums.entries()) {
    const page = idx + 1;
    const pageObj = objects.get(pageNum);
    const own = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    const inheritable = [own, ...ancestors];
    const info: PdfPageInfo = { page };
    const label = labelFor(idx);
    if (label !== undefined) info.label = label;
    const mediaBox = boxOf(inheritable, "MediaBox", page);
    if (mediaBox) info.mediaBox = mediaBox;
    const cropBox = boxOf(inheritable, "CropBox", page);
    if (cropBox) info.cropBox = cropBox;
    const bleedBox = boxOf([own], "BleedBox", page);
    if (bleedBox) info.bleedBox = bleedBox;
    const trimBox = boxOf([own], "TrimBox", page);
    if (trimBox) info.trimBox = trimBox;
    const artBox = boxOf([own], "ArtBox", page);
    if (artBox) info.artBox = artBox;
    for (const dict of inheritable) {
      if (dict?.kind !== "dict" || !dict.entries.has("Rotate")) continue;
      const rotate = derefPdfValue(objects, dict.entries.get("Rotate"), new Set());
      if (rotate?.kind === "number" && Number.isFinite(rotate.value)) {
        info.rotate = ((rotate.value % 360) + 360) % 360;
        if (info.rotate % 90 !== 0) {
          warnings.push(`第 ${page} 页 /Rotate ${rotate.value} 不是 90 的倍数，规范化值原样保留`);
        }
      } else {
        warnings.push(`第 ${page} 页 /Rotate 不是有限数，缺省不猜`);
      }
      break;
    }
    if (own?.kind === "dict" && own.entries.has("UserUnit")) {
      const unit = derefPdfValue(objects, own.entries.get("UserUnit"), new Set());
      if (unit?.kind === "number" && Number.isFinite(unit.value) && unit.value > 0) {
        info.userUnit = unit.value;
      } else {
        warnings.push(`第 ${page} 页 /UserUnit 不是正数，缺省不猜`);
      }
    }
    const basis = cropBox ?? mediaBox;
    if (basis) {
      const unit = info.userUnit ?? 1;
      let width = (basis[2] - basis[0]) * unit;
      let height = (basis[3] - basis[1]) * unit;
      if (info.rotate === 90 || info.rotate === 270) {
        [width, height] = [height, width];
      }
      info.widthPt = width;
      info.heightPt = height;
    }
    pages.push(info);
  }
  return {
    pages,
    pageLabelRanges,
    ...(pageLabelsRoot !== undefined ? { pageLabelsRoot } : {}),
    pageLabelNodes,
    labelStreamNums,
    warnings,
  };
}

export const PDF_IMAGE_MAX_ENTRIES = 1000;
const PDF_IMAGE_MAX_FORM_DEPTH = 32;
export const PDF_IMAGE_MAX_PLACEMENTS = 100;
export const PDF_IMAGE_MAX_ALTERNATES = 100;
const PDF_IMAGE_MAX_TOTAL_PLACEMENTS = 10_000;

/** 内容流词法单元（第 229 批）：只为追踪 q/Q/cm/Do 与
 *  BI/EI 内嵌图；字符串/十六进制整体跳过为 other，
 *  字典保留解析结果（第 242 批：/OC 内嵌字典求值用，
 *  解析不合退回 other），内嵌图带缩写字典与数据字节数
 *  及原文跨度（供文本剥离）。 */
type ContentToken =
  | { kind: "number"; value: number }
  | { kind: "name"; value: string }
  | { kind: "op"; value: string }
  | { kind: "other" }
  | { kind: "dict"; entries: Map<string, PdfValue> }
  | {
    kind: "inline";
    dict: Map<string, PdfValue>;
    encodedBytes: number;
    start: number;
    end: number;
    truncated: boolean;
    /** 第 232 批：声明长度 /L 与 EI 位置对不上（或形状
     *  不合）时明示，已回退空白+EI 扫描定界。 */
    lengthMismatch?: string;
  };

const CONTENT_DELIMS = " \t\r\n\f\0()<>[]{}/%";

/** 内嵌图精确数据长（第 232 批）：声明长度 /L（或
 *  /Length）优先，形状须为非负整数；无声明且无过滤器
 *  时按宽/高/位深/分量算原始字节数（每行按字节对齐，
 *  ImageMask 按 1 分量、位深缺省 1）。算不出返回
 *  undefined（回退扫描）；声明形状不合返回 mismatch。 */
function inlineExactLength(
  dict: Map<string, PdfValue>,
): { length: number } | { mismatch: string } | undefined {
  const declared = dict.get("L") ?? dict.get("Length");
  if (declared !== undefined) {
    if (declared.kind === "number" && Number.isInteger(declared.value)
      && declared.value >= 0) {
      return { length: declared.value };
    }
    return { mismatch: "声明长度 /L 不是非负整数" };
  }
  if (dict.has("F") || dict.has("Filter")) return undefined;
  const num = (keys: string[]): number | undefined => {
    for (const key of keys) {
      const v = dict.get(key);
      if (v?.kind === "number") return v.value;
    }
    return undefined;
  };
  const width = num(["W", "Width"]);
  const height = num(["H", "Height"]);
  const mask = dict.get("IM") ?? dict.get("ImageMask");
  const isMask = mask?.kind === "word" && mask.value === "true";
  const bpc = num(["BPC", "BitsPerComponent"]) ?? (isMask ? 1 : undefined);
  if (width === undefined || height === undefined || bpc === undefined
    || !Number.isInteger(width) || !Number.isInteger(height)
    || width <= 0 || height <= 0
    || ![1, 2, 4, 8, 16].includes(bpc)) return undefined;
  let components: number | undefined = isMask ? 1 : undefined;
  if (components === undefined) {
    const cs = dict.get("CS") ?? dict.get("ColorSpace");
    const csName = cs?.kind === "name" ? cs.value
      : cs?.kind === "array" && cs.items[0]?.kind === "name"
        ? cs.items[0].value : undefined;
    components = csName === undefined ? undefined
      : { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3,
        CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 }[csName];
  }
  if (components === undefined) return undefined;
  const rowBytes = Math.ceil((width * components * bpc) / 8);
  return { length: rowBytes * height };
}

/** 扫一段内容流为词法单元。BI 后按 key/value 读缩写字典
 *  至 ID，数据为 ID 后单个空白之后至空白+EI 之前；第
 *  232 批先按声明/原始长度精确界定（该处恰为空白+EI
 *  才用，数据内含空白+EI 不再提前结束），对不上明示
 *  lengthMismatch 并回退扫描。找不到 EI 时 truncated
 *  明示、数据计到流尾。 */
function scanContentTokens(content: string): ContentToken[] {
  const tokens: ContentToken[] = [];
  const n = content.length;
  let i = 0;
  const skipString = (): void => {
    let nest = 1;
    i++;
    while (i < n && nest > 0) {
      const ch = content[i] as string;
      if (ch === "\\") { i += 2; continue; }
      if (ch === "(") nest++;
      else if (ch === ")") nest--;
      i++;
    }
  };
  const readWord = (): string => {
    const start = i;
    while (i < n && !CONTENT_DELIMS.includes(content[i] as string)) i++;
    return content.slice(start, i);
  };
  const readValue = (): PdfValue | undefined => {
    // 内嵌图字典值：名字/数字/布尔/名字数组，其余跳过。
    while (i < n && " \t\r\n\f\0".includes(content[i] as string)) i++;
    if (i >= n) return undefined;
    const c = content[i] as string;
    if (c === "/") {
      i++;
      return { kind: "name", value: decodePdfName(readWord()) };
    }
    if (c === "[") {
      i++;
      const items: PdfValue[] = [];
      for (;;) {
        while (i < n && " \t\r\n\f\0".includes(content[i] as string)) i++;
        if (i >= n || content[i] === "]") { i++; break; }
        const item = readValue();
        if (item) items.push(item);
        else if (i < n) i++;
        if (items.length > 64) break;
      }
      return { kind: "array", items };
    }
    if (c === "<" && content[i + 1] === "<") {
      // 第 266 批：/DP 字典值（预测参数）整段解析。
      const start = i;
      let depth = 0;
      while (i < n) {
        if (content.startsWith("<<", i)) { depth++; i += 2; }
        else if (content.startsWith(">>", i)) {
          depth--; i += 2;
          if (depth === 0) break;
        } else if (content[i] === "(") skipString();
        else i++;
      }
      if (depth !== 0) return undefined;
      const parsed = parsePdfValue(content.slice(start, i));
      return parsed?.kind === "dict" ? parsed : undefined;
    }
    if (c === "(") { skipString(); return undefined; }
    const word = readWord();
    if (!word) { i++; return undefined; }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { kind: "number", value: Number(word) };
    }
    return { kind: "word", value: word };
  };
  while (i < n) {
    const c = content[i] as string;
    if (" \t\r\n\f\0".includes(c)) { i++; continue; }
    if (c === "%") {
      while (i < n && content[i] !== "\n" && content[i] !== "\r") i++;
      continue;
    }
    if (c === "(") { skipString(); tokens.push({ kind: "other" }); continue; }
    if (c === "<") {
      if (content[i + 1] === "<") {
        const start = i;
        let depth = 0;
        while (i < n) {
          if (content.startsWith("<<", i)) { depth++; i += 2; }
          else if (content.startsWith(">>", i)) {
            depth--; i += 2;
            if (depth === 0) break;
          } else if (content[i] === "(") skipString();
          else i++;
        }
        // 第 242 批：字典原文解析保留（/OC 内嵌字典
        // 求值用），解析不合退回 other 不猜。
        const parsed = depth === 0
          ? parsePdfValue(content.slice(start, i)) : undefined;
        tokens.push(parsed?.kind === "dict"
          ? { kind: "dict", entries: parsed.entries }
          : { kind: "other" });
      } else {
        const end = content.indexOf(">", i);
        i = end < 0 ? n : end + 1;
        tokens.push({ kind: "other" });
      }
      continue;
    }
    if (c === "/" ) {
      i++;
      tokens.push({ kind: "name", value: decodePdfName(readWord()) });
      continue;
    }
    if ("[]{}".includes(c)) { i++; tokens.push({ kind: "other" }); continue; }
    if (c === ">") { i++; tokens.push({ kind: "other" }); continue; }
    const word = readWord();
    if (!word) { i++; continue; }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ kind: "number", value: Number(word) });
      continue;
    }
    if (word === "BI") {
      const start = i - word.length;
      const dict = new Map<string, PdfValue>();
      let foundId = false;
      for (let guard = 0; guard < 128; guard++) {
        while (i < n && " \t\r\n\f\0".includes(content[i] as string)) i++;
        if (content.startsWith("ID", i)
          && (i + 2 >= n || CONTENT_DELIMS.includes(content[i + 2] as string))) {
          i += 2;
          foundId = true;
          break;
        }
        if (content[i] !== "/") break;
        i++;
        const key = decodePdfName(readWord());
        const value = readValue();
        if (key && value && !dict.has(key)) dict.set(key, value);
      }
      if (!foundId) {
        tokens.push({
          kind: "inline", dict, encodedBytes: 0,
          start, end: i, truncated: true,
        });
        continue;
      }
      // ID 后单个空白为数据分隔（CRLF 算一个）。
      if (content[i] === "\r" && content[i + 1] === "\n") i += 2;
      else if (i < n && " \t\r\n\f\0".includes(content[i] as string)) i++;
      const dataStart = i;
      // 第 232 批：精确长度处恰为空白+EI（或流尾 EI）才
      // 按精确界定，数据内含空白+EI 不提前结束；声明
      // 长度对不上明示并回退扫描，原始长度对不上只回退。
      const exact = inlineExactLength(dict);
      let lengthMismatch: string | undefined;
      if (exact && "mismatch" in exact) lengthMismatch = exact.mismatch;
      if (exact && "length" in exact) {
        const dataEnd = dataStart + exact.length;
        const tail = content.slice(dataEnd, dataEnd + 4);
        const eiAt = /^\sEI(?=[\s()<>[\]{}/%]|$)/.exec(tail)
          ?? (/^EI(?=[\s()<>[\]{}/%]|$)/.test(tail) ? ["EI"] : null);
        if (eiAt) {
          tokens.push({
            kind: "inline", dict, encodedBytes: exact.length,
            start, end: dataEnd + eiAt[0].length, truncated: false,
          });
          i = dataEnd + eiAt[0].length;
          continue;
        }
        if (dict.has("L") || dict.has("Length")) {
          lengthMismatch = `声明长度 /L=${exact.length} 处不是 EI`;
        }
      }
      const ei = /\sEI(?=[\s()<>[\]{}/%]|$)/g;
      ei.lastIndex = dataStart;
      const m = ei.exec(content);
      if (!m) {
        tokens.push({
          kind: "inline", dict, encodedBytes: n - dataStart,
          start, end: n, truncated: true,
          ...(lengthMismatch ? { lengthMismatch } : {}),
        });
        i = n;
      } else {
        tokens.push({
          kind: "inline", dict, encodedBytes: m.index - dataStart,
          start, end: m.index + m[0].length, truncated: false,
          ...(lengthMismatch ? { lengthMismatch } : {}),
        });
        i = m.index + m[0].length;
      }
      continue;
    }
    tokens.push({ kind: "op", value: word });
  }
  return tokens;
}

/** 文本抽取前剥离内嵌图 BI…EI 全段（第 229 批：数据字节
 *  含 Tj 字样不冒充文本层；无内嵌图原样返回）。 */
function stripInlineImages(content: string): string {
  if (!content.includes("BI")) return content;
  const spans = scanContentTokens(content)
    .filter((t): t is Extract<ContentToken, { kind: "inline" }> =>
      t.kind === "inline");
  if (!spans.length) return content;
  let out = "";
  let last = 0;
  for (const s of spans) {
    out += content.slice(last, s.start) + " ";
    last = s.end;
  }
  return out + content.slice(last);
}

type Matrix = [number, number, number, number, number, number];

/** 矩阵复合：先施 m 再施 n（行向量口径，cm/Form Matrix 用）。 */
function composeMatrix(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function placementOf(page: number | undefined, m: Matrix): PdfImagePlacement {
  const round = (v: number): number => Math.round(v * 10_000) / 10_000;
  const corners: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1]]
    .map(([x, y]) => [
      m[0] * (x as number) + m[2] * (y as number) + m[4],
      m[1] * (x as number) + m[3] * (y as number) + m[5],
    ]);
  const xs = corners.map((c) => c[0] as number);
  const ys = corners.map((c) => c[1] as number);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    ...(page !== undefined ? { page } : {}),
    x: round(x),
    y: round(y),
    widthPt: round(Math.max(...xs) - x),
    heightPt: round(Math.max(...ys) - y),
    matrix: m.map(round) as Matrix,
  };
}

/**
 * 第 237 批：未挂页批注字典收集（孤儿批注、只在
 * AcroForm /Fields 里的 Widget、无页树时全部批注）。
 * 全对象递归找带 /AP 的字典（批注对象本体、Fields
 * 数组里的直写 Widget 等），但不重复扫挂页批注：
 * 页对象的 /Annots 子树、间接 /Annots 数组对象、
 * 已挂页批注对象本体的 /AP 都跳过；引用不跟随
 * （目标对象在全对象扫描里自会处理，避免重复）。
 * 不 descend 进 /AP 子树（状态子字典不是批注）。
 * 上限 max 条，超限明示截断。
 */
function orphanAnnotationDicts(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  mountedAnnotNums: Set<number>,
  mountedAnnotsArrayNums: Set<number>,
  max: number,
): {
  dicts: Extract<PdfValue, { kind: "dict" }>[];
  truncated: boolean;
} {
  const pageSet = new Set(pageNums);
  const dicts: Extract<PdfValue, { kind: "dict" }>[] = [];
  let truncated = false;
  const walk = (
    value: PdfValue | undefined,
    depth: number,
    ownerNum: number,
    isTop: boolean,
  ): void => {
    if (value === undefined || depth > 32 || truncated) return;
    if (value.kind === "array") {
      for (const item of value.items) walk(item, depth + 1, ownerNum, false);
      return;
    }
    if (value.kind !== "dict") return;
    const isMountedAnnot = isTop && mountedAnnotNums.has(ownerNum);
    if (value.entries.has("AP") && !isMountedAnnot) {
      if (dicts.length >= max) {
        truncated = true;
        return;
      }
      dicts.push(value);
    }
    for (const [key, sub] of value.entries) {
      if (key === "AP") continue;
      // 页对象的 /Annots 是挂页批注，已按页扫过不重复。
      if (isTop && pageSet.has(ownerNum) && key === "Annots") continue;
      walk(sub, depth + 1, ownerNum, false);
    }
  };
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (mountedAnnotsArrayNums.has(obj.num)) continue;
    walk(parsePdfValue(obj.dict), 0, obj.num, true);
    if (truncated) break;
  }
  return { dicts, truncated };
}

/**
 * 第 228 批：图片清单（只读列明，不导出不解码）。按页树
 * 顺序读各页 Resources（整字典可从祖先继承、近者胜）→
 * /XObject 中 /Subtype/Image 条目，Form XObject 的
 * Resources 嵌套递归（同页同一 Form 只展开一次防成环），
 * 页 /Thumb 缩略图单列标记；第 235 批另读挂页批注 /AP
 * 外观流 Resources 图片并归到批注所在页（annotation
 * 标记，同页同名同对象去重），第 236 批另扫外观流
 * Do/BI 记绘制位置与内嵌图；第 237 批未挂页/无页树
 * 批注外观同样读（annotation 标记、页属不明，绘制
 * 位置页缺省）；未被页面/批注外观资源引用、又不是 SMask/Mask
 * 掩膜的图片对象附在末尾、页属不明明示。
 * 尺寸/位深须正整数、形状不合明示警告并缺省；色彩空间
 * 认名字或数组首名（Indexed 带基色彩空间），过滤器认
 * 名字或名字数组（缩写原样）。返回的 imageStreamNums 供
 * 正文抽取排除图片流（字节含 Tj 字样不冒充文本层）。
 */
function extractImages(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
  fallbackStreams: PdfObject[] = [],
): { images: PdfImage[]; imageStreamNums: Set<number>; warnings: string[] } {
  const warnings: string[] = [];
  const images: PdfImage[] = [];
  const imageStreamNums = new Set<number>();
  const maskNums = new Set<number>();
  /** 第 230 批：备选图对象号（不单列为孤儿图）。 */
  const alternateNums = new Set<number>();
  let alternatesTruncated = false;
  let truncated = false;
  // 第 236 批：批注外观流待扫绘制（Do/BI），基变换
  // 为外观 Matrix 后平移到批注 Rect 左下；第 237 批
  // 未挂页/无页树批注 page 缺省。
  const appearanceDraws: {
    page?: number; streamNum: number; content: string;
    resources: PdfValue | undefined; base: Matrix;
  }[] = [];
  // 第 237 批：挂页批注/间接 Annots 数组登记，未挂页
  // 扫描时跳过不重复列。
  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  const appearanceDrawKeys = new Set<string>();
  let appearanceDrawsTruncated = false;
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "name" ? v.value : undefined;
  };
  const boolOf = (value: PdfValue | undefined): boolean | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "word" && (v.value === "true" || v.value === "false")
      ? v.value === "true" : undefined;
  };
  const addImage = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    meta: {
      page?: number; name?: string; objectNum?: number;
      thumbnail?: boolean; inline?: boolean; annotation?: boolean;
    },
  ): PdfImage | undefined => {
    if (meta.objectNum !== undefined) imageStreamNums.add(meta.objectNum);
    const smask = dict.entries.get("SMask");
    if (smask?.kind === "ref") maskNums.add(smask.num);
    const mask = dict.entries.get("Mask");
    if (mask?.kind === "ref") maskNums.add(mask.num);
    if (images.length >= PDF_IMAGE_MAX_ENTRIES) {
      if (!truncated) {
        truncated = true;
        warnings.push(`图片超过 ${PDF_IMAGE_MAX_ENTRIES} 张，清单已截断`);
      }
      return undefined;
    }
    const where = meta.page !== undefined
      ? `第 ${meta.page} 页${meta.annotation ? "批注外观" : ""}`
      : meta.annotation ? "批注外观（页属不明）" : "页属不明";
    const posInt = (
      key: string,
      from: Extract<PdfValue, { kind: "dict" }> = dict,
    ): number | undefined => {
      const raw = from.entries.get(key);
      if (raw === undefined) return undefined;
      const v = derefPdfValue(objects, raw, new Set());
      if (v?.kind === "number" && Number.isInteger(v.value) && v.value > 0) {
        return v.value;
      }
      warnings.push(`${where}图片 /${key} 不是正整数，该字段缺省不猜`);
      return undefined;
    };
    const entry: PdfImage = {};
    if (meta.page !== undefined) entry.page = meta.page;
    if (meta.name !== undefined) entry.name = meta.name;
    if (meta.objectNum !== undefined) entry.objectNum = meta.objectNum;
    const width = posInt("Width");
    if (width !== undefined) entry.width = width;
    const height = posInt("Height");
    if (height !== undefined) entry.height = height;
    const bpc = posInt("BitsPerComponent");
    if (bpc !== undefined) entry.bitsPerComponent = bpc;
    const csRaw = dict.entries.get("ColorSpace");
    if (csRaw !== undefined) {
      const cs = derefPdfValue(objects, csRaw, new Set());
      if (cs?.kind === "name") entry.colorSpace = cs.value;
      else if (cs?.kind === "array" && cs.items.length > 0) {
        const head = nameOf(cs.items[0]);
        if (head !== undefined) {
          const base = head === "Indexed" || head === "I"
            ? nameOf(cs.items[1]) : undefined;
          entry.colorSpace = base !== undefined ? `${head}/${base}` : head;
        } else {
          warnings.push(`${where}图片 /ColorSpace 数组首项不是名字，该字段缺省不猜`);
        }
      } else {
        warnings.push(`${where}图片 /ColorSpace 形状认不出，该字段缺省不猜`);
      }
    }
    const filterRaw = dict.entries.get("Filter");
    if (filterRaw !== undefined) {
      const filter = derefPdfValue(objects, filterRaw, new Set());
      const names = filter?.kind === "name" ? [filter.value]
        : filter?.kind === "array"
          ? filter.items.map((item) => nameOf(item))
            .filter((v): v is string => v !== undefined)
          : [];
      if (names.length > 0) entry.filters = names;
      else warnings.push(`${where}图片 /Filter 形状认不出，该字段缺省不猜`);
    }
    const lengthRaw = dict.entries.get("Length");
    if (lengthRaw !== undefined) {
      const len = derefPdfValue(objects, lengthRaw, new Set());
      if (len?.kind === "number" && Number.isInteger(len.value) && len.value >= 0) {
        entry.encodedBytes = len.value;
      } else {
        warnings.push(`${where}图片 /Length 不是非负整数，编码字节数缺省不猜`);
      }
    }
    if (boolOf(dict.entries.get("ImageMask")) === true) entry.imageMask = true;
    const interpolate = boolOf(dict.entries.get("Interpolate"));
    if (interpolate !== undefined) entry.interpolate = interpolate;
    if (smask !== undefined) entry.softMask = true;
    const intent = nameOf(dict.entries.get("Intent"));
    if (intent !== undefined) entry.intent = intent;
    const oc = derefPdfValue(objects, dict.entries.get("OC"), new Set());
    if (oc?.kind === "dict") {
      const layerName = derefPdfValue(objects, oc.entries.get("Name"), new Set());
      if (layerName?.kind === "string" && layerName.value) {
        entry.layer = layerName.value.slice(0, 200);
      }
    }
    // 第 266 批：解码细节（只列不解码不应用）。形状
    // 不合明示警告并缺省，不猜；嵌套流排除正文抽取。
    const numArrayOf = (
      value: PdfValue | undefined, max: number,
    ): number[] | undefined => {
      const v = derefPdfValue(objects, value, new Set());
      if (v?.kind !== "array" || v.items.length > max) return undefined;
      const nums: number[] = [];
      for (const item of v.items) {
        const n = derefPdfValue(objects, item, new Set());
        if (n?.kind !== "number" || !Number.isFinite(n.value)) {
          return undefined;
        }
        nums.push(n.value);
      }
      return nums;
    };
    const decodeRaw = dict.entries.get("Decode");
    if (decodeRaw !== undefined) {
      const decode = numArrayOf(decodeRaw, 64);
      if (decode && decode.length > 0 && decode.length % 2 === 0) {
        entry.decode = decode;
      } else {
        warnings.push(
          `${where}图片 /Decode 不是偶数个有限数，该字段缺省不猜`);
      }
    }
    const parmsRaw = dict.entries.get("DecodeParms")
      ?? dict.entries.get("DP");
    if (parmsRaw !== undefined) {
      const parms = derefPdfValue(objects, parmsRaw, new Set());
      const items = parms?.kind === "dict" ? [parmsRaw]
        : parms?.kind === "array" ? parms.items : undefined;
      if (!items || items.length > 32) {
        warnings.push(
          `${where}图片 /DecodeParms 形状认不出，该字段缺省不猜`);
      } else {
        const known = new Set(["Predictor", "Colors",
          "BitsPerComponent", "Columns", "EarlyChange",
          "Quality", "ColorTransform"]);
        entry.decodeParms = items.map((item) => {
          const d = derefPdfValue(objects, item, new Set());
          if (d?.kind === "word" && d.value === "null") return null;
          if (d?.kind !== "dict") {
            warnings.push(
              `${where}图片 /DecodeParms 条目不是字典或 null，该层缺省不猜`);
            return null;
          }
          const out: PdfImageDecodeParms = {};
          const intField = (
            key: string, set: (v: number) => void, min: number,
          ): void => {
            const raw = d.entries.get(key);
            if (raw === undefined) return;
            const v = derefPdfValue(objects, raw, new Set());
            if (v?.kind === "number" && Number.isInteger(v.value)
              && v.value >= min) set(v.value);
            else {
              warnings.push(
                `${where}图片 /DecodeParms /${key} 不是合规整数，该字段缺省不猜`);
            }
          };
          intField("Predictor", (v) => { out.predictor = v; }, 1);
          intField("Colors", (v) => { out.colors = v; }, 1);
          intField("BitsPerComponent",
            (v) => { out.bitsPerComponent = v; }, 1);
          intField("Columns", (v) => { out.columns = v; }, 1);
          intField("EarlyChange", (v) => { out.earlyChange = v; }, 0);
          intField("Quality", (v) => { out.quality = v; }, 0);
          intField("ColorTransform",
            (v) => { out.colorTransform = v; }, 0);
          const unknown = [...d.entries.keys()]
            .filter((k) => !known.has(k)).slice(0, 32);
          if (unknown.length) out.unknownKeys = unknown;
          return out;
        });
      }
    }
    if (mask !== undefined) {
      const maskValue = derefPdfValue(objects, mask, new Set());
      if (maskValue?.kind === "array") {
        const ranges = numArrayOf(mask, 64);
        if (ranges && ranges.length > 0 && ranges.length % 2 === 0
          && ranges.every((v) => Number.isInteger(v) && v >= 0)) {
          entry.mask = { kind: "color-key", ranges };
        } else {
          warnings.push(
            `${where}图片 /Mask 颜色键不是偶数个非负整数，该字段缺省不猜`);
        }
      } else if (maskValue?.kind === "dict") {
        const stencil: PdfImageMask = { kind: "stencil" };
        if (mask.kind === "ref") stencil.objectNum = mask.num;
        const mw = posInt("Width", maskValue);
        if (mw !== undefined) stencil.width = mw;
        const mh = posInt("Height", maskValue);
        if (mh !== undefined) stencil.height = mh;
        const mf = derefPdfValue(
          objects, maskValue.entries.get("Filter"), new Set());
        const mfNames = mf?.kind === "name" ? [mf.value]
          : mf?.kind === "array"
            ? mf.items.map((i) => nameOf(i))
              .filter((v): v is string => v !== undefined)
            : [];
        if (mfNames.length) stencil.filters = mfNames;
        const ml = derefPdfValue(
          objects, maskValue.entries.get("Length"), new Set());
        if (ml?.kind === "number" && Number.isInteger(ml.value)
          && ml.value >= 0) stencil.encodedBytes = ml.value;
        const md = numArrayOf(maskValue.entries.get("Decode"), 64);
        if (md && md.length > 0 && md.length % 2 === 0) {
          stencil.decode = md;
        } else if (maskValue.entries.has("Decode")) {
          warnings.push(
            `${where}图片模板掩膜 /Decode 不是偶数个有限数，该字段缺省不猜`);
        }
        entry.mask = stencil;
      } else {
        warnings.push(
          `${where}图片 /Mask 形状认不出或引用缺失，该字段缺省不猜`);
      }
    }
    const smidRaw = dict.entries.get("SMaskInData");
    if (smidRaw !== undefined) {
      const v = derefPdfValue(objects, smidRaw, new Set());
      if (v?.kind === "number" && [0, 1, 2].includes(v.value)) {
        entry.softMaskInData = v.value;
      } else {
        warnings.push(
          `${where}图片 /SMaskInData 不是 0/1/2，该字段缺省不猜`);
      }
    }
    const opiRaw = dict.entries.get("OPI");
    if (opiRaw !== undefined) {
      const opi = derefPdfValue(objects, opiRaw, new Set());
      if (opi?.kind !== "dict" || opi.entries.size === 0) {
        warnings.push(`${where}图片 /OPI 不是非空字典，该字段缺省不猜`);
      } else {
        entry.opiVersions = [...opi.entries.keys()].slice(0, 8);
        entry.opiHasFile = [...opi.entries.values()].some((sub) => {
          const d = derefPdfValue(objects, sub, new Set());
          return d?.kind === "dict" && d.entries.has("F");
        });
      }
    }
    const idRaw = dict.entries.get("ID");
    if (idRaw !== undefined) {
      const v = derefPdfValue(objects, idRaw, new Set());
      if (v?.kind === "string" && v.value) {
        entry.id = v.value.slice(0, 200);
      } else {
        warnings.push(`${where}图片 /ID 不是非空字符串，该字段缺省不猜`);
      }
    }
    const spRaw = dict.entries.get("StructParent");
    if (spRaw !== undefined) {
      const v = derefPdfValue(objects, spRaw, new Set());
      if (v?.kind === "number" && Number.isInteger(v.value)
        && v.value >= 0) entry.structParent = v.value;
      else {
        warnings.push(
          `${where}图片 /StructParent 不是非负整数，该字段缺省不猜`);
      }
    }
    // Metadata/PieceInfo/AF 嵌套流排除正文（有界递归）。
    const excludeNested = (
      value: PdfValue | undefined, depth: number,
      seen: Set<number>, budget: { left: number },
    ): void => {
      if (!value || depth > 4 || budget.left-- <= 0) return;
      if (value.kind === "ref") {
        if (seen.has(value.num)) return;
        seen.add(value.num);
        const obj = objects.get(value.num);
        if (obj?.stream !== null && obj?.stream !== undefined) {
          imageStreamNums.add(value.num);
        }
        const d = derefPdfValue(objects, value, new Set());
        if (d?.kind === "dict") {
          for (const sub of d.entries.values()) {
            excludeNested(sub, depth + 1, seen, budget);
          }
        } else if (d?.kind === "array") {
          for (const sub of d.items) {
            excludeNested(sub, depth + 1, seen, budget);
          }
        }
      } else if (value.kind === "dict") {
        for (const sub of value.entries.values()) {
          excludeNested(sub, depth + 1, seen, budget);
        }
      } else if (value.kind === "array") {
        for (const sub of value.items) {
          excludeNested(sub, depth + 1, seen, budget);
        }
      }
    };
    const metadataRaw = dict.entries.get("Metadata");
    if (metadataRaw !== undefined) {
      excludeNested(metadataRaw, 0, new Set(), { left: 100 });
      const obj = metadataRaw.kind === "ref"
        ? objects.get(metadataRaw.num) : undefined;
      if (obj?.stream) entry.metadataBytes = obj.stream.length;
      else {
        warnings.push(
          `${where}图片 /Metadata 不是可读流，元数据字节数缺省不猜`);
      }
    }
    const pieceRaw = dict.entries.get("PieceInfo");
    if (pieceRaw !== undefined) {
      excludeNested(pieceRaw, 0, new Set(), { left: 100 });
      const piece = derefPdfValue(objects, pieceRaw, new Set());
      if (piece?.kind === "dict") entry.pieceInfoApps = piece.entries.size;
      else {
        warnings.push(
          `${where}图片 /PieceInfo 不是字典，该字段缺省不猜`);
      }
    }
    const afRaw = dict.entries.get("AF");
    if (afRaw !== undefined) {
      excludeNested(afRaw, 0, new Set(), { left: 100 });
      const af = derefPdfValue(objects, afRaw, new Set());
      if (af?.kind === "array") entry.associatedFiles = af.items.length;
      else if (af?.kind === "dict") entry.associatedFiles = 1;
      else {
        warnings.push(`${where}图片 /AF 形状认不出，该字段缺省不猜`);
      }
    }
    if (meta.thumbnail) entry.thumbnail = true;
    if (meta.inline) entry.inline = true;
    if (meta.annotation) entry.annotation = true;
    if (meta.objectNum !== undefined
      && objects.get(meta.objectNum)?.stream === null) {
      warnings.push(`${where}图片对象 ${meta.objectNum} 无流数据，清单只列字典字段`);
    }
    // 第 230 批：/Alternates 备选图（只列不导出）。备选图
    // 对象登记 alternateNums，不再单列为孤儿图；其流同样
    // 从正文抽取排除，掩膜同样不单列。
    const alternatesRaw = dict.entries.get("Alternates");
    if (alternatesRaw !== undefined) {
      const alternates = derefPdfValue(objects, alternatesRaw, new Set());
      if (alternates?.kind !== "array") {
        warnings.push(`${where}图片 /Alternates 不是数组，备选图未读不猜`);
      } else {
        const list: PdfImageAlternate[] = [];
        for (const item of alternates.items) {
          if (list.length >= PDF_IMAGE_MAX_ALTERNATES) {
            if (!alternatesTruncated) {
              alternatesTruncated = true;
              warnings.push(
                `图片备选图超过 ${PDF_IMAGE_MAX_ALTERNATES} 幅，其余未列`);
            }
            break;
          }
          const altDict = derefPdfValue(objects, item, new Set());
          if (altDict?.kind !== "dict") {
            warnings.push(`${where}图片备选图条目不是字典，该条跳过`);
            continue;
          }
          const imageRef = altDict.entries.get("Image");
          const imageDict = derefPdfValue(objects, imageRef, new Set());
          if (imageDict?.kind !== "dict") {
            warnings.push(
              `${where}图片备选图 /Image 对象不存在或不是字典，该条跳过`);
            continue;
          }
          const alt: PdfImageAlternate = {};
          if (imageRef?.kind === "ref") {
            alt.objectNum = imageRef.num;
            alternateNums.add(imageRef.num);
            imageStreamNums.add(imageRef.num);
          }
          const altSmask = imageDict.entries.get("SMask");
          if (altSmask?.kind === "ref") maskNums.add(altSmask.num);
          const altMask = imageDict.entries.get("Mask");
          if (altMask?.kind === "ref") maskNums.add(altMask.num);
          const altWidth = posInt("Width", imageDict);
          if (altWidth !== undefined) alt.width = altWidth;
          const altHeight = posInt("Height", imageDict);
          if (altHeight !== undefined) alt.height = altHeight;
          const altBpc = posInt("BitsPerComponent", imageDict);
          if (altBpc !== undefined) alt.bitsPerComponent = altBpc;
          const altCsRaw = imageDict.entries.get("ColorSpace");
          if (altCsRaw !== undefined) {
            const cs = derefPdfValue(objects, altCsRaw, new Set());
            if (cs?.kind === "name") alt.colorSpace = cs.value;
            else if (cs?.kind === "array" && cs.items.length > 0) {
              const head = nameOf(cs.items[0]);
              if (head !== undefined) {
                const base = head === "Indexed" || head === "I"
                  ? nameOf(cs.items[1]) : undefined;
                alt.colorSpace = base !== undefined ? `${head}/${base}` : head;
              } else {
                warnings.push(
                  `${where}备选图 /ColorSpace 数组首项不是名字，该字段缺省不猜`);
              }
            } else {
              warnings.push(
                `${where}备选图 /ColorSpace 形状认不出，该字段缺省不猜`);
            }
          }
          const altFilterRaw = imageDict.entries.get("Filter");
          if (altFilterRaw !== undefined) {
            const filter = derefPdfValue(objects, altFilterRaw, new Set());
            const names = filter?.kind === "name" ? [filter.value]
              : filter?.kind === "array"
                ? filter.items.map((f) => nameOf(f))
                  .filter((v): v is string => v !== undefined)
                : [];
            if (names.length > 0) alt.filters = names;
            else {
              warnings.push(
                `${where}备选图 /Filter 形状认不出，该字段缺省不猜`);
            }
          }
          const altLengthRaw = imageDict.entries.get("Length");
          if (altLengthRaw !== undefined) {
            const len = derefPdfValue(objects, altLengthRaw, new Set());
            if (len?.kind === "number" && Number.isInteger(len.value)
              && len.value >= 0) {
              alt.encodedBytes = len.value;
            } else {
              warnings.push(
                `${where}备选图 /Length 不是非负整数，编码字节数缺省不猜`);
            }
          }
          const defaultForPrinting = boolOf(
            altDict.entries.get("DefaultForPrinting"));
          if (defaultForPrinting !== undefined) {
            alt.defaultForPrinting = defaultForPrinting;
          }
          const altOc = derefPdfValue(
            objects, altDict.entries.get("OC"), new Set());
          if (altOc?.kind === "dict") {
            const layerName = derefPdfValue(
              objects, altOc.entries.get("Name"), new Set());
            if (layerName?.kind === "string" && layerName.value) {
              alt.layer = layerName.value.slice(0, 200);
            }
          }
          list.push(alt);
        }
        if (list.length) entry.alternates = list;
      }
    }
    images.push(entry);
    return entry;
  };
  const walkXObjects = (
    resources: PdfValue | undefined,
    page: number | undefined,
    depth: number,
    formVisited: Set<number>,
    annotation = false,
    annotationSeen?: Set<string>,
  ): void => {
    const where = page !== undefined
      ? `第 ${page} 页${annotation ? "批注外观" : ""}`
      : annotation ? "批注外观（页属不明）" : "页属不明";
    const res = derefPdfValue(objects, resources, new Set());
    if (res?.kind !== "dict") return;
    const xobjects = derefPdfValue(objects, res.entries.get("XObject"), new Set());
    if (xobjects === undefined) return;
    if (xobjects.kind !== "dict") {
      warnings.push(`${where} /XObject 不是字典，该处图片未读`);
      return;
    }
    for (const [name, value] of xobjects.entries) {
      const objectNum = value.kind === "ref" ? value.num : undefined;
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind !== "dict") {
        warnings.push(`${where} XObject /${name} 对象不存在或不是字典，跳过`);
        continue;
      }
      const subtype = nameOf(dict.entries.get("Subtype"));
      if (subtype === "Image") {
        // 第 235 批：同页多个批注外观引用同名同图只列一次
        // （N/R/D 共用外观或多批注共用图），页资源同图
        // 仍各列（来源不同）。
        if (annotation && annotationSeen) {
          const dim = (k: string): string => {
            const v = derefPdfValue(objects, dict.entries.get(k), new Set());
            return v?.kind === "number" ? String(v.value) : "?";
          };
          const key = objectNum !== undefined
            ? `${name}#${objectNum}`
            : `${name}#${dim("Width")}x${dim("Height")}/${dim("Length")}`;
          if (annotationSeen.has(key)) continue;
          annotationSeen.add(key);
        }
        addImage(dict, {
          ...(page !== undefined ? { page } : {}),
          name, annotation,
          ...(objectNum !== undefined ? { objectNum } : {}),
        });
      } else if (subtype === "Form") {
        if (objectNum !== undefined) {
          if (formVisited.has(objectNum)) continue;
          formVisited.add(objectNum);
        }
        if (depth >= PDF_IMAGE_MAX_FORM_DEPTH) {
          warnings.push(`${where} Form XObject 嵌套超过 ${PDF_IMAGE_MAX_FORM_DEPTH} 层，更深图片未读`);
          continue;
        }
        walkXObjects(dict.entries.get("Resources"), page, depth + 1,
          formVisited, annotation, annotationSeen);
      } else if (subtype === undefined) {
        warnings.push(`${where} XObject /${name} 缺 /Subtype，跳过不猜`);
      }
      // 其余 Subtype（PS 等）不是图片，忽略不警告。
    }
  };
  // 第 235/236/237 批：批注外观图片与绘制待扫，挂页
  // （page 有值）与未挂页/无页树（page 缺省）共用。
  // 只认 N/R/D 与状态子字典，未知键/形状不合跳过；
  // 外观无 Resources 时不拿页资源冒充、不重复列。
  const numTuple = (
    value: PdfValue | undefined, len: number,
  ): number[] | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind !== "array" || v.items.length !== len) return undefined;
    const nums = v.items.map((item) => {
      const n = derefPdfValue(objects, item, new Set());
      return n?.kind === "number" ? n.value : Number.NaN;
    });
    return nums.every(Number.isFinite) ? nums : undefined;
  };
  interface AnnotImageCtx {
    page?: number;
    seen: Set<string>;
    streams: Set<number>;
    rectWarned: boolean;
  }
  const walkAppearance = (
    value: PdfValue, depth: number, rect: number[] | undefined,
    ctx: AnnotImageCtx,
  ): void => {
    if (depth > 32) return;
    const objectNum = value.kind === "ref" ? value.num : undefined;
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") return;
    const hasStream = objectNum !== undefined
      && objects.get(objectNum)?.stream != null;
    const looksLikeStream = hasStream
      || nameOf(dict.entries.get("Subtype")) === "Form"
      || dict.entries.has("BBox")
      || dict.entries.has("Resources");
    if (!looksLikeStream) {
      // 状态子字典：逐状态值再判外观流。
      for (const sub of dict.entries.values()) {
        walkAppearance(sub, depth + 1, rect, ctx);
      }
      return;
    }
    if (objectNum === undefined || !ctx.streams.has(objectNum)) {
      if (objectNum !== undefined) ctx.streams.add(objectNum);
      if (dict.entries.has("Resources")) {
        walkXObjects(dict.entries.get("Resources"), ctx.page, 0,
          new Set(), true, ctx.seen);
      }
    }
    // 第 236 批：外观流绘制待扫。同流同 Rect 只扫
    // 一次（N/R/D 共用不重复记位置/内嵌图），同流
    // 不同 Rect（多批注共用外观）逐处记。
    if (objectNum === undefined || !hasStream) return;
    const rectKey = rect ? rect.join(",") : "?";
    const drawKey = `${ctx.page ?? "orphan"}#${objectNum}#${rectKey}`;
    if (appearanceDrawKeys.has(drawKey)) return;
    appearanceDrawKeys.add(drawKey);
    if (appearanceDraws.length >= PDF_IMAGE_MAX_TOTAL_PLACEMENTS) {
      if (!appearanceDrawsTruncated) {
        appearanceDrawsTruncated = true;
        warnings.push(
          `批注外观流超过 ${PDF_IMAGE_MAX_TOTAL_PLACEMENTS} 处，`
          + "其余外观绘制位置/内嵌图未读");
      }
      return;
    }
    const matrixNums = numTuple(dict.entries.get("Matrix"), 6);
    const matrix: Matrix = matrixNums
      ? matrixNums as Matrix : [1, 0, 0, 1, 0, 0];
    let base: Matrix = matrix;
    if (rect) {
      base = composeMatrix(matrix, [
        1, 0, 0, 1,
        Math.min(rect[0] as number, rect[2] as number),
        Math.min(rect[1] as number, rect[3] as number),
      ]);
    } else if (!ctx.rectWarned) {
      ctx.rectWarned = true;
      warnings.push(ctx.page !== undefined
        ? `第 ${ctx.page} 页批注 /Rect 形状不合，`
          + "外观绘制位置按外观坐标列不猜页位置"
        : "未挂页批注 /Rect 形状不合，"
          + "外观绘制位置按外观坐标列不猜页位置");
    }
    appearanceDraws.push({
      ...(ctx.page !== undefined ? { page: ctx.page } : {}),
      streamNum: objectNum,
      content: objects.get(objectNum)?.stream as string,
      resources: dict.entries.has("Resources")
        ? dict.entries.get("Resources") : undefined,
      base,
    });
  };
  const scanAnnotationDict = (
    dict: Extract<PdfValue, { kind: "dict" }>, ctx: AnnotImageCtx,
  ): void => {
    const ap = derefPdfValue(objects, dict.entries.get("AP"), new Set());
    if (ap?.kind !== "dict") return;
    const rect = numTuple(dict.entries.get("Rect"), 4);
    for (const key of ["N", "R", "D"]) {
      const value = ap.entries.get(key);
      if (value !== undefined) walkAppearance(value, 0, rect, ctx);
    }
  };
  const pageResources: (PdfValue | undefined)[] = [];
  for (const [idx, pageNum] of pageNums.entries()) {
    const page = idx + 1;
    const ownObj = objects.get(pageNum);
    const own = ownObj ? parsePdfValue(ownObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    let resources: PdfValue | undefined;
    for (const dict of [own, ...ancestors]) {
      if (dict?.kind === "dict" && dict.entries.has("Resources")) {
        resources = dict.entries.get("Resources");
        walkXObjects(resources, page, 0, new Set());
        break;
      }
    }
    pageResources.push(resources);
    if (own?.kind === "dict" && own.entries.has("Thumb")) {
      const thumb = own.entries.get("Thumb") as PdfValue;
      const dict = derefPdfValue(objects, thumb, new Set());
      if (dict?.kind === "dict") {
        addImage(dict, {
          page,
          ...(thumb.kind === "ref" ? { objectNum: thumb.num } : {}),
          thumbnail: true,
        });
      } else {
        warnings.push(`第 ${page} 页 /Thumb 对象不存在或不是字典，缩略图跳过`);
      }
    }
    // 第 235 批：挂页批注 /AP 外观流 Resources 图片归到
    // 批注所在页（图章/表单 Widget 外观图不在页资源里）。
    if (own?.kind === "dict") {
      const annotsRaw = own.entries.get("Annots");
      if (annotsRaw?.kind === "ref") {
        mountedAnnotsArrayNums.add(annotsRaw.num);
      }
      const annots = derefPdfValue(objects, annotsRaw, new Set());
      if (annots?.kind === "array") {
        const ctx: AnnotImageCtx = {
          page, seen: new Set(), streams: new Set(), rectWarned: false,
        };
        let scanned = 0;
        let scanTruncated = false;
        for (const item of annots.items) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          if (scanned >= PDF_IMAGE_MAX_ENTRIES) {
            if (!scanTruncated) {
              scanTruncated = true;
              warnings.push(
                `第 ${page} 页批注超过 ${PDF_IMAGE_MAX_ENTRIES} 条，`
                + "其余批注外观图片未读");
            }
            break;
          }
          scanned++;
          const dict = derefPdfValue(objects, item, new Set());
          if (dict?.kind !== "dict") continue;
          scanAnnotationDict(dict, ctx);
        }
      }
    }
  }
  // 第 237 批：未挂页/无页树批注外观图片与绘制（孤儿
  // 批注、只在 AcroForm /Fields 里的 Widget）：带
  // annotation 标记、页属不明，同名同对象去重。
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_IMAGE_MAX_ENTRIES);
    if (orphan.truncated) {
      warnings.push(
        `未挂页批注超过 ${PDF_IMAGE_MAX_ENTRIES} 条，`
        + "其余批注外观图片未读");
    }
    const ctx: AnnotImageCtx = {
      seen: new Set(), streams: new Set(), rectWarned: false,
    };
    for (const dict of orphan.dicts) scanAnnotationDict(dict, ctx);
  }
  // 第 229 批：绘制位置与内嵌图。扫页内容流 q/Q/cm/Do
  // 追踪 CTM；Form XObject 按 Matrix 复合、Resources
  // 递归（无 Resources 时继承调用处，成环栈防递归）。
  // Do 名字不在资源/形状不合明示警告（同页同名只报
  // 一次）；placements 每图上限与总上限明示截断。
  let totalPlacements = 0;
  let placementsTruncated = false;
  const addPlacement = (
    entry: PdfImage, page: number | undefined, m: Matrix,
  ): void => {
    if (totalPlacements >= PDF_IMAGE_MAX_TOTAL_PLACEMENTS
      || (entry.placements?.length ?? 0) >= PDF_IMAGE_MAX_PLACEMENTS) {
      if (!placementsTruncated) {
        placementsTruncated = true;
        warnings.push(
          `图片绘制位置超过上限（每图 ${PDF_IMAGE_MAX_PLACEMENTS} 处/总 ${PDF_IMAGE_MAX_TOTAL_PLACEMENTS} 处），其余未列`);
      }
      return;
    }
    totalPlacements++;
    (entry.placements ??= []).push(placementOf(page, m));
  };
  interface XObjectRef {
    subtype?: string;
    objectNum?: number;
    dict: Extract<PdfValue, { kind: "dict" }>;
  }
  const xobjectMap = (resources: PdfValue | undefined): Map<string, XObjectRef> => {
    const map = new Map<string, XObjectRef>();
    const res = derefPdfValue(objects, resources, new Set());
    if (res?.kind !== "dict") return map;
    const xobjects = derefPdfValue(objects, res.entries.get("XObject"), new Set());
    if (xobjects?.kind !== "dict") return map;
    for (const [name, value] of xobjects.entries) {
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind !== "dict") continue;
      const subtype = nameOf(dict.entries.get("Subtype"));
      map.set(name, {
        ...(subtype !== undefined ? { subtype } : {}),
        ...(value.kind === "ref" ? { objectNum: value.num } : {}),
        dict,
      });
    }
    return map;
  };
  const inlineDict = (
    raw: Map<string, PdfValue>,
  ): Extract<PdfValue, { kind: "dict" }> => {
    // BI 缩写与全名同认：W/H/BPC/CS/F/IM/I/D/DP。
    const alias: Record<string, string> = {
      W: "Width", H: "Height", BPC: "BitsPerComponent",
      CS: "ColorSpace", F: "Filter", IM: "ImageMask",
      I: "Interpolate", D: "Decode", DP: "DecodeParms",
      Width: "Width", Height: "Height",
      BitsPerComponent: "BitsPerComponent", ColorSpace: "ColorSpace",
      Filter: "Filter", ImageMask: "ImageMask", Interpolate: "Interpolate",
      Decode: "Decode", DecodeParms: "DecodeParms",
    };
    const csAlias: Record<string, string> = {
      G: "DeviceGray", RGB: "DeviceRGB", CMYK: "DeviceCMYK", I: "Indexed",
    };
    const filterAlias: Record<string, string> = {
      AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode",
      Fl: "FlateDecode", RL: "RunLengthDecode", CCITTFax: "CCITTFaxDecode",
      CCF: "CCITTFaxDecode", DCT: "DCTDecode",
    };
    const entries = new Map<string, PdfValue>();
    for (const [key, value] of raw) {
      const full = alias[key];
      if (!full || entries.has(full)) continue;
      let v = value;
      if (full === "ColorSpace" && v.kind === "name") {
        v = { kind: "name", value: csAlias[v.value] ?? v.value };
      } else if (full === "ColorSpace" && v.kind === "array") {
        v = {
          kind: "array",
          items: v.items.map((item, idx) => idx === 0 && item.kind === "name"
            ? { kind: "name" as const, value: csAlias[item.value] ?? item.value }
            : item),
        };
      } else if (full === "Filter" && v.kind === "name") {
        v = { kind: "name", value: filterAlias[v.value] ?? v.value };
      } else if (full === "Filter" && v.kind === "array") {
        v = {
          kind: "array",
          items: v.items.map((item) => item.kind === "name"
            ? { kind: "name" as const, value: filterAlias[item.value] ?? item.value }
            : item),
        };
      }
      entries.set(full, v);
    }
    return { kind: "dict", entries };
  };
  const scanDraws = (
    content: string,
    page: number | undefined,
    resources: PdfValue | undefined,
    base: Matrix,
    formStack: Set<number>,
    depth: number,
    warned: Set<string>,
    annotation = false,
  ): void => {
    const where = page !== undefined
      ? `第 ${page} 页${annotation ? "批注外观" : ""}`
      : annotation ? "批注外观（页属不明）" : undefined;
    let ctm: Matrix = base;
    const stack: Matrix[] = [];
    let operands: ContentToken[] = [];
    const map = xobjectMap(resources);
    for (const tok of scanContentTokens(content)) {
      if (tok.kind === "inline") {
        const dict = inlineDict(tok.dict);
        dict.entries.set("Length", { kind: "number", value: tok.encodedBytes });
        const entry = addImage(dict, {
          ...(page !== undefined ? { page } : {}),
          inline: true,
          ...(annotation ? { annotation: true } : {}),
        });
        if (entry && (page !== undefined || annotation)) {
          addPlacement(entry, page, ctm);
        }
        if (tok.truncated) {
          warnings.push(where !== undefined
            ? `${where}内嵌图片 BI/EI 不完整（缺 ID 或 EI），已按现有部分列明`
            : "内嵌图片 BI/EI 不完整（缺 ID 或 EI），已按现有部分列明");
        }
        if (tok.lengthMismatch) {
          warnings.push(where !== undefined
            ? `${where}内嵌图片${tok.lengthMismatch}，已按空白+EI 扫描定界列明`
            : `内嵌图片${tok.lengthMismatch}，已按空白+EI 扫描定界列明`);
        }
        operands = [];
        continue;
      }
      if (tok.kind !== "op") { operands.push(tok); continue; }
      const nums = operands
        .filter((o): o is Extract<ContentToken, { kind: "number" }> =>
          o.kind === "number")
        .map((o) => o.value);
      if (tok.value === "q") stack.push(ctm);
      else if (tok.value === "Q") {
        const prev = stack.pop();
        if (prev) ctm = prev;
      } else if (tok.value === "cm") {
        if (nums.length === 6 && nums.every(Number.isFinite)) {
          ctm = composeMatrix(nums as Matrix, ctm);
        } else if (where !== undefined && !warned.has("cm")) {
          warned.add("cm");
          warnings.push(`${where} cm 操作数不是 6 个有限数，该变换跳过不猜`);
        }
      } else if (tok.value === "Do"
        && (page !== undefined || annotation)) {
        const nameTok = operands.find(
          (o): o is Extract<ContentToken, { kind: "name" }> => o.kind === "name");
        const ref = nameTok ? map.get(nameTok.value) : undefined;
        if (!nameTok || !ref) {
          const key = `do:${nameTok?.value ?? ""}`;
          if (!warned.has(key)) {
            warned.add(key);
            warnings.push(
              `${where}${annotation ? "" : "内容流"} Do /${nameTok?.value ?? "?"} 未在资源中定位，绘制位置未列`);
          }
        } else if (ref.subtype === "Image") {
          // 同一图片对象异名引用时按资源名归属（第 237 批
          // 未挂页多批注异名同图），同名再按对象号区分。
          const candidates = images.filter((im) => !im.thumbnail
            && !im.inline && Boolean(im.annotation) === annotation
            && im.page === page);
          const entry = candidates.find((im) => im.name === nameTok.value
              && (ref.objectNum === undefined
                || im.objectNum === ref.objectNum))
            ?? candidates.find((im) => im.name === nameTok.value)
            ?? (ref.objectNum !== undefined
              ? candidates.find((im) => im.objectNum === ref.objectNum)
              : undefined);
          if (entry) addPlacement(entry, page, ctm);
        } else if (ref.subtype === "Form") {
          if (depth >= PDF_IMAGE_MAX_FORM_DEPTH) {
            if (!warned.has("form-depth")) {
              warned.add("form-depth");
              warnings.push(
                `${where} Form XObject 绘制嵌套超过 ${PDF_IMAGE_MAX_FORM_DEPTH} 层，更深绘制未列`);
            }
          } else if (ref.objectNum !== undefined && formStack.has(ref.objectNum)) {
            if (!warned.has(`form-cycle:${ref.objectNum}`)) {
              warned.add(`form-cycle:${ref.objectNum}`);
              warnings.push(`${where} Form XObject /${nameTok.value} 递归引用自身，跳过不猜`);
            }
          } else {
            const formObj = ref.objectNum !== undefined
              ? objects.get(ref.objectNum) : undefined;
            if (formObj?.stream != null) {
              const matrixRaw = derefPdfValue(
                objects, ref.dict.entries.get("Matrix"), new Set());
              const matrixNums = matrixRaw?.kind === "array"
                ? matrixRaw.items.map((item) => {
                  const v = derefPdfValue(objects, item, new Set());
                  return v?.kind === "number" ? v.value : Number.NaN;
                })
                : [];
              const formMatrix: Matrix = matrixNums.length === 6
                && matrixNums.every(Number.isFinite)
                ? matrixNums as Matrix : [1, 0, 0, 1, 0, 0];
              if (matrixRaw !== undefined && formMatrix.join() === "1,0,0,1,0,0"
                && matrixNums.join() !== "1,0,0,1,0,0"
                && !warned.has(`form-matrix:${nameTok.value}`)) {
                warned.add(`form-matrix:${nameTok.value}`);
                warnings.push(
                  `${where} Form XObject /${nameTok.value} /Matrix 形状不合，按单位矩阵列位置`);
              }
              const formResources = ref.dict.entries.has("Resources")
                ? ref.dict.entries.get("Resources") : resources;
              const nextStack = new Set(formStack);
              if (ref.objectNum !== undefined) nextStack.add(ref.objectNum);
              scanDraws(formObj.stream, page, formResources,
                composeMatrix(formMatrix, ctm), nextStack, depth + 1, warned,
                annotation);
            }
          }
        }
        // 其余 Subtype（PS 等）不是图片/Form，忽略。
      }
      operands = [];
    }
  };
  if (pageNums.length > 0) {
    for (const [idx, pageNum] of pageNums.entries()) {
      const ownObj = objects.get(pageNum);
      const refs = ownObj ? dictRefs(ownObj.dict, "Contents") : [];
      const content = refs
        .map((num) => objects.get(num)?.stream)
        .filter((s): s is string => s != null)
        .join("\n");
      if (content) {
        scanDraws(content, idx + 1, pageResources[idx],
          [1, 0, 0, 1, 0, 0], new Set(), 0, new Set());
      }
    }
    // 第 236/237 批：批注外观流绘制（Do 位置记到
    // annotation 图片条目，BI/EI 内嵌图带 annotation
    // 标记；未挂页页属不明；外观无 Resources 时 Do
    // 不拿页资源定位）。
    for (const draw of appearanceDraws) {
      scanDraws(draw.content, draw.page, draw.resources,
        draw.base, new Set(), 0, new Set(), true);
    }
  } else {
    // 第 237 批：无页树批注外观同样扫绘制/内嵌图；
    // 其余回退流内嵌图仍入清单（页属不明），Do 无
    // 资源可定位不猜，外观流不重复扫。
    for (const draw of appearanceDraws) {
      scanDraws(draw.content, draw.page, draw.resources,
        draw.base, new Set(), 0, new Set(), true);
    }
    const appearanceStreamNums = new Set(
      appearanceDraws.map((d) => d.streamNum));
    for (const obj of fallbackStreams) {
      if (obj.stream != null && !appearanceStreamNums.has(obj.num)) {
        scanDraws(obj.stream, undefined, undefined,
          [1, 0, 0, 1, 0, 0], new Set(), 0, new Set());
      }
    }
  }
  // 孤儿图：未被页面资源/缩略图引用、又不是掩膜的图片对象。
  const listedNums = new Set(images
    .map((im) => im.objectNum)
    .filter((v): v is number => v !== undefined));
  let orphans = 0;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (!/\/Subtype\s*\/Image(?![a-zA-Z])/.test(obj.dict)) continue;
    imageStreamNums.add(obj.num);
    if (listedNums.has(obj.num) || maskNums.has(obj.num)
      || alternateNums.has(obj.num)) continue;
    const dict = parsePdfValue(obj.dict);
    if (dict?.kind !== "dict") continue;
    orphans++;
    addImage(dict, { objectNum: obj.num });
  }
  if (orphans > 0) {
    warnings.push(pageNums.length === 0
      ? `无可用页树，${orphans} 张图片页属不明已列在清单中`
      : `${orphans} 张图片未被页面/批注外观资源引用，已列在清单末尾页属不明`);
  }
  return { images, imageStreamNums, warnings };
}

export const PDF_FONT_MAX_ENTRIES = 1000;
const PDF_FONT_MAX_FORM_DEPTH = 32;
const PDF_FONT_SUBTYPES = new Set([
  "Type1", "MMType1", "TrueType", "Type3", "Type0",
  "CIDFontType0", "CIDFontType2",
]);

/**
 * 第 233 批：字体清单（只读列明，不导出字体文件）。按页树
 * 顺序读各页 Resources（整字典可从祖先继承、近者胜）→
 * /Font 条目，Form XObject 的 Resources 嵌套递归（同页
 * 同一 Form 只展开一次防成环），AcroForm /DR 默认资源
 * 字体单列标记；第 234 批另读挂页批注 /AP 外观流
 * Resources 字体并归到批注所在页（annotation 标记，
 * 同页同名同对象去重）；第 237 批未挂页/无页树批注
 * 外观字体同样读（annotation 标记、页属不明）；未被
 * 资源引用的字体对象附在末尾、页属
 * 不明明示（Type0 的后代 CID 字体不单列）。条目列
 * Subtype/BaseFont（ABCDEF+ 子集前缀明示）/Encoding
 * （名字或字典 BaseEncoding + Differences 字形名数）/
 * ToUnicode 有无/嵌入状态（FontDescriptor 含
 * FontFile/2/3 为已嵌入，有描述符无字体文件明示未嵌入，
 * 无描述符缺省不猜；Type0 描述符在后代 CID 字体里）/
 * FirstChar/LastChar/Widths 数/DW/CIDSystemInfo/Type3
 * CharProcs 数；第 265 批另列描述符细节（字族/粗细/
 * 标志解码/度量/CharSet 字形数）、字体文件字节与
 * 子类型、CID /W 宽度组与声明数/DW2/CIDToGIDMap、
 * Type3 FontBBox/FontMatrix；第 296 批另列 ToUnicode
 * CMap 对象/字节/码长/映射数与 bfchar·bfrange·
 * codespace 计数、/Differences 码段与可解/未解数、
 * 编码字典与字体字典未识别键（只列名不列值、嵌套流
 * 排除正文）。形状不合明示警告并缺省。返回的
 * fontStreamNums（字体文件/ToUnicode/CharProcs 流）供
 * 正文抽取排除，字节含 Tj 字样不冒充文本层。
 */
function extractFonts(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): { fonts: PdfFont[]; fontStreamNums: Set<number>; warnings: string[] } {
  const warnings: string[] = [];
  const fonts: PdfFont[] = [];
  const fontStreamNums = new Set<number>();
  const descendantNums = new Set<number>();
  let truncated = false;
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "name" ? v.value : undefined;
  };
  const stringOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "string" && v.value
      ? v.value.slice(0, 200) : undefined;
  };
  // 第 296 批：未识别键值里的嵌套流排除正文抽取
  // （有界递归，口径同图片 Metadata/PieceInfo/AF）。
  const excludeNestedStreams = (
    value: PdfValue | undefined, into: Set<number>,
  ): void => {
    const walk = (
      v: PdfValue | undefined, depth: number,
      seen: Set<number>, budget: { left: number },
    ): void => {
      if (!v || depth > 4 || budget.left-- <= 0) return;
      if (v.kind === "ref") {
        if (seen.has(v.num)) return;
        seen.add(v.num);
        const obj = objects.get(v.num);
        if (obj?.stream !== null && obj?.stream !== undefined) {
          into.add(v.num);
        }
        const d = derefPdfValue(objects, v, new Set());
        if (d?.kind === "dict") {
          for (const sub of d.entries.values()) {
            walk(sub, depth + 1, seen, budget);
          }
        } else if (d?.kind === "array") {
          for (const sub of d.items) {
            walk(sub, depth + 1, seen, budget);
          }
        }
      } else if (v.kind === "dict") {
        for (const sub of v.entries.values()) {
          walk(sub, depth + 1, seen, budget);
        }
      } else if (v.kind === "array") {
        for (const sub of v.items) {
          walk(sub, depth + 1, seen, budget);
        }
      }
    };
    walk(value, 0, new Set(), { left: 100 });
  };
  const addFont = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    meta: {
      page?: number; name?: string; objectNum?: number;
      acroForm?: boolean; annotation?: boolean;
    },
  ): void => {
    if (fonts.length >= PDF_FONT_MAX_ENTRIES) {
      if (!truncated) {
        truncated = true;
        warnings.push(`字体超过 ${PDF_FONT_MAX_ENTRIES} 个，清单已截断`);
      }
      return;
    }
    const where = meta.page !== undefined
      ? `第 ${meta.page} 页${meta.annotation ? "批注外观" : ""}`
      : meta.acroForm ? "AcroForm 默认资源"
        : meta.annotation ? "批注外观（页属不明）" : "页属不明";
    const label = meta.name ? ` /${meta.name}` : "";
    const entry: PdfFont = {};
    if (meta.page !== undefined) entry.page = meta.page;
    if (meta.name !== undefined) entry.name = meta.name;
    if (meta.objectNum !== undefined) entry.objectNum = meta.objectNum;
    if (meta.acroForm) entry.acroForm = true;
    if (meta.annotation) entry.annotation = true;
    const subtype = nameOf(dict.entries.get("Subtype"));
    if (subtype !== undefined) entry.subtype = subtype;
    else warnings.push(`${where}字体${label} 缺 /Subtype，该字段缺省不猜`);
    const baseFont = nameOf(dict.entries.get("BaseFont"));
    if (baseFont !== undefined) {
      entry.baseFont = baseFont.slice(0, 200);
      if (/^[A-Z]{6}\+/.test(baseFont)) entry.subset = true;
    } else if (subtype !== "Type3") {
      warnings.push(`${where}字体${label} 缺 /BaseFont，该字段缺省不猜`);
    }
    const encodingRaw = dict.entries.get("Encoding");
    if (encodingRaw !== undefined) {
      const encoding = derefPdfValue(objects, encodingRaw, new Set());
      if (encoding?.kind === "name") entry.encoding = encoding.value;
      else if (encoding?.kind === "dict") {
        const base = nameOf(encoding.entries.get("BaseEncoding"));
        if (base !== undefined) entry.encoding = base;
        // 第 296 批：编码字典未识别键只列名不列值，
        // 嵌套流排除正文抽取（厂商流不冒充页面文本）。
        const encCustom = [...encoding.entries.keys()]
          .filter((key) => !["Type", "BaseEncoding", "Differences"]
            .includes(key));
        if (encCustom.length) {
          entry.encodingCustomKeys = encCustom.slice(0, 100);
          if (encCustom.length > 100) {
            warnings.push(`${where}字体${label} 编码字典未识别键超过 100 个，清单已截断`);
          }
          for (const key of encCustom) {
            excludeNestedStreams(
              encoding.entries.get(key), fontStreamNums);
          }
        }
        const diff = derefPdfValue(
          objects, encoding.entries.get("Differences"), new Set());
        if (diff?.kind === "array") {
          entry.differences = diff.items
            .filter((item) => item.kind === "name").length;
          if (entry.encoding === undefined) entry.encoding = "Differences";
          // 第 296 批：/Differences 码段与字形名可解数
          // （整数设当前码、名字依次占码，口径同第 174 批
          // 解码；坏条目明示跳过不猜）。
          let code: number | null = null;
          let resolved = 0;
          let unresolved = 0;
          let bad = 0;
          for (const rawItem of diff.items) {
            const item = derefPdfValue(objects, rawItem, new Set());
            if (item?.kind === "number"
              && Number.isInteger(item.value)) {
              if (item.value < 0 || item.value > 255) {
                bad++;
                code = null;
              } else code = item.value;
            } else if (item?.kind === "name") {
              if (code === null || code > 255) { bad++; continue; }
              if (entry.differencesFirstCode === undefined
                || code < entry.differencesFirstCode) {
                entry.differencesFirstCode = code;
              }
              if (entry.differencesLastCode === undefined
                || code > entry.differencesLastCode) {
                entry.differencesLastCode = code;
              }
              if (glyphNameToUnicode(item.value) !== null) resolved++;
              else unresolved++;
              code++;
            } else bad++;
          }
          entry.differencesResolved = resolved;
          entry.differencesUnresolved = unresolved;
          if (bad > 0) {
            warnings.push(`${where}字体${label} /Differences 有 ${bad} 处形状不合，码段统计已跳过不猜`);
          }
        } else if (encoding.entries.has("Differences")) {
          warnings.push(`${where}字体${label} /Differences 不是数组，字形名数缺省不猜`);
        }
        if (entry.encoding === undefined) {
          warnings.push(`${where}字体${label} /Encoding 字典无 /BaseEncoding 与 /Differences，编码缺省不猜`);
        }
      } else {
        warnings.push(`${where}字体${label} /Encoding 形状认不出，编码缺省不猜`);
      }
    }
    const toUnicode = dict.entries.get("ToUnicode");
    if (toUnicode !== undefined) {
      entry.toUnicode = true;
      if (toUnicode.kind === "ref") {
        fontStreamNums.add(toUnicode.num);
        // 第 296 批：ToUnicode CMap 细节（只计数不导出
        // 映射内容；解析口径同第 173 批解码）。
        entry.toUnicodeObjectNum = toUnicode.num;
        const cmapObj = objects.get(toUnicode.num);
        if (!cmapObj) {
          warnings.push(`${where}字体${label} /ToUnicode 对象 ${toUnicode.num} 不存在，CMap 细节缺省不猜`);
        } else if (cmapObj.stream === null) {
          warnings.push(`${where}字体${label} /ToUnicode 对象 ${toUnicode.num} 无流数据，CMap 细节缺省不猜`);
        } else {
          const text = cmapObj.stream;
          entry.toUnicodeBytes = text.length;
          const parsed = parseToUnicodeCMap(text);
          entry.toUnicodeCodeSize = parsed.codeSize;
          entry.toUnicodeMappedCodes = parsed.map.size;
          const countIn = (
            begin: string, end: string, re: RegExp,
          ): number => {
            let n = 0;
            const blockRe = new RegExp(
              `${begin}([\\s\\S]*?)${end}`, "g");
            let block: RegExpExecArray | null;
            while ((block = blockRe.exec(text)) !== null) {
              n += [...(block[1] as string).matchAll(re)].length;
              if (n > 1_000_000) break;
            }
            return n;
          };
          entry.toUnicodeBfChar = countIn(
            "beginbfchar", "endbfchar",
            /<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>/g);
          entry.toUnicodeBfRange = countIn(
            "beginbfrange", "endbfrange",
            /<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*(?:<[0-9A-Fa-f]+>|\[)/g);
          entry.toUnicodeCodespaces = countIn(
            "begincodespacerange", "endcodespacerange",
            /<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>/g);
          if (parsed.map.size === 0) {
            warnings.push(`${where}字体${label} /ToUnicode CMap 未解析出映射，自定义编码文本可能乱码`);
          }
        }
      } else {
        warnings.push(`${where}字体${label} /ToUnicode 不是流引用，CMap 细节缺省不猜`);
      }
    }
    // Type0 后代 CID 字体：描述符/CIDSystemInfo/DW 在后代里。
    let descendant: Extract<PdfValue, { kind: "dict" }> | undefined;
    const descendants = derefPdfValue(
      objects, dict.entries.get("DescendantFonts"), new Set());
    if (descendants?.kind === "array" && descendants.items.length > 0) {
      const first = descendants.items[0] as PdfValue;
      if (first.kind === "ref") descendantNums.add(first.num);
      const d = derefPdfValue(objects, first, new Set());
      if (d?.kind === "dict") descendant = d;
      else warnings.push(`${where}字体${label} 后代字体对象不存在或不是字典，后代字段缺省不猜`);
    } else if (dict.entries.has("DescendantFonts")) {
      warnings.push(`${where}字体${label} /DescendantFonts 不是非空数组，后代字段缺省不猜`);
    }
    if (descendant) {
      const dSubtype = nameOf(descendant.entries.get("Subtype"));
      if (dSubtype !== undefined) entry.descendantSubtype = dSubtype;
    }
    const cidInfo = derefPdfValue(objects,
      dict.entries.get("CIDSystemInfo")
        ?? descendant?.entries.get("CIDSystemInfo"), new Set());
    if (cidInfo?.kind === "dict") {
      const registry = stringOf(cidInfo.entries.get("Registry"));
      if (registry !== undefined) entry.cidRegistry = registry;
      const ordering = stringOf(cidInfo.entries.get("Ordering"));
      if (ordering !== undefined) entry.cidOrdering = ordering;
      const supplement = derefPdfValue(
        objects, cidInfo.entries.get("Supplement"), new Set());
      if (supplement?.kind === "number" && Number.isInteger(supplement.value)) {
        entry.cidSupplement = supplement.value;
      }
    }
    const descriptorRaw = dict.entries.get("FontDescriptor")
      ?? descendant?.entries.get("FontDescriptor");
    if (descriptorRaw !== undefined) {
      const descriptor = derefPdfValue(objects, descriptorRaw, new Set());
      if (descriptor?.kind !== "dict") {
        warnings.push(`${where}字体${label} /FontDescriptor 对象不存在或不是字典，嵌入状态缺省不猜`);
      } else {
        entry.embedded = false;
        for (const kind of ["FontFile", "FontFile2", "FontFile3"]) {
          const file = descriptor.entries.get(kind);
          if (file !== undefined) {
            entry.embedded = true;
            entry.fontFileKind = kind;
            if (file.kind === "ref") {
              fontStreamNums.add(file.num);
              // 第 265 批：字体文件流只报字节数与声明，
              // 内容绝不导出。
              const fileObj = objects.get(file.num);
              if (!fileObj) {
                warnings.push(`${where}字体${label} /${kind} 对象 ${file.num} 不存在，字体文件字节数缺省不猜`);
              } else if (fileObj.stream !== null) {
                entry.fontFileBytes = fileObj.stream.length;
                const fileDict = parsePdfValue(fileObj.dict);
                if (fileDict?.kind === "dict") {
                  const sub = nameOf(fileDict.entries.get("Subtype"));
                  if (sub !== undefined) entry.fontFileSubtype = sub;
                  const length1 = derefPdfValue(
                    objects, fileDict.entries.get("Length1"), new Set());
                  if (length1?.kind === "number"
                    && Number.isInteger(length1.value)
                    && length1.value >= 0) {
                    entry.fontFileLength1 = length1.value;
                  } else if (fileDict.entries.has("Length1")) {
                    warnings.push(`${where}字体${label} 字体文件 /Length1 不是非负整数，该字段缺省不猜`);
                  }
                }
              }
            }
            break;
          }
        }
        const flags = derefPdfValue(
          objects, descriptor.entries.get("Flags"), new Set());
        if (flags?.kind === "number" && Number.isInteger(flags.value)) {
          entry.descriptorFlags = flags.value;
        } else if (descriptor.entries.has("Flags")) {
          warnings.push(`${where}字体${label} 描述符 /Flags 不是整数，标志缺省不猜`);
        }
        const missing = derefPdfValue(
          objects, descriptor.entries.get("MissingWidth"), new Set());
        if (missing?.kind === "number" && Number.isFinite(missing.value)) {
          entry.missingWidth = missing.value;
        } else if (descriptor.entries.has("MissingWidth")) {
          warnings.push(`${where}字体${label} 描述符 /MissingWidth 不是有限数，该字段缺省不猜`);
        }
        // 第 265 批：描述符细节（字族/粗细/标志解码/
        // 度量，只列不应用）。
        const detail: PdfFontDescriptor = {};
        const descName = (
          key: string,
          set: (v: string) => void,
        ): void => {
          const raw = descriptor.entries.get(key);
          if (raw === undefined) return;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "name" || v?.kind === "string") {
            if (v.value) set(v.value.slice(0, 200));
          } else {
            warnings.push(`${where}字体${label} 描述符 /${key} 不是名字或字符串，该字段缺省不猜`);
          }
        };
        descName("FontName", (v) => { detail.fontName = v; });
        descName("FontFamily", (v) => { detail.fontFamily = v; });
        descName("FontStretch", (v) => { detail.fontStretch = v; });
        const numField = (
          key: string,
          set: (v: number) => void,
          positive = false,
        ): void => {
          const raw = descriptor.entries.get(key);
          if (raw === undefined) return;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "number" && Number.isFinite(v.value)
            && (!positive || v.value > 0)) {
            set(v.value);
          } else {
            warnings.push(`${where}字体${label} 描述符 /${key} 不是${positive ? "正" : "有限"}数，该字段缺省不猜`);
          }
        };
        numField("FontWeight", (v) => { detail.fontWeight = v; }, true);
        numField("ItalicAngle", (v) => { detail.italicAngle = v; });
        numField("Ascent", (v) => { detail.ascent = v; });
        numField("Descent", (v) => { detail.descent = v; });
        numField("Leading", (v) => { detail.leading = v; });
        numField("CapHeight", (v) => { detail.capHeight = v; });
        numField("XHeight", (v) => { detail.xHeight = v; });
        numField("StemV", (v) => { detail.stemV = v; });
        numField("StemH", (v) => { detail.stemH = v; });
        numField("AvgWidth", (v) => { detail.avgWidth = v; });
        numField("MaxWidth", (v) => { detail.maxWidth = v; });
        if (entry.descriptorFlags !== undefined) {
          const flagBits: [number, string][] = [
            [1, "fixedPitch"], [2, "serif"], [4, "symbolic"],
            [8, "script"], [32, "nonsymbolic"], [64, "italic"],
            [65536, "allCap"], [131072, "smallCap"],
            [262144, "forceBold"],
          ];
          const knownMask = flagBits.reduce((m, [bit]) => m | bit, 0);
          detail.flagNames = flagBits
            .filter(([bit]) => (entry.descriptorFlags as number) & bit)
            .map(([, name]) => name);
          const unknown = entry.descriptorFlags & ~knownMask;
          if (unknown !== 0) detail.unknownFlagBits = unknown;
        }
        const bboxRaw = descriptor.entries.get("FontBBox");
        if (bboxRaw !== undefined) {
          const bbox = derefPdfValue(objects, bboxRaw, new Set());
          const nums = bbox?.kind === "array" ? bbox.items.map(
            (item) => derefPdfValue(objects, item, new Set())) : [];
          if (nums.length === 4 && nums.every(
            (n) => n?.kind === "number" && Number.isFinite(n.value))) {
            detail.fontBBox = nums.map(
              (n) => (n as { value: number }).value);
          } else {
            warnings.push(`${where}字体${label} 描述符 /FontBBox 不是四数，该字段缺省不猜`);
          }
        }
        const charSetRaw = descriptor.entries.get("CharSet");
        if (charSetRaw !== undefined) {
          const charSet = derefPdfValue(objects, charSetRaw, new Set());
          if (charSet?.kind === "string") {
            detail.charSetGlyphs = charSet.value
              .split("/").filter((part) => part.trim()).length;
          } else {
            warnings.push(`${where}字体${label} 描述符 /CharSet 不是字符串，字形数缺省不猜`);
          }
        }
        const custom = boundedCatalogCustom(
          objects, descriptor.entries,
          new Set([
            "Type", "FontName", "FontFamily", "FontStretch",
            "FontWeight", "Flags", "FontBBox", "ItalicAngle",
            "Ascent", "Descent", "Leading", "CapHeight",
            "XHeight", "StemV", "StemH", "AvgWidth", "MaxWidth",
            "MissingWidth", "CharSet", "FontFile", "FontFile2",
            "FontFile3",
          ]),
          `${where}字体${label} 描述符`, warnings);
        if (custom) detail.custom = custom;
        if (Object.keys(detail).length) entry.descriptor = detail;
      }
    }
    const intField = (
      key: string,
      from: Extract<PdfValue, { kind: "dict" }> = dict,
    ): number | undefined => {
      const raw = from.entries.get(key);
      if (raw === undefined) return undefined;
      const v = derefPdfValue(objects, raw, new Set());
      if (v?.kind === "number" && Number.isInteger(v.value) && v.value >= 0) {
        return v.value;
      }
      warnings.push(`${where}字体${label} /${key} 不是非负整数，该字段缺省不猜`);
      return undefined;
    };
    const firstChar = intField("FirstChar");
    if (firstChar !== undefined) entry.firstChar = firstChar;
    const lastChar = intField("LastChar");
    if (lastChar !== undefined) entry.lastChar = lastChar;
    const widths = derefPdfValue(objects, dict.entries.get("Widths"), new Set());
    if (widths?.kind === "array") entry.widthsCount = widths.items.length;
    else if (dict.entries.has("Widths")) {
      warnings.push(`${where}字体${label} /Widths 不是数组，宽度数缺省不猜`);
    }
    const dwRaw = dict.entries.get("DW") ?? descendant?.entries.get("DW");
    if (dwRaw !== undefined) {
      const dw = derefPdfValue(objects, dwRaw, new Set());
      if (dw?.kind === "number" && Number.isFinite(dw.value)) {
        entry.defaultWidth = dw.value;
      } else {
        warnings.push(`${where}字体${label} /DW 不是有限数，缺省宽度缺省不猜`);
      }
    }
    const charProcs = derefPdfValue(
      objects, dict.entries.get("CharProcs"), new Set());
    if (charProcs?.kind === "dict") {
      entry.charProcs = charProcs.entries.size;
      for (const value of charProcs.entries.values()) {
        if (value.kind === "ref") fontStreamNums.add(value.num);
      }
    } else if (dict.entries.has("CharProcs")) {
      warnings.push(`${where}字体${label} /CharProcs 不是字典，字形数缺省不猜`);
    }
    // 第 265 批：CID /W 宽度表、/DW2、/CIDToGIDMap
    // 与 Type3 度量（只列不应用；映射流不导出且排除
    // 正文抽取）。
    const cidDict = descendant ?? dict;
    const wRaw = cidDict.entries.get("W");
    if (wRaw !== undefined) {
      const w = derefPdfValue(objects, wRaw, new Set());
      if (w?.kind !== "array") {
        warnings.push(`${where}字体${label} /W 不是数组，CID 宽度缺省不猜`);
      } else {
        let groups = 0;
        let specified = 0;
        let bad = 0;
        const items = w.items.map(
          (item) => derefPdfValue(objects, item, new Set()));
        const isCid = (v: PdfValue | undefined): v is { kind: "number"; value: number } =>
          v?.kind === "number" && Number.isInteger(v.value) && v.value >= 0;
        const isWidth = (v: PdfValue | undefined): boolean =>
          v?.kind === "number" && Number.isFinite(v.value);
        for (let i = 0; i < items.length;) {
          const first = items[i];
          const second = items[i + 1];
          if (!isCid(first)) { bad++; i++; continue; }
          if (second?.kind === "array") {
            const widths = second.items.map(
              (item) => derefPdfValue(objects, item, new Set()));
            if (widths.every(isWidth)) {
              groups++;
              specified += widths.length;
            } else bad++;
            i += 2;
          } else if (isCid(second) && isWidth(items[i + 2])) {
            // 区间组形态成立但末 CID 小于首 CID：整组跳过，
            // 不错位重同步把宽度误读成下一组。
            if (second.value >= first.value) {
              groups++;
              specified += second.value - first.value + 1;
            } else bad++;
            i += 3;
          } else {
            bad++;
            i++;
          }
        }
        entry.cidWidthGroups = groups;
        entry.cidWidthsSpecified = specified;
        if (bad > 0) {
          warnings.push(`${where}字体${label} /W 有 ${bad} 处形状不合，已跳过不猜`);
        }
      }
    }
    const dw2Raw = cidDict.entries.get("DW2");
    if (dw2Raw !== undefined) {
      const dw2 = derefPdfValue(objects, dw2Raw, new Set());
      const nums = dw2?.kind === "array" ? dw2.items.map(
        (item) => derefPdfValue(objects, item, new Set())) : [];
      if (nums.length === 2 && nums.every(
        (n) => n?.kind === "number" && Number.isFinite(n.value))) {
        entry.defaultWidth2 = nums.map(
          (n) => (n as { value: number }).value);
      } else {
        warnings.push(`${where}字体${label} /DW2 不是两数，该字段缺省不猜`);
      }
    }
    const gidRaw = cidDict.entries.get("CIDToGIDMap");
    if (gidRaw !== undefined) {
      const gid = derefPdfValue(objects, gidRaw, new Set());
      if (gid?.kind === "name") {
        entry.cidToGidMap = gid.value;
        if (gid.value !== "Identity") {
          warnings.push(`${where}字体${label} /CIDToGIDMap 名字 /${gid.value} 不是 Identity，原样列不猜`);
        }
      } else if (gidRaw.kind === "ref" && objects.has(gidRaw.num)) {
        entry.cidToGidMap = "stream";
        fontStreamNums.add(gidRaw.num);
        const stream = objects.get(gidRaw.num)?.stream;
        if (stream !== null && stream !== undefined) {
          entry.cidToGidMapBytes = stream.length;
        }
      } else {
        warnings.push(`${where}字体${label} /CIDToGIDMap 形状认不出或引用缺失，该字段缺省不猜`);
      }
    }
    const numArrayField = (
      key: string,
      count: number,
      set: (v: number[]) => void,
    ): void => {
      const raw = dict.entries.get(key);
      if (raw === undefined) return;
      const arr = derefPdfValue(objects, raw, new Set());
      const nums = arr?.kind === "array" ? arr.items.map(
        (item) => derefPdfValue(objects, item, new Set())) : [];
      if (nums.length === count && nums.every(
        (n) => n?.kind === "number" && Number.isFinite(n.value))) {
        set(nums.map((n) => (n as { value: number }).value));
      } else {
        warnings.push(`${where}字体${label} /${key} 不是 ${count} 数，该字段缺省不猜`);
      }
    };
    if (subtype === "Type3") {
      numArrayField("FontBBox", 4, (v) => { entry.fontBBox = v; });
      numArrayField("FontMatrix", 6, (v) => { entry.fontMatrix = v; });
    }
    // 第 296 批：字体字典未识别键只列名不列值，
    // 嵌套流排除正文抽取（厂商流不冒充页面文本）。
    const knownFontKeys = new Set([
      "Type", "Subtype", "BaseFont", "Encoding", "ToUnicode",
      "DescendantFonts", "CIDSystemInfo", "FontDescriptor",
      "FirstChar", "LastChar", "Widths", "DW", "DW2", "W",
      "CIDToGIDMap", "CharProcs", "FontBBox", "FontMatrix",
      "Name", "Resources",
    ]);
    const custom = [...dict.entries.keys()]
      .filter((key) => !knownFontKeys.has(key));
    if (custom.length) {
      entry.customKeys = custom.slice(0, 100);
      if (custom.length > 100) {
        warnings.push(`${where}字体${label} 字体字典未识别键超过 100 个，清单已截断`);
      }
      for (const key of custom) {
        excludeNestedStreams(dict.entries.get(key), fontStreamNums);
      }
    }
    fonts.push(entry);
  };
  const walkResources = (
    resources: PdfValue | undefined,
    meta: { page?: number; acroForm?: boolean; annotation?: boolean },
    depth: number,
    formVisited: Set<number>,
    annotationSeen?: Set<string>,
  ): void => {
    const res = derefPdfValue(objects, resources, new Set());
    if (res?.kind !== "dict") return;
    const where = meta.page !== undefined
      ? `第 ${meta.page} 页${meta.annotation ? "批注外观" : ""}`
      : meta.acroForm ? "AcroForm 默认资源"
        : meta.annotation ? "批注外观（页属不明）" : "页属不明";
    const fontDict = derefPdfValue(objects, res.entries.get("Font"), new Set());
    if (fontDict !== undefined) {
      if (fontDict.kind !== "dict") {
        warnings.push(`${where} /Font 不是字典，该处字体未读`);
      } else {
        for (const [name, value] of fontDict.entries) {
          const dict = derefPdfValue(objects, value, new Set());
          if (dict?.kind !== "dict") {
            warnings.push(`${where}字体 /${name} 对象不存在或不是字典，跳过`);
            continue;
          }
          // 第 234 批：同页多个批注外观引用同名同字体只列一次
          // （N/R/D 共用外观或多批注共用字体），页资源同字体
          // 仍各列（来源不同）。
          if (meta.annotation && annotationSeen) {
            const key = value.kind === "ref"
              ? `${name}#${value.num}`
              : `${name}#${nameOf(dict.entries.get("BaseFont")) ?? ""}`
                + `/${nameOf(dict.entries.get("Subtype")) ?? ""}`;
            if (annotationSeen.has(key)) continue;
            annotationSeen.add(key);
          }
          addFont(dict, {
            ...meta, name,
            ...(value.kind === "ref" ? { objectNum: value.num } : {}),
          });
        }
      }
    }
    const xobjects = derefPdfValue(objects, res.entries.get("XObject"), new Set());
    if (xobjects?.kind !== "dict") return;
    for (const [name, value] of xobjects.entries) {
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind !== "dict") continue;
      if (nameOf(dict.entries.get("Subtype")) !== "Form") continue;
      const objectNum = value.kind === "ref" ? value.num : undefined;
      if (objectNum !== undefined) {
        if (formVisited.has(objectNum)) continue;
        formVisited.add(objectNum);
      }
      if (depth >= PDF_FONT_MAX_FORM_DEPTH) {
        warnings.push(`${where} Form XObject /${name} 嵌套超过 ${PDF_FONT_MAX_FORM_DEPTH} 层，更深字体未读`);
        continue;
      }
      walkResources(dict.entries.get("Resources"), meta, depth + 1,
        formVisited, annotationSeen);
    }
  };
  // 第 234/237 批：批注外观字体，挂页（page 有值）与
  // 未挂页/无页树（page 缺省）共用。只认 N/R/D 与
  // 状态子字典，未知键/形状不合跳过；外观无
  // Resources 时不拿页资源冒充、不重复列。
  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  interface AnnotFontCtx {
    page?: number;
    seen: Set<string>;
    streams: Set<number>;
  }
  const walkFontAppearance = (
    value: PdfValue, depth: number, ctx: AnnotFontCtx,
  ): void => {
    if (depth > 32) return;
    const objectNum = value.kind === "ref" ? value.num : undefined;
    if (objectNum !== undefined && ctx.streams.has(objectNum)) return;
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") return;
    const hasStream = objectNum !== undefined
      && objects.get(objectNum)?.stream != null;
    const looksLikeStream = hasStream
      || nameOf(dict.entries.get("Subtype")) === "Form"
      || dict.entries.has("BBox")
      || dict.entries.has("Resources");
    if (!looksLikeStream) {
      for (const sub of dict.entries.values()) {
        walkFontAppearance(sub, depth + 1, ctx);
      }
      return;
    }
    if (objectNum !== undefined) ctx.streams.add(objectNum);
    if (dict.entries.has("Resources")) {
      walkResources(dict.entries.get("Resources"),
        { ...(ctx.page !== undefined ? { page: ctx.page } : {}),
          annotation: true },
        0, new Set(), ctx.seen);
    }
  };
  const scanFontAnnotationDict = (
    dict: Extract<PdfValue, { kind: "dict" }>, ctx: AnnotFontCtx,
  ): void => {
    const ap = derefPdfValue(objects, dict.entries.get("AP"), new Set());
    if (ap?.kind !== "dict") return;
    for (const key of ["N", "R", "D"]) {
      const value = ap.entries.get(key);
      if (value !== undefined) walkFontAppearance(value, 0, ctx);
    }
  };
  for (const [idx, pageNum] of pageNums.entries()) {
    const ownObj = objects.get(pageNum);
    const own = ownObj ? parsePdfValue(ownObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    for (const dict of [own, ...ancestors]) {
      if (dict?.kind === "dict" && dict.entries.has("Resources")) {
        walkResources(dict.entries.get("Resources"),
          { page: idx + 1 }, 0, new Set());
        break;
      }
    }
    // 第 234 批：挂页批注 /AP 外观流 Resources 字体归到
    // 批注所在页（图章/表单 Widget 外观字体不在页资源里）。
    if (own?.kind === "dict") {
      const annotsRaw = own.entries.get("Annots");
      if (annotsRaw?.kind === "ref") {
        mountedAnnotsArrayNums.add(annotsRaw.num);
      }
      const annots = derefPdfValue(objects, annotsRaw, new Set());
      if (annots?.kind === "array") {
        const ctx: AnnotFontCtx = {
          page: idx + 1, seen: new Set(), streams: new Set(),
        };
        let scanned = 0;
        let scanTruncated = false;
        for (const item of annots.items) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          if (scanned >= PDF_FONT_MAX_ENTRIES) {
            if (!scanTruncated) {
              scanTruncated = true;
              warnings.push(
                `第 ${idx + 1} 页批注超过 ${PDF_FONT_MAX_ENTRIES} 条，`
                + "其余批注外观字体未读");
            }
            break;
          }
          scanned++;
          const dict = derefPdfValue(objects, item, new Set());
          if (dict?.kind !== "dict") continue;
          scanFontAnnotationDict(dict, ctx);
        }
      }
    }
  }
  // 第 237 批：未挂页/无页树批注外观字体（孤儿批注、
  // 只在 AcroForm /Fields 里的 Widget）：带 annotation
  // 标记、页属不明，同名同对象去重。
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_FONT_MAX_ENTRIES);
    if (orphan.truncated) {
      warnings.push(
        `未挂页批注超过 ${PDF_FONT_MAX_ENTRIES} 条，`
        + "其余批注外观字体未读");
    }
    const ctx: AnnotFontCtx = { seen: new Set(), streams: new Set() };
    for (const dict of orphan.dicts) scanFontAnnotationDict(dict, ctx);
  }
  // AcroForm /DR 默认资源字体（表单外观用，不在页面资源里）。
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const catalog = parsePdfValue(obj.dict);
    if (catalog?.kind !== "dict") continue;
    const acroForm = derefPdfValue(
      objects, catalog.entries.get("AcroForm"), new Set());
    if (acroForm?.kind === "dict" && acroForm.entries.has("DR")) {
      walkResources(acroForm.entries.get("DR"),
        { acroForm: true }, 0, new Set());
    }
    break;
  }
  // 孤儿字体：未被资源引用、又不是 Type0 后代的字体对象。
  const listedNums = new Set(fonts
    .map((f) => f.objectNum)
    .filter((v): v is number => v !== undefined));
  let orphans = 0;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    const subtype = /\/Subtype\s*\/([A-Za-z0-9]+)/.exec(obj.dict)?.[1];
    const isFont = /\/Type\s*\/Font(?![a-zA-Z])/.test(obj.dict)
      || (subtype !== undefined && PDF_FONT_SUBTYPES.has(subtype)
        && /\/BaseFont\b|\/CharProcs\b/.test(obj.dict));
    if (!isFont) continue;
    if (listedNums.has(obj.num) || descendantNums.has(obj.num)) continue;
    const dict = parsePdfValue(obj.dict);
    if (dict?.kind !== "dict") continue;
    orphans++;
    addFont(dict, { objectNum: obj.num });
  }
  if (orphans > 0) {
    warnings.push(pageNums.length === 0
      ? `无可用页树，${orphans} 个字体页属不明已列在清单中`
      : `${orphans} 个字体未被页面/表单/批注外观资源引用，已列在清单末尾页属不明`);
  }
  return { fonts, fontStreamNums, warnings };
}

export const PDF_GRAPHIC_MAX_ENTRIES = 1000;
const PDF_GRAPHIC_MAX_FORM_DEPTH = 32;
const PDF_GRAPHIC_CATEGORIES = [
  "ExtGState", "ColorSpace", "Pattern", "Shading",
] as const;
type PdfGraphicKind = PdfGraphicResource["kind"];
const PDF_COLORSPACE_FAMILIES = new Set([
  "DeviceGray", "DeviceRGB", "DeviceCMYK", "CalGray",
  "CalRGB", "Lab", "ICCBased", "Indexed", "I",
  "Separation", "DeviceN", "Pattern",
]);
const PDF_EXTGSTATE_KEYS = new Set([
  "Type", "CA", "ca", "BM", "OP", "op", "OPM", "SA", "AIS",
  "TK", "SMask", "RI", "FL", "SM", "LW", "LC", "LJ", "ML",
  "D", "TR", "TR2", "HT", "BG", "BG2", "UCR", "UCR2", "Font",
]);

/**
 * 第 261 批：图形资源清单（只读列明，不应用不渲染）。
 * 按页树顺序读各页 Resources（整字典可从祖先继承、近者
 * 胜）的 /ExtGState、/ColorSpace、/Pattern、/Shading，
 * Form XObject 与平铺图案的 Resources 嵌套递归（同页
 * 同一对象只展开一次防成环），挂页/未挂页批注 /AP 外观
 * 流 Resources 同口径（annotation 标记、同名同对象
 * 去重），AcroForm /DR 默认资源单列标记；未被资源引用
 * 的 ExtGState/Pattern/Shading/色彩空间数组对象附在
 * 末尾、页属不明明示（图案内嵌渐变不单列）。ExtGState
 * 列不透明度/混合/叠印/软掩膜/线型等，ColorSpace 列
 * 族名/备用空间/分量/ICC profile 与查找表字节数（不
 * 导出内容）/色剂名，Pattern 列类型/平铺步距/矩阵/
 * 内嵌渐变类型，Shading 列类型/色彩空间/背景/函数数；
 * 形状不合明示警告并缺省。返回的 graphicStreamNums
 * （图案/ICC/查找表/函数/软掩膜等嵌套流）供正文抽取
 * 排除，字节含 Tj 字样不冒充文本层。
 */
function extractGraphicResources(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): {
  graphicResources: PdfGraphicResource[];
  graphicStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const entries: PdfGraphicResource[] = [];
  const graphicStreamNums = new Set<number>();
  const nestedShadingNums = new Set<number>();
  let truncated = false;
  interface Meta { page?: number; acroForm?: boolean; annotation?: boolean }
  const whereOf = (meta: Meta): string => meta.page !== undefined
    ? `第 ${meta.page} 页${meta.annotation ? "批注外观" : ""}`
    : meta.acroForm ? "AcroForm 默认资源"
      : meta.annotation ? "批注外观（页属不明）" : "页属不明";
  const deref = (value: PdfValue | undefined): PdfValue | undefined =>
    derefPdfValue(objects, value, new Set());
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = deref(value);
    return v?.kind === "name" ? v.value : undefined;
  };
  const numOf = (value: PdfValue | undefined): number | undefined => {
    const v = deref(value);
    return v?.kind === "number" && Number.isFinite(v.value)
      ? v.value : undefined;
  };
  const boolOf = (value: PdfValue | undefined): boolean | undefined => {
    const v = deref(value);
    return v?.kind === "word" && (v.value === "true" || v.value === "false")
      ? v.value === "true" : undefined;
  };
  const numArray = (
    value: PdfValue | undefined,
  ): number[] | undefined => {
    const v = deref(value);
    if (v?.kind !== "array") return undefined;
    const out: number[] = [];
    for (const item of v.items) {
      const n = numOf(item);
      if (n === undefined) return undefined;
      out.push(n);
    }
    return out;
  };
  // 嵌套流收集：图案/ICC profile/查找表/函数/软掩膜等
  // 流字节不是页面文本，深度与引用去重有界。
  const collectStreams = (
    value: PdfValue | undefined, depth: number, seen: Set<number>,
  ): void => {
    if (value === undefined || depth > 6) return;
    if (value.kind === "ref") {
      if (seen.has(value.num)) return;
      seen.add(value.num);
      const obj = objects.get(value.num);
      if (!obj) return;
      if (obj.stream !== null) graphicStreamNums.add(value.num);
      collectStreams(parsePdfValue(obj.dict), depth + 1, seen);
      return;
    }
    if (value.kind === "dict") {
      for (const item of value.entries.values()) {
        collectStreams(item, depth + 1, seen);
      }
    } else if (value.kind === "array") {
      for (const item of value.items) collectStreams(item, depth + 1, seen);
    }
  };
  const familyOf = (value: PdfValue | undefined): string | undefined => {
    const v = deref(value);
    if (v?.kind === "name") return v.value;
    if (v?.kind === "array") {
      const first = deref(v.items[0]);
      return first?.kind === "name" ? first.value : undefined;
    }
    return undefined;
  };

  const addEntry = (
    kind: PdfGraphicKind,
    raw: PdfValue,
    meta: Meta,
    name?: string,
  ): void => {
    if (entries.length >= PDF_GRAPHIC_MAX_ENTRIES) {
      if (!truncated) {
        truncated = true;
        warnings.push(
          `图形资源超过 ${PDF_GRAPHIC_MAX_ENTRIES} 个，清单已截断`);
      }
      return;
    }
    const where = whereOf(meta);
    const label = name ? ` /${name}` : "";
    const objectNum = raw.kind === "ref" ? raw.num : undefined;
    const value = deref(raw);
    if (value === undefined) {
      warnings.push(`${where}${kind}${label} 对象不存在，跳过`);
      return;
    }
    collectStreams(raw, 0, new Set());
    const entry: PdfGraphicResource = { kind };
    if (meta.page !== undefined) entry.page = meta.page;
    if (name !== undefined) entry.name = name;
    if (objectNum !== undefined) entry.objectNum = objectNum;
    if (meta.acroForm) entry.acroForm = true;
    if (meta.annotation) entry.annotation = true;
    const streamLen = objectNum !== undefined
      ? objects.get(objectNum)?.stream?.length : undefined;
    const badField = (key: string, what: string): void => {
      warnings.push(
        `${where}${kind}${label} /${key} ${what}，该字段缺省不猜`);
    };
    // 第 297 批：函数字典摘要（只列不求值不导出流）。
    const PDF_FUNCTION_KEYS = new Set([
      "FunctionType", "Domain", "Range", "C0", "C1", "N",
      "Encode", "Decode", "Size", "BitsPerSample", "Order",
      "Bounds", "Functions", "Length", "Filter", "DecodeParms",
      "F", "FFilter", "FDecodeParms", "DL",
    ]);
    const parseFunction = (
      raw: PdfValue | undefined, key: string,
    ): PdfFunctionSummary | undefined => {
      if (raw === undefined) return undefined;
      const value = deref(raw);
      if (value === undefined) {
        badField(key, "函数对象不存在");
        return undefined;
      }
      if (value.kind === "name") {
        if (value.value !== "Identity" && value.value !== "Default") {
          warnings.push(
            `${where}${kind}${label} /${key} 函数名 /${value.value} 未识别，只列名`);
        }
        return { name: value.value };
      }
      if (value.kind !== "dict") {
        badField(key, "不是函数字典或名字");
        return undefined;
      }
      const out: PdfFunctionSummary = {};
      if (raw.kind === "ref") {
        out.objectNum = raw.num;
        const len = objects.get(raw.num)?.stream?.length;
        if (len !== undefined) out.streamBytes = len;
      } else out.inline = true;
      const type = numOf(value.entries.get("FunctionType"));
      if (type !== undefined && Number.isInteger(type)) {
        out.functionType = type;
        if (![0, 2, 3, 4].includes(type)) {
          warnings.push(
            `${where}${kind}${label} /${key} /FunctionType ${type} 未识别，只列原值`);
        }
      } else if (value.entries.has("FunctionType")) {
        badField(key, "/FunctionType 不是整数");
      } else {
        warnings.push(
          `${where}${kind}${label} /${key} 函数字典缺 /FunctionType，该字段缺省不猜`);
      }
      const countField = (
        dictKey: string,
        field: "domainCount" | "rangeCount" | "c0Count" | "c1Count"
          | "encodeCount" | "decodeCount" | "boundsCount",
      ) => {
        if (!value.entries.has(dictKey)) return;
        const arr = numArray(value.entries.get(dictKey));
        if (arr !== undefined) out[field] = arr.length;
        else badField(key, `/${dictKey} 不是数值数组`);
      };
      countField("Domain", "domainCount");
      countField("Range", "rangeCount");
      countField("C0", "c0Count");
      countField("C1", "c1Count");
      countField("Encode", "encodeCount");
      countField("Decode", "decodeCount");
      countField("Bounds", "boundsCount");
      const exponent = numOf(value.entries.get("N"));
      if (exponent !== undefined) out.exponent = exponent;
      else if (value.entries.has("N")) badField(key, "/N 不是有限数");
      const size = numArray(value.entries.get("Size"));
      if (size !== undefined
        && size.every((n) => Number.isInteger(n) && n > 0)) {
        out.size = size.slice(0, 100);
        if (size.length > 100) {
          warnings.push(
            `${where}${kind}${label} /${key} /Size 超过 100 维，只列前 100 维`);
        }
      } else if (value.entries.has("Size")) {
        badField(key, "/Size 不是正整数数组");
      }
      for (const [dictKey, field] of [
        ["BitsPerSample", "bitsPerSample"], ["Order", "order"],
      ] as const) {
        if (!value.entries.has(dictKey)) continue;
        const n = numOf(value.entries.get(dictKey));
        if (n !== undefined && Number.isInteger(n) && n > 0) out[field] = n;
        else badField(key, `/${dictKey} 不是正整数`);
      }
      const subs = deref(value.entries.get("Functions"));
      if (subs?.kind === "array") out.subfunctionCount = subs.items.length;
      else if (value.entries.has("Functions")) {
        badField(key, "/Functions 不是数组");
      }
      const custom = [...value.entries.keys()]
        .filter((k) => !PDF_FUNCTION_KEYS.has(k)).slice(0, 100);
      if (custom.length > 0) out.customKeys = custom;
      return out;
    };
    const parseFunctionList = (
      raw: PdfValue | undefined, key: string,
    ): PdfFunctionSummary[] | undefined => {
      if (raw === undefined) return undefined;
      const value = deref(raw);
      if (value?.kind === "array") {
        const out: PdfFunctionSummary[] = [];
        for (const item of value.items.slice(0, 100)) {
          const parsed = parseFunction(item, key);
          if (parsed !== undefined) out.push(parsed);
        }
        if (value.items.length > 100) {
          warnings.push(
            `${where}${kind}${label} /${key} 函数超过 100 条，只列前 100 条`);
        }
        if (value.items.length !== 1 && value.items.length !== 4) {
          warnings.push(
            `${where}${kind}${label} /${key} 函数数组 ${value.items.length} 条，只列不猜分量对应`);
        }
        return out.length > 0 ? out : undefined;
      }
      const single = parseFunction(raw, key);
      return single !== undefined ? [single] : undefined;
    };

    // 第 299 批：渐变细节（Shading 条目与 Pattern 内嵌
    // /Shading 共用，只列不渲染不求值）。
    const PDF_SHADING_KEYS = new Set([
      "ShadingType", "ColorSpace", "Background", "BBox",
      "AntiAlias", "Function", "Coords", "Domain", "Extend",
      "BitsPerCoordinate", "BitsPerComponent", "BitsPerFlag",
      "Decode", "VerticesPerRow", "Length", "Filter",
      "DecodeParms", "F", "FFilter", "FDecodeParms", "DL",
    ]);
    const parseShading = (
      raw: PdfValue, keyPrefix: string,
    ): PdfShadingDetail | undefined => {
      const dict = deref(raw);
      if (dict?.kind !== "dict") {
        warnings.push(
          `${where}${kind}${label} ${keyPrefix}对象不存在或不是字典，渐变细节缺省不猜`);
        return undefined;
      }
      const detail: PdfShadingDetail = {};
      if (raw.kind === "ref") {
        detail.objectNum = raw.num;
        const len = objects.get(raw.num)?.stream?.length;
        if (len !== undefined) detail.streamBytes = len;
      } else detail.inline = true;
      const bad = (key: string, what: string): void => {
        warnings.push(
          `${where}${kind}${label} ${keyPrefix}/${key} ${what}，该字段缺省不猜`);
      };
      const type = numOf(dict.entries.get("ShadingType"));
      if (type !== undefined && Number.isInteger(type)) {
        detail.shadingType = type;
        if (type < 1 || type > 7) {
          warnings.push(
            `${where}${kind}${label} ${keyPrefix}/ShadingType ${type} 未识别，只列原值`);
        }
      } else if (dict.entries.has("ShadingType")) {
        bad("ShadingType", "不是整数");
      } else {
        warnings.push(
          `${where}${kind}${label} ${keyPrefix}缺 /ShadingType，该字段缺省不猜`);
      }
      const cs = familyOf(dict.entries.get("ColorSpace"));
      if (cs !== undefined) detail.colorSpace = cs;
      else if (dict.entries.has("ColorSpace")) {
        bad("ColorSpace", "色彩空间认不出");
      }
      const background = numArray(dict.entries.get("Background"));
      if (background !== undefined) {
        detail.background = background.slice(0, 8);
        if (background.length > 8) {
          warnings.push(
            `${where}${kind}${label} ${keyPrefix}/Background 超过 8 个数值，只列前 8 个`);
        }
      } else if (dict.entries.has("Background")) {
        bad("Background", "不是数值数组");
      }
      const bbox = numArray(dict.entries.get("BBox"));
      if (bbox !== undefined && bbox.length === 4) detail.bbox = bbox;
      else if (dict.entries.has("BBox")) bad("BBox", "不是 4 个数值");
      if (dict.entries.has("AntiAlias")) {
        const aa = boolOf(dict.entries.get("AntiAlias"));
        if (aa !== undefined) detail.antiAlias = aa;
        else bad("AntiAlias", "不是布尔");
      }
      const fnRaw = dict.entries.get("Function");
      if (fnRaw !== undefined) {
        const fn = deref(fnRaw);
        if (fn?.kind === "array") {
          detail.functionCount = fn.items.length;
          const fns: PdfFunctionSummary[] = [];
          for (const item of fn.items.slice(0, 100)) {
            const parsed = parseFunction(item, "Function");
            if (parsed !== undefined) fns.push(parsed);
          }
          if (fn.items.length > 100) {
            warnings.push(
              `${where}${kind}${label} ${keyPrefix}/Function 超过 100 条，只列前 100 条`);
          }
          if (fns.length > 0) detail.functions = fns;
        } else if (fn?.kind === "dict" || fn?.kind === "name") {
          detail.functionCount = 1;
          const parsed = parseFunction(fnRaw, "Function");
          if (parsed !== undefined) detail.functions = [parsed];
        } else bad("Function", "不是函数字典或数组");
      }
      const valuesField = (
        key: "Coords" | "Domain" | "Decode",
        field: "coords" | "domain" | "decode",
        countField: "coordsCount" | "domainCount" | "decodeCount",
        cap: number,
      ): void => {
        if (!dict.entries.has(key)) return;
        const arr = numArray(dict.entries.get(key));
        if (arr === undefined) {
          bad(key, "不是数值数组");
          return;
        }
        detail[countField] = arr.length;
        detail[field] = arr.slice(0, cap);
        if (arr.length > cap) {
          warnings.push(
            `${where}${kind}${label} ${keyPrefix}/${key} 超过 ${cap} 个数值，只列前 ${cap} 个`);
        }
      };
      valuesField("Coords", "coords", "coordsCount", 8);
      valuesField("Domain", "domain", "domainCount", 8);
      valuesField("Decode", "decode", "decodeCount", 16);
      const extendRaw = dict.entries.get("Extend");
      if (extendRaw !== undefined) {
        const extend = deref(extendRaw);
        const flags = extend?.kind === "array"
          ? extend.items.map((item) => boolOf(item)) : [];
        if (flags.length === 2
          && flags.every((v) => v !== undefined)) {
          detail.extend = flags as boolean[];
        } else bad("Extend", "不是 2 个布尔");
      }
      for (const [key, field] of [
        ["BitsPerCoordinate", "bitsPerCoordinate"],
        ["BitsPerComponent", "bitsPerComponent"],
        ["BitsPerFlag", "bitsPerFlag"],
        ["VerticesPerRow", "verticesPerRow"],
      ] as const) {
        if (!dict.entries.has(key)) continue;
        const n = numOf(dict.entries.get(key));
        if (n !== undefined && Number.isInteger(n) && n > 0) {
          detail[field] = n;
        } else bad(key, "不是正整数");
      }
      const custom = [...dict.entries.keys()]
        .filter((k) => !PDF_SHADING_KEYS.has(k)).slice(0, 100);
      if (custom.length > 0) detail.customKeys = custom;
      return detail;
    };

    if (kind === "ColorSpace") {
      if (value.kind === "name") {
        entry.colorSpace = value.value;
        if (!PDF_COLORSPACE_FAMILIES.has(value.value)) {
          warnings.push(
            `${where}ColorSpace${label} 色彩空间族 /${value.value} 未识别，只列族名`);
        }
        entries.push(entry);
        return;
      }
      if (value.kind !== "array" || value.items.length === 0) {
        warnings.push(`${where}ColorSpace${label} 形状认不出，跳过`);
        return;
      }
      const family = nameOf(value.items[0]);
      if (family === undefined) {
        warnings.push(`${where}ColorSpace${label} 数组首项不是名字，跳过`);
        return;
      }
      entry.colorSpace = family;
      if (!PDF_COLORSPACE_FAMILIES.has(family)) {
        warnings.push(
          `${where}ColorSpace${label} 色彩空间族 /${family} 未识别，只列族名`);
      }
      const second = value.items[1];
      if (family === "ICCBased") {
        const profile = deref(second);
        if (second?.kind === "ref") entry.profileObjectNum = second.num;
        const len = second?.kind === "ref"
          ? objects.get(second.num)?.stream?.length : undefined;
        if (len !== undefined) entry.profileBytes = len;
        if (profile?.kind === "dict") {
          const n = numOf(profile.entries.get("N"));
          if (n !== undefined && Number.isInteger(n) && n > 0) {
            entry.components = n;
          } else if (profile.entries.has("N")) badField("N", "不是正整数");
          const alt = familyOf(profile.entries.get("Alternate"));
          if (alt !== undefined) entry.alternate = alt;
          else if (profile.entries.has("Alternate")) {
            badField("Alternate", "备用色彩空间认不出");
          }
          const range = numArray(profile.entries.get("Range"));
          if (range !== undefined) {
            entry.rangeCount = range.length;
            entry.rangeValues = range.slice(0, 8);
            if (range.length > 8) {
              warnings.push(
                `${where}ColorSpace${label} /Range 超过 8 个数值，只列前 8 个`);
            }
          } else if (profile.entries.has("Range")) {
            badField("Range", "不是数值数组");
          }
          const profileCustom = [...profile.entries.keys()]
            .filter((k) => ![
              "N", "Alternate", "Range", "Length", "Filter",
              "DecodeParms", "F", "FFilter", "FDecodeParms", "DL",
            ].includes(k)).slice(0, 100);
          if (profileCustom.length > 0) entry.customKeys = profileCustom;
        } else if (second !== undefined) {
          warnings.push(
            `${where}ColorSpace${label} ICC profile 对象不存在或不是字典，profile 字段缺省不猜`);
        }
      } else if (family === "CalGray" || family === "CalRGB"
        || family === "Lab") {
        const dict = deref(second);
        if (dict?.kind === "dict") {
          const wp = numArray(dict.entries.get("WhitePoint"));
          if (wp !== undefined && wp.length === 3) entry.whitePoint = wp;
          else if (dict.entries.has("WhitePoint")) {
            badField("WhitePoint", "不是 3 个数值");
          }
          const bp = numArray(dict.entries.get("BlackPoint"));
          if (bp !== undefined && bp.length === 3) entry.blackPoint = bp;
          else if (dict.entries.has("BlackPoint")) {
            badField("BlackPoint", "不是 3 个数值");
          }
          if (family === "CalRGB") {
            const gammas = numArray(dict.entries.get("Gamma"));
            if (gammas !== undefined && gammas.length === 3) {
              entry.gammaValues = gammas;
            } else if (dict.entries.has("Gamma")) {
              badField("Gamma", "不是 3 个数值");
            }
            const matrix = numArray(dict.entries.get("Matrix"));
            if (matrix !== undefined && matrix.length === 9) {
              entry.calMatrix = matrix;
            } else if (dict.entries.has("Matrix")) {
              badField("Matrix", "不是 9 个数值");
            }
          } else if (family === "CalGray") {
            const gamma = numOf(dict.entries.get("Gamma"));
            if (gamma !== undefined) entry.gamma = gamma;
            else if (dict.entries.has("Gamma")) {
              badField("Gamma", "不是有限数");
            }
          }
          const range = numArray(dict.entries.get("Range"));
          if (range !== undefined) {
            entry.rangeCount = range.length;
            entry.rangeValues = range.slice(0, 8);
            if (range.length > 8) {
              warnings.push(
                `${where}ColorSpace${label} /Range 超过 8 个数值，只列前 8 个`);
            }
          } else if (dict.entries.has("Range")) {
            badField("Range", "不是数值数组");
          }
          const knownKeys = family === "CalRGB"
            ? ["WhitePoint", "BlackPoint", "Gamma", "Matrix", "Range"]
            : family === "CalGray"
              ? ["WhitePoint", "BlackPoint", "Gamma"]
              : ["WhitePoint", "BlackPoint", "Range"];
          const paramCustom = [...dict.entries.keys()]
            .filter((k) => !knownKeys.includes(k)).slice(0, 100);
          if (paramCustom.length > 0) entry.customKeys = paramCustom;
        } else if (second !== undefined) {
          warnings.push(
            `${where}ColorSpace${label} 参数字典不存在或不是字典，参数字段缺省不猜`);
        }
      } else if (family === "Separation" || family === "DeviceN") {
        if (family === "Separation") {
          const colorant = nameOf(second);
          if (colorant !== undefined) entry.colorants = [colorant];
          else badField("Separation", "色剂名不是名字");
          entry.components = 1;
        } else {
          const names = deref(second);
          if (names?.kind === "array") {
            const list = names.items
              .map((item) => nameOf(item))
              .filter((v): v is string => v !== undefined)
              .slice(0, 100);
            if (list.length > 0) entry.colorants = list;
            entry.components = names.items.length;
            if (list.length !== names.items.length) {
              warnings.push(
                `${where}ColorSpace${label} /DeviceN 色剂名含非名字项，只列认出的`);
            }
          } else badField("DeviceN", "色剂名不是数组");
        }
        const alt = familyOf(value.items[2]);
        if (alt !== undefined) entry.alternate = alt;
        else if (value.items[2] !== undefined) {
          warnings.push(
            `${where}ColorSpace${label} 备用色彩空间认不出，该字段缺省不猜`);
        }
        if (value.items[3] !== undefined) {
          entry.tintFunction = true;
          const tint = parseFunction(value.items[3], "TintTransform");
          if (tint !== undefined) entry.tintTransformFunction = tint;
        }
        if (family === "DeviceN" && value.items[4] !== undefined) {
          const attrs = deref(value.items[4]);
          if (attrs?.kind === "dict") {
            const subtype = nameOf(attrs.entries.get("Subtype"));
            if (subtype !== undefined) {
              entry.deviceNSubtype = subtype;
              if (subtype !== "DeviceN" && subtype !== "NChannel") {
                warnings.push(
                  `${where}ColorSpace${label} DeviceN 属性 /Subtype /${subtype} 未识别，只列原值`);
              }
            } else if (attrs.entries.has("Subtype")) {
              badField("Subtype", "不是名字");
            }
            const colorantsDict = deref(attrs.entries.get("Colorants"));
            if (colorantsDict?.kind === "dict") {
              const names = [...colorantsDict.entries.keys()]
                .slice(0, 100);
              if (names.length > 0) entry.attributeColorants = names;
              if (colorantsDict.entries.size > 100) {
                warnings.push(
                  `${where}ColorSpace${label} DeviceN 属性 /Colorants 超过 100 个，只列前 100 个`);
              }
            } else if (attrs.entries.has("Colorants")) {
              badField("Colorants", "不是字典");
            }
            const process = deref(attrs.entries.get("Process"));
            if (process?.kind === "dict") {
              const processFamily = familyOf(
                process.entries.get("ColorSpace"));
              if (processFamily !== undefined) {
                entry.processColorSpace = processFamily;
              } else if (process.entries.has("ColorSpace")) {
                badField("Process", "/ColorSpace 认不出");
              }
              const processNames = deref(
                process.entries.get("Colorants"));
              if (processNames?.kind === "array") {
                const list = processNames.items
                  .map((item) => nameOf(item))
                  .filter((v): v is string => v !== undefined)
                  .slice(0, 100);
                if (list.length > 0) entry.processColorants = list;
                if (list.length !== processNames.items.length) {
                  warnings.push(
                    `${where}ColorSpace${label} DeviceN 属性 /Process /Colorants 含非名字项，只列认出的`);
                }
              } else if (process.entries.has("Colorants")) {
                badField("Process", "/Colorants 不是数组");
              }
            } else if (attrs.entries.has("Process")) {
              badField("Process", "不是字典");
            }
            const mixing = deref(attrs.entries.get("MixingHints"));
            if (mixing?.kind === "dict") {
              const keys = [...mixing.entries.keys()].slice(0, 100);
              if (keys.length > 0) entry.mixingHints = keys;
            } else if (attrs.entries.has("MixingHints")) {
              badField("MixingHints", "不是字典");
            }
            const attrCustom = [...attrs.entries.keys()]
              .filter((k) => ![
                "Subtype", "Colorants", "Process", "MixingHints",
              ].includes(k)).slice(0, 100);
            if (attrCustom.length > 0) entry.customKeys = attrCustom;
          } else {
            warnings.push(
              `${where}ColorSpace${label} DeviceN 属性对象不存在或不是字典，属性字段缺省不猜`);
          }
        }
      } else if (family === "Indexed" || family === "I") {
        const base = familyOf(second);
        if (base !== undefined) entry.alternate = base;
        const high = numOf(value.items[2]);
        if (high !== undefined && Number.isInteger(high) && high >= 0) {
          entry.lookupHigh = high;
        } else if (value.items[2] !== undefined) {
          badField("Hival", "不是非负整数");
        }
        const lookupRaw = value.items[3];
        const lookup = deref(lookupRaw);
        if (lookup?.kind === "string") {
          entry.lookupBytes = lookup.value.length;
        } else if (lookupRaw?.kind === "ref") {
          entry.lookupObjectNum = lookupRaw.num;
          const len = objects.get(lookupRaw.num)?.stream?.length;
          if (len !== undefined) entry.lookupBytes = len;
          else warnings.push(
            `${where}ColorSpace${label} 查找表流不存在，字节数缺省不猜`);
        } else if (lookupRaw !== undefined) {
          badField("Indexed", "查找表不是字符串或流引用");
        }
      } else if (family === "Pattern" && second !== undefined) {
        const base = familyOf(second);
        if (base !== undefined) entry.alternate = base;
      }
      entries.push(entry);
      return;
    }

    if (value.kind !== "dict") {
      warnings.push(`${where}${kind}${label} 不是字典，跳过`);
      return;
    }
    const dict = value;
    if (kind === "ExtGState") {
      const alpha = (key: "CA" | "ca", field: "alphaStroke" | "alphaFill") => {
        if (!dict.entries.has(key)) return;
        const n = numOf(dict.entries.get(key));
        if (n !== undefined && n >= 0 && n <= 1) entry[field] = n;
        else badField(key, "不是 0..1 数值");
      };
      alpha("CA", "alphaStroke");
      alpha("ca", "alphaFill");
      const bmRaw = dict.entries.get("BM");
      if (bmRaw !== undefined) {
        const bm = deref(bmRaw);
        if (bm?.kind === "name") entry.blendModes = [bm.value];
        else if (bm?.kind === "array") {
          const list = bm.items
            .map((item) => nameOf(item))
            .filter((v): v is string => v !== undefined)
            .slice(0, 20);
          if (list.length > 0) entry.blendModes = list;
          if (list.length !== bm.items.length) {
            badField("BM", "混合模式含非名字项，只列认出的");
          }
        } else badField("BM", "不是名字或名字数组");
      }
      const boolField = (
        key: string,
        field: "overprintStroke" | "overprintFill" | "strokeAdjustment"
          | "alphaSource" | "textKnockout",
      ) => {
        if (!dict.entries.has(key)) return;
        const b = boolOf(dict.entries.get(key));
        if (b !== undefined) entry[field] = b;
        else badField(key, "不是布尔");
      };
      boolField("OP", "overprintStroke");
      boolField("op", "overprintFill");
      boolField("SA", "strokeAdjustment");
      boolField("AIS", "alphaSource");
      boolField("TK", "textKnockout");
      const intField = (
        key: string,
        field: "overprintMode" | "lineCap" | "lineJoin",
        max: number,
      ) => {
        if (!dict.entries.has(key)) return;
        const n = numOf(dict.entries.get(key));
        if (n !== undefined && Number.isInteger(n) && n >= 0 && n <= max) {
          entry[field] = n;
        } else badField(key, `不是 0..${max} 整数`);
      };
      intField("OPM", "overprintMode", 1);
      intField("LC", "lineCap", 2);
      intField("LJ", "lineJoin", 2);
      const numField = (
        key: string,
        field: "flatness" | "smoothness" | "lineWidth" | "miterLimit",
      ) => {
        if (!dict.entries.has(key)) return;
        const n = numOf(dict.entries.get(key));
        if (n !== undefined) entry[field] = n;
        else badField(key, "不是有限数");
      };
      numField("FL", "flatness");
      numField("SM", "smoothness");
      numField("LW", "lineWidth");
      numField("ML", "miterLimit");
      const smaskRaw = dict.entries.get("SMask");
      if (smaskRaw !== undefined) {
        const smask = deref(smaskRaw);
        if (smask?.kind === "name") {
          entry.softMask = smask.value;
          entry.softMaskDetail = { name: smask.value };
          if (smask.value !== "None") {
            warnings.push(
              `${where}ExtGState${label} /SMask 名字 /${smask.value} 未识别，只列名`);
          }
        } else if (smask?.kind === "dict") {
          const detail: PdfSoftMask = {};
          if (smaskRaw.kind === "ref") detail.objectNum = smaskRaw.num;
          else detail.inline = true;
          const sub = nameOf(smask.entries.get("S"));
          if (sub !== undefined) {
            entry.softMask = sub;
            detail.subtype = sub;
            if (sub !== "Alpha" && sub !== "Luminosity") {
              warnings.push(
                `${where}ExtGState${label} /SMask /S /${sub} 未识别，只列原值`);
            }
          } else badField("SMask", "软掩膜字典缺 /S 子类型");
          const groupRaw = smask.entries.get("G");
          if (groupRaw !== undefined) {
            if (groupRaw.kind === "ref") {
              detail.groupObjectNum = groupRaw.num;
              if (!objects.has(groupRaw.num)) {
                warnings.push(
                  `${where}ExtGState${label} /SMask /G 对象不存在，对象号原样列`);
              }
            } else badField("SMask", "/G 不是引用");
          }
          const backdrop = numArray(smask.entries.get("BC"));
          if (backdrop !== undefined) {
            detail.backdropColor = backdrop.slice(0, 8);
          } else if (smask.entries.has("BC")) {
            badField("SMask", "/BC 不是数值数组");
          }
          const smaskTransfer = parseFunction(
            smask.entries.get("TR"), "SMask");
          if (smaskTransfer !== undefined) {
            detail.transferFunction = smaskTransfer;
          }
          const smaskCustom = [...smask.entries.keys()]
            .filter((k) => !["S", "G", "BC", "TR"].includes(k))
            .slice(0, 100);
          if (smaskCustom.length > 0) detail.customKeys = smaskCustom;
          entry.softMaskDetail = detail;
        } else badField("SMask", "不是名字或字典");
      }
      const ri = nameOf(dict.entries.get("RI"));
      if (ri !== undefined) entry.renderingIntent = ri;
      else if (dict.entries.has("RI")) badField("RI", "不是名字");
      const dashRaw = dict.entries.get("D");
      if (dashRaw !== undefined) {
        const dash = deref(dashRaw);
        const pattern = dash?.kind === "array"
          ? numArray(dash.items[0]) : undefined;
        const phase = dash?.kind === "array"
          ? numOf(dash.items[1]) : undefined;
        if (pattern !== undefined && phase !== undefined) {
          entry.dashPattern = pattern.slice(0, 100);
          entry.dashPhase = phase;
        } else badField("D", "不是 [虚线数组 相位] 形态");
      }
      const fnPresent = (keys: string[]): boolean => keys.some((key) => {
        const v = deref(dict.entries.get(key));
        return v !== undefined
          && !(v.kind === "name" && v.value === "Identity");
      });
      if (fnPresent(["TR", "TR2"])) entry.transferFunction = true;
      if (fnPresent(["BG", "BG2"])) entry.blackGeneration = true;
      if (fnPresent(["UCR", "UCR2"])) entry.undercolorRemoval = true;
      const transfer = parseFunctionList(dict.entries.get("TR"), "TR");
      if (transfer !== undefined) entry.transferFunctions = transfer;
      const transfer2 = parseFunctionList(dict.entries.get("TR2"), "TR2");
      if (transfer2 !== undefined) entry.transferFunctions2 = transfer2;
      const bg = parseFunction(dict.entries.get("BG"), "BG");
      if (bg !== undefined) entry.blackGenerationFunction = bg;
      const bg2 = parseFunction(dict.entries.get("BG2"), "BG2");
      if (bg2 !== undefined) entry.blackGenerationFunction2 = bg2;
      const ucr = parseFunction(dict.entries.get("UCR"), "UCR");
      if (ucr !== undefined) entry.undercolorRemovalFunction = ucr;
      const ucr2 = parseFunction(dict.entries.get("UCR2"), "UCR2");
      if (ucr2 !== undefined) entry.undercolorRemovalFunction2 = ucr2;
      const htRaw = dict.entries.get("HT");
      const ht = deref(htRaw);
      if (ht !== undefined
        && !(ht.kind === "name" && ht.value === "Default")) {
        entry.halftone = true;
      }
      if (htRaw !== undefined) {
        if (ht === undefined) badField("HT", "半色调对象不存在");
        else if (ht.kind === "name") {
          entry.halftoneDetail = { name: ht.value };
          if (ht.value !== "Default") {
            warnings.push(
              `${where}ExtGState${label} /HT 名字 /${ht.value} 未识别，只列名`);
          }
        } else if (ht.kind === "dict") {
          const detail: PdfHalftone = {};
          if (htRaw.kind === "ref") {
            detail.objectNum = htRaw.num;
            const len = objects.get(htRaw.num)?.stream?.length;
            if (len !== undefined) detail.streamBytes = len;
          } else detail.inline = true;
          const htType = nameOf(ht.entries.get("Type"));
          if (htType !== undefined) {
            detail.type = htType;
            if (htType !== "Halftone") {
              warnings.push(
                `${where}ExtGState${label} /HT /Type /${htType} 未识别，只列原值`);
            }
          } else if (ht.entries.has("Type")) {
            badField("HT", "/Type 不是名字");
          }
          const parseHalftoneFields = (
            sub: Extract<PdfValue, { kind: "dict" }>,
            target: PdfHalftone | PdfHalftoneColorant,
            keyLabel: string,
            allowSpotFunction: boolean,
          ): void => {
            const halftoneType = numOf(sub.entries.get("HalftoneType"));
            if (halftoneType !== undefined
              && Number.isInteger(halftoneType)) {
              target.halftoneType = halftoneType;
              if (![1, 5, 6, 10, 16].includes(halftoneType)) {
                warnings.push(
                  `${where}ExtGState${label} /HT ${keyLabel}/HalftoneType ${halftoneType} 未识别，只列原值`);
              }
            } else if (sub.entries.has("HalftoneType")) {
              badField("HT", `${keyLabel}/HalftoneType 不是整数`);
            }
            for (const [dictKey, field] of [
              ["Frequency", "frequency"], ["Angle", "angle"],
            ] as const) {
              if (!sub.entries.has(dictKey)) continue;
              const n = numOf(sub.entries.get(dictKey));
              if (n !== undefined) target[field] = n;
              else badField("HT", `${keyLabel}/${dictKey} 不是有限数`);
            }
            const spotRaw = sub.entries.get("SpotFunction");
            const spot = deref(spotRaw);
            if (spot?.kind === "name") {
              target.spotFunctionName = spot.value;
            } else if (spotRaw !== undefined && allowSpotFunction) {
              const parsed = parseFunction(spotRaw, "HT");
              if (parsed !== undefined) {
                target.spotFunction = parsed;
              }
            } else if (spotRaw !== undefined) {
              badField("HT", `${keyLabel}/SpotFunction 不是名字或函数字典`);
            }
            if (sub.entries.has("AccurateScreens")) {
              const accurate = boolOf(sub.entries.get("AccurateScreens"));
              if (accurate !== undefined) {
                target.accurateScreens = accurate;
              } else {
                badField("HT", `${keyLabel}/AccurateScreens 不是布尔`);
              }
            }
          };
          parseHalftoneFields(ht, detail, "", true);
          if (ht.entries.has("TransferFunction")) {
            const parsed = parseFunction(
              ht.entries.get("TransferFunction"), "HT");
            if (parsed !== undefined) detail.transferFunction = parsed;
          }
          for (const [dictKey, field] of [
            ["Width", "width"], ["Height", "height"],
          ] as const) {
            if (!ht.entries.has(dictKey)) continue;
            const n = numOf(ht.entries.get(dictKey));
            if (n !== undefined && Number.isInteger(n) && n > 0) {
              detail[field] = n;
            } else badField("HT", `/${dictKey} 不是正整数`);
          }
          const PDF_HALFTONE_KEYS = new Set([
            "Type", "HalftoneType", "Frequency", "Angle",
            "SpotFunction", "AccurateScreens", "TransferFunction",
            "Width", "Height", "Length", "Filter", "DecodeParms",
            "F", "FFilter", "FDecodeParms", "DL",
          ]);
          if (detail.halftoneType === 5) {
            const colorants: PdfHalftoneColorant[] = [];
            for (const [colorantName, colorantRaw] of ht.entries) {
              if (PDF_HALFTONE_KEYS.has(colorantName)) continue;
              const sub = deref(colorantRaw);
              if (sub?.kind !== "dict") {
                warnings.push(
                  `${where}ExtGState${label} /HT 色剂 /${colorantName} 不是字典，该色剂缺省不猜`);
                continue;
              }
              const colorant: PdfHalftoneColorant = {
                name: colorantName,
              };
              if (colorantRaw.kind === "ref") {
                colorant.objectNum = colorantRaw.num;
              }
              parseHalftoneFields(sub, colorant, `/${colorantName} `, true);
              const subCustom = [...sub.entries.keys()]
                .filter((k) => !PDF_HALFTONE_KEYS.has(k)).slice(0, 100);
              if (subCustom.length > 0) colorant.customKeys = subCustom;
              colorants.push(colorant);
              if (colorants.length >= 100) {
                warnings.push(
                  `${where}ExtGState${label} /HT 色剂超过 100 个，只列前 100 个`);
                break;
              }
            }
            if (colorants.length > 0) detail.colorants = colorants;
          } else {
            const custom = [...ht.entries.keys()]
              .filter((k) => !PDF_HALFTONE_KEYS.has(k)).slice(0, 100);
            if (custom.length > 0) detail.customKeys = custom;
          }
          entry.halftoneDetail = detail;
        } else badField("HT", "不是名字或字典");
      }
      const fontRaw = dict.entries.get("Font");
      if (fontRaw !== undefined) {
        const fontArray = deref(fontRaw);
        if (fontArray?.kind === "array" && fontArray.items.length === 2) {
          const fontRef = fontArray.items[0];
          const fontDict = deref(fontRef);
          if (fontRef?.kind === "ref") entry.fontObjectNum = fontRef.num;
          const baseFont = fontDict?.kind === "dict"
            ? nameOf(fontDict.entries.get("BaseFont")) : undefined;
          if (baseFont !== undefined) entry.fontBaseFont = baseFont;
          else {
            warnings.push(
              `${where}ExtGState${label} /Font 字体对象不存在或缺 /BaseFont，字体名缺省不猜`);
          }
          const size = numOf(fontArray.items[1]);
          if (size !== undefined && size > 0) entry.fontSize = size;
          else badField("Font", "字号不是正数");
        } else badField("Font", "不是 [字体 字号] 数组");
      }
      const custom = [...dict.entries.keys()]
        .filter((key) => !PDF_EXTGSTATE_KEYS.has(key))
        .slice(0, 100);
      if (custom.length > 0) entry.customKeys = custom;
    } else if (kind === "Pattern") {
      const type = numOf(dict.entries.get("PatternType"));
      if (type !== undefined && Number.isInteger(type)) {
        entry.patternType = type;
        if (type !== 1 && type !== 2) {
          warnings.push(
            `${where}Pattern${label} /PatternType ${type} 未识别，只列原值`);
        }
      } else if (dict.entries.has("PatternType")) {
        badField("PatternType", "不是整数");
      } else {
        warnings.push(`${where}Pattern${label} 缺 /PatternType，该字段缺省不猜`);
      }
      for (const [key, field, known] of [
        ["PaintType", "paintType", [1, 2]],
        ["TilingType", "tilingType", [1, 2, 3]],
      ] as const) {
        if (!dict.entries.has(key)) continue;
        const n = numOf(dict.entries.get(key));
        if (n !== undefined && Number.isInteger(n)) {
          entry[field] = n;
          if (!(known as readonly number[]).includes(n)) {
            warnings.push(
              `${where}Pattern${label} /${key} ${n} 未识别，只列原值`);
          }
        } else badField(key, "不是整数");
      }
      const patternTypeName = nameOf(dict.entries.get("Type"));
      if (patternTypeName !== undefined
        && patternTypeName !== "Pattern") {
        warnings.push(
          `${where}Pattern${label} /Type /${patternTypeName} 不是 Pattern，只列原值`);
      } else if (dict.entries.has("Type")
        && patternTypeName === undefined) {
        badField("Type", "不是名字");
      }
      const bbox = numArray(dict.entries.get("BBox"));
      if (bbox !== undefined && bbox.length === 4) entry.bbox = bbox;
      else if (dict.entries.has("BBox")) badField("BBox", "不是 4 个数值");
      for (const [key, field] of [
        ["XStep", "xStep"], ["YStep", "yStep"],
      ] as const) {
        if (!dict.entries.has(key)) continue;
        const n = numOf(dict.entries.get(key));
        if (n !== undefined) entry[field] = n;
        else badField(key, "不是有限数");
      }
      const matrix = numArray(dict.entries.get("Matrix"));
      if (matrix !== undefined && matrix.length === 6) entry.matrix = matrix;
      else if (dict.entries.has("Matrix")) badField("Matrix", "不是 6 个数值");
      const resourcesRaw = dict.entries.get("Resources");
      if (resourcesRaw !== undefined) {
        const resources = deref(resourcesRaw);
        if (resources?.kind === "dict") {
          const categories = [...resources.entries.keys()];
          entry.resourceCategories = categories.slice(0, 100);
          if (categories.length > 100) {
            warnings.push(
              `${where}Pattern${label} /Resources 类别超过 100 个，只列前 100 个`);
          }
          const counts: Record<string, number> = {};
          for (const category of entry.resourceCategories) {
            const cat = deref(resources.entries.get(category));
            if (cat?.kind === "dict") counts[category] = cat.entries.size;
          }
          if (Object.keys(counts).length > 0) {
            entry.resourceCounts = counts;
          }
        } else badField("Resources", "不是字典");
      }
      const extGStateRaw = dict.entries.get("ExtGState");
      if (extGStateRaw !== undefined) {
        const extGState = deref(extGStateRaw);
        if (extGState?.kind === "dict") {
          entry.patternExtGState = true;
          if (extGStateRaw.kind === "ref") {
            entry.patternExtGStateObjectNum = extGStateRaw.num;
          }
        } else badField("ExtGState", "不是字典");
      }
      const shadingRaw = dict.entries.get("Shading");
      if (shadingRaw !== undefined) {
        if (shadingRaw.kind === "ref") nestedShadingNums.add(shadingRaw.num);
        const detail = parseShading(shadingRaw, "/Shading ");
        if (detail !== undefined) {
          entry.shadingDetail = detail;
          if (detail.shadingType !== undefined) {
            entry.shadingType = detail.shadingType;
          }
        }
      }
      const PDF_PATTERN_KEYS = new Set([
        "Type", "PatternType", "PaintType", "TilingType",
        "BBox", "XStep", "YStep", "Resources", "Matrix",
        "Shading", "ExtGState", "Length", "Filter",
        "DecodeParms", "F", "FFilter", "FDecodeParms", "DL",
      ]);
      const patternCustom = [...dict.entries.keys()]
        .filter((k) => !PDF_PATTERN_KEYS.has(k)).slice(0, 100);
      if (patternCustom.length > 0) entry.customKeys = patternCustom;
      if (streamLen !== undefined) entry.streamBytes = streamLen;
    } else {
      // Shading（第 299 批起细节进 shadingDetail，
      // 旧扁平字段同口径回填）。
      const detail = parseShading(raw, "");
      if (detail !== undefined) {
        entry.shadingDetail = detail;
        if (detail.shadingType !== undefined) {
          entry.shadingType = detail.shadingType;
        }
        if (detail.colorSpace !== undefined) {
          entry.colorSpace = detail.colorSpace;
        }
        if (detail.background !== undefined) {
          entry.background = detail.background;
        }
        if (detail.bbox !== undefined) entry.bbox = detail.bbox;
        if (detail.antiAlias !== undefined) {
          entry.antiAlias = detail.antiAlias;
        }
        if (detail.functionCount !== undefined) {
          entry.functionCount = detail.functionCount;
        }
        if (detail.coordsCount !== undefined) {
          entry.coordsCount = detail.coordsCount;
        }
        if (detail.domainCount !== undefined) {
          entry.domainCount = detail.domainCount;
        }
        if (detail.extend !== undefined) entry.extend = detail.extend;
        if (detail.customKeys !== undefined) {
          entry.customKeys = detail.customKeys;
        }
      }
      if (streamLen !== undefined) entry.streamBytes = streamLen;
    }
    entries.push(entry);
  };

  const walkResources = (
    resources: PdfValue | undefined,
    meta: Meta,
    depth: number,
    formVisited: Set<number>,
    annotationSeen?: Set<string>,
  ): void => {
    const res = deref(resources);
    if (res?.kind !== "dict") return;
    const where = whereOf(meta);
    const patternDicts: {
      dict: Extract<PdfValue, { kind: "dict" }>; objectNum?: number;
    }[] = [];
    for (const kind of PDF_GRAPHIC_CATEGORIES) {
      const catRaw = res.entries.get(kind);
      if (catRaw === undefined) continue;
      const cat = deref(catRaw);
      if (cat?.kind !== "dict") {
        warnings.push(`${where} /${kind} 不是字典，该处图形资源未读`);
        continue;
      }
      for (const [name, value] of cat.entries) {
        if (meta.annotation && annotationSeen) {
          const key = value.kind === "ref"
            ? `${kind}/${name}#${value.num}` : `${kind}/${name}#`;
          if (annotationSeen.has(key)) continue;
          annotationSeen.add(key);
        }
        addEntry(kind, value, meta, name);
        if (kind === "Pattern") {
          const dict = deref(value);
          if (dict?.kind === "dict" && dict.entries.has("Resources")) {
            patternDicts.push({
              dict,
              ...(value.kind === "ref" ? { objectNum: value.num } : {}),
            });
          }
        }
      }
    }
    // 平铺图案自身 Resources 里的图形资源同样列（来源同页）。
    for (const { dict, objectNum } of patternDicts) {
      if (objectNum !== undefined) {
        if (formVisited.has(objectNum)) continue;
        formVisited.add(objectNum);
      }
      if (depth >= PDF_GRAPHIC_MAX_FORM_DEPTH) {
        warnings.push(
          `${where} 图案 Resources 嵌套超过 ${PDF_GRAPHIC_MAX_FORM_DEPTH} 层，更深图形资源未读`);
        continue;
      }
      walkResources(dict.entries.get("Resources"), meta, depth + 1,
        formVisited, annotationSeen);
    }
    const xobjects = deref(res.entries.get("XObject"));
    if (xobjects?.kind !== "dict") return;
    for (const [name, value] of xobjects.entries) {
      const dict = deref(value);
      if (dict?.kind !== "dict") continue;
      if (nameOf(dict.entries.get("Subtype")) !== "Form") continue;
      const objectNum = value.kind === "ref" ? value.num : undefined;
      if (objectNum !== undefined) {
        if (formVisited.has(objectNum)) continue;
        formVisited.add(objectNum);
      }
      if (depth >= PDF_GRAPHIC_MAX_FORM_DEPTH) {
        warnings.push(
          `${where} Form XObject /${name} 嵌套超过 ${PDF_GRAPHIC_MAX_FORM_DEPTH} 层，更深图形资源未读`);
        continue;
      }
      walkResources(dict.entries.get("Resources"), meta, depth + 1,
        formVisited, annotationSeen);
    }
  };

  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  interface AnnotCtx {
    page?: number;
    seen: Set<string>;
    streams: Set<number>;
  }
  const walkAppearance = (
    value: PdfValue, depth: number, ctx: AnnotCtx,
  ): void => {
    if (depth > 32) return;
    const objectNum = value.kind === "ref" ? value.num : undefined;
    if (objectNum !== undefined && ctx.streams.has(objectNum)) return;
    const dict = deref(value);
    if (dict?.kind !== "dict") return;
    const hasStream = objectNum !== undefined
      && objects.get(objectNum)?.stream != null;
    const looksLikeStream = hasStream
      || nameOf(dict.entries.get("Subtype")) === "Form"
      || dict.entries.has("BBox")
      || dict.entries.has("Resources");
    if (!looksLikeStream) {
      for (const sub of dict.entries.values()) {
        walkAppearance(sub, depth + 1, ctx);
      }
      return;
    }
    if (objectNum !== undefined) ctx.streams.add(objectNum);
    if (dict.entries.has("Resources")) {
      walkResources(dict.entries.get("Resources"),
        { ...(ctx.page !== undefined ? { page: ctx.page } : {}),
          annotation: true },
        0, new Set(), ctx.seen);
    }
  };
  const scanAnnotationDict = (
    dict: Extract<PdfValue, { kind: "dict" }>, ctx: AnnotCtx,
  ): void => {
    const ap = deref(dict.entries.get("AP"));
    if (ap?.kind !== "dict") return;
    for (const key of ["N", "R", "D"]) {
      const value = ap.entries.get(key);
      if (value !== undefined) walkAppearance(value, 0, ctx);
    }
  };

  for (const [idx, pageNum] of pageNums.entries()) {
    const ownObj = objects.get(pageNum);
    const own = ownObj ? parsePdfValue(ownObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    for (const dict of [own, ...ancestors]) {
      if (dict?.kind === "dict" && dict.entries.has("Resources")) {
        walkResources(dict.entries.get("Resources"),
          { page: idx + 1 }, 0, new Set());
        break;
      }
    }
    if (own?.kind === "dict") {
      const annotsRaw = own.entries.get("Annots");
      if (annotsRaw?.kind === "ref") {
        mountedAnnotsArrayNums.add(annotsRaw.num);
      }
      const annots = deref(annotsRaw);
      if (annots?.kind === "array") {
        const ctx: AnnotCtx = {
          page: idx + 1, seen: new Set(), streams: new Set(),
        };
        let scanned = 0;
        let scanTruncated = false;
        for (const item of annots.items) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          if (scanned >= PDF_GRAPHIC_MAX_ENTRIES) {
            if (!scanTruncated) {
              scanTruncated = true;
              warnings.push(
                `第 ${idx + 1} 页批注超过 ${PDF_GRAPHIC_MAX_ENTRIES} 条，`
                + "其余批注外观图形资源未读");
            }
            break;
          }
          scanned++;
          const dict = deref(item);
          if (dict?.kind !== "dict") continue;
          scanAnnotationDict(dict, ctx);
        }
      }
    }
  }
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_GRAPHIC_MAX_ENTRIES);
    if (orphan.truncated) {
      warnings.push(
        `未挂页批注超过 ${PDF_GRAPHIC_MAX_ENTRIES} 条，`
        + "其余批注外观图形资源未读");
    }
    const ctx: AnnotCtx = { seen: new Set(), streams: new Set() };
    for (const dict of orphan.dicts) scanAnnotationDict(dict, ctx);
  }
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const catalog = parsePdfValue(obj.dict);
    if (catalog?.kind !== "dict") continue;
    const acroForm = deref(catalog.entries.get("AcroForm"));
    if (acroForm?.kind === "dict" && acroForm.entries.has("DR")) {
      walkResources(acroForm.entries.get("DR"),
        { acroForm: true }, 0, new Set());
    }
    break;
  }
  // 孤儿图形资源：未被资源引用、又不是图案内嵌渐变的对象。
  const listedNums = new Set(entries
    .map((e) => e.objectNum)
    .filter((v): v is number => v !== undefined));
  let orphans = 0;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (listedNums.has(obj.num) || nestedShadingNums.has(obj.num)) continue;
    let kind: PdfGraphicKind | undefined;
    // 只认对象顶层键：页/外观字典 Resources 里内嵌的
    // PatternType/ShadingType 不是该对象本身。
    const parsed = parsePdfValue(obj.dict);
    if (parsed?.kind === "dict") {
      if (nameOf(parsed.entries.get("Type")) === "ExtGState") {
        kind = "ExtGState";
      } else if (parsed.entries.has("PatternType")) kind = "Pattern";
      else if (parsed.entries.has("ShadingType")) kind = "Shading";
    } else if (parsed?.kind === "array" && parsed.items.length > 1) {
      const family = nameOf(parsed.items[0]);
      if (family !== undefined && family !== "Pattern"
        && PDF_COLORSPACE_FAMILIES.has(family)) {
        kind = "ColorSpace";
      }
    }
    if (kind === undefined) continue;
    orphans++;
    addEntry(kind, { kind: "ref", num: obj.num }, {});
  }
  if (orphans > 0) {
    warnings.push(pageNums.length === 0
      ? `无可用页树，${orphans} 个图形资源页属不明已列在清单中`
      : `${orphans} 个图形资源未被页面/表单/批注外观资源引用，已列在清单末尾页属不明`);
  }
  return { graphicResources: entries, graphicStreamNums, warnings };
}

export const PDF_FORM_XOBJECT_MAX_ENTRIES = 1000;
const PDF_FORM_XOBJECT_MAX_DEPTH = 32;
const PDF_FORM_XOBJECT_KEYS = new Set([
  "Type", "Subtype", "BBox", "Matrix", "Resources", "Group",
  "OC", "StructParents", "StructParent", "LastModified",
  "Metadata", "PieceInfo", "Length", "Filter", "DecodeParms",
  "F", "FFilter", "FDecodeParms", "DL",
]);

/**
 * 第 262 批：Form XObject 清单（只读列明，不渲染不执行）。
 * 按页树顺序读各页 Resources（祖先继承、近者胜）→/XObject
 * 中 /Subtype/Form 条目，Form 与平铺图案 Resources 嵌套
 * 递归（同页同一对象只展开一次防成环，异名引用另列），
 * 挂页/未挂页批注 /AP 外观流本身与外观 Resources 里的
 * Form 同口径（annotation 标记、外观种类/状态），
 * AcroForm /DR 默认资源单列；未被引用的 Form 对象附
 * 末尾、页属不明明示（只认对象顶层 /Subtype/Form）。
 * 条目列 BBox/Matrix/Resources 类别与计数/Group 透明度
 * 组/OC 图层/结构父键/最后修改/元数据与 PieceInfo
 * 有无，未识别键只列名；形状不合明示警告并缺省。
 * Form 流文本抽取口径不变（不因列清单而排除）。
 */
function extractFormXObjects(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): { formXObjects: PdfFormXObject[]; warnings: string[] } {
  const warnings: string[] = [];
  const entries: PdfFormXObject[] = [];
  let truncated = false;
  interface Meta {
    page?: number; acroForm?: boolean; annotation?: boolean;
    appearance?: string; appearanceState?: string;
  }
  const whereOf = (meta: Meta): string => meta.page !== undefined
    ? `第 ${meta.page} 页${meta.annotation ? "批注外观" : ""}`
    : meta.acroForm ? "AcroForm 默认资源"
      : meta.annotation ? "批注外观（页属不明）" : "页属不明";
  const deref = (value: PdfValue | undefined): PdfValue | undefined =>
    derefPdfValue(objects, value, new Set());
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = deref(value);
    return v?.kind === "name" ? v.value : undefined;
  };
  const numOf = (value: PdfValue | undefined): number | undefined => {
    const v = deref(value);
    return v?.kind === "number" && Number.isFinite(v.value)
      ? v.value : undefined;
  };
  const boolOf = (value: PdfValue | undefined): boolean | undefined => {
    const v = deref(value);
    return v?.kind === "word" && (v.value === "true" || v.value === "false")
      ? v.value === "true" : undefined;
  };
  const numArray = (
    value: PdfValue | undefined,
  ): number[] | undefined => {
    const v = deref(value);
    if (v?.kind !== "array") return undefined;
    const out: number[] = [];
    for (const item of v.items) {
      const n = numOf(item);
      if (n === undefined) return undefined;
      out.push(n);
    }
    return out;
  };

  const addEntry = (
    raw: PdfValue,
    meta: Meta,
    name?: string,
  ): Extract<PdfValue, { kind: "dict" }> | undefined => {
    if (entries.length >= PDF_FORM_XOBJECT_MAX_ENTRIES) {
      if (!truncated) {
        truncated = true;
        warnings.push(
          `Form XObject 超过 ${PDF_FORM_XOBJECT_MAX_ENTRIES} 个，清单已截断`);
      }
      return undefined;
    }
    const where = whereOf(meta);
    const label = name ? ` /${name}` : "";
    const objectNum = raw.kind === "ref" ? raw.num : undefined;
    const value = deref(raw);
    if (value === undefined) {
      warnings.push(`${where} Form XObject${label} 对象不存在，跳过`);
      return undefined;
    }
    if (value.kind !== "dict") {
      warnings.push(`${where} Form XObject${label} 不是字典，跳过`);
      return undefined;
    }
    const dict = value;
    const entry: PdfFormXObject = {};
    if (meta.page !== undefined) entry.page = meta.page;
    if (name !== undefined) entry.name = name;
    if (objectNum !== undefined) entry.objectNum = objectNum;
    if (meta.acroForm) entry.acroForm = true;
    if (meta.annotation) entry.annotation = true;
    if (meta.appearance !== undefined) entry.appearance = meta.appearance;
    if (meta.appearanceState !== undefined) {
      entry.appearanceState = meta.appearanceState;
    }
    const badField = (key: string, what: string): void => {
      warnings.push(
        `${where} Form XObject${label} /${key} ${what}，该字段缺省不猜`);
    };
    const bbox = numArray(dict.entries.get("BBox"));
    if (bbox !== undefined && bbox.length === 4) entry.bbox = bbox;
    else if (dict.entries.has("BBox")) badField("BBox", "不是 4 个数值");
    else warnings.push(
      `${where} Form XObject${label} 缺 /BBox，该字段缺省不猜`);
    const matrix = numArray(dict.entries.get("Matrix"));
    if (matrix !== undefined && matrix.length === 6) entry.matrix = matrix;
    else if (dict.entries.has("Matrix")) badField("Matrix", "不是 6 个数值");
    const streamLen = objectNum !== undefined
      ? objects.get(objectNum)?.stream?.length : undefined;
    if (streamLen !== undefined) entry.streamBytes = streamLen;
    const resources = deref(dict.entries.get("Resources"));
    if (resources?.kind === "dict") {
      const categories = [...resources.entries.keys()].slice(0, 100);
      if (categories.length > 0) entry.resourceCategories = categories;
      const counts: Record<string, number> = {};
      for (const [cat, catRaw] of resources.entries) {
        const catDict = deref(catRaw);
        if (catDict?.kind === "dict") counts[cat] = catDict.entries.size;
      }
      if (Object.keys(counts).length > 0) entry.resourceCounts = counts;
    } else if (dict.entries.has("Resources")) {
      badField("Resources", "不是字典");
    }
    const group = deref(dict.entries.get("Group"));
    if (group?.kind === "dict") {
      const sub = nameOf(group.entries.get("S"));
      if (sub !== undefined) entry.groupSubtype = sub;
      else if (group.entries.has("S")) badField("Group/S", "不是名字");
      const csRaw = deref(group.entries.get("CS"));
      const cs = csRaw?.kind === "name" ? csRaw.value
        : csRaw?.kind === "array" ? nameOf(csRaw.items[0]) : undefined;
      if (cs !== undefined) entry.groupColorSpace = cs;
      else if (group.entries.has("CS")) badField("Group/CS", "色彩空间认不出");
      for (const [key, field] of [
        ["I", "groupIsolated"], ["K", "groupKnockout"],
      ] as const) {
        if (!group.entries.has(key)) continue;
        const b = boolOf(group.entries.get(key));
        if (b !== undefined) entry[field] = b;
        else badField(`Group/${key}`, "不是布尔");
      }
    } else if (dict.entries.has("Group")) {
      badField("Group", "不是字典");
    }
    const oc = deref(dict.entries.get("OC"));
    if (oc?.kind === "dict") {
      const layerName = deref(oc.entries.get("Name"));
      if (layerName?.kind === "string" && layerName.value) {
        entry.layer = layerName.value.slice(0, 2000);
      }
    } else if (dict.entries.has("OC") && oc !== undefined) {
      badField("OC", "不是字典");
    }
    for (const [key, field] of [
      ["StructParents", "structParents"],
      ["StructParent", "structParent"],
    ] as const) {
      if (!dict.entries.has(key)) continue;
      const n = numOf(dict.entries.get(key));
      if (n !== undefined && Number.isInteger(n) && n >= 0) entry[field] = n;
      else badField(key, "不是非负整数");
    }
    const modified = deref(dict.entries.get("LastModified"));
    if (modified?.kind === "string") {
      entry.lastModified = normalizePdfDate(modified.value);
    } else if (dict.entries.has("LastModified")) {
      badField("LastModified", "不是字符串");
    }
    if (dict.entries.has("Metadata")) entry.metadata = true;
    const pieceInfo = deref(dict.entries.get("PieceInfo"));
    if (pieceInfo?.kind === "dict") {
      const apps = [...pieceInfo.entries.keys()].slice(0, 100);
      if (apps.length > 0) entry.pieceInfoApps = apps;
    } else if (dict.entries.has("PieceInfo")) {
      badField("PieceInfo", "不是字典");
    }
    const custom = [...dict.entries.keys()]
      .filter((key) => !PDF_FORM_XOBJECT_KEYS.has(key))
      .slice(0, 100);
    if (custom.length > 0) entry.customKeys = custom;
    entries.push(entry);
    return dict;
  };

  const walkResources = (
    resources: PdfValue | undefined,
    meta: Meta,
    depth: number,
    visited: Set<number>,
    annotationSeen?: Set<string>,
  ): void => {
    const res = deref(resources);
    if (res?.kind !== "dict") return;
    const where = whereOf(meta);
    const nested: { dict: Extract<PdfValue, { kind: "dict" }>; objectNum?: number; label: string }[] = [];
    const xobjects = deref(res.entries.get("XObject"));
    if (xobjects?.kind === "dict") {
      for (const [name, value] of xobjects.entries) {
        const dict = deref(value);
        if (dict?.kind !== "dict") {
          if (value.kind === "ref" && !objects.has(value.num)) {
            warnings.push(
              `${where} XObject /${name} 对象不存在，跳过`);
          }
          continue;
        }
        if (nameOf(dict.entries.get("Subtype")) !== "Form") continue;
        if (meta.annotation && annotationSeen) {
          const key = value.kind === "ref"
            ? `${name}#${value.num}` : `${name}#`;
          if (annotationSeen.has(key)) continue;
          annotationSeen.add(key);
        }
        addEntry(value, meta, name);
        nested.push({
          dict,
          ...(value.kind === "ref" ? { objectNum: value.num } : {}),
          label: `Form XObject /${name}`,
        });
      }
    } else if (res.entries.has("XObject")) {
      warnings.push(`${where} /XObject 不是字典，该处 Form 未读`);
    }
    const patterns = deref(res.entries.get("Pattern"));
    if (patterns?.kind === "dict") {
      for (const [name, value] of patterns.entries) {
        const dict = deref(value);
        if (dict?.kind === "dict" && dict.entries.has("Resources")) {
          nested.push({
            dict,
            ...(value.kind === "ref" ? { objectNum: value.num } : {}),
            label: `图案 /${name}`,
          });
        }
      }
    }
    for (const { dict, objectNum, label } of nested) {
      if (objectNum !== undefined) {
        if (visited.has(objectNum)) continue;
        visited.add(objectNum);
      }
      if (!dict.entries.has("Resources")) continue;
      if (depth >= PDF_FORM_XOBJECT_MAX_DEPTH) {
        warnings.push(
          `${where} ${label} 嵌套超过 ${PDF_FORM_XOBJECT_MAX_DEPTH} 层，更深 Form 未读`);
        continue;
      }
      walkResources(dict.entries.get("Resources"), meta, depth + 1,
        visited, annotationSeen);
    }
  };

  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  interface AnnotCtx {
    page?: number;
    seen: Set<string>;
    appearanceSeen: Set<string>;
  }
  const walkAppearance = (
    value: PdfValue, kind: string, state: string | undefined,
    depth: number, ctx: AnnotCtx,
  ): void => {
    if (depth > 32) return;
    const dict = deref(value);
    if (dict?.kind !== "dict") {
      if (value.kind === "ref" && !objects.has(value.num)) {
        warnings.push(
          `${whereOf({ ...(ctx.page !== undefined ? { page: ctx.page } : {}), annotation: true })}`
          + ` 批注外观 ${kind}${state ? `/${state}` : ""} 对象不存在，跳过`);
      }
      return;
    }
    const objectNum = value.kind === "ref" ? value.num : undefined;
    const hasStream = objectNum !== undefined
      && objects.get(objectNum)?.stream != null;
    const looksLikeStream = hasStream
      || nameOf(dict.entries.get("Subtype")) === "Form"
      || dict.entries.has("BBox")
      || dict.entries.has("Resources");
    if (!looksLikeStream) {
      // 状态子字典：键为状态名，值为外观流。
      for (const [stateName, sub] of dict.entries) {
        walkAppearance(sub, kind, stateName, depth + 1, ctx);
      }
      return;
    }
    const key = `${objectNum ?? ""}|${kind}|${state ?? ""}`;
    if (ctx.appearanceSeen.has(key)) return;
    ctx.appearanceSeen.add(key);
    addEntry(value, {
      ...(ctx.page !== undefined ? { page: ctx.page } : {}),
      annotation: true,
      appearance: kind,
      ...(state !== undefined ? { appearanceState: state } : {}),
    });
    if (dict.entries.has("Resources")) {
      walkResources(dict.entries.get("Resources"),
        { ...(ctx.page !== undefined ? { page: ctx.page } : {}),
          annotation: true },
        0, new Set(), ctx.seen);
    }
  };
  const scanAnnotationDict = (
    dict: Extract<PdfValue, { kind: "dict" }>, ctx: AnnotCtx,
  ): void => {
    const ap = deref(dict.entries.get("AP"));
    if (ap?.kind !== "dict") return;
    for (const kind of ["N", "R", "D"]) {
      const value = ap.entries.get(kind);
      if (value !== undefined) walkAppearance(value, kind, undefined, 0, ctx);
    }
  };

  for (const [idx, pageNum] of pageNums.entries()) {
    const ownObj = objects.get(pageNum);
    const own = ownObj ? parsePdfValue(ownObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    for (const dict of [own, ...ancestors]) {
      if (dict?.kind === "dict" && dict.entries.has("Resources")) {
        walkResources(dict.entries.get("Resources"),
          { page: idx + 1 }, 0, new Set());
        break;
      }
    }
    if (own?.kind === "dict") {
      const annotsRaw = own.entries.get("Annots");
      if (annotsRaw?.kind === "ref") {
        mountedAnnotsArrayNums.add(annotsRaw.num);
      }
      const annots = deref(annotsRaw);
      if (annots?.kind === "array") {
        const ctx: AnnotCtx = {
          page: idx + 1, seen: new Set(), appearanceSeen: new Set(),
        };
        let scanned = 0;
        let scanTruncated = false;
        for (const item of annots.items) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          if (scanned >= PDF_FORM_XOBJECT_MAX_ENTRIES) {
            if (!scanTruncated) {
              scanTruncated = true;
              warnings.push(
                `第 ${idx + 1} 页批注超过 ${PDF_FORM_XOBJECT_MAX_ENTRIES} 条，`
                + "其余批注外观 Form 未读");
            }
            break;
          }
          scanned++;
          const dict = deref(item);
          if (dict?.kind !== "dict") continue;
          scanAnnotationDict(dict, ctx);
        }
      }
    }
  }
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_FORM_XOBJECT_MAX_ENTRIES);
    if (orphan.truncated) {
      warnings.push(
        `未挂页批注超过 ${PDF_FORM_XOBJECT_MAX_ENTRIES} 条，`
        + "其余批注外观 Form 未读");
    }
    const ctx: AnnotCtx = { seen: new Set(), appearanceSeen: new Set() };
    for (const dict of orphan.dicts) scanAnnotationDict(dict, ctx);
  }
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const catalog = parsePdfValue(obj.dict);
    if (catalog?.kind !== "dict") continue;
    const acroForm = deref(catalog.entries.get("AcroForm"));
    if (acroForm?.kind === "dict" && acroForm.entries.has("DR")) {
      walkResources(acroForm.entries.get("DR"),
        { acroForm: true }, 0, new Set());
    }
    break;
  }
  const listedNums = new Set(entries
    .map((e) => e.objectNum)
    .filter((v): v is number => v !== undefined));
  let orphans = 0;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (listedNums.has(obj.num)) continue;
    const parsed = parsePdfValue(obj.dict);
    if (parsed?.kind !== "dict") continue;
    if (nameOf(parsed.entries.get("Subtype")) !== "Form") continue;
    orphans++;
    addEntry({ kind: "ref", num: obj.num }, {});
  }
  if (orphans > 0) {
    warnings.push(pageNums.length === 0
      ? `无可用页树，${orphans} 个 Form XObject 页属不明已列在清单中`
      : `${orphans} 个 Form XObject 未被页面/批注外观资源引用，已列在清单末尾页属不明`);
  }
  return { formXObjects: entries, warnings };
}

export const PDF_OTHER_XOBJECT_MAX_ENTRIES = 1000;
const PDF_OTHER_XOBJECT_KEYS = new Set([
  "Type", "Subtype", "Level1", "Length", "Filter",
  "DecodeParms", "DL", "F", "FFilter", "FDecodeParms",
  "BBox", "Matrix", "Resources", "OC", "StructParents",
  "StructParent", "LastModified", "Metadata", "PieceInfo",
  "AF",
]);

/**
 * 第 300 批：其余 XObject 清单（只列不执行不渲染）。
 * 页/Form/图案/批注外观/AcroForm Resources 的 /XObject
 * 里 /Subtype 不是 Form/Image 的条目（PostScript /PS、
 * 未知子类型、缺 /Subtype），未被引用的 /Type/XObject
 * 孤儿对象附末尾页属不明。条目流与未识别键/Metadata/
 * PieceInfo/AF 嵌套流排除正文抽取，内容不导出；
 * 外部文件 /F 只标有无、路径不导出。形状不合明示。
 */
function extractOtherXObjects(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): {
  otherXObjects: PdfOtherXObject[];
  otherStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const entries: PdfOtherXObject[] = [];
  const otherStreamNums = new Set<number>();
  let truncated = false;
  interface Meta {
    page?: number; acroForm?: boolean; annotation?: boolean;
  }
  const whereOf = (meta: Meta): string => meta.page !== undefined
    ? `第 ${meta.page} 页${meta.annotation ? "批注外观" : ""}`
    : meta.acroForm ? "AcroForm 默认资源"
      : meta.annotation ? "批注外观（页属不明）" : "页属不明";
  const deref = (value: PdfValue | undefined): PdfValue | undefined =>
    derefPdfValue(objects, value, new Set());
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = deref(value);
    return v?.kind === "name" ? v.value : undefined;
  };
  const numOf = (value: PdfValue | undefined): number | undefined => {
    const v = deref(value);
    return v?.kind === "number" && Number.isFinite(v.value)
      ? v.value : undefined;
  };
  const numArray = (
    value: PdfValue | undefined,
  ): number[] | undefined => {
    const v = deref(value);
    if (v?.kind !== "array") return undefined;
    const out: number[] = [];
    for (const item of v.items) {
      const n = numOf(item);
      if (n === undefined) return undefined;
      out.push(n);
    }
    return out;
  };
  const filterNames = (
    value: PdfValue | undefined,
  ): string[] | undefined => {
    const v = deref(value);
    if (v?.kind === "name") return [v.value];
    if (v?.kind !== "array") return undefined;
    const out: string[] = [];
    for (const item of v.items) {
      const n = nameOf(item);
      if (n === undefined) return undefined;
      out.push(n);
    }
    return out;
  };

  const addEntry = (
    raw: PdfValue,
    dict: Extract<PdfValue, { kind: "dict" }>,
    meta: Meta,
    name?: string,
  ): void => {
    if (entries.length >= PDF_OTHER_XOBJECT_MAX_ENTRIES) {
      if (!truncated) {
        truncated = true;
        warnings.push(
          `其余 XObject 超过 ${PDF_OTHER_XOBJECT_MAX_ENTRIES} 个，清单已截断`);
      }
      return;
    }
    const where = whereOf(meta);
    const label = name ? ` /${name}` : "";
    const objectNum = raw.kind === "ref" ? raw.num : undefined;
    const entry: PdfOtherXObject = {};
    if (meta.page !== undefined) entry.page = meta.page;
    if (name !== undefined) entry.name = name;
    if (objectNum !== undefined) entry.objectNum = objectNum;
    else entry.inline = true;
    if (meta.acroForm) entry.acroForm = true;
    if (meta.annotation) entry.annotation = true;
    const badField = (key: string, what: string): void => {
      warnings.push(
        `${where} XObject${label} /${key} ${what}，该字段缺省不猜`);
    };
    const subtype = nameOf(dict.entries.get("Subtype"));
    if (subtype !== undefined) {
      entry.subtype = subtype;
      if (subtype !== "PS") {
        warnings.push(
          `${where} XObject${label} /Subtype /${subtype} 未识别，原样列不执行`);
      }
    } else if (dict.entries.has("Subtype")) {
      badField("Subtype", "不是名字");
    }
    const type = nameOf(dict.entries.get("Type"));
    if (type !== undefined) {
      entry.type = type;
      if (type !== "XObject") {
        warnings.push(
          `${where} XObject${label} /Type /${type} 不是 XObject，原样列`);
      }
    } else if (dict.entries.has("Type")) {
      badField("Type", "不是名字");
    }
    if (dict.entries.has("Level1")) {
      const v = deref(dict.entries.get("Level1"));
      if (v?.kind === "word" && (v.value === "true" || v.value === "false")) {
        entry.level1 = v.value === "true";
      } else badField("Level1", "不是布尔");
    }
    const streamLen = objectNum !== undefined
      ? objects.get(objectNum)?.stream?.length : undefined;
    if (streamLen !== undefined) {
      entry.streamBytes = streamLen;
      otherStreamNums.add(objectNum as number);
    }
    if (dict.entries.has("Filter")) {
      const filters = filterNames(dict.entries.get("Filter"));
      if (filters !== undefined) entry.filters = filters;
      else badField("Filter", "过滤器认不出");
    }
    if (dict.entries.has("DecodeParms")) entry.decodeParms = true;
    if (dict.entries.has("F")) entry.externalFile = true;
    if (dict.entries.has("FFilter")) {
      const filters = filterNames(dict.entries.get("FFilter"));
      if (filters !== undefined) entry.externalFilters = filters;
      else badField("FFilter", "过滤器认不出");
    }
    const bbox = numArray(dict.entries.get("BBox"));
    if (bbox !== undefined && bbox.length === 4) entry.bbox = bbox;
    else if (dict.entries.has("BBox")) badField("BBox", "不是 4 个数值");
    const matrix = numArray(dict.entries.get("Matrix"));
    if (matrix !== undefined && matrix.length === 6) entry.matrix = matrix;
    else if (dict.entries.has("Matrix")) badField("Matrix", "不是 6 个数值");
    const resources = deref(dict.entries.get("Resources"));
    if (resources?.kind === "dict") {
      const categories = [...resources.entries.keys()].slice(0, 100);
      if (categories.length > 0) entry.resourceCategories = categories;
      const counts: Record<string, number> = {};
      for (const [cat, catRaw] of resources.entries) {
        const catDict = deref(catRaw);
        if (catDict?.kind === "dict") counts[cat] = catDict.entries.size;
      }
      if (Object.keys(counts).length > 0) entry.resourceCounts = counts;
    } else if (dict.entries.has("Resources")) {
      badField("Resources", "不是字典");
    }
    const oc = deref(dict.entries.get("OC"));
    if (oc?.kind === "dict") {
      const layerName = deref(oc.entries.get("Name"));
      if (layerName?.kind === "string" && layerName.value) {
        entry.layer = layerName.value.slice(0, 2000);
      }
    } else if (dict.entries.has("OC") && oc !== undefined) {
      badField("OC", "不是字典");
    }
    for (const [key, field] of [
      ["StructParents", "structParents"],
      ["StructParent", "structParent"],
    ] as const) {
      if (!dict.entries.has(key)) continue;
      const n = numOf(dict.entries.get(key));
      if (n !== undefined && Number.isInteger(n) && n >= 0) entry[field] = n;
      else badField(key, "不是非负整数");
    }
    const modified = deref(dict.entries.get("LastModified"));
    if (modified?.kind === "string") {
      entry.lastModified = normalizePdfDate(modified.value);
    } else if (dict.entries.has("LastModified")) {
      badField("LastModified", "不是字符串");
    }
    if (dict.entries.has("Metadata")) entry.metadata = true;
    const pieceInfo = deref(dict.entries.get("PieceInfo"));
    if (pieceInfo?.kind === "dict") {
      const apps = [...pieceInfo.entries.keys()].slice(0, 100);
      if (apps.length > 0) entry.pieceInfoApps = apps;
    } else if (dict.entries.has("PieceInfo")) {
      badField("PieceInfo", "不是字典");
    }
    if (dict.entries.has("AF")) {
      const af = deref(dict.entries.get("AF"));
      if (af?.kind === "array") entry.associatedFiles = af.items.length;
      else if (af?.kind === "dict") entry.associatedFiles = 1;
      else badField("AF", "不是数组或字典");
    }
    const custom = [...dict.entries.keys()]
      .filter((key) => !PDF_OTHER_XOBJECT_KEYS.has(key))
      .slice(0, 100);
    if (custom.length > 0) entry.customKeys = custom;
    const seen = new Set<number>();
    for (const key of [...custom, "Metadata", "PieceInfo", "AF"]) {
      collectPrivateStreams(
        objects, dict.entries.get(key), 0, seen, otherStreamNums);
    }
    entries.push(entry);
  };

  const walkResources = (
    resources: PdfValue | undefined,
    meta: Meta,
    depth: number,
    visited: Set<number>,
    annotationSeen?: Set<string>,
  ): void => {
    const res = deref(resources);
    if (res?.kind !== "dict") return;
    const nested: {
      dict: Extract<PdfValue, { kind: "dict" }>;
      objectNum?: number; label: string;
    }[] = [];
    const xobjects = deref(res.entries.get("XObject"));
    if (xobjects?.kind === "dict") {
      for (const [name, value] of xobjects.entries) {
        const dict = deref(value);
        if (dict?.kind !== "dict") continue;
        const subtype = nameOf(dict.entries.get("Subtype"));
        if (subtype !== "Form" && subtype !== "Image") {
          if (meta.annotation && annotationSeen) {
            const key = value.kind === "ref"
              ? `${name}#${value.num}` : `${name}#`;
            if (annotationSeen.has(key)) {
              // 同名同对象已列，仍需防重复展开嵌套。
            } else {
              annotationSeen.add(key);
              addEntry(value, dict, meta, name);
            }
          } else {
            addEntry(value, dict, meta, name);
          }
        }
        if (dict.entries.has("Resources")) {
          nested.push({
            dict,
            ...(value.kind === "ref" ? { objectNum: value.num } : {}),
            label: `XObject /${name}`,
          });
        }
      }
    }
    const patterns = deref(res.entries.get("Pattern"));
    if (patterns?.kind === "dict") {
      for (const [name, value] of patterns.entries) {
        const dict = deref(value);
        if (dict?.kind === "dict" && dict.entries.has("Resources")) {
          nested.push({
            dict,
            ...(value.kind === "ref" ? { objectNum: value.num } : {}),
            label: `图案 /${name}`,
          });
        }
      }
    }
    for (const { dict, objectNum, label } of nested) {
      if (objectNum !== undefined) {
        if (visited.has(objectNum)) continue;
        visited.add(objectNum);
      }
      if (depth >= PDF_FORM_XOBJECT_MAX_DEPTH) {
        warnings.push(
          `${whereOf(meta)} ${label} 嵌套超过 ${PDF_FORM_XOBJECT_MAX_DEPTH} 层，更深其余 XObject 未读`);
        continue;
      }
      walkResources(dict.entries.get("Resources"), meta, depth + 1,
        visited, annotationSeen);
    }
  };

  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  const walkAppearance = (
    value: PdfValue, depth: number,
    ctx: { page?: number; seen: Set<string> },
  ): void => {
    if (depth > 32) return;
    const dict = deref(value);
    if (dict?.kind !== "dict") return;
    const objectNum = value.kind === "ref" ? value.num : undefined;
    const hasStream = objectNum !== undefined
      && objects.get(objectNum)?.stream != null;
    const looksLikeStream = hasStream
      || nameOf(dict.entries.get("Subtype")) === "Form"
      || dict.entries.has("BBox")
      || dict.entries.has("Resources");
    if (!looksLikeStream) {
      for (const sub of dict.entries.values()) {
        walkAppearance(sub, depth + 1, ctx);
      }
      return;
    }
    if (dict.entries.has("Resources")) {
      walkResources(dict.entries.get("Resources"),
        { ...(ctx.page !== undefined ? { page: ctx.page } : {}),
          annotation: true },
        0, new Set(), ctx.seen);
    }
  };
  const scanAnnotationDict = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    ctx: { page?: number; seen: Set<string> },
  ): void => {
    const ap = deref(dict.entries.get("AP"));
    if (ap?.kind !== "dict") return;
    for (const kind of ["N", "R", "D"]) {
      const value = ap.entries.get(kind);
      if (value !== undefined) walkAppearance(value, 0, ctx);
    }
  };

  for (const [idx, pageNum] of pageNums.entries()) {
    const ownObj = objects.get(pageNum);
    const own = ownObj ? parsePdfValue(ownObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    for (const dict of [own, ...ancestors]) {
      if (dict?.kind === "dict" && dict.entries.has("Resources")) {
        walkResources(dict.entries.get("Resources"),
          { page: idx + 1 }, 0, new Set());
        break;
      }
    }
    if (own?.kind === "dict") {
      const annotsRaw = own.entries.get("Annots");
      if (annotsRaw?.kind === "ref") {
        mountedAnnotsArrayNums.add(annotsRaw.num);
      }
      const annots = deref(annotsRaw);
      if (annots?.kind === "array") {
        const ctx = { page: idx + 1, seen: new Set<string>() };
        let scanned = 0;
        for (const item of annots.items) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          if (scanned >= PDF_OTHER_XOBJECT_MAX_ENTRIES) break;
          scanned++;
          const dict = deref(item);
          if (dict?.kind === "dict") scanAnnotationDict(dict, ctx);
        }
      }
    }
  }
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_OTHER_XOBJECT_MAX_ENTRIES);
    const ctx = { seen: new Set<string>() };
    for (const dict of orphan.dicts) scanAnnotationDict(dict, ctx);
  }
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const catalog = parsePdfValue(obj.dict);
    if (catalog?.kind !== "dict") continue;
    const acroForm = deref(catalog.entries.get("AcroForm"));
    if (acroForm?.kind === "dict" && acroForm.entries.has("DR")) {
      walkResources(acroForm.entries.get("DR"),
        { acroForm: true }, 0, new Set());
    }
    break;
  }
  const listedNums = new Set(entries
    .map((e) => e.objectNum)
    .filter((v): v is number => v !== undefined));
  let orphans = 0;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (listedNums.has(obj.num)) continue;
    const parsed = parsePdfValue(obj.dict);
    if (parsed?.kind !== "dict") continue;
    const subtype = nameOf(parsed.entries.get("Subtype"));
    if (subtype === "Form" || subtype === "Image") continue;
    const type = nameOf(parsed.entries.get("Type"));
    if (type !== "XObject" && subtype !== "PS") continue;
    orphans++;
    addEntry({ kind: "ref", num: obj.num }, parsed, {});
  }
  if (orphans > 0) {
    warnings.push(pageNums.length === 0
      ? `无可用页树，${orphans} 个其余 XObject 页属不明已列在清单中`
      : `${orphans} 个其余 XObject 未被页面/批注外观资源引用，已列在清单末尾页属不明`);
  }
  return { otherXObjects: entries, otherStreamNums, warnings };
}

export const PDF_OUTLINE_MAX_ENTRIES = 1000;
const PDF_OUTLINE_MAX_DEPTH = 32;
const PDF_OUTLINE_MAX_TITLE = 500;

/** 大纲条目标题：字面量/十六进制（UTF-16BE）直写或间接引用
 *  字符串对象都认；认不出返回 undefined 不猜。 */
function outlineTitle(objects: Map<number, PdfObject>, dict: string): string | undefined {
  const lit = /\/Title\s*\(((?:\\.|[^\\()])*)\)/.exec(dict);
  if (lit) return decodeLiteral(lit[1] as string).trim() || undefined;
  const hex = /\/Title\s*<([0-9a-fA-F\s]+)>/.exec(dict);
  if (hex) return decodeHex(hex[1] as string).trim() || undefined;
  const ref = dictRefs(dict, "Title")[0];
  const target = ref !== undefined ? objects.get(ref) : undefined;
  if (target) {
    const inner = /^\s*\(((?:\\.|[^\\()])*)\)/.exec(target.dict)
      ?? /\(((?:\\.|[^\\()])*)\)/.exec(target.dict);
    if (inner) return decodeLiteral(inner[1] as string).trim() || undefined;
    const innerHex = /<([0-9a-fA-F\s]+)>/.exec(target.dict);
    if (innerHex) return decodeHex(innerHex[1] as string).trim() || undefined;
  }
  return undefined;
}

export const PDF_NAMED_DEST_MAX = 10_000;
const PDF_DEST_MAX_DEPTH = 32;

/** PDF 对象语法值（第 215 批：只为命名目标/大纲目标解析，
 *  有界递归解析 dict/array/name/string/hex/ref/number/word）。 */
type PdfValue =
  | { kind: "dict"; entries: Map<string, PdfValue> }
  | { kind: "array"; items: PdfValue[] }
  | { kind: "name"; value: string }
  | { kind: "string"; value: string }
  | { kind: "ref"; num: number }
  | { kind: "number"; value: number }
  | { kind: "word"; value: string };

/** PDF 名字 #xx 转义解码（字节按 latin1 保留，与字符串键同口径比对）。 */
function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) =>
    String.fromCharCode(parseInt(h, 16)));
}

/** 有界解析一段 PDF 对象语法（dict 本体或裸值），认不出返回 undefined。 */
function parsePdfValue(text: string): PdfValue | undefined {
  let i = 0;
  const n = text.length;
  const skipWs = (): void => {
    while (i < n) {
      const c = text[i] as string;
      if (c === "%") { while (i < n && text[i] !== "\n" && text[i] !== "\r") i++; }
      else if (" \t\r\n\f\0".includes(c)) i++;
      else break;
    }
  };
  const parse = (depth: number): PdfValue | undefined => {
    if (depth > PDF_DEST_MAX_DEPTH) return undefined;
    skipWs();
    if (i >= n) return undefined;
    if (text.startsWith("<<", i)) {
      i += 2;
      const entries = new Map<string, PdfValue>();
      for (;;) {
        skipWs();
        if (text.startsWith(">>", i)) { i += 2; return { kind: "dict", entries }; }
        if (i >= n) return undefined;
        const key = parse(depth + 1);
        if (!key || key.kind !== "name") return undefined;
        const val = parse(depth + 1);
        if (!val) return undefined;
        if (!entries.has(key.value)) entries.set(key.value, val);
      }
    }
    const c = text[i] as string;
    if (c === "[") {
      i++;
      const items: PdfValue[] = [];
      for (;;) {
        skipWs();
        if (text[i] === "]") { i++; return { kind: "array", items }; }
        if (i >= n || items.length > PDF_NAMED_DEST_MAX * 2) return undefined;
        const item = parse(depth + 1);
        if (!item) return undefined;
        items.push(item);
      }
    }
    if (c === "(") {
      let raw = "";
      let nest = 1;
      i++;
      while (i < n && nest > 0) {
        const ch = text[i] as string;
        if (ch === "\\") { raw += ch + (text[i + 1] ?? ""); i += 2; continue; }
        if (ch === "(") nest++;
        else if (ch === ")") { nest--; if (nest === 0) { i++; break; } }
        raw += ch;
        i++;
      }
      if (nest !== 0) return undefined;
      return { kind: "string", value: decodeLiteral(raw) };
    }
    if (c === "<") {
      const end = text.indexOf(">", i);
      if (end < 0) return undefined;
      const raw = text.slice(i + 1, end);
      i = end + 1;
      return { kind: "string", value: decodeHex(raw) };
    }
    if (c === "/") {
      const m = /^\/([^\s<>\[\]{}\/%()]*)/.exec(text.slice(i));
      if (!m) return undefined;
      i += (m[0] as string).length;
      return { kind: "name", value: decodePdfName(m[1] as string) };
    }
    const rest = text.slice(i);
    const ref = /^(\d+)\s+\d+\s+R(?![a-zA-Z])/.exec(rest);
    if (ref) { i += (ref[0] as string).length; return { kind: "ref", num: Number(ref[1]) }; }
    const num = /^[+-]?(?:\d+\.?\d*|\.\d+)/.exec(rest);
    if (num) { i += (num[0] as string).length; return { kind: "number", value: Number(num[0]) }; }
    const word = /^[^\s<>\[\]{}\/%()]+/.exec(rest);
    if (!word) return undefined;
    i += (word[0] as string).length;
    return { kind: "word", value: word[0] as string };
  };
  return parse(0);
}

/** 间接引用解一层到值（对象本体再解析），缺失/成环返回 undefined。 */
function derefPdfValue(
  objects: Map<number, PdfObject>,
  value: PdfValue | undefined,
  seen: Set<number>,
): PdfValue | undefined {
  let cur = value;
  while (cur?.kind === "ref") {
    if (seen.has(cur.num)) return undefined;
    seen.add(cur.num);
    const obj = objects.get(cur.num);
    if (!obj) return undefined;
    cur = parsePdfValue(obj.dict);
  }
  return cur;
}

/**
 * 第 215 批：命名目标表。Catalog→/Names→/Dests 名字树
 * （/Names 键值对数组 + /Kids 子节点递归）与旧式
 * Catalog→/Dests 字典都认，名字树优先、同名先到者胜；
 * 条目上限/深度/成环/引用缺失明示截断，不猜。值保持未
 * 解析形态（数组/字典/引用），用时再换算目标页。
 */
function collectNamedDestinations(
  objects: Map<number, PdfObject>,
  catalog: PdfValue | undefined,
): {
  dests: Map<string, PdfValue>;
  sources: Map<string, PdfNamedDestination["source"]>;
  warnings: string[];
} {
  const dests = new Map<string, PdfValue>();
  const sources = new Map<string, PdfNamedDestination["source"]>();
  const warnings: string[] = [];
  if (catalog?.kind !== "dict") return { dests, sources, warnings };
  let truncated = false;
  const add = (
    key: string,
    value: PdfValue,
    source: PdfNamedDestination["source"],
  ): void => {
    if (dests.size >= PDF_NAMED_DEST_MAX) {
      if (!truncated) { warnings.push(`命名目标超过 ${PDF_NAMED_DEST_MAX}，其余未读`); truncated = true; }
      return;
    }
    if (!dests.has(key)) { dests.set(key, value); sources.set(key, source); }
  };
  const namesDict = derefPdfValue(objects, catalog.entries.get("Names"), new Set());
  const treeRoot = namesDict?.kind === "dict" ? namesDict.entries.get("Dests") : undefined;
  const visited = new Set<number>();
  const walkTree = (node: PdfValue | undefined, depth: number): void => {
    if (node === undefined) return;
    if (depth > PDF_DEST_MAX_DEPTH) { warnings.push("命名目标名字树深度超过 32，更深节点未读"); return; }
    if (node.kind === "ref") {
      if (visited.has(node.num)) { warnings.push(`命名目标名字树节点 ${node.num} 重复出现（成环或共享），只读一次`); return; }
      visited.add(node.num);
      if (!objects.has(node.num)) { warnings.push(`命名目标名字树节点对象 ${node.num} 不存在，该节点跳过`); return; }
    }
    const dict = derefPdfValue(objects, node, new Set());
    if (dict?.kind !== "dict") return;
    const pairs = derefPdfValue(objects, dict.entries.get("Names"), new Set());
    if (pairs?.kind === "array") {
      for (let k = 0; k + 1 < pairs.items.length; k += 2) {
        const key = pairs.items[k];
        const val = pairs.items[k + 1];
        if (key?.kind === "string" && val) add(key.value, val, "name-tree");
      }
    }
    const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
    if (kids?.kind === "array") for (const kid of kids.items) walkTree(kid, depth + 1);
  };
  walkTree(treeRoot, 0);
  const legacy = derefPdfValue(objects, catalog.entries.get("Dests"), new Set());
  if (legacy?.kind === "dict") {
    for (const [key, val] of legacy.entries) add(key, val, "legacy-dests");
  }
  return { dests, sources, warnings };
}

/**
 * 目标值换算目标页（1 起）：数组首元素页引用按页树顺序、
 * 整数按 0 起页号；字典认 /D；名字/字符串查命名目标表；
 * 间接引用逐层解。成环/越界/不在页树返回 undefined 不猜。
 */
function resolveDestPage(
  objects: Map<number, PdfObject>,
  value: PdfValue | undefined,
  named: Map<string, PdfValue>,
  pageIndex: Map<number, number>,
  pageCount: number,
  seen: Set<string>,
  depth: number,
): number | undefined {
  if (value === undefined || depth > PDF_DEST_MAX_DEPTH) return undefined;
  if (value.kind === "ref") {
    const key = `ref:${value.num}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const obj = objects.get(value.num);
    return obj
      ? resolveDestPage(objects, parsePdfValue(obj.dict), named, pageIndex, pageCount, seen, depth + 1)
      : undefined;
  }
  if (value.kind === "name" || value.kind === "string") {
    const key = `name:${value.value}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    return resolveDestPage(objects, named.get(value.value), named, pageIndex, pageCount, seen, depth + 1);
  }
  if (value.kind === "dict") {
    return resolveDestPage(objects, value.entries.get("D"), named, pageIndex, pageCount, seen, depth + 1);
  }
  if (value.kind === "array") {
    const first = value.items[0];
    if (first?.kind === "ref") return pageIndex.get(first.num);
    if (first?.kind === "number" && Number.isInteger(first.value)
      && first.value >= 0 && first.value < pageCount) return first.value + 1;
  }
  return undefined;
}

/**
 * 第 259 批（第 260 批与命名目标清单共用）：目标细节。
 * 名字/字符串目标保留原名并查
 * 命名目标表，字典认 /D，间接引用逐层解；显式数组第二项
 * 为视图名，其余为视图参数。已知视图按规范校验参数个数
 * 与数/null 形态，形状不合明示警告且参数不列；未知视图
 * 原样列。只列不应用，解析不到不猜。
 */
function destinationDetails(
  objects: Map<number, PdfObject>,
  value: PdfValue | undefined,
  named: Map<string, PdfValue>,
  warnings: string[],
  label: string,
): Pick<PdfOutlineEntry, "destName" | "destView" | "destParameters"> {
  const details: Pick<PdfOutlineEntry,
    "destName" | "destView" | "destParameters"> = {};
  const seen = new Set<string>();
  let cur = value;
  for (let depth = 0; cur !== undefined && depth <= PDF_DEST_MAX_DEPTH; depth++) {
    if (cur.kind === "ref") {
      const key = `ref:${cur.num}`;
      if (seen.has(key)) return details;
      seen.add(key);
      const obj = objects.get(cur.num);
      if (!obj) return details;
      cur = parsePdfValue(obj.dict);
      continue;
    }
    if (cur.kind === "name" || cur.kind === "string") {
      if (details.destName === undefined) details.destName = cur.value;
      const key = `name:${cur.value}`;
      if (seen.has(key)) return details;
      seen.add(key);
      cur = named.get(cur.value);
      continue;
    }
    if (cur.kind === "dict") {
      cur = cur.entries.get("D");
      continue;
    }
    if (cur.kind !== "array") return details;
    const view = derefPdfValue(objects, cur.items[1], new Set());
    if (view?.kind !== "name" || !view.value) {
      if (cur.items.length > 1) {
        warnings.push(
          `${label} 目标视图不是名字，视图与参数未读不猜`);
      }
      return details;
    }
    details.destView = view.value;
    const arity: Record<string, number> = {
      XYZ: 3, Fit: 0, FitH: 1, FitV: 1,
      FitR: 4, FitB: 0, FitBH: 1, FitBV: 1,
    };
    const expected = arity[view.value];
    if (expected === undefined) {
      warnings.push(
        `${label} 目标视图 /${view.value} 未识别，原样列且参数未读不猜`);
      return details;
    }
    const rawParams = cur.items.slice(2);
    const params: Array<number | null> = [];
    let paramsOk = rawParams.length === expected;
    if (paramsOk) {
      for (const raw of rawParams) {
        const param = derefPdfValue(objects, raw, new Set());
        if (param?.kind === "number" && Number.isFinite(param.value)) {
          params.push(param.value);
        } else if (param?.kind === "word" && param.value === "null"
          && view.value !== "FitR") {
          params.push(null);
        } else {
          paramsOk = false;
          break;
        }
      }
    }
    if (!paramsOk) {
      warnings.push(
        `${label} 目标 /${view.value} 参数不是 ${expected} 个合规数/null，参数未读不猜`);
      return details;
    }
    details.destParameters = params;
    return details;
  }
  return details;
}

/**
 * 第 214 批：书签大纲（Catalog→/Outlines→/First，条目沿
 * /Next 串同级、/First 进子级）。标题/层级/折叠（/Count<0）
 * 明示；目标页认 /Dest 或 /A GoTo 的 /D（数组首元素页
 * 引用/0 起页号、字典 /D、间接引用，第 215 批起名字/
 * 字符串目标查命名目标表）并按页树顺序换算（1 起），
 * 解析不到/不在页树时 page 缺省不猜。成环/超深/超条目
 * 上限/引用缺失明示截断；无 Catalog 或无 /Outlines 返回
 * 空（不冒充无大纲以外的结论），命名目标数照常计数。
 * 第 259 批：条目另带对象号、/Count、/C 颜色、/F 样式、
 * /SE 结构元素、/A 动作类型与目标名/视图/参数；GoTo
 * 以外动作不换算本地目标页，形状不合明示警告不猜。
 * 第 286 批：大纲根 /Outlines 清单（对象号/内嵌/Type/
 * First/Last/Count 声明与实际条目对照、未识别键只列名）；
 * 内嵌根字典此前整批漏读，现与引用同口径。
 */
function extractOutline(
  objects: Map<number, PdfObject>,
  pageNums: number[],
): {
  outline: PdfOutlineEntry[];
  outlineRoot?: PdfOutlineRoot;
  namedDestinations: number;
  namedDestinationEntries: PdfNamedDestination[];
  named: Map<string, PdfValue>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const outline: PdfOutlineEntry[] = [];
  let outlinesValue: PdfValue | undefined;
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      catalog = parsePdfValue(obj.dict);
      if (catalog?.kind === "dict" && catalog.entries.has("Outlines")) {
        outlinesValue = catalog.entries.get("Outlines");
        break;
      }
    }
  }
  const named = collectNamedDestinations(objects, catalog);
  warnings.push(...named.warnings);
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  // 第 260 批：命名目标逐条清单（无大纲也照列，只列不应用）。
  const namedDestinationEntries: PdfNamedDestination[] = [];
  for (const [name, value] of named.dests) {
    let shownName = name;
    if (shownName.length > 500) {
      shownName = shownName.slice(0, 500);
      warnings.push("命名目标名超过 500 字已截断展示");
    }
    const entry: PdfNamedDestination = {
      name: shownName,
      source: named.sources.get(name) ?? "name-tree",
    };
    if (value.kind === "ref") entry.objectNum = value.num;
    const page = resolveDestPage(
      objects, value, named.dests, pageIndex, pageNums.length, new Set(), 0);
    if (page !== undefined) entry.page = page;
    const details = destinationDetails(
      objects, value, named.dests, warnings, `命名目标 ${shownName}`);
    if (details.destName !== undefined) entry.aliasOf = details.destName;
    if (details.destView !== undefined) entry.view = details.destView;
    if (details.destParameters !== undefined) {
      entry.parameters = details.destParameters;
    }
    if (page === undefined) {
      warnings.push(
        `命名目标 ${shownName} 目标页解析不到（形状不合/引用缺失/不在页树/成环），页号未读不猜`);
    }
    namedDestinationEntries.push(entry);
  }
  if (outlinesValue === undefined) {
    return {
      outline, namedDestinations: named.dests.size,
      namedDestinationEntries, named: named.dests, warnings,
    };
  }
  // 第 286 批：大纲根 /Outlines 清单（只列不应用；内嵌
  // 根字典此前整批漏读，现与引用同口径）。
  const outlineRoot: PdfOutlineRoot = { entryCount: 0, topLevelCount: 0 };
  let rootDict: Extract<PdfValue, { kind: "dict" }> | undefined;
  if (outlinesValue.kind === "ref") {
    outlineRoot.objectNum = outlinesValue.num;
    const root = objects.get(outlinesValue.num);
    if (!root) {
      warnings.push(`大纲根对象 ${outlinesValue.num} 不存在，大纲未读`);
      return {
        outline, outlineRoot, namedDestinations: named.dests.size,
        namedDestinationEntries, named: named.dests, warnings,
      };
    }
    const parsed = parsePdfValue(root.dict);
    if (parsed?.kind === "dict") rootDict = parsed;
    else warnings.push(
      `大纲根对象 ${outlinesValue.num} 不是字典，大纲未读不猜`);
  } else if (outlinesValue.kind === "dict") {
    outlineRoot.inline = true;
    rootDict = outlinesValue;
  } else {
    warnings.push("Catalog /Outlines 不是引用或内嵌字典，大纲未读不猜");
  }
  let firstRef: number | undefined;
  if (rootDict) {
    const type = derefPdfValue(objects,
      rootDict.entries.get("Type"), new Set());
    if (type?.kind === "name" && type.value) {
      outlineRoot.type = type.value;
      if (type.value !== "Outlines") {
        warnings.push(
          `大纲根 /Type 是 ${type.value} 不是 Outlines，原样列不改写`);
      }
    } else if (rootDict.entries.has("Type")) {
      warnings.push("大纲根 /Type 不是名字，未列不猜");
    }
    for (const key of ["First", "Last"] as const) {
      const v = rootDict.entries.get(key);
      if (v === undefined) continue;
      if (v.kind === "ref") {
        if (key === "First") {
          outlineRoot.firstObjectNum = v.num;
          firstRef = v.num;
        } else outlineRoot.lastObjectNum = v.num;
      } else {
        warnings.push(`大纲根 /${key} 不是引用，未列不猜`);
      }
    }
    if (rootDict.entries.has("Count")) {
      const count = derefPdfValue(objects,
        rootDict.entries.get("Count"), new Set());
      if (count?.kind === "number" && Number.isInteger(count.value)) {
        outlineRoot.declaredCount = count.value;
      } else {
        warnings.push("大纲根 /Count 不是整数，声明计数未读不猜");
      }
    }
    const custom = [...rootDict.entries.keys()].filter(
      (k) => !["Type", "First", "Last", "Count"].includes(k));
    if (custom.length) {
      outlineRoot.customKeys = custom.slice(0, 100);
      if (custom.length > 100) {
        warnings.push("大纲根未识别键超过 100 个，其余未列");
      }
    }
  }
  const visited = new Set<number>();
  let truncated = false;
  const walkSiblings = (first: number | undefined, depth: number): void => {
    let num = first;
    while (num !== undefined) {
      if (outline.length >= PDF_OUTLINE_MAX_ENTRIES) {
        if (!truncated) { warnings.push(`大纲条目超过 ${PDF_OUTLINE_MAX_ENTRIES}，其余未列`); truncated = true; }
        return;
      }
      if (visited.has(num)) { warnings.push(`大纲条目 ${num} 重复出现（成环或共享），只列一次`); return; }
      visited.add(num);
      const obj = objects.get(num);
      if (!obj) { warnings.push(`大纲条目对象 ${num} 不存在，该条跳过`); return; }
      let title = outlineTitle(objects, obj.dict) ?? "";
      if (!title) warnings.push(`大纲条目 ${num} 无可读标题，标题留空`);
      if (title.length > PDF_OUTLINE_MAX_TITLE) {
        title = title.slice(0, PDF_OUTLINE_MAX_TITLE);
        warnings.push(`大纲条目标题超过 ${PDF_OUTLINE_MAX_TITLE} 字已截断`);
      }
      const entry: PdfOutlineEntry = { title, depth, objectNum: num };
      const entryDict = parsePdfValue(obj.dict);
      let destValue: PdfValue | undefined;
      if (entryDict?.kind === "dict") {
        // 第 259 批：条目细节（只列不应用不渲染）。
        if (entryDict.entries.has("Count")) {
          const count = derefPdfValue(
            objects, entryDict.entries.get("Count"), new Set());
          if (count?.kind === "number" && Number.isInteger(count.value)) {
            entry.count = count.value;
            if (count.value < 0) entry.collapsed = true;
          } else {
            warnings.push(
              `大纲条目 ${num} /Count 不是整数，计数与折叠状态未读不猜`);
          }
        }
        if (entryDict.entries.has("C")) {
          const color = derefPdfValue(
            objects, entryDict.entries.get("C"), new Set());
          const nums = color?.kind === "array"
            ? color.items.map((item) => {
                const n = derefPdfValue(objects, item, new Set());
                return n?.kind === "number" ? n.value : Number.NaN;
              })
            : undefined;
          if (nums?.length === 3
            && nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
            entry.color = nums as [number, number, number];
          } else {
            warnings.push(
              `大纲条目 ${num} /C 不是三个 0..1 数，颜色未读不猜`);
          }
        }
        if (entryDict.entries.has("F")) {
          const style = derefPdfValue(
            objects, entryDict.entries.get("F"), new Set());
          if (style?.kind === "number" && Number.isInteger(style.value)
            && style.value >= 0) {
            entry.style = [
              ...((style.value & 1) !== 0 ? ["italic"] : []),
              ...((style.value & 2) !== 0 ? ["bold"] : []),
            ];
            const unknownBits = style.value & ~3;
            if (unknownBits !== 0) entry.styleUnknownBits = unknownBits;
          } else {
            warnings.push(
              `大纲条目 ${num} /F 不是非负整数，样式未读不猜`);
          }
        }
        const se = entryDict.entries.get("SE");
        if (se?.kind === "ref") {
          entry.structureElement = se.num;
          if (!objects.has(se.num)) {
            warnings.push(
              `大纲条目 ${num} /SE 结构元素对象 ${se.num} 不存在，只列对象号`);
          }
        } else if (se !== undefined) {
          warnings.push(
            `大纲条目 ${num} /SE 不是引用，关联结构元素未读不猜`);
        }
        destValue = entryDict.entries.get("Dest");
        const actionRaw = entryDict.entries.get("A");
        if (actionRaw !== undefined) {
          const action = derefPdfValue(objects, actionRaw, new Set());
          if (action?.kind !== "dict") {
            warnings.push(
              `大纲条目 ${num} /A 不是字典或引用缺失，动作未读不猜`);
          } else {
            const actionType = derefPdfValue(
              objects, action.entries.get("S"), new Set());
            if (actionType?.kind === "name" && actionType.value) {
              entry.actionType = actionType.value;
            } else if (action.entries.has("S")) {
              warnings.push(
                `大纲条目 ${num} /A /S 不是名字，动作类型未读不猜`);
            }
            if (destValue !== undefined) {
              warnings.push(
                `大纲条目 ${num} 同时有 /Dest 与 /A，目标按 /Dest 列、动作只列类型不执行`);
            } else if (entry.actionType === undefined
              || entry.actionType === "GoTo") {
              destValue = action.entries.get("D");
            }
          }
        }
      }
      const page = resolveDestPage(
        objects, destValue, named.dests, pageIndex, pageNums.length, new Set(), 0);
      if (page !== undefined) entry.page = page;
      Object.assign(entry, destinationDetails(
        objects, destValue, named.dests, warnings, `大纲条目 ${num}`));
      outline.push(entry);
      const child = dictRefs(obj.dict, "First")[0];
      if (child !== undefined) {
        if (depth >= PDF_OUTLINE_MAX_DEPTH) warnings.push(`大纲深度超过 ${PDF_OUTLINE_MAX_DEPTH}，更深条目未列`);
        else walkSiblings(child, depth + 1);
      }
      num = dictRefs(obj.dict, "Next")[0];
    }
  };
  walkSiblings(firstRef, 0);
  outlineRoot.entryCount = outline.length;
  outlineRoot.topLevelCount = outline.filter((e) => e.depth === 0).length;
  if (outline.length) {
    outlineRoot.maxDepth = Math.max(...outline.map((e) => e.depth));
  }
  if (!truncated && outlineRoot.declaredCount !== undefined
    && Math.abs(outlineRoot.declaredCount) > outline.length) {
    warnings.push(
      `大纲根 /Count 声明 ${outlineRoot.declaredCount} 超过实际条目 ${outline.length} 条，原样列不改写`);
  }
  if (outlineRoot.firstObjectNum !== undefined && outline.length
    && outline[0]?.objectNum !== outlineRoot.firstObjectNum) {
    warnings.push(
      `大纲根 /First 对象 ${outlineRoot.firstObjectNum} 与首条实际条目对不上，原样列不改写`);
  }
  const topLevel = outline.filter((e) => e.depth === 0);
  if (outlineRoot.lastObjectNum !== undefined && topLevel.length
    && topLevel[topLevel.length - 1]?.objectNum
      !== outlineRoot.lastObjectNum) {
    warnings.push(
      `大纲根 /Last 对象 ${outlineRoot.lastObjectNum} 与末条顶层条目对不上，原样列不改写`);
  }
  return {
    outline, outlineRoot, namedDestinations: named.dests.size,
    namedDestinationEntries, named: named.dests, warnings,
  };
}

export const PDF_ANNOTATION_MAX_ENTRIES = 1000;
const PDF_ANNOTATION_MAX_TEXT = 2000;
export const PDF_ANNOTATION_MAX_APPEARANCES = 100;
export const PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES = 10_000;
export const PDF_ANNOTATION_MAX_MEDIA_ASSETS = 100;

/**
 * 第 216 批：页批注。按页树顺序读各页 /Annots（数组可为
 * 间接对象，条目可为引用或直写字典）：/Subtype、/T 作者、
 * /Contents 文本、/Rect、/F 隐藏位；Link 另读 /A URI
 * （只列不打开）与 /Dest、/A GoTo /D 目标页（命名目标
 * 同第 215 批口径换算）。无页树时批注页属不明、明示未读
 * 不猜；引用缺失/重复/超上限/文本超长明示截断。
 * 第 230 批：另读 /AS 当前外观状态与 /AP 外观（N 正常/
 * R 悬停/D 按下，值可为外观流或状态子字典逐状态列，
 * 只列不渲染）；外观流号返回供正文抽取排除（外观文字
 * 不是页面正文）。
 * 第 231 批：无页树或批注未挂页（孤儿批注、只在
 * AcroForm /Fields 里的 Widget）时，全对象扫描内嵌
 * /AP 字典收集外观流号同样排除——页属不明仍不列
 * 批注，但外观文字不再混入回退/附后文本。
 * 第 263 批：媒体批注（Sound/Movie/Screen/RichMedia/
 * 3D）细节只列不播放不导出；媒体流（声音/3D 流、海报、
 * 剪辑与资产内嵌文件）不是页面文本，流号返回供正文
 * 抽取排除，未挂页/无页树时全对象扫描同样收集排除。
 * 第 267 批：外观特征 /MK（旋转/边框与背景色/三态
 * 标题/图标适配/三态图标）只列不应用；图标 Form 流
 * 与外观流同集排除正文，未挂页同样全对象扫描收集。
 */
function extractAnnotations(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  named: Map<string, PdfValue>,
): {
  annotations: PdfAnnotation[];
  appearanceStreamNums: Set<number>;
  mediaStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const annotations: PdfAnnotation[] = [];
  const appearanceStreamNums = new Set<number>();
  const mediaStreamNums = new Set<number>();
  // 第 231 批：全对象扫内嵌 /AP（批注对象本体、Annots/
  // Fields 数组里的直写 Widget 字典），收集外观流号供
  // 排除；只认 N/R/D 键与状态子字典，未知键不猜。
  // 返回本次新收集的外观流数。
  let orphanTruncated = false;
  const collectAppearanceRefs = (apValue: PdfValue, depth: number): number => {
    if (depth > 32) return 0;
    const ap = derefPdfValue(objects, apValue, new Set());
    if (ap?.kind !== "dict") return 0;
    let added = 0;
    const addValue = (value: PdfValue, subDepth: number): void => {
      if (subDepth > 32) return;
      if (value.kind === "ref") {
        const target = objects.get(value.num);
        if (!target) return;
        if (target.stream != null) {
          if (appearanceStreamNums.has(value.num)) return;
          if (appearanceStreamNums.size
            >= PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES) {
            if (!orphanTruncated) {
              orphanTruncated = true;
              warnings.push(
                `批注外观流超过 ${PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES} 处，其余未排除`);
            }
            return;
          }
          appearanceStreamNums.add(value.num);
          added++;
          return;
        }
        // 无流的引用目标按状态子字典逐状态收集。
        const sub = derefPdfValue(objects, value, new Set());
        if (sub?.kind === "dict") {
          for (const subValue of sub.entries.values()) {
            addValue(subValue, subDepth + 1);
          }
        }
        return;
      }
      if (value.kind === "dict") {
        const subtype = derefPdfValue(
          objects, value.entries.get("Subtype"), new Set());
        const looksLikeStream = value.entries.has("BBox")
          || (subtype?.kind === "name" && subtype.value === "Form");
        if (!looksLikeStream) {
          for (const subValue of value.entries.values()) {
            addValue(subValue, subDepth + 1);
          }
        }
      }
    };
    for (const key of ["N", "R", "D"]) {
      const value = ap.entries.get(key);
      if (value !== undefined) addValue(value, depth + 1);
    }
    return added;
  };
  // 第 263 批：媒体流收集（声音/3D 流、海报、剪辑与资产
  // 内嵌文件），供正文抽取排除；只认引用到带流的对象，
  // 上限与外观流同口径。返回本次新收集的流数。
  let mediaTruncated = false;
  const addMediaStream = (value: PdfValue | undefined): number => {
    if (value?.kind !== "ref") return 0;
    if (mediaStreamNums.has(value.num)) return 0;
    if (objects.get(value.num)?.stream == null) return 0;
    if (mediaStreamNums.size >= PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES) {
      if (!mediaTruncated) {
        mediaTruncated = true;
        warnings.push(
          `批注媒体流超过 ${PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES} 处，其余未排除`);
      }
      return 0;
    }
    mediaStreamNums.add(value.num);
    return 1;
  };
  // filespec 字典 /EF 内嵌流收集（Movie/Screen 剪辑、
  // RichMedia 资产）；字符串形态无内嵌文件。
  const collectFilespecStreams = (value: PdfValue | undefined): number => {
    const spec = derefPdfValue(objects, value, new Set());
    if (spec?.kind !== "dict") return 0;
    const ef = derefPdfValue(objects, spec.entries.get("EF"), new Set());
    if (ef?.kind !== "dict") return 0;
    let added = 0;
    for (const sub of ef.entries.values()) added += addMediaStream(sub);
    return added;
  };
  const mediaKindOf = (
    dict: { entries: Map<string, PdfValue> },
  ): PdfAnnotationMedia["kind"] | undefined => {
    const st = derefPdfValue(objects, dict.entries.get("Subtype"), new Set());
    if (st?.kind !== "name") return undefined;
    switch (st.value) {
      case "Sound": return "sound";
      case "Movie": return "movie";
      case "Screen": return "screen";
      case "RichMedia": return "richMedia";
      case "3D": return "threeD";
      default: return undefined;
    }
  };
  const collectMediaStreams = (
    dict: { entries: Map<string, PdfValue> },
  ): number => {
    const kind = mediaKindOf(dict);
    if (kind === undefined) return 0;
    let added = 0;
    if (kind === "sound") {
      added += addMediaStream(dict.entries.get("Sound"));
    } else if (kind === "threeD") {
      added += addMediaStream(dict.entries.get("3DD"));
    } else if (kind === "movie") {
      const movie = derefPdfValue(objects, dict.entries.get("Movie"), new Set());
      if (movie?.kind === "dict") {
        added += addMediaStream(movie.entries.get("Poster"));
        added += collectFilespecStreams(movie.entries.get("F"));
      }
    } else if (kind === "screen") {
      const action = derefPdfValue(objects, dict.entries.get("A"), new Set());
      const rendition = action?.kind === "dict"
        ? derefPdfValue(objects, action.entries.get("R"), new Set())
        : undefined;
      const clip = rendition?.kind === "dict"
        ? derefPdfValue(objects, rendition.entries.get("MH"), new Set())
        : undefined;
      if (clip?.kind === "dict") {
        added += collectFilespecStreams(clip.entries.get("D"));
      }
    } else {
      const content = derefPdfValue(
        objects, dict.entries.get("RichMediaContent"), new Set());
      if (content?.kind === "dict") {
        // 资产名树只为收集内嵌流，警告由条目解析时统一报，
        // 这里用临时警告表避免未挂页时重复刷屏。
        const sink: string[] = [];
        for (const { value } of collectNameTreePairs(
          objects, content.entries.get("Assets"), "RichMedia 资产", sink)) {
          added += collectFilespecStreams(value);
        }
      }
    }
    return added;
  };
  // 第 267 批：/MK 三态图标（/I、/RI、/IX）Form 流收集，
  // 与外观流同集排除正文（图标文字不是页面正文）；只认
  // 引用到带流的对象，上限同外观流口径。返回新收集数。
  let iconTruncated = false;
  const collectIconRefs = (mkValue: PdfValue | undefined): number => {
    const mk = derefPdfValue(objects, mkValue, new Set());
    if (mk?.kind !== "dict") return 0;
    let added = 0;
    for (const key of ["I", "RI", "IX"]) {
      const value = mk.entries.get(key);
      if (value?.kind !== "ref") continue;
      if (appearanceStreamNums.has(value.num)) continue;
      if (objects.get(value.num)?.stream == null) continue;
      if (appearanceStreamNums.size
        >= PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES) {
        if (!iconTruncated) {
          iconTruncated = true;
          warnings.push(
            `批注图标流超过 ${PDF_ANNOTATION_MAX_ORPHAN_APPEARANCES} 处，其余未排除`);
        }
        continue;
      }
      appearanceStreamNums.add(value.num);
      added++;
    }
    return added;
  };
  // 第 269 批：批注 /AF 关联文件内嵌流收集，供正文排除
  // （关联文件字节不是页面文本）；只认数组/单 filespec，
  // 与媒体流同集同上限。返回本次新收集的流数。
  const collectAssociatedStreams = (
    dict: { entries: Map<string, PdfValue> },
  ): number => {
    const af = derefPdfValue(objects, dict.entries.get("AF"), new Set());
    if (af?.kind === "array") {
      let added = 0;
      for (const item of af.items) added += collectFilespecStreams(item);
      return added;
    }
    if (af?.kind === "dict") {
      return collectFilespecStreams(dict.entries.get("AF"));
    }
    return 0;
  };
  const scanOrphanAppearances = (): { appearance: number; media: number } => {
    let appearance = 0;
    let media = 0;
    const walk = (value: PdfValue | undefined, depth: number): void => {
      if (value === undefined || depth > 32) return;
      if (value.kind === "dict") {
        const ap = value.entries.get("AP");
        if (ap !== undefined) appearance += collectAppearanceRefs(ap, depth + 1);
        appearance += collectIconRefs(value.entries.get("MK"));
        media += collectMediaStreams(value);
        // 第 269 批：未挂页批注 /AF 内嵌流同样排除；只认
        // 带 /Subtype 且非 Image/Form 的字典（批注形态），
        // Catalog/页/图片的 /AF 不在此冒充批注计数。
        const sub = derefPdfValue(
          objects, value.entries.get("Subtype"), new Set());
        if (sub?.kind === "name" && sub.value !== "Image"
          && sub.value !== "Form") {
          media += collectAssociatedStreams(value);
        }
        for (const [key, sub] of value.entries) {
          if (key !== "AP") walk(sub, depth + 1);
        }
      } else if (value.kind === "array") {
        for (const item of value.items) walk(item, depth + 1);
      }
    };
    for (const obj of objects.values()) walk(parsePdfValue(obj.dict), 0);
    return { appearance, media };
  };
  const finish = (): {
    annotations: PdfAnnotation[];
    appearanceStreamNums: Set<number>;
    mediaStreamNums: Set<number>;
    warnings: string[];
  } => {
    const orphan = scanOrphanAppearances();
    if (orphan.appearance > 0) {
      warnings.push(
        `${orphan.appearance} 处未挂页批注外观流已从正文排除（页属不明未列）`);
    }
    if (orphan.media > 0) {
      warnings.push(
        `${orphan.media} 处未挂页批注媒体流已从正文排除（页属不明未列）`);
    }
    return { annotations, appearanceStreamNums, mediaStreamNums, warnings };
  };
  if (pageNums.length === 0) {
    if ([...objects.values()].some((o) => /\/Annots\b/.test(o.dict))) {
      warnings.push("无可用页树，页批注页属不明未读");
    }
    const excluded = scanOrphanAppearances();
    if (excluded.appearance > 0) {
      warnings.push(`无页树批注外观流 ${excluded.appearance} 处已从回退文本排除`);
    }
    if (excluded.media > 0) {
      warnings.push(`无页树批注媒体流 ${excluded.media} 处已从回退文本排除`);
    }
    return { annotations, appearanceStreamNums, mediaStreamNums, warnings };
  }
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  const visited = new Set<number>();
  let truncated = false;
  let textTruncated = false;
  const bounded = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind !== "string") return undefined;
    const text = v.value.trim();
    if (!text) return undefined;
    if (text.length > PDF_ANNOTATION_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`批注文本超过 ${PDF_ANNOTATION_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return text.slice(0, PDF_ANNOTATION_MAX_TEXT);
    }
    return text;
  };
  for (const [pageIdx, pageNum] of pageNums.entries()) {
    const pageObj = objects.get(pageNum);
    const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    if (pageDict?.kind !== "dict") continue;
    const annots = derefPdfValue(objects, pageDict.entries.get("Annots"), new Set());
    if (annots === undefined) continue;
    if (annots.kind !== "array") {
      warnings.push(`第 ${pageIdx + 1} 页 /Annots 不是数组，该页批注未读`);
      continue;
    }
    for (const item of annots.items) {
      if (annotations.length >= PDF_ANNOTATION_MAX_ENTRIES) {
        if (!truncated) {
          warnings.push(`批注超过 ${PDF_ANNOTATION_MAX_ENTRIES} 条，其余未列`);
          truncated = true;
        }
        return finish();
      }
      if (item.kind === "ref") {
        if (visited.has(item.num)) {
          warnings.push(`批注对象 ${item.num} 重复出现（成环或共享），只列一次`);
          continue;
        }
        visited.add(item.num);
        if (!objects.has(item.num)) {
          warnings.push(`批注对象 ${item.num} 不存在，该条跳过`);
          continue;
        }
      }
      const dict = derefPdfValue(objects, item, new Set());
      if (dict?.kind !== "dict") {
        warnings.push(`第 ${pageIdx + 1} 页有批注条目不是字典，该条跳过`);
        continue;
      }
      const subtypeValue = derefPdfValue(objects, dict.entries.get("Subtype"), new Set());
      const entry: PdfAnnotation = {
        page: pageIdx + 1,
        subtype: subtypeValue?.kind === "name" && subtypeValue.value
          ? subtypeValue.value : "Unknown",
      };
      const title = bounded(dict.entries.get("T"));
      if (title) entry.title = title;
      const contents = bounded(dict.entries.get("Contents"));
      if (contents) entry.contents = contents;
      const rect = derefPdfValue(objects, dict.entries.get("Rect"), new Set());
      if (rect?.kind === "array" && rect.items.length === 4
        && rect.items.every((v) => v.kind === "number" && Number.isFinite(v.value))) {
        entry.rect = rect.items.map((v) => (v as { value: number }).value) as
          [number, number, number, number];
      }
      const flags = derefPdfValue(objects, dict.entries.get("F"), new Set());
      if (flags?.kind === "number" && ((flags.value & 2) !== 0 || (flags.value & 32) !== 0)) {
        entry.hidden = true;
      }
      // 第 258 批：批注细节（只列不应用不渲染）。
      const annotName = bounded(dict.entries.get("NM"));
      if (annotName) entry.name = annotName;
      const subject = bounded(dict.entries.get("Subj"));
      if (subject) entry.subject = subject;
      const modifiedRaw = bounded(dict.entries.get("M"));
      if (modifiedRaw) entry.modified = normalizePdfDate(modifiedRaw);
      const createdRaw = bounded(dict.entries.get("CreationDate"));
      if (createdRaw) entry.creationDate = normalizePdfDate(createdRaw);
      const colorOf = (key: string): number[] | undefined => {
        const raw = dict.entries.get(key);
        if (raw === undefined) return undefined;
        const v = derefPdfValue(objects, raw, new Set());
        const nums = v?.kind === "array"
          ? v.items.map((it) => {
              const n = derefPdfValue(objects, it, new Set());
              return n?.kind === "number" ? n.value : Number.NaN;
            })
          : undefined;
        if (!nums || ![0, 1, 3, 4].includes(nums.length)
          || !nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /${key} 不是 0/1/3/4 个 0..1 数，颜色未读不猜`);
          return undefined;
        }
        return nums;
      };
      const color = colorOf("C");
      if (color) entry.color = color;
      const interior = colorOf("IC");
      if (interior) entry.interiorColor = interior;
      const caRaw = dict.entries.get("CA");
      if (caRaw !== undefined) {
        const ca = derefPdfValue(objects, caRaw, new Set());
        if (ca?.kind === "number" && ca.value >= 0 && ca.value <= 1) {
          entry.opacity = ca.value;
        } else {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /CA 不是 0..1 数，不透明度未读不猜`);
        }
      }
      const dashOf = (v: PdfValue | undefined): number[] | undefined => {
        const d = derefPdfValue(objects, v, new Set());
        if (d?.kind !== "array") return undefined;
        const nums = d.items.map((it) => {
          const n = derefPdfValue(objects, it, new Set());
          return n?.kind === "number" ? n.value : Number.NaN;
        });
        return nums.length <= 100
          && nums.every((n) => Number.isFinite(n) && n >= 0)
          ? nums : undefined;
      };
      const borderRaw = dict.entries.get("Border");
      if (borderRaw !== undefined) {
        const b = derefPdfValue(objects, borderRaw, new Set());
        const nums = b?.kind === "array" && b.items.length >= 3
          ? b.items.slice(0, 3).map((it) => {
              const n = derefPdfValue(objects, it, new Set());
              return n?.kind === "number" ? n.value : Number.NaN;
            })
          : undefined;
        if (nums && nums.every((n) => Number.isFinite(n) && n >= 0)) {
          entry.border = {
            cornerRadiusX: nums[0]!, cornerRadiusY: nums[1]!, width: nums[2]!,
          };
          if (b!.kind === "array" && b!.items.length >= 4) {
            const dash = dashOf(b!.items[3]);
            if (dash) entry.border.dash = dash;
            else warnings.push(
              `第 ${pageIdx + 1} 页批注 /Border 虚线数组形状不合，虚线未读不猜`);
          }
        } else {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /Border 不是三个非负数起头，边框未读不猜`);
        }
      }
      const bsRaw = dict.entries.get("BS");
      if (bsRaw !== undefined) {
        const bs = derefPdfValue(objects, bsRaw, new Set());
        if (bs?.kind !== "dict") {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /BS 不是字典，边框样式未读不猜`);
        } else {
          const style: NonNullable<PdfAnnotation["borderStyle"]> = {};
          const w = derefPdfValue(objects, bs.entries.get("W"), new Set());
          if (w?.kind === "number" && Number.isFinite(w.value) && w.value >= 0) {
            style.width = w.value;
          } else if (bs.entries.has("W")) {
            warnings.push(
              `第 ${pageIdx + 1} 页批注 /BS /W 不是非负数，线宽未读不猜`);
          }
          const sName = derefPdfValue(objects, bs.entries.get("S"), new Set());
          if (sName?.kind === "name" && sName.value) style.style = sName.value;
          else if (bs.entries.has("S")) {
            warnings.push(
              `第 ${pageIdx + 1} 页批注 /BS /S 不是名字，样式未读不猜`);
          }
          if (bs.entries.has("D")) {
            const dash = dashOf(bs.entries.get("D"));
            if (dash) style.dash = dash;
            else warnings.push(
              `第 ${pageIdx + 1} 页批注 /BS /D 虚线数组形状不合，虚线未读不猜`);
          }
          if (Object.keys(style).length) entry.borderStyle = style;
        }
      }
      if (dict.entries.has("F")) {
        if (flags?.kind === "number" && Number.isInteger(flags.value)
          && flags.value >= 0) {
          const bits: Array<[number, string]> = [
            [1, "invisible"], [2, "hidden"], [4, "print"],
            [8, "noZoom"], [16, "noRotate"], [32, "noView"],
            [64, "readOnly"], [128, "locked"], [256, "toggleNoView"],
            [512, "lockedContents"],
          ];
          const decoded = bits
            .filter(([bit]) => (flags.value & bit) !== 0)
            .map(([, label]) => label);
          if (decoded.length) entry.flags = decoded;
        } else {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /F 不是非负整数，标志位未读不猜`);
        }
      }
      const numArrayLen = (key: string, per: number): number | undefined => {
        const raw = dict.entries.get(key);
        if (raw === undefined) return undefined;
        const v = derefPdfValue(objects, raw, new Set());
        const ok = v?.kind === "array" && v.items.length % per === 0
          && v.items.every((it) => {
            const n = derefPdfValue(objects, it, new Set());
            return n?.kind === "number" && Number.isFinite(n.value);
          });
        if (!ok) {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /${key} 不是 ${per} 的倍数个数值数组，计数未读不猜`);
          return undefined;
        }
        return (v as { items: PdfValue[] }).items.length / per;
      };
      const quadCount = numArrayLen("QuadPoints", 8);
      if (quadCount !== undefined) entry.quadCount = quadCount;
      const vertexCount = numArrayLen("Vertices", 2);
      if (vertexCount !== undefined) entry.vertexCount = vertexCount;
      const inkRaw = dict.entries.get("InkList");
      if (inkRaw !== undefined) {
        const ink = derefPdfValue(objects, inkRaw, new Set());
        let strokes = 0;
        let points = 0;
        let inkOk = ink?.kind === "array";
        if (inkOk) {
          for (const stroke of (ink as { items: PdfValue[] }).items) {
            const sv = derefPdfValue(objects, stroke, new Set());
            if (sv?.kind !== "array" || sv.items.length % 2 !== 0
              || !sv.items.every((it) => {
                const n = derefPdfValue(objects, it, new Set());
                return n?.kind === "number" && Number.isFinite(n.value);
              })) { inkOk = false; break; }
            strokes++;
            points += sv.items.length / 2;
          }
        }
        if (inkOk) {
          entry.inkStrokes = strokes;
          entry.inkPoints = points;
        } else {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /InkList 不是数值数组的数组，墨迹计数未读不猜`);
        }
      }
      const nameOf = (key: string): string | undefined => {
        const v = derefPdfValue(objects, dict.entries.get(key), new Set());
        return v?.kind === "name" && v.value ? v.value : undefined;
      };
      const highlight = nameOf("H");
      if (highlight) entry.highlightMode = highlight;
      const icon = nameOf("Name");
      if (icon) entry.icon = icon;
      const intent = nameOf("IT");
      if (intent) entry.intent = intent;
      const openRaw = dict.entries.get("Open");
      if (openRaw !== undefined) {
        const open = derefPdfValue(objects, openRaw, new Set());
        if (open?.kind === "word" && (open.value === "true" || open.value === "false")) {
          entry.open = open.value === "true";
        }
        else warnings.push(
          `第 ${pageIdx + 1} 页批注 /Open 不是布尔，展开状态未读不猜`);
      }
      const state = bounded(dict.entries.get("State"));
      if (state) entry.state = state;
      const stateModel = bounded(dict.entries.get("StateModel"));
      if (stateModel) entry.stateModel = stateModel;
      const replyType = nameOf("RT");
      if (replyType) entry.replyType = replyType;
      const irt = dict.entries.get("IRT");
      if (irt?.kind === "ref") entry.inReplyTo = irt.num;
      else if (irt !== undefined) {
        warnings.push(
          `第 ${pageIdx + 1} 页批注 /IRT 不是引用，所回复批注未读不猜`);
      }
      const spRaw = dict.entries.get("StructParent");
      if (spRaw !== undefined) {
        const sp = derefPdfValue(objects, spRaw, new Set());
        if (sp?.kind === "number" && Number.isInteger(sp.value) && sp.value >= 0) {
          entry.structParent = sp.value;
        } else {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /StructParent 不是非负整数，结构父键未读不猜`);
        }
      }
      const action = derefPdfValue(objects, dict.entries.get("A"), new Set());
      let destValue = dict.entries.get("Dest");
      if (action?.kind === "dict") {
        const actionType = derefPdfValue(objects, action.entries.get("S"), new Set());
        if (actionType?.kind === "name" && actionType.value === "URI") {
          const uri = bounded(action.entries.get("URI"));
          if (uri) entry.uri = uri;
        }
        if (destValue === undefined) destValue = action.entries.get("D");
      }
      const destPage = resolveDestPage(
        objects, destValue, named, pageIndex, pageNums.length, new Set(), 0);
      if (destPage !== undefined) entry.destPage = destPage;
      // 第 230 批：/AS 当前外观状态 + /AP 外观清单。
      const asValue = derefPdfValue(objects, dict.entries.get("AS"), new Set());
      if (asValue?.kind === "name" && asValue.value) {
        entry.appearanceState = asValue.value;
      }
      const apRaw = dict.entries.get("AP");
      if (apRaw !== undefined) {
        const ap = derefPdfValue(objects, apRaw, new Set());
        if (ap?.kind !== "dict") {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /AP 不是字典，外观未读不猜`);
        } else {
          const kinds = {
            N: "normal", R: "rollover", D: "down",
          } as const;
          const list: PdfAnnotationAppearance[] = [];
          let appearanceTruncated = false;
          const numTuple = (
            value: PdfValue | undefined, len: number,
          ): number[] | undefined => {
            const v = derefPdfValue(objects, value, new Set());
            if (v?.kind !== "array" || v.items.length !== len) return undefined;
            const nums = v.items.map((item2) => {
              const n = derefPdfValue(objects, item2, new Set());
              return n?.kind === "number" ? n.value : Number.NaN;
            });
            return nums.every(Number.isFinite) ? nums : undefined;
          };
          const addAppearance = (
            kind: PdfAnnotationAppearance["kind"],
            state: string | undefined,
            value: PdfValue,
          ): void => {
            if (list.length >= PDF_ANNOTATION_MAX_APPEARANCES) {
              if (!appearanceTruncated) {
                appearanceTruncated = true;
                warnings.push(
                  `第 ${pageIdx + 1} 页批注外观超过 ${PDF_ANNOTATION_MAX_APPEARANCES} 处，其余未列`);
              }
              return;
            }
            const objectNum = value.kind === "ref" ? value.num : undefined;
            if (objectNum !== undefined && !objects.has(objectNum)) {
              warnings.push(
                `第 ${pageIdx + 1} 页批注外观对象 ${objectNum} 不存在，该处跳过`);
              return;
            }
            const streamDict = derefPdfValue(objects, value, new Set());
            if (streamDict?.kind !== "dict") {
              warnings.push(
                `第 ${pageIdx + 1} 页批注外观不是字典，该处跳过不猜`);
              return;
            }
            const hasStream = objectNum !== undefined
              && objects.get(objectNum)?.stream != null;
            const subtype = derefPdfValue(
              objects, streamDict.entries.get("Subtype"), new Set());
            const looksLikeStream = hasStream
              || (subtype?.kind === "name" && subtype.value === "Form")
              || streamDict.entries.has("BBox");
            if (!looksLikeStream && state === undefined) {
              // 状态子字典：键为外观状态名，值逐个为外观流。
              if (streamDict.entries.size === 0) {
                warnings.push(
                  `第 ${pageIdx + 1} 页批注外观状态子字典为空，该处未列`);
                return;
              }
              for (const [stateName, sub] of streamDict.entries) {
                addAppearance(kind, stateName, sub);
              }
              return;
            }
            const appearance: PdfAnnotationAppearance = { kind };
            if (state !== undefined) appearance.state = state;
            if (objectNum !== undefined) {
              appearance.objectNum = objectNum;
              appearanceStreamNums.add(objectNum);
            }
            const bbox = numTuple(streamDict.entries.get("BBox"), 4);
            if (bbox) {
              appearance.bbox = bbox as [number, number, number, number];
            }
            const matrix = numTuple(streamDict.entries.get("Matrix"), 6);
            if (matrix) {
              appearance.matrix = matrix as
                [number, number, number, number, number, number];
            }
            const length = derefPdfValue(
              objects, streamDict.entries.get("Length"), new Set());
            if (length?.kind === "number"
              && Number.isInteger(length.value) && length.value >= 0) {
              appearance.encodedBytes = length.value;
            }
            if (!hasStream) {
              warnings.push(
                `第 ${pageIdx + 1} 页批注外观对象 ${objectNum ?? "?"} 无流数据，清单只列字典字段`);
            }
            list.push(appearance);
          };
          for (const [key, value] of ap.entries) {
            const kind = kinds[key as keyof typeof kinds];
            if (kind === undefined) {
              warnings.push(
                `第 ${pageIdx + 1} 页批注 /AP 含未知键 /${key}，忽略不猜`);
              continue;
            }
            addAppearance(kind, undefined, value);
          }
          if (list.length) entry.appearance = list;
        }
      }
      // 第 263 批：媒体批注细节（只列不播放不导出）；
      // 媒体流先收集供正文排除，细节形状不合明示不猜。
      const mediaKind = mediaKindOf(dict);
      if (mediaKind !== undefined) {
        collectMediaStreams(dict);
        const media: PdfAnnotationMedia = { kind: mediaKind };
        const setMedia = <K extends keyof PdfAnnotationMedia>(
          key: K, value: PdfAnnotationMedia[K] | undefined,
        ): void => { if (value !== undefined) media[key] = value; };
        const label = `第 ${pageIdx + 1} 页 ${entry.subtype} 批注`;
        const numField = (
          owner: { entries: Map<string, PdfValue> },
          key: string, what: string,
          ok: (n: number) => boolean,
        ): number | undefined => {
          const raw = owner.entries.get(key);
          if (raw === undefined) return undefined;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "number" && Number.isFinite(v.value) && ok(v.value)) {
            return v.value;
          }
          warnings.push(`${label} /${key} ${what}形状不合，未读不猜`);
          return undefined;
        };
        const nameField = (
          owner: { entries: Map<string, PdfValue> }, key: string,
        ): string | undefined => {
          const raw = owner.entries.get(key);
          if (raw === undefined) return undefined;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "name" && v.value) return v.value;
          warnings.push(`${label} /${key} 不是名字，未读不猜`);
          return undefined;
        };
        const boolField = (
          owner: { entries: Map<string, PdfValue> }, key: string,
        ): boolean | undefined => {
          const raw = owner.entries.get(key);
          if (raw === undefined) return undefined;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "word" && (v.value === "true" || v.value === "false")) {
            return v.value === "true";
          }
          warnings.push(`${label} /${key} 不是布尔，未读不猜`);
          return undefined;
        };
        const streamBytes = (
          owner: { entries: Map<string, PdfValue> },
        ): number | undefined => {
          const v = derefPdfValue(objects, owner.entries.get("Length"), new Set());
          return v?.kind === "number" && Number.isInteger(v.value) && v.value >= 0
            ? v.value : undefined;
        };
        const filespecName = (value: PdfValue | undefined): string | undefined => {
          const spec = derefPdfValue(objects, value, new Set());
          if (spec?.kind === "string") return bounded(value);
          if (spec?.kind === "dict") {
            return bounded(spec.entries.get("UF"))
              ?? bounded(spec.entries.get("F"));
          }
          if (value !== undefined) {
            warnings.push(`${label} 文件规格形状不合，文件名未读不猜`);
          }
          return undefined;
        };
        if (mediaKind === "sound" || mediaKind === "threeD") {
          const key = mediaKind === "sound" ? "Sound" : "3DD";
          const raw = dict.entries.get(key);
          if (raw === undefined) {
            warnings.push(`${label} 缺 /${key} 媒体流，细节未读`);
          } else {
            if (raw.kind === "ref") {
              if (objects.has(raw.num)) setMedia("objectNum", raw.num);
              else warnings.push(`${label} /${key} 对象 ${raw.num} 不存在，细节未读`);
            }
            const streamDict = derefPdfValue(objects, raw, new Set());
            if (streamDict?.kind !== "dict") {
              if (raw.kind !== "ref" || objects.has(raw.num)) {
                warnings.push(`${label} /${key} 不是流字典，细节未读不猜`);
              }
            } else {
              setMedia("encodedBytes", streamBytes(streamDict));
              if (mediaKind === "sound") {
                setMedia("sampleRate", numField(streamDict, "R", "采样率", (n) => n > 0));
                setMedia("channels", numField(
                  streamDict, "C", "声道数", (n) => Number.isInteger(n) && n > 0));
                setMedia("bitsPerSample", numField(
                  streamDict, "B", "位深", (n) => Number.isInteger(n) && n > 0));
                setMedia("encoding", nameField(streamDict, "E"));
                setMedia("compression", nameField(streamDict, "CO"));
              }
            }
          }
          if (mediaKind === "threeD") {
            const viewRaw = dict.entries.get("3DV");
            const view = derefPdfValue(objects, viewRaw, new Set());
            if (view?.kind === "name" && view.value) setMedia("viewName", view.value);
            else if (view?.kind === "string") setMedia("viewName", bounded(viewRaw));
            else if (view?.kind === "dict") {
              setMedia("viewName", bounded(view.entries.get("XN"))
                ?? bounded(view.entries.get("IN")));
            } else if (viewRaw !== undefined) {
              warnings.push(`${label} /3DV 形状不合，视图名未读不猜`);
            }
            const actRaw = dict.entries.get("3DA");
            const act = derefPdfValue(objects, actRaw, new Set());
            if (act?.kind === "dict") {
              setMedia("activationMode", nameField(act, "A"));
              setMedia("deactivationMode", nameField(act, "D"));
              setMedia("toolbar", boolField(act, "TB"));
              setMedia("navigator", boolField(act, "NP"));
            } else if (actRaw !== undefined) {
              warnings.push(`${label} /3DA 不是字典，激活设置未读不猜`);
            }
          }
        } else if (mediaKind === "movie") {
          const raw = dict.entries.get("Movie");
          const movie = derefPdfValue(objects, raw, new Set());
          if (movie?.kind !== "dict") {
            warnings.push(`${label} /Movie 不是字典或引用缺失，细节未读不猜`);
          } else {
            if (raw?.kind === "ref") setMedia("objectNum", raw.num);
            setMedia("fileName", filespecName(movie.entries.get("F")));
            const aspectRaw = movie.entries.get("Aspect");
            if (aspectRaw !== undefined) {
              const aspect = derefPdfValue(objects, aspectRaw, new Set());
              const nums = aspect?.kind === "array" && aspect.items.length === 2
                ? aspect.items.map((it) => {
                    const n = derefPdfValue(objects, it, new Set());
                    return n?.kind === "number" ? n.value : Number.NaN;
                  })
                : undefined;
              if (nums && nums.every((n) => Number.isFinite(n) && n > 0)) {
                setMedia("aspect", [nums[0]!, nums[1]!]);
              } else {
                warnings.push(`${label} /Aspect 不是两个正数，宽高比未读不猜`);
              }
            }
            setMedia("rotate", numField(
              movie, "Rotate", "旋转", (n) => [0, 90, 180, 270].includes(n)));
            const posterRaw = movie.entries.get("Poster");
            if (posterRaw !== undefined) {
              const poster = derefPdfValue(objects, posterRaw, new Set());
              if (poster?.kind === "word"
                && (poster.value === "true" || poster.value === "false")) {
                setMedia("poster", poster.value === "true");
              } else if (posterRaw.kind === "ref" && objects.has(posterRaw.num)) {
                setMedia("poster", true);
              } else {
                warnings.push(`${label} /Poster 形状不合，海报有无未读不猜`);
              }
            }
          }
          const act = derefPdfValue(objects, dict.entries.get("A"), new Set());
          if (act?.kind === "dict") {
            setMedia("activationMode", nameField(act, "Mode"));
          }
        } else if (mediaKind === "screen") {
          const mk = derefPdfValue(objects, dict.entries.get("MK"), new Set());
          if (mk?.kind === "dict") setMedia("caption", bounded(mk.entries.get("CA")));
          const actRaw = dict.entries.get("A");
          const act = derefPdfValue(objects, actRaw, new Set());
          const renditionRaw = act?.kind === "dict"
            ? act.entries.get("R") : undefined;
          const rendition = derefPdfValue(objects, renditionRaw, new Set());
          if (rendition?.kind === "dict") {
            if (renditionRaw?.kind === "ref") setMedia("objectNum", renditionRaw.num);
            setMedia("renditionName", bounded(rendition.entries.get("N")));
            const clip = derefPdfValue(
              objects, rendition.entries.get("MH"), new Set());
            if (clip?.kind === "dict") {
              setMedia("clipContentType", bounded(clip.entries.get("CT")));
              setMedia("fileName", filespecName(clip.entries.get("D")));
            } else if (rendition.entries.has("MH")) {
              warnings.push(`${label} 呈现 /MH 不是字典，剪辑细节未读不猜`);
            }
          } else if (actRaw !== undefined) {
            warnings.push(
              `${label} /A 无可读呈现字典（/R），呈现细节未读不猜`);
          }
        } else {
          const raw = dict.entries.get("RichMediaContent");
          const content = derefPdfValue(objects, raw, new Set());
          if (content?.kind !== "dict") {
            warnings.push(
              `${label} /RichMediaContent 不是字典或引用缺失，细节未读不猜`);
          } else {
            if (raw?.kind === "ref") setMedia("objectNum", raw.num);
            const assets = collectNameTreePairs(
              objects, content.entries.get("Assets"),
              `${label} 资产`, warnings);
            if (assets.length) {
              setMedia("assetNames", assets
                .slice(0, PDF_ANNOTATION_MAX_MEDIA_ASSETS)
                .map((a) => a.key));
              if (assets.length > PDF_ANNOTATION_MAX_MEDIA_ASSETS) {
                warnings.push(
                  `${label} 资产超过 ${PDF_ANNOTATION_MAX_MEDIA_ASSETS} 个，其余未列`);
              }
            }
            const configsRaw = content.entries.get("Configurations");
            if (configsRaw !== undefined) {
              const configs = derefPdfValue(objects, configsRaw, new Set());
              if (configs?.kind === "array") {
                setMedia("configurationCount", configs.items.length);
              } else {
                warnings.push(`${label} /Configurations 不是数组，配置数未读不猜`);
              }
            }
          }
          const settings = derefPdfValue(
            objects, dict.entries.get("RichMediaSettings"), new Set());
          if (settings?.kind === "dict") {
            const activation = derefPdfValue(
              objects, settings.entries.get("Activation"), new Set());
            if (activation?.kind === "dict") {
              setMedia("activationMode", nameField(activation, "Condition"));
            }
            const deactivation = derefPdfValue(
              objects, settings.entries.get("Deactivation"), new Set());
            if (deactivation?.kind === "dict") {
              setMedia("deactivationMode", nameField(deactivation, "Condition"));
            }
          } else if (dict.entries.has("RichMediaSettings")) {
            warnings.push(`${label} /RichMediaSettings 不是字典，激活设置未读不猜`);
          }
        }
        entry.media = media;
      }
      // 第 267 批：外观特征 /MK（只列不应用不渲染）；
      // 图标流先收集供正文排除，细节形状不合明示不猜。
      const mkRaw = dict.entries.get("MK");
      if (mkRaw !== undefined) {
        collectIconRefs(mkRaw);
        const mk = derefPdfValue(objects, mkRaw, new Set());
        if (mk?.kind !== "dict") {
          warnings.push(
            `第 ${pageIdx + 1} 页批注 /MK 不是字典，外观特征未读不猜`);
        } else {
          const label = `第 ${pageIdx + 1} 页批注 /MK`;
          const chars: PdfAnnotationAppearanceCharacteristics = {};
          const rotRaw = mk.entries.get("R");
          if (rotRaw !== undefined) {
            const rot = derefPdfValue(objects, rotRaw, new Set());
            if (rot?.kind === "number"
              && [0, 90, 180, 270].includes(rot.value)) {
              chars.rotation = rot.value;
            } else {
              warnings.push(`${label} /R 不是 0/90/180/270，旋转未读不猜`);
            }
          }
          const mkColor = (key: string): number[] | undefined => {
            const raw = mk.entries.get(key);
            if (raw === undefined) return undefined;
            const v = derefPdfValue(objects, raw, new Set());
            const nums = v?.kind === "array"
              ? v.items.map((it) => {
                  const n = derefPdfValue(objects, it, new Set());
                  return n?.kind === "number" ? n.value : Number.NaN;
                })
              : undefined;
            if (!nums || ![0, 1, 3, 4].includes(nums.length)
              || !nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
              warnings.push(
                `${label} /${key} 不是 0/1/3/4 个 0..1 数，颜色未读不猜`);
              return undefined;
            }
            return nums;
          };
          const borderColor = mkColor("BC");
          if (borderColor) chars.borderColor = borderColor;
          const backgroundColor = mkColor("BG");
          if (backgroundColor) chars.backgroundColor = backgroundColor;
          const caption = bounded(mk.entries.get("CA"));
          if (caption) chars.caption = caption;
          const rolloverCaption = bounded(mk.entries.get("RC"));
          if (rolloverCaption) chars.rolloverCaption = rolloverCaption;
          const downCaption = bounded(mk.entries.get("AC"));
          if (downCaption) chars.downCaption = downCaption;
          const tpRaw = mk.entries.get("TP");
          if (tpRaw !== undefined) {
            const tp = derefPdfValue(objects, tpRaw, new Set());
            if (tp?.kind === "number" && Number.isInteger(tp.value)
              && tp.value >= 0 && tp.value <= 6) {
              chars.textPosition = tp.value;
            } else {
              warnings.push(`${label} /TP 不是 0..6 整数，标题位置未读不猜`);
            }
          }
          const ifRaw = mk.entries.get("IF");
          if (ifRaw !== undefined) {
            const fit = derefPdfValue(objects, ifRaw, new Set());
            if (fit?.kind !== "dict") {
              warnings.push(`${label} /IF 不是字典，图标适配未读不猜`);
            } else {
              const iconFit: NonNullable<
                PdfAnnotationAppearanceCharacteristics["iconFit"]> = {};
              const enumName = (
                key: string, known: string[],
              ): string | undefined => {
                const raw = fit.entries.get(key);
                if (raw === undefined) return undefined;
                const v = derefPdfValue(objects, raw, new Set());
                if (v?.kind !== "name" || !v.value) {
                  warnings.push(`${label} /IF /${key} 不是名字，未读不猜`);
                  return undefined;
                }
                if (!known.includes(v.value)) {
                  warnings.push(
                    `${label} /IF /${key} 为未知值 /${v.value}，原样列不应用`);
                }
                return v.value;
              };
              const scaleCondition = enumName("SW", ["A", "B", "S", "N"]);
              if (scaleCondition) iconFit.scaleCondition = scaleCondition;
              const scaleType = enumName("S", ["A", "P"]);
              if (scaleType) iconFit.scaleType = scaleType;
              const aRaw = fit.entries.get("A");
              if (aRaw !== undefined) {
                const a = derefPdfValue(objects, aRaw, new Set());
                const nums = a?.kind === "array" && a.items.length === 2
                  ? a.items.map((it) => {
                      const n = derefPdfValue(objects, it, new Set());
                      return n?.kind === "number" ? n.value : Number.NaN;
                    })
                  : undefined;
                if (nums && nums.every(
                  (n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
                  iconFit.leftover = [nums[0]!, nums[1]!];
                } else {
                  warnings.push(
                    `${label} /IF /A 不是两个 0..1 数，对齐未读不猜`);
                }
              }
              const fbRaw = fit.entries.get("FB");
              if (fbRaw !== undefined) {
                const fb = derefPdfValue(objects, fbRaw, new Set());
                if (fb?.kind === "word"
                  && (fb.value === "true" || fb.value === "false")) {
                  iconFit.fitBounds = fb.value === "true";
                } else {
                  warnings.push(`${label} /IF /FB 不是布尔，未读不猜`);
                }
              }
              for (const key of fit.entries.keys()) {
                if (!["SW", "S", "A", "FB"].includes(key)) {
                  warnings.push(`${label} /IF 含未知键 /${key}，忽略不猜`);
                }
              }
              if (Object.keys(iconFit).length) chars.iconFit = iconFit;
            }
          }
          const iconOf = (
            key: string,
          ): { objectNum?: number; encodedBytes?: number } | undefined => {
            const raw = mk.entries.get(key);
            if (raw === undefined) return undefined;
            if (raw.kind === "ref" && !objects.has(raw.num)) {
              warnings.push(
                `${label} /${key} 图标对象 ${raw.num} 不存在，该图标未列`);
              return undefined;
            }
            const iconDict = derefPdfValue(objects, raw, new Set());
            if (iconDict?.kind !== "dict") {
              warnings.push(`${label} /${key} 不是流字典，图标未读不猜`);
              return undefined;
            }
            const icon: { objectNum?: number; encodedBytes?: number } = {};
            if (raw.kind === "ref") icon.objectNum = raw.num;
            const length = derefPdfValue(
              objects, iconDict.entries.get("Length"), new Set());
            if (length?.kind === "number"
              && Number.isInteger(length.value) && length.value >= 0) {
              icon.encodedBytes = length.value;
            }
            if (raw.kind === "ref"
              && objects.get(raw.num)?.stream == null) {
              warnings.push(
                `${label} /${key} 图标对象 ${raw.num} 无流数据，清单只列字典字段`);
            }
            return icon;
          };
          const normalIcon = iconOf("I");
          if (normalIcon) chars.normalIcon = normalIcon;
          const rolloverIcon = iconOf("RI");
          if (rolloverIcon) chars.rolloverIcon = rolloverIcon;
          const downIcon = iconOf("IX");
          if (downIcon) chars.downIcon = downIcon;
          const known = ["R", "BC", "BG", "CA", "RC", "AC",
            "TP", "IF", "I", "RI", "IX"];
          const customKeys = [...mk.entries.keys()]
            .filter((key) => !known.includes(key));
          if (customKeys.length) {
            chars.customKeys = customKeys.slice(0, 100);
            if (customKeys.length > 100) {
              warnings.push(
                `${label} 未识别键超过 100 个，其余未列`);
            }
          }
          if (Object.keys(chars).length) {
            entry.appearanceCharacteristics = chars;
          }
        }
      }
      // 第 268 批：几何与线条/FreeText 细节（只列不应用
      // 不渲染）；形状不合明示警告、字段缺省不猜。
      {
        // 按 subtype 门控：Widget 字段字典的 /Parent、/DA
        // 等不是批注几何，不误列。
        const geoBySubtype: Record<string, string[]> = {
          Line: ["L", "LE", "LL", "LLE", "CO", "Cap", "Measure"],
          PolyLine: ["LE"], Polygon: ["LE"],
          FreeText: ["CL", "LE", "DA", "Q", "DS"],
          Square: ["RD"], Circle: ["RD"], Caret: ["RD"],
          Redact: ["RD", "DA", "Q", "OverlayText", "Repeat"],
          Popup: ["Parent"], Watermark: ["FixedPrint"],
        };
        const geoKeys = [...(geoBySubtype[entry.subtype] ?? []),
          "Popup"];
        if (geoKeys.some((key) => dict.entries.has(key))) {
          const label = `第 ${pageIdx + 1} 页批注`;
          const geo: PdfAnnotationGeometry = {};
          const numsOf = (
            key: string, lens: number[],
            ok: (n: number) => boolean = Number.isFinite,
          ): number[] | undefined => {
            if (!geoKeys.includes(key)) return undefined;
            const raw = dict.entries.get(key);
            if (raw === undefined) return undefined;
            const v = derefPdfValue(objects, raw, new Set());
            const nums = v?.kind === "array" && lens.includes(v.items.length)
              ? v.items.map((it) => {
                  const n = derefPdfValue(objects, it, new Set());
                  return n?.kind === "number" ? n.value : Number.NaN;
                })
              : undefined;
            if (!nums || !nums.every(ok)) {
              warnings.push(
                `${label} /${key} 不是 ${lens.join("/")} 个合规数，未读不猜`);
              return undefined;
            }
            return nums;
          };
          const line = numsOf("L", [4]);
          if (line) geo.line = line as [number, number, number, number];
          const leRaw = geoKeys.includes("LE")
            ? dict.entries.get("LE") : undefined;
          if (leRaw !== undefined) {
            const le = derefPdfValue(objects, leRaw, new Set());
            const names = le?.kind === "array" && le.items.length === 2
              ? le.items.map((it) => {
                  const n = derefPdfValue(objects, it, new Set());
                  return n?.kind === "name" && n.value ? n.value : "";
                })
              : undefined;
            if (names && names.every(Boolean)) {
              const known = ["Square", "Circle", "Diamond",
                "OpenArrow", "ClosedArrow", "Butt", "ROpenArrow",
                "RClosedArrow", "Slash", "None"];
              for (const name of names) {
                if (!known.includes(name)) {
                  warnings.push(
                    `${label} /LE 含未知线端 /${name}，原样列不应用`);
                }
              }
              geo.lineEndings = names as [string, string];
            } else {
              warnings.push(`${label} /LE 不是两个名字，线端未读不猜`);
            }
          }
          const nonNeg = (key: string): number | undefined => {
            if (!geoKeys.includes(key)) return undefined;
            const raw = dict.entries.get(key);
            if (raw === undefined) return undefined;
            const v = derefPdfValue(objects, raw, new Set());
            if (v?.kind === "number" && Number.isFinite(v.value)
              && v.value >= 0) return v.value;
            warnings.push(`${label} /${key} 不是非负数，未读不猜`);
            return undefined;
          };
          const ll = nonNeg("LL");
          if (ll !== undefined) geo.leaderLineLength = ll;
          const lle = nonNeg("LLE");
          if (lle !== undefined) geo.leaderLineExtension = lle;
          const co = numsOf("CO", [2]);
          if (co) geo.captionOffset = co as [number, number];
          const boolOf = (key: string): boolean | undefined => {
            if (!geoKeys.includes(key)) return undefined;
            const raw = dict.entries.get(key);
            if (raw === undefined) return undefined;
            const v = derefPdfValue(objects, raw, new Set());
            if (v?.kind === "word"
              && (v.value === "true" || v.value === "false")) {
              return v.value === "true";
            }
            warnings.push(`${label} /${key} 不是布尔，未读不猜`);
            return undefined;
          };
          const cap = boolOf("Cap");
          if (cap !== undefined) geo.captionCentered = cap;
          const measureRaw = geoKeys.includes("Measure")
            ? dict.entries.get("Measure") : undefined;
          if (measureRaw !== undefined) {
            const measure = derefPdfValue(objects, measureRaw, new Set());
            const s = measure?.kind === "dict"
              ? derefPdfValue(objects, measure.entries.get("S"), new Set())
              : undefined;
            if (s?.kind === "name" && s.value) {
              geo.measureSubtype = s.value;
            } else {
              warnings.push(
                `${label} /Measure 无可读 /S 子类型名，未读不猜`);
            }
          }
          const callout = numsOf("CL", [4, 6]);
          if (callout) geo.callout = callout;
          const rd = numsOf("RD", [4], (n) => Number.isFinite(n) && n >= 0);
          if (rd) geo.rectDiff = rd as [number, number, number, number];
          const daRaw = geoKeys.includes("DA")
            ? dict.entries.get("DA") : undefined;
          if (daRaw !== undefined) {
            const da = bounded(daRaw);
            if (da) geo.defaultAppearance = da;
            else warnings.push(`${label} /DA 不是非空字符串，未读不猜`);
          }
          const qRaw = geoKeys.includes("Q")
            ? dict.entries.get("Q") : undefined;
          if (qRaw !== undefined) {
            const q = derefPdfValue(objects, qRaw, new Set());
            if (q?.kind === "number" && [0, 1, 2].includes(q.value)) {
              geo.quadding = q.value;
            } else {
              warnings.push(`${label} /Q 不是 0/1/2，对齐未读不猜`);
            }
          }
          const dsRaw = geoKeys.includes("DS")
            ? dict.entries.get("DS") : undefined;
          if (dsRaw !== undefined) {
            const ds = bounded(dsRaw);
            if (ds) geo.defaultStyle = ds;
            else warnings.push(`${label} /DS 不是非空字符串，未读不猜`);
          }
          const refOf = (key: string): number | undefined => {
            if (!geoKeys.includes(key)) return undefined;
            const raw = dict.entries.get(key);
            if (raw === undefined) return undefined;
            if (raw.kind === "ref") {
              if (!objects.has(raw.num)) {
                warnings.push(
                  `${label} /${key} 对象 ${raw.num} 不存在，未列`);
                return undefined;
              }
              return raw.num;
            }
            warnings.push(`${label} /${key} 不是引用，未读不猜`);
            return undefined;
          };
          const popup = refOf("Popup");
          if (popup !== undefined) geo.popupObject = popup;
          const parent = refOf("Parent");
          if (parent !== undefined) geo.parentObject = parent;
          const overlayRaw = geoKeys.includes("OverlayText")
            ? dict.entries.get("OverlayText") : undefined;
          if (overlayRaw !== undefined) {
            const overlay = bounded(overlayRaw);
            if (overlay) geo.overlayText = overlay;
            else warnings.push(
              `${label} /OverlayText 不是非空字符串，未读不猜`);
          }
          const repeat = boolOf("Repeat");
          if (repeat !== undefined) geo.repeatOverlay = repeat;
          const fpRaw = geoKeys.includes("FixedPrint")
            ? dict.entries.get("FixedPrint") : undefined;
          if (fpRaw !== undefined) {
            const fp = derefPdfValue(objects, fpRaw, new Set());
            if (fp?.kind !== "dict") {
              warnings.push(
                `${label} /FixedPrint 不是字典，固定打印未读不猜`);
            } else {
              const fixed: NonNullable<
                PdfAnnotationGeometry["fixedPrint"]> = {};
              const matrixRaw = fp.entries.get("Matrix");
              if (matrixRaw !== undefined) {
                const m = derefPdfValue(objects, matrixRaw, new Set());
                const nums = m?.kind === "array" && m.items.length === 6
                  ? m.items.map((it) => {
                      const n = derefPdfValue(objects, it, new Set());
                      return n?.kind === "number" ? n.value : Number.NaN;
                    })
                  : undefined;
                if (nums && nums.every(Number.isFinite)) {
                  fixed.matrix = nums as [number, number, number, number, number, number];
                } else {
                  warnings.push(
                    `${label} /FixedPrint /Matrix 不是六个数，未读不猜`);
                }
              }
              const frac = (
                key: string,
              ): number | undefined => {
                const raw = fp.entries.get(key);
                if (raw === undefined) return undefined;
                const v = derefPdfValue(objects, raw, new Set());
                if (v?.kind === "number" && v.value >= 0 && v.value <= 1) {
                  return v.value;
                }
                warnings.push(
                  `${label} /FixedPrint /${key} 不是 0..1 数，未读不猜`);
                return undefined;
              };
              const horizontal = frac("H");
              if (horizontal !== undefined) fixed.horizontal = horizontal;
              const vertical = frac("V");
              if (vertical !== undefined) fixed.vertical = vertical;
              for (const key of fp.entries.keys()) {
                if (!["Type", "Matrix", "H", "V"].includes(key)) {
                  warnings.push(
                    `${label} /FixedPrint 含未知键 /${key}，忽略不猜`);
                }
              }
              if (Object.keys(fixed).length) geo.fixedPrint = fixed;
            }
          }
          if (Object.keys(geo).length) entry.geometry = geo;
        }
      }
      // 第 269 批：批注通用键（只列不应用不执行不打开）：
      // /OC 图层、/AF 关联文件计数（内嵌流排除正文）、
      // /A 与 /AA 动作类型、Link /PA 与目标名/视图、
      // /BE 边框效果、/Lang、/RC 富文本字数、/ExData 键名。
      {
        const common: PdfAnnotationCommon = {};
        const label = `第 ${pageIdx + 1} 页 ${entry.subtype} 批注`;
        const ocRaw = dict.entries.get("OC");
        if (ocRaw !== undefined) {
          if (ocRaw.kind === "ref") {
            if (objects.has(ocRaw.num)) common.layerObject = ocRaw.num;
            else warnings.push(
              `${label} /OC 对象 ${ocRaw.num} 不存在，图层未读`);
          }
          const oc = derefPdfValue(objects, ocRaw, new Set());
          if (oc?.kind !== "dict") {
            if (ocRaw.kind !== "ref" || objects.has(ocRaw.num)) {
              warnings.push(`${label} /OC 不是字典，图层未读不猜`);
            }
          } else {
            const type = derefPdfValue(
              objects, oc.entries.get("Type"), new Set());
            if (type?.kind === "name" && type.value) {
              common.layerKind = type.value;
              if (type.value !== "OCG" && type.value !== "OCMD") {
                warnings.push(
                  `${label} /OC /Type 未知 /${type.value}，原样列不应用`);
              }
            }
            const layerName = bounded(oc.entries.get("Name"));
            if (layerName) common.layerName = layerName;
            else if (oc.entries.has("Name")) {
              warnings.push(
                `${label} /OC /Name 不是非空字符串，图层名未读不猜`);
            }
            const ocgsRaw = oc.entries.get("OCGs");
            if (ocgsRaw !== undefined) {
              const ocgs = derefPdfValue(objects, ocgsRaw, new Set());
              if (ocgs?.kind === "array") {
                common.layerGroupCount = ocgs.items.length;
              } else if (ocgs?.kind === "dict") {
                common.layerGroupCount = 1;
              } else {
                warnings.push(
                  `${label} /OC /OCGs 形状认不出，图层组数未读不猜`);
              }
            }
          }
        }
        const afRaw = dict.entries.get("AF");
        if (afRaw !== undefined) {
          const af = derefPdfValue(objects, afRaw, new Set());
          if (af?.kind === "array") {
            common.associatedFileCount = af.items.length;
          } else if (af?.kind === "dict") {
            common.associatedFileCount = 1;
          } else {
            warnings.push(
              `${label} /AF 形状认不出，关联文件数未读不猜`);
          }
          collectAssociatedStreams(dict);
        }
        const actionTypeOf = (
          value: PdfValue | undefined, key: string,
        ): string | undefined => {
          if (value === undefined) return undefined;
          const act = derefPdfValue(objects, value, new Set());
          if (act?.kind !== "dict") {
            warnings.push(
              `${label} /${key} 不是动作字典，动作类型未读不猜`);
            return undefined;
          }
          const s = derefPdfValue(objects, act.entries.get("S"), new Set());
          if (s?.kind === "name" && s.value) return s.value;
          warnings.push(
            `${label} /${key} 无可读 /S 动作类型，未读不猜`);
          return undefined;
        };
        const actionType = actionTypeOf(dict.entries.get("A"), "A");
        if (actionType) common.actionType = actionType;
        const aaRaw = dict.entries.get("AA");
        if (aaRaw !== undefined) {
          const aa = derefPdfValue(objects, aaRaw, new Set());
          if (aa?.kind !== "dict") {
            warnings.push(
              `${label} /AA 不是字典，附加动作未读不猜`);
          } else {
            const list: NonNullable<
              PdfAnnotationCommon["additionalActions"]> = [];
            for (const [trigger, value] of aa.entries) {
              if (list.length >= 100) {
                warnings.push(
                  `${label} /AA 附加动作超过 100 条，其余未列`);
                break;
              }
              const item: { trigger: string; actionType?: string } = {
                trigger,
              };
              const t = actionTypeOf(value, `AA /${trigger}`);
              if (t) item.actionType = t;
              list.push(item);
            }
            if (list.length) common.additionalActions = list;
          }
        }
        if (entry.subtype === "Link") {
          const paType = actionTypeOf(dict.entries.get("PA"), "PA");
          if (paType) common.pageActionType = paType;
          // 目标名/视图只认 /Dest 或 GoTo 动作 /D，非 GoTo
          // 动作带 /D 不误列本地目标（同第 259 批大纲口径）。
          const destOk = dict.entries.has("Dest")
            || common.actionType === "GoTo";
          const dest = destOk
            ? derefPdfValue(objects, destValue, new Set()) : undefined;
          if (dest?.kind === "name" && dest.value) {
            common.destName = dest.value;
          } else if (dest?.kind === "string" && dest.value.trim()) {
            common.destName = bounded(destValue) ?? dest.value.trim();
          } else if (dest?.kind === "array" && dest.items.length >= 2) {
            const view = derefPdfValue(
              objects, dest.items[1], new Set());
            if (view?.kind === "name" && view.value) {
              common.destView = view.value;
            } else if (destValue !== undefined) {
              warnings.push(
                `${label} 目标视图不是名字，视图未读不猜`);
            }
          }
        }
        const beRaw = dict.entries.get("BE");
        if (beRaw !== undefined) {
          const be = derefPdfValue(objects, beRaw, new Set());
          if (be?.kind !== "dict") {
            warnings.push(
              `${label} /BE 不是字典，边框效果未读不猜`);
          } else {
            const effect: NonNullable<
              PdfAnnotationCommon["borderEffect"]> = {};
            const sRaw = be.entries.get("S");
            if (sRaw !== undefined) {
              const s = derefPdfValue(objects, sRaw, new Set());
              if (s?.kind === "name" && s.value) {
                effect.style = s.value;
                if (s.value !== "S" && s.value !== "C") {
                  warnings.push(
                    `${label} /BE /S 未知样式 /${s.value}，原样列不应用`);
                }
              } else {
                warnings.push(
                  `${label} /BE /S 不是名字，边框效果样式未读不猜`);
              }
            }
            const iRaw = be.entries.get("I");
            if (iRaw !== undefined) {
              const i = derefPdfValue(objects, iRaw, new Set());
              if (i?.kind === "number" && Number.isFinite(i.value)
                && i.value >= 0 && i.value <= 2) {
                effect.intensity = i.value;
              } else {
                warnings.push(
                  `${label} /BE /I 不是 0..2 数，边框效果强度未读不猜`);
              }
            }
            if (Object.keys(effect).length) common.borderEffect = effect;
          }
        }
        const langRaw = dict.entries.get("Lang");
        if (langRaw !== undefined) {
          const lang = bounded(langRaw);
          if (lang) common.language = lang;
          else warnings.push(
            `${label} /Lang 不是非空字符串，语言未读不猜`);
        }
        const rcRaw = dict.entries.get("RC");
        if (rcRaw !== undefined) {
          const rc = derefPdfValue(objects, rcRaw, new Set());
          if (rc?.kind === "string") {
            common.richTextChars = rc.value.length;
          } else {
            warnings.push(
              `${label} /RC 不是字符串，富文本字数未读不猜`);
          }
        }
        const exRaw = dict.entries.get("ExData");
        if (exRaw !== undefined) {
          const ex = derefPdfValue(objects, exRaw, new Set());
          if (ex?.kind !== "dict") {
            warnings.push(
              `${label} /ExData 不是字典，扩展数据键未读不猜`);
          } else {
            const keys = [...ex.entries.keys()];
            if (keys.length > 100) {
              warnings.push(
                `${label} /ExData 键超过 100 个，其余未列`);
            }
            if (keys.length) common.exDataKeys = keys.slice(0, 100);
          }
        }
        if (Object.keys(common).length) entry.common = common;
      }
      annotations.push(entry);
    }
  }
  return finish();
}

export const PDF_FORM_MAX_FIELDS = 1000;
const PDF_FORM_MAX_DEPTH = 32;
const PDF_FORM_MAX_TEXT = 2000;
const PDF_FORM_MAX_OPTIONS = 100;

export const PDF_XFA_MAX_FIELDS = 1000;
const PDF_XFA_MAX_PACKETS = 100;
const PDF_XFA_MAX_DEPTH = 32;
const PDF_XFA_MAX_ELEMENTS = 20_000;

/** XFA 流字节（latin1 串）按 BOM 解码：UTF-16LE/BE、UTF-8。 */
function decodeXfaXml(stream: string): string {
  const bytes = Buffer.from(stream, "latin1");
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.alloc(bytes.length - 2);
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      swapped[i - 2] = bytes[i + 1] as number;
      swapped[i - 1] = bytes[i] as number;
    }
    return swapped.toString("utf16le");
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString("utf8");
  }
  return bytes.toString("utf8");
}

/** XML 实体解码：五预定义 + 十进制/十六进制字符引用，未知实体原样保留。 */
function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
    if (body === "amp") return "&";
    if (body === "lt") return "<";
    if (body === "gt") return ">";
    if (body === "quot") return "\"";
    if (body === "apos") return "'";
    const code = body.startsWith("#x") ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code) : whole;
  });
}

interface XfaNode {
  /** 剥命名空间前缀的本地名。 */
  name: string;
  /** 属性（本地名→实体解码值，同名先到者胜；第 219 批）。 */
  attrs: Record<string, string>;
  children: XfaNode[];
  text: string;
}

/**
 * 第 218/219 批：XFA datasets 字段值 + template 字段定义（只读）。
 * /XFA 认两种形态：单流引用（整份 XDP，内找 datasets 与
 * template 包）与包数组 [(datasets) 流 (template) 流 …]
 * （只读这两包，其余包不解析）。datasets→xfa:data 下数据组
 * 递归，叶子元素为字段（路径以 "." 连接、重复元素逐个列），
 * dataDescription 子树跳过（是结构说明不是值）。template 下
 * subform/area 递归，field/exclGroup 为字段定义（路径同口径，
 * 类型取 ui 子元素名、exclGroup 原样，caption/toolTip/默认值/
 * items 选项与保存值/access/presence/bind/occur 明示；
 * validate 的 nullTest/formatTest/scriptTest、picture、message
 * 与校验脚本存在性列入 validation，不执行脚本）。XML 有界
 * 解析（元素/深度/字段/文本上限明示，属性认引号值与实体），
 * 结构损坏明示已读部分可能不完整，不猜。找不到包明示未读。
 */
function parseXfaXml(xml: string, label: string, warnings: string[]): XfaNode {
  const root: XfaNode = { name: "", attrs: {}, children: [], text: "" };
  const stack: XfaNode[] = [root];
  let elements = 0;
  let broken = false;
  let depthWarned = false;
  let i = 0;
  while (i < xml.length && !broken) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      (stack[stack.length - 1] as XfaNode).text += decodeXmlEntities(xml.slice(i));
      break;
    }
    if (lt > i) {
      (stack[stack.length - 1] as XfaNode).text += decodeXmlEntities(xml.slice(i, lt));
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) { broken = true; break; }
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) { broken = true; break; }
      (stack[stack.length - 1] as XfaNode).text += xml.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) { broken = true; break; }
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) { broken = true; break; }
      i = end + 1;
      continue;
    }
    // 标签结束须跳过属性引号内的 ">"。
    let gt = -1;
    let quote = "";
    for (let j = lt + 1; j < xml.length; j++) {
      const ch = xml[j] as string;
      if (quote) { if (ch === quote) quote = ""; }
      else if (ch === "\"" || ch === "'") quote = ch;
      else if (ch === ">") { gt = j; break; }
    }
    if (gt < 0) { broken = true; break; }
    const tag = xml.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (tag.startsWith("/")) {
      const name = (tag.slice(1).trim().split(":").pop() as string);
      const open = stack.pop();
      if (stack.length === 0 || open?.name !== name) { broken = true; break; }
      continue;
    }
    const selfClose = tag.endsWith("/");
    const body = (selfClose ? tag.slice(0, -1) : tag).trim();
    const rawName = body.split(/\s/)[0] as string;
    if (!rawName) { broken = true; break; }
    if (++elements > PDF_XFA_MAX_ELEMENTS) {
      warnings.push(`${label} 元素超过 ${PDF_XFA_MAX_ELEMENTS} 个，其余未读`);
      broken = true;
      break;
    }
    const attrs: Record<string, string> = {};
    for (const m of body.slice(rawName.length)
      .matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      // xmlns 声明不是数据属性（第 224 批：XMP custom 兜底
      // 不把命名空间 URI 当条目列）。
      if (m[1] === "xmlns" || (m[1] as string).startsWith("xmlns:")) continue;
      const key = (m[1] as string).split(":").pop() as string;
      if (!(key in attrs)) attrs[key] = decodeXmlEntities(m[2] ?? m[3] ?? "");
    }
    const node: XfaNode = {
      name: rawName.split(":").pop() as string, attrs, children: [], text: "",
    };
    (stack[stack.length - 1] as XfaNode).children.push(node);
    if (!selfClose) {
      if (stack.length > PDF_XFA_MAX_DEPTH && !depthWarned) {
        warnings.push(`${label} 层级深度超过 ${PDF_XFA_MAX_DEPTH}，更深字段未列`);
        depthWarned = true;
      }
      // 超深子树仍压栈配对关闭，walk 按深度截断不列。
      stack.push(node);
    }
  }
  if (broken || stack.length !== 1) {
    warnings.push(`${label} XML 结构损坏，已读部分可能不完整`);
  }
  return root;
}

function findXfaNode(root: XfaNode, name: string): XfaNode | undefined {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop() as XfaNode;
    if (node.name === name) return node;
    for (let k = node.children.length - 1; k >= 0; k--) {
      stack.push(node.children[k] as XfaNode);
    }
  }
  return undefined;
}

function xfaChild(node: XfaNode, name: string): XfaNode | undefined {
  return node.children.find((c) => c.name === name);
}

/** 元素全部后代文本（迭代，防深嵌套爆栈），首尾空白裁剪。 */
function xfaNodeText(node: XfaNode): string {
  let out = "";
  const stack: XfaNode[] = [node];
  while (stack.length) {
    const cur = stack.pop() as XfaNode;
    out += cur.text;
    for (let k = cur.children.length - 1; k >= 0; k--) {
      stack.push(cur.children[k] as XfaNode);
    }
  }
  return out.trim();
}

function extractXfaDatasets(
  root: XfaNode,
  warnings: string[],
): { xfaFields: PdfXfaField[]; found: boolean } {
  const xfaFields: PdfXfaField[] = [];
  const datasets = findXfaNode(root, "datasets");
  const data = datasets
    ? datasets.children.find((c) => c.name === "data")
    : findXfaNode(root, "data");
  if (!data) {
    warnings.push("XFA 流中未找到 datasets 数据包，XFA 数据集字段值未读");
    return { xfaFields, found: false };
  }
  let truncated = false;
  let textTruncated = false;
  const walk = (node: XfaNode, path: string, depth: number): void => {
    if (depth > PDF_XFA_MAX_DEPTH) return;
    if (xfaFields.length >= PDF_XFA_MAX_FIELDS) {
      if (!truncated) {
        warnings.push(`XFA 数据集字段超过 ${PDF_XFA_MAX_FIELDS} 个，其余未列`);
        truncated = true;
      }
      return;
    }
    const own = node.text.trim();
    if (node.children.length === 0 || own) {
      let value = own;
      if (value.length > PDF_FORM_MAX_TEXT) {
        if (!textTruncated) {
          warnings.push(`XFA 数据集字段文本超过 ${PDF_FORM_MAX_TEXT} 字已截断`);
          textTruncated = true;
        }
        value = value.slice(0, PDF_FORM_MAX_TEXT);
      }
      xfaFields.push({ name: path, value });
      if (node.children.length === 0) return;
    }
    for (const child of node.children) {
      if (child.name === "dataDescription") continue;
      walk(child, path ? `${path}.${child.name}` : child.name, depth + 1);
    }
  };
  for (const child of data.children) {
    if (child.name === "dataDescription") continue;
    walk(child, child.name, 0);
  }
  return { xfaFields, found: true };
}

function extractXfaTemplate(
  root: XfaNode,
  warnings: string[],
): {
  xfaTemplateFields: PdfXfaTemplateField[];
  xfaScripts: PdfXfaScript[];
  xfaSubforms: PdfXfaSubform[];
  found: boolean;
} {
  const fields: PdfXfaTemplateField[] = [];
  const scripts: PdfXfaScript[] = [];
  const subforms: PdfXfaSubform[] = [];
  const template = findXfaNode(root, "template");
  if (!template) {
    warnings.push("XFA 流中未找到 template 模板包，XFA 模板字段定义未读");
    return { xfaTemplateFields: fields, xfaScripts: scripts, xfaSubforms: subforms, found: false };
  }
  let truncated = false;
  let textTruncated = false;
  let optionsTruncated = false;
  let unnamedWarned = false;
  let scriptsTruncated = false;
  let subformsTruncated = false;
  const bounded = (text: string): string => {
    if (text.length > PDF_FORM_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`XFA 模板字段文本超过 ${PDF_FORM_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return text.slice(0, PDF_FORM_MAX_TEXT);
    }
    return text;
  };
  const textOf = (node: XfaNode | undefined): string | undefined => {
    if (!node) return undefined;
    const text = bounded(xfaNodeText(node));
    return text || undefined;
  };
  const build = (node: XfaNode, path: string): PdfXfaTemplateField => {
    const ui = xfaChild(node, "ui");
    const entry: PdfXfaTemplateField = {
      name: path,
      type: node.name === "exclGroup"
        ? "exclGroup"
        : (ui?.children[0]?.name ?? "Unknown"),
    };
    const caption = textOf(xfaChild(node, "caption"));
    if (caption) entry.caption = caption;
    const tooltip = textOf(xfaChild(xfaChild(node, "assist") ?? node, "toolTip"));
    if (tooltip) entry.tooltip = tooltip;
    const value = xfaChild(node, "value");
    const defaultValue = value
      ? textOf(value.children[0] ?? value)
      : undefined;
    if (defaultValue) entry.defaultValue = defaultValue;
    const options: string[] = [];
    const saveValues: string[] = [];
    const pushOption = (list: string[], text: string): void => {
      if (list.length >= PDF_FORM_MAX_OPTIONS) {
        if (!optionsTruncated) {
          warnings.push(`XFA 模板字段选项超过 ${PDF_FORM_MAX_OPTIONS} 个，其余未列`);
          optionsTruncated = true;
        }
        return;
      }
      list.push(bounded(text));
    };
    for (const items of node.children.filter((c) => c.name === "items")) {
      const target = items.attrs["save"] === "1" ? saveValues : options;
      for (const item of items.children) pushOption(target, xfaNodeText(item));
    }
    if (node.name === "exclGroup") {
      for (const kid of node.children.filter((c) => c.name === "field")) {
        const kidName = kid.attrs["name"]?.trim();
        if (kidName) pushOption(options, kidName);
        const kidCaption = textOf(xfaChild(kid, "caption"));
        if (kidCaption) pushOption(saveValues, kidCaption);
      }
    }
    if (options.length) entry.options = options;
    if (saveValues.length) entry.saveValues = saveValues;
    if (node.attrs["access"]) entry.access = bounded(node.attrs["access"]);
    if (node.attrs["presence"]) entry.presence = bounded(node.attrs["presence"]);
    const bind = xfaChild(node, "bind");
    const binding = bind?.attrs["match"] ?? bind?.attrs["ref"];
    if (binding) entry.dataBinding = bounded(binding);
    const occur = xfaChild(node, "occur");
    if (occur && (occur.attrs["min"] !== undefined || occur.attrs["max"] !== undefined)) {
      entry.occur = `${occur.attrs["min"] ?? "?"}..${occur.attrs["max"] ?? "?"}`;
    }
    const formatPicture = textOf(xfaChild(xfaChild(node, "format") ?? node, "picture"));
    if (formatPicture) entry.formatPicture = formatPicture;
    const validate = xfaChild(node, "validate");
    if (validate) {
      const rules: string[] = [];
      for (const key of ["nullTest", "formatTest", "scriptTest"]) {
        const v = validate.attrs[key];
        if (v) rules.push(`${key}=${bounded(v)}`);
      }
      if (validate.attrs["nullTest"] === "error"
        || validate.attrs["nullTest"] === "warning") {
        entry.required = true;
      }
      const picture = textOf(xfaChild(validate, "picture"));
      if (picture) rules.push(`picture=${picture}`);
      const message = textOf(xfaChild(validate, "message"));
      if (message) rules.push(`message=${message}`);
      if (xfaChild(validate, "script")) rules.push("validateScript");
      if (rules.length) entry.validation = rules;
    }
    return entry;
  };
  const pushScript = (
    owner: string, kind: PdfXfaScript["kind"],
    script: XfaNode | undefined, activity?: string,
  ): void => {
    if (scripts.length >= PDF_XFA_MAX_FIELDS) {
      if (!scriptsTruncated) {
        warnings.push(`XFA template 脚本超过 ${PDF_XFA_MAX_FIELDS} 个，其余未列`);
        scriptsTruncated = true;
      }
      return;
    }
    const raw = script ? xfaNodeText(script) : "";
    const entry: PdfXfaScript = { owner, kind, textLength: raw.length };
    if (activity) entry.activity = bounded(activity);
    if (script?.attrs["name"]) entry.name = bounded(script.attrs["name"]);
    if (script?.attrs["contentType"]) entry.contentType = bounded(script.attrs["contentType"]);
    if (script?.attrs["ref"]) entry.ref = bounded(script.attrs["ref"]);
    if (raw) entry.text = bounded(raw);
    scripts.push(entry);
  };
  // 第 220 批：节点直属 event/calculate/validate/script 只列不执行。
  const collectScripts = (node: XfaNode, owner: string): void => {
    for (const child of node.children) {
      if (child.name === "event") {
        pushScript(owner, "event", xfaChild(child, "script"),
          child.attrs["activity"] ?? "（未明示）");
      } else if (child.name === "calculate") {
        pushScript(owner, "calculate", xfaChild(child, "script"));
      } else if (child.name === "validate") {
        const script = xfaChild(child, "script");
        if (script) pushScript(owner, "validate", script);
      } else if (child.name === "script") {
        pushScript(owner, "script", child);
      } else if (child.name === "variables") {
        for (const v of child.children) {
          if (v.name === "script") pushScript(owner, "script", v);
        }
      }
    }
  };
  const walk = (node: XfaNode, path: string, depth: number): void => {
    if (depth > PDF_XFA_MAX_DEPTH) return;
    for (const child of node.children) {
      if (child.name === "field" || child.name === "exclGroup") {
        collectScripts(child,
          path ? `${path}.${child.attrs["name"]?.trim() || "（无名）"}`
            : (child.attrs["name"]?.trim() || "（无名）"));
        if (fields.length >= PDF_XFA_MAX_FIELDS) {
          if (!truncated) {
            warnings.push(`XFA 模板字段超过 ${PDF_XFA_MAX_FIELDS} 个，其余未列`);
            truncated = true;
          }
          return;
        }
        const own = child.attrs["name"]?.trim();
        if (!own && !unnamedWarned) {
          warnings.push("XFA template 有字段无 name 属性，名称以（无名）列出");
          unnamedWarned = true;
        }
        const name = own || "（无名）";
        fields.push(build(child, path ? `${path}.${name}` : name));
      } else if (child.name !== "script" && child.name !== "event"
        && child.name !== "variables") {
        // subform/area 等容器递归；具名容器进路径。
        const own = (child.name === "subform" || child.name === "area")
          ? child.attrs["name"]?.trim()
          : undefined;
        const childPath = own ? (path ? `${path}.${own}` : own) : path;
        if (child.name === "subform") {
          if (subforms.length >= PDF_XFA_MAX_FIELDS) {
            if (!subformsTruncated) {
              warnings.push(`XFA template 子表单超过 ${PDF_XFA_MAX_FIELDS} 个，其余未列`);
              subformsTruncated = true;
            }
          } else {
            const entry: PdfXfaSubform = {
              name: childPath || "（无名）",
              fieldCount: child.children.filter(
                (c) => c.name === "field" || c.name === "exclGroup").length,
              subformCount: child.children.filter(
                (c) => c.name === "subform").length,
            };
            const occur = xfaChild(child, "occur");
            if (occur && (occur.attrs["min"] !== undefined
              || occur.attrs["max"] !== undefined)) {
              entry.occur = `${occur.attrs["min"] ?? "?"}..${occur.attrs["max"] ?? "?"}`;
            }
            if (child.attrs["layout"]) entry.layout = bounded(child.attrs["layout"]);
            if (child.attrs["access"]) entry.access = bounded(child.attrs["access"]);
            if (child.attrs["presence"]) entry.presence = bounded(child.attrs["presence"]);
            const bind = xfaChild(child, "bind");
            const binding = bind?.attrs["match"] ?? bind?.attrs["ref"];
            if (binding) entry.dataBinding = bounded(binding);
            subforms.push(entry);
          }
        }
        collectScripts(child, childPath || "（模板根）");
        walk(child, childPath, depth + 1);
      }
    }
  };
  collectScripts(template, "（模板根）");
  walk(template, "", 0);
  return {
    xfaTemplateFields: fields, xfaScripts: scripts,
    xfaSubforms: subforms, found: true,
  };
}

const PDF_XFA_KNOWN_PACKETS = new Set([
  "template", "datasets", "config", "localeSet", "connectionSet",
  "sourceSet", "stylesheet", "signature", "pdf",
]);

/** XFA 包流首个元素本地名（第 302 批，只扫包头不解析整包）：
 *  跳过 XML 声明/注释/DOCTYPE，认不出返回 undefined 不猜。 */
function xfaRootElement(stream: string): string | undefined {
  const xml = decodeXfaXml(stream);
  let i = 0;
  for (;;) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return undefined;
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) return undefined;
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) return undefined;
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) return undefined;
      i = end + 1;
      continue;
    }
    const m = /^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)/
      .exec(xml.slice(lt, lt + 200));
    if (!m) return undefined;
    const raw = m[1] as string;
    return raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
  }
}

function extractXfa(
  objects: Map<number, PdfObject>,
  xfa: PdfValue,
): {
  xfaFields: PdfXfaField[];
  xfaTemplateFields: PdfXfaTemplateField[];
  xfaScripts: PdfXfaScript[];
  xfaSubforms: PdfXfaSubform[];
  xfaPackets: PdfXfaPacket[];
  xfaStreamNums: Set<number>;
  warnings: string[];
  foundDatasets: boolean;
  foundTemplate: boolean;
} {
  const warnings: string[] = [];
  const xfaPackets: PdfXfaPacket[] = [];
  const xfaStreamNums = new Set<number>();
  const empty = {
    xfaFields: [] as PdfXfaField[],
    xfaTemplateFields: [] as PdfXfaTemplateField[],
    xfaScripts: [] as PdfXfaScript[],
    xfaSubforms: [] as PdfXfaSubform[],
    xfaPackets,
    xfaStreamNums,
    warnings,
    foundDatasets: false,
    foundTemplate: false,
  };
  const streamOf = (value: PdfValue | undefined, kind: "datasets" | "template"):
  string | undefined => {
    const zh = kind === "datasets" ? "数据集字段值" : "模板字段定义";
    if (value?.kind !== "ref") {
      warnings.push(kind === "datasets"
        ? "/XFA 数据集不是流引用，XFA 数据集字段值未读"
        : "/XFA 模板不是流引用，XFA 模板字段定义未读");
      return undefined;
    }
    const obj = objects.get(value.num);
    if (!obj) {
      warnings.push(`/XFA 引用的对象 ${value.num} 不存在，XFA ${zh}未读`);
      return undefined;
    }
    if (obj.stream === null) {
      warnings.push(`/XFA 对象 ${value.num} 无流数据（或解压失败），XFA ${zh}未读`);
      return undefined;
    }
    return obj.stream;
  };
  // 第 302 批：XFA 包清单（只列不解析其余包）；包流与流
  // 字典未识别键的嵌套流不是页面文本，收集供正文排除。
  // warnBad=false 时坏形状警告由 streamOf 出（datasets/
  // template 先到者与单流形态），不重复警告。
  const describePacket = (
    label: string,
    name: string | undefined,
    value: PdfValue,
    opts: { singleStream?: boolean; duplicate?: boolean; warnBad: boolean },
  ): PdfXfaPacket => {
    const entry: PdfXfaPacket = {};
    if (name !== undefined) entry.name = name;
    if (opts.singleStream) entry.singleStream = true;
    if (opts.duplicate) entry.duplicate = true;
    if (value.kind !== "ref") {
      if (opts.warnBad) {
        warnings.push(`${label}不是流引用，该包只列名不解析不猜`);
      }
      return entry;
    }
    entry.objectNum = value.num;
    xfaStreamNums.add(value.num);
    const obj = objects.get(value.num);
    if (!obj) {
      if (opts.warnBad) {
        warnings.push(`${label}引用的对象 ${value.num} 不存在，该包未读不猜`);
      }
      return entry;
    }
    if (obj.stream === null) {
      if (opts.warnBad) {
        warnings.push(`${label}对象 ${value.num} 无流数据（或解压失败），该包未读不猜`);
      }
      return entry;
    }
    entry.bytes = obj.stream.length;
    const b0 = obj.stream.charCodeAt(0);
    const b1 = obj.stream.charCodeAt(1);
    const b2 = obj.stream.charCodeAt(2);
    if (b0 === 0xff && b1 === 0xfe) entry.bom = "utf-16le";
    else if (b0 === 0xfe && b1 === 0xff) entry.bom = "utf-16be";
    else if (b0 === 0xef && b1 === 0xbb && b2 === 0xbf) entry.bom = "utf-8";
    const rootElement = xfaRootElement(obj.stream);
    if (rootElement !== undefined) {
      entry.rootElement = rootElement;
      if (name !== undefined && rootElement !== name) {
        warnings.push(
          `${label}根元素是 ${rootElement}、与包名对不上，原样列不猜`);
      }
    }
    const streamDict = parsePdfValue(obj.dict);
    if (streamDict?.kind === "dict") {
      const length = derefPdfValue(
        objects, streamDict.entries.get("Length"), new Set());
      if (length !== undefined) {
        if (length.kind === "number" && Number.isInteger(length.value)
          && length.value >= 0) entry.encodedBytes = length.value;
        else {
          warnings.push(`${label}流 /Length 不是非负整数，编码字节缺省不猜`);
        }
      }
      const filter = derefPdfValue(
        objects, streamDict.entries.get("Filter"), new Set());
      if (filter !== undefined) {
        const names: string[] = [];
        const items = filter.kind === "array" ? filter.items : [filter];
        for (const f of items) {
          const d = derefPdfValue(objects, f, new Set());
          if (d?.kind === "name") names.push(d.value);
        }
        if (names.length) entry.filters = names;
        else warnings.push(`${label}流 /Filter 形状认不出，过滤器缺省不猜`);
      }
      if (streamDict.entries.has("DecodeParms")
        || streamDict.entries.has("DP")) entry.hasDecodeParms = true;
      const known = new Set(["Length", "Filter", "DecodeParms", "DP"]);
      const custom: string[] = [];
      for (const [k, v] of streamDict.entries) {
        if (known.has(k)) continue;
        collectPrivateStreams(objects, v, 0, new Set(), xfaStreamNums);
        if (custom.length < 100) custom.push(k);
      }
      if (custom.length) entry.customKeys = custom;
    }
    return entry;
  };
  if (xfa.kind === "ref") {
    const stream = streamOf(xfa, "datasets");
    const entry = describePacket(
      "XFA 单流", undefined, xfa, { singleStream: true, warnBad: false });
    xfaPackets.push(entry);
    if (stream === undefined) return empty;
    const root = parseXfaXml(decodeXfaXml(stream), "XFA datasets", warnings);
    const docElement = root.children[0];
    if (docElement) {
      entry.rootElement = docElement.name;
      const childNames = docElement.children.map((c) => c.name);
      if (childNames.length > 100) {
        warnings.push("XFA 单流根元素直属子元素超过 100 个，其余未列");
      }
      if (childNames.length) entry.childElements = childNames.slice(0, 100);
    }
    const datasets = extractXfaDatasets(root, warnings);
    const template = extractXfaTemplate(root, warnings);
    return {
      xfaFields: datasets.xfaFields,
      xfaTemplateFields: template.xfaTemplateFields,
      xfaScripts: template.xfaScripts,
      xfaSubforms: template.xfaSubforms,
      xfaPackets,
      xfaStreamNums,
      warnings,
      foundDatasets: datasets.found,
      foundTemplate: template.found,
    };
  }
  if (xfa.kind === "array") {
    const packets = new Map<string, PdfValue>();
    const seenNames = new Set<string>();
    let packetsTruncated = false;
    for (let k = 0; k + 1 < xfa.items.length; k += 2) {
      const nameValue = xfa.items[k] as PdfValue;
      const value = xfa.items[k + 1] as PdfValue;
      const pair = k / 2 + 1;
      let name: string | undefined;
      let duplicate = false;
      if (nameValue.kind === "string") {
        name = nameValue.value;
        duplicate = seenNames.has(name);
        if (duplicate) {
          warnings.push(
            `XFA 包「${name}」重复出现，解析认先到者、后到者只列清单`);
        } else {
          seenNames.add(name);
          packets.set(name, value);
        }
        if (!PDF_XFA_KNOWN_PACKETS.has(name)) {
          warnings.push(`XFA 包「${name}」不是已知包名，原样列不解析`);
        }
      } else {
        warnings.push(
          `XFA 包数组第 ${pair} 对包名不是字符串，该包只列对象不解析不猜`);
      }
      if (xfaPackets.length >= PDF_XFA_MAX_PACKETS) {
        if (!packetsTruncated) {
          packetsTruncated = true;
          warnings.push(
            `XFA 包超过 ${PDF_XFA_MAX_PACKETS} 个，包清单已截断`);
        }
        if (value.kind === "ref") xfaStreamNums.add(value.num);
        continue;
      }
      const label = name !== undefined
        ? `XFA 包「${name}」` : `XFA 包数组第 ${pair} 对`;
      const warnBad = !((name === "datasets" || name === "template")
        && !duplicate);
      xfaPackets.push(describePacket(label, name, value, { duplicate, warnBad }));
    }
    if (xfa.items.length % 2 === 1) {
      warnings.push("XFA 包数组条目数为奇数，最后一项无配对流，未列不猜");
    }
    let xfaFields: PdfXfaField[] = [];
    let xfaTemplateFields: PdfXfaTemplateField[] = [];
    let xfaScripts: PdfXfaScript[] = [];
    let xfaSubforms: PdfXfaSubform[] = [];
    let foundDatasets = false;
    let foundTemplate = false;
    const datasetsPacket = packets.get("datasets");
    if (datasetsPacket === undefined) {
      warnings.push("/XFA 包数组无 datasets 包，XFA 数据集字段值未读");
    } else {
      const stream = streamOf(datasetsPacket, "datasets");
      if (stream !== undefined) {
        const r = extractXfaDatasets(
          parseXfaXml(decodeXfaXml(stream), "XFA datasets", warnings), warnings);
        xfaFields = r.xfaFields;
        foundDatasets = r.found;
      }
    }
    const templatePacket = packets.get("template");
    if (templatePacket === undefined) {
      warnings.push("/XFA 包数组无 template 包，XFA 模板字段定义未读");
    } else {
      const stream = streamOf(templatePacket, "template");
      if (stream !== undefined) {
        const r = extractXfaTemplate(
          parseXfaXml(decodeXfaXml(stream), "XFA template", warnings), warnings);
        xfaTemplateFields = r.xfaTemplateFields;
        xfaScripts = r.xfaScripts;
        xfaSubforms = r.xfaSubforms;
        foundTemplate = r.found;
      }
    }
    return {
      xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms,
      xfaPackets, xfaStreamNums,
      warnings, foundDatasets, foundTemplate,
    };
  }
  warnings.push("/XFA 既不是流引用也不是包数组，XFA 数据集字段值未读");
  return empty;
}

const PDF_METADATA_MAX_TEXT = 2000;
const PDF_METADATA_MAX_CUSTOM = 100;
const PDF_METADATA_MAX_LIST = 100;

/** PDF 日期 D:YYYYMMDDHHmmSS±HH'mm' 规范化为 ISO 式串；
 *  部分精度（只到年/月/日…）保留到该精度；形状/范围不合
 *  原样返回不猜。 */
function normalizePdfDate(raw: string): string {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(Z|[+-]\d{2}'\d{2}')?$/
    .exec(raw.trim());
  if (!m) return raw;
  const [, y, mo, d, h, mi, sec, tz] = m as unknown as
    [string, string, string?, string?, string?, string?, string?, string?];
  const inRange = (v: string | undefined, lo: number, hi: number): boolean =>
    v === undefined || (Number(v) >= lo && Number(v) <= hi);
  if (!inRange(mo, 1, 12) || !inRange(d, 1, 31) || !inRange(h, 0, 23)
    || !inRange(mi, 0, 59) || !inRange(sec, 0, 60)) return raw;
  let out = y;
  if (mo) out += `-${mo}`;
  if (d) out += `-${d}`;
  if (h) out += `T${h}:${mi ?? "00"}:${sec ?? "00"}`;
  if (tz === "Z") out += "Z";
  else if (tz) out += `${tz.slice(0, 3)}:${tz.slice(4, 6)}`;
  return out;
}

/**
 * 第 221 批：文档元数据（只读）。Info 字典认 trailer /Info
 * 对象；无 xref 定位时认含 ≥2 个已知键且无 /Type 的字典
 * （已知键最多者胜、并列明示不猜）。已知字段全列
 * （Title/Author/Subject/Keywords/Creator/Producer/
 * CreationDate/ModDate/Trapped，值认字符串/名字/间接引用，
 * 日期规范化），其余字符串条目进 custom（上限 100）。
 * Catalog→/Metadata XMP 流另行解析（dc/pdf/xmp 常用字段，
 * rdf Alt/Seq/Bag 清单与 Description 属性两种形态都认），
 * 与 Info 分开列、不合并猜测哪处为准；引用缺失/无流/
 * Subtype 非 XML/结构损坏明示。文本有界截断明示。
 */
function extractDocumentMetadata(
  objects: Map<number, PdfObject>,
  infoRef: number | undefined,
): {
  metadata: PdfDocumentMetadata;
  metadataSources: PdfMetadataSource[];
  metadataStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const metadata: PdfDocumentMetadata = {};
  // 第 303 批：元数据来源清单（只列不应用）；XMP 流与
  // 未读条目/未识别键的嵌套流不是页面文本，收集供正文
  // 抽取排除（此前 XMP 流未排除，含 Tj 字样会冒充正文）。
  const metadataSources: PdfMetadataSource[] = [];
  const metadataStreamNums = new Set<number>();
  let textTruncated = false;
  const bounded = (value: string): string => {
    const v = value.trim();
    if (v.length <= PDF_METADATA_MAX_TEXT) return v;
    if (!textTruncated) {
      warnings.push(`文档元数据文本超过 ${PDF_METADATA_MAX_TEXT} 字已截断`);
      textTruncated = true;
    }
    return v.slice(0, PDF_METADATA_MAX_TEXT);
  };
  const known: Array<[string, keyof PdfDocumentMetadata, boolean]> = [
    ["Title", "title", false], ["Author", "author", false],
    ["Subject", "subject", false], ["Keywords", "keywords", false],
    ["Creator", "creator", false], ["Producer", "producer", false],
    ["CreationDate", "creationDate", true],
    ["ModDate", "modificationDate", true], ["Trapped", "trapped", false],
  ];
  let infoDict: Map<string, PdfValue> | undefined;
  let infoObjectNum: number | undefined;
  let infoSource: "trailer" | "fallback" | undefined;
  if (infoRef !== undefined) {
    infoObjectNum = infoRef;
    infoSource = "trailer";
    const obj = objects.get(infoRef);
    if (!obj) warnings.push(`trailer /Info 对象 ${infoRef} 不存在，Info 元数据未读`);
    else {
      const parsed = parsePdfValue(obj.dict);
      if (parsed?.kind === "dict") infoDict = parsed.entries;
      else warnings.push("trailer /Info 对象不是字典，Info 元数据未读");
    }
  } else {
    let best: { num: number; entries: Map<string, PdfValue>; hits: number }
      | undefined;
    let tied = false;
    for (const obj of objects.values()) {
      if (/\/Type\s*\//.test(obj.dict)) continue;
      const parsed = parsePdfValue(obj.dict);
      if (parsed?.kind !== "dict") continue;
      const hits = known.filter(([k]) => parsed.entries.has(k)).length;
      if (hits < 2) continue;
      if (!best || hits > best.hits) {
        best = { num: obj.num, entries: parsed.entries, hits };
        tied = false;
      } else if (hits === best.hits) tied = true;
    }
    if (best && tied) warnings.push("多个字典像 Info 元数据且已知键数并列，Info 元数据不猜");
    else if (best) {
      infoDict = best.entries;
      infoObjectNum = best.num;
      infoSource = "fallback";
    }
  }
  if (infoSource !== undefined) {
    const entry: PdfMetadataSource = {
      kind: "info", source: infoSource,
    };
    if (infoObjectNum !== undefined) entry.objectNum = infoObjectNum;
    metadataSources.push(entry);
    if (infoDict) {
      const knownKeys = new Set(known.map(([k]) => k));
      entry.fieldCount = infoDict.size;
      entry.knownFieldCount = known
        .filter(([k]) => infoDict?.has(k)).length;
      const customKeys: string[] = [];
      const unreadKeys: string[] = [];
      for (const [key, raw] of infoDict) {
        if (!knownKeys.has(key) && customKeys.length < 100) {
          customKeys.push(key);
        }
        const v = derefPdfValue(objects, raw, new Set());
        if (v?.kind !== "string" && v?.kind !== "name") {
          // 第 303 批：非字符串/名字条目此前静默丢弃，
          // 现只列键名明示未读，嵌套流排除正文。
          if (unreadKeys.length < 100) unreadKeys.push(key);
          collectPrivateStreams(objects, raw, 0, new Set(),
            metadataStreamNums);
        }
      }
      if (customKeys.length) entry.customKeys = customKeys;
      if (unreadKeys.length) entry.unreadKeys = unreadKeys;
    }
  }
  if (infoDict) {
    const knownKeys = new Set(known.map(([k]) => k));
    for (const [key, field, isDate] of known) {
      const v = derefPdfValue(objects, infoDict.get(key), new Set());
      if (v?.kind === "string" || v?.kind === "name") {
        const text = bounded(isDate ? normalizePdfDate(v.value) : v.value);
        if (text) (metadata as Record<string, unknown>)[field] = text;
      }
    }
    const custom: Record<string, string> = {};
    let customTruncated = false;
    for (const [key, raw] of infoDict) {
      if (knownKeys.has(key)) continue;
      const v = derefPdfValue(objects, raw, new Set());
      if (v?.kind !== "string" && v?.kind !== "name") continue;
      if (Object.keys(custom).length >= PDF_METADATA_MAX_CUSTOM) {
        if (!customTruncated) {
          warnings.push(`Info 自定义元数据超过 ${PDF_METADATA_MAX_CUSTOM} 条，其余未列`);
          customTruncated = true;
        }
        continue;
      }
      const text = bounded(v.value);
      if (text) custom[key] = text;
    }
    if (Object.keys(custom).length) metadata.custom = custom;
  }
  // XMP：Catalog→/Metadata 流。第 303 批另列来源清单：
  // 流对象号/类型/字节/过滤器/未识别键只列不应用，
  // 内嵌字典/非流引用此前整批不可见，现明示不解析；
  // XMP 流与未识别键嵌套流排除正文抽取。
  let metadataRaw: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const parsed = parsePdfValue(obj.dict);
    if (parsed?.kind !== "dict") continue;
    const raw = parsed.entries.get("Metadata");
    if (raw !== undefined) { metadataRaw = raw; break; }
  }
  if (metadataRaw !== undefined && metadataRaw.kind !== "ref") {
    const entry: PdfMetadataSource = { kind: "xmp" };
    if (metadataRaw.kind === "dict") entry.inline = true;
    metadataSources.push(entry);
    collectPrivateStreams(objects, metadataRaw, 0, new Set(),
      metadataStreamNums);
    warnings.push("Catalog /Metadata 不是流引用，XMP 元数据未读不猜");
  }
  const metadataRef = metadataRaw?.kind === "ref"
    ? metadataRaw.num : undefined;
  if (metadataRef !== undefined) {
    const entry: PdfMetadataSource = {
      kind: "xmp", objectNum: metadataRef,
    };
    metadataSources.push(entry);
    metadataStreamNums.add(metadataRef);
    const obj = objects.get(metadataRef);
    let subtype: string | undefined;
    if (obj) {
      if (obj.stream !== null) {
        entry.bytes = obj.stream.length;
        const b0 = obj.stream.charCodeAt(0);
        const b1 = obj.stream.charCodeAt(1);
        const b2 = obj.stream.charCodeAt(2);
        if (b0 === 0xff && b1 === 0xfe) entry.bom = "utf-16le";
        else if (b0 === 0xfe && b1 === 0xff) entry.bom = "utf-16be";
        else if (b0 === 0xef && b1 === 0xbb && b2 === 0xbf) {
          entry.bom = "utf-8";
        }
        const rootElement = xfaRootElement(obj.stream);
        if (rootElement !== undefined) entry.rootElement = rootElement;
      }
      const streamDict = parsePdfValue(obj.dict);
      if (streamDict?.kind === "dict") {
        const type = derefPdfValue(
          objects, streamDict.entries.get("Type"), new Set());
        if (type?.kind === "name") {
          entry.type = type.value;
          if (type.value !== "Metadata") {
            warnings.push(
              "Catalog /Metadata 流 /Type 不是 Metadata，原样列不猜");
          }
        } else if (streamDict.entries.has("Type")) {
          warnings.push(
            "Catalog /Metadata 流 /Type 不是名字，类型缺省不猜");
        }
        const sub = derefPdfValue(
          objects, streamDict.entries.get("Subtype"), new Set());
        if (sub?.kind === "name") {
          subtype = sub.value;
          entry.subtype = sub.value;
        } else if (streamDict.entries.has("Subtype")) {
          warnings.push(
            "Catalog /Metadata 流 /Subtype 不是名字，子类型缺省不猜");
        }
        const length = derefPdfValue(
          objects, streamDict.entries.get("Length"), new Set());
        if (length !== undefined) {
          if (length.kind === "number"
            && Number.isInteger(length.value) && length.value >= 0) {
            entry.encodedBytes = length.value;
          } else {
            warnings.push(
              "Catalog /Metadata 流 /Length 不是非负整数，编码字节缺省不猜");
          }
        }
        const filter = derefPdfValue(
          objects, streamDict.entries.get("Filter"), new Set());
        if (filter !== undefined) {
          const names: string[] = [];
          const items = filter.kind === "array" ? filter.items : [filter];
          for (const f of items) {
            const d = derefPdfValue(objects, f, new Set());
            if (d?.kind === "name") names.push(d.value);
          }
          if (names.length) entry.filters = names;
          else {
            warnings.push(
              "Catalog /Metadata 流 /Filter 形状认不出，过滤器缺省不猜");
          }
        }
        if (streamDict.entries.has("DecodeParms")
          || streamDict.entries.has("DP")) entry.hasDecodeParms = true;
        const knownStreamKeys = new Set([
          "Length", "Filter", "DecodeParms", "DP", "Type", "Subtype",
        ]);
        const custom: string[] = [];
        for (const [k, v] of streamDict.entries) {
          if (knownStreamKeys.has(k)) continue;
          collectPrivateStreams(objects, v, 0, new Set(),
            metadataStreamNums);
          if (custom.length < 100) custom.push(k);
        }
        if (custom.length) entry.customKeys = custom;
      }
    }
    if (!obj) warnings.push(`Catalog /Metadata 对象 ${metadataRef} 不存在，XMP 元数据未读`);
    else if (obj.stream === null) {
      warnings.push(`Catalog /Metadata 对象 ${metadataRef} 无流数据（或解压失败），XMP 元数据未读`);
    } else if (subtype !== undefined && subtype !== "XML") {
      warnings.push("Catalog /Metadata 流 /Subtype 不是 XML，XMP 元数据未读");
    } else {
      const root = parseXfaXml(decodeXfaXml(obj.stream), "XMP 元数据", warnings);
      const xmp: PdfXmpMetadata = {};
      const scalar = (field: keyof PdfXmpMetadata, value: string): void => {
        if (xmp[field] === undefined && value.trim()) {
          (xmp as Record<string, unknown>)[field] = bounded(value);
        }
      };
      const list = (field: keyof PdfXmpMetadata, values: string[]): void => {
        if (xmp[field] !== undefined) return;
        const items = values.map((v) => bounded(v)).filter(Boolean);
        if (!items.length) return;
        if (items.length > PDF_METADATA_MAX_LIST) {
          warnings.push(`XMP ${field} 超过 ${PDF_METADATA_MAX_LIST} 条，其余未列`);
        }
        (xmp as Record<string, unknown>)[field] =
          items.slice(0, PDF_METADATA_MAX_LIST);
      };
      // 第 224 批：其余命名空间常用字段按本地名映射
      // （解析剥前缀，本地名在常用命名空间间不冲突；
      // source/Source、date/DateCreated 大小写区分）。
      const scalarMap: Record<string, keyof PdfXmpMetadata> = {
        title: "title", description: "description",
        Keywords: "keywords", Producer: "producer",
        CreatorTool: "creatorTool", CreateDate: "createDate",
        ModifyDate: "modifyDate", MetadataDate: "metadataDate",
        format: "format", rights: "rights", identifier: "identifier",
        source: "source", coverage: "coverage",
        Label: "label", Rating: "rating", Nickname: "nickname",
        Marked: "marked", UsageTerms: "usageTerms",
        WebStatement: "webStatement", Certificate: "certificate",
        DocumentID: "documentId", InstanceID: "instanceId",
        OriginalDocumentID: "originalDocumentId",
        VersionID: "versionId", RenditionClass: "renditionClass",
        PDFVersion: "pdfVersion", Trapped: "trapped",
        Credit: "credit", Headline: "headline",
        CaptionWriter: "captionWriter", Instructions: "instructions",
        TransmissionReference: "transmissionReference",
        AuthorsPosition: "authorsPosition", City: "city",
        State: "state", Country: "country", DateCreated: "dateCreated",
      };
      const listMap: Record<string, keyof PdfXmpMetadata> = {
        creator: "creators", subject: "subjects",
        language: "languages", type: "types", date: "dates",
        publisher: "publishers", contributor: "contributors",
        relation: "relations", Owner: "owners",
      };
      const custom: Record<string, string | string[]> = {};
      const structs: Record<string,
        Record<string, string> | Array<Record<string, string>>> = {};
      let customWarned = false;
      const addCustom = (name: string, values: string[]): void => {
        if (name in custom || name in structs) return;
        const items = values.map((v) => bounded(v)).filter(Boolean);
        if (!items.length) return;
        if (Object.keys(custom).length >= PDF_METADATA_MAX_CUSTOM) {
          if (!customWarned) {
            warnings.push(
              `XMP 其余命名空间条目超过 ${PDF_METADATA_MAX_CUSTOM} 条，其余未列`);
            customWarned = true;
          }
          return;
        }
        custom[name] = items.length === 1
          ? (items[0] as string)
          : items.slice(0, PDF_METADATA_MAX_LIST);
      };
      // rdf 结构属性不是元数据条目，不进 custom/struct 字段。
      const rdfAttrs = new Set([
        "about", "aboutEach", "bagID", "ID", "nodeID", "parseType",
        "resource", "datatype", "li", "lang",
      ]);
      const liTexts = (node: XfaNode): string[] => {
        const bag = node.children.find((c) =>
          c.name === "Alt" || c.name === "Seq" || c.name === "Bag");
        return bag
          ? bag.children
            // struct 型 li（子元素为字段）无单一文本值，不拼。
            .filter((c) => c.name === "li" && c.children.length === 0)
            .map((c) => xfaNodeText(c))
          : [xfaNodeText(node)];
      };
      // 第 225 批：结构型条目字段级展开。struct 形态认
      // parseType="Resource" 的子元素字段、内嵌
      // rdf:Description（属性+子元素）与 li 属性形态；
      // 嵌套 struct 以「字段.子字段」展平（深度 2），
      // 清单型字段（Alt/Seq/Bag）以顿号连接，空结构不列。
      const structFields = (
        node: XfaNode, depth = 0,
      ): Record<string, string> => {
        const out: Record<string, string> = {};
        const put = (key: string, value: string): void => {
          const v = bounded(value);
          if (v && !(key in out)) out[key] = v;
        };
        const inner = node.children.length === 1
          && node.children[0]?.name === "Description"
          ? (node.children[0] as XfaNode) : node;
        for (const [attr, value] of Object.entries(inner.attrs)) {
          if (!rdfAttrs.has(attr)) put(attr, value);
        }
        for (const child of inner.children) {
          const isList = child.children.length > 0 && child.children.every(
            (c) => c.name === "Alt" || c.name === "Seq" || c.name === "Bag");
          if (isList || child.children.length === 0) {
            put(child.name, liTexts(child).filter((t) => t.trim()).join("、"));
          } else if (depth < 2) {
            for (const [k, v] of Object.entries(structFields(child, depth + 1))) {
              put(`${child.name}.${k}`, v);
            }
          }
        }
        return out;
      };
      const structList = (
        field: "history" | "versions" | "ingredients",
        label: string, node: XfaNode,
      ): void => {
        if (xmp[field] !== undefined) return;
        const bag = node.children.find((c) =>
          c.name === "Alt" || c.name === "Seq" || c.name === "Bag");
        const items = (bag ? bag.children.filter((c) => c.name === "li") : [])
          .map((li) => structFields(li))
          .filter((e) => Object.keys(e).length > 0);
        if (!items.length) return;
        if (items.length > PDF_METADATA_MAX_LIST) {
          warnings.push(`XMP ${label} 超过 ${PDF_METADATA_MAX_LIST} 条，其余未列`);
        }
        xmp[field] = items.slice(0, PDF_METADATA_MAX_LIST);
      };
      const structOne = (
        field: "derivedFrom" | "managedFrom", node: XfaNode,
      ): void => {
        if (xmp[field] !== undefined) return;
        const entry = structFields(node);
        if (Object.keys(entry).length) xmp[field] = entry;
      };
      // 第 226 批：其余 struct 型条目通用展开。清单 struct
      // 须 Bag/Seq/Alt 的 li 全为 struct 形态（子字段或
      // 非 rdf 属性），混有纯文本 li 时不猜、维持 custom；
      // 单 struct 认子字段/内嵌 Description，或无文本的
      // 纯属性形态（带文本又带属性维持 custom 不丢文本）。
      let structsWarned = false;
      const addStruct = (
        name: string,
        value: Record<string, string> | Array<Record<string, string>>,
      ): void => {
        if (name in structs || name in custom) return;
        if (Object.keys(structs).length >= PDF_METADATA_MAX_CUSTOM) {
          if (!structsWarned) {
            warnings.push(
              `XMP 其余结构型条目超过 ${PDF_METADATA_MAX_CUSTOM} 条，其余未列`);
            structsWarned = true;
          }
          return;
        }
        structs[name] = value;
      };
      const isStructNode = (node: XfaNode): boolean =>
        node.children.length > 0
        || Object.keys(node.attrs).some((a) => !rdfAttrs.has(a));
      const genericStruct = (child: XfaNode): boolean => {
        const bag = child.children.find((c) =>
          c.name === "Alt" || c.name === "Seq" || c.name === "Bag");
        if (bag && child.children.length === 1) {
          const lis = bag.children.filter((c) => c.name === "li");
          if (!lis.length || !lis.every(isStructNode)) return false;
          const items = lis.map((li) => structFields(li))
            .filter((e) => Object.keys(e).length > 0);
          if (!items.length) return true;
          if (items.length > PDF_METADATA_MAX_LIST) {
            warnings.push(
              `XMP ${child.name} 超过 ${PDF_METADATA_MAX_LIST} 条，其余未列`);
          }
          addStruct(child.name, items.slice(0, PDF_METADATA_MAX_LIST));
          return true;
        }
        if (child.children.length > 0
          && !child.children.every((c) =>
            c.name === "Alt" || c.name === "Seq" || c.name === "Bag")) {
          const entry = structFields(child);
          if (Object.keys(entry).length) addStruct(child.name, entry);
          return true;
        }
        if (child.children.length === 0 && isStructNode(child)
          && !xfaNodeText(child).trim()) {
          const entry = structFields(child);
          if (Object.keys(entry).length) addStruct(child.name, entry);
          return true;
        }
        return false;
      };
      const descriptions: XfaNode[] = [];
      const collect = (node: XfaNode): void => {
        // 顶层 Description 收集后不再深入：结构型条目内嵌的
        // Description 是字段值不是文档元数据（第 224 批）。
        if (node.name === "Description") { descriptions.push(node); return; }
        for (const c of node.children) collect(c);
      };
      collect(root);
      if (!descriptions.length) {
        warnings.push("XMP 流中未找到 rdf:Description，XMP 元数据未读");
      }
      for (const desc of descriptions) {
        for (const [attr, value] of Object.entries(desc.attrs)) {
          const field = scalarMap[attr];
          if (field) scalar(field, value);
          else if (!rdfAttrs.has(attr)) addCustom(attr, [value]);
        }
        for (const child of desc.children) {
          const scalarField = scalarMap[child.name];
          const listField = listMap[child.name];
          if (scalarField) scalar(scalarField, liTexts(child)[0] ?? "");
          else if (listField) list(listField, liTexts(child));
          else if (child.name === "History") structList("history", "History", child);
          else if (child.name === "Versions") structList("versions", "Versions", child);
          else if (child.name === "Ingredients") {
            structList("ingredients", "Ingredients", child);
          } else if (child.name === "DerivedFrom") structOne("derivedFrom", child);
          else if (child.name === "ManagedFrom") structOne("managedFrom", child);
          else if (!genericStruct(child)
            && child.children.every((c) =>
              c.name === "Alt" || c.name === "Seq" || c.name === "Bag")) {
            // 纯文本条目进 custom；结构型条目已在
            // genericStruct 展开，不拼子文本冒充。
            addCustom(child.name, liTexts(child));
          }
        }
      }
      if (Object.keys(structs).length) xmp.structs = structs;
      if (Object.keys(custom).length) xmp.custom = custom;
      if (Object.keys(xmp).length) metadata.xmp = xmp;
    }
  }
  return { metadata, metadataSources, metadataStreamNums, warnings };
}

const PDF_ATTACHMENT_MAX = 1000;
const PDF_ATTACHMENT_MAX_TEXT = 2000;

/**
 * 第 222 批：内嵌附件清单（只读列明，绝不打开/导出附件
 * 内容）。来源：Catalog→/Names→/EmbeddedFiles 名字树
 * （/Names 键值对 + /Kids 递归，同 215 批口径）、Catalog
 * /AF 关联文件数组（与名字树同一 filespec 对象去重），
 * 第 223 批再并入各页 FileAttachment 批注的 /FS filespec
 * （条目带批注所在页，同一 filespec 已在清单时补记页号
 * 不重复列；批注 /Contents 在 filespec 无 /Desc 时作说明）。
 * filespec 读 /UF（优先）//F 文件名、/Desc、/AFRelationship；
 * /EF 内嵌流读 /Subtype（MIME）、/Params 的 Size/日期/
 * CheckSum，Size 缺失取解压后流长。无 /EF 明示未内嵌
 * （只有外部引用），内嵌流对象缺失/无流数据明示；成环/
 * 超深/超上限/引用缺失明示截断。返回内嵌流对象号集，
 * 供正文抽取排除（附件内容不是页面文本）。
 */
function extractAttachments(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  collectionSchema: PdfCollectionField[] = [],
): { attachments: PdfAttachment[]; embeddedStreamNums: Set<number>; warnings: string[] } {
  const warnings: string[] = [];
  const attachments: PdfAttachment[] = [];
  const embeddedStreamNums = new Set<number>();
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) { catalog = parsePdfValue(obj.dict); break; }
  }
  let truncated = false;
  let textTruncated = false;
  const bounded = (value: string): string => {
    const v = value.trim();
    if (v.length <= PDF_ATTACHMENT_MAX_TEXT) return v;
    if (!textTruncated) {
      warnings.push(`附件文本超过 ${PDF_ATTACHMENT_MAX_TEXT} 字已截断`);
      textTruncated = true;
    }
    return v.slice(0, PDF_ATTACHMENT_MAX_TEXT);
  };
  const textOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "string" || v?.kind === "name" ? bounded(v.value) || undefined : undefined;
  };
  const seenFilespecs = new Map<number, PdfAttachment | undefined>();
  const addFilespec = (
    name: string, spec: PdfValue, page?: number, fallbackDescription?: string,
  ): void => {
    if (spec.kind === "ref" && seenFilespecs.has(spec.num)) {
      // 同一 filespec 已列（名字树//AF 先到）：批注来源只补页号/说明，不重复列。
      const existing = seenFilespecs.get(spec.num);
      if (existing && page !== undefined && existing.page === undefined) existing.page = page;
      if (existing && fallbackDescription && !existing.description) {
        existing.description = fallbackDescription;
      }
      return;
    }
    if (attachments.length >= PDF_ATTACHMENT_MAX) {
      if (!truncated) {
        warnings.push(`附件超过 ${PDF_ATTACHMENT_MAX} 个，其余未列`);
        truncated = true;
      }
      return;
    }
    if (spec.kind === "ref") {
      seenFilespecs.set(spec.num, undefined);
      if (!objects.has(spec.num)) {
        warnings.push(`附件 filespec 对象 ${spec.num} 不存在，该附件跳过`);
        return;
      }
    }
    const dict = derefPdfValue(objects, spec, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`附件 ${name || "（无名）"} 的 filespec 不是字典，该附件跳过`);
      return;
    }
    const fileName = textOf(dict.entries.get("UF")) ?? textOf(dict.entries.get("F"));
    const entry: PdfAttachment = { name: bounded(name) || fileName || "（无名）", embedded: false };
    if (spec.kind === "ref") seenFilespecs.set(spec.num, entry);
    if (page !== undefined) entry.page = page;
    if (fileName) entry.fileName = fileName;
    const description = textOf(dict.entries.get("Desc")) ?? fallbackDescription;
    if (description) entry.description = description;
    const relationship = textOf(dict.entries.get("AFRelationship"));
    if (relationship) entry.relationship = relationship;
    // 第 288 批：filespec 细节（只列不打开）：对象号/内嵌
    // 标记、/Type 原样（非 Filespec 明示警告）、未识别键
    // 只列名不列值（嵌套流排除正文，厂商流不冒充文本）。
    const specDetail: PdfAttachmentSpec = {};
    if (spec.kind === "ref") specDetail.objectNum = spec.num;
    else specDetail.inline = true;
    const specType = derefPdfValue(objects, dict.entries.get("Type"), new Set());
    if (specType !== undefined) {
      if (specType.kind === "name") {
        specDetail.type = specType.value;
        if (specType.value !== "Filespec") {
          warnings.push(`附件 ${entry.name} 的 filespec /Type 是 `
            + `/${specType.value}（应为 /Filespec），原样列不改写`);
        }
      } else {
        warnings.push(`附件 ${entry.name} 的 filespec /Type 不是名字，该字段缺省不猜`);
      }
    }
    const specKnown = new Set(
      ["Type", "F", "UF", "Desc", "AFRelationship", "CI", "EF"]);
    const specCustom: string[] = [];
    for (const [key, raw] of dict.entries) {
      if (specKnown.has(key)) continue;
      collectPrivateStreams(objects, raw, 0, new Set(), embeddedStreamNums);
      if (specCustom.length < 100) specCustom.push(key);
    }
    if (specCustom.length) specDetail.customKeys = specCustom;
    entry.spec = specDetail;
    // 第 248 批：作品集条目 /CI 字段值并入附件条目（只列
    // 不打开条目）。值认字符串/数字/名字/布尔，字典形态认
    // /V 值 + /P 前缀；日期型字段按 Schema /Type 规范化；
    // 字段不在 Schema 明示警告仍原样列，形状不合跳过不猜。
    if (dict.entries.has("CI")) {
      const ci = derefPdfValue(objects, dict.entries.get("CI"), new Set());
      if (ci?.kind !== "dict") {
        warnings.push(`附件 ${entry.name} 的 /CI 不是字典，作品集字段值未读`);
      } else {
        const schemaTypes = new Map(collectionSchema.map((f) => [f.name, f.type]));
        const item: Record<string, string> = {};
        let ciTruncated = false;
        for (const [field, raw] of ci.entries) {
          if (Object.keys(item).length >= PDF_COLLECTION_MAX_FIELDS) {
            if (!ciTruncated) {
              warnings.push(`附件 ${entry.name} 的 /CI 字段超过 `
                + `${PDF_COLLECTION_MAX_FIELDS} 个，其余未列`);
              ciTruncated = true;
            }
            break;
          }
          let value = derefPdfValue(objects, raw, new Set());
          let prefix = "";
          if (value?.kind === "dict") {
            const p = derefPdfValue(objects, value.entries.get("P"), new Set());
            if (p?.kind === "string" || p?.kind === "name") prefix = p.value;
            value = derefPdfValue(objects, value.entries.get("V"), new Set());
          }
          let text: string | undefined;
          if (value?.kind === "string" || value?.kind === "name") {
            text = bounded(value.value);
          } else if (value?.kind === "number" && Number.isFinite(value.value)) {
            text = String(value.value);
          } else if (value?.kind === "word"
            && (value.value === "true" || value.value === "false")) {
            text = value.value;
          }
          if (text === undefined) {
            warnings.push(`附件 ${entry.name} 的 /CI 字段 ${field} 形状不合，已跳过不猜`);
            continue;
          }
          const fieldType = schemaTypes.get(field);
          if (collectionSchema.length > 0 && fieldType === undefined) {
            warnings.push(`附件 ${entry.name} 的 /CI 字段 ${field} 不在 `
              + "Collection Schema 中，原样列不改写");
          }
          if (fieldType === "D" || fieldType === "ModDate"
            || fieldType === "CreationDate") {
            text = normalizePdfDate(text);
          }
          item[field] = bounded(prefix + text);
        }
        if (Object.keys(item).length > 0) entry.collectionItem = item;
      }
    }
    const ef = derefPdfValue(objects, dict.entries.get("EF"), new Set());
    if (ef?.kind !== "dict") {
      warnings.push(`附件 ${entry.name} 无 /EF 内嵌流（只有外部文件引用），未内嵌`);
      attachments.push(entry);
      return;
    }
    // 第 288 批：/EF 双流逐条列（此前只读 /UF 优先的
    // 一条，另一条不可见且未排除正文）；两条都登记排除，
    // 顶层 MIME/Size/日期/CheckSum 仍取 /UF 优先、缺失
    // 时回退 /F，只列不打开。/EF 未识别键只列名不列值。
    const efCustom: string[] = [];
    for (const [key, raw] of ef.entries) {
      if (key === "F" || key === "UF") continue;
      collectPrivateStreams(objects, raw, 0, new Set(), embeddedStreamNums);
      if (efCustom.length < 100) efCustom.push(key);
    }
    if (efCustom.length) specDetail.efCustomKeys = efCustom;
    const streams: PdfAttachmentStream[] = [];
    let chosen: PdfObject | undefined;
    for (const key of ["F", "UF"] as const) {
      const raw = ef.entries.get(key);
      if (raw === undefined) continue;
      if (raw.kind !== "ref") {
        warnings.push(`附件 ${entry.name} 的 /EF /${key} 不是流引用，该条未读不猜`);
        continue;
      }
      embeddedStreamNums.add(raw.num);
      const item: PdfAttachmentStream = { key, objectNum: raw.num };
      streams.push(item);
      const obj = objects.get(raw.num);
      if (!obj) {
        warnings.push(`附件 ${entry.name} 的内嵌流对象 ${raw.num} 不存在，该条未内嵌`);
        continue;
      }
      if (key === "UF" || chosen === undefined) chosen = obj;
      const streamDict = parsePdfValue(obj.dict);
      if (streamDict?.kind !== "dict") continue;
      const length = derefPdfValue(objects, streamDict.entries.get("Length"), new Set());
      if (length !== undefined) {
        if (length.kind === "number" && Number.isInteger(length.value)
          && length.value >= 0) item.encodedBytes = length.value;
        else {
          warnings.push(`附件 ${entry.name} 的 /EF /${key} 流 /Length `
            + "不是非负整数，编码字节缺省不猜");
        }
      }
      const filter = derefPdfValue(objects, streamDict.entries.get("Filter"), new Set());
      if (filter !== undefined) {
        const names: string[] = [];
        const items = filter.kind === "array" ? filter.items : [filter];
        for (const f of items) {
          const d = derefPdfValue(objects, f, new Set());
          if (d?.kind === "name") names.push(d.value);
        }
        if (names.length) item.filters = names;
        else {
          warnings.push(`附件 ${entry.name} 的 /EF /${key} 流 /Filter `
            + "形状认不出，过滤器缺省不猜");
        }
      }
      if (streamDict.entries.has("DecodeParms")
        || streamDict.entries.has("DP")) item.hasDecodeParms = true;
      const mime = textOf(streamDict.entries.get("Subtype"));
      if (mime) item.mimeType = mime;
      const paramsRaw = streamDict.entries.get("Params");
      if (paramsRaw !== undefined) {
        const params = derefPdfValue(objects, paramsRaw, new Set());
        if (params?.kind === "dict") {
          const known = new Set(["Size", "CreationDate", "ModDate", "CheckSum"]);
          const custom = [...params.entries.keys()]
            .filter((k) => !known.has(k)).slice(0, 100);
          if (custom.length) item.paramsCustomKeys = custom;
        } else {
          warnings.push(`附件 ${entry.name} 的 /EF /${key} 流 /Params `
            + "不是字典，参数未读不猜");
        }
      }
      const streamKnown = new Set(
        ["Type", "Subtype", "Params", "Length", "Filter", "DecodeParms", "DP"]);
      const streamCustom: string[] = [];
      for (const [k, v] of streamDict.entries) {
        if (streamKnown.has(k)) continue;
        collectPrivateStreams(objects, v, 0, new Set(), embeddedStreamNums);
        if (streamCustom.length < 100) streamCustom.push(k);
      }
      if (streamCustom.length) item.customKeys = streamCustom;
    }
    if (streams.length) specDetail.streams = streams;
    if (!chosen) {
      if (!streams.length) {
        warnings.push(`附件 ${entry.name} 的 /EF 无内嵌流引用，未内嵌`);
      }
      attachments.push(entry);
      return;
    }
    entry.embedded = true;
    const streamObj = chosen;
    const streamDict = parsePdfValue(streamObj.dict);
    if (streamDict?.kind === "dict") {
      const mime = textOf(streamDict.entries.get("Subtype"));
      if (mime) entry.mimeType = mime;
      const params = derefPdfValue(objects, streamDict.entries.get("Params"), new Set());
      if (params?.kind === "dict") {
        const size = derefPdfValue(objects, params.entries.get("Size"), new Set());
        if (size?.kind === "number" && Number.isFinite(size.value) && size.value >= 0) {
          entry.size = size.value;
        }
        const created = textOf(params.entries.get("CreationDate"));
        if (created) entry.creationDate = normalizePdfDate(created);
        const modified = textOf(params.entries.get("ModDate"));
        if (modified) entry.modificationDate = normalizePdfDate(modified);
        const checksum = derefPdfValue(objects, params.entries.get("CheckSum"), new Set());
        if (checksum?.kind === "string" && checksum.value) {
          entry.checksum = [...checksum.value]
            .map((c) => (c.charCodeAt(0) & 0xff).toString(16).padStart(2, "0")).join("");
        }
      }
    }
    if (streamObj.stream === null) {
      warnings.push(`附件 ${entry.name} 的内嵌流无流数据（或解压失败），内容未读`);
    } else if (entry.size === undefined) {
      entry.size = streamObj.stream.length;
    }
    attachments.push(entry);
  };
  const namesDict = catalog?.kind === "dict"
    ? derefPdfValue(objects, catalog.entries.get("Names"), new Set()) : undefined;
  const treeRoot = namesDict?.kind === "dict" ? namesDict.entries.get("EmbeddedFiles") : undefined;
  const visited = new Set<number>();
  const walkTree = (node: PdfValue | undefined, depth: number): void => {
    if (node === undefined) return;
    if (depth > PDF_DEST_MAX_DEPTH) {
      warnings.push("附件名字树深度超过 32，更深节点未读");
      return;
    }
    if (node.kind === "ref") {
      if (visited.has(node.num)) {
        warnings.push(`附件名字树节点 ${node.num} 重复出现（成环或共享），只读一次`);
        return;
      }
      visited.add(node.num);
      if (!objects.has(node.num)) {
        warnings.push(`附件名字树节点对象 ${node.num} 不存在，该节点跳过`);
        return;
      }
    }
    const dict = derefPdfValue(objects, node, new Set());
    if (dict?.kind !== "dict") {
      warnings.push("附件名字树节点不是字典，该节点跳过");
      return;
    }
    const pairs = derefPdfValue(objects, dict.entries.get("Names"), new Set());
    if (pairs?.kind === "array") {
      for (let k = 0; k + 1 < pairs.items.length; k += 2) {
        const key = pairs.items[k];
        const val = pairs.items[k + 1];
        if (key?.kind === "string" && val) addFilespec(key.value, val);
      }
    }
    const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
    if (kids?.kind === "array") for (const kid of kids.items) walkTree(kid, depth + 1);
  };
  walkTree(treeRoot, 0);
  const af = catalog?.kind === "dict"
    ? derefPdfValue(objects, catalog.entries.get("AF"), new Set()) : undefined;
  if (af?.kind === "array") {
    for (const item of af.items) addFilespec("", item);
  } else if (af !== undefined) {
    warnings.push("Catalog /AF 不是数组，关联文件未读");
  }
  // 第 223 批：FileAttachment 批注 /FS 并入清单（同 216 批页序口径）。
  if (pageNums.length === 0) {
    if ([...objects.values()].some((o) => /\/Subtype\s*\/FileAttachment\b/.test(o.dict))) {
      warnings.push("无可用页树，FileAttachment 批注附件页属不明未读");
    }
  } else {
    const seenAnnots = new Set<number>();
    for (const [pageIdx, pageNum] of pageNums.entries()) {
      const pageObj = objects.get(pageNum);
      const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
      if (pageDict?.kind !== "dict") continue;
      const annots = derefPdfValue(objects, pageDict.entries.get("Annots"), new Set());
      if (annots?.kind !== "array") continue;
      for (const item of annots.items) {
        if (item.kind === "ref") {
          if (seenAnnots.has(item.num) || !objects.has(item.num)) continue;
          seenAnnots.add(item.num);
        }
        const dict = derefPdfValue(objects, item, new Set());
        if (dict?.kind !== "dict") continue;
        const subtype = derefPdfValue(objects, dict.entries.get("Subtype"), new Set());
        if (subtype?.kind !== "name" || subtype.value !== "FileAttachment") continue;
        const fs = dict.entries.get("FS");
        if (fs === undefined) {
          warnings.push(`第 ${pageIdx + 1} 页 FileAttachment 批注无 /FS，该附件跳过`);
          continue;
        }
        addFilespec("", fs, pageIdx + 1, textOf(dict.entries.get("Contents")));
      }
    }
  }
  return { attachments, embeddedStreamNums, warnings };
}

/**
 * 第 217 批：AcroForm 表单字段（只读，不填表不提交）。
 * Catalog→/AcroForm→/Fields 递归：/T 拼全名，/FT//V//DV//Ff
 * 向下继承，只列终端字段（无 /T 子字段者）；无 /T 的 Kids
 * 按 Widget 批注处理、/P 换算所在页（合并字段+Widget 的
 * 字典认自身 /P）。/Opt 选项、/TU 提示、/Ff 只读/必填/
 * 不导出位明示；含 /XFA 另读 datasets 数据集字段值与
 * template 模板字段定义（第 218/219 批 extractXfa）并
 * 明示列表可能不完整。成环/
 * 超深/超上限/引用缺失/非数组明示截断，不猜。
 */
function extractFormFields(
  objects: Map<number, PdfObject>,
  pageNums: number[],
): {
  formFields: PdfFormField[];
  formFieldNodes: PdfFormFieldNode[];
  formStreamNums: Set<number>;
  acroForm?: PdfAcroFormSettings;
  xfaFields: PdfXfaField[];
  xfaTemplateFields: PdfXfaTemplateField[];
  xfaScripts: PdfXfaScript[];
  xfaSubforms: PdfXfaSubform[];
  xfaPackets: PdfXfaPacket[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const formFields: PdfFormField[] = [];
  const formFieldNodes: PdfFormFieldNode[] = [];
  const formStreamNums = new Set<number>();
  const xfaFields: PdfXfaField[] = [];
  const xfaTemplateFields: PdfXfaTemplateField[] = [];
  const xfaScripts: PdfXfaScript[] = [];
  const xfaSubforms: PdfXfaSubform[] = [];
  const xfaPackets: PdfXfaPacket[] = [];
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) { catalog = parsePdfValue(obj.dict); break; }
  }
  if (catalog?.kind !== "dict") return { formFields, formFieldNodes, formStreamNums, xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms, xfaPackets, warnings };
  const acroRaw = catalog.entries.get("AcroForm");
  const acro = derefPdfValue(objects, acroRaw, new Set());
  if (acro === undefined) {
    if (acroRaw !== undefined) {
      warnings.push("/AcroForm 引用缺失，表单字段未读不猜");
    }
    return { formFields, formFieldNodes, formStreamNums, xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms, xfaPackets, warnings };
  }
  if (acro.kind !== "dict") {
    warnings.push("/AcroForm 不是字典，表单字段未读");
    return { formFields, formFieldNodes, formStreamNums, xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms, xfaPackets, warnings };
  }
  // 第 257 批：AcroForm 文档级设置与字段外观/约束。
  let textTruncated = false;
  const bounded = (text: string): string => {
    if (text.length > PDF_FORM_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`表单字段文本超过 ${PDF_FORM_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return text.slice(0, PDF_FORM_MAX_TEXT);
    }
    return text;
  };
  const scalarText = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind === "string" || v?.kind === "name") return bounded(v.value);
    if (v?.kind === "number" && Number.isFinite(v.value)) return String(v.value);
    if (v?.kind === "array") {
      const parts: string[] = [];
      for (const item of v.items) {
        const s = scalarText(item);
        if (s !== undefined) parts.push(s);
      }
      return parts.length ? bounded(parts.join(", ")) : undefined;
    }
    return undefined;
  };
  const stringText = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "string" && v.value ? bounded(v.value) : undefined;
  };
  const quaddingOf = (value: PdfValue | undefined, where: string): number | undefined => {
    if (value === undefined) return undefined;
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind === "number" && (v.value === 0 || v.value === 1 || v.value === 2)) {
      return v.value;
    }
    warnings.push(`${where} /Q 不是 0/1/2，对齐未列不猜`);
    return undefined;
  };
  const acroForm: PdfAcroFormSettings = acroRaw?.kind === "ref"
    ? { objectNum: acroRaw.num } : { inline: true };
  // 第 307 批：/Fields 对象与顶层计数、/SigFlags 解码。
  const fieldsRaw = acro.entries.get("Fields");
  if (fieldsRaw?.kind === "ref") acroForm.fieldsObjectNum = fieldsRaw.num;
  const fieldsValue = derefPdfValue(objects, fieldsRaw, new Set());
  if (fieldsValue?.kind === "array") {
    acroForm.fieldsCount = fieldsValue.items.length;
  }
  if (acro.entries.has("SigFlags")) {
    const sigFlags = derefPdfValue(
      objects, acro.entries.get("SigFlags"), new Set());
    if (sigFlags?.kind === "number" && Number.isInteger(sigFlags.value)) {
      acroForm.sigFlags = sigFlags.value;
      const decoded: string[] = [];
      if ((sigFlags.value & 1) !== 0) decoded.push("containsSignatures");
      if ((sigFlags.value & 2) !== 0) decoded.push("appendOnly");
      if (decoded.length) acroForm.sigFlagsDecoded = decoded;
      const unknownBits = sigFlags.value & ~3;
      if (unknownBits !== 0) {
        warnings.push(
          `/AcroForm /SigFlags 含未知位 ${unknownBits}，原样列不解码`);
      }
    } else {
      warnings.push("/AcroForm /SigFlags 不是整数，未列不猜");
    }
  }
  const needApp = derefPdfValue(objects, acro.entries.get("NeedAppearances"), new Set());
  if (needApp !== undefined) {
    if (needApp.kind === "word" && (needApp.value === "true" || needApp.value === "false")) {
      acroForm.needAppearances = needApp.value === "true";
    } else warnings.push("/AcroForm /NeedAppearances 不是布尔，未列不猜");
  }
  const acroDa = stringText(acro.entries.get("DA"));
  if (acroDa) acroForm.defaultAppearance = acroDa;
  else if (acro.entries.has("DA")) warnings.push("/AcroForm /DA 不是字符串，默认外观未列不猜");
  const acroQ = quaddingOf(acro.entries.get("Q"), "/AcroForm");
  if (acroQ !== undefined) acroForm.quadding = acroQ;
  // 第 307 批：/CO 原始条数先列（/Fields 缺失时也不丢，
  // 字段名顺序仍在字段走完后解析）。
  const coValue = derefPdfValue(objects, acro.entries.get("CO"), new Set());
  if (coValue?.kind === "array") {
    acroForm.calculationOrderCount = coValue.items.length;
  }
  const drRaw = acro.entries.get("DR");
  const dr = derefPdfValue(objects, drRaw, new Set());
  if (drRaw !== undefined) {
    if (drRaw.kind === "ref") acroForm.defaultResourcesObjectNum = drRaw.num;
    else if (dr?.kind === "dict") acroForm.defaultResourcesInline = true;
    if (dr?.kind !== "dict") {
      warnings.push(dr === undefined
        ? "/AcroForm /DR 引用缺失，默认资源未列不猜"
        : "/AcroForm /DR 不是字典，默认资源未列不猜");
    } else {
      // 第 307 批：/DR 已知类别逐类计数与未识别键（只列名
      // 不列值，嵌套流排除正文）；字体名口径不变。
      const knownDrCategories = [
        "Font", "XObject", "ExtGState", "ColorSpace",
        "Pattern", "Shading", "Properties", "ProcSet",
      ];
      const categories: { category: string; count: number }[] = [];
      for (const category of knownDrCategories) {
        if (!dr.entries.has(category)) continue;
        const value = derefPdfValue(
          objects, dr.entries.get(category), new Set());
        if (value?.kind === "dict") {
          categories.push({ category, count: value.entries.size });
        } else if (value?.kind === "array") {
          categories.push({ category, count: value.items.length });
        } else {
          warnings.push(
            `/AcroForm /DR /${category} 不是字典或数组，条目数未列不猜`);
        }
      }
      if (categories.length) acroForm.defaultResourceCategories = categories;
      const drCustom = [...dr.entries.keys()]
        .filter((k) => !knownDrCategories.includes(k));
      for (const key of drCustom) {
        collectPrivateStreams(
          objects, dr.entries.get(key), 0, new Set(), formStreamNums);
      }
      if (drCustom.length) {
        if (drCustom.length > 100) {
          warnings.push("AcroForm /DR 未识别键超过 100 个，其余未列");
        }
        acroForm.defaultResourceCustomKeys = drCustom.slice(0, 100);
      }
      const drFonts = derefPdfValue(objects, dr.entries.get("Font"), new Set());
      if (drFonts?.kind === "dict") {
        const names = [...drFonts.entries.keys()];
        if (names.length > 100) {
          warnings.push("AcroForm /DR 字体超过 100 个，其余未列");
        }
        if (names.length) acroForm.defaultResourceFonts = names.slice(0, 100);
      } else warnings.push("/AcroForm /DR 无字体字典，默认资源字体未列不猜");
    }
  }
  const knownAcroKeys = new Set([
    "Fields", "XFA", "SigFlags", "NeedAppearances", "DA", "Q", "CO", "DR",
  ]);
  const customKeys = [...acro.entries.keys()].filter((k) => !knownAcroKeys.has(k));
  // 第 307 批：未识别键嵌套流排除正文抽取（厂商流不冒充页面文本）。
  for (const key of customKeys) {
    collectPrivateStreams(
      objects, acro.entries.get(key), 0, new Set(), formStreamNums);
  }
  if (customKeys.length) {
    if (customKeys.length > 100) warnings.push("AcroForm 未识别键超过 100 个，其余未列");
    acroForm.customKeys = customKeys.slice(0, 100);
  }
  // 第 218/219 批：XFA datasets+template 先读（/Fields 缺失/坏时也不丢）。
  const xfa = acro.entries.get("XFA");
  if (xfa !== undefined) {
    // 第 307 批：/XFA 形态（单流/包数组）只列不解析。
    const xfaValue = derefPdfValue(objects, xfa, new Set());
    if (xfaValue?.kind === "array") {
      acroForm.xfaForm = "array";
      acroForm.xfaEntryCount = xfaValue.items.length;
    } else if (xfa.kind === "ref" && objects.get(xfa.num)?.stream !== null
      && objects.has(xfa.num)) {
      acroForm.xfaForm = "stream";
      acroForm.xfaObjectNum = xfa.num;
    } else {
      warnings.push("/AcroForm /XFA 不是单流引用或包数组，形态未列不猜");
    }
    const xfaResult = extractXfa(objects, xfa);
    xfaFields.push(...xfaResult.xfaFields);
    xfaTemplateFields.push(...xfaResult.xfaTemplateFields);
    xfaScripts.push(...xfaResult.xfaScripts);
    xfaSubforms.push(...xfaResult.xfaSubforms);
    xfaPackets.push(...xfaResult.xfaPackets);
    // 第 302 批：XFA 包流不是页面文本，并入正文排除集。
    for (const num of xfaResult.xfaStreamNums) formStreamNums.add(num);
    warnings.push(...xfaResult.warnings);
    const parts: string[] = [];
    if (xfaResult.foundDatasets) {
      parts.push(`datasets 数据集字段值已列入 xfaFields（${xfaFields.length} 个）`);
    }
    if (xfaResult.foundTemplate) {
      parts.push(`template 模板字段定义已列入 xfaTemplateFields（${xfaTemplateFields.length} 个）、脚本/事件 xfaScripts（${xfaScripts.length} 个，只列不执行）、动态子表单 xfaSubforms（${xfaSubforms.length} 个，只列不实例化）`);
    }
    warnings.push(parts.length
      ? `含 XFA 表单，${parts.join("，")}，AcroForm 字段列表可能不完整`
      : "含 XFA 表单，字段值可能只在 XFA 数据中，AcroForm 字段列表可能不完整");
  }
  const fields = fieldsValue;
  if (fields === undefined) {
    if (fieldsRaw !== undefined) {
      warnings.push("/AcroForm /Fields 引用缺失，表单字段未读不猜");
    }
    return { formFields, formFieldNodes, formStreamNums, acroForm, xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms, xfaPackets, warnings };
  }
  if (fields.kind !== "array") {
    warnings.push("/AcroForm /Fields 不是数组，表单字段未读");
    return { formFields, formFieldNodes, formStreamNums, acroForm, xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms, xfaPackets, warnings };
  }
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  const visited = new Set<number>();
  let truncated = false;
  let optionsTruncated = false;
  const fieldNameByObject = new Map<number, string>();
  interface Inherited {
    type?: string | undefined;
    value?: PdfValue | undefined;
    defaultValue?: PdfValue | undefined;
    flags?: number | undefined;
    defaultAppearance?: string | undefined;
    quadding?: number | undefined;
  }
  let nodesTruncated = false;
  const walk = (
    item: PdfValue,
    parentName: string,
    inherited: Inherited,
    depth: number,
    parentObjectNum?: number,
  ): void => {
    if (formFields.length >= PDF_FORM_MAX_FIELDS) {
      if (!truncated) {
        warnings.push(`表单字段超过 ${PDF_FORM_MAX_FIELDS} 个，其余未列`);
        truncated = true;
      }
      return;
    }
    if (depth > PDF_FORM_MAX_DEPTH) {
      warnings.push(`表单字段层级深度超过 ${PDF_FORM_MAX_DEPTH}，更深字段未列`);
      return;
    }
    if (item.kind === "ref") {
      if (visited.has(item.num)) {
        warnings.push(`表单字段对象 ${item.num} 重复出现（成环或共享），只列一次`);
        return;
      }
      visited.add(item.num);
      if (!objects.has(item.num)) {
        warnings.push(`表单字段对象 ${item.num} 不存在，该字段跳过`);
        return;
      }
    }
    const dict = derefPdfValue(objects, item, new Set());
    if (dict?.kind !== "dict") {
      warnings.push("有表单字段条目不是字典，该条跳过");
      return;
    }
    const partial = scalarText(dict.entries.get("T"));
    const name = partial ? (parentName ? `${parentName}.${partial}` : partial) : parentName;
    const typeValue = derefPdfValue(objects, dict.entries.get("FT"), new Set());
    const flagsValue = derefPdfValue(objects, dict.entries.get("Ff"), new Set());
    if (item.kind === "ref" && name) fieldNameByObject.set(item.num, name);
    const ownDa = stringText(dict.entries.get("DA"));
    if (!ownDa && dict.entries.has("DA")) {
      warnings.push(`表单字段 ${name || "（无名）"} /DA 不是字符串，默认外观未列不猜`);
    }
    const cur: Inherited = {
      type: typeValue?.kind === "name" && typeValue.value ? typeValue.value : inherited.type,
      value: dict.entries.get("V") ?? inherited.value,
      defaultValue: dict.entries.get("DV") ?? inherited.defaultValue,
      flags: flagsValue?.kind === "number" ? flagsValue.value : inherited.flags,
      defaultAppearance: ownDa ?? inherited.defaultAppearance,
      quadding: quaddingOf(dict.entries.get("Q"), `表单字段 ${name || "（无名）"}`)
        ?? inherited.quadding,
    };
    const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
    const subfields: PdfValue[] = [];
    let widgetCount = 0;
    const widgetPages = new Set<number>();
    const ownPage = dict.entries.get("P");
    if (ownPage?.kind === "ref" && pageIndex.has(ownPage.num)) {
      widgetPages.add(pageIndex.get(ownPage.num) as number);
    }
    if (kids !== undefined && kids.kind !== "array") {
      warnings.push(`表单字段 ${name || "（无名）"} 的 /Kids 不是数组，子字段未读`);
    } else if (kids?.kind === "array") {
      for (const kid of kids.items) {
        const kidDict = derefPdfValue(objects, kid, new Set());
        if (kidDict?.kind === "dict" && scalarText(kidDict.entries.get("T"))) {
          subfields.push(kid);
        } else if (kidDict?.kind === "dict") {
          widgetCount++;
          const p = kidDict.entries.get("P");
          if (p?.kind === "ref" && pageIndex.has(p.num)) {
            widgetPages.add(pageIndex.get(p.num) as number);
          }
        } else if (kid.kind === "ref" && !objects.has(kid.num)) {
          warnings.push(`表单字段对象 ${kid.num} 不存在，该字段跳过`);
        }
      }
    }
    // 第 289 批：字段树节点清单（先序，中间节点也列）。
    {
      const declaredParent = dict.entries.get("Parent");
      const declaredParentNum = declaredParent?.kind === "ref"
        ? declaredParent.num : undefined;
      if (declaredParent !== undefined && declaredParentNum === undefined) {
        warnings.push(`表单字段 ${name || "（无名）"} /Parent 不是引用，父对象未列不猜`);
      } else if (declaredParentNum !== undefined
        && parentObjectNum !== undefined
        && declaredParentNum !== parentObjectNum) {
        warnings.push(`表单字段 ${name || "（无名）"} /Parent 对象 ${declaredParentNum} 与实际树父对象 ${parentObjectNum} 不一致，原样列不改写`);
      }
      const knownNodeKeys = new Set([
        "T", "TU", "TM", "FT", "Parent", "Kids", "V", "DV", "Ff",
        "DA", "Q", "MaxLen", "Opt", "I", "TI", "Lock", "SV",
        "AA", "A", "Type", "Subtype", "Rect", "P", "AP", "AS",
        "BS", "Border", "MK", "F", "CA", "OC", "AF", "Lang",
        "RC", "ExData", "StructParent", "Contents", "NM", "M",
        "C", "IC", "H", "Name", "Open", "Popup", "IRT", "RT",
        "State", "StateModel", "BE", "QuadPoints", "DS", "CL",
        "RD", "OverlayText", "Repeat", "FixedPrint",
      ]);
      const custom = [...dict.entries.keys()]
        .filter((k) => !knownNodeKeys.has(k));
      for (const key of custom) {
        collectPrivateStreams(
          objects, dict.entries.get(key), 0, new Set(), formStreamNums);
      }
      if (custom.length > 100) {
        warnings.push(`表单字段 ${name || "（无名）"} 未识别键超过 100 个，其余未列`);
      }
      const subtype = derefPdfValue(objects, dict.entries.get("Subtype"), new Set());
      const node: PdfFormFieldNode = {
        name,
        depth,
        terminal: subfields.length === 0,
        kidsCount: kids?.kind === "array" ? kids.items.length : 0,
        subfieldCount: subfields.length,
        widgetCount,
      };
      if (partial) node.partialName = partial;
      if (item.kind === "ref") node.objectNum = item.num;
      else node.inline = true;
      const parentNum = declaredParentNum ?? parentObjectNum;
      if (parentNum !== undefined) node.parentObjectNum = parentNum;
      if (cur.type) {
        node.type = cur.type;
        if (!(typeValue?.kind === "name" && typeValue.value)) {
          node.typeInherited = true;
        }
      }
      if (subtype?.kind === "name" && subtype.value === "Widget") {
        node.widget = true;
      }
      if (widgetPages.size) {
        node.pages = [...widgetPages].sort((a, b) => a - b);
      }
      if (custom.length) node.customKeys = custom.slice(0, 100);
      if (formFieldNodes.length >= PDF_FORM_MAX_FIELDS) {
        if (!nodesTruncated) {
          warnings.push(`表单字段树节点超过 ${PDF_FORM_MAX_FIELDS} 个，其余未列`);
          nodesTruncated = true;
        }
      } else formFieldNodes.push(node);
    }
    if (subfields.length > 0) {
      for (const sub of subfields) {
        walk(sub, name, cur, depth + 1,
          item.kind === "ref" ? item.num : undefined);
      }
      return;
    }
    if (!name) warnings.push("有表单字段无 /T 字段名，名称留空");
    const entry: PdfFormField = { name, type: cur.type ?? "Unknown" };
    const value = scalarText(cur.value);
    if (value !== undefined && value !== "") entry.value = value;
    const defaultValue = scalarText(cur.defaultValue);
    if (defaultValue !== undefined && defaultValue !== "") entry.defaultValue = defaultValue;
    const tooltip = scalarText(dict.entries.get("TU"));
    if (tooltip) entry.tooltip = tooltip;
    if (cur.flags !== undefined) {
      if ((cur.flags & 1) !== 0) entry.readOnly = true;
      if ((cur.flags & 2) !== 0) entry.required = true;
      if ((cur.flags & 4) !== 0) entry.noExport = true;
    }
    const opt = derefPdfValue(objects, dict.entries.get("Opt"), new Set());
    if (opt?.kind === "array") {
      const options: string[] = [];
      for (const item2 of opt.items) {
        if (options.length >= PDF_FORM_MAX_OPTIONS) {
          if (!optionsTruncated) {
            warnings.push(`表单字段选项超过 ${PDF_FORM_MAX_OPTIONS} 个，其余未列`);
            optionsTruncated = true;
          }
          break;
        }
        const resolved = derefPdfValue(objects, item2, new Set());
        // [导出值 显示值] 取显示值，其余同标量口径。
        const text = resolved?.kind === "array"
          ? scalarText(resolved.items[1] ?? resolved.items[0])
          : scalarText(item2);
        if (text !== undefined) options.push(text);
      }
      if (options.length) entry.options = options;
    }
    if (widgetPages.size) entry.pages = [...widgetPages].sort((a, b) => a - b);
    const da = cur.defaultAppearance ?? acroForm.defaultAppearance;
    if (da) entry.defaultAppearance = da;
    const q = cur.quadding ?? acroForm.quadding;
    if (q !== undefined) entry.quadding = q;
    const maxLen = derefPdfValue(objects, dict.entries.get("MaxLen"), new Set());
    if (maxLen !== undefined) {
      if (maxLen.kind === "number" && Number.isInteger(maxLen.value) && maxLen.value > 0) {
        entry.maxLen = maxLen.value;
      } else warnings.push(`表单字段 ${name || "（无名）"} /MaxLen 不是正整数，未列不猜`);
    }
    const mappingName = stringText(dict.entries.get("TM"));
    if (mappingName) entry.mappingName = mappingName;
    if (cur.flags !== undefined) {
      const flagTable: Record<string, [number, string][]> = {
        Tx: [[4096, "multiline"], [8192, "password"], [1048576, "fileSelect"],
          [2097152, "doNotSpellCheck"], [4194304, "doNotScroll"],
          [8388608, "comb"], [16777216, "richText"]],
        Btn: [[16384, "noToggleToOff"], [32768, "radio"], [65536, "pushbutton"]],
        Ch: [[131072, "combo"], [262144, "edit"], [524288, "sort"],
          [2097152, "multiSelect"], [4194304, "doNotSpellCheck"]],
      };
      const decoded = (flagTable[entry.type] ?? [])
        .filter(([bit]) => ((cur.flags as number) & bit) !== 0)
        .map(([, label]) => label);
      if (decoded.length) entry.flags = decoded;
    }
    // 第 270 批：字段选中项与签名字段锁定/种子值（只列不应用）。
    const label = name || "（无名）";
    const nonNegInt = (v: PdfValue | undefined): number | undefined => {
      const d = derefPdfValue(objects, v, new Set());
      return d?.kind === "number" && Number.isInteger(d.value) && d.value >= 0
        ? d.value : undefined;
    };
    const nameText = (v: PdfValue | undefined): string | undefined => {
      const d = derefPdfValue(objects, v, new Set());
      return d?.kind === "name" && d.value ? d.value : undefined;
    };
    const stringList = (v: PdfValue | undefined, where: string): string[] | undefined => {
      const d = derefPdfValue(objects, v, new Set());
      if (d === undefined) return undefined;
      if (d.kind !== "array") {
        warnings.push(`${where} 不是数组，未列不猜`);
        return undefined;
      }
      const out: string[] = [];
      for (const item3 of d.items) {
        if (out.length >= 100) {
          warnings.push(`${where} 超过 100 条，其余未列`);
          break;
        }
        const s = stringText(item3);
        if (s) out.push(s);
        else warnings.push(`${where} 有条目不是字符串，该条跳过不猜`);
      }
      return out.length ? out : undefined;
    };
    const customOf = (d: Extract<PdfValue, { kind: "dict" }>, known: string[], where: string) => {
      const extra = [...d.entries.keys()].filter((k) => !known.includes(k));
      if (extra.length > 100) warnings.push(`${where} 未识别键超过 100 个，其余未列`);
      return extra.length ? extra.slice(0, 100) : undefined;
    };
    if (dict.entries.has("I")) {
      const raw = derefPdfValue(objects, dict.entries.get("I"), new Set());
      const items = raw?.kind === "array" ? raw.items : [dict.entries.get("I")];
      const indices: number[] = [];
      for (const item3 of items) {
        if (indices.length >= 100) {
          warnings.push(`表单字段 ${label} /I 超过 100 条，其余未列`);
          break;
        }
        const n = nonNegInt(item3);
        if (n !== undefined) indices.push(n);
        else warnings.push(`表单字段 ${label} /I 有条目不是非负整数，该条跳过不猜`);
      }
      if (indices.length) entry.selectedIndices = indices;
    }
    if (dict.entries.has("TI")) {
      const ti = nonNegInt(dict.entries.get("TI"));
      if (ti !== undefined) entry.topIndex = ti;
      else warnings.push(`表单字段 ${label} /TI 不是非负整数，未列不猜`);
    }
    if (dict.entries.has("Lock")) {
      const lock = derefPdfValue(objects, dict.entries.get("Lock"), new Set());
      if (lock?.kind !== "dict") {
        warnings.push(`表单字段 ${label} /Lock 不是字典，签名字段锁定未列不猜`);
      } else {
        const out: PdfSignatureFieldLock = {};
        const t = nameText(lock.entries.get("Type"));
        if (t) out.type = t;
        else if (lock.entries.has("Type")) {
          warnings.push(`表单字段 ${label} /Lock /Type 不是名字，未列不猜`);
        }
        const action = nameText(lock.entries.get("Action"));
        if (action) {
          out.action = action;
          if (!["All", "Include", "Exclude"].includes(action)) {
            warnings.push(`表单字段 ${label} /Lock /Action ${action} 未知，原样列不猜`);
          }
        } else if (lock.entries.has("Action")) {
          warnings.push(`表单字段 ${label} /Lock /Action 不是名字，未列不猜`);
        }
        const lockFields = stringList(lock.entries.get("Fields"),
          `表单字段 ${label} /Lock /Fields`);
        if (lockFields) out.fields = lockFields;
        const extra = customOf(lock, ["Type", "Action", "Fields"],
          `表单字段 ${label} /Lock`);
        if (extra) out.customKeys = extra;
        entry.signatureLock = out;
      }
    }
    if (dict.entries.has("SV")) {
      const sv = derefPdfValue(objects, dict.entries.get("SV"), new Set());
      if (sv?.kind !== "dict") {
        warnings.push(`表单字段 ${label} /SV 不是字典，签名种子值未列不猜`);
      } else {
        const out: PdfSignatureSeedValue = {};
        const t = nameText(sv.entries.get("Type"));
        if (t) out.type = t;
        else if (sv.entries.has("Type")) {
          warnings.push(`表单字段 ${label} /SV /Type 不是名字，未列不猜`);
        }
        for (const [key, prop] of [["Filter", "filter"], ["SubFilter", "subFilter"]] as const) {
          const v = nameText(sv.entries.get(key));
          if (v) out[prop] = v;
          else if (sv.entries.has(key)) {
            warnings.push(`表单字段 ${label} /SV /${key} 不是名字，未列不猜`);
          }
        }
        if (sv.entries.has("DigestMethod")) {
          const raw = derefPdfValue(objects, sv.entries.get("DigestMethod"), new Set());
          const items = raw?.kind === "array" ? raw.items : [sv.entries.get("DigestMethod")];
          const methods: string[] = [];
          for (const item3 of items) {
            if (methods.length >= 100) {
              warnings.push(`表单字段 ${label} /SV /DigestMethod 超过 100 条，其余未列`);
              break;
            }
            const m = nameText(item3);
            if (m) methods.push(m);
            else warnings.push(`表单字段 ${label} /SV /DigestMethod 有条目不是名字，该条跳过不猜`);
          }
          if (methods.length) out.digestMethods = methods;
        }
        const reasons = stringList(sv.entries.get("Reasons"),
          `表单字段 ${label} /SV /Reasons`);
        if (reasons) out.reasons = reasons;
        if (sv.entries.has("MDP")) {
          const mdp = derefPdfValue(objects, sv.entries.get("MDP"), new Set());
          const p = mdp?.kind === "dict"
            ? derefPdfValue(objects, mdp.entries.get("P"), new Set()) : undefined;
          if (p?.kind === "number" && Number.isInteger(p.value)) out.mdpPermission = p.value;
          else warnings.push(`表单字段 ${label} /SV /MDP /P 不是整数，未列不猜`);
        }
        if (sv.entries.has("Ff")) {
          const ff = derefPdfValue(objects, sv.entries.get("Ff"), new Set());
          if (ff?.kind === "number" && Number.isInteger(ff.value)) out.flags = ff.value;
          else warnings.push(`表单字段 ${label} /SV /Ff 不是整数，未列不猜`);
        }
        const extra = customOf(sv,
          ["Type", "Filter", "SubFilter", "DigestMethod", "Reasons", "MDP", "Ff"],
          `表单字段 ${label} /SV`);
        if (extra) out.customKeys = extra;
        entry.seedValue = out;
      }
    }
    formFields.push(entry);
  };
  for (const field of fields.items) walk(field, "", {}, 0);
  const co = derefPdfValue(objects, acro.entries.get("CO"), new Set());
  if (co !== undefined) {
    if (co.kind !== "array") {
      warnings.push("/AcroForm /CO 不是数组，计算顺序未列不猜");
    } else {
      acroForm.calculationOrderCount = co.items.length;
      const order: string[] = [];
      for (const item of co.items) {
        if (order.length >= 1000) {
          warnings.push("AcroForm /CO 计算顺序超过 1000 条，其余未列");
          break;
        }
        const fieldName = item.kind === "ref" ? fieldNameByObject.get(item.num) : undefined;
        if (fieldName) order.push(fieldName);
        else warnings.push("AcroForm /CO 有条目定位不到表单字段，该条跳过不猜");
      }
      if (order.length) acroForm.calculationOrder = order;
    }
  }
  return { formFields, formFieldNodes, formStreamNums, acroForm, xfaFields, xfaTemplateFields, xfaScripts, xfaSubforms, xfaPackets, warnings };
}

export const PDF_SIGNATURE_MAX_ENTRIES = 1000;
const PDF_SIGNATURE_MAX_TEXT = 2000;
const PDF_SIGNATURE_MAX_TRANSFORMS = 100;

/**
 * 第 238 批：数字签名清单（只读列明）。AcroForm /Fields
 * 递归找终端 Sig 字段（/FT、/V 向下继承，Widget 页号同
 * 表单字段口径），读签名字典 /Filter、/SubFilter、/Name、
 * /Reason、/Location、/ContactInfo、/M、/ByteRange、
 * /Reference 变换方法；/Contents 只报字节数、绝不导出
 * 签名值，密码学有效性不验证（列明不等于验真）。Catalog
 * /Perms /DocMDP 指向者标认证签名，DocTimeStamp/
 * ETSI.RFC3161 标时间戳；未挂字段的签名字典（/Type
 * Sig/DocTimeStamp 或 /ByteRange+/Contents+/Filter 齐备）
 * 附在末尾标 unattached。形状不合/引用缺失/超上限明示。
 */
function extractSignatures(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  fileLength: number,
): { signatures: PdfSignature[]; sigFlags?: number; warnings: string[] } {
  const warnings: string[] = [];
  const signatures: PdfSignature[] = [];
  const seenSigObjects = new Set<number>();
  let truncated = false;
  let textTruncated = false;
  const bounded = (text: string): string => {
    if (text.length > PDF_SIGNATURE_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`签名字段文本超过 ${PDF_SIGNATURE_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return text.slice(0, PDF_SIGNATURE_MAX_TEXT);
    }
    return text;
  };
  const scalar = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "string" && v.value ? bounded(v.value) : undefined;
  };
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "name" && v.value ? v.value : undefined;
  };
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) { catalog = parsePdfValue(obj.dict); break; }
  }
  let docMdpRef: number | undefined;
  if (catalog?.kind === "dict") {
    const perms = derefPdfValue(objects, catalog.entries.get("Perms"), new Set());
    if (perms?.kind === "dict") {
      const docMdp = perms.entries.get("DocMDP");
      if (docMdp?.kind === "ref") docMdpRef = docMdp.num;
    }
  }
  const buildEntry = (
    fieldName: string,
    value: PdfValue | undefined,
    pages: number[],
    unattached: boolean,
  ): void => {
    if (signatures.length >= PDF_SIGNATURE_MAX_ENTRIES) {
      if (!truncated) {
        warnings.push(`数字签名超过 ${PDF_SIGNATURE_MAX_ENTRIES} 个，其余未列`);
        truncated = true;
      }
      return;
    }
    const entry: PdfSignature = { fieldName, signed: false };
    if (pages.length) entry.pages = pages;
    if (unattached) entry.unattached = true;
    if (value?.kind === "ref") {
      entry.objectNum = value.num;
      seenSigObjects.add(value.num);
      if (!objects.has(value.num)) {
        warnings.push(`签名 ${fieldName || "（无名）"} 的 /V 对象 ${value.num} 不存在，按未签列`);
        signatures.push(entry);
        return;
      }
    }
    const dict = derefPdfValue(objects, value, new Set());
    if (dict === undefined) { signatures.push(entry); return; }
    if (dict.kind !== "dict") {
      warnings.push(`签名 ${fieldName || "（无名）"} 的 /V 不是字典，按未签列`);
      signatures.push(entry);
      return;
    }
    entry.signed = true;
    const sigType = nameOf(dict.entries.get("Type"));
    if (sigType) entry.sigType = sigType;
    const filter = nameOf(dict.entries.get("Filter"));
    if (filter) entry.filter = filter;
    const subFilter = nameOf(dict.entries.get("SubFilter"));
    if (subFilter) entry.subFilter = subFilter;
    const signerName = scalar(dict.entries.get("Name"));
    if (signerName) entry.signerName = signerName;
    const reason = scalar(dict.entries.get("Reason"));
    if (reason) entry.reason = reason;
    const location = scalar(dict.entries.get("Location"));
    if (location) entry.location = location;
    const contactInfo = scalar(dict.entries.get("ContactInfo"));
    if (contactInfo) entry.contactInfo = contactInfo;
    const date = scalar(dict.entries.get("M"));
    if (date) entry.signingDate = normalizePdfDate(date);
    const contents = derefPdfValue(objects, dict.entries.get("Contents"), new Set());
    if (contents !== undefined) {
      if (contents.kind === "string") entry.contentsBytes = contents.value.length;
      else warnings.push(`签名 ${fieldName || "（无名）"} 的 /Contents 不是字符串，字节数未列`);
    }
    const byteRange = derefPdfValue(objects, dict.entries.get("ByteRange"), new Set());
    if (byteRange !== undefined) {
      const nums = byteRange.kind === "array"
        ? byteRange.items.map((it) => derefPdfValue(objects, it, new Set()))
        : [];
      if (nums.length === 4 && nums.every(
        (it) => it?.kind === "number" && Number.isInteger(it.value) && it.value >= 0)) {
        entry.byteRange = nums.map((it) => (it as { value: number }).value);
        const [a, b, c, d] = entry.byteRange as [number, number, number, number];
        entry.coversWholeFile = a === 0 && c + d === fileLength && b <= c;
      } else {
        warnings.push(`签名 ${fieldName || "（无名）"} 的 /ByteRange 形状不合，未列`);
      }
    }
    // 第 273 批：处理器修订/认证属性/构建属性与引用细节
    // （只列不验证不应用；摘要值只报字节数不导出）。
    const label = `签名 ${fieldName || "（无名）"}`;
    const intOf = (value: PdfValue | undefined): number | undefined => {
      const v = derefPdfValue(objects, value, new Set());
      return v?.kind === "number" && Number.isInteger(v.value) ? v.value : undefined;
    };
    const customKeysOf = (
      d: { entries: Map<string, PdfValue> }, known: Set<string>,
    ): string[] | undefined => {
      const keys = [...d.entries.keys()].filter((k) => !known.has(k)).slice(0, 100);
      return keys.length ? keys : undefined;
    };
    if (dict.entries.has("R")) {
      const revision = intOf(dict.entries.get("R"));
      if (revision !== undefined) entry.handlerRevision = revision;
      else warnings.push(`${label} 的 /R 不是整数，处理器修订号未列`);
    }
    if (dict.entries.has("Prop_AuthTime")) {
      const authTime = derefPdfValue(objects, dict.entries.get("Prop_AuthTime"), new Set());
      if (authTime?.kind === "number" && Number.isFinite(authTime.value)
        && authTime.value >= 0) entry.authTime = authTime.value;
      else warnings.push(`${label} 的 /Prop_AuthTime 不是非负数，认证耗时未列`);
    }
    if (dict.entries.has("Prop_AuthType")) {
      const authType = intOf(dict.entries.get("Prop_AuthType"));
      if (authType === undefined) {
        warnings.push(`${label} 的 /Prop_AuthType 不是整数，认证方式未列`);
      } else {
        entry.authType = authType;
        if (authType < 0 || authType > 2) {
          warnings.push(`${label} 的 /Prop_AuthType ${authType} 未知，原样列不猜`);
        }
      }
    }
    if (dict.entries.has("Prop_Build")) {
      const build = derefPdfValue(objects, dict.entries.get("Prop_Build"), new Set());
      if (build?.kind !== "dict") {
        warnings.push(`${label} 的 /Prop_Build 不是字典，构建属性未列`);
      } else {
        const props: PdfSignatureBuildProperties = {};
        const parseBuildEntry = (
          key: "Filter" | "App",
        ): PdfSignatureBuildEntry | undefined => {
          if (!build.entries.has(key)) return undefined;
          const d = derefPdfValue(objects, build.entries.get(key), new Set());
          if (d?.kind !== "dict") {
            warnings.push(`${label} 的 /Prop_Build /${key} 不是字典，该项未列`);
            return undefined;
          }
          const item: PdfSignatureBuildEntry = {};
          const name = nameOf(d.entries.get("Name")) ?? scalar(d.entries.get("Name"));
          if (name) item.name = name;
          else if (d.entries.has("Name")) {
            warnings.push(`${label} 的 /Prop_Build /${key} /Name 形状不合，未列`);
          }
          if (d.entries.has("R")) {
            const revision = intOf(d.entries.get("R"));
            if (revision !== undefined) item.revision = revision;
            else warnings.push(`${label} 的 /Prop_Build /${key} /R 不是整数，未列`);
          }
          const date = scalar(d.entries.get("Date"));
          if (date) item.date = normalizePdfDate(date);
          else if (d.entries.has("Date")) {
            warnings.push(`${label} 的 /Prop_Build /${key} /Date 不是字符串，未列`);
          }
          if (key === "App") {
            const os = scalar(d.entries.get("OS")) ?? nameOf(d.entries.get("OS"));
            if (os) item.os = os;
            else if (d.entries.has("OS")) {
              warnings.push(`${label} 的 /Prop_Build /App /OS 形状不合，未列`);
            }
            if (d.entries.has("NonEFontNoWarn")) {
              const flag = derefPdfValue(
                objects, d.entries.get("NonEFontNoWarn"), new Set());
              if (flag?.kind === "word" && (flag.value === "true" || flag.value === "false")) {
                item.nonEmbeddedFontWarning = flag.value === "true";
              } else {
                warnings.push(`${label} 的 /Prop_Build /App /NonEFontNoWarn 不是布尔，未列`);
              }
            }
          }
          const itemCustom = customKeysOf(d, new Set(
            key === "App"
              ? ["Name", "R", "Date", "OS", "NonEFontNoWarn"]
              : ["Name", "R", "Date"]));
          if (itemCustom) item.customKeys = itemCustom;
          return item;
        };
        const buildFilter = parseBuildEntry("Filter");
        if (buildFilter) props.filter = buildFilter;
        const buildApp = parseBuildEntry("App");
        if (buildApp) props.app = buildApp;
        const buildCustom = customKeysOf(build, new Set(["Filter", "App"]));
        if (buildCustom) props.customKeys = buildCustom;
        entry.buildProperties = props;
      }
    }
    if (dict.entries.has("Reference")) {
      const reference = derefPdfValue(objects, dict.entries.get("Reference"), new Set());
      if (reference?.kind !== "array") {
        warnings.push(`${label} 的 /Reference 不是数组，变换引用未列`);
      } else {
        const methods: string[] = [];
        const references: PdfSignatureReference[] = [];
        let refTruncated = false;
        for (const item of reference.items) {
          if (references.length >= PDF_SIGNATURE_MAX_TRANSFORMS) {
            if (!refTruncated) {
              warnings.push(`${label} 的 /Reference 超过 `
                + `${PDF_SIGNATURE_MAX_TRANSFORMS} 条，其余未列`);
              refTruncated = true;
            }
            break;
          }
          const refDict = derefPdfValue(objects, item, new Set());
          if (refDict?.kind !== "dict") {
            warnings.push(`${label} 的 /Reference 有条目不是字典，该条跳过不猜`);
            continue;
          }
          const ref: PdfSignatureReference = {};
          const refType = nameOf(refDict.entries.get("Type"));
          if (refType) ref.type = refType;
          const method = nameOf(refDict.entries.get("TransformMethod"));
          if (method) { ref.transformMethod = method; methods.push(method); }
          else if (refDict.entries.has("TransformMethod")) {
            warnings.push(`${label} 的 /Reference /TransformMethod 不是名字，未列`);
          }
          const data = refDict.entries.get("Data");
          if (data !== undefined) {
            if (data.kind === "ref") ref.dataObjectNum = data.num;
            else warnings.push(`${label} 的 /Reference /Data 不是间接引用，对象号未列`);
          }
          const digestMethod = nameOf(refDict.entries.get("DigestMethod"));
          if (digestMethod) ref.digestMethod = digestMethod;
          else if (refDict.entries.has("DigestMethod")) {
            warnings.push(`${label} 的 /Reference /DigestMethod 不是名字，未列`);
          }
          if (refDict.entries.has("DigestValue")) {
            const digest = derefPdfValue(objects, refDict.entries.get("DigestValue"), new Set());
            if (digest?.kind === "string") ref.digestValueBytes = digest.value.length;
            else warnings.push(`${label} 的 /Reference /DigestValue 不是字符串，字节数未列`);
          }
          if (refDict.entries.has("DigestLocation")) {
            const loc = derefPdfValue(objects, refDict.entries.get("DigestLocation"), new Set());
            const nums = loc?.kind === "array"
              ? loc.items.map((it) => derefPdfValue(objects, it, new Set())) : [];
            if (nums.length === 2 && nums.every(
              (it) => it?.kind === "number" && Number.isInteger(it.value) && it.value >= 0)) {
              ref.digestLocation = nums.map((it) => (it as { value: number }).value);
            } else {
              warnings.push(`${label} 的 /Reference /DigestLocation 形状不合，未列`);
            }
          }
          if (refDict.entries.has("TransformParams")) {
            const params = derefPdfValue(
              objects, refDict.entries.get("TransformParams"), new Set());
            if (params?.kind !== "dict") {
              warnings.push(`${label} 的 /TransformParams 不是字典，变换参数未列`);
            } else {
              const tp: PdfSignatureTransformParams = {};
              const tpType = nameOf(params.entries.get("Type"));
              if (tpType) tp.type = tpType;
              const version = nameOf(params.entries.get("V"))
                ?? scalar(params.entries.get("V"));
              if (version) tp.version = version;
              else if (params.entries.has("V")) {
                const vNum = derefPdfValue(objects, params.entries.get("V"), new Set());
                if (vNum?.kind === "number" && Number.isFinite(vNum.value)) {
                  tp.version = String(vNum.value);
                } else warnings.push(`${label} 的 /TransformParams /V 形状不合，未列`);
              }
              if (params.entries.has("P")) {
                const level = intOf(params.entries.get("P"));
                if (level !== undefined) tp.permissionLevel = level;
                else warnings.push(`${label} 的 /TransformParams /P 不是整数，未列`);
              }
              const action = nameOf(params.entries.get("Action"));
              if (action) tp.action = action;
              else if (params.entries.has("Action")) {
                warnings.push(`${label} 的 /TransformParams /Action 不是名字，未列`);
              }
              if (params.entries.has("Fields")) {
                const fields = derefPdfValue(objects, params.entries.get("Fields"), new Set());
                if (fields?.kind !== "array") {
                  warnings.push(`${label} 的 /TransformParams /Fields 不是数组，未列`);
                } else {
                  const names: string[] = [];
                  for (const f of fields.items) {
                    if (names.length >= 100) {
                      warnings.push(`${label} 的 /TransformParams /Fields 超过 100 个，其余未列`);
                      break;
                    }
                    const name = scalar(f) ?? nameOf(f);
                    if (name) names.push(name);
                    else warnings.push(`${label} 的 /TransformParams /Fields 有条目形状不合，已跳过`);
                  }
                  if (names.length) tp.fields = names;
                }
              }
              const allowed: Record<string, string[]> = {};
              for (const key of ["Document", "Form", "Annots", "Signature", "EmbeddedFiles"]) {
                if (!params.entries.has(key)) continue;
                const arr = derefPdfValue(objects, params.entries.get(key), new Set());
                if (arr?.kind !== "array") {
                  warnings.push(`${label} 的 /TransformParams /${key} 不是数组，未列`);
                  continue;
                }
                const names: string[] = [];
                for (const it of arr.items) {
                  if (names.length >= 100) break;
                  const name = nameOf(it);
                  if (name) names.push(name);
                  else warnings.push(`${label} 的 /TransformParams /${key} 有条目不是名字，已跳过`);
                }
                if (names.length) allowed[key] = names;
              }
              if (Object.keys(allowed).length) tp.allowed = allowed;
              const message = scalar(params.entries.get("Msg"));
              if (message) tp.message = message;
              else if (params.entries.has("Msg")) {
                warnings.push(`${label} 的 /TransformParams /Msg 不是字符串，未列`);
              }
              const tpCustom = customKeysOf(params, new Set([
                "Type", "V", "P", "Action", "Fields", "Msg",
                "Document", "Form", "Annots", "Signature", "EmbeddedFiles"]));
              if (tpCustom) tp.customKeys = tpCustom;
              ref.transformParams = tp;
            }
          }
          references.push(ref);
        }
        if (methods.length) entry.transformMethods = methods;
        if (references.length) entry.references = references;
      }
    }
    if ((docMdpRef !== undefined && entry.objectNum === docMdpRef)
      || entry.transformMethods?.includes("DocMDP")) {
      entry.certification = true;
    }
    if (entry.sigType === "DocTimeStamp" || entry.subFilter === "ETSI.RFC3161") {
      entry.timestamp = true;
    }
    signatures.push(entry);
  };
  let sigFlags: number | undefined;
  const acro = catalog?.kind === "dict"
    ? derefPdfValue(objects, catalog.entries.get("AcroForm"), new Set())
    : undefined;
  if (acro?.kind === "dict") {
    const flags = derefPdfValue(objects, acro.entries.get("SigFlags"), new Set());
    if (flags?.kind === "number" && Number.isInteger(flags.value)) sigFlags = flags.value;
    const fields = derefPdfValue(objects, acro.entries.get("Fields"), new Set());
    if (fields?.kind === "array") {
      const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
      const visited = new Set<number>();
      interface Inherited { type?: string | undefined; value?: PdfValue | undefined }
      const walk = (
        item: PdfValue, parentName: string, inherited: Inherited, depth: number,
      ): void => {
        if (depth > PDF_FORM_MAX_DEPTH) {
          warnings.push(`签名 字段层级深度超过 ${PDF_FORM_MAX_DEPTH}，更深字段未列`);
          return;
        }
        if (item.kind === "ref") {
          if (visited.has(item.num)) return;
          visited.add(item.num);
          if (!objects.has(item.num)) return;
        }
        const dict = derefPdfValue(objects, item, new Set());
        if (dict?.kind !== "dict") return;
        const partial = scalar(dict.entries.get("T"));
        const name = partial ? (parentName ? `${parentName}.${partial}` : partial) : parentName;
        const cur: Inherited = {
          type: nameOf(dict.entries.get("FT")) ?? inherited.type,
          value: dict.entries.get("V") ?? inherited.value,
        };
        const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
        const subfields: PdfValue[] = [];
        const widgetPages = new Set<number>();
        const ownPage = dict.entries.get("P");
        if (ownPage?.kind === "ref" && pageIndex.has(ownPage.num)) {
          widgetPages.add(pageIndex.get(ownPage.num) as number);
        }
        if (kids?.kind === "array") {
          for (const kid of kids.items) {
            const kidDict = derefPdfValue(objects, kid, new Set());
            if (kidDict?.kind === "dict" && scalar(kidDict.entries.get("T"))) {
              subfields.push(kid);
            } else if (kidDict?.kind === "dict") {
              const p = kidDict.entries.get("P");
              if (p?.kind === "ref" && pageIndex.has(p.num)) {
                widgetPages.add(pageIndex.get(p.num) as number);
              }
            }
          }
        }
        if (subfields.length > 0) {
          for (const sub of subfields) walk(sub, name, cur, depth + 1);
          return;
        }
        if (cur.type === "Sig") {
          buildEntry(name, cur.value, [...widgetPages].sort((a, b) => a - b), false);
        }
      };
      for (const field of fields.items) walk(field, "", {}, 0);
    }
  }
  // 未挂字段的签名字典附末尾（已列对象不重复）。
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (seenSigObjects.has(obj.num)) continue;
    const isSig = /\/Type\s*\/(?:Sig|DocTimeStamp)(?![a-zA-Z])/.test(obj.dict)
      || (/\/ByteRange\b/.test(obj.dict) && /\/Contents\b/.test(obj.dict)
        && /\/Filter\b/.test(obj.dict));
    if (isSig) buildEntry("", { kind: "ref", num: obj.num }, [], true);
  }
  return { signatures, ...(sigFlags !== undefined ? { sigFlags } : {}), warnings };
}

export const PDF_ACTION_MAX_ENTRIES = 1000;
const PDF_ACTION_MAX_TEXT = 2000;
const PDF_ACTION_MAX_DEPTH = 32;
const PDF_ACTION_TYPES = new Set([
  "GoTo", "GoToR", "GoToE", "Launch", "Thread", "URI", "Sound",
  "Movie", "Hide", "Named", "SubmitForm", "ResetForm", "ImportData",
  "JavaScript", "SetOCGState", "Rendition", "Trans", "GoTo3DView",
]);

/**
 * 第 239 批：动作与文档级 JavaScript 清单（只读列明，
 * 绝不执行/打开/启动/提交）。挂载面：Catalog /OpenAction
 * 与 /AA、/Names JavaScript 名字树、页 /AA、批注 /A 与
 * /AA、大纲 /A、AcroForm 字段与 Widget 的 /A 与 /AA；
 * /Next 链（单字典或数组）逐个展开并标 chainIndex，
 * 成环/超深/超上限明示。条目列 /S 类型与 URI/文件/目标
 * 页与命名目标/命名命令/JavaScript 原文（有界）/表单
 * 字段数/Hide 目标/Launch 参数；未被挂载面引用的动作
 * 字典对象附末尾标 unattached。形状不合/引用缺失明示。
 * 第 301 批：动作细节（目标视图/IsMap/NewWindow/Hide
 * 显示位/SubmitForm 标志解码与字段名/SetOCGState 图层
 * 组/Sound·Movie·Rendition·GoTo3DView·Thread·GoToE
 * 专属键/Launch Mac·Unix/未识别键只列名），脚本流与
 * 未识别键嵌套流排除正文抽取。
 */
function extractActions(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  named: Map<string, PdfValue>,
): { actions: PdfAction[]; actionStreamNums: Set<number>; warnings: string[] } {
  const warnings: string[] = [];
  const actions: PdfAction[] = [];
  // 第 301 批：脚本流与未识别键嵌套流不是页面文本，
  // 从正文抽取排除（字节含 Tj 字样也不冒充文本层）。
  const actionStreamNums = new Set<number>();
  const seenActionObjects = new Set<number>();
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  let truncated = false;
  let textTruncated = false;
  const bounded = (raw: string): string => {
    if (raw.length > PDF_ACTION_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`动作文本超过 ${PDF_ACTION_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return raw.slice(0, PDF_ACTION_MAX_TEXT);
    }
    return raw;
  };
  const scalar = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "string" && v.value ? bounded(v.value) : undefined;
  };
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "name" && v.value ? v.value : undefined;
  };
  const fileOf = (value: PdfValue | undefined): string | undefined => {
    const direct = scalar(value);
    if (direct) return direct;
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") return undefined;
    return scalar(dict.entries.get("UF")) ?? scalar(dict.entries.get("F"));
  };
  interface Meta {
    source: PdfAction["source"];
    trigger: string;
    page?: number | undefined;
    owner?: string | undefined;
  }
  const addAction = (
    value: PdfValue | undefined,
    meta: Meta,
    chainSeen: Set<number>,
    depth: number,
    chainIndex: number,
  ): number => {
    if (value === undefined) return 0;
    if (actions.length >= PDF_ACTION_MAX_ENTRIES) {
      if (!truncated) {
        warnings.push(`动作超过 ${PDF_ACTION_MAX_ENTRIES} 个，其余未列`);
        truncated = true;
      }
      return 0;
    }
    if (depth > PDF_ACTION_MAX_DEPTH) {
      warnings.push(`动作 /Next 链深度超过 ${PDF_ACTION_MAX_DEPTH}，更深动作未列`);
      return 0;
    }
    const entry: PdfAction = {
      source: meta.source, trigger: meta.trigger, type: "Unknown",
    };
    if (meta.page !== undefined) entry.page = meta.page;
    if (meta.owner) entry.owner = bounded(meta.owner);
    if (value.kind === "array" && meta.trigger === "OpenAction" && depth === 0) {
      entry.type = "Destination";
      const page = resolveDestPage(
        objects, value, named, pageIndex, pageNums.length, new Set(), 0);
      if (page !== undefined) entry.destPage = page;
      actions.push(entry);
      return 1;
    }
    if (value.kind === "ref") {
      entry.objectNum = value.num;
      seenActionObjects.add(value.num);
      if (chainSeen.has(value.num)) {
        warnings.push(`动作对象 ${value.num} 在 /Next 链中重复出现（成环），只列一次`);
        return 0;
      }
      chainSeen.add(value.num);
      if (!objects.has(value.num)) {
        warnings.push(`动作对象 ${value.num} 不存在，该动作跳过`);
        return 0;
      }
    }
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`${meta.trigger} 动作不是字典，该动作跳过不猜`);
      return 0;
    }
    const type = nameOf(dict.entries.get("S"));
    entry.type = type ?? (dict.entries.has("JS") ? "JavaScript" : "Unknown");
    if (entry.type === "Unknown") {
      warnings.push(`${meta.trigger} 动作缺 /S 类型，按 Unknown 列不猜`);
    }
    const uri = scalar(dict.entries.get("URI"));
    if (uri) entry.uri = uri;
    const file = fileOf(dict.entries.get("F"));
    if (file) entry.file = file;
    const dest = dict.entries.get("D");
    if (dest !== undefined) {
      const destValue = derefPdfValue(objects, dest, new Set());
      if (destValue?.kind === "name" || destValue?.kind === "string") {
        entry.namedDestination = bounded(destValue.value);
      }
      const page = resolveDestPage(
        objects, dest, named, pageIndex, pageNums.length, new Set(), 0);
      if (page !== undefined) entry.destPage = page;
    }
    const namedAction = nameOf(dict.entries.get("N")) ?? scalar(dict.entries.get("N"));
    if (namedAction) entry.namedAction = namedAction;
    const js = dict.entries.get("JS");
    if (js !== undefined) {
      if (js.kind === "ref" && objects.get(js.num)?.stream != null) {
        actionStreamNums.add(js.num);
        const stream = objects.get(js.num)?.stream as string;
        entry.javascriptBytes = stream.length;
        if (stream) entry.javascript = bounded(stream);
      } else {
        const resolved = derefPdfValue(objects, js, new Set());
        if (resolved?.kind === "string") {
          entry.javascriptBytes = resolved.value.length;
          if (resolved.value) entry.javascript = bounded(resolved.value);
        } else {
          warnings.push(`${meta.trigger} 动作 /JS 不是字符串或脚本流，原文未列`);
        }
      }
    }
    const fields = derefPdfValue(objects, dict.entries.get("Fields"), new Set());
    if (fields?.kind === "array") entry.fieldsCount = fields.items.length;
    else if (fields?.kind === "string") entry.fieldsCount = 1;
    const hide = derefPdfValue(objects, dict.entries.get("T"), new Set());
    if (entry.type === "Hide" && hide !== undefined) {
      const targets: string[] = [];
      const items = hide.kind === "array" ? hide.items : [hide];
      for (const item of items.slice(0, 100)) {
        const text = scalar(item);
        if (text) targets.push(text);
        else if (item.kind === "ref") targets.push(`对象 ${item.num}`);
      }
      if (targets.length) entry.hideTargets = targets;
    }
    const win = derefPdfValue(objects, dict.entries.get("Win"), new Set());
    if (win?.kind === "dict") {
      if (!entry.file) {
        const winFile = scalar(win.entries.get("F"));
        if (winFile) entry.file = winFile;
      }
      const params = scalar(win.entries.get("P"));
      if (params) entry.launchParams = params;
      const dir = scalar(win.entries.get("D"));
      if (dir) entry.launchDir = dir;
    }
    // 第 301 批：动作细节（只列不执行不打开不提交不
    // 切换不播放）。各类型专属键按 /S 门控，形状不合
    // 明示警告、字段缺省不猜；未识别键只列名不列值。
    const label = `${meta.trigger} 动作`;
    const boolOf = (key: string): boolean | undefined => {
      const raw = dict.entries.get(key);
      if (raw === undefined) return undefined;
      const v = derefPdfValue(objects, raw, new Set());
      if (v?.kind === "word" && (v.value === "true" || v.value === "false")) {
        return v.value === "true";
      }
      warnings.push(`${label} /${key} 不是布尔值，该项未列不猜`);
      return undefined;
    };
    const refOf = (key: string): number | undefined => {
      const raw = dict.entries.get(key);
      if (raw === undefined) return undefined;
      if (raw.kind === "ref") return raw.num;
      warnings.push(`${label} /${key} 不是引用，对象号未列不猜`);
      return undefined;
    };
    if ((entry.type === "GoTo" || entry.type === "GoToR"
      || entry.type === "GoToE") && dest !== undefined) {
      const details = destinationDetails(objects, dest, named, warnings, label);
      if (details.destView !== undefined) entry.destView = details.destView;
      if (details.destParameters !== undefined) {
        entry.destParameters = details.destParameters;
      }
    }
    if (entry.type === "URI") {
      const isMap = boolOf("IsMap");
      if (isMap !== undefined) entry.isMap = isMap;
    }
    if (entry.type === "GoToR" || entry.type === "GoToE"
      || entry.type === "Launch") {
      const newWindow = boolOf("NewWindow");
      if (newWindow !== undefined) entry.newWindow = newWindow;
    }
    if (entry.type === "Hide") {
      const show = boolOf("H");
      if (show !== undefined) entry.hideShow = show;
    }
    if (entry.type === "SubmitForm" || entry.type === "ResetForm") {
      if (fields?.kind === "array" || fields?.kind === "string") {
        const items = fields.kind === "array" ? fields.items : [fields];
        if (items.length > 100) {
          warnings.push(`${label} /Fields 超过 100 个，字段名清单已截断`);
        }
        const names: string[] = [];
        for (const item of items.slice(0, 100)) {
          const text = scalar(item);
          if (text) { names.push(text); continue; }
          const fieldDict = derefPdfValue(objects, item, new Set());
          const partial = fieldDict?.kind === "dict"
            ? scalar(fieldDict.entries.get("T")) : undefined;
          if (partial) names.push(partial);
          else if (item.kind === "ref") names.push(`对象 ${item.num}`);
          else warnings.push(`${label} /Fields 条目不是字符串或字段字典，该条目未列不猜`);
        }
        if (names.length) entry.fieldNames = names;
      } else if (dict.entries.has("Fields")) {
        warnings.push(`${label} /Fields 不是数组或字符串，字段名未列不猜`);
      }
    }
    if (entry.type === "SubmitForm" && dict.entries.has("Flags")) {
      const raw = derefPdfValue(objects, dict.entries.get("Flags"), new Set());
      if (raw?.kind === "number" && Number.isInteger(raw.value)
        && raw.value >= 0) {
        entry.submitFlags = raw.value;
        const known: Array<[number, string]> = [
          [1, "includeExclude"], [2, "includeNoValueFields"],
          [4, "exportFormat"], [8, "getMethod"],
          [16, "submitCoordinates"], [32, "xfdf"],
          [64, "includeAppendSaves"], [128, "includeAnnotations"],
          [256, "submitPdf"], [512, "canonicalFormat"],
          [1024, "excludeNonUserAnnotations"], [2048, "excludeFKey"],
          [4096, "embedForm"],
        ];
        const names = known.filter(([bit]) => (raw.value & bit) !== 0)
          .map(([, name]) => name);
        if (names.length) entry.submitFlagNames = names;
        const unknownBits = raw.value
          & ~known.reduce((acc, [bit]) => acc | bit, 0);
        if (unknownBits !== 0) entry.submitUnknownFlagBits = unknownBits;
      } else {
        warnings.push(`${label} /Flags 不是非负整数，提交标志未列不猜`);
      }
    }
    if (entry.type === "SetOCGState") {
      const preserve = boolOf("PreserveRB");
      if (preserve !== undefined) entry.preserveRadioButtons = preserve;
      const stateRaw = dict.entries.get("State");
      if (stateRaw !== undefined) {
        const state = derefPdfValue(objects, stateRaw, new Set());
        if (state?.kind !== "array") {
          warnings.push(`${label} /State 不是数组，图层状态未列不猜`);
        } else {
          const groups: Array<{ state: string; layers: string[] }> = [];
          let current: { state: string; layers: string[] } | undefined;
          for (const item of state.items) {
            const v = derefPdfValue(objects, item, new Set());
            if (v?.kind === "name") {
              if (v.value !== "ON" && v.value !== "OFF"
                && v.value !== "Toggle") {
                warnings.push(
                  `${label} /State 状态 /${v.value} 未识别，原样列不猜`);
              }
              current = { state: v.value, layers: [] };
              groups.push(current);
              continue;
            }
            if (!current) {
              warnings.push(`${label} /State 图层出现在状态名之前，该条目未列不猜`);
              continue;
            }
            if (current.layers.length >= 100) continue;
            const layerName = v?.kind === "dict"
              ? scalar(v.entries.get("Name")) : undefined;
            if (layerName) current.layers.push(layerName);
            else if (item.kind === "ref") current.layers.push(`对象 ${item.num}`);
            else warnings.push(`${label} /State 条目不是图层字典或引用，该条目未列不猜`);
          }
          if (groups.length > 100) {
            warnings.push(`${label} /State 超过 100 组，其余未列`);
          }
          if (groups.length) entry.ocgState = groups.slice(0, 100);
        }
      }
    }
    if (entry.type === "Sound") {
      const soundNum = refOf("Sound");
      if (soundNum !== undefined) entry.soundObjectNum = soundNum;
      if (dict.entries.has("Volume")) {
        const raw = derefPdfValue(objects, dict.entries.get("Volume"), new Set());
        if (raw?.kind === "number" && Number.isFinite(raw.value)
          && raw.value >= -1 && raw.value <= 1) {
          entry.soundVolume = raw.value;
        } else {
          warnings.push(`${label} /Volume 不是 -1..1 的数，音量未列不猜`);
        }
      }
      const synchronous = boolOf("Synchronous");
      if (synchronous !== undefined) entry.soundSynchronous = synchronous;
      const repeat = boolOf("Repeat");
      if (repeat !== undefined) entry.soundRepeat = repeat;
      const mix = boolOf("Mix");
      if (mix !== undefined) entry.soundMix = mix;
    }
    if (entry.type === "Movie") {
      const operation = nameOf(dict.entries.get("Operation"));
      if (operation) {
        if (!["Play", "Stop", "Pause", "Resume"].includes(operation)) {
          warnings.push(
            `${label} /Operation /${operation} 未识别，原样列不猜`);
        }
        entry.movieOperation = operation;
      } else if (dict.entries.has("Operation")) {
        warnings.push(`${label} /Operation 不是名字，操作未列不猜`);
      }
      const annotNum = refOf("Annotation");
      if (annotNum !== undefined) entry.movieAnnotationObjectNum = annotNum;
    }
    if (entry.type === "Rendition") {
      if (dict.entries.has("OP")) {
        const raw = derefPdfValue(objects, dict.entries.get("OP"), new Set());
        if (raw?.kind === "number" && Number.isInteger(raw.value)
          && raw.value >= 0 && raw.value <= 4) {
          entry.renditionOperation = raw.value;
        } else {
          warnings.push(`${label} /OP 不是 0..4 的整数，操作码未列不猜`);
        }
      }
      const renditionNum = refOf("R");
      if (renditionNum !== undefined) entry.renditionObjectNum = renditionNum;
      const annotNum = refOf("AN");
      if (annotNum !== undefined) entry.renditionAnnotationObjectNum = annotNum;
    }
    if (entry.type === "GoTo3DView") {
      const annotNum = refOf("TA");
      if (annotNum !== undefined) entry.goTo3dAnnotationObjectNum = annotNum;
      const viewRaw = dict.entries.get("V");
      if (viewRaw !== undefined) {
        if (viewRaw.kind === "ref") entry.goTo3dViewObjectNum = viewRaw.num;
        else {
          const view = derefPdfValue(objects, viewRaw, new Set());
          if ((view?.kind === "name" || view?.kind === "string")
            && view.value) {
            entry.goTo3dViewName = bounded(view.value);
          } else if (view?.kind === "number"
            && Number.isInteger(view.value) && view.value >= 0) {
            entry.goTo3dViewIndex = view.value;
          } else {
            warnings.push(`${label} /V 不是名字/字符串/序号/引用，视图未列不猜`);
          }
        }
      }
    }
    if (entry.type === "Thread" && dict.entries.has("B")) {
      const beadRaw = dict.entries.get("B") as PdfValue;
      if (beadRaw.kind === "ref") entry.threadBeadObjectNum = beadRaw.num;
      else {
        const bead = derefPdfValue(objects, beadRaw, new Set());
        if (bead?.kind === "number" && Number.isInteger(bead.value)
          && bead.value >= 0) {
          entry.threadBeadIndex = bead.value;
        } else {
          warnings.push(`${label} /B 不是引用或非负整数序号，bead 未列不猜`);
        }
      }
    }
    if (entry.type === "GoToE" && dict.entries.has("T")) {
      const target = derefPdfValue(objects, dict.entries.get("T"), new Set());
      if (target?.kind !== "dict") {
        warnings.push(`${label} /T 不是字典，内嵌目标未列不猜`);
      } else {
        const relation = nameOf(target.entries.get("R"));
        if (relation) entry.embeddedTargetRelation = relation;
        else if (target.entries.has("R")) {
          warnings.push(`${label} /T /R 不是名字，关系未列不猜`);
        }
        const targetName = scalar(target.entries.get("N"));
        if (targetName) entry.embeddedTargetName = targetName;
        if (target.entries.has("P")) {
          const page = derefPdfValue(objects, target.entries.get("P"), new Set());
          if (page?.kind === "number" && Number.isInteger(page.value)
            && page.value >= 0) {
            entry.embeddedTargetPage = page.value;
          } else {
            warnings.push(`${label} /T /P 不是非负整数页号，该项未列不猜`);
          }
        }
      }
    }
    if (entry.type === "Launch") {
      const mac = scalar(dict.entries.get("Mac"));
      if (mac) entry.launchMacFile = mac;
      else if (dict.entries.has("Mac")) {
        warnings.push(`${label} /Mac 不是字符串，该项未列不猜`);
      }
      const unix = scalar(dict.entries.get("Unix"));
      if (unix) entry.launchUnixFile = unix;
      else if (dict.entries.has("Unix")) {
        warnings.push(`${label} /Unix 不是字符串，该项未列不猜`);
      }
    }
    const knownActionKeys = new Set([
      "Type", "S", "Next", "URI", "IsMap", "F", "D", "N", "JS",
      "Fields", "Flags", "T", "H", "Win", "Mac", "Unix",
      "NewWindow", "State", "PreserveRB", "Sound", "Volume",
      "Synchronous", "Repeat", "Mix", "Annotation", "Operation",
      "R", "OP", "AN", "TA", "V", "B",
    ]);
    const custom = [...dict.entries.keys()]
      .filter((k) => !knownActionKeys.has(k));
    for (const key of custom) {
      collectPrivateStreams(
        objects, dict.entries.get(key), 0, new Set(), actionStreamNums);
    }
    if (custom.length > 100) {
      warnings.push(`${label} 未识别键超过 100 个，其余未列`);
    }
    if (custom.length) entry.customKeys = custom.slice(0, 100);
    actions.push(entry);
    let added = 1;
    const next = dict.entries.get("Next");
    if (next !== undefined) {
      entry.chainIndex = chainIndex;
      const nextValue = derefPdfValue(objects, next, new Set());
      if (nextValue?.kind === "array" && next.kind !== "ref") {
        for (const item of nextValue.items) {
          added += addAction(
            item, meta, chainSeen, depth + 1, chainIndex + added);
        }
      } else {
        added += addAction(next, meta, chainSeen, depth + 1, chainIndex + 1);
      }
    } else if (depth > 0) {
      entry.chainIndex = chainIndex;
    }
    return added;
  };
  const addAdditional = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    meta: Omit<Meta, "trigger">,
  ): void => {
    const aaRaw = dict.entries.get("AA");
    if (aaRaw === undefined) return;
    const aa = derefPdfValue(objects, aaRaw, new Set());
    if (aa?.kind !== "dict") {
      warnings.push("/AA 不是字典，附加动作未读不猜");
      return;
    }
    for (const [trigger, value] of aa.entries) {
      addAction(value, { ...meta, trigger }, new Set(), 0, 0);
    }
  };
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      catalog = parsePdfValue(obj.dict);
      break;
    }
  }
  if (catalog?.kind === "dict") {
    addAction(catalog.entries.get("OpenAction"),
      { source: "catalog", trigger: "OpenAction" }, new Set(), 0, 0);
    addAdditional(catalog, { source: "catalog" });
    // 文档级 JavaScript 名字树（/Names → /JavaScript）。
    const namesDict = derefPdfValue(objects, catalog.entries.get("Names"), new Set());
    const jsRoot = namesDict?.kind === "dict"
      ? namesDict.entries.get("JavaScript") : undefined;
    const visitedNodes = new Set<number>();
    const walkJsTree = (node: PdfValue | undefined, depth: number): void => {
      if (node === undefined) return;
      if (depth > PDF_ACTION_MAX_DEPTH) {
        warnings.push("JavaScript 名字树深度超过 32，更深节点未读");
        return;
      }
      if (node.kind === "ref") {
        if (visitedNodes.has(node.num)) {
          warnings.push(`JavaScript 名字树节点 ${node.num} 重复出现（成环或共享），只读一次`);
          return;
        }
        visitedNodes.add(node.num);
        if (!objects.has(node.num)) {
          warnings.push(`JavaScript 名字树节点对象 ${node.num} 不存在，该节点跳过`);
          return;
        }
      }
      const dict = derefPdfValue(objects, node, new Set());
      if (dict?.kind !== "dict") return;
      const pairs = derefPdfValue(objects, dict.entries.get("Names"), new Set());
      if (pairs?.kind === "array") {
        for (let k = 0; k + 1 < pairs.items.length; k += 2) {
          const key = pairs.items[k];
          const val = pairs.items[k + 1];
          if (key?.kind === "string" && val) {
            addAction(val, {
              source: "javascript-name", trigger: key.value, owner: key.value,
            }, new Set(), 0, 0);
          }
        }
      }
      const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
      if (kids?.kind === "array") {
        for (const kid of kids.items) walkJsTree(kid, depth + 1);
      }
    };
    walkJsTree(jsRoot, 0);
    // 大纲 /A。
    const outlines = derefPdfValue(objects, catalog.entries.get("Outlines"), new Set());
    if (outlines?.kind === "dict") {
      const visited = new Set<number>();
      const walkOutline = (first: PdfValue | undefined, depth: number): void => {
        let cur = first;
        while (cur !== undefined) {
          if (depth > PDF_ACTION_MAX_DEPTH) {
            warnings.push("大纲动作层级深度超过 32，更深条目未列");
            return;
          }
          if (cur.kind === "ref") {
            if (visited.has(cur.num)) return;
            visited.add(cur.num);
            if (!objects.has(cur.num)) return;
          }
          const dict = derefPdfValue(objects, cur, new Set());
          if (dict?.kind !== "dict") return;
          const obj = cur.kind === "ref" ? objects.get(cur.num) : undefined;
          const owner = obj ? outlineTitle(objects, obj.dict) : scalar(dict.entries.get("Title"));
          addAction(dict.entries.get("A"),
            { source: "outline", trigger: "A", owner }, new Set(), 0, 0);
          walkOutline(dict.entries.get("First"), depth + 1);
          cur = dict.entries.get("Next");
        }
      };
      walkOutline(outlines.entries.get("First"), 0);
    }
    // AcroForm 字段与 Widget 的 /A、/AA。
    const acro = derefPdfValue(objects, catalog.entries.get("AcroForm"), new Set());
    if (acro?.kind === "dict") {
      const fields = derefPdfValue(objects, acro.entries.get("Fields"), new Set());
      if (fields?.kind === "array") {
        const visited = new Set<number>();
        const walkField = (
          item: PdfValue, parentName: string, depth: number,
        ): void => {
          if (depth > PDF_ACTION_MAX_DEPTH) {
            warnings.push("字段动作层级深度超过 32，更深字段未列");
            return;
          }
          if (item.kind === "ref") {
            if (visited.has(item.num)) return;
            visited.add(item.num);
            if (!objects.has(item.num)) return;
          }
          const dict = derefPdfValue(objects, item, new Set());
          if (dict?.kind !== "dict") return;
          const partial = scalar(dict.entries.get("T"));
          const name = partial
            ? (parentName ? `${parentName}.${partial}` : partial) : parentName;
          const p = dict.entries.get("P");
          const page = p?.kind === "ref" ? pageIndex.get(p.num) : undefined;
          addAction(dict.entries.get("A"),
            { source: "field", trigger: "A", page, owner: name || undefined },
            new Set(), 0, 0);
          addAdditional(dict, { source: "field", page, owner: name || undefined });
          const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
          if (kids?.kind === "array") {
            for (const kid of kids.items) walkField(kid, name, depth + 1);
          }
        };
        for (const field of fields.items) walkField(field, "", 0);
      }
    }
  }
  // 页 /AA 与批注 /A、/AA。
  for (const [pageIdx, pageNum] of pageNums.entries()) {
    const pageObj = objects.get(pageNum);
    const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    if (pageDict?.kind !== "dict") continue;
    addAdditional(pageDict, { source: "page", page: pageIdx + 1 });
    const annots = derefPdfValue(objects, pageDict.entries.get("Annots"), new Set());
    if (annots?.kind !== "array") continue;
    for (const item of annots.items) {
      const dict = derefPdfValue(objects, item, new Set());
      if (dict?.kind !== "dict") continue;
      const owner = scalar(dict.entries.get("T"))
        ?? nameOf(dict.entries.get("Subtype"));
      addAction(dict.entries.get("A"),
        { source: "annotation", trigger: "A", page: pageIdx + 1, owner },
        new Set(), 0, 0);
      addAdditional(dict, { source: "annotation", page: pageIdx + 1, owner });
    }
  }
  // 未挂载的动作字典对象附末尾。
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (seenActionObjects.has(obj.num)) continue;
    const dict = parsePdfValue(obj.dict);
    if (dict?.kind !== "dict") continue;
    const type = nameOf(dict.entries.get("S"));
    const declared = nameOf(dict.entries.get("Type"));
    if ((type !== undefined && PDF_ACTION_TYPES.has(type)) || declared === "Action") {
      addAction({ kind: "ref", num: obj.num },
        { source: "unattached", trigger: "A" }, new Set(), 0, 0);
    }
  }
  return { actions, actionStreamNums, warnings };
}

export const PDF_LAYER_MAX_ENTRIES = 1000;
const PDF_LAYER_MAX_TEXT = 2000;
const PDF_LAYER_MAX_DEPTH = 32;
export const PDF_LAYER_MAX_MEMBERSHIPS = 1000;
export const PDF_LAYER_MAX_MARKED_CONTENT = 1000;
export const PDF_MARKED_SEGMENT_MAX_ENTRIES = 1000;

/**
 * 第 240 批：图层（Optional Content）清单（只读列明，
 * 绝不切换图层状态）。Catalog /OCProperties /OCGs 逐个
 * 列名/Intent/Usage 用途摘要；默认配置 /D 的 BaseState
 * 与 ON/OFF 换算每层初始状态，/Locked 标锁定，/Order
 * 顺序树算分组路径，/AS 自动状态条目与 /Configs 备选
 * 配置名一并列；页引用（Resources /Properties、批注与
 * XObject /OC）换算所在页。未挂 /OCGs 的 OCG 对象附
 * 末尾标 unattached。形状不合/引用缺失/超上限明示。
 * 第 241 批：OCMD 成员关系按 /P 策略与 /VE 表达式以
 * 默认初始状态三值求值（状态不明不猜），内容流 /OC
 * marked-content 段（BDC/DP，嵌套逻辑与）一并求显隐；
 * 只列明、不切换状态、不改文本抽取口径。
 * 第 242 批：marked-content 扩到 Form XObject（Do 递归、
 * 无 Resources 继承调用处、成环栈防递归、Form 自身
 * /OC 叠加）与批注外观流（挂页归页、未挂页/无页树
 * 页属不明，同页同流只扫一次），/OC 内嵌 OCG/OCMD
 * 字典直接求值（内嵌 OCG 无对象号不按名猜状态）。
 * 第 243 批：Form XObject（嵌套递归、成环防重复、无
 * Resources 不重列继承的调用处 Properties）与批注
 * 外观流 Resources /Properties 里的 OCMD 成员关系
 * 单列（container 标 form/annotation，挂页归页、
 * 未挂页页属不明），其成员图层页引用一并换算。
 * 第 295 批：同一内容流扫描另列通用 marked-content
 * 段/点（BDC/BMC/DP/MP 全标签）：此前只列 /OC 段，
 * Span/Artifact/P 等段的标签、属性资源名/内嵌字典、
 * MCID/Alt/ActualText 与 EMC 是否配对整批不可见。
 * 属性摘要口径同第 293 批，资源名查不到/操作数形状
 * 不合明示不猜（/OC 既有警告不重复），上限 1000 处。
 * 第 308 批：/OCProperties 根字典清单（根/OCGs/D/
 * Configs 对象与内嵌、原始条数与实际列出/重复/无效/
 * 未挂载对照、未识别键只列名，嵌套流排除正文）。
 */
function extractLayers(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): {
  layers: PdfLayer[];
  baseState?: string;
  autoStates?: PdfLayerAutoState[];
  alternateConfigs?: string[];
  configs?: PdfLayerConfig[];
  root?: PdfLayerRoot;
  layerStreamNums: Set<number>;
  memberships: PdfLayerMembership[];
  markedContent: PdfLayerMarkedContent[];
  segments: PdfMarkedContentSegment[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const layerStreamNums = new Set<number>();
  const layers: PdfLayer[] = [];
  const byNum = new Map<number, PdfLayer>();
  let truncated = false;
  let textTruncated = false;
  const bounded = (raw: string): string => {
    if (raw.length > PDF_LAYER_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`图层文本超过 ${PDF_LAYER_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return raw.slice(0, PDF_LAYER_MAX_TEXT);
    }
    return raw;
  };
  const dictOf = (value: PdfValue | undefined) => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "dict" ? v : undefined;
  };
  const scalar = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "string" && v.value ? bounded(v.value) : undefined;
  };
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    return v?.kind === "name" && v.value ? v.value : undefined;
  };
  // 第 272 批：图层用途细节（/Usage 只列不按用途切换）：
  // 补 Language /Preferred、Print /Subtype、User
  // /Type·/Name 与未识别键；子字典/状态/缩放形状不合
  // 此前静默丢弃，现明示警告、字段缺省不猜。
  const usageOf = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    layerName: string,
  ): PdfLayerUsage | undefined => {
    const label = `图层 ${layerName || "（无名）"} /Usage`;
    if (!dict.entries.has("Usage")) return undefined;
    const usage = dictOf(dict.entries.get("Usage"));
    if (!usage) {
      warnings.push(`${label} 不是字典，用途未列不猜`);
      return undefined;
    }
    const out: PdfLayerUsage = {};
    const subDict = (key: string) => {
      if (!usage.entries.has(key)) return undefined;
      const sub = dictOf(usage.entries.get(key));
      if (!sub) warnings.push(`${label} /${key} 不是字典，该项未列不猜`);
      return sub;
    };
    const stringField = (
      sub: Extract<PdfValue, { kind: "dict" }>,
      subKey: string,
      key: string,
    ): string | undefined => {
      const value = scalar(sub.entries.get(key));
      if (value) return value;
      if (sub.entries.has(key)) {
        warnings.push(`${label} /${subKey} /${key} 不是字符串，未列不猜`);
      }
      return undefined;
    };
    const nameField = (
      sub: Extract<PdfValue, { kind: "dict" }>,
      subKey: string,
      key: string,
    ): string | undefined => {
      const value = nameOf(sub.entries.get(key));
      if (value) return value;
      if (sub.entries.has(key)) {
        warnings.push(`${label} /${subKey} /${key} 不是名字，未列不猜`);
      }
      return undefined;
    };
    const stateField = (
      sub: Extract<PdfValue, { kind: "dict" }>,
      subKey: string,
      key: string,
    ): string | undefined => {
      const value = nameField(sub, subKey, key);
      if (value && !["ON", "OFF"].includes(value)) {
        warnings.push(`${label} /${subKey} /${key} ${value} 未知，原样列不猜`);
      }
      return value;
    };
    const creatorInfo = subDict("CreatorInfo");
    if (creatorInfo) {
      const creator = stringField(creatorInfo, "CreatorInfo", "Creator");
      if (creator) out.creator = creator;
      const subtype = nameField(creatorInfo, "CreatorInfo", "Subtype");
      if (subtype) out.creatorSubtype = subtype;
    }
    const language = subDict("Language");
    if (language) {
      const lang = stringField(language, "Language", "Lang");
      if (lang) out.language = lang;
      if (language.entries.has("Preferred")) {
        const preferred = derefPdfValue(
          objects, language.entries.get("Preferred"), new Set());
        if (preferred?.kind === "word"
          && (preferred.value === "true" || preferred.value === "false")) {
          out.languagePreferred = preferred.value === "true";
        } else {
          warnings.push(`${label} /Language /Preferred 不是布尔，未列不猜`);
        }
      }
    }
    const zoom = subDict("Zoom");
    if (zoom) {
      for (const key of ["min", "max"] as const) {
        if (!zoom.entries.has(key)) continue;
        const value = derefPdfValue(objects, zoom.entries.get(key), new Set());
        if (value?.kind === "number" && Number.isFinite(value.value)
          && value.value >= 0) {
          if (key === "min") out.zoomMin = value.value;
          else out.zoomMax = value.value;
        } else {
          warnings.push(`${label} /Zoom /${key} 不是非负数，未列不猜`);
        }
      }
      if (out.zoomMin !== undefined && out.zoomMax !== undefined
        && out.zoomMin > out.zoomMax) {
        warnings.push(`${label} /Zoom /min 大于 /max，原样列不猜`);
      }
    }
    const print = subDict("Print");
    if (print) {
      const subtype = nameField(print, "Print", "Subtype");
      if (subtype) out.printSubtype = subtype;
      const printState = stateField(print, "Print", "PrintState");
      if (printState) out.printState = printState;
    }
    const view = subDict("View");
    if (view) {
      const viewState = stateField(view, "View", "ViewState");
      if (viewState) out.viewState = viewState;
    }
    const exp = subDict("Export");
    if (exp) {
      const exportState = stateField(exp, "Export", "ExportState");
      if (exportState) out.exportState = exportState;
    }
    if (usage.entries.has("PageElement")) {
      const pageElement = nameOf(usage.entries.get("PageElement"));
      if (pageElement) {
        out.pageElement = pageElement;
        if (!["HF", "FG", "BG"].includes(pageElement)) {
          warnings.push(
            `${label} /PageElement ${pageElement} 未知，原样列不猜`);
        }
      } else {
        warnings.push(`${label} /PageElement 不是名字，未列不猜`);
      }
    }
    const user = subDict("User");
    if (user) {
      const userType = nameField(user, "User", "Type");
      if (userType) {
        out.userType = userType;
        if (!["Ind", "Title", "Org"].includes(userType)) {
          warnings.push(`${label} /User /Type ${userType} 未知，原样列不猜`);
        }
      }
      if (user.entries.has("Name")) {
        const raw = derefPdfValue(objects, user.entries.get("Name"), new Set());
        const names: string[] = [];
        if (raw?.kind === "string" && raw.value) {
          names.push(bounded(raw.value));
        } else if (raw?.kind === "array") {
          for (const item of raw.items) {
            if (names.length >= 100) {
              warnings.push(`${label} /User /Name 超过 100 条，其余未列`);
              break;
            }
            const name = scalar(item);
            if (name) names.push(name);
            else {
              warnings.push(
                `${label} /User /Name 有条目不是字符串，该条跳过不猜`);
            }
          }
        } else {
          warnings.push(
            `${label} /User /Name 不是字符串或字符串数组，未列不猜`);
        }
        if (names.length) out.userNames = names;
      }
    }
    const known = ["CreatorInfo", "Language", "Zoom", "Print", "View",
      "Export", "PageElement", "User"];
    const extra = [...usage.entries.keys()].filter((k) => !known.includes(k));
    if (extra.length > 100) {
      warnings.push(`${label} 未识别键超过 100 个，其余未列`);
    }
    if (extra.length) out.customKeys = extra.slice(0, 100);
    return Object.keys(out).length ? out : undefined;
  };
  const layerOf = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    objectNum: number | undefined,
  ): PdfLayer => {
    const entry: PdfLayer = { name: scalar(dict.entries.get("Name")) ?? "" };
    if (objectNum !== undefined) entry.objectNum = objectNum;
    const intentRaw = derefPdfValue(objects, dict.entries.get("Intent"), new Set());
    const intents: string[] = [];
    if (intentRaw?.kind === "name" && intentRaw.value) intents.push(intentRaw.value);
    else if (intentRaw?.kind === "array") {
      for (const item of intentRaw.items.slice(0, 100)) {
        const n = nameOf(item);
        if (n) intents.push(n);
      }
    }
    if (intents.length) entry.intent = intents;
    const usage = usageOf(dict, entry.name);
    if (usage) entry.usage = usage;
    return entry;
  };
  const addLayer = (entry: PdfLayer): boolean => {
    if (layers.length >= PDF_LAYER_MAX_ENTRIES) {
      if (!truncated) {
        warnings.push(`图层超过 ${PDF_LAYER_MAX_ENTRIES} 个，其余未列`);
        truncated = true;
      }
      return false;
    }
    layers.push(entry);
    if (entry.objectNum !== undefined) byNum.set(entry.objectNum, entry);
    return true;
  };

  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      catalog = parsePdfValue(obj.dict);
      break;
    }
  }
  let baseState: string | undefined;
  let autoStates: PdfLayerAutoState[] | undefined;
  let alternateConfigs: string[] | undefined;
  const layerConfigs: PdfLayerConfig[] = [];
  const ocPropsRaw = catalog?.kind === "dict"
    ? catalog.entries.get("OCProperties") : undefined;
  const ocProps = dictOf(ocPropsRaw);
  if (ocPropsRaw !== undefined && !ocProps) {
    warnings.push(ocPropsRaw.kind === "ref" && !objects.has(ocPropsRaw.num)
      ? "/OCProperties 引用缺失，图层配置未读不猜"
      : "/OCProperties 不是字典，图层配置未读不猜");
  }
  // 第 308 批：图层根字典清单（只列不应用；计数在
  // 末尾与实际 layers 对照补齐）。
  let layerRoot: PdfLayerRoot | undefined;
  if (ocProps) {
    layerRoot = {
      ...(ocPropsRaw?.kind === "ref"
        ? { objectNum: ocPropsRaw.num } : { inline: true }),
      listedLayerCount: 0,
      unattachedLayerCount: 0,
    };
    const custom = [...ocProps.entries.keys()]
      .filter((k) => !["OCGs", "D", "Configs"].includes(k));
    for (const key of custom) {
      collectPrivateStreams(
        objects, ocProps.entries.get(key), 0, new Set(), layerStreamNums);
    }
    if (custom.length > 100) {
      warnings.push("/OCProperties 未识别键超过 100 个，其余未列");
    }
    if (custom.length) layerRoot.customKeys = custom.slice(0, 100);
    const ocgsRaw = ocProps.entries.get("OCGs");
    if (ocgsRaw?.kind === "ref") layerRoot.ocgsObjectNum = ocgsRaw.num;
    const ocgs = derefPdfValue(objects, ocgsRaw, new Set());
    if (ocgs?.kind === "array") {
      layerRoot.ocgsCount = ocgs.items.length;
      let duplicate = 0;
      let invalid = 0;
      for (const item of ocgs.items) {
        if (item.kind === "ref") {
          if (byNum.has(item.num)) {
            duplicate += 1;
            warnings.push(`图层对象 ${item.num} 在 /OCGs 中重复出现，只列一次`);
            continue;
          }
          const dict = dictOf(item);
          if (!dict) {
            invalid += 1;
            warnings.push(`图层对象 ${item.num} 不存在或不是字典，该图层跳过`);
            continue;
          }
          addLayer(layerOf(dict, item.num));
        } else {
          const dict = dictOf(item);
          if (!dict) {
            invalid += 1;
            warnings.push("/OCGs 条目不是字典，该图层跳过不猜");
            continue;
          }
          addLayer(layerOf(dict, undefined));
        }
      }
      if (duplicate) layerRoot.duplicateLayerCount = duplicate;
      if (invalid) layerRoot.invalidLayerCount = invalid;
    } else if (ocgsRaw !== undefined) {
      warnings.push(ocgsRaw.kind === "ref" && !objects.has(ocgsRaw.num)
        ? "/OCGs 引用缺失，图层清单未读不猜"
        : "/OCGs 不是数组，图层清单未读不猜");
    }
    const refSet = (value: PdfValue | undefined, label: string): Set<number> => {
      const out = new Set<number>();
      const arr = derefPdfValue(objects, value, new Set());
      if (arr === undefined) return out;
      if (arr.kind !== "array") {
        warnings.push(`默认配置 ${label} 不是数组，该清单未读不猜`);
        return out;
      }
      const unknown: number[] = [];
      for (const item of arr.items) {
        if (item.kind !== "ref") continue;
        out.add(item.num);
        if (!byNum.has(item.num)) unknown.push(item.num);
      }
      if (unknown.length) {
        warnings.push(
          `默认配置 ${label} 引用 ${unknown.length} 个不在 /OCGs 的对象（${unknown.slice(0, 10).join("、")}），状态不猜`);
      }
      return out;
    };
    // 第 271 批：图层配置细节（默认/备选同口径，只列
    // 不应用不切换；默认配置 ON/OFF/Locked/Order/AS 的
    // 形状与未知引用警告已由上方逻辑给出，此处不重复）。
    const configDetail = (
      dict: Extract<PdfValue, { kind: "dict" }>,
      isDefault: boolean,
      label: string,
    ): PdfLayerConfig => {
      const out: PdfLayerConfig = {};
      if (isDefault) out.isDefault = true;
      const cfgName = scalar(dict.entries.get("Name"));
      if (cfgName) out.name = cfgName;
      else if (dict.entries.has("Name")) {
        warnings.push(`${label} /Name 不是字符串，配置名未列不猜`);
      }
      const creator = scalar(dict.entries.get("Creator"));
      if (creator) out.creator = creator;
      else if (dict.entries.has("Creator")) {
        warnings.push(`${label} /Creator 不是字符串，创建者未列不猜`);
      }
      const declaredBase = nameOf(dict.entries.get("BaseState"));
      if (declaredBase) {
        out.baseState = declaredBase;
        if (!isDefault
          && !["ON", "OFF", "Unchanged"].includes(declaredBase)) {
          warnings.push(
            `${label} /BaseState ${declaredBase} 认不出，原样列不猜`);
        }
      } else if (dict.entries.has("BaseState")) {
        warnings.push(`${label} /BaseState 不是名字，未列不猜`);
      }
      const intentRaw = derefPdfValue(objects, dict.entries.get("Intent"), new Set());
      const intents: string[] = [];
      if (intentRaw?.kind === "name" && intentRaw.value) intents.push(intentRaw.value);
      else if (intentRaw?.kind === "array") {
        for (const item of intentRaw.items.slice(0, 100)) {
          const n = nameOf(item);
          if (n) intents.push(n);
          else warnings.push(`${label} /Intent 有条目不是名字，该条跳过不猜`);
        }
      } else if (intentRaw !== undefined) {
        warnings.push(`${label} /Intent 不是名字或名字数组，未列不猜`);
      }
      if (intents.length) out.intent = intents;
      const listMode = nameOf(dict.entries.get("ListMode"));
      if (listMode) {
        out.listMode = listMode;
        if (!["AllPages", "VisiblePages"].includes(listMode)) {
          warnings.push(`${label} /ListMode ${listMode} 未知，原样列不猜`);
        }
      } else if (dict.entries.has("ListMode")) {
        warnings.push(`${label} /ListMode 不是名字，未列不猜`);
      }
      const layerNames = (
        value: PdfValue | undefined,
        key: string,
      ): string[] | undefined => {
        const arr = derefPdfValue(objects, value, new Set());
        if (arr === undefined) return undefined;
        if (arr.kind !== "array") {
          if (!isDefault) {
            warnings.push(`${label} /${key} 不是数组，该清单未列不猜`);
          }
          return undefined;
        }
        const names: string[] = [];
        let unknown = 0;
        for (const item of arr.items) {
          if (names.length >= 100) {
            warnings.push(`${label} /${key} 超过 100 条，其余未列`);
            break;
          }
          if (item.kind !== "ref") {
            warnings.push(`${label} /${key} 有条目不是图层引用，该条跳过不猜`);
            continue;
          }
          const layer = byNum.get(item.num);
          if (layer) names.push(layer.name || "（无名）");
          else { names.push(`对象 ${item.num}`); unknown += 1; }
        }
        if (unknown && !isDefault) {
          warnings.push(
            `${label} /${key} 引用 ${unknown} 个不在 /OCGs 的对象，状态不猜`);
        }
        return names.length ? names : undefined;
      };
      const onLayers = layerNames(dict.entries.get("ON"), "ON");
      if (onLayers) out.onLayers = onLayers;
      const offLayers = layerNames(dict.entries.get("OFF"), "OFF");
      if (offLayers) out.offLayers = offLayers;
      const lockedLayers = layerNames(dict.entries.get("Locked"), "Locked");
      if (lockedLayers) out.lockedLayers = lockedLayers;
      const orderRaw2 = derefPdfValue(objects, dict.entries.get("Order"), new Set());
      if (orderRaw2 !== undefined && orderRaw2.kind !== "array") {
        if (!isDefault) {
          warnings.push(`${label} /Order 不是数组，分组未列不猜`);
        }
      } else if (orderRaw2?.kind === "array") {
        const groups: string[] = [];
        const walkGroups = (items: PdfValue[], depth: number): void => {
          if (depth > PDF_LAYER_MAX_DEPTH) {
            warnings.push(
              `${label} /Order 深度超过 ${PDF_LAYER_MAX_DEPTH}，更深分组未列`);
            return;
          }
          for (const item of items) {
            const resolved = derefPdfValue(objects, item, new Set());
            if (resolved?.kind === "string" && resolved.value) {
              if (groups.length >= 100) {
                warnings.push(`${label} /Order 分组超过 100 个，其余未列`);
                return;
              }
              groups.push(bounded(resolved.value));
            } else if (resolved?.kind === "array") {
              walkGroups(resolved.items, depth + 1);
            }
          }
        };
        walkGroups(orderRaw2.items, 0);
        if (groups.length) out.orderGroups = groups;
      }
      const rbRaw = derefPdfValue(objects, dict.entries.get("RBGroups"), new Set());
      if (rbRaw !== undefined && rbRaw.kind !== "array") {
        warnings.push(`${label} /RBGroups 不是数组，单选组未列不猜`);
      } else if (rbRaw?.kind === "array") {
        const groups: string[][] = [];
        for (const item of rbRaw.items) {
          if (groups.length >= 100) {
            warnings.push(`${label} /RBGroups 超过 100 组，其余未列`);
            break;
          }
          const inner = derefPdfValue(objects, item, new Set());
          if (inner?.kind !== "array") {
            warnings.push(`${label} /RBGroups 有条目不是数组，该组跳过不猜`);
            continue;
          }
          const names: string[] = [];
          for (const ref of inner.items.slice(0, 100)) {
            if (ref.kind !== "ref") {
              warnings.push(
                `${label} /RBGroups 组内有条目不是图层引用，该条跳过不猜`);
              continue;
            }
            const layer = byNum.get(ref.num);
            names.push(layer ? (layer.name || "（无名）") : `对象 ${ref.num}`);
          }
          if (names.length) groups.push(names);
        }
        if (groups.length) out.radioGroups = groups;
      }
      const asRaw2 = derefPdfValue(objects, dict.entries.get("AS"), new Set());
      if (asRaw2 !== undefined && asRaw2.kind !== "array") {
        if (!isDefault) {
          warnings.push(`${label} /AS 不是数组，自动状态条目数未列不猜`);
        }
      } else if (asRaw2?.kind === "array") {
        out.autoStateCount = asRaw2.items.length;
      }
      const known = ["Name", "Creator", "BaseState", "ON", "OFF", "Intent",
        "AS", "Order", "ListMode", "RBGroups", "Locked"];
      const extra = [...dict.entries.keys()].filter((k) => !known.includes(k));
      if (extra.length > 100) {
        warnings.push(`${label} 未识别键超过 100 个，其余未列`);
      }
      if (extra.length) out.customKeys = extra.slice(0, 100);
      return out;
    };
    const configRaw = ocProps.entries.get("D");
    const config = dictOf(configRaw);
    if (config && layerRoot) {
      if (configRaw?.kind === "ref") {
        layerRoot.defaultConfigObjectNum = configRaw.num;
      } else {
        layerRoot.defaultConfigInline = true;
      }
    }
    if (configRaw !== undefined && !config) {
      warnings.push(configRaw.kind === "ref" && !objects.has(configRaw.num)
        ? "默认配置 /D 引用缺失，图层初始状态未读不猜"
        : "默认配置 /D 不是字典，图层初始状态未读不猜");
    }
    if (config) {
      layerConfigs.push(configDetail(config, true, "默认配置"));
      const declared = nameOf(config.entries.get("BaseState"));
      if (declared !== undefined
        && !["ON", "OFF", "Unchanged"].includes(declared)) {
        warnings.push(`默认配置 /BaseState ${declared} 认不出，图层初始状态不猜`);
      } else {
        baseState = declared ?? "ON";
        const on = refSet(config.entries.get("ON"), "/ON");
        const off = refSet(config.entries.get("OFF"), "/OFF");
        for (const layer of layers) {
          if (layer.objectNum === undefined) continue;
          if (baseState === "ON") {
            layer.defaultState = off.has(layer.objectNum) ? "off" : "on";
          } else if (baseState === "OFF") {
            layer.defaultState = on.has(layer.objectNum) ? "on" : "off";
          }
        }
      }
      const locked = refSet(config.entries.get("Locked"), "/Locked");
      for (const num of locked) {
        const layer = byNum.get(num);
        if (layer) layer.locked = true;
      }
      const orderRaw = derefPdfValue(objects, config.entries.get("Order"), new Set());
      if (orderRaw !== undefined && orderRaw.kind !== "array") {
        warnings.push("默认配置 /Order 不是数组，图层顺序分组未读不猜");
      } else if (orderRaw?.kind === "array") {
        const seenOrder = new Set<number>();
        const walkOrder = (items: PdfValue[], path: string, depth: number): void => {
          if (depth > PDF_LAYER_MAX_DEPTH) {
            warnings.push(`图层 /Order 深度超过 ${PDF_LAYER_MAX_DEPTH}，更深分组未读`);
            return;
          }
          let label = path;
          for (const item of items) {
            const resolved = derefPdfValue(objects, item, new Set());
            if (item.kind === "string" && item.value) {
              label = path ? `${path}/${bounded(item.value)}` : bounded(item.value);
            } else if (item.kind === "ref") {
              const layer = byNum.get(item.num);
              if (!layer) {
                warnings.push(`图层 /Order 引用不在 /OCGs 的对象 ${item.num}，该处跳过`);
              } else if (seenOrder.has(item.num)) {
                warnings.push(`图层对象 ${item.num} 在 /Order 中重复出现，只记首处分组`);
              } else {
                seenOrder.add(item.num);
                if (label) layer.orderGroup = label;
              }
            } else if (resolved?.kind === "array") {
              walkOrder(resolved.items, label, depth + 1);
            }
          }
        };
        walkOrder(orderRaw.items, "", 0);
      }
      const asRaw = derefPdfValue(objects, config.entries.get("AS"), new Set());
      if (asRaw !== undefined && asRaw.kind !== "array") {
        warnings.push("默认配置 /AS 不是数组，自动状态条目未读不猜");
      } else if (asRaw?.kind === "array") {
        autoStates = [];
        for (const item of asRaw.items.slice(0, 100)) {
          const dict = dictOf(item);
          if (!dict) continue;
          const entry: PdfLayerAutoState = {};
          const event = nameOf(dict.entries.get("Event"));
          if (event) entry.event = event;
          const categoryRaw = derefPdfValue(
            objects, dict.entries.get("Category"), new Set());
          const categories: string[] = [];
          if (categoryRaw?.kind === "name" && categoryRaw.value) {
            categories.push(categoryRaw.value);
          } else if (categoryRaw?.kind === "array") {
            for (const c of categoryRaw.items.slice(0, 100)) {
              const n = nameOf(c);
              if (n) categories.push(n);
            }
          }
          if (categories.length) entry.categories = categories;
          const ocgArr = derefPdfValue(objects, dict.entries.get("OCGs"), new Set());
          if (ocgArr?.kind === "array") {
            const names: string[] = [];
            for (const ref of ocgArr.items.slice(0, 100)) {
              if (ref.kind !== "ref") continue;
              const layer = byNum.get(ref.num);
              names.push(layer ? (layer.name || "（无名）") : `对象 ${ref.num}`);
            }
            if (names.length) entry.layers = names;
          }
          autoStates.push(entry);
        }
        if (asRaw.items.length > 100) {
          warnings.push("默认配置 /AS 条目超过 100，其余未列");
        }
      }
    }
    const configsEntry = ocProps.entries.get("Configs");
    if (configsEntry?.kind === "ref" && layerRoot) {
      layerRoot.alternateConfigsObjectNum = configsEntry.num;
    }
    const configsRaw = derefPdfValue(objects, configsEntry, new Set());
    if (configsRaw !== undefined && configsRaw.kind !== "array") {
      warnings.push("/Configs 不是数组，备选配置未读不猜");
    } else if (configsEntry !== undefined && configsRaw === undefined) {
      warnings.push(configsEntry.kind === "ref"
        && !objects.has(configsEntry.num)
        ? "/Configs 引用缺失，备选配置未读不猜"
        : "/Configs 不是数组，备选配置未读不猜");
    } else if (configsRaw?.kind === "array") {
      if (layerRoot) layerRoot.alternateConfigCount = configsRaw.items.length;
      alternateConfigs = configsRaw.items.slice(0, 100).map((item, i) => {
        const dict = dictOf(item);
        if (!dict) {
          warnings.push(`备选配置 ${i + 1} 不是字典，细节未列不猜`);
          layerConfigs.push({});
          return "";
        }
        layerConfigs.push(configDetail(dict, false, `备选配置 ${i + 1}`));
        return scalar(dict.entries.get("Name")) ?? "";
      });
      if (configsRaw.items.length > 100) {
        warnings.push("备选配置超过 100 个，其余未列");
      }
    }
  }
  // 第 241 批：OCMD 成员关系原始收集（求值待孤儿图层
  // 入表后统一做，成员名/状态才齐）。
  interface RawMembership {
    source: PdfLayerMembership["source"];
    name?: string;
    container?: "form" | "annotation";
    page?: number;
    objectNum?: number;
    dict: Extract<PdfValue, { kind: "dict" }>;
  }
  const rawMemberships: RawMembership[] = [];
  let membershipTruncated = false;
  const addMembership = (raw: RawMembership): RawMembership | undefined => {
    if (rawMemberships.length >= PDF_LAYER_MAX_MEMBERSHIPS) {
      if (!membershipTruncated) {
        warnings.push(
          `OCMD 成员关系超过 ${PDF_LAYER_MAX_MEMBERSHIPS} 条，其余未列`);
        membershipTruncated = true;
      }
      return undefined;
    }
    rawMemberships.push(raw);
    return raw;
  };
  const isOcmd = (dict: Extract<PdfValue, { kind: "dict" }>): boolean =>
    nameOf(dict.entries.get("Type")) === "OCMD"
    || dict.entries.has("OCGs") || dict.entries.has("VE");
  // 第 242 批：每页生效 Resources 与批注字典（Form/
  // 批注外观 marked-content 扫描用），挂页登记供未挂页
  // 扫描去重（同 orphanAnnotationDicts 口径）。
  const pageResources: (PdfValue | undefined)[] = [];
  const pageAnnotDicts: Extract<PdfValue, { kind: "dict" }>[][] = [];
  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  // 第 243 批：OCMD 收集共用（页/Form/批注外观同口径）；
  // 容器内成员关系按页+容器+所属流+资源名去重（同一
  // Form 异名引用、批注 N/R/D 共用外观流不重复列）。
  const seenContainerMemberships = new Set<string>();
  const collectMembershipOc = (
    value: PdfValue | undefined,
    source: PdfLayerMembership["source"],
    opts: {
      name?: string;
      container?: "form" | "annotation";
      page?: number | undefined;
      dedupKey?: string;
      refs?: Set<number> | undefined;
    } = {},
  ): RawMembership | undefined => {
    const refs = opts.refs;
    const collectVeRefs = (v: PdfValue | undefined, depth: number): void => {
      if (!refs || depth > PDF_LAYER_MAX_DEPTH || v === undefined) return;
      const resolved = derefPdfValue(objects, v, new Set());
      if (resolved?.kind === "ref") refs.add(resolved.num);
      else if (v.kind === "ref") refs.add(v.num);
      else if (resolved?.kind === "array") {
        for (const item of resolved.items.slice(0, 100)) {
          collectVeRefs(item, depth + 1);
        }
      }
    };
    if (value?.kind === "ref") refs?.add(value.num);
    const dict = dictOf(value);
    if (!dict) return undefined;
    const ocgs = derefPdfValue(objects, dict.entries.get("OCGs"), new Set());
    if (ocgs?.kind === "array") {
      for (const item of ocgs.items) {
        if (item.kind === "ref") refs?.add(item.num);
      }
    }
    collectVeRefs(dict.entries.get("VE"), 0);
    if (!isOcmd(dict)) return undefined;
    if (opts.dedupKey !== undefined) {
      if (seenContainerMemberships.has(opts.dedupKey)) return undefined;
      seenContainerMemberships.add(opts.dedupKey);
    }
    return addMembership({
      source,
      ...(opts.name !== undefined ? { name: opts.name } : {}),
      ...(opts.container !== undefined ? { container: opts.container } : {}),
      ...(opts.page !== undefined ? { page: opts.page } : {}),
      ...(value?.kind === "ref" ? { objectNum: value.num } : {}),
      dict,
    });
  };
  // 批注外观流收集：只认 /AP 的 N/R/D 与状态子字典，
  // 同批注同流只取一次（N/R/D 共用不重复）。
  const appearanceStreams = (
    annot: Extract<PdfValue, { kind: "dict" }>,
  ): { objectNum: number; dict: Extract<PdfValue, { kind: "dict" }> }[] => {
    const out: { objectNum: number; dict: Extract<PdfValue, { kind: "dict" }> }[] = [];
    const seen = new Set<number>();
    const ap = dictOf(annot.entries.get("AP"));
    if (!ap) return out;
    const walk = (value: PdfValue, depth: number): void => {
      if (depth > PDF_LAYER_MAX_DEPTH) return;
      const dict = dictOf(value);
      if (!dict) return;
      const objectNum = value.kind === "ref" ? value.num : undefined;
      const hasStream = objectNum !== undefined
        && objects.get(objectNum)?.stream != null;
      const looksLikeStream = hasStream
        || nameOf(dict.entries.get("Subtype")) === "Form"
        || dict.entries.has("BBox") || dict.entries.has("Resources");
      if (!looksLikeStream) {
        for (const sub of dict.entries.values()) walk(sub, depth + 1);
        return;
      }
      if (objectNum !== undefined && hasStream && !seen.has(objectNum)) {
        seen.add(objectNum);
        out.push({ objectNum, dict });
      }
    };
    for (const key of ["N", "R", "D"]) {
      const value = ap.entries.get(key);
      if (value !== undefined) walk(value, 0);
    }
    return out;
  };
  // 第 243 批：Form/批注外观 Resources 递归收集
  // /Properties OCMD 与嵌套 XObject /OC；Form 无
  // Resources 时继承的是调用处资源、已在调用处列过，
  // 不重列；同一 Form 同页同容器只走一次防成环。
  const walkedContainerForms = new Set<string>();
  let containerDepthWarned = false;
  const walkContainerResources = (
    resourcesValue: PdfValue | undefined,
    page: number | undefined,
    container: "form" | "annotation",
    refs: Set<number> | undefined,
    ownerKey: string,
    depth: number,
  ): void => {
    if (depth > PDF_LAYER_MAX_DEPTH) {
      if (!containerDepthWarned) {
        warnings.push(
          `Form XObject 嵌套超过 ${PDF_LAYER_MAX_DEPTH} 层，`
          + "更深 Resources 图层成员关系未读");
        containerDepthWarned = true;
      }
      return;
    }
    const resources = dictOf(resourcesValue);
    if (!resources) return;
    const properties = dictOf(resources.entries.get("Properties"));
    if (properties) {
      for (const [propName, value] of properties.entries) {
        collectMembershipOc(value, "property", {
          name: propName, container, page, refs,
          dedupKey: `${page ?? "orphan"}|${container}|${ownerKey}|prop|${propName}`,
        });
      }
    }
    const xobjects = dictOf(resources.entries.get("XObject"));
    if (!xobjects) return;
    for (const [xoName, value] of xobjects.entries) {
      const xo = dictOf(value);
      if (!xo) continue;
      collectMembershipOc(xo.entries.get("OC"), "xobject", {
        container, page, refs,
        dedupKey: `${page ?? "orphan"}|${container}|${ownerKey}|xo|${xoName}`,
      });
      if (nameOf(xo.entries.get("Subtype")) !== "Form"
        || !xo.entries.has("Resources")) continue;
      const formKey = value.kind === "ref"
        ? `obj${value.num}` : `${ownerKey}/${xoName}`;
      const walkKey = `${page ?? "orphan"}|${container}|${formKey}`;
      if (walkedContainerForms.has(walkKey)) continue;
      walkedContainerForms.add(walkKey);
      walkContainerResources(
        xo.entries.get("Resources"), page, container, refs,
        formKey, depth + 1);
    }
  };
  const collectAppearanceMemberships = (
    annot: Extract<PdfValue, { kind: "dict" }>,
    page: number | undefined,
    refs: Set<number> | undefined,
  ): void => {
    for (const { objectNum, dict } of appearanceStreams(annot)) {
      // 外观无 Resources 不拿页资源冒充（同第 236 批口径）。
      if (!dict.entries.has("Resources")) continue;
      walkContainerResources(
        dict.entries.get("Resources"), page, "annotation", refs,
        `appearance${objectNum}`, 0);
    }
  };
  // 页引用：Resources /Properties（OCG/OCMD）、XObject 与批注 /OC。
  for (const [pageIdx, pageNum] of pageNums.entries()) {
    const refs = new Set<number>();
    const collectOc = (
      value: PdfValue | undefined,
      source: PdfLayerMembership["source"],
      propName?: string,
    ): RawMembership | undefined => collectMembershipOc(value, source, {
      ...(propName !== undefined ? { name: propName } : {}),
      page: pageIdx + 1,
      refs,
    });
    let resourcesValue: PdfValue | undefined;
    const chain = [pageNum, ...(pageAncestors[pageIdx] ?? []).slice().reverse()];
    for (const num of chain) {
      const obj = objects.get(num);
      const dict = obj ? parsePdfValue(obj.dict) : undefined;
      if (dict?.kind !== "dict") continue;
      const resources = dictOf(dict.entries.get("Resources"));
      if (!resources) continue;
      resourcesValue = dict.entries.get("Resources");
      const properties = dictOf(resources.entries.get("Properties"));
      if (properties) {
        for (const [propName, value] of properties.entries) {
          collectOc(value, "property", propName);
        }
      }
      const xobjects = dictOf(resources.entries.get("XObject"));
      if (xobjects) {
        for (const [xoName, value] of xobjects.entries) {
          const xo = dictOf(value);
          if (!xo) continue;
          collectOc(xo.entries.get("OC"), "xobject");
          // 第 243 批：Form 自身 Resources 的成员关系单列。
          if (nameOf(xo.entries.get("Subtype")) === "Form"
            && xo.entries.has("Resources")) {
            const formKey = value.kind === "ref"
              ? `obj${value.num}` : `page${pageIdx + 1}/${xoName}`;
            const walkKey = `${pageIdx + 1}|form|${formKey}`;
            if (!walkedContainerForms.has(walkKey)) {
              walkedContainerForms.add(walkKey);
              walkContainerResources(
                xo.entries.get("Resources"), pageIdx + 1, "form",
                refs, formKey, 1);
            }
          }
        }
      }
      break; // Resources 整字典继承、近者胜
    }
    pageResources.push(resourcesValue);
    const annotDicts: Extract<PdfValue, { kind: "dict" }>[] = [];
    pageAnnotDicts.push(annotDicts);
    const pageObj = objects.get(pageNum);
    const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    if (pageDict?.kind === "dict") {
      const annotsRaw = pageDict.entries.get("Annots");
      if (annotsRaw?.kind === "ref") mountedAnnotsArrayNums.add(annotsRaw.num);
      const annots = derefPdfValue(objects, annotsRaw, new Set());
      if (annots?.kind === "array") {
        for (const item of annots.items.slice(0, PDF_LAYER_MAX_ENTRIES)) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          const annot = dictOf(item);
          if (annot) {
            annotDicts.push(annot);
            collectOc(annot.entries.get("OC"), "annotation");
            // 第 243 批：批注外观 Resources 成员关系单列。
            collectAppearanceMemberships(annot, pageIdx + 1, refs);
          }
        }
        if (annots.items.length > PDF_LAYER_MAX_ENTRIES) {
          warnings.push(
            `第 ${pageIdx + 1} 页批注超过 ${PDF_LAYER_MAX_ENTRIES} 条，`
            + "其余批注图层/外观 marked-content 未读");
        }
      }
    }
    for (const num of refs) {
      const layer = byNum.get(num);
      if (!layer) continue;
      layer.pages = [...(layer.pages ?? []), pageIdx + 1];
    }
  }
  // 第 243 批：未挂页/无页树批注外观 Resources 成员
  // 关系同样单列，页属不明不猜页号（截断警告在后面
  // marked-content 扫描处统一报，不重复）。
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_LAYER_MAX_ENTRIES);
    for (const dict of orphan.dicts) {
      collectAppearanceMemberships(dict, undefined, undefined);
    }
  }
  // 未挂 /OCGs 的 OCG 对象附末尾。
  let orphans = 0;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (byNum.has(obj.num)) continue;
    if (!/\/Type\s*\/OCG(?![a-zA-Z])/.test(obj.dict)) continue;
    const dict = parsePdfValue(obj.dict);
    // 顶层 /Type 判定：内嵌字典里的 /Type/OCG 不冒充本体。
    if (dict?.kind !== "dict"
      || nameOf(dict.entries.get("Type")) !== "OCG") continue;
    const entry = layerOf(dict, obj.num);
    entry.unattached = true;
    if (addLayer(entry)) orphans++;
  }
  if (orphans > 0 && !ocProps) {
    warnings.push(`无 /OCProperties，${orphans} 个图层对象未挂载、初始状态不明`);
  }
  // 未被引用的 OCMD 对象附末尾标 unattached。
  const seenMembershipObjects = new Set(
    rawMemberships.map((m) => m.objectNum).filter((n) => n !== undefined));
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (seenMembershipObjects.has(obj.num)) continue;
    if (!/\/Type\s*\/OCMD(?![a-zA-Z])/.test(obj.dict)) continue;
    const dict = parsePdfValue(obj.dict);
    // 顶层 /Type 判定：页字典内嵌的 OCMD 不冒充未挂载对象。
    if (dict?.kind !== "dict"
      || nameOf(dict.entries.get("Type")) !== "OCMD") continue;
    addMembership({ source: "unattached", objectNum: obj.num, dict });
  }
  // 成员关系求值：/VE 表达式优先于 /P 策略（规范口径），
  // 三值逻辑——状态不明且不足以判定时 visible 缺省不猜。
  const layerName = (num: number): string => {
    const layer = byNum.get(num);
    return layer ? (layer.name || "（无名）") : `对象 ${num}`;
  };
  const layerVisible = (num: number): boolean | undefined => {
    const state = byNum.get(num)?.defaultState;
    return state === undefined ? undefined : state === "on";
  };
  const evalVe = (
    value: PdfValue | undefined,
    depth: number,
  ): { visible: boolean | undefined; render: string; malformed?: string } => {
    if (depth > PDF_LAYER_MAX_DEPTH) {
      return { visible: undefined, render: "…", malformed: "表达式深度超上限" };
    }
    if (value?.kind === "ref") {
      return { visible: layerVisible(value.num), render: layerName(value.num) };
    }
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind === "ref") {
      return { visible: layerVisible(v.num), render: layerName(v.num) };
    }
    if (v?.kind !== "array" || v.items.length === 0) {
      return { visible: undefined, render: "?", malformed: "表达式不是图层引用或算子数组" };
    }
    const op = v.items[0]?.kind === "name" ? v.items[0].value : undefined;
    if (op !== "And" && op !== "Or" && op !== "Not") {
      return { visible: undefined, render: "?", malformed: `表达式算子 ${op ?? "（缺失）"} 认不出` };
    }
    const operands = v.items.slice(1, 101);
    if (operands.length === 0 || (op === "Not" && operands.length !== 1)) {
      return { visible: undefined, render: `${op}(?)`, malformed: `${op} 操作数个数不合` };
    }
    const parts = operands.map((item) => evalVe(item, depth + 1));
    const render = `${op}(${parts.map((p) => p.render).join(", ")})`;
    const malformed = parts.find((p) => p.malformed)?.malformed
      ?? (v.items.length > 101 ? "表达式操作数超上限" : undefined);
    if (malformed) return { visible: undefined, render, malformed };
    let visible: boolean | undefined;
    if (op === "Not") {
      const inner = (parts[0] as { visible?: boolean }).visible;
      visible = inner === undefined ? undefined : !inner;
    } else if (op === "And") {
      visible = parts.some((p) => p.visible === false) ? false
        : parts.every((p) => p.visible === true) ? true : undefined;
    } else {
      visible = parts.some((p) => p.visible === true) ? true
        : parts.every((p) => p.visible === false) ? false : undefined;
    }
    return { visible, render };
  };
  // 第 242 批：OCMD 求值抽为共用（成员关系清单、内嵌
  // 字典、Form/批注外观 Properties 同口径）；警告同文
  // 只报一次，避免逐段重复。
  const warnedOnce = new Set<string>();
  const warnOnce = (message: string): void => {
    if (warnedOnce.has(message)) return;
    warnedOnce.add(message);
    warnings.push(message);
  };
  const evalOcmd = (
    dict: Extract<PdfValue, { kind: "dict" }>,
  ): {
    layers: string[]; policy?: string;
    expression?: string; visible?: boolean;
  } => {
    const memberNums: number[] = [];
    const ocgsRaw = dict.entries.get("OCGs");
    const ocgs = derefPdfValue(objects, ocgsRaw, new Set());
    if (ocgs?.kind === "array") {
      for (const item of ocgs.items.slice(0, 100)) {
        if (item.kind === "ref") memberNums.push(item.num);
      }
      if (ocgs.items.length > 100) {
        warnOnce("OCMD /OCGs 成员超过 100，其余未列、可见性不猜");
      }
    } else if (ocgsRaw !== undefined) {
      warnOnce("OCMD /OCGs 不是数组，成员未读不猜");
    }
    const out: {
      layers: string[]; policy?: string;
      expression?: string; visible?: boolean;
    } = { layers: memberNums.map(layerName) };
    const policy = nameOf(dict.entries.get("P"));
    if (policy !== undefined) out.policy = policy;
    const veRaw = dict.entries.get("VE");
    if (veRaw !== undefined) {
      if (policy !== undefined) {
        warnOnce("OCMD 同时有 /P 与 /VE，按 /VE 表达式求值");
      }
      const result = evalVe(veRaw, 0);
      out.expression = bounded(result.render);
      if (result.malformed) {
        warnOnce(`OCMD /VE ${result.malformed}，可见性不猜`);
      } else if (result.visible !== undefined) {
        out.visible = result.visible;
      }
    } else if (memberNums.length === 0) {
      warnOnce("OCMD 无 /OCGs 成员也无 /VE，可见性不猜");
    } else {
      const effective = policy ?? "AnyOn";
      if (!["AnyOn", "AllOn", "AnyOff", "AllOff"].includes(effective)) {
        warnOnce(`OCMD /P ${effective} 认不出，可见性不猜`);
      } else {
        const states = memberNums.map(layerVisible);
        let visible: boolean | undefined;
        if (effective === "AnyOn") {
          visible = states.some((s) => s === true) ? true
            : states.every((s) => s === false) ? false : undefined;
        } else if (effective === "AllOn") {
          visible = states.some((s) => s === false) ? false
            : states.every((s) => s === true) ? true : undefined;
        } else if (effective === "AnyOff") {
          visible = states.some((s) => s === false) ? true
            : states.every((s) => s === true) ? false : undefined;
        } else {
          visible = states.some((s) => s === true) ? false
            : states.every((s) => s === false) ? true : undefined;
        }
        if (visible !== undefined) out.visible = visible;
      }
    }
    return out;
  };
  /** /OC 值（OCG 引用/OCMD/内嵌字典）求显隐与成员名；
   *  内嵌 OCG 字典无对象号、状态不明不按名猜。 */
  const evalOcValue = (
    value: PdfValue | undefined,
  ): { visible?: boolean; layers?: string[] } | undefined => {
    if (value === undefined) return undefined;
    const dict = dictOf(value);
    if (dict && isOcmd(dict)) {
      const r = evalOcmd(dict);
      return {
        ...(r.visible !== undefined ? { visible: r.visible } : {}),
        ...(r.layers.length ? { layers: r.layers } : {}),
      };
    }
    if (value.kind === "ref") {
      const visible = layerVisible(value.num);
      return {
        ...(visible !== undefined ? { visible } : {}),
        layers: [layerName(value.num)],
      };
    }
    if (dict && (nameOf(dict.entries.get("Type")) === "OCG"
      || dict.entries.has("Name"))) {
      return { layers: [scalar(dict.entries.get("Name")) ?? "（无名）"] };
    }
    return undefined;
  };
  const memberships: PdfLayerMembership[] = [];
  for (const raw of rawMemberships) {
    const entry: PdfLayerMembership = { source: raw.source, layers: [] };
    if (raw.name !== undefined) entry.name = raw.name;
    if (raw.container !== undefined) entry.container = raw.container;
    if (raw.page !== undefined) entry.page = raw.page;
    if (raw.objectNum !== undefined) entry.objectNum = raw.objectNum;
    const r = evalOcmd(raw.dict);
    entry.layers = r.layers;
    if (r.policy !== undefined) entry.policy = r.policy;
    if (r.expression !== undefined) entry.expression = r.expression;
    if (r.visible !== undefined) entry.visible = r.visible;
    memberships.push(entry);
  }
  // 内容流 /OC marked-content 段扫描（第 241 批页内容
  // 流，第 242 批扩 Form XObject 递归、批注外观流与
  // 内嵌字典求值）：BDC/DP 认资源名或内嵌 OCG/OCMD
  // 字典，嵌套段与 Form/批注自身 /OC 逻辑与叠加。
  const markedContent: PdfLayerMarkedContent[] = [];
  let markedTruncated = false;
  // 第 295 批：通用 marked-content 段/点与 /OC 段同扫。
  const segments: PdfMarkedContentSegment[] = [];
  let segmentsTruncated = false;
  const andVisible = (
    a: boolean | undefined, b: boolean | undefined,
  ): boolean | undefined =>
    a === false || b === false ? false
      : a === true && b === true ? true : undefined;
  const propertiesOf = (
    resources: PdfValue | undefined,
  ): Map<string, PdfValue> => {
    const map = new Map<string, PdfValue>();
    const res = dictOf(resources);
    const properties = res ? dictOf(res.entries.get("Properties")) : undefined;
    if (properties) {
      for (const [name, value] of properties.entries) map.set(name, value);
    }
    return map;
  };
  interface MarkedXObject {
    objectNum?: number;
    dict: Extract<PdfValue, { kind: "dict" }>;
  }
  const xobjectsOf = (
    resources: PdfValue | undefined,
  ): Map<string, MarkedXObject> => {
    const map = new Map<string, MarkedXObject>();
    const res = dictOf(resources);
    const xobjects = res ? dictOf(res.entries.get("XObject")) : undefined;
    if (!xobjects) return map;
    for (const [name, value] of xobjects.entries) {
      const dict = dictOf(value);
      if (!dict) continue;
      map.set(name, {
        ...(value.kind === "ref" ? { objectNum: value.num } : {}),
        dict,
      });
    }
    return map;
  };
  interface MarkedScanCtx {
    page?: number;
    source?: "form" | "annotation";
    resources: PdfValue | undefined;
    inheritedVisible: boolean | undefined;
    depthBase: number;
    segmentDepthBase: number;
    formStack: Set<number>;
    formDepth: number;
    warned: Set<string>;
    label: string;
  }
  const scanMarked = (content: string, ctx: MarkedScanCtx): void => {
    if (!content.includes("BDC") && !content.includes("BMC")
      && !content.includes("DP") && !content.includes("MP")
      && !content.includes("EMC") && !content.includes("Do")) return;
    const props = propertiesOf(ctx.resources);
    const xobjects = xobjectsOf(ctx.resources);
    const stack: {
      oc: boolean;
      visible: boolean | undefined;
      entry?: PdfMarkedContentSegment | undefined;
    }[] = [];
    let operands: ContentToken[] = [];
    const enclosing = (): boolean | undefined => {
      let visible: boolean | undefined = ctx.inheritedVisible;
      for (const frame of stack) {
        if (frame.oc) visible = andVisible(visible, frame.visible);
      }
      return visible;
    };
    const ocDepth = (): number =>
      ctx.depthBase + stack.filter((f) => f.oc).length;
    const record = (
      propName: string | undefined,
      inline: Map<string, PdfValue> | undefined,
      bmc: boolean,
    ): boolean | undefined => {
      let own: boolean | undefined;
      let memberLayers: string[] | undefined;
      if (bmc) {
        warnOnce(`${ctx.label} /OC BMC 无属性字典，可见性不猜`);
      } else if (inline !== undefined) {
        const target = evalOcValue({ kind: "dict", entries: inline });
        if (!target) {
          warnOnce(`${ctx.label} /OC 内嵌字典不是 OCG/OCMD，可见性不猜`);
        } else {
          own = target.visible;
          memberLayers = target.layers;
        }
      } else if (propName !== undefined) {
        const value = props.get(propName);
        if (value === undefined) {
          warnOnce(
            `${ctx.label} /OC 资源名 ${propName} 不在 /Properties，可见性不猜`);
        } else {
          const target = evalOcValue(value);
          if (!target) {
            warnOnce(
              `${ctx.label} /OC 资源名 ${propName} 不是 OCG/OCMD，可见性不猜`);
          } else {
            own = target.visible;
            memberLayers = target.layers;
          }
        }
      }
      const visible = andVisible(enclosing(), own);
      if (markedContent.length >= PDF_LAYER_MAX_MARKED_CONTENT) {
        if (!markedTruncated) {
          warnings.push(
            `/OC marked-content 段超过 ${PDF_LAYER_MAX_MARKED_CONTENT} 处，其余未列`);
          markedTruncated = true;
        }
      } else {
        markedContent.push({
          ...(ctx.page !== undefined ? { page: ctx.page } : {}),
          ...(ctx.source !== undefined ? { source: ctx.source } : {}),
          ...(propName !== undefined ? { property: propName } : {}),
          ...(memberLayers?.length ? { layers: memberLayers } : {}),
          ...(visible !== undefined ? { visible } : {}),
          depth: ocDepth() + 1,
        });
      }
      return own;
    };
    // 第 295 批：通用段属性摘要（口径同第 293 批
    // parsePropertiesDict）。资源名指向的字典已在页/
    // 容器属性表解析并警告过，字段形状不合在此静默
    // 缺省不重复警告；内嵌字典只在此出现，形状不合
    // 明示。未识别键只列名不列值。
    const summarizeSegmentProps = (
      entry: PdfMarkedContentSegment,
      dict: Extract<PdfValue, { kind: "dict" }>,
      label: string,
      warnFields: boolean,
    ): void => {
      const knownKeys = new Set(["Type", "Subtype", "OC", "Alt",
        "ActualText", "E", "Lang", "BBox", "Attached", "MCID",
        "Name", "Intent", "Usage", "OCGs", "P", "VE"]);
      const textField = (key: string): string | undefined => {
        if (!dict.entries.has(key)) return undefined;
        const v = derefPdfValue(objects, dict.entries.get(key),
          new Set());
        if (v?.kind !== "string") {
          if (warnFields) {
            warnOnce(`${label} /${key} 不是字符串，该字段缺省不猜`);
          }
          return undefined;
        }
        return bounded(v.value);
      };
      const nameField = (
        target: Extract<PdfValue, { kind: "dict" }>,
        key: string,
        fieldLabel: string,
      ): string | undefined => {
        if (!target.entries.has(key)) return undefined;
        const v = nameOf(target.entries.get(key));
        if (v === undefined && warnFields) {
          warnOnce(`${fieldLabel} /${key} 不是名字，该字段缺省不猜`);
        }
        return v;
      };
      const type = nameField(dict, "Type", label);
      if (type !== undefined) entry.type = type;
      const subtype = nameField(dict, "Subtype", label);
      if (subtype !== undefined) entry.subtype = subtype;
      if (dict.entries.has("OC")) {
        const oc = dict.entries.get("OC") as PdfValue;
        if (oc.kind === "ref") {
          entry.ocObjectNum = oc.num;
          if (!objects.has(oc.num) && warnFields) {
            warnOnce(
              `${label} /OC 对象 ${oc.num} 不存在，图层类型未列不猜`);
          }
        }
        const ocDict = dictOf(oc);
        if (ocDict) {
          const ocType = nameField(ocDict, "Type", `${label} /OC`);
          if (ocType !== undefined) entry.ocType = ocType;
        } else if (warnFields
          && (oc.kind !== "ref" || objects.has(oc.num))) {
          warnOnce(`${label} /OC 不是图层字典，图层类型未列不猜`);
        }
      }
      if (type === "OCG") {
        const layerName = textField("Name");
        if (layerName !== undefined) entry.layerName = layerName;
      }
      if (type === "OCMD" && dict.entries.has("OCGs")) {
        const raw = dict.entries.get("OCGs") as PdfValue;
        const ocgs = derefPdfValue(objects, raw, new Set());
        if (ocgs?.kind === "array") {
          entry.ocgCount = ocgs.items.length;
        } else if (raw.kind === "ref" && ocgs?.kind === "dict") {
          entry.ocgCount = 1;
        } else if (warnFields) {
          warnOnce(
            `${label} /OCGs 不是数组或图层引用，图层数未列不猜`);
        }
      }
      const alt = textField("Alt");
      if (alt !== undefined) entry.alt = alt;
      const actualText = textField("ActualText");
      if (actualText !== undefined) entry.actualText = actualText;
      const expansion = textField("E");
      if (expansion !== undefined) entry.expansion = expansion;
      const lang = textField("Lang");
      if (lang !== undefined) entry.lang = lang;
      if (dict.entries.has("BBox")) {
        const bbox = derefPdfValue(objects,
          dict.entries.get("BBox"), new Set());
        const nums = bbox?.kind === "array"
          ? bbox.items.map((item) => {
            const d = derefPdfValue(objects, item, new Set());
            return d?.kind === "number" && Number.isFinite(d.value)
              ? d.value : undefined;
          }) : [];
        if (nums.length === 4
          && nums.every((n) => n !== undefined)) {
          entry.bbox = nums as number[];
        } else if (warnFields) {
          warnOnce(`${label} /BBox 不是四个有限数，该字段缺省不猜`);
        }
      }
      if (dict.entries.has("Attached")) {
        const attached = derefPdfValue(objects,
          dict.entries.get("Attached"), new Set());
        const names = attached?.kind === "name"
          ? [attached.value]
          : attached?.kind === "array"
            ? attached.items.map((item) => nameOf(item)) : [];
        if (names.length > 0
          && names.every((n) => n !== undefined)) {
          if (names.length > 100 && warnFields) {
            warnOnce(
              `${label} /Attached 超过 100 个，只列前 100 个（共 ${names.length} 个）`);
          }
          entry.attached = (names as string[]).slice(0, 100);
        } else if (warnFields) {
          warnOnce(
            `${label} /Attached 不是名字或名字数组，该字段缺省不猜`);
        }
      }
      if (dict.entries.has("MCID")) {
        const mcid = derefPdfValue(objects,
          dict.entries.get("MCID"), new Set());
        if (mcid?.kind === "number"
          && Number.isInteger(mcid.value) && mcid.value >= 0) {
          entry.mcid = mcid.value;
        } else if (warnFields) {
          warnOnce(`${label} /MCID 不是非负整数，该字段缺省不猜`);
        }
      }
      const customKeys = [...dict.entries.keys()]
        .filter((key) => !knownKeys.has(key));
      if (customKeys.length) {
        if (customKeys.length > 100 && warnFields) {
          warnOnce(
            `${label} 未识别键超过 100 个，只列前 100 个（共 ${customKeys.length} 个）`);
        }
        entry.customKeys = customKeys.slice(0, 100);
      }
    };
    const recordSegment = (
      operator: PdfMarkedContentSegment["operator"],
      operands: ContentToken[],
    ): PdfMarkedContentSegment | undefined => {
      const tagTok = operands[0];
      if (tagTok?.kind !== "name" || !tagTok.value) {
        warnOnce(
          `${ctx.label} marked-content ${operator} 无标签名，段未列不猜`);
        return undefined;
      }
      const tag = tagTok.value;
      const label = `${ctx.label} /${tag} ${operator}`;
      const entry: PdfMarkedContentSegment = {
        ...(ctx.page !== undefined ? { page: ctx.page } : {}),
        ...(ctx.source !== undefined ? { source: ctx.source } : {}),
        tag,
        operator,
        depth: ctx.segmentDepthBase + stack.length + 1,
        ...(operator === "BDC" || operator === "BMC"
          ? { closed: false } : {}),
      };
      const wantsProps = operator === "BDC" || operator === "DP";
      if (wantsProps && operands.length < 2) {
        // /OC 缺属性既有口径不另警告，避免重复。
        if (tag !== "OC") {
          warnOnce(`${label} 缺属性操作数，只列标签不猜`);
        }
      } else if (!wantsProps && operands.length > 1) {
        warnOnce(`${label} 多余操作数已忽略，只列标签不猜`);
      } else if (wantsProps && operands.length > 2) {
        warnOnce(`${label} 多余操作数已忽略，只认首个属性不猜`);
      }
      const propTok = wantsProps ? operands[1] : undefined;
      if (propTok?.kind === "dict") {
        entry.inline = true;
        summarizeSegmentProps(entry,
          { kind: "dict", entries: propTok.entries }, label, true);
      } else if (propTok?.kind === "name" && propTok.value) {
        entry.property = propTok.value;
        const value = props.get(propTok.value);
        if (value === undefined) {
          if (tag !== "OC") {
            warnOnce(
              `${label} 资源名 ${propTok.value} 不在 /Properties，属性未列不猜`);
          }
        } else {
          if (value.kind === "ref") {
            entry.propertyObjectNum = value.num;
            if (!objects.has(value.num) && tag !== "OC") {
              warnOnce(
                `${label} 资源名 ${propTok.value} 对象 ${value.num} 不存在，属性未列不猜`);
            }
          }
          const dict = dictOf(value);
          if (dict) {
            summarizeSegmentProps(entry, dict, label, false);
          } else if (tag !== "OC"
            && (value.kind !== "ref" || objects.has(value.num))) {
            warnOnce(
              `${label} 资源名 ${propTok.value} 不是属性字典，属性未列不猜`);
          }
        }
      } else if (propTok !== undefined && tag !== "OC") {
        warnOnce(`${label} 属性操作数不是资源名或字典，属性未列不猜`);
      }
      if (segments.length >= PDF_MARKED_SEGMENT_MAX_ENTRIES) {
        if (!segmentsTruncated) {
          warnings.push(
            `marked-content 段/点超过 ${PDF_MARKED_SEGMENT_MAX_ENTRIES} 处，其余未列`);
          segmentsTruncated = true;
        }
        return undefined;
      }
      segments.push(entry);
      return entry;
    };
    for (const tok of scanContentTokens(content)) {
      if (tok.kind !== "op") { operands.push(tok); continue; }
      const names = operands.filter(
        (t): t is Extract<ContentToken, { kind: "name" }> => t.kind === "name");
      const tag = names[0]?.value;
      if (tok.value === "BDC" || tok.value === "BMC") {
        const entry = recordSegment(tok.value, operands);
        if (tag === "OC") {
          const inline = operands.find(
            (t): t is Extract<ContentToken, { kind: "dict" }> =>
              t.kind === "dict");
          const visible = record(
            inline ? undefined : names[1]?.value,
            inline?.entries, tok.value === "BMC");
          stack.push({ oc: true, visible, entry });
        } else {
          stack.push({ oc: false, visible: undefined, entry });
        }
      } else if (tok.value === "DP" || tok.value === "MP") {
        recordSegment(tok.value, operands);
        if (tag === "OC") {
          const inline = operands.find(
            (t): t is Extract<ContentToken, { kind: "dict" }> =>
              t.kind === "dict");
          record(inline ? undefined : names[1]?.value, inline?.entries, false);
        }
      } else if (tok.value === "EMC") {
        if (stack.length === 0) {
          warnOnce(`${ctx.label} marked-content EMC 无对应 BDC/BMC`);
        } else {
          const frame = stack.pop();
          if (frame?.entry) frame.entry.closed = true;
        }
      } else if (tok.value === "Do" && tag !== undefined) {
        const xo = xobjects.get(tag);
        if (!xo) {
          if (!ctx.warned.has(`do:${tag}`)) {
            ctx.warned.add(`do:${tag}`);
            warnings.push(
              `${ctx.label} Do /${tag} 不在 XObject 资源，Form 内 marked-content 未扫不猜`);
          }
        } else if (nameOf(xo.dict.entries.get("Subtype")) === "Form") {
          if (xo.objectNum !== undefined && ctx.formStack.has(xo.objectNum)) {
            warnOnce(`${ctx.label} Form XObject /${tag} 自递归，marked-content 不再展开`);
          } else if (ctx.formDepth >= PDF_LAYER_MAX_DEPTH) {
            warnOnce(
              `${ctx.label} Form XObject 嵌套超过 ${PDF_LAYER_MAX_DEPTH} 层，更深 marked-content 未扫`);
          } else {
            const stream = xo.objectNum !== undefined
              ? objects.get(xo.objectNum)?.stream : undefined;
            if (stream == null) {
              warnOnce(`${ctx.label} Form XObject /${tag} 无内容流，marked-content 未扫`);
            } else {
              const formOc = evalOcValue(xo.dict.entries.get("OC"));
              const formStack = new Set(ctx.formStack);
              if (xo.objectNum !== undefined) formStack.add(xo.objectNum);
              scanMarked(stream, {
                ...ctx,
                source: ctx.source === "annotation" ? "annotation" : "form",
                // Form 无 Resources 时继承调用处（同第 229 批口径）。
                resources: xo.dict.entries.has("Resources")
                  ? xo.dict.entries.get("Resources") : ctx.resources,
                inheritedVisible: xo.dict.entries.has("OC")
                  ? andVisible(enclosing(), formOc?.visible) : enclosing(),
                depthBase: ocDepth(),
                segmentDepthBase: ctx.segmentDepthBase + stack.length,
                formStack,
                formDepth: ctx.formDepth + 1,
                label: ctx.page !== undefined
                  ? `第 ${ctx.page} 页${ctx.source === "annotation" ? "批注外观" : ""} Form XObject`
                  : "批注外观（页属不明）Form XObject",
              });
            }
          }
        }
        // Image 等非 Form XObject 无 marked-content，忽略。
      }
      operands = [];
    }
    if (stack.length > 0) {
      warnOnce(
        `${ctx.label} marked-content 有 ${stack.length} 段未以 EMC 关闭`);
    }
  };
  // 批注外观流收集见上方 appearanceStreams（第 243 批前移共用）。
  const scannedAppearance = new Set<string>();
  const scanAnnotationMarked = (
    annot: Extract<PdfValue, { kind: "dict" }>, page: number | undefined,
  ): void => {
    const annotOc = evalOcValue(annot.entries.get("OC"));
    for (const { objectNum, dict } of appearanceStreams(annot)) {
      const key = `${page ?? "orphan"}#${objectNum}`;
      if (scannedAppearance.has(key)) continue;
      scannedAppearance.add(key);
      const stream = objects.get(objectNum)?.stream;
      if (stream == null) continue;
      scanMarked(stream, {
        ...(page !== undefined ? { page } : {}),
        source: "annotation",
        // 外观无 Resources 不拿页资源冒充（同第 236 批口径）。
        resources: dict.entries.has("Resources")
          ? dict.entries.get("Resources") : undefined,
        inheritedVisible: annot.entries.has("OC") ? annotOc?.visible : true,
        depthBase: 0,
        segmentDepthBase: 0,
        formStack: new Set(),
        formDepth: 0,
        warned: new Set(),
        label: page !== undefined
          ? `第 ${page} 页批注外观` : "批注外观（页属不明）",
      });
    }
  };
  for (const [pageIdx, pageNum] of pageNums.entries()) {
    const pageObj = objects.get(pageNum);
    if (pageObj) {
      const content = dictRefs(pageObj.dict, "Contents")
        .map((num) => objects.get(num)?.stream ?? "")
        .join("\n");
      scanMarked(content, {
        page: pageIdx + 1,
        resources: pageResources[pageIdx],
        inheritedVisible: true,
        depthBase: 0,
        segmentDepthBase: 0,
        formStack: new Set(),
        formDepth: 0,
        warned: new Set(),
        label: `第 ${pageIdx + 1} 页`,
      });
    }
    for (const annot of pageAnnotDicts[pageIdx] ?? []) {
      scanAnnotationMarked(annot, pageIdx + 1);
    }
  }
  // 未挂页/无页树批注外观同样扫（页属不明不猜页号）。
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_LAYER_MAX_ENTRIES);
    if (orphan.truncated) {
      warnings.push(
        `未挂页批注超过 ${PDF_LAYER_MAX_ENTRIES} 条，`
        + "其余批注外观 marked-content 未读");
    }
    for (const dict of orphan.dicts) scanAnnotationMarked(dict, undefined);
  }
  if (layerRoot) {
    layerRoot.listedLayerCount =
      layers.filter((l) => !l.unattached).length;
    layerRoot.unattachedLayerCount =
      layers.filter((l) => l.unattached).length;
  }
  return {
    layers,
    ...(baseState !== undefined ? { baseState } : {}),
    ...(autoStates !== undefined ? { autoStates } : {}),
    ...(alternateConfigs !== undefined ? { alternateConfigs } : {}),
    ...(layerConfigs.length ? { configs: layerConfigs } : {}),
    ...(layerRoot !== undefined ? { root: layerRoot } : {}),
    layerStreamNums,
    memberships,
    markedContent,
    segments,
    warnings,
  };
}

/** 提取 PDF 文本层结构（不写盘）。非 PDF/加密/超限明示抛错。 */
export const PDF_STRUCTURE_MAX_ENTRIES = 1000;
const PDF_STRUCTURE_MAX_DEPTH = 32;
const PDF_STRUCTURE_MAX_TEXT = 2000;
const PDF_STRUCTURE_MAX_ROLEMAP = 100;
const PDF_STRUCTURE_MAX_CLASSES = 100;
const PDF_STRUCTURE_MAX_TREE_ENTRIES = 1000;
const PDF_STRUCTURE_MAX_PARENT_SLOTS = 10_000;

/**
 * 第 244 批：标记 PDF 结构树（只读列明，不改阅读顺序、
 * 不按结构重排正文）。Catalog /MarkInfo /Marked 与 /Lang、
 * /StructTreeRoot /RoleMap 及 /K 递归 StructElem：/S 类型
 * （RoleMap 映射标准类型）、/T//Alt//ActualText//E 文本、
 * /Lang//ID//C//R//Pg；/K 子项认子元素（引用/直写字典）、
 * 整数 MCID、MCR 字典、OBJR 对象引用。成环/超深/超上限/
 * 引用缺失/形状不合明示；Marked 为真却无结构树明示；
 * 未挂结构树的 StructElem 对象不冒充树内元素。
 * 第 245 批扩 /ClassMap 属性类（元素 /C 解析 + /A 属性
 * 字典合并）、/ParentTree 数字树（/Nums+/Kids，键对页
 * /StructParents 换算页，值按 MCID 下标列元素）与
 * /IDTree 名字树（/Names+/Kids，键与元素 /ID 对照）；
 * 只列不改阅读顺序，重复键先到者胜、成环/超上限明示。
 * 第 290 批扩 /MarkInfo 全貌（Marked/UserProperties/
 * Suspects/未识别键）与 /StructTreeRoot 根清单（对象号/
 * 类型/根子项/实际元素与最深层级/各表有无/未识别键，
 * 嵌套流排除正文）；只列不应用。
 * 第 291 批扩 StructElem 细节（/Type//P 父链对照/
 * /Phoneme//PhoneticAlphabet//AF 关联文件计数/未识别键）
 * 与 MCR /Stm//StmOwn、MCR/OBJR 未识别键；只列不应用，
 * /AF 与未识别键嵌套流排除正文。
 * 第 292 批扩结构属性对象清单（元素 /A 与 ClassMap 类
 * 逐字典对象号/内嵌、/O 归属、数组修订号、键名；坏
 * 条目/孤立修订号明示，嵌套流排除正文，展平口径不变）。
 */
function extractStructure(
  objects: Map<number, PdfObject>,
  pageNums: number[],
): {
  structure: PdfStructureElement[];
  marked?: boolean;
  documentLang?: string;
  markInfo?: PdfMarkInfo;
  structureRoot?: PdfStructureRoot;
  roleMap?: Record<string, string>;
  classMap?: PdfStructureClass[];
  parentTree: PdfStructureParentEntry[];
  parentTreeNextKey?: number;
  idTree: PdfStructureIdEntry[];
  structureStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const structure: PdfStructureElement[] = [];
  const structureStreamNums = new Set<number>();
  // 第 290 批：MarkInfo/StructTreeRoot 未识别键只列名不列
  // 值（上限 100），嵌套流不是页面文本，排除正文抽取。
  const customKeysOf = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    known: ReadonlySet<string>,
    label: string,
  ): string[] | undefined => {
    const custom = [...dict.entries.keys()].filter((k) => !known.has(k));
    for (const key of custom) {
      collectPrivateStreams(
        objects, dict.entries.get(key), 0, new Set(), structureStreamNums);
    }
    if (custom.length > 100) {
      warnings.push(`${label} 未识别键超过 100 个，其余未列`);
      return custom.slice(0, 100);
    }
    return custom.length ? custom : undefined;
  };
  let catalog: PdfValue | undefined;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      catalog = parsePdfValue(obj.dict);
      break;
    }
  }
  if (catalog?.kind !== "dict") {
    return { structure, parentTree: [], idTree: [], structureStreamNums, warnings };
  }
  let marked: boolean | undefined;
  let markInfoEntry: PdfMarkInfo | undefined;
  const markInfoRaw = catalog.entries.get("MarkInfo");
  const markInfo = derefPdfValue(objects, markInfoRaw, new Set());
  if (markInfo?.kind === "dict") {
    const flag = markInfo.entries.get("Marked");
    if (flag === undefined) marked = false;
    else if (flag.kind === "word" && (flag.value === "true" || flag.value === "false")) {
      marked = flag.value === "true";
    } else {
      warnings.push("Catalog /MarkInfo /Marked 形状不合，标记状态不明不猜");
    }
    // 第 290 批：MarkInfo 全貌（只列不应用）。
    const boolFlag = (key: string): boolean | undefined => {
      const v = markInfo.entries.get(key);
      if (v === undefined) return undefined;
      if (v.kind === "word" && (v.value === "true" || v.value === "false")) {
        return v.value === "true";
      }
      warnings.push(`Catalog /MarkInfo /${key} 形状不合，已忽略不猜`);
      return undefined;
    };
    const userProperties = boolFlag("UserProperties");
    const suspects = boolFlag("Suspects");
    const customKeys = customKeysOf(
      markInfo, new Set(["Marked", "UserProperties", "Suspects"]),
      "Catalog /MarkInfo");
    markInfoEntry = {
      ...(markInfoRaw?.kind === "ref"
        ? { objectNum: markInfoRaw.num } : { inline: true }),
      ...(marked !== undefined ? { marked } : {}),
      ...(userProperties !== undefined ? { userProperties } : {}),
      ...(suspects !== undefined ? { suspects } : {}),
      ...(customKeys !== undefined ? { customKeys } : {}),
    };
  } else if (catalog.entries.has("MarkInfo")) {
    warnings.push("Catalog /MarkInfo 形状不合或引用缺失，标记状态不明不猜");
  }
  let textTruncated = false;
  const strVal = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind !== "string" && v?.kind !== "name") return undefined;
    if (v.value.length > PDF_STRUCTURE_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`结构元素文本超过 ${PDF_STRUCTURE_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return v.value.slice(0, PDF_STRUCTURE_MAX_TEXT);
    }
    return v.value || undefined;
  };
  const documentLang = strVal(catalog.entries.get("Lang"));
  const base = {
    structure,
    parentTree: [] as PdfStructureParentEntry[],
    idTree: [] as PdfStructureIdEntry[],
    ...(marked !== undefined ? { marked } : {}),
    ...(documentLang !== undefined ? { documentLang } : {}),
    ...(markInfoEntry !== undefined ? { markInfo: markInfoEntry } : {}),
    structureStreamNums,
    warnings,
  };
  const rootValue = catalog.entries.get("StructTreeRoot");
  if (rootValue === undefined) {
    if (marked) warnings.push("Catalog /MarkInfo 标 Marked 但无 /StructTreeRoot，结构树未读");
    return base;
  }
  const root = derefPdfValue(objects, rootValue, new Set());
  if (root?.kind !== "dict") {
    warnings.push("Catalog /StructTreeRoot 形状不合或引用缺失，结构树未读");
    return base;
  }
  // 第 290 批：结构树根全貌（只列不应用，计数在末尾对照）。
  let rootType: string | undefined;
  const rootTypeValue = root.entries.get("Type");
  if (rootTypeValue !== undefined) {
    if (rootTypeValue.kind === "name") {
      rootType = rootTypeValue.value;
      if (rootType !== "StructTreeRoot") {
        warnings.push(
          `Catalog /StructTreeRoot /Type 为 ${rootType}，不是 StructTreeRoot，原样列不改写`);
      }
    } else {
      warnings.push("Catalog /StructTreeRoot /Type 形状不合，已忽略不猜");
    }
  }
  const rootCustomKeys = customKeysOf(
    root,
    new Set(["Type", "K", "IDTree", "ParentTree",
      "ParentTreeNextKey", "RoleMap", "ClassMap"]),
    "Catalog /StructTreeRoot");
  let roleMap: Record<string, string> | undefined;
  const roleMapDict = derefPdfValue(objects, root.entries.get("RoleMap"), new Set());
  if (roleMapDict?.kind === "dict") {
    roleMap = {};
    let roleTruncated = false;
    for (const [from, to] of roleMapDict.entries) {
      if (to.kind !== "name") continue;
      if (Object.keys(roleMap).length >= PDF_STRUCTURE_MAX_ROLEMAP) {
        if (!roleTruncated) {
          warnings.push(`结构树 RoleMap 超过 ${PDF_STRUCTURE_MAX_ROLEMAP} 条，其余未列`);
          roleTruncated = true;
        }
        break;
      }
      roleMap[from] = to.value;
    }
    if (Object.keys(roleMap).length === 0) roleMap = undefined;
  } else if (root.entries.has("RoleMap")) {
    warnings.push("结构树 /RoleMap 形状不合或引用缺失，类型映射未读");
  }
  // 第 245 批：属性字典展平（ClassMap 类与元素 /A 共用）。
  // 值认名字/字符串/数字/布尔词/数组/嵌套字典，有界截断；
  // 数组里的修订号（裸数字）不是属性字典，跳过不猜。
  const attrScalar = (value: PdfValue | undefined, depth: number): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    if (!v || depth > 4) return undefined;
    if (v.kind === "name" || v.kind === "string" || v.kind === "word") {
      return v.value.slice(0, PDF_STRUCTURE_MAX_TEXT);
    }
    if (v.kind === "number") return String(v.value);
    if (v.kind === "array") {
      const parts = v.items
        .map((item) => attrScalar(item, depth + 1))
        .filter((part): part is string => part !== undefined);
      return parts.length ? parts.join(", ").slice(0, PDF_STRUCTURE_MAX_TEXT) : undefined;
    }
    if (v.kind === "dict") {
      const parts: string[] = [];
      for (const [k, val] of v.entries) {
        const scalar = attrScalar(val, depth + 1);
        if (scalar !== undefined) parts.push(`${k}=${scalar}`);
        if (parts.length >= 100) break;
      }
      return parts.length ? parts.join("; ").slice(0, PDF_STRUCTURE_MAX_TEXT) : undefined;
    }
    return undefined;
  };
  // 第 292 批：属性对象逐条清单（对象号/内嵌、/O 归属、
  // 数组修订号、键名）与展平同源；坏条目/孤立修订号/
  // 引用缺失明示，嵌套流排除正文，只列不应用。
  const attributesFrom = (
    value: PdfValue | undefined,
    label: string,
  ): {
    attributes: Record<string, string>;
    attributeObjects: PdfStructureAttributeObject[];
  } => {
    const out: Record<string, string> = {};
    const attributeObjects: PdfStructureAttributeObject[] = [];
    if (value === undefined) return { attributes: out, attributeObjects };
    collectPrivateStreams(objects, value, 0, new Set(), structureStreamNums);
    const addDict = (
      raw: PdfValue,
      dict: Extract<PdfValue, { kind: "dict" }>,
    ): void => {
      const ownerRaw = dict.entries.get("O");
      const owner = ownerRaw?.kind === "name" || ownerRaw?.kind === "string"
        ? ownerRaw.value || undefined : undefined;
      if (ownerRaw !== undefined && owner === undefined) {
        warnings.push(`${label} 属性对象 /O 形状不合，已忽略不猜`);
      }
      const keys = [...dict.entries.keys()];
      if (keys.length > 100) {
        warnings.push(`${label} 属性对象键超过 100 个，其余未列`);
      }
      attributeObjects.push({
        ...(raw.kind === "ref" ? { objectNum: raw.num } : { inline: true }),
        ...(owner !== undefined ? { owner } : {}),
        keys: keys.slice(0, 100),
      });
      for (const [k, val] of dict.entries) {
        if (Object.keys(out).length >= 100 && !(k in out)) break;
        const scalar = attrScalar(val, 0);
        if (scalar !== undefined) out[k] = scalar;
      }
    };
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind === "dict") {
      addDict(value, v);
    } else if (v?.kind === "array") {
      for (const item of v.items) {
        if (item.kind === "number") {
          const prev = attributeObjects[attributeObjects.length - 1];
          if (prev && Number.isInteger(item.value) && item.value >= 0
            && prev.revision === undefined) {
            prev.revision = item.value;
          } else {
            warnings.push(
              `${label} 属性数组修订号 ${item.value} 无对应属性字典或形状不合，已忽略不猜`);
          }
          continue;
        }
        const d = derefPdfValue(objects, item, new Set());
        if (d?.kind === "dict") addDict(item, d);
        else {
          warnings.push(
            `${label} 属性数组条目形状不合或引用缺失，已跳过不猜`);
        }
      }
    } else {
      warnings.push(`${label} 属性形状不合或引用缺失，已忽略不猜`);
    }
    return { attributes: out, attributeObjects };
  };
  let classMap: PdfStructureClass[] | undefined;
  const classMapByName = new Map<string, Record<string, string>>();
  const classMapDict = derefPdfValue(objects, root.entries.get("ClassMap"), new Set());
  if (classMapDict?.kind === "dict") {
    classMap = [];
    let classTruncated = false;
    for (const [name, value] of classMapDict.entries) {
      if (classMap.length >= PDF_STRUCTURE_MAX_CLASSES) {
        if (!classTruncated) {
          warnings.push(`结构树 ClassMap 超过 ${PDF_STRUCTURE_MAX_CLASSES} 类，其余未列`);
          classTruncated = true;
        }
        break;
      }
      const { attributes, attributeObjects } = attributesFrom(
        value, `结构树 ClassMap 类 ${name}`);
      if (Object.keys(attributes).length === 0) {
        warnings.push(`结构树 ClassMap 类 ${name} 无可读属性字典，已跳过`);
        continue;
      }
      classMap.push({
        name, attributes,
        ...(attributeObjects.length ? { attributeObjects } : {}),
      });
      classMapByName.set(name, attributes);
    }
    if (classMap.length === 0) classMap = undefined;
  } else if (root.entries.has("ClassMap")) {
    warnings.push("结构树 /ClassMap 形状不合或引用缺失，属性类未读");
  }
  const unknownClasses = new Set<string>();
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  const pageOf = (value: PdfValue | undefined): number | undefined =>
    value?.kind === "ref" ? pageIndex.get(value.num) : undefined;
  const visited = new Set<number>();
  const elementByNum = new Map<number, PdfStructureElement>();
  let truncated = false;
  let depthWarned = false;
  const walkElement = (dict: PdfValue, depth: number, objectNum?: number,
    expectedParentObjectNum?: number): void => {
    if (dict.kind !== "dict") return;
    if (structure.length >= PDF_STRUCTURE_MAX_ENTRIES) {
      if (!truncated) {
        warnings.push(`结构元素超过 ${PDF_STRUCTURE_MAX_ENTRIES}，其余未列`);
        truncated = true;
      }
      return;
    }
    if (depth > PDF_STRUCTURE_MAX_DEPTH) {
      if (!depthWarned) {
        warnings.push(`结构树深度超过 ${PDF_STRUCTURE_MAX_DEPTH}，更深元素未列`);
        depthWarned = true;
      }
      return;
    }
    const typeValue = dict.entries.get("S");
    const type = typeValue?.kind === "name" ? typeValue.value : "Unknown";
    const entry: PdfStructureElement = {
      depth, type,
      ...(objectNum !== undefined ? { objectNum } : {}),
    };
    if (objectNum !== undefined) elementByNum.set(objectNum, entry);
    const standard = roleMap?.[type];
    if (standard !== undefined && standard !== type) entry.standardType = standard;
    const title = strVal(dict.entries.get("T"));
    if (title !== undefined) entry.title = title;
    const alt = strVal(dict.entries.get("Alt"));
    if (alt !== undefined) entry.alt = alt;
    const actualText = strVal(dict.entries.get("ActualText"));
    if (actualText !== undefined) entry.actualText = actualText;
    const expansion = strVal(dict.entries.get("E"));
    if (expansion !== undefined) entry.expansion = expansion;
    const lang = strVal(dict.entries.get("Lang"));
    if (lang !== undefined) entry.lang = lang;
    const id = strVal(dict.entries.get("ID"));
    if (id !== undefined) entry.id = id;
    const classValue = derefPdfValue(objects, dict.entries.get("C"), new Set());
    if (classValue?.kind === "name") entry.classes = [classValue.value];
    else if (classValue?.kind === "array") {
      const classes = classValue.items
        .filter((item) => item.kind === "name")
        .map((item) => (item as { value: string }).value)
        .slice(0, 100);
      if (classes.length) entry.classes = classes;
    }
    {
      const merged: Record<string, string> = {};
      for (const cls of entry.classes ?? []) {
        const attrs = classMapByName.get(cls);
        if (attrs) Object.assign(merged, attrs);
        else if (!unknownClasses.has(cls)) {
          unknownClasses.add(cls);
          warnings.push(`结构元素属性类 ${cls} 不在 ClassMap 中，属性未解析不猜`);
        }
      }
      const own = attributesFrom(
        dict.entries.get("A"), `结构元素 ${type} /A`);
      Object.assign(merged, own.attributes);
      if (Object.keys(merged).length) entry.attributes = merged;
      if (own.attributeObjects.length) {
        entry.attributeObjects = own.attributeObjects;
      }
    }
    const revision = dict.entries.get("R");
    if (revision?.kind === "number" && Number.isInteger(revision.value)) {
      entry.revision = revision.value;
    }
    const page = pageOf(dict.entries.get("Pg"));
    if (page !== undefined) entry.page = page;
    // 第 291 批：StructElem 细节（只列不应用）。
    const elemType = dict.entries.get("Type");
    if (elemType !== undefined) {
      if (elemType.kind === "name") {
        entry.elementType = elemType.value;
        if (elemType.value !== "StructElem") {
          warnings.push(
            `结构元素 /Type 为 ${elemType.value}，不是 StructElem，原样列不改写`);
        }
      } else {
        warnings.push("结构元素 /Type 形状不合，已忽略不猜");
      }
    }
    const parentRef = dict.entries.get("P");
    if (parentRef !== undefined) {
      if (parentRef.kind === "ref") {
        entry.parentObjectNum = parentRef.num;
        if (!objects.has(parentRef.num)) {
          warnings.push(`结构元素 /P 指向对象 ${parentRef.num} 不存在，原样列不猜`);
        } else if (expectedParentObjectNum !== undefined
          && parentRef.num !== expectedParentObjectNum) {
          warnings.push(
            `结构元素 /P 声明父对象 ${parentRef.num} 与实际树父 ${expectedParentObjectNum} 不一致，两处都列不改写`);
        }
      } else {
        warnings.push("结构元素 /P 形状不合（应为引用），已忽略不猜");
      }
    }
    const phoneme = strVal(dict.entries.get("Phoneme"));
    if (phoneme !== undefined) entry.phoneme = phoneme;
    else if (dict.entries.has("Phoneme")) {
      warnings.push("结构元素 /Phoneme 形状不合，已忽略不猜");
    }
    const phoneticAlphabet = strVal(dict.entries.get("PhoneticAlphabet"));
    if (phoneticAlphabet !== undefined) entry.phoneticAlphabet = phoneticAlphabet;
    else if (dict.entries.has("PhoneticAlphabet")) {
      warnings.push("结构元素 /PhoneticAlphabet 形状不合，已忽略不猜");
    }
    if (dict.entries.has("AF")) {
      const afRaw = dict.entries.get("AF");
      const af = derefPdfValue(objects, afRaw, new Set());
      collectPrivateStreams(objects, afRaw, 0, new Set(), structureStreamNums);
      if (af?.kind === "array") entry.associatedFiles = af.items.length;
      else if (af?.kind === "dict") entry.associatedFiles = 1;
      else warnings.push("结构元素 /AF 形状不合或引用缺失，关联文件数不明不猜");
    }
    const elemCustomKeys = customKeysOf(
      dict,
      new Set(["Type", "S", "P", "ID", "Pg", "K", "A", "C", "R",
        "T", "Lang", "Alt", "E", "ActualText", "AF",
        "Phoneme", "PhoneticAlphabet"]),
      `结构元素 ${type}`);
    if (elemCustomKeys !== undefined) entry.customKeys = elemCustomKeys;
    structure.push(entry);
    const walkKids = (value: PdfValue | undefined): void => {
      if (value === undefined) return;
      if (value.kind === "number") {
        if (Number.isInteger(value.value) && value.value >= 0) {
          (entry.markedContent ??= []).push({
            id: value.value,
            ...(entry.page !== undefined ? { page: entry.page } : {}),
          });
        } else {
          warnings.push(`结构元素 /K 的 MCID ${value.value} 形状不合，已跳过`);
        }
        return;
      }
      if (value.kind === "array") {
        for (const item of value.items) walkKids(item);
        return;
      }
      let childDict: PdfValue | undefined;
      if (value.kind === "ref") {
        if (visited.has(value.num)) {
          warnings.push(`结构元素 ${value.num} 重复出现（成环或共享），只列一次`);
          return;
        }
        const obj = objects.get(value.num);
        if (!obj) {
          warnings.push(`结构元素对象 ${value.num} 不存在，该子项跳过`);
          return;
        }
        childDict = parsePdfValue(obj.dict);
        if (childDict?.kind === "dict") {
          const childType = childDict.entries.get("Type");
          if (childType?.kind !== "name"
            || (childType.value !== "MCR" && childType.value !== "OBJR")) {
            visited.add(value.num);
          }
        }
      } else if (value.kind === "dict") {
        childDict = value;
      }
      if (childDict?.kind !== "dict") {
        warnings.push("结构元素 /K 子项形状不合，已跳过");
        return;
      }
      const childType = childDict.entries.get("Type");
      if (childType?.kind === "name" && childType.value === "MCR") {
        const mcid = childDict.entries.get("MCID");
        if (mcid?.kind === "number" && Number.isInteger(mcid.value) && mcid.value >= 0) {
          const mcrPage = pageOf(childDict.entries.get("Pg")) ?? entry.page;
          const stm = childDict.entries.get("Stm");
          const stmOwn = childDict.entries.get("StmOwn");
          if (stm !== undefined && stm.kind !== "ref") {
            warnings.push("结构元素 MCR /Stm 形状不合（应为引用），已忽略不猜");
          }
          if (stmOwn !== undefined && stmOwn.kind !== "ref") {
            warnings.push("结构元素 MCR /StmOwn 形状不合（应为引用），已忽略不猜");
          }
          const mcrCustom = customKeysOf(
            childDict, new Set(["Type", "Pg", "MCID", "Stm", "StmOwn"]),
            "结构元素 MCR");
          (entry.markedContent ??= []).push({
            id: mcid.value,
            ...(mcrPage !== undefined ? { page: mcrPage } : {}),
            ...(stm?.kind === "ref" ? { streamObjectNum: stm.num } : {}),
            ...(stmOwn?.kind === "ref"
              ? { streamOwnerObjectNum: stmOwn.num } : {}),
            ...(mcrCustom !== undefined ? { customKeys: mcrCustom } : {}),
          });
        } else {
          warnings.push("结构元素 MCR 缺可读 /MCID，已跳过");
        }
        return;
      }
      if (childType?.kind === "name" && childType.value === "OBJR") {
        const objRef = childDict.entries.get("Obj");
        if (objRef?.kind === "ref") {
          const objPage = pageOf(childDict.entries.get("Pg")) ?? entry.page;
          const objrCustom = customKeysOf(
            childDict, new Set(["Type", "Pg", "Obj"]), "结构元素 OBJR");
          (entry.objectRefs ??= []).push({
            objectNum: objRef.num,
            ...(objPage !== undefined ? { page: objPage } : {}),
            ...(objrCustom !== undefined ? { customKeys: objrCustom } : {}),
          });
        } else {
          warnings.push("结构元素 OBJR 缺 /Obj 引用，已跳过");
        }
        return;
      }
      walkElement(childDict, depth + 1,
        value.kind === "ref" ? value.num : undefined, objectNum);
    };
    walkKids(dict.entries.get("K"));
  };
  const rootKids = root.entries.get("K");
  if (rootKids?.kind === "array") {
    for (const item of rootKids.items) {
      // 根 /K 数组项与元素 /K 同口径：引用/直写字典为根元素，
      // 整数/MCR/OBJR 无所属元素，明示不猜。
      if (item.kind === "ref" || item.kind === "dict") {
        const walkRootKid = (value: PdfValue): void => {
          if (value.kind === "ref") {
            if (visited.has(value.num)) {
              warnings.push(`结构元素 ${value.num} 重复出现（成环或共享），只列一次`);
              return;
            }
            const obj = objects.get(value.num);
            if (!obj) {
              warnings.push(`结构元素对象 ${value.num} 不存在，该子项跳过`);
              return;
            }
            const dict = parsePdfValue(obj.dict);
            const dictType = dict?.kind === "dict"
              ? dict.entries.get("Type") : undefined;
            if (dictType?.kind === "name"
              && (dictType.value === "MCR" || dictType.value === "OBJR")) {
              warnings.push("结构树根 /K 含无所属元素的 MCID/MCR/OBJR，已跳过不猜");
            } else if (dict?.kind === "dict") {
              visited.add(value.num);
              walkElement(dict, 0, value.num,
              rootValue.kind === "ref" ? rootValue.num : undefined);
            } else warnings.push("结构树根 /K 子项形状不合，已跳过");
          } else if (value.kind === "dict") {
            const dictType = value.entries.get("Type");
            if (dictType?.kind === "name"
              && (dictType.value === "MCR" || dictType.value === "OBJR")) {
              warnings.push("结构树根 /K 含无所属元素的 MCID/MCR/OBJR，已跳过不猜");
            } else walkElement(value, 0, undefined,
              rootValue.kind === "ref" ? rootValue.num : undefined);
          }
        };
        walkRootKid(item);
      } else {
        warnings.push("结构树根 /K 含无所属元素的 MCID/MCR/OBJR，已跳过不猜");
      }
    }
  } else if (rootKids?.kind === "ref" || rootKids?.kind === "dict") {
    if (rootKids.kind === "ref") {
      if (!objects.has(rootKids.num)) {
        warnings.push(`结构元素对象 ${rootKids.num} 不存在，结构树未读`);
      } else {
        visited.add(rootKids.num);
        const dict = parsePdfValue((objects.get(rootKids.num) as PdfObject).dict);
        if (dict?.kind === "dict") walkElement(dict, 0, rootKids.num,
          rootValue.kind === "ref" ? rootValue.num : undefined);
        else warnings.push("结构树根 /K 形状不合，结构树未读");
      }
    } else {
      walkElement(rootKids, 0, undefined,
        rootValue.kind === "ref" ? rootValue.num : undefined);
    }
  } else if (rootKids !== undefined) {
    warnings.push("结构树根 /K 形状不合，结构树未读");
  }
  // 第 245 批：ParentTree 数字树与 IDTree 名字树（只列对照，
  // 不改阅读顺序）。元素信息按对象号对照树内元素，未挂
  // 结构树者 inTree=false 明示，不冒充树内元素。
  const elementInfo = (value: PdfValue): PdfStructureParentElement | undefined => {
    if (value.kind === "ref") {
      const inTree = elementByNum.get(value.num);
      const obj = objects.get(value.num);
      if (!obj) {
        warnings.push(`结构树 ParentTree/IDTree 指向对象 ${value.num} 不存在，已列明不猜`);
        return { objectNum: value.num, inTree: false };
      }
      const dict = parsePdfValue(obj.dict);
      const type = dict?.kind === "dict" ? dict.entries.get("S") : undefined;
      const page = dict?.kind === "dict" ? pageOf(dict.entries.get("Pg")) : undefined;
      const elemPage = inTree?.page ?? page;
      return {
        objectNum: value.num,
        ...(inTree ? { type: inTree.type }
          : type?.kind === "name" ? { type: type.value } : {}),
        ...(elemPage !== undefined ? { page: elemPage } : {}),
        inTree: inTree !== undefined,
      };
    }
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind === "dict") {
      const type = dict.entries.get("S");
      const page = pageOf(dict.entries.get("Pg"));
      return {
        ...(type?.kind === "name" ? { type: type.value } : {}),
        ...(page !== undefined ? { page } : {}),
        inTree: false,
      };
    }
    return undefined;
  };
  // 页 /StructParents 键→页（ParentTree 键对照）。
  const pageByStructParents = new Map<number, number>();
  pageNums.forEach((num, i) => {
    const obj = objects.get(num);
    const dict = obj ? parsePdfValue(obj.dict) : undefined;
    const key = dict?.kind === "dict" ? dict.entries.get("StructParents") : undefined;
    if (key?.kind === "number" && Number.isInteger(key.value) && key.value >= 0) {
      if (!pageByStructParents.has(key.value)) {
        pageByStructParents.set(key.value, i + 1);
      }
    }
  });
  const parentTree: PdfStructureParentEntry[] = [];
  let parentSlots = 0;
  let parentTruncated = false;
  const parentRaw = new Map<number, PdfValue>();
  const walkNumberTree = (value: PdfValue | undefined, depth: number,
    seen: Set<number>): void => {
    if (value === undefined) return;
    if (depth > PDF_STRUCTURE_MAX_DEPTH) {
      warnings.push("结构树 ParentTree 深度超限，更深节点未列");
      return;
    }
    if (value.kind === "ref") {
      if (seen.has(value.num)) {
        warnings.push(`结构树 ParentTree 节点 ${value.num} 成环，已跳过`);
        return;
      }
      seen.add(value.num);
    }
    const node = derefPdfValue(objects, value, new Set());
    if (node?.kind !== "dict") {
      warnings.push("结构树 ParentTree 节点形状不合或引用缺失，已跳过");
      return;
    }
    const nums = derefPdfValue(objects, node.entries.get("Nums"), new Set());
    if (nums?.kind === "array") {
      if (nums.items.length % 2 !== 0) {
        warnings.push("结构树 ParentTree /Nums 不是键值对，已跳过尾项");
      }
      for (let i = 0; i + 1 < nums.items.length; i += 2) {
        const key = nums.items[i] as PdfValue;
        if (key.kind !== "number" || !Number.isInteger(key.value) || key.value < 0) {
          warnings.push("结构树 ParentTree 键不是非负整数，已跳过该项");
          continue;
        }
        if (parentRaw.has(key.value)) {
          warnings.push(`结构树 ParentTree 键 ${key.value} 重复，先到者胜`);
          continue;
        }
        if (parentRaw.size >= PDF_STRUCTURE_MAX_TREE_ENTRIES) {
          if (!parentTruncated) {
            warnings.push(`结构树 ParentTree 超过 ${PDF_STRUCTURE_MAX_TREE_ENTRIES} 条，其余未列`);
            parentTruncated = true;
          }
          continue;
        }
        parentRaw.set(key.value, nums.items[i + 1] as PdfValue);
      }
    } else if (node.entries.has("Nums")) {
      warnings.push("结构树 ParentTree /Nums 形状不合，已跳过");
    }
    const kids = derefPdfValue(objects, node.entries.get("Kids"), new Set());
    if (kids?.kind === "array") {
      for (const kid of kids.items) walkNumberTree(kid, depth + 1, seen);
    } else if (node.entries.has("Kids")) {
      warnings.push("结构树 ParentTree /Kids 形状不合，已跳过");
    }
  };
  if (root.entries.has("ParentTree")) {
    walkNumberTree(root.entries.get("ParentTree"), 0, new Set());
  }
  for (const key of [...parentRaw.keys()].sort((a, b) => a - b)) {
    const raw = parentRaw.get(key) as PdfValue;
    const value = derefPdfValue(objects, raw, new Set());
    const elements: (PdfStructureParentElement | null)[] = [];
    const pushSlot = (item: PdfValue): void => {
      if (parentSlots >= PDF_STRUCTURE_MAX_PARENT_SLOTS) {
        if (!parentTruncated) {
          warnings.push(`结构树 ParentTree 元素槽超过 ${PDF_STRUCTURE_MAX_PARENT_SLOTS}，其余未列`);
          parentTruncated = true;
        }
        return;
      }
      parentSlots++;
      if (item.kind === "word" && item.value === "null") {
        elements.push(null);
        return;
      }
      const info = elementInfo(item);
      if (info) elements.push(info);
      else {
        warnings.push(`结构树 ParentTree 键 ${key} 元素形状不合，该槽跳过不猜`);
        elements.push(null);
      }
    };
    if (value?.kind === "array") {
      for (const item of value.items) pushSlot(item);
    } else if (raw.kind === "ref" || value?.kind === "dict") {
      pushSlot(raw);
    } else {
      warnings.push(`结构树 ParentTree 键 ${key} 值形状不合，已跳过不猜`);
      continue;
    }
    const page = pageByStructParents.get(key);
    parentTree.push({
      key,
      ...(page !== undefined ? { page } : {}),
      elements,
    });
  }
  const nextKey = root.entries.get("ParentTreeNextKey");
  const parentTreeNextKey = nextKey?.kind === "number"
    && Number.isInteger(nextKey.value) && nextKey.value >= 0
    ? nextKey.value : undefined;
  if (root.entries.has("ParentTreeNextKey") && parentTreeNextKey === undefined) {
    warnings.push("结构树 /ParentTreeNextKey 形状不合，已忽略不猜");
  }
  const idTree: PdfStructureIdEntry[] = [];
  let idTruncated = false;
  const walkNameTree = (value: PdfValue | undefined, depth: number,
    seen: Set<number>): void => {
    if (value === undefined) return;
    if (depth > PDF_STRUCTURE_MAX_DEPTH) {
      warnings.push("结构树 IDTree 深度超限，更深节点未列");
      return;
    }
    if (value.kind === "ref") {
      if (seen.has(value.num)) {
        warnings.push(`结构树 IDTree 节点 ${value.num} 成环，已跳过`);
        return;
      }
      seen.add(value.num);
    }
    const node = derefPdfValue(objects, value, new Set());
    if (node?.kind !== "dict") {
      warnings.push("结构树 IDTree 节点形状不合或引用缺失，已跳过");
      return;
    }
    const names = derefPdfValue(objects, node.entries.get("Names"), new Set());
    if (names?.kind === "array") {
      if (names.items.length % 2 !== 0) {
        warnings.push("结构树 IDTree /Names 不是键值对，已跳过尾项");
      }
      for (let i = 0; i + 1 < names.items.length; i += 2) {
        const key = names.items[i] as PdfValue;
        if (key.kind !== "string" || !key.value) {
          warnings.push("结构树 IDTree 键不是非空字符串，已跳过该项");
          continue;
        }
        if (idTree.some((e) => e.id === key.value)) {
          warnings.push(`结构树 IDTree 键 ${key.value} 重复，先到者胜`);
          continue;
        }
        if (idTree.length >= PDF_STRUCTURE_MAX_TREE_ENTRIES) {
          if (!idTruncated) {
            warnings.push(`结构树 IDTree 超过 ${PDF_STRUCTURE_MAX_TREE_ENTRIES} 条，其余未列`);
            idTruncated = true;
          }
          continue;
        }
        const target = names.items[i + 1] as PdfValue;
        const info = elementInfo(target);
        if (!info) {
          warnings.push(`结构树 IDTree 键 ${key.value} 指向形状不合，已跳过不猜`);
          continue;
        }
        const inTreeEl = info.objectNum !== undefined
          ? elementByNum.get(info.objectNum) : undefined;
        if (inTreeEl?.id !== undefined && inTreeEl.id !== key.value) {
          warnings.push(
            `结构树 IDTree 键 ${key.value} 与元素 /ID ${inTreeEl.id} 不一致，两处都列不猜哪处为准`);
        }
        idTree.push({ id: key.value, ...info });
      }
    } else if (node.entries.has("Names")) {
      warnings.push("结构树 IDTree /Names 形状不合，已跳过");
    }
    const kids = derefPdfValue(objects, node.entries.get("Kids"), new Set());
    if (kids?.kind === "array") {
      for (const kid of kids.items) walkNameTree(kid, depth + 1, seen);
    } else if (node.entries.has("Kids")) {
      warnings.push("结构树 IDTree /Kids 形状不合，已跳过");
    }
  };
  if (root.entries.has("IDTree")) {
    walkNameTree(root.entries.get("IDTree"), 0, new Set());
  }
  const rootKidsValue = root.entries.get("K");
  const structureRoot: PdfStructureRoot = {
    ...(rootValue.kind === "ref"
      ? { objectNum: rootValue.num } : { inline: true }),
    ...(rootType !== undefined ? { type: rootType } : {}),
    ...(rootKidsValue === undefined ? { rootKids: 0 }
      : rootKidsValue.kind === "array"
        ? { rootKids: rootKidsValue.items.length }
        : rootKidsValue.kind === "ref" || rootKidsValue.kind === "dict"
          ? { rootKids: 1 } : {}),
    elementCount: structure.length,
    ...(structure.length
      ? { maxDepth: Math.max(...structure.map((e) => e.depth)) } : {}),
    hasRoleMap: root.entries.has("RoleMap"),
    hasClassMap: root.entries.has("ClassMap"),
    hasParentTree: root.entries.has("ParentTree"),
    hasIdTree: root.entries.has("IDTree"),
    ...(rootCustomKeys !== undefined
      ? { customKeys: rootCustomKeys } : {}),
  };
  return {
    ...base,
    structureRoot,
    parentTree,
    idTree,
    ...(roleMap !== undefined ? { roleMap } : {}),
    ...(classMap !== undefined ? { classMap } : {}),
    ...(parentTreeNextKey !== undefined ? { parentTreeNextKey } : {}),
  };
}

export const PDF_OUTPUT_INTENT_MAX_ENTRIES = 100;
export const PDF_THREAD_MAX_ENTRIES = 1000;
export const PDF_COLLECTION_MAX_FIELDS = 100;
export const PDF_DSS_MAX_ENTRIES = 1000;
export const PDF_REQUIREMENT_MAX_ENTRIES = 100;
export const PDF_PIECE_INFO_MAX_ENTRIES = 100;
export const PDF_PAGE_PIECE_INFO_MAX_ENTRIES = 1000;
export const PDF_SPIDER_MAX_COMMANDS = 1000;
export const PDF_WEB_CAPTURE_NAME_MAX_ENTRIES = 1000;
export const PDF_NAMED_TREE_MAX_ENTRIES = 1000;
export const PDF_PAGE_VIEWPORT_MAX_ENTRIES = 1000;
export const PDF_MEASURE_MAX_FORMATS = 100;
const PDF_MEASURE_MAX_POINTS = 1000;
const PDF_WEB_CAPTURE_NAME_MAX_ITEMS = 100;
const PDF_THREAD_MAX_BEADS = 1000;
const PDF_CATALOG_MAX_TEXT = 2000;
const PDF_CATALOG_MAX_CUSTOM = 100;

/** 未知键有界字符串化（Catalog 设置各段共用，上限 100 键）。 */
function boundedCatalogCustom(
  objects: Map<number, PdfObject>,
  entries: Map<string, PdfValue>,
  known: ReadonlySet<string>,
  label: string,
  warnings: string[],
): Record<string, string> | undefined {
  const custom: Record<string, string> = {};
  let truncatedCustom = false;
  for (const [key, raw] of entries) {
    if (known.has(key)) continue;
    if (Object.keys(custom).length >= PDF_CATALOG_MAX_CUSTOM) {
      if (!truncatedCustom) {
        warnings.push(
          `${label} 未知键超过 ${PDF_CATALOG_MAX_CUSTOM} 个，其余未列`);
        truncatedCustom = true;
      }
      continue;
    }
    const v = derefPdfValue(objects, raw, new Set());
    if (v?.kind === "name" || v?.kind === "string" || v?.kind === "word") {
      custom[key] = v.value.slice(0, PDF_CATALOG_MAX_TEXT);
    } else if (v?.kind === "number") custom[key] = String(v.value);
    else if (v?.kind === "array") {
      custom[key] = v.items.map((item) => {
        const d = derefPdfValue(objects, item, new Set());
        return d?.kind === "name" || d?.kind === "string"
          || d?.kind === "word" ? d.value
          : d?.kind === "number" ? String(d.value) : "?";
      }).join(", ").slice(0, PDF_CATALOG_MAX_TEXT);
    }
  }
  return Object.keys(custom).length ? custom : undefined;
}

/** /PieceInfo /Private 嵌套引用的流收集（供正文抽取排除，
 *  深度与数量有界，私有内容不导出）。 */
function collectPrivateStreams(
  objects: Map<number, PdfObject>,
  value: PdfValue | undefined,
  depth: number,
  seen: Set<number>,
  streamNums: Set<number>,
): void {
  if (value === undefined || depth > 4 || streamNums.size >= 1000) return;
  if (value.kind === "ref") {
    if (seen.has(value.num)) return;
    seen.add(value.num);
    const obj = objects.get(value.num);
    if (!obj) return;
    if (obj.stream !== null) {
      streamNums.add(obj.num);
      return;
    }
  }
  const v = derefPdfValue(objects, value, new Set());
  if (v?.kind === "dict") {
    for (const child of v.entries.values()) {
      collectPrivateStreams(objects, child, depth + 1, seen, streamNums);
    }
  } else if (v?.kind === "array") {
    for (const child of v.items) {
      collectPrivateStreams(objects, child, depth + 1, seen, streamNums);
    }
  }
}

/**
 * /PieceInfo 字典解析（第 250 批 Catalog 级、第 251 批
 * 页级共用）：逐应用列应用名/对象号//LastModified 与
 * /Private 有无、形态、流对象号与字节数，私有内容绝不
 * 导出，未知键进 custom；形状不合/引用缺失明示不猜。
 * label 形如 "Catalog /PieceInfo" 或 "第 2 页 /PieceInfo"。
 * 第 312 批扩根字典清单（对象号/内嵌、原始应用数与
 * 实际列出对照）、条目内嵌标记与未识别键只列名
 * （含字典/引用形态，嵌套流排除正文），根引用缺失与
 * 形状不合分别明示。
 */
function parsePieceInfo(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  target: PdfPieceInfoEntry[],
  cap: number,
  page: number | undefined,
  warnings: string[],
  streamNums: Set<number>,
): PdfPieceInfoRoot | undefined {
  const piece = derefPdfValue(objects, raw, new Set());
  if (piece?.kind !== "dict") {
    if (raw !== undefined) {
      warnings.push(raw.kind === "ref" && !objects.has(raw.num)
        ? `${label} 引用缺失，私有数据未读`
        : `${label} 不是字典，私有数据未读`);
    }
    return undefined;
  }
  const listedBefore = target.length;
  let truncated = false;
  let textTruncated = false;
  for (const [application, rawEntry] of piece.entries) {
    if (target.length >= cap) {
      if (!truncated) {
        warnings.push(`${label} 超过 ${cap} 个应用，其余未列`);
        truncated = true;
      }
      break;
    }
    const entry: PdfPieceInfoEntry = {
      application: application.slice(0, PDF_CATALOG_MAX_TEXT),
      ...(page !== undefined ? { page } : {}),
    };
    if (rawEntry.kind === "dict") entry.inline = true;
    if (rawEntry.kind === "ref") {
      entry.objectNum = rawEntry.num;
      if (!objects.has(rawEntry.num)) {
        warnings.push(
          `${label} /${application} 对象 ${rawEntry.num} 不存在，私有数据未读`);
        target.push(entry);
        continue;
      }
    }
    const dict = derefPdfValue(objects, rawEntry, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(
        `${label} /${application} 不是字典或引用缺失，私有数据未读`);
      target.push(entry);
      continue;
    }
    const modifiedRaw = derefPdfValue(
      objects, dict.entries.get("LastModified"), new Set());
    if (modifiedRaw?.kind === "string" || modifiedRaw?.kind === "name") {
      let modified = modifiedRaw.value;
      if (modified.length > PDF_CATALOG_MAX_TEXT) {
        if (!textTruncated) {
          warnings.push(
            `${label} 文本超过 ${PDF_CATALOG_MAX_TEXT} 字已截断`);
          textTruncated = true;
        }
        modified = modified.slice(0, PDF_CATALOG_MAX_TEXT);
      }
      if (modified) entry.lastModified = normalizePdfDate(modified);
    } else if (dict.entries.has("LastModified")) {
      warnings.push(
        `${label} /${application} /LastModified 形状不合，已忽略不猜`);
    }
    const privateRaw = dict.entries.get("Private");
    if (privateRaw !== undefined) {
      entry.hasPrivate = true;
      collectPrivateStreams(objects, privateRaw, 0, new Set(), streamNums);
      if (privateRaw.kind === "ref") {
        entry.privateObjectNum = privateRaw.num;
        const privateObj = objects.get(privateRaw.num);
        if (!privateObj) {
          warnings.push(
            `${label} /${application} /Private 对象 ${privateRaw.num} 不存在，私有数据未读`);
        } else if (privateObj.stream !== null) {
          entry.privateKind = "stream";
          entry.privateBytes = privateObj.stream.length;
        } else {
          const v = derefPdfValue(objects, privateRaw, new Set());
          if (v) entry.privateKind = v.kind;
        }
      } else {
        entry.privateKind = privateRaw.kind;
      }
    }
    const custom = boundedCatalogCustom(objects, dict.entries,
      new Set(["LastModified", "Private"]),
      `${label} /${application}`, warnings);
    if (custom) entry.custom = custom;
    const customKeys = [...dict.entries.keys()].filter(
      (k) => k !== "LastModified" && k !== "Private");
    if (customKeys.length) {
      for (const k of customKeys) {
        collectPrivateStreams(objects, dict.entries.get(k), 0,
          new Set(), streamNums);
      }
      if (customKeys.length > 100) {
        warnings.push(
          `${label} /${application} 未识别键超过 100 个，其余未列`);
      }
      entry.customKeys = customKeys.slice(0, 100);
    }
    target.push(entry);
  }
  return {
    ...(page !== undefined ? { page } : {}),
    ...(raw?.kind === "ref" ? { objectNum: raw.num }
      : raw?.kind === "dict" ? { inline: true } : {}),
    applicationCount: piece.entries.size,
    listedCount: target.length - listedBefore,
  };
}

/**
 * 第 251 批：网页捕获内容集名字树（Catalog /Names /IDS
 * 与 /URLS，只列不抓取不打开）。/Names 键值对 + /Kids
 * 递归，同名先到者胜；值按形态分类（页引用换算页号、
 * 字符串/名字/数字项原样、非页引用列对象号、其余计数），
 * 不猜生成器语义；成环/超深/超上限/坏形状明示。
 */
function parseWebCaptureNameTree(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  pageIndex: Map<number, number>,
  warnings: string[],
): PdfWebCaptureNameEntry[] {
  const entries: PdfWebCaptureNameEntry[] = [];
  if (raw === undefined) return entries;
  const root = derefPdfValue(objects, raw, new Set());
  if (root?.kind !== "dict") {
    warnings.push(`${label} 名字树形状不合或引用缺失，内容集未读`);
    return entries;
  }
  const seenKeys = new Set<string>();
  const visited = new Set<number>();
  let truncated = false;
  let itemsTruncated = false;
  const summarize = (value: PdfValue): PdfWebCaptureNameEntry => {
    const entry: PdfWebCaptureNameEntry = { key: "" };
    const pages: number[] = [];
    const values: string[] = [];
    const objectNums: number[] = [];
    let otherItems = 0;
    const classify = (item: PdfValue): void => {
      if (item.kind === "ref") {
        const page = pageIndex.get(item.num);
        if (page !== undefined) pages.push(page);
        else objectNums.push(item.num);
      } else if (item.kind === "string" || item.kind === "name") {
        values.push(item.value.slice(0, PDF_CATALOG_MAX_TEXT));
      } else if (item.kind === "number") {
        values.push(String(item.value));
      } else otherItems++;
    };
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind === "array") {
      if (v.items.length > PDF_WEB_CAPTURE_NAME_MAX_ITEMS
        && !itemsTruncated) {
        warnings.push(
          `${label} 单条值超过 ${PDF_WEB_CAPTURE_NAME_MAX_ITEMS} 项，其余未列`);
        itemsTruncated = true;
      }
      for (const item of v.items.slice(0, PDF_WEB_CAPTURE_NAME_MAX_ITEMS)) {
        classify(item);
      }
    } else if (value.kind === "ref" || v?.kind === "string"
      || v?.kind === "name" || v?.kind === "number") {
      classify(value.kind === "ref" ? value : v as PdfValue);
    } else {
      entry.valueKind = v?.kind ?? value.kind;
    }
    if (pages.length) entry.pages = pages;
    if (values.length) entry.values = values;
    if (objectNums.length) entry.objectNums = objectNums;
    if (otherItems) entry.otherItems = otherItems;
    return entry;
  };
  const walk = (node: PdfValue | undefined, depth: number): void => {
    if (node === undefined) return;
    if (depth > 32) {
      warnings.push(`${label} 名字树深度超过 32，更深节点未读`);
      return;
    }
    if (node.kind === "ref") {
      if (visited.has(node.num)) {
        warnings.push(
          `${label} 名字树节点 ${node.num} 重复出现（成环或共享），只读一次`);
        return;
      }
      visited.add(node.num);
      if (!objects.has(node.num)) {
        warnings.push(`${label} 名字树节点对象 ${node.num} 不存在，该节点跳过`);
        return;
      }
    }
    const dict = derefPdfValue(objects, node, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`${label} 名字树节点不是字典或引用缺失，已跳过`);
      return;
    }
    const pairs = derefPdfValue(objects, dict.entries.get("Names"),
      new Set());
    if (pairs?.kind === "array") {
      if (pairs.items.length % 2 === 1) {
        warnings.push(`${label} /Names 不是键值对，已跳过尾项`);
      }
      for (let k = 0; k + 1 < pairs.items.length; k += 2) {
        const keyRaw = pairs.items[k];
        const val = pairs.items[k + 1];
        if (keyRaw?.kind !== "string" || !val) {
          warnings.push(`${label} /Names 键不是字符串，已跳过该条`);
          continue;
        }
        const key = keyRaw.value.slice(0, PDF_CATALOG_MAX_TEXT);
        if (seenKeys.has(key)) {
          warnings.push(`${label} 键 ${key} 重复，先到者胜其余未列`);
          continue;
        }
        if (entries.length >= PDF_WEB_CAPTURE_NAME_MAX_ENTRIES) {
          if (!truncated) {
            warnings.push(
              `${label} 超过 ${PDF_WEB_CAPTURE_NAME_MAX_ENTRIES} 条，其余未列`);
            truncated = true;
          }
          continue;
        }
        seenKeys.add(key);
        const entry = summarize(val);
        entry.key = key;
        entries.push(entry);
      }
    } else if (dict.entries.has("Names")) {
      warnings.push(`${label} /Names 不是数组或引用缺失，已跳过`);
    }
    const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
    if (kids?.kind === "array") {
      for (const kid of kids.items) walk(kid, depth + 1);
    } else if (dict.entries.has("Kids")) {
      warnings.push(`${label} /Kids 不是数组或引用缺失，已跳过`);
    }
  };
  walk(raw, 0);
  return entries;
}

/** 有界名字/字符串值（第 252 批共用，超长截断明示一次）。 */
function boundedNameOrString(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  warnings: string[],
  state: { truncated: boolean },
): string | undefined {
  const v = derefPdfValue(objects, raw, new Set());
  if (v?.kind !== "string" && v?.kind !== "name") return undefined;
  if (v.value.length > PDF_CATALOG_MAX_TEXT) {
    if (!state.truncated) {
      warnings.push(`${label} 文本超过 ${PDF_CATALOG_MAX_TEXT} 字已截断`);
      state.truncated = true;
    }
    return v.value.slice(0, PDF_CATALOG_MAX_TEXT) || undefined;
  }
  return v.value || undefined;
}

/** 定长有限数数组（BBox 4 数/Matrix 6 数，形状不合缺省）。 */
function pdfNumberArray(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  length: number,
): number[] | undefined {
  const v = derefPdfValue(objects, raw, new Set());
  if (v?.kind !== "array" || v.items.length !== length) return undefined;
  const out: number[] = [];
  for (const item of v.items) {
    const d = derefPdfValue(objects, item, new Set());
    if (d?.kind !== "number" || !Number.isFinite(d.value)) return undefined;
    out.push(d.value);
  }
  return out;
}

/**
 * 第 252 批：通用名字树键值收集（/Names /AP、/Templates、
 * /Renditions 共用，只列不应用）。/Names 键值对 + /Kids
 * 递归，同名先到者胜；成环/超深/超上限/坏形状明示。
 */
function collectNameTreePairs(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  warnings: string[],
): { key: string; value: PdfValue }[] {
  const pairs: { key: string; value: PdfValue }[] = [];
  if (raw === undefined) return pairs;
  const root = derefPdfValue(objects, raw, new Set());
  if (root?.kind !== "dict") {
    warnings.push(`${label} 名字树形状不合或引用缺失，未读`);
    return pairs;
  }
  const seenKeys = new Set<string>();
  const visited = new Set<number>();
  let truncated = false;
  const walk = (node: PdfValue | undefined, depth: number): void => {
    if (node === undefined) return;
    if (depth > 32) {
      warnings.push(`${label} 名字树深度超过 32，更深节点未读`);
      return;
    }
    if (node.kind === "ref") {
      if (visited.has(node.num)) {
        warnings.push(
          `${label} 名字树节点 ${node.num} 重复出现（成环或共享），只读一次`);
        return;
      }
      visited.add(node.num);
      if (!objects.has(node.num)) {
        warnings.push(`${label} 名字树节点对象 ${node.num} 不存在，该节点跳过`);
        return;
      }
    }
    const dict = derefPdfValue(objects, node, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`${label} 名字树节点不是字典或引用缺失，已跳过`);
      return;
    }
    const names = derefPdfValue(objects, dict.entries.get("Names"),
      new Set());
    if (names?.kind === "array") {
      if (names.items.length % 2 === 1) {
        warnings.push(`${label} /Names 不是键值对，已跳过尾项`);
      }
      for (let k = 0; k + 1 < names.items.length; k += 2) {
        const keyRaw = names.items[k];
        const val = names.items[k + 1];
        if (keyRaw?.kind !== "string" || !val) {
          warnings.push(`${label} /Names 键不是字符串，已跳过该条`);
          continue;
        }
        const key = keyRaw.value.slice(0, PDF_CATALOG_MAX_TEXT);
        if (seenKeys.has(key)) {
          warnings.push(`${label} 键 ${key} 重复，先到者胜其余未列`);
          continue;
        }
        if (pairs.length >= PDF_NAMED_TREE_MAX_ENTRIES) {
          if (!truncated) {
            warnings.push(
              `${label} 超过 ${PDF_NAMED_TREE_MAX_ENTRIES} 条，其余未列`);
            truncated = true;
          }
          continue;
        }
        seenKeys.add(key);
        pairs.push({ key, value: val });
      }
    } else if (dict.entries.has("Names")) {
      warnings.push(`${label} /Names 不是数组或引用缺失，已跳过`);
    }
    const kids = derefPdfValue(objects, dict.entries.get("Kids"), new Set());
    if (kids?.kind === "array") {
      for (const kid of kids.items) walk(kid, depth + 1);
    } else if (dict.entries.has("Kids")) {
      warnings.push(`${label} /Kids 不是数组或引用缺失，已跳过`);
    }
  };
  walk(raw, 0);
  return pairs;
}

/** 测量文本值（第 264 批：空串原样列，超长截断明示一次）。 */
function measureText(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  warnings: string[],
  state: { truncated: boolean },
): string | undefined {
  const v = derefPdfValue(objects, raw, new Set());
  if (v?.kind !== "string" && v?.kind !== "name") return undefined;
  if (v.value.length > PDF_CATALOG_MAX_TEXT) {
    if (!state.truncated) {
      warnings.push(`${label} 文本超过 ${PDF_CATALOG_MAX_TEXT} 字已截断`);
      state.truncated = true;
    }
    return v.value.slice(0, PDF_CATALOG_MAX_TEXT);
  }
  return v.value;
}

/** 测量数字格式数组（第 264 批：/X、/Y、/D、/A、/T，
 *  只列不换算；形状不合逐项明示、字段缺省不猜）。 */
function parseNumberFormats(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  warnings: string[],
  state: { truncated: boolean },
): PdfNumberFormat[] | undefined {
  const arr = derefPdfValue(objects, raw, new Set());
  if (arr?.kind !== "array") {
    warnings.push(`${label} 不是数组或引用缺失，已忽略不猜`);
    return undefined;
  }
  if (arr.items.length > PDF_MEASURE_MAX_FORMATS) {
    warnings.push(
      `${label} 超过 ${PDF_MEASURE_MAX_FORMATS} 条，其余未列`);
  }
  const formats: PdfNumberFormat[] = [];
  for (const item of arr.items.slice(0, PDF_MEASURE_MAX_FORMATS)) {
    const dict = derefPdfValue(objects, item, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`${label} 条目不是字典或引用缺失，已跳过`);
      continue;
    }
    const format: PdfNumberFormat = {};
    const numberField = (
      key: string,
      field: "conversionFactor" | "denominator"
        | "fractionalDigits" | "roundDenominator",
      ok: (n: number) => boolean,
      shape: string,
    ): void => {
      if (!dict.entries.has(key)) return;
      const v = derefPdfValue(objects, dict.entries.get(key), new Set());
      if (v?.kind === "number" && Number.isFinite(v.value) && ok(v.value)) {
        format[field] = v.value;
      } else {
        warnings.push(`${label} /${key} ${shape}，已忽略不猜`);
      }
    };
    numberField("C", "conversionFactor", (n) => n !== 0, "不是非零有限数");
    numberField("D", "denominator",
      (n) => Number.isInteger(n) && n > 0, "不是正整数");
    numberField("FD", "fractionalDigits",
      (n) => Number.isInteger(n) && n >= 0, "不是非负整数");
    numberField("RD", "roundDenominator",
      (n) => Number.isInteger(n) && n > 0, "不是正整数");
    if (dict.entries.has("F")) {
      const f = derefPdfValue(objects, dict.entries.get("F"), new Set());
      if (f?.kind === "name") format.format = f.value;
      else warnings.push(`${label} /F 不是名字，已忽略不猜`);
    }
    for (const [key, field] of [
      ["U", "unitLabel"], ["PS", "prefix"], ["SS", "suffix"],
    ] as const) {
      if (!dict.entries.has(key)) continue;
      const text = measureText(objects, dict.entries.get(key),
        label, warnings, state);
      if (text !== undefined) format[field] = text;
      else warnings.push(`${label} /${key} 形状不合，已忽略不猜`);
    }
    const custom = boundedCatalogCustom(objects, dict.entries,
      new Set(["Type", "C", "D", "F", "FD", "RD", "U", "PS", "SS"]),
      label, warnings);
    if (custom) format.custom = custom;
    formats.push(format);
  }
  return formats;
}

/** 测量点列（第 264 批：/GPTS、/LPTS、/Bounds 成对
 *  有限数，上限 1000 个；奇数个/形状不合明示不猜）。 */
function parseMeasurePoints(
  objects: Map<number, PdfObject>,
  raw: PdfValue | undefined,
  label: string,
  warnings: string[],
): number[] | undefined {
  const arr = derefPdfValue(objects, raw, new Set());
  if (arr?.kind !== "array") {
    warnings.push(`${label} 不是数组或引用缺失，已忽略不猜`);
    return undefined;
  }
  if (arr.items.length % 2 === 1) {
    warnings.push(`${label} 不是成对坐标，已忽略不猜`);
    return undefined;
  }
  if (arr.items.length > PDF_MEASURE_MAX_POINTS) {
    warnings.push(
      `${label} 超过 ${PDF_MEASURE_MAX_POINTS} 个数，已忽略不猜`);
    return undefined;
  }
  const points: number[] = [];
  for (const item of arr.items) {
    const v = derefPdfValue(objects, item, new Set());
    if (v?.kind !== "number" || !Number.isFinite(v.value)) {
      warnings.push(`${label} 含非有限数，已忽略不猜`);
      return undefined;
    }
    points.push(v.value);
  }
  return points;
}

/**
 * 第 264 批：视口 /Measure 测量字典（只列不换算比例、
 * 不投影）。RL 列 /S 比例与 /X、/Y、/D、/A、/T 数字
 * 格式数组；GEO 列 /GCS 坐标系与 /GPTS、/LPTS、/Bounds
 * 点列、/PCSM 矩阵；未知子类型原样列并警告，未知键进
 * custom，形状不合明示、字段缺省不猜。
 */
function parseMeasure(
  objects: Map<number, PdfObject>,
  dict: Extract<PdfValue, { kind: "dict" }>,
  label: string,
  warnings: string[],
  state: { truncated: boolean },
): PdfMeasure {
  const measure: PdfMeasure = {};
  const subtype = boundedNameOrString(objects,
    dict.entries.get("Subtype"), label, warnings, state);
  if (subtype !== undefined) {
    measure.subtype = subtype;
    if (subtype !== "RL" && subtype !== "GEO") {
      warnings.push(
        `${label} /Subtype /${subtype} 不是已知枚举，原样列不改写`);
    }
  } else if (dict.entries.has("Subtype")) {
    warnings.push(`${label} /Subtype 形状不合，已忽略不猜`);
  }
  if (dict.entries.has("S")) {
    const scale = measureText(objects, dict.entries.get("S"),
      label, warnings, state);
    if (scale !== undefined) measure.scale = scale;
    else warnings.push(`${label} /S 形状不合，已忽略不猜`);
  }
  for (const [key, field] of [
    ["X", "xFormats"], ["Y", "yFormats"],
    ["D", "distanceFormats"], ["A", "areaFormats"],
    ["T", "angleFormats"],
  ] as const) {
    if (!dict.entries.has(key)) continue;
    const formats = parseNumberFormats(objects, dict.entries.get(key),
      `${label} /${key}`, warnings, state);
    if (formats !== undefined) measure[field] = formats;
  }
  if (dict.entries.has("GCS")) {
    const gcs = derefPdfValue(objects, dict.entries.get("GCS"),
      new Set());
    if (gcs?.kind !== "dict") {
      warnings.push(`${label} /GCS 不是字典或引用缺失，已忽略不猜`);
    } else {
      const entry: PdfGeographicCoordinateSystem = {};
      const type = boundedNameOrString(objects, gcs.entries.get("Type"),
        `${label} /GCS`, warnings, state);
      if (type !== undefined) entry.type = type;
      else if (gcs.entries.has("Type")) {
        warnings.push(`${label} /GCS /Type 形状不合，已忽略不猜`);
      }
      if (gcs.entries.has("EPSG")) {
        const epsg = derefPdfValue(objects, gcs.entries.get("EPSG"),
          new Set());
        if (epsg?.kind === "number" && Number.isInteger(epsg.value)
          && epsg.value > 0) entry.epsg = epsg.value;
        else {
          warnings.push(`${label} /GCS /EPSG 不是正整数，已忽略不猜`);
        }
      }
      if (gcs.entries.has("WKT")) {
        const wkt = measureText(objects, gcs.entries.get("WKT"),
          `${label} /GCS`, warnings, state);
        if (wkt !== undefined) entry.wkt = wkt;
        else warnings.push(`${label} /GCS /WKT 形状不合，已忽略不猜`);
      }
      const custom = boundedCatalogCustom(objects, gcs.entries,
        new Set(["Type", "EPSG", "WKT"]), `${label} /GCS`, warnings);
      if (custom) entry.custom = custom;
      measure.geographicCoordinateSystem = entry;
    }
  }
  for (const [key, field] of [
    ["GPTS", "geoPoints"], ["LPTS", "localPoints"],
    ["Bounds", "bounds"],
  ] as const) {
    if (!dict.entries.has(key)) continue;
    const points = parseMeasurePoints(objects, dict.entries.get(key),
      `${label} /${key}`, warnings);
    if (points !== undefined) measure[field] = points;
  }
  if (dict.entries.has("PCSM")) {
    const matrix = pdfNumberArray(objects, dict.entries.get("PCSM"), 16);
    if (matrix) measure.projectedMatrix = matrix;
    else {
      warnings.push(`${label} /PCSM 不是 16 个有限数，已忽略不猜`);
    }
  }
  const custom = boundedCatalogCustom(objects, dict.entries,
    new Set(["Type", "Subtype", "S", "X", "Y", "D", "A", "T",
      "GCS", "GPTS", "LPTS", "Bounds", "PCSM"]),
    label, warnings);
  if (custom) measure.custom = custom;
  return measure;
}

/**
 * 第 252 批：页级 /VP 视口与 /PresSteps 演示步骤（只列
 * 不应用不播放，动作只列类型不执行）。无 Catalog 时
 * 页树可用也照读，同页级 /PieceInfo 口径。
 */
function parsePageViewportsAndSteps(
  objects: Map<number, PdfObject>,
  pageDict: Extract<PdfValue, { kind: "dict" }>,
  page: number,
  viewports: PdfPageViewport[],
  steps: PdfPresentationStep[],
  warnings: string[],
): void {
  const state = { truncated: false };
  const label = `第 ${page} 页`;
  if (pageDict.entries.has("VP")) {
    const vp = derefPdfValue(objects, pageDict.entries.get("VP"),
      new Set());
    if (vp?.kind !== "array") {
      warnings.push(`${label} /VP 不是数组或引用缺失，视口未读`);
    } else {
      for (const item of vp.items) {
        if (viewports.length >= PDF_PAGE_VIEWPORT_MAX_ENTRIES) {
          warnings.push(
            `页级 /VP 超过 ${PDF_PAGE_VIEWPORT_MAX_ENTRIES} 个，其余未列`);
          break;
        }
        const dict = derefPdfValue(objects, item, new Set());
        if (dict?.kind !== "dict") {
          warnings.push(`${label} /VP 条目不是字典或引用缺失，已跳过`);
          continue;
        }
        const entry: PdfPageViewport = { page };
        const name = boundedNameOrString(objects,
          dict.entries.get("Name"), `${label} /VP`, warnings, state);
        if (name !== undefined) entry.name = name;
        else if (dict.entries.has("Name")) {
          warnings.push(`${label} /VP /Name 形状不合，已忽略不猜`);
        }
        const bbox = pdfNumberArray(objects, dict.entries.get("BBox"), 4);
        if (bbox) entry.bbox = bbox;
        else if (dict.entries.has("BBox")) {
          warnings.push(`${label} /VP /BBox 不是 4 个有限数，已忽略不猜`);
        }
        if (dict.entries.has("Measure")) {
          entry.hasMeasure = true;
          const measure = derefPdfValue(objects,
            dict.entries.get("Measure"), new Set());
          if (measure?.kind === "dict") {
            entry.measure = parseMeasure(objects, measure,
              `${label} /VP /Measure`, warnings, state);
            if (entry.measure.subtype !== undefined) {
              entry.measureSubtype = entry.measure.subtype;
            }
          } else {
            warnings.push(
              `${label} /VP /Measure 不是字典或引用缺失，只标有无不猜`);
          }
        }
        const custom = boundedCatalogCustom(objects, dict.entries,
          new Set(["Type", "Name", "BBox", "Measure"]),
          `${label} /VP`, warnings);
        if (custom) entry.custom = custom;
        viewports.push(entry);
      }
    }
  }
  if (pageDict.entries.has("PresSteps")) {
    const dict = derefPdfValue(objects,
      pageDict.entries.get("PresSteps"), new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`${label} /PresSteps 不是字典或引用缺失，演示步骤未读`);
    } else {
      const entry: PdfPresentationStep = { page };
      if (dict.entries.has("Dur")) {
        const dur = derefPdfValue(objects, dict.entries.get("Dur"),
          new Set());
        if (dur?.kind === "number" && Number.isFinite(dur.value)
          && dur.value >= 0) entry.duration = dur.value;
        else {
          warnings.push(`${label} /PresSteps /Dur 不是非负数，已忽略不猜`);
        }
      }
      for (const [key, hasField, typeField] of [
        ["NA", "hasNextAction", "nextActionType"],
        ["PA", "hasPrevAction", "prevActionType"],
      ] as const) {
        if (!dict.entries.has(key)) continue;
        entry[hasField] = true;
        const action = derefPdfValue(objects, dict.entries.get(key),
          new Set());
        if (action?.kind === "dict") {
          const type = boundedNameOrString(objects,
            action.entries.get("S"), `${label} /PresSteps /${key}`,
            warnings, state);
          if (type !== undefined) entry[typeField] = type;
          else {
            warnings.push(
              `${label} /PresSteps /${key} 动作缺 /S 类型，只标有无不猜`);
          }
        } else {
          warnings.push(
            `${label} /PresSteps /${key} 不是动作字典或引用缺失，只标有无不猜`);
        }
      }
      const custom = boundedCatalogCustom(objects, dict.entries,
        new Set(["Type", "NA", "PA", "Dur"]),
        `${label} /PresSteps`, warnings);
      if (custom) entry.custom = custom;
      steps.push(entry);
    }
  }
}

/**
 * 第 253 批：页级 /Tabs、/Dur、/Trans 显示设置（只列
 * 不应用不播放）。/Tabs 只认名字（R/C/S 已知枚举，
 * 未知原样列并警告）；/Dur 非负数；/Trans 列 /S 样式
 * （未知原样列并警告）//D 时长//Dm 维度//M 运动//
 * /Di 方向（数或名字）//SS 缩放，未知键进 custom。
 * 无 Catalog 时页树可用也照读，同页级 /VP 口径。
 */
function parsePageDisplay(
  objects: Map<number, PdfObject>,
  pageDict: Extract<PdfValue, { kind: "dict" }>,
  page: number,
  displays: PdfPageDisplay[],
  warnings: string[],
): void {
  if (!pageDict.entries.has("Tabs") && !pageDict.entries.has("Dur")
    && !pageDict.entries.has("Trans")) return;
  const state = { truncated: false };
  const label = `第 ${page} 页`;
  const entry: PdfPageDisplay = { page };
  if (pageDict.entries.has("Tabs")) {
    const tabs = derefPdfValue(objects, pageDict.entries.get("Tabs"),
      new Set());
    if (tabs?.kind === "name") {
      entry.tabs = tabs.value;
      if (!["R", "C", "S"].includes(tabs.value)) {
        warnings.push(
          `${label} /Tabs 值 /${tabs.value} 不是已知枚举，原样列不改写`);
      }
    } else {
      warnings.push(`${label} /Tabs 不是名字或引用缺失，已忽略不猜`);
    }
  }
  if (pageDict.entries.has("Dur")) {
    const dur = derefPdfValue(objects, pageDict.entries.get("Dur"),
      new Set());
    if (dur?.kind === "number" && Number.isFinite(dur.value)
      && dur.value >= 0) entry.duration = dur.value;
    else warnings.push(`${label} /Dur 不是非负数，已忽略不猜`);
  }
  if (pageDict.entries.has("Trans")) {
    const trans = derefPdfValue(objects, pageDict.entries.get("Trans"),
      new Set());
    if (trans?.kind !== "dict") {
      warnings.push(`${label} /Trans 不是字典或引用缺失，过渡未读`);
    } else {
      const t: PdfPageTransition = {};
      const style = boundedNameOrString(objects, trans.entries.get("S"),
        `${label} /Trans`, warnings, state);
      if (style !== undefined) {
        t.style = style;
        const known = ["Split", "Blinds", "Box", "Wipe", "Dissolve",
          "Glitter", "R", "Fly", "Push", "Cover", "Uncover", "Fade"];
        if (!known.includes(style)) {
          warnings.push(
            `${label} /Trans /S 值 /${style} 不是已知枚举，原样列不改写`);
        }
      } else if (trans.entries.has("S")) {
        warnings.push(`${label} /Trans /S 形状不合，已忽略不猜`);
      }
      for (const [key, field] of [["D", "duration"], ["SS", "scale"]] as const) {
        if (!trans.entries.has(key)) continue;
        const v = derefPdfValue(objects, trans.entries.get(key), new Set());
        if (v?.kind === "number" && Number.isFinite(v.value)
          && v.value >= 0) t[field] = v.value;
        else {
          warnings.push(
            `${label} /Trans /${key} 不是非负数，已忽略不猜`);
        }
      }
      for (const [key, field] of [["Dm", "dimension"], ["M", "motion"]] as const) {
        if (!trans.entries.has(key)) continue;
        const v = boundedNameOrString(objects, trans.entries.get(key),
          `${label} /Trans`, warnings, state);
        if (v !== undefined) t[field] = v;
        else {
          warnings.push(
            `${label} /Trans /${key} 形状不合，已忽略不猜`);
        }
      }
      if (trans.entries.has("Di")) {
        const di = derefPdfValue(objects, trans.entries.get("Di"),
          new Set());
        if (di?.kind === "number" && Number.isFinite(di.value)) {
          t.direction = di.value;
        } else if (di?.kind === "name") t.direction = di.value;
        else {
          warnings.push(
            `${label} /Trans /Di 不是数或名字，已忽略不猜`);
        }
      }
      const custom = boundedCatalogCustom(objects, trans.entries,
        new Set(["Type", "S", "D", "Dm", "M", "Di", "SS"]),
        `${label} /Trans`, warnings);
      if (custom) t.custom = custom;
      entry.transition = t;
    }
  }
  displays.push(entry);
}

/**
 * 第 254 批：页级其余页键（只列不应用不渲染）。
 * /Group 透明度组列子类型/色彩空间名（数组取首名）/
 * 孤立/镂空；/SeparationInfo 列分色页（按页树换算）与
 * 设备色剂；/TemplateInstantiated 模板名、/ID 页标识、
 * /PZ 首选缩放、/LastModified 最后修改（日期规范化）；
 * /Metadata 页元数据只报对象号/字节数、流排除正文
 * 不导出；/B 文章珠、/AF 关联文件、/OutputIntents
 * 页级输出意图只计数。形状不合明示忽略不猜，
 * 未知键进 custom。无 Catalog 时页树可用也照读。
 * 第 279 批加 /BoxColorInfo：CropBox/BleedBox/TrimBox/
 * ArtBox 各框列 /C RGB 颜色、/W 线宽、/S 样式（S/D，
 * 未知原样列并警告）、/D 虚线，只列不绘制。
 * 第 280 批加 /StructParents 结构父键（非负整数才列）
 * 与页级未识别键（厂商自加键只列键名/值形态/对象号/
 * 字典·数组计数，值绝不导出、嵌套流排除正文，上限
 * 100；已知标准页键不列）。
 */
function parsePageExtras(
  objects: Map<number, PdfObject>,
  pageDict: Extract<PdfValue, { kind: "dict" }>,
  page: number,
  pageNums: number[],
  extras: PdfPageExtra[],
  streamNums: Set<number>,
  warnings: string[],
): void {
  const keys = ["Group", "SeparationInfo", "TemplateInstantiated",
    "ID", "PZ", "LastModified", "Metadata", "B", "AF",
    "OutputIntents", "BoxColorInfo", "StructParents"];
  const label = `第 ${page} 页`;
  // 第 280 批：页级未识别键（只列名不列值，嵌套流排除
  // 正文；已知标准页键不列，含别处已读的页键）。
  const knownPageKeys = new Set(["Type", "Parent", "Resources",
    "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox",
    "BoxColorInfo", "Contents", "Rotate", "Group", "Thumb",
    "B", "Dur", "Trans", "Annots", "AA", "Metadata",
    "PieceInfo", "StructParents", "ID", "PZ", "SeparationInfo",
    "Tabs", "TemplateInstantiated", "PresSteps", "UserUnit",
    "VP", "AF", "OutputIntents", "LastModified"]);
  const customKeys: PdfPageCustomKey[] = [];
  for (const [key, value] of pageDict.entries) {
    if (knownPageKeys.has(key)) continue;
    const customEntry: PdfPageCustomKey = { key, valueKind: value.kind };
    if (value.kind === "ref") {
      customEntry.objectNum = value.num;
      if (!objects.has(value.num)) {
        warnings.push(
          `${label}未识别键 /${key} 对象 ${value.num} 不存在，只列键名不猜`);
      }
    } else if (value.kind === "dict") {
      customEntry.count = value.entries.size;
    } else if (value.kind === "array") {
      customEntry.count = value.items.length;
    }
    collectPrivateStreams(objects, value, 0, new Set(), streamNums);
    customKeys.push(customEntry);
  }
  if (!keys.some((k) => pageDict.entries.has(k))
    && !customKeys.length) return;
  const state = { truncated: false };
  const entry: PdfPageExtra = { page };
  if (customKeys.length) {
    if (customKeys.length > 100) {
      warnings.push(
        `${label}未识别键超过 100 个，只列前 100 个（共 ${customKeys.length} 个）`);
    }
    entry.customKeys = customKeys.slice(0, 100);
  }
  if (pageDict.entries.has("StructParents")) {
    const sp = derefPdfValue(objects,
      pageDict.entries.get("StructParents"), new Set());
    if (sp?.kind === "number" && Number.isInteger(sp.value)
      && sp.value >= 0) entry.structParents = sp.value;
    else {
      warnings.push(
        `${label} /StructParents 不是非负整数，已忽略不猜`);
    }
  }
  const boolOf = (dict: Extract<PdfValue, { kind: "dict" }>,
    key: string, where: string): boolean | undefined => {
    if (!dict.entries.has(key)) return undefined;
    const v = derefPdfValue(objects, dict.entries.get(key), new Set());
    if (v?.kind === "word" && (v.value === "true" || v.value === "false")) {
      return v.value === "true";
    }
    warnings.push(`${where} /${key} 不是布尔，已忽略不猜`);
    return undefined;
  };
  if (pageDict.entries.has("Group")) {
    const g = derefPdfValue(objects, pageDict.entries.get("Group"),
      new Set());
    if (g?.kind !== "dict") {
      warnings.push(`${label} /Group 不是字典或引用缺失，透明度组未读`);
    } else {
      const group: PdfPageGroup = {};
      const subtype = boundedNameOrString(objects, g.entries.get("S"),
        `${label} /Group`, warnings, state);
      if (subtype !== undefined) group.subtype = subtype;
      else if (g.entries.has("S")) {
        warnings.push(`${label} /Group /S 形状不合，已忽略不猜`);
      }
      if (g.entries.has("CS")) {
        const csRaw = g.entries.get("CS");
        const cs = derefPdfValue(objects, csRaw, new Set());
        const first = cs?.kind === "array" && cs.items.length
          ? derefPdfValue(objects, cs.items[0], new Set()) : cs;
        if (first?.kind === "name" || first?.kind === "string") {
          group.colorSpace = first.value.slice(0, PDF_CATALOG_MAX_TEXT);
        } else {
          warnings.push(`${label} /Group /CS 形状不合，已忽略不猜`);
        }
        collectPrivateStreams(objects, csRaw, 0, new Set(), streamNums);
      }
      const isolated = boolOf(g, "I", `${label} /Group`);
      if (isolated !== undefined) group.isolated = isolated;
      const knockout = boolOf(g, "K", `${label} /Group`);
      if (knockout !== undefined) group.knockout = knockout;
      const custom = boundedCatalogCustom(objects, g.entries,
        new Set(["Type", "S", "CS", "I", "K"]),
        `${label} /Group`, warnings);
      if (custom) group.custom = custom;
      entry.group = group;
    }
  }
  if (pageDict.entries.has("SeparationInfo")) {
    const s = derefPdfValue(objects,
      pageDict.entries.get("SeparationInfo"), new Set());
    if (s?.kind !== "dict") {
      warnings.push(
        `${label} /SeparationInfo 不是字典或引用缺失，分色信息未读`);
    } else {
      const sep: PdfPageSeparation = {};
      if (s.entries.has("Pages")) {
        const arr = derefPdfValue(objects, s.entries.get("Pages"),
          new Set());
        if (arr?.kind !== "array") {
          warnings.push(
            `${label} /SeparationInfo /Pages 不是数组，已忽略不猜`);
        } else {
          const pages: number[] = [];
          for (const item of arr.items.slice(0, 1000)) {
            const idx = item.kind === "ref"
              ? pageNums.indexOf(item.num) : -1;
            if (idx >= 0) pages.push(idx + 1);
            else {
              warnings.push(
                `${label} /SeparationInfo /Pages 含非页树页引用，已跳过不猜`);
            }
          }
          if (arr.items.length > 1000) {
            warnings.push(
              `${label} /SeparationInfo /Pages 超过 1000 项，其余未列`);
          }
          if (pages.length) sep.pages = pages;
        }
      }
      const colorant = boundedNameOrString(objects,
        s.entries.get("DeviceColorant"),
        `${label} /SeparationInfo`, warnings, state);
      if (colorant !== undefined) sep.deviceColorant = colorant;
      else if (s.entries.has("DeviceColorant")) {
        warnings.push(
          `${label} /SeparationInfo /DeviceColorant 形状不合，已忽略不猜`);
      }
      const custom = boundedCatalogCustom(objects, s.entries,
        new Set(["Pages", "DeviceColorant"]),
        `${label} /SeparationInfo`, warnings);
      if (custom) sep.custom = custom;
      entry.separationInfo = sep;
    }
  }
  for (const [key, field] of [["TemplateInstantiated",
    "templateInstantiated"], ["ID", "id"]] as const) {
    if (!pageDict.entries.has(key)) continue;
    const v = boundedNameOrString(objects, pageDict.entries.get(key),
      label, warnings, state);
    if (v !== undefined) entry[field] = v;
    else warnings.push(`${label} /${key} 形状不合，已忽略不猜`);
  }
  if (pageDict.entries.has("PZ")) {
    const pz = derefPdfValue(objects, pageDict.entries.get("PZ"),
      new Set());
    if (pz?.kind === "number" && Number.isFinite(pz.value)
      && pz.value > 0) entry.preferredZoom = pz.value;
    else warnings.push(`${label} /PZ 不是正数，已忽略不猜`);
  }
  if (pageDict.entries.has("LastModified")) {
    const lm = boundedNameOrString(objects,
      pageDict.entries.get("LastModified"), label, warnings, state);
    if (lm !== undefined) entry.lastModified = normalizePdfDate(lm);
    else warnings.push(`${label} /LastModified 形状不合，已忽略不猜`);
  }
  if (pageDict.entries.has("Metadata")) {
    const raw = pageDict.entries.get("Metadata");
    const obj = raw?.kind === "ref" ? objects.get(raw.num) : undefined;
    if (obj && obj.stream !== null) {
      entry.metadataObjectNum = obj.num;
      entry.metadataBytes = obj.stream.length;
      streamNums.add(obj.num);
    } else {
      warnings.push(
        `${label} /Metadata 不是元数据流或引用缺失，已忽略不猜`);
      collectPrivateStreams(objects, raw, 0, new Set(), streamNums);
    }
  }
  for (const [key, field] of [["B", "beadCount"],
    ["AF", "associatedFileCount"],
    ["OutputIntents", "outputIntentCount"]] as const) {
    if (!pageDict.entries.has(key)) continue;
    const v = derefPdfValue(objects, pageDict.entries.get(key),
      new Set());
    if (v?.kind === "array") entry[field] = v.items.length;
    else if (key === "B" && v?.kind === "dict") entry[field] = 1;
    else warnings.push(`${label} /${key} 不是数组，已忽略不猜`);
    if (key === "OutputIntents") {
      collectPrivateStreams(objects, pageDict.entries.get(key),
        0, new Set(), streamNums);
    }
  }
  if (pageDict.entries.has("BoxColorInfo")) {
    const info = derefPdfValue(objects,
      pageDict.entries.get("BoxColorInfo"), new Set());
    if (info?.kind !== "dict") {
      warnings.push(
        `${label} /BoxColorInfo 不是字典或引用缺失，框线信息未读`);
    } else {
      const boxes: PdfPageBoxColor[] = [];
      for (const boxName of ["CropBox", "BleedBox", "TrimBox",
        "ArtBox"]) {
        if (!info.entries.has(boxName)) continue;
        const where = `${label} /BoxColorInfo /${boxName}`;
        const boxDict = derefPdfValue(objects,
          info.entries.get(boxName), new Set());
        if (boxDict?.kind !== "dict") {
          warnings.push(`${where} 不是字典或引用缺失，已跳过不猜`);
          continue;
        }
        const box: PdfPageBoxColor = { box: boxName };
        if (boxDict.entries.has("C")) {
          const c = derefPdfValue(objects, boxDict.entries.get("C"),
            new Set());
          const comps = c?.kind === "array" ? c.items.map((item) =>
            derefPdfValue(objects, item, new Set())) : [];
          if (c?.kind === "array" && comps.length === 3
            && comps.every((v) => v?.kind === "number"
              && Number.isFinite(v.value) && v.value >= 0
              && v.value <= 1)) {
            box.color = comps.map((v) =>
              (v as Extract<PdfValue, { kind: "number" }>).value);
          } else {
            warnings.push(
              `${where} /C 不是三个 0..1 数，颜色未读不猜`);
          }
        }
        if (boxDict.entries.has("W")) {
          const w = derefPdfValue(objects, boxDict.entries.get("W"),
            new Set());
          if (w?.kind === "number" && Number.isFinite(w.value)
            && w.value >= 0) box.width = w.value;
          else warnings.push(`${where} /W 不是非负数，线宽未读不猜`);
        }
        if (boxDict.entries.has("S")) {
          const s = derefPdfValue(objects, boxDict.entries.get("S"),
            new Set());
          if (s?.kind === "name") {
            box.style = s.value.slice(0, PDF_CATALOG_MAX_TEXT);
            if (s.value !== "S" && s.value !== "D") {
              warnings.push(
                `${where} /S 值 /${s.value} 不是已知样式，原样列不改写`);
            }
          } else {
            warnings.push(`${where} /S 不是名字，样式未读不猜`);
          }
        }
        if (boxDict.entries.has("D")) {
          const d = derefPdfValue(objects, boxDict.entries.get("D"),
            new Set());
          const segs = d?.kind === "array" ? d.items.map((item) =>
            derefPdfValue(objects, item, new Set())) : [];
          if (d?.kind === "array" && segs.every((v) =>
            v?.kind === "number" && Number.isFinite(v.value)
            && v.value >= 0)) {
            if (segs.length > 100) {
              warnings.push(
                `${where} /D 超过 100 个段长，只列前 100 个`);
            }
            box.dash = segs.slice(0, 100).map((v) =>
              (v as Extract<PdfValue, { kind: "number" }>).value);
          } else {
            warnings.push(
              `${where} /D 不是非负数数组，虚线未读不猜`);
          }
        }
        const custom = boundedCatalogCustom(objects, boxDict.entries,
          new Set(["C", "W", "S", "D"]), where, warnings);
        if (custom) box.custom = custom;
        boxes.push(box);
      }
      entry.boxColorInfo = boxes;
      const topCustom = boundedCatalogCustom(objects, info.entries,
        new Set(["CropBox", "BleedBox", "TrimBox", "ArtBox"]),
        `${label} /BoxColorInfo`, warnings);
      if (topCustom) entry.boxColorInfoCustom = topCustom;
    }
  }
  extras.push(entry);
}

/**
 * 第 281 批：页树中间节点清单（只列不应用）。此前页序
 * 与每页几何已列，但中间 /Pages 节点整批不可见：各节点
 * /Count 声明页数与实际叶子页数对不对得上、哪层带了
 * 可继承的 Resources/MediaBox/CropBox/Rotate、厂商在
 * 节点上自加了什么键，无从核对。现沿 Catalog /Pages
 * （无 Catalog 时回退唯一未被 /Kids 引用的 /Type/Pages
 * 根，同页序口径）先序逐节点列深度/声明页数/直接子项
 * 数/实际叶子页数/首末页序/可继承键/未识别键（只列名
 * 不列值、嵌套流排除正文）；声明与实际不一致、成环/
 * 超深 32/超 1000 个节点/引用缺失/形状不合明示不猜。
 */
function parsePageTreeNodes(
  objects: Map<number, PdfObject>,
  catalog: PdfValue | undefined,
  pageNums: number[],
  streamNums: Set<number>,
  warnings: string[],
): PdfPageTreeNode[] {
  const nodes: PdfPageTreeNode[] = [];
  let rootValue: PdfValue | undefined;
  if (catalog?.kind === "dict") rootValue = catalog.entries.get("Pages");
  if (rootValue === undefined) {
    const kidNums = new Set<number>();
    for (const obj of objects.values()) {
      for (const k of dictRefs(obj.dict, "Kids")) kidNums.add(k);
    }
    const roots = [...objects.values()]
      .filter((o) => /\/Type\s*\/Pages\b/.test(o.dict)
        && !kidNums.has(o.num));
    if (roots.length === 1) {
      rootValue = { kind: "ref", num: (roots[0] as PdfObject).num };
    }
  }
  if (rootValue === undefined) return nodes;
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  const visited = new Set<number>();
  let capWarned = false;
  const isNodeDict = (
    dict: Extract<PdfValue, { kind: "dict" }>,
  ): boolean => {
    const type = dict.entries.get("Type");
    if (type?.kind === "name" && type.value === "Pages") return true;
    if (type?.kind === "name" && type.value === "Page") return false;
    return dict.entries.has("Kids");
  };
  interface Subtree { leaves: number; first?: number; last?: number }
  const walk = (
    value: PdfValue,
    depth: number,
  ): Subtree => {
    const objectNum = value.kind === "ref" ? value.num : undefined;
    const label = objectNum !== undefined
      ? `页树节点 ${objectNum}` : "页树内嵌节点";
    if (depth > 32) {
      warnings.push(`${label} 深度超过 32，更深节点未列不猜`);
      return { leaves: 0 };
    }
    if (objectNum !== undefined) {
      if (visited.has(objectNum)) {
        warnings.push(`${label} 重复出现（成环或共享），只列一次`);
        return { leaves: 0 };
      }
      visited.add(objectNum);
      if (!objects.has(objectNum)) {
        warnings.push(`${label} 对象不存在，节点未读不猜`);
        return { leaves: 0 };
      }
    }
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(`${label} 不是字典或引用缺失，节点未读不猜`);
      return { leaves: 0 };
    }
    const entry: PdfPageTreeNode = {
      depth, kidCount: 0, leafCount: 0,
    };
    if (objectNum !== undefined) entry.objectNum = objectNum;
    if (nodes.length < 1000) nodes.push(entry);
    else if (!capWarned) {
      warnings.push("页树节点超过 1000 个，只列前 1000 个");
      capWarned = true;
    }
    const inherited = ["Resources", "MediaBox", "CropBox", "Rotate"]
      .filter((k) => dict.entries.has(k));
    if (inherited.length) entry.inherited = inherited;
    const knownNodeKeys = new Set(["Type", "Parent", "Kids", "Count",
      "Resources", "MediaBox", "CropBox", "Rotate"]);
    const customKeys: PdfPageCustomKey[] = [];
    for (const [key, v] of dict.entries) {
      if (knownNodeKeys.has(key)) continue;
      const customEntry: PdfPageCustomKey = { key, valueKind: v.kind };
      if (v.kind === "ref") {
        customEntry.objectNum = v.num;
        if (!objects.has(v.num)) {
          warnings.push(
            `${label}未识别键 /${key} 对象 ${v.num} 不存在，只列键名不猜`);
        }
      } else if (v.kind === "dict") {
        customEntry.count = v.entries.size;
      } else if (v.kind === "array") {
        customEntry.count = v.items.length;
      }
      collectPrivateStreams(objects, v, 0, new Set(), streamNums);
      customKeys.push(customEntry);
    }
    if (customKeys.length) {
      if (customKeys.length > 100) {
        warnings.push(
          `${label}未识别键超过 100 个，只列前 100 个（共 ${customKeys.length} 个）`);
      }
      entry.customKeys = customKeys.slice(0, 100);
    }
    if (dict.entries.has("Count")) {
      const count = derefPdfValue(objects,
        dict.entries.get("Count"), new Set());
      if (count?.kind === "number" && Number.isInteger(count.value)
        && count.value >= 0) entry.declaredCount = count.value;
      else {
        warnings.push(`${label} /Count 不是非负整数，已忽略不猜`);
      }
    }
    const kids = derefPdfValue(objects,
      dict.entries.get("Kids"), new Set());
    if (kids?.kind !== "array") {
      if (dict.entries.has("Kids")) {
        warnings.push(`${label} /Kids 不是数组或引用缺失，子项未读不猜`);
      }
      return { leaves: 0 };
    }
    entry.kidCount = kids.items.length;
    let leaves = 0;
    let first: number | undefined;
    let last: number | undefined;
    for (const kid of kids.items) {
      const kidDict = derefPdfValue(objects, kid, new Set());
      if (kidDict?.kind !== "dict") {
        warnings.push(
          `${label} 的子项${kid.kind === "ref" ? ` ${kid.num}` : ""} 不是字典或引用缺失，已跳过不猜`);
        continue;
      }
      if (isNodeDict(kidDict)) {
        const sub = walk(kid, depth + 1);
        leaves += sub.leaves;
        if (first === undefined) first = sub.first;
        if (sub.last !== undefined) last = sub.last;
      } else {
        leaves += 1;
        const page = kid.kind === "ref"
          ? pageIndex.get(kid.num) : undefined;
        if (page !== undefined) {
          if (first === undefined) first = page;
          last = page;
        }
      }
    }
    entry.leafCount = leaves;
    if (first !== undefined) entry.firstPage = first;
    if (last !== undefined) entry.lastPage = last;
    if (entry.declaredCount !== undefined
      && entry.declaredCount !== leaves) {
      warnings.push(
        `${label} /Count 声明 ${entry.declaredCount} 页，实际叶子页 ${leaves} 页，不一致只列不改`);
    }
    const subtree: Subtree = { leaves };
    if (first !== undefined) subtree.first = first;
    if (last !== undefined) subtree.last = last;
    return subtree;
  };
  const rootDict = derefPdfValue(objects, rootValue, new Set());
  if (rootDict?.kind === "dict" && isNodeDict(rootDict)) {
    walk(rootValue, 0);
  } else if (rootDict?.kind === "dict") {
    warnings.push("Catalog /Pages 不是页树节点，页树节点未列不猜");
  } else {
    warnings.push("Catalog /Pages 形状不合或引用缺失，页树节点未列不猜");
  }
  return nodes;
}

/**
 * 第 282 批：每页 /Contents 内容流清单（只列不解码，
 * 不改正文抽取口径）。此前内容流只合并抽文本，看不到
 * 每页几条流、各流编码字节/过滤器、哪条被多页共享、
 * 哪条引用缺失。现按页序逐页列：单引用一条、数组
 * （含间接数组）按序逐条，上限 100 条截断明示；无
 * /Contents 或空数组为空清单（空白页）；流字典读
 * /Length 编码字节、/Filter 名清单、/DecodeParms·/DP
 * 有无，形状不合明示缺省；对象缺失/无流数据只列
 * 对象号明示；同一流被多页引用标 sharedPages。
 */
function parsePageContents(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  warnings: string[],
): PdfPageContents[] {
  const rawItems: PdfValue[][] = pageNums.map((pageNum, idx) => {
    const pageObj = objects.get(pageNum);
    const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    if (pageDict?.kind !== "dict"
      || !pageDict.entries.has("Contents")) return [];
    const contents = pageDict.entries.get("Contents") as PdfValue;
    const derefed = derefPdfValue(objects, contents, new Set());
    if (derefed?.kind === "array") return derefed.items;
    if (contents.kind === "ref") return [contents];
    warnings.push(
      `第 ${idx + 1} 页 /Contents 不是流引用或引用数组，内容流未列不猜`);
    return [];
  });
  const pagesByStream = new Map<number, number[]>();
  rawItems.forEach((items, idx) => {
    for (const item of items) {
      if (item.kind !== "ref") continue;
      const pages = pagesByStream.get(item.num) ?? [];
      if (!pages.includes(idx + 1)) pages.push(idx + 1);
      pagesByStream.set(item.num, pages);
    }
  });
  return rawItems.map((items, idx) => {
    const page = idx + 1;
    let truncated = false;
    if (items.length > 100) {
      warnings.push(
        `第 ${page} 页内容流超过 100 条，只列前 100 条（共 ${items.length} 条）`);
      truncated = true;
    }
    const streams: PdfPageContentStream[] = items.slice(0, 100)
      .map((item) => {
        if (item.kind !== "ref") {
          warnings.push(
            `第 ${page} 页内容流条目不是流引用，已跳过不猜`);
          return {};
        }
        const entry: PdfPageContentStream = { objectNum: item.num };
        const shared = pagesByStream.get(item.num);
        if (shared && shared.length > 1) entry.sharedPages = [...shared];
        const obj = objects.get(item.num);
        if (!obj) {
          warnings.push(
            `第 ${page} 页内容流对象 ${item.num} 不存在，只列对象号不猜`);
          return entry;
        }
        const dict = parsePdfValue(obj.dict);
        if (dict?.kind === "dict") {
          if (dict.entries.has("Length")) {
            const len = derefPdfValue(objects,
              dict.entries.get("Length"), new Set());
            if (len?.kind === "number" && Number.isInteger(len.value)
              && len.value >= 0) entry.encodedBytes = len.value;
            else {
              warnings.push(
                `第 ${page} 页内容流 ${item.num} /Length 不是非负整数，编码字节数缺省不猜`);
            }
          }
          if (dict.entries.has("Filter")) {
            const filter = derefPdfValue(objects,
              dict.entries.get("Filter"), new Set());
            const names = filter?.kind === "name" ? [filter.value]
              : filter?.kind === "array"
                ? filter.items
                  .map((f) => {
                    const d = derefPdfValue(objects, f, new Set());
                    return d?.kind === "name" ? d.value : undefined;
                  })
                  .filter((v): v is string => v !== undefined)
                : [];
            if (names.length > 0) entry.filters = names;
            else {
              warnings.push(
                `第 ${page} 页内容流 ${item.num} /Filter 形状认不出，该字段缺省不猜`);
            }
          }
          if (dict.entries.has("DecodeParms")
            || dict.entries.has("DP")) entry.hasDecodeParms = true;
        }
        if (obj.stream === null) {
          warnings.push(
            `第 ${page} 页内容流 ${item.num} 无流数据或解码失败，只列字典信息不猜`);
        }
        return entry;
      });
    const out: PdfPageContents = { page, streams };
    if (!truncated && streams.length > 0
      && streams.every((s) => s.encodedBytes !== undefined)) {
      out.totalEncodedBytes = streams
        .reduce((sum, s) => sum + (s.encodedBytes as number), 0);
    }
    return out;
  });
}

/**
 * 第 283 批：每页 /Resources 资源字典清单（只列不应用
 * 不渲染）。此前字体/图片/图形/Form 各清单分开列，看不
 * 到每页资源字典全貌：资源是本页自带还是祖先继承、哪
 * 几页共享同一字典、/ProcSet 声明了什么、厂商自加了
 * 什么顶层键。现按页序逐页列（近者胜，同几何继承口
 * 径）：来源与提供者对象号、字典对象号与跨页共享、已
 * 知类别（Font/XObject/ExtGState/ColorSpace/Pattern/
 * Shading/Properties）逐类资源名（上限 100 个截断明
 * 示）、/ProcSet 名清单、未识别顶层键（只列名不列
 * 值、嵌套流排除正文）；类别不是字典/引用缺失/形状不
 * 合明示不猜，无资源字典标 source=none 不冒充空字典。
 */
function parsePageResources(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
  streamNums: Set<number>,
  warnings: string[],
): PdfPageResources[] {
  const knownCategories = ["Font", "XObject", "ExtGState",
    "ColorSpace", "Pattern", "Shading", "Properties"];
  interface Found {
    value: PdfValue;
    source: "own" | "inherited";
    sourceObjectNum: number;
  }
  const found: (Found | undefined)[] = pageNums.map((pageNum, idx) => {
    const chain = [pageNum,
      ...[...(pageAncestors[idx] ?? [])].reverse()];
    for (const [depth, num] of chain.entries()) {
      const obj = objects.get(num);
      if (!obj) continue;
      const dict = parsePdfValue(obj.dict);
      if (dict?.kind !== "dict" || !dict.entries.has("Resources")) {
        continue;
      }
      return {
        value: dict.entries.get("Resources") as PdfValue,
        source: depth === 0 ? "own" as const : "inherited" as const,
        sourceObjectNum: num,
      };
    }
    return undefined;
  });
  const pagesByObject = new Map<number, number[]>();
  found.forEach((entry, idx) => {
    if (entry?.value.kind !== "ref") return;
    const pages = pagesByObject.get(entry.value.num) ?? [];
    pages.push(idx + 1);
    pagesByObject.set(entry.value.num, pages);
  });
  return pageNums.map((_, idx) => {
    const page = idx + 1;
    const hit = found[idx];
    if (!hit) return { page, source: "none" as const, categories: [] };
    const out: PdfPageResources = {
      page, source: hit.source, sourceObjectNum: hit.sourceObjectNum,
      categories: [],
    };
    if (hit.value.kind === "ref") {
      out.objectNum = hit.value.num;
      const shared = pagesByObject.get(hit.value.num);
      if (shared && shared.length > 1) out.sharedPages = [...shared];
      if (!objects.has(hit.value.num)) {
        warnings.push(
          `第 ${page} 页 /Resources 对象 ${hit.value.num} 不存在，资源清单未读不猜`);
        return out;
      }
    }
    const dict = derefPdfValue(objects, hit.value, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(
        `第 ${page} 页 /Resources 不是字典，资源清单未读不猜`);
      return out;
    }
    if (dict.entries.has("ProcSet")) {
      const procSet = derefPdfValue(objects,
        dict.entries.get("ProcSet"), new Set());
      const names = procSet?.kind === "array"
        ? procSet.items.map((item) => {
          const d = derefPdfValue(objects, item, new Set());
          return d?.kind === "name" ? d.value : undefined;
        }) : [];
      if (procSet?.kind === "array"
        && names.every((n) => n !== undefined)) {
        if (names.length > 100) {
          warnings.push(
            `第 ${page} 页 /ProcSet 超过 100 个，只列前 100 个（共 ${names.length} 个）`);
        }
        out.procSet = (names as string[]).slice(0, 100);
      } else {
        warnings.push(
          `第 ${page} 页 /ProcSet 不是名字数组，过程集未读不猜`);
      }
    }
    for (const category of knownCategories) {
      if (!dict.entries.has(category)) continue;
      const sub = derefPdfValue(objects,
        dict.entries.get(category), new Set());
      if (sub?.kind !== "dict") {
        warnings.push(
          `第 ${page} 页 /Resources /${category} 不是字典或引用缺失，该类资源名未列不猜`);
        out.categories.push({ category, names: [], total: 0 });
        continue;
      }
      const names = [...sub.entries.keys()];
      if (names.length > 100) {
        warnings.push(
          `第 ${page} 页 /Resources /${category} 超过 100 个，只列前 100 个（共 ${names.length} 个）`);
      }
      out.categories.push({
        category, names: names.slice(0, 100), total: names.length,
      });
    }
    const knownKeys = new Set([...knownCategories, "ProcSet"]);
    const customKeys: PdfPageCustomKey[] = [];
    for (const [key, value] of dict.entries) {
      if (knownKeys.has(key)) continue;
      const entry: PdfPageCustomKey = { key, valueKind: value.kind };
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        if (!objects.has(value.num)) {
          warnings.push(
            `第 ${page} 页 /Resources 未识别键 /${key} 对象 ${value.num} 不存在，只列键名不猜`);
        }
      } else if (value.kind === "dict") {
        entry.count = value.entries.size;
      } else if (value.kind === "array") {
        entry.count = value.items.length;
      }
      collectPrivateStreams(objects, value, 0, new Set(), streamNums);
      customKeys.push(entry);
    }
    if (customKeys.length) {
      if (customKeys.length > 100) {
        warnings.push(
          `第 ${page} 页 /Resources 未识别键超过 100 个，只列前 100 个（共 ${customKeys.length} 个）`);
      }
      out.customKeys = customKeys.slice(0, 100);
    }
    return out;
  });
}


/**
 * 第 293 批：每页 /Resources /Properties 标记内容属性
 * 表清单（只列不应用）。此前 /Properties 只抽 OCG/OCMD
 * 进图层清单，Span 的 /Alt//ActualText//E//Lang、
 * Artifact 的 /Type//Subtype//BBox//Attached、属性表
 * 里的 /OC 引用与厂商自加键整批不可见，嵌套流字节含
 * Tj 字样还会冒充页面文本。现仅列带 /Properties 的页
 * （资源字典祖先继承近者胜，同第 283 批口径）：逐条
 * 列资源名/对象号/内嵌/跨页共享、/Type//Subtype 原样、
 * /OC 图层引用与类型、OCG /Name、OCMD /OCGs 数、属性
 * 文本（有界截断）、/BBox//Attached//MCID、未识别键
 * 只列名不列值（上限 100）；条目不是字典/引用缺失/字段
 * 形状不合明示不猜，嵌套流排除正文抽取。Form/批注
 * 外观 Resources 的非图层属性表第 294 批已列
 * （containerProperties，图层成员关系第 243 批已列）。
 */
function parsePageProperties(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
  streamNums: Set<number>,
  warnings: string[],
): PdfPageProperties[] {
  interface Found {
    page: number;
    source: "own" | "inherited";
    sourceObjectNum: number;
    value: PdfValue;
  }
  const found: Found[] = [];
  pageNums.forEach((pageNum, idx) => {
    const chain = [pageNum,
      ...[...(pageAncestors[idx] ?? [])].reverse()];
    for (const [depth, num] of chain.entries()) {
      const obj = objects.get(num);
      if (!obj) continue;
      const dict = parsePdfValue(obj.dict);
      if (dict?.kind !== "dict" || !dict.entries.has("Resources")) {
        continue;
      }
      const resources = derefPdfValue(objects,
        dict.entries.get("Resources"), new Set());
      if (resources?.kind === "dict"
        && resources.entries.has("Properties")) {
        found.push({
          page: idx + 1,
          source: depth === 0 ? "own" : "inherited",
          sourceObjectNum: num,
          value: resources.entries.get("Properties") as PdfValue,
        });
      }
      break; // Resources 整字典继承、近者胜
    }
  });
  // 跨页共享：同一属性对象被多页 /Properties 引用。
  const pagesByObject = new Map<number, number[]>();
  for (const hit of found) {
    const dict = derefPdfValue(objects, hit.value, new Set());
    if (dict?.kind !== "dict") continue;
    for (const value of dict.entries.values()) {
      if (value.kind !== "ref") continue;
      const pages = pagesByObject.get(value.num) ?? [];
      if (!pages.includes(hit.page)) pages.push(hit.page);
      pagesByObject.set(value.num, pages);
    }
  }
  return parsePagePropertiesTail(objects, found, pagesByObject,
    streamNums, warnings);
}

/**
 * 第 294 批：单个 /Properties 属性表字典解析（第 293 批
 * 页级与本批容器级共用同一口径）：逐条列资源名/对象号/
 * 内嵌、/Type//Subtype 原样、/OC 图层引用与类型、OCG
 * /Name、OCMD /OCGs 数、属性文本（有界截断）、/BBox/
 * /Attached//MCID、未识别键只列名不列值（上限 100）；
 * 条目不是字典/引用缺失/字段形状不合明示不猜，嵌套流
 * 排除正文抽取。label 为警告前缀（如「第 1 页
 * /Properties」），pagesByObject 仅页级传（跨页共享）。
 */
function parsePropertiesDict(
  objects: Map<number, PdfObject>,
  value: PdfValue,
  label: string,
  streamNums: Set<number>,
  warnings: string[],
  pagesByObject?: Map<number, number[]>,
): {
  propertiesObjectNum?: number;
  total: number;
  properties: PdfPageProperty[];
} {
  const knownKeys = new Set(["Type", "Subtype", "OC", "Alt",
    "ActualText", "E", "Lang", "BBox", "Attached", "MCID",
    "Name", "Intent", "Usage", "OCGs", "P", "VE"]);
  const textField = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    key: string,
    label: string,
  ): string | undefined => {
    if (!dict.entries.has(key)) return undefined;
    const v = derefPdfValue(objects, dict.entries.get(key),
      new Set());
    if (v?.kind !== "string") {
      warnings.push(`${label} /${key} 不是字符串，该字段缺省不猜`);
      return undefined;
    }
    if (v.value.length > 2000) {
      warnings.push(`${label} /${key} 超过 2000 字已截断`);
      return v.value.slice(0, 2000);
    }
    return v.value;
  };
  const nameField = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    key: string,
    label: string,
  ): string | undefined => {
    if (!dict.entries.has(key)) return undefined;
    const v = derefPdfValue(objects, dict.entries.get(key),
      new Set());
    if (v?.kind !== "name" || !v.value) {
      warnings.push(`${label} /${key} 不是名字，该字段缺省不猜`);
      return undefined;
    }
    return v.value;
  };
  const out: {
    propertiesObjectNum?: number;
    total: number;
    properties: PdfPageProperty[];
  } = { total: 0, properties: [] };
  {
    if (value.kind === "ref") {
      out.propertiesObjectNum = value.num;
      if (!objects.has(value.num)) {
        warnings.push(
          `${label} 对象 ${value.num} 不存在，属性表未列不猜`);
        return out;
      }
    }
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(
        `${label} 不是字典，属性表未列不猜`);
      return out;
    }
    out.total = dict.entries.size;
    if (out.total > 100) {
      warnings.push(
        `${label} 超过 100 条，只列前 100 条（共 ${out.total} 条）`);
    }
    out.properties = [...dict.entries].slice(0, 100)
      .map(([name, value]) => {
        const entryLabel = `${label} /${name}`;
        collectPrivateStreams(objects, value, 0, new Set(),
          streamNums);
        const entry: PdfPageProperty = { name };
        if (value.kind === "ref") {
          entry.objectNum = value.num;
          const shared = pagesByObject?.get(value.num);
          if (shared && shared.length > 1) {
            entry.sharedPages = [...shared];
          }
          if (!objects.has(value.num)) {
            warnings.push(
              `${entryLabel} 对象 ${value.num} 不存在，只列资源名不猜`);
            return entry;
          }
        } else if (value.kind === "dict") {
          entry.inline = true;
        }
        const prop = derefPdfValue(objects, value, new Set());
        if (prop?.kind !== "dict") {
          warnings.push(
            `${entryLabel} 不是属性字典，只列资源名不猜`);
          return entry;
        }
        const type = nameField(prop, "Type", entryLabel);
        if (type !== undefined) entry.type = type;
        const subtype = nameField(prop, "Subtype", entryLabel);
        if (subtype !== undefined) entry.subtype = subtype;
        if (prop.entries.has("OC")) {
          const oc = prop.entries.get("OC") as PdfValue;
          if (oc.kind === "ref") {
            entry.ocObjectNum = oc.num;
            if (!objects.has(oc.num)) {
              warnings.push(
                `${entryLabel} /OC 对象 ${oc.num} 不存在，图层类型未列不猜`);
            }
          }
          const ocDict = derefPdfValue(objects, oc, new Set());
          if (ocDict?.kind === "dict") {
            const ocType = nameField(ocDict, "Type",
              `${entryLabel} /OC`);
            if (ocType !== undefined) entry.ocType = ocType;
          } else if (oc.kind !== "ref" || objects.has(oc.num)) {
            warnings.push(
              `${entryLabel} /OC 不是图层字典，图层类型未列不猜`);
          }
        }
        if (type === "OCG") {
          const layerName = textField(prop, "Name", entryLabel);
          if (layerName !== undefined) entry.layerName = layerName;
        }
        if (type === "OCMD" && prop.entries.has("OCGs")) {
          const raw = prop.entries.get("OCGs") as PdfValue;
          const ocgs = derefPdfValue(objects, raw, new Set());
          if (ocgs?.kind === "array") {
            entry.ocgCount = ocgs.items.length;
          } else if (raw.kind === "ref" && ocgs?.kind === "dict") {
            entry.ocgCount = 1;
          } else {
            warnings.push(
              `${entryLabel} /OCGs 不是数组或图层引用，图层数未列不猜`);
          }
        }
        const alt = textField(prop, "Alt", entryLabel);
        if (alt !== undefined) entry.alt = alt;
        const actualText = textField(prop, "ActualText", entryLabel);
        if (actualText !== undefined) entry.actualText = actualText;
        const expansion = textField(prop, "E", entryLabel);
        if (expansion !== undefined) entry.expansion = expansion;
        const lang = textField(prop, "Lang", entryLabel);
        if (lang !== undefined) entry.lang = lang;
        if (prop.entries.has("BBox")) {
          const bbox = derefPdfValue(objects,
            prop.entries.get("BBox"), new Set());
          const nums = bbox?.kind === "array"
            ? bbox.items.map((item) => {
              const d = derefPdfValue(objects, item, new Set());
              return d?.kind === "number" && Number.isFinite(d.value)
                ? d.value : undefined;
            }) : [];
          if (nums.length === 4
            && nums.every((n) => n !== undefined)) {
            entry.bbox = nums as number[];
          } else {
            warnings.push(
              `${entryLabel} /BBox 不是四个有限数，该字段缺省不猜`);
          }
        }
        if (prop.entries.has("Attached")) {
          const attached = derefPdfValue(objects,
            prop.entries.get("Attached"), new Set());
          const names = attached?.kind === "name"
            ? [attached.value]
            : attached?.kind === "array"
              ? attached.items.map((item) => {
                const d = derefPdfValue(objects, item, new Set());
                return d?.kind === "name" && d.value
                  ? d.value : undefined;
              }) : [];
          if (names.length > 0
            && names.every((n) => n !== undefined)) {
            if (names.length > 100) {
              warnings.push(
                `${entryLabel} /Attached 超过 100 个，只列前 100 个（共 ${names.length} 个）`);
            }
            entry.attached = (names as string[]).slice(0, 100);
          } else {
            warnings.push(
              `${entryLabel} /Attached 不是名字或名字数组，该字段缺省不猜`);
          }
        }
        if (prop.entries.has("MCID")) {
          const mcid = derefPdfValue(objects,
            prop.entries.get("MCID"), new Set());
          if (mcid?.kind === "number"
            && Number.isInteger(mcid.value) && mcid.value >= 0) {
            entry.mcid = mcid.value;
          } else {
            warnings.push(
              `${entryLabel} /MCID 不是非负整数，该字段缺省不猜`);
          }
        }
        const customKeys = [...prop.entries.keys()]
          .filter((key) => !knownKeys.has(key));
        if (customKeys.length) {
          if (customKeys.length > 100) {
            warnings.push(
              `${entryLabel} 未识别键超过 100 个，只列前 100 个（共 ${customKeys.length} 个）`);
          }
          entry.customKeys = customKeys.slice(0, 100);
        }
        return entry;
      });
    return out;
    }
  return out;
}

function parsePagePropertiesTail(
  objects: Map<number, PdfObject>,
  found: {
    page: number;
    source: "own" | "inherited";
    sourceObjectNum: number;
    value: PdfValue;
  }[],
  pagesByObject: Map<number, number[]>,
  streamNums: Set<number>,
  warnings: string[],
): PdfPageProperties[] {
  return found.map((hit) => ({
    page: hit.page,
    source: hit.source,
    sourceObjectNum: hit.sourceObjectNum,
    ...parsePropertiesDict(objects, hit.value,
      `第 ${hit.page} 页 /Properties`, streamNums, warnings,
      pagesByObject),
  }));
}

const PDF_CONTAINER_PROPERTIES_MAX = 1000;
const PDF_CONTAINER_PROPERTIES_MAX_DEPTH = 32;

/**
 * 第 294 批：Form/图案/批注外观/AcroForm 默认资源
 * /Resources /Properties 属性表清单（只列不应用）。
 * 第 293 批只读页级 /Properties，容器 Resources 里的
 * 非图层属性表（Span 的 /Alt//ActualText//E//Lang、
 * Artifact 的 /Type//Subtype//BBox//Attached、/OC
 * 引用与厂商自加键）整批不可见，嵌套流字节含 Tj 字样
 * 还会冒充页面文本（图层成员关系第 243 批已列）。
 * 现沿第 262 批 Form 清单同一遍历：各页 Resources
 * （祖先继承、近者胜）→Form XObject 与平铺图案
 * Resources 嵌套递归（同上下文同一对象只列一次防
 * 成环）、挂页/未挂页批注 /AP 外观流本身与外观
 * Resources 里的 Form/图案、AcroForm /DR 本身与其
 * Form/图案、未被引用的孤儿 Form 附末尾页属不明；
 * 仅列带 /Properties 的容器，条目口径同第 293 批
 * （parsePropertiesDict 共用），上限 1000 个容器明示
 * 截断，形状不合/引用缺失明示不猜，嵌套流排除正文。
 */
function extractContainerProperties(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
  streamNums: Set<number>,
  warnings: string[],
): PdfContainerProperties[] {
  const entries: PdfContainerProperties[] = [];
  let truncated = false;
  const listedContainerNums = new Set<number>();
  interface Meta {
    page?: number;
    annotation?: boolean;
    acroForm?: boolean;
  }
  const deref = (value: PdfValue | undefined): PdfValue | undefined =>
    derefPdfValue(objects, value, new Set());
  const nameOf = (value: PdfValue | undefined): string | undefined => {
    const v = deref(value);
    return v?.kind === "name" ? v.value : undefined;
  };
  const labelOf = (
    meta: Meta,
    container: PdfContainerProperties["container"],
    name?: string,
    appearance?: string,
    appearanceState?: string,
  ): string => {
    if (container === "acroForm") return "AcroForm 默认资源";
    if (container === "annotation-appearance") {
      const kind = `${appearance ?? ""}`
        + `${appearanceState ? `/${appearanceState}` : ""}`;
      return meta.page !== undefined
        ? `第 ${meta.page} 页批注外观 ${kind}`
        : `批注外观（页属不明） ${kind}`;
    }
    const kind = container === "pattern"
      ? `图案${name ? ` /${name}` : ""}`
      : `Form XObject${name ? ` /${name}` : ""}`;
    if (meta.page !== undefined) {
      return `第 ${meta.page} 页${meta.annotation ? "批注外观 " : ""}${kind}`;
    }
    if (meta.acroForm) return `AcroForm 默认资源 ${kind}`;
    if (meta.annotation) return `批注外观（页属不明） ${kind}`;
    return `页属不明 ${kind}`;
  };
  const record = (
    raw: PdfValue,
    resourcesValue: PdfValue | undefined,
    meta: Meta,
    container: PdfContainerProperties["container"],
    name?: string,
    appearance?: string,
    appearanceState?: string,
  ): void => {
    const label = labelOf(meta, container, name, appearance,
      appearanceState);
    const resources = deref(resourcesValue);
    if (resources?.kind !== "dict") {
      if (resourcesValue !== undefined) {
        warnings.push(
          `${label} /Resources 不是字典，属性表未列不猜`);
      }
      return;
    }
    if (!resources.entries.has("Properties")) return;
    if (entries.length >= PDF_CONTAINER_PROPERTIES_MAX) {
      if (!truncated) {
        truncated = true;
        warnings.push(
          `容器 /Properties 超过 ${PDF_CONTAINER_PROPERTIES_MAX} 处，清单已截断`);
      }
      return;
    }
    const entry: PdfContainerProperties = {
      container, total: 0, properties: [],
    };
    if (meta.page !== undefined) entry.page = meta.page;
    if (name !== undefined) entry.name = name;
    if (raw.kind === "ref") entry.objectNum = raw.num;
    else if (raw.kind === "dict") entry.inline = true;
    if (meta.annotation) entry.annotation = true;
    if (meta.acroForm) entry.acroForm = true;
    if (appearance !== undefined) entry.appearance = appearance;
    if (appearanceState !== undefined) {
      entry.appearanceState = appearanceState;
    }
    Object.assign(entry, parsePropertiesDict(objects,
      resources.entries.get("Properties") as PdfValue,
      `${label} /Properties`, streamNums, warnings));
    entries.push(entry);
  };
  const walkResources = (
    resourcesValue: PdfValue | undefined,
    meta: Meta,
    depth: number,
    visited: Set<number>,
  ): void => {
    const res = deref(resourcesValue);
    if (res?.kind !== "dict") return;
    interface Nested {
      raw: PdfValue;
      dict: Extract<PdfValue, { kind: "dict" }>;
      container: "form" | "pattern";
      name: string;
    }
    const nested: Nested[] = [];
    const xobjects = deref(res.entries.get("XObject"));
    if (xobjects?.kind === "dict") {
      for (const [name, value] of xobjects.entries) {
        const dict = deref(value);
        if (dict?.kind !== "dict") continue;
        if (nameOf(dict.entries.get("Subtype")) !== "Form") continue;
        nested.push({ raw: value, dict, container: "form", name });
      }
    }
    const patterns = deref(res.entries.get("Pattern"));
    if (patterns?.kind === "dict") {
      for (const [name, value] of patterns.entries) {
        const dict = deref(value);
        if (dict?.kind === "dict" && dict.entries.has("Resources")) {
          nested.push({ raw: value, dict, container: "pattern", name });
        }
      }
    }
    for (const { raw, dict, container, name } of nested) {
      const objectNum = raw.kind === "ref" ? raw.num : undefined;
      if (objectNum !== undefined) {
        listedContainerNums.add(objectNum);
        if (visited.has(objectNum)) continue;
        visited.add(objectNum);
      }
      record(raw, dict.entries.get("Resources"), meta, container,
        name);
      if (!dict.entries.has("Resources")) continue;
      if (depth >= PDF_CONTAINER_PROPERTIES_MAX_DEPTH) {
        warnings.push(
          `${labelOf(meta, container, name)} 嵌套超过 `
          + `${PDF_CONTAINER_PROPERTIES_MAX_DEPTH} 层，更深属性表未读`);
        continue;
      }
      walkResources(dict.entries.get("Resources"), meta, depth + 1,
        visited);
    }
  };
  const mountedAnnotNums = new Set<number>();
  const mountedAnnotsArrayNums = new Set<number>();
  interface AnnotCtx {
    page?: number;
    seen: Set<number>;
    appearanceSeen: Set<string>;
  }
  const walkAppearance = (
    value: PdfValue, kind: string, state: string | undefined,
    depth: number, ctx: AnnotCtx,
  ): void => {
    if (depth > 32) return;
    const dict = deref(value);
    if (dict?.kind !== "dict") return;
    const objectNum = value.kind === "ref" ? value.num : undefined;
    const hasStream = objectNum !== undefined
      && objects.get(objectNum)?.stream != null;
    const looksLikeStream = hasStream
      || nameOf(dict.entries.get("Subtype")) === "Form"
      || dict.entries.has("BBox")
      || dict.entries.has("Resources");
    if (!looksLikeStream) {
      for (const [stateName, sub] of dict.entries) {
        walkAppearance(sub, kind, stateName, depth + 1, ctx);
      }
      return;
    }
    const key = `${objectNum ?? ""}|${kind}|${state ?? ""}`;
    if (ctx.appearanceSeen.has(key)) return;
    ctx.appearanceSeen.add(key);
    if (objectNum !== undefined) listedContainerNums.add(objectNum);
    const meta: Meta = {
      ...(ctx.page !== undefined ? { page: ctx.page } : {}),
      annotation: true,
    };
    record(value, dict.entries.get("Resources"), meta,
      "annotation-appearance", undefined, kind, state);
    if (dict.entries.has("Resources")) {
      walkResources(dict.entries.get("Resources"), meta, 0, ctx.seen);
    }
  };
  const scanAnnotationDict = (
    dict: Extract<PdfValue, { kind: "dict" }>, ctx: AnnotCtx,
  ): void => {
    const ap = deref(dict.entries.get("AP"));
    if (ap?.kind !== "dict") return;
    for (const kind of ["N", "R", "D"]) {
      const value = ap.entries.get(kind);
      if (value !== undefined) {
        walkAppearance(value, kind, undefined, 0, ctx);
      }
    }
  };
  for (const [idx, pageNum] of pageNums.entries()) {
    const ownObj = objects.get(pageNum);
    const own = ownObj ? parsePdfValue(ownObj.dict) : undefined;
    const ancestors = [...(pageAncestors[idx] ?? [])].reverse()
      .map((num) => {
        const obj = objects.get(num);
        return obj ? parsePdfValue(obj.dict) : undefined;
      });
    for (const dict of [own, ...ancestors]) {
      if (dict?.kind === "dict" && dict.entries.has("Resources")) {
        walkResources(dict.entries.get("Resources"),
          { page: idx + 1 }, 0, new Set());
        break;
      }
    }
    if (own?.kind === "dict") {
      const annotsRaw = own.entries.get("Annots");
      if (annotsRaw?.kind === "ref") {
        mountedAnnotsArrayNums.add(annotsRaw.num);
      }
      const annots = deref(annotsRaw);
      if (annots?.kind === "array") {
        const ctx: AnnotCtx = {
          page: idx + 1, seen: new Set(), appearanceSeen: new Set(),
        };
        let scanned = 0;
        let scanTruncated = false;
        for (const item of annots.items) {
          if (item.kind === "ref") mountedAnnotNums.add(item.num);
          if (scanned >= PDF_CONTAINER_PROPERTIES_MAX) {
            if (!scanTruncated) {
              scanTruncated = true;
              warnings.push(
                `第 ${idx + 1} 页批注超过 ${PDF_CONTAINER_PROPERTIES_MAX} 条，`
                + "其余批注外观属性表未读");
            }
            break;
          }
          scanned++;
          const dict = deref(item);
          if (dict?.kind !== "dict") continue;
          scanAnnotationDict(dict, ctx);
        }
      }
    }
  }
  {
    const orphan = orphanAnnotationDicts(
      objects, pageNums, mountedAnnotNums, mountedAnnotsArrayNums,
      PDF_CONTAINER_PROPERTIES_MAX);
    if (orphan.truncated) {
      warnings.push(
        `未挂页批注超过 ${PDF_CONTAINER_PROPERTIES_MAX} 条，`
        + "其余批注外观属性表未读");
    }
    const ctx: AnnotCtx = { seen: new Set(), appearanceSeen: new Set() };
    for (const dict of orphan.dicts) scanAnnotationDict(dict, ctx);
  }
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const catalog = parsePdfValue(obj.dict);
    if (catalog?.kind !== "dict") continue;
    const acroForm = deref(catalog.entries.get("AcroForm"));
    if (acroForm?.kind === "dict" && acroForm.entries.has("DR")) {
      const dr = acroForm.entries.get("DR") as PdfValue;
      record(dr, dr, { acroForm: true }, "acroForm");
      walkResources(dr, { acroForm: true }, 0, new Set());
    }
    break;
  }
  const beforeOrphans = entries.length;
  for (const obj of [...objects.values()].sort((a, b) => a.pos - b.pos)) {
    if (listedContainerNums.has(obj.num)) continue;
    const parsed = parsePdfValue(obj.dict);
    if (parsed?.kind !== "dict") continue;
    if (nameOf(parsed.entries.get("Subtype")) !== "Form") continue;
    listedContainerNums.add(obj.num);
    const raw: PdfValue = { kind: "ref", num: obj.num };
    record(raw, parsed.entries.get("Resources"), {}, "form");
    if (parsed.entries.has("Resources")) {
      walkResources(parsed.entries.get("Resources"), {}, 0,
        new Set([obj.num]));
    }
  }
  const orphanEntries = entries.length - beforeOrphans;
  if (orphanEntries > 0) {
    warnings.push(pageNums.length === 0
      ? `无可用页树，${orphanEntries} 处未被引用 Form 的 /Properties 页属不明已列在清单中`
      : `${orphanEntries} 处未被页面/批注外观资源引用的 Form /Properties 已列在清单末尾页属不明`);
  }
  return entries;
}

/**
 * 第 284 批：每页 /Annots 数组清单（只列不应用不渲染）。
 * 此前批注逐条列（annotations），但每页数组本身整批不
 * 可见：数组是间接对象还是内嵌、哪几页共享同一数组、
 * 条目是引用还是内嵌字典、同一对象在本页重复出现或
 * 跨页共享、哪条引用缺失。现按页序逐页列：数组对象号
 * 与跨页共享、条目总数（上限 100 条截断明示、总数保
 * 留）、逐条对象号/Subtype/内嵌标记/同页重复/跨页共
 * 享；无 /Annots 或空数组 total 为 0；数组不是数组或
 * 引用缺失、条目不是字典/引用缺失明示不猜（与批注
 * 细节清单同口径警告，不重复改其口径）。
 */
function parsePageAnnots(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  warnings: string[],
): PdfPageAnnots[] {
  interface RawPage {
    arrayObjectNum?: number;
    items: PdfValue[];
  }
  const raw: RawPage[] = pageNums.map((pageNum, idx) => {
    const pageObj = objects.get(pageNum);
    const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    if (pageDict?.kind !== "dict"
      || !pageDict.entries.has("Annots")) return { items: [] };
    const annots = pageDict.entries.get("Annots") as PdfValue;
    const arrayObjectNum = annots.kind === "ref"
      ? annots.num : undefined;
    const derefed = derefPdfValue(objects, annots, new Set());
    if (derefed?.kind !== "array") {
      warnings.push(
        `第 ${idx + 1} 页 /Annots 不是数组或引用缺失，批注数组未列不猜`);
      return arrayObjectNum !== undefined
        ? { arrayObjectNum, items: [] } : { items: [] };
    }
    return arrayObjectNum !== undefined
      ? { arrayObjectNum, items: derefed.items }
      : { items: derefed.items };
  });
  const pagesByArray = new Map<number, number[]>();
  const pagesByAnnot = new Map<number, number[]>();
  raw.forEach((entry, idx) => {
    if (entry.arrayObjectNum !== undefined) {
      const pages = pagesByArray.get(entry.arrayObjectNum) ?? [];
      pages.push(idx + 1);
      pagesByArray.set(entry.arrayObjectNum, pages);
    }
    for (const item of entry.items) {
      if (item.kind !== "ref") continue;
      const pages = pagesByAnnot.get(item.num) ?? [];
      if (!pages.includes(idx + 1)) pages.push(idx + 1);
      pagesByAnnot.set(item.num, pages);
    }
  });
  return raw.map((entry, idx) => {
    const page = idx + 1;
    if (entry.items.length > 100) {
      warnings.push(
        `第 ${page} 页 /Annots 超过 100 条，只列前 100 条（共 ${entry.items.length} 条）`);
    }
    const seen = new Set<number>();
    const annotations: PdfPageAnnotationRef[] = entry.items
      .slice(0, 100).map((item) => {
        if (item.kind === "dict") {
          const ref: PdfPageAnnotationRef = { inline: true };
          const subtype = derefPdfValue(objects,
            item.entries.get("Subtype"), new Set());
          if (subtype?.kind === "name" && subtype.value) {
            ref.subtype = subtype.value;
          }
          return ref;
        }
        if (item.kind !== "ref") {
          warnings.push(
            `第 ${page} 页 /Annots 条目不是批注引用或内嵌字典，已列空条目不猜`);
          return {};
        }
        const ref: PdfPageAnnotationRef = { objectNum: item.num };
        if (seen.has(item.num)) ref.duplicate = true;
        seen.add(item.num);
        const shared = pagesByAnnot.get(item.num);
        if (shared && shared.length > 1) {
          ref.sharedPages = [...shared];
        }
        if (!objects.has(item.num)) {
          warnings.push(
            `第 ${page} 页 /Annots 对象 ${item.num} 不存在，只列对象号不猜`);
          return ref;
        }
        const dict = derefPdfValue(objects, item, new Set());
        if (dict?.kind !== "dict") {
          warnings.push(
            `第 ${page} 页 /Annots 对象 ${item.num} 不是字典，Subtype 未列不猜`);
          return ref;
        }
        const subtype = derefPdfValue(objects,
          dict.entries.get("Subtype"), new Set());
        if (subtype?.kind === "name" && subtype.value) {
          ref.subtype = subtype.value;
        }
        return ref;
      });
    const out: PdfPageAnnots = {
      page, total: entry.items.length, annotations,
    };
    if (entry.arrayObjectNum !== undefined) {
      out.arrayObjectNum = entry.arrayObjectNum;
      const shared = pagesByArray.get(entry.arrayObjectNum);
      if (shared && shared.length > 1) {
        out.sharedArrayPages = [...shared];
      }
    }
    return out;
  });
}

/**
 * 第 285 批：每页 /Thumb 缩略图清单（只列不解码不导出）。
 * 此前缩略图只在图片清单打 thumbnail 标记，哪几页带
 * 缩略图、几页共享同一对象、哪页引用缺失或形状不合
 * 整批不可见。现仅列带 /Thumb 的页：对象号/内嵌标记/
 * 跨页共享/Subtype（非 Image 原样列并警告）/尺寸/位深/
 * 色彩空间/过滤器/编码字节/ImageMask；引用缺失/不是
 * 字典/无流数据/字段形状不合明示不猜（图片清单的
 * thumbnail 条目口径不变）。
 */
function parsePageThumbs(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  warnings: string[],
): PdfPageThumb[] {
  const raw: { page: number; value: PdfValue }[] = [];
  pageNums.forEach((pageNum, idx) => {
    const pageObj = objects.get(pageNum);
    const pageDict = pageObj ? parsePdfValue(pageObj.dict) : undefined;
    if (pageDict?.kind === "dict" && pageDict.entries.has("Thumb")) {
      raw.push({
        page: idx + 1,
        value: pageDict.entries.get("Thumb") as PdfValue,
      });
    }
  });
  const pagesByObject = new Map<number, number[]>();
  for (const { page, value } of raw) {
    if (value.kind !== "ref") continue;
    const pages = pagesByObject.get(value.num) ?? [];
    pages.push(page);
    pagesByObject.set(value.num, pages);
  }
  const posInt = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    key: string, page: number,
  ): number | undefined => {
    if (!dict.entries.has(key)) return undefined;
    const v = derefPdfValue(objects, dict.entries.get(key), new Set());
    if (v?.kind === "number" && Number.isInteger(v.value)
      && v.value > 0) return v.value;
    warnings.push(
      `第 ${page} 页 /Thumb /${key} 不是正整数，该字段未列不猜`);
    return undefined;
  };
  return raw.map(({ page, value }) => {
    const out: PdfPageThumb = { page };
    if (value.kind === "ref") {
      out.objectNum = value.num;
      const shared = pagesByObject.get(value.num);
      if (shared && shared.length > 1) out.sharedPages = [...shared];
      if (!objects.has(value.num)) {
        warnings.push(
          `第 ${page} 页 /Thumb 对象 ${value.num} 不存在，只列对象号不猜`);
        return out;
      }
      if (objects.get(value.num)?.stream === null) {
        warnings.push(
          `第 ${page} 页 /Thumb 对象 ${value.num} 无流数据，只列字典字段不猜`);
      }
    } else if (value.kind === "dict") {
      out.inline = true;
    } else {
      warnings.push(
        `第 ${page} 页 /Thumb 不是引用或内嵌字典，缩略图未列不猜`);
      return out;
    }
    const dict = derefPdfValue(objects, value, new Set());
    if (dict?.kind !== "dict") {
      warnings.push(
        `第 ${page} 页 /Thumb 不是字典，缩略图字段未列不猜`);
      return out;
    }
    const subtype = derefPdfValue(objects,
      dict.entries.get("Subtype"), new Set());
    if (subtype?.kind === "name" && subtype.value) {
      out.subtype = subtype.value;
      if (subtype.value !== "Image") {
        warnings.push(
          `第 ${page} 页 /Thumb /Subtype 是 ${subtype.value} 不是 Image，原样列不改写`);
      }
    } else if (dict.entries.has("Subtype")) {
      warnings.push(
        `第 ${page} 页 /Thumb /Subtype 不是名字，未列不猜`);
    }
    const width = posInt(dict, "Width", page);
    if (width !== undefined) out.width = width;
    const height = posInt(dict, "Height", page);
    if (height !== undefined) out.height = height;
    const bpc = posInt(dict, "BitsPerComponent", page);
    if (bpc !== undefined) out.bitsPerComponent = bpc;
    if (dict.entries.has("ColorSpace")) {
      const cs = derefPdfValue(objects,
        dict.entries.get("ColorSpace"), new Set());
      const first = cs?.kind === "array" && cs.items.length
        ? derefPdfValue(objects, cs.items[0], new Set()) : cs;
      if (first?.kind === "name" && first.value) {
        out.colorSpace = first.value;
      } else {
        warnings.push(
          `第 ${page} 页 /Thumb /ColorSpace 认不出名字，色彩空间未列不猜`);
      }
    }
    if (dict.entries.has("Filter")) {
      const f = derefPdfValue(objects,
        dict.entries.get("Filter"), new Set());
      const items = f?.kind === "array" ? f.items
        : f !== undefined ? [f] : [];
      const names = items.map((item) => {
        const d = derefPdfValue(objects, item, new Set());
        return d?.kind === "name" ? d.value : undefined;
      });
      if (names.length && names.every((n) => n !== undefined)) {
        out.filters = names as string[];
      } else {
        warnings.push(
          `第 ${page} 页 /Thumb /Filter 不是名字或名字数组，过滤器未列不猜`);
      }
    }
    if (dict.entries.has("Length")) {
      const len = derefPdfValue(objects,
        dict.entries.get("Length"), new Set());
      if (len?.kind === "number" && Number.isInteger(len.value)
        && len.value >= 0) {
        out.encodedBytes = len.value;
      } else {
        warnings.push(
          `第 ${page} 页 /Thumb /Length 不是非负整数，编码字节未列不猜`);
      }
    }
    if (dict.entries.has("ImageMask")) {
      const mask = derefPdfValue(objects,
        dict.entries.get("ImageMask"), new Set());
      if (mask?.kind === "word"
        && (mask.value === "true" || mask.value === "false")) {
        out.imageMask = mask.value === "true";
      } else {
        warnings.push(
          `第 ${page} 页 /Thumb /ImageMask 不是布尔，未列不猜`);
      }
    }
    return out;
  });
}

/**
 * 第 246 批：Catalog 文档设置（只读列明，不应用不跟随）。
 * 此前 /Version//PageMode//PageLayout//ViewerPreferences/
 * /URI /Base//NeedsRendering 整批不可见，文档打开方式与
 * 打印偏好无从核对；/OutputIntents 输出意图（PDF/X、PDF/A
 * 色彩条件与 ICC profile）不可见，印刷核对无据；/Threads
 * 文章线索（bead 链阅读顺序）不可见。现逐项列：名字原样
 * 列、未知枚举值明示警告不改写；ViewerPreferences 已知键
 * 按类型校验（形状不合缺省明示）、未知键进 custom；
 * OutputIntents 的 DestOutputProfile 只报对象号/字节数/
 * 分量不导出，profile 流从正文抽取排除；Threads 沿 /F→/N
 * bead 链走（回首 bead 止、成环/上限明示），页按页树
 * 换算，未挂 Catalog 的 /Type/Thread 附末尾标 unattached。
 * 第 249 批扩 /Perms 权限签名（DocMDP/UR/UR3 变换方法与
 * 允许操作，只列不验证不应用、/Contents 不导出）、/Legal
 * 法律声明计数与声明文本（只列不核实）、/Requirements
 * 阅读器要求（类型/版本/处理器，/A 只标有无不执行）。
 * 第 250 批扩 /PieceInfo 应用私有数据（应用名/最后修改/
 * /Private 有无与流字节，私有内容不导出、私有流排除
 * 正文）与 /SpiderInfo 网页捕获（版本与 /C 命令的 URL/
 * 层级/标志，POST 数据与请求头只报字数不导出）。
 * 第 251 批扩页级 /PieceInfo（按页序同口径，无 Catalog
 * 时页树可用也照读）与网页捕获内容集 /Names /IDS、
 * /URLS 名字树（键与值按形态分类列，不猜生成器语义）。
 * 第 252 批扩 /Names 其余名字树（/AP 命名外观流只列
 * 不渲染、/Templates 命名页模板只列不实例化、
 * /Renditions 命名呈现只列不播放，外观/媒体流排除
 * 正文）与页级 /VP 视口、/PresSteps 演示步骤
 * （只列不应用不播放，动作只列类型不执行）。
 * 第 253 批扩 /Names /AlternatePresentations 命名备选
 * 呈现（只列不播放，嵌套流排除正文）与页级 /Tabs、
 * /Dur、/Trans 显示设置（只列不应用不播放）。
 * 第 254 批扩页级其余页键（/Group 透明度组、
 * /SeparationInfo 分色、/TemplateInstantiated、/ID、
 * /PZ、/LastModified、/Metadata 页元数据只报字节、
 * /B、/AF、/OutputIntents 只计数；只列不应用）。
 */
function extractCatalogSettings(
  objects: Map<number, PdfObject>,
  pageNums: number[],
  pageAncestors: number[][],
): {
  catalogVersion?: string;
  pageMode?: string;
  pageLayout?: string;
  viewerPreferences?: PdfViewerPreferences;
  uriBase?: string;
  uriRoot?: PdfUriRoot;
  developerExtensions?: PdfDeveloperExtension[];
  extensionsRoot?: PdfExtensionsRoot;
  documentPartRoot?: PdfDocumentPartRoot;
  needsRendering?: boolean;
  outputIntents: PdfOutputIntent[];
  outputIntentsRoot?: PdfOutputIntentsRoot;
  threads: PdfArticleThread[];
  threadsRoot?: PdfThreadsRoot;
  collection?: PdfCollection;
  documentSecurityStore?: PdfDocumentSecurityStore;
  permissionsRoot?: PdfPermissionsRoot;
  permissions: PdfDocumentPermission[];
  legalAttestations?: PdfLegalAttestations;
  requirementsRoot?: PdfRequirementsRoot;
  requirements: PdfReaderRequirement[];
  pieceInfo: PdfPieceInfoEntry[];
  pieceInfoRoots: PdfPieceInfoRoot[];
  spiderInfo?: PdfSpiderInfo;
  pagePieceInfo: PdfPieceInfoEntry[];
  webCaptureIds: PdfWebCaptureNameEntry[];
  webCaptureUrls: PdfWebCaptureNameEntry[];
  namedAppearances: PdfNamedAppearance[];
  namedTemplates: PdfNamedTemplate[];
  namedPages: PdfNamedPage[];
  nameTreeCustomKeys?: string[];
  namesRoot?: PdfNamesRoot;
  legacyDestsRoot?: PdfLegacyDestsRoot;
  catalogRoot?: PdfCatalogRoot;
  associatedFilesRoot?: PdfAssociatedFilesRoot;
  openActionRoot?: PdfOpenActionRoot;
  catalogAdditionalActionsRoot?: PdfCatalogAdditionalActionsRoot;
  catalogCustomKeys?: PdfCatalogCustomKey[];
  namedRenditions: PdfNamedRendition[];
  pageViewports: PdfPageViewport[];
  presentationSteps: PdfPresentationStep[];
  alternatePresentations: PdfAlternatePresentation[];
  pageDisplays: PdfPageDisplay[];
  pageExtras: PdfPageExtra[];
  pageTreeNodes: PdfPageTreeNode[];
  pageContents: PdfPageContents[];
  pageResources: PdfPageResources[];
  pageAnnots: PdfPageAnnots[];
  pageThumbs: PdfPageThumb[];
  pageProperties: PdfPageProperties[];
  containerProperties: PdfContainerProperties[];
  namedStreamNums: Set<number>;
  profileStreamNums: Set<number>;
  dssStreamNums: Set<number>;
  pieceInfoStreamNums: Set<number>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const outputIntents: PdfOutputIntent[] = [];
  const threads: PdfArticleThread[] = [];
  const profileStreamNums = new Set<number>();
  const dssStreamNums = new Set<number>();
  let catalog: PdfValue | undefined;
  let catalogObjectNum: number | undefined;
  const catalogObjectNums: number[] = [];
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      catalogObjectNums.push(obj.num);
      if (catalog === undefined) {
        catalog = parsePdfValue(obj.dict);
        catalogObjectNum = obj.num;
      }
    }
  }
  const permissions: PdfDocumentPermission[] = [];
  let permissionsRoot: PdfPermissionsRoot | undefined;
  const requirements: PdfReaderRequirement[] = [];
  let requirementsRoot: PdfRequirementsRoot | undefined;
  const pieceInfo: PdfPieceInfoEntry[] = [];
  const pagePieceInfoRoots: PdfPieceInfoRoot[] = [];
  let catalogPieceInfoRoot: PdfPieceInfoRoot | undefined;
  const pagePieceInfo: PdfPieceInfoEntry[] = [];
  const webCaptureIds: PdfWebCaptureNameEntry[] = [];
  const webCaptureUrls: PdfWebCaptureNameEntry[] = [];
  const namedAppearances: PdfNamedAppearance[] = [];
  const namedTemplates: PdfNamedTemplate[] = [];
  const namedPages: PdfNamedPage[] = [];
  let nameTreeCustomKeys: string[] | undefined;
  let namesRoot: PdfNamesRoot | undefined;
  let legacyDestsRoot: PdfLegacyDestsRoot | undefined;
  const namedRenditions: PdfNamedRendition[] = [];
  const pageViewports: PdfPageViewport[] = [];
  const presentationSteps: PdfPresentationStep[] = [];
  const alternatePresentations: PdfAlternatePresentation[] = [];
  const pageDisplays: PdfPageDisplay[] = [];
  const pageExtras: PdfPageExtra[] = [];
  const namedStreamNums = new Set<number>();
  const pieceInfoStreamNums = new Set<number>();
  // 第 251 批：页级 /PieceInfo 按页序读（不依赖 Catalog，
  // 页树回退可用时也照读；私有流同样排除正文）。
  // 第 252 批：页级 /VP、/PresSteps 同口径按页序读。
  for (const [idx, pageNum] of pageNums.entries()) {
    const pageObj = objects.get(pageNum);
    if (!pageObj) continue;
    const pageDict = parsePdfValue(pageObj.dict);
    if (pageDict?.kind !== "dict") continue;
    if (pageDict.entries.has("PieceInfo")) {
      const root = parsePieceInfo(objects,
        pageDict.entries.get("PieceInfo"),
        `第 ${idx + 1} 页 /PieceInfo`, pagePieceInfo,
        PDF_PAGE_PIECE_INFO_MAX_ENTRIES, idx + 1,
        warnings, pieceInfoStreamNums);
      if (root) pagePieceInfoRoots.push(root);
    }
    parsePageViewportsAndSteps(objects, pageDict, idx + 1,
      pageViewports, presentationSteps, warnings);
    parsePageDisplay(objects, pageDict, idx + 1, pageDisplays, warnings);
    parsePageExtras(objects, pageDict, idx + 1, pageNums,
      pageExtras, namedStreamNums, warnings);
  }
  // 第 281 批：页树中间节点（不依赖 Catalog 设置段，
  // 页树回退可用时也照读；未识别键嵌套流排除正文）。
  const pageTreeNodes = parsePageTreeNodes(objects, catalog,
    pageNums, namedStreamNums, warnings);
  // 第 282 批：每页 /Contents 内容流清单（不依赖
  // Catalog，页树可用时也照读；只列不解码）。
  const pageContents = parsePageContents(objects, pageNums, warnings);
  // 第 283 批：每页 /Resources 资源字典清单（不依赖
  // Catalog，祖先继承近者胜；未识别键嵌套流排除正文）。
  const pageResources = parsePageResources(objects, pageNums,
    pageAncestors, namedStreamNums, warnings);
  // 第 284 批：每页 /Annots 数组清单（不依赖 Catalog，
  // 页树可用时也照读；只列不应用不渲染）。
  const pageAnnots = parsePageAnnots(objects, pageNums, warnings);
  // 第 285 批：每页 /Thumb 缩略图清单（不依赖 Catalog，
  // 页树可用时也照读；只列不解码不导出）。
  const pageThumbs = parsePageThumbs(objects, pageNums, warnings);
  // 第 293 批：每页 /Properties 属性表清单（不依赖
  // Catalog，资源字典祖先继承近者胜；嵌套流排除正文）。
  const pageProperties = parsePageProperties(objects, pageNums,
    pageAncestors, namedStreamNums, warnings);
  // 第 294 批：Form/图案/批注外观/AcroForm 默认资源
  // /Properties 属性表清单（不依赖 Catalog 设置段；
  // 嵌套流排除正文，图层成员关系见 layerMemberships）。
  const containerProperties = extractContainerProperties(
    objects, pageNums, pageAncestors, namedStreamNums, warnings);
  const empty = {
    outputIntents, threads, permissions, requirements, pieceInfo,
    pieceInfoRoots: pagePieceInfoRoots,
    pagePieceInfo, webCaptureIds, webCaptureUrls,
    namedAppearances, namedTemplates, namedPages, namedRenditions,
    pageViewports, presentationSteps, alternatePresentations,
    pageDisplays, pageExtras, pageTreeNodes, pageContents,
    pageResources, pageAnnots, pageThumbs, pageProperties,
    containerProperties, namedStreamNums,
    profileStreamNums, dssStreamNums, pieceInfoStreamNums, warnings,
  };
  if (catalog?.kind !== "dict") return empty;
  // 第 278 批：Catalog 未识别键（厂商自加键只列键名/
  // 值形态/对象号/字典·数组计数，值绝不导出，上限 100）。
  let catalogCustomKeys: PdfCatalogCustomKey[] | undefined;
  let catalogRoot: PdfCatalogRoot | undefined;
  let associatedFilesRoot: PdfAssociatedFilesRoot | undefined;
  let openActionRoot: PdfOpenActionRoot | undefined;
  let catalogAdditionalActionsRoot:
    PdfCatalogAdditionalActionsRoot | undefined;
  {
    const knownCatalogKeys = new Set(["Type", "Version",
      "Extensions", "Pages", "PageLabels", "Names", "Dests",
      "ViewerPreferences", "PageLayout", "PageMode", "Outlines",
      "Threads", "OpenAction", "AA", "URI", "AcroForm",
      "Metadata", "StructTreeRoot", "MarkInfo", "Lang",
      "SpiderInfo", "OutputIntents", "PieceInfo", "OCProperties",
      "Perms", "Legal", "Requirements", "Collection",
      "NeedsRendering", "AF", "DPartRoot", "DSS"]);
    // 第 315 批：Catalog 根本身与 /AF、/OpenAction、/AA
    // 根（只列不应用不打开不执行；此前根对象号/键数对照、
    // 多个 Catalog 对象、AF 数组与打开动作/附加动作根
    // 整批不可见，未知触发键嵌套流还会冒充页面文本）。
    const presentKeys = [...catalog.entries.keys()]
      .filter((k) => knownCatalogKeys.has(k));
    catalogRoot = {
      objectNum: catalogObjectNum ?? 0,
      keyCount: catalog.entries.size,
      knownKeyCount: presentKeys.length,
      customKeyCount: catalog.entries.size - presentKeys.length,
      presentKeys,
      catalogCount: catalogObjectNums.length,
    };
    const catalogType = derefPdfValue(objects,
      catalog.entries.get("Type"), new Set());
    if (catalogType?.kind === "name") catalogRoot.type = catalogType.value;
    if (catalogObjectNums.length > 1) {
      const others = catalogObjectNums.slice(1);
      catalogRoot.otherObjectNums = others.slice(0, 100);
      warnings.push(
        `发现 ${catalogObjectNums.length} 个 /Type/Catalog 对象，`
        + `只读首个 #${catalogObjectNum}，其余 ${others.length} 个未读不猜`
        + (others.length > 100 ? "（对象号只列前 100 个）" : ""));
    }
    const afRaw = catalog.entries.get("AF");
    if (afRaw !== undefined) {
      collectPrivateStreams(objects, afRaw, 0, new Set(),
        namedStreamNums);
      const af = derefPdfValue(objects, afRaw, new Set());
      if (af?.kind === "array") {
        associatedFilesRoot = { entryCount: af.items.length };
        if (afRaw.kind === "ref") {
          associatedFilesRoot.objectNum = afRaw.num;
        } else associatedFilesRoot.inline = true;
      } else if (afRaw.kind === "ref" && !objects.has(afRaw.num)) {
        warnings.push(
          `Catalog /AF 对象 ${afRaw.num} 不存在，关联文件未读`);
      }
      // 坏形状警告由附件段统一报（/AF 不是数组），不重复。
    }
    const openRaw = catalog.entries.get("OpenAction");
    if (openRaw !== undefined) {
      collectPrivateStreams(objects, openRaw, 0, new Set(),
        namedStreamNums);
      const open = derefPdfValue(objects, openRaw, new Set());
      if (open?.kind === "dict" || open?.kind === "array") {
        openActionRoot = {
          valueKind: open.kind,
          count: open.kind === "dict"
            ? open.entries.size : open.items.length,
        };
        if (openRaw.kind === "ref") openActionRoot.objectNum = openRaw.num;
        else openActionRoot.inline = true;
        if (open.kind === "dict") {
          const s = derefPdfValue(objects, open.entries.get("S"),
            new Set());
          if (s?.kind === "name" && s.value) {
            openActionRoot.actionType = s.value;
          } else if (open.entries.has("S")) {
            warnings.push(
              "Catalog /OpenAction /S 不是名字，动作类型缺省不猜");
          }
        }
      } else if (openRaw.kind === "ref" && !objects.has(openRaw.num)) {
        warnings.push(
          `Catalog /OpenAction 对象 ${openRaw.num} 不存在，打开动作未读`);
      } else {
        warnings.push(
          "Catalog /OpenAction 不是动作字典或目标数组，打开动作未读不猜");
      }
    }
    const aaRaw = catalog.entries.get("AA");
    if (aaRaw !== undefined) {
      collectPrivateStreams(objects, aaRaw, 0, new Set(),
        namedStreamNums);
      const aa = derefPdfValue(objects, aaRaw, new Set());
      if (aa?.kind === "dict") {
        const triggers = [...aa.entries.keys()];
        catalogAdditionalActionsRoot = {
          triggerCount: triggers.length,
          triggers: triggers.slice(0, 100),
        };
        if (aaRaw.kind === "ref") {
          catalogAdditionalActionsRoot.objectNum = aaRaw.num;
        } else catalogAdditionalActionsRoot.inline = true;
        if (triggers.length > 100) {
          warnings.push(
            `Catalog /AA 触发键超过 100 个，只列前 100 个（共 ${triggers.length} 个）`);
        }
        const knownTriggers = new Set(["WC", "WS", "DS", "WP", "DP"]);
        const customTriggers = triggers
          .filter((t) => !knownTriggers.has(t));
        if (customTriggers.length) {
          if (customTriggers.length > 100) {
            warnings.push(
              "Catalog /AA 未知触发键超过 100 个，只列前 100 个");
          }
          catalogAdditionalActionsRoot.customKeys =
            customTriggers.slice(0, 100);
        }
      } else if (aaRaw.kind === "ref" && !objects.has(aaRaw.num)) {
        warnings.push(
          `Catalog /AA 对象 ${aaRaw.num} 不存在，附加动作未读`);
      }
      // 坏形状警告由动作段统一报（/AA 不是字典），不重复。
    }
    const custom: PdfCatalogCustomKey[] = [];
    for (const [key, value] of catalog.entries) {
      if (knownCatalogKeys.has(key)) continue;
      const entry: PdfCatalogCustomKey = { key, valueKind: value.kind };
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        if (!objects.has(value.num)) {
          warnings.push(
            `Catalog 未识别键 /${key} 对象 ${value.num} 不存在，只列键名不猜`);
        }
      } else if (value.kind === "dict") {
        entry.count = value.entries.size;
      } else if (value.kind === "array") {
        entry.count = value.items.length;
      }
      custom.push(entry);
    }
    if (custom.length) {
      if (custom.length > 100) {
        warnings.push(
          `Catalog 未识别键超过 100 个，只列前 100 个（共 ${custom.length} 个）`);
      }
      catalogCustomKeys = custom.slice(0, 100);
    }
  }
  let textTruncated = false;
  const strVal = (value: PdfValue | undefined): string | undefined => {
    const v = derefPdfValue(objects, value, new Set());
    if (v?.kind !== "string" && v?.kind !== "name") return undefined;
    if (v.value.length > PDF_CATALOG_MAX_TEXT) {
      if (!textTruncated) {
        warnings.push(`Catalog 设置文本超过 ${PDF_CATALOG_MAX_TEXT} 字已截断`);
        textTruncated = true;
      }
      return v.value.slice(0, PDF_CATALOG_MAX_TEXT);
    }
    return v.value || undefined;
  };
  const nameVal = (
    key: string,
    known: readonly string[],
  ): string | undefined => {
    const raw = catalog.entries.get(key);
    if (raw === undefined) return undefined;
    const v = derefPdfValue(objects, raw, new Set());
    if (v?.kind !== "name") {
      warnings.push(`Catalog /${key} 形状不合或引用缺失，已忽略不猜`);
      return undefined;
    }
    if (!known.includes(v.value)) {
      warnings.push(`Catalog /${key} 值 /${v.value} 不是已知枚举，原样列不改写`);
    }
    return v.value;
  };
  const catalogVersion = nameVal("Version",
    ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "2.0"]);
  const pageMode = nameVal("PageMode",
    ["UseNone", "UseOutlines", "UseThumbs", "FullScreen",
      "UseOC", "UseAttachments"]);
  const pageLayout = nameVal("PageLayout",
    ["SinglePage", "OneColumn", "TwoColumnLeft", "TwoColumnRight",
      "TwoPageLeft", "TwoPageRight"]);
  let needsRendering: boolean | undefined;
  const nr = derefPdfValue(objects, catalog.entries.get("NeedsRendering"),
    new Set());
  if (nr?.kind === "word" && (nr.value === "true" || nr.value === "false")) {
    needsRendering = nr.value === "true";
  } else if (catalog.entries.has("NeedsRendering")) {
    warnings.push("Catalog /NeedsRendering 形状不合或引用缺失，已忽略不猜");
  }
  // 未识别键只列名不列值（上限 100），嵌套流排除正文
  // 抽取；第 287 批文章线索首用，第 305 批提前供
  // OutputIntents 同口径共用，第 313 批再提前供
  // /URI 与 /Extensions 同口径共用。
  const customKeysOf = (
    dict: Extract<PdfValue, { kind: "dict" }>,
    known: string[],
    label: string,
  ): string[] | undefined => {
    const custom = [...dict.entries.keys()].filter(
      (k) => !known.includes(k));
    if (!custom.length) return undefined;
    for (const k of custom) {
      collectPrivateStreams(objects, dict.entries.get(k), 0,
        new Set(), namedStreamNums);
    }
    if (custom.length > 100) {
      warnings.push(`${label}未识别键超过 100 个，其余未列`);
    }
    return custom.slice(0, 100);
  };
  // 第 313 批：Catalog /URI 根字典（对象号/内嵌、未识别
  // 键只列名不列值，嵌套流排除正文；引用缺失与形状
  // 不合分别明示，只列不打开）。
  let uriBase: string | undefined;
  let uriRoot: PdfUriRoot | undefined;
  const uriRaw = catalog.entries.get("URI");
  const uri = derefPdfValue(objects, uriRaw, new Set());
  if (uri?.kind === "dict") {
    uriRoot = {};
    if (uriRaw?.kind === "ref") uriRoot.objectNum = uriRaw.num;
    else uriRoot.inline = true;
    const uriCustom = customKeysOf(uri, ["Base"], "Catalog /URI ");
    if (uriCustom) uriRoot.customKeys = uriCustom;
    uriBase = strVal(uri.entries.get("Base"));
    if (uri.entries.has("Base") && uriBase === undefined) {
      warnings.push("Catalog /URI /Base 形状不合或引用缺失，已忽略不猜");
    }
  } else if (uriRaw?.kind === "ref" && !objects.has(uriRaw.num)) {
    warnings.push(
      `Catalog /URI 对象 ${uriRaw.num} 不存在，基址未读`);
  } else if (catalog.entries.has("URI")) {
    warnings.push("Catalog /URI 形状不合，基址未读");
  }
  // 第 274 批：Catalog /Extensions 开发者扩展（只列不应用，
  // /URL 只列不打开，未识别键只列名不列值）。
  // 第 313 批扩根字典（对象号/内嵌、原始前缀数对照）、
  // 条目内嵌标记与未识别键嵌套流排除正文，引用缺失与
  // 形状不合分别明示。
  let developerExtensions: PdfDeveloperExtension[] | undefined;
  let extensionsRoot: PdfExtensionsRoot | undefined;
  const extRaw = catalog.entries.get("Extensions");
  if (extRaw !== undefined) {
    const extDict = derefPdfValue(objects, extRaw, new Set());
    if (extDict?.kind === "dict") {
      developerExtensions = [];
      extensionsRoot = { prefixCount: extDict.entries.size };
      if (extRaw.kind === "ref") extensionsRoot.objectNum = extRaw.num;
      else extensionsRoot.inline = true;
      const knownVersions = ["1.0", "1.1", "1.2", "1.3", "1.4",
        "1.5", "1.6", "1.7", "2.0"];
      let seen = 0;
      for (const [prefix, rawEntry] of extDict.entries) {
        seen += 1;
        if (seen > 100) {
          warnings.push(
            `Catalog /Extensions 开发者前缀超过 100 个，已截断列示（共 ${extDict.entries.size} 个）`);
          break;
        }
        const entry: PdfDeveloperExtension = { prefix };
        if (rawEntry.kind !== "ref") entry.inline = true;
        if (rawEntry.kind === "ref") {
          entry.objectNum = rawEntry.num;
          if (!objects.has(rawEntry.num)) {
            warnings.push(
              `Catalog /Extensions ${prefix} 对象 ${rawEntry.num} 不存在，扩展未读`);
            developerExtensions.push(entry);
            continue;
          }
        }
        const dict = derefPdfValue(objects, rawEntry, new Set());
        if (dict?.kind !== "dict") {
          entry.valueKind = dict?.kind ?? rawEntry.kind;
          warnings.push(
            `Catalog /Extensions ${prefix} 不是扩展字典，只列形态不猜`);
          developerExtensions.push(entry);
          continue;
        }
        const type = strVal(dict.entries.get("Type"));
        if (dict.entries.has("Type")) {
          const tv = derefPdfValue(objects, dict.entries.get("Type"),
            new Set());
          if (tv?.kind === "name" && type !== undefined) {
            entry.type = type;
            if (type !== "DeveloperExtensions") {
              warnings.push(
                `Catalog /Extensions ${prefix} /Type /${type} 不是 DeveloperExtensions，原样列不改写`);
            }
          } else {
            warnings.push(
              `Catalog /Extensions ${prefix} /Type 形状不合或引用缺失，已忽略不猜`);
          }
        }
        if (dict.entries.has("BaseVersion")) {
          const bv = derefPdfValue(objects,
            dict.entries.get("BaseVersion"), new Set());
          if (bv?.kind === "name") {
            entry.baseVersion = bv.value;
            if (!knownVersions.includes(bv.value)) {
              warnings.push(
                `Catalog /Extensions ${prefix} /BaseVersion /${bv.value} 不是已知 PDF 版本，原样列不改写`);
            }
          } else {
            warnings.push(
              `Catalog /Extensions ${prefix} /BaseVersion 形状不合或引用缺失，已忽略不猜`);
          }
        }
        if (dict.entries.has("ExtensionLevel")) {
          const lv = derefPdfValue(objects,
            dict.entries.get("ExtensionLevel"), new Set());
          if (lv?.kind === "number" && Number.isInteger(lv.value)
            && lv.value >= 0) {
            entry.extensionLevel = lv.value;
          } else {
            warnings.push(
              `Catalog /Extensions ${prefix} /ExtensionLevel 不是非负整数或引用缺失，已忽略不猜`);
          }
        }
        if (dict.entries.has("ExtensionRevision")) {
          const revision = strVal(dict.entries.get("ExtensionRevision"));
          if (revision !== undefined) entry.extensionRevision = revision;
          else warnings.push(
            `Catalog /Extensions ${prefix} /ExtensionRevision 形状不合或引用缺失，已忽略不猜`);
        }
        if (dict.entries.has("URL")) {
          const uv = derefPdfValue(objects, dict.entries.get("URL"),
            new Set());
          const url = strVal(dict.entries.get("URL"));
          if (uv?.kind === "string" && url !== undefined) entry.url = url;
          else warnings.push(
            `Catalog /Extensions ${prefix} /URL 不是字符串或引用缺失，已忽略不猜`);
        }
        const entryCustom = customKeysOf(dict,
          ["Type", "BaseVersion", "ExtensionLevel",
            "ExtensionRevision", "URL"],
          `Catalog /Extensions ${prefix} `);
        if (entryCustom) entry.customKeys = entryCustom;
        developerExtensions.push(entry);
      }
    } else if (extRaw.kind === "ref" && !objects.has(extRaw.num)) {
      warnings.push(
        `Catalog /Extensions 对象 ${extRaw.num} 不存在，开发者扩展未读`);
    } else {
      warnings.push(
        "Catalog /Extensions 形状不合，开发者扩展未读");
    }
  }
  // 第 275 批：Catalog /DPartRoot 文档部件层级（只列不应用，
  // /DPM 元数据有界列，/Start//End 页引用按页树换算）。
  let documentPartRoot: PdfDocumentPartRoot | undefined;
  const dprRaw = catalog.entries.get("DPartRoot");
  if (dprRaw !== undefined) {
    const dprDict = derefPdfValue(objects, dprRaw, new Set());
    if (dprDict?.kind === "dict") {
      const root: PdfDocumentPartRoot = { parts: [] };
      if (dprRaw.kind === "ref") root.objectNum = dprRaw.num;
      const typeV = derefPdfValue(objects, dprDict.entries.get("Type"),
        new Set());
      if (dprDict.entries.has("Type")) {
        if (typeV?.kind === "name") {
          root.type = typeV.value;
          if (typeV.value !== "DPartRoot") {
            warnings.push(
              `Catalog /DPartRoot /Type /${typeV.value} 不是 DPartRoot，原样列不改写`);
          }
        } else {
          warnings.push(
            "Catalog /DPartRoot /Type 形状不合或引用缺失，已忽略不猜");
        }
      }
      if (dprDict.entries.has("RecordLevel")) {
        const lv = derefPdfValue(objects,
          dprDict.entries.get("RecordLevel"), new Set());
        if (lv?.kind === "number" && Number.isInteger(lv.value)
          && lv.value >= 0) {
          root.recordLevel = lv.value;
        } else {
          warnings.push(
            "Catalog /DPartRoot /RecordLevel 不是非负整数或引用缺失，已忽略不猜");
        }
      }
      if (dprDict.entries.has("NodeNameList")) {
        const names = derefPdfValue(objects,
          dprDict.entries.get("NodeNameList"), new Set());
        if (names?.kind === "array") {
          const out: string[] = [];
          for (const item of names.items) {
            if (out.length >= 100) {
              warnings.push(
                "Catalog /DPartRoot /NodeNameList 超过 100 个层级名，已截断列示");
              break;
            }
            const v = derefPdfValue(objects, item, new Set());
            if (v?.kind === "string" || v?.kind === "name") {
              out.push(v.value.slice(0, PDF_CATALOG_MAX_TEXT));
            } else {
              warnings.push(
                "Catalog /DPartRoot /NodeNameList 条目不是字符串，已跳过不猜");
            }
          }
          root.nodeNames = out;
        } else {
          warnings.push(
            "Catalog /DPartRoot /NodeNameList 不是数组或引用缺失，已忽略不猜");
        }
      }
      const rootCustom = [...dprDict.entries.keys()].filter((k) =>
        !["Type", "DPartRootNode", "RecordLevel", "NodeNameList"]
          .includes(k));
      if (rootCustom.length) {
        root.customKeys = rootCustom.slice(0, 100);
        if (rootCustom.length > 100) {
          warnings.push(
            "Catalog /DPartRoot 未识别键超过 100 个，已截断列示");
        }
      }
      const seenParts = new Set<number>();
      let partsTruncated = false;
      const walkPart = (
        raw: PdfValue | undefined, depth: number,
      ): void => {
        if (raw === undefined) return;
        if (depth > 32) {
          warnings.push("Catalog /DPartRoot 部件深度超过 32，更深部件未读");
          return;
        }
        if (root.parts.length >= 1000) {
          if (!partsTruncated) {
            warnings.push(
              "Catalog /DPartRoot 部件超过 1000 个，已截断列示");
            partsTruncated = true;
          }
          return;
        }
        if (raw.kind === "ref") {
          if (seenParts.has(raw.num)) {
            warnings.push(
              `Catalog /DPartRoot 部件对象 ${raw.num} 重复出现（成环或共享），只读一次`);
            return;
          }
          seenParts.add(raw.num);
          if (!objects.has(raw.num)) {
            warnings.push(
              `Catalog /DPartRoot 部件对象 ${raw.num} 不存在，该部件跳过`);
            return;
          }
        }
        const dict = derefPdfValue(objects, raw, new Set());
        if (dict?.kind !== "dict") {
          warnings.push(
            "Catalog /DPartRoot 部件不是字典，该部件跳过不猜");
          return;
        }
        const part: PdfDocumentPart = { depth };
        if (raw.kind === "ref") part.objectNum = raw.num;
        if (dict.entries.has("Type")) {
          const tv = derefPdfValue(objects, dict.entries.get("Type"),
            new Set());
          if (tv?.kind === "name") {
            part.type = tv.value;
            if (tv.value !== "DPart") {
              warnings.push(
                `Catalog /DPartRoot 部件 /Type /${tv.value} 不是 DPart，原样列不改写`);
            }
          } else {
            warnings.push(
              "Catalog /DPartRoot 部件 /Type 形状不合或引用缺失，已忽略不猜");
          }
        }
        for (const [key, field] of [["Start", "startPage"],
          ["End", "endPage"]] as const) {
          if (!dict.entries.has(key)) continue;
          const v = dict.entries.get(key);
          const idx = v?.kind === "ref" ? pageNums.indexOf(v.num) : -1;
          if (idx >= 0) part[field] = idx + 1;
          else warnings.push(
            `Catalog /DPartRoot 部件 /${key} 不是页树内的页引用，已忽略不猜`);
        }
        if (dict.entries.has("DPM")) {
          const dpm = derefPdfValue(objects, dict.entries.get("DPM"),
            new Set());
          if (dpm?.kind === "dict") {
            const meta = boundedCatalogCustom(objects, dpm.entries,
              new Set(), "Catalog /DPartRoot 部件 /DPM", warnings);
            if (meta) part.metadata = meta;
          } else {
            warnings.push(
              "Catalog /DPartRoot 部件 /DPM 不是字典或引用缺失，元数据未读");
          }
        }
        const partCustom = [...dict.entries.keys()].filter((k) =>
          !["Type", "Parent", "DParts", "Start", "End", "DPM"]
            .includes(k));
        if (partCustom.length) {
          part.customKeys = partCustom.slice(0, 100);
          if (partCustom.length > 100) {
            warnings.push(
              "Catalog /DPartRoot 部件未识别键超过 100 个，已截断列示");
          }
        }
        root.parts.push(part);
        if (dict.entries.has("DParts")) {
          const kids = derefPdfValue(objects, dict.entries.get("DParts"),
            new Set());
          if (kids?.kind === "array") {
            let pageChildren = 0;
            for (const kid of kids.items) {
              if (kid.kind === "ref" && pageNums.includes(kid.num)) {
                pageChildren += 1;
              } else {
                walkPart(kid, depth + 1);
              }
            }
            if (pageChildren) part.pageChildren = pageChildren;
          } else {
            warnings.push(
              "Catalog /DPartRoot 部件 /DParts 不是数组或引用缺失，子部件未读");
          }
        }
      };
      if (dprDict.entries.has("DPartRootNode")) {
        walkPart(dprDict.entries.get("DPartRootNode"), 0);
      } else {
        warnings.push(
          "Catalog /DPartRoot 无 /DPartRootNode，部件清单为空不猜");
      }
      documentPartRoot = root;
    } else {
      warnings.push(
        "Catalog /DPartRoot 形状不合或引用缺失，文档部件未读");
    }
  }
  // ViewerPreferences：已知键按类型校验，未知键 custom；
  // 第 306 批带对象号/内嵌标记，未识别键全形态只列名
  // （customKeys），嵌套流排除正文抽取。
  let viewerPreferences: PdfViewerPreferences | undefined;
  const vpRaw = catalog.entries.get("ViewerPreferences");
  const vp = derefPdfValue(objects, vpRaw, new Set());
  if (vp?.kind === "dict") {
    const out: PdfViewerPreferences = vpRaw?.kind === "ref"
      ? { objectNum: vpRaw.num } : { inline: true };
    const boolKeys = {
      HideToolbar: "hideToolbar", HideMenubar: "hideMenubar",
      HideWindowUI: "hideWindowUI", FitWindow: "fitWindow",
      CenterWindow: "centerWindow", DisplayDocTitle: "displayDocTitle",
      PickTrayByPDFSize: "pickTrayByPdfSize",
    } as const;
    const nameKeys = {
      NonFullScreenPageMode: ["nonFullScreenPageMode",
        ["UseNone", "UseOutlines", "UseThumbs", "UseOC"]],
      Direction: ["direction", ["L2R", "R2L"]],
      ViewArea: ["viewArea",
        ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"]],
      ViewClip: ["viewClip",
        ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"]],
      PrintArea: ["printArea",
        ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"]],
      PrintClip: ["printClip",
        ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"]],
      PrintScaling: ["printScaling", ["None", "AppDefault"]],
      Duplex: ["duplex",
        ["Simplex", "DuplexFlipShortEdge", "DuplexFlipLongEdge"]],
    } as const;
    const custom: Record<string, string> = {};
    const customKeys: string[] = [];
    let customTruncated = false;
    for (const [key, raw] of vp.entries) {
      const v = derefPdfValue(objects, raw, new Set());
      const boolField = boolKeys[key as keyof typeof boolKeys];
      if (boolField) {
        if (v?.kind === "word" && (v.value === "true" || v.value === "false")) {
          out[boolField] = v.value === "true";
        } else {
          warnings.push(`ViewerPreferences /${key} 不是布尔，已忽略不猜`);
        }
        continue;
      }
      const nameSpec = nameKeys[key as keyof typeof nameKeys];
      if (nameSpec) {
        if (v?.kind === "name") {
          if (!nameSpec[1].includes(v.value as never)) {
            warnings.push(
              `ViewerPreferences /${key} 值 /${v.value} 不是已知枚举，原样列不改写`);
          }
          (out as Record<string, unknown>)[nameSpec[0]] = v.value;
        } else {
          warnings.push(`ViewerPreferences /${key} 不是名字，已忽略不猜`);
        }
        continue;
      }
      if (key === "PrintPageRange") {
        const items = v?.kind === "array" ? v.items : undefined;
        const nums = items?.map((item) =>
          derefPdfValue(objects, item, new Set()));
        if (nums && nums.length > 0 && nums.length % 2 === 0
          && nums.every((n) => n?.kind === "number"
            && Number.isInteger(n.value) && n.value >= 0)) {
          out.printPageRange = nums.map((n) =>
            (n as { value: number }).value);
        } else {
          warnings.push(
            "ViewerPreferences /PrintPageRange 不是偶数个非负整数页号，已忽略不猜");
        }
        continue;
      }
      if (key === "NumCopies") {
        if (v?.kind === "number" && Number.isInteger(v.value) && v.value > 0) {
          out.numCopies = v.value;
        } else {
          warnings.push("ViewerPreferences /NumCopies 不是正整数，已忽略不猜");
        }
        continue;
      }
      // 未识别键全形态只列名（第 306 批），嵌套流排除
      // 正文；标量/数组仍进 custom 有界列值，字典/引用
      // 形态只列名不列值。此前字典/引用形态静默丢弃、
      // 嵌套流还会冒充页面文本。
      collectPrivateStreams(objects, raw, 0, new Set(),
        namedStreamNums);
      if (customKeys.length >= PDF_CATALOG_MAX_CUSTOM) {
        if (!customTruncated) {
          warnings.push(
            `ViewerPreferences 未知键超过 ${PDF_CATALOG_MAX_CUSTOM} 个，其余未列`);
          customTruncated = true;
        }
        continue;
      }
      customKeys.push(key);
      if (v?.kind === "name" || v?.kind === "string" || v?.kind === "word") {
        custom[key] = v.value.slice(0, PDF_CATALOG_MAX_TEXT);
      } else if (v?.kind === "number") custom[key] = String(v.value);
      else if (v?.kind === "array") {
        custom[key] = v.items.map((item) => {
          const d = derefPdfValue(objects, item, new Set());
          return d?.kind === "name" || d?.kind === "string"
            || d?.kind === "word" ? d.value
            : d?.kind === "number" ? String(d.value) : "?";
        }).join(", ").slice(0, PDF_CATALOG_MAX_TEXT);
      }
    }
    if (Object.keys(custom).length) out.custom = custom;
    if (customKeys.length) out.customKeys = customKeys;
    viewerPreferences = out;
  } else if (catalog.entries.has("ViewerPreferences")) {
    warnings.push("Catalog /ViewerPreferences 形状不合或引用缺失，偏好未读");
  }
  // OutputIntents：只列条件与 profile 计数，不导出 ICC。
  // 第 305 批扩条目对象号/内嵌、/Type、ICC 编码字节/
  // 过滤器/解码参数有无、/DestOutputProfileRef 与
  // 条目/ICC 流字典未识别键（只列名，嵌套流排除正文）。
  // 第 316 批：/OutputIntents 数组根（对象号/内嵌、
  // 原始条目数与实际列出对照；引用缺失与形状不合
  // 分别明示，此前混在一起）。
  let outputIntentsRoot: PdfOutputIntentsRoot | undefined;
  const oiRaw = catalog.entries.get("OutputIntents");
  const oi = derefPdfValue(objects, oiRaw, new Set());
  if (oi?.kind === "array") {
    outputIntentsRoot = { entryCount: oi.items.length };
    if (oiRaw?.kind === "ref") outputIntentsRoot.objectNum = oiRaw.num;
    else outputIntentsRoot.inline = true;
    // 第 318 批：坏/截断条目逐条定位回填根清单。
    const oiBad = badEntryCollector("OutputIntents ", warnings);
    let oiTruncated = false;
    for (let oiIdx = 0; oiIdx < oi.items.length; oiIdx++) {
      const item = oi.items[oiIdx] as PdfValue;
      if (outputIntents.length >= PDF_OUTPUT_INTENT_MAX_ENTRIES) {
        if (!oiTruncated) {
          warnings.push(
            `OutputIntents 超过 ${PDF_OUTPUT_INTENT_MAX_ENTRIES} 项，其余未列`);
          oiTruncated = true;
        }
        for (let j = oiIdx; j < oi.items.length; j++) {
          oiBad.add(j + 1, oi.items[j], "truncated");
        }
        break;
      }
      const dict = derefPdfValue(objects, item, new Set());
      if (dict?.kind !== "dict") {
        warnings.push("OutputIntents 条目形状不合或引用缺失，已跳过");
        oiBad.add(oiIdx + 1, item,
          item.kind === "ref" && !objects.has(item.num)
            ? "missing" : "not-dict");
        continue;
      }
      const intent: PdfOutputIntent = {};
      if (item.kind === "ref") intent.objectNum = item.num;
      else if (item.kind === "dict") intent.inline = true;
      const intentType = derefPdfValue(objects,
        dict.entries.get("Type"), new Set());
      if (intentType?.kind === "name" && intentType.value) {
        intent.type = intentType.value;
        if (intentType.value !== "OutputIntent") {
          warnings.push(
            `OutputIntent /Type 是 ${intentType.value} 不是 OutputIntent，原样列不改写`);
        }
      } else if (dict.entries.has("Type")) {
        warnings.push("OutputIntent /Type 不是名字，未列不猜");
      }
      const intentCustom = customKeysOf(dict,
        ["Type", "S", "OutputConditionIdentifier", "OutputCondition",
          "RegistryName", "Info", "DestOutputProfile",
          "DestOutputProfileRef"], "OutputIntent ");
      if (intentCustom) intent.customKeys = intentCustom;
      const profileRefRaw = dict.entries.get("DestOutputProfileRef");
      if (profileRefRaw?.kind === "ref") {
        intent.profileRefObjectNum = profileRefRaw.num;
      } else if (profileRefRaw?.kind === "dict") {
        intent.profileRefInline = true;
      } else if (profileRefRaw !== undefined) {
        warnings.push(
          "OutputIntent /DestOutputProfileRef 形状不合，只列不解析不猜");
      }
      const subtype = derefPdfValue(objects, dict.entries.get("S"),
        new Set());
      if (subtype?.kind === "name") intent.subtype = subtype.value;
      else if (dict.entries.has("S")) {
        warnings.push("OutputIntent /S 不是名字，子类型不明不猜");
      }
      const oci = strVal(dict.entries.get("OutputConditionIdentifier"));
      if (oci !== undefined) intent.outputConditionIdentifier = oci;
      const oc = strVal(dict.entries.get("OutputCondition"));
      if (oc !== undefined) intent.outputCondition = oc;
      const rn = strVal(dict.entries.get("RegistryName"));
      if (rn !== undefined) intent.registryName = rn;
      const inf = strVal(dict.entries.get("Info"));
      if (inf !== undefined) intent.info = inf;
      const profileRaw = dict.entries.get("DestOutputProfile");
      if (profileRaw !== undefined) {
        const profileObj = profileRaw.kind === "ref"
          ? objects.get(profileRaw.num) : undefined;
        if (profileRaw.kind === "ref" && !profileObj) {
          warnings.push(
            `OutputIntent /DestOutputProfile 对象 ${profileRaw.num} 不存在，ICC 未读`);
        } else if (profileObj) {
          // 第 305 批：流解不开（stream 为 null）时字典细节
          // 照列，只缺解压后字节数，明示不猜。
          if (profileObj.stream === null) {
            warnings.push(
              `OutputIntent /DestOutputProfile 对象 ${profileObj.num} 无流数据，ICC 字节未读`);
          }
          intent.profileObjectNum = profileObj.num;
          if (profileObj.stream !== null) {
            intent.profileBytes = profileObj.stream.length;
            profileStreamNums.add(profileObj.num);
          }
          const pd = parsePdfValue(profileObj.dict);
          if (pd?.kind === "dict") {
            const n = derefPdfValue(objects, pd.entries.get("N"), new Set());
            if (n?.kind === "number" && Number.isInteger(n.value)
              && n.value > 0) intent.profileComponents = n.value;
            else if (pd.entries.has("N")) {
              warnings.push(
                "OutputIntent ICC /N 不是正整数，分量数缺省不猜");
            }
            const alt = derefPdfValue(objects, pd.entries.get("Alternate"),
              new Set());
            if (alt?.kind === "name") intent.profileAlternate = alt.value;
            else if (pd.entries.has("Alternate")) {
              warnings.push(
                "OutputIntent ICC /Alternate 不是名字，备用空间缺省不猜");
            }
            const plen = derefPdfValue(objects,
              pd.entries.get("Length"), new Set());
            if (plen?.kind === "number" && Number.isInteger(plen.value)
              && plen.value >= 0) {
              intent.profileEncodedBytes = plen.value;
            } else if (pd.entries.has("Length")) {
              warnings.push(
                "OutputIntent ICC /Length 不是非负整数，编码字节数缺省不猜");
            }
            const pfilterRaw = pd.entries.get("Filter");
            if (pfilterRaw !== undefined) {
              const pfilter = derefPdfValue(objects, pfilterRaw,
                new Set());
              const pnames = pfilter?.kind === "name" ? [pfilter.value]
                : pfilter?.kind === "array"
                  ? pfilter.items.map((entry) =>
                    derefPdfValue(objects, entry, new Set()))
                    .filter((entry): entry is { kind: "name"; value: string } =>
                      entry?.kind === "name")
                    .map((entry) => entry.value)
                  : [];
              if (pnames.length > 0) intent.profileFilters = pnames;
              else {
                warnings.push(
                  "OutputIntent ICC /Filter 形状认不出，过滤器缺省不猜");
              }
            }
            if (pd.entries.has("DecodeParms")
              || pd.entries.has("DP")) {
              intent.profileHasDecodeParms = true;
            }
            const profileCustom = customKeysOf(pd,
              ["N", "Alternate", "Length", "Filter", "DecodeParms",
                "DP"], "OutputIntent ICC 流字典");
            if (profileCustom) intent.profileCustomKeys = profileCustom;
          }
        } else {
          warnings.push("OutputIntent /DestOutputProfile 不是流引用，ICC 未读");
        }
      }
      for (const k of Object.keys(intent) as Array<keyof PdfOutputIntent>) {
        if (intent[k] === undefined) delete intent[k];
      }
      outputIntents.push(intent);
    }
    if (oiBad.count() > 0) {
      outputIntentsRoot.badEntryCount = oiBad.count();
      outputIntentsRoot.badEntries = oiBad.entries;
    }
  } else if (oiRaw?.kind === "ref" && !objects.has(oiRaw.num)) {
    warnings.push(
      `Catalog /OutputIntents 对象 ${oiRaw.num} 不存在，输出意图未读`);
  } else if (catalog.entries.has("OutputIntents")) {
    if (oiRaw?.kind === "ref"
      && objects.get(oiRaw.num)?.stream != null) {
      namedStreamNums.add(oiRaw.num);
    }
    warnings.push("Catalog /OutputIntents 不是数组，输出意图未读");
  }
  // Threads：/F bead 起沿 /N 走，回首 bead 止。
  // 第 287 批扩线索对象号/内嵌/Type、未识别键（只列名、
  // 嵌套流排除正文）与 beads 逐条清单（/T//N//V 对象号、
  // /P 页与页对象号、/R 矩形；只列不跟随阅读）。
  const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
  const referencedThreads = new Set<number>();
  const readThread = (
    raw: PdfValue,
    unattached: boolean,
    // 第 318 批：坏条目原因回填（根数组定位用，
    // 未挂载扫描不传）。
    badReason?: { reason?: PdfRootBadEntry["reason"] },
  ): PdfArticleThread | undefined => {
    if (raw.kind === "ref") referencedThreads.add(raw.num);
    const dict = derefPdfValue(objects, raw, new Set());
    if (dict?.kind !== "dict") {
      warnings.push("文章线索条目形状不合或引用缺失，已跳过");
      if (badReason) {
        badReason.reason = raw.kind === "ref"
          && !objects.has(raw.num) ? "missing" : "not-dict";
      }
      return undefined;
    }
    const thread: PdfArticleThread = { beadCount: 0, beads: [], pages: [] };
    if (raw.kind === "ref") thread.objectNum = raw.num;
    else if (raw.kind === "dict") thread.inline = true;
    if (unattached) thread.unattached = true;
    const type = derefPdfValue(objects, dict.entries.get("Type"),
      new Set());
    if (type?.kind === "name" && type.value) {
      thread.type = type.value;
      if (type.value !== "Thread") {
        warnings.push(
          `文章线索 /Type 是 ${type.value} 不是 Thread，原样列不改写`);
      }
    } else if (dict.entries.has("Type")) {
      warnings.push("文章线索 /Type 不是名字，未列不猜");
    }
    const threadCustom = customKeysOf(dict, ["Type", "F", "I"],
      "文章线索");
    if (threadCustom) thread.customKeys = threadCustom;
    const info = derefPdfValue(objects, dict.entries.get("I"), new Set());
    if (info?.kind === "dict") {
      const tt = strVal(info.entries.get("Title"));
      if (tt !== undefined) thread.title = tt;
      const ta = strVal(info.entries.get("Author"));
      if (ta !== undefined) thread.author = ta;
      const ts = strVal(info.entries.get("Subject"));
      if (ts !== undefined) thread.subject = ts;
      const tk = strVal(info.entries.get("Keywords"));
      if (tk !== undefined) thread.keywords = tk;
      const created = strVal(info.entries.get("CreationDate"));
      if (created) thread.creationDate = normalizePdfDate(created);
      const modified = strVal(info.entries.get("ModDate"));
      if (modified) thread.modificationDate = normalizePdfDate(modified);
      const infoCustom = customKeysOf(info,
        ["Title", "Author", "Subject", "Keywords", "CreationDate",
          "ModDate"], "文章线索 /I ");
      if (infoCustom) thread.infoCustomKeys = infoCustom;
    } else if (dict.entries.has("I")) {
      warnings.push("文章线索 /I 信息字典形状不合或引用缺失，已忽略不猜");
    }
    for (const k of Object.keys(thread) as Array<keyof PdfArticleThread>) {
      if (thread[k] === undefined) delete thread[k];
    }
    const first = dict.entries.get("F");
    if (first === undefined) {
      warnings.push("文章线索无 /F 首 bead，只列信息不猜阅读顺序");
      return thread;
    }
    const seen = new Set<number>();
    let cur: PdfValue | undefined = first;
    let firstNum: number | undefined;
    while (cur !== undefined) {
      if (thread.beadCount >= PDF_THREAD_MAX_BEADS) {
        warnings.push(
          `文章线索 bead 超过 ${PDF_THREAD_MAX_BEADS} 个，其余未列`);
        break;
      }
      if (cur.kind === "ref") {
        if (firstNum === undefined) firstNum = cur.num;
        else if (cur.num === firstNum) break;
        if (seen.has(cur.num)) {
          warnings.push(`文章线索 bead ${cur.num} 成环，已截断`);
          break;
        }
        seen.add(cur.num);
        if (!objects.has(cur.num)) {
          warnings.push(`文章线索 bead 对象 ${cur.num} 不存在，链已截断`);
          break;
        }
      }
      const bead = derefPdfValue(objects, cur, new Set());
      if (bead?.kind !== "dict") {
        warnings.push("文章线索 bead 形状不合，链已截断");
        break;
      }
      thread.beadCount++;
      const entry: PdfArticleBead = {};
      if (cur.kind === "ref") entry.objectNum = cur.num;
      else if (cur.kind === "dict") entry.inline = true;
      const beadType = derefPdfValue(objects,
        bead.entries.get("Type"), new Set());
      if (beadType?.kind === "name" && beadType.value) {
        entry.type = beadType.value;
        if (beadType.value !== "Bead") {
          warnings.push(
            `文章线索 bead /Type 是 ${beadType.value} 不是 Bead，原样列不改写`);
        }
      } else if (bead.entries.has("Type")) {
        warnings.push("文章线索 bead /Type 不是名字，未列不猜");
      }
      for (const [key, field] of [["T", "threadObjectNum"],
        ["N", "nextObjectNum"], ["V", "prevObjectNum"]] as const) {
        const v = bead.entries.get(key);
        if (v === undefined) continue;
        if (v.kind === "ref") entry[field] = v.num;
        else warnings.push(
          `文章线索 bead /${key} 不是引用，未列不猜`);
      }
      const pageRef = bead.entries.get("P");
      if (pageRef?.kind === "ref") {
        entry.pageObjectNum = pageRef.num;
        const page = pageIndex.get(pageRef.num);
        if (page === undefined) {
          warnings.push(
            `文章线索 bead 页对象 ${pageRef.num} 不在页树，页号不明不猜`);
        } else {
          entry.page = page;
          if (!thread.pages.includes(page)) thread.pages.push(page);
        }
      } else if (pageRef !== undefined) {
        warnings.push("文章线索 bead /P 不是页引用，页号不明不猜");
      }
      if (bead.entries.has("R")) {
        const rect = derefPdfValue(objects, bead.entries.get("R"),
          new Set());
        const nums = rect?.kind === "array"
          ? rect.items.map((item) => derefPdfValue(objects, item,
            new Set()))
          : [];
        if (nums.length === 4 && nums.every(
          (n) => n?.kind === "number" && Number.isFinite(n.value))) {
          entry.rect = nums.map(
            (n) => (n as { value: number }).value) as
            [number, number, number, number];
        } else {
          warnings.push(
            "文章线索 bead /R 不是四个有限数，矩形未列不猜");
        }
      }
      const beadCustom = customKeysOf(bead,
        ["Type", "T", "N", "V", "P", "R"], "文章线索 bead ");
      if (beadCustom) entry.customKeys = beadCustom;
      thread.beads.push(entry);
      cur = bead.entries.get("N");
      if (cur === undefined && thread.beadCount > 0) break;
    }
    return thread;
  };
  // 第 316 批：/Threads 数组根（对象号/内嵌、原始
  // 条目数与实际列出对照、未挂载数；引用缺失与
  // 形状不合分别明示，此前混在一起。根不整棵收集
  // 嵌套流——bead /P 指向页字典，会误排除页面文本）。
  let threadsRoot: PdfThreadsRoot | undefined;
  const threadsRaw = catalog.entries.get("Threads");
  const threadList = derefPdfValue(objects, threadsRaw, new Set());
  if (threadList?.kind === "array") {
    threadsRoot = {
      entryCount: threadList.items.length,
      unattachedCount: 0,
    };
    if (threadsRaw?.kind === "ref") threadsRoot.objectNum = threadsRaw.num;
    else threadsRoot.inline = true;
    // 第 318 批：坏/截断条目逐条定位回填根清单
    // （未挂载线索不在数组内，不计入）。
    const threadBad = badEntryCollector("文章线索", warnings);
    let threadTruncated = false;
    for (let tIdx = 0; tIdx < threadList.items.length; tIdx++) {
      const item = threadList.items[tIdx] as PdfValue;
      if (threads.length >= PDF_THREAD_MAX_ENTRIES) {
        if (!threadTruncated) {
          warnings.push(
            `文章线索超过 ${PDF_THREAD_MAX_ENTRIES} 条，其余未列`);
          threadTruncated = true;
        }
        for (let j = tIdx; j < threadList.items.length; j++) {
          threadBad.add(j + 1, threadList.items[j], "truncated");
        }
        break;
      }
      const badReason: { reason?: PdfRootBadEntry["reason"] } = {};
      const thread = readThread(item, false, badReason);
      if (thread) threads.push(thread);
      else if (badReason.reason) {
        threadBad.add(tIdx + 1, item, badReason.reason);
      }
    }
    if (threadBad.count() > 0) {
      threadsRoot.badEntryCount = threadBad.count();
      threadsRoot.badEntries = threadBad.entries;
    }
  } else if (threadsRaw?.kind === "ref"
    && !objects.has(threadsRaw.num)) {
    warnings.push(
      `Catalog /Threads 对象 ${threadsRaw.num} 不存在，文章线索未读`);
  } else if (catalog.entries.has("Threads")) {
    if (threadsRaw?.kind === "ref"
      && objects.get(threadsRaw.num)?.stream != null) {
      namedStreamNums.add(threadsRaw.num);
    }
    warnings.push("Catalog /Threads 不是数组，文章线索未读");
  }
  for (const obj of objects.values()) {
    if (!/\/Type\s*\/Thread(?![a-zA-Z])/.test(obj.dict)) continue;
    if (referencedThreads.has(obj.num)) continue;
    if (threads.length >= PDF_THREAD_MAX_ENTRIES) {
      warnings.push(`文章线索超过 ${PDF_THREAD_MAX_ENTRIES} 条，其余未列`);
      break;
    }
    const thread = readThread({ kind: "ref", num: obj.num }, true);
    if (thread) threads.push(thread);
  }
  if (threadsRoot) {
    threadsRoot.unattachedCount =
      threads.filter((t) => t.unattached).length;
  }
  // 第 247 批：/Collection 作品集（只列不打开条目）。
  // 第 309 批：根与子字典对象号/内嵌、/Type、Schema
  // 原始字段数、各层未识别键只列名（嵌套流排除正文）；
  // 引用缺失与形状不合分别明示。
  let collection: PdfCollection | undefined;
  const collectionCustomKeys = (
    entries: Map<string, PdfValue>,
    known: readonly string[],
    label: string,
  ): string[] | undefined => {
    const custom = [...entries.keys()].filter((k) => !known.includes(k));
    for (const key of custom) {
      collectPrivateStreams(
        objects, entries.get(key), 0, new Set(), namedStreamNums);
    }
    if (custom.length > 100) {
      warnings.push(`${label} 未识别键超过 100 个，其余未列`);
    }
    return custom.length ? custom.slice(0, 100) : undefined;
  };
  const collectionRaw = catalog.entries.get("Collection");
  const col = derefPdfValue(objects, collectionRaw, new Set());
  if (col?.kind === "dict") {
    const out: PdfCollection = {
      ...(collectionRaw?.kind === "ref"
        ? { objectNum: collectionRaw.num } : { inline: true }),
      schema: [],
    };
    const colType = derefPdfValue(objects, col.entries.get("Type"),
      new Set());
    if (colType?.kind === "name") {
      if (colType.value !== "Collection") {
        warnings.push(
          `Collection /Type /${colType.value} 不是 Collection，原样列不改写`);
      }
      out.type = colType.value;
    } else if (col.entries.has("Type")) {
      warnings.push("Collection /Type 不是名字，类型不明不猜");
    }
    const rootCustom = collectionCustomKeys(col.entries,
      ["Type", "Schema", "D", "View", "Sort", "Navigator",
        "Colors", "Split"], "Collection");
    if (rootCustom) out.customKeys = rootCustom;
    const schemaRaw = col.entries.get("Schema");
    const schema = derefPdfValue(objects, schemaRaw, new Set());
    if (schema?.kind === "dict") {
      if (schemaRaw?.kind === "ref") out.schemaObjectNum = schemaRaw.num;
      else out.schemaInline = true;
      out.schemaFieldCount = schema.entries.size;
      let schemaTruncated = false;
      for (const [fieldName, rawField] of schema.entries) {
        if (out.schema.length >= PDF_COLLECTION_MAX_FIELDS) {
          if (!schemaTruncated) {
            warnings.push(
              `Collection Schema 字段超过 ${PDF_COLLECTION_MAX_FIELDS} 个，其余未列`);
            schemaTruncated = true;
          }
          break;
        }
        const fd = derefPdfValue(objects, rawField, new Set());
        if (fd?.kind !== "dict") {
          warnings.push(
            `Collection Schema 字段 ${fieldName} 形状不合或引用缺失，已跳过`);
          continue;
        }
        const field: PdfCollectionField = {
          name: fieldName,
          ...(rawField.kind === "ref"
            ? { objectNum: rawField.num } : { inline: true }),
        };
        const fieldCustom = collectionCustomKeys(fd.entries,
          ["Type", "N", "O", "V"],
          `Collection Schema 字段 ${fieldName}`);
        if (fieldCustom) field.customKeys = fieldCustom;
        const ft = derefPdfValue(objects, fd.entries.get("Type"), new Set());
        if (ft?.kind === "name") {
          if (!["S", "D", "N", "F", "Desc", "ModDate",
            "CreationDate", "Size"].includes(ft.value)) {
            warnings.push(
              `Collection 字段 ${fieldName} /Type /${ft.value} 不是已知类型，原样列不改写`);
          }
          field.type = ft.value;
        } else if (fd.entries.has("Type")) {
          warnings.push(
            `Collection 字段 ${fieldName} /Type 不是名字，类型不明不猜`);
        }
        const dn = strVal(fd.entries.get("N"));
        if (dn !== undefined) field.displayName = dn;
        else if (fd.entries.has("N")) {
          warnings.push(
            `Collection 字段 ${fieldName} /N 显示名形状不合，已忽略不猜`);
        }
        const ord = derefPdfValue(objects, fd.entries.get("O"), new Set());
        if (ord?.kind === "number" && Number.isInteger(ord.value)) {
          field.order = ord.value;
        } else if (fd.entries.has("O")) {
          warnings.push(
            `Collection 字段 ${fieldName} /O 不是整数，已忽略不猜`);
        }
        const vis = derefPdfValue(objects, fd.entries.get("V"), new Set());
        if (vis?.kind === "word"
          && (vis.value === "true" || vis.value === "false")) {
          field.visible = vis.value === "true";
        } else if (fd.entries.has("V")) {
          warnings.push(
            `Collection 字段 ${fieldName} /V 不是布尔，已忽略不猜`);
        }
        out.schema.push(field);
      }
    } else if (col.entries.has("Schema")) {
      warnings.push(schemaRaw?.kind === "ref"
        && !objects.has(schemaRaw.num)
        ? "Collection /Schema 引用缺失，字段未读"
        : "Collection /Schema 形状不合，字段未读");
    }
    const initial = strVal(col.entries.get("D"));
    if (initial !== undefined) out.initialDocument = initial;
    else if (col.entries.has("D")) {
      warnings.push("Collection /D 初始条目形状不合，已忽略不猜");
    }
    const view = derefPdfValue(objects, col.entries.get("View"), new Set());
    if (view?.kind === "name") {
      if (!["D", "T", "H"].includes(view.value)) {
        warnings.push(
          `Collection /View 值 /${view.value} 不是已知枚举，原样列不改写`);
      }
      out.view = view.value;
    } else if (col.entries.has("View")) {
      warnings.push("Collection /View 不是名字，已忽略不猜");
    }
    const sortRaw = col.entries.get("Sort");
    const sort = derefPdfValue(objects, sortRaw, new Set());
    if (sort?.kind === "dict") {
      if (sortRaw?.kind === "ref") out.sortObjectNum = sortRaw.num;
      else out.sortInline = true;
      const sortCustom = collectionCustomKeys(sort.entries,
        ["S", "A"], "Collection /Sort");
      if (sortCustom) out.sortCustomKeys = sortCustom;
      const sRaw = derefPdfValue(objects, sort.entries.get("S"), new Set());
      const sItems = sRaw?.kind === "name" ? [sRaw]
        : sRaw?.kind === "array" ? sRaw.items.map((item) =>
          derefPdfValue(objects, item, new Set())) : undefined;
      if (sItems && sItems.length > 0
        && sItems.every((i) => i?.kind === "name")) {
        out.sortFields = sItems.map((i) =>
          (i as { value: string }).value).slice(0, PDF_COLLECTION_MAX_FIELDS);
        if (sItems.length > PDF_COLLECTION_MAX_FIELDS) {
          warnings.push(
            `Collection /Sort 字段超过 ${PDF_COLLECTION_MAX_FIELDS} 个，其余未列`);
        }
      } else if (sort.entries.has("S")) {
        warnings.push("Collection /Sort /S 不是名字或名字数组，已忽略不猜");
      }
      const aRaw = derefPdfValue(objects, sort.entries.get("A"), new Set());
      const aItems = aRaw?.kind === "word" ? [aRaw]
        : aRaw?.kind === "array" ? aRaw.items.map((item) =>
          derefPdfValue(objects, item, new Set())) : undefined;
      if (aItems && aItems.length > 0 && aItems.every((i) =>
        i?.kind === "word" && (i.value === "true" || i.value === "false"))) {
        out.sortAscending = aItems.map((i) =>
          (i as { value: string }).value === "true");
      } else if (sort.entries.has("A")) {
        warnings.push("Collection /Sort /A 不是布尔或布尔数组，已忽略不猜");
      }
    } else if (col.entries.has("Sort")) {
      warnings.push(sortRaw?.kind === "ref" && !objects.has(sortRaw.num)
        ? "Collection /Sort 引用缺失，排序未读"
        : "Collection /Sort 形状不合，排序未读");
    }
    const navRaw = col.entries.get("Navigator");
    const nav = derefPdfValue(objects, navRaw, new Set());
    if (nav?.kind === "dict") {
      if (navRaw?.kind === "ref") out.navigatorObjectNum = navRaw.num;
      else out.navigatorInline = true;
      const navCustom = collectionCustomKeys(nav.entries,
        ["Layout"], "Collection /Navigator");
      if (navCustom) out.navigatorCustomKeys = navCustom;
      const layout = derefPdfValue(objects, nav.entries.get("Layout"),
        new Set());
      if (layout?.kind === "name") out.navigatorLayout = layout.value;
      else if (nav.entries.has("Layout")) {
        warnings.push("Collection /Navigator /Layout 不是名字，已忽略不猜");
      }
    } else if (col.entries.has("Navigator")) {
      warnings.push(navRaw?.kind === "ref" && !objects.has(navRaw.num)
        ? "Collection /Navigator 引用缺失，已忽略不猜"
        : "Collection /Navigator 形状不合，已忽略不猜");
    }
    const colorsRaw = col.entries.get("Colors");
    const colors = derefPdfValue(objects, colorsRaw, new Set());
    if (colors?.kind === "dict") {
      if (colorsRaw?.kind === "ref") out.colorsObjectNum = colorsRaw.num;
      else out.colorsInline = true;
      const knownColors = ["Background", "CardBackground", "CardBorder",
        "PrimaryText", "SecondaryText"];
      const colorsCustom = collectionCustomKeys(colors.entries,
        knownColors, "Collection /Colors");
      if (colorsCustom) out.colorsCustomKeys = colorsCustom;
      const colorOut: Record<string, number[]> = {};
      for (const [key, rawColor] of colors.entries) {
        if (!knownColors.includes(key)) {
          warnings.push(`Collection /Colors 未知键 /${key}，已忽略不猜`);
          continue;
        }
        const arr = derefPdfValue(objects, rawColor, new Set());
        const nums = arr?.kind === "array" ? arr.items.map((item) =>
          derefPdfValue(objects, item, new Set())) : undefined;
        if (nums && nums.length === 3 && nums.every((n) =>
          n?.kind === "number" && n.value >= 0 && n.value <= 1)) {
          colorOut[key] = nums.map((n) => (n as { value: number }).value);
        } else {
          warnings.push(
            `Collection /Colors /${key} 不是 0–1 的 RGB 三元组，已忽略不猜`);
        }
      }
      if (Object.keys(colorOut).length) out.colors = colorOut;
    } else if (col.entries.has("Colors")) {
      warnings.push(colorsRaw?.kind === "ref"
        && !objects.has(colorsRaw.num)
        ? "Collection /Colors 引用缺失，已忽略不猜"
        : "Collection /Colors 形状不合，已忽略不猜");
    }
    const splitRaw = col.entries.get("Split");
    const split = derefPdfValue(objects, splitRaw, new Set());
    if (split?.kind === "dict") {
      if (splitRaw?.kind === "ref") out.splitObjectNum = splitRaw.num;
      else out.splitInline = true;
      const splitCustom = collectionCustomKeys(split.entries,
        ["Direction", "Position"], "Collection /Split");
      if (splitCustom) out.splitCustomKeys = splitCustom;
      const dir = derefPdfValue(objects, split.entries.get("Direction"),
        new Set());
      if (dir?.kind === "name") {
        if (!["H", "V"].includes(dir.value)) {
          warnings.push(
            `Collection /Split /Direction 值 /${dir.value} 不是 H/V，原样列不改写`);
        }
        out.splitDirection = dir.value;
      } else if (split.entries.has("Direction")) {
        warnings.push("Collection /Split /Direction 不是名字，已忽略不猜");
      }
      const pos = derefPdfValue(objects, split.entries.get("Position"),
        new Set());
      if (pos?.kind === "number") out.splitPosition = pos.value;
      else if (split.entries.has("Position")) {
        warnings.push("Collection /Split /Position 不是数字，已忽略不猜");
      }
    } else if (col.entries.has("Split")) {
      warnings.push(splitRaw?.kind === "ref" && !objects.has(splitRaw.num)
        ? "Collection /Split 引用缺失，已忽略不猜"
        : "Collection /Split 形状不合，已忽略不猜");
    }
    collection = out;
  } else if (catalog.entries.has("Collection")) {
    warnings.push(collectionRaw?.kind === "ref"
      && !objects.has(collectionRaw.num)
      ? "Catalog /Collection 引用缺失，作品集未读"
      : "Catalog /Collection 形状不合，作品集未读");
  }
  // 第 247 批：/DSS 文档安全存储（只计数不导出不验证）。
  // 第 310 批：根与 /VRI 条目对象号/内嵌、根 /Type、各
  // 数组与 /VRI 对象号/内嵌和原始条数（与实际计数对照）、
  // 各层未识别键只列名（嵌套流排除正文）；引用缺失与
  // 形状不合分别明示。
  let documentSecurityStore: PdfDocumentSecurityStore | undefined;
  const countDssStreams = (
    raw: PdfValue | undefined,
    label: string,
  ): {
    count: number; bytes: number; entryCount?: number;
    arrayObjectNum?: number; arrayInline?: boolean;
  } => {
    const result: {
      count: number; bytes: number; entryCount?: number;
      arrayObjectNum?: number; arrayInline?: boolean;
    } = { count: 0, bytes: 0 };
    if (raw === undefined) return result;
    const arr = derefPdfValue(objects, raw, new Set());
    if (arr?.kind !== "array") {
      warnings.push(raw.kind === "ref" && !objects.has(raw.num)
        ? `DSS ${label} 引用缺失，已忽略不猜`
        : `DSS ${label} 不是数组，已忽略不猜`);
      return result;
    }
    if (raw.kind === "ref") result.arrayObjectNum = raw.num;
    else result.arrayInline = true;
    result.entryCount = arr.items.length;
    let truncated = false;
    for (const item of arr.items) {
      if (result.count >= PDF_DSS_MAX_ENTRIES) {
        if (!truncated) {
          warnings.push(
            `DSS ${label} 超过 ${PDF_DSS_MAX_ENTRIES} 项，其余未列`);
          truncated = true;
        }
        break;
      }
      if (item.kind !== "ref") {
        warnings.push(`DSS ${label} 条目不是流引用，已跳过不猜`);
        continue;
      }
      const obj = objects.get(item.num);
      if (!obj) {
        warnings.push(`DSS ${label} 对象 ${item.num} 不存在，已跳过`);
        continue;
      }
      if (obj.stream === null) {
        warnings.push(`DSS ${label} 对象 ${item.num} 无流数据，已跳过`);
        continue;
      }
      result.count++;
      result.bytes += obj.stream.length;
      dssStreamNums.add(obj.num);
    }
    return result;
  };
  const dssRaw = catalog.entries.get("DSS");
  const dss = derefPdfValue(objects, dssRaw, new Set());
  if (dss?.kind === "dict") {
    const certs = countDssStreams(dss.entries.get("Certs"), "/Certs");
    const ocsps = countDssStreams(dss.entries.get("OCSPs"), "/OCSPs");
    const crls = countDssStreams(dss.entries.get("CRLs"), "/CRLs");
    const vri: PdfDssVriEntry[] = [];
    const vriRaw = dss.entries.get("VRI");
    const vriDict = derefPdfValue(objects, vriRaw, new Set());
    let vriEntryCount: number | undefined;
    if (vriDict?.kind === "dict") {
      vriEntryCount = vriDict.entries.size;
      let vriTruncated = false;
      for (const [key, rawEntry] of vriDict.entries) {
        if (vri.length >= PDF_DSS_MAX_ENTRIES) {
          if (!vriTruncated) {
            warnings.push(
              `DSS /VRI 超过 ${PDF_DSS_MAX_ENTRIES} 条，其余未列`);
            vriTruncated = true;
          }
          break;
        }
        const entry = derefPdfValue(objects, rawEntry, new Set());
        if (entry?.kind !== "dict") {
          warnings.push(rawEntry.kind === "ref"
            && !objects.has(rawEntry.num)
            ? `DSS /VRI 条目 ${key} 引用缺失，已跳过`
            : `DSS /VRI 条目 ${key} 形状不合，已跳过`);
          continue;
        }
        const entryCerts = countDssStreams(
          entry.entries.get("Cert"), "/VRI /Cert");
        const entryOcsps = countDssStreams(
          entry.entries.get("OCSP"), "/VRI /OCSP");
        const entryCrls = countDssStreams(
          entry.entries.get("CRL"), "/VRI /CRL");
        const vriEntry: PdfDssVriEntry = {
          key: key.slice(0, PDF_CATALOG_MAX_TEXT),
          ...(rawEntry.kind === "ref"
            ? { objectNum: rawEntry.num } : { inline: true }),
          certificates: entryCerts.count,
          ocsps: entryOcsps.count,
          crls: entryCrls.count,
          ...(entryCerts.entryCount !== undefined
            ? { certificateEntryCount: entryCerts.entryCount } : {}),
          ...(entryOcsps.entryCount !== undefined
            ? { ocspEntryCount: entryOcsps.entryCount } : {}),
          ...(entryCrls.entryCount !== undefined
            ? { crlEntryCount: entryCrls.entryCount } : {}),
        };
        const entryCustom = collectionCustomKeys(entry.entries,
          ["Cert", "OCSP", "CRL", "TU", "TS"],
          `DSS /VRI 条目 ${key}`);
        if (entryCustom) vriEntry.customKeys = entryCustom;
        const tu = strVal(entry.entries.get("TU"));
        if (tu) vriEntry.updated = normalizePdfDate(tu);
        else if (entry.entries.has("TU")) {
          warnings.push(`DSS /VRI 条目 ${key} /TU 形状不合，已忽略不猜`);
        }
        const tsRaw = entry.entries.get("TS");
        if (tsRaw !== undefined) {
          if (tsRaw.kind !== "ref") {
            warnings.push(`DSS /VRI 条目 ${key} /TS 不是流引用，已忽略不猜`);
          } else {
            const tsObj = objects.get(tsRaw.num);
            if (!tsObj) {
              warnings.push(
                `DSS /VRI 条目 ${key} /TS 对象 ${tsRaw.num} 不存在，已忽略`);
            } else if (tsObj.stream === null) {
              warnings.push(
                `DSS /VRI 条目 ${key} /TS 对象 ${tsRaw.num} 无流数据，已忽略`);
            } else {
              vriEntry.timestampObjectNum = tsRaw.num;
              vriEntry.timestampBytes = tsObj.stream.length;
              dssStreamNums.add(tsObj.num);
            }
          }
        }
        vri.push(vriEntry);
      }
    } else if (dss.entries.has("VRI")) {
      warnings.push(vriRaw?.kind === "ref" && !objects.has(vriRaw.num)
        ? "DSS /VRI 引用缺失，已忽略不猜"
        : "DSS /VRI 形状不合，已忽略不猜");
    }
    documentSecurityStore = {
      ...(dssRaw?.kind === "ref"
        ? { objectNum: dssRaw.num } : { inline: true }),
      certificates: certs.count,
      certificateBytes: certs.bytes,
      ocsps: ocsps.count,
      ocspBytes: ocsps.bytes,
      crls: crls.count,
      crlBytes: crls.bytes,
      ...(certs.arrayObjectNum !== undefined
        ? { certsObjectNum: certs.arrayObjectNum } : {}),
      ...(certs.arrayInline ? { certsInline: true } : {}),
      ...(certs.entryCount !== undefined
        ? { certificateEntryCount: certs.entryCount } : {}),
      ...(ocsps.arrayObjectNum !== undefined
        ? { ocspsObjectNum: ocsps.arrayObjectNum } : {}),
      ...(ocsps.arrayInline ? { ocspsInline: true } : {}),
      ...(ocsps.entryCount !== undefined
        ? { ocspEntryCount: ocsps.entryCount } : {}),
      ...(crls.arrayObjectNum !== undefined
        ? { crlsObjectNum: crls.arrayObjectNum } : {}),
      ...(crls.arrayInline ? { crlsInline: true } : {}),
      ...(crls.entryCount !== undefined
        ? { crlEntryCount: crls.entryCount } : {}),
      ...(vriDict?.kind === "dict" && vriRaw?.kind === "ref"
        ? { vriObjectNum: vriRaw.num } : {}),
      ...(vriDict?.kind === "dict" && vriRaw?.kind !== "ref"
        ? { vriInline: true } : {}),
      ...(vriEntryCount !== undefined ? { vriEntryCount } : {}),
      vri,
    };
    const dssType = derefPdfValue(objects,
      dss.entries.get("Type"), new Set());
    if (dssType?.kind === "name") {
      if (dssType.value !== "DSS") {
        warnings.push(
          `DSS /Type /${dssType.value} 不是 DSS，原样列不改写`);
      }
      documentSecurityStore.type = dssType.value;
    } else if (dss.entries.has("Type")) {
      warnings.push("DSS /Type 不是名字，类型不明不猜");
    }
    const dssCustom = collectionCustomKeys(dss.entries,
      ["Type", "Certs", "OCSPs", "CRLs", "VRI"], "DSS");
    if (dssCustom) documentSecurityStore.customKeys = dssCustom;
  } else if (catalog.entries.has("DSS")) {
    warnings.push(dssRaw?.kind === "ref" && !objects.has(dssRaw.num)
      ? "Catalog /DSS 引用缺失，安全存储未读"
      : "Catalog /DSS 形状不合，安全存储未读");
  }
  // 第 249 批：/Perms 权限签名、/Legal 法律声明、
  // /Requirements 阅读器要求（只列不验证不应用不满足）。
  // 第 311 批扩根与子字典细节：对象号/内嵌、原始条数
  // 对照、各层未识别键只列名（嵌套流排除正文），引用
  // 缺失与形状不合分别明示。
  const boundedCustom = (
    entries: Map<string, PdfValue>,
    known: ReadonlySet<string>,
    label: string,
  ): Record<string, string> | undefined =>
    boundedCatalogCustom(objects, entries, known, label, warnings);
  const nameList = (
    raw: PdfValue | undefined,
    label: string,
  ): string[] | undefined => {
    if (raw === undefined) return undefined;
    const arr = derefPdfValue(objects, raw, new Set());
    if (arr?.kind !== "array") {
      warnings.push(`${label} 不是名字数组或引用缺失，已忽略不猜`);
      return undefined;
    }
    const names: string[] = [];
    for (const item of arr.items) {
      const d = derefPdfValue(objects, item, new Set());
      if (d?.kind === "name") names.push(d.value);
      else warnings.push(`${label} 条目不是名字，已跳过不猜`);
    }
    return names;
  };
  const permsRaw = catalog.entries.get("Perms");
  const perms = derefPdfValue(objects, permsRaw, new Set());
  if (perms?.kind === "dict") {
    permissionsRoot = { entryCount: perms.entries.size };
    if (permsRaw?.kind === "ref") permissionsRoot.objectNum = permsRaw.num;
    else if (permsRaw?.kind === "dict") permissionsRoot.inline = true;
    for (const [kind, rawSig] of perms.entries) {
      if (!["DocMDP", "UR", "UR3"].includes(kind)) {
        warnings.push(
          `Catalog /Perms 键 /${kind} 不是 DocMDP/UR/UR3，原样列不改写`);
      }
      const entry: PdfDocumentPermission = { kind };
      if (rawSig.kind === "dict") entry.inline = true;
      if (rawSig.kind === "ref") {
        entry.objectNum = rawSig.num;
        if (!objects.has(rawSig.num)) {
          warnings.push(
            `Catalog /Perms /${kind} 对象 ${rawSig.num} 不存在，权限未读`);
          permissions.push(entry);
          continue;
        }
      }
      const sig = derefPdfValue(objects, rawSig, new Set());
      if (sig?.kind !== "dict") {
        warnings.push(
          `Catalog /Perms /${kind} 不是签名字典或引用缺失，权限未读`);
        permissions.push(entry);
        continue;
      }
      const filter = derefPdfValue(objects, sig.entries.get("Filter"),
        new Set());
      if (filter?.kind === "name") entry.filter = filter.value;
      else if (sig.entries.has("Filter")) {
        warnings.push(`Catalog /Perms /${kind} /Filter 不是名字，已忽略不猜`);
      }
      const subFilter = derefPdfValue(objects,
        sig.entries.get("SubFilter"), new Set());
      if (subFilter?.kind === "name") entry.subFilter = subFilter.value;
      else if (sig.entries.has("SubFilter")) {
        warnings.push(
          `Catalog /Perms /${kind} /SubFilter 不是名字，已忽略不猜`);
      }
      const signer = strVal(sig.entries.get("Name"));
      if (signer !== undefined) entry.signerName = signer;
      else if (sig.entries.has("Name")) {
        warnings.push(
          `Catalog /Perms /${kind} /Name 形状不合，已忽略不猜`);
      }
      const sigCustom = customKeysOf(sig,
        ["Type", "Filter", "SubFilter", "Contents", "ByteRange",
          "Reference", "Name", "M", "Reason", "Location",
          "ContactInfo", "R", "Prop_Build", "Prop_AuthTime",
          "Prop_AuthType", "Cert", "Changes"],
        `Catalog /Perms /${kind} `);
      if (sigCustom) entry.customKeys = sigCustom;
      const refsRaw = sig.entries.get("Reference");
      const refs = derefPdfValue(objects, refsRaw, new Set());
      if (refs?.kind === "array") {
        if (refsRaw?.kind === "ref") entry.referenceObjectNum = refsRaw.num;
        entry.referenceEntryCount = refs.items.length;
        const refCustomKeys: string[] = [];
        const paramsCustomKeys: string[] = [];
        const methods: string[] = [];
        for (const item of refs.items) {
          const ref = derefPdfValue(objects, item, new Set());
          if (ref?.kind !== "dict") {
            warnings.push(
              `Catalog /Perms /${kind} /Reference 条目不是字典，已跳过`);
            continue;
          }
          const method = derefPdfValue(objects,
            ref.entries.get("TransformMethod"), new Set());
          if (method?.kind === "name") methods.push(method.value);
          else if (ref.entries.has("TransformMethod")) {
            warnings.push(
              `Catalog /Perms /${kind} /TransformMethod 不是名字，已忽略不猜`);
          }
          for (const k of customKeysOf(ref,
            ["Type", "TransformMethod", "TransformParams", "Data",
              "DigestMethod", "DigestValue", "DigestLocation"],
            `Catalog /Perms /${kind} /Reference 条目`) ?? []) {
            if (!refCustomKeys.includes(k)) refCustomKeys.push(k);
          }
          const params = derefPdfValue(objects,
            ref.entries.get("TransformParams"), new Set());
          if (params?.kind !== "dict") {
            if (ref.entries.has("TransformParams")) {
              warnings.push(
                `Catalog /Perms /${kind} /TransformParams 形状不合或引用缺失，变换参数未读`);
            }
            continue;
          }
          const version = derefPdfValue(objects, params.entries.get("V"),
            new Set());
          if (version?.kind === "name") entry.transformVersion = version.value;
          else if (params.entries.has("V")) {
            warnings.push(
              `Catalog /Perms /${kind} 变换参数 /V 不是名字，已忽略不猜`);
          }
          const level = derefPdfValue(objects, params.entries.get("P"),
            new Set());
          if (level?.kind === "number" && Number.isInteger(level.value)) {
            entry.docMdpLevel = level.value;
          } else if (params.entries.has("P")) {
            warnings.push(
              `Catalog /Perms /${kind} 变换参数 /P 不是整数，已忽略不猜`);
          }
          const msg = strVal(params.entries.get("Msg"));
          if (msg !== undefined) entry.message = msg;
          else if (params.entries.has("Msg")) {
            warnings.push(
              `Catalog /Perms /${kind} 变换参数 /Msg 形状不合，已忽略不猜`);
          }
          const allowedKeys = ["Document", "Form", "Annots", "Signature",
            "EmbeddedFiles", "EF", "TemplatePages"];
          const allowed: Record<string, string[]> = {};
          for (const key of allowedKeys) {
            const names = nameList(params.entries.get(key),
              `Catalog /Perms /${kind} 变换参数 /${key}`);
            if (names !== undefined) allowed[key] = names;
          }
          if (Object.keys(allowed).length) entry.allowed = allowed;
          const custom = boundedCustom(params.entries,
            new Set(["Type", "V", "P", "Msg", ...allowedKeys]),
            `Catalog /Perms /${kind} 变换参数`);
          if (custom) entry.custom = custom;
          for (const k of customKeysOf(params,
            ["Type", "V", "P", "Msg", ...allowedKeys],
            `Catalog /Perms /${kind} 变换参数`) ?? []) {
            if (!paramsCustomKeys.includes(k)) paramsCustomKeys.push(k);
          }
        }
        if (refCustomKeys.length) {
          entry.referenceCustomKeys = refCustomKeys.slice(0, 100);
        }
        if (paramsCustomKeys.length) {
          entry.transformParamsCustomKeys = paramsCustomKeys.slice(0, 100);
        }
        if (methods.length) entry.transformMethods = methods;
      } else if (sig.entries.has("Reference")) {
        warnings.push(refsRaw?.kind === "ref" && !objects.has(refsRaw.num)
          ? `Catalog /Perms /${kind} /Reference 引用缺失，变换未读`
          : `Catalog /Perms /${kind} /Reference 不是数组，变换未读`);
      }
      permissions.push(entry);
    }
  } else if (catalog.entries.has("Perms")) {
    warnings.push(permsRaw?.kind === "ref" && !objects.has(permsRaw.num)
      ? "Catalog /Perms 引用缺失，权限未读"
      : "Catalog /Perms 形状不合，权限未读");
  }
  let legalAttestations: PdfLegalAttestations | undefined;
  const legalRaw = catalog.entries.get("Legal");
  const legal = derefPdfValue(objects, legalRaw, new Set());
  if (legal?.kind === "dict") {
    const countKeys = ["JavaScriptActions", "LaunchActions",
      "MovieActions", "SoundActions", "HideAnnotationActions",
      "GoToRemoteActions", "AlternateImages", "ExternalStreams",
      "TrueTypeFonts", "ExternalRefXobjects", "ExternalOPIdicts",
      "NonEmbeddedFonts", "DevDepGS_OP", "DevDepGS_HT", "DevDepGS_TR",
      "DevDepGS_UCR", "DevDepGS_BG", "DevDepGS_FL", "Transparency",
      "Multimedia"];
    const counts: Record<string, number> = {};
    for (const key of countKeys) {
      const raw = legal.entries.get(key);
      if (raw === undefined) continue;
      const v = derefPdfValue(objects, raw, new Set());
      if (v?.kind === "number" && Number.isInteger(v.value)
        && v.value >= 0) counts[key] = v.value;
      else warnings.push(`Catalog /Legal /${key} 不是非负整数计数，已忽略不猜`);
    }
    const out: PdfLegalAttestations = {
      counts, entryCount: legal.entries.size,
    };
    if (legalRaw?.kind === "ref") out.objectNum = legalRaw.num;
    else if (legalRaw?.kind === "dict") out.inline = true;
    const attestation = strVal(legal.entries.get("Attestation"));
    if (attestation !== undefined) out.attestation = attestation;
    else if (legal.entries.has("Attestation")) {
      warnings.push("Catalog /Legal /Attestation 形状不合，已忽略不猜");
    }
    const custom = boundedCustom(legal.entries,
      new Set([...countKeys, "Attestation"]), "Catalog /Legal");
    if (custom) out.custom = custom;
    const legalCustomKeys = customKeysOf(legal,
      [...countKeys, "Attestation"], "Catalog /Legal ");
    if (legalCustomKeys) out.customKeys = legalCustomKeys;
    legalAttestations = out;
  } else if (catalog.entries.has("Legal")) {
    warnings.push(legalRaw?.kind === "ref" && !objects.has(legalRaw.num)
      ? "Catalog /Legal 引用缺失，法律声明未读"
      : "Catalog /Legal 形状不合，法律声明未读");
  }
  const reqsRaw = catalog.entries.get("Requirements");
  const reqs = derefPdfValue(objects, reqsRaw, new Set());
  if (reqs?.kind === "array") {
    requirementsRoot = { entryCount: reqs.items.length };
    if (reqsRaw?.kind === "ref") requirementsRoot.objectNum = reqsRaw.num;
    let reqTruncated = false;
    for (const item of reqs.items) {
      if (requirements.length >= PDF_REQUIREMENT_MAX_ENTRIES) {
        if (!reqTruncated) {
          warnings.push(
            `Catalog /Requirements 超过 ${PDF_REQUIREMENT_MAX_ENTRIES} 条，其余未列`);
          reqTruncated = true;
        }
        break;
      }
      const dict = derefPdfValue(objects, item, new Set());
      if (dict?.kind !== "dict") {
        warnings.push(
          "Catalog /Requirements 条目不是字典或引用缺失，已跳过");
        continue;
      }
      const entry: PdfReaderRequirement = {};
      if (item.kind === "ref") entry.objectNum = item.num;
      else if (item.kind === "dict") entry.inline = true;
      const type = derefPdfValue(objects, dict.entries.get("S"),
        new Set());
      if (type?.kind === "name") entry.type = type.value;
      else if (dict.entries.has("S")) {
        warnings.push("Catalog /Requirements 条目 /S 不是名字，类型不明不猜");
      }
      const version = derefPdfValue(objects, dict.entries.get("V"),
        new Set());
      if (version?.kind === "string" || version?.kind === "name"
        || version?.kind === "word") {
        entry.version = version.value.slice(0, PDF_CATALOG_MAX_TEXT);
      } else if (version?.kind === "number") {
        entry.version = String(version.value);
      } else if (dict.entries.has("V")) {
        warnings.push(
          "Catalog /Requirements 条目 /V 形状不合，已忽略不猜");
      }
      const rhRaw = dict.entries.get("RH");
      const rh = derefPdfValue(objects, rhRaw, new Set());
      if (rh?.kind === "array") {
        if (rhRaw?.kind === "ref") entry.handlersObjectNum = rhRaw.num;
        entry.handlerEntryCount = rh.items.length;
        const handlerCustomKeys: string[] = [];
        const handlers: string[] = [];
        for (const handlerItem of rh.items) {
          const handler = derefPdfValue(objects, handlerItem, new Set());
          if (handler?.kind !== "dict") {
            warnings.push(
              "Catalog /Requirements /RH 条目不是字典或引用缺失，已跳过");
            continue;
          }
          const handlerType = derefPdfValue(objects,
            handler.entries.get("S"), new Set());
          handlers.push(handlerType?.kind === "name"
            ? handlerType.value : "");
          if (handlerType?.kind !== "name" && handler.entries.has("S")) {
            warnings.push(
              "Catalog /Requirements /RH 条目 /S 不是名字，处理器不明不猜");
          }
          for (const k of customKeysOf(handler, ["Type", "S"],
            "Catalog /Requirements /RH 条目") ?? []) {
            if (!handlerCustomKeys.includes(k)) handlerCustomKeys.push(k);
          }
        }
        entry.handlers = handlers;
        if (handlerCustomKeys.length) {
          entry.handlerCustomKeys = handlerCustomKeys.slice(0, 100);
        }
      } else if (dict.entries.has("RH")) {
        warnings.push(rhRaw?.kind === "ref" && !objects.has(rhRaw.num)
          ? "Catalog /Requirements 条目 /RH 引用缺失，处理器未读"
          : "Catalog /Requirements 条目 /RH 不是数组，处理器未读");
      }
      if (dict.entries.has("A")) entry.hasAction = true;
      const custom = boundedCustom(dict.entries,
        new Set(["Type", "S", "V", "RH", "A"]),
        "Catalog /Requirements 条目");
      if (custom) entry.custom = custom;
      const reqCustomKeys = customKeysOf(dict,
        ["Type", "S", "V", "RH", "A"],
        "Catalog /Requirements 条目");
      if (reqCustomKeys) entry.customKeys = reqCustomKeys;
      requirements.push(entry);
    }
  } else if (catalog.entries.has("Requirements")) {
    warnings.push(reqsRaw?.kind === "ref" && !objects.has(reqsRaw.num)
      ? "Catalog /Requirements 引用缺失，阅读器要求未读"
      : "Catalog /Requirements 不是数组，阅读器要求未读");
  }
  // 第 250 批：Catalog /PieceInfo 应用私有数据、/SpiderInfo
  // 网页捕获（只列不导出私有内容、不抓取；POST 数据与
  // 请求头只报字数）。第 251 批页级 /PieceInfo 已在函数
  // 前部按页序读，内容集名字树在本段后读。
  catalogPieceInfoRoot = parsePieceInfo(objects,
    catalog.entries.get("PieceInfo"),
    "Catalog /PieceInfo", pieceInfo, PDF_PIECE_INFO_MAX_ENTRIES,
    undefined, warnings, pieceInfoStreamNums);
  let spiderInfo: PdfSpiderInfo | undefined;
  const spiderRaw = catalog.entries.get("SpiderInfo");
  const spider = derefPdfValue(objects, spiderRaw, new Set());
  if (spider?.kind === "dict") {
    const out: PdfSpiderInfo = { commands: [] };
    if (spiderRaw?.kind === "ref") out.objectNum = spiderRaw.num;
    else if (spiderRaw?.kind === "dict") out.inline = true;
    const version = derefPdfValue(objects, spider.entries.get("V"),
      new Set());
    if (version?.kind === "number") out.version = String(version.value);
    else if (spider.entries.has("V")) {
      warnings.push("Catalog /SpiderInfo /V 不是数字，版本不明不猜");
    }
    const commandsRaw = spider.entries.get("C");
    const commands = derefPdfValue(objects, commandsRaw, new Set());
    if (commands?.kind === "array") {
      if (commandsRaw?.kind === "ref") {
        out.commandsObjectNum = commandsRaw.num;
      } else if (commandsRaw?.kind === "array") {
        out.commandsInline = true;
      }
      out.commandCount = commands.items.length;
      let spiderTruncated = false;
      for (const item of commands.items) {
        if (out.commands.length >= PDF_SPIDER_MAX_COMMANDS) {
          if (!spiderTruncated) {
            warnings.push(
              `Catalog /SpiderInfo /C 超过 ${PDF_SPIDER_MAX_COMMANDS} 条命令，其余未列`);
            spiderTruncated = true;
          }
          break;
        }
        const entry: PdfWebCaptureCommand = {};
        if (item.kind === "dict") entry.inline = true;
        if (item.kind === "ref") {
          entry.objectNum = item.num;
          if (!objects.has(item.num)) {
            warnings.push(
              `Catalog /SpiderInfo /C 命令对象 ${item.num} 不存在，已跳过内容不猜`);
            out.commands.push(entry);
            continue;
          }
        }
        const dict = derefPdfValue(objects, item, new Set());
        if (dict?.kind !== "dict") {
          warnings.push(
            "Catalog /SpiderInfo /C 条目不是命令字典或引用缺失，已跳过");
          continue;
        }
        const url = strVal(dict.entries.get("URL"));
        if (url !== undefined) entry.url = url;
        else if (dict.entries.has("URL")) {
          warnings.push(
            "Catalog /SpiderInfo 命令 /URL 形状不合，已忽略不猜");
        }
        for (const [key, field] of [["L", "levels"], ["F", "flags"]] as const) {
          const raw = dict.entries.get(key);
          if (raw === undefined) continue;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "number" && Number.isInteger(v.value)
            && v.value >= 0) entry[field] = v.value;
          else {
            warnings.push(
              `Catalog /SpiderInfo 命令 /${key} 不是非负整数，已忽略不猜`);
          }
        }
        const contentType = strVal(dict.entries.get("CT"));
        if (contentType !== undefined) entry.contentType = contentType;
        else if (dict.entries.has("CT")) {
          warnings.push(
            "Catalog /SpiderInfo 命令 /CT 形状不合，已忽略不猜");
        }
        for (const [key, hasField, charsField] of [
          ["P", "hasPostData", "postDataChars"],
          ["H", "hasHeaders", "headersChars"],
        ] as const) {
          const raw = dict.entries.get(key);
          if (raw === undefined) continue;
          entry[hasField] = true;
          const v = derefPdfValue(objects, raw, new Set());
          if (v?.kind === "string" || v?.kind === "name") {
            entry[charsField] = v.value.length;
          } else {
            warnings.push(
              `Catalog /SpiderInfo 命令 /${key} 不是字符串，只标有无不导出`);
          }
        }
        const custom = boundedCustom(dict.entries,
          new Set(["URL", "L", "F", "P", "CT", "H"]),
          "Catalog /SpiderInfo 命令");
        if (custom) entry.custom = custom;
        const cmdCustomKeys = customKeysOf(dict,
          ["URL", "L", "F", "P", "CT", "H"],
          "Catalog /SpiderInfo 命令");
        if (cmdCustomKeys) entry.customKeys = cmdCustomKeys;
        out.commands.push(entry);
      }
    } else if (spider.entries.has("C")) {
      warnings.push(commandsRaw?.kind === "ref"
        && !objects.has(commandsRaw.num)
        ? "Catalog /SpiderInfo /C 引用缺失，抓取命令未读"
        : "Catalog /SpiderInfo /C 不是数组，抓取命令未读");
    }
    const custom = boundedCustom(spider.entries, new Set(["V", "C"]),
      "Catalog /SpiderInfo");
    if (custom) out.custom = custom;
    const spiderCustomKeys = customKeysOf(spider, ["V", "C"],
      "Catalog /SpiderInfo");
    if (spiderCustomKeys) out.customKeys = spiderCustomKeys;
    spiderInfo = out;
  } else if (catalog.entries.has("SpiderInfo")) {
    warnings.push(spiderRaw?.kind === "ref"
      && !objects.has(spiderRaw.num)
      ? "Catalog /SpiderInfo 引用缺失，网页捕获未读"
      : "Catalog /SpiderInfo 不是字典，网页捕获未读");
  }
  // 第 251 批：网页捕获内容集 /Names /IDS、/URLS 名字树
  // （只列不抓取不打开；/Names 非字典时两树都未读明示，
  // 但仅在 /Names 存在时报，避免与其它名字树重复噪音）。
  // 第 252 批：/Names /AP、/Templates、/Renditions 其余
  // 名字树同口径只列不应用，外观/媒体流排除正文。
  const namesRaw = catalog.entries.get("Names");
  const namesDict = derefPdfValue(objects, namesRaw, new Set());
  if (namesDict?.kind === "dict") {
    // 第 314 批：/Names 根字典（对象号/内嵌、原始名字
    // 树数与逐树根清单对照；未识别树只列名、嵌套流
    // 排除正文，只列不应用）。
    const knownNameTreeKeys = new Set(["Dests", "AP", "JavaScript",
      "Pages", "Templates", "IDS", "URLS", "EmbeddedFiles",
      "AlternatePresentations", "Renditions"]);
    namesRoot = { treeCount: namesDict.entries.size, trees: [] };
    if (namesRaw?.kind === "ref") namesRoot.objectNum = namesRaw.num;
    else namesRoot.inline = true;
    let seenTrees = 0;
    for (const [treeKey, treeRaw] of namesDict.entries) {
      seenTrees += 1;
      if (seenTrees > 100) {
        warnings.push(
          `Catalog /Names 名字树超过 100 棵，已截断列示（共 ${namesDict.entries.size} 棵）`);
        break;
      }
      const treeEntry: PdfNameTreeRootEntry = { key: treeKey };
      if (treeRaw.kind === "ref") treeEntry.objectNum = treeRaw.num;
      else treeEntry.inline = true;
      if (knownNameTreeKeys.has(treeKey)) treeEntry.known = true;
      namesRoot.trees.push(treeEntry);
    }
    const pageIndex = new Map(pageNums.map((num, i) => [num, i + 1]));
    webCaptureIds.push(...parseWebCaptureNameTree(objects,
      namesDict.entries.get("IDS"), "Catalog /Names /IDS",
      pageIndex, warnings));
    webCaptureUrls.push(...parseWebCaptureNameTree(objects,
      namesDict.entries.get("URLS"), "Catalog /Names /URLS",
      pageIndex, warnings));
    const state = { truncated: false };
    for (const { key, value } of collectNameTreePairs(objects,
      namesDict.entries.get("AP"), "Catalog /Names /AP", warnings)) {
      const entry: PdfNamedAppearance = { key };
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        const obj = objects.get(value.num);
        if (!obj) {
          warnings.push(
            `Catalog /Names /AP ${key} 对象 ${value.num} 不存在，外观未读`);
          namedAppearances.push(entry);
          continue;
        }
        if (obj.stream !== null) {
          entry.bytes = obj.stream.length;
          namedStreamNums.add(obj.num);
        }
      }
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind === "dict") {
        const subtype = boundedNameOrString(objects,
          dict.entries.get("Subtype"), "Catalog /Names /AP",
          warnings, state);
        if (subtype !== undefined) entry.subtype = subtype;
        const bbox = pdfNumberArray(objects, dict.entries.get("BBox"), 4);
        if (bbox) entry.bbox = bbox;
        else if (dict.entries.has("BBox")) {
          warnings.push(
            `Catalog /Names /AP ${key} /BBox 不是 4 个有限数，已忽略不猜`);
        }
        const matrix = pdfNumberArray(objects,
          dict.entries.get("Matrix"), 6);
        if (matrix) entry.matrix = matrix;
        else if (dict.entries.has("Matrix")) {
          warnings.push(
            `Catalog /Names /AP ${key} /Matrix 不是 6 个有限数，已忽略不猜`);
        }
      } else {
        entry.valueKind = dict?.kind ?? value.kind;
        warnings.push(
          `Catalog /Names /AP ${key} 不是外观字典，只列形态不猜`);
      }
      namedAppearances.push(entry);
    }
    for (const { key, value } of collectNameTreePairs(objects,
      namesDict.entries.get("Templates"), "Catalog /Names /Templates",
      warnings)) {
      const entry: PdfNamedTemplate = { key };
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        const page = pageIndex.get(value.num);
        if (page !== undefined) entry.page = page;
        if (!objects.has(value.num)) {
          warnings.push(
            `Catalog /Names /Templates ${key} 对象 ${value.num} 不存在，模板未读`);
          namedTemplates.push(entry);
          continue;
        }
      }
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind === "dict") {
        const type = boundedNameOrString(objects,
          dict.entries.get("Type"), "Catalog /Names /Templates",
          warnings, state);
        if (type !== undefined) entry.type = type;
      } else {
        entry.valueKind = dict?.kind ?? value.kind;
        warnings.push(
          `Catalog /Names /Templates ${key} 不是模板字典，只列形态不猜`);
      }
      namedTemplates.push(entry);
    }
    // 第 277 批：/Names /Pages 命名页（只列不跳转）与
    // 未识别名字树键（只列名不列值，上限 100）。
    for (const { key, value } of collectNameTreePairs(objects,
      namesDict.entries.get("Pages"), "Catalog /Names /Pages",
      warnings)) {
      const entry: PdfNamedPage = { key };
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        const page = pageIndex.get(value.num);
        if (page !== undefined) entry.page = page;
        if (!objects.has(value.num)) {
          warnings.push(
            `Catalog /Names /Pages ${key} 对象 ${value.num} 不存在，命名页未读`);
          namedPages.push(entry);
          continue;
        }
        if (page === undefined) {
          warnings.push(
            `Catalog /Names /Pages ${key} 对象 ${value.num} 不在页树内，页号未读不猜`);
        }
      }
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind === "dict") {
        const type = boundedNameOrString(objects,
          dict.entries.get("Type"), "Catalog /Names /Pages",
          warnings, state);
        if (type !== undefined) {
          entry.type = type;
          if (type !== "Page") {
            warnings.push(
              `Catalog /Names /Pages ${key} /Type 不是 Page（${type}），原样列不猜`);
          }
        }
      } else {
        entry.valueKind = dict?.kind ?? value.kind;
        warnings.push(
          `Catalog /Names /Pages ${key} 不是页字典，只列形态不猜`);
      }
      namedPages.push(entry);
    }
    const customTreeKeys = [...namesDict.entries.keys()]
      .filter((k) => !knownNameTreeKeys.has(k));
    if (customTreeKeys.length) {
      // 第 314 批：未识别名字树嵌套流排除正文抽取，
      // 只列名不列值（此前流字节可冒充页面文本）。
      for (const k of customTreeKeys) {
        collectPrivateStreams(objects, namesDict.entries.get(k), 0,
          new Set(), namedStreamNums);
      }
      if (customTreeKeys.length > 100) {
        warnings.push(
          `Catalog /Names 未识别名字树键超过 100 个，只列前 100 个`);
      }
      nameTreeCustomKeys = customTreeKeys.slice(0, 100);
    }
    for (const { key, value } of collectNameTreePairs(objects,
      namesDict.entries.get("Renditions"), "Catalog /Names /Renditions",
      warnings)) {
      const entry: PdfNamedRendition = { key };
      collectPrivateStreams(objects, value, 0, new Set(), namedStreamNums);
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        if (!objects.has(value.num)) {
          warnings.push(
            `Catalog /Names /Renditions ${key} 对象 ${value.num} 不存在，呈现未读`);
          namedRenditions.push(entry);
          continue;
        }
      }
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind === "dict") {
        const subtype = boundedNameOrString(objects,
          dict.entries.get("S"), "Catalog /Names /Renditions",
          warnings, state);
        if (subtype !== undefined) entry.subtype = subtype;
        const name = boundedNameOrString(objects,
          dict.entries.get("N"), "Catalog /Names /Renditions",
          warnings, state);
        if (name !== undefined) entry.name = name;
        if (dict.entries.has("C")) entry.hasMediaClip = true;
      } else {
        entry.valueKind = dict?.kind ?? value.kind;
        warnings.push(
          `Catalog /Names /Renditions ${key} 不是呈现字典，只列形态不猜`);
      }
      namedRenditions.push(entry);
    }
    // 第 253 批：/Names /AlternatePresentations 命名备选呈现
    // （只列不播放，嵌套流排除正文、内容不导出）。
    for (const { key, value } of collectNameTreePairs(objects,
      namesDict.entries.get("AlternatePresentations"),
      "Catalog /Names /AlternatePresentations", warnings)) {
      const entry: PdfAlternatePresentation = { key };
      collectPrivateStreams(objects, value, 0, new Set(), namedStreamNums);
      if (value.kind === "ref") {
        entry.objectNum = value.num;
        if (!objects.has(value.num)) {
          warnings.push(
            `Catalog /Names /AlternatePresentations ${key} 对象 ${value.num} 不存在，备选呈现未读`);
          alternatePresentations.push(entry);
          continue;
        }
      }
      const dict = derefPdfValue(objects, value, new Set());
      if (dict?.kind === "dict") {
        const type = boundedNameOrString(objects,
          dict.entries.get("Type"),
          "Catalog /Names /AlternatePresentations", warnings, state);
        if (type !== undefined) entry.type = type;
        const subtype = boundedNameOrString(objects,
          dict.entries.get("S"),
          "Catalog /Names /AlternatePresentations", warnings, state);
        if (subtype !== undefined) entry.subtype = subtype;
        const name = boundedNameOrString(objects,
          dict.entries.get("N"),
          "Catalog /Names /AlternatePresentations", warnings, state);
        if (name !== undefined) entry.name = name;
        if (dict.entries.has("PresSteps")) {
          entry.hasPresentationSteps = true;
        }
      } else {
        entry.valueKind = dict?.kind ?? value.kind;
        warnings.push(
          `Catalog /Names /AlternatePresentations ${key} 不是备选呈现字典，只列形态不猜`);
      }
      alternatePresentations.push(entry);
    }
  } else if (namesRaw?.kind === "ref" && !objects.has(namesRaw.num)) {
    warnings.push(
      `Catalog /Names 对象 ${namesRaw.num} 不存在，网页捕获内容集未读，其余名字树亦未读`);
  } else if (catalog.entries.has("Names")) {
    warnings.push(
      "Catalog /Names 不是字典，网页捕获内容集未读，其余名字树亦未读");
  }
  // 第 314 批：Catalog 旧式 /Dests 根字典（对象号/内嵌、
  // 原始条目数对照；引用缺失与形状不合分别明示，
  // 此前静默，只列不跳转，条目见命名目标清单）。
  const legacyDestsRaw = catalog.entries.get("Dests");
  if (legacyDestsRaw !== undefined) {
    const legacyDests = derefPdfValue(objects, legacyDestsRaw, new Set());
    if (legacyDests?.kind === "dict") {
      legacyDestsRoot = { entryCount: legacyDests.entries.size };
      if (legacyDestsRaw.kind === "ref") {
        legacyDestsRoot.objectNum = legacyDestsRaw.num;
      } else legacyDestsRoot.inline = true;
    } else if (legacyDestsRaw.kind === "ref"
      && !objects.has(legacyDestsRaw.num)) {
      warnings.push(
        `Catalog /Dests 对象 ${legacyDestsRaw.num} 不存在，旧式命名目标未读`);
    } else {
      warnings.push("Catalog /Dests 不是字典，旧式命名目标未读");
    }
  }
  return {
    ...(catalogVersion !== undefined ? { catalogVersion } : {}),
    ...(pageMode !== undefined ? { pageMode } : {}),
    ...(pageLayout !== undefined ? { pageLayout } : {}),
    ...(viewerPreferences !== undefined ? { viewerPreferences } : {}),
    ...(uriBase !== undefined ? { uriBase } : {}),
    ...(uriRoot !== undefined ? { uriRoot } : {}),
    ...(developerExtensions !== undefined ? { developerExtensions } : {}),
    ...(extensionsRoot !== undefined ? { extensionsRoot } : {}),
    ...(documentPartRoot !== undefined ? { documentPartRoot } : {}),
    ...(needsRendering !== undefined ? { needsRendering } : {}),
    outputIntents,
    ...(outputIntentsRoot !== undefined ? { outputIntentsRoot } : {}),
    threads,
    ...(threadsRoot !== undefined ? { threadsRoot } : {}),
    ...(collection !== undefined ? { collection } : {}),
    ...(documentSecurityStore !== undefined
      ? { documentSecurityStore } : {}),
    ...(permissionsRoot !== undefined ? { permissionsRoot } : {}),
    permissions,
    ...(legalAttestations !== undefined ? { legalAttestations } : {}),
    ...(requirementsRoot !== undefined ? { requirementsRoot } : {}),
    requirements,
    pieceInfo,
    pieceInfoRoots: [
      ...(catalogPieceInfoRoot ? [catalogPieceInfoRoot] : []),
      ...pagePieceInfoRoots,
    ],
    ...(spiderInfo !== undefined ? { spiderInfo } : {}),
    pagePieceInfo,
    webCaptureIds,
    webCaptureUrls,
    namedAppearances,
    namedTemplates,
    namedPages,
    ...(nameTreeCustomKeys !== undefined ? { nameTreeCustomKeys } : {}),
    ...(namesRoot !== undefined ? { namesRoot } : {}),
    ...(legacyDestsRoot !== undefined ? { legacyDestsRoot } : {}),
    ...(catalogRoot !== undefined ? { catalogRoot } : {}),
    ...(associatedFilesRoot !== undefined
      ? { associatedFilesRoot } : {}),
    ...(openActionRoot !== undefined ? { openActionRoot } : {}),
    ...(catalogAdditionalActionsRoot !== undefined
      ? { catalogAdditionalActionsRoot } : {}),
    ...(catalogCustomKeys !== undefined ? { catalogCustomKeys } : {}),
    namedRenditions,
    pageViewports,
    presentationSteps,
    alternatePresentations,
    pageDisplays,
    pageExtras,
    pageTreeNodes,
    pageContents,
    pageResources,
    pageAnnots,
    pageThumbs,
    pageProperties,
    containerProperties,
    namedStreamNums,
    profileStreamNums,
    dssStreamNums,
    pieceInfoStreamNums,
    warnings,
  };
}

/** 文件结构（第 255 批，只列不修复不重写）：头偏移/二进制
 *  注释/行首 %%EOF 与增量更新/startxref/trailer（收集侧
 *  最新段）/线性化字典（头后首个对象区内认 /Linearized，
 *  /L 与实际长度不一致明示，可能增量更新后未重线性化）。 */
function extractFileStructure(
  latin: string,
  fileBytes: number,
  headerOffset: number,
  collected: CollectedObjects,
  warnings: string[],
): PdfFileStructure {
  const headerLineEnd = latin.indexOf("\n", headerOffset);
  let binaryComment = false;
  if (headerLineEnd >= 0) {
    const nextEnd = latin.indexOf("\n", headerLineEnd + 1);
    const line = latin.slice(headerLineEnd + 1, nextEnd < 0 ? latin.length : nextEnd);
    if (line.startsWith("%")) {
      binaryComment = [...line].filter((c) => c.charCodeAt(0) > 127).length >= 4;
    }
  }
  const eofMarkers = [...latin.matchAll(/(?:^|[\r\n])%%EOF(?=[\r\n]|$)/g)].length;
  if (eofMarkers === 0) {
    warnings.push("未找到行首 %%EOF 标记，文件可能截断");
  }
  if (headerOffset > 0) {
    warnings.push(`%PDF- 头前有 ${headerOffset} 字节前缀（偏移按文件实际位置计）`);
  }
  const startxrefs = [...latin.matchAll(/startxref\s+(\d+)/g)];
  const out: PdfFileStructure = {
    fileBytes,
    headerOffset,
    binaryComment,
    eofMarkers,
    incrementalUpdates: Math.max(0, eofMarkers - 1),
    startxrefCount: startxrefs.length,
  };
  const last = startxrefs[startxrefs.length - 1];
  if (last) out.lastStartxref = Number(last[1]);
  if (collected.trailerSize !== undefined) out.trailerSize = collected.trailerSize;
  if (collected.trailerId !== undefined) out.trailerId = collected.trailerId;
  if (collected.rootObjectNum !== undefined) out.rootObjectNum = collected.rootObjectNum;
  if (collected.infoObjectNum !== undefined) out.infoObjectNum = collected.infoObjectNum;
  if (collected.prevOffset !== undefined) out.prevOffset = collected.prevOffset;
  if (collected.xrefStmOffset !== undefined) out.xrefStmOffset = collected.xrefStmOffset;
  if (collected.trailerCustomKeys !== undefined) {
    out.trailerCustomKeys = collected.trailerCustomKeys;
  }
  const headWindow = latin.slice(headerOffset, headerOffset + 8192);
  const linMatch = /\/Linearized\s+(\d+(?:\.\d+)?)/.exec(headWindow);
  if (linMatch) {
    const open = headWindow.lastIndexOf("<<", linMatch.index);
    const dict = open >= 0 ? balancedDict(headWindow, open) : null;
    if (!dict || !dict.includes("/Linearized")) {
      warnings.push("含 /Linearized 但字典形状不合，线性化信息未读");
    } else {
      const lin: PdfLinearization = { version: Number(linMatch[1]) };
      const declared = dictInt(dict, "L");
      if (declared !== undefined) {
        lin.declaredLength = declared;
        if (declared !== fileBytes) {
          warnings.push(
            `线性化字典 /L ${declared} 与文件实际长度 ${fileBytes} 不一致（可能增量更新后未重线性化）`);
        }
      }
      const hintRaw = /\/H\s*\[([^\]]*)\]/.exec(dict)?.[1];
      if (hintRaw !== undefined) {
        const nums = hintRaw.trim() ? hintRaw.trim().split(/\s+/).map(Number) : [];
        if ((nums.length === 2 || nums.length === 4)
          && nums.every((n) => Number.isSafeInteger(n) && n >= 0)) {
          lin.hintOffsets = nums;
        } else warnings.push("线性化字典 /H 形状不合（须 2 或 4 个非负整数），提示表位置未读");
      }
      const firstPageObject = dictInt(dict, "O");
      if (firstPageObject !== undefined) lin.firstPageObject = firstPageObject;
      const firstPageEnd = dictInt(dict, "E");
      if (firstPageEnd !== undefined) lin.firstPageEnd = firstPageEnd;
      const linPages = dictInt(dict, "N");
      if (linPages !== undefined) lin.pageCount = linPages;
      const mainXref = dictInt(dict, "T");
      if (mainXref !== undefined) lin.mainXrefOffset = mainXref;
      out.linearization = lin;
    }
  }
  return out;
}

/** 第 256 批：加密字典清单解析（只读列明、不试密码不
 *  解密）。/Encrypt 引用/内联字典都认；O/U/OE/UE/Perms
 *  只报字节数、密钥材料绝不导出；形状不合/引用缺失/
 *  超上限明示警告、相应字段缺省不猜。 */
function parseEncryption(
  objects: Map<number, PdfObject>,
  value: PdfValue,
): PdfEncryption {
  const warnings: string[] = [];
  const out: PdfEncryption = { cryptFilters: [], warnings };
  if (value.kind === "ref") out.objectNum = value.num;
  const dict = derefPdfValue(objects, value, new Set());
  if (dict?.kind !== "dict") {
    warnings.push(value.kind === "ref"
      ? `trailer /Encrypt 对象 ${value.num} 不存在或不是字典，加密参数未读`
      : "trailer /Encrypt 不是字典，加密参数未读");
    return out;
  }
  const nameOf = (key: string): string | undefined => {
    const v = derefPdfValue(objects, dict.entries.get(key), new Set());
    if (v === undefined) return undefined;
    if (v.kind === "name") return v.value;
    warnings.push(`加密字典 /${key} 不是名字，未读`);
    return undefined;
  };
  const intOf = (key: string): number | undefined => {
    const v = derefPdfValue(objects, dict.entries.get(key), new Set());
    if (v === undefined) return undefined;
    if (v.kind === "number" && Number.isInteger(v.value)) return v.value;
    warnings.push(`加密字典 /${key} 不是整数，未读`);
    return undefined;
  };
  const bytesOf = (key: string): number | undefined => {
    const v = derefPdfValue(objects, dict.entries.get(key), new Set());
    if (v === undefined) return undefined;
    // 字符串值按 latin1 字节串保留，length 即字节数。
    if (v.kind === "string") return v.value.length;
    warnings.push(`加密字典 /${key} 不是字符串，字节数未读`);
    return undefined;
  };
  const set = <K extends keyof PdfEncryption>(k: K, v: PdfEncryption[K] | undefined): void => {
    if (v !== undefined) out[k] = v;
  };
  set("filter", nameOf("Filter"));
  set("subFilter", nameOf("SubFilter"));
  set("version", intOf("V"));
  set("revision", intOf("R"));
  set("lengthBits", intOf("Length"));
  const p = intOf("P");
  if (p !== undefined) {
    out.permissionsRaw = p;
    const bit = (n: number): boolean => (p & (1 << (n - 1))) !== 0;
    out.permissions = {
      print: bit(3), modify: bit(4), copy: bit(5), annotate: bit(6),
      fillForms: bit(9), extractAccessibility: bit(10),
      assemble: bit(11), printHighQuality: bit(12),
    };
  }
  const encMeta = derefPdfValue(objects, dict.entries.get("EncryptMetadata"), new Set());
  if (encMeta !== undefined) {
    if (encMeta.kind === "word" && (encMeta.value === "true" || encMeta.value === "false")) {
      out.encryptMetadata = encMeta.value === "true";
    } else warnings.push("加密字典 /EncryptMetadata 不是布尔，未读");
  }
  set("streamFilter", nameOf("StmF"));
  set("stringFilter", nameOf("StrF"));
  set("embeddedFileFilter", nameOf("EFF"));
  set("ownerKeyBytes", bytesOf("O"));
  set("userKeyBytes", bytesOf("U"));
  set("ownerEncryptionKeyBytes", bytesOf("OE"));
  set("userEncryptionKeyBytes", bytesOf("UE"));
  set("permsBytes", bytesOf("Perms"));
  const cf = derefPdfValue(objects, dict.entries.get("CF"), new Set());
  if (cf !== undefined) {
    if (cf.kind !== "dict") warnings.push("加密字典 /CF 不是字典，密码过滤器未读");
    else {
      for (const [name, raw] of cf.entries) {
        if (out.cryptFilters.length >= 100) {
          warnings.push("密码过滤器超过 100 个，其余未读");
          break;
        }
        const entry: PdfCryptFilter = { name };
        const fd = derefPdfValue(objects, raw, new Set());
        if (fd?.kind !== "dict") {
          warnings.push(`密码过滤器 ${name} 不是字典，参数未读`);
        } else {
          const method = derefPdfValue(objects, fd.entries.get("CFM"), new Set());
          if (method?.kind === "name") entry.method = method.value;
          else if (method !== undefined) warnings.push(`密码过滤器 ${name} /CFM 不是名字，未读`);
          const len = derefPdfValue(objects, fd.entries.get("Length"), new Set());
          if (len?.kind === "number" && Number.isInteger(len.value) && len.value >= 0) {
            entry.lengthBytes = len.value;
          } else if (len !== undefined) warnings.push(`密码过滤器 ${name} /Length 不是非负整数，未读`);
          const auth = derefPdfValue(objects, fd.entries.get("AuthEvent"), new Set());
          if (auth?.kind === "name") entry.authEvent = auth.value;
          else if (auth !== undefined) warnings.push(`密码过滤器 ${name} /AuthEvent 不是名字，未读`);
          const recipients = derefPdfValue(objects, fd.entries.get("Recipients"), new Set());
          if (recipients?.kind === "array") entry.recipients = recipients.items.length;
          else if (recipients !== undefined) warnings.push(`密码过滤器 ${name} /Recipients 不是数组，未读`);
        }
        out.cryptFilters.push(entry);
      }
    }
  }
  return out;
}

/** 加密摘要串（第 256 批：拒绝错误信息附带，只含参数
 *  名/数值，不含密钥材料）。 */
function encryptionSummary(enc: PdfEncryption): string {
  const parts: string[] = [];
  if (enc.filter) parts.push(`Filter=${enc.filter}`);
  if (enc.subFilter) parts.push(`SubFilter=${enc.subFilter}`);
  if (enc.version !== undefined) parts.push(`V=${enc.version}`);
  if (enc.revision !== undefined) parts.push(`R=${enc.revision}`);
  if (enc.lengthBits !== undefined) parts.push(`Length=${enc.lengthBits} 位`);
  if (enc.permissionsRaw !== undefined) parts.push(`P=${enc.permissionsRaw}`);
  if (enc.streamFilter) parts.push(`StmF=${enc.streamFilter}`);
  if (enc.stringFilter) parts.push(`StrF=${enc.stringFilter}`);
  return parts.length ? `（${parts.join("，")}；只列参数不解密）` : "（加密参数未读；不解密）";
}

/** 只读列明 PDF 加密字典（第 256 批）：未加密返回 null；
 *  非 PDF/超限明示抛错。不试密码、不解密、密钥材料
 *  只报字节数绝不导出。 */
export function describePdfEncryption(buf: Buffer): PdfEncryption | null {
  if (buf.length > PDF_TEXT_MAX_BYTES) throw new Error(`PDF ${buf.length} 字节，超过上限 ${PDF_TEXT_MAX_BYTES}`);
  const latin = buf.toString("latin1");
  if (!/%PDF-\d+\.\d+/.test(latin.slice(0, 1024))) {
    throw new Error("不是 PDF 文件（缺 %PDF- 头）");
  }
  const collected = collectPdfObjects(latin);
  if (collected.encryptValue === undefined) return null;
  return parseEncryption(collected.objects, collected.encryptValue);
}

export function extractPdfText(buf: Buffer): PdfTextResult {
  if (buf.length > PDF_TEXT_MAX_BYTES) throw new Error(`PDF ${buf.length} 字节，超过上限 ${PDF_TEXT_MAX_BYTES}`);
  const latin = buf.toString("latin1");
  // 文件头可在前 1024 字节内（第 194 批：加前缀的平移文件）。
  const head = /%PDF-(\d+\.\d+)/.exec(latin.slice(0, 1024));
  if (!head) throw new Error("不是 PDF 文件（缺 %PDF- 头）");
  const warnings: string[] = [];
  const collected = collectPdfObjects(latin);
  // 第 256 批：只认最新 trailer /Encrypt（正文提及不算），
  // 加密仍明示拒绝，错误信息带参数摘要（不含密钥材料）。
  if (collected.encryptValue !== undefined) {
    const enc = parseEncryption(collected.objects, collected.encryptValue);
    throw new Error(`PDF 已加密，不支持提取文本层${encryptionSummary(enc)}`);
  }
  const { objects } = collected;
  warnings.push(...collected.warnings);
  // 第 255 批：文件结构（头偏移/%%EOF/增量更新/trailer/
  // 线性化，只列不修复不重写）。
  const fileStructure = extractFileStructure(
    latin, buf.length, head.index, collected, warnings);
  if (collected.objectStreamFailures > 0) {
    warnings.push(`${collected.objectStreamFailures} 个压缩对象流未能解析（形状/过滤器/上限不合），其中对象未展开`);
  }
  const dicts = [...objects.values()].map((o) => o.dict);
  const { fontCmaps, cmapCount, fontDifferences } = buildFontCmaps(objects);
  if (dicts.some((d) => /\/ToUnicode\b/.test(d)) && fontCmaps.size === 0) {
    warnings.push("含 ToUnicode CMap 但未能定位字体名映射，自定义编码文本可能乱码");
  }
  if (dicts.some((d) => /\/Differences\b/.test(d)) && fontDifferences.size === 0) {
    warnings.push("含 /Differences 编码但未能定位字体名映射，自定义编码文本可能乱码");
  }
  let pageCount = dicts.filter((d) => /\/Type\s*\/Page(?![a-zA-Z])/.test(d)).length;
  if (pageCount === 0) {
    for (const d of dicts) {
      const count = /\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/.exec(d)?.[1];
      if (count) { pageCount = Number(count); break; }
    }
    if (pageCount === 0) warnings.push("页数未能从结构确认，pageCount=0 不代表无页");
  }
  const streams: PdfTextStream[] = [];
  const stats = { unmapped: 0, breaks: 0, columns: 0, tables: 0, borderlessTables: 0 };
  let text = "";
  let truncated = false;
  let streamCount = 0;
  // 第 193 批：内容流只读选中对象（xref 权威时被删/被取代的旧
  // 内容流不冒充现行；ObjStm/XRef 流不是内容流）。流数据已在
  // 收集时按 FlateDecode 解压，未压缩流为原文。
  // 第 204 批：页树顺序优先，未被页树引用的流按文件位置附后明示。
  const pageOrder = pageTreeContentOrder(objects);
  warnings.push(...pageOrder.warnings);
  // 第 246 批：Catalog 文档设置/输出意图/文章线索（只列不
  // 应用不跟随）；ICC profile 流不是页面文本，排除正文抽取。
  // 第 247 批：/Collection 作品集与 /DSS 安全存储（只列/
  // 只计数不导出）；DSS 证书等流同样排除正文抽取。
  // 第 250/251 批：Catalog/页级 /PieceInfo 私有流同样排除
  // 正文抽取；网页捕获内容集 IDS/URLS 只列不抓取。
  // 第 252 批：/Names AP/Renditions 外观与媒体流排除正文；
  // Templates 与页级 /VP、/PresSteps 只列不应用。
  const catalogResult = extractCatalogSettings(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  warnings.push(...catalogResult.warnings);
  // 第 222 批：内嵌附件清单（只列不导出）；附件流不是页面
  // 文本，从正文抽取排除（内容含 Tj 字样也不冒充文本层）。
  // 第 223 批：FileAttachment 批注附件按页序并入同一清单。
  const attachmentResult = extractAttachments(
    objects, pageOrder.pageNums, catalogResult.collection?.schema ?? []);
  warnings.push(...attachmentResult.warnings);
  // 第 233 批：字体清单（只列不导出）；字体文件/ToUnicode/
  // CharProcs 流不是页面文本，从正文抽取排除。
  const fontResult = extractFonts(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  warnings.push(...fontResult.warnings);
  // 第 261 批：图形资源清单（只列不应用）；图案/ICC/
  // 查找表/函数等嵌套流不是页面文本，从正文抽取排除。
  const graphicResult = extractGraphicResources(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  warnings.push(...graphicResult.warnings);
  // 第 262 批：Form XObject 清单（只列不渲染；Form 流
  // 文本抽取口径不变，不因列清单而排除）。
  const formXObjectResult = extractFormXObjects(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  warnings.push(...formXObjectResult.warnings);
  // 第 300 批：其余 XObject 清单（PS/未知/缺子类型，
  // 只列不执行）；其流不是页面文本，从正文抽取排除。
  const otherXObjectResult = extractOtherXObjects(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  warnings.push(...otherXObjectResult.warnings);
  // 第 228 批：图片清单（只列不导出）；图片流不是页面文本，
  // 从正文抽取排除（字节含 Tj 字样也不冒充文本层）。
  const imageResult = extractImages(
    objects, pageOrder.pageNums, pageOrder.pageAncestors,
    pageOrder.pageNums.length === 0
      ? [...objects.values()]
        .filter((o) => o.stream !== null
          && !/\/Type\s*\/(?:ObjStm|XRef)\b/.test(o.dict)
          && !/\/Subtype\s*\/Image(?![a-zA-Z])/.test(o.dict)
          && !attachmentResult.embeddedStreamNums.has(o.num)
          && !fontResult.fontStreamNums.has(o.num)
          && !graphicResult.graphicStreamNums.has(o.num)
          && !catalogResult.profileStreamNums.has(o.num)
          && !catalogResult.dssStreamNums.has(o.num)
          && !catalogResult.pieceInfoStreamNums.has(o.num)
          && !catalogResult.namedStreamNums.has(o.num)
          && !otherXObjectResult.otherStreamNums.has(o.num))
        .sort((a, b) => a.pos - b.pos)
      : []);
  warnings.push(...imageResult.warnings);
  // 第 214 批：书签大纲（目标页按页树顺序换算）。
  const outlineResult = extractOutline(objects, pageOrder.pageNums);
  warnings.push(...outlineResult.warnings);
  // 第 216 批：页批注（链接目标页复用命名目标表）；
  // 第 230 批：批注外观流不是页面正文，从正文抽取排除；
  // 第 263 批：批注媒体流（声音/3D/海报/剪辑与资产内嵌
  // 文件）同样排除，字节含 Tj 字样也不冒充文本层。
  const annotationResult = extractAnnotations(objects, pageOrder.pageNums, outlineResult.named);
  warnings.push(...annotationResult.warnings);
  // 第 217 批：AcroForm 表单字段（只读）；第 218/219 批含 XFA
  // datasets+template。第 289 批字段树节点未识别键的嵌套流
  // 不是页面文本，从正文抽取排除。
  const formResult = extractFormFields(objects, pageOrder.pageNums);
  warnings.push(...formResult.warnings);
  // 第 238 批：数字签名清单（只列不验证，/Contents 不导出）。
  const signatureResult = extractSignatures(objects, pageOrder.pageNums, buf.length);
  warnings.push(...signatureResult.warnings);
  // 第 239 批：动作与文档级 JavaScript 清单（只列不执行）；
  // 第 301 批动作细节与未识别键，脚本/嵌套流排除正文。
  const actionResult = extractActions(objects, pageOrder.pageNums, outlineResult.named);
  warnings.push(...actionResult.warnings);
  // 第 240 批：图层清单（只列不切换）；第 241 批 OCMD
  // 成员关系 /VE·/P 求值与 /OC marked-content 显隐。
  // 第 308 批根字典未识别键的嵌套流不是页面文本，
  // 从正文抽取排除。
  const layerResult = extractLayers(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  warnings.push(...layerResult.warnings);
  // 第 244 批：标记 PDF 结构树（只列不改阅读顺序）。
  const structureResult = extractStructure(objects, pageOrder.pageNums);
  warnings.push(...structureResult.warnings);
  // 第 221 批：文档元数据（Info 全字段 + XMP 分开列）；
  // 第 303 批来源清单，XMP 流与未读/未识别键嵌套流
  // 不是页面文本，从正文抽取排除（警告顺序不变）。
  const metadataResult = extractDocumentMetadata(objects, collected.infoRef);
  warnings.push(...metadataResult.warnings);
  // 第 227/304 批：每页几何与页码标签区间（只读）；
  // 区间/节点未识别键的嵌套流不是页面文本，排除正文
  // 抽取（警告仍在原位置并入，顺序不变）。
  const pageInfoResult = extractPageInfos(
    objects, pageOrder.pageNums, pageOrder.pageAncestors);
  // 第 290 批：MarkInfo/StructTreeRoot 未识别键的嵌套流
  // 不是页面文本，从正文抽取排除（allStreams 在结构树
  // 解析后组装，警告顺序不变）。
  const allStreams = [...objects.values()]
    .filter((o) => o.stream !== null && !/\/Type\s*\/(?:ObjStm|XRef)\b/.test(o.dict)
      && !attachmentResult.embeddedStreamNums.has(o.num)
      && !imageResult.imageStreamNums.has(o.num)
      && !annotationResult.appearanceStreamNums.has(o.num)
      && !annotationResult.mediaStreamNums.has(o.num)
      && !fontResult.fontStreamNums.has(o.num)
      && !graphicResult.graphicStreamNums.has(o.num)
      && !catalogResult.profileStreamNums.has(o.num)
      && !catalogResult.dssStreamNums.has(o.num)
      && !catalogResult.pieceInfoStreamNums.has(o.num)
      && !catalogResult.namedStreamNums.has(o.num)
      && !formResult.formStreamNums.has(o.num)
      && !structureResult.structureStreamNums.has(o.num)
      && !actionResult.actionStreamNums.has(o.num)
      && !metadataResult.metadataStreamNums.has(o.num)
      && !pageInfoResult.labelStreamNums.has(o.num)
      && !layerResult.layerStreamNums.has(o.num)
      && !otherXObjectResult.otherStreamNums.has(o.num))
    .sort((a, b) => a.pos - b.pos);
  warnings.push(...pageInfoResult.warnings);
  const referenced = new Set(pageOrder.order.map((o) => o.num));
  const unreferenced = pageOrder.order.length > 0
    ? allStreams.filter((o) => !referenced.has(o.num))
    : [];
  if (unreferenced.length > 0) {
    warnings.push(`${unreferenced.length} 个流未被页树引用，已按文件位置附在页序文本之后`);
  }
  // 第 213 批：同页多流合并为一条逻辑流抽取；未引用/无页树逐流。
  const units: PdfObject[][] = pageOrder.order.length > 0
    ? [...pageOrder.pages, ...unreferenced.map((o) => [o])]
    : allStreams.map((o) => [o]);
  const mergedPageContentStreams = pageOrder.pages.filter((g) => g.length > 1).length;
  for (const unit of units) {
    streamCount += unit.length;
    if (streamCount > PDF_TEXT_MAX_STREAMS) throw new Error(`PDF 流超过上限 ${PDF_TEXT_MAX_STREAMS}`);
    // 第 229 批：内嵌图 BI…EI 数据剥离后再抽文本。
    const content = stripInlineImages(
      unit.map((o) => o.stream as string).join("\n"));
    if (!/\b(?:Tj|TJ)\b|\)\s*(?:'|")/.test(content)) continue;
    const streamText = extractStreamText(content, fontCmaps, fontDifferences, stats);
    if (!streamText.trim()) continue;
    streams.push({ index: streams.length, text: streamText });
    if (text.length + streamText.length > PDF_TEXT_MAX_CHARS) {
      text += streamText.slice(0, PDF_TEXT_MAX_CHARS - text.length);
      truncated = true;
      warnings.push(`文本超过 ${PDF_TEXT_MAX_CHARS} 字已截断`);
      break;
    }
    text += (text && !text.endsWith("\n") ? "\n" : "") + streamText;
  }
  if (stats.unmapped > 0) {
    warnings.push(`${stats.unmapped} 串未能按 ToUnicode/Differences 映射解码已跳过（不返回乱码）`);
  }
  const hasTextLayer = text.trim().length > 0;
  if (!hasTextLayer) warnings.push("无文本层（扫描/图片型 PDF）：需要 OCR，本批未接 OCR");
  const result: PdfTextResult = {
    version: head[1] as string,
    pageCount,
    hasTextLayer,
    needsOcr: !hasTextLayer,
    text,
    truncated,
    streams,
    toUnicodeCmaps: cmapCount,
    differencesEncodings: fontDifferences.size,
    objectStreams: collected.objectStreams,
    compressedObjects: collected.compressedObjects,
    objectStreamFailures: collected.objectStreamFailures,
    xrefSections: collected.xrefSections,
    xrefEntries: collected.xrefEntries,
    xrefFreeEntries: collected.xrefFreeEntries,
    xrefMismatches: collected.xrefMismatches,
    xrefOffsetShift: collected.xrefOffsetShift,
    xrefRecoveredEntries: collected.xrefRecoveredEntries,
    xrefSectionDetails: collected.xrefSectionDetails,
    layoutLineBreaks: stats.breaks,
    layoutColumns: stats.columns,
    pageOrderedStreams: pageOrder.order.length,
    mergedPageContentStreams,
    layoutTables: stats.tables,
    layoutBorderlessTables: stats.borderlessTables,
    outline: outlineResult.outline,
    ...(outlineResult.outlineRoot !== undefined
      ? { outlineRoot: outlineResult.outlineRoot } : {}),
    namedDestinations: outlineResult.namedDestinations,
    namedDestinationEntries: outlineResult.namedDestinationEntries,
    annotations: annotationResult.annotations,
    formFields: formResult.formFields,
    formFieldNodes: formResult.formFieldNodes,
    ...(formResult.acroForm !== undefined ? { acroForm: formResult.acroForm } : {}),
    xfaFields: formResult.xfaFields,
    xfaTemplateFields: formResult.xfaTemplateFields,
    xfaScripts: formResult.xfaScripts,
    xfaSubforms: formResult.xfaSubforms,
    xfaPackets: formResult.xfaPackets,
    metadata: metadataResult.metadata,
    metadataSources: metadataResult.metadataSources,
    attachments: attachmentResult.attachments,
    pages: pageInfoResult.pages,
    pageLabelRanges: pageInfoResult.pageLabelRanges,
    ...(pageInfoResult.pageLabelsRoot !== undefined
      ? { pageLabelsRoot: pageInfoResult.pageLabelsRoot } : {}),
    pageLabelNodes: pageInfoResult.pageLabelNodes,
    images: imageResult.images,
    fonts: fontResult.fonts,
    graphicResources: graphicResult.graphicResources,
    formXObjects: formXObjectResult.formXObjects,
    otherXObjects: otherXObjectResult.otherXObjects,
    signatures: signatureResult.signatures,
    ...(signatureResult.sigFlags !== undefined
      ? { acroFormSigFlags: signatureResult.sigFlags } : {}),
    actions: actionResult.actions,
    layers: layerResult.layers,
    ...(layerResult.baseState !== undefined
      ? { layerBaseState: layerResult.baseState } : {}),
    ...(layerResult.autoStates !== undefined
      ? { layerAutoStates: layerResult.autoStates } : {}),
    ...(layerResult.alternateConfigs !== undefined
      ? { layerAlternateConfigs: layerResult.alternateConfigs } : {}),
    ...(layerResult.configs !== undefined
      ? { layerConfigs: layerResult.configs } : {}),
    ...(layerResult.root !== undefined
      ? { layerRoot: layerResult.root } : {}),
    layerMemberships: layerResult.memberships,
    layerMarkedContent: layerResult.markedContent,
    markedContentSegments: layerResult.segments,
    structure: structureResult.structure,
    ...(structureResult.marked !== undefined
      ? { marked: structureResult.marked } : {}),
    ...(structureResult.documentLang !== undefined
      ? { documentLang: structureResult.documentLang } : {}),
    ...(structureResult.markInfo !== undefined
      ? { markInfo: structureResult.markInfo } : {}),
    ...(structureResult.structureRoot !== undefined
      ? { structureRoot: structureResult.structureRoot } : {}),
    ...(structureResult.roleMap !== undefined
      ? { structureRoleMap: structureResult.roleMap } : {}),
    ...(structureResult.classMap !== undefined
      ? { structureClassMap: structureResult.classMap } : {}),
    structureParentTree: structureResult.parentTree,
    ...(structureResult.parentTreeNextKey !== undefined
      ? { structureParentTreeNextKey: structureResult.parentTreeNextKey } : {}),
    structureIdTree: structureResult.idTree,
    ...(catalogResult.catalogVersion !== undefined
      ? { catalogVersion: catalogResult.catalogVersion } : {}),
    ...(catalogResult.pageMode !== undefined
      ? { pageMode: catalogResult.pageMode } : {}),
    ...(catalogResult.pageLayout !== undefined
      ? { pageLayout: catalogResult.pageLayout } : {}),
    ...(catalogResult.viewerPreferences !== undefined
      ? { viewerPreferences: catalogResult.viewerPreferences } : {}),
    ...(catalogResult.uriBase !== undefined
      ? { uriBase: catalogResult.uriBase } : {}),
    ...(catalogResult.uriRoot !== undefined
      ? { uriRoot: catalogResult.uriRoot } : {}),
    ...(catalogResult.developerExtensions !== undefined
      ? { developerExtensions: catalogResult.developerExtensions } : {}),
    ...(catalogResult.extensionsRoot !== undefined
      ? { extensionsRoot: catalogResult.extensionsRoot } : {}),
    ...(catalogResult.documentPartRoot !== undefined
      ? { documentPartRoot: catalogResult.documentPartRoot } : {}),
    ...(catalogResult.needsRendering !== undefined
      ? { needsRendering: catalogResult.needsRendering } : {}),
    outputIntents: catalogResult.outputIntents,
    ...(catalogResult.outputIntentsRoot !== undefined
      ? { outputIntentsRoot: catalogResult.outputIntentsRoot } : {}),
    threads: catalogResult.threads,
    ...(catalogResult.threadsRoot !== undefined
      ? { threadsRoot: catalogResult.threadsRoot } : {}),
    ...(catalogResult.collection !== undefined
      ? { collection: catalogResult.collection } : {}),
    ...(catalogResult.documentSecurityStore !== undefined
      ? { documentSecurityStore: catalogResult.documentSecurityStore } : {}),
    ...(catalogResult.permissionsRoot !== undefined
      ? { permissionsRoot: catalogResult.permissionsRoot } : {}),
    permissions: catalogResult.permissions,
    ...(catalogResult.legalAttestations !== undefined
      ? { legalAttestations: catalogResult.legalAttestations } : {}),
    ...(catalogResult.requirementsRoot !== undefined
      ? { requirementsRoot: catalogResult.requirementsRoot } : {}),
    requirements: catalogResult.requirements,
    pieceInfo: catalogResult.pieceInfo,
    pieceInfoRoots: catalogResult.pieceInfoRoots,
    ...(catalogResult.spiderInfo !== undefined
      ? { spiderInfo: catalogResult.spiderInfo } : {}),
    pagePieceInfo: catalogResult.pagePieceInfo,
    webCaptureIds: catalogResult.webCaptureIds,
    webCaptureUrls: catalogResult.webCaptureUrls,
    namedAppearances: catalogResult.namedAppearances,
    namedTemplates: catalogResult.namedTemplates,
    namedPages: catalogResult.namedPages,
    ...(catalogResult.nameTreeCustomKeys !== undefined
      ? { nameTreeCustomKeys: catalogResult.nameTreeCustomKeys } : {}),
    ...(catalogResult.namesRoot !== undefined
      ? { namesRoot: catalogResult.namesRoot } : {}),
    ...(catalogResult.legacyDestsRoot !== undefined
      ? { legacyDestsRoot: catalogResult.legacyDestsRoot } : {}),
    ...(catalogResult.catalogRoot !== undefined
      ? { catalogRoot: catalogResult.catalogRoot } : {}),
    ...(catalogResult.associatedFilesRoot !== undefined
      ? { associatedFilesRoot: catalogResult.associatedFilesRoot } : {}),
    ...(catalogResult.openActionRoot !== undefined
      ? { openActionRoot: catalogResult.openActionRoot } : {}),
    ...(catalogResult.catalogAdditionalActionsRoot !== undefined
      ? { catalogAdditionalActionsRoot:
          catalogResult.catalogAdditionalActionsRoot } : {}),
    ...(catalogResult.catalogCustomKeys !== undefined
      ? { catalogCustomKeys: catalogResult.catalogCustomKeys } : {}),
    namedRenditions: catalogResult.namedRenditions,
    pageViewports: catalogResult.pageViewports,
    presentationSteps: catalogResult.presentationSteps,
    alternatePresentations: catalogResult.alternatePresentations,
    pageDisplays: catalogResult.pageDisplays,
    pageExtras: catalogResult.pageExtras,
    pageTreeNodes: catalogResult.pageTreeNodes,
    pageContents: catalogResult.pageContents,
    pageResources: catalogResult.pageResources,
    pageAnnots: catalogResult.pageAnnots,
    pageThumbs: catalogResult.pageThumbs,
    pageProperties: catalogResult.pageProperties,
    containerProperties: catalogResult.containerProperties,
    fileStructure,
    objectInventory: collected.inventory,
    warnings,
  };
  const title = infoField(objects, "Title", collected.infoRef);
  const author = infoField(objects, "Author", collected.infoRef);
  if (title) result.title = title;
  if (author) result.author = author;
  return result;
}
