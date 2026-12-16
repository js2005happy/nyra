// src/resourceLimits.ts — 资源上限统一口径（第 54 批资源耗尽审计）。
//
// 此前上限散在各模块常量里、机主想放宽只能改代码；无界处则靠
// 「结果最后会截断」自我安慰——截断发生在累积之后，累积本身
// （shell 输出、账本文件、缓存表）才是耗尽面。本模块收三件事：
// ① 上限数值可由机主用 NYRA_LIMIT_<名> 环境变量放宽/收紧
//    （全串解析、钳区间，写坏回默认——第 46 批数值纪律）；
// ② CappedText：流式累积封顶，超限丢弃后续并计数，不静默；
// ③ 审计账本分段轮转：达阈值 rename 成归档段 + 清单哈希链，
//    只分段不删行（第 44 批口径：审计缺行=不完整，删段是
//    机主显式决策，不由轮转顺手做）。
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
import {
  access as accessAsync, appendFile as appendFileAsync, readFile as readFileAsync,
  readdir as readdirAsync, rename as renameAsync, stat as statAsync,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * 机主可调上限：NYRA_LIMIT_<name> 全串整数解析，钳 [min,max]；
 * 未设/写坏/越界回默认（越界钳到边界）。上限是防耗尽的闸，
 * 不是安全边界——机主放宽是自己的选择，远端内容改不了环境变量。
 */
export function limitFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[`NYRA_LIMIT_${name}`];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^-?\d+$/.test(raw.trim())) return fallback;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * opt-in 上限（第 57 批 sessions 口径统一到这里）：NYRA_LIMIT_<name>
 * 未设/空白/写坏一律 null（不启用、默认不删），设了才钳 [min,max]。
 * 用户历史类保留（sessions/video/tidy applied/tasks）共用此语义。
 */
export function optInLimitFromEnv(name: string, min: number, max: number): number | null {
  const raw = process.env[`NYRA_LIMIT_${name}`];
  if (raw === undefined || raw.trim() === "" || !/^-?\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return null;
  return Math.min(max, Math.max(min, value));
}

/**
 * 固定窗口速率闸（第 55 批连接与速率闸）：窗口内最多 limit 次，
 * 窗口从第一次取用起算、到期整窗重置（不做滑动窗口——闸的目的是
 * 界定洪泛量级，不是精确配额）。时钟注入：tryAcquire(nowMs)，
 * 生产传 Date.now()，测试传假时钟，不断墙钟。
 */
export class FixedWindowLimiter {
  private windowStartMs: number | null = null;
  private used = 0;
  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}
  /** 窗口内还有名额就占一个返回 true；满了返回 false（不占）。 */
  tryAcquire(nowMs: number): boolean {
    if (this.windowStartMs === null || nowMs - this.windowStartMs >= this.windowMs) {
      this.windowStartMs = nowMs;
      this.used = 0;
    }
    if (this.used >= this.limit) return false;
    this.used += 1;
    return true;
  }
  /** 本窗口已用次数（窗口已过期时为 0）。 */
  count(nowMs: number): number {
    if (this.windowStartMs === null || nowMs - this.windowStartMs >= this.windowMs) return 0;
    return this.used;
  }
  /** 距窗口重置还剩多少毫秒（未开窗/已过期为 0）；给 Retry-After 用。 */
  retryAfterMs(nowMs: number): number {
    if (this.windowStartMs === null) return 0;
    return Math.max(0, this.windowStartMs + this.windowMs - nowMs);
  }
}

/**
 * 按键（IP 等）分桶的固定窗口闸：每键一个 FixedWindowLimiter。
 * 键表本身封顶——洪泛换 IP 能把表撑爆，超 maxKeys 时先清过期桶，
 * 还超就按插入序淘汰最旧（被淘汰的键下次来重新开窗，量级仍受闸管）。
 */
