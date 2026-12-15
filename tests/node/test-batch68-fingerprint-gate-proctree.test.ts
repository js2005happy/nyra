// tests/node/test-batch68-fingerprint-gate-proctree.test.ts — 第 68 批守卫。
// 四项登记落地：approveFn 完整参数入指纹、MCP 分档限流、a2a/agui
// token 过期、直调 provider 入 agentGate、超时杀进程树补全。
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalArgsHash } from "../../src/bot/approvalBridge";
import { AgentGate, AgentGateBusyError, withGateSlot } from "../../src/agentGate";
import { createA2aServerToken, verifyA2aServerToken } from "../../src/a2a";
import { createAguiServerToken, verifyAguiServerToken } from "../../src/aguiServer";
import { killProcessTree, killProcessTreeEscalating, treeSpawnOptions } from "../../src/procTree";

const SRC = join(process.cwd(), "src");
const read = (p: string) => readFileSync(join(SRC, p), "utf-8");

test("Batch68FingerprintTest.test_tail_difference_changes_hash", () => {
  const head = Array.from({ length: 80 }, (_, i) => `line${i}`).join("\n");
  const a = approvalArgsHash({ tool: "write_file", args: { path: "x.txt", content: `${head}\nAAA` }, summary: "write x.txt" });
  const b = approvalArgsHash({ tool: "write_file", args: { path: "x.txt", content: `${head}\nBBB` }, summary: "write x.txt" });
  expect(a).not.toBe(b);
  // 同参数同指纹（grant 命中语义不变）
  expect(approvalArgsHash({ tool: "write_file", args: { path: "x.txt", content: `${head}\nAAA` }, summary: "write x.txt" })).toBe(a);
});

test("Batch68FingerprintTest.test_deep_nesting_truncates_not_throws", () => {
  let deep: Record<string, unknown> = { v: 1 };
  for (let i = 0; i < 100; i++) deep = { next: deep };
  expect(() => approvalArgsHash({ tool: "t", args: deep, summary: "s" })).not.toThrow();
});

test("Batch68FingerprintTest.test_check_approval_call_sites_pass_args", () => {
  const tools = read("tools.ts");
  const calls = tools.match(/await checkApproval\(/g) ?? [];
  const withArgs = tools.match(/args:/g) ?? [];
  // 33 处调用中 shell 一处 command 已全量进 details，其余须传 args；
  // args: 出现次数不少于调用数-1（防新工具漏传完整参数）。
  expect(calls.length).toBeGreaterThanOrEqual(30);
  expect(withArgs.length).toBeGreaterThanOrEqual(calls.length - 1);
  // args 绝不进 smart reviewer / 账本：tools.ts 内 args 只出现在
  // checkApproval opts 与 details 透传，不喂 review/record。
  for (const line of tools.split("\n")) {
    if (line.includes("reviewToolCall(")) expect(line).not.toContain("opts?.args");
  }
});

test("Batch68TokenExpiryTest.test_a2a_agui_ttl_and_expiry", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b68-"));
  try {
    const { record, plaintext } = createA2aServerToken(home, "c1");
    expect(record.expires_at).not.toBeNull();
    const days = (Date.parse(record.expires_at!) - Date.parse(record.created_at)) / 86400000;
    expect(Math.round(days)).toBe(90);
    expect(verifyA2aServerToken(home, plaintext)?.id).toBe(record.id);
    const noExp = createA2aServerToken(home, "c2", { ttlDays: null });
    expect(noExp.record.expires_at).toBeNull();
    expect(() => createA2aServerToken(home, "c3", { ttlDays: 0 })).toThrow();
    expect(() => createA2aServerToken(home, "c3", { ttlDays: 366 })).toThrow();
    // 把 expires_at 拨到过去 → verify null（与错 token 同待遇）
    const cfgPath = join(home, "a2a-server.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf-8")) as { tokens: { name: string; expires_at?: string }[] };
    cfg.tokens.find((t) => t.name === "c1")!.expires_at = new Date(Date.now() - 1000).toISOString();
    delete cfg.tokens.find((t) => t.name === "c2")!.expires_at; // 旧记录无字段
    writeFileSync(cfgPath, JSON.stringify(cfg));
    expect(verifyA2aServerToken(home, plaintext)).toBeNull();
    expect(verifyA2aServerToken(home, noExp.plaintext)).not.toBeNull();
    const g = createAguiServerToken(home, "g1", { ttlDays: 30 });
    expect(Math.round((Date.parse(g.record.expires_at!) - Date.parse(g.record.created_at)) / 86400000)).toBe(30);
    expect(verifyAguiServerToken(home, g.plaintext)).not.toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch68GateTest.test_with_gate_slot_busy_and_release", async () => {
  const gate = new AgentGate(() => ({ total: 1, queueMax: 0 }));
  const lease = await gate.acquire("owner");
  // 闸满 + 队列 0 → BusyError，不挂死（用独立 gate 实例验 helper 语义
  // 需 withGateSlot 走单例，故这里只验 acquire 拒绝 + release 恢复；
  // helper 本身在单例上验释放不漏）。
  await expect(gate.acquire("background")).rejects.toBeInstanceOf(AgentGateBusyError);
  lease.release();
  const lease2 = await gate.acquire("background");
  lease2.release();
  await expect(withGateSlot("background", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  const { agentGate } = await import("../../src/agentGate");
  expect(agentGate.stats().active).toBe(0);
});

test("Batch68McpTierTest.test_gateway_mcp_caller_tiers_wired", () => {
  const gw = read("gateway.ts");
  expect(gw).toContain("NYRA_LIMIT_MCP_OWNER_PER_MIN");
  expect(gw).toContain("NYRA_LIMIT_MCP_DEVICE_PER_MIN");
  expect(gw).toContain("device:");
  // 直调 provider 入闸接线（入口层包，叶子不包）
  expect(read("jevRouter.ts")).toContain("withGateSlot");
  expect(read("knowledge.ts")).toContain("withGateSlot");
  expect(read("videoCall.ts")).toContain("withGateSlot");
  expect(read("semanticFacts.ts")).toContain("gate-busy");
});

const posixOnly = process.platform === "win32" ? test.skip : test;

posixOnly("Batch68ProcTreeTest.test_group_kill_takes_grandchild", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b68-tree-"));
  const beat = join(dir, "beat.txt");
  writeFileSync(beat, "");
  const script = `const fs=require("fs");setInterval(()=>fs.appendFileSync(${JSON.stringify(beat)},"x"),50);`;
  const child = spawn("sh", ["-c", `node -e '${script}' & wait`], { ...treeSpawnOptions(), stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 600));
    expect(statSync(beat).size).toBeGreaterThan(0);
    expect(killProcessTree(child)).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    const size1 = statSync(beat).size;
    await new Promise((r) => setTimeout(r, 700));
    expect(statSync(beat).size).toBe(size1);
  } finally {
    try { killProcessTree(child); } catch { /* 已死 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

posixOnly("Batch68ProcTreeTest.test_escalating_kills_term_ignorer", async () => {
  const child = spawn("sh", ["-c", "trap '' TERM; sleep 30"], { ...treeSpawnOptions(), stdio: "ignore" });
  const exited = new Promise<number | null>((r) => child.on("exit", (c, s) => r(s ? -1 : c)));
  killProcessTreeEscalating(child, 300);
  const code = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 5000))]);
  expect(code).not.toBeNull();
}, 15000);
