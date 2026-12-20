// 第 238 批守卫：PDF 数字签名清单（假 PDF，只列不验证）。
// AcroForm Sig 字段（/FT、/V 继承、Widget 页号）与未挂
// 字段签名字典都列；/Contents 只报字节数不导出；
// ByteRange 覆盖全文件判定、认证签名/时间戳标记；
// 形状不合/引用缺失明示，未签字段不冒充已签。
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

function makePdf(opts: {
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n";
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const SIG60 = "60 0 obj<</Type/Sig/Filter/Adobe.PPKLite"
  + "/SubFilter/adbe.pkcs7.detached/Name(Alice Signer)"
  + "/Reason(Approve contract)/Location(Tongling)"
  + "/ContactInfo(alice@example.com)/M(D:20261218120000+08'00')"
  + "/ByteRange[0 100 200 300]/Contents<0011223344556677>>>endobj\n";

describe("batch238 pdf signatures", () => {
  test("signed field full metadata, contents bytes only", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</SigFlags 3/Fields["
        + "<</T(Signature1)/FT/Sig/V 60 0 R/Kids["
        + "<</Type/Annot/Subtype/Widget/Rect[10 20 110 40]/P 3 0 R>>]>>]>>",
      extraObjects: SIG60,
    }));
    expect(r.acroFormSigFlags).toBe(3);
    expect(r.signatures).toHaveLength(1);
    expect(r.signatures[0]).toMatchObject({
      fieldName: "Signature1", signed: true, objectNum: 60, pages: [1],
      sigType: "Sig", filter: "Adobe.PPKLite",
      subFilter: "adbe.pkcs7.detached", signerName: "Alice Signer",
      reason: "Approve contract", location: "Tongling",
      contactInfo: "alice@example.com",
      signingDate: "2026-12-18T12:00:00+08:00",
      byteRange: [0, 100, 200, 300], coversWholeFile: false,
      contentsBytes: 8,
    });
    expect(JSON.stringify(r)).not.toContain("0011223344556677");
    expect(r.text).toBe("page text");
  });

  test("unsigned sig field listed as unsigned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[<</T(EmptySig)/FT/Sig>>]>>",
    }));
    expect(r.signatures).toEqual([{ fieldName: "EmptySig", signed: false }]);
  });

  test("nested field inherits FT and V, widget page kept", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[<</T(Parent)/FT/Sig/V 60 0 R"
        + "/Kids[<</T(Child)/Kids["
        + "<</Type/Annot/Subtype/Widget/Rect[0 0 50 20]/P 3 0 R>>]>>]>>]>>",
      extraObjects: SIG60,
    }));
    expect(r.signatures).toHaveLength(1);
    expect(r.signatures[0]).toMatchObject({
      fieldName: "Parent.Child", signed: true, pages: [1],
      signerName: "Alice Signer",
    });
  });

  test("certification via Perms DocMDP and Reference transform", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Perms<</DocMDP 60 0 R>>"
        + "/AcroForm<</Fields[<</T(Cert)/FT/Sig/V 60 0 R>>]>>",
      extraObjects: "60 0 obj<</Type/Sig/Filter/Adobe.PPKLite"
        + "/SubFilter/ETSI.CAdES.detached"
        + "/Reference[<</Type/SigRef/TransformMethod/DocMDP"
        + "/TransformParams<</Type/TransformParams/P 2/V/1.2>>>>]"
        + "/ByteRange[0 10 20 30]/Contents<abcd>>>endobj\n",
    }));
    expect(r.signatures).toHaveLength(1);
    expect(r.signatures[0]).toMatchObject({
      certification: true, transformMethods: ["DocMDP"],
    });
  });

  test("timestamp subfilter and unattached sig dict listed", () => {
    const r = extractPdfText(makePdf({
      extraObjects: "60 0 obj<</Type/DocTimeStamp/Filter/Adobe.PPKLite"
        + "/SubFilter/ETSI.RFC3161/ByteRange[0 10 20 30]"
        + "/Contents<abcd>>>endobj\n"
        + "61 0 obj<</Filter/Adobe.PPKLite/ByteRange[0 10 20 30]"
        + "/Contents<abcd>>>endobj\n",
    }));
    expect(r.signatures).toHaveLength(2);
    expect(r.signatures[0]).toMatchObject({
      fieldName: "", signed: true, unattached: true, timestamp: true,
      sigType: "DocTimeStamp",
    });
    expect(r.signatures[1]).toMatchObject({ unattached: true, signed: true });
    expect(r.signatures[1]?.timestamp).toBeUndefined();
  });

  test("byte range covering whole file detected", () => {
    const build = (tail: string): Buffer => makePdf({
      catalogExtra: "/AcroForm<</Fields[<</T(S)/FT/Sig/V 60 0 R>>]>>",
      extraObjects: "60 0 obj<</Type/Sig/Filter/Adobe.PPKLite"
        + `/ByteRange[0 0010 0020 ${tail}]/Contents<abcd>>>endobj\n`,
    });
    const probe = build("0000");
    const tail = String(probe.length - 20).padStart(4, "0");
    const r = extractPdfText(build(tail));
    expect(r.signatures[0]?.coversWholeFile).toBe(true);
  });

  test("bad byte range and contents shape warn, missing V unsigned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields["
        + "<</T(Bad)/FT/Sig/V 60 0 R>>"
        + "<</T(Gone)/FT/Sig/V 99 0 R>>]>>",
      extraObjects: "60 0 obj<</Type/Sig/Filter/Adobe.PPKLite"
        + "/ByteRange[0 10 20]/Contents/NotAString>>endobj\n",
    }));
    expect(r.signatures).toHaveLength(2);
    expect(r.signatures[0]?.byteRange).toBeUndefined();
    expect(r.signatures[0]?.contentsBytes).toBeUndefined();
    expect(r.signatures[1]).toMatchObject({
      fieldName: "Gone", signed: false, objectNum: 99,
    });
    expect(r.warnings.some((w) => w.includes("/ByteRange 形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Contents 不是字符串"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/V 对象 99 不存在"))).toBe(true);
  });

  test("no signatures empty, inspect shows section without contents", async () => {
    const plain = extractPdfText(makePdf());
    expect(plain.signatures).toEqual([]);
    expect(plain.acroFormSigFlags).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch238-"));
    const file = join(dir, "signed.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/AcroForm<</SigFlags 3/Fields["
        + "<</T(Signature1)/FT/Sig/V 60 0 R>>"
        + "<</T(EmptySig)/FT/Sig>>]>>",
      extraObjects: SIG60,
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("数字签名：2 个（已签 1，未签 1");
    expect(out).toContain("## 数字签名（只列不验证）");
    expect(out).toContain("Signature1 已签 Alice Signer");
    expect(out).toContain("ByteRange [0 100 200 300]（未覆盖全文件）");
    expect(out).toContain("签名值 8 字节（不导出）");
    expect(out).toContain("EmptySig 未签");
    expect(out).not.toContain("0011223344556677");
  });
});
