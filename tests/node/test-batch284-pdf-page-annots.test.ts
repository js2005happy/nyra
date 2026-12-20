// 第 284 批守卫：每页 /Annots 数组清单（假 PDF）。
// 按页序逐页列数组对象号/跨页共享数组/条目总数/逐条
// 对象号与 Subtype/内嵌/同页重复/跨页共享；缺失/坏
// 形状明示不猜，只列不应用不渲染。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function makePdf(objects: string): Buffer {
  return Buffer.from("%PDF-1.7\n" + objects + "%%EOF\n", "latin1");
}

const CATALOG = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n";

function pages(kids: string, count: number): string {
  return `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}>>endobj\n`;
}

describe("batch284 pdf page annots", () => {
  test("inline array lists refs with subtypes in order", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Annots[10 0 R 11 0 R]>>endobj\n"
      + "10 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]>>endobj\n"
      + "11 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 10 10]>>endobj\n"));
    expect(r.pageAnnots).toEqual([{
      page: 1, total: 2,
      annotations: [
        { objectNum: 10, subtype: "Text" },
        { objectNum: 11, subtype: "Link" },
      ],
    }]);
  });

  test("indirect array shared across pages marked", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Annots 20 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Annots 20 0 R>>endobj\n"
      + "20 0 obj[10 0 R]endobj\n"
      + "10 0 obj<</Type/Annot/Subtype/Highlight>>endobj\n"));
    expect(r.pageAnnots).toEqual([
      {
        page: 1, arrayObjectNum: 20, sharedArrayPages: [1, 2],
        total: 1,
        annotations: [
          { objectNum: 10, subtype: "Highlight", sharedPages: [1, 2] },
        ],
      },
      {
        page: 2, arrayObjectNum: 20, sharedArrayPages: [1, 2],
        total: 1,
        annotations: [
          { objectNum: 10, subtype: "Highlight", sharedPages: [1, 2] },
        ],
      },
    ]);
  });

  test("inline dict and same-page duplicate marked", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Annots["
      + "<</Type/Annot/Subtype/Square>> 10 0 R 10 0 R]>>endobj\n"
      + "10 0 obj<</Type/Annot/Subtype/Text>>endobj\n"));
    expect(r.pageAnnots[0]?.annotations).toEqual([
      { inline: true, subtype: "Square" },
      { objectNum: 10, subtype: "Text" },
      { objectNum: 10, subtype: "Text", duplicate: true },
    ]);
    expect(r.pageAnnots[0]?.total).toBe(3);
  });

  test("no annots and empty array are zero total", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Annots[]>>endobj\n"));
    expect(r.pageAnnots).toEqual([
      { page: 1, total: 0, annotations: [] },
      { page: 2, total: 0, annotations: [] },
    ]);
  });

  test("missing and bad entries warned, not guessed", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R"
      + "/Annots[98 0 R 12 0 R 123]>>endobj\n"
      + "12 0 obj/Foo endobj\n"));
    expect(r.pageAnnots[0]?.annotations).toEqual([
      { objectNum: 98 },
      { objectNum: 12 },
      {},
    ]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Annots 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Annots 对象 12 不是字典"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Annots 条目不是批注引用或内嵌字典"))).toBe(true);
  });

  test("annots not array or missing array warned", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Annots/Foo>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Annots 97 0 R>>endobj\n"));
    expect(r.pageAnnots).toEqual([
      { page: 1, total: 0, annotations: [] },
      { page: 2, arrayObjectNum: 97, total: 0, annotations: [] },
    ]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Annots 不是数组或引用缺失"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 2 页 /Annots 不是数组或引用缺失"))).toBe(true);
  });

  test("entries capped at 100 with total kept", () => {
    const refs = Array.from({ length: 105 },
      (_, i) => `${100 + i} 0 R`).join(" ");
    const objs = Array.from({ length: 105 },
      (_, i) => `${100 + i} 0 obj<</Type/Annot/Subtype/Text>>endobj\n`)
      .join("");
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + `3 0 obj<</Type/Page/Parent 2 0 R/Annots[${refs}]>>endobj\n`
      + objs));
    expect(r.pageAnnots[0]?.total).toBe(105);
    expect(r.pageAnnots[0]?.annotations.length).toBe(100);
    expect(r.pageAnnots[0]?.annotations[0])
      .toEqual({ objectNum: 100, subtype: "Text" });
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Annots 超过 100 条"))).toBe(true);
  });

  test("inspect shows page annots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch284-"));
    const file = join(dir, "page-annots.pdf");
    writeFileSync(file, makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Annots 20 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Annots 20 0 R>>endobj\n"
      + "20 0 obj[10 0 R <</Type/Annot/Subtype/Square>>]endobj\n"
      + "10 0 obj<</Type/Annot/Subtype/Text>>endobj\n"));
    const out = await inspectPdf(file);
    expect(out).toContain("页批注数组 4 条");
    expect(out).toContain(
      "- 第 1 页批注数组 2 条 数组 #20 与第 2 页共享数组"
      + "：#10 Text 与第 2 页共享；（内嵌） Square"
      + "（只列不应用不渲染）");
    expect(out).toContain(
      "- 第 2 页批注数组 2 条 数组 #20 与第 1 页共享数组"
      + "：#10 Text 与第 1 页共享；（内嵌） Square"
      + "（只列不应用不渲染）");
  });
});
