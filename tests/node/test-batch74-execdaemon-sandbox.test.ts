// tests/node/test-batch74-execdaemon-sandbox.test.ts — 第 74 批守卫：
// execDaemon 沙箱化（66 批登记）。
//
// 锁的口径（与 shell 工具一致，见 src/execDaemonSandbox.ts 口径表）：
//   · 默认 auto：Linux+bwrap → bwrap；macOS+Seatbelt → seatbelt；
//     Windows（即使 Job Object 可用）/无后端 → 工具级降级 + 提示
//   · 显式 OS 后端不可用 → 构造期 fail-closed 抛错，绝不裸奔
//   · 显式 local / auto+danger → 工具级（操作者显式选择）
//   · allowedRoots/token/超时语义不变；env 白名单（密钥不进沙箱）
//   · OS 沙箱下写面收进 workdir、read-only 真只读（工具级平台跳过断言）
import { test, expect } from "bun:test";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { startExecDaemon, ExecDaemonClient } from "../../src/execDaemon.ts";
import {
  resolveExecDaemonSandbox, execSandboxFallbackNotice,
} from "../../src/execDaemonSandbox.ts";

const SANDBOX_ENV = [
  "NYRA_SANDBOX", "ANGEL_SANDBOX",
  "NYRA_SANDBOX_MODE", "ANGEL_SANDBOX_MODE",
  "NYRA_SANDBOX_ALLOW_NET", "ANGEL_SANDBOX_ALLOW_NET",
  "E2B_API_KEY",
];

/** 清掉沙箱相关 env 跑 fn，跑完恢复（解析口径不受外部环境污染）。 */
async function withoutSandboxEnv<T>(fn: () => Promise<T> | T): Promise<T> {
  const saved = new Map(SANDBOX_ENV.map((k) => [k, process.env[k]]));
  for (const k of SANDBOX_ENV) delete process.env[k];
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const SLOW = process.platform === "win32" ? "ping -n 6 127.0.0.1 > NUL" : "sleep 5";
const ECHO_SECRET = process.platform === "win32"
  ? "echo secret=%NYRA74_TEST_SECRET%"
  : "echo secret=$NYRA74_TEST_SECRET";

test("batch74: auto 解析口径（bwrap/seatbelt/Windows 降级工具级）", async () => {
  await withoutSandboxEnv(() => {
    expect(resolveExecDaemonSandbox(undefined, { platform: "linux", bwrapAvailable: true }).level).toBe("bwrap");
    expect(resolveExecDaemonSandbox(undefined, { platform: "darwin", seatbeltAvailable: true }).level).toBe("seatbelt");
    // Windows auto 不自动选 Job Object（与 shell 同口径），降级工具级。
    const win = resolveExecDaemonSandbox(undefined, { platform: "win32", jobObjectAvailable: true });
    expect(win.level).toBe("tool-level");
    expect(execSandboxFallbackNotice(win)).toContain("工具级隔离");
    // 无 bwrap 的 Linux 同样降级 + 提示，不静默。
    const noBwrap = resolveExecDaemonSandbox(undefined, { platform: "linux", bwrapAvailable: false });
    expect(noBwrap.level).toBe("tool-level");
    expect(execSandboxFallbackNotice(noBwrap)).toContain("工具级隔离");
    // 显式 local 是操作者显式退出 OS 沙箱：工具级且不提示；
    // auto+danger 落工具级仍提示（与 shell 工具同条件）。
    const local = resolveExecDaemonSandbox({ backend: "local" }, { platform: "linux", bwrapAvailable: true });
    expect(local.level).toBe("tool-level");
    expect(execSandboxFallbackNotice(local)).toBeNull();
    const danger = resolveExecDaemonSandbox({ mode: "danger-full-access" }, { platform: "linux", bwrapAvailable: true });
    expect(danger.level).toBe("tool-level");
    expect(execSandboxFallbackNotice(danger)).toContain("工具级隔离");
    // 显式 jobobject 在 Windows 可用时真选它。
    expect(resolveExecDaemonSandbox(
      { backend: "jobobject" }, { platform: "win32", jobObjectAvailable: true },
    ).level).toBe("jobobject");
  });
});

test("batch74: 显式 OS 后端不可用 fail-closed 抛错（不降级裸奔）", async () => {
  await withoutSandboxEnv(async () => {
    expect(() => resolveExecDaemonSandbox(
      { backend: "bwrap" }, { platform: "linux", bwrapAvailable: false },
    )).toThrow();
    expect(() => resolveExecDaemonSandbox(
      { backend: "seatbelt" }, { platform: "linux", seatbeltAvailable: false },
    )).toThrow();
    expect(() => resolveExecDaemonSandbox(
      { backend: "jobobject" }, { platform: "win32", jobObjectAvailable: false },
    )).toThrow();
    expect(() => resolveExecDaemonSandbox(
      { backend: "bwrap", mode: "danger-full-access" }, { platform: "linux", bwrapAvailable: true },
    )).toThrow();
    // e2b 没配 key 解析即抛；配了 key 也未接线、构造期拒（不回落本机）。
    expect(() => resolveExecDaemonSandbox({ backend: "e2b" })).toThrow();
    process.env.E2B_API_KEY = "test-key-not-real";
    try {
      expect(() => resolveExecDaemonSandbox({ backend: "e2b" })).toThrow("未接线");
    } finally {
      delete process.env.E2B_API_KEY;
    }
    // daemon 构造期同样抛错、不监听。
    await expect(startExecDaemon({
      sandbox: { backend: "bwrap" },
      sandboxProbe: { platform: "linux", bwrapAvailable: false },
    })).rejects.toThrow();
  });
});

test("batch74: 默认 daemon 命令真跑通 + env 白名单 + token 仍拦", async () => {
  await withoutSandboxEnv(async () => {
    process.env.NYRA74_TEST_SECRET = "should-not-leak";
    const d = await startExecDaemon();
    try {
      expect(d.sandbox.requested).toBe("auto");
      expect(["bwrap", "seatbelt", "tool-level"]).toContain(d.sandbox.level);
      const c = new ExecDaemonClient({ port: d.port, token: d.token });
      const ok = await c.run("echo hi-sandboxed");
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout).toContain("hi-sandboxed");
      const secret = await c.run(ECHO_SECRET);
      expect(secret.stdout).not.toContain("should-not-leak");
      const bad = new ExecDaemonClient({ port: d.port, token: "definitely-wrong" });
      const denied = await bad.run("echo should-not-run");
      expect(denied.exitCode).toBeNull();
      expect(String(denied.error)).toContain("token");
      expect(denied.stdout).toBe("");
    } finally {
      await d.close();
      delete process.env.NYRA74_TEST_SECRET;
    }
  });
}, 30000);

