// tests/node/test-livekit-voice.test.ts — 十年清单第 9 项：LiveKit 语音（一对一）。
// 假 Room/Session/插件工厂 + 真 AccessToken 签发 + 真 Silero VAD 本地加载：
// 覆盖配置解析、服务端凭据、房间名、token 签发、流水线拼装（各环节可换
// provider）、BYOK 未配时的明确报错、打断（插话立刻停、记断点）、成本上限触发、
// 敏感意图扣下、一对一人数守卫、CLI、事件注册。真机/真模型未验证（见
// docs/voice-livekit.md 的诚实边界）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import { loadConfig } from "../../src/config.ts";
import {
  DEFAULT_LIVEKIT_VOICE_CONFIG, LIVEKIT_GREETING, LiveKitCostTracker,
  buildLiveKitPlugins, formatLiveKitCallSummary, handleLiveKitVoice,
  liveKitGuardrailReply, mintLiveKitToken, resolveLiveKitServerCredentials,
  resolveLiveKitVoiceConfig, runLiveKitCall, validateLiveKitRoomName,
  type LiveKitModelUsage, type LiveKitPlugins, type LiveKitRoomLike,
  type LiveKitSessionLike, type LiveKitVoiceConfig,
} from "../../src/livekitVoice.ts";
import { endVoiceCall, formatCallSummary, listVoiceCalls, startVoiceCall } from "../../src/voiceCall.ts";
import { loadVoiceCallStore } from "../../src/voiceCall.ts";

function setup() {
  return { home: mkdtempSync(join(tmpdir(), "nyra-livekit-home-")) };
}

const FAKE_ENV = {
  LIVEKIT_URL: "wss://fake.livekit.cloud",
  LIVEKIT_API_KEY: "fake-api-key",
  LIVEKIT_API_SECRET: "fake-api-secret-0123456789abcdef",
  DEEPGRAM_API_KEY: "fake-deepgram-key",
};

function livekitConfig(patch: Partial<LiveKitVoiceConfig> = {}): LiveKitVoiceConfig {
  return { ...DEFAULT_LIVEKIT_VOICE_CONFIG, enabled: true, ...patch };
}

function configWithLivekit(patch: Partial<LiveKitVoiceConfig> = {}): Record<string, unknown> {
  return { provider: "deepseek", voice: { livekit: livekitConfig(patch) } };
}

/** 临时把 DEEPSEEK_API_KEY 设成假 key（resolveProvider 读它；用完恢复）。 */
function withFakeDeepseekKey<T>(fn: () => T): T {
  const prev = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "fake-deepseek-key";
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prev;
  }
}

/** 假插件工厂：只记调用参数，不碰网络。 */
function fakeFactories(calls: Record<string, unknown[]>) {
  const tag = (name: string) => (opts: unknown) => {
    calls[name] = [...(calls[name] ?? []), opts];
    return { __fake: name, ...(opts as Record<string, unknown>) };
  };
  return {
    createVad: async (opts: { minSilenceMs: number }) => {
      calls.vad = [...(calls.vad ?? []), opts];
      return { __fake: "vad", ...opts } as never;
    },
    createOpenAiStt: tag("openai-stt") as never,
    createDeepgramStt: tag("deepgram-stt") as never,
    createLlm: tag("llm") as never,
    createOpenAiTts: tag("openai-tts") as never,
  };
}

/** 假 Room：事件驱动，participant 进出可手动触发。 */
class FakeRoom implements LiveKitRoomLike {
  remoteParticipants = new Map<string, { identity: string }>();
  connected = false;
  disconnected = false;
  private handlers = new Map<string, Array<(...args: never[]) => void>>();
  on(event: string, cb: (...args: never[]) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }
  emit(event: string, ...args: never[]): void {
    for (const cb of this.handlers.get(event) ?? []) cb(...args);
  }
  hasHandler(event: string): boolean {
    return (this.handlers.get(event)?.length ?? 0) > 0;
  }
  async connect(_url: string, _token: string): Promise<void> {
    this.connected = true;
  }
  async disconnect(): Promise<void> {
    this.disconnected = true;
  }
  addParticipant(id: string): void {
    this.remoteParticipants.set(id, { identity: id });
    this.emit("participantConnected", { identity: id } as never);
  }
  removeParticipant(id: string): void {
    this.remoteParticipants.delete(id);
    this.emit("participantDisconnected", { identity: id } as never);
  }
}

