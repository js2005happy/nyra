// src/livekitVoice.ts — 十年清单第 9 项：LiveKit 语音（一对一，最小可用版）。
//
// 用 LiveKit Agents 开源栈（Node.js 版）接一对一语音通话：VAD→STT→LLM→TTS
// 级联流水线，默认级联（可换 provider、成本可控），模型走 BYOK、不绑死一家；
// 打断处理靠 AgentSession 原生支持（用户插话立刻停 TTS、轮次切换）；先一对一，
// 不做群组；不自研媒体栈。
//
// 借鉴点（只借想法，不搬代码）：
//   - AgentCall 对照（research_notes/nyra-agentcall-parity-20261203.md §1.4）：
//     VAD 间隔缓冲拼句、打断防护（等安静再开口、被打断停下并记断点）、句子追踪
//     （知道哪句话被打断、在哪断的）、自动重连——四条都写进本批的验收与实现；
//     事件/命令协议形态只借名字风格，不照抄；托管计费路线不学。
//   - Mika（~/workspace/mika，只读参考、不安装）：按住说话（hold-to-talk）的
//     “说完再发、不抢屏”分寸；随时打断/叫停后汇报进度并可继续；Ask 模式
//     （花钱前先问）与 Autonomous 模式的分寸——语音里花钱/对外发送一律先问，
//     不做无护栏的自动行为；后台运行不抢屏；无自有服务器、走 BYOK。
//
// 诚实边界（本批没做的，别当成已做）：
//   - 真机/真模型未验证：流水线拼装、打断、成本上限、BYOK 报错只在假
//     session/假 room/假 provider 上验过；接通真 LiveKit 服务器、真 STT/TTS/
//     LLM 跑一通完整通话，等用户配好 LIVEKIT_URL + LIVEKIT_API_KEY +
//     LIVEKIT_API_SECRET 与各 provider 的 key 后再做（见 docs/voice-livekit.md）。
//   - 本批只做直连加入（direct join）：本机 CLI 以 agent 身份直接进房间；
//     LiveKit worker 常驻 + 显式派发（AgentDispatch）是下一步，不在本批。
//   - 录音须对方知情：接通先播一句“我是 AI 助手 Nyra”（欧盟 AI 法案第 50 条
//     的披露要求，成本为零）；录音本身由 LiveKit 服务端配置决定，Nyra 不替
//     用户开录音。
//   - 本地 whisper.cpp 是文件级转写、不是流式 STT，接不进 LiveKit 的流式
//     流水线；LiveKit 的 STT 只认 openai/deepgram 两路（见下）。
//
// 配置：config.json 的 voice.livekit 一节（默认关，显式 opt-in）；LiveKit
// 服务端凭据只走环境变量 LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET，
// 绝不写进 config.json、代码或文档；Deepgram 的 key 只走 DEEPGRAM_API_KEY。
// 花费：每通电话有单价上限（livekit_max_cost_usd，默认 $2.00，0 = 不设上限），
// 超了立刻挂断；单价未知时不编数字，花费记未计价（只记下界）。
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { RunStore } from "./runs.ts";
import { loadConfig, resolveProvider, saveConfigAsync } from "./config.ts";
import { resolvePricing, type Pricing } from "./cost.ts";
import { resolveVoiceConfig, shortTextHash } from "./voice.ts";
import {
  answerVoiceCall, appendVoiceCallAudit, detectSensitiveIntent, endVoiceCall,
  loadVoiceCallStore, saveVoiceCallStore, startVoiceCall,
  type VoiceCall, type VoiceCallSegment,
} from "./voiceCall.ts";
import type { VoiceConfig } from "./voice.ts";
import type { AgentSession, Agent, LLM, VAD, stt, tts } from "@livekit/agents";
import type { TTSVoices } from "@livekit/agents-plugin-openai";
import type { Room } from "@livekit/rtc-node";
import { limitFromEnv } from "./resourceLimits.ts";

export class LiveKitVoiceError extends Error {}

/** LiveKit 服务端凭据（只从环境变量读，绝不落盘、绝不打印值）。 */
export interface LiveKitServerCredentials {
  url: string;
  apiKey: string;
  apiSecret: string;
}

/** STT 可换的服务商（openai = OpenAI 兼容接口，deepgram = Deepgram 流式）。 */
export const SUPPORTED_LIVEKIT_STT_PROVIDERS = ["openai", "deepgram"] as const;
export type LiveKitSttProvider = (typeof SUPPORTED_LIVEKIT_STT_PROVIDERS)[number];
/** TTS 可换的服务商（本批只有 openai；Cartesia/ElevenLabs 是扩展点，见文档）。 */
export const SUPPORTED_LIVEKIT_TTS_PROVIDERS = ["openai"] as const;
export type LiveKitTtsProvider = (typeof SUPPORTED_LIVEKIT_TTS_PROVIDERS)[number];

/** 十年清单第 9 项：LiveKit 语音的配置（config.json 的 voice.livekit 一节）。 */
export interface LiveKitVoiceConfig {
  /** 总开关，默认关（显式 opt-in 才可用）。 */
  enabled: boolean;
  /** LiveKit 服务器地址（wss://…；没配时读环境变量 LIVEKIT_URL）。 */
  url: string | null;
  /** STT 服务商，默认 openai。 */
  sttProvider: LiveKitSttProvider;
  /** STT 模型：openai 默认 whisper-1，deepgram 默认 nova-3。 */
  sttModel: string | null;
  /** STT 语言，默认 zh（中文用户）。 */
  sttLanguage: string;
  /** TTS 服务商，默认 openai。 */
  ttsProvider: LiveKitTtsProvider;
  /** TTS 模型，默认 tts-1。 */
  ttsModel: string;
  /** TTS 声音，默认 alloy。 */
  ttsVoice: string;
  /** LLM 模型：空 = 跟随当前 provider 的模型。 */
  llmModel: string | null;
  /** 每通电话花费上限（美元），默认 2.00；0 = 不设上限。 */
  maxCostUsdPerCall: number;
  /** 轮次检测：auto（让 session 自动选，优先 realtime_llm→vad→stt）、vad、stt。 */
  turnDetection: "auto" | "vad" | "stt";
  /** endpointing 最小延迟（毫秒），默认 500（SDK 默认值）。 */
  endpointingMinDelayMs: number;
  /** endpointing 最大延迟（毫秒），默认 3000（SDK 默认值）。 */
  endpointingMaxDelayMs: number;
  /** 单通电话最长（分钟），默认 120；超时挂断。 */
  maxCallMinutes: number;
  /** 等对方进房间的超时（秒），默认 300；超时挂断。 */
  joinTimeoutSeconds: number;
}

export const DEFAULT_LIVEKIT_VOICE_CONFIG: LiveKitVoiceConfig = {
  enabled: false,
  url: null,
  sttProvider: "openai",
  sttModel: null,
  sttLanguage: "zh",
  ttsProvider: "openai",
  ttsModel: "tts-1",
  ttsVoice: "alloy",
  llmModel: null,
  maxCostUsdPerCall: 2.0,
  turnDetection: "auto",
  endpointingMinDelayMs: 500,
  endpointingMaxDelayMs: 3000,
  maxCallMinutes: 120,
  joinTimeoutSeconds: 300,
};

