// tests/node/test-batch75-jobobject-net.test.ts — 第 75 批守卫：
// execDaemon jobobject 分支联网拦截（74 批登记）。
//
// 锁的口径（与 shell 工具 jobobject 分支一致）：
//   · allowNet=false 时已知联网工具在进 PowerShell 前被拒，命令未执行、
//     未降级裸奔；localhost/127.0.0.1 回环豁免；certutil 仅 -urlcache 拦
//   · allowNet=true / 非联网命令不拦（继续走到 runner 本体）
//   · 判定落在 windowsSandbox.ts（daemon 不引 tools.ts），与 tools.ts
//     那份同名函数 parity 逐字一致，防两份口径漂移
//   · 诚实边界：命令名黑名单非内核级拦截；Windows 真机未在本机验，
//     本文件只验纯判定 + 分支接线（非 win32 上以「找不到 PowerShell」
//     证明命令已越过拦截、走到 runner），真跑靠 CI Windows 任务
import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import {
  checkJobObjectNetworkDenied, runWindowsSandboxed,
  JobObjectNetworkDeniedError,
} from "../../src/windowsSandbox.ts";
import { checkJobObjectNetworkDenied as shellCheck } from "../../src/tools.ts";
import {
  runExecDaemonSandboxed, type ResolvedSandbox,
} from "../../src/execDaemonSandbox.ts";
import { defaultSandboxPolicy } from "../../src/sandboxPolicy.ts";

const WIN = process.platform === "win32";

// parity 语料：拦与放行、回环、分隔符、嵌套 shell、路径/大小写、
// certutil 特例、混合目标、既有口径的边角（[::1] 等不另行放宽）。
const CORPUS = [
  "curl https://example.com",
  "curl example.com",
  "wget https://example.com/x.tar.gz",
  "nc example.com 80",
  "ncat example.com 443",
  "bitsadmin /transfer j https://example.com/a C:\\a",
  "certutil -urlcache https://example.com x",
  "certutil -hashfile foo SHA256",
  "powershell -Command \"iwr https://example.com\"",
  "pwsh -c \"Invoke-RestMethod https://example.com\"",
  "cmd /c curl https://example.com",
  "Invoke-WebRequest -Uri https://example.com",
  "irm https://example.com",
  "Start-BitsTransfer -Source https://example.com/a -Destination C:\\a",
  "C:\\Windows\\System32\\curl.exe https://example.com",
  "CURL.EXE https://example.com",
  "echo ok; curl https://example.com",
  "echo ok && wget https://example.com",
  "type x.txt | nc example.com 80",
  "curl http://localhost:3000/x",
  "curl http://127.0.0.1:8080",
  "curl -o out.txt http://localhost:3000/x",
  "curl http://foo.localhost:3000/x",
  "nc localhost 8080",
  "Invoke-WebRequest -Uri http://localhost:8080",
  "curl http://localhost:3000 https://example.com",
  "curl http://[::1]:8080/x",
  "nc ::1 8080",
  "curl --version",
  "echo hello",
  "echo curl",
  "dir C:\\work",
  "",
];

test("batch75: 判定与 shell 工具同名函数 parity 逐字一致", () => {
  for (const cmd of CORPUS) {
    expect(checkJobObjectNetworkDenied(cmd)).toBe(shellCheck(cmd));
  }
});

