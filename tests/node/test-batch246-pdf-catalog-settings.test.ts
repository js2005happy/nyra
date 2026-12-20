// 第 246 批守卫：Catalog 文档设置/输出意图/文章线索只读列明
// （假 PDF）。偏好类型校验、未知枚举原样列、ICC 只计数不
// 导出且流不冒充正文、bead 链/成环/未挂载不猜。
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
  twoPages?: boolean;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`;
  if (opts.twoPages) {
    body += "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  } else {
    body += "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch246 pdf catalog settings output intents threads", () => {
  test("catalog version page mode layout uri needs rendering", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Version/1.7/PageMode/UseOutlines"
        + "/PageLayout/TwoPageRight"
        + "/URI<</Base(https://example.com/docs/)>>/NeedsRendering true",
    }));
    expect(r.catalogVersion).toBe("1.7");
    expect(r.pageMode).toBe("UseOutlines");
    expect(r.pageLayout).toBe("TwoPageRight");
    expect(r.uriBase).toBe("https://example.com/docs/");
    expect(r.needsRendering).toBe(true);
    expect(r.outputIntents).toEqual([]);
    expect(r.threads).toEqual([]);
  });

  test("unknown enum listed as-is with warning, bad shapes ignored", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PageMode/UseMagic/PageLayout 42"
        + "/URI<</Base 7>>/NeedsRendering/yes",
    }));
    expect(r.pageMode).toBe("UseMagic");
    expect(r.pageLayout).toBeUndefined();
    expect(r.uriBase).toBeUndefined();
    expect(r.needsRendering).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("PageMode")
      && w.includes("UseMagic"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/PageLayout 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/NeedsRendering 形状不合")))
      .toBe(true);
  });

  test("viewer preferences typed keys and custom unknown keys", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<</HideToolbar true"
        + "/DisplayDocTitle true/Direction/R2L"
        + "/NonFullScreenPageMode/UseThumbs/PrintScaling/None"
        + "/Duplex/DuplexFlipLongEdge/PickTrayByPDFSize false"
        + "/PrintPageRange[0 2 4 4]/NumCopies 3"
        + "/FutureKey/SomeName/OtherNote(hello)>>",
    }));
    expect(r.viewerPreferences).toEqual({
      inline: true,
      hideToolbar: true,
      displayDocTitle: true,
      direction: "R2L",
      nonFullScreenPageMode: "UseThumbs",
      printScaling: "None",
      duplex: "DuplexFlipLongEdge",
      pickTrayByPdfSize: false,
      printPageRange: [0, 2, 4, 4],
      numCopies: 3,
      custom: { FutureKey: "SomeName", OtherNote: "hello" },
      customKeys: ["FutureKey", "OtherNote"],
    });
  });

  test("viewer preferences bad types ignored with warnings", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<</HideToolbar/yes"
        + "/Direction/Diagonal/PrintPageRange[0 2 4]"
        + "/NumCopies 0>>",
    }));
    expect(r.viewerPreferences?.hideToolbar).toBeUndefined();
    expect(r.viewerPreferences?.direction).toBe("Diagonal");
    expect(r.viewerPreferences?.printPageRange).toBeUndefined();
    expect(r.viewerPreferences?.numCopies).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("HideToolbar 不是布尔")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("Direction")
      && w.includes("Diagonal"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("PrintPageRange"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("NumCopies"))).toBe(true);
  });

  test("output intents with icc profile counted not exported", () => {
    const icc = "BT (icc fake) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</Type/OutputIntent/S/GTS_PDFX"
        + "/OutputConditionIdentifier(FOGRA39)"
        + "/OutputCondition(Coated FOGRA39)"
        + "/RegistryName(http://www.color.org)"
        + "/Info(Coated FOGRA39 (ISO 12647-2:2004))"
        + "/DestOutputProfile 20 0 R>>]",
      extraObjects: streamObj(20, icc, "/N 4/Alternate/DeviceCMYK"),
    }));
    expect(r.outputIntents).toEqual([{
      inline: true,
      type: "OutputIntent",
      subtype: "GTS_PDFX",
      outputConditionIdentifier: "FOGRA39",
      outputCondition: "Coated FOGRA39",
      registryName: "http://www.color.org",
      info: "Coated FOGRA39 (ISO 12647-2:2004)",
      profileObjectNum: 20,
      profileBytes: icc.length,
      profileEncodedBytes: icc.length,
      profileComponents: 4,
      profileAlternate: "DeviceCMYK",
    }]);
    // ICC 流字节含 Tj 也不冒充页面文本。
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("icc fake");
  });

  test("output intents bad shapes and missing profile warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</S 9/DestOutputProfile 99 0 R>> 42]",
    }));
    expect(r.outputIntents).toEqual([{ inline: true }]);
    expect(r.warnings.some((w) => w.includes("/S 不是名字"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("条目形状不合"))).toBe(true);
    const r2 = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents<</S/GTS_PDFA1>>",
    }));
    expect(r2.outputIntents).toEqual([]);
    expect(r2.warnings.some((w) => w.includes("不是数组"))).toBe(true);
  });

  test("article thread bead chain pages and info", () => {
    const r = extractPdfText(makePdf({
      twoPages: true,
      catalogExtra: "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R/I<</Title(Story)"
        + "/Author(Ann)/CreationDate(D:20261218090000Z)>>>>endobj\n"
        + "11 0 obj<</Type/Bead/T 10 0 R/N 12 0 R/V 13 0 R"
        + "/P 3 0 R/R[0 0 100 100]>>endobj\n"
        + "12 0 obj<</Type/Bead/T 10 0 R/N 13 0 R/V 11 0 R"
        + "/P 4 0 R/R[0 0 100 100]>>endobj\n"
        + "13 0 obj<</Type/Bead/T 10 0 R/N 11 0 R/V 12 0 R"
        + "/P 4 0 R/R[0 100 100 200]>>endobj\n",
    }));
    expect(r.threads).toEqual([{
      objectNum: 10,
      type: "Thread",
      title: "Story",
      author: "Ann",
      creationDate: "2026-12-18T09:00:00Z",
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
          page: 2, pageObjectNum: 4, rect: [0, 0, 100, 100],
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

  test("thread cycle unattached and missing bead warned", async () => {
    const pdf = makePdf({
      catalogExtra: "/PageMode/UseThumbs"
        + "/ViewerPreferences<</HideMenubar true>>"
        + "/OutputIntents[<</S/GTS_PDFA1"
        + "/OutputConditionIdentifier(sRGB)>>]"
        + "/Threads[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/Thread/F 11 0 R/I<</Title(Loop)>>>>endobj\n"
        + "11 0 obj<</Type/Bead/T 10 0 R/N 12 0 R/P 3 0 R>>endobj\n"
        + "12 0 obj<</Type/Bead/T 10 0 R/N 12 0 R/P 99 0 R>>endobj\n"
        + "20 0 obj<</Type/Thread/I<</Title(Orphan)>>>>endobj\n",
    });
    const r = extractPdfText(pdf);
    expect(r.threads.length).toBe(2);
    expect(r.threads[0]).toMatchObject({
      title: "Loop", beadCount: 2, pages: [1],
    });
    expect(r.threads[1]).toMatchObject({
      title: "Orphan", beadCount: 0, pages: [], unattached: true,
    });
    expect(r.warnings.some((w) => w.includes("成环"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("不在页树"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("无 /F 首 bead"))).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch246-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf);
    const out = await inspectPdf(path);
    expect(out).toContain("文档设置");
    expect(out).toContain("PageMode UseThumbs");
    expect(out).toContain("输出意图 1 个");
    expect(out).toContain("文章线索 2 条");
    expect(out).toContain("HideMenubar=true");
    expect(out).toContain("GTS_PDFA1");
    expect(out).toContain("Loop");
    expect(out).toContain("未挂 Catalog");
  });
});
