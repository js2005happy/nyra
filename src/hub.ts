//src/hub.ts — 跨设备 Hub v1（nanoMuse 第 1 件 + Mika P13/P8/P9/P14）。Hub 是一台设备的中继，不是一台服务器：每台设备只跟中继保持一条出站连接，中继只负责把帧路由到对端，不看任务内容。本批只做核心侧的数据结构与本地账本——设备注册、task 信封、审批回原设备、@设备名指派、Remote control 开关、设备租约、回起始 App、定时任务回原会话的回执。真正的跨设备传输（WebSocket 中继）不在本批，任务先记进本地账本，等传输层接通后再发；CLI 里的 `nyra hub task` 会明说这一点。
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import { readFile as readFileAsync, writeFile as writeFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { recordStandaloneEvent } from "./runs.ts";
import { atomicWriteFileSync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { assertNotSymlink } from "./pathGuard.ts";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { withFileLock } from "./fileLock.ts";
import { limitFromEnv } from "./resourceLimits.ts";

//---------------------------------------------------------------- 设备注册

export type HubDeviceKind = "phone" | "computer" | "browser" | "other";

export interface HubDevice {
  id: string;
  /** 人看的名字，如“家里电脑”“我的 vivo”。@设备名 指派按名字匹配。 */
  name: string;
  kind: HubDeviceKind;
  online: boolean;
  /** 能力，如 ["screen", "notify", "approve"]；设备自己上报。 */
  capabilities: string[];
  /**
   * Remote control 开关：关了的设备只回 `info`（查状态、读已有的东西），
   * 不执行任何动作（nanoMuse Remote control）。
   */
  remoteControl: boolean;
  lastSeen: string | null;
  registeredAt: string;
  /**
   * 第 51 批：hello 凭证的 SHA-256 哈希（hex）。注册表只存哈希，
   * 明文 token 只在注册时返回一次、并写进本机 hub-credentials.json
   * （0600，本机以该设备身份连中继时用）。旧注册条目没有这个字段：
   * 中继绑回环时兼容放行并警告，绑非回环时拒绝（fail-closed），
   * 须在本机重新 register 拿 token 后再连。
   */
  tokenHash?: string;
}

/**
 * registerHubDevice 的返回值：设备条目 + 本次生成的明文 token。
 * token 只活在这次返回里（CLI 打印一次），不进注册表——
 * writeHubDevices 会剥掉误带进来的 token 字段，防明文落盘。
 */
export type RegisteredHubDevice = HubDevice & { token: string };

const HUB_DEVICES_FILE = "hub-devices.json";
const HUB_CREDENTIALS_FILE = "hub-credentials.json";
const HUB_TASKS_FILE = "hub-tasks.jsonl";
const HUB_APPROVALS_FILE = "hub-approvals.jsonl";
const HUB_LEASES_FILE = "hub-leases.json";

/** Hub 任务上限：15 分钟（nanoMuse task 的 15 分钟上限）。 */
export const HUB_TASK_TIMEOUT_MS = 15 * 60 * 1000;
/** 审批卡等待上限：115 秒（Poki 审批卡等待）。 */
export const APPROVAL_CARD_WAIT_MS = 115 * 1000;
/** 中继请求超时：180 秒（Poki relay request timeout）。 */
/** 设备租约上限：15 分钟，与任务上限一致。 */
export const HUB_LEASE_TTL_MS = 15 * 60 * 1000;
/** 审批 pending 存活上限：15 分钟（第 58 批，NYRA_LIMIT_HUB_APPROVAL_TTL_MS 可调）。 */
export const HUB_APPROVAL_TTL_MS = 15 * 60 * 1000;
/** resultSummary 落账上限（第 58 批）：与帧 summary 的 20000 字上限对齐。 */
export const HUB_RESULT_SUMMARY_MAX_CHARS = 20000;

//---------------------------------------------------------------- 非终态积压上限（第 58 批）此前 queued/running 任务与 pending 审批没有准入闸：对端（或本地循环）洪泛就能把账本撑到无界，且过期条目永远占着非终态名额。本批口径：- 准入单点在 createHubTask / requestHubApproval，持 hub 锁内  先过期收尾、再计数、再追加（锁内只做读+追加，事件记录在锁外，  防 recordStandaloneEvent 反过来碰账本造成死锁/长持锁）；- 幂等命中（同 turn+目标 / 同 taskId / 同 approvalId）先于计数，  不占名额；- 超限抛 HubBacklogLimitError，绝不淘汰已有条目——入站路径由  hubTransport 走已有 nack/拒绝路径，本地调用方拿到类型化错误；- 上限可用 NYRA_LIMIT_HUB_* 环境变量调（limitFromEnv 钳区间，  写坏回默认），每次准入现读，改 env 不用重启会话。

export type HubBacklogScope = "global" | "target" | "source" | "origin" | "task";

/** 积压超限的类型化错误：文案带当前计数、上限与可调的 env 名。 */
export class HubBacklogLimitError extends Error {
  readonly kind: "task" | "approval";
  readonly scope: HubBacklogScope;
  readonly limit: number;
  readonly current: number;
  readonly envName: string;
  constructor(kind: "task" | "approval", scope: HubBacklogScope, limit: number, current: number, envName: string, label: string) {
    super(`Hub ${kind === "task" ? "任务" : "审批"}积压已满：${label}已有 ${current} 条非终态，上限 ${limit}（${envName} 可调），这次不收，已有条目不淘汰`);
    this.name = "HubBacklogLimitError";
    this.kind = kind;
    this.scope = scope;
    this.limit = limit;
    this.current = current;
    this.envName = envName;
  }
}

export interface HubBacklogLimits {
  tasksGlobal: number;
  tasksPerTarget: number;
  tasksPerSource: number;
  approvalsGlobal: number;
  approvalsPerOrigin: number;
  approvalsPerTask: number;
  approvalTtlMs: number;
}

/** 当前生效的积压上限（现读 env；默认值见各行）。 */
export function hubBacklogLimits(): HubBacklogLimits {
  return {
    tasksGlobal: limitFromEnv("HUB_TASKS", 256, 1, 100000),
    tasksPerTarget: limitFromEnv("HUB_TASKS_PER_TARGET", 8, 1, 10000),
    tasksPerSource: limitFromEnv("HUB_TASKS_PER_SOURCE", 32, 1, 10000),
    approvalsGlobal: limitFromEnv("HUB_APPROVALS", 128, 1, 100000),
    approvalsPerOrigin: limitFromEnv("HUB_APPROVALS_PER_ORIGIN", 32, 1, 10000),
    approvalsPerTask: limitFromEnv("HUB_APPROVALS_PER_TASK", 8, 1, 10000),
    approvalTtlMs: limitFromEnv("HUB_APPROVAL_TTL_MS", HUB_APPROVAL_TTL_MS, 1000, 7 * 24 * 60 * 60 * 1000),
  };
}

/** 任务来源键：跨设备来的记发送方名字，本地建的记会话（单来源上限按它数）。 */
function hubTaskSourceKey(t: { fromDevice: string | null; conversationId: string }): string {
  return t.fromDevice ?? `conv:${t.conversationId}`;
}

function hubDir(home: string): string {
  return join(home, ".nyra");
}

function ensureHubDir(home: string): void {
  mkdirSync(hubDir(home), { recursive: true, mode: 0o700 });
}

function readJsonFile<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  const fp = fileFingerprintSync(path);
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch (err) {
    //第 42 批：设备/租约账本损坏不能当空账——回空后下一次 register/acquire 整表回写，注册表与租约全丢。备份副本后抛错（原文件保留）。
    try {
      const dest = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
      if (copyCorruptIfUnchangedSync(path, dest, fp)) chmodSync(dest, 0o600);
    } catch { /* 备份失败不掩盖原错 */ }
    throw new Error(`Hub 账本损坏（${path}）：${err instanceof Error ? err.message : String(err)}`);
  }
}

function writeJsonFile0600(path: string, value: unknown): void {
  //第 48 批：可预测 tmp+"w" 跟随预埋软链；改 wx+随机 tmp。
  atomicWriteFileSync(path, JSON.stringify(value, null, 2) + "\n", { durability: "coalesced" });
}

function appendJsonl0600(path: string, value: unknown): void {
  //第 42 批：追加失败直接抛。旧口径 fallback 用 writeFileSync 截断整本账只写这一行——磁盘满时 tasks/approvals 整本被抹、调用方还以为成功。
  assertNotSymlink(path, path); // 第 48 批：追加不跟随预埋软链
  appendFileSync(path, JSON.stringify(value) + "\n", { mode: 0o600 });
  void scheduleCoalescedFsyncAsync(path);
}

/** 第 40 批：Hub 账本压缩阈值与保留量（见 compactHubLedgers）。 */
export const HUB_LEDGER_COMPACT_BYTES = 4 * 1024 * 1024;
export const HUB_LEDGER_KEEP_TERMINAL = 1000;

function compactJsonlLedger<T extends { status: string }>(
  path: string,
  idOf: (rec: T) => string,
  isTerminal: (rec: T) => boolean,
  keepTerminal: number,
): boolean {
  let raw: string;
  try {
    if (statSync(path).size < HUB_LEDGER_COMPACT_BYTES) return false;
    raw = readFileSync(path, "utf-8");
  } catch {
    return false;
  }
  const lines = raw.split("\n").filter((l) => l.trim());
  const latest = new Map<string, T>();
  for (const line of lines) {
    try {
      const rec = JSON.parse(line) as T;
      const id = idOf(rec);
      if (typeof id === "string" && id) {
        latest.delete(id);
        latest.set(id, rec);
      }
    } catch { /* 坏行压缩时丢弃：读路径本来就跳过它们 */ }
  }
  const records = [...latest.values()];
  const terminal = records.filter(isTerminal);
  const keep = new Set<string>();
  for (const rec of records) if (!isTerminal(rec)) keep.add(idOf(rec));
  for (const rec of terminal.slice(-keepTerminal)) keep.add(idOf(rec));
  const kept = records.filter((rec) => keep.has(idOf(rec)));
  if (kept.length >= lines.length) return false;
  const tmp = `${path}.compact-${process.pid}-${randomUUID().slice(0, 8)}`;
  writeFileSync(tmp, kept.map((rec) => JSON.stringify(rec)).join("\n") + "\n", { mode: 0o600, flag: "wx" });
  //压缩期间别的进程追加的行不能丢：快照之后长出来的尾巴原样接回。（尾巴读完到 rename 之间的毫秒级窗口仍有竞态，与既有 update 的读-改-追加竞态同级；追加方每次都按路径现开文件，rename 后自然进新文件。）
  try {
    const now = readFileSync(path, "utf-8");
    if (now.length > raw.length && now.startsWith(raw)) {
      appendFileSync(tmp, now.slice(raw.length), { mode: 0o600 });
    }
  } catch { /* 原文件被删/换掉就按快照压缩 */ }
  renameRetrySync(tmp, path);
  void scheduleCoalescedFsyncAsync(path);
  return true;
}

/**
 * 第 40 批：Hub 任务/审批账本压缩。账本 append-only、每条状态变化追加
 * 一整行，传输层每秒全量读+去重——不压缩就是磁盘与每秒 CPU 一起无界
 * 增长。文件超过 4MB 时重写：非终态全留，终态只留最新 1000 条。
 * 被丢掉的是旧终态记录的查询能力（hub task 查旧任务查不到），
 * 事件账本里的 hub_* 事件不受影响。返回是否真的压缩了任一账本。
 */
export function compactHubLedgers(home: string, keepTerminal = HUB_LEDGER_KEEP_TERMINAL): boolean {
  const dir = hubDir(home);
  const tasks = compactJsonlLedger<HubTask>(
    join(dir, HUB_TASKS_FILE),
    (t) => t.taskId,
    (t) => t.status !== "queued" && t.status !== "running",
    keepTerminal,
  );
  const approvals = compactJsonlLedger<HubApproval>(
    join(dir, HUB_APPROVALS_FILE),
    (a) => a.approvalId,
    (a) => a.status !== "pending",
    keepTerminal,
  );
  return tasks || approvals;
}

/** 审批的过期时刻（ms）：新账本读 expiresAt，旧 pending 没有该字段时按 createdAt+TTL 推导。 */
export function hubApprovalExpiresAtMs(approval: HubApproval): number {
  const declared = approval.expiresAt ? Date.parse(approval.expiresAt) : Number.NaN;
  if (Number.isFinite(declared)) return declared;
  const created = Date.parse(approval.createdAt);
  const base = Number.isFinite(created) ? created : 0;
  return base + hubBacklogLimits().approvalTtlMs;
}

/** pending 审批是否已过 TTL（终态不算过期，终态不可迁出）。 */
export function isHubApprovalExpired(approval: HubApproval, now = Date.now()): boolean {
  return approval.status === "pending" && now >= hubApprovalExpiresAtMs(approval);
}

interface HubSweepOutcome {
  tasksTimedOut: HubTask[];
  approvalsExpired: HubApproval[];
  /** 收尾后的最新任务/审批列表（准入计数直接用，不用重读账本）。 */
  tasks: HubTask[];
  approvals: HubApproval[];
}

/**
 * 锁内过期收尾（调用方须已持 hub 锁）：过 deadline 的 queued/running
 * 追加 timeout 终态行，过 TTL 的 pending 审批追加 expired 终态行。
 * 只追加、不改旧行；已终态的不动（终态不丢、不可迁出）。
 */
function sweepHubBacklogLocked(
  home: string,
  now: number,
  which: { tasks: boolean; approvals: boolean },
): HubSweepOutcome {
  const tasksTimedOut: HubTask[] = [];
  const approvalsExpired: HubApproval[] = [];
  let tasks: HubTask[] = [];
  let approvals: HubApproval[] = [];
  if (which.tasks) {
    tasks = readHubTasks(home).map((t) => {
      if ((t.status === "queued" || t.status === "running") && isHubTaskExpired(t, now)) {
        const next: HubTask = {
          ...t,
          status: "timeout",
          resultSummary: (t.resultSummary ?? "超过 15 分钟上限，已超时收尾").slice(0, HUB_RESULT_SUMMARY_MAX_CHARS),
        };
        appendHubTask(home, next);
        tasksTimedOut.push(next);
        return next;
      }
      return t;
    });
  }
  if (which.approvals) {
    approvals = readHubApprovals(home).map((a) => {
      if (isHubApprovalExpired(a, now)) {
        const next: HubApproval = { ...a, status: "expired", decidedAt: new Date(now).toISOString() };
        ensureHubDir(home);
        appendJsonl0600(join(hubDir(home), HUB_APPROVALS_FILE), next);
        approvalsExpired.push(next);
        return next;
      }
      return a;
    });
  }
  return { tasksTimedOut, approvalsExpired, tasks, approvals };
}

/**
 * 过期收尾（第 58 批）：把过期 queued/running 任务追加 timeout 行、
 * 过期 pending 审批追加 expired 行，释放非终态名额。HubSession tick
 * 节流调用；准入路径在锁内也会先收尾同类账本再计数。返回收尾计数。
 * 事件在锁外记（hub_task_finished 只记 id/状态/设备，与 finish 同口径）。
 */
export function sweepHubBacklog(home: string, now = Date.now()): { tasksTimedOut: number; approvalsExpired: number } {
  ensureHubDir(home);
  const outcome = withFileLock(hubDir(home), "hub", () =>
    sweepHubBacklogLocked(home, now, { tasks: true, approvals: true }), { label: "Hub 账本" });
  for (const t of outcome.tasksTimedOut) {
    recordStandaloneEvent(home, "hub_task_finished", {
      task_id: t.taskId, status: t.status, device_id: t.targetDevice,
    });
  }
  return { tasksTimedOut: outcome.tasksTimedOut.length, approvalsExpired: outcome.approvalsExpired.length };
}

/** 设备注册表解码核（第 94 批抽出，sync/async 共用）：剥明文 token。 */
function decodeHubDevices(devices: Array<HubDevice & { token?: unknown }>): HubDevice[] {
  //注册表只该有哈希：万一旧文件/误写带了明文 token，读出来就剥掉，不让明文在进程间继续流传（下一次回写时文件里也不会再有）。
  for (const d of devices) delete d.token;
  return devices;
}

export function readHubDevices(home: string): HubDevice[] {
  return decodeHubDevices(readJsonFile<Array<HubDevice & { token?: unknown }>>(join(hubDir(home), HUB_DEVICES_FILE), []));
}

/** readHubDevices 的 async 等价（第 94 批）：不存在回空；损坏备份副本后
 * 抛错（原文件保留），文案与同步版逐字一致。 */
export async function readHubDevicesAsync(home: string): Promise<HubDevice[]> {
  const path = join(hubDir(home), HUB_DEVICES_FILE);
  let raw: Buffer;
  try {
    raw = await readFileAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    //与同步版同口径：读失败也按账本损坏抛（备份读不到就跳过备份）。
    throw new Error(`Hub 账本损坏（${path}）：${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return decodeHubDevices(JSON.parse(raw.toString("utf-8")) as Array<HubDevice & { token?: unknown }>);
  } catch (err) {
    try {
      await writeFileAsync(`${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, raw, { mode: 0o600 });
    } catch { /* 备份失败不掩盖原错 */ }
    throw new Error(`Hub 账本损坏（${path}）：${err instanceof Error ? err.message : String(err)}`);
  }
}

export function writeHubDevices(home: string, devices: HubDevice[]): void {
  ensureHubDir(home);
  const clean = devices.map((d) => {
    const copy = { ...d } as HubDevice & { token?: unknown };
    delete copy.token;
    return copy;
  });
  writeJsonFile0600(join(hubDir(home), HUB_DEVICES_FILE), clean);
}

//---------------------------------------------------------------- 设备凭证凭证设计（第 51 批）：每台设备一个 token（32 字节随机，base64url）。中继所在机器的注册表只存 token 的 SHA-256 哈希；设备连中继时在hello 帧里带明文，中继哈希后恒定时间比对。明文的落点只有两处：  1. 注册时返回给 CLI 打印一次——用户把这串抄到设备那台机器上；  2. 注册所在 home 的 hub-credentials.json（0600）——本机以该设备     身份连中继时自动读（同机中继+会话的常见形态不用抄）。设备那台机器上：connect 先读环境变量 NYRA_HUB_TOKEN，没有再读本机 hub-credentials.json 里同名条目。注意在中继机器上替对端设备register 时，对端 token 明文也会进中继机器的凭证文件（0600）——抄给对端后可手动删掉该条目，注册表里只剩哈希不影响校验。重新 register 同名设备 = 轮换 token：旧 token 立即失效，CLI 打印新的，须重新抄给设备。token 遗失没有找回路径，靠重新 register。

/** token 的 SHA-256 哈希（hex，注册表里存的形态）。 */
export function hubTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf-8").digest("hex");
}

