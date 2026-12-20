// 第 273 批守卫：PDF 签名构建属性与引用细节（假 PDF，
// 只列不验证不应用）。/R、/Prop_AuthTime/Type、
// /Prop_Build 与 /Reference 逐条（变换参数/摘要）都列；
// 摘要值只报字节数不导出；形状不合明示警告不猜。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dictExtra: string, content: string): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(sigDict: string, extraObjects = ""): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R"
    + "/AcroForm<</Fields[<</T(Sig1)/FT/Sig/V 60 0 R>>]>>>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + `60 0 obj<<${sigDict}>>endobj\n`
    + extraObjects
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const BASE = "/Type/Sig/Filter/Adobe.PPKLite"
  + "/SubFilter/adbe.pkcs7.detached/Name(Alice)"
  + "/ByteRange[0 100 200 300]/Contents<00112233>";

describe("batch273 pdf signature details", () => {
  test("build properties, handler revision and auth listed", () => {
    const r = extractPdfText(makePdf(BASE
      + "/R 131104/Prop_AuthTime 42/Prop_AuthType 1"
      + "/Prop_Build<</Filter<</Name/Adobe.PPKLite/R 131104"
      + "/Date(D:20261201090000+08'00')/ExtraKey(secret)>>"
      + "/App<</Name(Exchange)/R 70000/OS(Win)/NonEFontNoWarn true>>"
      + "/VendorKey(hidden)>>"));
    expect(r.signatures[0]).toMatchObject({
      handlerRevision: 131104, authTime: 42, authType: 1,
      buildProperties: {
        filter: {
          name: "Adobe.PPKLite", revision: 131104,
          date: "2026-12-01T09:00:00+08:00", customKeys: ["ExtraKey"],
        },
        app: {
          name: "Exchange", revision: 70000, os: "Win",
          nonEmbeddedFontWarning: true,
        },
        customKeys: ["VendorKey"],
      },
    });
    expect(JSON.stringify(r.signatures)).not.toContain("secret");
    expect(JSON.stringify(r.signatures)).not.toContain("hidden");
  });

  test("DocMDP reference with digest details, digest value not exported", () => {
    const r = extractPdfText(makePdf(BASE
      + "/Reference[<</Type/SigRef/TransformMethod/DocMDP/Data 1 0 R"
      + "/DigestMethod/SHA256/DigestValue<deadbeefcafe>"
      + "/DigestLocation[10 20]"
      + "/TransformParams<</Type/TransformParams/P 2/V/1.2>>>>]"));
    expect(r.signatures[0]?.transformMethods).toEqual(["DocMDP"]);
    expect(r.signatures[0]?.references).toEqual([{
      type: "SigRef", transformMethod: "DocMDP", dataObjectNum: 1,
      digestMethod: "SHA256", digestValueBytes: 6,
      digestLocation: [10, 20],
      transformParams: { type: "TransformParams", version: "1.2", permissionLevel: 2 },
    }]);
    expect(r.signatures[0]?.certification).toBe(true);
    expect(JSON.stringify(r)).not.toContain("deadbeefcafe");
  });

  test("FieldMDP action and fields listed", () => {
    const r = extractPdfText(makePdf(BASE
      + "/Reference[<</Type/SigRef/TransformMethod/FieldMDP"
      + "/TransformParams<</Type/TransformParams/Action/Include"
      + "/Fields[(Amount)(Date)]/V/1.2>>>>]"));
    expect(r.signatures[0]?.references?.[0]?.transformParams).toEqual({
      type: "TransformParams", version: "1.2", action: "Include",
      fields: ["Amount", "Date"],
    });
  });

  test("UR3 allowed operations and message listed", () => {
    const r = extractPdfText(makePdf(BASE
      + "/Reference[<</Type/SigRef/TransformMethod/UR3"
      + "/TransformParams<</Type/TransformParams/V/3.0"
      + "/Document[/FullSave]/Form[/FillIn/Import]"
      + "/Annots[/Create]/Msg(Reader enabled)>>>>]"));
    expect(r.signatures[0]?.references?.[0]?.transformParams).toEqual({
      type: "TransformParams", version: "3.0",
      allowed: {
        Document: ["FullSave"], Form: ["FillIn", "Import"],
        Annots: ["Create"],
      },
      message: "Reader enabled",
    });
  });

  test("unknown auth type kept with warning", () => {
    const r = extractPdfText(makePdf(BASE + "/Prop_AuthType 9"));
    expect(r.signatures[0]?.authType).toBe(9);
    expect(r.warnings.join("\n")).toContain("/Prop_AuthType 9 未知");
  });

  test("bad shapes warned and omitted, not guessed", () => {
    const r = extractPdfText(makePdf(BASE
      + "/R(one)/Prop_AuthTime -5/Prop_AuthType(password)"
      + "/Prop_Build<</Filter 7/App<</Name 3/R(x)/Date 4>>>>"
      + "/Reference[<</TransformMethod 5/DigestValue 6"
      + "/DigestLocation[1]/TransformParams 8>> 9]"));
    const sig = r.signatures[0];
    expect(sig?.handlerRevision).toBeUndefined();
    expect(sig?.authTime).toBeUndefined();
    expect(sig?.authType).toBeUndefined();
    expect(sig?.buildProperties?.filter).toBeUndefined();
    expect(sig?.buildProperties?.app).toEqual({});
    expect(sig?.references).toEqual([{}]);
    const warnings = r.warnings.join("\n");
    expect(warnings).toContain("/R 不是整数");
    expect(warnings).toContain("/Prop_AuthTime 不是非负数");
    expect(warnings).toContain("/Prop_Build /Filter 不是字典");
    expect(warnings).toContain("/DigestValue 不是字符串");
    expect(warnings).toContain("/DigestLocation 形状不合");
    expect(warnings).toContain("/TransformParams 不是字典");
    expect(warnings).toContain("/Reference 有条目不是字典");
  });

  test("reference not array and build not dict warned", () => {
    const r = extractPdfText(makePdf(BASE
      + "/Prop_Build 7/Reference<</TransformMethod/DocMDP>>"));
    expect(r.signatures[0]?.buildProperties).toBeUndefined();
    expect(r.signatures[0]?.references).toBeUndefined();
    expect(r.signatures[0]?.transformMethods).toBeUndefined();
    const warnings = r.warnings.join("\n");
    expect(warnings).toContain("/Prop_Build 不是字典");
    expect(warnings).toContain("/Reference 不是数组");
  });

  test("inspect pdf shows build and reference details", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch273-"));
    const file = join(dir, "signed.pdf");
    writeFileSync(file, makePdf(BASE
      + "/R 131104/Prop_AuthType 1"
      + "/Prop_Build<</Filter<</Name/Adobe.PPKLite>>"
      + "/App<</Name(Exchange)>>>>"
      + "/Reference[<</Type/SigRef/TransformMethod/DocMDP"
      + "/DigestMethod/SHA256"
      + "/TransformParams<</Type/TransformParams/P 2>>>>]"));
    const out = await inspectPdf(file);
    expect(out).toContain("引用：DocMDP（级别 2） 摘要 SHA256");
    expect(out).toContain("处理器修订 131104");
    expect(out).toContain("认证方式 1");
    expect(out).toContain("构建处理器 Adobe.PPKLite");
    expect(out).toContain("构建应用 Exchange");
  });
});
