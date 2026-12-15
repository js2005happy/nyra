// src/vault.ts — 密码箱，与 Python 版 nyra/vault.py 字节级兼容（格式见下）。
// 算法：
// - PBKDF2-HMAC-SHA256，600,000 次（0.4.1 起；OWASP 对 SHA-256 的建议值。
//   旧密码箱是 200,000 次，文件里没有 iterations 字段即按 200k 读；
//   下次成功解锁时自动在后台重算升级到 600k 再保存，用户无感——
//   拍板依据：审查报告第 1 项；解锁是低频操作，一次多花约 0.2 秒
//   换全量条目更难离线破解，值得。性能在常用路径上不受影响，
//   因为解锁只在进程启动/显式解锁时算一次，之后全走内存密钥）。
// - 32 字节随机 salt，64 字节派生密钥：前 32 字节加密，后 32 字节认证。
// - 加密是 HMAC 计数器模式：keystream = HMAC-SHA256(enc_key, nonce || counter_be32)
//   逐块异或明文；nonce 每条 16 随机字节。**不是 AES-256-CTR**（第 1 阶段探针
//   的 AES 结论只验证了 PBKDF2 向量，加密原语以 vault.py 为准）。
// - 认证 HMAC-SHA256(mac_key, nonce || ciphertext)，解密前先验，失败只报同一错。
// - 密码校验子：HMAC-SHA256(mac_key, b"nyra-vault-verifier-v1")。
// - 文件格式：{version:1, salt:hex, verifier:hex, iterations?:number, entries:{name:{nonce,data,mac} hex}}，
//   JSON indent 2 + sort_keys + 末尾换行；原子写（tmp + replace），文件 0600、父目录 0700。
// - 主密码（审查报告第 2 项）：新建/改密码时至少 8 位；已有弱口令密码箱照常用，
//   不把老用户锁在门外。解锁输错 5 次后锁死一段时间（递进延迟，最长 15 分钟），
//   限流状态记在密码箱旁的 vault.attempts.json 里（0600），跨进程也生效；
//   锁死期间直接拒绝，不烧 CPU 重算 PBKDF2。第 43 批：限流账本损坏按
//   已达上限锁定（不再回零），且状态双写镜像文件 + 进程内记忆，删掉
//   单个账本文件不能重置计数（边界见 readAttempts 注释）。
// - 条目名明文存储（list_names 无需解锁）；密钥值绝不进日志/报错。
import { createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withFileLock } from "./fileLock.ts";

export const VAULT_VERSION = 1;
/** 新密码箱的 PBKDF2 次数（OWASP 对 SHA-256 的建议值，审查报告第 1 项）。 */
export const PBKDF2_ITERATIONS = 600_000;
/** 0.4.0 及之前密码箱的次数：文件里没有 iterations 字段时按此读。 */
export const PBKDF2_ITERATIONS_LEGACY = 200_000;
/** iterations 合法区间：低于下限等于降强度、高于上限等于解锁 DoS，区间外按文件损坏抛错（不钳制续用）。 */
export const PBKDF2_ITERATIONS_MIN = 100_000;
export const PBKDF2_ITERATIONS_MAX = 2_000_000;
/** 主密码最小长度（新建与改密码时 enforcing；已有密码箱不受影响，审查报告第 2 项）。 */
export const MIN_MASTER_PASSWORD_LENGTH = 8;
/** 解锁连续输错多少次后开始锁死（审查报告第 2 项）。 */
export const MAX_UNLOCK_ATTEMPTS = 5;
/** 锁死基础时长（毫秒）；之后每次再错翻倍，上限见下。 */
export const UNLOCK_LOCKOUT_BASE_MS = 60_000;
/** 锁死时长上限（毫秒）。 */
export const UNLOCK_LOCKOUT_MAX_MS = 15 * 60_000;
export const SALT_LEN = 32;
export const NONCE_LEN = 16;
export const DERIVED_KEY_LEN = 64;
export const ENC_KEY_LEN = 32;
export const VERIFIER_MESSAGE = Buffer.from("nyra-vault-verifier-v1", "utf-8");
export const VAULT_FILENAME = "vault.json";
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;
/**
 * 第 23 批：同进程派生密钥短缓存的存活毫秒。PBKDF2 600k 本机约
 * 0.3 秒，而 getCredential / per-peer token 这类静默读每次都新建
 * Vault 重新解锁——一个操作连读几条就烧几秒。缓存只在同进程内、
 * 只对「同一文件 + 同一 salt/iterations/verifier + 同一主密码」
 * 命中（指纹用进程随机钥 HMAC，主密码原文不进缓存键），锁死检查
 * 仍在缓存之前、错密码永不进缓存、lock() 与改密码立刻失效。
 * 代价写明：派生密钥在进程内存里最多多留这个窗口；迭代次数与
 * 落盘格式不变，不降安全参数。
 */