/** 恒定时间校验 hello 带来的 token 与注册表哈希；哈希形态不对直接否。 */
export function verifyHubToken(tokenHash: string, presented: string | undefined): boolean {
  if (!presented) return false;
  const expected = Buffer.from(tokenHash, "hex");
  const actual = Buffer.from(hubTokenHash(presented), "hex");
  if (expected.length !== actual.length || expected.length === 0) return false;
  return timingSafeEqual(expected, actual);
}

interface HubCredentialsFile {
  schema_version: 1;
  tokens: Record<string, string>;
}

function readHubCredentials(home: string): HubCredentialsFile {
  try {
    const path = join(hubDir(home), HUB_CREDENTIALS_FILE);
    if (!existsSync(path)) return { schema_version: 1, tokens: {} };
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<HubCredentialsFile>;
    if (parsed.schema_version !== 1 || !parsed.tokens || typeof parsed.tokens !== "object") {
      return { schema_version: 1, tokens: {} };
    }
    return { schema_version: 1, tokens: parsed.tokens };
  } catch {
    return { schema_version: 1, tokens: {} };
  }
}

/** 把一台设备的明文 token 写进本机凭证文件（0600）；同名覆盖（轮换）。 */
export function writeHubCredentialToken(home: string, deviceName: string, token: string): void {
  ensureHubDir(home);
  const creds = readHubCredentials(home);
  creds.tokens[deviceName] = token;
  writeJsonFile0600(join(hubDir(home), HUB_CREDENTIALS_FILE), creds);
}

