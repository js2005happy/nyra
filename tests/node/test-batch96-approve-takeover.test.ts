// tests/node/test-batch96-approve-takeover.test.ts — 第 96 批面 C 守卫。
//
// approveMemoryProposalAsync/rememberMemoryEntryAsync/
// createSemanticFactAsync 补齐，memoryProposalCli/dreamCli 切 async；
// takeoverLedger 损坏备份整段进接管锁 + lstat 链接指纹：符号链接
// 不 rename、复制备份 fail-closed，持锁时 locked 明示重试。
// 同步版 @deprecated 保留不删，文案/原因码逐字一致。
import { test, expect } from "bun:test";
import {
  existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approveMemoryProposalAsync, extractMemoryProposalsAsync,
  getMemoryProposalAsync, listMemoryProposalsAsync,
} from "../../src/memoryProposals.ts";
import {
  listGateRejections, listMemoryGateEntriesAsync,
} from "../../src/memoryGate.ts";
import { listSemanticFactsAsync } from "../../src/semanticFacts.ts";
import {
  loadTakeoverLedger, loadTakeoverLedgerAsync, takeoverLedgerPath,
  withTakeoverLedgerLock, withTakeoverLedgerLockAsync,
} from "../../src/takeoverLedger.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

test("batch96: approve Async 面与 CLI 切 async（源码守卫）", () => {
  expect(readSrc("src/memoryProposals.ts"))
    .toContain("export async function approveMemoryProposalAsync");
  expect(readSrc("src/memoryProposals.ts"))
    .toContain("@deprecated 第 96 批登记：async 路径改用 approveMemoryProposalAsync");
  expect(readSrc("src/memoryGate.ts"))
    .toContain("export async function rememberMemoryEntryAsync");
  expect(readSrc("src/semanticFacts.ts"))
    .toContain("export async function createSemanticFactAsync");
  const cli = readSrc("src/memoryProposalCli.ts");
  expect(cli).toContain("await approveMemoryProposalAsync(home, id,");
  expect(cli).not.toMatch(/(?<![A-Za-z])approveMemoryProposal\(/);
  const dreamCli = readSrc("src/dreamCli.ts");
  expect(dreamCli).toContain("await listMemoryProposalsAsync(home)");
  expect(dreamCli).toContain("await readDreamStateAsync(home)");
  // takeover 备份进锁 + lstat 链接指纹钉点。
  const takeover = readSrc("src/takeoverLedger.ts");
  expect(takeover).toContain("backupCorruptWithLockSync");
  expect(takeover).toContain("backupCorruptWithLockAsync");
  expect(takeover).toContain("linkTarget");
  expect(takeover).toContain('{ status: "locked" }');
  expect(takeover).toContain('{ status: "symlink"; target: string }');
});

test("batch96: approveMemoryProposalAsync 并发双确认只有先到者进库", async () => {
  const home = tmpHome("nyra-b96-approve-");
  try {
    const extracted = await extractMemoryProposalsAsync(home, "sess1", [
      { role: "user", content: "请记住，我喜欢用工业机器人调试做例子。" },
    ]);
    expect(extracted.added).toBe(1);
    const pending = await listMemoryProposalsAsync(home, { status: "pending" });
    expect(pending.length).toBe(1);
    const id = pending[0]!.id;

    const [a, b] = await Promise.all([
      approveMemoryProposalAsync(home, id, {}),
      approveMemoryProposalAsync(home, id, {}),
    ]);
    const oks = [a, b].filter((r) => r.ok);
    const decided = [a, b].filter((r) => !r.ok);
    expect(oks.length).toBe(1);
    expect(decided.length).toBe(1);
    expect(decided[0]!.reason).toBe("already-decided");
    expect(oks[0]!.entryId).toMatch(/^memg_[0-9a-f]{12}$/);

    // 只进一条结构化记忆 + 一条派生语义事实，不双写。
    expect((await listMemoryGateEntriesAsync(home)).length).toBe(1);
    expect((await listSemanticFactsAsync(home)).length).toBe(1);
    const after = await getMemoryProposalAsync(home, id);
    expect(after?.status).toBe("confirmed");
    expect(after?.entryId).toBe(oks[0]!.entryId);
  } finally {
    cleanup(home);
  }
});

test("batch96: approveMemoryProposalAsync 证据门拒绝/查不到/空正文口径同同步版", async () => {
  const home = tmpHome("nyra-b96-approve-reject-");
  try {
    const secret = "sk-" + "Ab1".repeat(10);
    await extractMemoryProposalsAsync(home, "sess1", [
      { role: "user", content: `记住，我的 key 是 ${secret}。` },
    ]);
    const pending = await listMemoryProposalsAsync(home, { status: "pending" });
    expect(pending.length).toBe(1);
    const res = await approveMemoryProposalAsync(home, pending[0]!.id, {});
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("secret:sk-key");
    expect(res.entryId).toBeNull();
    const after = await getMemoryProposalAsync(home, pending[0]!.id);
    expect(after?.status).toBe("pending");
    expect(after?.decisionReason).toBe("secret:sk-key");
    expect(listGateRejections(home, 5)
      .some((r) => r.action === "proposal_approve" && r.reason === "secret:sk-key"))
      .toBe(true);
    expect((await listMemoryGateEntriesAsync(home)).length).toBe(0);

    const missing = await approveMemoryProposalAsync(home, "memp_0123456789ab", {});
    expect(missing.ok).toBe(false);
    expect(missing.reason).toBe("not-found");
    const empty = await approveMemoryProposalAsync(home, pending[0]!.id, { content: "  " });
    expect(empty.ok).toBe(false);
    expect(empty.reason).toBe("empty-content");
  } finally {
    cleanup(home);
  }
});

test("batch96: takeover 符号链接损坏账本不 rename、复制备份、链接与目标保留", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b96-tk-link-");
    try {
      const target = join(home, "elsewhere.json");
      writeFileSync(target, "{not json", "utf-8");
      const path = takeoverLedgerPath(home);
      try {
        symlinkSync(target, path);
      } catch {
        return; // 无符号链接权限的平台跳过（Windows CI）
      }
      const load = mode === "sync"
        ? () => loadTakeoverLedger(home)
        : () => loadTakeoverLedgerAsync(home);
      await expect((async () => load())()).rejects.toThrow("是符号链接（指向");
      await expect((async () => load())()).rejects.toThrow("未移动链接、未动目标文件");
      await expect((async () => load())()).rejects.toThrow("读到的损坏内容已复制备份到");
      // 链接本身与目标文件原样保留，绝不 rename 链接冒充备份。
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf-8")).toBe("{not json");
      const copies = readdirSync(home).filter((f) => f.startsWith("takeovers.json.corrupt-"));
      expect(copies.length).toBeGreaterThanOrEqual(1);
      expect(readFileSync(join(home, copies[0]!), "utf-8")).toBe("{not json");
    } finally {
      cleanup(home);
    }
  }
});

