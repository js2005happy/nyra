// tests/node/test-batch77-windows-pin.test.ts — 第 77 批子任务 E：
// 第 72 批 windows CI 11 errors 的守卫。根因：当时 commit 解析用
// --show-toplevel 输出与 realpathSync(dir) 做字符串相等比较，
// Windows 上 git 输出正斜杠长名路径、dir 常是反斜杠 8.3 短名
// （RUNNER~1），两侧拼写不归一恒判不等，commit pin 一律解析为
// null（插件 pin 不记/不清、市场声明 commit 核实不了、git 来源
// 安装被拒）。修复：改问 git --is-inside-work-tree --show-prefix
// 自报是否仓库根，不再比路径拼写；git 子进程 env 补 Windows
// 家目录变量（USERPROFILE/HOMEDRIVE/HOMEPATH）。
// 本地 Linux 无法跑 windows：用模拟 Windows 形态输入（CRLF 行尾、
// 子目录 prefix、裸仓库）证明判定层，另用真 git 仓库验根/子目录/
// 非 git 三态（windows CI 上同文件会真跑这部分）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideCommitPin, normalizeCommitSha } from "../../src/pluginPin.ts";
import {
  gitHeadCommitAsync, gitProcessEnv, parseGitRepoRootProbe,
} from "../../src/plugins.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";

test("Batch77WinPin.test_repo_root_probe_windows_forms", () => {
  // 仓库根：prefix 为空行，LF / CRLF 都认。
  expect(parseGitRepoRootProbe("true\n\n")).toBe(true);
  expect(parseGitRepoRootProbe("true\r\n\r\n")).toBe(true);
  // 子目录：prefix 非空，父仓库 commit 不冒充子目录 pin。
  expect(parseGitRepoRootProbe("true\nsub/\n")).toBe(false);
  expect(parseGitRepoRootProbe("true\r\nbots/demo-bot/\r\n")).toBe(false);
  // 裸仓库不是工作树根。
  expect(parseGitRepoRootProbe("false\n\n")).toBe(false);
  expect(parseGitRepoRootProbe("false\r\n\r\n")).toBe(false);
  // 形状不对一律 fail-closed，不猜。
  expect(parseGitRepoRootProbe("")).toBe(false);
  expect(parseGitRepoRootProbe("true")).toBe(false);
  expect(parseGitRepoRootProbe("true\n")).toBe(false);
  expect(parseGitRepoRootProbe("fatal: not a git repository\n")).toBe(false);
});

test("Batch77WinPin.test_commit_sha_crlf_and_case", () => {
  // Windows git 输出带 CRLF；大写 hex 归一小写。
  expect(normalizeCommitSha(`${SHA}\r\n`)).toBe(SHA);
  expect(normalizeCommitSha(`  ${SHA.toUpperCase()}\r\n`)).toBe(SHA);
  expect(normalizeCommitSha(`${SHA}\rjunk`)).toBeNull();
  // pin 比对不因 CRLF 误判不一致（误判会拒绝合法重装）。
  expect(decideCommitPin(SHA, `${SHA}\r\n`).action).toBe("match");
  // 不一致仍拒绝，清 pin 仍拒绝（安全断言不放松）。
  expect(decideCommitPin(SHA, "b".repeat(40)).action).toBe("reject");
  expect(decideCommitPin(SHA, null).action).toBe("reject");
});

test("Batch77WinPin.test_git_process_env_windows_home_no_secrets", () => {
  const saved = {
    USERPROFILE: process.env.USERPROFILE,
    HOMEDRIVE: process.env.HOMEDRIVE,
    HOMEPATH: process.env.HOMEPATH,
    NYRA_B77_FAKE_KEY: process.env.NYRA_B77_FAKE_KEY,
  };
  process.env.USERPROFILE = "C:\\Users\\runneradmin";
  process.env.HOMEDRIVE = "C:";
  process.env.HOMEPATH = "\\Users\\runneradmin";
  process.env.NYRA_B77_FAKE_KEY = "do-not-leak-b77";
  try {
    const env = gitProcessEnv({ GIT_ALLOW_PROTOCOL: "https:ssh" });
    // Windows 家目录三变量进 git 子进程（找全局配置/safe.directory）。
    expect(env.USERPROFILE).toBe("C:\\Users\\runneradmin");
    expect(env.HOMEDRIVE).toBe("C:");
    expect(env.HOMEPATH).toBe("\\Users\\runneradmin");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GIT_ALLOW_PROTOCOL).toBe("https:ssh");
    // 密钥类变量仍不进子进程。
    expect(JSON.stringify(env)).not.toContain("do-not-leak-b77");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout.trim();
}

test("Batch77WinPin.test_git_head_commit_root_subdir_nongit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b77-repo-"));
  git(dir, ["init", "-q"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "v1"]);
  const head = git(dir, ["rev-parse", "HEAD"]);
  // 仓库根：async 解析出确切 commit（windows CI 上此断言
  // 正是第 72 批实败的那条链路）。
  expect(await gitHeadCommitAsync(dir)).toBe(head);
  expect(await gitHeadCommitAsync(dir)).toBe(head);
  // 子目录：父仓库 commit 不冒充，仍回 null。
  const sub = join(dir, "bots", "demo-bot");
  mkdirSync(sub, { recursive: true });
  expect(await gitHeadCommitAsync(sub)).toBeNull();
  expect(await gitHeadCommitAsync(sub)).toBeNull();
  // 非 git 目录：null（调用方按来源种类决定是否 fail-closed）。
  const plain = mkdtempSync(join(tmpdir(), "nyra-b77-plain-"));
  expect(await gitHeadCommitAsync(plain)).toBeNull();
  expect(await gitHeadCommitAsync(plain)).toBeNull();
});
