// 第 188 批守卫：DOCX 字符样式引用/字符边框/字符底纹与
// 段落编号引用 numPr/节属性 sectPr 定点编辑（本地假文件）。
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
  + `<w:pPr><w:keepNext/><w:widowControl/>`
  + `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>`
  + `<w:spacing w:before="120"/>`
  + `<w:sectPr><w:headerReference w:type="default" w:id="rId9"/>`
  + `<w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/>`
  + `<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/>`
  + `<w:cols w:space="720"/><w:titlePg/></w:sectPr></w:pPr>`
  + `<w:rPr><w:b/><w:color w:val="333333"/><w:u w:val="single"/>`
  + `<w:bdr w:val="single" w:sz="4" w:space="1" w:color="FF0000"/>`
  + `<w:vertAlign w:val="superscript"/></w:rPr></w:style>`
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

describe("batch188 docx rStyle/bdr/shd/numPr/sectPr", () => {
  test("样式 rStyle 排 rPr 首位，字符边框逐属性改、底纹写入", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      runStyle: "Emphasis",
      charBorderStyle: "double", charBorderSizeEighths: 12,
      charBorderColor: null, charShadingFill: "FFF2CC",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:rPr><w:rStyle w:val="Emphasis"/><w:b/>`
      + `<w:color w:val="333333"/><w:u w:val="single"/>`
      + `<w:bdr w:val="double" w:sz="12" w:space="1"/>`
      + `<w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/>`
      + `<w:vertAlign w:val="superscript"/></w:rPr>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("段落 numPr/sectPr 逐字段改，未点名字段与页眉引用保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Quote",
      numPr: { ilvl: 2 },
      sectPr: {
        type: "nextPage", orient: "landscape",
        marginLeftTwips: 720, marginGutterTwips: 360,
        colsNum: 2, titlePg: false,
      },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:numPr><w:ilvl w:val="2"/><w:numId w:val="3"/></w:numPr>`);
    expect(xml).toContain(
      `<w:sectPr><w:headerReference w:type="default" w:id="rId9"/>`
      + `<w:type w:val="nextPage"/>`
      + `<w:pgSz w:w="11906" w:h="16838" w:orient="landscape"/>`
      + `<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="720" w:gutter="360"/>`
      + `<w:cols w:space="720" w:num="2"/>`
      + `<w:titlePg w:val="0"/></w:sectPr>`);
  });

  test("无 rPr/pPr 的样式补容器，null 移除不留空壳元素", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      runStyle: "Strong", charBorderStyle: "single",
      charBorderSizeEighths: 4, charShadingFill: "DDEBF7",
      numPr: { ilvl: 0, numId: 5 },
      sectPr: { pageWidthTwips: 11906, marginTopTwips: -720, colsNum: 1 },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr>`
      + `<w:sectPr><w:pgSz w:w="11906"/><w:pgMar w:top="-720"/>`
      + `<w:cols w:num="1"/></w:sectPr></w:pPr>`
      + `<w:rPr><w:rStyle w:val="Strong"/>`
      + `<w:bdr w:val="single" w:sz="4"/>`
      + `<w:shd w:val="clear" w:color="auto" w:fill="DDEBF7"/></w:rPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      runStyle: null, charBorderStyle: null, charBorderSizeEighths: null,
      charShadingFill: null, numPr: null, sectPr: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    for (const tag of ["rStyle", "bdr", "shd", "numPr", "sectPr"]) {
      expect(normal).not.toContain(`<w:${tag}`);
    }
    // numPr/sectPr 字段逐个移除到空也不留空元素。
    const out3 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal",
      numPr: { ilvl: null, numId: null },
      sectPr: { pageWidthTwips: null, marginTopTwips: null, colsNum: null },
    }]);
    const normal3 = partXml(out3.buffer, "word/styles.xml")
      .split(`w:styleId="Quote"`)[0] as string;
    expect(normal3).not.toContain(`<w:numPr`);
    expect(normal3).not.toContain(`<w:sectPr`);
  });

  test("非法 rStyle/边框/底纹/numPr/sectPr 与空对象明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", runStyle: "  ",
    }])).toThrow("runStyle 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", charBorderStyle: "zigzag",
    }])).toThrow("charBorderStyle 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", charBorderSizeEighths: 97,
    }])).toThrow("charBorderSizeEighths 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      charShadingFill: "red",
    }])).toThrow("charShadingFill 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", numPr: {},
    }])).toThrow("numPr 没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", numPr: { ilvl: 9 },
    }])).toThrow("numPr.ilvl 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", numPr: { numId: -1 },
    }])).toThrow("numPr.numId 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", sectPr: {},
    }])).toThrow("sectPr 没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", sectPr: { type: "chapter" },
    }])).toThrow("sectPr.type 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", sectPr: { orient: "square" },
    }])).toThrow("sectPr.orient 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", sectPr: { colsNum: 0 },
    }])).toThrow("sectPr.colsNum 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "Normal", sectPr: { marginLeftTwips: -1 },
    }])).toThrow("sectPr.marginLeftTwips 不合法");
  });

  test("编号级别 rStyle/字符边框/底纹同口径，null 移除", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      runStyle: "ListChar", charBorderStyle: "single",
      charBorderSpace: 2, charShadingFill: "E2EFDA",
    }]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(
      `<w:rPr><w:rStyle w:val="ListChar"/><w:color w:val="FF0000"/>`
      + `<w:bdr w:val="single" w:space="2"/>`
      + `<w:shd w:val="clear" w:color="auto" w:fill="E2EFDA"/></w:rPr>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "numbering-level", abstractNumId: "0", ilvl: 0,
      runStyle: null, charBorderStyle: null, charBorderSpace: null,
      charShadingFill: null,
    }]);
    expect(partXml(out2.buffer, "word/numbering.xml"))
      .toContain(`<w:rPr><w:color w:val="FF0000"/></w:rPr>`);
  });

  test("editOfficeFile 另存复核新字段落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch188-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        {
          kind: "style", styleId: "Quote",
          runStyle: "Emphasis", charBorderColor: "00B050",
          charShadingFill: null,
          numPr: { numId: 0 },
          sectPr: { type: null, marginHeaderTwips: 720, titlePg: null },
        },
        {
          kind: "numbering-level", abstractNumId: "0", ilvl: 0,
          runStyle: null, charBorderStyle: "dotted",
        },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:rStyle w:val="Emphasis"/>`);
    expect(xml).toContain(`w:color="00B050"`);
    expect(xml).toContain(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>`);
    expect(xml).not.toContain(`<w:type w:val="continuous"/>`);
    expect(xml).toContain(`w:header="720"`);
    expect(xml).not.toContain(`<w:titlePg`);
    expect(partXml(readFileSync(outPath), "word/numbering.xml"))
      .toContain(`<w:bdr w:val="dotted"/>`);
  });
});
