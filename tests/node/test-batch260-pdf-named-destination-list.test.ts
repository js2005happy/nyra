// 第 260 批守卫：PDF 命名目标清单（假 PDF）。
// 名字树/旧式 /Dests 逐条列名/来源/目标页/视图，只列
// 不应用，解析不到明示不猜，无大纲也照列。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

function destPdf(catalogExtra: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch260 pdf named destination list", () => {
  test("name tree entries listed with page view and source, no outline needed", () => {
    const r = extractPdfText(destPdf(
      "/Names<</Dests<</Names[(chap)[4 0 R/XYZ 72 700 1.5](top)[3 0 R/Fit]]>>>>"));
    expect(r.outline).toEqual([]);
    expect(r.namedDestinations).toBe(2);
    expect(r.namedDestinationEntries).toEqual([
      {
        name: "chap", source: "name-tree", page: 2,
        view: "XYZ", parameters: [72, 700, 1.5],
      },
      {
        name: "top", source: "name-tree", page: 1,
        view: "Fit", parameters: [],
      },
    ]);
  });

  test("legacy dests listed, name tree wins on duplicate", () => {
    const r = extractPdfText(destPdf(
      "/Names<</Dests<</Names[(chap)[4 0 R/Fit]]>>>>"
      + "/Dests<</chap[3 0 R/Fit]/legacy[1/FitH 600]>>"));
    expect(r.namedDestinationEntries).toEqual([
      { name: "chap", source: "name-tree", page: 2, view: "Fit", parameters: [] },
      {
        name: "legacy", source: "legacy-dests", page: 2,
        view: "FitH", parameters: [600],
      },
    ]);
  });

  test("dict D and indirect ref values resolve with object number", () => {
    const r = extractPdfText(destPdf(
      "/Names<</Dests<</Names[(wrapped)20 0 R(dict)<</D[4 0 R/FitV 40]>>]>>>>",
      "20 0 obj[3 0 R/FitB]endobj\n"));
    expect(r.namedDestinationEntries[0]).toEqual({
      name: "wrapped", source: "name-tree", objectNum: 20,
      page: 1, view: "FitB", parameters: [],
    });
    expect(r.namedDestinationEntries[1]).toMatchObject({
      name: "dict", page: 2, view: "FitV", parameters: [40],
    });
  });

  test("alias entry keeps alias target and resolved page", () => {
    const r = extractPdfText(destPdf(
      "/Names<</Dests<</Names[(alias)(chap)(chap)[4 0 R/Fit]]>>>>"));
    expect(r.namedDestinationEntries[0]).toMatchObject({
      name: "alias", aliasOf: "chap", page: 2, view: "Fit",
    });
  });

  test("unresolvable and self alias warned, page omitted", () => {
    const r = extractPdfText(destPdf(
      "/Names<</Dests<</Names[(gone)(missing)(loop)(loop)(bad)42]>>>>"));
    for (const e of r.namedDestinationEntries) {
      expect(e.page).toBeUndefined();
      expect(e.view).toBeUndefined();
    }
    expect(r.namedDestinationEntries[0]?.aliasOf).toBe("missing");
    const w = r.warnings.join(" ");
    expect(w).toContain("命名目标 gone 目标页解析不到");
    expect(w).toContain("命名目标 loop 目标页解析不到");
    expect(w).toContain("命名目标 bad 目标页解析不到");
  });

  test("unknown view and bad parameters warned, page still listed", () => {
    const r = extractPdfText(destPdf(
      "/Names<</Dests<</Names[(custom)[4 0 R/Custom 1](short)[3 0 R/XYZ 10]]>>>>"));
    expect(r.namedDestinationEntries[0]).toMatchObject({
      name: "custom", page: 2, view: "Custom",
    });
    expect(r.namedDestinationEntries[0]?.parameters).toBeUndefined();
    expect(r.namedDestinationEntries[1]).toMatchObject({
      name: "short", page: 1, view: "XYZ",
    });
    expect(r.namedDestinationEntries[1]?.parameters).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("命名目标 custom 目标视图 /Custom 未识别");
    expect(w).toContain("命名目标 short 目标 /XYZ 参数不是 3 个");
  });

  test("no named destinations gives empty list", () => {
    const r = extractPdfText(destPdf(""));
    expect(r.namedDestinations).toBe(0);
    expect(r.namedDestinationEntries).toEqual([]);
  });

  test("inspect shows named destination section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch260-"));
    const path = join(dir, "dests.pdf");
    writeFileSync(path, destPdf(
      "/Dests<</legacy[4 0 R/FitH 600]>>"));
    const out = await inspectPdf(path);
    expect(out).toContain("命名目标：1 个");
    expect(out).toContain("## 命名目标（只列不应用）");
    expect(out).toContain("- legacy（第 2 页） 视图 FitH 600（旧式 /Dests）");
  });
});
