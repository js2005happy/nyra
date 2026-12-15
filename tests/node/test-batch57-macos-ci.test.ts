// tests/node/test-batch57-macos-ci.test.ts — 第 57 批守卫：mac CI 三红修复。
// Seatbelt profile 软链双拼写 + 祖先 metadata + 启动面；MCP stderr
// 尾部进启动失败错误；审批语义 B（窄规则豁免腿 2 降级、三腿仍问）。
// 确定性断言，不断墙钟；darwin 真执行用例非 darwin 跳过。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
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

// ---- 第 67 批纯函数守卫：启动面补齐（各平台都跑） ----
test("Batch67.test_seatbelt_startup_surface_root_map_ancestors", () => {
  const p = buildSeatbeltProfile({
    mode: "workspace-write", workdir: "/Users/dev/project", allowNet: false,
    extraReadable: ["/opt/hostedtoolcache/node"],
  });
  // 根目录 listing 只给 literal，不发 (subpath "/") 全盘读。
  expect(p).toContain('(allow file-read-data (literal "/"))');
  expect(p).not.toContain('(subpath "/")');
  // /bin/sh 的 select 软链、git 垫片落点、工具链目录只读。
  for (const sub of ["/private/var/select", "/var/select", "/Applications", "/opt"]) {
    expect(p).toContain(`(subpath "${sub}")`);
  }
  // 可执行映射：系统二进制子集 + workdir + extraReadable 都在。
  expect(p).toContain('(allow file-map-executable (subpath "/usr")');
  expect(p).toContain('(subpath "/System/Cryptexes")');
  expect(p).toContain('(allow file-map-executable (subpath "/opt/hostedtoolcache/node"))');
  // 启动面 IPC：信号量 + 本进程 mach 注册；mach-lookup 仍具名。
  expect(p).toContain("(allow ipc-posix-sem)");
  expect(p).toContain('(allow mach-register (local-name-prefix ""))');
  expect(p).not.toContain("(allow mach-lookup)\n");
  // 系统根祖先 metadata（穿越 /private/var/db 等），只 metadata。
  for (const a of ["/private", "/private/var", "/private/var/db", "/System/Volumes"]) {
    expect(p).toContain(`(allow file-read-metadata (literal "${a}"))`);
  }
  // 仍默认拒绝、写面不变。
  expect(p).toContain("(deny default)");
  expect(p).not.toContain('(allow file-write* (subpath "/Applications")');
  expect(p).not.toContain('(allow file-write* (subpath "/opt")');
});

// ---- darwin 真执行（非 darwin 跳过；真伪待 mac CI 实证） ----
const onDarwin = process.platform === "darwin";

/**
 * 第 67 批探针：一眼分清三类死因，败时整份打进断言信息。
 * - 对照组（allow default 最小 profile）都败 → sandbox-exec 本身/
 *   runner 嵌套问题（嵌套签名是 exit 71 + sandbox_apply 报错）；
 * - 语法错探针给出非法 profile 的签名（非信号退出 + stderr 报错），
 *   与真 profile 的结果对照即可排除/坐实语法问题；
 * - 对照组过、真 profile 的 true/echo 败 → profile 权限缺口，
 *   DYLD_PRINT_LIBRARIES 探针看 dyld 走到哪一步（Apple 签名
 *   二进制可能忽略 DYLD_*，无输出本身也是信息）。
 * profile 全文落盘（probe-profile.sb）并附在报告末尾。
 * 结果缓存：三个 darwin 用例共用一份，不重复跑。
 */
