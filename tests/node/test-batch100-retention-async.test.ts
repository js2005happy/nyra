// tests/node/test-batch100-retention-async.test.ts — 第 100 批子面 B 守卫。
//
// retention async 内同步小段 async 化：checkDiskWatermark /
// pruneSessions / memorySizeWarning / sweepVideoRetention /
// RunStore.pruneTerminalRuns 各加 Async 双生（video 另加
// loadVideoCallStoreAsync 依赖双生），retentionStartupSweepAsync /
// tasksRetentionSweepAsync 全程 async。语义/文案逐字不变，同步版
// 保留不删。假 home 造文件、env 注入、mtime 造龄，不断墙钟。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkDiskWatermark, checkDiskWatermarkAsync, clearDiskFreeCacheForTests,
  diskFreeBytesAsync,
} from "../../src/resourceLimits.ts";
import { memorySizeWarningAsync, pruneSessionsAsync } from "../../src/memory.ts";
import {
  loadVideoCallStoreAsync, sweepVideoRetentionAsync,
} from "../../src/videoCall.ts";
import {
  retentionStartupSweepAsync, tasksRetentionSweepAsync,
} from "../../src/retention.ts";
import { RunStore } from "../../src/runs.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function withEnv<T>(
  vars: Record<string, string | undefined>, fn: () => Promise<T>,
): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function agedFile(path: string, ageMs: number, content = "x"): void {
  writeFileSync(path, content);
  const t = new Date(Date.now() - ageMs);
  utimesSync(path, t, t);
}

test("batch100B: retention async 全程切双生、无同步小段（源码守卫）", () => {
  const retention = readSrc("src/retention.ts");
  const asyncPart = retention.slice(
    retention.indexOf("export async function retentionStartupSweepAsync("),
    retention.indexOf("export function tasksRetentionSweep("),
  ) + retention.slice(retention.indexOf("export async function tasksRetentionSweepAsync("));
  for (const call of [
    "await checkDiskWatermarkAsync(home)",
    "await pruneSessionsAsync(home,",
    "await memorySizeWarningAsync(home)",
    "await sweepVideoRetentionAsync(home)",
    "await tidyRetentionSweepAsync(home)",
    "await tasksRetentionSweepAsync(home)",
    "await new RunStore(join(home, \"runs\")).pruneTerminalRunsAsync()",
    "await new RunStore(dir).pruneTerminalRunsAsync(keep)",
  ]) expect(asyncPart).toContain(call);
  for (const syncCall of [
    "checkDiskWatermark(", "pruneSessions(", "memorySizeWarning(",
    "sweepVideoRetention(", ".pruneTerminalRuns(", "tidyRetentionSweep(",
  ]) expect(asyncPart).not.toContain(syncCall);
  // 同步版保留兼容，不删。
  expect(retention).toContain("export function retentionStartupSweep(");
  expect(retention).toContain("export function tasksRetentionSweep(");
  // 双生落在各自源文件，同步版同样保留。
  expect(readSrc("src/resourceLimits.ts")).toContain("export async function checkDiskWatermarkAsync(");
  expect(readSrc("src/resourceLimits.ts")).toContain("export function checkDiskWatermark(");
  expect(readSrc("src/memory.ts")).toContain("export async function pruneSessionsAsync(");
  expect(readSrc("src/memory.ts")).toContain("export async function memorySizeWarningAsync(");
  expect(readSrc("src/memory.ts")).toContain("export function pruneSessions(");
  expect(readSrc("src/videoCall.ts")).toContain("export async function sweepVideoRetentionAsync(");
  expect(readSrc("src/videoCall.ts")).toContain("export async function loadVideoCallStoreAsync(");
  expect(readSrc("src/videoCall.ts")).toContain("export function sweepVideoRetention(");
  expect(readSrc("src/runs.ts")).toContain("async pruneTerminalRunsAsync(");
  expect(readSrc("src/runs.ts")).toContain("pruneTerminalRuns(keep =");
});

