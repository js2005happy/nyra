// src/net.ts — 网络小工具，与 Python 版 nyra/net.py 同语义。
import { lookup } from "node:dns/promises";
import { pinnedHttpRequest, proxyEnvFor, type PinnedAddress } from "./netPin.ts";

export function isLoopbackHost(host: string): boolean {
  const h = (host || "").trim().toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (h.endsWith(".localhost")) return true;
  return false;
}

export function isLoopbackUrl(url: string): boolean {
  try {
    return isLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 明文 http 只允许本机主机名（与 config.plaintextHttpError 同一条线）。 */
export function assertSafeUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`URL 无效：${url}`);
  }
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    throw new Error(`明文 http:// 只允许本机地址：${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`只支持 http(s) URL：${url}`);
  }
}

// -- SSRF 拦截（审查报告第 5 项）：只拦内网/保留地址段，公网 URL 正常放行。
// 取 URL 是常用功能，全拦等于把功能砍掉；拦内网段挡住的是“用 Nyra 当跳板
// 去摸内网服务 / 云厂商元数据接口”那一类。重定向的每一跳也要过同一道检查。
// 诚实边界：这拦的是“地址本身在内网段”，拦不住内网服务自己暴露到公网；
// 本地开发可用 NYRA_ALLOW_PRIVATE_URLS=1 放行。DNS 解析后地址被换掉
// （重绑定 TOCTOU）由 fetchPublic 的 IP pinning 根治（第 72 批，见
// netPin.ts；poppy 出口第 73 批同口径钉 IP）；单独调用 assertPublicUrl
// 只做预检、不钉 IP，预检后若再用全局 fetch 连接，TOCTOU 窗口仍在——
// 取 URL 请走 fetchPublic。tools.ts 三处预检调用方（第 73 批核清）：
// http_post 预检只做审批前硬拦截，实际 POST 走 fetchPublic 重新解析+
// 钉 IP，连接不依赖预检结果；browser_navigate / browser_tabs new 预检
// 后由 CDP 浏览器进程自己解析连接，Nyra 无 lookup 钩子可钉（见 tools.ts
// 两处登记注释），靠元数据硬线+审批明示 URL，残余窗口如实登记。
const PRIVATE_IPV4_RANGES: Array<[number, number]> = [
  [0x00000000, 0x00ffffff], // 0.0.0.0/8 本网络
  [0x0a000000, 0x0affffff], // 10.0.0.0/8
  [0x64400000, 0x647fffff], // 100.64.0.0/10 CGNAT
  [0x7f000000, 0x7fffffff], // 127.0.0.0/8 回环
  [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16 链路本地（含云元数据 169.254.169.254）
  [0xac100000, 0xac1fffff], // 172.16.0.0/12
  [0xc0000000, 0xc00000ff], // 192.0.0.0/24
  [0xc0000200, 0xc00002ff], // 192.0.2.0/24 TEST-NET-1
  [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16
  [0xc6120000, 0xc613ffff], // 198.18.0.0/15 基准测试
  [0xc6336400, 0xc63364ff], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 0xcb0071ff], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 0xefffffff], // 224.0.0.0/4 组播
  [0xf0000000, 0xffffffff], // 240.0.0.0/4 保留
];

function parseIpv4(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map((p) => Number(p));
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const h = (ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  // IPv4 映射的 IPv6 地址（::ffff:10.0.0.1）：解包后按 IPv4 判断。
  // 注意 URL 解析器会把 ::ffff:10.0.0.1 规范化成 ::ffff:a00:1（十六进制两段），两种写法都要认。
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (mapped) return isPrivateOrReservedIp(mapped[1]!);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    const v4 = ((hi << 16) | lo) >>> 0;
    return PRIVATE_IPV4_RANGES.some(([loRange, hiRange]) => v4 >= loRange && v4 <= hiRange);
  }
  const v4 = parseIpv4(h);
  if (v4 !== null) {
    return PRIVATE_IPV4_RANGES.some(([lo, hi]) => v4 >= lo && v4 <= hi);
  }
  if (h === "::" || h === "::1") return true; // 未指定 / 回环
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true; // fe80::/10 链路本地
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true; // fc00::/7 唯一本地
  if (/^ff[0-9a-f]{2}:/.test(h)) return true; // ff00::/8 组播
  if (/^2001:0?db8:/.test(h)) return true; // 2001:db8::/32 文档地址
  // 第 50 批：与 egressGate 的 isPublicAddress 对齐——翻译/隧道前缀内嵌的
  // IPv4 可指向内网，一律按保留处理，不逐个解包。
  if (/^64:ff9b:/.test(h)) return true; // 64:ff9b::/96 NAT64
  if (/^2001:0{1,4}:/.test(h) || h.startsWith("2001::")) return true; // 2001::/32 Teredo（次段为 0）
  if (/^2002:/.test(h)) return true; // 2002::/16 6to4
  if (/^100:/.test(h)) return true; // 100::/64 丢弃前缀
  // IPv4 兼容形 ::a.b.c.d / ::xxxx:xxxx（非映射）：低 32 位按 IPv4 判断。
  const compat = /^::(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (compat) return isPrivateOrReservedIp(compat[1]!);
  const compatHex = /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (compatHex) {
    const v4c = ((parseInt(compatHex[1]!, 16) << 16) | parseInt(compatHex[2]!, 16)) >>> 0;
    return PRIVATE_IPV4_RANGES.some(([lo, hi]) => v4c >= lo && v4c <= hi);
  }
  return false;
}

/** 云元数据/链路本地：任何显式放行（env、allowPrivate）都不放这一档。 */
export function isMetadataHostOrIp(host: string): boolean {
  const h = (host || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "metadata.google.internal") return true;
  const v4 = parseIpv4(h);
  if (v4 !== null) return v4 >= 0xa9fe0000 && v4 <= 0xa9feffff; // 169.254.0.0/16
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true; // fe80::/10
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (mapped) return isMetadataHostOrIp(mapped[1]!);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (mappedHex) {
    const v = ((parseInt(mappedHex[1]!, 16) << 16) | parseInt(mappedHex[2]!, 16)) >>> 0;
    return v >= 0xa9fe0000 && v <= 0xa9feffff;
  }
  return false;
}

export function isPrivateOrReservedHost(host: string): boolean {
  const h = (host || "").trim().toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  if (h === "localhost" || h === "metadata.google.internal" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (parseIpv4(h) !== null) return isPrivateOrReservedIp(h);
  if (h.includes(":")) return isPrivateOrReservedIp(h); // IPv6 字面量
  return false;
}

export interface AssertPublicUrlOpts {
  /** 机主显式配置的本地/内网服务（Ollama、局域网 peer 等）：放行私网与环回，
   *  但云元数据/链路本地段永不放行。远端可控目标（重定向、发现文档）不许传 true。 */
  allowPrivate?: boolean | undefined;
  httpsOnly?: boolean | undefined;
}

/** 解析 + 主机名层校验（协议、元数据硬线、私网主机名），assertPublicUrl
 *  与 fetchPublic 的钉 IP 路径共用，保证两条路口径一致。 */
function parseAndCheckHost(url: string, opts?: AssertPublicUrlOpts): { parsed: URL; allowPrivate: boolean } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`URL 无效：${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`只支持 http(s) URL：${url}`);
  }
  if (opts?.httpsOnly && parsed.protocol !== "https:") {
    throw new Error(`只支持 https URL：${url}`);
  }
  const host = parsed.hostname;
  if (isMetadataHostOrIp(host)) {
    throw new Error(`已拦截云元数据/链路本地地址：${url}`);
  }
  const allowPrivate = opts?.allowPrivate === true || process.env["NYRA_ALLOW_PRIVATE_URLS"] === "1";
  if (!allowPrivate && isPrivateOrReservedHost(host)) {
    throw new Error(`已拦截内网/保留地址：${url}（本地开发可设 NYRA_ALLOW_PRIVATE_URLS=1 放行）`);
  }
  return { parsed, allowPrivate };
}

