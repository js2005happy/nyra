// tests/node/test-tools.test.ts — 对应 tests/test_apply_patch.py（17 唯一）+
// test_shell_stream.py（3 唯一）+ tests/test_tools.py 行为 + 审批语义专项。
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TOOL_SCHEMAS, POPPY_TOOL_SCHEMA, POPPY_IDENTITY_SCHEMA, POPPY_PERMISSION_SCHEMA,
  MUTATING_TOOLS, SESSION_FILE_TOOLS, SESSION_GRANT_TOOLS,
  ToolError, ApprovalRequired, MAX_OUTPUT_CHARS, STREAM_LINES_MAX, truncate,
  newToolContext, checkApproval, checkShellDenied,
  applyUnifiedPatch, PatchError, unifiedPreview,
  executeTool, type ToolContext,
} from "../../src/tools.ts";

const TOOL_NAMES = ["read_file", "write_file", "edit_file", "apply_patch", "list_dir", "shell",
  "web_fetch", "web_search", "github_repo_read", "github_search", "feed_read", "browser_navigate", "browser_click", "browser_screenshot", "browser_type", "browser_tabs",
  "computer_screenshot", "computer_click", "computer_type", "computer_key", "computer_windows", "computer_list_apps", "computer_get_status", "computer_scroll", "computer_select_window", "computer_run_task", "computer_emergency_stop", "describe_image", "export_office", "media_ingest",
  "multi_model_research", "memory_append", "memory_search", "knowledge_search", "session_search", "editor_context", "usage", "render_component", "memory_forget", "gmail_search", "gmail_read", "gmail_send", "shopify_products", "shopify_orders", "shopify_inventory", "slack_channels", "slack_history", "slack_send", "save_skill", "read_skill", "delegate", "delegate_parallel", "plan",
  "grep_search", "git_status", "http_post", "lsp_diagnostics", "lsp_symbols",
  "group_session_create", "group_session_send", "group_session_assign", "group_session_discover",
  "skill_market_install", "notes_search", "notes_read", "notes_write"];

function fullCtx(workdir: string, extra: Partial<ToolContext> = {}): ToolContext {
  return newToolContext({ workdir, mode: "full", interactive: false, ...extra });
}

test("ToolsTest.test_schema_names_match_python_24_plus_read_skill", () => {
  const names = TOOL_SCHEMAS.map((s) => (s.function as Record<string, unknown>).name as string);
  expect(names).toEqual(TOOL_NAMES);
  expect(TOOL_SCHEMAS.length).toBe(66); // 缺口 1 + 缺口 2：新增 memory_search / memory_forget / memory_delete；工具检索批：memory_delete 与 memory_forget 同义，合并后只留 memory_forget（memory_delete 仍是分派别名，不计入 54）；缺口 3a：新增 delegate_parallel；缺口 6：新增 gmail_search / gmail_read / gmail_send；缺口 24：新增 lsp_diagnostics / lsp_symbols；缺口 16：新增 describe_image；缺口 23：新增 export_office；候选提案 4：新增 media_ingest；缺口 33：新增 knowledge_search；G-P1-14：新增 session_search；G-P0-3：新增 editor_context；缺口 44 深化：新增 shopify_products / shopify_orders / shopify_inventory / slack_channels / slack_history / slack_send；M1：新增 usage；O7：新增 render_component；Bot 群聊会话：新增 group_session_create / group_session_send / group_session_assign；Cue A 批 5.2：新增 github_repo_read / github_search；Cue A 批 5.3：新增 feed_read；群内发现批：新增 group_session_discover；computer-use 批：新增 computer_list_apps / computer_get_status / computer_scroll / computer_select_window / computer_run_task / computer_emergency_stop；ChatClaw 序列第 3 件：新增 skill_market_install / notes_search / notes_read / notes_write；浏览器 use 批：新增 browser_type / browser_tabs。
  const poppy = [POPPY_TOOL_SCHEMA, POPPY_IDENTITY_SCHEMA, POPPY_PERMISSION_SCHEMA]
    .map((s) => (s.function as Record<string, unknown>).name as string);
  expect(poppy).toEqual(["poppy_discover", "poppy_identity_check", "poppy_permission_check"]);
});

