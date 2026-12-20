// tests/node/test-batch111-immune-copy-corrupt.test.ts — 第 111 批。
// 钉住：immune quarantineFile 诊断读前指纹复检（换版不误抢隔离）；
// copy 型 .corrupt helper 前后双复检（不一致删副本、无指纹不 copy）。
import { test, expect } from "bun:test";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync,
  fileFingerprintAsync, fileFingerprintSync,
} from "../../src/corruptBackup.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b111-${tag}-`));
const src = (name: string) => readFileSync(join(root, "src", name), "utf-8");

test("batch111: copy helper 一致才留副本、不一致/无指纹不 copy", async () => {
  const home = tmpHome("copy");
  const p = join(home, "x.json");
  writeFileSync(p, "{坏", "utf-8");
  const fp = fileFingerprintSync(p);
  // 读后好版换上：不 copy，好版原地不动、无误标副本。
  writeFileSync(join(home, "tmp"), "{}", "utf-8");
  renameSync(join(home, "tmp"), p);
  expect(copyCorruptIfUnchangedSync(p, `${p}.corrupt-1`, fp)).toBe(false);
  expect(existsSync(`${p}.corrupt-1`)).toBe(false);
  expect(readFileSync(p, "utf-8")).toBe("{}");
  // 无指纹不 copy；一致才 copy 且原文件保留（copy 型不夺原文件）。
  expect(copyCorruptIfUnchangedSync(p, `${p}.corrupt-2`, "")).toBe(false);
  expect(copyCorruptIfUnchangedSync(p, `${p}.corrupt-3`, fileFingerprintSync(p))).toBe(true);
  expect(existsSync(p)).toBe(true);
  expect(readFileSync(`${p}.corrupt-3`, "utf-8")).toBe("{}");
  // async 同口径。
  writeFileSync(p, "{坏", "utf-8");
  const afp = await fileFingerprintAsync(p);
  writeFileSync(join(home, "tmp"), "{}", "utf-8");
  renameSync(join(home, "tmp"), p);
  expect(await copyCorruptIfUnchangedAsync(p, `${p}.corrupt-4`, afp)).toBe(false);
  expect(existsSync(`${p}.corrupt-4`)).toBe(false);
  expect(await copyCorruptIfUnchangedAsync(p, `${p}.corrupt-5`, await fileFingerprintAsync(p))).toBe(true);
  expect(existsSync(p)).toBe(true);
});

test("batch111: immune 三处隔离带诊断读前指纹", () => {
  const s = src("immune.ts");
  expect(s).toContain("renameCorruptIfUnchangedSync(src, join(dir, destName), fp)");
  expect(s).toContain("quarantineFile(home, join(\"skills\", f), now, fp)");
  expect(s).toContain("quarantineFile(home, \"config.json\", now, configFp)");
  expect(s).toContain("quarantineFile(home, file, now, fp)");
  // 指纹在诊断读之前记（技能 parse / config read / 账本 parse）。
  expect(s.indexOf("const fp = fileFingerprintSync(join(dir, f))"))
    .toBeLessThan(s.indexOf("parseSkillFile(join(dir, f))"));
  expect(s.indexOf("const configFp = fileFingerprintSync(configPath)"))
    .toBeLessThan(s.indexOf("JSON.parse(readFileSync(configPath"));
  expect(s.indexOf("const fp = fileFingerprintSync(join(h, file))"))
    .toBeLessThan(s.indexOf("parseJsonFile(home, file)"));
});

test("batch111: src 无裸 copyFile 型 .corrupt 备份", () => {
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) {
        for (const line of readFileSync(p, "utf-8").split("\n")) {
          if (/copyFile.*\.corrupt/.test(line)) bad.push(`${p}: ${line.trim()}`);
        }
      }
    }
  };
  walk(join(root, "src"));
  expect(bad).toEqual([]);
});
