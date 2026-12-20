// tests/node/test-batch104-memory-concurrency.test.ts — 第 104 批子任务 B。
// 钉住的事（收口第 103 批残余：syncMemoryIndex 同步版无法入 async
// per-path 串行链、与 async 并发同文件靠原子 rename 兜底）：
//   - async 调用即登记在飞；同步版同文件需写索引时抛 index_busy
//     明示拒绝（不写索引、不返回未落盘 id），飞行结束后恢复；
//   - 同步版无需写索引（缓存命中/与磁盘索引一致）时在飞期间只读
//     返回已落盘条目，id 稳定；
//   - appendMemory 在飞期间追加：正文不丢、来源会话登记待补，
//     下一次成功同步补记归属；flushMemoryIndex 在飞期间不交错写；
//   - deleteMemoryEntries 在飞期间整批拒绝、一条不删，飞行结束
//     后可删；
//   - async 并发同文件 + 同步交错尝试：不撞 id、不丢行、旧 id 稳定；
//   - async 失败（索引损坏）后在飞登记清理，修复后同步版可用；
//   - 在飞登记按路径隔离，别的路径同步版不受影响。
// 在飞窗口的确定性造法：syncMemoryIndexAsync 调用即同步登记在飞，
// 内层要等微任务才开跑——同一同步 tick 内调同步版必在飞内。
import { test, expect } from "bun:test";
import {
  appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendMemory, deleteMemoryEntries, flushMemoryIndex, listMemoryEntries,
  listMemoryEntriesAsync, memoryIndexPath, searchMemoryEntries,
  syncMemoryIndex, syncMemoryIndexAsync, MemoryDeleteError,
} from "../../src/memory.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b104-${tag}-`));

function seedMemory(home: string, lines: string[], name = "MEMORY.md"): string {
  const path = join(home, name);
  writeFileSync(path, lines.join("\n") + "\n", "utf-8");
  return path;
}

function indexIds(memoryPath: string): string[] {
  const index = JSON.parse(readFileSync(memoryIndexPath(memoryPath), "utf-8")) as {
    entries: { id: string }[];
  };
  return index.entries.map((e) => e.id);
}

function expectIndexBusy(fn: () => unknown): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MemoryDeleteError);
  expect((caught as MemoryDeleteError).reason).toBe("index_busy");
  expect((caught as Error).message).toContain("记忆索引正在异步同步");
  expect((caught as Error).message).toContain("未返回未落盘的条目 id");
}

test("batch104: 同步版需写索引且 async 在飞时抛 index_busy，不写索引，飞行后恢复", async () => {
  const home = tmpHome("busy");
  const memoryPath = seedMemory(home, [
    "- [2026-12-01 09:00] 第一条记忆。",
    "- [2026-12-02 09:00] 第二条记忆。",
    "第三条手工记忆。",
  ]);
  // 无索引起步：同步版需建索引，在飞期间必须明示拒绝且不落盘。
  const flight = listMemoryEntriesAsync(memoryPath, home);
  expectIndexBusy(() => listMemoryEntries(memoryPath, home));
  expectIndexBusy(() => syncMemoryIndex(memoryPath, "global"));
  expectIndexBusy(() => searchMemoryEntries(memoryPath, "记忆", { home }));
  expect(existsSync(memoryIndexPath(memoryPath))).toBe(false);
  const asyncList = await flight;
  expect(asyncList.length).toBe(3);
  expect(new Set(asyncList.map((e) => e.id)).size).toBe(3);
  // await 返回后在飞登记已清理：同步版立刻可用，id 与 async 一致。
  expect(listMemoryEntries(memoryPath, home)).toEqual(asyncList);
  expect(indexIds(memoryPath).sort()).toEqual(asyncList.map((e) => e.id).sort());
});

