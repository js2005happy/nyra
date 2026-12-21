// 第 329 批守卫：PDF 对象体边界容器感知（假 PDF）。
// 此前字典/数组容器内裸 stream/endobj 仍按体边界
// 定位：/A[stream\n] 误认流、/A[endobj] 截断字典
// 其后键丢失；缺 endobj 时体吞后续真对象。本批
// 容器内裸词只记回退候选，容器关闭后顶层词胜出，
// 不平衡容器遇结构词/下一对象头/文件尾回退候选，
// 缺 endobj 体止于下一对象头/trailer。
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

describe("batch329 pdf container body boundary", () => {
  test("bare stream in array does not become a stream", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[stream\n]/Type/Note>>endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
    expect(r.objectInventory.occurrences).toBe(4);
  });

  test("bare endobj in array does not truncate the dict", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[endobj]/Type/Note>>endobj\n"));
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.pages.length).toBe(1);
  });

  test("real stream after dict with bare stream wording wins", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Length 5/A[stream\n]>>stream\nHello\n"
      + "endstream endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.objectInventory.occurrences).toBe(4);
  });

  test("top-level array object with bare stream and endobj", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj[stream\n endobj]endobj\n"
      + "6 0 obj<</Type/Note>>endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });

  test("unbalanced dict stream falls back, next object kept", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Length 5 stream\nHello\nendstream endobj\n"
      + "6 0 obj<</Type/Note>>endobj\n"));
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(6);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });

  test("unbalanced dict endobj falls back, next object kept", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Note 1 endobj\n"
      + "6 0 obj<</Type/Note>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(6);
    expect(r.objectInventory.typeCounts).toContainEqual(
      { type: "Note", count: 1 });
  });

  test("missing endobj does not swallow next object stream", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Length 5>>\n"
      + "6 0 obj<</Length 5>>stream\nHello\nendstream endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.streamObjects).toBe(1);
  });

  test("missing endobj stops at trailer", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Length 5>>\n",
      "trailer<</Type/TrailerType/Size 6>>\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.streamObjects).toBe(0);
    // trailer 字典未被吞进 5 号对象字典冒充其 /Type。
    expect(r.objectInventory.typeCounts).not.toContainEqual(
      { type: "TrailerType", count: 1 });
  });
});
