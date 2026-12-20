// 第 263 批守卫：PDF 媒体批注细节（假 PDF）。
// Sound/Movie/Screen/RichMedia/3D 只列不播放不导出，
// 媒体流字节含 Tj 字样不冒充页面文本，未挂页/无页树
// 媒体流同样排除，形状不合明示不猜。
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

// 一页，Annots 由参数给，extra 追加对象。
function mediaPdf(annots: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Annots${annots}>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch263 pdf media annotations", () => {
  test("sound details listed, sound stream not page text", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Sound/Rect[0 0 10 10]"
      + "/Sound 20 0 R>>endobj\n"
      + streamObj(20, "/R 44100/C 2/B 16/E/Signed/CO/ADPCM",
        "BT (sound fake) Tj ET")));
    expect(r.annotations).toEqual([{
      page: 1, subtype: "Sound", rect: [0, 0, 10, 10],
      media: {
        kind: "sound", objectNum: 20,
        encodedBytes: "BT (sound fake) Tj ET".length,
        sampleRate: 44100, channels: 2, bitsPerSample: 16,
        encoding: "Signed", compression: "ADPCM",
      },
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("sound fake");
  });

  test("movie details with embedded file and poster stream excluded", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Movie/Rect[0 0 10 10]"
      + "/Movie<</F<</Type/Filespec/F(clip.mov)/UF(clip-unicode.mov)"
      + "/EF<</F 21 0 R>>>>/Aspect[16 9]/Rotate 90/Poster 22 0 R>>"
      + "/A<</Mode/Repeat>>>>endobj\n"
      + streamObj(21, "", "BT (movie fake) Tj ET")
      + streamObj(22, "/Subtype/Form/BBox[0 0 10 10]",
        "BT (poster fake) Tj ET")));
    expect(r.annotations[0]?.media).toEqual({
      kind: "movie", fileName: "clip-unicode.mov",
      aspect: [16, 9], rotate: 90, poster: true,
      activationMode: "Repeat",
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("movie fake");
    expect(r.text).not.toContain("poster fake");
  });

  test("screen rendition clip details, clip stream excluded", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Screen/Rect[0 0 10 10]"
      + "/MK<</CA(Play clip)>>"
      + "/A<</S/Rendition/R 20 0 R>>>>endobj\n"
      + "20 0 obj<</Type/Rendition/S/MR/N(intro)"
      + "/MH<</S/MCD/CT(video/mp4)"
      + "/D<</Type/Filespec/F(intro.mp4)/EF<</F 21 0 R>>>>>>>>endobj\n"
      + streamObj(21, "", "BT (clip fake) Tj ET")));
    expect(r.annotations[0]?.media).toEqual({
      kind: "screen", objectNum: 20, caption: "Play clip",
      renditionName: "intro", clipContentType: "video/mp4",
      fileName: "intro.mp4",
    });
    expect(r.text).not.toContain("clip fake");
  });

  test("rich media assets and activation, asset stream excluded", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/RichMedia/Rect[0 0 10 10]"
      + "/RichMediaContent 20 0 R"
      + "/RichMediaSettings<</Activation<</Condition/XA>>"
      + "/Deactivation<</Condition/XD>>>>>>endobj\n"
      + "20 0 obj<</Assets<</Names[(scene.u3d) 21 0 R (tex.png) 22 0 R]>>"
      + "/Configurations[<<>> <<>>]>>endobj\n"
      + "21 0 obj<</Type/Filespec/F(scene.u3d)/EF<</F 23 0 R>>>>endobj\n"
      + "22 0 obj<</Type/Filespec/F(tex.png)>>endobj\n"
      + streamObj(23, "", "BT (asset fake) Tj ET")));
    expect(r.annotations[0]?.media).toEqual({
      kind: "richMedia", objectNum: 20,
      assetNames: ["scene.u3d", "tex.png"],
      configurationCount: 2,
      activationMode: "XA", deactivationMode: "XD",
    });
    expect(r.text).not.toContain("asset fake");
  });

  test("3d stream view and activation, stream excluded", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/3D/Rect[0 0 10 10]"
      + "/3DD 20 0 R/3DV<</XN(Front view)/IN(front)>>"
      + "/3DA<</A/PO/D/PC/TB true/NP false>>>>endobj\n"
      + streamObj(20, "", "BT (model fake) Tj ET")));
    expect(r.annotations[0]?.media).toEqual({
      kind: "threeD", objectNum: 20,
      encodedBytes: "BT (model fake) Tj ET".length,
      viewName: "Front view",
      activationMode: "PO", deactivationMode: "PC",
      toolbar: true, navigator: false,
    });
    expect(r.text).not.toContain("model fake");
  });

  test("orphan media annotation stream excluded with warning", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]>>endobj\n"
      + "30 0 obj<</Type/Annot/Subtype/Sound/Rect[0 0 5 5]"
      + "/Sound 31 0 R>>endobj\n"
      + streamObj(31, "/R 8000", "BT (orphan fake) Tj ET")));
    expect(r.annotations).toHaveLength(1);
    expect(r.annotations[0]?.media).toBeUndefined();
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("orphan fake");
    expect(r.warnings.some((w) => w.includes("未挂页批注媒体流"))).toBe(true);
  });

  test("bad shapes warned, fields omitted not guessed", () => {
    const r = extractPdfText(mediaPdf(
      "[19 0 R 24 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Sound/Rect[0 0 10 10]"
      + "/Sound 20 0 R>>endobj\n"
      + streamObj(20, "/R -1/C 0/B(16)/E 7", "x")
      + "24 0 obj<</Type/Annot/Subtype/Movie/Rect[0 0 10 10]"
      + "/Movie<</Aspect[16]/Rotate 45/Poster 99 0 R>>>>endobj\n"));
    expect(r.annotations[0]?.media).toEqual({
      kind: "sound", objectNum: 20, encodedBytes: 1,
    });
    expect(r.annotations[1]?.media).toEqual({ kind: "movie" });
    expect(r.warnings.some((w) => w.includes("/R 采样率形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Aspect 不是两个正数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Poster 形状不合"))).toBe(true);
  });

  test("inspect shows media summary and line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch263-"));
    const path = join(dir, "media.pdf");
    writeFileSync(path, mediaPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Sound/Rect[0 0 10 10]"
      + "/Sound 20 0 R>>endobj\n"
      + streamObj(20, "/R 22050/C 1/B 8/E/Unsigned", "abc")));
    const out = await inspectPdf(path);
    expect(out).toContain("媒体 1 条（只列不播放）");
    expect(out).toContain("媒体 sound 22050Hz 1 声道 8 位 Unsigned");
    expect(out).toContain("3 字节（不导出）");
  });
});
