// tests/node/test-batch66-origin-audit-caps.test.ts — 第 66 批子任务 D 守卫。
// 钉住三处漏口：
//   1. dream 扫盘与 `nyra memory extract` 两条抽取路径传 origin——
//      peer 会话（a2a- 前缀 / 消息标注 / 任务来源账本对运行记录）
//      整体不提炼，规则与模型两条都不进候选队列（第 52 批围栏补齐）；
//   2. governance 运行事件镜像写失败不再静默——auditWarn 当场可见，
//      运行不在任何目录时不误报；
//   3. checkAutoAllowed 判定本身出错 fail-closed——账本读失败返回
//      不允许 + 原因（不抛给 team/resume 调用方），配了上限且用量
//      账本有坏行同样不放行。
// 全部用临时 home，不调真模型、不联网。
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDreamMetabolism } from "../../src/dream.ts";
import { handleMemoryProposals } from "../../src/memoryProposalCli.ts";
import { addProposalDrafts, listMemoryProposals } from "../../src/memoryProposals.ts";
import { runModelExtraction } from "../../src/semanticFacts.ts";
import { markTaskOrigin, resolveSessionOrigin } from "../../src/taskOrigin.ts";
import { saveSession } from "../../src/memory.ts";
import { saveConfig } from "../../src/config.ts";
import { RunStore } from "../../src/runs.ts";
import { checkAutoAllowed, evaluateProactiveAction, setAgentMode } from "../../src/governance.ts";
import { setCap } from "../../src/costCaps.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function captureStderr<T>(fn: () => T): { result: T; stderr: string } {
  const original = process.stderr.write.bind(process.stderr);
  let buf = "";
  process.stderr.write = ((chunk: unknown) => { buf += String(chunk); return true; }) as typeof process.stderr.write;
  try {
    return { result: fn(), stderr: buf };
  } finally {
    process.stderr.write = original;
  }
}

async function captureStdout(fn: () => Promise<number>): Promise<{ code: number; stdout: string }> {
  const original = process.stdout.write.bind(process.stdout);
  let buf = "";
  process.stdout.write = ((chunk: unknown) => { buf += String(chunk); return true; }) as typeof process.stdout.write;
  try {
    return { code: await fn(), stdout: buf };
  } finally {
    process.stdout.write = original;
  }
}

