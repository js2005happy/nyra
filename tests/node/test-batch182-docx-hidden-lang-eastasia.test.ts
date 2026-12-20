// 第 182 批守卫：DOCX 样式隐藏/语言/东亚版式与段落大纲级别/
// 文本方向、编号级别同口径字符属性定点编辑（本地假文件）。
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

describe("batch182 docx hidden/lang/east-asian/outline/bidi", () => {
  test("样式隐藏/语言/东亚版式定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      vanish: true, webHidden: false, rtl: true,
      lang: "zh-CN", langEastAsia: "zh-CN", langBidi: "ar-SA",
      eastAsianCombine: true, eastAsianCombineBrackets: "round", eastAsianVert: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:b/><w:strike/><w:vanish/><w:webHidden w:val="0"/>`
      + `<w:color w:val="404040"/><w:sz w:val="21"/><w:u w:val="single"/><w:rtl/>`
      + `<w:lang w:val="zh-CN" w:eastAsia="zh-CN" w:bidi="ar-SA"/>`
      + `<w:eastAsianLayout w:combine="1" w:combineBrackets="round" w:vert="0"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("样式段落大纲级别与 bidi 定点改，jc 未点名保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote", outlineLevel: 2, bidi: true,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:bidi/><w:jc w:val="both"/><w:outlineLvl w:val="2"/></w:pPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [
      { kind: "style", styleId: "Quote", outlineLevel: null, bidi: false },
    ]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    expect(xml2).toContain(`<w:pPr><w:bidi w:val="0"/><w:jc w:val="both"/></w:pPr>`);
    expect(xml2).not.toContain("<w:outlineLvl");
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      vanish: true, lang: "en-US", eastAsianVert: true,
      outlineLevel: 0, bidi: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:bidi w:val="0"/><w:outlineLvl w:val="0"/></w:pPr>`
      + `<w:rPr><w:vanish/><w:lang w:val="en-US"/>`
      + `<w:eastAsianLayout w:vert="1"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      vanish: null, lang: null, eastAsianVert: null,
      outlineLevel: null, bidi: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal).not.toContain("<w:vanish");
    expect(normal).not.toContain("<w:lang");
    expect(normal).not.toContain("<w:eastAsianLayout");
    expect(normal).not.toContain("<w:outlineLvl");
    expect(normal).not.toContain("<w:bidi");
  });

  test("语言逐属性改/移除，未点名属性保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote", lang: "en-US", langEastAsia: "ja-JP",
    }]);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Quote", lang: null, langBidi: "he-IL",
    }]);
    const xml = partXml(out2.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:lang w:eastAsia="ja-JP" w:bidi="he-IL"/>`);
    expect(xml).not.toContain(`w:val="en-US"`);
  });

  test("非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", lang: "zh_CN" }]))
      .toThrow("lang 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", langEastAsia: "" }]))
      .toThrow("langEastAsia 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "style", styleId: "Normal", eastAsianCombineBrackets: "triangle" },
    ])).toThrow("eastAsianCombineBrackets 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", outlineLevel: 10 }]))
      .toThrow("outlineLevel 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", outlineLevel: 1.5 }]))
      .toThrow("outlineLevel 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, langBidi: "ar SA" },
    ])).toThrow("langBidi 不合法");
  });

  test("编号级别隐藏/语言/东亚版式同口径", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      vanish: false, webHidden: true, rtl: false,
      lang: "en-US", eastAsianCombine: false, eastAsianVert: true,
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:vanish w:val="0"/><w:webHidden/>`
      + `<w:color w:val="FF0000"/><w:rtl w:val="0"/>`
      + `<w:lang w:val="en-US"/>`
      + `<w:eastAsianLayout w:combine="0" w:vert="1"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      vanish: null, webHidden: null, rtl: null, lang: null,
      eastAsianCombine: null, eastAsianVert: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).not.toContain("<w:vanish");
    expect(xml2).not.toContain("<w:webHidden");
    expect(xml2).not.toContain("<w:rtl");
    expect(xml2).not.toContain("<w:lang");
    expect(xml2).not.toContain("<w:eastAsianLayout");
    expect(xml2).toContain(`<w:color w:val="FF0000"/>`);
  });

  test("editOfficeFile 另存复核隐藏/语言/大纲/级别字符属性落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch182-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          vanish: true, webHidden: null, rtl: null,
          lang: "zh-CN", langEastAsia: null, eastAsianCombineBrackets: "curly",
          outlineLevel: 1, bidi: true,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          vanish: null, lang: "ja-JP", eastAsianVert: false,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:vanish/>`);
    expect(xml).toContain(`<w:lang w:val="zh-CN"/>`);
    expect(xml).toContain(`w:combineBrackets="curly"`);
    expect(xml).toContain(`<w:outlineLvl w:val="1"/>`);
    expect(xml).not.toContain("<w:webHidden");
    const num = partXml(readFileSync(outPath), "word/numbering.xml");
    expect(num).toContain(`<w:lang w:val="ja-JP"/>`);
    expect(num).toContain(`w:vert="0"`);
    expect(num).not.toContain("<w:vanish");
  });
});
