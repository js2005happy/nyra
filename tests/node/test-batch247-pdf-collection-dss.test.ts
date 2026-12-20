// 第 247 批守卫：Catalog /Collection 作品集与 /DSS 文档
// 安全存储只读列明（假 PDF）。Schema/Sort/Colors/Split
// 类型校验、未知枚举原样列、DSS 证书等只计数不导出且
// 流不冒充正文、VRI/TU/TS 不猜。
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

describe("batch247 pdf collection and dss", () => {
  test("collection schema initial view and sort", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Type/Collection"
        + "/Schema<</FileName<</Type/F/N(File)/O 0/V true>>"
        + "/Size<</Type/Size/N(Size)/O 1>>"
        + "/Desc<</Type/Desc/N(Description)/O 2/V false>>>>"
        + "/D(report.pdf)/View/T"
        + "/Sort<</S[/FileName/Size]/A[true false]>>>>",
    }));
    expect(r.collection).toEqual({
      inline: true,
      type: "Collection",
      schemaInline: true,
      schemaFieldCount: 3,
      schema: [
        { name: "FileName", inline: true, type: "F", displayName: "File", order: 0, visible: true },
        { name: "Size", inline: true, type: "Size", displayName: "Size", order: 1 },
        { name: "Desc", inline: true, type: "Desc", displayName: "Description", order: 2, visible: false },
      ],
      initialDocument: "report.pdf",
      view: "T",
      sortFields: ["FileName", "Size"],
      sortAscending: [true, false],
      sortInline: true,
    });
    expect(r.documentSecurityStore).toBeUndefined();
  });

  test("collection colors split navigator and unknown view", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</View/X"
        + "/Navigator<</Layout/FreeText>>"
        + "/Colors<</Background[1 1 1]/PrimaryText[0 0 0.5]>>"
        + "/Split<</Direction/V/Position 30>>>>",
    }));
    expect(r.collection?.view).toBe("X");
    expect(r.collection?.navigatorLayout).toBe("FreeText");
    expect(r.collection?.colors).toEqual({
      Background: [1, 1, 1], PrimaryText: [0, 0, 0.5],
    });
    expect(r.collection?.splitDirection).toBe("V");
    expect(r.collection?.splitPosition).toBe(30);
    expect(r.warnings.some((w) => w.includes("/View")
      && w.includes("/X"))).toBe(true);
  });

  test("collection bad shapes warned and ignored", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Collection<</Schema<</A 42"
        + "/B<</Type 9/N 7/O x/V yes>>>>"
        + "/D 5/View 3/Sort<</S 9/A yes>>"
        + "/Colors<</Background[2 0 0]/Mystery[0 0 0]>>"
        + "/Split<</Direction/Q/Position wide>>>>",
    }));
    expect(r.collection?.schema).toEqual([{ name: "B", inline: true }]);
    expect(r.collection?.colorsCustomKeys).toEqual(["Mystery"]);
    expect(r.collection?.initialDocument).toBeUndefined();
    expect(r.collection?.view).toBeUndefined();
    expect(r.collection?.sortFields).toBeUndefined();
    expect(r.collection?.sortAscending).toBeUndefined();
    expect(r.collection?.colors).toBeUndefined();
    expect(r.collection?.splitDirection).toBe("Q");
    expect(r.collection?.splitPosition).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("字段 A 形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Type 不是名字"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("RGB 三元组"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("未知键 /Mystery"))).toBe(true);
    const r2 = extractPdfText(makePdf({ catalogExtra: "/Collection 42" }));
    expect(r2.collection).toBeUndefined();
    expect(r2.warnings.some((w) => w.includes("/Collection 形状不合")))
      .toBe(true);
  });

  test("dss counts bytes and streams not page text", () => {
    const cert = "BT (cert fake) Tj ET";
    const ocsp = "ocsp-bytes";
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Certs[20 0 R 21 0 R]/OCSPs[22 0 R]/CRLs[]>>",
      extraObjects: streamObj(20, cert) + streamObj(21, "cert2")
        + streamObj(22, ocsp),
    }));
    expect(r.documentSecurityStore).toEqual({
      inline: true,
      certificates: 2,
      certificateBytes: cert.length + 5,
      ocsps: 1,
      ocspBytes: ocsp.length,
      crls: 0,
      crlBytes: 0,
      certsInline: true,
      certificateEntryCount: 2,
      ocspsInline: true,
      ocspEntryCount: 1,
      crlsInline: true,
      crlEntryCount: 0,
      vri: [],
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("cert fake");
    expect(r.collection).toBeUndefined();
  });

  test("dss vri entries with tu and timestamp bytes", () => {
    const ts = "timestamp-token";
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</VRI<</AB12CD<</Cert[20 0 R]/OCSP[]/CRL[21 0 R]"
        + "/TU(D:20261218090000Z)/TS 22 0 R>>>>>>",
      extraObjects: streamObj(20, "c") + streamObj(21, "r")
        + streamObj(22, ts),
    }));
    expect(r.documentSecurityStore?.vri).toEqual([{
      key: "AB12CD",
      inline: true,
      certificates: 1,
      ocsps: 0,
      crls: 1,
      certificateEntryCount: 1,
      ocspEntryCount: 0,
      crlEntryCount: 1,
      updated: "2026-12-18T09:00:00Z",
      timestampObjectNum: 22,
      timestampBytes: ts.length,
    }]);
    expect(r.text).not.toContain("timestamp-token");
  });

  test("dss bad shapes missing and non-stream warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/DSS<</Certs[99 0 R 23 0 R 7]/OCSPs 42"
        + "/VRI<</KEY1 42/KEY2<</TU 9/TS 98 0 R>>>>>>",
      extraObjects: "23 0 obj<</Type/NotStream>>endobj\n",
    }));
    expect(r.documentSecurityStore?.certificates).toBe(0);
    expect(r.documentSecurityStore?.ocsps).toBe(0);
    expect(r.documentSecurityStore?.vri).toEqual([{
      key: "KEY2", inline: true, certificates: 0, ocsps: 0, crls: 0,
    }]);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("无流数据"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("不是流引用"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/OCSPs 不是数组"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("条目 KEY1 形状不合")))
      .toBe(true);
    const r2 = extractPdfText(makePdf({ catalogExtra: "/DSS 42" }));
    expect(r2.documentSecurityStore).toBeUndefined();
    expect(r2.warnings.some((w) => w.includes("/DSS 形状不合"))).toBe(true);
  });

  test("no collection or dss stays undefined", () => {
    const r = extractPdfText(makePdf());
    expect(r.collection).toBeUndefined();
    expect(r.documentSecurityStore).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("Collection"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("DSS"))).toBe(false);
  });

  test("inspect shows collection and dss", async () => {
    const pdf = makePdf({
      catalogExtra: "/Collection<</Schema<</FileName<</Type/F/N(File)>>>>"
        + "/D(a.pdf)/View/D/Sort<</S/FileName/A true>>>>"
        + "/DSS<</Certs[20 0 R]/VRI<</AB12<</Cert[20 0 R]>>>>>>",
      extraObjects: streamObj(20, "cert"),
    });
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch247-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, pdf);
    const out = await inspectPdf(path);
    expect(out).toContain("作品集（内嵌）字段 1 个");
    expect(out).toContain("DSS（内嵌）证书 1 张");
    expect(out).toContain("作品集（内嵌） Schema 原始 1 个字段（内嵌） 视图 D");
    expect(out).toContain("初始条目：a.pdf");
    expect(out).toContain("作品集字段 FileName（内嵌） [F]");
    expect(out).toContain("DSS 安全存储");
    expect(out).toContain("DSS VRI AB12");
    expect(out).toContain("只计数不导出不验证");
  });
});
