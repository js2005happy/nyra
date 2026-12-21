// tests/node/test-batch98-ledger-async.test.ts — 第 98 批面 B 守卫。
//
// Async 双生内部账本同步写收口：memoryTidy 账本、briefing 收集落盘、
// reviewQueue 队列 mutate、voiceBridge 凭证账本。判定/落账核共用、
// 锁语义不弱化（同锁/串行链）、顺序文案不变，同步版 @deprecated。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyTidyAsync, listTidyChanges, listTidyChangesAsync,
  proposeTidyAsync, tidyNowAsync, tidyRetentionSweepAsync,
  undoTidyChangeAsync, MEMORY_TIDY_LEDGER,
} from "../../src/memoryTidy.ts";
import {
  listMemoryGateEntriesAsync, rememberMemoryEntryAsync,
  restoreMemoryEntryAsync,
} from "../../src/memoryGate.ts";
import {
  buildMorningBriefAsync, collectMorningBriefAsync,
  latestBriefingPathAsync, loadBriefingLedgerAsync,
  saveBriefingLedgerAsync, briefingsPath,
} from "../../src/briefing.ts";
import {
  applyReviewItemAsync, decideReviewItemAsync, enqueueReviewItemAsync,
  getReviewItemAsync, listReviewItemsAsync, loadReviewQueueAsync,
  saveReviewQueueAsync, verifyReviewItem, reviewQueuePath,
} from "../../src/reviewQueue.ts";
import {
  listVoiceBridgeCredentialsAsync, loadVoiceBridgeStoreAsync,
  mintVoiceBridgeCredentialAsync, revokeVoiceBridgeCredentialAsync,
  verifyVoiceBridgeCredentialAsync,
} from "../../src/voiceBridge.ts";
import { appendInboxAsync, loadInbox } from "../../src/tasks.ts";
import { RunStore } from "../../src/runs.ts";
import { atomicWriteJsonAsync } from "../../src/bot/dedupAndQuota.ts";
import {
  assertNotSymlinkAsync, isWithinCanonicalAsync,
} from "../../src/pathGuard.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

test("batch98: Async 入口走 async 面、同步版 @deprecated（源码守卫）", () => {
  const tidy = readSrc("src/memoryTidy.ts");
  for (const name of [
    "listTidyChangesAsync", "proposeTidyAsync", "applyTidyAsync",
    "undoTidyChangeAsync", "tidyRetentionSweepAsync",
  ]) {
    expect(tidy, name).toContain(`export async function ${name}(`);
  }
  // Async 核不再调同步核/同步账本读写。
  expect(tidy).not.toContain("const proposal = proposeTidyCore(home, opts);\n  if (proposal.changes.length > 0) {\n    await recordTidyEventAsync");
  expect(tidy).toContain("withFileLockAsync(resolveNyraHome(home), \"memory-tidy\"");
  expect(tidy).toContain("restoreMemoryEntryAsync(home, plan.change.entryId");
  expect(tidy).toContain("@deprecated 第 98 批登记：async 路径改用 listTidyChangesAsync");

  const briefing = readSrc("src/briefing.ts");
  for (const name of [
    "loadBriefingLedgerAsync", "saveBriefingLedgerAsync",
    "collectMorningBriefAsync", "latestBriefingPathAsync",
    "buildMorningBriefAsync",
  ]) {
    expect(briefing, name).toContain(`export async function ${name}(`);
  }
  expect(briefing).toContain("await store.readEventsAsync(state.run_id)");
  expect(briefing).toContain("await loadReviewQueueAsync(home)");
  expect(briefing).toContain("await appendInboxAsync(");
  expect(briefing).toContain("await saveBriefingLedgerAsync(");
  expect(briefing).toContain("const plan = await planMorningBriefAsync(home, opts);");
  expect(briefing).toContain("return finishMorningBriefAsyncLocked(home, plan);"); // 114 整单锁内收尾

  const rq = readSrc("src/reviewQueue.ts");
  for (const name of [
    "loadReviewQueueAsync", "saveReviewQueueAsync", "listReviewItemsAsync",
    "getReviewItemAsync", "enqueueReviewItemAsync", "decideReviewItemAsync",
    "applyReviewItemAsync",
  ]) {
    expect(rq, name).toContain(`export async function ${name}(`);
  }
  expect(rq).toContain("withFileLockAsync(dirname(reviewQueuePath(home)), \"review-queue\"");
  expect(rq).toContain("await mutateReviewQueueAsync(home, decideMutation(");
  expect(rq).toContain("await copyFileAsync(src, tmp)");
  expect(rq).toContain("const items = await listReviewItemsAsync(home");
  expect(rq).toContain("@deprecated 第 98 批登记：async 路径改用 loadReviewQueueAsync");

  const vb = readSrc("src/voiceBridge.ts");
  for (const name of [
    "loadVoiceBridgeStoreAsync", "mintVoiceBridgeCredentialAsync",
    "verifyVoiceBridgeCredentialAsync", "revokeVoiceBridgeCredentialAsync",
    "listVoiceBridgeCredentialsAsync",
  ]) {
    expect(vb, name).toContain(`export async function ${name}(`);
  }
  // 签发/吊销 sync/async 同一把凭证锁整段读-改-写。
  expect(vb).toContain("withFileLock(resolveNyraHome(home), \"voice-bridge\"");
  expect(vb).toContain("withFileLockAsync(resolveNyraHome(home), \"voice-bridge\"");
  expect(vb).toContain("const store = await loadVoiceBridgeStoreAsync(home);");
  expect(vb).toContain("@deprecated 第 98 批登记：async 路径改用 mintVoiceBridgeCredentialAsync");
});

