// 第 290 批守卫：PDF MarkInfo 与 StructTreeRoot 根清单
// （假 PDF，只列不应用）。MarkInfo 全貌、根对象/类型/根
// 子项与实际元素对照、内嵌字典、未识别键只列名且嵌套流
// 排除正文、未知类型/坏形状明示、缺省、inspect 展示。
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

describe("batch290 pdf markinfo and structure root", () => {
  test("markinfo and root listed with element counts", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Marked true/UserProperties true/Suspects false>>endobj\n"
      + "10 0 obj<</Type/StructTreeRoot/K[11 0 R]"
      + "/RoleMap<</MyP/P>>/ParentTree<</Nums[]>>"
      + "/ParentTreeNextKey 3>>endobj\n"
      + "11 0 obj<</S/Document/K 12 0 R>>endobj\n"
      + "12 0 obj<</S/MyP/K 0/Pg 3 0 R>>endobj\n",
      "/MarkInfo 5 0 R/StructTreeRoot 10 0 R",
    ));
    expect(r.marked).toBe(true);
    expect(r.markInfo).toEqual({
      objectNum: 5, marked: true, userProperties: true, suspects: false,
    });
    expect(r.structureRoot).toEqual({
      objectNum: 10, type: "StructTreeRoot", rootKids: 1,
      elementCount: 2, maxDepth: 1,
      hasRoleMap: true, hasClassMap: false,
      hasParentTree: true, hasIdTree: false,
    });
    expect(r.structureParentTreeNextKey).toBe(3);
  });

  test("inline markinfo and root marked inline, marked defaults false", () => {
    const r = extractPdfText(pdf(
      "",
      "/MarkInfo<</UserProperties false>>"
      + "/StructTreeRoot<</Type/StructTreeRoot/K<</S/P/K 0>>>>",
    ));
    expect(r.markInfo).toEqual({
      inline: true, marked: false, userProperties: false,
    });
    expect(r.structureRoot).toEqual({
      inline: true, type: "StructTreeRoot", rootKids: 1,
      elementCount: 1, maxDepth: 0,
      hasRoleMap: false, hasClassMap: false,
      hasParentTree: false, hasIdTree: false,
    });
  });

  test("custom keys listed by name only, nested stream excluded", () => {
    const fake = "BT (vendor fake) Tj ET";
    const r = extractPdfText(pdf(
      "5 0 obj<</Marked true/VendorMark(secret)>>endobj\n"
      + "10 0 obj<</Type/StructTreeRoot/K 11 0 R/VendorRoot 20 0 R>>endobj\n"
      + "11 0 obj<</S/P/K 0>>endobj\n"
      + `20 0 obj<</Length ${fake.length}>>stream\n${fake}\nendstream endobj\n`,
      "/MarkInfo 5 0 R/StructTreeRoot 10 0 R",
    ));
    expect(r.markInfo?.customKeys).toEqual(["VendorMark"]);
    expect(r.structureRoot?.customKeys).toEqual(["VendorRoot"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor fake");
    expect(JSON.stringify(r.markInfo)).not.toContain("secret");
  });

  test("unknown root type kept with warning", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/WeirdRoot/K 11 0 R>>endobj\n"
      + "11 0 obj<</S/P/K 0>>endobj\n",
      "/StructTreeRoot 10 0 R",
    ));
    expect(r.structureRoot?.type).toBe("WeirdRoot");
    expect(r.warnings.join(" ")).toContain("不是 StructTreeRoot");
    expect(r.structure.length).toBe(1);
  });

  test("bad boolean flags omitted with warnings", () => {
    const r = extractPdfText(pdf(
      "",
      "/MarkInfo<</Marked maybe/UserProperties 1/Suspects true>>",
    ));
    expect(r.marked).toBeUndefined();
    expect(r.markInfo).toEqual({ inline: true, suspects: true });
    expect(r.warnings.join(" ")).toContain("/Marked 形状不合");
    expect(r.warnings.join(" ")).toContain("/UserProperties 形状不合");
  });

  test("root without kids counts zero elements", () => {
    const r = extractPdfText(pdf(
      "10 0 obj<</Type/StructTreeRoot/ClassMap<</C1<</O/Layout>>>>>>endobj\n",
      "/StructTreeRoot 10 0 R",
    ));
    expect(r.structureRoot).toEqual({
      objectNum: 10, type: "StructTreeRoot", rootKids: 0,
      elementCount: 0,
      hasRoleMap: false, hasClassMap: true,
      hasParentTree: false, hasIdTree: false,
    });
  });

  test("missing markinfo and root give undefined", () => {
    const r = extractPdfText(pdf("", ""));
    expect(r.markInfo).toBeUndefined();
    expect(r.structureRoot).toBeUndefined();
    const bad = extractPdfText(pdf(
      "", "/MarkInfo 99 0 R/StructTreeRoot 98 0 R"));
    expect(bad.markInfo).toBeUndefined();
    expect(bad.structureRoot).toBeUndefined();
    expect(bad.warnings.join(" ")).toContain("/MarkInfo 形状不合");
    expect(bad.warnings.join(" ")).toContain("/StructTreeRoot 形状不合");
  });

  test("inspect pdf shows markinfo and structure root", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch290-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      "5 0 obj<</Marked true/UserProperties true/Suspects false"
      + "/VendorMark(x)>>endobj\n"
      + "10 0 obj<</Type/StructTreeRoot/K[11 0 R]/VendorRoot(y)>>endobj\n"
      + "11 0 obj<</S/P/K 0>>endobj\n",
      "/MarkInfo 5 0 R/StructTreeRoot 10 0 R",
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("UserProperties 是");
    expect(out).toContain("Suspects 否");
    expect(out).toContain("结构树根 #10 根子项 1");
    expect(out).toContain("- MarkInfo #5：Marked 是");
    expect(out).toContain("- StructTreeRoot #10 类型 StructTreeRoot：根子项 1，元素 1 个");
    expect(out).toContain("未识别键：VendorMark（只列名）");
    expect(out).toContain("未识别键：VendorRoot（只列名）");
  });
});
