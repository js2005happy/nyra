// tests/node/test-batch92-contract-write-race.test.ts — 第 92 批子任务 D 守卫。
//
// 91 批登记残余：handoverContract async 写面套契约账本目录锁、
// 同步写者不取锁，sync/async 并发写可能竞态丢更新。本批同步
// 写者（create/link/check/resolve/close 与整表 save/审计 append
// 独立调用）取同一把 .handover-contracts.lock；同进程门闸口径
// 同 vault 第 87 批：
//   - async 持锁时同步面立即明示放弃，不同步等待堵事件循环、
//     不误报另一进程、账本不被写坏；审计 append 返回 false；
//   - 同步持锁时 async 面 FIFO 有界排队，释放转交唤醒；
//     同步重入立即明示不可重入；
//   - 混合并发不丢更新；跨进程仍靠同一把目录锁（活进程占用
//     有界等待、stale 回收）；超时文案 sync/async 一致区分
//     同进程占用/遗留锁目录/另一进程。
// 持锁场景用 ForTests seam 确定性构造，不靠时序竞态。
// 同步版全部保留。全部用临时 home，不调模型、不联网。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
  HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS,
  appendHandoverContractAudit, appendHandoverContractAuditAsync,
  checkHandoverContract, checkHandoverContractAsync,
  closeHandoverContract, createHandoverContract, createHandoverContractAsync,
  getHandoverContract, holdHandoverContractLockAsyncForTests,
  holdHandoverContractLockSyncForTests, linkHandoverPackage,
  listHandoverContracts, loadHandoverContractStore, resolveHandoverContract,
  saveHandoverContractStore,
} from "../../src/handoverContract.ts";
import { FileLockError } from "../../src/fileLock.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function makeInput(task = "写周报") {
  return {
    from: "worker", to: "chief", task,
    deliverables: [{ id: "report", path: "report.md", description: "周报" }],
    checks: [{ id: "exists", label: "报告存在", checker: "file-exists:report.md" }],
  } as Parameters<typeof createHandoverContract>[1];
}

