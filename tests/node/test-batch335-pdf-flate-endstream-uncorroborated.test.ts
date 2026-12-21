// 第 335 批守卫：PDF FlateDecode 无结构佐证真终点精确
// 佐证（假 PDF）。334 批残余：真 endstream 后跟垃圾词
// （无结构佐证）且流内有假佐证候选时，只试有佐证
// 候选、真终点未试到仍回退假候选。本批两阶段试
// 解压：先有佐证候选，都不精确再试首个有佐证候选
// 之后的无佐证候选，首个恰好解压到候选处者胜出；
// 都不精确回退口径不变，声明长度对齐仍优先。
// （第 336 批改二分定位精确终点，无个数上限。）
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

const CONTENT = "BT (x endstream endobj 7 0 obj y) Tj ET";
const OBJECTS = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
  + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
  + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";

function makeFlatePdf(
  compressed: Buffer,
  dictExtra = "",
  afterEnd = " endobj\n",
  separator = "\n",
): Buffer {
  const head = Buffer.from(
    "%PDF-1.7\n"
    + `50 0 obj<</Filter/FlateDecode${dictExtra}>>stream\n`,
    "latin1");
  const tail = Buffer.from(
    `${separator}endstream${afterEnd}` + OBJECTS + "%%EOF\n",
    "latin1");
  return Buffer.concat([head, compressed, tail]);
}

const stored = (content: string): Buffer =>
  deflateSync(Buffer.from(content, "latin1"), { level: 0 });

describe("batch335 pdf flate endstream uncorroborated exact", () => {
  test("fake corroborated inner, true end followed by garbage", () => {
    const r = extractPdfText(
      makeFlatePdf(stored(CONTENT), "", " garbage\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("no corroborated candidate at all, exact end wins", () => {
    const r = extractPdfText(makeFlatePdf(
      stored("BT (plain) Tj ET"), "", " garbage\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("plain");
  });

  test("inner uncorroborated fake, corroborated true end exact", () => {
    const content = "BT (a endstream junk 7 0 obj b) Tj ET";
    const r = extractPdfText(makeFlatePdf(stored(content)));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("7 0 obj b");
  });

  test("exact uncorroborated before corroborated does not preempt", () => {
    // 流数据恰为完整 zlib，其后无佐证 endstream，再跟
    // 垃圾与有佐证 endstream：无佐证精确候选在首个有
    // 佐证候选之前，不抢先，回退有佐证候选（inflate
    // 忽略尾随垃圾，正文仍出）。
    const compressed = Buffer.concat([
      deflateSync(Buffer.from("BT (inner) Tj ET", "latin1")),
      Buffer.from("\nendstream junk\nendstream", "latin1"),
    ]);
    const r = extractPdfText(makeFlatePdf(compressed));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("inner");
  });

  test("bogus declared length, uncorroborated true end exact", () => {
    const r = extractPdfText(makeFlatePdf(
      stored(CONTENT), "/Length 9999", " garbage\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("crlf separator, uncorroborated true end exact", () => {
    const r = extractPdfText(makeFlatePdf(
      stored(CONTENT), "", " garbage\r\n", "\r\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("corrupt flate still falls back to fake corroborated", () => {
    const garbage = Buffer.from(
      "junk endstream endobj 7 0 obj more", "latin1");
    const r = extractPdfText(
      makeFlatePdf(garbage, "", " garbage\n"));
    // 都不精确：回退流内首个有佐证候选，7 计入出现。
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(5);
  });

  test("padded flate with uncorroborated end falls back", () => {
    // zlib 后填充：真终点不精确（去尾仍解压），流内
    // 假佐证候选也不精确，回退假候选不猜。
    const compressed = Buffer.concat([
      stored(CONTENT),
      Buffer.from("PADPAD", "latin1"),
    ]);
    const r = extractPdfText(
      makeFlatePdf(compressed, "", " garbage\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.text).not.toContain("7 0 obj y");
  });

  test("more than 16 uncorroborated fakes, exact end still found", () => {
    // 第 336 批二分定位精确终点，无试解压个数上限。
    const content = "BT (endstream endobj "
      + "endstream junk ".repeat(17)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(
      makeFlatePdf(stored(content), "", " garbage\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });
});
