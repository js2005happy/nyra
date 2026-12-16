// tests/node/test-batch89-circles-computer-callers.test.ts — 第 89 批子任务 A 守卫。
//
// circles/电脑账本生产调用方切 async + 依赖面 async（88 批登记残余）：
// async 上下文调用方走已备 Async 双生；依赖面（loadFriendBook/
// appendPeerAudit/recordAdmission/keystore/RunStore/账本轮转）补 Async
// 双生，共用核心、文案/fail-closed 逐字一致，双生内改调 async 依赖。
// 同步上下文（同步公开定义内部互调、构造器、同步显示面）保留并登记，
// 本守卫钉死残留清单，防止 async 上下文回潮同步调用。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FRIENDS_FILE, loadFriendBookAsync, saveFriendBook, type FriendBook } from "../../src/peerCard.ts";
import { appendPeerAuditAsync, PEER_AUDIT_FILE } from "../../src/peer.ts";
import { admissionLedgerPath, appendAdmissionAsync, readAdmissions, recordAdmissionAsync } from "../../src/admission.ts";
import { getFileKeyAsync, keyStatusAsync, openVaultAsync, removeKeyAsync, setKeyAsync } from "../../src/keystore.ts";
import { RunStore } from "../../src/runs.ts";
import { appendLedgerLineAsync, rotateLedgerIfNeededAsync } from "../../src/resourceLimits.ts";
import { checkSessionAdmission, checkSessionAdmissionAsync } from "../../src/session.ts";
import { checkScreenViewer, checkScreenViewerAsync } from "../../src/botScreen.ts";
import { checkTakeoverActor, checkTakeoverActorAsync } from "../../src/botTakeover.ts";
import { listGroupSessions, listGroupSessionsAsync } from "../../src/groupSession.ts";
import { createCircleAsync, inviteToCircleAsync } from "../../src/circles.ts";
import { defaultSoul, saveSoul } from "../../src/soul.ts";
import {
  createComputerAsync, getComputerCredentialAsync, listComputerCredentialsAsync,
  readComputerActivityAsync, recordComputerActivityAsync, removeComputerCredentialAsync,
  storeComputerCredentialAsync,
} from "../../src/bot/computer.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) => s.match(new RegExp(`\\b${name}\\s*\\(`, "g"))?.length ?? 0;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
function cleanup(home: string): void {
  rmSync(home, { recursive: true, force: true });
}
function seedFriend(home: string, name: string): void {
  const now = new Date().toISOString();
  const book: FriendBook = {
    version: 1,
    friends: [{
      name, url: "http://127.0.0.1:9/mcp", card_hash: "seed", circle: "default",
      tier: "readonly" as const, outbound: "accepted" as const, inbound: "accepted" as const,
      blocked: false, code_hash: null, created_at: now, updated_at: now,
    }],
    circles: [{ name: "default", created_at: now }],
  };
  saveFriendBook(home, book);
}

// ---------------------------------------------------------------------------
// 依赖面 Async 双生行为
// ---------------------------------------------------------------------------

