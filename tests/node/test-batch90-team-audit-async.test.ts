// tests/node/test-batch90-team-audit-async.test.ts — 第 90 批子任务 C 守卫。
//
// 89 批登记残余收口（appendTeamAudit / checkAutoAllowed /
// teamHandover 共用核账本·契约层）：
//   - appendTeamAuditAsync：建目录与分段轮转追加走真 async IO，
//     team 四个 async 双生与 prepare 两处切走，同步版保留。
//   - checkAutoAllowedAsync：账本形态校验、用量/MCP 月合计、在途
//     预留走真 async IO，与同步版共用判定核心，校验顺序/文案/
//     fail-closed 逐字一致；planTeamDispatchAsync 切走。残余：
//     evaluateTieredCaps（costCaps）尚无 async 面，仍同步小段。
//   - teamHandover 共用核：包文件读写、changelog、审计在 async
//     双生里走真 async IO，判定核心（契约校验/打包/解析）共用
//     纯函数；残余：handoverContract get/link/check 与 beads
//     appendBead 尚无 async 原语，仍同步小段（不在本批所有权内）。
// 全部用临时 home，不调真模型、不联网。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSoul, saveSoul, setCharter } from "../../src/soul.ts";
import {
  addTeamMemberAsync, appendTeamAudit, appendTeamAuditAsync,
  createTeamAsync, dissolveTeamAsync, planTeamDispatchAsync,
  removeTeamMemberAsync, TEAM_AUDIT_FILE,
} from "../../src/team.ts";
import {
  ackHandoverAsync, listHandoversAsync, readHandoverAsync,
  resolveHandoverFile, resolveHandoverFileAsync, sendHandoverAsync,
} from "../../src/teamHandover.ts";
import { checkAutoAllowed, checkAutoAllowedAsync } from "../../src/governance.ts";
import { setCap } from "../../src/costCaps.ts";
import { UsageLedger, localDateString, monthKeyString } from "../../src/usageLedger.ts";
import { createHandoverContract, getHandoverContract } from "../../src/handoverContract.ts";
import { resolveBotComputer } from "../../src/bot/binding.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function makeSoul(home: string, agent: string): void {
  saveSoul(home, defaultSoul(agent));
  setCharter(home, agent, {
    own: agent, sources: ["任务板"], output: "以 `## 结论` 开头",
    approval: "对外发送前须人批", stop: "缺数据时停下问人",
  });
}

function auditKinds(home: string): string[] {
  const path = join(home, TEAM_AUDIT_FILE);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8").trim().split("\n").filter(Boolean)
    .map((line) => (JSON.parse(line) as { kind: string }).kind);
}

async function expectAutoEqual(home: string, agent: string) {
  const sync = checkAutoAllowed(home, agent);
  const asyncResult = await checkAutoAllowedAsync(home, agent);
  expect(asyncResult).toEqual(sync);
  return sync;
}

// ---- appendTeamAuditAsync ----

test("batch90: appendTeamAuditAsync 落盘与同步版同格式、写失败不抛错", async () => {
  const home = tmpHome("nyra-b90-audit-");
  appendTeamAudit(home, { kind: "sync_one", team_id: "team_0123456789ab" });
  await appendTeamAuditAsync(home, { kind: "async_one", team_id: "team_0123456789ab" });
  expect(auditKinds(home)).toEqual(["sync_one", "async_one"]);
  const rows = readFileSync(join(home, TEAM_AUDIT_FILE), "utf-8")
    .trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  for (const row of rows) {
    expect(typeof row["at"]).toBe("string");
    expect(row["team_id"]).toBe("team_0123456789ab");
  }
  if (process.platform !== "win32") {
    expect(statSync(join(home, TEAM_AUDIT_FILE)).mode & 0o777).toBe(0o600);
  }
  // 写失败（home 被占成文件）只警告不抛错，与同步版同口径。
  const homeFile = join(home, "not-a-dir");
  writeFileSync(homeFile, "x", "utf-8");
  await appendTeamAuditAsync(homeFile, { kind: "never" });
  appendTeamAudit(homeFile, { kind: "never" });
});

