// src/migration.ts — spec 07 改名迁移（angel → nyra），在 Node 版里一次做完。
// ①原子迁移：先复制到 ~/.nyra.migrating，全部完成后再改名成 ~/.nyra；
// ②迁移时未用掉的批准状态全部作废；③ANGEL_* 回退只在 config.ts 的
//    envVar 里保留，用到时印一次废弃提示；④angel 命令别名；
// ⑥.migrating 临时目录；⑦~/.nyra 0700，会话/日志 0600，不跟随符号链接；
// ⑧X-Angel-Token 兼容（同时带时以 X-Nyra-Token 为准，token 本身不变）。
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { renameRetrySync } from "./leafLock.ts"; // 447 批：远程漏推此文件，rename 走退避重试防 Windows 占用 EPERM
import { join, basename } from "node:path";
import { randomBytes } from "node:crypto";

export const LEGACY_HOME_NAME = ".angel";
export const NYRA_HOME_NAME = ".nyra";
export const MIGRATING_SUFFIX = ".migrating";

// 迁移时作废的批准状态文件（批准只在本次会话内有效，改名后重新批准）。
// 批准规则与 Bot 授权也算批准类文件：不继承，见第四份审计 P0。
const APPROVAL_STATE_FILES = new Set([
  "approvals.json", "approved.json", "approval_state.json",
  "approval_rules.json", "bot-approvals.json",
]);

export interface MigrationResult {
  migrated: boolean;
  skippedSymlinks: string[];
  voidedApprovals: string[];
}

function isSymlink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
}

function copyTree(src: string, dst: string, skipped: string[]): void {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, entry.name);
    const d = join(dst, entry.name);
    if (isSymlink(s)) {
      skipped.push(s);
      process.stderr.write(`警告：迁移时跳过符号链接：${s}\n`);
      continue;
    }
    if (entry.isDirectory()) copyTree(s, d, skipped);
    else if (entry.isFile()) {
      copyFileSync(s, d);
      try { chmodSync(d, 0o600); } catch { /* ignore */ }
    }
  }
}

/**
 * 第 45 批：迁移 wx 排他锁。openSync("wx") 原子创建锁文件（内容
 * pid）；已被占时等对方完成（target 出现或锁消失，最多约 30 秒），
 * 锁主进程已死或锁超过 10 分钟按 stale 回收。返回释放函数；
 * 等不到返回 null（对方还在迁，本次不插手、不删对方 staging）。
 */
function acquireMigrationLock(homeDir: string, target: string): (() => void) | null {
  const lockPath = join(homeDir, `${NYRA_HOME_NAME}.migrating.lock`);
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try { writeSync(fd, String(process.pid), null, "utf-8"); } catch { /* ignore */ }
      closeSync(fd);
      return () => { try { rmSync(lockPath, { force: true }); } catch { /* ignore */ } };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
    }
    if (existsSync(target)) return null; // 对方已迁完
    let stale = false;
    try {
      const pid = Number.parseInt(readFileSync(lockPath, "utf-8").trim(), 10);
      const ageMs = Date.now() - statSync(lockPath).mtimeMs;
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); alive = true; } catch (e) {
          alive = (e as NodeJS.ErrnoException)?.code !== "ESRCH";
        }
      }
      stale = !alive || ageMs > 10 * 60_000;
    } catch { stale = true; }
    if (stale) {
      // rename 抢占后删除：抢不到说明别人先回收了，重走循环。
      const grave = `${lockPath}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
      try {
        renameRetrySync(lockPath, grave);
        rmSync(grave, { force: true });
      } catch { /* 竞态里锁已换手，继续等 */ }
      continue;
    }
    if (Date.now() > deadline) return null;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

export function migrateLegacyHome(homeDir: string = process.env["HOME"] ?? ""): MigrationResult {
  const legacy = join(homeDir, LEGACY_HOME_NAME);
  const target = join(homeDir, NYRA_HOME_NAME);
  // 第 45 批：先查 target/legacy 再动任何东西——旧口径先删 staging，
  // 并发迁移中途会被另一进程删掉暂存目录。
  if (existsSync(target) || !existsSync(legacy)) {
    return { migrated: false, skippedSymlinks: [], voidedApprovals: [] };
  }
  if (isSymlink(legacy)) {
    process.stderr.write(`警告：迁移时跳过符号链接：${legacy}\n`);
    return { migrated: false, skippedSymlinks: [legacy], voidedApprovals: [] };
  }
  const release = acquireMigrationLock(homeDir, target);
  if (!release) {
    // 另一进程正在迁（或已迁完）：不插手，等它落盘后 target 即存在。
    return { migrated: false, skippedSymlinks: [], voidedApprovals: [] };
  }
  // staging 带 pid + 随机后缀唯一名：崩溃残留不与下次迁移撞名，
  // 也不删别人的暂存。旧固定名残留只在持锁时清（确定没人在迁）。
  const staging = `${target}${MIGRATING_SUFFIX}-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    if (existsSync(target) || !existsSync(legacy)) {
      return { migrated: false, skippedSymlinks: [], voidedApprovals: [] };
    }
    const legacyStaging = target + MIGRATING_SUFFIX;
    if (existsSync(legacyStaging)) rmSync(legacyStaging, { recursive: true, force: true });
    return migrateLocked(legacy, target, staging);
  } finally {
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* 已 rename 走则不存在 */ }
    release();
  }
}

