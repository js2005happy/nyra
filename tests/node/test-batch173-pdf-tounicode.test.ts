// 第 173 批守卫：pdfText 接 ToUnicode CMap（本地构造假 PDF）。
// 覆盖：字体名→ToUnicode 定位、十六进制/TJ 按 CMap 解中文、
// CMap 字体下 ASCII 字面量回退、映射不到跳过计数、无字体名
// 映射明示警告、knowledge 旧路径再导出不变。不假装 OCR 已通。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";
import { parseToUnicodeCMap as fromKnowledge } from "../../src/knowledge.ts";
import { parseToUnicodeCMap as fromLeaf } from "../../src/pdfCmap.ts";

const CMAP = [
  "/CIDInit /ProcSet findresource begin",
  "12 dict begin begincmap",
  "1 begincodespacerange <0000> <FFFF> endcodespacerange",
  "3 beginbfchar",
  "<0001> <4E2D>", // 中
  "<0002> <6587>", // 文
  "<0003> <62A5>", // 报
  "endbfchar",
  "1 beginbfrange <0010> <0012> <4E00> endbfrange", // 一 丁 丂（连续码点）
  "endcmap end end",
].join("\n");

function fakePdf(content: string, opts: { resources?: boolean } = {}): Buffer {
  const contentStream = deflateSync(Buffer.from(content, "latin1"));
  const cmapStream = deflateSync(Buffer.from(CMAP, "latin1"));
  const resources = opts.resources === false
    ? ""
    : "/Resources<</Font<</F1 5 0 R /F2 8 0 R>>>>";
  const head = Buffer.from(
    "%PDF-1.7\n"
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R${resources}>>endobj\n`
    + `4 0 obj<</Length ${contentStream.length}/Filter/FlateDecode>>stream\n`,
    "latin1",
  );
  const mid = Buffer.from(
    "\nendstream endobj\n"
    + "5 0 obj<</Type/Font/Subtype/Type0/BaseFont/ABCDEE+SimSun/Encoding/Identity-H/ToUnicode 7 0 R>>endobj\n"
    + `7 0 obj<</Length ${cmapStream.length}/Filter/FlateDecode>>stream\n`,
    "latin1",
  );
  const tail = Buffer.from(
    "\nendstream endobj\n"
    + "8 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n%%EOF\n",
    "latin1",
  );
  return Buffer.concat([head, contentStream, mid, cmapStream, tail]);
}

describe("batch173 pdf tounicode", () => {
  test("hex Tj/TJ decode via font ToUnicode CMap (bfchar + bfrange)", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 24 Tf <000100020003> Tj T* [<0010> -300 <00110012>] TJ ET",
    ));
    expect(r.toUnicodeCmaps).toBe(1);
    expect(r.text).toContain("中文报");
    expect(r.text).toContain("一 丁丂");
    expect(r.warnings.join(" ")).not.toContain("未能定位");
  });

  test("ascii literal under cmap font falls back; unmapped glyphs skipped with warning", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf (Revenue) Tj <00FF00FE> Tj <0001> Tj ET",
    ));
    expect(r.text).toContain("Revenue");
    expect(r.text).toContain("中");
    expect(r.warnings.join(" ")).toContain("未能按 ToUnicode/Differences 映射");
  });

  test("font switch: non-cmap font keeps latin1 decoding", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf <00010002> Tj /F2 12 Tf (plain) Tj ET",
    ));
    expect(r.text).toContain("中文");
    expect(r.text).toContain("plain");
  });

  test("ToUnicode present but no resources mapping: explicit warning, no fake decode", () => {
    const r = extractPdfText(fakePdf("BT /F1 12 Tf (plain) Tj ET", { resources: false }));
    expect(r.toUnicodeCmaps).toBe(1);
    expect(r.text).toContain("plain");
    expect(r.warnings.join(" ")).toContain("未能定位字体名映射");
  });

  test("knowledge re-export and leaf parser are the same function", () => {
    expect(fromKnowledge).toBe(fromLeaf);
    const { map, codeSize } = fromLeaf(CMAP);
    expect(codeSize).toBe(2);
    expect(map.get(1)).toBe("中");
    expect(map.get(0x11)).toBe("丁");
  });
});
