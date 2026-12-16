// src/voiceBridge.ts — 语音桥短期凭证：第 5 批（Poki P10）。
//
// Poki 的做法：语音桥接是 Mac 上的小工具，只发短期凭证，手机上不存
// 长期语音 Key。Nyra 照这个思路做：
//   - 凭证是一串随机 opaque token（`vb_` + 32 位 hex），不是任何一家
//     provider 的 key；丢了也只能按它自己的范围兑一次语音 token。
//   - 短期：默认 15 分钟，最短 1 分钟，最长 1 小时；过期即废，不续期。
//   - 最小权限：范围（scope）只认三样——`voice:stt`（云端转写一次）、
//     `voice:livekit:<房间>`（进指定房间）、`voice:call:<房间>`；
//     凭证绑一台设备（deviceId），换设备用不了。
//   - 可吊销：revoke 后立刻作废；吊销与签发都记事件。
//   - 凭证明文只在签发那一刻显示一次；账本（`~/.nyra/voice-bridge.json`，
//     0600）里只存 token 的 sha256，不存明文，不进日志与事件。
//   - 兑换：手机拿凭证到电脑上换真正的 LiveKit token（exchange），换
//     的时候再验一次（范围、设备、有效期、吊销），换出来的 LiveKit token
//     有效期不超过桥凭证的剩余时间（最多 15 分钟），一房一用；
//     provider 的 key 只在电脑上，不出电脑。
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EvidenceStore } from "./evidence.ts";
import { mintLiveKitToken, resolveLiveKitServerCredentials, resolveLiveKitVoiceConfig, validateLiveKitRoomName, type LiveKitVoiceConfig } from "./livekitVoice.ts";
import { loadConfig } from "./config.ts";
import { resolveNyraHome } from "./memory.ts";
import { atomicWriteJson } from "./bot/dedupAndQuota.ts";

export const VOICE_BRIDGE_FILE = "voice-bridge.json";
export const VOICE_BRIDGE_TOKEN_PREFIX = "vb_";
/** 默认有效期（秒；15 分钟）。 */
export const VOICE_BRIDGE_DEFAULT_TTL_SEC = 900;
/** 最短 1 分钟，最长 1 小时——再长就不是短期凭证了。 */
export const VOICE_BRIDGE_MIN_TTL_SEC = 60;
export const VOICE_BRIDGE_MAX_TTL_SEC = 3600;

export type VoiceBridgeScope = string;

export interface StoredVoiceBridgeCredential {
  /** 凭证 id（vbcred_<12hex>，与 token 本身分开：id 可查，token 不可查）。 */
  id: string;
  /** token 的 sha256（只存哈希，明文只在签发时显示一次）。 */
  tokenHash: string;
  deviceId: string;
  scope: VoiceBridgeScope;
  issuedAt: number;
  expiresAt: number;
  revoked: boolean;
  revokedAt: number | null;
}

interface VoiceBridgeStore {
  version: number;
  credentials: Record<string, StoredVoiceBridgeCredential>;
}

function emptyStore(): VoiceBridgeStore {
  return { version: 1, credentials: {} };
}

export function loadVoiceBridgeStore(home: string): VoiceBridgeStore {
  try {
    const raw = readFileSync(join(resolveNyraHome(home), VOICE_BRIDGE_FILE), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    const store = parsed as Partial<VoiceBridgeStore> | null;
    if (!store || typeof store !== "object" || !store.credentials || typeof store.credentials !== "object") {
      return emptyStore();
    }
    const credentials: Record<string, StoredVoiceBridgeCredential> = {};
    for (const [id, c] of Object.entries(store.credentials)) {
      if (!c || typeof c !== "object") continue;
      const cc = c as StoredVoiceBridgeCredential;
      if (typeof cc.tokenHash !== "string" || typeof cc.deviceId !== "string" || typeof cc.scope !== "string") continue;
      if (typeof cc.issuedAt !== "number" || typeof cc.expiresAt !== "number") continue;
      credentials[id] = { ...cc, revoked: cc.revoked === true, revokedAt: typeof cc.revokedAt === "number" ? cc.revokedAt : null };
    }
    return { version: 1, credentials };
  } catch {
    return emptyStore();
  }
}

function saveVoiceBridgeStore(home: string, store: VoiceBridgeStore): void {
  atomicWriteJson(home, VOICE_BRIDGE_FILE, store);
}

/** 设备 id：只认字母数字、-、_，1–64 字。 */
export function validateVoiceBridgeDeviceId(deviceId: string): string {
  const id = deviceId.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error(`设备 id ${deviceId} 不合法：只认字母、数字、-、_，1–64 个字符`);
  }
  return id;
}