/** 接通先播的身份披露（欧盟 AI 法案第 50 条：对方须知道自己在跟 AI 说话）。 */
export const LIVEKIT_GREETING = "你好，我是 AI 助手 Nyra。";

/** agent 的指令：身份 + 短答 + 敏感操作先问（Mika Ask 模式的分寸）。 */
export const LIVEKIT_AGENT_INSTRUCTIONS = [
  "你是 Nyra，一位 AI 助手，正在和用户进行一对一语音通话。",
  "你已经在通话开始时说过自己是 AI 助手，不用重复自我介绍。",
  "回答要简短，一两句话说清，语音不适合长篇大论。",
  "涉及付钱、转账、对外发消息、改配置这类敏感操作，不要在电话里直接做，告诉用户“这件事要文字确认，我帮你记下来”。",
  "不知道就说不知道，不要编造数字、价格、时间。",
  "用户打断你时立刻停下，听他说完再接。",
].join("\n");

/** 敏感意图被扣下时的回读（按原因分两句，只说原因、不执行动作）。 */
export function liveKitGuardrailReply(reason: "payment" | "external_send"): string {
  return reason === "payment"
    ? "这件事涉及付钱，我不能直接在电话里办。你在文字里确认一下，我再帮你做。"
    : "这件事涉及对外发消息，我不能直接在电话里办。你在文字里确认一下，我再帮你做。";
}

/** LiveKit 配置解析：非法值回退默认值，不抛错、不挡运行。 */
export function resolveLiveKitVoiceConfig(config: Record<string, unknown>): LiveKitVoiceConfig {
  const raw = config["voice"];
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const livekit = o["livekit"] && typeof o["livekit"] === "object" ? (o["livekit"] as Record<string, unknown>) : {};
  const num = (key: string, min: number, max: number, fallback: number): number => {
    const v = livekit[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fallback;
    return v;
  };
  const str = (key: string, fallback: string): string => {
    const v = livekit[key];
    return typeof v === "string" && v.trim() ? v.trim() : fallback;
  };
  const nullableStr = (key: string): string | null => {
    const v = livekit[key];
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const sttProvider = livekit["stt_provider"] === "deepgram" ? "deepgram" : "openai";
  const ttsProvider = livekit["tts_provider"] === "openai" ? "openai" : "openai";
  const turnDetection = livekit["turn_detection"] === "vad" || livekit["turn_detection"] === "stt"
    ? livekit["turn_detection"]
    : "auto";
  return {
    enabled: livekit["enabled"] === true,
    url: nullableStr("url"),
    sttProvider,
    sttModel: nullableStr("stt_model"),
    sttLanguage: str("stt_language", DEFAULT_LIVEKIT_VOICE_CONFIG.sttLanguage),
    ttsProvider,
    ttsModel: str("tts_model", DEFAULT_LIVEKIT_VOICE_CONFIG.ttsModel),
    ttsVoice: str("tts_voice", DEFAULT_LIVEKIT_VOICE_CONFIG.ttsVoice),
    llmModel: nullableStr("llm_model"),
    maxCostUsdPerCall: num("max_cost_usd_per_call", 0, 1000, DEFAULT_LIVEKIT_VOICE_CONFIG.maxCostUsdPerCall),
    turnDetection,
    endpointingMinDelayMs: num("endpointing_min_delay_ms", 100, 10000, DEFAULT_LIVEKIT_VOICE_CONFIG.endpointingMinDelayMs),
    endpointingMaxDelayMs: num("endpointing_max_delay_ms", 500, 30000, DEFAULT_LIVEKIT_VOICE_CONFIG.endpointingMaxDelayMs),
    maxCallMinutes: num("max_call_minutes", 1, 1440, DEFAULT_LIVEKIT_VOICE_CONFIG.maxCallMinutes),
    joinTimeoutSeconds: num("join_timeout_seconds", 30, 3600, DEFAULT_LIVEKIT_VOICE_CONFIG.joinTimeoutSeconds),
  };
}

/**
 * LiveKit 服务端凭据：地址先看配置、再看环境变量；key/secret 只看环境变量。
 * 缺哪项就一次性报清（不逐项试、不编默认值）。
 */
export function resolveLiveKitServerCredentials(
  cfg: LiveKitVoiceConfig,
  env: Record<string, string | undefined> = process.env,
): LiveKitServerCredentials {
  const url = cfg.url ?? (typeof env["LIVEKIT_URL"] === "string" && env["LIVEKIT_URL"].trim() ? env["LIVEKIT_URL"].trim() : "");
  const apiKey = typeof env["LIVEKIT_API_KEY"] === "string" ? env["LIVEKIT_API_KEY"].trim() : "";
  const apiSecret = typeof env["LIVEKIT_API_SECRET"] === "string" ? env["LIVEKIT_API_SECRET"].trim() : "";
  const missing: string[] = [];
  if (!url) missing.push("LIVEKIT_URL（LiveKit 服务器地址，如 wss://xxx.livekit.cloud）");
  if (!apiKey) missing.push("LIVEKIT_API_KEY");
  if (!apiSecret) missing.push("LIVEKIT_API_SECRET");
  if (missing.length > 0) {
    throw new LiveKitVoiceError(
      `LiveKit 服务端凭据没配全，缺：${missing.join("、")}。在环境变量里配好再试（只走环境变量，不写进 config.json）；自建或 LiveKit Cloud 的后台都能拿到这三个值`,
    );
  }
  return { url, apiKey, apiSecret };
}

/** 房间名校验：只认字母数字、-、_，1–64 字（不给奇怪的房间名进 token）。 */
export function validateLiveKitRoomName(room: string): string {
  const name = room.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    throw new LiveKitVoiceError(`房间名 ${room} 不合法：只认字母、数字、-、_，1–64 个字符（如 nyra-voice-1）`);
  }
  return name;
}

/**
 * 加入 token：给对方（真人）进房间用的短期 token（6 小时过期，一房一用）。
 * 只签发、不落盘；token 本身只在本次 CLI 输出里给用户自己用，不进账本与事件。
 */
export async function mintLiveKitToken(opts: {
  credentials: LiveKitServerCredentials;
  room: string;
  identity: string;
  /**
   * 第 5 批：token 有效期（livekit-server-sdk 的时长写法，如 "6h" /
   * "15m"；不传默认 "6h"，与原来一致）。语音桥兑换时传短有效期。
   */
  ttl?: string;
  /** 测试注入：假的 AccessToken 构造（不给就用 livekit-server-sdk 真实现）。 */
  accessTokenFactory?: ((apiKey: string, apiSecret: string, options: { identity: string; ttl: string }) => Promise<{
    addGrant(grant: Record<string, unknown>): void;
    toJwt(): Promise<string>;
  }>) | undefined;
}): Promise<{ token: string; url: string; room: string; identity: string }> {
  const room = validateLiveKitRoomName(opts.room);
  const identity = opts.identity.trim();
  if (!identity || identity.length > 64) {
    throw new LiveKitVoiceError("进房间的身份名不能为空、也不超过 64 个字符");
  }
  const factory = opts.accessTokenFactory ?? (async (apiKey: string, apiSecret: string, options: { identity: string; ttl: string }) => {
    const { AccessToken } = await import("livekit-server-sdk");
    return new AccessToken(apiKey, apiSecret, options);
  });
  const at = await factory(opts.credentials.apiKey, opts.credentials.apiSecret, { identity, ttl: opts.ttl ?? "6h" });
  at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: true });
  const token = await at.toJwt();
  return { token, url: opts.credentials.url, room, identity };
}

