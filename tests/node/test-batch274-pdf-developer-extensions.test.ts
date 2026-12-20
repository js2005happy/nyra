// 第 274 批守卫：PDF Catalog /Extensions 开发者扩展
// （假 PDF，只列不应用、/URL 不打开）。前缀/基础版本/
// 扩展级别/修订/URL 都列，未识别键只列名不列值；
// 形状不合明示警告不猜。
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

describe("batch274 pdf developer extensions", () => {
  test("full extension entry listed, unknown key names only", () => {
    const r = extractPdfText(makePdf(
      "/Extensions<</ADBE<</Type/DeveloperExtensions"
      + "/BaseVersion/1.7/ExtensionLevel 3"
      + "/ExtensionRevision(2024.1)"
      + "/URL(https://example.invalid/ext)"
      + "/VendorKey(secret-value)>>>>"));
    expect(r.developerExtensions).toEqual([{
      prefix: "ADBE", inline: true, type: "DeveloperExtensions",
      baseVersion: "1.7", extensionLevel: 3,
      extensionRevision: "2024.1",
      url: "https://example.invalid/ext",
      customKeys: ["VendorKey"],
    }]);
    expect(JSON.stringify(r.developerExtensions))
      .not.toContain("secret-value");
  });

  test("multiple prefixes and indirect entry with object number", () => {
    const r = extractPdfText(makePdf(
      "/Extensions<</ADBE<</BaseVersion/1.7/ExtensionLevel 5>>"
      + "/ZZZZ 60 0 R>>",
      "60 0 obj<</BaseVersion/2.0/ExtensionLevel 1"
      + "/ExtensionRevision/RevA>>endobj\n"));
    expect(r.developerExtensions).toEqual([
      { prefix: "ADBE", inline: true, baseVersion: "1.7", extensionLevel: 5 },
      {
        prefix: "ZZZZ", objectNum: 60, baseVersion: "2.0",
        extensionLevel: 1, extensionRevision: "RevA",
      },
    ]);
  });

  test("unknown type and base version kept with warnings", () => {
    const r = extractPdfText(makePdf(
      "/Extensions<</ADBE<</Type/SomethingElse"
      + "/BaseVersion/9.9/ExtensionLevel 2>>>>"));
    expect(r.developerExtensions?.[0]).toMatchObject({
      type: "SomethingElse", baseVersion: "9.9", extensionLevel: 2,
    });
    expect(r.warnings.some((w) => w.includes("不是 DeveloperExtensions")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("不是已知 PDF 版本")))
      .toBe(true);
  });

  test("bad field shapes warned and omitted, not guessed", () => {
    const r = extractPdfText(makePdf(
      "/Extensions<</ADBE<</Type(DeveloperExtensions)"
      + "/BaseVersion(1.7)/ExtensionLevel -1"
      + "/ExtensionRevision 42/URL/NotAString>>>>"));
    expect(r.developerExtensions).toEqual([{ prefix: "ADBE", inline: true }]);
    for (const key of ["Type", "BaseVersion", "ExtensionLevel",
      "ExtensionRevision", "URL"]) {
      expect(r.warnings.some((w) => w.includes(`/${key}`))).toBe(true);
    }
  });

  test("non-dict entry and missing object kept explicit", () => {
    const r = extractPdfText(makePdf(
      "/Extensions<</ADBE/JustAName/ZZZZ 99 0 R>>"));
    expect(r.developerExtensions?.[0]?.prefix).toBe("ADBE");
    expect(r.developerExtensions?.[0]?.valueKind).toBeDefined();
    expect(r.developerExtensions?.[1]).toEqual({
      prefix: "ZZZZ", objectNum: 99,
    });
    expect(r.warnings.some((w) => w.includes("不是扩展字典"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在"))).toBe(true);
  });

  test("extensions not a dict warned, field absent", () => {
    const r = extractPdfText(makePdf("/Extensions/NotADict"));
    expect(r.developerExtensions).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Extensions 形状不合")))
      .toBe(true);
  });

  test("no extensions defaults absent, empty dict empty list", () => {
    expect(extractPdfText(makePdf("")).developerExtensions)
      .toBeUndefined();
    expect(extractPdfText(makePdf("/Extensions<<>>"))
      .developerExtensions).toEqual([]);
  });

  test("inspect pdf shows developer extensions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch274-"));
    const path = join(dir, "ext.pdf");
    writeFileSync(path, makePdf(
      "/Extensions<</ADBE<</Type/DeveloperExtensions"
      + "/BaseVersion/1.7/ExtensionLevel 3"
      + "/URL(https://example.invalid/ext)>>>>"));
    const out = await inspectPdf(path);
    expect(out).toContain("开发者扩展 1 个");
    expect(out).toContain("开发者扩展 ADBE");
    expect(out).toContain("基础版本 1.7");
    expect(out).toContain("扩展级别 3");
    expect(out).toContain("只列不打开");
  });
});