export class KeyedFixedWindowLimiter {
  private buckets = new Map<string, FixedWindowLimiter>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 4096,
  ) {}
  tryAcquire(key: string, nowMs: number): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) {
        for (const [k, b] of this.buckets) {
          if (b.count(nowMs) === 0) this.buckets.delete(k);
        }
        while (this.buckets.size >= this.maxKeys) {
          const oldest = this.buckets.keys().next().value;
          if (oldest === undefined) break;
          this.buckets.delete(oldest);
        }
      }
      bucket = new FixedWindowLimiter(this.limit, this.windowMs);
      this.buckets.set(key, bucket);
    }
    return bucket.tryAcquire(nowMs);
  }
}

/**
 * 流式文本累积封顶：保留前 maxChars 字符，超限部分丢弃并计数。
 * 工具结果进上下文前本就截到 8000 字（tools.truncate），累积阶段
 * 封顶不改变可见语义，只把内存从「命令跑多久涨多久」界定住。
 * 丢弃必须可见：note() 给出省略量，调用方拼进结果。
 */
export class CappedText {
  private kept = "";
  omittedChars = 0;
  totalChars = 0;
  constructor(private readonly maxChars: number) {}
  push(text: string): void {
    if (!text) return;
    this.totalChars += text.length;
    const room = this.maxChars - this.kept.length;
    if (room <= 0) {
      this.omittedChars += text.length;
      return;
    }
    if (text.length <= room) {
      this.kept += text;
    } else {
      this.kept += text.slice(0, room);
      this.omittedChars += text.length - room;
    }
  }
  text(): string {
    return this.kept;
  }
  /** 有省略时的一行说明（无省略返回空串）。 */
  note(): string {
    return this.omittedChars > 0
      ? `……（输出累积已达上限 ${this.maxChars} 字符，后续 ${this.omittedChars} 字符已丢弃；需要完整输出请重定向到文件再分段读）`
      : "";
  }
}

/** shell/子进程单流累积上限（字符）：默认 1Mi，机主可调。 */
export function shellOutputCapChars(): number {
  return limitFromEnv("SHELL_OUTPUT_CHARS", 1024 * 1024, 16 * 1024, 64 * 1024 * 1024);
}

/**
 * inbox 未读上限（条，第 59 批）：默认 1000，与 read 保留量
 * （NYRA_LIMIT_INBOX_READ_KEEP 默认 1000）同量级；钳 [10, 1e7]，
 * 下限钳 10 与 read keep 同口径，防误设 0/1 把收件箱堵死。
 * 超限处置在 tasks.ts appendInbox：不删旧 unread、不静默丢新
 * 条目——明示拒绝（返回值 + stderr）并在账本内留 overflow
 * 审计行保原条目信息。
 */
export function inboxUnreadMax(): number {
  return limitFromEnv("INBOX_UNREAD_MAX", 1000, 10, 10_000_000);
}

/**
 * 锁屏审批卡 pending 存活上限（ms，第 59 批）：默认 15 分钟，
 * 与 Hub 审批 TTL（NYRA_LIMIT_HUB_APPROVAL_TTL_MS）同口径；
 * 钳 [1000, 7 天] 同 Hub。过期标 expired、不得批准，处置在
 * approval.ts。
 */
export function approvalCardTtlMs(): number {
  return limitFromEnv("APPROVAL_CARD_TTL_MS", 15 * 60 * 1000, 1000, 7 * 24 * 60 * 60 * 1000);
}

/** 审计账本单段上限（字节）：默认 8MiB，机主可调。 */
export function ledgerSegmentMaxBytes(): number {
  return limitFromEnv("LEDGER_SEGMENT_BYTES", 8 * 1024 * 1024, 64 * 1024, 1024 * 1024 * 1024);
}

export interface LedgerSegmentInfo {
  segment: string;
  bytes: number;
  sha256: string;
  rotatedAt: string;
  prevManifestSha256: string | null;
}

