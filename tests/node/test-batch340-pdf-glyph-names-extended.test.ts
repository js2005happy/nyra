// 第 340 批守卫：PDF 字形名长尾扩表二（假 PDF）。
// 覆盖：Latin Extended-A 其余字母、罗马尼亚逗号下加、
// 货币/标点/分数、数学集合与逻辑符号、合字组分认新名、
// 认不出仍不猜。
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

describe("batch340 pdf glyph names extended", () => {
  test("latin extended-a circumflex and macron letters decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /Ccircumflex /Hcircumflex /Jcircumflex /Wcircumflex"
      + " /Emacron /Imacron /Omacron /Umacron",
    ));
    expect(r.differencesEncodings).toBe(1);
    expect(r.text).toContain("ĈĤĴŴĒĪŌŪ");
  });

  test("latin extended-a breve tilde and ogonek letters decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /Ebreve /Ibreve /Obreve /Ubreve /Itilde /Uogonek",
    ));
    expect(r.text).toContain("ĔĬŎŬĨŲ");
  });

  test("comma-accent and stroke letters decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /Gcommaaccent /Kcommaaccent /Lcommaaccent /Ncommaaccent"
      + " /Rcommaaccent /Dcroat /Tbar /Eng",
    ));
    expect(r.text).toContain("ĢĶĻŅŖĐŦŊ");
  });

  test("romanian comma-below and schwa decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /Scommaaccent /scommaaccent /Tcommaaccent /tcommaaccent /Schwa /schwa",
    ));
    expect(r.text).toContain("ȘșȚțƏə");
  });

  test("ligature and misc latin letters decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /IJ /ij /kra /napostrophe /Ldot /ldot",
    ));
    expect(r.text).toContain("ĲĳĸŉĿŀ");
  });

  test("currency punctuation and fractions decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /franc /lira /won /dong /interrobang /onethird /twothirds /oneeighth",
    ));
    expect(r.text).toContain("₣₤₩₫‽⅓⅔⅛");
  });

  test("math set and logic symbols decode", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /increment /gradient /logicaland /logicalor"
      + " /intersection /union /propersubset /superset",
    ));
    expect(r.text).toContain("∆∇∧∨∩∪⊂⊇");
  });

  test("underscore ligature joins newly added glyph names", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102> Tj ET",
      "1 /Hcircumflex_scommaaccent /increment_union",
    ));
    expect(r.text).toContain("Ĥș∆∪");
  });

  test("unknown glyph name is still skipped, not guessed", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102> Tj ET",
      "1 /nosuchglyphname /B",
    ));
    expect(r.text).toContain("B");
    expect(r.warnings.join(" ")).toContain("未能按 ToUnicode/Differences 映射");
  });
});
