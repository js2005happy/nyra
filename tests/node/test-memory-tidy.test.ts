// tests/node/test-memory-tidy.test.ts — 记忆整理（nanoMuse N10）：
// 重复合并（只留最新一条）、合并后正文是原样（不拼新句子）、每轮 1/5 上限、
// 改动账本可见、Undo 恢复原内容。只在临时 home 上跑，不碰真记忆。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  rememberMemoryEntry,
  listMemoryGateEntries,
  getMemoryGateEntry,
  restoreMemoryEntry,
} from "../../src/memoryGate.ts";
import {
  normalizeMemoryContent,
  findDuplicateGroups,
  proposeTidy,
  applyTidy,
  tidyNow,
  listTidyChanges,
  undoTidyChange,
} from "../../src/memoryTidy.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

let seq = 0;

/** 加一条已确认记忆；now 控制 updatedAt（决定重复组里谁最新）。 */
function addEntry(home: string, subject: string, content: string, now?: Date) {
  seq += 1;
  return rememberMemoryEntry(home, {
    scope: "user",
    subject: `${subject}-${seq}`,
    content,
    sourceRefs: ["MEMORY.md"],
    status: "confirmed",
    evidenceQuotes: [content],
  }, `请记住：${content}`, { actor: "cli", now });
}

test("MemoryTidyTest.test_normalize_ignores_whitespace_and_punctuation", () => {
  expect(normalizeMemoryContent("你好，世界")).toBe(normalizeMemoryContent("你好, 世界"));
  expect(normalizeMemoryContent("  喜欢吃苹果  ")).toBe(normalizeMemoryContent("喜欢吃苹果"));
  expect(normalizeMemoryContent("ABC")).toBe(normalizeMemoryContent("abc"));
  expect(normalizeMemoryContent("铜陵职业技术学院")).not.toBe(normalizeMemoryContent("铜陵职业技术学院工业机器人技术专业"));
});

test("MemoryTidyTest.test_duplicate_groups_keep_newest", () => {
  const home = tmpHome("nyra-tidy-");
  const old1 = addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 1, 10, 0));
  const old2 = addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 2, 10, 0));
  const newest = addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 3, 10, 0));
  addEntry(home, "其他", "喜欢吃苹果", new Date(2026, 11, 3, 11, 0));
  const groups = findDuplicateGroups(listMemoryGateEntries(home, { status: "confirmed" }));
  expect(groups.length).toBe(1);
  expect(groups[0].length).toBe(3);
  // 组内按 updatedAt 升序：最新的在最后，留它。
  expect(groups[0][2].id).toBe(newest.id);
  expect(groups[0].map((e) => e.id)).toContain(old1.id);
  expect(groups[0].map((e) => e.id)).toContain(old2.id);
});

test("MemoryTidyTest.test_propose_apply_undo_roundtrip", () => {
  const home = tmpHome("nyra-tidy-");
  const old1 = addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 1, 10, 0));
  addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 2, 10, 0));
  const newest = addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业", new Date(2026, 11, 3, 10, 0));
  // 只拟清单：不动记忆。
  const proposal = proposeTidy(home, { by: "cli" });
  expect(proposal.changes.length).toBe(2);
  expect(proposal.scanned).toBe(3);
  expect(listMemoryGateEntries(home, { status: "confirmed" }).length).toBe(3);
  // 合并后正文就是留下那条的原样：一个字不改，不拼新句子。
  for (const c of proposal.changes) {
    expect(c.after).toBe(newest.content);
    expect(c.before).toBe(old1.content);
    expect(c.status).toBe("proposed");
  }
  // 账本可见：改了什么、改前改后都在。
  const ledger = listTidyChanges(home);
  expect(ledger.length).toBe(2);
  expect(ledger[0].before).toBe("铜陵职业技术学院工业机器人技术专业");
  // 执行：旧的两条标删除，最新一条还在。
  const applied = applyTidy(home, { by: "cli" });
  expect(applied).toEqual({ applied: 2, skipped: 0 });
  const confirmed = listMemoryGateEntries(home, { status: "confirmed" });
  expect(confirmed.length).toBe(1);
  expect(confirmed[0].id).toBe(newest.id);
  expect(getMemoryGateEntry(home, old1.id)?.entry.status).toBe("deleted");
  // Undo：旧条目按原内容恢复成 confirmed，修订链 +1。
  const change = listTidyChanges(home).find((c) => c.entryId === old1.id)!;
  const undone = undoTidyChange(home, change.id, { by: "cli" });
  expect(undone?.status).toBe("undone");
  const restored = getMemoryGateEntry(home, old1.id)!;
  expect(restored.entry.status).toBe("confirmed");
  expect(restored.entry.content).toBe("铜陵职业技术学院工业机器人技术专业");
  expect(restored.entry.revision).toBeGreaterThan(2);
  // 同一条改动不能撤两次。
  expect(undoTidyChange(home, change.id)).toBeNull();
  // 没执行过的改动不能撤。
  expect(undoTidyChange(home, "00000000-0000-0000-0000-000000000000")).toBeNull();
});

test("MemoryTidyTest.test_one_fifth_cap_defers_extra_groups", () => {
  const home = tmpHome("nyra-tidy-");
  // 10 条已确认：A 组 3 条相同（删 2）、B 组 2 条相同（删 1）、5 条各不相同。
  // 上限 floor(10/5) = 2：A 组清完（2 条），B 组留到下一轮。
  addEntry(home, "A", "内容甲", new Date(2026, 11, 1, 10, 0));
  addEntry(home, "A", "内容甲", new Date(2026, 11, 2, 10, 0));
  addEntry(home, "A", "内容甲", new Date(2026, 11, 3, 10, 0));
  addEntry(home, "B", "内容乙", new Date(2026, 11, 1, 10, 0));
  addEntry(home, "B", "内容乙", new Date(2026, 11, 2, 10, 0));
  for (let i = 0; i < 5; i++) {
    addEntry(home, `U${i}`, `唯一内容${i}`, new Date(2026, 11, 3, 10, i));
  }
  const proposal = proposeTidy(home, { by: "cli" });
  expect(proposal.scanned).toBe(10);
  expect(proposal.changes.length).toBe(2);
  expect(proposal.deferredGroups).toBe(1);
  // 执行后 B 组还在（下一轮再清）。
  const result = tidyNow(home, { by: "cli" });
  expect(result.applied).toBe(2);
  expect(listMemoryGateEntries(home, { status: "confirmed" }).length).toBe(8);
  const again = proposeTidy(home, { by: "cli" });
  expect(again.changes.length).toBe(1);
  expect(again.changes[0].before).toBe("内容乙");
});

test("MemoryTidyTest.test_restore_rejects_not_deleted", () => {
  const home = tmpHome("nyra-tidy-");
  const entry = addEntry(home, "学籍", "铜陵职业技术学院工业机器人技术专业");
  // 未删除的条目走 updateMemoryEntry，restore 拒绝。
  expect(() => restoreMemoryEntry(home, entry.id, entry.content)).toThrow("未删除");
  expect(() => restoreMemoryEntry(home, "memg_000000000000", "x")).toThrow("找不到");
});
