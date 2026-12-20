// 第 317 批守卫：页码标签数字树节点清单（假 PDF）。
// 先序逐节点深度/来源/Limits/Nums·Kids 原始条数/
// 区间索引/未识别键（只列名、嵌套流排除正文），
// 缺失/非字典/重复节点占位定位，inspect 展示。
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

describe("batch317 pdf page label nodes", () => {
  test("nested nodes listed preorder with limits and counts", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels 60 0 R",
      "60 0 obj<</Kids[61 0 R 62 0 R]>>endobj\n"
      + "61 0 obj<</Limits[0 0]/Nums[0<</S/r>>]/VendorKey 70 0 R>>endobj\n"
      + "62 0 obj<</Limits[1 1]/Nums[1<</S/D/St 5>>]>>endobj\n"
      + streamObj(70, "BT (vendor secret) Tj ET")));
    expect(r.pageLabelNodes).toEqual([
      { depth: 0, objectNum: 60, keyCount: 1, kidsCount: 2 },
      {
        depth: 1, objectNum: 61, keyCount: 3, limits: [0, 0],
        numsCount: 2, rangeIndexCount: 1, rangeIndices: [0],
        customKeys: ["VendorKey"],
      },
      {
        depth: 1, objectNum: 62, keyCount: 2, limits: [1, 1],
        numsCount: 2, rangeIndexCount: 1, rangeIndices: [1],
      },
    ]);
    expect(r.pageLabelsRoot?.nodeCount).toBe(3);
    expect(r.pages.map((p) => p.label)).toEqual(["i", "5"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor secret");
    expect(JSON.stringify(r.pageLabelNodes)).not.toContain("secret");
  });

  test("inline root and inline kid marked inline", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Kids[<</Limits[0 1]/Nums[0<</S/D>>]>>]>>"));
    expect(r.pageLabelNodes).toEqual([
      { depth: 0, inline: true, keyCount: 1, kidsCount: 1 },
      {
        depth: 1, inline: true, keyCount: 2, limits: [0, 1],
        numsCount: 2, rangeIndexCount: 1, rangeIndices: [0],
      },
    ]);
  });

  test("bad limits and bad nums/kids shapes keep node, counts absent", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Kids[61 0 R]>>",
      "61 0 obj<</Limits[5 2]/Nums/NotArray/Kids 7>>endobj\n"));
    expect(r.pageLabelNodes).toEqual([
      { depth: 0, inline: true, keyCount: 1, kidsCount: 1 },
      { depth: 1, objectNum: 61, keyCount: 3 },
    ]);
    expect(r.warnings.some((w) => w.includes("/Limits 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Nums 不是数组")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Kids 不是数组")))
      .toBe(true);
  });

  test("missing and non-dict kids leave unreadable placeholders", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Kids[99 0 R 42]>>"));
    expect(r.pageLabelNodes).toEqual([
      { depth: 0, inline: true, keyCount: 1, kidsCount: 2 },
      { depth: 1, objectNum: 99, unreadable: true },
      { depth: 1, unreadable: true },
    ]);
    expect(r.pageLabelsRoot?.nodeCount).toBe(1);
    expect(r.warnings.filter((w) =>
      w.includes("节点不存在或不是字典"))).toHaveLength(2);
  });

  test("shared kid listed once plus duplicate placeholder", () => {
    const r = extractPdfText(makePdf(
      "/PageLabels<</Kids[61 0 R 61 0 R]>>",
      "61 0 obj<</Limits[0 1]/Nums[0<</S/D>>]>>endobj\n"));
    expect(r.pageLabelNodes).toEqual([
      { depth: 0, inline: true, keyCount: 1, kidsCount: 2 },
      {
        depth: 1, objectNum: 61, keyCount: 2, limits: [0, 1],
        numsCount: 2, rangeIndexCount: 1, rangeIndices: [0],
      },
      { depth: 1, objectNum: 61, duplicate: true },
    ]);
    expect(r.pageLabelRanges).toHaveLength(1);
    expect(r.warnings.some((w) => w.includes("重复出现"))).toBe(true);
  });

  test("custom keys capped at 100, values never listed", () => {
    const keys = Array.from({ length: 105 }, (_, i) =>
      `/K${i}(secret${i})`).join("");
    const r = extractPdfText(makePdf(
      "/PageLabels<</Kids[61 0 R]>>",
      `61 0 obj<</Nums[0<</S/D>>]${keys}>>endobj\n`));
    const node = r.pageLabelNodes[1];
    expect(node?.customKeys).toHaveLength(100);
    expect(node?.customKeys?.[0]).toBe("K0");
    expect(JSON.stringify(r.pageLabelNodes)).not.toContain("secret");
    expect(r.warnings.some((w) =>
      w.includes("节点未识别键超过 100 个"))).toBe(true);
  });

  test("no page labels means empty node list", () => {
    const r = extractPdfText(makePdf(""));
    expect(r.pageLabelNodes).toEqual([]);
    expect(r.pageLabelsRoot).toBeUndefined();
    const bad = extractPdfText(makePdf("/PageLabels 99 0 R"));
    expect(bad.pageLabelNodes).toEqual([]);
  });

  test("inspect pdf shows label nodes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch317-"));
    const path = join(dir, "nodes.pdf");
    writeFileSync(path, makePdf(
      "/PageLabels 60 0 R",
      "60 0 obj<</Kids[61 0 R 99 0 R]>>endobj\n"
      + "61 0 obj<</Limits[0 1]/Nums[0<</S/D>>]/VendorKey 1>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("页码标签节点 深度 0 #60 键 1 个 Kids 原始 2 条");
    expect(out).toContain(
      "页码标签节点 深度 1 #61 键 3 个 Limits [0 1] Nums 原始 2 条 区间索引 0");
    expect(out).toContain("未识别键（只列名）：/VendorKey");
    expect(out).toContain("页码标签节点 深度 1 #99 未读");
  });
});
