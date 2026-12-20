// 第 133 批守卫：统一沙箱策略层（声明/能力矩阵/缺口 fail-closed）。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  SANDBOX_CAPABILITY_MATRIX, SandboxPolicyError, assertSandboxPolicy,
  defaultSandboxPolicy, describeSandboxPolicy, sandboxCapabilityMatrixMarkdown,
  validateSandboxPolicy,
} from "../../src/sandboxPolicy.ts";
import { getSandboxStatus } from "../../src/sandbox.ts";

describe("batch133 sandbox policy", () => {
  test("默认声明由 mode+allowNet 派生，gpu 不认领", () => {
    expect(defaultSandboxPolicy("workspace-write", false)).toEqual({
      network: "deny", files: "workspace-write", credentials: "explicit-env",
      process: "isolated", gpu: "unspecified",
    });
    expect(defaultSandboxPolicy("read-only", true).network).toBe("allow");
    expect(defaultSandboxPolicy("danger-full-access", false)).toEqual({
      network: "allow", files: "unrestricted", credentials: "ambient",
      process: "host", gpu: "unspecified",
    });
  });

  test("bwrap 兑现默认声明；tool-level 进程维缺口明示", () => {
    const decl = defaultSandboxPolicy("workspace-write", false);
    expect(validateSandboxPolicy(decl, "bwrap")).toEqual({ ok: true, level: "bwrap", gaps: [] });
    const tool = validateSandboxPolicy(decl, "tool-level");
    expect(tool.ok).toBe(false);
    expect(tool.gaps.map((g) => g.dimension)).toEqual(["process"]);
    expect(describeSandboxPolicy(decl, "tool-level")).toContain("缺口：process");
  });

  test("gpu deny 任何后端都报缺口，assert fail-closed 抛错", () => {
    const decl = { ...defaultSandboxPolicy("workspace-write", false), gpu: "deny" as const };
    for (const level of ["bwrap", "seatbelt", "jobobject", "tool-level", "e2b", "none"] as const) {
      expect(validateSandboxPolicy(decl, level).gaps.some((g) => g.dimension === "gpu")).toBe(true);
    }
    expect(() => assertSandboxPolicy(decl, "bwrap")).toThrow(SandboxPolicyError);
    expect(() => assertSandboxPolicy(decl, "bwrap")).toThrow("不静默降级");
  });

  test("requireKernel：jobobject 网络/文件只有工具级，报缺口；不要求时可兑现", () => {
    const decl = defaultSandboxPolicy("workspace-write", false);
    expect(validateSandboxPolicy(decl, "jobobject").ok).toBe(true);
    const strict = validateSandboxPolicy(decl, "jobobject", { requireKernel: true });
    expect(strict.gaps.map((g) => g.dimension).sort()).toEqual(["credentials", "files", "network"]);
    expect(strict.gaps[0]!.verification).toBe("ci-only");
  });

  test("矩阵诚实性：Windows ci-only 真机未验、e2b 未接线、矩阵冻结", () => {
    expect(SANDBOX_CAPABILITY_MATRIX.jobobject.network.verification).toBe("ci-only");
    expect(SANDBOX_CAPABILITY_MATRIX.jobobject.files.note).toContain("真机未验");
    expect(SANDBOX_CAPABILITY_MATRIX.e2b.files.enforcement).toBe("none");
    expect(Object.isFrozen(SANDBOX_CAPABILITY_MATRIX)).toBe(true);
    expect(Object.isFrozen(SANDBOX_CAPABILITY_MATRIX.bwrap)).toBe(true);
  });

  test("status 带 policy/gaps，docs 矩阵与代码同源", () => {
    const s = getSandboxStatus({}, "local");
    expect(s.policy.network).toBe("deny");
    expect(s.policyGaps.map((g) => g.dimension)).toEqual(["process"]);
    expect(s.detail).toContain("策略 network=deny");
    const docs = readFileSync(new URL("../../docs/sandbox.md", import.meta.url), "utf-8");
    expect(docs).toContain(sandboxCapabilityMatrixMarkdown());
    expect(docs).toContain("Windows 真机未验");
  });
});
