// tests/node/test-batch73-shadow-async.test.ts — 第 73 批子任务 B。
// shadowSnapshots tools 钩子可 await：钩子类型可返回 Promise、
// 调用方 await 落完才写；快照 git 调用改 async spawn + 进程组
// 升级杀 + 信号登记（procTree）；同步 snapshot/restore 保留兼容
// （agent/cli 同步调用方未迁移，登记在 shadowSnapshots 选项注释）。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShadowSnapshotStore, runShadowGitAsync } from "../../src/shadowSnapshots.ts";
import { newToolContext, executeTool, type ToolContext } from "../../src/tools.ts";

function setup(): { home: string; workdir: string } {
  return {
    home: mkdtempSync(join(tmpdir(), "nyra-b73-home-")),
    workdir: mkdtempSync(join(tmpdir(), "nyra-b73-wd-")),
  };
}

function cleanup(...dirs: string[]): void {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Batch73Shadow.test_async_hook_awaited_before_write_and_sees_before_content", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const store = new ShadowSnapshotStore(home, workdir);
    const order: string[] = [];
    const seenAtHook: string[] = [];
    const ctx = newToolContext({
      workdir, mode: "auto", interactive: true, home,
      approveFn: async () => { order.push("approve"); return { approved: true }; },
      shadowSnapshotHook: async (tool, target, summary) => {
        order.push("snapshot-start");
        await sleep(60);
        // await 期间写操作还没执行：钩子看到的仍是改前内容。
        seenAtHook.push(readFileSync(target, "utf-8"));
        const notice = await store.snapshotAsync(tool, target, summary, [], "sess-1", null);
        order.push("snapshot-end");
        return notice;
      },
    });
    const out = await executeTool("write_file", { path: "a.txt", content: "new\n" }, ctx);
    expect(out).toContain("已写入 a.txt");
    expect(order).toEqual(["approve", "snapshot-start", "snapshot-end"]);
    expect(seenAtHook).toEqual(["old\n"]);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("new\n");
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]!.backend).toBe("git");
    // 快照确为改前内容：async 恢复能把文件带回 old。
    const result = await store.restoreAsync("1", "files", { triggeredBy: "test" });
    expect(result.files_restored).toEqual(["a.txt"]);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("old\n");
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_async_hook_rejection_does_not_block_write", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const events: string[] = [];
    const ctx: ToolContext = newToolContext({
      workdir, mode: "full", interactive: false, home,
      shadowSnapshotHook: async () => { await sleep(10); throw new Error("快照炸了"); },
      onEvent: (kind) => { events.push(kind); },
    });
    const out = await executeTool("write_file", { path: "a.txt", content: "new\n" }, ctx);
    expect(out).toContain("已写入 a.txt");
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("new\n");
    expect(events).toContain("shadow_snapshot_failed");
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_sync_hook_still_compatible", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const store = new ShadowSnapshotStore(home, workdir);
    const ctx = newToolContext({
      workdir, mode: "full", interactive: false, home,
      shadowSnapshotHook: (tool, target, summary) => store.snapshot(tool, target, summary, [], "sess-1", null),
    });
    const out = await executeTool("write_file", { path: "a.txt", content: "new\n" }, ctx);
    expect(out).toContain("已写入 a.txt");
    expect(store.list()).toHaveLength(1);
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_snapshot_async_and_restore_async_both_modes", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "v0\n");
    const store = new ShadowSnapshotStore(home, workdir);
    const live = [{ role: "user", content: "改 a.txt" }];
    const notice = await store.snapshotAsync("write_file", join(workdir, "a.txt"), "写 a.txt", live, "sess-1", null);
    expect(notice.backend).toBe("git");
    expect(notice.notice).toBeNull();
    writeFileSync(join(workdir, "a.txt"), "v1\n");
    const result = await store.restoreAsync("1", "both", { triggeredBy: "test" });
    expect(result.files_restored).toEqual(["a.txt"]);
    expect(result.live_messages).toEqual(live);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("v0\n");
    // 同步版与 async 版共用同一索引：同步恢复同一张快照也行。
    writeFileSync(join(workdir, "a.txt"), "v2\n");
    expect(store.restore("1", "files", { triggeredBy: "test" }).files_restored).toEqual(["a.txt"]);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("v0\n");
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_snapshot_async_git_failure_falls_back_to_file_with_notice", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const store = new ShadowSnapshotStore(home, workdir, "", {
      gitAvailableAsync: async () => true,
      gitRunnerAsync: async () => ({ status: 1, stdout: "", stderr: "boom" }),
    });
    const notice = await store.snapshotAsync("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null);
    expect(notice.backend).toBe("file");
    expect(notice.notice).toContain("已退回文件快照");
    writeFileSync(join(workdir, "a.txt"), "new\n");
    const result = await store.restoreAsync("1", "files", { triggeredBy: "test" });
    expect(result.files_restored).toEqual(["a.txt"]);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("old\n");
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_snapshot_async_no_git_uses_file_backend", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const store = new ShadowSnapshotStore(home, workdir, "", { gitAvailable: () => false });
    expect(await store.gitAvailableAsync()).toBe(false);
    const notice = await store.snapshotAsync("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null);
    expect(notice.backend).toBe("file");
    expect(notice.notice).toContain("未安装 Git");
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_concurrent_snapshot_async_serialized_and_sync_rejected_in_flight", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "a0\n");
    writeFileSync(join(workdir, "b.txt"), "b0\n");
    let active = 0;
    let maxActive = 0;
    const store = new ShadowSnapshotStore(home, workdir, "", {
      gitRunnerAsync: async (args, cwd) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          await sleep(30);
          return await runShadowGitAsync(args, cwd);
        } finally { active -= 1; }
      },
    });
    const first = store.snapshotAsync("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null);
    const second = store.snapshotAsync("write_file", join(workdir, "b.txt"), "写 b.txt", [], "sess-1", null);
    // async 在飞时同步调用拒绝，不交错写同一影子仓。
    expect(() => store.snapshot("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null))
      .toThrow(/异步操作进行中/);
    const [n1, n2] = await Promise.all([first, second]);
    expect(n1.backend).toBe("git");
    expect(n2.backend).toBe("git");
    expect(maxActive).toBe(1); // 同目录串行：git 调用从不并发
    expect(store.list()).toHaveLength(2);
    // 在飞结束后同步版恢复可用。
    expect(store.snapshot("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null).backend).toBe("git");
    expect(store.list()).toHaveLength(3);
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_snapshot_async_does_not_block_event_loop", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const store = new ShadowSnapshotStore(home, workdir, "", {
      gitRunnerAsync: async (args, cwd) => {
        await sleep(120);
        return runShadowGitAsync(args, cwd);
      },
    });
    let timerFired = false;
    setTimeout(() => { timerFired = true; }, 30);
    await store.snapshotAsync("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null);
    expect(timerFired).toBe(true);
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_restore_async_tampered_file_backend_fails_closed", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "old\n");
    const store = new ShadowSnapshotStore(home, workdir, "", { gitAvailable: () => false });
    const notice = await store.snapshotAsync("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null);
    writeFileSync(join(workdir, "a.txt"), "new\n");
    // 篡改文件后端存的改前内容：校验失败整单中止，目标文件不动。
    writeFileSync(join(store.fileDir, notice.id, "files", "a.txt"), "tampered\n");
    await expect(store.restoreAsync("1", "files", { triggeredBy: "test" })).rejects.toThrow(/校验失败/);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("new\n");
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_run_shadow_git_async_timeout_kills_process_group", async () => {
  const { home, workdir } = setup();
  try {
    // 父子都忽略 SIGTERM：超时须 TERM 整组、宽限后 KILL 整组，
    // 孙进程不能成孤儿。pid 文件由父进程写出供断言。
    const pidFile = join(workdir, "grandchild.pid");
    const script = join(workdir, "hang.mjs");
    writeFileSync(script, [
      'import { spawn } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'process.on("SIGTERM", () => {});',
      'const child = spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });',
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"));
    const started = Date.now();
    const result = await runShadowGitAsync([script], workdir, 300, process.execPath);
    const elapsed = Date.now() - started;
    expect(result.status).toBeNull();
    expect(result.stderr).toContain("超时");
    expect(elapsed).toBeLessThan(6000);
    expect(existsSync(pidFile)).toBe(true);
    const grandchildPid = Number(readFileSync(pidFile, "utf-8"));
    expect(Number.isInteger(grandchildPid)).toBe(true);
    // 宽限后 KILL 整组：孙进程应在数秒内消失（Windows 靠 taskkill /T）。
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try { process.kill(grandchildPid, 0); } catch { alive = false; }
      if (alive) await sleep(100);
    }
    expect(alive).toBe(false);
  } finally { cleanup(home, workdir); }
}, 30000);

test("Batch73Shadow.test_edit_file_external_change_during_async_snapshot_rejected", async () => {
  const { home, workdir } = setup();
  try {
    writeFileSync(join(workdir, "a.txt"), "hello old\n");
    const ctx = newToolContext({
      workdir, mode: "full", interactive: false, home,
      shadowSnapshotHook: async (_tool, target) => {
        await sleep(20);
        writeFileSync(target, "hello external\n"); // 模拟等待期间外部改动
        return null;
      },
    });
    const out = await executeTool("edit_file", { path: "a.txt", old_text: "old", new_text: "new" }, ctx);
    expect(out).toContain("审批期间文件已发生变化");
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("hello external\n");
  } finally { cleanup(home, workdir); }
}, 30000);
