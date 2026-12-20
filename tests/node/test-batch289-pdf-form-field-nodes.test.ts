// 第 289 批守卫：AcroForm 字段树节点清单（假 PDF，只列不填表）。
// 先序中间+终端节点、深度/对象号/父对象/有效类型继承、
// Widget 计数与页、内嵌节点、未识别键只列名且嵌套流排除
// 正文、/Parent 不一致/坏形状明示、inspect 展示。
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

describe("batch289 pdf form field nodes", () => {
  test("nested tree listed pre-order with inherited type", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[10 0 R]>>endobj\n"
      + "10 0 obj<</T(group)/FT/Tx/Kids[11 0 R 12 0 R]>>endobj\n"
      + "11 0 obj<</T(child)/Parent 10 0 R/V(x)>>endobj\n"
      + "12 0 obj<</T(other)/Parent 10 0 R/FT/Ch>>endobj\n",
    ));
    expect(r.formFieldNodes).toEqual([
      {
        name: "group", partialName: "group", depth: 0, objectNum: 10,
        type: "Tx", terminal: false, kidsCount: 2, subfieldCount: 2,
        widgetCount: 0,
      },
      {
        name: "group.child", partialName: "child", depth: 1,
        objectNum: 11, parentObjectNum: 10, type: "Tx",
        typeInherited: true, terminal: true, kidsCount: 0,
        subfieldCount: 0, widgetCount: 0,
      },
      {
        name: "group.other", partialName: "other", depth: 1,
        objectNum: 12, parentObjectNum: 10, type: "Ch",
        terminal: true, kidsCount: 0, subfieldCount: 0, widgetCount: 0,
      },
    ]);
    expect(r.formFields.map((f) => f.name))
      .toEqual(["group.child", "group.other"]);
  });

  test("widget kids counted with pages, merged widget marked", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[10 0 R 13 0 R]>>endobj\n"
      + "10 0 obj<</T(name)/FT/Tx/Kids[11 0 R 12 0 R]>>endobj\n"
      + "11 0 obj<</Subtype/Widget/Rect[0 0 10 10]/P 3 0 R/Parent 10 0 R>>endobj\n"
      + "12 0 obj<</Subtype/Widget/Rect[0 20 10 30]/P 3 0 R/Parent 10 0 R>>endobj\n"
      + "13 0 obj<</T(agree)/FT/Btn/Subtype/Widget/Rect[0 0 5 5]/P 3 0 R>>endobj\n",
    ));
    expect(r.formFieldNodes[0]).toEqual({
      name: "name", partialName: "name", depth: 0, objectNum: 10,
      type: "Tx", terminal: true, kidsCount: 2, subfieldCount: 0,
      widgetCount: 2, pages: [1],
    });
    expect(r.formFieldNodes[1]?.widget).toBe(true);
    expect(r.formFieldNodes[1]?.pages).toEqual([1]);
  });

  test("inline field node marked inline", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[<</T(inline)/FT/Tx/V(v)>>]>>endobj\n",
    ));
    expect(r.formFieldNodes).toEqual([{
      name: "inline", partialName: "inline", depth: 0, inline: true,
      type: "Tx", terminal: true, kidsCount: 0, subfieldCount: 0,
      widgetCount: 0,
    }]);
  });

  test("custom keys by name only, nested stream excluded", () => {
    const secret = "BT (vendor secret) Tj ET";
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[10 0 R]>>endobj\n"
      + "10 0 obj<</T(name)/FT/Tx/VendorData(secret-value)"
      + "/VendorStream 30 0 R>>endobj\n"
      + `30 0 obj<</Length ${secret.length}>>stream\n${secret}\nendstream endobj\n`,
    ));
    expect(r.formFieldNodes[0]?.customKeys)
      .toEqual(["VendorData", "VendorStream"]);
    expect(JSON.stringify(r.formFieldNodes)).not.toContain("secret-value");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("vendor secret");
  });

  test("declared parent mismatch warned, listed as declared", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[10 0 R]>>endobj\n"
      + "10 0 obj<</T(group)/FT/Tx/Kids[11 0 R]>>endobj\n"
      + "11 0 obj<</T(child)/Parent 99 0 R>>endobj\n",
    ));
    expect(r.formFieldNodes[1]?.parentObjectNum).toBe(99);
    expect(r.warnings.join(" ")).toContain(
      "/Parent 对象 99 与实际树父对象 10 不一致");
  });

  test("parent not a reference warned, tree parent used", () => {
    const r = extractPdfText(pdf(
      "5 0 obj<</Fields[10 0 R]>>endobj\n"
      + "10 0 obj<</T(group)/FT/Tx/Kids[11 0 R]>>endobj\n"
      + "11 0 obj<</T(child)/Parent(oops)>>endobj\n",
    ));
    expect(r.formFieldNodes[1]?.parentObjectNum).toBe(10);
    expect(r.warnings.join(" ")).toContain("/Parent 不是引用");
  });

  test("no acroform or no fields gives empty nodes", () => {
    expect(extractPdfText(pdf("", "")).formFieldNodes).toEqual([]);
    expect(extractPdfText(pdf("5 0 obj<<>>endobj\n")).formFieldNodes)
      .toEqual([]);
    expect(extractPdfText(pdf("5 0 obj<</Fields[]>>endobj\n"))
      .formFieldNodes).toEqual([]);
  });

  test("inspect pdf shows field tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch289-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf(
      "5 0 obj<</Fields[10 0 R]>>endobj\n"
      + "10 0 obj<</T(group)/FT/Tx/Kids[11 0 R]>>endobj\n"
      + "11 0 obj<</T(child)/Parent 10 0 R/VendorData(x)>>endobj\n",
    ));
    const out = await inspectPdf(path);
    expect(out).toContain("字段树节点 2 个");
    expect(out).toContain("## 表单字段树（只列不填表）");
    expect(out).toContain("group [Tx] 对象 10（子字段 1 个）");
    expect(out).toContain(
      "group.child [Tx，继承] 对象 11（父对象 10）（终端）");
    expect(out).toContain("未识别键 VendorData");
  });
});
