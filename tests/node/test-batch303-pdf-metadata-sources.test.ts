// 第 303 批守卫：PDF 文档元数据来源清单（假 PDF，只列不应用）。
// Info 来源（trailer/回退）/对象号/条目计数/未读键、XMP 流
// 对象/类型/字节/过滤器/未识别键、内嵌/坏形状明示；
// XMP 流与嵌套流不冒充正文。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dictExtra = ""): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function docPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
  + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
  + `<rdf:Description rdf:about="" `
  + `xmlns:pdf="http://ns.adobe.com/pdf/1.3/" pdf:Producer="XMP Maker">`
  + `<note>BT (xmp secret) Tj ET</note>`
  + `</rdf:Description></rdf:RDF></x:xmpmeta>`;

describe("batch303 pdf metadata sources", () => {
  test("fallback info source with counts, custom and unread keys", () => {
    const r = extractPdfText(docPdf("",
      "9 0 obj<</Title(T)/Author(A)/Department(Finance)"
      + "/Rating 5/Blob 11 0 R>>endobj\n"
      + streamObj(11, "BT (info blob) Tj ET")));
    expect(r.metadataSources).toEqual([{
      kind: "info",
      objectNum: 9,
      source: "fallback",
      fieldCount: 5,
      knownFieldCount: 2,
      customKeys: ["Department", "Rating", "Blob"],
      unreadKeys: ["Rating", "Blob"],
    }]);
    expect(r.metadata.custom).toEqual({ Department: "Finance" });
    expect(r.text).toBe("page text");
  });

  test("trailer info source via real xref", () => {
    let body = "%PDF-1.7\n";
    const content = "BT (page text) Tj ET";
    const objects = [
      "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n",
      "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n",
      streamObj(4, content),
      "5 0 obj<</Title(Trailer Title)/Author(Jane)>>endobj\n",
    ];
    const offsets: number[] = [];
    for (const obj of objects) {
      offsets.push(body.length);
      body += obj;
    }
    const xrefPos = body.length;
    body += "xref\n0 6\n0000000000 65535 f \n"
      + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
        .join("")
      + "trailer<</Size 6/Root 1 0 R/Info 5 0 R>>\n"
      + `startxref\n${xrefPos}\n%%EOF\n`;
    const r = extractPdfText(Buffer.from(body, "latin1"));
    expect(r.metadataSources).toEqual([{
      kind: "info",
      objectNum: 5,
      source: "trailer",
      fieldCount: 2,
      knownFieldCount: 2,
    }]);
    expect(r.metadata.title).toBe("Trailer Title");
  });

  test("xmp stream source listed, stream not page text", () => {
    const r = extractPdfText(docPdf("/Metadata 10 0 R",
      streamObj(10, XMP, "/Type/Metadata/Subtype/XML")));
    expect(r.metadataSources).toEqual([{
      kind: "xmp",
      objectNum: 10,
      type: "Metadata",
      subtype: "XML",
      bytes: XMP.length,
      encodedBytes: XMP.length,
      rootElement: "xmpmeta",
    }]);
    expect(r.metadata.xmp?.producer).toBe("XMP Maker");
    expect(r.text).toBe("page text");
  });

  test("xmp filters, decode parms and custom keys only named", () => {
    const r = extractPdfText(docPdf("/Metadata 10 0 R",
      streamObj(10, XMP,
        "/Type/Metadata/Subtype/XML/Filter/FlateDecode"
        + "/DecodeParms<</Predictor 12>>"
        + "/VendorNote<</Note(secret)/Blob 11 0 R>>")
      + streamObj(11, "BT (vendor blob) Tj ET")));
    const src = r.metadataSources[0];
    expect(src).toMatchObject({
      kind: "xmp",
      filters: ["FlateDecode"],
      hasDecodeParms: true,
      customKeys: ["VendorNote"],
    });
    expect(JSON.stringify(r.metadataSources)).not.toContain("secret");
    expect(r.text).toBe("page text");
  });

  test("inline metadata dict listed, not parsed", () => {
    const r = extractPdfText(docPdf(
      "/Metadata<</Type/Metadata/Subtype/XML>>", ""));
    expect(r.metadataSources).toEqual([{ kind: "xmp", inline: true }]);
    expect(r.metadata.xmp).toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("/Metadata 不是流引用"))).toBe(true);
    expect(r.text).toBe("page text");
  });

  test("missing xmp object and bad stream shapes explicit", () => {
    const missing = extractPdfText(docPdf("/Metadata 10 0 R", ""));
    expect(missing.metadataSources).toEqual([
      { kind: "xmp", objectNum: 10 },
    ]);
    expect(missing.warnings.some((w) =>
      w.includes("/Metadata 对象 10 不存在"))).toBe(true);
    const bad = extractPdfText(docPdf("/Metadata 10 0 R",
      `10 0 obj<</Length -3/Type/Other/Subtype/JSON/Filter 7>>stream\n`
      + `${XMP}\nendstream endobj\n`));
    expect(bad.metadataSources[0]).toMatchObject({
      kind: "xmp", objectNum: 10, type: "Other", subtype: "JSON",
      bytes: XMP.length,
    });
    expect(bad.metadataSources[0]?.encodedBytes).toBeUndefined();
    expect(bad.metadataSources[0]?.filters).toBeUndefined();
    expect(bad.metadata.xmp).toBeUndefined();
    for (const frag of ["/Type 不是 Metadata", "/Subtype 不是 XML",
      "/Length 不是非负整数", "/Filter 形状认不出"]) {
      expect(bad.warnings.some((w) => w.includes(frag))).toBe(true);
    }
    expect(bad.text).toBe("page text");
  });

  test("no metadata sources is empty", () => {
    const r = extractPdfText(docPdf("", ""));
    expect(r.metadataSources).toEqual([]);
    expect(r.metadata).toEqual({});
    expect(r.text).toBe("page text");
  });

  test("inspect pdf shows metadata sources", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch303-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, docPdf("/Metadata 10 0 R",
      "9 0 obj<</Title(T)/Author(A)>>endobj\n"
      + streamObj(10, XMP, "/Type/Metadata/Subtype/XML")));
    const out = await inspectPdf(path);
    expect(out).toContain("## 文档元数据");
    expect(out).toContain("元数据来源 Info #9（回退扫描，条目 2 个，"
      + "已知字段 2 个，只列不应用）");
    expect(out).toContain("元数据来源 XMP #10 /Type/Metadata "
      + "/Subtype/XML");
    expect(out).toContain("根元素 xmpmeta");
  });
});
