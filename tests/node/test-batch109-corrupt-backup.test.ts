// tests/node/test-batch109-corrupt-backup.test.ts — 第 109 批。
// 钉住：损坏备份指纹复检抽共用 helper（一致才 rename、不一致/
// 无指纹不 rename，sync/async 同口径）；.bak 家族迁移后损坏仍
// 备份回默认；四条串行链键改 canonicalPathKey（别名同链）。
import { test, expect } from "bun:test";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileFingerprintAsync, fileFingerprintSync,
  renameCorruptIfUnchangedAsync, renameCorruptIfUnchangedSync,
} from "../../src/corruptBackup.ts";
import { loadProactivityConfig, loadProactivityConfigAsync } from "../../src/proactivity.ts";
import { readModelHealth, MODEL_HEALTH_FILE } from "../../src/modelHealth.ts";
import { loadTelemetryConfig, telemetryConfigPath } from "../../src/telemetry.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b109-${tag}-`));
const src = (name: string) => readFileSync(join(root, "src", name), "utf-8");

test("batch109: helper 一致才 rename、不一致/无指纹不 rename", async () => {
  const home = tmpHome("helper");
  const p = join(home, "x.json");
  writeFileSync(p, "{坏", "utf-8");
  const fp = fileFingerprintSync(p);
  expect(fp).not.toBe("");
  expect(fileFingerprintSync(join(home, "不存在"))).toBe("");
  // 好版原子换上后指纹不一致：不 rename，好版原地不动。
  writeFileSync(join(home, "tmp"), "{}", "utf-8");
  renameSync(join(home, "tmp"), p);
  expect(renameCorruptIfUnchangedSync(p, `${p}.bak-1`, fp)).toBe(false);
  expect(readFileSync(p, "utf-8")).toBe("{}");
  expect(existsSync(`${p}.bak-1`)).toBe(false);
  // 无指纹不 rename；一致才 rename。
  expect(renameCorruptIfUnchangedSync(p, `${p}.bak-2`, "")).toBe(false);
  expect(renameCorruptIfUnchangedSync(p, `${p}.bak-3`, fileFingerprintSync(p))).toBe(true);
  expect(existsSync(p)).toBe(false);
  expect(existsSync(`${p}.bak-3`)).toBe(true);
  // async 同口径。
  writeFileSync(p, "{坏", "utf-8");
  const afp = await fileFingerprintAsync(p);
  writeFileSync(join(home, "tmp"), "{}", "utf-8");
  renameSync(join(home, "tmp"), p);
  expect(await renameCorruptIfUnchangedAsync(p, `${p}.bak-4`, afp)).toBe(false);
  expect(readFileSync(p, "utf-8")).toBe("{}");
  expect(await renameCorruptIfUnchangedAsync(p, `${p}.bak-5`, await fileFingerprintAsync(p))).toBe(true);
});

test("batch109: 迁移面损坏仍备份回默认", async () => {
  const home = tmpHome("loaders");
  // proactivity sync+async
  const { resolveNyraHome } = await import("../../src/memory.ts");
  const proPath = join(resolveNyraHome(home), "proactivity.json");
  writeFileSync(proPath, "{坏", "utf-8");
  expect(loadProactivityConfig(home).level).toBeDefined();
  expect(readdirSync(resolveNyraHome(home)).some((n) => n.startsWith("proactivity.json.bak-"))).toBe(true);
  writeFileSync(proPath, "{坏", "utf-8");
  expect((await loadProactivityConfigAsync(home)).level).toBeDefined();
  expect(existsSync(proPath)).toBe(false);
  // modelHealth
  writeFileSync(join(home, MODEL_HEALTH_FILE), "{坏", "utf-8");
  expect(readModelHealth(home)).toEqual([]);
  expect(readdirSync(home).some((n) => n.startsWith(`${MODEL_HEALTH_FILE}.bak-`))).toBe(true);
  // telemetry
  writeFileSync(telemetryConfigPath(home), "{坏", "utf-8");
  expect(loadTelemetryConfig(home)).toBeDefined();
  expect(readdirSync(home).some((n) => n.includes(".corrupt-"))).toBe(true);
});

test("batch109: 迁移文件走 helper、四链 canonicalPathKey 钉死", () => {
  for (const f of ["activeMemory.ts", "proactivity.ts", "modelHealth.ts",
    "computerGuard.ts", "phoneGuard.ts", "interrupts.ts", "telemetry.ts"]) {
    expect(src(f)).toContain("renameCorruptIfUnchangedSync");
    expect(src(f)).toContain("fileFingerprintSync");
  }
  expect(src("activeMemory.ts")).toContain("renameCorruptIfUnchangedAsync");
  expect(src("proactivity.ts")).toContain("renameCorruptIfUnchangedAsync");
  // helper 是叶模块：只引 node 内置。
  for (const line of src("corruptBackup.ts").split("\n")) {
    if (line.startsWith("import")) expect(line.includes("node:") || line.includes("./leafLock.ts")).toBe(true);
  }
  expect(src("briefing.ts")).toContain("canonicalPathKey(nyraHome(home))");
  expect(src("memoryTidy.ts")).toContain("canonicalPathKey(resolveNyraHome(home))");
  expect(src("revisionIndex.ts")).toContain("const key = canonicalPathKey(path)");
  expect(src("shadowSnapshots.ts")).toContain("canonicalPathKey(directory)");
  expect(src("shadowSnapshots.ts")).toContain("canonicalPathKey(this.directory)");
});
