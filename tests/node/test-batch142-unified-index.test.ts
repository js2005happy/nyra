// 第 142 批守卫：跨源统一索引（本地假条目，不真接云盘/邮箱）。
// 覆盖：四类条目规范化+哈希、增量 unchanged/updated/整源删缺失+
// cursor 只进不退、权限过滤 fail-closed、BM25 检索+引用溯源字段、
// 状态往返+篡改拒绝、校验与上限拒绝。
import { describe, expect, test } from "bun:test";
import {
  UnifiedIndex,
  UnifiedIndexError,
  normalizeIndexEntry,
  type IndexEntryInput,
} from "../../src/unifiedIndex.ts";

const NOW = "2026-12-17T00:00:00.000Z";
const make = () => new UnifiedIndex(() => NOW);

function fakeEntries(): IndexEntryInput[] {
  return [
    { kind: "file", sourceId: "/notes/plan.md", title: "季度计划", body: "机器人调试排期与预算", locator: "/notes/plan.md", visibility: "private", owner: "owner", updatedAt: "2026-12-16T10:00:00Z", tags: ["work"] },
    { kind: "mail", sourceId: "msg-1", title: "预算审批", body: "机器人预算已批准，请查收附件", locator: "inbox/msg-1", author: "boss@example.com", visibility: "private", owner: "owner", allowed: ["teammate"], updatedAt: "2026-12-17T09:00:00Z" },
    { kind: "chat", sourceId: "c-9", title: "群聊", body: "今晚聚餐地点定了吗", locator: "group-1/c-9", visibility: "team", updatedAt: "2026-12-17T08:00:00Z" },
    { kind: "doc", sourceId: "doc-3", title: "公开手册", body: "机器人安全操作手册", locator: "https://example.com/manual", visibility: "public", updatedAt: "2026-12-01T00:00:00Z" },
  ];
}

