// 第 242 批守卫：PDF marked-content 扩 Form XObject/
// 批注外观与内嵌字典求值（假 PDF，只列不切换）。
// Form Do 递归（无 Resources 继承调用处、成环防递归、
// Form/批注自身 /OC 叠加），批注外观挂页归页、未挂页
// 页属不明，/OC 内嵌 OCG/OCMD 字典直接求值。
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

function makePdf(opts: {
  catalogExtra?: string;
  pageExtra?: string;
  content?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", opts.content ?? "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${opts.pageExtra ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

// 10 默认开、11 默认关（BaseState ON + OFF[11]）。
const LAYERS =
  "10 0 obj<</Type/OCG/Name(Annotations)>>endobj\n"
  + "11 0 obj<</Type/OCG/Name(Watermark)>>endobj\n";
const CATALOG = "/OCProperties<</OCGs[10 0 R 11 0 R]"
  + "/D<</BaseState/ON/OFF[11 0 R]>>>>";

describe("batch242 pdf layer marked nested", () => {
  test("inline ocmd dict evaluated inline ocg unknown bad dict warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      content: "/OC <</Type/OCMD/OCGs[11 0 R]/P/AnyOn>> BDC EMC "
        + "/OC <</Type/OCG/Name(Ghost)>> BDC EMC "
        + "/OC <</Foo 1>> BDC EMC "
        + "/OC <</Type/OCMD/VE[/Not 11 0 R]>> DP",
      extraObjects: LAYERS,
    }));
    expect(r.layerMarkedContent).toHaveLength(4);
    expect(r.layerMarkedContent[0]).toMatchObject({
      page: 1, layers: ["Watermark"], visible: false, depth: 1,
    });
    expect(r.layerMarkedContent[0]?.property).toBeUndefined();
    expect(r.layerMarkedContent[1]?.layers).toEqual(["Ghost"]);
    expect(r.layerMarkedContent[1]?.visible).toBeUndefined();
    expect(r.layerMarkedContent[2]?.visible).toBeUndefined();
    expect(r.layerMarkedContent[3]?.visible).toBe(true);
    expect(r.warnings.some((w) => w.includes("内嵌字典不是 OCG/OCMD"))).toBe(true);
  });

  test("form xobject recursion own resources depth and inherited", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<</ocOn 10 0 R>>"
        + "/XObject<</Fm1 60 0 R>>>>",
      content: "/OC /ocOn BDC /Fm1 Do EMC",
      extraObjects: LAYERS + streamObj(60,
        "/Type/XObject/Subtype/Form/Resources<</Properties<<"
        + "/fOff<</Type/OCMD/OCGs[11 0 R]>>/fOn 10 0 R>>>>",
        "/OC /fOff BDC EMC /OC /fOn DP"),
    }));
    expect(r.layerMarkedContent).toHaveLength(3);
    expect(r.layerMarkedContent[0]).toMatchObject({
      page: 1, property: "ocOn", visible: true, depth: 1,
    });
    expect(r.layerMarkedContent[0]?.source).toBeUndefined();
    expect(r.layerMarkedContent[1]).toMatchObject({
      page: 1, source: "form", property: "fOff",
      layers: ["Watermark"], visible: false, depth: 2,
    });
    expect(r.layerMarkedContent[2]).toMatchObject({
      source: "form", property: "fOn", visible: true, depth: 2,
    });
  });

  test("form without resources inherits caller and form oc overlays", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<</ocOn 10 0 R>>"
        + "/XObject<</Fm1 60 0 R/Fm2 61 0 R>>>>",
      content: "/Fm1 Do /Fm2 Do",
      extraObjects: LAYERS
        + streamObj(60, "/Type/XObject/Subtype/Form", "/OC /ocOn BDC EMC")
        + streamObj(61,
          "/Type/XObject/Subtype/Form/OC<</Type/OCMD/OCGs[11 0 R]>>"
          + "/Resources<</Properties<</ocOn 10 0 R>>>>",
          "/OC /ocOn BDC EMC"),
    }));
    expect(r.layerMarkedContent).toHaveLength(2);
    expect(r.layerMarkedContent[0]).toMatchObject({
      source: "form", property: "ocOn", visible: true, depth: 1,
    });
    // Form 自身 /OC 默认关，内段资源名开也叠加为不可见。
    expect(r.layerMarkedContent[1]).toMatchObject({
      source: "form", property: "ocOn", visible: false, depth: 1,
    });
  });

  test("form cycle and unknown do warned not expanded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<</ocOn 10 0 R>>"
        + "/XObject<</Fm1 60 0 R>>>>",
      content: "/Fm1 Do /Nope Do",
      extraObjects: LAYERS + streamObj(60,
        "/Type/XObject/Subtype/Form/Resources<</Properties<</ocOn 10 0 R>>"
        + "/XObject<</Self 60 0 R>>>>",
        "/OC /ocOn BDC EMC /Self Do"),
    }));
    expect(r.layerMarkedContent).toHaveLength(1);
    expect(r.warnings.some((w) => w.includes("自递归"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("Do /Nope 不在 XObject 资源"))).toBe(true);
  });

  test("annotation appearance mounted dedupe state dict oc overlay", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Annots[<</Type/Annot/Subtype/Square"
        + "/OC<</Type/OCMD/OCGs[10 0 R]>>"
        + "/AP<</N 80 0 R/R 80 0 R/D<</Down 81 0 R>>>>>>]",
      extraObjects: LAYERS
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</aOn 10 0 R>>>>",
          "/OC /aOn BDC EMC")
        + streamObj(81,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</aOff 11 0 R>>>>",
          "/OC /aOff BDC EMC"),
    }));
    // N/R 同流只扫一次，D 状态子字典另扫。
    expect(r.layerMarkedContent).toHaveLength(2);
    expect(r.layerMarkedContent[0]).toMatchObject({
      page: 1, source: "annotation", property: "aOn", visible: true,
    });
    expect(r.layerMarkedContent[1]).toMatchObject({
      page: 1, source: "annotation", property: "aOff", visible: false,
    });
  });

  test("orphan annotation appearance page unknown oc overlays", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      extraObjects: LAYERS
        + "90 0 obj<</Type/Annot/Subtype/Square"
        + "/OC<</Type/OCMD/OCGs[11 0 R]>>/AP<</N 80 0 R>>>>endobj\n"
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</aOn 10 0 R>>>>",
          "/OC /aOn BDC EMC"),
    }));
    expect(r.layerMarkedContent).toHaveLength(1);
    expect(r.layerMarkedContent[0]?.page).toBeUndefined();
    expect(r.layerMarkedContent[0]).toMatchObject({
      source: "annotation", property: "aOn", visible: false,
    });
  });

  test("appearance without resources does not borrow page form inside", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<</ocOn 10 0 R>>>>"
        + "/Annots[<</Type/Annot/Subtype/Square/AP<</N 80 0 R>>>>"
        + "<</Type/Annot/Subtype/Square/AP<</N 81 0 R>>>>]",
      extraObjects: LAYERS
        + streamObj(80, "/Type/XObject/Subtype/Form", "/OC /ocOn BDC EMC")
        + streamObj(81,
          "/Type/XObject/Subtype/Form/Resources<</XObject<</Fm1 60 0 R>>>>",
          "/Fm1 Do")
        + streamObj(60,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</fOff 11 0 R>>>>",
          "/OC /fOff BDC EMC"),
    }));
    expect(r.layerMarkedContent).toHaveLength(2);
    expect(r.layerMarkedContent[0]?.visible).toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("批注外观 /OC 资源名 ocOn 不在 /Properties"))).toBe(true);
    expect(r.layerMarkedContent[1]).toMatchObject({
      page: 1, source: "annotation", property: "fOff", visible: false,
    });
  });

  test("inspect pdf shows form annotation and inline segments", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch242-"));
    const path = join(dir, "layers.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</XObject<</Fm1 60 0 R>>>>"
        + "/Annots[<</Type/Annot/Subtype/Square/AP<</N 80 0 R>>>>]",
      content: "/OC <</Type/OCMD/OCGs[11 0 R]>> BDC EMC /Fm1 Do",
      extraObjects: LAYERS
        + streamObj(60,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</fOn 10 0 R>>>>",
          "/OC /fOn BDC EMC")
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</aOff 11 0 R>>>>",
          "/OC /aOff BDC EMC"),
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("/OC 段 3 处（默认可见 1，不可见 2）");
    expect(out).toContain(
      "- /OC 段（第 1 页 内嵌字典，深度 1） 图层：Watermark（默认不可见）");
    expect(out).toContain(
      "- /OC 段（第 1 页 Form 内 /fOn，深度 1） 图层：Annotations（默认可见）");
    expect(out).toContain(
      "- /OC 段（第 1 页 批注外观 /aOff，深度 1） 图层：Watermark（默认不可见）");
  });
});
