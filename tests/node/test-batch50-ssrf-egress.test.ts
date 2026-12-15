// tests/node/test-batch50-ssrf-egress.test.ts — 第 50 批 SSRF/网络出口守卫。
// 全部确定性：注入假 fetch 或本地假服务器，不连公网、不断墙钟。
import { test, expect } from "bun:test";
import { createServer } from "node:http";
import {
  assertPublicUrl, fetchPublic, isMetadataHostOrIp, isPrivateOrReservedIp,
} from "../../src/net.ts";
import { fetchAgentCard } from "../../src/peerCard.ts";
import { discoverProvider } from "../../src/sso.ts";
import { GatewayClient } from "../../src/gatewayClient.ts";
import { gitSourceHost, assertGitSourceNotMetadata } from "../../src/plugins.ts";
import { checkMediaUrl, defaultMediaScope } from "../../src/mediaScopes.ts";

test("batch50: 元数据/链路本地是硬线，allowPrivate 与 env 都放不掉", async () => {
  for (const url of [
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.170.2/task",
    "https://metadata.google.internal/",
    "http://[fe80::1]/",
    "http://[::ffff:169.254.169.254]/",
  ]) {
    await expect(assertPublicUrl(url, { allowPrivate: true })).rejects.toThrow(/云元数据/);
  }
  const saved = process.env.NYRA_ALLOW_PRIVATE_URLS;
  process.env.NYRA_ALLOW_PRIVATE_URLS = "1";
  try {
    await expect(assertPublicUrl("http://169.254.169.254/")).rejects.toThrow(/云元数据/);
    await assertPublicUrl("http://127.0.0.1:11434/v1"); // 环回仍可放行
  } finally {
    if (saved === undefined) delete process.env.NYRA_ALLOW_PRIVATE_URLS;
    else process.env.NYRA_ALLOW_PRIVATE_URLS = saved;
  }
  expect(isMetadataHostOrIp("169.254.169.254")).toBe(true);
  expect(isMetadataHostOrIp("127.0.0.1")).toBe(false);
  expect(isMetadataHostOrIp("8.8.8.8")).toBe(false);
});

test("batch50: 私网默认拒、显式放行才过；协议白名单", async () => {
  await expect(assertPublicUrl("http://192.168.1.1/")).rejects.toThrow(/已拦截内网/);
  await assertPublicUrl("http://192.168.1.1/", { allowPrivate: true });
  await expect(assertPublicUrl("file:///etc/passwd")).rejects.toThrow(/只支持 http/);
  await expect(assertPublicUrl("gopher://8.8.8.8/")).rejects.toThrow(/只支持 http/);
  await expect(assertPublicUrl("http://8.8.8.8/", { httpsOnly: true })).rejects.toThrow(/只支持 https/);
});

test("batch50: 翻译/隧道前缀与 IPv4 兼容形按保留地址判", () => {
  for (const ip of [
    "64:ff9b::a9fe:a9fe", // NAT64 内嵌元数据
    "2001::7f00:1", // Teredo
    "2002:7f00:1::1", // 6to4 内嵌环回
    "100::1", // 丢弃前缀
    "::127.0.0.1", // IPv4 兼容形
    "::a00:1", // ::10.0.0.1 十六进制形
  ]) {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  }
  expect(isPrivateOrReservedIp("2001:4860:4860::8888")).toBe(false);
});

test("batch50: 公网重定向到内网被逐跳复检拦下", async () => {
  const fake = (async () =>
    new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8765/admin" } })) as typeof fetch;
  await expect(fetchPublic("http://8.8.8.8/go", {}, { fetchFn: fake })).rejects.toThrow(/已拦截内网/);
  const fakeMeta = (async () =>
    new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } })) as typeof fetch;
  // 起跳享 allowPrivate 也不传染给重定向目标。
  await expect(fetchPublic("http://127.0.0.1:9000/go", {}, { fetchFn: fakeMeta, allowPrivate: true }))
    .rejects.toThrow(/云元数据/);
});

