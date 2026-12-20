// 第 325 批守卫：PDF xref 被覆盖 free 条目逐条定位
// （假 PDF）。324 批残余被覆盖 free 只计数不逐条列；
// 本批逐条列对象号/field2/field3 与覆盖段，上限 100
// 超限明示，总数对照不变，不计入 xrefMismatches，
// inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";
const OBJECTS = [
  "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
  "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n",
  "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n",
  `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`,
  "5 0 obj<</Title(Sections)>>endobj\n",
];

function base(extra: string[] = []): { body: string; offsets: number[] } {
  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  for (const obj of [...OBJECTS, ...extra]) {
    offsets.push(body.length);
    body += obj;
  }
  return { body, offsets };
}

function tableSection(
  entries: Array<[number, number, "n" | "f"]>,
  trailer: string,
): string {
  let out = "xref\n";
  let i = 0;
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length
      && (sorted[j + 1] as [number, number, string])[0]
        === (sorted[j] as [number, number, string])[0] + 1) j++;
    out += `${(sorted[i] as [number, number, string])[0]} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) {
      const [, offset, kind] = sorted[k] as [number, number, string];
      out += `${String(offset).padStart(10, "0")} `
        + `${kind === "n" ? "00000" : "65535"} ${kind} \n`;
    }
    i = j + 1;
  }
  return `${out}trailer<<${trailer}>>\n`;
}

function fullTable(
  offsets: number[],
  trailer = "/Size 6/Root 1 0 R/Info 5 0 R",
): string {
  return tableSection([
    [0, 0, "f"],
    ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
  ], trailer);
}

function finish(body: string, xrefOffset: number): Buffer {
  return Buffer.from(
    `${body}startxref\n${xrefOffset}\n%%EOF\n`, "latin1");
}

describe("batch325 pdf xref shadowed free detail", () => {
  test("old free entry shadowed by new entry located", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [6, 7, "f"],
    ], "/Size 7/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection(
      [[6, 0, "f"]], `/Size 7/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[0]?.shadowedFrees).toBeUndefined();
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(1);
    expect(old?.shadowedFreeCount).toBe(1);
    expect(old?.shadowedFrees).toEqual([{
      num: 6, type: 0, field2: 7, field3: 65535,
      shadowedByOrder: 1,
    }]);
    expect(old?.shadowedMatchCount).toBeUndefined();
    expect(old?.shadowedMismatchCount).toBeUndefined();
    expect(r.text).toContain("page text");
  });

  test("total reconciles with free detail listed", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [6, 2, "n"],
      [7, 8, "f"],
    ], "/Size 8/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection([
      [5, offsets[4] as number, "n"],
      [6, 0, "f"],
      [7, 0, "f"],
    ], `/Size 8/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(3);
    expect(old?.shadowedFreeCount).toBe(1);
    expect(old?.shadowedFrees?.map((m) => m.num)).toEqual([7]);
    expect(old?.shadowedMatchCount).toBe(1);
    expect(old?.shadowedMismatchCount).toBe(1);
  });

  test("multiple shadowed frees listed in object order", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [8, 0, "f"],
      [6, 7, "f"],
      [7, 8, "f"],
    ], "/Size 9/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection([
      [6, 0, "f"], [7, 0, "f"], [8, 0, "f"],
    ], `/Size 9/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedFreeCount).toBe(3);
    expect(old?.shadowedFrees?.map((m) => [m.num, m.field2]))
      .toEqual([[6, 7], [7, 8], [8, 0]]);
  });

  test("old stream type0 entry shadowed by new table", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const rows: number[][] = [[0, 0, 0, 0, 0, 255, 255]];
    for (const o of offsets.slice(0, 4)) {
      rows.push([1, (o >>> 24) & 255, (o >>> 16) & 255,
        (o >>> 8) & 255, o & 255, 0, 0]);
    }
    rows.push([0, 0, 0, 0, 9, 0, 3]);
    rows.push([1, (oldPos >>> 24) & 255, (oldPos >>> 16) & 255,
      (oldPos >>> 8) & 255, oldPos & 255, 0, 0]);
    const data = Buffer.from(rows.flat());
    const streamObj =
      "6 0 obj<</Type/XRef/Size 7/W[1 4 2]/Root 1 0 R"
      + `/Length ${data.length}>>stream\n`
      + data.toString("latin1")
      + "\nendstream endobj\n";
    const mid = body + streamObj;
    const newPos = mid.length;
    const update = tableSection(
      [[5, offsets[4] as number, "n"]],
      `/Size 7/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    const old = r.xrefSectionDetails[1];
    expect(old?.kind).toBe("stream");
    expect(old?.shadowedFrees).toEqual([{
      num: 5, type: 0, field2: 9, field3: 3,
      shadowedByOrder: 1,
    }]);
  });

  test("within-section duplicate free first entry located", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const row = (offset: number): string =>
      `${String(offset).padStart(10, "0")} 00000 n \n`;
    const section = "xref\n5 1\n"
      + "0000000009 65535 f \n"
      + "0 6\n"
      + "0000000000 65535 f \n"
      + offsets.map(row).join("")
      + "trailer<</Size 6/Root 1 0 R>>\n";
    const r = extractPdfText(finish(body + section, xrefPos));
    expect(r.xrefMismatches).toBe(0);
    const only = r.xrefSectionDetails[0];
    expect(only?.shadowedCount).toBe(1);
    expect(only?.shadowedFrees).toEqual([{
      num: 5, type: 0, field2: 9, field3: 65535,
      shadowedByOrder: 1,
    }]);
  });

  test("shadowed free list capped at 100, total kept", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const frees: Array<[number, number, "f"]> = [];
    for (let n = 10; n < 115; n++) frees.push([n, 0, "f"]);
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      ...frees,
    ], "/Size 115/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection(
      frees, `/Size 115/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(105);
    expect(old?.shadowedFreeCount).toBe(105);
    expect(old?.shadowedFrees).toHaveLength(100);
    expect(old?.shadowedFrees?.[99]?.num).toBe(109);
    expect(r.warnings.some((w) => w.includes(
      "xref 第 2 段被覆盖 free 条目 105 个，清单只列前 100 个")))
      .toBe(true);
  });

  test("no shadowed free leaves fields absent", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const r = extractPdfText(finish(body + fullTable(offsets), xrefPos));
    const only = r.xrefSectionDetails[0];
    expect(only?.shadowedCount).toBeUndefined();
    expect(only?.shadowedFreeCount).toBeUndefined();
    expect(only?.shadowedFrees).toBeUndefined();
  });

  test("inspect shows shadowed free detail", async () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [6, 7, "f"],
    ], "/Size 7/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection(
      [[6, 0, "f"]], `/Size 7/Root 1 0 R/Prev ${oldPos}`);
    const pdf = finish(mid + update, newPos);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch325-"));
    const path = join(dir, "shadowed-free.pdf");
    writeFileSync(path, pdf);
    const out = await inspectPdf(path);
    expect(out).toContain(
      "被覆盖共 1 个（free 1 个"
      + "（#6 free 下一号 7 代 65535，被第 1 段覆盖）"
      + "，对得上 0 个，对不上 0 个）");
  });
});
