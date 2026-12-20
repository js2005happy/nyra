// 第 323 批守卫：PDF xref 被覆盖条目本身对不上逐条
// 定位（假 PDF）。322 批残余旧段被新段覆盖的同号
// 条目本身对不上不逐条定位；本批定位到所在段并标
// shadowedByOrder，段内重复子段先到者同列，free/
// 本身对得上/分组同差值可对上的不算，不计入
// xrefMismatches，inspect 展示。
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

function base(): { body: string; offsets: number[] } {
  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  for (const obj of OBJECTS) {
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

describe("batch323 pdf xref shadowed mismatch detail", () => {
  test("old bad entry shadowed by new good entry located", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const oldBad = offsets.map((o, i): [number, number, "n"] =>
      [i + 1, i === 4 ? 2 : o, "n"]);
    const mid = body + tableSection(
      [[0, 0, "f"], ...oldBad], "/Size 6/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection(
      [[5, offsets[4] as number, "n"]],
      `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[0]?.shadowedMismatchCount)
      .toBeUndefined();
    expect(r.xrefSectionDetails[1]?.mismatchCount).toBeUndefined();
    expect(r.xrefSectionDetails[1]?.shadowedMismatchCount).toBe(1);
    expect(r.xrefSectionDetails[1]?.shadowedMismatches).toEqual([{
      num: 5, type: 1, field2: 2, field3: 0,
      reason: "offset-no-object", shadowedByOrder: 1,
    }]);
    expect(r.text).toContain("page text");
  });

  test("old good entry shadowed by new bad entry not listed", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + fullTable(offsets);
    const newPos = mid.length;
    const update = tableSection(
      [[5, 2, "n"]], `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(1);
    expect(r.xrefSectionDetails[0]?.mismatchCount).toBe(1);
    expect(r.xrefSectionDetails[1]?.shadowedMismatchCount)
      .toBeUndefined();
    expect(r.xrefSectionDetails[1]?.shadowedMismatches)
      .toBeUndefined();
  });

  test("shadowed by free, wrong-object reason kept", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    // 旧段 6 偏移指向对象 5（号对不上）；新段把 6 标 free。
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [6, offsets[4] as number, "n"],
    ], "/Size 7/Root 1 0 R");
    const newPos = mid.length;
    const update = tableSection(
      [[6, 0, "f"]], `/Size 7/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[1]?.shadowedMismatches).toEqual([{
      num: 6, type: 1, field2: offsets[4] as number, field3: 0,
      reason: "offset-object-mismatch",
      foundNum: 5, foundGeneration: 0, shadowedByOrder: 1,
    }]);
  });

  test("within-section duplicate subsection first entry located",
    () => {
      const { body, offsets } = base();
      const xrefPos = body.length;
      const row = (offset: number): string =>
        `${String(offset).padStart(10, "0")} 00000 n \n`;
      // 同段两个子段都登记 5：先坏后好，后到者胜。
      const section = "xref\n0 6\n"
        + "0000000000 65535 f \n"
        + offsets.slice(0, 4).map(row).join("")
        + row(2)
        + `5 1\n${row(offsets[4] as number)}`
        + "trailer<</Size 6/Root 1 0 R>>\n";
      const r = extractPdfText(finish(body + section, xrefPos));
      expect(r.xrefMismatches).toBe(0);
      expect(r.xrefSectionDetails).toHaveLength(1);
      expect(r.xrefSectionDetails[0]?.shadowedMismatches).toEqual([{
        num: 5, type: 1, field2: 2, field3: 0,
        reason: "offset-no-object", shadowedByOrder: 1,
      }]);
      expect(r.text).toContain("page text");
    });

  test("old stream type2 bad entry shadowed by new table", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const rows: number[][] = [[0, 0, 0, 0, 0, 255, 255]];
    for (const o of offsets.slice(0, 4)) {
      rows.push([1, (o >>> 24) & 255, (o >>> 16) & 255,
        (o >>> 8) & 255, o & 255, 0, 0]);
    }
    rows.push([2, 0, 0, 0, 99, 0, 0]);
    rows.push([1, (oldPos >>> 24) & 255, (oldPos >>> 16) & 255,
      (oldPos >>> 8) & 255, oldPos & 255, 0, 0]);
    const data = Buffer.from(rows.flat());
    const streamObj =
      `6 0 obj<</Type/XRef/Size 7/W[1 4 2]/Root 1 0 R`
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
    expect(r.xrefSectionDetails[1]?.kind).toBe("stream");
    expect(r.xrefSectionDetails[1]?.shadowedMismatches).toEqual([{
      num: 5, type: 2, field2: 99, field3: 0,
      reason: "objstm-unavailable", shadowedByOrder: 1,
    }]);
  });

  test("group-delta shadowed entries are not mismatches", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    // 旧段 4、5 偏移同差 +3；新段 4、5 同样 +3 并经
    // 分组修复对上，旧段被覆盖者同差值可对上不算坏。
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
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[1]?.shadowedMismatchCount)
      .toBeUndefined();
    expect(r.text).toContain("page text");
  });

  test("shadowed list capped at 100, total kept", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const bad: Array<[number, number, "n"]> = [];
    for (let n = 10; n < 115; n++) bad.push([n, 2, "n"]);
    const mid = body + tableSection([
      [0, 0, "f"],
      ...offsets.map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      ...bad,
    ], "/Size 115/Root 1 0 R");
    const newPos = mid.length;
    const frees: Array<[number, number, "f"]> = [];
    for (let n = 10; n < 115; n++) frees.push([n, 0, "f"]);
    const update = tableSection(
      frees, `/Size 115/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[1]?.shadowedMismatchCount).toBe(105);
    expect(r.xrefSectionDetails[1]?.shadowedMismatches)
      .toHaveLength(100);
    expect(r.xrefSectionDetails[1]?.shadowedMismatches?.[99]?.num)
      .toBe(109);
    expect(r.warnings.some((w) => w.includes(
      "xref 第 2 段被覆盖条目对不上 105 个，清单只列前 100 个")))
      .toBe(true);
  });

  test("inspect shows shadowed mismatch with covering section",
    async () => {
      const { body, offsets } = base();
      const oldPos = body.length;
      const oldBad = offsets.map((o, i): [number, number, "n"] =>
        [i + 1, i === 4 ? 2 : o, "n"]);
      const mid = body + tableSection(
        [[0, 0, "f"], ...oldBad], "/Size 6/Root 1 0 R");
      const newPos = mid.length;
      const update = tableSection(
        [[5, offsets[4] as number, "n"]],
        `/Size 6/Root 1 0 R/Prev ${oldPos}`);
      const pdf = finish(mid + update, newPos);
      const dir = mkdtempSync(join(tmpdir(), "nyra-batch323-"));
      const path = join(dir, "shadowed.pdf");
      writeFileSync(path, pdf);
      const out = await inspectPdf(path);
      expect(out).toContain(
        "被覆盖对不上 1 个（#5 偏移 2 处无对象，被第 1 段覆盖）");
    });
});
