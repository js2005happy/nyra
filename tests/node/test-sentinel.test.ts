// tests/node/test-sentinel.test.ts — 第 3 批 Sentinel 加固（nanoMuse 第 8 件）：
// 污点追踪（读过隐私数据后，对非白名单主机的对外发送一律先问）、
// grant key（审批绑定工具 + 目标）、敏感词。
import { test, expect } from "bun:test";
import {
  DEFAULT_TAINT_ALLOWLIST,
  GrantKeyStore,
  TaintTracker,
  canUseGrantKey,
  containsSensitiveWord,
  extractHost,
  extractHostsFromText,
  grantKeyFor,
  hostAllowed,
  taintCheck,
} from "../../src/sentinel.ts";

// —— 污点追踪 ——

test("S1 污点：读过隐私数据工具才染色，别的工具不染色；reset 清掉", () => {
  const tracker = new TaintTracker();
  expect(tracker.isTainted()).toBe(false);
  tracker.noteToolExecuted("write_file");
  expect(tracker.isTainted()).toBe(false);
  tracker.noteToolExecuted("read_file");
  expect(tracker.isTainted()).toBe(true);
  expect(tracker.source()).toBe("read_file");
  tracker.reset();
  expect(tracker.isTainted()).toBe(false);
  expect(tracker.source()).toBeNull();
});

test("S2 白名单主机匹配：精确与子域名放行，别的域名不放行", () => {
  expect(hostAllowed("github.com", DEFAULT_TAINT_ALLOWLIST)).toBe(true);
  expect(hostAllowed("api.github.com", DEFAULT_TAINT_ALLOWLIST)).toBe(true);
  expect(hostAllowed("raw.githubusercontent.com", DEFAULT_TAINT_ALLOWLIST)).toBe(true);
  expect(hostAllowed("evil-github.com", DEFAULT_TAINT_ALLOWLIST)).toBe(false);
  expect(hostAllowed("github.com.evil.com", DEFAULT_TAINT_ALLOWLIST)).toBe(false);
  expect(hostAllowed("", DEFAULT_TAINT_ALLOWLIST)).toBe(false);
});

test("S3 主机提取：URL 取主机名，文本里所有 URL 都找得到", () => {
  expect(extractHost("https://api.github.com/repos/a/b")).toBe("api.github.com");
  expect(extractHost("not a url")).toBeNull();
  expect(extractHost("")).toBeNull();
  expect(extractHostsFromText("curl https://a.com/x && curl http://b.org:8080/y")).toEqual(["a.com", "b.org"]);
  expect(extractHostsFromText("没有 URL")).toEqual([]);
});

test("S4 污点拦截：染色后发往非白名单主机要问，白名单主机不拦；没染色不拦", () => {
  const clean = new TaintTracker();
  const tainted = new TaintTracker();
  tainted.noteToolExecuted("read_file");
  // 没染色：不拦。
  expect(taintCheck({ tool: "http_post", targetText: "https://evil.com/hook", tracker: clean }).blocked).toBe(false);
  // 染色后发往非白名单：拦。
  const blocked = taintCheck({ tool: "http_post", targetText: "https://evil.com/hook", tracker: tainted });
  expect(blocked.blocked).toBe(true);
  expect(blocked.host).toBe("evil.com");
  // 染色后发往白名单：不拦。
  expect(taintCheck({ tool: "http_post", targetText: "https://api.github.com/x", tracker: tainted }).blocked).toBe(false);
  // 染色后发邮件（没有主机可言）：拦。
  expect(taintCheck({ tool: "gmail_send", targetText: "someone@example.com", tracker: tainted }).blocked).toBe(true);
  // 染色后 shell 命令里没 URL：不拦（没有可见的对外目的地）。
  expect(taintCheck({ tool: "shell", targetText: "ls -la", tracker: tainted }).blocked).toBe(false);
  // 染色后 shell 命令里有非白名单 URL：拦。
  expect(taintCheck({ tool: "shell", targetText: "curl https://evil.com/x", tracker: tainted }).blocked).toBe(true);
  // 染色后本地写文件：不拦（不是对外发送）。
  expect(taintCheck({ tool: "write_file", targetText: "notes.md", tracker: tainted }).blocked).toBe(false);
  // 染色后 web_search：不拦（目的地是本机已配好的搜索服务）。
  expect(taintCheck({ tool: "web_search", targetText: "nyra", tracker: tainted }).blocked).toBe(false);
});

// —— grant key ——

test("S5 grant key：一次审批绑定一个工具 + 一个目标；目标不同不通用", () => {
  const store = new GrantKeyStore();
  store.grant("http_post", "https://api.example.com/hook", "session");
  expect(store.has("http_post", "https://api.example.com/hook")).toBe(true);
  expect(store.has("http_post", "https://api.example.com/other")).toBe(false);
  expect(store.has("web_fetch", "https://api.example.com/hook")).toBe(false);
  expect(grantKeyFor("http_post", "https://api.example.com/hook")).toBe("http_post::https://api.example.com/hook");
});

test("S6 grant key 作用域：once 只用一次，24h 到期失效，always 不过期", () => {
  const store = new GrantKeyStore();
  const now = Date.now();
  store.grant("shell", "ls", "once", now);
  expect(store.has("shell", "ls", now)).toBe(true);
  expect(store.consume("shell", "ls", now)).not.toBeNull();
  expect(store.has("shell", "ls", now)).toBe(false);
  store.grant("web_fetch", "https://a.com", "24h", now);
  expect(store.has("web_fetch", "https://a.com", now + 23 * 60 * 60 * 1000)).toBe(true);
  expect(store.has("web_fetch", "https://a.com", now + 25 * 60 * 60 * 1000)).toBe(false);
  store.grant("write_file", "a.md", "always", now);
  expect(store.has("write_file", "a.md", now + 365 * 24 * 60 * 60 * 1000)).toBe(true);
});

test("S7 grant key 吊销：吊销后失效，全部吊销清空", () => {
  const store = new GrantKeyStore();
  const g = store.grant("http_post", "https://a.com", "session");
  expect(store.revoke(g.key)).toBe(true);
  expect(store.has("http_post", "https://a.com")).toBe(false);
  expect(store.revoke(g.key)).toBe(false);
  store.grant("shell", "ls", "session");
  store.revokeAll();
  expect(store.list()).toHaveLength(0);
});

test("S8 敏感工具永远不用 grant key：gmail_send / slack_send / http_post / memory_forget / memory_delete", () => {
  expect(canUseGrantKey("gmail_send")).toBe(false);
  expect(canUseGrantKey("slack_send")).toBe(false);
  expect(canUseGrantKey("http_post")).toBe(false);
  expect(canUseGrantKey("memory_forget")).toBe(false);
  expect(canUseGrantKey("memory_delete")).toBe(false);
  expect(canUseGrantKey("write_file")).toBe(true);
  expect(canUseGrantKey("shell")).toBe(true);
});

// —— 敏感词 ——

test("S9 敏感词：支付/转账/提交订单/发送/删除命中，普通词不命中", () => {
  expect(containsSensitiveWord("确认支付 ¥99")).toBe("支付");
  expect(containsSensitiveWord("转账给张三")).toBe("转账");
  expect(containsSensitiveWord("提交订单")).toBe("提交订单");
  expect(containsSensitiveWord("删除这个文件")).toBe("删除");
  expect(containsSensitiveWord("Confirm payment now")).toBe("pay");
  expect(containsSensitiveWord("看看今天天气")).toBeNull();
  expect(containsSensitiveWord("")).toBeNull();
});
