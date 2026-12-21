// src/browserEgressDaemon.ts — 第 86 批：浏览器出口代理守护进程形态。
//
// 背景（84/85 批登记）：opt-in 出口代理此前活在启动它的 Nyra 进程内，
// 而自启浏览器是 detached 的、跨 Nyra 进程存活——一次性 CLI 启动的
// 浏览器在命令退出后代理即死、全网 fail-closed 瘫痪（不绕过，但
// 不可用）。85 批登记的缺口是入口没有代理子命令分发：编译二进制里
// 没有独立 .ts 守护文件可 spawn，半套落地（无记录文件、无防 pid
// 复用误杀、无孤儿回收）比进程内代理更危险。本批补齐整套：
//
//   nyra browser-egress-proxy serve [--port N] [--home DIR]
//       守护进程本体（隐藏子命令，不进 SUBCOMMANDS/usage/文档清单，
//       entry.ts 与 cli.ts 双拦截分发）。只绑回环；监听成功后才写
//       记录文件（pid/端口/控制端口/token，0600 原子写）；端口被占
//       直接退出非零、不碰已有记录（fail-closed）。
//   nyra browser-egress-proxy start|stop|status [--port N] [--home DIR]
//       start = ensureBrowserEgressDaemon：已有活守护进程复用，没有
//       就 detached spawn 自身 serve 并等记录+探针双确认；
//       stop = stopBrowserEgressDaemon（见下身份核验）；
//       status 只读探活。
//
// 身份核验与防 pid 复用：stop 绝不按记录 pid 裸杀。首选控制通道——
// 守护进程另开一个回环控制端口，stop 凭记录文件里的随机 token
// （0600，只有同机同用户读得到）发 stop，守护进程自关自退，pid
// 复用无从误伤。控制通道不通时回落：Linux 读 /proc/<pid>/cmdline
// 核对确是本守护进程（子命令+home 都对上）才 SIGTERM 整组；
// cmdline 读得到但对不上 = pid 已被复用，只清陈旧记录、不杀；
// cmdline 读不到（macOS/Windows）且控制不通 = 拒绝动手、保留记录
// （fail-closed，宁可留个僵记录让机主手动处理，不误杀）。
//
// 孤儿回收：守护进程周期核对浏览器启动记录（browser-launched.json
// 的 egress_proxy_port 指向自己且浏览器 pid 还活/无 pid）与自己的
// 记录 token（被新守护进程取代即退）；浏览器没了/记录没了持续超
// 宽限（默认 15 分钟，覆盖 ensure 后启动浏览器、stop 后重连自愈
// 的窗口）就自关自清。工具层 stopLaunchedBrowser 是同步签名、
// await 不了 stop 时，这条是兜底（接线说明见 ensure 注释）。
//
// 第 87 批：ensure 跨进程文件锁 + browserUse 自启/重连接线
// （接线在 browserUse.ts）。两个 Nyra 进程同时 ensure 时，目录锁
// （mkdir 原子创建，口径同 fileLock.ts 但 async 轮询不阻塞事件
// 循环——同进程并发 ensure 也要能等）把「读记录→spawn→等记录+
// 探针确认」整段串行化：赢家 spawn，输家等锁后重读记录复用赢家
// 的守护进程，不双起。锁持有者进程已死/超 stale 上限的锁走
// rename 抢占回收；等锁超时 fail-closed 抛错，不 spawn、不碰
// 记录。serve 本体另加写记录前复检：启动窗口里已有活守护进程
// 记录出现就自退不覆盖（直接手动双开 serve 的输家自退；ensure
// 路径有锁在前，这条是纵深）。stop 口径不变（不加锁，cli
// browser stop 顺带关的输出逐字不变）；stop 与 ensure 并发竞态
// 仍靠记录 token/孤儿回收兜底，登记残余。
//
// 第 88 批收口上述残余：stop 与 ensure 共用同一把跨进程锁串行
// 化（线性化：先拿锁者先完成，后者按完成后的状态行动——ensure
// 中 stop 等 ensure 建完再关它，不再读到空记录误报 none 后守护
// 进程又活过来；stop 中 ensure 等 stop 关完再新建，不复用正在
// 死的守护进程、不覆盖其记录）。无记录且无锁时 stop 走零写入
// 快路径直接回 none，默认关逐字不变；等锁超时 fail-closed 抛
// 错、不裸停不碰记录。serve 发布记录与各处清记录另共用一把短
// 持记录锁：双开 serve 的复检+写记录与清记录互斥，毫秒窗口关
// 闭，输家在发布点确定性自退（退出非零、不覆盖赢家记录），不
// 再靠孤儿周期兜底；stop 清旧记录也不会删掉窗口里新发布的记
// 录（token 核对在记录锁内做）。锁序恒为 ensure 锁→记录锁，
// serve 只拿记录锁，ensure 持锁等记录时 serve 能发布，不死锁。
//
// 默认关口径不变：本模块只在机主显式 start、或上层 opt-in
// （NYRA_BROWSER_EGRESS_PROXY=1）调用 ensure 时才 spawn 任何进程；
// 无记录时 stop 返回 action:"none" 且不写任何文件，cli 的
// `browser stop` 输出逐字不变。代理本体与策略全在
// browserEgressProxy.ts（本批不改），token 只是控制通道凭据、
// 不是代理鉴权（Chromium 注入不了凭据，85 批登记不变），
// spawn 参数里不带 token（ps 看不到）。
//
// 依赖只走叶模块：browserEgressProxy / procTree / fsyncCoalesce /
// version，不拉 cli/agent/tools——守护进程启动与常驻都轻。
import { spawn } from "node:child_process";
import { renameRetrySync } from "./leafLock.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, connect as netConnect, type Server as NetServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BrowserEgressProxy,
  probeBrowserEgressProxy,
} from "./browserEgressProxy.ts";
import { atomicWriteFileSync } from "./fsyncCoalesce.ts";
import { killProcessTreeEscalating } from "./procTree.ts";
import { resolveHome } from "./version.ts";

