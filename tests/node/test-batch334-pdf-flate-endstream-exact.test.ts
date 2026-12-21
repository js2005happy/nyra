// 第 334 批守卫：PDF FlateDecode endstream 解压精确佐证
// （假 PDF）。333 批残余：流内 endstream 字样其后恰跟
// 结构词且无声明长度对齐时仍误认终点。本批无声明对齐
// 时逐个有结构佐证的候选试解压，首个恰好解压到候选
// 处（去尾一字节即失败）者胜出；都不精确回退 333 批
// 口径，声明长度对齐仍优先。stored-block（level 0）
// zlib 明文可见，确定性构造流内 endstream+endobj 字样。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

const CONTENT = "BT (x endstream endobj 7 0 obj y) Tj ET";

function makeFlatePdf(
  compressed: Buffer,
  dictExtra = "",
  separator = "\n",
  extraObjects = "",
): Buffer {
  const head = Buffer.from(
    "%PDF-1.7\n"
    + `50 0 obj<</Filter/FlateDecode${dictExtra}>>stream\n`,
    "latin1");
  const tail = Buffer.from(
    `${separator}endstream endobj\n`
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n",
    "latin1");
  return Buffer.concat([head, compressed, tail]);
}

const stored = (content: string): Buffer =>
  deflateSync(Buffer.from(content, "latin1"), { level: 0 });

describe("batch334 pdf flate endstream exact corroboration", () => {
  test("inner endstream+endobj wording in stored flate is skipped", () => {
    const r = extractPdfText(makeFlatePdf(stored(CONTENT)));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("bogus declared length still uses exact flate end", () => {
    const r = extractPdfText(
      makeFlatePdf(stored(CONTENT), "/Length 9999"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("two inner corroborated fakes are both skipped", () => {
    const content = "BT (a endstream endobj b endstream trailer"
      + " 7 0 obj c) Tj ET";
    const r = extractPdfText(makeFlatePdf(stored(content)));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("7 0 obj c");
  });

  test("exact end beyond bound does not swallow next object", () => {
    const r = extractPdfText(makeFlatePdf(
      stored(CONTENT), "", "\n",
      "61 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(61);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("no separator before true endstream still exact", () => {
    const r = extractPdfText(makeFlatePdf(stored(CONTENT), "", ""));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("crlf separator before true endstream still exact", () => {
    const r = extractPdfText(
      makeFlatePdf(stored(CONTENT), "", "\r\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("x endstream endobj 7 0 obj y");
  });

  test("padded flate falls back to first corroborated end", () => {
    // zlib 后有填充字节：真终点不精确（去尾仍解压），
    // 回退首个有佐证候选即真终点，不吞后续对象。
    const compressed = Buffer.concat([
      deflateSync(Buffer.from("BT (padded) Tj ET", "latin1")),
      Buffer.from("PADPAD", "latin1"),
    ]);
    const r = extractPdfText(makeFlatePdf(
      compressed, "", "\n", "61 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(61);
    expect(r.text).toContain("padded");
  });

  test("corrupt flate falls back to first corroborated end", () => {
    const garbage = Buffer.from(
      "junk endstream endobj 7 0 obj more", "latin1");
    const r = extractPdfText(makeFlatePdf(
      garbage, "", "\n", "61 0 obj<</Title(Real)>>endobj\n"));
    // 都不精确：回退流内首个有佐证候选，7 与 61 计入
    // 出现，不猜真终点。
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(6);
    expect(r.objectInventory.highestObjectNum).toBe(61);
  });

  test("aligned declared length beats exact flate end", () => {
    // 声明长度恰对齐流内假候选：声明说了算（333 批
    // 口径不变），截断解压失败、7 计入出现。
    const compressed = stored(CONTENT);
    const fakeAt = compressed.toString("latin1").indexOf("endstream");
    const r = extractPdfText(
      makeFlatePdf(compressed, `/Length ${fakeAt}`));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.text).not.toContain("7 0 obj y");
  });

  test("more than 16 corroborated fakes, exact end still found", () => {
    // 第 336 批二分定位精确终点，无试解压个数上限：
    // 17 个假佐证候选之后真终点仍认，尾巴进正文。
    const content = "BT (" + "endstream endobj ".repeat(17)
      + "7 0 obj tail-marker) Tj ET";
    const r = extractPdfText(makeFlatePdf(stored(content)));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("tail-marker");
  });
});
