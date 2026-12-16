// tests/node/test-batch77-team-handover.test.ts — 第 77 批 A 守卫：
// team handover 专属链迁出 team.ts（第 76 批登记的后续项）。
// - 迁出：GROK-4 文件交接（send/list/read/ack + 交接包类型与常量 +
//   `nyra team handover` CLI）整体移 src/teamHandover.ts；team.ts 只在
//   handleTeam 的 handover 分支动态 import 它，且不 re-export 交接符号
//   （re-export 是静态边，会把链拉回 gateway 图）；既有导入方
//   （test-team-charter / test-handover-contract）改直引新模块。
// - 收益（同口径静态闭包，HEAD 基线隔离实测）：gateway 图
//   125 模块/3397.4KiB → 119/3253.2KiB（−6/−144.2KiB）。少掉的不止
//   登记预估的 4 个（bot/computer、bot/binding、handoverContract、
//   beads），checkers 与 trustLadder 在图内也只经 handoverContract
//   进来，一并出图；team.ts 本体同步瘦身。
// - 功能入口不变：handleTeam handover 子命令与交接 API 往返照常。
import { test, expect } from "bun:test";
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, dirname, normalize } from "node:path";
import { tmpdir } from "node:os";
import { handleTeam } from "../../src/team.ts";
import {
  sendHandover, listHandovers, readHandover, ackHandover, handleTeamHandover,
  HANDOVER_ID_RE,
} from "../../src/teamHandover.ts";
import { defaultSoul, saveSoul } from "../../src/soul.ts";
import { resolveBotComputer } from "../../src/bot/binding.ts";

const ROOT = join(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

function staticGraph(entry: string): Set<string> {
  const seen = new Set<string>();
  const walk = (p: string) => {
    if (seen.has(p) || !existsSync(p)) return;
    seen.add(p);
    let s: string;
    try { s = readFileSync(p, "utf-8"); } catch { return; }
    const code = s.replace(/^import\s+type\b[^;]*;$/gm, "");
    for (const m of code.matchAll(/^import\s[^;]*?from\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
    for (const m of code.matchAll(/^export\s[^;]*?from\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
    for (const m of s.matchAll(/^import\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
  };
  walk(entry);
  return seen;
}

test("Batch77.test_handover_chain_out_of_gateway_graph", () => {
  const team = readFileSync(join(SRC, "team.ts"), "utf-8");
  const code = team.replace(/^import\s+type\b[^;]*;$/gm, "");
  // team.ts 不许静态引交接链，也不许 re-export 交接符号（静态边同罪）；
  // 唯一入口是 handleTeam handover 分支的动态 import。
  for (const mod of ["./teamHandover.ts", "./bot/binding.ts", "./bot/computer.ts", "./beads.ts", "./handoverContract.ts"]) {
    expect(code).not.toContain(`from "${mod}"`);
  }
  expect(team).toContain('import("./teamHandover.ts")');
  expect(code).not.toMatch(/^export\s[^;]*from\s/m);

  const graph = staticGraph(join(SRC, "gateway.ts"));
  for (const mod of [
    "teamHandover.ts", "bot/computer.ts", "bot/binding.ts",
    "handoverContract.ts", "beads.ts", "checkers.ts", "trustLadder.ts",
  ]) {
    expect(graph.has(join(SRC, mod))).toBe(false);
  }
  // team 本体仍在图内（同步契约保留项，第 76 批登记）。
  expect(graph.has(join(SRC, "team.ts"))).toBe(true);
  expect(graph.size).toBeLessThanOrEqual(122);
});

test("Batch77.test_handover_entry_still_reachable", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b77-handover-"));
  saveSoul(home, defaultSoul("from1"));
  saveSoul(home, defaultSoul("to1"));
  const fromWd = resolveBotComputer(home, "from1")!.workdir;
  writeFileSync(join(fromWd, "note.md"), "# 交接\n做完了。\n", "utf-8");

  // API 往返：发 → 列 → 读 → 接下，口径与迁出前一致。
  const pkg = sendHandover(home, { from: "from1", to: "to1", task: "交周报", files: ["note.md"] });
  expect(pkg.id).toMatch(HANDOVER_ID_RE);
  expect(pkg.files[0]!.content).toContain("# 交接");
  expect(listHandovers(home, "to1", "inbox")).toHaveLength(1);
  expect(readHandover(home, "to1", pkg.id).box).toBe("inbox");
  expect(ackHandover(home, "to1", pkg.id).status).toBe("accepted");

  // CLI 入口：handleTeam handover 分支动态载入新模块照常工作。
  expect(await handleTeam(["handover", "--help"], home)).toBe(0);
  expect(await handleTeam(["handover", "list", "to1"], home)).toBe(0);
  expect(await handleTeamHandover(["show", "to1", pkg.id], home)).toBe(0);
  expect(await handleTeam(["handover", "不存在的子命令"], home)).toBe(2);
});
