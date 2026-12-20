// 第 194 批守卫：pdfText xref 偏移整体平移修复（本地构造假 PDF）。
// 覆盖：文件加前缀后 startxref+条目整体错位修复（增量 free 删除
// 仍生效）、段位置对但条目偏移整体错位投票修复、xref 流 +
// type2 ObjStm 平移、负平移（偏移整体偏大）、佐证不足（只对上
// 一条/候选互相矛盾）不猜维持回退扫描。不假装 OCR 已通。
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

function xrefStreamObj(num: number, entries: Map<number, Entry>): Part {
  const nums = [...entries.keys()].sort((a, b) => a - b);
  const size = (nums[nums.length - 1] ?? 0) + 1;
  const rows: number[][] = [];
  for (let n = 0; n < size; n++) {
    const e = entries.get(n) ?? free();
    rows.push([e.type, (e.field2 >>> 24) & 255, (e.field2 >>> 16) & 255, (e.field2 >>> 8) & 255, e.field2 & 255, (e.field3 >> 8) & 255, e.field3 & 255]);
  }
  const data = deflateSync(Buffer.from(rows.flat()));
  return {
    num,
    body: Buffer.concat([
      Buffer.from(`${num} 0 obj<</Type/XRef/Size ${size}/W[1 4 2]/Length ${data.length}/Filter/FlateDecode>>stream\n`, "latin1"),
      data,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]),
  };
}

