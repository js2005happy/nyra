// 第 312 批守卫：/PieceInfo 与 /SpiderInfo 根/子字典细节
// （假 PDF）。根与条目对象号/内嵌、原始条数与实际列出
// 对照、未识别键只列名不列值（嵌套流排除正文），引用
// 缺失与形状不合分别明示，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dict = ""): string {
  return `${num} 0 obj<<${dict}/Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(opts: {
  catalogExtra?: string;
  pageExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `${opts.pageExtra ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch312 pdf pieceinfo spiderinfo detail", () => {
  test("referenced roots and subdicts listed with raw counts", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo 10 0 R/SpiderInfo 30 0 R",
      extraObjects:
        "10 0 obj<</MyApp 11 0 R/OtherApp<</Private(secret)>>>>endobj\n"
        + "11 0 obj<</LastModified(D:20261218)>>endobj\n"
        + "30 0 obj<</V 1.0/C 31 0 R>>endobj\n"
        + "31 0 obj[32 0 R<</URL(https://example.org/b)>> 42]endobj\n"
        + "32 0 obj<</URL(https://example.org/a)/L 2>>endobj\n",
    }));
    expect(r.pieceInfoRoots).toEqual([{
      objectNum: 10, applicationCount: 2, listedCount: 2,
    }]);
    expect(r.pieceInfo[0]?.objectNum).toBe(11);
    expect(r.pieceInfo[0]?.inline).toBeUndefined();
    expect(r.pieceInfo[1]?.inline).toBe(true);
    expect(r.spiderInfo?.objectNum).toBe(30);
    expect(r.spiderInfo?.inline).toBeUndefined();
    expect(r.spiderInfo?.commandsObjectNum).toBe(31);
    expect(r.spiderInfo?.commandsInline).toBeUndefined();
    expect(r.spiderInfo?.commandCount).toBe(3);
    expect(r.spiderInfo?.commands).toHaveLength(2);
    expect(r.spiderInfo?.commands[0]?.objectNum).toBe(32);
    expect(r.spiderInfo?.commands[1]?.inline).toBe(true);
    expect(JSON.stringify(r.pieceInfo)).not.toContain("secret");
  });

  test("inline roots listed, catalog root before page root", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo<</CatApp<</Private(cat)>>>>"
        + "/SpiderInfo<</V 1.0/C[<</URL(https://example.org/a)>>]>>",
      pageExtra: "/PieceInfo 12 0 R",
      extraObjects: "12 0 obj<</PageApp<</Private(page)>>>>endobj\n",
    }));
    expect(r.pieceInfoRoots).toEqual([
      { inline: true, applicationCount: 1, listedCount: 1 },
      { page: 1, objectNum: 12, applicationCount: 1, listedCount: 1 },
    ]);
    expect(r.pagePieceInfo[0]?.inline).toBe(true);
    expect(r.spiderInfo?.inline).toBe(true);
    expect(r.spiderInfo?.commandsInline).toBe(true);
    expect(r.spiderInfo?.commandCount).toBe(1);
    expect(r.spiderInfo?.commands[0]?.inline).toBe(true);
  });

  test("custom keys name only, nested streams excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra:
        "/PieceInfo<</MyApp<</Private(secret)/Blob 20 0 R"
        + "/FutureDict<</Token(dict-secret)>>>>>>"
        + "/SpiderInfo<</V 1.0/Blob 21 0 R"
        + "/C[<</URL(https://example.org/a)/Blob 22 0 R"
        + "/FutureDict<</Token(cmd-secret)>>>>]>>",
      extraObjects:
        streamObj(20, "BT (piece blob secret) Tj ET")
        + streamObj(21, "BT (spider blob secret) Tj ET")
        + streamObj(22, "BT (command blob secret) Tj ET"),
    }));
    expect(r.pieceInfo[0]?.customKeys).toEqual(["Blob", "FutureDict"]);
    expect(r.spiderInfo?.customKeys).toEqual(["Blob"]);
    expect(r.spiderInfo?.commands[0]?.customKeys)
      .toEqual(["Blob", "FutureDict"]);
    const json = JSON.stringify([r.pieceInfo, r.spiderInfo]);
    expect(json).not.toContain("dict-secret");
    expect(json).not.toContain("cmd-secret");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("blob secret");
  });

  test("missing root references distinguished from bad shapes", () => {
    const missing = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo 98 0 R/SpiderInfo 97 0 R",
    }));
    expect(missing.pieceInfo).toEqual([]);
    expect(missing.pieceInfoRoots).toEqual([]);
    expect(missing.spiderInfo).toBeUndefined();
    expect(missing.warnings.some((w) =>
      w.includes("Catalog /PieceInfo 引用缺失"))).toBe(true);
    expect(missing.warnings.some((w) =>
      w.includes("Catalog /SpiderInfo 引用缺失"))).toBe(true);
    const bad = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo 42/SpiderInfo 42",
    }));
    expect(bad.pieceInfoRoots).toEqual([]);
    expect(bad.spiderInfo).toBeUndefined();
    expect(bad.warnings.some((w) =>
      w.includes("Catalog /PieceInfo 不是字典"))).toBe(true);
    expect(bad.warnings.some((w) =>
      w.includes("Catalog /SpiderInfo 不是字典"))).toBe(true);
  });

  test("commands array missing ref vs not array distinguished", () => {
    const missing = extractPdfText(makePdf({
      catalogExtra: "/SpiderInfo<</V 1.0/C 96 0 R>>",
    }));
    expect(missing.spiderInfo?.commands).toEqual([]);
    expect(missing.spiderInfo?.commandCount).toBeUndefined();
    expect(missing.warnings.some((w) =>
      w.includes("/SpiderInfo /C 引用缺失"))).toBe(true);
    const bad = extractPdfText(makePdf({
      catalogExtra: "/SpiderInfo<</V 1.0/C 42>>",
    }));
    expect(bad.spiderInfo?.commands).toEqual([]);
    expect(bad.spiderInfo?.commandCount).toBeUndefined();
    expect(bad.warnings.some((w) =>
      w.includes("/SpiderInfo /C 不是数组"))).toBe(true);
  });

  test("raw counts expose truncation and bad entries", () => {
    const apps = Array.from({ length: 101 },
      (_, i) => `/App${i}<<>>`).join("");
    const r = extractPdfText(makePdf({
      catalogExtra: `/PieceInfo<<${apps}>>`
        + "/SpiderInfo<</C[42 43<</URL(https://example.org/a)>>]>>",
    }));
    expect(r.pieceInfoRoots).toEqual([{
      inline: true, applicationCount: 101, listedCount: 100,
    }]);
    expect(r.pieceInfo).toHaveLength(100);
    expect(r.spiderInfo?.commandCount).toBe(3);
    expect(r.spiderInfo?.commands).toHaveLength(1);
  });

  test("custom keys capped at 100 with warning", () => {
    const keys = Array.from({ length: 101 },
      (_, i) => `/K${i} ${i}`).join("");
    const r = extractPdfText(makePdf({
      catalogExtra: `/PieceInfo<</MyApp<<${keys}>>>>`,
    }));
    expect(r.pieceInfo[0]?.customKeys).toHaveLength(100);
    expect(r.pieceInfo[0]?.customKeys?.[0]).toBe("K0");
    expect(r.warnings.some((w) =>
      w.includes("未识别键超过 100 个"))).toBe(true);
  });

  test("inspect shows roots and spider detail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch312-"));
    const file = join(dir, "capture.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/PieceInfo 10 0 R/SpiderInfo 30 0 R",
      pageExtra: "/PieceInfo<</PageApp<</Private(page-secret)>>>>",
      extraObjects:
        "10 0 obj<</MyApp<</Private(cat-secret)/Blob 20 0 R>>>>endobj\n"
        + streamObj(20, "BT (blob secret) Tj ET")
        + "30 0 obj<</V 1.0/C 31 0 R/FutureKey(kept)>>endobj\n"
        + "31 0 obj[<</URL(https://example.org/a)/P(post-secret)>>]"
        + "endobj\n",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain(
      "Catalog 应用私有数据根 #10：原始 1 个应用、列出 1 个");
    expect(out).toContain(
      "第 1 页 应用私有数据根（内嵌）：原始 1 个应用、列出 1 个");
    expect(out).toContain("应用私有数据 MyApp（内嵌）");
    expect(out).toContain("未识别键：Blob（只列名）");
    expect(out).toContain("网页捕获 #30 版本 1 命令 1 条（C #31 原始 1 条）");
    expect(out).toContain("未识别键：FutureKey（只列名）");
    expect(out).not.toContain("cat-secret");
    expect(out).not.toContain("page-secret");
    expect(out).not.toContain("post-secret");
    expect(out).not.toContain("blob secret");
  });
});