export const VAULT_KEY_CACHE_TTL_MS = 10_000;
const VAULT_KEY_CACHE_MAX = 8;
const vaultCacheProcessKey = randomBytes(32);
const vaultKeyCache = new Map<string, { path: string; encKey: Buffer; macKey: Buffer; salt: Buffer; expiresAt: number }>();
/** 第 43 批：解锁失败计数的进程内记忆（按密码箱路径），删账本文件不能在本进程内清零。 */
const vaultAttemptsMemory = new Map<string, { failed: number; lockoutUntil: number }>();
/** 限流账本损坏的 stderr 提醒每路径每进程只发一次，避免静默读凭据时刷屏。 */
const vaultAttemptsCorruptWarned = new Set<string>();

function vaultCacheFingerprint(path: string, saltHex: string, iterations: number, verifierHex: string, password: string): string {
  return createHmac("sha256", vaultCacheProcessKey)
    .update(JSON.stringify([path, saltHex, iterations, verifierHex, password]))
    .digest("hex");
}

function seedVaultKeyCache(fingerprint: string, path: string, encKey: Buffer, macKey: Buffer, salt: Buffer, now: number): void {
  vaultKeyCache.delete(fingerprint);
  vaultKeyCache.set(fingerprint, {
    path, encKey: Buffer.from(encKey), macKey: Buffer.from(macKey), salt: Buffer.from(salt),
    expiresAt: now + VAULT_KEY_CACHE_TTL_MS,
  });
  while (vaultKeyCache.size > VAULT_KEY_CACHE_MAX) {
    const oldest = vaultKeyCache.keys().next().value as string;
    vaultKeyCache.delete(oldest);
  }
}

function evictVaultKeyCacheForPath(path: string): void {
  for (const [fp, entry] of [...vaultKeyCache]) {
    if (entry.path === path) vaultKeyCache.delete(fp);
  }
}

export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultError";
  }
}

export function vaultPath(home: string): string {
  return join(home, VAULT_FILENAME);
}

export function vaultExists(home: string): boolean {
  return existsSync(vaultPath(home));
}

// 仅测试用：真走 PBKDF2 派生的累计次数。缓存命中断言用它代替墙钟
// 阈值（绝对毫秒在慢机/CI 抖动下会误红）；纯计数，不影响生产行为，
// 生产代码从不读它。
let vaultDeriveCount = 0;
export function vaultDeriveCountForTests(): number {
  return vaultDeriveCount;
}

export function deriveKeys(password: string, salt: Buffer, iterations: number = PBKDF2_ITERATIONS): { encKey: Buffer; macKey: Buffer } {
  vaultDeriveCount += 1;
  const key = pbkdf2Sync(password, salt, iterations, DERIVED_KEY_LEN, "sha256");
  return { encKey: key.subarray(0, ENC_KEY_LEN), macKey: key.subarray(ENC_KEY_LEN) };
}

