// 第 239 批守卫：PDF 动作与文档级 JavaScript 清单
// （假 PDF，只列不执行）。OpenAction/AA/A 与 /Next 链、
// /Names JavaScript 名字树、页/批注/大纲/字段挂载面、
// 未挂载动作字典都列；成环/形状不合/引用缺失明示。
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
  pageExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${opts.pageExtra ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch239 pdf actions", () => {
  test("catalog open action javascript with next uri chain and AA", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction<</S/JavaScript/JS(app.alert\\(1\\))"
        + "/Next<</S/URI/URI(https://example.com/a)>>>>"
        + "/AA<</WC<</S/Named/N/Print>>>>",
    }));
    expect(r.actions).toHaveLength(3);
    expect(r.actions[0]).toMatchObject({
      source: "catalog", trigger: "OpenAction", type: "JavaScript",
      javascript: "app.alert(1)", javascriptBytes: 12, chainIndex: 0,
    });
    expect(r.actions[1]).toMatchObject({
      source: "catalog", trigger: "OpenAction", type: "URI",
      uri: "https://example.com/a", chainIndex: 1,
    });
    expect(r.actions[2]).toMatchObject({
      source: "catalog", trigger: "WC", type: "Named", namedAction: "Print",
    });
    expect(r.text).toBe("page text");
  });

  test("document javascript name tree with kids and script stream", () => {
    const script = "var x = 1;";
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</JavaScript<</Kids["
        + "<</Names[(init) <</S/JavaScript/JS 60 0 R>>]>>]>>>>",
      extraObjects: streamObj(60, "", script),
    }));
    expect(r.actions).toEqual([{
      source: "javascript-name", trigger: "init", owner: "init",
      type: "JavaScript", javascript: script, javascriptBytes: script.length,
    }]);
  });

  test("page AA and annotation A plus AA hide targets", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/AA<</O<</S/JavaScript/JS(onOpen)>>>>"
        + "/Annots[<</Type/Annot/Subtype/Link/T(LinkA)"
        + "/A<</S/URI/URI(https://example.com/b)>>"
        + "/AA<</D<</S/Hide/T[(secret) (other)]>>>>>>]",
    }));
    expect(r.actions).toHaveLength(3);
    expect(r.actions[0]).toMatchObject({
      source: "page", trigger: "O", page: 1, type: "JavaScript",
      javascript: "onOpen",
    });
    expect(r.actions[1]).toMatchObject({
      source: "annotation", trigger: "A", page: 1, owner: "LinkA",
      type: "URI", uri: "https://example.com/b",
    });
    expect(r.actions[2]).toMatchObject({
      source: "annotation", trigger: "D", page: 1, owner: "LinkA",
      type: "Hide", hideTargets: ["secret", "other"],
    });
  });

  test("outline goto named dest and field AA plus widget submit", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/Names<</Dests<</Names[(chap1) [3 0 R/XYZ 0 700 0]]>>>>"
        + "/Outlines<</First 70 0 R/Last 70 0 R/Count 1>>"
        + "/AcroForm<</Fields[<</T(amount)"
        + "/AA<</K<</S/JavaScript/JS(format)>>>>"
        + "/Kids[<</Type/Annot/Subtype/Widget/P 3 0 R"
        + "/A<</S/SubmitForm/F(https://example.com/submit)"
        + "/Fields[(amount) (name)]>>>>]>>]>>",
      extraObjects: "70 0 obj<</Title(Chapter 1)/Parent 1 0 R"
        + "/A<</S/GoTo/D(chap1)>>>>endobj\n",
    }));
    const outline = r.actions.find((a) => a.source === "outline");
    expect(outline).toMatchObject({
      trigger: "A", owner: "Chapter 1", type: "GoTo",
      namedDestination: "chap1", destPage: 1,
    });
    const field = r.actions.find((a) => a.trigger === "K");
    expect(field).toMatchObject({
      source: "field", owner: "amount", type: "JavaScript",
      javascript: "format",
    });
    const submit = r.actions.find((a) => a.type === "SubmitForm");
    expect(submit).toMatchObject({
      source: "field", trigger: "A", page: 1, owner: "amount",
      file: "https://example.com/submit", fieldsCount: 2,
    });
  });

  test("open action destination array and launch details", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction[3 0 R/XYZ 0 700 0]"
        + "/AA<</WS<</S/Launch/Win<</F(tool.exe)/P(--flag)/D(C:/tmp)>>>>"
        + "/DS<</S/GoToR/F<</UF(other.pdf)>>/D[0/XYZ 0 700 0]>>>>",
    }));
    expect(r.actions[0]).toMatchObject({
      source: "catalog", trigger: "OpenAction",
      type: "Destination", destPage: 1,
    });
    expect(r.actions[1]).toMatchObject({
      trigger: "WS", type: "Launch", file: "tool.exe",
      launchParams: "--flag", launchDir: "C:/tmp",
    });
    expect(r.actions[2]).toMatchObject({
      trigger: "DS", type: "GoToR", file: "other.pdf", destPage: 1,
    });
  });

  test("unattached action, unknown type and missing ref explicit", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction 99 0 R"
        + "/AA<</WC<</JS(noType)>>>>",
      extraObjects: "80 0 obj<</S/URI/URI(https://example.com/orphan)>>endobj\n",
    }));
    expect(r.actions).toHaveLength(2);
    expect(r.actions[0]).toMatchObject({
      source: "catalog", trigger: "WC", type: "JavaScript",
      javascript: "noType",
    });
    expect(r.actions[1]).toMatchObject({
      source: "unattached", type: "URI", objectNum: 80,
      uri: "https://example.com/orphan",
    });
    expect(r.warnings.some((w) => w.includes("动作对象 99 不存在"))).toBe(true);
  });

  test("next cycle and bad AA shape explicit, no guessing", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction 60 0 R/AA 5",
      extraObjects: "60 0 obj<</S/Named/N(NextPage)/Next 60 0 R>>endobj\n",
    }));
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0]).toMatchObject({
      type: "Named", namedAction: "NextPage", objectNum: 60, chainIndex: 0,
    });
    expect(r.warnings.some((w) => w.includes("成环"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/AA 不是字典"))).toBe(true);
  });

  test("inspect pdf shows actions summary and section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch239-"));
    const path = join(dir, "actions.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: "/OpenAction<</S/JavaScript/JS(app.alert\\(2\\))>>",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 动作：1 个（含 JavaScript 1 个）（只列不执行）");
    expect(out).toContain("## 动作（只列不执行）");
    expect(out).toContain("目录 [OpenAction] JavaScript");
    expect(out).toContain("app.alert(2)");
  });
});
