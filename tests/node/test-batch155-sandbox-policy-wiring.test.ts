// 第155批守卫：沙箱策略声明接 config/环境变量 + bwrap spawn 前 assert + inspect sandbox 只读面。
import { describe, expect, test } from "bun:test";
import { defaultSandboxPolicy, parseSandboxPolicyDeclaration, parseSandboxPolicySpec } from "../../src/sandboxPolicy.ts";
import { getSandboxStatus, resolveSandboxPolicy, runSandboxed } from "../../src/sandbox.ts";
import { DANGEROUS_KEYS } from "../../src/configSecurity.ts";
import { INSPECT_CAPABILITIES, inspectSandbox } from "../../src/inspectCli.ts";

describe("batch155 sandbox policy wiring", () => {
  test("声明解析：对象覆盖、未知维度/非法值拒绝", () => {
    const base = defaultSandboxPolicy("workspace-write", false);
    expect(parseSandboxPolicyDeclaration({ gpu: "deny" }, base).gpu).toBe("deny");
    expect(parseSandboxPolicyDeclaration(undefined, base)).toEqual(base);
    expect(() => parseSandboxPolicyDeclaration({ net: "deny" }, base)).toThrow("未知维度");
    expect(() => parseSandboxPolicyDeclaration({ network: "maybe" }, base)).toThrow("非法值");
    expect(() => parseSandboxPolicyDeclaration("deny", base)).toThrow("须为对象");
  });
  test("串解析：network=deny,gpu=deny；重复/缺等号拒绝", () => {
    const base = defaultSandboxPolicy("workspace-write", true);
    const d = parseSandboxPolicySpec("network=deny, gpu=deny", base);
    expect(d.network).toBe("deny"); expect(d.gpu).toBe("deny");
    expect(() => parseSandboxPolicySpec("gpu=deny,gpu=allow", base)).toThrow("重复");
    expect(() => parseSandboxPolicySpec("gpu", base)).toThrow("维度=值");
  });
  test("resolveSandboxPolicy：config 覆盖 + 环境变量再覆盖；status 带自选声明与缺口", () => {
    const prev = process.env["NYRA_SANDBOX_POLICY"];
    try {
      delete process.env["NYRA_SANDBOX_POLICY"];
      expect(resolveSandboxPolicy({ sandbox_policy: { gpu: "deny" } }, "workspace-write", false).gpu).toBe("deny");
      process.env["NYRA_SANDBOX_POLICY"] = "network=allow";
      expect(resolveSandboxPolicy({ sandbox_policy: { gpu: "deny" } }, "workspace-write", false).network).toBe("allow");
      delete process.env["NYRA_SANDBOX_POLICY"];
      const st = getSandboxStatus({ sandbox_policy: { gpu: "deny" } });
      expect(st.policy.gpu).toBe("deny");
      expect(st.policyGaps.some((g) => g.dimension === "gpu")).toBe(true);
    } finally {
      if (prev === undefined) delete process.env["NYRA_SANDBOX_POLICY"]; else process.env["NYRA_SANDBOX_POLICY"] = prev;
    }
  });
  test("sandbox_policy 进危险键清单（导入须显式放行）", () => {
    expect(DANGEROUS_KEYS).toContain("sandbox_policy");
  });
  test("inspect sandbox：14 项能力含 sandbox，gpu=deny 缺口明示，非法 level 拒绝", async () => {
    expect(INSPECT_CAPABILITIES).toHaveLength(15);
    const out = await inspectSandbox({ level: "bwrap", policy: "gpu=deny" });
    expect(out).toContain("有缺口");
    expect(out).toContain("gpu");
    await expect(inspectSandbox({ level: "nope" })).rejects.toThrow("--level 非法");
  });
  test("runSandboxed spawn 前 assert：gpu=deny 在 bwrap 可用时拒绝启动", async () => {
    const st = getSandboxStatus({});
    if (!st.bwrapAvailable) return; // 无 bwrap 先报不可用，assert 路径由 inspect/单元覆盖
    await expect(runSandboxed("echo hi", {
      workdir: process.cwd(), allowNet: false, mode: "workspace-write",
      policy: { ...defaultSandboxPolicy("workspace-write", false), gpu: "deny" },
    })).rejects.toThrow("fail-closed");
  });
});
