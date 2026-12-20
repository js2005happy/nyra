// 第 193 批守卫：pdfText 接 xref 表/流权威定位（本地构造假 PDF）。
// 覆盖：增量更新 free/取代旧对象不冒充现行、xref 流（W/Index/
// Flate/PNG predictor）+ type2 压缩对象、混合文件 /XRefStm 补充、
// 坏 startxref 与条目全对不上回退扫描明示、未登记对象排除且
// trailer /Info 定位标题、无 xref 旧口径不变。不假装 OCR 已通。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

interface Part { num: number; gen?: number; body: Buffer }

function obj(num: number, body: string, gen = 0): Part {
  return { num, gen, body: Buffer.from(`${num} ${gen} obj${body}endobj\n`, "latin1") };
}

function streamObj(num: number, content: string): Part {
  const data = deflateSync(Buffer.from(content, "latin1"));
  return {
    num,
    body: Buffer.concat([
      Buffer.from(`${num} 0 obj<</Length ${data.length}/Filter/FlateDecode>>stream\n`, "latin1"),
      data,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]),
  };
}

function objStm(num: number, entries: Array<[number, string]>): Part {
  let offset = 0;
  const headerParts: string[] = [];
  for (const [n, body] of entries) {
    headerParts.push(`${n} ${offset}`);
    offset += Buffer.byteLength(body, "latin1");
  }
  const header = headerParts.join(" ") + " ";
  const data = deflateSync(Buffer.from(header + entries.map((e) => e[1]).join(""), "latin1"));
  return {
    num,
    body: Buffer.concat([
      Buffer.from(`${num} 0 obj<</Type/ObjStm/N ${entries.length}/First ${header.length}/Length ${data.length}/Filter/FlateDecode>>stream\n`, "latin1"),
      data,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]),
  };
}

/** 拼装部件并记录每个对象号最后一次出现的字节偏移。 */
function assemble(parts: Part[]): { buf: Buffer; offsets: Map<number, number> } {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets = new Map<number, number>();
  let pos = chunks[0]?.length ?? 0;
  for (const p of parts) {
    offsets.set(p.num, pos);
    chunks.push(p.body);
    pos += p.body.length;
  }
  return { buf: Buffer.concat(chunks), offsets };
}

type Entry = { type: 0 | 1 | 2; field2: number; field3: number };
const live = (offset: number, gen = 0): Entry => ({ type: 1, field2: offset, field3: gen });
const free = (): Entry => ({ type: 0, field2: 0, field3: 65535 });

