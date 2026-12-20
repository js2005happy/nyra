// 第 212 批守卫：pdfText xref 非整体错位分组修复（假 PDF）。
// 覆盖：中间插入字节后段错位同差值整组修复、单条错位不猜、
// 各差不同不猜、多出现（被取代旧版嫌疑）不猜、free 不复活、
// ObjStm 本体修复后 type2 压缩对象随之定位。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

interface Part { num: number; body: Buffer }

function obj(num: number, body: string): Part {
  return { num, body: Buffer.from(`${num} 0 obj${body}endobj\n`, "latin1") };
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

function assemble(parts: Part[]): { buf: Buffer; offsets: Map<number, number> } {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets = new Map<number, number>();
  let pos = chunks[0]?.length ?? 0;
  for (const p of parts) {
    if (!offsets.has(p.num)) offsets.set(p.num, pos);
    chunks.push(p.body);
    pos += p.body.length;
  }
  return { buf: Buffer.concat(chunks), offsets };
}

type Entry = { type: 0 | 1 | 2; field2: number; field3: number };
const live = (offset: number): Entry => ({ type: 1, field2: offset, field3: 0 });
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

/** xref 流对象（W=[1 4 2]），供 type2 条目用。 */
function xrefStreamObj(num: number, entries: Map<number, Entry>, dictExtra: string): Part {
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
      Buffer.from(`${num} 0 obj<</Type/XRef/Size ${size}/W[1 4 2]/Length ${data.length}/Filter/FlateDecode${dictExtra}>>stream\n`, "latin1"),
      data,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]),
  };
}

/** 1/2/3 偏移正确作锚点，4（内容流）/5（Info）登记偏移由
 *  stale 给出差值（登记 = 实际 - stale）。 */
function piecewisePdf(stale4: number, stale5: number, extra: Part[] = []): Buffer {
  const base = assemble([
    obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
    obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
    obj(3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"),
    streamObj(4, "BT (piecewise) Tj ET"),
    obj(5, "<</Title(Piecewise Title)>>"),
    ...extra,
  ]);
  const xrefOffset = base.buf.length;
  const table = xrefTable(new Map([
    [0, free()],
    [1, live(base.offsets.get(1) as number)],
    [2, live(base.offsets.get(2) as number)],
    [3, live(base.offsets.get(3) as number)],
    [4, live((base.offsets.get(4) as number) - stale4)],
    [5, live((base.offsets.get(5) as number) - stale5)],
  ]), "/Size 6/Root 1 0 R/Info 5 0 R");
  return finish(Buffer.concat([base.buf, table]), xrefOffset);
}

describe("batch212 pdf xref piecewise offset repair", () => {
  test("same-delta stale entries after an insertion point recover as a group", () => {
    const r = extractPdfText(piecewisePdf(30, 30));
    expect(r.xrefRecoveredEntries).toBe(2);
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefOffsetShift).toBe(0);
    expect(r.text).toContain("piecewise");
    expect(r.title).toBe("Piecewise Title");
    expect(r.warnings.join(" ")).toContain("同差值分组修复");
  });

  test("a single stale entry has no corroboration and is not guessed", () => {
    const r = extractPdfText(piecewisePdf(30, 0));
    expect(r.xrefRecoveredEntries).toBe(0);
    expect(r.xrefMismatches).toBe(1);
    expect(r.text).not.toContain("piecewise");
    expect(r.title).toBe("Piecewise Title");
  });

  test("stale entries with different deltas are not guessed", () => {
    const r = extractPdfText(piecewisePdf(30, 45));
    expect(r.xrefRecoveredEntries).toBe(0);
    expect(r.xrefMismatches).toBe(2);
    expect(r.text).not.toContain("piecewise");
  });

  test("an object occurring twice is ambiguous and blocks its group", () => {
    // 4 号出现两次（旧版嫌疑），同差值的 5 号也失去佐证。
    const r = extractPdfText(piecewisePdf(30, 30, [streamObj(4, "BT (old copy) Tj ET")]));
    expect(r.xrefRecoveredEntries).toBe(0);
    expect(r.xrefMismatches).toBe(2);
    expect(r.text).not.toContain("piecewise");
    expect(r.text).not.toContain("old copy");
  });

  test("free entries stay deleted while stale neighbours recover", () => {
    const base = assemble([
      obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
      obj(3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"),
      streamObj(4, "BT (kept) Tj ET"),
      obj(5, "<</Title(Kept Title)>>"),
      streamObj(6, "BT (ghost) Tj ET"),
    ]);
    const xrefOffset = base.buf.length;
    const table = xrefTable(new Map([
      [0, free()],
      [1, live(base.offsets.get(1) as number)],
      [2, live(base.offsets.get(2) as number)],
      [3, live(base.offsets.get(3) as number)],
      [4, live((base.offsets.get(4) as number) - 30)],
      [5, live((base.offsets.get(5) as number) - 30)],
      [6, free()],
    ]), "/Size 7/Root 1 0 R/Info 5 0 R");
    const r = extractPdfText(finish(Buffer.concat([base.buf, table]), xrefOffset));
    expect(r.xrefRecoveredEntries).toBe(2);
    expect(r.text).toContain("kept");
    expect(r.text).not.toContain("ghost");
  });

  test("type2 compressed object follows its recovered ObjStm", () => {
    const base = assemble([
      obj(1, "<</Type/Catalog/Pages 2 0 R>>"),
      obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"),
      streamObj(4, "BT (compressed page) Tj ET"),
      obj(5, "<</Title(Stm Title)>>"),
      objStm(10, [[3, "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>"]]),
    ]);
    const xrefOffset = base.buf.length;
    const entries = new Map<number, Entry>([
      [0, free()],
      [1, live(base.offsets.get(1) as number)],
      [2, live(base.offsets.get(2) as number)],
      [3, { type: 2, field2: 10, field3: 0 }],
      [4, live(base.offsets.get(4) as number)],
      // 5 与 ObjStm 10 同差值错位，整组修复后 type2 页随之定位。
      [5, live((base.offsets.get(5) as number) - 30)],
      [10, live((base.offsets.get(10) as number) - 30)],
      [11, live(xrefOffset)],
    ]);
    const xrefObj = xrefStreamObj(11, entries, "/Root 1 0 R/Info 5 0 R");
    const r = extractPdfText(finish(Buffer.concat([base.buf, xrefObj.body]), xrefOffset));
    expect(r.xrefRecoveredEntries).toBe(3); // 5、10 与 type2 的 3
    expect(r.xrefMismatches).toBe(0);
    expect(r.pageCount).toBe(1);
    expect(r.text).toContain("compressed page");
    expect(r.title).toBe("Stm Title");
  });
});