/** 假 Session：事件驱动，say/interrupt 只记调用。 */
class FakeSession implements LiveKitSessionLike {
  said: Array<{ text: string; opts?: { allowInterruptions?: boolean } }> = [];
  interrupted = 0;
  started = false;
  closed = false;
  usage: { modelUsage?: LiveKitModelUsage[] } = { modelUsage: [] };
  private handlers = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
  on(event: string, cb: (ev: Record<string, unknown>) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }
  emit(event: string, ev: Record<string, unknown>): void {
    for (const cb of this.handlers.get(event) ?? []) cb(ev);
  }
  hasHandler(event: string): boolean {
    return (this.handlers.get(event)?.length ?? 0) > 0;
  }
  async start(_opts: { agent: unknown; room: unknown }): Promise<void> {
    this.started = true;
  }
  say(text: string, opts?: { allowInterruptions?: boolean }): unknown {
    this.said.push({ text, opts });
    return {};
  }
  interrupt(_opts?: { force?: boolean }): unknown {
    this.interrupted += 1;
    return {};
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

// 纯等待预算默认 10s（原 3s 在慢机/CI 抖动下误红）；各用例框架超时
// 15s（bunfig）仍盖得住，条件一成立立刻返回、不拖慢正常路径。
async function until(fn: () => boolean, ms = 10000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("等待超时");
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---- 配置解析 ----

test("配置：默认关、openai STT/TTS、中文、上限 $2.00、自动轮次检测", () => {
  const cfg = resolveLiveKitVoiceConfig({});
  expect(cfg.enabled).toBe(false);
  expect(cfg.sttProvider).toBe("openai");
  expect(cfg.ttsProvider).toBe("openai");
  expect(cfg.sttLanguage).toBe("zh");
  expect(cfg.maxCostUsdPerCall).toBe(2.0);
  expect(cfg.turnDetection).toBe("auto");
  expect(cfg.endpointingMinDelayMs).toBe(500);
  expect(cfg.endpointingMaxDelayMs).toBe(3000);
  expect(cfg.maxCallMinutes).toBe(120);
  expect(cfg.joinTimeoutSeconds).toBe(300);
});

test("配置：脏值回退默认，不抛错", () => {
  const cfg = resolveLiveKitVoiceConfig({
    voice: {
      livekit: {
        enabled: "yes",
        stt_provider: "bogus",
        tts_provider: "elevenlabs",
        max_cost_usd_per_call: -5,
        turn_detection: "magic",
        endpointing_min_delay_ms: 1,
        max_call_minutes: 99999,
      },
    },
  });
  expect(cfg.enabled).toBe(false);
  expect(cfg.sttProvider).toBe("openai");
  expect(cfg.ttsProvider).toBe("openai");
  expect(cfg.maxCostUsdPerCall).toBe(2.0);
  expect(cfg.turnDetection).toBe("auto");
  expect(cfg.endpointingMinDelayMs).toBe(500);
  expect(cfg.maxCallMinutes).toBe(120);
});

test("配置：显式值生效（deepgram、指定模型、上限 0 = 不设上限）", () => {
  const cfg = resolveLiveKitVoiceConfig({
    voice: {
      livekit: {
        enabled: true, stt_provider: "deepgram", stt_model: "nova-2",
        llm_model: "deepseek-chat", max_cost_usd_per_call: 0, turn_detection: "vad",
      },
    },
  });
  expect(cfg.enabled).toBe(true);
  expect(cfg.sttProvider).toBe("deepgram");
  expect(cfg.sttModel).toBe("nova-2");
  expect(cfg.llmModel).toBe("deepseek-chat");
  expect(cfg.maxCostUsdPerCall).toBe(0);
  expect(cfg.turnDetection).toBe("vad");
});

// ---- 凭据与房间名 ----

test("服务端凭据：缺项一次性报清，不逐项试", () => {
  expect(() => resolveLiveKitServerCredentials(DEFAULT_LIVEKIT_VOICE_CONFIG, {})).toThrow("LIVEKIT_URL");
  try {
    resolveLiveKitServerCredentials(DEFAULT_LIVEKIT_VOICE_CONFIG, {});
    expect.unreachable();
  } catch (err: unknown) {
    const msg = (err as Error).message;
    expect(msg).toContain("LIVEKIT_API_KEY");
    expect(msg).toContain("LIVEKIT_API_SECRET");
  }
  const creds = resolveLiveKitServerCredentials(
    { ...DEFAULT_LIVEKIT_VOICE_CONFIG, url: "wss://x.livekit.cloud" },
    { LIVEKIT_API_KEY: "k", LIVEKIT_API_SECRET: "s" },
  );
  expect(creds.url).toBe("wss://x.livekit.cloud");
});

test("服务端凭据：地址先看配置、再看环境变量", () => {
  const creds = resolveLiveKitServerCredentials(DEFAULT_LIVEKIT_VOICE_CONFIG, FAKE_ENV);
  expect(creds.url).toBe("wss://fake.livekit.cloud");
  expect(creds.apiKey).toBe("fake-api-key");
});

test("房间名：只认字母数字 -_，1–64 字", () => {
  expect(validateLiveKitRoomName("nyra-voice-1")).toBe("nyra-voice-1");
  expect(() => validateLiveKitRoomName("a b")).toThrow("不合法");
  expect(() => validateLiveKitRoomName("")).toThrow("不合法");
  expect(() => validateLiveKitRoomName("x".repeat(65))).toThrow("不合法");
  expect(() => validateLiveKitRoomName("room/1")).toThrow("不合法");
});

// ---- token 签发（真 AccessToken，只做 HMAC 签名，不联网） ----

test("token 签发：JWT 载荷里房间与身份对得上", async () => {
  const out = await mintLiveKitToken({
    credentials: { url: FAKE_ENV.LIVEKIT_URL, apiKey: FAKE_ENV.LIVEKIT_API_KEY, apiSecret: FAKE_ENV.LIVEKIT_API_SECRET },
    room: "nyra-voice-1",
    identity: "user",
  });
  expect(out.url).toBe(FAKE_ENV.LIVEKIT_URL);
  expect(out.room).toBe("nyra-voice-1");
  const payload = JSON.parse(Buffer.from(out.token.split(".")[1], "base64url").toString("utf-8")) as Record<string, unknown>;
  expect(payload.sub).toBe("user");
  const video = payload.video as Record<string, unknown>;
  expect(video.room).toBe("nyra-voice-1");
  expect(video.roomJoin).toBe(true);
  expect(video.canPublish).toBe(true);
  expect(video.canSubscribe).toBe(true);
});

// ---- 流水线拼装 ----

test("流水线拼装：默认 openai STT/LLM/TTS + Silero VAD，各环节拿到应有的参数", async () => {
  const calls: Record<string, unknown[]> = {};
  const plugins = await withFakeDeepseekKey(() =>
    buildLiveKitPlugins({
      home: setup().home,
      config: configWithLivekit(),
      livekitCfg: livekitConfig(),
      voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
      env: FAKE_ENV,
      factories: fakeFactories(calls),
    }),
  );
  expect((calls["openai-stt"]?.[0] as Record<string, unknown>).model).toBe("whisper-1");
  expect((calls["openai-stt"]?.[0] as Record<string, unknown>).language).toBe("zh");
  expect((calls["openai-stt"]?.[0] as Record<string, unknown>).apiKey).toBe("fake-deepseek-key");
  expect((calls.llm?.[0] as Record<string, unknown>).model).toBe("deepseek-flash");
  expect((calls["openai-tts"]?.[0] as Record<string, unknown>).model).toBe("tts-1");
  expect((calls["openai-tts"]?.[0] as Record<string, unknown>).voice).toBe("alloy");
  expect(calls.vad?.length).toBe(1);
  expect(plugins.summary).toEqual({
    vad: "silero",
    sttProvider: "openai",
    sttModel: "whisper-1",
    llmProvider: "deepseek",
    llmModel: "deepseek-flash",
    ttsProvider: "openai",
    ttsModel: "tts-1",
    ttsVoice: "alloy",
  });
});

test("流水线拼装：stt_provider=deepgram 时走 Deepgram（nova-3），没 key 就明确报错", async () => {
  const calls: Record<string, unknown[]> = {};
  const plugins = await withFakeDeepseekKey(() =>
    buildLiveKitPlugins({
      home: setup().home,
      config: configWithLivekit({ sttProvider: "deepgram" }),
      livekitCfg: livekitConfig({ sttProvider: "deepgram" }),
      voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
      env: FAKE_ENV,
      factories: fakeFactories(calls),
    }),
  );
  expect((calls["deepgram-stt"]?.[0] as Record<string, unknown>).model).toBe("nova-3");
  expect((calls["deepgram-stt"]?.[0] as Record<string, unknown>).apiKey).toBe("fake-deepgram-key");
  expect(plugins.summary.sttProvider).toBe("deepgram");

  await expect(
    withFakeDeepseekKey(() =>
      buildLiveKitPlugins({
        home: setup().home,
        config: configWithLivekit({ sttProvider: "deepgram" }),
        livekitCfg: livekitConfig({ sttProvider: "deepgram" }),
        voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
        env: { ...FAKE_ENV, DEEPGRAM_API_KEY: "" },
        factories: fakeFactories({}),
      }),
    ),
  ).rejects.toThrow("DEEPGRAM_API_KEY");
});

test("流水线拼装：LLM 是 CLI provider 时明确报错，不编模型", async () => {
  await expect(
    buildLiveKitPlugins({
      home: setup().home,
      config: { provider: "codex", voice: { livekit: livekitConfig() } },
      livekitCfg: livekitConfig(),
      voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
      env: FAKE_ENV,
      factories: fakeFactories({}),
    }),
  ).rejects.toThrow("CLI provider");
});

test("流水线拼装：LLM 没配 key 时明确报错", async () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try {
    await expect(
      buildLiveKitPlugins({
        home: setup().home,
        config: configWithLivekit(),
        livekitCfg: livekitConfig(),
        voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
        env: FAKE_ENV,
        factories: fakeFactories({}),
      }),
    ).rejects.toThrow("未配 API 密钥");
  } finally {
    if (prev === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prev;
  }
});

test("流水线拼装：不支持的 STT/TTS 名字立刻报错并列出支持的", async () => {
  await expect(
    withFakeDeepseekKey(() =>
      buildLiveKitPlugins({
        home: setup().home,
        config: configWithLivekit(),
        livekitCfg: { ...livekitConfig(), sttProvider: "bogus" as never },
        voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
        env: FAKE_ENV,
        factories: fakeFactories({}),
      }),
    ),
  ).rejects.toThrow("openai、deepgram");
  await expect(
    withFakeDeepseekKey(() =>
      buildLiveKitPlugins({
        home: setup().home,
        config: configWithLivekit(),
        livekitCfg: { ...livekitConfig(), ttsProvider: "elevenlabs" as never },
        voiceCfg: { sttPricePerMinUsd: null, ttsPricePer1kCharsUsd: null } as never,
        env: FAKE_ENV,
        factories: fakeFactories({}),
      }),
    ),
  ).rejects.toThrow("openai");
});

test("真插件构造：OpenAI LLM/STT/TTS 与 Deepgram STT 只构造不联网，不抛错", async () => {
  // Deepgram 插件构造前要先初始化 LiveKit 的 logger（生产代码里
  // buildLiveKitPlugins 已在走真工厂前做这一步；这里是直接构造的测试）。
  // 三个包并行 import（第 23 批；串行实测约 2.9 秒，构造本身只要几毫秒）。
  const [{ initializeLogger }, { LLM, STT, TTS }, { STT: DgStt }] = await Promise.all([
    import("@livekit/agents"),
    import("@livekit/agents-plugin-openai"),
    import("@livekit/agents-plugin-deepgram"),
  ]);
  initializeLogger({ pretty: false });
  expect(() => new LLM({ model: "deepseek-chat", apiKey: "fake", baseURL: "https://api.deepseek.com/v1" })).not.toThrow();
  expect(() => new STT({ model: "whisper-1", language: "zh", apiKey: "fake", baseURL: "https://api.deepseek.com/v1" })).not.toThrow();
  expect(() => new TTS({ model: "tts-1", voice: "alloy", apiKey: "fake", baseURL: "https://api.deepseek.com/v1" })).not.toThrow();
  expect(() => new DgStt({ apiKey: "fake", model: "nova-3", language: "zh" })).not.toThrow();
  // 真包 import 在慢运行器上构造性慢，显式 30 秒（同真 VAD 用例口径）。
}, 30000);

test("真 VAD：Silero 模型从包里本地加载，不联网", async () => {
  const { VAD } = await import("@livekit/agents-plugin-silero");
  const vad = await VAD.load({ minSilenceDuration: 500 });
  expect(vad.label).toBe("silero.VAD");
}, 30000);

// ---- 成本跟踪 ----

test("成本跟踪：三本账分开算，单价未知记未计价、不编总数", () => {
  const t = new LiveKitCostTracker();
  t.addLlm(1_000_000, 500_000, { inputPer1M: 1, outputPer1M: 2 });
  expect(t.spentUsd).toBe(2);
  t.addStt(60, 0.006);
  expect(t.spentUsd).toBe(2.006);
  t.addTts(1000, 0.015);
  expect(t.spentUsd).toBe(2.021);
  expect(t.exceeded(2.021)).toBe(true);
  expect(t.exceeded(3)).toBe(false);
  expect(t.exceeded(0)).toBe(false);

  const u = new LiveKitCostTracker();
  u.addLlm(100, 100, null);
  expect(u.spentUsd).toBe(null);
  expect(u.unpriced).toBe(true);
  expect(u.exceeded(0.0001)).toBe(false);
});

test("成本跟踪：session 用量按 type 分账，未知 type 忽略", () => {
  const t = new LiveKitCostTracker();
  t.addSessionUsage(
    {
      modelUsage: [
        { type: "llm_usage", model: "deepseek-chat", inputTokens: 1_000_000, outputTokens: 0 },
        { type: "stt_usage", model: "nova-3", audioDurationMs: 60000 },
        { type: "tts_usage", model: "tts-1", charactersCount: 2000 },
        { type: "weird_usage", model: "x" },
      ],
    },
    (model) => (model === "deepseek-chat" ? { inputPer1M: 1, outputPer1M: 2 } : null),
    0.006,
    0.015,
  );
  // LLM $1 + STT $0.006 + TTS $0.03 = $1.036
  expect(t.spentUsd).toBe(1.036);
});

// ---- 通话会话（假 Room/Session） ----

function fakePlugins(): LiveKitPlugins {
  const fake = { __fake: "plugin" };
  return {
    vad: fake as never,
    stt: fake as never,
    llm: fake as never,
    tts: fake as never,
    summary: {
      vad: "silero", sttProvider: "openai", sttModel: "whisper-1",
      llmProvider: "deepseek", llmModel: "deepseek-chat",
      ttsProvider: "openai", ttsModel: "tts-1", ttsVoice: "alloy",
    },
  };
}

function runnerDeps(room: FakeRoom, session: FakeSession, timers: Array<() => void>) {
  return {
    createRoom: () => room as unknown as LiveKitRoomLike,
    createSession: () => session as unknown as LiveKitSessionLike,
    mintToken: async () => ({ token: "fake-jwt", url: FAKE_ENV.LIVEKIT_URL, room: "nyra-voice-1", identity: "nyra-voice-agent" }),
    createPlugins: async () => fakePlugins(),
    onSignal: () => {},
    setTimer: (cb: () => void) => {
      timers.push(cb);
      return timers.length;
    },
    clearTimer: () => {},
  };
}

test("通话会话：接通播身份披露，对方离开即挂断，总结数字对得上", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  const p = runLiveKitCall({
    home, room: "nyra-voice-1",
    config: { ...configWithLivekit(), pricing: {} },
    env: FAKE_ENV,
    deps: runnerDeps(room, session, timers),
  });
  await until(() => session.started);
  expect(session.said[0]?.text).toBe(LIVEKIT_GREETING);
  room.addParticipant("user-1");
  session.emit("user_input_transcribed", { transcript: "你好", isFinal: true, itemId: "item-1", speakerId: null, language: "zh" });
  session.emit("conversation_item_added", { item: { role: "assistant", text: "你好呀" } });
  room.removeParticipant("user-1");
  const summary = await p;
  expect(summary.endReason).toBe("peer_left");
  expect(summary.turns).toBe(1);
  expect(summary.ttsChars).toBe(3);
  expect(summary.callId.startsWith("call-")).toBe(true);
  // 账本里只记指纹与字数，不记转写原文
  const store = loadVoiceCallStore(home);
  const call = store.calls.find((c) => c.id === summary.callId)!;
  expect(call.transport).toBe("livekit");
  expect(call.status).toBe("ended");
  expect(call.segments.length).toBe(1);
  expect(call.segments[0]?.textHash).toMatch(/^[0-9a-f]{12}$/);
  expect(call.segments[0]?.chars).toBe(2);
  const raw = readFileSync(join(home, "voice-calls.json"), "utf-8");
  expect(raw).not.toContain("你好");
  expect(formatLiveKitCallSummary(summary)).toContain("已挂断（peer_left）");
});

test("通话会话：信号监听清理函数在挂断时被调用（第 41 批）", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  let cleanups = 0;
  const deps = {
    ...runnerDeps(room, session, timers),
    onSignal: () => () => { cleanups += 1; },
  };
  const p = runLiveKitCall({
    home, room: "nyra-voice-1",
    config: { ...configWithLivekit(), pricing: {} },
    env: FAKE_ENV,
    deps,
  });
  await until(() => session.started);
  room.addParticipant("user-1");
  room.removeParticipant("user-1");
  const summary = await p;
  expect(summary.endReason).toBe("peer_left");
  expect(cleanups).toBe(1);
});

test("通话会话：打断只计数与记断点，不替 session 再调一次 interrupt", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  const p = runLiveKitCall({
    home, room: "nyra-voice-1",
    config: { ...configWithLivekit(), pricing: {} },
    env: FAKE_ENV,
    deps: runnerDeps(room, session, timers),
  });
  await until(() => session.started);
  room.addParticipant("user-1");
  // agent 正在说，用户开口 = 一次打断
  session.emit("agent_state_changed", { oldState: "listening", newState: "speaking" });
  session.emit("user_state_changed", { oldState: "listening", newState: "speaking" });
  room.removeParticipant("user-1");
  const summary = await p;
  expect(summary.interruptions).toBe(1);
  // 停 TTS 是 session 原生行为，runner 不再调 interrupt
  expect(session.interrupted).toBe(0);
});

