// 第 280 批守卫：页级未识别键与 /StructParents（假 PDF）。
// 厂商自加页键只列键名/值形态/对象号/字典·数组计数，
// 值绝不导出、嵌套流不冒充正文；已知标准页键不列。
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

function makePdf(opts: {
  pageExtra?: string;
  page2Extra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const twoPages = opts.page2Extra !== undefined;
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + `2 0 obj<</Type/Pages/Kids[3 0 R${twoPages ? " 4 0 R" : ""}]`
    + `/Count ${twoPages ? 2 : 1}>>endobj\n`
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `${opts.pageExtra ?? ""}>>endobj\n`;
  if (twoPages) {
    body += `4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.page2Extra}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch280 pdf page custom keys", () => {
  test("custom keys listed by kind, values never exported", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/VendorNote(secret-value)/VendorCount 7"
        + "/VendorFlag true",
    }));
    expect(r.pageExtras).toEqual([{
      page: 1,
      customKeys: [
        { key: "VendorNote", valueKind: "string" },
        { key: "VendorCount", valueKind: "number" },
        { key: "VendorFlag", valueKind: "word" },
      ],
    }]);
    expect(JSON.stringify(r.pageExtras)).not.toContain("secret-value");
  });

  test("dict and array custom values counted, not expanded", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/VendorDict<</A 1/B(secret)>>/VendorList[1 2 3]",
    }));
    expect(r.pageExtras[0]?.customKeys).toEqual([
      { key: "VendorDict", valueKind: "dict", count: 2 },
      { key: "VendorList", valueKind: "array", count: 3 },
    ]);
    expect(JSON.stringify(r.pageExtras)).not.toContain("secret");
  });

  test("ref custom value lists object num, stream excluded", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/VendorData 20 0 R",
      extraObjects: streamObj(20, "BT (vendor stream) Tj ET"),
    }));
    expect(r.pageExtras[0]?.customKeys).toEqual([
      { key: "VendorData", valueKind: "ref", objectNum: 20 },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor stream");
  });

  test("missing ref custom value warned, key still listed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/VendorGone 98 0 R",
    }));
    expect(r.pageExtras[0]?.customKeys).toEqual([
      { key: "VendorGone", valueKind: "ref", objectNum: 98 },
    ]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页未识别键 /VendorGone 对象 98 不存在"))).toBe(true);
  });

  test("known standard page keys not listed as custom", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/MediaBox[0 0 612 792]/Rotate 90"
        + "/Tabs/R/Dur 5/UserUnit 2",
    }));
    expect(r.pageExtras).toEqual([]);
  });

  test("struct parents listed, bad value warned and omitted", () => {
    const ok = extractPdfText(makePdf({
      pageExtra: "/StructParents 3",
    }));
    expect(ok.pageExtras).toEqual([{ page: 1, structParents: 3 }]);
    const bad = extractPdfText(makePdf({
      pageExtra: "/StructParents -1",
    }));
    expect(bad.pageExtras).toEqual([{ page: 1 }]);
    expect(bad.warnings.some((w) => w.includes(
      "第 1 页 /StructParents 不是非负整数"))).toBe(true);
    const frac = extractPdfText(makePdf({
      pageExtra: "/StructParents 1.5",
    }));
    expect(frac.pageExtras).toEqual([{ page: 1 }]);
  });

  test("custom keys capped at 100 with warning, page 2 only", () => {
    const many = Array.from({ length: 105 },
      (_, i) => `/Vendor${i} ${i}`).join("");
    const r = extractPdfText(makePdf({ page2Extra: many }));
    expect(r.pageExtras.length).toBe(1);
    expect(r.pageExtras[0]?.page).toBe(2);
    expect(r.pageExtras[0]?.customKeys?.length).toBe(100);
    expect(r.warnings.some((w) => w.includes(
      "第 2 页未识别键超过 100 个，只列前 100 个（共 105 个）")))
      .toBe(true);
  });

  test("inspect shows struct parents and custom keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch280-"));
    const file = join(dir, "page-custom.pdf");
    writeFileSync(file, makePdf({
      pageExtra: "/StructParents 3/VendorNote(secret)"
        + "/VendorDict<</A 1>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain(
      "- 第 1 页其余页键 结构父键 3 未识别键（只列名不列值）："
      + "/VendorNote string、/VendorDict dict 1 项（只列不应用）");
    expect(out).not.toContain("secret");
  });
});
