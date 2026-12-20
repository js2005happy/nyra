// 第 324 批守卫：PDF xref 被覆盖条目本身对得上逐条
// 定位（假 PDF）。323 批残余被覆盖条目本身对得上者
// 不逐条列、只列对不上者，被覆盖总数无从对照；本批
// 对得上者逐条列并标对上方式（exact/group-shift/
// objstm），每段带被覆盖总数与 free 数，总数 =
// free + 对得上 + 对不上，不计入 xrefMismatches，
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

describe("batch324 pdf xref shadowed match detail", () => {
  test("old good entry shadowed by new good entry located", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + fullTable(offsets);
    const newPos = mid.length;
    const update = tableSection(
      [[5, offsets[4] as number, "n"]],
      `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[0]?.shadowedCount).toBeUndefined();
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(1);
    expect(old?.shadowedFreeCount).toBeUndefined();
    expect(old?.shadowedMismatchCount).toBeUndefined();
    expect(old?.shadowedMatchCount).toBe(1);
    expect(old?.shadowedMatches).toEqual([{
      num: 5, type: 1, field2: offsets[4] as number, field3: 0,
      match: "exact", shadowedByOrder: 1,
    }]);
    expect(r.text).toContain("page text");
  });

  test("total reconciles free plus match plus mismatch", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    // 旧段：5 对得上、6 偏移坏、7 free；新段三者全覆盖。
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [6, 2, "n"],
      [7, 0, "f"],
    ], "/Size 8/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection([
      [5, offsets[4] as number, "n"],
      [6, 0, "f"],
      [7, 0, "f"],
    ], `/Size 8/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(3);
    expect(old?.shadowedFreeCount).toBe(1);
    expect(old?.shadowedMatchCount).toBe(1);
    expect(old?.shadowedMismatchCount).toBe(1);
    expect(old?.shadowedMatches?.[0]?.num).toBe(5);
    expect(old?.shadowedMismatches?.[0]?.num).toBe(6);
  });

  test("group-shift shadowed entries listed as group-shift", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const shifted = offsets.map((o, i): [number, number, "n"] =>
      [i + 1, i >= 3 ? o + 3 : o, "n"]);
    const mid = body + tableSection(
      [[0, 0, "f"], ...shifted], "/Size 6/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection([
      [4, (offsets[3] as number) + 3, "n"],
      [5, (offsets[4] as number) + 3, "n"],
    ], `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefRecoveredEntries).toBe(2);
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(2);
    expect(old?.shadowedMatchCount).toBe(2);
    expect(old?.shadowedMatches?.map((m) => [m.num, m.match]))
      .toEqual([[4, "group-shift"], [5, "group-shift"]]);
    expect(old?.shadowedMismatchCount).toBeUndefined();
  });

  test("old stream type2 good entry shadowed by new table", () => {
    const stmBody = "<</Title(Sections)>>";
    const header = "5 0 ";
    const stmData = header + stmBody;
    const stmObj = "6 0 obj<</Type/ObjStm/N 1"
      + `/First ${header.length}/Length ${stmData.length}>>stream\n`
      + `${stmData}\nendstream endobj\n`;
    const { body, offsets } = base([stmObj]);
    const oldPos = body.length;
    const rows: number[][] = [[0, 0, 0, 0, 0, 255, 255]];
    for (const o of offsets.slice(0, 4)) {
      rows.push([1, (o >>> 24) & 255, (o >>> 16) & 255,
        (o >>> 8) & 255, o & 255, 0, 0]);
    }
    rows.push([2, 0, 0, 0, 6, 0, 0]);
    const stmOffset = offsets[5] as number;
    rows.push([1, (stmOffset >>> 24) & 255, (stmOffset >>> 16) & 255,
      (stmOffset >>> 8) & 255, stmOffset & 255, 0, 0]);
    rows.push([1, (oldPos >>> 24) & 255, (oldPos >>> 16) & 255,
      (oldPos >>> 8) & 255, oldPos & 255, 0, 0]);
    const data = Buffer.from(rows.flat());
    const streamObj =
      "7 0 obj<</Type/XRef/Size 8/W[1 4 2]/Root 1 0 R"
      + `/Length ${data.length}>>stream\n`
      + data.toString("latin1")
      + "\nendstream endobj\n";
    const mid = body + streamObj;
    const newPos = mid.length;
    const update = tableSection(
      [[5, offsets[4] as number, "n"]],
      `/Size 8/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    const old = r.xrefSectionDetails[1];
    expect(old?.kind).toBe("stream");
    expect(old?.shadowedCount).toBe(1);
    expect(old?.shadowedMatches).toEqual([{
      num: 5, type: 2, field2: 6, field3: 0,
      match: "objstm", shadowedByOrder: 1,
    }]);
  });

  test("within-section duplicate good first entry located", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const row = (offset: number): string =>
      `${String(offset).padStart(10, "0")} 00000 n \n`;
    const section = "xref\n0 6\n"
      + "0000000000 65535 f \n"
      + offsets.map(row).join("")
      + `5 1\n${row(offsets[4] as number)}`
      + "trailer<</Size 6/Root 1 0 R>>\n";
    const r = extractPdfText(finish(body + section, xrefPos));
    expect(r.xrefMismatches).toBe(0);
    const only = r.xrefSectionDetails[0];
    expect(only?.shadowedCount).toBe(1);
    expect(only?.shadowedMatches).toEqual([{
      num: 5, type: 1, field2: offsets[4] as number, field3: 0,
      match: "exact", shadowedByOrder: 1,
    }]);
  });

  test("shadowed match list capped at 100, total kept", () => {
    const extra: string[] = [];
    for (let n = 10; n < 115; n++) extra.push(`${n} 0 obj<<>>endobj\n`);
    const { body, offsets } = base(extra);
    const oldPos = body.length;
    const good: Array<[number, number, "n"]> = [];
    for (let n = 10; n < 115; n++) {
      good.push([n, offsets[5 + (n - 10)] as number, "n"]);
    }
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.slice(0, 5)
        .map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      ...good,
    ], "/Size 115/Root 1 0 R");
    const newPos = mid.length;
    const frees: Array<[number, number, "f"]> = [];
    for (let n = 10; n < 115; n++) frees.push([n, 0, "f"]);
    const update = tableSection(
      frees, `/Size 115/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    const old = r.xrefSectionDetails[1];
    expect(old?.shadowedCount).toBe(105);
    expect(old?.shadowedMatchCount).toBe(105);
    expect(old?.shadowedMatches).toHaveLength(100);
    expect(old?.shadowedMatches?.[99]?.num).toBe(109);
    expect(r.warnings.some((w) => w.includes(
      "xref 第 2 段被覆盖条目对得上 105 个，清单只列前 100 个")))
      .toBe(true);
  });

  test("no shadowed entries leaves fields absent", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const r = extractPdfText(finish(body + fullTable(offsets), xrefPos));
    expect(r.xrefSectionDetails).toHaveLength(1);
    const only = r.xrefSectionDetails[0];
    expect(only?.shadowedCount).toBeUndefined();
    expect(only?.shadowedFreeCount).toBeUndefined();
    expect(only?.shadowedMatchCount).toBeUndefined();
    expect(only?.shadowedMatches).toBeUndefined();
    expect(only?.shadowedMismatchCount).toBeUndefined();
  });

  test("inspect shows shadowed total with match detail", async () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + fullTable(offsets);
    const newPos = mid.length;
    const update = tableSection(
      [[5, offsets[4] as number, "n"]],
      `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const pdf = finish(mid + update, newPos);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch324-"));
    const path = join(dir, "shadowed-match.pdf");
    writeFileSync(path, pdf);
    const out = await inspectPdf(path);
    expect(out).toContain(
      `被覆盖共 1 个（free 0 个，对得上 1 个`
      + `（#5 偏移 ${offsets[4]} 对上，被第 1 段覆盖），对不上 0 个）`);
  });
});