/** 隐藏子命令名（不进 SUBCOMMANDS：不出现在 usage/文档/打错字提示里）。 */
export const BROWSER_EGRESS_PROXY_COMMAND = "browser-egress-proxy";

/** 孤儿宽限：浏览器记录消失/对不上持续这么久，守护进程自退。 */
export const EGRESS_DAEMON_ORPHAN_GRACE_MS = 15 * 60_000;
/** 孤儿核对周期。 */
export const EGRESS_DAEMON_ORPHAN_CHECK_MS = 30_000;

export interface BrowserEgressDaemonRecord {
  pid: number;
  /** 代理回环端口（浏览器 --proxy-server 指向它）。 */
  port: number;
  /** 控制通道回环端口（stop 凭 token 自关，防 pid 复用误杀）。 */
  control_port: number;
  /** 控制 token（随机 32 字节 base64url，只进 0600 记录文件）。 */
  token: string;
  started_at: string;
}

export function browserEgressDaemonRecordPath(home: string): string {
  return join(home, "browser-egress-proxy.json");
}

function validPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** 读守护进程记录；缺失/损坏/字段不合规一律 null（不猜）。 */
export function readBrowserEgressDaemonRecord(home: string): BrowserEgressDaemonRecord | null {
  try {
    const rec = JSON.parse(readFileSync(browserEgressDaemonRecordPath(home), "utf-8")) as Partial<BrowserEgressDaemonRecord>;
    if (typeof rec.pid !== "number" || !Number.isInteger(rec.pid) || rec.pid <= 1) return null;
    if (!validPort(rec.port) || !validPort(rec.control_port)) return null;
    if (typeof rec.token !== "string" || rec.token.length < 16) return null;
    return {
      pid: rec.pid,
      port: rec.port,
      control_port: rec.control_port,
      token: rec.token,
      started_at: typeof rec.started_at === "string" ? rec.started_at : "",
    };
  } catch {
    return null;
  }
}

function writeDaemonRecord(home: string, rec: BrowserEgressDaemonRecord): void {
  mkdirSync(home, { recursive: true });
  atomicWriteFileSync(browserEgressDaemonRecordPath(home), JSON.stringify(rec, null, 2) + "\n", { mode: 0o600 });
}

/**
 * 只清 token 仍是自己的记录（被取代时不删新守护进程的记录）。
 * 第 88 批：token 核对+删除在记录锁内做，与 serve 发布记录互
 * 斥——核对与删除之间新记录发布不进来，不会误删新守护进程的
 * 记录。拿不到记录锁（持有者异常久）就留记录：守护进程已停/
 * 已死时是陈旧记录，下次 ensure/stop 按陈旧口径清，不裸删。
 */
async function clearDaemonRecordIfOwn(home: string, token: string): Promise<void> {
  let release: () => void;
  try {
    release = await acquireDirLock(home, browserEgressDaemonRecordLockPath(home), {
      waitMs: 5_000,
      holdMs: 30_000,
      staleFallbackMs: 30_000,
      timeoutMessage: "记录锁等待超时",
    });
  } catch {
    return;
  }
  try {
    const cur = readBrowserEgressDaemonRecord(home);
    if (cur && cur.token !== token) return;
    try {
      rmSync(browserEgressDaemonRecordPath(home), { force: true });
    } catch {
      // 忽略。
    }
  } finally {
    release();
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = 活着但没权限；ESRCH = 不在。
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

// ---- 第 87 批：ensure 跨进程文件锁（第 88 批泛化为目录锁） ----
//
// 不复用 fileLock.ts：它 import config.ts（守护进程保持叶依赖），
// 且同步 Atomics.wait 阻塞事件循环——同进程并发 ensure 时赢家
// 的 spawn 等待靠事件循环推进，阻塞等锁会自死锁。这里同口径
// 目录锁（mkdir 原子、owner.json 记 pid/token、stale 走 rename
// 抢占校验、释放只删自己的锁），但 async 轮询等锁。第 88 批
// stop 与 ensure 共用 ensure 锁、serve 发布/清记录共用记录锁，
// 都走同一套 acquireDirLock；owner 另记 stale_at（持有者自报
// 最长持锁截止），等锁方按持有者口径判 stale，活持有者（哪怕
// ensure 自定义了大 timeout）不被误回收。

/** ensure/stop 共用锁目录（home 下隐藏目录，mkdir 原子创建即拿锁）。 */
export function browserEgressDaemonEnsureLockPath(home: string): string {
  return join(home, ".browser-egress-proxy-ensure.lock");
}

/** 记录锁目录：serve 发布记录与清记录短持互斥（第 88 批）。 */
export function browserEgressDaemonRecordLockPath(home: string): string {
  return join(home, ".browser-egress-proxy-record.lock");
}

interface DirLockOwner {
  pid: number;
  token: string;
  created_at: number;
  /** 持有者自报 stale 截止（epoch ms）；旧 owner 无此字段时等锁方按 fallback 判。 */
  stale_at?: number | undefined;
}

function readDirLockOwner(dir: string): DirLockOwner | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as Partial<DirLockOwner>;
    if (typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 1) return null;
    if (typeof raw.created_at !== "number") return null;
    return {
      pid: raw.pid,
      token: typeof raw.token === "string" ? raw.token : "",
      created_at: raw.created_at,
      stale_at: typeof raw.stale_at === "number" ? raw.stale_at : undefined,
    };
  } catch {
    return null;
  }
}

