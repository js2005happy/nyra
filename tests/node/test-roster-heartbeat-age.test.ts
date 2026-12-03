import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRoster, formatRosterDetailText, formatRosterText, getRosterDetail } from "../../src/roster.ts";
import { heartbeatSubagent, registerSubagentRun } from "../../src/resume.ts";

test("roster exposes heartbeat age without inventing a heartbeat", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-roster-heartbeat-"));
  try {
    registerSubagentRun(home, { runId: "run-without-beat" });
    registerSubagentRun(home, { runId: "run-with-beat" });
    heartbeatSubagent(home, "run-with-beat", "第 1 轮：正在检查源码");
    heartbeatSubagent(home, "run-with-beat", "第 2 轮：正在检查源码");
    const now = new Date(Date.now() + 5_000);
    const rows = buildRoster(home, { now });
    const missing = rows.find((row) => row.id === "run-without-beat");
    const active = rows.find((row) => row.id === "run-with-beat");

    expect(missing?.heartbeatAgeMs).toBeNull();
    expect(active?.heartbeatAgeMs).not.toBeNull();
    expect(active!.heartbeatAgeMs!).toBeGreaterThanOrEqual(4_000);
    expect(active!.heartbeatAgeMs!).toBeLessThanOrEqual(6_000);
    expect(active!.sameToolPatternStreak).toBe(2);
    expect(formatRosterText(rows)).toContain("相同工具序列连续 2 轮");
    const detail = getRosterDetail(home, "run-with-beat");
    expect(formatRosterDetailText(detail)).toContain("重复工具序列：连续 2 轮（仅工具名称匹配，不代表停滞）");
    heartbeatSubagent(home, "run-with-beat", "第 3 轮：读取文件");
    const changed = buildRoster(home, { now });
    expect(changed.find((row) => row.id === "run-with-beat")?.sameToolPatternStreak).toBe(1);
    expect(formatRosterText(rows)).toContain("心跳未记录");
    expect(formatRosterText(rows)).toContain("心跳");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
