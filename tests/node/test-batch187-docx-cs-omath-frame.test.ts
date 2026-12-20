// 第 187 批守卫：DOCX 复杂文种粗/斜/字号/标记、公式标记与
// 段落抑制行号/文本框 framePr 定点编辑（本地假文件）。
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
  + `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>`
  + `<w:pPr><w:keepNext/><w:framePr w:wrap="around" w:x="720" w:anchorLock="1"/>`
  + `<w:widowControl/><w:spacing w:before="120"/></w:pPr>`
  + `<w:rPr><w:b/><w:i/><w:sz w:val="24"/><w:rtl/><w:lang w:val="ar-SA"/>`
  + `<w:specVanish/></w:rPr></w:style>`
  + `</w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>`
  + `<w:rPr><w:color w:val="FF0000"/></w:rPr></w:lvl>`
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

describe("batch187 docx cs/oMath/suppressLineNumbers/framePr", () => {
  test("样式 bCs/iCs/szCs/cs/oMath 按 schema 序写入", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      boldCs: true, italicCs: false, fontSizeCsHalfPoints: 28,
      complexScript: true, oMath: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:b/><w:bCs/><w:i/><w:iCs w:val="0"/>`
      + `<w:sz w:val="24"/><w:szCs w:val="28"/>`
      + `<w:rtl/><w:cs/><w:lang w:val="ar-SA"/>`
      + `<w:specVanish/><w:oMath w:val="0"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("段落 suppressLineNumbers 与 framePr 逐属性改，未点名属性保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      suppressLineNumbers: true,
      framePr: { wrap: "tight", yTwips: -360, widthTwips: 2880, xTwips: null, anchorLock: false },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:keepNext/>`);
    expect(xml).toContain(
      `<w:framePr w:wrap="tight" w:anchorLock="0" w:y="-360" w:w="2880"/>`);
    expect(xml).toContain(
      `<w:widowControl/><w:suppressLineNumbers/><w:spacing w:before="120"/>`);
    expect(xml).not.toContain(`w:x="720"`);
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      boldCs: false, complexScript: true, oMath: true,
      suppressLineNumbers: false,
      framePr: { dropCap: "drop", lines: 3, hAnchor: "margin", heightRule: "atLeast" },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:framePr w:dropCap="drop" w:lines="3" w:hAnchor="margin" w:hRule="atLeast"/>`
      + `<w:suppressLineNumbers w:val="0"/></w:pPr>`
      + `<w:rPr><w:bCs w:val="0"/><w:cs/><w:oMath/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      boldCs: null, complexScript: null, oMath: null,
      suppressLineNumbers: null, framePr: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    for (const tag of ["bCs", "cs", "oMath", "suppressLineNumbers", "framePr"]) {
      expect(normal).not.toContain(`<w:${tag}`);
    }
    // framePr 属性逐个移除到空也不留空元素。
    const out3 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      framePr: { dropCap: null, lines: null, hAnchor: null, heightRule: null },
    }]);
    expect(partXml(out3.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0]).not.toContain(`<w:framePr`);
  });

  test("非法 szCs/framePr 词表与范围、空 framePr 明示报错", () => {
    const buf = fakeDocx();
    for (const bad of [1, 3277, 1.5]) {
      expect(() => editDocxDefinitionsBuffer(buf, [{
        kind: "style", styleId: "Normal", fontSizeCsHalfPoints: bad,
      }])).toThrow("fontSizeCsHalfPoints 不合法");
      expect(() => editDocxDefinitionsBuffer(buf, [{
        kind: "numbering-level", abstractNumId: "0", ilvl: 0,
        fontSizeCsHalfPoints: bad,
      }])).toThrow("fontSizeCsHalfPoints 不合法");
    }
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", framePr: {},
    }])).toThrow("framePr 没有要改的属性");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", framePr: { wrap: "sideways" },
    }])).toThrow("framePr.wrap 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", framePr: { dropCap: "big" },
    }])).toThrow("framePr.dropCap 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", framePr: { widthTwips: -1 },
    }])).toThrow("framePr.widthTwips 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", framePr: { lines: 40000 },
    }])).toThrow("framePr.lines 不合法");
  });

  test("编号级别 bCs/iCs/szCs/cs/oMath 同口径，null 移除", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      boldCs: true, italicCs: true, fontSizeCsHalfPoints: 20,
      complexScript: false, oMath: true,
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:bCs/><w:iCs/><w:color w:val="FF0000"/>`
      + `<w:szCs w:val="20"/><w:cs w:val="0"/><w:oMath/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      boldCs: null, italicCs: null, fontSizeCsHalfPoints: null,
      complexScript: null, oMath: null,
    }]);
    expect(partXml(out2.buffer, "word/numbering.xml"))
      .toContain(`<w:rPr><w:color w:val="FF0000"/></w:rPr>`);
  });

  test("editOfficeFile 另存复核新字段落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch187-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          boldCs: true, fontSizeCsHalfPoints: 26, complexScript: true,
          oMath: true, suppressLineNumbers: true,
          framePr: { wrap: null, xAlign: "center", vAnchor: "page", hSpaceTwips: 180 },
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          italicCs: false, oMath: null,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:bCs/>`);
    expect(xml).toContain(`<w:szCs w:val="26"/>`);
    expect(xml).toContain(`<w:cs/>`);
    expect(xml).toContain(`<w:oMath/>`);
    expect(xml).toContain(`<w:suppressLineNumbers/>`);
    expect(xml).toContain(`w:xAlign="center"`);
    expect(xml).toContain(`w:vAnchor="page"`);
    expect(xml).toContain(`w:hSpace="180"`);
    expect(xml).not.toContain(`w:wrap=`);
    expect(partXml(readFileSync(outPath), "word/numbering.xml"))
      .toContain(`<w:iCs w:val="0"/>`);
  });
});