function segmentSeq(name: string, base: string): number | null {
  // 归档段命名：<base>.<seq>（seq 从 1 起、零填充 6 位保字典序）。
  if (!name.startsWith(`${base}.`)) return null;
  const rest = name.slice(base.length + 1);
  if (!/^\d{6}$/.test(rest)) return null;
  return Number(rest);
}

/** 列出账本的归档段（按段号升序）与当前段路径。 */
export function ledgerSegmentPaths(path: string): { archived: string[]; current: string } {
  const dir = dirname(path);
  const base = basename(path);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    names = [];
  }
  const archived = names
    .map((n) => ({ n, seq: segmentSeq(n, base) }))
    .filter((x): x is { n: string; seq: number } => x.seq !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => join(dir, x.n));
  return { archived, current: path };
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * 账本达阈值则分段：当前段 rename 为 <path>.<seq> 归档，
 * 清单 <path>.manifest.jsonl 追加一行（段名/字节/段哈希/上一行
 * 清单哈希），形成可校验的哈希链。只分段、永不删段；删段是
 * 机主显式动作（删后清单仍记着段哈希，缺段可查）。
 * 返回是否发生了轮转。失败抛错由调用方按审计写失败口径处理
 * （warnAuditWriteFailure），不静默吞。
 * 并发：多进程同账本时 rename 竞争由 seq 探测+rename 原子性
 * 兜底——输家 rename 目标已存在时改用下一 seq 重试一次；
 * 轮转瞬间另一进程的 append 可能落进归档段尾（行不丢、顺序
 * 以段内为准，清单哈希在 rename 后计算故仍对得上）。
 */
export function rotateLedgerIfNeeded(path: string, maxBytes = ledgerSegmentMaxBytes()): boolean {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return false;
  }
  if (size < maxBytes) return false;
  const dir = dirname(path);
  const base = basename(path);
  const { archived } = ledgerSegmentPaths(path);
  let seq = archived.length === 0 ? 1 : (segmentSeq(basename(archived[archived.length - 1]!), base) ?? archived.length) + 1;
  let segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  // 目标已被别的进程抢先占用（existsSync 后 rename 会覆盖 POSIX）：
  // 探测到空位再 rename，窗口内仍可能撞——撞上就顺延一位。
  for (let attempt = 0; attempt < 8 && existsSync(segmentPath); attempt++) {
    seq += 1;
    segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  }
  if (existsSync(segmentPath)) return false;
  renameSync(path, segmentPath);
  const manifestPath = `${path}.manifest.jsonl`;
  let prevManifestSha256: string | null = null;
  try {
    const prev = readFileSync(manifestPath, "utf-8").trimEnd().split("\n").filter(Boolean);
    const last = prev[prev.length - 1];
    if (last) prevManifestSha256 = createHash("sha256").update(last).digest("hex");
  } catch { /* 首段无清单 */ }
  const info: LedgerSegmentInfo = {
    segment: basename(segmentPath),
    bytes: statSync(segmentPath).size,
    sha256: sha256File(segmentPath),
    rotatedAt: new Date().toISOString(),
    prevManifestSha256,
  };
  appendFileSync(manifestPath, JSON.stringify(info) + "\n", { mode: 0o600 });
  return true;
}

/**
 * 审计账本追加一行：追加前查段大小、达阈值先分段再写新段。
 * 调用方保留自己的 fsync 合并/权限收紧/失败警告口径；本函数
 * 只管轮转+追加，失败抛错不吞。stat 每次一行是可接受成本
 * （审计行本就伴随消息/回合级工作）。
 */
export function appendLedgerLine(path: string, line: string): void {
  rotateLedgerIfNeeded(path);
  appendFileSync(path, line.endsWith("\n") ? line : line + "\n", { encoding: "utf-8", mode: 0o600 });
}

