// 第 136 批守卫：Artifact 工作台版本链/分支/diff/评论锚点/数据视图校验（假数据）。
import { describe, expect, test } from "bun:test";
import {
  ArtifactWorkbench, ArtifactWorkbenchError, checkHtmlArtifact, diffContents,
  exportWorkbenchSummary, validateChartView, validateTableView,
} from "../../src/artifactWorkbench.ts";

const T0 = "2026-12-17T00:00:00Z";
function bench(): ArtifactWorkbench {
  const w = new ArtifactWorkbench("art_fake1");
  w.addVersion({ title: "初稿", kind: "markdown", content: "# 标题\n第一行\n第二行", now: T0 });
  w.addVersion({ title: "二稿", kind: "markdown", content: "# 标题\n第一行改\n第二行\n第三行", now: T0 });
  return w;
}

describe("batch136 artifact workbench", () => {
  test("版本链：追加接分支头、历史新到旧、哈希链完好", () => {
    const w = bench();
    const vs = w.listVersions();
    expect(vs.length).toBe(2);
    expect(vs[1]!.parentVersionId).toBe(vs[0]!.versionId);
    expect(w.branchHead("main")!.versionId).toBe(vs[1]!.versionId);
    expect(w.history(vs[1]!.versionId).map((v) => v.versionId))
      .toEqual([vs[1]!.versionId, vs[0]!.versionId]);
    expect(w.verifyChain()).toEqual({ ok: true, problems: [] });
    expect(() => w.addVersion({ title: "x", kind: "nope" as never, content: "c" }))
      .toThrow(ArtifactWorkbenchError);
    expect(() => new ArtifactWorkbench("../x")).toThrow(ArtifactWorkbenchError);
  });

  test("分支：从旧版分叉独立推进、重复分支/不存在分支拒绝", () => {
    const w = bench();
    const v1 = w.listVersions()[0]!;
    w.forkBranch("alt", v1.versionId);
    const alt = w.addVersion({ title: "分支稿", kind: "markdown", content: "# 标题\n分支行", branch: "alt", now: T0 });
    expect(alt.parentVersionId).toBe(v1.versionId);
    expect(w.branchHead("main")!.title).toBe("二稿");
    expect(w.branchHead("alt")!.versionId).toBe(alt.versionId);
    expect(w.branches()).toEqual(["alt", "main"]);
    expect(() => w.forkBranch("alt", v1.versionId)).toThrow("分支已存在");
    expect(() => w.addVersion({ title: "x", kind: "code", content: "c", branch: "nope" }))
      .toThrow("先 forkBranch");
    expect(w.verifyChain().ok).toBe(true);
  });

  test("diff：行级增删改计数、超上限拒绝近似", () => {
    const w = bench();
    const [v1, v2] = w.listVersions();
    const d = w.diff(v1!.versionId, v2!.versionId);
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.unchanged).toBe(2);
    expect(d.lines.filter((l) => l.type === "add").map((l) => l.text))
      .toEqual(["第一行改", "第三行"]);
    const big = Array.from({ length: 2001 }, (_, i) => `l${i}`).join("\n");
    expect(() => diffContents(big, "x")).toThrow("拒绝近似 diff");
  });

  test("评论锚点：引用须逐字对位、新版失效明示 stale、解决不重复", () => {
    const w = bench();
    const [v1, v2] = w.listVersions();
    const c = w.addComment({
      versionId: v1!.versionId, lineStart: 2, lineEnd: 2, quote: "第一行",
      body: "这行要改", author: "评审", now: T0,
    });
    expect(w.commentAnchorStatus(c.commentId, v1!.versionId).status).toBe("anchored");
    expect(w.commentAnchorStatus(c.commentId, v2!.versionId).status).toBe("stale");
    expect(() => w.addComment({
      versionId: v1!.versionId, lineStart: 2, lineEnd: 2, quote: "对不上",
      body: "x", author: "评审",
    })).toThrow("不一致");
    expect(() => w.addComment({
      versionId: v1!.versionId, lineStart: 9, lineEnd: 9, quote: "x",
      body: "x", author: "评审",
    })).toThrow("行范围无效");
    w.resolveComment(c.commentId, T0);
    expect(w.commentAnchorStatus(c.commentId, v2!.versionId).status).toBe("resolved");
    expect(() => w.resolveComment(c.commentId)).toThrow("重复解决拒绝");
  });

  test("数据视图校验：图表/表格结构与数值、HTML 危险清单", () => {
    const chart = validateChartView({
      type: "bar", title: "销量", labels: ["一月", "二月"],
      series: [{ name: "A", values: [3, 5] }],
    });
    expect(chart.series[0]!.values).toEqual([3, 5]);
    expect(() => validateChartView({ type: "bar", title: "t", labels: ["a"], series: [{ name: "A", values: [1, 2] }] }))
      .toThrow("长度须与 labels 一致");
    expect(() => validateChartView({ type: "pie", title: "t", labels: ["a"], series: [{ name: "A", values: [-1] }] }))
      .toThrow("不能为负");
    expect(() => validateChartView({ type: "line", title: "t", labels: ["a"], series: [{ name: "A", values: [Number.NaN] }] }))
      .toThrow("不是有限数");
    const table = validateTableView({ title: "表", columns: ["名", "值"], rows: [["a", 1], ["b", null]] });
    expect(table.rows.length).toBe(2);
    expect(() => validateTableView({ title: "表", columns: ["名", "名"], rows: [] })).toThrow("列名重复");
    expect(() => validateTableView({ title: "表", columns: ["名"], rows: [["a", "b"]] })).toThrow("列数须");
    expect(checkHtmlArtifact("<div>安全</div>")).toEqual([]);
    const issues = checkHtmlArtifact('<script>x</script><a href="javascript:evil()" onclick="y()">z</a>');
    expect(issues.map((i) => i.kind)).toEqual(["script 标签", "内联事件处理属性 on*=", "危险 URL 协议"]);
  });

  test("状态往返与篡改检出、摘要导出明示", () => {
    const w = bench();
    const v1 = w.listVersions()[0]!;
    w.addComment({ versionId: v1.versionId, lineStart: 1, lineEnd: 1, quote: "# 标题", body: "标题好", author: "评审", now: T0 });
    const restored = ArtifactWorkbench.fromState(w.toState());
    expect(restored.listVersions().length).toBe(2);
    expect(restored.verifyChain().ok).toBe(true);
    const tampered = w.toState();
    tampered.versions[0]!.content = "被改过";
    expect(() => ArtifactWorkbench.fromState(tampered)).toThrow("哈希链复核失败");
    const md = exportWorkbenchSummary(w);
    expect(md).toContain("## 版本");
    expect(md).toContain("哈希链：完好");
    expect(md).toContain("标题好");
  });
});
