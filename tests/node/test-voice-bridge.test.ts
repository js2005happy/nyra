// tests/node/test-voice-bridge.test.ts — 第 5 批：Poki 语音桥短期凭证。
// 签发/核验/吊销/列表/兑换，全部用临时 home 与假 LiveKit 工厂，不联网、
// 不用真 Key。凭证明文只在签发返回值里出现一次，账本与列表里绝不出现。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exchangeVoiceBridgeCredential,
  listVoiceBridgeCredentials,
  loadVoiceBridgeStore,
  mintVoiceBridgeCredential,
  revokeVoiceBridgeCredential,
  validateVoiceBridgeDeviceId,
  validateVoiceBridgeScope,
  verifyVoiceBridgeCredential,
  voiceBridgeTokenHash,
  VOICE_BRIDGE_DEFAULT_TTL_SEC,
  VOICE_BRIDGE_MAX_TTL_SEC,
  VOICE_BRIDGE_MIN_TTL_SEC,
} from "../../src/voiceBridge.ts";

function tempHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("签发：默认 15 分钟；TTL 夹在 60 秒到 3600 秒之间", () => {
  const home = tempHome("nyra-b5-vb-");
  try {
    const now = 1700000000000;
    const d = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt" }, now);
    expect(d.token.startsWith("vb_")).toBe(true);
    expect(d.expiresAt - d.issuedAt).toBe(VOICE_BRIDGE_DEFAULT_TTL_SEC * 1000);
    const short = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt", ttlSec: 30 }, now);
    expect(short.expiresAt - short.issuedAt).toBe(VOICE_BRIDGE_MIN_TTL_SEC * 1000);
    const long = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt", ttlSec: 7200 }, now);
    expect(long.expiresAt - long.issuedAt).toBe(VOICE_BRIDGE_MAX_TTL_SEC * 1000);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("范围与设备校验：只认三样范围；设备 id 只认字母数字 - _", () => {
  expect(validateVoiceBridgeScope("voice:stt")).toBe("voice:stt");
  expect(validateVoiceBridgeScope("voice:livekit:room-a")).toBe("voice:livekit:room-a");
  expect(validateVoiceBridgeScope("voice:call:room_1")).toBe("voice:call:room_1");
  expect(() => validateVoiceBridgeScope("voice:foo")).toThrow(/只认/);
  expect(() => validateVoiceBridgeScope("voice:livekit:")).toThrow();
  expect(() => validateVoiceBridgeScope("voice:livekit:room with space")).toThrow();
  expect(validateVoiceBridgeDeviceId("phone-1_x")).toBe("phone-1_x");
  expect(() => validateVoiceBridgeDeviceId("bad id!")).toThrow(/不合法/);
  expect(() => validateVoiceBridgeDeviceId("")).toThrow(/不合法/);
});

test("账本只存哈希：明文 token 不进文件；哈希对得上", () => {
  const home = tempHome("nyra-b5-vb-");
  try {
    const minted = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt" });
    const raw = readFileSync(join(home, "voice-bridge.json"), "utf-8");
    expect(raw).not.toContain(minted.token);
    const store = loadVoiceBridgeStore(home);
    expect(store.credentials[minted.id]?.tokenHash).toBe(voiceBridgeTokenHash(minted.token));
    expect(store.credentials[minted.id]?.tokenHash).toHaveLength(64);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("核验：五项全过才算通过；失败只说类别", () => {
  const home = tempHome("nyra-b5-vb-");
  try {
    const now = 1700000000000;
    const minted = mintVoiceBridgeCredential(
      home,
      { deviceId: "phone-1", scope: "voice:livekit:room-a", ttlSec: 900 },
      now,
    );
    expect(verifyVoiceBridgeCredential(home, minted.token, { deviceId: "phone-1", scope: "voice:livekit:room-a" }, now + 1000))
      .toMatchObject({ ok: true });
    expect(verifyVoiceBridgeCredential(home, minted.token, { deviceId: "phone-2", scope: "voice:livekit:room-a" }, now + 1000))
      .toEqual({ ok: false, reason: "device-mismatch" });
    expect(verifyVoiceBridgeCredential(home, minted.token, { deviceId: "phone-1", scope: "voice:livekit:room-b" }, now + 1000))
      .toEqual({ ok: false, reason: "scope-mismatch" });
    expect(verifyVoiceBridgeCredential(home, minted.token, { deviceId: "phone-1", scope: "voice:livekit:room-a" }, now + 901_000))
      .toEqual({ ok: false, reason: "expired" });
    expect(verifyVoiceBridgeCredential(home, "vb_00000000000000000000000000000000", { deviceId: "phone-1", scope: "voice:livekit:room-a" }, now))
      .toEqual({ ok: false, reason: "not-found" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("吊销：立刻作废；吊销不存在的返回 false；列表不含凭证值", () => {
  const home = tempHome("nyra-b5-vb-");
  try {
    const now = 1700000000000;
    const minted = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt" }, now);
    expect(revokeVoiceBridgeCredential(home, "vbcred_nope")).toBe(false);
    expect(revokeVoiceBridgeCredential(home, minted.id, now + 1000)).toBe(true);
    expect(verifyVoiceBridgeCredential(home, minted.token, { deviceId: "phone-1", scope: "voice:stt" }, now + 2000))
      .toEqual({ ok: false, reason: "revoked" });
    const list = listVoiceBridgeCredentials(home, now + 2000);
    expect(list.length).toBe(1);
    expect(list[0]?.status).toBe("revoked");
    expect(JSON.stringify(list)).not.toContain(minted.token);
    expect(JSON.stringify(list)).not.toContain(voiceBridgeTokenHash(minted.token));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("列表状态：有效/过期按时间算", () => {
  const home = tempHome("nyra-b5-vb-");
  try {
    const now = 1700000000000;
    mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt", ttlSec: 60 }, now);
    expect(listVoiceBridgeCredentials(home, now + 1000)[0]?.status).toBe("active");
    expect(listVoiceBridgeCredentials(home, now + 61_000)[0]?.status).toBe("expired");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("兑换：房间从凭证范围里取，调用方说了不算；换出来的 token 有效期不超过桥凭证剩余时间", async () => {
  const home = tempHome("nyra-b5-vb-");
  const prevUrl = process.env.LIVEKIT_URL;
  const prevKey = process.env.LIVEKIT_API_KEY;
  const prevSecret = process.env.LIVEKIT_API_SECRET;
  process.env.LIVEKIT_URL = "wss://fake.livekit.test";
  process.env.LIVEKIT_API_KEY = "fake-key";
  process.env.LIVEKIT_API_SECRET = "fake-secret";
  try {
    const now = 1700000000000;
    const minted = mintVoiceBridgeCredential(
      home,
      { deviceId: "phone-1", scope: "voice:livekit:room-a", ttlSec: 900 },
      now,
    );
    const seen: { identity: string; ttl: string }[] = [];
    const got = await exchangeVoiceBridgeCredential(
      home,
      { token: minted.token, deviceId: "phone-1", identity: "nyra-phone" },
      {
        now: now + 60_000,
        accessTokenFactory: async (_key, _secret, options) => {
          seen.push({ identity: options.identity, ttl: options.ttl });
          return {
            addGrant: () => {},
            toJwt: async () => "fake-livekit-jwt",
          };
        },
      },
    );
    expect(got.room).toBe("room-a");
    expect(got.identity).toBe("nyra-phone");
    expect(got.url).toBe("wss://fake.livekit.test");
    expect(got.token).toBe("fake-livekit-jwt");
    // 剩 14 分钟，取 min(840 秒，900 秒)=840 秒 → 14 分钟。
    expect(got.expiresInSec).toBe(840);
    expect(seen[0]?.ttl).toBe("14m");
    expect(seen[0]?.identity).toBe("nyra-phone");
  } finally {
    if (prevUrl === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = prevUrl;
    if (prevKey === undefined) delete process.env.LIVEKIT_API_KEY;
    else process.env.LIVEKIT_API_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
    else process.env.LIVEKIT_API_SECRET = prevSecret;
    rmSync(home, { recursive: true, force: true });
  }
});

test("兑换：voice:stt 的凭证换不了 LiveKit token；设备不对换不了；剩不到 1 分钟换不了", async () => {
  const home = tempHome("nyra-b5-vb-");
  const prevUrl = process.env.LIVEKIT_URL;
  const prevKey = process.env.LIVEKIT_API_KEY;
  const prevSecret = process.env.LIVEKIT_API_SECRET;
  process.env.LIVEKIT_URL = "wss://fake.livekit.test";
  process.env.LIVEKIT_API_KEY = "fake-key";
  process.env.LIVEKIT_API_SECRET = "fake-secret";
  try {
    const now = 1700000000000;
    const stt = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:stt" }, now);
    await expect(
      exchangeVoiceBridgeCredential(home, { token: stt.token, deviceId: "phone-1", identity: "nyra-phone" }, { now }),
    ).rejects.toThrow(/换不了 LiveKit token/);
    const room = mintVoiceBridgeCredential(
      home,
      { deviceId: "phone-1", scope: "voice:livekit:room-a", ttlSec: 120 },
      now,
    );
    await expect(
      exchangeVoiceBridgeCredential(home, { token: room.token, deviceId: "phone-2", identity: "nyra-phone" }, { now }),
    ).rejects.toThrow(/设备不对/);
    await expect(
      exchangeVoiceBridgeCredential(
        home,
        { token: room.token, deviceId: "phone-1", identity: "nyra-phone" },
        { now: now + 61_000 },
      ),
    ).rejects.toThrow(/不到 1 分钟/);
  } finally {
    if (prevUrl === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = prevUrl;
    if (prevKey === undefined) delete process.env.LIVEKIT_API_KEY;
    else process.env.LIVEKIT_API_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
    else process.env.LIVEKIT_API_SECRET = prevSecret;
    rmSync(home, { recursive: true, force: true });
  }
});

test("兑换：LiveKit 服务端凭据没配全就失败，不发 token", async () => {
  const home = tempHome("nyra-b5-vb-");
  const prevUrl = process.env.LIVEKIT_URL;
  const prevKey = process.env.LIVEKIT_API_KEY;
  const prevSecret = process.env.LIVEKIT_API_SECRET;
  delete process.env.LIVEKIT_URL;
  delete process.env.LIVEKIT_API_KEY;
  delete process.env.LIVEKIT_API_SECRET;
  try {
    const minted = mintVoiceBridgeCredential(home, { deviceId: "phone-1", scope: "voice:livekit:room-a" });
    await expect(
      exchangeVoiceBridgeCredential(home, { token: minted.token, deviceId: "phone-1", identity: "nyra-phone" }),
    ).rejects.toThrow(/没配全/);
  } finally {
    if (prevUrl !== undefined) process.env.LIVEKIT_URL = prevUrl;
    if (prevKey !== undefined) process.env.LIVEKIT_API_KEY = prevKey;
    if (prevSecret !== undefined) process.env.LIVEKIT_API_SECRET = prevSecret;
    rmSync(home, { recursive: true, force: true });
  }
});
