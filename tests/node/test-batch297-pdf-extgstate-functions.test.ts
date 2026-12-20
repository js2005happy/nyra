// 第 297 批守卫：PDF ExtGState 函数/半色调/软掩膜细节
// （假 PDF）。传递/黑版/底色函数、/HT 半色调、/SMask
// 细节与 /Font 此前只标有无，现逐条列摘要，只列不求值
// 不应用，函数/阈值流不导出不冒充正文，形状不合明示。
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

function gsPdf(extGState: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R"
    + `/Resources<</ExtGState<</GS0 ${extGState}>>>>>>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch297 pdf extgstate function halftone softmask details", () => {
  test("transfer array and bg ucr function summaries listed", () => {
    const r = extractPdfText(gsPdf(
      "10 0 R",
      "10 0 obj<</Type/ExtGState/TR[12 0 R/Identity"
      + "<</FunctionType 2/Domain[0 1]/C0[0]/C1[1]/N 2.2>>/Default]"
      + "/BG 13 0 R/UCR/Identity/TR2/Default>>endobj\n"
      + streamObj(12, "/FunctionType 0/Domain[0 1]/Range[0 1]"
        + "/Size[256]/BitsPerSample 8/Order 1",
        "BT (transfer secret) Tj ET")
      + "13 0 obj<</FunctionType 3/Domain[0 1]/Functions[14 0 R 15 0 R]"
      + "/Bounds[0.5]/Encode[0 1 0 1]>>endobj\n"
      + "14 0 obj<</FunctionType 2/N 1>>endobj\n"
      + "15 0 obj<</FunctionType 2/N 1>>endobj\n"));
    const gs = r.graphicResources[0];
    expect(gs?.transferFunction).toBe(true);
    expect(gs?.blackGeneration).toBe(true);
    expect(gs?.undercolorRemoval).toBeUndefined();
    expect(gs?.transferFunctions).toEqual([
      {
        objectNum: 12, functionType: 0, domainCount: 2, rangeCount: 2,
        size: [256], bitsPerSample: 8, order: 1,
        streamBytes: "BT (transfer secret) Tj ET".length,
      },
      { name: "Identity" },
      {
        inline: true, functionType: 2, domainCount: 2,
        c0Count: 1, c1Count: 1, exponent: 2.2,
      },
      { name: "Default" },
    ]);
    expect(gs?.transferFunctions2).toEqual([{ name: "Default" }]);
    expect(gs?.blackGenerationFunction).toEqual({
      objectNum: 13, functionType: 3, domainCount: 2,
      encodeCount: 4, boundsCount: 1, subfunctionCount: 2,
    });
    expect(gs?.undercolorRemovalFunction).toEqual({ name: "Identity" });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("transfer secret");
  });

  test("halftone type1 frequency angle spot and transfer listed", () => {
    const r = extractPdfText(gsPdf(
      "<</HT 10 0 R>>",
      "10 0 obj<</Type/Halftone/HalftoneType 1/Frequency 60"
      + "/Angle 45/SpotFunction/Round/AccurateScreens true"
      + "/TransferFunction 11 0 R/CustomKey 7>>endobj\n"
      + "11 0 obj<</FunctionType 2/Domain[0 1]/N 1>>endobj\n"));
    const gs = r.graphicResources[0];
    expect(gs?.halftone).toBe(true);
    expect(gs?.halftoneDetail).toEqual({
      objectNum: 10, type: "Halftone", halftoneType: 1,
      frequency: 60, angle: 45, spotFunctionName: "Round",
      accurateScreens: true,
      transferFunction: {
        objectNum: 11, functionType: 2, domainCount: 2, exponent: 1,
      },
      customKeys: ["CustomKey"],
    });
  });

  test("halftone type5 colorants listed per colorant", () => {
    const r = extractPdfText(gsPdf(
      "<</HT<</Type/Halftone/HalftoneType 5"
      + "/Cyan<</HalftoneType 1/Frequency 60/Angle 15"
      + "/SpotFunction/Ellipse>>"
      + "/Default 10 0 R/Broken 42>>>>",
      "10 0 obj<</HalftoneType 1/Frequency 60/Angle 45"
      + "/SpotFunction/Round>>endobj\n"));
    expect(r.graphicResources[0]?.halftoneDetail).toEqual({
      inline: true, type: "Halftone", halftoneType: 5,
      colorants: [
        {
          name: "Cyan", halftoneType: 1, frequency: 60, angle: 15,
          spotFunctionName: "Ellipse",
        },
        {
          name: "Default", objectNum: 10, halftoneType: 1,
          frequency: 60, angle: 45, spotFunctionName: "Round",
        },
      ],
    });
    expect(r.warnings.join(" ")).toContain("/HT 色剂 /Broken 不是字典");
  });

  test("halftone threshold stream and default name", () => {
    const r = extractPdfText(gsPdf(
      "<</HT 10 0 R>>",
      streamObj(10, "/Type/Halftone/HalftoneType 6/Width 4/Height 4",
        "BT (threshold secret) Tj ET")));
    expect(r.graphicResources[0]?.halftoneDetail).toEqual({
      objectNum: 10, type: "Halftone", halftoneType: 6,
      width: 4, height: 4,
      streamBytes: "BT (threshold secret) Tj ET".length,
    });
    expect(r.text).not.toContain("threshold secret");
    const d = extractPdfText(gsPdf("<</HT/Default>>"));
    expect(d.graphicResources[0]?.halftone).toBeUndefined();
    expect(d.graphicResources[0]?.halftoneDetail)
      .toEqual({ name: "Default" });
  });

  test("softmask detail group backdrop transfer and font listed", () => {
    const r = extractPdfText(gsPdf(
      "10 0 R",
      "10 0 obj<</Type/ExtGState"
      + "/SMask<</S/Alpha/G 11 0 R/BC[1 0.5 0]/TR 12 0 R/CustomKey 7>>"
      + "/Font[13 0 R 12]>>endobj\n"
      + streamObj(11, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]",
        "BT (mask secret) Tj ET")
      + "12 0 obj<</FunctionType 2/Domain[0 1]/N 1>>endobj\n"
      + "13 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"));
    const gs = r.graphicResources[0];
    expect(gs?.softMask).toBe("Alpha");
    expect(gs?.softMaskDetail).toEqual({
      inline: true, subtype: "Alpha", groupObjectNum: 11,
      backdropColor: [1, 0.5, 0],
      transferFunction: {
        objectNum: 12, functionType: 2, domainCount: 2, exponent: 1,
      },
      customKeys: ["CustomKey"],
    });
    expect(gs?.fontBaseFont).toBe("Helvetica");
    expect(gs?.fontObjectNum).toBe(13);
    expect(gs?.fontSize).toBe(12);
    expect(r.text).not.toContain("mask secret");
  });

  test("softmask none name and unknown names warned kept", () => {
    const none = extractPdfText(gsPdf("<</SMask/None>>"));
    expect(none.graphicResources[0]?.softMask).toBe("None");
    expect(none.graphicResources[0]?.softMaskDetail)
      .toEqual({ name: "None" });
    const r = extractPdfText(gsPdf(
      "<</SMask<</S/Weird/G 99 0 R>>/TR/WeirdName/HT/WeirdName>>"));
    const gs = r.graphicResources[0];
    expect(gs?.softMaskDetail).toEqual({
      inline: true, subtype: "Weird", groupObjectNum: 99,
    });
    expect(gs?.transferFunctions).toEqual([{ name: "WeirdName" }]);
    expect(gs?.halftoneDetail).toEqual({ name: "WeirdName" });
    const w = r.warnings.join(" ");
    expect(w).toContain("/SMask /S /Weird 未识别");
    expect(w).toContain("/SMask /G 对象不存在");
    expect(w).toContain("/TR 函数名 /WeirdName 未识别");
    expect(w).toContain("/HT 名字 /WeirdName 未识别");
  });

  test("bad shapes warned and fields omitted not guessed", () => {
    const r = extractPdfText(gsPdf(
      "<</TR[42 43]/BG 99 0 R/HT<</HalftoneType 99"
      + "/Frequency (fast)/SpotFunction 42>>"
      + "/SMask<</BC (red)>>/Font[13 0 R (big)]>>",
      "13 0 obj<</Type/Font/Subtype/Type1>>endobj\n"));
    const gs = r.graphicResources[0];
    expect(gs?.transferFunctions).toBeUndefined();
    expect(gs?.blackGenerationFunction).toBeUndefined();
    expect(gs?.halftoneDetail).toEqual({
      inline: true, halftoneType: 99,
    });
    expect(gs?.softMaskDetail).toEqual({ inline: true });
    expect(gs?.fontObjectNum).toBe(13);
    expect(gs?.fontBaseFont).toBeUndefined();
    expect(gs?.fontSize).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/TR 不是函数字典或名字");
    expect(w).toContain("/TR 函数数组 2 条");
    expect(w).toContain("/BG 函数对象不存在");
    expect(w).toContain("/HalftoneType 99 未识别");
    expect(w).toContain("/Frequency 不是有限数");
    expect(w).toContain("/HT 不是函数字典或名字");
    expect(w).toContain("/SMask 软掩膜字典缺 /S 子类型");
    expect(w).toContain("/SMask /BC 不是数值数组");
    expect(w).toContain("/Font 字体对象不存在或缺 /BaseFont");
    expect(w).toContain("/Font 字号不是正数");
  });

  test("inspect shows function halftone softmask font details", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch297-"));
    const path = join(dir, "extgstate.pdf");
    writeFileSync(path, gsPdf(
      "<</SMask<</S/Luminosity/G 11 0 R/BC[1 1 1]>>"
      + "/TR 12 0 R/HT<</HalftoneType 1/Frequency 60/Angle 45"
      + "/SpotFunction/Round>>/Font[13 0 R 12]>>",
      streamObj(11, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]",
        "BT (mask) Tj ET")
      + "12 0 obj<</FunctionType 2/Domain[0 1]/N 1>>endobj\n"
      + "13 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain("## 图形资源（只列不应用）");
    expect(out).toContain("软掩膜 Luminosity 掩膜组 #11 背景色 [1 1 1]");
    expect(out).toContain("传递函数 类型 2");
    expect(out).toContain("半色调 类型 1 60 线/45° 网点 Round");
    expect(out).toContain("字体 Helvetica 12");
  });
});
