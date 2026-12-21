// 第 328 批守卫：PDF 字典/数组容器内裸 `N G obj`
// 字样（假 PDF）。此前容器内同字样按对象出现计数，
// 扫描回退时高代号字样还可能被选成现行对象；本批
// `<< >>`/`[ ]` 内的裸字样不计入出现/重复/选中，
// 逐条定位最内层容器/深度/所属对象，不平衡容器
// 遇 endobj 等顶层词重置、不吞后续真对象。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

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

describe("batch328 pdf container embedded obj", () => {
  test("bare wording in dict not counted, owner located", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Note 3 0 obj>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.selectedObjects).toBe(4);
    expect(r.objectInventory.duplicateObjects).toEqual([]);
    expect(r.objectInventory.containerEmbeddedOccurrences).toBe(1);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 3, gen: 0, kind: "dictionary", depth: 1, ownerNum: 5 },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("字典/数组容器内 1 处 N G obj 裸字样不是对象出现")))
      .toBe(true);
  });

  test("array wording with higher generation does not become selected", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Kids[3 9 obj]>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.nonzeroGeneration).toEqual([]);
    expect(r.objectInventory.maxGeneration).toBe(0);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 3, gen: 9, kind: "array", depth: 2, ownerNum: 5 },
    ]);
    expect(r.pages.length).toBe(1);
  });

  test("nested containers report innermost kind and depth", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[<</B[9 0 obj]>>]>>endobj\n"
      + "6 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(6);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "array", depth: 4, ownerNum: 5 },
    ]);
  });

  test("top-level array object and trailer dict wording", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj[9 0 obj]endobj\n",
      "trailer<</Note 8 0 obj>>\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "array", depth: 1, ownerNum: 5 },
      { num: 8, gen: 0, kind: "dictionary", depth: 1 },
    ]);
  });

  test("unbalanced dict resets at endobj, next real object kept", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Note 9 0 obj endobj\n"
      + "6 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(6);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "dictionary", depth: 1, ownerNum: 5 },
    ]);
  });

  test("mismatched closers do not pop the wrong container", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A[1 2>> 9 0 obj]>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.containerEmbedded).toEqual([
      { num: 9, gen: 0, kind: "array", depth: 2, ownerNum: 5 },
    ]);
  });

  test("container list capped at 100, total kept", () => {
    let wording = "";
    for (let n = 100; n < 205; n++) wording += `${n} 0 obj `;
    const r = extractPdfText(makePdf(
      `5 0 obj<</Note[${wording}]>>endobj\n`));
    expect(r.objectInventory.containerEmbeddedOccurrences).toBe(105);
    expect(r.objectInventory.containerEmbedded).toHaveLength(100);
    expect(r.objectInventory.containerEmbedded[99]).toEqual(
      { num: 199, gen: 0, kind: "array", depth: 2, ownerNum: 5 });
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.warnings.some((w) =>
      w.includes("容器内 N G obj 字样 105 处，清单只列前 100 处")))
      .toBe(true);
  });

  test("inspect pdf shows container embedded wording", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch328-"));
    const path = join(dir, "container.pdf");
    writeFileSync(path, makePdf(
      "5 0 obj<</Note 9 0 obj>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("容器内字样 1 处未计（只列不修复）");
    expect(out).toContain(
      "- 容器内 N G obj 字样（属字典/数组，未计入出现）："
      + "#9 代 0（字典深 1，在 #5 内）");
  });
});
