// 第 220 批守卫：PDF XFA template 脚本/事件与动态子表单清单（假 PDF，只读）。
// event/calculate/validate/variables 脚本只列不执行；subform occur/layout
// 等动态结构只列不实例化；缺失/无 template 不猜。
import { describe, expect, test } from "bun:test";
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
  + `<variables><script name="helpers" contentType="application/x-javascript">`
  + `function twice(n) { return n * 2; }</script></variables>`
  + `<event activity="initialize"><script>form1.ready = 1;</script></event>`
  + `<field name="qty"><ui><numericEdit/></ui>`
  + `<event activity="exit"><script contentType="application/x-formcalc">`
  + `$ = Abs($)</script></event></field>`
  + `<field name="total" access="readOnly"><ui><numericEdit/></ui>`
  + `<calculate><script>qty.rawValue * 3</script></calculate>`
  + `<validate scriptTest="error"><script>this.rawValue &gt;= 0</script></validate>`
  + `</field>`
  + `<subform name="row" layout="lr-tb" presence="visible">`
  + `<occur min="1" max="-1"/><bind match="dataRef" ref="$.row[*]"/>`
  + `<event activity="addInstance"><script ref="helpers"/></event>`
  + `<field name="item"><ui><textEdit/></ui></field>`
  + `<subform name="note"><field name="memo"><ui><textEdit/></ui></field></subform>`
  + `</subform></subform></template>`;

describe("batch220 pdf xfa scripts and subforms", () => {
  test("packet array lists scripts and dynamic subforms", () => {
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>",
      streamObj(21, TEMPLATE)));
    expect(r.xfaScripts).toEqual([
      {
        owner: "form1", kind: "script", name: "helpers",
        contentType: "application/x-javascript",
        text: "function twice(n) { return n * 2; }", textLength: 35,
      },
      {
        owner: "form1", kind: "event", activity: "initialize",
        text: "form1.ready = 1;", textLength: 16,
      },
      {
        owner: "form1.qty", kind: "event", activity: "exit",
        contentType: "application/x-formcalc",
        text: "$ = Abs($)", textLength: 10,
      },
      {
        owner: "form1.total", kind: "calculate",
        text: "qty.rawValue * 3", textLength: 16,
      },
      {
        owner: "form1.total", kind: "validate",
        text: "this.rawValue >= 0", textLength: 18,
      },
      {
        owner: "form1.row", kind: "event", activity: "addInstance",
        ref: "helpers", textLength: 0,
      },
    ]);
    expect(r.xfaSubforms).toEqual([
      {
        name: "form1", layout: "tb", fieldCount: 2, subformCount: 1,
      },
      {
        name: "form1.row", occur: "1..-1", layout: "lr-tb",
        presence: "visible", dataBinding: "dataRef",
        fieldCount: 1, subformCount: 1,
      },
      { name: "form1.row.note", fieldCount: 1, subformCount: 0 },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("脚本/事件 xfaScripts（6 个，只列不执行）"))).toBe(true);
  });

  test("single stream xdp lists the same inventory", () => {
    const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">`
      + TEMPLATE + `</xdp:xdp>`;
    const r = extractPdfText(formPdf("/AcroForm<</Fields[]/XFA 20 0 R>>",
      streamObj(20, xml)));
    expect(r.xfaScripts.length).toBe(6);
    expect(r.xfaSubforms.map((s) => s.name)).toEqual(
      ["form1", "form1.row", "form1.row.note"]);
  });

  test("event without activity or script is explicit, not guessed", () => {
    const tpl = `<template><subform name="f">`
      + `<field name="a"><ui><textEdit/></ui><event/></field>`
      + `</subform></template>`;
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>", streamObj(21, tpl)));
    expect(r.xfaScripts).toEqual([
      { owner: "f.a", kind: "event", activity: "（未明示）", textLength: 0 },
    ]);
  });

  test("long script text is bounded with full length kept", () => {
    const body = "x".repeat(2500);
    const tpl = `<template><subform name="f"><variables>`
      + `<script name="big">${body}</script></variables></subform></template>`;
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>", streamObj(21, tpl)));
    expect(r.xfaScripts[0]?.textLength).toBe(2500);
    expect(r.xfaScripts[0]?.text?.length).toBe(2000);
    expect(r.warnings.some((w) => w.includes("文本超过 2000 字已截断"))).toBe(true);
  });

  test("no template packet leaves both inventories empty", () => {
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(datasets) 20 0 R]>>",
      streamObj(20, "<xfa:datasets><xfa:data/></xfa:datasets>")));
    expect(r.xfaScripts).toEqual([]);
    expect(r.xfaSubforms).toEqual([]);
  });

  test("unnamed subform is listed explicitly", () => {
    const tpl = `<template><subform><occur min="0" max="2"/>`
      + `<field name="a"><ui><textEdit/></ui></field></subform></template>`;
    const r = extractPdfText(formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>", streamObj(21, tpl)));
    expect(r.xfaSubforms).toEqual([
      { name: "（无名）", occur: "0..2", fieldCount: 1, subformCount: 0 },
    ]);
  });

  test("inspect pdf shows subform and script sections", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch220-"));
    const path = join(dir, "form.pdf");
    writeFileSync(path, formPdf(
      "/AcroForm<</Fields[]/XFA[(template) 21 0 R]>>",
      streamObj(21, TEMPLATE)));
    const out = await inspectPdf(path, {});
    expect(out).toContain("XFA 脚本/事件：6 个（只列不执行）");
    expect(out).toContain("## XFA 子表单");
    expect(out).toContain("- form1.row（重复 1..-1）");
    expect(out).toContain("## XFA 脚本/事件（只列不执行）");
    expect(out).toContain("- form1.qty [event:exit]");
    expect(out).toContain("- form1.total [calculate]");
  });
});
