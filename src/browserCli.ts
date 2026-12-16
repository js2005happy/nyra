// src/browserCli.ts — `nyra browser` 子命令：本机 Chrome / Edge 的命令行入口。
//
//   nyra browser launch [--chrome|--edge] [--port N]
//   nyra browser navigate <网址> [--chrome|--edge]
//   nyra browser tabs [list|new <网址>|switch <id>|close <id>] [--chrome|--edge]
//   nyra browser read [--chrome|--edge]
//   nyra browser click <CSS 选择器> [--chrome|--edge]
//   nyra browser type <CSS 选择器> <文字> [--append] [--chrome|--edge]
//   nyra browser shot [--out <路径>] [--chrome|--edge]
//   nyra browser stop [--chrome|--edge]
//
// 浏览器没开时自动启动（Nyra 自己的 profile，不碰真实浏览器 profile）；
// 没给 --chrome/--edge 时沿用启动记录里的浏览器（没记录默认 Chrome）。
// 只读动作不拦紧急停止，写动作拦（与工具层同口径，见 tools.ts 的
// requireBrowserNotStopped）。当前标签页记在启动记录的 target_id 里，
// tabs switch/new 写，之后每次命令连上它。

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CDPBrowser } from "./cdpBrowser.ts";
import {
  browserKindName,
  connectBrowserForCli,
  readBrowserLaunchRecord,
  setActiveTarget,
  stopLaunchedBrowser,
  type BrowserKind,
} from "./browserUse.ts";
import { isComputerStopped, readComputerStop } from "./computerGuard.ts";
import { assertPublicUrl } from "./net.ts";

const USAGE = `用法：
  nyra browser launch [--chrome|--edge] [--port N]     启动（或连上已在跑的）浏览器
  nyra browser navigate <网址> [--chrome|--edge]       打开网址并读页面
  nyra browser tabs [list|new <网址>|switch <id>|close <id>] [--chrome|--edge]
                                                       管标签页（不给动作默认 list）
  nyra browser read [--chrome|--edge]                  读当前页面的标题与可见文本
  nyra browser click <CSS 选择器> [--chrome|--edge]    点页面上的元素
  nyra browser type <CSS 选择器> <文字> [--append] [--chrome|--edge]
                                                       往元素里输文字（默认先清空再输）
  nyra browser shot [--out <路径>] [--chrome|--edge]   截当前页面（默认存 ~/.nyra/browser-shot-<时间戳>.png）
  nyra browser stop [--chrome|--edge]                  关掉 Nyra 启动的浏览器（你自己开的不碰）
详见 docs/browser-use.md。`;

interface BrowserFlags {
  kind: BrowserKind | null;
  port?: number | undefined;
  append: boolean;
  out?: string | undefined;
  positionals: string[];
}

function parseBrowserArgs(args: string[]): BrowserFlags {
  let kind: BrowserKind | null = null;
  let port: number | undefined;
  let append = false;
  let out: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) continue;
    if (a === "--chrome" || a === "--edge") {
      const k: BrowserKind = a === "--chrome" ? "chrome" : "edge";
      if (kind && kind !== k) throw new Error("只能选一个浏览器（--chrome 或 --edge）");
      kind = k;
    } else if (a === "--append") {
      append = true;
    } else if (a === "--port") {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error("--port 后面要跟 1-65535 的端口号");
      port = n;
    } else if (a === "--out") {
      out = args[++i];
      if (!out) throw new Error("--out 后面要跟保存路径");
    } else if (a.startsWith("--")) {
      throw new Error(`不认识的参数：${a}（nyra browser --help 看用法）`);
    } else {
      positionals.push(a);
    }
  }
  return { kind, port, append, out, positionals };
}

/** 没给 --chrome/--edge 时沿用启动记录里的浏览器，没记录默认 Chrome。 */
function resolveKind(home: string, flagKind: BrowserKind | null): BrowserKind {
  if (flagKind) return flagKind;
  return readBrowserLaunchRecord(home)?.browser ?? "chrome";
}

/** CLI 的紧急停止检查：写动作才拦，只读动作不拦（与工具层同口径）。 */
function requireBrowserNotStoppedCli(home: string): void {
  if (!isComputerStopped(home)) return;
  const stop = readComputerStop(home);
  throw new Error(
    `浏览器操作已紧急停止${stop?.reason ? `（${stop.reason}）` : ""}，先解除再动手（nyra computer stop clear）`,
  );
}

function assertHttpUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`只支持打开 http/https 网址：${url}`);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new Error(`只支持打开 http/https 网址：${url}`);
  }
}

async function printSnapshot(browser: CDPBrowser): Promise<void> {
  let title = "";
  try { title = await browser.title(); } catch { title = ""; }
  let current = "";
  try { current = await browser.currentUrl(); } catch { current = ""; }
  let text = "";
  try { text = await browser.visibleText(); } catch { text = ""; }
  if (title) console.log(`标题：${title}`);
  if (current) console.log(`页面：${current}`);
  if (text) console.log(text);
}