// ---- 流水线拼装（VAD→STT→LLM→TTS，各环节可换 provider） ----

/** 拼装好的流水线（四件 + 一份摘要；摘要只记名字与模型，不记 key）。 */
export interface LiveKitPlugins {
  vad: VAD;
  stt: stt.STT;
  llm: LLM;
  tts: tts.TTS;
  summary: {
    vad: string;
    sttProvider: LiveKitSttProvider;
    sttModel: string;
    llmProvider: string;
    llmModel: string;
    ttsProvider: LiveKitTtsProvider;
    ttsModel: string;
    ttsVoice: string;
  };
}

/** 拼装的注入点（测试用假工厂；不给就用真 LiveKit 插件构造）。 */
export interface LiveKitPluginFactories {
  createVad?: (opts: { minSilenceMs: number }) => Promise<VAD>;
  createOpenAiStt?: (opts: { apiKey: string; baseUrl: string; model: string; language: string }) => stt.STT;
  createDeepgramStt?: (opts: { apiKey: string; model: string; language: string }) => stt.STT;
  createLlm?: (opts: { apiKey: string; baseUrl: string; model: string }) => LLM;
  createOpenAiTts?: (opts: { apiKey: string; baseUrl: string; model: string; voice: string }) => tts.TTS;
}

async function realVad(opts: { minSilenceMs: number }): Promise<VAD> {
  const { VAD } = await import("@livekit/agents-plugin-silero");
  return VAD.load({ minSilenceDuration: opts.minSilenceMs });
}

/**
 * 拼装 VAD→STT→LLM→TTS：每个环节只认配置里的 provider 名，名字不在支持
 * 表里立刻报错并列出支持的（不静默换一路）；LLM 走 Nyra 当前 provider
 * （BYOK），没配 key 时明确报错、不编一个默认模型。
 */
// LiveKit Agents 的插件在构造时要先初始化它的 logger（Deepgram 插件直接
// 抛 "logger not initialized"），只初始化一次；假工厂注入时不走这一步。
let liveKitLoggerReady = false;
async function ensureLiveKitLogger(): Promise<void> {
  if (liveKitLoggerReady) return;
  const { initializeLogger } = await import("@livekit/agents");
  initializeLogger({ pretty: false });
  liveKitLoggerReady = true;
}

export async function buildLiveKitPlugins(opts: {
  home: string;
  config: Record<string, unknown>;
  livekitCfg: LiveKitVoiceConfig;
  voiceCfg: VoiceConfig;
  env?: Record<string, string | undefined>;
  factories?: LiveKitPluginFactories;
}): Promise<LiveKitPlugins> {
  const f = opts.factories ?? {};
  const env = opts.env ?? process.env;

  // LLM：Nyra 当前 provider（BYOK）。CLI provider 没有 HTTP 接口、没配 key
  // 时直接报错，不编模型、不悄悄换别的 provider。
  let primary;
  try {
    primary = resolveProvider({ home: opts.home, config: opts.config });
  } catch (err: unknown) {
    throw new LiveKitVoiceError(`LiveKit 语音的 LLM 没法用：${err instanceof Error ? err.message : String(err)}`);
  }
  if (primary.auth === "cli") {
    throw new LiveKitVoiceError(
      `LiveKit 语音的 LLM 没法用：当前 provider ${primary.name} 是 CLI provider，没有 HTTP 接口；换一个 HTTP provider（--provider 指定）并配好 API 密钥再试`,
    );
  }
  if (!primary.apiKey && primary.name !== "ollama") {
    throw new LiveKitVoiceError(
      `LiveKit 语音的 LLM 没法用：当前 provider ${primary.name} 未配 API 密钥。先配好密钥再开语音（BYOK，不绑死一家）`,
    );
  }
  // ollama 跑在本机、不要 key：OpenAI 兼容客户端要求 key 非空，传一个只在本
  // 机有效的占位值（不出本机、不进账本）。
  const llmApiKey = primary.apiKey ?? (primary.name === "ollama" ? "ollama" : "");
  const llmModel = opts.livekitCfg.llmModel ?? primary.model;

  // 只要有一个环节走真工厂，先把 LiveKit 的 logger 初始化好。
  if (!f.createVad || !f.createOpenAiStt || !f.createDeepgramStt || !f.createLlm || !f.createOpenAiTts) {
    await ensureLiveKitLogger();
  }

  // VAD：Silero（显式加载；失败直接报错，不静默回退到 session 自带的那台，
  // 否则配的 minSilence 对不上、排障时不知道实际跑的是哪台）。
  // 第 23 批：四环节并行拼装。旧写法串行等 VAD 模型加载完才 import
  // STT/LLM/TTS 插件，真插件构造实测约 2.9 秒。先把 provider/key
  // 校验做完（错误口径与顺序不变），再并发构造；任一环节失败整体抛错，
  // 不静默换一路。
  const sttModel = opts.livekitCfg.sttModel
    ?? (opts.livekitCfg.sttProvider === "deepgram" ? "nova-3" : "whisper-1");
  let dgKey = "";
  if (opts.livekitCfg.sttProvider === "deepgram") {
    dgKey = typeof env["DEEPGRAM_API_KEY"] === "string" ? env["DEEPGRAM_API_KEY"].trim() : "";
    if (!dgKey) {
      throw new LiveKitVoiceError(
        "LiveKit 语音的 STT 没法用：stt_provider 配了 deepgram，但环境变量 DEEPGRAM_API_KEY 没配。配好 key 再试，或把 stt_provider 改回 openai",
      );
    }
  } else if (opts.livekitCfg.sttProvider !== "openai") {
    throw new LiveKitVoiceError(
      `LiveKit 语音的 STT 服务商 ${String((opts.livekitCfg as unknown as Record<string, unknown>)["sttProvider"])} 不支持（支持：${SUPPORTED_LIVEKIT_STT_PROVIDERS.join("、")}）；把 config.json 的 voice.livekit.stt_provider 改成支持的名字`,
    );
  }
  if (opts.livekitCfg.ttsProvider !== "openai") {
    throw new LiveKitVoiceError(
      `LiveKit 语音的 TTS 服务商 ${String((opts.livekitCfg as unknown as Record<string, unknown>)["ttsProvider"])} 不支持（支持：${SUPPORTED_LIVEKIT_TTS_PROVIDERS.join("、")}）；Cartesia/ElevenLabs 是下一步的扩展点，本批先只接 openai`,
    );
  }

  const buildVad = async (): Promise<VAD> => f.createVad
    ? f.createVad({ minSilenceMs: opts.livekitCfg.endpointingMinDelayMs })
    : realVad({ minSilenceMs: opts.livekitCfg.endpointingMinDelayMs });
  // STT：openai（OpenAI 兼容接口，默认 whisper-1）或 deepgram（nova-3）。
  const buildStt = async (): Promise<stt.STT> => {
    if (opts.livekitCfg.sttProvider === "deepgram") {
      if (f.createDeepgramStt) {
        return f.createDeepgramStt({ apiKey: dgKey, model: sttModel, language: opts.livekitCfg.sttLanguage });
      }
      const { STT } = await import("@livekit/agents-plugin-deepgram");
      return new STT({ apiKey: dgKey, model: sttModel, language: opts.livekitCfg.sttLanguage });
    }
    if (f.createOpenAiStt) {
      return f.createOpenAiStt({ apiKey: llmApiKey, baseUrl: primary.baseUrl, model: sttModel, language: opts.livekitCfg.sttLanguage });
    }
    const { STT } = await import("@livekit/agents-plugin-openai");
    return new STT({ model: sttModel, language: opts.livekitCfg.sttLanguage, apiKey: llmApiKey, baseURL: primary.baseUrl });
  };
  // LLM：OpenAI 兼容接口（Nyra 当前 provider 的 baseUrl + key + 模型）。
  const buildLlm = async (): Promise<LLM> => {
    if (f.createLlm) {
      return f.createLlm({ apiKey: llmApiKey, baseUrl: primary.baseUrl, model: llmModel });
    }
    const { LLM } = await import("@livekit/agents-plugin-openai");
    return new LLM({ model: llmModel, apiKey: llmApiKey, baseURL: primary.baseUrl });
  };
  // TTS：本批只有 openai（OpenAI 兼容接口，默认 tts-1/alloy）。
  const buildTts = async (): Promise<tts.TTS> => {
    if (f.createOpenAiTts) {
      return f.createOpenAiTts({ apiKey: llmApiKey, baseUrl: primary.baseUrl, model: opts.livekitCfg.ttsModel, voice: opts.livekitCfg.ttsVoice });
    }
    const { TTS } = await import("@livekit/agents-plugin-openai");
    return new TTS({ model: opts.livekitCfg.ttsModel, voice: opts.livekitCfg.ttsVoice as TTSVoices, apiKey: llmApiKey, baseURL: primary.baseUrl });
  };
  const [vad, stt, llm, tts] = await Promise.all([buildVad(), buildStt(), buildLlm(), buildTts()]);

  return {
    vad, stt, llm, tts,
    summary: {
      vad: "silero",
      sttProvider: opts.livekitCfg.sttProvider,
      sttModel,
      llmProvider: primary.name,
      llmModel,
      ttsProvider: opts.livekitCfg.ttsProvider,
      ttsModel: opts.livekitCfg.ttsModel,
      ttsVoice: opts.livekitCfg.ttsVoice,
    },
  };
}

