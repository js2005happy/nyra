// 第 306 批守卫：Catalog /ViewerPreferences 细节只读列明
// （假 PDF）。对象号/内嵌标记、未识别键全形态只列名
// （字典/引用形态此前静默丢弃）、嵌套流不冒充正文，
// 只列不应用。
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
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + (opts.extraObjects ?? "")
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch306 pdf viewer preferences detail", () => {
  test("referenced preferences carry object number", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences 10 0 R",
      extraObjects: "10 0 obj<</HideToolbar true/Direction/R2L"
        + "/NumCopies 2>>endobj\n",
    }));
    expect(r.viewerPreferences).toEqual({
      objectNum: 10,
      hideToolbar: true,
      direction: "R2L",
      numCopies: 2,
    });
  });

  test("inline preferences custom values and custom keys", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<</FitWindow true"
        + "/FutureKey/SomeName/OtherNote(hello)/Level 3"
        + "/Tags[/A/B]>>",
    }));
    expect(r.viewerPreferences).toEqual({
      inline: true,
      fitWindow: true,
      custom: {
        FutureKey: "SomeName",
        OtherNote: "hello",
        Level: "3",
        Tags: "A, B",
      },
      customKeys: ["FutureKey", "OtherNote", "Level", "Tags"],
    });
  });

  test("dict unknown key name only and nested stream excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<</HideMenubar true"
        + "/Vendor<</Inner 20 0 R/Note(secret)>>>>",
      extraObjects: streamObj(20, "BT (vendor fake) Tj ET"),
    }));
    expect(r.viewerPreferences).toEqual({
      inline: true,
      hideMenubar: true,
      customKeys: ["Vendor"],
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor fake");
    expect(r.text).not.toContain("secret");
  });

  test("ref unknown key name only and stream excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<</Vendor 20 0 R>>",
      extraObjects: streamObj(20, "BT (ref fake) Tj ET"),
    }));
    expect(r.viewerPreferences).toEqual({
      inline: true,
      customKeys: ["Vendor"],
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("ref fake");
  });

  test("array unknown key nested stream excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<</Vendor[20 0 R]>>",
      extraObjects: streamObj(20, "BT (array fake) Tj ET"),
    }));
    expect(r.viewerPreferences).toEqual({
      inline: true,
      custom: { Vendor: "?" },
      customKeys: ["Vendor"],
    });
    expect(r.text).not.toContain("array fake");
  });

  test("missing bad shape and empty preferences", () => {
    const missing = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences 99 0 R",
    }));
    expect(missing.viewerPreferences).toBeUndefined();
    expect(missing.warnings.some((w) =>
      w.includes("/ViewerPreferences 形状不合或引用缺失"))).toBe(true);
    const bad = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences 42",
    }));
    expect(bad.viewerPreferences).toBeUndefined();
    expect(bad.warnings.some((w) =>
      w.includes("/ViewerPreferences 形状不合或引用缺失"))).toBe(true);
    const empty = extractPdfText(makePdf({
      catalogExtra: "/ViewerPreferences<<>>",
    }));
    expect(empty.viewerPreferences).toEqual({ inline: true });
    const absent = extractPdfText(makePdf());
    expect(absent.viewerPreferences).toBeUndefined();
  });

  test("unknown keys capped at 100 with warning", () => {
    const keys = Array.from({ length: 105 }, (_, i) =>
      `/K${i} ${i}`).join("");
    const r = extractPdfText(makePdf({
      catalogExtra: `/ViewerPreferences<<${keys}>>`,
    }));
    expect(r.viewerPreferences?.customKeys?.length).toBe(100);
    expect(Object.keys(r.viewerPreferences?.custom ?? {}).length)
      .toBe(100);
    expect(r.warnings.some((w) =>
      w.includes("ViewerPreferences 未知键超过 100 个"))).toBe(true);
  });

  test("inspect shows object and name-only keys", async () => {
    const pdf = makePdf({
      catalogExtra: "/ViewerPreferences 10 0 R",
      extraObjects: "10 0 obj<</HideToolbar true"
        + "/Vendor<</Note(secret)>>/FutureKey/SomeName>>endobj\n",
    });
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch306-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf);
    const out = await inspectPdf(path);
    expect(out).toContain("ViewerPreferences：对象 #10");
    expect(out).toContain("HideToolbar=true");
    expect(out).toContain("FutureKey=SomeName");
    expect(out).toContain("未识别键：Vendor");
    expect(out).not.toContain("secret");
  });
});
