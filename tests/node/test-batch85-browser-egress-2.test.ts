// tests/node/test-batch85-browser-egress-2.test.ts — 第 85 批守卫。
//
// 84 批另批项评估落地：①上游 https/socks5 链式（只连已校验 IP
// 字面量、fail-closed、凭据不进错误文案）；②本机鉴权 token 核心
// （407 + Bearer/Basic）但不接线自启浏览器（Chromium 无法经
// --proxy-server 注入凭据，登记在 src/browserEgressProxy.ts）；
// ③守护进程形态不落地（须入口子命令分发，超出本批文件范围，
// 登记理由同上）。默认关、元数据/私网硬线口径不变。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer as createNetServer, connect as netConnect, type Server as NetServer, type Socket } from "node:net";
import {
  BrowserEgressProxy,
  encodeSocksTarget,
  generateBrowserEgressProxyToken,
  probeBrowserEgressProxy,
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
      if (buf.includes("\r\n\r\n") && (buf.length > buf.indexOf("\r\n\r\n") + 4 || request.startsWith("CONNECT "))) {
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

function connectRequest(authority: string, extraHeaders = ""): string {
  return `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${extraHeaders}\r\n`;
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

interface FakeSocks {
  server: NetServer;
  port: number;
  greetings: number[][];
  auths: { user: string; pass: string }[];
  connects: Buffer[];
}

/** 假 SOCKS5 上游：按 mode 应答，隧道建立后 echo（或回固定 HTTP）。 */
async function startFakeSocks(mode: {
  authStatus?: number;
  rep?: number;
  pickMethod?: number;
  httpReply?: boolean;
} = {}): Promise<FakeSocks> {
  const greetings: number[][] = [];
  const auths: { user: string; pass: string }[] = [];
  const connects: Buffer[] = [];
  const server = createNetServer((socket: Socket) => {
    let buf = Buffer.alloc(0);
    let stage: "greeting" | "auth" | "connect" | "tunnel" = "greeting";
    let replied = false;
    socket.on("data", (chunk: Buffer) => {
      if (stage === "tunnel") {
        if (mode.httpReply) {
          if (!replied) {
            replied = true;
            socket.write("HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nsocks-ok!");
          }
        } else {
          socket.write(chunk);
        }
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      // 逐阶段消费（测试流量小，一次一阶段足够，但循环防粘包）。
      for (;;) {
        if (stage === "greeting") {
          if (buf.length < 2 || buf.length < 2 + buf[1]!) return;
          const methods = [...buf.subarray(2, 2 + buf[1]!)];
          greetings.push(methods);
          buf = buf.subarray(2 + buf[1]!);
          const picked = mode.pickMethod ?? methods[0]!;
          socket.write(Buffer.from([0x05, picked]));
          stage = picked === 0x02 ? "auth" : "connect";
          continue;
        }
        if (stage === "auth") {
          if (buf.length < 2) return;
          const ulen = buf[1]!;
          if (buf.length < 2 + ulen + 1) return;
          const plen = buf[2 + ulen]!;
          if (buf.length < 2 + ulen + 1 + plen) return;
          auths.push({
            user: buf.subarray(2, 2 + ulen).toString("utf-8"),
            pass: buf.subarray(3 + ulen, 3 + ulen + plen).toString("utf-8"),
          });
          buf = buf.subarray(3 + ulen + plen);
          socket.write(Buffer.from([0x01, mode.authStatus ?? 0x00]));
          stage = "connect";
          continue;
        }
        if (stage === "connect") {
          if (buf.length < 4) return;
          const atyp = buf[3]!;
          const addrLen = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : atyp === 0x03 ? 1 + (buf[4] ?? 0) : 0;
          if (buf.length < 4 + addrLen + 2) return;
          connects.push(Buffer.from(buf.subarray(0, 4 + addrLen + 2)));
          buf = buf.subarray(4 + addrLen + 2);
          const rep = mode.rep ?? 0x00;
          socket.write(Buffer.from([0x05, rep, 0x00, 0x01, 127, 0, 0, 1, 0x04, 0x38]));
          stage = "tunnel";
          if (buf.length > 0) socket.write(buf);
          buf = Buffer.alloc(0);
          return;
        }
        return;
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  return { server, port: typeof addr === "object" && addr ? addr.port : 0, greetings, auths, connects };
}

test("batch85: encodeSocksTarget 只编码 IP 字面量（v4/v6/映射），域名拒绝", () => {
  expect([...encodeSocksTarget("93.184.216.34", 443)!]).toEqual([1, 93, 184, 216, 34, 0x01, 0xbb]);
  const v6 = encodeSocksTarget("2606:2800:220:1:248:1893:25c8:1946", 8443)!;
  expect(v6[0]).toBe(4);
  expect(v6.length).toBe(1 + 16 + 2);
  expect([...v6.subarray(1, 5)]).toEqual([0x26, 0x06, 0x28, 0x00]);
  const mapped = encodeSocksTarget("::ffff:93.184.216.34", 80)!;
  expect([...mapped.subarray(1, 17)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 93, 184, 216, 34]);
  const loop = encodeSocksTarget("::1", 1080)!;
  expect(loop[16]).toBe(1);
  expect(encodeSocksTarget("example.com", 443)).toBeNull();
  expect(encodeSocksTarget("93.184.216.34", 0)).toBeNull();
  expect(encodeSocksTarget("93.184.216.34", 65536)).toBeNull();
});

test("batch85: socks5 上游无鉴权链式 CONNECT 只写已校验 IPv4，隧道通", async () => {
  const socks = await startFakeSocks();
  const dialedTo: string[] = [];
  try {
    await withProxy({
      env: { https_proxy: `socks5://127.0.0.1:${socks.port}` },
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async (ip, port) => {
        dialedTo.push(`${ip}:${port}`);
        return netConnect({ host: "127.0.0.1", port });
      },
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      expect(dialedTo).toEqual([`127.0.0.1:${socks.port}`]);
      expect(socks.greetings).toEqual([[0x00]]);
      // CONNECT 写已校验 IP 字面量（ATYP=1），不是域名（ATYP=3）。
      expect([...socks.connects[0]!]).toEqual([0x05, 0x01, 0x00, 0x01, 93, 184, 216, 34, 0x01, 0xbb]);
    });
  } finally {
    socks.server.close();
  }
});

test("batch85: socks5h 带凭据只提供 RFC1929 方法、IPv6 目标 ATYP=4", async () => {
  const socks = await startFakeSocks();
  try {
    await withProxy({
      env: { https_proxy: `socks5h://alice:s3cret-pass@127.0.0.1:${socks.port}` },
      resolve: async () => [{ address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }],
      dial: async (_ip, port) => netConnect({ host: "127.0.0.1", port }),
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      // 带凭据时只提供用户名/密码方法，不给上游降级无鉴权的机会。
      expect(socks.greetings).toEqual([[0x02]]);
      expect(socks.auths).toEqual([{ user: "alice", pass: "s3cret-pass" }]);
      expect(socks.connects[0]![3]).toBe(0x04);
      expect(socks.connects[0]!.length).toBe(4 + 16 + 2);
    });
  } finally {
    socks.server.close();
  }
});

test("batch85: socks 鉴权失败/REP 拒绝/方法降级一律 502，不回落直连、不回显凭据", async () => {
  for (const mode of [{ authStatus: 0x01 }, { rep: 0x05 }, { pickMethod: 0x00 }]) {
    const socks = await startFakeSocks(mode);
    const dialedTo: string[] = [];
    try {
      await withProxy({
        env: { https_proxy: `socks5://alice:s3cret-pass@127.0.0.1:${socks.port}` },
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        dial: async (ip, port) => {
          dialedTo.push(`${ip}:${port}`);
          return netConnect({ host: "127.0.0.1", port });
        },
      }, async (proxy) => {
        const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
        expect(res.startsWith("HTTP/1.1 502")).toBe(true);
        expect(res).not.toContain("s3cret-pass");
        // 只拨过上游，绝不回落直连目标 IP。
        expect(dialedTo).toEqual([`127.0.0.1:${socks.port}`]);
      });
    } finally {
      socks.server.close();
    }
  }
});

test("batch85: socks4/超长凭据/上游元数据 fail-closed，不拨号不回显", async () => {
  const longPass = "p".repeat(300);
  const cases: { env: Record<string, string>; status: string }[] = [
    { env: { https_proxy: "socks4://127.0.0.1:1080" }, status: "HTTP/1.1 502" },
    { env: { https_proxy: `socks5://alice:${longPass}@127.0.0.1:1080` }, status: "HTTP/1.1 502" },
    { env: { https_proxy: "socks5://169.254.169.254:1080" }, status: "HTTP/1.1 403" },
    { env: { https_proxy: "https://metadata.google.internal:8443" }, status: "HTTP/1.1 403" },
  ];
  for (const c of cases) {
    let dialed = 0;
    await withProxy({
      env: c.env,
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async () => { dialed += 1; throw new Error("不该拨号"); },
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith(c.status)).toBe(true);
      expect(res).not.toContain(longPass);
      expect(dialed).toBe(0);
    });
  }
});

test("batch85: HTTP 明文经 socks 上游隧道转发（origin-form）", async () => {
  const socks = await startFakeSocks({ httpReply: true });
  try {
    await withProxy({
      env: { http_proxy: `socks5://127.0.0.1:${socks.port}` },
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async (_ip, port) => netConnect({ host: "127.0.0.1", port }),
    }, async (proxy) => {
      const res = await rawProxyRequest(
        proxy.port,
        "GET http://example.com/a?x=1 HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n",
      );
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      expect(res).toContain("socks-ok!");
      expect([...socks.connects[0]!.subarray(0, 4)]).toEqual([0x05, 0x01, 0x00, 0x01]);
    });
  } finally {
    socks.server.close();
  }
});

test("batch85: https 上游先 TLS（servername=上游名）再 CONNECT 已校验 IP", async () => {
  const connectHeads: string[] = [];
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
        connectHeads.push(buf);
        tunneled = true;
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      }
    });
  });
  await new Promise<void>((r) => fakeUpstream.listen(0, "127.0.0.1", r));
  const addr = fakeUpstream.address();
  const upstreamPort = typeof addr === "object" && addr ? addr.port : 0;
  const seenServername: string[] = [];
  try {
    await withProxy({
      env: { https_proxy: `https://bob:hunter2-pass@proxy.example:${upstreamPort}` },
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async (_ip, port) => netConnect({ host: "127.0.0.1", port }),
      // TLS 接缝注入直通：验 CONNECT 逻辑与 servername 传递；
      // 真 TLS 校验口径由下一条 fail-closed 测试与源码登记钉住。
      tlsDial: async (socket, servername) => {
        seenServername.push(servername);
        return socket;
      },
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith("HTTP/1.1 200")).toBe(true);
      expect(seenServername).toEqual(["proxy.example"]);
      expect(connectHeads[0]).toContain("CONNECT 93.184.216.34:443 HTTP/1.1");
      expect(connectHeads[0]).toContain(
        `Proxy-Authorization: Basic ${Buffer.from("bob:hunter2-pass").toString("base64")}`,
      );
    });
  } finally {
    fakeUpstream.close();
  }
});

test("batch85: https 上游真 TLS 握手失败（明文应答）fail-closed 502 不回显凭据", async () => {
  const plain = createNetServer((socket: Socket) => {
    socket.on("error", () => {});
    let replied = false;
    socket.on("data", () => {
      if (replied) return;
      replied = true;
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    });
  });
  await new Promise<void>((r) => plain.listen(0, "127.0.0.1", r));
  const addr = plain.address();
  const plainPort = typeof addr === "object" && addr ? addr.port : 0;
  try {
    await withProxy({
      env: { https_proxy: `https://bob:hunter2-pass@127.0.0.1:${plainPort}` },
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async (_ip, port) => netConnect({ host: "127.0.0.1", port }),
    }, async (proxy) => {
      const res = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(res.startsWith("HTTP/1.1 502")).toBe(true);
      expect(res).not.toContain("hunter2-pass");
    });
  } finally {
    plain.close();
  }
});

test("batch85: authToken 核心——无/错 token 三路 407，Bearer/Basic 正确放行", async () => {
  const token = generateBrowserEgressProxyToken();
  expect(token.length).toBeGreaterThanOrEqual(40);
  expect(generateBrowserEgressProxyToken()).not.toBe(token);
  let dialed = 0;
  const echo = createNetServer((socket) => { socket.pipe(socket); });
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
  const echoAddr = echo.address();
  const echoPort = typeof echoAddr === "object" && echoAddr ? echoAddr.port : 0;
  try {
    await withProxy({
      authToken: token,
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      dial: async () => {
        dialed += 1;
        return netConnect({ host: "127.0.0.1", port: echoPort });
      },
    }, async (proxy) => {
      const noAuth = await rawProxyRequest(proxy.port, connectRequest("example.com:443"));
      expect(noAuth.startsWith("HTTP/1.1 407")).toBe(true);
      expect(noAuth.toLowerCase()).toContain("proxy-authenticate:");
      const wrong = await rawProxyRequest(
        proxy.port,
        connectRequest("example.com:443", "Proxy-Authorization: Bearer wrong-token\r\n"),
      );
      expect(wrong.startsWith("HTTP/1.1 407")).toBe(true);
      const httpNoAuth = await rawProxyRequest(
        proxy.port,
        "GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n",
      );
      expect(httpNoAuth.startsWith("HTTP/1.1 407")).toBe(true);
      const upgradeNoAuth = await rawProxyRequest(
        proxy.port,
        "GET http://example.com/socket HTTP/1.1\r\nHost: example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
      expect(upgradeNoAuth.startsWith("HTTP/1.1 407")).toBe(true);
      expect(dialed).toBe(0);

      const bearer = await rawProxyRequest(
        proxy.port,
        connectRequest("example.com:443", `Proxy-Authorization: Bearer ${token}\r\n`),
      );
      expect(bearer.startsWith("HTTP/1.1 200")).toBe(true);
      const basic = await rawProxyRequest(
        proxy.port,
        connectRequest(
          "example.com:443",
          `Proxy-Authorization: Basic ${Buffer.from(`nyra:${token}`).toString("base64")}\r\n`,
        ),
      );
      expect(basic.startsWith("HTTP/1.1 200")).toBe(true);
      const basicWrongUser = await rawProxyRequest(
        proxy.port,
        connectRequest(
          "example.com:443",
          `Proxy-Authorization: Basic ${Buffer.from(`root:${token}`).toString("base64")}\r\n`,
        ),
      );
      expect(basicWrongUser.startsWith("HTTP/1.1 407")).toBe(true);
      // 探针：不带 token 认不出（407），带 token 才确认是本代理。
      expect(await probeBrowserEgressProxy(proxy.port)).toBe(false);
      expect(await probeBrowserEgressProxy(proxy.port, 1000, token)).toBe(true);
    });
  } finally {
    echo.close();
  }
});

test("batch85: 未设 token 行为不变、默认启动参数无代理无凭据", async () => {
  await withProxy({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    dial: async () => { throw new Error("元数据不该拨号"); },
  }, async (proxy) => {
    // 无 token 时元数据探针仍 403（不是 407），84 批口径不变。
    expect(await probeBrowserEgressProxy(proxy.port)).toBe(true);
  });
  const args = browserLaunchArgs(9222, "/tmp/profile", true);
  expect(args.some((a) => a.startsWith("--proxy"))).toBe(false);
  expect(args.join(" ")).not.toContain("@");
});

test("batch85: 鉴权不接线与守护进程不落地理由登记在场", () => {
  const proxySrc = read("src/browserEgressProxy.ts");
  expect(proxySrc).toContain("第 85 批推进");
  expect(proxySrc).toContain("--proxy-server");
  expect(proxySrc).toContain("Fetch.handleAuthRequests");
  expect(proxySrc).toContain("守护进程形态本批不落地");
  expect(proxySrc).toContain("entry.ts");
  // browserUse 不设 token：设了 Chromium 只会全网 407，不假装鉴权。
  const useSrc = read("src/browserUse.ts");
  expect(useSrc).toContain("第 85 批");
  expect(useSrc).not.toContain("authToken");
  // 代理 fail-closed 默认不改（fetchPublic 那条）。
  expect(read("src/net.ts")).toContain('process.env["NYRA_ALLOW_PROXY_UNPINNED"] !== "1"');
});
