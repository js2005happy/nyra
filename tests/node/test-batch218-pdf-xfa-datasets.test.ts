// 第 218 批守卫：PDF XFA datasets 数据集字段值提取（假 PDF，只读）。
// /XFA 包数组与单流 XDP 都认，只读 datasets 包；实体/CDATA/
// 空元素/重复元素/dataDescription 跳过，缺失/损坏明示不猜。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

/** 两页，catalogExtra 注入 /AcroForm，extra 放字段/XFA 等对象。 */
function formPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const DATASETS = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">`
  + `<xfa:data><form1><person><name>Alice &amp; Bob</name><city>Paris</city></person>`
  + `<note><![CDATA[a < b]]></note><empty/><tag>x</tag><tag>y</tag></form1></xfa:data>`
  + `<xfa:dataDescription><form1><person><name/></person></form1></xfa:dataDescription>`
  + `</xfa:datasets>`;

describe("batch218 pdf xfa datasets", () => {
  test("packet array reads datasets only, nested paths, entities, repeats", () => {
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[11 0 R]/XFA[(template) 21 0 R(datasets) 20 0 R]>>",
      "11 0 obj<</T(name)/FT/Tx/V(Acro)>>endobj\n"
      + streamObj(20, DATASETS)
      + streamObj(21, "<template><subform name=\"form1\"/></template>")));
    expect(r.formFields).toEqual([{ name: "name", type: "Tx", value: "Acro" }]);
    expect(r.xfaFields).toEqual([
      { name: "form1.person.name", value: "Alice & Bob" },
      { name: "form1.person.city", value: "Paris" },
      { name: "form1.note", value: "a < b" },
      { name: "form1.empty", value: "" },
      { name: "form1.tag", value: "x" },
      { name: "form1.tag", value: "y" },
    ]);
    expect(r.warnings.some((w) => w.includes("datasets 数据集字段值已列入 xfaFields（6 个）"))).toBe(true);
  });

  test("single stream xdp with utf8 values is read", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>`
      + `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><config/>`
      + `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">`
      + `<xfa:data><form1><name>姜晟</name><score>98</score></form1></xfa:data>`
      + `</xfa:datasets></xdp:xdp>`;
    const xmlBytes = Buffer.from(xml, "utf8");
    const pdf = Buffer.concat([
      formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>", ""),
      Buffer.from(`20 0 obj<</Length ${xmlBytes.length}>>stream\n`, "latin1"),
      xmlBytes,
      Buffer.from("\nendstream endobj\n%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.xfaFields).toEqual([
      { name: "form1.name", value: "姜晟" },
      { name: "form1.score", value: "98" },
    ]);
  });

  test("missing datasets packet, missing object and bad shape are explicit", () => {
    const noPacket = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>",
      streamObj(21, "<template/>")));
    expect(noPacket.xfaFields).toEqual([]);
    expect(noPacket.warnings.some((w) => w.includes("包数组无 datasets 包"))).toBe(true);
    const missing = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 99 0 R>>", ""));
    expect(missing.xfaFields).toEqual([]);
    expect(missing.warnings.some((w) => w.includes("/XFA 引用的对象 99 不存在"))).toBe(true);
    const bad = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA(name)>>", ""));
    expect(bad.xfaFields).toEqual([]);
    expect(bad.warnings.some((w) => w.includes("既不是流引用也不是包数组"))).toBe(true);
    const noData = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>",
      streamObj(20, "<xdp><template/></xdp>")));
    expect(noData.xfaFields).toEqual([]);
    expect(noData.warnings.some((w) => w.includes("未找到 datasets 数据包"))).toBe(true);
  });

  test("malformed xml keeps read part and warns incomplete", () => {
    const r = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>",
      streamObj(20, "<xfa:datasets><xfa:data><form1><name>Alice</form1>"
        + "</xfa:data></xfa:datasets>")));
    expect(r.xfaFields).toEqual([{ name: "form1.name", value: "Alice" }]);
    expect(r.warnings.some((w) => w.includes("XML 结构损坏"))).toBe(true);
  });

  test("flate compressed datasets stream is inflated", () => {
    const compressed = deflateSync(Buffer.from(DATASETS, "utf8"));
    const pdf = Buffer.concat([
      formPdf("/AcroForm<</Fields[]/XFA[(datasets) 20 0 R]>>", ""),
      Buffer.from(`20 0 obj<</Length ${compressed.length}/Filter/FlateDecode>>stream\n`, "latin1"),
      compressed,
      Buffer.from("\nendstream endobj\n%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.xfaFields.length).toBe(6);
    expect(r.xfaFields[0]).toEqual({ name: "form1.person.name", value: "Alice & Bob" });
  });

  test("utf16le bom datasets and long value truncation are explicit", () => {
    const long = "z".repeat(2500);
    const xml = `<xfa:datasets><xfa:data><form1><note>${long}</note></form1></xfa:data></xfa:datasets>`;
    const xmlBytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le"),
    ]);
    const pdf = Buffer.concat([
      formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>", ""),
      Buffer.from(`20 0 obj<</Length ${xmlBytes.length}>>stream\n`, "latin1"),
      xmlBytes,
      Buffer.from("\nendstream endobj\n%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.xfaFields[0]?.name).toBe("form1.note");
    expect(r.xfaFields[0]?.value.length).toBe(2000);
    expect(r.warnings.some((w) => w.includes("XFA 数据集字段文本超过 2000 字已截断"))).toBe(true);
  });

  test("inspect pdf shows xfa count and section", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-xfa-"));
    const p = join(d, "application.pdf");
    writeFileSync(p, formPdf("/AcroForm<</Fields[]/XFA[(datasets) 20 0 R]>>",
      streamObj(20, DATASETS)));
    const out = await inspectPdf(p);
    expect(out).toContain("XFA 数据集字段：6 个");
    expect(out).toContain("## XFA 数据集字段");
    expect(out).toContain("- form1.person.name = Alice & Bob");
    expect(out).toContain("- form1.empty = （空）");
  });
});
