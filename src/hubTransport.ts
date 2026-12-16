// src/hubTransport.ts — 跨设备 Hub 传输层（第 10 批）。
//
// 复用第 3 批的账本与事件（src/hub.ts），补上真正能把帧送过去的路：
// 一台中继 + 每台设备一条出站 WebSocket（nanoMuse N1 的拓扑，
// 只借思路不抄代码）。中继只做路由，不存任务内容、不做决策；
// 帧是 JSON 文本，64 KiB 上限，校验不过直接回 error 帧。
//
// 身份用设备**名字**（`@设备名` 那个键）：设备 id 是每台机器注册时
// 随机生成的，各机账本里的 id 对不上号，没法跨机器认人；名字是用户
// 在每台机器上都登记过的同一个，跨机器共享。帧里的 from/to、
// hello 的名字都是名字；id 只留在各机本地账本与运行事件里。
// 同名设备不要在两台机器上同时连中继——中继按名字路由，会两边都收到。
//
// 实现沿用 src/videoCall.ts 已有的 Bun 原生 WebSocket 写法
// （Bun.serve 服务端 + 全局 WebSocket 客户端），不引新依赖。
// 默认只绑 127.0.0.1（本机回环）；--host 0.0.0.0 才绑局域网，
// 且全程明文 ws://，只在可信网络里用——公网中继与 TLS 不在本批。
// 第 46 批做了连接内 from 与 hello 身份的绑定；第 51 批补上 hello
// 凭证：注册时生成的设备 token（注册表只存 SHA-256 哈希，见 hub.ts
// 凭证设计），hello 帧带 token，中继恒定时间校验。旧注册无哈希的
// 兼容期：中继绑回环允许无凭证 hello 并 stderr 警告，绑非回环
// 一律拒绝（fail-closed），须重新 register 拿 token。带 Origin 头
// 的浏览器来源在 upgrade 时直接拒绝（本机 CLI 不带 Origin）。
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyHubTaskResult,
  compactHubLedgers,
  createHubTask,
  decideHubApproval,
  HubBacklogLimitError,
  HUB_TASK_TIMEOUT_MS,
  markDeviceOffline,
  markDeviceSeen,
  readHubApprovals,
  readHubCredentialToken,
  readHubDevices,
  readHubTasks,
  requestHubApproval,
  sweepHubBacklog,
  verifyHubToken,
  type HubDevice,
  type HubTask,
  type RegisteredHubDevice,
} from "./hub.ts";
import { recordStandaloneEvent } from "./runs.ts";
import { FixedWindowLimiter, limitFromEnv } from "./resourceLimits.ts";
import { trimMapFifo, trimSetFifo } from "./bounded.ts";
import { atomicWriteFileSync } from "./fsyncCoalesce.ts";

/** 单帧上限：64 KiB（文本计，下同）。 */
export const HUB_FRAME_MAX_BYTES = 64 * 1024;
/** 中继默认端口（与视频信令 18789 错开）。 */
export const HUB_DEFAULT_PORT = 18790;
/** hello / 发出后等回执的上限。 */
export const HUB_HELLO_TIMEOUT_MS = 5000;
export const HUB_SEND_TIMEOUT_MS = 10000;
/** 客户端心跳：每 30 秒一个 ping；中继 90 秒没收到就当对端掉了。 */
export const HUB_PING_INTERVAL_MS = 30 * 1000;
export const HUB_PEER_SILENT_MS = 90 * 1000;

const HUB_RELAY_CONFIG_FILE = "hub-relay.json";

/**
 * 第 66 批：明文 ws 连非回环主机的警告（纯函数，null = 不警告）。
 * 只有 ws:// 且主机不是本机回环才警告：wss:// 有 TLS、回环不出
 * 本机，都不警告。回环判定：localhost（含 *.localhost）、
 * 127.0.0.0/8、::1（URL 解析后 hostname 带方括号，一并认）。
 * 0.0.0.0 不是回环——relay 绑 0.0.0.0 时用同一函数判，照样警告。
 * 地址解析不了返回 null（格式校验归调用方，这里只管明文口径）。
 */
export function hubPlaintextWarning(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "ws:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  if (loopback) return null;
  return `注意：${url} 是明文 ws:// 且主机不是本机回环，任务内容与设备 token 会在网络上明文传输，只在可信网络里用；跨公网请改走 wss://（TLS）中继。`;
}

// ---------------------------------------------------------------- 帧协议

export type HubFrame =
  // 第 51 批：hello 可选带 token（设备凭证明文）。旧对端不带这个
  // 字段，中继按注册表有无哈希走校验/兼容期（见文件头）；旧中继
  // 解析 hello 时忽略多出的 token（白名单重建不透传）。
  | { type: "hello"; from: string; name: string; kind: string; capabilities: string[]; token?: string }
  | { type: "hello_ok"; from: "relay"; peers: string[] }
  // 第 44 批：error 帧可选带 to（入站落盘失败时回给发送方的 nack）。
  // 旧对端解析 error 只看 from/message，多出的 to 被忽略；旧中继不
  // 路由 error 帧（回一句“不处理”），nack 丢失但本地 stderr 已明示。
  | { type: "error"; from: string; message: string; to?: string }
  | { type: "task"; from: string; to: string; task_id: string; conversation_id: string; turn_id: string; text: string; start_app: string | null; created_at: string }
  | { type: "task_received"; from: string; to: string; task_id: string }
  | { type: "task_result"; from: string; to: string; task_id: string; status: "done" | "failed" | "stopped" | "timeout"; summary: string }
  | { type: "approval_request"; from: string; to: string; approval_id: string; task_id: string; conversation_id: string; origin_device: string; tool: string; summary: string; target: string | null }
  | { type: "approval_decision"; from: string; to: string; approval_id: string; approved: boolean }
  // 第 11 批：手机操作通道帧——电脑发给手机的操作请求（screen.read /
  // action.run / selfcheck / keepalive.status），手机回结果；手机也能
  // 主动发（pair.confirm / handover.done / service.status），电脑在
  // `nyra hub connect` 会话里接。payload/result 是 JSON 字符串（快照、
  // 动作意向、核对结果都在里面），同样受 64 KiB 上限管。
  | { type: "phone_request"; from: string; to: string; request_id: string; kind: string; payload: string }
  | { type: "phone_response"; from: string; to: string; request_id: string; ok: boolean; result: string }
  | { type: "ping"; from: string }
  | { type: "pong"; from: "relay" };

const FRAME_TYPES = new Set([
  "hello", "hello_ok", "error", "task", "task_received", "task_result",
  "approval_request", "approval_decision", "phone_request", "phone_response", "ping", "pong",
]);

function isId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 200;
}

function isText(v: unknown, max = 20000): v is string {
  return typeof v === "string" && v.length <= max;
}

function isOptId(v: unknown): v is string | null {
  return v === null || isId(v);
}

/**
 * 校验一帧：必须是 JSON 对象、类型已知、各字段齐全且在长度上限内。
 * 不过就返回 null（调用方回 error 帧，不抛错、不把坏帧往下传）。
 * from/to 是设备名字（见文件头），不是各机账本里的 id。
 */
