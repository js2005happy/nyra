// 第 219 批守卫：PDF XFA template 模板字段定义提取（假 PDF，只读）。
// /XFA 包数组与单流 XDP 都认 template 包；subform 路径、ui 类型、
// caption/toolTip/默认值/items 选项与保存值/access/presence/bind/
// occur/format picture 与 validate 校验规则明示，缺失/损坏不猜。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

function formPdf(catalogExtra: string, extra: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const TEMPLATE = `<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/">`
  + `<subform name="form1" layout="tb">`
  + `<field name="fullName" access="open">`
  + `<caption><value><text>Full &amp; Name</text></value></caption>`
  + `<ui><textEdit><border/></textEdit></ui>`
  + `<assist><toolTip>Enter legal name</toolTip></assist>`
  + `<validate nullTest="error"><message><text>Name is required</text></message></validate>`
  + `</field>`
  + `<subform name="person">`
  + `<field name="city"><ui><choiceList open="userControl"/></ui>`
  + `<items><text>Paris</text><text>Lyon</text></items>`
  + `<items save="1"><text>PAR</text><text>LYN</text></items>`
  + `<value><text>Paris</text></value></field>`
  + `<field name="amount"><ui><numericEdit/></ui>`
  + `<format><picture>num{zz9.99}</picture></format>`
  + `<validate formatTest="error" scriptTest="warning">`
  + `<picture>num{zz9.99}</picture><script>this.rawValue &gt; 0</script></validate>`
  + `</field></subform>`
  + `<exclGroup name="agree"><caption><value><text>Agree?</text></value></caption>`
  + `<field name="yes"><caption><value><text>Yes</text></value></caption>`
  + `<ui><checkButton/></ui></field>`
  + `<field name="no"><caption><value><text>No</text></value></caption>`
  + `<ui><checkButton/></ui></field></exclGroup>`
  + `<field name="secret" presence="hidden" access="readOnly">`
  + `<ui><passwordEdit/></ui><bind match="none"/></field>`
  + `<subform name="row"><occur min="1" max="-1"/>`
  + `<field name="qty"><ui><numericEdit/></ui><occur min="0" max="3"/></field>`
  + `</subform></subform></template>`;

const DATASETS = `<xfa:datasets><xfa:data><form1><fullName>Alice</fullName>`
  + `</form1></xfa:data></xfa:datasets>`;

describe("batch219 pdf xfa template", () => {
  test("packet array reads template definitions with validation rules", () => {
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(datasets) 20 0 R(template) 21 0 R]>>",
      streamObj(20, DATASETS) + streamObj(21, TEMPLATE)));
    expect(r.xfaFields).toEqual([{ name: "form1.fullName", value: "Alice" }]);
    expect(r.xfaTemplateFields).toEqual([
      {
        name: "form1.fullName", type: "textEdit", caption: "Full & Name",
        tooltip: "Enter legal name", access: "open", required: true,
        validation: ["nullTest=error", "message=Name is required"],
      },
      {
        name: "form1.person.city", type: "choiceList",
        defaultValue: "Paris", options: ["Paris", "Lyon"],
        saveValues: ["PAR", "LYN"],
      },
      {
        name: "form1.person.amount", type: "numericEdit",
        formatPicture: "num{zz9.99}",
        validation: [
          "formatTest=error", "scriptTest=warning",
          "picture=num{zz9.99}", "validateScript",
        ],
      },
      {
        name: "form1.agree", type: "exclGroup", caption: "Agree?",
        options: ["yes", "no"], saveValues: ["Yes", "No"],
      },
      {
        name: "form1.secret", type: "passwordEdit",
        access: "readOnly", presence: "hidden", dataBinding: "none",
      },
      { name: "form1.row.qty", type: "numericEdit", occur: "0..3" },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("template 模板字段定义已列入 xfaTemplateFields（6 个）"))).toBe(true);
  });

  test("single stream xdp reads datasets and template together", () => {
    const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">`
      + DATASETS + TEMPLATE + `</xdp:xdp>`;
    const r = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>",
      streamObj(20, xml)));
    expect(r.xfaFields).toEqual([{ name: "form1.fullName", value: "Alice" }]);
    expect(r.xfaTemplateFields.length).toBe(6);
    expect(r.xfaTemplateFields[0]?.name).toBe("form1.fullName");
  });

  test("missing template packet, missing object and no template are explicit", () => {
    const noPacket = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(datasets) 20 0 R]>>", streamObj(20, DATASETS)));
    expect(noPacket.xfaTemplateFields).toEqual([]);
    expect(noPacket.warnings.some((w) => w.includes("包数组无 template 包"))).toBe(true);
    const missing = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 99 0 R]>>", ""));
    expect(missing.xfaTemplateFields).toEqual([]);
    expect(missing.warnings.some((w) =>
      w.includes("/XFA 引用的对象 99 不存在，XFA 模板字段定义未读"))).toBe(true);
    const noTemplate = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>",
      streamObj(20, `<xdp>${DATASETS}</xdp>`)));
    expect(noTemplate.xfaTemplateFields).toEqual([]);
    expect(noTemplate.warnings.some((w) => w.includes("未找到 template 模板包"))).toBe(true);
  });

  test("unnamed field and missing ui are explicit, attribute entities decoded", () => {
    const xml = `<template><subform name="f">`
      + `<field><caption><value><text>No &quot;name&quot;</text></value></caption></field>`
      + `<field name="plain"/></subform></template>`;
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>", streamObj(21, xml)));
    expect(r.xfaTemplateFields).toEqual([
      { name: "f.（无名）", type: "Unknown", caption: "No \"name\"" },
      { name: "f.plain", type: "Unknown" },
    ]);
    expect(r.warnings.some((w) => w.includes("有字段无 name 属性"))).toBe(true);
  });

  test("malformed template xml keeps read part and warns incomplete", () => {
    const xml = `<template><subform name="f">`
      + `<field name="a"><ui><textEdit/></ui></field></subform2></template>`;
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>", streamObj(21, xml)));
    expect(r.xfaTemplateFields).toEqual([{ name: "f.a", type: "textEdit" }]);
    expect(r.warnings.some((w) => w.includes("XFA template XML 结构损坏"))).toBe(true);
  });

  test("flate compressed template stream is inflated", () => {
    const compressed = deflateSync(Buffer.from(TEMPLATE, "utf8"));
    const pdf = Buffer.concat([
      formPdf("/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>", ""),
      Buffer.from(`21 0 obj<</Length ${compressed.length}/Filter/FlateDecode>>stream\n`, "latin1"),
      compressed,
      Buffer.from("\nendstream endobj\n%%EOF\n", "latin1"),
    ]);
    const r = extractPdfText(pdf);
    expect(r.xfaTemplateFields.length).toBe(6);
    expect(r.xfaTemplateFields[3]?.type).toBe("exclGroup");
  });

  test("inspect pdf shows xfa template count and section", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-xfa-template-"));
    const p = join(d, "application.pdf");
    writeFileSync(p, formPdf(
      "/AcroForm<</Fields[]/XFA[(datasets) 20 0 R(template) 21 0 R]>>",
      streamObj(20, DATASETS) + streamObj(21, TEMPLATE)));
    const out = await inspectPdf(p);
    expect(out).toContain("XFA 模板字段：6 个");
    expect(out).toContain("## XFA 模板字段");
    expect(out).toContain("- form1.fullName [textEdit] Full & Name（必填）");
    expect(out).toContain("校验：nullTest=error；message=Name is required");
    expect(out).toContain("- form1.person.city [choiceList] 选项：Paris、Lyon");
  });
});
