// src/artifactWorkbench.ts — Artifact 工作台 core 结构（第 136 批）。
// 此前 artifacts.ts 只有单版存储/检测/Markdown 渲染：改一版即新产物，
// 无版本链、无分支、无内联评论、无数据视图校验。本模块补本地可验证
// 结构：版本链（父指针+sha256 哈希链，篡改可检）→ 分支（从任一版
// 分叉、分支头追踪）→ 行级 diff（有界 LCS）→ 评论锚点（行范围+
// 原文引用校验，新版锚点失效明示 stale 不假装仍对位）→ 数据视图
// 校验（图表/表格结构、HTML 危险构造清单）。纯结构无 IO、不执行
// HTML、不渲染图表；协作 UI/落盘/接线由调用方负责（残余登记）。
import { createHash } from "node:crypto";

export const MAX_ARTIFACT_VERSIONS = 200;
export const MAX_ARTIFACT_COMMENTS = 500;
export const MAX_VERSION_CONTENT_BYTES = 1_048_576;
export const MAX_DIFF_LINES = 2000;
export const MAX_CHART_POINTS = 1000;
export const MAX_TABLE_ROWS = 1000;
export const MAX_TABLE_COLS = 50;
const MAX_TEXT = 2000;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

export class ArtifactWorkbenchError extends Error {}

export type WorkbenchKind = "markdown" | "html" | "code";
export interface ArtifactVersion {
  versionId: string; artifactId: string; parentVersionId: string | null;
  branch: string; title: string; kind: WorkbenchKind; content: string;
  contentHash: string; chainHash: string; createdAt: string;
  note: string | null;
}
export interface ArtifactComment {
  commentId: string; versionId: string; lineStart: number; lineEnd: number;
  quote: string; body: string; author: string; createdAt: string;
  resolved: boolean; resolvedAt: string | null;
}
export interface ArtifactWorkbenchState {
  artifactId: string; versions: ArtifactVersion[]; comments: ArtifactComment[];
  branchHeads: Record<string, string>;
}
export interface DiffLine { type: "same" | "add" | "remove"; text: string; oldLine: number | null; newLine: number | null }
export interface ArtifactDiff {
  fromVersionId: string; toVersionId: string; lines: DiffLine[];
  added: number; removed: number; unchanged: number;
}
export interface CommentAnchorStatus {
  commentId: string; status: "anchored" | "stale" | "resolved";
  detail: string;
}
export type ChartType = "bar" | "line" | "pie" | "scatter";
export interface ChartSeries { name: string; values: number[] }
export interface ChartView { type: ChartType; title: string; labels: string[]; series: ChartSeries[] }
export interface TableView { title: string; columns: string[]; rows: (string | number | null)[][] }
export interface HtmlIssue { kind: string; detail: string }

function text(v: unknown, field: string, max = MAX_TEXT): string {
  if (typeof v !== "string" || !v.trim()) throw new ArtifactWorkbenchError(`${field} 不能为空`);
  if (v.length > max) throw new ArtifactWorkbenchError(`${field} 超过 ${max} 字上限`);
  return v.trim();
}
function iso(v: unknown, field: string): string {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) {
    throw new ArtifactWorkbenchError(`${field} 不是有效时间：${String(v)}`);
  }
  return new Date(v).toISOString();
}
function sha(s: string): string { return createHash("sha256").update(s, "utf-8").digest("hex"); }
function contentOf(v: unknown): string {
  if (typeof v !== "string") throw new ArtifactWorkbenchError("版本内容必须是字符串");
  if (Buffer.byteLength(v, "utf-8") > MAX_VERSION_CONTENT_BYTES) {
    throw new ArtifactWorkbenchError(`版本内容超过 ${MAX_VERSION_CONTENT_BYTES} 字节上限，拒绝不截断`);
  }
  return v;
}
function kindOf(v: unknown): WorkbenchKind {
  if (v !== "markdown" && v !== "html" && v !== "code") {
    throw new ArtifactWorkbenchError(`未知的产物类型：${String(v)}，可用：markdown、html、code`);
  }
  return v;
}
function branchOf(v: unknown): string {
  if (typeof v !== "string" || !BRANCH_RE.test(v) || v.includes("..")) {
    throw new ArtifactWorkbenchError(`分支名无效：${String(v)}`);
  }
  return v;
}

