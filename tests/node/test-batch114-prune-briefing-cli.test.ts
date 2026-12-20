// tests/node/test-batch114-prune-briefing-cli.test.ts — 第 114 批。
// 钉住：① pruneCorruptBackupsAsync 有界并发（常量 16）与顺序版同
// 口径 + sync/async 删前指纹复检（ino/mtime/size，换版普通文件不
// 删）；② briefing 整单（收集→证据→交付）跨进程锁；③ writeGate
// async 审计轮转切 async 双生；④ handleMode/handleConfig async
// 双生 + cli 切 async、同步版保留。
import { test, expect } from "bun:test";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CORRUPT_PRUNE_CONCURRENCY, pruneCorruptBackups, pruneCorruptBackupsAsync,
} from "../../src/resourceLimits.ts";
import {
  BRIEFING_LOCK_STALE_MS, BRIEFING_LOCK_TIMEOUT_MS, buildMorningBriefAsync,
} from "../../src/briefing.ts";
import { acquireFileLock } from "../../src/fileLock.ts";
import { canonicalizePath } from "../../src/pathGuard.ts";
import { appendWriteGateAuditAsync, WRITE_GATE_AUDIT_FILE } from "../../src/writeGate.ts";
import { handleModeAsync } from "../../src/modeCli.ts";
import { handleConfigAsync } from "../../src/configCli.ts";
import { readModeHistoryAsync } from "../../src/mode.ts";
import { loadConfig } from "../../src/config.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b114-${tag}-`));
const BASE = 1700000000000;

function makeCorrupt(dir: string, src: string, n: number): void {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) {
    const p = join(dir, `${src}.corrupt-${1000 + i}`);
    writeFileSync(p, "x", "utf-8");
    utimesSync(p, new Date(BASE + i * 1000), new Date(BASE + i * 1000));
  }
}
const count = (dir: string, re: RegExp) => readdirSync(dir).filter((n) => re.test(n)).length;