test("通话会话：敏感意图扣下 + 打断回读 + 读 guardrail 回读", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  const p = runLiveKitCall({
    home, room: "nyra-voice-1",
    config: { ...configWithLivekit(), pricing: {} },
    env: FAKE_ENV,
    deps: runnerDeps(room, session, timers),
  });
  await until(() => session.started);
  room.addParticipant("user-1");
  session.emit("user_input_transcribed", { transcript: "帮我付钱", isFinal: true, itemId: "item-2", speakerId: null, language: "zh" });
  room.removeParticipant("user-1");
  const summary = await p;
  expect(summary.turns).toBe(1);
  const store = loadVoiceCallStore(home);
  const call = store.calls.find((c) => c.id === summary.callId)!;
  expect(call.segments[0]?.status).toBe("held");
  expect(call.segments[0]?.heldReason).toBe("payment");
  expect(session.interrupted).toBe(1);
  expect(session.said.some((s) => s.text === liveKitGuardrailReply("payment"))).toBe(true);
  // 问候语 + guardrail 两句
  expect(session.said.length).toBe(2);
});

test("通话会话：成本上限触发立刻挂断（cost_capped），先记事件再挂", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  const config = { ...configWithLivekit(), pricing: { "deepseek-chat": { input_per_1m: 1, output_per_1m: 2 } } };
  const p = runLiveKitCall({
    home, room: "nyra-voice-1", config, env: FAKE_ENV,
    deps: runnerDeps(room, session, timers),
  });
  await until(() => session.started);
  room.addParticipant("user-1");
  // 100 万输入 + 100 万输出 token = $1 + $2 = $3，超默认上限 $2.00
  session.emit("session_usage_updated", {
    usage: { modelUsage: [{ type: "llm_usage", provider: "deepseek", model: "deepseek-chat", inputTokens: 1_000_000, outputTokens: 1_000_000 }] },
  });
  const summary = await p;
  expect(summary.endReason).toBe("cost_capped");
  expect(summary.costUsd).toBe(3);
  expect(session.closed).toBe(true);
  expect(room.disconnected).toBe(true);
});