// ---- 花费跟踪（每通电话一本账，上限触发立刻挂断） ----

/** LiveKit session 用量里的一条（只认 SDK 的 ModelUsage 形态，未知字段忽略）。 */
export type LiveKitModelUsage = {
  type?: string;
  provider?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  charactersCount?: number;
  audioDurationMs?: number;
};

/** 每通电话的花费跟踪：只累加、不编单价；单价未知时花费记未计价（只记下界）。 */
export class LiveKitCostTracker {
  private llmSpent = 0;
  private sttSpent = 0;
  private ttsSpent = 0;
  private unpricedFlag = false;

  /** LLM token 花费（单价查不到时记未计价，不编数字）。 */
  addLlm(inputTokens: number, outputTokens: number, pricing: Pricing | null): void {
    if (!pricing) { this.unpricedFlag = true; return; }
    const cost = (inputTokens * pricing.inputPer1M + outputTokens * pricing.outputPer1M) / 1_000_000;
    if (Number.isFinite(cost) && cost >= 0) this.llmSpent += cost;
  }

  /** STT 秒数花费（单价未知时记未计价）。 */
  addStt(seconds: number, pricePerMinUsd: number | null): void {
    if (pricePerMinUsd === null) { this.unpricedFlag = true; return; }
    if (Number.isFinite(seconds) && seconds > 0) this.sttSpent += (seconds / 60) * pricePerMinUsd;
  }

  /** TTS 字数花费（单价未知时记未计价）。 */
  addTts(chars: number, pricePer1kCharsUsd: number | null): void {
    if (pricePer1kCharsUsd === null) { this.unpricedFlag = true; return; }
    if (Number.isFinite(chars) && chars > 0) this.ttsSpent += (chars / 1000) * pricePer1kCharsUsd;
  }

  /** 一条 session 用量：按 type 分到 LLM/STT/TTS 三本账（未知 type 忽略）。 */
  addSessionUsage(usage: { modelUsage?: LiveKitModelUsage[] }, pricingFor: (model: string) => Pricing | null, sttPricePerMinUsd: number | null, ttsPricePer1kCharsUsd: number | null): void {
    for (const u of usage.modelUsage ?? []) {
      if (u.type === "llm_usage") {
        this.addLlm(u.inputTokens ?? 0, u.outputTokens ?? 0, pricingFor(u.model ?? ""));
      } else if (u.type === "stt_usage") {
        const seconds = typeof u.audioDurationMs === "number" ? u.audioDurationMs / 1000 : 0;
        this.addStt(seconds, sttPricePerMinUsd);
      } else if (u.type === "tts_usage") {
        this.addTts(u.charactersCount ?? 0, ttsPricePer1kCharsUsd);
      }
    }
  }

  /** 已花（美元）；任一部分未计价时为 null（只记下界，不编总数）。 */
  get spentUsd(): number | null {
    if (this.unpricedFlag) return null;
    return Math.round((this.llmSpent + this.sttSpent + this.ttsSpent) * 10000) / 10000;
  }

  /** 是否有未计价的部分（为 true 时 spentUsd 是 null、花的是下界之外的钱）。 */
  get unpriced(): boolean {
    return this.unpricedFlag;
  }

  /** 是否触发上限（cap <= 0 = 不设上限；花了多少算不出来时不假装触发）。 */
  exceeded(capUsd: number): boolean {
    if (!(capUsd > 0)) return false;
    const spent = this.spentUsd;
    if (spent === null) return false;
    return spent >= capUsd;
  }
}

// ---- 通话会话（直连加入 + 事件接线 + 打断/成本/敏感意图） ----

/** 通话结束原因（进事件与总结，不记原文）。 */
export type LiveKitCallEndReason =
  | "peer_left"
  | "cost_capped"
  | "too_many_participants"
  | "transport_failed"
  | "error"
  | "user_initiated"
  | "max_duration"
  | "no_peer_joined"
  | "closed";

/** 一通 LiveKit 通话的总结（给 CLI 打印与事件用，只记数字与原因）。 */
export interface LiveKitCallSummary {
  callId: string;
  room: string;
  durationSeconds: number;
  turns: number;
  interruptions: number;
  sttSeconds: number;
  ttsChars: number;
  costUsd: number | null;
  costUnpriced: boolean;
  endReason: LiveKitCallEndReason;
}

/** runner 依赖的 Room 最小形态（真 Room 与测试假 Room 都满足这个形状）。 */
export interface LiveKitRoomLike {
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  readonly remoteParticipants: Map<string, { identity: string }>;
  on(event: string, cb: (...args: never[]) => void): void;
}