test("batch90: team async 双生审计走 async、plan 接单门走 async 判定", async () => {
  const home = tmpHome("nyra-b90-team-");
  for (const agent of ["chief1", "member1", "member2"]) makeSoul(home, agent);
  const team = await createTeamAsync(home, { name: "alpha", chief: "chief1", members: ["member1"] });
  await addTeamMemberAsync(home, team.id, "member2");
  await removeTeamMemberAsync(home, team.id, "member2");
  expect(auditKinds(home)).toEqual(["created", "member_added", "member_removed"]);

  const plan = await planTeamDispatchAsync(home, team.id, "做一件事");
  expect(plan.cap.allowed).toBe(true);

  // 参谋长当日花费触顶：async 接单门拒绝，文案与同步判定一致。
  setCap(home, "agent:chief1", { dayUsd: 0.5, reason: "测试" });
  new UsageLedger(home).recordDelta(
    { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, calls: 1 },
    null, 1.0, null, "test-model", new Date(), "chief1",
  );
  await expect(planTeamDispatchAsync(home, team.id, "再做一件事"))
    .rejects.toThrow("分派被分层上限拦住：分层成本上限已触顶");

  await dissolveTeamAsync(home, team.id);
  expect(auditKinds(home)).toEqual(["created", "member_added", "member_removed", "dissolved"]);
});

// ---- checkAutoAllowedAsync 等价 ----

test("batch90: checkAutoAllowedAsync 空账/用量+MCP 合计与同步版等价", async () => {
  const empty = tmpHome("nyra-b90-cap-empty-");
  expect((await expectAutoEqual(empty, "nyra")).allowed).toBe(true);

  const home = tmpHome("nyra-b90-cap-spent-");
  const month = monthKeyString();
  const usageRow = (m: string, spent: number) => JSON.stringify({
    date: localDateString(), month: m, prompt_tokens: 10, completion_tokens: 5,
    total_tokens: 15, calls: 1, spent_usd: spent, model: "test-model", agent: "nyra",
  });
  writeFileSync(
    join(home, "usage_daily.jsonl"),
    `${usageRow(month, 1.25)}\n${usageRow("2000-01", 9)}\n坏行\n`,
    "utf-8",
  );
  const now = new Date().toISOString();
  const mcpRow = (status: string, amount: number, id?: string) => JSON.stringify({
    ts: now, server: "srv", tool: "tool", estimate_usd: amount, status,
    total_usd_after: 0, ...(id ? { id } : {}),
  });
  writeFileSync(join(home, "mcp_spend.jsonl"), [
    mcpRow("called", 0.5),
    mcpRow("pending", 0.25, "p1"),
    mcpRow("called", 0.25, "p1"), // 与 pending 配对，只计一次
    mcpRow("pending", 3, "p2"),
    mcpRow("failed", 3, "p2"), // 冲正 pending，不计
    mcpRow("pending", 0.125), // 无 id pending 计入
    "坏行",
  ].join("\n") + "\n", "utf-8");
  const verdict = await expectAutoEqual(home, "nyra");
  expect(verdict.allowed).toBe(true);
  expect(verdict.monthSpentUsd).toBeCloseTo(1.25 + 0.5 + 0.25 + 0.125);
});

test("batch90: checkAutoAllowedAsync 坏行/账本形态 fail-closed 与同步版等价", async () => {
  // 坏行：没配上限不拦，配了上限无法证明未触顶不放行。
  const badLine = tmpHome("nyra-b90-cap-badline-");
  writeFileSync(join(badLine, "usage_daily.jsonl"), "坏行一行\n", "utf-8");
  expect((await expectAutoEqual(badLine, "nyra")).allowed).toBe(true);
  setCap(badLine, "agent:nyra", { dayUsd: 0.5, reason: "测试" });
  const denied = await expectAutoEqual(badLine, "nyra");
  expect(denied.allowed).toBe(false);
  expect(denied.reason).toContain("判定失败");
  expect(denied.reason).toContain("损坏");

  // 账本路径被占成目录：判定失败不接单（不抛错）。
  for (const file of ["usage_daily.jsonl", "mcp_spend.jsonl"]) {
    const home = tmpHome("nyra-b90-cap-dir-");
    mkdirSync(join(home, file));
    const verdict = await expectAutoEqual(home, "nyra");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain("不是普通文件");
  }

  // 用量账本是符号链接：同样判定失败。
  const linked = tmpHome("nyra-b90-cap-link-");
  const target = join(linked, "elsewhere.jsonl");
  writeFileSync(target, "", "utf-8");
  try {
    symlinkSync(target, join(linked, "usage_daily.jsonl"));
    const verdict = await expectAutoEqual(linked, "nyra");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain("不是普通文件");
  } catch { /* 平台不许建符号链接时跳过 */ }

  // 非法 agent id：分层判定抛错，fail-closed 形态一致。
  const invalid = await expectAutoEqual(tmpHome("nyra-b90-cap-agent-"), "!!bad id!!");
  expect(invalid.allowed).toBe(false);
  expect(invalid.reason).toContain("判定失败");
});

