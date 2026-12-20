// 第 179 批守卫：DOCX 样式字体/下划线/行距与编号级别 rPr
// 定点编辑（本地假文件）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editDocxDefinitionsBuffer, editOfficeFile, readZipEntries,
} from "../../src/officeEdit.ts";

const stylesXml = `<w:styles xmlns:w="x">`
  + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>`
  + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>`
  + `<w:pPr><w:keepNext/><w:spacing w:before="480" w:line="240" w:lineRule="auto"/></w:pPr>`
  + `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体" w:hint="eastAsia"/>`
  + `<w:b/><w:color w:val="2F5496"/><w:sz w:val="32"/><w:u w:val="single"/></w:rPr></w:style>`
  + `</w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>`
  + `<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>`
  + `<w:rPr><w:rFonts w:ascii="Symbol"/><w:color w:val="FF0000"/></w:rPr></w:lvl>`
  + `<w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>`
  + `</w:abstractNum></w:numbering>`;

function fakeDocx(): Buffer {
  return createZip([
    { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>` },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/numbering.xml", data: numberingXml },
  ]);
}
const partXml = (buf: Buffer, name: string) =>
  readZipEntries(buf).find((e) => e.name === name)?.data.toString("utf-8") ?? "";

describe("batch179 docx fonts/underline/line spacing/level rPr", () => {
  test("样式字体四属性/下划线/行距定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Heading1",
      fontAscii: "Georgia", fontEastAsia: "黑体", fontCs: "Arial",
      underline: "double", lineSpacing: 360, lineRule: "atLeast",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rFonts w:ascii="Georgia" w:hAnsi="Calibri" w:eastAsia="黑体" w:hint="eastAsia" w:cs="Arial"/>`);
    expect(xml).toContain(`<w:sz w:val="32"/><w:u w:val="double"/>`);
    expect(xml).toContain(`<w:spacing w:before="480" w:line="360" w:lineRule="atLeast"/>`);
    expect(xml).toContain(`<w:keepNext/>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("无 rPr/pPr 的样式补容器，null 移除字体属性/下划线/行距", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      fontAscii: "Consolas", fontEastAsia: "仿宋", underline: "wave",
      lineSpacing: 480, lineRule: "exact",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/><w:pPr><w:spacing w:line="480" w:lineRule="exact"/></w:pPr>`
      + `<w:rPr><w:rFonts w:ascii="Consolas" w:eastAsia="仿宋"/><w:u w:val="wave"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      fontAscii: null, fontEastAsia: null, underline: null,
      lineSpacing: null, lineRule: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    const normal = xml2.slice(0, xml2.indexOf(`w:styleId="Heading1"`));
    expect(normal).not.toContain("<w:rFonts");
    expect(normal).not.toContain("<w:u ");
    expect(normal).not.toContain("<w:spacing");
    // 只移除 Heading1 的 eastAsia，其余字体属性与 hint 保留。
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "style", styleId: "Heading1", fontEastAsia: null, underline: null },
    ]);
    const xml3 = partXml(out3.buffer, "word/styles.xml");
    expect(xml3).toContain(`<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:hint="eastAsia"/>`);
    expect(xml3).not.toContain("<w:u ");
    expect(xml3).toContain(`<w:sz w:val="32"/>`);
  });

  test("样式字体/下划线/行距非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", fontAscii: "  " }]))
      .toThrow("fontAscii 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", fontEastAsia: "宋".repeat(256) }]))
      .toThrow("fontEastAsia 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", underline: "squiggle" }]))
      .toThrow("underline 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", lineSpacing: -1 }]))
      .toThrow("lineSpacing 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", lineSpacing: 1.5 }]))
      .toThrow("lineSpacing 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", lineRule: "fixed" }]))
      .toThrow("lineRule 不合法");
  });

  test("编号级别 rPr 定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      bold: true, italic: false, fontSizeHalfPoints: 24,
      fontAscii: "Wingdings", fontHAnsi: "Wingdings",
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/><w:b/><w:i w:val="0"/>`
      + `<w:color w:val="FF0000"/><w:sz w:val="24"/></w:rPr>`);
    expect(xml).toContain(`<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    // 无 rPr 的级别补容器（pPr 之后）；null 移除不留空壳属性。
    const out2 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 1,
      indentLeftTwips: 720, bold: true, fontAscii: "Symbol", color: "0000FF",
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).toContain(
      `<w:pPr><w:ind w:left="720"/></w:pPr>`
      + `<w:rPr><w:rFonts w:ascii="Symbol"/><w:b/><w:color w:val="0000FF"/></w:rPr>`);
    const out3 = editDocxDefinitionsBuffer(out2.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 1,
      bold: null, fontAscii: null, color: null,
    }]);
    const lvl1 = partXml(out3.buffer, "word/numbering.xml");
    const tail = lvl1.slice(lvl1.indexOf(`w:ilvl="1"`));
    expect(tail).not.toContain("<w:b/>");
    expect(tail).not.toContain("<w:rFonts");
    expect(tail).not.toContain("<w:color");
    expect(tail).toContain(`<w:ind w:left="720"/>`);
  });

  test("编号级别 rPr 非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, fontSizeHalfPoints: 9999 },
    ])).toThrow("fontSizeHalfPoints 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, color: "blue" },
    ])).toThrow("color 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, fontCs: "" },
    ])).toThrow("fontCs 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "9", ilvl: 0, bold: true },
    ])).toThrow("编号定义不存在");
  });

  test("editOfficeFile 另存复核字体/行距/级别 rPr 落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch179-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Heading1",
          fontAscii: null, fontEastAsia: "楷体", underline: "none",
          lineSpacing: null, lineRule: null,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          bold: false, fontSizeHalfPoints: null, color: null, fontAscii: null,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`w:eastAsia="楷体"`);
    expect(xml).not.toContain(`w:ascii=`);
    const num = partXml(readFileSync(outPath), "word/numbering.xml");
    expect(num).toContain(`<w:b w:val="0"/>`);
    expect(num).not.toContain(`<w:rFonts`);
  });
});
