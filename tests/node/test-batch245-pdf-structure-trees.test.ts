// 第 245 批守卫：结构树 ClassMap/ParentTree/IDTree 只读列明（假 PDF）。
// 属性类解析与 /A 合并、数字树/名字树递归、页键对照、
// 未挂树明示、重复/成环/形状不合不猜。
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
  pageExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${opts.pageExtra ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const ROOT = "/MarkInfo<</Marked true>>/StructTreeRoot 10 0 R";

describe("batch245 pdf structure classmap parenttree idtree", () => {
  test("classmap resolves classes and element A overrides", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ClassMap<</Body<</O/Layout/TextAlign/Center"
        + "/SpaceAfter 6>>/First<</O/Layout/Indent 12>>>>>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/P/C[/Body /First]"
        + "/A<</O/Layout/TextAlign/Start/LineHeight 1.2>>/K 0>>endobj\n",
    }));
    expect(r.structureClassMap).toEqual([
      {
        name: "Body",
        attributes: { O: "Layout", TextAlign: "Center", SpaceAfter: "6" },
        attributeObjects: [{
          inline: true, owner: "Layout", keys: ["O", "TextAlign", "SpaceAfter"],
        }],
      },
      {
        name: "First",
        attributes: { O: "Layout", Indent: "12" },
        attributeObjects: [{
          inline: true, owner: "Layout", keys: ["O", "Indent"],
        }],
      },
    ]);
    expect(r.structure[0]).toMatchObject({
      type: "P", objectNum: 11, classes: ["Body", "First"],
      attributes: {
        O: "Layout", TextAlign: "Start", SpaceAfter: "6",
        Indent: "12", LineHeight: "1.2",
      },
    });
  });

  test("classmap array dicts revision numbers and unknown class", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ClassMap<</Box[<</O/Layout/BBox[0 0 100 50]>> 2"
        + "<</BorderStyle/Solid>>]>>>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Figure/C[/Box /Nope]/K 0>>endobj\n",
    }));
    expect(r.structureClassMap?.[0]?.attributes).toEqual({
      O: "Layout", BBox: "0, 0, 100, 50", BorderStyle: "Solid",
    });
    expect(r.structure[0]?.attributes?.BorderStyle).toBe("Solid");
    expect(r.warnings.some((w) => w.includes("属性类 Nope 不在 ClassMap")))
      .toBe(true);
  });

  test("parenttree nums slots null and page key", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      pageExtra: "/StructParents 0",
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ParentTree<</Nums[0[12 0 R null 13 0 R] 7 14 0 R]>>"
        + "/ParentTreeNextKey 8>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document/K[12 0 R 13 0 R]>>endobj\n"
        + "12 0 obj<</Type/StructElem/S/H1/Pg 3 0 R/K 0>>endobj\n"
        + "13 0 obj<</Type/StructElem/S/P/Pg 3 0 R/K 2>>endobj\n"
        + "14 0 obj<</Type/StructElem/S/Link/Pg 3 0 R/K 0>>endobj\n",
    }));
    expect(r.structureParentTreeNextKey).toBe(8);
    expect(r.structureParentTree).toEqual([
      {
        key: 0, page: 1,
        elements: [
          { objectNum: 12, type: "H1", page: 1, inTree: true },
          null,
          { objectNum: 13, type: "P", page: 1, inTree: true },
        ],
      },
      {
        key: 7,
        elements: [{ objectNum: 14, type: "Link", page: 1, inTree: false }],
      },
    ]);
  });

  test("parenttree kids recursion duplicate key first wins", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ParentTree<</Kids[20 0 R 21 0 R]>>>>endobj\n"
        + "20 0 obj<</Nums[0[11 0 R]]>>endobj\n"
        + "21 0 obj<</Nums[0[12 0 R] 1[12 0 R]]>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document/K 12 0 R>>endobj\n"
        + "12 0 obj<</Type/StructElem/S/P/K 0>>endobj\n",
    }));
    expect(r.structureParentTree.map((e) => e.key)).toEqual([0, 1]);
    expect(r.structureParentTree[0]?.elements[0]?.objectNum).toBe(11);
    expect(r.warnings.some((w) => w.includes("ParentTree 键 0 重复")))
      .toBe(true);
  });

  test("idtree names kids and id mismatch warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/IDTree<</Names[(doc) 11 0 R]/Kids[20 0 R]>>>>endobj\n"
        + "20 0 obj<</Names[(para) 12 0 R (ghost) 99 0 R]>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document/ID(doc)/K 12 0 R>>endobj\n"
        + "12 0 obj<</Type/StructElem/S/P/ID(other)/Pg 3 0 R/K 0>>endobj\n",
    }));
    expect(r.structureIdTree).toEqual([
      { id: "doc", objectNum: 11, type: "Document", inTree: true },
      { id: "para", objectNum: 12, type: "P", page: 1, inTree: true },
      { id: "ghost", objectNum: 99, inTree: false },
    ]);
    expect(r.warnings.some((w) => w.includes("IDTree 键 para 与元素 /ID other 不一致")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("对象 99 不存在"))).toBe(true);
  });

  test("bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ClassMap 88 0 R"
        + "/ParentTree<</Nums[-1[11 0 R] 2]>>"
        + "/IDTree<</Names[5 11 0 R (x)]>>"
        + "/ParentTreeNextKey -3>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document/K 0>>endobj\n",
    }));
    expect(r.structureClassMap).toBeUndefined();
    expect(r.structureParentTree).toEqual([]);
    expect(r.structureIdTree).toEqual([]);
    expect(r.structureParentTreeNextKey).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/ClassMap 形状不合"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("ParentTree 键不是非负整数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("IDTree 键不是非空字符串"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/ParentTreeNextKey 形状不合"))).toBe(true);
  });

  test("tree cycles warned and no trees stays empty", () => {
    const cyclic = extractPdfText(makePdf({
      catalogExtra: ROOT,
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ParentTree 20 0 R/IDTree 21 0 R>>endobj\n"
        + "20 0 obj<</Kids[20 0 R]/Nums[0[11 0 R]]>>endobj\n"
        + "21 0 obj<</Kids[21 0 R]/Names[(a) 11 0 R]>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/Document/ID(a)/K 0>>endobj\n",
    }));
    expect(cyclic.structureParentTree).toHaveLength(1);
    expect(cyclic.structureIdTree).toHaveLength(1);
    expect(cyclic.warnings.some((w) => w.includes("ParentTree 节点 20 成环"))).toBe(true);
    expect(cyclic.warnings.some((w) => w.includes("IDTree 节点 21 成环"))).toBe(true);
    const plain = extractPdfText(makePdf());
    expect(plain.structureParentTree).toEqual([]);
    expect(plain.structureIdTree).toEqual([]);
    expect(plain.structureClassMap).toBeUndefined();
  });

  test("inspect shows classmap parenttree idtree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch245-"));
    const path = join(dir, "tagged.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: ROOT,
      pageExtra: "/StructParents 0",
      extraObjects:
        "10 0 obj<</Type/StructTreeRoot/K 11 0 R"
        + "/ClassMap<</Body<</O/Layout/TextAlign/Center>>>>"
        + "/ParentTree<</Nums[0[11 0 R]]>>"
        + "/IDTree<</Names[(p1) 11 0 R]>>>>endobj\n"
        + "11 0 obj<</Type/StructElem/S/P/ID(p1)/C/Body/Pg 3 0 R/K 0>>endobj\n",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("ClassMap 1 类，ParentTree 1 条，IDTree 1 条");
    expect(out).toContain("属性：O=Layout、TextAlign=Center");
    expect(out).toContain("ClassMap 类 Body：O=Layout、TextAlign=Center");
    expect(out).toContain("ParentTree 键 0（第 1 页）：0:P #11");
    expect(out).toContain("IDTree p1：P #11（第 1 页）");
  });
});
