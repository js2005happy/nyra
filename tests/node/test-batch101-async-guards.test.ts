// tests/node/test-batch101-async-guards.test.ts — 第 101 批守卫。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

test("batch101: marketplace/plugins async 小段与串行安装", () => {
  const m = read("src/marketplace.ts");
  expect(m).toContain("await loadLockAsync(");
  expect(m).toContain("await sha256FileAsync(");
  const p = read("src/plugins.ts");
  expect(p).toContain("previewFromResolvedAsync");
  expect(p).toContain("installFromResolvedAsync");
  expect(p).toContain("serializeInstall");
  expect(p).toContain("@deprecated 第 101 批登记");
});

test("batch101: embeddings 配置双生、memoryTidyCli 切 async", () => {
  const e = read("src/memoryEmbeddings.ts");
  expect(e).toContain("export async function loadMemoryEmbeddingsConfigAsync(");
  expect(e).toContain("export async function saveMemoryEmbeddingsConfigAsync(");
  const cli = read("src/memoryTidyCli.ts");
  expect(cli).toContain("loadMemoryEmbeddingsConfigAsync");
  expect(cli).not.toContain("loadMemoryEmbeddingsConfig(");
});

test("batch101: 构造器 loadConfig async 预加载", () => {
  expect(read("src/gateway.ts")).toContain("loadConfigAsync(resolveNyraHome(opts.home))");
  expect(read("src/workflow.ts")).toContain("static async createAsync(");
  expect(read("src/agent.ts")).not.toContain("loadConfig(this.home)");
  expect(read("src/groups.ts")).toContain("await loadConfigAsync");
});

test("batch101: taskOrg 双生与调用方切换", () => {
  const t = read("src/taskOrg.ts");
  expect(t).toContain("export async function readTaskOrgAsync(");
  expect(t).toContain("export async function listTaskIdsByOrgAsync(");
  const o = read("src/orgSharing.ts");
  expect(o).toContain("await readTaskOrgAsync(");
  expect(o).toContain("await listTaskIdsByOrgAsync(");
});
