// 第 321 批守卫：PDF xref 逐段清单（假 PDF）。此前只有
// 段数/条目总数，看不到每段表/流/补充段、子段区间、
// 条目分类与 trailer 对照，段读不出无从定位；本批
// xrefSectionDetails 只列不修复，inspect 展示。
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

/** 对象 1..5 + 调用方拼 xref 段，返回正文与各对象偏移。 */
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

describe("batch321 pdf xref section details", () => {
  test("single table section detail", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const r = extractPdfText(finish(body + fullTable(offsets), xrefPos));
    expect(r.xrefSectionDetails).toEqual([{
      order: 1, offset: xrefPos, kind: "table",
      entryCount: 6, freeEntries: 1, inUseEntries: 5,
      compressedEntries: 0, subsectionCount: 1,
      subsections: [{ first: 0, count: 6 }],
      trailerSize: 6, rootObjectNum: 1, infoObjectNum: 5,
    }]);
    expect(r.text).toContain("page text");
  });

  test("prev chain lists newest first with prev offset", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + fullTable(offsets);
    const newPos = mid.length;
    const update = tableSection(
      [[5, offsets[4] as number, "n"], [6, 0, "f"]],
      `/Size 7/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefSections).toBe(2);
    expect(r.xrefSectionDetails.map((s) => s.order)).toEqual([1, 2]);
    expect(r.xrefSectionDetails[0]).toMatchObject({
      offset: newPos, kind: "table", entryCount: 2,
      freeEntries: 1, inUseEntries: 1, prevOffset: oldPos,
      trailerSize: 7, subsections: [{ first: 5, count: 2 }],
    });
    expect(r.xrefSectionDetails[1]).toMatchObject({
      offset: oldPos, entryCount: 6, infoObjectNum: 5,
    });
    expect(r.xrefSectionDetails[1]?.prevOffset).toBeUndefined();
  });

  test("xref stream section with widths and compressed entry", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    // W=[1 4 2]，Index 缺省 0..6：0 free、1..4 在用、
    // 5 压缩（ObjStm 不存在，对不上明示）、6 流自身在用。
    const rows: number[][] = [[0, 0, 0, 0, 0, 255, 255]];
    for (const o of offsets.slice(0, 4)) {
      rows.push([1, (o >>> 24) & 255, (o >>> 16) & 255,
        (o >>> 8) & 255, o & 255, 0, 0]);
    }
    rows.push([2, 0, 0, 0, 99, 0, 0]);
    rows.push([1, (xrefPos >>> 24) & 255, (xrefPos >>> 16) & 255,
      (xrefPos >>> 8) & 255, xrefPos & 255, 0, 0]);
    const data = Buffer.from(rows.flat());
    const streamObj = Buffer.concat([
      Buffer.from(
        `6 0 obj<</Type/XRef/Size 7/W[1 4 2]/Root 1 0 R`
        + `/Length ${data.length}>>stream\n`, "latin1"),
      data,
      Buffer.from("\nendstream endobj\n", "latin1"),
    ]);
    const pdf = Buffer.concat([
      Buffer.from(body, "latin1"), streamObj,
      Buffer.from(`startxref\n${xrefPos}\n%%EOF\n`, "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.xrefSectionDetails).toEqual([{
      order: 1, offset: xrefPos, kind: "stream", objectNum: 6,
      entryCount: 7, freeEntries: 1, inUseEntries: 5,
      compressedEntries: 1, subsectionCount: 1,
      subsections: [{ first: 0, count: 7 }],
      widths: [1, 4, 2], trailerSize: 7, rootObjectNum: 1,
      // 第 322 批：对不上条目逐条定位到段。
      mismatchCount: 1,
      mismatches: [{
        num: 5, type: 2, field2: 99, field3: 0,
        reason: "objstm-unavailable",
      }],
    }]);
    expect(r.xrefMismatches).toBe(1);
  });

  test("hybrid supplement section marked", () => {
    const { body, offsets } = base();
    const stmPos = body.length;
    const supplement = tableSection(
      [[5, offsets[4] as number, "n"]], "/Size 6");
    const mid = body + supplement;
    const xrefPos = mid.length;
    const main = tableSection([
      [0, 0, "f"],
      ...offsets.slice(0, 4)
        .map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
    ], `/Size 6/Root 1 0 R/XRefStm ${stmPos}`);
    const r = extractPdfText(finish(mid + main, xrefPos));
    expect(r.xrefSections).toBe(2);
    expect(r.xrefSectionDetails[0]).toMatchObject({
      order: 1, offset: xrefPos, entryCount: 5,
      xrefStmOffset: stmPos,
    });
    expect(r.xrefSectionDetails[0]?.supplement).toBeUndefined();
    expect(r.xrefSectionDetails[1]).toMatchObject({
      order: 2, offset: stmPos, supplement: true, entryCount: 1,
      subsections: [{ first: 5, count: 1 }],
    });
    expect(r.text).toContain("page text");
  });

  test("unreadable first section placeholder, scan fallback", () => {
    const { body } = base();
    const r = extractPdfText(finish(body, 9));
    expect(r.xrefSections).toBe(0);
    expect(r.xrefSectionDetails).toEqual([{
      order: 1, offset: 9, kind: "unreadable",
      entryCount: 0, freeEntries: 0, inUseEntries: 0,
      compressedEntries: 0, subsectionCount: 0, subsections: [],
    }]);
    expect(r.warnings.some((w) =>
      w.includes("startxref 指向的 xref 段未能解析"))).toBe(true);
    expect(r.text).toContain("page text");
    // 无 startxref：清单为空，不冒充有段。
    const bare = extractPdfText(Buffer.from(`${body}%%EOF\n`, "latin1"));
    expect(bare.xrefSectionDetails).toEqual([]);
  });

  test("unreadable old section placeholder located", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const section = fullTable(
      offsets, "/Size 6/Root 1 0 R/Prev 9");
    const r = extractPdfText(finish(body + section, xrefPos));
    expect(r.xrefSections).toBe(1);
    expect(r.xrefSectionDetails).toHaveLength(2);
    expect(r.xrefSectionDetails[1]).toMatchObject({
      order: 2, offset: 9, kind: "unreadable", entryCount: 0,
    });
    expect(r.warnings.some((w) =>
      w.includes("xref 链旧段未能解析"))).toBe(true);
    expect(r.text).toContain("page text");
  });

  test("subsection list capped at 100, total kept", () => {
    const { body } = base();
    let section = "xref\n";
    for (let n = 0; n < 105; n++) {
      section += `${n} 1\n0000000000 65535 f \n`;
    }
    section += "trailer<</Size 105/Root 1 0 R>>\n";
    const xrefPos = body.length;
    const r = extractPdfText(finish(body + section, xrefPos));
    const detail = r.xrefSectionDetails[0];
    expect(detail?.subsectionCount).toBe(105);
    expect(detail?.subsections).toHaveLength(100);
    expect(detail?.subsections[99]).toEqual({ first: 99, count: 1 });
    expect(detail?.entryCount).toBe(105);
    expect(detail?.freeEntries).toBe(105);
    expect(r.warnings.some((w) => w.includes(
      "xref 第 1 段子段 105 个，清单只列前 100 个"))).toBe(true);
  });

  test("shift repair lists declared offset, inspect shows sections",
    async () => {
      const { body, offsets } = base();
      const xrefPos = body.length;
      const pdf = Buffer.concat([
        Buffer.from("JUNK\n", "latin1"),
        finish(body + fullTable(offsets), xrefPos),
      ]);
      const r = extractPdfText(pdf);
      expect(r.xrefOffsetShift).toBe(5);
      expect(r.xrefSectionDetails[0]).toMatchObject({
        offset: xrefPos + 5, declaredOffset: xrefPos, kind: "table",
      });
      const dir = mkdtempSync(join(tmpdir(), "nyra-batch321-"));
      const path = join(dir, "sections.pdf");
      writeFileSync(path, pdf);
      const out = await inspectPdf(path);
      expect(out).toContain(
        `- xref 第 1 段：表，偏移 ${xrefPos + 5}`
        + `（声明 ${xrefPos}，平移修复），条目 6`
        + `（free 1，在用 5，压缩 0），子段 1 个（0+6）`
        + `，Size 6，Root #1，Info #5（只列不修复）`);
    });
});