function checkResolvedAddresses(url: string, host: string, addrs: PinnedAddress[], allowPrivate: boolean): void {
  for (const a of addrs) {
    if (isMetadataHostOrIp(a.address)) {
      throw new Error(`已拦截云元数据/链路本地地址：${url}（${host} 解析到 ${a.address}）`);
    }
    if (!allowPrivate && isPrivateOrReservedIp(a.address)) {
      throw new Error(`已拦截内网/保留地址：${url}（${host} 解析到 ${a.address}；本地开发可设 NYRA_ALLOW_PRIVATE_URLS=1 放行）`);
    }
  }
}

/** DNS 解析接缝（测试注入假解析器）；默认 node:dns lookup 全地址。 */
export type LookupFn = (host: string) => Promise<PinnedAddress[]>;

const defaultLookup: LookupFn = async (host) => {
  const addrs = await lookup(host, { all: true, verbatim: true });
  return addrs.map((a) => ({ address: a.address, family: a.family }));
};

/** 工具取 URL 前调用：内网/保留地址段直接拦，公网放行。DNS 解析失败时放行，交给 fetch 自己报错。
 *  第 50 批：元数据/链路本地段是硬线——NYRA_ALLOW_PRIVATE_URLS 与 allowPrivate 都放不掉。
 *  注意：这只是预检、不钉 IP；真取 URL 走 fetchPublic（解析一次、钉 IP 连接）。
 *  预检结果不得当连接依据：http_post 的实际连接由 fetchPublic 重新解析+钉，
 *  浏览器导航两处钉不了、残余登记见 tools.ts 与文件头 SSRF 段。 */