export class ArtifactWorkbench {
  private state: ArtifactWorkbenchState;
  private seq = 0;

  constructor(artifactId: string) {
    if (!ID_RE.test(artifactId) || artifactId.includes("..")) {
      throw new ArtifactWorkbenchError(`产物 ID 无效：${artifactId}`);
    }
    this.state = { artifactId, versions: [], comments: [], branchHeads: {} };
  }

  static fromState(raw: unknown): ArtifactWorkbench {
    const s = validateWorkbenchState(raw);
    const w = new ArtifactWorkbench(s.artifactId);
    w.state = s;
    w.seq = s.versions.length + s.comments.length;
    return w;
  }
  toState(): ArtifactWorkbenchState { return structuredClone(this.state); }
  get artifactId(): string { return this.state.artifactId; }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }
  private version(versionId: string): ArtifactVersion {
    const v = this.state.versions.find((x) => x.versionId === versionId);
    if (!v) throw new ArtifactWorkbenchError(`版本不存在：${versionId}`);
    return v;
  }

  /** 追加一版：parent 缺省接分支头；branch 缺省 main。新分支须显式 forkFrom。 */
  addVersion(input: {
    title: string; kind: WorkbenchKind; content: string;
    branch?: string; parentVersionId?: string; note?: string; now?: string;
  }): ArtifactVersion {
    if (this.state.versions.length >= MAX_ARTIFACT_VERSIONS) {
      throw new ArtifactWorkbenchError(`版本数已达上限 ${MAX_ARTIFACT_VERSIONS}，拒绝追加`);
    }
    const branch = branchOf(input.branch ?? "main");
    const headId = this.state.branchHeads[branch];
    let parent: ArtifactVersion | null = null;
    if (input.parentVersionId !== undefined) {
      parent = this.version(input.parentVersionId);
      if (headId !== undefined && headId !== parent.versionId && parent.branch === branch) {
        throw new ArtifactWorkbenchError(`父版 ${parent.versionId} 不是分支 ${branch} 的头，拒绝分叉追加（用 forkBranch）`);
      }
    } else if (headId !== undefined) {
      parent = this.version(headId);
    } else if (this.state.versions.length > 0) {
      throw new ArtifactWorkbenchError(`分支 ${branch} 不存在，先 forkBranch 再追加`);
    }
    const content = contentOf(input.content);
    const contentHash = sha(content);
    const v: ArtifactVersion = {
      versionId: this.nextId("v"),
      artifactId: this.state.artifactId,
      parentVersionId: parent?.versionId ?? null,
      branch,
      title: text(input.title, "标题", 200),
      kind: kindOf(input.kind),
      content,
      contentHash,
      chainHash: sha(`${parent?.chainHash ?? "genesis"}\n${contentHash}\n${branch}`),
      createdAt: iso(input.now ?? new Date().toISOString(), "创建时间"),
      note: input.note === undefined ? null : text(input.note, "版本说明"),
    };
    this.state.versions.push(v);
    this.state.branchHeads[branch] = v.versionId;
    return structuredClone(v);
  }

  /** 从任一版分叉新分支：新分支头即该版，之后 addVersion(branch) 接续。 */
  forkBranch(branch: string, fromVersionId: string): void {
    const name = branchOf(branch);
    if (this.state.branchHeads[name] !== undefined) {
      throw new ArtifactWorkbenchError(`分支已存在：${name}`);
    }
    this.version(fromVersionId);
    this.state.branchHeads[name] = fromVersionId;
  }

  listVersions(branch?: string): Omit<ArtifactVersion, "content">[] {
    return this.state.versions
      .filter((v) => branch === undefined || v.branch === branch)
      .map(({ content: _omit, ...rest }) => rest);
  }
  getVersion(versionId: string): ArtifactVersion { return structuredClone(this.version(versionId)); }
  branchHead(branch = "main"): ArtifactVersion | null {
    const id = this.state.branchHeads[branch];
    return id === undefined ? null : this.getVersion(id);
  }
  branches(): string[] { return Object.keys(this.state.branchHeads).sort(); }

  /** 祖先链（新→旧），含自身；父指针断裂明示抛错不静默截断。 */
  history(versionId: string): Omit<ArtifactVersion, "content">[] {
    const out: Omit<ArtifactVersion, "content">[] = [];
    let cur: ArtifactVersion | null = this.version(versionId);
    const seen = new Set<string>();
    while (cur) {
      if (seen.has(cur.versionId)) throw new ArtifactWorkbenchError(`版本链成环：${cur.versionId}`);
      seen.add(cur.versionId);
      const { content: _omit, ...rest } = cur;
      out.push(rest);
      cur = cur.parentVersionId === null ? null : this.version(cur.parentVersionId);
    }
    return out;
  }

  /** 哈希链复核：内容哈希/链哈希/父指针/分支头任一对不上即报。 */
  verifyChain(): { ok: boolean; problems: string[] } {
    const problems: string[] = [];
    const byId = new Map(this.state.versions.map((v) => [v.versionId, v]));
    for (const v of this.state.versions) {
      if (sha(v.content) !== v.contentHash) problems.push(`${v.versionId} 内容哈希不符（内容被改）`);
      const parent = v.parentVersionId === null ? null : byId.get(v.parentVersionId);
      if (v.parentVersionId !== null && !parent) problems.push(`${v.versionId} 父版缺失：${v.parentVersionId}`);
      const expect = sha(`${parent?.chainHash ?? "genesis"}\n${v.contentHash}\n${v.branch}`);
      if (expect !== v.chainHash) problems.push(`${v.versionId} 链哈希不符`);
    }
    for (const [branch, head] of Object.entries(this.state.branchHeads)) {
      if (!byId.has(head)) problems.push(`分支 ${branch} 头指向不存在版本：${head}`);
    }
    return { ok: problems.length === 0, problems };
  }

  diff(fromVersionId: string, toVersionId: string): ArtifactDiff {
    const a = this.version(fromVersionId);
    const b = this.version(toVersionId);
    return diffContents(a.content, b.content, a.versionId, b.versionId);
  }

  /** 内联评论：锚点行范围须在该版行数内，quote 须与锚点原文逐字一致。 */
  addComment(input: {
    versionId: string; lineStart: number; lineEnd: number; quote: string;
    body: string; author: string; now?: string;
  }): ArtifactComment {
    if (this.state.comments.length >= MAX_ARTIFACT_COMMENTS) {
      throw new ArtifactWorkbenchError(`评论数已达上限 ${MAX_ARTIFACT_COMMENTS}，拒绝追加`);
    }
    const v = this.version(input.versionId);
    const lines = v.content.split("\n");
    if (!Number.isInteger(input.lineStart) || !Number.isInteger(input.lineEnd)
      || input.lineStart < 1 || input.lineEnd < input.lineStart || input.lineEnd > lines.length) {
      throw new ArtifactWorkbenchError(`评论锚点行范围无效：${input.lineStart}-${input.lineEnd}（该版共 ${lines.length} 行）`);
    }
    const anchored = lines.slice(input.lineStart - 1, input.lineEnd).join("\n");
    if (input.quote !== anchored) {
      throw new ArtifactWorkbenchError("评论引用与锚点原文不一致，拒绝挂错位评论");
    }
    const c: ArtifactComment = {
      commentId: this.nextId("c"),
      versionId: v.versionId,
      lineStart: input.lineStart,
      lineEnd: input.lineEnd,
      quote: input.quote,
      body: text(input.body, "评论内容"),
      author: text(input.author, "评论作者", 100),
      createdAt: iso(input.now ?? new Date().toISOString(), "评论时间"),
      resolved: false,
      resolvedAt: null,
    };
    this.state.comments.push(c);
    return structuredClone(c);
  }

  resolveComment(commentId: string, now?: string): ArtifactComment {
    const c = this.state.comments.find((x) => x.commentId === commentId);
    if (!c) throw new ArtifactWorkbenchError(`评论不存在：${commentId}`);
    if (c.resolved) throw new ArtifactWorkbenchError(`评论已解决，重复解决拒绝：${commentId}`);
    c.resolved = true;
    c.resolvedAt = iso(now ?? new Date().toISOString(), "解决时间");
    return structuredClone(c);
  }

  listComments(versionId?: string): ArtifactComment[] {
    return structuredClone(this.state.comments.filter(
      (c) => versionId === undefined || c.versionId === versionId));
  }

  /** 评论锚点在目标版是否仍对位：原文逐字还在原行才 anchored，否则 stale。 */
  commentAnchorStatus(commentId: string, atVersionId: string): CommentAnchorStatus {
    const c = this.state.comments.find((x) => x.commentId === commentId);
    if (!c) throw new ArtifactWorkbenchError(`评论不存在：${commentId}`);
    if (c.resolved) return { commentId, status: "resolved", detail: "已解决" };
    const v = this.version(atVersionId);
    const lines = v.content.split("\n");
    const now = lines.slice(c.lineStart - 1, c.lineEnd).join("\n");
    if (now === c.quote) return { commentId, status: "anchored", detail: `锚点在 ${atVersionId} 仍对位` };
    return { commentId, status: "stale", detail: `锚点原文在 ${atVersionId} 同行已变化，需人工重新定位` };
  }
}

