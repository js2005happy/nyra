// tests/node/test-batch91-caps-handover-lease.test.ts — 第 91 批子任务 C 守卫。
//
// 90 批登记三处同步小段收口：
//   - evaluateTieredCapsAsync（costCaps）：caps/用量账本走真 async IO，
//     与同步版共用判定核心，文案/fail-closed 逐字一致；
//     governance checkAutoAllowedAsync 切走。
//   - handoverContract get/link/check（及 create/list/resolve/close）
//     与 beads appendBead（及 get/list）async 双生：账本/审计/交付物
//     核对走真 async IO，写面套契约账本锁；teamHandover async 双生、
//     handoverCli、peer 切走。残余：checker 注册表与信任阶梯尚无
//     async 原语，check 两小段仍同步（登记在 handoverContract.ts）。
//   - acquireTeamLeaseAsync（teamLease）：团队校验/账本/证据事件走
//     async 面，临界区与同步版同一把目录锁；team 分派两处与 CLI
//     lead acquire 切走。残余：release/transfer/get 尚无 async 双生。
// 同步版全部保留并标 @deprecated。全部用临时 home，不调模型、不联网。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSoul, saveSoul, setCharter } from "../../src/soul.ts";
import { createTeam } from "../../src/team.ts";
import {
  evaluateTieredCaps, evaluateTieredCapsAsync, setCap, CostCapsError,
} from "../../src/costCaps.ts";
import { checkAutoAllowed, checkAutoAllowedAsync } from "../../src/governance.ts";
import { UsageLedger, localDateString, monthKeyString } from "../../src/usageLedger.ts";
import {
  createHandoverContract, createHandoverContractAsync,
  getHandoverContract, getHandoverContractAsync,
  listHandoverContractsAsync, linkHandoverPackage, linkHandoverPackageAsync,
  checkHandoverContract, checkHandoverContractAsync,
  resolveHandoverContractAsync, closeHandoverContractAsync,
  HandoverContractError,
} from "../../src/handoverContract.ts";
import {
  appendBead, appendBeadAsync, getBeadAsync, listBeads, listBeadsAsync,
} from "../../src/beads.ts";
import {
  acquireTeamLease, acquireTeamLeaseAsync, getTeamLease, TeamLeaseError,
} from "../../src/teamLease.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function recordUsage(home: string, agent: string | null, tokens: number, spentUsd: number | null): void {
  const ledger = new UsageLedger(home);
  const snap = {
    calls: 1, reported_calls: 1, missing_calls: 0,
    prompt_tokens: tokens, completion_tokens: 0, total_tokens: tokens,
    prompt_samples: 0, completion_samples: 0, total_samples: 0,
    last_prompt_tokens: tokens, context_window_tokens: null, context_remaining_tokens: null,
  };
  ledger.recordDelta(snap as never, null, spentUsd, null, "fake-1", new Date(), agent);
}

function makeSoul(home: string, agent: string): void {
  saveSoul(home, defaultSoul(agent));
  setCharter(home, agent, {
    own: "负责写周报", sources: ["任务板"], output: "以 `## 结论` 开头",
    approval: "对外发送前须人批", stop: "缺关键数据时停下问人",
  });
}

function makeContractInput(over: Record<string, unknown> = {}) {
  return {
    from: "worker", to: "chief", task: "写周报",
    deliverables: [{ id: "report", path: "report.md", description: "周报" }],
    checks: [{ id: "exists", label: "报告存在", checker: "file-exists:report.md" }],
    ...over,
  } as Parameters<typeof createHandoverContract>[1];
}

// ---- evaluateTieredCapsAsync ----

