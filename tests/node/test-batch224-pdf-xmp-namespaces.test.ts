// 第 224 批守卫：PDF XMP 其余命名空间字段（假 PDF，只读）。
// dc 其余项、xmpRights/xmpMM/photoshop/pdf 常用字段按
// 本地名映射；未知命名空间进 custom（上限 100），xmlns
// 声明与 rdf 结构属性不列，结构型条目无文本值不拼。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dictExtra = ""): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n${content}\nendstream endobj\n`;
}

function xmpPdf(xmp: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R/Metadata 10 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + streamObj(10, xmp, "/Type/Metadata/Subtype/XML")
    + "%%EOF\n",
    "latin1",
  );
}

function wrap(inner: string, attrs = ""): string {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
    + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
    + `<rdf:Description rdf:about=""${attrs}>${inner}</rdf:Description>`
    + `</rdf:RDF></x:xmpmeta>`;
}

const NS = ` xmlns:dc="http://purl.org/dc/elements/1.1/"`
  + ` xmlns:pdf="http://ns.adobe.com/pdf/1.3/"`
  + ` xmlns:xmp="http://ns.adobe.com/xap/1.0/"`
  + ` xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/"`
  + ` xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/"`
  + ` xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"`;

describe("batch224 pdf xmp namespaces", () => {
  test("dc remaining fields in element form", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<dc:format>application/pdf</dc:format>`
      + `<dc:language><rdf:Bag><rdf:li>zh-CN</rdf:li><rdf:li>en</rdf:li></rdf:Bag></dc:language>`
      + `<dc:type><rdf:Bag><rdf:li>Text</rdf:li></rdf:Bag></dc:type>`
      + `<dc:date><rdf:Seq><rdf:li>2026-12-18</rdf:li></rdf:Seq></dc:date>`
      + `<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">All rights reserved</rdf:li></rdf:Alt></dc:rights>`
      + `<dc:identifier>doi:10.1000/xyz</dc:identifier>`
      + `<dc:publisher><rdf:Bag><rdf:li>Acme Press</rdf:li></rdf:Bag></dc:publisher>`
      + `<dc:contributor><rdf:Bag><rdf:li>Editor A</rdf:li></rdf:Bag></dc:contributor>`
      + `<dc:source>Print original</dc:source>`
      + `<dc:relation><rdf:Bag><rdf:li>Part of series</rdf:li></rdf:Bag></dc:relation>`
      + `<dc:coverage>Tongling</dc:coverage>`, NS)));
    expect(r.metadata.xmp).toEqual({
      format: "application/pdf",
      languages: ["zh-CN", "en"],
      types: ["Text"],
      dates: ["2026-12-18"],
      rights: "All rights reserved",
      identifier: "doi:10.1000/xyz",
      publishers: ["Acme Press"],
      contributors: ["Editor A"],
      source: "Print original",
      relations: ["Part of series"],
      coverage: "Tongling",
    });
  });

  test("rights, mm, photoshop, pdf and label fields", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmp:Label>Final</xmp:Label><xmp:Rating>4</xmp:Rating>`
      + `<xmpRights:Marked>True</xmpRights:Marked>`
      + `<xmpRights:UsageTerms><rdf:Alt><rdf:li xml:lang="x-default">No redistribution</rdf:li></rdf:Alt></xmpRights:UsageTerms>`
      + `<xmpRights:WebStatement>https://example.com/rights</xmpRights:WebStatement>`
      + `<xmpRights:Owner><rdf:Bag><rdf:li>Jane Doe</rdf:li></rdf:Bag></xmpRights:Owner>`
      + `<xmpMM:DocumentID>uuid:doc-1</xmpMM:DocumentID>`
      + `<xmpMM:InstanceID>uuid:inst-2</xmpMM:InstanceID>`
      + `<xmpMM:OriginalDocumentID>uuid:doc-0</xmpMM:OriginalDocumentID>`
      + `<xmpMM:VersionID>3</xmpMM:VersionID>`
      + `<pdf:PDFVersion>1.7</pdf:PDFVersion><pdf:Trapped>False</pdf:Trapped>`
      + `<photoshop:Credit>Staff photo</photoshop:Credit>`
      + `<photoshop:Headline>Quarterly results</photoshop:Headline>`
      + `<photoshop:CaptionWriter>Jane Doe</photoshop:CaptionWriter>`
      + `<photoshop:City>Tongling</photoshop:City>`
      + `<photoshop:DateCreated>2026-12-18T07:30:00</photoshop:DateCreated>`,
      NS)));
    expect(r.metadata.xmp).toEqual({
      label: "Final",
      rating: "4",
      marked: "True",
      usageTerms: "No redistribution",
      webStatement: "https://example.com/rights",
      owners: ["Jane Doe"],
      documentId: "uuid:doc-1",
      instanceId: "uuid:inst-2",
      originalDocumentId: "uuid:doc-0",
      versionId: "3",
      pdfVersion: "1.7",
      trapped: "False",
      credit: "Staff photo",
      headline: "Quarterly results",
      captionWriter: "Jane Doe",
      city: "Tongling",
      dateCreated: "2026-12-18T07:30:00",
    });
  });

  test("attribute form for the new fields", () => {
    const r = extractPdfText(xmpPdf(wrap("", NS
      + ` xmp:Label="Draft" xmpRights:Marked="False"`
      + ` xmpMM:DocumentID="uuid:attr-1" pdf:PDFVersion="2.0"`
      + ` photoshop:Credit="Attr credit"`)));
    expect(r.metadata.xmp).toEqual({
      label: "Draft",
      marked: "False",
      documentId: "uuid:attr-1",
      pdfVersion: "2.0",
      credit: "Attr credit",
    });
  });

  test("unknown namespaces go to custom, xmlns and rdf attrs excluded", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<prism:doi>10.1000/abc</prism:doi>`
      + `<prism:pageCount>12</prism:pageCount>`
      + `<xmpMM:History><rdf:Seq><rdf:li rdf:parseType="Resource">`
      + `<stEvt:action>created</stEvt:action></rdf:li></rdf:Seq></xmpMM:History>`
      + `<foo:Struct><rdf:Description><foo:inner>deep</foo:inner>`
      + `</rdf:Description></foo:Struct>`,
      NS + ` xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"`
      + ` xmlns:foo="http://example.com/foo/" foo:batch="B-7"`)));
    expect(r.metadata.xmp).toEqual({
      // History 自第 225 批起字段级展开，不再整批不列；
      // 其余 struct 自第 226 批起进 structs 通用展开。
      history: [{ action: "created" }],
      structs: { Struct: { inner: "deep" } },
      custom: { batch: "B-7", doi: "10.1000/abc", pageCount: "12" },
    });
  });

  test("custom list form and first description wins", () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
      + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
      + `<rdf:Description rdf:about="" xmlns:foo="http://example.com/foo/">`
      + `<foo:tags><rdf:Bag><rdf:li>one</rdf:li><rdf:li>two</rdf:li></rdf:Bag></foo:tags>`
      + `<xmp:Label xmlns:xmp="http://ns.adobe.com/xap/1.0/">First</xmp:Label>`
      + `</rdf:Description>`
      + `<rdf:Description rdf:about="" xmlns:foo="http://example.com/foo/"`
      + ` xmlns:xmp="http://ns.adobe.com/xap/1.0/">`
      + `<foo:tags><rdf:Bag><rdf:li>three</rdf:li></rdf:Bag></foo:tags>`
      + `<xmp:Label>Second</xmp:Label></rdf:Description>`
      + `</rdf:RDF></x:xmpmeta>`;
    const r = extractPdfText(xmpPdf(xmp));
    expect(r.metadata.xmp).toEqual({
      label: "First",
      custom: { tags: ["one", "two"] },
    });
  });

  test("custom entries capped at 100 with warning", () => {
    const many = Array.from({ length: 105 }, (_, i) =>
      `<foo:f${i}>v${i}</foo:f${i}>`).join("");
    const r = extractPdfText(xmpPdf(wrap(many,
      ` xmlns:foo="http://example.com/foo/"`)));
    expect(Object.keys(r.metadata.xmp?.custom ?? {})).toHaveLength(100);
    expect(r.warnings.some((w) =>
      w.includes("XMP 其余命名空间条目超过 100 条"))).toBe(true);
  });

  test("inspect pdf shows the new xmp fields", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch224-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, xmpPdf(wrap(
      `<xmpRights:Marked>True</xmpRights:Marked>`
      + `<xmpMM:DocumentID>uuid:doc-1</xmpMM:DocumentID>`
      + `<prism:doi>10.1000/abc</prism:doi>`,
      NS + ` xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"`)));
    const out = await inspectPdf(path);
    expect(out).toContain("- XMP 版权标记：True");
    expect(out).toContain("- XMP 文档 ID：uuid:doc-1");
    expect(out).toContain("- XMP doi：10.1000/abc");
  });
});
