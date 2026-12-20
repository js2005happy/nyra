// 第 316 批守卫：/Threads、/OutputIntents、/PageLabels
// 三根细节（假 PDF）。根对象号/内嵌、原始条目数与
// 实际列出对照、未挂载线索数、数字树节点/区间数、
// 根未识别键只列名且嵌套流排除正文，引用缺失与
// 形状不合分别明示，inspect 展示。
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
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const THREAD = "63 0 obj<</Type/Thread/F 64 0 R"
  + "/I<</Title(Story)>>>>endobj\n"
  + "64 0 obj<</Type/Bead/T 63 0 R/N 64 0 R/V 64 0 R"
  + "/P 3 0 R/R[0 0 10 10]>>endobj\n";

describe("batch316 pdf threads/outputintents/pagelabels root detail", () => {
  test("referenced roots listed with raw counts", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels 60 0 R/OutputIntents 61 0 R/Threads 62 0 R",
      "60 0 obj<</Nums[0<</S/D>>]/VendorKey 70 0 R>>endobj\n"
      + "61 0 obj[<</Type/OutputIntent/S/GTS_PDFA1"
      + "/OutputConditionIdentifier(x)>> 42]endobj\n"
      + "62 0 obj[63 0 R]endobj\n"
      + THREAD
      + streamObj(70, "BT (vendor secret) Tj ET")));
    expect(r.pageLabelsRoot).toEqual({
      objectNum: 60, keyCount: 2, numsCount: 2,
      nodeCount: 1, rangeCount: 1, customKeys: ["VendorKey"],
    });
    // 第 318 批：坏条目逐条定位（第 2 位数字不是字典）。
    expect(r.outputIntentsRoot).toEqual({
      objectNum: 61, entryCount: 2, badEntryCount: 1,
      badEntries: [
        { index: 2, valueKind: "number", reason: "not-dict" },
      ],
    });
    expect(r.outputIntents).toHaveLength(1);
    expect(r.threadsRoot).toEqual({
      objectNum: 62, entryCount: 1, unattachedCount: 0,
    });
    expect(r.threads).toHaveLength(1);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor secret");
  });

  test("inline roots listed, empty arrays", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Nums[0<</S/r/P(a-)>>]>>"
      + "/OutputIntents[]/Threads[]"));
    expect(r.pageLabelsRoot).toEqual({
      inline: true, keyCount: 1, numsCount: 2,
      nodeCount: 1, rangeCount: 1,
    });
    expect(r.pages[0]?.label).toBe("a-i");
    expect(r.outputIntentsRoot).toEqual({ inline: true, entryCount: 0 });
    expect(r.threadsRoot).toEqual({
      inline: true, entryCount: 0, unattachedCount: 0,
    });
  });

  test("page labels kids root counts nodes", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Kids[60 0 R]>>",
      "60 0 obj<</Limits[0 0]/Nums[0<</S/D>>]>>endobj\n"));
    expect(r.pageLabelsRoot).toEqual({
      inline: true, keyCount: 1, kidsCount: 1,
      nodeCount: 2, rangeCount: 1,
    });
    expect(r.pageLabelRanges).toHaveLength(1);
  });

  test("unattached thread counted against root", () => {
    const r = extractPdfText(makePdf("/Threads[]", THREAD));
    expect(r.threadsRoot).toEqual({
      inline: true, entryCount: 0, unattachedCount: 1,
    });
    expect(r.threads).toHaveLength(1);
    expect(r.threads[0]?.unattached).toBe(true);
  });

  test("missing root objects distinguished from bad shapes", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels 99 0 R/OutputIntents 98 0 R/Threads 97 0 R"));
    expect(r.pageLabelsRoot).toBeUndefined();
    expect(r.outputIntentsRoot).toBeUndefined();
    expect(r.threadsRoot).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/PageLabels 对象 99 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/OutputIntents 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Threads 对象 97 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("不是数组"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("不是数字树字典")))
      .toBe(false);
  });

  test("bad root shapes warned, roots absent", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels 42/OutputIntents/NotArray/Threads 7"));
    expect(r.pageLabelsRoot).toBeUndefined();
    expect(r.outputIntentsRoot).toBeUndefined();
    expect(r.threadsRoot).toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("/PageLabels 不是数字树字典"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/OutputIntents 不是数组"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Threads 不是数组")))
      .toBe(true);
  });

  test("bad root streams excluded from text", () => {
    const r = extractPdfText(makePdf(
      "/OutputIntents 70 0 R/Threads 71 0 R",
      streamObj(70, "BT (intent secret) Tj ET")
      + streamObj(71, "BT (thread secret) Tj ET")));
    expect(r.outputIntentsRoot).toBeUndefined();
    expect(r.threadsRoot).toBeUndefined();
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("intent secret");
    expect(r.text).not.toContain("thread secret");
  });

  test("inspect pdf shows roots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch316-"));
    const path = join(dir, "roots.pdf");
    writeFileSync(path, makePdf(
      "/PageLabels 60 0 R/OutputIntents 61 0 R/Threads[63 0 R]",
      "60 0 obj<</Nums[0<</S/D>>]/VendorKey 1>>endobj\n"
      + "61 0 obj[<</Type/OutputIntent/S/GTS_PDFA1>>]endobj\n"
      + THREAD));
    const out = await inspectPdf(path);
    expect(out).toContain("页码标签根 #60节点 1 个区间 1 个");
    expect(out).toContain("页码标签根 #60 键 2 个 Nums 原始 2 条");
    expect(out).toContain("未识别键（只列名）：/VendorKey");
    expect(out).toContain("输出意图根 #61 原始 1 条 实际列出 1 个");
    expect(out).toContain("文章线索根（内嵌） 原始 1 条 实际列出 1 条");
    expect(out).toContain("含未挂载 0 条");
  });
});
