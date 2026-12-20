// tests/node/test-batch126-token-stream.test.ts — 第126批：模型 token
// 流式闭环。假 SSE 流守卫：解析拼装、provider 流式、JSON 回退、
// 流内错误、取消、兜底链首增量前切换/后不重放、agent 增量事件。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SseChatAccumulator } from "../../src/providerStream.ts";
import {
  Provider, ProviderError, FallbackProvider,
  type ProviderLike, type ResolvedProvider,
} from "../../src/providers.ts";
import { Agent } from "../../src/agent.ts";
import { REGISTERED_EVENT_TYPES } from "../../src/runs.ts";

function cfg(): ResolvedProvider {
  return {
    name: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash",
    apiKey: "sk-test", auth: "env", connectorName: null, allowedHosts: [],
    keySource: "env", hasKey: true, envKey: "DEEPSEEK_API_KEY",
    preset: { name: "deepseek", baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-flash", envKey: "DEEPSEEK_API_KEY" },
  } as ResolvedProvider;
}

const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  sse({ id: "c1", model: "deepseek-flash", choices: [{ delta, finish_reason: null }], ...extra });

test("batch126: SSE 累加器跨块拼装正文/推理/tool_calls/usage", () => {
  const acc = new SseChatAccumulator();
  const wire =
    chunk({ role: "assistant", reasoning_content: "想" }) +
    chunk({ reasoning_content: "一下", content: "你" }) +
    chunk({ content: "好", tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "read_", arguments: "{\"pa" } }] }) +
    chunk({ tool_calls: [{ index: 0, function: { name: "file", arguments: "th\":\"a\"}" } }] }) +
    sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } }) +
    "data: [DONE]\n\n";
  const deltas: string[] = [];
  // 逐 7 字符喂入，模拟任意网络分块（含多字节字符被切开的文本层等价情形）。
  for (let i = 0; i < wire.length; i += 7) {
    for (const d of acc.push(wire.slice(i, i + 7))) deltas.push((d.reasoning ?? "") + (d.content ?? ""));
  }
  expect(deltas.join("")).toBe("想一下你好");
  const out = acc.finish();
  const msg = (out["choices"] as Record<string, unknown>[])[0]!["message"] as Record<string, unknown>;
  expect(msg["content"]).toBe("你好");
  expect(msg["reasoning_content"]).toBe("想一下");
  const tc = (msg["tool_calls"] as Record<string, unknown>[])[0]!;
  expect(tc["id"]).toBe("t1");
  expect((tc["function"] as Record<string, unknown>)["name"]).toBe("read_file");
  expect((tc["function"] as Record<string, unknown>)["arguments"]).toBe("{\"path\":\"a\"}");
  expect((out["usage"] as Record<string, unknown>)["total_tokens"]).toBe(8);
  expect(out["model"]).toBe("deepseek-flash");
});

test("batch126: Provider.chatStream 发 stream 请求并透传增量", async () => {
  const origFetch = globalThis.fetch;
  let seenBody: Record<string, unknown> = {};
  (globalThis as Record<string, unknown>).fetch = async (_url: unknown, init?: Record<string, unknown>) => {
    seenBody = JSON.parse(String(init?.["body"])) as Record<string, unknown>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const enc = new TextEncoder();
        c.enqueue(enc.encode(chunk({ content: "甲" })));
        c.enqueue(enc.encode(chunk({ content: "乙" }) + "data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const got: string[] = [];
    const out = await new Provider(cfg()).chatStream(
      [{ role: "user", content: "hi" }], null, 10,
      { onDelta: (d) => { if (d.content) got.push(d.content); } },
    );
    expect(seenBody["stream"]).toBe(true);
    expect(got).toEqual(["甲", "乙"]);
    const msg = (out["choices"] as Record<string, unknown>[])[0]!["message"] as Record<string, unknown>;
    expect(msg["content"]).toBe("甲乙");
  } finally {
    (globalThis as Record<string, unknown>).fetch = origFetch;
  }
});

test("batch126: provider 回 JSON 时整段回退；流内 error 收敛为 ProviderError", async () => {
  const origFetch = globalThis.fetch;
  try {
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "整段" } }] }),
        { status: 200, headers: { "content-type": "application/json" } });
    const got: string[] = [];
    const out = await new Provider(cfg()).chatStream(
      [{ role: "user", content: "hi" }], null, 10,
      { onDelta: (d) => { if (d.content) got.push(d.content); } },
    );
    expect(got).toEqual(["整段"]);
    expect(out["choices"]).toBeDefined();

    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(chunk({ content: "半" }) + sse({ error: { message: "quota exceeded" } }),
        { status: 200, headers: { "content-type": "text/event-stream" } });
    let err: unknown = null;
    try {
      await new Provider(cfg()).chatStream([{ role: "user", content: "hi" }], null, 10, {});
    } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe("quota");
  } finally {
    (globalThis as Record<string, unknown>).fetch = origFetch;
  }
});

