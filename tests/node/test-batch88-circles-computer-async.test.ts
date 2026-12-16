// tests/node/test-batch88-circles-computer-async.test.ts — 第 88 批子任务 B 守卫。
//
// circles（src/circles.ts）与电脑账本（src/bot/computer.ts）同步读写面
// 补 Async 双生（87 批登记两账本无 async 面）：共用核心、文案/损坏备份/
// fail-closed 口径逐字一致，写临界区同步与 async 共用同一把目录锁互斥
// （此前无锁，本批同步面一并进锁），同步面标 @deprecated。生产调用方
// 切换不在本批（登记残余：tools/gateway/channels/bot 等同步调用方未切；
// 好友账本/peer 审计/准入账本/RunStore/keystore 无 async 面，async 双生
// 里仍同步小段调用）。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CIRCLES_FILE,
  admissionDetail,
  admissionDetailAsync,
  bindChannelSenderAsync,
  checkCircleInbound,
  checkCircleInboundAsync,
  createCircle,
  createCircleAsync,
  deleteCircleAsync,
  inviteToCircleAsync,
  isAdmittedAsync,
  listBindings,
  listBindingsAsync,
  listCircles,
  listCirclesAsync,
  loadCircleBook,
  loadCircleBookAsync,
  memberCirclesAsync,
  resolveSenderIdentityAsync,
  revokeFromCircleAsync,
  saveCircleBookAsync,
  unbindChannelSenderAsync,
} from "../../src/circles.ts";
import { loadFriendBook, saveFriendBook, type FriendBook } from "../../src/peerCard.ts";
import { defaultSoul, saveSoul } from "../../src/soul.ts";
import {
  COMPUTER_STORE_FILE,
  checkComputerAccessAsync,
  computerForAgentAsync,
  computerResourceSummary,
  computerResourceSummaryAsync,
  computersDueForSleepAsync,
  createComputer,
  createComputerAsync,
  getComputer,
  getComputerAsync,
  getComputerCredentialAsync,
  listComputerCredentialsAsync,
  listComputers,
  listComputersAsync,
  loadComputerProfileAsync,
  loadComputerStore,
  loadComputerStoreAsync,
  readComputerActivity,
  readComputerActivityAsync,
  recordBrowserVisitAsync,
  recordComputerActivityAsync,
  removeComputerAsync,
  removeComputerCredentialAsync,
  saveComputerProfileAsync,
  saveComputerStoreAsync,
  sleepComputer,
  sleepComputerAsync,
  sleepDueComputersAsync,
  storeComputerCredentialAsync,
  touchComputerActivityAsync,
  wakeComputerAsync,
} from "../../src/bot/computer.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanup(home: string): void {
  rmSync(home, { recursive: true, force: true });
}

function seedFriend(home: string, name: string): void {
  let book: FriendBook;
  try {
    book = loadFriendBook(home);
  } catch {
    book = { version: 1, friends: [], circles: [{ name: "default", created_at: new Date().toISOString() }] };
  }
  const now = new Date().toISOString();
  book.friends.push({
    name,
    url: "http://127.0.0.1:9/mcp",
    card_hash: "seed",
    circle: "default",
    tier: "readonly" as const,
    outbound: "accepted" as const,
    inbound: "accepted" as const,
    blocked: false,
    code_hash: null,
    created_at: now,
    updated_at: now,
  });
  saveFriendBook(home, book);
}

function corruptBackups(home: string, prefix: string): string[] {
  return readdirSync(home).filter((f) => f.startsWith(`${prefix}.corrupt-`));
}

// ---------------------------------------------------------------------------
// circles async 面
// ---------------------------------------------------------------------------

