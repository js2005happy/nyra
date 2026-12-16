// src/netPin.ts — 第 72 批：IP pinning 传输层（DNS 重绑定 TOCTOU 根治）。
//
// 背景：net.fetchPublic 此前先 DNS 预检、再交给全局 fetch 二次解析连接，
// 两次解析之间攻击者 DNS 可把公网答案换成内网地址（重绑定）。本模块把
// “校验过的那组 IP”直接钉进连接：node:http/https 的 lookup 回调只回这组
// 地址，运行时不再自行解析主机名。Host 头与 TLS SNI/证书校验主机名仍用
// 原主机名（servername），rejectUnauthorized 恒为 true，绝不关闭。
//
// 运行时实证（Bun 1.4.4，2026-12-16 本机探针）：
// - Bun 全局 fetch 不支持 undici dispatcher / lookup 选项（传了被忽略，
//   仍自行解析），所以钉 IP 不能靠 fetch，必须走 node:http/https。
// - node:http/https 的 lookup 选项在 Bun 下生效（all:true 回全组地址、
//   多地址连接失败自动换下一个、IPv6 可用）；Host 头保留原主机名。
// - https servername 真发 SNI（Python ssl 服务端实证收到），证书按
//   servername 校验：自签证书被拒、证书主机名不符被拒。
// - node:http 不自动解压 gzip/deflate/br（fetch 会），本模块自解，
//   语义与 fetch 对齐：调用方拿到的是解压后的正文。
// - 代理 env：Bun fetch 恒认 HTTP(S)_PROXY；node:http/https 在
//   NODE_USE_ENV_PROXY 设置时也认。agent:false 可强制直连（实证），
//   本模块恒用 agent:false——连接永远直连钉住的 IP，不经代理。
//   是否允许在代理环境下改走未钉的 fetch，由 net.fetchPublic 决定
//   （默认 fail-closed，见 proxyEnvFor 与 NYRA_ALLOW_PROXY_UNPINNED）。
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createUnzip } from "node:zlib";

export interface PinnedAddress {
  address: string;
  family: number;
}

export interface PinnedRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: BodyInit | null | undefined;
  signal?: AbortSignal | undefined;
}

export interface PinnedRequestOpts {
  /** 仅供本模块单测注入自签 CA；fetchPublic 永不传，生产走系统根证书。 */
  ca?: string | Buffer | undefined;
}

// 这些头由传输层自己定，调用方传了也不认（fetch 同样把 Host 列为禁改头）。
// proxy-authorization 只对代理有意义，直连钉 IP 时绝不发给源站。
const TRANSPORT_OWNED_HEADERS = new Set([
  "host", "connection", "keep-alive", "transfer-encoding", "te", "trailer",
  "upgrade", "proxy-authorization", "proxy-connection",
]);

function buildHeaders(parsed: URL, init: PinnedRequestInit, bodyLength: number | null): Record<string, string> {
  const headers: Record<string, string> = {};
  let hasAcceptEncoding = false;
  let hasAuthorization = false;
  let hasContentLength = false;
  for (const [k, v] of Object.entries(init.headers)) {
    const lk = k.toLowerCase();
    if (TRANSPORT_OWNED_HEADERS.has(lk)) continue;
    if (lk === "accept-encoding") hasAcceptEncoding = true;
    if (lk === "authorization") hasAuthorization = true;
    if (lk === "content-length") hasContentLength = true;
    headers[k] = v;
  }
  headers["host"] = parsed.host;
  headers["connection"] = "close";
  if (!hasAcceptEncoding) headers["accept-encoding"] = "gzip, deflate, br";
  // URL 内嵌凭据：与 fetch 一致转成 Basic Authorization（调用方已给则不覆盖）。
  if (!hasAuthorization && parsed.username) {
    const user = decodeURIComponent(parsed.username);
    const pass = decodeURIComponent(parsed.password);
    headers["authorization"] = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
  }
  if (bodyLength !== null && !hasContentLength) headers["content-length"] = String(bodyLength);
  return headers;
}

async function materializeBody(body: BodyInit | null | undefined): Promise<{ bytes: Uint8Array | null; stream: Readable | null }> {
  if (body === undefined || body === null) return { bytes: null, stream: null };
  if (typeof body === "string") return { bytes: new TextEncoder().encode(body), stream: null };
  if (body instanceof Uint8Array) return { bytes: body, stream: null };
  if (body instanceof ArrayBuffer) return { bytes: new Uint8Array(body), stream: null };
  if (body instanceof ReadableStream) return { bytes: null, stream: Readable.fromWeb(body as never) };
  // URLSearchParams / Blob / FormData / DataView 等：借 Response 序列化。
  // 注意 FormData 的 multipart boundary 由 Response 生成，但 Content-Type
  // 不会自动带上（fetch 会）；调用方用 FormData 时须自带 content-type。
  const buf = await new Response(body as BodyInit).arrayBuffer();
  return { bytes: new Uint8Array(buf), stream: null };
}

function decodeBody(res: IncomingMessage): { stream: Readable; decoded: boolean } {
  const enc = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (enc === "gzip" || enc === "x-gzip") return { stream: res.pipe(createGunzip()), decoded: true };
  if (enc === "deflate") return { stream: res.pipe(createUnzip()), decoded: true };
  if (enc === "br") return { stream: res.pipe(createBrotliDecompress()), decoded: true };
  return { stream: res, decoded: false };
}

