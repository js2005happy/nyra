# 成品级办公套件直出（缺口 23）

Genspark AI Slides/Sheets/Docs 与 Manus 的核心卖点是“交成品”：直出可继续
编辑的真 PPTX/XLSX/DOCX，而不是一段文字或一页截图。Nyra 的做法：三个
确定性写出器（纯 TS 手写最小 OOXML，不引重型原生依赖、不引 zip 库），
产出的文件用 Office/WPS 打开能直接编辑；附事实核查（每个数字须有来源，
与证据链同口径）——别家的成品只管“能打开”，Nyra 管“打开了能验证”。

## 用法

```bash
# 先把结构化内容写成 JSON，再导出（内容 JSON 见下一节）
nyra export --format docx --from 内容.json --out out/报告.docx
nyra export --format xlsx --from 内容.json --out out/数据.xlsx
nyra export --format pptx --from 内容.json --out out/路演.pptx
```

也可以在任务里让 agent 直接调 `export_office` 工具（参数与内容 JSON
同结构），写文件照常过审批与独立审查层。

内容 JSON 结构：

```json
{
  "format": "docx",
  "title": "季度总结",
  "blocks": [
    { "kind": "heading", "level": 1, "text": "概览", "source": "证据A" },
    { "kind": "paragraph", "text": "收入 100 万元，增长 20%。", "source": "证据A" },
    { "kind": "bullets", "items": [{ "text": "续费率 95%。", "source": "证据B" }] },
    { "kind": "table", "table": {
      "headers": [{ "value": "指标" }, { "value": "数值" }],
      "rows": [[{ "value": "收入" }, { "value": 100, "source": "证据A" }]]
    } },
    { "kind": "image", "image": "chart.png", "caption": "趋势图" }
  ]
}
```

XLSX 用 `sheets` 代替 `blocks`：

```json
{
  "format": "xlsx",
  "title": "销售表",
  "sheets": [{
    "name": "销售",
    "headers": [{ "value": "产品" }, { "value": "金额" }, { "value": "占比" }],
    "rows": [
      [{ "value": "A" }, { "value": 1000, "format": "currency", "source": "财报" }, { "value": 0.25, "format": "percent", "source": "财报" }],
      [{ "value": "合计" }, { "value": 3000, "formula": "SUM(B2:B2)", "source": "财报" }, { "value": 0.75, "format": "percent", "source": "财报" }]
    ]
  }]
}
```

单元格字段：`value`（字符串或数字）；`source`（来源标注，见事实核查）；
`format`（数值格式：`text` / `number` / `currency` / `percent` / `date`，
`date` 的值写 `YYYY-MM-DD`，写出时转 Excel 日期序列）；`formula`（Excel
公式，如 `SUM(B2:B3)`，`value` 当缓存值）。

PPTX 图片：`images` 里给 `name` 与图片字节 base64（只认 PNG/JPEG，按文件
头识别，不看扩展名）；`blocks` 里用 `{ "kind": "image", "image": "chart.png",
"caption": "趋势图" }` 引用。图片在 PPTX 里占单独一页。

## 三种格式的支持范围

| 能力 | DOCX | XLSX | PPTX |
| --- | --- | --- | --- |
| 标题/段落/列表 | 是 | — | 是（标题页 + 要点页） |
| 表格 | 是（表头加粗 + 灰底） | 是（多表） | 是（表格页） |
| 公式 | — | 是（`formula` + 缓存值） | — |
| 数值格式 | — | currency / percent / date / 常规 | — |
| 图片 | 否（只留一行 `[图片：…]` 文字说明） | — | 是（图片页，按原比例缩放） |
| 事实核查小节 | 文末“事实核查”一节 | 另附“核查”表 | 文末“事实核查”一页 |

写出器用 stored（不压缩）方式写 zip：文件仍是合法 zip，Office 能正常
打开；条目原样存放，测试可直接读回校验。不引 jszip/fflate 等依赖（仓库
此前零 zip 依赖）。

## 事实核查：标“未核实”，不拒绝写出

文件里的每一个数字与断言须能回溯到证据：段落/条目/单元格的 `source`
字段就是来源（证据编号、文件名或链接）。写出前跑一遍核查：

- 有来源的数字 = 已核实；无来源的数字 = 未核实。
- 未核实的数字在正文里标“未核实”：DOCX/PPTX 在段落、条目、单元格文本
  后追加 `（未核实）`；XLSX 里字符串格同样追加，**数值格保持数值类型
  不变**（改成文本就没法求和了），未核实项另附一张“核查”表逐项列出
  （位置、值、状态）。
- DOCX/PPTX 文末另附“事实核查”一节/一页（共几项数字、几项已核实、
  几项未核实）；全部有来源时写“全部数字均有来源”，XLSX 则不附核查表。
- 核查结论进工具返回与 `office_exported` 事件（格式、字节数、已核实/
  未核实数、文件 SHA-256 前 12 位指纹），也进时间线（`nyra timeline`
  能看到）。

为什么是“标”而不是“拒绝写出”：拒绝会让“先出草稿再补来源”的正常流程
走不通；标出来既不拦事、也不让没来源的数字蒙混过关。想关掉正文里的标
记（只留核查小节与事件），在 `config.json` 的 `office` 一节把
`mark_unverified` 设为 `false`。

不计入核查的数字：四位年份（1900–2099，如 2026 年）与 `date` 格式的
日期格（`YYYY-MM-DD`）——它们是时间标注，不是事实断言。

## 审批与路径

- `export_office` 是写操作：进 `MUTATING_TOOLS`、`HOOKED_TOOLS`、
  `SESSION_FILE_TOOLS` 与 `DEFAULT_REVIEWED_TOOLS`，照常走审批与独立
  审查层；队列/定时任务里不自动放行。写前拍影子快照（可 `/restore` 恢复）。
- 路径只允许在工作区内（复用 `workspaceWritePath` 的 containment 与受
  保护路径守卫）；`../` 逃逸直接拒绝。
- 远端后端（`ctx.backend`）不支持导出二进制办公文件，直接报错，请在
  本地运行。
- 单个文件默认上限 10MB（`office.max_bytes`），超了拒绝写出；落盘 0600。

## 已知局限

- 产出的文件未在真 Office/WPS 里打开验证过，只在解析器层面验过
  （zip 结构 + 核心 XML + 条目集合）；复杂版式（母版、图表、动画、
  页眉页脚、批注）本批不支持。
- PPTX 只有一种空白版式：标题页 + 要点页 + 表格页 + 图片页，没有设计
  模板；DOCX 没有页眉页脚。
- XLSX 新建导出只写公式文本与缓存值；已有文件的公式可用
  `evaluateXlsxBuffer` 本地重算子集（见下），不是 Excel 全兼容。
- Windows/macOS 真机未验证。

## 改现有文件（第 131/141 批，core 先行）

