// 第 304 批守卫：PDF 页码标签区间清单（假 PDF，只列不应用）。
// 区间起始/覆盖/样式/前缀/起始值/首末标签、数字树节点
// Limits 与 Kids、重复/超出页数、坏形状明示、未识别键
// 只列名且嵌套流不冒充正文。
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

/** pageCount 页（对象 10..），catalogExtra 挂 /PageLabels 等。 */
function docPdf(
  pageCount: number, catalogExtra: string, extra = "",
): Buffer {
  const kids = Array.from(
    { length: pageCount }, (_, i) => `${10 + i} 0 R`).join(" ");
  let pages = "";
  for (let i = 0; i < pageCount; i++) {
    pages += `${10 + i} 0 obj<</Type/Page/Parent 2 0 R`
      + `/Contents 5 0 R>>endobj\n`;
  }
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pageCount}>>endobj\n`
    + pages + extra + "%%EOF\n",
    "latin1",
  );
}

describe("batch304 pdf page label ranges", () => {
  test("ranges listed with coverage and first/last labels", () => {
    const r = extractPdfText(docPdf(5,
      "/PageLabels<</Nums[0<</S/r/P(Front-)/St 3>>"
      + " 2<</S/D/P(A-)>>]>>"));
    expect(r.pageLabelRanges).toEqual([
      {
        startIndex: 0, startPage: 1, endPage: 2, coveredPages: 2,
        style: "r", prefix: "Front-", startAt: 3,
        inline: true, nodeInline: true,
        firstLabel: "Front-iii", lastLabel: "Front-iv",
      },
      {
        startIndex: 2, startPage: 3, endPage: 5, coveredPages: 3,
        style: "D", prefix: "A-", startAt: 1,
        inline: true, nodeInline: true,
        firstLabel: "A-1", lastLabel: "A-3",
      },
    ]);
    expect(r.pages.map((pg) => pg.label)).toEqual(
      ["Front-iii", "Front-iv", "A-1", "A-2", "A-3"]);
  });

  test("kids node with limits and indirect spec object", () => {
    const r = extractPdfText(docPdf(3,
      "/PageLabels<</Kids[7 0 R]>>",
      "7 0 obj<</Limits[0 2]/Nums[0 8 0 R]>>endobj\n"
      + "8 0 obj<</S/A/St 2>>endobj\n"));
    expect(r.pageLabelRanges).toEqual([{
      startIndex: 0, startPage: 1, endPage: 3, coveredPages: 3,
      style: "A", startAt: 2, objectNum: 8, nodeObjectNum: 7,
      nodeLimits: [0, 2], firstLabel: "B", lastLabel: "D",
    }]);
  });

  test("prefix-only range and duplicate index first wins", () => {
    const r = extractPdfText(docPdf(2,
      "/PageLabels<</Nums[0<</P(Cover)>>0<</S/D>>]>>"));
    expect(r.pageLabelRanges).toEqual([{
      startIndex: 0, startPage: 1, endPage: 2, coveredPages: 2,
      prefix: "Cover", startAt: 1, inline: true, nodeInline: true,
      firstLabel: "Cover", lastLabel: "Cover",
    }]);
    expect(r.warnings.some((w) =>
      w.includes("页码标签区间索引 0 重复"))).toBe(true);
  });

  test("range beyond page count listed, covers nothing", () => {
    const r = extractPdfText(docPdf(2,
      "/PageLabels<</Nums[0<</S/D>>5<</S/D/P(X-)>>]>>"));
    expect(r.pageLabelRanges[1]).toEqual({
      startIndex: 5, startPage: 6, beyondPageCount: true,
      style: "D", prefix: "X-", startAt: 1,
      inline: true, nodeInline: true,
    });
    expect(r.pageLabelRanges[0]?.endPage).toBe(2);
    expect(r.warnings.some((w) =>
      w.includes("起始索引 5 超出页数 2"))).toBe(true);
  });

  test("custom keys only named, nested stream not page text", () => {
    const r = extractPdfText(docPdf(1,
      "/PageLabels<</Nums[0<</S/D/VendorNote(secret)"
      + "/Blob 11 0 R>>]>>",
      streamObj(11, "BT (label blob) Tj ET")));
    expect(r.pageLabelRanges[0]?.customKeys)
      .toEqual(["VendorNote", "Blob"]);
    expect(JSON.stringify(r.pageLabelRanges)).not.toContain("secret");
    expect(r.text).toBe("page text");
  });

  test("bad shapes explicit: odd nums, bad prefix, bad limits", () => {
    const r = extractPdfText(docPdf(2,
      "/PageLabels<</Limits[3 1]/Nums[0<</S/D/P 7>>9]>>"));
    expect(r.pageLabelRanges).toEqual([{
      startIndex: 0, startPage: 1, endPage: 2, coveredPages: 2,
      style: "D", startAt: 1, inline: true, nodeInline: true,
      firstLabel: "1", lastLabel: "2",
    }]);
    for (const frag of ["/Limits 形状不合", "/Nums 条目数为奇数",
      "页码标签前缀不是字符串"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("bad nums/kids shapes and no labels is empty", () => {
    const bad = extractPdfText(docPdf(1,
      "/PageLabels<</Nums 7/Kids 8>>"));
    expect(bad.pageLabelRanges).toEqual([]);
    expect(bad.warnings.some((w) =>
      w.includes("/Nums 不是数组"))).toBe(true);
    expect(bad.warnings.some((w) =>
      w.includes("/Kids 不是数组"))).toBe(true);
    const none = extractPdfText(docPdf(1, ""));
    expect(none.pageLabelRanges).toEqual([]);
    expect(none.pages[0]?.label).toBeUndefined();
  });

  test("inspect pdf shows label ranges", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch304-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, docPdf(3,
      "/PageLabels<</Nums[0<</S/r>>2<</S/D/P(A-)>>]>>"));
    const out = await inspectPdf(path);
    expect(out).toContain("页码标签区间 2 个（只列不应用）");
    expect(out).toContain("页码标签区间 第 1 页起至第 2 页"
      + "（覆盖 2 页） 样式 /r 起始值 1 首标签 i 末标签 ii");
    expect(out).toContain("页码标签区间 第 3 页起至第 3 页"
      + "（覆盖 1 页） 样式 /D 前缀 A- 起始值 1 首标签 A-1");
  });
});