function dirLockStale(dir: string, owner: DirLockOwner | null, staleFallbackMs: number): boolean {
  if (owner) return !isPidAlive(owner.pid) || Date.now() > (owner.stale_at ?? owner.created_at + staleFallbackMs);
  // owner 还没写完（赢家刚 mkdir）时看目录 mtime：新鲜就等，不抢。
  try {
    return Date.now() - statSync(dir).mtimeMs > staleFallbackMs;
  } catch {
    return false;
  }
}

/**
 * 拿目录锁（async 轮询到 waitMs 超时）；返回释放函数（只删
 * 自己的锁、幂等）。超时抛 timeoutMessage fail-closed：调用
 * 方不 spawn、不裸停、不碰记录。holdMs 是持有者自报最长持锁
 * （写进 owner.stale_at），须大于自己最长临界区（ensure 按
 * timeoutMs 推导），活持有者不会被误回收；持有者进程已死则
 * 不等 stale、立即回收。
 */
async function acquireDirLock(
  home: string,
  dir: string,
  opts: { waitMs: number; holdMs: number; staleFallbackMs: number; timeoutMessage: string },
): Promise<() => void> {
  mkdirSync(home, { recursive: true });
  const now = Date.now();
  const me: DirLockOwner = {
    pid: process.pid,
    token: randomBytes(8).toString("hex"),
    created_at: now,
    stale_at: now + opts.holdMs,
  };
  const { waitMs, staleFallbackMs } = opts;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(dir);
      try {
        writeFileSync(join(dir, "owner.json"), JSON.stringify(me), { encoding: "utf-8", mode: 0o600 });
      } catch { /* owner 写不上不影响锁本身，stale 判断回落目录 mtime */ }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        // rename 抢占后校验 token 再删：校验与删除之间不会被换成别人的锁。
        const grave = `${dir}.rel-${process.pid}-${me.token}`;
        try {
          renameRetrySync(dir, grave);
        } catch {
          return; // 锁已被回收/不存在，无事可做
        }
        const cur = readDirLockOwner(grave);
        if (cur && cur.pid === me.pid && cur.token === me.token) {
          try { rmSync(grave, { recursive: true, force: true }); } catch { /* 忽略 */ }
        } else {
          // 抢到的是别人的锁（自己的已被 stale 回收）：放回去。
          try { renameRetrySync(grave, dir); } catch {
            try { rmSync(grave, { recursive: true, force: true }); } catch { /* 忽略 */ }
          }
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const owner = readDirLockOwner(dir);
      if (dirLockStale(dir, owner, staleFallbackMs)) {
        // rename 抢占 stale 锁：抢到才校验删除，抢不到说明别人先动手、重走循环。
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          renameRetrySync(dir, grave);
        } catch {
          continue;
        }
        const cur = readDirLockOwner(grave);
        if (dirLockStale(grave, cur, staleFallbackMs)) {
          try { rmSync(grave, { recursive: true, force: true }); } catch { /* 忽略 */ }
        } else {
          // 误抢了新锁：放回去（原位被占的极端竞态只能删，同 fileLock 边界）。
          try { renameRetrySync(grave, dir); } catch {
            try { rmSync(grave, { recursive: true, force: true }); } catch { /* 忽略 */ }
          }
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(opts.timeoutMessage);
      }
      await sleep(25);
    }
  }
}

/**
 * 自 spawn 命令解析（纯函数，供守卫测试钉口径）：
 * NYRA_CLI_PATH（.ts 走当前解释器、其余当二进制）> bun + 同目录
 * entry.ts（轻入口，守护进程不付 cli.ts 解析成本）> node + 当前
 * .js/.mjs 入口 > 当前可执行文件自身（编译二进制，子命令分发在
 * entry.ts/cli.ts 里，文件不存在问题不存在）。
 */
export function browserEgressDaemonSpawnCommand(opts: {
  execPath?: string;
  argv1?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  moduleDir?: string;
} = {}): { cmd: string; args: string[] } {
  const execPath = opts.execPath ?? process.execPath;
  const env = opts.env ?? process.env;
  const fromEnv = env["NYRA_CLI_PATH"]?.trim();
  if (fromEnv) {
    return fromEnv.endsWith(".ts") ? { cmd: execPath, args: [fromEnv] } : { cmd: fromEnv, args: [] };
  }
  const base = execPath.split(/[\\/]/).pop() ?? "";
  if (base === "bun" || base === "bun.exe") {
    const dir = opts.moduleDir ?? dirname(fileURLToPath(import.meta.url));
    return { cmd: execPath, args: [join(dir, "entry.ts")] };
  }
  const argv1 = opts.argv1 ?? process.argv[1];
  if ((base === "node" || base === "node.exe") && argv1 && /\.(?:js|mjs|cjs)$/.test(argv1)) {
    return { cmd: execPath, args: [argv1] };
  }
  return { cmd: execPath, args: [] };
}

export interface EnsuredBrowserEgressDaemon {
  port: number;
  pid: number;
  url: string;
  /** true = 本次新 spawn 的守护进程；false = 复用已在跑的。 */
  created: boolean;
}

