// 第 216 批守卫：PDF 页批注提取（假 PDF）。
// 按页树顺序读各页 /Annots：类型/作者/内容/位置/隐藏位，
// Link 读 URI（只列不打开）与目标页（命名目标同 215 批
// 口径）；缺失/重复/无页树/超长明示，不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

/** 两页，page1Extra/page2Extra 注入 /Annots，extra 放批注等对象。 */
function annotPdf(page1Extra: string, page2Extra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R/Names 20 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R${page1Extra}>>endobj\n`
    + `4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R${page2Extra}>>endobj\n`
    + "20 0 obj<</Dests<</Names[(chap2)[4 0 R/Fit]]>>>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch216 pdf annotations", () => {
  test("text and highlight annotations read in page order with rect", () => {
    const r = extractPdfText(annotPdf("/Annots[11 0 R]", "/Annots[12 0 R]",
      "11 0 obj<</Type/Annot/Subtype/Text/T(Alice)/Contents(check this)/Rect[10 20 30 40]>>endobj\n"
      + "12 0 obj<</Type/Annot/Subtype/Highlight/T(Bob)/Contents(important)/Rect[1.5 2 3 4]>>endobj\n"));
    expect(r.annotations).toEqual([
      { page: 1, subtype: "Text", title: "Alice", contents: "check this", rect: [10, 20, 30, 40] },
      { page: 2, subtype: "Highlight", title: "Bob", contents: "important", rect: [1.5, 2, 3, 4] },
    ]);
  });

  test("link annotations list uri and resolve named/goto dest pages", () => {
    const r = extractPdfText(annotPdf("/Annots[11 0 R 12 0 R 13 0 R]", "",
      "11 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 10 10]/A<</S/URI/URI(https://example.com/x)>>>>endobj\n"
      + "12 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 10 10]/Dest /chap2>>endobj\n"
      + "13 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 10 10]/A<</S/GoTo/D[4 0 R/Fit]>>>>endobj\n"));
    expect(r.annotations).toEqual([
      { page: 1, subtype: "Link", rect: [0, 0, 10, 10], uri: "https://example.com/x", common: { actionType: "URI" } },
      { page: 1, subtype: "Link", rect: [0, 0, 10, 10], destPage: 2, common: { destName: "chap2" } },
      { page: 1, subtype: "Link", rect: [0, 0, 10, 10], destPage: 2, common: { actionType: "GoTo", destView: "Fit" } },
    ]);
  });

  test("indirect annots array, direct dict, indirect contents and hidden flag", () => {
    const r = extractPdfText(annotPdf("/Annots 30 0 R", "",
      "30 0 obj[<< /Subtype /Stamp /Contents 31 0 R /F 34 >>]endobj\n"
      + "31 0 obj(approved)endobj\n"));
    expect(r.annotations).toEqual([
      { page: 1, subtype: "Stamp", contents: "approved", hidden: true, flags: ["hidden", "noView"] },
    ]);
  });

  test("missing and duplicate annotation refs are explicit, rest still read", () => {
    const r = extractPdfText(annotPdf("/Annots[11 0 R 99 0 R]", "/Annots[11 0 R 12 0 R]",
      "11 0 obj<</Subtype/Text/Contents(first)>>endobj\n"
      + "12 0 obj<</Subtype/Text/Contents(second)>>endobj\n"));
    expect(r.annotations.map((a) => a.contents)).toEqual(["first", "second"]);
    expect(r.warnings.some((w) => w.includes("批注对象 99 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("批注对象 11 重复"))).toBe(true);
  });

  test("missing subtype is Unknown and non-array annots warns", () => {
    const r = extractPdfText(annotPdf("/Annots[11 0 R]", "/Annots 12 0 R",
      "11 0 obj<</Contents(no subtype)>>endobj\n"
      + "12 0 obj<</Subtype/Text>>endobj\n"));
    expect(r.annotations).toEqual([{ page: 1, subtype: "Unknown", contents: "no subtype" }]);
    expect(r.warnings.some((w) => w.includes("第 2 页 /Annots 不是数组"))).toBe(true);
  });

  test("no annotations is empty without warning, no page tree does not guess page", () => {
    const r = extractPdfText(annotPdf("", "", ""));
    expect(r.annotations).toEqual([]);
    expect(r.warnings.some((w) => w.includes("批注"))).toBe(false);
    const orphan = extractPdfText(Buffer.from(
      "%PDF-1.7\n" + streamObj(5, "BT (x) Tj ET")
      + "3 0 obj<</Type/Page/Contents 5 0 R/Annots[11 0 R]>>endobj\n"
      + "11 0 obj<</Subtype/Text/Contents(orphan)>>endobj\n%%EOF\n", "latin1"));
    expect(orphan.annotations).toEqual([]);
    expect(orphan.warnings.some((w) => w.includes("无可用页树，页批注页属不明未读"))).toBe(true);
  });

  test("long contents are truncated with explicit warning", () => {
    const long = "x".repeat(2500);
    const r = extractPdfText(annotPdf("/Annots[11 0 R]", "",
      `11 0 obj<</Subtype/Text/Contents(${long})>>endobj\n`));
    expect(r.annotations[0]?.contents?.length).toBe(2000);
    expect(r.warnings.some((w) => w.includes("批注文本超过 2000 字已截断"))).toBe(true);
  });

  test("inspect pdf shows annotation count and section", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-annots-"));
    const p = join(d, "reviewed.pdf");
    writeFileSync(p, annotPdf("/Annots[11 0 R 12 0 R]", "",
      "11 0 obj<</Subtype/Text/T(Alice)/Contents(check this)>>endobj\n"
      + "12 0 obj<</Subtype/Link/Dest /chap2>>endobj\n"));
    const out = await inspectPdf(p);
    expect(out).toContain("批注：2 条");
    expect(out).toContain("## 批注");
    expect(out).toContain("- 第 1 页 [Text] Alice：check this");
    expect(out).toContain("- 第 1 页 [Link]（目标第 2 页）");
  });
});