test("batch100B: checkDiskWatermarkAsync 注入/env 口径与同步版逐字一致", async () => {
  const home = tmpHome("nyra100-disk-");
  try {
    expect(await diskFreeBytesAsync(home, 12345)).toBe(12345);
    expect(await diskFreeBytesAsync(home, null)).toBeNull();
    clearDiskFreeCacheForTests();
    expect(await diskFreeBytesAsync(join(home, "不存在"))).toBeNull(); // 读不到不拦
    await withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: undefined }, async () => {
      const low = await checkDiskWatermarkAsync(home, 10 * 1024 * 1024);
      expect(low).toEqual(checkDiskWatermark(home, 10 * 1024 * 1024));
      expect(low.ok).toBe(false);
      expect(low.problem).toContain("只剩约 10 MiB");
      expect((await checkDiskWatermarkAsync(home, 600 * 1024 * 1024)).ok).toBe(true);
      expect((await checkDiskWatermarkAsync(home, null)).ok).toBe(true);
    });
    await withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, async () => {
      expect((await checkDiskWatermarkAsync(home, 0)).ok).toBe(true); // 0 禁用
    });
    await withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "99999999" }, async () => {
      expect((await checkDiskWatermarkAsync(home, 0)).minBytes).toBe(1_000_000 * 1024 * 1024);
    });
    await withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "abc" }, async () => {
      expect((await checkDiskWatermarkAsync(home, 0)).minBytes).toBe(512 * 1024 * 1024);
    });
    // 真查盘面：不存在的 home 读不到剩余量，视为 ok 不误拦。
    clearDiskFreeCacheForTests();
    await withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: undefined }, async () => {
      const missing = await checkDiskWatermarkAsync(join(home, "不存在"));
      expect(missing.freeBytes).toBeNull();
      expect(missing.ok).toBe(true);
    });
  } finally {
    cleanup(home);
  }
});

test("batch100B: pruneSessionsAsync opt-in/活跃/软链口径同同步版", async () => {
  const home = tmpHome("nyra100-sess-");
  try {
    const dir = join(home, "sessions");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 15; i++) {
      agedFile(join(dir, `s${String(i).padStart(2, "0")}.jsonl`), (30 - i) * DAY);
    }
    agedFile(join(dir, "notes.txt"), 90 * DAY);
    const outside = join(tmpHome("nyra100-sess-out-"), "t.jsonl");
    writeFileSync(outside, "x");
    symlinkSync(outside, join(dir, "link.jsonl"));

    await withEnv(
      { NYRA_LIMIT_SESSIONS_KEEP: undefined, NYRA_LIMIT_SESSION_DAYS: undefined },
      async () => { expect(await pruneSessionsAsync(home)).toBe(0); },
    );
    await withEnv({ NYRA_LIMIT_SESSIONS_KEEP: "abc" }, async () => {
      expect(await pruneSessionsAsync(home)).toBe(0);
    });
    await withEnv(
      { NYRA_LIMIT_SESSIONS_KEEP: "10", NYRA_LIMIT_SESSION_DAYS: undefined },
      async () => {
        expect(await pruneSessionsAsync(home, { activeIds: ["s00"] })).toBe(4);
      },
    );
    const left = readdirSync(dir).sort();
    expect(left).toContain("s00.jsonl");
    expect(left).toContain("notes.txt");
    expect(left).toContain("link.jsonl");
    expect(left).not.toContain("s01.jsonl");
    expect(readFileSync(outside, "utf-8")).toBe("x");
    // 目录不存在回 0 不抛。
    await withEnv({ NYRA_LIMIT_SESSIONS_KEEP: "10" }, async () => {
      expect(await pruneSessionsAsync(join(home, "missing"))).toBe(0);
    });
  } finally {
    cleanup(home);
  }
});

test("batch100B: memorySizeWarningAsync 只警告不删、文案同同步版", async () => {
  const home = tmpHome("nyra100-mem-");
  try {
    writeFileSync(join(home, "MEMORY.md"), "x".repeat(100));
    await withEnv({ NYRA_LIMIT_MEMORY_WARN_BYTES: undefined }, async () => {
      expect(await memorySizeWarningAsync(home)).toBeNull();
    });
    writeFileSync(join(home, "memory-entries.jsonl"), "x".repeat(100));
    writeFileSync(join(home, "semantic-facts.jsonl"), "x".repeat(100));
    await withEnv({ NYRA_LIMIT_MEMORY_WARN_BYTES: "200" }, async () => {
      const w = await memorySizeWarningAsync(home);
      expect(w).toContain("不会被自动删除");
      expect(w).toContain("nyra memory tidy");
      expect(w).toContain("nyra memory review");
    });
    await withEnv({ NYRA_LIMIT_MEMORY_WARN_BYTES: "0" }, async () => {
      expect(await memorySizeWarningAsync(home)).toBeNull();
    });
    expect(readFileSync(join(home, "MEMORY.md"), "utf-8").length).toBe(100);
  } finally {
    cleanup(home);
  }
});