async function ledgerSegmentPathsAsync(path: string): Promise<{ archived: string[]; current: string }> {
  const dir = dirname(path);
  const base = basename(path);
  let names: string[] = [];
  try {
    names = await readdirAsync(dir);
  } catch {
    names = [];
  }
  const archived = names
    .map((n) => ({ n, seq: segmentSeq(n, base) }))
    .filter((x): x is { n: string; seq: number } => x.seq !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => join(dir, x.n));
  return { archived, current: path };
}

async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await accessAsync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * rotateLedgerIfNeeded 的 async 等价（第 89 批）：阈值/seq 探测/清单
 * 哈希链口径逐字同同步版，IO 走 fs/promises 不阻塞事件循环。
 */
export async function rotateLedgerIfNeededAsync(path: string, maxBytes = ledgerSegmentMaxBytes()): Promise<boolean> {
  let size: number;
  try {
    size = (await statAsync(path)).size;
  } catch {
    return false;
  }
  if (size < maxBytes) return false;
  const dir = dirname(path);
  const base = basename(path);
  const { archived } = await ledgerSegmentPathsAsync(path);
  let seq = archived.length === 0 ? 1 : (segmentSeq(basename(archived[archived.length - 1]!), base) ?? archived.length) + 1;
  let segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  for (let attempt = 0; attempt < 8 && (await pathExistsAsync(segmentPath)); attempt++) {
    seq += 1;
    segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  }
  if (await pathExistsAsync(segmentPath)) return false;
  await renameAsync(path, segmentPath);
  const manifestPath = `${path}.manifest.jsonl`;
  let prevManifestSha256: string | null = null;
  try {
    const prev = (await readFileAsync(manifestPath, "utf-8")).trimEnd().split("\n").filter(Boolean);
    const last = prev[prev.length - 1];
    if (last) prevManifestSha256 = createHash("sha256").update(last).digest("hex");
  } catch { /* 首段无清单 */ }
  const info: LedgerSegmentInfo = {
    segment: basename(segmentPath),
    bytes: (await statAsync(segmentPath)).size,
    sha256: createHash("sha256").update(await readFileAsync(segmentPath)).digest("hex"),
    rotatedAt: new Date().toISOString(),
    prevManifestSha256,
  };
  await appendFileAsync(manifestPath, JSON.stringify(info) + "\n", { mode: 0o600 });
  return true;
}

/** appendLedgerLine 的 async 等价（第 89 批）：轮转+追加口径同同步版。 */
export async function appendLedgerLineAsync(path: string, line: string): Promise<void> {
  await rotateLedgerIfNeededAsync(path);
  await appendFileAsync(path, line.endsWith("\n") ? line : line + "\n", { encoding: "utf-8", mode: 0o600 });
}

/**
 * 读账本全部行（归档段按序 + 当前段）。给必须看全历史的读者
 * （用量记账、审计导出）用；只看近期的读者继续只读当前段。
 * 缺段不静默：清单里记了但文件不在的段计入 missingSegments，
 * 调用方按「不完整」口径上报（第 44 批）。
 */
export function readLedgerAllLines(path: string): { lines: string[]; missingSegments: string[] } {
  const { archived, current } = ledgerSegmentPaths(path);
  const lines: string[] = [];
  for (const seg of [...archived, current]) {
    try {
      const text = readFileSync(seg, "utf-8");
      for (const line of text.split("\n")) if (line.trim()) lines.push(line);
    } catch { /* 当前段不存在=空账；归档段缺失由清单核对报 */ }
  }
  const missingSegments: string[] = [];
  try {
    const manifest = readFileSync(`${path}.manifest.jsonl`, "utf-8");
    const present = new Set(archived.map((p) => basename(p)));
    for (const line of manifest.split("\n")) {
      if (!line.trim()) continue;
      try {
        const info = JSON.parse(line) as LedgerSegmentInfo;
        if (info.segment && !present.has(info.segment)) missingSegments.push(info.segment);
      } catch { /* 清单坏行：完整性核对另行报，这里不猜 */ }
    }
  } catch { /* 无清单=从未轮转 */ }
  return { lines, missingSegments };
}

