// 第 331 批守卫：PDF /Length 间接引用（假 PDF）。
// 此前流区间只认直接整数 /Length，间接引用时停在首个
// endstream，流内 endstream 字样截断流内容、其后
// `N G obj` 字样多计出现；本批间接长度同样认声明
// 终点（须与 endstream 对得上才认，假长度不吞真对象）。
import { describe, expect, test } from "bun:test";
import { extractPdfText } from "../../src/pdfText.ts";

const CONTENT = "BT (a endstream 7 0 obj b) Tj ET";

function makePdf(streamObject: string, extraObjects = ""): Buffer {
  const body = "%PDF-1.7\n"
    + streamObject
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

function indirectStream(ref = "51 0 R"): string {
  return `50 0 obj<</Length ${ref}>>stream\n${CONTENT}\nendstream endobj\n`;
}

describe("batch331 pdf indirect length", () => {
  test("length object after stream covers inner endstream wording", () => {
    const r = extractPdfText(makePdf(
      indirectStream(), `51 0 obj ${CONTENT.length} endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.text).toContain("a endstream 7 0 obj b");
  });

  test("length object before stream covers inner endstream wording", () => {
    const r = extractPdfText(makePdf(
      `51 0 obj ${CONTENT.length} endobj\n` + indirectStream()));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.text).toContain("a endstream 7 0 obj b");
  });

  test("nonzero generation length reference resolves", () => {
    const r = extractPdfText(makePdf(
      indirectStream("51 2 R"), `51 2 obj ${CONTENT.length} endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
  });

  test("bogus indirect length does not swallow following real object", () => {
    const r = extractPdfText(makePdf(
      "50 0 obj<</Length 51 0 R>>stream\nabc\nendstream endobj\n",
      "51 0 obj 9999 endobj\n61 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(6);
    expect(r.objectInventory.highestObjectNum).toBe(61);
  });

  test("missing length object falls back to first endstream", () => {
    const r = extractPdfText(makePdf(indirectStream("99 0 R")));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(50);
  });

  test("non-integer length object falls back without guessing", () => {
    const r = extractPdfText(makePdf(
      indirectStream(), "51 0 obj<</Title(NotALength)>>endobj\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    // 回退首个 endstream：流内 7 0 obj 字样计入出现。
    expect(r.objectInventory.occurrences).toBe(6);
  });

  test("later length definition wins over earlier bogus one", () => {
    const r = extractPdfText(makePdf(
      indirectStream(),
      "51 0 obj 9999 endobj\n"
      + `51 0 obj ${CONTENT.length} endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.text).toContain("a endstream 7 0 obj b");
  });

  test("direct length still covers inner endstream wording", () => {
    const r = extractPdfText(makePdf(
      `50 0 obj<</Length ${CONTENT.length}>>stream\n`
      + `${CONTENT}\nendstream endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("a endstream 7 0 obj b");
  });
});
