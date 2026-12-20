// 第 255 批守卫：PDF 文件结构（头偏移/二进制注释/%%EOF 与
// 增量更新/startxref/trailer Size·ID·Root/线性化字典，假 PDF）。
// 只列不修复不重写，坏形状明示，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

/** 拼一份带真 xref 表与 trailer 的假 PDF（对象 1..4）。 */
function makeXrefPdf(opts: {
  trailerExtra?: string;
  prefix?: string;
  binaryComment?: boolean;
  linearization?: (total: number) => string;
  appendUpdate?: string;
} = {}): Buffer {
  const build = (declared: number): string => {
    let body = (opts.prefix ?? "") + "%PDF-1.7\n"
      + (opts.binaryComment ? "%\xe2\xe3\xcf\xd3\n" : "")
      + (opts.linearization ? opts.linearization(declared) : "");
    const objects = [
      "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n",
      "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n",
      `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`,
    ];
    const offsets: number[] = [];
    for (const obj of objects) {
      offsets.push(body.length);
      body += obj;
    }
    const xrefPos = body.length;
    body += "xref\n0 5\n0000000000 65535 f \n"
      + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
      + `trailer<</Size 5/Root 1 0 R${opts.trailerExtra ?? ""}>>\n`
      + `startxref\n${xrefPos}\n%%EOF\n`;
    if (opts.appendUpdate) {
      const prev = xrefPos;
      const updateXref = body.length;
      body += "xref\n0 1\n0000000000 65535 f \n"
        + `trailer<</Size 5/Root 1 0 R/Prev ${prev}${opts.appendUpdate}>>\n`
        + `startxref\n${updateXref}\n%%EOF\n`;
    }
    return body;
  };
  let body = build(0);
  for (let i = 0; i < 4 && opts.linearization; i++) {
    const next = build(body.length);
    if (next.length === body.length) { body = next; break; }
    body = next;
  }
  return Buffer.from(body, "latin1");
}

describe("batch255 pdf file structure", () => {
  test("trailer size id root and binary comment listed", () => {
    const buf = makeXrefPdf({
      binaryComment: true,
      trailerExtra: "/ID[<0123456789abcdef0123456789abcdef>"
        + "<fedcba9876543210fedcba9876543210>]",
    });
    const r = extractPdfText(buf);
    expect(r.fileStructure).toEqual({
      fileBytes: buf.length,
      headerOffset: 0,
      binaryComment: true,
      eofMarkers: 1,
      incrementalUpdates: 0,
      startxrefCount: 1,
      lastStartxref: expect.any(Number),
      trailerSize: 5,
      trailerId: [
        "0123456789abcdef0123456789abcdef",
        "fedcba9876543210fedcba9876543210",
      ],
      rootObjectNum: 1,
    });
    expect(r.text).toContain("page text");
  });

  test("incremental update counted newest trailer wins", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/ID[<aaaa><bbbb>]",
      appendUpdate: "/ID[<aaaa><cccc>]",
    }));
    expect(r.fileStructure.eofMarkers).toBe(2);
    expect(r.fileStructure.incrementalUpdates).toBe(1);
    expect(r.fileStructure.startxrefCount).toBe(2);
    expect(r.fileStructure.trailerId).toEqual(["aaaa", "cccc"]);
    expect(r.xrefSections).toBe(2);
    expect(r.text).toContain("page text");
  });

  test("literal trailer id converted to hex", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/ID[(AB\\051)(\\x01\\x02)]".replace("\\x01", "\\001").replace("\\x02", "\\002"),
    }));
    expect(r.fileStructure.trailerId).toEqual(["414229", "0102"]);
  });

  test("bad trailer id shape warned not guessed", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/ID[<onlyone>]",
    }));
    expect(r.fileStructure.trailerId).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("trailer /ID 形状不合"))).toBe(true);
  });

  test("linearization dictionary listed", () => {
    const buf = makeXrefPdf({
      linearization: (total) =>
        `9 0 obj<</Linearized 1.0/L ${total}/H [100 20]/O 3/E 200/N 1/T 300>>endobj\n`,
    });
    const r = extractPdfText(buf);
    expect(r.fileStructure.linearization).toEqual({
      version: 1,
      declaredLength: buf.length,
      hintOffsets: [100, 20],
      firstPageObject: 3,
      firstPageEnd: 200,
      pageCount: 1,
      mainXrefOffset: 300,
    });
    expect(r.warnings.some((w) => w.includes("线性化字典 /L"))).toBe(false);
  });

  test("linearization length mismatch and bad hint warned", () => {
    const r = extractPdfText(makeXrefPdf({
      linearization: () =>
        "9 0 obj<</Linearized 1.0/L 999999/H [1 2 3]>>endobj\n",
    }));
    expect(r.fileStructure.linearization?.declaredLength).toBe(999999);
    expect(r.fileStructure.linearization?.hintOffsets).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("与文件实际长度"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/H 形状不合"))).toBe(true);
  });

  test("header prefix and missing eof warned", () => {
    const body = "junk\n%PDF-1.7\n"
      + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`;
    const r = extractPdfText(Buffer.from(body, "latin1"));
    expect(r.fileStructure.headerOffset).toBe(5);
    expect(r.fileStructure.eofMarkers).toBe(0);
    expect(r.fileStructure.incrementalUpdates).toBe(0);
    expect(r.fileStructure.startxrefCount).toBe(0);
    expect(r.fileStructure.lastStartxref).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("未找到行首 %%EOF"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("头前有 5 字节前缀"))).toBe(true);
  });

  test("inspect shows file structure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch255-"));
    const path = join(dir, "a.pdf");
    writeFileSync(path, makeXrefPdf({
      trailerExtra: "/ID[<aaaa><bbbb>]",
      appendUpdate: "/ID[<aaaa><cccc>]",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("文件结构：");
    expect(out).toContain("增量更新 1 次");
    expect(out).toContain("## 文件结构（只列不修复不重写）");
    expect(out).toContain("trailer ID：永久 aaaa，当前 cccc");
    expect(out).toContain("trailer Root：#1");
  });
});
