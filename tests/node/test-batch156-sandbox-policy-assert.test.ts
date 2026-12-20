// 第156批守卫：Seatbelt/Job Object/工具级/e2b/MCP spawn 前统一 assert（155 批残余）。
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { defaultSandboxPolicy, SandboxPolicyError } from "../../src/sandboxPolicy.ts";
import { assertResolvedSandboxPolicy, resolveSandboxBackend } from "../../src/sandbox.ts";
import { runSeatbelt } from "../../src/seatbelt.ts";
import { runWindowsSandboxed } from "../../src/windowsSandbox.ts";
import { runExecDaemonSandboxed, type ResolvedSandbox } from "../../src/execDaemonSandbox.ts";
import { sandboxedMcpSpawnArgs } from "../../src/mcp.ts";
import { resolveSandbox } from "../../src/config.ts";

const gpuDeny = { ...defaultSandboxPolicy("workspace-write", false), gpu: "deny" as const };

describe("batch156 sandbox policy assert everywhere", () => {
  test("resolveSandboxBackend 带生效声明与显式标记；非法声明 fail-closed", () => {
    const prev = process.env["NYRA_SANDBOX_POLICY"];
    try {
      delete process.env["NYRA_SANDBOX_POLICY"];
      const plain = resolveSandboxBackend({}, "local");
      expect(plain.policyExplicit).toBe(false);
      expect(plain.policy.gpu).toBe("unspecified");
      const explicit = resolveSandboxBackend({ sandbox_policy: { gpu: "deny" } }, "local");
      expect(explicit.policyExplicit).toBe(true);
      expect(explicit.policy.gpu).toBe("deny");
      process.env["NYRA_SANDBOX_POLICY"] = "gpu=deny";
      expect(resolveSandboxBackend({}, "local").policyExplicit).toBe(true);
      delete process.env["NYRA_SANDBOX_POLICY"];
      expect(() => resolveSandboxBackend({ sandbox_policy: { gpu: "maybe" } }, "local")).toThrow("非法值");
    } finally {
      if (prev === undefined) delete process.env["NYRA_SANDBOX_POLICY"]; else process.env["NYRA_SANDBOX_POLICY"] = prev;
    }
  });

  test("assertResolved：工具级默认派生不阻断，显式声明兑现不了拒绝；OS 后端一律校验", () => {
    const toolDefault = resolveSandboxBackend({}, "local");
    expect(() => assertResolvedSandboxPolicy(toolDefault)).not.toThrow();
    const toolExplicit = resolveSandboxBackend({ sandbox_policy: { gpu: "deny" } }, "local");
    expect(() => assertResolvedSandboxPolicy(toolExplicit)).toThrow(SandboxPolicyError);
    const bwrap = resolveSandboxBackend(
      { sandbox_policy: { gpu: "deny" } }, "bwrap",
      { platform: "linux", bwrapAvailable: true },
    );
    expect(() => assertResolvedSandboxPolicy(bwrap)).toThrow("fail-closed");
    const seatbelt = resolveSandboxBackend({}, "seatbelt", { platform: "darwin", seatbeltAvailable: true });
    expect(() => assertResolvedSandboxPolicy(seatbelt)).not.toThrow();
  });

  test("runSeatbelt/runWindowsSandboxed spawn 前 assert 先于可用性检查", async () => {
    await expect(runSeatbelt("echo hi", {
      workdir: tmpdir(), mode: "workspace-write", allowNet: false, policy: gpuDeny,
    })).rejects.toThrow(SandboxPolicyError);
    await expect(runWindowsSandboxed("echo hi", {
      workdir: tmpdir(), mode: "workspace-write", allowNet: false, policy: gpuDeny,
    })).rejects.toThrow(SandboxPolicyError);
    // requireKernel：jobobject 网络/文件只有工具级，默认声明也拒绝。
    await expect(runWindowsSandboxed("echo hi", {
      workdir: tmpdir(), mode: "workspace-write", allowNet: false, requireKernelPolicy: true,
    })).rejects.toThrow("内核级");
  });

  test("execDaemon 分发：显式 gpu=deny 在联网预检/runner 之前拒绝", async () => {
    const resolved: ResolvedSandbox = {
      backend: "jobobject", requested: "jobobject", mode: "workspace-write",
      level: "jobobject", allowNet: false, bwrapAvailable: false, jobObjectAvailable: true,
      policy: gpuDeny, policyExplicit: true,
    };
    const err = await runExecDaemonSandboxed(resolved, "curl https://example.com", {
      workdir: tmpdir(), timeoutMs: 5000, signal: new AbortController().signal, onStream: () => {},
    }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxPolicyError);
  });

  test("MCP spawn 参数：有完整解析结果时 assert，兑现不了拒绝启动", () => {
    const resolved = resolveSandboxBackend(
      { sandbox_policy: { gpu: "deny" } }, "bwrap",
      { platform: "linux", bwrapAvailable: true },
    );
    expect(() => sandboxedMcpSpawnArgs(
      { name: "x", command: "node", args: [] },
      { backend: "bwrap", mode: "workspace-write", allowNet: false, resolved },
      tmpdir(),
    )).toThrow(SandboxPolicyError);
    // 无完整解析结果保持旧行为（纯函数调用方）。
    const argv = sandboxedMcpSpawnArgs(
      { name: "x", command: "node", args: [] },
      { backend: "local", mode: "workspace-write", allowNet: false },
      tmpdir(),
    );
    expect(argv[0]).toBe("node");
  });

  test("config.resolveSandbox 透传 sandbox_policy 原样值", () => {
    expect(resolveSandbox({ sandbox_policy: { gpu: "deny" } }).policy).toEqual({ gpu: "deny" });
    expect(resolveSandbox({}).policy).toBeUndefined();
  });
});
