// 第 215 批守卫：PDF 命名目标解析（假 PDF）。
// Catalog /Names 名字树（/Names 键值对 + /Kids）与旧式
// /Dests 字典都认，名字树优先；大纲 /Dest、/A GoTo /D
// 的名字/字符串目标换算目标页，解析不到不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

/** 两页 + 大纲根 10；catalogExtra 注入 /Names 或 /Dests。 */
function destPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R/Outlines 10 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const TREE =
  "10 0 obj<</Type/Outlines/First 11 0 R/Last 13 0 R/Count 3>>endobj\n"
  + "11 0 obj<</Title (One)/Next 12 0 R/Dest /chap1>>endobj\n"
  + "12 0 obj<</Title (Two)/Next 13 0 R/A<</S/GoTo/D(chap2)>>>>endobj\n"
  + "13 0 obj<</Title (Spaced)/Dest /chap#202>>endobj\n"
  + "20 0 obj<</Dests 21 0 R>>endobj\n"
  + "21 0 obj<</Names[(chap1)[3 0 R/Fit](chap2)<</D[4 0 R/XYZ null null null]>>(chap 2)[4 0 R/Fit]]>>endobj\n";

describe("batch215 pdf named destinations", () => {
  test("name tree resolves name, string and escaped-name dests", () => {
    const r = extractPdfText(destPdf("/Names 20 0 R", TREE));
    expect(r.namedDestinations).toBe(3);
    expect(r.outline).toEqual([
      { title: "One", depth: 0, objectNum: 11, page: 1,
        destName: "chap1", destView: "Fit", destParameters: [] },
      { title: "Two", depth: 0, objectNum: 12, page: 2,
        actionType: "GoTo", destName: "chap2", destView: "XYZ",
        destParameters: [null, null, null] },
      { title: "Spaced", depth: 0, objectNum: 13, page: 2,
        destName: "chap 2", destView: "Fit", destParameters: [] },
    ]);
  });

  test("name tree Kids subtree and indirect dest value", () => {
    const r = extractPdfText(destPdf("/Names 20 0 R",
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Deep)/Dest (deep)>>endobj\n"
      + "20 0 obj<</Dests 21 0 R>>endobj\n"
      + "21 0 obj<</Kids[22 0 R]>>endobj\n"
      + "22 0 obj<</Names[(deep) 23 0 R]>>endobj\n"
      + "23 0 obj[4 0 R/Fit]endobj\n"));
    expect(r.namedDestinations).toBe(1);
    expect(r.outline).toEqual([{ title: "Deep", depth: 0, objectNum: 11, page: 2, destName: "deep", destView: "Fit", destParameters: [] }]);
  });

  test("legacy Dests dict resolves array and dict values", () => {
    const r = extractPdfText(destPdf("/Dests<</old1[4 0 R/Fit]/old2 24 0 R>>",
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (A)/Next 12 0 R/Dest /old1>>endobj\n"
      + "12 0 obj<</Title (B)/Dest /old2>>endobj\n"
      + "24 0 obj<</D[3 0 R/Fit]>>endobj\n"));
    expect(r.namedDestinations).toBe(2);
    expect(r.outline).toEqual([
      { title: "A", depth: 0, objectNum: 11, page: 2,
        destName: "old1", destView: "Fit", destParameters: [] },
      { title: "B", depth: 0, objectNum: 12, page: 1,
        destName: "old2", destView: "Fit", destParameters: [] },
    ]);
  });

  test("name tree wins over legacy, unknown name does not guess", () => {
    const r = extractPdfText(destPdf("/Names 20 0 R/Dests<</chap[4 0 R/Fit]>>",
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (A)/Next 12 0 R/Dest /chap>>endobj\n"
      + "12 0 obj<</Title (B)/Dest /missing>>endobj\n"
      + "20 0 obj<</Dests<</Names[(chap)[3 0 R/Fit]]>>>>endobj\n"));
    expect(r.namedDestinations).toBe(1);
    expect(r.outline[0]?.page).toBe(1);
    expect(r.outline[1]?.page).toBeUndefined();
  });

  test("name tree cycle and missing node are explicit, rest still read", () => {
    const r = extractPdfText(destPdf("/Names 20 0 R",
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (A)/Dest (a)>>endobj\n"
      + "20 0 obj<</Dests 21 0 R>>endobj\n"
      + "21 0 obj<</Kids[21 0 R 99 0 R]/Names[(a)[3 0 R/Fit]]>>endobj\n"));
    expect(r.outline).toEqual([{ title: "A", depth: 0, objectNum: 11, page: 1, destName: "a", destView: "Fit", destParameters: [] }]);
    expect(r.warnings.some((w) => w.includes("名字树节点 21 重复"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("名字树节点对象 99 不存在"))).toBe(true);
  });

  test("self-referential named dest and out-of-range page do not guess", () => {
    const r = extractPdfText(destPdf("/Names 20 0 R",
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Loop)/Next 12 0 R/Dest (loop)>>endobj\n"
      + "12 0 obj<</Title (Far)/Next 13 0 R/Dest (far)>>endobj\n"
      + "13 0 obj<</Title (ByNum)/Dest (bynum)>>endobj\n"
      + "20 0 obj<</Dests<</Names[(loop)(loop)(far)[9/Fit](bynum)[1/Fit]]>>>>endobj\n"));
    expect(r.outline[0]?.page).toBeUndefined();
    expect(r.outline[1]?.page).toBeUndefined();
    expect(r.outline[2]?.page).toBe(2);
  });

  test("inspect pdf shows named destination count and resolved page", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-dests-"));
    const p = join(d, "book.pdf");
    writeFileSync(p, destPdf("/Names 20 0 R", TREE));
    const out = await inspectPdf(p);
    expect(out).toContain(
      "大纲：3 条（根 #10，声明 Count 3，顶层 3 条，只列不应用），命名目标：3 个");
    expect(out).toContain("- One（第 1 页）");
    expect(out).toContain("- Two（第 2 页）");
  });
});
