// 第 307 批守卫：AcroForm 文档级设置细节只读列明
// （假 PDF）。对象号/内嵌、/Fields 对象与顶层计数、
// /SigFlags 解码、/XFA 形态、/CO 原始条数、/DR 类别
// 计数与未识别键、未识别键嵌套流不冒充正文，只列不应用。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string, dict = ""): string {
  return `${num} 0 obj<<${dict}/Length ${content.length}>>stream\n`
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

const FIELD = "6 0 obj<</T(total)/FT/Tx/V(42)>>endobj\n";

describe("batch307 pdf acroform settings detail", () => {
  test("referenced acroform fields sigflags and co count", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm 5 0 R",
      extraObjects:
        "5 0 obj<</Fields 7 0 R/SigFlags 3/CO[6 0 R 99 0 R]>>endobj\n"
        + "7 0 obj[6 0 R]endobj\n" + FIELD,
    }));
    expect(r.acroForm).toEqual({
      objectNum: 5,
      fieldsObjectNum: 7,
      fieldsCount: 1,
      sigFlags: 3,
      sigFlagsDecoded: ["containsSignatures", "appendOnly"],
      calculationOrder: ["total"],
      calculationOrderCount: 2,
    });
    expect(r.acroFormSigFlags).toBe(3);
  });

  test("inline acroform and default resource categories", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[6 0 R]"
        + "/DR<</Font<</Helv 20 0 R>>/XObject<</Im1 21 0 R/Im2 22 0 R>>"
        + "/ProcSet[/PDF/Text]/VendorRes<</Note(secret)>>>>>>",
      extraObjects: FIELD,
    }));
    expect(r.acroForm?.inline).toBe(true);
    expect(r.acroForm?.fieldsCount).toBe(1);
    expect(r.acroForm?.defaultResourcesInline).toBe(true);
    expect(r.acroForm?.defaultResourceCategories).toEqual([
      { category: "Font", count: 1 },
      { category: "XObject", count: 2 },
      { category: "ProcSet", count: 2 },
    ]);
    expect(r.acroForm?.defaultResourceCustomKeys).toEqual(["VendorRes"]);
    expect(r.acroForm?.defaultResourceFonts).toEqual(["Helv"]);
    expect(JSON.stringify(r.acroForm)).not.toContain("secret");
  });

  test("referenced dr object and category bad shape warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[]/DR 8 0 R>>",
      extraObjects: "8 0 obj<</Font<</Helv 20 0 R>>/Pattern 42>>endobj\n",
    }));
    expect(r.acroForm?.defaultResourcesObjectNum).toBe(8);
    expect(r.acroForm?.defaultResourceCategories).toEqual([
      { category: "Font", count: 1 },
    ]);
    expect(r.warnings.join(" ")).toContain("/DR /Pattern 不是字典或数组");
  });

  test("xfa array form and entry count", () => {
    const xdp = "<xdp><datasets><data><a>1</a></data></datasets></xdp>";
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[]/XFA[(datasets) 9 0 R]>>",
      extraObjects: streamObj(9, xdp),
    }));
    expect(r.acroForm?.xfaForm).toBe("array");
    expect(r.acroForm?.xfaEntryCount).toBe(2);
    expect(r.acroForm?.xfaObjectNum).toBeUndefined();
  });

  test("xfa single stream form and object number", () => {
    const xdp = "<xdp><datasets><data><a>1</a></data></datasets></xdp>";
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[]/XFA 9 0 R>>",
      extraObjects: streamObj(9, xdp),
    }));
    expect(r.acroForm?.xfaForm).toBe("stream");
    expect(r.acroForm?.xfaObjectNum).toBe(9);
    expect(r.acroForm?.xfaEntryCount).toBeUndefined();
  });

  test("custom keys name only and nested stream excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[]/Vendor<</Inner 20 0 R"
        + "/Note(secret)>>>>",
      extraObjects: streamObj(20, "BT (vendor fake) Tj ET"),
    }));
    expect(r.acroForm?.customKeys).toEqual(["Vendor"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor fake");
    expect(JSON.stringify(r.acroForm)).not.toContain("secret");
  });

  test("bad shapes and missing refs warned not guessed", () => {
    const bad = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields 99 0 R/SigFlags 7/DR 98 0 R"
        + "/XFA 42>>",
    }));
    expect(bad.acroForm?.fieldsObjectNum).toBe(99);
    expect(bad.acroForm?.fieldsCount).toBeUndefined();
    expect(bad.acroForm?.sigFlags).toBe(7);
    expect(bad.acroForm?.sigFlagsDecoded)
      .toEqual(["containsSignatures", "appendOnly"]);
    expect(bad.acroForm?.xfaForm).toBeUndefined();
    const w = bad.warnings.join(" ");
    expect(w).toContain("/Fields 引用缺失");
    expect(w).toContain("/SigFlags 含未知位 4");
    expect(w).toContain("/DR 引用缺失");
    expect(w).toContain("/XFA 不是单流引用或包数组");
    const missing = extractPdfText(makePdf({
      catalogExtra: "/AcroForm 97 0 R",
    }));
    expect(missing.acroForm).toBeUndefined();
    expect(missing.warnings.join(" ")).toContain("/AcroForm 引用缺失");
    const badFlags = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[]/SigFlags(one)>>",
    }));
    expect(badFlags.acroForm?.sigFlags).toBeUndefined();
    expect(badFlags.warnings.join(" ")).toContain("/SigFlags 不是整数");
  });

  test("inspect shows acroform detail", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-acro307-"));
    const p = join(d, "form.pdf");
    writeFileSync(p, makePdf({
      catalogExtra: "/AcroForm 5 0 R",
      extraObjects:
        "5 0 obj<</Fields[6 0 R]/SigFlags 3/CO[6 0 R]"
        + "/DR<</Font<</Helv 20 0 R>>/XObject<</Im1 21 0 R>>>>>>endobj\n"
        + FIELD,
    }));
    const out = await inspectPdf(p);
    expect(out).toContain("AcroForm 设置");
    expect(out).toContain("对象 5");
    expect(out).toContain("顶层字段 1 个");
    expect(out).toContain("SigFlags 3（containsSignatures、appendOnly）");
    expect(out).toContain("计算顺序原始 1 条");
    expect(out).toContain("默认资源类别 Font 1、XObject 1");
  });
});
