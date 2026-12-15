// src/secretScrub.ts — 统一脱敏（叶模块，不 import 任何本仓模块，防循环导入）。
//
// 背景：此前各处各抄一份脱敏正则（runs.redact、editorBridge、modelSwitch、
// quotaHandoff、shadowRun、telemetry、memoryGate），口径不一：有的只认
// sk-/Bearer，有的只认 ≥32 字长串，password=…、JWT、URL 里的 user:pass、
// 验证码这类形态多半漏网。本模块是唯一实现，各调用方只保留自己的
// 截断 / home 替换 / 丢弃口径，形态识别一律走这里。
//
// 口径：
//   - 已知密钥值（调用方手里有真值时传入）长度 ≥6 的精确整串替换；
//   - 形态正则只盖“像密钥”的部分，赋值形态保留键名只盖值
//     （password=[已隐藏]），方便看日志的人知道这里原本是什么；
//   - 普通哈希 / ID / git SHA / UUID 不盖：没有 ≥32 字 blanket 规则
//     （那是 runs.redact 的旧口径，在 runs 里单独保留，不进本模块）；
//   - 占位与字面量不盖：password=null、password=[已隐藏] 原样保留，
//     免得把“没设密码”误报成“设了但藏起来了”。

/** 脱敏占位符：所有形态统一换成它。 */
export const SCRUB_PLACEHOLDER = "[已隐藏]";
/** scrubSecretValue 递归深度封顶（防环与超深结构把栈打爆）。 */
export const SCRUB_MAX_DEPTH = 8;
/** safeUrlForLog 解析失败时原文截断上限（字符）。 */
const SAFE_URL_MAX_CHARS = 200;

// ---- 形态正则 ------------------------------------------------------------
// 全部带 g 只用于 String.replace（replace 会重置 lastIndex）；
// detectSecretKind 需要逐个 exec 时用 freshRe 克隆一份非全局的。

/** PEM 私钥块整块（无 END 时盖到文末：宁可多盖，不漏半块私钥）。 */
const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
/** detect 用：只认 BEGIN 行（块不完整也算命中）。 */
const PEM_PRIVATE_KEY_BEGIN_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

/** URL userinfo：https://user:pass@host 只盖 pass，user 与 host 保留。 */
const URL_USERINFO_RE = /(:\/\/[^\s/:@]+:)([^\s/@]+)(@)/g;

/** Authorization: Bearer/Bot/Basic/Token <值>：保留 scheme 只盖值。 */
const AUTH_HEADER_RE = /\b(authorization\s*:\s*)(bearer|bot|basic|token)(\s+)[A-Za-z0-9._~+/=-]+/gi;
/** 裸 Bearer <值>（不在 Authorization 头里也盖）。 */
const BARE_BEARER_RE = /\b(bearer)(\s+)[A-Za-z0-9._~+/=-]{4,}/gi;
/** detect 用：Bearer 值至少 8 字，免得正文里“Bearer token”这类说法误报。 */
const BEARER_DETECT_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i;

/** Cookie / Set-Cookie 头：整行都是凭据，盖到行尾。 */
const COOKIE_HEADER_RE = /(?<![A-Za-z0-9_-])(set-cookie|cookie)(\s*:\s*)[^\r\n]+/gi;

/**
 * 命令行 flag：--token / --api-key / --password 等，空格或 = 分隔。
 * 只列明确是密钥的 flag；--key / --secret 这类常指文件或名字，不在此列。
 */
const CLI_FLAG_RE =
  /(?<![A-Za-z0-9_-])(--(?:password|passwd|passphrase|pwd|api[-_]?key|access[-_]?token|auth[-_]?token|client[-_]?secret|token))(\s*=\s*|\s+)("[^"\n]*"|'[^'\n]*'|(?!--)[^\s,;&"'<>\]}#|`]+)/gi;

