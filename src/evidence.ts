// src/evidence.ts — 证据文件存储，与 Python 版 nyra/evidence.py 同语义。
// 文件名带序号（001_kind_slug.md），不覆盖；头部含来源/抓取时间/类型；正文最多 20000 字。
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import {
  access as accessAsync, chmod as chmodAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  readFile as readFileAsync, readdir as readdirAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { assertNotSymlink, hasReservedSegment } from "./pathGuard.ts";
import { safeUrlForLog, scrubSecretText } from "./secretScrub.ts";
import { limitFromEnv } from "./resourceLimits.ts";

export const MAX_EVIDENCE_CHARS = 20000;

function slugify(url: string): string {
  // 第 47 批：slug 不带 query/fragment——查询串里常有 token，
  // 不能进文件名（文件名会出现在目录列表与引用里）。
  const noQuery = url.split(/[?#]/, 1)[0] ?? url;
  const after = noQuery.split("://", 2)[1] ?? noQuery;
  const slug = after.replace(/[^a-zA-Z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  return slug || "page";
}

/**
 * createAsync 的延迟初始化标记（第 96 批）：模块私有 symbol，外部
 * 调用方拿不到、也传不进来，构造器公开面仍是 (baseDir, sessionId)
 * 两参同步版；只有 createAsync 能建「先校验、后 async 初始化」的实例。
 */
const DEFERRED_INIT = Symbol("EvidenceStore.deferredInit");

/** assertNotSymlink 的 async 等价（第 96 批）：lstat 判定、错误文案逐字一致，不存在放行。 */
async function assertNotSymlinkAsync(path: string, label: string): Promise<void> {
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) {
      throw new Error(`拒绝操作符号链接路径：${label}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("拒绝操作符号链接")) throw err;
    // 不存在：放行（与同步版同口径）
  }
}

export class EvidenceStore {
  readonly dir: string;
  private index = 0;
  private count = 0;

  constructor(baseDir: string, sessionId: string, deferred?: typeof DEFERRED_INIT) {
    // 第 48 批：sessionId 此前裸拼且立即 mkdir+chmod——ACP 远端给
    // "../../x" 可在任意位置建目录改权限。与 artifacts 同款校验。
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(sessionId) || sessionId.includes("..")
      || sessionId.endsWith(".") || hasReservedSegment(sessionId)) {
      throw new Error(`证据会话 id 无效：${sessionId}`);
    }
    this.dir = join(baseDir, sessionId);
    if (deferred === DEFERRED_INIT) return; // createAsync 随后 await initAsync()
    assertNotSymlink(this.dir, this.dir);
    // 证据含抓取正文与搜索词：目录 0700，既有目录一并收紧。
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { chmodSync(this.dir, 0o700); } catch { /* Windows 无 POSIX 权限位 */ }
    this.scanExisting(readdirSync(this.dir));
  }

  /** 既有证据扫描核（第 96 批抽出，sync/async 共用）：计数与最大序号口径一致。 */
  private scanExisting(files: string[]): void {
    for (const file of files.filter((f) => f.endsWith(".md"))) {
      this.count += 1;
      const m = /^(\d+)_/.exec(file);
      if (m) this.index = Math.max(this.index, parseInt(m[1]!, 10));
    }
  }

  /**
   * 构造器的 async 等价（第 96 批）：sessionId 校验/符号链接拒绝/
   * 目录 0700/既有序号续排口径与同步版逐字一致，IO 走 fs/promises，
   * async 链不再被构造期 mkdir+readdir 堵事件循环。损坏 fail-closed：
   * dir 是普通文件、权限不足、readdir 失败一律抛错（与同步版构造抛错
   * 同口径），绝不返回一个 index/count 没扫全的半成品实例——那会让
   * 后续 saveAsync 序号回退、归档计数失真。同步构造器保留兼容。
   */
  static async createAsync(baseDir: string, sessionId: string): Promise<EvidenceStore> {
    const store = new EvidenceStore(baseDir, sessionId, DEFERRED_INIT);
    await assertNotSymlinkAsync(store.dir, store.dir);
    await mkdirAsync(store.dir, { recursive: true, mode: 0o700 });
    try { await chmodAsync(store.dir, 0o700); } catch { /* Windows 无 POSIX 权限位 */ }
    store.scanExisting(await readdirAsync(store.dir));
    return store;
  }

  /**
   * 第 54 批分区上限：单分区证据文件数达上限（默认 2000，机主可调
   * NYRA_LIMIT_EVIDENCE_FILES）时把最旧一半移进 archive-<首序>-<尾序>
   * 子目录——证据不删（审计链），但顶层目录扫描与单目录文件数有界；
   * list() 只列当前分区，归档段在子目录里可查。删归档是机主决策。
   */
  private archiveOldestIfNeeded(): void {
    const cap = limitFromEnv("EVIDENCE_FILES", 2000, 20, 1_000_000);
    if (this.count < cap) return;
    const files = readdirSync(this.dir).filter((f) => f.endsWith(".md")).sort();
    const moveCount = Math.floor(files.length / 2);
    if (moveCount <= 0) return;
    const moving = files.slice(0, moveCount);
    const seqOf = (f: string): string => (/^(\d+)_/.exec(f)?.[1] ?? "0");
    const archiveDir = join(this.dir, `archive-${seqOf(moving[0]!)}-${seqOf(moving[moving.length - 1]!)}`);
    mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
    for (const f of moving) {
      try { renameRetrySync(join(this.dir, f), join(archiveDir, f)); this.count -= 1; } catch { /* 单个移失败不拦保存 */ }
    }
  }

  /** 证据文件名/头部/正文拼装核（第 95 批抽出，sync/async 共用逐字一致）。 */
  private buildEvidenceFile(kind: string, url: string, content: string, query?: string | null): { safeKind: string; slug: string; body: (index: number) => string } {
    // 第 47 批：落盘前脱敏——url 用 safeUrlForLog（剥凭据/query 密钥），
    // query 与正文过 scrubSecretText，证据文件不再存明文密钥。
    const safeUrl = safeUrlForLog(url);
    const slug = slugify(safeUrl);
    const safeKind = kind.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    const body = (index: number): string => {
      let header =
        `# 证据 ${index}\n\n` +
        `- 来源：${safeUrl}\n` +
        `- 抓取时间：${stamp}\n` +
        `- 类型：${kind}\n`;
      if (query) header += `- 搜索词：${scrubSecretText(query)}\n`;
      return header + "\n" + scrubSecretText(content).slice(0, MAX_EVIDENCE_CHARS);
    };
    return { safeKind, slug, body };
  }

  /**
   * @deprecated 第 95 批登记：async 路径改用 saveAsync；同步版保留兼容。
   */
  save(kind: string, url: string, content: string, query?: string | null): string {
    this.archiveOldestIfNeeded();
    const { safeKind, slug, body } = this.buildEvidenceFile(kind, url, content, query);
    let path: string;
    for (;;) {
      this.index += 1;
      const name = `${String(this.index).padStart(3, "0")}_${safeKind}_${slug}.md`;
      path = join(this.dir, name);
      if (!existsSync(path)) break;
    }
    writeFileSync(path, body(this.index), { encoding: "utf-8", flag: "wx", mode: 0o600 });
    this.count += 1;
    try { chmodSync(path, 0o600); } catch { /* Windows 无 POSIX 权限位 */ }
    return path;
  }

  /** archiveOldestIfNeeded 的 async 等价（第 95 批）：上限/归档命名/单移失败不拦口径一致。 */
  private async archiveOldestIfNeededAsync(): Promise<void> {
    const cap = limitFromEnv("EVIDENCE_FILES", 2000, 20, 1_000_000);
    if (this.count < cap) return;
    const files = (await readdirAsync(this.dir)).filter((f) => f.endsWith(".md")).sort();
    const moveCount = Math.floor(files.length / 2);
    if (moveCount <= 0) return;
    const moving = files.slice(0, moveCount);
    const seqOf = (f: string): string => (/^(\d+)_/.exec(f)?.[1] ?? "0");
    const archiveDir = join(this.dir, `archive-${seqOf(moving[0]!)}-${seqOf(moving[moving.length - 1]!)}`);
    await mkdirAsync(archiveDir, { recursive: true, mode: 0o700 });
    for (const f of moving) {
      try { await renameRetryAsync(join(this.dir, f), join(archiveDir, f)); this.count -= 1; } catch { /* 单个移失败不拦保存 */ }
    }
  }

  /**
   * save 的 async 等价（第 95 批）：脱敏/截断/0600/不覆盖/归档口径与
   * 同步版逐字一致，IO 走 fs/promises。序号在 await 前同步预留，
   * 同实例并发 saveAsync 不撞名；wx 撞上别进程已建的同名文件时
   * 顺延序号重试（与同步版 exists 探测跳过同口径）。
   */
  async saveAsync(kind: string, url: string, content: string, query?: string | null): Promise<string> {
    await this.archiveOldestIfNeededAsync();
    const { safeKind, slug, body } = this.buildEvidenceFile(kind, url, content, query);
    for (;;) {
      this.index += 1;
      const index = this.index;
      const path = join(this.dir, `${String(index).padStart(3, "0")}_${safeKind}_${slug}.md`);
      try {
        await accessAsync(path);
        continue; // 已存在：顺延序号，与同步版 exists 探测一致
      } catch { /* 不存在：排他创建 */ }
      try {
        await writeFileAsync(path, body(index), { encoding: "utf-8", flag: "wx", mode: 0o600 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "EEXIST") continue;
        throw err;
      }
      this.count += 1;
      try { await chmodAsync(path, 0o600); } catch { /* Windows 无 POSIX 权限位 */ }
      return path;
    }
  }

  /** @deprecated 第 96 批登记：async 路径改用 listAsync；同步版保留兼容。 */
  list(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".md")).sort().map((f) => join(this.dir, f));
  }

  /**
   * list 的 async 等价（第 96 批）：只列当前分区 .md、排序与全路径
   * 口径一致。损坏 fail-closed：目录不存在（ENOENT）回 []（与同步版
   * 一致）；其余错误（dir 被换成普通文件 ENOTDIR、权限 EACCES 等）
   * 一律抛错，不把「读不了」伪装成「没有证据」。
   */
  async listAsync(): Promise<string[]> {
    let files: string[];
    try {
      files = await readdirAsync(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
      throw err;
    }
    return files.filter((f) => f.endsWith(".md")).sort().map((f) => join(this.dir, f));
  }

  /** @deprecated 第 96 批登记：async 路径改用 readAsync；同步版保留兼容。 */
  read(name: string): string | null {
    const path = join(this.dir, name.replace(/[^A-Za-z0-9_.-]/g, "_"));
    try { assertNotSymlink(path, name); } catch { return null; }
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf-8");
  }

  /**
   * read 的 async 等价（第 96 批）：名字净化/符号链接拒绝回 null/
   * 不存在回 null 口径与同步版逐字一致。损坏 fail-closed：文件在
   * 但读不了（EISDIR、EACCES 等非 ENOENT）抛错，不回 null 冒充
   * 「没有这条证据」；符号链接仍回 null（绝不跟随读区外内容）。
   */
  async readAsync(name: string): Promise<string | null> {
    const path = join(this.dir, name.replace(/[^A-Za-z0-9_.-]/g, "_"));
    try { await assertNotSymlinkAsync(path, name); } catch { return null; }
    try {
      return await readFileAsync(path, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw err;
    }
  }
}
