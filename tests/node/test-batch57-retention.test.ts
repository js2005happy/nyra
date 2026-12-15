// tests/node/test-batch57-retention.test.ts — 第 57 批守卫（实现 B）：
// 磁盘水位、sessions/记忆保留、语音/视频清扫。假 home 造文件、
// env 注入、水位注入、mtime 用 utimesSync 造，不断墙钟。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkDiskWatermark, clearDiskFreeCacheForTests, diskFreeBytes,
  pruneOldestFiles, pruneVoiceFiles,
} from "../../src/resourceLimits.ts";
import { memorySizeWarning, pruneSessions } from "../../src/memory.ts";
import { storeInboxFrame, sweepVideoRetention } from "../../src/videoCall.ts";
import { retentionStartupSweep } from "../../src/retention.ts";
import { ShadowSnapshotStore } from "../../src/shadowSnapshots.ts";
import { SfuRegistry } from "../../src/sfu.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** vars 里 undefined = 删掉该 env（测 opt-in 未设口径）。 */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** 造一个 mtime 为 ageMs 前的文件。 */
function agedFile(path: string, ageMs: number, content = "x"): void {
  writeFileSync(path, content);
  const t = new Date(Date.now() - ageMs);
  utimesSync(path, t, t);
}

test("Batch57.test_disk_free_and_watermark_injection", () => {
  const home = tmp("nyra57-disk-");
  expect(diskFreeBytes(home, 12345)).toBe(12345); // 注入原样返回
  expect(diskFreeBytes(home, null)).toBeNull();
  clearDiskFreeCacheForTests();
  const real = diskFreeBytes(home);
  expect(real === null || (typeof real === "number" && real >= 0)).toBe(true);
  expect(diskFreeBytes(join(home, "不存在"))).toBeNull(); // 读不到不拦

  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: undefined }, () => {
    const low = checkDiskWatermark(home, 10 * 1024 * 1024); // 剩 10MiB < 默认 512
    expect(low.ok).toBe(false);
    expect(low.problem).toContain("只剩约 10 MiB");
    expect(low.problem).toContain("NYRA_LIMIT_DISK_FREE_MIN_MB");
    expect(checkDiskWatermark(home, 600 * 1024 * 1024).ok).toBe(true);
    expect(checkDiskWatermark(home, null).ok).toBe(true); // 读不到视为 ok
  });
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, () => {
    expect(checkDiskWatermark(home, 0).ok).toBe(true); // 0 禁用
  });
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "99999999" }, () => {
    expect(checkDiskWatermark(home, 0).minBytes).toBe(1_000_000 * 1024 * 1024); // 钳上界
  });
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "abc" }, () => {
    expect(checkDiskWatermark(home, 0).minBytes).toBe(512 * 1024 * 1024); // 写坏回默认
  });
});

test("Batch57.test_prune_oldest_files_keep_recent_symlink", () => {
  const dir = tmp("nyra57-prune-");
  for (let i = 0; i < 5; i++) agedFile(join(dir, `f${i}.bin`), (10 - i) * DAY); // f4 最新
  agedFile(join(dir, "recent.bin"), 10 * 60 * 1000); // 10 分钟前：保护
  agedFile(join(dir, "other.txt"), 30 * DAY); // 不匹配：不碰
  const outside = join(tmp("nyra57-out-"), "target.bin");
  writeFileSync(outside, "keep me");
  symlinkSync(outside, join(dir, "link.bin"));

  const removed = pruneOldestFiles(dir, {
    keep: 2, match: (n) => n.endsWith(".bin"),
    protectNames: ["f0.bin"], // 点名保护最旧的
  });
  // 候选（新→旧）: recent, f4, f3, f2, f1, f0；留 2，删 f3/f2/f1，f0 受保护
  expect(removed).toBe(3);
  expect(readdirSync(dir).sort()).toEqual(["f0.bin", "f4.bin", "link.bin", "other.txt", "recent.bin"]);
  expect(readFileSync(outside, "utf-8")).toBe("keep me"); // 软链目标没被删
  expect(pruneOldestFiles(join(dir, "不存在"), { keep: 1, match: () => true })).toBe(0);
});

function makeSessions(home: string, count: number, ageDays: (i: number) => number): string {
  const dir = join(home, "sessions");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < count; i++) {
    agedFile(join(dir, `s${String(i).padStart(2, "0")}.jsonl`), ageDays(i) * DAY);
  }
  return dir;
}

