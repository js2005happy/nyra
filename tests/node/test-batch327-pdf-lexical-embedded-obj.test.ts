// 第 327 批守卫：PDF 字符串/注释等词法区域内
// `N G obj` 字样（假 PDF）。此前非流区域同字样按
// 对象出现计数，扫描回退时高代号字样还可能被选成
// 现行对象；本批字面字符串/注释/十六进制字符串/
// 名称/裸词内的字样不计入出现/重复/选中，逐条定位，
// 字典字符串内 stream/endobj 字样也不误定位体边界。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function makePdf(extra = "", trailer = ""): Buffer {
  const body = "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
    + extra
    + trailer
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch327 pdf lexical embedded obj", () => {
  test("obj wording in dict literal string not counted, owner located", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Title(see 3 0 obj here)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.selectedObjects).toBe(4);
    expect(r.objectInventory.duplicateObjects).toEqual([]);
    expect(r.objectInventory.lexicalEmbeddedOccurrences).toBe(1);
    expect(r.objectInventory.lexicalEmbedded).toEqual([
      { num: 3, gen: 0, kind: "literal-string", ownerNum: 5 },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("词法区域内 1 处 N G obj 字样属词法内容"))).toBe(true);
  });

  test("comment wording with higher generation does not become selected", () => {
    const r = extractPdfText(makePdf("% 3 9 obj<</Type/Page>>\n"));
    expect(r.objectInventory.occurrences).toBe(3);
    expect(r.objectInventory.nonzeroGeneration).toEqual([]);
    expect(r.objectInventory.maxGeneration).toBe(0);
    expect(r.objectInventory.lexicalEmbedded).toEqual([
      { num: 3, gen: 9, kind: "comment" },
    ]);
    expect(r.pages.length).toBe(1);
  });

  test("escaped and nested parens keep wording inside string", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Title(a \\(9 0 obj\\) b (nested 8 0 obj) c)>>endobj\n"
      + "6 0 obj<</Title(Real)>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(5);
    expect(r.objectInventory.highestObjectNum).toBe(6);
    expect(r.objectInventory.lexicalEmbedded).toEqual([
      { num: 9, gen: 0, kind: "literal-string", ownerNum: 5 },
      { num: 8, gen: 0, kind: "literal-string", ownerNum: 5 },
    ]);
  });

  test("hex string, name and bare word wording located by kind", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</A<9 0 obj>/B /a8 0 obj/C b7 0 obj>>endobj\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.lexicalEmbedded).toEqual([
      { num: 9, gen: 0, kind: "hex-string", ownerNum: 5 },
      { num: 8, gen: 0, kind: "name", ownerNum: 5 },
      { num: 7, gen: 0, kind: "word", ownerNum: 5 },
    ]);
  });

  test("dict comment has owner, trailer string has none", () => {
    const r = extractPdfText(makePdf(
      "5 0 obj<</Title(x) % 9 0 obj\n>>endobj\n",
      "trailer<</Title(see 8 0 obj)>>\n"));
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.objectInventory.lexicalEmbedded).toEqual([
      { num: 9, gen: 0, kind: "comment", ownerNum: 5 },
      { num: 8, gen: 0, kind: "literal-string" },
    ]);
  });

  test("stream/endobj wording in dict string does not mislocate body", () => {
    const content = "BT (page text) Tj ET";
    const r = extractPdfText(makePdf(
      "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + `50 0 obj<</Title(endobj stream\nfake)/Length ${content.length}>>stream\n`
      + `${content}\nendstream endobj\n`));
    expect(r.objectInventory.lexicalEmbedded).toEqual([]);
    expect(r.objectInventory.streamObjects).toBe(1);
    expect(r.text).toContain("page text");
  });

  test("lexical list capped at 100, total kept", () => {
    let wording = "";
    for (let n = 100; n < 205; n++) wording += `${n} 0 obj `;
    const r = extractPdfText(makePdf(
      `5 0 obj<</Title(${wording})>>endobj\n`));
    expect(r.objectInventory.lexicalEmbeddedOccurrences).toBe(105);
    expect(r.objectInventory.lexicalEmbedded).toHaveLength(100);
    expect(r.objectInventory.lexicalEmbedded[99]).toEqual(
      { num: 199, gen: 0, kind: "literal-string", ownerNum: 5 });
    expect(r.objectInventory.occurrences).toBe(4);
    expect(r.warnings.some((w) =>
      w.includes("词法区域内 N G obj 字样 105 处，清单只列前 100 处")))
      .toBe(true);
  });

  test("inspect pdf shows lexical embedded wording", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch327-"));
    const path = join(dir, "lexical.pdf");
    writeFileSync(path, makePdf(
      "5 0 obj<</Title(see 9 0 obj)>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("词法内字样 1 处未计（只列不修复）");
    expect(out).toContain(
      "- 词法内 N G obj 字样（属字符串/注释等，未计入出现）："
      + "#9 代 0（字面字符串，在 #5 内）");
  });
});