/** 读本机凭证文件里某台设备的 token；没有/损坏返回 null（不编造）。 */
export function readHubCredentialToken(home: string, deviceName: string): string | null {
  const token = readHubCredentials(home).tokens[deviceName];
  return typeof token === "string" && token.length > 0 ? token : null;
}

/**
 * 注册一台设备；同名设备只更新，不重复建（名字是 @设备名 指派的键）。
 * 第 51 批：每次注册都生成新 token（32 字节随机）——注册表只存哈希，
 * 明文写进本机凭证文件并随返回值给 CLI 打印一次。同名重新注册即
 * 轮换：旧 token 立即失效，须把新 token 重新抄给设备（见凭证设计）。
 * 新设备 Remote control 默认关（旧条目不变，须显式打开才接远程任务）。
 */
export function registerHubDevice(home: string, input: {
  name: string;
  kind?: HubDeviceKind;
  capabilities?: string[];
  remoteControl?: boolean;
}): RegisteredHubDevice {
  const name = input.name.trim();
  if (!name) throw new Error("设备名不能为空");
  const devices = readHubDevices(home);
  const now = new Date().toISOString();
  const token = randomBytes(32).toString("base64url");
  const existing = devices.find((d) => d.name === name);
  if (existing) {
    existing.kind = input.kind ?? existing.kind;
    existing.capabilities = input.capabilities ?? existing.capabilities;
    if (input.remoteControl !== undefined) existing.remoteControl = input.remoteControl;
    existing.tokenHash = hubTokenHash(token);
    existing.lastSeen = now;
    writeHubDevices(home, devices);
    writeHubCredentialToken(home, name, token);
    return { ...existing, token };
  }
  const device: HubDevice = {
    id: randomUUID(),
    name,
    kind: input.kind ?? "other",
    online: false,
    capabilities: input.capabilities ?? [],
    remoteControl: input.remoteControl ?? false,
    lastSeen: now,
    registeredAt: now,
    tokenHash: hubTokenHash(token),
  };
  devices.push(device);
  writeHubDevices(home, devices);
  writeHubCredentialToken(home, name, token);
  recordStandaloneEvent(home, "hub_device_registered", { device_id: device.id, kind: device.kind });
  return { ...device, token };
}