function toResponse(method: string, res: IncomingMessage): Response {
  const status = res.statusCode ?? 502;
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const item of v) headers.append(k, item);
    else headers.set(k, v);
  }
  // 无正文状态码与 HEAD：Response 构造器不许带 body，排空并断开即可。
  if (method === "HEAD" || status === 204 || status === 205 || status === 304) {
    res.resume();
    headers.delete("content-encoding");
    return new Response(null, { status, statusText: res.statusMessage ?? "", headers });
  }
  const { stream, decoded } = decodeBody(res);
  if (decoded) {
    // 正文已解压：原 content-length 是压缩尺寸，留着会误导上限预检。
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, {
    status,
    statusText: res.statusMessage ?? "",
    headers,
  });
}

/**
 * 向已校验的地址组发一次 HTTP(S) 请求（不跟重定向，重定向由调用方逐跳
 * 重新解析+校验+钉 IP）。addresses 必须是调用方校验通过的全部解析结果；
 * lookup 回调只回这组地址，连接 IP 必在其中。
 */
export async function pinnedHttpRequest(
  parsed: URL,
  addresses: PinnedAddress[],
  init: PinnedRequestInit,
  opts: PinnedRequestOpts = {},
): Promise<Response> {
  if (addresses.length === 0) throw new Error(`没有可连接的地址：${parsed.hostname}`);
  const isHttps = parsed.protocol === "https:";
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  const { bytes, stream } = await materializeBody(init.body);
  const headers = buildHeaders(parsed, init, bytes ? bytes.byteLength : null);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const lookup = (
    _host: string,
    options: { all?: boolean } | ((err: Error | null, address: string, family: number) => void),
    callback?: (err: Error | null, address: unknown, family?: number) => void,
  ): void => {
    const cb = (typeof options === "function" ? options : callback) as
      (err: Error | null, address: unknown, family?: number) => void;
    const wantAll = typeof options === "object" && options !== null && options.all === true;
    if (wantAll) cb(null, addresses.map((a) => ({ address: a.address, family: a.family })));
    else cb(null, addresses[0]!.address, addresses[0]!.family);
  };
  return await new Promise<Response>((resolve, reject) => {
    const reqFn = isHttps ? httpsRequest : httpRequest;
    const req = reqFn(
      {
        protocol: parsed.protocol,
        hostname,
        port,
        path: `${parsed.pathname || "/"}${parsed.search}`,
        method: init.method,
        headers,
        // agent:false = 不用连接池、强制直连（绕开 NODE_USE_ENV_PROXY 的
        // 代理隧道，实证见文件头）；每次请求新建连接，钉的 IP 不会被复用
        // 连接绕过。
        agent: false,
        lookup: lookup as never,
        autoSelectFamily: true,
        ...(init.signal ? { signal: init.signal } : {}),
        ...(isHttps
          ? {
              // SNI 与证书校验主机名用原主机名；IP 字面量不发 SNI（TLS 规范），
              // 证书按 IP 校验。rejectUnauthorized 恒 true，绝不关闭。
              ...(isIP(hostname) ? {} : { servername: hostname }),
              rejectUnauthorized: true,
              ...(opts.ca !== undefined ? { ca: opts.ca } : {}),
            }
          : {}),
      } as never,
      (res) => resolve(toResponse(init.method, res)),
    );
    req.on("error", (err: Error) => {
      if (init.signal?.aborted) {
        reject(init.signal.reason instanceof Error ? init.signal.reason : err);
        return;
      }
      const code = (err as NodeJS.ErrnoException).code;
      reject(new Error(`连接 ${parsed.host} 失败${code ? `（${code}）` : ""}：${err.message}`));
    });
    if (stream) {
      stream.on("error", (err: Error) => req.destroy(err));
      stream.pipe(req);
    } else {
      req.end(bytes ?? undefined);
    }
  });
}

// -- 代理 env 判定 -----------------------------------------------------------
// 钉 IP 是直连语义：代理在场时要么绕过代理直连（可能根本没直连出口、
// 或违反机主的出口策略），要么经代理由代理二次解析（钉不住）。两者都不
// 能静默选，net.fetchPublic 据此 fail-closed，机主显式放行才走未钉路径。

function proxyVarFor(parsed: URL, env: NodeJS.ProcessEnv): string | null {
  const schemeVars = parsed.protocol === "https:"
    ? ["https_proxy", "HTTPS_PROXY"]
    : ["http_proxy", "HTTP_PROXY"];
  for (const name of [...schemeVars, "all_proxy", "ALL_PROXY"]) {
    const v = env[name];
    if (v !== undefined && v.trim() !== "") return name;
  }
  return null;
}

function noProxyMatches(parsed: URL, env: NodeJS.ProcessEnv): boolean {
  const raw = env["no_proxy"] ?? env["NO_PROXY"] ?? "";
  if (!raw.trim()) return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  for (let entry of raw.split(",")) {
    entry = entry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    // 条目可带端口（host:port / .suffix:port）；IPv6 条目带端口时形如 [::1]:8080。
    let entryHost = entry;
    let entryPort: number | null = null;
    const bracket = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
    if (bracket) {
      entryHost = bracket[1]!;
      entryPort = bracket[2] ? Number(bracket[2]) : null;
    } else if ((entry.match(/:/g) ?? []).length === 1) {
      const [h, p] = entry.split(":");
      if (p && /^\d+$/.test(p)) { entryHost = h!; entryPort = Number(p); }
    }
    if (entryPort !== null && entryPort !== port) continue;
    const suffix = entryHost.replace(/^\./, "");
    if (host === suffix || host.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

/** 目标会走代理时回代理变量名（不回值，值可能带凭据）；不走回 null。 */
export function proxyEnvFor(parsed: URL, env: NodeJS.ProcessEnv = process.env): string | null {
  const name = proxyVarFor(parsed, env);
  if (!name) return null;
  if (noProxyMatches(parsed, env)) return null;
  return name;
}
