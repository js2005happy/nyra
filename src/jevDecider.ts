// src/jevDecider.ts — Jev 中途决策器（TypeSafe skill 的首个落地）。
//
// 把 Poki 的“小模型在屏幕选项里决策”接到 TypeSafe Jev 上：
// - 一个 Choice 问题：屏幕选项当 criteria，Jev 选一个，带校准概率；
// - 一个 Noul 问题陪跑：有没有哪个选项真正合适（Choice 永远会选一个，
//   所以必须配 Noul 问“有没有合适的”——TypeSafe skill 的做法）。
// - 置信度 ≥ 0.6 且边际 ≥ 0.15 才执行（与 decider.ts 的门槛一致）；
//   Noul 说没有合适的，直接返回 null（问用户）。
//
// 状态说明（重要）：live 路径只留接口，不接通。
// - 没有 TYPESAFE_API_KEY 时 createJevDecider 返回 null，调用方不许
//   在没 key 的情况下假装有个决策器。
// - 本批没有任何生产代码调用 createJevDecider；第一次 live 调用须用户
//   给 key 并批测试预算，且先说明发什么数据（见 docs/phone-skills.md）。
// - 请求体与响应解析按 2026-12-09 拉到的 api.typesafe.ai/openapi.json
//   写成（POST /v1/systemone，ChoiceAnswer 含 choice/confidence/
//   probabilities，NoulAnswer 含 noul），但 live 没跑过，第一次接通时
//   须先用小预算实测再启用。
import {
  DECIDER_MIN_CONFIDENCE,
  DECIDER_MIN_MARGIN,
  type Decider,
  type DeciderInput,
  type DeciderResult,
} from "./decider.ts";
import { scrubSecretText } from "./secretScrub.ts";
import { isMetadataHostOrIp, isPrivateOrReservedHost } from "./net.ts";

export const JEV_BASE_URL = "https://api.typesafe.ai";
export const JEV_SYSTEMONE_PATH = "/v1/systemone";
export const JEV_MODEL = "jev-latest";

export interface JevDeciderConfig {
  apiKey: string;
  baseUrl?: string | undefined;
  model?: string | undefined;
  /** 测试注入：默认用全局 fetch。 */
  fetchFn?: ((url: string, init: Record<string, unknown>) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
    text: () => Promise<string>;
  }>) | undefined;
}

export interface JevSystemOneRequest {
  model: string;
  state: string;
  questions: Record<string, unknown>;
}

/**
 * 把一次中途决策拼成 Jev 请求：Choice 选屏幕选项 + Noul 问有没有合适的。
 * 纯函数，不发网，测试直接断言请求体。
 */
export function buildJevRequest(input: DeciderInput, model = JEV_MODEL): JevSystemOneRequest {
  const criteria: Record<string, string> = {};
  for (const o of input.options) criteria[o.id] = o.description ? `${o.label}（${o.description}）` : o.label;
  return {
    model,
    state: `任务：${input.context}\n卡住的步骤：${input.step}`,
    questions: {
      pick: {
        type: "choice",
        instructions: "当前屏幕上应该点哪个选项才能继续完成任务？只从给出的选项里选。",
        criteria,
      },
      fits: {
        type: "noul",
        instructions: "给出的选项里有没有真正能继续完成任务的？",
      },
    },
  };
}

