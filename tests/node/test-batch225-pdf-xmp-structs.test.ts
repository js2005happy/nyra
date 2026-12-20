// 第 225 批守卫：PDF XMP 结构型条目字段级展开（假 PDF，只读）。
// History/Versions/Ingredients 清单 struct、DerivedFrom/
// ManagedFrom 单 struct 按字段展开；parseType Resource、
// 内嵌 Description、li 属性三种形态都认，嵌套 struct
// 点号展平，清单上限 100，空结构不列不猜。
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

const NS = ` xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/"`
  + ` xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#"`
  + ` xmlns:stRef="http://ns.adobe.com/xap/1.0/sType/ResourceRef#"`
  + ` xmlns:stVer="http://ns.adobe.com/xap/1.0/sType/Version#"`
  + ` xmlns:stMfs="http://ns.adobe.com/xap/1.0/sType/ManifestItem#"`;

function wrap(inner: string): string {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
    + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
    + `<rdf:Description rdf:about=""${NS}>${inner}</rdf:Description>`
    + `</rdf:RDF></x:xmpmeta>`;
}

describe("batch225 pdf xmp structs", () => {
  test("history seq of resource structs", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpMM:History><rdf:Seq>`
      + `<rdf:li rdf:parseType="Resource">`
      + `<stEvt:action>created</stEvt:action>`
      + `<stEvt:instanceID>uuid:i-1</stEvt:instanceID>`
      + `<stEvt:when>2026-12-18T07:00:00</stEvt:when>`
      + `<stEvt:softwareAgent>Nyra test</stEvt:softwareAgent></rdf:li>`
      + `<rdf:li rdf:parseType="Resource">`
      + `<stEvt:action>saved</stEvt:action>`
      + `<stEvt:when>2026-12-18T08:00:00</stEvt:when>`
      + `<stEvt:changed><rdf:Bag><rdf:li>/dc:title</rdf:li>`
      + `<rdf:li>/xmp:ModifyDate</rdf:li></rdf:Bag></stEvt:changed>`
      + `</rdf:li></rdf:Seq></xmpMM:History>`)));
    expect(r.metadata.xmp).toEqual({
      history: [
        {
          action: "created", instanceID: "uuid:i-1",
          when: "2026-12-18T07:00:00", softwareAgent: "Nyra test",
        },
        {
          action: "saved", when: "2026-12-18T08:00:00",
          changed: "/dc:title、/xmp:ModifyDate",
        },
      ],
    });
  });

  test("history li attribute form", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpMM:History><rdf:Seq>`
      + `<rdf:li stEvt:action="converted" stEvt:when="2026-12-18T09:00:00"/>`
      + `</rdf:Seq></xmpMM:History>`)));
    expect(r.metadata.xmp).toEqual({
      history: [{ action: "converted", when: "2026-12-18T09:00:00" }],
    });
  });

  test("derivedFrom description and managedFrom resource", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpMM:DerivedFrom><rdf:Description rdf:about=""`
      + ` stRef:instanceID="uuid:src-i" stRef:documentID="uuid:src-d">`
      + `<stRef:renditionClass>proof:pdf</stRef:renditionClass>`
      + `</rdf:Description></xmpMM:DerivedFrom>`
      + `<xmpMM:ManagedFrom rdf:parseType="Resource">`
      + `<stRef:instanceID>uuid:mgr-i</stRef:instanceID>`
      + `<stRef:documentID>uuid:mgr-d</stRef:documentID>`
      + `<stRef:versionID>2</stRef:versionID></xmpMM:ManagedFrom>`)));
    expect(r.metadata.xmp).toEqual({
      derivedFrom: {
        instanceID: "uuid:src-i", documentID: "uuid:src-d",
        renditionClass: "proof:pdf",
      },
      managedFrom: {
        instanceID: "uuid:mgr-i", documentID: "uuid:mgr-d", versionID: "2",
      },
    });
  });

  test("versions with nested event struct flattened", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpMM:Versions><rdf:Seq><rdf:li rdf:parseType="Resource">`
      + `<stVer:version>1</stVer:version>`
      + `<stVer:modifyDate>2026-12-18T07:30:00</stVer:modifyDate>`
      + `<stVer:modifier>Jane Doe</stVer:modifier>`
      + `<stVer:event rdf:parseType="Resource">`
      + `<stEvt:action>created</stEvt:action></stVer:event>`
      + `</rdf:li></rdf:Seq></xmpMM:Versions>`)));
    expect(r.metadata.xmp).toEqual({
      versions: [{
        version: "1", modifyDate: "2026-12-18T07:30:00",
        modifier: "Jane Doe", "event.action": "created",
      }],
    });
  });

  test("ingredients bag of structs", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpMM:Ingredients><rdf:Bag>`
      + `<rdf:li rdf:parseType="Resource">`
      + `<stMfs:filePath>images/cover.png</stMfs:filePath>`
      + `<stMfs:documentID>uuid:ing-d</stMfs:documentID></rdf:li>`
      + `<rdf:li rdf:parseType="Resource">`
      + `<stMfs:filePath>fonts/body.otf</stMfs:filePath></rdf:li>`
      + `</rdf:Bag></xmpMM:Ingredients>`)));
    expect(r.metadata.xmp).toEqual({
      ingredients: [
        { filePath: "images/cover.png", documentID: "uuid:ing-d" },
        { filePath: "fonts/body.otf" },
      ],
    });
  });

  test("empty structs omitted and history capped at 100", () => {
    const empty = extractPdfText(xmpPdf(wrap(
      `<xmpMM:History><rdf:Seq><rdf:li rdf:parseType="Resource"/>`
      + `</rdf:Seq></xmpMM:History>`
      + `<xmpMM:DerivedFrom rdf:parseType="Resource"/>`)));
    expect(empty.metadata.xmp).toBeUndefined();
    const many = Array.from({ length: 105 }, (_, i) =>
      `<rdf:li rdf:parseType="Resource">`
      + `<stEvt:action>saved</stEvt:action>`
      + `<stEvt:instanceID>uuid:i-${i}</stEvt:instanceID></rdf:li>`).join("");
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpMM:History><rdf:Seq>${many}</rdf:Seq></xmpMM:History>`)));
    expect(r.metadata.xmp?.history).toHaveLength(100);
    expect(r.warnings.some((w) => w.includes("XMP History 超过 100 条"))).toBe(true);
  });

  test("inspect pdf shows struct entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch225-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, xmpPdf(wrap(
      `<xmpMM:History><rdf:Seq><rdf:li rdf:parseType="Resource">`
      + `<stEvt:action>created</stEvt:action>`
      + `<stEvt:when>2026-12-18T07:00:00</stEvt:when></rdf:li>`
      + `</rdf:Seq></xmpMM:History>`
      + `<xmpMM:DerivedFrom rdf:parseType="Resource">`
      + `<stRef:documentID>uuid:src-d</stRef:documentID>`
      + `</xmpMM:DerivedFrom>`)));
    const out = await inspectPdf(path);
    expect(out).toContain("- XMP 历史：action：created；when：2026-12-18T07:00:00");
    expect(out).toContain("- XMP 派生自：documentID：uuid:src-d");
  });
});