export function parseHubFrame(raw: string): HubFrame | null {
  // 第 46 批：帧长按 UTF-8 字节计（多字节字符 length 会低估实际字节）。
  if (typeof raw !== "string" || raw.length === 0 || Buffer.byteLength(raw, "utf-8") > HUB_FRAME_MAX_BYTES) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  if (typeof obj["type"] !== "string" || !FRAME_TYPES.has(obj["type"])) return null;
  switch (obj["type"]) {
    case "hello":
      return isId(obj["from"]) && isText(obj["name"], 200) && isText(obj["kind"], 50) &&
        Array.isArray(obj["capabilities"]) && obj["capabilities"].length <= 64 && obj["capabilities"].every((c) => isText(c, 100)) &&
        (obj["token"] === undefined || (typeof obj["token"] === "string" && obj["token"].length > 0 && obj["token"].length <= 200))
        ? {
          type: "hello", from: obj["from"], name: obj["name"], kind: obj["kind"], capabilities: obj["capabilities"] as string[],
          ...(typeof obj["token"] === "string" ? { token: obj["token"] } : {}),
        }
        : null;
    case "hello_ok":
      return obj["from"] === "relay" && Array.isArray(obj["peers"]) && obj["peers"].length <= 64 && obj["peers"].every(isId)
        ? { type: "hello_ok", from: "relay", peers: obj["peers"] as string[] }
        : null;
    case "error":
      return isId(obj["from"]) && isText(obj["message"], 500) && (obj["to"] === undefined || isId(obj["to"]))
        ? { type: "error", from: obj["from"], message: obj["message"], ...(isId(obj["to"]) ? { to: obj["to"] } : {}) }
        : null;
    case "task":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["task_id"]) && isText(obj["conversation_id"], 200) &&
        isText(obj["turn_id"], 200) && isText(obj["text"]) && isOptId(obj["start_app"]) && isText(obj["created_at"], 100)
        ? {
          type: "task", from: obj["from"], to: obj["to"], task_id: obj["task_id"],
          conversation_id: obj["conversation_id"], turn_id: obj["turn_id"], text: obj["text"],
          start_app: obj["start_app"] as string | null, created_at: obj["created_at"],
        }
        : null;
    case "task_received":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["task_id"])
        ? { type: "task_received", from: obj["from"], to: obj["to"], task_id: obj["task_id"] }
        : null;
    case "task_result":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["task_id"]) &&
        (obj["status"] === "done" || obj["status"] === "failed" || obj["status"] === "stopped" || obj["status"] === "timeout") &&
        isText(obj["summary"], 20000)
        ? { type: "task_result", from: obj["from"], to: obj["to"], task_id: obj["task_id"], status: obj["status"], summary: obj["summary"] }
        : null;
    case "approval_request":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["approval_id"]) && isId(obj["task_id"]) &&
        isText(obj["conversation_id"], 200) && isId(obj["origin_device"]) && isText(obj["tool"], 200) &&
        isText(obj["summary"], 20000) && isOptId(obj["target"])
        ? {
          type: "approval_request", from: obj["from"], to: obj["to"], approval_id: obj["approval_id"],
          task_id: obj["task_id"], conversation_id: obj["conversation_id"], origin_device: obj["origin_device"],
          tool: obj["tool"], summary: obj["summary"], target: obj["target"] as string | null,
        }
        : null;
    case "approval_decision":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["approval_id"]) && typeof obj["approved"] === "boolean"
        ? { type: "approval_decision", from: obj["from"], to: obj["to"], approval_id: obj["approval_id"], approved: obj["approved"] }
        : null;
    case "phone_request":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["request_id"]) && isText(obj["kind"], 100) && isText(obj["payload"], 20000)
        ? { type: "phone_request", from: obj["from"], to: obj["to"], request_id: obj["request_id"], kind: obj["kind"], payload: obj["payload"] }
        : null;
    case "phone_response":
      return isId(obj["from"]) && isId(obj["to"]) && isId(obj["request_id"]) && typeof obj["ok"] === "boolean" && isText(obj["result"], 20000)
        ? { type: "phone_response", from: obj["from"], to: obj["to"], request_id: obj["request_id"], ok: obj["ok"], result: obj["result"] }
        : null;
    case "ping":
      return isId(obj["from"]) ? { type: "ping", from: obj["from"] } : null;
    case "pong":
      return obj["from"] === "relay" ? { type: "pong", from: "relay" } : null;
    default:
      return null;
  }
}

/** 帧转 JSON 文本（超长直接抛错，不静默截断）。 */
export function encodeHubFrame(frame: HubFrame): string {
  const raw = JSON.stringify(frame);
  if (Buffer.byteLength(raw, "utf-8") > HUB_FRAME_MAX_BYTES) throw new Error("帧超过 64 KiB 上限");
  return raw;
}

// ---------------------------------------------------------------- 中继配置

export interface HubRelayConfig {
  url: string;
  deviceName: string;
  savedAt: string;
}

function hubDir(home: string): string {
  return join(home, ".nyra");
}

function atomicWrite0600(path: string, content: string): void {
  // 第 48 批：wx+随机 tmp，不跟随预埋软链。
  atomicWriteFileSync(path, content, { durability: "coalesced" });
}

export function readHubRelayConfig(home: string): HubRelayConfig | null {
  try {
    const path = join(hubDir(home), HUB_RELAY_CONFIG_FILE);
    if (!existsSync(path)) return null;
    const cfg = JSON.parse(readFileSync(path, "utf-8")) as HubRelayConfig;
    if (typeof cfg.url !== "string" || typeof cfg.deviceName !== "string") return null;
    return cfg;
  } catch {
    return null;
  }
}

export function writeHubRelayConfig(home: string, config: HubRelayConfig): void {
  mkdirSync(hubDir(home), { recursive: true, mode: 0o700 });
  atomicWrite0600(join(hubDir(home), HUB_RELAY_CONFIG_FILE), JSON.stringify(config, null, 2) + "\n");
}

/** 中继地址只认 ws:// 与 wss://；返回主机名（事件里只记主机名，不记完整 URL）。 */
export function parseHubRelayUrl(url: string): { host: string; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`中继地址不对：${url}（应为 ws://主机:端口）`);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`中继地址不对：${url}（应为 ws:// 或 wss://）`);
  }
  return { host: parsed.hostname || "unknown", port: parsed.port ? Number(parsed.port) : 0 };
}

// ---------------------------------------------------------------- 中继

interface RelayPeer {
  ws: { send: (data: string) => void; close: (code?: number, reason?: string) => void };
  name: string;
  /** 中继本机注册表里的设备 id（事件与在线状态用它，路由用名字）。 */
  deviceId: string;
  lastPingAt: number;
}

interface RelaySocketData {
  /** 中继本机注册表里的设备 id（空表示还没 hello）。 */
  deviceId: string;
  name: string;
  lastPingAt: number;
  /** 第 55 批连接闸：连上时刻（hello 截止从这里算）。 */
  connectedAt: number;
  /** 坏帧/未 hello 帧计数，达 8 次 close 1008。 */
  badFrames: number;
  /** 单连接帧速率闸（构造时按快照上限建）。 */
  frameLimiter: FixedWindowLimiter | null;
  /** 是否已计入总/未鉴权连接数（close 时据此扣回，防重复扣）。 */
  counted: boolean;
}

/**
 * 中继：只做路由，不存任务内容、不做决策。设备必须先在本机注册
 * （`nyra hub register`），hello 里报的名字对不上注册表就拒绝。
 * 路由按名字（见文件头）；事件与在线状态记中继本机注册表里的 id。
 * 默认只绑 127.0.0.1；--host 0.0.0.0 才绑局域网（明文，只在可信网络用）。
 */