`src/officeEdit.ts` 补上“打开现有文件 → 定点改 → 另存新版 →
重读复核”：zip 读取（stored/deflate、CRC 复核、有界、穿越
拒绝），DOCX 段落读取与段落内跨 run 文本替换（第 166 批：
新文本进首个命中 run 保留其格式、中间 run 清空、末 run 留
后缀，跨段落不替换明示报错），XLSX 表/单元格读取（含 sharedStrings 与
公式缓存）与单元格改值/新增（原公式格改值会丢公式，结果里
明示）。另存绝不覆盖原件、目标已存在拒绝，写后重读复核改动
落地且原件哈希未变。未改部件（样式/图表/批注等）字节原样
保留。第 141 批扩 PPTX：按放映顺序读各页段落文本，定点
替换（可限页码），同口径另存复核；第 166 批 PPTX 同样
支持段落内跨 run 替换，并读演讲者备注（slide rels 的
notesSlide，`slides[].notes`，inspect 只读面同步展示）、
`inNotes: true` 定点改备注（无备注明示报错）。第 167 批扩
DOCX 页眉/页脚/批注：document rels 类型定位（外部/逃出
`word/`/不存在不猜，无 rels 退回 `word/headerN.xml` 等惯例
命名），inspect 带 `headers`/`footers`/`comments`（批注含
id/作者/日期），inspect 只读面同步展示；`DocxReplace.scope`
可选 `headers`/`footers`/`comments`/`all`（默认只改正文，
无对应部件明示报错），另存复核覆盖各范围（含 PPTX 备注）。
第 168 批扩 DOCX 修订痕迹：inspect 带 `revisions` 清单
（正文+页眉/页脚/批注的内容级 `w:ins`/`w:del`，含嵌套逐条、
id/作者/日期/文本），inspect 只读面同步展示；
`resolveDocxRevisionsBuffer` 接受/拒绝（可按作者过滤、嵌套
逐层递归、拒绝删除时 `w:delText` 转回 `w:t`），段落标记等
自闭合修订标记不处理并计数明示，无可处理修订明示报错；
`editOfficeFile` 新增 `docx-revisions` 另存复核（新文件无
残留目标修订、原件哈希未变）。第 169 批扩 DOCX 脚注/尾注：
document rels 类型定位（同口径不猜，无 rels 退回
`word/footnotes.xml`/`word/endnotes.xml`），inspect 带
`footnotes`/`endnotes`（逐条 id/type/段落，分隔线等特殊注
如实列出），inspect 只读面同步展示；`DocxReplace.scope`
新增 `footnotes`/`endnotes`（`all` 一并覆盖），脚注/尾注内
修订进 `revisions` 清单且接受/拒绝一并处理，另存复核覆盖
脚注/尾注范围。第 170 批扩 PPTX 母版/版式：inspect 带
`masters` 清单（`ppt/slideMasters/slideMasterN.xml` 与
`ppt/slideLayouts/slideLayoutN.xml` 数值序、逐部件段落），
inspect 只读面同步展示；`PptxReplace.scope` 可选
`masters`/`layouts`/`all`（默认只改正文、notes 同 inNotes；
母版/版式不可限页码、无该部件明示报错、与 inNotes 冲突
明示报错），另存复核覆盖各范围。第 171 批扩图表数据：
inspect 带 `charts` 清单（`word/xl/ppt` 下 `charts/chartN.xml`
数值序，逐系列名/类别/数值缓存，缺位明示），inspect 只读面
同步展示；`editChartBuffer` 定点改系列名/类别/数值缓存点
（系列可按序号或名、点位不存在明示报错不新增），
`editOfficeFile` 新增 `chart-data` 另存复核。只改缓存，
不改数据源引用（`c:f`）与嵌入工作簿，Office 里刷新数据
可能被源数据覆盖，结果 detail 明示。第 172 批扩格式/移动
修订：`revisions` 清单新增移出/移入（`w:moveFrom`/
`w:moveTo`，同删除/插入口径、范围标记随处理移除）与格式
修订（`rPrChange`/`pPrChange`/`sectPrChange`/`tblPrChange`/
`trPrChange`/`tcPrChange`/`tblGridChange`，接受删变更元素
保留现属性、拒绝整段父属性换回旧快照、无快照删父属性、
快照形状不对明示报错），作者过滤同口径，inspect 只读面
标签同步。第 175 批扩单元格修订：`revisions` 清单新增
单元格插入/删除/合并（tcPr 内 `w:cellIns`/`w:cellDel`/
`w:cellMerge`，含所在格文本），接受插入/拒绝删除/合并只删
标记留格、拒绝插入/接受删除整格移除（嵌套表格取最近一层
`w:tc`，格内其余修订随整格移除不计数）；合并拒绝只删标记，
gridSpan/vMerge 合并结构不还原、结果 detail 明示；作者过滤
同口径，inspect 只读面标签同步。第 176 批扩样式/编号：
document rels 类型定位 `styles`/`numbering` 部件（同口径
不猜，无 rels 退回 `word/styles.xml`/`word/numbering.xml`），
inspect 带 `styles`（styleId/type/name/basedOn/default，
latentStyles 潜在样式不冒充已定义）与 `numbering`
（abstractNum 定义级数、num 实例引用）清单，inspect 只读面
同步展示；样式/编号部件内的内容/格式修订进 `revisions`
清单且接受/拒绝一并处理，另存复核覆盖。第 177 批扩
样式/编号定义定点编辑（`editDocxDefinitionsBuffer` /
`editOfficeFile` 的 `docx-definitions`）：样式改名与
basedOn 改/移除（目标须已存在、自引用与 basedOn 成环
拒绝、缺 name/basedOn 子元素按 schema 序补上）、编号级别
`numFmt`/`lvlText`/`start` 定点改、编号实例重映射
`abstractNumId`（目标须已存在）；定义不存在/重复/无改动
字段明示报错，不新增样式或编号定义，另存复核逐项核对。
第 178 批扩属性定点编辑：样式 `rPr` 粗/斜（false 显式关）/
字号半磅/字色与 `pPr` 对齐/段前段后/左右缩进/首行与悬挂
（互斥，给一个移除另一个），编号级别 `lvlJc`/`suff` 与
`pPr` 左缩进/悬挂/num 制表位（其余制表位保留）；属性
`null` 移除该字段、未点名属性原样保留、缺容器按 schema
序补上，非法值（字号/颜色/对齐词表/twips 范围）明示报错，
另存复核逐项核对属性落地。第 179 批扩字体/下划线/行距与
编号级别 `rPr`：样式 `rFonts` 四属性（ascii/hAnsi/eastAsia/
cs，逐属性改/移除、hint 等未点名属性保留）、`u` 下划线
（词表校验）、`spacing` 行距 `line`/`lineRule`
（auto/exact/atLeast）；编号级别 `rPr` 粗/斜/字号/字色/字体
与样式同口径共用写入助手，缺 `rPr` 容器按 schema 序补在
`pPr` 之后；非法字体名/下划线/行距明示报错，另存复核逐项
核对。第 180 批扩删除线/上下标/字符间距与段落边框底纹：
样式与编号级别 `rPr` 增 `strike`/`dstrike`（false 显式关）、
`vertAlign` 上下标（superscript/subscript/baseline 词表）、
`spacing` 字符间距（1/20 磅可负）；样式 `pPr` 增 `shd`
底纹填充色与 `pBdr` 四边边框（样式词表/粗细 1/8 磅/颜色/
距离逐字段改，`insideH`/`insideV` 等未点名子元素保留，
字段全移除不留空边框）；非法值明示报错，另存复核逐项核对。
第 181 批扩大写/突出显示/文字效果与段落分页控制：样式与
编号级别 `rPr` 增 `caps`/`smallCaps`/`outline`/`shadow`/
`emboss`/`imprint` 开关（false 显式关、null 移除）、
`highlight` 突出显示与 `effect` 文字动画效果（词表校验）；
样式 `pPr` 增 `keepNext`/`keepLines`/`pageBreakBefore`/
`widowControl` 分页控制开关；非法值明示报错，另存复核逐项核对。
第 182 批扩隐藏/语言/东亚版式与段落大纲级别/文本方向：
样式与编号级别 `rPr` 增 `vanish`/`webHidden` 隐藏与 `rtl`
从右到左开关（false 显式关、null 移除）、`lang` 语言三属性
（val/eastAsia/bidi，如 zh-CN，逐属性改/移除、标记形状校验）、
`eastAsianLayout` 东亚版式（combine 合并字符/combineBrackets
合并括号词表/vert 竖排，逐属性改/移除）；样式 `pPr` 增
`outlineLvl` 大纲级别（0..9）与 `bidi` 段落从右到左开关；
非法值明示报错，另存复核逐项核对。第 183 批扩字符缩放/
位置偏移/着重号与段落文本对齐/制表位：样式与编号级别
`rPr` 增 `w` 字符缩放百分比（1..600）、`position` 位置偏移
半磅（可负）、`em` 着重号（none/dot/comma/circle/underDot
词表）；样式 `pPr` 增 `textAlignment` 文本垂直对齐
（auto/top/center/baseline/bottom 词表）与 `tabs` 制表位
整表替换（`tabStops` 数组按位置升序写入、对齐/前导符词表
校验、位置重复拒绝，null 或空数组移除全部制表位）；
非法值明示报错，另存复核逐项核对。第 184 批扩字距调整/
合字/数字形式与段落自动间距/避头尾：样式与编号级别
`rPr` 增 `kern` 字距调整阈值半磅（0..3276）与 w14 扩展
`ligatures` 合字（none/standard/…/all 词表）、`numForm`
数字形式（default/lining/oldStyle）、`numSpacing` 数字
间距（default/proportional/tabular）、
`contextualAlternates` 上下文替代开关，写入 w14 元素时
部件根元素缺 `xmlns:w14`/`xmlns:mc`/`mc:Ignorable="w14"`
声明会自动补上（已有 Ignorable 追加不覆盖，只移除不补）；
样式 `pPr` 增 `autoSpaceDE`/`autoSpaceDN` 中西文与中文
数字自动间距、`kinsoku` 避头尾、`overflowPunct` 标点
溢出、`topLinePunct` 行首标点压缩开关（false 显式关、
null 移除）；非法值明示报错，另存复核逐项核对。第 185 批
扩风格集/字符变体与段落对齐网格/断字控制：样式与编号
级别 `rPr` 增 w14 `stylisticSets` 风格集（OpenType
ss01..ss20 编号数组 1..20、去重升序写入，空数组拒绝、
null 移除）；样式 `pPr` 增 `snapToGrid` 对齐文档网格、
`adjustRightInd` 自动调整右缩进、`suppressAutoHyphens`
抑制自动断字、`wordWrap` 允许西文在词中间换行开关
（false 显式关、null 移除）；非法值明示报错，另存复核
逐项核对。第 186 批扩免拼写检查/特殊隐藏/文字适配宽度
与段落同样式间距/镜像缩进/抑制重叠：样式与编号级别
`rPr` 增 `noProof` 免拼写检查、`specVanish` 特殊隐藏开关
与 `fitTextTwips` 文字适配宽度（`w:fitText` 的 `w:val`
twips 0..31680，已有 `w:id` 保留，null 移除）；样式 `pPr`
增 `contextualSpacing` 同样式段落间不加间距、
`mirrorIndents` 镜像缩进、`suppressOverlap` 抑制文本框
重叠开关（false 显式关、null 移除）；非法值明示报错，
另存复核逐项核对。第 187 批扩复杂文种/公式标记与段落
抑制行号/文本框：样式与编号级别 `rPr` 增 `boldCs`/
`italicCs`/`fontSizeCsHalfPoints` 复杂文种粗/斜/字号
（`w:bCs`/`w:iCs`/`w:szCs`）、`complexScript` 复杂文种
标记（`w:cs`）、`oMath` 公式标记（false 显式关、null
移除）；样式 `pPr` 增 `suppressLineNumbers` 抑制行号
开关与 `framePr` 文本框逐属性（dropCap/lines/wrap/
vAnchor/hAnchor/x/y/xAlign/yAlign/宽高/heightRule/
hSpace/vSpace/anchorLock，词表与范围校验、未点名属性
保留、属性全空不留空元素，null 整段移除、空对象拒绝）；
非法值明示报错，另存复核逐项核对。第 188 批扩字符样式
引用/字符边框/字符底纹与段落编号引用/节属性：样式与
编号级别 `rPr` 增 `runStyle` 字符样式引用（`w:rStyle`，
null 移除）、字符边框 `charBorderStyle`/
`charBorderSizeEighths`/`charBorderColor`/
`charBorderSpace`（`w:bdr` 逐属性改、null 移除该属性）、
`charShadingFill` 字符底纹（`w:shd`，null 移除）；样式
`pPr` 增 `numPr` 编号引用（ilvl 0..8/numId，0 表示取消
编号，逐字段 null 移除、整表 null 移除、空对象拒绝）与
`sectPr` 节属性（type/页面宽高/方向/七边距/分栏数与栏
距/titlePg 逐字段改，未点名字段与页眉页脚引用保留，
字段全空不留空元素，null 整段移除、空对象拒绝）；非法
值明示报错，另存复核逐项核对。第 189 批扩段落样式引用/
网页块/条件格式与字符对齐网格：样式 `pPr` 增
`paragraphStyle` 段落样式引用（`w:pStyle`，排 pPr 首位、
null 移除）、`divId` 网页块标识（`w:divId` 整数
0..2147483647，null 移除）、`cnfStyle` 条件格式位掩码
（`w:cnfStyle` 12 位 0/1，null 移除）；样式与编号级别
`rPr` 增 `charSnapToGrid` 字符对齐文档网格
（`w:snapToGrid`，false 显式关、null 移除）；非法值明示
报错，另存复核逐项核对。第 190 批扩表格/单元格样式属性：
样式增 `tblPr`（`w:tblPr`：宽度与类型/对齐/缩进/单元格
间距/布局/底纹/六边边框/单元格边距/带状行列/方向/重叠/
`tblLook` 外观六开关且 `w:val` 位掩码同步、未点名位保留/
标题/说明逐字段改，null 移除该字段、整表 null 移除）与
`tcPr`（`w:tcPr`：宽度与类型/跨列/底纹/六边边框/边距/
垂直对齐/不换行/适配文字/隐藏标记/文字方向逐字段改，
null 移除该字段、整表 null 移除）；未点名字段与边框
start/end 等其余边保留，缺容器按 schema 序补在 pPr/rPr
之后，非法值明示报错，另存复核逐项核对。第 191 批扩表格行
与条件表格样式：样式增 `trPr`（`w:trPr`：行高与规则
auto/atLeast/exact/不跨页断行/重复标题行/隐藏行/对齐/
单元格间距/行首行尾跳格逐字段改，null 移除该字段、整表
null 移除，未点名的 cnfStyle/divId/wBefore/wAfter 等保留）
与 `tblStylePr`（`w:tblStylePr` 按 type 定位：wholeTable/
band1Horz/band2Horz/band1Vert/band2Vert/firstRow/lastRow/
firstCol/lastCol/neCell/nwCell/seCell/swCell，改其 pPr
对齐、rPr 粗斜字号字色与嵌套 tblPr/trPr/tcPr 子段；该
type 不存在新建一段追加样式末尾，`remove=true` 移除整段
（不存在明示报错、与改字段互斥），同 type 重复段拒绝猜改，
改后段内为空整段移除不留空壳，其余 type 段原样保留）；
样式级子段编辑只动 tblStylePr 之前的部分，不误改条件段内
同名 pPr/rPr/tblPr/trPr/tcPr，非法值明示报错，另存复核
逐项核对。
新叶模块 `src/pdfText.ts` 提取 PDF 文本层
（内容流 Tj/TJ/十六进制/转义、页数、标题/作者），无文本层
明示 `needsOcr`（OCR 未接，不假装能读扫描件），加密 PDF
拒绝（第 256 批起只认最新 trailer `/Encrypt`，正文提及
不算；拒绝错误带加密参数摘要）。第 173 批接 ToUnicode CMap：解析抽到叶模块
`src/pdfCmap.ts`（knowledge 共用并再导出保旧路径），按
Resources 字体名→字体对象→`/ToUnicode` 定位映射、内容流
`Tf` 跟踪当前字体，十六进制/字面量串按 CMap 解码
（`toUnicodeCmaps` 报解析数）；映射不到且非 ASCII 的串跳过
计数明示、不返回乱码，无字体名映射明示警告。第 174 批接
`/Differences` 自定义编码：字体 `/Encoding` 内联 dict 或引用
对象里的 Differences 数组（码→字形名），字形名按
uniXXXX/uXXXXX/单字/常用名表解 Unicode（第 203 批扩表：
Latin-1/拉丁扩展字母、标点符号、数学符号与希腊全表，并认
「_」连接组分的合字名如 f_f_i，组分认不出整名不猜；第
340 批再扩表：Latin Extended-A 其余字母（带帽/长音/短音/
鼻音符/逗号下加/划线字母）、罗马尼亚逗号下加、货币/分数/
数学集合与逻辑符号，认不出仍占码跳过不猜；第
206 批认 ZapfDingbats 编号名 a1..a206，按 Adobe ITC Zapf
Dingbats Glyph List 全表 201 条，a80/a113–a116 表中无此名
不猜），
ToUnicode 优先，
未知字形名占码跳过计数不回退 ASCII 冒充，坏数组（码越界等）
不猜；结果带 `differencesEncodings` 数，无字体名映射明示
警告。第 192 批接压缩对象流 `/ObjStm`：字体/Resources/页/
信息等非流对象压进 ObjStm 时展开后与普通对象同口径参与
字体映射、页数与标题/作者（只认对象 dict，不认内容流同名
字面量；标题认字面量与十六进制 UTF-16BE）；结果带
`objectStreams`/`compressedObjects`/`objectStreamFailures`
计数，形状/过滤器（只认无过滤或 FlateDecode）/上限
（单流 10000、全文 20000）不合整流不展开并明示警告，
同号对象按文件位置后到者胜，ObjStm/XRef 流不冒充内容流。
第 193 批接 xref 表/流权威定位：解析 `startxref` 链
（xref 表、xref 流含 PNG/TIFF predictor、`/Prev` 链、混合
文件 `/XRefStm` 补充），按条目选现行对象——type1 认偏移处
出现、type2 认指定 ObjStm 展开、free 与未登记对象排除，
增量更新后被删/被取代的旧内容流、旧页、旧标题不冒充现行；
trailer `/Info` 定位标题/作者。结果带
`xrefSections`/`xrefEntries`/`xrefFreeEntries`/
`xrefMismatches` 计数；xref 缺失走旧扫描口径，首段坏或条目
全对不上回退全文件扫描并明示警告，链旧段坏明示可能漏读。
第 194 批接 xref 偏移整体平移修复：文件被加前缀/截断拼接
后 startxref 与条目偏移整体错位同一字节数时，按候选段位置
与 startxref 的差、或条目偏移与实际出现位置的差投票推平移
量，平移后新增对上 ≥2 条或全部对上才采用（单条巧合不猜），
结果带 `xrefOffsetShift` 明示平移量，free 删除等权威口径
修复后照常生效；文件头认前 1024 字节内的 `%PDF-`。
第 212 批接 xref 非整体错位修复：文件中间插入/删除字节后
插入点前条目仍对、之后同差值错位时，要求已有条目按登记
偏移对上作锚点，错位条目按实际唯一出现位置与登记偏移之差
分组，同差值 ≥2 条才整组修复（对象号/世代精确、全文只
出现一次，多出现可能是被取代旧版不猜；单条错位/各差不同
不猜），ObjStm 本体修复后其 type2 压缩对象随之定位，
结果带 `xrefRecoveredEntries` 明示，free/未登记口径不变。
第 195 批接文本版面行重建（基础）：跟踪 Td/TD/Tm/T 星/TL/BT
行位置近似与字号，移动先记 pending 分隔、下一段文本前才落
（纵向移位或 Tm 的 y 变化超过半个字号判换行，同行大横向
间隔判空格，小间隔碎片粘连，`'`/`"` 换行在文本之前，
BT 块默认另起一行、随后 Tm 同 y 改判；连续移动折叠、不产生
首尾空行），结果带 `layoutLineBreaks` 明示插入换行数。
第 196 批接双栏阅读顺序重排：双栏版面按行交错绘制（左1
右1 左2 右2…）时，片段 x 起点聚成两簇（簇间间隔 ≥60pt
或 5 倍字号、簇内散布 ≤48）、两栏 y 范围重叠且各 ≥3 行、
绘制顺序在两栏间交错切换 ≥3 次、栏内 y 单调下行，证据足
才按左栏自上而下再右栏重排，结果带 `layoutColumns=2`
明示；单栏、已是栏序绘制、每栏不足 3 行、位置未知时不猜、
维持绘制顺序。两列表格与双栏几何难区分，行数多时可能按
栏重排。
第 197 批把分栏重排泛化到 2–4 栏：x 起点按大间隔切簇，
每簇同双栏口径（≥3 片段、散布 ≤48 且小于相邻间隔、≥3 行、
栏内 y 单调下行），相邻栏 y 范围须重叠，绘制交错切换
≥2×栏数−1 次才逐栏自上而下重排，结果带 `layoutColumns`
为栏数明示；任一簇证据不足/相邻栏 y 不重叠（上下分段）
不猜、维持绘制顺序。第 201 批放宽到 5–6 栏，但门槛更高：
每栏 ≥4 片段且 ≥4 行（2–4 栏仍 ≥3）。第 208 批再放宽到
7–8 栏，门槛再抬一档：每栏 ≥5 片段且 ≥5 行。第 210 批
再放宽到 9–10 栏，门槛再抬一档：每栏 ≥6 片段且 ≥6 行。
第 211 批再放宽到 11–12 栏，门槛再抬一档：每栏 ≥7 片段
且 ≥7 行。第 338 批再放宽到 13–16 栏，门槛再抬：13–14 栏
每栏 ≥8 片段且 ≥8 行、15–16 栏每栏 ≥9 片段且 ≥9 行。
第 339 批再放宽到 17–20 栏，门槛再抬：17–18 栏每栏
≥10 片段且 ≥10 行、19–20 栏每栏 ≥11 片段且 ≥11 行，
21 栏以上/任一栏不足不猜。跨页栏续排未做。
第 198 批接带框线表格行列重建：多列表格与多栏几何难区分，
以描边线段（`m`/`l` 直线与 `re` 矩形）为强证据——横线
≥3 条不同 y、竖线 ≥2 条不同 x 围出网格（列数 1–8）、横竖
线互覆盖时，优先于分栏重排，网格内文本片段按 y 聚类成
行、竖线分界定列，输出制表符分隔行（空格保留、同格多
片段空格拼接），结果带 `layoutTables` 明示；只有外框
不猜。第 199 批接混排页：网格外文本整段在网格上方
（标题）或下方（脚注）时按行聚类拼在表前/表后。第
202 批接侧边栏：与网格纵向重叠的侧边文本须成栏
（同侧 ≥2 片段、≥2 行、x 散布 ≤48、与网格间隔
≥12，左栏估宽不侵入网格）才按左栏→表→右栏拼，
单个侧注/贴边/散布过大仍不猜。第 200 批接无框线
表格：连续 ≥4 行同 y 多片段、x 起点聚成 2–8 个紧簇
（簇内散布 ≤12）、每行片段分属不同列、填充率 ≥70%
且每列出现于 ≥60% 行、至少半数行占满全部列、单元
格文本 ≤64 字时按行制表符重建（空位保留，表前/表后
单片段行作标题/脚注），结果带 `layoutBorderlessTables`
明示；长文本栏、列散布大、填充稀疏不猜。第 207 批接三行
无框线表格：恰 3 行唯一多片段行段、≥3 列、每行满格、
列散布 ≤4、单元格 ≤32 字、至少一列 ≥2 格纯数值才认
（全文本三栏维持分栏），2 列/缺格/散布大/长单元格/
无数值列/多段候选仍不猜。第 209 批接两行无框线表格：
恰 2 行（表头+1 行数据）唯一多片段行段、≥4 列、每行
满格、列散布 ≤2、单元格 ≤24 字、首行无纯数值格且次行
≥2 格纯数值才认，3 列/缺格/散布大/长单元格/首行带
数值/次行数值不足仍不猜。
第 204 批接页树顺序：内容流不再按文件位置拼（对象顺序与
页序无关，增量更新/生成器乱序会跨页串行），沿
Catalog→`/Pages`→`/Kids` 递归到页、按 `/Contents` 引用序
（单引用或数组）排流，同一流被多页引用按引用次数出现，
结果带 `pageOrderedStreams` 明示；未被页树引用的流按文件
位置附在页序文本之后并警告，无可用页树回退文件位置，
页树成环/超深 32/引用缺失明示跳过不猜。第 213 批接同页
多流合并：`/Contents` 数组按规范是一条逻辑流，此前逐流
抽取、片段拆在两条流里的分栏/表格证据被切开无法重建；
现同页流内容按引用序拼接再抽取（图形状态跨流延续，
`streams` 一页一项），结果带 `mergedPageContentStreams`
明示合并页数，`inspect pdf` 摘要同步；无页树/未引用流
仍逐流，跨页栏续排仍不做（页间顺序即阅读顺序）。
第 214 批接书签大纲：沿 Catalog→`/Outlines`→`/First`
遍历（`/Next` 同级、`/First` 子级），结果带 `outline`
（标题/层级/折叠标记，标题认字面量/UTF-16BE 十六进制/
间接字符串对象）；目标页认 `/Dest` 或 `/A` GoTo 的
`/D` 首元素页引用、按页树顺序换算（1 起），引用不在
页树时不猜页号；成环/超深 32/超 1000 条/引用缺失
明示截断，`inspect pdf` 展示大纲段。第 215 批接命名
目标解析：Catalog→`/Names`→`/Dests` 名字树（`/Names`
键值对 + `/Kids` 子节点递归）与旧式 Catalog `/Dests`
字典都认（名字树优先、同名先到者胜，上限 10000 条、
成环/引用缺失明示），大纲名字/字符串目标（名字 `#xx`
转义解码）查表换算，目标值认数组（页引用或 0 起页号）/
字典 `/D`/间接引用逐层解，自引用/越界/查不到不猜；
结果带 `namedDestinations` 计数，`inspect pdf` 同步。
第 259 批补大纲条目细节与目标视图：条目带对象号、
`/Count` 原值、`/C` RGB 颜色、`/F` 样式（italic/bold
与未知位原样保留）、`/SE` 关联结构元素对象号、`/A`
动作类型；名字/字符串目标保留原名（解析不到也不猜页），
显式目标列视图（XYZ/Fit/FitH/FitV/FitR/FitB/FitBH/
FitBV，未知视图原样列）与合规参数（数或 null）；只列
不应用不执行，GoTo 以外动作不换算本地目标页，`/Dest`
与 `/A` 并存时目标按 `/Dest` 列并明示，形状不合警告
不猜，`inspect pdf` 大纲段同步展示。
第 260 批补命名目标清单：此前命名目标只计数，现结果带
`namedDestinationEntries` 逐条列名、来源（名字树/旧式
`/Dests`，同名名字树优先）、目标值对象号、换算目标页、
别名指向、视图与合规参数（与大纲目标同口径校验）；
无大纲也照列，只列不应用，解析不到/成环/形状不合明示
警告、页号缺省不猜，名超 500 字截断展示明示，
`inspect pdf` 展示命名目标段。
第 261 批补图形资源清单：此前页面 Resources 里的
ExtGState/ColorSpace/Pattern/Shading 整批不可见，
看不到透明度/混合/叠印、色彩空间与 ICC、图案与
渐变，图案/ICC 流字节含 Tj 字样还会冒充页面文本。
现结果带 `graphicResources`：按页树顺序读各页
Resources（祖先继承、近者胜）四类资源，Form XObject
与平铺图案 Resources 嵌套递归，挂页/未挂页批注
`/AP` 外观流 Resources 同口径（annotation 标记、
同名同对象去重），AcroForm `/DR` 默认资源单列；
未被引用的 ExtGState/Pattern/Shading/色彩空间数组
对象附末尾页属不明（图案内嵌渐变不单列，孤儿判定
只认对象顶层键）。ExtGState 列不透明度/混合/叠印/
软掩膜/渲染意图/线型/虚线与传递函数等有无、未识别
键只列名；ColorSpace 列族名/备用空间/分量/色剂名/
ICC profile 与 Indexed 查找表字节数（不导出内容）；
Pattern 列类型/着色/平铺步距/矩阵/内嵌渐变类型；
Shading 列类型/色彩空间/背景/函数数/坐标与延伸。
只列不应用不渲染，形状不合明示警告并缺省，嵌套流
排除正文抽取，上限 1000 个明示截断，`inspect pdf`
摘要加图形资源行并展示图形资源段。
第 262 批补 Form XObject 清单：此前图形资源已列，
但 Form 对象本身（页眉页脚/水印/图章外观的载体）
整批不可见，看不到有几个、BBox/Matrix 多大、带什么
Resources、透明度组与图层。现结果带 `formXObjects`：
按页树顺序读各页 Resources（祖先继承、近者胜）
`/XObject` 中 `/Subtype/Form` 条目，Form 与平铺图案
Resources 嵌套递归（同页同一对象只展开一次防成环，
异名引用另列），挂页/未挂页批注 `/AP` 外观流本身与
外观 Resources 里的 Form 同口径（annotation 标记、
外观种类 N/R/D 与状态名），AcroForm `/DR` 默认资源
单列；未被引用的 Form 对象附末尾页属不明（只认对象
顶层 `/Subtype/Form`）。条目列 BBox/Matrix/Resources
类别与计数/Group 透明度组（子类型/色彩空间/孤立/
镂空）/OC 图层名/结构父键/最后修改/元数据流与
PieceInfo 应用有无（内容不导出），未识别键只列名；
形状不合明示警告并缺省，上限 1000 个明示截断，
Form 流文本抽取口径不变，`inspect pdf` 摘要加
Form XObject 行并展示 Form XObject 段。
第 263 批补媒体批注细节：此前 Sound/Movie/Screen/
RichMedia/3D 批注只列类型/位置，看不到采样参数、剪辑
文件、资产清单与激活条件，媒体流字节含 Tj 字样还会
冒充页面文本。现批注条目带 `media`（只列不播放不
导出）：Sound 列采样率/声道/位深/编码/压缩与流字节，
Movie 列文件（filespec `/UF` 优先）/宽高比/旋转/海报
与激活模式，Screen 列呈现名/剪辑内容类型与文件/
`/MK` 标题，RichMedia 列资产名（上限 100 个）/配置数/
激活·停用条件，3D 列流字节/视图名/激活·停用条件/
工具栏·导航器；形状不合明示警告、字段缺省不猜。
媒体流（声音/3D 流、海报、剪辑与资产内嵌文件）从
正文抽取排除，未挂页/无页树时全对象扫描同样收集
排除并明示处数，`inspect pdf` 摘要加媒体计数、批注
段展示媒体细节。
第 264 批补视口测量字典细节：此前 `/VP` `/Measure`
只列子类型，看不到比例、单位与地理坐标。现视口条目
带 `measure`（只列不换算比例、不投影）：RL 列 `/S`
比例说明与 `/X`、`/Y`、`/D`、`/A`、`/T` 数字格式
数组（每条上限 100，列换算系数/分母/显示形式/小数
位数/舍入分母/单位标签/前后缀），GEO 列 `/GCS`
坐标系（类型/EPSG/WKT 有界截断）与 `/GPTS`、`/LPTS`、
`/Bounds` 成对点列（上限 1000 个数）、`/PCSM` 16 数
矩阵；未知子类型原样列并警告，未知键进 `custom`，
形状不合明示、字段缺省不猜，`inspect pdf` 视口行
展示比例/距离单位/EPSG/地理点数。
第 265 批补字体描述符与 CID 宽度细节：此前字体清单
只知嵌没嵌入与描述符 Flags 原值，看不到字族/粗细/
度量与 CID 宽度表。现字体条目带 `descriptor`（只列
不应用：FontName/FontFamily/FontStretch/FontWeight、
Flags 已知位解码与未知位原值、FontBBox/ItalicAngle/
Ascent/Descent/Leading/CapHeight/XHeight/StemV/StemH/
AvgWidth/MaxWidth、CharSet 字形数，未知键进
`custom`），字体文件另报流字节数/FontFile3 子类型/
Length1（内容不导出，引用缺失明示）；CID 字体另列
`/W` 宽度组数与声明 CID 总数（数组组与区间组，
形状不合整组跳过明示）、`/DW2` 竖排缺省、
`/CIDToGIDMap`（Identity 或流字节，映射流排除正文
抽取）；Type3 另列 FontBBox/FontMatrix。形状不合
明示警告、字段缺省不猜，`inspect pdf` 字体行展示
字族/粗细/标志与 CID 宽度。
第 266 批补图片解码细节：此前图片清单只知尺寸/色彩
空间/过滤器名，看不到分量映射、预测参数与掩膜。现
图片条目带 `decode`（`/Decode` 偶数个有限数）、
`decodeParms`（`/DecodeParms` 逐过滤器
Predictor/Colors/BitsPerComponent/Columns/
EarlyChange/Quality/ColorTransform，null 占位、
未知键只列名）、`mask`（`/Mask` 颜色键范围或模板
掩膜尺寸/过滤器/字节）、`softMaskInData`、OPI 版本
与有无外部文件（路径不导出）、`/ID`、`/StructParent`、
`/Metadata` 字节数、`/PieceInfo` 应用数、`/AF`
关联文件数（只列不解码不应用不打开，嵌套流排除
正文抽取）；内嵌图缩写 `D`/`DP` 同认。形状不合
明示警告、字段缺省不猜，`inspect pdf` 图片行展示
Decode/预测器/掩膜/OPI 等。
第 267 批补批注外观特征 `/MK`：此前只读 Screen
`/MK` `/CA` 标题，Widget 按钮等批注的旋转、边框与
背景色、三态标题与图标整批不可见，图标流字节含
Tj 字样还会冒充页面文本。现批注条目带
`appearanceCharacteristics`（只列不应用不渲染）：
`/R` 旋转（0/90/180/270）、`/BC` 与 `/BG` 颜色
分量（0/1/3/4 个 0..1 数，空数组为透明原样列）、
`/CA`/`/RC`/`/AC` 三态标题、`/TP` 标题位置
（0..6）、`/IF` 图标适配（`/SW` 缩放时机与 `/S`
缩放方式，未知枚举原样列并警告；`/A` 对齐、
`/FB` 贴合边框）、`/I`/`/RI`/`/IX` 三态图标
（只报对象号/编码字节，内容不导出），未识别键只
列名（上限 100）；图标 Form 流与外观流同集排除
正文抽取，未挂页/无页树时全对象扫描同样收集排除。
形状不合明示警告、字段缺省不猜，`inspect pdf`
批注行展示外观特征。
第 268 批补批注几何与线条/FreeText 细节：此前 Line
端点/线端/引线、FreeText 引出线与默认外观/样式、矩形
差、Popup 关联、Redact 覆盖文本、Watermark 固定打印
整批不可见。现批注条目带 `geometry`（按 subtype 门控，
Widget 字段字典的 `/Parent`/`/DA` 不误列，只列不应用
不渲染）：Line 的 `/L` 端点、`/LE` 线端（未知原样列
并警告）、`/LL`/`/LLE` 引线、`/CO` 标题偏移、`/Cap`
标题居中、`/Measure` 子类型；FreeText 的 `/CL` 引出线
与 `/DA`/`/Q`/`/DS`；Square/Circle/Caret/Redact 的
`/RD` 矩形差，Redact 的 `/OverlayText`/`/Repeat`；
`/Popup` 与 Popup 的 `/Parent` 对象号；Watermark 的
`/FixedPrint` 矩阵与横/纵位置分数。形状不合明示警告、
字段缺省不猜，`inspect pdf` 批注行展示几何。
第 269 批补批注通用键细节：此前图层 `/OC`、关联文件
`/AF`、动作 `/A` 与附加动作 `/AA`、Link `/PA` 与目标
名/视图、边框效果 `/BE`、语言 `/Lang`、富文本 `/RC`、
扩展数据 `/ExData` 整批不可见，`/AF` 内嵌流字节含 Tj
字样还会冒充页面文本。现批注条目带 `common`（只列不
应用不执行不打开）：`/OC` 图层名/对象号/类型（OCG/
OCMD，未知原样列并警告）与 OCMD 图层组数，`/AF` 关联
文件计数（内嵌流排除正文，未挂页同样全对象扫描收集
排除），`/A` 动作类型与 `/AA` 触发键+动作类型（上限
100 条，脚本原文不列），Link `/PA` 页动作类型与目标
名/显式视图（非 GoTo 动作带 `/D` 不误列），`/BE` 边框
效果样式/强度，`/Lang` 语言，`/RC` 富文本字数（标记
内容不列），`/ExData` 键名（上限 100，只列名不列值）。
形状不合明示警告、字段缺省不猜，`inspect pdf` 批注行
展示通用键。
第 270 批补字段选中项与签名字段锁定/种子值：此前
Ch 字段选中了哪几项、列表首项在哪、Sig 字段签后锁定
哪些字段、种子值要求什么处理器/摘要/原因整批不可见。
现字段带 `selectedIndices`（`/I` 单数或数组归一、
非负整数、上限 100）、`topIndex`（`/TI` 非负整数）、
`signatureLock`（`/Lock` 的 Type/Action——All/Include/
Exclude，未知原样列并警告——与 Fields 字段名上限 100、
未识别键只列名）与 `seedValue`（`/SV` 的 Type/Filter/
SubFilter/DigestMethod 名清单/Reasons 原因上限 100/
MDP 允许修改级别/Ff 标志原值不解码、未识别键只列名），
只列不应用不锁定不签名；形状不合明示警告、字段缺省
不猜，`inspect pdf` 表单字段行同步展示。
第 289 批接字段树节点（只列不填表）：此前只列终端
字段，中间节点层级整批不可见。现结果带
`formFieldNodes` 先序逐节点列全名/部分名/深度/对象号
（内嵌字典标 inline）/父对象号（`/Parent` 声明优先，
与实际树父不一致明示警告不改写，`/Parent` 非引用
明示）/有效 `/FT`（祖先继承标 `typeInherited`）/是否
终端/是否与 Widget 合并/直接子项与子字段·Widget
计数/Widget 页/未识别键（只列名不列值，上限 100，
嵌套流排除正文，上限 1000 个节点明示截断）；
`inspect pdf` 摘要加字段树节点计数、展示字段树段。
第 216 批接页批注：按页树顺序读各页 `/Annots`（数组可
为间接对象、条目可为引用或直写字典），结果带
`annotations`（所在页 1 起/`/Subtype` 类型、缺失明示
Unknown/`/T` 作者/`/Contents` 文本/`/Rect` 位置/`/F`
隐藏位；Link 另读 `/A` URI 只列不打开，`/Dest` 与
`/A` GoTo `/D` 目标页含命名目标换算）；上限 1000 条、
文本超 2000 字截断、引用缺失/重复/非数组明示，无页树
时页属不明明示未读不猜，`inspect pdf` 展示批注段。
第 217 批接表单字段（只读，不填表不提交）：Catalog→
`/AcroForm`→`/Fields` 递归，`/T` 以 `.` 拼全名，
`/FT`/`/V`/`/DV`/`/Ff` 向下继承，只列终端字段（无
`/T` 子字段者），结果带 `formFields`（全名/类型、缺失
明示 Unknown/当前值与默认值/提示 `/TU`/只读·必填·
不导出位/`/Opt` 选项取显示值）；无 `/T` 的 Kids 按
Widget 处理、`/P` 换算所在页，合并字段+Widget 认自身
`/P`；含 `/XFA` 明示字段列表可能不完整，成环/超深 32/
超 1000 个/引用缺失/非数组明示截断，文本超 2000 字
截断，`inspect pdf` 展示表单字段段。第 218 批接 XFA
datasets 数据集字段值（只读）：`/XFA` 单流引用（整份
XDP 内找 datasets 包）与包数组（只读 datasets 包、其余
包不解析）都认，FlateDecode 解压、UTF-8/UTF-16 BOM
解码；datasets→xfa:data 下数据组递归，叶子元素为字段
（路径以 `.` 连接、命名空间前缀剥离、实体/CDATA 解码、
空元素值为空串、重复元素逐个列不合并），
dataDescription 子树跳过（结构说明不是值）；结果带
`xfaFields`，XML 元素/深度/字段/文本上限与结构损坏
明示（已读部分可能不完整），无 datasets 包/引用缺失/
形状不合明示未读不猜，`inspect pdf` 展示 XFA 数据集
字段段。第 219 批接 XFA template 模板字段定义（只读）：
`/XFA` 单流 XDP 内找 template 包、包数组读 template 包
（与 datasets 同一有界 XML 解析，属性认引号值与实体）；
template 下 subform/area 递归，field/exclGroup 为字段
定义，结果带 `xfaTemplateFields`（subform 路径以 `.`
连接、类型取 ui 子元素名、exclGroup 原样、缺失明示
Unknown/caption/toolTip/默认值/items 选项与 save=1
保存值/access/presence/bind 数据绑定/occur 重复范围/
format picture 显示格式；validate 的
nullTest/formatTest/scriptTest、picture、message 与
校验脚本存在性列入 validation，nullTest=error/warning
明示必填，脚本只列存在性不执行）；无 name 字段明示
（无名），XML 上限与结构损坏、无 template 包/引用缺失
明示未读不猜，`inspect pdf` 展示 XFA 模板字段段。
第 220 批接 XFA template 脚本/事件与动态子表单清单
（只读）：field/subform/模板根直属 event（activity 触发
时机）、calculate、validate 脚本与 variables 脚本对象
列入 `xfaScripts`（owner 路径/kind/name/contentType/ref/
脚本原文有界截断与全长），只列不执行；subform 列入
`xfaSubforms`（路径/occur 重复范围/layout/access/
presence/bind/直接子字段与子表单数），只列不实例化；
无 activity 明示（未明示）、无名子表单明示（无名），
脚本/子表单各上限 1000，`inspect pdf` 展示子表单段与
脚本/事件段。
第 302 批接 XFA 包清单（只列不解析其余包）：此前只解析
datasets/template 两包，config/localeSet/connectionSet
等其余包整批不可见，包流字节含 Tj 字样还会冒充页面
文本。现结果带 `xfaPackets`：包数组逐对列包名（重复
包名标 duplicate、解析认先到者，未知包名原样列并警告）
与流对象号，单流形态一条 singleStream（整份 XDP，
childElements 为根元素直属子元素名即内含包名，上限
100）；逐包列解压后字节数、流字典 `/Length` 编码字节、
`/Filter` 名清单、有无解码参数、BOM（无标记缺省不冒充
声明）、XML 根元素本地名（与包名对不上明示警告）、流
字典未识别键（只列名不列值，上限 100）；包名非字符串/
奇数条目/非流引用/引用缺失/无流数据明示不猜，包清单
上限 100 明示截断；包流与未识别键嵌套流排除正文抽取，
`inspect pdf` 摘要与 XFA 包段同步展示。
第 303 批接文档元数据来源清单（只列不应用）：Info 此前
只列字段值，看不到来自 trailer `/Info` 还是无 xref 回退
扫描、对象号与非字符串条目（此前静默丢弃）；Catalog
`/Metadata` XMP 流此前只解析内容，流对象号/类型/字节/
过滤器/未识别键整批不可见，流字节含 Tj 字样还会冒充
页面文本。现结果带 `metadataSources`：Info 条目列来源
（trailer/fallback）/对象号/条目总数/已知字段数/其余键名
与未读键名（只列名不列值，各上限 100，未读条目嵌套流
排除正文）；XMP 条目列流对象号（内嵌字典标 inline、
只列不解析）/`/Type`·`/Subtype` 原样（非 Metadata/XML
明示警告）/解压后字节/`/Length` 编码字节/`/Filter` 名
清单/有无解码参数/BOM（无标记缺省不冒充声明）/XML 根
元素本地名/流字典未识别键（只列名不列值，上限 100，
嵌套流排除正文）；引用缺失/无流/形状不合明示不猜，
XMP 流本身排除正文抽取，`inspect pdf` 文档元数据段
同步展示来源行。
第 221 批接文档元数据（只读）：此前只读 Info 标题/作者，
主题/关键词/生成工具/日期与 XMP 整批不可见。现结果带
`metadata`：trailer `/Info` 字典全字段（Title/Author/
Subject/Keywords/Creator/Producer/CreationDate/ModDate/
Trapped，日期 `D:` 格式规范化、认不出原样）与其余字符串
条目 `custom`（上限 100）；无 xref 定位时认含 ≥2 个已知
键且无 `/Type` 的字典、并列不猜。Catalog→`/Metadata`
XMP 流常用字段（dc 标题/作者清单/描述/主题词、pdf
关键词/生成器、xmp 创建工具/日期，rdf Alt/Seq/Bag 与
Description 属性两种形态都认）分开列在 `metadata.xmp`，
与 Info 不一致时不合并猜测哪处为准；引用缺失/无流/
`/Subtype` 非 XML/结构损坏明示，文本有界截断，
`inspect pdf` 展示文档元数据段。
第 222 批接内嵌附件清单（只读列明，绝不打开/导出附件
内容）：Catalog→`/Names`→`/EmbeddedFiles` 名字树
（`/Names` 键值对 + `/Kids` 递归）与 Catalog `/AF`
关联文件数组（同一 filespec 去重）结果带 `attachments`
（名字树键、文件名 `/UF` 优先于 `/F`、`/Desc`、
`/AFRelationship`、内嵌流 `/Subtype` MIME、`/Params`
的 Size/创建·修改日期/CheckSum 十六进制，Size 缺失取
解压后流长）；无 `/EF` 明示未内嵌（只有外部引用），
内嵌流对象缺失/无流数据明示，成环/超深/上限 1000
明示截断。附件流从正文抽取排除（内容含 Tj 字样也不
冒充文本层）；流关键字定位改独立成词（字典值
`octet-stream` 含 stream 子串不再误定位）。
`inspect pdf` 展示附件段。
第 223 批把各页 FileAttachment 批注的 `/FS` filespec
并入同一附件清单：条目带批注所在页 `page`（1 起），
批注 `/Contents` 在 filespec 无 `/Desc` 时作说明；同一
filespec 已在名字树/`/AF` 清单时只补记页号不重复列，
直写 filespec 字典也认；批注无 `/FS`/filespec 对象
缺失明示跳过，无页树时页属不明明示未读不猜，批注附件
流同样从正文抽取排除。`inspect pdf` 附件行标注
「第 N 页批注」。
第 288 批补附件 filespec 细节：条目带 `spec`（filespec
对象号/内嵌标记、`/Type` 原样——非 Filespec 明示警告、
filespec 与 `/EF` 未识别键只列名不列值、嵌套流排除
正文），`/EF` 的 `/F` 与 `/UF` 双流逐条列对象号/
`/Length` 编码字节/`/Filter` 名清单/有无解码参数/
MIME/`/Params` 与流字典未识别键（此前只读 `/UF` 优先
的一条，另一条不可见且未排除正文；现双流都排除，
顶层 MIME/Size/日期/CheckSum 仍 `/UF` 优先、缺失回退
`/F`），形状不合明示不猜，只列不打开，`inspect pdf`
附件行展示 filespec 与双流。
第 224 批接 XMP 其余命名空间：221 批只认 dc/pdf/xmp
常用十项。现按本地名映射 dc 其余项（format/language/
type/date/rights/identifier/publisher/contributor/source/
relation/coverage）、xmp Label/Rating、xmpRights 版权
（Marked/UsageTerms/WebStatement/Owner）、xmpMM 文档
标识（DocumentID/InstanceID 等）、pdf PDFVersion/
Trapped 与 photoshop 常用项（Credit/Headline 等），
元素与 Description 属性两种形态都认；其余命名空间
条目进 `metadata.xmp.custom`（本地名→值/清单，上限
100 超限明示，结构型条目无单一文本值不拼不列），
xmlns 声明与 rdf 结构属性不列。`inspect pdf` 元数据
段同步展示。
第 225 批接 XMP 结构型条目字段级展开：`xmpMM:History`
版本历史、`Versions` 版本清单、`Ingredients` 成分清单
与 `DerivedFrom`/`ManagedFrom` 派生/受管来源按 struct
字段逐项展开进 `metadata.xmp.history/versions/
ingredients/derivedFrom/managedFrom`（本地名→值字段表，
parseType Resource、内嵌 Description、li 属性三种形态
都认，嵌套 struct 以点号前缀展平，清单型字段顿号连接，
清单上限 100 超限明示，空结构不列不猜）。`inspect pdf`
元数据段同步展示历史/派生自/受管自/版本/成分行。
第 226 批接 XMP 其余 struct 型条目通用展开：未点名的
结构型条目（如 `xmpTPg:Colorants` 色板、`Fonts` 字体
清单、`MaxPageSize` 页面尺寸）按本地名进
`metadata.xmp.structs` 字段级展开——清单 struct 须
Bag/Seq/Alt 的 li 全为 struct 形态，单 struct 认子
字段/内嵌 Description/无文本纯属性形态；纯文本清单
（如 PlateNames）仍走 `custom`，混合形态不猜维持
`custom`，空结构不列，条目名与清单各上限 100 超限
明示。`inspect pdf` 元数据段同步展示。
第 227 批接每页几何与页码标签：结果带 `pages`（按页树
顺序，`MediaBox`/`CropBox`/`Rotate` 从页树祖先继承、
近者胜，`BleedBox`/`TrimBox`/`ArtBox`/`UserUnit` 只认
本页，间接框数组也认；`widthPt`/`heightPt` 为裁剪框
（缺失取媒体框）乘 UserUnit 的显示尺寸，旋转 90/270
宽高互换；框须 4 个有限数且宽高为正，形状不合明示
警告并缺省不猜）。页码标签沿 Catalog `/PageLabels`
数字树（`/Nums` 键值对 + `/Kids` 子节点）收集区间，
按 `/S` 样式（D 十进制、R/r 罗马、A/a 字母同字母
重复，缺省只有前缀）、`/P` 前缀、`/St` 起始值算每页
显示页码；样式/起始值认不出、区间重复、首区间不从
第 1 页起明示，无 `/PageLabels` 时标签缺省不拿页序
冒充，无页树时明示未读。`inspect pdf` 摘要加页面
几何行并展示页面段。
第 304 批接页码标签区间清单：结果带 `pageLabelRanges`
（只列不应用，无 `/PageLabels` 或无页树为空），逐区间
列起始索引/起始页/实际覆盖末页与页数（下一区间或末页
截断，起始超出页数标 `beyondPageCount` 明示不覆盖任何
页）、`/S` 样式、`/P` 前缀、`/St` 起始值、区间字典与
数字树节点来源（对象号/内嵌）、节点 `/Limits`、未识别
键（只列名不列值，上限 100，嵌套流排除正文）与覆盖
首末页标签；`/Nums` 奇数条目、`/Nums`/`/Kids` 非数组、
`/P` 非字符串、`/Limits` 形状不合明示不猜（此前部分
静默丢弃），重复索引仍先到者胜。`inspect pdf` 页面
几何行加区间计数、页面段逐区间展示。
第 305 批扩 Catalog `/OutputIntents` 细节（只列不应用
色彩管理、ICC 不导出）：条目带对象号/内嵌标记、`/Type`
（不是 OutputIntent 原样列并警告）、`/DestOutputProfileRef`
对象号/内嵌（只列不解析）与未识别键（只列名不列值，
上限 100，嵌套流排除正文）；ICC 流另列 `/Length` 编码
字节、`/Filter` 名清单、`/DecodeParms` 有无与流字典
未识别键，流解不开时字典细节照列、只缺解压后字节数
明示（此前整条 ICC 未读）。`inspect pdf` 输出意图行
同步展示。
第 228 批接图片清单（只读列明，不导出不解码）：此前图片
XObject 整批不可见，扫描件/图文混排 PDF 看不到有几张图、
多大、什么编码。现结果带 `images`：按页树顺序读各页
`Resources`（整字典可从祖先继承、近者胜）→`/XObject`
中 `/Subtype/Image` 条目，Form XObject 的 Resources
嵌套递归（同页同一 Form 只展开一次防成环），页 `/Thumb`
缩略图单列标记，未被页面资源引用、又不是 SMask/Mask
掩膜的图片对象附在末尾、页属不明明示；条目列页/资源名/
像素尺寸/位深/色彩空间（名字或数组首名，Indexed 带基
色彩空间）/过滤器名清单（缩写原样）/`/Length` 编码
字节数/掩膜/软掩膜/渲染意图/`/OC` 图层名，形状不合
明示警告并缺省不猜，上限 1000 张明示截断。清单是资源
引用口径，不保证每张都被内容流 Do 绘制；内嵌图片
BI/EI 只警告未列。图片流从正文抽取排除（字节含 Tj
字样也不冒充文本层）。`inspect pdf` 摘要加图片行并
展示图片段。
第 229 批接图片绘制位置与内嵌图片：扫页内容流
`q`/`Q`/`cm`/`Do` 追踪 CTM（Form XObject 按其
`Matrix` 复合、`Resources` 递归，无 Resources 时继承
调用处，成环跳过明示），图片条目带 `placements`
（页/包围盒 pt/变换矩阵，旋转斜切看矩阵；未被绘制
则缺省，每图 100 处/总 10000 处上限明示截断）；
`BI…ID…EI` 内嵌图按缩写字典（`W`/`H`/`BPC`/`CS`/
`F`/`IM` 等，缩写展开为全名）入清单并带绘制位置，
无页树时页属不明仍列，缺 ID/EI 明示不完整；内嵌
数据从文本抽取剥离。`Do` 名字不在资源、`cm` 操作数
不合明示警告不猜。`inspect pdf` 图片行加内嵌图与
绘制处数，图片段展示首处位置。
第 230 批接批注外观与图片备选图（只读列明，不渲染
不导出）：批注条目带 `appearanceState`（`/AS` 当前外观
状态）与 `appearance`（`/AP` 的 N 正常/R 悬停/D 按下，
值可为外观流或状态子字典逐状态列，条目列 kind/state/
对象号/BBox/Matrix/编码字节数，每条批注上限 100 处，
`/AP` 非字典/外观对象缺失/未知键/空子字典明示跳过）；
外观流文字不是页面正文、从正文抽取排除。图片条目带
`alternates`（`/Alternates` 备选图：尺寸/位深/色彩
空间/过滤器/编码字节数/`DefaultForPrinting` 打印默认/
`OC` 图层名，每图上限 100 幅，条目非字典/`/Image`
缺失明示跳过）；备选图不再单列为孤儿图、其流同样
排除正文。`inspect pdf` 批注行加带外观计数、图片行
加备选图计数，批注段展示外观 kind/state 与当前状态，
图片段展示备选图数与打印默认。
第 231 批补外观排除的无页树/未挂页面：无可用页树时
批注页属不明仍不列，但全对象扫描内嵌 `/AP`（批注对象
本体、`Annots`/`Fields` 数组里的直写 Widget 字典，只认
N/R/D 键与状态子字典、未知键不猜）收集外观流号从回退
文本排除并明示处数；有页树时孤儿批注、只在 AcroForm
`/Fields` 里的 Widget 外观同样排除明示（已挂页列出的
不重复计数），上限 10000 处明示截断。
第 232 批补内嵌图数据精确界定：此前按空白+EI 扫描
定界，数据内恰含空白+EI 会提前结束、余下字节冒充
内容流。现先认声明长度 `/L`（或 `/Length`，须非负
整数），该处恰为空白+EI 才按声明长度精确截取；无
声明且无过滤器时按宽/高/位深/色彩空间分量算原始
字节数（每行按字节对齐，ImageMask 按 1 分量），
同样须与 EI 位置吻合才用。声明长度形状不合或与
EI 位置对不上时明示警告、回退空白+EI 扫描不猜；
原始尺寸对不上只回退不警告。
第 233 批接字体清单（只读列明，不导出字体文件）：此前
字体整批不可见，看不到用了什么字体、嵌没嵌入、编码与
ToUnicode 有没有。现结果带 `fonts`：按页树顺序读各页
`Resources`（整字典可从祖先继承、近者胜）→`/Font`
条目，Form XObject 的 Resources 嵌套递归（同页同一
Form 只展开一次防成环），AcroForm `/DR` 默认资源字体
单列标记，未被资源引用的字体对象附在末尾、页属不明
明示（Type0 后代 CID 字体不单列）；条目列
Subtype/BaseFont（`ABCDEF+` 子集前缀明示）/Encoding
（名字或字典 BaseEncoding + Differences 字形名数）/
ToUnicode 有无/嵌入状态（FontDescriptor 含
FontFile/2/3 为已嵌入，有描述符无字体文件明示未嵌入，
无描述符缺省不猜；Type0 描述符在后代里）/
FirstChar/LastChar/Widths 数/DW/CIDSystemInfo/Type3
CharProcs 数，形状不合明示警告并缺省，上限 1000 个
明示截断。字体文件/ToUnicode/CharProcs 流从正文抽取
排除（字节含 Tj 字样不冒充文本层）。`inspect pdf`
摘要加字体行并展示字体段。
第 234 批补挂页批注外观字体归页：图章/表单 Widget
外观流 Resources 里的字体不在页资源里，此前只能孤儿列
页属不明。现按页读各页 `/Annots`（数组可为间接对象、
条目可为直写字典）→`/AP` 的 N/R/D 与状态子字典外观流
Resources→`/Font`（Form 嵌套同口径），归到批注所在页
并带 `annotation` 标记，同页同名同对象去重（异名引用
同一字体另列，页资源同字体各列、来源不同）；外观无
Resources 不拿页资源冒充，未知 `/AP` 键不猜，每页批注
扫描上限 1000 条明示截断。未挂页/无页树批注外观字体
第 237 批带标记列（见下）。`inspect pdf` 字体行加批注
外观计数，字体段标注「第 N 页批注外观」。
第 235 批补挂页批注外观图片归页：图章/表单 Widget
外观流 Resources 里的图片不在页资源里，此前只能孤儿列
页属不明。现按页读各页 `/Annots`（数组可为间接对象、
条目可为直写字典）→`/AP` 的 N/R/D 与状态子字典外观流
Resources→`/XObject` 图片（Form 嵌套同口径），归到批注
所在页并带 `annotation` 标记，同页同名同对象去重（异名
引用同一图另列，页资源同图各列、来源不同，页内容流 Do
绘制位置只记页资源图）；外观无 Resources 不拿页资源
冒充，未知 `/AP` 键不猜，每页批注扫描上限 1000 条明示
截断。未挂页/无页树批注外观图片第 237 批带标记列
（见下）。`inspect pdf` 图片行加批注外观计数，图片段标注
「第 N 页批注外观」。
第 236 批补批注外观绘制位置与内嵌图：此前只列外观
Resources 图片，看不到外观流内 `Do` 实际画在哪、多大，
`BI…EI` 内嵌图也整批未列。现扫挂页批注 `/AP` 外观流
（N/R/D 与状态子字典，Form 嵌套同口径）`q`/`Q`/`cm`/`Do`
与内嵌图，基变换为外观 `Matrix` 后平移到批注 `Rect`
左下，`placements` 记到 `annotation` 图片条目（页图与
批注图各记各的），内嵌图带 `annotation` 标记归页；
同流同 Rect 只扫一次（N/R/D 共用不重复记），同流不同
Rect 逐处记；外观无 Resources 时 `Do` 不拿页资源定位
并明示，`Rect` 形状不合明示、位置按外观坐标列。
未挂页/无页树批注外观第 237 批补扫（见下）。
第 237 批补未挂页/无页树批注外观字体与图片：孤儿
批注、只在 AcroForm `/Fields` 里的 Widget、无页树时
外观 Resources 字体/图片此前只能孤儿列页属不明，外观
`Do`/`BI…EI` 绘制也不扫。现全对象扫未挂页批注 `/AP`
（挂页批注与页 `/Annots` 数组不重复扫，只认 N/R/D 与
状态子字典，未知键不猜，上限 1000 条明示截断），
字体/图片带 `annotation` 标记、页属不明明示（资源名
保留），外观绘制位置同样记（`placements` 页缺省不猜，
基变换同第 236 批平移到批注 Rect 左下），内嵌图带
`annotation` 标记且不与无页树回退流重复列；同名同
对象去重、同流同 Rect 只扫一次、同流不同 Rect 逐处
记，同一图片对象异名引用按资源名归属绘制位置。
`inspect pdf` 图片/字体段标注「批注外观（页属不明）」。
第 238 批接数字签名清单（只列不验证）：此前表单字段
只列 Sig 类型，签名字典整批不可见，看不到谁签的、何时
签、覆盖范围。现递归 AcroForm `/Fields` 找终端 Sig
字段（`/FT`、`/V` 向下继承、Widget 页号同表单口径），
列签署人/原因/地点/联系信息/签署日期（规范化）/
`/Filter` 与 `/SubFilter`/`/ByteRange` 及是否覆盖全
文件/`/Reference` 变换方法；`/Contents` 只报字节数、
绝不导出签名值，密码学有效性不验证（列明不等于验真）；
Catalog `/Perms` `/DocMDP` 指向者标认证签名，
DocTimeStamp/ETSI.RFC3161 标时间戳，未挂字段的签名
字典附末尾标 `unattached`，未签字段明示未签，形状
不合/引用缺失/超上限明示，AcroForm `/SigFlags` 一并
列。`inspect pdf` 摘要加签名行并展示签名段。
第 239 批接动作与文档级 JavaScript 清单（只列不执行）：
此前打开即跑的脚本、链接/提交/启动动作整批不可见，
核对一份 PDF 会做什么无据。现列 Catalog `/OpenAction`
与 `/AA`、`/Names` JavaScript 名字树、页 `/AA`、批注
`/A` 与 `/AA`、大纲 `/A`、AcroForm 字段与 Widget 的
`/A` 与 `/AA`，`/Next` 链（单字典或数组）逐个展开标
`chainIndex`，成环/超深/超上限明示；条目列 `/S` 类型
与 URI/文件/目标页与命名目标/命名命令/JavaScript 原文
（有界）/表单字段数/Hide 目标/Launch 参数，未被挂载
面引用的动作字典对象附末尾标 `unattached`，形状不合/
引用缺失明示。`inspect pdf` 摘要加动作行并展示动作段。
第 301 批接动作细节（只列不执行不打开不提交不切换
不播放）：此前动作只列类型与 URI/文件/目标页，看不到
目标视图、提交标志与各类型专属参数。现条目带目标视图
与参数（GoTo/GoToR/GoToE，口径同大纲目标）、URI
`/IsMap`、GoToR/GoToE/Launch `/NewWindow`、Hide
`/H` 显示位、SubmitForm `/Flags` 原值与已知位解码
（未知位原值另列）及 SubmitForm/ResetForm 字段名清单
（上限 100，字段字典引用认 `/T`）、SetOCGState
`/State` 逐组状态与图层名（未知状态原样列并警告）与
`/PreserveRB`、Sound 对象号/音量（-1..1）/同步·重复·
混合、Movie 操作（未知原样列并警告）与批注对象号、
Rendition 操作码（0..4）与呈现/批注对象号、GoTo3DView
批注对象号与视图名/序号/对象号、Thread bead 对象号
或序号（分列不混淆）、GoToE `/T` 关系/内嵌文件名/
页号、Launch `/Mac` 与 `/Unix` 文件、未识别键（只列
名不列值，上限 100）；形状不合明示警告、字段缺省不猜，
脚本流与未识别键嵌套流排除正文抽取。`inspect pdf`
动作行同步展示细节。
第 240 批接图层（Optional Content）清单（只列不切换）：
此前图层整批不可见，看不到有哪些图层、默认开还是关、
哪些锁定。现列 Catalog `/OCProperties` `/OCGs` 逐个
图层名/`Intent`/`Usage` 用途摘要（创建者/语言/缩放/
打印·查看·导出状态），默认配置 `/D` 的 `BaseState` 与
`ON`/`OFF` 换算每层初始状态（`Unchanged`/认不出不猜），
`Locked` 标锁定，`Order` 顺序树算分组路径，`AS` 自动
状态条目与 `Configs` 备选配置名一并列；页引用
（Resources `Properties` 的 OCG/OCMD、批注与 XObject
的 `/OC`）换算所在页，未挂 `/OCGs` 的 OCG 对象附末尾
标 `unattached`，形状不合/引用缺失/超上限明示。
`inspect pdf` 摘要加图层行并展示图层段。
第 241 批接图层可见性求值（只列不切换）：OCMD
成员关系（页 Resources `Properties`、批注与 XObject
的 `/OC`、未被引用的 OCMD 对象标 `unattached`）按
`/P` 策略（AnyOn/AllOn/AnyOff/AllOff，缺省 AnyOn）
与 `/VE` 表达式（And/Or/Not 嵌套，有 `/VE` 时优先于
`/P`）以默认配置初始状态三值求值，状态不明且不足以
判定、策略/表达式形状不合时可见性缺省明示不猜；
内容流 `/OC` marked-content 段（BDC/DP 认资源名，
单图层引用与 OCMD 都求，嵌套段逻辑与叠加）一并列
默认显隐，内嵌字典形态/资源名查不到/EMC 不配对
明示。只列显隐、不切换图层状态、不改文本抽取口径
（隐藏段文本仍在文本层里并可对照段清单核对）。
`inspect pdf` 图层行加成员关系与 `/OC` 段计数，
图层段逐条展示。
第 242 批把 marked-content 扫描扩到 Form XObject 与
批注外观：页内容流 `Do` 递归进 Form（无 `Resources`
继承调用处、成环栈防递归、嵌套深度上限，Form 自身
`/OC` 与调用处段逻辑与叠加，段标 `source=form`、深度
接续调用处），批注 `/AP` 外观流（只认 N/R/D 与状态
子字典，同页同流只扫一次，外观无 `Resources` 不拿页
资源冒充，批注自身 `/OC` 叠加）挂页归页、未挂页/无
页树页属不明（段标 `source=annotation`）；`/OC` 内嵌
OCG/OCMD 字典（`/OC <<…>> BDC/DP`）直接按同一口径
求值（内嵌 OCG 无对象号、状态不明不按名猜，字典不是
OCG/OCMD 明示），`Do` 名字不在资源/自递归明示。
`inspect pdf` 图层段标注 Form 内/批注外观/页属不明。
第 243 批把 OCMD 成员关系单列扩到 Form XObject 与
批注外观 `Resources`：Form（嵌套递归、同一 Form 同页
同容器只走一次防成环、无 `Resources` 不重列继承的
调用处 `Properties`）与批注 `/AP` 外观流（只认
N/R/D 与状态子字典、共用外观流去重、无 `Resources`
不拿页资源冒充）`Properties` 里的 OCMD 及嵌套
XObject `/OC` 一并列，条目标 `container=form`/
`annotation`，挂页归页、未挂页/无页树页属不明，
成员图层页引用一并换算；`inspect pdf` 图层段标注
Form 内/批注外观/页属不明。
第 271 批补图层配置细节（只列不应用不切换）：此前
默认配置 `/D` 与备选配置 `/Configs` 只列名字，看不到
各配置开/关/锁定哪些图层。现结果带 `layerConfigs`
（默认配置在前标 `isDefault`、备选随后）：`/Name`、
`/Creator`、`/BaseState`（未知原样列并警告）、
`/Intent`、`/ListMode`（未知原样列并警告）、`/ON`、
`/OFF`、`/Locked` 图层名清单（引用不在 `/OCGs` 以
对象号明示）、`/Order` 分组名、`/RBGroups` 单选组、
`/AS` 条目数、未识别键只列名，各上限 100；备选配置
不应用，默认状态仍按 `/D`。形状不合明示警告、字段
缺省不猜；`inspect pdf` 图层段逐条展示配置细节。
第 272 批补图层用途细节（只列不按用途切换）：此前
`/Usage` 只列创建者/语言/缩放/打印·查看·导出状态，
`Language` `/Preferred`、`Print` `/Subtype`、`User`
`/Type`·`/Name`（单字符串或字符串数组，上限 100）与
未识别键（只列名，上限 100）整批不可见，子字典/状态/
缩放形状不合还静默丢弃。现一并列明：状态与
`/PageElement`、`/User` `/Type` 未知值原样列并警告，
缩放须非负数、`/min` 大于 `/max` 明示，形状不合明示
警告、字段缺省不猜；`inspect pdf` 图层行展示用途细节。
第 308 批补图层根字典细节（只列不应用不切换）：此前
图层与配置逐条列，但 Catalog `/OCProperties` 根字典
整批不可见，看不到根/`/OCGs`/`/D`/`/Configs` 是间接
对象还是内嵌、原始条数与实际列出对不对得上、厂商
自加键，`/OCGs`/`/D`/`/Configs` 引用缺失还与形状不合
混在一起。现结果带 `layerRoot`（无 `/OCProperties`
或根形状不合缺省）：根对象号/内嵌、`/OCGs` 数组对象号
与原始条数、实际列出/重复/无效/未挂载图层数对照、
默认配置对象号/内嵌、备选配置数组对象号与原始条数、
未识别键只列名不列值（上限 100，嵌套流排除正文
抽取）；引用缺失与形状不合分别明示、字段缺省不猜，
`inspect pdf` 图层行与图层段展示根清单。
第 273 批补签名构建属性与引用细节（只列不验证不应用）：
此前签名只列变换方法名，看不到构建处理器/应用、认证
方式与各变换的参数。现签名带 `handlerRevision`（`/R`）、
`authTime`/`authType`（未知方式原样列并警告）、
`buildProperties`（`/Prop_Build` 的 `/Filter` 与 `/App`
名称/修订/日期，App 另有 `/OS` 与 `/NonEFontNoWarn`，
未识别键只列名）与 `references` 逐条（类型/变换方法/
`/Data` 对象号/摘要方法、摘要值只报字节数不导出、
`/DigestLocation`、变换参数的版本/DocMDP 级别/
FieldMDP 动作与字段/UR·UR3 允许操作/`/Msg`，未识别键
只列名）；形状不合明示警告、字段缺省不猜，
`inspect pdf` 签名行同步展示。
第 274 批补 Catalog `/Extensions` 开发者扩展（只列
不应用、`/URL` 不打开）：逐开发者前缀列对象号、
`/Type`（应为 DeveloperExtensions，未知原样列并
警告）、`/BaseVersion` 基础版本（未知版本原样列并
警告）、`/ExtensionLevel` 扩展级别（非负整数）、
`/ExtensionRevision` 修订标识与 `/URL` 说明地址，
未识别键只列名不列值（上限 100 个前缀/键），条目
不是字典或引用缺失只列形态/对象号明示，形状不合
明示警告、字段缺省不猜；`inspect pdf` 文档设置行
加开发者扩展计数，段内逐条展示。
第 275 批补 Catalog `/DPartRoot` 文档部件层级（只列
不应用）：根列对象号、`/Type`（应为 DPartRoot，未知
原样列并警告）、`/RecordLevel` 记录层级数与
`/NodeNameList` 各层级名（上限 100），部件树深度
优先逐条列深度/对象号/`/Type`（应为 DPart）/
`/Start`、`/End` 起止页（页引用按页树换算）/
`/DParts` 直挂页数与 `/DPM` 元数据（有界字符串化，
上限 100 键），未识别键只列名不列值，成环/超深/
超 1000 个/形状不合明示警告、字段缺省不猜；
`inspect pdf` 文档设置行加文档部件计数，段内逐条
展示。
第 276 批补最新 trailer 其余字段（只列不应用）：
此前文件结构只列 trailer `/Size`、`/ID`、`/Root`，
`/Info` 信息字典对象、`/Prev` 增量更新链偏移、
`/XRefStm` 混合文件补充段偏移与未识别键整批不可见。
现 `fileStructure` 带 `infoObjectNum`、`prevOffset`、
`xrefStmOffset`（偏移原样）与 `trailerCustomKeys`
（未识别键只列名不列值，上限 100，已知键含 xref
流字典键），只认最新 trailer（xref 首段或回退时
最后一个 trailer 字典），形状不合明示警告、字段
缺省不猜；`inspect pdf` 文件结构段逐条展示。
第 277 批补 `/Names` `/Pages` 命名页与未识别名字树
键（只列不跳转）：此前名字树读了 Dests/AP/Templates/
Renditions/AlternatePresentations/IDS/URLS/
EmbeddedFiles/JavaScript，唯独 `/Pages` 命名页整批
不可见、厂商自加的名字树也无从知晓。现 `namedPages`
逐条列键/对象号/所在页（值引用页树内页时换算，
引用页树外对象明示页号未读）/Type（不是 Page 原样
列并警告），同名先到者胜、上限 1000 条，成环/超深/
坏形状明示；`nameTreeCustomKeys` 列未识别名字树键
（只列名不列值，上限 100）。`inspect pdf` 文档设置
行加命名页/未识别名字树计数，段内逐条展示。
第 278 批补 Catalog 未识别键（只列名不列值）：此前
Catalog 标准键逐批读完，厂商自加键整批不可见。现
`catalogCustomKeys` 逐条列键名/值形态/对象号（引用
缺失明示）/字典·数组计数，值绝不导出，上限 100
截断明示；已知标准键不列。`inspect pdf` 文档设置
行加 Catalog 未识别键计数，段内逐条展示。
第 279 批补页级 `/BoxColorInfo` 框线信息（只列不绘制）：
此前页框尺寸已列、框线颜色/宽度/样式整批不可见。现
`pageExtras` 带 `boxColorInfo`，CropBox/BleedBox/
TrimBox/ArtBox 各框列 `/C` RGB 颜色（三个 0..1 数）、
`/W` 线宽、`/S` 样式（S 实线/D 虚线，未知原样列并
警告）、`/D` 虚线段长（上限 100 个），未知键进
`custom`/`boxColorInfoCustom`，形状不合/引用缺失明示
忽略不猜；仅含 `/BoxColorInfo` 的页也列，无 Catalog
时页树可用也照读。`inspect pdf` 页其余页键行展示
框线。
第 280 批补页级未识别键与 `/StructParents`：此前
Catalog 未识别键已列、页级厂商自加键整批不可见，
结构父键只作内部对照不露面。现 `pageExtras` 带
`structParents`（非负整数才列，形状不合明示）与
`customKeys`（只列键名/值形态/对象号/字典·数组
计数，值绝不导出、嵌套流排除正文，上限 100 截断
明示；已知标准页键不列）。`inspect pdf` 页其余
页键行展示结构父键与未识别键。
第 281 批补页树中间节点清单与 `/Count` 核对（只列
不应用）：此前页序与每页几何已列，中间 `/Pages`
节点整批不可见。现 `pageTreeNodes` 沿 Catalog
`/Pages`（无 Catalog 回退唯一未被引用的 `/Type/Pages`
根）先序逐节点列深度/`/Count` 声明页数/直接子项数/
实际叶子页数/首末页序/可继承键（Resources/MediaBox/
CropBox/Rotate）/未识别节点键（只列名不列值、嵌套
流排除正文，上限 100）；声明与实际不一致、成环/超深
32/超 1000 个节点/引用缺失/形状不合明示不猜。
`inspect pdf` 文档设置行加页树节点计数，段内逐条
展示。
第 282 批补每页 `/Contents` 内容流清单（只列不解码，
不改正文抽取口径）：此前内容流只合并抽文本，每页几
条流、各流编码字节/过滤器、哪条被多页共享、哪条
引用缺失整批不可见。现 `pageContents` 按页序逐页列
（单引用一条、数组含间接数组按序逐条，上限 100 条
截断明示；无 `/Contents` 或空数组为空清单表示空白
页）：流对象号、`/Length` 编码字节、`/Filter` 名
清单、`/DecodeParms`·`/DP` 有无、跨页共享页序，
合计字节仅全部认得出才列；对象缺失/无流数据/形状
不合明示不猜。`inspect pdf` 文档设置行加页内容流
计数，段内逐页展示。
第 283 批补每页 `/Resources` 资源字典清单（只列不
应用不渲染）：此前字体/图片/图形/Form 各清单分开
列，看不到每页资源字典全貌。现 `pageResources` 按
页序逐页列（祖先继承近者胜）：来源（本页/继承/无）
与提供者对象号、字典对象号与跨页共享、已知类别
（Font/XObject/ExtGState/ColorSpace/Pattern/Shading/
Properties）逐类资源名（上限 100 个截断明示、总数
保留）、`/ProcSet` 名清单、未识别顶层键（只列名不
列值、嵌套流排除正文）；类别不是字典/引用缺失/形状
不合明示不猜。`inspect pdf` 文档设置行加页资源字
典计数，段内逐页展示。
第 284 批补每页 `/Annots` 数组清单（只列不应用不
渲染）：此前批注逐条列，但每页数组本身整批不可见。
现 `pageAnnots` 按页序逐页列：间接数组对象号与跨页
共享数组、条目总数（上限 100 条截断明示、总数保
留）、逐条对象号/`/Subtype`/内嵌字典标记/同页重复/
跨页共享；无 `/Annots` 或空数组总数为 0，数组不是
数组或引用缺失、条目不是字典/引用缺失明示不猜。
`inspect pdf` 文档设置行加页批注数组计数，段内逐页
展示。
第 285 批补每页 `/Thumb` 缩略图清单（只列不解码不
导出）：此前缩略图只在图片清单打 thumbnail 标记，
哪几页带缩略图、几页共享同一对象整批不可见。现
`pageThumbs` 仅列带 `/Thumb` 的页：对象号/内嵌字典
标记/跨页共享/`/Subtype`（非 Image 原样列并警告）/
尺寸/位深/色彩空间/过滤器/编码字节/ImageMask；
引用缺失/不是字典/无流数据/字段形状不合明示不猜。
`inspect pdf` 文档设置行加页缩略图计数，段内逐页
展示。
第 286 批补大纲根 `/Outlines` 清单（只列不应用）：
此前条目逐条列，根字典整批不可见，声明 `/Count`
与实际条目对不对得上无从核对，内嵌根字典更是整批
漏读。现 `outlineRoot` 列根对象号/内嵌标记/`/Type`
（非 Outlines 原样列并警告）/`/First` 与 `/Last` 对象
号/`/Count` 声明值与实际条目/顶层条目/最深层级对
照、未识别键只列名不列值（上限 100）；声明超过实际、
First/Last 与实际首末条目对不上明示警告不改写，坏
形状明示不猜，无 `/Outlines` 缺省。`inspect pdf`
大纲行加根信息，大纲段首行展示根清单。
第 287 批补文章线索 bead 逐条清单（只列不跟随阅读）：
此前线索只列信息字典与 bead 数/页序，bead 在哪页哪块
矩形、前后链指哪整批不可见。现线索带对象号/内嵌标记/
`/Type`（非 Thread 原样列并警告）、线索与 `/I` 信息字典
未识别键（只列名不列值，上限 100，嵌套流排除正文），
`beads` 逐条列对象号/内嵌/`/Type`（非 Bead 原样列并
警告）/`/T` 线索对象号/`/N` 与 `/V` 前后 bead 对象号/
`/P` 页（页树换算，页对象号原样保留）/`/R` 矩形（四
个有限数，间接数组同认）、未识别键只列名；形状不合/
引用缺失/成环明示不猜，`beadCount`/`pages` 口径不变。
`inspect pdf` 文档设置行加 bead 总数，文章线索段逐条
展示 bead。
第 244 批接标记 PDF 结构树（只列不改阅读顺序）：此前
结构树整批不可见，无障碍阅读顺序、图片 Alt 描述、
ActualText 实际文本无从核对。现列 Catalog
`/MarkInfo` `/Marked`（无 `/MarkInfo` 缺省不猜，有而无
`/Marked` 按规范缺省 false）与 `/Lang` 文档语言、
`/StructTreeRoot` `/RoleMap` 自定义类型映射（上限
100 条）及 `/K` 递归 StructElem（`/S` 类型与映射后
标准类型、`/T` 标题、`/Alt` 替代文本、`/ActualText`、
`/E` 展开、`/Lang`、`/ID`、`/C` 属性类、`/R` 修订号、
`/Pg` 所在页按页树换算；`/K` 子项认子元素、整数
MCID、MCR 字典、OBJR 对象引用）。成环/超深 32/
超 1000 个元素/引用缺失/形状不合明示，Marked 为真却
无结构树明示，未挂结构树的 StructElem 不冒充树内
元素。`inspect pdf` 摘要加结构树行并展示结构树段。
第 245 批接结构树 `ClassMap`/`ParentTree`/`IDTree`
（只列对照，不改阅读顺序）：`ClassMap` 属性类清单
（上限 100 类，属性字典/字典数组展平、修订号跳过），
元素 `/C` 类经 ClassMap 解析与 `/A` 属性字典合并
（`/A` 同名键优先，类不在 ClassMap 明示不猜）；
`ParentTree` 数字树（`/Nums`+`/Kids` 递归，重复键
先到者胜、成环明示）按 MCID 下标列元素（null 槽
保留，单元素形态一项），键对页 `/StructParents`
换算所在页，`/ParentTreeNextKey` 一并列；`IDTree`
名字树（`/Names`+`/Kids`）列 ID→元素，键与元素
`/ID` 不一致明示两处都列。ParentTree/IDTree 指向
未挂结构树的元素标 `inTree=false` 不冒充树内元素，
对象缺失/形状不合/超上限（各 1000 条、ParentTree
元素槽 10000）明示。`inspect pdf` 结构树行加三者
计数，结构树段展示类/ParentTree/IDTree 与元素属性。
第 290 批接 `/MarkInfo` 与 `/StructTreeRoot` 根清单
（只列不应用）：此前只读 `/Marked` 布尔与元素，标记
信息全貌与根字典整批不可见。现结果带 `markInfo`
（对象号/内嵌标记、`Marked`/`UserProperties`/
`Suspects` 布尔、未识别键只列名不列值上限 100）与
`structureRoot`（对象号/内嵌标记、`/Type` 原样未知
明示、`/K` 根子项数与实际元素数/最深层级对照、
`RoleMap`/`ClassMap`/`ParentTree`/`IDTree` 有无、
未识别键只列名不列值上限 100，嵌套流排除正文抽取）；
形状不合/引用缺失明示不猜，无 `/MarkInfo`/根缺省，
`marked` 旧字段口径不变。`inspect pdf` 结构树行加
UserProperties/Suspects 与根信息，结构树段首行展示
MarkInfo 与 StructTreeRoot 清单。
第 291 批接 StructElem 细节与 MCR/OBJR 未识别键
（只列不应用）：此前元素只列类型/文本/类/属性，/Type、
/P 父链、发音、关联文件与厂商自加键整批不可见，/AF
嵌套流还会冒充页面文本。现元素带 elementType（/Type
原样，非 StructElem 明示警告）、parentObjectNum（/P 声明
父对象号，与实际树父不一致/指向缺失明示两处都列）、
phoneme/phoneticAlphabet、associatedFiles（/AF 关联文件
计数，只计数不打开、嵌套流排除正文）、customKeys
（未识别键只列名不列值上限 100、嵌套流排除正文）；
MCR 带 streamObjectNum/streamOwnerObjectNum（/Stm/
/StmOwn，只列不解码）与 customKeys，OBJR 带 customKeys。
形状不合明示不猜。`inspect pdf` 结构树段元素行展示
父/发音/关联文件/未识别键与 MCID 所属流。
第 292 批接结构属性对象清单（只列不应用）：此前属性
只展平合并，看不到每个属性字典是内嵌还是间接对象、
/O 归属、数组形态的修订号与键清单，坏条目还静默
跳过。现元素带 `attributeObjects`（/A 逐字典对象号/
内嵌标记、owner、revision、keys 上限 100），ClassMap
各类同样带 `attributeObjects`；孤立/重复修订号、坏
条目、引用缺失、/O 形状不合明示不猜，属性值嵌套流
排除正文抽取，展平 `attributes` 口径不变。
`inspect pdf` 结构树段元素行与 ClassMap 类行展示
属性对象。
第 293 批接每页 `/Properties` 属性表清单（只列不
应用）：此前 `/Properties` 只抽 OCG/OCMD 进图层清单，
Span 的 `/Alt`/`/ActualText`/`/E`/`/Lang`、Artifact
的 `/Type`/`/Subtype`/`/BBox`/`/Attached`、属性表里
的 `/OC` 引用与厂商自加键整批不可见。现 `pageProperties`
仅列带 `/Properties` 的页（资源字典祖先继承近者胜）：
逐条列资源名/对象号/内嵌/跨页共享、`/Type`/`/Subtype`
原样、`/OC` 图层引用与类型、OCG `/Name`、OCMD
`/OCGs` 数、属性文本（有界截断）、`/BBox`/`/Attached`/
`/MCID`、未识别键只列名不列值（上限 100）；条目不是
字典/引用缺失/字段形状不合明示不猜，嵌套流排除正文
抽取。Form/批注外观 Resources 的非图层属性表第 294 批
已列（图层成员关系第 243 批已列）。`inspect pdf` 文档
设置行加页属性表计数，段内逐页展示。
第 294 批接 Form/图案/批注外观/AcroForm 默认资源
`/Properties` 属性表清单（只列不应用）：第 293 批只读
页级，容器 Resources 里的非图层属性表整批不可见。
现 `containerProperties` 沿第 262 批 Form 清单同一
遍历（各页 Resources 祖先继承近者胜→Form 与平铺图案
嵌套递归、同上下文同一对象只列一次；挂页/未挂页批注
`/AP` 外观流本身与外观 Resources 里的 Form/图案；
AcroForm `/DR` 本身与其 Form/图案；未被引用的孤儿
Form 附末尾页属不明），仅列带 `/Properties` 的容器：
逐处列容器种类/所在页/资源名/对象号/内嵌/批注与
AcroForm 来源/外观种类与状态，条目口径同第 293 批
（共用解析），上限 1000 处容器明示截断，形状不合/
引用缺失明示不猜，嵌套流排除正文抽取。`inspect pdf`
文档设置行加容器属性表计数，段内逐处展示。
第 295 批接通用 marked-content 段/点清单（只列不
应用）：此前内容流只列 `/OC` 段显隐，Span/Artifact/P
等段整批不可见。现 `markedContentSegments` 与 `/OC`
段同扫（页内容流→Form `Do` 递归接续深度、挂页/未挂
页批注外观），逐处列标签/操作符（BDC/BMC/DP/MP）/
深度/EMC 是否配对关闭、属性资源名与对象号或内嵌
字典标记，属性摘要口径同第 293 批（`/Type`/`/Subtype`/
`/OC` 引用/OCG 名/OCMD 图层数/属性文本有界截断/
`/BBox`/`/Attached`/`/MCID`、未识别键只列名不列值
上限 100）；资源名查不到/操作数形状不合/内嵌字典
字段形状不合明示不猜（`/OC` 既有警告不重复，资源名
字典字段已在属性表警告过不重复），上限 1000 处明示
截断，`/OC` 显隐口径不变。`inspect pdf` 图层行加
段/点计数、图层段逐处展示。
第 296 批接字体 ToUnicode CMap 与 `/Differences`
细节（只列不导出映射与键值）：此前字体只列 ToUnicode
有无与 Differences 字形名数。现字体条目带
`toUnicodeObjectNum`/`toUnicodeBytes`/`toUnicodeCodeSize`
（码长）/`toUnicodeMappedCodes`（展开后映射码数）与
bfchar/bfrange/codespace 条目计数，对象缺失/无流/
非流引用/空映射明示警告；`/Differences` 带码段
（`differencesFirstCode`/`differencesLastCode`）与字形名
可解/未解数，坏条目明示跳过；编码字典与字体字典
未识别键（`encodingCustomKeys`/`customKeys`）只列名
不列值（上限 100），嵌套流排除正文抽取。
`inspect pdf` 字体行展示码段/可解数、CMap 映射与
未识别键。
第 297 批接 ExtGState 函数/半色调/软掩膜细节
（只列不求值不应用）：此前传递/黑版/底色函数、`/HT`
半色调与 `/SMask` 只标有无，`/Font` 未读。现条目带
`transferFunctions`/`transferFunctions2`（数组形态逐条）
与 `blackGenerationFunction`/`undercolorRemovalFunction`
等函数摘要（名字形态只列名，字典形态列
`/FunctionType` 与 Domain/Range/C0/C1/Encode/Decode/
Bounds 计数、指数、采样尺寸/位深、子函数数与流字节，
未识别键只列名不列值）；`halftoneDetail` 列类型/频率/
角度/网点函数/精确网屏/传递函数，Type 5 逐色剂，
Type 6/10/16 阈值流只报尺寸与字节；`softMaskDetail`
列子类型/透明度组对象号/背景色/传递函数；
`fontBaseFont`/`fontObjectNum`/`fontSize` 列 `/Font`。
未知枚举/函数名原样列并警告，形状不合/引用缺失明示
不猜，函数与阈值流排除正文抽取。`inspect pdf` 图形
资源行展示传递函数/半色调/掩膜组/字体。
第 298 批接 ColorSpace 色调变换/属性与 Cal/Lab
细节（只列不求值不应用）：Separation/DeviceN 色调
变换此前只标有无，DeviceN 属性、CalRGB
Gamma/Matrix、黑点、Range 实际值与参数字典未识别
键整批不可见。现条目带 `tintTransformFunction`
函数摘要（口径同第 297 批）；DeviceN 属性列
`deviceNSubtype`（未知原样列并警告）/
`attributeColorants`（只列名）/`processColorSpace`/
`processColorants`/`mixingHints`（只列键名）；
CalGray/CalRGB/Lab 列 `blackPoint`，CalRGB 的
Gamma 三元组进 `gammaValues`、`/Matrix` 九元组进
`calMatrix`（CalGray 标量 Gamma 口径不变，Lab 的
Gamma 不再误列、进未识别键）；`rangeValues` 列
Range 实际数值（上限 8 个）；ICC profile/参数/
DeviceN 属性字典未识别键进 `customKeys`（只列名
不列值，上限 100）；Indexed 查找表另列
`lookupObjectNum`。形状不合/引用缺失明示不猜，
函数与查找表流排除正文抽取。`inspect pdf` 图形
资源行展示色调变换/属性/过程空间/白点/黑点/
Gamma/范围。
第 299 批接 Pattern/Shading 细节（只列不渲染
不求值）：渐变函数此前只计数、Coords/Domain
只计数，网格位宽/Decode、图案 Resources/
ExtGState 与字典未识别键整批不可见。现 Shading
条目与 PatternType 2 内嵌 `/Shading` 共用
`shadingDetail`：对象号/内嵌、类型、色彩空间、
背景/BBox/抗锯齿、函数逐条摘要（口径同第 297
批，数组逐分量）、Coords/Domain 实际数值
（上限 8 个）与计数、Extend、网格类型 4-7 的
BitsPerCoordinate/BitsPerComponent/BitsPerFlag/
VerticesPerRow、Decode 数值（上限 16 个）与
计数、流字节、未识别键只列名不列值（上限
100）；旧扁平字段同口径回填。Pattern 另列
`/Resources` 类别与各类别条目数（上限 100 类）、
`/ExtGState` 有无与对象号、未识别键，PaintType/
TilingType/`/Type` 未知值原样列并警告。形状
不合/引用缺失明示不猜，函数与网格流排除正文
抽取。`inspect pdf` 图形资源行展示渐变函数/
坐标/定义域/网格位宽/图案资源。
第 300 批接其余 XObject 清单（只列不执行不渲染）：
Resources `/XObject` 里 `/Subtype` 不是 Form/Image
的条目（PostScript `/PS`、未知子类型、缺
`/Subtype`）此前整批不可见，流字节含 Tj 字样还会
冒充页面文本。现结果带 `otherXObjects`：按页树顺序
读各页 Resources（祖先继承、近者胜），Form/图案
Resources 嵌套递归（同上下文同一对象只展开一次防
成环），挂页/未挂页批注 `/AP` 外观流 Resources
同口径（annotation 标记、同名同对象去重），
AcroForm `/DR` 默认资源单列；未被引用的
`/Type/XObject` 孤儿对象（或无 Type 的 `/PS`）附
末尾页属不明。条目列子类型/Type 原样（未知原样列
并警告）、PS `/Level1`、流字节、`/Filter` 与
`/DecodeParms` 有无、`/F` 外部文件只标有无路径
不导出、`/FFilter`、BBox/Matrix、Resources 类别
与计数、`/OC` 图层、结构父键、最后修改、
Metadata/PieceInfo/AF 有无与计数、未识别键只列名
不列值（上限 100）；条目流与未识别键/Metadata/
PieceInfo/AF 嵌套流排除正文抽取，上限 1000 个
明示截断，形状不合明示不猜。`inspect pdf` 摘要
加其余 XObject 行并展示其余 XObject 段。
第 246 批接 Catalog 文档设置/输出意图/文章线索
（只列不应用不跟随）：`/Version`/`/PageMode`/
`/PageLayout`/`/URI` `/Base`/`/NeedsRendering` 名字原样
列、未知枚举明示警告；`/ViewerPreferences` 已知键按
类型校验（布尔/名字枚举/`PrintPageRange` 页号对/
`NumCopies`，形状不合缺省明示），未知键进 `custom`
（上限 100；第 306 批起偏好带对象号/内嵌标记，
未识别键全形态进 `customKeys` 只列名不列值——字典/
引用形态此前静默丢弃，嵌套流排除正文抽取）；
`/OutputIntents` 列子类型/输出条件/注册表/
说明，`/DestOutputProfile` ICC 流只报对象号/字节数/
分量/备用色彩空间不导出，profile 流从正文抽取排除；
`/Threads` 文章线索列信息字典与 bead 数/页序（沿
`/F`→`/N` 走、回首 bead 止、成环/上限/页不在页树
明示），未挂 Catalog 的 `/Type/Thread` 标
`unattached`。`inspect pdf` 摘要加文档设置行，展示
文档设置与输出意图/文章线索段。
第 247 批接 Catalog `/Collection` 作品集与 `/DSS`
文档安全存储（只列/只计数不导出不验证）：作品集列
`/Schema` 字段（类型/显示名/顺序/可见，上限 100）、
`/D` 初始条目、`/View`、`/Sort` 排序字段与升序、
`/Navigator` 布局、`/Colors` RGB 三元组、`/Split`
分隔方向/位置，未知枚举原样列、形状不合明示忽略
（条目文件本身走附件清单；第 248 批起 filespec
`/CI` 字段值并入附件条目 `collectionItem`：值认
字符串/数字/名字/布尔与 `/V`+`/P` 前缀字典形态，
日期型字段按 Schema `/Type` 规范化，字段不在
Schema 明示警告仍原样列，形状不合跳过不猜，上限
100 个字段，`inspect pdf` 附件行展示作品集字段）；
`/DSS` 的 `/Certs`/`/OCSPs`/`/CRLs` 与 `/VRI` 各条
（`/Cert`/`/OCSP`/`/CRL`/`/TU` 更新日期/`/TS`
时间戳）只报计数与字节数，绝不导出证书内容、不做
密码学验证，DSS 流从正文抽取排除。`inspect pdf`
文档设置行加作品集/DSS 计数，段内逐条展示。
第 309 批扩作品集根与子字典细节（只列不打开条目）：
根与 `/Schema`/字段/`/Sort`/`/Navigator`/`/Colors`/
`/Split` 列对象号/内嵌，根 `/Type` 原样（不是
Collection 明示警告），`/Schema` 原始字段数与实际
列出对照，各层未识别键只列名不列值（上限 100，
嵌套流排除正文抽取），引用缺失与形状不合分别明示。
第 310 批扩 DSS 根与子字典细节（只计数不导出不验证）：
根与 `/VRI` 条目列对象号/内嵌，根 `/Type` 原样（不是
DSS 明示警告），`/Certs`/`/OCSPs`/`/CRLs` 数组与
`/VRI` 列对象号/内嵌和原始条数（与实际计数对照，
坏条目差额可见），条目各数组原始条数、`/TS` 对象号
同列，各层未识别键只列名不列值（上限 100，嵌套流
排除正文抽取），引用缺失与形状不合分别明示。
第 249 批接 Catalog `/Perms` 权限签名、`/Legal`
法律声明与 `/Requirements` 阅读器要求（只列不验证
不应用不满足）：`/Perms` 的 DocMDP/UR/UR3 列签名
对象号/Filter/SubFilter/签署人与 `/Reference` 变换
方法、变换参数版本、DocMDP 允许修改级别、UR/UR3
允许操作名字清单与 `/Msg` 提示，未知键原样列并
警告、变换参数未知键进 `custom`，签名 `/Contents`
绝不导出、密码学有效性不验证；`/Legal` 已知计数键
（JavaScriptActions 等）须非负整数、`/Attestation`
声明文本、未知键进 `custom`，只列不核实；
`/Requirements` 逐条列 `/S` 类型、`/V` 版本、`/RH`
处理器名字（无名为空串明示），`/A` 只标有无绝不
执行，未知键进 `custom`，上限 100 条。形状不合/
引用缺失明示不猜。`inspect pdf` 文档设置行加权限
签名/法律声明/阅读器要求计数，段内逐条展示。
第 311 批扩三者根与子字典细节（只列不验证不应用
不满足）：`/Perms` 根与签名条目、`/Legal` 字典、
`/Requirements` 根数组与条目列对象号/内嵌，根与
`/Reference`、`/RH` 列原始条数（与实际列出对照，
坏条目差额可见），签名/Reference 条目/变换参数、
Legal、要求条目与处理器各层未识别键只列名不列值
（上限 100，嵌套流排除正文抽取），根与子字典引用
缺失与形状不合分别明示。
第 250 批接 Catalog `/PieceInfo` 应用私有数据与
`/SpiderInfo` 网页捕获（只列不导出不抓取）：
`/PieceInfo` 逐应用列应用名/对象号/`/LastModified`
最后修改（日期规范化）与 `/Private` 有无、形态、
流对象号与字节数，私有内容绝不导出，未知键进
`custom`，上限 100 个应用；私有流（含嵌套字典/
数组里引用的流，深度与数量有界）从正文抽取排除，
字节含 Tj 字样也不冒充文本。`/SpiderInfo` 列
`/V` 版本与 `/C` 抓取命令（上限 1000 条）：每条
列对象号/`/URL`/`/L` 层级/`/F` 标志（非负整数
原样列、不解码猜测）/`/CT` 内容类型，未知键进
`custom`；`/P` POST 数据与 `/H` 请求头可能含
凭证，只报有无与字数、绝不导出原文。形状不合/
引用缺失明示不猜。`inspect pdf` 文档设置行加
应用私有数据/网页捕获计数，段内逐条展示。
第 251 批接页级 `/PieceInfo` 与网页捕获内容集
名字树（只列不导出不抓取）：页级 `/PieceInfo`
按页序同 Catalog 级口径逐应用列（条目带所在页，
无 Catalog 时页树可用也照读，上限 1000 条），
私有流同样从正文抽取排除。Catalog `/Names`
`/IDS` 与 `/URLS` 名字树（`/Names` 键值对 +
`/Kids` 递归，同名先到者胜，各上限 1000 条）
逐条列键与值：值按形态分类——页引用换算页号、
字符串/名字/数字项原样列、非页引用列对象号、
其余形态只计数、非数组值只列形态，不猜生成器
语义；成环/超深/坏形状明示。`inspect pdf`
文档设置行加页级应用私有数据/内容集计数，
段内逐条展示。
第 312 批扩 `/PieceInfo` 与 `/SpiderInfo` 根/子字典
细节（只列不导出不抓取）：`pieceInfoRoots` 逐根列
Catalog/页级、对象号/内嵌、原始应用数与实际列出
（超上限差额可见），条目带内嵌标记；`/SpiderInfo`
根与 `/C` 数组列对象号/内嵌、`/C` 原始命令条数
（坏条目差额可见），命令带内嵌标记。各层未识别键
只列名不列值（上限 100，含字典/引用形态，嵌套流
排除正文抽取），根与 `/C` 引用缺失与形状不合分别
明示。`inspect pdf` 段内展示根清单与原始条数。
第 313 批扩 `/Extensions` 根与 `/URI` 根细节（只列
不应用不打开）：`extensionsRoot` 列根对象号/内嵌与
原始前缀数（与实际列出对照，超上限截断差额可见），
扩展条目带内嵌标记；`uriRoot` 列根对象号/内嵌与
未识别键（只列名不列值，上限 100）。两处未识别键
嵌套流排除正文抽取，根引用缺失与形状不合分别
明示。`inspect pdf` 文档设置行与段内展示根清单。
第 314 批扩 `/Names` 根与旧式 `/Dests` 根细节（只列
不应用不跳转）：`namesRoot` 列根对象号/内嵌、原始
名字树数与逐树根清单（对象号/内嵌、已知标准树
标记，上限 100 棵截断差额可见），未识别树只列名
不列值且嵌套流排除正文抽取；`legacyDestsRoot`
列根对象号/内嵌与原始条目数（与命名目标清单
对照）。两根引用缺失与形状不合分别明示。
`inspect pdf` 文档设置行与段内展示根清单。
第 315 批扩 Catalog 根本身与 `/AF`、`/OpenAction`、
`/AA` 根细节（只列不应用不打开不执行）：`catalogRoot`
列根对象号/类型/键数与已知·未识别对照、在场标准键，
多个 `/Type/Catalog` 对象时只读首个、其余对象号明示；
`associatedFilesRoot` 列 AF 数组对象号/内嵌与原始
条目数（与附件清单对照）；`openActionRoot` 列根
对象号/内嵌、形态（动作字典/目标数组）、动作类型与
条目数；`catalogAdditionalActionsRoot` 列根对象号/
内嵌、原始触发数与触发键清单（上限 100，截断差额
可见），未知触发键只列名不列值且嵌套流排除正文
抽取。三根引用缺失与形状不合分别明示（坏形状警告
与附件/动作段不重复）。`inspect pdf` 文档设置行与
段内展示根清单。
第 316 批扩 `/Threads`、`/OutputIntents`、`/PageLabels`
三根细节（只列不跟随不应用）：`threadsRoot` 列数组
对象号/内嵌、原始条目数与实际列出对照、未挂载线索数；
`outputIntentsRoot` 列数组对象号/内嵌与原始条目数
（坏条目/超上限差额可见）；`pageLabelsRoot` 列根
对象号/内嵌、根键数、`/Nums`/`/Kids` 原始条数、
实际节点数与区间数、根未识别键（只列名不列值，
上限 100，嵌套流排除正文抽取）。三根引用缺失与
形状不合分别明示（坏形状根流本身排除正文）。
`inspect pdf` 摘要与段内展示根清单。
第 317 批接页码标签数字树节点清单：结果带
`pageLabelNodes`（先序逐节点，只列不应用，无
`/PageLabels` 或无页树为空），逐节点列深度、来源
（对象号/内嵌）、键数、`/Limits` 原值、`/Nums`/
`/Kids` 原始条数、合规区间索引（上限 100 个）与
未识别键（只列名不列值，上限 100，嵌套流排除
正文）；缺失/非字典/超深节点与重复（成环或共享）
节点留占位条目定位坏处，清单上限 1000 个明示
截断（区间读取不受影响）。`inspect pdf` 页面段
逐节点展示。
第 318 批接三根坏条目逐条定位（只列不修复）：
`threadsRoot`/`outputIntentsRoot` 与页码标签节点
带 `badEntryCount`（坏/截断条目总数）与
`badEntries`（上限 100 个，超限明示），逐条列
原始位置（1 起，页码标签为 `/Nums` 条目位置）、
对象号/内嵌、原始形态（只列形态不列值）与跳过
原因（引用缺失/不是字典/超上限未列；页码标签另有
索引不合/区间字典不合/样式认不出/起始值不合/
奇数末条无配对，并带合规区间索引原值）。未挂载
线索不在 `/Threads` 数组内、不计入。`inspect pdf`
根行与节点行展示坏条目定位。
第 319 批接页码标签重复区间索引淘汰者逐条定位
（只列不修复）：重复索引仍先到者胜，被淘汰者并入
其所在节点的 `badEntries`（原因 `duplicate`，带
区间索引原值与胜者定位 `keptIndex`/`keptObjectNum`
或 `keptInline`/`keptNodeObjectNum` 或
`keptNodeInline`；三重以上重复都指向最终胜者，
跨节点重复记在淘汰者节点，清单上限与总数口径同
第 318 批）。`inspect pdf` 节点行展示淘汰者与
先到者定位。
第 320 批接对象清单（只列不修复）：此前只有 ObjStm/
xref 计数，看不到选中对象与文件出现、被取代旧版、
代号、重复定义、`/Type` 分布与 trailer `/Size`
对照。现结果带 `objectInventory`：选中口径
（xref 定位/全文件扫描）、选中对象数、文件里
`N G obj` 出现次数（第 326 批起流数据内同字样
不计、另列）与未被
选中（被取代）次数、流对象/压缩对象/ObjStm/XRef
流计数、最高对象号与最高代号、代号非 0 对象清单
（上限 100 个）、重复定义对象号清单（上限 100 个，
逐号列出现次数/各次代号/选中代号，压缩选中标
ObjStm 来源）、号段内与 trailer `/Size` 内未选中
对象号数、选中对象字典首个 `/Type` 分布（上限
100 类）；最高对象号不小于 trailer `/Size` 明示
警告。`inspect pdf` 摘要加对象清单行，文件结构段
逐条展示。
第 321 批接 xref 逐段清单（只列不修复）：此前只有
段数/条目总数，看不到每段是表还是流、补充段、子段
区间、条目分类与 trailer 对照，段读不出也无从定位。
现结果带 `xrefSectionDetails`（解析顺序最新段在前、
`/Prev` 旧段在后、`/XRefStm` 补充段紧随主段；无
startxref 为空）：逐段列实际偏移（整体平移修复时
另列声明偏移）、形态（表/流/未能解析占位）、补充段
标记、xref 流对象号与 `/W` 宽度、条目数与
free/在用/压缩分类、子段（表）或 `/Index` 区间（流）
总数与清单（上限 100 个超限明示）、本段 `/Size`、
`/Prev`、`/XRefStm`、`/Root`、`/Info` 原样对照；
与 `xrefSections` 对照，后者只计实际采用定位的段。
`inspect pdf` 文件结构段逐段展示。
第 322 批接 xref 成环/段数超上限占位与对不上条目
逐条定位（只列不修复）：此前成环/超上限只警告不留
占位、条目对不上只有总数定位不到段。现
`xrefSectionDetails` 停住处留占位（`kind` 为
`cycle` 带 `duplicateOfOrder` 指出与哪一段偏移
重复，或 `section-limit`；`/XRefStm` 补充段重复/
超上限同样占位明示，此前静默跳过）；每段带
`mismatchCount` 与 `mismatches`（上限 100 个，
对象号序，归属最终采用条目的来源段——新段覆盖
旧段同号只算新段，整体/分组平移修复后对上的
不算，free 不算，各段合计与 `xrefMismatches`
对照），逐条列对象号/类型/field2/field3 与原因
（`offset-no-object`、`offset-object-mismatch`
带偏移处实际对象号/代号、`objstm-unavailable`、
`objstm-index-mismatch`）。`inspect pdf` 段行
展示占位与对不上定位。
第 323 批接被覆盖条目本身对不上逐条定位（只列
不修复）：此前旧段被新段覆盖的同号条目本身对不
上不逐条定位、只算最终采用条目。现每段带
`shadowedMismatchCount` 与 `shadowedMismatches`
（上限 100 个，对象号序，超上限明示），逐条列
对象号/类型/field2/field3、原因（同 322 批四种）
与 `shadowedByOrder`（最终采用同号条目的来源段
解析顺序）；段内重复子段先到者被同段后到者覆盖
同样在此列。free、本身对得上、分组平移同差值
可对上的不算；type2 认任一同号 ObjStm 出现展开
对上。不计入 `xrefMismatches`。`inspect pdf`
段行展示被覆盖对不上与覆盖段。
第 324 批接被覆盖条目本身对得上逐条定位（只列
不修复）：此前被覆盖条目本身对得上者不逐条列、
只列对不上者，被覆盖总数无从与对上/对不上/free
对照。现每段带 `shadowedCount`（被覆盖总数）、
`shadowedFreeCount`（其中 free 数，只计数）、
`shadowedMatchCount` 与 `shadowedMatches`（上限
100 个，对象号序，超上限明示），逐条列对象号/
类型/field2/field3、对上方式（`exact` 声明偏移
处正是该对象、`group-shift` 分组平移同差值可对
上、`objstm` 任一同号 ObjStm 出现展开对上）与
`shadowedByOrder`；总数 = free + 对得上 + 对不
上（缺省项按 0 计），无被覆盖时各字段缺省。
不计入 `xrefMismatches`。`inspect pdf` 段行
展示被覆盖总数与对得上定位。
第 325 批接被覆盖 free 条目逐条定位（只列不
修复）：此前被覆盖 free 只计数不逐条列，free 的
对象号与覆盖段无从定位。现每段带 `shadowedFrees`
（上限 100 个，对象号序，超上限明示，差额见
`shadowedFreeCount`），逐条列对象号/类型 0/
field2（free 链表下一号）/field3（代号）与
`shadowedByOrder`；总数对照口径不变，无被覆盖
free 时字段缺省。不计入 `xrefMismatches`。
`inspect pdf` 段行展示被覆盖 free 定位。
第 326 批接流数据内 `N G obj` 字样排除（只列不
修复）：此前对象出现按全文件扫描计数，流内同字样
多计，扫描回退时还可能被选成现行对象。现落在已
接受对象流数据区间内的字样属流内容，不计入
`occurrences`/重复定义/选中，`objectInventory`
带 `streamEmbeddedOccurrences` 总数与
`streamEmbedded` 清单（上限 100 处、文件顺序、
超上限明示），逐条列字样对象号/代号与所在流
对象号，并明示警告；区间终点认首个 `endstream`，
`/Length` 与其后的 `endstream` 对得上时认声明
终点（流内含 `endstream` 字样不提前截断，假
`/Length` 不吞后续真对象）。`inspect pdf` 摘要
与文件结构段展示流内字样定位。第 331 批起
`/Length` 间接引用（`N G R`，长度对象可在流前
或流后、同号多版取最后一个对得上者）同样认声明
终点，流内容也按声明终点取；长度对象缺失/非整数/
假长度对不上 `endstream` 时回退首个 `endstream`
不猜、不吞后续真对象。第 333 批起回退改认首个有
结构佐证的 `endstream` 候选：其后跳过空白/注释跟
`endobj`、下一对象头、`trailer`/`xref`/`startxref`/
`%%EOF` 或文件尾者为真终点（流内同字样不提前截断、
其后 `N G obj` 字样不计出现），都没有佐证才回退
首个；搜索以首个候选后第一个
`endobj`/`trailer`/`xref`/`startxref` 为界，界外
`endstream` 属后续对象不吞；声明长度对齐仍优先于
佐证。第 334 批起 `FlateDecode` 流无声明对齐时再加
解压精确佐证：逐个有结构佐证的候选试解压，首个
恰好解压到候选处者（候选字节或剥分隔换行后能
inflate 且去掉最后一字节即失败）为真终点，流内恰有
`endstream`+结构词字样不再误认；搜索可越过上述界，
但后续对象候选含完整 zlib 加垃圾、去尾仍解压，
不误吞。都不精确（zlib 后填充、流损坏、非 zlib
起头）回退首个有结构佐证候选，声明长度对齐仍优先。
第 335 批起真终点无结构佐证（如 `endstream` 后跟
垃圾词、缺 `endobj`）也认精确佐证；无佐证候选
排在有佐证之后，流内恰为完整 zlib 的内嵌段不会
抢在有佐证的真终点之前；都不精确回退口径不变。
第 336 批起精确终点改二分定位、无个数上限：inflate
对前缀长度单调（短于 zlib 终点必失败、达到终点后
尾随垃圾被忽略），最小成功前缀即精确终点，假候选
再多（原扫描上限 256 处、试解压各上限 16 个）真
终点仍认；无佐证精确候选其前已有假佐证候选、或
其后结构界（`endobj`/对象头/`trailer`/`xref`/
`startxref`）内无有佐证候选才认，界内有有佐证者
两义不猜回退。第 337 批起 `/Length` 间接引用的
长度对象假定义排除：对象头落在已接受流数据区间、
已判流内/字符串注释等词法/字典数组容器内字样、
或本流首个 `endstream` 候选之前流数据内的
`N G obj 整数 endobj` 字样不是长度对象定义，不认
（此前假值对齐流内假 `endstream` 会被认、排在真
长度对象之后时顶掉真值截断流内容）；真长度对象
在流前或流后顶层照常认，同号多版取最后一个对得
上者口径不变。
第 327 批接字符串/注释等词法区域内 `N G obj`
字样排除（只列不修复）：此前非流区域同字样按对象
出现计数，扫描回退时高代号字样还可能被选成现行
对象。现字面字符串（嵌套/转义）/注释/十六进制
字符串/名称/裸词 token 内的字样属词法内容，不计入
`occurrences`/重复定义/选中，`objectInventory`
带 `lexicalEmbeddedOccurrences` 总数与
`lexicalEmbedded` 清单（上限 100 处、文件顺序、
超上限明示），逐条列字样对象号/代号、所在区域
与所属对象（区域始于对象字典内时，trailer 字符串/
对象外注释无所属），并明示警告；对象体边界改词法
定位，字典字符串/注释/名称内 `stream`/`endobj`
字样不截断字典、不误认流。`inspect pdf` 摘要与
文件结构段展示词法内字样定位。
第 328 批接字典/数组容器内裸 `N G obj` 字样排除
（只列不修复）：此前容器内同字样按对象出现计数，
扫描回退时高代号字样还可能被选成现行对象。现
`<< >>`/`[ ]` 内的裸字样不是对象出现，不计入
`occurrences`/重复定义/选中，`objectInventory`
带 `containerEmbeddedOccurrences` 总数与
`containerEmbedded` 清单（上限 100 处、文件顺序、
超上限明示），逐条列字样对象号/代号、最内层容器
与嵌套深度、所属对象（trailer 字典无所属），并
明示警告；不平衡容器遇 `endobj`/`trailer`/`xref`/
`startxref` 或后跟换行的 `stream` 整栈重置，
不吞后续真对象，不配对的关闭符不弹错容器。
`inspect pdf` 摘要与文件结构段展示容器内字样定位。
第 329 批接对象体边界容器感知（只列不修复）：此前
字典/数组容器内裸 `stream`/`endobj` 仍按体边界
定位，`/A[stream\n]` 误认流、`/A[endobj]` 截断
字典其后键丢失，缺 `endobj` 时体吞后续真对象。
现容器内裸词只记回退候选，容器正常关闭后顶层
`stream`/`endobj` 胜出；不平衡容器遇
`trailer`/`xref`/`startxref`/下一 `N G obj` 或
文件尾时回退候选即真边界，容器内结构词/对象头
先记待定、容器关闭到其深度以下撤销（平衡容器内
裸字样不截断）；缺 `endobj` 时体止于下一对象头
或 `trailer`/`xref`/`startxref`，不吞后续对象。
第 330 批接回退候选带深度（只列不修复）：此前
平衡容器内裸 `stream`/`endobj` 的回退候选残留，
后续另一不平衡容器遇结构词/文件尾时会被误认作
边界，截断字典或误认流。现候选带记录时深度，
容器关闭到该深度以下说明候选所在容器已平衡
关闭，撤销候选，撤销后后续容器内裸词可重新记
候选；候选所在容器始终未关闭时仍认候选。
第 332 批接容器栈深度不再封顶（只列不修复）：
此前栈深上限 1000、超出只计数，最内层种类按
栈顶近似，超深处不配对关闭符还会误减深度
（1001 层数组后一个 `>>` 被当成关数组），
容器内字样种类/深度与体边界回退候选深度都
可能报错。现种类/起始位置各存一条紧凑类型
数组（容量翻倍，内存与输入同阶），超深也
精确，不配对关闭符不弹错容器。
第 252 批接 `/Names` 其余名字树与页级 `/VP`、
`/PresSteps`（只列不应用不播放）：`/AP` 命名外观流
列键/对象号/Subtype/BBox/Matrix/流字节，外观流
排除正文、内容不导出；`/Templates` 命名页模板
列键/对象号/所在页（值引用页树内页时换算）/Type，
不实例化不生成新页；`/Renditions` 命名呈现列
键/对象号/`/S` 子类型/`/N` 名/有无媒体剪辑，
不播放、媒体内容不导出、嵌套流排除正文；三树
同名先到者胜、各上限 1000 条，成环/超深/坏形状
明示。页级 `/VP` 视口按页序列 Name/BBox/
Measure 子类型（只列不换算比例，未知键进
`custom`，上限 1000 个）；`/PresSteps` 演示步骤
按页序列 `/Dur` 时长与 `/NA`、`/PA` 动作类型，
动作只列类型绝不执行。无 Catalog 时页级两项
页树可用也照读。`inspect pdf` 文档设置行加
命名外观/模板/呈现与页视口/演示步骤计数，
段内逐条展示。
第 253 批接 `/Names` `/AlternatePresentations` 与
页级 `/Tabs`、`/Dur`、`/Trans`（只列不播放不应用）：
命名备选呈现列键/对象号/Type/`/S` 子类型/`/N` 名/
有无演示步骤，嵌套流排除正文、内容不导出，同名
先到者胜、上限 1000 条，成环/超深/坏形状明示。
页级显示设置按页序列（仅含三键之一的页才列）：
`/Tabs` 跳转顺序（R/C/S，未知原样列并警告）、
`/Dur` 显示时长（非负数）、`/Trans` 过渡列 `/S`
样式（未知原样列并警告）/`/D` 时长/`/Dm` 维度/
`/M` 运动/`/Di` 方向/`/SS` 缩放，未知键进
`custom`，形状不合明示忽略不猜；无 Catalog 时
页级显示设置页树可用也照读。`inspect pdf`
文档设置行加命名备选呈现/页显示设置计数，
段内逐条展示。
第 254 批接页级其余页键（只列不应用不渲染）：
`/Group` 透明度组列子类型/色彩空间名（数组取
首名）/孤立/镂空，`/SeparationInfo` 列分色页
（按页树换算）与设备色剂，`/TemplateInstantiated`
模板名、`/ID` 页标识、`/PZ` 首选缩放、
`/LastModified` 最后修改（日期规范化），
`/Metadata` 页元数据只报对象号/字节数、流排除
正文不导出，`/B` 文章珠、`/AF` 关联文件、
`/OutputIntents` 页级输出意图只计数；仅含其中
一键的页才列，未知键进 `custom`，形状不合明示
忽略不猜；无 Catalog 时页树可用也照读。
`inspect pdf` 文档设置行加页级其余页键计数，
段内逐条展示。
第 255 批接文件结构（只列不修复不重写）：
`fileStructure` 列文件字节数、`%PDF-` 头偏移、
二进制注释标记、行首 `%%EOF` 标记数与据此推导的
增量更新数（流内行首同字样可能多计）、startxref
次数与最后一个值、最新 trailer 的 `/Size`、`/ID`
两段（十六进制/字面量统一小写十六进制，形状不合
明示未读）与 `/Root` 对象号；头后线性化字典列
版本/声明长度/提示表/第一页对象与结束偏移/页数/
主 xref 偏移，`/L` 与实际长度不一致明示（可能
增量更新后未重线性化），无 `%%EOF`/头前前缀明示
警告。`inspect pdf` 摘要加文件结构行并展示文件
结构段。
第 256 批接加密字典清单与精确定位：此前全文任意位置
出现 `/Encrypt` 字样（正文/元数据提及也算）就整份
拒绝，且看不到加密方式/权限位。现只认最新 trailer
（xref 首段或回退时最后一个 trailer 字典）的
`/Encrypt`（引用或内联字典，增量更新以最新为准），
`describePdfEncryption` 只读列明 `Filter`/`SubFilter`/
`V`/`R`/`Length`/`P` 权限位解码（打印/修改/复制/
批注/填表/无障碍提取/组装/高清打印）/
`EncryptMetadata`/`StmF`·`StrF`·`EFF` 与 `/CF`
密码过滤器（方法/密钥字节数/触发时机/收件人数，
上限 100 个）；`O`/`U`/`OE`/`UE`/`Perms` 只报字节数、
密钥材料绝不导出，不试密码不解密，形状不合/引用
缺失明示警告。未加密返回 `null`；`extractPdfText`
与 `inspect pdf` 仍明示拒绝，错误信息带加密摘要。
第 257 批接 AcroForm 文档级设置与字段外观/约束（只列
不应用不填表）：此前只列字段名/类型/值，看不到阅读器
是否须重建外观、计算顺序、默认外观与字段约束。现结果
带 `acroForm`（`/NeedAppearances`、`/DA`、`/Q` 对齐、
`/CO` 计算顺序按字段全名列且定位不到明示跳过、`/DR`
默认资源字体名、未识别键只列名不列值；`/Fields` 缺失
或坏时设置仍列）；字段带 `/DA`、`/Q`（祖先向下继承、
再回退 AcroForm）、`/MaxLen`、`/TM` 导出映射名与
`/Ff` 类型专属标志解码（multiline/password/comb/
radio/pushbutton/combo/edit/sort/multiSelect 等）。
形状不合（DA 非字符串、Q 非 0/1/2、MaxLen 非正整数、
CO 非数组、DR 无字体字典）明示警告、字段缺省不猜；
`inspect pdf` 摘要与表单字段段同步展示。第 307 批扩
AcroForm 设置细节（只列不应用）：`acroForm` 带字典
对象号/内嵌标记、`/Fields` 对象号与顶层条目数、
`/SigFlags` 原值与已知位解码（containsSignatures/
appendOnly，未知位原样警告）、`/XFA` 形态（单流对象号
或包数组原始条目数，包细节见 `xfaPackets`）、`/CO`
原始条目数（含定位不到被跳过者）、`/DR` 对象号/内嵌、
已知资源类别逐类条目数与未识别键（只列名不列值）；
AcroForm 与 `/DR` 未识别键嵌套流排除正文抽取，
`/AcroForm`、`/Fields`、`/DR` 引用缺失明示不猜，
`inspect pdf` AcroForm 设置段同步展示。
第 258 批接批注细节（只列不应用不渲染）：批注条目带
`/NM` 名、`/Subj` 主题、`/M` 与 `/CreationDate` 日期
（规范化）、`/C` 与 `/IC` 颜色分量（0/1/3/4 个 0..1
数）、`/CA` 不透明度、`/Border` 与 `/BS` 边框/样式/
虚线、`/F` 标志位全解码（invisible/hidden/print/
noZoom/noRotate/noView/readOnly/locked/toggleNoView/
lockedContents）、`/QuadPoints` 四边形数、`/Vertices`
顶点数、`/InkList` 笔画与点数、`/H` 高亮模式、`/Name`
图标、`/IT` 意图、`/Open` 展开、`/State` 与
`/StateModel` 审阅状态、`/RT` 与 `/IRT` 回复关系、
`/StructParent` 结构父键；形状不合明示警告、字段缺省
不猜，`inspect pdf` 批注段同步展示。
第 205 批接只读 CLI：`nyra inspect pdf <file> [--max-chars <n>]`
展示版本/页数/文本层与 needsOcr/标题作者/ToUnicode 与
Differences 数/ObjStm 与 xref 计数/版面计数/警告与有界
文本（默认展示 20000 字符，截断明示，写旗标拒绝，绝不
改文件）；网关能力清单自动扩至 15 项。工具/网关写面
接线未做，真 Office/WPS 打开与真 PDF 语料未全量验证
（假文件守卫）。