test("Batch57.test_prune_sessions_opt_in_active_recent", () => {
  const home = tmp("nyra57-sess-");
  const dir = makeSessions(home, 15, (i) => 30 - i); // s14 最新（16 天前），s00 最旧
  agedFile(join(dir, "notes.txt"), 90 * DAY); // 非 jsonl 不碰
  const outside = join(tmp("nyra57-sess-out-"), "t.jsonl");
  writeFileSync(outside, "x");
  symlinkSync(outside, join(dir, "link.jsonl"));

  // 未设 env：no-op，一份不删
  withEnv({ NYRA_LIMIT_SESSIONS_KEEP: undefined, NYRA_LIMIT_SESSION_DAYS: undefined }, () => {
    expect(pruneSessions(home)).toBe(0);
  });
  // 写坏 env：同样不删（opt-in 不猜）
  withEnv({ NYRA_LIMIT_SESSIONS_KEEP: "abc" }, () => {
    expect(pruneSessions(home)).toBe(0);
  });
  expect(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length).toBe(16);

  // keep=10（钳下界）：删最旧 5，但 s00 是活跃会话受保护
  withEnv({ NYRA_LIMIT_SESSIONS_KEEP: "10", NYRA_LIMIT_SESSION_DAYS: undefined }, () => {
    expect(pruneSessions(home, { activeIds: ["s00"] })).toBe(4);
  });
  const left = readdirSync(dir).sort();
  expect(left).toContain("s00.jsonl");
  expect(left).toContain("notes.txt");
  expect(left).toContain("link.jsonl");
  expect(left).not.toContain("s01.jsonl");
  expect(readFileSync(outside, "utf-8")).toBe("x");
});

test("Batch57.test_prune_sessions_days_intersection_and_recent", () => {
  const home = tmp("nyra57-sess2-");
  // 12 份：最新 10 份 40 天前起递增龄，最旧 2 份一份 10 天、一份 50 天
  const dir = join(home, "sessions");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 10; i++) agedFile(join(dir, `k${i}.jsonl`), (40 - i) * DAY);
  agedFile(join(dir, "old-young.jsonl"), 10 * DAY); // 超 keep 但未超 30 天龄
  agedFile(join(dir, "old-old.jsonl"), 50 * DAY); // 超 keep 且超龄
  // mtime 排序里 old-young 其实比 k* 新——为造「超 keep」须让它排在 10 名外：
  // 把 k* 全部改到 5 天内（仍超 1 小时保护），old-young 10 天排第 11。
  for (let i = 0; i < 10; i++) {
    const t = new Date(Date.now() - (5 * DAY - i * HOUR));
    utimesSync(join(dir, `k${i}.jsonl`), t, t);
  }
  withEnv({ NYRA_LIMIT_SESSIONS_KEEP: "10", NYRA_LIMIT_SESSION_DAYS: "30" }, () => {
    expect(pruneSessions(home)).toBe(1); // 交集：只删 old-old
  });
  expect(existsSync(join(dir, "old-young.jsonl"))).toBe(true);
  expect(existsSync(join(dir, "old-old.jsonl"))).toBe(false);

  // 1 小时内文件永不删：全是刚动的，keep 再小也不删
  const home2 = tmp("nyra57-sess3-");
  makeSessions(home2, 12, () => 0);
  withEnv({ NYRA_LIMIT_SESSIONS_KEEP: "10", NYRA_LIMIT_SESSION_DAYS: undefined }, () => {
    expect(pruneSessions(home2)).toBe(0);
  });
});

test("Batch57.test_memory_size_warning_only_warns", () => {
  const home = tmp("nyra57-mem-");
  writeFileSync(join(home, "MEMORY.md"), "x".repeat(100));
  withEnv({ NYRA_LIMIT_MEMORY_WARN_BYTES: undefined }, () => {
    expect(memorySizeWarning(home)).toBeNull();
  });
  writeFileSync(join(home, "memory-entries.jsonl"), "x".repeat(100));
  writeFileSync(join(home, "semantic-facts.jsonl"), "x".repeat(100));
  withEnv({ NYRA_LIMIT_MEMORY_WARN_BYTES: "200" }, () => {
    const w = memorySizeWarning(home);
    expect(w).toContain("不会被自动删除");
    expect(w).toContain("nyra memory tidy");
    expect(w).toContain("nyra memory review");
  });
  withEnv({ NYRA_LIMIT_MEMORY_WARN_BYTES: "0" }, () => {
    expect(memorySizeWarning(home)).toBeNull(); // 0 禁用
  });
  // 警告过后文件原样还在
  expect(readFileSync(join(home, "MEMORY.md"), "utf-8").length).toBe(100);
});

