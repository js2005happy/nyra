// tests/node/test-batch73-net-pin2.test.ts — 第 73 批 IP pinning（二）：
// poppy 出口钉 IP + assertPublicUrl 预检调用方口径。全部确定性：注入
// 解析器/钉 IP 传输层 + 本地假代理，不连公网、不断墙钟。真实钉 IP
// 传输层（SNI/证书/解压）已由 test-batch72-net-pin 覆盖，这里验 poppy
// 接线：逐跳解析一次、整组校验、把校验过的地址组交给钉 IP 传输层。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { discoverPoppy, inspectPoppyIdentity, PoppyError } from "../../src/poppy.ts";
import { fetchPublic, type LookupFn } from "../../src/net.ts";
import type { PinnedAddress } from "../../src/netPin.ts";

const PROXY_VARS = [
  "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "NYRA_ALLOW_PROXY_UNPINNED", "NYRA_ALLOW_PRIVATE_URLS",
] as const;

async function withCleanEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const k of PROXY_VARS) { saved.set(k, process.env[k]); delete process.env[k]; }
  try {
    return await fn();
  } finally {
    for (const k of PROXY_VARS) {
      const v = saved.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function docFor(domain: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({
    protocol_version: "1.0",
    organization: { name: "Example", domain },
    web: {},
    auth: { scopes: {}, scope_hints: {} },
    ...extra,
  }), { status: 200, headers: { "content-type": "application/json" } });
}

interface PinnedCall { url: string; addresses: PinnedAddress[]; headers: Record<string, string> }

function fakePinned(
  handler: (url: URL) => Response,
  calls: PinnedCall[] = [],
): (parsed: URL, addresses: PinnedAddress[], init: { headers: Record<string, string> }) => Promise<Response> {
  return async (parsed, addresses, init) => {
    calls.push({ url: parsed.toString(), addresses, headers: init.headers });
    return handler(parsed);
  };
}

const publicLookup = (map: Record<string, PinnedAddress[]>, calls: string[] = []): LookupFn =>
  async (host) => {
    calls.push(host);
    const addrs = map[host];
    if (!addrs) throw new Error(`ENOTFOUND ${host}`);
    return addrs;
  };

test("batch73: poppy 解析一次、整组地址钉进连接，主机名保留", async () => {
  await withCleanEnv(async () => {
    const lookupCalls: string[] = [];
    const pinnedCalls: PinnedCall[] = [];
    const addrs: PinnedAddress[] = [
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];
    const out = await discoverPoppy("example.com", {
      lookupFn: publicLookup({ "example.com": addrs }, lookupCalls),
      pinnedFn: fakePinned(() => docFor("example.com"), pinnedCalls),
    });
    expect(out.organization.domain).toBe("example.com");
    expect(lookupCalls).toEqual(["example.com"]); // 只解析一次，没有二次解析窗口
    expect(pinnedCalls).toHaveLength(1);
    expect(pinnedCalls[0]!.url).toBe("https://example.com/.well-known/poppy.json");
    expect(pinnedCalls[0]!.addresses).toEqual(addrs); // 钉的是校验过的整组
    expect(pinnedCalls[0]!.headers["User-Agent"]).toBe("Nyra-Poppy-Discovery/0.1");
  });
});

test("batch73: poppy 重定向逐跳重新解析+重钉", async () => {
  await withCleanEnv(async () => {
    const lookupCalls: string[] = [];
    const pinnedCalls: PinnedCall[] = [];
    const out = await discoverPoppy("example.com", {
      lookupFn: publicLookup({
        "example.com": [{ address: "8.8.8.8", family: 4 }],
        "other.example.com": [{ address: "1.1.1.1", family: 4 }],
      }, lookupCalls),
      pinnedFn: fakePinned((url) => url.hostname === "example.com"
        ? new Response(null, {
            status: 302,
            headers: { location: "https://other.example.com/.well-known/poppy.json" },
          })
        : docFor("other.example.com"), pinnedCalls),
    });
    expect(out.organization.domain).toBe("other.example.com");
    expect(lookupCalls).toEqual(["example.com", "other.example.com"]);
    expect(pinnedCalls.map((c) => c.addresses)).toEqual([
      [{ address: "8.8.8.8", family: 4 }],
      [{ address: "1.1.1.1", family: 4 }],
    ]);
  });
});

test("batch73: poppy 解析含内网/元数据/隧道前缀整组拒绝，传输层不被碰", async () => {
  await withCleanEnv(async () => {
    // NYRA_ALLOW_PRIVATE_URLS 也不放行 poppy（只连公开站点）。
    process.env.NYRA_ALLOW_PRIVATE_URLS = "1";
    const cases: Array<{ addrs: PinnedAddress[]; pattern: RegExp }> = [
      { addrs: [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }], pattern: /拒绝访问内网/ },
      { addrs: [{ address: "169.254.169.254", family: 4 }], pattern: /云元数据/ },
      { addrs: [{ address: "fe80::1", family: 6 }], pattern: /云元数据/ },
      // isGlobalIp 放行、net 硬线拒绝的隧道/兼容形（内嵌私网 IPv4）。
      { addrs: [{ address: "2002:0a00:0001::1", family: 6 }], pattern: /拒绝访问内网/ },
      { addrs: [{ address: "::a00:1", family: 6 }], pattern: /拒绝访问内网/ },
    ];
    for (const { addrs, pattern } of cases) {
      const pinnedCalls: PinnedCall[] = [];
      await expect(discoverPoppy("example.com", {
        lookupFn: publicLookup({ "example.com": addrs }),
        pinnedFn: fakePinned(() => docFor("example.com"), pinnedCalls),
      })).rejects.toThrow(pattern);
      expect(pinnedCalls).toHaveLength(0);
    }
    // 重定向跳解析到元数据同样拦，钉 IP 只发生第一跳。
    const pinnedCalls: PinnedCall[] = [];
    await expect(discoverPoppy("example.com", {
      lookupFn: publicLookup({
        "example.com": [{ address: "8.8.8.8", family: 4 }],
        "other.example.com": [{ address: "169.254.169.254", family: 4 }],
      }),
      pinnedFn: fakePinned(() => new Response(null, {
        status: 302,
        headers: { location: "https://other.example.com/.well-known/poppy.json" },
      }), pinnedCalls),
    })).rejects.toThrow(/云元数据/);
    expect(pinnedCalls).toHaveLength(1);
  });
});

