// tests/node/test-batch138-plugin-sandbox.test.ts — 第 138 批：
// 插件权限声明校验/扩权门/安装哈希链/回滚快照/审核状态/签名验真。
// 全部本地假插件，不联网、不真信任任何钥匙。
import { test, expect } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addedPermissions, installChainHash, validatePluginPermissions, verifyTreeHashSignature,
} from "../../src/pluginPin.ts";
import {
  auditPluginsAsync, installPluginAsync, listPlugins, pluginDir, readManifest,
  rollbackDir, rollbackPluginAsync, setPluginReviewAsync,
} from "../../src/plugins.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writePlugin(dir: string, version: string, permissions: string[], extra = ""): void {
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "alpha-skill.md"),
    `---\nname: alpha-skill\ndescription: 测试技能\nwhen: 测试时\nkeywords: 测试\n---\n指令。${extra}\n`, "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version, skills: ["alpha-skill"], permissions,
  }, null, 2) + "\n", "utf-8");
}

test("权限词表：合法通过，未知/重复/矛盾报问题", () => {
  expect(validatePluginPermissions(["network:none", "fs:read-workspace", "connector:gmail"]).ok).toBe(true);
  expect(validatePluginPermissions(["network:everything"]).ok).toBe(false);
  expect(validatePluginPermissions(["shell:exec", "shell:exec"]).problems.join()).toContain("重复");
  expect(validatePluginPermissions(["network:none", "network:https"]).problems.join()).toContain("矛盾");
  expect(addedPermissions(["network:none"], ["network:none", "shell:exec"])).toEqual(["shell:exec"]);
});

test("manifest 词表外权限拒读；合法声明落账本且审核未审、链头可复算", async () => {
  const home = tmp("nyra-b138-home-");
  const src = tmp("nyra-b138-src-");
  writePlugin(src, "1.0.0", ["network:everything"]);
  expect(() => readManifest(src)).toThrow("权限声明无效");
  writePlugin(src, "1.0.0", ["network:none", "fs:read-workspace"]);
  await installPluginAsync(home, src);
  const [rec] = listPlugins(home);
  expect(rec!.permissions).toEqual(["network:none", "fs:read-workspace"]);
  expect(rec!.review_status).toBe("unreviewed");
  expect(rec!.chain_hash).toBe(installChainHash(undefined, "1.0.0", rec!.tree_hash!));
  const audit = await auditPluginsAsync(home);
  expect(audit.unreviewed).toEqual(["demo-plugin"]);
  await setPluginReviewAsync(home, "demo-plugin", "reviewed");
  expect((await auditPluginsAsync(home)).unreviewed).toEqual([]);
});

test("升级扩权无确认拒绝，--force 放行且审核重置", async () => {
  const home = tmp("nyra-b138-home-");
  const src = tmp("nyra-b138-src-");
  writePlugin(src, "1.0.0", ["network:none"]);
  await installPluginAsync(home, src);
  await setPluginReviewAsync(home, "demo-plugin", "reviewed");
  writePlugin(src, "1.1.0", ["network:https", "shell:exec"], "第二版。");
  await expect(installPluginAsync(home, src)).rejects.toThrow("新增权限声明");
  await installPluginAsync(home, src, { force: true });
  const [rec] = listPlugins(home);
  expect(rec!.version).toBe("1.1.0");
  expect(rec!.review_status).toBe("unreviewed");
  expect(rec!.previous?.version).toBe("1.0.0");
});

test("回滚到上一版且可再滚回来，链头续链不回退", async () => {
  const home = tmp("nyra-b138-home-");
  const src = tmp("nyra-b138-src-");
  writePlugin(src, "1.0.0", ["network:none"]);
  await installPluginAsync(home, src);
  const chain1 = listPlugins(home)[0]!.chain_hash!;
  writePlugin(src, "1.1.0", ["network:none"], "第二版。");
  await installPluginAsync(home, src);
  const chain2 = listPlugins(home)[0]!.chain_hash!;
  expect(chain2).not.toBe(chain1);
  const back = await rollbackPluginAsync(home, "demo-plugin");
  expect(back.toVersion).toBe("1.0.0");
  expect(readFileSync(join(pluginDir(home, "demo-plugin"), "skills", "alpha-skill.md"), "utf-8"))
    .not.toContain("第二版");
  expect(back.chainHash).not.toBe(chain1);
  expect(back.chainHash).toBe(installChainHash(chain2, "1.0.0", listPlugins(home)[0]!.tree_hash!));
  const fwd = await rollbackPluginAsync(home, "demo-plugin");
  expect(fwd.toVersion).toBe("1.1.0");
  expect(readFileSync(join(pluginDir(home, "demo-plugin"), "skills", "alpha-skill.md"), "utf-8"))
    .toContain("第二版");
});

test("首次安装无快照回滚明示拒绝；快照被改拒绝回滚", async () => {
  const home = tmp("nyra-b138-home-");
  const src = tmp("nyra-b138-src-");
  writePlugin(src, "1.0.0", ["network:none"]);
  await installPluginAsync(home, src);
  await expect(rollbackPluginAsync(home, "demo-plugin")).rejects.toThrow("没有上一版快照");
  writePlugin(src, "1.1.0", ["network:none"], "第二版。");
  await installPluginAsync(home, src);
  writeFileSync(join(rollbackDir(home, "demo-plugin"), "skills", "alpha-skill.md"), "篡改\n", "utf-8");
  await expect(rollbackPluginAsync(home, "demo-plugin")).rejects.toThrow("快照不完整或已被改动");
  expect(listPlugins(home)[0]!.version).toBe("1.1.0");
});

test("ed25519 签名验真：对钥通过、错钥/篡改树哈希不过", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const treeHash = "a".repeat(64);
  const signature = {
    status: "reserved-unverified" as const,
    algorithm: "ed25519",
    key_id: "test-key",
    signature: sign(null, Buffer.from(treeHash, "utf-8"), privateKey).toString("base64"),
  };
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const otherPem = other.publicKey.export({ type: "spki", format: "pem" }).toString();
  expect(verifyTreeHashSignature(treeHash, signature, pem)).toBe(true);
  expect(verifyTreeHashSignature(treeHash, signature, otherPem)).toBe(false);
  expect(verifyTreeHashSignature("b".repeat(64), signature, pem)).toBe(false);
  expect(verifyTreeHashSignature(treeHash, { ...signature, algorithm: "rsa" }, pem)).toBe(false);
});
