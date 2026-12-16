// tests/node/test-batch93-sync-callers-trust.test.ts — 第 93 批子任务 B 守卫。
//
// 回归/租约/checker 同步调用方切 async（eval runner、optimizer、team
// lead、contract score、templates 验收、responsibilities 完成门、
// trust CLI）；信任阶梯其余函数 async 面（register/get/list/review/
// checkPromotion/promote/demote/门/门审计/handleTrustAsync）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendTrustGateAuditAsync, checkPromotion, checkPromotionAsync,
  checkTrustGate, checkTrustGateAsync, demoteSubjectAsync, getSubjectAsync,
  handleTrust, handleTrustAsync, listSubjectsAsync, promoteSubjectAsync,
  recordEvidenceAsync, registerSubjectAsync, reviewSpotCheckAsync,
} from "../../src/trustLadder.ts";
import { proposeOptimizationAsync } from "../../src/optimizer.ts";
import { addRegressionCasesAsync } from "../../src/regression.ts";
import {
  completeResponsibilityAsync, type ResponsibilityData,
} from "../../src/responsibilities.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });

test("batch93: 同步调用方已切 async（源码守卫）", () => {
  const runner = readSrc("src/eval/runner.ts");
  expect(runner).toContain("loadRegressionStoreAsync");
  expect(runner).not.toMatch(/\bloadRegressionStore\(/);
  expect(runner).not.toMatch(/\baddRegressionCases\(/);
  expect(runner).not.toMatch(/\bsetRegressionCaseStatus\(/);

  const team = readSrc("src/team.ts");
  expect(team).toContain("releaseTeamLeaseAsync");
  expect(team).toContain("transferTeamLeadAsync");
  expect(team).toContain("getTeamLeaseAsync");
  expect(team).not.toMatch(/\breleaseTeamLease\(/);
  expect(team).not.toMatch(/\btransferTeamLead\(/);

  const contract = readSrc("src/contract.ts");
  expect(contract).toContain("runCheckerAsync");
  expect(contract).not.toMatch(/\brunChecker\(/);

  const templates = readSrc("src/templates.ts");
  expect(templates).toContain("await evaluateTemplateAcceptanceAsync");
  expect(templates).not.toContain("const acceptance = evaluateTemplateAcceptance(");

  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("handleTrustAsync");
  expect(cli).toContain("await completeResponsibilityAsync");

  const optimizer = readSrc("src/optimizer.ts");
  expect(optimizer).toContain("await proposeOptimizationAsync");
  expect(optimizer).toContain("loadRegressionStoreAsync");
});

test("batch93: 信任阶梯 async 全链 register→evidence→promote→gate→demote", async () => {
  const home = tmpHome("nyra-b93-trust-");
  try {
    const s = await registerSubjectAsync(home, "agent", "bot-a", { by: "tester" });
    expect(s.level).toBe("readonly");
    await expect(registerSubjectAsync(home, "agent", "bot-a")).rejects.toThrow("不要重复登记");
    expect((await getSubjectAsync(home, "agent", "bot-a"))?.level).toBe("readonly");
    expect((await listSubjectsAsync(home)).length).toBe(1);
    expect(await getSubjectAsync(home, "agent", "nope")).toBeNull();

    // 信任门：只读级调发送类工具被拦，文案同同步版。
    const block = await checkTrustGateAsync(home, "bot-a", "gmail_send");
    const blockSync = checkTrustGate(home, "bot-a", "gmail_send");
    expect(block?.required).toBe(blockSync?.required);
    expect(block?.reason).toBe(blockSync?.reason);
    expect(await appendTrustGateAuditAsync(home, block!)).toBe(true);
    expect(await checkTrustGateAsync(home, "ghost", "gmail_send")).toBeNull();

    // 攒证据（关抽查：random 恒 0.99 > 默认 0.1）。
    for (let i = 0; i < 5; i++) {
      await recordEvidenceAsync(home, "agent", "bot-a", "success", { random: () => 0.99 });
    }
    const check = await checkPromotionAsync(home, "agent", "bot-a");
    expect(check.eligible).toBe(checkPromotion(home, "agent", "bot-a").eligible);
    if (check.eligible) {
      const promoted = await promoteSubjectAsync(home, "agent", "bot-a", "tester");
      expect(promoted.level).toBe("draft");
      expect(promoted.successes_at_level).toBe(0);
      const demoted = await demoteSubjectAsync(home, "agent", "bot-a", "readonly", "tester");
      expect(demoted.level).toBe("readonly");
      await expect(demoteSubjectAsync(home, "agent", "bot-a", "readonly", "tester"))
        .rejects.toThrow("只能降到比当前更低");
    }
    await expect(checkPromotionAsync(home, "agent", "ghost")).rejects.toThrow("还没登记");
    await expect(reviewSpotCheckAsync(home, "ev_nope", "approve", "tester"))
      .rejects.toThrow("不存在");
  } finally {
    cleanup(home);
  }
});

test("batch93: handleTrustAsync 与 handleTrust 文案/退出码等价", async () => {
  const home = tmpHome("nyra-b93-trust-cli-");
  const origWrite = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  let out = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stderr.write;
  try {
    expect(await handleTrustAsync(["register", "agent", "bot-b", "--yes"], home)).toBe(0);
    expect(out).toContain("已登记");
    out = "";
    expect(await handleTrustAsync(["list"], home)).toBe(0);
    expect(out).toContain("bot-b");
    out = "";
    expect(await handleTrustAsync(["check", "agent", "bot-b", "gmail_send"], home)).toBe(2);
    expect(out).toContain("拦截");
    out = "";
    expect(handleTrust(["show", "agent", "bot-b"], home)).toBe(0);
    expect(out).toContain("bot-b");
    expect(await handleTrustAsync([], home)).toBe(2);
    expect(await handleTrustAsync(["register", "agent", "bot-c"], home)).toBe(2); // 无 --yes
  } finally {
    process.stdout.write = origWrite;
    process.stderr.write = origErr;
    cleanup(home);
  }
});

test("batch93: proposeOptimizationAsync 回归账本 async 读 + 校验", async () => {
  const home = tmpHome("nyra-b93-opt-");
  try {
    await addRegressionCasesAsync(home, [{
      id: "rg_test000001", sourceRunId: "run-1", kind: "tool-failed",
      title: "工具失败样例", detail: "x", status: "open",
      createdAt: new Date().toISOString(),
    }]);
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", fromRegression: "rg_test000001",
    });
    expect(p.status).toBe("draft");
    expect(p.datasets.train).toContain("rg_test000001");
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", fromRegression: "rg_nope",
    })).rejects.toThrow("回归用例不存在");
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "x", trainCases: ["rg_nope"],
    })).rejects.toThrow("回归用例不存在");
  } finally {
    cleanup(home);
  }
});