test("ToolsTest.test_mutating_tools_set", () => {
  // delegate 不进 MUTATING_TOOLS（与 multi_model_research 同例：只花模型调用，
  // 不写文件不跑命令，Python 版 tools.py:1411 注释）。
  for (const name of ["write_file", "edit_file", "apply_patch", "shell", "memory_append", "save_skill", "plan", "mcp", "memory_forget", "memory_delete", "gmail_send", "slack_send"]) {
    expect(MUTATING_TOOLS.has(name)).toBe(true);
  }
  for (const name of ["read_file", "list_dir", "grep_search", "git_status", "web_fetch", "web_search", "read_skill", "memory_search", "knowledge_search", "gmail_search", "gmail_read", "shopify_products", "shopify_orders", "shopify_inventory", "slack_channels", "slack_history"]) {
    expect(MUTATING_TOOLS.has(name)).toBe(false);
  }
  expect(MUTATING_TOOLS.has("delegate")).toBe(false);
  expect(MUTATING_TOOLS.has("multi_model_research")).toBe(false);
  expect(SESSION_FILE_TOOLS.has("write_file")).toBe(true);
  expect(SESSION_GRANT_TOOLS.has("shell")).toBe(true);
});

test("ToolsTest.test_approval_required_shape", () => {
  const err = new ApprovalRequired("write_file", "写 a.txt");
  expect(err.tool).toBe("write_file");
  expect(err.summary).toBe("写 a.txt");
  expect(err.message).toBe("等待审批：write_file");
});

test("ToolsTest.test_readonly_rejects_mutating", async () => {
  const ctx = newToolContext({ workdir: tmpdir(), mode: "readonly", interactive: false });
  await expect(checkApproval(ctx, "write_file", "写文件")).rejects.toThrow(ToolError);
  await checkApproval(ctx, "read_file", "读文件");
});

test("ToolsTest.test_auto_noninteractive_rejects", async () => {
  const ctx = newToolContext({ workdir: tmpdir(), mode: "auto", interactive: false });
  await expect(checkApproval(ctx, "write_file", "写文件")).rejects.toThrow(ToolError);
});

test("ToolsTest.test_auto_approve_fn_yes_and_no", async () => {
  const yesCtx = newToolContext({ workdir: tmpdir(), mode: "auto", interactive: true, approveFn: async () => true });
  await checkApproval(yesCtx, "write_file", "写文件");
  const noCtx = newToolContext({ workdir: tmpdir(), mode: "auto", interactive: true, approveFn: async () => false });
  await expect(checkApproval(noCtx, "write_file", "写文件")).rejects.toThrow(ToolError);
});

test("ToolsTest.test_full_mode_passes_without_prompt", async () => {
  const ctx = newToolContext({ workdir: tmpdir(), mode: "full", interactive: false });
  await checkApproval(ctx, "write_file", "写文件");
  await checkApproval(ctx, "shell", "跑命令");
});

test("ToolsTest.test_shell_denylist", () => {
  expect(checkShellDenied("rm -rf /")).not.toBeNull();
  expect(checkShellDenied("rm -rf ~")).not.toBeNull();
  expect(checkShellDenied("rm -rf $HOME")).not.toBeNull();
  expect(checkShellDenied("rm -rf /*")).not.toBeNull();
  expect(checkShellDenied("sudo rm -rf /tmp/x")).not.toBeNull();
  expect(checkShellDenied("mkfs.ext4 /dev/sda1")).not.toBeNull();
  expect(checkShellDenied("dd if=/dev/zero of=/dev/sda")).not.toBeNull();
  expect(checkShellDenied("shutdown -h now")).not.toBeNull();
  expect(checkShellDenied("reboot")).not.toBeNull();
  expect(checkShellDenied(":(){ :|:& };:")).not.toBeNull();
  expect(checkShellDenied("echo hi > /dev/sda")).not.toBeNull();
  expect(checkShellDenied("chmod -R 777 /")).not.toBeNull();
  expect(checkShellDenied("chown -R root:root /")).not.toBeNull();
  expect(checkShellDenied("rm -rf /tmp/my-project")).toBeNull();
  expect(checkShellDenied("echo hello")).toBeNull();
  expect(checkShellDenied("ls -la")).toBeNull();
});

