// 第 301 批守卫：PDF 动作细节（假 PDF，只列不执行）。
// 目标视图/IsMap/NewWindow/Hide 显示位/SubmitForm 标志
// 解码与字段名/SetOCGState 图层组/Sound·Movie·
// Rendition·GoTo3DView·Thread·GoToE 专属键/Launch
// Mac·Unix/未识别键只列名；脚本流与嵌套流不冒充正文。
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

describe("batch301 pdf action details", () => {
  test("uri ismap, goto dest view and gotor new window", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction<</S/GoTo/D[3 0 R/XYZ 10 700 2]>>"
        + "/AA<</WC<</S/URI/URI(https://example.com/map)/IsMap true>>"
        + "/WS<</S/GoToR/F(other.pdf)/D[0/FitH 500]/NewWindow true>>>>",
    }));
    expect(r.actions[0]).toMatchObject({
      type: "GoTo", destPage: 1, destView: "XYZ",
      destParameters: [10, 700, 2],
    });
    expect(r.actions[1]).toMatchObject({ type: "URI", isMap: true });
    expect(r.actions[2]).toMatchObject({
      type: "GoToR", file: "other.pdf", destView: "FitH",
      destParameters: [500], newWindow: true,
    });
  });

  test("submit flags decoded with field names, reset field names", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AA<</WC<</S/SubmitForm/F(https://example.com/s)"
        + "/Fields[(amount) 70 0 R]/Flags 1569>>"
        + "/WS<</S/ResetForm/Fields[(amount)]>>>>",
      extraObjects: "70 0 obj<</T(city)>>endobj\n",
    }));
    expect(r.actions[0]).toMatchObject({
      type: "SubmitForm", fieldsCount: 2,
      fieldNames: ["amount", "city"],
      submitFlags: 1569,
      submitFlagNames: ["includeExclude", "xfdf", "canonicalFormat",
        "excludeNonUserAnnotations"],
    });
    expect(r.actions[0]?.submitUnknownFlagBits).toBeUndefined();
    expect(r.actions[1]).toMatchObject({
      type: "ResetForm", fieldNames: ["amount"],
    });
  });

  test("set ocg state groups and preserve radio buttons", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction<</S/SetOCGState/PreserveRB true"
        + "/State[/ON<</Type/OCG/Name(Layer A)>> 71 0 R"
        + "/OFF<</Type/OCG/Name(Layer B)>>/Toggle 72 0 R]>>",
      extraObjects: "71 0 obj<</Type/OCG/Name(Layer C)>>endobj\n"
        + "72 0 obj<</Type/OCG>>endobj\n",
    }));
    expect(r.actions[0]).toMatchObject({
      type: "SetOCGState", preserveRadioButtons: true,
      ocgState: [
        { state: "ON", layers: ["Layer A", "Layer C"] },
        { state: "OFF", layers: ["Layer B"] },
        { state: "Toggle", layers: ["对象 72"] },
      ],
    });
  });

  test("sound movie rendition and goto3d details", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AA<</WC<</S/Sound/Sound 73 0 R/Volume 0.5"
        + "/Synchronous true/Repeat false/Mix true>>"
        + "/WS<</S/Movie/Operation/Pause/Annotation 74 0 R>>"
        + "/DS<</S/Rendition/OP 0/R 75 0 R/AN 74 0 R>>"
        + "/WP<</S/GoTo3DView/TA 74 0 R/V(Front)>>>>",
      extraObjects: streamObj(73, "/Type/Sound", "rawsound")
        + "74 0 obj<</Type/Annot/Subtype/Screen>>endobj\n"
        + "75 0 obj<</Type/Rendition/S/MR>>endobj\n",
    }));
    const byType = new Map(r.actions.map((a) => [a.type, a]));
    expect(byType.get("Sound")).toMatchObject({
      soundObjectNum: 73, soundVolume: 0.5,
      soundSynchronous: true, soundRepeat: false, soundMix: true,
    });
    expect(byType.get("Movie")).toMatchObject({
      movieOperation: "Pause", movieAnnotationObjectNum: 74,
    });
    expect(byType.get("Rendition")).toMatchObject({
      renditionOperation: 0, renditionObjectNum: 75,
      renditionAnnotationObjectNum: 74,
    });
    expect(byType.get("GoTo3DView")).toMatchObject({
      goTo3dAnnotationObjectNum: 74, goTo3dViewName: "Front",
    });
  });

  test("thread bead, gotoe target and launch mac unix", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AA<</WC<</S/Thread/F(other.pdf)/B 2>>"
        + "/WS<</S/GoToE/F(host.pdf)/T<</R/C/N(inner.pdf)/P 4>>"
        + "/D[0/Fit]>>"
        + "/DS<</S/Launch/Mac(app.mac)/Unix(/usr/bin/tool)"
        + "/NewWindow false>>>>",
    }));
    const byType = new Map(r.actions.map((a) => [a.type, a]));
    expect(byType.get("Thread")).toMatchObject({
      file: "other.pdf", threadBeadIndex: 2,
    });
    expect(byType.get("GoToE")).toMatchObject({
      file: "host.pdf", embeddedTargetRelation: "C",
      embeddedTargetName: "inner.pdf", embeddedTargetPage: 4,
      destView: "Fit", destParameters: [],
    });
    expect(byType.get("Launch")).toMatchObject({
      launchMacFile: "app.mac", launchUnixFile: "/usr/bin/tool",
      newWindow: false,
    });
  });

  test("bad shapes explicit, unknown operation kept with warning", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AA<</WC<</S/URI/URI(https://example.com)/IsMap 1>>"
        + "/WS<</S/SubmitForm/F(https://example.com)/Flags -3>>"
        + "/DS<</S/Sound/Volume 2>>"
        + "/WP<</S/Movie/Operation/Rewind>>"
        + "/DP<</S/Rendition/OP 9>>>>",
    }));
    const byType = new Map(r.actions.map((a) => [a.type, a]));
    expect(byType.get("URI")?.isMap).toBeUndefined();
    expect(byType.get("SubmitForm")?.submitFlags).toBeUndefined();
    expect(byType.get("Sound")?.soundVolume).toBeUndefined();
    expect(byType.get("Movie")?.movieOperation).toBe("Rewind");
    expect(byType.get("Rendition")?.renditionOperation).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/IsMap 不是布尔值"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Flags 不是非负整数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Volume 不是 -1..1"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Operation /Rewind 未识别"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/OP 不是 0..4"))).toBe(true);
  });

  test("custom keys names only, nested and script streams excluded", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/OpenAction<</S/JavaScript/JS 81 0 R"
        + "/VendorSecret(hidden)/VendorStream 80 0 R>>",
      extraObjects: streamObj(80, "", "BT (vendor secret) Tj ET")
        + streamObj(81, "", "BT (script secret) Tj ET"),
    }));
    expect(r.actions[0]).toMatchObject({
      type: "JavaScript",
      customKeys: ["VendorSecret", "VendorStream"],
    });
    expect(JSON.stringify(r.actions)).not.toContain("hidden");
    expect(r.text).toBe("page text");
  });

  test("inspect pdf shows action details", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch301-"));
    const path = join(dir, "actions.pdf");
    writeFileSync(path, makePdf({
      catalogExtra: "/OpenAction<</S/SubmitForm"
        + "/F(https://example.com/s)/Fields[(amount)]/Flags 33>>",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("## 动作（只列不执行）");
    expect(out).toContain("字段 1 个（amount）");
    expect(out).toContain("提交标志：33（includeExclude、xfdf）");
  });
});
