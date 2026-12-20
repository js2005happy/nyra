// 第 258 批守卫：批注细节（假 PDF）。名称/主题/日期/颜色/
// 不透明度/边框/标志位/几何计数/回复关系只列不应用，
// 坏形状明示不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(annots: string, objects: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R/Annots[${annots}]>>endobj\n`
    + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

describe("batch258 pdf annotation details", () => {
  test("markup identity dates color opacity listed", () => {
    const r = extractPdfText(pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Highlight/T(Alice)/NM(note-1)"
      + "/Subj(review)/M(D:20261218120000Z)"
      + "/CreationDate(D:20261201093000+08'00')"
      + "/C[1 0.85 0]/IC[0.2]/CA 0.5"
      + "/QuadPoints[0 10 100 10 0 0 100 0 0 30 50 30 0 20 50 20]>>endobj\n"));
    const a = r.annotations[0];
    expect(a?.name).toBe("note-1");
    expect(a?.subject).toBe("review");
    expect(a?.modified).toContain("2026-12-18");
    expect(a?.creationDate).toContain("2026-12-01");
    expect(a?.color).toEqual([1, 0.85, 0]);
    expect(a?.interiorColor).toEqual([0.2]);
    expect(a?.opacity).toBe(0.5);
    expect(a?.quadCount).toBe(2);
  });

  test("border border-style and flags decoded", () => {
    const r = extractPdfText(pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Square/Border[2 2 1.5[3 2]]"
      + "/BS<</W 2/S/D/D[4 2]>>/F 836>>endobj\n"));
    const a = r.annotations[0];
    expect(a?.border).toEqual({
      cornerRadiusX: 2, cornerRadiusY: 2, width: 1.5, dash: [3, 2],
    });
    expect(a?.borderStyle).toEqual({ width: 2, style: "D", dash: [4, 2] });
    // 836 = print(4) + readOnly(64) + toggleNoView(256)
    // + lockedContents(512)。
    expect(a?.flags).toEqual(
      ["print", "readOnly", "toggleNoView", "lockedContents"]);
    expect(a?.hidden).toBeUndefined();
  });

  test("geometry counts for polygon and ink", () => {
    const r = extractPdfText(pdf("5 0 R 6 0 R",
      "5 0 obj<</Type/Annot/Subtype/Polygon/Vertices[0 0 10 0 10 10]>>endobj\n"
      + "6 0 obj<</Type/Annot/Subtype/Ink/InkList[[0 0 1 1 2 2][5 5 6 6]]>>endobj\n"));
    expect(r.annotations[0]?.vertexCount).toBe(3);
    expect(r.annotations[1]?.inkStrokes).toBe(2);
    expect(r.annotations[1]?.inkPoints).toBe(5);
  });

  test("icon intent open state and reply relation", () => {
    const r = extractPdfText(pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Text/Name/Comment/Open true"
      + "/IT/FreeTextTypeWriter/State(Accepted)/StateModel(Review)"
      + "/RT/R/IRT 9 0 R/StructParent 7>>endobj\n"
      + "9 0 obj<</Type/Annot/Subtype/Text>>endobj\n"));
    const a = r.annotations[0];
    expect(a?.icon).toBe("Comment");
    expect(a?.open).toBe(true);
    expect(a?.intent).toBe("FreeTextTypeWriter");
    expect(a?.state).toBe("Accepted");
    expect(a?.stateModel).toBe("Review");
    expect(a?.replyType).toBe("R");
    expect(a?.inReplyTo).toBe(9);
    expect(a?.structParent).toBe(7);
  });

  test("link highlight mode listed", () => {
    const r = extractPdfText(pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Link/H/I/Rect[0 0 10 10]"
      + "/A<</S/URI/URI(https://example.com)>> >>endobj\n"));
    expect(r.annotations[0]?.highlightMode).toBe("I");
    expect(r.annotations[0]?.uri).toBe("https://example.com");
  });

  test("bad shapes warned and omitted", () => {
    const r = extractPdfText(pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Highlight/C[1 2]/CA 1.5"
      + "/Border[1 2]/BS 42/F -1/QuadPoints[0 0 1]"
      + "/Vertices[0 0 1]/InkList[[0 0 1]]/Open maybe"
      + "/IRT 9/StructParent -2>>endobj\n"));
    const a = r.annotations[0];
    expect(a?.color).toBeUndefined();
    expect(a?.opacity).toBeUndefined();
    expect(a?.border).toBeUndefined();
    expect(a?.borderStyle).toBeUndefined();
    expect(a?.flags).toBeUndefined();
    expect(a?.quadCount).toBeUndefined();
    expect(a?.vertexCount).toBeUndefined();
    expect(a?.inkStrokes).toBeUndefined();
    expect(a?.open).toBeUndefined();
    expect(a?.inReplyTo).toBeUndefined();
    expect(a?.structParent).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/C 不是");
    expect(w).toContain("/CA 不是");
    expect(w).toContain("/Border 不是");
    expect(w).toContain("/BS 不是字典");
    expect(w).toContain("/F 不是非负整数");
    expect(w).toContain("/QuadPoints 不是");
    expect(w).toContain("/InkList 不是");
    expect(w).toContain("/Open 不是布尔");
    expect(w).toContain("/IRT 不是引用");
    expect(w).toContain("/StructParent 不是非负整数");
  });

  test("plain annotation has no detail fields", () => {
    const r = extractPdfText(pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Text/Contents(hi)>>endobj\n"));
    const a = r.annotations[0];
    expect(a?.contents).toBe("hi");
    expect(a?.name).toBeUndefined();
    expect(a?.color).toBeUndefined();
    expect(a?.flags).toBeUndefined();
    expect(r.warnings.join(" ")).not.toContain("批注 /");
  });

  test("inspect shows annotation details", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-annot-"));
    const p = join(d, "annot.pdf");
    writeFileSync(p, pdf("5 0 R",
      "5 0 obj<</Type/Annot/Subtype/Highlight/T(Alice)/NM(note-1)"
      + "/Subj(review)/C[1 0.85 0]/CA 0.5/F 4"
      + "/QuadPoints[0 10 100 10 0 0 100 0]>>endobj\n"));
    const out = await inspectPdf(p);
    expect(out).toContain("名 note-1");
    expect(out).toContain("主题 review");
    expect(out).toContain("颜色 1/0.85/0");
    expect(out).toContain("不透明度 0.5");
    expect(out).toContain("标志 print");
    expect(out).toContain("四边形 1");
  });
});
