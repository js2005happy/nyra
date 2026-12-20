// src/pluginPin.ts — 插件/市场 commit pin 与内容哈希钉住（第 72 批）。
//
//    预留字段一律标 reserved-unverified，任何路径不得据它放行。
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";

/** git commit SHA：sha1 仓库 40 位、sha256 仓库 64 位小写 hex。 */
export const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** sha256 摘要（树哈希/文件哈希）：64 位小写 hex。 */
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** 归一化 commit SHA（去空白、转小写）；形状不对回 null，不硬猜。 */
export function normalizeCommitSha(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return COMMIT_SHA_RE.test(v) ? v : null;
}

/** 归一化 sha256 摘要；形状不对回 null。 */
export function normalizeSha256Hex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return SHA256_HEX_RE.test(v) ? v : null;
}

/** 短显 commit/哈希（事件与摘要里用；全长在账本里）。 */
export function shortPin(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "";
}

/** 文件哈希清单的树哈希：相对路径与每文件 sha256 排序后摘要。 */
export function treeHashOfFiles(files: Record<string, string>): string {
  const h = createHash("sha256");
  for (const rel of Object.keys(files).sort()) h.update(`${rel}\0${files[rel]}\n`);
  return h.digest("hex");
}

/** 签名预留字段（第 72 批登记）：只记形状，不验、不信。 status 恒为 reserved-unverified——真签名体系（信任根、钥匙分发、 */
export interface SignaturePin {
  status: "reserved-unverified";
  algorithm?: string | undefined;
  key_id?: string | undefined;
  signature?: string | undefined;
}

/** 清洗账本里读回的签名预留字段：形状不对整字段丢弃，status 强制回预留态。 */
export function sanitizeSignaturePin(value: unknown): SignaturePin | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const out: SignaturePin = { status: "reserved-unverified" };
  if (typeof v["algorithm"] === "string" && v["algorithm"].length <= 64) out.algorithm = v["algorithm"];
  if (typeof v["key_id"] === "string" && v["key_id"].length <= 128) out.key_id = v["key_id"];
  if (typeof v["signature"] === "string" && v["signature"].length <= 4096) out.signature = v["signature"];
  return out;
}

/** commit pin 记录（落插件锁定文件 / 市场账本）。 */
export interface CommitPin {
  commit: string;
  source_kind: "git" | "local";
  pinned_at: string;
}

export type CommitPinVerdict =
  /** 无旧 pin：首次记录（actual 为 null 时不记 pin，本地非 git 来源）。 */
  | { action: "record"; commit: string | null }
  /** 实际 commit 与 pin 一致。 */
  | { action: "match"; commit: string }
  /** 显式确认路径放行：pin 更新到实际 commit（actual 为 null 表示 pin 被清掉）。 */
  | { action: "update"; previous: string; commit: string | null }
  /** 不一致且无显式确认：拒绝（fail-closed）。 */
  | { action: "reject"; previous: string; commit: string | null; reason: string };

export interface CommitPinOpts {
  /** --force：用户显式决定，放行 pin 更新/清除。 */
  force?: boolean | undefined;
  /** 显式更新 pin（API 调用方已向用户确认过新 commit）。 */
  updatePin?: boolean | undefined;
  /** 预览/确认绑定：调用方已把预览摘要给用户确认、且内容树哈希在 */
  previewConfirmed?: boolean | undefined;
  /** 预览时看到的 commit：与实际不一致说明确认后来源又变了，拒绝。 */
  expectedCommit?: string | null | undefined;
}