test("circles async 全流程与同步读回一致（建/引/绑/判定/撤销/删）", async () => {
  const home = tmpHome("nyra-b88-circles-");
  try {
    seedFriend(home, "alice");
    const circle = await createCircleAsync(home, "work", { description: "工作圈" });
    expect(circle.name).toBe("work");
    const member = await inviteToCircleAsync(home, { circle: "work", identity: "alice" });
    expect(member.identity).toBe("alice");
    const binding = await bindChannelSenderAsync(home, { channel: "telegram", sender: "42", identity: "alice" });
    expect(binding.identity).toBe("alice");

    expect((await listCirclesAsync(home)).map((c) => c.name)).toEqual(["work"]);
    expect(listCircles(home)[0]!.members.map((m) => m.identity)).toEqual(["alice"]);
    expect(await memberCirclesAsync(home, "alice")).toEqual(["work"]);
    expect(await isAdmittedAsync(home, "alice")).toBe(true);
    expect(await isAdmittedAsync(home, "owner")).toBe(true);
    expect(await admissionDetailAsync(home, "alice")).toEqual(admissionDetail(home, "alice"));
    expect(await resolveSenderIdentityAsync(home, "telegram", "42")).toBe("alice");
    expect((await listBindingsAsync(home)).length).toBe(1);
    expect(listBindings(home).length).toBe(1);
    const inbound = await checkCircleInboundAsync(home, "telegram", "42");
    expect(inbound).toEqual(checkCircleInbound(home, "telegram", "42"));
    expect(inbound.admitted).toBe(true);
    expect((await checkCircleInboundAsync(home, "telegram", "99")).admitted).toBe(false);

    await unbindChannelSenderAsync(home, "telegram", "42");
    expect(await resolveSenderIdentityAsync(home, "telegram", "42")).toBeNull();
    await revokeFromCircleAsync(home, "work", "alice");
    expect(await isAdmittedAsync(home, "alice")).toBe(false);
    await deleteCircleAsync(home, "work");
    expect(await listCirclesAsync(home)).toEqual([]);
    expect(loadCircleBook(home).deleted?.map((d) => d.name)).toEqual(["work"]);
    // 锁目录用完即清，不留残锁。
    expect(existsSync(join(home, ".circles-ledger.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("circles async 损坏账本先备份再抛错、结构不对不备份（文案同同步版）", async () => {
  const home = tmpHome("nyra-b88-circles-corrupt-");
  try {
    writeFileSync(join(home, CIRCLES_FILE), "{不是 json", "utf-8");
    let asyncMsg = "";
    try {
      await loadCircleBookAsync(home);
    } catch (err) {
      asyncMsg = err instanceof Error ? err.message : String(err);
    }
    expect(asyncMsg).toContain(`${CIRCLES_FILE} 已损坏，已备份到 `);
    expect(corruptBackups(home, CIRCLES_FILE).length).toBe(1);
    expect(existsSync(join(home, CIRCLES_FILE))).toBe(false);

    writeFileSync(join(home, CIRCLES_FILE), "{也不是", "utf-8");
    let syncMsg = "";
    try {
      loadCircleBook(home);
    } catch (err) {
      syncMsg = err instanceof Error ? err.message : String(err);
    }
    // 文案只差备份路径里的时间戳，前缀逐字一致。
    expect(syncMsg.split(".corrupt-")[0]).toBe(asyncMsg.split(".corrupt-")[0]);

    writeFileSync(join(home, CIRCLES_FILE), JSON.stringify({ version: 1 }), "utf-8");
    const before = corruptBackups(home, CIRCLES_FILE).length;
    await expect(loadCircleBookAsync(home)).rejects.toThrow(`${CIRCLES_FILE} 结构不对（须含 circles 与 bindings 两个列表）`);
    expect(corruptBackups(home, CIRCLES_FILE).length).toBe(before);
    expect(existsSync(join(home, CIRCLES_FILE))).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("circles async 热路径 fail-closed：账本损坏不准入、不抛错（详情面照样抛）", async () => {
  const home = tmpHome("nyra-b88-circles-fc-");
  try {
    seedFriend(home, "alice");
    writeFileSync(join(home, CIRCLES_FILE), "{坏", "utf-8");
    expect((await checkCircleInboundAsync(home, "telegram", "42")).admitted).toBe(false);
    writeFileSync(join(home, CIRCLES_FILE), "{坏", "utf-8");
    expect(await resolveSenderIdentityAsync(home, "telegram", "42")).toBeNull();
    writeFileSync(join(home, CIRCLES_FILE), "{坏", "utf-8");
    expect(await isAdmittedAsync(home, "alice")).toBe(false);
    writeFileSync(join(home, CIRCLES_FILE), "{坏", "utf-8");
    await expect(admissionDetailAsync(home, "alice")).rejects.toThrow("已损坏");
    // 机主不读账本，永远准入。
    expect(await isAdmittedAsync(home, "owner")).toBe(true);
    expect((await admissionDetailAsync(home, "owner")).admitted).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("circles 同步/async 写并发互斥：不同名全落盘、同名只有一个成功", async () => {
  const home = tmpHome("nyra-b88-circles-lock-");
  try {
    const names = ["a1", "a2", "a3", "a4", "a5", "a6"];
    await Promise.all(names.map((n) => createCircleAsync(home, n)));
    createCircle(home, "sync-one");
    expect(listCircles(home).map((c) => c.name).sort()).toEqual([...names, "sync-one"].sort());

    const settled = await Promise.allSettled([
      createCircleAsync(home, "dup"),
      createCircleAsync(home, "dup"),
      createCircleAsync(home, "dup"),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled").length).toBe(1);
    expect(settled.filter((s) => s.status === "rejected").length).toBe(2);
    expect(listCircles(home).filter((c) => c.name === "dup").length).toBe(1);
  } finally {
    cleanup(home);
  }
});

test("circles stale 锁（死 pid）同步与 async 写都回收，不卡死", async () => {
  const home = tmpHome("nyra-b88-circles-stale-");
  try {
    const lockDir = join(home, ".circles-ledger.lock");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: 99999999, createdAt: Date.now(), token: "dead" }), "utf-8");
    await createCircleAsync(home, "after-stale");
    expect(listCircles(home).map((c) => c.name)).toEqual(["after-stale"]);

    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: 99999999, createdAt: Date.now(), token: "dead" }), "utf-8");
    createCircle(home, "sync-after-stale");
    expect(listCircles(home).map((c) => c.name).sort()).toEqual(["after-stale", "sync-after-stale"]);
  } finally {
    cleanup(home);
  }
});

test("circles saveCircleBookAsync 原子往返，同步读回一致", async () => {
  const home = tmpHome("nyra-b88-circles-save-");
  try {
    await saveCircleBookAsync(home, { version: 1, circles: [], bindings: [] });
    expect(loadCircleBook(home)).toEqual({ version: 1, circles: [], bindings: [] });
    expect(await loadCircleBookAsync(home)).toEqual(loadCircleBook(home));
  } finally {
    cleanup(home);
  }
});

// ---------------------------------------------------------------------------
// 电脑账本 async 面
// ---------------------------------------------------------------------------

test("电脑账本 async 全流程与同步读回一致（建/查/休眠/唤醒/凭证/访问/活动/删）", async () => {
  const home = tmpHome("nyra-b88-computer-");
  try {
    saveSoul(home, defaultSoul("nyra"));
    saveSoul(home, defaultSoul("helper"));
    const computer = await createComputerAsync(home, { agent: "nyra" });
    expect(computer.agent).toBe("nyra");
    expect((await getComputerAsync(home, computer.id)).id).toBe(computer.id);
    expect(getComputer(home, computer.id).id).toBe(computer.id);
    expect((await listComputersAsync(home)).map((c) => c.id)).toEqual([computer.id]);
    expect(listComputers(home).map((c) => c.id)).toEqual([computer.id]);
    expect((await computerForAgentAsync(home, "nyra"))?.id).toBe(computer.id);
    expect(await computerForAgentAsync(home, "helper")).toBeNull();
    expect(await computerResourceSummaryAsync(home, 8192)).toEqual(computerResourceSummary(home, 8192));

    expect((await checkComputerAccessAsync(home, computer.id, "nyra", "write")).decision).toBe("allow");
    expect((await checkComputerAccessAsync(home, computer.id, "helper", "write")).decision).toBe("deny");

    const stored = await storeComputerCredentialAsync(home, computer.id, "mail", "s3cret-value");
    expect(stored.masked).not.toContain("s3cret");
    expect((await listComputerCredentialsAsync(home, computer.id)).map((c) => c.account)).toEqual(["mail"]);
    expect(await getComputerCredentialAsync(home, computer.id, "mail")).toBe("s3cret-value");
    expect(await removeComputerCredentialAsync(home, computer.id, "mail")).toBe(true);
    expect(await getComputerCredentialAsync(home, computer.id, "mail")).toBeNull();

    const visit = await recordBrowserVisitAsync(home, computer.id, "https://Example.com/path?q=1");
    expect(visit.host).toBe("example.com");
    const profile = await loadComputerProfileAsync(home, computer);
    expect(profile.lastVisitedHost).toBe("example.com");
    await saveComputerProfileAsync(home, computer, profile);

    await recordComputerActivityAsync(home, {
      computerId: computer.id, kind: "file", action: "file.read", target: "notes.txt", ok: true,
    });
    const activity = await readComputerActivityAsync(home, computer.id, 50);
    expect(activity.map((a) => a.action)).toContain("computer.created");
    expect(activity.map((a) => a.action)).toContain("browser.open");
    expect(readComputerActivity(home, computer.id, 50).length).toBe(activity.length);

    await touchComputerActivityAsync(home, computer.id);
    const slept = await sleepComputerAsync(home, computer.id, "测试休眠");
    expect(slept.state).toBe("sleeping");
    expect((await checkComputerAccessAsync(home, computer.id, "nyra", "write")).decision).toBe("deny");
    const woke = await wakeComputerAsync(home, computer.id);
    expect(woke.state).toBe("active");

    const removed = await removeComputerAsync(home, computer.id);
    expect(removed.removed.id).toBe(computer.id);
    expect(await listComputersAsync(home)).toEqual([]);
    expect(existsSync(join(home, ".bot-computer-ledger.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("电脑账本 async sleep-due 与到期判定", async () => {
  const home = tmpHome("nyra-b88-computer-due-");
  try {
    saveSoul(home, defaultSoul("nyra"));
    const computer = await createComputerAsync(home, { agent: "nyra", idleSleepMinutes: 1 });
    const future = Date.now() + 2 * 60 * 1000;
    expect((await computersDueForSleepAsync(home, future)).map((c) => c.id)).toEqual([computer.id]);
    const slept = await sleepDueComputersAsync(home, future);
    expect(slept.map((c) => c.id)).toEqual([computer.id]);
    expect(getComputer(home, computer.id).state).toBe("sleeping");
    expect(await sleepDueComputersAsync(home, future)).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("电脑账本 async 损坏先备份再抛错（文案同同步版）、save 往返一致", async () => {
  const home = tmpHome("nyra-b88-computer-corrupt-");
  try {
    await saveComputerStoreAsync(home, { version: 1, computers: [] });
    expect(loadComputerStore(home)).toEqual({ version: 1, computers: [] });
    expect(await loadComputerStoreAsync(home)).toEqual(loadComputerStore(home));

    writeFileSync(join(home, COMPUTER_STORE_FILE), "{坏", "utf-8");
    let asyncMsg = "";
    try {
      await loadComputerStoreAsync(home);
    } catch (err) {
      asyncMsg = err instanceof Error ? err.message : String(err);
    }
    expect(asyncMsg).toContain("电脑账本损坏，已备份到 ");
    expect(corruptBackups(home, COMPUTER_STORE_FILE).length).toBe(1);

    // 备份名带毫秒时间戳，同毫秒会撞名覆盖——间隔一下再写下一份坏账本。
    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(join(home, COMPUTER_STORE_FILE), "{坏", "utf-8");
    let syncMsg = "";
    try {
      loadComputerStore(home);
    } catch (err) {
      syncMsg = err instanceof Error ? err.message : String(err);
    }
    expect(syncMsg.split(".corrupt-")[0]).toBe(asyncMsg.split(".corrupt-")[0]);

    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(join(home, COMPUTER_STORE_FILE), JSON.stringify({ version: 2, computers: [] }), "utf-8");
    await expect(loadComputerStoreAsync(home)).rejects.toThrow("电脑账本结构不对，已备份到 ");
    expect(corruptBackups(home, COMPUTER_STORE_FILE).length).toBe(3);
  } finally {
    cleanup(home);
  }
});

test("电脑账本同步/async 写并发互斥：不同 agent 全落盘、同 agent 只有一个成功", async () => {
  const home = tmpHome("nyra-b88-computer-lock-");
  try {
    const agents = ["a1", "a2", "a3", "a4"];
    for (const agent of agents) saveSoul(home, defaultSoul(agent));
    saveSoul(home, defaultSoul("syncy"));
    await Promise.all(agents.map((agent) => createComputerAsync(home, { agent }, { systemMemoryMb: 65536 })));
    createComputer(home, { agent: "syncy" }, { systemMemoryMb: 65536 });
    expect(listComputers(home).map((c) => c.agent).sort()).toEqual([...agents, "syncy"].sort());

    saveSoul(home, defaultSoul("dup"));
    const settled = await Promise.allSettled([
      createComputerAsync(home, { agent: "dup" }, { systemMemoryMb: 65536 }),
      createComputerAsync(home, { agent: "dup" }, { systemMemoryMb: 65536 }),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled").length).toBe(1);
    expect(settled.filter((s) => s.status === "rejected").length).toBe(1);
    expect(listComputers(home).filter((c) => c.agent === "dup").length).toBe(1);
  } finally {
    cleanup(home);
  }
});

test("电脑账本 stale 锁（死 pid）同步与 async 写都回收，不卡死", async () => {
  const home = tmpHome("nyra-b88-computer-stale-");
  try {
    saveSoul(home, defaultSoul("nyra"));
    saveSoul(home, defaultSoul("helper"));
    const lockDir = join(home, ".bot-computer-ledger.lock");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: 99999999, createdAt: Date.now(), token: "dead" }), "utf-8");
    const computer = await createComputerAsync(home, { agent: "nyra" });
    expect(computer.agent).toBe("nyra");

    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: 99999999, createdAt: Date.now(), token: "dead" }), "utf-8");
    sleepComputer(home, computer.id);
    expect(getComputer(home, computer.id).state).toBe("sleeping");
  } finally {
    cleanup(home);
  }
});

test("同步/async 同一错误文案逐字一致（圈已存在/找不到电脑/已休眠）", async () => {
  const home = tmpHome("nyra-b88-wording-");
  try {
    await createCircleAsync(home, "work");
    let syncMsg = "";
    try { createCircle(home, "work"); } catch (err) { syncMsg = err instanceof Error ? err.message : String(err); }
    let asyncMsg = "";
    try { await createCircleAsync(home, "work"); } catch (err) { asyncMsg = err instanceof Error ? err.message : String(err); }
    expect(asyncMsg).toBe(syncMsg);
    expect(asyncMsg).toBe("圈 work 已存在");

    const missing = "cmp_000000000000";
    let syncMissing = "";
    try { getComputer(home, missing); } catch (err) { syncMissing = err instanceof Error ? err.message : String(err); }
    let asyncMissing = "";
    try { await getComputerAsync(home, missing); } catch (err) { asyncMissing = err instanceof Error ? err.message : String(err); }
    expect(asyncMissing).toBe(syncMissing);

    saveSoul(home, defaultSoul("nyra"));
    const computer = await createComputerAsync(home, { agent: "nyra" });
    await sleepComputerAsync(home, computer.id);
    let syncSleep = "";
    try { sleepComputer(home, computer.id); } catch (err) { syncSleep = err instanceof Error ? err.message : String(err); }
    let asyncSleep = "";
    try { await sleepComputerAsync(home, computer.id); } catch (err) { asyncSleep = err instanceof Error ? err.message : String(err); }
    expect(asyncSleep).toBe(syncSleep);
    expect(asyncSleep).toBe(`电脑 ${computer.id} 已经在休眠了`);
  } finally {
    cleanup(home);
  }
});

// ---------------------------------------------------------------------------
// 静态守卫：async 面清单 + @deprecated 登记钉死
// ---------------------------------------------------------------------------

const CIRCLES_PAIRS: [string, string][] = [
  ["loadCircleBook", "loadCircleBookAsync"],
  ["saveCircleBook", "saveCircleBookAsync"],
  ["createCircle", "createCircleAsync"],
  ["deleteCircle", "deleteCircleAsync"],
  ["listCircles", "listCirclesAsync"],
  ["inviteToCircle", "inviteToCircleAsync"],
  ["revokeFromCircle", "revokeFromCircleAsync"],
  ["memberCircles", "memberCirclesAsync"],
  ["isAdmitted", "isAdmittedAsync"],
  ["admissionDetail", "admissionDetailAsync"],
  ["bindChannelSender", "bindChannelSenderAsync"],
  ["unbindChannelSender", "unbindChannelSenderAsync"],
  ["resolveSenderIdentity", "resolveSenderIdentityAsync"],
  ["listBindings", "listBindingsAsync"],
  ["checkCircleInbound", "checkCircleInboundAsync"],
];

const COMPUTER_PAIRS: [string, string][] = [
  ["loadComputerStore", "loadComputerStoreAsync"],
  ["saveComputerStore", "saveComputerStoreAsync"],
  ["getComputer", "getComputerAsync"],
  ["listComputers", "listComputersAsync"],
  ["computerForAgent", "computerForAgentAsync"],
  ["computerResourceSummary", "computerResourceSummaryAsync"],
  ["createComputer", "createComputerAsync"],
  ["loadComputerProfile", "loadComputerProfileAsync"],
  ["saveComputerProfile", "saveComputerProfileAsync"],
  ["sleepComputer", "sleepComputerAsync"],
  ["wakeComputer", "wakeComputerAsync"],
  ["removeComputer", "removeComputerAsync"],
  ["computersDueForSleep", "computersDueForSleepAsync"],
  ["sleepDueComputers", "sleepDueComputersAsync"],
  ["touchComputerActivity", "touchComputerActivityAsync"],
  ["recordComputerActivity", "recordComputerActivityAsync"],
  ["readComputerActivity", "readComputerActivityAsync"],
  ["checkComputerAccess", "checkComputerAccessAsync"],
  ["storeComputerCredential", "storeComputerCredentialAsync"],
  ["listComputerCredentials", "listComputerCredentialsAsync"],
  ["getComputerCredential", "getComputerCredentialAsync"],
  ["removeComputerCredential", "removeComputerCredentialAsync"],
  ["recordBrowserVisit", "recordBrowserVisitAsync"],
];

test("静态守卫：两账本每个同步面都有 Async 双生且标 @deprecated、共用同一把锁名", () => {
  const circles = readSrc("src/circles.ts");
  for (const [sync, asyncName] of CIRCLES_PAIRS) {
    expect(circles).toContain(`export async function ${asyncName}(`);
    expect(circles).toContain(`@deprecated 第 88 批登记：async 路径改用 ${asyncName}`);
    expect(circles).toContain(`export function ${sync}(`);
  }
  expect(circles).toContain('const CIRCLES_LOCK_NAME = "circles-ledger"');
  expect(circles).toContain("withFileLock(resolveNyraHome(home), CIRCLES_LOCK_NAME");
  // 第 93 批：async 锁迁移 fileLock 双生（同一把锁名，同步面 withFileLock）。
  expect(circles).toContain("acquireFileLockAsync(resolveNyraHome(home), CIRCLES_LOCK_NAME");

  const computer = readSrc("src/bot/computer.ts");
  for (const [sync, asyncName] of COMPUTER_PAIRS) {
    expect(computer).toContain(`export async function ${asyncName}(`);
    expect(computer).toContain(`@deprecated 第 88 批登记：async 路径改用 ${asyncName}`);
    expect(computer).toContain(`export function ${sync}(`);
  }
  expect(computer).toContain('const COMPUTER_LOCK_NAME = "bot-computer-ledger"');
  expect(computer).toContain("withFileLock(home, COMPUTER_LOCK_NAME");
  expect(computer).toContain("acquireFileLockAsync(home, COMPUTER_LOCK_NAME");
});

test("静态守卫：两文件用户可见文字不含 angel 子串、残余登记在文件头", () => {
  for (const p of ["src/circles.ts", "src/bot/computer.ts"]) {
    const src = readSrc(p);
    expect(src.toLowerCase()).not.toContain("angel");
    expect(src).toContain("生产调用方切换另批（登记残余）");
  }
});