export class HubRelay {
  readonly url: string;
  readonly port: number;
  readonly host: string;
  // 同一台设备可能同时有会话长连接 + 一次发送的短连接：每设备一组 socket，
  // 发的时候逐个发、坏的剔除；组空了才算下线（否则一次发送会把会话顶掉）。
  private peers = new Map<string, Set<RelayPeer>>();
  private server: { stop: () => void; port: number } | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  // 第 55 批连接闸（构造时快照 env 上限，改 env 须重启中继）：
  // 总连接 / 未鉴权连接 / hello 截止 / 单设备 socket / 单连接帧速率。
  private readonly connLimit: number;
  private readonly unauthLimit: number;
  private readonly helloMs: number;
  private readonly socketsPerDevice: number;
  private readonly framesPerMin: number;
  private totalConnections = 0;
  private unauthConnections = 0;
  private unauthSockets = new Set<{ data: RelaySocketData; close: (code?: number, reason?: string) => void; send: (data: string) => void }>();

  constructor(
    private home: string,
    opts: { port?: number; host?: string },
  ) {
    this.host = opts.host ?? "127.0.0.1";
    this.connLimit = limitFromEnv("HUB_CONNECTIONS", 64, 4, 10000);
    this.unauthLimit = limitFromEnv("HUB_UNAUTH_CONNECTIONS", 16, 1, 1000);
    this.helloMs = limitFromEnv("HUB_HELLO_MS", 5000, 500, 60000);
    this.socketsPerDevice = limitFromEnv("HUB_SOCKETS_PER_DEVICE", 8, 1, 256);
    this.framesPerMin = limitFromEnv("HUB_FRAMES_PER_MIN", 600, 10, 1000000);
    const port = opts.port ?? HUB_DEFAULT_PORT;
    const peers = this.peers;
    const homeDir = this.home;
    const dropPeer = (name: string, peer: RelayPeer): void => this.dropPeer(name, peer);
    const sweep = (): void => this.sweep(Date.now());
    const relay = this;
    const relayHost = this.host;
    const server = Bun.serve<RelaySocketData>({
      port,
      hostname: this.host,
      fetch(req, srv) {
        // 第 51 批：带 Origin 头的是浏览器页面发起的连接（本机 CLI
        // 不带 Origin）。中继没有给浏览器用的入口，一律拒绝 upgrade，
        // 防任意网页借用户浏览器连本机中继冒充设备。
        if (req.headers.get("origin") !== null) {
          return new Response("forbidden: browser origin not allowed", { status: 403 });
        }
        // 第 55 批：总连接 / 未鉴权连接闸在 upgrade 前查，超限 429
        // （新连接必然未鉴权，两道都查）。文案带上限与 env 名。
        if (relay.totalConnections >= relay.connLimit) {
          return new Response(`hub relay connection limit reached (${relay.connLimit}, NYRA_LIMIT_HUB_CONNECTIONS)`, { status: 429, headers: { "retry-after": "5" } });
        }
        if (relay.unauthConnections >= relay.unauthLimit) {
          return new Response(`hub relay unauthenticated connection limit reached (${relay.unauthLimit}, NYRA_LIMIT_HUB_UNAUTH_CONNECTIONS)`, { status: 429, headers: { "retry-after": "5" } });
        }
        const upgraded = srv.upgrade(req, {
          data: {
            deviceId: "", name: "", lastPingAt: Date.now(),
            connectedAt: Date.now(), badFrames: 0,
            frameLimiter: new FixedWindowLimiter(relay.framesPerMin, 60_000),
            counted: true,
          },
        });
        if (upgraded) {
          relay.totalConnections += 1;
          relay.unauthConnections += 1;
          return undefined;
        }
        return new Response("nyra hub relay (websocket only)", { status: 200 });
      },
      websocket: {
        // 第 46 批：单帧上限在传输层就卡住（超限 Bun 以 1009 断连），
        // 不等整帧进内存再由 parseHubFrame 拒。
        maxPayloadLength: 64 * 1024,
        open(ws) {
          ws.data.deviceId = "";
          ws.data.name = "";
          ws.data.lastPingAt = Date.now();
          ws.data.connectedAt = Date.now();
          ws.data.badFrames = 0;
          relay.unauthSockets.add(ws as unknown as { data: RelaySocketData; close: (code?: number, reason?: string) => void; send: (data: string) => void });
        },
        message(ws, message) {
          const data = ws.data;
          const send = (f: HubFrame): void => {
            try { ws.send(encodeHubFrame(f)); } catch { /* ignore */ }
          };
          // 第 55 批：单连接帧速率闸先于解析（坏帧洪泛也计入速率）。
          if (data.frameLimiter && !data.frameLimiter.tryAcquire(Date.now())) {
            send({ type: "error", from: "relay", message: `帧太密：单连接每分钟最多 ${relay.framesPerMin} 帧（NYRA_LIMIT_HUB_FRAMES_PER_MIN）` });
            try { ws.close(1008, "frame rate limit"); } catch { /* ignore */ }
            return;
          }
          const raw = String(message);
          const frame = parseHubFrame(raw);
          if (!frame) {
            // 第 55 批：坏帧计数，8 次 close 1008（不让坏帧无限刷 error 回包）。
            data.badFrames += 1;
            send({ type: "error", from: "relay", message: "帧不对：不是合法的 JSON 帧，或超过 64 KiB" });
            if (data.badFrames >= 8) {
              try { ws.close(1008, "too many bad frames"); } catch { /* ignore */ }
            }
            return;
          }
          if (frame.type === "hello") {
            // 第 46 批：hello 的 from 必须就是它自报的名字（连接身份
            // 以此绑定，之后每帧 from 都须与之相等）。
            if (frame.from !== frame.name) {
              send({ type: "error", from: "relay", message: "hello 的 from 须与设备名一致" });
              try { ws.close(); } catch { /* ignore */ }
              return;
            }
            if (data.deviceId) {
              send({ type: "error", from: "relay", message: "已经打过招呼了，不用重复 hello" });
              return;
            }
            // 按名字认人（见文件头）：名字是跨机器共享的键，id 不是。
            const known = readHubDevices(homeDir).find((d) => d.name === frame.name);
            if (!known) {
              send({ type: "error", from: "relay", message: `设备未在本机注册：先在这台机器上 nyra hub register ${frame.name}` });
              try { ws.close(); } catch { /* ignore */ }
              return;
            }
            // 第 51 批 hello 凭证：注册表有哈希就必须验（恒定时间比对，
            // 没带/带错同一句拒绝，不泄露是哪种）；旧注册无哈希是兼容
            // 期——中继绑回环允许并警告，绑非回环拒绝（fail-closed）。
            if (known.tokenHash) {
              if (!verifyHubToken(known.tokenHash, frame.token)) {
                send({ type: "error", from: "relay", message: `设备凭证不对：${frame.name} 的 token 与中继注册表对不上（在中继机器上 nyra hub register ${frame.name} 拿 token，抄到设备上设 NYRA_HUB_TOKEN 或写进 hub-credentials.json）` });
                try { ws.close(); } catch { /* ignore */ }
                return;
              }
            } else if (relayHost === "127.0.0.1" || relayHost === "localhost" || relayHost === "::1") {
              process.stderr.write(`中继：设备 ${frame.name} 是旧注册（无 token 哈希），回环兼容放行；请在中继机器上 nyra hub register ${frame.name} 生成 token 后再连。\n`);
            } else {
              send({ type: "error", from: "relay", message: `设备 ${frame.name} 是旧注册（无 token 哈希），中继绑非回环时拒绝无凭证连接：先在中继机器上 nyra hub register ${frame.name} 生成 token，抄到设备上再连` });
              try { ws.close(); } catch { /* ignore */ }
              return;
            }
            // 第 55 批：单设备 socket 上限（会话长连接 + 短连接共用
            // 名额），超限 error + close 1008，不顶掉先连的。
            if ((peers.get(frame.name)?.size ?? 0) >= relay.socketsPerDevice) {
              send({ type: "error", from: "relay", message: `设备 ${frame.name} 连接太多：单设备最多 ${relay.socketsPerDevice} 条连接（NYRA_LIMIT_HUB_SOCKETS_PER_DEVICE）` });
              try { ws.close(1008, "too many sockets for device"); } catch { /* ignore */ }
              return;
            }
            // 第 44 批：先落盘（在线状态）成功再登记 peers 并回 hello_ok；
            // 落盘失败回滚登记、明示并回 error，不让对端以为连上了。
            try {
              markDeviceSeen(homeDir, known.id);
            } catch (err: unknown) {
              process.stderr.write(`中继：设备 ${frame.name} 在线状态落盘失败，拒绝 hello：${err instanceof Error ? err.message : String(err)}\n`);
              send({ type: "error", from: "relay", message: "中继账本写失败，稍后重连" });
              try { ws.close(); } catch { /* ignore */ }
              return;
            }
            data.deviceId = known.id;
            data.name = frame.name;
            data.lastPingAt = Date.now();
            // 第 55 批：hello 成功离开未鉴权集合（名额还给新连接）。
            relay.unauthConnections = Math.max(0, relay.unauthConnections - 1);
            relay.unauthSockets.delete(ws as unknown as { data: RelaySocketData; close: (code?: number, reason?: string) => void; send: (data: string) => void });
            let set = peers.get(frame.name);
            if (!set) {
              set = new Set();
              peers.set(frame.name, set);
            }
            set.add({
              ws: ws as unknown as RelayPeer["ws"],
              name: frame.name,
              deviceId: known.id,
              lastPingAt: Date.now(),
            });
            try {
              recordStandaloneEvent(homeDir, "hub_peer_connected", { device_id: known.id });
            } catch (err: unknown) {
              process.stderr.write(`中继：hub_peer_connected 事件落盘失败（连接保留）：${err instanceof Error ? err.message : String(err)}\n`);
            }
            send({ type: "hello_ok", from: "relay", peers: [...peers.keys()].filter((name) => name !== frame.name) });
            return;
          }
          if (!data.deviceId) {
            // 第 55 批：未 hello 帧与坏帧同计数，8 次 close 1008。
            data.badFrames += 1;
            send({ type: "error", from: "relay", message: "先发 hello 打招呼" });
            if (data.badFrames >= 8) {
              try { ws.close(1008, "too many pre-hello frames"); } catch { /* ignore */ }
            }
            return;
          }
          // 第 46 批：from 绑定连接身份——连上后冒充别的设备发帧
          // （含 ping/error nack）一律丢弃并回 error，不转发。
          if (frame.from !== data.name) {
            send({ type: "error", from: "relay", message: "帧的 from 与连接身份不一致，已丢弃" });
            return;
          }
          if (frame.type === "ping") {
            data.lastPingAt = Date.now();
            const set = peers.get(data.name);
            if (set) {
              for (const peer of set) {
                if (peer.ws === (ws as unknown as RelayPeer["ws"])) peer.lastPingAt = Date.now();
              }
            }
            send({ type: "pong", from: "relay" });
            return;
          }
          if (frame.type === "task" || frame.type === "task_received" || frame.type === "task_result" ||
            frame.type === "approval_request" || frame.type === "approval_decision" ||
            frame.type === "phone_request" || frame.type === "phone_response" ||
            // 第 44 批：带 to 的 error 帧是给发送方的 nack，照样路由；
            // 不带 to 的 error 仍不处理（见下）。
            (frame.type === "error" && frame.to !== undefined)) {
            const to = frame.to!;
            const targets = peers.get(to);
            if (!targets || targets.size === 0) {
              // nack 本身送不到就不再回 error，免得 error 套 error。
              if (frame.type !== "error") send({ type: "error", from: "relay", message: "对方设备不在线" });
              return;
            }
            // 第 46 批：转发 parseHubFrame 白名单重建后的帧，不透传
            // raw（raw 里夹带的未知字段不跟着进对端）。
            let rebuilt: string;
            try {
              rebuilt = encodeHubFrame(frame);
            } catch {
              if (frame.type !== "error") send({ type: "error", from: "relay", message: "帧超过 64 KiB 上限" });
              return;
            }
            let sent = false;
            for (const target of [...targets]) {
              try {
                target.ws.send(rebuilt);
                sent = true;
              } catch {
                dropPeer(to, target);
              }
            }
            if (!sent && frame.type !== "error") send({ type: "error", from: "relay", message: "发给对方设备失败" });
            return;
          }
          // hello_ok / pong / 不带 to 的 error 不由客户端发给中继。
          send({ type: "error", from: "relay", message: `中继不处理 ${frame.type} 帧` });
        },
        close(ws) {
          const data = ws.data;
          // 第 55 批：连接计数扣回（未鉴权断开的也扣未鉴权名额）。
          if (data.counted) {
            data.counted = false;
            relay.totalConnections = Math.max(0, relay.totalConnections - 1);
            if (!data.deviceId) relay.unauthConnections = Math.max(0, relay.unauthConnections - 1);
          }
          relay.unauthSockets.delete(ws as unknown as { data: RelaySocketData; close: (code?: number, reason?: string) => void; send: (data: string) => void });
          if (!data.deviceId) return;
          const set = peers.get(data.name);
          if (!set) return;
          for (const peer of [...set]) {
            if (peer.ws === (ws as unknown as RelayPeer["ws"])) dropPeer(data.name, peer);
          }
        },
      },
    });
    this.server = server as unknown as { stop: () => void; port: number };
    this.port = server.port ?? port;
    this.url = `ws://${this.host === "0.0.0.0" ? "127.0.0.1" : this.host}:${server.port}`;
    // 第 55 批：sweep 节奏跟 hello 截止走（默认 5 秒），未鉴权
    // 连接不至于占名额到下一个 30 秒心跳清扫。
    this.sweepTimer = setInterval(sweep, Math.min(HUB_PING_INTERVAL_MS, this.helloMs));
    this.sweepTimer.unref?.();
    recordStandaloneEvent(homeDir, "hub_relay_started", { host: this.host, port: this.port });
  }

