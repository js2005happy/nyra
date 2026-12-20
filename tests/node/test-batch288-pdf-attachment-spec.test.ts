// 第 288 批守卫：PDF 附件 filespec 细节（假 PDF，只列不打开）。
// filespec 对象号/Type/未识别键、/EF 双流逐条（编码字节/
// 过滤器/解码参数/Params 与流未识别键）、双流都排除正文、
// UF 缺失回退 F、坏形状明示、inspect 展示。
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

describe("batch288 pdf attachment spec", () => {
  test("dual ef streams listed, both excluded from page text", () => {
    const extra = "20 0 obj<</Type/Filespec/F(data.csv)/UF(data.csv)"
      + "/EF<</F 21 0 R/UF 22 0 R>>>>endobj\n"
      + streamObj(21, "BT (f stream secret) Tj ET",
        "/Type/EmbeddedFile/Subtype/text#2Fcsv")
      + streamObj(22, "BT (uf stream secret) Tj ET",
        "/Type/EmbeddedFile/Subtype/text#2Fcsv/Filter/FlateDecode");
    const r = extractPdfText(docPdf(NAMES, extra));
    expect(r.text).toContain("page one");
    expect(r.text).not.toContain("f stream secret");
    expect(r.text).not.toContain("uf stream secret");
    expect(r.attachments[0]?.spec).toEqual({
      objectNum: 20,
      type: "Filespec",
      streams: [
        { key: "F", objectNum: 21, encodedBytes: 26, mimeType: "text/csv" },
        {
          key: "UF", objectNum: 22, encodedBytes: 27,
          filters: ["FlateDecode"], mimeType: "text/csv",
        },
      ],
    });
    expect(r.attachments[0]?.embedded).toBe(true);
  });

  test("custom keys listed by name only, nested stream excluded", () => {
    const extra = "20 0 obj<</Type/Filespec/F(data.csv)/VendorData(secret-value)"
      + "/VendorStream 23 0 R/EF<</F 21 0 R/VendorEf(secret-ef)>>>>endobj\n"
      + streamObj(21, "a,b", "/Type/EmbeddedFile/Subtype/text#2Fcsv"
        + "/Params<</Size 3/VendorParam(secret-param)>>/VendorKey(secret-stream)")
      + streamObj(23, "BT (vendor secret) Tj ET");
    const r = extractPdfText(docPdf(NAMES, extra));
    const spec = r.attachments[0]?.spec;
    expect(spec?.customKeys).toEqual(["VendorData", "VendorStream"]);
    expect(spec?.efCustomKeys).toEqual(["VendorEf"]);
    expect(spec?.streams?.[0]?.paramsCustomKeys).toEqual(["VendorParam"]);
    expect(spec?.streams?.[0]?.customKeys).toEqual(["VendorKey"]);
    expect(JSON.stringify(spec)).not.toContain("secret-");
    expect(r.text).not.toContain("vendor secret");
  });

  test("decode parms flag and filter array", () => {
    const extra = "20 0 obj<</Type/Filespec/F(data.csv)/EF<</UF 21 0 R>>>>endobj\n"
      + streamObj(21, "a,b", "/Type/EmbeddedFile"
        + "/Filter[/ASCIIHexDecode/FlateDecode]/DecodeParms[null<</Predictor 12>>]");
    const r = extractPdfText(docPdf(NAMES, extra));
    expect(r.attachments[0]?.spec?.streams?.[0]).toEqual({
      key: "UF", objectNum: 21, encodedBytes: 3,
      filters: ["ASCIIHexDecode", "FlateDecode"], hasDecodeParms: true,
    });
  });

  test("missing uf stream falls back to f for top-level fields", () => {
    const extra = "20 0 obj<</Type/Filespec/F(data.csv)"
      + "/EF<</F 21 0 R/UF 99 0 R>>>>endobj\n"
      + streamObj(21, "a,b", "/Type/EmbeddedFile/Subtype/text#2Fcsv"
        + "/Params<</Size 3>>");
    const r = extractPdfText(docPdf(NAMES, extra));
    expect(r.attachments[0]?.embedded).toBe(true);
    expect(r.attachments[0]?.mimeType).toBe("text/csv");
    expect(r.attachments[0]?.size).toBe(3);
    expect(r.attachments[0]?.spec?.streams).toEqual([
      { key: "F", objectNum: 21, encodedBytes: 3, mimeType: "text/csv" },
      { key: "UF", objectNum: 99 },
    ]);
    expect(r.warnings.some((w) => w.includes("内嵌流对象 99 不存在"))).toBe(true);
  });

  test("non-filespec type and inline spec are explicit", () => {
    const extra = "20 0 obj<</Type/NotFilespec/F(data.csv)/EF<</F 21 0 R>>>>endobj\n"
      + streamObj(21, "a,b", "/Type/EmbeddedFile");
    const r = extractPdfText(docPdf(NAMES, extra));
    expect(r.attachments[0]?.spec?.type).toBe("NotFilespec");
    expect(r.warnings.some((w) => w.includes("应为 /Filespec"))).toBe(true);
    const inline = extractPdfText(docPdf(
      "/AF[<</Type/Filespec/F(inline.txt)/EF<</F 21 0 R>>>>]",
      streamObj(21, "hi", "/Type/EmbeddedFile")));
    expect(inline.attachments[0]?.spec?.inline).toBe(true);
    expect(inline.attachments[0]?.spec?.objectNum).toBeUndefined();
  });

  test("bad shapes are explicit, fields omitted not guessed", () => {
    const extra = "20 0 obj<</Type 42/F(data.csv)"
      + "/EF<</F(data.csv)/UF 21 0 R>>>>endobj\n"
      + "21 0 obj<</Length -3/Filter 42/Params 42>>stream\na,b\nendstream endobj\n";
    const r = extractPdfText(docPdf(NAMES, extra));
    const spec = r.attachments[0]?.spec;
    expect(spec?.type).toBeUndefined();
    expect(spec?.streams).toEqual([{ key: "UF", objectNum: 21 }]);
    expect(r.warnings.some((w) => w.includes("/Type 不是名字"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/EF /F 不是流引用"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Length 不是非负整数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Filter 形状认不出"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Params 不是字典"))).toBe(true);
  });

  test("external reference still carries spec without streams", () => {
    const extra = "20 0 obj<</Type/Filespec/F(linked.pdf)>>endobj\n";
    const r = extractPdfText(docPdf(
      NAMES.replace("data.csv", "linked.pdf"), extra));
    expect(r.attachments[0]?.embedded).toBe(false);
    expect(r.attachments[0]?.spec).toEqual({ objectNum: 20, type: "Filespec" });
  });

  test("inspect pdf shows spec and dual streams", async () => {
    const extra = "20 0 obj<</Type/Filespec/F(data.csv)/VendorData(x)"
      + "/EF<</F 21 0 R/UF 22 0 R>>>>endobj\n"
      + streamObj(21, "a,b", "/Type/EmbeddedFile/Subtype/text#2Fcsv")
      + streamObj(22, "a,b", "/Type/EmbeddedFile/Subtype/text#2Fcsv"
        + "/Filter/FlateDecode");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch288-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, docPdf(NAMES, extra));
    const out = await inspectPdf(path);
    expect(out).toContain("filespec 对象 20");
    expect(out).toContain("内嵌流 F 对象 21 3 编码字节");
    expect(out).toContain("UF 对象 22 3 编码字节 FlateDecode");
    expect(out).toContain("未识别键 VendorData");
  });
});
