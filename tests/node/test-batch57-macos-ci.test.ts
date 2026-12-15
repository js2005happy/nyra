// tests/node/test-batch57-macos-ci.test.ts — 第 57 批守卫：mac CI 三红修复。
// Seatbelt profile 软链双拼写 + 祖先 metadata + 启动面；MCP stderr
// 尾部进启动失败错误；审批语义 B（窄规则豁免腿 2 降级、三腿仍问）。
// 确定性断言，不断墙钟；darwin 真执行用例非 darwin 跳过。
import { test, expect } from "bun:test";
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { buildSeatbeltProfile, runSeatbelt } from "../../src/seatbelt.ts";
import {
  MCPClient, MCPServerConfig, mcpServerRoBinds, sandboxedMcpSpawnArgs,
} from "../../src/mcp.ts";
import { checkApproval, newToolContext, type ToolContext } from "../../src/tools.ts";
import { TrifectaTracker } from "../../src/lethalTrifecta.ts";

/** 祖先链（不含自身，含根），与 seatbelt.ts 同口径的独立复算。 */
function ancestorsOf(p: string): string[] {
  const out: string[] = [];
  let cur = p.replace(/\/+$/, "");
  for (;;) {
    const idx = cur.lastIndexOf("/");
    if (idx < 0) break;
    cur = idx === 0 ? "/" : cur.slice(0, idx);
    out.push(cur);
    if (cur === "/") break;
  }
  return out;
}

/** SBPL 字符串字面量的独立复算：反斜杠与双引号转义（与 seatbelt.ts
 * quote 同口径）。Windows 路径的单反斜杠进 profile 必成双反斜杠，
 * 直接拿原路径拼期望串会在 Windows 上误红——转义本身正是要守的。 */
