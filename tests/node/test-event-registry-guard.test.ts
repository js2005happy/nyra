// tests/node/test-event-registry-guard.test.ts — 第 26 批：已注册运行
// 事件发出点收尾守卫。
//
// 背景：第 3 批 20 个事件经第 8/11/12/13/14 批逐批接线，现 18 个有
// 真实发出点；第 4 批 13 个走审计账本（EvidenceStore），逐项核实均有
// 真实记录点。本守卫把结论钉死：EVENT_FIELDS 里每个注册事件，在
// src/（除 runs.ts 注册表本身）都必须有引用（发出点或审计记录点），
// 唯一例外是下面两个已知未发出、原因写明的事件。以后新登记事件若
// 没接发出点，本测试直接红；例外事件一旦接上发出点，也必须把例外
// 删掉（第二条断言会红，逼着同步更新）。
import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REGISTERED_EVENT_TYPES } from "../../src/runs.ts";

// 已知未发出（第 26 批复查结论，不造假）：
// - sentinel_grant_revoked：吊销入口与持久化 grant 存储的设计待用户
//   拍板，本批不碰（见 docs/phone-operation.md）。
// - hands_rung_used：decideHandsRung 在 src/ 无调用方——系统没有一处
//   在 API/抓取/浏览器/屏幕四档之间真选档，硬记 screen 档是造假
//   （见 docs/phone-skills.md Hands 一节的发出条件）。
const KNOWN_UNEMITTED = ["hands_rung_used", "sentinel_grant_revoked"];

let cachedText: string | null = null;
function srcText(): string {
  if (cachedText !== null) return cachedText;
  const root = join(import.meta.dir, "..", "..", "src");
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts") && path !== join(root, "runs.ts")) {
        out.push(readFileSync(path, "utf-8"));
      }
    }
  };
  walk(root);
  cachedText = out.join("\n");
  return cachedText;
}

test("每个已注册事件在 src 都有发出点引用（两个已知例外除外）", () => {
  const text = srcText();
  const orphans = REGISTERED_EVENT_TYPES.filter(
    (type) => !KNOWN_UNEMITTED.includes(type) && !text.includes(type),
  );
  expect(orphans).toEqual([]);
});

test("已知例外仍在注册表且仍无发出点（接上后须删例外）", () => {
  const text = srcText();
  for (const type of KNOWN_UNEMITTED) {
    expect(REGISTERED_EVENT_TYPES).toContain(type);
    expect(text.includes(type)).toBe(false);
  }
});

test("第 3 批 20 个与第 4 批 13 个事件都在注册表", () => {
  const batch3 = [
    "hub_device_registered", "hub_task_created", "hub_task_finished",
    "hub_approval_requested", "hub_approval_decided", "hub_lease_acquired",
    "hub_lease_released", "schedule_returned", "sentinel_taint_set",
    "sentinel_taint_blocked", "sentinel_grant_used", "sentinel_grant_revoked",
    "approval_bound", "approval_recheck_failed", "classifier_decided",
    "handover_done", "handover_timeout", "approval_card_decided",
    "phone_skill_saved", "hands_rung_used",
  ];
  const batch4 = [
    "proactivity_check", "proactivity_expect_added",
    "proactivity_expect_arrived", "proactivity_expect_asked",
    "device_online_triggered", "memory_tidy_proposed", "memory_tidy_applied",
    "memory_tidy_undone", "memory_recall_semantic", "dream_habits_found",
    "dream_todo_added", "dream_todo_due", "dream_todo_done",
  ];
  for (const type of [...batch3, ...batch4]) {
    expect(REGISTERED_EVENT_TYPES).toContain(type);
  }
});