/**
 * 范围校验：只认 `voice:stt`、`voice:livekit:<房间>`、`voice:call:<房间>`。
 * 房间名走 LiveKit 的校验（字母数字、-、_，1–64 字）。其他范围一律拒绝。
 */
export function validateVoiceBridgeScope(scope: string): string {
  const s = scope.trim();
  if (s === "voice:stt") return s;
  const m = /^voice:(livekit|call):(.+)$/.exec(s);
  if (!m) throw new Error(`范围 ${scope} 不合法：只认 voice:stt、voice:livekit:<房间>、voice:call:<房间>`);
  validateLiveKitRoomName(m[2]!);
  return `voice:${m[1]}:${m[2]}`;
}

export function voiceBridgeTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function recordVoiceBridgeEvent(
  home: string,
  type: "voice_bridge_issued" | "voice_bridge_revoked",
  fields: Record<string, unknown>,
): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "voice-bridge").save(
      type,
      `${type}://${String(fields["credential_id"] ?? "unknown")}`,
      `${type} ${JSON.stringify(fields)}`,
    );
  } catch { /* 事件写失败不破坏签发/吊销本身 */ }
}

export interface MintedVoiceBridgeCredential {
  id: string;
  /** 明文 token：只在签发时返回这一次，调用方显示完即丢，绝不落盘。 */
  token: string;
  deviceId: string;
  scope: string;
  issuedAt: number;
  expiresAt: number;
}

/**
 * 签发一个短期凭证。TTL 夹在 60 秒到 3600 秒之间（默认 900 秒）；
 * 超出范围的值夹到边界，不抛错（与 Nyra 其他配置项的容错口径一致）。
 * 返回的明文 token 只给这一次，账本里只存哈希。
 */
export function mintVoiceBridgeCredential(
  home: string,
  input: { deviceId: string; scope: string; ttlSec?: number | undefined },
  now: number = Date.now(),
): MintedVoiceBridgeCredential {
  const deviceId = validateVoiceBridgeDeviceId(input.deviceId);
  const scope = validateVoiceBridgeScope(input.scope);
  const ttlSec = Math.min(
    VOICE_BRIDGE_MAX_TTL_SEC,
    Math.max(VOICE_BRIDGE_MIN_TTL_SEC, Math.floor(input.ttlSec ?? VOICE_BRIDGE_DEFAULT_TTL_SEC)),
  );
  const token = `${VOICE_BRIDGE_TOKEN_PREFIX}${randomBytes(16).toString("hex")}`;
  const id = `vbcred_${randomBytes(6).toString("hex")}`;
  const issuedAt = now;
  const expiresAt = now + ttlSec * 1000;
  const store = loadVoiceBridgeStore(home);
  store.credentials[id] = {
    id,
    tokenHash: voiceBridgeTokenHash(token),
    deviceId,
    scope,
    issuedAt,
    expiresAt,
    revoked: false,
    revokedAt: null,
  };
  saveVoiceBridgeStore(home, store);
  recordVoiceBridgeEvent(home, "voice_bridge_issued", {
    credential_id: id,
    device_id: deviceId,
    scope,
    ttl_sec: ttlSec,
  });
  return { id, token, deviceId, scope, issuedAt, expiresAt };
}

export type VoiceBridgeVerifyFailure =
  | "not-found"
  | "expired"
  | "revoked"
  | "device-mismatch"
  | "scope-mismatch";

/**
 * 验一个凭证：按哈希找、没过期、没吊销、设备对得上、范围对得上，
 * 五项全过才算通过。范围必须精确相等（`voice:livekit:room-a` 的凭证
 * 进不了 room-b；`voice:stt` 的凭证换不了 LiveKit token）。
 * 失败原因只说类别，不含 token 值。
 */
