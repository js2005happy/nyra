// tests/node/test-batch83-sync-retire-3.test.ts — 第 83 批子任务 C 守卫。
//
// heartbeat/checkScript 同步版退役（82 批登记关闭）：核查生产
// 调用方——runHeartbeat/runDueHeartbeats/handleHeartbeat/
// runCheckScript 只剩 heartbeat.ts 内部互调（handleHeartbeatAsync
// 委托同步版、runHeartbeat 调 runCheckScript 等），cli.ts 守护
// 轮询与子命令分发已切 Async 版，desktop 无引用。故四件同步版
// 与 checkScript 的 spawnSync 默认执行器全部删除，
// handleHeartbeat 全文并入 handleHeartbeatAsync（run 与
// check-script run 走 async、其余子命令文案/退出码逐字不变），
// 测试迁 async。守卫锁：全 src + tests（守卫文件自身含模式串
// 除外）禁止同步调用/定义回潮、同步版运行时不存在、
// checkScript/heartbeat 无 spawnSync 执行、async 版行为不变。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as heartbeat from "../../src/heartbeat.ts";
import * as checkScript from "../../src/checkScript.ts";

const root = join(import.meta.dir, "..", "..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const count = (src: string, re: RegExp) => src.match(re)?.length ?? 0;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...tsFiles(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out;
}

const SYNC_CALLS = [
  /\brunHeartbeat\s*\(/g,
  /\brunDueHeartbeats\s*\(/g,
  /\bhandleHeartbeat\s*\(/g,
  /\brunCheckScript\s*\(/g,
];

test("heartbeat/checkScript 同步四件退役：全 src 同步调用/定义清零", () => {
  for (const f of tsFiles("src")) {
    for (const re of SYNC_CALLS) {
      expect(count(read(f), re), `${f} 出现同步调用 ${re}`).toBe(0);
    }
  }
  // tests 同样禁回潮（batch83 守卫文件自身含模式串，排除）。
  for (const f of tsFiles("tests/node")) {
    if (/test-batch83-/.test(f)) continue;
    for (const re of SYNC_CALLS) {
      expect(count(read(f), re), `${f} 出现同步调用 ${re}`).toBe(0);
    }
  }
  // 同步执行器清零，async 入口都在。第 91 批 runChecks 同步版
  // 标 @deprecated 保留兼容（batch86 登记），heartbeat 恰一处。
  for (const f of ["src/heartbeat.ts", "src/checkScript.ts"]) {
    expect(count(read(f), /\bspawnSync\s*\(/g), `${f} 出现 spawnSync 执行`).toBe(0);
  }
  expect(count(read("src/heartbeat.ts"), /@deprecated/g)).toBe(2); // 91批 runChecks + 100批 remindDueCommitments
  expect(count(read("src/checkScript.ts"), /@deprecated/g)).toBe(0);
  const hb = read("src/heartbeat.ts");
  for (const name of ["runHeartbeatAsync", "runDueHeartbeatsAsync", "handleHeartbeatAsync"]) {
    expect(hb).toContain(`export async function ${name}(`);
  }
  expect(read("src/checkScript.ts")).toContain("export async function runCheckScriptAsync(");
  // cli 生产路径走 async（退役前提钉死，防 cli 退回同步）。
  const cli = read("src/cli.ts");
  expect(cli).toContain("await runDueHeartbeatsAsync(home)");
  expect(cli).toContain("return handleHeartbeatAsync(args.subArgs ?? [], home)");
});

test("同步版运行时不存在，async 版照常工作", async () => {
  const hb = heartbeat as unknown as Record<string, unknown>;
  for (const name of ["runHeartbeat", "runDueHeartbeats", "handleHeartbeat"]) {
    expect(hb[name], `同步版 ${name} 应已删除`).toBeUndefined();
  }
  const cs = checkScript as unknown as Record<string, unknown>;
  expect(cs["runCheckScript"], "同步版 runCheckScript 应已删除").toBeUndefined();
  for (const name of ["runHeartbeatAsync", "runDueHeartbeatsAsync", "handleHeartbeatAsync"]) {
    expect(typeof hb[name]).toBe("function");
  }
  expect(typeof cs["runCheckScriptAsync"]).toBe("function");

  const home = mkdtempSync(join(tmpdir(), "nyra-b83-hb-"));
  try {
    heartbeat.addHeartbeatMonitor(home, { agent: "nyra", checks: [] });
    heartbeat.addCheckScript(home, "nyra", { name: "版本", command: "git --version" });
    // 子命令文案/退出码口径不变：无参 2、未知 2、list 0。
    expect(await heartbeat.handleHeartbeatAsync([], home)).toBe(2);
    expect(await heartbeat.handleHeartbeatAsync(["nope"], home)).toBe(2);
    expect(await heartbeat.handleHeartbeatAsync(["list"], home)).toBe(0);
    expect(await heartbeat.handleHeartbeatAsync(
      ["check-script", "run", "--agent", "nyra", "--name", "版本"], home,
    )).toBe(0);
    expect(await heartbeat.handleHeartbeatAsync(
      ["check-script", "run", "--agent", "nyra", "--name", "没有"], home,
    )).toBe(1);
    expect(await heartbeat.handleHeartbeatAsync(
      ["run", "--agent", "nyra", "--force"], home,
    )).toBe(0);
    // 未到间隔全跳过、返回空（同原同步口径）。
    expect(await heartbeat.runDueHeartbeatsAsync(home)).toEqual([]);
    // 命令被改过仍 fail-closed 拒绝、不执行。
    const def = checkScript.validateCheckScriptDef({ name: "巡检", command: "git --version" });
    let ran = false;
    const tampered = await checkScript.runCheckScriptAsync(
      { ...def, command: "git status" },
      { spawnFn: () => { ran = true; return { status: 0, stdout: "x", stderr: "" }; } },
    );
    expect(tampered.outcome).toBe("failed");
    expect(ran).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
