// 第 266 批守卫：PDF 图片解码细节（假 PDF）。
// 此前只知尺寸/色彩空间/过滤器名；现列 Decode/
// DecodeParms/Mask/SMaskInData/OPI/ID/StructParent/
// Metadata/PieceInfo/AF，只列不解码不导出，形状不合
// 明示不猜，inspect 展示，内嵌图 D/DP 缩写同认。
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

function makePdf(imageRef: string, extraObjects = "",
  content = "BT (page text) Tj ET"): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(50, "", content)
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `/Resources<</XObject<</Im1 ${imageRef}>>>>>>endobj\n`
    + extraObjects
    + "%%EOF\n",
    "latin1",
  );
}

const IMG = "/Type/XObject/Subtype/Image/Width 4/Height 2"
  + "/ColorSpace/DeviceRGB/BitsPerComponent 8";

describe("batch266 pdf image decode", () => {
  test("decode and decodeparms predictor listed", () => {
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, `${IMG}/Filter/FlateDecode`
        + "/Decode[0 1 0 1 1 0]"
        + "/DecodeParms<</Predictor 15/Colors 3"
        + "/BitsPerComponent 8/Columns 4/EarlyChange 0/Custom 9>>",
        "img (fake) Tj bytes")));
    expect(r.images).toEqual([{
      page: 1, name: "Im1", objectNum: 60, width: 4, height: 2,
      bitsPerComponent: 8, colorSpace: "DeviceRGB",
      filters: ["FlateDecode"], encodedBytes: 19,
      decode: [0, 1, 0, 1, 1, 0],
      decodeParms: [{
        predictor: 15, colors: 3, bitsPerComponent: 8,
        columns: 4, earlyChange: 0, unknownKeys: ["Custom"],
      }],
    }]);
    expect(r.text).toBe("page text");
  });

  test("multi filter parms with null placeholder and dct fields", () => {
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, `${IMG}/Filter[/ASCII85Decode/DCTDecode]`
        + "/DecodeParms[null<</Quality 80/ColorTransform 1>>]",
        "jpegbytes")));
    expect(r.images[0]?.decodeParms).toEqual([
      null, { quality: 80, colorTransform: 1 },
    ]);
  });

  test("color key mask ranges listed", () => {
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, `${IMG}/Mask[0 10 20 30 40 50]`, "imgbytes")));
    expect(r.images[0]?.mask).toEqual({
      kind: "color-key", ranges: [0, 10, 20, 30, 40, 50],
    });
  });

  test("stencil mask dimensions and not listed as orphan", () => {
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, `${IMG}/Mask 61 0 R`, "imgbytes")
      + streamObj(61, "/Type/XObject/Subtype/Image/Width 4/Height 2"
        + "/ImageMask true/BitsPerComponent 1/Filter/CCITTFaxDecode"
        + "/Decode[1 0]", "mask (fake) Tj bytes")));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.mask).toEqual({
      kind: "stencil", objectNum: 61, width: 4, height: 2,
      filters: ["CCITTFaxDecode"], encodedBytes: 20, decode: [1, 0],
    });
    expect(r.text).toBe("page text");
  });

  test("smaskindata opi id structparent metadata pieceinfo af", () => {
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, `${IMG}/SMaskInData 1`
        + "/OPI<</1.3<</F(/secret/path.tif)>>/2.0<</F 62 0 R>>>>"
        + "/ID(img-42)/StructParent 7/Metadata 63 0 R"
        + "/PieceInfo<</App1<</Private 64 0 R>>>>/AF[65 0 R]",
        "imgbytes")
      + "62 0 obj<</Type/Filespec/F(ext.tif)>>endobj\n"
      + streamObj(63, "/Type/Metadata/Subtype/XML",
        "<x>(fake) Tj</x>")
      + streamObj(64, "", "priv (fake) Tj data")
      + "65 0 obj<</Type/Filespec/F(a.txt)/EF<</F 66 0 R>>>>endobj\n"
      + streamObj(66, "/Type/EmbeddedFile", "af (fake) Tj data")));
    const im = r.images[0];
    expect(im?.softMaskInData).toBe(1);
    expect(im?.opiVersions).toEqual(["1.3", "2.0"]);
    expect(im?.opiHasFile).toBe(true);
    expect(im?.id).toBe("img-42");
    expect(im?.structParent).toBe(7);
    expect(im?.metadataBytes).toBe(16);
    expect(im?.pieceInfoApps).toBe(1);
    expect(im?.associatedFiles).toBe(1);
    expect(r.text).toBe("page text");
    expect(JSON.stringify(im)).not.toContain("secret");
  });

  test("bad shapes warned and defaulted", () => {
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, `${IMG}/Decode[0 1 0]/DecodeParms 5`
        + "/Mask[0 -1]/SMaskInData 9/OPI 5/ID 3"
        + "/StructParent -1/Metadata 99 0 R/PieceInfo 5/AF 5",
        "imgbytes")));
    const im = r.images[0];
    expect(im?.decode).toBeUndefined();
    expect(im?.decodeParms).toBeUndefined();
    expect(im?.mask).toBeUndefined();
    expect(im?.softMaskInData).toBeUndefined();
    expect(im?.opiVersions).toBeUndefined();
    expect(im?.id).toBeUndefined();
    expect(im?.structParent).toBeUndefined();
    expect(im?.metadataBytes).toBeUndefined();
    expect(im?.pieceInfoApps).toBeUndefined();
    expect(im?.associatedFiles).toBeUndefined();
    for (const frag of ["/Decode 不是", "/DecodeParms 形状",
      "/Mask 颜色键", "/SMaskInData 不是", "/OPI 不是",
      "/ID 不是", "/StructParent 不是", "/Metadata 不是",
      "/PieceInfo 不是", "/AF 形状"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("inline image D and DP abbreviations", () => {
    const content = "BT (page text) Tj ET q 10 0 0 10 0 0 cm "
      + "BI /W 2 /H 1 /CS /RGB /BPC 8 /F /Fl /D [1 0 0 1 0 1] "
      + "/DP <</Predictor 12 /Columns 2>> ID abcdef EI Q";
    const r = extractPdfText(makePdf("60 0 R",
      streamObj(60, IMG, "imgbytes"), content));
    const inline = r.images.find((im) => im.inline);
    expect(inline?.decode).toEqual([1, 0, 0, 1, 0, 1]);
    expect(inline?.decodeParms).toEqual([{ predictor: 12, columns: 2 }]);
    expect(r.text).toBe("page text");
  });

  test("inspect shows decode predictor mask opi", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-b266-"));
    const path = join(dir, "img.pdf");
    writeFileSync(path, makePdf("60 0 R",
      streamObj(60, `${IMG}/Filter/FlateDecode/Decode[0 1 0 1 0 1]`
        + "/DecodeParms<</Predictor 15/Columns 4>>"
        + "/Mask[0 10 0 10 0 10]/SMaskInData 2"
        + "/OPI<</2.0<</F(ext.tif)>>>>/ID(pic1)",
        "imgbytes")));
    const out = await inspectPdf(path);
    expect(out).toContain("Decode[0 1 0 1 0 1]");
    expect(out).toContain("预测器 15");
    expect(out).toContain("颜色键[0 10 0 10 0 10]");
    expect(out).toContain("SMaskInData 2");
    expect(out).toContain("OPI 2.0（外部文件，不导出）");
    expect(out).toContain("ID pic1");
    expect(out).not.toContain("ext.tif");
  });
});
