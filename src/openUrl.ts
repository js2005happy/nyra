// src/openUrl.ts — 用系统默认浏览器打开 http(s) 链接（第 49 批收口）。
//
// 此前 cli.ts / sso.ts 各写一份 spawn(opener)：
//   - Windows 走 `cmd /c start "" <url>`：cmd.exe 会按自己的规则再解析一遍
//     命令行，URL 查询串里的 `&`（授权链接必带）会被当成命令分隔符——
//     轻则链接被截断，重则 IdP 发现文档里 authorization_endpoint 预置的
//     `&<命令>&` 片段在用户机器上执行。Node/Bun 的参数引用不挡 cmd 的 `&`。
//   - 三平台都整份继承 process.env，API Key / 密码箱密码一路漏进浏览器进程。
// 现在：只认 http/https、Windows 经 PowerShell Start-Process 且 URL 只经
// 环境变量传递（不进命令行、不被 shell 解释）、环境走白名单 + 图形会话变量。
import { spawn } from "node:child_process";
import { buildChildEnv } from "./childEnv.ts";

/** 图形会话变量：xdg-open / open 找桌面会话要用，不是凭据。 */
const GUI_ENV_VARS = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "XDG_CURRENT_DESKTOP",
] as const;

export interface OpenerCommand {
  command: string;
  args: string[];
  /** 额外环境变量（Windows 下 URL 经它传递，不进命令行）。 */
  env: Record<string, string>;
}

/** 算出打开链接的 spawn 参数（纯函数，可单测）；非 http/https 返回 null。 */
export function openerCommand(platform: string, url: string): OpenerCommand | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (platform === "win32") {
    return {
      command: "powershell",
      args: ["-NoProfile", "-NonInteractive", "-Command", "Start-Process $env:NYRA_OPEN_URL"],
      env: { NYRA_OPEN_URL: url },
    };
  }
  if (platform === "darwin") return { command: "open", args: [url], env: {} };
  return { command: "xdg-open", args: [url], env: {} };
}

/** 尽力打开浏览器；打不开返回 false（调用方已把链接打印给用户，不阻塞）。 */
export function openUrlInBrowser(url: string): boolean {
  const opener = openerCommand(process.platform, url);
  if (!opener) return false;
  const guiEnv: Record<string, string> = {};
  for (const key of GUI_ENV_VARS) {
    const value = process.env[key];
    if (value !== undefined) guiEnv[key] = value;
  }
  try {
    const child = spawn(opener.command, opener.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: buildChildEnv({ ...guiEnv, ...opener.env }),
    });
    child.on("error", () => { /* 打不开不阻塞：链接已经打印出来了 */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
