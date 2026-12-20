// 第 256 批守卫：PDF 加密字典清单与精确定位（假 PDF）。
// 只认最新 trailer /Encrypt，正文提及不算；只列参数、
// 密钥材料只报字节数不导出、不试密码不解密。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describePdfEncryption, extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";
const OWNER = "owner-secret-bytes-0123456789abc"; // 32 字节
const USER = "user-secret-bytes-0123456789abcd"; // 32 字节

function basePdf(extraObjects: string, trailer: string, content = CONTENT): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
    + `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`
    + extraObjects
    + `trailer<<${trailer}>>\n%%EOF\n`,
    "latin1",
  );
}

describe("batch256 pdf encryption", () => {
  test("standard handler listed with permission bits and key byte counts only", () => {
    // P=-1580：位 3/5/9/12 开（打印/复制/填表/高清打印），其余关。
    const buf = basePdf(
      `6 0 obj<</Filter/Standard/V 5/R 6/Length 256/P -1580`
      + `/O(${OWNER})/U(${USER})/OE<${"ab".repeat(32)}>/UE<${"cd".repeat(32)}>`
      + `/Perms<${"ef".repeat(16)}>>>endobj\n`,
      "/Encrypt 6 0 R",
    );
    const enc = describePdfEncryption(buf);
    expect(enc).toEqual({
      objectNum: 6,
      filter: "Standard",
      version: 5,
      revision: 6,
      lengthBits: 256,
      permissionsRaw: -1580,
      permissions: {
        print: true, modify: false, copy: true, annotate: false,
        fillForms: true, extractAccessibility: false,
        assemble: false, printHighQuality: true,
      },
      cryptFilters: [],
      ownerKeyBytes: 32,
      userKeyBytes: 32,
      ownerEncryptionKeyBytes: 32,
      userEncryptionKeyBytes: 32,
      permsBytes: 16,
      warnings: [],
    });
    const json = JSON.stringify(enc);
    expect(json).not.toContain(OWNER);
    expect(json).not.toContain(USER);
    expect(json).not.toContain("abab");
    expect(() => extractPdfText(buf)).toThrow("已加密");
    expect(() => extractPdfText(buf)).toThrow("Filter=Standard");
    expect(() => extractPdfText(buf)).toThrow("V=5");
    expect(() => extractPdfText(buf)).not.toThrow(OWNER);
  });

  test("crypt filters and metadata flag listed", () => {
    const buf = basePdf(
      "6 0 obj<</Filter/Standard/V 4/R 4/Length 128/P -4"
      + "/EncryptMetadata false/StmF/StdCF/StrF/Identity/EFF/EFCF"
      + "/CF<</StdCF<</CFM/AESV2/Length 16/AuthEvent/DocOpen>>"
      + "/EFCF<</CFM/V2/Length 16/AuthEvent/EFOpen>>>>>>endobj\n",
      "/Encrypt 6 0 R",
    );
    const enc = describePdfEncryption(buf);
    expect(enc?.encryptMetadata).toBe(false);
    expect(enc?.streamFilter).toBe("StdCF");
    expect(enc?.stringFilter).toBe("Identity");
    expect(enc?.embeddedFileFilter).toBe("EFCF");
    expect(enc?.cryptFilters).toEqual([
      { name: "StdCF", method: "AESV2", lengthBytes: 16, authEvent: "DocOpen" },
      { name: "EFCF", method: "V2", lengthBytes: 16, authEvent: "EFOpen" },
    ]);
    expect(enc?.permissions?.print).toBe(true);
  });

  test("encrypt mention in content is not encryption", () => {
    const buf = basePdf("", "/Info 5 0 R",
      "BT (see /Encrypt dictionary) Tj ET");
    expect(describePdfEncryption(buf)).toBeNull();
    expect(extractPdfText(buf).text).toContain("/Encrypt");
  });

  test("latest trailer wins over earlier incremental trailer", () => {
    const encObj = "6 0 obj<</Filter/Standard/V 2/R 3/Length 40/P -64>>endobj\n";
    const added = Buffer.from(
      basePdf(encObj, "/Root 1 0 R").toString("latin1")
      + "trailer<</Encrypt 6 0 R>>\n%%EOF\n",
      "latin1",
    );
    expect(describePdfEncryption(added)?.filter).toBe("Standard");
    const removed = Buffer.from(
      basePdf(encObj, "/Encrypt 6 0 R").toString("latin1")
      + "trailer<</Root 1 0 R>>\n%%EOF\n",
      "latin1",
    );
    expect(describePdfEncryption(removed)).toBeNull();
    expect(extractPdfText(removed).text).toContain("page text");
  });

  test("inline encrypt dict and missing object both explicit", () => {
    const inline = basePdf("", "/Encrypt<</Filter/Standard/V 1/R 2/P -64>>");
    const enc = describePdfEncryption(inline);
    expect(enc?.objectNum).toBeUndefined();
    expect(enc?.filter).toBe("Standard");
    expect(enc?.permissions?.copy).toBe(false);
    const missing = basePdf("", "/Encrypt 9 0 R");
    const enc2 = describePdfEncryption(missing);
    expect(enc2?.objectNum).toBe(9);
    expect(enc2?.warnings.join(" ")).toContain("不存在");
    expect(() => extractPdfText(missing)).toThrow("已加密");
    expect(() => extractPdfText(missing)).toThrow("加密参数未读");
  });

  test("bad shapes warned and fields omitted not guessed", () => {
    const buf = basePdf(
      "6 0 obj<</Filter 7/V/Standard/P (many)/O 42/CF 8"
      + "/EncryptMetadata maybe>>endobj\n",
      "/Encrypt 6 0 R",
    );
    const enc = describePdfEncryption(buf);
    expect(enc?.filter).toBeUndefined();
    expect(enc?.version).toBeUndefined();
    expect(enc?.permissions).toBeUndefined();
    expect(enc?.ownerKeyBytes).toBeUndefined();
    expect(enc?.encryptMetadata).toBeUndefined();
    expect(enc?.cryptFilters).toEqual([]);
    expect(enc?.warnings.length).toBeGreaterThanOrEqual(5);
  });

  test("pubsec recipients counted not exported", () => {
    const buf = basePdf(
      "6 0 obj<</Filter/PubSec/SubFilter/adbe.pkcs7.s5/V 4/R 4"
      + "/StmF/DefaultCryptFilter/StrF/DefaultCryptFilter"
      + "/CF<</DefaultCryptFilter<</CFM/AESV2/Length 16"
      + "/Recipients[<aabbcc><ddeeff>]>>>>>>endobj\n",
      "/Encrypt 6 0 R",
    );
    const enc = describePdfEncryption(buf);
    expect(enc?.filter).toBe("PubSec");
    expect(enc?.subFilter).toBe("adbe.pkcs7.s5");
    expect(enc?.cryptFilters).toEqual([
      { name: "DefaultCryptFilter", method: "AESV2", lengthBytes: 16, recipients: 2 },
    ]);
    expect(JSON.stringify(enc)).not.toContain("aabbcc");
  });

  test("inspect rejects with summary and no key material", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-inspect-enc-"));
    const p = join(d, "enc.pdf");
    writeFileSync(p, basePdf(
      `6 0 obj<</Filter/Standard/V 5/R 6/Length 256/P -4/O(${OWNER})>>endobj\n`,
      "/Encrypt 6 0 R",
    ));
    await expect(inspectPdf(p)).rejects.toThrow("已加密");
    await expect(inspectPdf(p)).rejects.toThrow("Filter=Standard");
    await expect(inspectPdf(p)).rejects.not.toThrow(OWNER);
  });
});
