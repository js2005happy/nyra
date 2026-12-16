// src/browserEgressProxy.ts — 第 84 批：浏览器出口代理（opt-in，默认关）。
//
// 背景：83 批自启浏览器已加元数据专名 MAP ~NOTFOUND + --no-pings，
// 但 IP 字面量重定向/子资源、私网/环回重绑定仍是残余——预检之后由
// 浏览器进程自己解析+连接，Nyra 无 lookup 钩子钉 IP。根治面是浏览器
// 层出口代理：浏览器全部请求（导航、重定向、子资源）先到本机回环
// 代理，代理逐请求按 fetchPublic 同口径校验目标（元数据硬线永不
// 放行、私网/环回默认拒、解析结果逐个验、只连校验过的 IP 不连
// 主机名），重绑定与字面量跳私网都在代理这一跳被拦。
//
// 为什么不默认强制（84 批评估结论，登记在此与 browserUse.ts 头）：
// ①生命周期对不上：Nyra 自启的浏览器是 detached 的，跨 Nyra 进程
//   存活（CLI 一次性进程启动、之后另开进程导航/stop）；进程内代理
//   随启动它的 Nyra 进程退出而死，默认强制会让 CLI 启动的浏览器
//   在命令退出后全网 fail-closed 瘫痪。真守护进程形态须给入口加
//   代理子命令 + pid/端口登记 + 监督重启，超出本批文件范围
//   （只许动 browserUse.ts + 新文件），另批做。
// ②机主审批放行的私网/本地站是合法场景（导航预检 allowPrivate
//   靠审批明示完整 URL）：全量公网策略会把 localhost 开发站、
//   局域网设备页全拦掉；代理层分不清“审批过的顶层导航”与“页面
//   子资源跳私网”，动态放行名单须审批链路（tools.ts）配合登记
//   精确 host:port + 过期，同样超出本批范围。本批口径：私网只认
//   NYRA_ALLOW_PRIVATE_URLS=1（与 fetchPublic 同一开关，机主显式
//   全局放行，元数据硬线仍不放）。
// ③连上用户自己开的浏览器无法 retroﬁt 启动参数；默认强制时要么
//   静默绕过（假安全）、要么拒绝连接（破坏既有用法）。opt-in 时
//   选 fail-closed 拒绝并明说（browserUse.ts），默认关时不影响。
// ④机主环境已有上游代理（公司出口等）时，本地代理直连拨号会绕过
//   出口策略：本代理逐请求查代理 env（netPin.proxyEnvFor，含
//   NO_PROXY），在场则链式 CONNECT 到“已校验的 IP 字面量”（上游
//   不再二次解析主机名，钉 IP 不丢，NYRA_ALLOW_PROXY_UNPINNED 的
//   fail-closed 默认不改）；上游是 https/socks 等不支持形态时
//   fail-closed 拒请求，不静默直连。
//
// 第 85 批推进（84 批另批项评估落地）：
// ①上游链式扩到 https（TLS 到上游代理后在隧道内 CONNECT，证书
//   按上游主机名/IP 校验、rejectUnauthorized 不关）与
//   socks5/socks5h（RFC 1928 CONNECT 只写已校验 IP 字面量
//   ATYP=1/4，永不写域名 ATYP=3，上游无二次解析机会；带凭据时
//   只提供 RFC 1929 用户名/密码方法，不降级无鉴权）。其余形态
//   （socks4 等）仍 502 fail-closed，不静默直连。上游凭据只进
//   握手字节，不进错误文案/日志（错误只带状态码/REP 码）。
// ②本机借道鉴权：代理核心加可选 authToken（Proxy-Authorization
//   Bearer 或 Basic nyra:<token>，常量时间比对，无/错 token 一律
//   407），但**不接线到自启浏览器**——Chromium 不使用
//   --proxy-server 里内嵌的凭据（内嵌 user:pass 甚至让代理设置
//   整体不可用），407 挑战只会弹 headed 登录框、headless 直接
//   失败，MV3 扩展代答又撞品牌 Chrome 忽略 --load-extension。
//   唯一可行的注入面是 CDP Fetch.handleAuthRequests 逐目标代答，
//   那要改 cdpBrowser/tools 且 CDP 连接一断鉴权即停，超出本批
//   文件范围，另批评估；在此之前 browserUse 不设 token，假装
//   设了只会让浏览器全网 407。残余同 84 批：端口随机、只绑回环。
// ③守护进程形态本批不落地：编译二进制入口是 entry.ts→cli.ts，
//   detached 守护进程须在入口加代理子命令分发（本批禁碰
//   cli.ts、entry.ts 不在可改清单）；spawn process.execPath +
//   独立 .ts 守护文件在编译二进制里文件不存在、二进制会把路径
//   当 CLI 参数解析。且守护进程须配套记录文件（pid/端口/token）
//   + stop 时防 pid 复用误杀 + 浏览器已死时孤儿回收，半套落地
//   比进程内代理+重连自愈更危险。登记待入口子命令批次。
// ⑤QUIC（UDP）与 WebRTC（UDP）不走 HTTP 代理：开启代理时启动参数
//   带 --disable-quic 与 WebRTC 禁非代理 UDP（见
//   browserEgressProxyArgs），代价是 HTTP/3 回落 TCP、WebRTC 通话
//   类站点可能不可用——这是机主 opt-in 时接受的取舍，不默认强加。
//
// 第 86 批评估：CDP Fetch.authRequired 代答本机 token——真机
// Chromium 实测后结论仍是不接线（登记理由，不假装已鉴权）：
// 已验成立的部分：挑战字段可精确区分自家代理（source=Proxy、
// origin=http://127.0.0.1:<代理端口>、scheme=basic、
// realm=nyra-browser-egress，分类器 isBrowserEgressProxyAuthChallenge
// 已落地供未来批次复用）；代答 nyra:<token> 后源站收不到
// Proxy-Authorization（本代理转发时剥头）、页面 JS 读不到 token；
// 源站 401 是 source=Server，回 Default 不代答；凭据缓存后新标签
// 与代答连接断开后仍可预先带凭据。不接线的理由：
// ①Fetch.enable 做不到只处理鉴权：patterns=[] 被 Chromium 直接
//   拒绝（Can't specify empty patterns with handleAuth set），
//   省略或 * 都会暂停每一个请求，代答者必须逐个 continueRequest，
//   成为全部浏览的必经之路（慢/挂即全站卡住）；先代答一次再
//   Fetch.disable 靠缓存的变通也不稳——向代理自身源站发预热请求
//   实测不触发 authRequired（无从预热），靠真实导航预热则新标签
//   在缓存建立前抢跑导航先吃 407 失败（实测新标签首航 body 空）。
// ②覆盖不全：浏览器内部请求（组件更新/变体/时间同步等）不挂在
//   任何 target 上，实测在代答就绪前就以无凭据 CONNECT/GET 撞
//   407 并重试，开启鉴权会让它们持续失败；worker/service worker
//   须逐 target attach+enable，缓存建立前的请求同样 407 失败。
// ③跨进程对不上：浏览器 detached 跨 Nyra 进程存活，代理与 token
//   只在创建进程内存里；旧进程代理还活着时新进程不知道 token
//   （探针无 token 只拿到 407 不是 403，自愈探针口径也要改），
//   要么把 token 落进启动记录文件（新增落盘秘密，须机主拍板），
//   要么靠浏览器凭据缓存硬撑（浏览器自重启后缓存没了就全网 407
//   直到 stop 重启）。正规接线还须 cdpBrowser.ts 加事件泵/
//   sessionId 支持、tools.ts 处理新标签竞态，均超出本批文件范围；
//   在 browserUse.ts 里另起一条裸 WebSocket 代答连接是复制协议层
//   且与工具连接生命周期脱节。
// ④收益窄：CDP 调试端口本身就是无鉴权的回环口，能摸到回环端口
//   的本机进程扫到 CDP 口即可 attach（比借道代理强得多）；token
//   只防得住被限制到只能连代理端口的进程。综合①–④，本批只落
//   分类器与登记，browserUse 仍不设 token，默认关口径不变；
//   待守护进程形态（代理+token 有归属进程）或 cdpBrowser 事件泵
//   批次再评估接线。
//
// 残余（opt-in 开启后仍在）：①代理只绑 127.0.0.1、自启浏览器
//   路径无鉴权（Chrome --proxy-server 不支持内嵌凭据，85 批评估
//   见上），本机其他进程可借用它出公网（它们本就能直连；但沙箱
//   进程若探到端口可借道，allowPrivate 开时更甚）——端口随机、
//   默认关，登记不假装解决；②浏览器扩展
//   可用 proxy API 覆盖启动参数的代理设置；③CONNECT 只看目标
//   host:port，隧道内 TLS 内容不检（也不该检）；④HTTP 明文转发
//   保留 Cookie/Authorization（这是机主自己的浏览器，与沙箱出口
//   egressGate 剥头口径不同，勿混）；⑤代理进程死了浏览器即
//   fail-closed 断网，browserUse 在重连时按启动记录的端口自愈
//   重启代理（见 browserUse.ts），但浏览器运行中途代理死掉的那段
//   窗口请求会失败（不会绕过）。
//
// 依赖：只用内部叶模块 net.ts（分类口径单一来源）/ netPin.ts
// （proxyEnvFor）/ resourceLimits.ts（连接闸上限），无第三方依赖，
// 无循环 import（browserUse -> 本模块 -> 叶模块）。
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as netConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect, checkServerIdentity } from "node:tls";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isMetadataHostOrIp, isPrivateOrReservedHost, isPrivateOrReservedIp } from "./net.ts";
import { proxyEnvFor } from "./netPin.ts";
import { limitFromEnv } from "./resourceLimits.ts";