function xrefTable(entries: Map<number, Entry>, trailer: string): Buffer {
  const nums = [...entries.keys()].sort((a, b) => a - b);
  let out = "xref\n";
  let i = 0;
  while (i < nums.length) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === (nums[j] as number) + 1) j++;
    out += `${nums[i]} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) {
      const e = entries.get(nums[k] as number) as Entry;
      out += `${String(e.field2).padStart(10, "0")} ${String(e.field3).padStart(5, "0")} ${e.type === 1 ? "n" : "f"} \n`;
    }
    i = j + 1;
  }
  return Buffer.from(`${out}trailer<<${trailer}>>\n`, "latin1");
}

function finish(buf: Buffer, xrefOffset: number): Buffer {
  return Buffer.concat([buf, Buffer.from(`startxref\n${xrefOffset}\n%%EOF\n`, "latin1")]);
}

/** xref 流对象（W=[1 4 2]，可选 PNG Up predictor 编码）。 */
function xrefStreamObj(
  num: number,
  entries: Map<number, Entry>,
  opts: { predictor?: boolean; dictExtra?: string } = {},
): Part {
  const nums = [...entries.keys()].sort((a, b) => a - b);
  const size = (nums[nums.length - 1] ?? 0) + 1;
  const rows: number[][] = [];
  for (let n = 0; n < size; n++) {
    const e = entries.get(n) ?? free();
    rows.push([e.type, (e.field2 >>> 24) & 255, (e.field2 >>> 16) & 255, (e.field2 >>> 8) & 255, e.field2 & 255, (e.field3 >> 8) & 255, e.field3 & 255]);
  }
  let plain: Buffer;
  let parms = "";
  if (opts.predictor) {
    const encoded: number[] = [];
    let prev = new Array(7).fill(0) as number[];
    for (const row of rows) {
      encoded.push(2, ...row.map((v, c) => (v - (prev[c] as number)) & 255));
      prev = row;
    }
    plain = Buffer.from(encoded);
    parms = "/DecodeParms<</Predictor 12/Columns 7>>";
  } else {
    plain = Buffer.from(rows.flat());
  }
  const data = deflateSync(plain);
  return {
    num,
    body: Buffer.concat([
      Buffer.from(`${num} 0 obj<</Type/XRef/Size ${size}/W[1 4 2]/Length ${data.length}/Filter/FlateDecode${parms}${opts.dictExtra ?? ""}>>stream\n`, "latin1"),
      data,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]),
  };
}

describe("batch193 pdf xref", () => {
  test("xref table incremental update: freed/replaced objects do not resurface", () => {
    const v1 = assemble([
      obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
      obj(3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"),
      streamObj(4, "BT (old text) Tj ET"),
      obj(5, "<</Title(Old Title)/Author(Old)>>"),
      obj(6, "<</Type/Page/Parent 2 0 R>>"),
    ]);
    const xref1Offset = v1.buf.length;
    const xref1 = xrefTable(new Map([
      [0, free()],
      [1, live(v1.offsets.get(1) as number)],
      [2, live(v1.offsets.get(2) as number)],
      [3, live(v1.offsets.get(3) as number)],
      [4, live(v1.offsets.get(4) as number)],
      [5, live(v1.offsets.get(5) as number)],
      [6, live(v1.offsets.get(6) as number)],
    ]), "/Size 7/Root 1 0 R/Info 5 0 R");
    const mid = Buffer.concat([v1.buf, xref1]);
    // 增量段：4/5 新版、6 删除（free），新 xref 段经 /Prev 链回旧段。
    const updateParts = [streamObj(4, "BT (new text) Tj ET"), obj(5, "<</Title(New Title)/Author(New)>>")];
    const updateOffsets = new Map<number, number>();
    let pos = mid.length;
    for (const p of updateParts) { updateOffsets.set(p.num, pos); pos += p.body.length; }
    const xref2Offset = pos;
    const xref2 = xrefTable(new Map([
      [4, live(updateOffsets.get(4) as number)],
      [5, live(updateOffsets.get(5) as number)],
      [6, free()],
    ]), `/Size 7/Root 1 0 R/Info 5 0 R/Prev ${xref1Offset}`);
    const pdf = finish(Buffer.concat([mid, ...updateParts.map((p) => p.body), xref2]), xref2Offset);
    const r = extractPdfText(pdf);
    expect(r.xrefSections).toBe(2);
    expect(r.xrefFreeEntries).toBe(2); // 0 号 + 被删的 6 号
    expect(r.xrefMismatches).toBe(0);
    expect(r.text).toContain("new text");
    expect(r.text).not.toContain("old text");
    expect(r.pageCount).toBe(1);
    expect(r.title).toBe("New Title");
    expect(r.author).toBe("New");
  });

  test("xref stream with predictor and type2 compressed page", () => {
    const base = assemble([
      obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
      streamObj(4, "BT (stream xref) Tj ET"),
      obj(5, "<</Title(Stream Title)>>"),
      objStm(10, [[3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"]]),
    ]);
    const xrefOffset = base.buf.length;
    const entries = new Map<number, Entry>([
      [0, free()],
      [1, live(base.offsets.get(1) as number)],
      [2, live(base.offsets.get(2) as number)],
      [3, { type: 2, field2: 10, field3: 0 }],
      [4, live(base.offsets.get(4) as number)],
      [5, live(base.offsets.get(5) as number)],
      [10, live(base.offsets.get(10) as number)],
      [11, live(xrefOffset)],
    ]);
    const xrefObj = xrefStreamObj(11, entries, { predictor: true, dictExtra: "/Root 1 0 R/Info 5 0 R" });
    const r = extractPdfText(finish(Buffer.concat([base.buf, xrefObj.body]), xrefOffset));
    expect(r.xrefSections).toBe(1);
    expect(r.xrefMismatches).toBe(0);
    expect(r.objectStreams).toBe(1);
    expect(r.compressedObjects).toBe(1);
    expect(r.pageCount).toBe(1);
    expect(r.text).toContain("stream xref");
    expect(r.title).toBe("Stream Title");
  });

  test("hybrid file: /XRefStm supplement supplies compressed entries", () => {
    const base = assemble([
      obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
      streamObj(4, "BT (hybrid) Tj ET"),
      objStm(10, [[3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"]]),
    ]);
    const stmOffset = base.buf.length;
    const supplement = xrefStreamObj(11, new Map([
      [3, { type: 2, field2: 10, field3: 0 }],
      [10, live(base.offsets.get(10) as number)],
    ]));
    const withStm = Buffer.concat([base.buf, supplement.body]);
    const xrefOffset = withStm.length;
    const table = xrefTable(new Map([
      [0, free()],
      [1, live(base.offsets.get(1) as number)],
      [2, live(base.offsets.get(2) as number)],
      [4, live(base.offsets.get(4) as number)],
    ]), `/Size 12/Root 1 0 R/XRefStm ${stmOffset}`);
    const r = extractPdfText(finish(Buffer.concat([withStm, table]), xrefOffset));
    expect(r.xrefSections).toBe(2);
    expect(r.pageCount).toBe(1);
    expect(r.text).toContain("hybrid");
  });

  test("unregistered objects excluded; title only from trailer /Info", () => {
    const base = assemble([
      obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
      obj(3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"),
      streamObj(4, "BT (visible) Tj ET"),
      obj(5, "<</Title(Real Title)>>"),
      obj(7, "<</Title(Decoy Title)>>"),
      streamObj(8, "BT (ghost) Tj ET"),
      obj(9, "<</Type/Page>>"),
    ]);
    const xrefOffset = base.buf.length;
    const table = xrefTable(new Map([
      [0, free()],
      [1, live(base.offsets.get(1) as number)],
      [2, live(base.offsets.get(2) as number)],
      [3, live(base.offsets.get(3) as number)],
      [4, live(base.offsets.get(4) as number)],
      [5, live(base.offsets.get(5) as number)],
      [7, live(base.offsets.get(7) as number)],
    ]), "/Size 10/Root 1 0 R/Info 5 0 R");
    const r = extractPdfText(finish(Buffer.concat([base.buf, table]), xrefOffset));
    expect(r.text).toContain("visible");
    expect(r.text).not.toContain("ghost");
    expect(r.pageCount).toBe(1);
    expect(r.title).toBe("Real Title");
  });

  test("broken startxref falls back to scan with warning", () => {
    const base = assemble([
      obj(3, "<</Type/Page/Contents 4 0 R>>"),
      streamObj(4, "BT (fallback) Tj ET"),
    ]);
    const r = extractPdfText(finish(base.buf, 999999));
    expect(r.xrefSections).toBe(0);
    expect(r.text).toContain("fallback");
    expect(r.pageCount).toBe(1);
    expect(r.warnings.join(" ")).toContain("回退全文件扫描");
  });

  test("all xref entries mismatched falls back to scan with warning", () => {
    const base = assemble([
      obj(3, "<</Type/Page/Contents 4 0 R>>"),
      streamObj(4, "BT (still here) Tj ET"),
    ]);
    const xrefOffset = base.buf.length;
    const table = xrefTable(new Map([
      [3, live(12345)],
      [4, live(23456)],
    ]), "/Size 5/Root 3 0 R");
    const r = extractPdfText(finish(Buffer.concat([base.buf, table]), xrefOffset));
    expect(r.xrefSections).toBe(0);
    expect(r.xrefMismatches).toBe(2);
    expect(r.text).toContain("still here");
    expect(r.warnings.join(" ")).toContain("全部对不上");
  });

  test("no xref at all: legacy scan unchanged, counts zero", () => {
    const base = assemble([
      obj(3, "<</Type/Page/Contents 4 0 R>>"),
      streamObj(4, "BT (plain) Tj ET"),
    ]);
    const r = extractPdfText(Buffer.concat([base.buf, Buffer.from("%%EOF\n", "latin1")]));
    expect(r.xrefSections).toBe(0);
    expect(r.xrefEntries).toBe(0);
    expect(r.xrefFreeEntries).toBe(0);
    expect(r.xrefMismatches).toBe(0);
    expect(r.text).toContain("plain");
    expect(r.pageCount).toBe(1);
  });
});
