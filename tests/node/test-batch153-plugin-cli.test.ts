// 第 153 批守卫：插件 rollback/review CLI 接线（138 批残余，本地假插件）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPluginAsync, listPlugins } from "../../src/plugins.ts";

function writePlugin(dir: string, version: string, extra = ""): void {
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "alpha-skill.md"),
    `---\nname: alpha-skill\ndescription: 测试技能\nwhen: 测试时\nkeywords: 测试\n---\n指令。${extra}\n`, "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version, skills: ["alpha-skill"], permissions: ["network:none"],
  }, null, 2) + "\n", "utf-8");
}

function runCli(args: string[], home: string): { code: number; out: string } {
  const r = spawnSync("bun", ["run", join(process.cwd(), "src/cli.ts"), ...args], {
    cwd: home,
    env: { ...process.env, HOME: home, NYRA_HOME: join(home, ".nyra"), NYRA_LANG: "zh" },
    encoding: "utf-8", timeout: 60000,
  });
  return { code: r.status ?? -1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

test("plugin review/rollback CLI：审核落账、回滚须 --yes、非法状态拒绝", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b153-home-"));
  const src = mkdtempSync(join(tmpdir(), "nyra-b153-src-"));
  const nyraHome = join(home, ".nyra");
  writePlugin(src, "1.0.0");
  await installPluginAsync(nyraHome, src);
  writePlugin(src, "1.1.0", "第二版。");
  await installPluginAsync(nyraHome, src);

  const list = runCli(["plugin", "list"], home);
  expect(list.code).toBe(0);
  expect(list.out).toContain("审核：unreviewed");

  const audit = runCli(["plugin", "audit"], home);
  expect(audit.out).toContain("未审核");
  expect(audit.out).toContain("demo-plugin");

  const bad = runCli(["plugin", "review", "demo-plugin", "approved"], home);
  expect(bad.code).toBe(2);
  expect(listPlugins(nyraHome)[0]!.review_status).toBe("unreviewed");

  const reviewed = runCli(["plugin", "review", "demo-plugin", "reviewed"], home);
  expect(reviewed.code).toBe(0);
  expect(reviewed.out).toContain("不自动放行或拦截");
  expect(listPlugins(nyraHome)[0]!.review_status).toBe("reviewed");

  const noYes = runCli(["plugin", "rollback", "demo-plugin"], home);
  expect(noYes.code).toBe(2);
  expect(listPlugins(nyraHome)[0]!.version).toBe("1.1.0");

  const back = runCli(["plugin", "rollback", "demo-plugin", "--yes"], home);
  expect(back.code).toBe(0);
  expect(back.out).toContain("1.1.0 → 1.0.0");
  const rec = listPlugins(nyraHome)[0]!;
  expect(rec.version).toBe("1.0.0");
  expect(rec.review_status).toBe("unreviewed");

  const unknown = runCli(["plugin", "rollback", "demo-plugin", "--force"], home);
  expect(unknown.code).toBe(2);
  expect(listPlugins(nyraHome)[0]!.version).toBe("1.0.0");
}, 120000);

test("plugin review 未装插件明示失败", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b153-home-"));
  const r = runCli(["plugin", "review", "nope", "reviewed"], home);
  expect(r.code).toBe(1);
  expect(r.out).toContain("未安装插件");
}, 60000);