export interface EnsureBrowserEgressDaemonOptions {
  /** 指定代理端口（重连自愈时传启动记录里的 egress_proxy_port）；不填随机。 */
  port?: number | undefined;
  /** 等守护进程就绪上限（毫秒），默认 10 秒。 */
  timeoutMs?: number | undefined;
  /** 等 ensure 跨进程锁上限（毫秒，0=只试一次）；默认按 timeoutMs
   *  推导（须盖住赢家 spawn 等待，输家等到锁后复用赢家记录）。 */
  lockTimeoutMs?: number | undefined;
  /** 测试注入：假 spawn（默认 detached spawn 自身 serve）。 */
  spawnImpl?: ((cmd: string, args: string[], env: NodeJS.ProcessEnv) => { pid?: number | undefined; unref?: () => void; once?: (event: "exit", listener: () => void) => unknown }) | undefined;
  /** 测试注入：假探针（默认 probeBrowserEgressProxy）。 */
  probeImpl?: ((port: number) => Promise<boolean>) | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

/**
 * 确保出口代理守护进程在跑并返回其端口——上层接线点（第 87 批
 * browserUse 已接线）：
 * 自启浏览器且 opt-in 开启时，启动前 await 本函数、用返回 port
 * 拼 browserEgressProxyArgs 并记进启动记录 egress_proxy_port；
 * 重连时传记录端口（被陌生程序占了就抛错 fail-closed，浏览器
 * 请求正往不明本机服务发，绝不装没事）；浏览器启动失败时调
 * stopBrowserEgressDaemon 收尾（created 为 true 时）。本函数
 * 本身不看 opt-in 开关——调不调由上层按默认关口径决定。
 *
 * 第 87 批：整段在跨进程 ensure 文件锁内跑（见 acquireDirLock），
 * 并发 ensure 只有一个 spawn，输家等锁后重读记录复用赢家；
 * 等锁超时 fail-closed，不 spawn、不覆盖记录。第 88 批 stop
 * 共用同一把锁（见 stopBrowserEgressDaemon），ensure 与 stop
 * 并发按拿锁顺序线性化。
 */
export async function ensureBrowserEgressDaemon(
  home: string,
  opts: EnsureBrowserEgressDaemonOptions = {},
): Promise<EnsuredBrowserEgressDaemon> {
  const requestedPort = opts.port ?? 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`浏览器出口代理端口不合规：${String(opts.port)}（应为 1-65535 的整数）`);
  }
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const lockWaitMs = typeof opts.lockTimeoutMs === "number" && Number.isFinite(opts.lockTimeoutMs) && opts.lockTimeoutMs >= 0
    ? Math.floor(opts.lockTimeoutMs)
    : Math.max(15_000, timeoutMs + 15_000);
  // 自报持锁上限须盖住最长临界区（探针重试 ≤3 秒或 spawn 等待
  // timeoutMs），活持有者不被误回收；持有者进程死了则不等
  // stale、按 pid 已死立即回收。stop 持锁时同理自报（第 88 批）。
  const holdMs = Math.max(60_000, timeoutMs + 30_000);
  const releaseLock = await acquireDirLock(home, browserEgressDaemonEnsureLockPath(home), {
    waitMs: lockWaitMs,
    holdMs,
    staleFallbackMs: holdMs,
    timeoutMessage:
      `浏览器出口代理守护进程 ensure 正被另一进程占用（${browserEgressDaemonEnsureLockPath(home)}），${lockWaitMs / 1000} 秒内没拿到锁，` +
      `不重复 spawn 也不覆盖记录（fail-closed）。稍后重试，不要手动删锁目录（stale 锁会自动回收）。`,
  });
  try {
    return await ensureBrowserEgressDaemonLocked(home, opts, requestedPort, timeoutMs);
  } finally {
    releaseLock();
  }
}