  private dropPeer(name: string, peer: RelayPeer): void {
    const set = this.peers.get(name);
    if (!set) return;
    set.delete(peer);
    if (set.size > 0) return;
    this.peers.delete(name);
    // 第 44 批：peers 表已摘除，落盘失败不回滚路由表（对端确实断了），
    // 但要明示——在线状态可能还显示在线，别静默吞。
    try {
      markDeviceOffline(this.home, peer.deviceId);
    } catch (err: unknown) {
      process.stderr.write(`中继：设备 ${name} 下线状态落盘失败（账本可能仍显示在线）：${err instanceof Error ? err.message : String(err)}\n`);
    }
    try {
      recordStandaloneEvent(this.home, "hub_peer_disconnected", { device_id: peer.deviceId });
    } catch (err: unknown) {
      process.stderr.write(`中继：hub_peer_disconnected 事件落盘失败：${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  /**
   * 清扫（时钟注入供测试）：已鉴权 peer 静默超 HUB_PEER_SILENT_MS
   * 断开；第 55 批扩到未鉴权集合——连上后 hello 截止
   * （NYRA_LIMIT_HUB_HELLO_MS）内没打招呼的 close 1008，
   * 不让未鉴权连接无限占名额。
   */
  sweep(nowMs: number): void {
    for (const [name, set] of [...this.peers.entries()]) {
      for (const peer of [...set]) {
        if (nowMs - peer.lastPingAt > HUB_PEER_SILENT_MS) {
          try { peer.ws.close(); } catch { /* ignore */ }
          this.dropPeer(name, peer);
        }
      }
    }
    for (const ws of [...this.unauthSockets]) {
      if (nowMs - ws.data.connectedAt > this.helloMs) {
        try {
          ws.send(encodeHubFrame({
            type: "error", from: "relay",
            message: `hello 超时：连上后 ${this.helloMs} 毫秒内须发 hello（NYRA_LIMIT_HUB_HELLO_MS）`,
          }));
        } catch { /* ignore */ }
        try { ws.close(1008, "hello timeout"); } catch { /* ignore */ }
        this.unauthSockets.delete(ws);
      }
    }
  }

  /** 当前连着的设备名字（路由键）。 */
  connectedDeviceNames(): string[] {
    return [...this.peers.keys()];
  }

  stop(): void {
    try { this.server?.stop(); } catch { /* ignore */ }
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    this.peers.clear();
    this.unauthSockets.clear();
  }
}

// ---------------------------------------------------------------- 客户端

export class HubClient {
  private ws: WebSocket | null = null;
  private handlers = new Set<(frame: HubFrame) => void>();
  private openPromise: Promise<void> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastPingSentAt = 0;
  private lastPongAt = 0;
  private closed = false;

  constructor(
    private home: string,
    private opts: {
      url: string;
      device: HubDevice;
      pingMs?: number;
      onClose?: (reason: string) => void;
    },
  ) {}

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN && !this.closed;
  }

  onFrame(handler: (frame: HubFrame) => void): () => void {
    this.handlers.add(handler);
    return () => { this.handlers.delete(handler); };
  }

  private emit(frame: HubFrame): void {
    for (const h of [...this.handlers]) {
      // 第 44 批：入站处理失败不静默吞（HubSession 自己会回 nack，
      // 这里兜底明示，别让落盘失败无声无息）。
      try { h(frame); } catch (err: unknown) {
        process.stderr.write(`Hub 入站帧处理失败（${frame.type}）：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  }

  connect(): Promise<void> {
    if (this.openPromise) return this.openPromise;
    const { url, device } = this.opts;
    const pingMs = this.opts.pingMs ?? HUB_PING_INTERVAL_MS;
    this.openPromise = new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const fail = (err: Error): void => {
        if (settled) return;
        settled = true;
        try { this.ws?.close(); } catch { /* ignore */ }
        rejectPromise(err);
      };
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => fail(new Error(`中继连不上：${url}（先确认中继已起，地址没写错）`)), HUB_HELLO_TIMEOUT_MS);
      ws.onopen = () => {
        try {
          // hello 报名字（见文件头）：中继按名字在注册表里认人。
          // 第 51 批 token 来源（明文不进注册表，见 hub.ts 凭证设计）：
          // 环境变量 NYRA_HUB_TOKEN 优先（从中继机器抄过来的），其次
          // 本机 hub-credentials.json 同名条目（注册时写的），最后
          // 注册返回值自带的 token（同进程刚注册完就连的形态）。
          // 都没有就不带 token，由中继按兼容期规则决定放不放行。
          const envToken = process.env["NYRA_HUB_TOKEN"]?.trim();
          const token = (envToken ? envToken : null) ??
            readHubCredentialToken(this.home, device.name) ??
            (device as Partial<RegisteredHubDevice>).token;
          ws.send(encodeHubFrame({
            type: "hello", from: device.name, name: device.name,
            kind: device.kind, capabilities: device.capabilities,
            ...(token ? { token } : {}),
          }));
        } catch {
          fail(new Error("hello 发不出去"));
        }
      };
      ws.onmessage = (ev) => {
        const frame = parseHubFrame(String(ev.data));
        if (!frame) return;
        if (frame.type === "hello_ok") {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const { host } = parseHubRelayUrl(url);
          recordStandaloneEvent(this.home, "hub_connected", { device_id: device.id, host });
          this.lastPongAt = Date.now();
          this.pingTimer = setInterval(() => {
            if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
            if (this.lastPingSentAt > 0 && Date.now() - this.lastPingSentAt > 10000 && this.lastPongAt < this.lastPingSentAt) {
              this.close();
              this.opts.onClose?.("心跳超时：中继 10 秒没回 pong");
              return;
            }
            this.lastPingSentAt = Date.now();
            try {
              this.ws.send(encodeHubFrame({ type: "ping", from: device.name }));
            } catch { /* ignore */ }
          }, pingMs);
          this.pingTimer.unref?.();
          resolvePromise();
          return;
        }
        if (frame.type === "error" && !settled) {
          fail(new Error(frame.message));
          return;
        }
        if (frame.type === "pong") {
          this.lastPongAt = Date.now();
          return;
        }
        this.emit(frame);
      };
      ws.onerror = () => {
        if (!settled) fail(new Error(`中继连不上：${url}（先确认中继已起，地址没写错）`));
      };
      ws.onclose = () => {
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        this.ws = null;
        if (!settled) fail(new Error("连接没建立就断了"));
        this.opts.onClose?.("连接已断开");
      };
    });
    return this.openPromise;
  }

  /** 等一帧符合条件的帧（超时返回 null，不抛错）。 */
  waitForFrame(predicate: (frame: HubFrame) => boolean, timeoutMs: number): Promise<HubFrame | null> {
    return new Promise((resolvePromise) => {
      if (!this.isConnected) {
        resolvePromise(null);
        return;
      }
      const off = this.onFrame((frame) => {
        if (!predicate(frame)) return;
        clearTimeout(timer);
        off();
        resolvePromise(frame);
      });
      const timer = setTimeout(() => {
        off();
        resolvePromise(null);
      }, timeoutMs);
    });
  }

  send(frame: HubFrame): boolean {
    if (!this.isConnected || !this.ws) return false;
    try {
      this.ws.send(encodeHubFrame(frame));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }
}