test("batch92: async 持锁时同步写者全部立即明示放弃，账本不变、释放后可写", async () => {
  const home = tmpHome("nyra-b92-async-hold-");
  try {
    writeFileSync(join(home, "config.json"), JSON.stringify({ trust_ladder: { spot_check_rate: 0 } }));
    const work = join(home, "work");
    mkdirSync(work, { recursive: true });
    const contract = createHandoverContract(home, makeInput());
    const auditBefore = readFileSync(join(home, "handover-contract-audit.jsonl"), "utf-8");

    const release = await holdHandoverContractLockAsyncForTests(home);
    try {
      const started = Date.now();
      const attempts: Array<() => unknown> = [
        () => createHandoverContract(home, makeInput("另一份")),
        () => linkHandoverPackage(home, contract.id, "ho_aaaaaaaaaaaa"),
        () => checkHandoverContract(home, contract.id, { workdir: work }),
        () => resolveHandoverContract(home, contract.id, "cli"),
        () => closeHandoverContract(home, contract.id, "cli"),
        () => saveHandoverContractStore(home, { version: 1, contracts: [] }),
      ];
      for (const attempt of attempts) {
        let caught: unknown = null;
        try { attempt(); } catch (err) { caught = err; }
        expect(caught).toBeInstanceOf(FileLockError);
        expect((caught as Error).message).toContain("同进程异步操作占用");
        expect((caught as Error).message).toContain("已立即放弃");
        expect((caught as Error).message).not.toContain("另一进程");
      }
      // 立即放弃，不是等满 10 秒超时（5 秒上界只作宽松判别）。
      expect(Date.now() - started).toBeLessThan(5_000);
      // 审计 append 拿不到锁按写失败返回 false，不假装记上。
      expect(appendHandoverContractAudit(home, { action: "should_not_land" })).toBe(false);
      // 账本与审计都没被同步面写动。
      const after = getHandoverContract(home, contract.id);
      expect(after?.status).toBe("pending");
      expect(after?.packageId).toBeNull();
      expect(after?.attempts.length).toBe(0);
      expect(listHandoverContracts(home).length).toBe(1);
      expect(readFileSync(join(home, "handover-contract-audit.jsonl"), "utf-8")).toBe(auditBefore);
    } finally {
      await release();
    }
    // 释放后同步面照常写。
    expect(linkHandoverPackage(home, contract.id, "ho_aaaaaaaaaaaa").packageId).toBe("ho_aaaaaaaaaaaa");
    expect(appendHandoverContractAudit(home, { action: "after_release" })).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: 同步持锁时 async 写者 FIFO 排队转交，同步重入立即明示", async () => {
  const home = tmpHome("nyra-b92-sync-hold-");
  try {
    const release = holdHandoverContractLockSyncForTests(home);
    const order: string[] = [];
    const first = createHandoverContractAsync(home, makeInput("甲")).then((c) => { order.push(c.task); return c; });
    const second = createHandoverContractAsync(home, makeInput("乙")).then((c) => { order.push(c.task); return c; });
    const appended = appendHandoverContractAuditAsync(home, { action: "queued" });
    // 同步重入立即明示不可重入，不等满超时。
    expect(() => createHandoverContract(home, makeInput("丙"))).toThrow("锁不可重入");
    expect(() => saveHandoverContractStore(home, { version: 1, contracts: [] })).toThrow(FileLockError);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(order).toEqual(["甲", "乙"]);
    expect(a.id).not.toBe(b.id);
    expect(await appended).toBe(true);
    expect(listHandoverContracts(home).length).toBe(2);
    expect(existsSync(join(home, ".handover-contracts.lock"))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: sync/async 混合并发不丢更新（同步面明示放弃后重试）", async () => {
  const home = tmpHome("nyra-b92-mixed-");
  try {
    const pending = Array.from({ length: 8 }, (_, i) =>
      createHandoverContractAsync(home, makeInput(`任务${i}`)));
    // async 临界区/队列在途时同步面明示放弃，不插队丢更新。
    expect(() => createHandoverContract(home, makeInput("同步一份")))
      .toThrow("同进程异步操作占用");
    const created = await Promise.all(pending);
    const syncOne = createHandoverContract(home, makeInput("同步一份"));
    const all = listHandoverContracts(home);
    expect(all.length).toBe(9);
    expect(new Set(all.map((c) => c.id)).size).toBe(9);
    expect(all.map((c) => c.id)).toContain(syncOne.id);
    for (const c of created) expect(all.map((x) => x.id)).toContain(c.id);
    const audit = readFileSync(join(home, "handover-contract-audit.jsonl"), "utf-8")
      .split("\n").filter((l) => l.includes("contract_created"));
    expect(audit.length).toBe(9);
    expect(loadHandoverContractStore(home).contracts.length).toBe(9);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 90_000); // 同 batch92 锁并发：Windows 慢盘防单测 30s 上限

test("batch92: check 同步面与 async 面串行，轮次不重叠、attempt 不丢", async () => {
  const home = tmpHome("nyra-b92-check-");
  try {
    writeFileSync(join(home, "config.json"), JSON.stringify({ trust_ladder: { spot_check_rate: 0 } }));
    const work = join(home, "work");
    mkdirSync(work, { recursive: true });
    const contract = await createHandoverContractAsync(home, { ...makeInput(), maxRounds: 5 });
    const release = await holdHandoverContractLockAsyncForTests(home);
    try {
      expect(() => checkHandoverContract(home, contract.id, { workdir: work }))
        .toThrow("同进程异步操作占用");
      expect(getHandoverContract(home, contract.id)?.attempts.length).toBe(0);
    } finally {
      await release();
    }
    const r1 = checkHandoverContract(home, contract.id, { workdir: work });
    const r2 = await checkHandoverContractAsync(home, contract.id, { workdir: work });
    expect([r1.attempt.round, r2.attempt.round]).toEqual([1, 2]);
    expect(getHandoverContract(home, contract.id)?.attempts.length).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: 跨进程目录锁互斥不变（活进程占用有界等待、stale 回收）", async () => {
  const home = tmpHome("nyra-b92-cross-");
  const lockDir = join(home, ".handover-contracts.lock");
  try {
    // 另一活进程持锁、稍后释放：同步面走目录锁有界等待后推进，
    // 且最终锁目录被清（若同步面不取锁，植入的锁目录会留下来）。
    const child = spawn(process.execPath, ["-e",
      `setTimeout(() => { require("node:fs").rmSync(${JSON.stringify(lockDir)}, { recursive: true, force: true }); }, 300);`,
    ], { stdio: "ignore" });
    try {
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, "owner.json"),
        JSON.stringify({ pid: child.pid, createdAt: Date.now(), token: "other" }));
      const contract = createHandoverContract(home, makeInput());
      expect(getHandoverContract(home, contract.id)?.status).toBe("pending");
      expect(existsSync(lockDir)).toBe(false);
    } finally {
      child.kill();
    }
    // async 面同理等另一进程释放。
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"),
      JSON.stringify({ pid: process.ppid, createdAt: Date.now(), token: "other" }));
    setTimeout(() => rmSync(lockDir, { recursive: true, force: true }), 200);
    await createHandoverContractAsync(home, makeInput("async 一份"));
    expect(existsSync(lockDir)).toBe(false);
    expect(listHandoverContracts(home).length).toBe(2);
    // stale 锁（死进程 owner）自动回收，同步面不卡死。
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"),
      JSON.stringify({ pid: 999999, createdAt: Date.now() - 60_000, token: "stale" }));
    createHandoverContract(home, makeInput("stale 后一份"));
    expect(existsSync(lockDir)).toBe(false);
    expect(listHandoverContracts(home).length).toBe(3);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch92: 门闸键归一（符号链接别名/未建子目录同键）", async () => {
  if (process.platform === "win32") return;
  const home = tmpHome("nyra-b92-alias-");
  const alias = `${home}-alias`;
  try {
    symlinkSync(home, alias);
    const release = await holdHandoverContractLockAsyncForTests(home);
    try {
      expect(() => createHandoverContract(alias, makeInput())).toThrow("同进程异步操作占用");
    } finally {
      await release();
    }
    // home 子目录尚不存在时经别名持锁、经真路径同步写仍同键。
    const release2 = await holdHandoverContractLockAsyncForTests(join(alias, "sub"));
    try {
      expect(() => createHandoverContract(join(home, "sub"), makeInput()))
        .toThrow("同进程异步操作占用");
    } finally {
      await release2();
    }
    expect(createHandoverContract(alias, makeInput()).status).toBe("pending");
    expect(listHandoverContracts(home).length).toBe(1);
  } finally {
    rmSync(alias, { force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch92: 门闸/总预算/文案一致与残余登记钉死（源码口径）", () => {
  expect(HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS).toBe(10_000);
  const src = readFileSync(join(root, "src/handoverContract.ts"), "utf-8");
  expect(src).toContain("const contractLockGates = new Map");
  expect(src).toContain("claimContractLockGateSync");
  expect(src).toContain("claimContractLockGateAsync");
  expect(src).toContain("同步等待会堵住事件循环");
  expect(src).toContain("同进程遗留锁目录");
  expect(src).toContain("另一进程");
  // 同步面等待只在 fileLock 的目录锁里，本体不自旋等待。
  expect(src).not.toContain("Atomics.wait(");
  // 同步写者全部套锁：create/link/check/resolve/close/save/append。
  expect((src.match(/withContractLockSync\(home,/g) ?? []).length).toBeGreaterThanOrEqual(7);
  expect(src).toContain('acquireFileLock(resolve(home), "handover-contracts"');
  // 91 批旧残余已收口；新残余（悬空链接别名/读侧）登记在案。
  expect(src).not.toContain("sync/async 并发写仍可能竞态");
  expect(src).toContain("悬空符号");
  expect(src).toContain("读侧（get/list/load）不取锁");
  // 同步版保留不删（兼容面）。
  for (const name of [
    "createHandoverContract", "linkHandoverPackage", "checkHandoverContract",
    "resolveHandoverContract", "closeHandoverContract",
    "saveHandoverContractStore", "appendHandoverContractAudit",
  ]) {
    expect(src, name).toContain(`export function ${name}(`);
  }
});