export function findHubDeviceByName(home: string, name: string): HubDevice | null {
  return readHubDevices(home).find((d) => d.name === name.trim()) ?? null;
}

export function setDeviceRemoteControl(home: string, deviceId: string, on: boolean): HubDevice | null {
  const devices = readHubDevices(home);
  const d = devices.find((x) => x.id === deviceId);
  if (!d) return null;
  d.remoteControl = on;
  writeHubDevices(home, devices);
  return d;
}

export function markDeviceSeen(home: string, deviceId: string): HubDevice | null {
  const devices = readHubDevices(home);
  const d = devices.find((x) => x.id === deviceId);
  if (!d) return null;
  d.online = true;
  d.lastSeen = new Date().toISOString();
  writeHubDevices(home, devices);
  return d;
}

/** 第 10 批：对端断开连接时把在线状态翻回离线（lastSeen 保留最后一次心跳）。 */
export function markDeviceOffline(home: string, deviceId: string): HubDevice | null {
  const devices = readHubDevices(home);
  const d = devices.find((x) => x.id === deviceId);
  if (!d) return null;
  d.online = false;
  writeHubDevices(home, devices);
  return d;
}

/** Remote control 关了的设备：只回 `info`，不执行动作。 */
export function deviceInfoOnly(device: HubDevice): boolean {
  return !device.remoteControl;
}