test("Batch57.test_prune_voice_files", () => {
  const home = tmp("nyra57-voice-");
  const dir = join(home, "voice");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 13; i++) {
    agedFile(join(dir, i % 2 ? `call-c${i}-s.mp3` : `speak-${i}.mp3`), (20 - i) * DAY);
  }
  agedFile(join(dir, "keep.txt"), 90 * DAY);
  agedFile(join(dir, "other.mp3"), 90 * DAY); // 非 speak/call 前缀不碰
  withEnv({ NYRA_LIMIT_VOICE_FILES: "10" }, () => {
    expect(pruneVoiceFiles(home, "speak-0.mp3")).toBe(2); // 13 留 10，最旧受点名保护
  });
  const left = readdirSync(dir);
  expect(left).toContain("speak-0.mp3");
  expect(left).toContain("keep.txt");
  expect(left).toContain("other.mp3");
  expect(left.filter((f) => /^(speak|call)-/.test(f)).length).toBe(11);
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

test("Batch57.test_video_spool_orphans", () => {
  const home = tmp("nyra57-video-");
  makeCall(home, "v-ended", "ended", "2026-01-02T00:00:00.000Z");
  makeCall(home, "v-active", "active", null);
  makeCall(home, "v-locked", "active", null);
  const endedFresh = spoolPng(home, "v-ended", "a.png", HOUR); // 终态：新也删
  const activeOld = spoolPng(home, "v-active", "b.png", 25 * HOUR); // 无 lock 超 24h：删
  const activeYoung = spoolPng(home, "v-active", "c.png", HOUR); // 无 lock 未超龄：留
  const lockedOld = spoolPng(home, "v-locked", "d.png", 48 * HOUR);
  writeFileSync(join(home, "video", "v-locked", "session.lock"), "1\n"); // 有 lock：不碰
  const unknownOld = spoolPng(home, "v-unknown", "e.png", 25 * HOUR); // 不在账本：无 lock 超龄删

  withEnv({ NYRA_LIMIT_VIDEO_CALLS_KEEP: undefined }, () => {
    const r = sweepVideoRetention(home);
    expect(r.spoolRemoved).toBe(3);
    expect(r.callsRemoved).toBe(0); // 未设 keep：整目录不删
  });
  expect(existsSync(endedFresh)).toBe(false);
  expect(existsSync(activeOld)).toBe(false);
  expect(existsSync(activeYoung)).toBe(true);
  expect(existsSync(lockedOld)).toBe(true);
  expect(existsSync(unknownOld)).toBe(false);
  expect(existsSync(join(home, "video", "v-ended"))).toBe(true);
});

test("Batch57.test_video_calls_keep_opt_in_terminal_only", () => {
  const home = tmp("nyra57-vkeep-");
  makeCall(home, "v1", "ended", "2026-01-01T00:00:00.000Z");
  makeCall(home, "v2", "declined", "2026-01-02T00:00:00.000Z");
  makeCall(home, "v3", "ended", "2026-01-03T00:00:00.000Z");
  makeCall(home, "v-live", "active", null);
  makeCall(home, "v-locked-ended", "ended", "2025-12-01T00:00:00.000Z");
  for (const id of ["v1", "v2", "v3", "v-live", "v-locked-ended"]) {
    mkdirSync(join(home, "video", id, "frames"), { recursive: true });
    writeFileSync(join(home, "video", id, "frames", "f.png"), "x");
  }
  writeFileSync(join(home, "video", "v-locked-ended", "session.lock"), "1\n");

  withEnv({ NYRA_LIMIT_VIDEO_CALLS_KEEP: undefined }, () => {
    expect(sweepVideoRetention(home).callsRemoved).toBe(0);
  });
  withEnv({ NYRA_LIMIT_VIDEO_CALLS_KEEP: "1" }, () => {
    // 终态无 lock 共 3 通留最新 1（v3）；v-live 非终态、v-locked-ended 有 lock 永不删
    expect(sweepVideoRetention(home).callsRemoved).toBe(2);
  });
  expect(existsSync(join(home, "video", "v1"))).toBe(false);
  expect(existsSync(join(home, "video", "v2"))).toBe(false);
  expect(existsSync(join(home, "video", "v3"))).toBe(true);
  expect(existsSync(join(home, "video", "v-live"))).toBe(true);
  expect(existsSync(join(home, "video", "v-locked-ended"))).toBe(true);
});

test("Batch57.test_inbox_gate_drops_and_audits", () => {
  const home = tmp("nyra57-inbox-");
  const inbox = join(home, "video", "v1", "inbox");
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, "frame-a.bin"), "x");
  writeFileSync(join(inbox, "frame-b.bin"), "x");
  withEnv({ NYRA_LIMIT_VIDEO_INBOX_FRAMES: "2", NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, () => {
    const r = storeInboxFrame(home, "v1", inbox, "frame-c", Buffer.from("y"));
    expect(r).toEqual({ stored: false, reason: "inbox-full" });
  });
  expect(existsSync(join(inbox, "frame-c.bin"))).toBe(false);
  const audit = readFileSync(join(home, "video-call-audit.jsonl"), "utf-8");
  expect(audit).toContain('"op":"frame-dropped"');
  expect(audit).toContain('"reason":"inbox-full"');

  // 水位闸：水位拉到不可能满足，帧被丢且记审计
  clearDiskFreeCacheForTests();
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "1000000" }, () => {
    const r = storeInboxFrame(home, "v1", inbox, "frame-d", Buffer.from("y"));
    expect(r).toEqual({ stored: false, reason: "disk-watermark" });
  });
  expect(readFileSync(join(home, "video-call-audit.jsonl"), "utf-8")).toContain('"reason":"disk-watermark"');

  // 闸内正常存
  withEnv({ NYRA_LIMIT_VIDEO_INBOX_FRAMES: "10", NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, () => {
    expect(storeInboxFrame(home, "v1", inbox, "frame-e", Buffer.from("y")).stored).toBe(true);
  });
  expect(existsSync(join(inbox, "frame-e.bin"))).toBe(true);
});

