// 第 170 批守卫：PPTX 母版/版式文本读取与 scope 定点替换
// （本地构造假文件）。默认只改正文；masters/layouts/all 明示范围；
// 无部件/限页码/与 inNotes 冲突明示报错；未选部件字节原样。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import { editOfficeFile, editPptxBuffer, inspectOfficeBuffer, readZipEntries } from "../../src/officeEdit.ts";

function fakePptx(withMasters = true): Buffer {
  const body = (t: string) =>
    `<?xml version="1.0"?><p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const entries = [
    {
      name: "ppt/presentation.xml",
      data: `<?xml version="1.0"?><p:presentation xmlns:p="x" xmlns:r="z"><p:sldIdLst><p:sldId id="1" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>`,
    },
    { name: "ppt/slides/slide1.xml", data: body("公司名 旧名 正文") },
  ];
  if (withMasters) {
    entries.push(
      { name: "ppt/slideMasters/slideMaster1.xml", data: body("公司名 旧名 母版页脚") },
      { name: "ppt/slideLayouts/slideLayout1.xml", data: body("点击添加标题") },
      { name: "ppt/slideLayouts/slideLayout2.xml", data: body("公司名 旧名 版式") },
    );
  }
  return createZip(entries);
}

describe("batch170 pptx masters/layouts", () => {
  test("inspect 带母版/版式清单（数值序）", () => {
    const view = inspectOfficeBuffer(fakePptx());
    expect(view.masters.map((m) => `${m.kind}:${m.part}`)).toEqual([
      "master:ppt/slideMasters/slideMaster1.xml",
      "layout:ppt/slideLayouts/slideLayout1.xml",
      "layout:ppt/slideLayouts/slideLayout2.xml",
    ]);
    expect(view.masters[0]?.paragraphs).toEqual(["公司名 旧名 母版页脚"]);
    expect(inspectOfficeBuffer(fakePptx(false)).masters).toEqual([]);
  });

  test("scope masters 只改母版，正文/版式字节原样", () => {
    const src = fakePptx();
    const { buffer, applied } = editPptxBuffer(src, [{ find: "旧名", replace: "新名", scope: "masters" }]);
    expect(applied[0]?.count).toBe(1);
    const view = inspectOfficeBuffer(buffer);
    expect(view.masters[0]?.paragraphs).toEqual(["公司名 新名 母版页脚"]);
    expect(view.slides[0]?.paragraphs).toEqual(["公司名 旧名 正文"]);
    for (const name of ["ppt/slides/slide1.xml", "ppt/slideLayouts/slideLayout2.xml"]) {
      const before = readZipEntries(src).find((e) => e.name === name)?.data;
      const after = readZipEntries(buffer).find((e) => e.name === name)?.data;
      expect(after?.equals(before as Buffer)).toBe(true);
    }
  });

  test("scope all 正文+母版+版式全改计数", () => {
    const { buffer, applied } = editPptxBuffer(fakePptx(), [{ find: "旧名", replace: "新名", scope: "all" }]);
    expect(applied[0]?.count).toBe(3);
    const view = inspectOfficeBuffer(buffer);
    expect(view.slides[0]?.paragraphs[0]).toContain("新名");
    expect(view.masters.every((m) => !m.paragraphs.join("").includes("旧名"))).toBe(true);
  });

  test("无母版/限页码/inNotes 冲突明示报错", () => {
    expect(() => editPptxBuffer(fakePptx(false), [{ find: "旧名", replace: "新名", scope: "masters" }]))
      .toThrow("没有母版部件");
    expect(() => editPptxBuffer(fakePptx(), [{ find: "旧名", replace: "新名", scope: "layouts", slide: 1 }]))
      .toThrow("不可限定页码");
    expect(() => editPptxBuffer(fakePptx(), [{ find: "旧名", replace: "新名", scope: "masters", inNotes: true }]))
      .toThrow("冲突");
  });

  test("editOfficeFile 母版替换另存复核通过", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra170-"));
    const inPath = join(dir, "a.pptx");
    writeFileSync(inPath, fakePptx());
    const res = editOfficeFile(inPath, join(dir, "b.pptx"), {
      kind: "pptx-replace",
      replaces: [{ find: "旧名", replace: "新名", scope: "masters" }],
    });
    expect(res.verified).toBe(true);
    expect(res.applied[0]?.count).toBe(1);
  });
});
