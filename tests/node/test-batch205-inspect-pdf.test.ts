// 第 205 批守卫：inspect pdf 只读接线（假 PDF，本地构造）。
// 覆盖：摘要+文本、--max-chars 展示截断明示、非法值拒绝、
// 无文本层 needsOcr 明示、加密/非 PDF 明示抛错、写旗标拒绝、
// 能力清单扩至 15、原文件字节不变。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSPECT_CAPABILITIES, handleInspect, inspectPdf } from "../../src/inspectCli.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-inspect-pdf-"));

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

function textPdf(d: string, text = "hello pdf world"): string {
  const pdf = Buffer.from(
    "%PDF-1.7\n"
    + streamObj(4, `BT (${text}) Tj ET`)
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
    + "5 0 obj<</Title (Demo Doc)/Author (Tester)>>endobj\n"
    + "trailer<</Info 5 0 R>>\n%%EOF\n",
    "latin1",
  );
  const p = join(d, "demo.pdf");
  writeFileSync(p, pdf);
  return p;
}

describe("batch205 inspect pdf", () => {
  test("capabilities include pdf read-only, write and unknown flags rejected", async () => {
    expect(INSPECT_CAPABILITIES).toHaveLength(15);
    expect(INSPECT_CAPABILITIES.map((c) => c.name)).toContain("pdf");
    expect(INSPECT_CAPABILITIES.every((c) => c.readOnly)).toBe(true);
    expect(await handleInspect(["pdf", "x.pdf", "--write"])).toBe(2);
    expect(await handleInspect(["pdf", "x.pdf", "--bogus"])).toBe(2);
    expect(await handleInspect(["pdf", "x.pdf", "--max-chars"])).toBe(1);
  });

  test("summary and text shown, file bytes unchanged", async () => {
    const p = textPdf(dir());
    const before = readFileSync(p);
    const out = await inspectPdf(p);
    expect(out).toContain("PDF 文本层（只读）");
    expect(out).toContain("页数：1");
    expect(out).toContain("文本层：有");
    expect(out).toContain("按页树顺序 1");
    expect(out).toContain("hello pdf world");
    expect(readFileSync(p).equals(before)).toBe(true);
  });

  test("max-chars truncates display explicitly, invalid values rejected", async () => {
    const p = textPdf(dir(), "abcdefghijklmnopqrstuvwxyz");
    const out = await inspectPdf(p, { maxChars: "5" });
    expect(out).toContain("abcde");
    expect(out).not.toContain("fghijklmnopqrstuvwxyz");
    expect(out).toContain("展示截断");
    await expect(inspectPdf(p, { maxChars: "0" })).rejects.toThrow("--max-chars");
    await expect(inspectPdf(p, { maxChars: "abc" })).rejects.toThrow("--max-chars");
    await expect(inspectPdf(p, { maxChars: "1000001" })).rejects.toThrow("--max-chars");
  });

  test("no text layer states needsOcr, does not fake OCR", async () => {
    const d = dir();
    const p = join(d, "scan.pdf");
    writeFileSync(p, Buffer.from(
      "%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n%%EOF\n",
      "latin1",
    ));
    const out = await inspectPdf(p);
    expect(out).toContain("文本层：无");
    expect(out).toContain("needsOcr");
    expect(out).toContain("OCR 未接");
  });

  test("encrypted and non-pdf inputs throw explicitly", async () => {
    const d = dir();
    const enc = join(d, "enc.pdf");
    writeFileSync(enc, Buffer.from(
      "%PDF-1.7\n" + streamObj(4, "BT (x) Tj ET") + "trailer<</Encrypt 6 0 R>>\n%%EOF\n",
      "latin1",
    ));
    await expect(inspectPdf(enc)).rejects.toThrow("已加密");
    const notPdf = join(d, "not.pdf");
    writeFileSync(notPdf, "not a pdf");
    await expect(inspectPdf(notPdf)).rejects.toThrow("不是 PDF");
  });

  test("handleInspect pdf dispatches and returns 0", async () => {
    const p = textPdf(dir());
    expect(await handleInspect(["pdf", p, "--max-chars", "100"])).toBe(0);
    expect(await handleInspect(["pdf"])).toBe(2);
  });
});
