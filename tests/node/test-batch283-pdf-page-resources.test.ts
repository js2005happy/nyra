// 第 283 批守卫：每页 /Resources 资源字典清单（假 PDF）。
// 按页序逐页列来源（本页/继承/无）/字典对象号/跨页
// 共享/类别资源名/ProcSet/未识别键；缺失/坏形状明示
// 不猜，只列不应用不渲染，未识别键嵌套流排除正文。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, extra = ""): string {
  return `${num} 0 obj<</Length ${content.length}${extra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(objects: string): Buffer {
  return Buffer.from("%PDF-1.7\n" + objects + "%%EOF\n", "latin1");
}

const CATALOG = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n";

function pages(kids: string, count: number, extra = ""): string {
  return `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}${extra}>>endobj\n`;
}

describe("batch283 pdf page resources", () => {
  test("own resources listed with categories and procset", () => {
    const content = "BT (page text) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R"
      + "/Resources<</ProcSet[/PDF/Text/ImageB]"
      + "/Font<</F1 60 0 R/F2 61 0 R>>"
      + "/XObject<</Im1 62 0 R>>/ExtGState<</GS1 63 0 R>>>>>>endobj\n"
      + streamObj(50, content)));
    expect(r.pageResources).toEqual([{
      page: 1, source: "own", sourceObjectNum: 3,
      procSet: ["PDF", "Text", "ImageB"],
      categories: [
        { category: "Font", names: ["F1", "F2"], total: 2 },
        { category: "XObject", names: ["Im1"], total: 1 },
        { category: "ExtGState", names: ["GS1"], total: 1 },
      ],
    }]);
  });

  test("inherited resources shared across pages marked", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2, "/Resources 70 0 R")
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "70 0 obj<</Font<</F1 60 0 R>>/ColorSpace<</CS1 61 0 R>>>>endobj\n"));
    expect(r.pageResources).toEqual([
      {
        page: 1, source: "inherited", objectNum: 70,
        sourceObjectNum: 2, sharedPages: [1, 2],
        categories: [
          { category: "Font", names: ["F1"], total: 1 },
          { category: "ColorSpace", names: ["CS1"], total: 1 },
        ],
      },
      {
        page: 2, source: "inherited", objectNum: 70,
        sourceObjectNum: 2, sharedPages: [1, 2],
        categories: [
          { category: "Font", names: ["F1"], total: 1 },
          { category: "ColorSpace", names: ["CS1"], total: 1 },
        ],
      },
    ]);
  });

  test("own resources win over inherited, none marked", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2, "/Resources<</Font<</FA 60 0 R>>>>")
      + "3 0 obj<</Type/Page/Parent 2 0 R"
      + "/Resources<</Font<</FB 61 0 R>>>>>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"));
    expect(r.pageResources[0]?.source).toBe("own");
    expect(r.pageResources[0]?.categories)
      .toEqual([{ category: "Font", names: ["FB"], total: 1 }]);
    expect(r.pageResources[1]?.source).toBe("inherited");
    expect(r.pageResources[1]?.categories)
      .toEqual([{ category: "Font", names: ["FA"], total: 1 }]);
    const bare = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"));
    expect(bare.pageResources)
      .toEqual([{ page: 1, source: "none", categories: [] }]);
  });

  test("all known categories listed in fixed order", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Resources<<"
      + "/Properties<</OC1 60 0 R>>/Shading<</Sh1 61 0 R>>"
      + "/Pattern<</P1 62 0 R>>/ColorSpace<</CS1 63 0 R>>"
      + "/ExtGState<</GS1 64 0 R>>/XObject<</Fm1 65 0 R>>"
      + "/Font<</F1 66 0 R>>>>>>endobj\n"));
    expect(r.pageResources[0]?.categories.map((c) => c.category))
      .toEqual(["Font", "XObject", "ExtGState", "ColorSpace",
        "Pattern", "Shading", "Properties"]);
  });

  test("custom keys listed by name only, nested stream excluded", () => {
    const content = "BT (real text) Tj ET";
    const secret = "BT (vendor secret) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R"
      + "/Resources<</Font<</F1 60 0 R>>/VendorData 80 0 R"
      + "/VendorNote(secret-value)/VendorList[1 2 3]>>>>endobj\n"
      + streamObj(50, content)
      + streamObj(80, secret)));
    expect(r.pageResources[0]?.customKeys).toEqual([
      { key: "VendorData", valueKind: "ref", objectNum: 80 },
      { key: "VendorNote", valueKind: "string" },
      { key: "VendorList", valueKind: "array", count: 3 },
    ]);
    expect(r.text).toContain("real text");
    expect(r.text).not.toContain("vendor secret");
    expect(JSON.stringify(r.pageResources))
      .not.toContain("secret-value");
  });

  test("missing and bad shapes warned, not guessed", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R 5 0 R", 3)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Resources 98 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Resources/Foo>>endobj\n"
      + "5 0 obj<</Type/Page/Parent 2 0 R/Resources<<"
      + "/ProcSet[/PDF 123]/Font/Foo/Pattern 99 0 R>>>>>>endobj\n"));
    expect(r.pageResources[0]).toEqual({
      page: 1, source: "own", objectNum: 98,
      sourceObjectNum: 3, categories: [],
    });
    expect(r.pageResources[1]?.categories).toEqual([]);
    expect(r.pageResources[2]?.procSet).toBeUndefined();
    expect(r.pageResources[2]?.categories).toEqual([
      { category: "Font", names: [], total: 0 },
      { category: "Pattern", names: [], total: 0 },
    ]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Resources 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 2 页 /Resources 不是字典"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 3 页 /ProcSet 不是名字数组"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 3 页 /Resources /Font 不是字典或引用缺失"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 3 页 /Resources /Pattern 不是字典或引用缺失"))).toBe(true);
  });

  test("category names capped at 100 with total kept", () => {
    const fonts = Array.from({ length: 105 },
      (_, i) => `/F${i} ${100 + i} 0 R`).join("");
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + `3 0 obj<</Type/Page/Parent 2 0 R/Resources<</Font<<${fonts}>>>>>>endobj\n`));
    const font = r.pageResources[0]?.categories[0];
    expect(font?.total).toBe(105);
    expect(font?.names.length).toBe(100);
    expect(font?.names[0]).toBe("F0");
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Resources /Font 超过 100 个"))).toBe(true);
  });

  test("inspect shows page resources", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch283-"));
    const file = join(dir, "page-resources.pdf");
    writeFileSync(file, makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2, "/Resources 70 0 R")
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "70 0 obj<</ProcSet[/PDF/Text]/Font<</F1 60 0 R/F2 61 0 R>>>>endobj\n"));
    const out = await inspectPdf(file);
    expect(out).toContain("页资源字典 2 页");
    expect(out).toContain(
      "- 第 1 页资源字典 继承自 #2 #70 与第 2 页共享"
      + " ProcSet PDF、Text：Font 2 个（F1、F2）"
      + "（只列不应用不渲染）");
    expect(out).toContain(
      "- 第 2 页资源字典 继承自 #2 #70 与第 1 页共享"
      + " ProcSet PDF、Text：Font 2 个（F1、F2）"
      + "（只列不应用不渲染）");
  });
});
