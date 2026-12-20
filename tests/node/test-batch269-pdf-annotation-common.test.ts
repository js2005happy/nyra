// 第 269 批守卫：PDF 批注通用键细节（假 PDF）。
// 此前图层 /OC、关联文件 /AF、动作 /A 与附加动作 /AA、
// Link /PA 与目标名/视图、边框效果 /BE、语言 /Lang、
// 富文本 /RC、扩展数据 /ExData 整批不可见，/AF 内嵌流
// 字节含 Tj 字样还会冒充页面文本。现批注条目带 common
// （只列不应用不执行不打开），形状不合明示不猜，
// inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function mkPdf(annots: string, extra = ""): Buffer {
  const content = "BT (page text) Tj ET";
  return Buffer.from(
    "%PDF-1.7\n"
    + `5 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Annots${annots}>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch269 pdf annotation common", () => {
  test("layer, border effect, language, rich text, exdata listed", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Square/Rect[0 0 10 10]"
      + "/OC 20 0 R/BE<</S/C/I 1.5>>/Lang(zh-CN)"
      + "/RC(<p>hello</p>)/ExData<</K1 1/K2(x)>>>>endobj\n"
      + "20 0 obj<</Type/OCG/Name(Layer One)>>endobj\n"));
    expect(r.annotations[0]?.common).toEqual({
      layerObject: 20, layerKind: "OCG", layerName: "Layer One",
      borderEffect: { style: "C", intensity: 1.5 },
      language: "zh-CN", richTextChars: 12,
      exDataKeys: ["K1", "K2"],
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("hello");
  });

  test("ocmd group count and unknown layer kind retained", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R 21 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 5 5]"
      + "/OC<</Type/OCMD/OCGs[20 0 R 22 0 R]>>>>endobj\n"
      + "20 0 obj<</Type/OCG/Name(A)>>endobj\n"
      + "22 0 obj<</Type/OCG/Name(B)>>endobj\n"
      + "21 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 5 5]"
      + "/OC<</Type/Fancy/Name(X)>>>>endobj\n"));
    expect(r.annotations[0]?.common).toEqual({
      layerKind: "OCMD", layerGroupCount: 2,
    });
    expect(r.annotations[1]?.common).toEqual({
      layerKind: "Fancy", layerName: "X",
    });
    expect(r.warnings.some((w) => w.includes("/OC /Type 未知"))).toBe(true);
  });

  test("associated files counted, embedded stream not page text", () => {
    const secret = "BT (af secret) Tj ET";
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 5 5]"
      + "/AF[20 0 R]>>endobj\n"
      + "20 0 obj<</Type/Filespec/F(data.txt)/EF<</F 21 0 R>>>>endobj\n"
      + `21 0 obj<</Length ${secret.length}>>stream\n${secret}\nendstream endobj\n`));
    expect(r.annotations[0]?.common).toEqual({
      associatedFileCount: 1,
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("af secret");
  });

  test("orphan annotation associated stream excluded", () => {
    const secret = "BT (orphan af) Tj ET";
    const r = extractPdfText(mkPdf(
      "[]",
      "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 5 5]"
      + "/AF[20 0 R]>>endobj\n"
      + "20 0 obj<</Type/Filespec/F(d.txt)/EF<</F 21 0 R>>>>endobj\n"
      + `21 0 obj<</Length ${secret.length}>>stream\n${secret}\nendstream endobj\n`));
    expect(r.annotations).toEqual([]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("orphan af");
  });

  test("action and additional action types listed, not executed", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 5 5]"
      + "/A<</S/JavaScript/JS(app.alert\\(1\\))>>"
      + "/AA<</Fo<</S/JavaScript/JS(x)>>/Bl<</S/Named/N/Print>>>>>"
      + ">>endobj\n"));
    expect(r.annotations[0]?.common).toEqual({
      actionType: "JavaScript",
      additionalActions: [
        { trigger: "Fo", actionType: "JavaScript" },
        { trigger: "Bl", actionType: "Named" },
      ],
    });
    expect(JSON.stringify(r.annotations)).not.toContain("app.alert");
  });

  test("link page action, dest name and dest view", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R 21 0 R 23 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 5 5]"
      + "/Dest(chapter1)/PA<</S/GoTo/D[3 0 R/Fit]>>>>endobj\n"
      + "21 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 5 5]"
      + "/A<</S/GoTo/D[3 0 R/XYZ 0 100 2]>>>>endobj\n"
      + "23 0 obj<</Type/Annot/Subtype/Link/Rect[0 0 5 5]"
      + "/A<</S/URI/URI(https://example.com)/D[3 0 R/Fit]>>>>endobj\n"));
    expect(r.annotations[0]?.common).toEqual({
      pageActionType: "GoTo", destName: "chapter1",
    });
    expect(r.annotations[1]?.common).toEqual({
      actionType: "GoTo", destView: "XYZ",
    });
    expect(r.annotations[1]?.destPage).toBe(1);
    // 非 GoTo 动作带 /D 不误列本地目标视图。
    expect(r.annotations[2]?.common).toEqual({ actionType: "URI" });
    expect(r.annotations[2]?.uri).toBe("https://example.com");
  });

  test("bad shapes warned and omitted", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Square/Rect[0 0 5 5]"
      + "/OC 99 0 R/AF 7/A 7/AA 7/BE<</S/Z/I 9>>"
      + "/Lang 7/RC 7/ExData 7>>endobj\n"));
    expect(r.annotations[0]?.common).toEqual({
      borderEffect: { style: "Z" },
    });
    for (const frag of ["/OC 对象 99 不存在", "/AF 形状认不出",
      "/A 不是动作字典", "/AA 不是字典", "/BE /S 未知样式",
      "/BE /I 不是", "/Lang 不是", "/RC 不是", "/ExData 不是"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("inspect shows common", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-b269-"));
    const file = join(dir, "a.pdf");
    writeFileSync(file, mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Square/Rect[0 0 5 5]"
      + "/OC<</Type/OCG/Name(Layer One)>>/Lang(zh-CN)"
      + "/BE<</S/C/I 1>>>>endobj\n"));
    const out = await inspectPdf(file);
    expect(out).toContain("通用 图层 Layer One");
    expect(out).toContain("语言 zh-CN");
    expect(out).toContain("边框效果 C 强度 1");
  });
});
