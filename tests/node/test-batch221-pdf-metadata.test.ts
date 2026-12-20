// 第 221 批守卫：PDF 文档元数据（假 PDF，只读）。
// Info 全字段+自定义条目、XMP 常用字段分开列不合并；
// 日期规范化、认不出原样；引用缺失/Subtype 非 XML/结构
// 损坏明示不猜；无元数据为空对象。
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

const INFO = "9 0 obj<</Title(Quarterly Report)/Author(Jane Doe)"
  + "/Subject(Q3 numbers)/Keywords(finance, q3)/Creator(Word Processor)"
  + "/Producer(PDF Maker 2.0)/CreationDate(D:20261218073000+08'00')"
  + "/ModDate(D:20261219)/Trapped/False/Department(Finance)>>endobj\n";

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
  + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
  + `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"`
  + ` xmlns:pdf="http://ns.adobe.com/pdf/1.3/"`
  + ` xmlns:xmp="http://ns.adobe.com/xap/1.0/">`
  + `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">XMP Title</rdf:li></rdf:Alt></dc:title>`
  + `<dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li><rdf:li>John Roe</rdf:li></rdf:Seq></dc:creator>`
  + `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">A &amp; B</rdf:li></rdf:Alt></dc:description>`
  + `<dc:subject><rdf:Bag><rdf:li>finance</rdf:li><rdf:li>q3</rdf:li></rdf:Bag></dc:subject>`
  + `<pdf:Keywords>finance, q3</pdf:Keywords><pdf:Producer>XMP Producer</pdf:Producer>`
  + `<xmp:CreatorTool>Editor 9</xmp:CreatorTool>`
  + `<xmp:CreateDate>2026-12-18T07:30:00+08:00</xmp:CreateDate>`
  + `<xmp:ModifyDate>2026-12-19T08:00:00+08:00</xmp:ModifyDate>`
  + `<xmp:MetadataDate>2026-12-19T08:05:00+08:00</xmp:MetadataDate>`
  + `</rdf:Description></rdf:RDF></x:xmpmeta>`;

describe("batch221 pdf document metadata", () => {
  test("info dictionary full fields, custom entries, normalized dates", () => {
    const r = extractPdfText(docPdf("", INFO));
    expect(r.metadata).toEqual({
      title: "Quarterly Report",
      author: "Jane Doe",
      subject: "Q3 numbers",
      keywords: "finance, q3",
      creator: "Word Processor",
      producer: "PDF Maker 2.0",
      creationDate: "2026-12-18T07:30:00+08:00",
      modificationDate: "2026-12-19",
      trapped: "False",
      custom: { Department: "Finance" },
    });
    expect(r.title).toBe("Quarterly Report");
    expect(r.author).toBe("Jane Doe");
  });

  test("xmp element form listed separately from info", () => {
    const r = extractPdfText(docPdf("/Metadata 10 0 R",
      INFO + streamObj(10, XMP, "/Type/Metadata/Subtype/XML")));
    expect(r.metadata.title).toBe("Quarterly Report");
    expect(r.metadata.xmp).toEqual({
      title: "XMP Title",
      creators: ["Jane Doe", "John Roe"],
      description: "A & B",
      subjects: ["finance", "q3"],
      keywords: "finance, q3",
      producer: "XMP Producer",
      creatorTool: "Editor 9",
      createDate: "2026-12-18T07:30:00+08:00",
      modifyDate: "2026-12-19T08:00:00+08:00",
      metadataDate: "2026-12-19T08:05:00+08:00",
    });
  });

  test("xmp description attribute form", () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
      + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
      + `<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"`
      + ` xmlns:xmp="http://ns.adobe.com/xap/1.0/"`
      + ` pdf:Producer="Attr Producer" pdf:Keywords="one, two"`
      + ` xmp:CreatorTool="Attr Editor" xmp:CreateDate="2026-01-02T03:04:05Z"/>`
      + `</rdf:RDF></x:xmpmeta>`;
    const r = extractPdfText(docPdf("/Metadata 10 0 R",
      streamObj(10, xmp, "/Type/Metadata/Subtype/XML")));
    expect(r.metadata.xmp).toEqual({
      keywords: "one, two",
      producer: "Attr Producer",
      creatorTool: "Attr Editor",
      createDate: "2026-01-02T03:04:05Z",
    });
  });

  test("no metadata is an empty object without warnings", () => {
    const r = extractPdfText(docPdf("", ""));
    expect(r.metadata).toEqual({});
    expect(r.warnings.some((w) => w.includes("元数据"))).toBe(false);
  });

  test("missing metadata object and non-xml subtype are explicit", () => {
    const missing = extractPdfText(docPdf("/Metadata 10 0 R", ""));
    expect(missing.metadata.xmp).toBeUndefined();
    expect(missing.warnings.some((w) =>
      w.includes("/Metadata 对象 10 不存在"))).toBe(true);
    const wrong = extractPdfText(docPdf("/Metadata 10 0 R",
      streamObj(10, XMP, "/Type/Metadata/Subtype/JSON")));
    expect(wrong.metadata.xmp).toBeUndefined();
    expect(wrong.warnings.some((w) =>
      w.includes("/Subtype 不是 XML"))).toBe(true);
  });

  test("broken xmp and unrecognized date are not guessed", () => {
    const broken = extractPdfText(docPdf("/Metadata 10 0 R",
      streamObj(10, "<x:xmpmeta><rdf:RDF><rdf:Description>",
        "/Type/Metadata/Subtype/XML")));
    expect(broken.warnings.some((w) =>
      w.includes("XMP 元数据 XML 结构损坏"))).toBe(true);
    const odd = extractPdfText(docPdf("",
      "9 0 obj<</Title(T)/Author(A)/CreationDate(D:20261345073000)>>endobj\n"));
    expect(odd.metadata.creationDate).toBe("D:20261345073000");
  });

  test("inspect pdf shows the metadata section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch221-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, docPdf("/Metadata 10 0 R",
      INFO + streamObj(10, XMP, "/Type/Metadata/Subtype/XML")));
    const out = await inspectPdf(path);
    expect(out).toContain("## 文档元数据");
    expect(out).toContain("- 主题：Q3 numbers");
    expect(out).toContain("- 创建日期：2026-12-18T07:30:00+08:00");
    expect(out).toContain("- Department：Finance");
    expect(out).toContain("- XMP 标题：XMP Title");
    expect(out).toContain("- XMP 作者：Jane Doe、John Roe");
  });
});
