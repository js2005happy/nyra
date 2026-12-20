// 第 217 批守卫：PDF AcroForm 表单字段提取（假 PDF，只读）。
// /Fields 递归拼全名、/FT//V//DV//Ff 继承、只列终端字段，
// Widget /P 换算页；XFA/缺失/成环/非数组明示，不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

/** 两页，catalogExtra 注入 /AcroForm，extra 放字段等对象。 */
function formPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch217 pdf form fields", () => {
  test("terminal fields with full names, inherited type and widget pages", () => {
    const r = extractPdfText(formPdf("/AcroForm 10 0 R",
      "10 0 obj<</Fields[11 0 R 12 0 R]>>endobj\n"
      + "11 0 obj<</T(person)/FT/Tx/Kids[13 0 R 14 0 R]>>endobj\n"
      + "13 0 obj<</T(name)/V(Alice)/TU(Full name)/Ff 2/Kids[15 0 R]>>endobj\n"
      + "14 0 obj<</T(city)/V(Paris)/DV(London)>>endobj\n"
      + "15 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]/P 4 0 R>>endobj\n"
      + "12 0 obj<</T(agree)/FT/Btn/V/Yes/Ff 1>>endobj\n"));
    expect(r.formFields).toEqual([
      { name: "person.name", type: "Tx", value: "Alice", tooltip: "Full name", required: true, pages: [2] },
      { name: "person.city", type: "Tx", value: "Paris", defaultValue: "London" },
      { name: "agree", type: "Btn", value: "Yes", readOnly: true },
    ]);
  });

  test("choice options, array value and merged widget field page", () => {
    const r = extractPdfText(formPdf("/AcroForm<</Fields[11 0 R 12 0 R]>>",
      "11 0 obj<</T(color)/FT/Ch/V[(red)(blue)]/Opt[[(r)(Red)][(g)(Green)](plain)]>>endobj\n"
      + "12 0 obj<</T(sig)/FT/Sig/Subtype/Widget/P 3 0 R/Rect[0 0 9 9]>>endobj\n"));
    expect(r.formFields).toEqual([
      { name: "color", type: "Ch", value: "red, blue", options: ["Red", "Green", "plain"] },
      { name: "sig", type: "Sig", pages: [1] },
    ]);
  });

  test("no acroform is empty without warning, xfa is explicit", () => {
    const plain = extractPdfText(formPdf("", ""));
    expect(plain.formFields).toEqual([]);
    expect(plain.warnings.some((w) => w.includes("表单"))).toBe(false);
    const xfa = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>",
      "20 0 obj<</Length 4>>stream\n<x/>\nendstream endobj\n"));
    expect(xfa.formFields).toEqual([]);
    expect(xfa.warnings.some((w) => w.includes("XFA"))).toBe(true);
  });

  test("missing, duplicate and non-array fields are explicit, rest still read", () => {
    const r = extractPdfText(formPdf("/AcroForm<</Fields[11 0 R 99 0 R 11 0 R]>>",
      "11 0 obj<</T(a)/FT/Tx/V(1)>>endobj\n"));
    expect(r.formFields).toEqual([{ name: "a", type: "Tx", value: "1" }]);
    expect(r.warnings.some((w) => w.includes("表单字段对象 99 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("表单字段对象 11 重复"))).toBe(true);
    const bad = extractPdfText(formPdf("/AcroForm<</Fields 11 0 R>>",
      "11 0 obj<</T(a)/FT/Tx>>endobj\n"));
    expect(bad.formFields).toEqual([]);
    expect(bad.warnings.some((w) => w.includes("/Fields 不是数组"))).toBe(true);
  });

  test("missing type is Unknown and unnamed field is explicit", () => {
    const r = extractPdfText(formPdf("/AcroForm<</Fields[11 0 R 12 0 R]>>",
      "11 0 obj<</T(mystery)/V(?)>>endobj\n"
      + "12 0 obj<</FT/Tx/V(orphan)>>endobj\n"));
    expect(r.formFields).toEqual([
      { name: "mystery", type: "Unknown", value: "?" },
      { name: "", type: "Tx", value: "orphan" },
    ]);
    expect(r.warnings.some((w) => w.includes("无 /T 字段名"))).toBe(true);
  });

  test("long value is truncated with explicit warning", () => {
    const long = "y".repeat(2500);
    const r = extractPdfText(formPdf("/AcroForm<</Fields[11 0 R]>>",
      `11 0 obj<</T(note)/FT/Tx/V(${long})>>endobj\n`));
    expect(r.formFields[0]?.value?.length).toBe(2000);
    expect(r.warnings.some((w) => w.includes("表单字段文本超过 2000 字已截断"))).toBe(true);
  });

  test("inspect pdf shows form field count and section", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-form-"));
    const p = join(d, "application.pdf");
    writeFileSync(p, formPdf("/AcroForm<</Fields[11 0 R]>>",
      "11 0 obj<</T(name)/FT/Tx/V(Alice)/Ff 2/Kids[15 0 R]>>endobj\n"
      + "15 0 obj<</Subtype/Widget/P 3 0 R/Rect[0 0 9 9]>>endobj\n"));
    const out = await inspectPdf(p);
    expect(out).toContain("表单字段：1 个");
    expect(out).toContain("## 表单字段");
    expect(out).toContain("- name [Tx] = Alice（必填）（第 1 页）");
  });
});
