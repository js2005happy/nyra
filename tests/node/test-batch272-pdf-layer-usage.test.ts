// 第 272 批守卫：PDF 图层用途细节（假 PDF，只列不按
// 用途切换）。/Usage 此前只列创建者/语言/缩放/三态，
// Language /Preferred、Print /Subtype、User /Type·/Name
// 与未识别键整批不可见，子字典/状态形状不合还静默丢弃。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dictExtra: string, content: string): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(usage: string): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R"
    + "/OCProperties<</OCGs[10 0 R]/D<</BaseState/ON>>>>>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + `10 0 obj<</Type/OCG/Name(Annotations)/Usage${usage}>>endobj\n`
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch272 pdf layer usage", () => {
  test("full usage detail", () => {
    const r = extractPdfText(makePdf(
      "<</CreatorInfo<</Creator(Acrobat)/Subtype/Artwork>>"
      + "/Language<</Lang(zh-CN)/Preferred true>>"
      + "/Zoom<</min 0.5/max 2>>"
      + "/Print<</Subtype/Trapped/PrintState/OFF>>"
      + "/View<</ViewState/ON>>/Export<</ExportState/OFF>>"
      + "/PageElement/HF"
      + "/User<</Type/Ind/Name[(Alice)(Bob)]>>"
      + "/VendorFlag true>>"));
    expect(r.layers[0]?.usage).toEqual({
      creator: "Acrobat", creatorSubtype: "Artwork",
      language: "zh-CN", languagePreferred: true,
      zoomMin: 0.5, zoomMax: 2,
      printSubtype: "Trapped", printState: "OFF",
      viewState: "ON", exportState: "OFF",
      pageElement: "HF", userType: "Ind",
      userNames: ["Alice", "Bob"], customKeys: ["VendorFlag"],
    });
    expect(r.layers[0]?.defaultState).toBe("on");
    expect(r.text).toBe("page text");
  });

  test("user name single string and preferred false", () => {
    const r = extractPdfText(makePdf(
      "<</Language<</Lang(en)/Preferred false>>"
      + "/User<</Type/Org/Name(Prepress Team)>>>>"));
    expect(r.layers[0]?.usage).toEqual({
      language: "en", languagePreferred: false,
      userType: "Org", userNames: ["Prepress Team"],
    });
  });

  test("unknown states page element and user type kept with warning", () => {
    const r = extractPdfText(makePdf(
      "<</Print<</PrintState/Sometimes>>/View<</ViewState/Maybe>>"
      + "/Export<</ExportState/Later>>/PageElement/Middle"
      + "/User<</Type/Robot/Name(R2)>>>>"));
    expect(r.layers[0]?.usage).toMatchObject({
      printState: "Sometimes", viewState: "Maybe",
      exportState: "Later", pageElement: "Middle", userType: "Robot",
    });
    for (const frag of ["/PrintState Sometimes 未知",
      "/ViewState Maybe 未知", "/ExportState Later 未知",
      "/PageElement Middle 未知", "/User /Type Robot 未知"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("bad subdict shapes warned and skipped", () => {
    const r = extractPdfText(makePdf(
      "<</CreatorInfo 3/Language(en)/Zoom 4/Print/OFF/View 5"
      + "/Export 6/User(Alice)/PageElement 7>>"));
    expect(r.layers[0]?.usage).toBeUndefined();
    for (const frag of ["/CreatorInfo 不是字典", "/Language 不是字典",
      "/Zoom 不是字典", "/Print 不是字典", "/View 不是字典",
      "/Export 不是字典", "/User 不是字典", "/PageElement 不是名字"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("bad field shapes warned and skipped", () => {
    const r = extractPdfText(makePdf(
      "<</CreatorInfo<</Creator 42/Subtype 7>>"
      + "/Language<</Lang 3/Preferred/Yes>>"
      + "/Print<</Subtype 9/PrintState 1>>"
      + "/User<</Type 5/Name 8>>>>"));
    expect(r.layers[0]?.usage).toBeUndefined();
    for (const frag of ["/CreatorInfo /Creator 不是字符串",
      "/CreatorInfo /Subtype 不是名字", "/Language /Lang 不是字符串",
      "/Language /Preferred 不是布尔", "/Print /Subtype 不是名字",
      "/Print /PrintState 不是名字", "/User /Type 不是名字",
      "/User /Name 不是字符串或字符串数组"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("zoom bad values and inverted range", () => {
    const r = extractPdfText(makePdf(
      "<</Zoom<</min -1/max (big)>>>>"));
    expect(r.layers[0]?.usage).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Zoom /min 不是非负数")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Zoom /max 不是非负数")))
      .toBe(true);
    const r2 = extractPdfText(makePdf("<</Zoom<</min 3/max 1>>>>"));
    expect(r2.layers[0]?.usage).toEqual({ zoomMin: 3, zoomMax: 1 });
    expect(r2.warnings.some((w) => w.includes("/Zoom /min 大于 /max")))
      .toBe(true);
  });

  test("usage not dict and user name bad items", () => {
    const r = extractPdfText(makePdf(" 42"));
    expect(r.layers[0]?.usage).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Usage 不是字典")))
      .toBe(true);
    const r2 = extractPdfText(makePdf(
      "<</User<</Type/Title/Name[(Manager) 7 (Lead)]>>>>"));
    expect(r2.layers[0]?.usage).toEqual({
      userType: "Title", userNames: ["Manager", "Lead"],
    });
    expect(r2.warnings.some(
      (w) => w.includes("/User /Name 有条目不是字符串"))).toBe(true);
  });

  test("inspect pdf shows usage detail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch272-"));
    const path = join(dir, "usage.pdf");
    writeFileSync(path, makePdf(
      "<</Language<</Lang(zh-CN)/Preferred true>>"
      + "/Print<</Subtype/Trapped/PrintState/OFF>>"
      + "/PageElement/HF/User<</Type/Ind/Name(Alice)>>"
      + "/VendorFlag true>>"));
    const out = await inspectPdf(path);
    expect(out).toContain("语言：zh-CN（首选）");
    expect(out).toContain("打印子类型：Trapped");
    expect(out).toContain("页面元素：HF");
    expect(out).toContain("用户：Ind Alice");
    expect(out).toContain("用途未识别键：VendorFlag");
  });
});
