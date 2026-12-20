// 第 298 批守卫：PDF ColorSpace 色调变换/属性与
// Cal/Lab 细节（假 PDF）。Separation/DeviceN 色调变换
// 此前只标有无，DeviceN 属性、CalRGB Gamma/Matrix、
// 黑点、Range 实际值与参数字典未识别键整批不可见，
// 现逐条列摘要，只列不求值不应用，函数流不冒充正文，
// 形状不合明示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dict: string, content: string): string {
  return `${num} 0 obj<<${dict}/Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function csPdf(colorSpace: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R"
    + `/Resources<</ColorSpace<</CS0 ${colorSpace}>>>>>>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch298 pdf colorspace tint attributes cal lab details", () => {
  test("separation tint transform function summary listed", () => {
    const r = extractPdfText(csPdf(
      "[/Separation/Gold/DeviceCMYK 10 0 R]",
      streamObj(10, "/FunctionType 0/Domain[0 1]/Range[0 1 0 1 0 1 0 1]"
        + "/Size[256]/BitsPerSample 8",
        "BT (tint secret) Tj ET")));
    const cs = r.graphicResources[0];
    expect(cs?.tintFunction).toBe(true);
    expect(cs?.tintTransformFunction).toEqual({
      objectNum: 10, functionType: 0, domainCount: 2, rangeCount: 8,
      size: [256], bitsPerSample: 8,
      streamBytes: "BT (tint secret) Tj ET".length,
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("tint secret");
  });

  test("devicen attributes process colorants mixing hints listed", () => {
    const r = extractPdfText(csPdf(
      "[/DeviceN[/Cyan/Gold]/DeviceCMYK 10 0 R 11 0 R]",
      "10 0 obj<</FunctionType 2/Domain[0 1 0 1]/C0[0 0 0 0]"
      + "/C1[1 0 0 0.5]/N 1>>endobj\n"
      + "11 0 obj<</Subtype/NChannel"
      + "/Colorants<</Cyan[/Separation/Cyan/DeviceCMYK 10 0 R]"
      + "/Gold[/Separation/Gold/DeviceCMYK 10 0 R]>>"
      + "/Process<</ColorSpace/DeviceCMYK/Colorants[/Cyan]>>"
      + "/MixingHints<</Solidities<</Gold 0.8>>/PrintingOrder[/Cyan/Gold]>>"
      + "/CustomKey 7>>endobj\n"));
    const cs = r.graphicResources[0];
    expect(cs?.colorants).toEqual(["Cyan", "Gold"]);
    expect(cs?.tintTransformFunction).toEqual({
      objectNum: 10, functionType: 2, domainCount: 4,
      c0Count: 4, c1Count: 4, exponent: 1,
    });
    expect(cs?.deviceNSubtype).toBe("NChannel");
    expect(cs?.attributeColorants).toEqual(["Cyan", "Gold"]);
    expect(cs?.processColorSpace).toBe("DeviceCMYK");
    expect(cs?.processColorants).toEqual(["Cyan"]);
    expect(cs?.mixingHints).toEqual(["Solidities", "PrintingOrder"]);
    expect(cs?.customKeys).toEqual(["CustomKey"]);
  });

  test("calrgb gamma matrix blackpoint range and custom keys", () => {
    const r = extractPdfText(csPdf(
      "[/CalRGB<</WhitePoint[0.95 1 1.09]/BlackPoint[0 0 0]"
      + "/Gamma[2.2 2.2 2.2]"
      + "/Matrix[0.45 0.24 0.02 0.35 0.71 0.12 0.15 0.06 0.72]"
      + "/Range[0 1 0 1 0 1]/CustomKey 7>>]"));
    const cs = r.graphicResources[0];
    expect(cs?.whitePoint).toEqual([0.95, 1, 1.09]);
    expect(cs?.blackPoint).toEqual([0, 0, 0]);
    expect(cs?.gammaValues).toEqual([2.2, 2.2, 2.2]);
    expect(cs?.gamma).toBeUndefined();
    expect(cs?.calMatrix).toEqual(
      [0.45, 0.24, 0.02, 0.35, 0.71, 0.12, 0.15, 0.06, 0.72]);
    expect(cs?.rangeCount).toBe(6);
    expect(cs?.rangeValues).toEqual([0, 1, 0, 1, 0, 1]);
    expect(cs?.customKeys).toEqual(["CustomKey"]);
  });

  test("calgray gamma and lab range blackpoint listed", () => {
    const gray = extractPdfText(csPdf(
      "[/CalGray<</WhitePoint[0.95 1 1.09]/Gamma 2.2>>]"));
    expect(gray.graphicResources[0]?.gamma).toBe(2.2);
    expect(gray.graphicResources[0]?.gammaValues).toBeUndefined();
    const lab = extractPdfText(csPdf(
      "[/Lab<</WhitePoint[0.95 1 1.09]/BlackPoint[0.01 0.02 0.03]"
      + "/Range[-128 127 -128 127]/Gamma 2.2>>]"));
    const cs = lab.graphicResources[0];
    expect(cs?.blackPoint).toEqual([0.01, 0.02, 0.03]);
    expect(cs?.rangeValues).toEqual([-128, 127, -128, 127]);
    expect(cs?.gamma).toBeUndefined();
    expect(cs?.customKeys).toEqual(["Gamma"]);
  });

  test("icc profile range values and custom keys listed", () => {
    const r = extractPdfText(csPdf(
      "[/ICCBased 10 0 R]",
      streamObj(10, "/N 3/Alternate/DeviceRGB/Range[0 1 0 1 0 1]"
        + "/CustomKey 7", "BT (icc secret) Tj ET")));
    const cs = r.graphicResources[0];
    expect(cs?.components).toBe(3);
    expect(cs?.alternate).toBe("DeviceRGB");
    expect(cs?.rangeValues).toEqual([0, 1, 0, 1, 0, 1]);
    expect(cs?.customKeys).toEqual(["CustomKey"]);
    expect(r.text).not.toContain("icc secret");
  });

  test("indexed lookup object number listed stream excluded", () => {
    const r = extractPdfText(csPdf(
      "[/Indexed/DeviceRGB 255 10 0 R]",
      streamObj(10, "", "BT (lookup secret) Tj ET")));
    const cs = r.graphicResources[0];
    expect(cs?.lookupHigh).toBe(255);
    expect(cs?.lookupObjectNum).toBe(10);
    expect(cs?.lookupBytes).toBe("BT (lookup secret) Tj ET".length);
    expect(r.text).not.toContain("lookup secret");
  });

  test("bad shapes warned and fields omitted not guessed", () => {
    const r = extractPdfText(csPdf(
      "[/DeviceN[/Cyan]/DeviceCMYK 99 0 R 11 0 R]",
      "11 0 obj<</Subtype/Weird/Colorants[/Cyan]"
      + "/Process<</ColorSpace 42/Colorants[/Cyan 7]>>"
      + "/MixingHints 42>>endobj\n"));
    const cs = r.graphicResources[0];
    expect(cs?.tintFunction).toBe(true);
    expect(cs?.tintTransformFunction).toBeUndefined();
    expect(cs?.deviceNSubtype).toBe("Weird");
    expect(cs?.attributeColorants).toBeUndefined();
    expect(cs?.processColorSpace).toBeUndefined();
    expect(cs?.processColorants).toEqual(["Cyan"]);
    expect(cs?.mixingHints).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/TintTransform 函数对象不存在");
    expect(w).toContain("DeviceN 属性 /Subtype /Weird 未识别");
    expect(w).toContain("/Colorants 不是字典");
    expect(w).toContain("/Process /ColorSpace 认不出");
    expect(w).toContain("/Process /Colorants 含非名字项");
    expect(w).toContain("/MixingHints 不是字典");
    const bad = extractPdfText(csPdf(
      "[/CalRGB<</WhitePoint[1 1]/BlackPoint (dark)/Gamma 2.2"
      + "/Matrix[1 0 0]/Range (wide)>>]"));
    const bcs = bad.graphicResources[0];
    expect(bcs?.whitePoint).toBeUndefined();
    expect(bcs?.blackPoint).toBeUndefined();
    expect(bcs?.gammaValues).toBeUndefined();
    expect(bcs?.calMatrix).toBeUndefined();
    expect(bcs?.rangeValues).toBeUndefined();
    const bw = bad.warnings.join(" ");
    expect(bw).toContain("/WhitePoint 不是 3 个数值");
    expect(bw).toContain("/BlackPoint 不是 3 个数值");
    expect(bw).toContain("/Gamma 不是 3 个数值");
    expect(bw).toContain("/Matrix 不是 9 个数值");
    expect(bw).toContain("/Range 不是数值数组");
  });

  test("inspect shows tint attributes and cal details", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch298-"));
    const path = join(dir, "colorspace.pdf");
    writeFileSync(path, csPdf(
      "[/DeviceN[/Cyan/Gold]/DeviceCMYK 10 0 R 11 0 R]",
      "10 0 obj<</FunctionType 2/Domain[0 1 0 1]/N 1>>endobj\n"
      + "11 0 obj<</Subtype/NChannel"
      + "/Process<</ColorSpace/DeviceCMYK/Colorants[/Cyan]>>>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("## 图形资源（只列不应用）");
    expect(out).toContain("色剂 Cyan/Gold");
    expect(out).toContain("色调变换 类型 2");
    expect(out).toContain("属性 NChannel");
    expect(out).toContain("过程空间 DeviceCMYK/Cyan");
  });
});
