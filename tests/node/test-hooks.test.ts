// tests/node/test-hooks.test.ts — Hooks 确定性钩子层（调研报告第 1 项，学 Claude Code）。
// 只用临时目录 + 自写小脚本作钩子，禁止依赖真实用户 home。
import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { runHooks, listHooks, toPosixPath, type HookEvent } from "../../src/hooks.ts";
import { executeTool, newToolContext, type ToolContext } from "../../src/tools.ts";

let home: string;
let workdir: string;
const savedHooksEnv = process.env.NYRA_HOOKS;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nyra-hooks-home-"));
  workdir = mkdtempSync(join(tmpdir(), "nyra-hooks-work-"));
  delete process.env.NYRA_HOOKS;
});

afterEach(() => {
  if (savedHooksEnv === undefined) delete process.env.NYRA_HOOKS;
  else process.env.NYRA_HOOKS = savedHooksEnv;
  rmSync(home, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
});

function hookDir(event: HookEvent): string {
  const dir = join(home, "hooks", `${event}.d`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 在 <home>/hooks/<event>.d/ 下写一个可执行钩子脚本，返回其绝对路径。 */
function writeHook(event: HookEvent, name: string, body: string): string {
  const path = join(hookDir(event), name);
  writeFileSync(path, body, "utf-8");
  chmodSync(path, 0o755);
  return path;
}

function fullCtx(extra: Partial<ToolContext> = {}): ToolContext {
  return newToolContext({ workdir, mode: "full", interactive: false, home, ...extra });
}

test("HooksTest.test_no_hooks_passes_without_spawn", async () => {
  // 空 home 里没有任何钩子文件：runHooks 应直接放行返回，不 spawn、更不等待。
  // 阈值放宽到 5 秒给慢 CI 留余量，但仍低于钩子默认超时 10 秒——若回归成
  // “无钩子也误等默认超时”，耗时约 10 秒，仍会被这条断言抓到（bunfig 框架
  // 超时 15 秒足够让断言先触发，而不是先被框架判超时）。
  const started = Date.now();
  const result = await runHooks("PreToolUse", { tool: "shell", args: { command: "echo hi" }, home, workdir });
  expect(result.blocked).toBe(false);
  expect(result.reason).toBeUndefined();
  expect(Date.now() - started).toBeLessThan(5000);
  expect(listHooks(home)).toEqual([]);
});

test("HooksTest.test_exit_2_blocks_with_reason", async () => {
  writeHook("PreToolUse", "block.sh", "#!/bin/sh\necho '不许写这个文件'\nexit 2\n");
  const result = await runHooks("PreToolUse", { tool: "write_file", args: { path: "a.txt", content: "x" }, home, workdir });
  expect(result.blocked).toBe(true);
  expect(result.reason).toBe("不许写这个文件");
  expect(result.hook).toContain("block.sh");
});

test("HooksTest.test_exit_1_blocks_fail_closed", async () => {
  // 缺口 19：fail-closed——阻塞型事件上钩子自身出错即拦截，不再静默放行。
  writeHook("PreToolUse", "broken.sh", "#!/bin/sh\necho '钩子自己挂了' >&2\nexit 1\n");
  const result = await runHooks("PreToolUse", { tool: "shell", args: { command: "echo hi" }, home, workdir });
  expect(result.blocked).toBe(true);
  expect(result.reason).toContain("退出码 1");
});

test("HooksTest.test_timeout_blocks_fail_closed", async () => {
  // 缺口 19：fail-closed——超时同样拦截。
  // 脚本睡 12 秒、长于默认超时 10 秒：若回归成忽略 timeoutMs、回落默认超时，
  // 仍会超时拦截（blocked/原因断言照样过），只有耗时能区分——正确路径约
  // 1 秒超时 + 最多 250 毫秒收尾宽限，回归路径约 10 秒 + spawn 与宽限。
  // 阈值 10 秒给慢 CI 留足余量，又卡在回归耗时之下。用例显式超时 30 秒：
  // 回归时脚本最长睡满 12 秒 + spawn，须让断言来判失败，而不是 bunfig 的
  // 15 秒框架超时在慢机器上先触发、掩盖到底是哪条断言红的。
  writeHook("PreToolUse", "slow.sh", "#!/bin/sh\nsleep 12\nexit 0\n");
  const started = Date.now();
  const result = await runHooks("PreToolUse", { tool: "shell", args: { command: "echo hi" }, home, workdir, timeoutMs: 1000 });
  expect(result.blocked).toBe(true);
  expect(result.reason).toContain("超时");
  expect(Date.now() - started).toBeLessThan(10000);
}, 30000);

test("HooksTest.test_post_tool_use_never_blocks", async () => {
  writeHook("PostToolUse", "nope.sh", "#!/bin/sh\necho '事后也不许'\nexit 2\n");
  const result = await runHooks("PostToolUse", { tool: "write_file", args: { path: "a.txt" }, home, workdir });
  expect(result.blocked).toBe(false);
});

test("HooksTest.test_list_hooks_from_directory", () => {
  writeHook("PreToolUse", "b-check.sh", "#!/bin/sh\nexit 0\n");
  writeHook("PreToolUse", "a-check.sh", "#!/bin/sh\nexit 0\n");
  writeHook("SessionStart", "hello.sh", "#!/bin/sh\nexit 0\n");
  const listed = listHooks(home);
  // 路径分隔符按平台来：Windows 上 join 出的是反斜杠，split("/") 会取不到文件名。
  expect(listed.map((h) => `${h.event}:${basename(h.path)}`)).toEqual([
    "PreToolUse:a-check.sh",
    "PreToolUse:b-check.sh",
    "SessionStart:hello.sh",
  ]);
});

test("HooksTest.test_to_posix_path_windows_drive", () => {
  // Windows 钩子走 Git Bash 的 sh：驱动器路径要转成 /c/... 形式；POSIX 路径原样返回。
  expect(toPosixPath("C:\\Users\\x\\hooks\\block.sh")).toBe("/c/Users/x/hooks/block.sh");
  expect(toPosixPath("D:/a/b.sh")).toBe("/d/a/b.sh");
  expect(toPosixPath("/home/x/hooks/block.sh")).toBe("/home/x/hooks/block.sh");
});

test("HooksTest.test_list_hooks_from_config", () => {
  const explicit = join(workdir, "explicit.sh");
  writeFileSync(explicit, "#!/bin/sh\nexit 0\n", "utf-8");
  chmodSync(explicit, 0o755);
  writeFileSync(join(home, "config.json"), JSON.stringify({ hooks: { PreToolUse: [explicit] } }), "utf-8");
  const listed = listHooks(home);
  expect(listed).toEqual([{ event: "PreToolUse", path: explicit }]);
});

test("HooksTest.test_hooks_disabled_by_config", async () => {
  writeHook("PreToolUse", "block.sh", "#!/bin/sh\nexit 2\n");
  writeFileSync(join(home, "config.json"), JSON.stringify({ hooks: { enabled: false } }), "utf-8");
  const result = await runHooks("PreToolUse", { tool: "shell", args: {}, home, workdir });
  expect(result.blocked).toBe(false);
});

test("HooksTest.test_hooks_disabled_by_env", async () => {
  writeHook("PreToolUse", "block.sh", "#!/bin/sh\nexit 2\n");
  process.env.NYRA_HOOKS = "0";
  const result = await runHooks("PreToolUse", { tool: "shell", args: {}, home, workdir });
  expect(result.blocked).toBe(false);
});

test("HooksTest.test_hook_receives_json_stdin_and_no_secrets", async () => {
  const payloadPath = join(workdir, "payload.json");
  const envPath = join(workdir, "env.txt");
  process.env.MY_HOOK_SECRET_TEST = "do-not-leak-secret";
  try {
    writeHook(
      "PreToolUse",
      "inspect.sh",
      `#!/bin/sh\ncat > "${payloadPath}"\nenv > "${envPath}"\nexit 0\n`,
    );
    await runHooks("PreToolUse", { tool: "shell", args: { command: "echo hi" }, home, workdir });
    const payload = JSON.parse(readFileSync(payloadPath, "utf-8")) as Record<string, unknown>;
    expect(payload.event).toBe("PreToolUse");
    expect(payload.tool).toBe("shell");
    expect(payload.workdir).toBe(workdir);
    expect(payload.args).toEqual({ command: "echo hi" });
    const envText = readFileSync(envPath, "utf-8");
    expect(envText).toContain("NYRA_HOOK_EVENT=PreToolUse");
    expect(envText).toContain("NYRA_HOOK_TOOL=shell");
    expect(envText).not.toContain("MY_HOOK_SECRET_TEST");
    expect(envText).not.toContain("do-not-leak-secret");
  } finally {
    delete process.env.MY_HOOK_SECRET_TEST;
  }
});

test("HooksTest.test_execute_tool_blocked_by_pre_hook", async () => {
  writeHook("PreToolUse", "no-todo.sh", "#!/bin/sh\necho '内容含 TODO，先处理完再写文件'\nexit 2\n");
  const ctx = fullCtx();
  const out = await executeTool("write_file", { path: "a.txt", content: "hello\n" }, ctx);
  expect(out).toContain("钩子拦截了 write_file");
  expect(out).toContain("no-todo.sh");
  expect(out).toContain("内容含 TODO，先处理完再写文件");
  expect(existsSync(join(workdir, "a.txt"))).toBe(false);
});

test("HooksTest.test_execute_tool_passes_when_hook_allows", async () => {
  writeHook("PreToolUse", "ok.sh", "#!/bin/sh\nexit 0\n");
  const ctx = fullCtx();
  const out = await executeTool("write_file", { path: "a.txt", content: "hello\n" }, ctx);
  expect(out).toContain("已写入");
  expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("hello\n");
});

test("HooksTest.test_execute_tool_post_hook_does_not_block_result", async () => {
  writeHook("PostToolUse", "nope.sh", "#!/bin/sh\nexit 2\n");
  const ctx = fullCtx();
  const out = await executeTool("shell", { command: "echo hi" }, ctx);
  expect(out).toContain("hi");
});

test("HooksTest.test_execute_tool_shell_blocked_by_pre_hook", async () => {
  writeHook(
    "PreToolUse",
    "block-danger.sh",
    "#!/bin/sh\ninput=$(cat)\ncase \"$input\" in *\"rm -rf /\"*) echo '危险命令已被钩子拦截'; exit 2;; esac\nexit 0\n",
  );
  const ctx = fullCtx();
  const allowed = await executeTool("shell", { command: "echo hello" }, ctx);
  // 不含危险关键词，钩子放行，正常执行。
  expect(allowed).toContain("hello");
  expect(allowed).not.toContain("钩子拦截");
  const blocked = await executeTool("shell", { command: "rm -rf /" }, ctx);
  expect(blocked).toContain("钩子拦截了 shell");
  expect(blocked).toContain("危险命令已被钩子拦截");
});
