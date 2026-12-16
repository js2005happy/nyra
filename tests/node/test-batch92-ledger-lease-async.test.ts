// tests/node/test-batch92-ledger-lease-async.test.ts — 第 92 批子任务 B 守卫。
//
// 91 批登记残余处置：
//   - 回归账本 async 双生（load/save/add/remove/status Async），
//     handleRegressionAsync 内同步小段切走（沉淀尾段 + list/remove/
//     status 全走 Async 面）；
//   - 团队租约 release/transfer/get async 双生（同一把目录锁、
//     判定核心共用）；
//   - runCheckerAsync（内置六项走 runDeterministicChecksAsync、
//     file-exists 走 fs/promises）与 recordEvidenceAsync（账本/审计/
//     镜像/配置/锁全 async 面），供 handover check 切 async。
// 文案/fail-closed 与同步版逐字一致；同步面保留兼容。
// 残余：同步调用方未切（eval/optimizer 读回归账本、team.ts 租约
// 调用点、contract/templates/responsibilities 的 runChecker、
// trust CLI 的 recordEvidence、checkTeamEpoch/routeToLead）；
// scheduleCoalescedFsync 仍同步登记。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectPerms } from "./fsPerms.ts";
import {
  addRegressionCasesAsync, handleRegressionAsync, loadRegressionStore,
  loadRegressionStoreAsync, regressionStorePath, removeRegressionCaseAsync,
  saveRegressionStoreAsync, setRegressionCaseStatusAsync,
  type RegressionCase,
} from "../../src/regression.ts";
import { createTeam } from "../../src/team.ts";
import { defaultSoul, saveSoul, setCharter } from "../../src/soul.ts";
import {
  acquireTeamLeaseAsync, getTeamLease, getTeamLeaseAsync,
  releaseTeamLeaseAsync, saveTeamLeases, transferTeamLeadAsync,
} from "../../src/teamLease.ts";
import {
  runChecker, runCheckerAsync, CheckerError, type CheckerInput,
} from "../../src/checkers.ts";
import {
  getSubject, loadTrustStoreAsync, recordEvidence, recordEvidenceAsync,
  registerSubject, TRUST_LADDER_AUDIT_FILE, TrustLadderError,
} from "../../src/trustLadder.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function capture(
  fn: () => Promise<number>,
): Promise<{ code: number; out: string; err: string }> {
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  let out = "";
  let err = "";
  process.stdout.write = ((chunk: unknown) => { out += String(chunk); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => { err += String(chunk); return true; }) as typeof process.stderr.write;
  try {
    return { code: await fn(), out, err };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

function regCase(id: string, title = "工具失败"): RegressionCase {
  return {
    id, sourceRunId: "run-1", kind: "tool-failed", title,
    detail: null, status: "open", createdAt: "2026-12-16T00:00:00Z",
  };
}

// ---- 回归账本 async 双生 ----

test("batch92: 回归账本 Async 双生（空库/沉淀去重/状态/删除/history）", async () => {
  const home = tmpHome("nyra-b92-reg-");
  try {
    expect(await loadRegressionStoreAsync(home)).toEqual({ version: 1, cases: [], history: [] });
    expect(await addRegressionCasesAsync(home, [regCase("rg_a"), regCase("rg_b", "另一例")]))
      .toEqual({ added: 2, skipped: 0 });
    // 同（来源运行、类型、标题）去重口径同同步版。
    expect(await addRegressionCasesAsync(home, [regCase("rg_c")]))
      .toEqual({ added: 0, skipped: 1 });
    expectPerms(regressionStorePath(home), 0o600);

    expect(await setRegressionCaseStatusAsync(home, "rg_a", "verified")).toBe(true);
    const historyLen = (await loadRegressionStoreAsync(home)).history.length;
    // 同状态不落盘、不加 history。
    expect(await setRegressionCaseStatusAsync(home, "rg_a", "verified")).toBe(true);
    expect((await loadRegressionStoreAsync(home)).history.length).toBe(historyLen);
    expect(await setRegressionCaseStatusAsync(home, "rg_nope", "verified")).toBe(false);

    expect(await removeRegressionCaseAsync(home, "rg_nope")).toBe(false);
    expect(await removeRegressionCaseAsync(home, "rg_b")).toBe(true);
    const store = await loadRegressionStoreAsync(home);
    expect(store.cases.map((c) => c.id)).toEqual(["rg_a"]);
    expect(store.cases[0]?.status).toBe("verified");
    expect(store.history.map((h) => h.action)).toEqual(["added", "added", "status", "removed"]);
    // 同步读面读同一本账（双生互通）。
    expect(loadRegressionStore(home).cases.map((c) => c.id)).toEqual(["rg_a"]);

    await saveRegressionStoreAsync(home, { version: 1, cases: [], history: [] });
    expect(await loadRegressionStoreAsync(home)).toEqual({ version: 1, cases: [], history: [] });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: 回归账本 Async 损坏/格式无效先备份再抛错（文案同同步版）", async () => {
  const home = tmpHome("nyra-b92-reg-corrupt-");
  try {
    writeFileSync(regressionStorePath(home), "{bad json", "utf-8");
    await expect(loadRegressionStoreAsync(home)).rejects.toThrow("回归测例库损坏，已备份到");
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
    expect(existsSync(regressionStorePath(home))).toBe(false);

    writeFileSync(regressionStorePath(home), JSON.stringify({ cases: "no" }), "utf-8");
    await expect(loadRegressionStoreAsync(home)).rejects.toThrow("回归测例库格式无效，已备份到");
    expect(readdirSync(home).filter((f) => f.includes(".corrupt-")).length).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: handleRegressionAsync list/status/remove 走 Async 账本面", async () => {
  const home = tmpHome("nyra-b92-reg-handler-");
  try {
    await addRegressionCasesAsync(home, [regCase("rg_x")]);
    const list = await capture(() => handleRegressionAsync(["list"], home));
    expect(list.code).toBe(0);
    expect(list.out).toContain("rg_x [open] tool-failed 工具失败");
    const json = await capture(() => handleRegressionAsync(["list", "--json"], home));
    expect(JSON.parse(json.out)[0].id).toBe("rg_x");
    const status = await capture(() => handleRegressionAsync(["status", "rg_x", "retired"], home));
    expect(status).toEqual({ code: 0, out: "用例 rg_x 状态已改为 retired。\n", err: "" });
    const missing = await capture(() => handleRegressionAsync(["remove", "rg_nope", "--yes"], home));
    expect(missing).toEqual({ code: 1, out: "", err: "找不到用例 rg_nope\n" });
    const removed = await capture(() => handleRegressionAsync(["remove", "rg_x", "--yes"], home));
    expect(removed).toEqual({ code: 0, out: "已删除用例 rg_x。\n", err: "" });
    // 源码守卫：async handler 内不再调同步账本面。
    const src = read("src/regression.ts");
    const asyncBody = src.slice(src.indexOf("export async function handleRegressionAsync("));
    expect(asyncBody).toContain("finishPrecipitateAsync");
    expect(asyncBody).toContain("handleRegressionRestAsync");
    expect(asyncBody).not.toContain("finishPrecipitate(");
    expect(asyncBody).not.toContain("handleRegressionRest(");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- 团队租约 release/transfer/get async 双生 ----

function makeSoul(home: string, agent: string): void {
  saveSoul(home, defaultSoul(agent));
  setCharter(home, agent, {
    own: "负责写周报",
    sources: ["任务板", "上周周报"],
    output: "以 `## 结论` 开头，附三条要点",
    approval: "对外发送前须人批",
    stop: "缺关键数据时停下问人",
  });
}

function makeTeam(home: string) {
  makeSoul(home, "chief-a");
  makeSoul(home, "bot-a");
  makeSoul(home, "bot-b");
  return createTeam(home, { name: "squad-a", chief: "chief-a", members: ["bot-a", "bot-b"] });
}

test("batch92: 租约 get/release Async 双生（持有者口径/过期 null）", async () => {
  const home = tmpHome("nyra-b92-lease-");
  try {
    const team = makeTeam(home);
    expect(await getTeamLeaseAsync(home, team.id)).toBeNull();
    expect(await releaseTeamLeaseAsync(home, team.id, "chief-a")).toBe(false);
    const got = await acquireTeamLeaseAsync(home, team.id, "chief-a");
    expect(got.granted).toBe(true);
    const lease = await getTeamLeaseAsync(home, team.id);
    expect(lease?.lead).toBe("chief-a");
    expect(lease?.epoch).toBe(1);
    // 同步读面同一本账。
    expect(getTeamLease(home, team.id)?.epoch).toBe(1);
    // 非持有者还不了，租约还在。
    expect(await releaseTeamLeaseAsync(home, team.id, "bot-a")).toBe(false);
    expect((await getTeamLeaseAsync(home, team.id))?.lead).toBe("chief-a");
    expect(await releaseTeamLeaseAsync(home, team.id, "chief-a")).toBe(true);
    expect(await getTeamLeaseAsync(home, team.id)).toBeNull();

    // 过期租约 get 返回 null、release 返回 false（不自动续）。
    saveTeamLeases(home, {
      version: 1,
      leases: [{
        teamId: team.id, lead: "chief-a", epoch: 7, holder: "chief-a",
        grantedAt: "2026-12-16T00:00:00.000Z", expiresAt: "2026-12-16T00:01:00.000Z",
      }],
    });
    expect(await getTeamLeaseAsync(home, team.id)).toBeNull();
    expect(await releaseTeamLeaseAsync(home, team.id, "chief-a")).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: 租约 transfer Async 双生（纪元+1/拒绝文案逐字）", async () => {
  const home = tmpHome("nyra-b92-lease-transfer-");
  try {
    const team = makeTeam(home);
    // 没活租约先拒绝（成员校验通过后）。
    const noLease = await transferTeamLeadAsync(home, team.id, "chief-a", "bot-a");
    expect(noLease).toEqual({
      granted: false, holder: null,
      reason: `团队 ${team.id} 现在没有活的 lead 租约，先拿租约再移交`,
    });
    await acquireTeamLeaseAsync(home, team.id, "chief-a");
    // 非成员接不了。
    const outsider = await transferTeamLeadAsync(home, team.id, "chief-a", "outsider");
    expect(outsider).toEqual({
      granted: false, holder: "chief-a",
      reason: "outsider 不是团队 squad-a 的成员，接不了 lead",
    });
    // 非现任 lead 移交不了。
    const notHolder = await transferTeamLeadAsync(home, team.id, "bot-b", "bot-a");
    expect(notHolder).toEqual({
      granted: false, holder: "chief-a",
      reason: "lead 现在在 chief-a 手里，bot-b 移交不了",
    });
    const moved = await transferTeamLeadAsync(home, team.id, "chief-a", "bot-a");
    expect(moved.granted).toBe(true);
    if (moved.granted) {
      expect(moved.lease.lead).toBe("bot-a");
      expect(moved.lease.epoch).toBe(2);
    }
    expect((await getTeamLeaseAsync(home, team.id))?.lead).toBe("bot-a");
    // 找不到团队抛错口径同同步版。
    await expect(transferTeamLeadAsync(home, "team-nope", "chief-a", "bot-a"))
      .rejects.toThrow("找不到团队 team-nope");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- runCheckerAsync ----

function checkerInput(over: Partial<CheckerInput> = {}): CheckerInput {
  return {
    workdir: null, changedFiles: [], diffStat: null,
    title: "任务", summary: "摘要", outputText: "", trajectory: [],
    spentUsd: null, ...over,
  };
}

test("batch92: runCheckerAsync 与同步版逐项等价（内置六项+参数化四项）", async () => {
  const home = tmpHome("nyra-b92-checker-");
  try {
    mkdirSync(join(home, "docs"), { recursive: true });
    writeFileSync(join(home, "docs", "a.md"), "说明", "utf-8");
    writeFileSync(join(home, "src.ts"), "x", "utf-8");
    const input = checkerInput({
      workdir: home,
      changedFiles: ["docs/a.md", "src.ts", "gone.ts"],
      diffStat: "3 files changed",
      summary: "说明已写好，before 截图附上",
      outputText: "说明已写好",
      trajectory: ["write_file", "shell"],
    });
    const ids = [
      "has-changes", "files-exist", "diff-stat", "evidence-complete",
      "draft-labeled", "ui-before-shot",
      "file-exists:docs/a.md", "file-exists:docs/nope.md",
      "output-contains:说明已写好", "output-contains:没出现过",
      "trajectory-contains:write_file", "trajectory-contains:shell",
      "no-tool:delete_file", "no-tool:shell",
    ];
    for (const id of ids) {
      expect(await runCheckerAsync(id, input)).toEqual(runChecker(id, input));
    }
    // files-exist 缺文件 detail 两版逐字一致（gone.ts 不在）。
    expect((await runCheckerAsync("files-exist", input)).detail).toContain("缺文件：gone.ts");
    // 无工作目录文件类直接不过。
    const noWorkdir = checkerInput();
    expect(await runCheckerAsync("file-exists:a.md", noWorkdir))
      .toEqual(runChecker("file-exists:a.md", noWorkdir));
    expect(await runCheckerAsync("files-exist", checkerInput({ changedFiles: ["a.ts"] })))
      .toEqual(runChecker("files-exist", checkerInput({ changedFiles: ["a.ts"] })));
    // 未知 id fail-closed 抛 CheckerError，文案同同步版。
    await expect(runCheckerAsync("no-such-checker", input)).rejects.toThrow(CheckerError);
    await expect(runCheckerAsync("no-such-checker", input)).rejects.toThrow("未知 checker：no-such-checker");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- recordEvidenceAsync ----

test("batch92: recordEvidenceAsync 成功/抽查/违规口径同同步版", async () => {
  const home = tmpHome("nyra-b92-trust-");
  try {
    registerSubject(home, "agent", "bot-a");
    const ok = await recordEvidenceAsync(home, "agent", "bot-a", "success",
      { action: "draft", random: () => 0.99 });
    expect(ok.spotChecked).toBe(false);
    expect(ok.subject.successes_at_level).toBe(1);
    // 被抽查挂起不计数。
    const spot = await recordEvidenceAsync(home, "agent", "bot-a", "success",
      { action: "send", random: () => 0.0 });
    expect(spot.spotChecked).toBe(true);
    expect(spot.evidence.spot_status).toBe("pending");
    expect(spot.subject.successes_at_level).toBe(1);
    // 违规清零、违规总数 +1。
    const bad = await recordEvidenceAsync(home, "agent", "bot-a", "violation", { action: "oops" });
    expect(bad.subject.successes_at_level).toBe(0);
    expect(bad.subject.violations_total).toBe(1);
    // 同步读面同一本账；审计三行（recorded×3 + flagged×1 = 4）追加不截断。
    expect(getSubject(home, "agent", "bot-a")?.evidence.length).toBe(3);
    const audit = readFileSync(join(home, TRUST_LADDER_AUDIT_FILE), "utf-8")
      .trim().split("\n").map((l) => JSON.parse(l).action as string);
    expect(audit).toEqual([
      "trust_registered", "trust_evidence_recorded",
      "trust_evidence_recorded", "trust_spot_check_flagged",
      "trust_evidence_recorded",
    ]);
    // 未登记 fail-closed 抛错，文案同同步版。
    await expect(recordEvidenceAsync(home, "agent", "ghost", "success"))
      .rejects.toThrow(TrustLadderError);
    await expect(recordEvidenceAsync(home, "agent", "ghost", "success"))
      .rejects.toThrow("agent ghost 还没登记在信任阶梯里（先 nyra trust register 登记，默认只读起步）");
    // id 非法先于读账本拒绝。
    await expect(recordEvidenceAsync(home, "agent", "Bad Id", "success"))
      .rejects.toThrow("agent id 非法");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: recordEvidenceAsync 与同步版同 home 互通（同一把锁/账本）", async () => {
  const home = tmpHome("nyra-b92-trust-mix-");
  try {
    registerSubject(home, "agent", "bot-a");
    recordEvidence(home, "agent", "bot-a", "success", { random: () => 0.99 });
    await recordEvidenceAsync(home, "agent", "bot-a", "success", { random: () => 0.99 });
    // 并发 async 记证据不丢更新（锁内读-改-写）。
    await Promise.all([0, 1, 2, 3].map(() =>
      recordEvidenceAsync(home, "agent", "bot-a", "success", { random: () => 0.99 })));
    const subject = (await loadTrustStoreAsync(home)).subjects["agent:bot-a"];
    expect(subject?.successes_at_level).toBe(6);
    expect(subject?.evidence.length).toBe(6);
    expect(existsSync(join(home, ".trust-ladder.lock"))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: 信任账本 Async 损坏备份/符号链接拒绝", async () => {
  const home = tmpHome("nyra-b92-trust-corrupt-");
  try {
    registerSubject(home, "agent", "bot-a");
    const path = join(home, "trust-ladder.json");
    writeFileSync(path, "{bad", "utf-8");
    await expect(loadTrustStoreAsync(home)).rejects.toThrow("trust-ladder.json 损坏，已备份，请检查后恢复");
    expect(readdirSync(home).some((f) => f.startsWith("trust-ladder.json.corrupt-"))).toBe(true);

    if (process.platform !== "win32") {
      const target = join(home, "elsewhere.json");
      writeFileSync(target, JSON.stringify({ version: 1, subjects: {} }), "utf-8");
      rmSync(path, { force: true });
      symlinkSync(target, path);
      await expect(loadTrustStoreAsync(home)).rejects.toThrow("trust-ladder.json 不能是符号链接");
      await expect(recordEvidenceAsync(home, "agent", "bot-a", "success"))
        .rejects.toThrow("trust-ladder.json 不能是符号链接");
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- 源码守卫：双生存在、同步版保留、残余登记 ----

test("batch92: Async 双生导出齐全且同步版保留兼容", () => {
  const regression = read("src/regression.ts");
  for (const name of [
    "loadRegressionStoreAsync", "saveRegressionStoreAsync",
    "addRegressionCasesAsync", "removeRegressionCaseAsync",
    "setRegressionCaseStatusAsync",
  ]) {
    expect(regression).toContain(`export async function ${name}(`);
  }
  expect(regression).toContain("export function loadRegressionStore(");
  expect(regression).not.toContain("回归账本读写仍同步小段");

  const lease = read("src/teamLease.ts");
  for (const name of ["getTeamLeaseAsync", "releaseTeamLeaseAsync", "transferTeamLeadAsync"]) {
    expect(lease).toContain(`export async function ${name}(`);
  }
  expect(lease).toContain("export function releaseTeamLease(");
  expect(lease).toContain("export function transferTeamLead(");
  expect(lease).not.toContain("release/transfer/get 尚无 async 双生");

  const checkers = read("src/checkers.ts");
  expect(checkers).toContain("export async function runCheckerAsync(");
  expect(checkers).toContain("export function runChecker(");
  expect(checkers).toContain("runDeterministicChecksAsync");

  const trust = read("src/trustLadder.ts");
  expect(trust).toContain("export async function recordEvidenceAsync(");
  expect(trust).toContain("export function recordEvidence(");
  expect(trust).toContain("loadConfigAsync");
  expect(trust).toContain(".trust-ladder.lock");
});
