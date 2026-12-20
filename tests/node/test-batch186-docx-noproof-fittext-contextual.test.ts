// 第 186 批守卫：DOCX 免拼写检查/特殊隐藏/文字适配宽度与
// 段落同样式间距/镜像缩进/抑制重叠定点编辑（本地假文件）。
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
  + `<w:pPr><w:spacing w:before="120"/><w:ind w:left="360"/><w:jc w:val="both"/></w:pPr>`
  + `<w:rPr><w:b/><w:sz w:val="24"/><w:fitText w:id="7" w:val="720"/>`
  + `<w:lang w:val="zh-CN"/></w:rPr></w:style>`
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

describe("batch186 docx noProof/specVanish/fitText/contextual", () => {
  test("样式 noProof/specVanish/fitText 按 schema 序写入，已有 fitText 的 id 保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      noProof: true, specVanish: false, fitTextTwips: 1440,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:b/><w:noProof/><w:sz w:val="24"/>`
      + `<w:fitText w:id="7" w:val="1440"/>`
      + `<w:lang w:val="zh-CN"/><w:specVanish w:val="0"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("段落 contextualSpacing/mirrorIndents/suppressOverlap 在 ind 与 jc 之间", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      contextualSpacing: true, mirrorIndents: false, suppressOverlap: true,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:spacing w:before="120"/><w:ind w:left="360"/>`
      + `<w:contextualSpacing/><w:mirrorIndents w:val="0"/>`
      + `<w:suppressOverlap/><w:jc w:val="both"/></w:pPr>`);
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      noProof: false, specVanish: true, fitTextTwips: 0,
      contextualSpacing: true, suppressOverlap: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:contextualSpacing/><w:suppressOverlap w:val="0"/></w:pPr>`
      + `<w:rPr><w:noProof w:val="0"/><w:fitText w:val="0"/><w:specVanish/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      noProof: null, specVanish: null, fitTextTwips: null,
      contextualSpacing: null, mirrorIndents: null, suppressOverlap: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    for (const tag of ["noProof", "specVanish", "fitText", "contextualSpacing", "suppressOverlap"]) {
      expect(normal).not.toContain(`<w:${tag}`);
    }
  });

  test("非法 fitTextTwips 明示报错", () => {
    const buf = fakeDocx();
    for (const bad of [-1, 31681, 1.5]) {
      expect(() => editDocxDefinitionsBuffer(buf, [{
        kind: "style", styleId: "Normal", fitTextTwips: bad,
      }])).toThrow("fitTextTwips 不合法");
      expect(() => editDocxDefinitionsBuffer(buf, [{
        kind: "numbering-level", abstractNumId: "0", ilvl: 0, fitTextTwips: bad,
      }])).toThrow("fitTextTwips 不合法");
    }
  });

  test("编号级别 noProof/specVanish/fitText 同口径，null 移除", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      noProof: true, specVanish: true, fitTextTwips: 960,
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:noProof/><w:color w:val="FF0000"/>`
      + `<w:fitText w:val="960"/><w:specVanish/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      noProof: null, specVanish: null, fitTextTwips: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).toContain(`<w:rPr><w:color w:val="FF0000"/></w:rPr>`);
  });

  test("editOfficeFile 另存复核新字段落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch186-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          noProof: true, specVanish: true, fitTextTwips: 1080,
          contextualSpacing: false, mirrorIndents: true, suppressOverlap: null,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          noProof: false, fitTextTwips: null,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:noProof/>`);
    expect(xml).toContain(`<w:specVanish/>`);
    expect(xml).toContain(`<w:fitText w:id="7" w:val="1080"/>`);
    expect(xml).toContain(`<w:contextualSpacing w:val="0"/>`);
    expect(xml).toContain(`<w:mirrorIndents/>`);
    expect(xml).not.toContain(`<w:suppressOverlap`);
    expect(partXml(readFileSync(outPath), "word/numbering.xml"))
      .toContain(`<w:noProof w:val="0"/>`);
  });
});