export function verifyVoiceBridgeCredential(
  home: string,
  token: string,
  input: { deviceId: string; scope: string },
  now: number = Date.now(),
): { ok: true; credential: StoredVoiceBridgeCredential } | { ok: false; reason: VoiceBridgeVerifyFailure } {
  const hash = voiceBridgeTokenHash(token);
  const store = loadVoiceBridgeStore(home);
  const cred = Object.values(store.credentials).find((c) => c.tokenHash === hash);
  if (!cred) return { ok: false, reason: "not-found" };
  if (cred.revoked) return { ok: false, reason: "revoked" };
  if (cred.expiresAt <= now) return { ok: false, reason: "expired" };
  if (cred.deviceId !== input.deviceId) return { ok: false, reason: "device-mismatch" };
  if (cred.scope !== input.scope) return { ok: false, reason: "scope-mismatch" };
  return { ok: true, credential: cred };
}

/** 吊销一个凭证（按 id）；原来没有返回 false。吊销立即生效，不等过期。 */
export function revokeVoiceBridgeCredential(home: string, id: string, now: number = Date.now()): boolean {
  const store = loadVoiceBridgeStore(home);
  const cred = store.credentials[id];
  if (!cred) return false;
  if (!cred.revoked) {
    cred.revoked = true;
    cred.revokedAt = now;
    saveVoiceBridgeStore(home, store);
  }
  recordVoiceBridgeEvent(home, "voice_bridge_revoked", { credential_id: id });
  return true;
}

export interface ListedVoiceBridgeCredential {
  id: string;
  deviceId: string;
  scope: string;
  issuedAt: number;
  expiresAt: number;
  status: "active" | "expired" | "revoked";
}

/** 列出凭证（不含 token 与哈希——查的时候看不到任何凭证值）。 */
export function listVoiceBridgeCredentials(home: string, now: number = Date.now()): ListedVoiceBridgeCredential[] {
  const store = loadVoiceBridgeStore(home);
  return Object.values(store.credentials)
    .map((c) => ({
      id: c.id,
      deviceId: c.deviceId,
      scope: c.scope,
      issuedAt: c.issuedAt,
      expiresAt: c.expiresAt,
      status: c.revoked ? "revoked" as const : c.expiresAt <= now ? "expired" as const : "active" as const,
    }))
    .sort((a, b) => b.issuedAt - a.issuedAt);
}

/**
 * 兑换：拿桥凭证换真正的 LiveKit token。范围必须是
 * `voice:livekit:<房间>`（房间从凭证的范围里取，调用方说了不算），
 * 设备必须对得上；换出来的 LiveKit token 有效期取桥凭证剩余时间与
 * 15 分钟的较小值（至少 1 分钟），一房一用。LiveKit 服务端凭据
 * （LIVEKIT_URL/API_KEY/API_SECRET）只在电脑上读，不出电脑；
 * 没配全时兑换直接失败，不发 token。
 */
export async function exchangeVoiceBridgeCredential(
  home: string,
  input: { token: string; deviceId: string; identity: string },
  opts?: {
    config?: Record<string, unknown>;
    liveKitConfig?: LiveKitVoiceConfig;
    accessTokenFactory?: Parameters<typeof mintLiveKitToken>[0]["accessTokenFactory"];
    now?: number;
  },
): Promise<{ token: string; url: string; room: string; identity: string; expiresInSec: number }> {
  const now = opts?.now ?? Date.now();
  const deviceId = validateVoiceBridgeDeviceId(input.deviceId);
  const identity = input.identity.trim();
  if (!identity || identity.length > 64) {
    throw new Error("进房间的身份名不能为空、也不超过 64 个字符");
  }
  // 先按哈希找凭证：范围还没验，不能直接拿调用方给的范围当验的依据——
  // 凭证的范围以账本为准。
  const hash = voiceBridgeTokenHash(input.token);
  const store = loadVoiceBridgeStore(home);
  const cred = Object.values(store.credentials).find((c) => c.tokenHash === hash);
  if (!cred) throw new Error("桥凭证不对（找不到这条凭证）");
  if (cred.revoked) throw new Error("桥凭证已被吊销");
  if (cred.expiresAt <= now) throw new Error("桥凭证已过期（短期凭证过期即废，不续期）");
  if (cred.deviceId !== deviceId) throw new Error("桥凭证绑的设备不对");
  const m = /^voice:livekit:(.+)$/.exec(cred.scope);
  if (!m) throw new Error(`桥凭证的范围是 ${cred.scope}，换不了 LiveKit token（只有 voice:livekit:<房间> 的凭证能换）`);
  const room = validateLiveKitRoomName(m[1]!);
  const remainingSec = Math.max(0, Math.floor((cred.expiresAt - now) / 1000));
  const ttlSec = Math.min(remainingSec, VOICE_BRIDGE_DEFAULT_TTL_SEC);
  if (ttlSec < 60) throw new Error("桥凭证剩下的有效期不到 1 分钟，换不了（重新签一个）");
  const config = opts?.config ?? loadConfig(home);
  const liveKitConfig = opts?.liveKitConfig ?? resolveLiveKitVoiceConfig(config);
  const credentials = resolveLiveKitServerCredentials(liveKitConfig);
  const minted = await mintLiveKitToken({
    credentials,
    room,
    identity,
    ttl: `${Math.max(1, Math.floor(ttlSec / 60))}m`,
    accessTokenFactory: opts?.accessTokenFactory,
  });
  return { ...minted, expiresInSec: ttlSec };
}

