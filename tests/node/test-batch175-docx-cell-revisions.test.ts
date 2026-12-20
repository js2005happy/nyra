// 第 175 批守卫：DOCX 单元格修订（w:cellIns/w:cellDel/
// w:cellMerge）清单与接受/拒绝（本地假文件）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editOfficeFile, inspectOfficeBuffer, readZipEntries, resolveDocxRevisionsBuffer,
} from "../../src/officeEdit.ts";
import { inspectOffice } from "../../src/inspectCli.ts";

const cell = (text: string, marker = "") =>
  `<w:tc><w:tcPr>${marker}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const ins = `<w:cellIns w:id="31" w:author="李四" w:date="2026-12-17T10:00:00Z"/>`;
const del = `<w:cellDel w:id="32" w:author="王五" w:date="2026-12-17T10:00:00Z"/>`;
const merge = `<w:cellMerge w:id="33" w:author="李四" w:date="2026-12-17T10:00:00Z" w:val="cont"/>`;

function fakeDocx(): Buffer {
  const row = `<w:tr>${cell("甲")}${cell("新格", ins)}${cell("删格", del)}${cell("并格", merge)}</w:tr>`;
  const body = `<w:tbl>${row}</w:tbl>`;
  return createZip([
    { name: "word/document.xml", data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>` },
    { name: "word/styles.xml", data: "<w:styles/>" },
  ]);
}
const docXml = (buf: Buffer) =>
  readZipEntries(buf).find((e) => e.name === "word/document.xml")?.data.toString("utf-8") ?? "";

describe("batch175 docx cell revisions", () => {
  test("inspect 清单含单元格插入/删除/合并（作者/格文本明示）", () => {
    const view = inspectOfficeBuffer(fakeDocx());
    expect(view.revisions.map((r) => [r.kind, r.author, r.text])).toEqual([
      ["cell-insert", "李四", "新格"],
      ["cell-delete", "王五", "删格"],
      ["cell-merge", "李四", "cellMerge val=cont：并格"],
    ]);
  });

  test("接受全部：插入格保留、删除格整格移除、合并标记清掉", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "accept" });
    expect(out.applied[0]?.count).toBe(3);
    expect(out.applied[0]?.detail).toContain("单元格 3");
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions).toEqual([]);
    expect(view.paragraphs).toEqual(["甲", "新格", "并格"]);
    expect(docXml(out.buffer)).not.toContain("cellIns");
  });

  test("拒绝全部：插入格整格移除、删除格保留、合并只删标记并明示", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "reject" });
    expect(out.applied[0]?.count).toBe(3);
    expect(out.applied[0]?.detail).toContain("合并结构未还原");
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions).toEqual([]);
    expect(view.paragraphs).toEqual(["甲", "删格", "并格"]);
  });

  test("作者过滤：只处理李四，王五的删除格标记保留", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "accept", author: "李四" });
    expect(out.applied[0]?.count).toBe(2);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions.map((r) => [r.kind, r.author])).toEqual([["cell-delete", "王五"]]);
    expect(view.paragraphs).toEqual(["甲", "新格", "删格", "并格"]);
  });

  test("嵌套表格：拒绝内层插入只删内格，外格保留", () => {
    const inner = `<w:tbl><w:tr>${cell("内甲")}${cell("内新", ins)}</w:tr></w:tbl>`;
    const body = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>外</w:t></w:r></w:p>${inner}</w:tc></w:tr></w:tbl>`;
    const buf = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body>${body}</w:body></w:document>` },
    ]);
    const out = resolveDocxRevisionsBuffer(buf, { mode: "reject" });
    expect(out.applied[0]?.count).toBe(1);
    expect(inspectOfficeBuffer(out.buffer).paragraphs).toEqual(["外", "内甲"]);
  });

  test("另存复核 + inspect 只读面标签；无修订明示报错", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra175-"));
    const src = join(dir, "a.docx");
    const dst = join(dir, "b.docx");
    writeFileSync(src, fakeDocx());
    const text = await inspectOffice(src);
    expect(text).toContain("单元格插入");
    expect(text).toContain("单元格合并");
    const out = editOfficeFile(src, dst, { kind: "docx-revisions", mode: "accept" });
    expect(out.applied[0]?.count).toBe(3);
    const plain = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body>${cell("甲")}</w:body></w:document>` },
    ]);
    expect(() => resolveDocxRevisionsBuffer(plain, { mode: "accept" })).toThrow("没有修订痕迹");
  });
});
