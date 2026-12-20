// 第 243 批守卫：Form XObject 与批注外观 Resources
// /Properties 的 OCMD 成员关系单列（假 PDF，只列不切换）。
// 嵌套 Form 递归、成环/共用去重、无 Resources 不重列
// 继承资源、批注外观挂页归页与未挂页页属不明。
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

describe("batch243 pdf layer membership nested", () => {
  test("form properties ocmd listed once not unattached", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</XObject<</Fm1 60 0 R>>>>",
      extraObjects: LAYERS
        + "20 0 obj<</Type/OCMD/OCGs[11 0 R]/P/AnyOn>>endobj\n"
        + streamObj(60,
          "/Type/XObject/Subtype/Form/Resources<</Properties<</fOff 20 0 R"
          + "/fOn<</Type/OCMD/OCGs[10 0 R]>>>>>>",
          "/OC /fOff BDC EMC"),
    }));
    expect(r.layerMemberships).toHaveLength(2);
    expect(r.layerMemberships[0]).toMatchObject({
      source: "property", name: "fOff", container: "form",
      page: 1, objectNum: 20, layers: ["Watermark"], visible: false,
    });
    expect(r.layerMemberships[1]).toMatchObject({
      source: "property", name: "fOn", container: "form",
      page: 1, layers: ["Annotations"], visible: true,
    });
    expect(r.layerMemberships.some((m) => m.source === "unattached"))
      .toBe(false);
    // 成员图层页引用换算到所在页。
    expect(r.layers.find((l) => l.name === "Watermark")?.pages)
      .toEqual([1]);
  });

  test("nested form properties and nested xobject oc", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</XObject<</Fm1 60 0 R>>>>",
      extraObjects: LAYERS
        + streamObj(60,
          "/Type/XObject/Subtype/Form/Resources<</XObject<</Fm2 61 0 R"
          + "/Im1<</Type/XObject/Subtype/Image/Width 1/Height 1"
          + "/OC<</Type/OCMD/OCGs[11 0 R]>>>>>>>>",
          "/Fm2 Do")
        + streamObj(61,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/deep<</Type/OCMD/OCGs[10 0 R]/P/AllOn>>>>>>",
          "/OC /deep BDC EMC"),
    }));
    expect(r.layerMemberships).toHaveLength(2);
    expect(r.layerMemberships[0]).toMatchObject({
      source: "property", name: "deep", container: "form",
      page: 1, layers: ["Annotations"], visible: true,
    });
    expect(r.layerMemberships[1]).toMatchObject({
      source: "xobject", container: "form", page: 1,
      layers: ["Watermark"], visible: false,
    });
  });

  test("shared form and self cycle deduped", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</XObject<</Fm1 60 0 R/Fm2 60 0 R>>>>",
      extraObjects: LAYERS + streamObj(60,
        "/Type/XObject/Subtype/Form/Resources<</Properties<<"
        + "/fOff<</Type/OCMD/OCGs[11 0 R]>>>>"
        + "/XObject<</Self 60 0 R>>>>",
        "/OC /fOff BDC EMC /Self Do"),
    }));
    expect(r.layerMemberships).toHaveLength(1);
    expect(r.layerMemberships[0]).toMatchObject({
      name: "fOff", container: "form", page: 1, visible: false,
    });
  });

  test("annotation appearance properties dedupe state dict", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Annots[<</Type/Annot/Subtype/Square"
        + "/AP<</N 80 0 R/R 80 0 R/D<</Down 81 0 R>>>>>>]",
      extraObjects: LAYERS
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/aOff<</Type/OCMD/OCGs[11 0 R]>>>>>>",
          "/OC /aOff BDC EMC")
        + streamObj(81,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/aOn<</Type/OCMD/OCGs[10 0 R]>>>>>>",
          "/OC /aOn BDC EMC"),
    }));
    // N/R 共用外观流只列一次，D 状态子字典另列。
    expect(r.layerMemberships).toHaveLength(2);
    expect(r.layerMemberships[0]).toMatchObject({
      source: "property", name: "aOff", container: "annotation",
      page: 1, layers: ["Watermark"], visible: false,
    });
    expect(r.layerMemberships[1]).toMatchObject({
      name: "aOn", container: "annotation", page: 1, visible: true,
    });
  });

  test("orphan annotation appearance membership page unknown", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      extraObjects: LAYERS
        + "90 0 obj<</Type/Annot/Subtype/Square/AP<</N 80 0 R>>>>endobj\n"
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/aOff<</Type/OCMD/OCGs[11 0 R]>>>>>>",
          "/OC /aOff BDC EMC"),
    }));
    expect(r.layerMemberships).toHaveLength(1);
    expect(r.layerMemberships[0]?.page).toBeUndefined();
    expect(r.layerMemberships[0]).toMatchObject({
      name: "aOff", container: "annotation", visible: false,
    });
  });

  test("no resources does not relist inherited or borrow page", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<<"
        + "/ocOff<</Type/OCMD/OCGs[11 0 R]>>>>"
        + "/XObject<</Fm1 60 0 R>>>>"
        + "/Annots[<</Type/Annot/Subtype/Square/AP<</N 80 0 R>>>>]",
      content: "/Fm1 Do",
      extraObjects: LAYERS
        + streamObj(60, "/Type/XObject/Subtype/Form", "/OC /ocOff BDC EMC")
        + streamObj(80, "/Type/XObject/Subtype/Form", "/OC /ocOff BDC EMC"),
    }));
    // 页 Properties 只列一次；Form 继承与批注外观无
    // Resources 都不重列/借用。
    expect(r.layerMemberships).toHaveLength(1);
    expect(r.layerMemberships[0]).toMatchObject({
      name: "ocOff", page: 1, visible: false,
    });
    expect(r.layerMemberships[0]?.container).toBeUndefined();
  });

  test("form inside annotation appearance keeps annotation container", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Annots[<</Type/Annot/Subtype/Square/AP<</N 80 0 R>>>>]",
      extraObjects: LAYERS
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</XObject<</Fm1 60 0 R>>>>",
          "/Fm1 Do")
        + streamObj(60,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/fOn<</Type/OCMD/OCGs[10 0 R]>>>>>>",
          "/OC /fOn BDC EMC"),
    }));
    expect(r.layerMemberships).toHaveLength(1);
    expect(r.layerMemberships[0]).toMatchObject({
      name: "fOn", container: "annotation", page: 1, visible: true,
    });
  });

  test("inspect pdf shows form and annotation memberships", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch243-"));
    const path = join(dir, "layers.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</XObject<</Fm1 60 0 R>>>>"
        + "/Annots[<</Type/Annot/Subtype/Square/AP<</N 80 0 R>>>>]",
      extraObjects: LAYERS
        + streamObj(60,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/fOn<</Type/OCMD/OCGs[10 0 R]>>>>>>",
          "/OC /fOn BDC EMC")
        + streamObj(80,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/aOff<</Type/OCMD/OCGs[11 0 R]>>>>>>",
          "/OC /aOff BDC EMC")
        + "90 0 obj<</Type/Annot/Subtype/Square/AP<</N 81 0 R>>>>endobj\n"
        + streamObj(81,
          "/Type/XObject/Subtype/Form/Resources<</Properties<<"
          + "/oOn<</Type/OCMD/OCGs[10 0 R]>>>>>>",
          "/OC /oOn BDC EMC"),
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("OCMD 成员关系 3 条（默认可见 2，不可见 1）");
    expect(out).toContain(
      "- OCMD /fOn（第 1 页 Form 内） 图层：Annotations（默认可见）");
    expect(out).toContain(
      "- OCMD /aOff（第 1 页 批注外观） 图层：Watermark（默认不可见）");
    expect(out).toContain(
      "- OCMD /oOn（页属不明 批注外观） 图层：Annotations（默认可见）");
  });
});
