// tests/node/test-batch84-browser-egress.test.ts — 第 84 批守卫。
//
// 浏览器出口代理评估结论：全量默认强制不可安全做（生命周期/审批
// 私网/用户自开浏览器/上游代理/UDP 旁路，登记在
// src/browserEgressProxy.ts 与 src/browserUse.ts 文件头）；落地
// opt-in 子集 NYRA_BROWSER_EGRESS_PROXY=1：自启浏览器挂本机回环
// 代理，逐请求 fetchPublic 同口径校验（元数据硬线、私网默认拒、
// 解析全地址逐个验、只连校验过的 IP），默认关、默认行为不变。
// 本守卫钉：①代理逐请求口径（字面量/重绑定/混合答案/链式上游）；
// ②开启后启动参数与启动记录；③开启但已在跑浏览器没挂代理时
// fail-closed 拒绝；④重连自愈重启代理；⑤启动失败不留代理；
// ⑥默认关时启动参数无代理（与 83 批守卫同口径）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createNetServer, connect as netConnect, type Server as NetServer, type Socket } from "node:net";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import {
  BrowserEgressProxy,
  browserEgressProxyArgs,
  browserEgressProxyEnabled,
  parseConnectAuthority,
  probeBrowserEgressProxy,
} from "../../src/browserEgressProxy.ts";
import {
  activeBrowserEgressProxyPorts,
  browserLaunchArgs,
  ensureBrowser,
  readBrowserLaunchRecord,
  shutdownBrowserEgressProxies,
  stopLaunchedBrowser,
  writeBrowserLaunchRecord,
  browserProfileDir,
} from "../../src/browserUse.ts";
import type { CDPTransport } from "../../src/cdpBrowser.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

// ---- 假上游：echo TCP 服务 / HTTP 服务 ----