//---------------------------------------------------------------- @设备名 指派

/** 从文本开头或任意位置解析 `@设备名`；返回设备名（不含 @），没有返回 null。 */
export function parseDeviceMention(text: string): string | null {
  const m = /@([^\s@]+)/.exec(text || "");
  return m ? m[1] ?? null : null;
}

/** 按 @设备名 找目标设备；找不到返回 null（不猜、不默认发给别人）。 */
export function resolveMentionedDevice(home: string, text: string): HubDevice | null {
  const name = parseDeviceMention(text);
  if (!name) return null;
  return findHubDeviceByName(home, name);
}

//---------------------------------------------------------------- task 信封

export type HubTaskStatus = "queued" | "running" | "done" | "failed" | "timeout" | "stopped" | "busy";

export interface HubTask {
  taskId: string;
  /** 任务属于哪个会话（nanoMuse task 的 conversation）。 */
  conversationId: string;
  /** 回合 id；幂等键的一部分。 */
  turnId: string;
  /** 目标设备 id。 */
  targetDevice: string;
  /** 任务内容（纯文本，不带凭证）。 */
  text: string;
  /** 任务开始时设备所在的 App；做完回起始 App 用（P14）。 */
  startApp: string | null;
  /** 第 10 批：任务从哪台设备发来的（传输层收到后填发送方的名字）；本地建的任务为 null。 */
  fromDevice: string | null;
  createdAt: string;
  /** 创建时间 + 15 分钟；过了就 timeout（nanoMuse task 的 15 分钟上限）。 */
  deadlineAt: string;
  status: HubTaskStatus;
  resultSummary: string | null;
  /** 做完后设备该回到的 App（= startApp）。 */
  returnTo: string | null;
}

export function readHubTasks(home: string): HubTask[] {
  const path = join(hubDir(home), HUB_TASKS_FILE);
  if (!existsSync(path)) return [];
  //账本是 append-only：同一 taskId 有多条记录时，后一条覆盖前一条，读出来的是每条任务的最新状态。
  const latest = new Map<string, HubTask>();
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const task = JSON.parse(t) as HubTask;
      latest.set(task.taskId, task);
    } catch {
      continue;
    }
  }
  return [...latest.values()];
}

function appendHubTask(home: string, task: HubTask): void {
  ensureHubDir(home);
  appendJsonl0600(join(hubDir(home), HUB_TASKS_FILE), task);
}

/**
 * 建一个 hub 任务。幂等：同一个 turn_id + 同一个目标设备（或同一个
 * taskId），第二次调用返回第一次建的那条，不重复派发
 * （nanoMuse task 的 idempotency），也不占积压名额。
 *
 * 第 58 批准入闸（单点、持 hub 锁）：锁内先把过期任务收尾成
 * timeout，再数非终态——全局 ≤256（NYRA_LIMIT_HUB_TASKS）、
 * 单目标 ≤8、单来源 ≤32，超限抛 HubBacklogLimitError 且不淘汰
 * 已有条目。锁内只做读+追加；created/rejected 事件在锁外记。
 * 此前 create 未持锁，与 finish/stop 的锁内 CAS 并发时能把终态
 * 盖回 queued，本批一并收进同一把锁。
 */
