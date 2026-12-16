// tests/node/test-batch83-browser-egress-sync-contract.test.ts — 第 83 批守卫。
//
// 1) 浏览器层出口重绑定收紧：Nyra 自启浏览器启动参数把云元数据主机名
//    在解析层钉成解析失败（重定向/子资源跳去这些名字也解析不了）；
//    不做全域 MAP *、不强制代理（代理 fail-closed 默认不改）、私网
//    合法场景不误伤。诚实边界：IP 字面量/私网重绑定/用户自开浏览器
//    仍是残余，见 src/browserUse.ts 文件头登记——本守卫同时钉住
//    tools.ts 两处导航前预检（元数据硬线）不被悄悄摘掉。
// 2) hitl/chiefGroup/groups 同步契约（gateway 闭包卡点）：第 83 批
//    复核结论为无可安全拆的同步边，保持静态；本守卫钉现状——将来
//    真要拆（先改 send/sessionsView 同步契约），须同步改登记注释
//    与本守卫，不许悄悄翻动态 import 引入未预载竞态。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BROWSER_METADATA_RESOLVER_RULES,
  browserLaunchArgs,
} from "../../src/browserUse.ts";
import { isBotMutedForSession, activeHandoffForSession } from "../../src/hitl.ts";
import { GroupEventHub, listChiefRuns } from "../../src/chiefGroup.ts";
import { GroupStore } from "../../src/groups.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

// ---- 1) 浏览器出口收紧 ----

test("batch83: 元数据主机名解析层硬线（自启浏览器启动参数）", () => {
  const args = browserLaunchArgs(9222, "/tmp/profile", false);
  expect(args).toContain(`--host-resolver-rules=${BROWSER_METADATA_RESOLVER_RULES}`);
  for (const host of ["metadata.google.internal", "metadata.google", "instance-data"]) {
    expect(BROWSER_METADATA_RESOLVER_RULES).toContain(`MAP ${host} ~NOTFOUND`);
  }
  expect(args).toContain("--no-pings");
  expect(args).toContain("--remote-debugging-port=9222");
  expect(args).toContain("--user-data-dir=/tmp/profile");
  expect(args).not.toContain("--headless=new");
  expect(browserLaunchArgs(9222, "/tmp/profile", true)).toContain("--headless=new");
});

test("batch83: 不做全域映射、不强制代理、私网不误伤", () => {
  const args = browserLaunchArgs(9222, "/tmp/profile", true);
  // 全域 MAP * 会污染共享浏览器且误伤机主审批确认的私网/本地开发站。
  expect(BROWSER_METADATA_RESOLVER_RULES).not.toContain("MAP *");
  expect(BROWSER_METADATA_RESOLVER_RULES).not.toContain("127.0.0.1");
  expect(BROWSER_METADATA_RESOLVER_RULES).not.toContain("localhost");
  // 代理 fail-closed 默认不改：启动参数不夹带代理设置。
  expect(args.some((a) => a.startsWith("--proxy"))).toBe(false);
  expect(args.some((a) => a.includes("host-resolver-rules") && a.includes("EXCLUDE"))).toBe(false);
});

test("batch83: ensureBrowser 真走 browserLaunchArgs（不是死代码）", () => {
  const src = read("src/browserUse.ts");
  expect(src).toContain("const args = browserLaunchArgs(port, profile, headless);");
  // 诚实边界登记在文件头，残余不假装已根治。
  expect(src).toContain("IP 字面量（如 169.254.169.254）");
  expect(src).toContain("连上用户自己开的");
});

test("batch83: tools.ts 两处导航前预检（元数据硬线）仍在", () => {
  const tools = read("src/tools.ts");
  const prechecks = tools.match(/await assertPublicUrl\(url, \{ allowPrivate: true \}\)/g) ?? [];
  // browser_navigate + browser_tabs new 各一处；摘掉任何一处都要先过本守卫。
  expect(prechecks.length).toBeGreaterThanOrEqual(2);
  expect(tools).toContain("第 73 批登记（钉不了）");
});

// ---- 2) 同步契约钉现状 ----

test("batch83: hitl 静默门保持同步签名（非 Promise）", () => {
  // 不存在的 home：账本文件不存在 → 不静默，且同步返回 boolean。
  const muted = isBotMutedForSession("/nonexistent-nyra-home-batch83", "s1");
  expect(muted).toBe(false);
  expect(activeHandoffForSession("/nonexistent-nyra-home-batch83", "s1")).toBeNull();
  const hitl = read("src/hitl.ts");
  expect(hitl).toContain("export function isBotMutedForSession(home: string, sessionId: string): boolean");
  expect(hitl).not.toContain("export async function isBotMutedForSession");
});

test("batch83: chiefGroup 同步面（GroupEventHub/listChiefRuns）保持同步", () => {
  const hub = new GroupEventHub(2);
  hub.push("r", "a", {});
  hub.push("r", "b", {});
  hub.push("r", "c", {});
  expect(hub.since("r", 0).events.map((e) => e.type)).toEqual(["b", "c"]);
  expect(listChiefRuns("/nonexistent-nyra-home-batch83")).toEqual([]);
  const chief = read("src/chiefGroup.ts");
  expect(chief).toContain("export function listChiefRuns(home: string, roomId?: string): ChiefRun[]");
});

test("batch83: gateway 三边保持静态 import、同步契约点未翻 async", () => {
  const gw = read("src/gateway.ts");
  expect(gw).toContain('import { activeHandoffForSession, isBotMutedForSession } from "./hitl.ts";');
  expect(gw).toContain('import { GroupStore, type BotConfig, type RoomMessage } from "./groups.ts";');
  expect(gw).toContain('} from "./chiefGroup.ts";');
  // 不许悄悄改动态载入（未预载竞态：全静默误伤或 fail-open）。
  expect(gw).not.toContain('import("./hitl.ts")');
  expect(gw).not.toContain('import("./chiefGroup.ts")');
  expect(gw).not.toContain('import("./groups.ts")');
  // 同步契约点：send() 同步签名 + 静默门判定、sessionsView 同步、字段初始化、构造器 new。
  expect(gw).toContain("send(sessionId: string, text: string");
  expect(gw).not.toContain("async send(sessionId: string");
  expect(gw).toContain("if (isBotMutedForSession(this.home, sessionId))");
  expect(gw).toContain("sessionsView(): Record<string, unknown>");
  expect(gw).toContain("groupEvents = new GroupEventHub();");
  expect(gw).toContain("this.groups = new GroupStore(");
  expect(gw).toContain("groups: GroupStore;");
  // 第 83 批复核登记在场。
  expect(gw).toContain("第 83 批复核（结论：三边均无可安全拆的同步边");
});

test("batch83: GroupStore 构造同步可用（gateway 构造器契约）", () => {
  const store = new GroupStore("/tmp/nyra-batch83-groups");
  expect(store.root).toContain("nyra-batch83-groups");
});
