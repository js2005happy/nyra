// src/voiceAssistant.ts — 第 147 批：语音助手结构（打断/唤醒词/持续监听
// 状态机 + 多设备协同声明）。
//
// 审计现状：voice.ts 是单段音频 STT/TTS、livekitVoice 是通话会话（打断
// 计数在通话内）、realtimeVoice 是 provider 注册表；没有常驻助手的唤醒词
// 门控、持续监听状态机与多设备仲裁。本模块只补结构：纯状态机吃假事件、
// 吐动作清单，不采音、不跑唤醒引擎、不假装真语音已通。
//
// 隐私口径：默认关，显式 enable 才进 idle（只等唤醒词）；idle 不保留
// 转写；唤醒须置信度达阈；静音超时回 idle；mute 立刻停采。打断：speaking
// 时用户开口 → interrupted 并吐 stop_tts，再转 listening。多设备：同一
// 时刻至多一台 awakened/listening/speaking，其余 claim 被抑制明示。

export type VoiceAssistantState =
  | "off" | "idle" | "awakened" | "listening" | "thinking"
  | "speaking" | "interrupted" | "muted";

export type VoiceAssistantEvent =
  | { type: "enable"; deviceId: string }
  | { type: "disable" }
  | { type: "wake_word"; deviceId: string; phrase: string; confidence: number }
  | { type: "speech_start"; deviceId: string }
  | { type: "speech_end"; deviceId: string; transcriptChars: number }
  | { type: "thinking_done" }
  | { type: "tts_end" }
  | { type: "silence_timeout" }
  | { type: "mute" }
  | { type: "unmute" }
  | { type: "device_offline"; deviceId: string };

export type VoiceAssistantAction =
  | "start_wake_detection" | "stop_wake_detection"
  | "start_capture" | "stop_capture"
  | "stop_tts" | "start_tts"
  | "suppress_device" | "release_device";

export interface VoiceAssistantConfig {
  /** 唤醒词（必填，非空）；持续监听没有唤醒词不开。 */
  wakePhrase: string;
  /** 唤醒置信度阈值 0..1，默认 0.7。 */
  wakeThreshold?: number;
  /** awakened 后无语音回 idle 的声明超时（毫秒），默认 8000。 */
  silenceTimeoutMs?: number;
  /** 设备上限，默认 8。 */
  maxDevices?: number;
}

export interface VoiceTransition {
  from: VoiceAssistantState;
  to: VoiceAssistantState;
  event: string;
  deviceId: string | null;
  actions: VoiceAssistantAction[];
  at: number;
}

export interface VoiceAssistantCapabilities {
  wakeWordEngine: "none";
  continuousListening: "structure-only";
  bargeIn: "structure-only";
  multiDeviceArbitration: "local-structure-only";
  retainsAudioInIdle: false;
  retainsTranscriptInIdle: false;
  note: string;
}

export function voiceAssistantCapabilities(): VoiceAssistantCapabilities {
  return {
    wakeWordEngine: "none",
    continuousListening: "structure-only",
    bargeIn: "structure-only",
    multiDeviceArbitration: "local-structure-only",
    retainsAudioInIdle: false,
    retainsTranscriptInIdle: false,
    note: "仅状态机结构：无唤醒引擎、无采音、无真机验证；接引擎须机主 opt-in。",
  };
}

const ACTIVE: ReadonlySet<VoiceAssistantState> = new Set([
  "awakened", "listening", "thinking", "speaking", "interrupted",
]);

export class VoiceAssistant {
  private state: VoiceAssistantState = "off";
  private activeDevice: string | null = null;
  private readonly devices = new Set<string>();
  private readonly log: VoiceTransition[] = [];
  private interruptions = 0;
  private wakes = 0;
  private rejectedWakes = 0;
  private readonly wakePhrase: string;
  private readonly threshold: number;
  private readonly maxDevices: number;
  readonly silenceTimeoutMs: number;