export function createHubTask(home: string, input: {
  conversationId: string;
  turnId: string;
  targetDevice: string;
  text: string;
  startApp?: string | null;
  now?: number;
  /**
   * 第 58 批：deadline 起算时刻（入站任务传本机接收时刻，createdAt
   * 仍记钳制后的发送方时间，见 hubTransport 入站钳制）；不传与 now 同。
   * 过期收尾/计数也以它为准（本机时钟），不信发送方时钟。
   */
  deadlineBaseAt?: number;
  /** 第 10 批：跨设备透传时沿用发送方的 taskId（两端账本对得上）。 */
  taskId?: string;
  /** 第 10 批：任务从哪台设备发来的（传输层收到后填）。 */
  fromDevice?: string | null;
}): HubTask {
  const now = input.now ?? Date.now();
  const effectiveNow = input.deadlineBaseAt ?? now;
  ensureHubDir(home);
  const outcome = withFileLock(hubDir(home), "hub", ():
    | { task: HubTask; created: boolean }
    | { rejected: HubBacklogLimitError } => {
    const swept = sweepHubBacklogLocked(home, effectiveNow, { tasks: true, approvals: false });
    const existing = swept.tasks.find(
      (t) => (t.turnId === input.turnId && t.targetDevice === input.targetDevice) ||
        (input.taskId !== undefined && t.taskId === input.taskId),
    );
    if (existing) return { task: existing, created: false };
    const limits = hubBacklogLimits();
    const nonTerminal = swept.tasks.filter((t) => t.status === "queued" || t.status === "running");
    if (nonTerminal.length >= limits.tasksGlobal) {
      return { rejected: new HubBacklogLimitError("task", "global", limits.tasksGlobal, nonTerminal.length, "NYRA_LIMIT_HUB_TASKS", "全局") };
    }
    const perTarget = nonTerminal.filter((t) => t.targetDevice === input.targetDevice).length;
    if (perTarget >= limits.tasksPerTarget) {
      return { rejected: new HubBacklogLimitError("task", "target", limits.tasksPerTarget, perTarget, "NYRA_LIMIT_HUB_TASKS_PER_TARGET", "该目标设备") };
    }
    const sourceKey = hubTaskSourceKey({ fromDevice: input.fromDevice ?? null, conversationId: input.conversationId });
    const perSource = nonTerminal.filter((t) => hubTaskSourceKey(t) === sourceKey).length;
    if (perSource >= limits.tasksPerSource) {
      return { rejected: new HubBacklogLimitError("task", "source", limits.tasksPerSource, perSource, "NYRA_LIMIT_HUB_TASKS_PER_SOURCE", "该来源") };
    }
    const task: HubTask = {
      taskId: input.taskId ?? randomUUID(),
      conversationId: input.conversationId,
      turnId: input.turnId,
      targetDevice: input.targetDevice,
      text: input.text,
      startApp: input.startApp ?? null,
      fromDevice: input.fromDevice ?? null,
      createdAt: new Date(now).toISOString(),
      deadlineAt: new Date(effectiveNow + HUB_TASK_TIMEOUT_MS).toISOString(),
      status: "queued",
      resultSummary: null,
      returnTo: null,
    };
    appendHubTask(home, task);
    return { task, created: true };
  }, { label: "Hub 账本" });
  if ("rejected" in outcome) {
    //只记计数/原因，不记任务正文。
    recordStandaloneEvent(home, "hub_task_rejected", {
      scope: outcome.rejected.scope,
      limit: outcome.rejected.limit,
      current: outcome.rejected.current,
      device_id: input.targetDevice,
    });
    throw outcome.rejected;
  }
  if (outcome.created) {
    recordStandaloneEvent(home, "hub_task_created", {
      task_id: outcome.task.taskId,
      conversation_id: outcome.task.conversationId,
      turn_id: outcome.task.turnId,
      device_id: outcome.task.targetDevice,
    });
  }
  return outcome.task;
}

/** 任务是否已过 15 分钟上限。 */
export function isHubTaskExpired(task: HubTask, now = Date.now()): boolean {
  return now > new Date(task.deadlineAt).getTime();
}

/** 目标设备是否正忙（已有一条 queued/running 的任务）：忙就报 busy，不排队抢。 */
export function isDeviceBusy(home: string, deviceId: string): boolean {
  return readHubTasks(home).some(
    (t) => t.targetDevice === deviceId && (t.status === "queued" || t.status === "running"),
  );
}

/** Hub 任务终态：进了终态不可迁出（第 45 批）。 */
const HUB_TASK_TERMINAL: ReadonlySet<HubTaskStatus> = new Set(["done", "failed", "timeout", "stopped", "busy"]);

export function isHubTaskTerminal(status: HubTaskStatus): boolean {
  return HUB_TASK_TERMINAL.has(status);
}

/**
 * 锁内更新（调用方须已持 hub 锁）：终态任务原样返回 changed=false，
 * 不追加新行——并发 stop/finish 只有一个先到者落终态，后到者不能
 * 把 stopped 盖成 done（或反之）。
 */
function updateHubTaskLocked(home: string, taskId: string, patch: Partial<HubTask>): { task: HubTask; changed: boolean } | null {
  const tasks = readHubTasks(home);
  const t = tasks.find((x) => x.taskId === taskId);
  if (!t) return null;
  if (isHubTaskTerminal(t.status)) return { task: t, changed: false };
  //第 58 批：resultSummary 落账截 20000 字（finish/stop/回传结果都经这里，与帧 summary 上限对齐，不让一条摘要撑大账本）。
  if (typeof patch.resultSummary === "string" && patch.resultSummary.length > HUB_RESULT_SUMMARY_MAX_CHARS) {
    patch = { ...patch, resultSummary: patch.resultSummary.slice(0, HUB_RESULT_SUMMARY_MAX_CHARS) };
  }
  Object.assign(t, patch);
  //账本是 append-only：更新写一条新记录，读时后一条覆盖前一条。
  appendHubTask(home, t);
  return { task: t, changed: true };
}

export function updateHubTask(home: string, taskId: string, patch: Partial<HubTask>): HubTask | null {
  return withFileLock(hubDir(home), "hub", () => updateHubTaskLocked(home, taskId, patch)?.task ?? null, { label: "Hub 账本" });
}

/** 任务做完：状态置 done，return_to = 开始时的 App（设备做完回起始 App）。 */
export function finishHubTask(home: string, taskId: string, resultSummary: string, now = Date.now()): HubTask | null {
  const outcome = withFileLock(hubDir(home), "hub", () => {
    const task = readHubTasks(home).find((t) => t.taskId === taskId);
    if (!task) return null;
    return updateHubTaskLocked(home, taskId, {
      status: isHubTaskExpired(task, now) ? "timeout" : "done",
      resultSummary,
      returnTo: task.startApp,
    });
  }, { label: "Hub 账本" });
  if (outcome?.changed) {
    recordStandaloneEvent(home, "hub_task_finished", {
      task_id: outcome.task.taskId,
      status: outcome.task.status,
      device_id: outcome.task.targetDevice,
    });
  }
  return outcome?.task ?? null;
}