/** commit pin 判定（纯函数）： - expectedCommit 给了就必须与实际相等（确认后被换内容即拒绝， */
export function decideCommitPin(
  previous: string | null | undefined,
  actual: string | null | undefined,
  opts?: CommitPinOpts,
): CommitPinVerdict {
  const prev = normalizeCommitSha(previous ?? null);
  const act = normalizeCommitSha(actual ?? null);
  if (opts?.expectedCommit !== undefined) {
    const expected = normalizeCommitSha(opts.expectedCommit);
    if (expected !== act) {
      return {
        action: "reject",
        previous: prev ?? "",
        commit: act,
        reason: `来源 commit 与确认预览时不一致（预览 ${expected ?? "无"}，实际 ${act ?? "无"}），拒绝安装；请重新预览确认`,
      };
    }
  }
  if (!prev) return { action: "record", commit: act };
  if (act === prev) return { action: "match", commit: prev };
  if (opts?.force || opts?.updatePin || opts?.previewConfirmed) {
    return { action: "update", previous: prev, commit: act };
  }
  return {
    action: "reject",
    previous: prev,
    commit: act,
    reason: act
      ? `来源 commit 已变（pin ${prev}，实际 ${act}），拒绝静默更新 pin；确认新版请走预览确认流程，或加 --force 显式更新 pin`
      : `已 pin commit ${prev}，但新来源解析不出 commit（非 git 来源），拒绝悄悄清掉 pin；确认要换来源请加 --force`,
  };
}

// ---- 第 78 批：按 pin SHA 拉回旧版 + 市场源 refresh 漂移判定 ----
//
export type PinnedFetchVerdict =
  | { action: "ok"; commit: string }
  | { action: "reject"; reason: string };

/** 按 pin SHA 拉取的判定（纯函数）：请求 SHA 形状不对直接拒绝 */
export function decidePinnedFetch(
  requested: string | null | undefined,
  actual: string | null | undefined,
): PinnedFetchVerdict {
  const req = normalizeCommitSha(requested ?? null);
  if (!req) {
    return {
      action: "reject",
      reason: `按 pin 拉取须给确切 commit SHA（40/64 位 hex），不接受分支名、短 SHA 或 HEAD：${String(requested ?? "")}`,
    };
  }
  const act = normalizeCommitSha(actual ?? null);
  if (act !== req) {
    return {
      action: "reject",
      reason: `按 pin 拉取失败：目标 commit ${req}，实际 checkout 到 ${act ?? "无"}，拒绝用别的版本冒充 pin 住的旧版`,
    };
  }
  return { action: "ok", commit: req };
}

/** 市场条目在清单层面的 pin 快照（refresh 漂移比对的最小字段集）。 */
export interface MarketEntryPinSnapshot {
  id: string;
  kind?: string | undefined;
  version?: string | undefined;
  path?: string | undefined;
  /** 条目声明的 commit pin（未声明为 undefined）。 */
  commit?: string | undefined;
  /** 条目声明的内容树哈希（未声明为 undefined）。 */
  sha256?: string | undefined;
}

export interface MarketEntryDrift {
  id: string;
  /** 逐项变化说明（旧 → 新）；只写清单层面能确证的变化。 */
  changes: string[];
}

export interface MarketIndexDiff {
  added: string[];
  removed: string[];
  changed: MarketEntryDrift[];
}

function snapshotField(value: string | undefined): string {
  return value === undefined || value === "" ? "（未声明）" : value;
}

/** 两份市场清单的漂移 diff（纯函数）：按条目 id 对齐，新增/移除/ 字段变化（kind/version/path/声明 commit/声明 sha256）逐项明示。 */
export function diffMarketIndexPins(
  before: MarketEntryPinSnapshot[],
  after: MarketEntryPinSnapshot[],
): MarketIndexDiff {
  const beforeById = new Map<string, MarketEntryPinSnapshot>();
  for (const e of before) if (!beforeById.has(e.id)) beforeById.set(e.id, e);
  const afterById = new Map<string, MarketEntryPinSnapshot>();
  for (const e of after) if (!afterById.has(e.id)) afterById.set(e.id, e);
  const added: string[] = [];
  const removed: string[] = [];
  const changed: MarketEntryDrift[] = [];
  for (const id of afterById.keys()) if (!beforeById.has(id)) added.push(id);
  for (const [id, oldEntry] of beforeById) {
    const newEntry = afterById.get(id);
    if (!newEntry) {
      removed.push(id);
      continue;
    }
    const changes: string[] = [];
    const fields: [keyof MarketEntryPinSnapshot, string][] = [
      ["kind", "kind"],
      ["version", "版本"],
      ["path", "路径"],
      ["commit", "声明 commit"],
      ["sha256", "声明内容哈希"],
    ];
    for (const [key, label] of fields) {
      let oldValue = oldEntry[key];
      let newValue = newEntry[key];
      if (key === "commit") {
        oldValue = normalizeCommitSha(oldValue ?? null) ?? oldValue;
        newValue = normalizeCommitSha(newValue ?? null) ?? newValue;
      }
      if (key === "sha256") {
        oldValue = normalizeSha256Hex(oldValue ?? null) ?? oldValue;
        newValue = normalizeSha256Hex(newValue ?? null) ?? newValue;
      }
      if ((oldValue ?? "") !== (newValue ?? "")) {
        const show = (v: string | undefined) =>
          key === "commit" || key === "sha256" ? shortPin(v) || snapshotField(v) : snapshotField(v);
        changes.push(`${label} ${show(oldValue)} → ${show(newValue)}`);
      }
    }
    if (changes.length) changed.push({ id, changes });
  }
  added.sort();
  removed.sort();
  changed.sort((a, b) => a.id.localeCompare(b.id));
  return { added, removed, changed };
}

