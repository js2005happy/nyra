// tests/node/test-batch121-dryrun-async.test.ts — 第 121 批。
// 钉住：recordDryRunAsync/compactDryRunsAsync 双生（120 残余关闭），
// heartbeat/resume async 上下文改走双生（含 getAgentModeAsync），
// 校验/去重/压缩/文案与同步版逐字一致，同步版保留不删。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compactDryRuns, compactDryRunsAsync, listDryRuns, listDryRunsAsync,
  recordDryRun, recordDryRunAsync,
} from "../../src/governance.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b121-${tag}-`));
const OPTS = { agent: "bot-a", kind: "task", action: "accept", target: "t1", reason: "评估" };

test("batch121: recordDryRunAsync 与同步版等价（去重/校验/0600/审计）", async () => {
  const syncHome = tmpHome("sync");
  const asyncHome = tmpHome("async");
  try {
    const a = recordDryRun(syncHome, OPTS);
    const b = await recordDryRunAsync(asyncHome, OPTS);
    expect({ ...b, id: a.id, at: a.at }).toEqual(a);
    // 去重：同动作再记回原条目，账本仍一行
    expect(recordDryRun(syncHome, OPTS).id).toBe(a.id);
    expect((await recordDryRunAsync(asyncHome, OPTS)).id).toBe(b.id);
    expect(listDryRuns(syncHome)).toHaveLength(1);
    expect(await listDryRunsAsync(asyncHome)).toHaveLength(1);
    // 0600
    if (process.platform !== "win32") expect(statSync(join(asyncHome, "dry-runs.jsonl")).mode & 0o777).toBe(0o600); // Windows 无 POSIX 权限位（mode 恒 0o666）
    // 审计动作一致
    const actions = (h: string) => readFileSync(join(h, "governance-audit.jsonl"), "utf-8")
      .trim().split("\n").map((l) => (JSON.parse(l) as { action: string }).action);
    expect(actions(asyncHome)).toEqual(actions(syncHome));
    // 校验文案逐字
    for (const bad of [{ ...OPTS, agent: " " }, { ...OPTS, kind: "" }, { ...OPTS, action: "" }, { ...OPTS, target: "" }, { ...OPTS, reason: "" }]) {
      let syncMsg = "";
      try { recordDryRun(syncHome, bad); } catch (e) { syncMsg = (e as Error).message; }
      let asyncMsg = "";
      try { await recordDryRunAsync(asyncHome, bad); } catch (e) { asyncMsg = (e as Error).message; }
      expect(asyncMsg).toBe(syncMsg);
      expect(asyncMsg).not.toBe("");
    }
    // 软链账本拒绝文案逐字
    const linkHome = tmpHome("link");
    try {
      writeFileSync(join(linkHome, "real.jsonl"), "");
      symlinkSync(join(linkHome, "real.jsonl"), join(linkHome, "dry-runs.jsonl"));
      await expect(recordDryRunAsync(linkHome, OPTS)).rejects.toThrow("dry-runs.jsonl 不能是符号链接");
    } finally { rmSync(linkHome, { recursive: true, force: true }); }
  } finally {
    rmSync(syncHome, { recursive: true, force: true });
    rmSync(asyncHome, { recursive: true, force: true });
  }
});

test("batch121: recordDryRunAsync 并发同动作只记一条（同锁去重）", async () => {
  const home = tmpHome("conc");
  try {
    const [a, b, c] = await Promise.all([
      recordDryRunAsync(home, OPTS),
      recordDryRunAsync(home, OPTS),
      recordDryRunAsync(home, { ...OPTS, target: "t2" }),
    ]);
    expect(b.id).toBe(a.id);
    expect(c.id).not.toBe(a.id);
    expect(await listDryRunsAsync(home)).toHaveLength(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch121: compactDryRunsAsync 与同步版等价（终态保留口径）", async () => {
  const mk = (home: string) => {
    const lines: string[] = [];
    for (let i = 0; i < 15; i++) {
      lines.push(JSON.stringify({
        id: `dr_${String(i).padStart(12, "0")}`, at: `2026-12-01T00:00:${String(i).padStart(2, "0")}Z`,
        agent: "bot-a", kind: "task", action: "accept", target: `t${i}`, reason: "评估",
        estimatedCostUsd: null, status: "discarded", decidedBy: "cli",
        decidedAt: `2026-12-02T00:00:${String(i).padStart(2, "0")}Z`,
      }));
    }
    lines.push(JSON.stringify({
      id: "dr_live0000000", at: "2026-12-03T00:00:00Z", agent: "bot-a", kind: "task",
      action: "accept", target: "live", reason: "评估", estimatedCostUsd: null,
      status: "recorded", decidedBy: null, decidedAt: null,
    }));
    writeFileSync(join(home, "dry-runs.jsonl"), lines.join("\n") + "\n", { mode: 0o600 });
  };
  const syncHome = tmpHome("csync");
  const asyncHome = tmpHome("casync");
  const prev = process.env["NYRA_LIMIT_DRY_RUNS_KEEP"];
  process.env["NYRA_LIMIT_DRY_RUNS_KEEP"] = "10";
  try {
    mk(syncHome); mk(asyncHome);
    const removedSync = compactDryRuns(syncHome);
    const removedAsync = await compactDryRunsAsync(asyncHome);
    expect(removedAsync).toBe(removedSync);
    expect(removedAsync).toBe(5);
    expect(readFileSync(join(asyncHome, "dry-runs.jsonl"), "utf-8"))
      .toBe(readFileSync(join(syncHome, "dry-runs.jsonl"), "utf-8"));
    // 不存在账本回 0
    const empty = tmpHome("empty");
    try { expect(await compactDryRunsAsync(empty)).toBe(0); }
    finally { rmSync(empty, { recursive: true, force: true }); }
  } finally {
    if (prev === undefined) delete process.env["NYRA_LIMIT_DRY_RUNS_KEEP"];
    else process.env["NYRA_LIMIT_DRY_RUNS_KEEP"] = prev;
    rmSync(syncHome, { recursive: true, force: true });
    rmSync(asyncHome, { recursive: true, force: true });
  }
});

test("batch121: 源码守卫——调用方切双生、同步版保留", () => {
  const gov = readSrc("src/governance.ts");
  expect(gov).toContain("export async function recordDryRunAsync");
  expect(gov).toContain("export async function compactDryRunsAsync");
  expect(gov).toContain("export function recordDryRun(");
  expect(gov).toContain("export function compactDryRuns(");
  for (const f of ["src/heartbeat.ts", "src/resume.ts"]) {
    const src = readSrc(f);
    expect(src).toContain("recordDryRunAsync");
    expect(src).toContain("getAgentModeAsync");
    expect(src).not.toMatch(/(?<!Async)\brecordDryRun\(/);
    expect(src).not.toMatch(/(?<!Async)\bgetAgentMode\(/);
  }
});