test("batch73: poppy 代理 env 默认 fail-closed（解析前拦），报错写明两条出路", async () => {
  await withCleanEnv(async () => {
    process.env.https_proxy = "http://127.0.0.1:9";
    const lookupCalls: string[] = [];
    const pinnedCalls: PinnedCall[] = [];
    const attempt = discoverPoppy("example.com", {
      lookupFn: publicLookup({ "example.com": [{ address: "8.8.8.8", family: 4 }] }, lookupCalls),
      pinnedFn: fakePinned(() => docFor("example.com"), pinnedCalls),
    });
    await expect(attempt).rejects.toBeInstanceOf(PoppyError);
    await expect(discoverPoppy("example.com", {
      lookupFn: publicLookup({ "example.com": [{ address: "8.8.8.8", family: 4 }] }),
      pinnedFn: fakePinned(() => docFor("example.com")),
    })).rejects.toThrow(/NYRA_ALLOW_PROXY_UNPINNED=1.*NO_PROXY/s);
    expect(lookupCalls).toEqual([]); // 代理判定在解析之前
    expect(pinnedCalls).toHaveLength(0);
  });
});

test("batch73: poppy 目标在 NO_PROXY 里走钉 IP 直连", async () => {
  await withCleanEnv(async () => {
    process.env.https_proxy = "http://127.0.0.1:9";
    process.env.NO_PROXY = "example.com";
    const pinnedCalls: PinnedCall[] = [];
    const out = await discoverPoppy("example.com", {
      lookupFn: publicLookup({ "example.com": [{ address: "8.8.8.8", family: 4 }] }),
      pinnedFn: fakePinned(() => docFor("example.com"), pinnedCalls),
    });
    expect(out.organization.domain).toBe("example.com");
    expect(pinnedCalls).toHaveLength(1);
  });
});

