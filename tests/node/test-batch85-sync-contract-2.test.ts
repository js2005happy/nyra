// tests/node/test-batch85-sync-contract-2.test.ts — 第 85 批子任务 A 守卫。
//
// 84 批登记残余的生产切 async：
//   - cli 改 await Gateway.createAsync 预载，不再同步 new Gateway；
//   - groups 路由同步面切 async：createAsync/getAsync/listRoomsAsync
//     与 readRoom/readRoomRaw/writeRoom 整链 async（明文 Key 迁移
//     写回、符号链接拒绝、错误文案与同步版逐字一致）；
//   - chief 候选/提议/创建加 async 面，runChiefGroup 账本切 async；
//   - groupEvents 抽零 import 叶子 src/groupEvents.ts，gateway 字段
//     初始化不再因 GroupEventHub 同步拉 chiefGroup（chiefGroup 再
//     导出，旧导入路径不变）；
//   - 同步公开兼容面保留（send/sessionsView、groups/chief 同步面、
//     构造器同步 new GroupStore），静态 import 不翻动态、闭包不回潮。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GroupStore, GroupError } from "../../src/groups.ts";
import {
  ChiefError, chiefCandidates, chiefCandidatesAsync, createChiefGroupAsync,
  listChiefRuns, proposeChiefGroup, proposeChiefGroupAsync,
  GroupEventHub as HubFromChief,
} from "../../src/chiefGroup.ts";
import { GroupEventHub } from "../../src/groupEvents.ts";
import { Gateway } from "../../src/gateway.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

// ---- groupEvents 叶子 ----

test("batch85: groupEvents 叶子零 import、chiefGroup 再导出同一类", () => {
  const leaf = read("src/groupEvents.ts");
  expect(leaf).not.toContain("import ");
  expect(leaf).not.toContain("from \"");
  expect(HubFromChief).toBe(GroupEventHub);
  const hub = new GroupEventHub(2);
  hub.push("r", "a", {});
  hub.push("r", "b", {});
  hub.push("r", "c", {});
  expect(hub.since("r", 0).events.map((e) => e.type)).toEqual(["b", "c"]);
  expect(hub.since("r", 3)).toEqual({ events: [], next: 3 });
});

// ---- groups async 面等价 ----

test("batch85: createAsync/getAsync/listRoomsAsync 与同步面等价", async () => {
  const home = tmpHome("nyra-b85-groups-");
  const store = await GroupStore.openAsync(join(home, "groups"));
  expect(await store.listRoomsAsync()).toEqual([]);
  const room = await store.createAsync("room-a", "甲群");
  expect(room.id).toBe("room-a");
  expect(room.bots.length).toBeGreaterThanOrEqual(2);
  // 公开返回不含 Key 字段（与同步版一致）。
  for (const b of room.bots) {
    expect(b).not.toHaveProperty("api_keys");
    expect(b).not.toHaveProperty("api_keys_enc");
  }
  expect(await store.getAsync("room-a")).toEqual(store.get("room-a"));
  expect(await store.listRoomsAsync()).toEqual(store.listRooms());
  expect((await store.listRoomsAsync())[0]).toMatchObject({ id: "room-a", name: "甲群", messages: 0 });
  // 重复创建 / 不存在：错误文案与同步版逐字一致。
  await expect(store.createAsync("room-a", "甲群")).rejects.toThrow("群 room-a 已存在");
  expect(() => store.create("room-a", "甲群")).toThrow("群 room-a 已存在");
  await expect(store.getAsync("nope")).rejects.toThrow("群 nope 不存在");
  expect(() => store.get("nope")).toThrow("群 nope 不存在");
  await expect(store.createAsync("room-b", "乙群", [])).rejects.toBeInstanceOf(GroupError);
});

test("batch85: getAsync 明文 Key 迁移写回（读到即迁、落盘无明文）", async () => {
  const home = tmpHome("nyra-b85-migrate-");
  const groupsRoot = join(home, "groups");
  mkdirSync(join(groupsRoot, "legacy"), { recursive: true });
  const bot = (id: string) => ({
    id, name: id, role: "r", instructions: "i", provider: null, model: null,
    api_keys: ["sk-plain-legacy"], api_keys_enc: null, mode: "readonly",
    fallback_enabled: null, fallback_providers: null,
  });
  writeFileSync(join(groupsRoot, "legacy", "room.json"), JSON.stringify({
    id: "legacy", name: "旧群", bots: [bot("a1"), bot("b1")], messages: [],
    created_at: "2026-01-01T00:00:00+00:00", instance_id: "x",
  }));
  const store = new GroupStore(groupsRoot);
  const room = await store.getAsync("legacy");
  expect(room.bots).toHaveLength(2);
  const onDisk = readFileSync(join(groupsRoot, "legacy", "room.json"), "utf-8");
  expect(onDisk).not.toContain("sk-plain-legacy");
  expect(onDisk).toContain("api_keys_enc");
  // 迁移后同步面读同一结果。
  expect(store.get("legacy")).toEqual(room);
});

