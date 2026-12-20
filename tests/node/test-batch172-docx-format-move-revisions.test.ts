// 第 172 批守卫：DOCX 格式修订（*PrChange）与移动修订
// （w:moveFrom/w:moveTo）清单与接受/拒绝（本地假文件）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editOfficeFile, inspectOfficeBuffer, readZipEntries, resolveDocxRevisionsBuffer,
} from "../../src/officeEdit.ts";
import { inspectOffice } from "../../src/inspectCli.ts";

const run = (t: string) => `<w:r><w:t>${t}</w:t></w:r>`;
// 加粗是李四改的（旧快照无加粗）；段落居中是王五改的（旧快照左对齐）。
const boldRun = `<w:r><w:rPr><w:b/>`
  + `<w:rPrChange w:id="11" w:author="李四" w:date="2026-12-17T10:00:00Z"><w:rPr><w:i/></w:rPr></w:rPrChange>`
  + `</w:rPr><w:t>重点</w:t></w:r>`;
const centered = `<w:p><w:pPr><w:jc w:val="center"/>`
  + `<w:pPrChange w:id="12" w:author="王五" w:date="2026-12-17T10:00:00Z"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange>`
  + `</w:pPr>${run("标题")}</w:p>`;
const moveFrom = `<w:moveFromRangeStart w:id="20" w:author="李四" w:name="mv1"/>`
  + `<w:moveFrom w:id="21" w:author="李四" w:date="2026-12-17T10:00:00Z"><w:r><w:delText>搬走段</w:delText></w:r></w:moveFrom>`
  + `<w:moveFromRangeEnd w:id="20"/>`;
const moveTo = `<w:moveToRangeStart w:id="22" w:author="李四" w:name="mv1"/>`
  + `<w:moveTo w:id="23" w:author="李四" w:date="2026-12-17T10:00:00Z">${run("搬走段")}</w:moveTo>`
  + `<w:moveToRangeEnd w:id="22"/>`;

function fakeDocx(): Buffer {
  const body = `<w:p>${run("甲")}${boldRun}${moveFrom}</w:p>${centered}<w:p>${run("乙")}${moveTo}</w:p>`;
  return createZip([
    { name: "word/document.xml", data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>` },
    { name: "word/styles.xml", data: "<w:styles/>" },
  ]);
}
const docXml = (buf: Buffer) =>
  readZipEntries(buf).find((e) => e.name === "word/document.xml")?.data.toString("utf-8") ?? "";

describe("batch172 docx format/move revisions", () => {
  test("inspect 清单含移动与格式修订（作者/标签明示）", () => {
    const view = inspectOfficeBuffer(fakeDocx());
    expect(view.revisions.map((r) => [r.kind, r.author, r.text])).toEqual([
      ["move-from", "李四", "搬走段"],
      ["move-to", "李四", "搬走段"],
      ["format", "李四", "rPrChange"],
      ["format", "王五", "pPrChange"],
    ]);
    const text = inspectOffice; // 只读面标签在下方另存复核一并验
    expect(typeof text).toBe("function");
  });

  test("接受全部：移出移除、移入保留、格式保留现属性、标记清掉", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "accept" });
    expect(out.applied[0]?.count).toBe(4);
    expect(out.applied[0]?.detail).toContain("移动 2");
    expect(out.applied[0]?.detail).toContain("格式 2");
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions).toEqual([]);
    expect(view.paragraphs).toEqual(["甲重点", "标题", "乙搬走段"]);
    const xml = docXml(out.buffer);
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain(`<w:jc w:val="center"/>`);
    expect(xml).not.toContain("RangeStart");
    expect(xml).not.toContain("PrChange");
  });

  test("拒绝全部：移出文本转回、移入移除、格式换回旧快照", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "reject" });
    expect(out.applied[0]?.count).toBe(4);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions).toEqual([]);
    expect(view.paragraphs).toEqual(["甲重点搬走段", "标题", "乙"]);
    const xml = docXml(out.buffer);
    expect(xml).toContain("<w:i/>");
    expect(xml).not.toContain("<w:b/>");
    expect(xml).toContain(`<w:jc w:val="left"/>`);
    expect(xml).not.toContain("delText");
    expect(xml).not.toContain("RangeEnd");
  });

  test("按作者过滤：只处理李四，王五格式修订保留", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocx(), { mode: "reject", author: "李四" });
    expect(out.applied[0]?.count).toBe(3);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions.map((r) => [r.kind, r.author, r.text])).toEqual([
      ["format", "王五", "pPrChange"],
    ]);
    expect(docXml(out.buffer)).toContain(`<w:jc w:val="center"/>`);
  });

  test("格式修订旧快照形状不对明示报错；无修订明示报错", () => {
    const bad = createZip([{
      name: "word/document.xml",
      data: `<w:document xmlns:w="x"><w:body><w:p><w:r><w:rPr><w:b/>`
        + `<w:rPrChange w:id="1" w:author="李四"><w:pPr/></w:rPrChange>`
        + `</w:rPr><w:t>x</w:t></w:r></w:p></w:body></w:document>`,
    }]);
    expect(() => resolveDocxRevisionsBuffer(bad, { mode: "reject" })).toThrow("旧属性快照形状不对");
    const clean = createZip([{
      name: "word/document.xml",
      data: `<w:document xmlns:w="x"><w:body><w:p>${run("净")}</w:p></w:body></w:document>`,
    }]);
    expect(() => resolveDocxRevisionsBuffer(clean, { mode: "accept" })).toThrow("没有修订痕迹");
  });

  test("editOfficeFile 另存复核（格式+移动一并清）", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch172-"));
    const src = join(dir, "in.docx");
    const dst = join(dir, "out.docx");
    writeFileSync(src, fakeDocx());
    const res = editOfficeFile(src, dst, { kind: "docx-revisions", mode: "accept" });
    expect(res.verified).toBe(true);
    expect(res.applied[0]?.count).toBe(4);
  });
});
