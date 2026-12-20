// 第 183 批守卫：DOCX 字符缩放/位置偏移/着重号与段落文本
// 对齐/制表位、编号级别同口径字符属性定点编辑（本地假文件）。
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

describe("batch183 docx scale/position/emphasis/text-alignment/tabs", () => {
  test("样式字符缩放/位置偏移/着重号定点改，未点名属性原样保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      charScalePercent: 150, positionHalfPoints: -6, emphasis: "dot",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:b/><w:color w:val="404040"/><w:spacing w:val="20"/>`
      + `<w:w w:val="150"/><w:position w:val="-6"/><w:sz w:val="21"/>`
      + `<w:rtl/><w:em w:val="dot"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("样式段落文本对齐与制表位整表替换（升序写入），jc 未点名保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote", textAlignment: "center",
      tabStops: [
        { val: "decimal", posTwips: 2880, leader: "dot" },
        { val: "left", posTwips: 720 },
        { val: "right", posTwips: 5760, leader: "underscore" },
      ],
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/>`
      + `<w:tab w:val="decimal" w:leader="dot" w:pos="2880"/>`
      + `<w:tab w:val="right" w:leader="underscore" w:pos="5760"/></w:tabs>`
      + `<w:jc w:val="both"/><w:textAlignment w:val="center"/></w:pPr>`);
    expect(xml).not.toContain(`w:pos="360"`);
  });

  test("无 rPr/pPr 的样式补容器，null/空数组移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      charScalePercent: 80, positionHalfPoints: 4, emphasis: "circle",
      textAlignment: "baseline", tabStops: [{ val: "center", posTwips: 4680 }],
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/></w:tabs>`
      + `<w:textAlignment w:val="baseline"/></w:pPr>`
      + `<w:rPr><w:w w:val="80"/><w:position w:val="4"/><w:em w:val="circle"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      charScalePercent: null, positionHalfPoints: null, emphasis: null,
      textAlignment: null, tabStops: [],
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal).not.toContain("<w:w ");
    expect(normal).not.toContain("<w:position");
    expect(normal).not.toContain("<w:em ");
    expect(normal).not.toContain("<w:textAlignment");
    expect(normal).not.toContain("<w:tabs");
    const out3 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal", tabStops: null,
    }]);
    expect(partXml(out3.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0]).not.toContain("<w:tabs");
  });

  test("非法值明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", charScalePercent: 0 }]))
      .toThrow("charScalePercent 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", charScalePercent: 601 }]))
      .toThrow("charScalePercent 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", positionHalfPoints: 3169 }]))
      .toThrow("positionHalfPoints 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", emphasis: "star" }]))
      .toThrow("emphasis 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", textAlignment: "middle" }]))
      .toThrow("textAlignment 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", tabStops: [{ val: "justify", posTwips: 720 }],
    }])).toThrow("tabStops 对齐不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal",
      tabStops: [{ val: "left", posTwips: 720 }, { val: "right", posTwips: 720 }],
    }])).toThrow("tabStops 位置重复");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal",
      tabStops: [{ val: "left", posTwips: 720, leader: "wave" }],
    }])).toThrow("tabStops 前导符不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0, charScalePercent: 1.5,
    }])).toThrow("charScalePercent 不合法");
  });

  test("编号级别字符缩放/位置偏移/着重号同口径", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      charScalePercent: 200, positionHalfPoints: 2, emphasis: "underDot",
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:color w:val="FF0000"/><w:w w:val="200"/>`
      + `<w:position w:val="2"/><w:em w:val="underDot"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      charScalePercent: null, positionHalfPoints: null, emphasis: null,
    }]);
    const xml2 = partXml(out2.buffer, "word/numbering.xml");
    expect(xml2).not.toContain("<w:w ");
    expect(xml2).not.toContain("<w:position");
    expect(xml2).not.toContain("<w:em ");
    expect(xml2).toContain(`<w:color w:val="FF0000"/>`);
  });

  test("editOfficeFile 另存复核缩放/对齐/制表位/级别字符属性落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch183-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          charScalePercent: 120, positionHalfPoints: null, emphasis: "comma",
          textAlignment: "top",
          tabStops: [{ val: "bar", posTwips: 1440 }, { val: "left", posTwips: 720, leader: "none" }],
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          charScalePercent: null, positionHalfPoints: -2, emphasis: "none",
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:w w:val="120"/>`);
    expect(xml).toContain(`<w:em w:val="comma"/>`);
    expect(xml).toContain(`<w:textAlignment w:val="top"/>`);
    expect(xml).toContain(`<w:tab w:val="left" w:leader="none" w:pos="720"/>`);
    expect(xml).not.toContain("<w:position");
    const num = partXml(readFileSync(outPath), "word/numbering.xml");
    expect(num).toContain(`<w:position w:val="-2"/>`);
    expect(num).toContain(`<w:em w:val="none"/>`);
    expect(num).not.toContain("<w:w ");
  });
});