test("batch85: listRoomsAsync 跳过损坏房间、getAsync 拒绝符号链接", async () => {
  const home = tmpHome("nyra-b85-corrupt-");
  const store = new GroupStore(join(home, "groups"));
  await store.createAsync("good", "好群");
  mkdirSync(join(home, "groups", "broken"), { recursive: true });
  writeFileSync(join(home, "groups", "broken", "room.json"), "{坏 json");
  expect((await store.listRoomsAsync()).map((r) => r.id)).toEqual(["good"]);
  expect(store.listRooms().map((r) => r.id)).toEqual(["good"]);
  await expect(store.getAsync("broken")).rejects.toThrow("群 broken 的数据无法读取");

  const target = join(home, "elsewhere.json");
  writeFileSync(target, JSON.stringify({ id: "linked", name: "x", bots: [], messages: [] }));
  mkdirSync(join(home, "groups", "linked"), { recursive: true });
  symlinkSync(target, join(home, "groups", "linked", "room.json"));
  await expect(store.getAsync("linked")).rejects.toThrow("拒绝操作符号链接路径：linked");
  expect(() => store.get("linked")).toThrow("拒绝操作符号链接路径：linked");
});

// ---- chief async 面 ----

test("batch85: chief 候选/提议 async 与同步等价、创建 async 落账本", async () => {
  const home = tmpHome("nyra-b85-chief-");
  expect(await chiefCandidatesAsync(home)).toEqual(chiefCandidates(home));
  expect(await proposeChiefGroupAsync(home, "整理资料")).toEqual(proposeChiefGroup(home, "整理资料"));
  await expect(proposeChiefGroupAsync(home, "  ")).rejects.toThrow("先说要做什么");

  const store = new GroupStore(join(home, "groups"));
  const { candidates } = await chiefCandidatesAsync(home);
  const members = candidates.slice(0, 2).map((c) => c.id);
  const { run, room } = await createChiefGroupAsync(home, store, { task: "整理资料", members });
  expect(room.id).toBe(run.room_id);
  expect(run.status).toBe("running");
  expect(run.steps).toHaveLength(2);
  expect(listChiefRuns(home).map((r) => r.id)).toEqual([run.id]);
  expect(await store.getAsync(run.room_id)).toMatchObject({ id: run.room_id });
  // 成员不足：错误文案与同步版一致。
  await expect(createChiefGroupAsync(home, store, { task: "x", members: [members[0]] }))
    .rejects.toBeInstanceOf(ChiefError);
});

// ---- gateway / cli 生产切换登记 ----

test("batch85: Gateway.createAsync 预载后 groups async 面可用", async () => {
  const home = tmpHome("nyra-b85-gw-");
  const gw = await Gateway.createAsync({ home, workdir: home, port: 0 });
  expect(gw.groups).toBeInstanceOf(GroupStore);
  expect(await gw.groups.listRoomsAsync()).toEqual([]);
  expect(gw.groupEvents).toBeInstanceOf(GroupEventHub);
  expect(existsSync(join(home, "groups"))).toBe(false);
});

test("batch85: cli/gateway 生产路径已切 async、同步兼容面保留、静态边不翻动态", () => {
  const cli = read("src/cli.ts");
  expect(cli).toContain("await Gateway.createAsync({");
  expect(cli).not.toContain("new Gateway({");

  const gw = read("src/gateway.ts");
  // groups/chief 路由 async 面。
  expect(gw).toContain("await this.groups.listRoomsAsync()");
  expect(gw).toContain("await this.groups.getAsync(groupMatch[1]!)");
  expect(gw).toContain("await this.groups.createAsync(");
  expect(gw).toContain("await this.groups.getAsync(groupMsgMatch[1]!)");
  expect(gw).toContain("await this.groups.getAsync(roomId)");
  expect(gw).toContain("await chiefCandidatesAsync(this.home");
  expect(gw).toContain("await proposeChiefGroupAsync(this.home");
  expect(gw).toContain("await createChiefGroupAsync(this.home");
  expect(gw).not.toContain("this.groups.listRooms()");
  expect(gw).not.toContain("this.groups.get(");
  expect(gw).not.toContain("this.groups.create(");
  // groupEvents 只拉叶子；chiefGroup 静态边只剩同步兼容面。
  expect(gw).toContain('import { GroupEventHub } from "./groupEvents.ts";');
  expect(gw).toContain("groupEvents = new GroupEventHub();");
  expect(gw).not.toContain("GroupEventHub, ChiefError");
  // 同步公开兼容面保留、静态 import 不翻动态（83/84 批守卫同钉）。
  expect(gw).toContain("send(sessionId: string, text: string");
  expect(gw).toContain("sessionsView(): Record<string, unknown>");
  expect(gw).toContain("this.groups = new GroupStore(");
  expect(gw).toContain("groups: GroupStore;");
  expect(gw).not.toContain('import("./chiefGroup.ts")');
  expect(gw).not.toContain('import("./groups.ts")');
  expect(gw).toContain("第 85 批生产切 async");

  const groups = read("src/groups.ts");
  expect(groups).toContain("async createAsync(");
  expect(groups).toContain("async getAsync(");
  expect(groups).toContain("async listRoomsAsync(");
  expect(groups).toContain("private async readRoomAsync(");
  // 同步面保留。
  expect(groups).toContain("create(roomId: string, name: string");
  expect(groups).toContain("get(roomId: string): PublicRoom");
  expect(groups).toContain("listRooms(): RoomSummary[]");

  const chief = read("src/chiefGroup.ts");
  expect(chief).toContain("export async function createChiefGroupAsync");
  expect(chief).toContain('export { GroupEventHub, type GroupEvent } from "./groupEvents.ts";');
  expect(chief).toContain("export function createChiefGroup(");
});