test("batch96: takeover 悬空符号链接明示、不当空账本重建", async () => {
  const home = tmpHome("nyra-b96-tk-dangle-");
  try {
    const path = takeoverLedgerPath(home);
    try {
      symlinkSync(join(home, "no-such-target.json"), path);
    } catch {
      return;
    }
    expect(() => loadTakeoverLedger(home)).toThrow("是符号链接但目标不存在");
    expect(() => loadTakeoverLedger(home)).toThrow("未当空账本重建");
    await expect(loadTakeoverLedgerAsync(home)).rejects.toThrow("是符号链接但目标不存在");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch96: takeover 锁内 load 损坏账本不自死锁、照常备份抛错", async () => {
  const home = tmpHome("nyra-b96-tk-inlock-");
  try {
    const path = takeoverLedgerPath(home);
    writeFileSync(path, "{bad", "utf-8");
    expect(() => withTakeoverLedgerLock(home, () => loadTakeoverLedger(home)))
      .toThrow("已损坏，已备份到");
    expect(existsSync(path)).toBe(false);

    writeFileSync(path, "{bad2", "utf-8");
    await expect(withTakeoverLedgerLockAsync(home, () => loadTakeoverLedgerAsync(home)))
      .rejects.toThrow("已损坏，已备份到");
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(home).filter((f) => f.startsWith("takeovers.json.corrupt-")).length)
      .toBe(2);
  } finally {
    cleanup(home);
  }
});

test("batch96: takeover 他方持锁时损坏备份 locked 明示、未动账本", async () => {
  const home = tmpHome("nyra-b96-tk-locked-");
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
  let signalHeld!: () => void;
  const heldSignal = new Promise<void>((resolve) => { signalHeld = resolve; });
  const held = withTakeoverLedgerLockAsync(home, async () => {
    signalHeld();
    await gate;
  });
  try {
    await heldSignal;
    const path = takeoverLedgerPath(home);
    writeFileSync(path, "{bad", "utf-8");
    // 锁外 load 遇损坏：短超时拿不到锁 → locked 明示重试，
    // 绝不在写者临界区内 rename、未动损坏账本、无备份产生。
    await expect(loadTakeoverLedgerAsync(home))
      .rejects.toThrow("正被另一进程写入，未动损坏账本，请稍后重试");
    expect(readFileSync(path, "utf-8")).toBe("{bad");
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(false);
  } finally {
    releaseGate();
    await held;
    cleanup(home);
  }
}, 15_000);
