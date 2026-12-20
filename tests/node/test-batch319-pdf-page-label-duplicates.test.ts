// 第 319 批守卫：页码标签重复区间索引淘汰者逐条
// 定位（假 PDF）。此前重复先到者胜只给警告，被淘汰
// 者在哪一节点哪一位、胜者是谁无从定位；本批并入
// 节点坏条目清单（reason duplicate，带胜者定位），
// inspect 展示，只列不修复。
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

function makePdf(catalogExtra: string, extraObjects = ""): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch319 pdf page label duplicates", () => {
  test("same node duplicate located, first wins label", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/D/P(A-)>> 0<</S/R>>]>>"));
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.pages.map((p) => p.label)).toEqual(["A-1", "A-2"]);
    expect(r.pageLabelNodes[0]?.badEntryCount).toBe(1);
    expect(r.pageLabelNodes[0]?.badEntries).toEqual([
      {
        index: 3, inline: true, valueKind: "dict",
        reason: "duplicate", rangeIndex: 0,
        keptIndex: 1, keptInline: true, keptNodeInline: true,
      },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("页码标签区间索引 0 重复，先到者胜"))).toBe(true);
    const good = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/D>> 1<</S/R>>]>>"));
    expect(good.pageLabelNodes[0]?.badEntries).toBeUndefined();
  });

  test("ref spec and ref node duplicate located", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels 60 0 R",
      "60 0 obj<</Nums[0 61 0 R 0 62 0 R]>>endobj\n"
      + "61 0 obj<</S/D>>endobj\n"
      + "62 0 obj<</S/R>>endobj\n"));
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.pageLabelNodes[0]?.badEntries).toEqual([
      {
        index: 3, objectNum: 62, valueKind: "ref",
        reason: "duplicate", rangeIndex: 0,
        keptIndex: 1, keptObjectNum: 61, keptNodeObjectNum: 60,
      },
    ]);
  });

  test("cross node duplicate located on eliminated node", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/D>>]/Kids[60 0 R]>>",
      "60 0 obj<</Limits[0 1]/Nums[0<</S/R>> 1<</S/A>>]>>endobj\n"));
    expect(r.pageLabelRanges.map((x) => x.startIndex)).toEqual([0, 1]);
    expect(r.pageLabelNodes).toHaveLength(2);
    expect(r.pageLabelNodes[0]?.badEntries).toBeUndefined();
    expect(r.pageLabelNodes[1]?.badEntries).toEqual([
      {
        index: 1, inline: true, valueKind: "dict",
        reason: "duplicate", rangeIndex: 0,
        keptIndex: 1, keptInline: true, keptNodeInline: true,
      },
    ]);
  });

  test("triple duplicate both point at ultimate winner", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/D>> 0<</S/R>> 0<</S/A>>]>>"));
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.pageLabelNodes[0]?.badEntryCount).toBe(2);
    expect(r.pageLabelNodes[0]?.badEntries?.map((e) => [
      e.index, e.keptIndex,
    ])).toEqual([[3, 1], [5, 1]]);
    expect(r.warnings.filter((w) =>
      w.includes("区间索引 0 重复"))).toHaveLength(2);
  });

  test("duplicate merged with bad entries in one list", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[/Bad<</S/D>> 0<</S/D>> 0<</S/R>>]>>"));
    expect(r.pageLabelNodes[0]?.badEntryCount).toBe(2);
    expect(r.pageLabelNodes[0]?.badEntries?.map((e) => [
      e.index, e.reason,
    ])).toEqual([[1, "bad-index"], [5, "duplicate"]]);
  });

  test("duplicate beyond page count still located", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[5<</S/D>> 5<</S/R>>]>>"));
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.pageLabelRanges[0]?.beyondPageCount).toBe(true);
    expect(r.pageLabelNodes[0]?.badEntries).toEqual([
      {
        index: 3, inline: true, valueKind: "dict",
        reason: "duplicate", rangeIndex: 5,
        keptIndex: 1, keptInline: true, keptNodeInline: true,
      },
    ]);
  });

  test("duplicate list capped at 100, total kept", () => {
    const pairs = Array.from({ length: 106 },
      () => "0<</S/D>>").join(" ");
    const r = extractPdfText(makePdf(`/PageLabels<</Nums[${pairs}]>>`));
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.pageLabelNodes[0]?.badEntryCount).toBe(105);
    expect(r.pageLabelNodes[0]?.badEntries).toHaveLength(100);
    expect(r.pageLabelNodes[0]?.badEntries?.[99]?.index).toBe(201);
    expect(r.warnings.some((w) =>
      w.includes("页码标签节点 坏条目清单超过 100 个"))).toBe(true);
  });

  test("inspect pdf shows duplicate with winner", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch319-"));
    const path = join(dir, "dup.pdf");
    writeFileSync(path, makePdf(
      "/PageLabels 60 0 R",
      "60 0 obj<</Nums[0 61 0 R 0<</S/R>>]>>endobj\n"
      + "61 0 obj<</S/D>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain(
      "坏条目 1 条（第 3 位（内嵌） dict 重复索引已淘汰"
      + " 区间索引 0 先到者第 1 位 #61 节点 #60）");
  });
});
