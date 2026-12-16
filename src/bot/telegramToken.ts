// src/bot/telegramToken.ts — Telegram token 解析：第 5 批。
//
// 三来源（原来就有）：环境变量 TELEGRAM_BOT_TOKEN → 密码箱同名条目 →
// 同名文件。顺序不变。
//
// 第四来源（第 5 批新增）：连接器。测试 bot @crazy_nyra_bot 的真 token
// 只存在 Muse 的连接器库（custom.telegram）里，不可读出原文。Nyra 运行
// 时想要用它，只能走 authd 的 surrogate 交换：向 authd 要一个
// hsurr: 占位符放进 URL 路径，出口代理把它换成真 token。占位符本身
// 不是真 token，但仍按敏感值对待：只在内存里，绝不写盘、不进日志、
// 不回显、不参与任何错误文案。
//
// 这条路只在有 authd 的环境里能走（Muse 运行时）；用户自己的机器上
// 没有 authd，走原来的三来源——token 由用户在 @BotFather 拿到后按
// docs/channels.md §5.4 存进去（环境变量、密码箱或文件）。
//
// 关键坑（2026-12-09 实测）：占位符必须不经 percent-encoding 直接放进
// URL 路径（":" 不编码），否则代理认不出、Telegram 回 404。
// TelegramAdapter 的 url() 是模板拼接、不编码，正好符合；不要对它再包
// 一层 encode。
import { connect } from "node:net";
import { getFileKey, getFileKeyAsync, maskKey } from "../keystore.ts";
import { getCredential, getCredentialAsync } from "../vault.ts";

export const TELEGRAM_TOKEN_ENV = "TELEGRAM_BOT_TOKEN";
export const TELEGRAM_TOKEN_KEY = "TELEGRAM_BOT_TOKEN";
/** 连接器库里的凭证名（见 ~/workspace/custom-connectors/custom.telegram/）。 */
export const TELEGRAM_CONNECTOR_NAME = "custom.telegram";
export const AUTHD_SOCKET_DEFAULT = "/run/hatch/auth/authd.sock";
export const AUTHD_SURROGATE_PATH = "/v1/credentials/surrogate";

export type TelegramTokenSource = "env" | "vault" | "file" | "connector" | "missing";

/** authd 的 socket 路径：环境变量优先，默认 /run/hatch/auth/authd.sock。 */
export function authdSocketPath(): string {
  const env = process.env["JARVIS_AUTHD_SOCK"];
  return env && env.trim() ? env.trim() : AUTHD_SOCKET_DEFAULT;
}

/** config 里 bot.telegram.token_source 是不是 "connector"。 */
export function telegramTokenSourceFromConfig(config: Record<string, unknown>): "connector" | null {
  const raw = (config as Record<string, unknown>)["bot"];
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const tg = b["telegram"] && typeof b["telegram"] === "object" && !Array.isArray(b["telegram"])
    ? (b["telegram"] as Record<string, unknown>)
    : {};
  return tg["token_source"] === "connector" ? "connector" : null;
}

/**
 * 向 authd 要一个 surrogate（POST /v1/credentials/surrogate）。
 * 只认 url_path_segment 的 placement（Telegram 的 token 在 URL 路径里）；
 * 其他 placement 直接拒绝，不静默用错位置的凭证。
 * 抛出的错误只说原因，不含 surrogate 值。
 */
export async function fetchConnectorSurrogate(
  credentialName: string = TELEGRAM_CONNECTOR_NAME,
  opts?: { socketPath?: string; timeoutMs?: number },
): Promise<string> {
  const socketPath = opts?.socketPath ?? authdSocketPath();
  const timeoutMs = opts?.timeoutMs ?? 5000;
  const body = JSON.stringify({ name: credentialName });
  const request = [
    `POST ${AUTHD_SURROGATE_PATH} HTTP/1.1`,
    "Host: authd.local",
    "Content-Type: application/json",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
    "",
    "",
  ].join("\r\n") + body;
  let raw: string;
  try {
    raw = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const conn = connect(socketPath);
      const timer = setTimeout(() => {
        conn.destroy(new Error("authd surrogate 请求超时"));
      }, timeoutMs);
      conn.on("connect", () => conn.write(request));
      conn.on("data", (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
      conn.on("end", () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString("utf-8"));
      });
      conn.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  } catch (err) {
    throw new Error(
      `拿不到连接器凭证（authd ${socketPath} 不可用：${err instanceof Error ? err.message : String(err)}；连接器来源只在有 authd 的环境里能用，用户机器上请走环境变量/密码箱/文件）`,
    );
  }
  const sep = raw.indexOf("\r\n\r\n");
  if (sep < 0) throw new Error("authd 返回了无法解析的响应");
  const statusLine = raw.slice(0, raw.indexOf("\r\n"));
  const status = Number(statusLine.split(" ")[1]);
  const text = raw.slice(sep + 4);
  if (status !== 200) throw new Error(`authd 拒绝了 surrogate 请求（HTTP ${status}）`);
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("authd 返回的不是 JSON");
  }
  const creds = (payload as { credentials?: unknown }).credentials;
  if (!Array.isArray(creds)) throw new Error("authd 返回里没有 credentials");
  const entry = creds.find(
    (c): c is Record<string, unknown> =>
      !!c && typeof c === "object" && (c as Record<string, unknown>)["name"] === "access_token",
  );
  if (!entry) throw new Error(`连接器 ${credentialName} 里没有 access_token 条目`);
  const surrogate = entry["surrogate"];
  if (typeof surrogate !== "string" || !surrogate.startsWith("hsurr:")) {
    throw new Error("authd 没给回有效的 surrogate");
  }
  const placement = entry["placement"];
  if (
    !placement ||
    typeof placement !== "object" ||
    typeof (placement as Record<string, unknown>)["url_path_segment"] !== "string"
  ) {
    throw new Error("连接器凭证不是 url_path_segment 放置方式，Telegram 用不了");
  }
  return surrogate;
}