/** 机主 opt-in 开关：NYRA_BROWSER_EGRESS_PROXY=1 才给自启浏览器挂代理。 */
export function browserEgressProxyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["NYRA_BROWSER_EGRESS_PROXY"] === "1";
}

/** 开启代理时追加的浏览器启动参数（纯函数，供守卫测试钉口径）。
 * --proxy-bypass-list=<-loopback> 是关键一条：Chromium 默认把环回
 * 地址排除在代理之外，不写它，127.0.0.1 字面量重定向直接绕过代理。
 * --disable-quic / WebRTC 禁非代理 UDP：堵 UDP 旁路（取舍见文件头）。 */
export function browserEgressProxyArgs(proxyUrl: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    throw new Error(`浏览器出口代理地址无效：${proxyUrl}`);
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) {
    throw new Error(`浏览器出口代理只认本机回环 http 地址：${proxyUrl}`);
  }
  return [
    `--proxy-server=${proxyUrl}`,
    "--proxy-bypass-list=<-loopback>",
    "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
}

export interface BrowserEgressAddress {
  address: string;
  family: number;
}

export interface BrowserEgressProxyOptions {
  /** 放行私网/环回（元数据硬线仍不放）；不填读 NYRA_ALLOW_PRIVATE_URLS。 */
  allowPrivate?: boolean | undefined;
  /** DNS 解析接缝（测试注入）；默认系统解析全地址。 */
  resolve?: ((host: string) => Promise<BrowserEgressAddress[]>) | undefined;
  /** 建连接缝（测试注入）；默认 net.connect 到已校验 IP。 */
  dial?: ((ip: string, port: number) => Promise<Socket>) | undefined;
  /** 代理 env 来源（测试注入）；默认 process.env。 */
  env?: NodeJS.ProcessEnv | undefined;
  /** 第 85 批：本机鉴权 token（可选）。设了则 CONNECT/HTTP/upgrade
   *  一律先验 Proxy-Authorization（Bearer <token> 或 Basic
   *  nyra:<token>），无/错回 407。注意：自启浏览器路径不设它——
   *  Chromium 无法经 --proxy-server 注入凭据（见文件头 85 批②），
   *  本选项供未来 CDP 代答鉴权/守护进程控制面使用。 */
  authToken?: string | undefined;
  /** https 上游的 TLS 包装接缝（测试注入）；默认真 TLS 校验上游证书。 */
  tlsDial?: ((socket: Socket, servername: string) => Promise<Socket>) | undefined;
}

