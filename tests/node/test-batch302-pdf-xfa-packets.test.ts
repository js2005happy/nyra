// 第 302 批守卫：PDF XFA 包清单（假 PDF，只列不解析其余包）。
// 包数组逐对/单流整份 XDP/重复包名/未知包名/根元素对不上/
// 坏形状/BOM/流字典未识别键；包流与嵌套流不冒充正文。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dictExtra: string, content: string): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function formPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const DATASETS = "<xfa:datasets><xfa:data><form1><name>Alice</name>"
  + "</form1></xfa:data></xfa:datasets>";
const TEMPLATE = "<template><subform name=\"form1\">"
  + "<field name=\"name\"/></subform></template>";

describe("batch302 pdf xfa packets", () => {
  test("packet array lists every packet, other packets not parsed", () => {
    const config = "<config><present><pdf/></present>"
      + "<note>BT (config secret) Tj ET</note></config>";
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(config) 22 0 R(template) 21 0 R"
      + "(datasets) 20 0 R(localeSet) 23 0 R]>>",
      streamObj(20, "", DATASETS)
      + streamObj(21, "", TEMPLATE)
      + streamObj(22, "", config)
      + streamObj(23, "", "<localeSet><locale name=\"en\"/></localeSet>")));
    expect(r.xfaPackets.map((p) => p.name)).toEqual(
      ["config", "template", "datasets", "localeSet"]);
    expect(r.xfaPackets[0]).toMatchObject({
      name: "config", objectNum: 22, bytes: config.length,
      encodedBytes: config.length, rootElement: "config",
    });
    expect(r.xfaPackets[2]).toMatchObject({
      name: "datasets", objectNum: 20, rootElement: "datasets",
    });
    expect(r.xfaFields).toEqual([{ name: "form1.name", value: "Alice" }]);
    expect(r.xfaTemplateFields.map((f) => f.name)).toEqual(["form1.name"]);
    expect(r.text).toBe("page text");
  });

  test("single stream xdp lists contained packets", () => {
    const xml = "<?xml version=\"1.0\"?><xdp:xdp><config/>"
      + DATASETS + TEMPLATE + "</xdp:xdp>";
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA 20 0 R>>",
      streamObj(20, "", xml)));
    expect(r.xfaPackets).toEqual([{
      singleStream: true,
      objectNum: 20,
      bytes: xml.length,
      encodedBytes: xml.length,
      rootElement: "xdp",
      childElements: ["config", "datasets", "template"],
    }]);
    expect(r.xfaFields).toEqual([{ name: "form1.name", value: "Alice" }]);
    expect(r.text).toBe("page text");
  });

  test("duplicate packet listed, first wins parsing", () => {
    const second = "<xfa:datasets><xfa:data><form1><name>Bob</name>"
      + "</form1></xfa:data></xfa:datasets>";
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(datasets) 20 0 R(datasets) 24 0 R"
      + "(template) 21 0 R]>>",
      streamObj(20, "", DATASETS)
      + streamObj(24, "", second)
      + streamObj(21, "", TEMPLATE)));
    expect(r.xfaPackets[1]).toMatchObject({
      name: "datasets", objectNum: 24, duplicate: true,
    });
    expect(r.xfaFields).toEqual([{ name: "form1.name", value: "Alice" }]);
    expect(r.warnings.some((w) => w.includes("重复出现"))).toBe(true);
  });

  test("unknown packet and root mismatch listed as-is with warnings", () => {
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(vendorPack) 22 0 R(datasets) 20 0 R"
      + "(template) 21 0 R]>>",
      streamObj(22, "", "<vendorPack><x/></vendorPack>")
      + streamObj(20, "", "<notDatasets/>")
      + streamObj(21, "", TEMPLATE)));
    expect(r.xfaPackets[0]).toMatchObject({
      name: "vendorPack", rootElement: "vendorPack",
    });
    expect(r.xfaPackets[1]).toMatchObject({
      name: "datasets", rootElement: "notDatasets",
    });
    expect(r.warnings.some((w) => w.includes("不是已知包名"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("与包名对不上"))).toBe(true);
  });

  test("bad shapes explicit, packet cap truncates inventory", () => {
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[42 22 0 R(config)(notref)"
      + "(localeSet) 99 0 R(datasets) 20 0 R(template) 21 0 R(trailing)]>>",
      streamObj(22, "", "<config/>")
      + streamObj(20, "", DATASETS)
      + streamObj(21, "", TEMPLATE)));
    expect(r.xfaPackets[0]).toMatchObject({ objectNum: 22 });
    expect(r.xfaPackets[0]?.name).toBeUndefined();
    expect(r.xfaPackets[1]).toMatchObject({ name: "config" });
    expect(r.xfaPackets[1]?.objectNum).toBeUndefined();
    expect(r.xfaPackets[2]).toMatchObject({ name: "localeSet", objectNum: 99 });
    expect(r.xfaPackets[2]?.bytes).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("包名不是字符串"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("不是流引用"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("条目数为奇数"))).toBe(true);
    const many = Array.from({ length: 101 }, (_, i) =>
      `(config) ${100 + i} 0 R`).join("");
    const capped = extractPdfText(formPdf(
      `/AcroForm<</Fields[]/XFA[${many}]>>`, ""));
    expect(capped.xfaPackets.length).toBe(100);
    expect(capped.warnings.some((w) => w.includes("包清单已截断"))).toBe(true);
  });

  test("utf16le bom packet listed and datasets still parsed", () => {
    const xmlBytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(DATASETS, "utf16le"),
    ]);
    const pdf = Buffer.concat([
      formPdf("/AcroForm<</Fields[]/XFA[(datasets) 20 0 R(template) 21 0 R]>>",
        streamObj(21, "", TEMPLATE)),
      Buffer.from(`20 0 obj<</Length ${xmlBytes.length}>>stream\n`, "latin1"),
      xmlBytes,
      Buffer.from("\nendstream endobj\n%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.xfaPackets[0]).toMatchObject({
      name: "datasets", bom: "utf-16le", rootElement: "datasets",
    });
    expect(r.xfaFields).toEqual([{ name: "form1.name", value: "Alice" }]);
  });

  test("stream dict custom keys names only, nested stream excluded", () => {
    const config = "<config/>";
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(config) 22 0 R(datasets) 20 0 R"
      + "(template) 21 0 R]>>",
      streamObj(22, "/DecodeParms<</Predictor 1>>/VendorSecret(hidden)"
        + "/VendorStream 30 0 R", config)
      + streamObj(30, "", "BT (vendor secret) Tj ET")
      + streamObj(20, "", DATASETS)
      + streamObj(21, "", TEMPLATE)));
    expect(r.xfaPackets[0]).toMatchObject({
      name: "config", hasDecodeParms: true,
      customKeys: ["VendorSecret", "VendorStream"],
    });
    expect(JSON.stringify(r.xfaPackets)).not.toContain("hidden");
    expect(r.text).toBe("page text");
  });

  test("inspect pdf shows packet inventory, no xfa is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch302-"));
    const path = join(dir, "xfa.pdf");
    writeFileSync(path, formPdf(
      "/AcroForm<</Fields[]/XFA[(config) 22 0 R(datasets) 20 0 R"
      + "(template) 21 0 R]>>",
      streamObj(22, "", "<config/>")
      + streamObj(20, "", DATASETS)
      + streamObj(21, "", TEMPLATE)));
    const out = await inspectPdf(path);
    expect(out).toContain("XFA 包：3 个（只列不解析其余包）");
    expect(out).toContain("## XFA 包（只列不解析其余包）");
    expect(out).toContain("- config #22");
    expect(out).toContain("根元素 datasets");
    const plain = extractPdfText(formPdf("", ""));
    expect(plain.xfaPackets).toEqual([]);
  });
});
