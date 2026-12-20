// 第 320 批守卫：PDF 对象清单（假 PDF）。此前只有
// ObjStm/xref 计数，看不到选中对象与文件出现、被取代
// 旧版、代号、重复定义、/Type 分布与 trailer /Size
// 对照；本批 objectInventory 只列不修复，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(extraObjects = ""): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, CONTENT)
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

/** 带真 xref 表与 trailer 的假 PDF（对象 1..5）。 */
function makeXrefPdf(size: number): Buffer {
  let body = "%PDF-1.7\n";
  const objects = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n",
    "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n",
    `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`,
    "5 0 obj<</Title(Inventory)>>endobj\n",
  ];
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  body += "xref\n0 6\n0000000000 65535 f \n"
    + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer<</Size ${size}/Root 1 0 R>>\n`
    + `startxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

describe("batch320 pdf object inventory", () => {
  test("scan inventory counts, gaps and type distribution", () => {
    const r = extractPdfText(makePdf());
    expect(r.objectInventory.source).toBe("scan");
    expect(r.objectInventory.selectedObjects).toBe(4);
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.supersededOccurrences).toBe(0);
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.objectInventory.selectedCompressedObjects).toBe(0);
    expect(r.objectInventory.highestObjectNum).toBe(50);
    expect(r.objectInventory.maxGeneration).toBe(0);
    expect(r.objectInventory.missingObjectNums).toBe(46);
    expect(r.objectInventory.missingWithinTrailerSize).toBeUndefined();
    expect(r.objectInventory.typedObjects).toBe(3);
    expect(r.objectInventory.typeCounts).toEqual([
      { type: "Catalog", count: 1 },
      { type: "Page", count: 1 },
      { type: "Pages", count: 1 },
    ]);
    expect(r.objectInventory.duplicateObjects).toEqual([]);
    expect(r.text).toContain("page text");
  });

  test("duplicate definition located, newest generation selected", () => {
    const r = extractPdfText(makePdf(
      "3 2 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.supersededOccurrences).toBe(1);
    expect(r.objectInventory.duplicateObjectCount).toBe(1);
    expect(r.objectInventory.duplicateObjects).toEqual([
      {
        num: 3, occurrences: 2, generations: [0, 2],
        selectedGeneration: 2,
      },
    ]);
    expect(r.objectInventory.nonzeroGeneration).toEqual([
      { num: 3, gen: 2 },
    ]);
    expect(r.objectInventory.maxGeneration).toBe(2);
  });

  test("xref source and trailer size coverage", () => {
    const r = extractPdfText(makeXrefPdf(6));
    expect(r.objectInventory.source).toBe("xref");
    expect(r.objectInventory.selectedObjects).toBe(5);
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.supersededOccurrences).toBe(0);
    expect(r.objectInventory.highestObjectNum).toBe(5);
    expect(r.objectInventory.missingObjectNums).toBe(0);
    expect(r.objectInventory.missingWithinTrailerSize).toBe(0);
    expect(r.warnings.some((w) => w.includes("trailer /Size"))).toBe(false);
  });

  test("highest object not below trailer size warned", () => {
    const r = extractPdfText(makeXrefPdf(3));
    expect(r.objectInventory.highestObjectNum).toBe(5);
    expect(r.objectInventory.missingWithinTrailerSize).toBe(0);
    expect(r.warnings.some((w) =>
      w.includes("选中对象最高号 5 不小于 trailer /Size 3"))).toBe(true);
  });

  test("compressed objects and object stream counted", () => {
    const body1 = "<</Type/Font/BaseFont/Helvetica>>";
    const body2 = "<</Type/Font/BaseFont/Courier>>";
    const header = `6 0 7 ${body1.length} `;
    const stream = header + body1 + body2;
    const r = extractPdfText(makePdf(
      `10 0 obj<</Type/ObjStm/N 2/First ${header.length}`
      + `/Length ${stream.length}>>stream\n${stream}\nendstream endobj\n`));
    expect(r.objectInventory.selectedCompressedObjects).toBe(2);
    expect(r.objectInventory.objectStreamObjects).toBe(1);
    expect(r.objectInventory.xrefStreamObjects).toBe(0);
    expect(r.objectInventory.selectedObjects).toBe(7);
    expect(r.objectInventory.typeCounts[0]).toEqual(
      { type: "Font", count: 2 });
  });

  test("duplicate list capped at 100, total kept", () => {
    let extra = "";
    for (let n = 100; n < 205; n++) {
      extra += `${n} 0 obj<</A 1>>endobj\n${n} 1 obj<</A 2>>endobj\n`;
    }
    const r = extractPdfText(makePdf(extra));
    expect(r.objectInventory.duplicateObjectCount).toBe(105);
    expect(r.objectInventory.duplicateObjects).toHaveLength(100);
    expect(r.objectInventory.duplicateObjects[99]?.num).toBe(199);
    expect(r.warnings.some((w) =>
      w.includes("重复定义的对象号 105 个，清单只列前 100 个")))
      .toBe(true);
  });

  test("nonzero generation list capped at 100, total kept", () => {
    let extra = "";
    for (let n = 100; n < 205; n++) {
      extra += `${n} 1 obj<</A 1>>endobj\n`;
    }
    const r = extractPdfText(makePdf(extra));
    expect(r.objectInventory.nonzeroGenerationCount).toBe(105);
    expect(r.objectInventory.nonzeroGeneration).toHaveLength(100);
    expect(r.objectInventory.nonzeroGeneration[99]).toEqual(
      { num: 199, gen: 1 });
    expect(r.warnings.some((w) =>
      w.includes("代号非 0 的选中对象 105 个，清单只列前 100 个")))
      .toBe(true);
  });

  test("inspect pdf shows object inventory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch320-"));
    const path = join(dir, "inventory.pdf");
    writeFileSync(path, makePdf(
      "3 2 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain(
      "- 对象清单：选中 4 个（全文件扫描），文件出现 5 次，"
      + "被取代 1 次，流对象 1 个，压缩对象 0 个，最高号 #50，"
      + "重复定义 1 号，代号非 0 1 个（只列不修复）");
    expect(out).toContain(
      "- 重复定义 #3：出现 2 次（代号 0/2），选中代 2");
    expect(out).toContain("- 对象 /Type 分布：Catalog 1、Page 1、Pages 1");
  });
});
