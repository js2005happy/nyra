// tests/node/test-docs-facts.test.ts — 文档里写死的事实要跟代码对得上。
// 回归：GUIDE 写“Nyra 有 24 个工具”，实际 TOOL_SCHEMAS 已经 46 个；README/GUIDE 的快速开始
// 被版本说明和冷门功能挤到一两百行以后，新用户找不到入口。
import { test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TOOL_SCHEMAS } from "../../src/tools.ts";

const ROOT = join(import.meta.dir, "..", "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf-8");

test("GUIDE 的工具数量等于 TOOL_SCHEMAS", () => {
  const guide = read("GUIDE.md");
  expect(guide).toContain(`内置 ${TOOL_SCHEMAS.length} 个工具`);
  expect(guide).not.toMatch(/有 24 个工具|24 个工具 \+/);
});

test("GUIDE.md：快速开始在前 80 行内", () => {
  const lines = read("GUIDE.md").split("\n");
  const at = lines.findIndex((l) => l.trim() === "## 快速开始");
  expect(at).toBeGreaterThanOrEqual(0);
  expect(at).toBeLessThan(80);
});

// README 改成下载按钮在最上面：新用户第一屏就能点到安装包，不用往下翻找快速开始。
const STABLE_ASSETS = [
  "Nyra-windows-x64-setup.exe",
  "Nyra-macos-universal.dmg",
  "Nyra-linux-x86_64.AppImage",
  "Nyra-linux-amd64.deb",
  "nyra-android.apk",
];

test("README.md：下载按钮在前 40 行、在主截图之前，五个平台都链 releases/latest/download 的稳定文件名", () => {
  const lines = read("README.md").split("\n");
  const firstDownload = lines.findIndex((l) => l.includes("releases/latest/download/"));
  const heroShot = lines.findIndex((l) => l.includes("docs/assets/screenshots/"));
  expect(firstDownload).toBeGreaterThanOrEqual(0);
  expect(firstDownload).toBeLessThan(40);
  expect(heroShot).toBeGreaterThan(firstDownload);
  const top = lines.slice(0, heroShot).join("\n");
  for (const name of STABLE_ASSETS) {
    expect(top).toContain(`releases/latest/download/${name}`);
  }
  // 签名状态如实写在按钮下面
  expect(top).toMatch(/未做代码签名|未签名/);
  expect(top).toMatch(/公证/);
  expect(top).toMatch(/debug|临时/);
});

test("README.md：引用的截图文件都存在", () => {
  const readme = read("README.md");
  const refs = [...readme.matchAll(/(docs\/assets\/screenshots\/[A-Za-z0-9._-]+)/g)].map((m) => m[1]!);
  expect(refs.length).toBeGreaterThan(0);
  for (const r of refs) expect(existsSync(join(ROOT, r))).toBe(true);
});


test("Windows 安装文档中的 CLI 版本与 package.json 保持一致", () => {
  const pkg = JSON.parse(read("package.json")) as { version?: string };
  expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  const doc = read("docs/windows-install.md");
  const documentedVersions = [...doc.matchAll(/nyra (\d+\.\d+\.\d+) \(node runtime\)/g)]
    .map((match) => match[1]);
  expect(documentedVersions.length).toBeGreaterThan(0);
  for (const version of documentedVersions) {
    expect(version, "docs/windows-install.md 的 CLI 版本必须与 package.json 一致").toBe(pkg.version);
  }
});


test("Issue 模板版本提示不固定补丁号，并指导用户查询实际版本", () => {
  for (const file of [".github/ISSUE_TEMPLATE/bug.yml", ".github/ISSUE_TEMPLATE/feedback.yml"]) {
    const template = read(file);
    expect(template).toContain("nyra --version");
    expect(template).not.toMatch(/nyra \d+\.\d+\.\d+/);
  }
});


// Release 正文中的稳定下载链接必须与桌面/移动工作流实际生成的稳定副本一致。
// 这是一项离线静态事实检查；不解析 YAML、不访问 Release，也不证明附件已实际上传。
test("Release 正文稳定下载链接与桌面/移动产物命名保持一致", () => {
  const releaseWorkflow = read(".github/workflows/node-binaries.yml");
  const desktopWorkflow = read(".github/workflows/desktop.yml");
  const mobileWorkflow = read(".github/workflows/mobile.yml");
  const signing = read("docs/SIGNING.md");

  const assets = [
    "Nyra-windows-x64-setup.exe",
    "Nyra-windows-x64.msi",
    "Nyra-macos-universal.dmg",
    "Nyra-linux-x86_64.AppImage",
    "Nyra-linux-amd64.deb",
    "nyra-android.apk",
  ];
  const releaseBody = releaseWorkflow.slice(releaseWorkflow.indexOf("          body: |"));
  expect(releaseBody).toContain("generate_release_notes");
  for (const asset of assets) {
    expect(releaseBody, `Release 正文缺少稳定下载链接：${asset}`)
      .toContain(`releases/latest/download/${asset}`);
  }

  // 稳定桌面文件名必须由 desktop workflow 明确复制生成，不能只存在于文案中。
  for (const [pattern, asset] of [
    ["*_x64-setup.exe", "Nyra-windows-x64-setup.exe"],
    ["*_x64_en-US.msi", "Nyra-windows-x64.msi"],
    ["*_universal.dmg", "Nyra-macos-universal.dmg"],
    ["*_amd64.AppImage", "Nyra-linux-x86_64.AppImage"],
    ["*_amd64.deb", "Nyra-linux-amd64.deb"],
  ]) {
    expect(desktopWorkflow, `desktop workflow 未生成稳定副本：${asset}`)
      .toContain(`one '${pattern}' ${asset}`);
  }
  expect(mobileWorkflow).toContain("dist/nyra-android.apk");
  expect(signing).toContain("APK");
  expect(signing).toContain("SHA256SUMS");
  expect(signing).toContain("未签名");

  // Release 模板的签名说明必须与 SIGNING.md 一致，不能把校验和签名
  // 误写成桌面代码签名，也不能漏掉 macOS 公证边界。
  expect(releaseBody).toContain("generate_release_notes: true");
  expect(releaseBody).toContain("Android APK 使用 Nyra 正式发布证书签名");
  expect(releaseBody).toContain("SHA256SUMS 使用 Sigstore keyless 签名");
  expect(releaseBody).toContain("Windows 桌面安装程序目前未做 Authenticode 代码签名");
  expect(releaseBody).toContain("macOS DMG 目前只有 ad-hoc 签名，未经 Apple 公证");
  expect(releaseBody).toContain("Node 命令行版 Windows/macOS 二进制目前未做代码签名");
});

// English README parity: keep user-facing capability, beta boundary and privacy claims visible.
test("README.en.md documents implemented features, beta limits and local privacy boundaries", () => {
  const readme = read("README.en.md");
  expect(readme).toContain("## Features");
  expect(readme).toContain("## Status");
  expect(readme).toContain("## Privacy");

  // Approval is the default safety boundary; non-interactive runs must not silently approve.
  expect(readme).toContain("Approval before sensitive actions");
  expect(readme).toContain("refused rather than silently authorized");

  // Do not imply cross-network phone access or production readiness is already available.
  expect(readme).toContain("in beta (0.5.x)");
  expect(readme).toContain("coming soon");

  // Privacy claims must preserve the provider boundary and local credential storage.
  expect(readme).toContain("stored on the local machine");
  expect(readme).toContain("subject to that provider's terms and privacy policy");
  expect(readme).toContain("not in project files or logs");
});
