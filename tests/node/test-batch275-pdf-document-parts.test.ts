// 第 275 批守卫：PDF Catalog /DPartRoot 文档部件层级
// （假 PDF，只列不应用）。记录层级/层级名/部件树/
// 起止页/DPM 元数据都列，未识别键只列名不列值；
// 形状不合明示警告不猜。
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
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch275 pdf document parts", () => {
  test("full root and nested parts with metadata listed", () => {
    const r = extractPdfText(makePdf(
      "/DPartRoot<</Type/DPartRoot/RecordLevel 2"
      + "/NodeNameList[(Job)(Set)]/VendorKey(secret-value)"
      + "/DPartRootNode 60 0 R>>",
      "60 0 obj<</Type/DPart/Start 3 0 R/End 4 0 R"
      + "/DPM<</JobName(Spring)/Copies 10>>"
      + "/DParts[61 0 R 3 0 R]>>endobj\n"
      + "61 0 obj<</Type/DPart/Parent 60 0 R"
      + "/Start 4 0 R/End 4 0 R>>endobj\n"));
    expect(r.documentPartRoot).toEqual({
      type: "DPartRoot",
      recordLevel: 2,
      nodeNames: ["Job", "Set"],
      customKeys: ["VendorKey"],
      parts: [
        {
          depth: 0, objectNum: 60, type: "DPart",
          startPage: 1, endPage: 2, pageChildren: 1,
          metadata: { JobName: "Spring", Copies: "10" },
        },
        {
          depth: 1, objectNum: 61, type: "DPart",
          startPage: 2, endPage: 2,
        },
      ],
    });
    expect(JSON.stringify(r.documentPartRoot))
      .not.toContain("secret-value");
  });

  test("indirect root keeps object number, inline part listed", () => {
    const r = extractPdfText(makePdf(
      "/DPartRoot 60 0 R",
      "60 0 obj<</Type/DPartRoot/RecordLevel 1"
      + "/DPartRootNode<</Type/DPart/Start 3 0 R>>>>endobj\n"));
    expect(r.documentPartRoot?.objectNum).toBe(60);
    expect(r.documentPartRoot?.parts).toEqual([{
      depth: 0, type: "DPart", startPage: 1,
    }]);
  });

  test("unknown types kept with warnings", () => {
    const r = extractPdfText(makePdf(
      "/DPartRoot<</Type/SomethingElse"
      + "/DPartRootNode<</Type/NotAPart>>>>"));
    expect(r.documentPartRoot?.type).toBe("SomethingElse");
    expect(r.documentPartRoot?.parts[0]?.type).toBe("NotAPart");
    expect(r.warnings.some((w) => w.includes("不是 DPartRoot")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("不是 DPart，"))).toBe(true);
  });

  test("bad root field shapes warned and omitted", () => {
    const r = extractPdfText(makePdf(
      "/DPartRoot<</Type(DPartRoot)/RecordLevel -1"
      + "/NodeNameList/NotAnArray"
      + "/DPartRootNode<</Type/DPart>>>>"));
    expect(r.documentPartRoot?.type).toBeUndefined();
    expect(r.documentPartRoot?.recordLevel).toBeUndefined();
    expect(r.documentPartRoot?.nodeNames).toBeUndefined();
    for (const key of ["Type", "RecordLevel", "NodeNameList"]) {
      expect(r.warnings.some((w) => w.includes(`/${key}`))).toBe(true);
    }
  });

  test("bad part shapes warned, not guessed", () => {
    const r = extractPdfText(makePdf(
      "/DPartRoot<</DPartRootNode<</Type/DPart"
      + "/Start 99 0 R/End/NotARef/DPM/NotADict"
      + "/DParts/NotAnArray>>>>"));
    expect(r.documentPartRoot?.parts).toEqual([{
      depth: 0, type: "DPart",
    }]);
    for (const key of ["Start", "End", "DPM", "DParts"]) {
      expect(r.warnings.some((w) => w.includes(`/${key}`))).toBe(true);
    }
  });

  test("missing node and missing part object explicit", () => {
    const r = extractPdfText(makePdf(
      "/DPartRoot<</Type/DPartRoot/RecordLevel 1>>"));
    expect(r.documentPartRoot?.parts).toEqual([]);
    expect(r.warnings.some((w) => w.includes("无 /DPartRootNode")))
      .toBe(true);
    const r2 = extractPdfText(makePdf(
      "/DPartRoot<</DPartRootNode 99 0 R>>"));
    expect(r2.documentPartRoot?.parts).toEqual([]);
    expect(r2.warnings.some((w) => w.includes("部件对象 99 不存在")))
      .toBe(true);
  });

  test("no dpart root defaults absent, bad root warned", () => {
    expect(extractPdfText(makePdf("")).documentPartRoot).toBeUndefined();
    const r = extractPdfText(makePdf("/DPartRoot/NotADict"));
    expect(r.documentPartRoot).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/DPartRoot 形状不合")))
      .toBe(true);
  });

  test("inspect pdf shows document parts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch275-"));
    const path = join(dir, "parts.pdf");
    writeFileSync(path, makePdf(
      "/DPartRoot<</Type/DPartRoot/RecordLevel 2"
      + "/NodeNameList[(Job)(Set)]"
      + "/DPartRootNode<</Type/DPart/Start 3 0 R/End 4 0 R"
      + "/DPM<</JobName(Spring)>>>>>>"));
    const out = await inspectPdf(path);
    expect(out).toContain("文档部件 1 个");
    expect(out).toContain("记录层级 2");
    expect(out).toContain("层级名：Job、Set");
    expect(out).toContain("起始页 1");
    expect(out).toContain("JobName=Spring");
  });
});
