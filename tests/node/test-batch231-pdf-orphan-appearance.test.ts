// 第 231 批守卫：PDF 无页树/未挂页批注外观流排除（假 PDF）。
// 无页树时批注页属不明仍不列，但 /AP 外观文字不再混入
// 回退文本；有页树时孤儿批注、只在 AcroForm /Fields 里
// 的 Widget 外观同样排除并明示。未知键不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dictExtra: string, content: string): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

const BODY = streamObj(50, "", "BT (page body) Tj ET");
const AP = (num: number, word: string): string => streamObj(
  num, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]",
  `BT (${word}) Tj ET`);

/** 无页树：只有内容流与批注/外观对象。 */
function noTreePdf(extraObjects: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n" + BODY + extraObjects + "%%EOF\n", "latin1");
}

/** 有页树一页，正文流 50。 */
function treePdf(pageExtra: string, extraObjects: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n" + BODY
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${pageExtra}>>endobj\n`
    + extraObjects + "%%EOF\n",
    "latin1",
  );
}

describe("batch231 pdf orphan annotation appearance exclusion", () => {
  test("no page tree: appearance text stays out of fallback text", () => {
    const r = extractPdfText(noTreePdf(
      "11 0 obj<</Type/Annot/Subtype/Stamp/Contents(approved)"
      + "/AP<</N 70 0 R>>>>endobj\n" + AP(70, "appearance words")));
    expect(r.annotations).toEqual([]);
    expect(r.text).toBe("page body");
    expect(r.warnings.some((w) =>
      w.includes("无页树批注外观流 1 处已从回退文本排除"))).toBe(true);
  });

  test("no page tree: state subdictionary and rollover/down all excluded", () => {
    const r = extractPdfText(noTreePdf(
      "11 0 obj<</Subtype/Widget/AS/On"
      + "/AP<</N<</On 70 0 R/Off 71 0 R>>/R 72 0 R/D 73 0 R>>>>endobj\n"
      + AP(70, "on words") + AP(71, "off words")
      + AP(72, "roll words") + AP(73, "down words")));
    expect(r.text).toBe("page body");
    expect(r.warnings.some((w) =>
      w.includes("无页树批注外观流 4 处已从回退文本排除"))).toBe(true);
  });

  test("page tree: orphan annotation appearance excluded, not listed", () => {
    const r = extractPdfText(treePdf("",
      "11 0 obj<</Subtype/Stamp/AP<</N 70 0 R>>>>endobj\n"
      + AP(70, "orphan words")));
    expect(r.annotations).toEqual([]);
    expect(r.text).toBe("page body");
    expect(r.warnings.some((w) =>
      w.includes("1 处未挂页批注外观流已从正文排除"))).toBe(true);
  });

  test("inline widget in AcroForm fields appearance excluded", () => {
    const r = extractPdfText(treePdf("",
      "20 0 obj<</Fields[<</T(name)/FT/Tx/Subtype/Widget"
      + "/AP<</N 70 0 R>>>>]>>endobj\n"
      + AP(70, "field words")));
    expect(r.text).toBe("page body");
    expect(r.warnings.some((w) =>
      w.includes("1 处未挂页批注外观流已从正文排除"))).toBe(true);
  });

  test("appearance state subdictionary as indirect object excluded", () => {
    const r = extractPdfText(noTreePdf(
      "11 0 obj<</Subtype/Widget/AP<</N 60 0 R>>>>endobj\n"
      + "60 0 obj<</On 70 0 R/Off 71 0 R>>endobj\n"
      + AP(70, "on words") + AP(71, "off words")));
    expect(r.text).toBe("page body");
    expect(r.warnings.some((w) =>
      w.includes("无页树批注外观流 2 处已从回退文本排除"))).toBe(true);
  });

  test("unknown AP key is not guessed, stream stays in fallback text", () => {
    const r = extractPdfText(noTreePdf(
      "11 0 obj<</Subtype/Stamp/AP<</X 70 0 R>>>>endobj\n"
      + AP(70, "mystery words")));
    expect(r.text).toContain("mystery words");
    expect(r.warnings.some((w) => w.includes("外观流"))).toBe(false);
  });

  test("listed annotation appearance is not double counted as orphan", () => {
    const r = extractPdfText(treePdf("/Annots[11 0 R]",
      "11 0 obj<</Subtype/Stamp/AP<</N 70 0 R>>>>endobj\n"
      + AP(70, "stamp words")));
    expect(r.annotations).toHaveLength(1);
    expect(r.text).toBe("page body");
    expect(r.warnings.some((w) => w.includes("未挂页"))).toBe(false);
  });

  test("inspect pdf shows orphan appearance exclusion warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch231-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, noTreePdf(
      "11 0 obj<</Subtype/Stamp/AP<</N 70 0 R>>>>endobj\n"
      + AP(70, "appearance words")));
    const out = await inspectPdf(path);
    expect(out).toContain("无页树批注外观流 1 处已从回退文本排除");
    expect(out).not.toContain("appearance words");
  });
});
