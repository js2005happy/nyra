// 第 309 批守卫：Catalog /Collection 作品集根与子字典
// 细节只读列明（假 PDF）。根/Schema/字段/Sort/Navigator/
// Colors/Split 对象号与内嵌、/Type、Schema 原始字段数、
// 各层未识别键只列名且嵌套流不冒充正文，只列不打开。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(opts: {
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + (opts.extraObjects ?? "")
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch309 pdf collection detail", () => {
  test("referenced root schema field and subdicts", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection 5 0 R",
      extraObjects:
        "5 0 obj<</Type/Collection/Schema 6 0 R/Sort 8 0 R"
        + "/Navigator 9 0 R/Colors 10 0 R/Split 11 0 R>>endobj\n"
        + "6 0 obj<</FileName 7 0 R/Size<</Type/Size>>/Bad 42>>endobj\n"
        + "7 0 obj<</Type/F/N(File)>>endobj\n"
        + "8 0 obj<</S/FileName/A true>>endobj\n"
        + "9 0 obj<</Layout/FreeText>>endobj\n"
        + "10 0 obj<</Background[1 1 1]>>endobj\n"
        + "11 0 obj<</Direction/H/Position 40>>endobj\n",
    }));
    expect(r.collection).toEqual({
      objectNum: 5,
      type: "Collection",
      schemaObjectNum: 6,
      schemaFieldCount: 3,
      schema: [
        { name: "FileName", objectNum: 7, type: "F", displayName: "File" },
        { name: "Size", inline: true, type: "Size" },
      ],
      sortFields: ["FileName"],
      sortAscending: [true],
      navigatorLayout: "FreeText",
      colors: { Background: [1, 1, 1] },
      splitDirection: "H",
      splitPosition: 40,
      sortObjectNum: 8,
      navigatorObjectNum: 9,
      colorsObjectNum: 10,
      splitObjectNum: 11,
    });
  });

  test("inline root and subdicts", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Schema<</A<</Type/S>>>>"
        + "/Sort<</S/A>>/Navigator<</Layout/T>>"
        + "/Colors<</Background[0 0 0]>>/Split<</Direction/V>>>>",
    }));
    expect(r.collection?.inline).toBe(true);
    expect(r.collection?.schemaInline).toBe(true);
    expect(r.collection?.schemaFieldCount).toBe(1);
    expect(r.collection?.schema[0]?.inline).toBe(true);
    expect(r.collection?.sortInline).toBe(true);
    expect(r.collection?.navigatorInline).toBe(true);
    expect(r.collection?.colorsInline).toBe(true);
    expect(r.collection?.splitInline).toBe(true);
  });

  test("custom keys name only and nested streams excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Vendor<</Inner 20 0 R/Note(secret)>>"
        + "/Schema<</A<</Type/S/Extra<</Inner 21 0 R>>>>>>"
        + "/Sort<</S/A/Extra(secret)>>"
        + "/Navigator<</Layout/T/Extra(secret)>>"
        + "/Colors<</Background[1 1 1]/Mystery<</Inner 22 0 R>>>>"
        + "/Split<</Direction/H/Extra(secret)>>>>",
      extraObjects: streamObj(20, "BT (root fake) Tj ET")
        + streamObj(21, "BT (field fake) Tj ET")
        + streamObj(22, "BT (color fake) Tj ET"),
    }));
    expect(r.collection?.customKeys).toEqual(["Vendor"]);
    expect(r.collection?.schema[0]?.customKeys).toEqual(["Extra"]);
    expect(r.collection?.sortCustomKeys).toEqual(["Extra"]);
    expect(r.collection?.navigatorCustomKeys).toEqual(["Extra"]);
    expect(r.collection?.colorsCustomKeys).toEqual(["Mystery"]);
    expect(r.collection?.splitCustomKeys).toEqual(["Extra"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("root fake");
    expect(r.text).not.toContain("field fake");
    expect(r.text).not.toContain("color fake");
    expect(JSON.stringify(r.collection)).not.toContain("secret");
  });

  test("unknown type listed with warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Type/Portfolio>>",
    }));
    expect(r.collection?.type).toBe("Portfolio");
    expect(r.warnings.join(" ")).toContain("/Type /Portfolio 不是 Collection");
    const bad = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Type 9>>",
    }));
    expect(bad.collection?.type).toBeUndefined();
    expect(bad.warnings.join(" ")).toContain("Collection /Type 不是名字");
  });

  test("missing root and subdict refs warned", () => {
    const missing = extractPdfText(makePdf({
      catalogExtra: "/Collection 97 0 R",
    }));
    expect(missing.collection).toBeUndefined();
    expect(missing.warnings.join(" "))
      .toContain("/Collection 引用缺失");
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Schema 99 0 R/Sort 98 0 R"
        + "/Navigator 97 0 R/Colors 96 0 R/Split 95 0 R>>",
    }));
    expect(r.collection?.schema).toEqual([]);
    expect(r.collection?.schemaFieldCount).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/Schema 引用缺失");
    expect(w).toContain("/Sort 引用缺失");
    expect(w).toContain("/Navigator 引用缺失");
    expect(w).toContain("/Colors 引用缺失");
    expect(w).toContain("/Split 引用缺失");
  });

  test("bad shapes and absent collection", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Schema 42/Sort 42/Navigator 42"
        + "/Colors 42/Split 42>>",
    }));
    expect(r.collection?.schemaFieldCount).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/Schema 形状不合");
    expect(w).toContain("/Sort 形状不合");
    expect(w).toContain("/Navigator 形状不合");
    expect(w).toContain("/Colors 形状不合");
    expect(w).toContain("/Split 形状不合");
    expect(extractPdfText(makePdf()).collection).toBeUndefined();
  });

  test("custom keys capped at 100", () => {
    const keys = Array.from({ length: 105 }, (_, i) => `/K${i} ${i}`).join("");
    const r = extractPdfText(makePdf({
      catalogExtra: `/Collection<<${keys}>>`,
    }));
    expect(r.collection?.customKeys).toHaveLength(100);
    expect(r.collection?.customKeys?.[0]).toBe("K0");
    expect(r.warnings.join(" "))
      .toContain("Collection 未识别键超过 100 个");
  });

  test("inspect shows collection detail", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-collection309-"));
    const p = join(d, "collection.pdf");
    writeFileSync(p, makePdf({
      catalogExtra: "/Collection 5 0 R",
      extraObjects:
        "5 0 obj<</Type/Collection/Schema<</FileName 7 0 R>>"
        + "/Sort<</S/FileName>>/Vendor(secret)>>endobj\n"
        + "7 0 obj<</Type/F/N(File)/Extra(secret)>>endobj\n",
    }));
    const out = await inspectPdf(p);
    expect(out).toContain("作品集 #5字段 1 个");
    expect(out).toContain("作品集 #5 Collection Schema 原始 1 个字段（内嵌）");
    expect(out).toContain("Sort 内嵌");
    expect(out).toContain("未识别键：Vendor（只列名）");
    expect(out).toContain("作品集字段 FileName #7 [F]");
    expect(out).toContain("未识别键：Extra（只列名）");
    expect(out).not.toContain("secret");
  });
});
