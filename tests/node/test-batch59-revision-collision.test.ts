// tests/node/test-batch59-revision-collision.test.ts — 第 59 批守卫：
// memory-entries / semantic-facts 并发修订撞 revision 号静默丢写。
// 此前两本账都无锁、且 appendRevision 撞同 id+revision 就原样返回假装
// 成功：两进程同读 revision N、同算 N+1 时后写被丢、调用方还以为成功。
// 修复口径：整段读-改-写套跨进程文件锁（锁内重读、顺延 revision），
// append 层 CAS 兜底（同号异内容/已有更高版显式失败）。
// 断言只看计数与修订链，不断墙钟；跨进程用 ready/go 文件屏障对齐起跑。
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  rememberMemoryEntry, updateMemoryEntry, restoreMemoryEntry, getMemoryGateEntry,
  MEMORY_GATE_ENTRIES_FILE,
} from "../../src/memoryGate.ts";
import {
  createSemanticFact, expireStaleFacts, getSemanticFact, listSemanticFacts,
  SEMANTIC_FACTS_FILE,
} from "../../src/semanticFacts.ts";

const QUOTES = ["用户原话依据"];
const GATE_URL = pathToFileURL(join(import.meta.dir, "../../src/memoryGate.ts")).href;
const FACTS_URL = pathToFileURL(join(import.meta.dir, "../../src/semanticFacts.ts")).href;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function ledgerRows(home: string, file: string): Record<string, unknown>[] {
  const path = join(home, file);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8").split("\n").filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** 子进程脚本：写 ready 后等 go 文件再动手，保证各进程真正同时起跑。 */
function writeChild(home: string): string {
  const child = join(home, "race-child.ts");
  writeFileSync(child, `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [home, mode, idx, arg] = process.argv.slice(2);
writeFileSync(join(home, "ready-" + idx), "1");
for (let i = 0; i < 3000 && !existsSync(join(home, "go")); i++) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
try {
  if (mode === "update-entry") {
    const { updateMemoryEntry } = await import(${JSON.stringify(GATE_URL)});
    const entry = updateMemoryEntry(home, arg, {
      content: "并发正文" + idx + "号", evidenceQuotes: ${JSON.stringify(QUOTES)},
    }, null, { actor: "cli", checkVerbatim: false });
    process.stdout.write("ok:" + entry.revision);
  } else {
    const { createSemanticFact } = await import(${JSON.stringify(FACTS_URL)});
    const fact = createSemanticFact(home, {
      subject: "同一主题", content: "事实正文" + idx + "号版本", category: "about_you",
      sourceSession: "s-race", entryId: null, evidenceQuotes: ${JSON.stringify(QUOTES)},
    }, { actor: "cli" });
    process.stdout.write(fact ? "ok:" + fact.id : "null");
  }
} catch (err) {
  process.stdout.write("err:" + (err && err.reason ? err.reason : String(err)));
}
`, "utf-8");
  return child;
}

/** 同时起 n 个子进程跑同一模式，全部 ready 后放行，收齐各自 stdout。 */
async function race(home: string, mode: string, n: number, arg: string): Promise<string[]> {
  const child = writeChild(home);
  const runs = Array.from({ length: n }, (_, i) => new Promise<string>((resolvePromise, rejectPromise) => {
    const p = spawn(process.execPath, [child, home, mode, String(i), arg], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => { out += d.toString("utf-8"); });
    p.stderr.on("data", (d: Buffer) => { err += d.toString("utf-8"); });
    p.on("error", rejectPromise);
    p.on("close", () => resolvePromise(out || `no-stdout:${err.slice(0, 200)}`));
  }));
  // 等全部子进程就绪再放行（计数等待，不断墙钟；上限只是防挂死）。
  for (let i = 0; i < 3000; i++) {
    if (readdirSync(home).filter((f) => f.startsWith("ready-")).length >= n) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  writeFileSync(join(home, "go"), "1");
  return Promise.all(runs);
}

test("memory-entries: 8 进程并发改同一条，两写都不丢、revision 连续单调", async () => {
  const home = tmpHome("nyra-b59-entries-race-");
  try {
    const seed = rememberMemoryEntry(home, {
      subject: "并发主题", content: "原始正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    expect(seed.revision).toBe(1);

    const results = await race(home, "update-entry", 8, seed.id);
    // 每个进程都真写成（不是假装成功），拿到的 revision 恰好是 2..9 各一个。
    expect(results.every((r) => r.startsWith("ok:"))).toBe(true);
    expect(results.map((r) => Number(r.slice(3))).sort((a, b) => a - b))
      .toEqual([2, 3, 4, 5, 6, 7, 8, 9]);

    const found = getMemoryGateEntry(home, seed.id);
    expect(found).not.toBeNull();
    const history = found!.history;
    expect(history.map((r) => r.revision)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // 8 份并发正文全在修订链里，一份没丢；prevContent 链逐版对得上。
    expect(new Set(history.slice(1).map((r) => r.content)))
      .toEqual(new Set(Array.from({ length: 8 }, (_, i) => `并发正文${i}号`)));
    for (let i = 1; i < history.length; i++) {
      expect(history[i]!.prevContent).toBe(history[i - 1]!.content);
    }
    // 账本里没有同 id+revision 的重复行，锁目录已释放干净。
    const keys = ledgerRows(home, MEMORY_GATE_ENTRIES_FILE).map((r) => `${r.id}:${r.revision}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(existsSync(join(home, ".memory-entries.lock"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("semantic-facts: 10 进程并发建同主题事实，最终恰一条生效、取代链完整", async () => {
  const home = tmpHome("nyra-b59-facts-race-");
  try {
    const results = await race(home, "create-fact", 10, "");
    expect(results.every((r) => r.startsWith("ok:fact_"))).toBe(true);
    const ids = results.map((r) => r.slice(3));
    expect(new Set(ids).size).toBe(10);

    const all = listSemanticFacts(home, { includeSuperseded: true, includeExpired: true });
    expect(all.length).toBe(10);
    // 后建的取代先建的：恰一条 active，其余九条 superseded 且指向真实的取代者。
    expect(all.filter((f) => f.status === "active").length).toBe(1);
    const superseded = all.filter((f) => f.status === "superseded");
    expect(superseded.length).toBe(9);
    for (const f of superseded) {
      expect(f.supersededBy).not.toBeNull();
      expect(ids).toContain(f.supersededBy!);
      expect(f.supersededBy).not.toBe(f.id);
      // 每条被取代事实的修订链是 [1, 2]，取代那一版真落了盘。
      const got = getSemanticFact(home, f.id);
      expect(got!.history.map((r) => r.revision)).toEqual([1, 2]);
      expect(got!.history[1]!.status).toBe("superseded");
    }
    // 账本里没有同 id+revision 的重复行，锁目录已释放干净。
    const keys = ledgerRows(home, SEMANTIC_FACTS_FILE).map((r) => `${r.id}:${r.revision}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(existsSync(join(home, ".semantic-facts.lock"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("memory-entries: 顺序两改顺延 revision，删除/恢复同链单调，删后改显式报错", () => {
  const home = tmpHome("nyra-b59-entries-seq-");
  try {
    const seed = rememberMemoryEntry(home, {
      subject: "顺序主题", content: "第一版正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    const v2 = updateMemoryEntry(home, seed.id, {
      content: "第二版正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    const v3 = updateMemoryEntry(home, seed.id, {
      content: "第三版正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    expect([v2.revision, v3.revision]).toEqual([2, 3]);
    const history = getMemoryGateEntry(home, seed.id)!.history;
    expect(history.map((r) => r.content)).toEqual(["第一版正文", "第二版正文", "第三版正文"]);
    expect(history[2]!.prevContent).toBe("第二版正文");

    const deleted = updateMemoryEntry(home, seed.id, { status: "deleted" }, null,
      { actor: "cli", checkVerbatim: false });
    expect(deleted.revision).toBe(4);
    // 已删除再改：显式报错，不静默吞掉这次写。
    expect(() => updateMemoryEntry(home, seed.id, {
      content: "删后还想改", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false })).toThrow("已删除");
    const restored = restoreMemoryEntry(home, seed.id, "第三版正文", { actor: "cli" });
    expect(restored.revision).toBe(5);
    expect(getMemoryGateEntry(home, seed.id)!.history.map((r) => r.revision))
      .toEqual([1, 2, 3, 4, 5]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("memory-entries: 遗留同号异内容行不丢，下一改从最大 revision 顺延", () => {
  const home = tmpHome("nyra-b59-entries-legacy-");
  try {
    const seed = rememberMemoryEntry(home, {
      subject: "遗留主题", content: "原始正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    updateMemoryEntry(home, seed.id, {
      content: "撞号正文甲", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    // 模拟修复前并发撞号已落盘的账本：同 id 同 revision 2、内容不同的另一行。
    const rows = ledgerRows(home, MEMORY_GATE_ENTRIES_FILE);
    const dup = { ...rows[rows.length - 1]!, content: "撞号正文乙" };
    writeFileSync(join(home, MEMORY_GATE_ENTRIES_FILE),
      rows.map((r) => JSON.stringify(r)).join("\n") + "\n" + JSON.stringify(dup) + "\n", "utf-8");

    // 两份撞号正文在历史里都看得到（读侧不静默丢任何一行）。
    const before = getMemoryGateEntry(home, seed.id)!.history;
    expect(before.map((r) => r.revision)).toEqual([1, 2, 2]);
    expect(before.map((r) => r.content)).toContain("撞号正文甲");
    expect(before.map((r) => r.content)).toContain("撞号正文乙");

    const v3 = updateMemoryEntry(home, seed.id, {
      content: "修复后正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    expect(v3.revision).toBe(3);
    expect(getMemoryGateEntry(home, seed.id)!.history.map((r) => r.revision))
      .toEqual([1, 2, 2, 3]);
    expect(ledgerRows(home, MEMORY_GATE_ENTRIES_FILE).length).toBe(4);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("semantic-facts: 取代与过期不重复标版，revision 单调、重复扫幂等", () => {
  const home = tmpHome("nyra-b59-facts-seq-");
  try {
    const past = "2026-01-01T00:00:00.000Z";
    const now = new Date("2026-06-01T00:00:00.000Z");
    const a = createSemanticFact(home, {
      subject: "到期主题", content: "旧事实正文", category: "about_you",
      sourceSession: "s-seq", entryId: null, evidenceQuotes: QUOTES, validUntil: past,
    }, { actor: "cli", now })!;
    const b = createSemanticFact(home, {
      subject: "到期主题", content: "新事实正文", category: "about_you",
      sourceSession: "s-seq", entryId: null, evidenceQuotes: QUOTES,
    }, { actor: "cli", now })!;
    expect(getSemanticFact(home, a.id)!.history.map((r) => r.revision)).toEqual([1, 2]);
    expect(getSemanticFact(home, a.id)!.fact.status).toBe("superseded");

    // 过期扫不给已被取代的事实再标一版，也不碰无有效期的生效事实。
    expect(expireStaleFacts(home, now).expired).toEqual([]);
    expect(getSemanticFact(home, a.id)!.history.length).toBe(2);
    expect(getSemanticFact(home, b.id)!.fact.status).toBe("active");

    const c = createSemanticFact(home, {
      subject: "另一主题", content: "会过期的事实", category: "work",
      sourceSession: "s-seq", entryId: null, evidenceQuotes: QUOTES, validUntil: past,
    }, { actor: "cli", now })!;
    expect(expireStaleFacts(home, now).expired).toEqual([c.id]);
    expect(getSemanticFact(home, c.id)!.history.map((r) => r.revision)).toEqual([1, 2]);
    expect(getSemanticFact(home, c.id)!.fact.status).toBe("expired");
    // 再扫一遍：不重复追加、不谎报新过期。
    expect(expireStaleFacts(home, now).expired).toEqual([]);
    expect(getSemanticFact(home, c.id)!.history.length).toBe(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("两本账：stale 锁（锁主已死/锁龄超限）自动回收，写照常成功", () => {
  const home = tmpHome("nyra-b59-stale-lock-");
  try {
    const seed = rememberMemoryEntry(home, {
      subject: "锁主题", content: "原始正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    // 预置两把 stale 锁：createdAt 极旧，年龄判定必然超限（不断墙钟）。
    for (const name of [".memory-entries.lock", ".semantic-facts.lock"]) {
      mkdirSync(join(home, name), { recursive: true });
      writeFileSync(join(home, name, "owner.json"),
        JSON.stringify({ pid: 999999, createdAt: 1, token: "stale" }), "utf-8");
    }
    const v2 = updateMemoryEntry(home, seed.id, {
      content: "回收锁后正文", evidenceQuotes: QUOTES,
    }, null, { actor: "cli", checkVerbatim: false });
    expect(v2.revision).toBe(2);
    const fact = createSemanticFact(home, {
      subject: "锁主题", content: "回收锁后事实", category: "about_you",
      sourceSession: "s-lock", entryId: null, evidenceQuotes: QUOTES,
    }, { actor: "cli" });
    expect(fact).not.toBeNull();
    expect(existsSync(join(home, ".memory-entries.lock"))).toBe(false);
    expect(existsSync(join(home, ".semantic-facts.lock"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
