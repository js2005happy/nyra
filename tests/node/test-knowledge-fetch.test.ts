// tests/node/test-knowledge-fetch.test.ts — 第 9 批：缺口 32，知识库 fetch
// 带最小本地 JS 渲染。全部用注入的假 fetch / 假渲染函数测，不真联网、
// 不真启浏览器（除 renderPageWithChrome 的假 chrome 脚本与 /bin/false
// 两项本地进程测试外）。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeBase, KnowledgeError, knowledgeMain } from "../../src/knowledge.ts";
import { RunStore } from "../../src/runs.ts";
import {
  checkRobots, defaultRenderFn, fetchPageForKnowledge, findRenderChrome,
  renderPageWithChrome, robotsAllows,
  type KnowledgeFetchFn, type RenderFn,
} from "../../src/knowledgeFetch.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function kbAt(home: string): KnowledgeBase {
  const kb = new KnowledgeBase(join(home, "knowledge"));
  kb.create("web", "测试库");
  return kb;
}

function collectEvents(home: string): Record<string, unknown>[] {
  const store = new RunStore(join(home, "runs"));
  const out: Record<string, unknown>[] = [];
  for (const s of store.list()) out.push(...store.readEvents(s.run_id));
  return out;
}

function ofType(home: string, type: string): Record<string, unknown>[] {
  return collectEvents(home).filter((e) => e.type === type);
}

const STATIC_HTML =
  "<html><head><title>静态页</title></head><body><p>" +
  "静态抓取的正文内容。工业机器人用于汽车制造。".repeat(30) +
  "</p></body></html>";

const RENDERED_HTML =
  "<html><head><title>渲染页</title></head><body><div>" +
  "JS 渲染后的正文内容。浏览器执行脚本后才出现的段落。".repeat(30) +
  "</div><script>document.body.dataset.done='1';</script></body></html>";

function fakeFetchFactory(pageHtml: string, opts: { robots?: string; contentType?: string } = {}): KnowledgeFetchFn {
  return async (url: string) => {
    if (url.endsWith("/robots.txt")) {
      if (opts.robots === undefined) return new Response("not found", { status: 404 });
      return new Response(opts.robots, { headers: { "Content-Type": "text/plain" } });
    }
    return new Response(pageHtml, { headers: { "Content-Type": opts.contentType ?? "text/html; charset=utf-8" } });
  };
}

const fakeFetch = fakeFetchFactory(STATIC_HTML);

test("KnowledgeFetch.test_static_fetch_records_mode", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  const notes = await kb.addUrl("web", "https://example.com/page", { fetchFn: fakeFetch });
  expect(notes.length).toBeGreaterThanOrEqual(1);
  expect(notes[0].fetchMode).toBe("static");
  expect(notes[0].fetchNote).toBeUndefined();
  expect(notes[0].text).toContain("静态抓取的正文内容");
  const evs = ofType(home, "kb_fetch_done");
  expect(evs.length).toBe(1);
  expect(evs[0].mode).toBe("static");
  expect(evs[0].base).toBe("web");
  expect(evs[0].host).toBe("example.com");
  expect(evs[0].notes).toBe(notes.length);
});

test("KnowledgeFetch.test_rendered_fetch_uses_rendered_text", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  const renderFn: RenderFn = async () => ({ ok: true, html: RENDERED_HTML });
  const notes = await kb.addUrl("web", "https://example.com/app", { fetchFn: fakeFetch, render: true, renderFn });
  expect(notes.length).toBeGreaterThanOrEqual(1);
  expect(notes[0].fetchMode).toBe("rendered");
  expect(notes[0].fetchNote).toBeUndefined();
  expect(notes[0].text).toContain("JS 渲染后的正文内容");
  expect(notes[0].text).not.toContain("静态抓取的正文内容");
  expect(ofType(home, "kb_fetch_done")[0].mode).toBe("rendered");
});

test("KnowledgeFetch.test_render_failure_falls_back_honestly", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  const renderFn: RenderFn = async () => ({ ok: false, reason: "浏览器启动失败：找不到 Chrome" });
  const notes = await kb.addUrl("web", "https://example.com/app", { fetchFn: fakeFetch, render: true, renderFn });
  expect(notes[0].fetchMode).toBe("render-fallback");
  expect(notes[0].fetchNote).toContain("找不到 Chrome");
  expect(notes[0].text).toContain("静态抓取的正文内容");
  expect(ofType(home, "kb_fetch_done")[0].mode).toBe("render-fallback");
});

test("KnowledgeFetch.test_render_empty_text_falls_back", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  // 注意：extractPageText 会把 <title> 里的字也当正文，所以“空渲染”
  // 必须用既无标题又无正文的 HTML，否则标题字会被当成已渲染的正文。
  const renderFn: RenderFn = async () => ({ ok: true, html: "<html><head></head><body></body></html>" });
  const notes = await kb.addUrl("web", "https://example.com/app", { fetchFn: fakeFetch, render: true, renderFn });
  expect(notes[0].fetchMode).toBe("render-fallback");
  expect(notes[0].fetchNote).toContain("没有可收录的正文");
  expect(notes[0].text).toContain("静态抓取的正文内容");
});

test("KnowledgeFetch.test_robots_disallow_rejected", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  const fetchFn = fakeFetchFactory(STATIC_HTML, { robots: "User-agent: *\nDisallow: /\n" });
  await expect(kb.addUrl("web", "https://example.com/secret", { fetchFn })).rejects.toThrow(KnowledgeError);
  await expect(kb.addUrl("web", "https://example.com/secret", { fetchFn })).rejects.toThrow(/robots/);
  expect(ofType(home, "kb_fetch_done").length).toBe(0);
});

