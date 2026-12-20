// 第 206 批守卫：PDF ZapfDingbats 字形名（假 PDF）。
// 覆盖：剪刀/勾叉等常用符号、带圈数字、箭头、表中无此名
// （a80/a113）不猜、变体后缀、下划线连接组分。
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
  const font = "<</Type/Font/Subtype/Type1/BaseFont/ZapfDingbats"
    + `/Encoding<</Type/Encoding/Differences[${differences}]>>>>`;
  const tail = Buffer.from(`\nendstream endobj\n5 0 obj${font}endobj\n%%EOF\n`, "latin1");
  return Buffer.concat([head, stream, tail]);
}

describe("batch206 pdf zapf dingbats glyph names", () => {
  test("common dingbats decode by numbered glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /a1 /a2 /a19 /a20 /a21 /a35 /a104 /a202",
    ));
    expect(r.differencesEncodings).toBe(1);
    expect(r.text).toContain("✁✂✓✔✕★❤✃");
  });

  test("circled numbers decode by numbered glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <010203040506> Tj ET",
      "1 /a120 /a129 /a130 /a139 /a140 /a159",
    ));
    expect(r.text).toContain("①⑩❶❿➀➓");
  });

  test("arrows and ornaments decode by numbered glyph name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102030405060708> Tj ET",
      "1 /a161 /a163 /a164 /a101 /a71 /a73 /a76 /a206",
    ));
    expect(r.text).toContain("→↔↕❡●■▲❰");
  });

  test("names absent from the zapf table are skipped, not guessed", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <01020304> Tj ET",
      "1 /a80 /a113 /a207 /a19",
    ));
    expect(r.text).toContain("✓");
    expect(r.text).not.toContain("✓✓");
    expect(r.warnings.join(" ")).toContain("未能按 ToUnicode/Differences 映射");
  });

  test("variant suffix resolves to the numbered base name", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102> Tj ET",
      "1 /a19.alt /a20.swash",
    ));
    expect(r.text).toContain("✓✔");
  });

  test("underscore-joined zapf names join component glyphs", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <0102> Tj ET",
      "1 /a19_a21 /a1_a2",
    ));
    expect(r.text).toContain("✓✕✁✂");
  });
});