/** 生成代理本机鉴权 token（32 字节随机，base64url）。 */
export function generateBrowserEgressProxyToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 本机鉴权 407 的 realm（单一来源：407 应答与挑战分类共用）。 */
export const BROWSER_EGRESS_PROXY_AUTH_REALM = "nyra-browser-egress";

/**
 * 第 86 批：CDP Fetch.authRequired 的 authChallenge 是不是自家
 * 出口代理发的 407（未来代答接线时的唯一放行判据，本批未接线，
 * 理由见文件头）。四字段全等才算：source=Proxy（源站 401 是
 * Server，永不代答）、origin 恰为 http://127.0.0.1:<本代理端口>
 * （别的代理/上游代理的挑战不代答，上游 407 由本代理在链式
 * 握手里自己处理、浏览器根本看不到）、scheme=basic（大小写不
 * 敏感，Chromium 实测发小写）、realm 恰为本代理 realm。判据不
 * 涉及 token 本身，分类过程不产生可泄漏的秘密。
 */
export function isBrowserEgressProxyAuthChallenge(challenge: unknown, proxyPort: number): boolean {
  if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) return false;
  if (typeof challenge !== "object" || challenge === null) return false;
  const c = challenge as Record<string, unknown>;
  return c["source"] === "Proxy"
    && c["origin"] === `http://127.0.0.1:${proxyPort}`
    && typeof c["scheme"] === "string"
    && (c["scheme"] as string).toLowerCase() === "basic"
    && c["realm"] === BROWSER_EGRESS_PROXY_AUTH_REALM;
}

type TargetVerdict =
  | {
      ok: true;
      addresses: BrowserEgressAddress[];
      upstream: URL | null;
      upstreamAuth: { username: string; password: string } | null;
    }
  | { ok: false; status: number; reason: string };

const PROXY_MARKER_HEADER = "x-nyra-egress-proxy";
const DIAL_TIMEOUT_MS = 10_000;
const UPSTREAM_HEAD_CAP = 16 * 1024;

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

/** CONNECT 权威形 host:port / [ipv6]:port 解析；不合规回 null。 */
export function parseConnectAuthority(target: string): { host: string; port: number } | null {
  const bracket = /^\[([^\]]+)\]:(\d{1,5})$/.exec(target);
  if (bracket) {
    const port = Number(bracket[2]);
    return port >= 1 && port <= 65535 ? { host: bracket[1]!, port } : null;
  }
  const m = /^([^:\s]+):(\d{1,5})$/.exec(target);
  if (!m) return null;
  const port = Number(m[2]);
  return port >= 1 && port <= 65535 ? { host: m[1]!, port } : null;
}

/**
 * 第 85 批：SOCKS5 CONNECT 的目标编码（ATYP + 地址 + 端口）。
 * 只接受 IP 字面量（ATYP=1 IPv4 / ATYP=4 IPv6），永不编码域名
 * （ATYP=3 会让上游二次解析、钉 IP 失效）；不合规回 null。
 */