interface JevChoiceAnswer {
  type: "choice";
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

interface JevNoulAnswer {
  type: "noul";
  noul: number;
}

/**
 * 解析 Jev 响应：Noul < 0.5（没有合适的选项）返回 null；Choice 的
 * 置信度或边际不达标也返回 null；只返回够格的结果。
 */
export function parseJevResponse(response: unknown, input: DeciderInput): DeciderResult | null {
  if (typeof response !== "object" || response === null) return null;
  const answers = (response as { answers?: Record<string, unknown> }).answers;
  if (!answers) return null;
  const fits = answers["fits"] as JevNoulAnswer | undefined;
  if (fits && typeof fits.noul === "number" && fits.noul < 0.5) return null;
  const pick = answers["pick"] as JevChoiceAnswer | undefined;
  if (!pick || pick.type !== "choice" || typeof pick.choice !== "string") return null;
  const option = input.options.find((o) => o.id === pick.choice);
  if (!option) return null;
  const probs = pick.probabilities ?? {};
  const sorted = Object.values(probs).sort((a, b) => b - a);
  const best = sorted[0] ?? pick.confidence;
  const second = sorted[1] ?? 0;
  const margin = best - second;
  if (pick.confidence < DECIDER_MIN_CONFIDENCE || margin < DECIDER_MIN_MARGIN) return null;
  return { optionId: option.id, confidence: pick.confidence, margin, source: "model" };
}

export class JevDecider implements Decider {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchFn: (url: string, init: Record<string, unknown>) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
    text: () => Promise<string>;
  }>;

  constructor(config: JevDeciderConfig) {
    this.apiKey = config.apiKey;
    // 第 50 批：live 接通前先把出口钉死——只许 https 公网（环回 http
    // 留给本地 mock），元数据/私网一律拒，key 不许被 baseUrl 带走。
    const rawBase = (config.baseUrl ?? JEV_BASE_URL).replace(/\/$/, "");
    let parsed: URL;
    try { parsed = new URL(rawBase); } catch { throw new Error(`Jev baseUrl 不合法：${rawBase}`); }
    const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
    if (isMetadataHostOrIp(parsed.hostname)) throw new Error("Jev baseUrl 指向云元数据/链路本地地址，拒绝");
    if (parsed.protocol === "http:" && !loopback) throw new Error("Jev baseUrl 明文 http 只许环回，公网须 https");
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`Jev baseUrl 只支持 http/https：${rawBase}`);
    if (parsed.protocol === "https:" && isPrivateOrReservedHost(parsed.hostname) && !loopback) {
      throw new Error("Jev baseUrl 指向私网/保留地址，拒绝");
    }
    this.baseUrl = rawBase;
    this.model = config.model ?? JEV_MODEL;
    this.fetchFn = config.fetchFn ?? (fetch as unknown as (url: string, init: Record<string, unknown>) => Promise<{
      ok: boolean;
      status: number;
      json: () => Promise<unknown>;
      text: () => Promise<string>;
    }>);
  }

  async decide(input: DeciderInput): Promise<DeciderResult | null> {
    const res = await this.fetchFn(`${this.baseUrl}${JEV_SYSTEMONE_PATH}`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildJevRequest(input, this.model)),
      // 第 50 批：不跟重定向（Bearer 不许被 307 带走）、30 秒超时罩正文。
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      // 第 47 批：上游错误体截断前先脱敏（本客户端 key 作 knownValues）。
      const body = scrubSecretText((await res.text()).slice(0, 1_000_000), [this.apiKey]);
      throw new Error(`Jev 调用失败（HTTP ${res.status}）：${body}`.slice(0, 500));
    }
    const text = await res.text();
    if (text.length > 1_000_000) throw new Error("Jev 响应体超过 1MB 上限");
    // 注入 fetchFn 的测试接缝可能只给 json()、text() 为空；真 fetch 的
    // text() 就是正文，非空时以它为准并先封顶再解析。
    let data: unknown;
    if (text) {
      try { data = JSON.parse(text); } catch { throw new Error("Jev 响应不是合法 JSON"); }
    } else {
      data = await res.json();
    }
    return parseJevResponse(data, input);
  }
}

/**
 * 建一个 Jev 决策器；没有 key 返回 null（调用方不许假装有决策器）。
 * key 从哪里来：用户给 TYPESAFE_API_KEY（Secure Vault 流程），
 * 第一次 live 调用前须用户批测试预算。
 */
export function createJevDecider(config: { apiKey?: string | null; baseUrl?: string; model?: string; fetchFn?: JevDeciderConfig["fetchFn"] }): JevDecider | null {
  const key = (config.apiKey ?? "").trim();
  if (!key) return null;
  return new JevDecider({ apiKey: key, baseUrl: config.baseUrl, model: config.model, fetchFn: config.fetchFn });
}