// ---------------------------------------------------------------- 一次发送

export interface HubSendOutcome {
  delivered: boolean;
  reason: string;
}

/**
 * 一次性把任务发给对方设备：连中继、发 task 帧、等对方的 task_received
 * 回执（10 秒），然后断开。送达与否如实返回，不假装已送达。
 */
export async function sendHubTaskOnce(
  home: string,
  opts: { url: string; device: HubDevice; task: HubTask },
): Promise<HubSendOutcome> {
  const { url, device, task } = opts;
  // 目标用名字发（见文件头）：对方在本机账本里的 id 只在本地有意义。
  const target = readHubDevices(home).find((d) => d.id === task.targetDevice);
  if (!target) {
    recordStandaloneEvent(home, "hub_task_sent", { task_id: task.taskId, device_id: task.targetDevice, delivered: false });
    return { delivered: false, reason: "目标设备在本地账本里找不到了" };
  }
  const client = new HubClient(home, { url, device });
  try {
    await client.connect();
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    recordStandaloneEvent(home, "hub_task_sent", { task_id: task.taskId, device_id: task.targetDevice, delivered: false });
    return { delivered: false, reason };
  }
  try {
    const sent = client.send({
      type: "task", from: device.name, to: target.name, task_id: task.taskId,
      conversation_id: task.conversationId, turn_id: task.turnId, text: task.text,
      start_app: task.startApp, created_at: task.createdAt,
    });
    if (!sent) {
      recordStandaloneEvent(home, "hub_task_sent", { task_id: task.taskId, device_id: task.targetDevice, delivered: false });
      return { delivered: false, reason: "连接已断开，帧没发出去" };
    }
    const reply = await client.waitForFrame(
      (f) => (f.type === "task_received" && f.task_id === task.taskId) || f.type === "error",
      HUB_SEND_TIMEOUT_MS,
    );
    if (reply?.type === "task_received") {
      recordStandaloneEvent(home, "hub_task_sent", { task_id: task.taskId, device_id: task.targetDevice, delivered: true });
      return { delivered: true, reason: "对方设备已确认收到" };
    }
    const reason = reply?.type === "error" ? reply.message : "10 秒内没等到对方回执";
    recordStandaloneEvent(home, "hub_task_sent", { task_id: task.taskId, device_id: task.targetDevice, delivered: false });
    return { delivered: false, reason };
  } finally {
    client.close();
  }
}