test("ToolsTest.test_read_write_edit_files", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  expect(await executeTool("write_file", { path: "a.txt", content: "hello\n" }, ctx)).toContain("已写入");
  expect(await executeTool("read_file", { path: "a.txt" }, ctx)).toContain("hello");
  expect(await executeTool("edit_file", { path: "a.txt", old_text: "hello", new_text: "world" }, ctx)).toContain("已编辑 a.txt");
  expect(readFileSync(join(wd, "a.txt"), "utf-8")).toBe("world\n");
});

test("ToolsTest.test_read_missing_file_errors", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  const out = await executeTool("read_file", { path: "nope.txt" }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
});

test("ToolsTest.test_edit_requires_unique_old_text", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  writeFileSync(join(wd, "a.txt"), "dup\ndup\n");
  const ctx = fullCtx(wd);
  const out = await executeTool("edit_file", { path: "a.txt", old_text: "dup", new_text: "x" }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
  const out2 = await executeTool("edit_file", { path: "a.txt", old_text: "absent", new_text: "x" }, ctx);
  expect(out2.startsWith("错误：")).toBe(true);
});

test("ToolsTest.test_write_outside_workdir_refused", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  const out = await executeTool("write_file", { path: "../escape.txt", content: "x" }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
});

test("ToolsTest.test_list_dir", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  writeFileSync(join(wd, "a.txt"), "x");
  mkdirSync(join(wd, "sub"));
  const ctx = fullCtx(wd);
  const out = await executeTool("list_dir", { path: "." }, ctx);
  expect(out).toContain("a.txt");
  expect(out).toContain("sub");
});

test("ToolsTest.test_apply_patch_valid", () => {
  const original = "line1\nline2\nline3\n";
  const patch = "--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@\n line1\n-line2\n+line2-new\n line3\n";
  expect(applyUnifiedPatch(original, patch, "f.txt")).toBe("line1\nline2-new\nline3\n");
});

test("ToolsTest.test_apply_patch_context_mismatch", () => {
  const original = "line1\nlineX\nline3\n";
  const patch = "--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@\n line1\n-line2\n+line2-new\n line3\n";
  expect(() => applyUnifiedPatch(original, patch, "f.txt")).toThrow(PatchError);
});

test("ToolsTest.test_apply_patch_rejects_multi_file", () => {
  const original = "a\n";
  const patch = "--- a/f.txt\n+++ b/f.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n--- a/g.txt\n+++ b/g.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n";
  expect(() => applyUnifiedPatch(original, patch, "f.txt")).toThrow(PatchError);
});

test("ToolsTest.test_apply_patch_rejects_new_file_and_delete", () => {
  expect(() => applyUnifiedPatch("", "--- /dev/null\n+++ b/f.txt\n@@ -0,0 +1,1 @@\n+x\n", "f.txt")).toThrow(PatchError);
  expect(() => applyUnifiedPatch("x\n", "--- a/f.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-x\n", "f.txt")).toThrow(PatchError);
});

test("ToolsTest.test_apply_patch_rejects_crlf", () => {
  const original = "a\r\nb\r\n";
  const patch = "--- a/f.txt\r\n+++ b/f.txt\r\n@@ -1,2 +1,2 @@\r\n a\r\n-b\r\n+c\r\n";
  expect(() => applyUnifiedPatch(original, patch, "f.txt")).toThrow(PatchError);
});

test("ToolsTest.test_unified_preview", () => {
  const preview = unifiedPreview("f.txt", Buffer.from("old\n"), Buffer.from("new\n"));
  expect(preview).toContain("f.txt");
  expect(preview).toContain("-old");
  expect(preview).toContain("+new");
});

test("ToolsTest.test_shell_echo", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  const out = await executeTool("shell", { command: "echo hello-shell", timeout: 10 }, ctx);
  expect(out).toContain("hello-shell");
});

