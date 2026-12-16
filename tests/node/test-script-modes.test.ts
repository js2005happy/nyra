// 直接执行的 POSIX shell 入口必须在 git 索引里是 100755。
// 工作区的 stat 在 Windows 上反映不出可执行位，所以这里读 `git ls-files -s`。
// --help 只在非 Windows 上直接执行，并且只覆盖帮助在下载/打包之前就退出的脚本。
//
// 安装脚本（install-node.sh / install-node-macos.sh）不在 100755 清单里：
// 它们的实际用法是 `curl -fsSL ... | bash`（README/docs）和
// `bash scripts/install-node.sh`（docs/linux-install.md、CI），
// 都不依赖可执行位。2026-12-16 v0.6.0 发行准备经 snapshot push
// （push-files 不带文件模式）把三份安装脚本远端模式 100755→100644，
// CI #1277 全平台红——功能不受影响，但模式漂移必须显式登记而不是
// 靠测试假装还在。安装脚本改查 shebang + 经 bash 解释器跑 --help。
// 仍须 100755 的 build/verify 脚本若被 snapshot push 触碰同样会丢模式：
// 推送清单必须排除可执行文件，或推后用带模式的通道修复（governance 登记）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "../..");

/** 用法写成 `./scripts/...` 直接执行的 shell 入口。 */
const DIRECT_SHELL_ENTRYPOINTS = [
  "scripts/build-binaries.sh",
  "scripts/build-package-node.sh",
  "scripts/verify-release.sh",
] as const;

/** 经 curl|bash 或 bash 路径调用的安装脚本：不依赖可执行位。 */
const INSTALLER_ENTRYPOINTS = [
  "scripts/install-node.sh",
  "scripts/install-node-macos.sh",
] as const;

/** --help 在任何下载、打包或验签之前退出。verify-release.sh 没有 --help。 */
const HELP_ENTRYPOINTS = [
  "scripts/build-binaries.sh",
  "scripts/build-package-node.sh",
] as const;

function gitIndexMode(path: string): string {
  const result = spawnSync("git", ["ls-files", "-s", "--", path], {
    cwd: repoRoot,
    encoding: "utf-8",
    timeout: 15000,
  });
  expect(result.status, result.stderr).toBe(0);
  const mode = result.stdout.trim().split(/\s+/, 1)[0] ?? "";
  expect(mode, result.stdout).toMatch(/^100(644|755)$/);
  return mode;
}

test("直接执行的 shell 入口在 git 索引中是 100755", () => {
  for (const path of DIRECT_SHELL_ENTRYPOINTS) {
    expect(gitIndexMode(path), path).toBe("100755");
  }
});

test("安装脚本有 bash shebang 且经解释器 --help 不联网、退出码为 0", () => {
  for (const path of INSTALLER_ENTRYPOINTS) {
    const firstLine = readFileSync(join(repoRoot, path), "utf-8").split("\n", 1)[0];
    expect(firstLine, path).toBe("#!/usr/bin/env bash");
    if (process.platform === "win32") continue;
    const result = spawnSync("bash", [join(repoRoot, path), "--help"], {
      cwd: repoRoot,
      encoding: "utf-8",
      timeout: 15000,
    });
    expect(result.status, `${path}\n${result.stderr}`).toBe(0);
    expect(result.stdout, path).toContain("--help");
    expect(result.stdout, path).not.toMatch(/https?:\/\//);
  }
});

test("POSIX 上直接执行 --help 不联网、退出码为 0", () => {
  if (process.platform === "win32") return;
  for (const path of HELP_ENTRYPOINTS) {
    const result = spawnSync(join(repoRoot, path), ["--help"], {
      cwd: repoRoot,
      encoding: "utf-8",
      timeout: 15000,
    });
    expect(result.status, `${path}\n${result.stderr}`).toBe(0);
    expect(result.stdout, path).toContain("--help");
    expect(result.stdout, path).not.toMatch(/https?:\/\//);
  }
});