function makeCall(home: string, id: string, status: string, endedAt: string | null): void {
  const path = join(home, "video-calls.json");
  const store = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf-8")) as { version: 1; calls: Record<string, unknown>[] }
    : { version: 1 as const, calls: [] };
  store.calls.push({ id, status, startedAt: "2026-01-01T00:00:00.000Z", endedAt });
  writeFileSync(path, JSON.stringify(store));
}

function spoolPng(home: string, callId: string, name: string, ageMs: number): string {
  const dir = join(home, "video", callId, "spool");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  agedFile(path, ageMs);
  return path;
}

test("batch100B: sweepVideoRetentionAsync spool 孤儿/整目录 opt-in 同同步版", async () => {
  const home = tmpHome("nyra100-video-");
  try {
    makeCall(home, "v1", "ended", "2026-01-01T00:00:00.000Z");
    makeCall(home, "v2", "declined", "2026-01-02T00:00:00.000Z");
    makeCall(home, "v3", "ended", "2026-01-03T00:00:00.000Z");
    makeCall(home, "v-live", "active", null);
    makeCall(home, "v-locked-ended", "ended", "2025-12-01T00:00:00.000Z");
    const endedFresh = spoolPng(home, "v1", "a.png", HOUR); // 终态：新也删
    const liveYoung = spoolPng(home, "v-live", "b.png", HOUR); // 无 lock 未超龄：留
    const unknownOld = spoolPng(home, "v-unknown", "c.png", 25 * HOUR); // 不在账本超龄删
    for (const id of ["v1", "v2", "v3", "v-live", "v-locked-ended"]) {
      mkdirSync(join(home, "video", id, "frames"), { recursive: true });
      writeFileSync(join(home, "video", id, "frames", "f.png"), "x");
    }
    writeFileSync(join(home, "video", "v-locked-ended", "session.lock"), "1\n");

    await withEnv({ NYRA_LIMIT_VIDEO_CALLS_KEEP: undefined }, async () => {
      const r = await sweepVideoRetentionAsync(home);
      expect(r.spoolRemoved).toBe(2);
      expect(r.callsRemoved).toBe(0); // 未设 keep：整目录不删
    });
    expect(existsSync(endedFresh)).toBe(false);
    expect(existsSync(liveYoung)).toBe(true);
    expect(existsSync(unknownOld)).toBe(false);

    await withEnv({ NYRA_LIMIT_VIDEO_CALLS_KEEP: "1" }, async () => {
      // 终态无 lock 共 3 通留最新 1（v3）；非终态/有 lock 永不删。
      expect((await sweepVideoRetentionAsync(home)).callsRemoved).toBe(2);
    });
    expect(existsSync(join(home, "video", "v1"))).toBe(false);
    expect(existsSync(join(home, "video", "v3"))).toBe(true);
    expect(existsSync(join(home, "video", "v-live"))).toBe(true);
    expect(existsSync(join(home, "video", "v-locked-ended"))).toBe(true);
    // video 目录不存在回双 0 不抛。
    expect(await sweepVideoRetentionAsync(join(home, "missing")))
      .toEqual({ spoolRemoved: 0, callsRemoved: 0 });
  } finally {
    cleanup(home);
  }
});

test("batch100B: loadVideoCallStoreAsync 空/损坏备份/软链口径同同步版", async () => {
  const home = tmpHome("nyra100-vstore-");
  try {
    expect(await loadVideoCallStoreAsync(home)).toEqual({ version: 1, calls: [] });
    writeFileSync(join(home, "video-calls.json"), "{坏了");
    await expect(loadVideoCallStoreAsync(home))
      .rejects.toThrow("视频通话账本损坏，已备份，请检查后恢复");
    expect(readdirSync(home).some((n) => n.startsWith("video-calls.json.corrupt-"))).toBe(true);
    // 账本损坏时 sweep 按未知处理：只走无 lock+超龄规则，整目录不删。
    const old = spoolPng(home, "v-x", "a.png", 25 * HOUR);
    await withEnv({ NYRA_LIMIT_VIDEO_CALLS_KEEP: "0" }, async () => {
      const r = await sweepVideoRetentionAsync(home);
      expect(r.spoolRemoved).toBe(1);
      expect(r.callsRemoved).toBe(0);
    });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(home, "video", "v-x"))).toBe(true);
    // 软链账本拒绝（目标存在时）。
    const target = join(home, "real.json");
    writeFileSync(target, JSON.stringify({ version: 1, calls: [] }));
    rmSync(join(home, "video-calls.json"));
    symlinkSync(target, join(home, "video-calls.json"));
    await expect(loadVideoCallStoreAsync(home))
      .rejects.toThrow("视频通话账本不能是符号链接");
  } finally {
    cleanup(home);
  }
});

