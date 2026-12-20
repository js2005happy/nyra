// 第 276 批守卫：PDF 最新 trailer 其余字段（/Info 对象号、
// /Prev、/XRefStm 偏移原样、未识别键只列名，假 PDF）。
// 只列不应用，坏形状明示警告不猜，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

const CONTENT = "BT (page text) Tj ET";

/** 拼一份带真 xref 表与 trailer 的假 PDF（对象 1..5）。 */
function makeXrefPdf(opts: {
  trailerExtra?: string;
  appendUpdate?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n";
  const objects = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n",
    "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n",
    `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`,
    "5 0 obj<</Title(Trailer Test)>>endobj\n",
  ];
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  body += "xref\n0 6\n0000000000 65535 f \n"
    + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer<</Size 6/Root 1 0 R${opts.trailerExtra ?? ""}>>\n`
    + `startxref\n${xrefPos}\n%%EOF\n`;
  if (opts.appendUpdate) {
    const updateXref = body.length;
    body += "xref\n0 1\n0000000000 65535 f \n"
      + `trailer<</Size 6/Root 1 0 R/Prev ${xrefPos}${opts.appendUpdate}>>\n`
      + `startxref\n${updateXref}\n%%EOF\n`;
  }
  return Buffer.from(body, "latin1");
}

describe("batch276 pdf trailer extras", () => {
  test("info object and custom keys listed, values not leaked", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/Info 5 0 R/VendorKey(secret-value)",
    }));
    expect(r.fileStructure.infoObjectNum).toBe(5);
    expect(r.fileStructure.trailerCustomKeys).toEqual(["VendorKey"]);
    expect(JSON.stringify(r.fileStructure)).not.toContain("secret-value");
    expect(r.text).toContain("page text");
  });

  test("incremental prev listed, newest trailer wins", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/Info 5 0 R/OldKey(x)",
      appendUpdate: "/Info 5 0 R/NewKey(y)",
    }));
    expect(r.fileStructure.prevOffset).toBeGreaterThan(0);
    expect(r.fileStructure.prevOffset)
      .toBeLessThan(r.fileStructure.lastStartxref as number);
    expect(r.fileStructure.infoObjectNum).toBe(5);
    expect(r.fileStructure.trailerCustomKeys).toEqual(["NewKey"]);
  });

  test("xrefstm offset listed as declared", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/XRefStm 12345",
    }));
    expect(r.fileStructure.xrefStmOffset).toBe(12345);
    expect(r.warnings.some((w) => w.includes("/XRefStm 补充段未能解析")))
      .toBe(true);
  });

  test("bad shapes warned and omitted", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/Info/NotARef/Prev -1/XRefStm/NotANumber",
    }));
    expect(r.fileStructure.infoObjectNum).toBeUndefined();
    expect(r.fileStructure.prevOffset).toBeUndefined();
    expect(r.fileStructure.xrefStmOffset).toBeUndefined();
    for (const key of ["Info", "Prev", "XRefStm"]) {
      expect(r.warnings.some((w) => w.includes(`trailer /${key}`)))
        .toBe(true);
    }
  });

  test("fallback last trailer extras listed without xref", () => {
    const body = "%PDF-1.7\n"
      + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
      + `4 0 obj<</Length ${CONTENT.length}>>stream\n${CONTENT}\nendstream endobj\n`
      + "5 0 obj<</Title(Fallback)>>endobj\n"
      + "trailer<</Size 6/Root 1 0 R/Info 5 0 R/Prev 42/VendorKey(x)>>\n"
      + "%%EOF\n";
    const r = extractPdfText(Buffer.from(body, "latin1"));
    expect(r.fileStructure.infoObjectNum).toBe(5);
    expect(r.fileStructure.prevOffset).toBe(42);
    expect(r.fileStructure.trailerCustomKeys).toEqual(["VendorKey"]);
    expect(r.text).toContain("page text");
  });

  test("custom keys capped at 100 with truncation warning", () => {
    const extra = Array.from({ length: 105 },
      (_, i) => `/Vendor${i}(v)`).join("");
    const r = extractPdfText(makeXrefPdf({ trailerExtra: extra }));
    expect(r.fileStructure.trailerCustomKeys?.length).toBe(100);
    expect(r.warnings.some((w) => w.includes("trailer 未识别键超过 100")))
      .toBe(true);
  });

  test("known xref stream keys are not custom", () => {
    const r = extractPdfText(makeXrefPdf({
      trailerExtra: "/Type/XRef/W[1 4 1]/Index[0 6]"
        + "/Filter/FlateDecode/Length 10",
    }));
    expect(r.fileStructure.trailerCustomKeys).toBeUndefined();
  });

  test("inspect shows trailer extras", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch276-"));
    const path = join(dir, "a.pdf");
    writeFileSync(path, makeXrefPdf({
      trailerExtra: "/Info 5 0 R/OldKey(x)",
      appendUpdate: "/Info 5 0 R/NewKey(y)",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("trailer Info：#5");
    expect(out).toContain("trailer Prev：上一 xref 段偏移");
    expect(out).toContain("trailer 未识别键：NewKey");
  });
});
