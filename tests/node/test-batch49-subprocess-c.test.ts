// 第 49 批子任务 C：其余子进程面（opener / chromium / computer / eval /
// optimizer 验证运行器）的来源、选项注入与 env 收口回归。
import { describe, expect, test } from "bun:test";
import { openerCommand } from "../../src/openUrl.ts";
import { renderPageWithChrome } from "../../src/knowledgeFetch.ts";
import { ComputerControl, computerChildEnv } from "../../src/computer.ts";
import { defaultVerifyRunner } from "../../src/optimizer.ts";

describe("openUrl openerCommand", () => {
  test("Windows 不经 cmd 解析，URL 只进环境变量", () => {
    const url = "https://idp.example/authorize?a=1&calc&b=2";
    const opener = openerCommand("win32", url);
    expect(opener).not.toBeNull();
    expect(opener!.command).toBe("powershell");
    expect(opener!.args.join(" ")).not.toContain(url);
    expect(opener!.args.join(" ")).not.toContain("&");
    expect(opener!.env.NYRA_OPEN_URL).toBe(url);
  });

  test("非 http/https 与选项形字符串一律拒绝", () => {
    expect(openerCommand("darwin", "-aCalculator")).toBeNull();
    expect(openerCommand("linux", "file:///etc/passwd")).toBeNull();
    expect(openerCommand("win32", "javascript:alert(1)")).toBeNull();
    expect(openerCommand("linux", "https://example.com/?a=1&b=2")!.args)
      .toEqual(["https://example.com/?a=1&b=2"]);
  });
});

describe("knowledgeFetch renderPageWithChrome", () => {
  test("选项形 / 本地协议 URL 不进 Chromium 参数", async () => {
    for (const url of ["--gpu-launcher=calc", "file:///etc/passwd", "not a url"]) {
      const result = await renderPageWithChrome(url, { chromePath: "/bin/true", timeoutMs: 1000 });
      expect(result.ok).toBe(false);
    }
  });
});

describe("computer env 与窗口 id", () => {
  test("computerChildEnv 只留白名单 + 图形会话变量", () => {
    const env = computerChildEnv({
      PATH: "/usr/bin",
      DISPLAY: ":99",
      DEEPSEEK_API_KEY: "secret",
      NYRA_VAULT_PASSWORD: "secret",
      https_proxy: "http://user:pass@proxy:8080",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.DISPLAY).toBe(":99");
    expect(env.DEEPSEEK_API_KEY).toBeUndefined();
    expect(env.NYRA_VAULT_PASSWORD).toBeUndefined();
    expect(env.https_proxy).not.toContain("pass");
  });

  test("x11 activateWindow 非数字 id 不进 xdotool argv", async () => {
    let ran = false;
    const ctl = new ComputerControl({
      platform: "linux",
      env: { DISPLAY: ":0", PATH: "/usr/bin" },
      which: () => "/usr/bin/xdotool",
      runner: async () => {
        ran = true;
        return { stdout: Buffer.from(""), stderr: "", code: 0 };
      },
    });
    await expect(ctl.activateWindow("type")).rejects.toThrow("找不到窗口");
    await expect(ctl.activateWindow("--help")).rejects.toThrow("找不到窗口");
    expect(ran).toBe(false);
    await ctl.activateWindow("12345");
    expect(ran).toBe(true);
  });

  test("runner 收到过滤后的 env（含注入的 DISPLAY）", async () => {
    let seenEnv: Record<string, string> | undefined;
    const ctl = new ComputerControl({
      platform: "linux",
      env: { DISPLAY: ":99", PATH: "/usr/bin", SOME_TOKEN: "secret" },
      which: () => "/usr/bin/xdotool",
      runner: async (_argv, opts) => {
        seenEnv = opts.env;
        return { stdout: Buffer.from("1920 1080"), stderr: "", code: 0 };
      },
    });
    await ctl.screenSize();
    expect(seenEnv?.DISPLAY).toBe(":99");
    expect(seenEnv?.SOME_TOKEN).toBeUndefined();
  });
});

describe("optimizer defaultVerifyRunner", () => {
  test("账本里的选项形文件在执行前被复验拒绝", async () => {
    let first: unknown = null;
    try { await defaultVerifyRunner(["--preload=./evil.ts"], 1000, process.cwd()); } catch (err) { first = err; }
    expect(first).toBeInstanceOf(Error);
    expect((first as Error).message).toContain("验证测试只限");
    let second: unknown = null;
    try { await defaultVerifyRunner(["tests/node/../../evil.test.ts"], 1000, process.cwd()); } catch (err) { second = err; }
    expect(second).toBeInstanceOf(Error);
  });
});
