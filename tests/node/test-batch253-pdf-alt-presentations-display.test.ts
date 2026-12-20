// 第 253 批守卫：/Names /AlternatePresentations 与页级
// /Tabs、/Dur、/Trans（假 PDF）。只列不播放不应用，
// 嵌套流不冒充正文，坏形状明示，inspect 展示。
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

describe("batch253 pdf alternate presentations display", () => {
  test("alternate presentations listed, nested stream excluded", () => {
    const secret = "BT (alternate secret) Tj ET";
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</AlternatePresentations<</Names["
        + "(slides)30 0 R"
        + "(plain)<</Type/AlternatePresentation/N(Plain)>>]>>>>",
      extraObjects:
        "30 0 obj<</Type/AlternatePresentation/S/AP/N(Slide show)"
        + "/PresSteps<</Dur 3>>/Media 31 0 R>>endobj\n"
        + streamObj(31, secret),
    }));
    expect(r.alternatePresentations).toEqual([
      {
        key: "slides", objectNum: 30, type: "AlternatePresentation",
        subtype: "AP", name: "Slide show", hasPresentationSteps: true,
      },
      { key: "plain", type: "AlternatePresentation", name: "Plain" },
    ]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("alternate secret");
  });

  test("alternate presentations kids walked", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</AlternatePresentations 10 0 R>>",
      extraObjects:
        "10 0 obj<</Names[(a)<</N(A)>>]/Kids[11 0 R]>>endobj\n"
        + "11 0 obj<</Names[(b)<</N(B)>>]>>endobj\n",
    }));
    expect(r.alternatePresentations).toEqual([
      { key: "a", name: "A" },
      { key: "b", name: "B" },
    ]);
  });

  test("alternate presentations bad shapes warned", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</AlternatePresentations<</Names["
        + "(x)42(y)98 0 R(x)<</N(Dup)>>]>>>>",
    }));
    expect(r.alternatePresentations).toEqual([
      { key: "x", valueKind: "number" },
      { key: "y", objectNum: 98 },
    ]);
    expect(r.warnings.some((w) =>
      w.includes("/AlternatePresentations x 不是备选呈现字典"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/AlternatePresentations y 对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/AlternatePresentations 键 x 重复"))).toBe(true);
    const badTree = extractPdfText(makePdf({
      catalogExtra: "/Names<</AlternatePresentations 42>>",
    }));
    expect(badTree.alternatePresentations).toEqual([]);
    expect(badTree.warnings.some((w) =>
      w.includes("/AlternatePresentations 名字树形状不合"))).toBe(true);
  });

  test("page tabs duration transition listed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/Tabs/S/Dur 5"
        + "/Trans<</Type/Trans/S/Wipe/D 1.5/Dm/H/M/I/Di 90"
        + "/SS 0.5/FutureKey(kept)>>",
      page2Extra: "/Tabs/R",
    }));
    expect(r.pageDisplays).toEqual([
      {
        page: 1, tabs: "S", duration: 5,
        transition: {
          style: "Wipe", duration: 1.5, dimension: "H", motion: "I",
          direction: 90, scale: 0.5, custom: { FutureKey: "kept" },
        },
      },
      { page: 2, tabs: "R" },
    ]);
  });

  test("page display unknown enums listed with warning", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/Tabs/X/Trans<</S/Zoom/Di/None>>",
    }));
    expect(r.pageDisplays).toEqual([{
      page: 1, tabs: "X",
      transition: { style: "Zoom", direction: "None" },
    }]);
    expect(r.warnings.some((w) =>
      w.includes("第 1 页 /Tabs 值 /X 不是已知枚举"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("第 1 页 /Trans /S 值 /Zoom 不是已知枚举"))).toBe(true);
  });

  test("page display bad shapes warned not guessed", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/Tabs 42/Dur -1/Trans 42",
      page2Extra: "/Trans<</S 42/D -2/Dm 42/Di(Left)>>",
    }));
    expect(r.pageDisplays).toEqual([
      { page: 1 },
      { page: 2, transition: {} },
    ]);
    for (const frag of [
      "第 1 页 /Tabs 不是名字",
      "第 1 页 /Dur 不是非负数",
      "第 1 页 /Trans 不是字典",
      "第 2 页 /Trans /S 形状不合",
      "第 2 页 /Trans /D 不是非负数",
      "第 2 页 /Trans /Dm 形状不合",
      "第 2 页 /Trans /Di 不是数或名字",
    ]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("absent alternate presentations displays default empty", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Dests<</Names[]>>>>",
    }));
    expect(r.alternatePresentations).toEqual([]);
    expect(r.pageDisplays).toEqual([]);
    expect(r.warnings.some((w) =>
      w.includes("AlternatePresentations"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("/Tabs"))).toBe(false);
    expect(r.warnings.some((w) => w.includes("/Trans"))).toBe(false);
  });

  test("inspect shows alternate presentations displays", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch253-"));
    const file = join(dir, "alt.pdf");
    writeFileSync(file, makePdf({
      catalogExtra: "/Names<</AlternatePresentations<</Names["
        + "(slides)<</Type/AlternatePresentation/N(Slide show)"
        + "/PresSteps<</Dur 3>>>>]>>>>",
      pageExtra: "/Tabs/C/Dur 5/Trans<</S/Fade/D 1>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("命名备选呈现 1 个");
    expect(out).toContain("页显示设置 1 页");
    expect(out).toContain(
      "命名备选呈现 slides AlternatePresentation Slide show"
      + "（含演示步骤，只列不播放）");
    expect(out).toContain(
      "第 1 页显示设置 Tabs C 时长 5 过渡 Fade 1s"
      + "（只列不应用不播放）");
  });
});
