// 第 249 批守卫：Catalog /Perms 权限签名、/Legal 法律
// 声明、/Requirements 阅读器要求（假 PDF）。只列不验证
// 不应用不满足，签名 /Contents 不导出，坏形状明示不猜，
// inspect 展示。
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

const DOCMDP_SIG = "10 0 obj<</Type/Sig/Filter/Adobe.PPKLite"
  + "/SubFilter/adbe.pkcs7.detached/Name(Alice)"
  + "/Contents<DEADBEEF>/ByteRange[0 100 200 300]"
  + "/Reference[<</Type/SigRef/TransformMethod/DocMDP"
  + "/TransformParams<</Type/TransformParams/V/1.2/P 2>>>>]>>endobj\n";

describe("batch249 pdf permissions legal requirements", () => {
  test("docmdp permission listed without signature value", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP 10 0 R>>",
      extraObjects: DOCMDP_SIG,
    }));
    expect(r.permissions).toHaveLength(1);
    expect(r.permissions[0]).toEqual({
      kind: "DocMDP",
      objectNum: 10,
      filter: "Adobe.PPKLite",
      subFilter: "adbe.pkcs7.detached",
      signerName: "Alice",
      referenceEntryCount: 1,
      transformMethods: ["DocMDP"],
      transformVersion: "1.2",
      docMdpLevel: 2,
    });
    expect(JSON.stringify(r.permissions)).not.toContain("DEADBEEF");
    expect(r.text).toContain("page text");
  });

  test("ur3 allowed operations and message listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</UR3 10 0 R>>",
      extraObjects:
        "10 0 obj<</Type/Sig/Filter/Adobe.PPKLite/Name(Bob)"
        + "/Reference[<</Type/SigRef/TransformMethod/UR3"
        + "/TransformParams<</Type/TransformParams/V/3.0"
        + "/Document[/FullSave]/Form[/FillIn/Import]"
        + "/Annots[/Create/Modify]/Signature[/Modify]"
        + "/EmbeddedFiles[/Import]/Msg(Reader rights granted)"
        + "/FutureKey(kept)>>>>]>>endobj\n",
    }));
    expect(r.permissions[0]?.allowed).toEqual({
      Document: ["FullSave"],
      Form: ["FillIn", "Import"],
      Annots: ["Create", "Modify"],
      Signature: ["Modify"],
      EmbeddedFiles: ["Import"],
    });
    expect(r.permissions[0]?.message).toBe("Reader rights granted");
    expect(r.permissions[0]?.transformVersion).toBe("3.0");
    expect(r.permissions[0]?.custom).toEqual({ FutureKey: "kept" });
  });

  test("unknown perms key and missing object warned still listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</FuturePerm 99 0 R/DocMDP 98 0 R>>",
    }));
    expect(r.permissions.map((p) => p.kind))
      .toEqual(["FuturePerm", "DocMDP"]);
    expect(r.permissions[0]?.objectNum).toBe(99);
    expect(r.warnings.some((w) => w.includes("FuturePerm")
      && w.includes("不是 DocMDP/UR/UR3"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/DocMDP 对象 98 不存在")))
      .toBe(true);
  });

  test("perms bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP 10 0 R>>",
      extraObjects:
        "10 0 obj<</Type/Sig/Filter(plain)/Reference 42>>endobj\n",
    }));
    expect(r.permissions[0]?.filter).toBeUndefined();
    expect(r.permissions[0]?.transformMethods).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Filter 不是名字")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Reference 不是数组")))
      .toBe(true);
    const bad = extractPdfText(makePdf({ catalogExtra: "/Perms 42" }));
    expect(bad.permissions).toEqual([]);
    expect(bad.warnings.some((w) => w.includes("/Perms 形状不合")))
      .toBe(true);
  });

  test("legal counts attestation and custom listed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Legal<</JavaScriptActions 2/LaunchActions 0"
        + "/NonEmbeddedFonts 1/Attestation(Checked by Alice)"
        + "/FutureCount 7>>",
    }));
    expect(r.legalAttestations).toEqual({
      inline: true,
      entryCount: 5,
      counts: {
        JavaScriptActions: 2,
        LaunchActions: 0,
        NonEmbeddedFonts: 1,
      },
      attestation: "Checked by Alice",
      custom: { FutureCount: "7" },
      customKeys: ["FutureCount"],
    });
  });

  test("legal bad count warned not guessed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Legal<</JavaScriptActions -1"
        + "/MovieActions(many)/Attestation 42>>",
    }));
    expect(r.legalAttestations?.counts).toEqual({});
    expect(r.legalAttestations?.attestation).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/JavaScriptActions")
      && w.includes("不是非负整数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Attestation 形状不合")))
      .toBe(true);
  });

  test("requirements listed with handlers and action flag", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Requirements["
        + "<</Type/Requirement/S/EnableJavaScripts/V(1.0)"
        + "/RH[<</Type/ReqHandler/S/Acrobat>><</Type/ReqHandler>>]"
        + "/A<</S/JavaScript/JS(app.alert())>>/FutureReq(kept)>>"
        + "<</S/EnableXFA/V 2>>]",
    }));
    expect(r.requirements).toHaveLength(2);
    expect(r.requirements[0]).toEqual({
      inline: true,
      type: "EnableJavaScripts",
      version: "1.0",
      handlers: ["Acrobat", ""],
      handlerEntryCount: 2,
      hasAction: true,
      custom: { FutureReq: "kept" },
      customKeys: ["FutureReq"],
    });
    expect(r.requirements[1]).toEqual({
      inline: true, type: "EnableXFA", version: "2",
    });
    expect(r.text).toContain("page text");
  });

  test("inspect shows permissions legal and requirements", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch249-"));
    const file = join(dir, "rights.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/Perms<</DocMDP 10 0 R>>"
        + "/Legal<</JavaScriptActions 2/Attestation(Checked)>>"
        + "/Requirements[<</S/EnableJavaScripts/V(1.0)>>]",
      extraObjects: DOCMDP_SIG,
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("权限签名 1 个（只列不验证不应用）");
    expect(out).toContain("法律声明计数 1 项");
    expect(out).toContain("阅读器要求 1 条");
    expect(out).toContain("权限签名 DocMDP #10 签署人：Alice");
    expect(out).toContain("允许修改级别 2");
    expect(out).toContain("法律声明（内嵌）（原始 2 键）：JavaScriptActions=2 声明：Checked");
    expect(out).toContain("阅读器要求 EnableJavaScripts（内嵌） 版本 1.0");
    expect(out).not.toContain("DEADBEEF");
  });
});
