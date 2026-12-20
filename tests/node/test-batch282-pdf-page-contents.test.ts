// 第 282 批守卫：每页 /Contents 内容流清单（假 PDF）。
// 按页序逐页列流对象号/编码字节/过滤器/解码参数有无/
// 跨页共享；缺失/无流/坏形状明示不猜，只列不解码。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, extra = ""): string {
  return `${num} 0 obj<</Length ${content.length}${extra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(objects: string): Buffer {
  return Buffer.from("%PDF-1.7\n" + objects + "%%EOF\n", "latin1");
}

const CATALOG = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n";

function pages(kids: string, count: number): string {
  return `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}>>endobj\n`;
}

describe("batch282 pdf page contents", () => {
  test("single stream listed with filter and decode parms", () => {
    const content = "BT (page text) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + streamObj(50, content,
        "/Filter/ASCII85Decode/DecodeParms<</Predictor 12>>")));
    expect(r.pageContents).toEqual([{
      page: 1,
      streams: [{
        objectNum: 50, encodedBytes: content.length,
        filters: ["ASCII85Decode"], hasDecodeParms: true,
      }],
      totalEncodedBytes: content.length,
    }]);
  });

  test("array streams listed in order with total", () => {
    const a = "BT (first) Tj ET";
    const b = "BT (second) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R"
      + "/Contents[50 0 R 51 0 R]>>endobj\n"
      + streamObj(50, a) + streamObj(51, b)));
    expect(r.pageContents).toEqual([{
      page: 1,
      streams: [
        { objectNum: 50, encodedBytes: a.length },
        { objectNum: 51, encodedBytes: b.length },
      ],
      totalEncodedBytes: a.length + b.length,
    }]);
    expect(r.text).toContain("first");
    expect(r.text).toContain("second");
  });

  test("stream shared across pages marked on both", () => {
    const content = "BT (shared) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + streamObj(50, content)));
    expect(r.pageContents.map((e) => e.streams[0]?.sharedPages))
      .toEqual([[1, 2], [1, 2]]);
  });

  test("missing and non-stream entries kept with warnings", () => {
    const content = "BT (page text) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R"
      + "/Contents[50 0 R 98 0 R 60 0 R]>>endobj\n"
      + streamObj(50, content)
      + "60 0 obj<</Type/Foo>>endobj\n"));
    expect(r.pageContents[0]?.streams).toEqual([
      { objectNum: 50, encodedBytes: content.length },
      { objectNum: 98 },
      { objectNum: 60 },
    ]);
    expect(r.pageContents[0]?.totalEncodedBytes).toBeUndefined();
    expect(r.warnings.some((w) => w.includes(
      "第 1 页内容流对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页内容流 60 无流数据或解码失败"))).toBe(true);
  });

  test("blank pages listed with empty streams", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Contents[]>>endobj\n"));
    expect(r.pageContents).toEqual([
      { page: 1, streams: [] },
      { page: 2, streams: [] },
    ]);
  });

  test("bad shapes warned and omitted, not guessed", () => {
    const content = "BT (page text) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents/Foo>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R"
      + "/Contents[(note) 50 0 R]>>endobj\n"
      + `50 0 obj<</Length -1/Filter 123>>stream\n${content}\n`
      + "endstream endobj\n"));
    expect(r.pageContents[0]).toEqual({ page: 1, streams: [] });
    expect(r.pageContents[1]?.streams).toEqual([{}, { objectNum: 50 }]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Contents 不是流引用或引用数组"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 2 页内容流条目不是流引用"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 2 页内容流 50 /Length 不是非负整数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "第 2 页内容流 50 /Filter 形状认不出"))).toBe(true);
  });

  test("indirect contents array and indirect length read", () => {
    const content = "BT (page text) Tj ET";
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 70 0 R>>endobj\n"
      + "70 0 obj[50 0 R]endobj\n"
      + `50 0 obj<</Length 60 0 R>>stream\n${content}\n`
      + "endstream endobj\n"
      + `60 0 obj ${content.length} endobj\n`));
    expect(r.pageContents).toEqual([{
      page: 1,
      streams: [{ objectNum: 50, encodedBytes: content.length }],
      totalEncodedBytes: content.length,
    }]);
  });

  test("inspect shows page contents", async () => {
    const content = "BT (page text) Tj ET";
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch282-"));
    const file = join(dir, "page-contents.pdf");
    writeFileSync(file, makePdf(CATALOG + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
      + streamObj(50, content, "/Filter/ASCII85Decode")));
    const out = await inspectPdf(file);
    expect(out).toContain("页内容流 2 条");
    expect(out).toContain(
      `- 第 1 页内容流 1 条（共 ${content.length} 字节）：`
      + `#50 ${content.length} 字节 ASCII85Decode 与第 2 页共享`
      + "（只列不解码）");
    expect(out).toContain(
      `- 第 2 页内容流 1 条（共 ${content.length} 字节）：`
      + `#50 ${content.length} 字节 ASCII85Decode 与第 1 页共享`
      + "（只列不解码）");
  });
});
