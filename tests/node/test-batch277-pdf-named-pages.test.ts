// 第 277 批守卫：/Names /Pages 命名页与未识别名字树键
// （假 PDF）。只列不跳转，未识别键只列名不列值，坏形状
// 明示，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(opts: {
  catalogExtra?: string;
  page2?: boolean;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[3 0 R${opts.page2 ? " 4 0 R" : ""}]`
    + `/Count ${opts.page2 ? 2 : 1}>>endobj\n`
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  if (opts.page2) {
    body += "4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch277 pdf named pages", () => {
  test("named pages resolved to page numbers", () => {
    const r = extractPdfText(makePdf({
      page2: true,
      catalogExtra: "/Names<</Pages<</Names[(cover)3 0 R"
        + "(appendix)4 0 R]>>>>",
    }));
    expect(r.namedPages).toEqual([
      { key: "cover", objectNum: 3, page: 1, type: "Page" },
      { key: "appendix", objectNum: 4, page: 2, type: "Page" },
    ]);
    expect(r.nameTreeCustomKeys).toBeUndefined();
  });

  test("kids walked, inline page dict listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Pages 10 0 R>>",
      extraObjects:
        "10 0 obj<</Names[(a)3 0 R]/Kids[11 0 R]>>endobj\n"
        + "11 0 obj<</Names[(b)<</Type/Page>>]>>endobj\n",
    }));
    expect(r.namedPages).toEqual([
      { key: "a", objectNum: 3, page: 1, type: "Page" },
      { key: "b", type: "Page" },
    ]);
  });

  test("page outside page tree warned, type kept", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Pages<</Names[(orphan)20 0 R]>>>>",
      extraObjects: "20 0 obj<</Type/Page>>endobj\n",
    }));
    expect(r.namedPages).toEqual([
      { key: "orphan", objectNum: 20, type: "Page" },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("/Pages orphan 对象 20 不在页树内"))).toBe(true);
  });

  test("non-page type warned and kept verbatim", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Pages<</Names[(odd)20 0 R]>>>>",
      extraObjects: "20 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n",
    }));
    expect(r.namedPages).toEqual([
      { key: "odd", objectNum: 20, type: "Pages" },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("/Pages odd /Type 不是 Page（Pages）"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/Pages odd 对象 20 不在页树内"))).toBe(true);
  });

  test("missing object and bad shapes warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Pages<</Names[(gone)98 0 R"
        + "(num)42(str)(hello)]>>>>",
    }));
    expect(r.namedPages).toEqual([
      { key: "gone", objectNum: 98 },
      { key: "num", valueKind: "number" },
      { key: "str", valueKind: "string" },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("/Pages gone 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/Pages num 不是页字典"))).toBe(true);
  });

  test("unknown name tree keys listed by name only", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Pages<</Names[(a)3 0 R]>>"
        + "/VendorTree<</Names[(x)(secret-value)]>>"
        + "/Dests<</Names[]>>>>",
    }));
    expect(r.nameTreeCustomKeys).toEqual(["VendorTree"]);
    expect(JSON.stringify(r.nameTreeCustomKeys))
      .not.toContain("secret-value");
    expect(r.namedPages).toEqual([
      { key: "a", objectNum: 3, page: 1, type: "Page" },
    ]);
  });

  test("absent pages tree defaults empty, known keys not custom", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Dests<</Names[]>>"
        + "/EmbeddedFiles<</Names[]>>>>",
    }));
    expect(r.namedPages).toEqual([]);
    expect(r.nameTreeCustomKeys).toBeUndefined();
    const bare = extractPdfText(makePdf());
    expect(bare.namedPages).toEqual([]);
    expect(bare.nameTreeCustomKeys).toBeUndefined();
  });

  test("inspect shows named pages and custom keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch277-"));
    const file = join(dir, "named-pages.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/Names<</Pages<</Names[(cover)3 0 R]>>"
        + "/VendorTree<</Names[]>>>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("命名页 1 个");
    expect(out).toContain("未识别名字树 1 个（只列名）");
    expect(out).toContain("命名页 cover #3 第 1 页 Page（只列不跳转）");
    expect(out).toContain("未识别名字树键（只列名不列值）：VendorTree");
  });
});