test("通话会话：第二个人进房间就挂断（只支持一对一）", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  const p = runLiveKitCall({
    home, room: "nyra-voice-1",
    config: { ...configWithLivekit(), pricing: {} },
    env: FAKE_ENV,
    deps: runnerDeps(room, session, timers),
  });
  await until(() => session.started);
  room.addParticipant("user-1");
  room.addParticipant("user-2");
  const summary = await p;
  expect(summary.endReason).toBe("too_many_participants");
  expect(session.closed).toBe(true);
});

test("通话会话：没人进房间，到时挂断（no_peer_joined）", async () => {
  const { home } = setup();
  const room = new FakeRoom();
  const session = new FakeSession();
  const timers: Array<() => void> = [];
  const p = runLiveKitCall({
    home, room: "nyra-voice-1",
    config: { ...configWithLivekit(), pricing: {} },
    env: FAKE_ENV,
    deps: runnerDeps(room, session, timers),
  });
  await until(() => timers.length >= 2);
  timers[0]?.();
  const summary = await p;
  expect(summary.endReason).toBe("no_peer_joined");
});

test("通话会话：没开 livekit 时进房间前就报错，不建账本记录", async () => {
  const { home } = setup();
  await expect(
    runLiveKitCall({
      home, room: "nyra-voice-1",
      config: { voice: { livekit: { ...livekitConfig(), enabled: false } } },
      env: FAKE_ENV,
      deps: runnerDeps(new FakeRoom(), new FakeSession(), []),
    }),
  ).rejects.toThrow("没开");
  expect(listVoiceCalls(home).length).toBe(0);
});