// ---- 第 138 批：权限声明校验 / 安装哈希链 / 签名验真（纯判定） ----
//
/** 固定权限词表（connector:<名> 为动态形，名限小写标识）。 */
export const PLUGIN_PERMISSION_VOCAB: readonly string[] = Object.freeze([
  "network:none", "network:https", "network:any",
  "fs:read-workspace", "fs:write-workspace", "fs:read-home",
  "shell:none", "shell:exec", "env:read",
]);
const CONNECTOR_PERM_RE = /^connector:[a-z0-9][a-z0-9_-]{0,63}$/;

export interface PermissionVerdict {
  ok: boolean;
  problems: string[];
  /** 去重后保持声明顺序的清单（ok 时即落账本口径）。 */
  normalized: string[];
}

/** 权限声明校验：词表外、重复、none 与同域其它项并存一律报问题。 */
export function validatePluginPermissions(perms: readonly string[] | undefined): PermissionVerdict {
  const problems: string[] = [];
  const normalized: string[] = [];
  for (const raw of perms ?? []) {
    const p = typeof raw === "string" ? raw.trim() : "";
    if (!p) { problems.push("权限声明含空项"); continue; }
    if (!PLUGIN_PERMISSION_VOCAB.includes(p) && !CONNECTOR_PERM_RE.test(p)) {
      problems.push(`未知权限声明：${p}（词表外不收，防写错当没声明）`);
      continue;
    }
    if (normalized.includes(p)) { problems.push(`权限声明重复：${p}`); continue; }
    normalized.push(p);
  }
  for (const domain of ["network", "shell"]) {
    if (normalized.includes(`${domain}:none`)
      && normalized.some((p) => p.startsWith(`${domain}:`) && p !== `${domain}:none`)) {
      problems.push(`权限声明矛盾：${domain}:none 与同域其它权限并存`);
    }
  }
  return { ok: problems.length === 0, problems, normalized };
}

/** 升级扩权 diff：新增权限逐项列出（收窄/不变不报）。 */
export function addedPermissions(
  previous: readonly string[] | undefined,
  next: readonly string[] | undefined,
): string[] {
  const prev = new Set(previous ?? []);
  return (next ?? []).filter((p) => !prev.has(p));
}

/** 安装哈希链：chain = sha256(上一链 \0 版本 \0 树哈希)。 */
export function installChainHash(
  previousChain: string | null | undefined,
  version: string,
  treeHash: string,
): string {
  const prev = normalizeSha256Hex(previousChain ?? null) ?? "";
  const tree = normalizeSha256Hex(treeHash) ?? treeHash;
  return createHash("sha256").update(`${prev}\0${version}\0${tree}`).digest("hex");
}

/** ed25519 签名验真（纯函数）：对树哈希的 UTF-8 字节验签。 */
export function verifyTreeHashSignature(
  treeHash: string,
  signature: SignaturePin | undefined,
  trustedPublicKeyPem: string,
): boolean {
  if (!signature || signature.algorithm !== "ed25519" || !signature.signature) return false;
  if (!normalizeSha256Hex(treeHash) || !trustedPublicKeyPem.includes("PUBLIC KEY")) return false;
  try {
    const sig = Buffer.from(signature.signature, "base64");
    if (sig.length !== 64) return false;
    return cryptoVerify(null, Buffer.from(treeHash, "utf-8"), createPublicKey(trustedPublicKeyPem), sig);
  } catch {
    return false;
  }
}

