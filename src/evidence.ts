// src/evidence.ts — 证据文件存储，与 Python 版 nyra/evidence.py 同语义。
// 文件名带序号（001_kind_slug.md），不覆盖；头部含来源/抓取时间/类型；正文最多 20000 字。
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertNotSymlink, hasReservedSegment } from "./pathGuard.ts";
import { safeUrlForLog, scrubSecretText } from "./secretScrub.ts";

export const MAX_EVIDENCE_CHARS = 20000;

function slugify(url: string): string {
  // 第 47 批：slug 不带 query/fragment——查询串里常有 token，
  // 不能进文件名（文件名会出现在目录列表与引用里）。
  const noQuery = url.split(/[?#]/, 1)[0] ?? url;
  const after = noQuery.split("://", 2)[1] ?? noQuery;
  const slug = after.replace(/[^a-zA-Z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  return slug || "page";
}

export class EvidenceStore {
  readonly dir: string;
  private index = 0;

  constructor(baseDir: string, sessionId: string) {
    // 第 48 批：sessionId 此前裸拼且立即 mkdir+chmod——ACP 远端给
    // "../../x" 可在任意位置建目录改权限。与 artifacts 同款校验。
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(sessionId) || sessionId.includes("..")
      || sessionId.endsWith(".") || hasReservedSegment(sessionId)) {
      throw new Error(`证据会话 id 无效：${sessionId}`);
    }
    this.dir = join(baseDir, sessionId);
    assertNotSymlink(this.dir, this.dir);
    // 证据含抓取正文与搜索词：目录 0700，既有目录一并收紧。
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { chmodSync(this.dir, 0o700); } catch { /* Windows 无 POSIX 权限位 */ }
    for (const file of readdirSync(this.dir).filter((f) => f.endsWith(".md"))) {
      const m = /^(\d+)_/.exec(file);
      if (m) this.index = Math.max(this.index, parseInt(m[1]!, 10));
    }
  }

  save(kind: string, url: string, content: string, query?: string | null): string {
    // 第 47 批：落盘前脱敏——url 用 safeUrlForLog（剥凭据/query 密钥），
    // query 与正文过 scrubSecretText，证据文件不再存明文密钥。
    const safeUrl = safeUrlForLog(url);
    const slug = slugify(safeUrl);
    const safeKind = kind.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
    let path: string;
    for (;;) {
      this.index += 1;
      const name = `${String(this.index).padStart(3, "0")}_${safeKind}_${slug}.md`;
      path = join(this.dir, name);
      if (!existsSync(path)) break;
    }
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    let header =
      `# 证据 ${this.index}\n\n` +
      `- 来源：${safeUrl}\n` +
      `- 抓取时间：${stamp}\n` +
      `- 类型：${kind}\n`;
    if (query) header += `- 搜索词：${scrubSecretText(query)}\n`;
    writeFileSync(path, header + "\n" + scrubSecretText(content).slice(0, MAX_EVIDENCE_CHARS), { encoding: "utf-8", flag: "wx", mode: 0o600 });
    try { chmodSync(path, 0o600); } catch { /* Windows 无 POSIX 权限位 */ }
    return path;
  }

  list(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".md")).sort().map((f) => join(this.dir, f));
  }

  read(name: string): string | null {
    const path = join(this.dir, name.replace(/[^A-Za-z0-9_.-]/g, "_"));
    try { assertNotSymlink(path, name); } catch { return null; }
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf-8");
  }
}
