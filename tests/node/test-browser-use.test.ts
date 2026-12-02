// tests/node/test-browser-use.test.ts — Chrome/Edge 浏览器 use 批。
// 全部 mock：假 transport / 假 fetch / 假 spawn / 假浏览器对象，不真起浏览器，不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CDPBrowser, type CDPTransport } from "../../src/cdpBrowser.ts";
import {
  ensureBrowser,
  findBrowserExecutable,
  browserExecutableCandidates,
  browserWhichNames,
  browserProfileDir,
  browserLaunchedRecordPath,
  readBrowserLaunchRecord,
  stopLaunchedBrowser,
  parseBrowserKind,
  browserKindName,
} from "../../src/browserUse.ts";
import { executeTool, newToolContext, type ToolContext } from "../../src/tools.ts";
import { setComputerStop } from "../../src/computerGuard.ts";

function reply(id: number, result: Record<string, unknown>): string {
  return JSON.stringify({ id, result });
}

/** 假 transport：按脚本队列回消息，记录发出的 JSON。 */
class FakeTransport implements CDPTransport {
  sent: string[] = [];
  closed = false;
  private readonly replies: string[];
  constructor(replies: string[] = []) {
    this.replies = [...replies];
  }
  sendText(text: string): void {
    this.sent.push(text);
  }
  async recvText(): Promise<string> {
    const next = this.replies.shift();
    if (next === undefined) throw new Error("no reply scripted");
    return next;
  }
  close(): void {
    this.closed = true;
  }
}

function sentJson(t: FakeTransport, i: number): Record<string, unknown> {
  return JSON.parse(t.sent[i]) as Record<string, unknown>;
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json" },
  });
}

