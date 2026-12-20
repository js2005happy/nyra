// 第 191 批守卫：DOCX 表格行样式 trPr 与条件表格样式
// tblStylePr 定点编辑（本地假文件）。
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
  + `<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>`
  + `<w:trPr><w:cnfStyle w:val="100000000000"/><w:trHeight w:val="300" w:hRule="atLeast"/></w:trPr>`
  + `<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr>`
  + `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="D9D9D9"/></w:tcPr></w:tblStylePr>`
  + `<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:tcPr></w:tblStylePr>`
  + `</w:style></w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl>`
  + `</w:abstractNum></w:numbering>`;

function fakeDocx(styles = stylesXml): Buffer {
  return createZip([
    { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>` },
    { name: "word/styles.xml", data: styles },
    { name: "word/numbering.xml", data: numberingXml },
  ]);
}
const partXml = (buf: Buffer, name: string) =>
  readZipEntries(buf).find((e) => e.name === name)?.data.toString("utf-8") ?? "";

describe("batch191 docx trPr/tblStylePr", () => {
  test("trPr 逐字段改：行高/规则/断行/标题行/隐藏/对齐/间距/跳格，未点名 cnfStyle 保留", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      trPr: {
        heightTwips: 450, heightRule: "exact", cantSplit: true,
        header: true, hidden: false, alignment: "center",
        cellSpacingTwips: 20, gridBefore: 1, gridAfter: 2,
      },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:trPr><w:cnfStyle w:val="100000000000"/>`
      + `<w:gridBefore w:val="1"/><w:gridAfter w:val="2"/>`
      + `<w:cantSplit/><w:trHeight w:val="450" w:hRule="exact"/>`
      + `<w:tblHeader/><w:tblCellSpacing w:w="20" w:type="dxa"/>`
      + `<w:jc w:val="center"/><w:hidden w:val="0"/></w:trPr>`);
    // trPr 排 tblPr 后、条件段前。
    expect(xml.indexOf("<w:tblPr>")).toBeLessThan(xml.indexOf("<w:trPr>"));
    expect(xml.indexOf("<w:trPr>")).toBeLessThan(xml.indexOf("<w:tblStylePr"));
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
  });

  test("无 trPr 的样式补容器，null 整段移除、逐字段 null 不留空壳", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "Normal", trPr: { header: true, heightTwips: 240 },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:name w:val="Normal"/><w:trPr><w:trHeight w:val="240"/><w:tblHeader/></w:trPr>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "Normal", trPr: null,
    }]);
    const normal = partXml(out2.buffer, "word/styles.xml")
      .split(`w:styleId="GridTable"`)[0] as string;
    expect(normal).not.toContain("<w:trPr");
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      trPr: { heightTwips: null, heightRule: null },
    }]);
    const grid = partXml(out3.buffer, "word/styles.xml");
    expect(grid).toContain(`<w:trPr><w:cnfStyle w:val="100000000000"/></w:trPr>`);
    expect(grid).not.toContain("trHeight");
  });

  test("tblStylePr 改现有段：对齐/粗斜字号字色/嵌套 tcPr，其余 type 段原样", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tblStylePr: {
        type: "firstRow", alignment: "center", italic: true,
        fontSizeHalfPoints: 28, color: "FF0000",
        tcPr: { shadingFill: "BDD7EE", verticalAlignment: "center" },
        trPr: { header: true },
      },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:tblStylePr w:type="firstRow"><w:pPr><w:jc w:val="center"/></w:pPr>`
      + `<w:rPr><w:b/><w:i/><w:color w:val="FF0000"/><w:sz w:val="28"/></w:rPr>`
      + `<w:trPr><w:tblHeader/></w:trPr>`
      + `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="BDD7EE"/>`
      + `<w:vAlign w:val="center"/></w:tcPr></w:tblStylePr>`);
    expect(xml).toContain(
      `<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:tcPr></w:tblStylePr>`);
  });

  test("tblStylePr 新建段追加末尾、remove 移除、改空整段不留空壳", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "lastRow", bold: true, tcPr: { shadingFill: "FFF2CC" } },
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(
      `<w:tblStylePr w:type="band1Horz">`
      + `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:tcPr></w:tblStylePr>`
      + `<w:tblStylePr w:type="lastRow"><w:rPr><w:b/></w:rPr>`
      + `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/></w:tcPr></w:tblStylePr>`
      + `</w:style>`);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "lastRow", remove: true },
    }]);
    expect(partXml(out2.buffer, "word/styles.xml")).not.toContain(`w:type="lastRow"`);
    // 字段全 null 改空：整段移除不留空壳。
    const out3 = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "band1Horz", tcPr: null },
    }]);
    expect(partXml(out3.buffer, "word/styles.xml")).not.toContain(`w:type="band1Horz"`);
  });

  test("样式级编辑不误改条件段内同名子段", () => {
    // 样式级无 tcPr、条件段有 tcPr：样式级 tcPr 应新建在条件段前。
    const out = editDocxDefinitionsBuffer(fakeDocx(), [{
      kind: "style", styleId: "GridTable",
      tcPr: { verticalAlignment: "bottom" },
      alignment: "right",
    }]);
    const xml = partXml(out.buffer, "word/styles.xml");
    expect(xml).toContain(`<w:pPr><w:jc w:val="right"/></w:pPr>`);
    expect(xml.indexOf(`<w:tcPr><w:vAlign w:val="bottom"/></w:tcPr>`))
      .toBeLessThan(xml.indexOf("<w:tblStylePr"));
    // 条件段底纹未被样式级编辑动过。
    expect(xml).toContain(`w:fill="D9D9D9"`);
    expect(xml).toContain(`w:fill="F2F2F2"`);
  });

  test("非法 trPr/tblStylePr 明示报错，重复段拒绝猜改", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", trPr: {},
    }])).toThrow("trPr 没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", trPr: { heightRule: "fixed" },
    }])).toThrow("trPr.heightRule 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", trPr: { gridBefore: 64 },
    }])).toThrow("trPr.gridBefore 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblStylePr: { type: "middleRow", bold: true },
    }])).toThrow("tblStylePr.type 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable", tblStylePr: { type: "firstRow" },
    }])).toThrow("tblStylePr 没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "firstRow", remove: true, bold: true },
    }])).toThrow("remove=true 时不能同时给改字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "lastCol", remove: true },
    }])).toThrow("条件表格样式 lastCol 不存在");
    expect(() => editDocxDefinitionsBuffer(buf, [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "firstRow", tcPr: { gridSpan: 0 } },
    }])).toThrow("tcPr.gridSpan 不合法");
    const dup = fakeDocx(stylesXml.replace(
      `<w:tblStylePr w:type="band1Horz">`, `<w:tblStylePr w:type="firstRow">`));
    expect(() => editDocxDefinitionsBuffer(dup, [{
      kind: "style", styleId: "GridTable",
      tblStylePr: { type: "firstRow", bold: false },
    }])).toThrow("有 2 段定义，拒绝猜改");
  });

  test("editOfficeFile 另存复核 trPr/tblStylePr 落地，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch191-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [{
        kind: "style", styleId: "GridTable",
        trPr: { heightTwips: 360, cantSplit: false },
        tblStylePr: {
          type: "firstCol", bold: true, alignment: "left",
          tcPr: { shadingFill: "E2EFDA" }, trPr: { hidden: false },
        },
      }, {
        kind: "style", styleId: "GridTable",
        tblStylePr: { type: "band1Horz", remove: true },
      }],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(2);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const xml = partXml(readFileSync(outPath), "word/styles.xml");
    expect(xml).toContain(`<w:trHeight w:val="360" w:hRule="atLeast"/>`);
    expect(xml).toContain(`<w:cantSplit w:val="0"/>`);
    expect(xml).toContain(`<w:tblStylePr w:type="firstCol">`);
    expect(xml).not.toContain(`w:type="band1Horz"`);
  });
});
