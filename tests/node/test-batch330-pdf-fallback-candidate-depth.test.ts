// 第 330 批守卫：PDF 对象体边界回退候选带深度
// （假 PDF）。329 批残余：平衡容器内裸 stream/
// endobj 的回退候选残留，后续另一不平衡容器遇
// 结构词/文件尾时会被误认作边界，截断字典或
// 误认流。本批候选带记录时深度，容器关闭到该
// 深度以下即撤销，撤销后后续裸词可重新记候选；
// 候选所在容器始终未关闭时仍认候选。
import { describe, expect, test } from "bun:test";
import { extractPdfText } from "../../src/pdfText.ts";

function makePdf(extra = "", trailer = ""): Buffer {
  const body = "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
    + extra
    + trailer
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch330 pdf fallback candidate depth", () => {
  test("balanced stream candidate cleared, later unbalanced stream wins", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[stream\n]/Type/Note/B<</Length 5 stream\n"
      + "Hello\nendstream endobj\n"
      + "6 0 obj<</Type/Other>>endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Other", count: 1 });
  });

  test("balanced endobj candidate cleared before trailer in unbalanced dict", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[endobj]/Type/Note/B<<\n",
      "trailer<</Type/TrailerType/Size 6>>\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
    expect(r.objectInventory.typeCounts).not.toContainEqual(
      { type: "TrailerType", count: 1 });
  });

  test("balanced stream candidate cleared, unbalanced dict at EOF no stream", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[stream\n]/Type/Note/B<<\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });

  test("balanced endobj cleared, later unbalanced endobj is the boundary", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[endobj]/Type/Note/B<< /C 1 endobj\n"
      + "6 0 obj<</Type/Other>>endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Other", count: 1 });
  });

  test("nested balanced candidate cleared, outer unbalanced stream wins", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A<</B[stream\n]>>/Type/Note/Length 5 stream\n"
      + "Hello\nendstream endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });

  test("candidate kept while its container never closes", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[stream\n/B[1]/Type/Note\nendstream endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.objectInventory.occurrences).toBe(4);
    // 候选 stream 之前字典无 /Type，其后键属流数据不计。
    expect(r.objectInventory.typeCounts).not.toContainEqual(
      { type: "Note", count: 1 });
  });

  test("balanced stream cleared before startxref in unbalanced dict", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[stream\n]/Type/Note/B<<\nstartxref\n0\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });

  test("balanced endobj cleared, unbalanced array at EOF keeps dict", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[endobj]/Type/Note/B[\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });
});