test("batch93: completeResponsibilityAsync checker 门与人工确认门", async () => {
  const home = tmpHome("nyra-b93-resp-");
  try {
    writeFileSync(join(home, "done.txt"), "ok", "utf-8");
    const mk = (doneWhen: string[]): ResponsibilityData => ({
      responsibilities: [{
        id: "resp-1", name: "巡查", goal: "g", every_seconds: 3600,
        report: "on-finding", enabled: true,
        workdir: home, max_turns: 10, last_check: null, last_status: null,
        last_summary: null, owner: "owner", done_when: doneWhen,
        escalate_on: [], expires_at: null, status: "active",
        completed_at: null, expired_at: null,
      } as ResponsibilityData["responsibilities"][number]],
    });
    const ok = await completeResponsibilityAsync(mk(["file-exists:done.txt"]), "巡查",
      { home, workdir: home });
    expect(ok.responsibility.status).toBe("completed");
    expect(ok.results[0]!.passed).toBe(true);
    await expect(completeResponsibilityAsync(mk(["file-exists:missing.txt"]), "巡查",
      { home, workdir: home })).rejects.toThrow("验收未通过");
    await expect(completeResponsibilityAsync(mk(["纯文本标准"]), "巡查",
      { home, workdir: home })).rejects.toThrow("须人工确认");
    const human = await completeResponsibilityAsync(mk(["纯文本标准"]), "巡查",
      { home, workdir: home, confirmHuman: true });
    expect(human.humanConfirmed).toBe(true);
  } finally {
    cleanup(home);
  }
});