## 公式求值与透视（第 145 批，core 先行；第 349/351/352/353/354/356/358 批扩函数）

`src/sheetCalc.ts` 补本地求值：四则/幂/百分/拼接/比较
（Excel 优先级，一元负号比 ^ 紧）、单元格与区域引用（含
跨表、带引号表名）、SUM/AVERAGE/COUNT/COUNTA/MIN/MAX/IF
（IF 惰性分支，未选分支不求值）。第 349 批再扩：逻辑
AND/OR/NOT/XOR/TRUE/FALSE（区域内只认布尔/数值格、文本与
空格忽略，无逻辑值报 `#VALUE!`）、错误处理 IFERROR/IFNA/
NA/ISERROR/ISNA/ISBLANK/ISNUMBER/ISTEXT/ISLOGICAL
（IFERROR/IFNA 回退分支惰性，IFNA 只吞 `#N/A`，循环引用
不被吞）、数值 ABS/INT/ROUND/ROUNDUP/ROUNDDOWN/MOD/
POWER/SQRT/COUNTBLANK（ROUND 按十进制数字串半值远离零，
MOD 结果符号随除数）、文本 LEN/LEFT/RIGHT/MID/UPPER/
LOWER/TRIM/CONCAT/TEXTJOIN/VALUE/EXACT/REPT/FIND（按
Unicode 码点计数，REPT 结果上限 32767 字符）。第 351 批加
条件聚合 COUNTIF/SUMIF/AVERAGEIF 与 COUNTIFS/SUMIFS/
AVERAGEIFS/MINIFS/MAXIFS：条件认比较符前缀（`">25"`、
`"<>x"`）、文本通配 `*`/`?` 与 `~` 转义（不分大小写）、
`"="` 空格、`"<>"` 非空，数值条件只比数值格、数值文本格
与数值条件相等，条件里的日期文本只按文本比较不按日期
解析；SUMIF/AVERAGEIF 求和区可省，尺寸与条件区不同时自
左上角锚定扩区，IFS 各条件区与值区尺寸须一致、不合报
`#VALUE!`；值区只认数值格，SUM 无命中回 0、AVERAGE 无
命中 `#DIV/0!`、MINIFS/MAXIFS 无命中回 0。第 352 批加
查找引用 INDEX/MATCH/VLOOKUP/HLOOKUP/XLOOKUP/XMATCH：
精确匹配同类型才等（数值文本不等于数值、文本不分大小写、
通配只对文本查找值），近似匹配按 Excel 类型序找最接近者、
重复取末位（Excel 假定已排序用二分，未排序本实现全扫取
最接近者、确定性明示），命中空格回 0，XLOOKUP 未找到
回退分支惰性；INDEX 整行/整列与 XLOOKUP 多列返回的溢出
结果不支持、明示 `#VALUE!`。第 353 批加日期/时间
DATE/TIME/YEAR/MONTH/DAY/HOUR/MINUTE/SECOND/WEEKDAY/
WEEKNUM/ISOWEEKNUM/EDATE/EOMONTH/DATEDIF/DATEVALUE/
TIMEVALUE/NETWORKDAYS/WORKDAY：Excel 1900 日期系统
（序列 1 = 1900-01-01，序列 60 是假闰日 1900-02-29，
与已存序列值对齐不纠正），DATE 年份 0–1899 加 1900、
月日越界滚动，TIME 超过一天回绕，EDATE/EOMONTH 月末
钳制并保留时间，DATEDIF 认 Y/M/D/YM/YD/MD 六单位，
DATEVALUE 只认年月日在前的写法（`2024-01-31`、
`2024年1月31日`，月/日/年歧义写法不猜报 `#VALUE!`），
NETWORKDAYS/WORKDAY 跳周末与假期区（假期落在周末不
重复扣）。第 356 批补
LOOKUP 向量/数组式（一律近似匹配、重复取末位，数组宽于
高搜首行回末行、否则搜首列回末列，小于全部 `#N/A`）、
NETWORKDAYS.INTL/WORKDAY.INTL（周末认数字代码 1–7/11–17
与七位 0/1 字符串周一至周日，全周周末时 WORKDAY.INTL
报 `#NUM!`）与 YEARFRAC（basis 0 美式 30/360、1 实际/实际
按年分段、2 实际/360、3 实际/365、4 欧式 30/360，开始
晚于结束时交换）。第 354 批加
TEXT 格式码与 FIXED/DOLLAR：格式串按分号分正/负/零/文本
四段，数值段认 `0`/`#`/`?` 占位、千分位逗号、尾随逗号
缩放（每逗号除 1000）、百分号、科学计数 `E+`/`E-`、引号
字面量、反斜杠转义、`_x` 留空格宽、`*x` 填充（文本语境
零宽）、颜色/区域方括号忽略、`[$¥-804]` 一类货币符号
保留；日期段认 `yyyy`/`yy`、`mmmm`/`mmm`/`mm`/`m`（h 后
或 s 前的 m 是分钟）、`dddd`/`ddd`/`dd`/`d`、`h`/`hh`、
`s`/`ss` 与 `.000` 小数秒、`AM/PM` 与 `A/P`、`[h]`/`[m]`/
`[s]` 累计时长，月/星期名默认英文，负数套日期
格式回 `########`；DBNum 等不支持的格式码明示 `#VALUE!`。
第 361 批补 TEXT 区域语言：`[$-804]`/`[$¥-804]` 一类
方括号里的 LCID 十六进制区域码定月/星期名
（`mmmm`/`mmm`/`dddd`/`ddd`/`mmmmm` 首字）与 `AM/PM`
（中/日/韩本地化，其余区域仍 AM/PM），收中（简/繁）/
英/德/法/西/意/葡/荷/俄/波/瑞/土/日/韩区域；同段两个
不同区域码、认不出的区域码明示 `#VALUE!` 不猜，
`[$-x-sysdate]`/`[$-x-systime]` 系统区域未知按英文。
第 437 批扩区域表：新增捷/丹/希/芬/匈/挪/乌/越/印尼/
马来十区域（月/星期名与本地化 AM/PM、分隔符随区域），
及 de-CH/AT、fr-BE/CA/CH、it-CH、nl-BE、pt-PT、
zh-HK/MO/SG、en-NZ/IE/ZA 地区变体别名（名字同语言，
分隔符按地区：瑞士千分位撇号、法加千分位不换行空格）；
表外区域码（如 42E）仍明示 `#VALUE!` 不猜。
第 363 批区域再管分隔符：小数点/千分位按区域交换
（德/西/意/葡/荷/土小数逗号、千分位点，法小数逗号、
千分位窄不换行空格，俄/波/瑞小数逗号、千分位不换行
空格，中/英/日/韩小数点、千分位逗号）；格式串里的
`.` 与 `,` 仍是规范语法（尾随逗号缩放不变），只换输出
分隔符，日期段小数秒的点同理，分数斜杠/百分号不变。
第 358 批补 TEXT 条件段与分数格式：段首 `[>100]`/`[<=-1.5]`/
`[<>0]` 一类条件（可与颜色方括号任意先后），最多两条件、
第三段为 else、第四段为文本，条件模式下负号不自动加、须在
格式里明写，无 else 且不命中明示 `#VALUE!` 不猜回退显示；
分数 `# ?/?` 带分数、`?/?` 假分数、`# ??/??` 按分母位数
逼近（误差最小、并列取分母小者）、`# ?/8`/`# ?/10` 固定
分母，分数与百分号/小数点/科学计数混用明示不支持。
FIXED/DOLLAR 按 `#,##0.00`
一类口径，小数位可为负（按十/百位舍入）。xlsx 的
`_xlfn.` 前缀函数名剥前缀后认。区域聚合忽略文本格，直接
标量参数尝试数值强转。循环引用报 `#CYCLE!` 并带引用链；
除零 `#DIV/0!`、未知函数 `#NAME?`、缺表/越界 `#REF!`、
文本运算与参数个数不合 `#VALUE!`，单格错误进清单不拖垮整表。
`evaluateXlsxBuffer` 整簿重算不信缓存值；`pivotXlsxBuffer`
先重算再按行字段（可选列字段）透视 sum/count/average/
min/max，总计从原始记录算（average 不拿组均值再平均），
字段按表头文本或列字母定位、对不上明示报错，
`exportPivotMarkdown` 出 Markdown 表。第 365 批加定义名：
工作簿级与表级作用域（表级优先，`Sheet!Name`/`'表 名'!Name`
限定引用认，名字不分大小写、中文名认），定义可为常量/单格/
区域/表达式/另一名字，区域定义保留行列尺寸供 INDEX/
VLOOKUP/条件聚合对齐，名字循环与名↔格循环报 `#CYCLE!`，
不存在报 `#NAME?`，指向外部工作簿报 `#REF!`；名字不合法
（引用形状/TRUE/FALSE/R/C）、同作用域重复、表级作用域表不
存在明示抛错。`evaluateWorkbook`/`pivotWorkbook` 以可选参数
收定义名，`evaluateXlsxBuffer`/`pivotXlsxBuffer` 解析
workbook.xml 的 definedNames（`localSheetId` 定表级，
`_xlnm.` 内置名跳过、hidden 名照常收）；定义里的相对引用按
调用表解析（xlsx 定义通常带表名限定）。第 367 批加共享公式
展开：xlsx 同组公式只在主格存原文、从属格只有
`<f t="shared" si="N"/>`，此前从属格无公式、静默用缓存值；
现按主格→从属格行列偏移平移相对引用（绝对 `$` 部分不动，
整列 `A:B`/整行 `1:1` 只平移相对端，越界整引用变 `#REF!`），
字符串字面量/引号表名/结构化引用方括号/函数名/定义名不平移，
展开后公式供 inspect 与重算共用；缺 `si`/同 `si` 多个主公式/
找不到主公式明示抛错，不静默用缓存。公式里的错误字面量
（`#REF!`/`#N/A`/`#DIV/0!` 等）按原错误码求值，IFERROR/IFNA
可接住。第 369 批加整列/整行引用求值（`A:B`、`$1:$2`、
`表名!A:B`、`'表 名'!1:2`，反向端点认）：只展开到目标表
已用范围（范围外全是空格，聚合/查找/条件聚合结果与全展开
一致；已用范围格数超区域上限仍明示 `#VALUE!`），
INDEX/VLOOKUP/HLOOKUP 序号越过已用范围但未越 Excel 边界
（1048576 行/16384 列）回空格 0、越界 `#REF!`，
COUNTBLANK 整列/整行按全尺寸算空格；混合端 `A1:B`、
越界端（`XFE:XFE`、`0:0`）明示 `#REF!`，定义名可指向
整列。第 397 批补条件聚合整列/整行全尺寸口径：认空格的
条件（`"="`、`""` 与 `"<>x"` 一类不等条件）对
COUNTIF/COUNTIFS 按概念全尺寸计数（整列 1048576 行、
整行 16384 列，同 COUNTBLANK 口径），跨表整列/整行已用
范围不同时短边补空格对齐，SUMIF/AVERAGEIF 求和区在条件
区已用范围之外的值（条件格为空格且命中）照常计入，
SUMIFS/AVERAGEIFS/MINIFS/MAXIFS 同样跨表对齐；概念
尺寸不一致（整列对显式区域、整列对整行）仍明示
`#VALUE!`。第 389 批加
三维引用与双端表名：`Sheet1:Sheet3!A1:B2`、
`'表 1:表 3'!A1`、`Sheet1!A1:Sheet3!B2` 按工作簿表序
展开两端表之间全部表（端点顺序反了照认，含整列/整行
形态，定义名可指向三维区域，共享公式平移的表名前缀
此前已认此形态）；聚合类函数跨表扁平收集，
COUNTBLANK 整列/整行按表数乘全尺寸；需要行列尺寸的
函数（VLOOKUP/条件聚合/SUMPRODUCT/成对统计等）
与 ISFORMULA/FORMULATEXT 对三维引用明示 `#VALUE!`
不猜，端点表不存在
`#REF!`，同表两端退化普通区域。第 391 批加 INDEX
area_num 与联合引用：`(A1:B2,D1:E2)` 括号内逗号分隔
多区，INDEX 按区序选区、三维引用按表序选表（缺省
第一区、area_num 越界 `#REF!`、只求值选中区，定义名
指向联合/三维同样认）；聚合类函数对联合扁平收集
（重叠区重复计），COUNTBLANK 逐区按全尺寸求和；
需要行列尺寸的其余函数对联合明示 `#VALUE!`，联合区
非引用明示 `#VALUE!`。第 393 批加交集运算符
（空格）：`SUM(A1:C3 B2:D4)` 取重叠区，整列/整行
（`A:C 2:2`）、三维表集（表集取交）、联合分配
（空区丢弃）、定义名都认，空交集 `#NULL!`、两端
非引用（常量定义名等）明示 `#VALUE!`；单区交集
保留行列尺寸供 INDEX/VLOOKUP/条件聚合用，多区
交集 INDEX 按 `area_num` 选区、其余尺寸函数明示
不猜，COUNTBLANK 按重叠区全尺寸算；运算符/逗号
两侧的普通空白不误认交集。第 395 批加隐式交集
`@` 运算符：`@A1:A10` 按公式所在行取格、`@A1:J1`
按公式所在列取格、二维区域按行列交点取格，公式
行/列落在区域外 `#VALUE!`（同 Excel）；整列/整行、
跨表、定义名（指向区域或指向 `@`）、联合/交集都认，
多区同时命中明示 `#VALUE!` 不猜，`@` 标量/标量函数
结果原样透传，`@@` 叠写认；被引用公式格里的 `@`
用它自己的行列，自引用照常 `#CYCLE!`；TYPE 回交点
值类型、ISREF/ISFORMULA 按交点格判。第 401 批加结构化
引用：`Table[列]` 数据区单列、`Table[[#All]/[#Data]/
[#Headers]/[#Totals]]` 整段、`Table[@列]` 与
`Table[[#This Row],[列]]` 本行、`Table[[列1]:[列2]]`
列区间、段与列组合（`[[#Totals],[列]]`）、裸表名回
数据区；列名特殊字符单引号转义（`']`/`'[`/`'#`/`'@`/
`''`）认，列名不分大小写，行列尺寸保留供 INDEX/
VLOOKUP/条件聚合/SUMPRODUCT 对齐，交集/联合/隐式交集
与 TYPE/ISREF/ISFORMULA 同口径，定义名可指向结构化
引用。表/列不存在与规格不合明示 `#REF!`（列不存在附
现有列清单），无表头/汇总行时 `#Headers`/`#Totals`
明示 `#REF!`，本行公式格不在数据区明示 `#VALUE!`。
`evaluateWorkbook`/`pivotWorkbook` 以可选参数收表格
（名/所在表/整表区域/表头与汇总行/列名，列名缺省读
表头行、空表头与无表头按 `ColumnN`），重名/列名个数
对不上/列名重复/无数据行明示抛错；
`evaluateXlsxBuffer`/`pivotXlsxBuffer` 解析每张表的
tableParts 与 tables/tableN.xml（name/ref/
headerRowCount/totalsRowCount/tableColumn 列名）。
第 403 批补表内隐式表名与 SUBTOTAL：公式格在表格内
（含表头/汇总行）时可省略表名写 `[@列]`/`[列]`/
`[[#Totals],[列]]`/`[[列1]:[列2]]`，按公式格所在
表格解析（定义名里的隐式引用按调用格）；公式格不在
任何表格内明示 `#REF!`、落在多张重叠表格内明示
`#VALUE!` 不猜，本行不在数据区仍 `#VALUE!`。
`SUBTOTAL(function_num,ref,...)` 认 1–11/101–111
（AVERAGE/COUNT/COUNTA/MAX/MIN/PRODUCT/STDEV/
STDEVP/SUM/VAR/VARP，编号向零截断、不合 `#VALUE!`），
引用区内顶层为 SUBTOTAL 的嵌套小计格整格忽略且不
求值（其错误不污染外层，表达式结果照计），多引用/
联合/定义名/结构化引用都认，直接标量尝试数值强转
（汇总行 `SUBTOTAL(109,[列])` 照常算数据区）。
第 405 批加 `AGGREGATE(function_num,options,...)`：
function_num 1–13 认多引用（AVERAGE/COUNT/COUNTA/MAX/
MIN/PRODUCT/STDEV.S/STDEV.P/SUM/VAR.S/VAR.P/MEDIAN/
MODE.SNGL），14–19 认单数组加必填 k（LARGE/SMALL/
PERCENTILE.INC/QUARTILE.INC/PERCENTILE.EXC/
QUARTILE.EXC，口径同同名函数）；options 0–7 中 0–3
忽略引用区内顶层为 SUBTOTAL/AGGREGATE 的嵌套格（整格
忽略且不求值），2/3/6/7 忽略错误值（引用区内公式格的
错误与直接标量表达式的错误都忽略，循环引用不吞）。
编号与 options 向零截断、不合 `#VALUE!`；多引用/联合/
定义名/结构化引用都认，区内只认数值格（COUNTA 只
计数），直接标量尝试数值强转。
第 407 批补隐藏行/筛选元数据：`SheetInput` 的
`hiddenRows`（手工隐藏）与 `filteredRows`（筛选隐藏）
分开记（行号须为 1–1048576 整数，不合法明示抛错）；
SUBTOTAL 1–11 只忽略筛选行、照计手工隐藏行，
101–111 两者都忽略，AGGREGATE 奇数 options（1/3/5/7）
两者都忽略、偶数照计（同 Excel，被忽略行整行不求值、
行内错误不污染外层；隐藏列不影响）。xlsx 由
`evaluateXlsxBuffer`/`pivotXlsxBuffer` 解析 row 的
hidden 属性与 autoFilter：autoFilter 带 filterColumn
（已应用筛选）时其数据区内的隐藏行按筛选行计，区外
按手工隐藏计，表格 autoFilter 同口径；只有筛选按钮
（空 autoFilter）时隐藏行仍按手工计。文件里筛选区内
手工隐藏与筛选隐藏都只写 hidden=1、分不出，同区一律
按筛选计。第 409 批补按筛选条件重算隐藏行：解析
autoFilter 的 filterColumn 条件，用求值后的单元格值
重算数据行是否被筛掉（hidden 属性过期、生成器没写
hidden 时照条件筛；通过筛选却 hidden=1 的行只能是
手工隐藏，与筛选隐藏分开记）。认 `filters` 值清单
（含 `blank` 空格与 `dateGroupItem` 日期分组，文本
不分大小写）、`customFilters`（与/或，`equal`/
`notEqual` 认 `*`/`?` 通配与 `~` 转义，其余比较符
数值优先、文本不分大小写）、`top10`（项数/百分比，
百分比按 floor（数值格数×百分比）且至少 1、截止值
并列全保留，同 Excel）、`dynamicFilter` 的
`aboveAverage`/`belowAverage`（严格大于/小于数值
均值）；多列条件取与，表格 autoFilter 同口径。
第 421 批补 `dynamicFilter` 日期类：`today`/
`yesterday`/`tomorrow`、`thisWeek`/`lastWeek`/
`nextWeek`（周日起算）、`thisMonth`/`lastMonth`/
`nextMonth`、`thisQuarter`/`lastQuarter`/
`nextQuarter`、`thisYear`/`lastYear`/`nextYear`、
`yearToDate`（本年 1 月 1 日至今日）、`Q1`–`Q4`/
`M1`–`M12`（只认季度/月份、不限年份，同 Excel）；
锚点为求值时钟（`SheetEvalOptions.now` 注入点，
缺省系统本地日期），只比日期部分、时刻不计，
非数值格不通过。第 423 批补 `colorFilter`：按
`dxfId` 指向 `styles.xml` 的 dxfs 填充色（`cellColor`
缺省）或字体色（`cellColor="0"`），与格的直接样式
颜色比对——格 `s` 优先、行 `s`（须 `customFormat`）
次之、列 `style` 兜底，经 `cellXfs` 的 fill/font 取色
（solid 填充取 fgColor、图案填充取 bgColor，dxf 填充
取 bgColor）；颜色规格（rgb/theme+tint/indexed/auto）
须全等才算同色（条件格式显示色见第 433 批，表格
样式显示色仍不算）。
dxf 定位不到、无对应颜色或无 `styles.xml` 时整段退回。
第 427 批解析 `xl/theme/theme1.xml` 的 clrScheme 主题
色板：theme 索引（0=lt1、1=dk1、2=lt2、3=dk2、
4–9=accent1–6、10=hlink、11=folHlink，认 srgbClr 与
sysClr 的 lastClr）按色板色加 tint（HSL 亮度折算，
正值向白、负值向黑，同 Excel）换算成 rgb 再比对，
theme 与等值 rgb 互认（6 位 rgb 补 FF 透明度）；无
主题文件或索引不在色板内时仍按 theme 规格全等比对，
不猜。第 429 批 indexed 0–63 按 ECMA 默认色板换算
rgb（`styles.xml` 的 `colors/indexedColors` 按书写序
逐项覆盖、短清单尾部仍用默认板），与 rgb/theme 互认；
64/65 系统前景/背景色与越界索引无固定 rgb，仍按
indexed 规格全等比对。第 433 批补条件格式显示色：
覆盖筛选列的 CF 规则按 `priority` 合并盖过直接样式
（填充/字体各自取最高优先级命中规则的 dxf 色，
`stopIfTrue` 命中后截断），显示色再与目标比对。规则
认 `cellIs`（公式逐格相对平移求值、空格按 0 比）、
`expression`（公式真值）、`containsText` 四算子
（文本不分大小写）、`duplicateValues`/
`uniqueValues`（规则区内计数、空格不计）、`top10`
（项数/百分比、并列全保留）、`aboveAverage`
（含 `equalAverage`/`stdDev`，总体标准差）、
`containsBlanks`/`containsErrors` 及否定式、
`timePeriod`（以求值时钟为锚，含 `last7Days`）。
`colorScale`/`dataBar` 或未知类型规则覆盖筛选列
数据区时显示色算不出、整段退回；表格样式显示色
仍不算。第 425 批补 `iconFilter`：
按同表条件格式 iconSet 规则（`iconSet` 名相同、sqref
覆盖筛选列）算每格显示图标——cfvo 阈值认
`num`/`percent`/`percentile`/`min`/`max`（`percent`
按规则区数值 min–max 折算，`percentile` 按
PERCENTILE.INC 线性插值），值落入的档位（低于首阈值
按首档）即图标序，`reverse="1"` 时序反转；非数值格
与规则区外格无图标不通过。无匹配规则、同名多条、
cfvo 个数与图标数不合时整段退回。第 431 批补
`formula` 阈值与自定义 `cfIcon`：`formula` 公式文本
即以 sqref 覆盖区左上角为锚点写就的引用，原样整簿
求值（x14 写法公式在 `xm:f` 子元素），结果须数值，
错误或非数值整段退回；`cfIcon` 清单（标准 `iconSet`
内或 x14 扩展规则，x14 与标准孪生规则同时命中时取
x14）逐档给出实际显示的图标集与序，筛选条件按显示
图标比对（基础集图标未显示则无匹配退回），清单个数
与档数不合、未知集或图标越界整段退回。未知
`dynamicFilter` type 等
不支持的条件整段退回 hidden
口径不猜；top10/平均列无数值时同样退回。公式格用
初步求值（旧可见性口径）的值判筛选，筛选列本身含
SUBTOTAL 时不迭代。
第 371 批加统计
函数 PRODUCT/SUMSQ/SUMPRODUCT/MEDIAN/MODE.SNGL/
STDEV.S·STDEV.P/VAR.S·VAR.P/DEVSQ/AVEDEV/GEOMEAN/
HARMEAN/TRIMMEAN/LARGE/SMALL/PERCENTILE.INC·EXC/
QUARTILE.INC·EXC/RANK.EQ·RANK.AVG/SKEW/KURT（旧名
MODE/STDEV/STDEVP/VAR/VARP/PERCENTILE/QUARTILE/RANK
同认，`_xlfn.` 前缀剥后认）：样本口径分母 n-1、总体 n，
方差两遍算避大数相消；MEDIAN 偶数个取中间两数均值、无
数值 `#NUM!`，MODE 并列取先出现者、无重复 `#N/A`，
GEOMEAN/HARMEAN 有非正数 `#NUM!`，TRIMMEAN 剔除总数
向下取偶数两端各半，PERCENTILE.INC 认端点 0/1、EXC 不认
且名次越界 `#NUM!`（QUARTILE 同口径，EXC 只认 1–3），
RANK 并列 EQ 取最高名次、AVG 取平均名次，排名值不在
区域内也按位置排；SUMPRODUCT 各区尺寸须一致、不合
`#VALUE!`，区内文本/布尔/空格按 0，整列/整行跨表已用
范围不同时短边补空格对齐。第 373 批补统计第二步：
A 变体 AVERAGEA/MINA/MAXA/STDEVA/STDEVPA/VARA/VARPA
（区内文本含数值文本按 0、TRUE 按 1、FALSE 按 0、空格
忽略；直接标量数值文本强转、其余文本按 0），
PERCENTRANK.INC·EXC（旧名 PERCENTRANK 同 INC；两值之间
线性插值、恰等重复值取首个位置，越界 `#N/A`，
significance 截断不四舍五入、缺省 3 位，INC 单值
`#DIV/0!`），CORREL/COVARIANCE.S·P（旧名 COVAR 同 P）
与回归 RSQ/SLOPE/INTERCEPT/STEYX/FORECAST.LINEAR
（旧名 FORECAST 同认）：成对只保留两边都是数值格的对，
两区尺寸不一致 `#N/A`，整列/整行跨表已用范围不同时
短边补空格对齐，常数侧/自变量常数 `#DIV/0!`，STEYX
至少 3 对。第 375 批加分布函数：NORM.S.DIST·INV/
NORM.DIST·INV/STANDARDIZE/PHI/GAUSS、T.DIST·RT·2T/
T.INV·2T、CHISQ.DIST·RT/CHISQ.INV·RT、F.DIST·RT/
F.INV·RT、EXPON.DIST、LOGNORM.DIST·INV、GAMMA.DIST·
INV、BETA.DIST·INV（认可选上下界）、WEIBULL.DIST、
BINOM.DIST·INV、POISSON.DIST、NEGBINOM.DIST，旧名
NORMSDIST/NORMSINV/NORMDIST/NORMINV/TDIST/TINV/
CHIDIST/CHIINV/FDIST/FINV/EXPONDIST/LOGNORMDIST/
LOGINV/GAMMADIST/GAMMAINV/BETADIST/BETAINV/WEIBULL/
BINOMDIST/CRITBINOM/POISSON/NEGBINOMDIST 同认
（`_xlfn.` 前缀剥后认）。自由度与计数参数向零截断
（Excel 口径），概率/标准差/形状参数等域外回 `#NUM!`，
端点密度无界（形状参数小于 1 且 x 在端点）明示
`#NUM!` 不回无穷。数值核心为正则化不完全伽马/贝塔
（级数与连分式）、正态逆有理逼近加 Halley 精修、其余
逆函数对单调 CDF 二分求解，不引外部库。第 377 批补
其余分布与检验函数：HYPGEOM.DIST（旧名 HYPGEOMDIST
只回概率质量；样本成功数低于可行下限回 0，累积求和
项数超 5000000 明示 `#NUM!` 不近似）、BINOM.DIST.RANGE
（省略上限为恰等概率）、CONFIDENCE.NORM·T（旧名
CONFIDENCE 同 NORM，T 样本大小至少 2）、Z.TEST（旧名
ZTEST；省略 sigma 用样本标准差，单尾按均值方向）、
T.TEST（旧名 TTEST；type 1 配对、2 等方差合并、3 Welch
不等方差且自由度不取整，单尾取双尾之半）、F.TEST
（旧名 FTEST，双尾方差比）、CHISQ.TEST（旧名 CHITEST；
两区尺寸须一致不合 `#N/A`，自由度按（行-1）（列-1）
算、至少 2 行 2 列，期望值为 0 回 `#DIV/0!`），与
GAMMA（负非整数经反射公式，非正整数 `#NUM!`）/
GAMMALN·GAMMALN.PRECISE/FISHER/FISHERINV。检验的区域
内只认数值格（文本/布尔/空格忽略，配对与卡方按成对
数值），计数参数向零截断，参数域外 `#NUM!`。第 379 批
加财务函数：年金 PV/FV/PMT/IPMT/PPMT/CUMIPMT/
CUMPRINC/NPER/RATE、现金流 NPV/IRR/MIRR/XNPV/XIRR、
利率换算 EFFECT/NOMINAL、折旧 SLN/SYD/DDB/DB/VDB、
FVSCHEDULE、DOLLARDE/DOLLARFR，此前全回 `#NAME?`。
nper/per/计数类参数向零截断，type 非零按期初付（期初付
首期 IPMT 为 0）；现金流区域内只认数值格（文本/布尔/
空格忽略，直接标量强转），XNPV/XIRR 值与日期按位置
配对只认数值格（空格值按 0、空格日期按序列 0），日期
向零截断、早于首个日期 `#NUM!`，两区个数不一致
`#VALUE!`；RATE/IRR/XIRR 先自 guess（缺省 10%）牛顿
迭代，不收敛再在 (-1, ∞) 扫描变号区间二分，无根
`#NUM!` 不猜，IRR/XIRR 现金流无正负值 `#NUM!`、MIRR
无正负值 `#DIV/0!`；DB 折旧率按 Excel 口径四舍五入到
千分位，month 小于 12 时可算 life+1 期；VDB 默认在
直线法大于余额递减时切换（no_switch 可关），起止期可
为小数按比例折。第 381 批加债券类：付息日 COUPDAYBS/
COUPDAYS/COUPDAYSNC/COUPNCD/COUPNUM/COUPPCD、
PRICE/YIELD/ACCRINT/ACCRINTM/DURATION/MDURATION、
折价证券 DISC/INTRATE/RECEIVED/PRICEDISC/YIELDDISC/
PRICEMAT/YIELDMAT、国库券 TBILLEQ/TBILLPRICE/
TBILLYIELD，此前全回 `#NAME?`。付息日自到期日按
12/frequency 个月向前锚定（月末钳制、锚定日保留）；
basis 0 美式 30/360、1 实际/实际、2 实际/360、3 实际/
365、4 欧式 30/360，付息期天数按 basis 取 360/f（0/2/4）、
365/f（3）或实际期长（1）；frequency 只认 1/2/4、basis
只认 0–4（向零截断），结算日不早于到期日或利率/价格/
面值域外 `#NUM!`。PRICE 只剩一期付息时按单利折现，
YIELD 对 PRICE 单调二分求逆（可为负）；ACCRINT 的
calc_method 为真（缺省）自发行日计、为假自
first_interest 计（晚于结算日为负），按准付息期分段
求和；TBILLEQ 超半年按半年复利加零头单利解等值收益
率。第 399 批补不规则首/末期 ODDFPRICE/ODDLPRICE/
ODDFYIELD/ODDLYIELD，此前全回 `#NAME?`：首期按
first_coupon 锚定的准付息期分段（短首期一段、长首期
多段），首期付息额与应计利息按 Σ 段天数/准付息期天数
（basis 口径）折算，折现指数为结算日至首期付息的准
付息期数加后续整期；须到期日>首期付息日>结算日>发行
日，首期恰一整期、first_coupon 不在到期日付息表上明示
`#NUM!`。末期只剩一笔到期付款，按 last_interest 锚定
的准付息期分段折算末期付息额与应计利息，单利折现
（同 PRICE 单期口径），须到期日>结算日>末期付息日，
末期恰一整期照常计算。ODDFYIELD 对 ODDFPRICE 二分
求逆（可为负），ODDLYIELD 代数求逆。第 383 批加数学/
三角与工程函数：
PI、SIN/COS/TAN/ASIN/ACOS/ATAN/ATAN2（Excel 参数序
x 在前、y 在后，两参数同零 `#DIV/0!`）/ACOT/SEC/CSC/
COT、双曲 SINH/COSH/TANH/ASINH/ACOSH/ATANH/ACOTH/
SECH/CSCH/COTH、DEGREES/RADIANS、EXP/LN/LOG（底数
缺省 10、底数为 1 `#DIV/0!`）/LOG10/SQRTPI、SIGN、
TRUNC（小数位可为负）、EVEN/ODD（远离零，ODD(0)=1）、
CEILING/FLOOR 旧口径（正数配负基数 `#NUM!`，负数时
基数符号定方向）与 CEILING.PRECISE/ISO.CEILING/
FLOOR.PRECISE（基数符号忽略）/CEILING.MATH/FLOOR.MATH
（基数缺省 1，mode 非零时负数反向）、MROUND（数值与
倍数符号须相同、半值远离零）、QUOTIENT、GCD/LCM
（区域内只认数值格、参数向零截断、负数 `#NUM!`）、
FACT/FACTDOUBLE、COMBIN/COMBINA/PERMUT/
PERMUTATIONA、MULTINOMIAL、SERIESSUM、成对平方和
SUMX2MY2/SUMX2PY2/SUMXMY2（两区尺寸须一致不合
`#N/A`、只认两边都是数值格的对），此前全回 `#NAME?`。
工程函数 DELTA/GESTEP、ERF/ERF.PRECISE/ERFC/
ERFC.PRECISE（经不完全伽马）与进制转换 DEC2BIN/
DEC2OCT/DEC2HEX/BIN2DEC/OCT2DEC/HEX2DEC/BIN2OCT/
BIN2HEX/OCT2BIN/OCT2HEX/HEX2BIN/HEX2OCT：位宽
二进制 10 位/八进制 30 位/十六进制 40 位，负数以目标
位宽补码的 10 位数字串表示（places 忽略），满 10 位且
最高位为 1 的输入按补码读作负数，places 小于所需位数
或数字串不合法 `#NUM!`。第 385 批加复数与贝塞尔函数：COMPLEX/IMREAL/
IMAGINARY/IMABS/IMARGUMENT/IMCONJUGATE/IMSUM/IMSUB/
IMPRODUCT/IMDIV/IMPOWER/IMSQRT/IMEXP/IMLN/IMLOG10/
IMLOG2/IMSIN/IMCOS/IMTAN/IMSINH/IMCOSH/IMSEC/IMCSC/
IMCOT/IMSECH/IMCSCH 与 BESSELI/BESSELJ/BESSELK/
BESSELY，此前全回 `#NAME?`。复数文本认 x+yi / x+yj
（纯实数、纯虚数、系数 1 可省、科学计数认，后缀大小写
不敏感、输出小写），同一调用 i 与 j 混用明示 `#VALUE!`，
输出后缀随参数（纯实数缺省 i），格式不合 `#VALUE!`，
IMARGUMENT(0) `#DIV/0!`，IMDIV 除零与 IMLN(0) 等域外
`#NUM!`，分量按 15 位有效数字格式化。贝塞尔阶数向零
截断、负阶 `#NUM!`，BESSELJ/BESSELI 负 x 按 (-1)^n
奇偶性，BESSELK/BESSELY 的 x 须为正；数值核心为
Miller 向下递推、级数、Hankel 渐近式与积分表示，
极大阶/参数明示 `#NUM!` 不近似。第 387 批补其余标量
函数：选择 IFS/SWITCH/CHOOSE（惰性，未选分支不求值；
IFS 无真条件、SWITCH 无匹配且无缺省回 `#N/A`，SWITCH
匹配文本不分大小写）、文本 SUBSTITUTE（可指定实例，
旧文本为空回原文）/REPLACE/SEARCH（通配 `*`/`?` 与
`~` 转义、不分大小写）/PROPER/CHAR/CODE（按 Windows
ANSI 口径，128–159 段认 CP1252 映射，如 CHAR(128)
为 €）/UNICHAR/UNICODE/CLEAN（去 0–31 控制字符）/
NUMBERVALUE（小数点/千分位分隔符可指定，尾随 `%`
逐个除 100，空文本回 0）/TEXTBEFORE/TEXTAFTER（实例
数可为负自末尾数，match_mode 1 不分大小写，match_end
1 把文本末尾当分隔符，未找到无 if_not_found 回
`#N/A`，空分隔符按文本边界匹配）/T、信息 TYPE（数值
1/文本 2/逻辑 4/错误 16/区域 64，空格按数值 1）/
ISNONTEXT/ISREF（只看引用形状不求值，定义名指向引用
亦认）/ISFORMULA/FORMULATEXT（区域取左上角，整列/
整行与非引用明示 `#VALUE!`，无公式 FORMULATEXT 回
`#N/A`）/N、位运算 BITAND/BITOR/BITXOR/BITLSHIFT/
BITRSHIFT（参数须在 0–2^48-1，移位量为负反向，结果
越界 `#NUM!`）与 BASE/DECIMAL（进制 2–36，BASE 可
补零到最小长度）、日期差 DAYS/DAYS360（method 真为
欧式、假为美式 30/360，开始晚于结束回负数），此前全
回 `#NAME?`。第 411 批补易失函数 TODAY/NOW/RAND/
RANDBETWEEN：时钟与随机源可经求值选项
（`SheetEvalOptions` 的 `now`/`random`，
`evaluateWorkbook`/`pivotWorkbook` 与
`evaluateXlsxBuffer`/`pivotXlsxBuffer` 都收）注入，
缺省系统本地时钟与 `Math.random`；整簿求值开始时定格
时钟（同一次求值内 TODAY/NOW 一致，求值途中改原
`Date` 对象不影响本轮），TODAY 只回日期序列、NOW 带
日内小数（含毫秒）；RAND 每次调用独立抽取（被引用格
备忘只抽一次，惰性分支不抽），RANDBETWEEN 参数向零
截断、下限大于上限 `#NUM!`；注入随机源回 `[0,1)` 之外
明示 `#NUM!` 不钳制，`now` 不是合法日期明示抛错。
筛选初步求值与正式求值共用注入时钟，随机源两轮各自
抽取（易失格筛选值与正式值可不同，同 Excel 重算口径）。
第 413 批加数组常量 `{1,2;3,4}`：逗号分列、分号分行，
元素只认数值（可带正负号与百分号）/文本/TRUE/FALSE/
错误字面量，引用/定义名/函数调用/嵌套数组/空元素明示
`#VALUE!` 不猜，各行列数须一致。聚合类函数扁平收集
（布尔与文本元素按区域口径忽略），INDEX/VLOOKUP/
HLOOKUP/MATCH/XLOOKUP/条件聚合/SUMPRODUCT/成对统计
保留行列尺寸对齐，定义名可指向数组常量，TYPE 回 64、
ISREF 回 FALSE。错误元素整组求值时按原错误码传播
（同区域内错误格口径，未做逐元素错误值，INDEX 选非
错误元素同样传播），AGGREGATE 忽略错误时逐元素跳过
错误元素、其余照计。溢出结果仍不支持、明示
`#VALUE!`。第 415 批加数组运算：二元/一元运算符
（四则/幂/百分/拼接/比较）对数组常量/区域/结构化
引用/定义名逐元素运算，标量与单行/单列广播
（`{1;2}+{10,20}` 得 2×2，`SUMPRODUCT(--(B1:B3>2))`
一类经典写法照算），尺寸对不上的位置同 Excel 回
`#N/A`（整组传播，未做逐元素错误值）；结果保留行列
尺寸供 INDEX/VLOOKUP/条件聚合/SUMPRODUCT/成对统计
对齐，聚合类扁平收集，定义名可指向数组运算表达式，
结构化引用本行单格仍按标量计。整列/整行概念尺寸
过大、数组运算明示 `#VALUE!` 不按已用范围猜。第 417
批加数组结果/数组参数函数 MODE.MULT（并列众数按首次
出现序竖向回、无重复 `#N/A`）、FREQUENCY（结果比 bins
多一格数超界者，bins 按给定序不替排序）、RANDARRAY
（行/列/min/max/整数五参，随机源同第 411 批注入点，
行列或区间不合明示 `#VALUE!`）与数组条件 IF（逐元素
选分支、三方广播，标量条件惰性不变、分支为数组回
网格）：结果保留行列尺寸供 INDEX/VLOOKUP/条件聚合/
SUMPRODUCT 对齐，聚合类扁平收集，定义名可指向，作
运算对象逐元素照算，TYPE 回 64；裸公式格无溢出口径
明示 `#VALUE!`。第 419 批加回归数组函数 TREND/GROWTH/
LINEST/LOGEST（多元最小二乘，known_y 单列时 known_x
每列一自变量、单行时每行一自变量，known_x 省略按
1..n 序列，new_x 省略按 known_x，const/stats 口径同
Excel，LINEST/LOGEST 系数行按 m_k..m_1、b 序，stats
五行其余位置回空格；非数值观测整行忽略，GROWTH/
LOGEST 的 y 非正 `#NUM!`，自变量共线明示 `#NUM!` 不
做共线列剔除）。第 435 批加外部链接：`[1]表!A1`、
`'[1]表 名'!A1`、`[簿名.xlsx]表!A1`（簿名不分大小写、
路径前缀认）、外部三维 `'[1]表1:表3'!A1`、外部定义名
`[1]!名`/`'[1]表'!名`（定义公式里的裸表名按所在簿解析），
内部定义名指向外部区域保留行列尺寸；值取
`SheetEvalOptions.externalBooks` 缓存，xlsx 的
externalLinks 部件（externalReferences 顺序即序号、
sheetNames/sheetDataSet 缓存/外部定义名、簿名取
externalBookPath 文件名段）由 officeEdit 解析传入，
options 给定 externalBooks 时覆盖文件解析。外部格只认
缓存值、不重算外部公式，无缓存/表名对不上明示 `#REF!`、
外部定义名不存在 `#NAME?`。溢出仍未做。不是 Excel
全兼容：数组公式/TEXT
条件段无 else 不命中回退显示不猜、表外区域码不支持，
CLI/工具接线
未做（假表守卫）。