// ---------------------------------------------------------------- 会话

/**
 * 把账本里的 id 或名字换成帧里要用的设备名字：本地账本里按 id 找得到就
 * 用它的名字；已经是名字就直接用；都找不到就原样发（中继会回“不在线”）。
 */
export function resolveDeviceName(home: string, idOrName: string): string {
  const devices = readHubDevices(home);
  const byId = devices.find((d) => d.id === idOrName);
  if (byId) return byId.name;
  if (devices.some((d) => d.name === idOrName)) return idOrName;
  return idOrName;
}

/**
 * `nyra hub connect` 的运行时：保持一条到中继的出站连接，收到的任务与
 * 审批记进本地账本；本地账本里任务状态变了（做完/失败/叫停）、审批被
 * 决定了，就把结果/决定发回对方。只转发状态变化，不轮询发重复帧；
 * 断开不自动重连——掉线就明说，让用户重连（重连不丢账本）。
 */
export class HubSession {
  private client: HubClient | null = null;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  /** 第 40 批：状态跟踪表上限 5000 条 FIFO。被淘汰的旧任务/审批下一轮
   *  tick 会被当新条目重新登记（prev 未知只登记不转发），不会重复发结果帧；
   *  approvalRequested 被淘汰的 pending 审批可能重发一次请求帧，对端按
   *  approvalId 幂等。 */
  private taskStatus = new Map<string, string>();
  private approvalStatus = new Map<string, string>();
  private approvalRequested = new Set<string>();
  /**
   * 第 44 批「标记后推进」：tick 先推进状态标记再排队发送，发送最终
   * 失败（30 次丢弃 / 中继或对端回 error）时必须回滚标记，下一 tick
   * 才会重新排队——否则标记已推进、帧没送到，状态变化永久丢失。
   * pending 带 rollback（丢弃/error 时执行）与 onSent（真发成功后
   * 执行，如 hub_approval_sent 事件）；已发出的帧留最近 50 条的
   * rollback 栈，error 帧没有关联 id，按「最近一条发给该对端的帧」
   * 回滚（误回滚只导致重发一帧，对端按 id 幂等，重复可接受）。
   */
  private pendingSends = new Map<string, {
    frame: HubFrame; tries: number;
    rollback?: (() => void) | undefined; onSent?: (() => void) | undefined;
  }>();
  private sentRollbacks: Array<{ key: string; to: string | null; rollback: () => void }> = [];
  /**
   * 第 58 批 pendingSends 上限（构造时快照 env，改 env 须重启会话）：
   * 全局 512（NYRA_LIMIT_HUB_PENDING_SENDS）、单目标 128
   * （NYRA_LIMIT_HUB_PENDING_SENDS_PER_TARGET）。满时不排队、tick
   * 不推进状态标记（下一 tick 重试），onError 明示（30 秒节流，
   * 免得每秒 tick 刷屏）。此前 pendingSends 无上限：对端长期不在线
   * + 状态变化洪泛能把内存撑爆。
   */
  private readonly pendingSendLimit: number;
  private readonly pendingSendPerTargetLimit: number;
  private lastPendingFullNoticeAt = 0;
  /** 第 58 批：过期收尾节流——tick 每秒跑，sweep 最多每 30 秒一次。 */
  private lastSweepAt = 0;
  private started = false;
  private closeHandler: ((reason: string) => void) | null = null;

  constructor(
    private home: string,
    private opts: {
      url: string;
      device: HubDevice;
      pollMs?: number;
      onError?: (message: string) => void;
      // 手机主动发来的帧（pair.confirm / handover.done / service.status）：
      // 调用方处理后返回要回给手机的 phone_response（不回就返回 null）。
      onPhoneRequest?: (frame: Extract<HubFrame, { type: "phone_request" }>) => HubFrame | null;
    },
  ) {
    this.pendingSendLimit = limitFromEnv("HUB_PENDING_SENDS", 512, 1, 100000);
    this.pendingSendPerTargetLimit = limitFromEnv("HUB_PENDING_SENDS_PER_TARGET", 128, 1, 10000);
  }

  get device(): HubDevice {
    return this.opts.device;
  }

  get isConnected(): boolean {
    return this.client?.isConnected ?? false;
  }

  /** 连上之后再接断开回调（连不上时不触发，避免多余输出）。 */
  setOnClose(cb: (reason: string) => void): void {
    this.closeHandler = cb;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const client = new HubClient(this.home, {
      url: this.opts.url,
      device: this.opts.device,
      onClose: (reason) => this.closeHandler?.(reason),
    });
    this.client = client;
    client.onFrame((frame) => this.handleFrame(frame));
    await client.connect();
    // 快照当前账本状态：启动前已终态的任务/审批不再转发，只跟启动后的变化。
    for (const t of readHubTasks(this.home)) this.taskStatus.set(t.taskId, t.status);
    for (const a of readHubApprovals(this.home)) this.approvalStatus.set(a.approvalId, a.status);
    this.watchTimer = setInterval(() => this.tick(), this.opts.pollMs ?? 1000);
    this.watchTimer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    try { this.client?.close(); } catch { /* ignore */ }
    this.client = null;
  }

  /**
   * 第 58 批：pendingSends 还能不能收这一帧。已在队列里的同 key
   * 算能收（标记推进不丢帧）；全局/单目标任一满了就不能收，
   * tick 据此不推进状态标记，下一 tick 再试。
   */
  private canQueueSend(key: string, frame: HubFrame): boolean {
    if (this.pendingSends.has(key)) return true;
    if (this.pendingSends.size >= this.pendingSendLimit) return false;
    const to = "to" in frame ? frame.to : null;
    if (to !== null) {
      let perTarget = 0;
      for (const pending of this.pendingSends.values()) {
        if ("to" in pending.frame && pending.frame.to === to) perTarget += 1;
      }
      if (perTarget >= this.pendingSendPerTargetLimit) return false;
    }
    return true;
  }

  /** pendingSends 满的明示（30 秒节流，tick 每秒重试不刷屏）。 */
  private notifyPendingFull(): void {
    const now = Date.now();
    if (now - this.lastPendingFullNoticeAt < 30_000) return;
    this.lastPendingFullNoticeAt = now;
    this.opts.onError?.(
      `待发帧队列已满（全局上限 ${this.pendingSendLimit}，NYRA_LIMIT_HUB_PENDING_SENDS；单目标上限 ${this.pendingSendPerTargetLimit}，NYRA_LIMIT_HUB_PENDING_SENDS_PER_TARGET），状态标记未推进，下一轮重试`,
    );
  }

  /** 排队发送；队列满返回 false 且不排队（调用方不得推进标记）。 */
  private queueSend(key: string, frame: HubFrame, opts?: { rollback?: () => void; onSent?: () => void }): boolean {
    if (this.pendingSends.has(key)) return true;
    if (!this.canQueueSend(key, frame)) {
      this.notifyPendingFull();
      return false;
    }
    this.pendingSends.set(key, { frame, tries: 0, rollback: opts?.rollback, onSent: opts?.onSent });
    this.flushPending();
    return true;
  }

