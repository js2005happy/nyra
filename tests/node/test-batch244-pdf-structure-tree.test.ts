// 第 244 批守卫：标记 PDF 结构树只读列明（假 PDF）。
// MarkInfo/Lang/RoleMap、StructElem 递归、MCID/MCR/OBJR、
// 成环/缺失/形状不合明示、无结构树不冒充。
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

const ROOT = "/MarkInfo<</Marked true>>/Lang(zh-CN)"
  + "/StructTreeRoot 10 0 R";

describe("batch244 pdf structure tree", () => {
  test("nested elements with alt actualtext mcid and page", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/RoleMap<</MyHeading/H1>>>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document/T(Root title)"
        + "/K[12 0 R 13 0 R]>>endobj\n"
        + "12 0 obj<</Type/StructElem/S/MyHeading/Pg 3 0 R"
        + "/Alt(heading alt)/K 0>>endobj\n"
        + "13 0 obj<</Type/StructElem/S/P/Lang(en)/ID(p1)"
        + "/C[/Body /First]/R 2/Pg 3 0 R"
        + "/K[<</Type/MCR/Pg 3 0 R/MCID 1>> 2]>>endobj\n",
    }));
    expect(r.marked).toBe(true);
    expect(r.documentLang).toBe("zh-CN");
    expect(r.structureRoleMap).toEqual({ MyHeading: "H1" });
    expect(r.structure).toHaveLength(3);
    expect(r.structure[0]).toMatchObject({
      depth: 0, type: "Document", title: "Root title",
    });
    expect(r.structure[1]).toMatchObject({
      depth: 1, type: "MyHeading", standardType: "H1",
      alt: "heading alt", page: 1,
      markedContent: [{ id: 0, page: 1 }],
    });
    expect(r.structure[2]).toMatchObject({
      depth: 1, type: "P", lang: "en", id: "p1",
      classes: ["Body", "First"], revision: 2, page: 1,
      markedContent: [{ id: 1, page: 1 }, { id: 2, page: 1 }],
    });
  });

  test("inline element actualtext expansion and objr", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K<</S/Figure"
        + "/Alt(chart)/ActualText(real text)/E(expanded)"
        + "/K<</Type/OBJR/Pg 3 0 R/Obj 42 0 R>>>>>>endobj\n",
    }));
    expect(r.structure).toHaveLength(1);
    expect(r.structure[0]).toMatchObject({
      depth: 0, type: "Figure", alt: "chart",
      actualText: "real text", expansion: "expanded",
      objectRefs: [{ objectNum: 42, page: 1 }],
    });
  });

  test("root k array and missing type unknown", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot"
        + "/K[<</S/H1/K 0>> <</K 1>>]>>endobj\n",
    }));
    expect(r.structure.map((e) => [e.depth, e.type]))
      .toEqual([[0, "H1"], [0, "Unknown"]]);
    expect(r.structure[1]?.markedContent).toEqual([{ id: 1 }]);
  });

  test("marked without struct tree root warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/MarkInfo<</Marked true>>",
    }));
    expect(r.marked).toBe(true);
    expect(r.structure).toEqual([]);
    expect(r.warnings.some((w) => w.includes("无 /StructTreeRoot")))
      .toBe(true);
  });

  test("no markinfo no structure stays silent", () => {
    const r = extractPdfText(makePdf());
    expect(r.marked).toBeUndefined();
    expect(r.documentLang).toBeUndefined();
    expect(r.structure).toEqual([]);
    expect(r.structureRoleMap).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("结构树"))).toBe(false);
  });

  test("cycle and missing child warned once each", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document"
        + "/K[11 0 R 99 0 R]>>endobj\n",
    }));
    expect(r.structure).toHaveLength(1);
    expect(r.warnings.some((w) => w.includes("重复出现"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在")))
      .toBe(true);
  });

  test("bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/MarkInfo<</Marked maybe>>/StructTreeRoot 10 0 R",
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/RoleMap 88 0 R"
        + "/K[5 <</Type/MCR>> <</Type/OBJR>>]>>endobj\n",
    }));
    expect(r.marked).toBeUndefined();
    expect(r.structure).toEqual([]);
    expect(r.warnings.some((w) => w.includes("/Marked 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("/RoleMap 形状不合")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("无所属元素"))).toBe(true);
  });

  test("inspect shows structure section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch244-"));
    const path = join(dir, "tagged.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document"
        + "/K<</S/Figure/Alt(chart alt)/Pg 3 0 R/K 0>>>>endobj\n",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("结构树：2 个元素（标记 PDF：是，文档语言 zh-CN");
    expect(out).toContain("## 结构树（标记 PDF，只列不改阅读顺序）");
    expect(out).toContain("Figure（第 1 页） Alt：chart alt MCID：0");
  });
});
