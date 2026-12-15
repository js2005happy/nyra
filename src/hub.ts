// src/hub.ts — 跨设备 Hub v1（nanoMuse 第 1 件 + Mika P13/P8/P9/P14）。
//
// Hub 是一台设备的中继，不是一台服务器：每台设备只跟中继保持一条出站
// 连接，中继只负责把帧路由到对端，不看任务内容。本批只做核心侧的
// 数据结构与本地账本——设备注册、task 信封、审批回原设备、@设备名指派、
// Remote control 开关、设备租约、回起始 App、定时任务回原会话的回执。
// 真正的跨设备传输（WebSocket 中继）不在本批，任务先记进本地账本，
// 等传输层接通后再发；CLI 里的 `nyra hub task` 会明说这一点。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { recordStandaloneEvent } from "./runs.ts";
import { atomicWriteFileSync, scheduleCoalescedFsync } from "./fsyncCoalesce.ts";
import { assertNotSymlink } from "./pathGuard.ts";
import { withFileLock } from "./fileLock.ts";

// ---------------------------------------------------------------- 设备注册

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

function hubDir(home: string): string {
  return join(home, ".nyra");
}

function ensureHubDir(home: string): void {
  mkdirSync(hubDir(home), { recursive: true, mode: 0o700 });
}

function readJsonFile<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch (err) {
    // 第 42 批：设备/租约账本损坏不能当空账——回空后下一次 register/
    // acquire 整表回写，注册表与租约全丢。备份副本后抛错（原文件保留）。
    try {
      writeFileSync(`${path}.corrupt-${Date.now()}`, readFileSync(path), { mode: 0o600 });
    } catch { /* 备份失败不掩盖原错 */ }
    throw new Error(`Hub 账本损坏（${path}）：${err instanceof Error ? err.message : String(err)}`);
  }
}

function writeJsonFile0600(path: string, value: unknown): void {
  // 第 48 批：可预测 tmp+"w" 跟随预埋软链；改 wx+随机 tmp。
  atomicWriteFileSync(path, JSON.stringify(value, null, 2) + "\n", { durability: "coalesced" });
}

