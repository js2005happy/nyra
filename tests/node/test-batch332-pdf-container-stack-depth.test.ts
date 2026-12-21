// 第 332 批守卫：PDF 容器栈深度不再封顶 1000
// （假 PDF）。此前超深只计数、最内层种类按栈顶
// 近似，超深处不配对关闭符还会误减深度；本批
// 紧凑类型数组栈，种类/深度/起始位置超深精确，
// 体边界与容器内字样定位同口径。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function makePdf(extra = ""): Buffer {
  const body = "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
    + extra
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch332 pdf container stack depth", () => {
  test("innermost kind exact beyond 1000 arrays", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj" + "[".repeat(1000) + "<<9 0 obj>>"
      + "]".repeat(1000) + "endobj\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "dictionary", depth: 1001, ownerNum: 5 },
    ]);
  });

  test("mismatched dict closer does not shrink deep arrays", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj" + "[".repeat(1001) + ">> 9 0 obj"
      + "]".repeat(1001) + "endobj\n"));
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "array", depth: 1001, ownerNum: 5 },
    ]);
  });

  test("mismatched array closer does not shrink deep dicts", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj" + "<<".repeat(1001) + "] 9 0 obj"
      + ">>".repeat(1001) + "endobj\n"));
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "dictionary", depth: 1001, ownerNum: 5 },
    ]);
  });

  test("alternating containers depth exact at 1200", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj" + "[<<".repeat(600) + "9 0 obj"
      + ">>]".repeat(600) + "endobj\n"));
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "dictionary", depth: 1200, ownerNum: 5 },
    ]);
  });

  test("closing 1001 arrays exactly frees next real object", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj" + "[".repeat(1001) + "]".repeat(1001)
      + " 9 0 obj endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.containerEmbedded).toEqual([]);
    expect(r.objectInventory.highestObjectNum).toBe(9);
  });

  test("bare stream in deep balanced arrays is not a stream", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A" + "[".repeat(1001) + "stream\n"
      + "]".repeat(1001) + "/Title(Real)>>endobj\n"
      + "6 0 obj<</Title(Next)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.streamObjects).toBe(0);
    expect(r.objectInventory.highestObjectNum).toBe(6);
  });

  test("bare endobj in deep balanced arrays does not truncate", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A" + "[".repeat(1001) + "endobj"
      + "]".repeat(1001) + "/Title(Real)>>endobj\n"
      + "6 0 obj<</Title(Next)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(6);
    expect(r.pages.length).toBe(1);
  });

  test("inspect pdf shows deep container wording", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch332-"));
    const path = join(dir, "deep.pdf");
    writeFileSync(path, makePdf(
      "5 0 obj" + "[".repeat(1000) + "<<9 0 obj>>"
      + "]".repeat(1000) + "endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain(
      "- 容器内 N G obj 字样（属字典/数组，未计入出现）："
      + "#9 代 0（字典深 1001，在 #5 内）");
  });
});
