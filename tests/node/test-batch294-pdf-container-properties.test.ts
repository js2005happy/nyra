// 第 294 批守卫：PDF Form/图案/批注外观/AcroForm 默认
// 资源 /Properties 属性表清单（假 PDF，只列不应用）。
// Form 属性、嵌套 Form/图案与自递归、批注外观与状态、
// 未挂页批注与孤儿 Form、AcroForm /DR、坏形状与未识别
// 键只列名、嵌套流排除正文、无容器属性为空、inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(objects: string, pageExtra: string,
  catalogExtra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R${pageExtra}>>endobj\n`
    + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

function formObj(num: number, resources: string): string {
  return `${num} 0 obj<</Type/XObject/Subtype/Form`
    + `/BBox[0 0 100 100]/Resources${resources}/Length 1>>`
    + "stream\nx\nendstream endobj\n";
}

describe("batch294 pdf container properties", () => {
  test("form xobject properties listed with oc reference", () => {
    const r = extractPdfText(pdf(
      formObj(10, "<</Properties<</Span1<</Alt(form alt)/Lang(en)>>"
        + "/OC1 20 0 R>>>>")
      + "20 0 obj<</Type/OCG/Name(Layer A)>>endobj\n",
      "/Resources<</XObject<</Fm1 10 0 R>>>>",
    ));
    expect(r.containerProperties).toEqual([{
      container: "form", page: 1, name: "Fm1", objectNum: 10,
      total: 2,
      properties: [
        { name: "Span1", inline: true, alt: "form alt", lang: "en" },
        {
          name: "OC1", objectNum: 20, type: "OCG",
          layerName: "Layer A",
        },
      ],
    }]);
    expect(r.pageProperties).toEqual([]);
  });

  test("nested form and pattern properties, self recursion once", () => {
    const r = extractPdfText(pdf(
      formObj(10, "<</Properties<</Span1<</Alt(outer)>>>>"
        + "/XObject<</Fm2 11 0 R>>/Pattern<</P1 12 0 R>>>>")
      + formObj(11, "<</Properties<</Span1<</Alt(inner)>>>>"
        + "/XObject<</Self 11 0 R>>>>")
      + "12 0 obj<</Type/Pattern/PatternType 1/PaintType 1"
      + "/TilingType 1/BBox[0 0 10 10]/XStep 10/YStep 10"
      + "/Resources<</Properties<</Art1<</Type/Artifact"
      + "/Subtype/Header>>>>>>/Length 1>>stream\nx\nendstream endobj\n",
      "/Resources<</XObject<</Fm1 10 0 R>>>>",
    ));
    expect(r.containerProperties.map((e) => [
      e.container, e.name, e.objectNum,
      e.properties[0]?.alt ?? e.properties[0]?.type,
    ])).toEqual([
      ["form", "Fm1", 10, "outer"],
      ["form", "Fm2", 11, "inner"],
      ["pattern", "P1", 12, "Artifact"],
    ]);
    expect(r.containerProperties[2]?.properties).toEqual([{
      name: "Art1", inline: true, type: "Artifact",
      subtype: "Header",
    }]);
  });

  test("annotation appearance and state properties listed", () => {
    const r = extractPdfText(pdf(
      "30 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]"
      + "/AP<</N 31 0 R/R<</On 32 0 R>>>>>>endobj\n"
      + formObj(31, "<</Properties<</Span1<</Alt(normal)>>>>"
        + "/XObject<</Fm9 33 0 R>>>>")
      + formObj(32, "<</Properties<</Span1<</Alt(hover)>>>>>>")
      + formObj(33, "<</Properties<</Span1<</Alt(nested)>>>>>>"),
      "/Annots[30 0 R]",
    ));
    expect(r.containerProperties).toEqual([
      {
        container: "annotation-appearance", page: 1,
        objectNum: 31, annotation: true, appearance: "N",
        total: 1,
        properties: [{
          name: "Span1", inline: true, alt: "normal",
        }],
      },
      {
        container: "form", page: 1, name: "Fm9", objectNum: 33,
        annotation: true, total: 1,
        properties: [{
          name: "Span1", inline: true, alt: "nested",
        }],
      },
      {
        container: "annotation-appearance", page: 1,
        objectNum: 32, annotation: true, appearance: "R",
        appearanceState: "On", total: 1,
        properties: [{
          name: "Span1", inline: true, alt: "hover",
        }],
      },
    ]);
  });

  test("orphan annotation and orphan form page unknown", () => {
    const r = extractPdfText(pdf(
      "30 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]"
      + "/AP<</N 31 0 R>>>>endobj\n"
      + formObj(31, "<</Properties<</Span1<</Alt(orphan annot)>>>>>>")
      + formObj(40, "<</Properties<</Span1<</Alt(orphan form)>>>>>>"),
      "",
    ));
    expect(r.containerProperties).toEqual([
      {
        container: "annotation-appearance", objectNum: 31,
        annotation: true, appearance: "N", total: 1,
        properties: [{
          name: "Span1", inline: true, alt: "orphan annot",
        }],
      },
      {
        container: "form", objectNum: 40, total: 1,
        properties: [{
          name: "Span1", inline: true, alt: "orphan form",
        }],
      },
    ]);
    expect(r.warnings.join("\n")).toContain(
      "未被页面/批注外观资源引用的 Form /Properties 已列在清单末尾页属不明");
  });

  test("acroform default resources properties listed", () => {
    const r = extractPdfText(pdf(
      formObj(10, "<</Properties<</Span1<</Alt(dr form)>>>>>>"),
      "",
      "/AcroForm<</Fields[]/DR<</Properties<</Span1<</Alt(dr alt)>>>>"
      + "/XObject<</Fm1 10 0 R>>>>>>",
    ));
    expect(r.containerProperties).toEqual([
      {
        container: "acroForm", inline: true, acroForm: true,
        total: 1,
        properties: [{ name: "Span1", inline: true, alt: "dr alt" }],
      },
      {
        container: "form", name: "Fm1", objectNum: 10,
        acroForm: true, total: 1,
        properties: [{
          name: "Span1", inline: true, alt: "dr form",
        }],
      },
    ]);
  });

  test("bad shapes warned, custom keys names only, stream excluded", () => {
    const fake = "BT (prop fake) Tj ET";
    const r = extractPdfText(pdf(
      formObj(10, "<</Properties<</Bad1 99 0 R"
        + "/Span1<</Alt(x)/VendorSecret(hidden value)"
        + "/VendorStream 20 0 R>>>>>>")
      + formObj(11, "<</Properties/NotADict>>")
      + "12 0 obj<</Type/XObject/Subtype/Form/BBox[0 0 9 9]"
      + "/Resources/NotADict/Length 1>>stream\nx\nendstream endobj\n"
      + `20 0 obj<</Length ${fake.length}>>stream\n${fake}\nendstream endobj\n`,
      "/Resources<</XObject<</Fm1 10 0 R/Fm2 11 0 R/Fm3 12 0 R>>>>",
    ));
    expect(r.containerProperties.map((e) => [e.name, e.total]))
      .toEqual([["Fm1", 2], ["Fm2", 0]]);
    expect(r.containerProperties[0]?.properties).toEqual([
      { name: "Bad1", objectNum: 99 },
      {
        name: "Span1", inline: true, alt: "x",
        customKeys: ["VendorSecret", "VendorStream"],
      },
    ]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain(
      "Form XObject /Fm1 /Properties /Bad1 对象 99 不存在");
    expect(joined).toContain(
      "Form XObject /Fm2 /Properties 不是字典");
    expect(joined).toContain(
      "Form XObject /Fm3 /Resources 不是字典");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("prop fake");
    expect(JSON.stringify(r.containerProperties))
      .not.toContain("hidden value");
  });

  test("no container properties empty, page properties not duplicated", () => {
    const none = extractPdfText(pdf(
      formObj(10, "<</Font<</F1<</Type/Font/Subtype/Type1"
      + "/BaseFont/Helvetica>>>>>>"),
      "/Resources<</Properties<</Span1<</Alt(page)>>>>"
      + "/XObject<</Fm1 10 0 R>>>>",
    ));
    expect(none.containerProperties).toEqual([]);
    expect(none.pageProperties.length).toBe(1);
  });

  test("inspect pdf shows container properties", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch294-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      formObj(10, "<</Properties<</Span1<</Alt(form alt)>>>>>>")
      + "30 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]"
      + "/AP<</N 31 0 R>>>>endobj\n"
      + formObj(31, "<</Properties<</Span1<</Alt(annot alt)>>>>>>"),
      "/Resources<</XObject<</Fm1 10 0 R>>>>/Annots[30 0 R]",
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("容器属性表 2 条");
    expect(out).toContain(
      "第 1 页Form XObject /Fm1 #10属性表 1 条：/Span1（内嵌） Alt「form alt」");
    expect(out).toContain(
      "第 1 页批注外观 N #31属性表 1 条：/Span1（内嵌） Alt「annot alt」");
  });
});
