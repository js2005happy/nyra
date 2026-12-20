// 第 310 批守卫：Catalog /DSS 文档安全存储根与子字典
// 细节只读列明（假 PDF）。根/VRI 条目对象号与内嵌、根
// /Type、各数组与 /VRI 原始条数对照、各层未识别键只列名
// 且嵌套流不冒充正文，只计数不导出不验证。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(opts: {
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R>>endobj\n"
    + (opts.extraObjects ?? "")
    + "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch310 pdf dss detail", () => {
  test("referenced root arrays vri and entry", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS 5 0 R",
      extraObjects:
        "5 0 obj<</Type/DSS/Certs 6 0 R/OCSPs 7 0 R/CRLs 8 0 R"
        + "/VRI 9 0 R>>endobj\n"
        + "6 0 obj[20 0 R 21 0 R]endobj\n"
        + "7 0 obj[22 0 R]endobj\n"
        + "8 0 obj[]endobj\n"
        + "9 0 obj<</AB12 10 0 R/BAD 42>>endobj\n"
        + "10 0 obj<</Cert[20 0 R]/OCSP[]/CRL[23 0 R]"
        + "/TU(D:20261218090000Z)/TS 24 0 R>>endobj\n"
        + streamObj(20, "cert-a") + streamObj(21, "cert-b")
        + streamObj(22, "ocsp") + streamObj(23, "crl")
        + streamObj(24, "timestamp"),
    }));
    expect(r.documentSecurityStore).toEqual({
      objectNum: 5,
      type: "DSS",
      certificates: 2,
      certificateBytes: 12,
      ocsps: 1,
      ocspBytes: 4,
      crls: 0,
      crlBytes: 0,
      certsObjectNum: 6,
      certificateEntryCount: 2,
      ocspsObjectNum: 7,
      ocspEntryCount: 1,
      crlsObjectNum: 8,
      crlEntryCount: 0,
      vriObjectNum: 9,
      vriEntryCount: 2,
      vri: [{
        key: "AB12",
        objectNum: 10,
        certificates: 1,
        ocsps: 0,
        crls: 1,
        certificateEntryCount: 1,
        ocspEntryCount: 0,
        crlEntryCount: 1,
        updated: "2026-12-18T09:00:00Z",
        timestampObjectNum: 24,
        timestampBytes: 9,
      }],
    });
    expect(r.warnings.join(" ")).toContain("/VRI 条目 BAD 形状不合");
  });

  test("inline root arrays vri and entry", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Certs[20 0 R]/OCSPs[]/CRLs[]"
        + "/VRI<</AB12<</Cert[]>>>>>>",
      extraObjects: streamObj(20, "c"),
    }));
    const d = r.documentSecurityStore;
    expect(d?.inline).toBe(true);
    expect(d?.certsInline).toBe(true);
    expect(d?.ocspsInline).toBe(true);
    expect(d?.crlsInline).toBe(true);
    expect(d?.vriInline).toBe(true);
    expect(d?.vriEntryCount).toBe(1);
    expect(d?.vri[0]?.inline).toBe(true);
    expect(d?.vri[0]?.certificateEntryCount).toBe(0);
  });

  test("custom keys name only and nested streams excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Vendor<</Inner 20 0 R/Note(secret)>>"
        + "/VRI<</AB12<</Cert[]/Extra<</Inner 21 0 R/Note(secret)>>>>>>>>",
      extraObjects: streamObj(20, "BT (root fake) Tj ET")
        + streamObj(21, "BT (entry fake) Tj ET"),
    }));
    expect(r.documentSecurityStore?.customKeys).toEqual(["Vendor"]);
    expect(r.documentSecurityStore?.vri[0]?.customKeys)
      .toEqual(["Extra"]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("root fake");
    expect(r.text).not.toContain("entry fake");
    expect(JSON.stringify(r.documentSecurityStore))
      .not.toContain("secret");
  });

  test("unknown type listed with warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Type/SecurityStore>>",
    }));
    expect(r.documentSecurityStore?.type).toBe("SecurityStore");
    expect(r.warnings.join(" "))
      .toContain("/Type /SecurityStore 不是 DSS");
    const bad = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Type 9>>",
    }));
    expect(bad.documentSecurityStore?.type).toBeUndefined();
    expect(bad.warnings.join(" ")).toContain("DSS /Type 不是名字");
  });

  test("raw entry counts expose bad entries", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Certs[20 0 R 99 0 R 7]/OCSPs 42"
        + "/VRI<</AB12<</Cert[98 0 R]/TS 97 0 R>>>>>>",
      extraObjects: streamObj(20, "c"),
    }));
    const d = r.documentSecurityStore;
    expect(d?.certificates).toBe(1);
    expect(d?.certificateEntryCount).toBe(3);
    expect(d?.ocspEntryCount).toBeUndefined();
    expect(d?.vri[0]?.certificates).toBe(0);
    expect(d?.vri[0]?.certificateEntryCount).toBe(1);
    expect(d?.vri[0]?.timestampObjectNum).toBeUndefined();
    expect(r.warnings.join(" ")).toContain("对象 99 不存在");
    expect(r.warnings.join(" ")).toContain("/OCSPs 不是数组");
    expect(r.warnings.join(" ")).toContain("/TS 对象 97 不存在");
  });

  test("missing refs distinguished from bad shapes", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Certs 91 0 R/VRI 92 0 R>>",
    }));
    expect(r.warnings.join(" ")).toContain("/Certs 引用缺失");
    expect(r.warnings.join(" ")).toContain("/VRI 引用缺失");
    expect(r.documentSecurityStore?.vriEntryCount).toBeUndefined();
    const r2 = extractPdfText(makePdf({
      catalogExtra: "/DSS<</VRI<</AB12 93 0 R>>>>",
    }));
    expect(r2.warnings.join(" "))
      .toContain("/VRI 条目 AB12 引用缺失");
    const r3 = extractPdfText(makePdf({ catalogExtra: "/DSS 94 0 R" }));
    expect(r3.documentSecurityStore).toBeUndefined();
    expect(r3.warnings.join(" ")).toContain("/DSS 引用缺失");
    const r4 = extractPdfText(makePdf({ catalogExtra: "/DSS 42" }));
    expect(r4.warnings.join(" ")).toContain("/DSS 形状不合");
  });

  test("no dss absent and custom keys capped at 100", () => {
    const r = extractPdfText(makePdf({}));
    expect(r.documentSecurityStore).toBeUndefined();
    const many = Array.from({ length: 105 }, (_, i) => `/K${i} ${i}`)
      .join("");
    const r2 = extractPdfText(makePdf({
      catalogExtra: `/DSS<<${many}>>`,
    }));
    expect(r2.documentSecurityStore?.customKeys?.length).toBe(100);
    expect(r2.warnings.join(" ")).toContain("未识别键超过 100 个");
  });

  test("inspect shows dss detail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch310-"));
    const file = join(dir, "dss.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/DSS 5 0 R",
      extraObjects:
        "5 0 obj<</Type/DSS/Certs[20 0 R]/Vendor(secret)"
        + "/VRI<</AB12<</Cert[]/TS 21 0 R/Extra(secret)>>>>>>endobj\n"
        + streamObj(20, "c") + streamObj(21, "ts"),
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("DSS #5");
    expect(out).toContain("DSS 安全存储 #5 [DSS]");
    expect(out).toContain("/Certs（内嵌） 原始 1 条");
    expect(out).toContain("/VRI（内嵌） 原始 1 条");
    expect(out).toContain("未识别键：Vendor（只列名）");
    expect(out).toContain("DSS VRI AB12（内嵌）");
    expect(out).toContain("时间戳 #21 2 字节");
    expect(out).toContain("未识别键：Extra（只列名）");
    expect(out).not.toContain("secret");
  });
});
