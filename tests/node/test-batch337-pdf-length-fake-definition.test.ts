// 第 337 批守卫：PDF /Length 间接引用假定义排除
// （假 PDF）。331 批残余：长度对象定义按全文件字样
// 找，流内/字符串/注释/容器内同字样假定义靠声明
// 终点对齐 endstream 佐证排除——假值恰对齐流内假
// endstream 时会被认，且排在真长度对象之后时顶掉
// 真值截断流内容。本批对象头落在已接受流数据区间、
// 已判流内/词法/容器内字样、或本流首个 endstream
// 候选之前流数据内的定义不认；真长度对象在流前或
// 流后顶层照常认。
import { describe, expect, test } from "bun:test";
import { extractPdfText } from "../../src/pdfText.ts";

const OBJECTS = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
  + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
  + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";

const CONTENT = "BT (before-marker) Tj endstream "
  + "BT (tail-marker) Tj ET";
const FAKE = CONTENT.indexOf("endstream");
const REAL = CONTENT.length;

function makePdf(prefix: string, content = CONTENT, lengthRef = "9 0 R"): Buffer {
  return Buffer.from(
    "%PDF-1.7\n" + prefix
    + `50 0 obj<</Length ${lengthRef}>>stream\n`
    + content + "\nendstream endobj\n" + OBJECTS + "%%EOF\n",
    "latin1");
}

const realLength = `9 0 obj ${REAL} endobj\n`;
const fakeDef = `9 0 obj ${FAKE} endobj`;

describe("batch337 pdf length fake definition", () => {
  test("fake definition in previous stream data does not win", () => {
    const prefix = realLength
      + `40 0 obj<</Length 30>>stream\n${fakeDef} padding\n`
      + "endstream endobj\n";
    const r = extractPdfText(makePdf(prefix));
    expect(r.text).toContain("tail-marker");
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 9, gen: 0, ownerNum: 40 },
    ]);
  });

  test("fake definition in literal string does not win", () => {
    const prefix = realLength
      + `40 0 obj<</Title (${fakeDef})>>endobj\n`;
    const r = extractPdfText(makePdf(prefix));
    expect(r.text).toContain("tail-marker");
  });

  test("fake definition in comment does not win", () => {
    const prefix = realLength + `% ${fakeDef}\n`;
    const r = extractPdfText(makePdf(prefix));
    expect(r.text).toContain("tail-marker");
  });

  test("fake definition in container does not win", () => {
    const prefix = realLength
      + `40 0 obj<</A[${fakeDef}]>>endobj\n`;
    const r = extractPdfText(makePdf(prefix));
    expect(r.text).toContain("tail-marker");
  });

  test("fake definition in own stream data does not win", () => {
    const content = `${fakeDef} ` + CONTENT;
    const prefix = `9 0 obj ${content.length} endobj\n`;
    const r = extractPdfText(makePdf(prefix, content));
    expect(r.text).toContain("tail-marker");
  });

  test("only fake definition: falls back, stream not truncated", () => {
    const prefix = `40 0 obj<</Length 30>>stream\n${fakeDef} padding\n`
      + "endstream endobj\n";
    const r = extractPdfText(makePdf(prefix));
    expect(r.text).toContain("tail-marker");
  });

  test("real length object after stream still recognized", () => {
    const prefix = `40 0 obj<</Title (${fakeDef})>>endobj\n`;
    const pdf = Buffer.from(
      "%PDF-1.7\n" + prefix
      + "50 0 obj<</Length 9 0 R>>stream\n"
      + CONTENT + "\nendstream endobj\n"
      + realLength + OBJECTS + "%%EOF\n",
      "latin1");
    const r = extractPdfText(pdf);
    expect(r.text).toContain("tail-marker");
  });

  test("nonzero generation fake in string does not win", () => {
    const prefix = `9 2 obj ${REAL} endobj\n`
      + `40 0 obj<</Title (9 2 obj ${FAKE} endobj)>>endobj\n`;
    const r = extractPdfText(makePdf(prefix, CONTENT, "9 2 R"));
    expect(r.text).toContain("tail-marker");
  });
});
