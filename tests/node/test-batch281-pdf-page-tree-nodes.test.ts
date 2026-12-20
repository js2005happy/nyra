// 第 281 批守卫：页树中间节点清单与 /Count 核对（假 PDF）。
// 节点先序逐条列深度/声明页数/子项数/实际叶子页数/
// 首末页序/可继承键/未识别键（只列名不列值、嵌套流
// 不冒充正文）；声明与实际不一致明示不改写。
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

function pageObj(num: number, parent: number): string {
  return `${num} 0 obj<</Type/Page/Parent ${parent} 0 R`
    + `/Contents 50 0 R>>endobj\n`;
}

function makePdf(objects: string): Buffer {
  return Buffer.from("%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + objects + "%%EOF\n", "latin1");
}

const CATALOG = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n";

describe("batch281 pdf page tree nodes", () => {
  test("flat root node listed with declared and leaf counts", () => {
    const r = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
      + pageObj(3, 2) + pageObj(4, 2)));
    expect(r.pageTreeNodes).toEqual([{
      objectNum: 2, depth: 0, declaredCount: 2,
      kidCount: 2, leafCount: 2, firstPage: 1, lastPage: 2,
    }]);
    expect(r.warnings.some((w) => w.includes("/Count 声明"))).toBe(false);
  });

  test("nested node preorder, inherited keys, page span", () => {
    const r = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[5 0 R 6 0 R]/Count 3"
      + "/Resources<</Font<</F1 7 0 R>>>>>>endobj\n"
      + "5 0 obj<</Type/Pages/Parent 2 0 R/Kids[3 0 R 4 0 R]"
      + "/Count 2/MediaBox[0 0 612 792]/Rotate 90>>endobj\n"
      + pageObj(3, 5) + pageObj(4, 5) + pageObj(6, 2)));
    expect(r.pageTreeNodes).toEqual([
      {
        objectNum: 2, depth: 0, declaredCount: 3, kidCount: 2,
        leafCount: 3, firstPage: 1, lastPage: 3,
        inherited: ["Resources"],
      },
      {
        objectNum: 5, depth: 1, declaredCount: 2, kidCount: 2,
        leafCount: 2, firstPage: 1, lastPage: 2,
        inherited: ["MediaBox", "Rotate"],
      },
    ]);
  });

  test("count mismatch warned, bad count omitted", () => {
    const r = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 5>>endobj\n"
      + pageObj(3, 2) + pageObj(4, 2)));
    expect(r.pageTreeNodes[0]?.declaredCount).toBe(5);
    expect(r.pageTreeNodes[0]?.leafCount).toBe(2);
    expect(r.warnings.some((w) => w.includes(
      "页树节点 2 /Count 声明 5 页，实际叶子页 2 页"))).toBe(true);
    const bad = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count -1>>endobj\n"
      + pageObj(3, 2)));
    expect(bad.pageTreeNodes[0]?.declaredCount).toBeUndefined();
    expect(bad.warnings.some((w) => w.includes(
      "页树节点 2 /Count 不是非负整数"))).toBe(true);
  });

  test("custom node keys listed by kind, stream excluded", () => {
    const r = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1"
      + "/VendorNote(secret-value)/VendorData 20 0 R>>endobj\n"
      + pageObj(3, 2)
      + streamObj(20, "BT (vendor stream) Tj ET")));
    expect(r.pageTreeNodes[0]?.customKeys).toEqual([
      { key: "VendorNote", valueKind: "string" },
      { key: "VendorData", valueKind: "ref", objectNum: 20 },
    ]);
    expect(JSON.stringify(r.pageTreeNodes)).not.toContain("secret-value");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor stream");
  });

  test("missing kid warned and skipped, leaves still counted", () => {
    const r = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[3 0 R 98 0 R]/Count 1>>endobj\n"
      + pageObj(3, 2)));
    expect(r.pageTreeNodes[0]?.kidCount).toBe(2);
    expect(r.pageTreeNodes[0]?.leafCount).toBe(1);
    expect(r.warnings.some((w) => w.includes(
      "页树节点 2 的子项 98 不是字典或引用缺失"))).toBe(true);
  });

  test("shared node listed once, repeat warned", () => {
    const r = extractPdfText(makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[5 0 R 5 0 R]/Count 1>>endobj\n"
      + "5 0 obj<</Type/Pages/Parent 2 0 R/Kids[3 0 R]"
      + "/Count 1>>endobj\n"
      + pageObj(3, 5)));
    expect(r.pageTreeNodes.map((n) => n.objectNum)).toEqual([2, 5]);
    expect(r.pageTreeNodes[0]?.leafCount).toBe(1);
    expect(r.warnings.some((w) => w.includes(
      "页树节点 5 重复出现"))).toBe(true);
  });

  test("no catalog falls back to lone Pages root; no tree empty", () => {
    const r = extractPdfText(makePdf(
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + pageObj(3, 2)));
    expect(r.pageTreeNodes).toEqual([{
      objectNum: 2, depth: 0, declaredCount: 1,
      kidCount: 1, leafCount: 1, firstPage: 1, lastPage: 1,
    }]);
    const none = extractPdfText(makePdf(pageObj(3, 2)));
    expect(none.pageTreeNodes).toEqual([]);
  });

  test("inspect shows page tree nodes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch281-"));
    const file = join(dir, "page-tree.pdf");
    writeFileSync(file, makePdf(CATALOG
      + "2 0 obj<</Type/Pages/Kids[5 0 R 6 0 R]/Count 3>>endobj\n"
      + "5 0 obj<</Type/Pages/Parent 2 0 R/Kids[3 0 R 4 0 R]"
      + "/Count 2/MediaBox[0 0 612 792]>>endobj\n"
      + pageObj(3, 5) + pageObj(4, 5) + pageObj(6, 2)));
    const out = await inspectPdf(file);
    expect(out).toContain("页树节点 2 个");
    expect(out).toContain(
      "- 页树节点 #2 深度 0 子项 2 个 声明 3 页 实际叶子 3 页"
      + " 第 1–3 页（只列不应用）");
    expect(out).toContain(
      "- 页树节点 #5 深度 1 子项 2 个 声明 2 页 实际叶子 2 页"
      + " 第 1–2 页 可继承键 MediaBox（只列不应用）");
  });
});
