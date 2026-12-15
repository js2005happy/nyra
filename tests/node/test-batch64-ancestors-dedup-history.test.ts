// tests/node/test-batch64-ancestors-dedup-history.test.ts — 第 64 批守卫：
// seatbelt ancestorsOf 纯函数完整性（posix.normalize 折叠、相对/
// Windows 拼写回空、反斜杠不当分隔符）；semantic create 去重走
// 最新版缓存规范化哈希（外部追加改版后哈希随 fold 刷新，不误判
// 幂等）；getSemanticFact 历史走 revisionIndex 定位回读（暖索引后
// 只解析该 id 行数、坏形状行过滤与同号历史口径不变、符号链接
// 账本回落全扫仍读得到）。
import { test, expect } from "bun:test";
import {
  appendFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ancestorsOf, buildSeatbeltProfile } from "../../src/seatbelt.ts";
import {
  createSemanticFact, getSemanticFact, listSemanticFacts,
  resetSemanticLatestCacheForTests, SEMANTIC_FACTS_FILE,
} from "../../src/semanticFacts.ts";
import {
  readRevisionHistoryRows, resetRevisionIndexForTests,
  revisionIndexStatsForTests,
} from "../../src/revisionIndex.ts";
import { executeTool, newToolContext } from "../../src/tools.ts";
import { UsageLedger } from "../../src/usageLedger.ts";

test("Batch64.test_seatbelt_ancestors_normalizes_and_rejects_non_darwin", () => {
  expect(ancestorsOf("/a/b/c")).toEqual(["/a/b", "/a", "/"]);
  expect(ancestorsOf("/a/b/c///")).toEqual(["/a/b", "/a", "/"]);
  expect(ancestorsOf("/a")).toEqual(["/"]);
  expect(ancestorsOf("/")).toEqual([]);
  expect(ancestorsOf("//")).toEqual([]);
  // 重复斜杠/./.. 折叠：干净祖先在、死拼写不在。
  expect(ancestorsOf("/a//b///c")).toEqual(["/a/b", "/a", "/"]);
  expect(ancestorsOf("//server/share/dir")).toEqual(["/server/share", "/server", "/"]);
  expect(ancestorsOf("/a/./b")).toEqual(["/a", "/"]);
  expect(ancestorsOf("/a/../b")).toEqual(["/"]);
  expect(ancestorsOf("/a/b/..")).toEqual(["/"]);
  // 相对/Windows 拼写：契约外回空，不发永不命中的 literal。
  expect(ancestorsOf("a/b/c")).toEqual([]);
  expect(ancestorsOf("./a/b")).toEqual([]);
  expect(ancestorsOf("../a")).toEqual([]);
  expect(ancestorsOf("")).toEqual([]);
  expect(ancestorsOf("C:\\Users\\dev")).toEqual([]);
  // 反斜杠是 darwin 文件名字符，不是分隔符。
  expect(ancestorsOf("/Users/a\\b/c")).toEqual(["/Users/a\\b", "/Users", "/"]);
  // profile 里不出现死拼写祖先。
  const p = buildSeatbeltProfile({
    mode: "workspace-write", workdir: "/a//b///c", allowNet: false,
  });
  expect(p).toContain('(allow file-read-metadata (literal "/a/b"))');
  expect(p).not.toContain('(literal "/a//b")');
});

function factRow(id: string, revision: number, content: string, updatedAt: string) {
  return {
    id, subject: "主题", content, category: "about_you",
    sourceSession: "s1", entryId: null, evidenceQuotes: [content],
    status: "active", revision, createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt, validUntil: null, supersedes: null, supersededBy: null,
    actor: "cli",
  };
}

