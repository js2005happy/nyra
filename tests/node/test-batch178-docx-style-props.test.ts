// 第 178 批守卫：DOCX 样式属性（rPr/pPr）与编号级别对齐/缩进/
// 制表位定点编辑（本地假文件）。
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
  + `<w:pPr><w:keepNext/><w:spacing w:before="480" w:line="240"/><w:ind w:left="0" w:hanging="360"/></w:pPr>`
  + `<w:rPr><w:rFonts w:ascii="Calibri"/><w:b/><w:color w:val="2F5496"/><w:sz w:val="32"/></w:rPr></w:style>`
  + `</w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:suff w:val="tab"/>`
  + `<w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>`
  + `<w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/><w:tab w:val="right" w:pos="9350"/></w:tabs>`
  + `<w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`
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

describe("batch178 docx style props / numbering indent", () => {
  test("样式 rPr/pPr 定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Heading1",
      bold: false, italic: true, fontSizeHalfPoints: 28, color: "C00000",
      alignment: "center", spacingBeforeTwips: 240, spacingAfterTwips: 120,
      indentLeftTwips: 360, indentFirstLineTwips: 480,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:rFonts w:ascii="Calibri"/><w:b w:val="0"/><w:i/>`);
    expect(xml).toContain(`<w:color w:val="C00000"/><w:sz w:val="28"/>`);
    expect(xml).toContain(`<w:keepNext/>`);
    expect(xml).toContain(`w:before="240"`);
    expect(xml).toContain(`w:line="240"`);
    expect(xml).toContain(`w:after="120"`);
    expect(xml).toContain(`<w:ind w:left="360" w:firstLine="480"/>`);
    expect(xml).not.toContain(`w:hanging`);
    expect(xml).toContain(`<w:jc w:val="center"/>`);
    // pPr 在 rPr 之前（schema 序）。
    expect(xml.indexOf("<w:pPr>")).toBeLessThan(xml.indexOf("<w:rPr>"));
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("无 rPr/pPr 的样式补容器，null 移除字段不留空壳属性", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal", bold: true, alignment: "both", indentHangingTwips: 360,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:name w:val="Normal"/><w:pPr><w:ind w:hanging="360"/><w:jc w:val="both"/></w:pPr><w:rPr><w:b/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal", bold: null, alignment: null, indentHangingTwips: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    const normal = xml2.slice(0, xml2.indexOf(`w:styleId="Heading1"`));
    expect(normal).not.toContain("<w:b/>");
    expect(normal).not.toContain("<w:jc");
    expect(normal).not.toContain("<w:ind");
    // 对 Heading1 只移除 color，其余 rPr 保留。
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "style", styleId: "Heading1", color: null, spacingBeforeTwips: null },
    ]);
    const xml3 = partXml(out3.buffer, "word/styles.xml");
    expect(xml3).not.toContain("<w:color");
    expect(xml3).toContain(`<w:sz w:val="32"/>`);
    expect(xml3).toContain(`<w:spacing w:line="240"/>`);
  });

  test("样式属性非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", fontSizeHalfPoints: 1 }]))
      .toThrow("fontSizeHalfPoints 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", color: "red" }]))
      .toThrow("color 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", alignment: "middle" }]))
      .toThrow("alignment 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", spacingBeforeTwips: -5 }]))
      .toThrow("spacingBeforeTwips 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", indentFirstLineTwips: 100, indentHangingTwips: 100,
    }])).toThrow("互斥");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Nope", bold: true }]))
      .toThrow("样式不存在");
  });

  test("编号级别对齐/跟随/缩进/制表位定点改，其余制表位保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      alignment: "right", suffix: "space",
      indentLeftTwips: 1080, indentHangingTwips: 540, tabPosTwips: 1080,
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(`<w:suff w:val="space"/>`);
    expect(xml).toContain(`<w:lvlJc w:val="right"/>`);
    expect(xml).toContain(`<w:tab w:val="right" w:pos="9350"/><w:tab w:val="num" w:pos="1080"/>`);
    expect(xml).toContain(`<w:ind w:left="1080" w:hanging="540"/>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    // 无 pPr 的级别补容器；null 移除 num 制表位后 tabs 不留空壳。
    const out2 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 1,
      alignment: "center", indentLeftTwips: 720, tabPosTwips: 720,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).toContain(`<w:lvlJc w:val="center"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720"/></w:pPr>`);
    const out3 = editDocxDefinitionsBuffer(out2.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 1, tabPosTwips: null, alignment: null,
    }]);
    const xml3 = partXml(out3.buffer, "word/numbering.xml");
    const lvl1 = xml3.slice(xml3.indexOf(`w:ilvl="1"`));
    expect(lvl1).not.toContain(`<w:tabs>`);
    expect(lvl1).not.toContain(`<w:lvlJc`);
    expect(lvl1).toContain(`<w:ind w:left="720"/>`);
  });

  test("编号属性非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0, alignment: "both" }]))
      .toThrow("alignment 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0, suffix: "newline" }]))
      .toThrow("suffix 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0, tabPosTwips: -1 }]))
      .toThrow("tabPosTwips 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0, indentHangingTwips: 99999 }]))
      .toThrow("indentHangingTwips 不合法");
  });

  test("editOfficeFile 另存复核属性落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch178-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Heading1", bold: true, italic: false,
          fontSizeHalfPoints: 36, color: null, alignment: "left",
          spacingAfterTwips: null, indentRightTwips: 180,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          alignment: "center", suffix: "nothing", tabPosTwips: null,
          indentLeftTwips: 1440,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:i w:val="0"/>`);
    expect(xml).toContain(`<w:sz w:val="36"/>`);
  });
});