test("batch90: checkAutoAllowedAsync 触顶/在途预留/预算损坏与同步版等价", async () => {
  // 当日花费触顶。
  const capped = tmpHome("nyra-b90-cap-hit-");
  setCap(capped, "agent:nyra", { dayUsd: 0.5, reason: "测试" });
  new UsageLedger(capped).recordDelta(
    { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, calls: 1 },
    null, 1.0, null, "test-model", new Date(), "nyra",
  );
  const hit = await expectAutoEqual(capped, "nyra");
  expect(hit.allowed).toBe(false);
  expect(hit.reason).toContain("分层成本上限已触顶");

  // 在途预留占日上限：没落账也触顶；过期预留不拦路。
  const reserved = tmpHome("nyra-b90-cap-reserved-");
  setCap(reserved, "agent:nyra", { dayUsd: 0.5, reason: "测试" });
  const reservation = (expiresAt: string) => ({
    version: 1,
    reservations: [{
      id: "rsv_test", owner: "run-1", amountUsd: 1.0, reason: "manual",
      bindingScope: null, createdAt: new Date().toISOString(), expiresAt,
      pid: null, status: "reserved", settledUsd: null,
    }],
  });
  writeFileSync(
    join(reserved, "budget-ledger.json"),
    JSON.stringify(reservation(new Date(Date.now() + 3_600_000).toISOString())),
    "utf-8",
  );
  expect((await expectAutoEqual(reserved, "nyra")).allowed).toBe(false);
  writeFileSync(
    join(reserved, "budget-ledger.json"),
    JSON.stringify(reservation(new Date(Date.now() - 3_600_000).toISOString())),
    "utf-8",
  );
  expect((await expectAutoEqual(reserved, "nyra")).allowed).toBe(true);

  // 预算账本损坏/格式无效：先备份再判定失败，文案一致。
  for (const body of ["{bad json", JSON.stringify({ version: 2, reservations: [] })]) {
    const home = tmpHome("nyra-b90-cap-budget-");
    writeFileSync(join(home, "budget-ledger.json"), body, "utf-8");
    const verdict = await expectAutoEqual(home, "nyra");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain("判定失败");
    expect(verdict.reason).toContain("budget-ledger.json");
  }
});

test("batch90: checkAutoAllowedAsync 分段账本归档段+清单缺段与同步版等价", async () => {
  const home = tmpHome("nyra-b90-cap-segments-");
  const month = monthKeyString();
  const usageRow = (spent: number) => JSON.stringify({
    date: localDateString(), month, prompt_tokens: 10, completion_tokens: 5,
    total_tokens: 15, calls: 1, spent_usd: spent, model: "test-model", agent: "nyra",
  });
  writeFileSync(join(home, "usage_daily.jsonl.000001"), `${usageRow(2)}\n`, "utf-8");
  writeFileSync(join(home, "usage_daily.jsonl"), `${usageRow(3)}\n`, "utf-8");
  // 清单记了 000001（在）与 000002（缺段，计坏行）。
  writeFileSync(join(home, "usage_daily.jsonl.manifest.jsonl"), [
    JSON.stringify({ segment: "usage_daily.jsonl.000001" }),
    JSON.stringify({ segment: "usage_daily.jsonl.000002" }),
  ].join("\n") + "\n", "utf-8");
  const verdict = await expectAutoEqual(home, "nyra");
  expect(verdict.allowed).toBe(true);
  expect(verdict.monthSpentUsd).toBeCloseTo(5);
  setCap(home, "agent:nyra", { dayUsd: 100, reason: "测试" });
  const denied = await expectAutoEqual(home, "nyra");
  expect(denied.allowed).toBe(false);
  expect(denied.reason).toContain("1 行损坏");
});

// ---- teamHandover 共用核 async ----