test("batch100B: pruneTerminalRunsAsync 滞后/非终态/损坏不删口径同同步版", async () => {
  const home = tmpHome("nyra100-runs-");
  try {
    const store = new RunStore(join(home, "runs"));
    for (let i = 0; i < 25; i++) store.create(`t${i}`, "s", home, "readonly", 1, "failed");
    store.create("r0", "s", home, "readonly", 1, "running");
    // 损坏记录：目录名合规、state.json 读不了，永不删。
    const corruptDir = join(home, "runs", "20260101-000000-abcdef");
    mkdirSync(corruptDir, { recursive: true });
    writeFileSync(join(corruptDir, "state.json"), "{坏了");

    expect(await store.pruneTerminalRunsAsync(10)).toBe(15);
    const left = await store.listAsync().catch(() => null);
    expect(left).toBeNull(); // 损坏记录在，list 照样抛（同同步版）
    expect(existsSync(corruptDir)).toBe(true);
    const dirs = readdirSync(join(home, "runs"));
    expect(dirs.length).toBe(12); // 10 终态 + 1 running + 1 损坏
    // 已在 keep+滞后内：再跑删 0。
    expect(await store.pruneTerminalRunsAsync(10)).toBe(0);
    // 目录不存在回 0 不抛。
    expect(await new RunStore(join(home, "missing")).pruneTerminalRunsAsync(10)).toBe(0);
  } finally {
    cleanup(home);
  }
});

test("batch100B: retentionStartupSweepAsync 全程 async 实删且文案逐字", async () => {
  const home = tmpHome("nyra100-sweep-");
  const lines: string[] = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  try {
    const sessDir = join(home, "sessions");
    mkdirSync(sessDir, { recursive: true });
    for (let i = 0; i < 12; i++) {
      agedFile(join(sessDir, `s${String(i).padStart(2, "0")}.jsonl`), (30 - i) * DAY);
    }
    makeCall(home, "v-ended", "ended", "2026-01-02T00:00:00.000Z");
    spoolPng(home, "v-ended", "a.png", HOUR);
    const runs = new RunStore(join(home, "runs"));
    for (let i = 0; i < 25; i++) runs.create(`t${i}`, "s", home, "readonly", 1, "failed");

    process.stderr.write = ((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      await withEnv({
        NYRA_LIMIT_DISK_FREE_MIN_MB: "0",
        NYRA_LIMIT_SESSIONS_KEEP: "10",
        NYRA_LIMIT_SESSION_DAYS: undefined,
        NYRA_LIMIT_VIDEO_CALLS_KEEP: undefined,
        NYRA_LIMIT_RUNS_KEEP: "10",
        NYRA_LIMIT_TASKS_KEEP: undefined,
      }, async () => {
        await retentionStartupSweepAsync(home, ["s00"]);
      });
    } finally {
      process.stderr.write = origWrite;
    }
    const out = lines.join("");
    expect(out).toContain("sessions 保留清扫：已删 1 份超保留期会话（NYRA_LIMIT_SESSIONS_KEEP）。\n");
    expect(out).toContain("video 落盘清扫：删 spool 孤儿帧 1 份、超保留期通话目录 0 个。\n");
    expect(out).toContain("runs 保留清扫：已删 15 个超保留期终态 run 目录（NYRA_LIMIT_RUNS_KEEP）。\n");
    expect(readdirSync(sessDir).length).toBe(11); // 活跃 s00 受保护
    expect(readdirSync(join(home, "runs")).length).toBe(10);
  } finally {
    process.stderr.write = origWrite;
    cleanup(home);
  }
});

test("batch100B: tasksRetentionSweepAsync opt-in 裁剪走 pruneTerminalRunsAsync", async () => {
  const home = tmpHome("nyra100-tasks-");
  try {
    const store = new RunStore(join(home, "tasks"));
    for (let i = 0; i < 30; i++) store.create(`t${i}`, "s", home, "readonly", 1, "failed");
    store.create("r0", "s", home, "readonly", 1, "running");
    await withEnv({ NYRA_LIMIT_TASKS_KEEP: "10" }, async () => {
      const { removed, warned } = await tasksRetentionSweepAsync(home);
      expect(removed).toBe(20);
      expect(warned).toBe(false);
    });
    const left = await new RunStore(join(home, "tasks")).listAsync();
    expect(left.filter((s) => s.status === "running").length).toBe(1);
    expect(left.filter((s) => s.status === "failed").length).toBe(10);
  } finally {
    cleanup(home);
  }
});