test("loadFriendBookAsync：缺失回空账本、损坏先备份再抛错（文案同同步版）", async () => {
  const home = tmpHome("nyra-b89-friend-");
  try {
    const empty = await loadFriendBookAsync(home);
    expect(empty.friends).toEqual([]);
    seedFriend(home, "alice");
    expect((await loadFriendBookAsync(home)).friends.map((f) => f.name)).toEqual(["alice"]);
    writeFileSync(join(home, FRIENDS_FILE), "{坏", "utf-8");
    await expect(loadFriendBookAsync(home)).rejects.toThrow(`${FRIENDS_FILE} 已损坏，已备份到 `);
    expect(readdirSync(home).filter((f) => f.startsWith(`${FRIENDS_FILE}.corrupt-`)).length).toBe(1);
    expect(existsSync(join(home, FRIENDS_FILE))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("appendPeerAuditAsync / recordAdmissionAsync 落盘可读回；准入符号链接拒绝", async () => {
  const home = tmpHome("nyra-b89-audit-");
  try {
    await appendPeerAuditAsync(home, { action: "ask", peer: "alice", ok: true });
    const audit = readFileSync(join(home, PEER_AUDIT_FILE), "utf-8").trim().split("\n");
    expect(audit.length).toBe(1);
    expect(JSON.parse(audit[0]!).peer).toBe("alice");

    const entry = await appendAdmissionAsync(home, { kind: "member_joined", actor: "owner", subject: "alice" });
    expect(entry.subject).toBe("alice");
    const recorded = await recordAdmissionAsync(home, { kind: "member_left", actor: "owner", subject: "alice" });
    expect(recorded?.kind).toBe("member_left");
    expect(readAdmissions(home).entries.length).toBe(2);

    const home2 = tmpHome("nyra-b89-adm-link-");
    try {
      writeFileSync(join(home2, "elsewhere.jsonl"), "", "utf-8");
      symlinkSync(join(home2, "elsewhere.jsonl"), admissionLedgerPath(home2));
      await expect(appendAdmissionAsync(home2, { kind: "member_joined", actor: "owner", subject: "alice" }))
        .rejects.toThrow("准入账本不能是符号链接");
      // best-effort 口径：record 版不抛错、回 null。
      expect(await recordAdmissionAsync(home2, { kind: "member_joined", actor: "owner", subject: "alice" })).toBeNull();
    } finally {
      cleanup(home2);
    }
  } finally {
    cleanup(home);
  }
});

test("keystore Async 五件：file 去处存/读/状态/删，openVaultAsync 无保险箱回 null", async () => {
  const home = tmpHome("nyra-b89-keys-");
  try {
    expect(await openVaultAsync(home)).toBeNull();
    const stored = await setKeyAsync("NYRA_B89_TEST_KEY", "sk-test-value-1234", home);
    expect(stored.stored).toBe("file");
    expect(stored.masked).not.toContain("test-value");
    expect(await getFileKeyAsync("NYRA_B89_TEST_KEY", home)).toBe("sk-test-value-1234");
    const status = await keyStatusAsync("NYRA_B89_TEST_KEY", home);
    expect(status.masked).toBe(stored.masked);
    expect(await removeKeyAsync("NYRA_B89_TEST_KEY", home)).toBe(true);
    expect(await getFileKeyAsync("NYRA_B89_TEST_KEY", home)).toBeNull();
    expect(await removeKeyAsync("NYRA_B89_TEST_KEY", home)).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("RunStore Async：create/appendEvent/setStatus/load 往返", async () => {
  const home = tmpHome("nyra-b89-runs-");
  try {
    const store = new RunStore(join(home, "runs"));
    const state = await store.createAsync("信任圈：circle_created", "circle", home, "readonly", 1, "running");
    await store.appendEventAsync(state.run_id, "circle_created", { circle: "work" });
    const done = await store.setStatusAsync(state.run_id, "completed_unverified");
    expect(done.status).toBe("completed_unverified");
    const loaded = await store.loadAsync(state.run_id);
    expect(loaded?.run_id).toBe(state.run_id);
    const events = readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8");
    expect(events).toContain("circle_created");
  } finally {
    cleanup(home);
  }
});

test("账本轮转 Async：appendLedgerLineAsync 落盘、rotateLedgerIfNeededAsync 达阈值分段", async () => {
  const home = tmpHome("nyra-b89-ledger-");
  try {
    const path = join(home, "ledger.jsonl");
    await appendLedgerLineAsync(path, JSON.stringify({ n: 1 }));
    expect(readFileSync(path, "utf-8")).toContain('"n":1');
    writeFileSync(path, "x".repeat(2048) + "\n", "utf-8");
    expect(await rotateLedgerIfNeededAsync(path, 1024)).toBe(true);
    expect(readdirSync(home).some((f) => f.startsWith("ledger.jsonl.") && f !== "ledger.jsonl")).toBe(true);
    expect(await rotateLedgerIfNeededAsync(path, 1024)).toBe(false);
  } finally {
    cleanup(home);
  }
});

// ---------------------------------------------------------------------------
// 双生内走 async 依赖（行为抽查）
// ---------------------------------------------------------------------------

test("circles Async 双生走 async 依赖：invite 落审计与准入账本、报错先后不变", async () => {
  const home = tmpHome("nyra-b89-circles-deps-");
  try {
    seedFriend(home, "alice");
    await createCircleAsync(home, "work");
    await inviteToCircleAsync(home, { circle: "work", identity: "alice" });
    expect(existsSync(join(home, PEER_AUDIT_FILE))).toBe(true);
    expect(readAdmissions(home).entries.some((e) => e.subject === "alice")).toBe(true);
    // 圈不存在先于好友账本损坏（预检保序）。
    writeFileSync(join(home, FRIENDS_FILE), "{坏", "utf-8");
    await expect(inviteToCircleAsync(home, { circle: "nope", identity: "alice" }))
      .rejects.toThrow("没有这个圈：nope");
  } finally {
    cleanup(home);
  }
});

test("电脑 Async 双生走 async 依赖：凭证存取删与活动镜像", async () => {
  const home = tmpHome("nyra-b89-computer-deps-");
  try {
    saveSoul(home, defaultSoul("nyra"));
    const computer = await createComputerAsync(home, { agent: "nyra" });
    await storeComputerCredentialAsync(home, computer.id, "mail", "s3cret-value");
    expect((await listComputerCredentialsAsync(home, computer.id)).map((c) => c.account)).toEqual(["mail"]);
    expect(await getComputerCredentialAsync(home, computer.id, "mail")).toBe("s3cret-value");
    expect(await removeComputerCredentialAsync(home, computer.id, "mail")).toBe(true);
    await recordComputerActivityAsync(home, {
      computerId: computer.id, kind: "file", action: "file.read", target: "notes.txt", ok: true,
    });
    const activity = await readComputerActivityAsync(home, computer.id, 50);
    expect(activity.map((a) => a.action)).toContain("file.read");
  } finally {
    cleanup(home);
  }
});

test("session/screen/takeover/group Async 判定与同步版逐字一致", async () => {
  const home = tmpHome("nyra-b89-verdicts-");
  try {
    seedFriend(home, "alice");
    await createCircleAsync(home, "work");
    await inviteToCircleAsync(home, { circle: "work", identity: "alice" });
    expect(await checkSessionAdmissionAsync(home, "alice")).toEqual(checkSessionAdmission(home, "alice"));
    expect(await checkSessionAdmissionAsync(home, "bob")).toEqual(checkSessionAdmission(home, "bob"));
    expect(await checkSessionAdmissionAsync(home, "owner")).toEqual(checkSessionAdmission(home, "owner"));
    expect(await checkScreenViewerAsync(home, "alice")).toEqual(checkScreenViewer(home, "alice"));
    expect(await checkScreenViewerAsync(home, "bob")).toEqual(checkScreenViewer(home, "bob"));
    expect(await checkScreenViewerAsync(home, "")).toEqual(checkScreenViewer(home, ""));
    expect(await checkTakeoverActorAsync(home, "alice")).toEqual(checkTakeoverActor(home, "alice"));
    expect(await checkTakeoverActorAsync(home, "bob")).toEqual(checkTakeoverActor(home, "bob"));
    expect(await listGroupSessionsAsync(home)).toEqual(listGroupSessions(home));
    // 好友账本损坏：fail-closed 文案一致。
    writeFileSync(join(home, FRIENDS_FILE), "{坏", "utf-8");
    expect(await checkSessionAdmissionAsync(home, "alice"))
      .toEqual({ admitted: false, reason: "好友账本读失败，按不准入处理" });
  } finally {
    cleanup(home);
  }
});

// ---------------------------------------------------------------------------
// 静态守卫：async 上下文不再调同步面、残留清单钉死
// ---------------------------------------------------------------------------

test("静态守卫：生产 async 调用方已切 Async 双生", () => {
  const gateway = readSrc("src/channels/gateway.ts");
  expect(gateway).toContain("checkCircleInboundAsync");
  expect(count(gateway, "checkCircleInbound")).toBe(0);

  const bot = readSrc("src/bot/index.ts");
  for (const name of ["checkCircleInboundAsync", "checkComputerAccessAsync", "getComputerAsync",
    "recordComputerActivityAsync", "touchComputerActivityAsync", "wakeComputerAsync", "sleepDueComputersAsync"]) {
    expect(bot, name).toContain(name);
  }
  expect(count(bot, "checkCircleInbound")).toBe(0);
  expect(count(bot, "checkComputerAccess")).toBe(0);
  expect(count(bot, "recordComputerActivity")).toBe(0);
  expect(count(bot, "touchComputerActivity")).toBe(0);
  expect(count(bot, "wakeComputer")).toBe(0);
  expect(count(bot, "getComputer")).toBe(0);

  for (const p of ["src/agui.ts", "src/hitlCli.ts", "src/sessionSearch.ts", "src/peer.ts", "src/peerCard.ts"]) {
    const src = readSrc(p);
    expect(src, p).toContain("isAdmittedAsync");
    expect(count(src, "isAdmitted"), p).toBe(0);
  }
  expect(count(readSrc("src/peer.ts"), "appendPeerAudit")).toBe(1); // 只剩同步定义本身
  expect(count(readSrc("src/groupSession.ts"), "loadFriendBook")).toBe(0);
  expect(readSrc("src/groupSession.ts")).toContain("loadCircleBookAsync");
  expect(readSrc("src/groupSession.ts")).toContain("memberCirclesAsync");
});

test("静态守卫：同文件 CLI handler 走 Async 面", () => {
  const circles = readSrc("src/circles.ts");
  const circleCli = circles.slice(circles.indexOf("export async function handleCircle"));
  for (const name of ["loadCircleBook", "createCircle", "inviteToCircle", "revokeFromCircle",
    "deleteCircle", "bindChannelSender", "unbindChannelSender", "checkCircleInbound", "listBindings"]) {
    expect(count(circleCli, name), `handleCircle ${name}`).toBe(0);
  }
  const computer = readSrc("src/bot/computer.ts");
  const computerCli = computer.slice(computer.indexOf("export async function handleComputer"));
  for (const name of ["listComputers", "computerResourceSummary", "getComputer", "loadComputerProfile",
    "listComputerCredentials", "readComputerActivity", "sleepComputer", "wakeComputer",
    "removeComputer", "storeComputerCredential", "removeComputerCredential", "sleepDueComputers"]) {
    expect(count(computerCli, name), `handleComputer ${name}`).toBe(0);
  }
  const screen = readSrc("src/botScreen.ts");
  const screenCli = screen.slice(screen.indexOf("export async function handleScreen"));
  expect(count(screenCli, "watchScreen")).toBe(0);
  expect(count(screenCli, "listScreenActivity")).toBe(0);
  expect(count(screenCli, "screenStatus")).toBe(0);
  const takeover = readSrc("src/botTakeover.ts");
  const takeoverCli = takeover.slice(takeover.indexOf("export async function handleScreenTakeover"));
  expect(count(takeoverCli, "takeoverComputer")).toBe(0);
  expect(count(takeoverCli, "handoverComputer")).toBe(0);
});

test("静态守卫：双生内依赖走 async 面（同步依赖只剩同步定义内部）", () => {
  const circles = readSrc("src/circles.ts");
  expect(circles).toContain("appendPeerAuditAsync");
  expect(circles).toContain("recordAdmissionAsync");
  expect(circles).toContain("loadFriendBookAsync");
  expect(circles).toContain("createAsync");
  expect(circles).toContain("appendEventAsync");
  expect(count(circles, "appendPeerAudit")).toBe(1);
  expect(count(circles, "recordAdmission")).toBe(1);

  const computer = readSrc("src/bot/computer.ts");
  for (const name of ["openVaultAsync", "getFileKeyAsync", "setKeyAsync", "removeKeyAsync",
    "keyStatusAsync", "rotateLedgerIfNeededAsync", "appendEventAsync"]) {
    expect(computer, name).toContain(name);
  }
  expect(count(computer, "openVault")).toBe(2); // 同步定义内部两处
  expect(count(computer, "setKey")).toBe(1);
  expect(count(computer, "removeKey")).toBe(2);
  expect(count(computer, "keyStatus")).toBe(1);
  expect(count(computer, "getFileKey")).toBe(1);
  expect(count(computer, "rotateLedgerIfNeeded")).toBe(1);
});

test("静态守卫：残留清单钉死（同步定义内部互调/同步显示面/同步兼容面）", () => {
  // botScreen/botTakeover/session/groupSession 同步公开定义内部互调保留。
  expect(count(readSrc("src/botScreen.ts"), "isAdmitted")).toBe(1);
  expect(count(readSrc("src/botScreen.ts"), "getComputer")).toBe(3);
  expect(count(readSrc("src/botTakeover.ts"), "isAdmitted")).toBe(1);
  expect(count(readSrc("src/botTakeover.ts"), "getComputer")).toBe(3);
  expect(count(readSrc("src/session.ts"), "isAdmitted")).toBe(1);
  expect(count(readSrc("src/session.ts"), "loadFriendBook")).toBe(1);
  expect(count(readSrc("src/groupSession.ts"), "loadCircleBook")).toBe(1);
  expect(count(readSrc("src/groupSession.ts"), "memberCircles")).toBe(1);
  // teamHandover：同步 getComputer 只剩 handoverRoot 同步定义一处，
  // async 四件经绑定根目录不再回读电脑账本；handoverBoxDirAsync 已备。
  const handover = readSrc("src/teamHandover.ts");
  expect(count(handover, "getComputer")).toBe(1);
  expect(handover).toContain("export async function handoverBoxDirAsync(");
  // BotRunner 同步显示面与同步 sweep 兼容面登记保留，生产走 Async。
  const bot = readSrc("src/bot/index.ts");
  expect(count(bot, "computerResourceSummary")).toBe(1);
  expect(count(bot, "listComputers")).toBe(1);
  expect(count(bot, "sleepDueComputers")).toBe(1);
  expect(bot).toContain("sweepSleepDueAsync");
  // 依赖面 Async 双生清单存在。
  expect(readSrc("src/peerCard.ts")).toContain("export async function loadFriendBookAsync(");
  expect(readSrc("src/peer.ts")).toContain("export async function appendPeerAuditAsync(");
  expect(readSrc("src/admission.ts")).toContain("export async function appendAdmissionAsync(");
  expect(readSrc("src/admission.ts")).toContain("export async function recordAdmissionAsync(");
  for (const name of ["openVaultAsync", "getFileKeyAsync", "setKeyAsync", "removeKeyAsync", "keyStatusAsync"]) {
    expect(readSrc("src/keystore.ts"), name).toContain(`export async function ${name}(`);
  }
  const runs = readSrc("src/runs.ts");
  for (const name of ["createAsync", "loadAsync", "updateAsync", "setStatusAsync", "appendEventAsync"]) {
    expect(runs, name).toContain(`async ${name}(`);
  }
  expect(readSrc("src/resourceLimits.ts")).toContain("export async function rotateLedgerIfNeededAsync(");
  expect(readSrc("src/resourceLimits.ts")).toContain("export async function appendLedgerLineAsync(");
  // 新改文件用户可见文字不含 angel 子串。
  for (const p of ["src/circles.ts", "src/bot/computer.ts", "src/botScreen.ts", "src/botTakeover.ts",
    "src/groupSession.ts", "src/session.ts"]) {
    expect(readSrc(p).toLowerCase(), p).not.toContain("angel");
  }
});
