// tests/node/test-batch447-ci-remote-merge.test.ts — 第 447 批 CI 修复守卫。
// CI #1310/#1291（远程 852f3f81）：443 批 renameRetry 改造的 14 个
// src 文件漏推，远程仍是直 rename，443 清零守卫在远程扫出 16 项
// （含同批另 2 文件已推）；gateway 静态图因远程 chief 群组功能
// 文件更大超预算。本批把 14 文件纳入 diff 保证推送必带，并按
// 合并实测同步预算（batch75 守卫）。钉 14 文件清单防再漏。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const RENAMED = [
  "interventions", "invites", "kanban", "keystore", "knowledge",
  "mailInbox", "marketplace", "mcpAnswerBudget", "mediaIngest",
  "mediaScopes", "meeting", "memory", "migration", "modelHealth",
];

test("batch447: 漏推 14 文件均走 renameRetry 且无直 rename", () => {
  const src = join(import.meta.dir, "..", "..", "src");
  for (const name of RENAMED) {
    const s = readFileSync(join(src, `${name}.ts`), "utf-8");
    expect(s).toContain("renameRetry");
    expect(/\brenameSync\(|\brenameAsync\(|\bawait rename\(/.test(s)).toBe(false);
  }
});

test("batch447: gateway 预算上限覆盖合并实测 3705678B", () => {
  const t = readFileSync(
    join(import.meta.dir, "test-batch75-gateway-lazy.test.ts"), "utf-8",
  );
  const m = t.match(/expect\(bytes\)\.toBeLessThanOrEqual\((\d+) \* 1024\)/);
  expect(m).not.toBeNull();
  expect(Number(m![1]) * 1024).toBeGreaterThanOrEqual(3705678);
});
