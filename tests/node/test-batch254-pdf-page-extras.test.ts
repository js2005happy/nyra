// 第 254 批守卫：页级其余页键（/Group、/SeparationInfo、
// /TemplateInstantiated、/ID、/PZ、/LastModified、
// /Metadata、/B、/AF、/OutputIntents，假 PDF）。
// 只列不应用，页元数据流不冒充正文，坏形状明示，
// inspect 展示。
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
  pageExtra?: string;
  page2Extra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const twoPages = opts.page2Extra !== undefined;
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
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

describe("batch254 pdf page extras", () => {
  test("group and separation listed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/Group<</Type/Group/S/Transparency/CS/DeviceCMYK"
        + "/I true/K false/FutureKey(kept)>>"
        + "/SeparationInfo<</Pages[3 0 R 4 0 R]"
        + "/DeviceColorant/PANTONE#20123>>",
      page2Extra: "/Group<</S/Transparency/CS[/ICCBased 31 0 R]>>",
      extraObjects: streamObj(31, "BT (icc secret) Tj ET"),
    }));
    expect(r.pageExtras).toEqual([
      {
        page: 1,
        group: {
          subtype: "Transparency", colorSpace: "DeviceCMYK",
          isolated: true, knockout: false,
          custom: { FutureKey: "kept" },
        },
        separationInfo: { pages: [1, 2], deviceColorant: "PANTONE 123" },
      },
      {
        page: 2,
        group: { subtype: "Transparency", colorSpace: "ICCBased" },
      },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("icc secret");
  });

  test("template id zoom modified listed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/TemplateInstantiated(Invoice)/ID(page-1)/PZ 1.5"
        + "/LastModified(D:20261218093000+08'00')",
    }));
    expect(r.pageExtras).toEqual([{
      page: 1, templateInstantiated: "Invoice", id: "page-1",
      preferredZoom: 1.5, lastModified: "2026-12-18T09:30:00+08:00",
    }]);
  });

  test("page metadata counted stream excluded", () => {
    const xmp = "<x:xmpmeta>BT (meta secret) Tj ET</x:xmpmeta>";
    const r = extractPdfText(makePdf({
      pageExtra: "/Metadata 30 0 R",
      extraObjects: streamObj(30, xmp, "/Type/Metadata/Subtype/XML"),
    }));
    expect(r.pageExtras).toEqual([{
      page: 1, metadataObjectNum: 30, metadataBytes: xmp.length,
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("meta secret");
  });

  test("beads associated files output intents counted", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/B[40 0 R 41 0 R]/AF[42 0 R]"
        + "/OutputIntents[<</Type/OutputIntent/S/GTS_PDFX>>]",
      page2Extra: "/B<</T 43 0 R>>",
    }));
    expect(r.pageExtras).toEqual([
      {
        page: 1, beadCount: 2, associatedFileCount: 1,
        outputIntentCount: 1,
      },
      { page: 2, beadCount: 1 },
    ]);
  });

  test("bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/Group 42/SeparationInfo 42/PZ -1"
        + "/Metadata 98 0 R/B 42/AF 42/OutputIntents 42",
      page2Extra: "/Group<</S 42/CS 42/I(yes)>>"
        + "/SeparationInfo<</Pages[99 0 R]/DeviceColorant 42>>"
        + "/ID 42/LastModified 42",
    }));
    expect(r.pageExtras).toEqual([
      { page: 1 },
      { page: 2, group: {}, separationInfo: {} },
    ]);
    for (const frag of [
      "第 1 页 /Group 不是字典",
      "第 1 页 /SeparationInfo 不是字典",
      "第 1 页 /PZ 不是正数",
      "第 1 页 /Metadata 不是元数据流",
      "第 1 页 /B 不是数组",
      "第 1 页 /AF 不是数组",
      "第 1 页 /OutputIntents 不是数组",
      "第 2 页 /Group /S 形状不合",
      "第 2 页 /Group /CS 形状不合",
      "第 2 页 /Group /I 不是布尔",
      "第 2 页 /SeparationInfo /Pages 含非页树页引用",
      "第 2 页 /SeparationInfo /DeviceColorant 形状不合",
      "第 2 页 /ID 形状不合",
      "第 2 页 /LastModified 形状不合",
    ]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("absent page extras default empty", () => {
    const r = extractPdfText(makePdf({ pageExtra: "/Tabs/R" }));
    expect(r.pageExtras).toEqual([]);
    expect(r.warnings.some((w) => w.includes("/Group"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("/Metadata"))).toBe(false);
  });

  test("only pages with extra keys listed", () => {
    const r = extractPdfText(makePdf({
      page2Extra: "/PZ 2",
    }));
    expect(r.pageExtras).toEqual([{ page: 2, preferredZoom: 2 }]);
  });

  test("inspect shows page extras", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch254-"));
    const file = join(dir, "extras.pdf");
    writeFileSync(file, makePdf({
      pageExtra: "/Group<</S/Transparency/CS/DeviceRGB/I true>>"
        + "/ID(page-1)/PZ 1.5/B[40 0 R]",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("页级其余页键 1 页");
    expect(out).toContain(
      "第 1 页其余页键 透明度组 Transparency DeviceRGB 孤立=true"
      + " ID page-1 首选缩放 1.5 文章珠 1 个（只列不应用）");
  });
});