export function encodeSocksTarget(ip: string, port: number): Buffer | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const family = isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    return Buffer.from([1, ...parts, (port >> 8) & 0xff, port & 0xff]);
  }
  if (family !== 6 || ip.includes("%")) return null;
  // IPv6 文本 → 16 字节：处理 :: 压缩与末尾内嵌 IPv4（::ffff:1.2.3.4）。
  let rest = ip.toLowerCase();
  const embedded: number[] = [];
  const lastColon = rest.lastIndexOf(":");
  const tail = lastColon >= 0 ? rest.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    const parts = tail.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    embedded.push((parts[0]! << 8) | parts[1]!, (parts[2]! << 8) | parts[3]!);
    rest = rest.slice(0, lastColon + 1);
    if (rest.endsWith("::")) rest = rest.slice(0, -1);
    else if (rest.endsWith(":")) rest = rest.slice(0, -1);
  }
  const halves = rest.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (s: string): number[] | null => {
    if (s === "") return [];
    const groups: number[] = [];
    for (const g of s.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      groups.push(parseInt(g, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0]!);
  const tailGroups = halves.length === 2 ? parseGroups(halves[1]!) : [];
  if (head === null || tailGroups === null) return null;
  const total = head.length + tailGroups.length + embedded.length;
  let groups: number[];
  if (halves.length === 2) {
    if (total > 8) return null;
    groups = [...head, ...new Array<number>(8 - total).fill(0), ...tailGroups, ...embedded];
  } else {
    if (total !== 8) return null;
    groups = [...head, ...embedded];
  }
  const bytes: number[] = [4];
  for (const g of groups) bytes.push((g >> 8) & 0xff, g & 0xff);
  bytes.push((port >> 8) & 0xff, port & 0xff);
  return Buffer.from(bytes);
}

/** 握手期缓冲读：单 data 监听收全部字节，按需切 exact/到分隔符，
 *  多余字节（隧道数据同包到达）在 finish 时 unshift 回 socket。 */
class HandshakeReader {
  private buf = Buffer.alloc(0);
  private failure: Error | null = null;
  private waiters: (() => void)[] = [];

  constructor(private readonly socket: Socket) {
    socket.on("data", this.onData);
    socket.once("error", this.onError);
    socket.once("close", this.onClose);
  }

  private onData = (chunk: Buffer): void => {
    this.buf = Buffer.concat([this.buf, chunk]);
    this.wake();
  };

  private onError = (): void => {
    this.failure = new Error("上游代理连接中断");
    this.wake();
  };

  private onClose = (): void => {
    if (!this.failure) this.failure = new Error("上游代理连接已关闭");
    this.wake();
  };

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  private async waitFor(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (this.failure) throw this.failure;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`上游代理${what}超时`);
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== onWake);
          resolvePromise();
        }, remaining);
        const onWake = (): void => {
          clearTimeout(timer);
          resolvePromise();
        };
        this.waiters.push(onWake);
      });
    }
  }

  async readExact(n: number, timeoutMs: number, what: string): Promise<Buffer> {
    await this.waitFor(() => this.buf.length >= n, timeoutMs, what);
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return Buffer.from(out);
  }

  async readHead(cap: number, timeoutMs: number, what: string): Promise<Buffer> {
    await this.waitFor(
      () => this.buf.indexOf("\r\n\r\n") !== -1 || this.buf.length > cap,
      timeoutMs,
      what,
    );
    const end = this.buf.indexOf("\r\n\r\n");
    if (end === -1) throw new Error(`上游代理${what}响应过大`);
    const head = this.buf.subarray(0, end);
    this.buf = this.buf.subarray(end + 4);
    return Buffer.from(head);
  }

  /** 摘监听并把多余字节还给 socket（隧道数据不丢）。 */
  finish(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
    if (this.buf.length > 0) this.socket.unshift(this.buf);
    this.buf = Buffer.alloc(0);
  }
}

/** https 上游默认 TLS 包装：证书按上游主机名（IP 则按 IP SAN）校验，
 *  rejectUnauthorized 不关；错误只带错误码，不带凭据/上游 URL。 */
function wrapUpstreamTls(socket: Socket, servername: string): Promise<Socket> {
  return new Promise<Socket>((resolvePromise, reject) => {
    // 底层 socket 的 error 由 TLS 层转报；留一个空监听防握手失败
    // 时底层 write-after-end 之类错误无人接而抛到进程层。
    socket.on("error", () => {});
    const tlsSocket = tlsConnect({
      socket,
      servername: isIP(servername) !== 0 ? undefined : servername,
      ALPNProtocols: ["http/1.1"],
      checkServerIdentity: (_host, cert) => checkServerIdentity(servername, cert),
    });
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error("上游 https 代理 TLS 握手超时"));
    }, DIAL_TIMEOUT_MS);
    tlsSocket.once("secureConnect", () => {
      clearTimeout(timer);
      resolvePromise(tlsSocket as unknown as Socket);
    });
    tlsSocket.once("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      tlsSocket.destroy();
      reject(new Error(`上游 https 代理 TLS 握手失败${err.code ? `（${err.code}）` : ""}`));
    });
    tlsSocket.once("close", () => {
      clearTimeout(timer);
      reject(new Error("上游 https 代理 TLS 握手失败（连接已关闭）"));
    });
  });
}