test("ToolsTest.test_shell_denied_command_not_run", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  const out = await executeTool("shell", { command: "rm -rf /", timeout: 10 }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
  expect(out).toContain("禁止");
});

test("ToolsTest.test_shell_timeout_returns_error_text", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  // Windows 没有 sleep：ping -n 6 约 5 秒，超过 1 秒超时；timeout.exe 在
  // stdin 重定向时会立即返回，造不出超时。
  const slow = process.platform === "win32" ? "ping -n 6 127.0.0.1 >nul" : "sleep 5";
  const out = await executeTool("shell", { command: slow, timeout: 1 }, ctx);
  expect(out).toContain("超时");
});

test("ToolsTest.test_shell_streaming_lines_capped", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const events: string[] = [];
  const ctx = fullCtx(wd, {
    streamToolOutput: true,
    onEvent: (kind) => { events.push(kind); },
  });
  // Windows 没有 seq：cmd 的 for /L 循环同样输出 1..250。
  const seq = process.platform === "win32" ? "for /L %i in (1,1,250) do echo %i" : "seq 1 250";
  const out = await executeTool("shell", { command: seq, timeout: 10 }, ctx);
  expect(out).toContain("250");
  expect(events).toContain("tool_stream");
});

test("ToolsTest.test_grep_search", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  writeFileSync(join(wd, "a.txt"), "hello world\nsecond line\n");
  writeFileSync(join(wd, "b.txt"), "nothing here\n");
  const ctx = fullCtx(wd);
  const out = await executeTool("grep_search", { pattern: "hello", path: "." }, ctx);
  expect(out).toContain("a.txt");
  expect(out).not.toContain("b.txt");
});

test("ToolsTest.test_git_status_outside_repo", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  const out = await executeTool("git_status", { path: "." }, ctx);
  expect(typeof out).toBe("string");
  expect(out.length).toBeGreaterThan(0);
});

test("ToolsTest.test_unknown_tool_returns_error_string", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  expect(await executeTool("no_such_tool", {}, ctx)).toBe("错误：未知工具 no_such_tool");
});

test("ToolsTest.test_bridge_tool_without_bridge_errors", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  // 不自动启动真浏览器：没浏览器可连就快速报「错误：」；否则 CI 上装了 Chrome 的机器
  // 会真启动并导航成功，断言就失败。
  const prevNoAutolaunch = process.env.NYRA_BROWSER_NO_AUTOLAUNCH;
  process.env.NYRA_BROWSER_NO_AUTOLAUNCH = "1";
  let out: string;
  try {
    out = await executeTool("browser_navigate", { url: "https://example.com" }, ctx);
  } finally {
    if (prevNoAutolaunch === undefined) delete process.env.NYRA_BROWSER_NO_AUTOLAUNCH;
    else process.env.NYRA_BROWSER_NO_AUTOLAUNCH = prevNoAutolaunch;
  }
  expect(out.startsWith("错误：")).toBe(true);
});

test("ToolsTest.test_truncate_caps_output", () => {
  expect(truncate("x".repeat(MAX_OUTPUT_CHARS + 100)).length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS + 100);
  expect(truncate("short")).toBe("short");
  expect(STREAM_LINES_MAX).toBe(200);
});

test("ToolsTest.test_memory_append_and_save_skill", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const home = mkdtempSync(join(tmpdir(), "nyra-tools-home-"));
  const ctx = fullCtx(wd);
  ctx.memoryPath = join(home, "MEMORY.md");
  // 第 52 批 A 区：memory_append 在 full 模式下仍问人，给批准回调。
  ctx.approveFn = async () => true;
  // Kooyu 记忆证据门：写记忆须附当前用户消息的逐字原话作依据。
  ctx.currentUserText = "请记住，我用的是铜陵职业技术学院的邮箱";
  const out = await executeTool("memory_append", { text: "用户邮箱是铜陵职业技术学院的邮箱", evidenceQuotes: ["铜陵职业技术学院的邮箱"] }, ctx);
  expect(out).not.toContain("错误：");
  expect(existsSync(join(home, "MEMORY.md"))).toBe(true);
  expect(readFileSync(join(home, "MEMORY.md"), "utf-8")).toContain("用户邮箱是铜陵职业技术学院的邮箱");
});