let probeReportCache: Promise<string> | null = null;
function seatbeltProbeReport(): Promise<string> {
  probeReportCache ??= Promise.resolve().then(() => {
    const workdir = mkdtempSync(join(tmpdir(), "nyra-b67-probe-"));
    const profile = buildSeatbeltProfile({
      mode: "workspace-write", workdir, allowNet: false,
    });
    const profilePath = join(workdir, "probe-profile.sb");
    const minimalPath = join(workdir, "probe-minimal.sb");
    writeFileSync(profilePath, profile, "utf-8");
    writeFileSync(minimalPath, "(version 1)\n(allow default)\n", "utf-8");
    const baseEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: homedir(),
      TMPDIR: tmpdir(),
    };
    const run = (label: string, argv: string[], env: Record<string, string> = baseEnv): string => {
      const r = spawnSync(argv[0]!, argv.slice(1), {
        cwd: workdir, env, timeout: 10_000, encoding: "utf-8",
      });
      const tail = (s: string | undefined): string => (s ?? "").slice(-800) || "(空)";
      return [
        `--- ${label}`,
        `argv: ${argv.join(" ")}`,
        `status=${r.status} signal=${r.signal ?? "(无)"} error=${r.error?.message ?? "(无)"}`,
        `stdout尾部: ${tail(r.stdout)}`,
        `stderr尾部: ${tail(r.stderr)}`,
      ].join("\n");
    };
    const sb = "/usr/bin/sandbox-exec";
    const parts: string[] = [
      `== seatbelt 探针报告（workdir=${workdir}）==`,
      run("环境 sw_vers", ["/usr/bin/sw_vers"]),
      run("环境 uname", ["/usr/bin/uname", "-a"]),
      run("环境 二进制真身 ls -l", ["/bin/ls", "-l",
        "/usr/bin/sandbox-exec", "/usr/bin/true", "/bin/echo", "/bin/sh", "/usr/bin/git"]),
      run("对照组 minimal(allow default) -f /usr/bin/true", [sb, "-f", minimalPath, "/usr/bin/true"]),
      run("对照组 minimal(allow default) -f /bin/echo", [sb, "-f", minimalPath, "/bin/echo", "probe-ok"]),
      run("语法错签名探针 (allow no-such-op) /usr/bin/true",
        [sb, "-p", "(version 1)\n(deny default)\n(allow no-such-op-xyz)\n", "/usr/bin/true"]),
      run("真 profile -f /usr/bin/true", [sb, "-f", profilePath, "/usr/bin/true"]),
      run("真 profile -f /bin/echo", [sb, "-f", profilePath, "/bin/echo", "probe-ok"]),
      run("真 profile -p /bin/sh -c echo（runSeatbelt 同路径）",
        [sb, "-p", profile, "/bin/sh", "-c", "echo hi"]),
      run("真 profile -f DYLD_PRINT_LIBRARIES=1 /bin/echo",
        [sb, "-f", profilePath, "/bin/echo", "probe-ok"],
        { ...baseEnv, DYLD_PRINT_LIBRARIES: "1" }),
      `--- profile 全文（落盘 ${profilePath}）---`,
      profile,
    ];
    return parts.join("\n");
  });
  return probeReportCache;
}

async function failWithProbe(headline: string): Promise<never> {
  const report = await seatbeltProbeReport();
  // 注解可能截断长信息：先整份打到 stderr 进 CI 日志，再抛。
  console.error(report);
  throw new Error(`${headline}\n${report}`);
}

test.skipIf(!onDarwin)("Batch67.test_darwin_seatbelt_probe_control_vs_profile", async () => {
  // 探针本身即断言：对照组与真 profile 的 true 都须过；败时报告
  // 里对照组/语法错/真 profile 三组结果并排，一眼定位层级。
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b67-darwin-"));
  const minimalPath = join(workdir, "minimal.sb");
  writeFileSync(minimalPath, "(version 1)\n(allow default)\n", "utf-8");
  const control = spawnSync("/usr/bin/sandbox-exec", ["-f", minimalPath, "/usr/bin/true"], {
    cwd: workdir, timeout: 10_000, encoding: "utf-8",
  });
  if (control.status !== 0) {
    await failWithProbe(
      `seatbelt 对照组(allow default)都败 status=${control.status} signal=${control.signal} ` +
      `stderr尾部: ${(control.stderr ?? "").slice(-500)}`);
  }
  const profilePath = join(workdir, "profile.sb");
  writeFileSync(profilePath, buildSeatbeltProfile({
    mode: "workspace-write", workdir, allowNet: false,
  }), "utf-8");
  for (const argv of [["/usr/bin/true"], ["/bin/echo", "probe-ok"]]) {
    const r = spawnSync("/usr/bin/sandbox-exec", ["-f", profilePath, ...argv], {
      cwd: workdir, timeout: 10_000, encoding: "utf-8",
    });
    if (r.status !== 0) {
      await failWithProbe(
        `seatbelt 真 profile 跑 ${argv[0]} 败 status=${r.status} signal=${r.signal} ` +
        `stderr尾部: ${(r.stderr ?? "").slice(-500)}`);
    }
  }
});

test.skipIf(!onDarwin)("Batch57.test_darwin_seatbelt_echo", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-darwin-"));
  const r = await runSeatbelt("echo hi", { workdir, mode: "workspace-write", allowNet: false });
  if (r.code !== 0) {
    await failWithProbe(`seatbelt echo code=${r.code} stderr尾部: ${r.stderr.slice(-500)}`);
  }
  expect(r.stdout).toContain("hi");
});

test.skipIf(!onDarwin)("Batch57.test_darwin_seatbelt_git_exit_128", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-darwin-"));
  const r = await runSeatbelt("git -C /definitely-not-here-xyz status", {
    workdir, mode: "workspace-write", allowNet: false,
  });
  if (r.code !== 128) {
    await failWithProbe(`seatbelt git code=${r.code} stderr尾部: ${r.stderr.slice(-500)}`);
  }
});

test.skipIf(!onDarwin)("Batch57.test_darwin_seatbelt_signal_death", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b57-darwin-"));
  const r = await runSeatbelt("kill -SEGV $$", { workdir, mode: "workspace-write", allowNet: false });
  if (r.code !== -1 || !r.stderr.includes("SIGSEGV")) {
    await failWithProbe(`seatbelt signal code=${r.code} stderr尾部: ${r.stderr.slice(-500)}`);
  }
});
