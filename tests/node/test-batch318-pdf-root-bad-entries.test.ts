// 第 318 批守卫：/Threads、/OutputIntents、/PageLabels
// 三根坏条目逐条定位（假 PDF）。此前原始与列出差异
// 只给计数，坏条目位置/形态/原因无从定位；本批逐条
// 列 index/objectNum/valueKind/reason（上限 100），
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

const THREAD = "63 0 obj<</Type/Thread/F 64 0 R"
  + "/I<</Title(Story)>>>>endobj\n"
  + "64 0 obj<</Type/Bead/T 63 0 R/N 64 0 R/V 64 0 R"
  + "/P 3 0 R/R[0 0 10 10]>>endobj\n";

describe("batch318 pdf root bad entries", () => {
  test("output intents bad entries located by position", () => {
    const r = extractPdfText(makePdf(
      "/OutputIntents[<</Type/OutputIntent/S/GTS_PDFA1>>"
      + " 99 0 R 42 /Name]"));
    expect(r.outputIntents).toHaveLength(1);
    expect(r.outputIntentsRoot).toEqual({
      inline: true, entryCount: 4, badEntryCount: 3,
      badEntries: [
        { index: 2, objectNum: 99, valueKind: "ref", reason: "missing" },
        { index: 3, valueKind: "number", reason: "not-dict" },
        { index: 4, valueKind: "name", reason: "not-dict" },
      ],
    });
  });

  test("output intents truncated entries located past cap", () => {
    const items = Array.from({ length: 102 },
      () => "<</Type/OutputIntent/S/GTS_PDFX>>").join(" ");
    const r = extractPdfText(makePdf(`/OutputIntents[${items}]`));
    expect(r.outputIntents).toHaveLength(100);
    expect(r.outputIntentsRoot?.badEntryCount).toBe(2);
    expect(r.outputIntentsRoot?.badEntries).toEqual([
      { index: 101, inline: true, valueKind: "dict", reason: "truncated" },
      { index: 102, inline: true, valueKind: "dict", reason: "truncated" },
    ]);
  });

  test("bad entry list capped at 100, total kept", () => {
    const items = Array.from({ length: 105 }, (_, i) => String(i)).join(" ");
    const r = extractPdfText(makePdf(`/OutputIntents[${items}]`));
    expect(r.outputIntentsRoot?.badEntryCount).toBe(105);
    expect(r.outputIntentsRoot?.badEntries).toHaveLength(100);
    expect(r.outputIntentsRoot?.badEntries?.[99]?.index).toBe(100);
    expect(r.warnings.some((w) =>
      w.includes("OutputIntents 坏条目清单超过 100 个"))).toBe(true);
  });

  test("threads bad entries located, unattached not counted", () => {
    const r = extractPdfText(makePdf(
      "/Threads[63 0 R 99 0 R (text)]", THREAD
      + "65 0 obj<</Type/Thread/F 64 0 R>>endobj\n"));
    expect(r.threads).toHaveLength(2);
    expect(r.threadsRoot).toEqual({
      inline: true, entryCount: 3, unattachedCount: 1,
      badEntryCount: 2,
      badEntries: [
        { index: 2, objectNum: 99, valueKind: "ref", reason: "missing" },
        { index: 3, valueKind: "string", reason: "not-dict" },
      ],
    });
    expect(JSON.stringify(r.threadsRoot)).not.toContain("text");
  });

  test("page label bad pairs located with reasons", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[/Bad<</S/D>> 0 42 1 99 0 R"
      + " 2<</S/X>> 3<</S/D/St 0>>]>>"));
    expect(r.pageLabelRanges).toEqual([]);
    expect(r.pageLabelNodes).toHaveLength(1);
    expect(r.pageLabelNodes[0]?.badEntryCount).toBe(5);
    expect(r.pageLabelNodes[0]?.badEntries).toEqual([
      { index: 1, valueKind: "name", reason: "bad-index" },
      {
        index: 3, valueKind: "number", reason: "bad-spec",
        rangeIndex: 0,
      },
      {
        index: 5, objectNum: 99, valueKind: "ref",
        reason: "missing", rangeIndex: 1,
      },
      {
        index: 7, inline: true, valueKind: "dict",
        reason: "bad-style", rangeIndex: 2,
      },
      {
        index: 9, inline: true, valueKind: "dict",
        reason: "bad-start", rangeIndex: 3,
      },
    ]);
  });

  test("page label odd tail located, good range kept", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/D>> 7]>>"));
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.pages.map((p) => p.label)).toEqual(["1", "2"]);
    expect(r.pageLabelNodes[0]?.badEntries).toEqual([
      { index: 3, valueKind: "number", reason: "odd-tail" },
    ]);
    const good = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/D>>]>>/OutputIntents[]/Threads[]"));
    expect(good.pageLabelNodes[0]?.badEntries).toBeUndefined();
    expect(good.outputIntentsRoot?.badEntries).toBeUndefined();
    expect(good.threadsRoot?.badEntries).toBeUndefined();
  });

  test("page label truncated pairs located past range cap", () => {
    const pairs = Array.from({ length: 1001 },
      (_, i) => `${i}<</S/D>>`).join(" ");
    const r = extractPdfText(makePdf(`/PageLabels<</Nums[${pairs}]>>`));
    expect(r.pageLabelRanges).toHaveLength(1000);
    expect(r.pageLabelNodes[0]?.badEntryCount).toBe(1);
    expect(r.pageLabelNodes[0]?.badEntries).toEqual([
      { index: 2001, valueKind: "number", reason: "truncated" },
    ]);
  });

  test("inspect pdf shows bad entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch318-"));
    const path = join(dir, "bad.pdf");
    writeFileSync(path, makePdf(
      "/PageLabels<</Nums[0<</S/X>> 7]>>"
      + "/OutputIntents[99 0 R]/Threads[98 0 R]"));
    const out = await inspectPdf(path);
    expect(out).toContain(
      "坏条目 2 条（第 1 位（内嵌） dict 样式认不出 区间索引 0"
      + "、第 3 位 number 奇数末条无配对）");
    expect(out).toContain(
      "输出意图根（内嵌） 原始 1 条 实际列出 0 个"
      + " 坏条目 1 条（第 1 位 #99 ref 引用缺失）");
    expect(out).toContain(
      "文章线索根（内嵌） 原始 1 条 实际列出 0 条"
      + " 坏条目 1 条（第 1 位 #98 ref 引用缺失）");
  });
});