/** runner 依赖的 Session 最小形态（真 AgentSession 与测试假 Session 都满足）。 */
export interface LiveKitSessionLike {
  on(event: string, cb: (ev: Record<string, unknown>) => void): void;
  start(opts: { agent: unknown; room: unknown }): Promise<void>;
  say(text: string, opts?: { allowInterruptions?: boolean }): unknown;
  interrupt(opts?: { force?: boolean }): unknown;
  close(): Promise<void>;
  readonly usage: { modelUsage?: LiveKitModelUsage[] };
}

/** runner 的注入点（测试用假 Room/Session；不给就用真 LiveKit 实现）。 */
export interface LiveKitRunnerDeps {
  createRoom?: () => LiveKitRoomLike;
  createSession?: (plugins: LiveKitPlugins, turnDetection: "auto" | "vad" | "stt", endpointingMinDelayMs: number, endpointingMaxDelayMs: number) => LiveKitSessionLike;
  mintToken?: (opts: { credentials: LiveKitServerCredentials; room: string; identity: string }) => Promise<{ token: string; url: string; room: string; identity: string }>;
  createPlugins?: (opts: { home: string; config: Record<string, unknown>; livekitCfg: LiveKitVoiceConfig; voiceCfg: VoiceConfig; env?: Record<string, string | undefined> }) => Promise<LiveKitPlugins>;
  /** 信号处理注入（测试传空函数跳过；默认接 SIGINT/SIGTERM 优雅挂断）。
   *  返回清理函数则通话结束时调用摘除（默认实现会摘）；不返回则无清理。 */
  onSignal?: (cb: () => void) => void | (() => void);
  /** 计时注入（测试用假时钟；默认 setTimeout/clearTimeout）。 */
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

function newSegmentId(): string {
  return `seg-${randomBytes(4).toString("hex")}`;
}

/** 有运行上下文时把事件镜像进运行事件链（与 voiceCall.ts 的 mirrorEvent 同款）。 */
function mirrorLiveKitEvent(home: string, runId: string | null, type: string, fields: Record<string, unknown>): void {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    try {
      const store = new RunStore(join(home, dir));
      store.load(runId);
      store.appendEvent(runId, type, fields);
      return;
    } catch { /* 不在这个目录，换下一个 */ }
  }
}

/** 把 LiveKit 的一段最终转写追加进通话账本（只记元数据与指纹，不记原文）。 */
function appendLiveKitSegment(opts: {
  home: string;
  call: VoiceCall;
  transcript: string;
  itemId: string | null;
  engine: string;
  sttProvider: string;
  heldReason: "payment" | "external_send" | null;
}): VoiceCallSegment {
  const store = loadVoiceCallStore(opts.home);
  const call = store.calls.find((c) => c.id === opts.call.id);
  if (!call) throw new LiveKitVoiceError(`找不到通话 ${opts.call.id}`);
  const textHash = shortTextHash(opts.transcript);
  const segment: VoiceCallSegment = {
    id: newSegmentId(),
    at: nowIso(),
    source: "livekit-audio",
    // LiveKit 段落没有音频文件：audioHash 取转写条目的指纹（itemId 有就用它，
    // 没有用文本指纹），不是音频字节的哈希——字段名沿用账本口径，不编来源。
    audioHash: shortTextHash(opts.itemId ?? opts.transcript),
    durationSeconds: null,
    vad: "speech",
    vadRatio: null,
    engine: opts.engine,
    textHash,
    chars: opts.transcript.length,
    costUsd: null,
    status: opts.heldReason ? "held" : "transcribed",
    heldReason: opts.heldReason,
    replyChars: null,
    replyCostUsd: null,
  };
  call.segments.push(segment);
  saveVoiceCallStore(opts.home, store);
  appendVoiceCallAudit(opts.home, {
    op: "transcribed", call_id: call.id, segment_id: segment.id, vad: "speech",
    seconds: null, chars: opts.transcript.length, engine: opts.engine,
    cost_usd: null, text_hash: textHash, status: segment.status,
  });
  mirrorLiveKitEvent(opts.home, call.runId, "voice_call_transcribed", {
    call_id: call.id, segment_id: segment.id, vad: "speech", seconds: null,
    chars: opts.transcript.length, engine: opts.engine, cost_usd: null,
    text_hash: textHash, realtime_provider: opts.sttProvider,
  });
  if (opts.heldReason) {
    appendVoiceCallAudit(opts.home, { op: "blocked", call_id: call.id, segment_id: segment.id, reason: opts.heldReason, text_hash: textHash });
    mirrorLiveKitEvent(opts.home, call.runId, "voice_call_blocked", {
      call_id: call.id, segment_id: segment.id, reason: opts.heldReason, text_hash: textHash,
    });
  }
  return segment;
}

/** 挂断后把 tracker 的三本账写回通话记录（endVoiceCall 只按段落重算下界）。 */
function patchLiveKitCallTotals(home: string, callId: string, totals: {
  sttSeconds: number;
  ttsChars: number;
  costUsd: number | null;
  costUnpriced: boolean;
}): void {
  try {
    const store = loadVoiceCallStore(home);
    const call = store.calls.find((c) => c.id === callId);
    if (!call) return;
    call.sttSeconds = Math.round(totals.sttSeconds * 100) / 100;
    call.ttsChars = totals.ttsChars;
    call.costUsd = totals.costUsd;
    call.costUnpriced = totals.costUnpriced;
    saveVoiceCallStore(home, store);
  } catch { /* 写回失败不破坏挂断与总结 */ }
}

/**
 * 跑一通 LiveKit 一对一语音通话（前台阻塞，直到挂断）：
 * 建账本记录 → 拼流水线 → agent 进房间 → 对方进房间 → 会话直到挂断。
 * 打断、成本上限、敏感意图、1:1 人数都在事件接线里处理；任何一步缺凭据、
 * 缺 key、配错 provider 都在进房间前明确报错（不进房间、不烧钱）。
 */
export async function runLiveKitCall(opts: {
  home: string;
  room: string;
  peer?: string | null;
  yes?: boolean;
  runId?: string | null;
  config?: Record<string, unknown>;
  env?: Record<string, string | undefined> | undefined;
  deps?: LiveKitRunnerDeps;
}): Promise<LiveKitCallSummary> {
  // 第 55 批：并发通话模块计数闸（启动时快照 env 上限）。超限
  // 在建账本/拼流水线之前就抛，不烧房间与模型钱；名额在通话
  // 结束（成功/失败都算）后归还。
  const callLimit = limitFromEnv("LIVEKIT_CALLS", 2, 1, 64);
  if (activeLiveKitCalls >= callLimit) {
    throw new LiveKitVoiceError(`LiveKit 并发通话已满（上限 ${callLimit}，NYRA_LIMIT_LIVEKIT_CALLS），等一通挂断再打`);
  }
  activeLiveKitCalls += 1;
  try {
    return await runLiveKitCallInner(opts);
  } finally {
    activeLiveKitCalls = Math.max(0, activeLiveKitCalls - 1);
  }
}

let activeLiveKitCalls = 0;

