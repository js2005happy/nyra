// tests/node/test-batch95-evidence-dream-async.test.ts — 第 95 批面 D 守卫。
//
// 守护 EvidenceStore.save Async 双生 + dream 下游（listSessions /
// 记忆提议 / 语义事实 / 记忆门 / UsageLedger / 会话来源表）补 Async
// 面并切 dream async 链与直接 async 调用方；损坏/权限/文案口径与
// 同步版逐字一致，同步版标 @deprecated 保留不删。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { EvidenceStore } from "../../src/evidence.ts";
import { runDreamMetabolism } from "../../src/dream.ts";
import {
  listSessions, listSessionsAsync, loadSession, loadSessionAsync,
  newSessionId, saveSession,
} from "../../src/memory.ts";
import {
  addProposalDraftsAsync, extractMemoryProposalsAsync,
  listMemoryProposalsAsync, readMemoryProposalsAsync,
  rejectMemoryProposalAsync, MEMORY_PROPOSALS_FILE,
} from "../../src/memoryProposals.ts";
import {
  listMemoryGateEntries, listMemoryGateEntriesAsync, listGateRejections,
  recordGateRejectionAsync, rememberMemoryEntry, updateMemoryEntryAsync,
} from "../../src/memoryGate.ts";
import {
  createSemanticFact, expireStaleFactsAsync, listSemanticFacts,
  listSemanticFactsAsync,
} from "../../src/semanticFacts.ts";
import { UsageLedger, monthKeyString } from "../../src/usageLedger.ts";
import { buildSessionOriginMapAsync, markTaskOriginAsync } from "../../src/taskOrigin.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });

