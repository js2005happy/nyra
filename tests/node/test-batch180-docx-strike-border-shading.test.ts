// 第 180 批守卫：DOCX 样式删除线/上下标/字符间距与段落
// 边框底纹、编号级别同口径字符属性定点编辑（本地假文件）。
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
  + `<w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="BFBFBF"/>`
  + `<w:insideH w:val="dotted" w:sz="2"/></w:pBdr>`
  + `<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:jc w:val="both"/></w:pPr>`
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

describe("batch180 docx strike/vertAlign/charSpacing/border/shading", () => {
  test("样式删除线/双删除线/上下标/字符间距定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      strike: false, doubleStrike: true, vertAlign: "superscript", charSpacing: 40,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:b/><w:strike w:val="0"/><w:dstrike/><w:color w:val="404040"/>`
      + `<w:spacing w:val="40"/><w:sz w:val="21"/><w:u w:val="single"/>`
      + `<w:vertAlign w:val="superscript"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("样式段落边框四边与底纹定点改，insideH 未点名保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      borderStyle: "double", borderSizeEighths: 12, borderColor: "2F5496",
      borderSpace: 4, shadingFill: "DDEBF7",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    for (const side of ["top", "left", "bottom", "right"]) {
      expect(xml).toContain(
        `<w:${side} w:val="double" w:sz="12" w:space="4" w:color="2F5496"/>`);
    }
    expect(xml).toContain(`<w:insideH w:val="dotted" w:sz="2"/>`);
    expect(xml).toContain(`<w:shd w:val="clear" w:color="auto" w:fill="DDEBF7"/>`);
    expect(xml).toContain(`<w:jc w:val="both"/>`);
    // 只改一字段：其余边框属性与底纹保留。
    const out2 = editDocxDefinitionsBuffer(out.buffer, [
      { kind: "style", styleId: "Quote", borderColor: null },
    ]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    expect(xml2).toContain(`<w:top w:val="double" w:sz="12" w:space="4"/>`);
    expect(xml2).not.toContain(`w:color="2F5496"`);
    expect(xml2).toContain(`w:fill="DDEBF7"`);
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      strike: true, vertAlign: "subscript", charSpacing: -20,
      shadingFill: "FFF2CC", borderStyle: "single", borderSizeEighths: 6,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/><w:pPr>`
      + `<w:pBdr><w:top w:val="single" w:sz="6"/><w:left w:val="single" w:sz="6"/>`
      + `<w:bottom w:val="single" w:sz="6"/><w:right w:val="single" w:sz="6"/></w:pBdr>`
      + `<w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/></w:pPr>`
      + `<w:rPr><w:strike/><w:spacing w:val="-20"/>`
      + `<w:vertAlign w:val="subscript"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      strike: null, vertAlign: null, charSpacing: null,
      shadingFill: null, borderStyle: null, borderSizeEighths: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal).not.toContain("<w:strike");
    expect(normal).not.toContain("<w:vertAlign");
    expect(normal).not.toContain("<w:spacing");
    expect(normal).not.toContain("<w:shd");
    expect(normal).not.toContain("<w:pBdr");
  });

  test("非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", vertAlign: "middle" }]))
      .toThrow("vertAlign 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", charSpacing: 1.5 }]))
      .toThrow("charSpacing 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", charSpacing: 99999 }]))
      .toThrow("charSpacing 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", shadingFill: "yellow" }]))
      .toThrow("shadingFill 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", borderStyle: "fancy" }]))
      .toThrow("borderStyle 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", borderSizeEighths: 97 }]))
      .toThrow("borderSizeEighths 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", borderColor: "red" }]))
      .toThrow("borderColor 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", borderSpace: 32 }]))
      .toThrow("borderSpace 不合法");
  });

  test("编号级别删除线/上下标/字符间距同口径", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      strike: true, doubleStrike: false, vertAlign: "baseline", charSpacing: 10,
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:strike/><w:dstrike w:val="0"/><w:color w:val="FF0000"/>`
      + `<w:spacing w:val="10"/><w:vertAlign w:val="baseline"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      strike: null, doubleStrike: null, vertAlign: null, charSpacing: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).not.toContain("<w:strike");
    expect(xml2).not.toContain("<w:dstrike");
    expect(xml2).not.toContain("<w:vertAlign");
    expect(xml2).toContain(`<w:color w:val="FF0000"/>`);
    expect(() => editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, vertAlign: "top" },
    ])).toThrow("vertAlign 不合法");
  });

  test("editOfficeFile 另存复核边框底纹/删除线/级别字符属性落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch180-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          strike: null, vertAlign: "superscript", charSpacing: 60,
          shadingFill: null, borderStyle: "thick", borderSizeEighths: 18,
          borderColor: "auto", borderSpace: null,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          doubleStrike: true, charSpacing: null,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:top w:val="thick" w:sz="18" w:color="auto"/>`);
    expect(xml).not.toContain("<w:shd");
    expect(xml).not.toContain("<w:strike");
    const num = partXml(readFileSync(outPath), "word/numbering.xml");
    expect(num).toContain(`<w:dstrike/>`);
  });
});
