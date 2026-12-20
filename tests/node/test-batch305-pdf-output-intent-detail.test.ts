// 第 305 批守卫：Catalog /OutputIntents 细节只读列明
// （假 PDF）。条目对象号/内嵌、/Type、ICC 编码字节/过滤器/
// 解码参数有无、/DestOutputProfileRef 与未识别键只列名，
// 嵌套流不冒充正文，只列不应用色彩管理不导出 ICC。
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

describe("batch305 pdf output intent detail", () => {
  test("referenced intent with icc encoding filters and custom keys", () => {
    const icc = "BT (icc fake) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/OutputIntent/S/GTS_PDFX"
        + "/OutputConditionIdentifier(FOGRA39)"
        + "/DestOutputProfile 20 0 R/VendorNote(secret)>>endobj\n"
        + streamObj(20, icc,
          "/N 4/Alternate/DeviceCMYK/Filter/FlateDecode"
          + "/DecodeParms<</Predictor 12>>/VendorIccKey 7"),
    }));
    expect(r.outputIntents).toEqual([{
      objectNum: 10,
      type: "OutputIntent",
      subtype: "GTS_PDFX",
      outputConditionIdentifier: "FOGRA39",
      profileObjectNum: 20,
      // 假 ICC 声明 FlateDecode 却非真压缩流：解压后字节
      // 缺省明示，字典细节照列（第 305 批）。
      profileComponents: 4,
      profileAlternate: "DeviceCMYK",
      profileEncodedBytes: icc.length,
      profileFilters: ["FlateDecode"],
      profileHasDecodeParms: true,
      profileCustomKeys: ["VendorIccKey"],
      customKeys: ["VendorNote"],
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("icc fake");
    expect(r.text).not.toContain("secret");
  });

  test("inline intent with profile ref object and inline ref", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</S/GTS_PDFA1"
        + "/DestOutputProfileRef 21 0 R>>"
        + "<</S/GTS_PDFX/DestOutputProfileRef<</Note(x)>>>>]",
      extraObjects: "21 0 obj<</Note(profile ref)>>endobj\n",
    }));
    expect(r.outputIntents).toEqual([
      { inline: true, subtype: "GTS_PDFA1", profileRefObjectNum: 21 },
      { inline: true, subtype: "GTS_PDFX", profileRefInline: true },
    ]);
  });

  test("unknown type listed as-is with warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</Type/MagicIntent/S/GTS_PDFX>>]",
    }));
    expect(r.outputIntents[0]?.type).toBe("MagicIntent");
    expect(r.warnings.some((w) => w.includes("MagicIntent")
      && w.includes("不是 OutputIntent"))).toBe(true);
  });

  test("bad icc dict fields warned and omitted", () => {
    const icc = "iccbytes";
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</S/GTS_PDFX"
        + "/DestOutputProfile 20 0 R>>]",
      extraObjects:
        `20 0 obj<</N 0/Alternate 9/Length -3/Filter 42`
        + `/Length1 ${icc.length}>>stream\n${icc}\nendstream endobj\n`,
    }));
    const oi = r.outputIntents[0];
    expect(oi?.profileComponents).toBeUndefined();
    expect(oi?.profileAlternate).toBeUndefined();
    expect(oi?.profileEncodedBytes).toBeUndefined();
    expect(oi?.profileFilters).toBeUndefined();
    expect(oi?.profileCustomKeys).toEqual(["Length1"]);
    expect(r.warnings.some((w) => w.includes("ICC /N 不是正整数")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("ICC /Length 不是非负整数")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("ICC /Filter 形状认不出")))
      .toBe(true);
  });

  test("filter array and dp abbreviation", () => {
    const icc = "iccbytes";
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</S/GTS_PDFX"
        + "/DestOutputProfile 20 0 R>>]",
      extraObjects: streamObj(20, icc,
        "/N 3/Filter[/ASCII85Decode/FlateDecode]/DP null"),
    }));
    expect(r.outputIntents[0]?.profileFilters)
      .toEqual(["ASCII85Decode", "FlateDecode"]);
    expect(r.outputIntents[0]?.profileHasDecodeParms).toBe(true);
    expect(r.outputIntents[0]?.profileCustomKeys).toBeUndefined();
  });

  test("custom key nested stream excluded from text", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</S/GTS_PDFX"
        + "/VendorBlob 22 0 R>>]",
      extraObjects: streamObj(22, "BT (vendor fake) Tj ET"),
    }));
    expect(r.outputIntents[0]?.customKeys).toEqual(["VendorBlob"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor fake");
  });

  test("bad profile ref shape and missing profile warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OutputIntents[<</S/GTS_PDFX"
        + "/DestOutputProfileRef 7/DestOutputProfile 99 0 R>>]",
    }));
    expect(r.outputIntents[0]?.profileRefObjectNum).toBeUndefined();
    expect(r.outputIntents[0]?.profileRefInline).toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("/DestOutputProfileRef 形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在")))
      .toBe(true);
  });

  test("inspect shows intent detail", async () => {
    const icc = "iccbytes";
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch305-"));
    const file = join(dir, "intent.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/OutputIntents[10 0 R]",
      extraObjects:
        "10 0 obj<</Type/OutputIntent/S/GTS_PDFX"
        + "/DestOutputProfile 20 0 R/VendorNote(x)>>endobj\n"
        + streamObj(20, icc, "/N 4/Filter/FlateDecode"),
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("输出意图 #10 OutputIntent GTS_PDFX");
    expect(out).toContain("编码 8 字节");
    expect(out).toContain("过滤器 FlateDecode");
    expect(out).toContain("未识别键 VendorNote");
  });
});