test("batch104: 同步版无需写索引时在飞期间只读返回已落盘条目", async () => {
  const home = tmpHome("readonly");
  const memoryPath = seedMemory(home, [
    "工业机器人调试先检查伺服驱动器参数。",
    "用户的店卖宠物用品。",
  ]);
  const baseline = listMemoryEntries(memoryPath, home); // 建索引 + 签名缓存
  expect(baseline.length).toBe(2);
  // 缓存命中路径：async 在飞，同步版只读返回同一套 id。
  const flight = listMemoryEntriesAsync(memoryPath, home);
  expect(listMemoryEntries(memoryPath, home)).toEqual(baseline);
  expect(searchMemoryEntries(memoryPath, "工业机器人调试", { home }).map((h) => h.entry.id))
    .toEqual([baseline[0]!.id]);
  expect(await flight).toEqual(baseline);

  // 无缓存但索引与文件一致路径：复制文件+索引到新路径（缓存未命中、
  // 构建结果与磁盘索引一致、无需写），在飞期间同步版照常返回且
  // 索引文件不被重写（inode 不变）。
  const copyPath = join(home, "COPY.md");
  copyFileSync(memoryPath, copyPath);
  copyFileSync(memoryIndexPath(memoryPath), memoryIndexPath(copyPath));
  const indexInoBefore = statSync(memoryIndexPath(copyPath)).ino;
  const copyFlight = syncMemoryIndexAsync(copyPath, "global");
  const copyList = syncMemoryIndex(copyPath, "global");
  expect(copyList.map((e) => e.id)).toEqual(baseline.map((e) => e.id));
  expect(statSync(memoryIndexPath(copyPath)).ino).toBe(indexInoBefore);
  expect((await copyFlight).map((e) => e.id)).toEqual(baseline.map((e) => e.id));
});

test("batch104: appendMemory 在飞期间追加不丢行、来源会话待补落盘", async () => {
  const home = tmpHome("append");
  const memoryPath = seedMemory(home, [
    "- [2026-12-01 09:00] 旧记忆一。",
    "- [2026-12-02 09:00] 旧记忆二。",
  ]);
  const baseline = listMemoryEntries(memoryPath, home);
  const indexBefore = readFileSync(memoryIndexPath(memoryPath), "utf-8");
  const flight = listMemoryEntriesAsync(memoryPath, home);
  // 在飞期间追加：正文立刻落盘，索引同步被拒（appendMemory 吞
  // index_busy），来源会话登记待补；索引文件此刻未被交错改写。
  appendMemory("在飞期间追加的新记忆", memoryPath, home, new Date(2026, 11, 17, 3, 40), "sess-104-append");
  expect(readFileSync(memoryPath, "utf-8")).toContain("在飞期间追加的新记忆");
  expect(readFileSync(memoryIndexPath(memoryPath), "utf-8")).toBe(indexBefore);
  expectIndexBusy(() => listMemoryEntries(memoryPath, home));
  // async 内层随后读到新行并消费待补归属：三行齐、旧 id 不变、
  // 新行归属 sess-104-append，id 不撞。
  const asyncList = await flight;
  expect(asyncList.length).toBe(3);
  expect(new Set(asyncList.map((e) => e.id)).size).toBe(3);
  expect(asyncList.slice(0, 2).map((e) => e.id)).toEqual(baseline.map((e) => e.id));
  const added = asyncList.find((e) => e.text.includes("在飞期间追加的新记忆"));
  expect(added?.source_session).toBe("sess-104-append");
  // 同步版随后读到同一套（归属已落盘，不回退成 null）。
  const syncList = listMemoryEntries(memoryPath, home);
  expect(syncList).toEqual(asyncList);
  expect(indexIds(memoryPath).sort()).toEqual(asyncList.map((e) => e.id).sort());
});

