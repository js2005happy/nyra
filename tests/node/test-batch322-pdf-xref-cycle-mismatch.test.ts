// 第 322 批守卫：PDF xref 成环/段数超上限占位与
// 对不上条目逐条定位到段（假 PDF）。此前成环/超上限
// 只警告不留占位，条目对不上只有总数、定位不到段；
// 本批占位带 duplicateOfOrder，对不上带原因分类，
// 只列不修复，inspect 展示。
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

describe("batch322 pdf xref cycle and mismatch detail", () => {
  test("type1 mismatches located with reasons", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    // 5 偏移 2 处无对象；6 偏移指向对象 5（号对不上）。
    const section = tableSection([
      [0, 0, "f"],
      ...offsets.slice(0, 4)
        .map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [5, 2, "n"],
      [6, offsets[4] as number, "n"],
    ], "/Size 7/Root 1 0 R");
    const r = extractPdfText(finish(body + section, xrefPos));
    expect(r.xrefMismatches).toBe(2);
    expect(r.xrefSectionDetails[0]?.mismatchCount).toBe(2);
    expect(r.xrefSectionDetails[0]?.mismatches).toEqual([
      {
        num: 5, type: 1, field2: 2, field3: 0,
        reason: "offset-no-object",
      },
      {
        num: 6, type: 1, field2: offsets[4] as number, field3: 0,
        reason: "offset-object-mismatch",
        foundNum: 5, foundGeneration: 0,
      },
    ]);
    expect(r.text).toContain("page text");
  });

  test("mismatch attributed to winning newest section", () => {
    const { body, offsets } = base();
    const oldPos = body.length;
    const mid = body + fullTable(offsets);
    const newPos = mid.length;
    // 新段 5 偏移坏、覆盖旧段正确 5：只算新段对不上，
    // 旧段被覆盖条目不重复计。
    const update = tableSection(
      [[5, 2, "n"]], `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefMismatches).toBe(1);
    expect(r.xrefSectionDetails[0]?.mismatches).toEqual([{
      num: 5, type: 1, field2: 2, field3: 0,
      reason: "offset-no-object",
    }]);
    expect(r.xrefSectionDetails[1]?.mismatchCount).toBeUndefined();
    expect(r.xrefSectionDetails[1]?.mismatches).toBeUndefined();
  });

  test("type2 mismatch reason objstm unavailable", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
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
    const r = extractPdfText(Buffer.concat([
      Buffer.from(body, "latin1"), streamObj,
      Buffer.from(`startxref\n${xrefPos}\n%%EOF\n`, "latin1"),
    ]));
    expect(r.xrefMismatches).toBe(1);
    expect(r.xrefSectionDetails[0]?.mismatches).toEqual([{
      num: 5, type: 2, field2: 99, field3: 0,
      reason: "objstm-unavailable",
    }]);
  });

  test("group-recovered entries are not mismatches", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    // 4、5 偏移同差 +3，分组修复对上，不算对不上。
    const section = tableSection([
      [0, 0, "f"],
      ...offsets.slice(0, 3)
        .map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      [4, (offsets[3] as number) + 3, "n"],
      [5, (offsets[4] as number) + 3, "n"],
    ], "/Size 6/Root 1 0 R");
    const r = extractPdfText(finish(body + section, xrefPos));
    expect(r.xrefRecoveredEntries).toBe(2);
    expect(r.xrefMismatches).toBe(0);
    expect(r.xrefSectionDetails[0]?.mismatchCount).toBeUndefined();
    expect(r.xrefSectionDetails[0]?.mismatches).toBeUndefined();
    expect(r.text).toContain("page text");
  });

  test("mismatch list capped at 100, total kept", () => {
    const { body, offsets } = base();
    const xrefPos = body.length;
    const bad: Array<[number, number, "n"]> = [];
    for (let n = 10; n < 115; n++) bad.push([n, 2, "n"]);
    const section = tableSection([
      [0, 0, "f"],
      ...offsets.slice(0, 4)
        .map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
      ...bad,
    ], "/Size 115/Root 1 0 R");
    const r = extractPdfText(finish(body + section, xrefPos));
    expect(r.xrefMismatches).toBe(105);
    expect(r.xrefSectionDetails[0]?.mismatchCount).toBe(105);
    expect(r.xrefSectionDetails[0]?.mismatches).toHaveLength(100);
    expect(r.xrefSectionDetails[0]?.mismatches?.[99]?.num).toBe(109);
    expect(r.warnings.some((w) => w.includes(
      "xref 第 1 段对不上条目 105 个，清单只列前 100 个"))).toBe(true);
  });

  test("prev cycle placeholder points at duplicate section", () => {
    const { body, offsets } = base();
    const pad = (n: number): string => String(n).padStart(6, "0");
    const oldPos = body.length;
    // 先以定宽占位量出新段位置，再回填旧段 /Prev。
    const oldDraft = fullTable(
      offsets, `/Size 6/Root 1 0 R/Prev ${pad(0)}`);
    const newPos = body.length + oldDraft.length;
    const oldSection = fullTable(
      offsets, `/Size 6/Root 1 0 R/Prev ${pad(newPos)}`);
    const mid = body + oldSection;
    const update = tableSection(
      [[5, offsets[4] as number, "n"]],
      `/Size 6/Root 1 0 R/Prev ${oldPos}`);
    const r = extractPdfText(finish(mid + update, newPos));
    expect(r.xrefSections).toBe(2);
    expect(r.xrefSectionDetails).toHaveLength(3);
    expect(r.xrefSectionDetails[2]).toMatchObject({
      order: 3, offset: newPos, kind: "cycle",
      duplicateOfOrder: 1, entryCount: 0,
    });
    expect(r.warnings.some((w) =>
      w.includes("xref 链成环或段数超上限"))).toBe(true);
    expect(r.text).toContain("page text");
  });

  test("section limit placeholder after 32 sections", () => {
    const { body, offsets } = base();
    // 自旧到新拼 33 段，每段 /Prev 指上一段；startxref
    // 指最新段，解析 32 段后第 33 段留超上限占位。
    let text = body;
    let prevPos: number | undefined;
    let newestPos = 0;
    for (let i = 0; i < 33; i++) {
      newestPos = text.length;
      const trailer = prevPos === undefined
        ? "/Size 6/Root 1 0 R"
        : `/Size 6/Root 1 0 R/Prev ${prevPos}`;
      text += tableSection(
        [[1, offsets[0] as number, "n"]], trailer);
      prevPos = newestPos;
    }
    const r = extractPdfText(finish(text, newestPos));
    expect(r.xrefSections).toBe(32);
    expect(r.xrefSectionDetails).toHaveLength(33);
    expect(r.xrefSectionDetails[32]).toMatchObject({
      order: 33, kind: "section-limit", entryCount: 0,
    });
    expect(r.xrefSectionDetails[32]?.duplicateOfOrder)
      .toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("xref 链成环或段数超上限"))).toBe(true);
  });

  test("supplement cycle placeholder, inspect shows both",
    async () => {
      const { body, offsets } = base();
      const xrefPos = body.length;
      // /XRefStm 指回主段自身：补充段成环占位明示，
      // 此前静默跳过；同段另有 5 对不上供 inspect 展示。
      const section = tableSection([
        [0, 0, "f"],
        ...offsets.slice(0, 4)
          .map((o, i): [number, number, "n"] => [i + 1, o, "n"]),
        [5, 2, "n"],
      ], `/Size 6/Root 1 0 R/XRefStm ${xrefPos}`);
      const pdf = finish(body + section, xrefPos);
      const r = extractPdfText(pdf);
      expect(r.xrefSections).toBe(1);
      expect(r.xrefSectionDetails[1]).toMatchObject({
        order: 2, offset: xrefPos, kind: "cycle",
        duplicateOfOrder: 1, supplement: true, entryCount: 0,
      });
      expect(r.warnings.some((w) => w.includes(
        "/XRefStm 补充段与已解析段偏移重复"))).toBe(true);
      const dir = mkdtempSync(join(tmpdir(), "nyra-batch322-"));
      const path = join(dir, "cycle.pdf");
      writeFileSync(path, pdf);
      const out = await inspectPdf(path);
      expect(out).toContain("对不上 1 个（#5 偏移 2 处无对象）");
      expect(out).toContain(
        `- xref 第 2 段：成环未继续（与第 1 段偏移重复）`
        + `（/XRefStm 补充段），偏移 ${xrefPos}`);
    });
});