/** `nyra voice bridge <mint|list|revoke>`。 */
export function handleVoiceBridge(argv: string[], home: string): number {
  const sub = argv[0];
  if (sub === "mint") {
    let device = "";
    let scope = "";
    let ttl: number | undefined;
    for (let i = 1; i < argv.length; i++) {
      if (argv[i] === "--device" && argv[i + 1]) device = argv[++i]!;
      else if (argv[i] === "--scope" && argv[i + 1]) scope = argv[++i]!;
      else if (argv[i] === "--ttl" && argv[i + 1]) ttl = Number(argv[++i]);
    }
    if (!device || !scope) {
      process.stderr.write("用法：nyra voice bridge mint --device <设备 id> --scope <voice:stt|voice:livekit:<房间>|voice:call:<房间>> [--ttl <秒，60–3600，默认 900>]\n");
      return 2;
    }
    try {
      const minted = mintVoiceBridgeCredential(home, { deviceId: device, scope, ttlSec: ttl });
      const ttlSec = Math.round((minted.expiresAt - minted.issuedAt) / 1000);
      process.stdout.write(`已签发语音桥凭证 ${minted.id}（设备 ${minted.deviceId}，范围 ${minted.scope}，有效 ${ttlSec} 秒，到 ${new Date(minted.expiresAt).toLocaleString()} 过期）。\n`);
      process.stdout.write(`凭证（只显示这一次，记好就丢，账本里不存明文）：${minted.token}\n`);
      process.stdout.write("注意：这是短期凭证，过期即废；手机上不要存长期语音 Key，凭证丢了就吊销重签。\n");
      return 0;
    } catch (err) {
      process.stderr.write(`签发失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (sub === "list") {
    const list = listVoiceBridgeCredentials(home);
    if (!list.length) {
      process.stdout.write("暂无语音桥凭证。\n");
      return 0;
    }
    for (const c of list) {
      process.stdout.write(`- ${c.id}｜${c.status === "active" ? "有效" : c.status === "expired" ? "已过期" : "已吊销"}｜设备 ${c.deviceId}｜${c.scope}｜到 ${new Date(c.expiresAt).toLocaleString()} 过期\n`);
    }
    return 0;
  }
  if (sub === "revoke") {
    const id = argv[1] ?? "";
    if (!id) {
      process.stderr.write("用法：nyra voice bridge revoke <凭证 id> --yes\n");
      return 2;
    }
    if (argv[2] !== "--yes") {
      process.stderr.write("吊销是破坏性操作，加 --yes 确认：nyra voice bridge revoke <凭证 id> --yes\n");
      return 1;
    }
    if (revokeVoiceBridgeCredential(home, id)) {
      process.stdout.write(`已吊销语音桥凭证 ${id}（立刻作废）。\n`);
      return 0;
    }
    process.stderr.write(`找不到语音桥凭证：${id}\n`);
    return 1;
  }
  process.stdout.write(
    "用法：nyra voice bridge <mint|list|revoke>\n" +
    "  mint --device <设备 id> --scope <范围> [--ttl <秒>]   签发一个短期凭证（默认 15 分钟）\n" +
    "  list                                                 列出凭证（不显示凭证值）\n" +
    "  revoke <凭证 id> --yes                               吊销一个凭证\n",
  );
  return sub ? 1 : 2;
}