/** 行级 diff（LCS，有界）：超行数上限明示拒绝，不做近似冒充精确。 */
export function diffContents(a: string, b: string, fromId = "a", toId = "b"): ArtifactDiff {
  const al = a.split("\n");
  const bl = b.split("\n");
  if (al.length > MAX_DIFF_LINES || bl.length > MAX_DIFF_LINES) {
    throw new ArtifactWorkbenchError(`diff 行数超过上限 ${MAX_DIFF_LINES}（${al.length}/${bl.length}），拒绝近似 diff`);
  }
  const dp: number[][] = Array.from({ length: al.length + 1 }, () => new Array<number>(bl.length + 1).fill(0));
  for (let i = al.length - 1; i >= 0; i--) {
    for (let j = bl.length - 1; j >= 0; j--) {
      dp[i]![j] = al[i] === bl[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0; let j = 0; let added = 0; let removed = 0; let unchanged = 0;
  while (i < al.length && j < bl.length) {
    if (al[i] === bl[j]) {
      lines.push({ type: "same", text: al[i]!, oldLine: i + 1, newLine: j + 1 });
      i++; j++; unchanged++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ type: "remove", text: al[i]!, oldLine: i + 1, newLine: null });
      i++; removed++;
    } else {
      lines.push({ type: "add", text: bl[j]!, oldLine: null, newLine: j + 1 });
      j++; added++;
    }
  }
  while (i < al.length) { lines.push({ type: "remove", text: al[i]!, oldLine: i + 1, newLine: null }); i++; removed++; }
  while (j < bl.length) { lines.push({ type: "add", text: bl[j]!, oldLine: null, newLine: j + 1 }); j++; added++; }
  return { fromVersionId: fromId, toVersionId: toId, lines, added, removed, unchanged };
}

export function validateChartView(raw: unknown): ChartView {
  if (!raw || typeof raw !== "object") throw new ArtifactWorkbenchError("图表视图必须是对象");
  const r = raw as Record<string, unknown>;
  if (r["type"] !== "bar" && r["type"] !== "line" && r["type"] !== "pie" && r["type"] !== "scatter") {
    throw new ArtifactWorkbenchError(`图表类型无效：${String(r["type"])}，可用：bar、line、pie、scatter`);
  }
  if (!Array.isArray(r["labels"]) || r["labels"].length === 0 || r["labels"].length > MAX_CHART_POINTS) {
    throw new ArtifactWorkbenchError(`图表 labels 须为 1-${MAX_CHART_POINTS} 项数组`);
  }
  const labels = r["labels"].map((x, i) => text(x, `labels[${i}]`, 200));
  if (!Array.isArray(r["series"]) || r["series"].length === 0 || r["series"].length > 20) {
    throw new ArtifactWorkbenchError("图表 series 须为 1-20 项数组");
  }
  const series: ChartSeries[] = r["series"].map((s, si) => {
    if (!s || typeof s !== "object") throw new ArtifactWorkbenchError(`series[${si}] 必须是对象`);
    const sr = s as Record<string, unknown>;
    if (!Array.isArray(sr["values"]) || sr["values"].length !== labels.length) {
      throw new ArtifactWorkbenchError(`series[${si}] values 长度须与 labels 一致（${labels.length}）`);
    }
    const values = sr["values"].map((x, vi) => {
      if (typeof x !== "number" || !Number.isFinite(x)) {
        throw new ArtifactWorkbenchError(`series[${si}].values[${vi}] 不是有限数：${String(x)}`);
      }
      return x;
    });
    if (r["type"] === "pie" && values.some((x) => x < 0)) {
      throw new ArtifactWorkbenchError("pie 图数值不能为负");
    }
    return { name: text(sr["name"], `series[${si}].name`, 200), values };
  });
  return { type: r["type"], title: text(r["title"], "图表标题", 200), labels, series };
}

export function validateTableView(raw: unknown): TableView {
  if (!raw || typeof raw !== "object") throw new ArtifactWorkbenchError("表格视图必须是对象");
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r["columns"]) || r["columns"].length === 0 || r["columns"].length > MAX_TABLE_COLS) {
    throw new ArtifactWorkbenchError(`表格 columns 须为 1-${MAX_TABLE_COLS} 项数组`);
  }
  const columns = r["columns"].map((x, i) => text(x, `columns[${i}]`, 200));
  if (new Set(columns).size !== columns.length) throw new ArtifactWorkbenchError("表格列名重复");
  if (!Array.isArray(r["rows"]) || r["rows"].length > MAX_TABLE_ROWS) {
    throw new ArtifactWorkbenchError(`表格 rows 须为至多 ${MAX_TABLE_ROWS} 行数组`);
  }
  const rows = r["rows"].map((row, ri) => {
    if (!Array.isArray(row) || row.length !== columns.length) {
      throw new ArtifactWorkbenchError(`rows[${ri}] 列数须与 columns 一致（${columns.length}）`);
    }
    return row.map((cell, ci) => {
      if (cell === null || typeof cell === "string") return cell;
      if (typeof cell === "number" && Number.isFinite(cell)) return cell;
      throw new ArtifactWorkbenchError(`rows[${ri}][${ci}] 只许字符串/有限数/null`);
    });
  });
  return { title: text(r["title"], "表格标题", 200), columns, rows };
}

