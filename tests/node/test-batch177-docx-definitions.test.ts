// 第 177 批守卫：DOCX 样式/编号定义定点编辑（改名/basedOn、
// 编号级别 numFmt/lvlText/start、实例重映射，本地假文件）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editDocxDefinitionsBuffer, editOfficeFile, inspectOfficeBuffer, readZipEntries,
} from "../../src/officeEdit.ts";

const stylesXml = `<w:styles xmlns:w="x">`
  + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>`
  + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/></w:style>`
  + `<w:style w:type="character" w:styleId="Emph"/>`
  + `</w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>`
  + `<w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>`
  + `</w:abstractNum>`
  + `<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum>`
  + `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`
  + `<w:num w:numId="2"/>`
  + `</w:numbering>`;

function fakeDocx(): Buffer {
  return createZip([
    { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>` },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/numbering.xml", data: numberingXml },
  ]);
}
const partXml = (buf: Buffer, name: string) =>
  readZipEntries(buf).find((e) => e.name === name)?.data.toString("utf-8") ?? "";

describe("batch177 docx style/numbering definitions", () => {
  test("样式改名 + basedOn 改/移除，缺 name 的样式补 name", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "style", styleId: "Heading1", name: "标题一 & <草稿>" },
      { kind: "style", styleId: "Emph", name: "强调", basedOn: "Normal" },
    ]);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.styles.find((s) => s.styleId === "Heading1")?.name).toBe("标题一 & <草稿>");
    expect(view.styles.find((s) => s.styleId === "Emph")).toMatchObject({ name: "强调", basedOn: "Normal" });
    // 未改部件字节原样。
    expect(partXml(out.buffer, "word/numbering.xml")).toBe(numberingXml);
    const out2 = editDocxDefinitionsBuffer(out.buffer, [
      { kind: "style", styleId: "Heading1", basedOn: null },
    ]);
    expect(inspectOfficeBuffer(out2.buffer).styles.find((s) => s.styleId === "Heading1")?.basedOn).toBeNull();
    expect(partXml(out2.buffer, "word/styles.xml")).toContain(`<w:next w:val="Normal"/>`);
  });

  test("样式不存在/basedOn 不存在/自引用/成环/无字段明示报错", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Nope", name: "x" }]))
      .toThrow("样式不存在");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Emph", basedOn: "Nope" }]))
      .toThrow("basedOn 样式不存在");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Emph", basedOn: "Emph" }]))
      .toThrow("不能是自己");
    // Normal basedOn Heading1，而 Heading1 basedOn Normal → 成环。
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Normal", basedOn: "Heading1" }]))
      .toThrow("成环");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Emph" }]))
      .toThrow("没有要改的字段");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "style", styleId: "Emph", name: "  " }]))
      .toThrow("样式名");
  });

  test("编号级别 numFmt/lvlText/start 定点改，缺 start 补上", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "numbering-level", abstractNumId: "0", ilvl: 0, numFmt: "lowerRoman", lvlText: "(%1)", start: 3 },
      { kind: "numbering-level", abstractNumId: "0", ilvl: 1, start: 0 },
    ]);
    const xml = partXml(out.buffer, "word/numbering.xml");
    expect(xml).toContain(`<w:start w:val="3"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%1)"/>`);
    expect(xml).toContain(`<w:lvl w:ilvl="1"><w:start w:val="0"/><w:numFmt w:val="bullet"/>`);
    expect(partXml(out.buffer, "word/styles.xml")).toBe(stylesXml);
  });

  test("编号定义/级别不存在、非法值明示报错不新增", () => {
    const buf = fakeDocx();
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "9", ilvl: 0, numFmt: "decimal" }]))
      .toThrow("编号定义不存在");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "1", ilvl: 5, numFmt: "decimal" }]))
      .toThrow("没有第 5 级");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 9, numFmt: "decimal" }]))
      .toThrow("ilvl 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0, numFmt: "bad fmt!" }]))
      .toThrow("numFmt 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0, start: -1 }]))
      .toThrow("start 不合法");
    expect(() => editDocxDefinitionsBuffer(buf, [{ kind: "numbering-level", abstractNumId: "0", ilvl: 0 }]))
      .toThrow("没有要改的字段");
  });

  test("编号实例重映射（含无 abstractNumId 的实例补上），目标不存在报错", () => {
    const out = editDocxDefinitionsBuffer(fakeDocx(), [
      { kind: "numbering-num", numId: "1", abstractNumId: "1" },
      { kind: "numbering-num", numId: "2", abstractNumId: "0" },
    ]);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.numbering.find((n) => n.kind === "num" && n.id === "1")?.abstractNumId).toBe("1");
    expect(view.numbering.find((n) => n.kind === "num" && n.id === "2")?.abstractNumId).toBe("0");
    expect(() => editDocxDefinitionsBuffer(fakeDocx(), [{ kind: "numbering-num", numId: "1", abstractNumId: "9" }]))
      .toThrow("编号定义不存在");
    expect(() => editDocxDefinitionsBuffer(fakeDocx(), [{ kind: "numbering-num", numId: "9", abstractNumId: "0" }]))
      .toThrow("编号实例不存在");
  });

  test("editOfficeFile 另存复核，原件哈希未变", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch177-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    const source = fakeDocx();
    writeFileSync(inPath, source);
    const res = editOfficeFile(inPath, outPath, {
      kind: "docx-definitions",
      edits: [
        { kind: "style", styleId: "Heading1", name: "大标题" },
        { kind: "numbering-level", abstractNumId: "0", ilvl: 0, numFmt: "upperLetter", start: 2 },
        { kind: "numbering-num", numId: "1", abstractNumId: "1" },
      ],
    });
    expect(res.verified).toBe(true);
    expect(res.applied).toHaveLength(3);
    expect(readFileSync(inPath).equals(source)).toBe(true);
    const view = inspectOfficeBuffer(readFileSync(outPath));
    expect(view.styles.find((s) => s.styleId === "Heading1")?.name).toBe("大标题");
  });
});