  private flushPending(): void {
    if (!this.client?.isConnected) return;
    for (const [key, pending] of [...this.pendingSends.entries()]) {
      if (pending.tries >= 30) {
        this.pendingSends.delete(key);
        // 丢弃前回滚 tick 推进过的标记，下一 tick 重新排队重试。
        pending.rollback?.();
        this.opts.onError?.(`发给对方的帧 30 次没发出去，已丢弃并回滚标记待重试（${pending.frame.type}）`);
        continue;
      }
      pending.tries += 1;
      if (this.client.send(pending.frame)) {
        this.pendingSends.delete(key);
        if (pending.rollback) {
          const to = "to" in pending.frame ? pending.frame.to : null;
          this.sentRollbacks.push({ key, to, rollback: pending.rollback });
          if (this.sentRollbacks.length > 50) this.sentRollbacks.splice(0, this.sentRollbacks.length - 50);
        }
        try { pending.onSent?.(); } catch (err: unknown) {
          process.stderr.write(`Hub 发送成功回调失败（${pending.frame.type}）：${err instanceof Error ? err.message : String(err)}\n`);
        }
      }
    }
  }

  /** 收到 error 帧：回滚最近一条发给该对端（或任意最近一条）帧的标记。 */
  private rollbackLastSent(from: string): void {
    let idx = -1;
    for (let i = this.sentRollbacks.length - 1; i >= 0; i--) {
      if (this.sentRollbacks[i]!.to === from) { idx = i; break; }
    }
    if (idx < 0 && from === "relay" && this.sentRollbacks.length > 0) idx = this.sentRollbacks.length - 1;
    if (idx < 0) return;
    const [entry] = this.sentRollbacks.splice(idx, 1);
    entry!.rollback();
  }