async function runLiveKitCallInner(opts: {
  home: string;
  room: string;
  peer?: string | null;
  yes?: boolean;
  runId?: string | null;
  config?: Record<string, unknown>;
  env?: Record<string, string | undefined> | undefined;
  deps?: LiveKitRunnerDeps;
}): Promise<LiveKitCallSummary> {
  const config = opts.config ?? loadConfig(opts.home);
  const livekitCfg = resolveLiveKitVoiceConfig(config);
  if (!livekitCfg.enabled) {
    throw new LiveKitVoiceError("LiveKit 语音没开（默认关）。先开：nyra voice livekit enable（开之前先配好 LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET）");
  }
  const roomName = validateLiveKitRoomName(opts.room);
  const peer = typeof opts.peer === "string" && opts.peer.trim() ? opts.peer.trim().slice(0, 100) : null;
  if (peer && !opts.yes) {
    throw new LiveKitVoiceError(`呼叫 ${peer} 须加 --yes 确认（对外可见的动作，须显式确认）`);
  }
  const env = opts.env ?? process.env;
  const credentials = resolveLiveKitServerCredentials(livekitCfg, env);
  const voiceCfg = resolveVoiceConfig(config);
  const deps = opts.deps ?? {};

  // 流水线先拼好再进房间：缺 key、配错 provider 在这里就报错，不烧房间钱。
  const plugins = deps.createPlugins
    ? await deps.createPlugins({ home: opts.home, config, livekitCfg, voiceCfg, env })
    : await buildLiveKitPlugins({ home: opts.home, config, livekitCfg, voiceCfg, env });
  const sttEngine = `livekit:${plugins.summary.sttProvider}:${plugins.summary.sttModel}`;
  const ttsEngine = `livekit:${plugins.summary.ttsProvider}:${plugins.summary.ttsModel}`;

  // 账本记录（transport livekit：只记账，媒体由本 runner 接管）。
  const call = await startVoiceCall(opts.home, {
    agent: "nyra", peer, yes: opts.yes ?? false, runId: opts.runId ?? null,
    transport: "livekit",
  });
  const startedAtMs = Date.now();
  const tracker = new LiveKitCostTracker();
  const pricingFor = (model: string): Pricing | null => resolvePricing(config["pricing"], model || null);
  let turns = 0;
  let interruptions = 0;
  let sttSeconds = 0;
  let ttsChars = 0;
  let agentSpeakingSince: number | null = null;
  let agentState = "idle";
  let endReason: LiveKitCallEndReason | null = null;
  let finished = false;
  let signalCleanup: (() => void) | null = null;
  let room: LiveKitRoomLike | null = null;
  let session: LiveKitSessionLike | null = null;
  let reconnectAttempts = 0;
  const setTimer = deps.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const timers: unknown[] = [];
  const later = (cb: () => void, ms: number): void => {
    timers.push(setTimer(cb, ms));
  };

  const finish = async (reason: LiveKitCallEndReason): Promise<void> => {
    if (finished) return;
    finished = true;
    endReason = reason;
    for (const t of timers) { try { clearTimer(t); } catch { /* ignore */ } }
    // 信号监听随通话摘除：不摘的话长驻进程里每通电话留一对 once 监听，
    // 下一次 Ctrl+C 先被旧通话的 finish 吞掉、进程退不出去。
    if (signalCleanup) { try { signalCleanup(); } catch { /* ignore */ } signalCleanup = null; }
    if (session) { try { await session.close(); } catch { /* ignore */ } }
    if (room) { try { await room.disconnect(); } catch { /* ignore */ } }
  };

  try {
    // agent 的加入 token（身份 nyra-voice-agent，一房一用）。
    const mint = deps.mintToken ?? (async (o: { credentials: LiveKitServerCredentials; room: string; identity: string }) =>
      mintLiveKitToken({ credentials: o.credentials, room: o.room, identity: o.identity }));
    const agentToken = await mint({ credentials, room: roomName, identity: "nyra-voice-agent" });

    room = deps.createRoom ? deps.createRoom() : await (async (): Promise<LiveKitRoomLike> => {
      const { Room } = await import("@livekit/rtc-node");
      return new Room() as unknown as LiveKitRoomLike;
    })();

    // 1:1 人数守卫：第二个人进房间就挂断（先一对一，不做群组）。
    room.on("participantConnected", () => {
      if (room && room.remoteParticipants.size > 1) {
        appendVoiceCallAudit(opts.home, { op: "livekit-too-many", call_id: call.id, participants: room.remoteParticipants.size });
        void finish("too_many_participants");
      }
    });
    room.on("participantDisconnected", () => {
      if (room && room.remoteParticipants.size === 0 && !finished) {
        void finish("peer_left");
      }
    });
    // 自动重连（AgentCall §1.4 的做法，LiveKit Room 原生支持）：断线记一笔，
    // 连回来继续；重连本身不挂断。
    room.on("reconnecting", () => {
      reconnectAttempts += 1;
      appendVoiceCallAudit(opts.home, { op: "livekit-reconnecting", call_id: call.id, attempt: reconnectAttempts });
      mirrorLiveKitEvent(opts.home, call.runId, "voice_livekit_reconnected", { call_id: call.id, attempt: reconnectAttempts });
    });
    room.on("reconnected", () => {
      appendVoiceCallAudit(opts.home, { op: "livekit-reconnected", call_id: call.id, attempt: reconnectAttempts });
    });
    room.on("disconnected", () => {
      if (!finished) void finish("transport_failed");
    });

    await room.connect(agentToken.url, agentToken.token);

    // 对方超时：没人进房间就不一直等（默认 5 分钟）。
    later(() => {
      if (!finished && room && room.remoteParticipants.size === 0) void finish("no_peer_joined");
    }, livekitCfg.joinTimeoutSeconds * 1000);
    // 单通最长：超时挂断（默认 120 分钟）。
    later(() => {
      if (!finished) void finish("max_duration");
    }, livekitCfg.maxCallMinutes * 60 * 1000);

    session = deps.createSession
      ? deps.createSession(plugins, livekitCfg.turnDetection, livekitCfg.endpointingMinDelayMs, livekitCfg.endpointingMaxDelayMs)
      : await (async (): Promise<LiveKitSessionLike> => {
        const { AgentSession } = await import("@livekit/agents");
        const s = new AgentSession({
          stt: plugins.stt,
          vad: plugins.vad,
          llm: plugins.llm,
          tts: plugins.tts,
          turnHandling: {
            ...(livekitCfg.turnDetection === "auto" ? {} : { turnDetection: livekitCfg.turnDetection }),
            endpointing: { minDelay: livekitCfg.endpointingMinDelayMs, maxDelay: livekitCfg.endpointingMaxDelayMs },
          },
        });
        return s as unknown as LiveKitSessionLike;
      })();

    // 打断追踪（AgentCall §1.4 句子追踪）：用户在 agent 说话时开口 = 一次打断，
    // 记断点（当时 agent 说了多久、打断那句的文本指纹）；停 TTS 是 session 原生
    // 行为，这里只计数与记账，不再调一次 interrupt。
    session.on("agent_state_changed", (ev) => {
      const next = String(ev["newState"] ?? "");
      if (next === "speaking" && agentState !== "speaking") agentSpeakingSince = Date.now();
      if (next !== "speaking") agentSpeakingSince = null;
      agentState = next;
    });
    session.on("user_state_changed", (ev) => {
      if (String(ev["newState"] ?? "") === "speaking" && agentState === "speaking") {
        interruptions += 1;
        const elapsedMs = agentSpeakingSince !== null ? Date.now() - agentSpeakingSince : 0;
        appendVoiceCallAudit(opts.home, { op: "livekit-interrupted", call_id: call.id, elapsed_ms: elapsedMs, count: interruptions });
        mirrorLiveKitEvent(opts.home, call.runId, "voice_livekit_interrupted", {
          call_id: call.id, text_hash: "", elapsed_ms: elapsedMs,
        });
      }
    });
    // 最终转写：记段落 + 敏感意图扣下（Mika Ask 模式：花钱/外发先问，不在
    // 电话里直接做；扣下时打断当前回读、读一句 guardrail 回读）。
    session.on("user_input_transcribed", (ev) => {
      if (ev["isFinal"] !== true) return;
      const text = typeof ev["transcript"] === "string" ? ev["transcript"] : "";
      if (!text.trim()) return;
      turns += 1;
      const intent = detectSensitiveIntent(text);
      appendLiveKitSegment({
        home: opts.home, call, transcript: text,
        itemId: typeof ev["itemId"] === "string" ? ev["itemId"] : null,
        engine: sttEngine, sttProvider: plugins.summary.sttProvider, heldReason: intent,
      });
      if (intent) {
        try { session?.interrupt({ force: false }); } catch { /* 已停或没在说，不破坏 */ }
        try { session?.say(liveKitGuardrailReply(intent), { allowInterruptions: true }); } catch { /* ignore */ }
      }
    });
    // agent 的回读文字：只记字数与引擎（conversation_item_added 里有原文，
    // 这里不记原文、不记绝对路径）。
    session.on("conversation_item_added", (ev) => {
      const item = ev["item"] as Record<string, unknown> | undefined;
      if (item && item["role"] === "assistant" && typeof item["text"] === "string") {
        ttsChars += item["text"].length;
        mirrorLiveKitEvent(opts.home, call.runId, "voice_call_spoken", {
          call_id: call.id, segment_id: "", chars: item["text"].length, engine: ttsEngine, cost_usd: null,
        });
      }
    });
    // 用量：三本账分开累计；触发上限立刻挂断（先记 cost_capped 事件再挂）。
    session.on("session_usage_updated", (ev) => {
      const usage = ev["usage"] as { modelUsage?: LiveKitModelUsage[] } | undefined;
      if (!usage) return;
      tracker.addSessionUsage(usage, pricingFor, voiceCfg.sttPricePerMinUsd, voiceCfg.ttsPricePer1kCharsUsd);
      for (const u of usage.modelUsage ?? []) {
        if (u.type === "stt_usage" && typeof u.audioDurationMs === "number") sttSeconds += u.audioDurationMs / 1000;
      }
      if (tracker.exceeded(livekitCfg.maxCostUsdPerCall)) {
        const spent = tracker.spentUsd;
        appendVoiceCallAudit(opts.home, { op: "livekit-cost-capped", call_id: call.id, cap_usd: livekitCfg.maxCostUsdPerCall, spent_usd: spent });
        mirrorLiveKitEvent(opts.home, call.runId, "voice_livekit_cost_capped", {
          call_id: call.id, cap_usd: livekitCfg.maxCostUsdPerCall, spent_usd: spent,
        });
        void finish("cost_capped");
      }
    });
    session.on("metrics_collected", (ev) => {
      const m = ev["metrics"] as Record<string, unknown> | undefined;
      if (!m) return;
      appendVoiceCallAudit(opts.home, { op: "livekit-metrics", call_id: call.id, kind: String(m["type"] ?? "unknown") });
    });
    session.on("error", (ev) => {
      const msg = ev["error"] instanceof Error ? ev["error"].message : String(ev["error"] ?? "unknown");
      appendVoiceCallAudit(opts.home, { op: "livekit-error", call_id: call.id, error: msg.slice(0, 200) });
      void finish("error");
    });

    const { Agent } = await import("@livekit/agents");
    const agent = new Agent({ instructions: LIVEKIT_AGENT_INSTRUCTIONS }) as unknown as Agent;
    const sessionForStart = session as unknown as AgentSession;
    const roomForStart = room as unknown as Room;
    await sessionForStart.start({ agent, room: roomForStart });
    answerVoiceCall(opts.home, call.id);
    appendVoiceCallAudit(opts.home, {
      op: "livekit-started", call_id: call.id, room: roomName,
      stt_provider: plugins.summary.sttProvider, tts_provider: plugins.summary.ttsProvider,
      llm_model: plugins.summary.llmModel,
    });
    mirrorLiveKitEvent(opts.home, call.runId, "voice_livekit_started", {
      call_id: call.id, room: roomName,
      stt_provider: plugins.summary.sttProvider, tts_provider: plugins.summary.ttsProvider,
      llm_model: plugins.summary.llmModel,
    });
    // 接通先播身份披露，再等对方说话（可打断）。
    session.say(LIVEKIT_GREETING, { allowInterruptions: true });

    // 信号：Ctrl-C 优雅挂断（默认接；测试注入空函数跳过）。
    const onSignal = deps.onSignal ?? ((cb: () => void) => {
      process.once("SIGINT", cb);
      process.once("SIGTERM", cb);
      return () => {
        process.removeListener("SIGINT", cb);
        process.removeListener("SIGTERM", cb);
      };
    });
    signalCleanup = onSignal(() => { void finish("user_initiated"); }) ?? null;

    // 等挂断：对方离开 / 上限 / 超时 / 报错 / 信号 / session 自己关。
    await new Promise<void>((resolve) => {
      const check = (): void => {
        if (finished) resolve();
        else setTimeout(check, 200);
      };
      session?.on("close", () => { void finish("closed").then(() => resolve()); });
      check();
    });
  } catch (err: unknown) {
    // 进房间前失败（缺凭据/缺 key/配错/连不上）：账本记一笔再抛，不留僵尸通话。
    if (!finished) {
      appendVoiceCallAudit(opts.home, {
        op: "livekit-failed", call_id: call.id,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
      });
    }
    try { await finish("error"); } catch { /* ignore */ }
    throw err;
  } finally {
    if (!finished) await finish("closed");
  }

  const ended = endVoiceCall(opts.home, call.id);
  void ended; // endVoiceCall 已把记录落盘；tracker 的三本账在下面单独写回。
  const durationSeconds = Math.round((Date.now() - startedAtMs) / 1000);
  patchLiveKitCallTotals(opts.home, call.id, {
    sttSeconds, ttsChars, costUsd: tracker.spentUsd, costUnpriced: tracker.unpriced,
  });
  const summary: LiveKitCallSummary = {
    callId: call.id, room: roomName, durationSeconds, turns, interruptions,
    sttSeconds: Math.round(sttSeconds * 100) / 100, ttsChars,
    costUsd: tracker.spentUsd, costUnpriced: tracker.unpriced,
    endReason: endReason ?? "closed",
  };
  appendVoiceCallAudit(opts.home, {
    op: "livekit-ended", call_id: call.id, duration_seconds: durationSeconds,
    turns, interruptions, cost_usd: summary.costUsd, end_reason: summary.endReason,
  });
  mirrorLiveKitEvent(opts.home, call.runId, "voice_livekit_ended", {
    call_id: call.id, duration_seconds: durationSeconds, turns, interruptions,
    cost_usd: summary.costUsd, end_reason: summary.endReason,
  });
  return summary;
}