let seq = 0;
async function addEntry(home: string, content: string, now: Date) {
  seq += 1;
  return rememberMemoryEntryAsync(home, {
    scope: "user",
    subject: `主题-${seq}`,
    content,
    sourceRefs: ["MEMORY.md"],
    status: "confirmed",
    evidenceQuotes: [content],
  }, `请记住：${content}`, { actor: "cli", now });
}

test("batch98: memoryTidy async 拟/执行/撤销往返 + 并发拟不重复记账", async () => {
  const home = tmpHome("nyra-b98-tidy-");
  try {
    const old1 = await addEntry(home, "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 1, 10, 0));
    await addEntry(home, "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 2, 10, 0));
    const newest = await addEntry(home, "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 3, 10, 0));

    // 并发双拟：串行链下第二轮看到已拟项，不往账本堆重复 proposed。
    const [p1, p2] = await Promise.all([
      proposeTidyAsync(home, { by: "cli" }),
      proposeTidyAsync(home, { by: "cli" }),
    ]);
    expect(p1.changes.length).toBe(2);
    expect(p2.changes.map((c) => c.id).sort()).toEqual(p1.changes.map((c) => c.id).sort());
    expect((await listTidyChangesAsync(home)).length).toBe(2);
    expect(listTidyChanges(home).length).toBe(2);

    // 并发双执行：第二轮无 proposed 可执行，不把 applied 改回 proposed。
    const [a1, a2] = await Promise.all([
      applyTidyAsync(home, { by: "cli" }),
      applyTidyAsync(home, { by: "cli" }),
    ]);
    expect(a1.applied + a2.applied).toBe(2);
    const confirmed = await listMemoryGateEntriesAsync(home, { status: "confirmed" });
    expect(confirmed.map((e) => e.id)).toEqual([newest.id]);
    expect((await listTidyChangesAsync(home)).every((c) => c.status === "applied")).toBe(true);

    const change = (await listTidyChangesAsync(home)).find((c) => c.entryId === old1.id)!;
    const undone = await undoTidyChangeAsync(home, change.id, { by: "cli" });
    expect(undone?.status).toBe("undone");
    expect(await undoTidyChangeAsync(home, change.id)).toBeNull();
    const restored = (await listMemoryGateEntriesAsync(home, { status: "confirmed" }))
      .find((e) => e.id === old1.id);
    expect(restored?.content).toBe("铜陵职业技术学院工业机器人技术专业");
  } finally {
    cleanup(home);
  }
});

test("batch98: memoryTidy async 重写保留坏行 + 保留清扫 async", async () => {
  const home = tmpHome("nyra-b98-tidy-ret-");
  const prevKeep = process.env["NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP"];
  try {
    await addEntry(home, "内容甲", new Date(2026, 11, 1, 10, 0));
    await addEntry(home, "内容甲", new Date(2026, 11, 2, 10, 0));
    const result = await tidyNowAsync(home, { by: "cli" });
    expect(result.applied).toBe(1);
    // 账本尾部塞坏行，undo 重写后坏行原样保留。
    const ledger = join(home, MEMORY_TIDY_LEDGER);
    writeFileSync(ledger, readFileSync(ledger, "utf-8") + "这不是JSON\n", "utf-8");
    const change = (await listTidyChangesAsync(home))[0]!;
    await undoTidyChangeAsync(home, change.id, { by: "cli" });
    expect(readFileSync(ledger, "utf-8")).toContain("这不是JSON");

    // opt-in 裁剪：keep=10、applied 25 条超滞后线，裁最旧 15 条。
    const rows = Array.from({ length: 25 }, (_, i) => JSON.stringify({
      id: `id-${i}`, kind: "merged", entryId: `e-${i}`, keptEntryId: "k",
      subject: "s", before: "b", after: "a",
      at: new Date(2026, 0, 1).toISOString(), by: "cli", status: "applied",
    }));
    writeFileSync(ledger, rows.join("\n") + "\n坏行保留\n", "utf-8");
    process.env["NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP"] = "10";
    const swept = await tidyRetentionSweepAsync(home);
    expect(swept.removed).toBe(15);
    const after = readFileSync(ledger, "utf-8");
    expect(after).toContain("坏行保留");
    expect((await listTidyChangesAsync(home, Number.POSITIVE_INFINITY)).length).toBe(10);
  } finally {
    if (prevKeep === undefined) delete process.env["NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP"];
    else process.env["NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP"] = prevKeep;
    cleanup(home);
  }
});

test("batch98: briefing 账本 async 损坏备份 + 收集/交付/并发整单串行", async () => {
  const home = tmpHome("nyra-b98-brief-");
  try {
    expect(await loadBriefingLedgerAsync(briefingsPath(home))).toEqual({ last_brief_at: null });
    await saveBriefingLedgerAsync({ last_brief_at: "2026-12-16T00:00:00.000Z" }, briefingsPath(home));
    expect((await loadBriefingLedgerAsync(briefingsPath(home))).last_brief_at)
      .toBe("2026-12-16T00:00:00.000Z");
    writeFileSync(briefingsPath(home), "{坏了", "utf-8");
    await expect(loadBriefingLedgerAsync(briefingsPath(home)))
      .rejects.toThrow("简报账本损坏，已备份，请检查后重试");
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
    rmSync(briefingsPath(home), { force: true });

    // 待决策项让简报非 quiet（待批恒列出，第二单同样非 quiet，
    // 与同步版顺序执行一致）；并发双单整单串行、账本不交错覆盖。
    await enqueueReviewItemAsync(home, {
      source: "delegate", title: "待批事项", summary: "摘要",
    });
    const collected = await collectMorningBriefAsync(home);
    expect(collected.decisions.length).toBe(1);
    expect(collected.quiet).toBe(false);

    const [b1, b2] = await Promise.all([
      buildMorningBriefAsync(home),
      buildMorningBriefAsync(home),
    ]);
    expect([b1.quiet, b2.quiet]).toEqual([false, false]);
    const delivered = b2;
    expect(delivered.savedPath).not.toBeNull();
    expect(existsSync(delivered.savedPath!)).toBe(true);
    expect(readFileSync(delivered.savedPath!, "utf-8")).toContain("待批事项");
    expect(loadInbox(home).filter((i) => i["status"] === "briefing").length).toBe(2);
    expect((await loadBriefingLedgerAsync(briefingsPath(home))).last_brief_at).not.toBeNull();
    expect(await latestBriefingPathAsync(home)).toBe(delivered.savedPath);
  } finally {
    cleanup(home);
  }
});

test("batch98: reviewQueue async 入队/批复/列表 + 并发 mutate 不丢项", async () => {
  const home = tmpHome("nyra-b98-rq-");
  try {
    const enqueued = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        enqueueReviewItemAsync(home, { source: "delegate", title: `事项${i}`, summary: "s" })),
    );
    expect(new Set(enqueued.map((e) => e.item.id)).size).toBe(10);
    expect((await loadReviewQueueAsync(home)).length).toBe(10);
    expect((await listReviewItemsAsync(home, "pending")).length).toBe(10);

    const target = enqueued[0]!.item;
    expect((await getReviewItemAsync(home, target.id)).title).toBe("事项0");
    // 并发双批同一项：锁内判定，只有一方成功，另一方见 approved 抛错。
    const settled = await Promise.allSettled([
      decideReviewItemAsync(home, target.id, "approved", { by: "cli" }),
      decideReviewItemAsync(home, target.id, "rejected", { by: "cli" }),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled").length).toBe(1);
    expect(settled.filter((s) => s.status === "rejected").length).toBe(1);
    const after = await getReviewItemAsync(home, target.id);
    expect(["approved", "rejected"]).toContain(after.status);
    expect((await loadReviewQueueAsync(home)).length).toBe(10);

    // 整表写 async + 符号链接队列拒绝。
    const items = await loadReviewQueueAsync(home);
    await saveReviewQueueAsync(home, items);
    const linkHome = tmpHome("nyra-b98-rq-link-");
    try {
      const real = join(linkHome, "real.json");
      writeFileSync(real, JSON.stringify({ version: 1, items: [] }), "utf-8");
      symlinkSync(real, reviewQueuePath(linkHome));
      await expect(loadReviewQueueAsync(linkHome)).rejects.toThrow("审阅队列文件不能是符号链接");
      await expect(saveReviewQueueAsync(linkHome, [])).rejects.toThrow("审阅队列文件不能是符号链接");
    } finally {
      cleanup(linkHome);
    }
  } finally {
    cleanup(home);
  }
});

test("batch98: reviewQueue async 验证 + worktree 应用拷贝", async () => {
  const home = tmpHome("nyra-b98-rq-apply-");
  const workdir = tmpHome("nyra-b98-work-");
  const worktree = tmpHome("nyra-b98-tree-");
  try {
    writeFileSync(join(worktree, "a.txt"), "新内容", "utf-8");
    const { item } = await enqueueReviewItemAsync(home, {
      source: "delegate", title: "改文件", summary: "s",
      workdir, worktreePath: worktree, changedFiles: ["a.txt"],
      diffStat: "a.txt | 1 +",
    });
    const verified = await verifyReviewItem(home, item.id, { config: {} });
    expect(verified.item.verification.status).toBe("verified");
    await decideReviewItemAsync(home, item.id, "approved", { by: "cli" });
    const applied = await applyReviewItemAsync(home, item.id, { by: "cli" });
    expect(applied.appliedFiles).toEqual(["a.txt"]);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("新内容");
    expect((await getReviewItemAsync(home, item.id)).status).toBe("applied");
    // 重复应用被拒，状态机不变。
    await expect(applyReviewItemAsync(home, item.id, { by: "cli" }))
      .rejects.toThrow("只能应用 approved 的审阅项");
  } finally {
    cleanup(home);
    cleanup(workdir);
    cleanup(worktree);
  }
});

test("batch98: voiceBridge async 签发/核验/吊销 + 并发签发不丢凭证", async () => {
  const home = tmpHome("nyra-b98-vb-");
  try {
    const now = 1_700_000_000_000;
    const minted = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        mintVoiceBridgeCredentialAsync(home, { deviceId: `phone-${i}`, scope: "voice:stt" }, now)),
    );
    expect(new Set(minted.map((m) => m.id)).size).toBe(10);
    expect(Object.keys((await loadVoiceBridgeStoreAsync(home)).credentials).length).toBe(10);
    for (const m of minted) {
      const v = await verifyVoiceBridgeCredentialAsync(
        home, m.token, { deviceId: m.deviceId, scope: "voice:stt" }, now + 1000,
      );
      expect(v.ok).toBe(true);
    }
    expect((await listVoiceBridgeCredentialsAsync(home, now + 1000)).length).toBe(10);
    // 明文不落盘。
    const raw = readFileSync(join(home, "voice-bridge.json"), "utf-8");
    for (const m of minted) expect(raw).not.toContain(m.token);

    expect(await revokeVoiceBridgeCredentialAsync(home, minted[0]!.id, now + 2000)).toBe(true);
    const revoked = await verifyVoiceBridgeCredentialAsync(
      home, minted[0]!.token, { deviceId: minted[0]!.deviceId, scope: "voice:stt" }, now + 3000,
    );
    expect(revoked).toEqual({ ok: false, reason: "revoked" });
    expect(await revokeVoiceBridgeCredentialAsync(home, "vbcred_000000000000", now)).toBe(false);
    // 并发吊销其余凭证互不覆盖。
    await Promise.all(minted.slice(1).map((m) => revokeVoiceBridgeCredentialAsync(home, m.id, now + 4000)));
    const list = await listVoiceBridgeCredentialsAsync(home, now + 5000);
    expect(list.every((c) => c.status === "revoked")).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch98: 直接依赖 async 双生（inbox/事件读/原子写/pathGuard/restore）", async () => {
  const home = tmpHome("nyra-b98-deps-");
  try {
    const r = await appendInboxAsync("run-1", "briefing", "指针", home);
    expect(r.appended).toBe(true);
    expect(loadInbox(home).length).toBe(1);

    await atomicWriteJsonAsync(home, "x.json", { a: 1 });
    expect(JSON.parse(readFileSync(join(home, "x.json"), "utf-8"))).toEqual({ a: 1 });

    const store = new RunStore(join(home, "runs"));
    const state = await store.createAsync("任务", "s", home, "readonly", 1);
    await store.appendEventAsync(state.run_id, "patrol_report", {
      responsibility_name: "巡查甲", findings: true,
    });
    const events = await store.readEventsAsync(state.run_id);
    expect(events.some((e) => e["type"] === "patrol_report")).toBe(true);
    const missing = await store.readEventsWithMetaAsync("20260101-000000-abcdef");
    expect(missing).toEqual({ events: [], missing: true, skipped: 0 });

    const real = join(home, "real.txt");
    writeFileSync(real, "x", "utf-8");
    const link = join(home, "link.txt");
    symlinkSync(real, link);
    await expect(assertNotSymlinkAsync(link, "link.txt")).rejects.toThrow("拒绝操作符号链接路径");
    expect(await isWithinCanonicalAsync(home, real)).toBe(true);
    expect(await isWithinCanonicalAsync(home, join(home, "..", "outside.txt"))).toBe(false);

    await expect(restoreMemoryEntryAsync(home, "memg_000000000000", "x"))
      .rejects.toThrow("找不到");
  } finally {
    cleanup(home);
  }
});