test("batch104: 已索引成 null 的最后一行，sessionIdForNew 明示可补记归属", async () => {
  const home = tmpHome("backfill");
  const memoryPath = seedMemory(home, ["旧记忆。"]);
  listMemoryEntries(memoryPath, home);
  appendFileSync(memoryPath, "外部追加后被 plain 同步索引的行。\n", "utf-8");
  const plain = listMemoryEntries(memoryPath, home);
  expect(plain[1]?.source_session).toBeNull();
  // 在飞期间明示归属：需写索引被拒并登记待补；飞行结束后归属落盘、
  // id 不变（async 内层消费或随后同步版消费，最终口径一致）。
  const flight = listMemoryEntriesAsync(memoryPath, home);
  expectIndexBusy(() => syncMemoryIndex(memoryPath, "global", { sessionIdForNew: "sess-104-retry" }));
  await flight;
  const after = listMemoryEntries(memoryPath, home);
  expect(after.map((e) => e.id)).toEqual(plain.map((e) => e.id));
  expect(after[1]?.source_session).toBe("sess-104-retry");
  expect(after[0]?.source_session).toBeNull(); // 非最后一行不被错记
});

test("batch104: flushMemoryIndex 在飞期间不交错写，飞行后行不丢", async () => {
  const home = tmpHome("flush");
  const memoryPath = seedMemory(home, ["旧记忆。"]);
  const baseline = listMemoryEntries(memoryPath, home);
  appendMemory("批量追加一", memoryPath, home, undefined, null, { deferIndex: true });
  appendMemory("批量追加二", memoryPath, home, undefined, null, { deferIndex: true });
  const indexBefore = readFileSync(memoryIndexPath(memoryPath), "utf-8");
  const flight = listMemoryEntriesAsync(memoryPath, home);
  flushMemoryIndex(memoryPath, home); // 在飞被拒但被吞，不抛、不写
  expect(readFileSync(memoryIndexPath(memoryPath), "utf-8")).toBe(indexBefore);
  const asyncList = await flight;
  expect(asyncList.length).toBe(3);
  expect(asyncList[0]?.id).toBe(baseline[0]?.id);
  expect(asyncList.map((e) => e.text)).toEqual(["旧记忆。", "批量追加一", "批量追加二"]);
  expect(listMemoryEntries(memoryPath, home)).toEqual(asyncList);
});

test("batch104: deleteMemoryEntries 在飞期间整批拒绝，飞行后可删", async () => {
  const home = tmpHome("delete");
  const memoryPath = seedMemory(home, ["要删的记忆。", "要留的记忆。"]);
  const baseline = listMemoryEntries(memoryPath, home);
  const contentBefore = readFileSync(memoryPath, "utf-8");
  const flight = listMemoryEntriesAsync(memoryPath, home);
  expectIndexBusy(() => deleteMemoryEntries(memoryPath, { ids: [baseline[0]!.id], home }));
  // 一条没删：正文与索引原样。
  expect(readFileSync(memoryPath, "utf-8")).toBe(contentBefore);
  expect(indexIds(memoryPath).sort()).toEqual(baseline.map((e) => e.id).sort());
  await flight;
  const result = deleteMemoryEntries(memoryPath, { ids: [baseline[0]!.id], home });
  expect(result.deleted.map((e) => e.id)).toEqual([baseline[0]!.id]);
  expect(result.remaining).toBe(1);
  expect(listMemoryEntries(memoryPath, home).map((e) => e.id)).toEqual([baseline[1]!.id]);
});

