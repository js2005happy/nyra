// 第 252 批守卫：/Names 其余名字树（AP/Templates/
// Renditions）与页级 /VP、/PresSteps（假 PDF）。只列
// 不渲染不实例化不播放不执行，外观/媒体流不冒充正文，
// 坏形状明示，inspect 展示。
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
  pageExtra?: string;
  page2Extra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const twoPages = opts.page2Extra !== undefined;
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[3 0 R${twoPages ? " 4 0 R" : ""}]`
    + `/Count ${twoPages ? 2 : 1}>>endobj\n`
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `${opts.pageExtra ?? ""}>>endobj\n`;
  if (twoPages) {
    body += `4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.page2Extra}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch252 pdf named trees viewports", () => {
  test("named appearances listed, stream excluded from text", () => {
    const secret = "BT (appearance secret) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</AP<</Names[(stamp)20 0 R"
        + "(plain)<</Subtype/Form/BBox[0 0 10 10]>>]>>>>",
      extraObjects: streamObj(20, secret,
        "/Type/XObject/Subtype/Form/BBox[0 0 100 50]"
        + "/Matrix[1 0 0 1 5 6]"),
    }));
    expect(r.namedAppearances).toEqual([
      {
        key: "stamp", objectNum: 20, subtype: "Form",
        bbox: [0, 0, 100, 50], matrix: [1, 0, 0, 1, 5, 6],
        bytes: secret.length,
      },
      { key: "plain", subtype: "Form", bbox: [0, 0, 10, 10] },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("appearance secret");
  });

  test("named templates page resolved, kids walked", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Templates 10 0 R>>",
      page2Extra: "",
      extraObjects:
        "10 0 obj<</Names[(cover)4 0 R]/Kids[11 0 R]>>endobj\n"
        + "11 0 obj<</Names[(inner)<</Type/Page>>]>>endobj\n",
    }));
    expect(r.namedTemplates).toEqual([
      { key: "cover", objectNum: 4, page: 2, type: "Page" },
      { key: "inner", type: "Page" },
    ]);
  });

  test("named renditions listed, media stream excluded", () => {
    const secret = "BT (media secret) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Renditions<</Names[(intro)30 0 R]>>>>",
      extraObjects:
        "30 0 obj<</Type/Rendition/S/MR/N(Intro clip)"
        + "/C<</Type/MediaClip/S/MCD/D 31 0 R>>>>endobj\n"
        + streamObj(31, secret),
    }));
    expect(r.namedRenditions).toEqual([{
      key: "intro", objectNum: 30, subtype: "MR",
      name: "Intro clip", hasMediaClip: true,
    }]);
    expect(r.text).not.toContain("media secret");
  });

  test("named trees duplicate bad shapes and cycle warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</AP 10 0 R/Templates 42"
        + "/Renditions<</Names[(a)98 0 R(a)30 0 R]>>>>",
      extraObjects:
        "10 0 obj<</Names[(x)42(y)<</BBox[0 0 1]>>]/Kids[10 0 R]>>endobj\n"
        + "30 0 obj<</S/MR>>endobj\n",
    }));
    expect(r.namedAppearances).toEqual([
      { key: "x", valueKind: "number" },
      { key: "y" },
    ]);
    expect(r.namedTemplates).toEqual([]);
    expect(r.namedRenditions).toEqual([{ key: "a", objectNum: 98 }]);
    expect(r.warnings.some((w) =>
      w.includes("/AP x 不是外观字典"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/AP y /BBox 不是 4 个有限数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/AP 名字树节点 10 重复出现"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/Templates 名字树形状不合"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/Renditions a 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/Renditions 键 a 重复"))).toBe(true);
  });

  test("page viewports listed with measure", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/VP[<</Type/Viewport/Name(Detail)"
        + "/BBox[0 0 200 100]"
        + "/Measure<</Type/Measure/Subtype/RL>>/FutureKey(kept)>>"
        + " 60 0 R]",
      page2Extra: "/VP[<</BBox[0 0 10]>>]",
      extraObjects:
        "60 0 obj<</Type/Viewport/BBox[0 0 50 50]>>endobj\n",
    }));
    expect(r.pageViewports).toEqual([
      {
        page: 1, name: "Detail", bbox: [0, 0, 200, 100],
        hasMeasure: true, measureSubtype: "RL",
        measure: { subtype: "RL" },
        custom: { FutureKey: "kept" },
      },
      { page: 1, bbox: [0, 0, 50, 50] },
      { page: 2 },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("第 2 页 /VP /BBox 不是 4 个有限数"))).toBe(true);
  });

  test("presentation steps listed, actions not executed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/PresSteps<</Type/NavNode/Dur 2.5"
        + "/NA<</S/JavaScript/JS(app.alert\\(1\\))>>"
        + "/PA<</S/GoTo/D[3 0 R/Fit]>>>>",
      page2Extra: "/PresSteps<</Dur -1/NA 42>>",
    }));
    expect(r.presentationSteps).toEqual([
      {
        page: 1, duration: 2.5,
        hasNextAction: true, nextActionType: "JavaScript",
        hasPrevAction: true, prevActionType: "GoTo",
      },
      { page: 2, hasNextAction: true },
    ]);
    expect(JSON.stringify(r.presentationSteps)).not.toContain("app.alert");
    expect(r.warnings.some((w) =>
      w.includes("第 2 页 /PresSteps /Dur 不是非负数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 2 页 /PresSteps /NA 不是动作字典"))).toBe(true);
  });

  test("absent named trees viewports steps default empty", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Dests<</Names[]>>>>",
    }));
    expect(r.namedAppearances).toEqual([]);
    expect(r.namedTemplates).toEqual([]);
    expect(r.namedRenditions).toEqual([]);
    expect(r.pageViewports).toEqual([]);
    expect(r.presentationSteps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("/AP"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("/VP"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("PresSteps"))).toBe(false);
    const badVp = extractPdfText(makePdf({ pageExtra: "/VP 42" }));
    expect(badVp.warnings.some((w) =>
      w.includes("第 1 页 /VP 不是数组"))).toBe(true);
    const badSteps = extractPdfText(makePdf({
      pageExtra: "/PresSteps 42",
    }));
    expect(badSteps.warnings.some((w) =>
      w.includes("第 1 页 /PresSteps 不是字典"))).toBe(true);
  });

  test("inspect shows named trees viewports steps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch252-"));
    const file = join(dir, "named.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/Names<</AP<</Names[(stamp)"
        + "<</Subtype/Form/BBox[0 0 10 10]>>]>>"
        + "/Templates<</Names[(cover)3 0 R]>>"
        + "/Renditions<</Names[(intro)<</S/MR/N(Intro)>>]>>>>",
      pageExtra: "/VP[<</Name(Detail)/BBox[0 0 200 100]>>]"
        + "/PresSteps<</Dur 2/NA<</S/GoTo>>>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("命名外观 1 个");
    expect(out).toContain("命名模板 1 个");
    expect(out).toContain("命名呈现 1 个");
    expect(out).toContain("页视口 1 个");
    expect(out).toContain("演示步骤 1 页");
    expect(out).toContain("命名外观 stamp Form BBox [0 0 10 10]（只列不渲染）");
    expect(out).toContain("命名模板 cover #3 第 1 页 Page（只列不实例化）");
    expect(out).toContain("命名呈现 intro MR Intro（只列不播放）");
    expect(out).toContain("第 1 页视口 Detail BBox [0 0 200 100]");
    expect(out).toContain(
      "第 1 页演示步骤 时长 2 下一步动作 GoTo（只列不播放不执行）");
  });
});
