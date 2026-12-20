// 第 185 批守卫：DOCX 风格集/字符变体与段落对齐网格/断字
// 控制、编号级别同口径字符属性定点编辑（本地假文件）。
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
  + `<w:pPr><w:tabs><w:tab w:val="left" w:pos="360"/></w:tabs><w:kinsoku/>`
  + `<w:autoSpaceDE/><w:spacing w:before="120"/><w:jc w:val="both"/></w:pPr>`
  + `<w:rPr><w:b/><w:color w:val="404040"/>`
  + `<w14:ligatures w14:val="standard"/></w:rPr></w:style>`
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

describe("batch185 docx stylistic sets/grid/hyphens", () => {
  test("样式风格集升序写入 w14，根元素补命名空间声明，已有元素原地改", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote", stylisticSets: [3, 1, 20],
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toStartWith(
      `<w:styles xmlns:w="x"`
      + ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"`
      + ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
      + ` mc:Ignorable="w14">`);
    expect(xml).toContain(
      `<w:rPr><w:b/><w:color w:val="404040"/>`
      + `<w14:ligatures w14:val="standard"/>`
      + `<w14:stylisticSets w14:val="1 3 20"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Quote", stylisticSets: [2],
    }]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    expect(xml2).toContain(`<w14:stylisticSets w14:val="2"/>`);
    expect(xml2.split("w14:stylisticSets")).toHaveLength(2);
    expect(xml2.split(`mc:Ignorable="w14"`)).toHaveLength(2);
  });

  test("段落对齐网格/断字开关按 schema 序写入，未点名保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      suppressAutoHyphens: true, wordWrap: false,
      adjustRightInd: true, snapToGrid: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:tabs><w:tab w:val="left" w:pos="360"/></w:tabs>`
      + `<w:suppressAutoHyphens/><w:kinsoku/><w:wordWrap w:val="0"/>`
      + `<w:autoSpaceDE/><w:adjustRightInd/><w:snapToGrid w:val="0"/>`
      + `<w:spacing w:before="120"/><w:jc w:val="both"/></w:pPr>`);
    expect(xml).not.toContain("xmlns:w14");
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      stylisticSets: [5], snapToGrid: true, suppressAutoHyphens: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:suppressAutoHyphens w:val="0"/><w:snapToGrid/></w:pPr>`
      + `<w:rPr><w14:stylisticSets w14:val="5"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      stylisticSets: null, snapToGrid: null, suppressAutoHyphens: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal).not.toContain("<w14:stylisticSets");
    expect(normal).not.toContain("<w:snapToGrid");
    expect(normal).not.toContain("<w:suppressAutoHyphens");
    // 只移除/不写 w14 时不给根元素加命名空间声明。
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote", stylisticSets: null, wordWrap: null,
    }]);
    expect(partXml(out3.buffer, "word/styles.xml")).toStartWith(`<w:styles xmlns:w="x">`);
  });

  test("非法风格集明示报错", () => {
    const buf = fakeDocx();
    for (const bad of [[], [0], [21], [1, 1], [1.5], Array.from({ length: 21 }, (_, i) => i + 1)]) {
      expect(() => editDocxDefinitionsBuffer(buf, [{
        kind: "style", styleId: "Normal", stylisticSets: bad,
      }])).toThrow("stylisticSets 不合法");
    }
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0, stylisticSets: [99],
    }])).toThrow("stylisticSets 不合法");
  });

  test("编号级别风格集同口径，null 移除", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      stylisticSets: [7, 2],
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toStartWith(
      `<w:numbering xmlns:w="x"`
      + ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"`
      + ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
      + ` mc:Ignorable="w14">`);
    expect(xml).toContain(
      `<w:rPr><w:color w:val="FF0000"/>`
      + `<w14:stylisticSets w14:val="2 7"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0, stylisticSets: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).not.toContain("<w14:");
    expect(xml2).toContain(`<w:color w:val="FF0000"/>`);
  });

  test("editOfficeFile 另存复核风格集/网格/断字/级别字段落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch185-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          stylisticSets: [4, 1], snapToGrid: true, adjustRightInd: false,
          suppressAutoHyphens: true, wordWrap: true,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          stylisticSets: null,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w14:stylisticSets w14:val="1 4"/>`);
    expect(xml).toContain(`<w:snapToGrid/>`);
    expect(xml).toContain(`<w:adjustRightInd w:val="0"/>`);
    expect(xml).toContain(`<w:suppressAutoHyphens/>`);
    expect(xml).toContain(`<w:wordWrap/>`);
    expect(partXml(readFileSync(outPath), "word/numbering.xml")).not.toContain("<w14:");
  });
});
