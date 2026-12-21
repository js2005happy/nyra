// 第 333 批守卫：PDF endstream 候选结构佐证（假 PDF）。
// /Length 缺失或声明值对不上时此前认首个 endstream，
// 流内同字样截断流内容、其后 `N G obj` 字样多计出现；
// 本批认首个其后跟 endobj/下一对象头/trailer/%%EOF
// 等结构词的候选，都没有回退首个，声明长度对齐优先。
import { describe, expect, test } from "bun:test";
import { extractPdfText } from "../../src/pdfText.ts";

const CONTENT = "BT (a endstream b 7 0 obj c) Tj ET";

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

describe("batch333 pdf endstream corroboration", () => {
  test("inner endstream wording without structural follower is skipped", () => {
    const r = extractPdfText(makePdf(
      `50 0 obj<<>>stream\n${CONTENT}\nendstream endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("a endstream b 7 0 obj c");
  });

  test("bogus declared length still uses corroborated endstream", () => {
    const r = extractPdfText(makePdf(
      `50 0 obj<</Length 9999>>stream\n${CONTENT}\nendstream endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("a endstream b 7 0 obj c");
  });

  test("missing endobj: endstream before next object header corroborates", () => {
    const r = extractPdfText(makePdf(
      `50 0 obj<<>>stream\n${CONTENT}\nendstream\n`
      + "61 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(61);
  });

  test("endstream before trailer corroborates", () => {
    const r = extractPdfText(makePdf("", 
      `50 0 obj<<>>stream\n${CONTENT}\nendstream\n`
      + "trailer<</Root 1 0 R>>\n"));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
  });

  test("no corroborated candidate falls back to first endstream", () => {
    const r = extractPdfText(makePdf(
      `50 0 obj<<>>stream\n${CONTENT}\nendstream junk endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([]);
    // 回退首个：流内 7 0 obj 字样计入出现，不猜。
    expect(r.objectInventory.occurrences).toBe(5);
  });

  test("aligned declared length beats corroborated inner wording", () => {
    const content = "BT (a endstream endobj 7 0 obj b) Tj ET";
    const r = extractPdfText(makePdf(
      `50 0 obj<</Length ${content.length}>>stream\n`
      + `${content}\nendstream endobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("a endstream endobj 7 0 obj b");
  });

  test("comment between endstream and endobj still corroborates", () => {
    const r = extractPdfText(makePdf(
      `50 0 obj<<>>stream\n${CONTENT}\nendstream % note\nendobj\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
  });

  test("flate stream ending in newline byte is not stripped", () => {
    // 声明终点精确时 raw 不含分隔换行，尾换行剥离会
    // 误删压缩末字节损坏 inflate（batch173 回归）。
    // 手工 stored-block zlib：调填充字节使 adler32
    // 末字节恰为换行，确定性构造、不靠搜索。
    let data = Buffer.alloc(0);
    let adler = 1;
    for (let pad = 32; pad < 32 + 512; pad++) {
      data = Buffer.from(
        `BT (flate-tail) Tj ET %${String.fromCharCode(pad)}`, "latin1");
      let a = 1;
      let b = 0;
      for (const byte of data) { a = (a + byte) % 65521; b = (b + a) % 65521; }
      adler = ((b << 16) | a) >>> 0;
      if ((adler & 0xff) === 0x0a) break;
    }
    expect(adler & 0xff).toBe(0x0a);
    const header = Buffer.from([0x78, 0x01, 0x01,
      data.length & 0xff, (data.length >> 8) & 0xff,
      ~data.length & 0xff, (~data.length >> 8) & 0xff]);
    const trailer = Buffer.alloc(4);
    trailer.writeUInt32BE(adler);
    const compressed = Buffer.concat([header, data, trailer]);
    const head = Buffer.from(
      "%PDF-1.7\n"
      + `50 0 obj<</Length ${compressed.length}/Filter/FlateDecode>>stream\n`,
      "latin1");
    const tail = Buffer.from(
      "\nendstream endobj\n"
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + "%%EOF\n", "latin1");
    const r = extractPdfText(Buffer.concat([head, compressed, tail]));
    expect(r.text).toContain("flate-tail");
  });

  test("endstream before %%EOF corroborates at file tail", () => {
    const r = extractPdfText(makePdf("",
      `50 0 obj<<>>stream\n${CONTENT}\nendstream\n`));
    expect(r.objectInventory.streamEmbedded).toEqual([
      { num: 7, gen: 0, ownerNum: 50 },
    ]);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.text).toContain("a endstream b 7 0 obj c");
  });
});