  constructor(cfg: VoiceAssistantConfig) {
    const phrase = cfg.wakePhrase?.trim();
    if (!phrase) throw new Error("唤醒词必填：持续监听没有唤醒词不开");
    this.wakePhrase = phrase;
    const t = cfg.wakeThreshold ?? 0.7;
    if (!(t > 0 && t <= 1)) throw new Error("wakeThreshold 须在 (0,1]");
    this.threshold = t;
    this.silenceTimeoutMs = cfg.silenceTimeoutMs ?? 8000;
    if (!(this.silenceTimeoutMs > 0)) throw new Error("silenceTimeoutMs 须为正");
    this.maxDevices = cfg.maxDevices ?? 8;
    if (!(this.maxDevices >= 1)) throw new Error("maxDevices 须 >= 1");
  }

  get currentState(): VoiceAssistantState { return this.state; }
  get currentDevice(): string | null { return this.activeDevice; }
  get stats(): { wakes: number; rejectedWakes: number; interruptions: number } {
    return { wakes: this.wakes, rejectedWakes: this.rejectedWakes, interruptions: this.interruptions };
  }
  transitions(): VoiceTransition[] { return [...this.log]; }

  private move(
    to: VoiceAssistantState, event: string, deviceId: string | null,
    actions: VoiceAssistantAction[], now: number,
  ): VoiceTransition {
    const tr: VoiceTransition = { from: this.state, to, event, deviceId, actions, at: now };
    this.state = to;
    this.log.push(tr);
    if (this.log.length > 500) this.log.splice(0, this.log.length - 500);
    return tr;
  }

  private requireDevice(deviceId: string): void {
    if (!deviceId?.trim()) throw new Error("deviceId 必填");
    if (!this.devices.has(deviceId)) {
      if (this.devices.size >= this.maxDevices) {
        throw new Error(`设备数超上限 ${this.maxDevices}`);
      }
      this.devices.add(deviceId);
    }
  }

  /** 吃一个事件，返回转移；非法转移明示抛错，不静默吞。 */
  handle(event: VoiceAssistantEvent, now = Date.now()): VoiceTransition {
    switch (event.type) {
      case "enable": {
        if (this.state !== "off" && this.state !== "muted") {
          throw new Error(`enable 只在 off/muted，当前 ${this.state}`);
        }
        this.requireDevice(event.deviceId);
        return this.move("idle", event.type, event.deviceId, ["start_wake_detection"], now);
      }
      case "disable": {
        if (this.state === "off") throw new Error("已是 off");
        const actions: VoiceAssistantAction[] = ["stop_wake_detection", "stop_capture"];
        if (this.state === "speaking") actions.push("stop_tts");
        this.activeDevice = null;
        return this.move("off", event.type, null, actions, now);
      }
      case "mute": {
        if (this.state === "off" || this.state === "muted") {
          throw new Error(`mute 不在 ${this.state} 生效`);
        }
        const actions: VoiceAssistantAction[] = ["stop_capture", "stop_wake_detection"];
        if (this.state === "speaking") actions.push("stop_tts");
        this.activeDevice = null;
        return this.move("muted", event.type, null, actions, now);
      }
      case "unmute": {
        if (this.state !== "muted") throw new Error("unmute 只在 muted");
        return this.move("idle", event.type, null, ["start_wake_detection"], now);
      }
      case "wake_word": {
        this.requireDevice(event.deviceId);
        if (this.state !== "idle") {
          // 已有设备在活动：多设备抑制，不抢占。
          if (ACTIVE.has(this.state) && this.activeDevice !== event.deviceId) {
            return this.move(this.state, "wake_suppressed", event.deviceId, ["suppress_device"], now);
          }
          throw new Error(`wake_word 只在 idle，当前 ${this.state}`);
        }
        if (event.phrase.trim() !== this.wakePhrase || !(event.confidence >= this.threshold)) {
          this.rejectedWakes += 1;
          return this.move("idle", "wake_rejected", event.deviceId, [], now);
        }
        this.wakes += 1;
        this.activeDevice = event.deviceId;
        return this.move("awakened", event.type, event.deviceId, ["start_capture"], now);
      }
      case "speech_start": {
        if (this.state === "speaking") {
          if (event.deviceId !== this.activeDevice) {
            return this.move("speaking", "barge_suppressed", event.deviceId, ["suppress_device"], now);
          }
          this.interruptions += 1;
          return this.move("interrupted", event.type, event.deviceId, ["stop_tts"], now);
        }
        if (this.state === "awakened" && event.deviceId === this.activeDevice) {
          return this.move("listening", event.type, event.deviceId, [], now);
        }
        if (this.state === "interrupted" && event.deviceId === this.activeDevice) {
          return this.move("listening", event.type, event.deviceId, ["start_capture"], now);
        }
        throw new Error(`speech_start 不在 ${this.state} 生效`);
      }
      case "speech_end": {
        if (this.state !== "listening" || event.deviceId !== this.activeDevice) {
          throw new Error(`speech_end 只在 listening 且同设备，当前 ${this.state}`);
        }
        if (!(event.transcriptChars >= 0)) throw new Error("transcriptChars 须 >= 0");
        if (event.transcriptChars === 0) {
          this.activeDevice = null;
          return this.move("idle", "speech_empty", event.deviceId, ["stop_capture"], now);
        }
        return this.move("thinking", event.type, event.deviceId, ["stop_capture"], now);
      }
      case "thinking_done": {
        if (this.state !== "thinking") throw new Error(`thinking_done 只在 thinking，当前 ${this.state}`);
        return this.move("speaking", event.type, this.activeDevice, ["start_tts"], now);
      }
      case "tts_end": {
        if (this.state !== "speaking") throw new Error(`tts_end 只在 speaking，当前 ${this.state}`);
        this.activeDevice = null;
        return this.move("idle", event.type, null, ["start_wake_detection"], now);
      }
      case "silence_timeout": {
        if (this.state !== "awakened" && this.state !== "listening" && this.state !== "interrupted") {
          throw new Error(`silence_timeout 不在 ${this.state} 生效`);
        }
        this.activeDevice = null;
        return this.move("idle", event.type, null, ["stop_capture", "start_wake_detection"], now);
      }
      case "device_offline": {
        this.devices.delete(event.deviceId);
        if (event.deviceId === this.activeDevice && ACTIVE.has(this.state)) {
          this.activeDevice = null;
          return this.move("idle", event.type, event.deviceId,
            ["stop_capture", "stop_tts", "release_device", "start_wake_detection"], now);
        }
        return this.move(this.state, event.type, event.deviceId, ["release_device"], now);
      }
      default:
        throw new Error(`未知事件 ${(event as { type: string }).type}`);
    }
  }

