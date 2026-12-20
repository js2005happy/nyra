// 第 169 批守卫：DOCX 脚注/尾注读取、scope 替换、部件内修订
// （本地构造假文件，含 rels 定位与分隔线特殊注）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editDocxBuffer, editOfficeFile, inspectOfficeBuffer, readZipEntries,
  resolveDocxRevisionsBuffer,
} from "../../src/officeEdit.ts";
import { inspectOffice } from "../../src/inspectCli.ts";

const run = (t: string) => `<w:r><w:t>${t}</w:t></w:r>`;
const para = (inner: string) => `<w:p>${inner}</w:p>`;

function fakeDocxNotes(withRels = true): Buffer {
  const footnotes = `<?xml version="1.0"?><w:footnotes xmlns:w="x">`
    + `<w:footnote w:type="separator" w:id="0">${para(run(""))}</w:footnote>`
    + `<w:footnote w:id="1">${para(run("脚注旧词说明"))}</w:footnote>`
    + `<w:footnote w:id="2">${para(run("第二条") + `<w:ins w:id="7" w:author="李四"><w:r><w:t>脚增</w:t></w:r></w:ins>`)}</w:footnote>`
    + `</w:footnotes>`;
  const endnotes = `<?xml version="1.0"?><w:endnotes xmlns:w="x">`
    + `<w:endnote w:id="1">${para(run("尾注旧词出处"))}</w:endnote></w:endnotes>`;
  const entries = [
    { name: "word/document.xml", data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${para(run("正文旧词"))}</w:body></w:document>` },
    { name: "word/footnotes.xml", data: footnotes },
    { name: "word/endnotes.xml", data: endnotes },
    { name: "word/styles.xml", data: "<w:styles/>" },
  ];
  if (withRels) {
    entries.push({
      name: "word/_rels/document.xml.rels",
      data: `<?xml version="1.0"?><Relationships>`
        + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>`
        + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/>`
        + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="https://example.invalid/x.xml" TargetMode="External"/>`
        + `</Relationships>`,
    });
  }
  return createZip(entries);
}

describe("batch169 docx footnotes/endnotes", () => {
  test("inspect 列脚注/尾注（rels 定位、特殊注 type 明示、外部目标不猜）", () => {
    const view = inspectOfficeBuffer(fakeDocxNotes());
    expect(view.footnotes).toEqual([
      { id: "0", type: "separator", paragraphs: [""] },
      { id: "1", type: null, paragraphs: ["脚注旧词说明"] },
      { id: "2", type: null, paragraphs: ["第二条脚增"] },
    ]);
    expect(view.endnotes).toEqual([{ id: "1", type: null, paragraphs: ["尾注旧词出处"] }]);
  });

  test("无 rels 退回惯例命名 word/footnotes.xml、word/endnotes.xml", () => {
    const view = inspectOfficeBuffer(fakeDocxNotes(false));
    expect(view.footnotes.map((n) => n.id)).toEqual(["0", "1", "2"]);
    expect(view.endnotes.map((n) => n.id)).toEqual(["1"]);
  });

  test("scope=footnotes 只改脚注，正文/尾注不动，未改部件字节原样", () => {
    const out = editDocxBuffer(fakeDocxNotes(), [{ find: "旧词", replace: "新词", scope: "footnotes" }]);
    expect(out.applied[0]?.count).toBe(1);
    expect(out.applied[0]?.detail).toContain("（脚注）");
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.footnotes[1]?.paragraphs).toEqual(["脚注新词说明"]);
    expect(view.paragraphs).toEqual(["正文旧词"]);
    expect(view.endnotes[0]?.paragraphs).toEqual(["尾注旧词出处"]);
    const styles = readZipEntries(out.buffer).find((e) => e.name === "word/styles.xml");
    expect(styles?.data.toString("utf-8")).toBe("<w:styles/>");
  });

  test("scope=all 覆盖正文+脚注+尾注；无尾注部件 scope=endnotes 明示报错", () => {
    const out = editDocxBuffer(fakeDocxNotes(), [{ find: "旧词", replace: "新词", scope: "all" }]);
    expect(out.applied[0]?.count).toBe(3);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.paragraphs).toEqual(["正文新词"]);
    expect(view.footnotes[1]?.paragraphs).toEqual(["脚注新词说明"]);
    expect(view.endnotes[0]?.paragraphs).toEqual(["尾注新词出处"]);
    const noEnd = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body>${para(run("正文"))}</w:body></w:document>` },
    ]);
    expect(() => editDocxBuffer(noEnd, [{ find: "正文", replace: "x", scope: "endnotes" }]))
      .toThrow("没有尾注部件");
    expect(() => editDocxBuffer(noEnd, [{ find: "正文", replace: "x", scope: "footnotes" }]))
      .toThrow("没有脚注部件");
  });

  test("脚注内修订进清单，接受后落地且清单清空", () => {
    const view = inspectOfficeBuffer(fakeDocxNotes());
    expect(view.revisions.map((r) => [r.kind, r.author, r.part, r.text])).toEqual([
      ["insert", "李四", "word/footnotes.xml", "脚增"],
    ]);
    const out = resolveDocxRevisionsBuffer(fakeDocxNotes(), { mode: "accept" });
    expect(out.applied[0]?.count).toBe(1);
    const after = inspectOfficeBuffer(out.buffer);
    expect(after.revisions).toEqual([]);
    expect(after.footnotes[2]?.paragraphs).toEqual(["第二条脚增"]);
    const rejected = resolveDocxRevisionsBuffer(fakeDocxNotes(), { mode: "reject" });
    expect(inspectOfficeBuffer(rejected.buffer).footnotes[2]?.paragraphs).toEqual(["第二条"]);
  });

  test("editOfficeFile 另存 scope=footnotes 并复核；inspect 只读面展示脚注/尾注", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch169-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    writeFileSync(inPath, fakeDocxNotes());
    const before = readFileSync(inPath);
    const shown = await inspectOffice(inPath);
    expect(shown).toContain("## 脚注（3）");
    expect(shown).toContain("[0]（separator）");
    expect(shown).toContain("## 尾注（1）");
    const result = editOfficeFile(inPath, outPath, {
      kind: "docx-replace",
      replaces: [{ find: "旧词", replace: "新词", scope: "footnotes" }],
    });
    expect(result.verified).toBe(true);
    expect(readFileSync(inPath).equals(before)).toBe(true);
    expect(inspectOfficeBuffer(readFileSync(outPath)).footnotes[1]?.paragraphs)
      .toEqual(["脚注新词说明"]);
  });
});
