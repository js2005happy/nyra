// 第 168 批守卫：DOCX 修订痕迹（w:ins/w:del）清单与接受/拒绝
// （本地构造假文件，含嵌套、页眉、段落标记）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import {
  editOfficeFile, inspectOfficeBuffer, readZipEntries, resolveDocxRevisionsBuffer,
} from "../../src/officeEdit.ts";
import { inspectOffice } from "../../src/inspectCli.ts";

const run = (t: string) => `<w:r><w:t>${t}</w:t></w:r>`;
const ins = (id: number, author: string, t: string) =>
  `<w:ins w:id="${id}" w:author="${author}" w:date="2026-12-17T10:00:00Z">${run(t)}</w:ins>`;
const del = (id: number, author: string, t: string) =>
  `<w:del w:id="${id}" w:author="${author}" w:date="2026-12-17T10:00:00Z"><w:r><w:delText>${t}</w:delText></w:r></w:del>`;

function fakeDocxRevisions(): Buffer {
  const body = `<w:p>${run("原文")}${ins(1, "李四", "新增")}${del(2, "李四", "旧词")}${ins(3, "王五", "王五加")}</w:p>`
    + `<w:p><w:pPr><w:rPr><w:ins w:id="9" w:author="李四" w:date="2026-12-17T10:00:00Z"/></w:rPr></w:pPr>`
    + `<w:del w:id="4" w:author="张三"><w:r><w:delText>删</w:delText></w:r>${ins(5, "李四", "套")}</w:del></w:p>`;
  return createZip([
    { name: "word/document.xml", data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>` },
    { name: "word/header1.xml", data: `<?xml version="1.0"?><w:hdr xmlns:w="x"><w:p>${run("页眉")}${ins(6, "李四", "眉增")}</w:p></w:hdr>` },
    { name: "word/styles.xml", data: "<w:styles/>" },
  ]);
}

describe("batch168 docx revisions", () => {
  test("inspect 列修订清单（嵌套逐条、页眉在内、段落标记不冒充）", () => {
    const view = inspectOfficeBuffer(fakeDocxRevisions());
    expect(view.revisions.map((r) => [r.kind, r.author, r.part, r.text])).toEqual([
      ["insert", "李四", "word/document.xml", "新增"],
      ["delete", "李四", "word/document.xml", "旧词"],
      ["insert", "王五", "word/document.xml", "王五加"],
      ["delete", "张三", "word/document.xml", "删"],
      ["insert", "李四", "word/document.xml", "套"],
      ["insert", "李四", "word/header1.xml", "眉增"],
    ]);
    expect(view.revisions[0]?.id).toBe("1");
    expect(view.revisions[0]?.date).toBe("2026-12-17T10:00:00Z");
  });

  test("接受全部：插入保留、删除移除、嵌套随外层删、标记明示未处理", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocxRevisions(), { mode: "accept" });
    expect(out.applied[0]?.kind).toBe("docx-revisions");
    expect(out.applied[0]?.count).toBe(5);
    expect(out.applied[0]?.detail).toContain("自闭合修订标记 1 处未处理");
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions).toEqual([]);
    expect(view.paragraphs[0]).toBe("原文新增王五加");
    expect(view.paragraphs.join("")).not.toContain("套");
    expect(view.headers[0]?.paragraphs).toEqual(["页眉眉增"]);
    const styles = readZipEntries(out.buffer).find((e) => e.name === "word/styles.xml");
    expect(styles?.data.toString("utf-8")).toBe("<w:styles/>");
  });

  test("拒绝全部：插入移除、删除文本转回 w:t、嵌套插入先除", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocxRevisions(), { mode: "reject" });
    expect(out.applied[0]?.count).toBe(6);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions).toEqual([]);
    expect(view.paragraphs[0]).toBe("原文旧词");
    expect(view.paragraphs[1]).toBe("删");
    expect(view.headers[0]?.paragraphs).toEqual(["页眉"]);
    const xml = readZipEntries(out.buffer).find((e) => e.name === "word/document.xml")?.data.toString("utf-8") ?? "";
    expect(xml).not.toContain("delText");
  });

  test("按作者过滤：只处理李四，其余保留（嵌套内层逐层判定）", () => {
    const out = resolveDocxRevisionsBuffer(fakeDocxRevisions(), { mode: "accept", author: "李四" });
    expect(out.applied[0]?.count).toBe(4);
    const view = inspectOfficeBuffer(out.buffer);
    expect(view.revisions.map((r) => [r.kind, r.author])).toEqual([
      ["insert", "王五"],
      ["delete", "张三"],
    ]);
    expect(view.paragraphs[0]).toContain("新增");
    expect(view.paragraphs[0]).not.toContain("旧词");
  });

  test("无修订/作者无命中/标签不配平明示报错", () => {
    const plain = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body><w:p>${run("正文")}</w:p></w:body></w:document>` },
    ]);
    expect(() => resolveDocxRevisionsBuffer(plain, { mode: "accept" })).toThrow("没有修订痕迹");
    expect(() => resolveDocxRevisionsBuffer(fakeDocxRevisions(), { mode: "accept", author: "赵六" }))
      .toThrow("没有作者「赵六」");
    const broken = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body><w:p>${ins(1, "李四", "x").replace("</w:ins>", "")}</w:p></w:body></w:document>` },
    ]);
    expect(() => resolveDocxRevisionsBuffer(broken, { mode: "accept" })).toThrow("不配平");
  });

  test("editOfficeFile 另存接受修订并复核；inspect 只读面展示修订", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch168-"));
    const inPath = join(dir, "in.docx");
    const outPath = join(dir, "out.docx");
    writeFileSync(inPath, fakeDocxRevisions());
    const before = readFileSync(inPath);
    const shown = await inspectOffice(inPath);
    expect(shown).toContain("## 修订痕迹（6）");
    expect(shown).toContain("插入 李四");
    const result = editOfficeFile(inPath, outPath, { kind: "docx-revisions", mode: "reject" });
    expect(result.verified).toBe(true);
    expect(readFileSync(inPath).equals(before)).toBe(true);
    expect(inspectOfficeBuffer(readFileSync(outPath)).revisions).toEqual([]);
  });
});
