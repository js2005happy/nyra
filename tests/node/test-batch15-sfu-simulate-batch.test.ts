// tests/node/test-batch15-sfu-simulate-batch.test.ts — 第 15 批：
// CliBatch3.test_sfu_video_commands 单文件 5000ms 超时根因修复的回归。
// 根因：simulate 逐帧调 publishFrame，每帧全量读帧文件定序号、超
// 1000 行封顶后每帧全量重写截断，1800 帧实测 2 秒多，再叠 12 次
// CLI 子进程启动就越过默认超时。修复：publishFrameBatch 整批一次
// 追加、截断一次；序号/指纹/封顶口径与逐帧一致。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SfuRegistry } from "../../src/sfu.ts";
import { VideoRegistry, simulateVideoSession, VIDEO_MAX_FRAMES } from "../../src/groupVideo.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b15-"));
}

function setupRoom(home: string, roomId: string, peers: string[], listeners: string[] = []): void {
  const sfu = new SfuRegistry(home);
  sfu.createRoom({ id: roomId });
  for (const p of peers) sfu.joinRoom(roomId, p, "speaker");
  for (const p of listeners) sfu.joinRoom(roomId, p, "listener");
}

function readFrameSeqs(home: string, roomId: string): number[] {
  const text = readFileSync(join(home, `group-video-frames-${roomId}.jsonl`), "utf-8");
  return text.trim().split("\n").map((l) => (JSON.parse(l) as { seq: number }).seq);
}

test("Batch15.test_publish_frame_batch_seq_and_cap", () => {
  const home = tmpHome();
  try {
    setupRoom(home, "room-b15", ["alice", "bob"]);
    const video = new VideoRegistry(home);
    video.startProducer("room-b15", "alice", "camera");
    video.startProducer("room-b15", "bob", "camera");
    // 先逐帧发 3 帧，批量须接续序号而不是从 1 重来
    video.publishFrame("room-b15", "alice", "f1");
    video.publishFrame("room-b15", "bob", "f2");
    video.publishFrame("room-b15", "alice", "f3");
    const batch = Array.from({ length: 1200 }, (_, i) => ({
      peer: i % 2 ? "bob" : "alice",
      payload: `bulk-${i}`,
      atMs: 1_700_000_000_000 + i * 1000,
    }));
    const frames = video.publishFrameBatch("room-b15", batch);
    expect(frames.length).toBe(1200);
    expect(frames[0].seq).toBe(4);
    expect(frames[1199].seq).toBe(1203);
    expect(frames[0].at).toBe(new Date(1_700_000_000_000).toISOString());
    // 封顶口径不变：文件只留最后 VIDEO_MAX_FRAMES 行，序号连续
    const seqs = readFrameSeqs(home, "room-b15");
    expect(seqs.length).toBe(VIDEO_MAX_FRAMES);
    expect(seqs[0]).toBe(1203 - VIDEO_MAX_FRAMES + 1);
    expect(seqs[seqs.length - 1]).toBe(1203);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
    // 空批不写文件、不报错
    expect(video.publishFrameBatch("room-b15", [])).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch15.test_publish_frame_batch_validation_writes_nothing", () => {
  const home = tmpHome();
  try {
    setupRoom(home, "room-b15v", ["alice"], ["carol"]);
    const video = new VideoRegistry(home);
    video.startProducer("room-b15v", "alice", "camera");
    // 听众混在批里：整批拒绝，一帧都不落盘
    expect(() => video.publishFrameBatch("room-b15v", [
      { peer: "alice", payload: "ok", atMs: 1_700_000_000_000 },
      { peer: "carol", payload: "bad", atMs: 1_700_000_001_000 },
    ])).toThrow("只能看视频");
    // 没开视频的说话者同样拒绝
    const sfu = new SfuRegistry(home);
    sfu.joinRoom("room-b15v", "dave", "speaker");
    expect(() => video.publishFrameBatch("room-b15v", [
      { peer: "dave", payload: "bad", atMs: 1_700_000_000_000 },
    ])).toThrow("没开视频");
    expect(() => readFrameSeqs(home, "room-b15v")).toThrow();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch15.test_simulate_frames_continuous_and_capped", () => {
  const home = tmpHome();
  try {
    setupRoom(home, "room-b15s", ["alice", "bob", "carol"]);
    const res = simulateVideoSession(home, "room-b15s", ["alice", "bob", "carol"], 600, { fps: 1 });
    expect(res.framesPublished).toBe(1800);
    expect(res.roomOpen).toBe(true);
    const seqs = readFrameSeqs(home, "room-b15s");
    expect(seqs.length).toBe(VIDEO_MAX_FRAMES);
    expect(seqs[seqs.length - 1]).toBe(1800);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
