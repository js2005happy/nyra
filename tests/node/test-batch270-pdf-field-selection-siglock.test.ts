// 第 270 批守卫：字段选中项与签名字段锁定/种子值（假 PDF）。
// /I /TI /Lock /SV 只列不应用不锁定不签名，坏形状明示不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(objects: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R/AcroForm 5 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
    + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
    + objects
    + "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
}

describe("batch270 pdf field selection and signature lock", () => {
  test("choice selection indices and top index listed", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R 7 0 R]>>endobj\n"
      + "6 0 obj<</T(city)/FT/Ch/Opt[(a)(b)(c)]/I[0 2]/TI 1>>endobj\n"
      + "7 0 obj<</T(one)/FT/Ch/Opt[(a)(b)]/I 1>>endobj\n",
    ));
    expect(r.formFields[0]?.selectedIndices).toEqual([0, 2]);
    expect(r.formFields[0]?.topIndex).toBe(1);
    expect(r.formFields[1]?.selectedIndices).toEqual([1]);
    expect(r.formFields[1]?.topIndex).toBeUndefined();
  });

  test("signature lock include fields listed", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R]>>endobj\n"
      + "6 0 obj<</T(sig)/FT/Sig/Lock<</Type/SigFieldLock/Action/Include"
      + "/Fields[(total)(name)]/Foo(secret)>>>>endobj\n",
    ));
    expect(r.formFields[0]?.signatureLock).toEqual({
      type: "SigFieldLock",
      action: "Include",
      fields: ["total", "name"],
      customKeys: ["Foo"],
    });
    expect(JSON.stringify(r.formFields)).not.toContain("secret");
  });

  test("seed value listed without applying", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R]>>endobj\n"
      + "6 0 obj<</T(sig)/FT/Sig/SV<</Type/SV/Filter/Adobe.PPKLite"
      + "/SubFilter/adbe.pkcs7.detached/DigestMethod[/SHA256/SHA384]"
      + "/Reasons[(approved)(reviewed)]/MDP<</P 2>>/Ff 7/Bar(x)>>>>endobj\n",
    ));
    expect(r.formFields[0]?.seedValue).toEqual({
      type: "SV",
      filter: "Adobe.PPKLite",
      subFilter: "adbe.pkcs7.detached",
      digestMethods: ["SHA256", "SHA384"],
      reasons: ["approved", "reviewed"],
      mdpPermission: 2,
      flags: 7,
      customKeys: ["Bar"],
    });
  });

  test("single digest method and lock all", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R]>>endobj\n"
      + "6 0 obj<</T(sig)/FT/Sig/Lock 8 0 R/SV<</DigestMethod/SHA1>>>>endobj\n"
      + "8 0 obj<</Action/All>>endobj\n",
    ));
    expect(r.formFields[0]?.signatureLock).toEqual({ action: "All" });
    expect(r.formFields[0]?.seedValue?.digestMethods).toEqual(["SHA1"]);
  });

  test("unknown lock action kept with warning", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R]>>endobj\n"
      + "6 0 obj<</T(sig)/FT/Sig/Lock<</Action/Freeze>>>>endobj\n",
    ));
    expect(r.formFields[0]?.signatureLock?.action).toBe("Freeze");
    expect(r.warnings.join(" ")).toContain("/Lock /Action Freeze 未知");
  });

  test("bad selection shapes warned and skipped", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R]>>endobj\n"
      + "6 0 obj<</T(city)/FT/Ch/I[0 -1 (x) 1.5]/TI -2>>endobj\n",
    ));
    expect(r.formFields[0]?.selectedIndices).toEqual([0]);
    expect(r.formFields[0]?.topIndex).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/I 有条目不是非负整数");
    expect(w).toContain("/TI 不是非负整数");
  });

  test("bad lock and seed shapes warned and omitted", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[6 0 R 7 0 R]>>endobj\n"
      + "6 0 obj<</T(a)/FT/Sig/Lock 42/SV (nope)>>endobj\n"
      + "7 0 obj<</T(b)/FT/Sig/Lock<</Action 3/Fields (total)>>"
      + "/SV<</Filter 9/DigestMethod[42]/Reasons (ok)/MDP<</P (x)>>/Ff 1.5>>>>endobj\n",
    ));
    expect(r.formFields[0]?.signatureLock).toBeUndefined();
    expect(r.formFields[0]?.seedValue).toBeUndefined();
    expect(r.formFields[1]?.signatureLock).toEqual({});
    expect(r.formFields[1]?.seedValue).toEqual({});
    const w = r.warnings.join(" ");
    expect(w).toContain("/Lock 不是字典");
    expect(w).toContain("/SV 不是字典");
    expect(w).toContain("/Lock /Action 不是名字");
    expect(w).toContain("/Lock /Fields 不是数组");
    expect(w).toContain("/SV /Filter 不是名字");
    expect(w).toContain("/SV /DigestMethod 有条目不是名字");
    expect(w).toContain("/SV /Reasons 不是数组");
    expect(w).toContain("/SV /MDP /P 不是整数");
    expect(w).toContain("/SV /Ff 不是整数");
  });

  test("inspect shows selection lock and seed", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-siglock-"));
    const p = join(d, "form.pdf");
    writeFileSync(p, pdf(
      "5 0 obj<</Fields[6 0 R 7 0 R]>>endobj\n"
      + "6 0 obj<</T(city)/FT/Ch/Opt[(a)(b)]/I[1]/TI 0>>endobj\n"
      + "7 0 obj<</T(sig)/FT/Sig/Lock<</Action/Exclude/Fields[(note)]>>"
      + "/SV<</Filter/Adobe.PPKLite/DigestMethod/SHA256"
      + "/Reasons[(approved)]/MDP<</P 1>>>>>>endobj\n",
    ));
    const out = await inspectPdf(p);
    expect(out).toContain("选中项 1");
    expect(out).toContain("首项 0");
    expect(out).toContain("签名锁定 Exclude：note");
    expect(out).toContain("种子值 Adobe.PPKLite");
    expect(out).toContain("摘要 SHA256");
    expect(out).toContain("MDP级别 1");
  });
});