/** token 常量时间比对（先哈希等长，避免长度侧信道）。 */
function tokenEquals(candidate: string, expected: string): boolean {
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export class BrowserEgressProxy {
  private server: Server | null = null;
  private boundPort = 0;
  private refused = 0;
  private readonly allowPrivate: boolean;
  private readonly resolve: (host: string) => Promise<BrowserEgressAddress[]>;
  private readonly dial: (ip: string, port: number) => Promise<Socket>;
  private readonly env: NodeJS.ProcessEnv;
  private readonly authToken: string | null;
  private readonly tlsDial: (socket: Socket, servername: string) => Promise<Socket>;
  private readonly connLimit: number;
  private readonly idleMs: number;
  private activeConnections = 0;
  private readonly liveSockets = new Set<Socket>();
  private readonly idleArmed = new WeakSet<Socket>();

  constructor(opts: BrowserEgressProxyOptions = {}) {
    this.env = opts.env ?? process.env;
    this.authToken = opts.authToken ? opts.authToken : null;
    this.tlsDial = opts.tlsDial ?? wrapUpstreamTls;
    this.allowPrivate = opts.allowPrivate ?? this.env["NYRA_ALLOW_PRIVATE_URLS"] === "1";
    this.connLimit = limitFromEnv("BROWSER_EGRESS_CONNECTIONS", 128, 1, 10000);
    this.idleMs = limitFromEnv("BROWSER_EGRESS_IDLE_MS", 300000, 1000, 86400000);
    this.resolve = opts.resolve ?? (async (host) => {
      const addrs = await lookup(host, { all: true, verbatim: true });
      return addrs.map((a) => ({ address: a.address, family: a.family }));
    });
    this.dial = opts.dial ?? ((ip, port) => new Promise<Socket>((resolvePromise, reject) => {
      const socket = netConnect({ host: ip, port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`连接 ${ip}:${port} 超时`));
      }, DIAL_TIMEOUT_MS);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolvePromise(socket);
      });
      socket.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    }));
  }

  get port(): number {
    return this.boundPort;
  }

  get url(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  get refusals(): number {
    return this.refused;
  }

  /** 只绑 127.0.0.1；port 不给随机。自愈重启时传启动记录里的端口。 */
  async listen(port = 0): Promise<string> {
    if (this.server) throw new Error("浏览器出口代理已在监听");
    const server = createServer((req, res) => { void this.handleHttp(req, res); });
    server.on("connect", (req, socket, head) => { void this.handleConnect(req, socket as Socket, head); });
    server.on("upgrade", (req, socket, head) => { void this.handleUpgrade(req, socket as Socket, head); });
    await new Promise<void>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolvePromise());
    });
    this.server = server;
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("浏览器出口代理起不来：拿不到监听端口");
    this.boundPort = addr.port;
    return this.url;
  }

  async close(): Promise<void> {
    for (const socket of [...this.liveSockets]) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this.liveSockets.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise<void>((resolvePromise) => { server.close(() => resolvePromise()); });
  }

  private acquireConnection(): (() => void) | null {
    if (this.activeConnections >= this.connLimit) return null;
    this.activeConnections += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeConnections = Math.max(0, this.activeConnections - 1);
    };
  }

  private armIdle(client: Socket, upstream?: Socket): void {
    const kill = (): void => {
      try { client.destroy(); } catch { /* ignore */ }
      try { upstream?.destroy(); } catch { /* ignore */ }
    };
    if (!this.idleArmed.has(client)) {
      this.idleArmed.add(client);
      client.setTimeout(this.idleMs, kill);
    }
    if (upstream && !this.idleArmed.has(upstream)) {
      this.idleArmed.add(upstream);
      upstream.setTimeout(this.idleMs, kill);
    }
  }

  private track(socket: Socket): void {
    this.liveSockets.add(socket);
    socket.on("close", () => this.liveSockets.delete(socket));
    // 校验/拨号期客户端 RST 等错误不能无人接而抛到进程层；
    // pipeBoth 另有成对销毁处理，这里只兜底。
    socket.on("error", () => {});
  }

  /**
   * 逐请求目标校验（fetchPublic 同口径）：元数据硬线永不放行；
   * 私网主机名/字面量默认拒；主机名解析全地址逐个验（有一个私网/
   * 元数据就整拒，防混合答案重绑定）；解析失败 fail-closed。
   * 上游代理 env 在场时回上游 URL（链式 CONNECT 到已校验 IP）；
   * 上游形态不支持时 fail-closed，不静默直连。
   */
  private async validateTarget(rawHost: string, port: number, scheme: "http:" | "https:"): Promise<TargetVerdict> {
    const host = normalizeHost(rawHost);
    if (!host || /[\s\x00-\x1f\x7f]/.test(host)) {
      return { ok: false, status: 400, reason: "目标主机不合规" };
    }
    if (isMetadataHostOrIp(host)) {
      this.refused += 1;
      return { ok: false, status: 403, reason: "已拦截云元数据/链路本地地址" };
    }
    const literal = isIP(host) !== 0;
    if (!literal && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host)) {
      return { ok: false, status: 400, reason: "目标主机不合规" };
    }
    if (!this.allowPrivate && isPrivateOrReservedHost(host)) {
      this.refused += 1;
      return { ok: false, status: 403, reason: "已拦截内网/保留地址" };
    }
    let addresses: BrowserEgressAddress[];
    if (literal) {
      addresses = [{ address: host, family: isIP(host) }];
    } else {
      try {
        addresses = await this.resolve(host);
      } catch {
        return { ok: false, status: 502, reason: `无法解析主机 ${host}` };
      }
      if (!addresses || addresses.length === 0) {
        return { ok: false, status: 502, reason: `无法解析主机 ${host}` };
      }
      for (const a of addresses) {
        if (isMetadataHostOrIp(a.address)) {
          this.refused += 1;
          return { ok: false, status: 403, reason: "已拦截云元数据/链路本地地址" };
        }
        if (!this.allowPrivate && isPrivateOrReservedIp(a.address)) {
          this.refused += 1;
          return { ok: false, status: 403, reason: "已拦截内网/保留地址" };
        }
      }
    }
    // 上游代理判定在校验之后：目标先过硬线，才谈怎么出门。
    const hostForUrl = host.includes(":") ? `[${host}]` : host;
    const proxyVar = proxyEnvFor(new URL(`${scheme}//${hostForUrl}:${port}/`), this.env);
    let upstream: URL | null = null;
    let upstreamAuth: { username: string; password: string } | null = null;
    if (proxyVar) {
      const raw = this.env[proxyVar] ?? "";
      try {
        upstream = new URL(raw.includes("://") ? raw : `http://${raw}`);
      } catch {
        return { ok: false, status: 502, reason: `上游代理配置（${proxyVar}）无法解析，已 fail-closed 拒绝直连` };
      }
      // 第 85 批：http/https CONNECT 与 socks5/socks5h 链式（都只
      // 连已校验 IP 字面量）；其余形态（socks4 等）fail-closed。
      const supported = ["http:", "https:", "socks5:", "socks5h:"].includes(upstream.protocol);
      if (!supported || !upstream.hostname) {
        return { ok: false, status: 502, reason: `上游代理（${proxyVar}）不是 http/https/socks5 形态，浏览器出口代理不支持链式转发，已 fail-closed 拒绝直连` };
      }
      if (isMetadataHostOrIp(normalizeHost(upstream.hostname))) {
        this.refused += 1;
        return { ok: false, status: 403, reason: "上游代理指向云元数据/链路本地地址，已拦截" };
      }
      if (upstream.username || upstream.password) {
        try {
          upstreamAuth = {
            username: decodeURIComponent(upstream.username),
            password: decodeURIComponent(upstream.password),
          };
        } catch {
          return { ok: false, status: 502, reason: `上游代理配置（${proxyVar}）凭据编码不合规，已 fail-closed 拒绝直连` };
        }
        // 凭据只验形、不回显：无用户名只有密码语义不明；SOCKS5
        // RFC 1929 用户名/密码各 1–255 字节，超限 fail-closed。
        const isSocks = upstream.protocol.startsWith("socks5");
        if (!upstreamAuth.username
          || (isSocks && (Buffer.byteLength(upstreamAuth.username) > 255
            || Buffer.byteLength(upstreamAuth.password) > 255))) {
          return { ok: false, status: 502, reason: `上游代理配置（${proxyVar}）凭据不合规，已 fail-closed 拒绝直连` };
        }
      }
    }
    return { ok: true, addresses, upstream, upstreamAuth };
  }

  /** 连到已校验地址组（逐个试）；有上游代理时链式到 IP 字面量。 */
  private async dialValidated(verdict: Extract<TargetVerdict, { ok: true }>, port: number): Promise<Socket> {
    let lastErr: Error | null = null;
    for (const a of verdict.addresses) {
      try {
        if (!verdict.upstream) return await this.dial(a.address, port);
        return await this.dialViaUpstream(verdict, a.address, port);
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    throw lastErr ?? new Error("上游连不上");
  }

  /**
   * 第 85 批：经上游代理链式到已校验 IP。http/https 走 CONNECT
   * （https 先 TLS 到上游、证书校验不关）；socks5/socks5h 走
   * RFC 1928 CONNECT 且只写 IP 字面量。任一步失败销毁 socket
   * 抛错（fail-closed，绝不回落直连）；错误文案不带上游凭据。
   * 上游主机名由系统解析（机主配置的出口，私网常态）；目标 IP
   * 已校验，上游不再二次解析目标主机名。
   */
  private async dialViaUpstream(
    verdict: Extract<TargetVerdict, { ok: true }>,
    targetIp: string,
    port: number,
  ): Promise<Socket> {
    const upstream = verdict.upstream!;
    const defaultPort = upstream.protocol === "https:" ? 443
      : upstream.protocol.startsWith("socks5") ? 1080 : 80;
    const upstreamPort = upstream.port ? Number(upstream.port) : defaultPort;
    const upstreamHost = normalizeHost(upstream.hostname);
    let socket = await this.dial(upstreamHost, upstreamPort);
    try {
      if (upstream.protocol.startsWith("socks5")) {
        await this.socksHandshake(socket, verdict.upstreamAuth, targetIp, port);
        return socket;
      }
      if (upstream.protocol === "https:") {
        socket = await this.tlsDial(socket, upstreamHost);
      }
      const authority = targetIp.includes(":") ? `[${targetIp}]:${port}` : `${targetIp}:${port}`;
      const auth = verdict.upstreamAuth
        ? `Proxy-Authorization: Basic ${Buffer.from(`${verdict.upstreamAuth.username}:${verdict.upstreamAuth.password}`).toString("base64")}\r\n`
        : "";
      const reader = new HandshakeReader(socket);
      try {
        socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth}\r\n`);
        const head = await reader.readHead(UPSTREAM_HEAD_CAP, DIAL_TIMEOUT_MS, " CONNECT");
        const statusLine = head.subarray(0, head.indexOf("\r\n") === -1 ? head.length : head.indexOf("\r\n")).toString("latin1");
        if (!/^HTTP\/\d\.\d 200\b/.test(statusLine)) {
          throw new Error(`上游代理 CONNECT 被拒：${statusLine.slice(0, 80)}`);
        }
      } finally {
        reader.finish();
      }
      return socket;
    } catch (err) {
      try { socket.destroy(); } catch { /* ignore */ }
      throw err;
    }
  }

  /** SOCKS5 握手：带凭据只提供 RFC 1929 方法（不降级无鉴权），
   *  CONNECT 只写已校验 IP 字面量；应答 REP 非 0 即失败。 */
  private async socksHandshake(
    socket: Socket,
    auth: { username: string; password: string } | null,
    targetIp: string,
    port: number,
  ): Promise<void> {
    const target = encodeSocksTarget(targetIp, port);
    if (!target) throw new Error("上游 socks5 代理目标地址不合规，已 fail-closed 拒绝");
    const reader = new HandshakeReader(socket);
    try {
      const method = auth ? 0x02 : 0x00;
      socket.write(Buffer.from([0x05, 0x01, method]));
      const greeting = await reader.readExact(2, DIAL_TIMEOUT_MS, " socks5 握手");
      if (greeting[0] !== 0x05 || greeting[1] !== method) {
        throw new Error("上游 socks5 代理不接受提供的鉴权方法，已 fail-closed 拒绝");
      }
      if (auth) {
        const user = Buffer.from(auth.username, "utf-8");
        const pass = Buffer.from(auth.password, "utf-8");
        socket.write(Buffer.concat([
          Buffer.from([0x01, user.length]), user,
          Buffer.from([pass.length]), pass,
        ]));
        const authReply = await reader.readExact(2, DIAL_TIMEOUT_MS, " socks5 鉴权");
        if (authReply[0] !== 0x01 || authReply[1] !== 0x00) {
          throw new Error("上游 socks5 代理鉴权失败，已 fail-closed 拒绝");
        }
      }
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), target]));
      const replyHead = await reader.readExact(4, DIAL_TIMEOUT_MS, " socks5 CONNECT");
      if (replyHead[0] !== 0x05) {
        throw new Error("上游 socks5 代理应答不合规，已 fail-closed 拒绝");
      }
      if (replyHead[1] !== 0x00) {
        throw new Error(`上游 socks5 代理 CONNECT 被拒（REP ${replyHead[1]}），已 fail-closed 拒绝`);
      }
      // 绑定地址按 ATYP 跳过（域名形只跳过不解析、不使用）。
      const atyp = replyHead[3]!;
      if (atyp === 0x01) await reader.readExact(4 + 2, DIAL_TIMEOUT_MS, " socks5 CONNECT");
      else if (atyp === 0x04) await reader.readExact(16 + 2, DIAL_TIMEOUT_MS, " socks5 CONNECT");
      else if (atyp === 0x03) {
        const len = await reader.readExact(1, DIAL_TIMEOUT_MS, " socks5 CONNECT");
        await reader.readExact(len[0]! + 2, DIAL_TIMEOUT_MS, " socks5 CONNECT");
      } else {
        throw new Error("上游 socks5 代理应答地址类型不合规，已 fail-closed 拒绝");
      }
    } finally {
      reader.finish();
    }
  }

  /** 第 85 批本机鉴权：未设 token 一律放行（自启浏览器现状）；
   *  设了则只认 Bearer <token> 或 Basic nyra:<token>。 */
  private authorized(req: IncomingMessage): boolean {
    if (!this.authToken) return true;
    const header = req.headers["proxy-authorization"];
    if (typeof header !== "string") return false;
    const bearer = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (bearer) return tokenEquals(bearer[1]!.trim(), this.authToken);
    const basic = /^Basic\s+(.+)$/i.exec(header.trim());
    if (basic) {
      const decoded = Buffer.from(basic[1]!.trim(), "base64").toString("utf-8");
      const sep = decoded.indexOf(":");
      if (sep === -1 || decoded.slice(0, sep) !== "nyra") return false;
      return tokenEquals(decoded.slice(sep + 1), this.authToken);
    }
    return false;
  }

  private pipeBoth(client: Socket, upstream: Socket): void {
    this.track(upstream);
    this.armIdle(client, upstream);
    client.pipe(upstream);
    upstream.pipe(client);
    const onErr = (): void => {
      try { client.destroy(); } catch { /* ignore */ }
      try { upstream.destroy(); } catch { /* ignore */ }
    };
    client.on("error", onErr);
    upstream.on("error", onErr);
  }

  private async handleConnect(req: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    const release = this.acquireConnection();
    if (!release) {
      this.refused += 1;
      socket.end(`HTTP/1.1 429 Too Many Requests\r\n${PROXY_MARKER_HEADER}: 1\r\nRetry-After: 60\r\n\r\n`);
      return;
    }
    this.track(socket);
    socket.on("close", release);
    this.armIdle(socket);
    if (!this.authorized(req)) {
      this.refused += 1;
      socket.end(`HTTP/1.1 407 Proxy Authentication Required\r\n${PROXY_MARKER_HEADER}: 1\r\nProxy-Authenticate: Basic realm="${BROWSER_EGRESS_PROXY_AUTH_REALM}"\r\n\r\n`);
      return;
    }
    const authority = parseConnectAuthority(req.url ?? "");
    if (!authority) {
      socket.end(`HTTP/1.1 400 Bad Request\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
      return;
    }
    const verdict = await this.validateTarget(authority.host, authority.port, "https:");
    if (!verdict.ok) {
      socket.end(`HTTP/1.1 ${verdict.status} Forbidden\r\n${PROXY_MARKER_HEADER}: 1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${verdict.reason}`);
      return;
    }
    let upstream: Socket;
    try {
      upstream = await this.dialValidated(verdict, authority.port);
    } catch {
      socket.end(`HTTP/1.1 502 Bad Gateway\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
      return;
    }
    socket.write(`HTTP/1.1 200 Connection Established\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    this.pipeBoth(socket, upstream);
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const release = this.acquireConnection();
    if (!release) {
      this.refused += 1;
      res.writeHead(429, { "Retry-After": "60", [PROXY_MARKER_HEADER]: "1" });
      res.end("浏览器出口代理连接已满");
      return;
    }
    res.on("close", release);
    res.on("finish", release);
    if (req.socket) {
      this.track(req.socket);
      this.armIdle(req.socket);
    }
    if (!this.authorized(req)) {
      this.refused += 1;
      res.writeHead(407, {
        [PROXY_MARKER_HEADER]: "1",
        "Proxy-Authenticate": `Basic realm="${BROWSER_EGRESS_PROXY_AUTH_REALM}"`,
      });
      res.end("代理需要鉴权");
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400, { [PROXY_MARKER_HEADER]: "1" });
      res.end("代理只接绝对 URI 的 http:// 请求");
      return;
    }
    if (url.protocol !== "http:") {
      res.writeHead(400, { [PROXY_MARKER_HEADER]: "1" });
      res.end("代理只接 http://（https 走 CONNECT 隧道）");
      return;
    }
    const port = url.port ? Number(url.port) : 80;
    const verdict = await this.validateTarget(url.hostname, port, "http:");
    if (!verdict.ok) {
      res.writeHead(verdict.status, { [PROXY_MARKER_HEADER]: "1", "Content-Type": "text/plain; charset=utf-8" });
      res.end(verdict.reason);
      return;
    }
    let sock: Socket;
    try {
      sock = await this.dialValidated(verdict, port);
    } catch {
      res.writeHead(502, { [PROXY_MARKER_HEADER]: "1" });
      res.end("上游连不上");
      return;
    }
    this.track(sock);
    if (req.socket) this.armIdle(req.socket, sock);
    // 机主自己的浏览器：Cookie/Authorization 照常转发（与沙箱出口
    // egressGate 剥头口径不同）；只剥代理层头，Host 保留原主机名。
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase();
      if (lk === "proxy-authorization" || lk === "proxy-connection") continue;
      if (v !== undefined) headers[k] = v;
    }
    headers["host"] = url.host;
    const upstream = httpRequest({
      method: req.method,
      // 直连/链式隧道内都发 origin-form；path+query 原样保留。
      path: `${url.pathname || "/"}${url.search}`,
      headers,
      createConnection: () => sock,
    }, (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { [PROXY_MARKER_HEADER]: "1" });
      res.end("上游连不上");
    });
    req.pipe(upstream);
  }

  /** ws:// 经代理走 upgrade：同口径校验后原样转发请求头再双向 pipe。 */
  private async handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    const release = this.acquireConnection();
    if (!release) {
      this.refused += 1;
      socket.end(`HTTP/1.1 429 Too Many Requests\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
      return;
    }
    this.track(socket);
    socket.on("close", release);
    this.armIdle(socket);
    if (!this.authorized(req)) {
      this.refused += 1;
      socket.end(`HTTP/1.1 407 Proxy Authentication Required\r\n${PROXY_MARKER_HEADER}: 1\r\nProxy-Authenticate: Basic realm="${BROWSER_EGRESS_PROXY_AUTH_REALM}"\r\n\r\n`);
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      socket.end(`HTTP/1.1 400 Bad Request\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
      return;
    }
    if (url.protocol !== "http:") {
      socket.end(`HTTP/1.1 400 Bad Request\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
      return;
    }
    const port = url.port ? Number(url.port) : 80;
    const verdict = await this.validateTarget(url.hostname, port, "http:");
    if (!verdict.ok) {
      socket.end(`HTTP/1.1 ${verdict.status} Forbidden\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n${verdict.reason}`);
      return;
    }
    let upstream: Socket;
    try {
      upstream = await this.dialValidated(verdict, port);
    } catch {
      socket.end(`HTTP/1.1 502 Bad Gateway\r\n${PROXY_MARKER_HEADER}: 1\r\n\r\n`);
      return;
    }
    const lines = [`${req.method ?? "GET"} ${url.pathname || "/"}${url.search} HTTP/1.1`];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!;
      const lk = name.toLowerCase();
      if (lk === "proxy-authorization" || lk === "proxy-connection") continue;
      lines.push(`${name}: ${lk === "host" ? url.host : req.rawHeaders[i + 1]!}`);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    this.pipeBoth(socket, upstream);
  }
}

/**
 * 探某个回环端口上是不是本代理在活：发一条指向元数据字面量的绝对
 * URI 请求（代理必 403 + 标记头，不会真出网）。browserUse 自愈
 * 重启前用它区分“旧进程代理还活着”与“端口被别的程序占了”。
 */
export function probeBrowserEgressProxy(port: number, timeoutMs = 1000, authToken?: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = netConnect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolvePromise(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    let buf = "";
    socket.once("connect", () => {
      const auth = authToken ? `Proxy-Authorization: Bearer ${authToken}\r\n` : "";
      socket.write(`GET http://169.254.169.254/ HTTP/1.1\r\nHost: 169.254.169.254\r\n${auth}Connection: close\r\n\r\n`);
    });
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("latin1");
      if (buf.includes("\r\n\r\n") || buf.length > UPSTREAM_HEAD_CAP) {
        clearTimeout(timer);
        finish(/^HTTP\/\d\.\d 403\b/.test(buf) && buf.toLowerCase().includes(`${PROXY_MARKER_HEADER}:`));
      }
    });
    socket.once("error", () => {
      clearTimeout(timer);
      finish(false);
    });
    socket.once("close", () => {
      clearTimeout(timer);
      finish(/^HTTP\/\d\.\d 403\b/.test(buf) && buf.toLowerCase().includes(`${PROXY_MARKER_HEADER}:`));
    });
  });
}
