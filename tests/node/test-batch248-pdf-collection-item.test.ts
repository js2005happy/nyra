// 第 248 批守卫：作品集条目 /CI 字段值并入附件清单
// （假 PDF）。Schema 类型日期规范化、/V+/P 字典形态、
// 未知字段明示仍列、坏形状跳过、未内嵌条目也带字段、
// inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dict = ""): string {
  return `${num} 0 obj<<${dict}/Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

const SCHEMA = "/Collection<</Schema<</Title<</Type/S>>"
  + "/Pages<</Type/N>>/When<</Type/D>>/Kind<</Type/S>>>>>>";

function makePdf(opts: {
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

function withAttachment(ci: string, embedded = true): Buffer {
  return makePdf({
    catalogExtra: SCHEMA
      + "/Names<</EmbeddedFiles<</Names[(report.pdf) 10 0 R]>>>>",
    extraObjects:
      `10 0 obj<</Type/Filespec/F(report.pdf)/CI ${ci}`
      + (embedded ? "/EF<</F 11 0 R>>" : "") + ">>endobj\n"
      + streamObj(11, "file-bytes"),
  });
}

describe("batch248 pdf collection item", () => {
  test("ci fields merged with date normalization", () => {
    const r = extractPdfText(withAttachment(
      "<</Title(Annual report)/Pages 12/When(D:20261218093000Z)>>"));
    expect(r.attachments).toHaveLength(1);
    expect(r.attachments[0]?.collectionItem).toEqual({
      Title: "Annual report",
      Pages: "12",
      When: "2026-12-18T09:30:00Z",
    });
    expect(r.attachments[0]?.embedded).toBe(true);
  });

  test("ci dict value with prefix", () => {
    const r = extractPdfText(withAttachment(
      "<</Pages<</V 12/P(pp. )>>/Kind<</V(Report)>>>>"));
    expect(r.attachments[0]?.collectionItem).toEqual({
      Pages: "pp. 12",
      Kind: "Report",
    });
  });

  test("ci unknown field warned but listed", () => {
    const r = extractPdfText(withAttachment(
      "<</Title(X)/Mystery(Y)>>"));
    expect(r.attachments[0]?.collectionItem).toEqual({
      Title: "X", Mystery: "Y",
    });
    expect(r.warnings.some((w) => w.includes("Mystery")
      && w.includes("不在"))).toBe(true);
  });

  test("ci bad value shapes skipped", () => {
    const r = extractPdfText(withAttachment(
      "<</Title[1 2]/Pages<</P(only prefix)>>/Kind(Z)>>"));
    expect(r.attachments[0]?.collectionItem).toEqual({ Kind: "Z" });
    expect(r.warnings.some((w) => w.includes("/CI 字段 Title"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/CI 字段 Pages"))).toBe(true);
  });

  test("ci not a dict warned", () => {
    const r = extractPdfText(withAttachment("42"));
    expect(r.attachments[0]?.collectionItem).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/CI 不是字典"))).toBe(true);
  });

  test("ci on unembedded attachment still listed", () => {
    const r = extractPdfText(withAttachment(
      "<</Title(External)>>", false));
    expect(r.attachments[0]?.embedded).toBe(false);
    expect(r.attachments[0]?.collectionItem).toEqual({ Title: "External" });
  });

  test("ci without collection schema listed without unknown warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</EmbeddedFiles<</Names[(a.pdf) 10 0 R]>>>>",
      extraObjects:
        "10 0 obj<</Type/Filespec/F(a.pdf)"
        + "/CI<</Title(Solo)/When(D:20260101)>>/EF<</F 11 0 R>>>>endobj\n"
        + streamObj(11, "bytes"),
    }));
    expect(r.attachments[0]?.collectionItem).toEqual({
      Title: "Solo", When: "D:20260101",
    });
    expect(r.warnings.some((w) => w.includes("不在"))).toBe(false);
  });

  test("inspect shows collection item fields", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch248-"));
    const file = join(dir, "portfolio.pdf");
    writeFileSync(file, withAttachment(
      "<</Title(Annual report)/Pages 12>>"));
    const out = await inspectPdf(file);
    expect(out).toContain("作品集字段 Title=Annual report、Pages=12");
  });
});
