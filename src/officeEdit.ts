// src/officeEdit.ts — 第 131 批：改现有 DOCX/XLSX 最小闭环（缺口第二梯队办公）；
// 第 141 批扩 PPTX 幻灯片文本读取/定点替换（同口径另存复核）。
//
// 此前 office.ts 只有新建导出（结构化内容 → 真文件），读不了、改不了
// 用户已有的文件。本模块补：zip 读取（stored/deflate、CRC 复核、有界、
// 路径穿越拒绝）→ 结构读取（DOCX 段落文本 / XLSX 表名与单元格值，
// 含 sharedStrings/inlineStr/公式缓存）→ 定点改（DOCX 单个 w:t 内
// 文本替换、XLSX 单元格改值/新增）→ 另存新文件（绝不覆盖原件、
// 目标已存在拒绝）→ 重读复核改动落地且原件哈希未变。
//
// 诚实边界：不是 Office 全兼容。DOCX/PPTX 段落内跨 run 替换
// （第 166 批）把新文本放进首个命中 run、其余命中 run 清空，
// 保留首 run 格式；跨段落不替换。XLSX 改公式格丢公式明示；
// 样式/母版/图表/批注等部件原样保留字节、不解析不重写。未在真
// Office/WPS 打开验证，只在 zip+XML 层面复核（假文件守卫）。
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { createZip } from "./office.ts";
import {
  evaluateWorkbook,
  pivotWorkbook,
  type DefinedNameInput,
  type ExternalBookInput,
  type PivotResult,
  type PivotSpec,
  type SheetEvalOptions,
  type SheetEvalResult,
  type SheetInput,
  type TableInput,
} from "./sheetCalc.ts";

/** zip 读取有界：条目数/单条解压/总解压，防 zip 炸弹。 */
export const OFFICE_EDIT_MAX_ENTRIES = 2000;
export const OFFICE_EDIT_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const OFFICE_EDIT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const OFFICE_EDIT_MAX_FILE_BYTES = 64 * 1024 * 1024;

export interface ZipReadEntry {
  name: string;
  data: Buffer;
}

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const b of buf) crc = (CRC_TABLE[(crc ^ b) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 读 zip 全部条目（中央目录为准）：只认 stored(0)/deflate(8)，
 * 每条 CRC 复核、解压有界；条目名拒绝绝对路径/穿越/反斜杠/重复。
 * 加密条目、zip64、多卷明示拒绝，不猜。
 */
export function readZipEntries(buf: Buffer): ZipReadEntry[] {
  if (buf.length < 22) throw new Error("不是合法 zip：文件太小");
  // EOCD 在末尾 64KiB 注释范围内找签名（从后往前取最后一个）。
  let eocd = -1;
  const scanStart = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= scanStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是合法 zip：找不到中央目录结尾");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("不支持 zip64 办公文件");
  }
  if (count > OFFICE_EDIT_MAX_ENTRIES) throw new Error(`zip 条目 ${count} 个，超过上限 ${OFFICE_EDIT_MAX_ENTRIES}`);
  if (cdOffset + cdSize > buf.length) throw new Error("不是合法 zip：中央目录越界");
  const entries: ZipReadEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error("不是合法 zip：中央目录条目损坏");
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > buf.length) throw new Error("不是合法 zip：中央目录条目越界");
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf-8");
    p += 46 + nameLen + extraLen + commentLen;
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
      throw new Error(`zip 条目名不安全，拒绝：${name || "(空)"}`);
    }
    if (seen.has(name)) throw new Error(`zip 条目名重复，拒绝：${name}`);
    seen.add(name);
    if (flags & 0x1) throw new Error(`zip 条目已加密，不支持：${name}`);
    if (method !== 0 && method !== 8) throw new Error(`zip 条目压缩方式 ${method} 不支持：${name}`);
    if (rawSize > OFFICE_EDIT_MAX_ENTRY_BYTES) {
      throw new Error(`zip 条目 ${name} 解压后 ${rawSize} 字节，超过上限 ${OFFICE_EDIT_MAX_ENTRY_BYTES}`);
    }
    total += rawSize;
    if (total > OFFICE_EDIT_MAX_TOTAL_BYTES) throw new Error(`zip 解压总量超过上限 ${OFFICE_EDIT_MAX_TOTAL_BYTES} 字节`);
    // 本地头：名字/extra 长度以本地头为准（与中央目录可不同）。
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`不是合法 zip：条目 ${name} 本地头损坏`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) throw new Error(`不是合法 zip：条目 ${name} 数据越界`);
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(comp);
    } else {
      try {
        data = inflateRawSync(comp, { maxOutputLength: OFFICE_EDIT_MAX_ENTRY_BYTES });
      } catch {
        throw new Error(`zip 条目 ${name} deflate 解压失败`);
      }
    }
    if (data.length !== rawSize) throw new Error(`zip 条目 ${name} 解压大小与目录不符`);
    if (crc32(data) !== crc) throw new Error(`zip 条目 ${name} CRC 校验失败，文件已损坏`);
    entries.push({ name, data });
  }
  return entries;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unesc(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_m, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function entryText(entries: ZipReadEntry[], name: string): string | null {
  const e = entries.find((x) => x.name === name);
  return e ? e.data.toString("utf-8") : null;
}

export type OfficeEditFormat = "docx" | "xlsx" | "pptx";

export interface XlsxCellView {
  ref: string;
  /** 数值格为 number，文本/布尔为 string，空格为 null。 */
  value: string | number | null;
  /** 公式原文（有公式时；value 是缓存值）。共享公式从属格为
   * 按偏移平移展开后的公式（第 367 批）。 */
  formula?: string;
}

export interface XlsxSheetView {
  name: string;
  cells: XlsxCellView[];
}

export interface PptxSlideView {
  /** 1 起的放映顺序。 */
  index: number;
  part: string;
  /** 该页 a:p 段落文本（a:t 拼接）。 */
  paragraphs: string[];
  /** 演讲者备注段落（第 166 批，slide rels 的 notesSlide）；无备注为空。 */
  notes: string[];
  /** 备注部件路径；无备注为 null。 */
  notesPart: string | null;
}

export interface PptxPartView {
  part: string;
  /** master 母版 / layout 版式（第 170 批）。 */
  kind: "master" | "layout";
  paragraphs: string[];
}

export interface DocxPartView {
  part: string;
  paragraphs: string[];
}

export interface DocxCommentView {
  id: string;
  author: string | null;
  date: string | null;
  paragraphs: string[];
}

export interface DocxNoteView {
  id: string;
  /** w:type（separator/continuationSeparator 等特殊注）；普通注为 null（第 169 批）。 */
  type: string | null;
  paragraphs: string[];
}

export interface DocxRevisionView {
  /** 插入/删除（第 168 批）、移出/移入/格式（第 172 批）、
   *  单元格插入/删除/合并（第 175 批）。 */
  kind: "insert" | "delete" | "move-from" | "move-to" | "format"
    | "cell-insert" | "cell-delete" | "cell-merge";
  id: string;
  author: string | null;
  date: string | null;
  /** 所在部件（正文/页眉/页脚/批注）。 */
  part: string;
  /** 内容修订为文本拼接；格式修订为变更标签名（如 rPrChange）。 */
  text: string;
}

export interface DocxStyleView {
  part: string;
  styleId: string;
  /** w:type（paragraph/character/table/numbering）；缺失为 null。 */
  type: string | null;
  /** w:name 的 w:val；缺失为 null。 */
  name: string | null;
  /** w:basedOn 的 w:val；缺失为 null。 */
  basedOn: string | null;
  /** w:default 为真值时 true。 */
  isDefault: boolean;
}

export interface DocxNumberingView {
  part: string;
  /** abstractNum 抽象编号定义 / num 编号实例。 */
  kind: "abstract" | "num";
  /** abstractNumId / numId；缺失为空串明示。 */
  id: string;
  /** num 引用的 abstractNumId；abstract 为 null。 */
  abstractNumId: string | null;
  /** abstract 的 w:lvl 级数；num 为 0。 */
  levels: number;
}

export interface ChartSeriesView {
  /** 系列名缓存（c:tx）；无缓存为 null。 */
  name: string | null;
  /** 类别缓存（c:cat），按 idx 排，缺位为 null。 */
  categories: (string | number | null)[];
  /** 数值缓存（c:val），按 idx 排，缺位/非数值为 null。 */
  values: (number | null)[];
}

export interface ChartView {
  part: string;
  series: ChartSeriesView[];
}

export interface OfficeInspect {
  format: OfficeEditFormat;
  entries: string[];
  /** DOCX：段落文本（w:p 内 w:t 拼接）；其余为空。 */
  paragraphs: string[];
  /** DOCX 页眉部件（第 167 批）；其余为空。 */
  headers: DocxPartView[];
  /** DOCX 页脚部件（第 167 批）；其余为空。 */
  footers: DocxPartView[];
  /** DOCX 批注（第 167 批，word/comments.xml）；其余为空。 */
  comments: DocxCommentView[];
  /** DOCX 脚注（第 169 批，word/footnotes.xml，含分隔线等特殊注）；其余为空。 */
  footnotes: DocxNoteView[];
  /** DOCX 尾注（第 169 批，word/endnotes.xml）；其余为空。 */
  endnotes: DocxNoteView[];
  /** DOCX 内容级修订痕迹（第 168/169 批，w:ins/w:del，正文+页眉/页脚/批注/脚注/尾注/样式/编号）；其余为空。 */
  revisions: DocxRevisionView[];
  /** DOCX 样式表清单（第 176 批，word/styles.xml）；其余为空。 */
  styles: DocxStyleView[];
  /** DOCX 编号清单（第 176 批，word/numbering.xml）；其余为空。 */
  numbering: DocxNumberingView[];
  /** XLSX：各表单元格；其余为空。 */
  sheets: XlsxSheetView[];
  /** PPTX：各页文本；其余为空。 */
  slides: PptxSlideView[];
  /** PPTX 母版/版式文本（第 170 批）；其余为空。 */
  masters: PptxPartView[];
  /** 图表缓存数据（第 171 批，word/xl/ppt charts/chartN.xml）；无图表为空。 */
  charts: ChartView[];
}

function detectFormat(entries: ZipReadEntry[]): OfficeEditFormat {
  if (entries.some((e) => e.name === "word/document.xml")) return "docx";
  if (entries.some((e) => e.name === "xl/workbook.xml")) return "xlsx";
  if (entries.some((e) => e.name === "ppt/presentation.xml")) return "pptx";
  throw new Error("不是可识别的 DOCX/XLSX/PPTX（缺 word/document.xml、xl/workbook.xml 或 ppt/presentation.xml）");
}

function docxParagraphs(documentXml: string): string[] {
  const out: string[] = [];
  for (const pm of documentXml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    let text = "";
    for (const tm of (pm[1] as string).matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
      text += unesc(tm[1] as string);
    }
    out.push(text);
  }
  return out;
}

/** DOCX 页眉/页脚/批注/脚注/尾注部件（第 167/169 批）：document
 *  rels 的类型定位优先（目标相对 word/ 规范化，外部/逃出 word//
 *  不存在一律丢弃不猜）；rels 没有该类时退回 word/headerN.xml
 *  等惯例命名。 */
function docxAuxParts(entries: ZipReadEntry[], kind: "header" | "footer" | "comments" | "footnotes" | "endnotes" | "styles" | "numbering"): string[] {
  const rels = entryText(entries, "word/_rels/document.xml.rels") ?? "";
  const fromRels: string[] = [];
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const type = /\bType="([^"]+)"/.exec(tag)?.[1] ?? "";
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (!target || !type.endsWith(`/${kind}`) || /\bTargetMode="External"/.test(tag)) continue;
    const segs = target.startsWith("/") ? target.slice(1).split("/") : `word/${target}`.split("/");
    const out: string[] = [];
    let bad = false;
    for (const s of segs) {
      if (s === "" || s === ".") continue;
      if (s === "..") { if (out.pop() === undefined) { bad = true; break; } continue; }
      out.push(s);
    }
    const part = out.join("/");
    if (!bad && part.startsWith("word/") && entries.some((e) => e.name === part) && !fromRels.includes(part)) {
      fromRels.push(part);
    }
  }
  if (fromRels.length > 0) return fromRels.sort();
  const pattern = kind === "header" || kind === "footer"
    ? new RegExp(`^word/${kind}[0-9]+\\.xml$`)
    : new RegExp(`^word/${kind}\\.xml$`);
  return entries.map((e) => e.name).filter((n) => pattern.test(n)).sort();
}

function docxComments(entries: ZipReadEntry[]): DocxCommentView[] {
  const out: DocxCommentView[] = [];
  for (const part of docxAuxParts(entries, "comments")) {
    const xml = entryText(entries, part) as string;
    for (const m of xml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)) {
      const attrs = m[1] as string;
      out.push({
        id: unesc(/\bw:id="([^"]*)"/.exec(attrs)?.[1] ?? ""),
        author: (() => { const v = /\bw:author="([^"]*)"/.exec(attrs)?.[1]; return v === undefined ? null : unesc(v); })(),
        date: /\bw:date="([^"]*)"/.exec(attrs)?.[1] ?? null,
        paragraphs: docxParagraphs(m[2] as string),
      });
    }
  }
  return out;
}

/** DOCX 脚注/尾注清单（第 169 批）：逐条 id/type/段落，分隔线等
 *  特殊注（w:type 非空）如实列出不隐藏，普通注 type 为 null。 */
function docxNotes(entries: ZipReadEntry[], kind: "footnotes" | "endnotes"): DocxNoteView[] {
  const tag = kind === "footnotes" ? "footnote" : "endnote";
  const out: DocxNoteView[] = [];
  for (const part of docxAuxParts(entries, kind)) {
    const xml = entryText(entries, part) as string;
    for (const m of xml.matchAll(new RegExp(`<w:${tag}\\b([^>]*)>([\\s\\S]*?)</w:${tag}>`, "g"))) {
      const attrs = m[1] as string;
      const type = /\bw:type="([^"]*)"/.exec(attrs)?.[1];
      out.push({
        id: unesc(/\bw:id="([^"]*)"/.exec(attrs)?.[1] ?? ""),
        type: type === undefined ? null : unesc(type),
        paragraphs: docxParagraphs(m[2] as string),
      });
    }
  }
  return out;
}

const wAttr = (attrs: string, name: string): string | null => {
  const v = new RegExp(`\\bw:${name}="([^"]*)"`).exec(attrs)?.[1];
  return v === undefined ? null : unesc(v);
};
const wValOf = (xml: string, tag: string): string | null => {
  const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(xml);
  return m ? wAttr(m[1] as string, "val") : null;
};

/** DOCX 样式表清单（第 176 批）：逐条 styleId/type/name/
 *  basedOn/default，缺失字段 null 明示不猜；latentStyles
 *  潜在样式不冒充已定义样式、不收。 */
function docxStyles(entries: ZipReadEntry[]): DocxStyleView[] {
  const out: DocxStyleView[] = [];
  for (const part of docxAuxParts(entries, "styles")) {
    const xml = entryText(entries, part) as string;
    for (const m of xml.matchAll(/<w:style\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:style>)/g)) {
      const attrs = m[1] as string;
      const inner = m[2] ?? "";
      const dflt = wAttr(attrs, "default");
      out.push({
        part,
        styleId: wAttr(attrs, "styleId") ?? "",
        type: wAttr(attrs, "type"),
        name: wValOf(inner, "name"),
        basedOn: wValOf(inner, "basedOn"),
        isDefault: dflt === "1" || dflt === "true" || dflt === "on",
      });
    }
  }
  return out;
}

/** DOCX 编号清单（第 176 批）：abstractNum 定义（级数）与
 *  num 实例（引用的 abstractNumId）逐条列出，缺 id 空串明示。 */
function docxNumbering(entries: ZipReadEntry[]): DocxNumberingView[] {
  const out: DocxNumberingView[] = [];
  for (const part of docxAuxParts(entries, "numbering")) {
    const xml = entryText(entries, part) as string;
    for (const m of xml.matchAll(/<w:abstractNum\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:abstractNum>)/g)) {
      out.push({
        part, kind: "abstract",
        id: wAttr(m[1] as string, "abstractNumId") ?? "",
        abstractNumId: null,
        levels: [...(m[2] ?? "").matchAll(/<w:lvl\b/g)].length,
      });
    }
    for (const m of xml.matchAll(/<w:num\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:num>)/g)) {
      out.push({
        part, kind: "num",
        id: wAttr(m[1] as string, "numId") ?? "",
        abstractNumId: wValOf(m[2] ?? "", "abstractNumId"),
        levels: 0,
      });
    }
  }
  return out;
}

type ContentRevisionKind = "insert" | "delete" | "move-from" | "move-to";

interface RevisionSpan {
  kind: ContentRevisionKind;
  attrs: string;
  start: number;
  innerStart: number;
  innerEnd: number;
  end: number;
}

/** 扫描内容级修订（第 168/172 批，w:ins/w:del/w:moveFrom/
 *  w:moveTo）：同名嵌套按栈配对，只回顶层 span（内层递归）；
 *  自闭合标记（段落标记等 w:rPr 内 <w:ins/>）不是内容修订，
 *  单独计数不冒充已处理。标签不配平明示抛错，不猜结构。 */
function scanRevisionSpans(xml: string): { spans: RevisionSpan[]; markers: number } {
  const spans: RevisionSpan[] = [];
  const stack: { kind: ContentRevisionKind; attrs: string; start: number; innerStart: number }[] = [];
  let markers = 0;
  const re = /<(\/?)w:(ins|del|moveFrom|moveTo)\b([^>]*?)(\/?)>/g;
  for (const m of xml.matchAll(re)) {
    const kind: ContentRevisionKind = m[2] === "ins" ? "insert"
      : m[2] === "del" ? "delete"
      : m[2] === "moveFrom" ? "move-from" : "move-to";
    if (m[4] === "/") { if (stack.length === 0) markers++; continue; }
    if (m[1] !== "/") {
      stack.push({ kind, attrs: m[3] as string, start: m.index, innerStart: m.index + m[0].length });
      continue;
    }
    const open = stack.pop();
    if (!open || open.kind !== kind) throw new Error("DOCX 修订痕迹标签不配平，拒绝处理");
    if (stack.length === 0) {
      spans.push({ ...open, innerEnd: m.index, end: m.index + m[0].length });
    }
  }
  if (stack.length > 0) throw new Error("DOCX 修订痕迹标签不配平（未闭合），拒绝处理");
  return { spans, markers };
}

function revisionAttr(attrs: string, name: string): string | null {
  const v = new RegExp(`\\bw:${name}="([^"]*)"`).exec(attrs)?.[1];
  return v === undefined ? null : unesc(v);
}

/** 格式修订变更标签 → 父属性元素（第 172 批）。变更元素内含
 *  修改前的旧属性元素快照：接受=删变更元素保留现属性，
 *  拒绝=整段父属性换回旧快照（无快照则删父属性）。 */
const FORMAT_CHANGE_BASE: Record<string, string> = {
  rPrChange: "rPr", pPrChange: "pPr", sectPrChange: "sectPr",
  tblPrChange: "tblPr", trPrChange: "trPr", tcPrChange: "tcPr",
  tblGridChange: "tblGrid",
};
const FORMAT_CHANGE_RE = /<w:(rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange|tblGridChange)\b([^>]*?)(\/>|>([\s\S]*?)<\/w:\1>)/g;

function formatRevisions(xml: string, part: string): DocxRevisionView[] {
  const out: DocxRevisionView[] = [];
  for (const m of xml.matchAll(FORMAT_CHANGE_RE)) {
    out.push({
      kind: "format",
      id: revisionAttr(m[2] as string, "id") ?? "",
      author: revisionAttr(m[2] as string, "author"),
      date: revisionAttr(m[2] as string, "date"),
      part,
      text: m[1] as string,
    });
  }
  return out;
}

/** 处理格式修订（第 172 批）：逐个找作者命中的变更元素。
 *  父属性定位不到/旧快照形状不对明示抛错，不猜结构。 */
function resolveFormatRevisions(xml: string, mode: "accept" | "reject", author: string | undefined): { xml: string; count: number } {
  let count = 0;
  for (let guard = 0; guard < 10000; guard++) {
    let hit: RegExpMatchArray | null = null;
    for (const m of xml.matchAll(FORMAT_CHANGE_RE)) {
      if (author === undefined || revisionAttr(m[2] as string, "author") === author) { hit = m; break; }
    }
    if (!hit) return { xml, count };
    const tag = hit[1] as string;
    const base = FORMAT_CHANGE_BASE[tag] as string;
    const start = hit.index as number;
    const end = start + hit[0].length;
    if (mode === "accept") {
      xml = xml.slice(0, start) + xml.slice(end);
    } else {
      const inner = (hit[4] ?? "").trim();
      const old = inner === "" ? ""
        : new RegExp(`^<w:${base}(?:\\s[^>]*)?(?:/>|>[\\s\\S]*</w:${base}>)$`).exec(inner)?.[0];
      if (old === undefined) throw new Error(`DOCX 格式修订 ${tag} 的旧属性快照形状不对，拒绝处理`);
      // 父属性开标签：变更元素之前最近的未闭合 <w:base>。
      let parentStart = -1;
      for (const pm of xml.slice(0, start).matchAll(new RegExp(`<w:${base}(?:\\s[^>]*)?>`, "g"))) {
        if (pm[0].endsWith("/>")) continue;
        const after = (pm.index as number) + pm[0].length;
        if (!xml.slice(after, start).includes(`</w:${base}>`)) parentStart = pm.index as number;
      }
      const parentClose = xml.indexOf(`</w:${base}>`, end);
      if (parentStart < 0 || parentClose < 0) {
        throw new Error(`DOCX 格式修订 ${tag} 找不到父属性元素 w:${base}，拒绝处理`);
      }
      xml = xml.slice(0, parentStart) + old + xml.slice(parentClose + base.length + 5);
    }
    count++;
  }
  throw new Error("DOCX 格式修订数量超过上限 10000，拒绝处理");
}

type CellRevisionKind = "cell-insert" | "cell-delete" | "cell-merge";

interface CellRevision {
  kind: CellRevisionKind;
  attrs: string;
  /** 标记元素范围。 */
  start: number;
  end: number;
  /** 所在 w:tc 范围（嵌套表格取最近一层）；找不到为 null。 */
  cellStart: number | null;
  cellEnd: number | null;
  cellText: string;
}

/** 扫描单元格修订（第 175 批，tcPr 内 w:cellIns/w:cellDel/
 *  w:cellMerge 自闭合标记）：定位所在 w:tc（栈配对，嵌套表格
 *  取最近一层）供整格移除；非自闭合形状明示抛错不猜。 */
function scanCellRevisions(xml: string): CellRevision[] {
  const cells: { start: number; end: number }[] = [];
  const stack: number[] = [];
  for (const m of xml.matchAll(/<(\/?)w:tc(?:\s[^>]*)?>/g)) {
    if (m[1] !== "/") { if (!m[0].endsWith("/>")) stack.push(m.index); continue; }
    const start = stack.pop();
    if (start === undefined) throw new Error("DOCX 表格单元格标签不配平，拒绝处理");
    cells.push({ start, end: m.index + m[0].length });
  }
  if (stack.length > 0) throw new Error("DOCX 表格单元格标签不配平（未闭合），拒绝处理");
  const out: CellRevision[] = [];
  for (const m of xml.matchAll(/<w:(cellIns|cellDel|cellMerge)\b([^>]*?)(\/?)>/g)) {
    if (m[3] !== "/") throw new Error(`DOCX 单元格修订 w:${m[1]} 不是自闭合标记，拒绝处理`);
    const start = m.index;
    const cell = cells
      .filter((c) => c.start < start && start < c.end)
      .sort((a, b) => b.start - a.start)[0];
    let cellText = "";
    if (cell) {
      for (const tm of xml.slice(cell.start, cell.end).matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
        cellText += unesc(tm[1] as string);
      }
    }
    out.push({
      kind: m[1] === "cellIns" ? "cell-insert" : m[1] === "cellDel" ? "cell-delete" : "cell-merge",
      attrs: m[2] as string,
      start,
      end: start + m[0].length,
      cellStart: cell?.start ?? null,
      cellEnd: cell?.end ?? null,
      cellText,
    });
  }
  return out;
}

function cellRevisions(xml: string, part: string): DocxRevisionView[] {
  return scanCellRevisions(xml).map((r) => ({
    kind: r.kind,
    id: revisionAttr(r.attrs, "id") ?? "",
    author: revisionAttr(r.attrs, "author"),
    date: revisionAttr(r.attrs, "date"),
    part,
    text: r.kind === "cell-merge"
      ? `cellMerge${revisionAttr(r.attrs, "val") ? ` val=${revisionAttr(r.attrs, "val")}` : ""}`
        + (r.cellText ? `：${r.cellText}` : "")
      : r.cellText,
  }));
}

/** 处理单元格修订（第 175 批）：接受插入/拒绝删除/合并=只删
 *  标记留格；拒绝插入/接受删除=整格移除。合并拒绝只删标记，
 *  gridSpan/vMerge 合并结构不还原（detail 明示）。整格移除时
 *  格内其余修订随之消失、不计数冒充已处理。找不到所在
 *  w:tc 却要整格移除时明示抛错。 */
function resolveCellRevisions(
  xml: string, mode: "accept" | "reject", author: string | undefined,
): { xml: string; count: number; mergeRejected: number } {
  const revs = scanCellRevisions(xml)
    .filter((r) => author === undefined || revisionAttr(r.attrs, "author") === author)
    .sort((a, b) => b.start - a.start);
  let count = 0;
  let mergeRejected = 0;
  const removed: { start: number; end: number }[] = [];
  for (const r of revs) {
    if (removed.some((x) => x.start <= r.start && r.start < x.end)) continue;
    const removeCell = (mode === "reject" && r.kind === "cell-insert")
      || (mode === "accept" && r.kind === "cell-delete");
    if (removeCell) {
      if (r.cellStart === null || r.cellEnd === null) {
        throw new Error("DOCX 单元格修订找不到所在 w:tc，拒绝整格移除");
      }
      xml = xml.slice(0, r.cellStart) + xml.slice(r.cellEnd);
      removed.push({ start: r.cellStart, end: r.cellEnd });
    } else {
      xml = xml.slice(0, r.start) + xml.slice(r.end);
      if (r.kind === "cell-merge" && mode === "reject") mergeRejected++;
    }
    count++;
  }
  return { xml, count, mergeRejected };
}

/** DOCX 修订清单（第 168/169/172/175/176 批）：正文+页眉/页脚/批注/
 *  脚注/尾注/样式/编号的内容级修订（含嵌套内层逐条）与格式修订。 */
function docxRevisions(entries: ZipReadEntry[]): DocxRevisionView[] {
  const parts = [
    "word/document.xml",
    ...docxAuxParts(entries, "header"),
    ...docxAuxParts(entries, "footer"),
    ...docxAuxParts(entries, "comments"),
    ...docxAuxParts(entries, "footnotes"),
    ...docxAuxParts(entries, "endnotes"),
    ...docxAuxParts(entries, "styles"),
    ...docxAuxParts(entries, "numbering"),
  ];
  const out: DocxRevisionView[] = [];
  const collect = (xml: string, part: string): void => {
    for (const span of scanRevisionSpans(xml).spans) {
      const inner = xml.slice(span.innerStart, span.innerEnd);
      const tags = span.kind === "insert" || span.kind === "move-to"
        ? ["w:t", "w:moveToText"] : ["w:delText", "w:moveFromText"];
      let text = "";
      for (const tm of inner.matchAll(new RegExp(`<(${tags.join("|")})(?:\\s[^>]*)?>([\\s\\S]*?)</\\1>`, "g"))) {
        text += unesc(tm[2] as string);
      }
      out.push({
        kind: span.kind,
        id: revisionAttr(span.attrs, "id") ?? "",
        author: revisionAttr(span.attrs, "author"),
        date: revisionAttr(span.attrs, "date"),
        part,
        text,
      });
      collect(inner, part);
    }
  };
  for (const part of parts) {
    const xml = entryText(entries, part) as string;
    collect(xml, part);
    out.push(...formatRevisions(xml, part));
    out.push(...cellRevisions(xml, part));
  }
  return out;
}

/** workbook.xml 的表名+r:id，配合 workbook rels 定位每张表的部件路径。 */
function xlsxSheetParts(entries: ZipReadEntry[]): { name: string; part: string }[] {
  const workbook = entryText(entries, "xl/workbook.xml") as string;
  const rels = entryText(entries, "xl/_rels/workbook.xml.rels") ?? "";
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) relMap.set(id, target);
  }
  const out: { name: string; part: string }[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const tag = m[0];
    const name = unesc(/\bname="([^"]*)"/.exec(tag)?.[1] ?? "");
    const rid = /\br:id="([^"]+)"/.exec(tag)?.[1];
    const target = rid ? relMap.get(rid) : undefined;
    if (!name || !target) throw new Error(`XLSX 表 ${name || "(无名)"} 缺少关系定位，无法读取`);
    const part = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    if (!entries.some((e) => e.name === part)) throw new Error(`XLSX 表 ${name} 的部件 ${part} 不存在`);
    out.push({ name, part });
  }
  if (out.length === 0) throw new Error("XLSX workbook 里没有表");
  return out;
}

function xlsxSharedStrings(entries: ZipReadEntry[]): string[] {
  const xml = entryText(entries, "xl/sharedStrings.xml");
  if (xml === null) return [];
  const out: string[] = [];
  for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    let text = "";
    for (const tm of (m[1] as string).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) text += unesc(tm[1] as string);
    out.push(text);
  }
  return out;
}

/**
 * 共享公式平移（第 367 批）：xlsx 里同组公式只在主格存原文，
 * 从属格只有 <f t="shared" si="N"/>，相对引用按主格→从属格的
 * 行列偏移平移，绝对部分（$）不动，越界整引用变 #REF!（Excel
 * 口径）。字符串字面量、引号表名、结构化引用方括号、错误字面量
 * 原样保留；函数名（LOG10(）与定义名不平移；整列 A:B/整行 1:1
 * 只平移相对端。平移后公式文本供 inspect 与重算共用。
 */
interface SharedEndpoint {
  kind: "cell" | "col" | "row";
  colAbs: boolean;
  col: number | null;
  rowAbs: boolean;
  row: number | null;
  end: number;
}

function sharedColIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function sharedColLetters(n: number): string {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * pos 处解析一个引用端点（单元格/整列/整行），不是引用回 null。
 * bareColRow 为真时整列/整行端点后不必跟冒号（区域第二端点）。
 */
function parseSharedEndpoint(
  src: string, pos: number, bareColRow = false,
): SharedEndpoint | null {
  const rest = src.slice(pos);
  const cell = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)/.exec(rest);
  if (cell) {
    const after = rest[cell[0].length] ?? "";
    // 后跟标识符字符/点/问号是定义名（A1_2、A1.5），后跟 ( 是函数名。
    if (/[A-Za-z0-9_.?(]/.test(after)) return null;
    const col = sharedColIndex(cell[2] as string);
    const row = Number(cell[4]);
    // 超出 Excel 网格的形状是定义名（如 XFE1），不平移。
    if (col > 16384 || row < 1 || row > 1048576) return null;
    return {
      kind: "cell", colAbs: cell[1] === "$", col,
      rowAbs: cell[3] === "$", row, end: pos + cell[0].length,
    };
  }
  const colOnly = (bareColRow
    ? /^(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_.?(])/
    : /^(\$?)([A-Za-z]{1,3})(?=:)/).exec(rest);
  if (colOnly) {
    const col = sharedColIndex(colOnly[2] as string);
    if (col > 16384) return null;
    return {
      kind: "col", colAbs: colOnly[1] === "$", col,
      rowAbs: true, row: null, end: pos + colOnly[0].length,
    };
  }
  const rowOnly = (bareColRow
    ? /^(\$?)([0-9]+)(?![0-9.])/
    : /^(\$?)([0-9]+)(?=:)/).exec(rest);
  if (rowOnly) {
    const row = Number(rowOnly[2]);
    if (row < 1 || row > 1048576) return null;
    return {
      kind: "row", colAbs: true, col: null,
      rowAbs: rowOnly[1] === "$", row, end: pos + rowOnly[0].length,
    };
  }
  return null;
}

/** pos 处可选表名前缀（Sheet! / '表 名'! / Sheet1:Sheet3!），无则 null。 */
function parseSharedSheetPrefix(
  src: string, pos: number,
): { text: string; end: number } | null {
  const rest = src.slice(pos);
  const quoted = /^'(?:[^']|'')+'!/.exec(rest);
  if (quoted) return { text: quoted[0], end: pos + quoted[0].length };
  const plain = /^[A-Za-z0-9_.\u4e00-\u9fff]+(?::[A-Za-z0-9_.\u4e00-\u9fff]+)?!/.exec(rest);
  if (plain) return { text: plain[0], end: pos + plain[0].length };
  return null;
}

function shiftSharedEndpoint(
  ep: SharedEndpoint, dCol: number, dRow: number,
): string | null {
  let col = ep.col;
  let row = ep.row;
  if (col !== null && !ep.colAbs) col += dCol;
  if (row !== null && !ep.rowAbs) row += dRow;
  if (col !== null && (col < 1 || col > 16384)) return null;
  if (row !== null && (row < 1 || row > 1048576)) return null;
  const colText = col === null ? "" : `${ep.colAbs ? "$" : ""}${sharedColLetters(col)}`;
  const rowText = row === null ? "" : `${ep.rowAbs ? "$" : ""}${row}`;
  return colText + rowText;
}

/**
 * pos 处解析完整引用单元（可选表名前缀 + 端点 [: 端点]）并平移；
 * 不是引用回 null。任一端越界整单元回 #REF!。
 */
function parseSharedRefUnit(
  src: string, pos: number, dCol: number, dRow: number,
): { text: string; end: number } | null {
  const prefix = parseSharedSheetPrefix(src, pos);
  const firstPos = prefix ? prefix.end : pos;
  const first = parseSharedEndpoint(src, firstPos);
  if (!first) return null;
  // 整列/整行单端不是引用（须成对出现），无表名前缀时交回扫描器。
  if (first.kind !== "cell" && src[first.end] !== ":") return null;
  let end = first.end;
  let second: SharedEndpoint | null = null;
  let secondPrefix = "";
  if (src[end] === ":") {
    const p2 = parseSharedSheetPrefix(src, end + 1);
    const ep2 = parseSharedEndpoint(src, p2 ? p2.end : end + 1, true);
    // 冒号后不是同类端点（如 Sheet1:Sheet3! 的表名段）不算区域。
    if (ep2 && ep2.kind === first.kind) {
      second = ep2;
      secondPrefix = p2 ? p2.text : "";
      end = ep2.end;
    } else if (first.kind !== "cell") {
      return null;
    }
  }
  const a = shiftSharedEndpoint(first, dCol, dRow);
  const b = second ? shiftSharedEndpoint(second, dCol, dRow) : null;
  if (a === null || (second && b === null)) return { text: "#REF!", end };
  const text = `${prefix ? prefix.text : ""}${a}`
    + (second ? `:${secondPrefix}${b}` : "");
  return { text, end };
}

function translateSharedFormula(
  formula: string, dCol: number, dRow: number,
): string {
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i] as string;
    if (ch === '"') {
      let j = i + 1;
      while (j < formula.length) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') { j += 2; continue; }
          j++;
          break;
        }
        j++;
      }
      out += formula.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "[") {
      // 结构化引用/外部工作簿方括号整段原样（嵌套计数）。
      let depth = 0;
      let j = i;
      while (j < formula.length) {
        if (formula[j] === "[") depth++;
        else if (formula[j] === "]") {
          depth--;
          if (depth === 0) { j++; break; }
        }
        j++;
      }
      out += formula.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "#") {
      const m = /^#(?:REF!|VALUE!|DIV\/0!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!)/i
        .exec(formula.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$']/.test(ch) || ch.charCodeAt(0) > 127
      || /[0-9]/.test(ch)) {
      const unit = parseSharedRefUnit(formula, i, dCol, dRow);
      if (unit) {
        out += unit.text;
        i = unit.end;
        continue;
      }
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(formula[i + 1] ?? ""))) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(formula.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function parseXlsxCells(sheetXml: string, shared: string[]): XlsxCellView[] {
  const cells: XlsxCellView[] = [];
  // 共享公式主格表（第 367 批）：si → 主格 ref 与公式原文；
  // 从属格先登记、整表扫完再展开，不依赖主格在 XML 中先出现。
  const sharedMasters = new Map<string, { ref: string; formula: string }>();
  const sharedFollowers: { cell: XlsxCellView; si: string }[] = [];
  for (const m of sheetXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
    const attrs = (m[1] ?? m[3] ?? "") as string;
    const inner = (m[2] ?? "") as string;
    const ref = /\br="([A-Z]+[0-9]+)"/.exec(attrs)?.[1];
    if (!ref) continue;
    const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
    const fTag = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
    const fAttrs = fTag?.[1] ?? "";
    const fText = fTag?.[2] !== undefined && fTag[2] !== ""
      ? unesc(fTag[2]) : undefined;
    const isShared = /\bt="shared"/.test(fAttrs);
    const si = /\bsi="([0-9]+)"/.exec(fAttrs)?.[1];
    if (isShared && si === undefined) {
      throw new Error(`XLSX 共享公式缺少 si：${ref}`);
    }
    let formula = fText;
    if (isShared && fText !== undefined) {
      if (sharedMasters.has(si as string)) {
        throw new Error(`XLSX 共享公式 si=${si} 有多个主公式（${ref}）`);
      }
      sharedMasters.set(si as string, { ref, formula: fText });
    }
    const rawV = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
    let value: string | number | null = null;
    if (type === "inlineStr") {
      let text = "";
      for (const tm of inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) text += unesc(tm[1] as string);
      value = text;
    } else if (type === "s" && rawV !== undefined) {
      value = shared[Number(rawV)] ?? null;
    } else if (type === "str" && rawV !== undefined) {
      value = unesc(rawV);
    } else if (type === "b" && rawV !== undefined) {
      value = rawV === "1" ? "TRUE" : "FALSE";
    } else if (rawV !== undefined) {
      const n = Number(rawV);
      value = Number.isFinite(n) ? n : unesc(rawV);
    }
    const cell: XlsxCellView = { ref, value };
    if (formula !== undefined) cell.formula = formula;
    if (isShared && fText === undefined) {
      sharedFollowers.push({ cell, si: si as string });
    }
    cells.push(cell);
  }
  for (const { cell, si } of sharedFollowers) {
    const master = sharedMasters.get(si);
    if (!master) {
      throw new Error(`XLSX 共享公式 si=${si} 找不到主公式（${cell.ref}）`);
    }
    const from = /^([A-Z]+)([0-9]+)$/.exec(master.ref) as RegExpExecArray;
    const to = /^([A-Z]+)([0-9]+)$/.exec(cell.ref) as RegExpExecArray;
    cell.formula = translateSharedFormula(
      master.formula,
      sharedColIndex(to[1] as string) - sharedColIndex(from[1] as string),
      Number(to[2]) - Number(from[2]),
    );
  }
  return cells;
}


/** presentation.xml 的 sldIdLst 顺序 + rels（只认 slide 类型）定位每页部件；
 * 关系缺失/对不上时退回 ppt/slides/slideN.xml 数值序，不猜不存在的页。 */
function pptxSlideParts(entries: ZipReadEntry[]): string[] {
  const rels = entryText(entries, "ppt/_rels/presentation.xml.rels") ?? "";
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const type = /\bType="([^"]+)"/.exec(tag)?.[1] ?? "";
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target && type.endsWith("/slide")) relMap.set(id, target);
  }
  const pres = entryText(entries, "ppt/presentation.xml") as string;
  const ordered: string[] = [];
  for (const m of pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const target = relMap.get(m[1] as string);
    if (!target) continue;
    const part = target.startsWith("/") ? target.slice(1) : `ppt/${target.replace(/^\.\//, "")}`;
    if (entries.some((e) => e.name === part) && !ordered.includes(part)) ordered.push(part);
  }
  if (ordered.length > 0) return ordered;
  const fallback = entries.map((e) => e.name)
    .filter((n) => /^ppt\/slides\/slide[0-9]+\.xml$/.test(n))
    .sort((a, b) => Number(/slide([0-9]+)/.exec(a)?.[1]) - Number(/slide([0-9]+)/.exec(b)?.[1]));
  if (fallback.length === 0) throw new Error("PPTX 里找不到幻灯片部件（ppt/slides/slideN.xml）");
  return fallback;
}

/** slide 部件的 rels 里找 notesSlide 目标，相对 ppt/slides/ 规范化；
 * 关系缺失/目标不存在/逃出 ppt/ 一律 null，不猜备注部件。 */
function pptxNotesPart(entries: ZipReadEntry[], slidePart: string): string | null {
  const dir = slidePart.slice(0, slidePart.lastIndexOf("/"));
  const base = slidePart.slice(slidePart.lastIndexOf("/") + 1);
  const rels = entryText(entries, `${dir}/_rels/${base}.rels`);
  if (rels === null) return null;
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const type = /\bType="([^"]+)"/.exec(tag)?.[1] ?? "";
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (!target || !type.endsWith("/notesSlide")) continue;
    if (/\bTargetMode="External"/.test(tag)) return null;
    const segs = target.startsWith("/") ? target.slice(1).split("/") : `${dir}/${target}`.split("/");
    const out: string[] = [];
    for (const s of segs) {
      if (s === "" || s === ".") continue;
      if (s === "..") { if (out.pop() === undefined) return null; continue; }
      out.push(s);
    }
    const part = out.join("/");
    return part.startsWith("ppt/") && entries.some((e) => e.name === part) ? part : null;
  }
  return null;
}

/** 母版/版式部件（第 170 批）：ppt/slideMasters/slideMasterN.xml 与
 * ppt/slideLayouts/slideLayoutN.xml 数值序；无此部件为空，不猜。 */
function pptxMasterParts(entries: ZipReadEntry[]): PptxPartView[] {
  const pick = (re: RegExp, kind: "master" | "layout"): PptxPartView[] => entries.map((e) => e.name)
    .filter((n) => re.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]))
    .map((part) => ({ part, kind, paragraphs: pptxSlideParagraphs(entryText(entries, part) as string) }));
  return [
    ...pick(/^ppt\/slideMasters\/slideMaster[0-9]+\.xml$/, "master"),
    ...pick(/^ppt\/slideLayouts\/slideLayout[0-9]+\.xml$/, "layout"),
  ];
}

function pptxSlideParagraphs(slideXml: string): string[] {
  const out: string[] = [];
  for (const pm of slideXml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)) {
    let text = "";
    for (const tm of (pm[1] as string).matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
      text += unesc(tm[1] as string);
    }
    out.push(text);
  }
  return out;
}

/** 图表部件（第 171 批）：word/xl/ppt 下 charts/chartN.xml 数值序。 */
function chartPartNames(entries: ZipReadEntry[]): string[] {
  return entries.map((e) => e.name)
    .filter((n) => /^(?:word|xl|ppt)\/charts\/chart[0-9]+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
}

function chartPoints(block: string | undefined): (string | null)[] {
  if (block === undefined) return [];
  const byIdx = new Map<number, string>();
  for (const m of block.matchAll(/<c:pt\s+idx="(\d+)"[^>]*>\s*<c:v>([\s\S]*?)<\/c:v>\s*<\/c:pt>/g)) {
    byIdx.set(Number(m[1]), unesc(m[2] as string));
  }
  if (byIdx.size === 0) return [];
  const out: (string | null)[] = [];
  for (let i = 0; i <= Math.max(...byIdx.keys()); i++) out.push(byIdx.get(i) ?? null);
  return out;
}

function parseChart(xml: string): ChartSeriesView[] {
  const series: ChartSeriesView[] = [];
  for (const sm of xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
    const ser = sm[1] as string;
    const tx = /<c:tx>([\s\S]*?)<\/c:tx>/.exec(ser)?.[1];
    const nameRaw = tx === undefined ? undefined
      : (/<c:v>([\s\S]*?)<\/c:v>/.exec(tx)?.[1] ?? /<a:t>([\s\S]*?)<\/a:t>/.exec(tx)?.[1]);
    const cat = /<c:cat>([\s\S]*?)<\/c:cat>/.exec(ser)?.[1];
    const val = /<c:val>([\s\S]*?)<\/c:val>/.exec(ser)?.[1];
    series.push({
      name: nameRaw === undefined ? null : unesc(nameRaw),
      categories: chartPoints(cat).map((v) => {
        if (v === null) return null;
        const n = Number(v);
        return v.trim() !== "" && Number.isFinite(n) && /^-?[\d.eE+-]+$/.test(v.trim()) ? n : v;
      }),
      values: chartPoints(val).map((v) => {
        if (v === null) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      }),
    });
  }
  return series;
}

function chartViews(entries: ZipReadEntry[]): ChartView[] {
  return chartPartNames(entries).map((part) => ({
    part,
    series: parseChart(entryText(entries, part) as string),
  }));
}

/** 打开现有 DOCX/XLSX/PPTX 读结构（不写盘）。 */
export function inspectOfficeBuffer(buf: Buffer): OfficeInspect {
  const entries = readZipEntries(buf);
  const format = detectFormat(entries);
  if (format === "docx") {
    return {
      format,
      entries: entries.map((e) => e.name),
      paragraphs: docxParagraphs(entryText(entries, "word/document.xml") as string),
      headers: docxAuxParts(entries, "header").map((part) => ({ part, paragraphs: docxParagraphs(entryText(entries, part) as string) })),
      footers: docxAuxParts(entries, "footer").map((part) => ({ part, paragraphs: docxParagraphs(entryText(entries, part) as string) })),
      comments: docxComments(entries),
      footnotes: docxNotes(entries, "footnotes"),
      endnotes: docxNotes(entries, "endnotes"),
      revisions: docxRevisions(entries),
      styles: docxStyles(entries),
      numbering: docxNumbering(entries),
      sheets: [],
      slides: [],
      masters: [],
      charts: chartViews(entries),
    };
  }
  if (format === "pptx") {
    const slides = pptxSlideParts(entries).map((part, i) => {
      const notesPart = pptxNotesPart(entries, part);
      return {
        index: i + 1,
        part,
        paragraphs: pptxSlideParagraphs(entryText(entries, part) as string),
        notes: notesPart ? pptxSlideParagraphs(entryText(entries, notesPart) as string) : [],
        notesPart,
      };
    });
    return { format, entries: entries.map((e) => e.name), paragraphs: [], headers: [], footers: [], comments: [], footnotes: [], endnotes: [], revisions: [], styles: [], numbering: [], sheets: [], slides, masters: pptxMasterParts(entries), charts: chartViews(entries) };
  }
  const shared = xlsxSharedStrings(entries);
  const sheets = xlsxSheetParts(entries).map((s) => ({
    name: s.name,
    cells: parseXlsxCells(entryText(entries, s.part) as string, shared),
  }));
  return { format, entries: entries.map((e) => e.name), paragraphs: [], headers: [], footers: [], comments: [], footnotes: [], endnotes: [], revisions: [], styles: [], numbering: [], sheets, slides: [], masters: [], charts: chartViews(entries) };
}

/**
 * workbook.xml 的 definedNames（第 365 批）：localSheetId 按表
 * 顺序定位表级作用域；_xlnm. 内置名（Print_Area 等）跳过，
 * hidden 名仍可被公式引用、照常收。localSheetId 越界明示抛错。
 */
function xlsxDefinedNames(entries: ZipReadEntry[], sheetNames: string[]): DefinedNameInput[] {
  const workbook = entryText(entries, "xl/workbook.xml") as string;
  const out: DefinedNameInput[] = [];
  for (const m of workbook.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)) {
    const attrs = m[1] as string;
    const name = unesc(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? "");
    if (!name || /^_xlnm\./i.test(name)) continue;
    const formula = unesc(m[2] as string).trim();
    if (!formula) continue;
    const localId = /\blocalSheetId="([0-9]+)"/.exec(attrs)?.[1];
    if (localId === undefined) {
      out.push({ name, formula });
    } else {
      const sheet = sheetNames[Number(localId)];
      if (sheet === undefined) {
        throw new Error(`XLSX 定义名 ${name} 的 localSheetId 越界：${localId}`);
      }
      out.push({ name, formula, sheet });
    }
  }
  return out;
}

/**
 * 外部链接部件（第 435 批）：workbook.xml 的 externalReferences
 * 顺序即公式 [1]、[2] 序号，经 workbook rels 定位
 * externalLinks/externalLinkN.xml，读 sheetNames 表清单、
 * definedNames（name/refersTo/sheetName 属性）与 sheetDataSet
 * 缓存值（t=n/str/s/b/e/d，口径同内部格：布尔存 TRUE/FALSE
 * 文本、错误存错误码文本、日期 ISO 换序列）。簿名取该部件
 * rels 的 externalBookPath 目标文件名段（URL 解码）；无 rels
 * 时只认序号形态。关系/部件缺失、sheetId 越界明示抛错。
 */
function xlsxExternalBooks(entries: ZipReadEntry[]): ExternalBookInput[] {
  const workbook = entryText(entries, "xl/workbook.xml") as string;
  const refsBlock = /<externalReferences\b[^>]*>([\s\S]*?)<\/externalReferences>/
    .exec(workbook)?.[1];
  if (refsBlock === undefined) return [];
  const rels = entryText(entries, "xl/_rels/workbook.xml.rels") ?? "";
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) relMap.set(id, target);
  }
  const out: ExternalBookInput[] = [];
  for (const m of refsBlock.matchAll(/<externalReference\b[^>]*\br:id="([^"]+)"/g)) {
    const rid = m[1] as string;
    const target = relMap.get(rid);
    if (!target) {
      throw new Error(`XLSX 外部链接关系 ${rid} 定位不到`);
    }
    const part = target.startsWith("/")
      ? target.slice(1)
      : `xl/${target.replace(/^\.\//, "")}`;
    const xml = entryText(entries, part);
    if (xml === null) {
      throw new Error(`XLSX 外部链接部件 ${part} 不存在`);
    }
    const namesBlock = /<sheetNames\b[^>]*>([\s\S]*?)<\/sheetNames>/
      .exec(xml)?.[1] ?? "";
    const sheetNames = [...namesBlock.matchAll(/<sheetName\b[^>]*\bval="([^"]*)"/g)]
      .map((x) => unesc(x[1] as string));
    const cellsBySheet = sheetNames.map(() => [] as SheetInput["cells"]);
    for (const sd of xml.matchAll(
      /<sheetData\b([^>]*)>([\s\S]*?)<\/sheetData>/g,
    )) {
      const sheetId = Number(/\bsheetId="([0-9]+)"/.exec(sd[1] as string)?.[1] ?? "0");
      const cells = cellsBySheet[sheetId];
      if (!cells) {
        throw new Error(
          `XLSX 外部链接 ${part} 的 sheetId 越界：${sheetId}`,
        );
      }
      for (const cm of (sd[2] as string).matchAll(
        /<cell\b([^>]*)>([\s\S]*?)<\/cell>|<cell\b([^>]*)\/>/g,
      )) {
        const attrs = (cm[1] ?? cm[3] ?? "") as string;
        const ref = /\br="([A-Z]+[0-9]+)"/.exec(attrs)?.[1];
        if (!ref) continue;
        const rawV = /<v>([\s\S]*?)<\/v>/.exec(cm[2] ?? "")?.[1];
        if (rawV === undefined) continue;
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
        let value: string | number | null;
        if (type === "str" || type === "s" || type === "e") {
          value = unesc(rawV);
        } else if (type === "b") {
          value = rawV === "1" ? "TRUE" : "FALSE";
        } else if (type === "d") {
          const t = Date.parse(unesc(rawV));
          value = Number.isNaN(t) ? unesc(rawV) : t / 86_400_000 + 25_569;
        } else {
          const n = Number(rawV);
          value = Number.isFinite(n) ? n : unesc(rawV);
        }
        cells.push({ ref, value });
      }
    }
    const definedNames: DefinedNameInput[] = [];
    const defsBlock = /<definedNames\b[^>]*>([\s\S]*?)<\/definedNames>/
      .exec(xml)?.[1] ?? "";
    for (const dm of defsBlock.matchAll(/<definedName\b([^>]*?)\/>/g)) {
      const attrs = dm[1] as string;
      const name = unesc(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? "");
      const refersTo = unesc(/\brefersTo="([^"]*)"/.exec(attrs)?.[1] ?? "");
      if (!name || !refersTo || /^_xlnm\./i.test(name)) continue;
      const sheetName = /\bsheetName="([^"]*)"/.exec(attrs)?.[1];
      definedNames.push({
        name,
        formula: refersTo,
        ...(sheetName !== undefined ? { sheet: unesc(sheetName) } : {}),
      });
    }
    // 簿名：部件 rels 的 externalBookPath 目标文件名段。
    let bookName: string | undefined;
    const slash = part.lastIndexOf("/");
    const dir = slash >= 0 ? part.slice(0, slash) : "";
    const base = slash >= 0 ? part.slice(slash + 1) : part;
    const partRels = entryText(entries, `${dir}/_rels/${base}.rels`) ?? "";
    for (const rm of partRels.matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = rm[0];
      const type = /\bType="([^"]+)"/.exec(tag)?.[1] ?? "";
      const target2 = /\bTarget="([^"]+)"/.exec(tag)?.[1];
      if (!target2 || !type.endsWith("/externalBookPath")) continue;
      const file = target2.split(/[\\/]/).pop() as string;
      try {
        bookName = decodeURIComponent(file);
      } catch {
        bookName = file;
      }
    }
    out.push({
      ...(bookName ? { name: bookName } : {}),
      sheets: sheetNames.map((name, i) => ({
        name,
        cells: cellsBySheet[i] as SheetInput["cells"],
      })),
      ...(definedNames.length > 0 ? { definedNames } : {}),
    });
  }
  return out;
}

/**
 * 表格部件（第 401 批，结构化引用用）：每张表 xml 的
 * tableParts 经该表 rels 定位 tables/tableN.xml，读 name/
 * ref/headerRowCount（缺省 1）/totalsRowCount（缺省 0）与
 * tableColumn 列名。关系或部件缺失、name/ref 缺失明示抛错。
 */
function xlsxTables(
  entries: ZipReadEntry[], parts: { name: string; part: string }[],
): {
  tables: TableInput[];
  /** 表格 autoFilter 已应用筛选时的数据行范围（第 407 批）。 */
  filterRowsBySheet: Map<string, { r1: number; r2: number }[]>;
  /** 可按条件重算的表格 autoFilter（第 409 批）。 */
  filterSpecs: AutoFilterSpec[];
  /** 条件不支持重算的筛选数据行范围（第 409 批，退回 hidden 口径）。 */
  unsupportedFilterRows: Map<string, { r1: number; r2: number }[]>;
} {
  const out: TableInput[] = [];
  const filterRowsBySheet = new Map<string, { r1: number; r2: number }[]>();
  const filterSpecs: AutoFilterSpec[] = [];
  const unsupportedFilterRows = new Map<string, { r1: number; r2: number }[]>();
  for (const s of parts) {
    const xml = entryText(entries, s.part) as string;
    const ids = [...xml.matchAll(/<tablePart\b[^>]*\br:id="([^"]+)"/g)]
      .map((m) => m[1] as string);
    if (ids.length === 0) continue;
    const slash = s.part.lastIndexOf("/");
    const dir = slash >= 0 ? s.part.slice(0, slash) : "";
    const base = slash >= 0 ? s.part.slice(slash + 1) : s.part;
    const rels = entryText(entries, `${dir}/_rels/${base}.rels`) ?? "";
    const relMap = new Map<string, string>();
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = m[0];
      const id = /\bId="([^"]+)"/.exec(tag)?.[1];
      const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
      if (id && target) relMap.set(id, target);
    }
    for (const id of ids) {
      const target = relMap.get(id);
      if (!target) {
        throw new Error(`XLSX 表 ${s.name} 的表格关系 ${id} 定位不到`);
      }
      // 目标相对表部件目录规范化（../tables/table1.xml 等）。
      const segs = target.startsWith("/")
        ? target.slice(1).split("/")
        : [...(dir ? dir.split("/") : []), ...target.split("/")];
      const norm: string[] = [];
      for (const seg of segs) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") norm.pop();
        else norm.push(seg);
      }
      const part = norm.join("/");
      const tableXml = entryText(entries, part);
      if (tableXml === null) {
        throw new Error(`XLSX 表 ${s.name} 的表格部件 ${part} 不存在`);
      }
      const open = /<table\b[^>]*>/.exec(tableXml)?.[0] ?? "";
      const name = unesc(/\bname="([^"]*)"/.exec(open)?.[1] ?? "");
      const ref = /\bref="([^"]*)"/.exec(open)?.[1] ?? "";
      if (!name || !ref) {
        throw new Error(`XLSX 表格部件 ${part} 缺 name/ref`);
      }
      const headerCount = Number(
        /\bheaderRowCount="([0-9]+)"/.exec(open)?.[1] ?? "1",
      );
      const totalsCount = Number(
        /\btotalsRowCount="([0-9]+)"/.exec(open)?.[1] ?? "0",
      );
      const columns = [...tableXml.matchAll(/<tableColumn\b[^>]*\bname="([^"]*)"/g)]
        .map((m) => unesc(m[1] as string));
      out.push({
        name,
        sheet: s.name,
        ref,
        headerRow: headerCount > 0,
        totalsRow: totalsCount > 0,
        ...(columns.length > 0 ? { columns } : {}),
      });
      // 表格 autoFilter 带 filterColumn 才算已应用筛选
      // （只有筛选按钮时隐藏行仍是手工隐藏，第 407 批）。
      const af = /<autoFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/autoFilter>)/
        .exec(tableXml);
      if (af && /<filterColumn\b/.test(af[2] ?? "")) {
        const range = parseFilterRef(ref);
        if (range) {
          const r1 = range.r1 + (headerCount > 0 ? 1 : 0);
          const r2 = range.r2 - (totalsCount > 0 ? 1 : 0);
          if (r2 >= r1) {
            const list = filterRowsBySheet.get(s.name) ?? [];
            list.push({ r1, r2 });
            filterRowsBySheet.set(s.name, list);
            // 第 409 批：条件可解析时按条件重算筛选行；
            // autoFilter 自带 ref 时以它为准（通常已排除
            // 汇总行），否则用表格 ref 扣表头/汇总行。
            const afRef = /\bref="([^"]+)"/.exec(af[1] as string)?.[1];
            const afRange = afRef ? parseFilterRef(afRef) : null;
            const spec = parseAutoFilterSpec(
              s.name,
              afRange
                ? { ...afRange, r1: afRange.r1 + (headerCount > 0 ? 1 : 0) }
                : { ...range, r1, r2 },
              af[2] ?? "",
            );
            if (spec) filterSpecs.push(spec);
            else {
              const bad = unsupportedFilterRows.get(s.name) ?? [];
              bad.push({ r1, r2 });
              unsupportedFilterRows.set(s.name, bad);
            }
          }
        }
      }
    }
  }
  return { tables: out, filterRowsBySheet, filterSpecs, unsupportedFilterRows };
}

/**
 * 按筛选条件重算隐藏行（第 409 批）：407 批只看 row hidden
 * 属性，筛选区内手工隐藏与筛选隐藏分不出、hidden 属性过期
 * （数据改过未重应用筛选、生成器没写 hidden）时口径就错。
 * 现解析 autoFilter 的 filterColumn 条件，用求值后的单元格
 * 值重算数据行是否被筛掉：被筛掉的行记 filteredRows；通过
 * 筛选但 hidden=1 的行只能是手工隐藏，记 hiddenRows；区外
 * hidden 仍是手工隐藏。认的条件：filters 值清单（含 blank
 * 与 dateGroupItem 日期分组）、customFilters（equal/notEqual
 * 认 * ? 通配与 ~ 转义，其余比较符数值优先、文本不分大小
 * 写）、top10（项数/百分比，百分比按 floor(数值格数×百分比)
 * 且至少 1、截止值并列全保留，同 Excel）、dynamicFilter 的
 * aboveAverage/belowAverage（严格大于/小于数值均值）。第
 * 421 批补 dynamicFilter 日期类（today/yesterday/tomorrow、
 * thisWeek 等周/月/季/年、yearToDate、Q1–Q4、M1–M12）：
 * 以求值时钟（SheetEvalOptions.now 注入点，缺省系统本地
 * 日期）为锚、只比日期部分（时刻不计），周按周日起算；
 * Q/M 类不限年份（同 Excel）。第 423 批补 colorFilter：
 * 按 dxfId 指向 styles.xml dxfs 的填充/字体颜色，与格的
 * 直接样式颜色（cellXfs 的 fill/font，格 s 优先、行 s
 * （customFormat）与列 style 兜底）比对，颜色规格
 * （rgb/theme+tint/indexed/auto）须全等才算同色；dxf
 * 定位不到、无对应颜色或无 styles.xml 时整段退回。第
 * 427 批解析 xl/theme 的 clrScheme 主题色板：theme 索引
 * 按色板色 + tint（HSL 亮度折算，同 Excel）换算成 rgb
 * 再比对，theme 与等值 rgb 互认；无主题文件或索引不在
 * 色板内时仍按 theme 规格全等比对，不猜。第 429 批
 * indexed 0–63 按默认色板（styles.xml 的 indexedColors
 * 逐项覆盖）换算 rgb，与 rgb/theme 互认；64/65 系统色
 * 与越界索引仍按 indexed 规格全等比对。第 433 批补
 * colorFilter 的条件格式显示色：覆盖筛选列的 CF 规则
 * （cellIs/expression/containsText/duplicateValues/
 * uniqueValues/top10/aboveAverage/containsBlanks/
 * containsErrors/timePeriod 等）按 priority 合并
 * （填充/字体各自高优先级先到先得，stopIfTrue 截断），
 * 显示色盖过直接样式再与目标比对；colorScale/dataBar
 * 等算不出显示色的规则覆盖时整段退回，表格样式显示
 * 色仍不算。
 * 第 425 批补 iconFilter：按同表条件格式 iconSet 规则
 * （iconSet 名相同、sqref 覆盖筛选列）算每格显示图标——
 * cfvo 阈值认 num/percent/percentile/min/max（percent
 * 按规则区数值 min–max 折算、percentile 按 PERCENTILE.INC
 * 线性插值），值落入的档位即图标序，reverse=1 时序
 * 反转；非数值格、规则区外格无图标不通过。无匹配规则、
 * 多条同名规则、cfvo 个数与图标数不合时整段退回。第
 * 431 批补 formula 阈值与自定义 cfIcon：formula 以
 * sqref 覆盖区左上角为相对引用锚点整簿求值（结果须
 * 数值，错误/非数值整段退回）；cfIcon 清单（标准
 * iconSet 内或 x14 扩展规则，x14 与标准孪生规则优先
 * 取 x14）逐档给出实际显示的图标集与序，筛选条件按
 * 显示图标比对，清单个数与档数不合或图标越界整段
 * 退回。
 * 其余不支持的条件整段退回 407 批 hidden
 * 口径，不猜。公式格
 * 用初步求值（旧可见性口径）的值判筛选，筛选列本身含
 * SUBTOTAL 时不迭代。
 */
type FilterCriterion =
  | {
    kind: "values";
    values: string[];
    blank: boolean;
    dateGroups: Record<string, number>[];
  }
  | {
    kind: "custom";
    and: boolean;
    tests: { op: string; val: string }[];
  }
  | { kind: "top10"; top: boolean; percent: boolean; val: number }
  | { kind: "average"; above: boolean }
  | { kind: "dynamicDate"; type: string }
  | { kind: "color"; dxfId: number; cellColor: boolean }
  | { kind: "icon"; iconSet: string; iconId: number };

interface AutoFilterSpec {
  sheet: string;
  c1: number;
  c2: number;
  /** 数据行范围（不含表头/汇总行）。 */
  r1: number;
  r2: number;
  columns: { col: number; criterion: FilterCriterion }[];
}

/** autoFilter/table 的 ref（如 A1:C10）解析为列/行范围。 */
function parseFilterRef(
  ref: string,
): { c1: number; c2: number; r1: number; r2: number } | null {
  const cells = [...ref.matchAll(/\$?([A-Za-z]{1,3})\$?([0-9]+)/g)];
  if (cells.length === 0 || cells.length > 2) return null;
  const cols = cells.map((c) => sharedColIndex((c[1] as string).toUpperCase()));
  const rows = cells.map((c) => Number(c[2]));
  return {
    c1: Math.min(...cols), c2: Math.max(...cols),
    r1: Math.min(...rows), r2: Math.max(...rows),
  };
}

const FILTER_CUSTOM_OPS = new Set([
  "equal", "notEqual", "lessThan", "lessThanOrEqual",
  "greaterThan", "greaterThanOrEqual",
]);

/**
 * 解析一个 autoFilter 的 filterColumn 条件；任一列条件不
 * 支持时回 null（调用方退回 hidden 口径）。无条件列（只有
 * 筛选按钮）同样回 null。
 */
function parseAutoFilterSpec(
  sheet: string,
  range: { c1: number; c2: number; r1: number; r2: number },
  inner: string,
): AutoFilterSpec | null {
  if (range.r2 < range.r1) return null;
  const columns: AutoFilterSpec["columns"] = [];
  for (const m of inner.matchAll(
    /<filterColumn\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filterColumn>)/g,
  )) {
    const colId = /\bcolId="([0-9]+)"/.exec(m[1] as string)?.[1];
    if (colId === undefined) return null;
    const col = range.c1 + Number(colId);
    if (col > range.c2) return null;
    const body = m[2] ?? "";
    if (body.trim() === "") continue;
    if (/<extLst\b/.test(body)) return null;
    const kinds = [
      /<filters\b/.test(body), /<customFilters\b/.test(body),
      /<top10\b/.test(body), /<dynamicFilter\b/.test(body),
      /<colorFilter\b/.test(body), /<iconFilter\b/.test(body),
    ].filter(Boolean).length;
    if (kinds !== 1) return null;
    let criterion: FilterCriterion | null = null;
    const filters = /<filters\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filters>)/
      .exec(body);
    if (filters) {
      const fInner = filters[2] ?? "";
      const dateGroups: Record<string, number>[] = [];
      for (const dg of fInner.matchAll(/<dateGroupItem\b([^>]*?)\/>/g)) {
        const group: Record<string, number> = {};
        for (const part of ["year", "month", "day", "hour", "minute", "second"]) {
          const v = new RegExp(`\\b${part}="([0-9]+)"`)
            .exec(dg[1] as string)?.[1];
          if (v !== undefined) group[part] = Number(v);
        }
        if (Object.keys(group).length === 0) return null;
        dateGroups.push(group);
      }
      criterion = {
        kind: "values",
        values: [...fInner.matchAll(/<filter\b[^>]*\bval="([^"]*)"/g)]
          .map((x) => unesc(x[1] as string)),
        blank: /\bblank="(?:1|true)"/.test(filters[1] as string),
        dateGroups,
      };
    }
    const custom = /<customFilters\b([^>]*?)>([\s\S]*?)<\/customFilters>/
      .exec(body);
    if (custom) {
      const tests: { op: string; val: string }[] = [];
      for (const t of (custom[2] as string)
        .matchAll(/<customFilter\b([^>]*?)\/>/g)) {
        const op = /\boperator="([^"]+)"/.exec(t[1] as string)?.[1]
          ?? "equal";
        if (!FILTER_CUSTOM_OPS.has(op)) return null;
        tests.push({
          op,
          val: unesc(/\bval="([^"]*)"/.exec(t[1] as string)?.[1] ?? ""),
        });
      }
      if (tests.length === 0) return null;
      criterion = {
        kind: "custom",
        and: /\band="(?:1|true)"/.test(custom[1] as string),
        tests,
      };
    }
    const top10 = /<top10\b([^>]*?)\/>/.exec(body);
    if (top10) {
      const attrs = top10[1] as string;
      const val = Number(/\bval="([^"]+)"/.exec(attrs)?.[1]);
      if (!Number.isFinite(val) || val <= 0) return null;
      criterion = {
        kind: "top10",
        top: !/\btop="(?:0|false)"/.test(attrs),
        percent: /\bpercent="(?:1|true)"/.test(attrs),
        val,
      };
    }
    const dynamic = /<dynamicFilter\b([^>]*?)\/>/.exec(body);
    if (dynamic) {
      const type = /\btype="([^"]+)"/.exec(dynamic[1] as string)?.[1];
      if (type === "aboveAverage" || type === "belowAverage") {
        criterion = { kind: "average", above: type === "aboveAverage" };
      } else if (type !== undefined && DYNAMIC_DATE_TYPES.has(type)) {
        criterion = { kind: "dynamicDate", type };
      } else return null;
    }
    const color = /<colorFilter\b([^>]*?)\/>/.exec(body);
    if (color) {
      const attrs = color[1] as string;
      const dxfId = /\bdxfId="([0-9]+)"/.exec(attrs)?.[1];
      if (dxfId === undefined) return null;
      criterion = {
        kind: "color",
        dxfId: Number(dxfId),
        // cellColor 缺省 true（按填充色筛），0/false 按字体色。
        cellColor: !/\bcellColor="(?:0|false)"/.test(attrs),
      };
    }
    const icon = /<iconFilter\b([^>]*?)\/>/.exec(body);
    if (icon) {
      const attrs = icon[1] as string;
      const iconSet = /\biconSet="([^"]+)"/.exec(attrs)?.[1];
      const iconId = /\biconId="([0-9]+)"/.exec(attrs)?.[1];
      const count = iconSet ? ICON_SET_COUNTS[iconSet] : undefined;
      if (!iconSet || iconId === undefined || count === undefined
        || Number(iconId) >= count) return null;
      criterion = { kind: "icon", iconSet, iconId: Number(iconId) };
    }
    if (!criterion) return null;
    columns.push({ col, criterion });
  }
  if (columns.length === 0) return null;
  return { sheet, ...range, columns };
}

type FilterCellValue = number | string | boolean | null;

function filterNumeric(text: string): number | null {
  const t = text.trim();
  if (!/^-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(t)) {
    return null;
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function filterWildcardMatch(pattern: string, text: string): boolean {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] as string;
    if (ch === "~" && i + 1 < pattern.length
      && "*?~".includes(pattern[i + 1] as string)) {
      re += (pattern[++i] as string).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "*") re += "[\\s\\S]*";
    else if (ch === "?") re += "[\\s\\S]";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${re}$`, "i").test(text);
}

/** Excel 1900 日期序列拆年月日时分秒（含假闰日 1900-02-29）。 */
function filterDateParts(serial: number): Record<string, number> | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  let days = Math.floor(serial);
  let secs = Math.round((serial - days) * 86400);
  if (secs >= 86400) { secs -= 86400; days += 1; }
  let ymd: [number, number, number];
  if (days === 60) {
    ymd = [1900, 2, 29];
  } else {
    const base = Date.UTC(1899, 11, 31)
      + (days < 60 ? days : days - 1) * 86400000;
    const d = new Date(base);
    ymd = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
  }
  return {
    year: ymd[0], month: ymd[1], day: ymd[2],
    hour: Math.floor(secs / 3600),
    minute: Math.floor((secs % 3600) / 60),
    second: secs % 60,
  };
}

/** dynamicFilter 日期类（第 421 批，ST_DynamicFilterType）。 */
const DYNAMIC_DATE_TYPES = new Set([
  "tomorrow", "today", "yesterday",
  "nextWeek", "thisWeek", "lastWeek",
  "nextMonth", "thisMonth", "lastMonth",
  "nextQuarter", "thisQuarter", "lastQuarter",
  "nextYear", "thisYear", "lastYear", "yearToDate",
  "Q1", "Q2", "Q3", "Q4",
  "M1", "M2", "M3", "M4", "M5", "M6",
  "M7", "M8", "M9", "M10", "M11", "M12",
]);

/** 年月日转日序数（UTC 天数，跨月/年比较用）。 */
function filterDayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

/**
 * dynamicFilter 日期类匹配（第 421 批）：cell 须为数值日期
 * 序列，只比日期部分（时刻不计，同 Excel 日期筛选）；锚点
 * 为求值时钟的本地年月日。周按周日起算（Excel 美式口径）；
 * Q1–Q4/M1–M12 只认季度/月份、不限年份；yearToDate 为
 * 本年 1 月 1 日至今日（含）。非数值/非日期序列不通过。
 */
function filterDynamicDateMatch(
  cell: FilterCellValue, type: string, now: Date,
): boolean {
  if (typeof cell !== "number") return false;
  const parts = filterDateParts(cell);
  if (!parts) return false;
  const y = parts["year"] as number;
  const mo = parts["month"] as number;
  const d = parts["day"] as number;
  if (/^Q[1-4]$/.test(type)) {
    return Math.floor((mo - 1) / 3) + 1 === Number(type[1]);
  }
  if (/^M(?:[1-9]|1[0-2])$/.test(type)) return mo === Number(type.slice(1));
  const cellDay = filterDayNumber(y, mo, d);
  const ny = now.getFullYear();
  const nm = now.getMonth() + 1;
  const nd = now.getDate();
  const today = filterDayNumber(ny, nm, nd);
  const inRange = (a: number, b: number) => cellDay >= a && cellDay <= b;
  switch (type) {
    case "today": return cellDay === today;
    case "yesterday": return cellDay === today - 1;
    case "tomorrow": return cellDay === today + 1;
    case "thisWeek":
    case "lastWeek":
    case "nextWeek": {
      const sunday = today - now.getDay()
        + (type === "lastWeek" ? -7 : type === "nextWeek" ? 7 : 0);
      return inRange(sunday, sunday + 6);
    }
    case "thisMonth":
    case "lastMonth":
    case "nextMonth": {
      const shift = type === "lastMonth" ? -1 : type === "nextMonth" ? 1 : 0;
      const first = new Date(Date.UTC(ny, nm - 1 + shift, 1));
      const last = new Date(Date.UTC(ny, nm + shift, 0));
      return inRange(
        Math.floor(first.getTime() / 86400000),
        Math.floor(last.getTime() / 86400000),
      );
    }
    case "thisQuarter":
    case "lastQuarter":
    case "nextQuarter": {
      const shift = type === "lastQuarter" ? -3
        : type === "nextQuarter" ? 3 : 0;
      const qm = Math.floor((nm - 1) / 3) * 3 + shift;
      const first = new Date(Date.UTC(ny, qm, 1));
      const last = new Date(Date.UTC(ny, qm + 3, 0));
      return inRange(
        Math.floor(first.getTime() / 86400000),
        Math.floor(last.getTime() / 86400000),
      );
    }
    case "thisYear":
    case "lastYear":
    case "nextYear": {
      const yy = ny + (type === "lastYear" ? -1 : type === "nextYear" ? 1 : 0);
      return y === yy;
    }
    case "yearToDate":
      return inRange(filterDayNumber(ny, 1, 1), today);
    default:
      return false;
  }
}

function filterValuesMatch(
  cell: FilterCellValue,
  criterion: Extract<FilterCriterion, { kind: "values" }>,
): boolean {
  if (cell === null || cell === "") return criterion.blank;
  for (const val of criterion.values) {
    if (typeof cell === "number") {
      const n = filterNumeric(val);
      if (n !== null && n === cell) return true;
    } else if (typeof cell === "boolean") {
      if (val.toUpperCase() === (cell ? "TRUE" : "FALSE")) return true;
    } else if (cell.toLowerCase() === val.toLowerCase()) {
      return true;
    }
  }
  if (typeof cell === "number" && criterion.dateGroups.length > 0) {
    const parts = filterDateParts(cell);
    if (parts && criterion.dateGroups.some((g) =>
      Object.entries(g).every(([k, v]) => parts[k] === v))) {
      return true;
    }
  }
  return false;
}

function filterCustomMatch(
  cell: FilterCellValue, op: string, val: string,
): boolean {
  if (cell === null || cell === "") {
    if (op === "equal") return val === "";
    if (op === "notEqual") return val !== "";
    return false;
  }
  const hasWildcard = /(?:^|[^~])[*?]/.test(val);
  if (hasWildcard && (op === "equal" || op === "notEqual")) {
    const matched = typeof cell === "string"
      && filterWildcardMatch(val, cell);
    return op === "equal" ? matched : !matched;
  }
  const cellNum = typeof cell === "number" ? cell
    : typeof cell === "string" ? filterNumeric(cell) : null;
  const valNum = filterNumeric(val);
  let cmp: number;
  if (cellNum !== null && valNum !== null) {
    cmp = cellNum < valNum ? -1 : cellNum > valNum ? 1 : 0;
  } else {
    // Excel 类型序：数值 < 文本 < 布尔；同类文本不分大小写比。
    const rank = (v: FilterCellValue) =>
      typeof v === "number" ? 0 : typeof v === "boolean" ? 2 : 1;
    const valRank = valNum !== null ? 0
      : /^(?:TRUE|FALSE)$/i.test(val) ? 2 : 1;
    if (rank(cell) !== valRank) {
      cmp = rank(cell) < valRank ? -1 : 1;
    } else {
      const a = String(cell).toLowerCase();
      const b = val.toLowerCase();
      cmp = a < b ? -1 : a > b ? 1 : 0;
    }
  }
  switch (op) {
    case "equal": return cmp === 0;
    case "notEqual": return cmp !== 0;
    case "lessThan": return cmp < 0;
    case "lessThanOrEqual": return cmp <= 0;
    case "greaterThan": return cmp > 0;
    default: return cmp >= 0;
  }
}

/** 格的直接样式颜色（第 423 批 colorFilter 用）。 */
interface CellColors {
  /** 填充色规格；无填充为 null。 */
  fill: string | null;
  /** 字体色规格；未设为 "auto"。 */
  font: string;
}

interface FilterColorSource {
  /** dxfs 每项的填充/字体色规格（缺一为 null）。 */
  dxfs: { fill: string | null; font: string | null }[];
  /** 按表名查格颜色（col/row 均为 1 起）。 */
  lookup: (sheet: string, col: number, row: number) => CellColors;
}

/**
 * 主题色板（第 427 批）：theme 索引 → RRGGBB。索引口径
 * ECMA：0=lt1、1=dk1、2=lt2、3=dk2、4–9=accent1–6、
 * 10=hlink、11=folHlink（clrScheme 里的书写序是 dk1 在
 * lt1 前，别按书写序对号）。
 */
type ThemePalette = (string | null)[];

const THEME_INDEX_NAMES = [
  "lt1", "dk1", "lt2", "dk2",
  "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
  "hlink", "folHlink",
];

/**
 * indexed 默认色板（第 429 批）：ECMA indexed 0–63 的
 * RRGGBB（0–7 为系统色、缺省值与 8–15 相同）。64/65 是
 * 系统前景/背景色、无固定 rgb，不入板、仍按 indexed
 * 规格全等比对。styles.xml 的 colors/indexedColors 可
 * 逐项覆盖（见 parseIndexedPalette）。
 */
const DEFAULT_INDEXED_COLORS = [
  "000000", "FFFFFF", "FF0000", "00FF00",
  "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "000000", "FFFFFF", "FF0000", "00FF00",
  "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000",
  "800080", "008080", "C0C0C0", "808080",
  "9999FF", "993366", "FFFFCC", "CCFFFF",
  "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF",
  "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99",
  "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00",
  "FF9900", "FF6600", "666699", "969696",
  "003366", "339966", "003300", "333300",
  "993300", "993366", "333399", "333333",
];

/**
 * 解析 xl/theme/theme1.xml（缺则取 xl/theme 下首个 xml）
 * 的 clrScheme（第 427 批）：每色认 srgbClr 的 val 或
 * sysClr 的 lastClr。无主题文件/无 clrScheme 回 null，
 * theme 规格退回全等比对。
 */
function parseThemePalette(entries: ZipReadEntry[]): ThemePalette | null {
  const name = entries.some((e) => e.name === "xl/theme/theme1.xml")
    ? "xl/theme/theme1.xml"
    : entries.find((e) => /^xl\/theme\/[^/]+\.xml$/.test(e.name))?.name;
  if (!name) return null;
  const xml = entryText(entries, name);
  if (xml === null) return null;
  const scheme = /<(?:\w+:)?clrScheme\b[^>]*>([\s\S]*?)<\/(?:\w+:)?clrScheme>/
    .exec(xml)?.[1];
  if (scheme === undefined) return null;
  return THEME_INDEX_NAMES.map((colorName) => {
    const inner = new RegExp(
      `<(?:\\w+:)?${colorName}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${colorName}>`,
    ).exec(scheme)?.[1];
    if (inner === undefined) return null;
    const hex = /<(?:\w+:)?srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/
      .exec(inner)?.[1]
      ?? /<(?:\w+:)?sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/
        .exec(inner)?.[1];
    return hex ? hex.toUpperCase() : null;
  });
}

/**
 * indexed 色板（第 429 批）：styles.xml 的
 * colors/indexedColors 按书写序逐项覆盖默认板（rgbColor
 * 的 rgb 认 6/8 位、取后 6 位）；无自定义段或某项写坏
 * 时该项用默认板。回 indexed 索引 → RRGGBB。
 */
function parseIndexedPalette(stylesXml: string): string[] {
  const section = styleSection(stylesXml, "indexedColors");
  if (!section) return DEFAULT_INDEXED_COLORS;
  const custom = [...section.matchAll(/<rgbColor\b[^>]*\brgb="([0-9A-Fa-f]+)"/g)]
    .map((m) => (m[1] as string).toUpperCase().slice(-6));
  return DEFAULT_INDEXED_COLORS.map((def, i) =>
    custom[i]?.length === 6 ? custom[i] as string : def);
}

/** 颜色比对用的两块色板（主题第 427 批、indexed 第 429 批）。 */
interface ColorPalettes {
  theme: ThemePalette | null;
  indexed: string[];
}

/**
 * tint 折算（第 427 批，同 OOXML/Excel）：RGB 转 HSL 后
 * 只动亮度——tint>0 向白靠（L'=L(1-tint)+tint），tint<0
 * 向黑靠（L'=L(1+tint)）；通道四舍五入。
 */
function applyTint(rgb6: string, tint: number): string {
  const t = Math.max(-1, Math.min(1, tint));
  if (t === 0) return rgb6;
  const [r, g, b] = [0, 2, 4].map(
    (i) => parseInt(rgb6.slice(i, i + 2), 16) / 255,
  ) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let lum = (max + min) / 2;
  const delta = max - min;
  let hue = 0;
  let sat = 0;
  if (delta !== 0) {
    sat = delta / (1 - Math.abs(2 * lum - 1));
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  lum = t > 0 ? lum * (1 - t) + t : lum * (1 + t);
  const chroma = (1 - Math.abs(2 * lum - 1)) * sat;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lum - chroma / 2;
  const seg = Math.floor(hue / 60) % 6;
  const rgb = [
    [chroma, x, 0], [x, chroma, 0], [0, chroma, x],
    [0, x, chroma], [x, 0, chroma], [chroma, 0, x],
  ][seg] as number[];
  return rgb.map(
    (c) => Math.round((c + m) * 255).toString(16).padStart(2, "0"),
  ).join("").toUpperCase();
}

/**
 * 颜色元素属性规范化为可比规格（第 423 批）：rgb 大写
 * （6 位补 FF 透明度）、theme 带 tint（缺省 0）、indexed、
 * auto；规格全等才算同色。第 427 批起有主题色板时 theme
 * 先换算成 rgb，theme 与等值 rgb 互认；色板缺该索引仍
 * 回 theme 规格全等比对。第 429 批 indexed 0–63 按色板
 * （默认板、styles.xml indexedColors 覆盖）换算 rgb 与
 * rgb/theme 互认；64/65 系统色与越界索引仍按 indexed
 * 规格全等比对。
 */
function colorSpec(
  attrs: string, palettes: ColorPalettes,
): string | null {
  const rgb = /\brgb="([0-9A-Fa-f]+)"/.exec(attrs)?.[1];
  if (rgb) {
    const up = rgb.toUpperCase();
    return `rgb:${up.length === 6 ? `FF${up}` : up}`;
  }
  const theme = /\btheme="([0-9]+)"/.exec(attrs)?.[1];
  if (theme !== undefined) {
    const tint = Number(/\btint="([^"]+)"/.exec(attrs)?.[1] ?? "0");
    const base = palettes.theme?.[Number(theme)] ?? null;
    if (base !== null) {
      return `rgb:FF${applyTint(base, Number.isFinite(tint) ? tint : 0)}`;
    }
    return `theme:${theme}:${Number.isFinite(tint) ? tint : 0}`;
  }
  const indexed = /\bindexed="([0-9]+)"/.exec(attrs)?.[1];
  if (indexed !== undefined) {
    const base = palettes.indexed[Number(indexed)];
    return base !== undefined ? `rgb:FF${base}` : `indexed:${indexed}`;
  }
  if (/\bauto="(?:1|true)"/.test(attrs)) return "auto";
  return null;
}

/** font 元素内的 color 规格（无 color 元素为 null）。 */
function fontColorSpec(
  fontInner: string, palettes: ColorPalettes,
): string | null {
  const color = /<color\b([^>]*?)\/>/.exec(fontInner);
  return color ? colorSpec(color[1] as string, palettes) : null;
}

/**
 * fill 元素内的填充色规格：patternType=none/缺失为无填充；
 * solid 取 fgColor（缺则 bgColor），其余图案取 bgColor
 * （缺则 fgColor）。dxf 的 fill 惯例把颜色写在 bgColor
 * 且常不写 patternType，dxf=true 时 bgColor 优先、不看
 * patternType。gradientFill 不认（回 null）。
 */
function fillColorSpec(
  fillInner: string, dxf: boolean, palettes: ColorPalettes,
): string | null {
  const pattern = /<patternFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/patternFill>)/
    .exec(fillInner);
  if (!pattern) return null;
  const type = /\bpatternType="([^"]+)"/.exec(pattern[1] as string)?.[1];
  const inner = pattern[2] ?? "";
  const fg = /<fgColor\b([^>]*?)\/>/.exec(inner);
  const bg = /<bgColor\b([^>]*?)\/>/.exec(inner);
  const fgSpec = fg ? colorSpec(fg[1] as string, palettes) : null;
  const bgSpec = bg ? colorSpec(bg[1] as string, palettes) : null;
  if (dxf) return bgSpec ?? fgSpec;
  if (type === undefined || type === "none") return null;
  return type === "solid" ? fgSpec ?? bgSpec : bgSpec ?? fgSpec;
}

/** styles.xml 一节（fonts/fills/cellXfs/dxfs）的内层 xml。 */
function styleSection(xml: string, tag: string): string {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m?.[1] ?? "";
}

/**
 * 解析 xl/styles.xml（第 423 批）：fonts/fills 颜色、
 * cellXfs 每项的 fill/font 颜色、dxfs 每项颜色。无
 * styles.xml 回 null（colorFilter 整段退回 hidden 口径）。
 * cellXfs 直接认 fontId/fillId，不追 cellStyleXfs 继承与
 * applyFont/applyFill 开关（生成器惯例已把生效 id 写全）。
 */
function parseXlsxStyles(entries: ZipReadEntry[]): {
  cellXfs: CellColors[];
  dxfs: FilterColorSource["dxfs"];
} | null {
  const xml = entryText(entries, "xl/styles.xml");
  if (xml === null) return null;
  // 第 427 批：主题色板供 theme 颜色换算 rgb（无则 null）；
  // 第 429 批：indexed 色板（默认板加 indexedColors 覆盖）。
  const palettes: ColorPalettes = {
    theme: parseThemePalette(entries),
    indexed: parseIndexedPalette(xml),
  };
  const fonts = [...styleSection(xml, "fonts")
    .matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)]
    .map((m) => fontColorSpec(m[1] ?? "", palettes));
  const fills = [...styleSection(xml, "fills")
    .matchAll(/<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/g)]
    .map((m) => fillColorSpec(m[1] ?? "", false, palettes));
  const cellXfs = [...styleSection(xml, "cellXfs")
    .matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)]
    .map((m) => {
      const attrs = m[1] as string;
      const fontId = Number(/\bfontId="([0-9]+)"/.exec(attrs)?.[1] ?? "0");
      const fillId = Number(/\bfillId="([0-9]+)"/.exec(attrs)?.[1] ?? "0");
      return {
        fill: fills[fillId] ?? null,
        font: fonts[fontId] ?? "auto",
      };
    });
  const dxfs = [...styleSection(xml, "dxfs")
    .matchAll(/<dxf\b[^>]*?(?:\/>|>([\s\S]*?)<\/dxf>)/g)]
    .map((m) => {
      const inner = m[1] ?? "";
      const font = /<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/.exec(inner);
      const fill = /<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/.exec(inner);
      return {
        fill: fill ? fillColorSpec(fill[1] ?? "", true, palettes) : null,
        font: font ? fontColorSpec(font[1] ?? "", palettes) : null,
      };
    });
  return { cellXfs, dxfs };
}

/**
 * 一张表的格颜色查询（第 423 批）：格 s 优先，其次行 s
 * （须 customFormat=1 才生效，同 OOXML），再列 style；
 * 都没有或索引越界按无填充/自动字体色。条件格式显示色
 * 在 colorFilterCutoff 里盖过这里（第 433 批）；表格
 * 样式显示色仍不算。
 */
function sheetColorLookup(
  xml: string, cellXfs: CellColors[],
): (col: number, row: number) => CellColors {
  const cellStyle = new Map<string, number>();
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>)/g)) {
    const attrs = m[1] as string;
    const ref = /\br="([A-Za-z]+[0-9]+)"/.exec(attrs)?.[1];
    const s = /\bs="([0-9]+)"/.exec(attrs)?.[1];
    if (ref && s !== undefined) cellStyle.set(ref.toUpperCase(), Number(s));
  }
  const rowStyle = new Map<number, number>();
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>)/g)) {
    const attrs = m[1] as string;
    const r = /\br="([0-9]+)"/.exec(attrs)?.[1];
    const s = /\bs="([0-9]+)"/.exec(attrs)?.[1];
    if (r && s !== undefined && /\bcustomFormat="(?:1|true)"/.test(attrs)) {
      rowStyle.set(Number(r), Number(s));
    }
  }
  const colStyles: { min: number; max: number; s: number }[] = [];
  for (const m of xml.matchAll(/<col\b([^>]*?)\/>/g)) {
    const attrs = m[1] as string;
    const min = Number(/\bmin="([0-9]+)"/.exec(attrs)?.[1]);
    const max = Number(/\bmax="([0-9]+)"/.exec(attrs)?.[1]);
    const s = /\bstyle="([0-9]+)"/.exec(attrs)?.[1];
    if (Number.isFinite(min) && Number.isFinite(max) && s !== undefined) {
      colStyles.push({ min, max, s: Number(s) });
    }
  }
  return (col, row) => {
    let name = "";
    for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    }
    const idx = cellStyle.get(`${name}${row}`)
      ?? rowStyle.get(row)
      ?? colStyles.find((c) => col >= c.min && col <= c.max)?.s;
    return (idx !== undefined ? cellXfs[idx] : undefined)
      ?? { fill: null, font: "auto" };
  };
}

/** ST_IconSetType 各集图标数（第 425 批 iconFilter 用）。 */
const ICON_SET_COUNTS: Record<string, number> = {
  "3Arrows": 3, "3ArrowsGray": 3, "3Flags": 3,
  "3TrafficLights1": 3, "3TrafficLights2": 3, "3Signs": 3,
  "3Symbols": 3, "3Symbols2": 3, "3Stars": 3, "3Triangles": 3,
  "4Arrows": 4, "4ArrowsGray": 4, "4RedToBlack": 4,
  "4Rating": 4, "4TrafficLights": 4,
  "5Arrows": 5, "5ArrowsGray": 5, "5Rating": 5, "5Quarters": 5,
};

/** 条件格式 iconSet 规则（第 425 批，431 批补 formula
 * 阈值与自定义 cfIcon）；cfIcons 为 null 表示清单写坏、
 * 不可重算，缺省表示无自定义图标。 */
interface IconSetRule {
  iconSet: string;
  reverse: boolean;
  ranges: { c1: number; c2: number; r1: number; r2: number }[];
  cfvos: { type: string; val: number | null; formula?: string }[];
  cfIcons?: { iconSet: string; iconId: number }[] | null | undefined;
}

/** sqref（如 A2:A10 B2:B10，整列 A:A/整行 2:2 同认）解析。 */
function parseSqref(
  sqref: string,
): { c1: number; c2: number; r1: number; r2: number }[] | null {
  const out: { c1: number; c2: number; r1: number; r2: number }[] = [];
  for (const part of sqref.trim().split(/\s+/)) {
    const m = /^\$?([A-Za-z]{1,3})?\$?([0-9]+)?(?::\$?([A-Za-z]{1,3})?\$?([0-9]+)?)?$/
      .exec(part);
    if (!m || (!m[1] && !m[2])) return null;
    const col = (s?: string) => s
      ? sharedColIndex(s.toUpperCase()) : null;
    const cA = col(m[1]);
    const cB = m[3] !== undefined || m[4] !== undefined ? col(m[3]) : cA;
    const rA = m[2] !== undefined ? Number(m[2]) : null;
    const rB = m[3] !== undefined || m[4] !== undefined
      ? (m[4] !== undefined ? Number(m[4]) : null) : rA;
    out.push({
      c1: Math.min(cA ?? 1, cB ?? 16384),
      c2: Math.max(cA ?? 1, cB ?? 16384),
      r1: Math.min(rA ?? 1, rB ?? 1048576),
      r2: Math.max(rA ?? 1, rB ?? 1048576),
    });
  }
  return out.length > 0 ? out : null;
}

/** 一张表的条件格式 iconSet 规则（第 425 批，431 批
 * 补 formula 阈值、自定义 cfIcon 与 x14 扩展规则）。 */
function sheetIconSetRules(xml: string): IconSetRule[] {
  const rules: IconSetRule[] = [];
  const parseCfvos = (inner: string): IconSetRule["cfvos"] =>
    [...inner.matchAll(
      /<(?:\w+:)?cfvo\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?cfvo>)/g,
    )].map((v) => {
      const attrs = v[1] as string;
      const type = /\btype="([^"]+)"/.exec(attrs)?.[1] ?? "num";
      const val = /\bval="([^"]+)"/.exec(attrs)?.[1];
      if (type === "formula") {
        // 标准写法公式在 val 属性，x14 写法在 xm:f 子元素。
        const child = /<(?:\w+:)?f>([\s\S]*?)<\/(?:\w+:)?f>/
          .exec(v[2] ?? "")?.[1];
        const formula = unesc((val ?? child ?? "")).trim();
        return { type, val: null, ...(formula ? { formula } : {}) };
      }
      const num = val !== undefined ? Number(val) : null;
      return {
        type,
        val: num !== null && Number.isFinite(num) ? num : null,
      };
    });
  const parseCfIcons = (
    inner: string,
  ): IconSetRule["cfIcons"] => {
    const found = [...inner.matchAll(/<(?:\w+:)?cfIcon\b([^>]*?)\/>/g)];
    if (found.length === 0) return undefined;
    const icons: { iconSet: string; iconId: number }[] = [];
    for (const v of found) {
      const attrs = v[1] as string;
      const iconSet = /\biconSet="([^"]+)"/.exec(attrs)?.[1];
      const iconId = /\biconId="([0-9]+)"/.exec(attrs)?.[1];
      if (!iconSet || iconId === undefined) return null;
      icons.push({ iconSet, iconId: Number(iconId) });
    }
    return icons;
  };
  const collect = (
    ranges: IconSetRule["ranges"], body: string, prefixed: boolean,
  ) => {
    const ruleRe = prefixed
      ? /<\w+:cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\w+:cfRule>)/g
      : /<cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/cfRule>)/g;
    for (const r of body.matchAll(ruleRe)) {
      if (!/\btype="iconSet"/.test(r[1] as string)) continue;
      const inner = r[2] ?? "";
      const set = (prefixed
        ? /<\w+:iconSet\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\w+:iconSet>)/
        : /<iconSet\b([^>]*?)(?:\/>|>([\s\S]*?)<\/iconSet>)/)
        .exec(inner);
      if (!set) continue;
      const setInner = set[2] ?? "";
      rules.push({
        iconSet: /\biconSet="([^"]+)"/.exec(set[1] as string)?.[1]
          ?? "3TrafficLights1",
        reverse: /\breverse="(?:1|true)"/.test(set[1] as string),
        ranges,
        cfvos: parseCfvos(setInner),
        cfIcons: parseCfIcons(setInner),
      });
    }
  };
  for (const m of xml.matchAll(
    /<conditionalFormatting\b([^>]*?)>([\s\S]*?)<\/conditionalFormatting>/g,
  )) {
    const sqref = /\bsqref="([^"]+)"/.exec(m[1] as string)?.[1];
    const ranges = sqref ? parseSqref(unesc(sqref)) : null;
    if (ranges) collect(ranges, m[2] as string, false);
  }
  // x14 扩展（自定义图标的真实存放处）：带前缀的
  // conditionalFormatting，sqref 在 xm:sqref 子元素里。
  for (const m of xml.matchAll(
    /<([A-Za-z_][\w.-]*):conditionalFormatting\b[^>]*>([\s\S]*?)<\/\1:conditionalFormatting>/g,
  )) {
    const body = m[2] as string;
    const sqref = /<(?:\w+:)?sqref>([^<]+)<\/(?:\w+:)?sqref>/
      .exec(body)?.[1];
    const ranges = sqref ? parseSqref(unesc(sqref.trim())) : null;
    if (ranges) collect(ranges, body, true);
  }
  return rules;
}

/**
 * iconFilter 逐行判定（第 425 批，431 批补 formula
 * 阈值与自定义 cfIcon）：sqref 覆盖筛选列数据区、且
 * 实际显示图标含筛选条件的 iconSet 规则须恰一条
 * （标准规则与 x14 孪生规则同时命中时取带 cfIcon
 * 的一条）；cfvo 个数须等于规则图标集档数，阈值认
 * num/percent/percentile/min/max/formula（percent 按
 * 规则区数值 min–max 折算，percentile 按
 * PERCENTILE.INC 线性插值，formula 以覆盖区左上角
 * 为相对引用锚点由调用方整簿求值、结果须数值），
 * 未知 type 回 null 整段退回。值落入档位（低于首
 * 阈值按首档），reverse 时档序反转；有 cfIcon 清单
 * 时逐档显示图标按清单（个数须等于档数、图标须在
 * 其集内），筛选条件与显示图标的集与序都须合。
 * 非数值格与规则区外格无图标、不通过。
 */
function iconFilterCutoff(
  rules: IconSetRule[] | undefined,
  criterion: Extract<FilterCriterion, { kind: "icon" }>,
  col: number,
  r1: number,
  r2: number,
  sheetValues: Map<string, FilterCellValue> | undefined,
  evalFormula?: (
    anchorCol: number, anchorRow: number, formula: string,
  ) => number | null,
): ((cell: FilterCellValue, row: number) => boolean) | null {
  const covering = (rules ?? []).filter((rule) =>
    rule.ranges.some((g) => col >= g.c1 && col <= g.c2
      && g.r2 >= r1 && g.r1 <= r2));
  let matching = covering.filter((rule) => rule.cfIcons
    ? rule.cfIcons.some((ci) => ci.iconSet === criterion.iconSet
      && ci.iconId === criterion.iconId)
    : rule.cfIcons === undefined
      && rule.iconSet === criterion.iconSet);
  if (matching.length > 1) {
    const custom = matching.filter((rule) => rule.cfIcons);
    const sig = (rule: IconSetRule) => JSON.stringify(
      [rule.ranges, rule.cfvos, rule.reverse]);
    if (custom.length === 1 && matching.every((rule) =>
      rule === custom[0]
      || sig(rule) === sig(custom[0] as IconSetRule))) {
      matching = custom;
    }
  }
  if (matching.length !== 1) return null;
  const rule = matching[0] as IconSetRule;
  const count = ICON_SET_COUNTS[rule.iconSet];
  if (count === undefined || rule.cfvos.length !== count) return null;
  if (rule.cfIcons !== undefined && (rule.cfIcons === null
    || rule.cfIcons.length !== count
    || rule.cfIcons.some((ci) => {
      const n = ICON_SET_COUNTS[ci.iconSet];
      return n === undefined || ci.iconId >= n;
    }))) return null;
  const nums: number[] = [];
  for (const [ref, v] of sheetValues ?? []) {
    if (typeof v !== "number") continue;
    const m = /^([A-Z]+)([0-9]+)$/.exec(ref);
    if (!m) continue;
    const c = sharedColIndex(m[1] as string);
    const row = Number(m[2]);
    if (rule.ranges.some((g) => c >= g.c1 && c <= g.c2
      && row >= g.r1 && row <= g.r2)) nums.push(v);
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const thresholds: number[] = [];
  for (const cfvo of rule.cfvos) {
    switch (cfvo.type) {
      case "num":
        if (cfvo.val === null) return null;
        thresholds.push(cfvo.val);
        break;
      case "formula": {
        if (!cfvo.formula || !evalFormula) return null;
        const anchor = rule.ranges.find((g) =>
          col >= g.c1 && col <= g.c2 && g.r2 >= r1 && g.r1 <= r2)
          ?? rule.ranges[0] as IconSetRule["ranges"][number];
        const v = evalFormula(anchor.c1, anchor.r1, cfvo.formula);
        if (v === null || !Number.isFinite(v)) return null;
        thresholds.push(v);
        break;
      }
      case "min":
      case "max":
        if (sorted.length === 0) return null;
        thresholds.push(cfvo.type === "min"
          ? sorted[0] as number : sorted[sorted.length - 1] as number);
        break;
      case "percent": {
        if (cfvo.val === null || sorted.length === 0) return null;
        const lo = sorted[0] as number;
        const hi = sorted[sorted.length - 1] as number;
        thresholds.push(lo + (hi - lo) * cfvo.val / 100);
        break;
      }
      case "percentile": {
        if (cfvo.val === null || sorted.length === 0) return null;
        const rank = cfvo.val / 100 * (sorted.length - 1);
        const lo = Math.floor(rank);
        const hi = Math.min(sorted.length - 1, lo + 1);
        thresholds.push((sorted[lo] as number)
          + ((sorted[hi] as number) - (sorted[lo] as number))
          * (rank - lo));
        break;
      }
      default:
        return null;
    }
  }
  return (cell, row) => {
    if (typeof cell !== "number") return false;
    if (!rule.ranges.some((g) => col >= g.c1 && col <= g.c2
      && row >= g.r1 && row <= g.r2)) return false;
    let bucket = 0;
    thresholds.forEach((t, i) => { if (cell >= t) bucket = i; });
    const shown = rule.reverse ? count - 1 - bucket : bucket;
    if (rule.cfIcons) {
      const ci = rule.cfIcons[shown] as { iconSet: string; iconId: number };
      return ci.iconSet === criterion.iconSet
        && ci.iconId === criterion.iconId;
    }
    return shown === criterion.iconId;
  };
}

/** 条件格式颜色规则（第 433 批 colorFilter 显示色用）。 */
interface CfColorRule {
  priority: number;
  stopIfTrue: boolean;
  dxfId: number | null;
  type: string;
  operator: string | null;
  text: string | null;
  formulas: string[];
  ranges: IconSetRule["ranges"];
  rank: number;
  percent: boolean;
  bottom: boolean;
  aboveAverage: boolean;
  equalAverage: boolean;
  stdDev: number;
  timePeriod: string | null;
}

/** 一张表的条件格式颜色规则（第 433 批，只认标准写法）。 */
function sheetCfColorRules(xml: string): CfColorRule[] {
  const rules: CfColorRule[] = [];
  let order = 0;
  for (const m of xml.matchAll(
    /<conditionalFormatting\b([^>]*?)>([\s\S]*?)<\/conditionalFormatting>/g,
  )) {
    const sqref = /\bsqref="([^"]+)"/.exec(m[1] as string)?.[1];
    const ranges = sqref ? parseSqref(unesc(sqref)) : null;
    if (!ranges) continue;
    for (const r of (m[2] as string).matchAll(
      /<cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/cfRule>)/g,
    )) {
      const attrs = r[1] as string;
      const type = /\btype="([^"]+)"/.exec(attrs)?.[1] ?? "";
      if (type === "iconSet") continue;
      const num = (name: string, dflt: number) => {
        const v = Number(
          new RegExp(`\\b${name}="([^"]+)"`).exec(attrs)?.[1]);
        return Number.isFinite(v) ? v : dflt;
      };
      const bool = (name: string, dflt: boolean) => {
        const v = new RegExp(`\\b${name}="([^"]+)"`)
          .exec(attrs)?.[1];
        return v === undefined ? dflt : v === "1" || v === "true";
      };
      const dxfId = /\bdxfId="([0-9]+)"/.exec(attrs)?.[1];
      rules.push({
        priority: num("priority", 1_000_000 + order),
        stopIfTrue: bool("stopIfTrue", false),
        dxfId: dxfId === undefined ? null : Number(dxfId),
        type,
        operator: /\boperator="([^"]+)"/.exec(attrs)?.[1] ?? null,
        text: (() => {
          const t = /\btext="([^"]*)"/.exec(attrs)?.[1];
          return t === undefined ? null : unesc(t);
        })(),
        formulas: [...(r[2] ?? "").matchAll(
          /<formula>([\s\S]*?)<\/formula>/g,
        )].map((f) => unesc(f[1] as string).trim()),
        ranges,
        rank: num("rank", 10),
        percent: bool("percent", false),
        bottom: bool("bottom", false),
        aboveAverage: bool("aboveAverage", true),
        equalAverage: bool("equalAverage", false),
        stdDev: num("stdDev", 0),
        timePeriod: /\btimePeriod="([^"]+)"/.exec(attrs)?.[1] ?? null,
      });
      order++;
    }
  }
  return rules;
}

/** CF 比较：Excel 类型序数值<文本<布尔，同类文本不分大小写。 */
function cfCompare(
  a: FilterCellValue, b: FilterCellValue,
): number | null {
  if (a === null || b === null) return null;
  const rank = (v: FilterCellValue) =>
    typeof v === "number" ? 0 : typeof v === "boolean" ? 2 : 1;
  if (rank(a) !== rank(b)) return rank(a) < rank(b) ? -1 : 1;
  if (typeof a === "number" && typeof b === "number") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const sa = String(a).toLowerCase();
  const sb = String(b).toLowerCase();
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

const CF_SUPPORTED_TYPES = new Set([
  "cellIs", "expression", "containsText", "duplicateValues",
  "uniqueValues", "top10", "aboveAverage", "containsBlanks",
  "notContainsBlanks", "containsErrors", "notContainsErrors",
  "timePeriod",
]);

/**
 * colorFilter 逐行判定（第 433 批）：显示色 = 直接样式
 * 被覆盖该格的条件格式规则按 priority 合并盖过（填充/
 * 字体各自取最高优先级命中规则的 dxf 色，stopIfTrue
 * 命中后不再看低优先级）。规则认 cellIs（公式逐格相对
 * 平移求值、空格按 0 比）、expression（公式真值）、
 * containsText 四算子、duplicate/uniqueValues（规则区
 * 内计数，文本不分大小写、空格不计）、top10（并列全
 * 保留）、aboveAverage（含 equalAverage/stdDev，总体
 * 标准差）、contains/notContains Blanks/Errors、
 * timePeriod（以求值时钟为锚）。colorScale/dataBar 或
 * 未知类型规则覆盖筛选列数据区时回 null 整段退回
 * （显示色算不出不猜）；公式 distinct 过多同样退回。
 */
function colorFilterCutoff(
  colors: FilterColorSource,
  rules: CfColorRule[] | undefined,
  criterion: Extract<FilterCriterion, { kind: "color" }>,
  sheet: string,
  col: number,
  r1: number,
  r2: number,
  sheetValues: Map<string, FilterCellValue> | undefined,
  errorRefs: Set<string> | undefined,
  now: Date,
  evalFormulas: (
    formulas: string[],
  ) => Map<string, { value: FilterCellValue; error: boolean }> | null,
): ((cell: FilterCellValue, row: number) => boolean) | null {
  const dxf = colors.dxfs[criterion.dxfId];
  const target = criterion.cellColor ? dxf?.fill : dxf?.font;
  if (!target) return null;
  const inRanges = (rule: CfColorRule, c: number, row: number) =>
    rule.ranges.some((g) => c >= g.c1 && c <= g.c2
      && row >= g.r1 && row <= g.r2);
  const covering = (rules ?? []).filter((rule) =>
    rule.ranges.some((g) => col >= g.c1 && col <= g.c2
      && g.r2 >= r1 && g.r1 <= r2));
  if (covering.some((rule) => !CF_SUPPORTED_TYPES.has(rule.type))) {
    return null;
  }
  const sorted = [...covering].sort((a, b) => a.priority - b.priority);
  const colName = (c: number): string => {
    let s = "";
    for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) {
      s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    }
    return s;
  };
  // 规则区聚合（duplicate/top10/aboveAverage 用全区值）。
  interface Agg {
    counts?: Map<string, number>;
    cutoff?: number;
    mean?: number;
    sd?: number;
  }
  const aggs = new Map<CfColorRule, Agg>();
  for (const rule of sorted) {
    if (!["duplicateValues", "uniqueValues", "top10", "aboveAverage"]
      .includes(rule.type)) continue;
    const nums: number[] = [];
    const counts = new Map<string, number>();
    for (const [ref, v] of sheetValues ?? []) {
      if (v === null || v === "" || errorRefs?.has(ref)) continue;
      const m = /^([A-Z]+)([0-9]+)$/.exec(ref);
      if (!m) continue;
      if (!inRanges(rule, sharedColIndex(m[1] as string), Number(m[2]))) {
        continue;
      }
      if (typeof v === "number") nums.push(v);
      const key = typeof v === "number" ? `n:${v}`
        : typeof v === "boolean" ? `b:${v}` : `s:${v.toLowerCase()}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const agg: Agg = { counts };
    if (nums.length > 0) {
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      agg.mean = mean;
      agg.sd = Math.sqrt(
        nums.reduce((a, b) => a + (b - mean) ** 2, 0) / nums.length);
      const count = rule.percent
        ? Math.max(1, Math.floor(nums.length * rule.rank / 100))
        : Math.min(nums.length, Math.max(0, Math.floor(rule.rank)));
      if (count > 0) {
        const order = [...nums].sort((a, b) =>
          rule.bottom ? a - b : b - a);
        agg.cutoff = order[count - 1] as number;
      }
    }
    aggs.set(rule, agg);
  }
  // 公式预求值：cellIs/expression 逐格相对平移（锚为覆盖
  // 区左上角），distinct 上限防整簿求值爆炸。
  const formulaText = new Map<string, string>();
  const needed = new Set<string>();
  for (const rule of sorted) {
    if (rule.type !== "cellIs" && rule.type !== "expression") continue;
    for (let row = r1; row <= r2; row++) {
      if (!inRanges(rule, col, row)) continue;
      const anchor = rule.ranges.find((g) =>
        col >= g.c1 && col <= g.c2 && row >= g.r1 && row <= g.r2)
        ?? rule.ranges[0] as CfColorRule["ranges"][number];
      rule.formulas.forEach((f, fi) => {
        const translated = translateSharedFormula(
          f.replace(/^=/, ""), col - anchor.c1, row - anchor.r1);
        formulaText.set(`${sorted.indexOf(rule)}|${row}|${fi}`, translated);
        needed.add(translated);
      });
    }
  }
  if (needed.size > 10_000) return null;
  const evaluated = needed.size > 0
    ? evalFormulas([...needed]) : new Map();
  if (!evaluated) return null;
  const formulaValue = (
    rule: CfColorRule, row: number, fi: number,
  ): { value: FilterCellValue; error: boolean } | null => {
    const text = formulaText.get(`${sorted.indexOf(rule)}|${row}|${fi}`);
    if (text === undefined) return null;
    return evaluated.get(text) ?? null;
  };
  const matches = (
    rule: CfColorRule, cell: FilterCellValue, row: number,
  ): boolean => {
    const ref = `${colName(col)}${row}`;
    const isError = errorRefs?.has(ref) ?? false;
    switch (rule.type) {
      case "containsBlanks": return cell === null || cell === "";
      case "notContainsBlanks": return cell !== null && cell !== "";
      case "containsErrors": return isError;
      case "notContainsErrors": return !isError;
      case "containsText": {
        if (typeof cell !== "string" || rule.text === null) return false;
        const hay = cell.toLowerCase();
        const needle = rule.text.toLowerCase();
        switch (rule.operator) {
          case "notContains": return !hay.includes(needle);
          case "beginsWith": return hay.startsWith(needle);
          case "endsWith": return hay.endsWith(needle);
          default: return hay.includes(needle);
        }
      }
      case "duplicateValues":
      case "uniqueValues": {
        if (cell === null || cell === "" || isError) return false;
        const key = typeof cell === "number" ? `n:${cell}`
          : typeof cell === "boolean" ? `b:${cell}`
            : `s:${cell.toLowerCase()}`;
        const n = aggs.get(rule)?.counts?.get(key) ?? 0;
        return rule.type === "duplicateValues" ? n > 1 : n === 1;
      }
      case "top10": {
        const cutoff = aggs.get(rule)?.cutoff;
        if (typeof cell !== "number" || cutoff === undefined) return false;
        return rule.bottom ? cell <= cutoff : cell >= cutoff;
      }
      case "aboveAverage": {
        const agg = aggs.get(rule);
        if (typeof cell !== "number" || agg?.mean === undefined) {
          return false;
        }
        const sd = (agg.sd ?? 0) * rule.stdDev;
        if (rule.aboveAverage) {
          const line = agg.mean + sd;
          return rule.equalAverage && sd === 0
            ? cell >= line : cell > line;
        }
        const line = agg.mean - sd;
        return rule.equalAverage && sd === 0
          ? cell <= line : cell < line;
      }
      case "timePeriod": {
        if (!rule.timePeriod) return false;
        if (rule.timePeriod === "last7Days") {
          if (typeof cell !== "number") return false;
          const parts = filterDateParts(cell);
          if (!parts) return false;
          const cellDay = filterDayNumber(
            parts["year"] as number, parts["month"] as number,
            parts["day"] as number);
          const today = filterDayNumber(
            now.getFullYear(), now.getMonth() + 1, now.getDate());
          return cellDay >= today - 6 && cellDay <= today;
        }
        return filterDynamicDateMatch(cell, rule.timePeriod, now);
      }
      case "expression": {
        const r = formulaValue(rule, row, 0);
        if (!r || r.error) return false;
        return r.value === true
          || (typeof r.value === "number" && r.value !== 0);
      }
      case "cellIs": {
        const first = formulaValue(rule, row, 0);
        if (!first || first.error || first.value === null) return false;
        const value = cell === null || cell === "" ? 0 : cell;
        if (isError) return false;
        const cmp = cfCompare(value, first.value);
        if (cmp === null) return false;
        switch (rule.operator) {
          case "between":
          case "notBetween": {
            const second = formulaValue(rule, row, 1);
            if (!second || second.error || second.value === null) {
              return false;
            }
            const cmp2 = cfCompare(value, second.value);
            if (cmp2 === null) return false;
            const inside = cmp >= 0 && cmp2 <= 0;
            return rule.operator === "between" ? inside : !inside;
          }
          case "equal": return cmp === 0;
          case "notEqual": return cmp !== 0;
          case "lessThan": return cmp < 0;
          case "lessThanOrEqual": return cmp <= 0;
          case "greaterThan": return cmp > 0;
          case "greaterThanOrEqual": return cmp >= 0;
          default: return false;
        }
      }
      default: return false;
    }
  };
  return (cell, row) => {
    const direct = colors.lookup(sheet, col, row);
    let cfFill: string | null | undefined;
    let cfFont: string | undefined;
    for (const rule of sorted) {
      if (!inRanges(rule, col, row)) continue;
      if (!matches(rule, cell, row)) continue;
      const ruleDxf = rule.dxfId === null
        ? undefined : colors.dxfs[rule.dxfId];
      if (cfFill === undefined && ruleDxf?.fill) cfFill = ruleDxf.fill;
      if (cfFont === undefined && ruleDxf?.font) cfFont = ruleDxf.font;
      if (rule.stopIfTrue) break;
      if (cfFill !== undefined && cfFont !== undefined) break;
    }
    const shown = criterion.cellColor
      ? cfFill ?? direct.fill : cfFont ?? direct.font;
    return shown === target;
  };
}

/**
 * 用初步求值的值按条件重算各表 hiddenRows/filteredRows
 * （第 409 批）。top10/average 列无数值、数据行过多时该段
 * 退回 hidden 口径。无可重算筛选时原样返回。
 */
function recomputeFilterVisibility(
  sheets: SheetInput[],
  definedNames: DefinedNameInput[],
  tables: TableInput[],
  specs: AutoFilterSpec[],
  unsupported: Map<string, { r1: number; r2: number }[]>,
  options: SheetEvalOptions = {},
  colors?: FilterColorSource,
  icons?: Map<string, IconSetRule[]>,
  cfRules?: Map<string, CfColorRule[]>,
): SheetInput[] {
  if (specs.length === 0) return sheets;
  // 初步求值与正式求值共用注入时钟（第 411 批）；随机源
  // 两轮各自抽取，易失格筛选值与正式值可不同（同 Excel
  // 重算口径），不假装一致。
  const prelim = evaluateWorkbook(sheets, definedNames, tables, options);
  const values = new Map<string, Map<string, FilterCellValue>>();
  const errorRefs = new Map<string, Set<string>>();
  for (const s of prelim.sheets) {
    const map = new Map<string, FilterCellValue>();
    const errs = new Set<string>();
    for (const c of s.cells) {
      map.set(c.ref, c.error ?? c.value);
      if (c.error) errs.add(c.ref);
    }
    values.set(s.name, map);
    errorRefs.set(s.name, errs);
  }
  const colName = (col: number): string => {
    let s = "";
    for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) {
      s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    }
    return s;
  };
  // 筛选公式辅助求值（第 431 批 iconFilter formula 阈值、
  // 第 433 批 CF cellIs/expression）：公式原样放进已用
  // 范围外的辅助格整簿求值，辅助格不进正式求值。批量版
  // 一次克隆放全部辅助格；放不下（列/行越界）回 null。
  const evalHelperFormulas = (
    sheetName: string, formulas: string[],
  ): Map<string, { value: FilterCellValue; error: boolean }> | null => {
    const sheet = sheets.find((s) => s.name === sheetName);
    if (!sheet) return null;
    let maxCol = 0;
    let maxRow = 0;
    for (const c of sheet.cells) {
      const m = /^([A-Z]+)([0-9]+)$/.exec(c.ref);
      if (!m) continue;
      maxCol = Math.max(maxCol, sharedColIndex(m[1] as string));
      maxRow = Math.max(maxRow, Number(m[2]));
    }
    const helpers: { ref: string; formula: string }[] = [];
    for (let i = 0; i < formulas.length; i++) {
      const perCol = 1048576 - (maxRow + 2);
      if (perCol <= 0) return null;
      const helperCol = maxCol + 2 + Math.floor(i / perCol);
      const helperRow = maxRow + 2 + (i % perCol);
      if (helperCol > 16384) return null;
      helpers.push({
        ref: `${colName(helperCol)}${helperRow}`,
        formula: formulas[i] as string,
      });
    }
    const cloned = sheets.map((s) => s.name === sheetName
      ? {
        ...s,
        cells: [...s.cells, ...helpers.map((h) => ({
          ref: h.ref, value: null, formula: h.formula,
        }))],
      }
      : s);
    const evaluated = evaluateWorkbook(
      cloned, definedNames, tables, options);
    const byRef = new Map(
      (evaluated.sheets.find((s) => s.name === sheetName)?.cells ?? [])
        .map((c) => [c.ref, c]));
    const out = new Map<
      string, { value: FilterCellValue; error: boolean }>();
    helpers.forEach((h, i) => {
      const cell = byRef.get(h.ref);
      out.set(formulas[i] as string, cell
        ? { value: cell.error ?? cell.value, error: !!cell.error }
        : { value: null, error: true });
    });
    return out;
  };
  const iconFormulaCache = new Map<string, number | null>();
  const evalIconFormula = (
    sheetName: string, anchorCol: number, anchorRow: number,
    formula: string,
  ): number | null => {
    const key = `${sheetName}|${anchorCol}|${anchorRow}|${formula}`;
    const cached = iconFormulaCache.get(key);
    if (cached !== undefined) return cached;
    const text = formula.replace(/^=/, "");
    const r = evalHelperFormulas(sheetName, [text])?.get(text);
    const result = r && !r.error && typeof r.value === "number"
      ? r.value : null;
    iconFormulaCache.set(key, result);
    return result;
  };
  // 每段先算逐行是否通过；算不了的段转入 unsupported。
  const passed = new Map<AutoFilterSpec, Set<number>>();
  const badRanges = new Map<string, { r1: number; r2: number }[]>();
  for (const [sheet, ranges] of unsupported) {
    badRanges.set(sheet, [...ranges]);
  }
  for (const spec of specs) {
    const sheetValues = values.get(spec.sheet);
    const cellAt = (col: number, row: number): FilterCellValue =>
      sheetValues?.get(`${colName(col)}${row}`) ?? null;
    let ok = spec.r2 - spec.r1 + 1 <= 200_000;
    const cutoffs = new Map<
      number, (cell: FilterCellValue, row: number) => boolean
    >();
    if (ok) {
      for (const { col, criterion } of spec.columns) {
        if (criterion.kind === "color") {
          // dxf 定位不到/无 styles.xml，或覆盖的 CF 规则
          // 显示色算不出：整段退回 hidden 口径（第 423/
          // 433 批）。
          if (!colors) { ok = false; break; }
          const cutoff = colorFilterCutoff(
            colors, cfRules?.get(spec.sheet), criterion,
            spec.sheet, col, spec.r1, spec.r2, sheetValues,
            errorRefs.get(spec.sheet), options.now ?? new Date(),
            (formulas) => evalHelperFormulas(spec.sheet, formulas),
          );
          if (!cutoff) { ok = false; break; }
          cutoffs.set(col, cutoff);
          continue;
        }
        if (criterion.kind === "icon") {
          // 无匹配 iconSet 规则等：整段退回（第 425 批）。
          const cutoff = iconFilterCutoff(
            icons?.get(spec.sheet), criterion, col,
            spec.r1, spec.r2, sheetValues,
            (anchorCol, anchorRow, formula) => evalIconFormula(
              spec.sheet, anchorCol, anchorRow, formula),
          );
          if (!cutoff) { ok = false; break; }
          cutoffs.set(col, cutoff);
          continue;
        }
        if (criterion.kind !== "top10" && criterion.kind !== "average") {
          continue;
        }
        const nums: number[] = [];
        for (let row = spec.r1; row <= spec.r2; row++) {
          const v = cellAt(col, row);
          if (typeof v === "number") nums.push(v);
        }
        if (nums.length === 0) { ok = false; break; }
        if (criterion.kind === "average") {
          const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
          cutoffs.set(col, (cell) => typeof cell === "number"
            && (criterion.above ? cell > mean : cell < mean));
        } else {
          const count = criterion.percent
            ? Math.max(1, Math.floor(nums.length * criterion.val / 100))
            : Math.min(nums.length, Math.floor(criterion.val));
          const sorted = [...nums].sort((a, b) =>
            criterion.top ? b - a : a - b);
          const cutoff = sorted[count - 1] as number;
          cutoffs.set(col, (cell) => typeof cell === "number"
            && (criterion.top ? cell >= cutoff : cell <= cutoff));
        }
      }
    }
    if (!ok) {
      const list = badRanges.get(spec.sheet) ?? [];
      list.push({ r1: spec.r1, r2: spec.r2 });
      badRanges.set(spec.sheet, list);
      continue;
    }
    const pass = new Set<number>();
    for (let row = spec.r1; row <= spec.r2; row++) {
      const rowPass = spec.columns.every(({ col, criterion }) => {
        const cell = cellAt(col, row);
        switch (criterion.kind) {
          case "values": return filterValuesMatch(cell, criterion);
          case "custom": {
            const results = criterion.tests.map((t) =>
              filterCustomMatch(cell, t.op, t.val));
            return criterion.and
              ? results.every(Boolean) : results.some(Boolean);
          }
          case "dynamicDate":
            return filterDynamicDateMatch(
              cell, criterion.type, options.now ?? new Date(),
            );
          default: return cutoffs.get(col)?.(cell, row) ?? false;
        }
      });
      if (rowPass) pass.add(row);
    }
    passed.set(spec, pass);
  }
  if (passed.size === 0) return sheets;
  return sheets.map((sheet) => {
    const sheetSpecs = specs.filter((s) => s.sheet === sheet.name
      && passed.has(s));
    if (sheetSpecs.length === 0) return sheet;
    const bad = badRanges.get(sheet.name) ?? [];
    const hiddenAttr = new Set([
      ...(sheet.hiddenRows ?? []), ...(sheet.filteredRows ?? []),
    ]);
    const hiddenRows: number[] = [];
    const filteredRows: number[] = [];
    const rows = new Set<number>(hiddenAttr);
    for (const spec of sheetSpecs) {
      for (let row = spec.r1; row <= spec.r2; row++) rows.add(row);
    }
    for (const row of [...rows].sort((a, b) => a - b)) {
      const covering = sheetSpecs.filter((s) => row >= s.r1 && row <= s.r2);
      const inBad = bad.some((r) => row >= r.r1 && row <= r.r2);
      if (covering.some((s) => !passed.get(s)?.has(row))) {
        filteredRows.push(row);
      } else if (hiddenAttr.has(row)) {
        // 通过可重算筛选却 hidden=1：手工隐藏；同时落在不
        // 支持重算的筛选区内时分不出，仍按筛选计。
        if (covering.length > 0 && !inBad) hiddenRows.push(row);
        else if (inBad) filteredRows.push(row);
        else hiddenRows.push(row);
      }
    }
    const { hiddenRows: _h, filteredRows: _f, ...rest } = sheet;
    return {
      ...rest,
      ...(hiddenRows.length > 0 ? { hiddenRows } : {}),
      ...(filteredRows.length > 0 ? { filteredRows } : {}),
    };
  });
}

/**
 * 行可见性（第 407 批，SUBTOTAL/AGGREGATE 用）：sheet xml 的
 * row hidden 属性标隐藏行；落在 autoFilter 数据区（表头行
 * 以下）内的隐藏行按筛选隐藏计、区外按手工隐藏计。表格的
 * 筛选区在 table 部件里，由调用方按表格 ref 传入数据行
 * 范围。文件里同区手工隐藏与筛选隐藏分不出（都只写
 * hidden=1），同区一律按筛选计并在 docs 明示。
 */
function xlsxRowVisibility(
  sheetXml: string, tableDataRows: { r1: number; r2: number }[],
): { hiddenRows: number[]; filteredRows: number[] } {
  const filterRanges = [...tableDataRows];
  // autoFilter 带 filterColumn 才算已应用筛选；只有筛选
  // 按钮（空 autoFilter）时隐藏行仍按手工隐藏计。
  for (const m of sheetXml.matchAll(
    /<autoFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/autoFilter>)/g,
  )) {
    if (!/<filterColumn\b/.test(m[2] ?? "")) continue;
    const ref = /\bref="([^"]+)"/.exec(m[1] as string)?.[1];
    if (!ref) continue;
    const rows = [...ref.matchAll(/\$?[A-Za-z]{1,3}\$?([0-9]+)/g)]
      .map((x) => Number(x[1]));
    if (rows.length >= 1) {
      const r1 = Math.min(...rows);
      const r2 = Math.max(...rows);
      // autoFilter ref 首行是表头，数据行在其下。
      if (r2 > r1) filterRanges.push({ r1: r1 + 1, r2 });
    }
  }
  const hiddenRows: number[] = [];
  const filteredRows: number[] = [];
  for (const m of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>)/g)) {
    const attrs = m[1] as string;
    if (!/\bhidden="(?:1|true)"/.test(attrs)) continue;
    const r = /\br="([0-9]+)"/.exec(attrs)?.[1];
    if (r === undefined) continue;
    const row = Number(r);
    if (filterRanges.some((f) => row >= f.r1 && row <= f.r2)) {
      filteredRows.push(row);
    } else {
      hiddenRows.push(row);
    }
  }
  return { hiddenRows, filteredRows };
}

function xlsxSheetsAndNames(buf: Buffer): {
  sheets: SheetInput[]; definedNames: DefinedNameInput[]; tables: TableInput[];
  /** 外部链接缓存（第 435 批），顺序即 [1]、[2]。 */
  externalBooks: ExternalBookInput[];
  filterSpecs: AutoFilterSpec[];
  unsupportedFilterRows: Map<string, { r1: number; r2: number }[]>;
  /** colorFilter 用样式颜色（第 423 批）；无 styles.xml 为 undefined。 */
  filterColors?: FilterColorSource;
  /** iconFilter 用条件格式 iconSet 规则（第 425 批），按表名。 */
  filterIcons: Map<string, IconSetRule[]>;
  /** colorFilter 用条件格式颜色规则（第 433 批），按表名。 */
  filterCfRules: Map<string, CfColorRule[]>;
} {
  const entries = readZipEntries(buf);
  if (detectFormat(entries) !== "xlsx") throw new Error("不是 XLSX 文件");
  const shared = xlsxSharedStrings(entries);
  const parts = xlsxSheetParts(entries);
  const {
    tables, filterRowsBySheet, filterSpecs, unsupportedFilterRows,
  } = xlsxTables(entries, parts);
  const sheets = parts.map((s) => {
    const xml = entryText(entries, s.part) as string;
    const vis = xlsxRowVisibility(xml, filterRowsBySheet.get(s.name) ?? []);
    // 表级 autoFilter 条件（第 409 批）：ref 首行是表头，
    // 数据行在其下；条件不支持时登记范围退回 hidden 口径。
    for (const m of xml.matchAll(
      /<autoFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/autoFilter>)/g,
    )) {
      if (!/<filterColumn\b/.test(m[2] ?? "")) continue;
      const ref = /\bref="([^"]+)"/.exec(m[1] as string)?.[1];
      const range = ref ? parseFilterRef(ref) : null;
      if (!range || range.r2 <= range.r1) continue;
      const data = { ...range, r1: range.r1 + 1 };
      const spec = parseAutoFilterSpec(s.name, data, m[2] ?? "");
      if (spec) filterSpecs.push(spec);
      else {
        const bad = unsupportedFilterRows.get(s.name) ?? [];
        bad.push({ r1: data.r1, r2: data.r2 });
        unsupportedFilterRows.set(s.name, bad);
      }
    }
    return {
      name: s.name,
      cells: parseXlsxCells(xml, shared),
      ...(vis.hiddenRows.length > 0 ? { hiddenRows: vis.hiddenRows } : {}),
      ...(vis.filteredRows.length > 0
        ? { filteredRows: vis.filteredRows } : {}),
    };
  });
  const filterIcons = new Map<string, IconSetRule[]>();
  const filterCfRules = new Map<string, CfColorRule[]>();
  for (const s of parts) {
    const xml = entryText(entries, s.part) as string;
    filterIcons.set(s.name, sheetIconSetRules(xml));
    filterCfRules.set(s.name, sheetCfColorRules(xml));
  }
  const styles = parseXlsxStyles(entries);
  let filterColors: FilterColorSource | undefined;
  if (styles) {
    const lookups = new Map<string, (col: number, row: number) => CellColors>();
    for (const s of parts) {
      lookups.set(
        s.name,
        sheetColorLookup(entryText(entries, s.part) as string, styles.cellXfs),
      );
    }
    filterColors = {
      dxfs: styles.dxfs,
      lookup: (sheet, col, row) =>
        lookups.get(sheet)?.(col, row) ?? { fill: null, font: "auto" },
    };
  }
  return {
    sheets,
    definedNames: xlsxDefinedNames(entries, parts.map((s) => s.name)),
    externalBooks: xlsxExternalBooks(entries),
    tables,
    filterSpecs,
    unsupportedFilterRows,
    ...(filterColors ? { filterColors } : {}),
    filterIcons,
    filterCfRules,
  };
}

/**
 * XLSX 公式重算（第 145 批）：读结构后整簿求值子集（四则/引用/
 * SUM/AVERAGE/COUNT/IF 等），不信文件里的缓存值；循环引用与
 * 不支持函数以错误码明示，见 sheetCalc 诚实边界。第 365 批起
 * workbook.xml 定义名一并传入求值。第 435 批起 externalLinks
 * 缓存一并传入（options.externalBooks 给定则覆盖文件解析、
 * 序号以给定序为准）。
 */
export function evaluateXlsxBuffer(
  buf: Buffer, options: SheetEvalOptions = {},
): SheetEvalResult {
  const {
    sheets, definedNames, tables, filterSpecs, unsupportedFilterRows,
    filterColors, filterIcons, filterCfRules, externalBooks,
  } = xlsxSheetsAndNames(buf);
  const opts: SheetEvalOptions = {
    ...options,
    externalBooks: options.externalBooks ?? externalBooks,
  };
  // 第 409 批：autoFilter 条件可解析时按条件重算筛选行，
  // 再正式求值（SUBTOTAL/AGGREGATE 口径随之）。options 为
  // 易失函数时钟/随机源注入（第 411 批）。
  return evaluateWorkbook(
    recomputeFilterVisibility(
      sheets, definedNames, tables, filterSpecs, unsupportedFilterRows,
      opts, filterColors, filterIcons, filterCfRules,
    ),
    definedNames,
    tables,
    opts,
  );
}

/** XLSX 透视汇总（第 145 批）：公式格先重算再分组聚合。 */
export function pivotXlsxBuffer(
  buf: Buffer, sheetName: string, spec: PivotSpec,
  options: SheetEvalOptions = {},
): PivotResult {
  const {
    sheets, definedNames, tables, filterSpecs, unsupportedFilterRows,
    filterColors, filterIcons, filterCfRules, externalBooks,
  } = xlsxSheetsAndNames(buf);
  const opts: SheetEvalOptions = {
    ...options,
    externalBooks: options.externalBooks ?? externalBooks,
  };
  return pivotWorkbook(
    recomputeFilterVisibility(
      sheets, definedNames, tables, filterSpecs, unsupportedFilterRows,
      opts, filterColors, filterIcons, filterCfRules,
    ),
    sheetName, spec, definedNames, tables, opts,
  );
}

/**
 * 段落内跨 run 文本替换（第 166 批）：按段落拼接全部文本节点找
 * 命中，跨多个 run 时新文本进首个命中 run（保留其格式）、中间
 * run 清空、末 run 只留命中后后缀。跨段落不替换。
 */
function replaceAcrossRuns(
  xml: string, pTag: string, tTag: string, find: string, replace: string,
): { xml: string; count: number } {
  let count = 0;
  const tRe = new RegExp(`<${tTag}(\\s[^>]*)?>([\\s\\S]*?)</${tTag}>`, "g");
  const fixPara = (inner: string): string => {
    const nodes: { attrs: string; text: string; start: number }[] = [];
    let joined = "";
    for (const m of inner.matchAll(tRe)) {
      const text = unesc(m[2] as string);
      nodes.push({ attrs: (m[1] as string | undefined) ?? "", text, start: joined.length });
      joined += text;
    }
    if (nodes.length === 0 || !joined.includes(find)) return inner;
    const texts = nodes.map((n) => n.text);
    let pos = 0;
    for (;;) {
      const hit = joined.indexOf(find, pos);
      if (hit < 0) break;
      count++;
      const hitEnd = hit + find.length;
      let first = -1;
      let last = -1;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i] as { start: number; text: string };
        if (first < 0 && hit < n.start + n.text.length) first = i;
        if (hitEnd > n.start) last = i;
      }
      // hit 落在空节点边界时 first 可能越过 last，钳到同一节点。
      if (first < 0) first = nodes.length - 1;
      if (last < first) last = first;
      const f = nodes[first] as { start: number; text: string };
      const l = nodes[last] as { start: number; text: string };
      const prefix = texts[first]?.slice(0, Math.max(0, hit - f.start)) ?? "";
      const suffix = texts[last]?.slice(Math.max(0, hitEnd - l.start)) ?? "";
      for (let i = first; i <= last; i++) texts[i] = "";
      texts[first] = prefix + replace + (first === last ? suffix : "");
      if (first !== last) texts[last] = suffix;
      // 重算拼接与偏移，继续找下一处（不重叠）。
      joined = texts.join("");
      let acc = 0;
      for (let i = 0; i < nodes.length; i++) {
        (nodes[i] as { start: number }).start = acc;
        acc += (texts[i] as string).length;
      }
      pos = hit + replace.length;
    }
    let idx = 0;
    return inner.replace(tRe, (_whole, attrs: string | undefined) => {
      const text = texts[idx++] as string;
      let a = attrs ?? "";
      if (/^\s|\s$/.test(text) && !a.includes("xml:space")) a += ` xml:space="preserve"`;
      return `<${tTag}${a}>${esc(text)}</${tTag}>`;
    });
  };
  const pRe = new RegExp(`(<${pTag}(?:\\s[^>]*)?>)([\\s\\S]*?)(</${pTag}>)`, "g");
  const out = xml.replace(pRe, (_w, open: string, inner: string, close: string) => open + fixPara(inner) + close);
  return { xml: out, count };
}

export interface DocxReplace {
  find: string;
  replace: string;
  /** 替换范围（第 167/169 批）：默认 body 只改正文；headers/
   *  footers/comments/footnotes/endnotes 只改对应部件（无该部件
   *  明示报错）；all 全改。 */
  scope?: "body" | "headers" | "footers" | "comments" | "footnotes" | "endnotes" | "all";
}

export interface PptxReplace {
  find: string;
  replace: string;
  /** 只改这一页（1 起）；不给则全册。 */
  slide?: number;
  /** 改演讲者备注而非幻灯片正文（第 166 批）；无备注的页跳过，全无备注明示报错。 */
  inNotes?: boolean;
  /** 替换范围（第 170 批）：默认 slides 正文；notes 同 inNotes；
   *  masters/layouts 只改母版/版式（不可限页码，无该部件明示报错）；
   *  all 正文+备注+母版+版式。与 inNotes 冲突明示报错。 */
  scope?: "slides" | "notes" | "masters" | "layouts" | "all";
}

export interface XlsxCellEdit {
  sheet: string;
  /** 单元格引用，如 B2。 */
  cell: string;
  value: string | number;
}

export interface ChartDataEdit {
  /** 图表部件路径；不给则须只有一个图表。 */
  part?: string;
  /** 系列序号（0 起）或系列名，二选一。 */
  series: number | string;
  /** name 改系列名；category/value 改第 point 个缓存点。 */
  field: "name" | "category" | "value";
  point?: number;
  value: string | number;
}

export interface OfficeEditApplied {
  kind: "docx-replace" | "xlsx-cell" | "pptx-replace" | "docx-revisions" | "chart-data" | "docx-definition";
  detail: string;
  /** DOCX 替换命中处数；XLSX 为 1。 */
  count: number;
  /** XLSX 原格是公式时为 true（改值后公式丢弃，明示）。 */
  droppedFormula?: boolean;
}

export interface OfficeEditResult {
  format: OfficeEditFormat;
  buffer: Buffer;
  applied: OfficeEditApplied[];
}

/**
 * DOCX 定点文本替换：段落内跨 run 命中（第 166 批，见
 * replaceAcrossRuns），scope 可指页眉/页脚/批注/脚注/尾注
 * （第 167/169 批，默认只改正文）；跨段落找不到明示报错。
 * 其余部件原样保留。
 */
export function editDocxBuffer(buf: Buffer, replaces: DocxReplace[]): OfficeEditResult {
  if (replaces.length === 0) throw new Error("没有要执行的替换");
  const entries = readZipEntries(buf);
  if (detectFormat(entries) !== "docx") throw new Error("不是 DOCX 文件");
  const xmlByPart = new Map<string, string>();
  const applied: OfficeEditApplied[] = [];
  const scopeLabel = { body: "正文", headers: "页眉", footers: "页脚", comments: "批注", footnotes: "脚注", endnotes: "尾注", all: "正文/页眉/页脚/批注/脚注/尾注" } as const;
  for (const r of replaces) {
    if (!r.find) throw new Error("替换的 find 不能为空");
    const scope = r.scope ?? "body";
    if (!["body", "headers", "footers", "comments", "footnotes", "endnotes", "all"].includes(scope)) {
      throw new Error(`DOCX 替换 scope 不合法：${String(scope)}`);
    }
    const targets: string[] = [];
    if (scope === "body" || scope === "all") targets.push("word/document.xml");
    if (scope === "headers" || scope === "all") targets.push(...docxAuxParts(entries, "header"));
    if (scope === "footers" || scope === "all") targets.push(...docxAuxParts(entries, "footer"));
    if (scope === "comments" || scope === "all") targets.push(...docxAuxParts(entries, "comments"));
    if (scope === "footnotes" || scope === "all") targets.push(...docxAuxParts(entries, "footnotes"));
    if (scope === "endnotes" || scope === "all") targets.push(...docxAuxParts(entries, "endnotes"));
    if (targets.length === 0) throw new Error(`DOCX 没有${scopeLabel[scope]}部件，无可替换`);
    let count = 0;
    for (const part of targets) {
      const xml = xmlByPart.get(part) ?? (entryText(entries, part) as string);
      const res = replaceAcrossRuns(xml, "w:p", "w:t", r.find, r.replace);
      count += res.count;
      xmlByPart.set(part, res.xml);
    }
    if (count === 0) {
      throw new Error(`DOCX ${scopeLabel[scope]}里找不到可替换文本「${r.find}」（段落内跨 run 已支持，跨段落不替换）`);
    }
    applied.push({
      kind: "docx-replace",
      detail: `「${r.find}」→「${r.replace}」${scope === "body" ? "" : `（${scopeLabel[scope]}）`}`,
      count,
    });
  }
  const out = entries.map((e) => {
    const xml = xmlByPart.get(e.name);
    return xml !== undefined ? { name: e.name, data: Buffer.from(xml, "utf-8") } : e;
  });
  return { format: "docx", buffer: createZip(out), applied };
}

export interface DocxRevisionResolve {
  /** accept 接受修订 / reject 拒绝修订。 */
  mode: "accept" | "reject";
  /** 只处理该作者的修订，其余原样保留（含嵌套内层逐层判定）。 */
  author?: string;
}

/**
 * DOCX 修订痕迹接受/拒绝（第 168/169/172/175/176 批）：正文+页眉/
 * 页脚/批注/脚注/尾注/样式/编号的内容级修订（插入/删除/移出/移入，
 * 移动同删除/插入口径，范围标记随处理移除）、格式修订
 * （接受删变更元素、拒绝换回旧属性快照）与单元格修订
 * （cellIns/cellDel 整格留/删、cellMerge 只删标记）。嵌套逐层递归；
 * 自闭合标记（段落标记等）不处理、计数明示。没有可处理
 * 修订（或作者过滤无命中）明示报错。
 */
export function resolveDocxRevisionsBuffer(buf: Buffer, opts: DocxRevisionResolve): OfficeEditResult {
  if (opts.mode !== "accept" && opts.mode !== "reject") {
    throw new Error(`DOCX 修订处理 mode 不合法：${String(opts.mode)}（应为 accept 或 reject）`);
  }
  const entries = readZipEntries(buf);
  if (detectFormat(entries) !== "docx") throw new Error("不是 DOCX 文件");
  const parts = [
    "word/document.xml",
    ...docxAuxParts(entries, "header"),
    ...docxAuxParts(entries, "footer"),
    ...docxAuxParts(entries, "comments"),
    ...docxAuxParts(entries, "footnotes"),
    ...docxAuxParts(entries, "endnotes"),
    ...docxAuxParts(entries, "styles"),
    ...docxAuxParts(entries, "numbering"),
  ];
  let inserts = 0;
  let deletes = 0;
  let moves = 0;
  let formats = 0;
  let cells = 0;
  let mergeRejected = 0;
  let markers = 0;
  const tally = (kind: ContentRevisionKind): void => {
    if (kind === "insert") inserts++;
    else if (kind === "delete") deletes++;
    else moves++;
  };
  const transform = (xml: string): string => {
    const { spans, markers: m } = scanRevisionSpans(xml);
    markers += m;
    if (spans.length === 0) return xml;
    let out = "";
    let pos = 0;
    for (const span of spans) {
      out += xml.slice(pos, span.start);
      const inner = xml.slice(span.innerStart, span.innerEnd);
      const author = revisionAttr(span.attrs, "author");
      if (opts.author !== undefined && author !== opts.author) {
        // 非目标作者：壳保留，内层仍逐层判定。
        out += xml.slice(span.start, span.innerStart) + transform(inner) + xml.slice(span.innerEnd, span.end);
      } else if ((opts.mode === "accept") === (span.kind === "insert" || span.kind === "move-to")) {
        tally(span.kind);
        const kept = transform(inner);
        out += span.kind === "delete" || span.kind === "move-from"
          ? kept
            .replace(/<w:(?:delText|moveFromText)(\s[^>]*)?>/g, "<w:t$1>")
            .replace(/<\/w:(?:delText|moveFromText)>/g, "</w:t>")
          : kept.replace(/<w:moveToText(\s[^>]*)?>/g, "<w:t$1>").replace(/<\/w:moveToText>/g, "</w:t>");
      } else {
        tally(span.kind);
        // 整段移除（内层随之消失，不计数冒充已处理）。
      }
      pos = span.end;
    }
    return out + xml.slice(pos);
  };
  const xmlByPart = new Map<string, string>();
  for (const part of parts) {
    // 单元格先行：整格移除时格内其余修订随之消失、不计数。
    const cell = resolveCellRevisions(entryText(entries, part) as string, opts.mode, opts.author);
    cells += cell.count;
    mergeRejected += cell.mergeRejected;
    let xml = transform(cell.xml);
    const fmt = resolveFormatRevisions(xml, opts.mode, opts.author);
    xml = fmt.xml;
    formats += fmt.count;
    // 移动范围标记随对应移动修订一并移除（作者过滤同口径）。
    xml = xml.replace(/<w:(?:moveFrom|moveTo)Range(?:Start|End)\b([^>]*?)\/>/g,
      (whole, attrs: string) => (opts.author === undefined
        || revisionAttr(attrs, "author") === opts.author ? "" : whole));
    xmlByPart.set(part, xml);
  }
  const total = inserts + deletes + moves + formats + cells;
  if (total === 0) {
    throw new Error(opts.author !== undefined
      ? `DOCX 里没有作者「${opts.author}」的修订痕迹，无可处理`
      : "DOCX 里没有修订痕迹，无可处理");
  }
  const out = entries.map((e) => {
    const xml = xmlByPart.get(e.name);
    return xml !== undefined ? { name: e.name, data: Buffer.from(xml, "utf-8") } : e;
  });
  return {
    format: "docx",
    buffer: createZip(out),
    applied: [{
      kind: "docx-revisions",
      detail: `${opts.mode === "accept" ? "接受" : "拒绝"}修订 ${total} 处（插入 ${inserts}、删除 ${deletes}`
        + `${moves > 0 ? `、移动 ${moves}` : ""}${formats > 0 ? `、格式 ${formats}` : ""}`
        + `${cells > 0 ? `、单元格 ${cells}` : ""}）`
        + (opts.author !== undefined ? `（作者 ${opts.author}）` : "")
        + (mergeRejected > 0 ? `；合并拒绝 ${mergeRejected} 处只删标记，gridSpan/vMerge 合并结构未还原` : "")
        + (markers > 0 ? `；段落标记等自闭合修订标记 ${markers} 处未处理` : ""),
      count: total,
    }],
  };
}

/**
 * PPTX 定点文本替换：段落内跨 run 命中（第 166 批），可限定页码，
 * inNotes 改演讲者备注，scope 可指母版/版式（第 170 批）；
 * 未选部件（主题/图片等）字节原样保留。
 */
export function editPptxBuffer(buf: Buffer, replaces: PptxReplace[]): OfficeEditResult {
  if (replaces.length === 0) throw new Error("没有要执行的替换");
  const entries = readZipEntries(buf);
  if (detectFormat(entries) !== "pptx") throw new Error("不是 PPTX 文件");
  const parts = pptxSlideParts(entries);
  const xmlByPart = new Map<string, string>();
  const applied: OfficeEditApplied[] = [];
  for (const r of replaces) {
    if (!r.find) throw new Error("替换的 find 不能为空");
    if (r.slide !== undefined && (!Number.isInteger(r.slide) || r.slide < 1 || r.slide > parts.length)) {
      throw new Error(`PPTX 页码不合法：${r.slide}（共 ${parts.length} 页）`);
    }
    const scope = r.scope ?? (r.inNotes ? "notes" : "slides");
    if (!["slides", "notes", "masters", "layouts", "all"].includes(scope)) {
      throw new Error(`PPTX 替换 scope 不合法：${String(scope)}`);
    }
    if (r.inNotes && r.scope !== undefined && r.scope !== "notes") {
      throw new Error("PPTX 替换 inNotes 与 scope 冲突：二者只能选一");
    }
    if ((scope === "masters" || scope === "layouts") && r.slide !== undefined) {
      throw new Error("PPTX 母版/版式替换不可限定页码");
    }
    const slideTargets = r.slide !== undefined ? [parts[r.slide - 1] as string] : parts;
    const noteTargets = slideTargets.map((p) => pptxNotesPart(entries, p)).filter((p): p is string => p !== null);
    const masterParts = pptxMasterParts(entries);
    const targets = scope === "notes" ? noteTargets
      : scope === "masters" ? masterParts.filter((m) => m.kind === "master").map((m) => m.part)
      : scope === "layouts" ? masterParts.filter((m) => m.kind === "layout").map((m) => m.part)
      : scope === "all" ? [...slideTargets, ...noteTargets, ...masterParts.map((m) => m.part)]
      : slideTargets;
    if (scope === "notes" && targets.length === 0) {
      throw new Error(`PPTX${r.slide !== undefined ? ` 第 ${r.slide} 页` : ""}没有演讲者备注，无可替换`);
    }
    if ((scope === "masters" || scope === "layouts") && targets.length === 0) {
      throw new Error(`PPTX 没有${scope === "masters" ? "母版" : "版式"}部件，无可替换`);
    }
    let count = 0;
    for (const part of targets) {
      const xml = xmlByPart.get(part) ?? (entryText(entries, part) as string);
      const res = replaceAcrossRuns(xml, "a:p", "a:t", r.find, r.replace);
      count += res.count;
      xmlByPart.set(part, res.xml);
    }
    if (count === 0) {
      throw new Error(`PPTX${r.slide !== undefined ? ` 第 ${r.slide} 页` : ""}${scope === "notes" ? "备注" : scope === "masters" ? "母版" : scope === "layouts" ? "版式" : ""}里找不到可替换文本「${r.find}」（段落内跨 run 已支持，跨段落不替换）`);
    }
    applied.push({ kind: "pptx-replace", detail: `「${r.find}」→「${r.replace}」${r.slide !== undefined ? `（第 ${r.slide} 页）` : ""}${scope !== "slides" ? `（${{ notes: "备注", masters: "母版", layouts: "版式", all: "全册" }[scope]}）` : ""}`, count });
  }
  const out = entries.map((e) => {
    const xml = xmlByPart.get(e.name);
    return xml !== undefined ? { name: e.name, data: Buffer.from(xml, "utf-8") } : e;
  });
  return { format: "pptx", buffer: createZip(out), applied };
}

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function xlsxNewCellXml(ref: string, value: string | number, styleAttr: string): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`单元格 ${ref} 的数值不合法`);
    return `<c r="${ref}"${styleAttr}><v>${value}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
}

/**
 * XLSX 单元格改值：已有格整格替换（保留 s 样式属性，公式丢弃明示），
 * 没有的格按行/列顺序插入（行不存在则新建行）。其余部件原样保留。
 */
export function editXlsxBuffer(buf: Buffer, edits: XlsxCellEdit[]): OfficeEditResult {
  if (edits.length === 0) throw new Error("没有要执行的单元格修改");
  const entries = readZipEntries(buf);
  if (detectFormat(entries) !== "xlsx") throw new Error("不是 XLSX 文件");
  const parts = xlsxSheetParts(entries);
  const xmlByPart = new Map<string, string>();
  const applied: OfficeEditApplied[] = [];
  for (const edit of edits) {
    const refM = /^([A-Z]+)([0-9]+)$/.exec(edit.cell);
    if (!refM || Number(refM[2]) < 1) throw new Error(`单元格引用不合法：${edit.cell}（应如 B2）`);
    const part = parts.find((p) => p.name === edit.sheet);
    if (!part) throw new Error(`XLSX 里没有表「${edit.sheet}」（现有：${parts.map((p) => p.name).join("、")}）`);
    let xml = xmlByPart.get(part.part) ?? (entryText(entries, part.part) as string);
    const rowNum = Number(refM[2]);
    const colNum = colIndex(refM[1] as string);
    const cellRe = new RegExp(`<c\\b([^>]*\\br="${edit.cell}"[^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
    const existing = cellRe.exec(xml);
    let droppedFormula = false;
    if (existing) {
      const attrs = existing[1] as string;
      const inner = existing[2] ?? "";
      droppedFormula = /<f[\s>]/.test(inner);
      const style = /\bs="([0-9]+)"/.exec(attrs)?.[1];
      const styleAttr = style !== undefined ? ` s="${style}"` : "";
      xml = xml.slice(0, existing.index) + xlsxNewCellXml(edit.cell, edit.value, styleAttr)
        + xml.slice(existing.index + existing[0].length);
    } else {
      const newCell = xlsxNewCellXml(edit.cell, edit.value, "");
      const rowRe = new RegExp(`<row\\b[^>]*\\br="${rowNum}"[^>]*>([\\s\\S]*?)</row>|<row\\b[^>]*\\br="${rowNum}"[^>]*/>`);
      const rowM = rowRe.exec(xml);
      if (rowM) {
        if (rowM[1] === undefined) {
          // 自闭合空行 → 展开成含新格的行。
          xml = xml.slice(0, rowM.index) + `<row r="${rowNum}">${newCell}</row>` + xml.slice(rowM.index + rowM[0].length);
        } else {
          // 行内按列序插入。
          const inner = rowM[1];
          let insertAt = inner.length;
          for (const cm of inner.matchAll(/<c\b[^>]*\br="([A-Z]+)[0-9]+"/g)) {
            if (colIndex(cm[1] as string) > colNum) { insertAt = cm.index; break; }
          }
          const newInner = inner.slice(0, insertAt) + newCell + inner.slice(insertAt);
          xml = xml.slice(0, rowM.index) + rowM[0].replace(inner, newInner) + xml.slice(rowM.index + rowM[0].length);
        }
      } else {
        // 新建行：插到第一个更大行号之前，没有则追加到 sheetData 末尾。
        let inserted = false;
        for (const rm of xml.matchAll(/<row\b[^>]*\br="([0-9]+)"/g)) {
          if (Number(rm[1]) > rowNum) {
            xml = xml.slice(0, rm.index) + `<row r="${rowNum}">${newCell}</row>` + xml.slice(rm.index);
            inserted = true;
            break;
          }
        }
        if (!inserted) {
          if (!xml.includes("</sheetData>")) throw new Error(`XLSX 表「${edit.sheet}」缺 sheetData，无法新增单元格`);
          xml = xml.replace("</sheetData>", `<row r="${rowNum}">${newCell}</row></sheetData>`);
        }
      }
    }
    xmlByPart.set(part.part, xml);
    const item: OfficeEditApplied = {
      kind: "xlsx-cell",
      detail: `${edit.sheet}!${edit.cell} = ${typeof edit.value === "string" ? `「${edit.value}」` : edit.value}`,
      count: 1,
    };
    if (droppedFormula) item.droppedFormula = true;
    applied.push(item);
  }
  const out = entries.map((e) => {
    const xml = xmlByPart.get(e.name);
    return xml !== undefined ? { name: e.name, data: Buffer.from(xml, "utf-8") } : e;
  });
  return { format: "xlsx", buffer: createZip(out), applied };
}

/**
 * 图表缓存数据定点改（第 171 批）：改 chartN.xml 里系列名/类别/数值
 * 的 c:v 缓存。诚实边界：只改缓存，不改数据源引用（c:f）与嵌入
 * 工作簿（ppt/embeddings/*.xlsx）；在 Office 里刷新数据可能被源
 * 数据覆盖，detail 明示。点位不存在/系列找不到明示报错不新增。
 */
export function editChartBuffer(buf: Buffer, edits: ChartDataEdit[]): OfficeEditResult {
  if (edits.length === 0) throw new Error("没有要执行的图表数据修改");
  const entries = readZipEntries(buf);
  const format = detectFormat(entries);
  const parts = chartPartNames(entries);
  if (parts.length === 0) throw new Error("文件里没有图表部件（charts/chartN.xml），无可修改");
  const xmlByPart = new Map<string, string>();
  const applied: OfficeEditApplied[] = [];
  for (const e of edits) {
    const part = e.part ?? (parts.length === 1 ? parts[0] as string : undefined);
    if (part === undefined) throw new Error(`文件有 ${parts.length} 个图表，须用 part 指明改哪一个`);
    if (!parts.includes(part)) throw new Error(`图表部件不存在：${part}`);
    let xml = xmlByPart.get(part) ?? (entryText(entries, part) as string);
    const sers = [...xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)];
    let sIdx: number;
    if (typeof e.series === "number") {
      if (!Number.isInteger(e.series) || e.series < 0 || e.series >= sers.length) {
        throw new Error(`图表 ${part} 系列序号不合法：${e.series}（共 ${sers.length} 个系列）`);
      }
      sIdx = e.series;
    } else {
      const views = parseChart(xml);
      sIdx = views.findIndex((v) => v.name === e.series);
      if (sIdx < 0) throw new Error(`图表 ${part} 找不到系列「${e.series}」`);
    }
    const serMatch = sers[sIdx] as RegExpMatchArray;
    let ser = serMatch[1] as string;
    if (e.field === "name") {
      if (typeof e.value !== "string" || !e.value) throw new Error("系列名须为非空字符串");
      if (!/<c:tx>[\s\S]*?<c:v>[\s\S]*?<\/c:v>/.test(ser)) {
        throw new Error(`图表 ${part} 系列 ${sIdx} 没有系列名缓存（c:tx/c:v），不新增`);
      }
      ser = ser.replace(/(<c:tx>[\s\S]*?<c:v>)[\s\S]*?(<\/c:v>)/, `$1${esc(e.value)}$2`);
    } else {
      if (e.point === undefined || !Number.isInteger(e.point) || e.point < 0) {
        throw new Error(`图表 ${e.field} 修改须给合法 point 序号`);
      }
      if (e.field === "value" && (typeof e.value !== "number" || !Number.isFinite(e.value))) {
        throw new Error("图表数值须为有限数字");
      }
      const tag = e.field === "value" ? "val" : "cat";
      const blockRe = new RegExp(`(<c:${tag}>[\\s\\S]*?</c:${tag}>)`);
      const block = blockRe.exec(ser)?.[1];
      if (block === undefined) throw new Error(`图表 ${part} 系列 ${sIdx} 没有 c:${tag} 缓存，不新增`);
      const ptRe = new RegExp(`(<c:pt\\s+idx="${e.point}"[^>]*>\\s*<c:v>)[\\s\\S]*?(</c:v>\\s*</c:pt>)`);
      if (!ptRe.test(block)) {
        throw new Error(`图表 ${part} 系列 ${sIdx} 的 c:${tag} 没有第 ${e.point} 个缓存点，不新增`);
      }
      const newBlock = block.replace(ptRe, `$1${esc(String(e.value))}$2`);
      ser = ser.replace(blockRe, newBlock);
    }
    xml = xml.slice(0, serMatch.index) + `<c:ser>${ser}</c:ser>` + xml.slice((serMatch.index as number) + serMatch[0].length);
    xmlByPart.set(part, xml);
    applied.push({
      kind: "chart-data",
      detail: `${part} 系列 ${sIdx} ${e.field}${e.field === "name" ? "" : ` 第 ${e.point} 点`} → ${String(e.value)}（只改缓存，不改数据源引用与嵌入工作簿，刷新数据可能被覆盖）`,
      count: 1,
    });
  }
  const out = entries.map((en) => {
    const xml = xmlByPart.get(en.name);
    return xml !== undefined ? { name: en.name, data: Buffer.from(xml, "utf-8") } : en;
  });
  return { format, buffer: createZip(out), applied };
}

/** 段落制表位（w:pPr/w:tabs/w:tab）：val 对齐词表、posTwips
 *  位置、leader 前导符词表（不给/null 无前导符）。 */
export interface DocxTabStop {
  val: string;
  posTwips: number;
  leader?: string | null;
}

/** 段落文本框（w:pPr/w:framePr）属性（第 187 批）：逐属性
 *  改/移除（null 移除该属性，未点名属性保留，属性全空移除
 *  元素）；整表 null 移除 framePr。 */
export interface DocxFramePr {
  dropCap?: string | null;
  lines?: number | null;
  wrap?: string | null;
  vAnchor?: string | null;
  hAnchor?: string | null;
  xTwips?: number | null;
  yTwips?: number | null;
  xAlign?: string | null;
  yAlign?: string | null;
  widthTwips?: number | null;
  heightTwips?: number | null;
  heightRule?: string | null;
  hSpaceTwips?: number | null;
  vSpaceTwips?: number | null;
  anchorLock?: boolean | null;
}

/** 段落编号引用（w:pPr/w:numPr，第 188 批）：ilvl 级别
 *  0..8、numId 编号实例（0 表示取消编号）；逐字段 null 移除
 *  该子元素，未点名字段保留；整表 null 移除 numPr。 */
export interface DocxNumPr {
  ilvl?: number | null;
  numId?: number | null;
}

/** 段落节属性（w:pPr/w:sectPr，第 188 批）：节类型/页面尺寸
 *  方向/页边距/分栏/首页不同逐字段改，null 移除该属性或
 *  元素，未点名字段与页眉页脚引用等其余子元素保留；整表
 *  null 移除 sectPr。 */
export interface DocxSectPr {
  type?: string | null;
  pageWidthTwips?: number | null;
  pageHeightTwips?: number | null;
  orient?: string | null;
  marginTopTwips?: number | null;
  marginRightTwips?: number | null;
  marginBottomTwips?: number | null;
  marginLeftTwips?: number | null;
  marginHeaderTwips?: number | null;
  marginFooterTwips?: number | null;
  marginGutterTwips?: number | null;
  colsNum?: number | null;
  colsSpaceTwips?: number | null;
  titlePg?: boolean | null;
}

/** 表格样式属性（w:style/w:tblPr，第 190 批）：表格宽度/对齐/
 *  缩进/单元格间距/布局/底纹/六边边框/单元格边距/带状行列/
 *  方向/重叠/外观开关（tblLook）/标题说明逐字段改，null 移除
 *  该字段，未点名字段保留；整表 null 移除 tblPr。widthTwips
 *  在 widthType=pct 时为 1/50 百分比。 */
export interface DocxTblPr {
  widthTwips?: number | null;
  widthType?: string | null;
  alignment?: string | null;
  indentTwips?: number | null;
  cellSpacingTwips?: number | null;
  layout?: string | null;
  shadingFill?: string | null;
  borderStyle?: string | null;
  borderSizeEighths?: number | null;
  borderColor?: string | null;
  borderSpace?: number | null;
  cellMarginTopTwips?: number | null;
  cellMarginLeftTwips?: number | null;
  cellMarginBottomTwips?: number | null;
  cellMarginRightTwips?: number | null;
  rowBandSize?: number | null;
  colBandSize?: number | null;
  bidiVisual?: boolean | null;
  overlap?: string | null;
  lookFirstRow?: boolean | null;
  lookLastRow?: boolean | null;
  lookFirstColumn?: boolean | null;
  lookLastColumn?: boolean | null;
  lookNoHBand?: boolean | null;
  lookNoVBand?: boolean | null;
  caption?: string | null;
  description?: string | null;
}

/** 单元格样式属性（w:style/w:tcPr，第 190 批）：单元格宽度/
 *  跨列/底纹/六边边框/单元格边距/垂直对齐/不换行/适配文字/
 *  隐藏标记/文字方向逐字段改，null 移除该字段，未点名字段
 *  保留；整表 null 移除 tcPr。 */
export interface DocxTcPr {
  widthTwips?: number | null;
  widthType?: string | null;
  gridSpan?: number | null;
  shadingFill?: string | null;
  borderStyle?: string | null;
  borderSizeEighths?: number | null;
  borderColor?: string | null;
  borderSpace?: number | null;
  marginTopTwips?: number | null;
  marginLeftTwips?: number | null;
  marginBottomTwips?: number | null;
  marginRightTwips?: number | null;
  verticalAlignment?: string | null;
  noWrap?: boolean | null;
  fitText?: boolean | null;
  hideMark?: boolean | null;
  textDirection?: string | null;
}

/** 表格行样式属性（w:style/w:trPr，第 191 批）：行高与规则/
 *  不跨页断行/重复标题行/隐藏行/对齐/单元格间距/行首行尾
 *  跳格逐字段改，null 移除该字段，未点名字段保留；整表
 *  null 移除 trPr。 */
export interface DocxTrPr {
  heightTwips?: number | null;
  heightRule?: string | null;
  cantSplit?: boolean | null;
  header?: boolean | null;
  hidden?: boolean | null;
  alignment?: string | null;
  cellSpacingTwips?: number | null;
  gridBefore?: number | null;
  gridAfter?: number | null;
}

/** 条件表格样式（w:style/w:tblStylePr，第 191 批）：按 type
 *  定位（首行/末行/首列/末列/带状行列/四角/整表），改其
 *  pPr 对齐、rPr 粗斜字号字色与 tblPr/trPr/tcPr 子段（同
 *  DocxTblPr/DocxTrPr/DocxTcPr 口径）；该 type 不存在则新建
 *  一段（排样式末尾），remove=true 移除该段（不存在明示
 *  报错），未点名字段保留。 */
export interface DocxTblStylePr {
  type: string;
  remove?: boolean;
  alignment?: string | null;
  bold?: boolean | null;
  italic?: boolean | null;
  fontSizeHalfPoints?: number | null;
  color?: string | null;
  tblPr?: DocxTblPr | null;
  trPr?: DocxTrPr | null;
  tcPr?: DocxTcPr | null;
}

export type DocxDefinitionEdit =
  | {
      kind: "style";
      styleId: string;
      /** 新样式名（w:name）；不给不改。 */
      name?: string;
      /** 新 basedOn 样式 id；null 移除 basedOn；不给不改。 */
      basedOn?: string | null;
      /** 粗体（w:rPr/w:b）；false 显式关，null 移除；不给不改。 */
      bold?: boolean | null;
      /** 斜体（w:rPr/w:i）；false 显式关，null 移除；不给不改。 */
      italic?: boolean | null;
      /** 字号半磅（w:rPr/w:sz，如 24=12 磅）；null 移除。 */
      fontSizeHalfPoints?: number | null;
      /** 字色 RRGGBB 或 auto（w:rPr/w:color）；null 移除。 */
      color?: string | null;
      /** 字体（w:rPr/w:rFonts 的 ascii/hAnsi/eastAsia/cs）；null 移除该属性。 */
      fontAscii?: string | null;
      fontHAnsi?: string | null;
      fontEastAsia?: string | null;
      fontCs?: string | null;
      /** 下划线样式（w:rPr/w:u，如 single/double/none）；null 移除。 */
      underline?: string | null;
      /** 删除线/双删除线（w:rPr/w:strike、w:dstrike）；false 显式关，null 移除。 */
      strike?: boolean | null;
      doubleStrike?: boolean | null;
      /** 上下标（w:rPr/w:vertAlign：superscript/subscript/baseline）；null 移除。 */
      vertAlign?: string | null;
      /** 字符间距（w:rPr/w:spacing 的 w:val，1/20 磅，可负）；null 移除。 */
      charSpacing?: number | null;
      /** 大写/小型大写/文字效果开关（w:caps/smallCaps/outline/
       *  shadow/emboss/imprint）；false 显式关，null 移除。 */
      caps?: boolean | null;
      smallCaps?: boolean | null;
      outline?: boolean | null;
      shadow?: boolean | null;
      emboss?: boolean | null;
      imprint?: boolean | null;
      /** 突出显示（w:highlight 词表，如 yellow/none）；null 移除。 */
      highlight?: string | null;
      /** 文字动画效果（w:effect 词表）；null 移除。 */
      textEffect?: string | null;
      /** 隐藏文字（w:vanish/w:webHidden）与从右到左（w:rtl）；
       *  false 显式关，null 移除。 */
      vanish?: boolean | null;
      webHidden?: boolean | null;
      rtl?: boolean | null;
      /** 语言（w:lang 的 val/eastAsia/bidi，如 zh-CN/en-US）；
       *  null 移除该属性。 */
      lang?: string | null;
      langEastAsia?: string | null;
      langBidi?: string | null;
      /** 东亚版式（w:eastAsianLayout）：合并字符/合并括号词表/
       *  竖排；null 移除该属性。 */
      eastAsianCombine?: boolean | null;
      eastAsianCombineBrackets?: string | null;
      eastAsianVert?: boolean | null;
      /** 字符缩放百分比（w:rPr/w:w，1..600）；null 移除。 */
      charScalePercent?: number | null;
      /** 字符位置偏移半磅（w:rPr/w:position，可负）；null 移除。 */
      positionHalfPoints?: number | null;
      /** 着重号（w:rPr/w:em：none/dot/comma/circle/underDot）；null 移除。 */
      emphasis?: string | null;
      /** 字距调整阈值半磅（w:rPr/w:kern：字号达到该值才启用
       *  字体字距调整，0..3276）；null 移除。 */
      kernHalfPoints?: number | null;
      /** 合字（w14:ligatures 词表，如 none/standard/all）；null 移除。
       *  写入时部件根元素缺 w14/mc 命名空间声明会自动补上。 */
      ligatures?: string | null;
      /** 数字形式（w14:numForm：default/lining/oldStyle）；null 移除。 */
      numForm?: string | null;
      /** 数字间距（w14:numSpacing：default/proportional/tabular）；null 移除。 */
      numSpacing?: string | null;
      /** 上下文替代字形（w14:contextualAlternates）；false 显式关，null 移除。 */
      contextualAlternates?: boolean | null;
      /** 风格集/字符变体（w14:stylisticSets，OpenType ss01..ss20
       *  编号数组 1..20、去重升序写入）；null 移除，空数组拒绝。 */
      stylisticSets?: number[] | null;
      /** 免拼写检查（w:noProof）与特殊隐藏（w:specVanish）；
       *  false 显式关，null 移除。 */
      noProof?: boolean | null;
      specVanish?: boolean | null;
      /** 文字适配宽度 twips（w:fitText 的 w:val，0..31680；
       *  已有 w:id 属性保留）；null 移除。 */
      fitTextTwips?: number | null;
      /** 复杂文种粗/斜/字号（w:bCs/w:iCs/w:szCs）、复杂文种
       *  标记（w:cs）与公式标记（w:oMath）；false 显式关，
       *  null 移除。 */
      boldCs?: boolean | null;
      italicCs?: boolean | null;
      fontSizeCsHalfPoints?: number | null;
      complexScript?: boolean | null;
      oMath?: boolean | null;
      /** 字符样式引用（w:rPr/w:rStyle 的 styleId）；null 移除。
       *  字符边框（w:rPr/w:bdr）：样式词表/粗细（1/8 磅
       *  0..96）/颜色/与文字距离（磅 0..31），逐字段 null
       *  移除该属性。字符底纹填充色（w:rPr/w:shd）；null
       *  移除底纹。 */
      runStyle?: string | null;
      /** 字符对齐文档网格（w:rPr/w:snapToGrid）；false 显式关，null 移除。 */
      charSnapToGrid?: boolean | null;
      charBorderStyle?: string | null;
      charBorderSizeEighths?: number | null;
      charBorderColor?: string | null;
      charBorderSpace?: number | null;
      charShadingFill?: string | null;
      /** 抑制行号（w:pPr/w:suppressLineNumbers）；false 显式
       *  关，null 移除。文本框（w:pPr/w:framePr）逐属性改，
       *  null 整段移除。编号引用（w:pPr/w:numPr）与节属性
       *  （w:pPr/w:sectPr）逐字段改，null 整段移除。 */
      suppressLineNumbers?: boolean | null;
      framePr?: DocxFramePr | null;
      numPr?: DocxNumPr | null;
      sectPr?: DocxSectPr | null;
      /** 段落样式引用（w:pPr/w:pStyle 的 styleId，排 pPr 首位）；
       *  null 移除。网页块标识（w:pPr/w:divId 整数）；null 移除。
       *  条件格式位掩码（w:pPr/w:cnfStyle，12 位 0/1）；null 移除。 */
      paragraphStyle?: string | null;
      divId?: number | null;
      cnfStyle?: string | null;
      /** 表格样式属性（w:style/w:tblPr）与单元格样式属性
       *  （w:style/w:tcPr）逐字段改，null 整段移除（第 190 批）。 */
      tblPr?: DocxTblPr | null;
      tcPr?: DocxTcPr | null;
      /** 表格行样式属性（w:style/w:trPr）逐字段改，null 整段
       *  移除；条件表格样式（w:style/w:tblStylePr）按 type 改
       *  （第 191 批）。 */
      trPr?: DocxTrPr | null;
      tblStylePr?: DocxTblStylePr;
      /** 段落自动间距/避头尾（w:pPr 的 autoSpaceDE 中西文、
       *  autoSpaceDN 中文与数字、kinsoku 避头尾、overflowPunct
       *  标点溢出、topLinePunct 行首标点压缩）；false 显式关，null 移除。 */
      autoSpaceDE?: boolean | null;
      autoSpaceDN?: boolean | null;
      kinsoku?: boolean | null;
      overflowPunct?: boolean | null;
      topLinePunct?: boolean | null;
      /** 段落对齐网格/断字控制（w:pPr 的 snapToGrid 对齐文档
       *  网格、adjustRightInd 自动调整右缩进、suppressAutoHyphens
       *  抑制自动断字、wordWrap 允许西文在词中间换行）；
       *  false 显式关，null 移除。 */
      snapToGrid?: boolean | null;
      adjustRightInd?: boolean | null;
      suppressAutoHyphens?: boolean | null;
      wordWrap?: boolean | null;
      /** 同样式段落间不加间距（w:contextualSpacing）、镜像缩进
       *  （w:mirrorIndents）、抑制文本框重叠（w:suppressOverlap）；
       *  false 显式关，null 移除。 */
      contextualSpacing?: boolean | null;
      mirrorIndents?: boolean | null;
      suppressOverlap?: boolean | null;
      /** 段落文本垂直对齐（w:pPr/w:textAlignment：
       *  auto/top/center/baseline/bottom）；null 移除。 */
      textAlignment?: string | null;
      /** 段落制表位整表（w:pPr/w:tabs，按 posTwips 升序写入）；
       *  null 或空数组移除全部制表位。整表替换，不逐个合并。 */
      tabStops?: DocxTabStop[] | null;
      /** 段落大纲级别（w:pPr/w:outlineLvl，0..9）；null 移除。 */
      outlineLevel?: number | null;
      /** 段落从右到左（w:pPr/w:bidi）；false 显式关，null 移除。 */
      bidi?: boolean | null;
      /** 段落分页控制（w:pPr 的 keepNext/keepLines/
       *  pageBreakBefore/widowControl）；false 显式关，null 移除。 */
      keepNext?: boolean | null;
      keepLines?: boolean | null;
      pageBreakBefore?: boolean | null;
      widowControl?: boolean | null;
      /** 段落底纹填充色 RRGGBB 或 auto（w:pPr/w:shd）；null 移除底纹。 */
      shadingFill?: string | null;
      /** 段落四边边框（w:pPr/w:pBdr 的 top/left/bottom/right）：
       *  样式词表/粗细（1/8 磅 0..96）/颜色/与文字距离（磅 0..31）；
       *  逐字段 null 移除该属性，未点名字段与 insideH/insideV 保留。 */
      borderStyle?: string | null;
      borderSizeEighths?: number | null;
      borderColor?: string | null;
      borderSpace?: number | null;
      /** 段落对齐（w:pPr/w:jc）；null 移除。 */
      alignment?: string | null;
      /** 段前/段后间距 twips（w:pPr/w:spacing）；null 移除该属性。 */
      spacingBeforeTwips?: number | null;
      spacingAfterTwips?: number | null;
      /** 行距（w:pPr/w:spacing 的 line；auto 时 240=单倍）与规则
       *  （lineRule：auto/exact/atLeast）；null 移除该属性。 */
      lineSpacing?: number | null;
      lineRule?: string | null;
      /** 段落缩进 twips（w:pPr/w:ind）；null 移除该属性。 */
      indentLeftTwips?: number | null;
      indentRightTwips?: number | null;
      /** 首行缩进/悬挂缩进 twips，二者互斥（给一个移除另一个）。 */
      indentFirstLineTwips?: number | null;
      indentHangingTwips?: number | null;
    }
  | {
      kind: "numbering-level";
      abstractNumId: string;
      /** 级别序号 0..8。 */
      ilvl: number;
      /** 编号格式（w:numFmt，如 decimal/bullet/lowerLetter）；不给不改。 */
      numFmt?: string;
      /** 级别文本（w:lvlText，如 "%1."）；不给不改。 */
      lvlText?: string;
      /** 起始值（w:start）；不给不改。 */
      start?: number;
      /** 编号对齐（w:lvlJc：left/center/right）；null 移除。 */
      alignment?: string | null;
      /** 编号后跟随（w:suff：tab/space/nothing）；null 移除。 */
      suffix?: string | null;
      /** 级别段落缩进 twips（w:pPr/w:ind）；null 移除该属性。 */
      indentLeftTwips?: number | null;
      indentHangingTwips?: number | null;
      /** 编号制表位 twips（w:pPr/w:tabs 的 num 制表位）；null 移除。 */
      tabPosTwips?: number | null;
      /** 级别字符属性（w:lvl/w:rPr）：粗/斜（false 显式关）、字号
       *  半磅、字色、字体（rFonts 四属性）；null 移除该字段。 */
      bold?: boolean | null;
      italic?: boolean | null;
      fontSizeHalfPoints?: number | null;
      color?: string | null;
      fontAscii?: string | null;
      fontHAnsi?: string | null;
      fontEastAsia?: string | null;
      fontCs?: string | null;
      /** 级别删除线/双删除线/上下标/字符间距，同样式口径。 */
      strike?: boolean | null;
      doubleStrike?: boolean | null;
      vertAlign?: string | null;
      charSpacing?: number | null;
      /** 级别大写/小型大写/文字效果/突出显示，同样式口径。 */
      caps?: boolean | null;
      smallCaps?: boolean | null;
      outline?: boolean | null;
      shadow?: boolean | null;
      emboss?: boolean | null;
      imprint?: boolean | null;
      highlight?: string | null;
      textEffect?: string | null;
      /** 级别隐藏/语言/东亚版式，同样式口径。 */
      vanish?: boolean | null;
      webHidden?: boolean | null;
      rtl?: boolean | null;
      lang?: string | null;
      langEastAsia?: string | null;
      langBidi?: string | null;
      eastAsianCombine?: boolean | null;
      eastAsianCombineBrackets?: string | null;
      eastAsianVert?: boolean | null;
      /** 级别字符缩放/位置偏移/着重号，同样式口径。 */
      charScalePercent?: number | null;
      positionHalfPoints?: number | null;
      emphasis?: string | null;
      /** 级别字距调整/合字/数字形式/数字间距/上下文替代，同样式口径。 */
      kernHalfPoints?: number | null;
      ligatures?: string | null;
      numForm?: string | null;
      numSpacing?: string | null;
      contextualAlternates?: boolean | null;
      /** 级别风格集/字符变体，同样式口径。 */
      stylisticSets?: number[] | null;
      /** 级别免拼写检查/特殊隐藏/文字适配宽度，同样式口径。 */
      noProof?: boolean | null;
      specVanish?: boolean | null;
      fitTextTwips?: number | null;
      /** 级别复杂文种粗/斜/字号/标记与公式标记，同样式口径。 */
      boldCs?: boolean | null;
      italicCs?: boolean | null;
      fontSizeCsHalfPoints?: number | null;
      complexScript?: boolean | null;
      oMath?: boolean | null;
      /** 级别字符样式引用/字符边框/字符底纹，同样式口径。 */
      runStyle?: string | null;
      /** 字符对齐文档网格（w:rPr/w:snapToGrid）；false 显式关，null 移除。 */
      charSnapToGrid?: boolean | null;
      charBorderStyle?: string | null;
      charBorderSizeEighths?: number | null;
      charBorderColor?: string | null;
      charBorderSpace?: number | null;
      charShadingFill?: string | null;
    }
  | {
      kind: "numbering-num";
      numId: string;
      /** 重映射到的 abstractNumId（须已存在）；不新增定义。 */
      abstractNumId: string;
    };

interface XmlElementSpan {
  attrs: string;
  inner: string;
  index: number;
  length: number;
}

function findXmlElements(xml: string, tag: string): XmlElementSpan[] {
  const out: XmlElementSpan[] = [];
  const re = new RegExp(`<w:${tag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)</w:${tag}>)`, "g");
  for (const m of xml.matchAll(re)) {
    out.push({ attrs: m[1] as string, inner: m[2] ?? "", index: m.index as number, length: m[0].length });
  }
  return out;
}

function replaceXmlElement(xml: string, tag: string, span: XmlElementSpan, inner: string): string {
  return xml.slice(0, span.index)
    + `<w:${tag}${span.attrs}>${inner}</w:${tag}>`
    + xml.slice(span.index + span.length);
}

/** 设置/移除子元素 <w:tag w:val="…"/>（第 177 批）：已有则改
 *  w:val（无 w:val 属性则补），value=null 移除；没有且 value
 *  非空则按 insertAfter 的先后插入（都找不到放最前），不猜
 *  其它子元素顺序。 */
function setWValChild(inner: string, tag: string, value: string | null, insertAfter: string[]): string {
  const re = new RegExp(`<w:${tag}\\b([^>]*?)/>`);
  const m = re.exec(inner);
  if (value === null) {
    return m ? inner.slice(0, m.index) + inner.slice(m.index + m[0].length) : inner;
  }
  const el = `<w:${tag} w:val="${esc(value)}"/>`;
  if (m) return inner.slice(0, m.index) + el + inner.slice(m.index + m[0].length);
  let pos = 0;
  for (const after of insertAfter) {
    const am = new RegExp(`<w:${after}\\b[^>]*?(?:/>|>[\\s\\S]*?</w:${after}>)`).exec(inner);
    if (am) pos = Math.max(pos, am.index + am[0].length);
  }
  return inner.slice(0, pos) + el + inner.slice(pos);
}

/** 设置/移除任意子元素（第 178 批）：已有（自闭合或成对）则整段
 *  换成 element，element=null 移除；没有且 element 非空则插在
 *  insertAfter 里最后出现的元素之后（都找不到放最前）。成对元素
 *  按同名非贪婪匹配，本批用到的 pPr/rPr/tabs 内部无同名嵌套。 */
function setWChild(inner: string, tag: string, element: string | null, insertAfter: string[]): string {
  const re = new RegExp(`<w:${tag}\\b[^>]*?(?:/>|>[\\s\\S]*?</w:${tag}>)`);
  const m = re.exec(inner);
  if (element === null) {
    return m ? inner.slice(0, m.index) + inner.slice(m.index + m[0].length) : inner;
  }
  if (m) return inner.slice(0, m.index) + element + inner.slice(m.index + m[0].length);
  let pos = 0;
  for (const after of insertAfter) {
    const am = new RegExp(`<w:${after}\\b[^>]*?(?:/>|>[\\s\\S]*?</w:${after}>)`).exec(inner);
    if (am) pos = Math.max(pos, am.index + am[0].length);
  }
  return inner.slice(0, pos) + element + inner.slice(pos);
}

function wChildInner(inner: string, tag: string): string | null {
  const m = new RegExp(`<w:${tag}\\b[^>]*?(?:/>|>([\\s\\S]*?)</w:${tag}>)`).exec(inner);
  return m ? (m[1] ?? "") : null;
}

/** 改容器子元素（w:pPr/w:rPr，第 178 批）：mutate 收到现有内部
 *  XML（没有容器传 ""），返回新内部；返回空串且原无容器则不
 *  新增空容器，返回空串且原有容器则保留空容器（不擅自删
 *  调用方没点名的其它属性——mutate 只动点名字段）。 */
function editWContainer(
  inner: string, tag: string, insertAfter: string[], mutate: (cur: string) => string,
): string {
  const cur = wChildInner(inner, tag);
  const next = mutate(cur ?? "");
  if (cur === null && next === "") return inner;
  return setWChild(inner, tag, `<w:${tag}>${next}</w:${tag}>`, insertAfter);
}

/** 改带属性子元素的单个属性（w:spacing/w:ind，第 178 批）：
 *  value=null 移除该属性；属性全空则移除整个元素；其余属性
 *  原样保留。 */
function setWAttrChild(
  inner: string, tag: string, attr: string, value: string | null, insertAfter: string[],
): string {
  const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(inner);
  const attrs = new Map<string, string>();
  if (m) {
    for (const am of (m[1] as string).matchAll(/\bw:([A-Za-z]+)="([^"]*)"/g)) {
      attrs.set(am[1] as string, am[2] as string);
    }
  }
  if (value === null) attrs.delete(attr);
  else attrs.set(attr, value);
  if (attrs.size === 0) return setWChild(inner, tag, null, insertAfter);
  const el = `<w:${tag} ${[...attrs].map(([k, v]) => `w:${k}="${esc(v)}"`).join(" ")}/>`;
  return setWChild(inner, tag, el, insertAfter);
}

const STYLE_PPR_AFTER = [
  "name", "aliases", "basedOn", "next", "link", "autoRedefine", "hidden",
  "uiPriority", "semiHidden", "unhideWhenUsed", "qFormat", "locked",
  "personal", "personalCompose", "personalReply", "rsid",
];
const LVL_PPR_AFTER = ["start", "numFmt", "lvlRestart", "pStyle", "isLgl", "suff", "lvlText", "lvlPicBulletId", "legacy", "lvlJc"];
const PPR_TABS_AFTER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd"];
const PPR_SPACING_AFTER = [...PPR_TABS_AFTER, "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid"];
const PPR_IND_AFTER = [...PPR_SPACING_AFTER, "spacing"];
const PPR_JC_AFTER = [...PPR_IND_AFTER, "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap"];

function checkTwips(field: string, v: number | null | undefined, min: number): void {
  if (v !== undefined && v !== null && (!Number.isInteger(v) || v < min || v > 31680)) {
    throw new Error(`${field} 不合法：${v}（应为 ${min}..31680 整数 twips）`);
  }
}

const UNDERLINE_VALUES = [
  "none", "single", "words", "double", "dotted", "dash", "dashLong",
  "dotDash", "dotDotDash", "wave", "dottedHeavy", "dashedHeavy",
  "dashLongHeavy", "dotDashHeavy", "dotDotDashHeavy", "wavyHeavy",
  "wavyDouble", "thick",
];

interface RPrFieldEdits {
  bold?: boolean | null;
  italic?: boolean | null;
  fontSizeHalfPoints?: number | null;
  color?: string | null;
  fontAscii?: string | null;
  fontHAnsi?: string | null;
  fontEastAsia?: string | null;
  fontCs?: string | null;
  underline?: string | null;
  strike?: boolean | null;
  doubleStrike?: boolean | null;
  vertAlign?: string | null;
  charSpacing?: number | null;
  caps?: boolean | null;
  smallCaps?: boolean | null;
  outline?: boolean | null;
  shadow?: boolean | null;
  emboss?: boolean | null;
  imprint?: boolean | null;
  highlight?: string | null;
  textEffect?: string | null;
  vanish?: boolean | null;
  webHidden?: boolean | null;
  rtl?: boolean | null;
  lang?: string | null;
  langEastAsia?: string | null;
  langBidi?: string | null;
  eastAsianCombine?: boolean | null;
  eastAsianCombineBrackets?: string | null;
  eastAsianVert?: boolean | null;
  charScalePercent?: number | null;
  positionHalfPoints?: number | null;
  emphasis?: string | null;
  kernHalfPoints?: number | null;
  ligatures?: string | null;
  numForm?: string | null;
  numSpacing?: string | null;
  contextualAlternates?: boolean | null;
  stylisticSets?: number[] | null;
  noProof?: boolean | null;
  specVanish?: boolean | null;
  fitTextTwips?: number | null;
  boldCs?: boolean | null;
  italicCs?: boolean | null;
  fontSizeCsHalfPoints?: number | null;
  complexScript?: boolean | null;
  oMath?: boolean | null;
  runStyle?: string | null;
  charSnapToGrid?: boolean | null;
  charBorderStyle?: string | null;
  charBorderSizeEighths?: number | null;
  charBorderColor?: string | null;
  charBorderSpace?: number | null;
  charShadingFill?: string | null;
}

const LIGATURES_VALUES = [
  "none", "standard", "contextual", "historical", "discretionary",
  "standardContextual", "standardHistorical", "standardDiscretionary",
  "contextualHistorical", "contextualDiscretionary", "historicalDiscretionary",
  "standardContextualHistorical", "standardContextualDiscretionary",
  "standardHistoricalDiscretionary", "contextualHistoricalDiscretionary", "all",
];
const NUM_FORM_VALUES = ["default", "lining", "oldStyle"];
const NUM_SPACING_VALUES = ["default", "proportional", "tabular"];

const HIGHLIGHT_VALUES = [
  "none", "black", "blue", "cyan", "green", "magenta", "red", "yellow",
  "white", "darkBlue", "darkCyan", "darkGray", "darkGreen",
  "darkMagenta", "darkRed", "darkYellow", "lightGray",
];
const TEXT_EFFECT_VALUES = [
  "none", "lights", "blinkBackground", "sparkleText",
  "marchingBlackAnts", "marchingRedAnts", "shimmer",
];
const VERT_ALIGN_VALUES = ["superscript", "subscript", "baseline"];
const EMPHASIS_VALUES = ["none", "dot", "comma", "circle", "underDot"];
const TEXT_ALIGNMENT_VALUES = ["auto", "top", "center", "baseline", "bottom"];
const TAB_STOP_VALUES = ["left", "center", "right", "decimal", "bar", "clear", "num"];
const TAB_LEADER_VALUES = ["none", "dot", "hyphen", "underscore", "heavy", "middleDot"];
const BORDER_STYLE_VALUES = [
  "none", "single", "double", "thick", "dashed", "dotted", "dotDash",
  "dotDotDash", "triple", "wave", "doubleWave", "dashSmallGap",
  "dashDotStroked", "threeDEmboss", "threeDEngrave", "outset", "inset",
];

function checkRPrFields(e: RPrFieldEdits): void {
  if (e.fontSizeHalfPoints !== undefined && e.fontSizeHalfPoints !== null
    && (!Number.isInteger(e.fontSizeHalfPoints) || e.fontSizeHalfPoints < 2 || e.fontSizeHalfPoints > 3276)) {
    throw new Error(`字号 fontSizeHalfPoints 不合法：${e.fontSizeHalfPoints}（应为 2..3276 半磅整数）`);
  }
  if (e.color !== undefined && e.color !== null && e.color !== "auto" && !/^[0-9A-Fa-f]{6}$/.test(e.color)) {
    throw new Error(`字色 color 不合法：${e.color}（应为 RRGGBB 或 auto）`);
  }
  for (const [field, v] of [
    ["fontAscii", e.fontAscii], ["fontHAnsi", e.fontHAnsi],
    ["fontEastAsia", e.fontEastAsia], ["fontCs", e.fontCs],
  ] as const) {
    if (v !== undefined && v !== null && (!v.trim() || v.length > 255 || /[\u0000-\u001f\u007f]/.test(v))) {
      throw new Error(`字体 ${field} 不合法（应为非空字体名，不超过 255 字）`);
    }
  }
  if (e.underline !== undefined && e.underline !== null && !UNDERLINE_VALUES.includes(e.underline)) {
    throw new Error(`下划线 underline 不合法：${e.underline}`);
  }
  if (e.vertAlign !== undefined && e.vertAlign !== null && !VERT_ALIGN_VALUES.includes(e.vertAlign)) {
    throw new Error(`上下标 vertAlign 不合法：${e.vertAlign}（应为 superscript/subscript/baseline）`);
  }
  if (e.charSpacing !== undefined && e.charSpacing !== null
    && (!Number.isInteger(e.charSpacing) || e.charSpacing < -31680 || e.charSpacing > 31680)) {
    throw new Error(`字符间距 charSpacing 不合法：${e.charSpacing}（应为 -31680..31680 整数，1/20 磅）`);
  }
  if (e.highlight !== undefined && e.highlight !== null && !HIGHLIGHT_VALUES.includes(e.highlight)) {
    throw new Error(`突出显示 highlight 不合法：${e.highlight}`);
  }
  if (e.textEffect !== undefined && e.textEffect !== null && !TEXT_EFFECT_VALUES.includes(e.textEffect)) {
    throw new Error(`文字效果 textEffect 不合法：${e.textEffect}`);
  }
  for (const [field, v] of [
    ["lang", e.lang], ["langEastAsia", e.langEastAsia], ["langBidi", e.langBidi],
  ] as const) {
    if (v !== undefined && v !== null
      && (v.length > 35 || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(v))) {
      throw new Error(`语言 ${field} 不合法：${v}（应为如 zh-CN 的语言标记）`);
    }
  }
  if (e.charScalePercent !== undefined && e.charScalePercent !== null
    && (!Number.isInteger(e.charScalePercent) || e.charScalePercent < 1 || e.charScalePercent > 600)) {
    throw new Error(`字符缩放 charScalePercent 不合法：${e.charScalePercent}（应为 1..600 整数百分比）`);
  }
  if (e.positionHalfPoints !== undefined && e.positionHalfPoints !== null
    && (!Number.isInteger(e.positionHalfPoints) || e.positionHalfPoints < -3168 || e.positionHalfPoints > 3168)) {
    throw new Error(`字符位置偏移 positionHalfPoints 不合法：${e.positionHalfPoints}（应为 -3168..3168 半磅整数）`);
  }
  if (e.emphasis !== undefined && e.emphasis !== null && !EMPHASIS_VALUES.includes(e.emphasis)) {
    throw new Error(`着重号 emphasis 不合法：${e.emphasis}（应为 none/dot/comma/circle/underDot）`);
  }
  if (e.eastAsianCombineBrackets !== undefined && e.eastAsianCombineBrackets !== null
    && !["none", "round", "square", "angle", "curly"].includes(e.eastAsianCombineBrackets)) {
    throw new Error(`东亚合并括号 eastAsianCombineBrackets 不合法：${e.eastAsianCombineBrackets}（应为 none/round/square/angle/curly）`);
  }
  if (e.kernHalfPoints !== undefined && e.kernHalfPoints !== null
    && (!Number.isInteger(e.kernHalfPoints) || e.kernHalfPoints < 0 || e.kernHalfPoints > 3276)) {
    throw new Error(`字距调整 kernHalfPoints 不合法：${e.kernHalfPoints}（应为 0..3276 半磅整数）`);
  }
  if (e.ligatures !== undefined && e.ligatures !== null && !LIGATURES_VALUES.includes(e.ligatures)) {
    throw new Error(`合字 ligatures 不合法：${e.ligatures}（应为 ${LIGATURES_VALUES.join("/")}）`);
  }
  if (e.numForm !== undefined && e.numForm !== null && !NUM_FORM_VALUES.includes(e.numForm)) {
    throw new Error(`数字形式 numForm 不合法：${e.numForm}（应为 default/lining/oldStyle）`);
  }
  if (e.numSpacing !== undefined && e.numSpacing !== null && !NUM_SPACING_VALUES.includes(e.numSpacing)) {
    throw new Error(`数字间距 numSpacing 不合法：${e.numSpacing}（应为 default/proportional/tabular）`);
  }
  if (e.stylisticSets !== undefined && e.stylisticSets !== null) {
    if (!Array.isArray(e.stylisticSets) || e.stylisticSets.length === 0
      || e.stylisticSets.length > 20
      || e.stylisticSets.some((v) => !Number.isInteger(v) || v < 1 || v > 20)
      || new Set(e.stylisticSets).size !== e.stylisticSets.length) {
      throw new Error("风格集 stylisticSets 不合法（应为 1..20 不重复整数数组，移除请给 null）");
    }
  }
  if (e.fitTextTwips !== undefined && e.fitTextTwips !== null
    && (!Number.isInteger(e.fitTextTwips) || e.fitTextTwips < 0 || e.fitTextTwips > 31680)) {
    throw new Error(`文字适配宽度 fitTextTwips 不合法：${e.fitTextTwips}（应为 0..31680 整数 twips）`);
  }
  if (e.fontSizeCsHalfPoints !== undefined && e.fontSizeCsHalfPoints !== null
    && (!Number.isInteger(e.fontSizeCsHalfPoints) || e.fontSizeCsHalfPoints < 2 || e.fontSizeCsHalfPoints > 3276)) {
    throw new Error(`复杂文种字号 fontSizeCsHalfPoints 不合法：${e.fontSizeCsHalfPoints}（应为 2..3276 半磅整数）`);
  }
  if (e.runStyle !== undefined && e.runStyle !== null
    && (!e.runStyle.trim() || e.runStyle.length > 255
      || /[\u0000-\u001f\u007f]/.test(e.runStyle))) {
    throw new Error("字符样式 runStyle 不合法（应为非空 styleId，不超过 255 字）");
  }
  if (e.charBorderStyle !== undefined && e.charBorderStyle !== null
    && !BORDER_STYLE_VALUES.includes(e.charBorderStyle)) {
    throw new Error(`字符边框样式 charBorderStyle 不合法：${e.charBorderStyle}`);
  }
  if (e.charBorderSizeEighths !== undefined && e.charBorderSizeEighths !== null
    && (!Number.isInteger(e.charBorderSizeEighths)
      || e.charBorderSizeEighths < 0 || e.charBorderSizeEighths > 96)) {
    throw new Error(`字符边框粗细 charBorderSizeEighths 不合法：${e.charBorderSizeEighths}（应为 0..96 整数，1/8 磅）`);
  }
  if (e.charBorderColor !== undefined && e.charBorderColor !== null
    && e.charBorderColor !== "auto" && !/^[0-9A-Fa-f]{6}$/.test(e.charBorderColor)) {
    throw new Error(`字符边框颜色 charBorderColor 不合法：${e.charBorderColor}（应为 RRGGBB 或 auto）`);
  }
  if (e.charBorderSpace !== undefined && e.charBorderSpace !== null
    && (!Number.isInteger(e.charBorderSpace) || e.charBorderSpace < 0 || e.charBorderSpace > 31)) {
    throw new Error(`字符边框距离 charBorderSpace 不合法：${e.charBorderSpace}（应为 0..31 整数磅）`);
  }
  if (e.charShadingFill !== undefined && e.charShadingFill !== null
    && e.charShadingFill !== "auto" && !/^[0-9A-Fa-f]{6}$/.test(e.charShadingFill)) {
    throw new Error(`字符底纹 charShadingFill 不合法：${e.charShadingFill}（应为 RRGGBB 或 auto）`);
  }
}

const SECT_TYPE_VALUES = ["nextPage", "continuous", "evenPage", "oddPage", "nextColumn"];
const SECT_ORIENT_VALUES = ["portrait", "landscape"];

/** numPr 校验（第 188 批）：空对象拒绝，ilvl/numId 范围逐项。 */
function checkNumPr(n: DocxNumPr): void {
  if (n.ilvl === undefined && n.numId === undefined) {
    throw new Error("编号引用 numPr 没有要改的字段（移除整段请给 null）");
  }
  if (n.ilvl !== undefined && n.ilvl !== null
    && (!Number.isInteger(n.ilvl) || n.ilvl < 0 || n.ilvl > 8)) {
    throw new Error(`编号引用 numPr.ilvl 不合法：${n.ilvl}（应为 0..8 整数）`);
  }
  if (n.numId !== undefined && n.numId !== null
    && (!Number.isInteger(n.numId) || n.numId < 0 || n.numId > 999999)) {
    throw new Error(`编号引用 numPr.numId 不合法：${n.numId}（应为 0..999999 整数，0 表示取消编号）`);
  }
}

/** sectPr 校验（第 188 批）：空对象拒绝，词表/范围逐项。 */
function checkSectPr(s: DocxSectPr): void {
  const fields = [s.type, s.pageWidthTwips, s.pageHeightTwips, s.orient,
    s.marginTopTwips, s.marginRightTwips, s.marginBottomTwips,
    s.marginLeftTwips, s.marginHeaderTwips, s.marginFooterTwips,
    s.marginGutterTwips, s.colsNum, s.colsSpaceTwips, s.titlePg];
  if (fields.every((v) => v === undefined)) {
    throw new Error("节属性 sectPr 没有要改的字段（移除整段请给 null）");
  }
  if (s.type !== undefined && s.type !== null && !SECT_TYPE_VALUES.includes(s.type)) {
    throw new Error(`节属性 sectPr.type 不合法：${s.type}（应为 ${SECT_TYPE_VALUES.join("/")}）`);
  }
  if (s.orient !== undefined && s.orient !== null && !SECT_ORIENT_VALUES.includes(s.orient)) {
    throw new Error(`节属性 sectPr.orient 不合法：${s.orient}（应为 portrait/landscape）`);
  }
  checkTwips("sectPr.pageWidthTwips", s.pageWidthTwips, 0);
  checkTwips("sectPr.pageHeightTwips", s.pageHeightTwips, 0);
  checkTwips("sectPr.marginTopTwips", s.marginTopTwips, -31680);
  checkTwips("sectPr.marginRightTwips", s.marginRightTwips, 0);
  checkTwips("sectPr.marginBottomTwips", s.marginBottomTwips, -31680);
  checkTwips("sectPr.marginLeftTwips", s.marginLeftTwips, 0);
  checkTwips("sectPr.marginHeaderTwips", s.marginHeaderTwips, 0);
  checkTwips("sectPr.marginFooterTwips", s.marginFooterTwips, 0);
  checkTwips("sectPr.marginGutterTwips", s.marginGutterTwips, 0);
  checkTwips("sectPr.colsSpaceTwips", s.colsSpaceTwips, 0);
  if (s.colsNum !== undefined && s.colsNum !== null
    && (!Number.isInteger(s.colsNum) || s.colsNum < 1 || s.colsNum > 45)) {
    throw new Error(`节属性 sectPr.colsNum 不合法：${s.colsNum}（应为 1..45 整数）`);
  }
}

const FRAME_DROP_CAP_VALUES = ["none", "drop", "margin"];
const FRAME_WRAP_VALUES = ["around", "auto", "none", "notBeside", "through", "tight"];
const FRAME_ANCHOR_VALUES = ["text", "margin", "page"];
const FRAME_X_ALIGN_VALUES = ["left", "center", "right", "inside", "outside"];
const FRAME_Y_ALIGN_VALUES = ["inline", "top", "center", "bottom", "inside", "outside"];
const FRAME_HEIGHT_RULE_VALUES = ["auto", "atLeast", "exact"];

/** framePr 属性校验（第 187 批）：词表/范围逐项，空对象拒绝
 *  （没有要改的属性不冒充改动）。 */
function checkFramePr(f: DocxFramePr): void {
  const fields = [f.dropCap, f.lines, f.wrap, f.vAnchor, f.hAnchor,
    f.xTwips, f.yTwips, f.xAlign, f.yAlign, f.widthTwips, f.heightTwips,
    f.heightRule, f.hSpaceTwips, f.vSpaceTwips, f.anchorLock];
  if (fields.every((v) => v === undefined)) {
    throw new Error("文本框 framePr 没有要改的属性（移除整段请给 null）");
  }
  const vocab = (field: string, v: string | null | undefined, values: string[]): void => {
    if (v !== undefined && v !== null && !values.includes(v)) {
      throw new Error(`文本框 framePr.${field} 不合法：${v}（应为 ${values.join("/")}）`);
    }
  };
  vocab("dropCap", f.dropCap, FRAME_DROP_CAP_VALUES);
  vocab("wrap", f.wrap, FRAME_WRAP_VALUES);
  vocab("vAnchor", f.vAnchor, FRAME_ANCHOR_VALUES);
  vocab("hAnchor", f.hAnchor, FRAME_ANCHOR_VALUES);
  vocab("xAlign", f.xAlign, FRAME_X_ALIGN_VALUES);
  vocab("yAlign", f.yAlign, FRAME_Y_ALIGN_VALUES);
  vocab("heightRule", f.heightRule, FRAME_HEIGHT_RULE_VALUES);
  if (f.lines !== undefined && f.lines !== null
    && (!Number.isInteger(f.lines) || f.lines < 0 || f.lines > 32767)) {
    throw new Error(`文本框 framePr.lines 不合法：${f.lines}（应为 0..32767 整数）`);
  }
  checkTwips("framePr.xTwips", f.xTwips, -31680);
  checkTwips("framePr.yTwips", f.yTwips, -31680);
  checkTwips("framePr.widthTwips", f.widthTwips, 0);
  checkTwips("framePr.heightTwips", f.heightTwips, 0);
  checkTwips("framePr.hSpaceTwips", f.hSpaceTwips, 0);
  checkTwips("framePr.vSpaceTwips", f.vSpaceTwips, 0);
}

const TBL_WIDTH_TYPE_VALUES = ["auto", "dxa", "pct", "nil"];
const TBL_ALIGNMENT_VALUES = ["left", "center", "right", "start", "end"];
const TBL_LAYOUT_VALUES = ["fixed", "autofit"];
const TBL_OVERLAP_VALUES = ["never", "overlap"];
const TC_VERTICAL_VALUES = ["top", "center", "bottom", "both"];
const TC_TEXT_DIRECTION_VALUES = ["lrTb", "tbRl", "btLr", "lrTbV", "tbRlV", "tbLrV"];

/** 边框四字段校验（第 190 批，tblPr/tcPr 共用口径）。 */
function checkBorderFields(
  prefix: string,
  style: string | null | undefined, size: number | null | undefined,
  color: string | null | undefined, space: number | null | undefined,
): void {
  if (style !== undefined && style !== null && !BORDER_STYLE_VALUES.includes(style)) {
    throw new Error(`${prefix}边框样式 borderStyle 不合法：${style}`);
  }
  if (size !== undefined && size !== null
    && (!Number.isInteger(size) || size < 0 || size > 96)) {
    throw new Error(`${prefix}边框粗细 borderSizeEighths 不合法：${size}（应为 0..96 整数，1/8 磅）`);
  }
  if (color !== undefined && color !== null && color !== "auto"
    && !/^[0-9A-Fa-f]{6}$/.test(color)) {
    throw new Error(`${prefix}边框颜色 borderColor 不合法：${color}（应为 RRGGBB 或 auto）`);
  }
  if (space !== undefined && space !== null
    && (!Number.isInteger(space) || space < 0 || space > 31)) {
    throw new Error(`${prefix}边框距离 borderSpace 不合法：${space}（应为 0..31 整数磅）`);
  }
}

function checkShadingFill(prefix: string, v: string | null | undefined): void {
  if (v !== undefined && v !== null && v !== "auto" && !/^[0-9A-Fa-f]{6}$/.test(v)) {
    throw new Error(`${prefix}底纹 shadingFill 不合法：${v}（应为 RRGGBB 或 auto）`);
  }
}

/** tblPr 校验（第 190 批）：空对象拒绝，词表/范围逐项。 */
function checkTblPr(t: DocxTblPr): void {
  const fields = [t.widthTwips, t.widthType, t.alignment, t.indentTwips,
    t.cellSpacingTwips, t.layout, t.shadingFill, t.borderStyle,
    t.borderSizeEighths, t.borderColor, t.borderSpace,
    t.cellMarginTopTwips, t.cellMarginLeftTwips, t.cellMarginBottomTwips,
    t.cellMarginRightTwips, t.rowBandSize, t.colBandSize, t.bidiVisual,
    t.overlap, t.lookFirstRow, t.lookLastRow, t.lookFirstColumn,
    t.lookLastColumn, t.lookNoHBand, t.lookNoVBand, t.caption, t.description];
  if (fields.every((v) => v === undefined)) {
    throw new Error("表格属性 tblPr 没有要改的字段（移除整段请给 null）");
  }
  checkTwips("tblPr.widthTwips", t.widthTwips, 0);
  if (t.widthType !== undefined && t.widthType !== null
    && !TBL_WIDTH_TYPE_VALUES.includes(t.widthType)) {
    throw new Error(`表格宽度类型 tblPr.widthType 不合法：${t.widthType}（应为 auto/dxa/pct/nil）`);
  }
  if (t.alignment !== undefined && t.alignment !== null
    && !TBL_ALIGNMENT_VALUES.includes(t.alignment)) {
    throw new Error(`表格对齐 tblPr.alignment 不合法：${t.alignment}（应为 left/center/right/start/end）`);
  }
  checkTwips("tblPr.indentTwips", t.indentTwips, -31680);
  checkTwips("tblPr.cellSpacingTwips", t.cellSpacingTwips, 0);
  if (t.layout !== undefined && t.layout !== null && !TBL_LAYOUT_VALUES.includes(t.layout)) {
    throw new Error(`表格布局 tblPr.layout 不合法：${t.layout}（应为 fixed/autofit）`);
  }
  checkShadingFill("表格", t.shadingFill);
  checkBorderFields("表格", t.borderStyle, t.borderSizeEighths, t.borderColor, t.borderSpace);
  checkTwips("tblPr.cellMarginTopTwips", t.cellMarginTopTwips, 0);
  checkTwips("tblPr.cellMarginLeftTwips", t.cellMarginLeftTwips, 0);
  checkTwips("tblPr.cellMarginBottomTwips", t.cellMarginBottomTwips, 0);
  checkTwips("tblPr.cellMarginRightTwips", t.cellMarginRightTwips, 0);
  for (const [field, v] of [["rowBandSize", t.rowBandSize], ["colBandSize", t.colBandSize]] as const) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 0 || v > 100)) {
      throw new Error(`表格带状 tblPr.${field} 不合法：${v}（应为 0..100 整数）`);
    }
  }
  if (t.overlap !== undefined && t.overlap !== null && !TBL_OVERLAP_VALUES.includes(t.overlap)) {
    throw new Error(`表格重叠 tblPr.overlap 不合法：${t.overlap}（应为 never/overlap）`);
  }
  if (t.caption !== undefined && t.caption !== null
    && (!t.caption.trim() || t.caption.length > 255)) {
    throw new Error("表格标题 tblPr.caption 不合法（应为非空字符串，不超过 255 字）");
  }
  if (t.description !== undefined && t.description !== null
    && (!t.description.trim() || t.description.length > 1024)) {
    throw new Error("表格说明 tblPr.description 不合法（应为非空字符串，不超过 1024 字）");
  }
}

/** tcPr 校验（第 190 批）：空对象拒绝，词表/范围逐项。 */
function checkTcPr(t: DocxTcPr): void {
  const fields = [t.widthTwips, t.widthType, t.gridSpan, t.shadingFill,
    t.borderStyle, t.borderSizeEighths, t.borderColor, t.borderSpace,
    t.marginTopTwips, t.marginLeftTwips, t.marginBottomTwips,
    t.marginRightTwips, t.verticalAlignment, t.noWrap, t.fitText,
    t.hideMark, t.textDirection];
  if (fields.every((v) => v === undefined)) {
    throw new Error("单元格属性 tcPr 没有要改的字段（移除整段请给 null）");
  }
  checkTwips("tcPr.widthTwips", t.widthTwips, 0);
  if (t.widthType !== undefined && t.widthType !== null
    && !TBL_WIDTH_TYPE_VALUES.includes(t.widthType)) {
    throw new Error(`单元格宽度类型 tcPr.widthType 不合法：${t.widthType}（应为 auto/dxa/pct/nil）`);
  }
  if (t.gridSpan !== undefined && t.gridSpan !== null
    && (!Number.isInteger(t.gridSpan) || t.gridSpan < 1 || t.gridSpan > 63)) {
    throw new Error(`单元格跨列 tcPr.gridSpan 不合法：${t.gridSpan}（应为 1..63 整数）`);
  }
  checkShadingFill("单元格", t.shadingFill);
  checkBorderFields("单元格", t.borderStyle, t.borderSizeEighths, t.borderColor, t.borderSpace);
  checkTwips("tcPr.marginTopTwips", t.marginTopTwips, 0);
  checkTwips("tcPr.marginLeftTwips", t.marginLeftTwips, 0);
  checkTwips("tcPr.marginBottomTwips", t.marginBottomTwips, 0);
  checkTwips("tcPr.marginRightTwips", t.marginRightTwips, 0);
  if (t.verticalAlignment !== undefined && t.verticalAlignment !== null
    && !TC_VERTICAL_VALUES.includes(t.verticalAlignment)) {
    throw new Error(`单元格垂直对齐 tcPr.verticalAlignment 不合法：${t.verticalAlignment}（应为 top/center/bottom/both）`);
  }
  if (t.textDirection !== undefined && t.textDirection !== null
    && !TC_TEXT_DIRECTION_VALUES.includes(t.textDirection)) {
    throw new Error(`单元格文字方向 tcPr.textDirection 不合法：${t.textDirection}（应为 ${TC_TEXT_DIRECTION_VALUES.join("/")}）`);
  }
}

const TR_HEIGHT_RULE_VALUES = ["auto", "atLeast", "exact"];
const TBL_STYLE_PR_TYPES = [
  "wholeTable", "band1Horz", "band2Horz", "band1Vert", "band2Vert",
  "firstRow", "lastRow", "firstCol", "lastCol",
  "neCell", "nwCell", "seCell", "swCell",
];

/** trPr 校验（第 191 批）：空对象拒绝，词表/范围逐项。 */
function checkTrPr(t: DocxTrPr): void {
  const fields = [t.heightTwips, t.heightRule, t.cantSplit, t.header,
    t.hidden, t.alignment, t.cellSpacingTwips, t.gridBefore, t.gridAfter];
  if (fields.every((v) => v === undefined)) {
    throw new Error("表格行属性 trPr 没有要改的字段（移除整段请给 null）");
  }
  checkTwips("trPr.heightTwips", t.heightTwips, 0);
  if (t.heightRule !== undefined && t.heightRule !== null
    && !TR_HEIGHT_RULE_VALUES.includes(t.heightRule)) {
    throw new Error(`行高规则 trPr.heightRule 不合法：${t.heightRule}（应为 auto/atLeast/exact）`);
  }
  if (t.alignment !== undefined && t.alignment !== null
    && !TBL_ALIGNMENT_VALUES.includes(t.alignment)) {
    throw new Error(`行对齐 trPr.alignment 不合法：${t.alignment}（应为 left/center/right/start/end）`);
  }
  checkTwips("trPr.cellSpacingTwips", t.cellSpacingTwips, 0);
  for (const [field, v] of [["gridBefore", t.gridBefore], ["gridAfter", t.gridAfter]] as const) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 0 || v > 63)) {
      throw new Error(`行跳格 trPr.${field} 不合法：${v}（应为 0..63 整数）`);
    }
  }
}

/** tblStylePr 校验（第 191 批）：type 词表、remove 与改字段
 *  互斥、无字段拒绝，嵌套子段同 tblPr/trPr/tcPr 口径。 */
function checkTblStylePr(c: DocxTblStylePr): void {
  if (!TBL_STYLE_PR_TYPES.includes(c.type)) {
    throw new Error(`条件表格样式 tblStylePr.type 不合法：${c.type}（应为 ${TBL_STYLE_PR_TYPES.join("/")}）`);
  }
  const fields = [c.alignment, c.bold, c.italic, c.fontSizeHalfPoints,
    c.color, c.tblPr, c.trPr, c.tcPr];
  if (c.remove) {
    if (fields.some((v) => v !== undefined)) {
      throw new Error("条件表格样式 tblStylePr remove=true 时不能同时给改字段");
    }
    return;
  }
  if (fields.every((v) => v === undefined)) {
    throw new Error("条件表格样式 tblStylePr 没有要改的字段（移除整段请给 remove=true）");
  }
  if (c.alignment !== undefined && c.alignment !== null
    && !["left", "center", "right", "both", "distribute", "start", "end"].includes(c.alignment)) {
    throw new Error(`条件样式对齐 tblStylePr.alignment 不合法：${c.alignment}`);
  }
  if (c.fontSizeHalfPoints !== undefined && c.fontSizeHalfPoints !== null
    && (!Number.isInteger(c.fontSizeHalfPoints)
      || c.fontSizeHalfPoints < 2 || c.fontSizeHalfPoints > 3276)) {
    throw new Error(`条件样式字号 tblStylePr.fontSizeHalfPoints 不合法：${c.fontSizeHalfPoints}（应为 2..3276 半磅）`);
  }
  if (c.color !== undefined && c.color !== null && c.color !== "auto"
    && !/^[0-9A-Fa-f]{6}$/.test(c.color)) {
    throw new Error(`条件样式字色 tblStylePr.color 不合法：${c.color}（应为 RRGGBB 或 auto）`);
  }
  if (c.tblPr !== undefined && c.tblPr !== null) checkTblPr(c.tblPr);
  if (c.trPr !== undefined && c.trPr !== null) checkTrPr(c.trPr);
  if (c.tcPr !== undefined && c.tcPr !== null) checkTcPr(c.tcPr);
}

/** 六边边框逐字段改（第 190 批，tblBorders/tcBorders 共用）：
 *  点名字段改 top/left/bottom/right/insideH/insideV，未点名
 *  字段与 start/end/tl2br 等其余边原样保留在六边之后；
 *  边框全空不留空容器。 */
function applyBorderSides(
  inner: string, tag: string, after: string[],
  style: string | null | undefined, size: number | null | undefined,
  color: string | null | undefined, space: number | null | undefined,
): string {
  const sides = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;
  const out = editWContainer(inner, tag, after, (borders) => {
    const rebuilt: string[] = [];
    for (const side of sides) {
      const attrs = new Map<string, string>();
      const m = new RegExp(`<w:${side}\\b([^>]*?)/>`).exec(borders);
      if (m) {
        for (const am of (m[1] as string).matchAll(/\bw:([A-Za-z]+)="([^"]*)"/g)) {
          attrs.set(am[1] as string, am[2] as string);
        }
      }
      const set = (attr: string, v: string | number | null | undefined): void => {
        if (v === undefined) return;
        if (v === null) attrs.delete(attr);
        else attrs.set(attr, String(v));
      };
      set("val", style);
      set("sz", size);
      set("space", space);
      set("color", color);
      if (attrs.size > 0) {
        rebuilt.push(`<w:${side} ${[...attrs].map(([k, v]) => `w:${k}="${esc(v)}"`).join(" ")}/>`);
      }
    }
    const rest = sides.reduce(
      (acc, side) => acc.replace(new RegExp(`<w:${side}\\b[^>]*?/>`), ""), borders);
    return rebuilt.join("") + rest;
  });
  return (wChildInner(out, tag) ?? "") === "" ? setWChild(out, tag, null, after) : out;
}

/** 底纹填充色改（第 190 批，tblPr/tcPr 共用）：null 移除整段，
 *  非空写 val=clear/color=auto/fill 三属性。 */
function applyShading(inner: string, fill: string | null, after: string[]): string {
  if (fill === null) return setWChild(inner, "shd", null, after);
  let cur = setWAttrChild(inner, "shd", "val", "clear", after);
  cur = setWAttrChild(cur, "shd", "color", "auto", after);
  return setWAttrChild(cur, "shd", "fill", fill, after);
}

/** 单元格边距四边改（第 190 批，tblCellMar/tcMar 共用）：
 *  每边 <w:top w:w="…" w:type="dxa"/>，null 移除该边，
 *  四边全空不留空容器，其余边（start/end）保留。 */
function applyCellMargins(
  inner: string, tag: string, after: string[],
  margins: [string, number | null | undefined][],
): string {
  const sideOrder = ["top", "start", "left", "bottom", "end", "right"];
  let cur = inner;
  for (const [side, v] of margins) {
    if (v === undefined) continue;
    const sideAfter = sideOrder.slice(0, sideOrder.indexOf(side));
    cur = editWContainer(cur, tag, after, (mar) => {
      if (v === null) return setWChild(mar, side, null, sideAfter);
      let c = setWAttrChild(mar, side, "w", String(v), sideAfter);
      c = setWAttrChild(c, side, "type", "dxa", sideAfter);
      return c;
    });
  }
  return (wChildInner(cur, tag) ?? "") === "" ? setWChild(cur, tag, null, after) : cur;
}

/** 宽度元素改（第 190 批，tblW/tcW 共用）：w/type 逐属性改，
 *  属性全空移除元素。 */
function applyWidth(
  inner: string, tag: string, after: string[],
  widthTwips: number | null | undefined, widthType: string | null | undefined,
): string {
  let cur = inner;
  if (widthTwips !== undefined) {
    cur = setWAttrChild(cur, tag, "w", widthTwips === null ? null : String(widthTwips), after);
  }
  if (widthType !== undefined) {
    cur = setWAttrChild(cur, tag, "type", widthType, after);
  }
  return cur;
}

const TBLPR_ORDER = ["tblStyle", "tblpPr", "tblOverlap", "bidiVisual",
  "tblStyleRowBandSize", "tblStyleColBandSize", "tblW", "jc",
  "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout",
  "tblCellMar", "tblLook", "tblCaption", "tblDescription"];
const TCPR_ORDER = ["cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge",
  "tcBorders", "shd", "noWrap", "tcMar", "textDirection", "tcFitText",
  "vAlign", "hideMark", "headers"];
const tblAfter = (tag: string): string[] => TBLPR_ORDER.slice(0, TBLPR_ORDER.indexOf(tag));
const tcAfter = (tag: string): string[] => TCPR_ORDER.slice(0, TCPR_ORDER.indexOf(tag));

/** tblLook 外观开关改（第 190 批）：六开关逐属性改/移除，
 *  w:val 位掩码同步（firstRow 20/lastRow 40/firstColumn 80/
 *  lastColumn 100/noHBand 200/noVBand 400，十六进制）；开关
 *  全移除且无其它属性时移除元素。 */
function applyTblLook(inner: string, t: DocxTblPr): string {
  const pairs: [string, number, boolean | null | undefined][] = [
    ["firstRow", 0x0020, t.lookFirstRow],
    ["lastRow", 0x0040, t.lookLastRow],
    ["firstColumn", 0x0080, t.lookFirstColumn],
    ["lastColumn", 0x0100, t.lookLastColumn],
    ["noHBand", 0x0200, t.lookNoHBand],
    ["noVBand", 0x0400, t.lookNoVBand],
  ];
  const m = /<w:tblLook\b([^>]*?)\/>/.exec(inner);
  const attrs = new Map<string, string>();
  if (m) {
    for (const am of (m[1] as string).matchAll(/\bw:([A-Za-z]+)="([^"]*)"/g)) {
      attrs.set(am[1] as string, am[2] as string);
    }
  }
  let bits = Number.parseInt(attrs.get("val") ?? "0", 16);
  if (!Number.isFinite(bits)) bits = 0;
  for (const [attr, bit, v] of pairs) {
    if (v === undefined) continue;
    if (v === null) {
      attrs.delete(attr);
      bits &= ~bit;
    } else {
      attrs.set(attr, v ? "1" : "0");
      bits = v ? bits | bit : bits & ~bit;
    }
  }
  const after = tblAfter("tblLook");
  // 开关属性全空且 val 无剩余位（未点名位保留）才移除元素。
  if (attrs.size === 0 || (attrs.size === 1 && attrs.has("val") && bits === 0)) {
    return setWChild(inner, "tblLook", null, after);
  }
  attrs.set("val", bits.toString(16).toUpperCase().padStart(4, "0"));
  const el = `<w:tblLook ${[...attrs].map(([k, v]) => `w:${k}="${esc(v)}"`).join(" ")}/>`;
  return setWChild(inner, "tblLook", el, after);
}

const TRPR_ORDER = ["cnfStyle", "divId", "gridBefore", "gridAfter",
  "wBefore", "wAfter", "cantSplit", "trHeight", "tblHeader",
  "tblCellSpacing", "jc", "hidden"];
const trAfter = (tag: string): string[] => TRPR_ORDER.slice(0, TRPR_ORDER.indexOf(tag));

/** tblPr 内部逐字段改（第 191 批抽共用：样式级与条件样式
 *  tblStylePr 内同口径）；未点名字段保留。 */
function applyTblPrInner(tblPr: string, t: DocxTblPr): string {
  let cur = tblPr;
  if (t.overlap !== undefined) {
    cur = setWValChild(cur, "tblOverlap", t.overlap, tblAfter("tblOverlap"));
  }
  if (t.bidiVisual !== undefined) {
    cur = setWChild(cur, "bidiVisual",
      t.bidiVisual === null ? null
        : t.bidiVisual ? "<w:bidiVisual/>" : `<w:bidiVisual w:val="0"/>`,
      tblAfter("bidiVisual"));
  }
  if (t.rowBandSize !== undefined) {
    cur = setWValChild(cur, "tblStyleRowBandSize",
      t.rowBandSize === null ? null : String(t.rowBandSize),
      tblAfter("tblStyleRowBandSize"));
  }
  if (t.colBandSize !== undefined) {
    cur = setWValChild(cur, "tblStyleColBandSize",
      t.colBandSize === null ? null : String(t.colBandSize),
      tblAfter("tblStyleColBandSize"));
  }
  cur = applyWidth(cur, "tblW", tblAfter("tblW"), t.widthTwips, t.widthType);
  if (t.alignment !== undefined) {
    cur = setWValChild(cur, "jc", t.alignment, tblAfter("jc"));
  }
  if (t.cellSpacingTwips !== undefined) {
    cur = t.cellSpacingTwips === null
      ? setWChild(cur, "tblCellSpacing", null, tblAfter("tblCellSpacing"))
      : setWAttrChild(
        setWAttrChild(cur, "tblCellSpacing", "w",
          String(t.cellSpacingTwips), tblAfter("tblCellSpacing")),
        "tblCellSpacing", "type", "dxa", tblAfter("tblCellSpacing"));
  }
  if (t.indentTwips !== undefined) {
    cur = t.indentTwips === null
      ? setWChild(cur, "tblInd", null, tblAfter("tblInd"))
      : setWAttrChild(
        setWAttrChild(cur, "tblInd", "w",
          String(t.indentTwips), tblAfter("tblInd")),
        "tblInd", "type", "dxa", tblAfter("tblInd"));
  }
  if (t.borderStyle !== undefined || t.borderSizeEighths !== undefined
    || t.borderColor !== undefined || t.borderSpace !== undefined) {
    cur = applyBorderSides(cur, "tblBorders", tblAfter("tblBorders"),
      t.borderStyle, t.borderSizeEighths, t.borderColor, t.borderSpace);
  }
  if (t.shadingFill !== undefined) {
    cur = applyShading(cur, t.shadingFill, tblAfter("shd"));
  }
  if (t.layout !== undefined) {
    cur = setWAttrChild(cur, "tblLayout", "type", t.layout, tblAfter("tblLayout"));
  }
  cur = applyCellMargins(cur, "tblCellMar", tblAfter("tblCellMar"), [
    ["top", t.cellMarginTopTwips], ["left", t.cellMarginLeftTwips],
    ["bottom", t.cellMarginBottomTwips], ["right", t.cellMarginRightTwips],
  ]);
  if ([t.lookFirstRow, t.lookLastRow, t.lookFirstColumn,
    t.lookLastColumn, t.lookNoHBand, t.lookNoVBand]
    .some((v) => v !== undefined)) {
    cur = applyTblLook(cur, t);
  }
  if (t.caption !== undefined) {
    cur = setWValChild(cur, "tblCaption", t.caption, tblAfter("tblCaption"));
  }
  if (t.description !== undefined) {
    cur = setWValChild(cur, "tblDescription", t.description, tblAfter("tblDescription"));
  }
  return cur;
}

/** tcPr 内部逐字段改（第 191 批抽共用，口径同 applyTblPrInner）。 */
function applyTcPrInner(tcPr: string, t: DocxTcPr): string {
  let cur = tcPr;
  cur = applyWidth(cur, "tcW", tcAfter("tcW"), t.widthTwips, t.widthType);
  if (t.gridSpan !== undefined) {
    cur = setWValChild(cur, "gridSpan",
      t.gridSpan === null ? null : String(t.gridSpan), tcAfter("gridSpan"));
  }
  if (t.borderStyle !== undefined || t.borderSizeEighths !== undefined
    || t.borderColor !== undefined || t.borderSpace !== undefined) {
    cur = applyBorderSides(cur, "tcBorders", tcAfter("tcBorders"),
      t.borderStyle, t.borderSizeEighths, t.borderColor, t.borderSpace);
  }
  if (t.shadingFill !== undefined) {
    cur = applyShading(cur, t.shadingFill, tcAfter("shd"));
  }
  const onOff = (tag: string, v: boolean | null | undefined): void => {
    if (v === undefined) return;
    cur = setWChild(cur, tag,
      v === null ? null : v ? `<w:${tag}/>` : `<w:${tag} w:val="0"/>`,
      tcAfter(tag));
  };
  onOff("noWrap", t.noWrap);
  cur = applyCellMargins(cur, "tcMar", tcAfter("tcMar"), [
    ["top", t.marginTopTwips], ["left", t.marginLeftTwips],
    ["bottom", t.marginBottomTwips], ["right", t.marginRightTwips],
  ]);
  if (t.textDirection !== undefined) {
    cur = setWValChild(cur, "textDirection", t.textDirection, tcAfter("textDirection"));
  }
  onOff("tcFitText", t.fitText);
  if (t.verticalAlignment !== undefined) {
    cur = setWValChild(cur, "vAlign", t.verticalAlignment, tcAfter("vAlign"));
  }
  onOff("hideMark", t.hideMark);
  return cur;
}

/** trPr 内部逐字段改（第 191 批）；未点名字段（cnfStyle/
 *  divId/wBefore/wAfter/ins/del 等）保留。 */
function applyTrPrInner(trPr: string, t: DocxTrPr): string {
  let cur = trPr;
  if (t.gridBefore !== undefined) {
    cur = setWValChild(cur, "gridBefore",
      t.gridBefore === null ? null : String(t.gridBefore), trAfter("gridBefore"));
  }
  if (t.gridAfter !== undefined) {
    cur = setWValChild(cur, "gridAfter",
      t.gridAfter === null ? null : String(t.gridAfter), trAfter("gridAfter"));
  }
  const onOff = (tag: string, v: boolean | null | undefined): void => {
    if (v === undefined) return;
    cur = setWChild(cur, tag,
      v === null ? null : v ? `<w:${tag}/>` : `<w:${tag} w:val="0"/>`,
      trAfter(tag));
  };
  onOff("cantSplit", t.cantSplit);
  if (t.heightTwips !== undefined) {
    cur = setWAttrChild(cur, "trHeight", "val",
      t.heightTwips === null ? null : String(t.heightTwips), trAfter("trHeight"));
  }
  if (t.heightRule !== undefined) {
    cur = setWAttrChild(cur, "trHeight", "hRule", t.heightRule, trAfter("trHeight"));
  }
  onOff("tblHeader", t.header);
  if (t.cellSpacingTwips !== undefined) {
    cur = t.cellSpacingTwips === null
      ? setWChild(cur, "tblCellSpacing", null, trAfter("tblCellSpacing"))
      : setWAttrChild(
        setWAttrChild(cur, "tblCellSpacing", "w",
          String(t.cellSpacingTwips), trAfter("tblCellSpacing")),
        "tblCellSpacing", "type", "dxa", trAfter("tblCellSpacing"));
  }
  if (t.alignment !== undefined) {
    cur = setWValChild(cur, "jc", t.alignment, trAfter("jc"));
  }
  onOff("hidden", t.hidden);
  return cur;
}

/** 表格子段（tblPr/trPr/tcPr）整段改（第 191 批）：null 移除
 *  整段，改后内部为空不留空壳。 */
function applyTableSection<T>(
  inner: string, tag: string, after: string[],
  edit: T | null, apply: (cur: string, e: T) => string,
): string {
  if (edit === null) return setWChild(inner, tag, null, after);
  const out = editWContainer(inner, tag, after, (cur) => apply(cur, edit));
  return (wChildInner(out, tag) ?? "") === "" ? setWChild(out, tag, null, after) : out;
}

/** 条件表格样式段改（第 191 批）：tail 为样式内 tblStylePr
 *  段集合（schema 序在样式末尾）；按 type 定位，重复定义
 *  拒绝猜改，remove 不存在明示报错，不存在则新建一段追加，
 *  改后段内为空整段移除不留空壳，其余 type 段原样保留。 */
function applyTblStylePr(tail: string, c: DocxTblStylePr): string {
  const segRe = /<w:tblStylePr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:tblStylePr>)/g;
  const segs = [...tail.matchAll(segRe)]
    .map((m) => ({ m, type: wAttr(m[1] as string, "type"), inner: m[2] ?? "" }));
  const hits = segs.filter((s) => s.type === c.type);
  if (hits.length > 1) {
    throw new Error(`条件表格样式 ${c.type} 有 ${hits.length} 段定义，拒绝猜改哪一段`);
  }
  const hit = hits[0];
  if (c.remove) {
    if (!hit) throw new Error(`条件表格样式 ${c.type} 不存在，无可移除`);
    return tail.slice(0, hit.m.index) + tail.slice(hit.m.index + hit.m[0].length);
  }
  let inner = hit?.inner ?? "";
  if (c.alignment !== undefined) {
    inner = editWContainer(inner, "pPr", [], (pPr) =>
      setWValChild(pPr, "jc", c.alignment as string | null, PPR_JC_AFTER));
    if ((wChildInner(inner, "pPr") ?? "") === "") {
      inner = setWChild(inner, "pPr", null, []);
    }
  }
  if (c.bold !== undefined || c.italic !== undefined
    || c.fontSizeHalfPoints !== undefined || c.color !== undefined) {
    inner = editWContainer(inner, "rPr", ["pPr"], (rPr) => {
      let cur = rPr;
      const onOff = (tag: string, v: boolean | null | undefined, after: string[]): void => {
        if (v === undefined) return;
        cur = setWChild(cur, tag,
          v === null ? null : v ? `<w:${tag}/>` : `<w:${tag} w:val="0"/>`, after);
      };
      onOff("b", c.bold, ["rStyle", "rFonts"]);
      onOff("i", c.italic, ["rStyle", "rFonts", "b", "bCs"]);
      if (c.color !== undefined) {
        cur = setWChild(cur, "color",
          c.color === null ? null : `<w:color w:val="${esc(c.color)}"/>`,
          ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
            "strike", "dstrike", "outline", "shadow", "emboss", "imprint",
            "noProof", "snapToGrid", "vanish", "webHidden"]);
      }
      if (c.fontSizeHalfPoints !== undefined) {
        cur = setWChild(cur, "sz",
          c.fontSizeHalfPoints === null ? null : `<w:sz w:val="${c.fontSizeHalfPoints}"/>`,
          ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
            "strike", "dstrike", "outline", "shadow", "emboss", "imprint",
            "noProof", "snapToGrid", "vanish", "webHidden", "color",
            "spacing", "w", "kern", "position"]);
      }
      return cur;
    });
    if ((wChildInner(inner, "rPr") ?? "") === "") {
      inner = setWChild(inner, "rPr", null, ["pPr"]);
    }
  }
  if (c.tblPr !== undefined) {
    inner = applyTableSection(inner, "tblPr", ["pPr", "rPr"], c.tblPr, applyTblPrInner);
  }
  if (c.trPr !== undefined) {
    inner = applyTableSection(inner, "trPr", ["pPr", "rPr", "tblPr"], c.trPr, applyTrPrInner);
  }
  if (c.tcPr !== undefined) {
    inner = applyTableSection(inner, "tcPr", ["pPr", "rPr", "tblPr", "trPr"], c.tcPr, applyTcPrInner);
  }
  const seg = inner === "" ? "" : `<w:tblStylePr w:type="${esc(c.type)}">${inner}</w:tblStylePr>`;
  if (!hit) return tail + seg;
  return tail.slice(0, hit.m.index) + seg + tail.slice(hit.m.index + hit.m[0].length);
}

function hasRPrFields(e: RPrFieldEdits): boolean {
  return [e.bold, e.italic, e.fontSizeHalfPoints, e.color,
    e.fontAscii, e.fontHAnsi, e.fontEastAsia, e.fontCs, e.underline,
    e.strike, e.doubleStrike, e.vertAlign, e.charSpacing,
    e.caps, e.smallCaps, e.outline, e.shadow, e.emboss, e.imprint,
    e.highlight, e.textEffect, e.vanish, e.webHidden, e.rtl,
    e.lang, e.langEastAsia, e.langBidi,
    e.eastAsianCombine, e.eastAsianCombineBrackets, e.eastAsianVert,
    e.charScalePercent, e.positionHalfPoints, e.emphasis,
    e.kernHalfPoints, e.ligatures, e.numForm, e.numSpacing, e.contextualAlternates,
    e.stylisticSets, e.noProof, e.specVanish, e.fitTextTwips,
    e.boldCs, e.italicCs, e.fontSizeCsHalfPoints, e.complexScript, e.oMath,
    e.runStyle, e.charSnapToGrid, e.charBorderStyle, e.charBorderSizeEighths,
    e.charBorderColor, e.charBorderSpace, e.charShadingFill]
    .some((v) => v !== undefined);
}

/** 设置/移除 w14 扩展子元素 <w14:tag w14:val="…"/>（第 184 批：
 *  合字/数字形式等 OpenType 属性在 w14 命名空间）；没有且 value
 *  非空则插在已知 w: 子元素与 afterW14 里最后出现者之后
 *  （w14 扩展在真实 Word 里排在 rPr 末尾）。 */
function setW14Child(inner: string, tag: string, value: string | null, afterW14: string[]): string {
  const re = new RegExp(`<w14:${tag}\\b[^>]*?/>`);
  const m = re.exec(inner);
  if (value === null) {
    return m ? inner.slice(0, m.index) + inner.slice(m.index + m[0].length) : inner;
  }
  const el = `<w14:${tag} w14:val="${esc(value)}"/>`;
  if (m) return inner.slice(0, m.index) + el + inner.slice(m.index + m[0].length);
  let pos = 0;
  const afterW = [
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
    "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof",
    "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern",
    "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd",
    "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout",
    "specVanish", "oMath",
  ];
  for (const after of afterW) {
    const am = new RegExp(`<w:${after}\\b[^>]*?(?:/>|>[\\s\\S]*?</w:${after}>)`).exec(inner);
    if (am) pos = Math.max(pos, am.index + am[0].length);
  }
  for (const after of afterW14) {
    const am = new RegExp(`<w14:${after}\\b[^>]*?/>`).exec(inner);
    if (am) pos = Math.max(pos, am.index + am[0].length);
  }
  return inner.slice(0, pos) + el + inner.slice(pos);
}

function w14ValOf(xml: string, tag: string): string | null {
  const m = new RegExp(`<w14:${tag}\\b([^>]*?)/>`).exec(xml);
  if (!m) return null;
  const v = /\bw14:val="([^"]*)"/.exec(m[1] as string)?.[1];
  return v === undefined ? null : unesc(v);
}

/** 写入 w14 元素前确保部件根元素声明 w14 命名空间并把 w14 列进
 *  mc:Ignorable（第 184 批）；已有声明原样保留、Ignorable 已含
 *  w14 不重复加，缺 mc 声明一并补。根标签认不出则原样返回
 *  （不猜结构，调用方写入的 w14 元素仍在）。 */
function ensureW14Namespace(xml: string): string {
  const m = /^(\s*<\?xml[^>]*\?>\s*)?<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\b([^>]*?)(\/?)>/.exec(xml);
  if (!m) return xml;
  const decl = m[1] ?? "";
  const root = m[2] as string;
  let attrs = m[3] as string;
  const selfClose = m[4] as string;
  if (!/\bxmlns:w14=/.test(attrs)) {
    attrs += ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"`;
  }
  if (!/\bxmlns:mc=/.test(attrs)) {
    attrs += ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"`;
  } else {
    const ig = /\bmc:Ignorable="([^"]*)"/.exec(attrs);
    if (!ig) {
      attrs += ` mc:Ignorable="w14"`;
    } else if (!(ig[1] as string).split(/\s+/).includes("w14")) {
      attrs = attrs.replace(/\bmc:Ignorable="[^"]*"/,
        `mc:Ignorable="${(ig[1] as string).trim() ? `${(ig[1] as string).trim()} ` : ""}w14"`);
    }
  }
  return `${decl}<${root}${attrs}${selfClose}>${xml.slice(m[0].length)}`;
}

/** 本次编辑是否写入 w14 元素（非 null 才需要命名空间声明）。 */
function writesW14(e: RPrFieldEdits): boolean {
  return [e.ligatures, e.numForm, e.numSpacing, e.contextualAlternates, e.stylisticSets]
    .some((v) => v !== undefined && v !== null);
}

/** 把 rPr 点名字段写进 rPr 内部 XML（第 179 批抽共用：样式与
 *  编号级别同口径）；未点名属性原样保留，null 移除该字段。 */
function applyRPrFields(rPr: string, e: RPrFieldEdits): string {
  let cur = rPr;
  if (e.runStyle !== undefined) {
    cur = setWChild(cur, "rStyle",
      e.runStyle === null ? null : `<w:rStyle w:val="${esc(e.runStyle)}"/>`, []);
  }
  const font = (attr: string, v: string | null | undefined): void => {
    if (v !== undefined) cur = setWAttrChild(cur, "rFonts", attr, v, ["rStyle"]);
  };
  font("ascii", e.fontAscii);
  font("hAnsi", e.fontHAnsi);
  font("eastAsia", e.fontEastAsia);
  font("cs", e.fontCs);
  const onOffEl = (tag: string, v: boolean | null): string | null =>
    v === null ? null : v ? `<w:${tag}/>` : `<w:${tag} w:val="0"/>`;
  if (e.bold !== undefined) cur = setWChild(cur, "b", onOffEl("b", e.bold), ["rStyle", "rFonts"]);
  if (e.italic !== undefined) cur = setWChild(cur, "i", onOffEl("i", e.italic), ["rStyle", "rFonts", "b", "bCs"]);
  if (e.boldCs !== undefined) cur = setWChild(cur, "bCs", onOffEl("bCs", e.boldCs), ["rStyle", "rFonts", "b"]);
  if (e.italicCs !== undefined) {
    cur = setWChild(cur, "iCs", onOffEl("iCs", e.italicCs), ["rStyle", "rFonts", "b", "bCs", "i"]);
  }
  if (e.color !== undefined) {
    cur = setWChild(cur, "color",
      e.color === null ? null : `<w:color w:val="${esc(e.color)}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden"]);
  }
  if (e.fontSizeHalfPoints !== undefined) {
    cur = setWChild(cur, "sz",
      e.fontSizeHalfPoints === null ? null : `<w:sz w:val="${e.fontSizeHalfPoints}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position"]);
  }
  if (e.fontSizeCsHalfPoints !== undefined) {
    cur = setWChild(cur, "szCs",
      e.fontSizeCsHalfPoints === null ? null : `<w:szCs w:val="${e.fontSizeCsHalfPoints}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz"]);
  }
  if (e.underline !== undefined) {
    cur = setWChild(cur, "u",
      e.underline === null ? null : `<w:u w:val="${esc(e.underline)}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight"]);
  }
  if (e.strike !== undefined) {
    cur = setWChild(cur, "strike", onOffEl("strike", e.strike),
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps"]);
  }
  if (e.doubleStrike !== undefined) {
    cur = setWChild(cur, "dstrike", onOffEl("dstrike", e.doubleStrike),
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike"]);
  }
  if (e.charSpacing !== undefined) {
    cur = setWChild(cur, "spacing",
      e.charSpacing === null ? null : `<w:spacing w:val="${e.charSpacing}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color"]);
  }
  if (e.charScalePercent !== undefined) {
    cur = setWChild(cur, "w",
      e.charScalePercent === null ? null : `<w:w w:val="${e.charScalePercent}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing"]);
  }
  if (e.kernHalfPoints !== undefined) {
    cur = setWChild(cur, "kern",
      e.kernHalfPoints === null ? null : `<w:kern w:val="${e.kernHalfPoints}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w"]);
  }
  if (e.positionHalfPoints !== undefined) {
    cur = setWChild(cur, "position",
      e.positionHalfPoints === null ? null : `<w:position w:val="${e.positionHalfPoints}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern"]);
  }
  if (e.vertAlign !== undefined) {
    cur = setWChild(cur, "vertAlign",
      e.vertAlign === null ? null : `<w:vertAlign w:val="${esc(e.vertAlign)}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText"]);
  }
  const onOffField = (tag: string, v: boolean | null | undefined, after: string[]): void => {
    if (v !== undefined) cur = setWChild(cur, tag, onOffEl(tag, v), after);
  };
  onOffField("caps", e.caps, ["rStyle", "rFonts", "b", "bCs", "i", "iCs"]);
  onOffField("smallCaps", e.smallCaps, ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps"]);
  onOffField("outline", e.outline,
    ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike"]);
  onOffField("shadow", e.shadow,
    ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline"]);
  onOffField("emboss", e.emboss,
    ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow"]);
  onOffField("imprint", e.imprint,
    ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss"]);
  onOffField("noProof", e.noProof,
    ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint"]);
  onOffField("snapToGrid", e.charSnapToGrid,
    ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof"]);
  if (e.fitTextTwips !== undefined) {
    if (e.fitTextTwips === null) {
      cur = setWChild(cur, "fitText", null, []);
    } else {
      // 已有 w:id（适配组标识）保留，只改 w:val。
      cur = setWAttrChild(cur, "fitText", "val", String(e.fitTextTwips),
        ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd"]);
    }
  }
  if (e.highlight !== undefined) {
    cur = setWChild(cur, "highlight",
      e.highlight === null ? null : `<w:highlight w:val="${esc(e.highlight)}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs"]);
  }
  if (e.textEffect !== undefined) {
    cur = setWChild(cur, "effect",
      e.textEffect === null ? null : `<w:effect w:val="${esc(e.textEffect)}"/>`,
      ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u"]);
  }
  const BDR_AFTER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
    "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof",
    "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern",
    "position", "sz", "szCs", "highlight", "u", "effect"];
  const bdrAttr = (attr: string, v: string | number | null | undefined): void => {
    if (v !== undefined) {
      cur = setWAttrChild(cur, "bdr", attr, v === null ? null : String(v), BDR_AFTER);
    }
  };
  bdrAttr("val", e.charBorderStyle);
  bdrAttr("sz", e.charBorderSizeEighths);
  bdrAttr("space", e.charBorderSpace);
  bdrAttr("color", e.charBorderColor);
  if (e.charShadingFill !== undefined) {
    if (e.charShadingFill === null) {
      cur = setWChild(cur, "shd", null, [...BDR_AFTER, "bdr"]);
    } else {
      cur = setWAttrChild(cur, "shd", "val", "clear", [...BDR_AFTER, "bdr"]);
      cur = setWAttrChild(cur, "shd", "color", "auto", [...BDR_AFTER, "bdr"]);
      cur = setWAttrChild(cur, "shd", "fill", e.charShadingFill, [...BDR_AFTER, "bdr"]);
    }
  }
  const RPR_EARLY = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
    "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid"];
  onOffField("vanish", e.vanish, RPR_EARLY);
  onOffField("webHidden", e.webHidden, [...RPR_EARLY, "vanish"]);
  const RPR_LATE = [...RPR_EARLY, "vanish", "webHidden", "color", "spacing", "w", "kern",
    "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign"];
  onOffField("rtl", e.rtl, RPR_LATE);
  onOffField("cs", e.complexScript, [...RPR_LATE, "rtl"]);
  if (e.emphasis !== undefined) {
    cur = setWChild(cur, "em",
      e.emphasis === null ? null : `<w:em w:val="${esc(e.emphasis)}"/>`,
      [...RPR_LATE, "rtl", "cs"]);
  }
  const langAttr = (attr: string, v: string | null | undefined): void => {
    if (v !== undefined) cur = setWAttrChild(cur, "lang", attr, v, [...RPR_LATE, "rtl", "cs", "em"]);
  };
  langAttr("val", e.lang);
  langAttr("eastAsia", e.langEastAsia);
  langAttr("bidi", e.langBidi);
  const eaAttr = (attr: string, v: string | null | undefined): void => {
    if (v !== undefined) {
      cur = setWAttrChild(cur, "eastAsianLayout", attr, v, [...RPR_LATE, "rtl", "cs", "em", "lang"]);
    }
  };
  const onOffAttr = (v: boolean | null | undefined): string | null | undefined =>
    v === undefined ? undefined : v === null ? null : v ? "1" : "0";
  eaAttr("combine", onOffAttr(e.eastAsianCombine));
  eaAttr("combineBrackets", e.eastAsianCombineBrackets);
  eaAttr("vert", onOffAttr(e.eastAsianVert));
  onOffField("specVanish", e.specVanish,
    [...RPR_LATE, "rtl", "cs", "em", "lang", "eastAsianLayout"]);
  onOffField("oMath", e.oMath,
    [...RPR_LATE, "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish"]);
  if (e.ligatures !== undefined) cur = setW14Child(cur, "ligatures", e.ligatures, []);
  if (e.numForm !== undefined) cur = setW14Child(cur, "numForm", e.numForm, ["ligatures"]);
  if (e.numSpacing !== undefined) {
    cur = setW14Child(cur, "numSpacing", e.numSpacing, ["ligatures", "numForm"]);
  }
  if (e.contextualAlternates !== undefined) {
    cur = setW14Child(cur, "contextualAlternates",
      e.contextualAlternates === null ? null : e.contextualAlternates ? "1" : "0",
      ["ligatures", "numForm", "numSpacing"]);
  }
  if (e.stylisticSets !== undefined) {
    cur = setW14Child(cur, "stylisticSets",
      e.stylisticSets === null ? null : [...e.stylisticSets].sort((a, b) => a - b).join(" "),
      ["ligatures", "numForm", "numSpacing", "contextualAlternates"]);
  }
  return cur;
}

function rPrDetailParts(e: RPrFieldEdits): string[] {
  return [
    e.bold !== undefined ? `bold=${e.bold}` : "",
    e.italic !== undefined ? `italic=${e.italic}` : "",
    e.fontSizeHalfPoints !== undefined ? `sz=${e.fontSizeHalfPoints}` : "",
    e.color !== undefined ? `color=${e.color}` : "",
    e.fontAscii !== undefined ? `fontAscii=${e.fontAscii}` : "",
    e.fontHAnsi !== undefined ? `fontHAnsi=${e.fontHAnsi}` : "",
    e.fontEastAsia !== undefined ? `fontEastAsia=${e.fontEastAsia}` : "",
    e.fontCs !== undefined ? `fontCs=${e.fontCs}` : "",
    e.underline !== undefined ? `underline=${e.underline}` : "",
    e.strike !== undefined ? `strike=${e.strike}` : "",
    e.doubleStrike !== undefined ? `dstrike=${e.doubleStrike}` : "",
    e.vertAlign !== undefined ? `vertAlign=${e.vertAlign}` : "",
    e.charSpacing !== undefined ? `charSpacing=${e.charSpacing}` : "",
    e.caps !== undefined ? `caps=${e.caps}` : "",
    e.smallCaps !== undefined ? `smallCaps=${e.smallCaps}` : "",
    e.outline !== undefined ? `outline=${e.outline}` : "",
    e.shadow !== undefined ? `shadow=${e.shadow}` : "",
    e.emboss !== undefined ? `emboss=${e.emboss}` : "",
    e.imprint !== undefined ? `imprint=${e.imprint}` : "",
    e.highlight !== undefined ? `highlight=${e.highlight}` : "",
    e.textEffect !== undefined ? `effect=${e.textEffect}` : "",
    e.vanish !== undefined ? `vanish=${e.vanish}` : "",
    e.webHidden !== undefined ? `webHidden=${e.webHidden}` : "",
    e.rtl !== undefined ? `rtl=${e.rtl}` : "",
    e.lang !== undefined ? `lang=${e.lang}` : "",
    e.langEastAsia !== undefined ? `langEastAsia=${e.langEastAsia}` : "",
    e.langBidi !== undefined ? `langBidi=${e.langBidi}` : "",
    e.eastAsianCombine !== undefined ? `eaCombine=${e.eastAsianCombine}` : "",
    e.eastAsianCombineBrackets !== undefined ? `eaBrackets=${e.eastAsianCombineBrackets}` : "",
    e.eastAsianVert !== undefined ? `eaVert=${e.eastAsianVert}` : "",
    e.charScalePercent !== undefined ? `charScale=${e.charScalePercent}` : "",
    e.positionHalfPoints !== undefined ? `position=${e.positionHalfPoints}` : "",
    e.emphasis !== undefined ? `em=${e.emphasis}` : "",
    e.kernHalfPoints !== undefined ? `kern=${e.kernHalfPoints}` : "",
    e.ligatures !== undefined ? `ligatures=${e.ligatures}` : "",
    e.numForm !== undefined ? `numForm=${e.numForm}` : "",
    e.numSpacing !== undefined ? `numSpacing=${e.numSpacing}` : "",
    e.contextualAlternates !== undefined ? `contextualAlternates=${e.contextualAlternates}` : "",
    e.stylisticSets !== undefined
      ? `stylisticSets=${e.stylisticSets === null ? "null" : [...e.stylisticSets].sort((a, b) => a - b).join(" ")}` : "",
    e.noProof !== undefined ? `noProof=${e.noProof}` : "",
    e.specVanish !== undefined ? `specVanish=${e.specVanish}` : "",
    e.fitTextTwips !== undefined ? `fitText=${e.fitTextTwips}` : "",
    e.boldCs !== undefined ? `bCs=${e.boldCs}` : "",
    e.italicCs !== undefined ? `iCs=${e.italicCs}` : "",
    e.fontSizeCsHalfPoints !== undefined ? `szCs=${e.fontSizeCsHalfPoints}` : "",
    e.complexScript !== undefined ? `cs=${e.complexScript}` : "",
    e.oMath !== undefined ? `oMath=${e.oMath}` : "",
    e.runStyle !== undefined ? `rStyle=${e.runStyle}` : "",
    e.charSnapToGrid !== undefined ? `charSnapToGrid=${e.charSnapToGrid}` : "",
    e.charBorderStyle !== undefined ? `charBorder=${e.charBorderStyle}` : "",
    e.charBorderSizeEighths !== undefined ? `charBorderSz=${e.charBorderSizeEighths}` : "",
    e.charBorderColor !== undefined ? `charBorderColor=${e.charBorderColor}` : "",
    e.charBorderSpace !== undefined ? `charBorderSpace=${e.charBorderSpace}` : "",
    e.charShadingFill !== undefined ? `charShd=${e.charShadingFill}` : "",
  ].filter(Boolean);
}

function wAttrChildVal(inner: string, tag: string, attr: string): string | null {
  const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(inner);
  return m ? wAttr(m[1] as string, attr) : null;
}

function wAttrChildOnOff(inner: string, tag: string, attr: string): boolean | null {
  const v = wAttrChildVal(inner, tag, attr);
  if (v === null) return null;
  return v === "1" || v === "true" || v === "on";
}

function numberingLevelDetail(
  entries: ZipReadEntry[], abstractNumId: string, ilvl: number,
): {
  numFmt: string | null; lvlText: string | null; start: string | null;
  alignment: string | null; suffix: string | null;
  indentLeft: string | null; indentHanging: string | null; tabPos: string | null;
  bold: boolean | null; italic: boolean | null; fontSizeHalfPoints: string | null;
  color: string | null;
  fontAscii: string | null; fontHAnsi: string | null;
  fontEastAsia: string | null; fontCs: string | null;
  strike: boolean | null; doubleStrike: boolean | null;
  vertAlign: string | null; charSpacing: string | null;
  caps: boolean | null; smallCaps: boolean | null;
  outline: boolean | null; shadow: boolean | null;
  emboss: boolean | null; imprint: boolean | null;
  highlight: string | null; textEffect: string | null;
  vanish: boolean | null; webHidden: boolean | null; rtl: boolean | null;
  lang: string | null; langEastAsia: string | null; langBidi: string | null;
  eastAsianCombine: boolean | null; eastAsianCombineBrackets: string | null;
  eastAsianVert: boolean | null;
  charScalePercent: string | null; positionHalfPoints: string | null;
  emphasis: string | null;
  kernHalfPoints: string | null; ligatures: string | null;
  numForm: string | null; numSpacing: string | null;
  contextualAlternates: boolean | null;
  stylisticSets: string | null;
  noProof: boolean | null; specVanish: boolean | null; fitTextTwips: string | null;
  boldCs: boolean | null; italicCs: boolean | null;
  fontSizeCsHalfPoints: string | null;
  complexScript: boolean | null; oMath: boolean | null;
  runStyle: string | null; charSnapToGrid: boolean | null;
  charBorderStyle: string | null; charBorderSizeEighths: string | null;
  charBorderColor: string | null; charBorderSpace: string | null;
  charShadingFill: string | null;
} | null {
  for (const part of docxAuxParts(entries, "numbering")) {
    const xml = entryText(entries, part) as string;
    for (const abs of findXmlElements(xml, "abstractNum")) {
      if (wAttr(abs.attrs, "abstractNumId") !== abstractNumId) continue;
      for (const lvl of findXmlElements(abs.inner, "lvl")) {
        if (wAttr(lvl.attrs, "ilvl") !== String(ilvl)) continue;
        const pPr = wChildInner(lvl.inner, "pPr") ?? "";
        const rPr = wChildInner(lvl.inner, "rPr") ?? "";
        const onOff = (tag: string): boolean | null => {
          const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(rPr);
          if (!m) return null;
          const v = wAttr(m[1] as string, "val");
          return v === null || v === "1" || v === "true" || v === "on";
        };
        const tabs = wChildInner(pPr, "tabs") ?? "";
        let tabPos: string | null = null;
        for (const tm of tabs.matchAll(/<w:tab\b([^>]*?)\/>/g)) {
          if (wAttr(tm[1] as string, "val") === "num") tabPos = wAttr(tm[1] as string, "pos");
        }
        return {
          numFmt: wValOf(lvl.inner, "numFmt"),
          lvlText: wValOf(lvl.inner, "lvlText"),
          start: wValOf(lvl.inner, "start"),
          alignment: wValOf(lvl.inner, "lvlJc"),
          suffix: wValOf(lvl.inner, "suff"),
          indentLeft: wAttrChildVal(pPr, "ind", "left"),
          indentHanging: wAttrChildVal(pPr, "ind", "hanging"),
          tabPos,
          bold: onOff("b"),
          italic: onOff("i"),
          fontSizeHalfPoints: wValOf(rPr, "sz"),
          color: wValOf(rPr, "color"),
          fontAscii: wAttrChildVal(rPr, "rFonts", "ascii"),
          fontHAnsi: wAttrChildVal(rPr, "rFonts", "hAnsi"),
          fontEastAsia: wAttrChildVal(rPr, "rFonts", "eastAsia"),
          fontCs: wAttrChildVal(rPr, "rFonts", "cs"),
          strike: onOff("strike"),
          doubleStrike: onOff("dstrike"),
          vertAlign: wValOf(rPr, "vertAlign"),
          charSpacing: wValOf(rPr, "spacing"),
          caps: onOff("caps"),
          smallCaps: onOff("smallCaps"),
          outline: onOff("outline"),
          shadow: onOff("shadow"),
          emboss: onOff("emboss"),
          imprint: onOff("imprint"),
          highlight: wValOf(rPr, "highlight"),
          textEffect: wValOf(rPr, "effect"),
          vanish: onOff("vanish"),
          webHidden: onOff("webHidden"),
          rtl: onOff("rtl"),
          lang: wAttrChildVal(rPr, "lang", "val"),
          langEastAsia: wAttrChildVal(rPr, "lang", "eastAsia"),
          langBidi: wAttrChildVal(rPr, "lang", "bidi"),
          eastAsianCombine: wAttrChildOnOff(rPr, "eastAsianLayout", "combine"),
          eastAsianCombineBrackets: wAttrChildVal(rPr, "eastAsianLayout", "combineBrackets"),
          eastAsianVert: wAttrChildOnOff(rPr, "eastAsianLayout", "vert"),
          charScalePercent: wValOf(rPr, "w"),
          positionHalfPoints: wValOf(rPr, "position"),
          emphasis: wValOf(rPr, "em"),
          kernHalfPoints: wValOf(rPr, "kern"),
          ligatures: w14ValOf(rPr, "ligatures"),
          numForm: w14ValOf(rPr, "numForm"),
          numSpacing: w14ValOf(rPr, "numSpacing"),
          contextualAlternates: (() => {
            const v = w14ValOf(rPr, "contextualAlternates");
            return v === null ? null : v === "1" || v === "true" || v === "on";
          })(),
          stylisticSets: w14ValOf(rPr, "stylisticSets"),
          noProof: onOff("noProof"),
          specVanish: onOff("specVanish"),
          fitTextTwips: wAttrChildVal(rPr, "fitText", "val"),
          boldCs: onOff("bCs"),
          italicCs: onOff("iCs"),
          fontSizeCsHalfPoints: wValOf(rPr, "szCs"),
          complexScript: onOff("cs"),
          oMath: onOff("oMath"),
          runStyle: wValOf(rPr, "rStyle"),
          charSnapToGrid: onOff("snapToGrid"),
          charBorderStyle: wAttrChildVal(rPr, "bdr", "val"),
          charBorderSizeEighths: wAttrChildVal(rPr, "bdr", "sz"),
          charBorderColor: wAttrChildVal(rPr, "bdr", "color"),
          charBorderSpace: wAttrChildVal(rPr, "bdr", "space"),
          charShadingFill: wAttrChildVal(rPr, "shd", "fill"),
        };
      }
    }
  }
  return null;
}

/** trPr 明细（第 191 批复核用）：点名字段，缺失不入表。 */
function readTrPrRecord(inner: string | null): Record<string, string> | null {
  if (inner === null) return null;
  const rec: Record<string, string> = {};
  const put = (key: string, v: string | null): void => {
    if (v !== null) rec[key] = v;
  };
  put("heightTwips", wAttrChildVal(inner, "trHeight", "val"));
  put("heightRule", wAttrChildVal(inner, "trHeight", "hRule"));
  put("alignment", wValOf(inner, "jc"));
  put("cellSpacingTwips", wAttrChildVal(inner, "tblCellSpacing", "w"));
  put("gridBefore", wValOf(inner, "gridBefore"));
  put("gridAfter", wValOf(inner, "gridAfter"));
  for (const [key, tag] of [
    ["cantSplit", "cantSplit"], ["header", "tblHeader"], ["hidden", "hidden"],
  ] as const) {
    const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(inner);
    if (m) {
      const v = wAttr(m[1] as string, "val");
      rec[key] = v === null || v === "1" || v === "true" || v === "on" ? "1" : "0";
    }
  }
  return rec;
}

/** tblPr/tcPr 明细（第 191 批，条件段复核用，字段名同
 *  DocxTblPr/DocxTcPr；样式级明细在 stylePropsDetail 内）。 */
function readTblPrRecord(inner: string | null): Record<string, string> | null {
  if (inner === null) return null;
  const rec: Record<string, string> = {};
  const put = (key: string, v: string | null): void => {
    if (v !== null) rec[key] = v;
  };
  put("widthTwips", wAttrChildVal(inner, "tblW", "w"));
  put("widthType", wAttrChildVal(inner, "tblW", "type"));
  put("alignment", wValOf(inner, "jc"));
  put("indentTwips", wAttrChildVal(inner, "tblInd", "w"));
  put("cellSpacingTwips", wAttrChildVal(inner, "tblCellSpacing", "w"));
  put("layout", wAttrChildVal(inner, "tblLayout", "type"));
  put("shadingFill", wAttrChildVal(inner, "shd", "fill"));
  const borders = wChildInner(inner, "tblBorders") ?? "";
  put("borderStyle", wAttrChildVal(borders, "top", "val"));
  put("borderSizeEighths", wAttrChildVal(borders, "top", "sz"));
  put("borderColor", wAttrChildVal(borders, "top", "color"));
  put("borderSpace", wAttrChildVal(borders, "top", "space"));
  const mar = wChildInner(inner, "tblCellMar") ?? "";
  put("cellMarginTopTwips", wAttrChildVal(mar, "top", "w"));
  put("cellMarginLeftTwips", wAttrChildVal(mar, "left", "w"));
  put("cellMarginBottomTwips", wAttrChildVal(mar, "bottom", "w"));
  put("cellMarginRightTwips", wAttrChildVal(mar, "right", "w"));
  put("rowBandSize", wValOf(inner, "tblStyleRowBandSize"));
  put("colBandSize", wValOf(inner, "tblStyleColBandSize"));
  const bidiM = /<w:bidiVisual\b([^>]*?)\/>/.exec(inner);
  if (bidiM) {
    const v = wAttr(bidiM[1] as string, "val");
    rec["bidiVisual"] = v === null || v === "1" || v === "true" || v === "on" ? "1" : "0";
  }
  put("overlap", wValOf(inner, "tblOverlap"));
  for (const [key, attr] of [
    ["lookFirstRow", "firstRow"], ["lookLastRow", "lastRow"],
    ["lookFirstColumn", "firstColumn"], ["lookLastColumn", "lastColumn"],
    ["lookNoHBand", "noHBand"], ["lookNoVBand", "noVBand"],
  ] as const) {
    const v = wAttrChildVal(inner, "tblLook", attr);
    if (v !== null) rec[key] = v === "1" || v === "true" || v === "on" ? "1" : "0";
  }
  put("caption", wValOf(inner, "tblCaption"));
  put("description", wValOf(inner, "tblDescription"));
  return rec;
}

function readTcPrRecord(inner: string | null): Record<string, string> | null {
  if (inner === null) return null;
  const rec: Record<string, string> = {};
  const put = (key: string, v: string | null): void => {
    if (v !== null) rec[key] = v;
  };
  put("widthTwips", wAttrChildVal(inner, "tcW", "w"));
  put("widthType", wAttrChildVal(inner, "tcW", "type"));
  put("gridSpan", wValOf(inner, "gridSpan"));
  put("shadingFill", wAttrChildVal(inner, "shd", "fill"));
  const borders = wChildInner(inner, "tcBorders") ?? "";
  put("borderStyle", wAttrChildVal(borders, "top", "val"));
  put("borderSizeEighths", wAttrChildVal(borders, "top", "sz"));
  put("borderColor", wAttrChildVal(borders, "top", "color"));
  put("borderSpace", wAttrChildVal(borders, "top", "space"));
  const mar = wChildInner(inner, "tcMar") ?? "";
  put("marginTopTwips", wAttrChildVal(mar, "top", "w"));
  put("marginLeftTwips", wAttrChildVal(mar, "left", "w"));
  put("marginBottomTwips", wAttrChildVal(mar, "bottom", "w"));
  put("marginRightTwips", wAttrChildVal(mar, "right", "w"));
  put("verticalAlignment", wValOf(inner, "vAlign"));
  for (const [key, tag] of [
    ["noWrap", "noWrap"], ["fitText", "tcFitText"], ["hideMark", "hideMark"],
  ] as const) {
    const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(inner);
    if (m) {
      const v = wAttr(m[1] as string, "val");
      rec[key] = v === null || v === "1" || v === "true" || v === "on" ? "1" : "0";
    }
  }
  put("textDirection", wValOf(inner, "textDirection"));
  return rec;
}

/** 样式属性明细（第 178 批另存复核用）：rPr/pPr 点名字段，
 *  缺失 null 明示；bold/italic 无 w:val 视为 true。 */
function stylePropsDetail(entries: ZipReadEntry[], styleId: string): {
  bold: boolean | null; italic: boolean | null; fontSizeHalfPoints: string | null;
  color: string | null; alignment: string | null;
  fontAscii: string | null; fontHAnsi: string | null;
  fontEastAsia: string | null; fontCs: string | null;
  underline: string | null;
  spacingBefore: string | null; spacingAfter: string | null;
  lineSpacing: string | null; lineRule: string | null;
  indentLeft: string | null; indentRight: string | null;
  indentFirstLine: string | null; indentHanging: string | null;
  strike: boolean | null; doubleStrike: boolean | null;
  vertAlign: string | null; charSpacing: string | null;
  shadingFill: string | null;
  borderStyle: string | null; borderSizeEighths: string | null;
  borderColor: string | null; borderSpace: string | null;
  caps: boolean | null; smallCaps: boolean | null;
  outline: boolean | null; shadow: boolean | null;
  emboss: boolean | null; imprint: boolean | null;
  highlight: string | null; textEffect: string | null;
  keepNext: boolean | null; keepLines: boolean | null;
  pageBreakBefore: boolean | null; widowControl: boolean | null;
  vanish: boolean | null; webHidden: boolean | null; rtl: boolean | null;
  lang: string | null; langEastAsia: string | null; langBidi: string | null;
  eastAsianCombine: boolean | null; eastAsianCombineBrackets: string | null;
  eastAsianVert: boolean | null;
  charScalePercent: string | null; positionHalfPoints: string | null;
  emphasis: string | null;
  kernHalfPoints: string | null; ligatures: string | null;
  numForm: string | null; numSpacing: string | null;
  contextualAlternates: boolean | null;
  stylisticSets: string | null;
  autoSpaceDE: boolean | null; autoSpaceDN: boolean | null;
  kinsoku: boolean | null; overflowPunct: boolean | null;
  topLinePunct: boolean | null;
  snapToGrid: boolean | null; adjustRightInd: boolean | null;
  suppressAutoHyphens: boolean | null; wordWrap: boolean | null;
  noProof: boolean | null; specVanish: boolean | null; fitTextTwips: string | null;
  contextualSpacing: boolean | null; mirrorIndents: boolean | null;
  suppressOverlap: boolean | null;
  outlineLevel: string | null; bidi: boolean | null;
  textAlignment: string | null; tabStops: string | null;
  boldCs: boolean | null; italicCs: boolean | null;
  fontSizeCsHalfPoints: string | null;
  complexScript: boolean | null; oMath: boolean | null;
  suppressLineNumbers: boolean | null;
  framePr: Record<string, string> | null;
  runStyle: string | null;
  charBorderStyle: string | null; charBorderSizeEighths: string | null;
  charBorderColor: string | null; charBorderSpace: string | null;
  charShadingFill: string | null;
  numPr: Record<string, string> | null;
  sectPr: Record<string, string> | null;
  charSnapToGrid: boolean | null;
  paragraphStyle: string | null; divId: string | null; cnfStyle: string | null;
  tblPr: Record<string, string> | null;
  tcPr: Record<string, string> | null;
  trPr: Record<string, string> | null;
  tblStylePr: Record<string, {
    alignment: string | null; bold: boolean | null; italic: boolean | null;
    fontSizeHalfPoints: string | null; color: string | null;
    tblPr: Record<string, string> | null;
    trPr: Record<string, string> | null;
    tcPr: Record<string, string> | null;
  }>;
} | null {
  for (const part of docxAuxParts(entries, "styles")) {
    const xml = entryText(entries, part) as string;
    for (const span of findXmlElements(xml, "style")) {
      if (wAttr(span.attrs, "styleId") !== styleId) continue;
      // 条件样式段在样式末尾，样式级 pPr/rPr/tblPr/trPr/tcPr
      // 只认 tblStylePr 之前的部分，避免误读条件段内的同名子段
      // （第 191 批）。
      const condAt = span.inner.indexOf("<w:tblStylePr");
      const head = condAt === -1 ? span.inner : span.inner.slice(0, condAt);
      const condTail = condAt === -1 ? "" : span.inner.slice(condAt);
      const rPr = wChildInner(head, "rPr") ?? "";
      const pPr = wChildInner(head, "pPr") ?? "";
      const onOff = (tag: string): boolean | null => {
        const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(rPr);
        if (!m) return null;
        const v = wAttr(m[1] as string, "val");
        return v === null || v === "1" || v === "true" || v === "on";
      };
      const onOffP = (tag: string): boolean | null => {
        const m = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(pPr);
        if (!m) return null;
        const v = wAttr(m[1] as string, "val");
        return v === null || v === "1" || v === "true" || v === "on";
      };
      return {
        bold: onOff("b"),
        italic: onOff("i"),
        fontSizeHalfPoints: wValOf(rPr, "sz"),
        color: wValOf(rPr, "color"),
        fontAscii: wAttrChildVal(rPr, "rFonts", "ascii"),
        fontHAnsi: wAttrChildVal(rPr, "rFonts", "hAnsi"),
        fontEastAsia: wAttrChildVal(rPr, "rFonts", "eastAsia"),
        fontCs: wAttrChildVal(rPr, "rFonts", "cs"),
        underline: wValOf(rPr, "u"),
        alignment: wValOf(pPr, "jc"),
        spacingBefore: wAttrChildVal(pPr, "spacing", "before"),
        spacingAfter: wAttrChildVal(pPr, "spacing", "after"),
        lineSpacing: wAttrChildVal(pPr, "spacing", "line"),
        lineRule: wAttrChildVal(pPr, "spacing", "lineRule"),
        indentLeft: wAttrChildVal(pPr, "ind", "left"),
        indentRight: wAttrChildVal(pPr, "ind", "right"),
        indentFirstLine: wAttrChildVal(pPr, "ind", "firstLine"),
        indentHanging: wAttrChildVal(pPr, "ind", "hanging"),
        strike: onOff("strike"),
        doubleStrike: onOff("dstrike"),
        vertAlign: wValOf(rPr, "vertAlign"),
        charSpacing: wValOf(rPr, "spacing"),
        shadingFill: wAttrChildVal(pPr, "shd", "fill"),
        borderStyle: wAttrChildVal(wChildInner(pPr, "pBdr") ?? "", "top", "val"),
        borderSizeEighths: wAttrChildVal(wChildInner(pPr, "pBdr") ?? "", "top", "sz"),
        borderColor: wAttrChildVal(wChildInner(pPr, "pBdr") ?? "", "top", "color"),
        borderSpace: wAttrChildVal(wChildInner(pPr, "pBdr") ?? "", "top", "space"),
        caps: onOff("caps"),
        smallCaps: onOff("smallCaps"),
        outline: onOff("outline"),
        shadow: onOff("shadow"),
        emboss: onOff("emboss"),
        imprint: onOff("imprint"),
        highlight: wValOf(rPr, "highlight"),
        textEffect: wValOf(rPr, "effect"),
        keepNext: onOffP("keepNext"),
        keepLines: onOffP("keepLines"),
        pageBreakBefore: onOffP("pageBreakBefore"),
        widowControl: onOffP("widowControl"),
        vanish: onOff("vanish"),
        webHidden: onOff("webHidden"),
        rtl: onOff("rtl"),
        lang: wAttrChildVal(rPr, "lang", "val"),
        langEastAsia: wAttrChildVal(rPr, "lang", "eastAsia"),
        langBidi: wAttrChildVal(rPr, "lang", "bidi"),
        eastAsianCombine: wAttrChildOnOff(rPr, "eastAsianLayout", "combine"),
        eastAsianCombineBrackets: wAttrChildVal(rPr, "eastAsianLayout", "combineBrackets"),
        eastAsianVert: wAttrChildOnOff(rPr, "eastAsianLayout", "vert"),
        charScalePercent: wValOf(rPr, "w"),
        positionHalfPoints: wValOf(rPr, "position"),
        emphasis: wValOf(rPr, "em"),
        kernHalfPoints: wValOf(rPr, "kern"),
        ligatures: w14ValOf(rPr, "ligatures"),
        numForm: w14ValOf(rPr, "numForm"),
        numSpacing: w14ValOf(rPr, "numSpacing"),
        contextualAlternates: (() => {
          const v = w14ValOf(rPr, "contextualAlternates");
          return v === null ? null : v === "1" || v === "true" || v === "on";
        })(),
        stylisticSets: w14ValOf(rPr, "stylisticSets"),
        autoSpaceDE: onOffP("autoSpaceDE"),
        autoSpaceDN: onOffP("autoSpaceDN"),
        kinsoku: onOffP("kinsoku"),
        overflowPunct: onOffP("overflowPunct"),
        topLinePunct: onOffP("topLinePunct"),
        snapToGrid: onOffP("snapToGrid"),
        adjustRightInd: onOffP("adjustRightInd"),
        suppressAutoHyphens: onOffP("suppressAutoHyphens"),
        wordWrap: onOffP("wordWrap"),
        noProof: onOff("noProof"),
        specVanish: onOff("specVanish"),
        fitTextTwips: wAttrChildVal(rPr, "fitText", "val"),
        contextualSpacing: onOffP("contextualSpacing"),
        mirrorIndents: onOffP("mirrorIndents"),
        suppressOverlap: onOffP("suppressOverlap"),
        textAlignment: wValOf(pPr, "textAlignment"),
        tabStops: (() => {
          const tabs = wChildInner(pPr, "tabs");
          if (tabs === null) return null;
          const stops: string[] = [];
          for (const tm of tabs.matchAll(/<w:tab\b([^>]*?)\/>/g)) {
            const a = tm[1] as string;
            const leader = wAttr(a, "leader");
            stops.push(`${wAttr(a, "val")}:${wAttr(a, "pos")}${leader ? `:${leader}` : ""}`);
          }
          return stops.join(",");
        })(),
        outlineLevel: wValOf(pPr, "outlineLvl"),
        bidi: onOffP("bidi"),
        boldCs: onOff("bCs"),
        italicCs: onOff("iCs"),
        fontSizeCsHalfPoints: wValOf(rPr, "szCs"),
        complexScript: onOff("cs"),
        oMath: onOff("oMath"),
        suppressLineNumbers: onOffP("suppressLineNumbers"),
        framePr: (() => {
          const m = /<w:framePr\b([^>]*?)\/>/.exec(pPr);
          if (!m) return null;
          const attrs: Record<string, string> = {};
          for (const am of (m[1] as string).matchAll(/\bw:([A-Za-z]+)="([^"]*)"/g)) {
            attrs[am[1] as string] = unesc(am[2] as string);
          }
          return attrs;
        })(),
        runStyle: wValOf(rPr, "rStyle"),
        charSnapToGrid: onOff("snapToGrid"),
        paragraphStyle: wValOf(pPr, "pStyle"),
        divId: wValOf(pPr, "divId"),
        cnfStyle: wValOf(pPr, "cnfStyle"),
        charBorderStyle: wAttrChildVal(rPr, "bdr", "val"),
        charBorderSizeEighths: wAttrChildVal(rPr, "bdr", "sz"),
        charBorderColor: wAttrChildVal(rPr, "bdr", "color"),
        charBorderSpace: wAttrChildVal(rPr, "bdr", "space"),
        charShadingFill: wAttrChildVal(rPr, "shd", "fill"),
        numPr: (() => {
          const inner = wChildInner(pPr, "numPr");
          if (inner === null) return null;
          const rec: Record<string, string> = {};
          const ilvl = wValOf(inner, "ilvl");
          const numId = wValOf(inner, "numId");
          if (ilvl !== null) rec["ilvl"] = ilvl;
          if (numId !== null) rec["numId"] = numId;
          return rec;
        })(),
        sectPr: (() => {
          const inner = wChildInner(pPr, "sectPr");
          if (inner === null) return null;
          const rec: Record<string, string> = {};
          const put = (key: string, v: string | null): void => {
            if (v !== null) rec[key] = v;
          };
          put("type", wValOf(inner, "type"));
          put("pageWidthTwips", wAttrChildVal(inner, "pgSz", "w"));
          put("pageHeightTwips", wAttrChildVal(inner, "pgSz", "h"));
          put("orient", wAttrChildVal(inner, "pgSz", "orient"));
          put("marginTopTwips", wAttrChildVal(inner, "pgMar", "top"));
          put("marginRightTwips", wAttrChildVal(inner, "pgMar", "right"));
          put("marginBottomTwips", wAttrChildVal(inner, "pgMar", "bottom"));
          put("marginLeftTwips", wAttrChildVal(inner, "pgMar", "left"));
          put("marginHeaderTwips", wAttrChildVal(inner, "pgMar", "header"));
          put("marginFooterTwips", wAttrChildVal(inner, "pgMar", "footer"));
          put("marginGutterTwips", wAttrChildVal(inner, "pgMar", "gutter"));
          put("colsNum", wAttrChildVal(inner, "cols", "num"));
          put("colsSpaceTwips", wAttrChildVal(inner, "cols", "space"));
          const title = /<w:titlePg\b([^>]*?)\/>/.exec(inner);
          if (title) {
            const v = wAttr(title[1] as string, "val");
            rec["titlePg"] = v === null || v === "1" || v === "true" || v === "on" ? "1" : "0";
          }
          return rec;
        })(),
        tblPr: (() => {
          const inner = wChildInner(head, "tblPr");
          if (inner === null) return null;
          const rec: Record<string, string> = {};
          const put = (key: string, v: string | null): void => {
            if (v !== null) rec[key] = v;
          };
          put("widthTwips", wAttrChildVal(inner, "tblW", "w"));
          put("widthType", wAttrChildVal(inner, "tblW", "type"));
          put("alignment", wValOf(inner, "jc"));
          put("indentTwips", wAttrChildVal(inner, "tblInd", "w"));
          put("cellSpacingTwips", wAttrChildVal(inner, "tblCellSpacing", "w"));
          put("layout", wAttrChildVal(inner, "tblLayout", "type"));
          put("shadingFill", wAttrChildVal(inner, "shd", "fill"));
          const borders = wChildInner(inner, "tblBorders") ?? "";
          put("borderStyle", wAttrChildVal(borders, "top", "val"));
          put("borderSizeEighths", wAttrChildVal(borders, "top", "sz"));
          put("borderColor", wAttrChildVal(borders, "top", "color"));
          put("borderSpace", wAttrChildVal(borders, "top", "space"));
          const mar = wChildInner(inner, "tblCellMar") ?? "";
          put("cellMarginTopTwips", wAttrChildVal(mar, "top", "w"));
          put("cellMarginLeftTwips", wAttrChildVal(mar, "left", "w"));
          put("cellMarginBottomTwips", wAttrChildVal(mar, "bottom", "w"));
          put("cellMarginRightTwips", wAttrChildVal(mar, "right", "w"));
          put("rowBandSize", wValOf(inner, "tblStyleRowBandSize"));
          put("colBandSize", wValOf(inner, "tblStyleColBandSize"));
          const bidiM = /<w:bidiVisual\b([^>]*?)\/>/.exec(inner);
          if (bidiM) {
            const v = wAttr(bidiM[1] as string, "val");
            rec["bidiVisual"] = v === null || v === "1" || v === "true" || v === "on" ? "1" : "0";
          }
          put("overlap", wValOf(inner, "tblOverlap"));
          for (const [key, attr] of [
            ["lookFirstRow", "firstRow"], ["lookLastRow", "lastRow"],
            ["lookFirstColumn", "firstColumn"], ["lookLastColumn", "lastColumn"],
            ["lookNoHBand", "noHBand"], ["lookNoVBand", "noVBand"],
          ] as const) {
            const v = wAttrChildVal(inner, "tblLook", attr);
            if (v !== null) rec[key] = v === "1" || v === "true" || v === "on" ? "1" : "0";
          }
          put("caption", wValOf(inner, "tblCaption"));
          put("description", wValOf(inner, "tblDescription"));
          return rec;
        })(),
        tcPr: (() => {
          const inner = wChildInner(head, "tcPr");
          if (inner === null) return null;
          const rec: Record<string, string> = {};
          const put = (key: string, v: string | null): void => {
            if (v !== null) rec[key] = v;
          };
          put("widthTwips", wAttrChildVal(inner, "tcW", "w"));
          put("widthType", wAttrChildVal(inner, "tcW", "type"));
          put("gridSpan", wValOf(inner, "gridSpan"));
          put("shadingFill", wAttrChildVal(inner, "shd", "fill"));
          const borders = wChildInner(inner, "tcBorders") ?? "";
          put("borderStyle", wAttrChildVal(borders, "top", "val"));
          put("borderSizeEighths", wAttrChildVal(borders, "top", "sz"));
          put("borderColor", wAttrChildVal(borders, "top", "color"));
          put("borderSpace", wAttrChildVal(borders, "top", "space"));
          const mar = wChildInner(inner, "tcMar") ?? "";
          put("marginTopTwips", wAttrChildVal(mar, "top", "w"));
          put("marginLeftTwips", wAttrChildVal(mar, "left", "w"));
          put("marginBottomTwips", wAttrChildVal(mar, "bottom", "w"));
          put("marginRightTwips", wAttrChildVal(mar, "right", "w"));
          put("verticalAlignment", wValOf(inner, "vAlign"));
          for (const [key, tag] of [
            ["noWrap", "noWrap"], ["fitText", "tcFitText"], ["hideMark", "hideMark"],
          ] as const) {
            const mm = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(inner);
            if (mm) {
              const v = wAttr(mm[1] as string, "val");
              rec[key] = v === null || v === "1" || v === "true" || v === "on" ? "1" : "0";
            }
          }
          put("textDirection", wValOf(inner, "textDirection"));
          return rec;
        })(),
        trPr: readTrPrRecord(wChildInner(head, "trPr")),
        tblStylePr: (() => {
          const out: Record<string, {
            alignment: string | null; bold: boolean | null; italic: boolean | null;
            fontSizeHalfPoints: string | null; color: string | null;
            tblPr: Record<string, string> | null;
            trPr: Record<string, string> | null;
            tcPr: Record<string, string> | null;
          }> = {};
          const segRe = /<w:tblStylePr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:tblStylePr>)/g;
          for (const m of condTail.matchAll(segRe)) {
            const type = wAttr(m[1] as string, "type");
            if (!type) continue;
            const seg = m[2] ?? "";
            const segRPr = wChildInner(seg, "rPr") ?? "";
            const segOnOff = (tag: string): boolean | null => {
              const mm = new RegExp(`<w:${tag}\\b([^>]*?)/>`).exec(segRPr);
              if (!mm) return null;
              const v = wAttr(mm[1] as string, "val");
              return v === null || v === "1" || v === "true" || v === "on";
            };
            out[type] = {
              alignment: wValOf(wChildInner(seg, "pPr") ?? "", "jc"),
              bold: segOnOff("b"),
              italic: segOnOff("i"),
              fontSizeHalfPoints: wValOf(segRPr, "sz"),
              color: wValOf(segRPr, "color"),
              tblPr: readTblPrRecord(wChildInner(seg, "tblPr")),
              trPr: readTrPrRecord(wChildInner(seg, "trPr")),
              tcPr: readTcPrRecord(wChildInner(seg, "tcPr")),
            };
          }
          return out;
        })(),
      };
    }
  }
  return null;
}

/**
 * DOCX 样式/编号定义定点编辑（第 177 批，178/179 批扩属性）：样式
 * 改名与 basedOn（目标须已存在、拒绝自引用与 basedOn 成环）、
 * 样式属性 rPr（粗/斜/字号/字色/字体四属性/下划线/删除线/
 * 上下标/字符间距/大写/小型大写/文字效果/突出显示）与
 * pPr（对齐/段距/行距/缩进/分页控制，首行与悬挂
 * 互斥、底纹/四边边框）、编号级别 numFmt/lvlText/start
 * 与对齐/跟随/缩进/制表位及级别 rPr（同样式字符属性口径）、
 * 编号实例重映射 abstractNumId（目标须已存在）。第 184 批扩
 * 字距调整 kern 与 w14 合字/数字形式/数字间距/上下文替代
 * （写入时补 w14/mc 命名空间声明）及段落自动间距/避头尾。
 * 第 185 批扩风格集/字符变体（w14:stylisticSets）与段落
 * 对齐网格/断字控制（snapToGrid/adjustRightInd/
 * suppressAutoHyphens/wordWrap）。第 186 批扩免拼写检查
 * noProof/特殊隐藏 specVanish/文字适配宽度 fitText 与段落
 * 同样式间距 contextualSpacing/镜像缩进 mirrorIndents/
 * 抑制重叠 suppressOverlap。第 187 批扩复杂文种粗/斜/字号
 * bCs/iCs/szCs、复杂文种标记 cs、公式标记 oMath 与段落
 * 抑制行号 suppressLineNumbers、文本框 framePr 逐属性。第 188
 * 批扩字符样式引用 rStyle、字符边框 bdr、字符底纹 shd 与段落
 * 编号引用 numPr、节属性 sectPr 逐字段。第 189 批扩段落样式
 * 引用 pStyle、网页块标识 divId、条件格式 cnfStyle 与字符
 * 对齐网格 snapToGrid。第 190 批扩表格样式 tblPr（宽度/对齐/
 * 缩进/间距/布局/底纹/六边边框/单元格边距/带状/方向/重叠/
 * tblLook 外观开关与 val 位掩码同步/标题说明）与单元格样式
 * tcPr（宽度/跨列/底纹/六边边框/边距/垂直对齐/不换行/
 * 适配文字/隐藏标记/文字方向）逐字段改。第 191 批扩表格行
 * 样式 trPr（行高/不跨页断行/重复标题行/隐藏行/对齐/间距/
 * 跳格）与条件表格样式 tblStylePr（按 type 改 pPr 对齐、rPr
 * 粗斜字号字色与嵌套 tblPr/trPr/tcPr，不存在新建、remove
 * 移除、重复段拒绝猜改；样式级编辑只动条件段之前的部分，
 * 不误改条件段内同名子段）。属性
 * null 移除该字段、其余属性原样保留，缺容器按 schema 序补上；
 * 定义不存在/重复/无实际改动字段明示报错，不新增样式或编号
 * 定义；其余部件原样保留。
 */
export function editDocxDefinitionsBuffer(buf: Buffer, edits: DocxDefinitionEdit[]): OfficeEditResult {
  if (edits.length === 0) throw new Error("没有要执行的样式/编号定义修改");
  const entries = readZipEntries(buf);
  if (detectFormat(entries) !== "docx") throw new Error("不是 DOCX 文件");
  const xmlByPart = new Map<string, string>();
  const currentEntries = (): ZipReadEntry[] => entries.map((e) => {
    const xml = xmlByPart.get(e.name);
    return xml !== undefined ? { name: e.name, data: Buffer.from(xml, "utf-8") } : e;
  });
  const partXml = (part: string): string =>
    xmlByPart.get(part) ?? (entryText(entries, part) as string);
  const applied: OfficeEditApplied[] = [];

  for (const e of edits) {
    if (e.kind === "style") {
      if (!e.styleId) throw new Error("样式修改须给 styleId");
      const styleFields = [
        e.name, e.basedOn, e.bold, e.italic, e.fontSizeHalfPoints, e.color,
        e.fontAscii, e.fontHAnsi, e.fontEastAsia, e.fontCs, e.underline,
        e.strike, e.doubleStrike, e.vertAlign, e.charSpacing,
        e.caps, e.smallCaps, e.outline, e.shadow, e.emboss, e.imprint,
        e.highlight, e.textEffect,
        e.keepNext, e.keepLines, e.pageBreakBefore, e.widowControl,
        e.vanish, e.webHidden, e.rtl, e.lang, e.langEastAsia, e.langBidi,
        e.eastAsianCombine, e.eastAsianCombineBrackets, e.eastAsianVert,
        e.charScalePercent, e.positionHalfPoints, e.emphasis,
        e.kernHalfPoints, e.ligatures, e.numForm, e.numSpacing, e.contextualAlternates,
        e.stylisticSets, e.noProof, e.specVanish, e.fitTextTwips,
        e.boldCs, e.italicCs, e.fontSizeCsHalfPoints, e.complexScript, e.oMath,
        e.runStyle, e.charBorderStyle, e.charBorderSizeEighths,
        e.charBorderColor, e.charBorderSpace, e.charShadingFill,
        e.suppressLineNumbers, e.framePr, e.numPr, e.sectPr,
        e.paragraphStyle, e.divId, e.cnfStyle, e.charSnapToGrid,
        e.tblPr, e.tcPr, e.trPr, e.tblStylePr,
        e.autoSpaceDE, e.autoSpaceDN, e.kinsoku, e.overflowPunct, e.topLinePunct,
        e.snapToGrid, e.adjustRightInd, e.suppressAutoHyphens, e.wordWrap,
        e.contextualSpacing, e.mirrorIndents, e.suppressOverlap,
        e.textAlignment, e.tabStops,
        e.outlineLevel, e.bidi,
        e.shadingFill, e.borderStyle, e.borderSizeEighths, e.borderColor, e.borderSpace,
        e.alignment, e.spacingBeforeTwips, e.spacingAfterTwips,
        e.lineSpacing, e.lineRule,
        e.indentLeftTwips, e.indentRightTwips, e.indentFirstLineTwips, e.indentHangingTwips,
      ];
      if (styleFields.every((v) => v === undefined)) {
        throw new Error(`样式 ${e.styleId} 没有要改的字段（name/basedOn/属性）`);
      }
      if (e.name !== undefined && (!e.name.trim() || e.name.length > 255)) {
        throw new Error("样式名须为非空字符串（不超过 255 字）");
      }
      checkRPrFields(e);
      if (e.framePr !== undefined && e.framePr !== null) checkFramePr(e.framePr);
      if (e.numPr !== undefined && e.numPr !== null) checkNumPr(e.numPr);
      if (e.sectPr !== undefined && e.sectPr !== null) checkSectPr(e.sectPr);
      if (e.tblPr !== undefined && e.tblPr !== null) checkTblPr(e.tblPr);
      if (e.tcPr !== undefined && e.tcPr !== null) checkTcPr(e.tcPr);
      if (e.trPr !== undefined && e.trPr !== null) checkTrPr(e.trPr);
      if (e.tblStylePr !== undefined) checkTblStylePr(e.tblStylePr);
      if (e.paragraphStyle !== undefined && e.paragraphStyle !== null
        && (!e.paragraphStyle.trim() || e.paragraphStyle.length > 255
          || /[\u0000-\u001f\u007f]/.test(e.paragraphStyle))) {
        throw new Error("段落样式 paragraphStyle 不合法（应为非空 styleId，不超过 255 字）");
      }
      if (e.divId !== undefined && e.divId !== null
        && (!Number.isInteger(e.divId) || e.divId < 0 || e.divId > 2147483647)) {
        throw new Error(`网页块标识 divId 不合法：${e.divId}（应为 0..2147483647 整数）`);
      }
      if (e.cnfStyle !== undefined && e.cnfStyle !== null && !/^[01]{12}$/.test(e.cnfStyle)) {
        throw new Error(`条件格式 cnfStyle 不合法：${e.cnfStyle}（应为 12 位 0/1 位掩码）`);
      }
      if (e.alignment !== undefined && e.alignment !== null
        && !["left", "center", "right", "both", "distribute", "start", "end"].includes(e.alignment)) {
        throw new Error(`段落对齐 alignment 不合法：${e.alignment}`);
      }
      checkTwips("spacingBeforeTwips", e.spacingBeforeTwips, 0);
      checkTwips("spacingAfterTwips", e.spacingAfterTwips, 0);
      if (e.lineSpacing !== undefined && e.lineSpacing !== null
        && (!Number.isInteger(e.lineSpacing) || e.lineSpacing < 0 || e.lineSpacing > 31680)) {
        throw new Error(`行距 lineSpacing 不合法：${e.lineSpacing}（应为 0..31680 整数，auto 时 240=单倍）`);
      }
      if (e.lineRule !== undefined && e.lineRule !== null
        && !["auto", "exact", "atLeast"].includes(e.lineRule)) {
        throw new Error(`行距规则 lineRule 不合法：${e.lineRule}（应为 auto/exact/atLeast）`);
      }
      if (e.shadingFill !== undefined && e.shadingFill !== null
        && e.shadingFill !== "auto" && !/^[0-9A-Fa-f]{6}$/.test(e.shadingFill)) {
        throw new Error(`底纹 shadingFill 不合法：${e.shadingFill}（应为 RRGGBB 或 auto）`);
      }
      if (e.borderStyle !== undefined && e.borderStyle !== null
        && !BORDER_STYLE_VALUES.includes(e.borderStyle)) {
        throw new Error(`边框样式 borderStyle 不合法：${e.borderStyle}`);
      }
      if (e.borderSizeEighths !== undefined && e.borderSizeEighths !== null
        && (!Number.isInteger(e.borderSizeEighths) || e.borderSizeEighths < 0 || e.borderSizeEighths > 96)) {
        throw new Error(`边框粗细 borderSizeEighths 不合法：${e.borderSizeEighths}（应为 0..96 整数，1/8 磅）`);
      }
      if (e.borderColor !== undefined && e.borderColor !== null
        && e.borderColor !== "auto" && !/^[0-9A-Fa-f]{6}$/.test(e.borderColor)) {
        throw new Error(`边框颜色 borderColor 不合法：${e.borderColor}（应为 RRGGBB 或 auto）`);
      }
      if (e.borderSpace !== undefined && e.borderSpace !== null
        && (!Number.isInteger(e.borderSpace) || e.borderSpace < 0 || e.borderSpace > 31)) {
        throw new Error(`边框距离 borderSpace 不合法：${e.borderSpace}（应为 0..31 整数磅）`);
      }
      if (e.outlineLevel !== undefined && e.outlineLevel !== null
        && (!Number.isInteger(e.outlineLevel) || e.outlineLevel < 0 || e.outlineLevel > 9)) {
        throw new Error(`大纲级别 outlineLevel 不合法：${e.outlineLevel}（应为 0..9 整数）`);
      }
      if (e.textAlignment !== undefined && e.textAlignment !== null
        && !TEXT_ALIGNMENT_VALUES.includes(e.textAlignment)) {
        throw new Error(`段落文本对齐 textAlignment 不合法：${e.textAlignment}（应为 auto/top/center/baseline/bottom）`);
      }
      if (e.tabStops !== undefined && e.tabStops !== null) {
        if (!Array.isArray(e.tabStops) || e.tabStops.length > 64) {
          throw new Error("制表位 tabStops 不合法（应为不超过 64 项的数组）");
        }
        const seenPos = new Set<number>();
        for (const t of e.tabStops) {
          if (!t || !TAB_STOP_VALUES.includes(t.val)) {
            throw new Error(`制表位 tabStops 对齐不合法：${t?.val}（应为 ${TAB_STOP_VALUES.join("/")}）`);
          }
          if (!Number.isInteger(t.posTwips) || t.posTwips < -31680 || t.posTwips > 31680) {
            throw new Error(`制表位 tabStops 位置不合法：${t.posTwips}（应为 -31680..31680 整数 twips）`);
          }
          if (seenPos.has(t.posTwips)) {
            throw new Error(`制表位 tabStops 位置重复：${t.posTwips}`);
          }
          seenPos.add(t.posTwips);
          if (t.leader !== undefined && t.leader !== null && !TAB_LEADER_VALUES.includes(t.leader)) {
            throw new Error(`制表位 tabStops 前导符不合法：${t.leader}（应为 ${TAB_LEADER_VALUES.join("/")}）`);
          }
        }
      }
      checkTwips("indentLeftTwips", e.indentLeftTwips, -31680);
      checkTwips("indentRightTwips", e.indentRightTwips, -31680);
      checkTwips("indentFirstLineTwips", e.indentFirstLineTwips, 0);
      checkTwips("indentHangingTwips", e.indentHangingTwips, 0);
      if (e.indentFirstLineTwips != null && e.indentHangingTwips != null) {
        throw new Error("首行缩进与悬挂缩进互斥，不能同时给");
      }
      const parts = docxAuxParts(entries, "styles");
      if (parts.length === 0) throw new Error("DOCX 没有样式表部件（word/styles.xml），无可修改");
      const hits: { part: string; span: XmlElementSpan }[] = [];
      for (const part of parts) {
        for (const span of findXmlElements(partXml(part), "style")) {
          if (wAttr(span.attrs, "styleId") === e.styleId) hits.push({ part, span });
        }
      }
      if (hits.length === 0) throw new Error(`样式不存在：${e.styleId}（不新增样式定义）`);
      if (hits.length > 1) throw new Error(`样式 ${e.styleId} 有 ${hits.length} 处定义，拒绝猜改哪一处`);
      if (e.basedOn !== undefined && e.basedOn !== null) {
        if (e.basedOn === e.styleId) throw new Error(`样式 ${e.styleId} 的 basedOn 不能是自己`);
        const styles = docxStyles(currentEntries());
        const byId = new Map(styles.map((s) => [s.styleId, s]));
        if (!byId.has(e.basedOn)) throw new Error(`basedOn 样式不存在：${e.basedOn}`);
        // 沿 basedOn 链走，回到自己即成环。
        let cur: string | null = e.basedOn;
        const seen = new Set<string>();
        while (cur !== null && !seen.has(cur)) {
          if (cur === e.styleId) throw new Error(`样式 ${e.styleId} 的 basedOn 会成环（经 ${e.basedOn}）`);
          seen.add(cur);
          cur = byId.get(cur)?.basedOn ?? null;
        }
      }
      const { part, span } = hits[0] as { part: string; span: XmlElementSpan };
      // 条件样式段切出单独改（第 191 批）：样式级子段编辑只动
      // tblStylePr 之前的部分，避免误改条件段内同名 pPr/rPr/
      // tblPr/trPr/tcPr；最后拼回。
      const condAt = span.inner.indexOf("<w:tblStylePr");
      let inner = condAt === -1 ? span.inner : span.inner.slice(0, condAt);
      let condTail = condAt === -1 ? "" : span.inner.slice(condAt);
      if (e.name !== undefined) inner = setWValChild(inner, "name", e.name, []);
      if (e.basedOn !== undefined) inner = setWValChild(inner, "basedOn", e.basedOn, ["name", "aliases"]);
      if (hasRPrFields(e)) {
        inner = editWContainer(inner, "rPr", [...STYLE_PPR_AFTER, "pPr"], (rPr) => applyRPrFields(rPr, e));
      }
      if (e.alignment !== undefined || e.spacingBeforeTwips !== undefined
        || e.spacingAfterTwips !== undefined || e.lineSpacing !== undefined
        || e.lineRule !== undefined || e.indentLeftTwips !== undefined
        || e.indentRightTwips !== undefined || e.indentFirstLineTwips !== undefined
        || e.indentHangingTwips !== undefined || e.shadingFill !== undefined
        || e.borderStyle !== undefined || e.borderSizeEighths !== undefined
        || e.borderColor !== undefined || e.borderSpace !== undefined
        || e.keepNext !== undefined || e.keepLines !== undefined
        || e.pageBreakBefore !== undefined || e.widowControl !== undefined
        || e.outlineLevel !== undefined || e.bidi !== undefined
        || e.autoSpaceDE !== undefined || e.autoSpaceDN !== undefined
        || e.kinsoku !== undefined || e.overflowPunct !== undefined
        || e.topLinePunct !== undefined
        || e.snapToGrid !== undefined || e.adjustRightInd !== undefined
        || e.suppressAutoHyphens !== undefined || e.wordWrap !== undefined
        || e.contextualSpacing !== undefined || e.mirrorIndents !== undefined
        || e.suppressOverlap !== undefined
        || e.suppressLineNumbers !== undefined || e.framePr !== undefined
        || e.numPr !== undefined || e.sectPr !== undefined
        || e.paragraphStyle !== undefined || e.divId !== undefined
        || e.cnfStyle !== undefined
        || e.textAlignment !== undefined || e.tabStops !== undefined) {
        inner = editWContainer(inner, "pPr", STYLE_PPR_AFTER, (pPr) => {
          let cur = pPr;
          if (e.paragraphStyle !== undefined) {
            cur = setWChild(cur, "pStyle",
              e.paragraphStyle === null ? null : `<w:pStyle w:val="${esc(e.paragraphStyle)}"/>`, []);
          }
          const keepField = (tag: string, v: boolean | null | undefined, after: string[]): void => {
            if (v === undefined) return;
            cur = setWChild(cur, tag,
              v === null ? null : v ? `<w:${tag}/>` : `<w:${tag} w:val="0"/>`, after);
          };
          keepField("keepNext", e.keepNext, ["pStyle"]);
          keepField("keepLines", e.keepLines, ["pStyle", "keepNext"]);
          keepField("pageBreakBefore", e.pageBreakBefore, ["pStyle", "keepNext", "keepLines"]);
          keepField("widowControl", e.widowControl,
            ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr"]);
          keepField("suppressLineNumbers", e.suppressLineNumbers,
            ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr"]);
          if (e.framePr !== undefined) {
            const FRAME_AFTER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore"];
            if (e.framePr === null) {
              cur = setWChild(cur, "framePr", null, FRAME_AFTER);
            } else {
              const f = e.framePr;
              const attr = (name: string, v: string | number | boolean | null | undefined): void => {
                if (v === undefined) return;
                cur = setWAttrChild(cur, "framePr", name,
                  v === null ? null : typeof v === "boolean" ? (v ? "1" : "0") : String(v),
                  FRAME_AFTER);
              };
              attr("dropCap", f.dropCap);
              attr("lines", f.lines);
              attr("wrap", f.wrap);
              attr("vAnchor", f.vAnchor);
              attr("hAnchor", f.hAnchor);
              attr("x", f.xTwips);
              attr("y", f.yTwips);
              attr("xAlign", f.xAlign);
              attr("yAlign", f.yAlign);
              attr("w", f.widthTwips);
              attr("h", f.heightTwips);
              attr("hRule", f.heightRule);
              attr("hSpace", f.hSpaceTwips);
              attr("vSpace", f.vSpaceTwips);
              attr("anchorLock", f.anchorLock);
            }
          }
          if (e.numPr !== undefined) {
            const NUMPR_AFTER = ["pStyle", "keepNext", "keepLines",
              "pageBreakBefore", "framePr", "widowControl"];
            if (e.numPr === null) {
              cur = setWChild(cur, "numPr", null, NUMPR_AFTER);
            } else {
              const n = e.numPr;
              cur = editWContainer(cur, "numPr", NUMPR_AFTER, (numPr) => {
                let c = numPr;
                if (n.ilvl !== undefined) {
                  c = setWValChild(c, "ilvl", n.ilvl === null ? null : String(n.ilvl), []);
                }
                if (n.numId !== undefined) {
                  c = setWValChild(c, "numId", n.numId === null ? null : String(n.numId), ["ilvl"]);
                }
                return c;
              });
              if ((wChildInner(cur, "numPr") ?? "") === "") {
                cur = setWChild(cur, "numPr", null, NUMPR_AFTER);
              }
            }
          }
          if (e.sectPr !== undefined) {
            const SECT_AFTER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore",
              "framePr", "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd",
              "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap", "overflowPunct",
              "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd",
              "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents",
              "suppressOverlap", "jc", "textAlignment", "textboxTightWrap",
              "outlineLvl", "divId", "cnfStyle", "rPr"];
            if (e.sectPr === null) {
              cur = setWChild(cur, "sectPr", null, SECT_AFTER);
            } else {
              const sp = e.sectPr;
              cur = editWContainer(cur, "sectPr", SECT_AFTER, (sectPr) => {
                let c = sectPr;
                if (sp.type !== undefined) {
                  c = setWValChild(c, "type", sp.type,
                    ["headerReference", "footerReference", "footnotePr", "endnotePr"]);
                }
                const attr = (tag: string, name: string,
                  v: string | number | null | undefined, after: string[]): void => {
                  if (v !== undefined) {
                    c = setWAttrChild(c, tag, name, v === null ? null : String(v), after);
                  }
                };
                const PGSZ_AFTER = ["headerReference", "footerReference",
                  "footnotePr", "endnotePr", "type"];
                attr("pgSz", "w", sp.pageWidthTwips, PGSZ_AFTER);
                attr("pgSz", "h", sp.pageHeightTwips, PGSZ_AFTER);
                attr("pgSz", "orient", sp.orient, PGSZ_AFTER);
                const PGMAR_AFTER = [...PGSZ_AFTER, "pgSz"];
                attr("pgMar", "top", sp.marginTopTwips, PGMAR_AFTER);
                attr("pgMar", "right", sp.marginRightTwips, PGMAR_AFTER);
                attr("pgMar", "bottom", sp.marginBottomTwips, PGMAR_AFTER);
                attr("pgMar", "left", sp.marginLeftTwips, PGMAR_AFTER);
                attr("pgMar", "header", sp.marginHeaderTwips, PGMAR_AFTER);
                attr("pgMar", "footer", sp.marginFooterTwips, PGMAR_AFTER);
                attr("pgMar", "gutter", sp.marginGutterTwips, PGMAR_AFTER);
                const COLS_AFTER = [...PGMAR_AFTER, "pgMar", "paperSrc",
                  "pgBorders", "lnNumType", "pgNumType"];
                attr("cols", "num", sp.colsNum, COLS_AFTER);
                attr("cols", "space", sp.colsSpaceTwips, COLS_AFTER);
                if (sp.titlePg !== undefined) {
                  c = setWChild(c, "titlePg",
                    sp.titlePg === null ? null
                      : sp.titlePg ? "<w:titlePg/>" : `<w:titlePg w:val="0"/>`,
                    [...COLS_AFTER, "cols", "formProt", "vAlign", "noEndnote"]);
                }
                return c;
              });
              if ((wChildInner(cur, "sectPr") ?? "") === "") {
                cur = setWChild(cur, "sectPr", null, SECT_AFTER);
              }
            }
          }
          const PPR_EA_AFTER = [...PPR_TABS_AFTER, "tabs", "suppressAutoHyphens"];
          keepField("suppressAutoHyphens", e.suppressAutoHyphens, [...PPR_TABS_AFTER, "tabs"]);
          keepField("kinsoku", e.kinsoku, PPR_EA_AFTER);
          keepField("wordWrap", e.wordWrap, [...PPR_EA_AFTER, "kinsoku"]);
          keepField("overflowPunct", e.overflowPunct, [...PPR_EA_AFTER, "kinsoku", "wordWrap"]);
          keepField("topLinePunct", e.topLinePunct,
            [...PPR_EA_AFTER, "kinsoku", "wordWrap", "overflowPunct"]);
          keepField("autoSpaceDE", e.autoSpaceDE,
            [...PPR_EA_AFTER, "kinsoku", "wordWrap", "overflowPunct", "topLinePunct"]);
          keepField("autoSpaceDN", e.autoSpaceDN,
            [...PPR_EA_AFTER, "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE"]);
          const PPR_GRID_AFTER = [...PPR_EA_AFTER, "kinsoku", "wordWrap", "overflowPunct",
            "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi"];
          keepField("adjustRightInd", e.adjustRightInd, PPR_GRID_AFTER);
          keepField("snapToGrid", e.snapToGrid, [...PPR_GRID_AFTER, "adjustRightInd"]);
          if (e.spacingBeforeTwips !== undefined) {
            cur = setWAttrChild(cur, "spacing", "before",
              e.spacingBeforeTwips === null ? null : String(e.spacingBeforeTwips), PPR_SPACING_AFTER);
          }
          if (e.spacingAfterTwips !== undefined) {
            cur = setWAttrChild(cur, "spacing", "after",
              e.spacingAfterTwips === null ? null : String(e.spacingAfterTwips), PPR_SPACING_AFTER);
          }
          if (e.lineSpacing !== undefined) {
            cur = setWAttrChild(cur, "spacing", "line",
              e.lineSpacing === null ? null : String(e.lineSpacing), PPR_SPACING_AFTER);
          }
          if (e.lineRule !== undefined) {
            cur = setWAttrChild(cur, "spacing", "lineRule", e.lineRule, PPR_SPACING_AFTER);
          }
          const ind = (attr: string, v: number | null | undefined): void => {
            if (v !== undefined) cur = setWAttrChild(cur, "ind", attr, v === null ? null : String(v), PPR_IND_AFTER);
          };
          ind("left", e.indentLeftTwips);
          ind("right", e.indentRightTwips);
          if (e.indentFirstLineTwips !== undefined) {
            ind("firstLine", e.indentFirstLineTwips);
            if (e.indentFirstLineTwips !== null) ind("hanging", null);
          }
          if (e.indentHangingTwips !== undefined) {
            ind("hanging", e.indentHangingTwips);
            if (e.indentHangingTwips !== null) ind("firstLine", null);
          }
          const PPR_CTX_AFTER = [...PPR_IND_AFTER, "ind"];
          keepField("contextualSpacing", e.contextualSpacing, PPR_CTX_AFTER);
          keepField("mirrorIndents", e.mirrorIndents, [...PPR_CTX_AFTER, "contextualSpacing"]);
          keepField("suppressOverlap", e.suppressOverlap,
            [...PPR_CTX_AFTER, "contextualSpacing", "mirrorIndents"]);
          if (e.borderStyle !== undefined || e.borderSizeEighths !== undefined
            || e.borderColor !== undefined || e.borderSpace !== undefined) {
            const PBDR_AFTER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore",
              "framePr", "widowControl", "numPr", "suppressLineNumbers"];
            cur = editWContainer(cur, "pBdr", PBDR_AFTER, (pBdr) => {
              const sides = ["top", "left", "bottom", "right"] as const;
              const rebuilt: string[] = [];
              for (const side of sides) {
                const attrs = new Map<string, string>();
                const m = new RegExp(`<w:${side}\\b([^>]*?)/>`).exec(pBdr);
                if (m) {
                  for (const am of (m[1] as string).matchAll(/\bw:([A-Za-z]+)="([^"]*)"/g)) {
                    attrs.set(am[1] as string, am[2] as string);
                  }
                }
                const set = (attr: string, v: string | number | null | undefined): void => {
                  if (v === undefined) return;
                  if (v === null) attrs.delete(attr);
                  else attrs.set(attr, String(v));
                };
                set("val", e.borderStyle);
                set("sz", e.borderSizeEighths);
                set("space", e.borderSpace);
                set("color", e.borderColor);
                if (attrs.size > 0) {
                  rebuilt.push(`<w:${side} ${[...attrs].map(([k, v]) => `w:${k}="${esc(v)}"`).join(" ")}/>`);
                }
              }
              // insideH/insideV/bar 等未点名子元素原样保留在四边之后。
              const rest = sides.reduce(
                (acc, side) => acc.replace(new RegExp(`<w:${side}\\b[^>]*?/>`), ""), pBdr);
              return rebuilt.join("") + rest;
            });
            if ((wChildInner(cur, "pBdr") ?? "") === "") {
              cur = setWChild(cur, "pBdr", null, []);
            }
          }
          if (e.shadingFill !== undefined) {
            const SHD_AFTER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore",
              "framePr", "widowControl", "numPr", "suppressLineNumbers", "pBdr"];
            if (e.shadingFill === null) {
              cur = setWChild(cur, "shd", null, SHD_AFTER);
            } else {
              cur = setWAttrChild(cur, "shd", "val", "clear", SHD_AFTER);
              cur = setWAttrChild(cur, "shd", "color", "auto", SHD_AFTER);
              cur = setWAttrChild(cur, "shd", "fill", e.shadingFill, SHD_AFTER);
            }
          }
          if (e.alignment !== undefined) {
            cur = setWChild(cur, "jc",
              e.alignment === null ? null : `<w:jc w:val="${esc(e.alignment)}"/>`, PPR_JC_AFTER);
          }
          if (e.bidi !== undefined) {
            cur = setWChild(cur, "bidi",
              e.bidi === null ? null : e.bidi ? "<w:bidi/>" : `<w:bidi w:val="0"/>`,
              [...PPR_TABS_AFTER, "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
                "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN"]);
          }
          if (e.tabStops !== undefined) {
            if (e.tabStops === null || e.tabStops.length === 0) {
              cur = setWChild(cur, "tabs", null, PPR_TABS_AFTER);
            } else {
              const stops = [...e.tabStops].sort((a, b) => a.posTwips - b.posTwips)
                .map((t) => `<w:tab w:val="${esc(t.val)}"${t.leader ? ` w:leader="${esc(t.leader)}"` : ""} w:pos="${t.posTwips}"/>`)
                .join("");
              cur = setWChild(cur, "tabs", `<w:tabs>${stops}</w:tabs>`, PPR_TABS_AFTER);
            }
          }
          if (e.textAlignment !== undefined) {
            cur = setWChild(cur, "textAlignment",
              e.textAlignment === null ? null : `<w:textAlignment w:val="${esc(e.textAlignment)}"/>`,
              [...PPR_JC_AFTER, "jc"]);
          }
          if (e.outlineLevel !== undefined) {
            cur = setWChild(cur, "outlineLvl",
              e.outlineLevel === null ? null : `<w:outlineLvl w:val="${e.outlineLevel}"/>`,
              [...PPR_JC_AFTER, "jc", "textAlignment", "textboxTightWrap"]);
          }
          const PPR_DIV_AFTER = [...PPR_JC_AFTER, "jc", "textAlignment",
            "textboxTightWrap", "outlineLvl"];
          if (e.divId !== undefined) {
            cur = setWChild(cur, "divId",
              e.divId === null ? null : `<w:divId w:val="${e.divId}"/>`, PPR_DIV_AFTER);
          }
          if (e.cnfStyle !== undefined) {
            cur = setWChild(cur, "cnfStyle",
              e.cnfStyle === null ? null : `<w:cnfStyle w:val="${esc(e.cnfStyle)}"/>`,
              [...PPR_DIV_AFTER, "divId"]);
          }
          return cur;
        });
      }
      if (e.tblPr !== undefined) {
        inner = applyTableSection(inner, "tblPr",
          [...STYLE_PPR_AFTER, "pPr", "rPr"], e.tblPr, applyTblPrInner);
      }
      if (e.trPr !== undefined) {
        inner = applyTableSection(inner, "trPr",
          [...STYLE_PPR_AFTER, "pPr", "rPr", "tblPr"], e.trPr, applyTrPrInner);
      }
      if (e.tcPr !== undefined) {
        inner = applyTableSection(inner, "tcPr",
          [...STYLE_PPR_AFTER, "pPr", "rPr", "tblPr", "trPr"], e.tcPr, applyTcPrInner);
      }
      if (e.tblStylePr !== undefined) {
        condTail = applyTblStylePr(condTail, e.tblStylePr);
      }
      inner += condTail;
      const stylePartXml = replaceXmlElement(partXml(part), "style", span, inner);
      xmlByPart.set(part, writesW14(e) ? ensureW14Namespace(stylePartXml) : stylePartXml);
      const propDetail = [
        ...rPrDetailParts(e),
        e.alignment !== undefined ? `jc=${e.alignment}` : "",
        e.spacingBeforeTwips !== undefined ? `spacingBefore=${e.spacingBeforeTwips}` : "",
        e.spacingAfterTwips !== undefined ? `spacingAfter=${e.spacingAfterTwips}` : "",
        e.lineSpacing !== undefined ? `line=${e.lineSpacing}` : "",
        e.lineRule !== undefined ? `lineRule=${e.lineRule}` : "",
        e.indentLeftTwips !== undefined ? `indentLeft=${e.indentLeftTwips}` : "",
        e.indentRightTwips !== undefined ? `indentRight=${e.indentRightTwips}` : "",
        e.indentFirstLineTwips !== undefined ? `firstLine=${e.indentFirstLineTwips}` : "",
        e.indentHangingTwips !== undefined ? `hanging=${e.indentHangingTwips}` : "",
        e.shadingFill !== undefined ? `shd=${e.shadingFill}` : "",
        e.borderStyle !== undefined ? `border=${e.borderStyle}` : "",
        e.borderSizeEighths !== undefined ? `borderSz=${e.borderSizeEighths}` : "",
        e.borderColor !== undefined ? `borderColor=${e.borderColor}` : "",
        e.borderSpace !== undefined ? `borderSpace=${e.borderSpace}` : "",
        e.keepNext !== undefined ? `keepNext=${e.keepNext}` : "",
        e.keepLines !== undefined ? `keepLines=${e.keepLines}` : "",
        e.pageBreakBefore !== undefined ? `pageBreakBefore=${e.pageBreakBefore}` : "",
        e.widowControl !== undefined ? `widowControl=${e.widowControl}` : "",
        e.textAlignment !== undefined ? `textAlignment=${e.textAlignment}` : "",
        e.tabStops !== undefined
          ? `tabStops=${e.tabStops === null || e.tabStops.length === 0 ? "（移除）" : e.tabStops.length}` : "",
        e.outlineLevel !== undefined ? `outlineLvl=${e.outlineLevel}` : "",
        e.bidi !== undefined ? `bidi=${e.bidi}` : "",
        e.autoSpaceDE !== undefined ? `autoSpaceDE=${e.autoSpaceDE}` : "",
        e.autoSpaceDN !== undefined ? `autoSpaceDN=${e.autoSpaceDN}` : "",
        e.kinsoku !== undefined ? `kinsoku=${e.kinsoku}` : "",
        e.overflowPunct !== undefined ? `overflowPunct=${e.overflowPunct}` : "",
        e.topLinePunct !== undefined ? `topLinePunct=${e.topLinePunct}` : "",
        e.snapToGrid !== undefined ? `snapToGrid=${e.snapToGrid}` : "",
        e.adjustRightInd !== undefined ? `adjustRightInd=${e.adjustRightInd}` : "",
        e.suppressAutoHyphens !== undefined ? `suppressAutoHyphens=${e.suppressAutoHyphens}` : "",
        e.wordWrap !== undefined ? `wordWrap=${e.wordWrap}` : "",
        e.contextualSpacing !== undefined ? `contextualSpacing=${e.contextualSpacing}` : "",
        e.mirrorIndents !== undefined ? `mirrorIndents=${e.mirrorIndents}` : "",
        e.suppressOverlap !== undefined ? `suppressOverlap=${e.suppressOverlap}` : "",
        e.suppressLineNumbers !== undefined ? `suppressLineNumbers=${e.suppressLineNumbers}` : "",
        e.framePr !== undefined ? `framePr=${e.framePr === null ? "（移除）" : Object.keys(e.framePr).length}` : "",
        e.numPr !== undefined ? `numPr=${e.numPr === null ? "（移除）" : Object.keys(e.numPr).length}` : "",
        e.sectPr !== undefined ? `sectPr=${e.sectPr === null ? "（移除）" : Object.keys(e.sectPr).length}` : "",
        e.paragraphStyle !== undefined ? `pStyle=${e.paragraphStyle}` : "",
        e.divId !== undefined ? `divId=${e.divId}` : "",
        e.cnfStyle !== undefined ? `cnfStyle=${e.cnfStyle}` : "",
        e.tblPr !== undefined ? `tblPr=${e.tblPr === null ? "（移除）" : Object.keys(e.tblPr).length}` : "",
        e.tcPr !== undefined ? `tcPr=${e.tcPr === null ? "（移除）" : Object.keys(e.tcPr).length}` : "",
        e.trPr !== undefined ? `trPr=${e.trPr === null ? "（移除）" : Object.keys(e.trPr).length}` : "",
        e.tblStylePr !== undefined
          ? `tblStylePr:${e.tblStylePr.type}${e.tblStylePr.remove ? "=（移除）" : ""}` : "",
      ].filter(Boolean).join(" ");
      applied.push({
        kind: "docx-definition",
        detail: `样式 ${e.styleId}${e.name !== undefined ? ` 改名「${e.name}」` : ""}`
          + `${e.basedOn !== undefined ? ` basedOn ${e.basedOn === null ? "（移除）" : e.basedOn}` : ""}`
          + `${propDetail ? ` ${propDetail}` : ""}`,
        count: 1,
      });
    } else if (e.kind === "numbering-level") {
      if (!e.abstractNumId) throw new Error("编号级别修改须给 abstractNumId");
      if (!Number.isInteger(e.ilvl) || e.ilvl < 0 || e.ilvl > 8) {
        throw new Error(`编号级别 ilvl 不合法：${e.ilvl}（应为 0..8 整数）`);
      }
      if ([e.numFmt, e.lvlText, e.start, e.alignment, e.suffix,
        e.indentLeftTwips, e.indentHangingTwips, e.tabPosTwips].every((v) => v === undefined)
        && !hasRPrFields(e)) {
        throw new Error(`编号 ${e.abstractNumId} 第 ${e.ilvl} 级没有要改的字段（numFmt/lvlText/start/对齐缩进/字符属性）`);
      }
      checkRPrFields(e);
      if (e.alignment !== undefined && e.alignment !== null
        && !["left", "center", "right"].includes(e.alignment)) {
        throw new Error(`编号对齐 alignment 不合法：${e.alignment}（应为 left/center/right）`);
      }
      if (e.suffix !== undefined && e.suffix !== null
        && !["tab", "space", "nothing"].includes(e.suffix)) {
        throw new Error(`编号跟随 suffix 不合法：${e.suffix}（应为 tab/space/nothing）`);
      }
      checkTwips("indentLeftTwips", e.indentLeftTwips, -31680);
      checkTwips("indentHangingTwips", e.indentHangingTwips, 0);
      checkTwips("tabPosTwips", e.tabPosTwips, 0);
      if (e.numFmt !== undefined && !/^[A-Za-z][A-Za-z0-9]*$/.test(e.numFmt)) {
        throw new Error(`编号格式 numFmt 不合法：${e.numFmt}`);
      }
      if (e.lvlText !== undefined && e.lvlText.length > 64) {
        throw new Error("编号级别文本 lvlText 不超过 64 字");
      }
      if (e.start !== undefined && (!Number.isInteger(e.start) || e.start < 0 || e.start > 999999)) {
        throw new Error(`编号起始值 start 不合法：${e.start}`);
      }
      const parts = docxAuxParts(entries, "numbering");
      if (parts.length === 0) throw new Error("DOCX 没有编号部件（word/numbering.xml），无可修改");
      const hits: { part: string; abs: XmlElementSpan; lvl: XmlElementSpan }[] = [];
      let abstractSeen = 0;
      for (const part of parts) {
        for (const abs of findXmlElements(partXml(part), "abstractNum")) {
          if (wAttr(abs.attrs, "abstractNumId") !== e.abstractNumId) continue;
          abstractSeen++;
          for (const lvl of findXmlElements(abs.inner, "lvl")) {
            if (wAttr(lvl.attrs, "ilvl") === String(e.ilvl)) hits.push({ part, abs, lvl });
          }
        }
      }
      if (abstractSeen === 0) throw new Error(`编号定义不存在：abstractNum ${e.abstractNumId}（不新增定义）`);
      if (hits.length === 0) throw new Error(`编号 ${e.abstractNumId} 没有第 ${e.ilvl} 级（w:lvl），不新增级别`);
      if (hits.length > 1) throw new Error(`编号 ${e.abstractNumId} 第 ${e.ilvl} 级有 ${hits.length} 处定义，拒绝猜改哪一处`);
      const { part, abs, lvl } = hits[0] as { part: string; abs: XmlElementSpan; lvl: XmlElementSpan };
      let inner = lvl.inner;
      if (e.start !== undefined) inner = setWValChild(inner, "start", String(e.start), []);
      if (e.numFmt !== undefined) inner = setWValChild(inner, "numFmt", e.numFmt, ["start"]);
      if (e.suffix !== undefined) {
        inner = setWValChild(inner, "suff", e.suffix, ["start", "numFmt", "lvlRestart", "pStyle", "isLgl"]);
      }
      if (e.lvlText !== undefined) {
        inner = setWValChild(inner, "lvlText", e.lvlText, ["start", "numFmt", "lvlRestart", "pStyle", "isLgl", "suff"]);
      }
      if (e.alignment !== undefined) {
        inner = setWValChild(inner, "lvlJc", e.alignment,
          ["start", "numFmt", "lvlRestart", "pStyle", "isLgl", "suff", "lvlText", "lvlPicBulletId", "legacy"]);
      }
      if (e.indentLeftTwips !== undefined || e.indentHangingTwips !== undefined
        || e.tabPosTwips !== undefined) {
        inner = editWContainer(inner, "pPr", LVL_PPR_AFTER, (pPr) => {
          let cur = pPr;
          if (e.tabPosTwips !== undefined) {
            cur = editWContainer(cur, "tabs", PPR_TABS_AFTER, (tabs) => {
              const withoutNum = tabs.replace(/<w:tab\b[^>]*?\/>/g, (tagXml) =>
                /\bw:val="num"/.test(tagXml) ? "" : tagXml);
              return e.tabPosTwips === null
                ? withoutNum
                : `${withoutNum}<w:tab w:val="num" w:pos="${e.tabPosTwips}"/>`;
            });
            // num 制表位移除后 tabs 空了则整段移除，不留空容器。
            if (e.tabPosTwips === null && (wChildInner(cur, "tabs") ?? "") === "") {
              cur = setWChild(cur, "tabs", null, PPR_TABS_AFTER);
            }
          }
          if (e.indentLeftTwips !== undefined) {
            cur = setWAttrChild(cur, "ind", "left",
              e.indentLeftTwips === null ? null : String(e.indentLeftTwips), PPR_IND_AFTER);
          }
          if (e.indentHangingTwips !== undefined) {
            cur = setWAttrChild(cur, "ind", "hanging",
              e.indentHangingTwips === null ? null : String(e.indentHangingTwips), PPR_IND_AFTER);
            if (e.indentHangingTwips !== null) {
              cur = setWAttrChild(cur, "ind", "firstLine", null, PPR_IND_AFTER);
            }
          }
          return cur;
        });
      }
      if (hasRPrFields(e)) {
        inner = editWContainer(inner, "rPr", [...LVL_PPR_AFTER, "pPr"], (rPr) => applyRPrFields(rPr, e));
      }
      const absInner = replaceXmlElement(abs.inner, "lvl", lvl, inner);
      const numPartXml = replaceXmlElement(partXml(part), "abstractNum", abs, absInner);
      xmlByPart.set(part, writesW14(e) ? ensureW14Namespace(numPartXml) : numPartXml);
      applied.push({
        kind: "docx-definition",
        detail: `编号 ${e.abstractNumId} 第 ${e.ilvl} 级`
          + `${e.numFmt !== undefined ? ` numFmt=${e.numFmt}` : ""}`
          + `${e.lvlText !== undefined ? ` lvlText=「${e.lvlText}」` : ""}`
          + `${e.start !== undefined ? ` start=${e.start}` : ""}`
          + `${e.alignment !== undefined ? ` lvlJc=${e.alignment}` : ""}`
          + `${e.suffix !== undefined ? ` suff=${e.suffix}` : ""}`
          + `${e.indentLeftTwips !== undefined ? ` indentLeft=${e.indentLeftTwips}` : ""}`
          + `${e.indentHangingTwips !== undefined ? ` hanging=${e.indentHangingTwips}` : ""}`
          + `${e.tabPosTwips !== undefined ? ` tabPos=${e.tabPosTwips}` : ""}`
          + `${rPrDetailParts(e).length ? ` ${rPrDetailParts(e).join(" ")}` : ""}`,
        count: 1,
      });
    } else if (e.kind === "numbering-num") {
      if (!e.numId || !e.abstractNumId) throw new Error("编号实例重映射须给 numId 与 abstractNumId");
      const parts = docxAuxParts(entries, "numbering");
      if (parts.length === 0) throw new Error("DOCX 没有编号部件（word/numbering.xml），无可修改");
      const numbering = docxNumbering(currentEntries());
      if (!numbering.some((n) => n.kind === "abstract" && n.id === e.abstractNumId)) {
        throw new Error(`编号定义不存在：abstractNum ${e.abstractNumId}（不新增定义）`);
      }
      const hits: { part: string; span: XmlElementSpan }[] = [];
      for (const part of parts) {
        for (const span of findXmlElements(partXml(part), "num")) {
          if (wAttr(span.attrs, "numId") === e.numId) hits.push({ part, span });
        }
      }
      if (hits.length === 0) throw new Error(`编号实例不存在：num ${e.numId}（不新增实例）`);
      if (hits.length > 1) throw new Error(`编号实例 ${e.numId} 有 ${hits.length} 处定义，拒绝猜改哪一处`);
      const { part, span } = hits[0] as { part: string; span: XmlElementSpan };
      const inner = setWValChild(span.inner, "abstractNumId", e.abstractNumId, []);
      xmlByPart.set(part, replaceXmlElement(partXml(part), "num", span, inner));
      applied.push({
        kind: "docx-definition",
        detail: `编号实例 ${e.numId} 重映射到 abstractNum ${e.abstractNumId}`,
        count: 1,
      });
    } else {
      throw new Error(`DOCX 定义修改 kind 不合法：${String((e as { kind: unknown }).kind)}`);
    }
  }
  return { format: "docx", buffer: createZip(currentEntries()), applied };
}

export type OfficeEdit =
  | { kind: "chart-data"; edits: ChartDataEdit[] }
  | { kind: "docx-replace"; replaces: DocxReplace[] }
  | { kind: "docx-revisions"; mode: "accept" | "reject"; author?: string }
  | { kind: "docx-definitions"; edits: DocxDefinitionEdit[] }
  | { kind: "xlsx-cells"; edits: XlsxCellEdit[] }
  | { kind: "pptx-replace"; replaces: PptxReplace[] };

export interface OfficeEditFileResult {
  format: OfficeEditFormat;
  out: string;
  bytes: number;
  /** 原件 sha256 前 12 位（改前改后一致才算通过）。 */
  sourceHash: string;
  outHash: string;
  applied: OfficeEditApplied[];
  /** 重读新文件复核：改动落地。 */
  verified: true;
}

function hash12(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 12);
}

/** framePr 复核（第 187 批）：null 须整段不存在；逐属性核对
 *  点名字段（null 须该属性不存在），未点名属性不判。 */
function framePrMatches(
  want: DocxFramePr | null, got: Record<string, string> | null,
): boolean {
  if (want === null) return got === null;
  const pairs: [string, string | number | boolean | null | undefined][] = [
    ["dropCap", want.dropCap], ["lines", want.lines], ["wrap", want.wrap],
    ["vAnchor", want.vAnchor], ["hAnchor", want.hAnchor],
    ["x", want.xTwips], ["y", want.yTwips],
    ["xAlign", want.xAlign], ["yAlign", want.yAlign],
    ["w", want.widthTwips], ["h", want.heightTwips],
    ["hRule", want.heightRule], ["hSpace", want.hSpaceTwips],
    ["vSpace", want.vSpaceTwips], ["anchorLock", want.anchorLock],
  ];
  return pairs.every(([attr, v]) => v === undefined
    || (v === null ? got?.[attr] === undefined
      : got?.[attr] === (typeof v === "boolean" ? (v ? "1" : "0") : String(v))));
}

/** numPr/sectPr 复核（第 188 批）：null 须整段不存在；逐字段
 *  核对点名字段（null 须该字段不存在），未点名字段不判。 */
function numPrMatches(
  want: DocxNumPr | null, got: Record<string, string> | null,
): boolean {
  if (want === null) return got === null;
  return ([["ilvl", want.ilvl], ["numId", want.numId]] as const)
    .every(([k, v]) => v === undefined
      || (v === null ? got?.[k] === undefined : got?.[k] === String(v)));
}

function sectPrMatches(
  want: DocxSectPr | null, got: Record<string, string> | null,
): boolean {
  if (want === null) return got === null;
  const pairs: [string, string | number | boolean | null | undefined][] = [
    ["type", want.type], ["pageWidthTwips", want.pageWidthTwips],
    ["pageHeightTwips", want.pageHeightTwips], ["orient", want.orient],
    ["marginTopTwips", want.marginTopTwips],
    ["marginRightTwips", want.marginRightTwips],
    ["marginBottomTwips", want.marginBottomTwips],
    ["marginLeftTwips", want.marginLeftTwips],
    ["marginHeaderTwips", want.marginHeaderTwips],
    ["marginFooterTwips", want.marginFooterTwips],
    ["marginGutterTwips", want.marginGutterTwips],
    ["colsNum", want.colsNum], ["colsSpaceTwips", want.colsSpaceTwips],
    ["titlePg", want.titlePg],
  ];
  return pairs.every(([k, v]) => v === undefined
    || (v === null ? got?.[k] === undefined
      : got?.[k] === (typeof v === "boolean" ? (v ? "1" : "0") : String(v))));
}

/** tblPr/tcPr 复核（第 190 批）：null 须整段不存在；逐字段核对
 *  点名字段（null 须该字段不存在），未点名字段不判。 */
function tblTcPrMatches(
  want: DocxTblPr | DocxTcPr | DocxTrPr | null, got: Record<string, string> | null,
): boolean {
  if (want === null) return got === null;
  return Object.entries(want).every(([k, v]) => v === undefined
    || (v === null ? got?.[k] === undefined
      : got?.[k] === (typeof v === "boolean" ? (v ? "1" : "0") : String(v))));
}

/** tblStylePr 复核（第 191 批）：remove 须该 type 段不存在；
 *  逐字段核对对齐/粗斜字号字色与嵌套 tblPr/trPr/tcPr。 */
function tblStylePrMatches(
  want: DocxTblStylePr,
  got: {
    alignment: string | null; bold: boolean | null; italic: boolean | null;
    fontSizeHalfPoints: string | null; color: string | null;
    tblPr: Record<string, string> | null;
    trPr: Record<string, string> | null;
    tcPr: Record<string, string> | null;
  } | undefined,
): boolean {
  if (want.remove) return got === undefined;
  if (!got) return false;
  return (want.alignment === undefined || got.alignment === want.alignment)
    && (want.bold === undefined || got.bold === want.bold)
    && (want.italic === undefined || got.italic === want.italic)
    && (want.fontSizeHalfPoints === undefined
      || got.fontSizeHalfPoints === (want.fontSizeHalfPoints === null
        ? null : String(want.fontSizeHalfPoints)))
    && (want.color === undefined || got.color === want.color)
    && (want.tblPr === undefined || tblTcPrMatches(want.tblPr, got.tblPr))
    && (want.trPr === undefined || tblTcPrMatches(want.trPr, got.trPr))
    && (want.tcPr === undefined || tblTcPrMatches(want.tcPr, got.tcPr));
}

/**
 * 改现有文件另存新版：目标与原件同路径拒绝、目标已存在拒绝（不覆盖
 * 任何现有文件），落盘 0600；写后重读复核每处改动，并确认原件
 * 哈希未变。复核不过明示抛错（新文件保留供检查，不假装成功）。
 */
export function editOfficeFile(inPath: string, outPath: string, edit: OfficeEdit): OfficeEditFileResult {
  const inAbs = resolve(inPath);
  const outAbs = resolve(outPath);
  if (inAbs === outAbs) throw new Error("目标路径与原件相同：改现有文件必须另存新版，不覆盖原件");
  if (existsSync(outAbs)) throw new Error(`目标文件已存在，拒绝覆盖：${outPath}`);
  const size = statSync(inAbs).size;
  if (size > OFFICE_EDIT_MAX_FILE_BYTES) throw new Error(`原件 ${size} 字节，超过上限 ${OFFICE_EDIT_MAX_FILE_BYTES}`);
  const source = readFileSync(inAbs);
  const sourceHash = hash12(source);
  const result = edit.kind === "chart-data"
    ? editChartBuffer(source, edit.edits)
    : edit.kind === "docx-definitions"
    ? editDocxDefinitionsBuffer(source, edit.edits)
    : edit.kind === "docx-replace"
    ? editDocxBuffer(source, edit.replaces)
    : edit.kind === "docx-revisions"
      ? resolveDocxRevisionsBuffer(source, { mode: edit.mode, ...(edit.author !== undefined ? { author: edit.author } : {}) })
      : edit.kind === "pptx-replace"
        ? editPptxBuffer(source, edit.replaces)
        : editXlsxBuffer(source, edit.edits);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, result.buffer, { flag: "wx" });
  chmodSync(outAbs, 0o600);
  // 重读复核：新文件能打开、每处改动落地、原件未动。
  const reread = readFileSync(outAbs);
  const view = inspectOfficeBuffer(reread);
  if (edit.kind === "docx-replace") {
    const joined = [
      ...view.paragraphs,
      ...view.headers.flatMap((h) => h.paragraphs),
      ...view.footers.flatMap((f) => f.paragraphs),
      ...view.comments.flatMap((c) => c.paragraphs),
      ...view.footnotes.flatMap((n) => n.paragraphs),
      ...view.endnotes.flatMap((n) => n.paragraphs),
    ].join("\n");
    for (const r of edit.replaces) {
      if (r.replace && !joined.includes(r.replace)) {
        throw new Error(`复核失败：新文件段落里找不到替换结果「${r.replace}」`);
      }
    }
  } else if (edit.kind === "docx-definitions") {
    const rereadEntries = readZipEntries(reread);
    for (const e of edit.edits) {
      if (e.kind === "style") {
        const s = view.styles.find((v) => v.styleId === e.styleId);
        const p = stylePropsDetail(rereadEntries, e.styleId);
        const numEq = (want: number | null | undefined, got: string | null | undefined): boolean =>
          want === undefined || (want === null ? got == null : got === String(want));
        if (!s || !p || (e.name !== undefined && s.name !== e.name)
          || (e.basedOn !== undefined && s.basedOn !== e.basedOn)
          || (e.bold !== undefined && p.bold !== e.bold)
          || (e.italic !== undefined && p.italic !== e.italic)
          || !numEq(e.fontSizeHalfPoints, p.fontSizeHalfPoints)
          || (e.color !== undefined && p.color !== e.color)
          || (e.fontAscii !== undefined && p.fontAscii !== e.fontAscii)
          || (e.fontHAnsi !== undefined && p.fontHAnsi !== e.fontHAnsi)
          || (e.fontEastAsia !== undefined && p.fontEastAsia !== e.fontEastAsia)
          || (e.fontCs !== undefined && p.fontCs !== e.fontCs)
          || (e.underline !== undefined && p.underline !== e.underline)
          || (e.alignment !== undefined && p.alignment !== e.alignment)
          || !numEq(e.spacingBeforeTwips, p.spacingBefore)
          || !numEq(e.spacingAfterTwips, p.spacingAfter)
          || !numEq(e.lineSpacing, p.lineSpacing)
          || (e.lineRule !== undefined && p.lineRule !== e.lineRule)
          || !numEq(e.indentLeftTwips, p.indentLeft)
          || !numEq(e.indentRightTwips, p.indentRight)
          || !numEq(e.indentFirstLineTwips, p.indentFirstLine)
          || !numEq(e.indentHangingTwips, p.indentHanging)
          || (e.strike !== undefined && p.strike !== e.strike)
          || (e.doubleStrike !== undefined && p.doubleStrike !== e.doubleStrike)
          || (e.vertAlign !== undefined && p.vertAlign !== e.vertAlign)
          || !numEq(e.charSpacing, p.charSpacing)
          || (e.shadingFill !== undefined && p.shadingFill !== e.shadingFill)
          || (e.borderStyle !== undefined && p.borderStyle !== e.borderStyle)
          || !numEq(e.borderSizeEighths, p.borderSizeEighths)
          || (e.borderColor !== undefined && p.borderColor !== e.borderColor)
          || !numEq(e.borderSpace, p.borderSpace)
          || (e.caps !== undefined && p.caps !== e.caps)
          || (e.smallCaps !== undefined && p.smallCaps !== e.smallCaps)
          || (e.outline !== undefined && p.outline !== e.outline)
          || (e.shadow !== undefined && p.shadow !== e.shadow)
          || (e.emboss !== undefined && p.emboss !== e.emboss)
          || (e.imprint !== undefined && p.imprint !== e.imprint)
          || (e.highlight !== undefined && p.highlight !== e.highlight)
          || (e.textEffect !== undefined && p.textEffect !== e.textEffect)
          || (e.keepNext !== undefined && p.keepNext !== e.keepNext)
          || (e.keepLines !== undefined && p.keepLines !== e.keepLines)
          || (e.pageBreakBefore !== undefined && p.pageBreakBefore !== e.pageBreakBefore)
          || (e.widowControl !== undefined && p.widowControl !== e.widowControl)
          || (e.vanish !== undefined && p.vanish !== e.vanish)
          || (e.webHidden !== undefined && p.webHidden !== e.webHidden)
          || (e.rtl !== undefined && p.rtl !== e.rtl)
          || (e.lang !== undefined && p.lang !== e.lang)
          || (e.langEastAsia !== undefined && p.langEastAsia !== e.langEastAsia)
          || (e.langBidi !== undefined && p.langBidi !== e.langBidi)
          || (e.eastAsianCombine !== undefined && p.eastAsianCombine !== e.eastAsianCombine)
          || (e.eastAsianCombineBrackets !== undefined
            && p.eastAsianCombineBrackets !== e.eastAsianCombineBrackets)
          || (e.eastAsianVert !== undefined && p.eastAsianVert !== e.eastAsianVert)
          || !numEq(e.charScalePercent, p.charScalePercent)
          || !numEq(e.positionHalfPoints, p.positionHalfPoints)
          || (e.emphasis !== undefined && p.emphasis !== e.emphasis)
          || !numEq(e.kernHalfPoints, p.kernHalfPoints)
          || (e.ligatures !== undefined && p.ligatures !== e.ligatures)
          || (e.numForm !== undefined && p.numForm !== e.numForm)
          || (e.numSpacing !== undefined && p.numSpacing !== e.numSpacing)
          || (e.contextualAlternates !== undefined && p.contextualAlternates !== e.contextualAlternates)
          || (e.autoSpaceDE !== undefined && p.autoSpaceDE !== e.autoSpaceDE)
          || (e.autoSpaceDN !== undefined && p.autoSpaceDN !== e.autoSpaceDN)
          || (e.kinsoku !== undefined && p.kinsoku !== e.kinsoku)
          || (e.overflowPunct !== undefined && p.overflowPunct !== e.overflowPunct)
          || (e.topLinePunct !== undefined && p.topLinePunct !== e.topLinePunct)
          || (e.stylisticSets !== undefined && p.stylisticSets !== (e.stylisticSets === null
            ? null : [...e.stylisticSets].sort((a, b) => a - b).join(" ")))
          || (e.snapToGrid !== undefined && p.snapToGrid !== e.snapToGrid)
          || (e.adjustRightInd !== undefined && p.adjustRightInd !== e.adjustRightInd)
          || (e.suppressAutoHyphens !== undefined && p.suppressAutoHyphens !== e.suppressAutoHyphens)
          || (e.wordWrap !== undefined && p.wordWrap !== e.wordWrap)
          || (e.noProof !== undefined && p.noProof !== e.noProof)
          || (e.specVanish !== undefined && p.specVanish !== e.specVanish)
          || !numEq(e.fitTextTwips, p.fitTextTwips)
          || (e.contextualSpacing !== undefined && p.contextualSpacing !== e.contextualSpacing)
          || (e.mirrorIndents !== undefined && p.mirrorIndents !== e.mirrorIndents)
          || (e.suppressOverlap !== undefined && p.suppressOverlap !== e.suppressOverlap)
          || (e.textAlignment !== undefined && p.textAlignment !== e.textAlignment)
          || (e.tabStops !== undefined && p.tabStops !== (e.tabStops === null || e.tabStops.length === 0
            ? null
            : [...e.tabStops].sort((a, b) => a.posTwips - b.posTwips)
              .map((t) => `${t.val}:${t.posTwips}${t.leader ? `:${t.leader}` : ""}`).join(",")))
          || !numEq(e.outlineLevel, p.outlineLevel)
          || (e.bidi !== undefined && p.bidi !== e.bidi)
          || (e.boldCs !== undefined && p.boldCs !== e.boldCs)
          || (e.italicCs !== undefined && p.italicCs !== e.italicCs)
          || !numEq(e.fontSizeCsHalfPoints, p.fontSizeCsHalfPoints)
          || (e.complexScript !== undefined && p.complexScript !== e.complexScript)
          || (e.oMath !== undefined && p.oMath !== e.oMath)
          || (e.suppressLineNumbers !== undefined && p.suppressLineNumbers !== e.suppressLineNumbers)
          || (e.framePr !== undefined && !framePrMatches(e.framePr, p.framePr))
          || (e.runStyle !== undefined && p.runStyle !== e.runStyle)
          || (e.charBorderStyle !== undefined && p.charBorderStyle !== e.charBorderStyle)
          || !numEq(e.charBorderSizeEighths, p.charBorderSizeEighths)
          || (e.charBorderColor !== undefined && p.charBorderColor !== e.charBorderColor)
          || !numEq(e.charBorderSpace, p.charBorderSpace)
          || (e.charShadingFill !== undefined && p.charShadingFill !== e.charShadingFill)
          || (e.numPr !== undefined && !numPrMatches(e.numPr, p.numPr))
          || (e.sectPr !== undefined && !sectPrMatches(e.sectPr, p.sectPr))
          || (e.charSnapToGrid !== undefined && p.charSnapToGrid !== e.charSnapToGrid)
          || (e.paragraphStyle !== undefined && p.paragraphStyle !== e.paragraphStyle)
          || !numEq(e.divId, p.divId)
          || (e.cnfStyle !== undefined && p.cnfStyle !== e.cnfStyle)
          || (e.tblPr !== undefined && !tblTcPrMatches(e.tblPr, p.tblPr))
          || (e.tcPr !== undefined && !tblTcPrMatches(e.tcPr, p.tcPr))
          || (e.trPr !== undefined && !tblTcPrMatches(e.trPr, p.trPr))
          || (e.tblStylePr !== undefined
            && !tblStylePrMatches(e.tblStylePr, p.tblStylePr[e.tblStylePr.type]))) {
          throw new Error(`复核失败：新文件样式 ${e.styleId} 定义不是期望值`);
        }
      } else if (e.kind === "numbering-level") {
        const d = numberingLevelDetail(rereadEntries, e.abstractNumId, e.ilvl);
        const numEq = (want: number | null | undefined, got: string | null | undefined): boolean =>
          want === undefined || (want === null ? got == null : got === String(want));
        if (!d || (e.numFmt !== undefined && d.numFmt !== e.numFmt)
          || (e.lvlText !== undefined && d.lvlText !== e.lvlText)
          || (e.start !== undefined && d.start !== String(e.start))
          || (e.alignment !== undefined && d.alignment !== e.alignment)
          || (e.suffix !== undefined && d.suffix !== e.suffix)
          || !numEq(e.indentLeftTwips, d.indentLeft)
          || !numEq(e.indentHangingTwips, d.indentHanging)
          || !numEq(e.tabPosTwips, d.tabPos)
          || (e.bold !== undefined && d.bold !== e.bold)
          || (e.italic !== undefined && d.italic !== e.italic)
          || !numEq(e.fontSizeHalfPoints, d.fontSizeHalfPoints)
          || (e.color !== undefined && d.color !== e.color)
          || (e.fontAscii !== undefined && d.fontAscii !== e.fontAscii)
          || (e.fontHAnsi !== undefined && d.fontHAnsi !== e.fontHAnsi)
          || (e.fontEastAsia !== undefined && d.fontEastAsia !== e.fontEastAsia)
          || (e.fontCs !== undefined && d.fontCs !== e.fontCs)
          || (e.strike !== undefined && d.strike !== e.strike)
          || (e.doubleStrike !== undefined && d.doubleStrike !== e.doubleStrike)
          || (e.vertAlign !== undefined && d.vertAlign !== e.vertAlign)
          || !numEq(e.charSpacing, d.charSpacing)
          || (e.caps !== undefined && d.caps !== e.caps)
          || (e.smallCaps !== undefined && d.smallCaps !== e.smallCaps)
          || (e.outline !== undefined && d.outline !== e.outline)
          || (e.shadow !== undefined && d.shadow !== e.shadow)
          || (e.emboss !== undefined && d.emboss !== e.emboss)
          || (e.imprint !== undefined && d.imprint !== e.imprint)
          || (e.highlight !== undefined && d.highlight !== e.highlight)
          || (e.textEffect !== undefined && d.textEffect !== e.textEffect)
          || (e.vanish !== undefined && d.vanish !== e.vanish)
          || (e.webHidden !== undefined && d.webHidden !== e.webHidden)
          || (e.rtl !== undefined && d.rtl !== e.rtl)
          || (e.lang !== undefined && d.lang !== e.lang)
          || (e.langEastAsia !== undefined && d.langEastAsia !== e.langEastAsia)
          || (e.langBidi !== undefined && d.langBidi !== e.langBidi)
          || (e.eastAsianCombine !== undefined && d.eastAsianCombine !== e.eastAsianCombine)
          || (e.eastAsianCombineBrackets !== undefined
            && d.eastAsianCombineBrackets !== e.eastAsianCombineBrackets)
          || (e.eastAsianVert !== undefined && d.eastAsianVert !== e.eastAsianVert)
          || !numEq(e.charScalePercent, d.charScalePercent)
          || !numEq(e.positionHalfPoints, d.positionHalfPoints)
          || (e.emphasis !== undefined && d.emphasis !== e.emphasis)
          || !numEq(e.kernHalfPoints, d.kernHalfPoints)
          || (e.ligatures !== undefined && d.ligatures !== e.ligatures)
          || (e.numForm !== undefined && d.numForm !== e.numForm)
          || (e.numSpacing !== undefined && d.numSpacing !== e.numSpacing)
          || (e.contextualAlternates !== undefined && d.contextualAlternates !== e.contextualAlternates)
          || (e.stylisticSets !== undefined && d.stylisticSets !== (e.stylisticSets === null
            ? null : [...e.stylisticSets].sort((a, b) => a - b).join(" ")))
          || (e.noProof !== undefined && d.noProof !== e.noProof)
          || (e.specVanish !== undefined && d.specVanish !== e.specVanish)
          || !numEq(e.fitTextTwips, d.fitTextTwips)
          || (e.boldCs !== undefined && d.boldCs !== e.boldCs)
          || (e.italicCs !== undefined && d.italicCs !== e.italicCs)
          || !numEq(e.fontSizeCsHalfPoints, d.fontSizeCsHalfPoints)
          || (e.complexScript !== undefined && d.complexScript !== e.complexScript)
          || (e.oMath !== undefined && d.oMath !== e.oMath)
          || (e.runStyle !== undefined && d.runStyle !== e.runStyle)
          || (e.charBorderStyle !== undefined && d.charBorderStyle !== e.charBorderStyle)
          || !numEq(e.charBorderSizeEighths, d.charBorderSizeEighths)
          || (e.charBorderColor !== undefined && d.charBorderColor !== e.charBorderColor)
          || !numEq(e.charBorderSpace, d.charBorderSpace)
          || (e.charShadingFill !== undefined && d.charShadingFill !== e.charShadingFill)
          || (e.charSnapToGrid !== undefined && d.charSnapToGrid !== e.charSnapToGrid)) {
          throw new Error(`复核失败：新文件编号 ${e.abstractNumId} 第 ${e.ilvl} 级不是期望值`);
        }
      } else {
        const n = view.numbering.find((v) => v.kind === "num" && v.id === e.numId);
        if (!n || n.abstractNumId !== e.abstractNumId) {
          throw new Error(`复核失败：新文件编号实例 ${e.numId} 未重映射到 ${e.abstractNumId}`);
        }
      }
    }
  } else if (edit.kind === "docx-revisions") {
    const left = view.revisions.filter((r) => edit.author === undefined || r.author === edit.author);
    if (left.length > 0) {
      throw new Error(`复核失败：新文件仍有 ${left.length} 处未处理修订痕迹`);
    }
  } else if (edit.kind === "pptx-replace") {
    for (const r of edit.replaces) {
      if (!r.replace) continue;
      const scope = r.scope ?? (r.inNotes ? "notes" : "slides");
      const slideScope = r.slide !== undefined
        ? view.slides.filter((sl) => sl.index === r.slide)
        : view.slides;
      const texts = scope === "masters" ? view.masters.filter((m) => m.kind === "master").map((m) => m.paragraphs)
        : scope === "layouts" ? view.masters.filter((m) => m.kind === "layout").map((m) => m.paragraphs)
        : scope === "all" ? [...slideScope.flatMap((sl) => [sl.paragraphs, sl.notes]), ...view.masters.map((m) => m.paragraphs)]
        : slideScope.map((sl) => (scope === "notes" ? sl.notes : sl.paragraphs));
      if (!texts.some((t) => t.join("\n").includes(r.replace))) {
        throw new Error(`复核失败：新文件幻灯片里找不到替换结果「${r.replace}」`);
      }
    }
  } else if (edit.kind === "chart-data") {
    for (const e of edit.edits) {
      const chart = e.part ? view.charts.find((c) => c.part === e.part) : view.charts[0];
      const ser = typeof e.series === "number"
        ? chart?.series[e.series]
        : chart?.series.find((v) => v.name === e.series) ?? chart?.series.find((v) => v.name === String(e.value));
      const got = e.field === "name" ? ser?.name
        : e.field === "value" ? ser?.values[e.point as number]
        : ser?.categories[e.point as number];
      if (got !== e.value && String(got) !== String(e.value)) {
        throw new Error(`复核失败：新文件图表 ${e.field} 不是期望值 ${String(e.value)}`);
      }
    }
  } else {
    for (const e of edit.edits) {
      const sheet = view.sheets.find((s) => s.name === e.sheet);
      const cell = sheet?.cells.find((c) => c.ref === e.cell);
      if (!cell || cell.value !== e.value) {
        throw new Error(`复核失败：新文件 ${e.sheet}!${e.cell} 不是期望值`);
      }
    }
  }
  if (hash12(readFileSync(inAbs)) !== sourceHash) throw new Error("复核失败：原件哈希发生变化");
  return {
    format: result.format,
    out: outAbs,
    bytes: result.buffer.length,
    sourceHash,
    outHash: hash12(result.buffer),
    applied: result.applied,
    verified: true,
  };
}
