// 第124批守卫：artifacts async 双生等价 + per-session 锁并发上限 + gateway 路由切 async。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createArtifact, createArtifactAsync, getArtifact, getArtifactAsync,
  listArtifacts, listArtifactsAsync, MAX_PER_SESSION,
} from "../../src/artifacts.ts";

const home = () => mkdtempSync(join(tmpdir(), "nyra-art124-"));

test("async 双生与同步版等价（建/读/列/校验文案）", async () => {
  const h = home();
  const a = await createArtifactAsync("s1", " 标题 ", "markdown", "# hi", null, h);
  const b = createArtifact("s1", "同步", "code", "x=1", "ts", h);
  expect(a.title).toBe("标题");
  expect(await getArtifactAsync(a.id, h)).toEqual(getArtifact(a.id, h));
  expect(await getArtifactAsync("zzzzzzzzzzzz", h)).toBeNull();
  expect(await getArtifactAsync("0123456789ab", h)).toBeNull();
  const list = await listArtifactsAsync("s1", h);
  expect(list.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
  expect(list).toEqual(listArtifacts("s1", h));
  expect("content" in list[0]!).toBe(false);
  await expect(createArtifactAsync("s1", "t", "nope", "c", null, h)).rejects.toThrow("未知的产物类型：nope");
  await expect(createArtifactAsync("../x", "t", "code", "c", null, h)).rejects.toThrow("会话 ID 无效");
  expect(await listArtifactsAsync("nope-session", h)).toEqual([]);
});

test("并发 create 不超每会话上限（per-session 锁）", async () => {
  const h = home();
  await Promise.all(Array.from({ length: MAX_PER_SESSION + 10 }, (_, i) =>
    createArtifactAsync("cap", `t${i}`, "code", `${i}`, null, h)));
  expect((await listArtifactsAsync("cap", h)).length).toBe(MAX_PER_SESSION);
});

test("软链目录/损坏文件 async 面同口径跳过", async () => {
  const h = home();
  const real = join(h, "real"); mkdirSync(real);
  mkdirSync(join(h, "artifacts"), { recursive: true });
  symlinkSync(real, join(h, "artifacts", "link"));
  expect(await listArtifactsAsync("link", h)).toEqual([]);
  const rec = await createArtifactAsync("s2", "t", "code", "c", null, h);
  writeFileSync(join(h, "artifacts", "s2", "broken.json"), "{nope");
  expect((await listArtifactsAsync("s2", h)).map((r) => r.id)).toEqual([rec.id]);
});

test("gateway 路由走 Async 双生、同步版标 deprecated", () => {
  const root = join(import.meta.dir, "..", "..");
  const gw = readFileSync(join(root, "src/gateway.ts"), "utf-8");
  expect(gw).toContain("listArtifactsAsync(sid, this.home)");
  expect(gw).toContain("getArtifactAsync(artifactMatch[1]!, this.home)");
  expect(gw).not.toContain(".listArtifacts(sid");
  const src = readFileSync(join(root, "src/artifacts.ts"), "utf-8");
  expect(src).toContain("withFileLockAsync(homeDir(home), `artifacts-${sessionId}`");
  expect((src.match(/@deprecated 第124批/g) ?? []).length).toBe(3);
});
