// 第 49 批守卫：命令注入载荷（; $() 反引号 选项注入）不进子进程 argv。
import { describe, expect, test } from "bun:test";
import { foreignBranchName } from "../../src/foreignBranch.ts";
import { probeMedia } from "../../src/mediaIngest.ts";
import { defaultVerifyRunner } from "../../src/optimizer.ts";
import { defaultRunProbe } from "../../src/eigenflux.ts";
import { buildCodexArgv } from "../../src/providers.ts";
import { openerCommand } from "../../src/openUrl.ts";

const PAYLOADS = ["; rm -rf /", "$(calc)", "`calc`", "--exec=calc", "-c", "../x"];

describe("batch49 command injection guard", () => {
  test("foreignBranchName 拒绝注入形 taskId", () => {
    for (const p of PAYLOADS) expect(() => foreignBranchName(p)).toThrow();
    expect(foreignBranchName("task-abc123")).toContain("task-abc123");
  });

  test("probeMedia 拒绝选项形 URL 与任意 binary", () => {
    for (const p of PAYLOADS) expect(() => probeMedia(p, "yt-dlp")).toThrow();
    expect(() => probeMedia("https://example.com/v", "/tmp/evil")).toThrow();
  });

  test("defaultVerifyRunner 拒绝 bun 选项形文件", async () => {
    for (const file of ["--preload=evil.ts", "tests/node/x.test.ts;calc"]) {
      let thrown: unknown = null;
      try { await defaultVerifyRunner([file], 1000, process.cwd()); } catch (err) { thrown = err; }
      expect(thrown).toBeInstanceOf(Error);
    }
  });

  test("defaultRunProbe 只跑白名单诊断", () => {
    const r = defaultRunProbe("eigenflux", "/tmp", ["skills", "path", "--host", "terminal;calc"], 100);
    expect(r.reason).toBe("ProbeNotAllowed");
    expect(defaultRunProbe("eigenflux", "/tmp", ["$(calc)"], 100).reason).toBe("ProbeNotAllowed");
  });

  test("buildCodexArgv 拒绝选项形 model", () => {
    for (const p of ["-c", "--config=x", "a b", "$(calc)"]) {
      expect(() => buildCodexArgv("codex", p, "/tmp/out", "/tmp")).toThrow();
    }
  });

  test("openerCommand 载荷不进 argv", () => {
    const url = "https://example.com/?a=1&calc&b=$(calc)";
    const opener = openerCommand("win32", url)!;
    expect(opener.args.join(" ")).not.toContain("calc");
    expect(opener.env.NYRA_OPEN_URL).toBe(url);
    expect(openerCommand("linux", "--exec=calc")).toBeNull();
  });
});
