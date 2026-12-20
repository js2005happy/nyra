// 第 232 批守卫：PDF 内嵌图数据精确界定（假 PDF）。
// 声明长度 /L 与无过滤原始尺寸精确截取，数据内含
// 空白+EI 不提前结束；声明不合明示并回退扫描。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function makePdf(content: string): Buffer {
  const stream = `50 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
  return Buffer.from(
    "%PDF-1.7\n"
    + stream
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch232 pdf inline image exact length", () => {
  test("declared /L keeps embedded whitespace EI inside data", () => {
    const data = "ab EI cd (fake) Tj";
    const r = extractPdfText(makePdf(
      `BI /W 2 /H 2 /CS /RGB /F /Fl /L ${data.length} ID ${data} EI `
      + "BT (real) Tj ET"));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.encodedBytes).toBe(data.length);
    expect(r.images[0]?.filters).toEqual(["FlateDecode"]);
    expect(r.text).toBe("real");
    expect(r.warnings.some((w) => w.includes("声明长度"))).toBe(false);
  });

  test("declared /Length with EI directly after data", () => {
    const data = "xy EIzz";
    const r = extractPdfText(makePdf(
      `BI /W 1 /H 1 /Length ${data.length} ID ${data}EI BT (real) Tj ET`));
    expect(r.images[0]?.encodedBytes).toBe(data.length);
    expect(r.text).toBe("real");
  });

  test("unfiltered raw size from dimensions bounds data", () => {
    // W2 H1 RGB BPC8 原始 6 字节，数据内含空白+EI。
    const r = extractPdfText(makePdf(
      "BI /W 2 /H 1 /BPC 8 /CS /RGB ID a EI b EI BT (real) Tj ET"));
    expect(r.images[0]?.encodedBytes).toBe(6);
    expect(r.text).toBe("real");
    expect(r.warnings.some((w) => w.includes("声明长度"))).toBe(false);
  });

  test("image mask row byte alignment bounds data", () => {
    // W9 H2 掩膜每行 2 字节、共 4 字节，数据以空白开头。
    const r = extractPdfText(makePdf(
      "BI /W 9 /H 2 /IM true ID  EIx EI BT (real) Tj ET"));
    expect(r.images[0]?.imageMask).toBe(true);
    expect(r.images[0]?.encodedBytes).toBe(4);
    expect(r.text).toBe("real");
  });

  test("declared length not at EI warns and falls back to scan", () => {
    const r = extractPdfText(makePdf(
      "BI /W 1 /H 1 /L 99 ID abc EI BT (real) Tj ET"));
    expect(r.images[0]?.encodedBytes).toBe(3);
    expect(r.text).toBe("real");
    expect(r.warnings.some((w) =>
      w.includes("声明长度 /L=99 处不是 EI"))).toBe(true);
  });

  test("invalid declared length warns and falls back to scan", () => {
    const r = extractPdfText(makePdf(
      "BI /W 1 /H 1 /L -3 ID abc EI BT (real) Tj ET"));
    expect(r.images[0]?.encodedBytes).toBe(3);
    expect(r.text).toBe("real");
    expect(r.warnings.some((w) =>
      w.includes("声明长度 /L 不是非负整数"))).toBe(true);
  });

  test("raw size mismatch falls back to scan without length warning", () => {
    // 原始尺寸应为 12 字节，实际数据 3 字节后即 EI。
    const r = extractPdfText(makePdf(
      "BI /W 2 /H 2 /BPC 8 /CS /RGB ID abc EI BT (real) Tj ET"));
    expect(r.images[0]?.encodedBytes).toBe(3);
    expect(r.text).toBe("real");
    expect(r.warnings.some((w) => w.includes("声明长度"))).toBe(false);
  });

  test("inspect pdf surfaces declared length mismatch warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch232-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, makePdf(
      "BI /W 1 /H 1 /L 99 ID abc EI BT (real) Tj ET"));
    const out = await inspectPdf(path);
    expect(out).toContain("声明长度 /L=99 处不是 EI");
  });
});
