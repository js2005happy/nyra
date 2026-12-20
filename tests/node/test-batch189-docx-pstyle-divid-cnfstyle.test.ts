// 第 189 批守卫：DOCX 段落样式引用 pStyle/网页块 divId/条件
// 格式 cnfStyle 与字符对齐网格 snapToGrid 定点编辑（本地假文件）。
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
  + `<w:pPr><w:keepNext/><w:outlineLvl w:val="1"/></w:pPr>`
  + `<w:rPr><w:b/><w:noProof/><w:vanish/></w:rPr></w:style>`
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

describe("batch189 docx pStyle/divId/cnfStyle/char snapToGrid", () => {
  test("pStyle 排 pPr 首位，divId/cnfStyle 排 outlineLvl 后，字符 snapToGrid 排 noProof 后", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      paragraphStyle: "IntenseQuote", divId: 42, cnfStyle: "100000000000",
      charSnapToGrid: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:pStyle w:val="IntenseQuote"/><w:keepNext/>`
      + `<w:outlineLvl w:val="1"/><w:divId w:val="42"/>`
      + `<w:cnfStyle w:val="100000000000"/></w:pPr>`);
    expect(xml).toContain(
      `<w:rPr><w:b/><w:noProof/><w:snapToGrid w:val="0"/><w:vanish/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("无 pPr/rPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      paragraphStyle: "NormalWeb", divId: 0, cnfStyle: "000000000001",
      charSnapToGrid: true,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:pStyle w:val="NormalWeb"/><w:divId w:val="0"/>`
      + `<w:cnfStyle w:val="000000000001"/></w:pPr>`
      + `<w:rPr><w:snapToGrid/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      paragraphStyle: null, divId: null, cnfStyle: null, charSnapToGrid: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    for (const tag of ["pStyle", "divId", "cnfStyle", "snapToGrid"]) {
      expect(normal).not.toContain(`<w:${tag}`);
    }
  });

  test("非法 paragraphStyle/divId/cnfStyle 明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", paragraphStyle: "  ",
    }])).toThrow("paragraphStyle 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", divId: -1,
    }])).toThrow("divId 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", divId: 2147483648,
    }])).toThrow("divId 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", cnfStyle: "1000",
    }])).toThrow("cnfStyle 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", cnfStyle: "10000000000x",
    }])).toThrow("cnfStyle 不合法");
  });

  test("编号级别字符 snapToGrid 同口径，null 移除", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      charSnapToGrid: true,
    }]);
    expect(partXml(out.buffer, "word/numbering.xml")).toContain(
      `<w:rPr><w:snapToGrid/><w:color w:val="FF0000"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      charSnapToGrid: null,
    }]);
    expect(partXml(out2.buffer, "word/numbering.xml"))
      .toContain(`<w:rPr><w:color w:val="FF0000"/></w:rPr>`);
  });

  test("editOfficeFile 另存复核新字段落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch189-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          paragraphStyle: "QuoteWeb", divId: 7,
          cnfStyle: "010000000000", charSnapToGrid: true,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          charSnapToGrid: false,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:pStyle w:val="QuoteWeb"/>`);
    expect(xml).toContain(`<w:divId w:val="7"/>`);
    expect(xml).toContain(`<w:cnfStyle w:val="010000000000"/>`);
    expect(xml).toContain(`<w:snapToGrid/>`);
    expect(partXml(readFileSync(outPath), "word/numbering.xml"))
      .toContain(`<w:snapToGrid w:val="0"/>`);
  });

  test("只给新字段也算有改动（不报无字段）", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "style", styleId: "Normal", divId: 1 },
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, charSnapToGrid: true },
    ]);
    expect(out.applied).toHaveLength(2);
  });
});
