// src/research.ts — 深度研究/知识闭环（第 132 批，缺口第四梯队）。
// 此前：citations 引用台账、evidence 证据、knowledge BM25/可选向量
// 检索各自为政，无研究计划、来源分层、结论溯源、矛盾与过期标记。
// 本模块只做本地可验证结构：计划→问题→来源（分层）→结论（绑来源
// +不确定性）→矛盾/过期核查→Markdown 报告导出。不抓取、不调用模型、
// 不假装向量 RAG 已通；来源由调用方登记，逐字引用必填。
export type SourceTier = "primary" | "secondary" | "tertiary" | "unverified";
export type Uncertainty = "low" | "medium" | "high";
export type Stance = "supports" | "opposes" | "neutral";

export const MAX_RESEARCH_QUESTIONS = 50;
export const MAX_RESEARCH_SOURCES = 500;
export const MAX_RESEARCH_CLAIMS = 500;
const MAX_TEXT = 4000;

export class ResearchError extends Error {}

export interface ResearchQuestion { id: string; text: string }
export interface ResearchSource {
  id: number; title: string; url?: string | undefined; tier: SourceTier;
  quote: string; publishedAt?: string | undefined; fetchedAt: string;
}
export interface ResearchClaim {
  id: string; questionId: string; text: string; sourceIds: number[];
  uncertainty: Uncertainty; topic?: string | undefined;
  stance: Stance; value?: number | undefined;
}
export interface Contradiction {
  topic: string; claimIds: [string, string]; reason: string;
}
export interface ResearchState {
  topic: string; createdAt: string; questions: ResearchQuestion[];
  sources: ResearchSource[]; claims: ResearchClaim[];
}

function text(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new ResearchError(`${field} 不能为空`);
  if (v.length > MAX_TEXT) throw new ResearchError(`${field} 超过 ${MAX_TEXT} 字上限`);
  return v.trim();
}
function iso(v: unknown, field: string): string {
  const s = text(v, field);
  if (Number.isNaN(Date.parse(s))) throw new ResearchError(`${field} 不是有效时间：${s}`);
  return new Date(s).toISOString();
}

export class ResearchSession {
  private state: ResearchState;
  constructor(topic: string, questions: string[], now = new Date().toISOString()) {
    if (!Array.isArray(questions) || questions.length === 0)
      throw new ResearchError("研究计划至少要有一个问题");
    if (questions.length > MAX_RESEARCH_QUESTIONS)
      throw new ResearchError(`问题数超过 ${MAX_RESEARCH_QUESTIONS} 上限`);
    this.state = {
      topic: text(topic, "研究主题"), createdAt: iso(now, "createdAt"),
      questions: questions.map((q, i) => ({ id: `q${i + 1}`, text: text(q, "研究问题") })),
      sources: [], claims: [],
    };
  }

  static fromState(raw: unknown): ResearchSession {
    if (!raw || typeof raw !== "object") throw new ResearchError("研究状态不是对象");
    const s = raw as ResearchState;
    const session = new ResearchSession(s.topic, (s.questions ?? []).map((q) => q?.text), s.createdAt);
    for (const src of s.sources ?? []) session.addSource(src);
    for (const c of s.claims ?? []) session.addClaim(c);
    return session;
  }

  toState(): ResearchState { return structuredClone(this.state); }

  /** 登记来源：分层必填、逐字引用必填；同 URL+引用复用编号。 */
  addSource(input: Omit<ResearchSource, "id">): number {
    const tiers: SourceTier[] = ["primary", "secondary", "tertiary", "unverified"];
    if (!tiers.includes(input.tier)) throw new ResearchError(`来源分层不合法：${input.tier}`);
    const quote = text(input.quote, "来源逐字引用");
    const url = input.url === undefined ? undefined : text(input.url, "来源 URL");
    const dup = this.state.sources.find((x) => x.url === url && x.quote === quote && url !== undefined);
    if (dup) return dup.id;
    if (this.state.sources.length >= MAX_RESEARCH_SOURCES)
      throw new ResearchError(`来源数超过 ${MAX_RESEARCH_SOURCES} 上限`);
    const id = this.state.sources.length + 1;
    this.state.sources.push({
      id, title: text(input.title, "来源标题"), url, tier: input.tier, quote,
      publishedAt: input.publishedAt === undefined ? undefined : iso(input.publishedAt, "publishedAt"),
      fetchedAt: iso(input.fetchedAt, "fetchedAt"),
    });
    return id;
  }

  /** 登记结论：必须绑问题与不确定性；绑的来源必须已登记。无来源允许登记，但核查/报告明示 unverified。 */
  addClaim(input: Omit<ResearchClaim, "id" | "stance"> & { stance?: Stance }): string {
    if (!this.state.questions.some((q) => q.id === input.questionId))
      throw new ResearchError(`结论绑的问题不存在：${input.questionId}`);
    if (!["low", "medium", "high"].includes(input.uncertainty))
      throw new ResearchError(`不确定性不合法：${input.uncertainty}`);
    for (const sid of input.sourceIds)
      if (!this.state.sources.some((x) => x.id === sid))
        throw new ResearchError(`结论绑的来源未登记：[${sid}]`);
    if (input.value !== undefined && !Number.isFinite(input.value))
      throw new ResearchError("结论数值必须是有限数");
    if (this.state.claims.length >= MAX_RESEARCH_CLAIMS)
      throw new ResearchError(`结论数超过 ${MAX_RESEARCH_CLAIMS} 上限`);
    const id = `c${this.state.claims.length + 1}`;
    this.state.claims.push({
      id, questionId: input.questionId, text: text(input.text, "结论"),
      sourceIds: [...new Set(input.sourceIds)], uncertainty: input.uncertainty,
      topic: input.topic === undefined ? undefined : text(input.topic, "结论主题"),
      stance: input.stance ?? "neutral", value: input.value,
    });
    return id;
  }

