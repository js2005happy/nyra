// 第 308 批守卫：Catalog /OCProperties 图层根字典只读
// 列明（假 PDF）。根/OCGs/D/Configs 对象号与内嵌、
// 原始条数与实际列出/重复/无效/未挂载对照、未识别键
// 只列名且嵌套流不冒充正文，只列不应用不切换。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(opts: {
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + (opts.extraObjects ?? "")
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const LAYERS =
  "10 0 obj<</Type/OCG/Name(Annotations)>>endobj\n"
  + "11 0 obj<</Type/OCG/Name(Watermark)>>endobj\n";

describe("batch308 pdf layer root detail", () => {
  test("referenced root ocgs default and alternate configs", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties 5 0 R",
      extraObjects:
        "5 0 obj<</OCGs 6 0 R/D 7 0 R/Configs 8 0 R>>endobj\n"
        + "6 0 obj[10 0 R 11 0 R]endobj\n"
        + "7 0 obj<</BaseState/ON>>endobj\n"
        + "8 0 obj[<</Name(Print)>>]endobj\n"
        + LAYERS,
    }));
    expect(r.layerRoot).toEqual({
      objectNum: 5,
      ocgsObjectNum: 6,
      ocgsCount: 2,
      listedLayerCount: 2,
      unattachedLayerCount: 0,
      defaultConfigObjectNum: 7,
      alternateConfigsObjectNum: 8,
      alternateConfigCount: 1,
    });
  });

  test("inline root duplicate invalid and unattached counts", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R 10 0 R 99 0 R 42]"
        + "/D<</BaseState/ON>>>>",
      extraObjects: LAYERS,
    }));
    expect(r.layerRoot).toEqual({
      inline: true,
      ocgsCount: 4,
      listedLayerCount: 1,
      duplicateLayerCount: 1,
      invalidLayerCount: 2,
      unattachedLayerCount: 1,
      defaultConfigInline: true,
    });
    expect(r.layers.map((l) => l.name)).toEqual(["Annotations", "Watermark"]);
  });

  test("custom keys name only and nested stream excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[10 0 R]"
        + "/Vendor<</Inner 20 0 R/Note(secret)>>>>",
      extraObjects: LAYERS + streamObj(20, "BT (vendor fake) Tj ET"),
    }));
    expect(r.layerRoot?.customKeys).toEqual(["Vendor"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor fake");
    expect(JSON.stringify(r.layerRoot)).not.toContain("secret");
  });

  test("missing root ref and absent root are undefined", () => {
    const missing = extractPdfText(makePdf({
      catalogExtra: "/OCProperties 97 0 R",
      extraObjects: LAYERS,
    }));
    expect(missing.layerRoot).toBeUndefined();
    expect(missing.warnings.join(" ")).toContain("/OCProperties 引用缺失");
    const absent = extractPdfText(makePdf({ extraObjects: LAYERS }));
    expect(absent.layerRoot).toBeUndefined();
  });

  test("missing ocgs default and configs refs warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs 99 0 R/D 98 0 R/Configs 97 0 R>>",
    }));
    expect(r.layerRoot).toEqual({
      inline: true,
      ocgsObjectNum: 99,
      listedLayerCount: 0,
      unattachedLayerCount: 0,
      alternateConfigsObjectNum: 97,
    });
    const w = r.warnings.join(" ");
    expect(w).toContain("/OCGs 引用缺失");
    expect(w).toContain("默认配置 /D 引用缺失");
    expect(w).toContain("/Configs 引用缺失");
  });

  test("inline ocg dict and alternate raw count", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OCProperties<</OCGs[<</Type/OCG/Name(Inline)>>]"
        + "/Configs[<</Name(A)>> <<>>]>>",
    }));
    expect(r.layerRoot?.ocgsCount).toBe(1);
    expect(r.layerRoot?.listedLayerCount).toBe(1);
    expect(r.layerRoot?.alternateConfigCount).toBe(2);
    expect(r.layers[0]?.name).toBe("Inline");
  });

  test("custom keys capped at 100", () => {
    const keys = Array.from({ length: 105 }, (_, i) => `/K${i} ${i}`).join("");
    const r = extractPdfText(makePdf({
      catalogExtra: `/OCProperties<</OCGs[]${keys}>>`,
    }));
    expect(r.layerRoot?.customKeys).toHaveLength(100);
    expect(r.layerRoot?.customKeys?.[0]).toBe("K0");
    expect(r.warnings.join(" "))
      .toContain("/OCProperties 未识别键超过 100 个");
  });

  test("inspect shows layer root", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-layer308-"));
    const p = join(d, "layers.pdf");
    writeFileSync(p, makePdf({
      catalogExtra: "/OCProperties 5 0 R",
      extraObjects:
        "5 0 obj<</OCGs[10 0 R 11 0 R]/D<</BaseState/ON>>"
        + "/Configs[<</Name(Print)>>]/Vendor(secret)>>endobj\n"
        + LAYERS,
    }));
    const out = await inspectPdf(p);
    expect(out).toContain("根 #5");
    expect(out).toContain("OCGs 原始 2 条，列出 2 个，未挂载 0 个");
    expect(out).toContain("OCProperties 根 #5");
    expect(out).toContain("默认配置内嵌");
    expect(out).toContain("备选配置原始 1 个");
    expect(out).toContain("未识别键：Vendor（只列名）");
    expect(out).not.toContain("secret");
  });
});