/** 同步解析：环境变量 → 密码箱 → 文件（原来的三来源，顺序不变）。 */
export function resolveTelegramToken(home: string): {
  token: string | null;
  source: "env" | "vault" | "file" | "missing";
} {
  const env = process.env[TELEGRAM_TOKEN_ENV];
  if (env && env.trim()) return { token: env.trim(), source: "env" };
  const vaultToken = getCredential(TELEGRAM_TOKEN_KEY, home);
  if (vaultToken) return { token: vaultToken, source: "vault" };
  const file = getFileKey(TELEGRAM_TOKEN_KEY, home);
  if (file) return { token: file, source: "file" };
  return { token: null, source: "missing" };
}

/**
 * 异步解析（含连接器来源）：config 的 bot.telegram.token_source 是
 * "connector" 时走 authd 交换，拿回 surrogate 当 token（source 记
 * "connector"）；否则走原来的三来源。只给异步路径用（bot start、
 * 网关 start）；status/health 显示用 describeTelegramTokenAsync
 * （第 89 批双生）/ 同步 describeTelegramToken，都不做网络请求。
 */
export async function resolveTelegramTokenAsync(
  home: string,
  config?: Record<string, unknown>,
): Promise<{ token: string | null; source: TelegramTokenSource }> {
  if (config && telegramTokenSourceFromConfig(config) === "connector") {
    const surrogate = await fetchConnectorSurrogate();
    return { token: surrogate, source: "connector" };
  }
  // 第 87 批：三来源 async 版不再回落同步 resolveTelegramToken
  // （密码箱走 getCredentialAsync；顺序/口径与同步版逐字一致）。
  // 第 92 批：文件来源同步小读切 getFileKeyAsync，整链真 async。
  const env = process.env[TELEGRAM_TOKEN_ENV];
  if (env && env.trim()) return { token: env.trim(), source: "env" };
  const vaultToken = await getCredentialAsync(TELEGRAM_TOKEN_KEY, home);
  if (vaultToken) return { token: vaultToken, source: "vault" };
  const file = await getFileKeyAsync(TELEGRAM_TOKEN_KEY, home);
  if (file) return { token: file, source: "file" };
  return { token: null, source: "missing" };
}

/**
 * 同步描述 token 状态（status/health 显示用，不做网络请求）：
 * 连接器来源时只说“已配置（连接器，启动时交换）”，不去拿 surrogate，
 * 也不回显任何与凭证有关的值。第 89 批登记、第 90 批收口：
 * 同步公开兼容面——handleBotStatus 生产路径已切
 * handleBotStatusAsync（内部走 describeTelegramTokenAsync），
 * 同步版只剩同步 handleBotStatus 兼容面内部一处；删除须先确认
 * 无外部同步调用方。
 */
export function describeTelegramToken(
  home: string,
  config?: Record<string, unknown>,
): { present: boolean; source: TelegramTokenSource; detail: string } {
  if (config && telegramTokenSourceFromConfig(config) === "connector") {
    return {
      present: true,
      source: "connector",
      detail: `已配置（连接器 ${TELEGRAM_CONNECTOR_NAME}，启动时交换，不回显）`,
    };
  }
  const r = resolveTelegramToken(home);
  return {
    present: r.token !== null,
    source: r.source,
    detail: r.token ? `已配置（${r.source}，${maskKey(r.token)}）` : "未配置",
  };
}

/**
 * describeTelegramToken 的 async 等价（第 89 批，88 批残余收口）：
 * 连接器来源同样只报已配置、绝不交换 surrogate、不做网络请求；
 * 其余三来源走 env → getCredentialAsync → 文件（第 92 批起文件走
 * getFileKeyAsync，与 resolveTelegramTokenAsync 同款），present/source/
 * detail 文案与同步版逐字一致。channels status/health 与 bot
 * 单渠道 status 的 async 路径用这个，不再回落同步显示面。
 */
export async function describeTelegramTokenAsync(
  home: string,
  config?: Record<string, unknown>,
): Promise<{ present: boolean; source: TelegramTokenSource; detail: string }> {
  if (config && telegramTokenSourceFromConfig(config) === "connector") {
    return {
      present: true,
      source: "connector",
      detail: `已配置（连接器 ${TELEGRAM_CONNECTOR_NAME}，启动时交换，不回显）`,
    };
  }
  const env = process.env[TELEGRAM_TOKEN_ENV];
  if (env && env.trim()) {
    const token = env.trim();
    return { present: true, source: "env", detail: `已配置（env，${maskKey(token)}）` };
  }
  const vaultToken = await getCredentialAsync(TELEGRAM_TOKEN_KEY, home);
  if (vaultToken) {
    return { present: true, source: "vault", detail: `已配置（vault，${maskKey(vaultToken)}）` };
  }
  const file = await getFileKeyAsync(TELEGRAM_TOKEN_KEY, home);
  if (file) {
    return { present: true, source: "file", detail: `已配置（file，${maskKey(file)}）` };
  }
  return { present: false, source: "missing", detail: "未配置" };
}
