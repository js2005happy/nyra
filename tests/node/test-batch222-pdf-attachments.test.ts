// 第 222 批守卫：PDF 内嵌附件清单（假 PDF，只读列明不导出）。
// EmbeddedFiles 名字树 + Catalog /AF、filespec/EF/Params
// 字段、未内嵌/缺失明示、附件流不冒充页面文本。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dictExtra = ""): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n${content}\nendstream endobj\n`;
}

function docPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const NAMES = "/Names<</EmbeddedFiles<</Names[(data.csv) 20 0 R]>>>>";
const FILESPEC = "20 0 obj<</Type/Filespec/F(data.csv)/UF(data-2026.csv)"
  + "/Desc(Q3 raw data)/AFRelationship/Source/EF<</F 21 0 R/UF 21 0 R>>>>endobj\n";
const EF_STREAM = streamObj(21, "a,b\n1,2\n",
  "/Type/EmbeddedFile/Subtype/text#2Fcsv"
  + "/Params<</Size 8/CreationDate(D:20261218073000+08'00')"
  + "/ModDate(D:20261219)/CheckSum<0123456789abcdeffedcba9876543210>>>");

describe("batch222 pdf attachments", () => {
  test("embedded files name tree with filespec and params", () => {
    const r = extractPdfText(docPdf(NAMES, FILESPEC + EF_STREAM));
    expect(r.attachments).toEqual([{
      name: "data.csv",
      fileName: "data-2026.csv",
      description: "Q3 raw data",
      mimeType: "text/csv",
      size: 8,
      creationDate: "2026-12-18T07:30:00+08:00",
      modificationDate: "2026-12-19",
      checksum: "0123456789abcdeffedcba9876543210",
      relationship: "Source",
      spec: {
        objectNum: 20, type: "Filespec",
        streams: [
          { key: "F", objectNum: 21, encodedBytes: 8, mimeType: "text/csv" },
          { key: "UF", objectNum: 21, encodedBytes: 8, mimeType: "text/csv" },
        ],
      },
      embedded: true,
    }]);
  });

  test("kids subtree, af dedup, and size falls back to stream length", () => {
    const catalog = "/Names<</EmbeddedFiles<</Kids[22 0 R]>>>>/AF[20 0 R 23 0 R]";
    const extra = "22 0 obj<</Names[(notes.txt) 20 0 R]>>endobj\n"
      + "20 0 obj<</Type/Filespec/F(notes.txt)/EF<</F 21 0 R>>>>endobj\n"
      + streamObj(21, "hello", "/Type/EmbeddedFile")
      + "23 0 obj<</Type/Filespec/F(extra.bin)/EF<</F 24 0 R>>>>endobj\n"
      + streamObj(24, "xyz", "/Type/EmbeddedFile/Subtype/application#2Foctet-stream");
    const r = extractPdfText(docPdf(catalog, extra));
    expect(r.attachments).toEqual([
      {
        name: "notes.txt", fileName: "notes.txt", size: 5,
        spec: {
          objectNum: 20, type: "Filespec",
          streams: [{ key: "F", objectNum: 21, encodedBytes: 5 }],
        },
        embedded: true,
      },
      {
        name: "extra.bin", fileName: "extra.bin",
        mimeType: "application/octet-stream", size: 3,
        spec: {
          objectNum: 23, type: "Filespec",
          streams: [{
            key: "F", objectNum: 24, encodedBytes: 3,
            mimeType: "application/octet-stream",
          }],
        },
        embedded: true,
      },
    ]);
  });

  test("external reference without ef is explicit not embedded", () => {
    const extra = "20 0 obj<</Type/Filespec/F(linked.pdf)/Desc(elsewhere)>>endobj\n";
    const r = extractPdfText(docPdf(NAMES.replace("data.csv", "linked.pdf"), extra));
    expect(r.attachments).toEqual([{
      name: "linked.pdf", fileName: "linked.pdf",
      description: "elsewhere",
      spec: { objectNum: 20, type: "Filespec" },
      embedded: false,
    }]);
    expect(r.warnings.some((w) => w.includes("无 /EF 内嵌流"))).toBe(true);
  });

  test("missing filespec, missing stream, and non-dict are explicit", () => {
    const missingSpec = extractPdfText(docPdf(NAMES, ""));
    expect(missingSpec.attachments).toEqual([]);
    expect(missingSpec.warnings.some((w) =>
      w.includes("附件 filespec 对象 20 不存在"))).toBe(true);
    const missingStream = extractPdfText(docPdf(NAMES, FILESPEC));
    expect(missingStream.attachments[0]?.embedded).toBe(false);
    expect(missingStream.warnings.some((w) =>
      w.includes("内嵌流对象 21 不存在"))).toBe(true);
    const notDict = extractPdfText(docPdf(
      "/Names<</EmbeddedFiles<</Names[(x) 20 0 R]>>>>",
      "20 0 obj[(not a dict)]endobj\n"));
    expect(notDict.attachments).toEqual([]);
    expect(notDict.warnings.some((w) => w.includes("filespec 不是字典"))).toBe(true);
  });

  test("attachment stream content is not page text", () => {
    const extra = FILESPEC
      + streamObj(21, "BT (secret attachment) Tj ET", "/Type/EmbeddedFile");
    const r = extractPdfText(docPdf(NAMES, extra));
    expect(r.text).toContain("page one");
    expect(r.text).not.toContain("secret attachment");
    expect(r.attachments[0]?.embedded).toBe(true);
  });

  test("no attachments is empty; non-array af is explicit", () => {
    const none = extractPdfText(docPdf("", ""));
    expect(none.attachments).toEqual([]);
    expect(none.warnings.some((w) => w.includes("附件"))).toBe(false);
    const badAf = extractPdfText(docPdf("/AF 20 0 R", FILESPEC + EF_STREAM));
    expect(badAf.attachments).toEqual([]);
    expect(badAf.warnings.some((w) => w.includes("/AF 不是数组"))).toBe(true);
  });

  test("inspect pdf shows the attachments section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch222-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, docPdf(NAMES, FILESPEC + EF_STREAM));
    const out = await inspectPdf(path);
    expect(out).toContain("- 附件：1 个");
    expect(out).toContain("## 附件（只列不打开）");
    expect(out).toContain("- data-2026.csv [text/csv] 8 字节：Q3 raw data（Source）");
  });
});
