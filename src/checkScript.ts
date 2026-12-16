// src/checkScript.ts — 零 Token 值守的本地脚本预检（Kooyu 借鉴，Nyra 版）。
//
// 只借想法不照抄：Kooyu 的 checkScript 是“跑一条本地命令，stdout 非空即
// 命中、否则 0 Token 静默跳过”。Nyra 版复用现有审批规则当门禁，不另起一套：
//   - 命令须过 isUnattendedSafeCommand（与审批规则同一套拒绝清单）：
//     rm、sudo、curl、ssh、bash -c、python -c、find、xargs、npx、含
//     ; & | $() 反引号 换行的复合命令一律拒绝；git --version、df -h 这类
//     “程序 + 纯标志”放行（批准的是整条命令原文，不用抽可复用前缀）；
//   - 添加时用户须 --yes 显式批准原命令，批准的命令原文钉进配置；
//     运行时再验一次（逐字比对 + 门禁重验），命令被改过就拒绝
//     （fail-closed，与审批规则“匹配时重新做同样的简单命令检查”同款纵深防御）；
//   - 执行不用 shell：argv 直接进 spawn，不拼字符串；环境变量只给白名单
//     的几项（PATH/HOME/语言/时区/临时目录），不带密钥类变量；
//   - 超时（默认 30 秒，5–120 秒可配）与输出截断（4000 字），结果三态
//     quiet / hit / failed，命中才唤醒/通知，无事 0 Token。
import { spawn, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { isUnattendedSafeCommand, splitCommand } from "./approvalRules.ts";
import { killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";

export class CheckScriptError extends Error {
  constructor(message: string) { super(message); this.name = "CheckScriptError"; }
}

export type CheckScriptMode = "non-empty-stdout-is-hit" | "exit-zero-is-hit";
export const CHECK_SCRIPT_MODES: CheckScriptMode[] = ["non-empty-stdout-is-hit", "exit-zero-is-hit"];
export type CheckScriptOnHit = "notify" | "wake";
export const CHECK_SCRIPT_ON_HITS: CheckScriptOnHit[] = ["notify", "wake"];

export const CHECK_SCRIPT_DEFAULT_TIMEOUT_SEC = 30;
export const CHECK_SCRIPT_MIN_TIMEOUT_SEC = 5;
export const CHECK_SCRIPT_MAX_TIMEOUT_SEC = 120;
export const CHECK_SCRIPT_MAX_OUTPUT_CHARS = 4000;

export interface CheckScriptDef {
  name: string;
  command: string;
  mode: CheckScriptMode;
  timeoutSec: number;
  onHit: CheckScriptOnHit;
  /** 添加时用户 --yes 批准的命令原文；运行时逐字比对，命令被改过就拒绝。 */
  approvedCommand: string;
}

export interface CheckScriptOutcome {
  outcome: "quiet" | "hit" | "failed";
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  reason?: string;
}

/** 校验一条巡检脚本定义：名字、命令、模式、超时、命中动作全要合法；命令须过审批规则门禁。 */
export function validateCheckScriptDef(input: Record<string, unknown>): CheckScriptDef {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 100) throw new CheckScriptError("巡检脚本名不能为空且不超过 100 字符");
  const command = typeof input.command === "string" ? input.command : "";
  if (!command.trim() || command.length > 500) throw new CheckScriptError("巡检命令不能为空且不超过 500 字符");
  const mode = (input.mode as string) ?? "non-empty-stdout-is-hit";
  if (!CHECK_SCRIPT_MODES.includes(mode as CheckScriptMode)) {
    throw new CheckScriptError(`巡检模式只认 ${CHECK_SCRIPT_MODES.join(" / ")}`);
  }
  const timeoutSec = (input.timeoutSec as number) ?? CHECK_SCRIPT_DEFAULT_TIMEOUT_SEC;
  if (typeof timeoutSec !== "number" || !Number.isInteger(timeoutSec)
    || timeoutSec < CHECK_SCRIPT_MIN_TIMEOUT_SEC || timeoutSec > CHECK_SCRIPT_MAX_TIMEOUT_SEC) {
    throw new CheckScriptError(`--timeout 须是 ${CHECK_SCRIPT_MIN_TIMEOUT_SEC}–${CHECK_SCRIPT_MAX_TIMEOUT_SEC} 的整数秒`);
  }
  const onHit = (input.onHit as string) ?? "notify";
  if (!CHECK_SCRIPT_ON_HITS.includes(onHit as CheckScriptOnHit)) {
    throw new CheckScriptError("命中动作只认 notify（写收件箱）/ wake（唤醒主控）");
  }
  // 门禁：命令须过无人值守安全检查（危险程序与复合命令直接拒绝）。
  if (!isUnattendedSafeCommand(command)) {
    throw new CheckScriptError("巡检命令不允许：只认简单命令（一个程序 + 普通参数）；删除、提权、联网、执行任意代码的程序（rm、sudo、curl、ssh、bash -c、python -c、find、xargs……）与含 ; & | $() 反引号 换行的复合命令一律拒绝");
  }
  return { name, command, mode: mode as CheckScriptMode, timeoutSec, onHit: onHit as CheckScriptOnHit, approvedCommand: command };
}

function minimalEnv(): Record<string, string> {
  const allow = ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "TMPDIR", "TEMP", "TMP", "USER", "LOGNAME", "SystemRoot", "COMSPEC"];
  const env: Record<string, string> = {};
  for (const k of allow) {
    const v = process.env[k];
    if (typeof v === "string" && v) env[k] = v;
  }
  return env;
}