test("ToolsTest.test_memory_append_gate_rejects_without_evidence", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const home = mkdtempSync(join(tmpdir(), "nyra-tools-home-"));
  const ctx = fullCtx(wd);
  ctx.memoryPath = join(home, "MEMORY.md");
  ctx.home = home;
  ctx.currentUserText = "请记住，我用的是铜陵职业技术学院的邮箱";
  // 缺依据：直接拒绝，什么都不写。
  const noEvidence = await executeTool("memory_append", { text: "用户邮箱是铜陵职业技术学院的邮箱" }, ctx);
  expect(noEvidence.startsWith("错误：")).toBe(true);
  expect(existsSync(join(home, "MEMORY.md"))).toBe(false);
  // 引用不是逐字原话（转述）：同样拒绝。
  const paraphrase = await executeTool("memory_append", { text: "用户邮箱是铜陵职业技术学院的邮箱", evidenceQuotes: ["用户的邮箱是学校的"] }, ctx);
  expect(paraphrase.startsWith("错误：")).toBe(true);
  expect(existsSync(join(home, "MEMORY.md"))).toBe(false);
  // 子 agent 不能写全局记忆。
  ctx.delegateDepth = 1;
  const subagent = await executeTool("memory_append", { text: "用户邮箱是铜陵职业技术学院的邮箱", evidenceQuotes: ["铜陵职业技术学院的邮箱"] }, ctx);
  expect(subagent.startsWith("错误：")).toBe(true);
  expect(existsSync(join(home, "MEMORY.md"))).toBe(false);
  // 拒绝都记进拒绝账本（不静默跳过）。
  const { listGateRejections } = await import("../../src/memoryGate.ts");
  expect(listGateRejections(home, 10).length).toBe(3);
});

test("ToolsTest.test_http_post_to_closed_port_errors", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  const out = await executeTool("http_post", { url: "http://127.0.0.1:1/hook", body: "{}" }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
});

// ---- 第 4 阶段：浏览器 / 电脑 / Poppy 原生接线（注入假后端，不启动真实 Chrome/桌面/网络） ----

function fakeBrowser(overrides: Record<string, unknown> = {}) {
  return {
    navigate: async (_url: string) => "ok",
    click: async (_selector: string) => "ok",
    screenshot: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    title: async () => "测试页",
    currentUrl: async () => "https://example.com/",
    visibleText: async (_limit?: number) => "可见文本内容",
    close: () => {},
    ...overrides,
  } as unknown as ToolContext["browser"];
}

function fakeComputer(overrides: Record<string, unknown> = {}) {
  return {
    backend: "x11",
    screenshot: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    click: async (_x: number, _y: number, _button?: string) => {},
    typeText: async (_text: string) => {},
    press: async (_key: string) => {},
    windows: async () => [
      { id: "1", title: "编辑器", x: 0, y: 0, width: 800, height: 600 },
      { id: "2", title: "终端" },
    ],
    ...overrides,
  } as unknown as ToolContext["computer"];
}

test("ToolsTest.test_browser_navigate_native_fake", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd, { browser: fakeBrowser() });
  const out = await executeTool("browser_navigate", { url: "https://example.com/" }, ctx);
  expect(out).toContain("页面：https://example.com/");
  expect(out).toContain("标题：测试页");
  expect(out).toContain("可见文本内容");
});

test("ToolsTest.test_browser_click_and_screenshot_native_fake", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd, { browser: fakeBrowser() });
  const clicked = await executeTool("browser_click", { selector: "#btn" }, ctx);
  // 第 52 批 A 区：浏览器快照结果中央围栏，回执在框内。
  expect(clicked).toContain("[untrusted-content");
  expect(clicked).toContain("已点击：#btn");
  const shot = await executeTool("browser_screenshot", {}, ctx);
  expect(shot).toContain("已截图并保存：");
  const match = /已截图并保存：(.+?)（PNG，/.exec(shot);
  expect(match).not.toBeNull();
  expect(existsSync(match![1])).toBe(true);
});

