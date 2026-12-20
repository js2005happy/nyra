// 第 293 批守卫：PDF 每页 /Properties 属性表清单（假 PDF，
// 只列不应用）。Span/Artifact 属性、/OC 图层引用、OCG/
// OCMD、继承与跨页共享、坏形状、未识别键只列名、嵌套流
// 排除正文、上限截断、inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(objects: string, pageExtra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R${pageExtra}>>endobj\n`
    + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

describe("batch293 pdf page properties", () => {
  test("span and artifact property dicts listed", () => {
    const r = extractPdfText(pdf(
      "20 0 obj<</Alt(figure alt)/ActualText(real)/E(expansion)"
      + "/Lang(zh-CN)/MCID 7>>endobj\n",
      "/Resources<</Properties<</Span1 20 0 R"
      + "/Art1<</Type/Artifact/Subtype/Header/BBox[0 700 612 792]"
      + "/Attached[/Top]>>>>>>",
    ));
    expect(r.pageProperties).toEqual([{
      page: 1, source: "own", sourceObjectNum: 3, total: 2,
      properties: [
        {
          name: "Span1", objectNum: 20, alt: "figure alt",
          actualText: "real", expansion: "expansion",
          lang: "zh-CN", mcid: 7,
        },
        {
          name: "Art1", inline: true, type: "Artifact",
          subtype: "Header", bbox: [0, 700, 612, 792],
          attached: ["Top"],
        },
      ],
    }]);
  });

  test("oc reference and ocg ocmd entries listed", () => {
    const r = extractPdfText(pdf(
      "20 0 obj<</Type/OCG/Name(Layer A)>>endobj\n"
      + "21 0 obj<</Type/OCMD/OCGs[20 0 R 22 0 R]/P/AllOn>>endobj\n"
      + "22 0 obj<</Type/OCG/Name(Layer B)>>endobj\n",
      "/Resources<</Properties<</OC1 20 0 R/OC2 21 0 R"
      + "/Span1<</OC 20 0 R/Alt(x)>>>>>>",
    ));
    expect(r.pageProperties[0]?.properties).toEqual([
      { name: "OC1", objectNum: 20, type: "OCG", layerName: "Layer A" },
      { name: "OC2", objectNum: 21, type: "OCMD", ocgCount: 2 },
      {
        name: "Span1", inline: true, ocObjectNum: 20,
        ocType: "OCG", alt: "x",
      },
    ]);
  });

  test("inherited resources and shared object across pages", () => {
    const buf = Buffer.from(
      "%PDF-1.7\n"
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2"
      + "/Resources<</Properties<</Span1 20 0 R>>>>>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
      + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
      + "5 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R"
      + "/Resources<</Properties 30 0 R>>>>endobj\n"
      + "20 0 obj<</Alt(shared)>>endobj\n"
      + "30 0 obj<</Span1 20 0 R>>endobj\n"
      + "trailer<</Root 1 0 R>>\n%%EOF\n",
      "latin1",
    );
    const r = extractPdfText(buf);
    expect(r.pageProperties).toEqual([
      {
        page: 1, source: "inherited", sourceObjectNum: 2,
        total: 1,
        properties: [{
          name: "Span1", objectNum: 20, alt: "shared",
          sharedPages: [1, 2],
        }],
      },
      {
        page: 2, source: "own", sourceObjectNum: 5,
        propertiesObjectNum: 30, total: 1,
        properties: [{
          name: "Span1", objectNum: 20, alt: "shared",
          sharedPages: [1, 2],
        }],
      },
    ]);
  });

  test("bad entry and field shapes warned, entries kept", () => {
    const r = extractPdfText(pdf(
      "",
      "/Resources<</Properties<</Bad1 99 0 R/Bad2/Name"
      + "/Bad3<</Alt 42/BBox[0 0 10]/MCID -1/Type 5>>>>>>",
    ));
    expect(r.pageProperties[0]?.properties).toEqual([
      { name: "Bad1", objectNum: 99 },
      { name: "Bad2" },
      { name: "Bad3", inline: true },
    ]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain("/Properties /Bad1 对象 99 不存在");
    expect(joined).toContain("/Properties /Bad2 不是属性字典");
    expect(joined).toContain("/Bad3 /Alt 不是字符串");
    expect(joined).toContain("/Bad3 /BBox 不是四个有限数");
    expect(joined).toContain("/Bad3 /MCID 不是非负整数");
    expect(joined).toContain("/Bad3 /Type 不是名字");
  });

  test("custom keys names only and nested stream excluded", () => {
    const fake = "BT (prop fake) Tj ET";
    const r = extractPdfText(pdf(
      `20 0 obj<</Length ${fake.length}>>stream\n${fake}\nendstream endobj\n`,
      "/Resources<</Properties<</Span1<</Alt(x)"
      + "/VendorSecret(hidden value)/VendorStream 20 0 R>>>>>>",
    ));
    expect(r.pageProperties[0]?.properties).toEqual([{
      name: "Span1", inline: true, alt: "x",
      customKeys: ["VendorSecret", "VendorStream"],
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("prop fake");
    expect(JSON.stringify(r.pageProperties))
      .not.toContain("hidden value");
  });

  test("no properties empty, non-dict properties warned", () => {
    const none = extractPdfText(pdf("", ""));
    expect(none.pageProperties).toEqual([]);
    const bad = extractPdfText(pdf(
      "", "/Resources<</Properties/NotADict>>"));
    expect(bad.pageProperties).toEqual([{
      page: 1, source: "own", sourceObjectNum: 3,
      total: 0, properties: [],
    }]);
    expect(bad.warnings.join("\n"))
      .toContain("/Properties 不是字典");
    const missing = extractPdfText(pdf(
      "", "/Resources<</Properties 99 0 R>>"));
    expect(missing.pageProperties[0]?.propertiesObjectNum).toBe(99);
    expect(missing.warnings.join("\n"))
      .toContain("/Properties 对象 99 不存在");
  });

  test("over 100 properties truncated with total kept", () => {
    const entries = Array.from({ length: 105 },
      (_, i) => `/P${i}<</Alt(a${i})>>`).join("");
    const r = extractPdfText(pdf(
      "", `/Resources<</Properties<<${entries}>>>>`));
    expect(r.pageProperties[0]?.total).toBe(105);
    expect(r.pageProperties[0]?.properties.length).toBe(100);
    expect(r.warnings.join("\n"))
      .toContain("/Properties 超过 100 条，只列前 100 条（共 105 条）");
  });

  test("inspect pdf shows page properties", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch293-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      "20 0 obj<</Type/OCG/Name(Layer A)>>endobj\n",
      "/Resources<</Properties<</Span1<</Alt(figure alt)"
      + "/Lang(zh-CN)>>/OC1 20 0 R>>>>",
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("页属性表 2 条");
    expect(out).toContain("第 1 页属性表 2 条");
    expect(out).toContain("/Span1（内嵌） Alt「figure alt」 Lang zh-CN");
    expect(out).toContain("/OC1 #20 OCG 图层「Layer A」");
  });
});