export function stopHubTask(home: string, taskId: string, reason?: string): HubTask | null {
  const outcome = withFileLock(hubDir(home), "hub", () =>
    updateHubTaskLocked(home, taskId, {
      status: "stopped",
      resultSummary: reason ?? "用户叫停",
    }), { label: "Hub 账本" });
  if (outcome?.changed) {
    recordStandaloneEvent(home, "hub_task_finished", {
      task_id: outcome.task.taskId,
      status: outcome.task.status,
      device_id: outcome.task.targetDevice,
    });
  }
  return outcome?.task ?? null;
}

/**
 * 第 10 批：对端回传的结果直接落到本地账本（不重新算 done/timeout；
 * 发送方只认对端报的状态）。找不到任务返回 null；已终态的任务不重复改。
 */
export function applyHubTaskResult(
  home: string,
  taskId: string,
  status: "done" | "failed" | "stopped" | "timeout",
  resultSummary: string,
): HubTask | null {
  const outcome = withFileLock(hubDir(home), "hub", () => {
    const task = readHubTasks(home).find((t) => t.taskId === taskId);
    if (!task) return null;
    return updateHubTaskLocked(home, taskId, {
      status,
      resultSummary,
      returnTo: status === "done" ? task.startApp : task.returnTo,
    });
  }, { label: "Hub 账本" });
  if (outcome?.changed) {
    recordStandaloneEvent(home, "hub_task_finished", {
      task_id: outcome.task.taskId,
      status: outcome.task.status,
      device_id: outcome.task.targetDevice,
    });
  }
  return outcome?.task ?? null;
}

//---------------------------------------------------------------- 审批回原设备

export type HubApprovalStatus = "pending" | "approved" | "denied" | "expired";

export interface HubApproval {
  approvalId: string;
  taskId: string;
  conversationId: string;
  /** 提问的那台设备——决定要回到这台设备上（nanoMuse 审批回原设备）。
   * 本地建的是设备 id；传输层收到的记发送方的名字（路由按名字，见 hubTransport.ts）。 */
  originDevice: string;
  tool: string;
  summary: string;
  target: string | null;
  status: HubApprovalStatus;
  createdAt: string;
  /** 第 58 批：pending 过期时刻（createdAt+TTL，默认 15 分钟，
   * NYRA_LIMIT_HUB_APPROVAL_TTL_MS）；旧账本没有这个字段，过期判断
   * 按 createdAt+TTL 推导（hubApprovalExpiresAtMs）。 */
  expiresAt?: string | null;
  decidedAt: string | null;
  /** 第 51 批：真实决定者（传输层填决定帧的发送方名字，本地 CLI 填
   * 本机设备名或 local）；旧账本没有这个字段，读出来是 undefined。 */
  decidedBy?: string | null;
  /** 第 10 批：审批请求要发给哪台设备（传输层用；已送达后记 null，不重复发）。 */
  notifyDevice: string | null;
}

export function readHubApprovals(home: string): HubApproval[] {
  const path = join(hubDir(home), HUB_APPROVALS_FILE);
  if (!existsSync(path)) return [];
  //账本是 append-only：同一 approvalId 有多条记录时，后一条覆盖前一条。
  const latest = new Map<string, HubApproval>();
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const approval = JSON.parse(t) as HubApproval;
      latest.set(approval.approvalId, approval);
    } catch {
      continue;
    }
  }
  return [...latest.values()];
}

/**
 * 在一台设备上发起审批：记录提问设备，决定要回到这台设备。
 *
 * 第 58 批准入闸（单点、持 hub 锁）：锁内先把过期 pending 收尾成
 * expired，再数 pending——全局 ≤128（NYRA_LIMIT_HUB_APPROVALS）、
 * 单 origin ≤32、单 task ≤8，超限抛 HubBacklogLimitError 且不淘汰
 * 已有条目。同 approvalId 幂等命中返回已有条目、不占名额。
 * 锁内只做读+追加；requested/rejected 事件在锁外记。
 */