async function startEcho(): Promise<{ server: NetServer; port: number }> {
  const server = createNetServer((socket) => { socket.pipe(socket); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  return { server, port: typeof addr === "object" && addr ? addr.port : 0 };
}

async function startHttpUpstream(): Promise<{
  server: HttpServer;
  port: number;
  seen: { url: string; host: string; cookie: string }[];
}> {
  const seen: { url: string; host: string; cookie: string }[] = [];
  const server = createHttpServer((req, res) => {
    seen.push({
      url: req.url ?? "",
      host: String(req.headers["host"] ?? ""),
      cookie: String(req.headers["cookie"] ?? ""),
    });
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("upstream-ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  return { server, port: typeof addr === "object" && addr ? addr.port : 0, seen };
}

/** 向代理发一条原始请求，读到响应头结束（或连接关闭）为止。 */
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
      if (buf.includes("\r\n\r\n") && buf.startsWith("HTTP/1.1 200") && request.startsWith("CONNECT ")) {
        // CONNECT 隧道已建立：响应头齐了就收尾，不等隧道关闭。
        clearTimeout(timer);
        socket.destroy();
        resolvePromise(buf);
      } else if (buf.includes("\r\n\r\n")) {
        // 非隧道响应：等正文/关闭，靠 close 或超时收尾；短响应直接收。
        if (buf.length > buf.indexOf("\r\n\r\n") + 4) {
          clearTimeout(timer);
          socket.destroy();
          resolvePromise(buf);
        }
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

function connectRequest(authority: string): string {
  return `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`;
}

async function withProxy<T>(
  opts: ConstructorParameters<typeof BrowserEgressProxy>[0],
  fn: (proxy: BrowserEgressProxy) => Promise<T>,
): Promise<T> {
  const proxy = new BrowserEgressProxy({ env: {}, ...opts });
  await proxy.listen(0);
  try {
    return await fn(proxy);
  } finally {
    await proxy.close();
  }
}

// ---- ① 代理逐请求口径 ----

test("batch84: CONNECT 元数据/私网/环回字面量与专名一律 403，不拨号", async () => {
  let dialed = 0;
  let resolved = 0;
  await withProxy({
    resolve: async () => { resolved += 1; return [{ address: "93.184.216.34", family: 4 }]; },
    dial: async () => { dialed += 1; throw new Error("不该拨号"); },
  }, async (proxy) => {
    for (const authority of [
      "169.254.169.254:443",
      "169.254.170.2:80",
      "[fe80::1]:443",
      "[::ffff:a9fe:a9fe]:443",
      "metadata.google.internal:443",
      "192.168.1.1:443",
      "10.0.0.5:8080",
      "172.16.0.9:443",
      "127.0.0.1:3000",
      "[::1]:3000",
      "localhost:3000",
      "printer.local:80",
    ]) {
      const res = await rawProxyRequest(proxy.port, connectRequest(authority));
      expect(res.startsWith("HTTP/1.1 403")).toBe(true);
      expect(res.toLowerCase()).toContain("x-nyra-egress-proxy:");
    }
    expect(dialed).toBe(0);
    // 元数据专名/字面量在解析前就拦，不给解析器机会。
    expect(resolved).toBe(0);
    expect(proxy.refusals).toBeGreaterThanOrEqual(12);
  });
});

test("batch84: 主机名解析混合公私答案/元数据答案整拒（重绑定），解析失败 502", async () => {
  let dialed = 0;
  const answers: Record<string, { address: string; family: number }[]> = {
    "mixed.example": [
      { address: "93.184.216.34", family: 4 },
      { address: "192.168.1.1", family: 4 },
    ],
    "rebind.example": [{ address: "169.254.169.254", family: 4 }],
    "private.example": [{ address: "10.1.2.3", family: 4 }],
  };
  await withProxy({
    resolve: async (host) => {
      const found = answers[host];
      if (!found) throw new Error("ENOTFOUND");
      return found;
    },
    dial: async () => { dialed += 1; throw new Error("不该拨号"); },
  }, async (proxy) => {
    for (const host of ["mixed.example", "rebind.example", "private.example"]) {
      const res = await rawProxyRequest(proxy.port, connectRequest(`${host}:443`));
      expect(res.startsWith("HTTP/1.1 403")).toBe(true);
    }
    const missing = await rawProxyRequest(proxy.port, connectRequest("nope.example:443"));
    expect(missing.startsWith("HTTP/1.1 502")).toBe(true);
    expect(dialed).toBe(0);
  });
});

test("batch84: CONNECT 公网主机名只连校验过的 IP（钉 IP），隧道双向通", async () => {
  const echo = await startEcho();
  const dialedTo: string[] = [];
  try {
    await withProxy({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async (ip, port) => {
        dialedTo.push(`${ip}:${port}`);
        return netConnect({ host: "127.0.0.1", port: echo.port });
      },
    }, async (proxy) => {
      const socket = netConnect({ host: "127.0.0.1", port: proxy.port });
      const received = await new Promise<string>((resolvePromise, reject) => {
        let buf = "";
        const timer = setTimeout(() => reject(new Error(`超时，已收到：${buf}`)), 3000);
        socket.once("connect", () => socket.write(connectRequest("example.com:443")));
        socket.on("data", (chunk: Buffer) => {
          buf += chunk.toString("latin1");
          if (buf.includes("\r\n\r\n") && !buf.includes("ping-through-tunnel")) {
            socket.write("ping-through-tunnel");
          }
          if (buf.includes("ping-through-tunnel")) {
            clearTimeout(timer);
            socket.destroy();
            resolvePromise(buf);
          }
        });
        socket.once("error", reject);
      });
      expect(received.startsWith("HTTP/1.1 200")).toBe(true);
      expect(dialedTo).toEqual(["93.184.216.34:443"]);
    });
  } finally {
    echo.server.close();
  }
});

test("batch84: CONNECT IPv6 公网字面量权威形解析与拨号", async () => {
  expect(parseConnectAuthority("[2606:2800:220:1:248:1893:25c8:1946]:443"))
    .toEqual({ host: "2606:2800:220:1:248:1893:25c8:1946", port: 443 });
  expect(parseConnectAuthority("example.com:0")).toBeNull();
  expect(parseConnectAuthority("example.com")).toBeNull();
  expect(parseConnectAuthority("example.com:99999")).toBeNull();
  const echo = await startEcho();
  const dialedTo: string[] = [];
  try {
    await withProxy({
      dial: async (ip, port) => {
        dialedTo.push(`${ip}:${port}`);
        return netConnect({ host: "127.0.0.1", port: echo.port });
      },
    }, async (proxy) => {
      const res = await rawProxyRequest(
        proxy.port,
        connectRequest("[2606:2800:220:1:248:1893:25c8:1946]:8443"),
      );
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      expect(dialedTo).toEqual(["2606:2800:220:1:248:1893:25c8:1946:8443"]);
    });
  } finally {
    echo.server.close();
  }
});

test("batch84: HTTP 绝对 URI 转发保留 path/Host/Cookie，私网与相对路径拒", async () => {
  const upstream = await startHttpUpstream();
  try {
    await withProxy({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async () => netConnect({ host: "127.0.0.1", port: upstream.port }),
    }, async (proxy) => {
      const res = await rawProxyRequest(
        proxy.port,
        "GET http://example.com/a/b?x=1 HTTP/1.1\r\nHost: example.com\r\nCookie: session=abc\r\nConnection: close\r\n\r\n",
      );
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      expect(res).toContain("upstream-ok");
      // 机主自己的浏览器：Cookie 照常转发（与沙箱 egressGate 剥头不同）。
      expect(upstream.seen).toEqual([{ url: "/a/b?x=1", host: "example.com", cookie: "session=abc" }]);

      const priv = await rawProxyRequest(
        proxy.port,
        "GET http://192.168.1.1/admin HTTP/1.1\r\nHost: 192.168.1.1\r\nConnection: close\r\n\r\n",
      );
      expect(priv.startsWith("HTTP/1.1 403")).toBe(true);
      const meta = await rawProxyRequest(
        proxy.port,
        "GET http://169.254.169.254/latest/meta-data/ HTTP/1.1\r\nHost: 169.254.169.254\r\nConnection: close\r\n\r\n",
      );
      expect(meta.startsWith("HTTP/1.1 403")).toBe(true);
      const relative = await rawProxyRequest(
        proxy.port,
        "GET /just-a-path HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n",
      );
      expect(relative.startsWith("HTTP/1.1 400")).toBe(true);
    });
  } finally {
    upstream.server.close();
  }
});

test("batch84: ws upgrade 经代理同口径校验后转发，私网 upgrade 拒", async () => {
  const seen: string[] = [];
  const upstream = createHttpServer();
  upstream.on("upgrade", (req, socket) => {
    seen.push(`${req.url} ${String(req.headers["host"])}`);
    socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const addr = upstream.address();
  const upstreamPort = typeof addr === "object" && addr ? addr.port : 0;
  try {
    await withProxy({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async () => netConnect({ host: "127.0.0.1", port: upstreamPort }),
    }, async (proxy) => {
      const res = await rawProxyRequest(
        proxy.port,
        "GET http://example.com/socket?x=1 HTTP/1.1\r\nHost: example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
      expect(res.startsWith("HTTP/1.1 101")).toBe(true);
      expect(seen).toEqual(["/socket?x=1 example.com"]);
      const priv = await rawProxyRequest(
        proxy.port,
        "GET http://127.0.0.1:3000/socket HTTP/1.1\r\nHost: 127.0.0.1:3000\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
      expect(priv.startsWith("HTTP/1.1 403")).toBe(true);
    });
  } finally {
    upstream.close();
  }
});

test("batch84: allowPrivate 放行环回但元数据硬线仍不放", async () => {
  const echo = await startEcho();
  try {
    await withProxy({
      allowPrivate: true,
      dial: async (_ip, port) => netConnect({ host: "127.0.0.1", port: echo.port }),
    }, async (proxy) => {
      const local = await rawProxyRequest(proxy.port, connectRequest("127.0.0.1:3000"));
      expect(local.startsWith("HTTP/1.1 200")).toBe(true);
      const meta = await rawProxyRequest(proxy.port, connectRequest("169.254.169.254:80"));
      expect(meta.startsWith("HTTP/1.1 403")).toBe(true);
    });
  } finally {
    echo.server.close();
  }
});

test("batch84: 上游代理 env 在场时链式 CONNECT 到已校验 IP 字面量，NO_PROXY 直连", async () => {
  // 假上游代理：记录 CONNECT 行，回 200 后 echo。
  const connectLines: string[] = [];
  const fakeUpstream = createNetServer((socket: Socket) => {
    let buf = "";
    let tunneled = false;
    socket.on("data", (chunk: Buffer) => {
      if (tunneled) {
        socket.write(chunk);
        return;
      }
      buf += chunk.toString("latin1");
      if (buf.includes("\r\n\r\n")) {
        connectLines.push(buf.split("\r\n")[0]!);
        tunneled = true;
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      }
    });
  });
  await new Promise<void>((r) => fakeUpstream.listen(0, "127.0.0.1", r));
  const addr = fakeUpstream.address();
  const upstreamPort = typeof addr === "object" && addr ? addr.port : 0;
  const dialedTo: string[] = [];
  try {
    await withProxy({
      env: { https_proxy: `http://127.0.0.1:${upstreamPort}` },
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async (ip, port) => {
        dialedTo.push(`${ip}:${port}`);
        return netConnect({ host: "127.0.0.1", port });
      },
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      // 链到上游代理，且 CONNECT 写已校验 IP、上游不二次解析主机名。
      expect(dialedTo).toEqual([`127.0.0.1:${upstreamPort}`]);
      expect(connectLines).toEqual(["CONNECT 93.184.216.34:443 HTTP/1.1"]);
    });

    // NO_PROXY 命中：不链上游，直接拨已校验 IP。
    const echo = await startEcho();
    const directDialed: string[] = [];
    try {
      await withProxy({
        env: { https_proxy: `http://127.0.0.1:${upstreamPort}`, no_proxy: "example.com" },
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        dial: async (ip, port) => {
          directDialed.push(`${ip}:${port}`);
          return netConnect({ host: "127.0.0.1", port: echo.port });
        },
      }, async (proxy) => {
        const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
        expect(res.startsWith("HTTP/1.1 200")).toBe(true);
        expect(directDialed).toEqual(["93.184.216.34:443"]);
      });
    } finally {
      echo.server.close();
    }

    // 上游是不支持形态（socks4；socks5 已于第 85 批落地链式）：
    // fail-closed 502，不静默直连。
    let dialed = 0;
    await withProxy({
      env: { https_proxy: "socks4://127.0.0.1:1080" },
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async () => { dialed += 1; throw new Error("不该拨号"); },
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith("HTTP/1.1 502")).toBe(true);
      expect(dialed).toBe(0);
    });
  } finally {
    fakeUpstream.close();
  }
});

test("batch84: 启动参数口径（环回不绕过、UDP 旁路堵上）与开关解析", () => {
  const args = browserEgressProxyArgs("http://127.0.0.1:18080");
  expect(args).toContain("--proxy-server=http://127.0.0.1:18080");
  // Chromium 默认环回绕过代理；没有这一条 127.0.0.1 字面量直接漏。
  expect(args).toContain("--proxy-bypass-list=<-loopback>");
  expect(args).toContain("--disable-quic");
  expect(args).toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
  expect(() => browserEgressProxyArgs("http://192.168.1.1:8080")).toThrow("只认本机回环");
  expect(() => browserEgressProxyArgs("socks5://127.0.0.1:1080")).toThrow("只认本机回环");
  expect(browserEgressProxyEnabled({ NYRA_BROWSER_EGRESS_PROXY: "1" })).toBe(true);
  expect(browserEgressProxyEnabled({})).toBe(false);
  expect(browserEgressProxyEnabled({ NYRA_BROWSER_EGRESS_PROXY: "true" })).toBe(false);
  // 默认启动参数仍无代理（83 批口径不回退）。
  expect(browserLaunchArgs(9222, "/tmp/profile", true).some((a) => a.startsWith("--proxy"))).toBe(false);
});

// ---- ②③④⑤ ensureBrowser 接线 ----

class FakeTransport implements CDPTransport {
  sendText(): void {}
  async recvText(): Promise<string> { throw new Error("no reply scripted"); }
  close(): void {}
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
}

/** 9222 上 Edge、9223 上 Chrome 的假 fetch（同 test-browser-use 口径）。 */
function versionFetch(chromePorts: number[], edgePorts: number[]): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    const port = Number(/:(\d+)\//.exec(url)?.[1] ?? 0);
    if (url.includes("/json/version")) {
      if (edgePorts.includes(port)) return jsonResponse({ Browser: "Microsoft Edge/120.0.0.0 (Edg/120.0.0.0)" });
      if (chromePorts.includes(port)) return jsonResponse({ Browser: "Chrome/120.0.0.0" });
      throw new Error("fetch failed");
    }
    if (url.includes("/json")) {
      if (chromePorts.includes(port) || edgePorts.includes(port)) {
        return jsonResponse([{
          type: "page",
          id: "ABC",
          title: "测试页",
          url: "https://example.com/",
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/ABC`,
        }]);
      }
      throw new Error("fetch failed");
    }
    throw new Error(`no route: ${url}`);
  }) as unknown as typeof fetch;
}

async function withEgressEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env["NYRA_BROWSER_EGRESS_PROXY"];
  if (value === undefined) delete process.env["NYRA_BROWSER_EGRESS_PROXY"];
  else process.env["NYRA_BROWSER_EGRESS_PROXY"] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env["NYRA_BROWSER_EGRESS_PROXY"];
    else process.env["NYRA_BROWSER_EGRESS_PROXY"] = prev;
    await shutdownBrowserEgressProxies();
  }
}

function launchDeps(home: string, spawns: { cmd: string; args: string[] }[], pid: number | undefined = 4242) {
  return {
    home,
    browser: "chrome" as const,
    fetchImpl: versionFetch([9223], [9222]),
    transport: new FakeTransport(),
    portFreeImpl: async (p: number) => p === 9223,
    discoveryDeps: {
      platform: "linux",
      pathExists: () => false,
      which: (name: string) => (name === "google-chrome-stable" ? "/usr/bin/google-chrome-stable" : null),
    },
    spawnImpl: (cmd: string, args: string[]) => {
      spawns.push({ cmd, args });
      return { pid, unref: () => {} };
    },
    sleepMs: async () => {},
  };
}

test("batch84: 默认关时自启不挂代理、记录无代理端口", async () => {
  await withEgressEnv(undefined, async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    const spawns: { cmd: string; args: string[] }[] = [];
    const ensured = await ensureBrowser(launchDeps(home, spawns));
    ensured.browser.close();
    expect(spawns.length).toBe(1);
    expect(spawns[0]!.args.some((a) => a.startsWith("--proxy"))).toBe(false);
    expect(ensured.egressProxyPort).toBeUndefined();
    expect(readBrowserLaunchRecord(home)?.egress_proxy_port).toBeUndefined();
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
  });
});

test("batch84: 开启时自启挂回环代理、记录端口、代理真在服务", async () => {
  await withEgressEnv("1", async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    const spawns: { cmd: string; args: string[] }[] = [];
    const ensured = await ensureBrowser(launchDeps(home, spawns));
    ensured.browser.close();
    expect(spawns.length).toBe(1);
    const proxyPort = ensured.egressProxyPort;
    expect(typeof proxyPort).toBe("number");
    expect(spawns[0]!.args).toContain(`--proxy-server=http://127.0.0.1:${proxyPort}`);
    expect(spawns[0]!.args).toContain("--proxy-bypass-list=<-loopback>");
    expect(spawns[0]!.args).toContain("--disable-quic");
    // 83 批元数据解析层硬线仍在（纵深，不因有代理就摘）。
    expect(spawns[0]!.args.some((a) => a.startsWith("--host-resolver-rules="))).toBe(true);
    expect(readBrowserLaunchRecord(home)?.egress_proxy_port).toBe(proxyPort);
    // 代理真活着且口径在场：元数据字面量探针 403。
    expect(await probeBrowserEgressProxy(proxyPort!)).toBe(true);
    const meta = await rawProxyRequest(proxyPort!, connectRequest("169.254.169.254:443"));
    expect(meta.startsWith("HTTP/1.1 403")).toBe(true);
  });
});

test("batch84: 开启但已在跑浏览器没挂代理时 fail-closed 拒绝连接", async () => {
  await withEgressEnv("1", async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    let spawned = 0;
    await expect(ensureBrowser({
      home,
      browser: "chrome",
      fetchImpl: versionFetch([9222], []),
      transport: new FakeTransport(),
      spawnImpl: () => { spawned += 1; return { pid: 1, unref: () => {} }; },
    })).rejects.toThrow("启动时没挂代理");
    expect(spawned).toBe(0);
  });
});

test("batch84: 重连自愈——记录端口代理已死则原端口重启并保留 pid", async () => {
  await withEgressEnv(undefined, async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    // 先占一个端口再释放，模拟旧进程代理死后空出的记录端口。
    const temp = createNetServer();
    await new Promise<void>((r) => temp.listen(0, "127.0.0.1", r));
    const addr = temp.address();
    const deadProxyPort = typeof addr === "object" && addr ? addr.port : 0;
    await new Promise<void>((r) => temp.close(() => r()));
    writeBrowserLaunchRecord(home, {
      browser: "chrome",
      port: 9222,
      pid: 4242,
      egress_proxy_port: deadProxyPort,
      profile: browserProfileDir(home, "chrome"),
      started_at: new Date().toISOString(),
    });
    expect(await probeBrowserEgressProxy(deadProxyPort)).toBe(false);
    const ensured = await ensureBrowser({
      home,
      browser: "chrome",
      fetchImpl: versionFetch([9222], []),
      transport: new FakeTransport(),
    });
    ensured.browser.close();
    expect(ensured.launched).toBe(false);
    expect(ensured.egressProxyPort).toBe(deadProxyPort);
    expect(await probeBrowserEgressProxy(deadProxyPort)).toBe(true);
    const rec = readBrowserLaunchRecord(home);
    expect(rec?.pid).toBe(4242);
    expect(rec?.egress_proxy_port).toBe(deadProxyPort);
  });
});

test("batch84: 记录端口被别的程序占时 fail-closed 报错，不装没事", async () => {
  await withEgressEnv(undefined, async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    const occupier = createHttpServer((_req, res) => { res.end("not-a-proxy"); });
    await new Promise<void>((r) => occupier.listen(0, "127.0.0.1", r));
    const addr = occupier.address();
    const occupiedPort = typeof addr === "object" && addr ? addr.port : 0;
    try {
      writeBrowserLaunchRecord(home, {
        browser: "chrome",
        port: 9222,
        pid: 4242,
        egress_proxy_port: occupiedPort,
        profile: browserProfileDir(home, "chrome"),
        started_at: new Date().toISOString(),
      });
      await expect(ensureBrowser({
        home,
        browser: "chrome",
        fetchImpl: versionFetch([9222], []),
        transport: new FakeTransport(),
      })).rejects.toThrow("浏览器出口代理起不来");
    } finally {
      occupier.close();
    }
  });
});

test("batch84: 开启时启动超时不留代理（fail-closed 清理）", async () => {
  await withEgressEnv("1", async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    const spawns: { cmd: string; args: string[] }[] = [];
    await expect(ensureBrowser({
      ...launchDeps(home, spawns, undefined),
      // 9223 永远起不来：9222 Edge 占位后顺延，等待循环探不到 Chrome。
      fetchImpl: versionFetch([], [9222]),
      launchTimeoutMs: 50,
    })).rejects.toThrow("浏览器启动超时");
    expect(spawns.length).toBe(1);
    expect(spawns[0]!.args.some((a) => a.startsWith("--proxy-server="))).toBe(true);
    // 本次新建的代理已关，不留无主监听。
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
  });
});

test("batch84: stop 清理记录时关掉本进程代理", async () => {
  await withEgressEnv(undefined, async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-browser-home-"));
    const temp = createNetServer();
    await new Promise<void>((r) => temp.listen(0, "127.0.0.1", r));
    const addr = temp.address();
    const proxyPort = typeof addr === "object" && addr ? addr.port : 0;
    await new Promise<void>((r) => temp.close(() => r()));
    writeBrowserLaunchRecord(home, {
      browser: "chrome",
      port: 9222,
      egress_proxy_port: proxyPort,
      profile: browserProfileDir(home, "chrome"),
      started_at: new Date().toISOString(),
    });
    // 重连自愈把代理起起来（无 pid 记录：stop 不杀进程只清记录）。
    const ensured = await ensureBrowser({
      home,
      browser: "chrome",
      fetchImpl: versionFetch([9222], []),
      transport: new FakeTransport(),
    });
    ensured.browser.close();
    expect(await probeBrowserEgressProxy(proxyPort)).toBe(true);
    const out = stopLaunchedBrowser(home);
    expect(out).toContain("不是 Nyra 启动的");
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
    // close 是异步收尾，给一拍再探。
    await new Promise((r) => setTimeout(r, 50));
    expect(await probeBrowserEgressProxy(proxyPort)).toBe(false);
  });
});

test("batch84: 评估结论与残余登记在场（不假装默认已根治）", () => {
  const proxySrc = read("src/browserEgressProxy.ts");
  expect(proxySrc).toContain("为什么不默认强制");
  expect(proxySrc).toContain("NYRA_BROWSER_EGRESS_PROXY=1");
  expect(proxySrc).toContain("NYRA_ALLOW_PROXY_UNPINNED");
  const useSrc = read("src/browserUse.ts");
  expect(useSrc).toContain("第 84 批：出口代理评估与 opt-in 落地");
  expect(useSrc).toContain("默认关、默认行为不变");
  // 代理 fail-closed 默认不改：net.ts 的未钉代理拦截仍在。
  expect(read("src/net.ts")).toContain('process.env["NYRA_ALLOW_PROXY_UNPINNED"] !== "1"');
});