function appendJsonl0600(path: string, value: unknown): void {
  // 第 42 批：追加失败直接抛。旧口径 fallback 用 writeFileSync 截断整本
  // 账只写这一行——磁盘满时 tasks/approvals 整本被抹、调用方还以为成功。
  assertNotSymlink(path, path); // 第 48 批：追加不跟随预埋软链
  appendFileSync(path, JSON.stringify(value) + "\n", { mode: 0o600 });
  scheduleCoalescedFsync(path);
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
  // 压缩期间别的进程追加的行不能丢：快照之后长出来的尾巴原样接回。
  // （尾巴读完到 rename 之间的毫秒级窗口仍有竞态，与既有 update 的
  // 读-改-追加竞态同级；追加方每次都按路径现开文件，rename 后自然进新文件。）
  try {
    const now = readFileSync(path, "utf-8");
    if (now.length > raw.length && now.startsWith(raw)) {
      appendFileSync(tmp, now.slice(raw.length), { mode: 0o600 });
    }
  } catch { /* 原文件被删/换掉就按快照压缩 */ }
  renameSync(tmp, path);
  scheduleCoalescedFsync(path);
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

export function readHubDevices(home: string): HubDevice[] {
  const devices = readJsonFile<Array<HubDevice & { token?: unknown }>>(join(hubDir(home), HUB_DEVICES_FILE), []);
  // 注册表只该有哈希：万一旧文件/误写带了明文 token，读出来就剥掉，
  // 不让明文在进程间继续流传（下一次回写时文件里也不会再有）。
  for (const d of devices) delete d.token;
  return devices;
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

// ---------------------------------------------------------------- 设备凭证
//
// 凭证设计（第 51 批）：每台设备一个 token（32 字节随机，base64url）。
// 中继所在机器的注册表只存 token 的 SHA-256 哈希；设备连中继时在
// hello 帧里带明文，中继哈希后恒定时间比对。明文的落点只有两处：
//   1. 注册时返回给 CLI 打印一次——用户把这串抄到设备那台机器上；
//   2. 注册所在 home 的 hub-credentials.json（0600）——本机以该设备
//      身份连中继时自动读（同机中继+会话的常见形态不用抄）。
// 设备那台机器上：connect 先读环境变量 NYRA_HUB_TOKEN，没有再读
// 本机 hub-credentials.json 里同名条目。注意在中继机器上替对端设备
// register 时，对端 token 明文也会进中继机器的凭证文件（0600）——
// 抄给对端后可手动删掉该条目，注册表里只剩哈希不影响校验。
// 重新 register 同名设备 = 轮换 token：旧 token 立即失效，CLI 打印
// 新的，须重新抄给设备。token 遗失没有找回路径，靠重新 register。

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

// ---------------------------------------------------------------- @设备名 指派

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

// ---------------------------------------------------------------- task 信封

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
  // 账本是 append-only：同一 taskId 有多条记录时，后一条覆盖前一条，
  // 读出来的是每条任务的最新状态。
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
 * 建一个 hub 任务。幂等：同一个 turn_id + 同一个目标设备，第二次调用
 * 返回第一次建的那条，不重复派发（nanoMuse task 的 idempotency）。
 */
export function createHubTask(home: string, input: {
  conversationId: string;
  turnId: string;
  targetDevice: string;
  text: string;
  startApp?: string | null;
  now?: number;
  /** 第 10 批：跨设备透传时沿用发送方的 taskId（两端账本对得上）。 */
  taskId?: string;
  /** 第 10 批：任务从哪台设备发来的（传输层收到后填）。 */
  fromDevice?: string | null;
}): HubTask {
  const now = input.now ?? Date.now();
  const existing = readHubTasks(home).find(
    (t) => t.turnId === input.turnId && t.targetDevice === input.targetDevice,
  );
  if (existing) return existing;
  const task: HubTask = {
    taskId: input.taskId ?? randomUUID(),
    conversationId: input.conversationId,
    turnId: input.turnId,
    targetDevice: input.targetDevice,
    text: input.text,
    startApp: input.startApp ?? null,
    fromDevice: input.fromDevice ?? null,
    createdAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + HUB_TASK_TIMEOUT_MS).toISOString(),
    status: "queued",
    resultSummary: null,
    returnTo: null,
  };
  appendHubTask(home, task);
  recordStandaloneEvent(home, "hub_task_created", {
    task_id: task.taskId,
    conversation_id: task.conversationId,
    turn_id: task.turnId,
    device_id: task.targetDevice,
  });
  return task;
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
  Object.assign(t, patch);
  // 账本是 append-only：更新写一条新记录，读时后一条覆盖前一条。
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

// ---------------------------------------------------------------- 审批回原设备

export type HubApprovalStatus = "pending" | "approved" | "denied";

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
  // 账本是 append-only：同一 approvalId 有多条记录时，后一条覆盖前一条。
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

/** 在一台设备上发起审批：记录提问设备，决定要回到这台设备。 */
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
}): HubApproval {
  const approval: HubApproval = {
    approvalId: input.approvalId ?? randomUUID(),
    taskId: input.taskId,
    conversationId: input.conversationId,
    originDevice: input.originDevice,
    tool: input.tool,
    summary: input.summary,
    target: input.target ?? null,
    status: "pending",
    createdAt: new Date().toISOString(),
    decidedAt: null,
    decidedBy: null,
    notifyDevice: input.notifyDevice ?? null,
  };
  ensureHubDir(home);
  appendJsonl0600(join(hubDir(home), HUB_APPROVALS_FILE), approval);
  recordStandaloneEvent(home, "hub_approval_requested", {
    approval_id: approval.approvalId,
    task_id: approval.taskId,
    device_id: approval.originDevice,
  });
  return approval;
}

/**
 * 决定审批；决定后原设备可读到结果（readHubApprovals 按 approvalId 取最新）。
 * decidedBy 记真实决定者（第 51 批）：传输层传决定帧的发送方名字，
 * 本地 CLI 传本机设备名；不传记 null（旧调用方兼容）。
 */
export function decideHubApproval(home: string, approvalId: string, approved: boolean, decidedBy?: string): HubApproval | null {
  // 第 45 批：锁内 CAS——并发双决定只有一个落盘，后到者读到终态
  // 返回 null，deny 不会被后到的 approve 盖掉（或反之）。
  const updated = withFileLock(hubDir(home), "hub", () => {
    const approvals = readHubApprovals(home);
    const a = approvals.find((x) => x.approvalId === approvalId);
    if (!a || a.status !== "pending") return null;
    const next: HubApproval = {
      ...a, status: approved ? "approved" : "denied",
      decidedAt: new Date().toISOString(), decidedBy: decidedBy ?? a.decidedBy ?? null,
    };
    ensureHubDir(home);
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

export function pendingHubApprovals(home: string): HubApproval[] {
  return readHubApprovals(home).filter((a) => a.status === "pending");
}

// ---------------------------------------------------------------- 设备租约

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