export async function browserMain(args: string[], home: string): Promise<number> {
  let flags: BrowserFlags;
  try {
    flags = parseBrowserArgs(args);
  } catch (err) {
    console.error(`错误：${err instanceof Error ? err.message : String(err)}`);
    console.log(USAGE);
    return 1;
  }
  const sub = flags.positionals[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    console.log(USAGE);
    return 0;
  }
  const kind = resolveKind(home, flags.kind);
  try {
    switch (sub) {
      case "launch": {
        const ensured = await connectBrowserForCli(home, kind, flags.port === undefined ? {} : { port: flags.port });
        const rec = readBrowserLaunchRecord(home);
        console.log(
          `${ensured.launched ? "已启动" : "已连接"}：${browserKindName(ensured.kind)}（端口 ${ensured.port}${ensured.pid ? `、pid ${ensured.pid}` : ""}）`,
        );
        if (rec) console.log(`profile：${rec.profile}`);
        return 0;
      }
      case "navigate": {
        const url = flags.positionals[1];
        if (!url) throw new Error("navigate 要给网址（nyra browser navigate <网址>）");
        assertHttpUrl(url);
        // 第 73 批：机主本人敲的命令也过元数据硬线预检（allowPrivate 放行私网、
        // 元数据/链路本地段放不掉）；浏览器自解析钉不了 IP，残余登记见 tools.ts。
        await assertPublicUrl(url, { allowPrivate: true });
        requireBrowserNotStoppedCli(home);
        const ensured = await connectBrowserForCli(home, kind);
        await ensured.browser.navigate(url);
        await printSnapshot(ensured.browser);
        ensured.browser.close();
        return 0;
      }
      case "read": {
        const ensured = await connectBrowserForCli(home, kind);
        await printSnapshot(ensured.browser);
        ensured.browser.close();
        return 0;
      }
      case "click": {
        const selector = flags.positionals[1];
        if (!selector) throw new Error("click 要给 CSS 选择器（nyra browser click <CSS 选择器>）");
        requireBrowserNotStoppedCli(home);
        const ensured = await connectBrowserForCli(home, kind);
        await ensured.browser.click(selector);
        console.log(`已点击：${selector}`);
        await printSnapshot(ensured.browser);
        ensured.browser.close();
        return 0;
      }
      case "type": {
        const selector = flags.positionals[1];
        const text = flags.positionals.slice(2).join(" ");
        if (!selector || !text) throw new Error("type 要给 CSS 选择器和文字（nyra browser type <CSS 选择器> <文字>）");
        requireBrowserNotStoppedCli(home);
        const ensured = await connectBrowserForCli(home, kind);
        await ensured.browser.type(selector, text, flags.append ? "append" : "replace");
        console.log(`已输入：${selector}（${text.length} 个字符）`);
        await printSnapshot(ensured.browser);
        ensured.browser.close();
        return 0;
      }
      case "shot": {
        const ensured = await connectBrowserForCli(home, kind);
        const png = await ensured.browser.screenshot();
        const out = flags.out ?? join(home, ".nyra", `browser-shot-${Date.now()}.png`);
        writeFileSync(out, png);
        console.log(`已截图并保存：${out}（PNG，${png.length} 字节）`);
        ensured.browser.close();
        return 0;
      }
      case "tabs": {
        const action = flags.positionals[1] ?? "list";
        if (action === "list") {
          const ensured = await connectBrowserForCli(home, kind);
          const targets = await ensured.browser.listTargets();
          if (!targets.length) {
            console.log("浏览器里没有打开的标签页");
          } else {
            console.log(`标签页（共 ${targets.length} 个）：`);
            for (const t of targets) console.log(`[${t.id}] ${t.title || "（无标题）"} ${t.url}`);
          }
          ensured.browser.close();
          return 0;
        }
        if (action === "new") {
          const url = flags.positionals[2];
          if (!url) throw new Error("tabs new 要给网址（nyra browser tabs new <网址>）");
          assertHttpUrl(url);
          await assertPublicUrl(url, { allowPrivate: true });
          requireBrowserNotStoppedCli(home);
          const ensured = await connectBrowserForCli(home, kind);
          const created = await ensured.browser.newTarget(url);
          try {
            const switched = await ensured.browser.connectToTarget(created.id);
            ensured.browser.close();
            setActiveTarget(home, created.id);
            console.log(`已新开标签页：${created.title || created.url}（id ${created.id}）`);
            switched.close();
          } catch {
            console.log(`已新开标签页：${created.title || created.url}（id ${created.id}）`);
          }
          return 0;
        }
        if (action === "switch") {
          const targetId = flags.positionals[2];
          if (!targetId) throw new Error("tabs switch 要给标签页 id（先 nyra browser tabs list 列出标签页）");
          requireBrowserNotStoppedCli(home);
          const ensured = await connectBrowserForCli(home, kind);
          const switched = await ensured.browser.connectToTarget(targetId);
          ensured.browser.close();
          setActiveTarget(home, targetId);
          console.log(`已切到标签页：${targetId}`);
          await printSnapshot(switched);
          switched.close();
          return 0;
        }
        if (action === "close") {
          const targetId = flags.positionals[2];
          if (!targetId) throw new Error("tabs close 要给标签页 id（先 nyra browser tabs list 列出标签页）");
          requireBrowserNotStoppedCli(home);
          const ensured = await connectBrowserForCli(home, kind);
          await ensured.browser.closeTarget(targetId);
          console.log(`已关闭标签页：${targetId}`);
          ensured.browser.close();
          return 0;
        }
        throw new Error(`不支持的标签页动作：${action}（用 list/new/switch/close）`);
      }
      case "stop": {
        console.log(stopLaunchedBrowser(home));
        return 0;
      }
      default:
        throw new Error(`不认识的子命令：${sub}（nyra browser --help 看用法）`);
    }
  } catch (err) {
    console.error(`错误：${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
