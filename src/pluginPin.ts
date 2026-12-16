// src/pluginPin.ts — 插件/市场 commit pin 与内容哈希钉住（第 72 批）。
//
// 背景（第 53 批登记、第 66 批决策清单）：此前只有事后 TOFU 哈希——
// git 插件装完记一个 commit 字段但从不校验，重装/升级拉到新 HEAD
// 静默接受；市场源 clone 不记 commit、永不刷新；已装文件被篡改后
// 加载路径（pluginSkillDirs）不复检。本模块是纯判定层（不碰文件
// 系统、不抛业务错误），plugins.ts / marketplace.ts 各自把判定翻成
// 自己的错误类型：
//  - commit pin：首次安装记录解析到的确切 commit；之后实际 commit
//    与 pin 不一致默认拒绝（fail-closed），只有显式确认路径放行——
//    预览/确认绑定（expectedTreeHash / expectedCommit，沿用第 53 批
//    preview→confirm 流程）、updatePin 显式更新、或 --force。
//  - 内容哈希：每文件 sha256 清单的树哈希（相对路径+内容哈希排序
//    后摘要），安装落账本、加载/启用时复检，篡改拒绝。
//  - 签名只预留字段（SignaturePin）：真公钥签名体系的信任根须机主
//    拍板（谁的钥匙、怎么轮换、吊销怎么办），本批不自创信任根；
//    预留字段一律标 reserved-unverified，任何路径不得据它放行。
import { createHash } from "node:crypto";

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

/**
 * 文件哈希清单的树哈希：相对路径与每文件 sha256 排序后摘要。
 * 与第 53 批 pluginTreeHash 同一算法（plugins.ts 转调这里），
 * 市场条目声明的 sha256 也是这个口径：覆盖「实际安装的那组文件」
 * 的相对路径→内容哈希清单。
 */
export function treeHashOfFiles(files: Record<string, string>): string {
  const h = createHash("sha256");
  for (const rel of Object.keys(files).sort()) h.update(`${rel}\0${files[rel]}\n`);
  return h.digest("hex");
}

/**
 * 签名预留字段（第 72 批登记）：只记形状，不验、不信。
 * status 恒为 reserved-unverified——真签名体系（信任根、钥匙分发、
 * 轮换与吊销）须机主拍板后另批实现；在此之前任何代码不得因为
 * 这个字段存在就放宽 commit pin 或哈希复检。
 */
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
  /**
   * 预览/确认绑定：调用方已把预览摘要给用户确认、且内容树哈希在
   * 安装时复核一致（第 53 批 expectedTreeHash 路径）。确认的是确切
   * 内容，pin 随确认更新；没有这层绑定时新 commit 一律拒绝。
   */
  previewConfirmed?: boolean | undefined;
  /** 预览时看到的 commit：与实际不一致说明确认后来源又变了，拒绝。 */
  expectedCommit?: string | null | undefined;
}

/**
 * commit pin 判定（纯函数）：
 *  - expectedCommit 给了就必须与实际相等（确认后被换内容即拒绝，
 *    与 expectedTreeHash 同口径），哪怕 force 也一样——force 是
 *    「接受新 pin」，不是「接受与确认不一致的内容」。
 *  - 无旧 pin → record；一致 → match。
 *  - 不一致（含旧 pin 在、新来源解析不出 commit——pin 会被悄悄
 *    清掉，同样算不一致）→ 只有 force / updatePin / previewConfirmed
 *    任一显式路径才 update，否则 reject 并写清两个 commit 与出路。
 */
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
// 第 72 批登记未修两件：git 插件只能 clone --depth 1 拿 HEAD，上游
// 前进后 pin 住的旧版拉不回来（重装只会撞 pin 不一致拒绝）；市场源
// 登记后无 pull/refresh，源清单永远停在登记那天。本批补齐，口径
// 不放松：按确切 SHA fetch/checkout，拉不到或 checkout 后 HEAD 与
// 目标 SHA 不符一律拒绝，绝不静默换成 HEAD/最新版；市场源 refresh
// 是显式动作，重新拉取后与旧清单、已 pin 的已装条目逐项核对，
// 漂移明示，refresh 本身不改已装条目的 pin、不自动更新任何已装内容。

export type PinnedFetchVerdict =
  | { action: "ok"; commit: string }
  | { action: "reject"; reason: string };

/**
 * 按 pin SHA 拉取的判定（纯函数）：请求 SHA 形状不对直接拒绝
 * （不猜短 SHA、不接受分支名/HEAD 这类可变引用——可变引用拉到的
 * 不是 pin 住的那一版）；拉取/checkout 后实际 HEAD 与请求不一致
 * 同样拒绝，哪怕实际是更新的版本也不静默接受。
 */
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

/**
 * 两份市场清单的漂移 diff（纯函数）：按条目 id 对齐，新增/移除/
 * 字段变化（kind/version/path/声明 commit/声明 sha256）逐项明示。
 * 声明 commit/sha256 先归一化再比，畸形值按原样展示、不冒充 pin。
 * 同 id 在一份清单里重复出现时取首条（与 resolveMarketEntry 的
 * find 口径一致），不合并、不猜。
 */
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