export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: { code?: string | undefined; message: string };
}

/** 第 49 批：argv[0] 是用户批准过的裸名程序（isUnattendedSafeCommand
 * 已拒带路径分隔符的程序名），解析成 PATH 绝对目录里的全路径再
 * spawn。裸名 spawn 在 Windows 上先搜当前目录、无人值守巡检的 cwd
 * 里放 git.exe 就能顶替批准的 git 在无人时执行；PATH 空段/相对段
 * 指向 cwd，一并跳过。找不到返回 null，调用方报启动失败、不裸名
 * 回落。参数 argv 直传、无 shell，选项面由批准原文 + 安全门禁限定。 */
function resolveCheckBinary(name: string): string | null {
  if (name.includes("/") || name.includes("\\")) return null;
  const exts = process.platform === "win32"
    ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean).map((e) => e.toLowerCase())]
    : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      try {
        const st = statSync(candidate);
        if (st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0)) return candidate;
      } catch { /* 继续找下一个 PATH 目录 */ }
    }
  }
  return null;
}

function missingBinaryResult(argv: string[]): SpawnResult {
  return { status: null, stdout: "", stderr: "", error: { code: "ENOENT", message: `找不到可执行文件：${argv[0]}（不在 PATH 的绝对目录里）` } };
}

/**
 * 第 72 批登记：同步默认执行器保留，只供同步 API runCheckScript 用
 * ——heartbeat.ts 的 runHeartbeat 与 check-script run 子命令都是同步
 * 链（不在本批清单）；async 版 runCheckScriptAsync 已备好，heartbeat
 * 改 async 时直接换。超时/单流上限 1MiB/环境白名单两版逐项对齐。
 * 第 78 批复核：两版判定等价有守卫测试（test-batch78-mcp-lockfile）钉住。
 * 第 79 批生产切换：heartbeat.ts 两处已备 async 路径
 * （runHeartbeatAsync 内与 handleHeartbeatAsync 的 check-script
 * run）；cli.ts 守护轮询与子命令分发已切 Async 版，同步
 * runHeartbeat/handleHeartbeat/runDueHeartbeats 仅兼容保留，
 * 同步执行器待兼容窗口后退役。
 */
function defaultSpawn(argv: string[], cwd: string, timeoutMs: number): SpawnResult {
  const bin = resolveCheckBinary(argv[0]!);
  if (bin === null) return missingBinaryResult(argv);
  const r = spawnSync(bin, argv.slice(1), {
    cwd, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 1024 * 1024,
    env: minimalEnv(), windowsHide: true,
  });
  return {
    status: r.status,
    stdout: typeof r.stdout === "string" ? r.stdout : "",
    stderr: typeof r.stderr === "string" ? r.stderr : "",
    ...(r.error ? { error: { code: (r.error as NodeJS.ErrnoException).code, message: r.error.message } } : {}),
  };
}

/** 超时/超限后 TERM→KILL 的宽限（与第 69/70 批 verify 同口径 1 秒）。 */
const CHECK_KILL_GRACE_MS = 1000;

/**
 * 第 72 批：async spawn + 进程组杀树 + 信号登记。旧 spawnSync 语义
 * 逐项对齐：argv 直传无 shell、环境白名单、stdin 立即 EOF、部分
 * stdout/stderr 照常带回（超时也不丢）、单流超 1MiB 报 ENOBUFS、
 * 超时报 ETIMEDOUT、启动失败报原错误码、信号死亡 status=null 且
 * 无 error。差别只有不阻塞事件循环、超时/超限杀整组两处。永不抛错。
 */
