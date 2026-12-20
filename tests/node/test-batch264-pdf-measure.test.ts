// 第 264 批守卫：PDF 视口测量字典细节（假 PDF）。
// /VP /Measure 此前只列子类型；现 RL 列比例与数字
// 格式数组、GEO 列坐标系与点列，只列不换算不投影，
// 形状不合明示不猜，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function makePdf(pageExtra: string, extraObjects = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + "50 0 obj<</Length 22>>stream\nBT (page text) Tj ET\n"
    + "endstream endobj\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${pageExtra}>>endobj\n`
    + extraObjects
    + "%%EOF\n",
    "latin1",
  );
}

const vp = (measure: string) =>
  `/VP[<</Type/Viewport/Name(Detail)/BBox[0 0 200 100]/Measure${measure}>>]`;

describe("batch264 pdf viewport measure", () => {
  test("rectilinear scale and number formats listed", () => {
    const r = extractPdfText(makePdf(vp(
      "<</Type/Measure/Subtype/RL/S(1 in = 1 ft)"
      + "/X[<</C 0.0833333/D 12/F/D/FD 2/U(ft)/PS()/SS( )>>]"
      + "/D[<</C 1/U(ft)>><</C 12/U(in)>>]"
      + "/A[<</C 1/U(sq ft)>>]/T[<</C 1/U(deg)>>]>>")));
    expect(r.pageViewports).toEqual([{
      page: 1, name: "Detail", bbox: [0, 0, 200, 100],
      hasMeasure: true, measureSubtype: "RL",
      measure: {
        subtype: "RL", scale: "1 in = 1 ft",
        xFormats: [{
          conversionFactor: 0.0833333, denominator: 12,
          format: "D", fractionalDigits: 2,
          unitLabel: "ft", prefix: "", suffix: " ",
        }],
        distanceFormats: [
          { conversionFactor: 1, unitLabel: "ft" },
          { conversionFactor: 12, unitLabel: "in" },
        ],
        areaFormats: [{ conversionFactor: 1, unitLabel: "sq ft" }],
        angleFormats: [{ conversionFactor: 1, unitLabel: "deg" }],
      },
    }]);
    expect(r.text).toContain("page text");
  });

  test("geospatial coordinate system and points listed", () => {
    const r = extractPdfText(makePdf(vp(
      "<</Type/Measure/Subtype/GEO"
      + "/GCS<</Type/GEOGCS/EPSG 4326/WKT(GEOGCS[WGS 84])>>"
      + "/GPTS[30 120 31 121]/LPTS[0 0 1 1]"
      + "/Bounds[0 0 1 0 1 1 0 1]"
      + "/PCSM[1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1]>>")));
    expect(r.pageViewports[0]?.measure).toEqual({
      subtype: "GEO",
      geographicCoordinateSystem: {
        type: "GEOGCS", epsg: 4326, wkt: "GEOGCS[WGS 84]",
      },
      geoPoints: [30, 120, 31, 121],
      localPoints: [0, 0, 1, 1],
      bounds: [0, 0, 1, 0, 1, 1, 0, 1],
      projectedMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    });
  });

  test("measure by reference and unknown keys kept", () => {
    const r = extractPdfText(makePdf(
      "/VP[<</BBox[0 0 10 10]/Measure 60 0 R>>]",
      "60 0 obj<</Type/Measure/Subtype/RL/S(1:50)"
      + "/FutureKey(kept)/X[<</C 2/U(m)/FutureFmt(x)>>]>>endobj\n"));
    expect(r.pageViewports[0]?.measure).toEqual({
      subtype: "RL", scale: "1:50",
      xFormats: [{
        conversionFactor: 2, unitLabel: "m",
        custom: { FutureFmt: "x" },
      }],
      custom: { FutureKey: "kept" },
    });
  });

  test("unknown subtype listed with warning", () => {
    const r = extractPdfText(makePdf(vp(
      "<</Subtype/CustomMeasure/S(odd)>>")));
    expect(r.pageViewports[0]?.measureSubtype).toBe("CustomMeasure");
    expect(r.pageViewports[0]?.measure).toEqual({
      subtype: "CustomMeasure", scale: "odd",
    });
    expect(r.warnings.some((w) =>
      w.includes("/Subtype /CustomMeasure 不是已知枚举"))).toBe(true);
  });

  test("bad format fields warned, omitted not guessed", () => {
    const r = extractPdfText(makePdf(vp(
      "<</Subtype/RL/S 42"
      + "/X[<</C 0/D -1/F 7/FD 1.5/RD 0/U 9>> 42]"
      + "/Y 42>>")));
    expect(r.pageViewports[0]?.measure).toEqual({
      subtype: "RL", xFormats: [{}],
    });
    expect(r.warnings.some((w) => w.includes("/S 形状不合"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/X /C 不是非零有限数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/X 条目不是字典"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/Y 不是数组"))).toBe(true);
  });

  test("bad geospatial shapes warned, omitted not guessed", () => {
    const r = extractPdfText(makePdf(vp(
      "<</Subtype/GEO/GCS<</Type 7/EPSG -1/WKT 42>>"
      + "/GPTS[30 120 31]/LPTS[0 x]/PCSM[1 0 0]>>")));
    expect(r.pageViewports[0]?.measure).toEqual({
      subtype: "GEO", geographicCoordinateSystem: {},
    });
    expect(r.warnings.some((w) =>
      w.includes("/GCS /EPSG 不是正整数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/GPTS 不是成对坐标"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/PCSM 不是 16 个有限数"))).toBe(true);
  });

  test("format cap and missing measure dict", () => {
    const many = Array.from({ length: 101 },
      () => "<</C 1/U(m)>>").join("");
    const r = extractPdfText(makePdf(
      `/VP[<</BBox[0 0 10 10]/Measure<</Subtype/RL/D[${many}]>>>>`
      + "<</BBox[0 0 10 10]/Measure 99 0 R>>]"));
    expect(r.pageViewports[0]?.measure?.distanceFormats).toHaveLength(100);
    expect(r.warnings.some((w) =>
      w.includes("/D 超过 100 条"))).toBe(true);
    expect(r.pageViewports[1]).toEqual({
      page: 1, bbox: [0, 0, 10, 10], hasMeasure: true,
    });
    expect(r.warnings.some((w) =>
      w.includes("/Measure 不是字典或引用缺失"))).toBe(true);
  });

  test("inspect shows measure scale unit and epsg", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch264-"));
    const file = join(dir, "measure.pdf");
    writeFileSync(file, makePdf(
      "/VP[<</Name(Detail)/BBox[0 0 200 100]"
      + "/Measure<</Subtype/RL/S(1 in = 1 ft)"
      + "/D[<</C 1/U(ft)>>]>>>>"
      + "<</Name(Geo)/BBox[0 0 10 10]"
      + "/Measure<</Subtype/GEO/GCS<</Type/GEOGCS/EPSG 4326>>"
      + "/GPTS[30 120]>> >>]"));
    const out = await inspectPdf(file);
    expect(out).toContain(
      "测量 RL 比例 1 in = 1 ft 距离格式 1 条（ft）"
      + "（只列不换算不投影）");
    expect(out).toContain(
      "测量 GEO EPSG 4326 地理点 1 个（只列不换算不投影）");
  });
});
