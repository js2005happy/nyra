// src/providerStream.ts — 第126批：OpenAI 兼容 chat 流式（SSE）解析与拼装。
// 叶模块（零 import）：providers.ts 喂入解码后的文本块，本模块吐增量
// 并拼回与非流式 chat 同形状的响应（choices[0].message/usage/model），
// 调用方（agent/gateway）无需分叉处理。DeepSeek 的 reasoning_content
// 增量单独透传且拼回 message（思考模式下轮须原样带回，见 agent.ts）。
// 封顶：单行上限防无换行狂流吃内存；总量封顶在 providers 读取层。

export interface ChatStreamDelta {
  /** 正文增量（可能为空串时不发）。 */
  content?: string;
  /** 推理增量（DeepSeek reasoning_content 等）。 */
  reasoning?: string;
}

export type ChatStreamDeltaHandler = (delta: ChatStreamDelta) => void;

/** 单行 SSE 上限（字符）：正常 chunk 远小于此，超限视为坏流。 */
export const SSE_LINE_CAP_CHARS = 1024 * 1024;

interface ToolCallAcc {
  id: string;
  type: string;
  name: string;
  args: string;
}

export class SseChatAccumulator {
  private buffer = "";
  private content = "";
  private reasoning = "";
  private sawReasoning = false;
  private toolCalls = new Map<number, ToolCallAcc>();
  private finishReason: string | null = null;
  private usage: Record<string, unknown> | null = null;
  private model: string | null = null;
  private id: string | null = null;
  /** 是否收到 [DONE]。 */
  done = false;
  /** 是否收到过任何 data chunk。 */
  sawChunk = false;

  /** 喂入一块文本，返回本块解出的增量（按序）。坏 JSON 行抛错收敛。 */
  push(text: string): ChatStreamDelta[] {
    this.buffer += text;
    const deltas: ChatStreamDelta[] = [];
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      this.consumeLine(line, deltas);
    }
    if (this.buffer.length > SSE_LINE_CAP_CHARS) {
      throw new Error("流式响应单行超限，已中断");
    }
    return deltas;
  }

  private consumeLine(line: string, deltas: ChatStreamDelta[]): void {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(":")) return; // 空行/注释心跳
    if (!trimmed.startsWith("data:")) return; // event:/id:/retry: 忽略
    const payload = trimmed.slice(5).trim();
    if (payload === "[DONE]") { this.done = true; return; }
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      throw new Error("流式响应包含无法解析的数据块");
    }
    if (!chunk || typeof chunk !== "object") throw new Error("流式响应包含无法解析的数据块");
    const err = chunk["error"];
    if (err && typeof err === "object") {
      const msg = (err as Record<string, unknown>)["message"];
      throw new Error(typeof msg === "string" && msg ? msg : "流式响应返回错误");
    }
    this.sawChunk = true;
    if (typeof chunk["model"] === "string") this.model = chunk["model"];
    if (typeof chunk["id"] === "string") this.id = chunk["id"];
    if (chunk["usage"] && typeof chunk["usage"] === "object") {
      this.usage = chunk["usage"] as Record<string, unknown>;
    }
    const choices = Array.isArray(chunk["choices"]) ? chunk["choices"] : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    if (!first) return;
    if (typeof first["finish_reason"] === "string") this.finishReason = first["finish_reason"];
    const delta = (first["delta"] ?? first["message"]) as Record<string, unknown> | undefined;
    if (!delta || typeof delta !== "object") return;
    const out: ChatStreamDelta = {};
    if (typeof delta["content"] === "string" && delta["content"]) {
      this.content += delta["content"];
      out.content = delta["content"];
    }
    const reasoning = delta["reasoning_content"] ?? delta["reasoning"];
    if (typeof reasoning === "string" && reasoning) {
      this.reasoning += reasoning;
      this.sawReasoning = true;
      out.reasoning = reasoning;
    } else if (typeof delta["reasoning_content"] === "string") {
      this.sawReasoning = true; // 空串也要拼回（DeepSeek 思考模式口径）
    }
    const tcs = Array.isArray(delta["tool_calls"]) ? delta["tool_calls"] : [];
    for (const raw of tcs) {
      if (!raw || typeof raw !== "object") continue;
      const tc = raw as Record<string, unknown>;
      const index = typeof tc["index"] === "number" ? tc["index"] : this.toolCalls.size;
      let acc = this.toolCalls.get(index);
      if (!acc) { acc = { id: "", type: "function", name: "", args: "" }; this.toolCalls.set(index, acc); }
      if (typeof tc["id"] === "string" && tc["id"]) acc.id = tc["id"];
      if (typeof tc["type"] === "string" && tc["type"]) acc.type = tc["type"];
      const fn = tc["function"] as Record<string, unknown> | undefined;
      if (fn && typeof fn === "object") {
        if (typeof fn["name"] === "string") acc.name += fn["name"];
        if (typeof fn["arguments"] === "string") acc.args += fn["arguments"];
      }
    }
    if (out.content || out.reasoning) deltas.push(out);
  }

  /** 流结束：残余缓冲按最后一行处理，拼回非流式同形状响应。 */
  finish(): Record<string, unknown> {
    if (this.buffer.trim()) {
      const rest = this.buffer;
      this.buffer = "";
      this.consumeLine(rest.replace(/\r$/, ""), []);
    }
    if (!this.sawChunk) throw new Error("流式响应没有返回任何数据块");
    const message: Record<string, unknown> = { role: "assistant", content: this.content };
    if (this.sawReasoning) message["reasoning_content"] = this.reasoning;
    if (this.toolCalls.size) {
      message["tool_calls"] = [...this.toolCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, acc]) => ({
          id: acc.id, type: acc.type,
          function: { name: acc.name, arguments: acc.args },
        }));
    }
    const out: Record<string, unknown> = {
      choices: [{ message, finish_reason: this.finishReason }],
    };
    if (this.id) out["id"] = this.id;
    if (this.model) out["model"] = this.model;
    if (this.usage) out["usage"] = this.usage;
    return out;
  }
}