describe("batch142 unified index", () => {
  test("四类条目规范化：id 前缀/哈希/权限默认 private 须 owner", () => {
    const index = make();
    expect(index.upsert(fakeEntries())).toEqual({ added: 4, updated: 0, unchanged: 0, deleted: 0 });
    expect(index.stats()).toEqual({ file: 1, mail: 1, chat: 1, doc: 1, total: 4 });
    const entry = index.get("file:/notes/plan.md")!;
    expect(entry.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.revision).toBe(1);
    expect(() => normalizeIndexEntry(
      { kind: "file", sourceId: "x", title: "t", body: "b", locator: "x" }, NOW, 1,
    )).toThrow(UnifiedIndexError);
    expect(() => normalizeIndexEntry(
      { kind: "file", sourceId: "x", title: "t", body: "b", locator: "" , visibility: "public"}, NOW, 1,
    )).toThrow(/locator/);
  });

  test("增量：不变不涨修订、变了涨修订、整源 full 删缺失、cursor 不回退", () => {
    const index = make();
    index.upsert(fakeEntries());
    expect(index.upsert(fakeEntries())).toEqual({ added: 0, updated: 0, unchanged: 4, deleted: 0 });
    const changed = fakeEntries()[0]!;
    changed.body = "机器人调试排期更新，预算翻倍";
    expect(index.upsert([changed]).updated).toBe(1);
    expect(index.get("file:/notes/plan.md")!.revision).toBe(2);
    const sync = index.syncSource("mail", [], { full: true, cursor: "2026-12-17" });
    expect(sync.deleted).toBe(1);
    expect(index.get("mail:msg-1")).toBeNull();
    expect(index.cursor("mail")).toBe("2026-12-17");
    expect(() => index.syncSource("mail", [], { cursor: "2026-12-16" })).toThrow(/cursor 回退/);
    expect(() => index.syncSource("mail", [fakeEntries()[0]!])).toThrow(/混入/);
    expect(index.remove(["chat:c-9", "chat:nope"])).toBe(1);
  });

  test("权限过滤 fail-closed：无 principal 只见 public，private 认 owner/allowed", () => {
    const index = make();
    index.upsert(fakeEntries());
    const anon = index.search("机器人");
    expect(anon.map((h) => h.entryId)).toEqual(["doc:doc-3"]);
    const owner = index.search("机器人", { principal: "owner" });
    expect(owner.map((h) => h.entryId).sort()).toEqual(["doc:doc-3", "file:/notes/plan.md", "mail:msg-1"]);
    const mate = index.search("机器人", { principal: "teammate" });
    expect(mate.map((h) => h.entryId).sort()).toEqual(["doc:doc-3", "mail:msg-1"]);
    const team = index.search("聚餐", { principal: "anyone" });
    expect(team.map((h) => h.entryId)).toEqual(["chat:c-9"]);
    expect(index.search("聚餐")).toEqual([]);
  });

  test("检索引用溯源：定位/作者/哈希/修订/片段 + kind/tag/时间过滤", () => {
    const index = make();
    index.upsert(fakeEntries());
    const hits = index.search("预算", { principal: "owner", kinds: ["mail"] });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      entryId: "mail:msg-1", locator: "inbox/msg-1", author: "boss@example.com", revision: 1,
    });
    expect(hits[0]!.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(hits[0]!.snippet).toContain("预算");
    expect(hits[0]!.score).toBeGreaterThan(0);
    expect(index.search("机器人", { principal: "owner", tags: ["work"] }).map((h) => h.kind)).toEqual(["file"]);
    expect(index.search("机器人", { principal: "owner", since: "2026-12-17T00:00:00Z" }).map((h) => h.entryId)).toEqual(["mail:msg-1"]);
    expect(index.search("")).toEqual([]);
    expect(index.search("不存在的词组xyz")).toEqual([]);
  });

  test("状态往返一致，篡改哈希/重复 id/坏版本拒绝", () => {
    const index = make();
    index.upsert(fakeEntries());
    index.syncSource("chat", [fakeEntries()[2]!], { cursor: "c-9" });
    const restored = UnifiedIndex.fromState(JSON.parse(JSON.stringify(index.toState())), () => NOW);
    expect(restored.stats().total).toBe(4);
    expect(restored.cursor("chat")).toBe("c-9");
    expect(restored.search("机器人", { principal: "owner" }).length).toBe(3);
    const tampered = JSON.parse(JSON.stringify(index.toState()));
    tampered.entries[0]!.body = "被改过的内容";
    expect(() => UnifiedIndex.fromState(tampered)).toThrow(/哈希对不上/);
    expect(() => UnifiedIndex.fromState({ version: 2, entries: [] })).toThrow(/版本/);
    const dup = JSON.parse(JSON.stringify(index.toState()));
    dup.entries.push(dup.entries[0]!);
    expect(() => UnifiedIndex.fromState(dup)).toThrow(/重复/);
  });

  test("校验拒绝：未知 kind/visibility/坏时间；正文超限截断明示", () => {
    const index = make();
    expect(() => index.upsert([{ kind: "web" as never, sourceId: "1", title: "t", body: "b", locator: "u", visibility: "public" }])).toThrow(/未知来源/);
    expect(() => index.upsert([{ kind: "doc", sourceId: "1", title: "t", body: "b", locator: "u", visibility: "secret" as never }])).toThrow(/visibility/);
    expect(() => index.upsert([{ kind: "doc", sourceId: "1", title: "t", body: "b", locator: "u", visibility: "public", updatedAt: "not-a-date" }])).toThrow(/合法时间/);
    index.upsert([{ kind: "doc", sourceId: "big", title: "大文档", body: "字".repeat(200_001), locator: "u", visibility: "public" }]);
    const big = index.get("doc:big")!;
    expect(big.bodyTruncated).toBe(true);
    expect(big.body.length).toBe(200_000);
  });
});