function migrateLocked(legacy: string, target: string, staging: string): MigrationResult {
  const skipped: string[] = [];
  const voided: string[] = [];
  copyTree(legacy, staging, skipped);
  for (const name of APPROVAL_STATE_FILES) {
    const p = join(staging, name);
    if (existsSync(p)) { rmSync(p, { force: true }); voided.push(name); }
  }
  // 宽松设置不自动生效：full 模式改回 auto，受信任的 verify_command 删除
  // （runs.ts 会从 config 读它，光靠注释挡不住）。config.json 本身保留
  // （provider / model / 语言等偏好可以迁）。
  const stagedConfig = join(staging, "config.json");
  try {
    if (existsSync(stagedConfig)) {
      const cfg = JSON.parse(readFileSync(stagedConfig, "utf-8")) as Record<string, unknown>;
      if (cfg["mode"] === "full") cfg["mode"] = "auto";
      delete cfg["verify_command"];
      writeFileSync(stagedConfig, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
    }
  } catch { /* 暂存配置损坏不阻塞迁移，loadConfig 会用默认值兜底 */ }
  try { chmodSync(staging, 0o700); } catch { /* ignore */ }
  // 落盘前再查 target：持锁期间只有非迁移路径（如 ensureNyraHome
  // 抢建空目录）可能建出 target；已存在就不覆盖，暂存由外层清理。
  if (existsSync(target)) {
    return { migrated: false, skippedSymlinks: skipped, voidedApprovals: voided };
  }
  renameRetrySync(staging, target);
  // 迁移成功后删掉旧目录，不留双份 home，也不再原地用 ~/.angel。
  rmSync(legacy, { recursive: true, force: true });
  try { chmodSync(target, 0o700); } catch { /* ignore */ }
  return { migrated: true, skippedSymlinks: skipped, voidedApprovals: voided };
}

/** 确保 ~/.nyra 存在且为 0700；不存在时创建。返回最终 home 路径。 */
export function ensureNyraHome(homeDirArg?: string): string {
  const homeDir = homeDirArg ?? process.env["HOME"] ?? "";
  // 第 47 批：NYRA_HOME 自定义目录此前没人建、没人收紧——各处 mkdir
  // recursive 默认 0777&~umask，密钥/会话文件落在一个同机可读的目录里。
  // 启动时（无参调用）建好并 chmod 0700（POSIX）；失败不崩（只读盘/
  // 权限不足时后续写文件自己会报错，这里不拦启动）。符号链接不跟随
  // chmod，免得把链接目标目录的权限改掉。
  if (homeDirArg === undefined && process.env["NYRA_HOME"]) {
    try {
      mkdirSync(process.env["NYRA_HOME"], { recursive: true, mode: 0o700 });
      if (process.platform !== "win32" && !isSymlink(process.env["NYRA_HOME"])) {
        chmodSync(process.env["NYRA_HOME"], 0o700);
      }
    } catch { /* 失败不崩，见上 */ }
  }
  const result = migrateLegacyHome(homeDir);
  void result;
  const target = join(homeDir, NYRA_HOME_NAME);
  // 第 45 批：另一进程迁移未落盘时不要抢建空 target——建了迁移方
  // 见 target 已存在就放弃，旧目录永远迁不过来。等它落盘再说。
  const lockPath = join(homeDir, `${NYRA_HOME_NAME}.migrating.lock`);
  const deadline = Date.now() + 30_000;
  while (!existsSync(target) && existsSync(lockPath) && Date.now() < deadline) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  if (!existsSync(target) && !existsSync(lockPath)) mkdirSync(target, { recursive: true, mode: 0o700 });
  try { chmodSync(target, 0o700); } catch { /* ignore */ }
  return target;
}

/**
 * 网页端 token 头解析：X-Nyra-Token 优先，X-Angel-Token 兼容；
 * 同时带时以新的为准；token 本身不变，也不写进 URL。
 */
export function resolveAuthToken(headers: Record<string, string | string[] | undefined>): string | null {
  const pick = (v: string | string[] | undefined): string | null => {
    if (typeof v === "string" && v) return v;
    if (Array.isArray(v) && v.length) return v[0] ?? null;
    return null;
  };
  const nyra = pick(headers["x-nyra-token"]) ?? pick(headers["X-Nyra-Token"]);
  if (nyra) return nyra;
  return pick(headers["x-angel-token"]) ?? pick(headers["X-Angel-Token"]);
}

/** angel 命令别名：nyra 与 angel 共用同一入口，行为一致。 */
export function isAngelAlias(argv0: string): boolean {
  return basename(argv0) === "angel" || basename(argv0) === "angel.exe";
}
