// 第 167 批守卫：DOCX 页眉/页脚/批注读取与 scope 替换
// （本地构造假文件）+ PPTX 备注另存复核修正。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import { editDocxBuffer, editOfficeFile, inspectOfficeBuffer, readZipEntries } from "../../src/officeEdit.ts";
import { inspectOffice } from "../../src/inspectCli.ts";

const para = (runs: string[]) =>
  `<w:p>${runs.map((r) => `<w:r><w:t>${r}</w:t></w:r>`).join("")}</w:p>`;

function fakeDocxAux(): Buffer {
  return createZip([
    {
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${para(["正文负责人张三"])}</w:body></w:document>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data: `<?xml version="1.0"?><Relationships>`
        + `<Relationship Id="rId1" Type="http://x/header" Target="header1.xml"/>`
        + `<Relationship Id="rId2" Type="http://x/footer" Target="footer1.xml"/>`
        + `<Relationship Id="rId3" Type="http://x/comments" Target="comments.xml"/>`
        + `<Relationship Id="rId4" Type="http://x/header" Target="https://evil.example/h.xml" TargetMode="External"/>`
        + `</Relationships>`,
    },
    { name: "word/header1.xml", data: `<?xml version="1.0"?><w:hdr xmlns:w="x">${para(["页眉：张", "三公司"])}</w:hdr>` },
    { name: "word/footer1.xml", data: `<?xml version="1.0"?><w:ftr xmlns:w="x">${para(["页脚第 1 页"])}</w:ftr>` },
    {
      name: "word/comments.xml",
      data: `<?xml version="1.0"?><w:comments xmlns:w="x">`
        + `<w:comment w:id="0" w:author="李四" w:date="2026-12-17T10:00:00Z">${para(["批注：请张三确认"])}</w:comment>`
        + `<w:comment w:id="1">${para(["无作者批注"])}</w:comment></w:comments>`,
    },
    { name: "word/styles.xml", data: "<w:styles/>" },
  ]);
}

describe("batch167 docx header/footer/comments", () => {
  test("inspect 读页眉/页脚/批注（外部关系不猜）", () => {
    const view = inspectOfficeBuffer(fakeDocxAux());
    expect(view.headers).toEqual([{ part: "word/header1.xml", paragraphs: ["页眉：张三公司"] }]);
    expect(view.footers).toEqual([{ part: "word/footer1.xml", paragraphs: ["页脚第 1 页"] }]);
    expect(view.comments).toEqual([
      { id: "0", author: "李四", date: "2026-12-17T10:00:00Z", paragraphs: ["批注：请张三确认"] },
      { id: "1", author: null, date: null, paragraphs: ["无作者批注"] },
    ]);
  });

  test("无 rels 时退回惯例命名；无辅助部件为空", () => {
    const noRels = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body>${para(["正文"])}</w:body></w:document>` },
      { name: "word/header2.xml", data: `<w:hdr xmlns:w="x">${para(["二号页眉"])}</w:hdr>` },
    ]);
    const view = inspectOfficeBuffer(noRels);
    expect(view.headers.map((h) => h.part)).toEqual(["word/header2.xml"]);
    expect(view.footers).toEqual([]);
    expect(view.comments).toEqual([]);
  });

  test("默认只改正文；scope=headers 跨 run 改页眉不动正文", () => {
    const src = fakeDocxAux();
    const body = editDocxBuffer(src, [{ find: "张三", replace: "王五" }]);
    const bv = inspectOfficeBuffer(body.buffer);
    expect(bv.paragraphs[0]).toContain("王五");
    expect(bv.headers[0]?.paragraphs[0]).toContain("张三");
    const head = editDocxBuffer(src, [{ find: "张三公司", replace: "王五公司", scope: "headers" }]);
    expect(head.applied[0]?.count).toBe(1);
    expect(head.applied[0]?.detail).toContain("页眉");
    const hv = inspectOfficeBuffer(head.buffer);
    expect(hv.headers[0]?.paragraphs).toEqual(["页眉：王五公司"]);
    expect(hv.paragraphs[0]).toContain("张三");
    const styles = readZipEntries(head.buffer).find((e) => e.name === "word/styles.xml");
    expect(styles?.data.toString("utf-8")).toBe("<w:styles/>");
  });

  test("scope=all 一次改正文+页眉+批注；无部件/找不到明示报错", () => {
    const src = fakeDocxAux();
    const all = editDocxBuffer(src, [{ find: "张三", replace: "王五", scope: "all" }]);
    expect(all.applied[0]?.count).toBe(3);
    const view = inspectOfficeBuffer(all.buffer);
    expect(view.paragraphs.join()).not.toContain("张三");
    expect(view.headers[0]?.paragraphs.join()).not.toContain("张三");
    expect(view.comments[0]?.paragraphs.join()).toContain("王五");
    expect(() => editDocxBuffer(src, [{ find: "不存在", replace: "x", scope: "comments" }]))
      .toThrow("批注里找不到");
    const bare = createZip([
      { name: "word/document.xml", data: `<w:document xmlns:w="x"><w:body>${para(["正文"])}</w:body></w:document>` },
    ]);
    expect(() => editDocxBuffer(bare, [{ find: "正文", replace: "x", scope: "footers" }]))
      .toThrow("没有页脚部件");
  });

  test("inspect 只读面展示页眉/页脚/批注，文件不变", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra167-"));
    const path = join(dir, "a.docx");
    const src = fakeDocxAux();
    writeFileSync(path, src);
    const out = await inspectOffice(path);
    expect(out).toContain("## 页眉（word/header1.xml）");
    expect(out).toContain("页眉：张三公司");
    expect(out).toContain("## 页脚（word/footer1.xml）");
    expect(out).toContain("## 批注（2）");
    expect(out).toContain("李四");
    expect(readFileSync(path).equals(src)).toBe(true);
  });

  test("另存复核覆盖页眉替换与 PPTX 备注替换", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra167-"));
    const inDocx = join(dir, "in.docx");
    writeFileSync(inDocx, fakeDocxAux());
    const r1 = editOfficeFile(inDocx, join(dir, "out.docx"), {
      kind: "docx-replace",
      replaces: [{ find: "张三公司", replace: "王五公司", scope: "headers" }],
    });
    expect(r1.verified).toBe(true);

    const slide = (body: string) =>
      `<?xml version="1.0"?><p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
    const apara = (t: string) => `<p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`;
    const pptx = createZip([
      { name: "ppt/presentation.xml", data: `<p:presentation xmlns:p="x" xmlns:r="z"><p:sldIdLst><p:sldId id="1" r:id="rId1"/></p:sldIdLst></p:presentation>` },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: `<Relationships><Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>`,
      },
      { name: "ppt/slides/slide1.xml", data: slide(apara("正文页")) },
      {
        name: "ppt/slides/_rels/slide1.xml.rels",
        data: `<Relationships><Relationship Id="rId1" Type="http://x/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
      },
      { name: "ppt/notesSlides/notesSlide1.xml", data: slide(apara("备注张三")) },
    ]);
    const inPptx = join(dir, "in.pptx");
    writeFileSync(inPptx, pptx);
    const r2 = editOfficeFile(inPptx, join(dir, "out.pptx"), {
      kind: "pptx-replace",
      replaces: [{ find: "备注张三", replace: "备注王五", inNotes: true }],
    });
    expect(r2.verified).toBe(true);
    expect(inspectOfficeBuffer(readFileSync(join(dir, "out.pptx"))).slides[0]?.notes).toEqual(["备注王五"]);
  });
});