test("batch90: handover async 文件打包/契约验收/审计与同步口径一致", async () => {
  const home = tmpHome("nyra-b90-handover-");
  makeSoul(home, "from1");
  makeSoul(home, "to1");
  const fromWorkdir = resolveBotComputer(home, "from1")!.workdir;
  mkdirSync(fromWorkdir, { recursive: true });
  writeFileSync(join(fromWorkdir, "report.md"), "报告正文\n", "utf-8");

  const contract = createHandoverContract(home, {
    from: "from1", to: "to1", task: "写报告",
    deliverables: [{ id: "report", path: "report.md", description: "报告" }],
    checks: [{ id: "exists", label: "报告存在", checker: "file-exists:report.md" }],
  });
  const pkg = await sendHandoverAsync(home, {
    from: "from1", to: "to1", task: "请看报告",
    files: ["report.md"], contractId: contract.id,
  });
  expect(pkg.files).toHaveLength(1);
  expect(pkg.files[0]!.content).toBe("报告正文\n");
  expect(pkg.contract_id).toBe(contract.id);
  expect(getHandoverContract(home, contract.id)?.packageId).toBe(pkg.id);
  expect(await listHandoversAsync(home, "to1", "inbox")).toHaveLength(1);
  expect((await readHandoverAsync(home, "to1", pkg.id)).box).toBe("inbox");

  const accepted = await ackHandoverAsync(home, "to1", pkg.id);
  expect(accepted.status).toBe("accepted");
  expect(getHandoverContract(home, contract.id)?.status).toBe("accepted");
  expect(auditKinds(home)).toEqual(["handover_sent", "handover_accepted"]);

  // 文件校验文案与同步版逐字一致（不存在/越界/符号链接）。
  await expect(sendHandoverAsync(home, { from: "from1", to: "to1", task: "x", files: ["nope.md"] }))
    .rejects.toThrow("交接文件不存在：nope.md");
  await expect(resolveHandoverFileAsync(fromWorkdir, "../escape.md"))
    .rejects.toThrow("交接文件越界");
  expect(() => resolveHandoverFile(fromWorkdir, "../escape.md")).toThrow("交接文件越界");
  try {
    symlinkSync(join(fromWorkdir, "report.md"), join(fromWorkdir, "link.md"));
    await expect(resolveHandoverFileAsync(fromWorkdir, "link.md"))
      .rejects.toThrow("交接文件是符号链接");
  } catch { /* 平台不许建符号链接时跳过 */ }
});

test("batch90: handover async 契约打回保持 sent、审计记 sent_back", async () => {
  const home = tmpHome("nyra-b90-handover-back-");
  makeSoul(home, "from1");
  makeSoul(home, "to1");
  const contract = createHandoverContract(home, {
    from: "from1", to: "to1", task: "写报告",
    deliverables: [{ id: "report", path: "missing.md", description: "报告" }],
    checks: [{ id: "exists", label: "报告存在", checker: "file-exists:missing.md" }],
  });
  const pkg = await sendHandoverAsync(home, {
    from: "from1", to: "to1", task: "请看报告", contractId: contract.id,
  });
  await expect(ackHandoverAsync(home, "to1", pkg.id)).rejects.toThrow("打回");
  expect((await readHandoverAsync(home, "to1", pkg.id)).pkg.status).toBe("sent");
  expect(auditKinds(home)).toEqual(["handover_sent", "handover_contract_sent_back"]);
});

// ---- 生产调用已切 / 残余钉死 ----

test("batch90: async 调用方已切、同步版保留、残余计数钉死", () => {
  const team = read("src/team.ts");
  expect(team).toContain("export function appendTeamAudit(");
  expect(team).toContain("export async function appendTeamAuditAsync(");
  // 同步：定义 + 同步四件内部；async：定义 + 双生四处 + prepare 两处。
  expect(count(team, "appendTeamAudit")).toBe(5);
  expect(count(team, "appendTeamAuditAsync")).toBe(7);
  // checkAutoAllowed：同步 plan 一处；async plan 一处。
  expect(count(team, "checkAutoAllowed")).toBe(1);
  expect(count(team, "checkAutoAllowedAsync")).toBe(1);
  expect(team).toContain("const cap = await checkAutoAllowedAsync(home, team.chief);");

  const governance = read("src/governance.ts");
  expect(governance).toContain("export function checkAutoAllowed(");
  expect(governance).toContain("export async function checkAutoAllowedAsync(");
  // 第 91 批：checkAutoAllowedAsync 已切 evaluateTieredCapsAsync，
  // 同步 evaluateTieredCaps 只剩同步版一处调用。
  expect(count(governance, "evaluateTieredCaps")).toBe(1);
  expect(count(governance, "evaluateTieredCapsAsync")).toBe(1);

  const handover = read("src/teamHandover.ts");
  for (const name of ["sendHandover", "listHandovers", "readHandover", "ackHandover"]) {
    expect(handover, name).toContain(`export function ${name}(`);
    expect(handover, `${name}Async`).toContain(`export async function ${name}Async(`);
  }
  // 审计：同步 send/ack 两处；async send/ack 两处（import 不计）。
  expect(count(handover, "appendTeamAudit")).toBe(3);
  expect(count(handover, "appendTeamAuditAsync")).toBe(3);
  // 第 91 批：契约/beads async 双生已备、async 面全切，
  // 同步名只剩同步四件共用核各一处。
  expect(count(handover, "getHandoverContract")).toBe(1);
  expect(count(handover, "linkHandoverPackage")).toBe(1);
  expect(count(handover, "checkHandoverContract")).toBe(1);
  expect(count(handover, "appendBead")).toBe(1);
});
