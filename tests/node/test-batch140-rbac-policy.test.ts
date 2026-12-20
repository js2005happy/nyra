// tests/node/test-batch140-rbac-policy.test.ts — 第 140 批守卫。
import { test, expect } from "bun:test";
import {
  DEFAULT_PERMISSION_MATRIX, validatePermissionMatrix, canDo,
  validateRoleAssignment, checkTenantAccess,
  evaluateApproval, validateApprovals,
  createWorkflowDebug, shouldPauseBefore, advanceDebug, debugStateFromState,
} from "../../src/rbacPolicy.ts";

test("默认矩阵合格：单调、无未知、viewer 不碰 billing/audit", () => {
  expect(validatePermissionMatrix(DEFAULT_PERMISSION_MATRIX)).toEqual([]);
  expect(canDo("viewer", "billing", "read").allowed).toBe(false);
  expect(canDo("viewer", "audit", "read").allowed).toBe(false);
  expect(canDo("viewer", "tasks", "read").allowed).toBe(true);
  expect(canDo("member", "workflows", "execute").allowed).toBe(true);
  expect(canDo("member", "members", "manage").allowed).toBe(false);
  expect(canDo("admin", "billing", "write").allowed).toBe(false);
  expect(canDo("owner", "billing", "write").allowed).toBe(true);
  expect(canDo("nobody", "tasks", "read").allowed).toBe(false);
  expect(canDo("admin", "nope", "read").allowed).toBe(false);
});

test("坏矩阵逐条报：未知/重复/单调性破坏/manage 无 read", () => {
  const bad = {
    viewer: { tasks: ["read", "read", "fly"], billing: ["manage"] },
    member: { tasks: [] },
    wizard: { tasks: ["read"] },
  };
  const problems = validatePermissionMatrix(bad);
  expect(problems.some((p) => p.includes("重复"))).toBe(true);
  expect(problems.some((p) => p.includes("未知动作"))).toBe(true);
  expect(problems.some((p) => p.includes("未知角色"))).toBe(true);
  expect(problems.some((p) => p.includes("单调性破坏"))).toBe(true);
  expect(problems.some((p) => p.includes("不能 read"))).toBe(true);
  expect(validatePermissionMatrix(null)).toEqual(["矩阵不是对象"]);
});

test("角色授予防提权 + 租户边界", () => {
  expect(validateRoleAssignment("admin", "member").allowed).toBe(true);
  expect(validateRoleAssignment("admin", "admin").allowed).toBe(false);
  expect(validateRoleAssignment("owner", "admin").allowed).toBe(true);
  expect(validateRoleAssignment("owner", "owner").allowed).toBe(false);
  expect(validateRoleAssignment("member", "viewer").allowed).toBe(false);
  expect(checkTenantAccess({ actorRole: "admin", actorOrgId: "a", resourceOrgId: "b" }).allowed).toBe(false);
  expect(checkTenantAccess({ actorRole: "admin", actorOrgId: "a", resourceOrgId: "a" }).allowed).toBe(true);
  expect(checkTenantAccess({ actorRole: "owner", actorOrgId: null, resourceOrgId: "b" }).allowed).toBe(true);
  expect(checkTenantAccess({ actorRole: "member", actorOrgId: "a", resourceOrgId: null }).allowed).toBe(false);
});

test("审批分级：风险/金额取最高、未知金额花钱至少 admin、小额 low 免批", () => {
  expect(evaluateApproval({ amountUsd: 5, risk: "low" }).required).toBe(false);
  expect(evaluateApproval({ amountUsd: 50, risk: "low" }).approverRole).toBe("member");
  expect(evaluateApproval({ amountUsd: 500, risk: "low" }).approverRole).toBe("admin");
  expect(evaluateApproval({ amountUsd: 5000, risk: "low" }).approverRole).toBe("owner");
  const high = evaluateApproval({ amountUsd: 1, risk: "high" });
  expect(high.approverRole).toBe("admin"); expect(high.quorum).toBe(2);
  expect(evaluateApproval({ amountUsd: 1, risk: "critical" }).approverRole).toBe("owner");
  expect(evaluateApproval({ amountUsd: null, risk: "low", spends: true }).approverRole).toBe("admin");
  expect(evaluateApproval({ amountUsd: null, risk: "low" }).required).toBe(false);
  expect(() => evaluateApproval({ amountUsd: -1, risk: "low" })).toThrow();
});

test("审批决定校验： quorum 去重、角色达标、不可自批", () => {
  const req = evaluateApproval({ amountUsd: 1, risk: "high" });
  expect(validateApprovals(req, "u1", [{ id: "u2", role: "admin" }]).allowed).toBe(false);
  expect(validateApprovals(req, "u1", [
    { id: "u2", role: "admin" }, { id: "u2", role: "admin" },
  ]).allowed).toBe(false);
  expect(validateApprovals(req, "u1", [
    { id: "u1", role: "owner" }, { id: "u2", role: "admin" },
  ]).allowed).toBe(false);
  expect(validateApprovals(req, "u1", [
    { id: "u2", role: "admin" }, { id: "u3", role: "owner" },
  ]).allowed).toBe(true);
  expect(validateApprovals(req, "u1", [
    { id: "u2", role: "member" }, { id: "u3", role: "member" },
  ]).allowed).toBe(false);
});

test("工作流断点/单步状态机 + 往返校验", () => {
  let s = createWorkflowDebug(["a", "b", "c"], ["b"]);
  expect(s.mode).toBe("paused");
  expect(shouldPauseBefore(s, "a")).toBe(false);
  expect(shouldPauseBefore(s, "b")).toBe(true);
  s = advanceDebug(s, { type: "continue" });
  s = advanceDebug(s, { type: "step_done", stepId: "a", status: "done" });
  expect(s.mode).toBe("running"); expect(s.cursor).toBe(1);
  s = advanceDebug(s, { type: "pause" });
  expect(s.hits["b"]).toBe(1); expect(s.statuses["b"]).toBe("paused");
  s = advanceDebug(s, { type: "step_once" });
  expect(shouldPauseBefore(s, "c")).toBe(true);
  s = advanceDebug(s, { type: "step_done", stepId: "b", status: "done" });
  expect(s.mode).toBe("paused"); expect(s.cursor).toBe(2);
  s = advanceDebug(s, { type: "toggle_breakpoint", stepId: "c" });
  expect(s.breakpoints).toContain("c");
  s = advanceDebug(s, { type: "continue" });
  s = advanceDebug(s, { type: "step_done", stepId: "c", status: "done" });
  expect(s.mode).toBe("done"); expect(s.cursor).toBe(-1);
  expect(() => advanceDebug(s, { type: "continue" })).toThrow();
  expect(() => createWorkflowDebug(["a", "a"])).toThrow();
  expect(() => createWorkflowDebug(["a"], ["x"])).toThrow();
  const back = debugStateFromState(JSON.parse(JSON.stringify(s)));
  expect(back.mode).toBe("done");
  expect(() => debugStateFromState({ ...s, cursor: 99 })).toThrow();
  let f = createWorkflowDebug(["a"]);
  f = advanceDebug(f, { type: "continue" });
  f = advanceDebug(f, { type: "step_done", stepId: "a", status: "failed" });
  expect(f.mode).toBe("failed");
});