/** 通话总结文本（CLI 挂断后打印：三本账分开，花费未知时明说未计价）。 */
export function formatLiveKitCallSummary(s: LiveKitCallSummary): string {
  const money = (v: number | null): string => (v === null ? "未计价" : `$${v.toFixed(4)}`);
  return [
    `LiveKit 通话 ${s.callId}（房间 ${s.room}）：已挂断（${s.endReason}）`,
    `时长：${Math.floor(s.durationSeconds / 60)} 分 ${s.durationSeconds % 60} 秒 · 轮次 ${s.turns} · 被打断 ${s.interruptions} 次`,
    `理解（STT）：${(s.sttSeconds / 60).toFixed(1)} 分钟 · 回读（TTS）：${s.ttsChars} 字`,
    `花费：${money(s.costUsd)}${s.costUnpriced ? "（有未计价部分，花费只是下界）" : ""}`,
  ].join("\n");
}

// ---- `nyra voice livekit` 子命令 ----

/** `nyra voice livekit` 的输入注入（测试用：假配置/假凭据/假 runner）。 */
export interface LiveKitCliInput {
  config?: Record<string, unknown>;
  env?: Record<string, string | undefined> | undefined;
  runCall?: (opts: {
    home: string; room: string; peer?: string | null; yes?: boolean;
    runId?: string | null; config?: Record<string, unknown>;
    env?: Record<string, string | undefined> | undefined; deps?: LiveKitRunnerDeps;
  }) => Promise<LiveKitCallSummary>;
  mintTokenFn?: (opts: {
    credentials: LiveKitServerCredentials; room: string; identity: string;
  }) => Promise<{ token: string; url: string; room: string; identity: string }>;
}

