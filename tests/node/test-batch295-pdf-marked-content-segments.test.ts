// 第 295 批守卫：PDF 通用 marked-content 段/点清单
// （假 PDF，只列不应用）。全标签嵌套与属性摘要、/OC
// 段同列、Form Do 递归、批注外观与未挂页、坏操作数、
// 内嵌字典坏字段与未识别键只列名、未关闭/游离 EMC
// 与空清单、inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function pdf(
  content: string,
  objects = "",
  pageExtra = "",
  catalogExtra = "",
): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R${pageExtra}>>endobj\n`
    + `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

function formObj(num: number, content: string): string {
  return `${num} 0 obj<</Type/XObject/Subtype/Form`
    + `/BBox[0 0 100 100]/Length ${content.length}>>`
    + `stream\n${content}\nendstream endobj\n`;
}

describe("batch295 pdf marked content segments", () => {
  test("nested tags, named and inline properties, points", () => {
    const r = extractPdfText(pdf(
      "/Span /Span1 BDC BT (x) Tj ET /P BMC EMC "
      + "/Artifact <</Type/Artifact/Subtype/Header"
      + "/BBox[0 0 10 10]/Attached[/Top]>> DP "
      + "/Span MP EMC",
      "",
      "/Resources<</Properties<</Span1<</MCID 0/Alt(hello)"
      + "/Lang(en)>>>>>>",
    ));
    expect(r.markedContentSegments).toEqual([
      {
        page: 1, tag: "Span", operator: "BDC", depth: 1,
        closed: true, property: "Span1", mcid: 0,
        alt: "hello", lang: "en",
      },
      {
        page: 1, tag: "P", operator: "BMC", depth: 2,
        closed: true,
      },
      {
        page: 1, tag: "Artifact", operator: "DP", depth: 2,
        inline: true, type: "Artifact", subtype: "Header",
        bbox: [0, 0, 10, 10], attached: ["Top"],
      },
      {
        page: 1, tag: "Span", operator: "MP", depth: 2,
      },
    ]);
  });

  test("oc segment listed in both inventories", () => {
    const r = extractPdfText(pdf(
      "/OC /OC1 BDC BT (x) Tj ET EMC",
      "20 0 obj<</Type/OCG/Name(Layer A)>>endobj\n",
      "/Resources<</Properties<</OC1 20 0 R>>>>",
      "/OCProperties<</OCGs[20 0 R]/D<</ON[20 0 R]>>>>",
    ));
    expect(r.markedContentSegments).toEqual([{
      page: 1, tag: "OC", operator: "BDC", depth: 1,
      closed: true, property: "OC1", propertyObjectNum: 20,
      type: "OCG", layerName: "Layer A",
    }]);
    expect(r.layerMarkedContent).toEqual([{
      page: 1, property: "OC1", layers: ["Layer A"],
      visible: true, depth: 1,
    }]);
  });

  test("form do recursion continues depth and source", () => {
    const r = extractPdfText(pdf(
      "/P BMC /Fm1 Do EMC",
      formObj(10, "/Span <</MCID 2>> BDC BT (y) Tj ET EMC"),
      "/Resources<</XObject<</Fm1 10 0 R>>>>",
    ));
    expect(r.markedContentSegments).toEqual([
      {
        page: 1, tag: "P", operator: "BMC", depth: 1,
        closed: true,
      },
      {
        page: 1, source: "form", tag: "Span",
        operator: "BDC", depth: 2, closed: true,
        inline: true, mcid: 2,
      },
    ]);
  });

  test("annotation appearance and orphan page unknown", () => {
    const r = extractPdfText(pdf(
      "BT (x) Tj ET",
      "30 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]"
      + "/AP<</N 31 0 R>>>>endobj\n"
      + formObj(31, "/Span <</MCID 3>> BDC EMC")
      + "32 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]"
      + "/AP<</N 33 0 R>>>>endobj\n"
      + formObj(33, "/P BMC EMC"),
      "/Annots[30 0 R]",
    ));
    expect(r.markedContentSegments).toEqual([
      {
        page: 1, source: "annotation", tag: "Span",
        operator: "BDC", depth: 1, closed: true,
        inline: true, mcid: 3,
      },
      {
        source: "annotation", tag: "P", operator: "BMC",
        depth: 1, closed: true,
      },
    ]);
  });

  test("bad operands warned, tags still listed", () => {
    const r = extractPdfText(pdf(
      "/Span BDC EMC /Span /Missing BDC EMC "
      + "/Span 42 BDC EMC BDC EMC /P /Extra BMC EMC",
    ));
    expect(r.markedContentSegments.map(
      (s) => [s.tag, s.operator, s.property, s.closed],
    )).toEqual([
      ["Span", "BDC", undefined, true],
      ["Span", "BDC", "Missing", true],
      ["Span", "BDC", undefined, true],
      ["P", "BMC", undefined, true],
    ]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain(
      "第 1 页 /Span BDC 缺属性操作数，只列标签不猜");
    expect(joined).toContain(
      "第 1 页 /Span BDC 资源名 Missing 不在 /Properties");
    expect(joined).toContain(
      "第 1 页 /Span BDC 属性操作数不是资源名或字典");
    expect(joined).toContain(
      "第 1 页 marked-content BDC 无标签名，段未列不猜");
    expect(joined).toContain(
      "第 1 页 /P BMC 多余操作数已忽略");
  });

  test("inline bad fields warned, custom keys names only", () => {
    const r = extractPdfText(pdf(
      "/Span <</MCID -1/Alt 42/BBox[0 0 1]"
      + "/VendorSecret(hidden value)>> BDC EMC",
    ));
    expect(r.markedContentSegments).toEqual([{
      page: 1, tag: "Span", operator: "BDC", depth: 1,
      closed: true, inline: true,
      customKeys: ["VendorSecret"],
    }]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain("/MCID 不是非负整数");
    expect(joined).toContain("/Alt 不是字符串");
    expect(joined).toContain("/BBox 不是四个有限数");
    expect(JSON.stringify(r.markedContentSegments))
      .not.toContain("hidden value");
  });

  test("unclosed and stray emc, empty inventory", () => {
    const r = extractPdfText(pdf("EMC /P BMC BT (x) Tj ET"));
    expect(r.markedContentSegments).toEqual([{
      page: 1, tag: "P", operator: "BMC", depth: 1,
      closed: false,
    }]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain(
      "第 1 页 marked-content EMC 无对应 BDC/BMC");
    expect(joined).toContain(
      "第 1 页 marked-content 有 1 段未以 EMC 关闭");
    expect(extractPdfText(pdf("BT (x) Tj ET"))
      .markedContentSegments).toEqual([]);
  });

  test("inspect pdf shows marked content segments", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch295-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      "/Span /Span1 BDC BT (x) Tj ET EMC",
      "",
      "/Resources<</Properties<</Span1<</MCID 0/Alt(hello)>>>>>>",
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("marked-content 段/点 1 处");
    expect(out).toContain(
      "- marked-content /Span BDC（第 1 页，深度 1，已 EMC 关闭）"
      + " /Span1 MCID 0 Alt「hello」（只列不应用）");
  });
});
