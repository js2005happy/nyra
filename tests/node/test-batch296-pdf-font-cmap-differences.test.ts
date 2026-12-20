// 第 296 批守卫：PDF 字体 ToUnicode CMap 细节、
// /Differences 码段与可解数、编码/字体字典未识别键
// （假 PDF，只列不导出映射与键值）。CMap 计数、
// Differences 码段、未识别键只列名+嵌套流排除、
// 坏 Differences、ToUnicode 缺失/非引用/空映射、
// 缺省、inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function pdf(
  content: string,
  objects = "",
  pageExtra = "",
): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R${pageExtra}>>endobj\n`
    + `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

function fontPdf(fontDict: string, objects = ""): Buffer {
  return pdf(
    "BT /F1 12 Tf (x) Tj ET",
    `10 0 obj<<${fontDict}>>endobj\n${objects}`,
    "/Resources<</Font<</F1 10 0 R>>>>",
  );
}

const CMAP = "/CIDInit /ProcSet findresource begin\n"
  + "12 dict begin\nbegincmap\n"
  + "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n"
  + "2 beginbfchar\n<0001> <0041>\n<0002> <0042>\nendbfchar\n"
  + "1 beginbfrange\n<0010> <0012> <0061>\nendbfrange\n"
  + "endcmap\nend\nend";

describe("batch296 pdf font cmap and differences details", () => {
  test("tounicode cmap counts and code size", () => {
    const r = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type0/BaseFont/ABCDEF+Test"
      + "/Encoding/Identity-H/ToUnicode 20 0 R",
      `20 0 obj<</Length ${CMAP.length}>>stream\n${CMAP}\nendstream endobj\n`,
    ));
    const f = r.fonts[0];
    expect(f?.toUnicode).toBe(true);
    expect(f?.toUnicodeObjectNum).toBe(20);
    expect(f?.toUnicodeBytes).toBe(CMAP.length);
    expect(f?.toUnicodeCodeSize).toBe(2);
    expect(f?.toUnicodeMappedCodes).toBe(5);
    expect(f?.toUnicodeBfChar).toBe(2);
    expect(f?.toUnicodeBfRange).toBe(1);
    expect(f?.toUnicodeCodespaces).toBe(1);
  });

  test("differences code range and resolved counts", () => {
    const r = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding"
      + "/Differences[65 /A /B /nosuchglyphname 97 /a]>>",
    ));
    const f = r.fonts[0];
    expect(f?.differences).toBe(4);
    expect(f?.differencesFirstCode).toBe(65);
    expect(f?.differencesLastCode).toBe(97);
    expect(f?.differencesResolved).toBe(3);
    expect(f?.differencesUnresolved).toBe(1);
    expect(f?.encodingCustomKeys).toBeUndefined();
  });

  test("custom keys listed by name only, nested stream excluded", () => {
    const ghost = "BT (ghost) Tj ET";
    const r = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/Encoding<</BaseEncoding/WinAnsiEncoding/VendorEnc(secret)>>"
      + "/VendorKey(secret)/VendorStream 30 0 R",
      `30 0 obj<</Length ${ghost.length}>>stream\n${ghost}\nendstream endobj\n`,
    ));
    const f = r.fonts[0];
    expect(f?.customKeys).toEqual(["VendorKey", "VendorStream"]);
    expect(f?.encodingCustomKeys).toEqual(["VendorEnc"]);
    expect(JSON.stringify(f)).not.toContain("secret");
    expect(r.text).not.toContain("ghost");
  });

  test("bad differences items skipped with warning", () => {
    const r = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/Encoding<</Differences[/A 300 /B 65 (str) /C]>>",
    ));
    const f = r.fonts[0];
    expect(f?.differences).toBe(3);
    expect(f?.differencesFirstCode).toBe(65);
    expect(f?.differencesLastCode).toBe(65);
    expect(f?.differencesResolved).toBe(1);
    expect(f?.differencesUnresolved).toBe(0);
    expect(r.warnings.join("\n")).toContain(
      "/Differences 有 4 处形状不合");
  });

  test("tounicode missing object and non-ref warn", () => {
    const missing = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/ToUnicode 99 0 R",
    ));
    expect(missing.fonts[0]?.toUnicodeObjectNum).toBe(99);
    expect(missing.fonts[0]?.toUnicodeMappedCodes).toBeUndefined();
    expect(missing.warnings.join("\n")).toContain(
      "/ToUnicode 对象 99 不存在");
    const nonRef = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/ToUnicode/Identity",
    ));
    expect(nonRef.fonts[0]?.toUnicode).toBe(true);
    expect(nonRef.fonts[0]?.toUnicodeObjectNum).toBeUndefined();
    expect(nonRef.warnings.join("\n")).toContain(
      "/ToUnicode 不是流引用");
  });

  test("empty cmap warns with zero mapped codes", () => {
    const empty = "begincmap endcmap";
    const r = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/ToUnicode 20 0 R",
      `20 0 obj<</Length ${empty.length}>>stream\n${empty}\nendstream endobj\n`,
    ));
    expect(r.fonts[0]?.toUnicodeMappedCodes).toBe(0);
    expect(r.fonts[0]?.toUnicodeBfChar).toBe(0);
    expect(r.warnings.join("\n")).toContain(
      "/ToUnicode CMap 未解析出映射");
  });

  test("plain font has no new fields", () => {
    const r = extractPdfText(fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/Encoding/WinAnsiEncoding",
    ));
    const f = r.fonts[0];
    expect(f?.toUnicode).toBeUndefined();
    expect(f?.differences).toBeUndefined();
    expect(f?.customKeys).toBeUndefined();
    expect(f?.encodingCustomKeys).toBeUndefined();
  });

  test("inspect pdf shows cmap and differences details", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch296-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, fontPdf(
      "/Type/Font/Subtype/Type1/BaseFont/Helvetica"
      + "/Encoding<</Differences[65 /A /nosuchglyphname]>>"
      + "/ToUnicode 20 0 R/VendorKey(x)",
      `20 0 obj<</Length ${CMAP.length}>>stream\n${CMAP}\nendstream endobj\n`,
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("Differences 2 字形（码 65–66，可解 1/未解 1）");
    expect(out).toContain("ToUnicode（2 字节码，映射 5 码，bfchar 2/bfrange 1）");
    expect(out).toContain("未识别键 VendorKey");
  });
});
