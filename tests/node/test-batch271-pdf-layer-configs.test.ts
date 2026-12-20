// 第 271 批守卫：PDF 图层配置细节（假 PDF，只列不应用
// 不切换）。默认配置 /D 与备选配置 /Configs 此前只列
// 名字，现列名称/创建者/BaseState/Intent/ListMode/
// ON/OFF/Locked 图层名/Order 分组/RBGroups 单选组/
// AS 条目数/未识别键；形状不合明示。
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
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const LAYER_OBJECTS =
  "10 0 obj<</Type/OCG/Name(Annotations)>>endobj\n"
  + "11 0 obj<</Type/OCG/Name(Watermark)>>endobj\n"
  + "12 0 obj<</Type/OCG/Name(Guides)>>endobj\n";

describe("batch271 pdf layer configs", () => {
  test("default config full detail", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R 12 0 R]"
        + "/D<</Name(Default)/Creator(Acrobat)/BaseState/ON"
        + "/Intent[/View/Design]/ListMode/VisiblePages"
        + "/OFF[11 0 R]/Locked[10 0 R]"
        + "/Order[[(Marks) 10 0 R][(Help) 12 0 R] 11 0 R]"
        + "/RBGroups[[10 0 R 11 0 R]]"
        + "/AS[<</Event/View/Category[/View]/OCGs[10 0 R]>>]"
        + "/VendorFlag true>>>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerConfigs).toHaveLength(1);
    expect(r.layerConfigs?.[0]).toEqual({
      isDefault: true, name: "Default", creator: "Acrobat",
      baseState: "ON", intent: ["View", "Design"],
      listMode: "VisiblePages", offLayers: ["Watermark"],
      lockedLayers: ["Annotations"], orderGroups: ["Marks", "Help"],
      radioGroups: [["Annotations", "Watermark"]],
      autoStateCount: 1, customKeys: ["VendorFlag"],
    });
    expect(r.text).toBe("page text");
  });

  test("alternate configs detail after default", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]"
        + "/D<</BaseState/ON>>"
        + "/Configs[<</Name(Print view)/Creator(Prepress)"
        + "/BaseState/OFF/ON[11 0 R]/Locked[11 0 R]"
        + "/Order[[(Output) 11 0 R]]>> <<>>]>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerAlternateConfigs).toEqual(["Print view", ""]);
    expect(r.layerConfigs).toHaveLength(3);
    expect(r.layerConfigs?.[1]).toEqual({
      name: "Print view", creator: "Prepress", baseState: "OFF",
      onLayers: ["Watermark"], lockedLayers: ["Watermark"],
      orderGroups: ["Output"],
    });
    expect(r.layerConfigs?.[2]).toEqual({});
    // 备选配置不应用：默认状态仍按 /D。
    expect(r.layers[1]?.defaultState).toBe("on");
    expect(r.layers[1]?.locked).toBeUndefined();
  });

  test("unknown base state and list mode kept with warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]/D<<>>"
        + "/Configs[<</Name(Odd)/BaseState/Sometimes"
        + "/ListMode/Everywhere>>]>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerConfigs?.[1]).toMatchObject({
      name: "Odd", baseState: "Sometimes", listMode: "Everywhere",
    });
    expect(r.warnings.some((w) => w.includes("BaseState Sometimes"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("ListMode Everywhere"))).toBe(true);
  });

  test("unknown layer reference shown as object with warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]/D<<>>"
        + "/Configs[<</Name(X)/ON[10 0 R 99 0 R]/RBGroups[[99 0 R]]>>]>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerConfigs?.[1]?.onLayers).toEqual(["Annotations", "对象 99"]);
    expect(r.layerConfigs?.[1]?.radioGroups).toEqual([["对象 99"]]);
    expect(r.warnings.some((w) => w.includes("不在 /OCGs"))).toBe(true);
  });

  test("bad shapes warned and skipped", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]/D<<>>"
        + "/Configs[<</Name 42/Creator 7/BaseState 3/Intent 5"
        + "/ListMode 9/ON 10 0 R/OFF[(x)]/Order 4/RBGroups 6/AS 8>>"
        + " 13]>>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerConfigs).toHaveLength(3);
    expect(r.layerConfigs?.[1]).toEqual({});
    expect(r.layerConfigs?.[2]).toEqual({});
    for (const frag of ["/Name 不是字符串", "/Creator 不是字符串",
      "/BaseState 不是名字", "/Intent 不是名字", "/ListMode 不是名字",
      "/ON 不是数组", "不是图层引用", "/Order 不是数组",
      "/RBGroups 不是数组", "/AS 不是数组", "不是字典"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("intent single name and rbgroups bad inner", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]"
        + "/D<</Intent/View/RBGroups[10 0 R [10 0 R (x)]]>> >>",
      extraObjects: LAYER_OBJECTS,
    }));
    expect(r.layerConfigs?.[0]?.intent).toEqual(["View"]);
    expect(r.layerConfigs?.[0]?.radioGroups).toEqual([["Annotations"]]);
    expect(r.warnings.some((w) => w.includes("RBGroups 有条目不是数组")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("组内有条目不是图层引用")))
      .toBe(true);
  });

  test("no ocproperties means no configs", () => {
    const r = extractPdfText(makePdf({ extraObjects: LAYER_OBJECTS }));
    expect(r.layerConfigs).toBeUndefined();
    expect(r.layerAlternateConfigs).toBeUndefined();
  });

  test("inspect pdf shows config detail lines", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch271-"));
    const path = join(dir, "configs.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 11 0 R]"
        + "/D<</Name(Default)/BaseState/ON/OFF[11 0 R]>>"
        + "/Configs[<</Name(Print view)/BaseState/OFF/ON[11 0 R]>>]>>",
      extraObjects: LAYER_OBJECTS,
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 默认配置 Default BaseState ON 关：Watermark（只列不应用）");
    expect(out).toContain("- 备选配置 Print view BaseState OFF 开：Watermark（只列不应用）");
  });
});