test("batch95: dream 链与直接 async 调用方切 Async 面（源码守卫）", () => {
  const dream = readSrc("src/dream.ts");
  for (const name of [
    "listSessionsAsync", "loadSessionAsync", "buildSessionOriginMapAsync",
    "extractMemoryProposalsAsync", "addProposalDraftsAsync",
    "listMemoryGateEntriesAsync", "updateMemoryEntryAsync",
    "listMemoryProposalsAsync", "rejectMemoryProposalAsync",
    "listSemanticFactsAsync", "expireStaleFactsAsync", "recordDeltaAsync",
    "saveAsync",
  ]) {
    expect(dream).toContain(name);
  }
  for (const syncCall of [
    /\blistSessions\(/, /\bloadSession\(/, /\bbuildSessionOriginMap\(/,
    /\bextractMemoryProposals\(/, /\baddProposalDrafts\(/,
    /\blistMemoryGateEntries\(/, /\bupdateMemoryEntry\(/,
    /\blistMemoryProposals\(/, /\brejectMemoryProposal\(/,
    /\blistSemanticFacts\(/, /\bexpireStaleFacts\(/, /\.recordDelta\(/,
    /\.save\(/,
  ]) {
    expect(dream).not.toMatch(syncCall);
  }
  // 直接 async 上下文的证据调用点已切 saveAsync。
  for (const f of [
    "src/cli.ts", "src/connectors/flows.ts", "src/editorBridge.ts",
    "src/gateway.ts", "src/templates.ts", "src/tools.ts", "src/dreamHabits.ts",
  ]) {
    expect(readSrc(f)).toContain("saveAsync(");
  }
  expect(readSrc("src/tools.ts")).not.toMatch(/evidence\??\.save\(/);
  // 同步版保留并标 deprecated。
  expect(readSrc("src/evidence.ts")).toContain("@deprecated 第 95 批登记：async 路径改用 saveAsync");
  expect(readSrc("src/memory.ts")).toContain("@deprecated 第 95 批登记：async 路径改用 listSessionsAsync");
  expect(readSrc("src/memoryProposals.ts")).toContain("addProposalDraftsAsync；同步版保留兼容");
  expect(readSrc("src/semanticFacts.ts")).toContain("expireStaleFactsAsync；同步版保留兼容");
  expect(readSrc("src/usageLedger.ts")).toContain("recordDeltaAsync；同步版保留兼容");
  expect(readSrc("src/memoryGate.ts")).toContain("updateMemoryEntryAsync；同步版保留兼容");
});

test("batch95: EvidenceStore.saveAsync 编号/脱敏/权限与同步版一致", async () => {
  const home = tmpHome("nyra-b95-ev-");
  try {
    const store = new EvidenceStore(join(home, "evidence"), "sess1");
    const p1 = await store.saveAsync("fetch", "https://example.com/a?token=secret123", "正文 sk-1234567890abcdefghij 尾", "查询词");
    expect(basename(p1)).toContain("001_fetch_");
    expect(basename(p1)).not.toContain("secret123");
    const text = readFileSync(p1, "utf-8");
    expect(text).toContain("# 证据 1");
    expect(text).toContain("类型：fetch");
    expect(text).toContain("搜索词：查询词");
    expect(text).not.toContain("sk-1234567890abcdefghij");
    if (process.platform !== "win32") {
      expect(statSync(p1).mode & 0o777).toBe(0o600);
      expect(statSync(store.dir).mode & 0o777).toBe(0o700);
    }
    // 同步版续号不覆盖，async 再续号。
    const p2 = store.save("fetch", "https://example.com/a", "二");
    const p3 = await store.saveAsync("fetch", "https://example.com/a", "三");
    expect(basename(p2)).toContain("002_");
    expect(basename(p3)).toContain("003_");
    expect(store.list().length).toBe(3);
  } finally {
    cleanup(home);
  }
});

test("batch95: EvidenceStore.saveAsync 并发不撞名、归档上限口径一致", async () => {
  const home = tmpHome("nyra-b95-evconc-");
  const prevCap = process.env["NYRA_LIMIT_EVIDENCE_FILES"];
  try {
    const store = new EvidenceStore(join(home, "evidence"), "sess1");
    const paths = await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.saveAsync("fetch", `https://example.com/${i}`, `正文${i}`)),
    );
    expect(new Set(paths).size).toBe(20);
    expect(store.list().length).toBe(20);
    // 上限钳下限 20：再存一条触发最旧一半归档，顶层剩 11、归档段可查。
    process.env["NYRA_LIMIT_EVIDENCE_FILES"] = "20";
    await store.saveAsync("fetch", "https://example.com/extra", "额外");
    expect(store.list().length).toBe(11);
    const archives = readdirSync(store.dir).filter((f) => f.startsWith("archive-"));
    expect(archives.length).toBe(1);
    expect(readdirSync(join(store.dir, archives[0]!)).filter((f) => f.endsWith(".md")).length).toBe(10);
  } finally {
    if (prevCap === undefined) delete process.env["NYRA_LIMIT_EVIDENCE_FILES"];
    else process.env["NYRA_LIMIT_EVIDENCE_FILES"] = prevCap;
    cleanup(home);
  }
});

test("batch95: listSessionsAsync/loadSessionAsync 与同步版等价", async () => {
  const home = tmpHome("nyra-b95-sess-");
  try {
    expect(await listSessionsAsync(home)).toEqual([]);
    expect(await loadSessionAsync("不存在的会话", home)).toBeNull();
    const id = newSessionId();
    saveSession(id, [
      { role: "user", content: "请记住，我喜欢深色主题。" },
      { role: "assistant", content: "记下了。" },
    ], home);
    // 坏行跳过口径一致。
    const file = join(home, "sessions", `${id}.jsonl`);
    writeFileSync(file, readFileSync(file, "utf-8") + "{坏行\n");
    expect(await loadSessionAsync(id, home)).toEqual(loadSession(id, home));
    const asyncList = await listSessionsAsync(home);
    expect(asyncList).toEqual(listSessions(home));
    expect(asyncList[0]?.preview).toContain("深色主题");
    expect(await loadSessionAsync("../越界", home)).toBeNull();
    // 符号链接会话回 null（与同步版一致）。
    if (process.platform !== "win32") {
      const linkId = "link-session-1";
      try {
        symlinkSync(file, join(home, "sessions", `${linkId}.jsonl`));
        expect(await loadSessionAsync(linkId, home)).toBeNull();
        expect(loadSession(linkId, home)).toBeNull();
      } catch { /* 环境不许建软链则跳过 */ }
    }
  } finally {
    cleanup(home);
  }
});

test("batch95: 记忆提议 Async 面（入队/提炼/拒绝/损坏备份）", async () => {
  const home = tmpHome("nyra-b95-prop-");
  try {
    const added = await addProposalDraftsAsync(home, "sess1", [{
      category: "about_you", subject: "深色主题", content: "我喜欢用深色主题",
      evidenceQuotes: ["我喜欢用深色主题"], evidenceSource: "请记住，我喜欢用深色主题。",
    }]);
    expect(added).toEqual({ added: 1, skipped: 0, total: 1 });
    // 去重与 peer 围栏口径一致。
    expect((await addProposalDraftsAsync(home, "sess1", [{
      category: "about_you", subject: "深色主题", content: "我喜欢用深色主题",
      evidenceQuotes: ["我喜欢用深色主题"], evidenceSource: "请记住，我喜欢用深色主题。",
    }])).added).toBe(0);
    expect((await addProposalDraftsAsync(home, "sess1", [{
      category: "about_you", subject: "x", content: "对端的话不该进队列啊",
      evidenceQuotes: ["对端的话"], evidenceSource: "对端的话不该进队列啊",
    }], { origin: "peer" })).added).toBe(0);
    const extracted = await extractMemoryProposalsAsync(home, "sess2", [
      { role: "user", content: "请记住，我的指导老师是梅小龙。" },
    ]);
    expect(extracted.added).toBe(1);
    const pending = await listMemoryProposalsAsync(home, { status: "pending" });
    expect(pending.length).toBe(2);
    const rejected = await rejectMemoryProposalAsync(home, pending[0]!.id, "dream-pruned-stale", { ledgerReason: "dream-pruned-stale" });
    expect(rejected.ok).toBe(true);
    expect(rejected.proposal?.status).toBe("rejected");
    expect(listGateRejections(home).some((r) => r.reason === "dream-pruned-stale")).toBe(true);
    const again = await rejectMemoryProposalAsync(home, pending[0]!.id);
    expect(again.ok).toBe(false);
    expect(again.message).toContain("已决定过");
    // 损坏账本：先备份 .corrupt 再抛同文案错误，原文件保留。
    const path = join(home, MEMORY_PROPOSALS_FILE);
    writeFileSync(path, "{损坏");
    await expect(readMemoryProposalsAsync(home)).rejects.toThrow("候选记忆账本");
    expect(readFileSync(`${path}.corrupt`, "utf-8")).toBe("{损坏");
    expect(readFileSync(path, "utf-8")).toBe("{损坏");
    // 损坏时入队跳过不回写。
    expect((await addProposalDraftsAsync(home, "sess3", [{
      category: "about_you", subject: "y", content: "损坏时不该写进去啊",
      evidenceQuotes: ["损坏时"], evidenceSource: "损坏时不该写进去啊",
    }])).added).toBe(0);
    expect(readFileSync(path, "utf-8")).toBe("{损坏");
  } finally {
    cleanup(home);
  }
});

test("batch95: 记忆门 Async 面（列/改/拒绝账本/并发修订）", async () => {
  const home = tmpHome("nyra-b95-gate-");
  try {
    const entry = rememberMemoryEntry(home, {
      scope: "user", subject: "主题偏好", content: "喜欢深色主题",
      sourceRefs: ["MEMORY.md"], status: "confirmed", evidenceQuotes: ["喜欢深色主题"],
    }, "我喜欢深色主题。", { actor: "cli" });
    expect((await listMemoryGateEntriesAsync(home)).map((e) => e.id)).toEqual([entry.id]);
    expect(await listMemoryGateEntriesAsync(home)).toEqual(listMemoryGateEntries(home));
    // 并发改同一条：锁内顺延 revision，两写都进修订链。
    const [a, b] = await Promise.all([
      updateMemoryEntryAsync(home, entry.id, { content: "喜欢深色主题甲", evidenceQuotes: ["喜欢深色主题"] }, null, { actor: "dream", checkVerbatim: false }),
      updateMemoryEntryAsync(home, entry.id, { content: "喜欢深色主题乙", evidenceQuotes: ["喜欢深色主题"] }, null, { actor: "dream", checkVerbatim: false }),
    ]);
    expect([a.revision, b.revision].sort()).toEqual([2, 3]);
    const deleted = await updateMemoryEntryAsync(home, entry.id,
      { status: "deleted", evidenceQuotes: entry.evidenceQuotes }, null, { actor: "dream", checkVerbatim: false });
    expect(deleted.status).toBe("deleted");
    await expect(updateMemoryEntryAsync(home, entry.id,
      { status: "deleted", evidenceQuotes: entry.evidenceQuotes }, null, { actor: "dream", checkVerbatim: false }),
    ).rejects.toThrow("已删除（终态）");
    expect(await recordGateRejectionAsync(home, {
      action: "proposal_reject", reason: "dream-pruned-stale",
      detail: "夜间做梦代谢清掉了过期候选", subject: "主题偏好", scope: "user",
    })).toBe(true);
    expect(listGateRejections(home).some((r) => r.reason === "dream-pruned-stale")).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch95: 语义事实 Async 面（列/到期扫/不谎报）", async () => {
  const home = tmpHome("nyra-b95-fact-");
  try {
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const fact = createSemanticFact(home, {
      subject: "临时套餐", content: "临时套餐到昨天结束", category: "work",
      sourceSession: "sess1", entryId: null, evidenceQuotes: ["临时套餐到昨天结束"],
      validUntil: past.toISOString(),
    }, { actor: "cli" });
    expect(fact).not.toBeNull();
    expect((await listSemanticFactsAsync(home, { includeExpired: true })).map((f) => f.id))
      .toEqual(listSemanticFacts(home, { includeExpired: true }).map((f) => f.id));
    const { expired } = await expireStaleFactsAsync(home, new Date());
    expect(expired).toEqual([fact!.id]);
    const after = await listSemanticFactsAsync(home, { includeExpired: true });
    expect(after[0]?.status).toBe("expired");
    expect(after[0]?.revision).toBe(2);
    // 再扫不重复标、不谎报。
    expect((await expireStaleFactsAsync(home, new Date())).expired).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("batch95: UsageLedger Async 面（记账/聚合/坏行）", async () => {
  const home = tmpHome("nyra-b95-usage-");
  try {
    const ledger = new UsageLedger(home);
    const snap = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, calls: 2 };
    expect(await ledger.recordDeltaAsync(
      { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0 },
      null, null, null, "model-x",
    )).toBeNull();
    const rec = await ledger.recordDeltaAsync(snap, null, 0.5, null, "model-x", new Date(), "agent-a");
    expect(rec?.total_tokens).toBe(150);
    expect(rec?.agent).toBe("agent-a");
    if (process.platform !== "win32") {
      expect(statSync(ledger.file).mode & 0o777).toBe(0o600);
    }
    // 坏行计 skipped、聚合标 incomplete，sync/async 同读数。
    writeFileSync(ledger.file, readFileSync(ledger.file, "utf-8") + "{坏行\n");
    const month = monthKeyString();
    expect(await ledger.readAllAsync()).toEqual(ledger.readAll());
    expect(await ledger.monthTotalAsync(month)).toEqual(ledger.monthTotal(month));
    expect((await ledger.monthTotalAsync(month)).skipped).toBe(1);
    expect((await ledger.monthTotalAsync(month)).incomplete).toBe(true);
    expect(await ledger.dailyTotalsAsync(7)).toEqual(ledger.dailyTotals(7));
    expect(await ledger.monthSpendByAgentAsync(month)).toEqual(ledger.monthSpendByAgent(month));
    expect(await ledger.monthAgentTotalAsync(month, "agent-a")).toEqual(ledger.monthAgentTotal(month, "agent-a"));
    const today = rec!.date;
    expect(await ledger.daySpendByAgentAsync(today)).toEqual(ledger.daySpendByAgent(today));
    expect(await ledger.dayAgentTotalAsync(today, "agent-a")).toEqual(ledger.dayAgentTotal(today, "agent-a"));
  } finally {
    cleanup(home);
  }
});

test("batch95: 会话来源表 Async 面（peer 优先）", async () => {
  const home = tmpHome("nyra-b95-origin-");
  try {
    await markTaskOriginAsync(home, "run-peer-1", "peer");
    mkdirSync(join(home, "runs", "run-peer-1"), { recursive: true });
    writeFileSync(join(home, "runs", "run-peer-1", "state.json"),
      JSON.stringify({ run_id: "run-peer-1", session_id: "sess-peer" }));
    mkdirSync(join(home, "tasks", "run-local-1"), { recursive: true });
    writeFileSync(join(home, "tasks", "run-local-1", "state.json"),
      JSON.stringify({ run_id: "run-local-1", session_id: "sess-local" }));
    const map = await buildSessionOriginMapAsync(home);
    expect(map.get("sess-peer")).toBe("peer");
    expect(map.get("sess-local")).toBe("local");
  } finally {
    cleanup(home);
  }
});

test("batch95: runDreamMetabolism 全链 async（提炼/剪枝/过期/证据）", async () => {
  const home = tmpHome("nyra-b95-dream-");
  try {
    const id = newSessionId();
    saveSession(id, [
      { role: "user", content: "请记住，我喜欢用深色主题。" },
      { role: "assistant", content: "记下了。" },
    ], home);
    // 重复已确认记忆两条（同正文）：dream 只留最新一条。
    const older = rememberMemoryEntry(home, {
      scope: "user", subject: "主题偏好", content: "喜欢深色主题",
      sourceRefs: ["MEMORY.md"], status: "confirmed", evidenceQuotes: ["喜欢深色主题"],
    }, "我喜欢深色主题。", { actor: "cli", now: new Date(Date.now() - 60_000) });
    rememberMemoryEntry(home, {
      scope: "user", subject: "主题偏好", content: "喜欢深色主题",
      sourceRefs: ["MEMORY.md"], status: "confirmed", evidenceQuotes: ["喜欢深色主题"],
    }, "我喜欢深色主题。", { actor: "cli", now: new Date() });
    // 超过 90 天未决的旧候选。
    await addProposalDraftsAsync(home, "old-sess", [{
      category: "about_you", subject: "旧候选", content: "这是一条很久没决定的旧候选",
      evidenceQuotes: ["这是一条很久没决定的旧候选"], evidenceSource: "这是一条很久没决定的旧候选。",
    }], { now: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000) });
    // 已到期语义事实。
    createSemanticFact(home, {
      subject: "临时套餐", content: "临时套餐已经结束啦", category: "work",
      sourceSession: "sess1", entryId: null, evidenceQuotes: ["临时套餐已经结束啦"],
      validUntil: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    }, { actor: "cli" });

    const result = await runDreamMetabolism(home, { now: new Date() });
    expect(result.ran).toBe(true);
    expect(result.counts.sessions_scanned).toBe(1);
    expect(result.counts.duplicates_pruned).toBe(1);
    expect(result.prunedIds).toEqual([older.id]);
    expect(result.counts.stale_rejected).toBe(1);
    expect(result.counts.facts_expired).toBe(1);
    expect(result.counts.pending_total).toBeGreaterThanOrEqual(1);
    // dream 运行事件证据文件已落盘（saveAsync）。
    const evidenceDir = join(home, "evidence", "dream");
    expect(existsSync(evidenceDir)).toBe(true);
    const files = readdirSync(evidenceDir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(readFileSync(join(evidenceDir, files[0]!), "utf-8")).toContain("dream_run");
  } finally {
    cleanup(home);
  }
});