function liveKitUsageError(msg: string): number {
  process.stderr.write(`${msg}\n`);
  process.stderr.write("用法：nyra voice livekit <status|enable|disable|token --room <房间> [--identity <身份>]|call --room <房间> [--peer <名字>] [--yes]>\n");
  return 2;
}

export async function handleLiveKitVoice(argv: string[], home: string, input?: LiveKitCliInput): Promise<number> {
  const config = input?.config ?? loadConfig(home);
  const livekitCfg = resolveLiveKitVoiceConfig(config);
  const cmd = argv[0];
  const rest = argv.slice(1);
  const flag = (name: string): string | null => {
    const i = rest.indexOf(name);
    return i >= 0 && i + 1 < rest.length ? (rest[i + 1] ?? null) : null;
  };
  const has = (name: string): boolean => rest.includes(name);

  if (!cmd || cmd === "status") {
    const env = input?.env ?? process.env;
    const creds = (() => {
      try { resolveLiveKitServerCredentials(livekitCfg, env); return { ok: true, missing: [] as string[] }; }
      catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const missing = ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"].filter((k) => msg.includes(k));
        return { ok: false, missing };
      }
    })();
    process.stdout.write(`LiveKit 语音：${livekitCfg.enabled ? "已开启" : "未开启（默认关）"}\n`);
    process.stdout.write(`服务器：${creds.ok ? (livekitCfg.url ?? env["LIVEKIT_URL"] ?? "") : "未配"}${creds.ok ? "" : `（缺：${creds.missing.join("、") || "凭据"}，只走环境变量）`}\n`);
    process.stdout.write(`流水线：VAD silero → STT ${livekitCfg.sttProvider}（${livekitCfg.sttModel ?? (livekitCfg.sttProvider === "deepgram" ? "nova-3" : "whisper-1")}，${livekitCfg.sttLanguage}）→ LLM 跟随当前 provider${livekitCfg.llmModel ? `（${livekitCfg.llmModel}）` : ""} → TTS ${livekitCfg.ttsProvider}（${livekitCfg.ttsModel}，${livekitCfg.ttsVoice}）\n`);
    process.stdout.write(`轮次检测：${livekitCfg.turnDetection === "auto" ? "自动（realtime_llm→vad→stt）" : livekitCfg.turnDetection}；endpointing ${livekitCfg.endpointingMinDelayMs}–${livekitCfg.endpointingMaxDelayMs}ms\n`);
    process.stdout.write(`每通上限：${livekitCfg.maxCostUsdPerCall > 0 ? `$${livekitCfg.maxCostUsdPerCall.toFixed(2)}（超了立刻挂断）` : "不设上限"}；最长 ${livekitCfg.maxCallMinutes} 分钟；等对方 ${livekitCfg.joinTimeoutSeconds} 秒\n`);
    if (livekitCfg.sttProvider === "deepgram") {
      const dg = typeof env["DEEPGRAM_API_KEY"] === "string" && env["DEEPGRAM_API_KEY"].trim();
      process.stdout.write(`Deepgram key：${dg ? "已配" : "未配（环境变量 DEEPGRAM_API_KEY）"}\n`);
    }
    if (!livekitCfg.enabled) process.stdout.write("开启：nyra voice livekit enable（开之前先配好 LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET）\n");
    process.stdout.write("对方进房间：nyra voice livekit token --room <房间>（拿 token 去 LiveKit 客户端进同一房间）；开一通：nyra voice livekit call --room <房间>\n");
    return 0;
  }
  if (cmd === "enable" || cmd === "disable") {
    const existing = (config["voice"] as Record<string, unknown> | undefined) ?? {};
    const livekit = (existing["livekit"] as Record<string, unknown> | undefined) ?? {};
    await saveConfigAsync(home, { voice: { ...existing, livekit: { ...livekit, enabled: cmd === "enable" } } });
    process.stdout.write(`LiveKit 语音已${cmd === "enable" ? "开启" : "关闭"}${cmd === "enable" ? "（通话默认不录音；接通先播“我是 AI 助手 Nyra”）" : ""}\n`);
    return 0;
  }
  if (cmd === "token") {
    const room = flag("--room");
    if (!room) return liveKitUsageError("用法：nyra voice livekit token --room <房间> [--identity <身份>]");
    try {
      const credentials = resolveLiveKitServerCredentials(livekitCfg, input?.env ?? process.env);
      const identity = flag("--identity") ?? "user";
      const mint = input?.mintTokenFn ?? mintLiveKitToken;
      const out = await mint({ credentials, room, identity });
      process.stdout.write(`房间：${out.room}\n服务器：${out.url}\n身份：${out.identity}\n加入 token（6 小时有效，只给对方进这个房间用，别转发给别人）：\n${out.token}\n`);
      return 0;
    } catch (err: unknown) {
      process.stderr.write(`LiveKit token 失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (cmd === "call") {
    const room = flag("--room");
    if (!room) return liveKitUsageError("用法：nyra voice livekit call --room <房间> [--peer <名字>] [--yes]");
    try {
      const run = input?.runCall ?? runLiveKitCall;
      const summary = await run({
        home, room, peer: flag("--peer"), yes: has("--yes"),
        runId: flag("--run") ?? null,
        config, env: input?.env,
      });
      process.stdout.write(`${formatLiveKitCallSummary(summary)}\n`);
      return 0;
    } catch (err: unknown) {
      process.stderr.write(`LiveKit 通话失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  return liveKitUsageError(`未知子命令：${cmd}`);
}

/** 测试用：handleLiveKitVoice 的同款入口。 */