test("ToolsTest.test_computer_tools_native_fake", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd, { computer: fakeComputer() });
  expect(await executeTool("computer_click", { x: 10, y: 20 }, ctx)).toBe("已点击（10, 20，left键）");
  expect(await executeTool("computer_type", { text: "abc" }, ctx)).toBe("已输入 3 个字符");
  expect(await executeTool("computer_key", { key: "Enter" }, ctx)).toBe("已按键：Enter");
  const wins = await executeTool("computer_windows", {}, ctx);
  expect(wins).toContain("可见窗口（共 2 个）");
  expect(wins).toContain("[1] 编辑器");
  expect(wins).toContain("位置 (0, 0)，大小 800x600");
  expect(wins).toContain("[2] 终端");
  const shot = await executeTool("computer_screenshot", {}, ctx);
  expect(shot).toContain("已截屏并保存：");
  expect(shot).toContain("模型暂不能直接看图");
  const match = /已截屏并保存：(.+?)（PNG，/.exec(shot);
  expect(match).not.toBeNull();
  expect(existsSync(match![1])).toBe(true);
});

test("ToolsTest.test_poppy_disabled_and_bad_site_errors", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const off = fullCtx(wd, { poppyEnabled: false });
  expect(await executeTool("poppy_discover", { site: "https://example.com" }, off))
    .toBe("错误：Poppy 发现未启用，需要显式设置 --poppy");
  const on = fullCtx(wd, { poppyEnabled: true });
  const bad = await executeTool("poppy_discover", { site: "https://invalid.invalid" }, on);
  expect(bad.startsWith("错误：")).toBe(true);
});

test("ToolsTest.test_creator_mode_asks_like_auto", async () => {
  const ctx = newToolContext({ workdir: tmpdir(), mode: "creator", interactive: false });
  await expect(checkApproval(ctx, "write_file", "写文件")).rejects.toThrow(ToolError);
  await checkApproval(ctx, "read_file", "读文件");
  const yesCtx = newToolContext({ workdir: tmpdir(), mode: "creator", interactive: true, approveFn: async () => true });
  await checkApproval(yesCtx, "write_file", "写文件");
  const noCtx = newToolContext({ workdir: tmpdir(), mode: "creator", interactive: true, approveFn: async () => false });
  await expect(checkApproval(noCtx, "write_file", "写文件")).rejects.toThrow(ToolError);
});

// -- 0.4.1 审查 12 项：第 5 项（SSRF 工具层拦截）、第 6 项（只读工具目录限制）、第 9 项（shell 黑名单加固） --
test("Tools041Test.test_web_fetch_and_http_post_block_private_urls", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  // 内网/保留地址在发请求前就拦住，不会真的连过去。
  const out = await executeTool("web_fetch", { url: "http://169.254.169.254/latest/meta-data/" }, ctx);
  expect(out).toContain("已拦截云元数据");
  const out2 = await executeTool("http_post", { url: "http://10.0.0.5/hook", body: "{}" }, ctx);
  expect(out2).toContain("已拦截内网");
});

test("ToolsTest.test_github_tools_validate_input_offline", async () => {
  // 只测不联网就能判定的入参校验；真接口验收走探针（见 docs/github-tools.md）。
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const ctx = fullCtx(wd);
  expect(await executeTool("github_repo_read", { repo: "not-a-repo" }, ctx)).toContain("repo 格式不对");
  expect(await executeTool("github_repo_read", { repo: "owner/" }, ctx)).toContain("repo 格式不对");
  expect(await executeTool("github_repo_read", { repo: "  " }, ctx)).toContain("repo 格式不对");
  expect(await executeTool("github_search", { query: "  " }, ctx)).toContain("query 不能为空");
});