test("batch114: async 有界并发与顺序版同口径（多目录多组、并发度注入）", async () => {
  expect(CORRUPT_PRUNE_CONCURRENCY).toBe(16);
  for (const concurrency of [undefined, 1, 64, 10_000]) {
    const home = tmpHome("conc");
    for (let d = 0; d < 5; d++) {
      makeCorrupt(join(home, `sub${d}`), "a.json", 9);
      makeCorrupt(join(home, `sub${d}`, "deep"), "b.json", 7);
    }
    makeCorrupt(home, "top.json", 6);
    const removed = await pruneCorruptBackupsAsync(home, 3, { concurrency });
    expect(removed).toBe(5 * (6 + 4) + 3);
    for (let d = 0; d < 5; d++) {
      expect(count(join(home, `sub${d}`), /^a\.json\.corrupt-\d+$/)).toBe(3);
      expect(count(join(home, `sub${d}`, "deep"), /^b\.json\.corrupt-\d+$/)).toBe(3);
      // 留的是最新几份（并发不改排序口径）。
      expect(existsSync(join(home, `sub${d}`, "a.json.corrupt-1008"))).toBe(true);
      expect(existsSync(join(home, `sub${d}`, "a.json.corrupt-1000"))).toBe(false);
    }
  }
  // 条目上限口径不变：未扫完目录整组不清理。
  const capped = tmpHome("conc-cap");
  makeCorrupt(join(capped, "sub"), "a.json", 5);
  expect(await pruneCorruptBackupsAsync(capped, 3, { maxEntries: 4 })).toBe(0);
  expect(count(join(capped, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(5);
  expect(await pruneCorruptBackupsAsync(capped, 3, { maxEntries: 6 })).toBe(2);
});

test("batch114: 删前指纹复检——扫描后换版的普通文件不删（sync/async）", async () => {
  // sync：原地追加改 size+mtime（ino 不变）→ 不删；其余照常删。
  const home = tmpHome("fp-sync");
  makeCorrupt(home, "a.json", 5);
  const victim = join(home, "a.json.corrupt-1000");
  const removed = pruneCorruptBackups(home, 3, {
    beforeDeleteForTests: (p) => { if (p === victim) appendFileSync(p, "换版"); },
  });
  expect(removed).toBe(1); // 只删未换版的 1001
  expect(readFileSync(victim, "utf-8")).toBe("x换版");
  expect(existsSync(join(home, "a.json.corrupt-1001"))).toBe(false);
  expect(count(home, /^a\.json\.corrupt-\d+$/)).toBe(4);

  // async：rename 换入同 size、同 mtime 的新文件（仅 ino 变）→ 不删。
  const home2 = tmpHome("fp-async");
  makeCorrupt(home2, "a.json", 5);
  const victim2 = join(home2, "a.json.corrupt-1000");
  const inoBefore = statSync(victim2).ino;
  const removed2 = await pruneCorruptBackupsAsync(home2, 3, {
    beforeDeleteForTests: (p) => {
      if (p !== victim2) return;
      const tmp = join(home2, "replacement.tmp");
      writeFileSync(tmp, "y", "utf-8"); // 同 size=1
      utimesSync(tmp, new Date(BASE), new Date(BASE)); // 同 mtime
      renameSync(tmp, p);
    },
  });
  expect(removed2).toBe(1);
  expect(readFileSync(victim2, "utf-8")).toBe("y");
  if (process.platform !== "win32") expect(statSync(victim2).ino).not.toBe(inoBefore);
  expect(existsSync(join(home2, "a.json.corrupt-1001"))).toBe(false);
});

test("batch114: briefing 整单进跨进程锁——持锁时收集/证据/账本都不动", async () => {
  expect(BRIEFING_LOCK_TIMEOUT_MS).toBe(60_000);
  expect(BRIEFING_LOCK_STALE_MS).toBe(120_000);
  const home = tmpHome("brief-lock");
  const release = acquireFileLock(canonicalizePath(home), "briefing", { label: "晨间简报" });
  let settled = false;
  const pending = buildMorningBriefAsync(home).then((b) => { settled = true; return b; });
  await new Promise((r) => setTimeout(r, 300));
  expect(settled).toBe(false);
  expect(existsSync(join(home, "briefings.json"))).toBe(false);
  expect(existsSync(join(home, "evidence"))).toBe(false); // 证据段也在锁内
  release();
  const brief = await pending;
  expect(brief).toBeTruthy();
  expect(existsSync(join(home, "briefings.json"))).toBe(true);
  // 守卫：sync/async 同锁名、整单包裹（收集在锁内）。
  const s = readSrc("src/briefing.ts");
  expect(s).toContain('withFileLock(canonicalizePath(nyraHome(home)), "briefing"');
  expect(s).toContain('withFileLockAsync(canonicalizePath(nyraHome(home)), "briefing"');
  expect(s).not.toContain("收集/证据不进锁");
}, 90_000);

test("batch114: writeGate async 审计轮转切 async 双生且真轮转", async () => {
  const s = readSrc("src/writeGate.ts");
  expect(s).toContain("await rotateLedgerIfNeededAsync(path);");
  const home = tmpHome("gate-rotate");
  const audit = join(home, WRITE_GATE_AUDIT_FILE);
  writeFileSync(audit, "x".repeat(70 * 1024) + "\n", "utf-8");
  const prev = process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"];
  process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"] = "65536";
  try {
    expect(await appendWriteGateAuditAsync(home, { op: "b114" })).toBe(true);
  } finally {
    if (prev === undefined) delete process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"];
    else process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"] = prev;
  }
  expect(existsSync(`${audit}.000001`)).toBe(true); // 旧段归档
  expect(readFileSync(audit, "utf-8")).toContain('"op":"b114"'); // 新段只有新行
});

test("batch114: handleMode/handleConfig async 双生落盘，cli 切 async、同步版保留", async () => {
  const home = tmpHome("cli-async");
  expect(await handleModeAsync(["autonomous"], home)).toBe(0);
  expect(loadConfig(home)["mode"]).toBe("full");
  const history = await readModeHistoryAsync(home);
  expect(history.length).toBe(1);
  expect(history[0]?.to).toBe("full");
  expect(await handleModeAsync(["status"], home)).toBe(0);
  expect(await handleModeAsync(["bogus"], home)).toBe(2);

  expect(await handleConfigAsync(["export", "--out", join(home, "out.json")], home)).toBe(0);
  const payload = JSON.parse(readFileSync(join(home, "out.json"), "utf-8")) as { config: Record<string, unknown> };
  payload.config["model"] = "b114-model";
  const importFile = join(home, "import.json");
  writeFileSync(importFile, JSON.stringify(payload), "utf-8");
  expect(await handleConfigAsync(["import", importFile], home)).toBe(0);
  expect(loadConfig(home)["model"]).toBe("b114-model");
  expect(await handleConfigAsync(["import"], home)).toBe(2);

  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("return handleModeAsync(args.subArgs ?? [], home);");
  expect(cli).toContain("return handleConfigAsync(args.subArgs ?? [], home);");
  expect(readSrc("src/modeCli.ts")).toContain("export function handleMode(argv: string[], home: string): number {");
  expect(readSrc("src/configCli.ts")).toContain("export function handleConfig(argv: string[], home: string): number {");
});
