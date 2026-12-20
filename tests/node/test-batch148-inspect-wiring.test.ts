// 第 148 批守卫：inspect 只读接线（本地假数据）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INSPECT_CAPABILITIES, handleInspect, inspectCode, inspectFiles,
  inspectProject, inspectResearch, inspectSchedule,
} from "../../src/inspectCli.ts";
import { SUBCOMMANDS } from "../../src/subcommands.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-inspect-"));
const now = new Date().toISOString();

describe("batch148 inspect 只读接线", () => {
  test("能力清单全只读，子命令已登记", () => {
    expect(INSPECT_CAPABILITIES.every((c) => c.readOnly)).toBe(true);
    expect(SUBCOMMANDS).toContain("inspect");
  });

  test("写旗标拒绝，未知子命令用法错误", async () => {
    expect(await handleInspect(["files", ".", "--execute"])).toBe(2);
    expect(await handleInspect(["nope"])).toBe(2);
  });

  test("project/research/schedule 摘要", async () => {
    const d = dir();
    const p = join(d, "p.json");
    writeFileSync(p, JSON.stringify({
      id: "p1", name: "演示", goal: "上线", status: "active",
      createdAt: now, updatedAt: now, lastProgressAt: now,
      decisions: [], risks: [], blockers: [], commitments: [], progress: [],
    }));
    expect(await inspectProject(p)).toContain("演示");

    const r = join(d, "r.json");
    writeFileSync(r, JSON.stringify({
      topic: "主题", createdAt: now,
      questions: [{ id: "q1", text: "问题一" }], sources: [], claims: [],
    }));
    expect(await inspectResearch(r)).toContain("主题");

    const s = join(d, "s.json");
    writeFileSync(s, JSON.stringify([
      { id: "a", title: "会A", start: "2026-12-18T10:00:00Z", end: "2026-12-18T11:00:00Z" },
      { id: "b", title: "会B", start: "2026-12-18T10:30:00Z", end: "2026-12-18T11:30:00Z" },
    ]));
    expect(await inspectSchedule(s)).toContain("a × b");
  });

  test("files dry-run 不改文件，code 查询定义与引用", async () => {
    const d = dir();
    writeFileSync(join(d, "a.txt"), "same-content");
    writeFileSync(join(d, "b.txt"), "same-content");
    const out = await inspectFiles(d, "x-");
    expect(out).toContain("dry-run");
    expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("same-content");
    expect(existsSync(join(d, "x-a.txt"))).toBe(false);

    writeFileSync(join(d, "m.ts"), "export function greet() { return 1; }\nconst y = greet();\n");
    const code = await inspectCode(d, "greet");
    expect(code).toContain("m.ts:1");
    expect(code).toContain("m.ts:2");
  });
});