test("batch126: 取消信号中断流式请求", async () => {
  const origFetch = globalThis.fetch;
  (globalThis as Record<string, unknown>).fetch = async (_url: unknown, init?: Record<string, unknown>) => {
    const signal = init?.["signal"] as AbortSignal;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(chunk({ content: "甲" })));
        signal.addEventListener("abort", () => c.error(new Error("aborted")), { once: true });
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const ctl = new AbortController();
    const got: string[] = [];
    const p = new Provider(cfg()).chatStream(
      [{ role: "user", content: "hi" }], null, 10,
      { signal: ctl.signal, onDelta: (d) => { if (d.content) { got.push(d.content); ctl.abort(); } } },
    );
    let err: unknown = null;
    try { await p; } catch (e) { err = e; }
    expect(got).toEqual(["甲"]);
    expect(err).toBeDefined();
    expect(err).not.toBeInstanceOf(ProviderError); // CancelError，不是 provider 失败
  } finally {
    (globalThis as Record<string, unknown>).fetch = origFetch;
  }
});

function streamFake(name: string, impl: (onDelta: (d: { content?: string }) => void) => Promise<Record<string, unknown>>): ProviderLike {
  return {
    name, model: "m-" + name, baseUrl: "https://example.invalid",
    hasCredentials: () => true,
    chat: async () => ({ choices: [{ message: { content: "非流式" } }] }),
    chatStream: (async (_m: unknown, _t: unknown, _to: unknown, opts?: { onDelta?: (d: { content?: string }) => void }) =>
      impl(opts?.onDelta ?? (() => {}))) as ProviderLike["chatStream"],
    listModels: async () => [],
    redact: (t: string) => t,
  };
}

test("batch126: 兜底链首增量前可切换、已出增量绝不重放", async () => {
  const ok = streamFake("ok", async (onDelta) => {
    onDelta({ content: "好" });
    return { choices: [{ message: { content: "好" } }] };
  });
  const failEarly = streamFake("bad", async () => { throw new ProviderError("挂了", { kind: "server" }); });
  const chain = new FallbackProvider([failEarly, ok], null, { retryDelaysMs: [0, 0], sleep: async () => {} });
  const got: string[] = [];
  const out = await chain.chatStream([{ role: "user", content: "hi" }], null, 10,
    { onDelta: (d) => { if (d.content) got.push(d.content); } });
  expect(got).toEqual(["好"]);
  expect(chain.switches.length).toBe(1);
  expect(out["choices"]).toBeDefined();

  let okCalled = false;
  const ok2 = streamFake("ok2", async () => { okCalled = true; return { choices: [{ message: { content: "x" } }] }; });
  const failLate = streamFake("bad2", async (onDelta) => {
    onDelta({ content: "半截" });
    throw new ProviderError("中途挂了", { kind: "server" });
  });
  const chain2 = new FallbackProvider([failLate, ok2], null, { retryDelaysMs: [0, 0], sleep: async () => {} });
  let err: unknown = null;
  try {
    await chain2.chatStream([{ role: "user", content: "hi" }], null, 10, { onDelta: () => {} });
  } catch (e) { err = e; }
  expect(err).toBeInstanceOf(ProviderError);
  expect(okCalled).toBe(false); // 已出增量不切换重放
});

test("batch126: agent streamTokens 发 assistant_delta 且最终回复完整", async () => {
  expect(REGISTERED_EVENT_TYPES).toContain("assistant_delta");
  const home = mkdtempSync(join(tmpdir(), "nyra-b126-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b126-wd-"));
  const provider = streamFake("fake", async (onDelta) => {
    for (const part of ["你", "好", "，世", "界"]) onDelta({ content: part });
    return { choices: [{ message: { content: "你好，世界", tool_calls: [] } }] };
  });
  const agent = new Agent(provider as never, {
    home, workdir, mode: "full", skillsDirs: [], streamTokens: true,
  });
  const deltas: string[] = [];
  agent.onEvent = (kind, data) => {
    if (kind === "assistant_delta" && typeof data["content"] === "string") deltas.push(data["content"]);
  };
  const final = await agent.run("打个招呼");
  expect(final).toContain("你好，世界");
  expect(deltas.join("")).toBe("你好，世界");
  // 合并发出：小增量不逐 token 发事件（4 个增量合并为 1 条）。
  expect(deltas.length).toBe(1);
});