test("Batch64.test_semantic_history_via_index_rows_only", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b64-hist-"));
  try {
    resetSemanticLatestCacheForTests();
    resetRevisionIndexForTests();
    const path = join(home, SEMANTIC_FACTS_FILE);
    const lines: string[] = [];
    // 目标 id 三行（含同号撞号行）+ 一行坏形状（category 非法）；
    // 另 200 条无关 id 行，暖索引后历史回读不应再解析它们。
    lines.push(JSON.stringify(factRow("fact_0123456789ab", 1, "第一版", "2026-12-01T00:00:00.000Z")));
    for (let i = 0; i < 200; i++) {
      lines.push(JSON.stringify(factRow(
        `fact_${i.toString(16).padStart(12, "0")}`, 1, `无关事实${i}`,
        "2026-12-01T00:00:00.000Z")));
    }
    lines.push(JSON.stringify(factRow("fact_0123456789ab", 2, "第二版甲", "2026-12-02T00:00:00.000Z")));
    lines.push(JSON.stringify({
      ...factRow("fact_0123456789ab", 3, "坏形状版", "2026-12-03T00:00:00.000Z"),
      category: "bogus",
    }));
    lines.push(JSON.stringify(factRow("fact_0123456789ab", 2, "第二版乙", "2026-12-04T00:00:00.000Z")));
    writeFileSync(path, lines.join("\n") + "\n", "utf-8");

    const first = getSemanticFact(home, "fact_0123456789ab")!;
    expect(first.history.map((r) => r.content)).toEqual(["第一版", "第二版甲", "第二版乙"]);
    expect(first.fact.content).toBe("第二版乙");
    expect(getSemanticFact(home, "fact_ffffffffffff")).toBeNull();

    // 索引已暖：再读历史只解析目标 id 的 4 行定位（坏形状行也回读、
    // 由调用方过滤），不全扫 204 行。
    const before = revisionIndexStatsForTests().parsedLines;
    const again = getSemanticFact(home, "fact_0123456789ab")!;
    expect(again.history.map((r) => r.content)).toEqual(["第一版", "第二版甲", "第二版乙"]);
    expect(revisionIndexStatsForTests().parsedLines - before).toBe(4);

    // 外部追加新版后历史跟上（增量入链）。
    appendFileSync(path, JSON.stringify(
      factRow("fact_0123456789ab", 3, "第三版", "2026-12-05T00:00:00.000Z")) + "\n");
    const grown = getSemanticFact(home, "fact_0123456789ab")!;
    expect(grown.history.map((r) => r.revision)).toEqual([1, 2, 2, 3]);
    expect(grown.fact.content).toBe("第三版");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch64.test_semantic_history_symlink_ledger_falls_back", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b64-link-"));
  try {
    resetSemanticLatestCacheForTests();
    resetRevisionIndexForTests();
    const real = join(home, "real-facts.jsonl");
    writeFileSync(real, JSON.stringify(
      factRow("fact_0123456789ab", 1, "软链账本正文", "2026-12-01T00:00:00.000Z")) + "\n", "utf-8");
    try {
      symlinkSync(real, join(home, SEMANTIC_FACTS_FILE), "file");
    } catch {
      return; // 无软链权限的平台跳过（Windows 非管理员）
    }
    expect(readRevisionHistoryRows(join(home, SEMANTIC_FACTS_FILE), "fact_0123456789ab").kind)
      .toBe("fallback");
    // 回落全扫仍读得到，语义不变。
    expect(getSemanticFact(home, "fact_0123456789ab")?.fact.content).toBe("软链账本正文");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch64.test_semantic_dedup_hash_tracks_latest_revision", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b64-dedup-"));
  try {
    resetSemanticLatestCacheForTests();
    resetRevisionIndexForTests();
    const input = {
      subject: "偏好", content: "喜欢喝茶", category: "about_you" as const,
      sourceSession: "s1", entryId: null, evidenceQuotes: ["我喜欢喝茶"],
    };
    const a = createSemanticFact(home, input)!;
    expect(a).not.toBeNull();
    // 规范化同文（空白/句末标点差异）幂等返回同一条。
    const dup = createSemanticFact(home, { ...input, content: "喜欢 喝茶。" })!;
    expect(dup.id).toBe(a.id);
    expect(listSemanticFacts(home)).toHaveLength(1);

    // 外部追加改版（不走本进程 create）：最新版正文变了，哈希随
    // fold 刷新——旧正文不再误判幂等、新正文判幂等。
    appendFileSync(join(home, SEMANTIC_FACTS_FILE), JSON.stringify({
      ...factRow(a.id, 2, "改喝咖啡", "2026-12-06T00:00:00.000Z"),
      subject: "偏好",
    }) + "\n");
    const dupNew = createSemanticFact(home, { ...input, content: "改喝咖啡" })!;
    expect(dupNew.id).toBe(a.id);
    expect(dupNew.revision).toBe(2);
    const recreated = createSemanticFact(home, input)!;
    expect(recreated.id).not.toBe(a.id);
    // 同主题矛盾：改喝咖啡那条被取代，只剩新条生效。
    const active = listSemanticFacts(home);
    expect(active.map((f) => f.content)).toEqual(["喜欢喝茶"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch64.test_backend_grep_regex_self_check_at_entry", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b64-grep-"));
  try {
    let calls = 0;
    const ctx = newToolContext({
      workdir: home, mode: "full", interactive: false,
      memoryPath: join(home, "MEMORY.md"), skillsDir: join(home, "skills"),
      backend: { runCommand: () => { calls += 1; return "a.txt:1:hit"; } },
    });
    // 后端分支此前未做复杂度自验：灾难性回溯 pattern 必须在入口
    // 被拒、runCommand 不得被调用（56 批登记口径统一）。
    const bad = await executeTool("grep_search",
      { pattern: "(a+)+$", regex: true }, ctx);
    expect(bad).toContain("错误");
    expect(calls).toBe(0);
    // pattern 长度封顶同样覆盖后端分支。
    const long = await executeTool("grep_search",
      { pattern: "x".repeat(501) }, ctx);
    expect(long).toContain("超过上限");
    expect(calls).toBe(0);
    // 正常 pattern 照常走后端。
    const ok = await executeTool("grep_search",
      { pattern: "hit", regex: true }, ctx);
    expect(ok).toContain("a.txt:1:hit");
    expect(calls).toBe(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch64.test_daily_totals_bad_line_marks_incomplete", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b64-usage-"));
  try {
    writeFileSync(join(home, "usage_daily.jsonl"),
      '{"bad json\n'
      + '{"date":"2026-11-20","month":"2026-11","prompt_tokens":10,'
      + '"completion_tokens":0,"total_tokens":10,"calls":1,'
      + '"spent_usd":0.001,"model":null}\n', "utf-8");
    const ledger = new UsageLedger(home);
    const days = ledger.dailyTotals(2, new Date(2026, 10, 21));
    // 坏行日期未知：窗口内每一天都标 incomplete（与 monthTotal
    // 同口径），数字本身不变。
    expect(days.get("2026-11-20")?.total).toBe(10);
    expect(days.get("2026-11-20")?.incomplete).toBe(true);
    expect(days.get("2026-11-21")?.incomplete).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