function sbpl(p: string): string {
  return `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

test("Batch57.test_seatbelt_symlink_extra_readable_dual_spelling_and_ancestors", () => {
  // 建在 homedir 下：不在 profile 已覆盖根里，软链断言在各平台确定。
  const base = mkdtempSync(join(homedir(), ".nyra-b57-"));
  const link = join(base, "link-tools");
  const realDir = mkdtempSync(join(base, "real-tools-"));
  symlinkSync(realDir, link, "dir");
  const canonical = realpathSync(link);
  const p = buildSeatbeltProfile({
    mode: "workspace-write", workdir: "/Users/dev/project", allowNet: false,
    extraReadable: [link],
  });
  // 原拼写与 canonical 都发 subpath（按 SBPL 转义比对，见 sbpl）。
  expect(p).toContain(`(allow file-read* (subpath ${sbpl(link)}))`);
  expect(p).toContain(`(allow file-read* (subpath ${sbpl(canonical)}))`);
  // 祖先链 metadata 行（两种拼写的祖先都在）。并入 workdir 的祖先链：
  // 它是 posix 拼写、各平台都发，Windows 上 link/canonical 为反斜杠
  // 路径、祖先口径只认 "/"（profile 只在 darwin 执行），靠它保证
  // metadata 断言在每个平台都真跑到、不是空转。
  for (const a of [...ancestorsOf(link), ...ancestorsOf(canonical), ...ancestorsOf("/Users/dev/project")]) {
    expect(p).toContain(`(allow file-read-metadata (literal ${sbpl(a)}))`);
  }
  // 启动面与时区、设备节点写。
  expect(p).toContain('(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")');
  expect(p).toContain('(global-name "com.apple.system.logger")');
  expect(p).toContain("(allow ipc-posix-shm)");
  expect(p).toContain("(allow process-info* (target same-sandbox))");
  expect(p).toContain('(subpath "/private/var/db/timezone")');
  expect(p).toContain('(subpath "/var/db/timezone")');
  expect(p).toContain('(allow file-write-data (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))');
});

test("Batch57.test_mcp_ro_binds_realpath_command_dir", () => {
  const base = mkdtempSync(join(homedir(), ".nyra-b57-mcp-"));
  const realDir = mkdtempSync(join(base, "srv-real-"));
  const linkDir = join(base, "srv-link");
  symlinkSync(realDir, linkDir, "dir");
  writeFileSync(join(realDir, "srv.mjs"), "// srv\n", "utf-8");
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-wd-"));
  const binds = mcpServerRoBinds(
    new MCPServerConfig("fake", join(linkDir, "srv.mjs"), [join(linkDir, "srv.mjs")]),
    workdir,
  );
  // 命令软链的真身目录必须在只读面里（只绑软链目录沙箱内 exec 被拒）。
  expect(binds).toContain(realpathSync(realDir));
});

test("Batch57.test_mcp_seatbelt_spawn_absolute_paths", () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-wd2-"));
  const binDir = mkdtempSync(join(homedir(), ".nyra-b57-bin-"));
  writeFileSync(join(binDir, "fakesrv"), "#!/bin/sh\n", "utf-8");
  const prevPath = process.env.PATH;
  // PATH 分隔符按平台（Windows 是 ";"，且盘符自带 ":"，写死 ":"
  // 会把整段拼成一个不存在的目录，findOnPath 必然找不到）。
  process.env.PATH = `${binDir}${delimiter}${prevPath ?? ""}`;
  try {
    const [cmd, args] = sandboxedMcpSpawnArgs(
      new MCPServerConfig("fake", "fakesrv", []),
      { backend: "seatbelt", mode: "workspace-write", allowNet: false },
      workdir,
    );
    expect(isAbsolute(cmd)).toBe(true);
    expect(cmd.endsWith("sandbox-exec")).toBe(true);
    // 服务器命令经 findOnPath 解析成绝对路径再进沙箱。
    expect(args[2]).toBe(join(binDir, "fakesrv"));
  } finally {
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
  }
});

test("Batch57.test_mcp_stderr_tail_in_startup_error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b57-srv-"));
  const script = join(dir, "die.mjs");
  writeFileSync(script,
    "console.error('boom-cause-xyz token=supersecretvalue123');\nprocess.exit(3);\n",
    "utf-8");
  const client = new MCPClient(new MCPServerConfig("die", process.execPath, [script]), 5);
  client.start();
  let message = "";
  try {
    await client.listTools();
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  } finally {
    client.stop();
  }
  // 死因进错误（manager 日志可见），密钥形态被脱敏。
  expect(message).toContain("服务器 stderr（尾部）");
  expect(message).toContain("boom-cause-xyz");
  expect(message).not.toContain("supersecretvalue123");
});

function approvalCtx(home: string, tracker: TrifectaTracker, approveFn: ToolContext["approveFn"]): ToolContext {
  return newToolContext({
    workdir: home, mode: "auto", interactive: true, home,
    memoryPath: join(home, "MEMORY.md"), skillsDir: join(home, "skills"),
    trifectaTracker: tracker, approveFn,
  });
}

test("Batch57.test_narrow_rule_exempt_leg2_but_not_trifecta", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b57-appr-"));
  const tracker = new TrifectaTracker(null);
  let asks = 0;
  const ctx = approvalCtx(home, tracker, async () => {
    asks++;
    return { approved: true, scope: "session" as const };
  });
  // 第一条：人工批 + 记 session 窄前缀规则（git status）。
  await checkApproval(ctx, "shell", "跑 git status", { command: "git status", cwd: home });
  expect(asks).toBe(1);
  // shell 执行后记腿 2（输出不可信）；第二条窄规则仍放行、不再问。
  tracker.noteToolExecuted("shell", "nothing to commit");
  expect(tracker.hasLeg("untrusted_content")).toBe(true);
  expect(tracker.isComplete()).toBe(false);
  await checkApproval(ctx, "shell", "跑 git status --short", { command: "git status --short", cwd: home });
  expect(asks).toBe(1);
  // 补齐腿 1 → 三腿齐全：窄规则也不豁免，照样问人。
  tracker.notePrivateDataAccess("read_file");
  await checkApproval(ctx, "shell", "跑 git status", { command: "git status", cwd: home });
  expect(asks).toBe(2);
});

test("Batch57.test_edits_rule_exempt_leg2", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b57-edits-"));
  const tracker = new TrifectaTracker(null);
  let asks = 0;
  const ctx = approvalCtx(home, tracker, async () => {
    asks++;
    return { approved: true, scope: "session" as const };
  });
  await checkApproval(ctx, "write_file", "写 a.txt", { fileTarget: join(home, "a.txt") });
  expect(asks).toBe(1);
  tracker.noteToolExecuted("shell", "some output");
  await checkApproval(ctx, "write_file", "写 b.txt", { fileTarget: join(home, "b.txt") });
  expect(asks).toBe(1);
});

// ---- darwin 真执行（非 darwin 跳过；真伪待 mac CI 实证） ----
const onDarwin = process.platform === "darwin";

test.skipIf(!onDarwin)("Batch57.test_darwin_seatbelt_echo", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-darwin-"));
  const r = await runSeatbelt("echo hi", { workdir, mode: "workspace-write", allowNet: false });
  // 第 65 批诊断：败时把 stderr 尾巴打进断言信息，CI 注解直接见死因。
  if (r.code !== 0) throw new Error(`seatbelt echo code=${r.code} stderr尾部: ${r.stderr.slice(-500)}`);
  expect(r.stdout).toContain("hi");
});

test.skipIf(!onDarwin)("Batch57.test_darwin_seatbelt_git_exit_128", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-darwin-"));
  const r = await runSeatbelt("git -C /definitely-not-here-xyz status", {
    workdir, mode: "workspace-write", allowNet: false,
  });
  if (r.code !== 128) throw new Error(`seatbelt git code=${r.code} stderr尾部: ${r.stderr.slice(-500)}`);
});

test.skipIf(!onDarwin)("Batch57.test_darwin_seatbelt_signal_death", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-darwin-"));
  const r = await runSeatbelt("kill -SEGV $$", { workdir, mode: "workspace-write", allowNet: false });
  if (r.code !== -1 || !r.stderr.includes("SIGSEGV")) {
    throw new Error(`seatbelt signal code=${r.code} stderr尾部: ${r.stderr.slice(-500)}`);
  }
});
