// tests/node/test-batch76-gateway-graph.test.ts — 第 76 批 B 守卫：
// gateway 静态闭包 bot/team/voice←agent 链评估结论锁：
// - 已拆：voice→bot/attachments（只为 formatBytes，抽零依赖叶子
//   bot/formatBytes.ts，attachments re-export 保旧路径）、
//   voice→realtimeVoice（只在 handleVoice realtime 分支，改动态 import）。
//   闭包 126 模块/3410KiB → 125/3395KiB（同树并行改动下实测）。
// - 拆不了（同步契约，gateway.ts import 处已登记）：hitl（send 同步
//   fail-closed 转人工检查，未预载无安全降级形）、chiefGroup
//   （sessionsView 同步 member_sessions 归组 + groupEvents 字段初始化，
//   listChiefRuns 带符号链接拒绝/损坏备份副作用不可内联复制）、groups
//   （构造器同步 new GroupStore）、team（agent/writeGate/chiefGroup
//   多父拉入，单切 gateway 边零收益）、voice 本体（agent 静态拉入）。
// - 登记后续：team handover 专属链（bot/computer+binding、
//   handoverContract、beads 约 88KiB）只为同步 handover API 进闭包，
//   gateway/agent 运行时不调用；拆须迁 handover 出 team.ts 并改
//   handoverCli 与既有测试导入方。
import { test, expect } from "bun:test";
import { readFileSync, existsSync, statSync, mkdtempSync } from "node:fs";
import { join, dirname, normalize } from "node:path";
import { tmpdir } from "node:os";
import { formatBytes } from "../../src/bot/formatBytes.ts";
import { formatBytes as formatBytesViaAttachments } from "../../src/bot/attachments.ts";
import { handleVoice } from "../../src/voice.ts";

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

test("Batch76.test_voice_lazy_edges_out_of_gateway_graph", () => {
  const voice = readFileSync(join(SRC, "voice.ts"), "utf-8");
  const code = voice.replace(/^import\s+type\b[^;]*;$/gm, "");
  expect(code).not.toContain('from "./bot/attachments.ts"');
  expect(code).not.toContain('from "./realtimeVoice.ts"');
  expect(voice).toContain('import("./realtimeVoice.ts")');
  expect(code).toContain('from "./bot/formatBytes.ts"');

  const graph = staticGraph(join(SRC, "gateway.ts"));
  expect(graph.has(join(SRC, "bot/attachments.ts"))).toBe(false);
  expect(graph.has(join(SRC, "realtimeVoice.ts"))).toBe(false);
  expect(graph.has(join(SRC, "bot/formatBytes.ts"))).toBe(true);
  // 同步契约保留项仍在图内（拆它们须先改同步签名，见文件头登记）；
  // 若将来拆掉，本断言会提醒同步更新登记，而不是静默漂移。
  for (const mod of ["hitl", "chiefGroup", "groups", "team", "voice", "agent"]) {
    expect(graph.has(join(SRC, `${mod}.ts`))).toBe(true);
  }
  expect(graph.size).toBeLessThanOrEqual(128);
});

test("Batch76.test_format_bytes_leaf_and_reexport_identity", () => {
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(2048)).toBe("约 2 KB");
  expect(formatBytes(3 * 1024 * 1024)).toBe("约 3.0 MB");
  // attachments re-export 与叶子是同一函数，旧导入方口径不变。
  expect(formatBytesViaAttachments).toBe(formatBytes);
  // 叶子零依赖：不许再长出静态边把大模块拉回闭包。
  const leaf = readFileSync(join(SRC, "bot/formatBytes.ts"), "utf-8");
  expect(leaf).not.toMatch(/^import\s/m);
  expect(statSync(join(SRC, "bot/formatBytes.ts")).size).toBeLessThan(2048);
});

test("Batch76.test_handle_voice_realtime_dynamic_load", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b76-voice-"));
  // realtime list 走动态 import 载入注册表（local 服务商注册副作用不变）。
  expect(await handleVoice(["realtime", "list"], home)).toBe(0);
  expect(await handleVoice(["realtime", "status"], home)).toBe(0);
  expect(await handleVoice(["realtime", "use", "不存在的服务商"], home)).toBe(1);
});
