// 第 292 批守卫：PDF 结构属性对象清单（假 PDF，只列不应用）。
// 元素 /A 与 ClassMap 类逐字典对象号/内嵌、/O 归属、数组
// 修订号、键名；坏条目/孤立修订号明示，嵌套流排除正文，
// 展平 attributes 口径不变，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(objects: string, catalogExtra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
    + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

const ROOT = "/StructTreeRoot 10 0 R";

describe("batch292 pdf structure attribute objects", () => {
  test("element A array dicts revisions and owners listed", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/A[20 0 R 3<</O/List/ListNumbering/Disc>> 1]/K 0>>endobj\n"
      + "20 0 obj<</O/Layout/TextAlign/Center>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.attributeObjects).toEqual([
      { objectNum: 20, owner: "Layout", revision: 3, keys: ["O", "TextAlign"] },
      { inline: true, owner: "List", revision: 1, keys: ["O", "ListNumbering"] },
    ]);
    expect(r.structure[0]?.attributes).toEqual({
      O: "List", TextAlign: "Center", ListNumbering: "Disc",
    });
  });

  test("classmap class attribute objects listed", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
      + "/ClassMap<</Box[20 0 R 2<</BorderStyle/Solid>>]"
      + "/Body<</O/Layout/Indent 12>>>>>>endobj\n"
      + "20 0 obj<</O/Layout/BBox[0 0 100 50]>>endobj\n"
      + "11 0 obj<</S/Figure/C/Box/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structureClassMap?.[0]).toEqual({
      name: "Box",
      attributes: { O: "Layout", BBox: "0, 0, 100, 50", BorderStyle: "Solid" },
      attributeObjects: [
        { objectNum: 20, owner: "Layout", revision: 2, keys: ["O", "BBox"] },
        { inline: true, keys: ["BorderStyle"] },
      ],
    });
    expect(r.structureClassMap?.[1]?.attributeObjects).toEqual([
      { inline: true, owner: "Layout", keys: ["O", "Indent"] },
    ]);
  });

  test("single inline A dict without owner or revision", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/A<</SpaceAfter 6>>/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.attributeObjects).toEqual([
      { inline: true, keys: ["SpaceAfter"] },
    ]);
    expect(r.structure[0]?.attributes).toEqual({ SpaceAfter: "6" });
  });

  test("orphan and duplicate revisions warned, dicts kept", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/A[5<</O/Layout/Indent 4>> 2 7]/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.attributeObjects).toEqual([
      { inline: true, owner: "Layout", revision: 2, keys: ["O", "Indent"] },
    ]);
    const w = r.warnings.join(" ");
    expect(w).toContain("修订号 5 无对应属性字典");
    expect(w).toContain("修订号 7 无对应属性字典");
  });

  test("bad A shapes warned not guessed", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K[11 0 R 12 0 R 13 0 R]>>endobj\n"
      + "11 0 obj<</S/P/A 5/K 0>>endobj\n"
      + "12 0 obj<</S/P/A[(x) 99 0 R<</O 3/Indent 4>>]/K 0>>endobj\n"
      + "13 0 obj<</S/P/A 98 0 R/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.attributeObjects).toBeUndefined();
    expect(r.structure[1]?.attributeObjects).toEqual([
      { inline: true, keys: ["O", "Indent"] },
    ]);
    expect(r.structure[2]?.attributeObjects).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/A 属性形状不合或引用缺失");
    expect(w).toContain("属性数组条目形状不合或引用缺失");
    expect(w).toContain("属性对象 /O 形状不合");
  });

  test("nested stream in attribute value excluded from text", () => {
    const fake = "BT (attr fake) Tj ET";
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/A<</O/Layout/VendorStream 20 0 R>>/K 0>>endobj\n"
      + `20 0 obj<</Length ${fake.length}>>stream\n${fake}\nendstream endobj\n`,
      ROOT,
    ));
    expect(r.structure[0]?.attributeObjects).toEqual([
      { inline: true, owner: "Layout", keys: ["O", "VendorStream"] },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("attr fake");
  });

  test("no A and no classmap stays absent", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.attributeObjects).toBeUndefined();
    expect(r.structure[0]?.attributes).toBeUndefined();
    expect(r.structureClassMap).toBeUndefined();
  });

  test("inspect pdf shows attribute objects", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch292-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
      + "/ClassMap<</Body[20 0 R 2]>>>>endobj\n"
      + "20 0 obj<</O/Layout/Indent 12>>endobj\n"
      + "11 0 obj<</S/P/C/Body/A[<</O/List/ListNumbering/Disc>> 1]/K 0>>endobj\n",
      ROOT,
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("属性对象：内嵌 归属 List 修订 1 键 O/ListNumbering");
    expect(out).toContain("ClassMap 类 Body");
    expect(out).toContain("属性对象：#20 归属 Layout 修订 2 键 O/Indent");
  });
});
