// 第 166 批守卫：DOCX/PPTX 段落内跨 run 替换 + PPTX 演讲者备注
// 读取/替换（本地构造假文件）。新文本进首个命中 run、中间 run
// 清空、末 run 留后缀；跨段落不替换明示报错；无备注明示报错。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { editDocxBuffer, editPptxBuffer, inspectOfficeBuffer, readZipEntries } from "../../src/officeEdit.ts";

function fakeDocxSplit(): Buffer {
  return createZip([
    {
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>`
        + `<w:p><w:r><w:t>负责</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>人张</w:t></w:r><w:r><w:t>三</w:t></w:r><w:r><w:t>，下周汇报</w:t></w:r></w:p>`
        + `<w:p><w:r><w:t>张</w:t></w:r></w:p><w:p><w:r><w:t>三</w:t></w:r></w:p>`
        + `</w:body></w:document>`,
    },
    { name: "word/styles.xml", data: "<w:styles/>" },
  ]);
}

function fakePptxNotes(): Buffer {
  const slide = (body: string) =>
    `<?xml version="1.0"?><p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const para = (runs: string[]) =>
    `<p:sp><p:txBody><a:p>${runs.map((r) => `<a:r><a:t>${r}</a:t></a:r>`).join("")}</a:p></p:txBody></p:sp>`;
  return createZip([
    {
      name: "ppt/presentation.xml",
      data: `<?xml version="1.0"?><p:presentation xmlns:p="x" xmlns:r="z"><p:sldIdLst><p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: `<?xml version="1.0"?><Relationships>`
        + `<Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/>`
        + `<Relationship Id="rId2" Type="http://x/slide" Target="slides/slide2.xml"/></Relationships>`,
    },
    { name: "ppt/slides/slide1.xml", data: slide(para(["收入 ", "100", " 万元"])) },
    { name: "ppt/slides/slide2.xml", data: slide(para(["计划页"])) },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      data: `<?xml version="1.0"?><Relationships>`
        + `<Relationship Id="rId1" Type="http://x/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
    },
    { name: "ppt/notesSlides/notesSlide1.xml", data: slide(para(["备注：张", "三", "确认数字"])) },
  ]);
}

describe("batch166 office cross-run + notes", () => {
  test("docx 跨 run 替换：首 run 承接、中间清空、后缀保留、其余部件原样", () => {
    const src = fakeDocxSplit();
    const { buffer, applied } = editDocxBuffer(src, [{ find: "负责人张三", replace: "负责人李四" }]);
    expect(applied[0]?.count).toBe(1);
    const view = inspectOfficeBuffer(buffer);
    expect(view.paragraphs[0]).toBe("负责人李四，下周汇报");
    const doc = readZipEntries(buffer).find((e) => e.name === "word/document.xml")?.data.toString("utf-8") ?? "";
    // 新文本在首个命中 run；原加粗 run 与「三」run 被清空不残留。
    expect(doc).toContain("<w:t>负责人李四</w:t>");
    expect(doc).not.toContain("人张");
    const styles = readZipEntries(buffer).find((e) => e.name === "word/styles.xml");
    expect(styles?.data.toString("utf-8")).toBe("<w:styles/>");
  });

  test("docx 跨段落不替换：明示报错", () => {
    // 「张」「三」分在两段（另有第一段命中时不算）；只留跨段样本。
    const src = createZip([{
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>张</w:t></w:r></w:p><w:p><w:r><w:t>三</w:t></w:r></w:p></w:body></w:document>`,
    }]);
    expect(() => editDocxBuffer(src, [{ find: "张三", replace: "李四" }])).toThrow("跨段落不替换");
  });

  test("pptx 跨 run 替换 + 备注读取", () => {
    const src = fakePptxNotes();
    const view = inspectOfficeBuffer(src);
    expect(view.slides[0]?.paragraphs).toEqual(["收入 100 万元"]);
    expect(view.slides[0]?.notes).toEqual(["备注：张三确认数字"]);
    expect(view.slides[0]?.notesPart).toBe("ppt/notesSlides/notesSlide1.xml");
    expect(view.slides[1]?.notes).toEqual([]);
    expect(view.slides[1]?.notesPart).toBeNull();
    const { buffer, applied } = editPptxBuffer(src, [{ find: "收入 100 万元", replace: "收入 120 万元" }]);
    expect(applied[0]?.count).toBe(1);
    expect(inspectOfficeBuffer(buffer).slides[0]?.paragraphs).toEqual(["收入 120 万元"]);
    // 正文替换不动备注部件字节。
    const before = readZipEntries(src).find((e) => e.name === "ppt/notesSlides/notesSlide1.xml")?.data;
    const after = readZipEntries(buffer).find((e) => e.name === "ppt/notesSlides/notesSlide1.xml")?.data;
    expect(after?.equals(before as Buffer)).toBe(true);
  });

  test("pptx 备注替换（跨 run）与无备注明示报错", () => {
    const src = fakePptxNotes();
    const { buffer, applied } = editPptxBuffer(src, [{ find: "张三", replace: "李四", inNotes: true }]);
    expect(applied[0]?.count).toBe(1);
    expect(applied[0]?.detail).toContain("备注");
    const view = inspectOfficeBuffer(buffer);
    expect(view.slides[0]?.notes).toEqual(["备注：李四确认数字"]);
    expect(view.slides[0]?.paragraphs).toEqual(["收入 100 万元"]);
    expect(() => editPptxBuffer(src, [{ find: "计划", replace: "x", slide: 2, inNotes: true }]))
      .toThrow("没有演讲者备注");
    expect(() => editPptxBuffer(src, [{ find: "不存在", replace: "x", inNotes: true }]))
      .toThrow("备注里找不到");
  });

  test("同段多处跨 run 命中逐处替换不重叠", () => {
    const src = createZip([{
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>张</w:t></w:r><w:r><w:t>三和张三</w:t></w:r></w:p></w:body></w:document>`,
    }]);
    const { buffer, applied } = editDocxBuffer(src, [{ find: "张三", replace: "李四" }]);
    expect(applied[0]?.count).toBe(2);
    expect(inspectOfficeBuffer(buffer).paragraphs[0]).toBe("李四和李四");
  });
});
