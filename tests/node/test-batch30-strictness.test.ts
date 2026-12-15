// tests/node/test-batch30-strictness.test.ts — 第 30 批：类型严格度收尾。
//
// 背景：第 29 批留了 26 个未用参数、noUnusedParameters 未开。本批逐项
// 处理（可删的删参并改调用方，接口/回调签名必须保留位置的改下划线
// 前缀，editorBridge 的 fields 原被丢弃、改真落证据），tsconfig 开
// noUnusedParameters；另评估其他严格项，零成本三项一并开，贵的记
// 数量级留档（docs/governance.md）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordEditorEvent } from "../../src/editorBridge.ts";

const root = join(import.meta.dir, "..", "..");

test("tsconfig 严格项开关齐（第 29/30 批）", () => {
  const cfg = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  for (const flag of [
    "strict",
    "noUnusedLocals",
    "noUnusedParameters",
    "noImplicitOverride",
    "noFallthroughCasesInSwitch",
    "noUncheckedSideEffectImports",
    "exactOptionalPropertyTypes",
    "noUncheckedIndexedAccess",
  ]) {
    expect(cfg.compilerOptions[flag]).toBe(true);
  }
});

test("recordEditorEvent 的 fields 真落证据文件（此前被丢弃）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-batch30-"));
  try {
    const rec = await recordEditorEvent(
      home, "editor_asked", { workspace: "/tmp/ws", chars: 42 }, "editor ask：问题",
    );
    expect(rec.channel).toBe("evidence");
    const body = readFileSync(rec.path as string, "utf8");
    expect(body).toContain("editor ask：问题");
    expect(body).toContain('"chars":42');
    // 空 fields 不拼字段行。
    const rec2 = await recordEditorEvent(home, "editor_snapshot", {}, "editor_context：无快照");
    expect(readFileSync(rec2.path as string, "utf8")).not.toContain("字段：");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