function pageTargets(port: number, id = "ABC"): Record<string, unknown>[] {
  return [{
    type: "page",
    id,
    title: "测试页",
    url: "https://example.com/",
    webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${id}`,
  }];
}

/** 按端口返回不同浏览器的假 fetch：9222 上是 Edge，9223 上是 Chrome。 */
function versionFetch(chromePorts: number[], edgePorts: number[]): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    const port = Number(/:(\d+)\//.exec(url)?.[1] ?? 0);
    if (url.includes("/json/version")) {
      if (edgePorts.includes(port)) return jsonResponse({ Browser: "Microsoft Edge/120.0.0.0 (Edg/120.0.0.0)" });
      if (chromePorts.includes(port)) return jsonResponse({ Browser: "Chrome/120.0.0.0" });
      throw new Error("fetch failed");
    }
    if (url.includes("/json/list") || url.includes("/json")) {
      if (chromePorts.includes(port) || edgePorts.includes(port)) return jsonResponse(pageTargets(port));
      throw new Error("fetch failed");
    }
    throw new Error(`no route: ${url}`);
  }) as unknown as typeof fetch;
}

// ---- 浏览器选择与发现 ----

test("BrowserUseTest.test_parse_browser_kind", () => {
  expect(parseBrowserKind(undefined)).toBe("chrome");
  expect(parseBrowserKind(null)).toBe("chrome");
  expect(parseBrowserKind("")).toBe("chrome");
  expect(parseBrowserKind("chrome")).toBe("chrome");
  expect(parseBrowserKind("edge")).toBe("edge");
  expect(() => parseBrowserKind("firefox")).toThrow("浏览器只能是 chrome 或 edge，收到：firefox");
  expect(browserKindName("chrome")).toBe("Chrome");
  expect(browserKindName("edge")).toBe("Edge");
});

test("BrowserUseTest.test_executable_candidates_three_platforms", () => {
  const winChrome = browserExecutableCandidates("chrome", "win32");
  expect(winChrome.some((p) => p.endsWith("chrome.exe"))).toBe(true);
  const winEdge = browserExecutableCandidates("edge", "win32");
  expect(winEdge.some((p) => p.endsWith("msedge.exe"))).toBe(true);
  expect(browserExecutableCandidates("chrome", "darwin")).toEqual([
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ]);
  expect(browserExecutableCandidates("edge", "darwin")).toEqual([
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ]);
  // Linux 全靠 which，常规路径是空的。
  expect(browserExecutableCandidates("chrome", "linux")).toEqual([]);
  expect(browserExecutableCandidates("edge", "linux")).toEqual([]);
});

test("BrowserUseTest.test_which_names", () => {
  expect(browserWhichNames("chrome", "win32")).toEqual(["chrome"]);
  expect(browserWhichNames("edge", "win32")).toEqual(["msedge"]);
  expect(browserWhichNames("chrome", "linux")).toContain("google-chrome-stable");
  expect(browserWhichNames("edge", "linux")).toContain("microsoft-edge-stable");
  expect(browserWhichNames("edge", "darwin")).toContain("microsoft-edge");
});

test("BrowserUseTest.test_find_executable_prefers_candidates_then_which", () => {
  const candidates = browserExecutableCandidates("chrome", "win32");
  // 第一个候选不存在、第二个存在 → 返回第二个。
  const found = findBrowserExecutable("chrome", {
    platform: "win32",
    pathExists: (p) => p === candidates[1],
    which: () => null,
  });
  expect(found).toBe(candidates[1]);
  // 常规路径都没有 → 走 which。
  expect(findBrowserExecutable("chrome", {
    platform: "win32",
    pathExists: () => false,
    which: (name) => (name === "chrome" ? "C:\\tools\\chrome.exe" : null),
  })).toBe("C:\\tools\\chrome.exe");
  // 都没有 → null，调用方报中文错。
  expect(findBrowserExecutable("edge", {
    platform: "linux",
    pathExists: () => false,
    which: () => null,
  })).toBeNull();
});

test("BrowserUseTest.test_profile_dir_is_nyra_own", () => {
  const home = "/tmp/fake-home";
  expect(browserProfileDir(home, "chrome")).toBe(join(home, "browser-profiles", "chrome"));
  expect(browserProfileDir(home, "edge")).toBe(join(home, "browser-profiles", "edge"));
  // 不是真实浏览器 profile（不含 Google/Microsoft 的用户数据目录）。
  expect(browserProfileDir(home, "chrome")).not.toContain("Google");
});

// ---- 自动启动（假 spawn / 假 fetch / 假 transport） ----

test("BrowserUseTest.test_ensure_connects_running_chrome_without_launch", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  let spawned = 0;
  const ensured = await ensureBrowser({
    home,
    browser: "chrome",
    fetchImpl: versionFetch([9222], []),
    transport: new FakeTransport(),
    spawnImpl: () => { spawned += 1; return { pid: 1, unref: () => {} }; },
  });
  expect(ensured.launched).toBe(false);
  expect(ensured.port).toBe(9222);
  expect(ensured.kind).toBe("chrome");
  expect(spawned).toBe(0);
  ensured.browser.close();
  // 连上已在跑的也写启动记录（没 pid：不是 Nyra 启动的，stop 不杀）。
  const rec = readBrowserLaunchRecord(home);
  expect(rec?.browser).toBe("chrome");
  expect(rec?.port).toBe(9222);
  expect(rec?.pid).toBeUndefined();
});

test("BrowserUseTest.test_ensure_edge_on_port_falls_through_to_next_port_and_launches", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  const spawns: { cmd: string; args: string[] }[] = [];
  const ensured = await ensureBrowser({
    home,
    browser: "chrome",
    fetchImpl: versionFetch([9223], [9222]),
    transport: new FakeTransport(),
    portFreeImpl: async (p) => p === 9223,
    discoveryDeps: {
      platform: "linux",
      pathExists: () => false,
      which: (name) => (name === "google-chrome-stable" ? "/usr/bin/google-chrome-stable" : null),
    },
    spawnImpl: (cmd, args) => {
      spawns.push({ cmd, args });
      return { pid: 4242, unref: () => {} };
    },
    sleepMs: async () => {},
  });
  expect(ensured.launched).toBe(true);
  expect(ensured.port).toBe(9223);
  expect(ensured.pid).toBe(4242);
  ensured.browser.close();
  expect(spawns.length).toBe(1);
  expect(spawns[0].cmd).toBe("/usr/bin/google-chrome-stable");
  // 启动参数构造：调试端口 + Nyra 自己的 profile + 不碰真实 profile 的两个开关。
  expect(spawns[0].args).toContain("--remote-debugging-port=9223");
  expect(spawns[0].args).toContain(`--user-data-dir=${join(home, "browser-profiles", "chrome")}`);
  expect(spawns[0].args).toContain("--no-first-run");
  expect(spawns[0].args).toContain("--no-default-browser-check");
  const rec = readBrowserLaunchRecord(home);
  expect(rec?.pid).toBe(4242);
  expect(rec?.port).toBe(9223);
});

/** 假启动一次 ensureBrowser，返回 spawn 收到的启动参数（DISPLAY 与 headless 可控）。 */
async function launchArgs(opts: { display?: string; headless?: boolean }): Promise<string[]> {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  const prevDisplay = process.env.DISPLAY;
  if (opts.display === undefined) delete process.env.DISPLAY;
  else process.env.DISPLAY = opts.display;
  try {
    const spawns: { cmd: string; args: string[] }[] = [];
    const ensured = await ensureBrowser({
      home,
      browser: "chrome",
      fetchImpl: versionFetch([9223], [9222]),
      transport: new FakeTransport(),
      portFreeImpl: async (p) => p === 9223,
      discoveryDeps: {
        platform: "linux",
        pathExists: () => false,
        which: (name) => (name === "google-chrome-stable" ? "/usr/bin/google-chrome-stable" : null),
      },
      spawnImpl: (cmd, args) => {
        spawns.push({ cmd, args });
        return { pid: 4242, unref: () => {} };
      },
      sleepMs: async () => {},
      ...(opts.headless !== undefined ? { headless: opts.headless } : {}),
    });
    ensured.browser.close();
    expect(spawns.length).toBe(1);
    return spawns[0].args;
  } finally {
    if (prevDisplay === undefined) delete process.env.DISPLAY;
    else process.env.DISPLAY = prevDisplay;
  }
}

test("BrowserUseTest.test_ensure_headless_by_default_without_display_on_linux", async () => {
  // 无显示器的 Linux 默认 headless：CI/服务器上带界面的 Chrome 起不来，/json 15 秒等不到。
  const args = await launchArgs({});
  expect(args).toContain("--headless=new");
});

test("BrowserUseTest.test_ensure_visible_when_display_set_on_linux", async () => {
  // 有显示器时仍可见启动（桌面用户能看到浏览器窗口）。
  const args = await launchArgs({ display: ":0" });
  expect(args).not.toContain("--headless=new");
});

test("BrowserUseTest.test_ensure_explicit_headless_false_respected_without_display", async () => {
  // 显式 headless=false 优先于默认（调用方明确要可见窗口时不强制 headless）。
  const args = await launchArgs({ headless: false });
  expect(args).not.toContain("--headless=new");
});

test("BrowserUseTest.test_ensure_explicit_headless_true_respected_with_display", async () => {
  // 显式 headless=true 优先于默认（有显示器也按调用方要求走 headless）。
  const args = await launchArgs({ display: ":0", headless: true });
  expect(args).toContain("--headless=new");
});

test("BrowserUseTest.test_ensure_explicit_port_wrong_browser_errors", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  await expect(ensureBrowser({
    home,
    browser: "chrome",
    port: 9222,
    fetchImpl: versionFetch([], [9222]),
    transport: new FakeTransport(),
  })).rejects.toThrow("端口 9222 上跑的是 Edge，你要的是 Chrome");
});

test("BrowserUseTest.test_ensure_no_executable_errors_in_chinese", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  await expect(ensureBrowser({
    home,
    browser: "edge",
    fetchImpl: (async () => { throw new Error("fetch failed"); }) as unknown as typeof fetch,
    portFreeImpl: async () => true,
    discoveryDeps: { platform: "linux", pathExists: () => false, which: () => null },
  })).rejects.toThrow("本机没找到 Edge");
});

test("BrowserUseTest.test_ensure_launch_timeout_errors", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  let spawned = 0;
  await expect(ensureBrowser({
    home,
    browser: "chrome",
    fetchImpl: (async () => { throw new Error("fetch failed"); }) as unknown as typeof fetch,
    portFreeImpl: async () => true,
    discoveryDeps: {
      platform: "linux",
      pathExists: () => false,
      which: () => "/usr/bin/google-chrome-stable",
    },
    spawnImpl: () => { spawned += 1; return { pid: 999999, unref: () => {} }; },
    launchTimeoutMs: 50,
    sleepMs: async () => {},
  })).rejects.toThrow("浏览器启动超时");
  expect(spawned).toBe(1);
});

test("BrowserUseTest.test_ensure_no_home_only_connects_never_launches", async () => {
  let spawned = 0;
  await expect(ensureBrowser({
    home: null,
    browser: "chrome",
    fetchImpl: (async () => { throw new Error("fetch failed"); }) as unknown as typeof fetch,
    spawnImpl: () => { spawned += 1; return { pid: 1, unref: () => {} }; },
  })).rejects.toThrow("未检测到本机浏览器");
  expect(spawned).toBe(0);
});

/** 在指定 NYRA_BROWSER_NO_AUTOLAUNCH 值下跑一段，跑完恢复（与 DISPLAY 的处理同 pattern）。 */
async function withNoAutolaunch<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.NYRA_BROWSER_NO_AUTOLAUNCH;
  if (value === undefined) delete process.env.NYRA_BROWSER_NO_AUTOLAUNCH;
  else process.env.NYRA_BROWSER_NO_AUTOLAUNCH = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.NYRA_BROWSER_NO_AUTOLAUNCH;
    else process.env.NYRA_BROWSER_NO_AUTOLAUNCH = prev;
  }
}

test("BrowserUseTest.test_ensure_no_autolaunch_env_never_spawns", async () => {
  // 开关置 1 时不启动：可执行文件找得到也不 spawn，没浏览器就快速报未检测到。
  // 否则暂缓测试与桥接测试在 CI 上依赖真浏览器 + 真网络（启动真 Chrome + 打开真实网址），
  // 负载重时 15 秒超时，跑完占着 9222 端口还会污染后面的测试。
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  let spawned = 0;
  await withNoAutolaunch("1", () => expect(ensureBrowser({
    home,
    browser: "chrome",
    fetchImpl: (async () => { throw new Error("fetch failed"); }) as unknown as typeof fetch,
    portFreeImpl: async () => true,
    discoveryDeps: {
      platform: "linux",
      pathExists: () => false,
      which: () => "/usr/bin/google-chrome-stable",
    },
    spawnImpl: () => { spawned += 1; return { pid: 1, unref: () => {} }; },
    sleepMs: async () => {},
  })).rejects.toThrow("未检测到本机浏览器"));
  expect(spawned).toBe(0);
});

test("BrowserUseTest.test_ensure_no_autolaunch_env_still_connects_running_browser", async () => {
  // 开关只禁启动、不禁连接：端口上已有同种浏览器照样直接连，不 spawn。
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  let spawned = 0;
  const ensured = await withNoAutolaunch("1", () => ensureBrowser({
    home,
    browser: "chrome",
    fetchImpl: versionFetch([9222], []),
    transport: new FakeTransport(),
    spawnImpl: () => { spawned += 1; return { pid: 1, unref: () => {} }; },
  }));
  expect(ensured.launched).toBe(false);
  expect(ensured.port).toBe(9222);
  expect(spawned).toBe(0);
  ensured.browser.close();
});

test("BrowserUseTest.test_ensure_no_autolaunch_env_other_values_launch", async () => {
  // 只有严格等于 "1" 才关自动启动，别的值（这里验 "0"）照常启动。
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  const spawns: { cmd: string; args: string[] }[] = [];
  await withNoAutolaunch("0", async () => {
    const ensured = await ensureBrowser({
      home,
      browser: "chrome",
      fetchImpl: versionFetch([9223], [9222]),
      transport: new FakeTransport(),
      portFreeImpl: async (p) => p === 9223,
      discoveryDeps: {
        platform: "linux",
        pathExists: () => false,
        which: (name) => (name === "google-chrome-stable" ? "/usr/bin/google-chrome-stable" : null),
      },
      spawnImpl: (cmd, args) => {
        spawns.push({ cmd, args });
        return { pid: 4242, unref: () => {} };
      },
      sleepMs: async () => {},
    });
    ensured.browser.close();
  });
  expect(spawns.length).toBe(1);
});

// ---- 启动记录与停止 ----

test("BrowserUseTest.test_stop_launched_browser", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  // 没记录。
  expect(stopLaunchedBrowser(home)).toContain("没有 Nyra 启动的浏览器在跑");
  // 记录里有 pid 但进程已经不在了：清理记录，不报错。
  writeFileSync(browserLaunchedRecordPath(home), JSON.stringify({
    browser: "chrome", port: 9222, pid: 999999,
    profile: join(home, "browser-profiles", "chrome"), started_at: new Date().toISOString(),
  }));
  expect(stopLaunchedBrowser(home)).toContain("已经不在了");
  expect(readBrowserLaunchRecord(home)).toBeNull();
  expect(existsSync(browserLaunchedRecordPath(home))).toBe(false);
  // 记录里没 pid（用户自己开的）：不杀进程，只清记录。
  writeFileSync(browserLaunchedRecordPath(home), JSON.stringify({
    browser: "edge", port: 9222,
    profile: join(home, "browser-profiles", "edge"), started_at: new Date().toISOString(),
  }));
  const out = stopLaunchedBrowser(home);
  expect(out).toContain("不是 Nyra 启动的");
  expect(readBrowserLaunchRecord(home)).toBeNull();
});

// ---- CDP 协议层：type / tabs ----

test("BrowserUseTest.test_cdp_type_replace_focuses_selects_and_inserts", async () => {
  const transport = new FakeTransport([
    reply(1, { result: { type: "string", value: "{\"x\":100,\"y\":50}" } }),
    reply(2, {}),
    reply(3, {}),
    reply(4, {}),
    reply(5, {}),
  ]);
  const browser = new CDPBrowser("ws://127.0.0.1:9222/devtools/page/ABC", { transport, timeoutMs: 1000 });
  const out = await browser.type("#q", "你好");
  expect(out).toBe("已输入：#q（2 个字符）");
  expect(sentJson(transport, 0).method).toBe("Runtime.evaluate");
  expect(String(sentJson(transport, 0).params?.expression)).toContain("getBoundingClientRect");
  expect(sentJson(transport, 1)).toEqual({ id: 2, method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 100, y: 50, button: "left", clickCount: 1 } });
  expect(sentJson(transport, 2)).toEqual({ id: 3, method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: 100, y: 50, button: "left", clickCount: 1 } });
  // replace：点完先全选再输。
  expect(String(sentJson(transport, 3).params?.expression)).toContain("select");
  expect(sentJson(transport, 4)).toEqual({ id: 5, method: "Input.insertText", params: { text: "你好" } });
  browser.close();
});

test("BrowserUseTest.test_cdp_type_append_skips_select", async () => {
  const transport = new FakeTransport([
    reply(1, { result: { type: "string", value: "{\"x\":10,\"y\":20}" } }),
    reply(2, {}),
    reply(3, {}),
    reply(4, {}),
  ]);
  const browser = new CDPBrowser("ws://127.0.0.1:9222/devtools/page/ABC", { transport, timeoutMs: 1000 });
  await browser.type("#q", "追加", "append");
  expect(transport.sent.length).toBe(4);
  expect(sentJson(transport, 3).method).toBe("Input.insertText");
  browser.close();
});

test("BrowserUseTest.test_cdp_type_missing_element_errors", async () => {
  const transport = new FakeTransport([
    reply(1, { result: { type: "string", value: "NOT_FOUND" } }),
  ]);
  const browser = new CDPBrowser("ws://127.0.0.1:9222/devtools/page/ABC", { transport, timeoutMs: 1000 });
  await expect(browser.type("#nope", "x")).rejects.toThrow("未找到元素：#nope");
  browser.close();
});

test("BrowserUseTest.test_cdp_tab_statics", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (input: unknown, init?: Record<string, unknown>) => {
    const url = String(input);
    calls.push(`${String(init?.method ?? "GET")} ${url}`);
    if (url.includes("/json/new")) {
      return jsonResponse({ id: "NEW", title: "", url: "https://b.example/", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/NEW" });
    }
    if (url.includes("/json/close/")) return jsonResponse({});
    return jsonResponse([
      { type: "page", id: "T1", title: "标签页一", url: "https://a.example/", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/T1" },
      { type: "background_page", id: "BG", title: "后台", url: "chrome://x" },
      { type: "page", id: "T2", title: "标签页二", url: "https://b.example/", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/T2" },
    ]);
  }) as unknown as typeof fetch;
  // list 只收 type === "page" 的。
  const targets = await CDPBrowser.listTargets(9222, fetchImpl);
  expect(targets.map((t) => t.id)).toEqual(["T1", "T2"]);
  // new：PUT /json/new?url=...
  const created = await CDPBrowser.newTarget(9222, "https://b.example/", fetchImpl);
  expect(created.id).toBe("NEW");
  expect(calls.some((c) => c.startsWith("PUT http://127.0.0.1:9222/json/new?"))).toBe(true);
  // close：GET /json/close/<id>。
  await CDPBrowser.closeTarget(9222, "T1", fetchImpl);
  expect(calls).toContain("GET http://127.0.0.1:9222/json/close/T1");
  // connectToTarget：按 id 挑，找不到报错。
  const transport = new FakeTransport();
  const tab = await CDPBrowser.connectToTarget(9222, "T2", { fetchImpl, transport });
  expect(tab.wsUrl).toBe("ws://127.0.0.1:9222/devtools/page/T2");
  tab.close();
  await expect(
    CDPBrowser.connectToTarget(9222, "ZZZ", { fetchImpl, transport }),
  ).rejects.toThrow("找不到标签页：ZZZ");
});

// ---- 工具层：browser_type / browser_tabs ----

function fakeBrowser(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const base = {
    navigate: async (url: string) => { calls.push({ method: "navigate", args: [url] }); return "ok"; },
    click: async (selector: string) => { calls.push({ method: "click", args: [selector] }); return "ok"; },
    type: async (selector: string, text: string, mode: string) => {
      calls.push({ method: "type", args: [selector, text, mode] });
      return `已输入：${selector}（${text.length} 个字符）`;
    },
    screenshot: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    title: async () => "测试页",
    currentUrl: async () => "https://example.com/",
    visibleText: async (_limit?: number) => "可见文本内容",
    listTargets: async () => {
      calls.push({ method: "listTargets", args: [] });
      return [
        { id: "T1", title: "标签页一", url: "https://a.example/", type: "page" },
        { id: "T2", title: "标签页二", url: "https://b.example/", type: "page" },
      ];
    },
    newTarget: async (url: string) => {
      calls.push({ method: "newTarget", args: [url] });
      return { id: "NEW", title: "", url, type: "page" };
    },
    closeTarget: async (targetId: string) => {
      calls.push({ method: "closeTarget", args: [targetId] });
    },
    connectToTarget: async (targetId: string) => {
      calls.push({ method: "connectToTarget", args: [targetId] });
      return fakeBrowser();
    },
    close: () => { calls.push({ method: "close", args: [] }); },
    _calls: calls,
  };
  return { ...base, ...overrides } as unknown as ToolContext["browser"] & { _calls: typeof calls };
}

function fullCtx(workdir: string, extra: Partial<ToolContext> = {}): ToolContext {
  return newToolContext({ workdir, mode: "full", interactive: false, ...extra });
}

test("BrowserUseTest.test_browser_type_replace_and_append", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const browser = fakeBrowser();
  const ctx = fullCtx(wd, { browser });
  const out = await executeTool("browser_type", { selector: "#q", text: "你好" }, ctx);
  expect(out.startsWith("已输入：#q（2 个字符）")).toBe(true);
  expect(out).toContain("可见文本内容");
  expect(browser._calls).toContainEqual({ method: "type", args: ["#q", "你好", "replace"] });
  const appended = await executeTool("browser_type", { selector: "#q", text: "追加", mode: "append" }, ctx);
  expect(appended.startsWith("已输入：#q（2 个字符）")).toBe(true);
  expect(browser._calls).toContainEqual({ method: "type", args: ["#q", "追加", "append"] });
});

test("BrowserUseTest.test_browser_type_bad_browser_arg_errors", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const ctx = fullCtx(wd, { browser: fakeBrowser() });
  const out = await executeTool("browser_type", { selector: "#q", text: "x", browser: "firefox" }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
  expect(out).toContain("浏览器只能是 chrome 或 edge");
});

test("BrowserUseTest.test_browser_tabs_list_new_switch_close", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const browser = fakeBrowser();
  const ctx = fullCtx(wd, { browser });
  // list：只读，标题与网址带不可信标记。
  const listed = await executeTool("browser_tabs", { action: "list" }, ctx);
  expect(listed).toContain("[T1] 标签页一 https://a.example/");
  expect(listed).toContain("[T2] 标签页二 https://b.example/");
  expect(listed).toContain("[untrusted-content ");
  // new：新开并切过去，ctx.browser 换成新连接。
  const created = await executeTool("browser_tabs", { action: "new", url: "https://b.example/" }, ctx);
  expect(created).toContain("已新开标签页");
  expect(created).toContain("NEW");
  expect(browser._calls).toContainEqual({ method: "newTarget", args: ["https://b.example/"] });
  expect(browser._calls).toContainEqual({ method: "connectToTarget", args: ["NEW"] });
  expect(ctx.browser).not.toBe(browser);
  // switch：切过去并返回快照。
  const ctx2 = fullCtx(wd, { browser: fakeBrowser() });
  const switched = await executeTool("browser_tabs", { action: "switch", target_id: "T2" }, ctx2);
  expect(switched.startsWith("已切到标签页：T2")).toBe(true);
  expect(switched).toContain("可见文本内容");
  // close：关掉后缓存的连接失效。
  const ctx3 = fullCtx(wd, { browser: fakeBrowser() });
  const closed = await executeTool("browser_tabs", { action: "close", target_id: "T2" }, ctx3);
  expect(closed).toBe("已关闭标签页：T2");
  expect(ctx3.browser).toBeNull();
});

test("BrowserUseTest.test_browser_tabs_arg_errors", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const ctx = fullCtx(wd, { browser: fakeBrowser() });
  expect(await executeTool("browser_tabs", { action: "switch" }, ctx)).toContain("target_id");
  expect(await executeTool("browser_tabs", { action: "close" }, ctx)).toContain("target_id");
  expect(await executeTool("browser_tabs", { action: "new" }, ctx)).toContain("new 要给 url");
  expect(await executeTool("browser_tabs", { action: "new", url: "ftp://x/" }, ctx)).toContain("只支持打开 http/https 网址");
  expect(await executeTool("browser_tabs", { action: "bogus" }, ctx)).toContain("不支持的标签页动作");
});

test("BrowserUseTest.test_browser_navigate_with_edge_kind", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const ctx = fullCtx(wd, { browser: fakeBrowser() });
  const out = await executeTool("browser_navigate", { url: "https://example.com/", browser: "edge" }, ctx);
  expect(out).toContain("页面：https://example.com/");
  // 注入的假 browser 种类未知，getBrowser 不替它记 kind（生产里 ctx.browser
  // 一律由 getBrowser 自己连上并记 kind）。
  expect(ctx.browserKind).toBeUndefined();
});

test("BrowserUseTest.test_browser_switch_kind_closes_old_connection", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const browser = fakeBrowser();
  const ctx = fullCtx(wd, { browser, browserKind: "chrome" });
  // 换浏览器：先关旧连接，再连新的；本机没开就报“未检测到”（9222 上没浏览器）。
  const out = await executeTool("browser_navigate", { url: "https://example.com/", browser: "edge" }, ctx);
  expect(out.startsWith("错误：")).toBe(true);
  expect(out).toContain("未检测到本机浏览器");
  expect(browser._calls).toContainEqual({ method: "close", args: [] });
});

test("BrowserUseTest.test_emergency_stop_blocks_browser_writes_not_reads", async () => {
  const wd = mkdtempSync(join(tmpdir(), "nyra-browser-"));
  const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
  setComputerStop(home, { reason: "测试停机" });
  const ctx = fullCtx(wd, { home, browser: fakeBrowser() });
  // 写动作拦住。
  const nav = await executeTool("browser_navigate", { url: "https://example.com/" }, ctx);
  expect(nav.startsWith("错误：")).toBe(true);
  expect(nav).toContain("浏览器操作已紧急停止");
  expect(nav).toContain("测试停机");
  const typed = await executeTool("browser_type", { selector: "#q", text: "x" }, ctx);
  expect(typed).toContain("浏览器操作已紧急停止");
  const created = await executeTool("browser_tabs", { action: "new", url: "https://example.com/" }, ctx);
  expect(created).toContain("浏览器操作已紧急停止");
  // 只读动作不拦：截图与列标签页照常。
  const shot = await executeTool("browser_screenshot", {}, ctx);
  expect(shot).toContain("已截图并保存：");
  const listed = await executeTool("browser_tabs", { action: "list" }, ctx);
  expect(listed).toContain("[T1] 标签页一");
});