/** ensure 本体（调用方已持 ensure 锁）。 */
async function ensureBrowserEgressDaemonLocked(
  home: string,
  opts: EnsureBrowserEgressDaemonOptions,
  requestedPort: number,
  timeoutMs: number,
): Promise<EnsuredBrowserEgressDaemon> {
  const probe = opts.probeImpl ?? ((port: number) => probeBrowserEgressProxy(port));
  const existing = readBrowserEgressDaemonRecord(home);
  if (existing && isPidAlive(existing.pid)) {
    // 可能是刚 spawn 还没监听完：探针重试一小段再定性。
    const deadline = Date.now() + Math.min(timeoutMs, 3_000);
    let alive = await probe(existing.port);
    while (!alive && Date.now() < deadline) {
      await sleep(100);
      alive = await probe(existing.port);
    }
    if (!alive) {
      throw new Error(
        `浏览器出口代理守护进程记录在（pid ${existing.pid}、端口 ${existing.port}）但探针不通，` +
        `不重复 spawn 也不覆盖记录（fail-closed）。请先 nyra ${BROWSER_EGRESS_PROXY_COMMAND} stop 处理后再试。`,
      );
    }
    if (requestedPort !== 0 && requestedPort !== existing.port) {
      throw new Error(
        `浏览器出口代理守护进程已在端口 ${existing.port} 运行（pid ${existing.pid}），` +
        `与要求的端口 ${requestedPort} 不一致（fail-closed）。请先 nyra browser stop 再重新启动。`,
      );
    }
    return { port: existing.port, pid: existing.pid, url: `http://127.0.0.1:${existing.port}`, created: false };
  }
  if (existing) await clearDaemonRecordIfOwn(home, existing.token); // pid 已死：陈旧记录清掉再 spawn（记录锁内清，不删窗口里新发布的记录）。

  const { cmd, args: prefix } = browserEgressDaemonSpawnCommand({ env: opts.env });
  const args = [...prefix, BROWSER_EGRESS_PROXY_COMMAND, "serve", "--home", home, "--port", String(requestedPort)];
  // env 整份继承是本职：上游代理 env / NYRA_ALLOW_PRIVATE_URLS 必须
  // 与启动方同口径；NYRA_HOME 钉到本次 home 防记录写错家。token
  // 不进参数（守护进程自己生成、只写记录文件）。
  const env: NodeJS.ProcessEnv = { ...(opts.env ?? process.env), NYRA_HOME: home };
  let child: ReturnType<NonNullable<EnsureBrowserEgressDaemonOptions["spawnImpl"]>>;
  try {
    child = opts.spawnImpl
      ? opts.spawnImpl(cmd, args, env)
      : spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, env });
  } catch (err) {
    throw new Error(`浏览器出口代理守护进程 spawn 失败（fail-closed，浏览器未启动）：${err instanceof Error ? err.message : String(err)}`);
  }
  let childExited = false;
  child.once?.("exit", () => { childExited = true; });
  try { child.unref?.(); } catch { /* 忽略 */ }
  const childPid = child.pid;
  if (typeof childPid !== "number" || childPid <= 1) {
    throw new Error("浏览器出口代理守护进程 spawn 后拿不到 pid（fail-closed，浏览器未启动）");
  }
  const deadline = Date.now() + timeoutMs;
  let childDeadSince: number | null = null;
  for (;;) {
    const rec = readBrowserEgressDaemonRecord(home);
    if (rec && rec.pid === childPid && await probe(rec.port)) {
      return { port: rec.port, pid: rec.pid, url: `http://127.0.0.1:${rec.port}`, created: true };
    }
    if (rec && rec.pid !== childPid && isPidAlive(rec.pid) && await probe(rec.port)) {
      // 等待窗口里别的守护进程先就绪并写了记录（ensure 锁外的
      // 直接 serve，或锁被 stale 回收的极端竞态）：输家复用赢家
      // 记录、不覆盖；自己刚 spawn 的子进程若还活着就收掉（它
      // 发布记录时复检也会自退，这里不等孤儿周期）。端口与要求
      // 不一致仍 fail-closed，且同样先收掉子进程再抛——赢家随后
      // 死了子进程也不能自己发布成无人认领的孤儿（第 88 批）。
      if (!childExited && childPid !== process.pid && isPidAlive(childPid)) {
        killProcessTreeEscalating(childPid, 1000);
      }
      if (requestedPort !== 0 && requestedPort !== rec.port) {
        throw new Error(
          `浏览器出口代理守护进程已在端口 ${rec.port} 运行（pid ${rec.pid}），` +
          `与要求的端口 ${requestedPort} 不一致（fail-closed）。请先 nyra browser stop 再重新启动。`,
        );
      }
      return { port: rec.port, pid: rec.pid, url: `http://127.0.0.1:${rec.port}`, created: false };
    }
    if (childExited || !isPidAlive(childPid)) {
      // 子进程先死、赢家记录还没落盘的窗口：有界宽限内继续等
      // 赢家记录出现并复用（上一分支），宽限过后才定性启动失败。
      // 端口被陌生程序占时只是失败报错晚 ≤1 秒，口径不变。
      childDeadSince ??= Date.now();
      if (Date.now() - childDeadSince < Math.min(1_000, timeoutMs) && Date.now() < deadline) {
        await sleep(50);
        continue;
      }
      // 端口被占等启动失败：守护进程不写记录（或只清自己的），
      // 这里也不动任何已有记录。
      throw new Error(
        `浏览器出口代理守护进程启动失败${requestedPort ? `（端口 ${requestedPort} 可能被别的程序占了）` : ""}` +
        `（fail-closed，浏览器未启动）。请释放该端口或先 nyra browser stop 后再试。`,
      );
    }
    if (Date.now() > deadline) {
      killProcessTreeEscalating(childPid, 1000); // 自己刚 spawn 的，杀它无 pid 复用顾虑。
      throw new Error(`浏览器出口代理守护进程 ${timeoutMs / 1000} 秒内没就绪（fail-closed，浏览器未启动）`);
    }
    await sleep(100);
  }
}

export interface StopBrowserEgressDaemonResult {
  action: "none" | "stopped" | "stale-cleared";
  port?: number | undefined;
  pid?: number | undefined;
  message: string;
}

/** 控制通道发 stop：连上、发 token、等 ok。任何一步失败回 false。 */
function requestDaemonStop(rec: BrowserEgressDaemonRecord, timeoutMs: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = netConnect({ host: "127.0.0.1", port: rec.control_port });
    let settled = false;
    let buf = "";
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* 忽略 */ }
      resolvePromise(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => socket.write(`stop ${rec.token}\n`));
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf-8");
      if (buf.includes("\n")) finish(buf.trim() === "ok");
    });
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(buf.trim() === "ok"));
  });
}

/** Linux /proc cmdline 核对：确是本守护进程（子命令+home）才 true；
 *  读得到但对不上 false（pid 复用）；读不到 null（平台不支持）。 */
export function daemonCmdlineVerdict(pid: number, home: string): boolean | null {
  let raw: string;
  try {
    raw = readFileSync(`/proc/${pid}/cmdline`, "utf-8");
  } catch {
    return null;
  }
  const parts = raw.split("\0").filter(Boolean);
  const cmdIdx = parts.indexOf(BROWSER_EGRESS_PROXY_COMMAND);
  if (cmdIdx === -1 || parts[cmdIdx + 1] !== "serve") return false;
  const homeIdx = parts.indexOf("--home");
  return homeIdx !== -1 && parts[homeIdx + 1] === home;
}

async function waitPidDead(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(50);
  }
  return !isPidAlive(pid);
}