  private tick(): void {
    this.flushPending();
    // 第 58 批过期收尾（30 秒节流）：过期任务/审批先落终态行，
    // 下面的状态变化转发在同一 tick 就能把 timeout/expired 发回
    // 对端（expired 以 approved=false 的决定帧发回提问设备）。
    const tickNow = Date.now();
    if (tickNow - this.lastSweepAt >= 30_000) {
      this.lastSweepAt = tickNow;
      try { sweepHubBacklog(this.home, tickNow); } catch (err: unknown) {
        this.opts.onError?.(`Hub 过期收尾失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // 账本超 4MB 就压缩（内部 stat 判阈值，没超是两次 stat 的成本）。
    try { compactHubLedgers(this.home); } catch { /* 压缩失败不挡转发，下轮再试 */ }
    trimMapFifo(this.taskStatus, 5000);
    trimMapFifo(this.approvalStatus, 5000);
    trimSetFifo(this.approvalRequested, 5000);
    // 任务：从别处发来的任务（fromDevice 是发送方的名字）在本机终态了 →
    // 把结果发回对方。
    for (const t of readHubTasks(this.home)) {
      const prev = this.taskStatus.get(t.taskId);
      if (prev === undefined) {
        this.taskStatus.set(t.taskId, t.status);
        continue;
      }
      if (prev === t.status) continue;
      if (t.fromDevice &&
        (t.status === "done" || t.status === "failed" || t.status === "stopped" || t.status === "timeout")) {
        const taskId = t.taskId;
        const advancedTo = t.status;
        const frame: HubFrame = {
          type: "task_result", from: this.opts.device.name, to: resolveDeviceName(this.home, t.fromDevice),
          task_id: taskId, status: t.status, summary: t.resultSummary ?? "",
        };
        // 第 58 批：队列满不推进标记（prev 保持），下一 tick 重排。
        if (!this.canQueueSend(`result:${taskId}`, frame)) {
          this.notifyPendingFull();
          continue;
        }
        this.taskStatus.set(t.taskId, t.status);
        this.queueSend(`result:${taskId}`, frame, {
          // 发送最终失败：标记退回推进前，下一 tick 重新排队。
          rollback: () => {
            if (this.taskStatus.get(taskId) === advancedTo) this.taskStatus.set(taskId, prev);
          },
        });
      } else {
        this.taskStatus.set(t.taskId, t.status);
      }
    }
    // 审批：本机发起、指了通知对象、还没发 → 发审批请求；从别处来的审批
    // 在本机被决定了 → 把决定发回提问的设备。
    for (const a of readHubApprovals(this.home)) {
      const prev = this.approvalStatus.get(a.approvalId);
      if (prev === undefined) {
        this.approvalStatus.set(a.approvalId, a.status);
      } else if (prev !== a.status) {
        if (a.status !== "pending" && a.originDevice !== this.opts.device.id) {
          const approvalId = a.approvalId;
          const advancedTo = a.status;
          const frame: HubFrame = {
            type: "approval_decision", from: this.opts.device.name, to: resolveDeviceName(this.home, a.originDevice),
            approval_id: approvalId, approved: a.status === "approved",
          };
          // 第 58 批：队列满不推进标记，下一 tick 重排（expired 也走
          // 这条，以 approved=false 发回提问设备）。
          if (!this.canQueueSend(`decision:${approvalId}`, frame)) {
            this.notifyPendingFull();
          } else {
            this.approvalStatus.set(a.approvalId, a.status);
            this.queueSend(`decision:${approvalId}`, frame, {
              rollback: () => {
                if (this.approvalStatus.get(approvalId) === advancedTo) this.approvalStatus.set(approvalId, prev);
              },
            });
          }
        } else {
          this.approvalStatus.set(a.approvalId, a.status);
        }
      }
      if (a.status === "pending" && a.originDevice === this.opts.device.id &&
        a.notifyDevice && a.notifyDevice !== this.opts.device.id &&
        !this.approvalRequested.has(a.approvalId)) {
        const approvalId = a.approvalId;
        const notifyDevice = a.notifyDevice;
        const frame: HubFrame = {
          type: "approval_request", from: this.opts.device.name, to: resolveDeviceName(this.home, notifyDevice),
          approval_id: approvalId, task_id: a.taskId, conversation_id: a.conversationId,
          origin_device: this.opts.device.name, tool: a.tool, summary: a.summary, target: a.target,
        };
        // 第 58 批：队列满不登记 approvalRequested 标记，下一 tick 重排。
        if (!this.canQueueSend(`request:${approvalId}`, frame)) {
          this.notifyPendingFull();
        } else {
          this.approvalRequested.add(a.approvalId);
          this.queueSend(`request:${approvalId}`, frame, {
            rollback: () => { this.approvalRequested.delete(approvalId); },
            // hub_approval_sent 等帧真发出去才记，不在排队时假记。
            onSent: () => {
              recordStandaloneEvent(this.home, "hub_approval_sent", { approval_id: approvalId, device_id: notifyDevice });
            },
          });
        }
      }
    }
  }

  private handleFrame(frame: HubFrame): void {
    // 第 44 批：入站落盘失败不吞——stderr 明示，并回一帧带 to 的
    // error nack 给发送方（复用现有 error 形状，旧对端忽略多出的
    // to；旧中继不路由 error，nack 丢失但本地已明示）。发送方收到
    // error 会回滚对应标记重排，不会以为送达了。
    try {
      this.handleFrameInner(frame);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Hub 入站帧落盘失败（${frame.type}，已回 nack）：${message}\n`);
      this.opts.onError?.(`入站帧处理失败（${frame.type}）：${message}`);
      if ((frame.type === "task" || frame.type === "task_result" || frame.type === "approval_request" ||
        frame.type === "approval_decision" || frame.type === "phone_request") && frame.from !== this.opts.device.name) {
        this.client?.send({
          type: "error", from: this.opts.device.name, to: frame.from,
          message: `对方落盘失败，请重发（${frame.type}）`,
        });
      }
    }
  }

  private handleFrameInner(frame: HubFrame): void {
    // 路由按名字（见文件头）：me 是本机的设备名字。
    const me = this.opts.device.name;
    switch (frame.type) {
      case "task": {
        if (frame.to !== me) return;
        // 第 51 批入站 task 两道查：发送方须在本机注册表里（没登记
        // 过的设备不接它的任务）；本机 Remote control 关着只回 info
        // 不接任务（开关现读注册表，hub remote 切换立即生效）。
        // 拒绝时回 error nack 让发送方知道，不静默吞。
        const devices = readHubDevices(this.home);
        const refuse = (reason: string): void => {
          process.stderr.write(`Hub 入站 task 已拒绝（from ${frame.from}）：${reason}\n`);
          this.opts.onError?.(`入站 task 已拒绝（from ${frame.from}）：${reason}`);
          this.client?.send({ type: "error", from: me, to: frame.from, message: `任务被拒绝：${reason}` });
        };
        if (!devices.some((d) => d.name === frame.from)) {
          refuse("发送方不在本机注册表里（先 nyra hub register 登记这台设备）");
          return;
        }
        const selfEntry = devices.find((d) => d.name === me);
        if (!selfEntry || !selfEntry.remoteControl) {
          refuse(`本机设备 ${me} 的 Remote control 关着，只回 info 不接任务（nyra hub remote ${me} on 打开）`);
          return;
        }
        // 第 58 批入站时间钳制：不信发送方时钟——created_at 钳到
        // [接收时刻-15 分钟, 接收时刻+60 秒]（解析不了按接收时刻），
        // deadline 以本机接收时刻起算 15 分钟。此前直接用发送方
        // created_at：报一个未来时间能让任务永不过期占名额，报过去
        // 时间则一落地就 timeout。
        const receivedAt = Date.now();
        const claimedAt = Date.parse(frame.created_at);
        const clampedAt = Number.isFinite(claimedAt)
          ? Math.min(Math.max(claimedAt, receivedAt - HUB_TASK_TIMEOUT_MS), receivedAt + 60_000)
          : receivedAt;
        let task: HubTask;
        try {
          task = createHubTask(this.home, {
            conversationId: frame.conversation_id,
            turnId: frame.turn_id,
            targetDevice: this.opts.device.id,
            text: frame.text,
            startApp: frame.start_app,
            now: clampedAt,
            deadlineBaseAt: receivedAt,
            taskId: frame.task_id,
            fromDevice: frame.from,
          });
        } catch (err: unknown) {
          // 第 58 批准入拒绝走已有拒绝路径（error nack + onError），
          // 不崩会话、不回 task_received；其他落盘错误仍抛给
          // handleFrame 的 nack 兜底。
          if (err instanceof HubBacklogLimitError) {
            refuse(err.message);
            return;
          }
          throw err;
        }
        this.taskStatus.set(task.taskId, task.status);
        this.client?.send({ type: "task_received", from: me, to: frame.from, task_id: task.taskId });
        recordStandaloneEvent(this.home, "hub_task_received", { task_id: task.taskId, device: frame.from });
        return;
      }
      case "task_result": {
        if (frame.to !== me) return;
        // 第 51 批发送方绑定：结果只能由任务的目标设备回传，别的
        // 设备报的结果一律丢弃（防冒充对端把任务标成 done）。
        const task = readHubTasks(this.home).find((t) => t.taskId === frame.task_id);
        if (!task) {
          process.stderr.write(`Hub 入站 task_result 已丢弃（from ${frame.from}）：本地账本里没有任务 ${frame.task_id}\n`);
          return;
        }
        const expectedFrom = resolveDeviceName(this.home, task.targetDevice);
        if (frame.from !== expectedFrom) {
          process.stderr.write(`Hub 入站 task_result 已丢弃：发送方 ${frame.from} 不是任务 ${frame.task_id} 的目标设备 ${expectedFrom}\n`);
          return;
        }
        const updated = applyHubTaskResult(this.home, frame.task_id, frame.status, frame.summary);
        if (updated) this.taskStatus.set(updated.taskId, updated.status);
        return;
      }
      case "approval_request": {
        if (frame.to !== me) return;
        const existing = readHubApprovals(this.home).find((a) => a.approvalId === frame.approval_id);
        if (existing) return;
        let approval;
        try {
          approval = requestHubApproval(this.home, {
            approvalId: frame.approval_id,
            taskId: frame.task_id,
            conversationId: frame.conversation_id,
            // 第 51 批：origin 强制为帧的真实发送方，覆盖自报的
            // origin_device——决定只能回到发问的那台设备，不能被
            // 自报字段改道到别的设备。
            originDevice: frame.from,
            tool: frame.tool,
            summary: frame.summary,
            target: frame.target,
            notifyDevice: null,
          });
        } catch (err: unknown) {
          // 第 58 批准入拒绝：回 error nack 给提问设备 + onError
          // 明示，不崩会话；其他落盘错误仍抛给 handleFrame 兜底。
          if (err instanceof HubBacklogLimitError) {
            process.stderr.write(`Hub 入站 approval_request 已拒绝（from ${frame.from}）：${err.message}\n`);
            this.opts.onError?.(`入站 approval_request 已拒绝（from ${frame.from}）：${err.message}`);
            this.client?.send({ type: "error", from: me, to: frame.from, message: `审批被拒绝：${err.message}` });
            return;
          }
          throw err;
        }
        this.approvalStatus.set(approval.approvalId, approval.status);
        recordStandaloneEvent(this.home, "hub_approval_received", { approval_id: approval.approvalId, device: frame.from });
        return;
      }
      case "approval_decision": {
        if (frame.to !== me) return;
        // 第 51 批发送方绑定：决定只能由审批的通知对象（账本
        // notifyDevice）作出，别的设备替它批/拒一律丢弃。账本里
        // 没有这张审批、或没指通知对象（本地审批/收到的审批），
        // 入站决定无从核对，同样丢弃。
        const approval = readHubApprovals(this.home).find((a) => a.approvalId === frame.approval_id);
        if (!approval || !approval.notifyDevice) {
          process.stderr.write(`Hub 入站 approval_decision 已丢弃（from ${frame.from}）：本地账本里没有可核对的审批 ${frame.approval_id}\n`);
          return;
        }
        const expectedFrom = resolveDeviceName(this.home, approval.notifyDevice);
        if (frame.from !== expectedFrom) {
          process.stderr.write(`Hub 入站 approval_decision 已丢弃：发送方 ${frame.from} 不是审批 ${frame.approval_id} 的通知对象 ${expectedFrom}\n`);
          return;
        }
        const decided = decideHubApproval(this.home, frame.approval_id, frame.approved, frame.from);
        if (decided) this.approvalStatus.set(decided.approvalId, decided.status);
        return;
      }
      case "phone_request": {
        // 手机主动发来的帧（配对确认 / 交接 Done / 服务状态）：交给调用方
        // 处理，处理完把回帧发回手机；不是发给本机的不理。
        if (frame.to !== me) return;
        const reply = this.opts.onPhoneRequest?.(frame) ?? null;
        if (reply) this.client?.send(reply);
        return;
      }
      case "error": {
        // 中继报错（对方不在线等）或对端 nack：回滚最近一条相关帧的
        // 标记，下一 tick 重新排队，不把没送到的状态变化吞掉。
        this.rollbackLastSent(frame.from);
        this.opts.onError?.(`${frame.from === "relay" ? "中继" : frame.from}：${frame.message}`);
        return;
      }
      default:
        return;
    }
  }
}