/**
 * corrupt 备份清扫（第 54 批）：损坏账本每次被读就复制一份
 * `<file>.corrupt-<时间戳>`，长驻进程轮询一个坏文件能快速填盘，
 * 且备份永不清理。启动时扫 home 顶层：同一源文件只留最新
 * keepPerFile 份（默认 3，机主可调 NYRA_LIMIT_CORRUPT_BACKUPS），
 * 更旧的删除。只扫顶层（账本都在 home 根），不递归、不碰子目录。
 * 返回删除数；失败静默（清扫不拦启动）。
 */
export function pruneCorruptBackups(homeDir: string, keepPerFile = limitFromEnv("CORRUPT_BACKUPS", 3, 1, 1000)): number {
  let removed = 0;
  try {
    const groups = new Map<string, { name: string; mtimeMs: number }[]>();
    for (const name of readdirSync(homeDir)) {
      const idx = name.indexOf(".corrupt-");
      if (idx <= 0) continue;
      const base = name.slice(0, idx);
      let mtimeMs = 0;
      try { mtimeMs = statSync(join(homeDir, name)).mtimeMs; } catch { continue; }
      const list = groups.get(base) ?? [];
      list.push({ name, mtimeMs });
      groups.set(base, list);
    }
    for (const list of groups.values()) {
      if (list.length <= keepPerFile) continue;
      list.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const old of list.slice(keepPerFile)) {
        try { rmSync(join(homeDir, old.name), { force: true }); removed += 1; } catch { /* 单个删失败不拦 */ }
      }
    }
  } catch { /* home 不存在等：清扫不拦启动 */ }
  return removed;
}

/**
 * 磁盘剩余空间（第 57 批）：statfs 的 bavail×bsize（普通用户可用量，
 * 不含 root 保留块）。读不到（路径不存在/平台不支持）返回 null——
 * 读不到就不拦，绝不因探活失败误伤正常写。60 秒缓存：水位检查挂在
 * 每次可选大落盘前，不必每次 syscall；缓存按 home 分键、上限防涨。
 * freeBytes 注入参供测试（传了就原样返回、不查盘不走缓存）。
 */
const DISK_FREE_CACHE = new Map<string, { atMs: number; freeBytes: number | null; totalBytes: number | null }>();

function diskStat(home: string): { freeBytes: number | null; totalBytes: number | null } {
  const nowMs = Date.now();
  const hit = DISK_FREE_CACHE.get(home);
  if (hit && nowMs - hit.atMs < 60_000) return hit;
  let freeBytes: number | null = null;
  let totalBytes: number | null = null;
  try {
    const st = statfsSync(home);
    const free = Number(st.bavail) * Number(st.bsize);
    const total = Number(st.blocks) * Number(st.bsize);
    freeBytes = Number.isFinite(free) && free >= 0 ? free : null;
    totalBytes = Number.isFinite(total) && total > 0 ? total : null;
  } catch { /* 读不到双 null */ }
  if (DISK_FREE_CACHE.size >= 64) DISK_FREE_CACHE.clear();
  const entry = { atMs: nowMs, freeBytes, totalBytes };
  DISK_FREE_CACHE.set(home, entry);
  return entry;
}

export function diskFreeBytes(home: string, freeBytes?: number | null): number | null {
  if (freeBytes !== undefined) return freeBytes;
  return diskStat(home).freeBytes;
}

/** 仅测试用：清磁盘剩余缓存（env 注入测试间互不串）。 */
export function clearDiskFreeCacheForTests(): void { DISK_FREE_CACHE.clear(); }

export interface DiskWatermark {
  ok: boolean;
  freeBytes: number | null;
  minBytes: number;
  /** 不 ok 时的用户可见说明：剩余量 + 调法。ok 时为 null。 */
  problem: string | null;
}

