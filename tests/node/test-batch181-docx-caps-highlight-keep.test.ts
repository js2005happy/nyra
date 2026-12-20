// 第 181 批守卫：DOCX 样式大写/小型大写/突出显示/文字效果与
// 段落分页控制、编号级别同口径字符属性定点编辑（本地假文件）。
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
  + `<w:pPr><w:jc w:val="both"/></w:pPr>`
  + `<w:rPr><w:b/><w:strike/><w:color w:val="404040"/><w:sz w:val="21"/><w:u w:val="single"/></w:rPr></w:style>`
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

describe("batch181 docx caps/highlight/effect/keep controls", () => {
  test("样式大写/小型大写/文字效果/突出显示定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      caps: true, smallCaps: false, outline: true, shadow: true,
      emboss: false, imprint: true, highlight: "yellow", textEffect: "shimmer",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:b/><w:caps/><w:smallCaps w:val="0"/><w:strike/>`
      + `<w:outline/><w:shadow/><w:emboss w:val="0"/><w:imprint/>`
      + `<w:color w:val="404040"/><w:sz w:val="21"/>`
      + `<w:highlight w:val="yellow"/><w:u w:val="single"/>`
      + `<w:effect w:val="shimmer"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("样式段落分页控制定点改，jc 未点名保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      keepNext: true, keepLines: false, pageBreakBefore: true, widowControl: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:keepNext/><w:keepLines w:val="0"/><w:pageBreakBefore/>`
      + `<w:widowControl w:val="0"/><w:jc w:val="both"/></w:pPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [
      { kind: "style", styleId: "Quote", keepLines: null, widowControl: null },
    ]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    expect(xml2).toContain(`<w:pPr><w:keepNext/><w:pageBreakBefore/><w:jc w:val="both"/></w:pPr>`);
    expect(xml2).not.toContain("<w:keepLines");
    expect(xml2).not.toContain("<w:widowControl");
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      caps: true, highlight: "cyan", textEffect: "none",
      keepNext: true, pageBreakBefore: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:keepNext/><w:pageBreakBefore w:val="0"/></w:pPr>`
      + `<w:rPr><w:caps/><w:highlight w:val="cyan"/><w:effect w:val="none"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      caps: null, highlight: null, textEffect: null,
      keepNext: null, pageBreakBefore: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal).not.toContain("<w:caps");
    expect(normal).not.toContain("<w:highlight");
    expect(normal).not.toContain("<w:effect");
    expect(normal).not.toContain("<w:keepNext");
    expect(normal).not.toContain("<w:pageBreakBefore");
  });

  test("非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", highlight: "orange" }]))
      .toThrow("highlight 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", textEffect: "glow" }]))
      .toThrow("textEffect 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, highlight: "pink" },
    ])).toThrow("highlight 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, textEffect: "neon" },
    ])).toThrow("textEffect 不合法");
  });

  test("编号级别大写/文字效果/突出显示同口径", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      caps: false, smallCaps: true, outline: true, shadow: false,
      emboss: true, imprint: false, highlight: "green", textEffect: "lights",
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:caps w:val="0"/><w:smallCaps/><w:outline/>`
      + `<w:shadow w:val="0"/><w:emboss/><w:imprint w:val="0"/>`
      + `<w:color w:val="FF0000"/><w:highlight w:val="green"/>`
      + `<w:effect w:val="lights"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      caps: null, smallCaps: null, outline: null, shadow: null,
      emboss: null, imprint: null, highlight: null, textEffect: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).not.toContain("<w:caps");
    expect(xml2).not.toContain("<w:smallCaps");
    expect(xml2).not.toContain("<w:outline");
    expect(xml2).not.toContain("<w:highlight");
    expect(xml2).not.toContain("<w:effect");
    expect(xml2).toContain(`<w:color w:val="FF0000"/>`);
  });

  test("editOfficeFile 另存复核大写/突出显示/分页控制/级别字符属性落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch181-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          caps: true, smallCaps: null, outline: false, highlight: "magenta",
          textEffect: null, keepNext: true, keepLines: true,
          pageBreakBefore: null, widowControl: true,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          caps: true, highlight: null, textEffect: "sparkleText",
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:keepNext/><w:keepLines/><w:widowControl/>`);
    expect(xml).toContain(`<w:highlight w:val="magenta"/>`);
    expect(xml).not.toContain("<w:effect");
    const num = partXml(readFileSync(outPath), "word/numbering.xml");
    expect(num).toContain(`<w:caps/>`);
    expect(num).toContain(`<w:effect w:val="sparkleText"/>`);
    expect(num).not.toContain("<w:highlight");
  });
});
