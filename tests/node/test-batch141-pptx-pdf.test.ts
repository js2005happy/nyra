// 第 141 批守卫：PPTX 改现有 + PDF 文本层结构（本地构造假文件）。
// 覆盖：PPTX 页序/段落读取、定点替换（全册/限页/跨 run 明示失败）、
// 另存不覆盖原件+重读复核；PDF 文本层（Flate 流 Tj/TJ/十六进制/
// 转义）、无文本层明示需 OCR、加密/非 PDF 拒绝。不假装 OCR 已通。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { buildOffice } from "../../src/office.ts";
import { editOfficeFile, editPptxBuffer, inspectOfficeBuffer, readZipEntries } from "../../src/officeEdit.ts";
import { extractPdfText } from "../../src/pdfText.ts";

function fakePptx(): Buffer {
  return buildOffice({
    format: "pptx",
    title: "季度汇报",
    blocks: [
      { kind: "heading", level: 1, text: "概览", source: "证据A" },
      { kind: "paragraph", text: "收入 100 万元，负责人张三。", source: "证据A" },
      { kind: "heading", level: 1, text: "计划", source: "证据A" },
      { kind: "paragraph", text: "张三下周汇报。", source: "证据A" },
    ],
  }).buffer;
}

function fakePdf(content: string, extra = ""): Buffer {
  const stream = deflateSync(Buffer.from(content, "latin1"));
  const head = Buffer.from(
    `%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n`
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n`
    + `4 0 obj<</Length ${stream.length}/Filter/FlateDecode>>stream\n`,
    "latin1",
  );
  const tail = Buffer.from(
    `\nendstream endobj\n5 0 obj<</Title(Quarterly Report)/Author(Zhang San)>>endobj\n${extra}%%EOF\n`,
    "latin1",
  );
  return Buffer.concat([head, stream, tail]);
}

describe("batch141 pptx/pdf", () => {
  test("pptx inspect: slides in order with paragraph text", () => {
    const view = inspectOfficeBuffer(fakePptx());
    expect(view.format).toBe("pptx");
    expect(view.slides.length).toBeGreaterThanOrEqual(2);
    expect(view.slides[0]?.index).toBe(1);
    const all = view.slides.flatMap((s) => s.paragraphs).join("\n");
    expect(all).toContain("收入 100 万元");
    expect(all).toContain("张三下周汇报");
    expect(view.paragraphs).toEqual([]);
    expect(view.sheets).toEqual([]);
  });

  test("pptx replace: whole deck and slide-limited, other parts byte-identical", () => {
    const src = fakePptx();
    const whole = editPptxBuffer(src, [{ find: "张三", replace: "李四" }]);
    expect(whole.applied[0]?.count).toBe(2);
    const after = inspectOfficeBuffer(whole.buffer);
    expect(after.slides.flatMap((s) => s.paragraphs).join("\n")).not.toContain("张三");
    const beforeParts = new Map(readZipEntries(src).map((e) => [e.name, e.data]));
    for (const e of readZipEntries(whole.buffer)) {
      if (!e.name.startsWith("ppt/slides/slide")) {
        expect(e.data.equals(beforeParts.get(e.name) as Buffer)).toBe(true);
      }
    }
    const target = after.slides.find((s) => s.paragraphs.join("\n").includes("下周汇报"));
    expect(target).toBeDefined();
    const limited = editPptxBuffer(src, [{ find: "张三", replace: "王五", slide: target?.index }]);
    expect(limited.applied[0]?.count).toBe(1);
    const limitedView = inspectOfficeBuffer(limited.buffer);
    expect(limitedView.slides.flatMap((s) => s.paragraphs).join("\n")).toContain("负责人张三");
    expect(limitedView.slides[(target?.index as number) - 1]?.paragraphs.join("\n")).toContain("王五下周汇报");
  });

  test("pptx replace: missing text and bad slide fail explicitly", () => {
    const src = fakePptx();
    expect(() => editPptxBuffer(src, [{ find: "不存在的人", replace: "x" }])).toThrow("找不到可替换文本");
    expect(() => editPptxBuffer(src, [{ find: "张三", replace: "x", slide: 99 }])).toThrow("页码不合法");
    expect(() => editPptxBuffer(src, [])).toThrow("没有要执行的替换");
  });

  test("editOfficeFile pptx: save-as verified, original untouched, no overwrite", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra141-"));
    const inPath = join(dir, "deck.pptx");
    const outPath = join(dir, "deck-v2.pptx");
    writeFileSync(inPath, fakePptx());
    const before = readFileSync(inPath);
    const result = editOfficeFile(inPath, outPath, {
      kind: "pptx-replace",
      replaces: [{ find: "100 万元", replace: "120 万元" }],
    });
    expect(result.format).toBe("pptx");
    expect(result.verified).toBe(true);
    expect(readFileSync(inPath).equals(before)).toBe(true);
    const view = inspectOfficeBuffer(readFileSync(outPath));
    expect(view.slides.flatMap((s) => s.paragraphs).join("\n")).toContain("120 万元");
    expect(() => editOfficeFile(inPath, outPath, {
      kind: "pptx-replace",
      replaces: [{ find: "120", replace: "130" }],
    })).toThrow("拒绝覆盖");
    expect(() => editOfficeFile(inPath, inPath, {
      kind: "pptx-replace",
      replaces: [{ find: "100", replace: "120" }],
    })).toThrow("不覆盖原件");
  });

  test("pdf text layer: Tj/TJ/hex/escapes, page count, metadata", () => {
    const pdf = fakePdf(
      "BT /F1 24 Tf (Revenue \\(2026\\)) Tj T* [(Zhang) -300 (San)] TJ "
      + "<FEFF00480069> Tj (line\\nbreak) Tj ET",
    );
    const r = extractPdfText(pdf);
    expect(r.version).toBe("1.7");
    expect(r.pageCount).toBe(1);
    expect(r.hasTextLayer).toBe(true);
    expect(r.needsOcr).toBe(false);
    expect(r.text).toContain("Revenue (2026)");
    expect(r.text).toContain("Zhang San");
    expect(r.text).toContain("Hi");
    expect(r.title).toBe("Quarterly Report");
    expect(r.author).toBe("Zhang San");
  });

  test("pdf without text layer: needsOcr explicit; encrypted/non-pdf rejected", () => {
    const scanned = fakePdf("q 612 0 0 792 0 0 cm /Im1 Do Q");
    const r = extractPdfText(scanned);
    expect(r.hasTextLayer).toBe(false);
    expect(r.needsOcr).toBe(true);
    expect(r.warnings.join(" ")).toContain("OCR");
    expect(() => extractPdfText(Buffer.from("not a pdf"))).toThrow("不是 PDF");
    expect(() => extractPdfText(fakePdf("(x) Tj", "trailer<</Encrypt 6 0 R>>\n"))).toThrow("已加密");
  });
});
