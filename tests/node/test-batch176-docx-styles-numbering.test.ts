// 第 176 批守卫：DOCX 样式表/编号清单与样式/编号部件内
// 修订痕迹（清单+接受/拒绝，本地假文件）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editOfficeFile, inspectOfficeBuffer, readZipEntries, resolveDocxRevisionsBuffer,
} from "../../src/officeEdit.ts";
import { inspectOffice } from "../../src/inspectCli.ts";

const stylesXml = `<w:styles xmlns:w="x">`
  + `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>`
  + `<w:latentStyles><w:lsdException w:name="Normal"/></w:latentStyles>`
  + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>`
  + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>`
  + `<w:rPr><w:b/><w:rPrChange w:id="41" w:author="李四" w:date="2026-12-17T10:00:00Z"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr></w:style>`
  + `<w:style w:type="character" w:styleId="Emph"/>`
  + `</w:styles>`;
const numberingXml = `<w:numbering xmlns:w="x">`
  + `<w:abstractNum w:abstractNumId="0">`
  + `<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:pPr><w:ind w:left="720"/>`
  + `<w:pPrChange w:id="42" w:author="王五" w:date="2026-12-17T10:00:00Z"><w:pPr><w:ind w:left="360"/></w:pPr></w:pPrChange></w:pPr></w:lvl>`
  + `<w:ins w:id="43" w:author="李四" w:date="2026-12-17T10:00:00Z"><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:ins>`
  + `</w:abstractNum>`
  + `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`
  + `<w:num w:numId="2"/>`
  + `</w:numbering>`;

function fakeDocx(customParts = false): Buffer {
  const rels = customParts
    ? `<Relationships>`
      + `<Relationship Id="rId1" Type="http://x/officeDocument/styles" Target="myStyles.xml"/>`
      + `<Relationship Id="rId2" Type="http://x/officeDocument/numbering" Target="myNumbering.xml"/>`
      + `</Relationships>`
    : null;
  return createZip([
    { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>` },
    ...(rels ? [{ name: "word/_rels/document.xml.rels", data: rels }] : []),
    { name: customParts ? "word/myStyles.xml" : "word/styles.xml", data: stylesXml },
    { name: customParts ? "word/myNumbering.xml" : "word/numbering.xml", data: numberingXml },
  ]);
}
const partXml = (buf: Buffer, name: string) =>
  readZipEntries(buf).find((e) => e.name === name)?.data.toString("utf-8") ?? "";

describe("batch176 docx styles/numbering", () => {
  test("inspect 样式/编号清单（latent 不冒充、缺失字段明示）", () => {
    const view = inspectOfficeBuffer(fakeDocx());
    expect(view.styles).toEqual([
      { part: "word/styles.xml", styleId: "Normal", type: "paragraph", name: "Normal", basedOn: null, isDefault: true },
      { part: "word/styles.xml", styleId: "Heading1", type: "paragraph", name: "heading 1", basedOn: "Normal", isDefault: false },
      { part: "word/styles.xml", styleId: "Emph", type: "character", name: null, basedOn: null, isDefault: false },
    ]);
    expect(view.numbering).toEqual([
      { part: "word/numbering.xml", kind: "abstract", id: "0", abstractNumId: null, levels: 2 },
      { part: "word/numbering.xml", kind: "num", id: "1", abstractNumId: "0", levels: 0 },
      { part: "word/numbering.xml", kind: "num", id: "2", abstractNumId: null, levels: 0 },
    ]);
  });

  test("修订清单含样式/编号部件的格式与内容修订", () => {
    const view = inspectOfficeBuffer(fakeDocx());
    expect(view.revisions.map((r) => [r.kind, r.author, r.part, r.text])).toEqual([
      ["format", "李四", "word/styles.xml", "rPrChange"],
      ["insert", "李四", "word/numbering.xml", ""],
      ["format", "王五", "word/numbering.xml", "pPrChange"],
    ]);
  });

  test("接受全部：变更元素清除、插入级保留、现属性保留", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "accept" });
    expect(out.applied[0]?.count).toBe(3);
    expect(inspectOfficeBuffer(out.buffer).revisions).toEqual([]);
    expect(partXml(out.buffer, "word/styles.xml")).toContain("<w:b/>");
    expect(partXml(out.buffer, "word/styles.xml")).not.toContain("rPrChange");
    expect(partXml(out.buffer, "word/numbering.xml")).toContain(`w:left="720"`);
    expect(partXml(out.buffer, "word/numbering.xml")).toContain(`w:ilvl="1"`);
  });

  test("拒绝全部：旧属性快照换回、插入级整段移除", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "reject" });
    expect(out.applied[0]?.count).toBe(3);
    expect(inspectOfficeBuffer(out.buffer).revisions).toEqual([]);
    const styles = partXml(out.buffer, "word/styles.xml");
    expect(styles).toContain("<w:i/>");
    expect(styles).not.toContain("<w:b/>");
    const numbering = partXml(out.buffer, "word/numbering.xml");
    expect(numbering).toContain(`w:left="360"`);
    expect(numbering).not.toContain(`w:ilvl="1"`);
  });

  test("作者过滤 + rels 自定义部件名定位", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(true), { mode: "accept", author: "李四" });
    expect(out.applied[0]?.count).toBe(2);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.styles[0]?.part).toBe("word/myStyles.xml");
    expect(view.numbering[0]?.part).toBe("word/myNumbering.xml");
    expect(view.revisions.map((r) => [r.kind, r.author, r.part])).toEqual([
      ["format", "王五", "word/myNumbering.xml"],
    ]);
  });

  test("另存复核 + inspect 只读面；无样式/编号部件为空不报错", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra176-"));
    const src = join(dir, "a.docx");
    const dst = join(dir, "b.docx");
    writeFileSync(src, fakeDocx());
    const text = await inspectOffice(src);
    expect(text).toContain("## 样式（3）");
    expect(text).toContain("Heading1");
    expect(text).toContain("## 编号（3）");
    expect(text).toContain("抽象编号 0：2 级");
    const out = editOfficeFile(src, dst, { kind: "docx-revisions", mode: "accept" });
    expect(out.applied[0]?.count).toBe(3);
    const plain = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body/></w:document>` },
    ]);
    const view = inspectOfficeBuffer(plain);
    expect(view.styles).toEqual([]);
    expect(view.numbering).toEqual([]);
    expect(() => resolveDocxRevisionsBuffer(plain, { mode: "accept" })).toThrow("没有修订痕迹");
  });
});