test("batch75: 外网工具被拦（工具集/路径/分隔符/嵌套 shell）", () => {
  expect(checkJobObjectNetworkDenied("curl https://example.com")).toMatch("禁止联网工具 curl");
  expect(checkJobObjectNetworkDenied("wget https://example.com/x")).toMatch("禁止联网工具 wget");
  expect(checkJobObjectNetworkDenied("nc example.com 80")).toMatch("禁止联网工具 nc");
  expect(checkJobObjectNetworkDenied("ncat example.com 443")).toMatch("禁止联网工具 ncat");
  expect(checkJobObjectNetworkDenied("bitsadmin /transfer j https://example.com/a C:\\a")).toMatch("禁止联网工具 bitsadmin");
  expect(checkJobObjectNetworkDenied("certutil -urlcache https://example.com x")).toMatch("禁止联网工具 certutil");
  expect(checkJobObjectNetworkDenied("Invoke-WebRequest -Uri https://example.com")).toMatch("禁止联网工具 invoke-webrequest");
  expect(checkJobObjectNetworkDenied("irm https://example.com")).toMatch("禁止联网工具 irm");
  expect(checkJobObjectNetworkDenied("Start-BitsTransfer -Source https://example.com/a -Destination C:\\a")).toMatch("禁止联网工具 start-bitstransfer");
  expect(checkJobObjectNetworkDenied("powershell -Command \"iwr https://example.com\"")).toMatch("禁止联网工具 iwr");
  expect(checkJobObjectNetworkDenied("cmd /c curl https://example.com")).toMatch("禁止联网工具 curl");
  expect(checkJobObjectNetworkDenied("C:\\Windows\\System32\\curl.exe https://example.com")).toMatch("禁止联网工具 curl");
  expect(checkJobObjectNetworkDenied("echo ok; curl https://example.com")).toMatch("禁止联网工具 curl");
  expect(checkJobObjectNetworkDenied("echo ok && wget https://example.com")).toMatch("禁止联网工具 wget");
  // 回环与外网混合仍拦（豁免只对纯回环）。
  expect(checkJobObjectNetworkDenied("curl http://localhost:3000 https://example.com")).toMatch("禁止联网工具 curl");
  // 拒绝文案与 shell 一字不差（含放行指引）。
  expect(checkJobObjectNetworkDenied("curl https://example.com")).toBe(
    "断网沙箱（Job Object）下禁止联网工具 curl（allowNet=false；本地回环除外）。如需联网请放开网络（--sandbox-allow-net）或改回 --sandbox local",
  );
});

test("batch75: 回环豁免与非联网用法放行", () => {
  expect(checkJobObjectNetworkDenied("curl http://localhost:3000/x")).toBeNull();
  expect(checkJobObjectNetworkDenied("curl http://127.0.0.1:8080")).toBeNull();
  expect(checkJobObjectNetworkDenied("curl -o out.txt http://localhost:3000/x")).toBeNull();
  expect(checkJobObjectNetworkDenied("curl http://foo.localhost:3000/x")).toBeNull();
  expect(checkJobObjectNetworkDenied("nc localhost 8080")).toBeNull();
  expect(checkJobObjectNetworkDenied("Invoke-WebRequest -Uri http://localhost:8080")).toBeNull();
  expect(checkJobObjectNetworkDenied("curl --version")).toBeNull();
  expect(checkJobObjectNetworkDenied("certutil -hashfile foo SHA256")).toBeNull();
  expect(checkJobObjectNetworkDenied("echo hello")).toBeNull();
  expect(checkJobObjectNetworkDenied("echo curl")).toBeNull();
});

test("batch75: runner allowNet=false 在找 PowerShell 前拒绝（命令未执行）", async () => {
  // 拒绝先于 PowerShell 探测：任何平台都应是联网拒绝，而不是启动失败。
  const err = await runWindowsSandboxed("curl https://example.com", {
    workdir: tmpdir(), mode: "workspace-write", allowNet: false,
  }).then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(JobObjectNetworkDeniedError);
  expect(String((err as Error).message)).toMatch("禁止联网工具 curl");
  expect(String((err as Error).message)).not.toMatch("找不到 PowerShell");
});

test("batch75: runner allowNet=false 回环/非联网不拦，allowNet=true 不拦", async () => {
  if (WIN) return; // 真机上会真跑 curl/echo，真跑口径由 CI 既有 shell 测试覆盖
  // 非 win32 无 PowerShell：走到「找不到 PowerShell」即证明已越过拦截。
  await expect(runWindowsSandboxed("curl http://localhost:3000/x", {
    workdir: tmpdir(), mode: "workspace-write", allowNet: false,
  })).rejects.toThrow("找不到 PowerShell");
  await expect(runWindowsSandboxed("echo hello", {
    workdir: tmpdir(), mode: "workspace-write", allowNet: false,
  })).rejects.toThrow("找不到 PowerShell");
  await expect(runWindowsSandboxed("curl https://example.com", {
    workdir: tmpdir(), mode: "workspace-write", allowNet: true,
  })).rejects.toThrow("找不到 PowerShell");
  // 不传 allowNet 是既有调用方口径（shell 上游已预检），不二次拦。
  await expect(runWindowsSandboxed("curl https://example.com", {
    workdir: tmpdir(), mode: "workspace-write",
  })).rejects.toThrow("找不到 PowerShell");
});

