// 第 192 批守卫：pdfText 接压缩对象流 /ObjStm（本地构造假 PDF）。
// 覆盖：字体/Resources/页/信息对象全压进 ObjStm 仍能定位
// ToUnicode 与页数标题、Differences 字体在 ObjStm、坏形状/坏
// 过滤器整流失败计数、未压缩 ObjStm、增量后到对象覆盖、
// ObjStm 正文里的 Tj 字面量不冒充页面文本。不假装 OCR 已通。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

const CMAP = [
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
  "1 begincodespacerange <0000> <FFFF> endcodespacerange",
  "2 beginbfchar <0001> <4E2D> <0002> <6587> endbfchar",
  "endcmap end end",
].join("\n");

function objStm(num: number, entries: Array<[number, string]>, opts: { compress?: boolean; filter?: string; nOverride?: number } = {}): Buffer {
  let offset = 0;
  const headerParts: string[] = [];
  for (const [n, body] of entries) {
    headerParts.push(`${n} ${offset}`);
    offset += Buffer.byteLength(body, "latin1");
  }
  const header = headerParts.join(" ") + " ";
  const plain = Buffer.from(header + entries.map((e) => e[1]).join(""), "latin1");
  const compress = opts.compress !== false;
  const data = compress ? deflateSync(plain) : plain;
  const filter = opts.filter ?? (compress ? "/Filter/FlateDecode" : "");
  const dict = `<</Type/ObjStm/N ${opts.nOverride ?? entries.length}/First ${header.length}/Length ${data.length}${filter}>>`;
  return Buffer.concat([
    Buffer.from(`${num} 0 obj${dict}stream\n`, "latin1"),
    data,
    Buffer.from("\nendstream endobj\n", "latin1"),
  ]);
}

function streamObj(num: number, content: string): Buffer {
  const data = deflateSync(Buffer.from(content, "latin1"));
  return Buffer.concat([
    Buffer.from(`${num} 0 obj<</Length ${data.length}/Filter/FlateDecode>>stream\n`, "latin1"),
    data,
    Buffer.from("\nendstream endobj\n", "latin1"),
  ]);
}

const titleHex = "FEFF" + [..."压缩标题"].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");

function compressedPdf(extraTail = ""): Buffer {
  return Buffer.concat([
    Buffer.from("%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n", "latin1"),
    streamObj(4, "BT /F1 24 Tf <00010002> Tj ET"),
    streamObj(7, CMAP),
    objStm(10, [
      [2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"],
      [3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"],
      [5, "<</Type/Font/Subtype/Type0/BaseFont/ABCDEE+SimSun/Encoding/Identity-H/ToUnicode 7 0 R>>"],
      [9, `<</Title <${titleHex}>/Author (Nyra)>>`],
      [11, "<</Note (fake) Tj>>"],
    ]),
    Buffer.from(extraTail + "%%EOF\n", "latin1"),
  ]);
}

describe("batch192 pdf object streams", () => {
  test("font/page/info objects inside ObjStm drive cmap, pageCount, title", () => {
    const r = extractPdfText(compressedPdf());
    expect(r.objectStreams).toBe(1);
    expect(r.compressedObjects).toBe(5);
    expect(r.objectStreamFailures).toBe(0);
    expect(r.toUnicodeCmaps).toBe(1);
    expect(r.text).toContain("中文");
    expect(r.text).not.toContain("fake");
    expect(r.pageCount).toBe(1);
    expect(r.title).toBe("压缩标题");
    expect(r.author).toBe("Nyra");
    expect(r.warnings.join(" ")).not.toContain("未能定位");
  });

  test("Differences font inside ObjStm decodes", () => {
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.7\n", "latin1"),
      streamObj(4, "BT /F1 12 Tf (AB) Tj ET"),
      objStm(10, [
        [3, "<</Type/Page/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"],
        [5, "<</Type/Font/Subtype/Type1/BaseFont/X/Encoding<</Type/Encoding/Differences[65 /Omega /alpha]>>>>"],
      ]),
      Buffer.from("%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.differencesEncodings).toBe(1);
    expect(r.text).toContain("Ωα");
    expect(r.pageCount).toBe(1);
  });

  test("malformed header and unsupported filter fail whole stream with warning", () => {
    const badHeader = objStm(10, [[3, "<</Type/Page>>"]], { nOverride: 2 });
    const badFilter = objStm(11, [[5, "<</Type/Font>>"]], { filter: "/Filter/ASCII85Decode" });
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.7\n3 0 obj<</Type/Page/Contents 4 0 R>>endobj\n", "latin1"),
      streamObj(4, "BT (plain) Tj ET"),
      badHeader,
      badFilter,
      Buffer.from("%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.objectStreams).toBe(0);
    expect(r.compressedObjects).toBe(0);
    expect(r.objectStreamFailures).toBe(2);
    expect(r.text).toContain("plain");
    expect(r.warnings.join(" ")).toContain("2 个压缩对象流未能解析");
  });

  test("uncompressed ObjStm expands; per-stream cap rejects", () => {
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.7\n", "latin1"),
      streamObj(4, "BT (plain) Tj ET"),
      objStm(10, [[3, "<</Type/Page/Contents 4 0 R>>"]], { compress: false }),
      objStm(11, [[5, "<</Type/Font>>"]], { nOverride: 10001 }),
      Buffer.from("%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.objectStreams).toBe(1);
    expect(r.compressedObjects).toBe(1);
    expect(r.objectStreamFailures).toBe(1);
    expect(r.pageCount).toBe(1);
    expect(r.text).toContain("plain");
  });

  test("later regular object overrides compressed one (incremental order)", () => {
    const r = extractPdfText(compressedPdf(
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n",
    ));
    expect(r.objectStreams).toBe(1);
    expect(r.toUnicodeCmaps).toBe(0);
    expect(r.text).not.toContain("中文");
  });

  test("no ObjStm: counts are zero, plain pdf unchanged", () => {
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.7\n3 0 obj<</Type/Page/Contents 4 0 R>>endobj\n", "latin1"),
      streamObj(4, "BT (hello) Tj ET"),
      Buffer.from("%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.objectStreams).toBe(0);
    expect(r.compressedObjects).toBe(0);
    expect(r.objectStreamFailures).toBe(0);
    expect(r.text).toContain("hello");
    expect(r.pageCount).toBe(1);
  });
});
