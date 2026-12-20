// 第 203 批守卫：PDF 字形名长尾扩表（假 PDF）。
// 覆盖：Latin-1 带音字母、拉丁扩展、标点/分数、数学符号、
// 希腊全表、下划线合字名、合字组分认不出不猜。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

function fakePdf(content: string, differences: string): Buffer {
  const stream = deflateSync(Buffer.from(content, "latin1"));
  const head = Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R"
    + "/Resources<</Font<</F1 5 0 R>>>>>>endobj\n"
    + `4 0 obj<</Length ${stream.length}/Filter/FlateDecode>>stream\n`,
    "latin1",
  );
  const font = "<</Type/Font/Subtype/Type1/BaseFont/Custom"
    + `/Encoding<</Type/Encoding/Differences[${differences}]>>>>`;
  const tail = Buffer.from(`\nendstream endobj\n5 0 obj${font}endobj\n%%EOF\n`, "latin1");
  return Buffer.concat([head, stream, tail]);
}

describe("batch203 pdf glyph names", () => {
  test("latin-1 accented letters decode by glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /Agrave /eacute /Ntilde /germandbls /AE /ccedilla",
    ));
    expect(r.differencesEncodings).toBe(1);
    expect(r.text).toContain("ÀéÑßÆç");
  });

  test("latin extended letters decode by glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /OE /scaron /Zcaron /lslash /Gbreve /dotlessi",
    ));
    expect(r.text).toContain("ŒšŽłĞı");
  });

  test("punctuation, fractions and accents decode by glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /exclamdown /section /onehalf /questiondown /dagger /perthousand",
    ));
    expect(r.text).toContain("¡§½¿†‰");
  });

  test("math symbols decode by glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /partialdiff /summation /infinity /integral /notequal /lessequal /element /arrowdblright",
    ));
    expect(r.text).toContain("∂∑∞∫≠≤∈⇒");
  });

  test("full greek table decodes by glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /Alpha /Gamma /Sigma /Psi /zeta /xi /sigma1 /phi1",
    ));
    expect(r.text).toContain("ΑΓΣΨζξςϕ");
  });

  test("underscore ligature names join component glyphs", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203> Tj ET",
      "1 /f_f_i /alpha_beta /s_t",
    ));
    expect(r.text).toContain("ffiαβst");
  });

  test("ligature with unknown component is skipped, not guessed", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102> Tj ET",
      "1 /f_nosuchglyph /B",
    ));
    expect(r.text).toContain("B");
    expect(r.text).not.toContain("fB");
    expect(r.warnings.join(" ")).toContain("未能按 ToUnicode/Differences 映射");
  });
});