/**
 * 磁盘水位（第 57 批）：剩余低于 NYRA_LIMIT_DISK_FREE_MIN_MB
 * （默认 512MiB，钳 [0,1000000]，0=禁用）即不 ok。只 gate 可选
 * 大落盘（voice mp3、video 帧、影子快照），绝不 gate 会话/记忆/
 * 审计写——那些写不进去是数据丢失，水位拦下只会更糟；启动时
 * 低于水位只警告。剩余读不到（null）视为 ok，不误拦。
 * 默认值另钳整盘 10%：512MiB 在小盘/tmpfs 上可能 ≥ 整盘容量，
 * 不钳就是永远拒绝；机主显式设 env 则按设置值精确执行、不钳。
 */
export function checkDiskWatermark(home: string, freeBytes?: number | null): DiskWatermark {
  const raw = process.env["NYRA_LIMIT_DISK_FREE_MIN_MB"];
  const explicit = raw !== undefined && /^-?\d+$/.test(raw.trim());
  let minMb = limitFromEnv("DISK_FREE_MIN_MB", 512, 0, 1_000_000);
  const free = diskFreeBytes(home, freeBytes);
  if (!explicit && freeBytes === undefined) {
    const total = diskStat(home).totalBytes;
    if (total !== null) minMb = Math.min(minMb, Math.floor(total / 10 / (1024 * 1024)));
  }
  const minBytes = minMb * 1024 * 1024;
  if (minMb === 0 || free === null || free >= minBytes) {
    return { ok: true, freeBytes: free, minBytes, problem: null };
  }
  const freeMb = Math.floor(free / (1024 * 1024));
  return {
    ok: false, freeBytes: free, minBytes,
    problem: `磁盘剩余空间不足：只剩约 ${freeMb} MiB，低于水位 ${minMb} MiB，已拒绝这次可选落盘（会话/记忆/审计写不受影响）。清理磁盘，或调低/禁用水位：NYRA_LIMIT_DISK_FREE_MIN_MB=<MiB 数，0 为禁用>`,
  };
}

/**
 * 通用旧文件清扫（第 57 批）：dir 内 match 命中的普通文件按 mtime
 * 新→旧留最新 keep 个，更旧的删。安全口径：lstat 非软链才碰
 * （软链目标不在清扫范围）、只删普通文件不递归、protectRecentMs
 * （默认 1 小时）内的文件永不删（可能正在写/刚写完）、protectNames
 * 点名保护（如刚写的那份）、单删失败不拦其余。返回删除数；
 * 目录不存在返回 0。nowMs 注入供测试造龄，不断墙钟。
 */
export function pruneOldestFiles(
  dir: string,
  opts: {
    keep: number;
    match: (name: string) => boolean;
    protectRecentMs?: number;
    protectNames?: ReadonlySet<string> | readonly string[];
    nowMs?: number;
  },
): number {
  const protectRecentMs = opts.protectRecentMs ?? 60 * 60 * 1000;
  const protectNames = new Set(opts.protectNames ?? []);
  const nowMs = opts.nowMs ?? Date.now();
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  const files: { name: string; mtimeMs: number }[] = [];
  for (const name of names) {
    if (!opts.match(name)) continue;
    try {
      const st = lstatSync(join(dir, name));
      if (st.isSymbolicLink() || !st.isFile()) continue;
      files.push({ name, mtimeMs: st.mtimeMs });
    } catch { /* 读不到就跳过，不猜 */ }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1));
  let removed = 0;
  for (const old of files.slice(Math.max(0, opts.keep))) {
    if (protectNames.has(old.name)) continue;
    if (nowMs - old.mtimeMs < protectRecentMs) continue;
    try { rmSync(join(dir, old.name), { force: true }); removed += 1; } catch { /* 单删失败不拦 */ }
  }
  return removed;
}