function defaultSpawnAsync(argv: string[], cwd: string, timeoutMs: number): Promise<SpawnResult> {
  const bin = resolveCheckBinary(argv[0]!);
  if (bin === null) return Promise.resolve(missingBinaryResult(argv));
  const maxBuffer = 1024 * 1024;
  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, argv.slice(1), {
        cwd, env: minimalEnv(), windowsHide: true, ...treeSpawnOptions(),
      });
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException;
      resolvePromise({
        status: null, stdout: "", stderr: "",
        error: { code: e?.code, message: err instanceof Error ? err.message : String(err) },
      });
      return;
    }
    registerTrackedProcessTree(child, "check-script");
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let failure: { code?: string | undefined; message: string } | undefined;
    let settled = false;
    let killDeadline = 0;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    const groupAlive = (): boolean => {
      if (process.platform === "win32" || typeof child.pid !== "number") return true;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    const finish = (status: number | null, force = false): void => {
      if (settled) return;
      if (!force && failure && killDeadline > Date.now() && groupAlive()) {
        if (!graceTimer) {
          graceTimer = setTimeout(() => {
            if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
            finish(status, true);
          }, Math.max(0, killDeadline - Date.now()));
        }
        return;
      }
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      if (graceTimer) clearTimeout(graceTimer);
      resolvePromise({
        status: failure ? null : status,
        stdout: Buffer.concat(outChunks).toString("utf-8"),
        stderr: Buffer.concat(errChunks).toString("utf-8"),
        ...(failure ? { error: failure } : {}),
      });
    };
    const killTree = (): void => {
      killDeadline = Date.now() + CHECK_KILL_GRACE_MS;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, CHECK_KILL_GRACE_MS);
      else killProcessTreeEscalating(child, CHECK_KILL_GRACE_MS);
      if (!hardTimer) {
        hardTimer = setTimeout(() => {
          try { child.stdout?.destroy(); } catch { /* 管道已断 */ }
          try { child.stderr?.destroy(); } catch { /* 管道已断 */ }
          if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
          finish(null, true);
        }, CHECK_KILL_GRACE_MS + 1000);
      }
    };
    const timer: ReturnType<typeof setTimeout> | undefined =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            if (settled || failure) return;
            failure = { code: "ETIMEDOUT", message: `spawnSync ${bin} ETIMEDOUT` };
            killTree();
          }, timeoutMs)
        : undefined;
    const onData = (chunks: Buffer[], isErr: boolean) => (chunk: Buffer): void => {
      if (isErr) errBytes += chunk.length;
      else outBytes += chunk.length;
      const total = isErr ? errBytes : outBytes;
      if (total <= maxBuffer) {
        chunks.push(chunk);
        return;
      }
      const prev = total - chunk.length;
      if (prev < maxBuffer) chunks.push(chunk.subarray(0, maxBuffer - prev));
      if (!failure && !settled) {
        failure = {
          code: "ENOBUFS",
          message: `spawnSync ${bin} ENOBUFS (stdout or stderr buffer reached maxBuffer size limit)`,
        };
        killTree();
      }
    };
    child.stdout?.on("data", onData(outChunks, false));
    child.stderr?.on("data", onData(errChunks, true));
    child.stdin?.on("error", () => { /* 子进程先退时 EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (!failure) failure = { code: err?.code, message: err instanceof Error ? err.message : String(err) };
      if (!hardTimer && !settled) {
        hardTimer = setTimeout(() => {
          if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
          finish(null, true);
        }, CHECK_KILL_GRACE_MS + 1000);
      }
    });
    child.on("close", (code) => finish(code));
  });
}

function truncate(s: string): string {
  return s.length > CHECK_SCRIPT_MAX_OUTPUT_CHARS ? s.slice(0, CHECK_SCRIPT_MAX_OUTPUT_CHARS) : s;
}

type CheckFinish = (partial: Omit<CheckScriptOutcome, "durationMs">) => CheckScriptOutcome;

function checkScriptPreflight(
  def: CheckScriptDef,
  finish: CheckFinish,
): { argv: string[] } | { outcome: CheckScriptOutcome } {
  // 运行时纵深防御：命令须仍与批准的原文逐字一致，且仍过无人值守安全检查。
  if (def.command !== def.approvedCommand || !isUnattendedSafeCommand(def.command)) {
    return { outcome: finish({ outcome: "failed", stdout: "", stderr: "", exitCode: null, reason: "命令与批准的原文不符或不再是安全命令，拒绝执行" }) };
  }
  const argv = splitCommand(def.command);
  if (!argv || !argv.length) {
    return { outcome: finish({ outcome: "failed", stdout: "", stderr: "", exitCode: null, reason: "命令解析失败" }) };
  }
  return { argv };
}

function judgeCheckScriptResult(def: CheckScriptDef, r: SpawnResult, finish: CheckFinish): CheckScriptOutcome {
  const stdout = truncate(r.stdout);
  const stderr = truncate(r.stderr);
  if (r.error?.code === "ETIMEDOUT") {
    return finish({ outcome: "failed", stdout, stderr, exitCode: r.status, reason: `超时（超过 ${def.timeoutSec} 秒）` });
  }
  if (r.error) {
    return finish({ outcome: "failed", stdout, stderr, exitCode: r.status, reason: `启动失败：${r.error.message}` });
  }
  if (r.status === null) {
    return finish({ outcome: "failed", stdout, stderr, exitCode: r.status, reason: `超时（超过 ${def.timeoutSec} 秒）` });
  }
  if (def.mode === "exit-zero-is-hit") {
    if (r.status === 0) return finish({ outcome: "hit", stdout, stderr, exitCode: 0 });
    if (r.status === 1) return finish({ outcome: "quiet", stdout, stderr, exitCode: 1 });
    return finish({ outcome: "failed", stdout, stderr, exitCode: r.status, reason: `退出码 ${r.status}（非预期的失败）` });
  }
  // non-empty-stdout-is-hit：stdout 非空即命中；退出码非 0 算失败（命令本身报错了）。
  if (r.status !== 0) {
    return finish({ outcome: "failed", stdout, stderr, exitCode: r.status, reason: `退出码 ${r.status}` });
  }
  return finish({ outcome: stdout.trim() ? "hit" : "quiet", stdout, stderr, exitCode: 0 });
}

/**
 * 跑一次巡检脚本。零 Token：只跑本地命令、不调模型。
 * 运行时再验批准原文（命令被改过就拒绝）；超时、起不来、非预期退出码都算 failed。
 * @deprecated 第 79 批：同步版仅兼容，新代码用 runCheckScriptAsync。
 */
export function runCheckScript(
  def: CheckScriptDef,
  opts?: { cwd?: string; spawnFn?: (argv: string[], cwd: string, timeoutMs: number) => SpawnResult },
): CheckScriptOutcome {
  const started = Date.now();
  const finish: CheckFinish = (partial) => ({ ...partial, durationMs: Date.now() - started });
  const pre = checkScriptPreflight(def, finish);
  if ("outcome" in pre) return pre.outcome;
  const cwd = opts?.cwd ?? process.cwd();
  let r: SpawnResult;
  try {
    r = (opts?.spawnFn ?? defaultSpawn)(pre.argv, cwd, def.timeoutSec * 1000);
  } catch (err: unknown) {
    return finish({ outcome: "failed", stdout: "", stderr: "", exitCode: null, reason: `启动失败：${err instanceof Error ? err.message : String(err)}` });
  }
  return judgeCheckScriptResult(def, r, finish);
}

/**
 * 第 72 批：runCheckScript 的 async 版（默认执行器 async + 杀树 +
 * 信号登记，不阻塞事件循环；注入的 spawnFn 可同步可 async，判定
 * 口径与同步版共用同一份）。第 79 批 heartbeat async 路径已换这个。
 */
export async function runCheckScriptAsync(
  def: CheckScriptDef,
  opts?: {
    cwd?: string;
    spawnFn?: (argv: string[], cwd: string, timeoutMs: number) => SpawnResult | Promise<SpawnResult>;
  },
): Promise<CheckScriptOutcome> {
  const started = Date.now();
  const finish: CheckFinish = (partial) => ({ ...partial, durationMs: Date.now() - started });
  const pre = checkScriptPreflight(def, finish);
  if ("outcome" in pre) return pre.outcome;
  const cwd = opts?.cwd ?? process.cwd();
  let r: SpawnResult;
  try {
    r = await (opts?.spawnFn ?? defaultSpawnAsync)(pre.argv, cwd, def.timeoutSec * 1000);
  } catch (err: unknown) {
    return finish({ outcome: "failed", stdout: "", stderr: "", exitCode: null, reason: `启动失败：${err instanceof Error ? err.message : String(err)}` });
  }
  return judgeCheckScriptResult(def, r, finish);
}

/** 一行描述，供巡查结果与 CLI 展示。 */
export function describeCheckScriptOutcome(def: CheckScriptDef, outcome: CheckScriptOutcome): string {
  if (outcome.outcome === "hit") {
    const head = outcome.stdout.trim().split("\n")[0]?.slice(0, 100) ?? "";
    return `巡检脚本 ${def.name} 命中：${head}`;
  }
  if (outcome.outcome === "failed") {
    return `巡检脚本 ${def.name} 执行失败：${outcome.reason ?? `退出码 ${outcome.exitCode}`}`;
  }
  return `巡检脚本 ${def.name} 安静`;
}