test("batch104: async 并发同文件 + 同步交错尝试不撞 id、不丢行", async () => {
  const home = tmpHome("conc");
  const memoryPath = seedMemory(home, [
    "工业机器人调试要点一：检查伺服驱动器。",
    "工业机器人调试要点二：校准零点。",
    "工业机器人调试要点三：记录转速曲线。",
    "工业机器人调试要点四：复核温度。",
    "工业机器人调试要点五：保存参数备份。",
    "工业机器人调试要点六：试运行观察。",
  ]);
  // 无索引起步：8 个 async 并发排队，同步版同 tick 交错尝试需写
  // 索引一律 index_busy，不 mint 未落盘 id。
  const flights = Array.from({ length: 8 }, () => listMemoryEntriesAsync(memoryPath, home));
  expectIndexBusy(() => listMemoryEntries(memoryPath, home));
  expectIndexBusy(() => listMemoryEntries(memoryPath, home));
  const lists = await Promise.all(flights);
  const firstIds = lists[0]!.map((e) => e.id);
  expect(firstIds.length).toBe(6);
  expect(new Set(firstIds).size).toBe(6);
  for (const list of lists) expect(list.map((e) => e.id)).toEqual(firstIds);
  expect(indexIds(memoryPath).sort()).toEqual([...firstIds].sort());
  expect(listMemoryEntries(memoryPath, home).map((e) => e.id)).toEqual(firstIds);

  // 外部追加新行后再并发：旧 id 稳定、新 id 全员一致、行不丢。
  appendFileSync(memoryPath, "工业机器人调试要点七：收尾归档。\n", "utf-8");
  const flights2 = Array.from({ length: 8 }, () => listMemoryEntriesAsync(memoryPath, home));
  expectIndexBusy(() => listMemoryEntries(memoryPath, home));
  const lists2 = await Promise.all(flights2);
  const secondIds = lists2[0]!.map((e) => e.id);
  expect(secondIds.length).toBe(7);
  expect(new Set(secondIds).size).toBe(7);
  expect(secondIds.slice(0, 6)).toEqual(firstIds);
  for (const list of lists2) expect(list.map((e) => e.id)).toEqual(secondIds);
  expect(indexIds(memoryPath).sort()).toEqual([...secondIds].sort());
  expect(listMemoryEntries(memoryPath, home).map((e) => e.id)).toEqual(secondIds);
});

test("batch104: async 失败后在飞登记清理，修复索引后同步版可用", async () => {
  const home = tmpHome("failclean");
  const memoryPath = seedMemory(home, ["工业机器人调试先检查伺服驱动器参数。"]);
  await listMemoryEntriesAsync(memoryPath, home); // 建索引
  writeFileSync(memoryIndexPath(memoryPath), "{损坏的索引 JSON，填充填充填充", "utf-8");
  const flight = listMemoryEntriesAsync(memoryPath, home);
  await expect(flight).rejects.toThrow("记忆索引已损坏");
  // 失败也清理在飞登记：删掉损坏索引后同步版立刻能重建（若登记
  // 残留，这里会抛 index_busy 而不是重建成功）。
  rmSync(memoryIndexPath(memoryPath));
  const rebuilt = listMemoryEntries(memoryPath, home);
  expect(rebuilt.length).toBe(1);
  expect(existsSync(memoryIndexPath(memoryPath))).toBe(true);
});

test("batch104: 在飞登记按路径隔离，别的路径同步版不受影响", async () => {
  const home = tmpHome("isolated");
  const pathA = seedMemory(home, ["甲文件的记忆。"], "A.md");
  const pathB = seedMemory(home, ["乙文件的记忆。"], "B.md");
  const flightA = syncMemoryIndexAsync(pathA, "global");
  // B 需建索引（需写），但 A 的在飞不拦 B。
  const listB = syncMemoryIndex(pathB, "global");
  expect(listB.length).toBe(1);
  expect(existsSync(memoryIndexPath(pathB))).toBe(true);
  expectIndexBusy(() => syncMemoryIndex(pathA, "global"));
  const listA = await flightA;
  expect(listA.length).toBe(1);
  expect(syncMemoryIndex(pathA, "global")).toEqual(listA);
});

test("batch104: 源码守卫（在飞登记、index_busy 口径、行为变化注释）", () => {
  const memory = readFileSync(join(root, "src/memory.ts"), "utf-8");
  expect(memory).toContain("memoryIndexAsyncInFlight");
  expect(memory).toContain("memoryPendingSessions");
  expect(memory).toContain('"index_busy"');
  expect(memory).toContain("第 104 批行为变化");
  expect(memory).toContain("不返回\n *   未落盘的 id（不假成功）");
  expect(memory).not.toContain("仍靠原子 rename + 签名缓存兜底（与既有跨进程口径一致）");
  expect(memory.toLowerCase()).not.toContain("angel");
});
