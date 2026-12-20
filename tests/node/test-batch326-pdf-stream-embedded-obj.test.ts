// 第 326 批守卫：PDF 流数据内 `N G obj` 字样（假 PDF）。
// 此前对象出现按全文件扫描计数，流内同字样多计，扫描
// 回退时还可能被选成现行对象；本批落在已接受对象流
// 数据区间内的字样不计入出现/重复/选中，逐条定位。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(content: string, extraObjects = ""): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, content)
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch326 pdf stream embedded obj", () => {
  test("obj wording in content stream not counted as occurrence", () => {
    const r = extractPdfText(makePdf("BT (see 9 0 obj here) Tj ET"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.selectedObjects).toBe(4);
    expect(r.objectInventory.streamEmbeddedOccurrences).toBe(1);
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 9, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.duplicateObjectCount).toBe(0);
    expect(r.warnings.some((w) =>
      w.includes("流数据内 1 处 N G obj 字样属流内容"))).toBe(true);
    expect(r.text).toContain("see 9 0 obj here");
  });

  test("embedded same-num wording is not a duplicate definition", () => {
    const r = extractPdfText(makePdf(
      "BT (3 0 obj<</Type/Page>>) Tj ET"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.duplicateObjects).toEqual([]);
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 3, gen: 0, ownerNum: 50 },
    ]);
    expect(r.pages.length).toBe(1);
  });

  test("embedded higher generation does not become selected", () => {
    const r = extractPdfText(makePdf(
      "BT (page text) Tj ET",
      streamObj(60, "3 9 obj<</Type/Page/Parent 2 0 R>>endobj")));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.nonzeroGeneration).toEqual([]);
    expect(r.objectInventory.maxGeneration).toBe(0);
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 3, gen: 9, ownerNum: 60 },
    ]);
    expect(r.text).toContain("page text");
  });

  test("embedded wording across streams located by owner in order", () => {
    const r = extractPdfText(makePdf(
      "BT (7 1 obj) Tj ET",
      streamObj(60, "8 2 obj and 9 0 obj")));
    expect(r.objectInventory.streamEmbeddedOccurrences).toBe(3);
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 1, ownerNum: 50 },
      { num: 8, gen: 2, ownerNum: 60 },
      { num: 9, gen: 0, ownerNum: 60 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
  });

  test("declared length span covers inner endstream wording", () => {
    const content = "x endstream 7 0 obj y";
    const r = extractPdfText(makePdf(
      "BT (page text) Tj ET", streamObj(60, content)));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 60 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
  });

  test("bogus length does not swallow following real object", () => {
    const r = extractPdfText(makePdf(
      "BT (page text) Tj ET",
      "60 0 obj<</Length 9999>>stream\nabc\nendstream endobj\n"
      + "61 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.streamEmbeddedOccurrences).toBe(0);
    expect(r.objectInventory.occurrences).toBe(6);
    expect(r.objectInventory.highestObjectNum).toBe(61);
  });

  test("embedded list capped at 100, total kept", () => {
    let content = "";
    for (let n = 100; n < 205; n++) content += `${n} 0 obj `;
    const r = extractPdfText(makePdf(content));
    expect(r.objectInventory.streamEmbeddedOccurrences).toBe(105);
    expect(r.objectInventory.streamEmbedded).toHaveLength(100);
    expect(r.objectInventory.streamEmbedded[99]).toEqual(
      { num: 199, gen: 0, ownerNum: 50 });
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.warnings.some((w) =>
      w.includes("流数据内 N G obj 字样 105 处，清单只列前 100 处")))
      .toBe(true);
  });

  test("inspect pdf shows stream embedded wording", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch326-"));
    const path = join(dir, "embedded.pdf");
    writeFileSync(path, makePdf("BT (see 9 0 obj here) Tj ET"));
    const out = await inspectPdf(path);
    expect(out).toContain("流内字样 1 处未计（只列不修复）");
    expect(out).toContain(
      "- 流内 N G obj 字样（属流内容，未计入出现）：#9 代 0（在 #50 流内）");
  });
});
