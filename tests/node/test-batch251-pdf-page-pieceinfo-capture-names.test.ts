// 第 251 批守卫：页级 /PieceInfo 应用私有数据、网页捕获
// 内容集 /Names /IDS 与 /URLS 名字树（假 PDF）。私有内容
// 不导出、私有流不冒充正文，名字树值按形态分类不猜
// 语义，坏形状明示，inspect 展示。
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
  page2Extra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const twoPages = opts.page2Extra !== undefined;
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[3 0 R${twoPages ? " 4 0 R" : ""}]`
    + `/Count ${twoPages ? 2 : 1}>>endobj\n`
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `${opts.pageExtra ?? ""}>>endobj\n`;
  if (twoPages) {
    body += `4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.page2Extra}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch251 pdf page pieceinfo capture names", () => {
  test("page pieceinfo listed with page, private not exported", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo<</CatalogApp<</Private(cat-secret)>>>>",
      pageExtra: "/PieceInfo<</MyApp 10 0 R>>",
      page2Extra: "/PieceInfo<</OtherApp"
        + "<</LastModified(D:20261217)/Private(page-secret)"
        + "/FutureKey(kept)>>>>",
      extraObjects:
        "10 0 obj<</LastModified(D:20261218093000+08'00')"
        + "/Private<</Token(private-secret)>>>>endobj\n",
    }));
    expect(r.pieceInfo).toHaveLength(1);
    expect(r.pieceInfo[0]?.page).toBeUndefined();
    expect(r.pagePieceInfo).toHaveLength(2);
    expect(r.pagePieceInfo[0]).toEqual({
      application: "MyApp",
      page: 1,
      objectNum: 10,
      lastModified: "2026-12-18T09:30:00+08:00",
      hasPrivate: true,
      privateKind: "dict",
    });
    expect(r.pagePieceInfo[1]).toEqual({
      application: "OtherApp",
      page: 2,
      inline: true,
      lastModified: "2026-12-17",
      hasPrivate: true,
      privateKind: "string",
      custom: { FutureKey: "kept" },
      customKeys: ["FutureKey"],
    });
    expect(JSON.stringify(r.pagePieceInfo)).not.toContain("private-secret");
    expect(JSON.stringify(r.pagePieceInfo)).not.toContain("page-secret");
    expect(r.text).toContain("page text");
  });

  test("page private stream counted and excluded from text", () => {
    const secret = "BT (page private secret) Tj ET";
    const r = extractPdfText(makePdf({
      pageExtra: "/PieceInfo<</MyApp<</Private 20 0 R>>>>",
      extraObjects: streamObj(20, secret)
        + streamObj(21, "BT (nested page secret) Tj ET"),
    }));
    expect(r.pagePieceInfo[0]).toEqual({
      application: "MyApp",
      page: 1,
      inline: true,
      hasPrivate: true,
      privateKind: "stream",
      privateObjectNum: 20,
      privateBytes: secret.length,
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("page private secret");
    const nested = extractPdfText(makePdf({
      pageExtra: "/PieceInfo<</MyApp<</Private<</Blob 21 0 R>>>>>>",
      extraObjects: streamObj(21, "BT (nested page secret) Tj ET"),
    }));
    expect(nested.text).not.toContain("nested page secret");
  });

  test("page pieceinfo bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/PieceInfo<</Missing 98 0 R/BadDate"
        + "<</LastModified 42/Private 97 0 R>>/NotDict 7>>",
      page2Extra: "/PieceInfo 42",
    }));
    expect(r.pagePieceInfo.map((p) => p.application))
      .toEqual(["Missing", "BadDate", "NotDict"]);
    expect(r.pagePieceInfo.every((p) => p.page === 1)).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 1 页 /PieceInfo /Missing 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 1 页 /PieceInfo /BadDate /LastModified 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 1 页 /PieceInfo /BadDate /Private 对象 97 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 1 页 /PieceInfo /NotDict 不是字典"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 2 页 /PieceInfo 不是字典"))).toBe(true);
  });

  test("ids name tree values classified by shape", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</IDS 10 0 R>>",
      page2Extra: "",
      extraObjects:
        "10 0 obj<</Names[(set-a)[3 0 R 4 0 R(captured) 60 0 R"
        + "<</Nested 1>>](set-b)(single)]/Kids[11 0 R]>>endobj\n"
        + "11 0 obj<</Names[(set-c)[4 0 R]]>>endobj\n"
        + "60 0 obj<</Type/Example>>endobj\n",
    }));
    expect(r.webCaptureIds).toEqual([
      {
        key: "set-a",
        pages: [1, 2],
        values: ["captured"],
        objectNums: [60],
        otherItems: 1,
      },
      { key: "set-b", values: ["single"] },
      { key: "set-c", pages: [2] },
    ]);
    expect(r.webCaptureUrls).toEqual([]);
  });

  test("urls name tree duplicate and bad pairs warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</URLS<</Names["
        + "(https://example.org/a)[(set-a)(set-b)]"
        + "(https://example.org/a)[(set-z)]"
        + "42[(set-x)](https://example.org/odd)]>>>>",
    }));
    expect(r.webCaptureUrls).toEqual([
      { key: "https://example.org/a", values: ["set-a", "set-b"] },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("/URLS 键 https://example.org/a 重复"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/URLS /Names 键不是字符串"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/URLS /Names 不是键值对"))).toBe(true);
  });

  test("capture name tree bad shapes and cycle warned", () => {
    const bad = extractPdfText(makePdf({
      catalogExtra: "/Names<</IDS 42/URLS 98 0 R>>",
    }));
    expect(bad.webCaptureIds).toEqual([]);
    expect(bad.webCaptureUrls).toEqual([]);
    expect(bad.warnings.some((w) =>
      w.includes("/IDS 名字树形状不合"))).toBe(true);
    expect(bad.warnings.some((w) =>
      w.includes("/URLS 名字树形状不合"))).toBe(true);
    const badNames = extractPdfText(makePdf({
      catalogExtra: "/Names 42",
    }));
    expect(badNames.warnings.some((w) =>
      w.includes("/Names 不是字典，网页捕获内容集未读")))
      .toBe(true);
    const cycle = extractPdfText(makePdf({
      catalogExtra: "/Names<</IDS 10 0 R>>",
      extraObjects:
        "10 0 obj<</Names[(set-a)[3 0 R](set-d)<</Dict 1>>]"
        + "/Kids[10 0 R 98 0 R]>>endobj\n",
    }));
    expect(cycle.webCaptureIds).toEqual([
      { key: "set-a", pages: [1] },
      { key: "set-d", valueKind: "dict" },
    ]);
    expect(cycle.warnings.some((w) =>
      w.includes("/IDS 名字树节点 10 重复出现"))).toBe(true);
    expect(cycle.warnings.some((w) =>
      w.includes("/IDS 名字树节点对象 98 不存在"))).toBe(true);
  });

  test("absent page pieceinfo and capture names default empty", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Dests<</Names[]>>>>",
    }));
    expect(r.pagePieceInfo).toEqual([]);
    expect(r.webCaptureIds).toEqual([]);
    expect(r.webCaptureUrls).toEqual([]);
    expect(r.warnings.some((w) => w.includes("PieceInfo"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("/IDS"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("/URLS"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("内容集未读"))).toBe(false);
  });

  test("inspect shows page pieceinfo and capture names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch251-"));
    const file = join(dir, "capture.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/Names<</IDS<</Names[(set-a)[3 0 R]]>>"
        + "/URLS<</Names[(https://example.org/a)[(set-a)]]>>>>",
      pageExtra: "/PieceInfo<</MyApp<</LastModified(D:20261218)"
        + "/Private(page-secret)>>>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("页级应用私有数据 1 个（只列不导出）");
    expect(out).toContain("网页捕获内容集 IDS 1 条");
    expect(out).toContain("URLS 1 条");
    expect(out).toContain(
      "第 1 页应用私有数据 MyApp（内嵌） 最后修改：2026-12-18");
    expect(out).toContain("私有数据：有（string；只列不导出）");
    expect(out).toContain("网页捕获内容集 IDS set-a 页 1（只列不抓取）");
    expect(out).toContain(
      "网页捕获内容集 URLS https://example.org/a 值：set-a（只列不抓取）");
    expect(out).not.toContain("page-secret");
  });
});
