// 第 184 批守卫：DOCX 字距调整/合字/数字形式与段落自动间距/
// 避头尾、编号级别同口径字符属性定点编辑（本地假文件）。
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
  + `<w:pPr><w:tabs><w:tab w:val="left" w:pos="360"/></w:tabs><w:jc w:val="both"/></w:pPr>`
  + `<w:rPr><w:b/><w:color w:val="404040"/><w:spacing w:val="20"/><w:sz w:val="21"/><w:rtl/></w:rPr></w:style>`
  + `</w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x"`
  + ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w15">`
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

describe("batch184 docx kern/ligatures/numform/autospace/kinsoku", () => {
  test("样式字距调整与 w14 合字/数字形式定点改，根元素补命名空间声明", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      kernHalfPoints: 28, ligatures: "standardContextual",
      numForm: "lining", numSpacing: "tabular", contextualAlternates: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toStartWith(
      `<w:styles xmlns:w="x"`
      + ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"`
      + ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
      + ` mc:Ignorable="w14">`);
    expect(xml).toContain(
      `<w:rPr><w:b/><w:color w:val="404040"/><w:spacing w:val="20"/>`
      + `<w:kern w:val="28"/><w:sz w:val="21"/><w:rtl/>`
      + `<w14:ligatures w14:val="standardContextual"/>`
      + `<w14:numForm w14:val="lining"/><w14:numSpacing w14:val="tabular"/>`
      + `<w14:contextualAlternates w14:val="0"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
    // 已有 w14 元素原地改值，不重复添加。
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Quote", ligatures: "none",
    }]);
    const xml2 = partXml(out2.buffer, "word/styles.xml");
    expect(xml2).toContain(`<w14:ligatures w14:val="none"/>`);
    expect(xml2.split("w14:ligatures")).toHaveLength(2);
    expect(xml2.split(`mc:Ignorable="w14"`)).toHaveLength(2);
  });

  test("样式段落自动间距/避头尾开关按 schema 序写入，jc 未点名保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      kinsoku: true, overflowPunct: false, topLinePunct: true,
      autoSpaceDE: true, autoSpaceDN: false,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:tabs><w:tab w:val="left" w:pos="360"/></w:tabs>`
      + `<w:kinsoku/><w:overflowPunct w:val="0"/><w:topLinePunct/>`
      + `<w:autoSpaceDE/><w:autoSpaceDN w:val="0"/>`
      + `<w:jc w:val="both"/></w:pPr>`);
    expect(xml).not.toContain("xmlns:w14");
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      kernHalfPoints: 24, ligatures: "standard", numForm: "oldStyle",
      kinsoku: false, autoSpaceDE: true,
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:kinsoku w:val="0"/><w:autoSpaceDE/></w:pPr>`
      + `<w:rPr><w:kern w:val="24"/>`
      + `<w14:ligatures w14:val="standard"/><w14:numForm w14:val="oldStyle"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      kernHalfPoints: null, ligatures: null, numForm: null,
      kinsoku: null, autoSpaceDE: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal).not.toContain("<w:kern");
    expect(normal).not.toContain("<w14:ligatures");
    expect(normal).not.toContain("<w14:numForm");
    expect(normal).not.toContain("<w:kinsoku");
    expect(normal).not.toContain("<w:autoSpaceDE");
    // 只移除/不写 w14 时不给根元素加命名空间声明。
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote", kernHalfPoints: null, ligatures: null,
    }]);
    expect(partXml(out3.buffer, "word/styles.xml")).toStartWith(`<w:styles xmlns:w="x">`);
  });

  test("非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", kernHalfPoints: -1 }]))
      .toThrow("kernHalfPoints 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", kernHalfPoints: 3277 }]))
      .toThrow("kernHalfPoints 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", kernHalfPoints: 1.5 }]))
      .toThrow("kernHalfPoints 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", ligatures: "fancy" }]))
      .toThrow("ligatures 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", numForm: "roman" }]))
      .toThrow("numForm 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", numSpacing: "wide" }]))
      .toThrow("numSpacing 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0, ligatures: "standardFancy",
    }])).toThrow("ligatures 不合法");
  });

  test("编号级别字距调整与 w14 字段同口径，Ignorable 追加 w14 不覆盖", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      kernHalfPoints: 20, ligatures: "all", numForm: "oldStyle",
      numSpacing: "proportional", contextualAlternates: true,
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toStartWith(
      `<w:numbering xmlns:w="x"`
      + ` xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
      + ` mc:Ignorable="w15 w14"`
      + ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">`);
    expect(xml).toContain(
      `<w:rPr><w:color w:val="FF0000"/><w:kern w:val="20"/>`
      + `<w14:ligatures w14:val="all"/><w14:numForm w14:val="oldStyle"/>`
      + `<w14:numSpacing w14:val="proportional"/>`
      + `<w14:contextualAlternates w14:val="1"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      kernHalfPoints: null, ligatures: null, numForm: null,
      numSpacing: null, contextualAlternates: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).not.toContain("<w:kern");
    expect(xml2).not.toContain("<w14:");
    expect(xml2).toContain(`<w:color w:val="FF0000"/>`);
  });

  test("editOfficeFile 另存复核字距/合字/自动间距/级别字段落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch184-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          kernHalfPoints: 32, ligatures: "historical", numForm: "default",
          numSpacing: "default", contextualAlternates: true,
          autoSpaceDE: false, autoSpaceDN: true, kinsoku: true,
          overflowPunct: true, topLinePunct: false,
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          kernHalfPoints: null, ligatures: "discretionary",
          numForm: null, numSpacing: null, contextualAlternates: null,
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:kern w:val="32"/>`);
    expect(xml).toContain(`<w14:ligatures w14:val="historical"/>`);
    expect(xml).toContain(`<w:autoSpaceDE w:val="0"/>`);
    expect(xml).toContain(`<w:kinsoku/>`);
    const num = partXml(readFileSync(outPath), "word/numbering.xml");
    expect(num).toContain(`<w14:ligatures w14:val="discretionary"/>`);
    expect(num).not.toContain("<w:kern");
  });
});