/**
 * 赋值形态的键名表。键名前可带 _/- 分隔的前缀段（client_secret、
 * my-api-key、refresh_token 都靠前缀段 + 表内键名命中）；
 * 前缀段要求带分隔符，所以 monkey / keyboard 这类词不会误命中 key。
 */
const ASSIGN_KEY_SRC =
  "(?:passphrase|password|passwd|pwd|client[_-]?secret|access[_-]?token|auth[_-]?token|api[_-]?key|apikey|credentials?|authorization|secret|cookie|token|key)";
/**
 * 赋值：password=值 / "password": "值" / ?key=值&x=1 都在此列。
 * 捕获组：1=键名前引号 2=完整键名 3=键名后引号 4=分隔符（含空格）5=值。
 * 值分带引号与裸值两形；裸值到空白与 ,;&"'<>\]}#|` 为止
 * （& 停住保住 URL query 的其余参数，# 停住保住 fragment）。
 */
const ASSIGN_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(["'\`]?)((?:[A-Za-z0-9]+[_-])*(?:${ASSIGN_KEY_SRC}))(["'\`]?)(\\s*[:=]\\s*)("[^"\\n]*"|'[^'\\n]*'|[^\\s,;&"'<>\\]}#|\`]+)`,
  "gi",
);

/** 关键词空格形态：token <长值> / password <长值>（无赋值号的日志写法）。
 * 值至少 16 字，避免误伤 "token count" 类正文。 */
const KEYWORD_SPACE_RE = /\b(token|password|passwd|secret|api[_-]?key)(\s+)([A-Za-z0-9._~+/=-]{16,})/gi;

/** JWT 三段：eyJ 开头（{"alg"… 的 base64url）或三段都很长的 base64url。 */
const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b|\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g;
/** GitHub token：ghp_/gho_/ghu_/ghs_/ghr_ 与细粒度 github_pat_。 */
const GITHUB_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}\b|\bgithub_pat_[A-Za-z0-9_]{8,}\b/g;
/** AWS access key id（AKIA 长期 / ASIA 临时）。 */
const AWS_KEY_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
/** Slack token：xoxb-/xoxp-/xoxa-/xoxr-/xoxs-。 */
const SLACK_TOKEN_RE = /\bxox[baprs]-[A-Za-z0-9-]{6,}\b/g;
/** sk- / xai- 开头的 API Key（sk-proj-、sk-ant- 也在此列）。 */
const SK_KEY_RE = /\b(?:sk|xai)-[A-Za-z0-9][A-Za-z0-9_-]{3,}\b/g;
/** Google API Key：AIza + 至少 20 字。 */
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;

/**
 * 验证码：关键词附近 4–8 位数字（关键词在前或在后都盖，
 * 中间最多隔 24 个非数字字符；数字串本身更长时不盖，避免误伤订单号）。
 */
const CODE_KEYWORD_SRC =
  "(?:验证码|校验码|动态码|短信码|\\bverification[\\s_-]?code\\b|\\bone[- ]time\\s+(?:code|password|passcode)\\b|\\bpasscode\\b|\\botp(?:[_-]?code)?\\b)";
// 间隔不跨句读标点、不跨已脱敏占位符，免得“验证码已发送，订单123456”
// 把订单号盖掉，或二次脱敏时隔着占位符盖到后面的数字。
const CODE_GAP_SRC = "((?:(?!\\[已隐藏\\])[^0-9\\r\\n,.;!?，。；！？]){0,24}?)";
const CODE_AFTER_KEYWORD_RE = new RegExp(`(${CODE_KEYWORD_SRC})${CODE_GAP_SRC}(?<!\\d)(\\d{4,8})(?!\\d)`, "gi");
const CODE_BEFORE_KEYWORD_RE = new RegExp(`(?<!\\d)(\\d{4,8})(?!\\d)${CODE_GAP_SRC}(${CODE_KEYWORD_SRC})`, "gi");

/** 不是真值的字面量：赋值到这些值不盖（没设就是没设）。 */
const NON_SECRET_LITERALS = new Set([
  "", "null", "true", "false", "undefined", "none", "nil", "nan",
  SCRUB_PLACEHOLDER, "<redacted>", "redacted",
  // 裸值正则不含 ]，已脱敏的 [已隐藏] 会被匹配成 "[已隐藏"，同样不重复盖。
  SCRUB_PLACEHOLDER.slice(0, -1),
]);

function isNonSecretLiteral(rawValue: string): boolean {
  const inner = rawValue.length >= 2 && (rawValue.startsWith('"') || rawValue.startsWith("'"))
    ? rawValue.slice(1, -1)
    : rawValue;
  return NON_SECRET_LITERALS.has(inner.toLowerCase()) || /^\*+$/.test(inner);
}

/** 带引号的值保留引号只盖里面；裸值整段换占位符。 */
function maskValue(rawValue: string): string {
  if (rawValue.length >= 2 && (rawValue.startsWith('"') || rawValue.startsWith("'"))) {
    return `${rawValue[0]}${SCRUB_PLACEHOLDER}${rawValue[0]}`;
  }
  return SCRUB_PLACEHOLDER;
}

/**
 * 文本脱敏：已知值精确替换 + 形态正则。普通哈希/ID/git SHA/UUID 不盖。
 * knownValues 是调用方手里的真密钥值，长度 <6 的不替换
 * （太短的串在正文里到处都是，整串替换会把正常文本打成筛子）。
 */
export function scrubSecretText(text: string, knownValues?: readonly string[]): string {
  if (typeof text !== "string" || !text) return text;
  let s = text;
  if (knownValues && knownValues.length) {
    const known = [...new Set(knownValues.filter((v) => typeof v === "string" && v.length >= 6))]
      .sort((a, b) => b.length - a.length);
    for (const v of known) {
      if (v !== SCRUB_PLACEHOLDER) s = s.split(v).join(SCRUB_PLACEHOLDER);
    }
  }
  s = s.replace(PEM_PRIVATE_KEY_RE, SCRUB_PLACEHOLDER);
  s = s.replace(URL_USERINFO_RE, `$1${SCRUB_PLACEHOLDER}$3`);
  // Authorization 头先于赋值：否则 authorization 的值会被当成 "Bearer" 盖掉，
  // 真正的 token 反而留在后面。
  s = s.replace(AUTH_HEADER_RE, `$1$2$3${SCRUB_PLACEHOLDER}`);
  s = s.replace(BARE_BEARER_RE, `$1$2${SCRUB_PLACEHOLDER}`);
  s = s.replace(COOKIE_HEADER_RE, `$1$2${SCRUB_PLACEHOLDER}`);
  s = s.replace(CLI_FLAG_RE, (m, flag: string, sep: string, value: string) =>
    isNonSecretLiteral(value) ? m : `${flag}${sep}${maskValue(value)}`);
  s = s.replace(ASSIGN_RE, (m, q1: string, key: string, q2: string, sep: string, value: string, offset: number, whole: string) => {
    if (isNonSecretLiteral(value)) return m;
    // Authorization: Bearer [已隐藏] 里 Bearer 是 scheme 不是值：
    // 真值已在前面盖掉，这里再盖 scheme 只会把日志打糊。
    if (/^(?:bearer|bot|basic|token)$/i.test(value)
      && whole.slice(offset + m.length).startsWith(` ${SCRUB_PLACEHOLDER}`)) return m;
    return `${q1}${key}${q2}${sep}${maskValue(value)}`;
  });
  s = s.replace(KEYWORD_SPACE_RE, `$1$2${SCRUB_PLACEHOLDER}`);
  s = s.replace(JWT_RE, SCRUB_PLACEHOLDER);
  s = s.replace(GITHUB_TOKEN_RE, SCRUB_PLACEHOLDER);
  s = s.replace(AWS_KEY_RE, SCRUB_PLACEHOLDER);
  s = s.replace(SLACK_TOKEN_RE, SCRUB_PLACEHOLDER);
  s = s.replace(SK_KEY_RE, SCRUB_PLACEHOLDER);
  s = s.replace(GOOGLE_KEY_RE, SCRUB_PLACEHOLDER);
  s = s.replace(CODE_AFTER_KEYWORD_RE, `$1$2${SCRUB_PLACEHOLDER}`);
  s = s.replace(CODE_BEFORE_KEYWORD_RE, `${SCRUB_PLACEHOLDER}$2$3`);
  return s;
}

/**
 * 日志用 URL：只留 scheme + host + path，剥 userinfo 与 query/fragment
 * （query 里常带 key/access_token，userinfo 里带密码）。
 * 解析失败时对原文过脱敏并截断，不原样回显。
 */
export function safeUrlForLog(url: string): string {
  try {
    const u = new URL(url);
    return scrubSecretText(`${u.protocol}//${u.host}${u.pathname}`);
  } catch {
    const s = scrubSecretText(typeof url === "string" ? url : String(url ?? ""));
    return s.length > SAFE_URL_MAX_CHARS ? `${s.slice(0, SAFE_URL_MAX_CHARS - 1)}…` : s;
  }
}

// ---- 结构化值脱敏 --------------------------------------------------------

/** 键名末段命中即算密钥键（access_token、api_key、client_secret 都靠末段）。 */
const SECRET_KEY_LAST = new Set([
  "password", "passwd", "pwd", "passphrase", "secret", "cookie",
  "credential", "credentials", "token", "key", "apikey",
  "authorization", "auth", "otp",
]);
/** 键名任一段命中即算（password_hash、cookie_header、secret_value）。 */
const SECRET_KEY_ANYWHERE = new Set([
  "password", "passwd", "pwd", "passphrase", "secret", "cookie",
  "credential", "credentials", "authorization",
]);
/** 元数据后缀：token_count / password_length / api_key_id 不是密钥本身。 */
const METADATA_SUFFIX = new Set([
  "count", "length", "len", "size", "exists", "set", "required",
  "enabled", "disabled", "policy", "expiry", "expires", "age",
  "days", "minutes", "seconds", "format", "type", "mode", "id", "name",
]);

function keySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * 对象键名是不是密钥键：按 _/-/驼峰分段判断，monkey / keyboard 不命中，
 * has_password / token_count 这类布尔与计数键不命中。
 */
export function isSecretKeyName(key: string): boolean {
  const segments = keySegments(key);
  if (!segments.length) return false;
  const first = segments[0]!;
  const last = segments[segments.length - 1]!;
  if (segments.length > 1 && (first === "has" || first === "is" || first === "can" || first === "should")) return false;
  if (segments.length > 1 && METADATA_SUFFIX.has(last)) return false;
  if (SECRET_KEY_LAST.has(last)) return true;
  if (segments.some((seg) => SECRET_KEY_ANYWHERE.has(seg))) return true;
  // token_hash / key_hash：哈希值本身也敏感。
  if (last === "hash" && segments.some((seg) => seg === "token" || seg === "key")) return true;
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scrubValueInner(
  value: unknown,
  knownValues: readonly string[] | undefined,
  depth: number,
  seen: Set<object>,
): unknown {
  if (typeof value === "string") return scrubSecretText(value, knownValues);
  if (Array.isArray(value)) {
    if (depth >= SCRUB_MAX_DEPTH || seen.has(value)) return "[已截断]";
    seen.add(value);
    const out = value.map((item) => scrubValueInner(item, knownValues, depth + 1, seen));
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (depth >= SCRUB_MAX_DEPTH || seen.has(value)) return "[已截断]";
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // 密钥键的值整项替换（不管是字符串、数字还是嵌套对象）；
      // null/undefined/空串保留原样——没设就是没设。
      out[k] = isSecretKeyName(k) && v !== null && v !== undefined && v !== ""
        ? SCRUB_PLACEHOLDER
        : scrubValueInner(v, knownValues, depth + 1, seen);
    }
    seen.delete(value);
    return out;
  }
  return value;
}

/**
 * 结构化值脱敏：递归处理 string / array / plain object，
 * 密钥键的值整项替换，其余字符串过 scrubSecretText。
 * 深度封顶 SCRUB_MAX_DEPTH 且防环；不改动入参，非 plain object 原样返回。
 */
export function scrubSecretValue(value: unknown, knownValues?: readonly string[]): unknown {
  return scrubValueInner(value, knownValues, 0, new Set());
}

// ---- 种类检测（只报种类，不回显原文） ------------------------------------

/** detectSecretKind 的种类名（memoryGate 的种类表与此一致）。 */
export type SecretKind =
  | "sk-key"
  | "private-key"
  | "bearer-token"
  | "authorization-header"
  | "password-assignment"
  | "secret-assignment"
  | "jwt"
  | "aws-access-key"
  | "github-token"
  | "slack-token"
  | "google-api-key"
  | "url-userinfo"
  | "verification-code";

function freshRe(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.replace("g", ""));
}

function assignmentKind(key: string): SecretKind {
  return /pass(word|wd|phrase)?|pwd/i.test(key) ? "password-assignment" : "secret-assignment";
}

/**
 * 文本里是否含密钥类内容，形态与 scrubSecretText 一致；
 * 只返回种类名，绝不回显匹配到的原文。赋值形态要求值至少 4 字
 * （裸 token/key 键要求至少 8 字），免得正文里随口一句 key: 说明误报。
 */
export function detectSecretKind(text: string): SecretKind | null {
  if (typeof text !== "string" || !text) return null;
  if (PEM_PRIVATE_KEY_BEGIN_RE.test(text)) return "private-key";
  if (freshRe(SK_KEY_RE).test(text)) return "sk-key";
  if (freshRe(GITHUB_TOKEN_RE).test(text)) return "github-token";
  if (freshRe(AWS_KEY_RE).test(text)) return "aws-access-key";
  if (freshRe(SLACK_TOKEN_RE).test(text)) return "slack-token";
  if (freshRe(GOOGLE_KEY_RE).test(text)) return "google-api-key";
  if (freshRe(JWT_RE).test(text)) return "jwt";
  if (BEARER_DETECT_RE.test(text)) return "bearer-token";
  if (freshRe(AUTH_HEADER_RE).test(text)) return "authorization-header";
  if (freshRe(URL_USERINFO_RE).test(text)) return "url-userinfo";
  if (freshRe(COOKIE_HEADER_RE).test(text)) return "secret-assignment";
  const flagRe = new RegExp(CLI_FLAG_RE.source, "gi");
  for (let m = flagRe.exec(text); m; m = flagRe.exec(text)) {
    if (!isNonSecretLiteral(m[3]!) && m[3]!.replace(/^["']|["']$/g, "").length >= 4) {
      return assignmentKind(m[1]!);
    }
  }
  const assignRe = new RegExp(ASSIGN_RE.source, "gi");
  for (let m = assignRe.exec(text); m; m = assignRe.exec(text)) {
    const key = m[2]!;
    const value = m[5]!;
    if (isNonSecretLiteral(value)) continue;
    const inner = value.replace(/^["']|["']$/g, "");
    const bareGenericKey = /^(?:token|key)$/i.test(key);
    if (inner.length >= (bareGenericKey ? 8 : 4)) return assignmentKind(key);
  }
  if (freshRe(CODE_AFTER_KEYWORD_RE).test(text) || freshRe(CODE_BEFORE_KEYWORD_RE).test(text)) {
    return "verification-code";
  }
  return null;
}
