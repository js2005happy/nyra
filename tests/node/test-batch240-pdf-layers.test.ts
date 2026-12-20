// 第 240 批守卫：PDF 图层（Optional Content）清单
// （假 PDF，只列不切换）。/OCProperties /OCGs 与默认
// 配置状态/锁定/顺序分组/用途/AS/备选配置、页引用、
// 未挂载 OCG 都列；形状不合/引用缺失明示。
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
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${opts.pageExtra ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const LAYER_OBJECTS =
  "10 0 obj<</Type/OCG/Name(Annotations)/Intent[/View/Design]"
  + "/Usage<</CreatorInfo<</Creator(Acrobat)/Subtype/Artwork>>"
  + "/Zoom<</min 0.5/max 2>>/Print<</PrintState/OFF>>>>>>endobj\n"
  + "11 0 obj<</Type/OCG/Name(Watermark)>>endobj\n";

describe("batch240 pdf layers", () => {
  test("default config state locked order group and usage", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]"
        + "/D<</BaseState/ON/OFF[11 0 R]/Locked[10 0 R]"
        + "/Order[[(Marks) 10 0 R] 11 0 R]>>>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerBaseState).toBe("ON");
    expect(r.layers).toHaveLength(2);
    expect(r.layers[0]).toMatchObject({
      name: "Annotations", objectNum: 10,
      intent: ["View", "Design"], defaultState: "on", locked: true,
      orderGroup: "Marks",
      usage: {
        creator: "Acrobat", creatorSubtype: "Artwork",
        zoomMin: 0.5, zoomMax: 2, printState: "OFF",
      },
    });
    expect(r.layers[1]).toMatchObject({
      name: "Watermark", objectNum: 11, defaultState: "off",
    });
    expect(r.layers[1]?.orderGroup).toBeUndefined();
    expect(r.text).toBe("page text");
  });

  test("base state off with on list auto states and alternate configs", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]"
        + "/D<</BaseState/OFF/ON[11 0 R]"
        + "/AS[<</Event/Print/Category[/Print]/OCGs[10 0 R 99 0 R]>>]>>"
        + "/Configs[<</Name(Print view)>> <<>>]>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerBaseState).toBe("OFF");
    expect(r.layers[0]?.defaultState).toBe("off");
    expect(r.layers[1]?.defaultState).toBe("on");
    expect(r.layerAutoStates).toEqual([{
      event: "Print", categories: ["Print"],
      layers: ["Annotations", "对象 99"],
    }]);
    expect(r.layerAlternateConfigs).toEqual(["Print view", ""]);
  });

  test("page references via properties ocmd annotation and xobject", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]/D<<>>>>",
      pageExtra: "/Resources<</Properties<</oc1 10 0 R"
        + "/oc2<</Type/OCMD/OCGs[11 0 R]>>>>"
        + "/XObject<</Fm1 60 0 R>>>>"
        + "/Annots[<</Type/Annot/Subtype/Square/OC 11 0 R>>]",
      extraObjects: LAYER_OBJECTS
        + streamObj(60, "/Type/XObject/Subtype/Form/OC 10 0 R", "q Q"),
    }));
    expect(r.layers[0]?.pages).toEqual([1]);
    expect(r.layers[1]?.pages).toEqual([1]);
  });

  test("unattached ocg without ocproperties listed with warning", () => {
    const r = extractPdfText(makePdf({ extraObjects: LAYER_OBJECTS }));
    expect(r.layers).toHaveLength(2);
    expect(r.layers[0]).toMatchObject({
      name: "Annotations", unattached: true,
    });
    expect(r.layers[0]?.defaultState).toBeUndefined();
    expect(r.layerBaseState).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("无 /OCProperties"))).toBe(true);
    expect(r.text).toBe("page text");
  });

  test("duplicate missing ocgs and unknown on reference warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 10 0 R 77 0 R 5]"
        + "/D<</ON[88 0 R]>>>>",
      extraObjects: LAYER_OBJECTS,
    }));
    // 10 已挂载；11 未挂 /OCGs 附末尾标 unattached。
    expect(r.layers).toHaveLength(2);
    expect(r.layers[0]?.name).toBe("Annotations");
    expect(r.layers[1]).toMatchObject({ name: "Watermark", unattached: true });
    expect(r.warnings.some((w) => w.includes("重复出现"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("图层对象 77 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("不在 /OCGs"))).toBe(true);
  });

  test("unchanged and invalid base state leave state unset", () => {
    const unchanged = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]"
        + "/D<</BaseState/Unchanged/OFF[10 0 R]>>>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(unchanged.layerBaseState).toBe("Unchanged");
    expect(unchanged.layers[0]?.defaultState).toBeUndefined();

    const invalid = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]"
        + "/D<</BaseState/Sometimes>>>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(invalid.layerBaseState).toBeUndefined();
    expect(invalid.layers[0]?.defaultState).toBeUndefined();
    expect(invalid.warnings.some((w) => w.includes("BaseState"))).toBe(true);
  });

  test("bad shapes warned and orphans still listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties 42",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layers).toHaveLength(2);
    expect(r.warnings.some((w) => w.includes("/OCProperties 不是字典")))
      .toBe(true);

    const badOcgs = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs 10 0 R/D 7>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(badOcgs.warnings.some((w) => w.includes("/OCGs 不是数组")))
      .toBe(true);
    expect(badOcgs.warnings.some((w) => w.includes("/D 不是字典")))
      .toBe(true);
    expect(badOcgs.layers.every((l) => l.unattached)).toBe(true);
  });

  test("inspect pdf shows layer summary and section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch240-"));
    const path = join(dir, "layers.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]"
        + "/D<</BaseState/ON/OFF[11 0 R]/Locked[10 0 R]"
        + "/Order[[(Marks) 10 0 R] 11 0 R]>>>>",
      extraObjects: LAYER_OBJECTS,
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 图层：2 个（根内嵌，OCGs 原始 2 条，列出 2 个，未挂载 0 个）（默认开 1，关 1），锁定 1 个");
    expect(out).toContain("## 图层（只列不切换）");
    expect(out).toContain("- Annotations（默认开）（锁定） 分组：Marks");
    expect(out).toContain("- Watermark（默认关）");
  });
});
