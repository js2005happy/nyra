// 第 313 批守卫：Catalog /Extensions 根与 /URI 根细节
// （假 PDF）。根对象号/内嵌、原始前缀数与实际列出对照、
// 条目内嵌标记、未识别键只列名不列值（嵌套流排除
// 正文），引用缺失与形状不合分别明示，inspect 展示。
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

describe("batch313 pdf extensions uri detail", () => {
  test("referenced roots listed with raw prefix count", () => {
    const r = extractPdfText(makePdf(
      "/URI 60 0 R/Extensions 61 0 R",
      "60 0 obj<</Base(https://example.invalid/)/VendorKey(x)>>endobj\n"
      + "61 0 obj<</ADBE<</BaseVersion/1.7/ExtensionLevel 3>>"
      + "/ZZZZ 62 0 R>>endobj\n"
      + "62 0 obj<</BaseVersion/2.0/ExtensionLevel 1>>endobj\n"));
    expect(r.uriBase).toBe("https://example.invalid/");
    expect(r.uriRoot).toEqual({ objectNum: 60, customKeys: ["VendorKey"] });
    expect(r.extensionsRoot).toEqual({ objectNum: 61, prefixCount: 2 });
    expect(r.developerExtensions).toEqual([
      { prefix: "ADBE", inline: true, baseVersion: "1.7", extensionLevel: 3 },
      { prefix: "ZZZZ", objectNum: 62, baseVersion: "2.0", extensionLevel: 1 },
    ]);
  });

  test("inline empty roots listed, absent roots default", () => {
    const r = extractPdfText(makePdf("/URI<<>>/Extensions<<>>"));
    expect(r.uriRoot).toEqual({ inline: true });
    expect(r.extensionsRoot).toEqual({ inline: true, prefixCount: 0 });
    expect(r.developerExtensions).toEqual([]);
    const bare = extractPdfText(makePdf(""));
    expect(bare.uriRoot).toBeUndefined();
    expect(bare.extensionsRoot).toBeUndefined();
  });

  test("custom keys names only, nested streams excluded from text", () => {
    const r = extractPdfText(makePdf(
      "/URI<</Base(https://example.invalid/)/Blob 70 0 R>>"
      + "/Extensions<</ADBE<</BaseVersion/1.7/Blob 71 0 R>>>>",
      streamObj(70, "BT (uri secret) Tj ET")
      + streamObj(71, "BT (ext secret) Tj ET")));
    expect(r.uriRoot?.customKeys).toEqual(["Blob"]);
    expect(r.developerExtensions?.[0]?.customKeys).toEqual(["Blob"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("uri secret");
    expect(r.text).not.toContain("ext secret");
  });

  test("missing root objects distinguished from bad shapes", () => {
    const r = extractPdfText(makePdf("/URI 99 0 R/Extensions 98 0 R"));
    expect(r.uriRoot).toBeUndefined();
    expect(r.extensionsRoot).toBeUndefined();
    expect(r.developerExtensions).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/URI 对象 99 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Extensions 对象 98 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("形状不合"))).toBe(false);
  });

  test("bad root shapes warned, roots absent", () => {
    const r = extractPdfText(makePdf("/URI/NotADict/Extensions 42"));
    expect(r.uriRoot).toBeUndefined();
    expect(r.extensionsRoot).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/URI 形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Extensions 形状不合")))
      .toBe(true);
  });

  test("prefix count exposes truncation beyond 100", () => {
    const prefixes = Array.from({ length: 101 },
      (_, i) => `/P${i}<</ExtensionLevel 1>>`).join("");
    const r = extractPdfText(makePdf(`/Extensions<<${prefixes}>>`));
    expect(r.extensionsRoot).toEqual({ inline: true, prefixCount: 101 });
    expect(r.developerExtensions).toHaveLength(100);
    expect(r.warnings.some((w) => w.includes("超过 100 个"))).toBe(true);
  });

  test("uri custom keys capped at 100", () => {
    const keys = Array.from({ length: 101 },
      (_, i) => `/K${i} ${i}`).join("");
    const r = extractPdfText(makePdf(`/URI<<${keys}>>`));
    expect(r.uriRoot?.customKeys).toHaveLength(100);
    expect(r.warnings.some((w) => w.includes("/URI 未识别键超过 100 个")))
      .toBe(true);
  });

  test("inspect pdf shows roots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch313-"));
    const path = join(dir, "roots.pdf");
    writeFileSync(path, makePdf(
      "/URI 60 0 R/Extensions<</ADBE<</BaseVersion/1.7"
      + "/ExtensionLevel 3>>>>",
      "60 0 obj<</Base(https://example.invalid/)>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("URI 根 #60");
    expect(out).toContain("扩展根（内嵌）前缀 1 个");
    expect(out).toContain("开发者扩展根（内嵌） 原始前缀 1 个");
    expect(out).toContain("开发者扩展 ADBE（内嵌）");
  });
});
