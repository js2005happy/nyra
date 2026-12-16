// tests/node/test-batch86-browser-egress-auth.test.ts — 第 86 批守卫。
//
// CDP Fetch.authRequired 代答评估（真机 Chromium 实测，登记在
// src/browserEgressProxy.ts 文件头）：精确匹配判据成立并落地为
// isBrowserEgressProxyAuthChallenge，但代答本身不接线——Fetch
// 做不到只处理鉴权（patterns=[] 被拒、其余暂停全部请求）、
// 浏览器内部请求覆盖不到、跨进程 token 归属未定。本测试钉：
// 分类器只认自家代理 407（源站 401/别家代理永不代答）、407
// realm 与分类器同一来源、browserUse 不假装接线、默认关不变。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect as netConnect } from "node:net";
import {
  BROWSER_EGRESS_PROXY_AUTH_REALM,
  BrowserEgressProxy,
  browserEgressProxyEnabled,
  generateBrowserEgressProxyToken,
  isBrowserEgressProxyAuthChallenge,
} from "../../src/browserEgressProxy.ts";
import { browserLaunchArgs } from "../../src/browserUse.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

function rawProxyRequest(proxyPort: number, request: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const socket = netConnect({ host: "127.0.0.1", port: proxyPort });
    let buf = "";
    const timer = setTimeout(() => {
      socket.destroy();
      resolvePromise(buf);
    }, 3000);
    socket.once("connect", () => socket.write(request));
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("latin1");
      if (buf.includes("\r\n\r\n")) {
        clearTimeout(timer);
        socket.destroy();
        resolvePromise(buf);
      }
    });
    socket.once("close", () => {
      clearTimeout(timer);
      resolvePromise(buf);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      if (buf) resolvePromise(buf);
      else reject(err);
    });
  });
}

test("batch86: 挑战分类器只认自家代理 407（四字段全等）", () => {
  const port = 18080;
  // Chromium 实测发出的自家挑战形态。
  const ours = {
    source: "Proxy",
    origin: `http://127.0.0.1:${port}`,
    scheme: "basic",
    realm: BROWSER_EGRESS_PROXY_AUTH_REALM,
  };
  expect(isBrowserEgressProxyAuthChallenge(ours, port)).toBe(true);
  // scheme 大小写不敏感（协议 token 本就不敏感）。
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, scheme: "Basic" }, port)).toBe(true);
  // 源站 401：永不代答（哪怕 realm/origin 凑巧同形）。
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, source: "Server" }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge(
    { source: "Server", origin: "http://example.test:8080", scheme: "basic", realm: "origin-realm" },
    port,
  )).toBe(false);
  // 别家代理（不同端口/主机/https 上游）：不代答。
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, origin: "http://127.0.0.1:9999" }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, origin: `http://localhost:${port}` }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, origin: `https://127.0.0.1:${port}` }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, origin: `http://127.0.0.1:${port}/` }, port)).toBe(false);
  // realm/scheme 不对：不代答（digest/negotiate 等一律不碰）。
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, realm: "other" }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, scheme: "digest" }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, scheme: "negotiate" }, port)).toBe(false);
  // 缺字段/坏形态/坏端口：一律不代答，不抛错。
  expect(isBrowserEgressProxyAuthChallenge({}, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge(null, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge("Proxy", port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge({ ...ours, source: undefined }, port)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge(ours, 0)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge(ours, 70000)).toBe(false);
  expect(isBrowserEgressProxyAuthChallenge(ours, 18080.5)).toBe(false);
});

test("batch86: 407 realm 与分类器同一来源（CONNECT/HTTP/upgrade 三路）", async () => {
  const token = generateBrowserEgressProxyToken();
  const proxy = new BrowserEgressProxy({ env: {}, authToken: token });
  await proxy.listen(0);
  try {
    const expected = `Proxy-Authenticate: Basic realm="${BROWSER_EGRESS_PROXY_AUTH_REALM}"`;
    const connect407 = await rawProxyRequest(
      proxy.port,
      "CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\n\r\n",
    );
    expect(connect407.startsWith("HTTP/1.1 407")).toBe(true);
    expect(connect407).toContain(expected);
    // 407 应答不带 token 本身。
    expect(connect407).not.toContain(token);
    const http407 = await rawProxyRequest(
      proxy.port,
      "GET http://example.test/ HTTP/1.1\r\nHost: example.test\r\n\r\n",
    );
    expect(http407.startsWith("HTTP/1.1 407")).toBe(true);
    expect(http407).toContain(expected);
    expect(http407).not.toContain(token);
    const upgrade407 = await rawProxyRequest(
      proxy.port,
      "GET http://example.test/ws HTTP/1.1\r\nHost: example.test\r\n"
      + "Connection: Upgrade\r\nUpgrade: websocket\r\n"
      + "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
    expect(upgrade407.startsWith("HTTP/1.1 407")).toBe(true);
    expect(upgrade407).toContain(expected);
    // 分类器认这台代理端口的挑战（与 407 应答同 realm）。
    expect(isBrowserEgressProxyAuthChallenge(
      { source: "Proxy", origin: `http://127.0.0.1:${proxy.port}`, scheme: "basic", realm: BROWSER_EGRESS_PROXY_AUTH_REALM },
      proxy.port,
    )).toBe(true);
  } finally {
    await proxy.close();
  }
});

test("batch86: 代答不接线登记在场，browserUse 不假装鉴权", () => {
  const proxySrc = read("src/browserEgressProxy.ts");
  expect(proxySrc).toContain("第 86 批评估");
  expect(proxySrc).toContain("Can't specify empty patterns with handleAuth set");
  expect(proxySrc).toContain("浏览器内部请求");
  expect(proxySrc).toContain("跨进程对不上");
  expect(proxySrc).toContain("isBrowserEgressProxyAuthChallenge");
  // 85 批登记不被本批抹掉。
  expect(proxySrc).toContain("Fetch.handleAuthRequests");
  const useSrc = read("src/browserUse.ts");
  expect(useSrc).toContain("第 86 批");
  // 不接线：browserUse 不设 token、不发代答命令。
  expect(useSrc).not.toContain("authToken");
  expect(useSrc).not.toContain("continueWithAuth");
  expect(useSrc).not.toContain("ProvideCredentials");
  expect(useSrc).not.toContain("authRequired");
  // token 不进日志：两文件都无 console 输出。
  expect(proxySrc).not.toContain("console.");
  expect(useSrc).not.toContain("console.");
});

test("batch86: 默认关与 fail-closed 口径不变", () => {
  expect(browserEgressProxyEnabled({})).toBe(false);
  expect(browserEgressProxyEnabled({ NYRA_BROWSER_EGRESS_PROXY: "1" })).toBe(true);
  const args = browserLaunchArgs(9222, "/tmp/profile", true);
  expect(args.some((a) => a.startsWith("--proxy"))).toBe(false);
  // fetchPublic 代理 fail-closed 默认不改。
  expect(read("src/net.ts")).toContain('process.env["NYRA_ALLOW_PROXY_UNPINNED"] !== "1"');
});