  toState(): Record<string, unknown> {
    return {
      version: 1, state: this.state, activeDevice: this.activeDevice,
      devices: [...this.devices], wakes: this.wakes,
      rejectedWakes: this.rejectedWakes, interruptions: this.interruptions,
    };
  }

  static fromState(cfg: VoiceAssistantConfig, raw: unknown): VoiceAssistant {
    const va = new VoiceAssistant(cfg);
    if (typeof raw !== "object" || raw === null) throw new Error("状态须为对象");
    const s = raw as Record<string, unknown>;
    if (s["version"] !== 1) throw new Error("状态版本不支持");
    const states: VoiceAssistantState[] = [
      "off", "idle", "awakened", "listening", "thinking", "speaking", "interrupted", "muted",
    ];
    if (!states.includes(s["state"] as VoiceAssistantState)) throw new Error("状态值非法");
    va.state = s["state"] as VoiceAssistantState;
    va.activeDevice = typeof s["activeDevice"] === "string" ? s["activeDevice"] : null;
    if (ACTIVE.has(va.state) && !va.activeDevice) throw new Error("活动状态缺 activeDevice");
    if (!ACTIVE.has(va.state) && va.activeDevice) throw new Error("非活动状态不应有 activeDevice");
    const devices = s["devices"];
    if (!Array.isArray(devices) || devices.some((d) => typeof d !== "string")) {
      throw new Error("devices 须为字符串数组");
    }
    for (const d of devices as string[]) va.requireDevice(d);
    for (const k of ["wakes", "rejectedWakes", "interruptions"] as const) {
      const v = s[k];
      if (typeof v !== "number" || !(v >= 0)) throw new Error(`${k} 须为非负数`);
      va[k] = v;
    }
    return va;
  }
}
