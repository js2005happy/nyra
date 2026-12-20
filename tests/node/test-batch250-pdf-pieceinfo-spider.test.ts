// 第 250 批守卫：Catalog /PieceInfo 应用私有数据、
// /SpiderInfo 网页捕获（假 PDF）。私有内容/POST 数据/
// 请求头不导出，私有流不冒充正文，坏形状明示不猜，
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

describe("batch250 pdf pieceinfo spiderinfo", () => {
  test("pieceinfo listed without private content", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo<</MyApp 10 0 R/OtherApp"
        + "<</LastModified(D:20261217)/Private(plain-secret)"
        + "/FutureKey(kept)>>>>",
      extraObjects:
        "10 0 obj<</LastModified(D:20261218093000+08'00')"
        + "/Private<</Token(private-secret)/Nested[1 2]>>>>endobj\n",
    }));
    expect(r.pieceInfo).toHaveLength(2);
    expect(r.pieceInfo[0]).toEqual({
      application: "MyApp",
      objectNum: 10,
      lastModified: "2026-12-18T09:30:00+08:00",
      hasPrivate: true,
      privateKind: "dict",
    });
    expect(r.pieceInfo[1]).toEqual({
      application: "OtherApp",
      inline: true,
      lastModified: "2026-12-17",
      hasPrivate: true,
      privateKind: "string",
      custom: { FutureKey: "kept" },
      customKeys: ["FutureKey"],
    });
    expect(JSON.stringify(r.pieceInfo)).not.toContain("private-secret");
    expect(JSON.stringify(r.pieceInfo)).not.toContain("plain-secret");
    expect(r.text).toContain("page text");
  });

  test("private stream counted and excluded from text", () => {
    const secret = "BT (private secret) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo<</MyApp<</LastModified(D:20261218)"
        + "/Private 20 0 R>>>>",
      extraObjects: streamObj(20, secret),
    }));
    expect(r.pieceInfo[0]).toEqual({
      application: "MyApp",
      inline: true,
      lastModified: "2026-12-18",
      hasPrivate: true,
      privateKind: "stream",
      privateObjectNum: 20,
      privateBytes: secret.length,
    });
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("private secret");
  });

  test("pieceinfo bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo<</Missing 98 0 R/BadDate"
        + "<</LastModified 42/Private 97 0 R>>/NotDict 7>>",
    }));
    expect(r.pieceInfo.map((p) => p.application))
      .toEqual(["Missing", "BadDate", "NotDict"]);
    expect(r.pieceInfo[0]?.objectNum).toBe(98);
    expect(r.pieceInfo[1]?.lastModified).toBeUndefined();
    expect(r.pieceInfo[1]?.privateObjectNum).toBe(97);
    expect(r.warnings.some((w) => w.includes("/Missing 对象 98 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/LastModified 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/Private 对象 97 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/NotDict 不是字典")))
      .toBe(true);
    const bad = extractPdfText(makePdf({ catalogExtra: "/PieceInfo 42" }));
    expect(bad.pieceInfo).toEqual([]);
    expect(bad.warnings.some((w) => w.includes("/PieceInfo 不是字典")))
      .toBe(true);
  });

  test("spider commands listed without post data or headers", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/SpiderInfo<</V 1.0/C[10 0 R"
        + "<</URL(https://example.org/b)/L 0/F 1>>]/FutureKey(kept)>>",
      extraObjects:
        "10 0 obj<</URL(https://example.org/a)/L 2/F 5"
        + "/P(user=alice&pw=post-secret)"
        + "/CT(application/x-www-form-urlencoded)"
        + "/H(Cookie: session=header-secret)"
        + "/FutureCmd(kept)>>endobj\n",
    }));
    expect(r.spiderInfo?.version).toBe("1");
    expect(r.spiderInfo?.custom).toEqual({ FutureKey: "kept" });
    expect(r.spiderInfo?.commands).toHaveLength(2);
    expect(r.spiderInfo?.commands[0]).toEqual({
      objectNum: 10,
      url: "https://example.org/a",
      levels: 2,
      flags: 5,
      contentType: "application/x-www-form-urlencoded",
      hasPostData: true,
      postDataChars: "user=alice&pw=post-secret".length,
      hasHeaders: true,
      headersChars: "Cookie: session=header-secret".length,
      custom: { FutureCmd: "kept" },
      customKeys: ["FutureCmd"],
    });
    expect(r.spiderInfo?.commands[1]).toEqual({
      inline: true,
      url: "https://example.org/b", levels: 0, flags: 1,
    });
    expect(JSON.stringify(r.spiderInfo)).not.toContain("post-secret");
    expect(JSON.stringify(r.spiderInfo)).not.toContain("header-secret");
    expect(r.text).toContain("page text");
  });

  test("spider bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/SpiderInfo<</V(one)/C[98 0 R 42"
        + "<</URL 7/L -1/F 1.5/P 42>>]>>",
    }));
    expect(r.spiderInfo?.version).toBeUndefined();
    expect(r.spiderInfo?.commands).toHaveLength(2);
    expect(r.spiderInfo?.commands[0]).toEqual({ objectNum: 98 });
    expect(r.spiderInfo?.commands[1]?.url).toBeUndefined();
    expect(r.spiderInfo?.commands[1]?.levels).toBeUndefined();
    expect(r.spiderInfo?.commands[1]?.flags).toBeUndefined();
    expect(r.spiderInfo?.commands[1]?.hasPostData).toBe(true);
    expect(r.spiderInfo?.commands[1]?.postDataChars).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/SpiderInfo /V 不是数字")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("命令对象 98 不存在")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/C 条目不是命令字典")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("命令 /URL 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("命令 /L 不是非负整数")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("命令 /F 不是非负整数")))
      .toBe(true);
    const bad = extractPdfText(makePdf({
      catalogExtra: "/SpiderInfo<</V 1.0/C 42>>",
    }));
    expect(bad.spiderInfo?.commands).toEqual([]);
    expect(bad.warnings.some((w) => w.includes("/SpiderInfo /C 不是数组")))
      .toBe(true);
  });

  test("nested private stream excluded from text", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/PieceInfo<</MyApp<</Private<</Blob 20 0 R>>>>>>",
      extraObjects: streamObj(20, "BT (nested secret) Tj ET"),
    }));
    expect(r.pieceInfo[0]?.privateKind).toBe("dict");
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("nested secret");
  });

  test("absent pieceinfo and spiderinfo default empty", () => {
    const r = extractPdfText(makePdf());
    expect(r.pieceInfo).toEqual([]);
    expect(r.spiderInfo).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("PieceInfo"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("SpiderInfo"))).toBe(false);
  });

  test("inspect shows pieceinfo and spiderinfo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch250-"));
    const file = join(dir, "capture.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/PieceInfo<</MyApp<</LastModified(D:20261218)"
        + "/Private(private-secret)>>>>"
        + "/SpiderInfo<</V 1.0/C[<</URL(https://example.org/a)"
        + "/L 2/F 5/P(post-secret)>>]>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("应用私有数据 1 个（只列不导出）");
    expect(out).toContain("网页捕获命令 1 条（只列不抓取）");
    expect(out).toContain("应用私有数据 MyApp（内嵌） 最后修改：2026-12-18");
    expect(out).toContain("私有数据：有（string；只列不导出）");
    expect(out).toContain("网页捕获（内嵌） 版本 1 命令 1 条（C（内嵌数组） 原始 1 条）（只列不抓取）");
    expect(out).toContain(
      "网页捕获命令（内嵌） https://example.org/a 层级 2 标志 5");
    expect(out).toContain("POST 数据 11 字（不导出）");
    expect(out).not.toContain("private-secret");
    expect(out).not.toContain("post-secret");
  });
});
