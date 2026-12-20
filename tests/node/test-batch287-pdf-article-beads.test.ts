// 第 287 批守卫：PDF 文章线索 bead 逐条清单（假 PDF）。
// 线索对象号/内嵌/Type、未识别键只列名、bead 的
// /T//N//V//P//R 明细，只列不跟随阅读，形状不合明示。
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
  extraObjects?: string;
} = {}): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + (opts.extraObjects ?? "")
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch287 pdf article beads", () => {
  test("bead chain details rect pages and links", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R/I<</Title(Story)>>>>endobj\n"
        + "11 0 obj<</Type/Bead/T 10 0 R/N 12 0 R/V 13 0 R"
        + "/P 3 0 R/R[0 0 100 100]>>endobj\n"
        + "12 0 obj<</Type/Bead/T 10 0 R/N 13 0 R/V 11 0 R"
        + "/P 4 0 R/R[10.5 20 110 220]>>endobj\n"
        + "13 0 obj<</Type/Bead/T 10 0 R/N 11 0 R/V 12 0 R"
        + "/P 4 0 R/R[0 100 100 200]>>endobj\n",
    }));
    expect(r.threads).toEqual([{
      objectNum: 10,
      type: "Thread",
      title: "Story",
      beadCount: 3,
      beads: [
        {
          objectNum: 11, type: "Bead", threadObjectNum: 10,
          nextObjectNum: 12, prevObjectNum: 13,
          page: 1, pageObjectNum: 3, rect: [0, 0, 100, 100],
        },
        {
          objectNum: 12, type: "Bead", threadObjectNum: 10,
          nextObjectNum: 13, prevObjectNum: 11,
          page: 2, pageObjectNum: 4, rect: [10.5, 20, 110, 220],
        },
        {
          objectNum: 13, type: "Bead", threadObjectNum: 10,
          nextObjectNum: 11, prevObjectNum: 12,
          page: 2, pageObjectNum: 4, rect: [0, 100, 100, 200],
        },
      ],
      pages: [1, 2],
    }]);
  });

  test("inline thread and inline bead listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[<</F<</Type/Bead/P 4 0 R"
        + "/R[1 2 3 4]>>/I<</Title(Inline)>>>>]",
    }));
    expect(r.threads).toEqual([{
      inline: true,
      title: "Inline",
      beadCount: 1,
      beads: [{
        inline: true, type: "Bead", page: 2, pageObjectNum: 4,
        rect: [1, 2, 3, 4],
      }],
      pages: [2],
    }]);
  });

  test("unknown types listed as-is and custom keys names only", () => {
    const secret = "BT (bead secret) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/StoryThread/F 11 0 R"
        + "/VendorNote(hidden thread value)"
        + "/I<</Title(T)/EditorNote(hidden info value)>>>>endobj\n"
        + "11 0 obj<</Type/BeadLike/T 10 0 R/P 3 0 R"
        + "/VendorStream 20 0 R>>endobj\n"
        + streamObj(20, secret),
    }));
    expect(r.threads[0]?.type).toBe("StoryThread");
    expect(r.threads[0]?.customKeys).toEqual(["VendorNote"]);
    expect(r.threads[0]?.infoCustomKeys).toEqual(["EditorNote"]);
    expect(r.threads[0]?.beads[0]?.type).toBe("BeadLike");
    expect(r.threads[0]?.beads[0]?.customKeys)
      .toEqual(["VendorStream"]);
    expect(JSON.stringify(r.threads)).not.toContain("hidden");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("bead secret");
    expect(r.warnings.some((w) => w.includes("StoryThread"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("BeadLike"))).toBe(true);
  });

  test("bad rect and bad link shapes warned and omitted", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R>>endobj\n"
        + "11 0 obj<</Type/Bead/T/NotARef/V 7/P 3 0 R"
        + "/R[0 0 100]>>endobj\n",
    }));
    expect(r.threads[0]?.beads).toEqual([{
      objectNum: 11, type: "Bead", page: 1, pageObjectNum: 3,
    }]);
    expect(r.warnings.some((w) => w.includes("bead /T 不是引用")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("bead /V 不是引用")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("bead /R 不是四个有限数")))
      .toBe(true);
  });

  test("rect via indirect array and numbers", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R>>endobj\n"
        + "11 0 obj<</Type/Bead/P 3 0 R/R 21 0 R>>endobj\n"
        + "21 0 obj[5 6 7 8]endobj\n",
    }));
    expect(r.threads[0]?.beads[0]?.rect).toEqual([5, 6, 7, 8]);
  });

  test("page outside tree keeps page object num only", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R>>endobj\n"
        + "11 0 obj<</Type/Bead/P 99 0 R/R[0 0 1 1]>>endobj\n",
    }));
    expect(r.threads[0]?.beads[0]?.page).toBeUndefined();
    expect(r.threads[0]?.beads[0]?.pageObjectNum).toBe(99);
    expect(r.threads[0]?.pages).toEqual([]);
    expect(r.warnings.some((w) => w.includes("不在页树"))).toBe(true);
  });

  test("cycle and missing bead keep listed beads", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Threads[10 0 R 30 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R>>endobj\n"
        + "11 0 obj<</Type/Bead/N 12 0 R/P 3 0 R>>endobj\n"
        + "12 0 obj<</Type/Bead/N 12 0 R/P 4 0 R>>endobj\n"
        + "30 0 obj<</Type/Thread/F 99 0 R>>endobj\n",
    }));
    expect(r.threads[0]?.beadCount).toBe(2);
    expect(r.threads[0]?.beads.map((b) => b.objectNum))
      .toEqual([11, 12]);
    expect(r.threads[1]?.beadCount).toBe(0);
    expect(r.threads[1]?.beads).toEqual([]);
    expect(r.warnings.some((w) => w.includes("成环"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("bead 对象 99 不存在")))
      .toBe(true);
  });

  test("inspect shows thread and bead details", async () => {
    const pdf = makePdf({
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R/I<</Title(Story)>>>>endobj\n"
        + "11 0 obj<</Type/Bead/T 10 0 R/N 11 0 R/V 11 0 R"
        + "/P 3 0 R/R[0 0 100 100]/VendorKey(x)>>endobj\n",
    });
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch287-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf);
    const out = await inspectPdf(path);
    expect(out).toContain("文章线索 1 条（bead 1 个）");
    expect(out).toContain("文章线索 #10 Thread Story");
    expect(out).toContain("bead #11 Bead 第 1 页");
    expect(out).toContain("矩形 [0 0 100 100]");
    expect(out).toContain("未识别键 VendorKey");
    expect(out).toContain("只列不跟随");
  });
});
