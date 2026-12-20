// 第 278 批守卫：Catalog 未识别键（假 PDF）。厂商自加键
// 只列键名/值形态/对象号/计数，值绝不导出，上限 100
// 截断明示，inspect 展示。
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
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch278 pdf catalog custom keys", () => {
  test("custom keys listed with kinds, values not exported", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/VendorData(secret-value)/VendorCount 42"
        + "/VendorFlag true",
    }));
    expect(r.catalogCustomKeys).toEqual([
      { key: "VendorData", valueKind: "string" },
      { key: "VendorCount", valueKind: "number" },
      { key: "VendorFlag", valueKind: "word" },
    ]);
    expect(JSON.stringify(r.catalogCustomKeys))
      .not.toContain("secret-value");
  });

  test("dict and array counts listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/VendorDict<</A 1/B 2>>/VendorList[1 2 3]",
    }));
    expect(r.catalogCustomKeys).toEqual([
      { key: "VendorDict", valueKind: "dict", count: 2 },
      { key: "VendorList", valueKind: "array", count: 3 },
    ]);
  });

  test("ref custom key lists object number", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/VendorRef 20 0 R",
      extraObjects: "20 0 obj<</Secret(secret-value)>>endobj\n",
    }));
    expect(r.catalogCustomKeys).toEqual([
      { key: "VendorRef", valueKind: "ref", objectNum: 20 },
    ]);
    expect(JSON.stringify(r.catalogCustomKeys))
      .not.toContain("secret-value");
  });

  test("missing ref object warned, key still listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/VendorGone 98 0 R",
    }));
    expect(r.catalogCustomKeys).toEqual([
      { key: "VendorGone", valueKind: "ref", objectNum: 98 },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("Catalog 未识别键 /VendorGone 对象 98 不存在")))
      .toBe(true);
  });

  test("known catalog keys not custom", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Lang(zh-CN)/PageMode/UseNone"
        + "/ViewerPreferences<</HideToolbar true>>"
        + "/Metadata 20 0 R/AcroForm<</Fields[]>>",
      extraObjects: "20 0 obj<</Type/Metadata/Subtype/XML"
        + "/Length 4>>stream\n<x/>\nendstream endobj\n",
    }));
    expect(r.catalogCustomKeys).toBeUndefined();
  });

  test("bare catalog defaults undefined", () => {
    const r = extractPdfText(makePdf());
    expect(r.catalogCustomKeys).toBeUndefined();
  });

  test("over 100 custom keys truncated with warning", () => {
    let extra = "";
    for (let i = 0; i < 105; i++) extra += `/Vendor${i} ${i}`;
    const r = extractPdfText(makePdf({ catalogExtra: extra }));
    expect(r.catalogCustomKeys?.length).toBe(100);
    expect(r.catalogCustomKeys?.[0])
      .toEqual({ key: "Vendor0", valueKind: "number" });
    expect(r.warnings.some((w) =>
      w.includes("Catalog 未识别键超过 100 个，只列前 100 个（共 105 个）")))
      .toBe(true);
  });

  test("inspect shows catalog custom keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch278-"));
    const file = join(dir, "catalog-custom.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/VendorData(secret-value)/VendorRef 20 0 R",
      extraObjects: "20 0 obj<</A 1>>endobj\n",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("Catalog 未识别键 2 个（只列名）");
    expect(out).toContain(
      "- Catalog 未识别键 /VendorData 值形态 string（只列名不列值）");
    expect(out).toContain(
      "- Catalog 未识别键 /VendorRef 值形态 ref #20（只列名不列值）");
    expect(out).not.toContain("secret-value");
  });
});
