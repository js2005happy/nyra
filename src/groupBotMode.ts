//src/groupBotMode.ts — Bot Mode 开关（Hermes 缺口 7，Cue B 批）。Hermes 的开关在“能力 → 插件 → 机器人”里，默认开启；Nyra 对应的是群聊会话的启用/停用配置：CLI（nyra group bot-mode）与手机端（设置页开关）共用这一个文件。默认开（与 Hermes 一致）；关了群聊会话不跑 Bot 轮次（runSessionRound 与 GroupStore.send 入口都拦），已建的会话与房间保留。
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";

export const BOT_MODE_FILE = "group-bot-mode.json";
/** 关了以后各入口统一报这句（不编原因、不假装还在跑）。 */
export const BOT_MODE_OFF_MESSAGE = "Bot Mode 已关闭：群聊不跑 Bot 轮次（nyra group bot-mode on 重新打开，或在手机设置页打开）";

export interface BotModeState {
  version: 1;
  enabled: boolean;
  updatedAt: string;
  /** 文件存在但损坏时为 true（此时 enabled 回 false）；正常读/写不带此字段。 */
  corrupt?: boolean;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function nowIso(): string {
  return new Date().toISOString();
}

/** 原子写 0600：先写同目录临时文件再 rename；旧文件是符号链接就拒绝（与 budget.ts 同款写法）。 */
function saveJsonAtomic(home: string, file: string, data: unknown): void {
  const path = join(resolveHome(home), file);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new Error(`${file} 不能是符号链接`);
  }
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameRetrySync(tmp, path);
}

function botModePath(home: string): string {
  return join(resolveHome(home), BOT_MODE_FILE);
}

/**
 * 严格读一份开关文本：顶层须是普通对象、enabled 须是 boolean（本文件
 * 只由 setBotMode 写、永远带 enabled，缺失即不是我们写的状态，按损坏
 * 处理）；不合返回 null（损坏）。
 */
function parseBotMode(rawText: string): BotModeState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(rawText) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  if (typeof raw["enabled"] !== "boolean") return null;
  return {
    version: 1,
    enabled: raw["enabled"],
    updatedAt: typeof raw["updatedAt"] === "string" ? raw["updatedAt"] : nowIso(),
  };
}

/** 损坏时复制固定名备份（覆盖复制，原文件保留）；备份失败不掩盖损坏本身。 */
function backupCorruptBotMode(path: string, fp: string): string {
  const backup = `${path}.corrupt`;
  try {
    copyCorruptIfUnchangedSync(path, backup, fp);
  } catch { /* 备份写不进去也不改变回关结论 */ }
  return backup;
}

/**
 * 读开关。第 44 批 fail-closed：只有文件不存在（ENOENT）才默认开；
 * 文件存在但损坏 / 读失败 / enabled 不是 boolean 时，复制备份到
 * group-bot-mode.json.corrupt、stderr 明示、回 enabled:false（不抛错：
 * 入口以 BOT_MODE_OFF_MESSAGE 拦下即可，机主显式 setBotMode 恢复）。
 * 此前 fail-open 回开——机主关掉的开关被坏文件静默重新打开。
 */
export function loadBotMode(home: string): BotModeState {
  const path = botModePath(home);
  let rawText: string;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    rawText = readFileSync(path, "utf-8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { version: 1, enabled: true, updatedAt: nowIso() };
    }
    const backup = backupCorruptBotMode(path, fp);
    process.stderr.write(
      `Bot Mode 配置读不出来（${path}：${err instanceof Error ? err.message : String(err)}；已复制备份到 ${backup}，原文件保留），` +
      "按已关闭处理：群聊不跑 Bot 轮次。修好或删掉该文件，或跑 nyra group bot-mode on 重新打开。\n",
    );
    return { version: 1, enabled: false, updatedAt: nowIso(), corrupt: true };
  }
  const parsed = parseBotMode(rawText);
  if (parsed) return parsed;
  const backup = backupCorruptBotMode(path, fp);
  process.stderr.write(
    `Bot Mode 配置已损坏（${path}；已复制备份到 ${backup}，原文件保留），` +
    "按已关闭处理：群聊不跑 Bot 轮次。修好或删掉该文件，或跑 nyra group bot-mode on 重新打开。\n",
  );
  return { version: 1, enabled: false, updatedAt: nowIso(), corrupt: true };
}

export function isBotModeEnabled(home: string): boolean {
  return loadBotMode(home).enabled;
}

/**
 * 写开关（落盘，CLI 与手机端共用）。这是损坏后的显式恢复路径：覆盖
 * 损坏文件前先复制 .corrupt 备份（原内容不静默消失），符号链接仍拒绝。
 */
export function setBotMode(home: string, enabled: boolean): BotModeState {
  const path = botModePath(home);
  if (existsSync(path) && !lstatSync(path).isSymbolicLink()) {
    let corrupt = false;
    const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
    try {
      corrupt = parseBotMode(readFileSync(path, "utf-8")) === null;
    } catch (err: unknown) {
      corrupt = (err as NodeJS.ErrnoException)?.code !== "ENOENT";
    }
    if (corrupt) backupCorruptBotMode(path, fp);
  }
  const state: BotModeState = { version: 1, enabled, updatedAt: nowIso() };
  saveJsonAtomic(home, BOT_MODE_FILE, state);
  return state;
}