test("batch91: evaluateTieredCapsAsync 与同步版逐项等价（触顶/告警/未归属/进行中）", async () => {
  const home = tmpHome("nyra-b91-caps-");
  try {
    recordUsage(home, "bot-a", 150, 0.03);
    recordUsage(home, "bot-b", 10, 0.01);
    recordUsage(home, null, 70, 0.02);
    setCap(home, "agent:bot-a", { dayUsd: 1, dayTokens: 100, reason: "测试" });
    const sync = evaluateTieredCaps(home, { agent: "bot-a" });
    expect(sync.allowed).toBe(false);
    expect(await evaluateTieredCapsAsync(home, { agent: "bot-a" })).toEqual(sync);
    expect(sync.unattributedTokens).toBe(70);
    // 进行中花费与未设上限 agent 同样等价。
    expect(await evaluateTieredCapsAsync(home, { agent: "bot-a", inProgressUsd: 2, inProgressTokens: 5 }))
      .toEqual(evaluateTieredCaps(home, { agent: "bot-a", inProgressUsd: 2, inProgressTokens: 5 }));
    expect(await evaluateTieredCapsAsync(home, { agent: "bot-b" }))
      .toEqual(evaluateTieredCaps(home, { agent: "bot-b" }));
    // 80% 告警层等价。
    const home2 = tmpHome("nyra-b91-caps-");
    try {
      recordUsage(home2, "bot-a", 85, 0.85);
      setCap(home2, "agent:bot-a", { dayUsd: 1, dayTokens: 100, reason: "测试" });
      const warn = evaluateTieredCaps(home2, { agent: "bot-a" });
      expect(warn.warnings.length).toBe(2);
      expect(await evaluateTieredCapsAsync(home2, { agent: "bot-a" })).toEqual(warn);
    } finally { rmSync(home2, { recursive: true, force: true }); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: evaluateTieredCapsAsync 读归档段与坏行口径同同步版", async () => {
  const home = tmpHome("nyra-b91-caps-seg-");
  try {
    const day = localDateString();
    const month = monthKeyString();
    const line = (agent: string | null, tokens: number, spent: number | null) => JSON.stringify({
      date: day, month, prompt_tokens: tokens, completion_tokens: 0,
      total_tokens: tokens, calls: 1, spent_usd: spent, model: "fake-1", agent,
    });
    writeFileSync(join(home, "usage_daily.jsonl.000001"),
      [line("bot-a", 60, 0.6), "不是 json", line(null, 5, 0.05)].join("\n") + "\n");
    writeFileSync(join(home, "usage_daily.jsonl"),
      [line("bot-a", 50, 0.5), JSON.stringify({ date: 1, month })].join("\n") + "\n");
    setCap(home, "agent:bot-a", { dayUsd: 1, reason: "测试" });
    const sync = evaluateTieredCaps(home, { agent: "bot-a" });
    expect(sync.allowed).toBe(false);
    expect(sync.unattributedTokens).toBe(5);
    expect(await evaluateTieredCapsAsync(home, { agent: "bot-a" })).toEqual(sync);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: evaluateTieredCapsAsync 非法 agent / caps 损坏 / 符号链接 fail-closed 同同步版", async () => {
  const home = tmpHome("nyra-b91-caps-err-");
  try {
    expect(() => evaluateTieredCaps(home, { agent: "BAD ID" })).toThrow(CostCapsError);
    await expect(evaluateTieredCapsAsync(home, { agent: "BAD ID" }))
      .rejects.toThrow("判定分层上限须给合法的 agent id");
    writeFileSync(join(home, "cost-caps.json"), "{坏了");
    expect(() => evaluateTieredCaps(home, { agent: "bot-a" })).toThrow("cost-caps.json 损坏，已备份");
    await expect(evaluateTieredCapsAsync(home, { agent: "bot-a" }))
      .rejects.toThrow("cost-caps.json 损坏，已备份，请检查后恢复");
    if (process.platform !== "win32") {
      const home2 = tmpHome("nyra-b91-caps-link-");
      try {
        writeFileSync(join(home2, "real.json"), JSON.stringify({ version: 1, caps: [], agentTeams: {}, relaxations: [] }));
        symlinkSync(join(home2, "real.json"), join(home2, "cost-caps.json"));
        expect(() => evaluateTieredCaps(home2, { agent: "bot-a" })).toThrow("不能是符号链接");
        await expect(evaluateTieredCapsAsync(home2, { agent: "bot-a" })).rejects.toThrow("不能是符号链接");
      } finally { rmSync(home2, { recursive: true, force: true }); }
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: checkAutoAllowedAsync 分层触顶与同步版等价（async 链已切）", async () => {
  const home = tmpHome("nyra-b91-auto-");
  try {
    recordUsage(home, "bot-a", 150, 0.03);
    setCap(home, "agent:bot-a", { dayTokens: 100, reason: "测试" });
    const sync = checkAutoAllowed(home, "bot-a");
    expect(sync.allowed).toBe(false);
    expect(await checkAutoAllowedAsync(home, "bot-a")).toEqual(sync);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- handoverContract / beads async ----

test("batch91: 契约 create/get/list/link async 与同步版等价、并发挂包只有一个赢", async () => {
  const home = tmpHome("nyra-b91-contract-");
  try {
    const contract = await createHandoverContractAsync(home, makeContractInput());
    expect(contract.status).toBe("pending");
    expect(await getHandoverContractAsync(home, contract.id)).toEqual(getHandoverContract(home, contract.id));
    expect((await listHandoverContractsAsync(home, { status: "pending" })).map((c) => c.id)).toEqual([contract.id]);
    expect(await getHandoverContractAsync(home, "hc_missing")).toBeNull();
    const results = await Promise.allSettled([
      linkHandoverPackageAsync(home, contract.id, "ho_aaaaaaaaaaaa"),
      linkHandoverPackageAsync(home, contract.id, "ho_bbbbbbbbbbbb"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(results.filter((r) => r.status === "rejected").length).toBe(1);
    const linked = await getHandoverContractAsync(home, contract.id);
    expect(["ho_aaaaaaaaaaaa", "ho_bbbbbbbbbbbb"]).toContain(linked?.packageId);
    await expect(linkHandoverPackageAsync(home, contract.id, "ho_cccccccccccc"))
      .rejects.toThrow("一份契约只挂一个包");
    await expect(linkHandoverPackageAsync(home, "hc_missing", "ho_cccccccccccc"))
      .rejects.toThrow("找不到交接契约 hc_missing");
    // 同步版读到 async 写的账本（同格式互通）。
    expect(getHandoverContract(home, contract.id)?.packageId).toBe(linked?.packageId);
    const audit = readFileSync(join(home, "handover-contract-audit.jsonl"), "utf-8");
    expect(audit).toContain("contract_created");
    expect(audit).toContain("contract_linked");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: checkHandoverContractAsync 接受/打回/停下与同步版等价", async () => {
  for (const mode of ["accepted", "sent-back", "stopped"] as const) {
    const homes = [tmpHome("nyra-b91-check-sync-"), tmpHome("nyra-b91-check-async-")];
    try {
      const results = [];
      for (const [i, home] of homes.entries()) {
        writeFileSync(join(home, "config.json"), JSON.stringify({ trust_ladder: { spot_check_rate: 0 } }));
        const work = join(home, "work");
        mkdirSync(work, { recursive: true });
        if (mode === "accepted") writeFileSync(join(work, "report.md"), "周报正文\n");
        const contract = createHandoverContract(home, makeContractInput(
          mode === "stopped" ? { maxRounds: 0 } : {},
        ));
        const r = i === 0
          ? checkHandoverContract(home, contract.id, { workdir: work })
          : await checkHandoverContractAsync(home, contract.id, { workdir: work });
        results.push(r);
        expect(r.verdict).toBe(mode);
        expect(r.trustRecorded).toBe(false);
      }
      const norm = (s: string) => s.replace(/hc_[0-9a-f]+/g, "hc_ID");
      expect(norm(results[1]!.text)).toBe(norm(results[0]!.text));
      expect(results[1]!.attempt.items).toEqual(results[0]!.attempt.items);
      expect(results[1]!.contract.status).toBe(results[0]!.contract.status);
      expect(results[1]!.contract.roundsUsed).toBe(results[0]!.contract.roundsUsed);
    } finally {
      for (const h of homes) rmSync(h, { recursive: true, force: true });
    }
  }
});

test("batch91: check async 并发验收轮次不重叠、resolve/close async 口径同同步版", async () => {
  const home = tmpHome("nyra-b91-check-conc-");
  try {
    writeFileSync(join(home, "config.json"), JSON.stringify({ trust_ladder: { spot_check_rate: 0 } }));
    const work = join(home, "work");
    mkdirSync(work, { recursive: true });
    const contract = await createHandoverContractAsync(home, makeContractInput({ maxRounds: 5 }));
    const [r1, r2] = await Promise.all([
      checkHandoverContractAsync(home, contract.id, { workdir: work }),
      checkHandoverContractAsync(home, contract.id, { workdir: work }),
    ]);
    expect([r1.attempt.round, r2.attempt.round].sort()).toEqual([1, 2]);
    expect((await getHandoverContractAsync(home, contract.id))?.attempts.length).toBe(2);
    await expect(resolveHandoverContractAsync(home, contract.id, "cli"))
      .rejects.toThrow("只有“已停下等人”的才能 resolve");
    const closed = await closeHandoverContractAsync(home, contract.id, "cli");
    expect(closed.status).toBe("closed");
    await expect(closeHandoverContractAsync(home, contract.id, "cli")).rejects.toThrow("不能再放弃");
    await expect(checkHandoverContractAsync(home, contract.id, { workdir: work }))
      .rejects.toThrow(HandoverContractError);
    await expect(checkHandoverContractAsync(home, "hc_missing", { workdir: work }))
      .rejects.toThrow("找不到交接契约 hc_missing");
    const pending = await createHandoverContractAsync(home, makeContractInput());
    await expect(checkHandoverContractAsync(home, pending.id, { workdir: join(home, "nope") }))
      .rejects.toThrow("工作目录不存在");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: 契约账本损坏 async 先备份再抛错同同步版", async () => {
  const home = tmpHome("nyra-b91-contract-corrupt-");
  try {
    writeFileSync(join(home, "handover-contracts.json"), "{坏了");
    await expect(getHandoverContractAsync(home, "hc_x")).rejects.toThrow("交接契约账本损坏，已备份到");
    expect(existsSync(join(home, "handover-contracts.json"))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: beads append/get/list async 与同步版互通、损坏行跳过", async () => {
  const home = tmpHome("nyra-b91-beads-");
  try {
    const a = appendBead(home, {
      kind: "ask", to: "peer-a", run_id: null, peer_run_id: null,
      content_hash: "abc123abc123", status: "answered",
    });
    const b = await appendBeadAsync(home, {
      kind: "handoff", to: "peer-b", run_id: "run-1", peer_run_id: null,
      content_hash: "def456def456", status: "sent",
    });
    expect(b.from).toBe("local");
    expect((await listBeadsAsync(home)).map((e) => e.id)).toEqual([a.id, b.id]);
    expect(listBeads(home).map((e) => e.id)).toEqual([a.id, b.id]);
    expect((await getBeadAsync(home, b.id))?.to).toBe("peer-b");
    expect(await getBeadAsync(home, "bead-missing")).toBeNull();
    // 并发追加不丢行。
    await Promise.all(Array.from({ length: 8 }, (_, i) => appendBeadAsync(home, {
      kind: "ask", to: `peer-${i}`, run_id: null, peer_run_id: null,
      content_hash: `hash${i}hash${i}ha`, status: "answered",
    })));
    expect((await listBeadsAsync(home)).length).toBe(10);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 90_000); // 同 batch92 锁并发：Windows 慢盘防单测 30s 上限

// ---- acquireTeamLeaseAsync ----

test("batch91: acquireTeamLeaseAsync 参谋长/续期/过期纪元与同步版互通", async () => {
  const home = tmpHome("nyra-b91-lease-");
  try {
    makeSoul(home, "chief-a");
    makeSoul(home, "bot-a");
    const team = createTeam(home, { name: "squad-a", chief: "chief-a", members: ["bot-a"] });
    const denied = await acquireTeamLeaseAsync(home, team.id, "bot-a");
    expect(denied.granted).toBe(false);
    if (!denied.granted) expect(denied.reason).toContain("只给参谋长 chief-a");
    await expect(acquireTeamLeaseAsync(home, "team_missing", "chief-a"))
      .rejects.toThrow(TeamLeaseError);
    const first = await acquireTeamLeaseAsync(home, team.id, "chief-a");
    expect(first.granted).toBe(true);
    if (first.granted) expect(first.lease.epoch).toBe(1);
    // 同步版续期读到 async 写的租约，纪元不变。
    const renewed = acquireTeamLease(home, team.id, "chief-a");
    expect(renewed.granted).toBe(true);
    if (renewed.granted) expect(renewed.lease.epoch).toBe(1);
    // 过期后 async 重拿纪元 +1。
    const path = join(home, "team-leases.json");
    const store = JSON.parse(readFileSync(path, "utf-8")) as { leases: { expiresAt: string }[] };
    store.leases[0]!.expiresAt = new Date(Date.now() - 1000).toISOString();
    writeFileSync(path, JSON.stringify(store, null, 2));
    expect(getTeamLease(home, team.id)).toBeNull();
    const again = await acquireTeamLeaseAsync(home, team.id, "chief-a");
    expect(again.granted).toBe(true);
    if (again.granted) expect(again.lease.epoch).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch91: acquireTeamLeaseAsync 并发同参谋长纪元一致、stale 锁回收", async () => {
  const home = tmpHome("nyra-b91-lease-conc-");
  try {
    makeSoul(home, "chief-a");
    makeSoul(home, "bot-a");
    const team = createTeam(home, { name: "squad-a", chief: "chief-a", members: ["bot-a"] });
    const [r1, r2] = await Promise.all([
      acquireTeamLeaseAsync(home, team.id, "chief-a"),
      acquireTeamLeaseAsync(home, team.id, "chief-a"),
    ]);
    expect(r1.granted && r2.granted).toBe(true);
    if (r1.granted && r2.granted) expect(r1.lease.epoch).toBe(r2.lease.epoch);
    // 死进程留下的 stale 锁被回收，不卡死 async 申请。
    const lockDir = join(home, ".team-leases-ledger.lock");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"),
      JSON.stringify({ pid: 999999, createdAt: Date.now() - 60_000, token: "stale" }));
    const after = await acquireTeamLeaseAsync(home, team.id, "chief-a");
    expect(after.granted).toBe(true);
    expect(existsSync(lockDir)).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- 生产调用已切 / 同步版保留 / 残余钉死 ----

test("batch91: async 调用方已切、同步版标 deprecated、残余登记钉死", () => {
  const governance = read("src/governance.ts");
  expect(governance).toContain("await evaluateTieredCapsAsync(home,");
  expect(governance).not.toContain("evaluateTieredCaps（costCaps）尚无 async");

  const team = read("src/team.ts");
  expect(team).toContain("await acquireTeamLeaseAsync(home, plan.team.id, plan.chief)");
  expect(team).toContain("await acquireTeamLeaseAsync(home, team.id, as)");
  expect(team).not.toContain("租约仍同步小写");

  const handover = read("src/teamHandover.ts");
  expect(handover).toContain("await getHandoverContractAsync(home, input.contractId)");
  expect(handover).toContain("await linkHandoverPackageAsync(home, contractId, pkg.id)");
  expect(handover).toContain("await checkHandoverContractAsync(home, contractId,");
  expect(handover).toContain("await appendBeadAsync(home,");
  expect(handover).not.toContain("尚无\n// async 原语");

  const cli = read("src/handoverCli.ts");
  expect(cli).toContain("await checkHandoverContractAsync(resolvedHome, id,");
  expect(cli).not.toContain("readFileSync");

  const peer = read("src/peer.ts");
  expect(peer).toContain("await appendBeadAsync(home,");
  expect(peer).not.toContain("appendBead(home,");

  for (const [file, names] of [
    ["src/costCaps.ts", ["evaluateTieredCaps"]],
    ["src/handoverContract.ts", ["createHandoverContract", "getHandoverContract", "linkHandoverPackage", "checkHandoverContract"]],
    ["src/beads.ts", ["appendBead"]],
    ["src/teamLease.ts", ["acquireTeamLease"]],
  ] as const) {
    const src = read(file);
    expect(src, file).toContain("node:fs/promises");
    for (const name of names) {
      expect(src, name).toContain(`export function ${name}(`);
      expect(src, `${name}Async`).toContain(`export async function ${name}Async(`);
      expect(src, `${name} deprecated`).toContain(`async 路径改用 ${name}Async`);
    }
  }
  // 残余登记更新（第 92 批）：租约 release/transfer/get 已补 async
  // 双生（守卫见 batch92）；checker/信任阶梯原语亦已补，handover
  // 调用点切换归并行子任务，此处只钉租约面。
  expect(read("src/teamLease.ts")).not.toContain("release/transfer/get 尚无 async 双生");
  expect(read("src/teamLease.ts")).toContain("export async function releaseTeamLeaseAsync(");
});