test("Batch57.test_shadow_snapshot_watermark_gate", () => {
  const home = tmp("nyra57-shadow-home-");
  const workdir = tmp("nyra57-shadow-work-");
  writeFileSync(join(workdir, "a.txt"), "hello");
  const store = new ShadowSnapshotStore(home, workdir, "sess", { gitAvailable: () => false });
  clearDiskFreeCacheForTests();
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "1000000" }, () => {
    expect(() => store.snapshot("write_file", join(workdir, "a.txt"), "edit", [], "sess", null))
      .toThrow("磁盘剩余空间不足");
  });
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, () => {
    const notice = store.snapshot("write_file", join(workdir, "a.txt"), "edit", [], "sess", null);
    expect(notice.id).toBeTruthy();
  });
});

test("Batch57.test_sfu_close_room_removes_group_video_frames", () => {
  const home = tmp("nyra57-sfu-");
  const sfu = new SfuRegistry(home);
  sfu.createRoom({ id: "room1" });
  writeFileSync(join(home, "sfu-frames-room1.jsonl"), "{}\n");
  writeFileSync(join(home, "group-video-frames-room1.jsonl"), "{}\n");
  writeFileSync(join(home, "group-video-recordings-room1.jsonl"), "{}\n");
  expect(sfu.closeRoom("room1")).toBe(true);
  expect(existsSync(join(home, "sfu-frames-room1.jsonl"))).toBe(false);
  expect(existsSync(join(home, "group-video-frames-room1.jsonl"))).toBe(false);
  expect(existsSync(join(home, "group-video-recordings-room1.jsonl"))).toBe(true); // 录制保留
});

test("Batch57.test_retention_startup_sweep_smoke", () => {
  const home = tmp("nyra57-sweep-");
  // 空 home 不抛
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, () => {
    retentionStartupSweep(home, ["nobody"]);
  });
  makeSessions(home, 12, (i) => 30 - i);
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0", NYRA_LIMIT_SESSIONS_KEEP: "10" }, () => {
    retentionStartupSweep(home, new Set(["s00"]));
  });
  const left = readdirSync(join(home, "sessions"));
  expect(left.length).toBe(11); // 删 1（s01），活跃 s00 受保护
  expect(left).toContain("s00.jsonl");
});
