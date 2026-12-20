// 第 291 批守卫：PDF StructElem 细节与 MCR/OBJR 未识别键
// （假 PDF，只列不应用）。/Type//P 父链对照/Phoneme/
// PhoneticAlphabet//AF 计数与嵌套流排除、MCR /Stm//StmOwn、
// 未识别键只列名、坏形状明示、inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

function pdf(objects: string, catalogExtra: string): Buffer {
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

const ROOT = "/StructTreeRoot 10 0 R";

describe("batch291 pdf structure element details", () => {
  test("element type, parent, phoneme and AF count listed", () => {
    const fake = "BT (af fake) Tj ET";
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</Type/StructElem/S/Document/P 10 0 R/K 12 0 R>>endobj\n"
      + "12 0 obj<</Type/StructElem/S/P/P 11 0 R/Phoneme(hello)"
      + "/PhoneticAlphabet/ipa/AF[20 0 R 21 0 R]/K 0>>endobj\n"
      + "20 0 obj<</Type/Filespec/F(a.txt)/EF<</F 22 0 R>>>>endobj\n"
      + "21 0 obj<</Type/Filespec/F(b.txt)>>endobj\n"
      + `22 0 obj<</Length ${fake.length}>>stream\n${fake}\nendstream endobj\n`,
      ROOT,
    ));
    expect(r.structure[0]).toMatchObject({
      type: "Document", elementType: "StructElem", parentObjectNum: 10,
    });
    expect(r.structure[1]).toMatchObject({
      type: "P", elementType: "StructElem", parentObjectNum: 11,
      phoneme: "hello", phoneticAlphabet: "ipa", associatedFiles: 2,
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("af fake");
    expect(r.warnings.join(" ")).not.toContain("不一致");
  });

  test("parent mismatch and missing parent warned, kept as declared", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/Document/P 99 0 R/K 12 0 R>>endobj\n"
      + "12 0 obj<</S/P/P 10 0 R/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.parentObjectNum).toBe(99);
    expect(r.structure[1]?.parentObjectNum).toBe(10);
    expect(r.warnings.join(" ")).toContain("/P 指向对象 99 不存在");
    expect(r.warnings.join(" ")).toContain("与实际树父 11 不一致");
  });

  test("unknown element type kept with warning, bad shapes omitted", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K[11 0 R 12 0 R]>>endobj\n"
      + "11 0 obj<</Type/WeirdElem/S/P/P(notref)/Phoneme 3/K 0>>endobj\n"
      + "12 0 obj<</Type 3/S/P/AF 5/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.elementType).toBe("WeirdElem");
    expect(r.structure[0]?.parentObjectNum).toBeUndefined();
    expect(r.structure[0]?.phoneme).toBeUndefined();
    expect(r.structure[1]?.elementType).toBeUndefined();
    expect(r.structure[1]?.associatedFiles).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("不是 StructElem");
    expect(w).toContain("/P 形状不合");
    expect(w).toContain("/Phoneme 形状不合");
    expect(w).toContain("/AF 形状不合");
  });

  test("custom keys listed by name only, nested stream excluded", () => {
    const fake = "BT (vendor fake) Tj ET";
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/VendorElem(secret)/VendorStream 20 0 R/K 0>>endobj\n"
      + `20 0 obj<</Length ${fake.length}>>stream\n${fake}\nendstream endobj\n`,
      ROOT,
    ));
    expect(r.structure[0]?.customKeys).toEqual(["VendorElem", "VendorStream"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor fake");
    expect(JSON.stringify(r.structure)).not.toContain("secret");
  });

  test("single AF dict counts one, missing AF ref warned", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K[11 0 R 12 0 R]>>endobj\n"
      + "11 0 obj<</S/P/AF<</Type/Filespec/F(a.txt)>>/K 0>>endobj\n"
      + "12 0 obj<</S/P/AF 98 0 R/K 0>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.associatedFiles).toBe(1);
    expect(r.structure[1]?.associatedFiles).toBeUndefined();
    expect(r.warnings.join(" ")).toContain("/AF 形状不合或引用缺失");
  });

  test("mcr stream and owner listed with custom keys", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/Pg 3 0 R/K<</Type/MCR/MCID 2/Pg 3 0 R"
      + "/Stm 4 0 R/StmOwn 3 0 R/VendorMcr(x)>>>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.markedContent).toEqual([{
      id: 2, page: 1, streamObjectNum: 4, streamOwnerObjectNum: 3,
      customKeys: ["VendorMcr"],
    }]);
  });

  test("objr custom keys listed, bad mcr stream refs omitted", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/K[<</Type/MCR/MCID 1/Stm(no)/StmOwn 2>>"
      + "<</Type/OBJR/Obj 30 0 R/VendorObjr(y)>>]>>endobj\n"
      + "30 0 obj<</Type/Annot/Subtype/Link>>endobj\n",
      ROOT,
    ));
    expect(r.structure[0]?.markedContent).toEqual([{ id: 1 }]);
    expect(r.structure[0]?.objectRefs).toEqual([
      { objectNum: 30, customKeys: ["VendorObjr"] },
    ]);
    const w = r.warnings.join(" ");
    expect(w).toContain("MCR /Stm 形状不合");
    expect(w).toContain("MCR /StmOwn 形状不合");
  });

  test("inspect pdf shows element details", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch291-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</Type/StructElem/S/P/P 10 0 R/Phoneme(hello)"
      + "/AF[<</Type/Filespec/F(a.txt)>>]/VendorElem(z)"
      + "/K<</Type/MCR/MCID 0/Stm 4 0 R>>>>endobj\n",
      ROOT,
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("父 #10");
    expect(out).toContain("发音：hello");
    expect(out).toContain("关联文件 1 个");
    expect(out).toContain("未识别键：VendorElem（只列名）");
    expect(out).toContain("MCID：0（流 #4）");
  });
});
