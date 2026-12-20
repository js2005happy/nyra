// 第 152 批守卫：inspect 账本校验面 + rbac/reliability/voice 分发修复。
import { describe, expect, test } from "bun:test";
import {
  appendFileSync, existsSync, mkdtempSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INSPECT_CAPABILITIES, handleInspect, inspectLedger,
} from "../../src/inspectCli.ts";
import { appendLedgerLine, rotateLedgerIfNeeded } from "../../src/resourceLimits.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-b152-"));

describe("batch152 inspect ledger + dispatch fix", () => {
  test("能力清单 14 项（155批）只读，含 ledger", () => {
    expect(INSPECT_CAPABILITIES).toHaveLength(15);
    expect(INSPECT_CAPABILITIES.every((c) => c.readOnly)).toBe(true);
    expect(INSPECT_CAPABILITIES.map((c) => c.name)).toContain("ledger");
  });

  test("单账本校验：轮转后通过，改段报哈希不符，只报不修", async () => {
    const home = dir();
    const path = join(home, "audit.jsonl");
    appendLedgerLine(path, JSON.stringify({ n: 1 }));
    expect(rotateLedgerIfNeeded(path, 1)).toBe(true);
    appendLedgerLine(path, JSON.stringify({ n: 2 }));
    const ok = await inspectLedger(path);
    expect(ok).toContain("结果：通过");
    expect(ok).toContain("归档段登记：1");
    appendFileSync(`${path}.000001`, "篡改\n");
    const bad = await inspectLedger(path);
    expect(bad).toContain("结果：未通过");
    expect(bad).toContain("哈希不符");
    expect(bad).toContain("1 本未通过");
  });

  test("目录扫描：多账本归并、跳符号链接、无账本明示", async () => {
    const home = dir();
    for (const name of ["a.jsonl", "b.jsonl"]) {
      appendLedgerLine(join(home, name), JSON.stringify({ x: 1 }));
      expect(rotateLedgerIfNeeded(join(home, name), 1)).toBe(true);
    }
    writeFileSync(join(home, "note.txt"), "无关文件");
    symlinkSync(join(home, "a.jsonl.000001"), join(home, "link.jsonl"));
    const out = await inspectLedger(home);
    expect(out).toContain("2 本账本，0 本未通过");
    expect(out).toContain("跳过符号链接 1");
    const empty = await inspectLedger(dir());
    expect(empty).toContain("目录内无账本");
  });

  test("不存在账本明示报错且不创建；符号链接路径拒绝", async () => {
    const home = dir();
    const missing = join(home, "nope.jsonl");
    await expect(inspectLedger(missing)).rejects.toThrow("账本不存在");
    expect(existsSync(missing)).toBe(false);
    const real = join(home, "real.jsonl");
    appendLedgerLine(real, "{}");
    const link = join(home, "link.jsonl");
    symlinkSync(real, link);
    await expect(inspectLedger(link)).rejects.toThrow("符号链接");
  });

  test("handleInspect 分发 rbac/reliability/voice/ledger（150 批漏分发修复）", async () => {
    const home = dir();
    appendLedgerLine(join(home, "audit.jsonl"), "{}");
    expect(await handleInspect(["rbac"])).toBe(0);
    expect(await handleInspect(["rbac", "--role", "viewer", "--resource", "billing", "--action", "read"])).toBe(0);
    expect(await handleInspect(["voice"])).toBe(0);
    expect(await handleInspect(["reliability", home])).toBe(0);
    expect(await handleInspect(["ledger", home])).toBe(0);
    expect(await handleInspect(["ledger", join(home, "audit.jsonl"), "--force"])).toBe(2);
    expect(await handleInspect(["ledger"])).toBe(2);
  });
});
