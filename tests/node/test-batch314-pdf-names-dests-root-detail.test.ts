// 第 314 批守卫：Catalog /Names 根与旧式 /Dests 根细节
// （假 PDF）。根对象号/内嵌、原始树数/条目数与实际
// 列出对照、逐树根对象号/内嵌/已知标记、未识别树
// 只列名且嵌套流排除正文，引用缺失与形状不合分别
// 明示，inspect 展示。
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

describe("batch314 pdf names dests root detail", () => {
  test("referenced roots listed with raw counts and tree roots", () => {
    const r = extractPdfText(makePdf(
      "/Names 60 0 R/Dests 61 0 R",
      "60 0 obj<</Dests 62 0 R/Pages<</Names[(p1) 3 0 R]>>"
      + "/VendorTree<</Names[(x) 3 0 R]>>>>endobj\n"
      + "61 0 obj<</old1[3 0 R/Fit]/old2[3 0 R/FitH 10]>>endobj\n"
      + "62 0 obj<</Names[(chap)[3 0 R/Fit]]>>endobj\n"));
    expect(r.namesRoot).toEqual({
      objectNum: 60,
      treeCount: 3,
      trees: [
        { key: "Dests", objectNum: 62, known: true },
        { key: "Pages", inline: true, known: true },
        { key: "VendorTree", inline: true },
      ],
    });
    expect(r.legacyDestsRoot).toEqual({ objectNum: 61, entryCount: 2 });
    expect(r.nameTreeCustomKeys).toEqual(["VendorTree"]);
  });

  test("inline empty roots listed, absent roots default", () => {
    const r = extractPdfText(makePdf("/Names<<>>/Dests<<>>"));
    expect(r.namesRoot).toEqual({ inline: true, treeCount: 0, trees: [] });
    expect(r.legacyDestsRoot).toEqual({ inline: true, entryCount: 0 });
    const bare = extractPdfText(makePdf(""));
    expect(bare.namesRoot).toBeUndefined();
    expect(bare.legacyDestsRoot).toBeUndefined();
  });

  test("custom tree names only, nested streams excluded from text", () => {
    const r = extractPdfText(makePdf(
      "/Names<</VendorTree<</Blob 70 0 R>>/Dests<</Names[]>>>>",
      streamObj(70, "BT (vendor secret) Tj ET")));
    expect(r.nameTreeCustomKeys).toEqual(["VendorTree"]);
    expect(r.namesRoot?.trees).toEqual([
      { key: "VendorTree", inline: true },
      { key: "Dests", inline: true, known: true },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor secret");
  });

  test("missing root objects distinguished from bad shapes", () => {
    const r = extractPdfText(makePdf("/Names 99 0 R/Dests 98 0 R"));
    expect(r.namesRoot).toBeUndefined();
    expect(r.legacyDestsRoot).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Names 对象 99 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Dests 对象 98 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("不是字典"))).toBe(false);
  });

  test("bad root shapes warned, roots absent", () => {
    const r = extractPdfText(makePdf("/Names/NotADict/Dests 42"));
    expect(r.namesRoot).toBeUndefined();
    expect(r.legacyDestsRoot).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Names 不是字典")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Dests 不是字典")))
      .toBe(true);
  });

  test("tree count exposes truncation beyond 100", () => {
    const trees = Array.from({ length: 101 },
      (_, i) => `/T${i}<</Names[]>>`).join("");
    const r = extractPdfText(makePdf(`/Names<<${trees}>>`));
    expect(r.namesRoot?.treeCount).toBe(101);
    expect(r.namesRoot?.trees).toHaveLength(100);
    expect(r.warnings.some((w) => w.includes("名字树超过 100 棵")))
      .toBe(true);
  });

  test("known trees all marked known, custom keys absent", () => {
    const r = extractPdfText(makePdf(
      "/Names<</Dests<</Names[]>>/AP<</Names[]>>/JavaScript<</Names[]>>"
      + "/EmbeddedFiles<</Names[]>>>>"));
    expect(r.namesRoot?.trees.every((t) => t.known === true)).toBe(true);
    expect(r.nameTreeCustomKeys).toBeUndefined();
  });

  test("inspect pdf shows roots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch314-"));
    const path = join(dir, "roots.pdf");
    writeFileSync(path, makePdf(
      "/Names 60 0 R/Dests<</old1[3 0 R/Fit]>>",
      "60 0 obj<</Dests<</Names[(chap)[3 0 R/Fit]]>>"
      + "/VendorTree<</Names[]>>>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("名字树根 #60原始 2 棵");
    expect(out).toContain("旧式目标根（内嵌）原始 1 条");
    expect(out).toContain("名字树根 #60 原始 2 棵 实际列出 2 棵");
    expect(out).toContain("VendorTree（内嵌）（未识别，只列名）");
    expect(out).toContain("旧式命名目标根（内嵌） 原始 1 条");
  });
});
