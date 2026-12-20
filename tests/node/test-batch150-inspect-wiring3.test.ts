// 第 150 批守卫：inspect 接线三期（rbac/reliability/voice，只读，本地假数据）。
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INSPECT_CAPABILITIES, handleInspect, inspectRbac, inspectReliability, inspectVoice,
} from "../../src/inspectCli.ts";
import { appendResourceUsage, registerCompensation } from "../../src/reliability.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-inspect3-"));

describe("batch150 inspect 接线三期", () => {
  test("能力清单扩至 12 项全只读，写旗标拒绝", async () => {
    expect(INSPECT_CAPABILITIES).toHaveLength(15); // 第205批扩至15（pdf）
    expect(INSPECT_CAPABILITIES.every((c) => c.readOnly)).toBe(true);
    expect(await handleInspect(["rbac", "--force"])).toBe(2);
    expect(await handleInspect(["voice", "--bogus"])).toBe(2);
  });

  test("rbac 默认矩阵校验通过，单点判定与坏矩阵明示", async () => {
    const out = await inspectRbac(undefined, { role: "viewer", resource: "billing", action: "read" });
    expect(out).toContain("校验：通过");
    expect(out).toContain("拒绝");
    const d = dir();
    const bad = join(d, "matrix.json");
    writeFileSync(bad, JSON.stringify({ viewer: { billing: ["manage"] }, superuser: {} }));
    const badOut = await inspectRbac(bad);
    expect(badOut).toContain("未通过");
    expect(badOut).toContain("未知角色 superuser");
    await expect(inspectRbac(undefined, { role: "viewer" })).rejects.toThrow("--role");
  });

  test("reliability 账本摘要只读，不改账本文件", async () => {
    const d = dir();
    registerCompensation(d, { id: "c1", runId: "r1", action: "撤销已发消息", now: 1000 });
    appendResourceUsage(d, {
      runId: "r1", ts: 1000, durationMs: 500, promptTokens: 10, completionTokens: null,
      networkBytesIn: 0, networkBytesOut: 0, storageBytes: 0, calls: 1, spentUsd: 0,
    });
    const before = readFileSync(join(d, "compensations.jsonl"), "utf8");
    const out = await inspectReliability(d, { run: "r1" });
    expect(out).toContain("model_error");
    expect(out).toContain("[pending] c1");
    expect(out).toContain("不完整：是");
    expect(readFileSync(join(d, "compensations.jsonl"), "utf8")).toBe(before);
    await expect(inspectReliability(d, { status: "bogus" })).rejects.toThrow("--status");
    await expect(inspectReliability(join(d, "missing"))).rejects.toThrow();
    expect(existsSync(join(d, "missing"))).toBe(false);
  });

  test("voice 能力声明与假事件模拟，非法事件明示拒绝", async () => {
    const caps = await inspectVoice();
    expect(caps).toContain("唤醒引擎：none");
    const d = dir();
    const p = join(d, "events.json");
    writeFileSync(p, JSON.stringify([
      { type: "enable", deviceId: "phone" },
      { type: "wake_word", deviceId: "phone", phrase: "你好 Nyra", confidence: 0.9 },
      { type: "speech_start", deviceId: "phone" },
      { type: "speech_end", deviceId: "phone", transcriptChars: 12 },
      { type: "thinking_done" },
      { type: "speech_start", deviceId: "phone" },
    ]));
    const out = await inspectVoice(p, { wake: "你好 Nyra" });
    expect(out).toContain("打断 1");
    expect(out).toContain("interrupted");
    await expect(inspectVoice(p)).rejects.toThrow("唤醒词");
    const bad = join(d, "bad.json");
    writeFileSync(bad, JSON.stringify([{ type: "explode" }]));
    await expect(inspectVoice(bad, { wake: "你好 Nyra" })).rejects.toThrow("type 非法");
    await expect(inspectVoice(p, { wake: "你好 Nyra", threshold: "2" })).rejects.toThrow("--threshold");
  });
});
