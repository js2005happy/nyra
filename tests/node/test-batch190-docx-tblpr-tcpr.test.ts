// 第 190 批守卫：DOCX 表格样式 tblPr/单元格样式 tcPr 定点编辑
// （本地假文件）。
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
  + `<w:style w:type="table" w:styleId="GridTable"><w:name w:val="Grid Table"/>`
  + `<w:pPr><w:spacing w:after="0"/></w:pPr>`
  + `<w:tblPr><w:tblW w:w="0" w:type="auto"/>`
  + `<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>`
  + `<w:start w:val="double" w:sz="12"/></w:tblBorders>`
  + `<w:tblLook w:val="04A0" w:firstRow="1" w:noVBand="1"/></w:tblPr>`
  + `<w:tcPr><w:tcW w:w="1000" w:type="dxa"/><w:vAlign w:val="top"/></w:tcPr>`
  + `</w:style></w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl>`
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

describe("batch190 docx tblPr/tcPr", () => {
  test("tblPr 逐字段改：宽度/对齐/缩进/布局/底纹/边框六边/边距/带状/外观/标题，未点名 start 边保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tblPr: {
        widthTwips: 5000, widthType: "pct", alignment: "center",
        indentTwips: 120, cellSpacingTwips: 40, layout: "fixed",
        shadingFill: "D9E2F3", borderStyle: "double", borderSizeEighths: 8,
        borderColor: "FF0000", borderSpace: 1,
        cellMarginTopTwips: 60, cellMarginLeftTwips: 108,
        rowBandSize: 1, colBandSize: 2, bidiVisual: true, overlap: "never",
        lookLastRow: true, lookNoVBand: false,
        caption: "成绩表", description: "各科成绩汇总",
      },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:tblOverlap w:val="never"/><w:bidiVisual/>`);
    expect(xml).toContain(`<w:tblStyleRowBandSize w:val="1"/><w:tblStyleColBandSize w:val="2"/>`);
    expect(xml).toContain(`<w:tblW w:w="5000" w:type="pct"/><w:jc w:val="center"/>`);
    expect(xml).toContain(`<w:tblCellSpacing w:w="40" w:type="dxa"/>`);
    expect(xml).toContain(`<w:tblInd w:w="120" w:type="dxa"/>`);
    for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"]) {
      expect(xml).toContain(
        `<w:${side} w:val="double" w:sz="8" w:space="1" w:color="FF0000"/>`);
    }
    // 未点名的 start 边原样保留在六边之后。
    expect(xml).toContain(`<w:start w:val="double" w:sz="12"/></w:tblBorders>`);
    expect(xml).toContain(`<w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/>`);
    expect(xml).toContain(`<w:tblLayout w:type="fixed"/>`);
    expect(xml).toContain(
      `<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="108" w:type="dxa"/></w:tblCellMar>`);
    // tblLook：firstRow 保留、lastRow 开、noVBand 关，未点名
    // firstColumn 位保留，val 位掩码同步 0020|0040|0080=00E0。
    expect(xml).toContain(`w:val="00E0"`);
    expect(xml).toContain(`w:firstRow="1"`);
    expect(xml).toContain(`w:lastRow="1"`);
    expect(xml).toContain(`w:noVBand="0"`);
    expect(xml).toContain(
      `<w:tblCaption w:val="成绩表"/><w:tblDescription w:val="各科成绩汇总"/>`);
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("tcPr 逐字段改：宽度/跨列/底纹/边框/边距/垂直对齐/开关/文字方向，排 tblPr 后", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tcPr: {
        widthTwips: 2000, gridSpan: 2, shadingFill: "FFF2CC",
        borderStyle: "single", borderSizeEighths: 4, borderColor: "auto",
        marginTopTwips: 30, marginRightTwips: 90,
        verticalAlignment: "center", noWrap: true, fitText: false,
        hideMark: true, textDirection: "tbRl",
      },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml.indexOf("<w:tblPr>")).toBeLessThan(xml.indexOf("<w:tcPr>"));
    expect(xml).toContain(`<w:tcW w:w="2000" w:type="dxa"/><w:gridSpan w:val="2"/>`);
    expect(xml).toContain(`<w:insideV w:val="single" w:sz="4" w:color="auto"/>`);
    expect(xml).toContain(`<w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/>`);
    expect(xml).toContain(`<w:noWrap/>`);
    expect(xml).toContain(
      `<w:tcMar><w:top w:w="30" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar>`);
    expect(xml).toContain(`<w:textDirection w:val="tbRl"/><w:tcFitText w:val="0"/>`);
    expect(xml).toContain(`<w:vAlign w:val="center"/><w:hideMark/>`);
  });

  test("无 tblPr/tcPr 的样式补容器排 pPr 后，null 整段移除、逐字段 null 不留空壳", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal",
      tblPr: { alignment: "left", lookFirstColumn: true },
      tcPr: { verticalAlignment: "bottom" },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/>`
      + `<w:tblPr><w:jc w:val="left"/>`
      + `<w:tblLook w:firstColumn="1" w:val="0080"/></w:tblPr>`
      + `<w:tcPr><w:vAlign w:val="bottom"/></w:tcPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal", tblPr: null, tcPr: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="GridTable"`)[0] as string;
    expect(normal).not.toContain("<w:tblPr");
    expect(normal).not.toContain("<w:tcPr");
    // 逐字段 null：边框/底纹/外观开关全移除不留空容器。
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tblPr: {
        borderStyle: null, borderSizeEighths: null,
        borderSpace: null, borderColor: null,
        lookFirstRow: null, lookNoVBand: null, widthTwips: null, widthType: null,
      },
    }]);
    const grid = partXml(out3.buffer, "word/styles.xml");
    // firstRow/noVBand 属性移除；val 里未点名的 firstColumn 位保留。
    expect(grid).toContain(`<w:tblLook w:val="0080"/>`);
    expect(grid).not.toContain("<w:tblW");
    // start 边未点名保留，tblBorders 不空。
    expect(grid).toContain(`<w:start w:val="double" w:sz="12"/>`);
    expect(grid).not.toContain(`<w:top `);
  });

  test("非法 tblPr/tcPr 字段与空对象明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblPr: {},
    }])).toThrow("tblPr 没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tcPr: {},
    }])).toThrow("tcPr 没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblPr: { widthType: "em" },
    }])).toThrow("tblPr.widthType 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblPr: { alignment: "justify" },
    }])).toThrow("tblPr.alignment 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblPr: { layout: "grid" },
    }])).toThrow("tblPr.layout 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblPr: { borderStyle: "zigzag" },
    }])).toThrow("borderStyle 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblPr: { caption: "  " },
    }])).toThrow("tblPr.caption 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tcPr: { gridSpan: 0 },
    }])).toThrow("tcPr.gridSpan 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tcPr: { verticalAlignment: "middle" },
    }])).toThrow("tcPr.verticalAlignment 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tcPr: { textDirection: "diagonal" },
    }])).toThrow("tcPr.textDirection 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tcPr: { marginTopTwips: -5 },
    }])).toThrow("tcPr.marginTopTwips 不合法");
  });

  test("editOfficeFile 另存复核 tblPr/tcPr 落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch190-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [{
        kind: "style", styleId: "GridTable",
        tblPr: {
          alignment: "right", shadingFill: "E2EFDA",
          lookFirstRow: false, caption: "汇总&明细",
          cellMarginBottomTwips: 45,
        },
        tcPr: { gridSpan: 3, noWrap: false, textDirection: "lrTb" },
      }],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(1);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:jc w:val="right"/>`);
    expect(xml).toContain(`w:fill="E2EFDA"`);
    expect(xml).toContain(`<w:tblCaption w:val="汇总&amp;明细"/>`);
    expect(xml).toContain(`<w:gridSpan w:val="3"/>`);
    expect(xml).toContain(`<w:noWrap w:val="0"/>`);
  });

  test("只给 tblPr/tcPr 也算有改动（不报无字段）", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "style", styleId: "GridTable", tblPr: { layout: "autofit" } },
      { kind: "style", styleId: "GridTable", tcPr: { hideMark: false } },
    ]);
    expect(out.applied).toHaveLength(2);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:tblLayout w:type="autofit"/>`);
    expect(xml).toContain(`<w:hideMark w:val="0"/>`);
  });
});
