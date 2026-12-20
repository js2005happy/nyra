// 第 299 批守卫：PDF Pattern/Shading 细节（假 PDF）。
// 渐变函数此前只计数、Coords/Domain 只计数，网格位宽/
// Decode、图案 Resources/ExtGState 与字典未识别键整批
// 不可见，现逐条列摘要，只列不渲染不求值，函数流不
// 冒充正文，形状不合明示。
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

function graphicPdf(resources: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R"
    + `/Resources<<${resources}>>>>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch299 pdf pattern shading details", () => {
  test("axial shading function coords domain values listed", () => {
    const r = extractPdfText(graphicPdf(
      "/Shading<</Sh0 10 0 R>>",
      "10 0 obj<</ShadingType 2/ColorSpace/DeviceRGB"
      + "/Coords[0 0 100 50]/Domain[0 1]/Extend[true false]"
      + "/Function 11 0 R/CustomKey 7>>endobj\n"
      + streamObj(11, "/FunctionType 0/Domain[0 1]"
        + "/Range[0 1 0 1 0 1]/Size[256]/BitsPerSample 8",
        "BT (shading secret) Tj ET")));
    const sh = r.graphicResources[0];
    expect(sh?.functionCount).toBe(1);
    expect(sh?.coordsCount).toBe(4);
    expect(sh?.shadingDetail).toEqual({
      objectNum: 10, shadingType: 2, colorSpace: "DeviceRGB",
      functions: [{
        objectNum: 11, functionType: 0, domainCount: 2,
        rangeCount: 6, size: [256], bitsPerSample: 8,
        streamBytes: "BT (shading secret) Tj ET".length,
      }],
      functionCount: 1, coords: [0, 0, 100, 50], coordsCount: 4,
      domain: [0, 1], domainCount: 2, extend: [true, false],
      customKeys: ["CustomKey"],
    });
    expect(sh?.customKeys).toEqual(["CustomKey"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("shading secret");
  });

  test("function array summaries listed per component", () => {
    const r = extractPdfText(graphicPdf(
      "/Shading<</Sh0<</ShadingType 3/ColorSpace/DeviceRGB"
      + "/Coords[50 50 0 50 50 40]"
      + "/Function[10 0 R<</FunctionType 2/Domain[0 1]/N 2>>"
      + " 11 0 R]>>>>",
      "10 0 obj<</FunctionType 2/Domain[0 1]/C0[1 0 0]"
      + "/C1[0 1 0]/N 1>>endobj\n"
      + "11 0 obj<</FunctionType 3/Domain[0 1]"
      + "/Functions[10 0 R]/Bounds[0.5]/Encode[0 1]>>endobj\n"));
    const sh = r.graphicResources[0];
    expect(sh?.functionCount).toBe(3);
    expect(sh?.shadingDetail?.inline).toBe(true);
    expect(sh?.shadingDetail?.coords).toEqual([50, 50, 0, 50, 50, 40]);
    expect(sh?.shadingDetail?.functions).toEqual([
      {
        objectNum: 10, functionType: 2, domainCount: 2,
        c0Count: 3, c1Count: 3, exponent: 1,
      },
      { inline: true, functionType: 2, domainCount: 2, exponent: 2 },
      {
        objectNum: 11, functionType: 3, domainCount: 2,
        boundsCount: 1, encodeCount: 2, subfunctionCount: 1,
      },
    ]);
  });

  test("mesh shading bit widths decode vertices listed", () => {
    const r = extractPdfText(graphicPdf(
      "/Shading<</Sh0 10 0 R>>",
      streamObj(10, "/ShadingType 5/ColorSpace/DeviceCMYK"
        + "/BitsPerCoordinate 16/BitsPerComponent 8/BitsPerFlag 2"
        + "/VerticesPerRow 12"
        + "/Decode[0 100 0 100 0 1 0 1 0 1 0 1]"
        + "/Background[0 0 0 1]",
        "BT (mesh secret) Tj ET")));
    const sh = r.graphicResources[0];
    expect(sh?.shadingDetail).toMatchObject({
      objectNum: 10, shadingType: 5, colorSpace: "DeviceCMYK",
      background: [0, 0, 0, 1], bitsPerCoordinate: 16,
      bitsPerComponent: 8, bitsPerFlag: 2, verticesPerRow: 12,
      decode: [0, 100, 0, 100, 0, 1, 0, 1, 0, 1, 0, 1],
      decodeCount: 12,
      streamBytes: "BT (mesh secret) Tj ET".length,
    });
    expect(sh?.streamBytes).toBe("BT (mesh secret) Tj ET".length);
    expect(r.text).not.toContain("mesh secret");
  });

  test("tiling pattern resources categories and custom keys", () => {
    const r = extractPdfText(graphicPdf(
      "/Pattern<</P0 10 0 R>>",
      streamObj(10, "/Type/Pattern/PatternType 1/PaintType 2"
        + "/TilingType 3/BBox[0 0 10 10]/XStep 10/YStep 10"
        + "/Resources<</Font<</F1<</Type/Font/Subtype/Type1"
        + "/BaseFont/Helvetica>>>>/ColorSpace<</CS0/DeviceRGB>>"
        + "/ProcSet[/PDF/Text]>>/CustomKey 7",
        "BT (tile secret) Tj ET")));
    const p = r.graphicResources.find((g) => g.kind === "Pattern");
    expect(p?.resourceCategories)
      .toEqual(["Font", "ColorSpace", "ProcSet"]);
    expect(p?.resourceCounts).toEqual({ Font: 1, ColorSpace: 1 });
    expect(p?.customKeys).toEqual(["CustomKey"]);
    expect(r.text).not.toContain("tile secret");
  });

  test("shading pattern embedded detail and extgstate listed", () => {
    const r = extractPdfText(graphicPdf(
      "/Pattern<</P1 10 0 R>>",
      "10 0 obj<</Type/Pattern/PatternType 2/Matrix[1 0 0 1 5 5]"
      + "/Shading 11 0 R/ExtGState 12 0 R>>endobj\n"
      + "11 0 obj<</ShadingType 2/ColorSpace/DeviceGray"
      + "/Coords[0 0 0 80]/Function<</FunctionType 2"
      + "/Domain[0 1]/C0[0]/C1[1]/N 1>>>>endobj\n"
      + "12 0 obj<</Type/ExtGState/CA 0.6>>endobj\n"));
    const p = r.graphicResources[0];
    expect(p?.shadingType).toBe(2);
    expect(p?.patternExtGState).toBe(true);
    expect(p?.patternExtGStateObjectNum).toBe(12);
    expect(p?.shadingDetail).toEqual({
      objectNum: 11, shadingType: 2, colorSpace: "DeviceGray",
      functions: [{
        inline: true, functionType: 2, domainCount: 2,
        c0Count: 1, c1Count: 1, exponent: 1,
      }],
      functionCount: 1, coords: [0, 0, 0, 80], coordsCount: 4,
    });
    // 内嵌渐变不作孤儿重复列；图案 /ExtGState 对象本身
    // 未被资源引用，按孤儿口径附末尾。
    expect(r.graphicResources).toHaveLength(2);
    expect(r.graphicResources[1]).toMatchObject({
      kind: "ExtGState", objectNum: 12, alphaStroke: 0.6,
    });
  });

  test("unknown paint tiling and pattern type warned kept", () => {
    const r = extractPdfText(graphicPdf(
      "/Pattern<</P0<</Type/Weird/PatternType 1/PaintType 9"
      + "/TilingType 7>>>>"));
    const p = r.graphicResources[0];
    expect(p?.paintType).toBe(9);
    expect(p?.tilingType).toBe(7);
    const w = r.warnings.join(" ");
    expect(w).toContain("/Type /Weird 不是 Pattern");
    expect(w).toContain("/PaintType 9 未识别");
    expect(w).toContain("/TilingType 7 未识别");
  });

  test("bad shapes warned and fields omitted not guessed", () => {
    const r = extractPdfText(graphicPdf(
      "/Shading<</Sh0<</ShadingType 4/ColorSpace 42"
      + "/Coords[0 (x)]/Domain (wide)/Decode[0]"
      + "/BitsPerCoordinate 0/BitsPerComponent 2.5"
      + "/BitsPerFlag -1/VerticesPerRow (many)"
      + "/Function 99 0 R>>"
      + "/Sh1<</ShadingType 2/Function[99 0 R]>>>>"
      + "/Pattern<</P0<</PatternType 2/Shading 98 0 R"
      + "/ExtGState 42/Resources 42>>>>"));
    const sh = r.graphicResources.find((g) => g.name === "Sh0");
    expect(sh?.shadingDetail?.colorSpace).toBeUndefined();
    expect(sh?.shadingDetail?.coords).toBeUndefined();
    expect(sh?.shadingDetail?.domain).toBeUndefined();
    expect(sh?.shadingDetail?.decode).toEqual([0]);
    expect(sh?.shadingDetail?.bitsPerCoordinate).toBeUndefined();
    expect(sh?.shadingDetail?.bitsPerComponent).toBeUndefined();
    expect(sh?.shadingDetail?.bitsPerFlag).toBeUndefined();
    expect(sh?.shadingDetail?.verticesPerRow).toBeUndefined();
    expect(sh?.shadingDetail?.functions).toBeUndefined();
    const sh1 = r.graphicResources.find((g) => g.name === "Sh1");
    expect(sh1?.functionCount).toBe(1);
    expect(sh1?.shadingDetail?.functions).toBeUndefined();
    const p = r.graphicResources.find((g) => g.name === "P0");
    expect(p?.shadingDetail).toBeUndefined();
    expect(p?.patternExtGState).toBeUndefined();
    expect(p?.resourceCategories).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/ColorSpace 色彩空间认不出");
    expect(w).toContain("/Coords 不是数值数组");
    expect(w).toContain("/Domain 不是数值数组");
    expect(w).toContain("/BitsPerCoordinate 不是正整数");
    expect(w).toContain("/BitsPerComponent 不是正整数");
    expect(w).toContain("/BitsPerFlag 不是正整数");
    expect(w).toContain("/VerticesPerRow 不是正整数");
    expect(w).toContain("/Function 函数对象不存在");
    expect(w).toContain("/Shading 对象不存在或不是字典");
    expect(w).toContain("/ExtGState 不是字典");
    expect(w).toContain("/Resources 不是字典");
  });

  test("inspect shows shading functions coords and pattern resources",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "nyra-batch299-"));
      const path = join(dir, "pattern-shading.pdf");
      writeFileSync(path, graphicPdf(
        "/Shading<</Sh0 10 0 R>>/Pattern<</P0 11 0 R>>",
        "10 0 obj<</ShadingType 5/ColorSpace/DeviceRGB"
        + "/BitsPerCoordinate 16/BitsPerComponent 8/BitsPerFlag 2"
        + "/VerticesPerRow 12/Coords[0 0 100 0]/Domain[0 1]"
        + "/Function<</FunctionType 2/Domain[0 1]/N 1>>>>endobj\n"
        + streamObj(11, "/Type/Pattern/PatternType 1/PaintType 1"
          + "/BBox[0 0 10 10]/XStep 10/YStep 10"
          + "/Resources<</Font<</F1 20 0 R>>>>",
          "BT (tile) Tj ET")
        + "20 0 obj<</Type/Font/Subtype/Type1"
        + "/BaseFont/Helvetica>>endobj\n"));
      const out = await inspectPdf(path);
      expect(out).toContain("## 图形资源（只列不应用）");
      expect(out).toContain("渐变函数 类型 2");
      expect(out).toContain("坐标 [0 0 100 0]");
      expect(out).toContain("定义域 [0 1]");
      expect(out).toContain("网格位宽 坐标 16/分量 8/标志 2 每行 12 点");
      expect(out).toContain("图案资源 Font×1");
    });
});