test("batch50: 跨 origin 重定向剥敏感头；带 body 的 307 跨站拒绝", async () => {
  const seen: Array<Record<string, string>> = [];
  let calls = 0;
  const fake = (async (_u: string, init: RequestInit) => {
    calls++;
    seen.push({ ...(init.headers as Record<string, string>) });
    if (calls === 1) return new Response(null, { status: 302, headers: { location: "http://1.1.1.1/next" } });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  const res = await fetchPublic("http://8.8.8.8/start", {
    headers: { Authorization: "Bearer x", "X-Api-Key": "k", "X-Custom-Token": "t", Accept: "text/plain" },
  }, { fetchFn: fake });
  expect(await res.text()).toBe("ok");
  expect(seen[0]!.Authorization).toBe("Bearer x");
  expect(seen[1]!.Authorization).toBeUndefined();
  expect(seen[1]!["X-Api-Key"]).toBeUndefined();
  expect(seen[1]!["X-Custom-Token"]).toBeUndefined();
  expect(seen[1]!.Accept).toBe("text/plain");

  const fake307 = (async () =>
    new Response(null, { status: 307, headers: { location: "http://1.1.1.1/hook" } })) as typeof fetch;
  await expect(fetchPublic("http://8.8.8.8/post", { method: "POST", body: "secret-body" }, { fetchFn: fake307 }))
    .rejects.toThrow(/跨站重定向转投请求体/);
});

test("batch50: 正文流式封顶，超限即拒", async () => {
  const fake = (async () => new Response("x".repeat(4096), { status: 200 })) as typeof fetch;
  await expect(fetchPublic("http://8.8.8.8/big", {}, { fetchFn: fake, maxBytes: 1024 }))
    .rejects.toThrow(/超过 1024 字节上限/);
  const ok = await fetchPublic("http://8.8.8.8/small", {}, {
    fetchFn: (async () => new Response("hello", { status: 200 })) as typeof fetch,
    maxBytes: 1024,
  });
  expect(await ok.text()).toBe("hello");
});

test("batch50: peer 名片元数据目标在发网前被拒", async () => {
  await expect(fetchAgentCard("http://169.254.169.254/mcp")).rejects.toThrow(/云元数据/);
});

test("batch50: SSO 发现文档端点指向元数据/异主机内网被拒", async () => {
  const doc = (token: string) => (async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({
      issuer: "https://idp.example.com",
      authorization_endpoint: "https://idp.example.com/oauth/authorize",
      token_endpoint: token,
      userinfo_endpoint: "https://idp.example.com/oauth/userinfo",
    }),
  })) as never;
  await expect(discoverProvider("https://idp.example.com", doc("https://169.254.169.254/token")))
    .rejects.toThrow(/云元数据/);
  await expect(discoverProvider("https://idp.example.com", doc("https://192.168.1.10/token")))
    .rejects.toThrow(/内网/);
});

test("batch50: GatewayClient 不跟重定向、协议白名单", async () => {
  expect(() => new GatewayClient({ url: "file:///etc/passwd" })).toThrow(/只支持 http/);
  const server = createServer((_req, res) => {
    res.writeHead(302, { location: "http://169.254.169.254/" });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const addr = server.address() as { port: number };
    const client = new GatewayClient({ url: `http://127.0.0.1:${addr.port}`, token: "t" });
    await expect(client.health()).rejects.toThrow(/HTTP 302/);
  } finally {
    server.close();
  }
});

test("batch50: git 来源元数据主机拒绝；媒体范围卡端口/元数据收紧", () => {
  expect(gitSourceHost("https://github.com/a/b")).toBe("github.com");
  expect(gitSourceHost("git@github.com:a/b.git")).toBe("github.com");
  expect(() => assertGitSourceNotMetadata("https://169.254.169.254/repo")).toThrow(/云元数据/);
  expect(() => assertGitSourceNotMetadata("git@metadata.google.internal:repo")).toThrow(/云元数据/);
  const card = defaultMediaScope();
  const host = card.allowed_hosts[0]!.replace(/^\*\./, "www.");
  expect(checkMediaUrl(card, `https://${host}:8443/watch`).inScope).toBe(false);
  expect(checkMediaUrl(card, "https://169.254.169.254/watch").inScope).toBe(false);
});