/** 链级流式用的最小 provider 形状（结构类型，避免与 providers.ts 循环 import）。 */
export interface StreamProviderLike {
  name: string;
  chat(messages: never, tools?: Record<string, unknown>[] | null, timeout?: number, opts?: { signal?: AbortSignal | undefined }): Promise<Record<string, unknown>>;
  chatStream?(messages: never, tools?: Record<string, unknown>[] | null, timeout?: number, opts?: { signal?: AbortSignal | undefined; onDelta?: ChatStreamDeltaHandler | undefined }): Promise<Record<string, unknown>>;
}
export interface StreamProviderError extends Error {
  kind: string;
  status: number | null;
  retryAfterMs: number | null;
  recoverable: boolean;
}
export interface StreamRetryRecord { provider: string; attempt: number; kind: string; delayMs: number }
export interface StreamChainDeps {
  ProviderError: new (message: string, opts?: { kind?: string }) => StreamProviderError;
  isTransient: (exc: unknown) => boolean;
  jitter: (baseMs: number) => number;
  cancelError: (signal: AbortSignal) => Error;
  maxRetries: number;
}

/**
 * 第126批：链级流式共用核（Fallback/KeyRotating 共用）。
 * 铁律：已向调用方发出任一增量后，失败一律直抛——重试/切换重放会让
 * 界面出现重复正文。首增量前的瞬时错误同 provider 重试、其余按
 * canSwitch 判定切换（口径与各自 chat 一致）。链内 provider 没实现
 * chatStream 时走 chat、正文整段发一次增量（兼容回退）。
 */
export async function chatStreamChain(
  providers: StreamProviderLike[],
  messages: unknown[],
  tools: Record<string, unknown>[] | null | undefined,
  timeout: number,
  opts: { signal?: AbortSignal | undefined; onDelta?: ChatStreamDeltaHandler | undefined } | undefined,
  chain: {
    retryDelaysMs: number[];
    retrySleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    onRetry: ((record: StreamRetryRecord) => void) | null;
    retries: StreamRetryRecord[];
    label: (index: number) => string;
    canSwitch: (exc: StreamProviderError) => boolean;
    safeError: (provider: StreamProviderLike, exc: StreamProviderError) => string;
    onSwitchTo: (index: number, exc: StreamProviderError, safe: string) => void;
    setActive: (index: number) => void;
  },
  deps: StreamChainDeps,
): Promise<Record<string, unknown>> {
  if (opts?.signal?.aborted) throw deps.cancelError(opts.signal);
  const started = Date.now();
  const budgetMs = timeout * 2 * 1000;
  let lastExc: StreamProviderError | null = null;
  for (let index = 0; index < providers.length; index++) {
    const provider = providers[index]!;
    const remainingMs = budgetMs - (Date.now() - started);
    if (index > 0 && remainingMs < 100) break;
    let attemptTimeout = index === 0 ? timeout : Math.min(timeout, remainingMs / 1000);
    let attempt = 0;
    while (true) {
      let emitted = false;
      const onDelta: ChatStreamDeltaHandler = (delta) => {
        emitted = true;
        opts?.onDelta?.(delta);
      };
      try {
        let result: Record<string, unknown>;
        if (provider.chatStream) {
          result = await provider.chatStream(messages as never, tools, attemptTimeout, { signal: opts?.signal, onDelta });
        } else {
          result = await provider.chat(messages as never, tools, attemptTimeout, { signal: opts?.signal });
          const choices = result["choices"] as Record<string, unknown>[] | undefined;
          const msg = choices?.[0]?.["message"] as Record<string, unknown> | undefined;
          if (typeof msg?.["content"] === "string" && msg["content"]) onDelta({ content: msg["content"] });
        }
        chain.setActive(index);
        return result;
      } catch (exc: unknown) {
        if (!(exc instanceof deps.ProviderError)) throw exc;
        if (emitted) throw exc; // 已出增量：绝不重放
        lastExc = exc;
        if (deps.isTransient(exc) && attempt < deps.maxRetries) {
          const base = chain.retryDelaysMs[Math.min(attempt, chain.retryDelaysMs.length - 1)] ?? 1000;
          const delay = Math.max(deps.jitter(base), exc.retryAfterMs ?? 0);
          const leftMs = budgetMs - (Date.now() - started);
          const retryTimeout = Math.min(attemptTimeout, (leftMs - delay - 100) / 1000);
          if (retryTimeout >= 0.2) {
            const record: StreamRetryRecord = { provider: chain.label(index), attempt: attempt + 1, kind: exc.kind, delayMs: Math.round(delay) };
            chain.retries.push(record);
            chain.onRetry?.(record);
            attempt += 1;
            attemptTimeout = retryTimeout;
            try {
              await chain.retrySleep(delay, opts?.signal);
            } catch {
              if (opts?.signal?.aborted) throw deps.cancelError(opts.signal);
              throw exc;
            }
            continue;
          }
        }
        if (!chain.canSwitch(exc)) throw exc;
        if (index + 1 >= providers.length) throw exc;
        chain.onSwitchTo(index, exc, chain.safeError(provider, exc));
        break;
      }
    }
  }
  throw lastExc ?? new deps.ProviderError("全部模型都失败了", { kind: "unknown" });
}

