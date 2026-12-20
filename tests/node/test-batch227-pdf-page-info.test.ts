// 第 227 批守卫：PDF 每页几何与页码标签（假 PDF，只读）。
// MediaBox/CropBox/Rotate 从页树祖先继承，其余框只认本页；
// /PageLabels 数字树按样式/前缀/起始值算显示页码；
// 形状不合明示警告并缺省，不猜尺寸与标签。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

/** pagesExtra[i] 拼进第 i 页字典，catalogExtra 拼进 Catalog，
 *  pagesNodeExtra 拼进 /Pages 节点，extraObjects 为附加对象。 */
function makePdf(opts: {
  pageCount?: number;
  pagesExtra?: string[];
  catalogExtra?: string;
  pagesNodeExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const count = opts.pageCount ?? 1;
  const kids = Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(" ");
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}${opts.pagesNodeExtra ?? ""}>>endobj\n`;
  for (let i = 0; i < count; i++) {
    body += `${3 + i} 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.pagesExtra?.[i] ?? ""}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch227 pdf page info", () => {
  test("boxes inherit from pages node and rotate swaps display size", () => {
    const r = extractPdfText(makePdf({
      pageCount: 2,
      pagesNodeExtra: "/MediaBox[0 0 612 792]/Rotate 90",
      pagesExtra: [
        "/CropBox[10 10 602 782]/TrimBox[20 20 592 772]",
        "/Rotate 0/UserUnit 2",
      ],
    }));
    expect(r.pages).toEqual([
      {
        page: 1,
        mediaBox: [0, 0, 612, 792],
        cropBox: [10, 10, 602, 782],
        trimBox: [20, 20, 592, 772],
        rotate: 90,
        widthPt: 772,
        heightPt: 592,
      },
      {
        page: 2,
        mediaBox: [0, 0, 612, 792],
        rotate: 0,
        userUnit: 2,
        widthPt: 1224,
        heightPt: 1584,
      },
    ]);
  });

  test("page labels roman prefix then decimal restart", () => {
    const r = extractPdfText(makePdf({
      pageCount: 5,
      catalogExtra: "/PageLabels<</Nums[0<</S/r/P(front-)/St 3>>"
        + "2<</S/D/St 1>>]>>",
    }));
    expect(r.pages.map((p) => p.label)).toEqual(
      ["front-iii", "front-iv", "1", "2", "3"]);
  });

  test("letter labels repeat and prefix only range", () => {
    const r = extractPdfText(makePdf({
      pageCount: 4,
      catalogExtra: "/PageLabels<</Nums[0<</S/A/St 26>>"
        + "2<</P(appendix)>>]>>",
    }));
    // 26=Z，27=AA（同字母重复），无 /S 只有前缀
    expect(r.pages.map((p) => p.label)).toEqual(
      ["Z", "AA", "appendix", "appendix"]);
  });

  test("label number tree kids and indirect boxes", () => {
    const r = extractPdfText(makePdf({
      pageCount: 3,
      catalogExtra: "/PageLabels 60 0 R",
      pagesExtra: ["/MediaBox 61 0 R", "", ""],
      extraObjects:
        "60 0 obj<</Kids[62 0 R 63 0 R]>>endobj\n"
        + "61 0 obj[0 0 595 842]endobj\n"
        + "62 0 obj<</Limits[0 1]/Nums[0<</S/R>>]>>endobj\n"
        + "63 0 obj<</Limits[2 2]/Nums[2<</S/D/P(p.)/St 10>>]>>endobj\n",
    }));
    expect(r.pages.map((p) => p.label)).toEqual(["I", "II", "p.10"]);
    expect(r.pages[0]?.mediaBox).toEqual([0, 0, 595, 842]);
    expect(r.pages[0]?.widthPt).toBe(595);
    expect(r.pages[1]?.mediaBox).toBeUndefined();
  });

  test("bad box rotate and label style warn and omit", () => {
    const r = extractPdfText(makePdf({
      pageCount: 2,
      catalogExtra: "/PageLabels<</Nums[0<</S/X>>1<</S/D/St 0>>]>>",
      pagesExtra: [
        "/MediaBox[0 0 612]/Rotate 45",
        "/MediaBox[0 0 -5 100]/UserUnit -1",
      ],
    }));
    expect(r.pages[0]?.mediaBox).toBeUndefined();
    expect(r.pages[0]?.rotate).toBe(45);
    expect(r.pages[0]?.widthPt).toBeUndefined();
    expect(r.pages[1]?.mediaBox).toBeUndefined();
    expect(r.pages[1]?.userUnit).toBeUndefined();
    expect(r.pages.map((p) => p.label)).toEqual([undefined, undefined]);
    expect(r.warnings.some((w) => w.includes("/MediaBox 形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("不是 90 的倍数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("宽高不为正"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("页码标签样式认不出"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("页码标签起始值不合"))).toBe(true);
  });

  test("no page labels leaves label unset and no tree warns", () => {
    const r = extractPdfText(makePdf({
      pagesNodeExtra: "/MediaBox[0 0 612 792]",
    }));
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]?.label).toBeUndefined();
    const noTree = extractPdfText(Buffer.from(
      "%PDF-1.7\n"
      + streamObj(5, "BT (orphan) Tj ET")
      + "1 0 obj<</Type/Catalog/PageLabels<</Nums[0<</S/D>>]>>>>endobj\n"
      + "%%EOF\n",
      "latin1",
    ));
    expect(noTree.pages).toEqual([]);
    expect(noTree.warnings.some((w) => w.includes("页码标签未读"))).toBe(true);
  });

  test("inspect pdf shows page geometry and labels", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch227-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, makePdf({
      pageCount: 2,
      catalogExtra: "/PageLabels<</Nums[0<</S/r>>1<</S/D>>]>>",
      pagesNodeExtra: "/MediaBox[0 0 612 792]",
      pagesExtra: ["", "/Rotate 90"],
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 页面几何：2 页，带页码标签 2 页");
    expect(out).toContain("- 第 1 页 标签 i 612×792 pt MediaBox [0 0 612 792]");
    expect(out).toContain("- 第 2 页 标签 1 792×612 pt 旋转 90°");
  });
});