test("batch74: 显式 local 工具级真跑通 + env 白名单", async () => {
  await withoutSandboxEnv(async () => {
    process.env.NYRA74_TEST_SECRET = "should-not-leak";
    const d = await startExecDaemon({ sandbox: { backend: "local" } });
    try {
      expect(d.sandbox.level).toBe("tool-level");
      const c = new ExecDaemonClient({ port: d.port, token: d.token });
      const ok = await c.run("echo hi-local");
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout).toContain("hi-local");
      const secret = await c.run(ECHO_SECRET);
      expect(secret.stdout).not.toContain("should-not-leak");
    } finally {
      await d.close();
      delete process.env.NYRA74_TEST_SECRET;
    }
  });
}, 30000);

test("batch74: allowedRoots 语义不变 + OS 沙箱写面收进 workdir", async () => {
  await withoutSandboxEnv(async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra74-roots-"));
    const outside = join(homedir(), "nyra74-outside.txt");
    const d = await startExecDaemon({ allowedRoots: [dir] });
    try {
      const c = new ExecDaemonClient({ port: d.port, token: d.token });
      const outOfRoot = await c.run("echo x", { cwd: process.cwd() });
      expect(outOfRoot.exitCode).toBeNull();
      expect(String(outOfRoot.error)).toContain("白名单");
      if (process.platform !== "win32") {
        const inside = await c.run("echo inside > inside.txt; echo done", { cwd: dir });
        expect(inside.exitCode).toBe(0);
        expect(readFileSync(join(dir, "inside.txt"), "utf8")).toContain("inside");
        if (d.sandbox.level === "bwrap" || d.sandbox.level === "seatbelt") {
          // 写 workdir 外（home）被沙箱挡住：宿主机上不出现该文件。
          await c.run("echo x > $HOME/nyra74-outside.txt; echo attempted", { cwd: dir });
          expect(existsSync(outside)).toBe(false);
        }
      }
    } finally {
      await d.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { force: true });
    }
  });
}, 30000);

test("batch74: read-only 模式 OS 沙箱下真只读", async () => {
  await withoutSandboxEnv(async () => {
    if (process.platform === "win32") return; // auto 工具级，mode 不强制（与 shell 同）
    const dir = mkdtempSync(join(tmpdir(), "nyra74-ro-"));
    const d = await startExecDaemon({ sandbox: { mode: "read-only" } });
    try {
      if (d.sandbox.level !== "bwrap" && d.sandbox.level !== "seatbelt") return;
      const c = new ExecDaemonClient({ port: d.port, token: d.token });
      await c.run("echo y > ro.txt; echo attempted", { cwd: dir });
      expect(existsSync(join(dir, "ro.txt"))).toBe(false);
    } finally {
      await d.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}, 30000);

test("batch74: 沙箱下超时仍杀并立刻返回（timedOut 语义不变）", async () => {
  await withoutSandboxEnv(async () => {
    const d = await startExecDaemon();
    try {
      const c = new ExecDaemonClient({ port: d.port, token: d.token });
      const t0 = Date.now();
      const r = await c.run(SLOW, { timeoutMs: 600 });
      expect(r.timedOut).toBe(true);
      expect(r.error).toContain("超时被杀");
      expect(Date.now() - t0).toBeLessThan(4000);
      // 超时后名额归还，同一 daemon 还能跑下一条。
      const after = await c.run("echo after-timeout");
      expect(after.exitCode).toBe(0);
      expect(after.stdout).toContain("after-timeout");
    } finally {
      await d.close();
    }
  });
}, 30000);

test("batch74: cwd 不存在回 exit error 不执行（沙箱未启动）", async () => {
  await withoutSandboxEnv(async () => {
    const d = await startExecDaemon();
    try {
      const c = new ExecDaemonClient({ port: d.port, token: d.token });
      const r = await c.run("echo nope", { cwd: join(tmpdir(), "nyra74-no-such-dir-xyz") });
      expect(r.exitCode).toBeNull();
      expect(r.stdout).toBe("");
      expect(String(r.error).length).toBeGreaterThan(0);
      if (d.sandbox.level !== "tool-level") {
        expect(String(r.error)).toContain("工作目录不存在");
      }
    } finally {
      await d.close();
    }
  });
}, 30000);
