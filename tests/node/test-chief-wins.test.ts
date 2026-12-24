import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordChiefWinAsync, recentChiefWinsAsync, winNote } from "../../src/chiefGroup.ts";

test("验收通过的做法按成员沉淀并只取最近一条 / accepted wins are kept per member", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-wins-"));
  await recordChiefWinAsync(home, "m1", "写测试", "先列边界用例，再逐个断言");
  await recordChiefWinAsync(home, "m2", "写文档", "按章节输出");
  await recordChiefWinAsync(home, "m1", "写测试", "  先跑基线\n再补用例  ");
  await recordChiefWinAsync(home, "m1", "空", "   ");
  const got = await recentChiefWinsAsync(home, "m1");
  expect(got.length).toBe(1);
  expect(winNote(got)).toBe("上次被收下的做法（可参考）：先跑基线 再补用例");
  expect(winNote([])).toBeNull();
  expect((await recentChiefWinsAsync(home, "none")).length).toBe(0);
  if (process.platform !== "win32") {
    const f = join(home, "chief-wins.jsonl");
    expect(statSync(f).mode & 0o077).toBe(0);
    expect(readFileSync(f, "utf-8").trim().split("\n").length).toBe(3);
  }
});