test("Batch66D.test_resolve_session_origin_three_sources", () => {
  const home = tmpHome("nyra-b66-origin-");
  try {
    // a2a- 前缀与消息标注不读盘即可判 peer。
    expect(resolveSessionOrigin(home, "a2a-tok-ctx", [])).toBe("peer");
    expect(resolveSessionOrigin(home, "sess-1", [
      { role: "user", content: "请记住，我喜欢浅色主题。", origin: "peer" },
    ])).toBe("peer");
    // 无证据按 local（老会话口径）。
    expect(resolveSessionOrigin(home, "sess-2", [
      { role: "user", content: "请记住，我喜欢深色主题。" },
    ])).toBe("local");
    // 任务来源账本对运行记录：run 的 session_id 对上且记 peer。
    const store = new RunStore(join(home, "tasks"));
    const state = store.create("对端派的任务", "sess-task-peer", home, "readonly", 1, "running");
    markTaskOrigin(home, state.run_id, "peer");
    expect(resolveSessionOrigin(home, "sess-task-peer", [
      { role: "user", content: "请记住，我的提示词是蓝色。" },
    ])).toBe("peer");
    const localState = store.create("本机任务", "sess-task-local", home, "readonly", 1, "running");
    markTaskOrigin(home, localState.run_id, "local");
    expect(resolveSessionOrigin(home, "sess-task-local", [])).toBe("local");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66D.test_dream_skips_peer_sessions_rule_and_model", async () => {
  const home = tmpHome("nyra-b66-dream-");
  try {
    saveSession("sess-local-1", [
      { role: "user", content: "请记住，我喜欢用深色主题。" },
      { role: "user", content: "我每周三下午没课，固定去图书馆自习。" },
      { role: "assistant", content: "好的。" },
    ], home);
    saveSession("sess-peer-marked", [
      { role: "user", content: "请记住，我喜欢用浅色主题。", origin: "peer" },
    ], home);
    saveSession("sess-task-peer", [
      { role: "user", content: "请记住，我的提示词是蓝色。" },
    ], home);
    saveSession("a2a-tok-ctx", [
      { role: "user", content: "请记住，我的提示词是绿色。" },
    ], home);
    const store = new RunStore(join(home, "tasks"));
    const state = store.create("对端派的任务", "sess-task-peer", home, "readonly", 1, "running");
    markTaskOrigin(home, state.run_id, "peer");

    saveConfig(home, { semantic_facts: { enabled: true, max_per_session: 5 } });
    let calls = 0;
    const factRunner = async () => {
      calls += 1;
      return {
        text: JSON.stringify({ facts: [{ subject: "自习", content: "我每周三下午没课", category: "about_you", evidenceQuote: "我每周三下午没课", validUntil: null }] }),
        usage: null,
      };
    };
    const result = await runDreamMetabolism(home, { factRunner });
    // 模型只为本机会话调一次；peer 三个会话规则与模型都不提炼。
    expect(calls).toBe(1);
    expect(result.counts.facts_added).toBe(1);
    const pending = listMemoryProposals(home, { status: "pending" });
    expect(pending.length).toBeGreaterThanOrEqual(1);
    expect(pending.every((p) => p.sourceSession === "sess-local-1")).toBe(true);
    const contents = pending.map((p) => p.content).join("\n");
    expect(contents).not.toContain("浅色");
    expect(contents).not.toContain("蓝色");
    expect(contents).not.toContain("绿色");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66D.test_memory_extract_cli_peer_session_not_extracted", async () => {
  const home = tmpHome("nyra-b66-cli-");
  try {
    saveSession("a2a-tok-ctx", [
      { role: "user", content: "请记住，我的提示词是绿色。" },
    ], home);
    const peer = await captureStdout(() => handleMemoryProposals(["extract", "a2a-tok-ctx", "--model"], home));
    expect(peer.code).toBe(0);
    expect(peer.stdout).toContain("对端来源");
    expect(listMemoryProposals(home, { status: "pending" })).toHaveLength(0);

    // 本机会话照常提炼（对照组，证明围栏没误伤）。
    saveSession("sess-local-1", [
      { role: "user", content: "请记住，我喜欢用深色主题。" },
    ], home);
    const local = await captureStdout(() => handleMemoryProposals(["extract", "sess-local-1"], home));
    expect(local.code).toBe(0);
    expect(listMemoryProposals(home, { status: "pending" }).length).toBeGreaterThanOrEqual(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66D.test_model_extraction_origin_and_turn_filters", async () => {
  const home = tmpHome("nyra-b66-model-");
  try {
    let calls = 0;
    const runner = async () => { calls += 1; return { text: "{\"facts\":[]}", usage: null }; };
    const peer = await runModelExtraction(home, "sess-1", {
      origin: "peer",
      messages: [{ role: "user", content: "请记住，我喜欢用浅色主题。" }],
      modelRunner: runner,
    });
    expect(peer.skippedReason).toBe("peer-origin");
    expect(peer.drafts).toHaveLength(0);
    expect(calls).toBe(0);

    // 没传 origin 时逐回合过滤兜底：摘要/重读备注与 peer 标注回合
    // 都不进模型输入，只剩这些时直接 no-user-turns、不调模型。
    const filtered = await runModelExtraction(home, "sess-2", {
      messages: [
        { role: "user", content: "[此前会话摘要] 用户说记住，他喜欢浅色主题。" },
        { role: "user", content: "[压缩后重读备注] 记住，他喜欢浅色主题。" },
        { role: "user", content: "请记住，我喜欢用浅色主题。", origin: "peer" },
      ],
      modelRunner: runner,
    });
    expect(filtered.skippedReason).toBe("no-user-turns");
    expect(calls).toBe(0);

    // 入队门同样拦 peer 草稿。
    const queued = addProposalDrafts(home, "sess-1", [{
      category: "about_you", subject: "主题", content: "我喜欢用浅色主题",
      evidenceQuotes: ["我喜欢用浅色主题"], evidenceSource: "请记住，我喜欢用浅色主题。",
    }], { origin: "peer" });
    expect(queued.added).toBe(0);
    expect(listMemoryProposals(home, { status: "pending" })).toHaveLength(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66D.test_governance_mirror_failure_warns", () => {
  const home = tmpHome("nyra-b66-mirror-");
  try {
    const store = new RunStore(join(home, "tasks"));
    const state = store.create("只读任务", "sess-1", home, "auto", 5, "running");
    // 运行在 tasks 目录里，但事件文件被占成目录——镜像必写失败。
    const eventsPath = join(home, "tasks", state.run_id, "events.jsonl");
    rmSync(eventsPath, { force: true });
    mkdirSync(eventsPath);
    const { stderr } = captureStderr(() => setAgentMode(home, "nyra", "auto", "cli", { runId: state.run_id }));
    expect(stderr).toContain("审计写入失败（运行事件镜像");
    // 正事不受影响：模式照常切过去。
    expect(checkAutoAllowed(home, "nyra").allowed).toBe(true);

    // 运行不在任何目录（无运行上下文）不误报镜像失败。
    const missing = captureStderr(() =>
      setAgentMode(home, "other", "auto", "cli", { runId: "20260101-000000-abcdef" }));
    expect(missing.stderr).not.toContain("运行事件镜像");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66D.test_check_auto_allowed_ledger_failure_fail_closed", () => {
  // 用量账本读失败（路径被占成目录）：返回不允许 + 原因，不抛错。
  const homeUsage = tmpHome("nyra-b66-cap-usage-");
  try {
    mkdirSync(join(homeUsage, "usage_daily.jsonl"));
    const denied = checkAutoAllowed(homeUsage, "nyra");
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("判定失败");
    expect(denied.reason).toContain("不接单");
    // 调用方形态不变：would-accept 评估直接 would-deny，不抛。
    const verdict = evaluateProactiveAction(homeUsage, "nyra", { kind: "resume_subagent", target: "run-1" });
    expect(verdict.decision).toBe("would-deny");
  } finally {
    rmSync(homeUsage, { recursive: true, force: true });
  }

  // MCP 花费账本读失败同口径。
  const homeMcp = tmpHome("nyra-b66-cap-mcp-");
  try {
    mkdirSync(join(homeMcp, "mcp_spend.jsonl"));
    const denied = checkAutoAllowed(homeMcp, "nyra");
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("判定失败");
  } finally {
    rmSync(homeMcp, { recursive: true, force: true });
  }
});

test("Batch66D.test_check_auto_allowed_bad_lines_with_cap_fail_closed", () => {
  const home = tmpHome("nyra-b66-cap-badline-");
  try {
    writeFileSync(join(home, "usage_daily.jsonl"), "坏行一行\n");
    // 没配上限：坏行只影响记账展示，不拦接单（第 44 批同口径）。
    expect(checkAutoAllowed(home, "nyra").allowed).toBe(true);
    // 配了每日上限：当日花费只是下界，无法证明未触顶，不放行。
    setCap(home, "agent:nyra", { dayUsd: 0.5, reason: "测试" });
    const denied = checkAutoAllowed(home, "nyra");
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("判定失败");
    expect(denied.reason).toContain("损坏");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
