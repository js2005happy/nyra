// src/skillUsage.ts — 技能使用账本（缺口 11：技能自沉淀闭环）。
//
// 只记“哪个技能最近一次被注入提示词、累计几次”，供 `nyra skills sweep`
// 判断“多久没人用”。文件 `~/.nyra/skill-usage.json`（原子写 0600）。
// 损坏时丢弃重建——这只是用量统计，丢了不影响运行、不影响技能本身。
// 本模块只依赖 node 与 fsyncCoalesce（它也只依赖 node），不 import 其他
// src 模块，避免 agent.ts / runs.ts 的循环引用。
import { existsSync, mkdirSync, readFileSync, openSync, writeSync, closeSync, rmSync } from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";

export interface SkillUsageEntry {
  uses: number;
  last_used_at: string;
}

export type SkillUsage = Record<string, SkillUsageEntry>;

export function skillUsagePath(home: string): string {
  return join(home, "skill-usage.json");
}

/** 用量账本解析核（第 99 批抽出，sync/async 共用）：形状不对的条目跳过。 */
function parseSkillUsage(raw: unknown): SkillUsage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: SkillUsage = {};
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const uses = (entry as Record<string, unknown>)["uses"];
    const last = (entry as Record<string, unknown>)["last_used_at"];
    if (typeof uses !== "number" || typeof last !== "string") continue;
    out[name] = { uses, last_used_at: last };
  }
  return out;
}

/**
 * 读用量账本；文件不存在返回空；损坏返回空（用量统计不值得 fail-closed）。
 * @deprecated 第 99 批登记：async 路径改用 loadSkillUsageAsync；同步版保留兼容
 * （agent/cli 同步调用方登记残余，逐批切）。
 */
export function loadSkillUsage(home: string): SkillUsage {
  const path = skillUsagePath(home);
  if (!existsSync(path)) return {};
  try {
    return parseSkillUsage(JSON.parse(readFileSync(path, "utf-8")) as unknown);
  } catch {
    return {};
  }
}

/**
 * loadSkillUsage 的 async 等价（第 99 批）：解析核共用，不存在/损坏
 * 同样回空账本，IO 走 fs/promises。同步版保留兼容。
 */
export async function loadSkillUsageAsync(home: string): Promise<SkillUsage> {
  try {
    return parseSkillUsage(JSON.parse(await readFileAsync(skillUsagePath(home), "utf-8")) as unknown);
  } catch {
    return {};
  }
}

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
  } finally {
    closeSync(fd);
  }
  try {
    renameRetrySync(tmp, path);
    // 用量计数是可重建信号不是裁决（第 36 批审计）：fsync 走 250ms
    // 合并窗口，整机断电最多丢一个窗口的计数增量，不逐次刷盘。
    void scheduleCoalescedFsyncAsync(path);
  } catch (err: unknown) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/**
* 记一次技能使用：累计次数 +1、最近使用时间刷新到现在。
* 账本写失败时抛错——调用方（agent.ts）负责吞掉，绝不因用量统计破坏运行。
*/
export function recordSkillUse(home: string, name: string, now = new Date()): SkillUsageEntry {
  const clean = String(name ?? "").trim();
  if (!clean) throw new Error("技能名不能为空");
  const usage = loadSkillUsage(home);
  const prev = usage[clean];
  const entry: SkillUsageEntry = {
    uses: (prev?.uses ?? 0) + 1,
    last_used_at: now.toISOString(),
  };
  usage[clean] = entry;
  atomicWriteJson(skillUsagePath(home), usage);
  return entry;
}