function keystream(encKey: Buffer, nonce: Buffer, length: number): Buffer {
  const out: Buffer[] = [];
  let counter = 0;
  let produced = 0;
  while (produced < length) {
    const ctr = Buffer.alloc(4);
    ctr.writeUInt32BE(counter, 0);
    out.push(createHmac("sha256", encKey).update(Buffer.concat([nonce, ctr])).digest());
    produced += 32;
    counter += 1;
  }
  return Buffer.concat(out).subarray(0, length);
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

export interface VaultEntry {
  nonce: string;
  data: string;
  mac: string;
}

export interface VaultDoc {
  version: number;
  salt: string;
  verifier: string;
  /** PBKDF2 次数；0.4.0 及之前的旧文件没有该字段，按 200k 读（见 load）。 */
  iterations?: number;
  entries: Record<string, VaultEntry>;
}

export function encryptEntry(encKey: Buffer, macKey: Buffer, plaintext: Buffer): VaultEntry {
  const nonce = randomBytes(NONCE_LEN);
  const ciphertext = xor(plaintext, keystream(encKey, nonce, plaintext.length));
  const mac = createHmac("sha256", macKey).update(Buffer.concat([nonce, ciphertext])).digest();
  return { nonce: nonce.toString("hex"), data: ciphertext.toString("hex"), mac: mac.toString("hex") };
}

export function decryptEntry(encKey: Buffer, macKey: Buffer, entry: VaultEntry): Buffer {
  let nonce: Buffer;
  let ciphertext: Buffer;
  let mac: Buffer;
  try {
    nonce = Buffer.from(entry.nonce, "hex");
    ciphertext = Buffer.from(entry.data, "hex");
    mac = Buffer.from(entry.mac, "hex");
  } catch {
    throw new VaultError("密码箱条目已损坏");
  }
  if (!entry || typeof entry.nonce !== "string" || typeof entry.data !== "string" || typeof entry.mac !== "string") {
    throw new VaultError("密码箱条目已损坏");
  }
  const expected = createHmac("sha256", macKey).update(Buffer.concat([nonce, ciphertext])).digest();
  if (mac.length !== expected.length || !timingSafeEqual(expected, mac)) {
    // 不区分密码错误与内容被改：两种情况只报同一个错。
    throw new VaultError("密码箱校验失败：主密码错误或内容已被修改");
  }
  return xor(ciphertext, keystream(encKey, nonce, ciphertext.length));
}

export function verifier(macKey: Buffer): string {
  return createHmac("sha256", macKey).update(VERIFIER_MESSAGE).digest("hex");
}

export interface VaultOptions {
  /** 测试注入时钟（默认 Date.now）；生产不要传。 */
  clock?: (() => number) | undefined;
  /** 测试注入锁死基础时长毫秒（默认 UNLOCK_LOCKOUT_BASE_MS）；生产不要传。 */
  lockoutBaseMs?: number;
}

export class Vault {
  readonly path: string;
  private encKey: Buffer | null = null;
  private macKey: Buffer | null = null;
  private clock: () => number;
  private lockoutBaseMs: number;
  private cacheFingerprint: string | null = null;

  constructor(path?: string, opts?: VaultOptions) {
    this.path = path ?? vaultPath(process.env.NYRA_HOME ?? "");
    this.clock = opts?.clock ?? (() => Date.now());
    this.lockoutBaseMs = opts?.lockoutBaseMs ?? UNLOCK_LOCKOUT_BASE_MS;
  }

  exists(): boolean {
    return existsSync(this.path);
  }

  get isLocked(): boolean {
    return this.encKey === null;
  }

  private requireUnlocked(): void {
    if (this.isLocked) throw new VaultError("密码箱未解锁，请先解锁");
  }

  /**
   * 第 45 批：密码箱写临界区（限流计数、init、add/remove/改密码/
   * 迭代升级共用一把锁）。锁不可重入——内部一律用 *Locked 版本，
   * PBKDF2 派生放在锁外（预记失败后释放锁再派生，见 unlock）。
   */
  private withVaultLock<T>(fn: () => T): T {
    return withFileLock(dirname(this.path) || ".", "vault", fn, { label: "密码箱" });
  }

  // -- 解锁限流（审查报告第 2 项）：状态落盘，跨进程生效 --
  // 第 43 批 fail-closed 口径：
  // - 账本文件不存在 = 没失败过/已清零（ENOENT 才回零）；
  // - 账本损坏（解析不了、字段类型不对）或读不了 = 按已达上限锁定，
  //   此前一律回 {failed:0}，把文件改坏就能清零计数；
  // - 状态双写主账本 + 镜像账本，读时取两者与进程内记忆的最大值：
  //   删掉其中一个文件、或在本进程内删文件，都不能重置计数；
  // - 边界（诚实说明）：能同时删掉两个账本文件又重启进程的人仍可
  //   重置——那已经是本机文件写权限，离线爆破本来就不受限流约束，
  //   真正的防线是 PBKDF2 次数与主密码强度。限流防的是在线猜测与
  //   随手删一个文件清零，不宣称防住本机写权限持有者。
  private attemptsPath(): string {
    return `${this.path}.attempts.json`;
  }

  private attemptsMirrorPath(): string {
    return `${this.path}.attempts.mirror.json`;
  }

  private readOneAttempts(path: string): { state: { failed: number; lockoutUntil: number } | null; corrupt: boolean } {
    let text: string;
    try {
      text = readFileSync(path, "utf-8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { state: null, corrupt: false };
      return { state: null, corrupt: true };
    }
    try {
      const raw = JSON.parse(text) as { failed?: unknown; lockoutUntil?: unknown };
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { state: null, corrupt: true };
      const failedOk = typeof raw.failed === "number" && Number.isFinite(raw.failed) && raw.failed >= 0;
      const lockoutOk = typeof raw.lockoutUntil === "number" && Number.isFinite(raw.lockoutUntil) && raw.lockoutUntil >= 0;
      if (!failedOk || !lockoutOk) return { state: null, corrupt: true };
      return { state: { failed: Math.floor(raw.failed as number), lockoutUntil: raw.lockoutUntil as number }, corrupt: false };
    } catch {
      return { state: null, corrupt: true };
    }
  }

  private readAttempts(): { failed: number; lockoutUntil: number } {
    const memory = vaultAttemptsMemory.get(this.path);
    let failed = memory?.failed ?? 0;
    let lockoutUntil = memory?.lockoutUntil ?? 0;
    let corrupt = false;
    for (const path of [this.attemptsPath(), this.attemptsMirrorPath()]) {
      const one = this.readOneAttempts(path);
      if (one.corrupt) corrupt = true;
      if (one.state) {
        failed = Math.max(failed, one.state.failed);
        lockoutUntil = Math.max(lockoutUntil, one.state.lockoutUntil);
      }
    }
    if (corrupt) {
      if (!vaultAttemptsCorruptWarned.has(this.path)) {
        vaultAttemptsCorruptWarned.add(this.path);
        console.error(`密码箱解锁限流账本已损坏，已按锁定处理（fail-closed）；修复或删除 ${this.attemptsPath()} 与 ${this.attemptsMirrorPath()} 后可恢复`);
      }
      return {
        failed: Math.max(failed, MAX_UNLOCK_ATTEMPTS),
        lockoutUntil: Math.max(lockoutUntil, this.clock() + UNLOCK_LOCKOUT_MAX_MS),
      };
    }
    return { failed, lockoutUntil };
  }

  private writeAttempts(state: { failed: number; lockoutUntil: number }): void {
    // 先记进程内记忆：落盘失败或文件被删，本进程内计数也不回零。
    vaultAttemptsMemory.set(this.path, { ...state });
    for (const path of [this.attemptsPath(), this.attemptsMirrorPath()]) {
      try {
        const tmp = `${path}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
        writeFileSync(tmp, JSON.stringify(state) + "\n", "utf-8");
        if (process.platform !== "win32") {
          try { chmodSync(tmp, 0o600); } catch { /* ignore */ }
        }
        renameSync(tmp, path);
      } catch { /* 单个账本写不进去还有镜像与进程内记忆；不影响解锁本身 */ }
    }
  }

  /** 锁死剩余毫秒（0 = 没锁死）。锁死期间解锁直接拒绝，不烧 CPU 重算 PBKDF2。 */
  lockoutRemainingMs(): number {
    const state = this.readAttempts();
    const remaining = state.lockoutUntil - this.clock();
    return remaining > 0 ? remaining : 0;
  }

  /**
   * 第 45 批：尝试前锁内预记一次失败（先记账再派生验证）。旧口径
   * 派生失败后才计数，并行猜测的每一路都读到同一个旧计数、一起
   * 稀释限流；现在计数在派生前就落盘，成功后再清零。锁死中直接
   * 返回 false 不计数、不派生。调用方须已持 vault 锁。
   */
  private preRecordAttemptLocked(): boolean {
    const now = this.clock();
    const state = this.readAttempts();
    if (state.lockoutUntil > now) return false;
    // 失败计数不清零（只在成功解锁时清）：锁死期过后再错，锁死时长翻倍。
    const failed = state.failed + 1;
    let lockoutUntil = state.lockoutUntil;
    if (failed >= MAX_UNLOCK_ATTEMPTS) {
      const backoff = Math.min(
        this.lockoutBaseMs * 2 ** (failed - MAX_UNLOCK_ATTEMPTS),
        UNLOCK_LOCKOUT_MAX_MS,
      );
      lockoutUntil = now + backoff;
    }
    this.writeAttempts({ failed, lockoutUntil });
    return true;
  }

  private clearFailedAttempts(): void {
    this.withVaultLock(() => this.clearFailedAttemptsLocked());
  }

  /** 调用方须已持 vault 锁。 */
  private clearFailedAttemptsLocked(): void {
    // 只在成功解锁/改密码后调用：主账本、镜像、进程内记忆一起清。
    vaultAttemptsMemory.delete(this.path);
    vaultAttemptsCorruptWarned.delete(this.path);
    for (const path of [this.attemptsPath(), this.attemptsMirrorPath()]) {
      try { rmSync(path, { force: true }); } catch { /* ignore */ }
    }
  }

  /** 旧密码箱（200k）成功解锁后自动升级到 600k：重算全部条目再保存。 */
  private upgradeIterations(password: string, _doc: VaultDoc): void {
    try {
      // 第 45 批：锁内重读现表再升级——并发 add 的新条目不被旧快照
      // 整表覆盖丢掉；别的进程已升级/改密码就跳过。派生在锁内做
      // （低频、约 0.6 秒，锁超时 10 秒够用）。
      this.withVaultLock(() => {
      const doc = this.load();
      if ((doc.iterations ?? PBKDF2_ITERATIONS_LEGACY) >= PBKDF2_ITERATIONS) return;
      const oldIterations = doc.iterations ?? PBKDF2_ITERATIONS_LEGACY;
      const oldSalt = Buffer.from(doc.salt, "hex");
      const oldKeys = deriveKeys(password, oldSalt, oldIterations);
      if (verifier(oldKeys.macKey) !== doc.verifier) return; // 并发改了密码：本次解锁的密钥已过期，不动现表
      const plaintexts: Record<string, Buffer> = {};
      for (const [name, entry] of Object.entries(doc.entries)) {
        plaintexts[name] = decryptEntry(oldKeys.encKey, oldKeys.macKey, entry);
      }
      const newSalt = randomBytes(SALT_LEN);
      const newKeys = deriveKeys(password, newSalt, PBKDF2_ITERATIONS);
      doc.salt = newSalt.toString("hex");
      doc.verifier = verifier(newKeys.macKey);
      doc.iterations = PBKDF2_ITERATIONS;
      doc.entries = {};
      for (const [name, plain] of Object.entries(plaintexts)) {
        doc.entries[name] = encryptEntry(newKeys.encKey, newKeys.macKey, plain);
      }
      this.save(doc);
      this.encKey = newKeys.encKey;
      this.macKey = newKeys.macKey;
      });
    } catch (err: unknown) {
      // 升级失败不影响本次解锁：旧密码箱照常用，下次解锁再试一次。
      console.error(`密码箱升级到 ${PBKDF2_ITERATIONS} 次 PBKDF2 失败（下次解锁再试）：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private load(): VaultDoc {
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf-8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new VaultError("密码箱不存在，请先运行 `python3 -m nyra.vault init`");
      }
      throw new VaultError("密码箱文件已损坏，无法读取");
    }
    let doc: unknown;
    try {
      doc = JSON.parse(raw);
    } catch {
      throw new VaultError("密码箱文件已损坏，无法读取");
    }
    if (!doc || typeof doc !== "object" || (doc as VaultDoc).version !== VAULT_VERSION) {
      throw new VaultError("密码箱版本不受支持或文件已损坏");
    }
    const d = doc as VaultDoc;
    for (const field of ["salt", "verifier", "entries"] as const) {
      if (!(field in d)) throw new VaultError("密码箱文件已损坏：缺少字段");
    }
    if (!d.entries || typeof d.entries !== "object") {
      throw new VaultError("密码箱文件已损坏：entries 不是对象");
    }
    if (d.iterations !== undefined &&
      (!Number.isInteger(d.iterations) || d.iterations < PBKDF2_ITERATIONS_MIN || d.iterations > PBKDF2_ITERATIONS_MAX)) {
      throw new VaultError("密码箱文件已损坏：iterations 超出合法区间");
    }
    return d;
  }

  private save(doc: VaultDoc, exclusive = false): void {
    const parent = dirname(this.path);
    mkdirSync(parent, { recursive: true });
    if (process.platform !== "win32") {
      try { chmodSync(parent, 0o700); } catch { /* ignore */ }
    }
    const tmp = join(parent, `.${"vault.json"}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
    try {
      // Python 版：json.dump(indent=2, sort_keys=True) + "\n"。
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(doc).sort()) sorted[k] = (doc as unknown as Record<string, unknown>)[k];
      // entries 内部也按 key 排序（与 Python sort_keys 递归一致）。
      const entriesSorted: Record<string, VaultEntry> = {};
      for (const k of Object.keys(doc.entries).sort()) entriesSorted[k] = doc.entries[k]!;
      sorted.entries = entriesSorted;
      writeFileSync(tmp, JSON.stringify(sorted, null, 2) + "\n", "utf-8");
      if (process.platform !== "win32") {
        try { chmodSync(tmp, 0o600); } catch { /* ignore */ }
      }
      if (exclusive) {
        // 第 45 批：init 排他落盘——link 原子创建，目标已存在就
        // EEXIST，绝不 rename 覆盖并发刚建好的密码箱。
        try {
          linkSync(tmp, this.path);
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
            throw new VaultError(`密码箱已存在：${this.path}`);
          }
          throw err;
        }
      } else {
        renameSync(tmp, this.path);
      }
    } finally {
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
    if (process.platform !== "win32") {
      try { chmodSync(this.path, 0o600); } catch { /* ignore */ }
    }
  }

  init(password: string): void {
    if (!password || password.length < MIN_MASTER_PASSWORD_LENGTH) {
      throw new VaultError(`主密码至少 ${MIN_MASTER_PASSWORD_LENGTH} 位`);
    }
    const salt = randomBytes(SALT_LEN);
    const { encKey, macKey } = deriveKeys(password, salt, PBKDF2_ITERATIONS);
    const doc: VaultDoc = { version: VAULT_VERSION, salt: salt.toString("hex"), verifier: verifier(macKey), iterations: PBKDF2_ITERATIONS, entries: {} };
    // 第 45 批：锁内查存在 + link 排他落盘，并发 init 只有一个成功。
    this.withVaultLock(() => {
      if (existsSync(this.path)) throw new VaultError(`密码箱已存在：${this.path}`);
      this.save(doc, true);
      // 新箱不继承旧箱残留的限流计数（旧 vault.json 已被删时账本可能还在）。
      this.clearFailedAttemptsLocked();
    });
    this.encKey = encKey;
    this.macKey = macKey;
    this.cacheFingerprint = vaultCacheFingerprint(this.path, doc.salt, PBKDF2_ITERATIONS, doc.verifier, password);
    seedVaultKeyCache(this.cacheFingerprint, this.path, encKey, macKey, salt, this.clock());
  }

  /** 密码错误返回 false（不留密钥）；结构损坏抛 VaultError。 */
  unlock(password: string): boolean {
    if (!password || !existsSync(this.path)) return false;
    // 锁死期间直接拒绝，不烧 CPU 重算 PBKDF2（审查报告第 2 项）。
    if (this.lockoutRemainingMs() > 0) return false;
    const doc = this.load();
    let salt: Buffer;
    try {
      salt = Buffer.from(doc.salt, "hex");
    } catch {
      throw new VaultError("密码箱文件已损坏：salt 无效");
    }
    const iterations = doc.iterations ?? PBKDF2_ITERATIONS_LEGACY;
    // 同进程短缓存命中：指纹绑文件/salt/iterations/verifier/主密码，
    // 任一变了都不命中；命中仍验 verifier，不靠指纹本身放行。
    const fingerprint = vaultCacheFingerprint(this.path, doc.salt, iterations, doc.verifier, password);
    const cached = vaultKeyCache.get(fingerprint);
    if (cached && cached.expiresAt > this.clock()) {
      const expected = Buffer.from(doc.verifier, "hex");
      const actual = Buffer.from(verifier(cached.macKey), "hex");
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        // 缓存命中验证是同步 HMAC、无派生窗口：锁内查锁死+清零即可，
        // 不必预记（错密码永远走不到缓存命中）。
        return this.withVaultLock(() => {
          if (this.lockoutRemainingMs() > 0) return false;
          this.clearFailedAttemptsLocked();
          this.encKey = Buffer.from(cached.encKey);
          this.macKey = Buffer.from(cached.macKey);
          this.cacheFingerprint = fingerprint;
          return true;
        });
      }
      vaultKeyCache.delete(fingerprint);
    } else if (cached) {
      vaultKeyCache.delete(fingerprint);
    }
    // 第 45 批：派生前锁内预记失败——并行猜测每一路都先落计数，
    // 不再一起读旧计数稀释限流；成功后清零，失败已记账不重复记。
    if (!this.withVaultLock(() => this.preRecordAttemptLocked())) return false;
    const { encKey, macKey } = deriveKeys(password, salt, iterations);
    const expected = Buffer.from(doc.verifier, "hex");
    const actual = Buffer.from(verifier(macKey), "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      this.encKey = this.macKey = null;
      return false;
    }
    this.clearFailedAttempts();
    this.encKey = encKey;
    this.macKey = macKey;
    this.cacheFingerprint = fingerprint;
    // 旧密码箱（200k）后台自动升级到 600k，用户无感（审查报告第 1 项）；
    // 待升级的旧箱不进缓存，升级完下次解锁按 600k 派生再缓存。
    if (iterations < PBKDF2_ITERATIONS) this.upgradeIterations(password, doc);
    else seedVaultKeyCache(fingerprint, this.path, encKey, macKey, salt, this.clock());
    return true;
  }

  lock(): void {
    // 显式上锁同时失效同进程缓存：同路径全部缓存条目一起清（不只
    // 本实例指纹那条——别的实例/旧密码的条目留着等于没锁干净），
    // 下次解锁必须重新派生。
    evictVaultKeyCacheForPath(this.path);
    this.cacheFingerprint = null;
    this.encKey = this.macKey = null;
  }

  add(name: string, secret: string, overwrite = false): void {
    this.requireUnlocked();
    if (!NAME_PATTERN.test(name)) {
      throw new VaultError(`名字不合法：${name}（只允许字母、数字、_ . -）`);
    }
    // 第 45 批：锁内重读-改-写，并发 add/remove 不互相覆盖；
    // verifier 对不上说明并发改过密码，本进程密钥已过期，拒绝写坏现表。
    this.withVaultLock(() => {
      const doc = this.load();
      if (verifier(this.macKey!) !== doc.verifier) {
        throw new VaultError("密码箱已被其他进程修改（主密码已变更），请重新解锁后再试");
      }
      if (name in doc.entries && !overwrite) {
        throw new VaultError(`已存在：${name}（覆盖请用 overwrite=True）`);
      }
      doc.entries[name] = encryptEntry(this.encKey!, this.macKey!, Buffer.from(secret, "utf-8"));
      this.save(doc);
    });
  }

  get(name: string): string | null {
    this.requireUnlocked();
    const doc = this.load();
    const entry = doc.entries[name];
    if (!entry) return null;
    return decryptEntry(this.encKey!, this.macKey!, entry).toString("utf-8");
  }

  remove(name: string): void {
    this.requireUnlocked();
    this.withVaultLock(() => {
      const doc = this.load();
      if (verifier(this.macKey!) !== doc.verifier) {
        throw new VaultError("密码箱已被其他进程修改（主密码已变更），请重新解锁后再试");
      }
      if (!(name in doc.entries)) throw new VaultError(`没有这条：${name}`);
      delete doc.entries[name];
      this.save(doc);
    });
  }

  /** 只列名字（明文存储），无需解锁，绝不暴露密钥值。 */
  listNames(): string[] {
    if (!existsSync(this.path)) {
      throw new VaultError("密码箱不存在，请先运行 `python3 -m nyra.vault init`");
    }
    return Object.keys(this.load().entries).sort();
  }

  changePassword(oldPassword: string, newPassword: string): void {
    if (!newPassword || newPassword.length < MIN_MASTER_PASSWORD_LENGTH) {
      throw new VaultError(`新主密码至少 ${MIN_MASTER_PASSWORD_LENGTH} 位`);
    }
    // 第 43 批：改密码同样验旧口令，不能绕过解锁限流在线猜旧口令。
    if (this.lockoutRemainingMs() > 0) {
      throw new VaultError("密码箱已锁定（解锁失败次数过多或限流账本损坏），请稍后再试");
    }
    const doc = this.load();
    let oldSalt: Buffer;
    try {
      oldSalt = Buffer.from(doc.salt, "hex");
    } catch {
      throw new VaultError("密码箱文件已损坏：salt 无效");
    }
    const oldIterations = doc.iterations ?? PBKDF2_ITERATIONS_LEGACY;
    // 第 45 批：与 unlock 同口径，派生前锁内预记失败防并行猜旧口令。
    if (!this.withVaultLock(() => this.preRecordAttemptLocked())) {
      throw new VaultError("密码箱已锁定（解锁失败次数过多或限流账本损坏），请稍后再试");
    }
    const oldKeys = deriveKeys(oldPassword, oldSalt, oldIterations);
    const expected = Buffer.from(doc.verifier, "hex");
    const actual = Buffer.from(verifier(oldKeys.macKey), "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new VaultError("旧主密码错误");
    }
    const newSalt = randomBytes(SALT_LEN);
    const newKeys = deriveKeys(newPassword, newSalt, PBKDF2_ITERATIONS);
    // 锁内重读现表再换钥：并发 add 的条目不丢；现表 verifier 已变
    // （并发改过密码）就拒绝，不拿旧口令覆盖新密码箱。
    this.withVaultLock(() => {
      const fresh = this.load();
      if (verifier(oldKeys.macKey) !== fresh.verifier) {
        throw new VaultError("密码箱已被其他进程修改（主密码已变更），请重新解锁后再试");
      }
      const plaintexts: Record<string, Buffer> = {};
      for (const [name, entry] of Object.entries(fresh.entries)) {
        plaintexts[name] = decryptEntry(oldKeys.encKey, oldKeys.macKey, entry);
      }
      fresh.salt = newSalt.toString("hex");
      fresh.verifier = verifier(newKeys.macKey);
      fresh.iterations = PBKDF2_ITERATIONS;
      fresh.entries = {};
      for (const [name, plain] of Object.entries(plaintexts)) {
        fresh.entries[name] = encryptEntry(newKeys.encKey, newKeys.macKey, plain);
      }
      this.save(fresh);
      this.clearFailedAttemptsLocked();
      doc.salt = fresh.salt;
      doc.verifier = fresh.verifier;
    });
    this.encKey = newKeys.encKey;
    this.macKey = newKeys.macKey;
    evictVaultKeyCacheForPath(this.path);
    this.cacheFingerprint = vaultCacheFingerprint(this.path, doc.salt, PBKDF2_ITERATIONS, doc.verifier, newPassword);
    seedVaultKeyCache(this.cacheFingerprint, this.path, newKeys.encKey, newKeys.macKey, newSalt, this.clock());
  }
}

/**
 * 静默读一条凭据：无 vault 文件、无 NYRA_VAULT_PASSWORD、密码错误、
 * 条目缺失、文件损坏时一律返回 null，绝不抛错（config 回退用）。
 */
export function getCredential(name: string, home?: string): string | null {
  return getCredentials([name], home)[0] ?? null;
}

/**
 * 静默批量读凭据：一次解锁读多条（PBKDF2 600k 次派生约 0.3 秒，逐条读
 * 等于每条重算一遍）。口径与 getCredential 一致：无 vault 文件、无
 * NYRA_VAULT_PASSWORD、密码错误、条目缺失、文件损坏时对应位置返回
 * null，绝不抛错（config 回退用）。
 */
export function getCredentials(names: string[], home?: string): (string | null)[] {
  const password = process.env.NYRA_VAULT_PASSWORD;
  if (!password) return names.map(() => null);
  const path = vaultPath(home ?? process.env.NYRA_HOME ?? "");
  if (!existsSync(path)) return names.map(() => null);
  try {
    const vault = new Vault(path);
    if (!vault.unlock(password)) return names.map(() => null);
    return names.map((name) => {
      try {
        return vault.get(name);
      } catch {
        return null;
      }
    });
  } catch {
    return names.map(() => null);
  }
}

export function vaultUsage(): string {
  return (
    "用法：nyra vault <命令> [参数]\n\n命令：\n  init             创建密码箱\n  add NAME         存一条密钥\n  get NAME         显示一条密钥\n  list             只列出名字，不显示密钥\n  remove NAME      删除一条\n  change-password  改主密码\n"
  );
}