describe("batch194 pdf xref offset shift repair", () => {
  test("prepended junk: startxref and entries shift together, free deletion still honored", () => {
    const base = assemble([
      obj(1, "<</Type/Page>>"),
      streamObj(2, "BT (OLD) Tj ET"),
      obj(3, "<</Title(Shifted)>>"),
      streamObj(4, "BT (DELETED) Tj ET"),
    ]);
    const xref1Pos = base.buf.length;
    const xref1 = xrefTable(new Map([
      [1, live(base.offsets.get(1) as number)],
      [2, live(base.offsets.get(2) as number)],
      [3, live(base.offsets.get(3) as number)],
      [4, live(base.offsets.get(4) as number)],
    ]), "/Info 3 0 R");
    const inc = assemble([streamObj(2, "BT (NEW) Tj ET")]);
    // 增量段对象偏移相对 base+xref1 之后（assemble 自带文件头，扣掉）。
    const incObjPos = xref1Pos + xref1.length + ((inc.offsets.get(2) as number) - "%PDF-1.7\n".length);
    const incBody = inc.buf.subarray("%PDF-1.7\n".length);
    const xref2Pos = xref1Pos + xref1.length + incBody.length;
    const xref2 = xrefTable(new Map([
      [2, live(incObjPos)],
      [4, free()],
    ]), `/Prev ${xref1Pos}/Info 3 0 R`);
    const pdf = finish(Buffer.concat([base.buf, xref1, incBody, xref2]), xref2Pos);
    const junk = Buffer.from("JUNK-PREFIX-0123456789-0123456789\n", "latin1");
    const r = extractPdfText(Buffer.concat([junk, pdf]));
    expect(r.xrefOffsetShift).toBe(junk.length);
    expect(r.xrefSections).toBe(2);
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefFreeEntries).toBe(1);
    expect(r.text).toContain("NEW");
    expect(r.text).not.toContain("OLD");
    expect(r.text).not.toContain("DELETED");
    expect(r.title).toBe("Shifted");
    expect(r.warnings.some((w) => w.includes("整体平移"))).toBe(true);
  });

  test("entry offsets shifted but section position correct: vote repair", () => {
    const base = assemble([
      obj(9, `<</Filler(${"x".repeat(80)})>>`),
      obj(1, "<</Type/Page>>"),
      streamObj(2, "BT (HELLO) Tj ET"),
      obj(3, "<</Title(Voted)>>"),
      streamObj(4, "BT (GONE) Tj ET"),
    ]);
    const entries = new Map<number, Entry>([
      [1, live((base.offsets.get(1) as number) - 50)],
      [2, live((base.offsets.get(2) as number) - 50)],
      [3, live((base.offsets.get(3) as number) - 50)],
      [4, free()],
    ]);
    const pdf = finish(
      Buffer.concat([base.buf, xrefTable(entries, "/Info 3 0 R")]),
      base.buf.length,
    );
    const r = extractPdfText(pdf);
    expect(r.xrefOffsetShift).toBe(50);
    expect(r.xrefSections).toBe(1);
    expect(r.xrefMismatches).toBe(0);
    expect(r.text).toContain("HELLO");
    expect(r.text).not.toContain("GONE");
    expect(r.title).toBe("Voted");
  });

  test("xref stream with ObjStm type2 entries under prepended junk", () => {
    const stm = objStm(5, [[1, "<</Type/Page>>"], [3, "<</Title(Compressed)>>"]]);
    const base = assemble([streamObj(2, "BT (STREAM) Tj ET"), stm]);
    // xref 流对象自身偏移要等拼完才知道，先占位再回填条目。
    const entries = new Map<number, Entry>([
      [1, { type: 2, field2: 5, field3: 0 }],
      [2, live(base.offsets.get(2) as number)],
      [3, { type: 2, field2: 5, field3: 1 }],
      [5, live(base.offsets.get(5) as number)],
      [6, live(base.buf.length)],
    ]);
    const xrefObj = xrefStreamObj(6, entries);
    const pdf = finish(Buffer.concat([base.buf, xrefObj.body]), base.buf.length);
    const junk = Buffer.from("PREFIX!\n", "latin1");
    const r = extractPdfText(Buffer.concat([junk, pdf]));
    expect(r.xrefOffsetShift).toBe(junk.length);
    expect(r.xrefSections).toBe(1);
    expect(r.xrefMismatches).toBe(0);
    expect(r.text).toContain("STREAM");
    expect(r.pageCount).toBe(1);
    expect(r.title).toBe("Compressed");
  });

  test("negative shift: offsets uniformly too large", () => {
    const base = assemble([
      obj(1, "<</Type/Page>>"),
      streamObj(2, "BT (NEG) Tj ET"),
      obj(3, "<</Title(Negative)>>"),
    ]);
    const entries = new Map<number, Entry>([
      [1, live((base.offsets.get(1) as number) + 20)],
      [2, live((base.offsets.get(2) as number) + 20)],
      [3, live((base.offsets.get(3) as number) + 20)],
    ]);
    const pdf = finish(
      Buffer.concat([base.buf, xrefTable(entries, "/Info 3 0 R")]),
      base.buf.length + 20,
    );
    const r = extractPdfText(pdf);
    expect(r.xrefOffsetShift).toBe(-20);
    expect(r.xrefMismatches).toBe(0);
    expect(r.text).toContain("NEG");
    expect(r.title).toBe("Negative");
  });

  test("single corroborating entry is not enough: falls back to scan", () => {
    const base = assemble([
      obj(1, "<</Type/Page>>"),
      streamObj(2, "BT (SCAN) Tj ET"),
      obj(3, "<</Title(Scan)>>"),
    ]);
    const entries = new Map<number, Entry>([
      [1, live(base.offsets.get(1) as number)],
      [2, live((base.offsets.get(2) as number) + 9999)],
      [3, live((base.offsets.get(3) as number) + 8888)],
    ]);
    const pdf = finish(
      Buffer.concat([base.buf, xrefTable(entries, "/Info 3 0 R")]),
      base.buf.length,
    );
    const junk = Buffer.from("JUNKJUNKJUNK\n", "latin1");
    const r = extractPdfText(Buffer.concat([junk, pdf]));
    // 平移后只有 1/3 条目对上，佐证不足不猜，回退全文件扫描。
    expect(r.xrefOffsetShift).toBe(0);
    expect(r.xrefSections).toBe(0);
    expect(r.text).toContain("SCAN");
    expect(r.warnings.some((w) => w.includes("回退全文件扫描"))).toBe(true);
  });

  test("contradictory entry votes do not repair", () => {
    const base = assemble([
      obj(1, "<</Type/Page>>"),
      streamObj(2, "BT (VOTE) Tj ET"),
      obj(3, "<</Title(Vote)>>"),
    ]);
    const entries = new Map<number, Entry>([
      [1, live((base.offsets.get(1) as number) - 5)],
      [2, live(99999)],
      [3, live(88888)],
    ]);
    const pdf = finish(
      Buffer.concat([base.buf, xrefTable(entries, "/Info 3 0 R")]),
      base.buf.length,
    );
    const r = extractPdfText(pdf);
    expect(r.xrefOffsetShift).toBe(0);
    expect(r.xrefSections).toBe(0);
    expect(r.text).toContain("VOTE");
    expect(r.warnings.some((w) => w.includes("全部对不上"))).toBe(true);
  });
});