const HTML_DANGER: [RegExp, string][] = [
  [/<\s*script\b/i, "script 标签"],
  [/<\s*iframe\b/i, "iframe 标签"],
  [/<\s*(object|embed|form|base)\b/i, "object/embed/form/base 标签"],
  [/\bon[a-z]+\s*=/i, "内联事件处理属性 on*="],
  [/(href|src|xlink:href)\s*=\s*["']?\s*(javascript|data\s*:\s*text\/html|vbscript)\s*:/i, "危险 URL 协议"],
  [/<\s*meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh/i, "meta refresh 跳转"],
];
/** HTML 产物静态检查：只报清单不执行、不净化冒充安全（渲染端仍须沙箱）。 */
export function checkHtmlArtifact(content: string): HtmlIssue[] {
  contentOf(content);
  const issues: HtmlIssue[] = [];
  for (const [re, kind] of HTML_DANGER) {
    if (re.test(content)) issues.push({ kind, detail: `含${kind}，渲染前须沙箱隔离或拒绝` });
  }
  return issues;
}

export function validateWorkbenchState(raw: unknown): ArtifactWorkbenchState {
  if (!raw || typeof raw !== "object") throw new ArtifactWorkbenchError("工作台状态必须是对象");
  const r = raw as Record<string, unknown>;
  if (typeof r["artifactId"] !== "string" || !ID_RE.test(r["artifactId"])) {
    throw new ArtifactWorkbenchError("工作台状态 artifactId 无效");
  }
  if (!Array.isArray(r["versions"]) || r["versions"].length > MAX_ARTIFACT_VERSIONS) {
    throw new ArtifactWorkbenchError("工作台状态 versions 无效或超上限");
  }
  if (!Array.isArray(r["comments"]) || r["comments"].length > MAX_ARTIFACT_COMMENTS) {
    throw new ArtifactWorkbenchError("工作台状态 comments 无效或超上限");
  }
  if (!r["branchHeads"] || typeof r["branchHeads"] !== "object" || Array.isArray(r["branchHeads"])) {
    throw new ArtifactWorkbenchError("工作台状态 branchHeads 无效");
  }
  const versions = r["versions"] as ArtifactVersion[];
  const ids = new Set<string>();
  for (const v of versions) {
    if (!v || typeof v.versionId !== "string" || ids.has(v.versionId)) {
      throw new ArtifactWorkbenchError("工作台状态版本 ID 缺失或重复");
    }
    ids.add(v.versionId);
    contentOf(v.content); kindOf(v.kind); branchOf(v.branch); iso(v.createdAt, "创建时间");
    if (v.artifactId !== r["artifactId"]) throw new ArtifactWorkbenchError("版本 artifactId 与工作台不一致");
  }
  for (const v of versions) {
    if (v.parentVersionId !== null && !ids.has(v.parentVersionId)) {
      throw new ArtifactWorkbenchError(`版本 ${v.versionId} 父版缺失`);
    }
  }
  const comments = r["comments"] as ArtifactComment[];
  for (const c of comments) {
    if (!c || typeof c.commentId !== "string" || !ids.has(c.versionId)) {
      throw new ArtifactWorkbenchError("评论指向不存在版本");
    }
    text(c.body, "评论内容"); text(c.author, "评论作者", 100);
  }
  const branchHeads = r["branchHeads"] as Record<string, string>;
  for (const [b, head] of Object.entries(branchHeads)) {
    branchOf(b);
    if (!ids.has(head)) throw new ArtifactWorkbenchError(`分支 ${b} 头指向不存在版本`);
  }
  const state: ArtifactWorkbenchState = {
    artifactId: r["artifactId"], versions: structuredClone(versions),
    comments: structuredClone(comments), branchHeads: { ...branchHeads },
  };
  const probe = new ArtifactWorkbench(state.artifactId);
  (probe as unknown as { state: ArtifactWorkbenchState }).state = state;
  const check = probe.verifyChain();
  if (!check.ok) throw new ArtifactWorkbenchError(`工作台状态哈希链复核失败：${check.problems.join("；")}`);
  return state;
}

/** 工作台摘要 Markdown：版本/分支/评论/锚点失效明示，空节写无。 */
export function exportWorkbenchSummary(w: ArtifactWorkbench): string {
  const s = w.toState();
  const out: string[] = [`# Artifact 工作台 ${s.artifactId}`, ""];
  out.push(`分支：${w.branches().join("、") || "无"}`, "", "## 版本", "");
  if (s.versions.length === 0) out.push("无");
  for (const v of s.versions) {
    out.push(`- ${v.versionId} [${v.branch}] ${v.title}（${v.kind}，${v.createdAt}，父 ${v.parentVersionId ?? "无"}）`);
  }
  out.push("", "## 评论", "");
  if (s.comments.length === 0) out.push("无");
  for (const c of s.comments) {
    const head = s.branchHeads["main"];
    const status = head ? w.commentAnchorStatus(c.commentId, head).status : "stale";
    out.push(`- ${c.commentId} @${c.versionId} L${c.lineStart}-${c.lineEnd} ${c.author}：${c.body}（${c.resolved ? "已解决" : status}）`);
  }
  const chain = w.verifyChain();
  out.push("", `哈希链：${chain.ok ? "完好" : `损坏：${chain.problems.join("；")}`}`);
  return out.join("\n") + "\n";
}
