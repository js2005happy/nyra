// 第 261 批守卫：PDF 图形资源清单（假 PDF）。
// 页/Form/批注外观/AcroForm Resources 的 ExtGState/
// ColorSpace/Pattern/Shading 只列不应用，嵌套流排除
// 正文，孤儿附末尾，形状不合明示不猜。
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

// 一页，Resources 由参数给，extra 追加对象。
function graphicPdf(resources: string, extra = "", catalogExtra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R`
    + `/Resources<<${resources}>>/Annots[19 0 R]>>endobj\n`
    + "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch261 pdf graphic resources", () => {
  test("extgstate fields listed with alpha blend overprint dash", () => {
    const r = extractPdfText(graphicPdf(
      "/ExtGState<</GS0 10 0 R>>",
      "10 0 obj<</Type/ExtGState/CA 0.8/ca 0.5/BM/Multiply"
      + "/OP true/op false/OPM 1/SA true/TK false"
      + "/SMask<</S/Luminosity/G 11 0 R>>/RI/RelativeColorimetric"
      + "/LW 2.5/LC 1/LJ 2/ML 4/D[[3 2] 1]/TR 12 0 R/CustomKey 7>>endobj\n"
      + streamObj(11, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]",
        "BT (mask secret) Tj ET")
      + streamObj(12, "/FunctionType 2/Domain[0 1]/C0[0]/C1[1]/N 1",
        "BT (transfer secret) Tj ET")));
    expect(r.graphicResources).toEqual([{
      kind: "ExtGState", page: 1, name: "GS0", objectNum: 10,
      alphaStroke: 0.8, alphaFill: 0.5, blendModes: ["Multiply"],
      overprintStroke: true, overprintFill: false, overprintMode: 1,
      strokeAdjustment: true, textKnockout: false,
      softMask: "Luminosity", renderingIntent: "RelativeColorimetric",
      lineWidth: 2.5, lineCap: 1, lineJoin: 2, miterLimit: 4,
      dashPattern: [3, 2], dashPhase: 1, transferFunction: true,
      softMaskDetail: {
        inline: true, subtype: "Luminosity", groupObjectNum: 11,
      },
      transferFunctions: [{
        objectNum: 12, functionType: 2, domainCount: 2,
        c0Count: 1, c1Count: 1, exponent: 1,
        streamBytes: "BT (transfer secret) Tj ET".length,
      }],
      customKeys: ["CustomKey"],
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("mask secret");
    expect(r.text).not.toContain("transfer secret");
  });

  test("colorspaces icc separation indexed listed, profile not exported", () => {
    const r = extractPdfText(graphicPdf(
      "/ColorSpace<</CS0[/ICCBased 10 0 R]"
      + "/CS1[/Separation/PANTONE#20123/DeviceCMYK 11 0 R]"
      + "/CS2[/Indexed/DeviceRGB 255 <000102>]/CS3/DeviceGray>>",
      streamObj(10, "/N 3/Alternate/DeviceRGB/Range[0 1 0 1 0 1]",
        "BT (icc secret) Tj ET")
      + "11 0 obj<</FunctionType 2/Domain[0 1]/C0[0 0 0 0]"
      + "/C1[1 0 0 0]/N 1>>endobj\n"));
    expect(r.graphicResources).toEqual([
      {
        kind: "ColorSpace", page: 1, name: "CS0",
        colorSpace: "ICCBased", alternate: "DeviceRGB",
        components: 3, rangeCount: 6, rangeValues: [0, 1, 0, 1, 0, 1],
        profileObjectNum: 10,
        profileBytes: "BT (icc secret) Tj ET".length,
      },
      {
        kind: "ColorSpace", page: 1, name: "CS1",
        colorSpace: "Separation", alternate: "DeviceCMYK",
        components: 1, colorants: ["PANTONE 123"], tintFunction: true,
        tintTransformFunction: {
          objectNum: 11, functionType: 2, domainCount: 2,
          c0Count: 4, c1Count: 4, exponent: 1,
        },
      },
      {
        kind: "ColorSpace", page: 1, name: "CS2",
        colorSpace: "Indexed", alternate: "DeviceRGB",
        lookupHigh: 255, lookupBytes: 3,
      },
      {
        kind: "ColorSpace", page: 1, name: "CS3",
        colorSpace: "DeviceGray",
      },
    ]);
    expect(r.text).not.toContain("icc secret");
  });

  test("tiling pattern listed and pattern stream excluded from text", () => {
    const r = extractPdfText(graphicPdf(
      "/Pattern<</P0 10 0 R>>",
      streamObj(10,
        "/Type/Pattern/PatternType 1/PaintType 1/TilingType 2"
        + "/BBox[0 0 20 20]/XStep 20/YStep 20"
        + "/Matrix[1 0 0 1 5 5]/Resources<</ExtGState<</GS9<</CA 0.3>>>>>>",
        "BT (pattern secret) Tj ET")));
    expect(r.graphicResources).toEqual([
      {
        kind: "Pattern", page: 1, name: "P0", objectNum: 10,
        patternType: 1, paintType: 1, tilingType: 2,
        bbox: [0, 0, 20, 20], xStep: 20, yStep: 20,
        matrix: [1, 0, 0, 1, 5, 5],
        resourceCategories: ["ExtGState"],
        resourceCounts: { ExtGState: 1 },
        streamBytes: "BT (pattern secret) Tj ET".length,
      },
      {
        kind: "ExtGState", page: 1, name: "GS9", alphaStroke: 0.3,
      },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("pattern secret");
  });

  test("shading and shading pattern listed with function count", () => {
    const r = extractPdfText(graphicPdf(
      "/Shading<</Sh0 10 0 R>>/Pattern<</P1<</PatternType 2/Shading 10 0 R>>>>",
      "10 0 obj<</ShadingType 2/ColorSpace/DeviceRGB"
      + "/Background[1 1 1]/BBox[0 0 100 100]/AntiAlias true"
      + "/Coords[0 0 100 0]/Domain[0 1]/Extend[true false]"
      + "/Function 11 0 R>>endobj\n"
      + "11 0 obj<</FunctionType 2/Domain[0 1]/C0[1 0 0]"
      + "/C1[0 0 1]/N 1>>endobj\n"));
    expect(r.graphicResources).toEqual([
      {
        kind: "Pattern", page: 1, name: "P1",
        patternType: 2, shadingType: 2,
        shadingDetail: {
          objectNum: 10, shadingType: 2, colorSpace: "DeviceRGB",
          background: [1, 1, 1], bbox: [0, 0, 100, 100],
          antiAlias: true,
          functions: [{
            objectNum: 11, functionType: 2, domainCount: 2,
            c0Count: 3, c1Count: 3, exponent: 1,
          }],
          functionCount: 1, coords: [0, 0, 100, 0], coordsCount: 4,
          domain: [0, 1], domainCount: 2, extend: [true, false],
        },
      },
      {
        kind: "Shading", page: 1, name: "Sh0", objectNum: 10,
        shadingType: 2, colorSpace: "DeviceRGB",
        background: [1, 1, 1], bbox: [0, 0, 100, 100],
        antiAlias: true, functionCount: 1, coordsCount: 4,
        domainCount: 2, extend: [true, false],
        shadingDetail: {
          objectNum: 10, shadingType: 2, colorSpace: "DeviceRGB",
          background: [1, 1, 1], bbox: [0, 0, 100, 100],
          antiAlias: true,
          functions: [{
            objectNum: 11, functionType: 2, domainCount: 2,
            c0Count: 3, c1Count: 3, exponent: 1,
          }],
          functionCount: 1, coords: [0, 0, 100, 0], coordsCount: 4,
          domain: [0, 1], domainCount: 2, extend: [true, false],
        },
      },
    ]);
    // 图案内嵌渐变已在资源里列，不再作孤儿重复列。
    expect(r.warnings.join(" ")).not.toContain("未被页面");
  });

  test("form nested annotation appearance and acroform resources", () => {
    const r = extractPdfText(Buffer.from(
      "%PDF-1.7\n"
      + streamObj(5, "", "BT (page text) Tj ET")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R"
      + "/AcroForm<</Fields[]/DR<</ColorSpace<</CS9/DeviceCMYK>>>>>>>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R"
      + "/Resources<</XObject<</Fm0 10 0 R>>>>/Annots[19 0 R]>>endobj\n"
      + streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 10 10]"
        + "/Resources<</ExtGState<</GS1<</ca 0.25>>>>>>",
        "BT (form) Tj ET")
      + "19 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 10 10]"
      + "/AP<</N 20 0 R/R 20 0 R>>>>endobj\n"
      + streamObj(20,
        "/Type/XObject/Subtype/Form/BBox[0 0 10 10]"
        + "/Resources<</Shading<</Sh9<</ShadingType 3"
        + "/ColorSpace/DeviceGray/Coords[0 0 0 5 5 10]>>>>>>",
        "BT (stamp) Tj ET")
      + "%%EOF\n",
      "latin1"));
    expect(r.graphicResources).toEqual([
      {
        kind: "ExtGState", page: 1, name: "GS1", alphaFill: 0.25,
      },
      {
        kind: "Shading", page: 1, name: "Sh9", annotation: true,
        shadingType: 3, colorSpace: "DeviceGray", coordsCount: 6,
        shadingDetail: {
          inline: true, shadingType: 3, colorSpace: "DeviceGray",
          coords: [0, 0, 0, 5, 5, 10], coordsCount: 6,
        },
      },
      {
        kind: "ColorSpace", name: "CS9", acroForm: true,
        colorSpace: "DeviceCMYK",
      },
    ]);
  });

  test("orphan graphic resources appended with warning", () => {
    const r = extractPdfText(graphicPdf(
      "",
      "30 0 obj<</Type/ExtGState/CA 0.5>>endobj\n"
      + "31 0 obj<</ShadingType 2/ColorSpace/DeviceRGB>>endobj\n"
      + "32 0 obj[/Separation/Gold/DeviceCMYK 33 0 R]endobj\n"
      + "33 0 obj<</FunctionType 2/Domain[0 1]/N 1>>endobj\n"));
    expect(r.graphicResources).toEqual([
      {
        kind: "ExtGState", objectNum: 30, alphaStroke: 0.5,
      },
      {
        kind: "Shading", objectNum: 31, shadingType: 2,
        colorSpace: "DeviceRGB",
        shadingDetail: {
          objectNum: 31, shadingType: 2, colorSpace: "DeviceRGB",
        },
      },
      {
        kind: "ColorSpace", objectNum: 32,
        colorSpace: "Separation", alternate: "DeviceCMYK",
        components: 1, colorants: ["Gold"], tintFunction: true,
        tintTransformFunction: {
          objectNum: 33, functionType: 2, domainCount: 2, exponent: 1,
        },
      },
    ]);
    expect(r.warnings.join(" ")).toContain(
      "3 个图形资源未被页面/表单/批注外观资源引用");
  });

  test("bad shapes warned and fields omitted, entries kept or skipped", () => {
    const r = extractPdfText(graphicPdf(
      "/ExtGState<</GS0<</CA 1.5/BM 42/OPM 9>>/GS1 99 0 R>>"
      + "/ColorSpace<</CS0 42/CS1[/WeirdSpace]>>"
      + "/Pattern<</P0<</PatternType 9>>>>"
      + "/Shading<</Sh0<</ShadingType 99/Extend[true]>>>>"));
    const gs = r.graphicResources.find((g) => g.name === "GS0");
    expect(gs).toEqual({ kind: "ExtGState", page: 1, name: "GS0" });
    expect(r.graphicResources.some((g) => g.name === "GS1")).toBe(false);
    expect(r.graphicResources.some((g) => g.name === "CS0")).toBe(false);
    expect(r.graphicResources.find((g) => g.name === "CS1"))
      .toMatchObject({ colorSpace: "WeirdSpace" });
    expect(r.graphicResources.find((g) => g.name === "P0"))
      .toMatchObject({ patternType: 9 });
    expect(r.graphicResources.find((g) => g.name === "Sh0"))
      .toMatchObject({ shadingType: 99 });
    const w = r.warnings.join(" ");
    expect(w).toContain("/CA 不是 0..1 数值");
    expect(w).toContain("/BM 不是名字或名字数组");
    expect(w).toContain("/OPM 不是 0..1 整数");
    expect(w).toContain("ExtGState /GS1 对象不存在");
    expect(w).toContain("ColorSpace /CS0 形状认不出");
    expect(w).toContain("色彩空间族 /WeirdSpace 未识别");
    expect(w).toContain("/PatternType 9 未识别");
    expect(w).toContain("/ShadingType 99 未识别");
    expect(w).toContain("/Extend 不是 2 个布尔");
  });

  test("inspect shows graphic resource section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch261-"));
    const path = join(dir, "graphic.pdf");
    writeFileSync(path, graphicPdf(
      "/ExtGState<</GS0<</CA 0.8/BM/Multiply>>>>"
      + "/ColorSpace<</CS0[/Separation/Gold/DeviceCMYK 10 0 R]>>",
      "10 0 obj<</FunctionType 2/Domain[0 1]/N 1>>endobj\n"));
    const out = await inspectPdf(path);
    expect(out).toContain(
      "- 图形资源：2 个（ExtGState 1，ColorSpace 1）（只列不应用）");
    expect(out).toContain("## 图形资源（只列不应用）");
    expect(out).toContain(
      "- 第 1 页 [ExtGState] /GS0 描边不透明度 0.8 混合 Multiply");
    expect(out).toContain(
      "- 第 1 页 [ColorSpace] /CS0 Separation 备用 DeviceCMYK 1 分量 色剂 Gold");
  });
});