test("KnowledgeFetch.test_non_html_rejected", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  const fetchFn = fakeFetchFactory("%PDF-1.4 fake", { contentType: "application/pdf" });
  await expect(kb.addUrl("web", "https://example.com/doc.pdf", { fetchFn })).rejects.toThrow(/不是网页/);
});

test("KnowledgeFetch.test_oversize_rejected", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  const fetchFn = fakeFetchFactory(STATIC_HTML);
  // maxBytes 走 fetchPageForKnowledge 的内部上限：直接测 fetchPage 层。
  await expect(fetchPageForKnowledge("https://example.com/big", {
    extract: (html: string) => ["t", html.slice(0, 100)],
    fetchFn, maxBytes: 100,
  })).rejects.toThrow(/超过 5MB/);
  expect(ofType(home, "kb_fetch_done").length).toBe(0);
});

test("KnowledgeFetch.test_fetch_timeout_aborts", async () => {
  // robots.txt 请求先回 404（允许抓取），只让正文请求 hang 住——否则
  // robots 检查自身的 5 秒超时先到，测试会被 bun 的 5 秒上限杀掉。
  const hanging: KnowledgeFetchFn = (url, init) => {
    if (url.endsWith("/robots.txt")) return Promise.resolve(new Response("not found", { status: 404 }));
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  };
  await expect(fetchPageForKnowledge("https://example.com/slow", {
    extract: (html: string) => ["t", html],
    fetchFn: hanging, fetchTimeoutMs: 50,
  })).rejects.toThrow(/抓取失败/);
});

test("KnowledgeFetch.test_robots_allows_rules", () => {
  expect(robotsAllows("User-agent: *\nDisallow: /\n", "Mozilla/5.0 Chrome/120.0", "/x")).toBe(false);
  expect(robotsAllows("User-agent: *\nDisallow: /private\nAllow: /private/public\n", "Mozilla/5.0", "/private/x")).toBe(false);
  expect(robotsAllows("User-agent: *\nDisallow: /private\nAllow: /private/public\n", "Mozilla/5.0", "/private/public/x")).toBe(true);
  expect(robotsAllows("User-agent: googlebot\nDisallow: /\n", "Mozilla/5.0 Chrome/120.0", "/x")).toBe(true);
  expect(robotsAllows("", "Mozilla/5.0", "/x")).toBe(true);
});

test("KnowledgeFetch.test_check_robots_unreachable_means_allowed", async () => {
  const failing: KnowledgeFetchFn = async () => { throw new Error("断网"); };
  expect(await checkRobots("https://example.com/x", failing, "Mozilla/5.0")).toEqual({ allowed: true });
});

test("KnowledgeFetch.test_find_render_chrome_override", () => {
  const prev = process.env.NYRA_RENDER_CHROME;
  try {
    // 用当前 bun 可执行文件本身当覆盖目标：各平台都有、一定可执行。
    process.env.NYRA_RENDER_CHROME = process.execPath;
    expect(findRenderChrome()).toBe(process.execPath);
    process.env.NYRA_RENDER_CHROME = "/nonexistent/chrome-xyz";
    // 覆盖路径不存在时回落到缓存/PATH 查找，不崩溃（返回值可能是 null
    // 也可能是本机已有的浏览器，只不断言具体值、不断言 null）。
    expect(() => findRenderChrome()).not.toThrow();
  } finally {
    if (prev === undefined) delete process.env.NYRA_RENDER_CHROME;
    else process.env.NYRA_RENDER_CHROME = prev;
  }
});

if (process.platform !== "win32") {
  test("KnowledgeFetch.test_default_render_no_browser_fails_honestly", async () => {
    const prev = process.env.NYRA_RENDER_CHROME;
    try {
      // 指向一个立刻非零退出的可执行文件：渲染失败，返回原因，不抛错。
      process.env.NYRA_RENDER_CHROME = "/bin/false";
      const res = await defaultRenderFn("https://example.com/x", { timeoutMs: 5000 });
      expect(res.ok).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.NYRA_RENDER_CHROME;
      else process.env.NYRA_RENDER_CHROME = prev;
    }
  });
}

if (process.platform !== "win32") {
  test("KnowledgeFetch.test_render_page_with_fake_chrome", async () => {
    const dir = tmpHome("nyra-kbfetch-chrome-");
    const script = join(dir, "fake-chrome");
    writeFileSync(script, "#!/bin/sh\necho '<html><head><title>假浏览器</title></head><body><p>脚本输出的页面。</p></body></html>'\n", { mode: 0o755 });
    expect(existsSync(script)).toBe(true);
    const res = await renderPageWithChrome("https://example.com/x", { chromePath: script, timeoutMs: 5000 });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.html).toContain("脚本输出的页面");
  });
}

test("KnowledgeFetch.test_cli_render_timeout_validated_before_fetch", async () => {
  const home = tmpHome("nyra-kbfetch-");
  const kb = kbAt(home);
  // --render-timeout 非正整数在抓取前就报错，不会真联网。
  const code = await knowledgeMain(
    ["add", "web", "--url", "https://example.com/x", "--render-timeout", "0"],
    join(home, "knowledge"),
  );
  expect(code).toBe(1);
  expect(kb.listBases().find((b) => b.name === "web")?.notes).toBe(0);
  expect(ofType(home, "kb_fetch_done").length).toBe(0);
});