test("batch73: poppy 机主放行代理未钉路径时经代理 CONNECT，仍先校验解析", async () => {
  await withCleanEnv(async () => {
    const seen: string[] = [];
    const proxy = createNetServer((sock) => {
      sock.on("data", (d) => {
        seen.push(d.toString().split("\r\n")[0] ?? "");
        sock.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      });
      sock.on("error", () => {});
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    const port = (proxy.address() as { port: number }).port;
    try {
      process.env.https_proxy = `http://127.0.0.1:${port}`;
      process.env.NYRA_ALLOW_PROXY_UNPINNED = "1";
      const pinnedCalls: PinnedCall[] = [];
      // 解析到内网时即使放行代理也先拒，代理不被碰。
      await expect(discoverPoppy("example.com", {
        lookupFn: publicLookup({ "example.com": [{ address: "10.0.0.1", family: 4 }] }),
        pinnedFn: fakePinned(() => docFor("example.com"), pinnedCalls),
      })).rejects.toThrow(/拒绝访问内网/);
      expect(seen).toEqual([]);
      // 解析公开时走全局 fetch 经代理（CONNECT 隧道），不走钉 IP 传输层。
      await expect(discoverPoppy("example.com", {
        lookupFn: publicLookup({ "example.com": [{ address: "8.8.8.8", family: 4 }] }),
        pinnedFn: fakePinned(() => docFor("example.com"), pinnedCalls),
      })).rejects.toThrow(/无法安全读取 Poppy 元数据/);
      expect(seen[0]).toContain("CONNECT example.com:443");
      expect(pinnedCalls).toHaveLength(0);
    } finally {
      await new Promise<void>((r) => proxy.close(() => r()));
    }
  });
});

test("batch73: poppy identity 三处元数据出口都钉 IP（发现/资源/issuer）", async () => {
  await withCleanEnv(async () => {
    const issuer = "https://auth.example.com";
    const routes: Record<string, Response> = {
      "https://example.com/.well-known/poppy.json": docFor("example.com", {
        auth: { issuer, scopes: { "read:profile": "x" } },
      }),
      "https://example.com/.well-known/oauth-protected-resource": new Response(JSON.stringify({
        resource: "https://example.com",
        authorization_servers: [issuer],
        scopes_supported: ["read:profile"],
      }), { status: 200, headers: { "content-type": "application/json" } }),
      "https://auth.example.com/.well-known/oauth-authorization-server": new Response(JSON.stringify({
        issuer,
        protected_resources: ["https://example.com"],
        token_endpoint: "https://auth.example.com/token",
        revocation_endpoint: "https://auth.example.com/revoke",
        grant_types_supported: ["refresh_token", "authorization_code", "urn:ietf:params:oauth:grant-type:device_code"],
        authorization_endpoint: "https://auth.example.com/authorize",
        device_authorization_endpoint: "https://auth.example.com/device",
        scopes_supported: ["write:cart"],
      }), { status: 200, headers: { "content-type": "application/json" } }),
    };
    const lookupCalls: string[] = [];
    const pinnedCalls: PinnedCall[] = [];
    const out = await inspectPoppyIdentity("example.com", {
      lookupFn: publicLookup({
        "example.com": [{ address: "8.8.8.8", family: 4 }],
        "auth.example.com": [{ address: "1.1.1.1", family: 4 }],
      }, lookupCalls),
      pinnedFn: fakePinned((url) => routes[url.toString()] ?? new Response(null, { status: 404 }), pinnedCalls),
    });
    expect(out.status).toBe("issuer_metadata_verified");
    expect(lookupCalls).toEqual(["example.com", "example.com", "auth.example.com"]);
    expect(pinnedCalls.map((c) => c.addresses[0]!.address)).toEqual(["8.8.8.8", "8.8.8.8", "1.1.1.1"]);
  });
});

test("batch73: fetchPublic 代理报错同样写明 NYRA_ALLOW_PROXY_UNPINNED=1 与 NO_PROXY", async () => {
  await withCleanEnv(async () => {
    process.env.http_proxy = "http://127.0.0.1:9";
    const lookupCalls: string[] = [];
    await expect(fetchPublic("http://pin.test/", {}, {
      lookupFn: publicLookup({ "pin.test": [{ address: "8.8.8.8", family: 4 }] }, lookupCalls),
    })).rejects.toThrow(/NYRA_ALLOW_PROXY_UNPINNED=1.*NO_PROXY/s);
    expect(lookupCalls).toEqual([]);
  });
});

test("batch73: assertPublicUrl 三处调用方登记在位（http_post 已钉、浏览器两处钉不了）", () => {
  const tools = readFileSync(join(import.meta.dir, "../../src/tools.ts"), "utf-8");
  // http_post：预检只是审批前拦截，实际连接 fetchChecked→fetchPublic 钉 IP。
  expect(tools).toContain("此处 assertPublicUrl 只是审批前预检，连接不依赖它");
  expect(tools).toContain("fetchChecked→net.fetchPublic 重新解析、整组校验并钉 IP 连接");
  // browser_navigate / browser_tabs new：CDP 浏览器自解析，登记为何钉不了。
  expect(tools).toContain("第 73 批登记（钉不了）");
  expect(tools).toContain("实际解析+连接在 CDP 浏览器进程内、钉不了 IP");
});
