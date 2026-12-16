// tests/node/test-batch72-net-pin.test.ts — 第 72 批 IP pinning（DNS 重绑定 TOCTOU）。
// 全部确定性：本地回环假服务器 + 注入解析器，不连公网、不断墙钟。
import { test, expect } from "bun:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer, type Socket } from "node:net";
import { gzipSync } from "node:zlib";
import { fetchPublic, type LookupFn } from "../../src/net.ts";
import { pinnedHttpRequest, proxyEnvFor } from "../../src/netPin.ts";

// pin.test 的自签证书夹具（SAN=pin.test，2036 年到期）；仅测试用。
const FIXTURE_CERT = `-----BEGIN CERTIFICATE-----
MIIDHDCCAgSgAwIBAgIUY51u7RdiEqJWqMPqEjVyqlyAqeowDQYJKoZIhvcNAQEL
BQAwEzERMA8GA1UEAwwIcGluLnRlc3QwHhcNMjYxMjE2MDAyMDUyWhcNMzYxMjEz
MDAyMDUyWjATMREwDwYDVQQDDAhwaW4udGVzdDCCASIwDQYJKoZIhvcNAQEBBQAD
ggEPADCCAQoCggEBALmU27qbMCUlv4fn2riXs+3Pj7gq2+xfX21O9li9RQFwAohZ
h2WnV768WtUaJmqUj1ofFvxJ++juXDF+H+a7QdvhhxfXdznMFGi8yFVc/6x+HcKj
Iyom2AlTQUqukaP0ql5rWrOXftta0sDGo7EXJ8D0fonptRWS/aTEaan6+QZdWv9k
IKh7RlZ8DvcQZBCav3KisZ0nt+Gh26jZo05w9qdS3QzD2USrYJKIWCbllvHYOiq2
IkyCTzBeOCQfeEOX0+EMLBrBthEAjrZEUhlAv53gTtOleeDJu+VR+RJU58p6rwJt
B7ISwt+nXcIi+sMYizPTI0TGw/IbcUDthPpkjosCAwEAAaNoMGYwHQYDVR0OBBYE
FGMQHHA/9RlgqAJ+2xR4bMLmhq0KMB8GA1UdIwQYMBaAFGMQHHA/9RlgqAJ+2xR4
bMLmhq0KMA8GA1UdEwEB/wQFMAMBAf8wEwYDVR0RBAwwCoIIcGluLnRlc3QwDQYJ
KoZIhvcNAQELBQADggEBAB8cVgcc2NijYdpYFue2ZrcTpIazOMy2UlvfM+kP6a0a
J7t1917XTTrnQV0g+jZXSjCg03gh+FtZpSqBlRwO5Of4GmlfV/ZpUGOlyCXLyd+J
zTtb0nsTxdlNwPiGKNkdgAhdo7a9PEstsq6YDlIMyQE4Pn5Ut749SNXZzfH/5KZU
PnPHOSsFrAIogYGRO2oV61Qfq3saPUd5ahk1jeSx7k09pdik2VAUocMkp1eBh5Fd
v/dnrOmfX35gVbCDuTpklcfPAToPRCusfSZEvFke7I65pezM1bkgjc68LIXKCGW0
AQ87JAhqH1ZyClfPWFXFnk4stxH0UFTeEatOgonHIPQ=
-----END CERTIFICATE-----`;
const FIXTURE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC5lNu6mzAlJb+H
59q4l7Ptz4+4KtvsX19tTvZYvUUBcAKIWYdlp1e+vFrVGiZqlI9aHxb8Sfvo7lwx
fh/mu0Hb4YcX13c5zBRovMhVXP+sfh3CoyMqJtgJU0FKrpGj9Kpea1qzl37bWtLA
xqOxFyfA9H6J6bUVkv2kxGmp+vkGXVr/ZCCoe0ZWfA73EGQQmr9yorGdJ7fhoduo
2aNOcPanUt0Mw9lEq2CSiFgm5Zbx2DoqtiJMgk8wXjgkH3hDl9PhDCwawbYRAI62
RFIZQL+d4E7TpXngybvlUfkSVOfKeq8CbQeyEsLfp13CIvrDGIsz0yNExsPyG3FA
7YT6ZI6LAgMBAAECggEAFsJGgieHANSUx7uA4MjF9EuoofAroVzUN0kK6ri8w4oz
h/oxdx94d3fiTHu/q1bFunUmnKZhbOBSe8VZGd2WxuWXwNjtPQV7Q+78Qy+7sTE+
6sBBTz7imUjVsILLx0d5ifPGH1Exvv/v6bFSoM9TUkAJsVXGcztgEiVTmgN2fQz0
Gyo7v+iaq1Dy6gw4sgJqiMbg8w0nSJ6UaGkjhheptvI5jbOhMWPxXk8M+I3qC/EO
Opv/ckG28rOM6GjmFh4/qDwWBsemNYVYK+1RrCqNrJ5YYDIrS3FlUupcxKA8DgHn
WUKLTK/rQSLlHiazNptUZsKKDo+EXcIlTvQv9EbadQKBgQD9/4MU0d5t6vt2LxXa
Nr9PzLiJapdW3J0ZY+/j7arFQV8240HF3KWbTu/uqf+8PXfjCm0QLjpN3fm9ithk
Q+Ica5lZ3PdGpocAl0WMLg7+sxbQ/EjV8U1HBv+5GIOEesIlfGqPljSDaWN5hy3g
0FFh5FOygTqNGlbGFfJw6zzS1wKBgQC7C02bIBxN2E4ZRFtCkGs1nkHNH8tn8aw/
HQ3ZPsASqbKXYTztrU6WLx35f4Ylefumkgbu/6aCRwV4sbbc56qz91ln2A4cSY8y
oiglTi2Mg9ypTq2ZD0zdzOG1+48f6lpl2BBZdbiXDaMdnDkvHsOlkrJkxLU8lVco
xJJEU6dfbQKBgQDTkExivxyCecPSgQ22oPthQKhE7Z/5HfFNAM0EESa4/uaMFWbn
pA3c+zcmmDsHVDvTxQ9q9tZhnY8zrb7oZRKlkYo+K6tcEcFJYLbxODwNMqbClCEm
8sLncpD2X9DMPGQSTTuFNhuvicztoQc5xsrCuyhr+vAGL/YvMICsRYR4KQKBgG57
a7jAi9dzeBY2qU01Lw55z1ZRfH2GY/7Xs5FqHlwnvqTqO+oMX4oYhLUWHW/PkNTA
FrZfbcQwHUxAdMohUVSCO146YYNV8+6tl9cJSaBhVxrurV3mirnMxloPIGhyrjjQ
GkAtZ/5ZgMsBt0lc+6W2dAdPpdoGQHiFO/x+CTQ1AoGAF+9a/dPcsapTzZRAkCPu
eq4ip2MEwJAa5giiWWZS5NbD2u6tbjmH1ufPp8g9ibaFzCtIDqdS10LYUSRVS2XW
NyIY7LTytWiZDzJnw2RwybKzN27D5argpa4oml1uTeOgi8PFtNiAcCgyfxjkCDKw
oDID/Zw6r4CMh3ONTMNHs/A=
-----END PRIVATE KEY-----`;

const PROXY_VARS = [
  "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "NYRA_ALLOW_PROXY_UNPINNED", "NYRA_ALLOW_PRIVATE_URLS",
] as const;

/** 清掉代理/放行 env 跑 fn，跑完恢复（本机 VM 自带代理 env，不清会误伤）。 */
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

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function startHttp(handler: Handler, host = "127.0.0.1"): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, host, r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const loopbackLookup = (calls?: string[]): LookupFn => async (host) => {
  calls?.push(host);
  return [{ address: "127.0.0.1", family: 4 }];
};

test("batch72: 解析一次、钉 IP 连接、Host 头保留原主机名", async () => {
  await withCleanEnv(async () => {
    let seenHost = "";
    let seenPath = "";
    const srv = await startHttp((req, res) => {
      seenHost = req.headers.host ?? "";
      seenPath = req.url ?? "";
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("pinned-ok");
    });
    try {
      const calls: string[] = [];
      const res = await fetchPublic(`http://pin.test:${srv.port}/a?b=1`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(calls),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("pinned-ok");
      expect(seenHost).toBe(`pin.test:${srv.port}`);
      expect(seenPath).toBe("/a?b=1");
      expect(calls).toEqual(["pin.test"]); // 只解析一次，没有二次解析窗口
    } finally { await srv.close(); }
  });
});

