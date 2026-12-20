// 第 128 批：事件入口闭环守卫——generic HMAC（签名/时间戳窗/无密钥
// 503）、规范化形状校验、重放账本、投递回查、网关 413/重放 duplicate。
// 全部假载荷，不真接外部账号。
import { test, expect } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../src/gateway.ts";
import { fakeProvider } from "./fake-provider.ts";
import { Vault } from "../../src/vault.ts";
import {
  verifyWebhookSignature, normalizeWebhookEvent, WebhookError, EventTriggerError,
  genericWebhookHmacConfigured,
  saveEventTriggers, eventTriggersPath, dispatchEvent, resetEventDispatchRateLimit,
  WEBHOOK_MAX_BODY_BYTES,
} from "../../src/eventTriggers.ts";
import {
  isWebhookReplayAsync, recordWebhookSeenAsync,
  listEventDeliveriesPublicAsync, duplicateSkipsForEventAsync,
} from "../../src/webhookLoop.ts";

function home(): string { return mkdtempSync(join(tmpdir(), "nyra-b128-")); }

function seedGenericSecret(h: string, password: string): void {
  const vault = new Vault(join(h, "vault.json"));
  vault.init(password);
  vault.unlock(password);
  vault.add("webhook-secret-generic", "gen-secret", true);
}

function withVaultPassword<T>(password: string, fn: () => T): T {
  const prev = process.env.NYRA_VAULT_PASSWORD;
  process.env.NYRA_VAULT_PASSWORD = password;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.NYRA_VAULT_PASSWORD;
    else process.env.NYRA_VAULT_PASSWORD = prev;
  }
}

function genericSig(secret: string, ts: string, raw: Buffer): string {
  return `sha256=${createHmac("sha256", secret).update(`${ts}.`).update(raw).digest("hex")}`;
}

test("Batch128.test_generic_hmac_verify_window_and_no_secret", () => {
  const h = home();
  const raw = Buffer.from(JSON.stringify({ event: "deploy.done" }), "utf-8");
  const ts = String(Math.floor(Date.now() / 1000));
  const good = genericSig("gen-secret", ts, raw);
  // 没配密钥：503 fail-closed；configured 为 false（网关走 token 路径）。
  expect(genericWebhookHmacConfigured(h)).toBe(false);
  try {
    verifyWebhookSignature("generic", raw, { "x-nyra-timestamp": ts, "x-nyra-signature": good }, h);
    throw new Error("should throw");
  } catch (err) {
    expect(err).toBeInstanceOf(WebhookError);
    expect((err as WebhookError).status).toBe(503);
  }
  seedGenericSecret(h, "pw-128-12345");
  withVaultPassword("pw-128-12345", () => {
    expect(genericWebhookHmacConfigured(h)).toBe(true);
    expect(verifyWebhookSignature("generic", raw, { "x-nyra-timestamp": ts, "x-nyra-signature": good }, h))
      .toEqual({ auth: "hmac-generic" });
    // 坏签名 401。
    expect(() => verifyWebhookSignature("generic", raw,
      { "x-nyra-timestamp": ts, "x-nyra-signature": genericSig("wrong", ts, raw) }, h)).toThrow(WebhookError);
    // 过期时间戳（签名本身正确）401：重放窗。
    const stale = String(Math.floor(Date.now() / 1000) - 600);
    expect(() => verifyWebhookSignature("generic", raw,
      { "x-nyra-timestamp": stale, "x-nyra-signature": genericSig("gen-secret", stale, raw) }, h)).toThrow(WebhookError);
    // 缺时间戳 401。
    expect(() => verifyWebhookSignature("generic", raw, { "x-nyra-signature": good }, h)).toThrow(WebhookError);
  });
});

test("Batch128.test_normalize_shape_validation", () => {
  const raw = Buffer.from("{}", "utf-8");
  // 事件类型含非法字符/过长：拒。
  expect(() => normalizeWebhookEvent("generic", { event: "bad type!" }, {}, raw)).toThrow(EventTriggerError);
  expect(() => normalizeWebhookEvent("github", {}, { "x-github-event": "push;rm" }, raw)).toThrow(EventTriggerError);
  expect(() => normalizeWebhookEvent("slack", { event: { type: "a b" } }, {}, raw)).toThrow(EventTriggerError);
  // 超长 event id 哈希化，不原样进账本。
  const longId = "x".repeat(500);
  const ev = normalizeWebhookEvent("generic", { event: "deploy.done", event_id: longId }, {}, raw);
  expect("event" in ev && ev.event.eventId.length).toBe(32);
  expect("event" in ev && ev.event.eventId).not.toContain("xxxx");
});

