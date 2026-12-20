// 第 147 批守卫：语音助手状态机（本地假事件）。
// 覆盖：默认关/显式 enable、唤醒词+阈值门控、完整一轮、打断、
// 静音超时回 idle、多设备抑制、mute/disable、状态往返校验、能力声明诚实。
import { describe, expect, test } from "bun:test";
import { VoiceAssistant, voiceAssistantCapabilities } from "../../src/voiceAssistant.ts";

const cfg = { wakePhrase: "你好 Nyra", wakeThreshold: 0.7 };

describe("batch147 语音助手结构", () => {
  test("默认关：未 enable 唤醒拒绝；无唤醒词不开", () => {
    expect(() => new VoiceAssistant({ wakePhrase: "  " })).toThrow();
    const va = new VoiceAssistant(cfg);
    expect(va.currentState).toBe("off");
    expect(() => va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.99 })).toThrow();
    const tr = va.handle({ type: "enable", deviceId: "phone" });
    expect(tr.to).toBe("idle");
    expect(tr.actions).toEqual(["start_wake_detection"]);
  });

  test("唤醒门控：错词/低置信拒绝计数，达阈唤醒", () => {
    const va = new VoiceAssistant(cfg);
    va.handle({ type: "enable", deviceId: "phone" });
    expect(va.handle({ type: "wake_word", deviceId: "phone", phrase: "嘿 Siri", confidence: 0.99 }).event).toBe("wake_rejected");
    expect(va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.5 }).event).toBe("wake_rejected");
    expect(va.currentState).toBe("idle");
    const tr = va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 });
    expect(tr.to).toBe("awakened");
    expect(va.stats).toEqual({ wakes: 1, rejectedWakes: 2, interruptions: 0 });
  });

  test("完整一轮 + 打断：speaking 开口停 TTS 转 listening", () => {
    const va = new VoiceAssistant(cfg);
    va.handle({ type: "enable", deviceId: "phone" });
    va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 });
    expect(va.handle({ type: "speech_start", deviceId: "phone" }).to).toBe("listening");
    expect(va.handle({ type: "speech_end", deviceId: "phone", transcriptChars: 12 }).to).toBe("thinking");
    expect(va.handle({ type: "thinking_done" }).to).toBe("speaking");
    const barge = va.handle({ type: "speech_start", deviceId: "phone" });
    expect(barge.to).toBe("interrupted");
    expect(barge.actions).toEqual(["stop_tts"]);
    expect(va.stats.interruptions).toBe(1);
    expect(va.handle({ type: "speech_start", deviceId: "phone" }).to).toBe("listening");
    va.handle({ type: "speech_end", deviceId: "phone", transcriptChars: 3 });
    va.handle({ type: "thinking_done" });
    expect(va.handle({ type: "tts_end" }).to).toBe("idle");
    expect(va.currentDevice).toBeNull();
  });

  test("静音超时/空转写回 idle；mute 停采、unmute 回 idle", () => {
    const va = new VoiceAssistant(cfg);
    va.handle({ type: "enable", deviceId: "phone" });
    va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 });
    expect(va.handle({ type: "silence_timeout" }).to).toBe("idle");
    va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 });
    va.handle({ type: "speech_start", deviceId: "phone" });
    expect(va.handle({ type: "speech_end", deviceId: "phone", transcriptChars: 0 }).to).toBe("idle");
    const m = va.handle({ type: "mute" });
    expect(m.to).toBe("muted");
    expect(m.actions).toContain("stop_capture");
    expect(va.handle({ type: "unmute" }).to).toBe("idle");
    expect(va.handle({ type: "disable" }).to).toBe("off");
  });

  test("多设备：活动期他机唤醒/打断被抑制，活动机离线释放回 idle", () => {
    const va = new VoiceAssistant(cfg);
    va.handle({ type: "enable", deviceId: "phone" });
    va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 });
    const sup = va.handle({ type: "wake_word", deviceId: "speaker", phrase: "你好 Nyra", confidence: 0.99 });
    expect(sup.event).toBe("wake_suppressed");
    expect(sup.actions).toEqual(["suppress_device"]);
    expect(va.currentDevice).toBe("phone");
    va.handle({ type: "speech_start", deviceId: "phone" });
    va.handle({ type: "speech_end", deviceId: "phone", transcriptChars: 5 });
    va.handle({ type: "thinking_done" });
    expect(va.handle({ type: "speech_start", deviceId: "speaker" }).event).toBe("barge_suppressed");
    expect(va.currentState).toBe("speaking");
    const off = va.handle({ type: "device_offline", deviceId: "phone" });
    expect(off.to).toBe("idle");
    expect(off.actions).toContain("stop_tts");
    expect(va.currentDevice).toBeNull();
  });

  test("状态往返校验 + 能力声明诚实（无引擎不假装）", () => {
    const va = new VoiceAssistant(cfg);
    va.handle({ type: "enable", deviceId: "phone" });
    va.handle({ type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 });
    const back = VoiceAssistant.fromState(cfg, va.toState());
    expect(back.currentState).toBe("awakened");
    expect(back.currentDevice).toBe("phone");
    expect(() => VoiceAssistant.fromState(cfg, { version: 1, state: "speaking", activeDevice: null, devices: [], wakes: 0, rejectedWakes: 0, interruptions: 0 })).toThrow();
    expect(() => VoiceAssistant.fromState(cfg, { version: 2, state: "off", activeDevice: null, devices: [], wakes: 0, rejectedWakes: 0, interruptions: 0 })).toThrow();
    const caps = voiceAssistantCapabilities();
    expect(caps.wakeWordEngine).toBe("none");
    expect(caps.continuousListening).toBe("structure-only");
    expect(caps.retainsAudioInIdle).toBe(false);
  });
});