/**
 * voice mp3 清扫（第 57 批）：~/.nyra/voice 下 speak-*.mp3 与
 * call-*.mp3 合计留最新 NYRA_LIMIT_VOICE_FILES 份（默认 200，
 * 钳 [10,100000]）。三处写 mp3 后调用，protectName 是刚写的那份
 * （1 小时保护之外再点名，mtime 造假/时钟回拨也不误删）。
 * 只匹配这两类命名，目录里别的文件一律不碰。
 */
export function pruneVoiceFiles(home: string, protectName?: string): number {
  return pruneOldestFiles(join(home, "voice"), {
    keep: limitFromEnv("VOICE_FILES", 200, 10, 100_000),
    match: (name) => /^(?:speak|call)-.*\.mp3$/.test(name),
    protectNames: protectName ? [protectName] : [],
  });
}

/**
 * JSON 形状预检（第 56 批）：迭代式查深度与节点数，计数即 bail。
 * JSON.parse 本身对深嵌套不爆栈（V8 迭代），爆的是下游递归校验/
 * 渲染/序列化——预检必须在任何递归之前。显式栈受节点闸约束，
 * 本身不会无界。返回问题描述，null=通过。
 */
export function jsonShapeProblem(value: unknown, maxDepth: number, maxNodes: number): string | null {
  let nodes = 0;
  const stack: { v: unknown; depth: number }[] = [{ v: value, depth: 1 }];
  while (stack.length > 0) {
    const { v, depth } = stack.pop()!;
    nodes += 1;
    if (nodes > maxNodes) return `节点数超过上限 ${maxNodes}`;
    if (depth > maxDepth) return `嵌套深度超过上限 ${maxDepth}`;
    if (Array.isArray(v)) {
      for (const item of v) stack.push({ v: item, depth: depth + 1 });
    } else if (v !== null && typeof v === "object") {
      for (const item of Object.values(v)) stack.push({ v: item, depth: depth + 1 });
    }
  }
  return null;
}

/**
 * 正则复杂度启发式检查（第 56 批）：长度闸挡不住回溯——
 * `(a+)+$` 只有 7 字、27 字输入就已指数。拒绝三类高危形态：
 * 反向引用、量词组内含量词（嵌套量词）、量词组内含交替且
 * 分支可重叠的粗判（组内有 | 又被量词修饰）。启发式会误伤
 * 个别合法 pattern，报错明示、机主可改写（拆组/去量词）。
 * 返回问题描述，null=通过。这不是完备的 ReDoS 判定，
 * 配合匹配输入上限一起用。
 */
export function regexPatternProblem(pattern: string): string | null {
  if (/\\[1-9]/.test(pattern)) return "正则含反向引用（回溯风险），请改写";
  // 扫描组栈：记录每组内是否出现量词/交替；组关闭后紧跟量词且
  // 组内有量词或交替 → 嵌套量词高危。
  const stack: { quantifier: boolean; alternation: boolean }[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") { i += 1; continue; }
    if (inClass) { if (c === "]") inClass = false; continue; }
    if (c === "[") { inClass = true; continue; }
    if (c === "(") { stack.push({ quantifier: false, alternation: false }); continue; }
    if (c === ")") {
      const group = stack.pop();
      const next = pattern[i + 1];
      if (group && (next === "+" || next === "*" || next === "{") && (group.quantifier || group.alternation)) {
        return "正则含嵌套量词组（灾难性回溯风险，如 (a+)+），请改写";
      }
      // 组本身被量词修饰时，父组视为含量词。
      if (stack.length > 0 && (next === "+" || next === "*" || next === "{" || next === "?")) {
        stack[stack.length - 1]!.quantifier = true;
      }
      continue;
    }
    if (stack.length > 0) {
      if (c === "+" || c === "*" || c === "{") stack[stack.length - 1]!.quantifier = true;
      if (c === "|") stack[stack.length - 1]!.alternation = true;
    }
  }
  return null;
}