test("Batch128.test_replay_ledger_and_deliveries_public", async () => {
  const h = home();
  const wd = mkdtempSync(join(tmpdir(), "nyra-b128-wd-"));
  expect(await isWebhookReplayAsync(h, "generic", "ev-1")).toBe(false);
  await recordWebhookSeenAsync(h, "generic", "ev-1");
  expect(await isWebhookReplayAsync(h, "generic", "ev-1")).toBe(true);
  expect(await isWebhookReplayAsync(h, "github", "ev-1")).toBe(false);
  // TTL 外不算重放。
  expect(await isWebhookReplayAsync(h, "generic", "ev-1", Date.now() + 25 * 3600_000)).toBe(false);

  resetEventDispatchRateLimit();
  saveEventTriggers({
    triggers: [{
      id: "a1b2c3d4e5f6a7b8", name: "deploy-watch", source: "webhook", event: "deploy.done",
      task: "部署：{{event.summary}}", mode: "readonly", enabled: true, workdir: wd, max_turns: 5,
    }],
  }, eventTriggersPath(h));
  const r = dispatchEvent({
    source: "webhook", eventType: "deploy.done", eventId: "ev-9",
    receivedAt: new Date().toISOString(), summary: "ok", payload: {}, auth: "hmac-generic",
  }, { home: h });
  expect(r.dispatched.length).toBe(1);
  const deliveries = await listEventDeliveriesPublicAsync(h, 10);
  expect(deliveries.length).toBe(1);
  expect(deliveries[0].run_id).toBe(r.dispatched[0].runId);
  expect(deliveries[0].event_id).toBe("ev-9");
  expect(deliveries[0]).not.toHaveProperty("task");
  const dups = await duplicateSkipsForEventAsync(h, "ev-9");
  expect(dups).toEqual([{
    triggerId: "a1b2c3d4e5f6a7b8", triggerName: "deploy-watch",
    runId: r.dispatched[0].runId, reason: "duplicate",
  }]);
  expect(await duplicateSkipsForEventAsync(h, "nope")).toEqual([]);
});

test("Batch128.test_gateway_hmac_mode_replay_and_413", async () => {
  const h = home();
  const wd = mkdtempSync(join(tmpdir(), "nyra-b128-wd-"));
  saveEventTriggers({
    triggers: [{
      id: "a1b2c3d4e5f6a7b8", name: "deploy-watch", source: "webhook", event: "deploy.done",
      task: "部署：{{event.summary}}", mode: "readonly", enabled: true, workdir: wd, max_turns: 5,
    }],
  }, eventTriggersPath(h));
  seedGenericSecret(h, "pw-128-12345");
  const prev = process.env.NYRA_VAULT_PASSWORD;
  process.env.NYRA_VAULT_PASSWORD = "pw-128-12345";
  const gw = new Gateway({
    home: h, workdir: wd, host: "127.0.0.1", port: 0, mode: "full",
    providerFactory: () => fakeProvider([{ content: "ok" }], { delayMs: 10 }),
    config: { mcp_enabled: false, fallback_enabled: false },
  });
  try {
    const info = await gw.start();
    const base = `http://127.0.0.1:${info.port}`;
    const body = JSON.stringify({ event: "deploy.done", event_id: "ev-gw-1", summary: "生产部署完成" });
    const raw = Buffer.from(body, "utf-8");
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      "Content-Type": "application/json",
      "X-Nyra-Timestamp": ts,
      "X-Nyra-Signature": genericSig("gen-secret", ts, raw),
    };
    // 配了密钥后只带 token 不带签名：401（token 不单独放行）。
    const tokenOnly = await fetch(`${base}/api/webhooks/generic`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nyra-Token": gw.token },
      body,
    });
    expect(tokenOnly.status).toBe(401);
    // 正确签名：202 派发。
    const ok = await fetch(`${base}/api/webhooks/generic`, { method: "POST", headers, body });
    expect(ok.status).toBe(202);
    const okBody = await ok.json() as { dispatched: { runId: string }[] };
    expect(okBody.dispatched.length).toBe(1);
    // 重放同一事件：duplicate + 原 run_id，不重复派发。
    const replay = await fetch(`${base}/api/webhooks/generic`, { method: "POST", headers, body });
    expect(replay.status).toBe(202);
    const replayBody = await replay.json() as {
      duplicate: boolean; dispatched: unknown[]; skipped: { reason: string; runId: string }[];
    };
    expect(replayBody.duplicate).toBe(true);
    expect(replayBody.dispatched).toEqual([]);
    expect(replayBody.skipped[0].reason).toBe("duplicate");
    expect(replayBody.skipped[0].runId).toBe(okBody.dispatched[0].runId);
    // 投递回查：需 token，含刚派发的一条。
    const noToken = await fetch(`${base}/api/event-deliveries`);
    expect(noToken.status).toBe(403);
    const list = await fetch(`${base}/api/event-deliveries?limit=5`, { headers: { "X-Nyra-Token": gw.token } });
    expect(list.status).toBe(200);
    const listBody = await list.json() as { deliveries: { run_id: string; event_id: string }[] };
    expect(listBody.deliveries.some((d) => d.run_id === okBody.dispatched[0].runId && d.event_id === "ev-gw-1")).toBe(true);
    // 超载荷上限：413。
    const big = JSON.stringify({ event: "deploy.done", pad: "x".repeat(WEBHOOK_MAX_BODY_BYTES) });
    const tooBig = await fetch(`${base}/api/webhooks/generic`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: big,
    });
    expect(tooBig.status).toBe(413);
  } finally {
    await gw.stop();
    if (prev === undefined) delete process.env.NYRA_VAULT_PASSWORD;
    else process.env.NYRA_VAULT_PASSWORD = prev;
  }
}, 30_000);