/**
 * 关守护进程（身份核验见文件头）。无记录返回 action:"none" 且
 * 不写任何文件（默认关时 browser stop 输出逐字不变靠这条）；
 * 身份核不过抛错且保留记录（fail-closed，不误杀）。
 *
 * 第 88 批：与 ensure 共用同一把跨进程锁串行化。无记录且无锁
 * 时走零写入快路径直接回 none（默认关逐字不变，连 home 都不
 * 建）；有记录或有 ensure 在跑（锁在）时拿锁、锁内重读记录再
 * 停——ensure 中 stop 等它建完再关新建的那个，不误报 none 后
 * 又活过来；stop 中 ensure 等 stop 完成再新建，不复用正在死
 * 的守护进程。等锁超时 fail-closed 抛错：不裸停、不碰记录，
 * 稍后重试。锁在但记录最终没有（ensure 失败/已被别的 stop
 * 关掉）仍回 none，文案不变。
 */
export async function stopBrowserEgressDaemon(
  home: string,
  opts: { timeoutMs?: number | undefined; lockTimeoutMs?: number | undefined } = {},
): Promise<StopBrowserEgressDaemonResult> {
  const timeoutMs = opts.timeoutMs ?? 5_000;
  if (!readBrowserEgressDaemonRecord(home) && !existsSync(browserEgressDaemonEnsureLockPath(home))) {
    return { action: "none", message: "没有浏览器出口代理守护进程在跑（没有记录）" };
  }
  const lockWaitMs = typeof opts.lockTimeoutMs === "number" && Number.isFinite(opts.lockTimeoutMs) && opts.lockTimeoutMs >= 0
    ? Math.floor(opts.lockTimeoutMs)
    : Math.max(20_000, timeoutMs + 15_000);
  // 自报持锁上限盖住控制通道等待+等死+清记录，ensure 等锁时
  // 不会把活 stop 误回收；ensure 默认最长持锁约 timeoutMs 级，
  // lockWaitMs 默认盖得住，自定义大 timeout 的 ensure 占用超限
  // 时 stop fail-closed 抛错重试，不抢锁裸停。
  const holdMs = Math.max(30_000, timeoutMs + 15_000);
  const releaseLock = await acquireDirLock(home, browserEgressDaemonEnsureLockPath(home), {
    waitMs: lockWaitMs,
    holdMs,
    staleFallbackMs: Math.max(60_000, timeoutMs + 30_000),
    timeoutMessage:
      `浏览器出口代理守护进程正被另一进程 ensure/stop 占用（${browserEgressDaemonEnsureLockPath(home)}），${lockWaitMs / 1000} 秒内没拿到锁，` +
      `未停守护进程也未碰记录（fail-closed）。稍后重试，不要手动删锁目录（stale 锁会自动回收）。`,
  });
  try {
    return await stopBrowserEgressDaemonLocked(home, timeoutMs);
  } finally {
    releaseLock();
  }
}

/** stop 本体（调用方已持 ensure 锁；锁内重读记录，文案与 86 批逐字一致）。 */
async function stopBrowserEgressDaemonLocked(
  home: string,
  timeoutMs: number,
): Promise<StopBrowserEgressDaemonResult> {
  const rec = readBrowserEgressDaemonRecord(home);
  if (!rec) return { action: "none", message: "没有浏览器出口代理守护进程在跑（没有记录）" };
  if (!isPidAlive(rec.pid)) {
    await clearDaemonRecordIfOwn(home, rec.token);
    return {
      action: "stale-cleared", port: rec.port, pid: rec.pid,
      message: `浏览器出口代理守护进程记录已陈旧（pid ${rec.pid}、端口 ${rec.port}，进程已不在），已清理记录`,
    };
  }
  if (await requestDaemonStop(rec, Math.min(timeoutMs, 2_000))) {
    // 同进程嵌入（测试/上层同进程跑 serve）时 pid 就是自己，不等死。
    const dead = rec.pid === process.pid || await waitPidDead(rec.pid, timeoutMs);
    await clearDaemonRecordIfOwn(home, rec.token);
    return {
      action: "stopped", port: rec.port, pid: rec.pid,
      message: `已关闭浏览器出口代理守护进程（端口 ${rec.port}、pid ${rec.pid}${dead ? "" : "，已发停止指令"}）`,
    };
  }
  const verdict = daemonCmdlineVerdict(rec.pid, home);
  if (verdict === false) {
    await clearDaemonRecordIfOwn(home, rec.token);
    return {
      action: "stale-cleared", port: rec.port, pid: rec.pid,
      message: `浏览器出口代理守护进程记录已陈旧（pid ${rec.pid} 已被别的进程复用，未杀它），已清理记录`,
    };
  }
  if (verdict === true) {
    if (!killProcessTreeEscalating(rec.pid, 2_000)) {
      throw new Error(`关浏览器出口代理守护进程失败：没有权限杀 pid ${rec.pid}（记录已保留，可重试）`);
    }
    await waitPidDead(rec.pid, timeoutMs);
    await clearDaemonRecordIfOwn(home, rec.token);
    return {
      action: "stopped", port: rec.port, pid: rec.pid,
      message: `已关闭浏览器出口代理守护进程（端口 ${rec.port}、pid ${rec.pid}，控制通道不通、核对 cmdline 后停的）`,
    };
  }
  throw new Error(
    `浏览器出口代理守护进程停不掉（pid ${rec.pid}、端口 ${rec.port}）：控制通道不通且本平台核对不了进程身份，` +
    `拒绝按 pid 裸杀（防 pid 复用误伤），记录已保留。请确认该 pid 确是 nyra 守护进程后手动结束它，再删 ${browserEgressDaemonRecordPath(home)}。`,
  );
}

