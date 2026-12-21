// tests/node/test-batch99-ledger-callers-async.test.ts — 第 99 批切片 B 守卫。
//
// 账本外部同步调用方切已有 Async 双生：reviewQueue verify /
// voiceBridge exchange 内 loadConfig 同步读、memoryTidyCli 账本只读、
// retention 启动清扫、cli latestBriefingPath、gateway/workflow
// review 只读面。语义/文案逐字不变，同步版保留不删。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enqueueReviewItemAsync, verifyReviewItem,
} from "../../src/reviewQueue.ts";
import {
  retentionStartupSweepAsync, tasksRetentionSweepAsync,
} from "../../src/retention.ts";
import { RunStore } from "../../src/runs.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

async function withEnv<T>(
  vars: Record<string, string | undefined>, fn: () => Promise<T>,
): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("batch99B: verify/exchange 内配置读切 loadConfigAsync（源码守卫）", () => {
  const rq = readSrc("src/reviewQueue.ts");
  expect(rq).toContain('import { loadConfigAsync } from "./config.ts";');
  expect(rq).toContain("const config = opts?.config ?? await loadConfigAsync(home);");
  expect(rq).not.toContain("loadConfig(");

  const vb = readSrc("src/voiceBridge.ts");
  expect(vb).toContain('import { loadConfigAsync } from "./config.ts";');
  expect(vb).toContain("const config = opts?.config ?? await loadConfigAsync(home);");
  expect(vb).not.toContain("loadConfig(");
});

test("batch99B: 账本外部调用方切 Async 双生（源码守卫）", () => {
  const tidyCli = readSrc("src/memoryTidyCli.ts");
  expect(tidyCli).toContain("await listTidyChangesAsync(home,");
  expect(tidyCli).not.toContain("listTidyChanges(");

  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("await latestBriefingPathAsync(home)");
  expect(cli).not.toContain("latestBriefingPath(");

  const gateway = readSrc("src/gateway.ts");
  expect(gateway).toContain("await (await loadReviewQueueModule()).listReviewItemsAsync(this.home,");
  expect(gateway).toContain("await reviewQueue.getReviewItemAsync(this.home,");
  expect(gateway).not.toContain(".listReviewItems(");
  expect(gateway).not.toContain(".getReviewItem(");
  expect(gateway).toContain("m.retentionStartupSweepAsync(this.home, this.runs.keys())");
  expect(gateway).not.toContain("m.retentionStartupSweep(");

  const workflow = readSrc("src/workflow.ts");
  expect(workflow).toContain("await getReviewItemAsync(home, run.reviewItemId)");
  expect(workflow).not.toContain("getReviewItem(");
  expect(workflow).toContain("buildProvider(await loadConfigAsync(home), home)");

  const bot = readSrc("src/bot/index.ts");
  expect(bot).toContain("m.retentionStartupSweepAsync(this.home)");
  expect(bot).not.toContain("m.retentionStartupSweep(");

  const retention = readSrc("src/retention.ts");
  expect(retention).toContain("export async function retentionStartupSweepAsync(");
  expect(retention).toContain("export async function tasksRetentionSweepAsync(");
  expect(retention).toContain("await tidyRetentionSweepAsync(home)");
  expect(retention).toContain("await tasksRetentionSweepAsync(home)");
  expect(retention).toContain("await new RunStore(dir).listAsync()");
  // 同步版保留兼容 + 登记 deprecated，不删。
  expect(retention).toContain("export function retentionStartupSweep(");
  expect(retention).toContain("export function tasksRetentionSweep(");
  expect(retention).toContain("@deprecated 第 99 批登记：async 路径改用 retentionStartupSweepAsync");
  expect(retention).toContain("@deprecated 第 99 批登记：async 路径改用 tasksRetentionSweepAsync");
});

test("batch99B: verify 不传 config 走 loadConfigAsync 仍 files-exist 通过", async () => {
  const home = tmpHome("nyra99b-verify-");
  const workdir = tmpHome("nyra99b-work-");
  try {
    writeFileSync(join(workdir, "a.txt"), "x");
    const { item } = await enqueueReviewItemAsync(home, {
      source: "delegate", title: "t", workdir,
      changedFiles: ["a.txt"], diffStat: " a.txt | 1 +",
    });
    const { item: verified } = await verifyReviewItem(home, item.id);
    expect(verified.verification.status).toBe("verified");
    expect(verified.verification.method).toBe("files-exist");
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch99B: retention async 空 home 不抛、坏 home 不拦启动", async () => {
  const home = tmpHome("nyra99b-ret-");
  try {
    await withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, async () => {
      await retentionStartupSweepAsync(home, ["nobody"]);
      const fileHome = join(home, "not-a-dir");
      writeFileSync(fileHome, "x");
      await retentionStartupSweepAsync(fileHome);
      await retentionStartupSweepAsync(join(home, "missing", "deep"));
    });
  } finally {
    cleanup(home);
  }
});

test("batch99B: tasksRetentionSweepAsync 警告/裁剪/活锁口径与同步版一致", async () => {
  const home = tmpHome("nyra99b-tasks-");
  try {
    const store = new RunStore(join(home, "tasks"));
    for (let i = 0; i < 30; i++) store.create(`t${i}`, "s", home, "readonly", 1, "failed");
    store.create("r0", "s", home, "readonly", 1, "running");
    await withEnv(
      { NYRA_LIMIT_TASKS_KEEP: undefined, NYRA_LIMIT_TASKS_WARN_COUNT: "10" },
      async () => {
        const { removed, warned } = await tasksRetentionSweepAsync(home);
        expect(removed).toBe(0);
        expect(warned).toBe(true);
      },
    );
    await withEnv({ NYRA_LIMIT_TASKS_KEEP: "10" }, async () => {
      const { removed, warned } = await tasksRetentionSweepAsync(home);
      expect(removed).toBe(20); // 只裁终态，running 保留（prune 滞后 keep+10）
      expect(warned).toBe(false);
    });
    const left = await new RunStore(join(home, "tasks")).listAsync();
    expect(left.filter((s) => s.status === "running").length).toBe(1);
    expect(left.filter((s) => s.status === "failed").length).toBe(10);
    // 活 worker 锁持有时整轮跳过（ppid 必活且 != 本进程）。
    mkdirSync(join(home, "tasks"), { recursive: true });
    writeFileSync(join(home, "tasks", "worker.lock"), String(process.ppid));
    await withEnv({ NYRA_LIMIT_TASKS_KEEP: "10" }, async () => {
      expect((await tasksRetentionSweepAsync(home)).removed).toBe(0);
    });
  } finally {
    cleanup(home);
  }
});