export async function assertPublicUrl(url: string, opts?: AssertPublicUrlOpts): Promise<void> {
  const { parsed, allowPrivate } = parseAndCheckHost(url, opts);
  const host = parsed.hostname;
  // 域名要看解析结果：域名本身看不出内网，解析出的 IP 在内网段才拦。
  // IP 字面量不必再解析（上面已判过）。
  if (parseIpv4(host) !== null || host.includes(":")) return;
  try {
    const addrs = await defaultLookup(host);
    checkResolvedAddresses(url, host, addrs, allowPrivate);
  } catch (err) {
    if (err instanceof Error && /已拦截/.test(err.message)) throw err;
    // 解析失败（域名不存在等）不拦，交给 fetch 自己报错。
  }
}

/**
 * 第 72 批：解析与校验合一，返回校验通过的全部地址供钉 IP 连接。
 * 与 assertPublicUrl 的差别：解析失败直接抛错（没有地址就没法钉，
 * fail-closed，不回落到让 fetch 二次解析）。IP 字面量不解析、直接钉自身。
 */
async function resolveValidatedAddresses(
  url: string,
  parsed: URL,
  allowPrivate: boolean,
  lookupFn: LookupFn,
  signal: AbortSignal,
): Promise<PinnedAddress[]> {
  const host = parsed.hostname;
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (parseIpv4(bareHost) !== null) return [{ address: bareHost, family: 4 }];
  if (bareHost.includes(":")) return [{ address: bareHost, family: 6 }];
  let addrs: PinnedAddress[];
  try {
    addrs = await Promise.race([
      lookupFn(host),
      new Promise<never>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason instanceof Error ? signal.reason : new Error("已取消"));
        else signal.addEventListener("abort", () =>
          reject(signal.reason instanceof Error ? signal.reason : new Error("已取消")), { once: true });
      }),
    ]);
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error(`无法解析主机 ${host}：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!addrs || addrs.length === 0) throw new Error(`无法解析主机 ${host}：没有解析结果`);
  checkResolvedAddresses(url, host, addrs, allowPrivate);
  return addrs;
}

/** 流式读响应体并封顶：超限取消流并抛错，不把整包先进内存再查。 */
export async function readBodyCappedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new Error(`响应体超过 ${maxBytes} 字节上限`);
  }
  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`响应体超过 ${maxBytes} 字节上限`);
    return buf;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error(`响应体超过 ${maxBytes} 字节上限`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

export interface FetchPublicOpts extends AssertPublicUrlOpts {
  timeoutMs?: number | undefined;
  /** 给了就流式封顶读完正文并重组 Response 返回（正文超时同罩）。 */
  maxBytes?: number | undefined;
  maxRedirects?: number | undefined;
  /** 测试接缝：注入后走注入的 fetch（不钉 IP，注入方自担）；生产不传。 */
  fetchFn?: typeof fetch | undefined;
  /** 测试接缝：注入假 DNS 解析器验证钉 IP；生产不传，走系统解析。 */
  lookupFn?: LookupFn | undefined;
}

const SENSITIVE_HEADER_RE = /^(authorization|cookie|proxy-authorization)$|token|api[-_]?key|secret/i;

/** 代理 env 在场时的 fail-closed 报错（fetchPublic 与 poppy 共用同一文案）：
 *  两条出路都写明——显式放行未钉代理路径，或配 NO_PROXY 走钉 IP 直连。 */
export function proxyUnpinnedBlockedMessage(url: string, proxyVar: string): string {
  return `已拦截：环境设了代理（${proxyVar}）且目标不在 NO_PROXY 里，钉 IP 直连与经代理二次解析不可兼得；` +
    `确认要经代理未钉 IP 取 ${url}，请设 NYRA_ALLOW_PROXY_UNPINNED=1（DNS 重绑定窗口保留），` +
    `或把目标主机加进 NO_PROXY 走钉 IP 直连`;
}

/**
 * 第 50 批统一出口：起跳与重定向每一跳复检（远端给的 Location 不享受
 * allowPrivate——放行只给机主点名的起跳地址）；手动重定向；跨 origin
 * 剥敏感头；带 body 的 307/308 跨 origin 直接拒绝（审批/配置只认起跳
 * 目标，不许远端把 body 转投别处）；超时罩到正文读完（maxBytes 时）或
 * 响应头（未给 maxBytes 时信号仍挂在 body 上，调用方随即读正文同样受罩）。
 *
 * 第 72 批 IP pinning：每一跳只解析一次，校验通过的那组 IP 直接钉进
 * 连接（netPin.pinnedHttpRequest，Host/SNI/证书校验主机名保留原主机名），
 * DNS 重绑定 TOCTOU 关闭。例外两条，都不静默：
 * - 注入 fetchFn（测试接缝）：走注入的 fetch、不钉 IP，注入方自担。
 * - 代理 env 在场且目标不在 NO_PROXY 里：钉 IP 是直连语义，经代理由
 *   代理二次解析、钉不住；绕过代理直连又可能违反机主出口策略。默认
 *   fail-closed 报错；机主设 NYRA_ALLOW_PROXY_UNPINNED=1 才走全局 fetch
 *   经代理（仍做 DNS 预检与逐跳复检，TOCTOU 窗口保留），且响应带
 *   x-nyra-egress: proxy-unpinned 标记。
 */
export async function fetchPublic(url: string, init: RequestInit = {}, opts: FetchPublicOpts = {}): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 5;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let current = url;
  let method = (init.method ?? "GET").toUpperCase();
  let body: RequestInit["body"] = init.body;
  const headers: Record<string, string> = {};
  const rawHeaders = init.headers;
  if (rawHeaders) {
    if (rawHeaders instanceof Headers) rawHeaders.forEach((v, k) => { headers[k] = v; });
    else if (Array.isArray(rawHeaders)) for (const [k, v] of rawHeaders) headers[k] = v;
    else Object.assign(headers, rawHeaders);
  }
  for (let hop = 0; hop <= maxRedirects; hop++) {
    // 起跳可享机主显式放行；重定向目标是远端给的，一律按公网口径复检。
    const hopOpts: AssertPublicUrlOpts = hop === 0 ? opts : { httpsOnly: opts.httpsOnly };
    const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
    if (init.signal) signals.push(init.signal);
    const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);
    let res: Response;
    if (opts.fetchFn) {
      await assertPublicUrl(current, hopOpts);
      res = await opts.fetchFn(current, { ...init, method, body: body ?? null, headers, redirect: "manual", signal });
    } else {
      // 主机名层校验先行（协议/元数据/私网口径与 assertPublicUrl 一致）；
      // 代理判定在 DNS 解析之前——代理环境下本地 DNS 可能根本解析不了
      // 外部域名，先解析只会报一个误导性的解析失败。
      const { parsed, allowPrivate } = parseAndCheckHost(current, hopOpts);
      const proxyVar = proxyEnvFor(parsed);
      if (proxyVar && process.env["NYRA_ALLOW_PROXY_UNPINNED"] !== "1") {
        throw new Error(proxyUnpinnedBlockedMessage(current, proxyVar));
      }
      if (proxyVar) {
        // 机主显式放行的未钉路径：仍做 DNS 预检（解析失败放行、交给
        // 代理），响应打标记，不静默。
        await assertPublicUrl(current, hopOpts);
        const proxied = await fetch(current, { ...init, method, body: body ?? null, headers, redirect: "manual", signal });
        const marked = new Headers(proxied.headers);
        marked.set("x-nyra-egress", "proxy-unpinned");
        const nullBody = proxied.status === 204 || proxied.status === 205 || proxied.status === 304;
        res = new Response(nullBody ? null : proxied.body,
          { status: proxied.status, statusText: proxied.statusText, headers: marked });
      } else {
        // 解析一次、校验、钉 IP 连接；解析失败 fail-closed，不二次解析。
        const addresses = await resolveValidatedAddresses(
          current, parsed, allowPrivate, opts.lookupFn ?? defaultLookup, signal);
        res = await pinnedHttpRequest(parsed, addresses, { method, headers, body: body ?? null, signal });
      }
    }
    const loc = res.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
      if (hop === maxRedirects) throw new Error(`重定向次数过多（超过 ${maxRedirects} 次）`);
      const next = new URL(loc, current);
      const crossOrigin = next.origin !== new URL(current).origin;
      if ((res.status === 307 || res.status === 308) && body !== undefined && body !== null && crossOrigin) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        throw new Error(`已拦截跨站重定向转投请求体：${current} → ${next.toString()}`);
      }
      try { await res.body?.cancel(); } catch { /* ignore */ }
      if (crossOrigin) {
        for (const k of Object.keys(headers)) if (SENSITIVE_HEADER_RE.test(k)) delete headers[k];
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        for (const k of Object.keys(headers)) if (/^content-(type|length)$/i.test(k)) delete headers[k];
      }
      current = next.toString();
      continue;
    }
    if (opts.maxBytes !== undefined) {
      const bytes = await readBodyCappedBytes(res, opts.maxBytes);
      return new Response(bytes.byteLength ? (bytes as BodyInit) : null, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    return res;
  }
  throw new Error(`重定向次数过多（超过 ${maxRedirects} 次）`);
}