/** 孤儿判定（纯函数）：浏览器记录指向本守护进程且浏览器还活 = 不孤儿。 */
export function egressDaemonOrphaned(input: {
  daemonPort: number;
  browserRecord: { egress_proxy_port?: unknown; pid?: unknown } | null;
  browserPidAlive: boolean;
}): boolean {
  const rec = input.browserRecord;
  if (!rec || rec.egress_proxy_port !== input.daemonPort) return true;
  if (typeof rec.pid === "number" && !input.browserPidAlive) return true;
  return false;
}

function readBrowserRecordForOrphanCheck(home: string): { egress_proxy_port?: unknown; pid?: unknown } | null {
  // 只读两个字段的最小解析，不 import browserUse（守护进程保持轻）；
  // 字段口径与 browserUse.BrowserLaunchRecord 一致。
  try {
    const rec = JSON.parse(readFileSync(join(home, "browser-launched.json"), "utf-8")) as Record<string, unknown>;
    return { egress_proxy_port: rec["egress_proxy_port"], pid: rec["pid"] };
  } catch {
    return null;
  }
}

function tokenEquals(candidate: string, expected: string): boolean {
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export interface RunBrowserEgressDaemonOptions {
  orphanCheckMs?: number | undefined;
  orphanGraceMs?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** 记录写好/监听就绪时回调（测试与 start 探活共用口径）。 */
  onReady?: ((rec: BrowserEgressDaemonRecord) => void) | undefined;
}

/**
 * 守护进程本体（serve）：监听代理+控制通道、写记录、等停止信号/
 * 控制 stop/孤儿回收。端口被占或已有活守护进程时返回 1 且不碰
 * 已有记录（fail-closed）；正常停返回 0 并清自己的记录。
 */
export async function runBrowserEgressProxyDaemon(
  home: string,
  port: number,
  opts: RunBrowserEgressDaemonOptions = {},
): Promise<number> {
  const existing = readBrowserEgressDaemonRecord(home);
  if (existing && existing.pid !== process.pid && isPidAlive(existing.pid)) {
    const alive = await probeBrowserEgressProxy(existing.port);
    process.stderr.write(
      alive
        ? `浏览器出口代理守护进程已在运行（pid ${existing.pid}、端口 ${existing.port}），不重复启动。\n`
        : `浏览器出口代理守护进程记录在（pid ${existing.pid}、端口 ${existing.port}）但探针不通，不覆盖记录（fail-closed），请先 stop 处理。\n`,
    );
    return 1;
  }
  const proxy = new BrowserEgressProxy({ env: opts.env });
  try {
    await proxy.listen(port);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    process.stderr.write(
      `浏览器出口代理守护进程起不来（127.0.0.1:${port}${code ? `，${code}` : ""}）：端口可能被别的程序占了，已 fail-closed 退出、不动已有记录。\n`,
    );
    return 1;
  }
  const token = randomBytes(32).toString("base64url");
  let resolveStop: (() => void) | null = null;
  const stopped = new Promise<void>((resolvePromise) => { resolveStop = resolvePromise; });
  let stopping = false;
  const requestStop = (): void => {
    if (stopping) return;
    stopping = true;
    resolveStop?.();
  };
  const control: NetServer = createNetServer((socket: Socket) => {
    let buf = "";
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf-8");
      if (buf.length > 512) { socket.destroy(); return; }
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      const line = buf.slice(0, nl).trim();
      const m = /^stop\s+(\S+)$/.exec(line);
      if (m && tokenEquals(m[1]!, token)) {
        socket.end("ok\n", () => requestStop());
      } else {
        socket.end("denied\n");
      }
    });
    socket.on("error", () => { /* 控制连接异常不拖垮守护进程 */ });
  });
  try {
    await new Promise<void>((resolvePromise, reject) => {
      control.once("error", reject);
      control.listen(0, "127.0.0.1", () => resolvePromise());
    });
  } catch (err) {
    await proxy.close().catch(() => {});
    process.stderr.write(`浏览器出口代理守护进程控制通道起不来，已 fail-closed 退出：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
  const controlAddr = control.address();
  const controlPort = controlAddr && typeof controlAddr !== "string" ? controlAddr.port : 0;
  const rec: BrowserEgressDaemonRecord = {
    pid: process.pid,
    port: proxy.port,
    control_port: controlPort,
    token,
    started_at: new Date().toISOString(),
  };
  // 第 87 批写记录前复检 + 第 88 批记录锁：复检与写记录在记录
  // 锁内一气呵成（与另一份 serve 的发布、stop/ensure 的清记录
  // 互斥），双开 serve 毫秒窗口关闭——先发布者是赢家，输家在
  // 发布点看见赢家活记录就确定性自退、不覆盖，不再靠孤儿周期
  // 兜底。同进程嵌入时 pid 相同，靠探针区分是另一份在跑的
  // serve 还是陈旧记录（探针在锁内、≤1 秒，记录锁持有者本就
  // 只有毫秒级临界区）。拿不到记录锁 fail-closed 退出、不写记录。
  let releaseRecordLock: () => void;
  try {
    releaseRecordLock = await acquireDirLock(home, browserEgressDaemonRecordLockPath(home), {
      waitMs: 10_000,
      holdMs: 30_000,
      staleFallbackMs: 30_000,
      timeoutMessage: "记录锁等待超时",
    });
  } catch {
    control.close();
    await proxy.close().catch(() => {});
    process.stderr.write("浏览器出口代理守护进程记录锁被占用且超时，已 fail-closed 退出、不写记录。\n");
    return 1;
  }
  try {
    const raced = readBrowserEgressDaemonRecord(home);
    if (raced && isPidAlive(raced.pid) && (raced.pid !== process.pid || await probeBrowserEgressProxy(raced.port))) {
      control.close();
      await proxy.close().catch(() => {});
      process.stderr.write(
        `浏览器出口代理守护进程已在运行（pid ${raced.pid}、端口 ${raced.port}），不重复启动、不覆盖记录。\n`,
      );
      return 1;
    }
    try {
      writeDaemonRecord(home, rec);
    } catch (err) {
      control.close();
      await proxy.close().catch(() => {});
      process.stderr.write(`浏览器出口代理守护进程记录写不进 ${home}，已 fail-closed 退出：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  } finally {
    releaseRecordLock();
  }
  opts.onReady?.(rec);
  const onSignal = (): void => requestStop();
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  const orphanCheckMs = opts.orphanCheckMs ?? EGRESS_DAEMON_ORPHAN_CHECK_MS;
  const orphanGraceMs = opts.orphanGraceMs ?? EGRESS_DAEMON_ORPHAN_GRACE_MS;
  let orphanSince: number | null = null;
  const orphanTimer = setInterval(() => {
    const cur = readBrowserEgressDaemonRecord(home);
    if (!cur || cur.token !== token) { requestStop(); return; } // 被取代/记录被清：退，不占端口。
    const browserRecord = readBrowserRecordForOrphanCheck(home);
    const browserPid = browserRecord && typeof browserRecord.pid === "number" ? browserRecord.pid : null;
    const orphaned = egressDaemonOrphaned({
      daemonPort: proxy.port,
      browserRecord,
      browserPidAlive: browserPid !== null && isPidAlive(browserPid),
    });
    if (!orphaned) { orphanSince = null; return; }
    orphanSince ??= Date.now();
    if (Date.now() - orphanSince >= orphanGraceMs) requestStop();
  }, orphanCheckMs);
  orphanTimer.unref?.();
  try {
    await stopped;
  } finally {
    clearInterval(orphanTimer);
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    await new Promise<void>((resolvePromise) => control.close(() => resolvePromise()));
    await proxy.close().catch(() => {});
    await clearDaemonRecordIfOwn(home, token);
  }
  return 0;
}