export function requestHubApproval(home: string, input: {
  taskId: string;
  conversationId: string;
  originDevice: string;
  tool: string;
  summary: string;
  target?: string | null;
  /** 第 10 批：跨设备透传时沿用发送方的 approvalId（两端账本对得上）。 */
  approvalId?: string;
  /** 第 10 批：审批请求要发给哪台设备（传输层用）。 */
  notifyDevice?: string | null;
  /** 第 58 批：时钟注入（测试/入站以本机接收时刻为准）；不传用本机时钟。 */
  now?: number;
}): HubApproval {
  const now = input.now ?? Date.now();
  ensureHubDir(home);
  const outcome = withFileLock(hubDir(home), "hub", ():
    | { approval: HubApproval; created: boolean }
    | { rejected: HubBacklogLimitError } => {
    const swept = sweepHubBacklogLocked(home, now, { tasks: false, approvals: true });
    if (input.approvalId !== undefined) {
      const existing = swept.approvals.find((a) => a.approvalId === input.approvalId);
      if (existing) return { approval: existing, created: false };
    }
    const limits = hubBacklogLimits();
    const pending = swept.approvals.filter((a) => a.status === "pending");
    if (pending.length >= limits.approvalsGlobal) {
      return { rejected: new HubBacklogLimitError("approval", "global", limits.approvalsGlobal, pending.length, "NYRA_LIMIT_HUB_APPROVALS", "全局") };
    }
    const perOrigin = pending.filter((a) => a.originDevice === input.originDevice).length;
    if (perOrigin >= limits.approvalsPerOrigin) {
      return { rejected: new HubBacklogLimitError("approval", "origin", limits.approvalsPerOrigin, perOrigin, "NYRA_LIMIT_HUB_APPROVALS_PER_ORIGIN", "该提问设备") };
    }
    const perTask = pending.filter((a) => a.taskId === input.taskId).length;
    if (perTask >= limits.approvalsPerTask) {
      return { rejected: new HubBacklogLimitError("approval", "task", limits.approvalsPerTask, perTask, "NYRA_LIMIT_HUB_APPROVALS_PER_TASK", "该任务") };
    }
    const approval: HubApproval = {
      approvalId: input.approvalId ?? randomUUID(),
      taskId: input.taskId,
      conversationId: input.conversationId,
      originDevice: input.originDevice,
      tool: input.tool,
      summary: input.summary,
      target: input.target ?? null,
      status: "pending",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + limits.approvalTtlMs).toISOString(),
      decidedAt: null,
      decidedBy: null,
      notifyDevice: input.notifyDevice ?? null,
    };
    appendJsonl0600(join(hubDir(home), HUB_APPROVALS_FILE), approval);
    return { approval, created: true };
  }, { label: "Hub 账本" });
  if ("rejected" in outcome) {
    //只记计数/原因，不记审批正文。
    recordStandaloneEvent(home, "hub_approval_rejected", {
      scope: outcome.rejected.scope,
      limit: outcome.rejected.limit,
      current: outcome.rejected.current,
      device_id: input.originDevice,
    });
    throw outcome.rejected;
  }
  if (outcome.created) {
    recordStandaloneEvent(home, "hub_approval_requested", {
      approval_id: outcome.approval.approvalId,
      task_id: outcome.approval.taskId,
      device_id: outcome.approval.originDevice,
    });
  }
  return outcome.approval;
}

/**
 * 决定审批；决定后原设备可读到结果（readHubApprovals 按 approvalId 取最新）。
 * decidedBy 记真实决定者（第 51 批）：传输层传决定帧的发送方名字，
 * 本地 CLI 传本机设备名；不传记 null（旧调用方兼容）。
 */
export function decideHubApproval(home: string, approvalId: string, approved: boolean, decidedBy?: string, now = Date.now()): HubApproval | null {
  //第 45 批：锁内 CAS——并发双决定只有一个落盘，后到者读到终态返回 null，deny 不会被后到的 approve 盖掉（或反之）。第 58 批：过期 pending 不得批准——先在锁内追加 expired 终态行收尾，再返回 null（与已决定同口径，调用方报“找不到待批的审批”）。
  ensureHubDir(home);
  const updated = withFileLock(hubDir(home), "hub", () => {
    const approvals = readHubApprovals(home);
    const a = approvals.find((x) => x.approvalId === approvalId);
    if (!a || a.status !== "pending") return null;
    if (isHubApprovalExpired(a, now)) {
      appendJsonl0600(join(hubDir(home), HUB_APPROVALS_FILE), {
        ...a, status: "expired", decidedAt: new Date(now).toISOString(),
      });
      return null;
    }
    const next: HubApproval = {
      ...a, status: approved ? "approved" : "denied",
      decidedAt: new Date(now).toISOString(), decidedBy: decidedBy ?? a.decidedBy ?? null,
    };
    appendJsonl0600(join(hubDir(home), HUB_APPROVALS_FILE), next);
    return next;
  }, { label: "Hub 账本" });
  if (!updated) return null;
  recordStandaloneEvent(home, "hub_approval_decided", {
    approval_id: updated.approvalId,
    approved: updated.status === "approved",
    device_id: updated.originDevice,
  });
  return updated;
}

/** 还能批的 pending（第 58 批：已过 TTL 的不算，哪怕 sweep 还没追加 expired 行）。 */
export function pendingHubApprovals(home: string, now = Date.now()): HubApproval[] {
  return readHubApprovals(home).filter((a) => a.status === "pending" && !isHubApprovalExpired(a, now));
}

//---------------------------------------------------------------- 设备租约

export interface HubLease {
  deviceId: string;
  sessionId: string;
  since: string;
  expiresAt: string;
}

export function readHubLeases(home: string): HubLease[] {
  return readJsonFile<HubLease[]>(join(hubDir(home), HUB_LEASES_FILE), []);
}

/**
 * 拿一台设备的租约：一个设备同时只租给一个会话（Poki 设备租约）。
 * 已有未过期的租约且不是同一个会话 → 拿不到（返回 null）；过期租约自动释放。
 */
export function acquireHubLease(home: string, deviceId: string, sessionId: string, now = Date.now()): HubLease | null {
  const leases = readHubLeases(home).filter((l) => new Date(l.expiresAt).getTime() > now);
  const existing = leases.find((l) => l.deviceId === deviceId);
  if (existing) {
    if (existing.sessionId === sessionId) return existing;
    return null;
  }
  const lease: HubLease = {
    deviceId,
    sessionId,
    since: new Date(now).toISOString(),
    expiresAt: new Date(now + HUB_LEASE_TTL_MS).toISOString(),
  };
  leases.push(lease);
  ensureHubDir(home);
  writeJsonFile0600(join(hubDir(home), HUB_LEASES_FILE), leases);
  recordStandaloneEvent(home, "hub_lease_acquired", { device_id: deviceId, session_id: sessionId });
  return lease;
}

export function releaseHubLease(home: string, deviceId: string, sessionId: string): boolean {
  const leases = readHubLeases(home);
  const kept = leases.filter((l) => !(l.deviceId === deviceId && l.sessionId === sessionId));
  if (kept.length === leases.length) return false;
  writeJsonFile0600(join(hubDir(home), HUB_LEASES_FILE), kept);
  recordStandaloneEvent(home, "hub_lease_released", { device_id: deviceId, session_id: sessionId });
  return true;
}
