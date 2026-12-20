// 第 223 批守卫：FileAttachment 批注 /FS 附件并入清单
// （假 PDF，只读列明不导出）。页号/说明回退/与名字树去重/
// 直写 filespec/缺失明示/未内嵌/无页树不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dictExtra = ""): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n${content}\nendstream endobj\n`;
}

/** 两页文档：第 1 页批注 annots1、第 2 页批注 annots2（对象号数组串）。 */
function docPdf(catalogExtra: string, annots1: string, annots2: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R${annots1}>>endobj\n`
    + `4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R${annots2}>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const ANNOT = "30 0 obj<</Type/Annot/Subtype/FileAttachment/Rect[0 0 20 20]"
  + "/Contents(raw numbers)/FS 20 0 R>>endobj\n";
const FILESPEC = "20 0 obj<</Type/Filespec/F(data.csv)/EF<</F 21 0 R>>>>endobj\n";
const EF_STREAM = streamObj(21, "BT (secret) Tj ET",
  "/Type/EmbeddedFile/Subtype/text#2Fcsv");

describe("batch223 pdf file attachment annotations", () => {
  test("annotation fs merges with page and contents fallback", () => {
    const r = extractPdfText(docPdf("", "/Annots[30 0 R]", "", ANNOT + FILESPEC + EF_STREAM));
    expect(r.attachments).toEqual([{
      name: "data.csv", fileName: "data.csv", description: "raw numbers",
      mimeType: "text/csv", size: 17, page: 1, spec: {
        objectNum: 20, type: "Filespec",
        streams: [{ key: "F", objectNum: 21, encodedBytes: 17, mimeType: "text/csv" }],
      }, embedded: true,
    }]);
    expect(r.text).toContain("page one");
    expect(r.text).not.toContain("secret");
    expect(r.annotations[0]?.subtype).toBe("FileAttachment");
  });

  test("same filespec in name tree dedups and gains the page", () => {
    const catalog = "/Names<</EmbeddedFiles<</Names[(data.csv) 20 0 R]>>>>";
    const spec = "20 0 obj<</Type/Filespec/F(data.csv)/Desc(tree desc)"
      + "/EF<</F 21 0 R>>>>endobj\n";
    const r = extractPdfText(docPdf(catalog, "/Annots[30 0 R]", "", ANNOT + spec + EF_STREAM));
    expect(r.attachments).toEqual([{
      name: "data.csv", fileName: "data.csv", description: "tree desc",
      mimeType: "text/csv", size: 17, page: 1, spec: {
        objectNum: 20, type: "Filespec",
        streams: [{ key: "F", objectNum: 21, encodedBytes: 17, mimeType: "text/csv" }],
      }, embedded: true,
    }]);
  });

  test("inline fs on second page; other subtypes ignored", () => {
    const annots2 = "/Annots[<</Type/Annot/Subtype/FileAttachment"
      + "/FS<</Type/Filespec/F(note.txt)/EF<</F 21 0 R>>>>>>"
      + " 31 0 R]";
    const extra = "31 0 obj<</Type/Annot/Subtype/Text/Contents(hi)>>endobj\n"
      + streamObj(21, "hello", "/Type/EmbeddedFile");
    const r = extractPdfText(docPdf("", "", annots2, extra));
    expect(r.attachments).toEqual([{
      name: "note.txt", fileName: "note.txt", size: 5, page: 2,
      spec: {
        inline: true, type: "Filespec",
        streams: [{ key: "F", objectNum: 21, encodedBytes: 5 }],
      },
      embedded: true,
    }]);
  });

  test("missing fs and missing filespec object are explicit", () => {
    const noFs = "30 0 obj<</Type/Annot/Subtype/FileAttachment/Rect[0 0 1 1]>>endobj\n";
    const r1 = extractPdfText(docPdf("", "/Annots[30 0 R]", "", noFs));
    expect(r1.attachments).toEqual([]);
    expect(r1.warnings.some((w) =>
      w.includes("第 1 页 FileAttachment 批注无 /FS"))).toBe(true);
    const r2 = extractPdfText(docPdf("", "/Annots[30 0 R]", "", ANNOT));
    expect(r2.attachments).toEqual([]);
    expect(r2.warnings.some((w) =>
      w.includes("附件 filespec 对象 20 不存在"))).toBe(true);
  });

  test("external fs without ef is explicit not embedded", () => {
    const spec = "20 0 obj<</Type/Filespec/F(linked.pdf)>>endobj\n";
    const r = extractPdfText(docPdf("", "", "/Annots[30 0 R]", ANNOT + spec));
    expect(r.attachments).toEqual([{
      name: "linked.pdf", fileName: "linked.pdf",
      description: "raw numbers", page: 2,
      spec: { objectNum: 20, type: "Filespec" },
      embedded: false,
    }]);
    expect(r.warnings.some((w) => w.includes("无 /EF 内嵌流"))).toBe(true);
  });

  test("no page tree does not guess the page", () => {
    const buf = Buffer.from(
      "%PDF-1.7\n" + ANNOT + FILESPEC + EF_STREAM + "%%EOF\n", "latin1");
    const r = extractPdfText(buf);
    expect(r.attachments).toEqual([]);
    expect(r.warnings.some((w) =>
      w.includes("FileAttachment 批注附件页属不明未读"))).toBe(true);
  });

  test("inspect pdf shows the annotation page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch223-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, docPdf("", "/Annots[30 0 R]", "", ANNOT + FILESPEC + EF_STREAM));
    const out = await inspectPdf(path);
    expect(out).toContain("- 附件：1 个");
    expect(out).toContain("- data.csv [text/csv] 17 字节：raw numbers（第 1 页批注）");
  });
});
