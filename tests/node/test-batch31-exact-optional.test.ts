// tests/node/test-batch31-exact-optional.test.ts — 第 31 批：exactOptionalPropertyTypes 开启。
//
// 背景：第 30 批评估该严格项试开 462 处。本批逐处处理后 tsconfig 开启：
// 输入/注入型可选属性放宽 `| undefined`（转发可选值是既有口径，运行时
// 不变）；清除语义改 delete 删键；协议/外部类型改条件展开，缺省时键
// 真不存在（JSON 序列化与此前丢 undefined 键一致）。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEditorMessage } from "../../src/editorBridge.ts";

const root = join(import.meta.dir, "..", "..");

test("tsconfig 开 exactOptionalPropertyTypes（第 31 批）", () => {
  const cfg = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  expect(cfg.compilerOptions.exactOptionalPropertyTypes).toBe(true);
});

test("editor ping 无 id 时键真不存在（条件展开，非显式 undefined）", () => {
  const msg = parseEditorMessage({ type: "ping" });
  expect(msg.type).toBe("ping");
  expect("id" in msg).toBe(false);
  const withId = parseEditorMessage({ type: "ping", id: "p1" });
  expect(withId).toEqual({ type: "ping", id: "p1" });
});
