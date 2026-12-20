// 第 315 批守卫：Catalog 根与 /AF、/OpenAction、/AA
// 根细节（假 PDF）。根对象号/键数对照/在场标准键、
// 多 Catalog 对象明示、AF 数组根原始条数、打开动作
// 根形态与类型、附加动作根触发键与未知触发只列名
// 且嵌套流排除正文，引用缺失与形状不合分别明示，
// inspect 展示。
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

function makePdf(catalogExtra: string, extraObjects = ""): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch315 pdf catalog root detail", () => {
  test("catalog root listed with key counts and present keys", () => {
    const r = extractPdfText(makePdf("/Lang(zh)/VendorKey 42"));
    expect(r.catalogRoot).toEqual({
      objectNum: 1,
      type: "Catalog",
      keyCount: 4,
      knownKeyCount: 3,
      customKeyCount: 1,
      presentKeys: ["Type", "Pages", "Lang"],
      catalogCount: 1,
    });
    expect(r.catalogCustomKeys?.map((e) => e.key)).toEqual(["VendorKey"]);
    expect(r.associatedFilesRoot).toBeUndefined();
    expect(r.openActionRoot).toBeUndefined();
    expect(r.catalogAdditionalActionsRoot).toBeUndefined();
  });

  test("referenced AF/OpenAction/AA roots listed with raw counts", () => {
    const r = extractPdfText(makePdf(
      "/AF 60 0 R/OpenAction 61 0 R/AA 62 0 R",
      "60 0 obj[<</Type/Filespec/F(a.txt)>>"
      + "<</Type/Filespec/F(b.txt)>>]endobj\n"
      + "61 0 obj<</S/GoTo/D[3 0 R/Fit]>>endobj\n"
      + "62 0 obj<</WC<</S/JavaScript/JS(app.alert\\(1\\))>>"
      + "/DS<</S/Named/N/Print>>>>endobj\n"));
    expect(r.associatedFilesRoot).toEqual({ objectNum: 60, entryCount: 2 });
    expect(r.openActionRoot).toEqual({
      objectNum: 61, valueKind: "dict", actionType: "GoTo", count: 2,
    });
    expect(r.catalogAdditionalActionsRoot).toEqual({
      objectNum: 62, triggerCount: 2, triggers: ["WC", "DS"],
    });
  });

  test("inline roots listed, open action array form", () => {
    const r = extractPdfText(makePdf(
      "/AF[]/OpenAction[3 0 R/FitH 10]/AA<</WP<</S/Named/N/NextPage>>>>"));
    expect(r.associatedFilesRoot).toEqual({ inline: true, entryCount: 0 });
    expect(r.openActionRoot).toEqual({
      inline: true, valueKind: "array", count: 3,
    });
    expect(r.catalogAdditionalActionsRoot).toEqual({
      inline: true, triggerCount: 1, triggers: ["WP"],
    });
  });

  test("multiple catalog objects listed, only first read", () => {
    const r = extractPdfText(makePdf("",
      "9 0 obj<</Type/Catalog/Pages 2 0 R/Lang(en)>>endobj\n"));
    expect(r.catalogRoot?.catalogCount).toBe(2);
    expect(r.catalogRoot?.otherObjectNums).toEqual([9]);
    expect(r.catalogRoot?.presentKeys).toEqual(["Type", "Pages"]);
    expect(r.warnings.some((w) => w.includes("2 个 /Type/Catalog 对象")))
      .toBe(true);
  });

  test("unknown AA trigger names only, nested stream excluded", () => {
    const r = extractPdfText(makePdf(
      "/AA<</WC<</S/Named/N/Print>>/VendorTrigger<</Blob 70 0 R>>>>",
      streamObj(70, "BT (vendor secret) Tj ET")));
    expect(r.catalogAdditionalActionsRoot?.customKeys)
      .toEqual(["VendorTrigger"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor secret");
  });

  test("missing root objects distinguished from bad shapes", () => {
    const r = extractPdfText(makePdf(
      "/AF 99 0 R/OpenAction 98 0 R/AA 97 0 R"));
    expect(r.associatedFilesRoot).toBeUndefined();
    expect(r.openActionRoot).toBeUndefined();
    expect(r.catalogAdditionalActionsRoot).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/AF 对象 99 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/OpenAction 对象 98 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/AA 对象 97 不存在")))
      .toBe(true);
  });

  test("bad root shapes warned once, roots absent", () => {
    const r = extractPdfText(makePdf("/AF/NotArray/OpenAction 42/AA 7"));
    expect(r.associatedFilesRoot).toBeUndefined();
    expect(r.openActionRoot).toBeUndefined();
    expect(r.catalogAdditionalActionsRoot).toBeUndefined();
    expect(r.warnings.filter((w) => w.includes("/AF 不是数组")))
      .toHaveLength(1);
    expect(r.warnings.some((w) => w.includes(
      "/OpenAction 不是动作字典或目标数组"))).toBe(true);
    expect(r.warnings.filter((w) => w.includes("/AA 不是字典")))
      .toHaveLength(1);
  });

  test("inspect pdf shows roots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch315-"));
    const path = join(dir, "roots.pdf");
    writeFileSync(path, makePdf(
      "/AF 60 0 R/OpenAction<</S/GoTo/D[3 0 R/Fit]>>"
      + "/AA<</WC<</S/Named/N/Print>>/VendorTrigger<</S/Named/N/X>>>>",
      "60 0 obj[<</Type/Filespec/F(a.txt)>>]endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("Catalog 根 #1键");
    expect(out).toContain("关联文件根 #60原始 1 条");
    expect(out).toContain("打开动作根（内嵌） GoTo");
    expect(out).toContain("附加动作根（内嵌）触发 2 个");
    expect(out).toContain("Catalog 根 #1 类型 Catalog");
    expect(out).toContain("关联文件根 #60 原始 1 条（只列不打开）");
    expect(out).toContain("打开动作根（内嵌） 形态 动作字典 类型 GoTo");
    expect(out).toContain("未知触发只列名：VendorTrigger");
  });
});
