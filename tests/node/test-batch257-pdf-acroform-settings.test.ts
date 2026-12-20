// 第 257 批守卫：AcroForm 文档级设置与字段外观/约束（假 PDF）。
// NeedAppearances/DA/Q/CO/DR 只列不应用；字段 DA/Q 祖先与
// AcroForm 继承，MaxLen/TM 与类型标志解码，坏形状明示不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(objects: string, catalogExtra = "/AcroForm 5 0 R"): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
    + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

const FIELDS =
  "6 0 obj<</T(total)/FT/Tx/V(42)/Ff 8392705/MaxLen 10/TM(total_export)"
  + "/DA(/Cour 10 Tf 0 g)/Q 2>>endobj\n"
  + "7 0 obj<</T(agree)/FT/Btn/Ff 49152>>endobj\n"
  + "8 0 obj<</T(city)/FT/Ch/Ff 3014656/Opt[(a)(b)]>>endobj\n"
  + "9 0 obj<</T(note)/FT/Tx>>endobj\n"
  + "10 0 obj<</T(group)/FT/Tx/DA(/Helv 9 Tf 1 0 0 rg)/Q 1/Kids[11 0 R]>>endobj\n"
  + "11 0 obj<</T(child)/V(x)>>endobj\n";

describe("batch257 pdf acroform settings", () => {
  test("document settings and calculation order listed", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R 7 0 R 8 0 R 9 0 R 10 0 R]"
      + "/NeedAppearances true/DA(/Helv 12 Tf 0 g)/Q 0"
      + "/CO[11 0 R 6 0 R 99 0 R]"
      + "/DR<</Font<</Helv 20 0 R/Cour 21 0 R>>>>/Foo(bar)>>endobj\n"
      + FIELDS,
    ));
    expect(r.acroForm).toEqual({
      objectNum: 5,
      fieldsCount: 5,
      needAppearances: true,
      defaultAppearance: "/Helv 12 Tf 0 g",
      quadding: 0,
      calculationOrder: ["group.child", "total"],
      calculationOrderCount: 3,
      defaultResourcesInline: true,
      defaultResourceCategories: [{ category: "Font", count: 2 }],
      defaultResourceFonts: ["Helv", "Cour"],
      customKeys: ["Foo"],
    });
    expect(r.warnings.join(" ")).toContain("/CO 有条目定位不到");
    expect(JSON.stringify(r.acroForm)).not.toContain("bar");
  });

  test("field appearance constraints and flags decoded", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R 7 0 R 8 0 R]>>endobj\n" + FIELDS,
    ));
    const total = r.formFields.find((f) => f.name === "total");
    expect(total?.readOnly).toBe(true);
    expect(total?.flags).toEqual(["multiline", "comb"]);
    expect(total?.maxLen).toBe(10);
    expect(total?.mappingName).toBe("total_export");
    expect(total?.defaultAppearance).toBe("/Cour 10 Tf 0 g");
    expect(total?.quadding).toBe(2);
    expect(r.formFields.find((f) => f.name === "agree")?.flags)
      .toEqual(["noToggleToOff", "radio"]);
    expect(r.formFields.find((f) => f.name === "city")?.flags)
      .toEqual(["combo", "edit", "sort", "multiSelect"]);
  });

  test("appearance inherits from parent then acroform", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[9 0 R 10 0 R]/DA(/Helv 12 Tf 0 g)/Q 0>>endobj\n"
      + FIELDS,
    ));
    const child = r.formFields.find((f) => f.name === "group.child");
    expect(child?.defaultAppearance).toBe("/Helv 9 Tf 1 0 0 rg");
    expect(child?.quadding).toBe(1);
    const note = r.formFields.find((f) => f.name === "note");
    expect(note?.defaultAppearance).toBe("/Helv 12 Tf 0 g");
    expect(note?.quadding).toBe(0);
  });

  test("bad document shapes warned and omitted", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[9 0 R]/NeedAppearances maybe/DA 42/Q 7"
      + "/CO 6/DR<</XObject<<>>>>>>endobj\n" + FIELDS,
    ));
    expect(r.acroForm?.needAppearances).toBeUndefined();
    expect(r.acroForm?.defaultAppearance).toBeUndefined();
    expect(r.acroForm?.quadding).toBeUndefined();
    expect(r.acroForm?.calculationOrder).toBeUndefined();
    expect(r.acroForm?.defaultResourceFonts).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("NeedAppearances 不是布尔");
    expect(w).toContain("/DA 不是字符串");
    expect(w).toContain("/Q 不是 0/1/2");
    expect(w).toContain("/CO 不是数组");
    expect(w).toContain("/DR 无字体字典");
    const note = r.formFields.find((f) => f.name === "note");
    expect(note?.defaultAppearance).toBeUndefined();
    expect(note?.quadding).toBeUndefined();
  });

  test("bad field shapes warned and omitted", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R]>>endobj\n"
      + "6 0 obj<</T(bad)/FT/Tx/DA 42/Q 9/MaxLen -3>>endobj\n",
    ));
    const bad = r.formFields[0];
    expect(bad?.defaultAppearance).toBeUndefined();
    expect(bad?.quadding).toBeUndefined();
    expect(bad?.maxLen).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("bad /DA 不是字符串");
    expect(w).toContain("bad /Q 不是 0/1/2");
    expect(w).toContain("bad /MaxLen 不是正整数");
  });

  test("settings kept when fields missing", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</NeedAppearances false/DA(/Helv 12 Tf 0 g)>>endobj\n",
    ));
    expect(r.formFields).toEqual([]);
    expect(r.acroForm?.needAppearances).toBe(false);
    expect(r.acroForm?.defaultAppearance).toBe("/Helv 12 Tf 0 g");
  });

  test("no acroform means no settings", () => {
    const r = extractPdfText(pdf("", ""));
    expect(r.acroForm).toBeUndefined();
    expect(r.formFields).toEqual([]);
  });

  test("inspect shows settings and field constraints", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-acro-"));
    const p = join(d, "form.pdf");
    writeFileSync(p, pdf(
      "5 0 obj<</Fields[6 0 R]/NeedAppearances true"
      + "/CO[6 0 R]/DR<</Font<</Helv 20 0 R>>>>>>endobj\n" + FIELDS,
    ));
    const out = await inspectPdf(p);
    expect(out).toContain("NeedAppearances 是");
    expect(out).toContain("计算顺序 total");
    expect(out).toContain("默认资源字体 Helv");
    expect(out).toContain("multiline、comb");
    expect(out).toContain("最多 10 字");
    expect(out).toContain("导出名 total_export");
  });
});