  /** 矛盾标记：同主题立场相反，或同主题数值相对差超容差。只标记不裁决。 */
  contradictions(valueTolerance = 0.01): Contradiction[] {
    const out: Contradiction[] = [];
    const cs = this.state.claims;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const a = cs[i]!, b = cs[j]!;
      if (!a.topic || a.topic !== b.topic) continue;
      if ((a.stance === "supports" && b.stance === "opposes") ||
          (a.stance === "opposes" && b.stance === "supports"))
        out.push({ topic: a.topic, claimIds: [a.id, b.id], reason: "同主题立场相反" });
      else if (a.value !== undefined && b.value !== undefined) {
        const scale = Math.max(Math.abs(a.value), Math.abs(b.value), 1e-9);
        if (Math.abs(a.value - b.value) / scale > valueTolerance)
          out.push({ topic: a.topic, claimIds: [a.id, b.id],
            reason: `同主题数值不一致：${a.value} vs ${b.value}` });
      }
    }
    return out;
  }

  /** 过期标记：来源发布时间（缺则抓取时间）早于 maxAgeDays 的结论需刷新。 */
  staleClaims(now = new Date().toISOString(), maxAgeDays = 180): string[] {
    const cutoff = Date.parse(iso(now, "now")) - maxAgeDays * 86_400_000;
    return this.state.claims.filter((c) => c.sourceIds.length > 0 &&
      c.sourceIds.every((sid) => {
        const s = this.state.sources.find((x) => x.id === sid)!;
        return Date.parse(s.publishedAt ?? s.fetchedAt) < cutoff;
      })).map((c) => c.id);
  }

  verify(now = new Date().toISOString(), maxAgeDays = 180): { ok: boolean; problems: string[] } {
    const problems: string[] = [];
    for (const q of this.state.questions)
      if (!this.state.claims.some((c) => c.questionId === q.id))
        problems.push(`问题 ${q.id} 还没有结论：${q.text}`);
    for (const c of this.state.claims) {
      if (c.sourceIds.length === 0) problems.push(`结论 ${c.id} 无来源（unverified）：${c.text}`);
      else if (c.sourceIds.every((sid) =>
        this.state.sources.find((x) => x.id === sid)!.tier === "unverified"))
        problems.push(`结论 ${c.id} 只有 unverified 来源：${c.text}`);
    }
    for (const x of this.contradictions())
      problems.push(`矛盾未裁决（${x.topic}）：${x.claimIds.join(" vs ")}，${x.reason}`);
    for (const id of this.staleClaims(now, maxAgeDays))
      problems.push(`结论 ${id} 来源已过期（>${maxAgeDays} 天），需刷新核实`);
    return { ok: problems.length === 0, problems };
  }

  /** 报告导出：每结论带 [n] 引用+分层+不确定性；无来源明示 [unverified]，矛盾/过期单列。 */
  exportReport(now = new Date().toISOString(), maxAgeDays = 180): string {
    const tierLabel: Record<SourceTier, string> = {
      primary: "一手", secondary: "二手", tertiary: "三手", unverified: "未核实",
    };
    const lines = [`# 研究报告：${this.state.topic}`, "",
      `建立：${this.state.createdAt}；导出：${iso(now, "now")}`, ""];
    for (const q of this.state.questions) {
      lines.push(`## ${q.id} ${q.text}`, "");
      const claims = this.state.claims.filter((c) => c.questionId === q.id);
      if (claims.length === 0) lines.push("- （尚无结论）", "");
      for (const c of claims) {
        const refs = c.sourceIds.map((sid) => {
          const s = this.state.sources.find((x) => x.id === sid)!;
          return `[${sid}](${tierLabel[s.tier]})`;
        }).join(" ");
        lines.push(`- ${c.text} ${refs || "[unverified]"}（不确定性：${c.uncertainty}）`);
      }
      lines.push("");
    }
    const contra = this.contradictions();
    if (contra.length) {
      lines.push("## 矛盾（未裁决）", "",
        ...contra.map((x) => `- ${x.topic}：${x.claimIds.join(" vs ")}，${x.reason}`), "");
    }
    const stale = this.staleClaims(now, maxAgeDays);
    if (stale.length)
      lines.push("## 过期需刷新", "", ...stale.map((id) => `- 结论 ${id}`), "");
    lines.push("## 来源", "",
      ...this.state.sources.map((s) =>
        `[${s.id}] ${s.title}（${tierLabel[s.tier]}）${s.url ? ` — ${s.url}` : ""}` +
        `${s.publishedAt ? `，发布 ${s.publishedAt}` : ""}，抓取 ${s.fetchedAt}\n> ${s.quote}`));
    return lines.join("\n") + "\n";
  }
}
