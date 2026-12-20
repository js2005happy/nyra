// 第 241 批守卫：PDF 图层可见性求值（假 PDF，只列不
// 切换）。OCMD /P 策略与 /VE 表达式按默认配置三值
// 求值，内容流 /OC marked-content 段嵌套逻辑与求
// 显隐；状态不明/形状不合/资源查不到明示不猜。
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

describe("batch241 pdf layer visibility", () => {
  test("policy evaluation anyon allon anyoff alloff and default", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<<"
        + "/anyOn<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AnyOn>>"
        + "/allOn<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AllOn>>"
        + "/anyOff<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AnyOff>>"
        + "/allOff<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AllOff>>"
        + "/dflt<</Type/OCMD/OCGs[11 0 R]>>"
        + ">>>>",
      extraObjects: LAYERS,
    }));
    expect(r.layerMemberships).toHaveLength(5);
    const byName = new Map(r.layerMemberships.map((m) => [m.name, m]));
    expect(byName.get("anyOn")).toMatchObject({
      source: "property", page: 1, policy: "AnyOn",
      layers: ["Annotations", "Watermark"], visible: true,
    });
    expect(byName.get("allOn")?.visible).toBe(false);
    expect(byName.get("anyOff")?.visible).toBe(true);
    expect(byName.get("allOff")?.visible).toBe(false);
    expect(byName.get("dflt")?.policy).toBeUndefined();
    expect(byName.get("dflt")?.visible).toBe(false);
  });

  test("ve expression nested and or not overrides policy", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<<"
        + "/ve1<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AllOn"
        + "/VE[/And 10 0 R[/Not 11 0 R]]>>"
        + "/ve2<</Type/OCMD/VE[/Or 11 0 R[/And 11 0 R 10 0 R]]>>"
        + ">>>>",
      extraObjects: LAYERS,
    }));
    const byName = new Map(r.layerMemberships.map((m) => [m.name, m]));
    expect(byName.get("ve1")).toMatchObject({
      expression: "And(Annotations, Not(Watermark))", visible: true,
    });
    expect(byName.get("ve2")).toMatchObject({
      expression: "Or(Watermark, And(Watermark, Annotations))",
      visible: false,
    });
    expect(r.warnings.some((w) => w.includes("按 /VE 表达式求值"))).toBe(true);
    // VE 成员也算页引用。
    expect(r.layers[0]?.pages).toEqual([1]);
    expect(r.layers[1]?.pages).toEqual([1]);
  });

  test("unknown state and malformed shapes leave visible unset", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]"
        + "/D<</BaseState/Unchanged>>>>",
      pageExtra: "/Resources<</Properties<<"
        + "/unk<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AnyOn>>"
        + "/badPolicy<</Type/OCMD/OCGs[10 0 R]/P/Sometimes>>"
        + "/badVe<</Type/OCMD/VE[/Xor 10 0 R]>>"
        + "/empty<</Type/OCMD>>>>>>",
      extraObjects: LAYERS,
    }));
    expect(r.layerMemberships).toHaveLength(4);
    for (const m of r.layerMemberships) expect(m.visible).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/P Sometimes 认不出"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/VE 表达式算子 Xor"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("无 /OCGs 成员也无 /VE"))).toBe(true);
  });

  test("annotation xobject and unattached ocmd sources", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</XObject<</Fm1 60 0 R>>>>"
        + "/Annots[<</Type/Annot/Subtype/Square"
        + "/OC<</Type/OCMD/OCGs[11 0 R]/P/AnyOn>>>>]",
      extraObjects: LAYERS
        + streamObj(60,
          "/Type/XObject/Subtype/Form/OC<</Type/OCMD/OCGs[10 0 R]>>", "q Q")
        + "70 0 obj<</Type/OCMD/OCGs[10 0 R 11 0 R]/P/AllOff>>endobj\n",
    }));
    expect(r.layerMemberships).toHaveLength(3);
    const bySource = new Map(r.layerMemberships.map((m) => [m.source, m]));
    expect(bySource.get("annotation")).toMatchObject({
      page: 1, layers: ["Watermark"], visible: false,
    });
    expect(bySource.get("xobject")).toMatchObject({
      page: 1, layers: ["Annotations"], visible: true,
    });
    expect(bySource.get("unattached")).toMatchObject({
      objectNum: 70, policy: "AllOff", visible: false,
    });
    expect(bySource.get("unattached")?.page).toBeUndefined();
  });

  test("marked content segments nested single layer and point", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<<"
        + "/ocOn<</Type/OCMD/OCGs[10 0 R]>>"
        + "/ocOff<</Type/OCMD/OCGs[11 0 R]>>"
        + "/ocSingle 10 0 R>>>>",
      content: "/OC /ocOn BDC BT (shown) Tj ET "
        + "/OC /ocOff BDC BT (hidden) Tj ET EMC "
        + "/OC /ocSingle DP EMC "
        + "/Span BMC BT (plain) Tj ET EMC",
      extraObjects: LAYERS,
    }));
    expect(r.layerMarkedContent).toHaveLength(3);
    expect(r.layerMarkedContent[0]).toMatchObject({
      page: 1, property: "ocOn", layers: ["Annotations"],
      visible: true, depth: 1,
    });
    expect(r.layerMarkedContent[1]).toMatchObject({
      property: "ocOff", visible: false, depth: 2,
    });
    // DP 点在 ocOn 段内：单图层开 ∧ 外层开 = 可见。
    expect(r.layerMarkedContent[2]).toMatchObject({
      property: "ocSingle", layers: ["Annotations"],
      visible: true, depth: 2,
    });
    // 只列显隐、不改文本抽取口径。
    expect(r.text).toContain("shown");
    expect(r.text).toContain("hidden");
  });

  test("marked content inline dict unknown name and unbalanced warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<</ocOn 10 0 R>>>>",
      content: "/OC <</Type/OCMD/OCGs[10 0 R]>> BDC EMC "
        + "/OC /nope BDC EMC EMC "
        + "/OC BMC",
      extraObjects: LAYERS,
    }));
    expect(r.layerMarkedContent).toHaveLength(3);
    // 第 242 批：内嵌 OCMD 字典直接求值（10 默认开）。
    expect(r.layerMarkedContent[0]?.property).toBeUndefined();
    expect(r.layerMarkedContent[0]).toMatchObject({
      layers: ["Annotations"], visible: true,
    });
    expect(r.layerMarkedContent[1]).toMatchObject({ property: "nope" });
    expect(r.layerMarkedContent[1]?.visible).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("不在 /Properties"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("EMC 无对应"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/OC BMC 无属性字典"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("未以 EMC 关闭"))).toBe(true);
  });

  test("no layers no memberships no marked content", () => {
    const r = extractPdfText(makePdf({}));
    expect(r.layers).toHaveLength(0);
    expect(r.layerMemberships).toHaveLength(0);
    expect(r.layerMarkedContent).toHaveLength(0);
    expect(r.text).toBe("page text");
  });

  test("inspect pdf shows membership and marked content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch241-"));
    const path = join(dir, "layers.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: CATALOG,
      pageExtra: "/Resources<</Properties<<"
        + "/ocVe<</Type/OCMD/OCGs[10 0 R 11 0 R]"
        + "/VE[/And 10 0 R[/Not 11 0 R]]>>"
        + "/ocOff<</Type/OCMD/OCGs[11 0 R]>>>>>>",
      content: "/OC /ocVe BDC BT (shown) Tj ET EMC "
        + "/OC /ocOff BDC BT (hidden) Tj ET EMC",
      extraObjects: LAYERS,
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("OCMD 成员关系 2 条（默认可见 1，不可见 1）");
    expect(out).toContain("/OC 段 2 处（默认可见 1，不可见 1）");
    expect(out).toContain(
      "- OCMD /ocVe（第 1 页） 图层：Annotations、Watermark "
      + "表达式：And(Annotations, Not(Watermark))（默认可见）");
    expect(out).toContain(
      "- /OC 段（第 1 页 /ocOff，深度 1） 图层：Watermark（默认不可见）");
  });
});
