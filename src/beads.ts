// src/beads.ts — 缺口 12：Beads 式可寻址工作账本（最小落地）。
//
// 报告里要的 Beads 是“任务、决策、依赖、进度以 git backed 的原子单元记下来，
// agent 崩了也能原地续上”。本批只落地其中与跨实例交接直接相关的一小块：
// 每次互问 / 交接在账本里留一条可寻址记录（谁交的、交了什么、对方接没接），
// 与证据链（runs/ 的 peer_asked / peer_handoff 事件）互相印证。
// 完整的 Beads（任务拆解、依赖图、git backed 同步）是后续批次的事，见
// docs/peer.md 的“已知局限”。
//
// 账本是追加写 JSONL：~/.nyra/peer-handoffs.jsonl（0600，原子追加 + fsync，
// 与 runs.ts 的 appendEvent 同款写法）。只记元数据：对端名、运行 id、问题
// 指纹、结论；绝不记问题原文、答复原文、令牌与绝对路径。
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, statSync, writeSync } from "node:fs";
import {
  mkdir as mkdirAsync, open as openAsync, readFile as readFileAsync,
  readdir as readdirAsync, stat as statAsync,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { rotateLedgerIfNeeded, rotateLedgerIfNeededAsync, readLedgerAllLines } from "./resourceLimits.ts";

export const PEER_HANDOFFS_FILE = "peer-handoffs.jsonl";

/** 账本条目状态：sent = 已发给对端（等对方处理）；accepted = 对端接了
* （dispatch_task 回了 run_id）；rejected = 对端明确拒了（审查拦截或
* 入队失败）；failed = 没发出去（网络/协议失败）；answered = 互问拿到答复。 */
export type BeadStatus = "sent" | "accepted" | "rejected" | "failed" | "answered";

export interface BeadEntry {
  id: string;
  at: string;
  kind: "ask" | "handoff";
  /** 交出方：本机固定记 "local"，不记主机名与用户名。 */
  from: string;
  /** 对端名（config peers.list 里的名字），不是地址。 */
  to: string;
  /** 交接的源运行 id（互问没有源运行，记 null）。 */
  run_id: string | null;
  /** 对端接下后回的运行 id（没接上记 null）。 */
  peer_run_id: string | null;
  /** 问题摘要的 SHA-256 前 12 位（互问才有；交接记交接包的指纹）。 */
  content_hash: string;
  status: BeadStatus;
  /** 失败/拒绝的原因（一句话，不含对方原文）。 */
  error?: string;
}

/** 内容指纹：SHA-256 前 12 位（与 connector 的 token 指纹同款截断，
* 免得被 appendEvent 的 redact 当长词串掩掉）。 */
export function beadHash(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex").slice(0, 12);
}

export function newBeadId(): string {
  return `bead-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}

function beadsPath(home: string): string {
  const dir = resolveNyraHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, PEER_HANDOFFS_FILE);
}

async function beadsPathAsync(home: string): Promise<string> {
  const dir = resolveNyraHome(home);
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  return join(dir, PEER_HANDOFFS_FILE);
}

/** 账本条目构造（双生共用）：id/at 缺省生成、from 恒记 local。 */
function buildBeadEntry(entry: Omit<BeadEntry, "id" | "at" | "from"> & { id?: string; at?: string }): BeadEntry {
  return {
    id: entry.id ?? newBeadId(),
    at: entry.at ?? new Date().toISOString(),
    from: "local",
    ...entry,
  };
}

/** 账本行解析（双生共用）：损坏行跳过，形状不对的行不进账。 */
function parseBeadLines(lines: string[]): BeadEntry[] {
  const out: BeadEntry[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const e = JSON.parse(t) as BeadEntry;
      if (e && typeof e === "object" && typeof e.id === "string" && typeof e.to === "string") out.push(e);
    } catch { /* 损坏行跳过 */ }
  }
  return out;
}

/**
 * 追加一条账本记录（0600 追加写 + fsync；写失败直接抛，不静默丢审计）。
 * @deprecated 第 91 批登记：async 路径改用 appendBeadAsync；同步版保留兼容。
 */
export function appendBead(home: string, entry: Omit<BeadEntry, "id" | "at" | "from"> & { id?: string; at?: string }): BeadEntry {
  const full = buildBeadEntry(entry);
  const path = beadsPath(home);
  rotateLedgerIfNeeded(path); // 第 56 批：open 前分段轮转，保留逐次 fsync
  const fd = openSync(path, "a", 0o600);
  try {
    writeSync(fd, JSON.stringify(full) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return full;
}

/**
 * appendBead 的 async 等价（第 91 批，90 批登记收口）：分段轮转走
 * rotateLedgerIfNeededAsync、追加写 + 逐次 fsync 走 fs/promises，
 * 条目构造与失败抛错口径与同步版逐字一致。
 */
export async function appendBeadAsync(home: string, entry: Omit<BeadEntry, "id" | "at" | "from"> & { id?: string; at?: string }): Promise<BeadEntry> {
  const full = buildBeadEntry(entry);
  const path = await beadsPathAsync(home);
  await rotateLedgerIfNeededAsync(path);
  const fh = await openAsync(path, "a", 0o600);
  try {
    await fh.appendFile(JSON.stringify(full) + "\n", "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  return full;
}

/**
 * 按 id 查一条（找不到返回 null；损坏行跳过，不破坏整本账）。
 * @deprecated 第 91 批登记：async 路径改用 getBeadAsync；同步版保留兼容。
 */
export function getBead(home: string, id: string): BeadEntry | null {
  for (const e of listBeads(home)) {
    if (e.id === id) return e;
  }
  return null;
}

/** getBead 的 async 等价（第 91 批），口径同同步版。 */
export async function getBeadAsync(home: string, id: string): Promise<BeadEntry | null> {
  for (const e of await listBeadsAsync(home)) {
    if (e.id === id) return e;
  }
  return null;
}

/**
 * 读整本账（损坏行跳过；文件不存在返回空列表）。
 * @deprecated 第 91 批登记：async 路径改用 listBeadsAsync；同步版保留兼容。
 */
export function listBeads(home: string): BeadEntry[] {
  const path = beadsPath(home);
  if (existsSync(path) && !statSync(path).isFile()) throw new Error("交接账本不是普通文件");
  // 第 56 批：分段后读全部段（当前段不存在时归档段仍要读；getBead 经此）。
  return parseBeadLines(readLedgerAllLines(path).lines);
}

/**
 * listBeads 的 async 等价（第 91 批）：归档段按序 + 当前段走
 * fs/promises 读（readLedgerAllLines 的 async 镜像），非普通文件
 * 拒绝、损坏行跳过口径与同步版逐字一致。
 */
export async function listBeadsAsync(home: string): Promise<BeadEntry[]> {
  const path = await beadsPathAsync(home);
  try {
    if (!(await statAsync(path)).isFile()) throw new Error("交接账本不是普通文件");
  } catch (err) {
    if (err instanceof Error && err.message === "交接账本不是普通文件") throw err;
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  const dir = dirname(path);
  const base = basename(path);
  let names: string[] = [];
  try {
    names = await readdirAsync(dir);
  } catch {
    names = [];
  }
  const archived = names
    .map((n) => {
      if (!n.startsWith(`${base}.`)) return null;
      const rest = n.slice(base.length + 1);
      return /^\d{6}$/.test(rest) ? { n, seq: Number(rest) } : null;
    })
    .filter((x): x is { n: string; seq: number } => x !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => join(dir, x.n));
  const lines: string[] = [];
  for (const seg of [...archived, path]) {
    try {
      const text = await readFileAsync(seg, "utf-8");
      for (const line of text.split("\n")) if (line.trim()) lines.push(line);
    } catch { /* 当前段不存在=空账；归档段缺失同 readLedgerAllLines 跳过 */ }
  }
  return parseBeadLines(lines);
}
