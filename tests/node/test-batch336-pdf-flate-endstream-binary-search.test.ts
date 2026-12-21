// 第 336 批守卫：PDF FlateDecode 精确终点二分定位
// （假 PDF）。334/335 批残余：候选扫描上限 256 处、
// 两阶段试解压各上限 16 个，假候选更多时真终点未
// 试到回退假候选。本批利用 inflate 前缀单调性二分
// 找最小成功前缀即 zlib 精确终点，无个数上限；
// 精确终点后恰跟 endstream（可隔分隔换行）才认，
// 无佐证候选的认/不认口径同 335 批，填充/损坏/
// 声明长度优先口径不变。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

const OBJECTS = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
  + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
  + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";

function makeFlatePdf(
  compressed: Buffer,
  dictExtra = "",
  afterEnd = " endobj\n",
  separator = "\n",
  objects = OBJECTS,
): Buffer {
  const head = Buffer.from(
    "%PDF-1.7\n"
    + `50 0 obj<</Filter/FlateDecode${dictExtra}>>stream\n`,
    "latin1");
  const tail = Buffer.from(
    `${separator}endstream${afterEnd}` + objects + "%%EOF\n",
    "latin1");
  return Buffer.concat([head, compressed, tail]);
}

const stored = (content: string): Buffer =>
  deflateSync(Buffer.from(content, "latin1"), { level: 0 });

describe("batch336 pdf flate endstream binary search", () => {
  test("300 corroborated fakes, exact corroborated end found", () => {
    const content = "BT (" + "endstream endobj ".repeat(300)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(makeFlatePdf(stored(content)));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });

  test("300 uncorroborated fakes, exact end followed by garbage", () => {
    const content = "BT (endstream endobj "
      + "endstream junk ".repeat(300)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(
      makeFlatePdf(stored(content), "", " garbage\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });

  test("exact uncorroborated end, later stream object not swallowed", () => {
    // 真终点无佐证，其后垃圾、再跟另一个流对象：
    // 对象头是结构界，后续对象的有佐证 endstream
    // 不构成两义，精确终点认、后续对象照常计入。
    const later = "60 0 obj<</Filter/FlateDecode>>stream\n";
    const laterTail = "\nendstream endobj\n";
    const objects = later
      + stored("BT (later-marker) Tj ET").toString("latin1")
      + laterTail + OBJECTS;
    const r = extractPdfText(makeFlatePdf(
      stored("BT (first-marker) Tj ET"), "", " garbage\n", "\n", objects));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.text).toContain("first-marker");
    expect(r.text).toContain("later-marker");
  });

  test("exact uncorroborated before corroborated in bound rejected", () => {
    // 内嵌完整 zlib 后无佐证 endstream，结构界内紧跟
    // 有佐证 endstream：两义不猜，回退有佐证候选。
    const compressed = Buffer.concat([
      deflateSync(Buffer.from("BT (inner) Tj ET", "latin1")),
      Buffer.from("\nendstream junk\nendstream", "latin1"),
    ]);
    const r = extractPdfText(makeFlatePdf(compressed));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("inner");
  });

  test("padded flate with many fakes still falls back", () => {
    const content = "BT (" + "endstream endobj ".repeat(40)
      + "7 0 obj tail-marker) Tj ET";
    const compressed = Buffer.concat([
      stored(content),
      Buffer.from("PADPAD", "latin1"),
    ]);
    const r = extractPdfText(
      makeFlatePdf(compressed, "", " garbage\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.text).not.toContain("tail-marker");
  });

  test("corrupt flate with many fakes still falls back", () => {
    const garbage = Buffer.from(
      "junk " + "endstream endobj ".repeat(40)
      + "7 0 obj more", "latin1");
    const r = extractPdfText(
      makeFlatePdf(garbage, "", " garbage\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(5);
  });

  test("no separator, many fakes, exact end found", () => {
    const content = "BT (" + "endstream endobj ".repeat(40)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(
      makeFlatePdf(stored(content), "", " endobj\n", ""));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });

  test("crlf separator, many fakes, garbage after exact end", () => {
    const content = "BT (endstream endobj "
      + "endstream junk ".repeat(40)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(makeFlatePdf(
      stored(content), "", " garbage\r\n", "\r\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });

  test("large stream, fakes at head, exact end found", () => {
    const content = "BT (" + "endstream endobj ".repeat(40)
      + "x".repeat(20000) + " tail-marker) Tj ET";
    const r = extractPdfText(makeFlatePdf(stored(content)));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });

  test("bogus declared length, 300 fakes, exact end found", () => {
    const content = "BT (" + "endstream endobj ".repeat(300)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(
      makeFlatePdf(stored(content), "/Length 999999"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });
});