// ---- voiceCall 接线 ----

test("voiceCall 接线：transport livekit 只记账、不启动传输实例", async () => {
  const { home } = setup();
  const call = await startVoiceCall(home, { transport: "livekit" });
  expect(call.transport).toBe("livekit");
  expect(call.status).toBe("ringing");
  const ended = endVoiceCall(home, call.id);
  expect(ended.status).toBe("ended");
  expect(formatCallSummary(ended)).toContain("LiveKit");
});

// ---- CLI ----

test("CLI：status 显未开启；enable/disable 写配置；token/call 缺参数退出 2", async () => {
  const { home } = setup();
  let code = await handleLiveKitVoice(["status"], home, { config: { voice: { livekit: livekitConfig({ enabled: false }) } }, env: {} });
  expect(code).toBe(0);
  code = await handleLiveKitVoice(["enable"], home, { config: {} });
  expect(code).toBe(0);
  expect(resolveLiveKitVoiceConfig(loadConfig(home)).enabled).toBe(true);
  code = await handleLiveKitVoice(["disable"], home, { config: loadConfig(home) });
  expect(code).toBe(0);
  expect(resolveLiveKitVoiceConfig(loadConfig(home)).enabled).toBe(false);
  code = await handleLiveKitVoice(["token"], home, { config: {}, env: FAKE_ENV });
  expect(code).toBe(2);
  code = await handleLiveKitVoice(["call"], home, { config: {}, env: FAKE_ENV });
  expect(code).toBe(2);
  code = await handleLiveKitVoice(["nope"], home, { config: {}, env: FAKE_ENV });
  expect(code).toBe(2);
});