test("batch72: 第二次解析会被重绑定也无妨——根本没有第二次解析", async () => {
  await withCleanEnv(async () => {
    const srv = await startHttp((_req, res) => { res.writeHead(200); res.end("first-answer"); });
    try {
      let n = 0;
      // 第一次回真服务器地址，之后回一个没人监听的回环地址（模拟重绑定）。
      const rebinding: LookupFn = async () => {
        n++;
        return [{ address: n === 1 ? "127.0.0.1" : "127.0.0.2", family: 4 }];
      };
      const res = await fetchPublic(`http://pin.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: rebinding,
      });
      expect(await res.text()).toBe("first-answer");
      expect(n).toBe(1);
    } finally { await srv.close(); }
  });
});

test("batch72: 解析结果含内网/元数据地址整组拒绝，服务器不被碰", async () => {
  await withCleanEnv(async () => {
    let hits = 0;
    const srv = await startHttp((_req, res) => { hits++; res.end("should-not"); });
    try {
      const mixed: LookupFn = async () => [
        { address: "8.8.8.8", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ];
      await expect(fetchPublic(`http://pin.test:${srv.port}/`, {}, { lookupFn: mixed }))
        .rejects.toThrow(/已拦截内网/);
      const metadata: LookupFn = async () => [{ address: "169.254.169.254", family: 4 }];
      await expect(fetchPublic(`http://pin.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: metadata,
      })).rejects.toThrow(/云元数据/);
      expect(hits).toBe(0);
    } finally { await srv.close(); }
  });
});

test("batch72: DNS 解析失败 fail-closed，不回落二次解析", async () => {
  await withCleanEnv(async () => {
    const failing: LookupFn = async () => { throw new Error("ENOTFOUND fake"); };
    await expect(fetchPublic("http://pin.test/", {}, { lookupFn: failing }))
      .rejects.toThrow(/无法解析主机 pin\.test/);
    const empty: LookupFn = async () => [];
    await expect(fetchPublic("http://pin.test/", {}, { lookupFn: empty }))
      .rejects.toThrow(/无法解析主机 pin\.test/);
  });
});

test("batch72: 重定向逐跳重新解析+钉 IP，跨 origin 剥敏感头；跳向元数据被拦", async () => {
  await withCleanEnv(async () => {
    process.env.NYRA_ALLOW_PRIVATE_URLS = "1"; // 回环假服务器需放行（env 口径含重定向跳）
    let authAtB: string | undefined = "unset";
    const srvB = await startHttp((req, res) => {
      authAtB = req.headers.authorization;
      res.writeHead(200);
      res.end("landed");
    });
    const srvA = await startHttp((req, res) => {
      if (req.url === "/to-meta") {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      } else {
        res.writeHead(302, { location: `http://other.test:${srvB.port}/final` });
      }
      res.end();
    });
    try {
      const calls: string[] = [];
      const res = await fetchPublic(`http://pin.test:${srvA.port}/start`,
        { headers: { Authorization: "Bearer secret" } },
        { lookupFn: loopbackLookup(calls) });
      expect(await res.text()).toBe("landed");
      expect(calls).toEqual(["pin.test", "other.test"]); // 每一跳各解析一次
      expect(authAtB).toBeUndefined();
      await expect(fetchPublic(`http://pin.test:${srvA.port}/to-meta`, {},
        { lookupFn: loopbackLookup() })).rejects.toThrow(/云元数据/);
    } finally { await srvA.close(); await srvB.close(); }
  });
});

test("batch72: https 钉 IP + SNI/证书校验主机名用原主机名，校验不关闭", async () => {
  await withCleanEnv(async () => {
    let seenHost = "";
    const server = createHttpsServer({ cert: FIXTURE_CERT, key: FIXTURE_KEY }, (req, res) => {
      seenHost = req.headers.host ?? "";
      res.writeHead(200);
      res.end("tls-ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      // 注入夹具 CA 时正路通：连的是 127.0.0.1，Host 是 pin.test。
      const ok = await pinnedHttpRequest(
        new URL(`https://pin.test:${port}/`),
        [{ address: "127.0.0.1", family: 4 }],
        { method: "GET", headers: {} },
        { ca: FIXTURE_CERT },
      );
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe("tls-ok");
      expect(seenHost).toBe(`pin.test:${port}`);
      // 证书主机名不符（证书给 pin.test、连 other.test）必须拒。
      await expect(pinnedHttpRequest(
        new URL(`https://other.test:${port}/`),
        [{ address: "127.0.0.1", family: 4 }],
        { method: "GET", headers: {} },
        { ca: FIXTURE_CERT },
      )).rejects.toThrow(/连接 other\.test/);
      // fetchPublic 不注入 CA：自签证书按系统根校验被拒（rejectUnauthorized 未关）。
      await expect(fetchPublic(`https://pin.test:${port}/`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(),
      })).rejects.toThrow(/连接 pin\.test/);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

test("batch72: TLS ClientHello 真带 SNI=原主机名", async () => {
  await withCleanEnv(async () => {
    // 第 83 批修 windows CI 挂满 30000ms：旧写法直调 pinnedHttpRequest
    // 不带任何取消信号，收尾全靠服务端 destroy 的 RST 在客户端冒泡成
    // error——握手期 reset 在 windows/Bun 下不保证及时（甚至不）冒泡，
    // 于是 attempt 永不 settle；finally 的 server.close 回调同样无界。
    // 生产路径恒有 AbortSignal.timeout（net.ts），不是实现缺超时。
    // 新口径：等完整 TLS record 再断言（防分片假阴性），拿到 hello 后
    // 主动 abort 客户端 + destroy 服务端 socket 双路收尾，每步有界
    // 竞速带诊断失败，绝不挂满 CI 超时。SNI 断言只加强不放松。
    const chunks: Buffer[] = [];
    const sockets = new Set<Socket>();
    let notify: () => void = () => {};
    const gotHello = new Promise<void>((r) => { notify = r; });
    let helloBytes = 0;
    const server = createNetServer((sock) => {
      sockets.add(sock);
      sock.on("close", () => sockets.delete(sock));
      sock.on("data", (d) => {
        chunks.push(d as Buffer);
        const buf = Buffer.concat(chunks);
        // TLS record 头 5 字节，3-4 字节为正文长度；收满整条才算 hello 到齐。
        if (buf.length >= 5 && buf.length >= 5 + buf.readUInt16BE(3)) {
          helloBytes = 5 + buf.readUInt16BE(3);
          notify();
        }
      });
      sock.on("error", () => {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const ac = new AbortController();
    const deadline = (ms: number, what: string): Promise<never> =>
      new Promise<never>((_resolve, reject) => {
        const t = setTimeout(
          () => reject(new Error(`${what}：${ms}ms 内未完成（已收 ${Buffer.concat(chunks).length} 字节）`)),
          ms,
        );
        (t as { unref?: () => void }).unref?.();
      });
    try {
      const attempt = pinnedHttpRequest(
        new URL(`https://pin.test:${port}/`),
        [{ address: "127.0.0.1", family: 4 }],
        { method: "GET", headers: {}, signal: ac.signal },
        { ca: FIXTURE_CERT },
      );
      // 立即挂 handler：提前失败也要被看见，不留 unhandled rejection。
      const attemptError = attempt.then(
        () => null,
        (e: unknown) => e,
      );
      await Promise.race([
        gotHello,
        attemptError.then((e) => {
          throw new Error(`ClientHello 到齐前连接已失败：${e instanceof Error ? e.message : String(e)}`);
        }),
        deadline(10_000, "等 ClientHello"),
      ]);
      const record = Buffer.concat(chunks).subarray(0, helloBytes);
      expect(record[0]).toBe(0x16); // TLS handshake record
      expect(record[5]).toBe(0x01); // ClientHello
      // SNI 在 ClientHello 里是明文扩展，必须真带原主机名。
      expect(record.includes(Buffer.from("pin.test"))).toBe(true);
      // 主动收尾，不等平台把 RST 冒泡成 error。
      ac.abort(new Error("sni-captured"));
      for (const sock of sockets) sock.destroy();
      const err = await Promise.race([
        attemptError,
        deadline(5_000, "abort 后连接收尾"),
      ]);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/sni-captured|连接 pin\.test/);
    } finally {
      ac.abort(new Error("sni-test-cleanup"));
      for (const sock of sockets) sock.destroy();
      // close 回调有界等：监听 socket 已由 close() 同步关停，
      // 回调只等连接排空，不能让它把测试挂满 CI 超时。
      await Promise.race([
        new Promise<void>((r) => server.close(() => r())),
        new Promise<void>((r) => {
          const t = setTimeout(r, 5_000);
          (t as { unref?: () => void }).unref?.();
        }),
      ]);
    }
  });
}, 20_000);

test("batch72: IPv6 解析结果钉 ::1 连接", async () => {
  await withCleanEnv(async () => {
    let seenHost = "";
    const srv = await startHttp((req, res) => {
      seenHost = req.headers.host ?? "";
      res.writeHead(200);
      res.end("v6-ok");
    }, "::1");
    try {
      const v6Lookup: LookupFn = async () => [{ address: "::1", family: 6 }];
      const res = await fetchPublic(`http://pin6.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: v6Lookup,
      });
      expect(await res.text()).toBe("v6-ok");
      expect(seenHost).toBe(`pin6.test:${srv.port}`);
    } finally { await srv.close(); }
  });
});

test("batch72: gzip 自解压与 fetch 语义对齐，maxBytes 按解压后计", async () => {
  await withCleanEnv(async () => {
    const plain = "x".repeat(4096);
    const srv = await startHttp((_req, res) => {
      res.writeHead(200, { "content-encoding": "gzip", "content-type": "text/plain" });
      res.end(gzipSync(plain));
    });
    try {
      const res = await fetchPublic(`http://pin.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(), maxBytes: 8192,
      });
      expect(await res.text()).toBe(plain);
      expect(res.headers.get("content-encoding")).toBeNull();
      // 压缩后远小于 1024、解压后 4096：上限按解压后正文计，须拒。
      await expect(fetchPublic(`http://pin.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(), maxBytes: 1024,
      })).rejects.toThrow(/超过 1024 字节上限/);
    } finally { await srv.close(); }
  });
});

test("batch72: POST 正文与 content-length、204 无正文", async () => {
  await withCleanEnv(async () => {
    const srv = await startHttp((req, res) => {
      if (req.url === "/empty") { res.writeHead(204); res.end(); return; }
      const parts: Buffer[] = [];
      req.on("data", (c) => parts.push(c as Buffer));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          method: req.method,
          body: Buffer.concat(parts).toString(),
          contentLength: req.headers["content-length"] ?? null,
        }));
      });
    });
    try {
      const res = await fetchPublic(`http://pin.test:${srv.port}/echo`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{\"a\":1}",
      }, { allowPrivate: true, lookupFn: loopbackLookup() });
      const echoed = JSON.parse(await res.text()) as { method: string; body: string; contentLength: string };
      expect(echoed.method).toBe("POST");
      expect(echoed.body).toBe("{\"a\":1}");
      expect(echoed.contentLength).toBe("7");
      const empty = await fetchPublic(`http://pin.test:${srv.port}/empty`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(),
      });
      expect(empty.status).toBe(204);
      expect(await empty.text()).toBe("");
    } finally { await srv.close(); }
  });
});

test("batch72: 超时与调用方取消都断开连接", async () => {
  await withCleanEnv(async () => {
    let notifyHit: () => void = () => {};
    const hit = new Promise<void>((r) => { notifyHit = r; });
    const srv = await startHttp((_req, _res) => { notifyHit(); /* 永不回响应头 */ });
    try {
      await expect(fetchPublic(`http://pin.test:${srv.port}/hang`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(), timeoutMs: 300,
      })).rejects.toThrow();
      const ac = new AbortController();
      const attempt = fetchPublic(`http://pin.test:${srv.port}/hang`, { signal: ac.signal }, {
        allowPrivate: true, lookupFn: loopbackLookup(), timeoutMs: 30_000,
      });
      await hit;
      ac.abort(new Error("caller-cancel"));
      await expect(attempt).rejects.toThrow(/caller-cancel/);
    } finally { await srv.close(); }
  });
});

test("batch72: 代理 env 在场默认 fail-closed；NO_PROXY 内仍钉 IP 直连", async () => {
  await withCleanEnv(async () => {
    const srv = await startHttp((_req, res) => { res.writeHead(200); res.end("direct"); });
    try {
      process.env.http_proxy = "http://127.0.0.1:9";
      const calls: string[] = [];
      await expect(fetchPublic(`http://pin.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(calls),
      })).rejects.toThrow(/代理/);
      expect(calls).toEqual([]); // 代理判定在解析之前，不先漏一次 DNS
      process.env.NO_PROXY = "pin.test";
      const res = await fetchPublic(`http://pin.test:${srv.port}/`, {}, {
        allowPrivate: true, lookupFn: loopbackLookup(),
      });
      expect(await res.text()).toBe("direct");
      expect(res.headers.get("x-nyra-egress")).toBeNull();
    } finally { await srv.close(); }
  });
});

test("batch72: 机主显式放行代理未钉路径时响应带标记", async () => {
  await withCleanEnv(async () => {
    let proxySaw = "";
    const proxy = await startHttp((req, res) => {
      proxySaw = req.url ?? "";
      res.writeHead(200);
      res.end("via-proxy");
    });
    try {
      process.env.http_proxy = `http://127.0.0.1:${proxy.port}`;
      process.env.NYRA_ALLOW_PROXY_UNPINNED = "1";
      // 公网 IP 字面量：预检不需 DNS，请求经假代理以绝对 URI 到达。
      const res = await fetchPublic("http://8.8.8.8:8080/x", {}, {});
      expect(await res.text()).toBe("via-proxy");
      expect(proxySaw).toBe("http://8.8.8.8:8080/x");
      expect(res.headers.get("x-nyra-egress")).toBe("proxy-unpinned");
    } finally { await proxy.close(); }
  });
});

test("batch72: proxyEnvFor 判定（scheme 变量、all_proxy、NO_PROXY 形态）", () => {
  const u = (s: string) => new URL(s);
  expect(proxyEnvFor(u("http://a.test/"), {})).toBeNull();
  expect(proxyEnvFor(u("http://a.test/"), { http_proxy: "http://p:1" })).toBe("http_proxy");
  expect(proxyEnvFor(u("https://a.test/"), { http_proxy: "http://p:1" })).toBeNull();
  expect(proxyEnvFor(u("https://a.test/"), { all_proxy: "socks5://p:1" })).toBe("all_proxy");
  expect(proxyEnvFor(u("http://a.test/"), { http_proxy: "  " })).toBeNull();
  const env = { http_proxy: "http://p:1", NO_PROXY: ".example.com, internal.test:8080, [::1]:9000" };
  expect(proxyEnvFor(u("http://www.example.com/"), env)).toBeNull();
  expect(proxyEnvFor(u("http://example.com/"), env)).toBeNull();
  expect(proxyEnvFor(u("http://internal.test:8080/"), env)).toBeNull();
  expect(proxyEnvFor(u("http://internal.test:9090/"), env)).toBe("http_proxy");
  expect(proxyEnvFor(u("http://[::1]:9000/"), env)).toBeNull();
  expect(proxyEnvFor(u("http://other.test/"), { http_proxy: "http://p:1", no_proxy: "*" })).toBeNull();
});
