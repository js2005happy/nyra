// 第 226 批守卫：PDF XMP 其余 struct 型条目通用展开
// （假 PDF，只读）。xmpTPg 色板/字体清单与 MaxPageSize
// 等未点名结构型条目按本地名进 metadata.xmp.structs
// 字段级展开；纯文本清单仍走 custom，混合形态不猜，
// 空结构不列，条目名/清单上限 100 超限明示。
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

const NS = ` xmlns:xmpTPg="http://ns.adobe.com/xap/1.0/t/pg/"`
  + ` xmlns:stDim="http://ns.adobe.com/xap/1.0/sType/Dimensions#"`
  + ` xmlns:stFnt="http://ns.adobe.com/xap/1.0/sType/Font#"`
  + ` xmlns:xmpG="http://ns.adobe.com/xap/1.0/g/"`;

function wrap(inner: string): string {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/">`
    + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
    + `<rdf:Description rdf:about=""${NS}>${inner}</rdf:Description>`
    + `</rdf:RDF></x:xmpmeta>`;
}

describe("batch226 pdf xmp generic structs", () => {
  test("colorants bag of structs expands by local name", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:Colorants><rdf:Bag>`
      + `<rdf:li rdf:parseType="Resource">`
      + `<xmpG:swatchName>Brand Blue</xmpG:swatchName>`
      + `<xmpG:mode>CMYK</xmpG:mode><xmpG:type>PROCESS</xmpG:type>`
      + `<xmpG:cyan>100</xmpG:cyan><xmpG:magenta>60</xmpG:magenta>`
      + `</rdf:li>`
      + `<rdf:li xmpG:swatchName="Accent" xmpG:mode="RGB"/>`
      + `</rdf:Bag></xmpTPg:Colorants>`)));
    expect(r.metadata.xmp).toEqual({
      structs: {
        Colorants: [
          {
            swatchName: "Brand Blue", mode: "CMYK", type: "PROCESS",
            cyan: "100", magenta: "60",
          },
          { swatchName: "Accent", mode: "RGB" },
        ],
      },
    });
  });

  test("fonts list and max page size single structs", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:Fonts><rdf:Bag><rdf:li rdf:parseType="Resource">`
      + `<stFnt:fontName>Body Serif</stFnt:fontName>`
      + `<stFnt:fontFamily>Serif</stFnt:fontFamily>`
      + `<stFnt:composite>False</stFnt:composite></rdf:li>`
      + `</rdf:Bag></xmpTPg:Fonts>`
      + `<xmpTPg:MaxPageSize rdf:parseType="Resource">`
      + `<stDim:w>612</stDim:w><stDim:h>792</stDim:h>`
      + `<stDim:unit>Points</stDim:unit></xmpTPg:MaxPageSize>`
      + `<xmpTPg:PlateNames><rdf:Seq><rdf:li>Cyan</rdf:li>`
      + `<rdf:li>Magenta</rdf:li></rdf:Seq></xmpTPg:PlateNames>`)));
    expect(r.metadata.xmp).toEqual({
      structs: {
        Fonts: [{
          fontName: "Body Serif", fontFamily: "Serif", composite: "False",
        }],
        MaxPageSize: { w: "612", h: "792", unit: "Points" },
      },
      custom: { PlateNames: ["Cyan", "Magenta"] },
    });
  });

  test("attribute-only single struct and nested description", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:MaxPageSize stDim:w="595" stDim:h="842" stDim:unit="Points"/>`
      + `<xmpG:Swatch><rdf:Description rdf:about=""`
      + ` xmpG:swatchName="Spot Red">`
      + `<xmpG:mode>LAB</xmpG:mode></rdf:Description></xmpG:Swatch>`)));
    expect(r.metadata.xmp).toEqual({
      structs: {
        MaxPageSize: { w: "595", h: "842", unit: "Points" },
        Swatch: { swatchName: "Spot Red", mode: "LAB" },
      },
    });
  });

  test("mixed bag and text with attributes stay custom", () => {
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:Mixed><rdf:Bag><rdf:li>plain</rdf:li>`
      + `<rdf:li rdf:parseType="Resource">`
      + `<xmpG:mode>RGB</xmpG:mode></rdf:li></rdf:Bag></xmpTPg:Mixed>`
      + `<xmpG:note xmpG:mode="RGB">keep this text</xmpG:note>`)));
    expect(r.metadata.xmp).toEqual({
      custom: { Mixed: "plain", note: "keep this text" },
    });
  });

  test("empty structs omitted and first entry wins", () => {
    const empty = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:Colorants><rdf:Bag>`
      + `<rdf:li rdf:parseType="Resource"/></rdf:Bag></xmpTPg:Colorants>`
      + `<xmpTPg:MaxPageSize rdf:parseType="Resource"/>`)));
    expect(empty.metadata.xmp).toBeUndefined();
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:MaxPageSize rdf:parseType="Resource">`
      + `<stDim:w>612</stDim:w></xmpTPg:MaxPageSize>`
      + `<xmpTPg:MaxPageSize rdf:parseType="Resource">`
      + `<stDim:w>999</stDim:w></xmpTPg:MaxPageSize>`)));
    expect(r.metadata.xmp).toEqual({
      structs: { MaxPageSize: { w: "612" } },
    });
  });

  test("struct list and entry names capped at 100", () => {
    const many = Array.from({ length: 105 }, (_, i) =>
      `<rdf:li rdf:parseType="Resource">`
      + `<xmpG:swatchName>S${i}</xmpG:swatchName></rdf:li>`).join("");
    const r = extractPdfText(xmpPdf(wrap(
      `<xmpTPg:Colorants><rdf:Bag>${many}</rdf:Bag></xmpTPg:Colorants>`)));
    const colorants = r.metadata.xmp?.structs?.Colorants;
    expect(Array.isArray(colorants) ? colorants.length : 0).toBe(100);
    expect(r.warnings.some((w) => w.includes("XMP Colorants 超过 100 条")))
      .toBe(true);
    const entries = Array.from({ length: 105 }, (_, i) =>
      `<xmpG:Size${i} stDim:w="${i}"/>`).join("");
    const r2 = extractPdfText(xmpPdf(wrap(entries)));
    expect(Object.keys(r2.metadata.xmp?.structs ?? {})).toHaveLength(100);
    expect(r2.warnings.some((w) => w.includes("XMP 其余结构型条目超过 100 条")))
      .toBe(true);
  });

  test("inspect pdf shows generic struct entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch226-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, xmpPdf(wrap(
      `<xmpTPg:Colorants><rdf:Bag><rdf:li rdf:parseType="Resource">`
      + `<xmpG:swatchName>Brand Blue</xmpG:swatchName>`
      + `<xmpG:mode>CMYK</xmpG:mode></rdf:li></rdf:Bag></xmpTPg:Colorants>`
      + `<xmpTPg:MaxPageSize rdf:parseType="Resource">`
      + `<stDim:w>612</stDim:w><stDim:h>792</stDim:h>`
      + `</xmpTPg:MaxPageSize>`)));
    const out = await inspectPdf(path);
    expect(out).toContain("- XMP Colorants：swatchName：Brand Blue；mode：CMYK");
    expect(out).toContain("- XMP MaxPageSize：w：612；h：792");
  });
});