test("CLI：没开 livekit 时 call 退出 1 并指路 enable", async () => {
  const { home } = setup();
  const code = await handleLiveKitVoice(["call", "--room", "nyra-voice-1"], home, {
    config: { voice: { livekit: livekitConfig({ enabled: false }) } },
    env: FAKE_ENV,
  });
  expect(code).toBe(1);
});

// ---- 事件注册 ----

test("事件注册：5 个新 LiveKit 事件可写，未知类型仍拒绝", () => {
  const { home } = setup();
  const store = new RunStore(join(home, "runs"));
  const run = store.create("t", "sess-1", tmpdir(), "full", 5);
  store.appendEvent(run.run_id, "voice_livekit_started", { call_id: "c1", room: "r1", stt_provider: "openai", tts_provider: "openai", llm_model: "deepseek-chat" });
  store.appendEvent(run.run_id, "voice_livekit_ended", { call_id: "c1", duration_seconds: 10, turns: 2, interruptions: 1, cost_usd: 0.01, end_reason: "peer_left" });
  store.appendEvent(run.run_id, "voice_livekit_interrupted", { call_id: "c1", text_hash: "abcdef123456", elapsed_ms: 1200 });
  store.appendEvent(run.run_id, "voice_livekit_cost_capped", { call_id: "c1", cap_usd: 2, spent_usd: 2.5 });
  store.appendEvent(run.run_id, "voice_livekit_reconnected", { call_id: "c1", attempt: 1 });
  expect(() => store.appendEvent(run.run_id, "voice_livekit_nope", {})).toThrow("运行事件无效");
});