const USAGE = `用法（隐藏子命令，供自启浏览器出口代理守护进程用）：
  nyra ${BROWSER_EGRESS_PROXY_COMMAND} start [--port N] [--home DIR]   确保守护进程在跑（没有就 detached 启动）
  nyra ${BROWSER_EGRESS_PROXY_COMMAND} stop [--home DIR]               关守护进程（核对身份，不按 pid 裸杀）
  nyra ${BROWSER_EGRESS_PROXY_COMMAND} status [--home DIR]             看守护进程是否在跑
  nyra ${BROWSER_EGRESS_PROXY_COMMAND} serve [--port N] [--home DIR]   守护进程本体（前台，start 自动 spawn 它）`;

/** 隐藏子命令分发（entry.ts/cli.ts 拦截后调这里；args 不含命令名本身）。 */
export async function browserEgressProxyMain(args: string[], home: string): Promise<number> {
  const action = args[0];
  let port = 0;
  let effectiveHome = home;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--port") {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 0 || n > 65535) {
        process.stderr.write("错误：--port 后面要跟 0-65535 的端口号（0=随机）\n");
        return 2;
      }
      port = n;
    } else if (a === "--home") {
      const value = args[++i];
      if (!value) {
        process.stderr.write("错误：--home 后面要跟家目录路径\n");
        return 2;
      }
      effectiveHome = value;
    } else {
      process.stderr.write(`错误：不认识的参数：${a}\n${USAGE}\n`);
      return 2;
    }
  }
  try {
    switch (action) {
      case "serve":
        return await runBrowserEgressProxyDaemon(effectiveHome, port);
      case "start": {
        const ensured = await ensureBrowserEgressDaemon(effectiveHome, { port: port === 0 ? undefined : port });
        process.stdout.write(
          `${ensured.created ? "已启动" : "已在运行"}：浏览器出口代理守护进程（端口 ${ensured.port}、pid ${ensured.pid}）\n`,
        );
        return 0;
      }
      case "stop": {
        const result = await stopBrowserEgressDaemon(effectiveHome);
        process.stdout.write(result.message + "\n");
        return 0;
      }
      case "status": {
        const rec = readBrowserEgressDaemonRecord(effectiveHome);
        if (!rec) {
          process.stdout.write("浏览器出口代理守护进程没在跑（没有记录）\n");
          return 1;
        }
        const alive = isPidAlive(rec.pid) && await probeBrowserEgressProxy(rec.port);
        process.stdout.write(
          alive
            ? `浏览器出口代理守护进程在跑（端口 ${rec.port}、pid ${rec.pid}，自 ${rec.started_at}）\n`
            : `浏览器出口代理守护进程记录在（端口 ${rec.port}、pid ${rec.pid}）但探针不通（陈旧或被占，stop 可清理）\n`,
        );
        return alive ? 0 : 1;
      }
      default:
        process.stderr.write(`${USAGE}\n`);
        return 2;
    }
  } catch (err) {
    process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** entry/cli 拦截判定：第一个参数就是隐藏子命令才算（与公开子命令同口径）。 */
export function isBrowserEgressProxyCommand(argv: string[]): boolean {
  return argv[0] === BROWSER_EGRESS_PROXY_COMMAND;
}

/** 给 entry.ts 用：命中隐藏子命令就跑并回退出码，否则 null 走原入口。 */
export async function tryBrowserEgressProxyCommand(argv: string[]): Promise<number | null> {
  if (!isBrowserEgressProxyCommand(argv)) return null;
  return browserEgressProxyMain(argv.slice(1), resolveHome());
}