test("ToolsTest.test_feed_read_builtin_list_and_add_remove_offline", async () => {
  // 只测不联网就能判定的部分；真接口拉取走探针（见 docs/feeds.md）。
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const home = mkdtempSync(join(tmpdir(), "nyra-home-"));
  const noHomeCtx = fullCtx(wd);
  const list = await executeTool("feed_read", { action: "list" }, noHomeCtx);
  expect(list).toContain("GitHub Blog");
  expect(list).toContain("Hacker News");
  expect(list).toContain("Nyra Releases");
  const ctx = fullCtx(wd, { home });
  expect(await executeTool("feed_read", { action: "add", name: "Test Feed", url: "https://example.com/rss" }, ctx)).toContain("已订阅");
  expect(await executeTool("feed_read", { action: "add", name: "Test Feed", url: "https://example.com/rss" }, ctx)).toContain("已经订阅过了");
  expect(await executeTool("feed_read", { action: "list" }, ctx)).toContain("Test Feed");
  expect(await executeTool("feed_read", { action: "add", name: "Bad", url: "ftp://example.com/rss" }, ctx)).toContain("只支持 http(s)");
  expect(await executeTool("feed_read", { action: "remove", feed: "不存在的源" }, ctx)).toContain("没有这个订阅");
  expect(await executeTool("feed_read", { action: "remove", feed: "Test Feed" }, ctx)).toContain("已取消订阅");
  expect(await executeTool("feed_read", { action: "bogus" }, ctx)).toContain("action 只能是");
  // 内网地址在发请求前就拦住，不会真的连过去。
  await executeTool("feed_read", { action: "add", name: "Inner", url: "http://10.0.0.5/rss" }, ctx);
  expect(await executeTool("feed_read", { action: "read", feed: "Inner" }, ctx)).toContain("已拦截内网");
});

test("Tools041Test.test_read_tools_confined_to_workdir", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-tools-"));
  const outside = mkdtempSync(join(tmpdir(), "nyra-tools-outside-"));
  writeFileSync(join(outside, "secret.txt"), "top-secret\n");
  writeFileSync(join(wd, "a.txt"), "hello\n");
  const ctx = fullCtx(wd);
  expect(await executeTool("read_file", { path: "a.txt" }, ctx)).toContain("hello");
  // 工作目录外：读文件、列目录、搜索、git 状态都拒绝，并给清楚提示。
  const blocked: Array<[string, Record<string, unknown>]> = [
    ["read_file", { path: join(outside, "secret.txt") }],
    ["read_file", { path: "../escape.txt" }],
    ["list_dir", { path: outside }],
    ["grep_search", { pattern: "secret", path: outside }],
    ["git_status", { path: outside }],
  ];
  for (const [name, args] of blocked) {
    const out = await executeTool(name, args, ctx);
    expect(out).toContain("只读工具只能访问工作目录内的路径");
  }
  // 显式放开后能读（用户自己负责）。
  const saved = process.env.NYRA_ALLOW_READ_OUTSIDE_WORKDIR;
  process.env.NYRA_ALLOW_READ_OUTSIDE_WORKDIR = "1";
  try {
    expect(await executeTool("read_file", { path: join(outside, "secret.txt") }, ctx)).toContain("top-secret");
  } finally {
    if (saved === undefined) delete process.env.NYRA_ALLOW_READ_OUTSIDE_WORKDIR;
    else process.env.NYRA_ALLOW_READ_OUTSIDE_WORKDIR = saved;
  }
});

test("Tools041Test.test_shell_denylist_stronger", () => {
  for (const cmd of [
    "rm -r -f /",
    "rm -rfv /",
    "rm --recursive --force /",
    "rm -rf $HOME/",
    "rm -rf ~/x",
    "rm -rf /*",
    "rm -rf .",
    "rm -rf ..",
    "rm -rf /; echo done",
    "of=/dev/sda dd if=/dev/zero",
    "chmod 777 -R /",
    "chmod -R 777 /",
  ]) {
    expect(checkShellDenied(cmd)).not.toBeNull();
  }
  for (const cmd of [
    "rm -rf /tmp/my-project",
    "rm -r /tmp/x",
    "rm -f /tmp/x",
    "rm -rf ./build",
    "rm -rf /tmp/x; ls",
    "chmod 755 /tmp/x",
    "chmod -R 755 /tmp/x",
    "dd if=/dev/zero of=/tmp/out.img bs=1M count=1",
  ]) {
    expect(checkShellDenied(cmd)).toBeNull();
  }
});
