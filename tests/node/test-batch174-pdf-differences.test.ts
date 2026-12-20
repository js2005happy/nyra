// 第 174 批守卫：pdfText 接 /Differences 自定义编码（假 PDF）。
// 覆盖：内联 Encoding 的 uniXXXX/常用名解码、引用 Encoding
// 对象+码重置、未知字形名跳过不回退 ASCII、ToUnicode 优先、
// 无字体名映射明示警告、坏 Differences 不猜。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

function fakePdf(content: string, fontObj: string, extra = "", resources = true): Buffer {
  const stream = deflateSync(Buffer.from(content, "latin1"));
  const head = Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R${resources ? "/Resources<</Font<</F1 5 0 R>>>>" : ""}>>endobj\n`
    + `4 0 obj<</Length ${stream.length}/Filter/FlateDecode>>stream\n`,
    "latin1",
  );
  const tail = Buffer.from(`\nendstream endobj\n5 0 obj${fontObj}endobj\n${extra}%%EOF\n`, "latin1");
  return Buffer.concat([head, stream, tail]);
}

const INLINE = "<</Type/Font/Subtype/Type1/BaseFont/Custom"
  + "/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding"
  + "/Differences[1 /uni4E2D /uni6587 /Euro /fi]>>>>";

describe("batch174 pdf differences", () => {
  test("inline Encoding Differences decode uniXXXX and named glyphs", () => {
    const r = extractPdfText(fakePdf("BT /F1 12 Tf <01020304> Tj ET", INLINE));
    expect(r.differencesEncodings).toBe(1);
    expect(r.text).toContain("中文€ﬁ");
    expect(r.warnings.join(" ")).not.toContain("未能定位");
  });

  test("referenced Encoding object, sequential codes and code reset", () => {
    const font = "<</Type/Font/Subtype/Type1/BaseFont/Custom/Encoding 6 0 R>>";
    const enc = "6 0 obj<</Type/Encoding/Differences[65 /Delta /Omega 97 /a /b]>>endobj\n";
    const r = extractPdfText(fakePdf("BT /F1 12 Tf <41426162> Tj ET", font, enc));
    expect(r.differencesEncodings).toBe(1);
    expect(r.text).toContain("ΔΩab");
  });

  test("unknown glyph name is skipped, never falls back to ascii", () => {
    const font = "<</Type/Font/Subtype/Type1/BaseFont/Custom"
      + "/Encoding<</Differences[65 /nosuchglyph /B]>>>>";
    const r = extractPdfText(fakePdf("BT /F1 12 Tf <4142> Tj ET", font));
    expect(r.text).toContain("B");
    expect(r.text).not.toContain("AB");
    expect(r.warnings.join(" ")).toContain("未能按 ToUnicode/Differences 映射");
  });

  test("ToUnicode wins over Differences on the same font", () => {
    const cmap = deflateSync(Buffer.from(
      "1 begincodespacerange <00> <FF> endcodespacerange\n"
      + "1 beginbfchar <01> <62A5> endbfchar", "latin1"));
    const font = "<</Type/Font/Subtype/Type1/BaseFont/Custom/ToUnicode 7 0 R"
      + "/Encoding<</Differences[1 /uni4E2D]>>>>";
    const extra = Buffer.concat([
      Buffer.from(`7 0 obj<</Length ${cmap.length}/Filter/FlateDecode>>stream\n`, "latin1"),
      cmap,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]);
    const pdf = fakePdf("BT /F1 12 Tf <01> Tj ET", font);
    const withCmap = Buffer.concat([pdf.subarray(0, pdf.length - 6), extra, Buffer.from("%%EOF\n", "latin1")]);
    const r = extractPdfText(withCmap);
    expect(r.toUnicodeCmaps).toBe(1);
    expect(r.text).toContain("报");
    expect(r.text).not.toContain("中");
  });

  test("Differences present but no resources mapping: explicit warning", () => {
    const r = extractPdfText(fakePdf("BT /F1 12 Tf (plain) Tj ET", INLINE, "", false));
    expect(r.differencesEncodings).toBe(0);
    expect(r.text).toContain("plain");
    expect(r.warnings.join(" ")).toContain("Differences 编码但未能定位");
  });

  test("malformed Differences (code out of range) is not guessed", () => {
    const font = "<</Type/Font/Subtype/Type1/BaseFont/Custom"
      + "/Encoding<</Differences[300 /A]>>>>";
    const r = extractPdfText(fakePdf("BT /F1 12 Tf (plain) Tj ET", font));
    expect(r.differencesEncodings).toBe(0);
    expect(r.text).toContain("plain");
    expect(r.warnings.join(" ")).toContain("Differences 编码但未能定位");
  });
});