function jobobjectResolved(allowNet: boolean): ResolvedSandbox {
  return {
    backend: "jobobject", requested: "jobobject", mode: "workspace-write",
    level: "jobobject", allowNet, bwrapAvailable: false, jobObjectAvailable: true,
    policy: defaultSandboxPolicy("workspace-write", allowNet), policyExplicit: false,
  };
}

function daemonOpts() {
  // timeoutMs 8000 → 沙箱内层超时 = 8 + 5 秒宽限 = 13s；原先 5000 只给 10s，
  // Windows CI 上 PowerShell 启动 + Add-Type 编译 C# 很容易吃掉大半，实测多次 10.15s 就被判超时
  return {
    workdir: tmpdir(), timeoutMs: 8000,
    signal: new AbortController().signal,
    onStream: () => {},
  };
}

test("batch75: daemon jobobject + allowNet=false 拒绝联网工具（未执行/未裸奔）", async () => {
  const err = await runExecDaemonSandboxed(
    jobobjectResolved(false), "curl https://example.com", daemonOpts(),
  ).then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  const message = String((err as Error).message);
  expect(message).toMatch("禁止联网工具 curl");
  expect(message).toMatch("命令未执行（未降级为裸奔）");
  // 预检在 runner 之前：不该报启动失败，也不该包装成执行失败。
  expect(message).not.toMatch("沙箱启动失败");
  expect(message).not.toMatch("沙箱执行失败");
  expect(message).not.toMatch("找不到 PowerShell");
  // 分隔符后的第二段同样拦（daemon 命令整段判定，与 shell 同口径）。
  await expect(runExecDaemonSandboxed(
    jobobjectResolved(false), "echo ok; wget https://example.com", daemonOpts(),
  )).rejects.toThrow("禁止联网工具 wget");
});

test("batch75: daemon jobobject 回环/非联网/allowNet=true 不拦", async () => {
  if (WIN) {
    // 真机：非联网命令真跑通；回环/外网 curl 不在本测试真发请求。
    const ok = await runExecDaemonSandboxed(jobobjectResolved(false), "echo hi-job-net", daemonOpts());
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain("hi-job-net");
    return;
  }
  // 非 win32：越过拦截后 runner 报找不到 PowerShell（包装为启动失败），
  // 且不含联网拒绝文案——证明没被黑名单误拦。
  for (const [allowNet, cmd] of [
    [false, "curl http://localhost:3000/x"],
    [false, "echo hello"],
    [true, "curl https://example.com"],
  ] as const) {
    const err = await runExecDaemonSandboxed(
      jobobjectResolved(allowNet), cmd, daemonOpts(),
    ).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const message = String((err as Error).message);
    expect(message).not.toMatch("禁止联网工具");
    expect(message).toMatch("找不到 PowerShell");
  }
});

test("batch75: 联网黑名单只挂 jobobject 分支（工具级不走此分发）", async () => {
  const toolLevel: ResolvedSandbox = {
    backend: "local", requested: "local", mode: "workspace-write",
    level: "tool-level", allowNet: false, bwrapAvailable: false,
    policy: defaultSandboxPolicy("workspace-write", false), policyExplicit: false,
  };
  const err = await runExecDaemonSandboxed(
    toolLevel, "curl https://example.com", daemonOpts(),
  ).then(() => null, (e: unknown) => e);
  expect(String((err as Error).message)).toMatch("不走 OS 沙箱分发");
  expect(String((err as Error).message)).not.toMatch("禁止联网工具");
});
