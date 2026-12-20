// 第 204 批守卫：PDF 内容流按页树顺序（假 PDF）。
// 覆盖：对象乱序仍按页序、嵌套 Pages+Contents 数组序、
// 无页树回退文件位置、未引用流附后明示、页树成环不死循环。
import { describe, expect, test } from "bun:test";
import { extractPdfText } from "../../src/pdfText.ts";

function streamObj(num: number, text: string): string {
  const content = `BT (${text}) Tj ET`;
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

describe("batch204 pdf page order", () => {
  test("streams follow page order, not file position", () => {
    // 文件里先放第 2 页内容流（5）再放第 1 页（4）。
    const pdf = Buffer.from(
      "%PDF-1.7\n"
      + streamObj(5, "second page")
      + streamObj(4, "first page")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
      + "6 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
      + "%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.pageOrderedStreams).toBe(2);
    expect(r.text.indexOf("first page")).toBeLessThan(r.text.indexOf("second page"));
    expect(r.streams.map((s) => s.text)).toEqual(["first page", "second page"]);
  });

  test("nested pages node and contents array keep order", () => {
    const pdf = Buffer.from(
      "%PDF-1.7\n"
      + streamObj(7, "part B")
      + streamObj(4, "part A")
      + streamObj(8, "last page")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[9 0 R 6 0 R]/Count 2>>endobj\n"
      + "9 0 obj<</Type/Pages/Parent 2 0 R/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 9 0 R/Contents[4 0 R 7 0 R]>>endobj\n"
      + "6 0 obj<</Type/Page/Parent 2 0 R/Contents 8 0 R>>endobj\n"
      + "%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.pageOrderedStreams).toBe(3);
    // 第 213 批：同页 Contents 数组合并为一条逻辑流，streams 一页一项。
    expect(r.streams.map((s) => s.text)).toEqual(["part A\npart B", "last page"]);
  });

  test("no page tree falls back to file position", () => {
    const pdf = Buffer.from(
      "%PDF-1.7\n" + streamObj(4, "alpha") + streamObj(5, "beta") + "%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.pageOrderedStreams).toBe(0);
    expect(r.streams.map((s) => s.text)).toEqual(["alpha", "beta"]);
  });

  test("unreferenced stream appended after page text with warning", () => {
    const pdf = Buffer.from(
      "%PDF-1.7\n"
      + streamObj(8, "orphan note")
      + streamObj(4, "page text")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
      + "%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.pageOrderedStreams).toBe(1);
    expect(r.streams.map((s) => s.text)).toEqual(["page text", "orphan note"]);
    expect(r.warnings.join(" ")).toContain("未被页树引用");
  });

  test("cyclic page tree terminates with warning, page text kept once", () => {
    const pdf = Buffer.from(
      "%PDF-1.7\n"
      + streamObj(4, "only page")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R 2 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
      + "%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.pageOrderedStreams).toBe(1);
    expect(r.text).toContain("only page");
    expect(r.warnings.join(" ")).toContain("重复出现");
  });

  test("missing contents object is skipped with warning, other pages kept", () => {
    const pdf = Buffer.from(
      "%PDF-1.7\n"
      + streamObj(5, "kept page")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 99 0 R>>endobj\n"
      + "6 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
      + "%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.pageOrderedStreams).toBe(1);
    expect(r.text).toContain("kept page");
    expect(r.warnings.join(" ")).toContain("内容流 99 不存在");
  });
});
