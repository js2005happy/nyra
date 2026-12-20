// 第 311 批守卫：Catalog /Perms、/Legal、/Requirements
// 根与子字典细节（假 PDF）。对象号/内嵌、原始条数对照、
// 各层未识别键只列名不列值（嵌套流排除正文），引用
// 缺失与形状不合分别明示，只列不验证不应用不满足。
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
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch311 pdf perms legal requirements detail", () => {
  test("referenced roots and subdicts listed with raw counts", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms 20 0 R/Legal 21 0 R/Requirements 22 0 R",
      extraObjects:
        "20 0 obj<</DocMDP 10 0 R>>endobj\n"
        + "10 0 obj<</Type/Sig/Filter/Adobe.PPKLite/Name(Alice)"
        + "/Reference 11 0 R>>endobj\n"
        + "11 0 obj[<</Type/SigRef/TransformMethod/DocMDP"
        + "/TransformParams<</Type/TransformParams/V/1.2/P 2>>>>"
        + "42]endobj\n"
        + "21 0 obj<</JavaScriptActions 2/Attestation(Checked)>>endobj\n"
        + "22 0 obj[23 0 R 42]endobj\n"
        + "23 0 obj<</Type/Requirement/S/EnableJavaScripts/V(1.0)"
        + "/RH 24 0 R>>endobj\n"
        + "24 0 obj[<</Type/ReqHandler/S/Acrobat>>42]endobj\n",
    }));
    expect(r.permissionsRoot).toEqual({ objectNum: 20, entryCount: 1 });
    expect(r.permissions[0]?.objectNum).toBe(10);
    expect(r.permissions[0]?.referenceObjectNum).toBe(11);
    expect(r.permissions[0]?.referenceEntryCount).toBe(2);
    expect(r.permissions[0]?.transformMethods).toEqual(["DocMDP"]);
    expect(r.legalAttestations?.objectNum).toBe(21);
    expect(r.legalAttestations?.entryCount).toBe(2);
    expect(r.requirementsRoot).toEqual({ objectNum: 22, entryCount: 2 });
    expect(r.requirements).toHaveLength(1);
    expect(r.requirements[0]?.objectNum).toBe(23);
    expect(r.requirements[0]?.handlersObjectNum).toBe(24);
    expect(r.requirements[0]?.handlerEntryCount).toBe(2);
    expect(r.requirements[0]?.handlers).toEqual(["Acrobat"]);
  });

  test("inline roots and entries marked inline", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP<</Type/Sig/Filter/Adobe.PPKLite>>>>"
        + "/Legal<</JavaScriptActions 1>>"
        + "/Requirements[<</S/EnableXFA/RH[<</S/Acrobat>>]>>]",
    }));
    expect(r.permissionsRoot).toEqual({ inline: true, entryCount: 1 });
    expect(r.permissions[0]?.inline).toBe(true);
    expect(r.legalAttestations?.inline).toBe(true);
    expect(r.legalAttestations?.entryCount).toBe(1);
    expect(r.requirementsRoot).toEqual({ entryCount: 1 });
    expect(r.requirements[0]?.inline).toBe(true);
    expect(r.requirements[0]?.handlerEntryCount).toBe(1);
  });

  test("custom keys only names and nested streams excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP 10 0 R>>"
        + "/Legal<</JavaScriptActions 1/VendorDict 30 0 R>>"
        + "/Requirements[<</S/EnableXFA/VendorStream 31 0 R"
        + "/RH[<</S/Acrobat/VendorNote(secret)>>]>>]",
      extraObjects:
        "10 0 obj<</Type/Sig/Filter/Adobe.PPKLite/VendorSig 32 0 R"
        + "/Reference[<</Type/SigRef/TransformMethod/DocMDP"
        + "/VendorRef(hidden)"
        + "/TransformParams<</Type/TransformParams/V/1.2/P 2"
        + "/VendorParams<</Nested 33 0 R>>>>>>]>>endobj\n"
        + streamObj(30, "BT (legal vendor) Tj ET")
        + streamObj(31, "BT (req vendor) Tj ET")
        + streamObj(32, "BT (sig vendor) Tj ET")
        + streamObj(33, "BT (params vendor) Tj ET"),
    }));
    expect(r.permissions[0]?.customKeys).toEqual(["VendorSig"]);
    expect(r.permissions[0]?.referenceCustomKeys).toEqual(["VendorRef"]);
    expect(r.permissions[0]?.transformParamsCustomKeys)
      .toEqual(["VendorParams"]);
    expect(r.legalAttestations?.customKeys).toEqual(["VendorDict"]);
    expect(r.requirements[0]?.customKeys).toEqual(["VendorStream"]);
    expect(r.requirements[0]?.handlerCustomKeys).toEqual(["VendorNote"]);
    expect(JSON.stringify(r.permissions)).not.toContain("hidden");
    expect(JSON.stringify(r.requirements)).not.toContain("secret");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor");
  });

  test("missing references distinguished from bad shapes", () => {
    const missing = extractPdfText(makePdf({
      catalogExtra: "/Perms 90 0 R/Legal 91 0 R/Requirements 92 0 R",
    }));
    expect(missing.permissionsRoot).toBeUndefined();
    expect(missing.legalAttestations).toBeUndefined();
    expect(missing.requirementsRoot).toBeUndefined();
    expect(missing.warnings.some((w) => w.includes("/Perms 引用缺失")))
      .toBe(true);
    expect(missing.warnings.some((w) => w.includes("/Legal 引用缺失")))
      .toBe(true);
    expect(missing.warnings.some(
      (w) => w.includes("/Requirements 引用缺失"))).toBe(true);
    const bad = extractPdfText(makePdf({
      catalogExtra: "/Perms 42/Legal 42/Requirements 42",
    }));
    expect(bad.warnings.some((w) => w.includes("/Perms 形状不合")))
      .toBe(true);
    expect(bad.warnings.some((w) => w.includes("/Legal 形状不合")))
      .toBe(true);
    expect(bad.warnings.some(
      (w) => w.includes("/Requirements 不是数组"))).toBe(true);
  });

  test("subdict missing references distinguished", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP 10 0 R>>"
        + "/Requirements[<</S/EnableXFA/RH 93 0 R>>]",
      extraObjects:
        "10 0 obj<</Type/Sig/Reference 94 0 R>>endobj\n",
    }));
    expect(r.permissions[0]?.referenceEntryCount).toBeUndefined();
    expect(r.warnings.some(
      (w) => w.includes("/Reference 引用缺失"))).toBe(true);
    expect(r.requirements[0]?.handlerEntryCount).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/RH 引用缺失"))).toBe(true);
    const bad = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP<</Reference 42>>>>"
        + "/Requirements[<</S/EnableXFA/RH 42>>]",
    }));
    expect(bad.warnings.some(
      (w) => w.includes("/Reference 不是数组"))).toBe(true);
    expect(bad.warnings.some((w) => w.includes("/RH 不是数组")))
      .toBe(true);
  });

  test("absent roots default and empty roots counted", () => {
    const none = extractPdfText(makePdf());
    expect(none.permissionsRoot).toBeUndefined();
    expect(none.requirementsRoot).toBeUndefined();
    expect(none.permissions).toEqual([]);
    expect(none.requirements).toEqual([]);
    const empty = extractPdfText(makePdf({
      catalogExtra: "/Perms<<>>/Legal<<>>/Requirements[]",
    }));
    expect(empty.permissionsRoot).toEqual({ inline: true, entryCount: 0 });
    expect(empty.legalAttestations?.entryCount).toBe(0);
    expect(empty.requirementsRoot).toEqual({ entryCount: 0 });
  });

  test("custom keys capped at 100", () => {
    const many = Array.from({ length: 105 }, (_, i) => `/K${i} ${i}`)
      .join("");
    const r = extractPdfText(makePdf({
      catalogExtra: `/Legal<</JavaScriptActions 1${many}>>`,
    }));
    expect(r.legalAttestations?.customKeys).toHaveLength(100);
    expect(r.legalAttestations?.entryCount).toBe(106);
    expect(r.warnings.some((w) => w.includes("未识别键超过 100")))
      .toBe(true);
  });

  test("inspect shows roots and detail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch311-"));
    const file = join(dir, "rights.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/Perms 20 0 R/Legal 21 0 R/Requirements 22 0 R",
      extraObjects:
        "20 0 obj<</DocMDP 10 0 R>>endobj\n"
        + "10 0 obj<</Type/Sig/Filter/Adobe.PPKLite/Name(Alice)"
        + "/VendorSig(hidden)"
        + "/Reference[<</Type/SigRef/TransformMethod/DocMDP"
        + "/TransformParams<</Type/TransformParams/V/1.2/P 2>>>>]>>endobj\n"
        + "21 0 obj<</JavaScriptActions 2/VendorLegal 7>>endobj\n"
        + "22 0 obj[<</S/EnableJavaScripts/V(1.0)"
        + "/RH[<</S/Acrobat>>]/VendorReq 1>>]endobj\n",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("权限签名根 #20：原始 1 项");
    expect(out).toContain("Reference 原始 1 条");
    expect(out).toContain("未识别键：VendorSig（只列名）");
    expect(out).toContain("法律声明 #21（原始 2 键）");
    expect(out).toContain("未识别键：VendorLegal（只列名）");
    expect(out).toContain("阅读器要求根 #22：原始 1 条");
    expect(out).toContain("RH 原始 1 条");
    expect(out).toContain("未识别键：VendorReq（只列名）");
    expect(out).not.toContain("hidden");
  });
});
