// src/ledgerVerify.ts — 第 151 批：账本分段清单哈希链校验。
// 独立叶模块（只依赖 resourceLimits 的段列举），不进 cli 静态图。
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { readFile as readFileAsync, stat as statAsync } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  ledgerSegmentPaths, ledgerSegmentPathsAsync, type LedgerSegmentInfo,
} from "./resourceLimits.ts";

export interface LedgerVerifyResult {
  ok: boolean;
  segments: number;
  /** 逐条问题（缺段/哈希不符/链断/坏行/未登记段），空=全过。 */
  problems: string[];
}

function verifyManifestLines(
  lines: string[],
  present: Set<string>,
  statOf: (segment: string) => { bytes: number; sha256: string } | null,
): LedgerVerifyResult {
  const problems: string[] = [];
  const listed = new Set<string>();
  let prevLine: string | null = null;
  let segments = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    let info: LedgerSegmentInfo;
    try { info = JSON.parse(line) as LedgerSegmentInfo; }
    catch { problems.push("清单坏行（非 JSON）"); prevLine = line; continue; }
    segments++;
    const expectPrev = prevLine === null ? null : createHash("sha256").update(prevLine).digest("hex");
    if ((info.prevManifestSha256 ?? null) !== expectPrev) problems.push(`清单链断：${info.segment ?? "?"} 的 prevManifestSha256 对不上上一行`);
    prevLine = line;
    if (typeof info.segment !== "string" || !info.segment) { problems.push("清单行缺 segment 名"); continue; }
    if (listed.has(info.segment)) problems.push(`清单重复登记段：${info.segment}`);
    listed.add(info.segment);
    if (!present.has(info.segment)) { problems.push(`归档段缺失：${info.segment}`); continue; }
    const st = statOf(info.segment);
    if (!st) { problems.push(`归档段读不了：${info.segment}`); continue; }
    if (st.bytes !== info.bytes) problems.push(`归档段字节数不符：${info.segment} 清单 ${info.bytes} 实际 ${st.bytes}`);
    if (st.sha256 !== info.sha256) problems.push(`归档段哈希不符：${info.segment}（段内容被改过）`);
  }
  for (const name of present) if (!listed.has(name)) problems.push(`归档段未登记进清单：${name}`);
  return { ok: problems.length === 0, segments, problems };
}

/** 校验账本分段清单哈希链（151 批）：链/缺段/字节/段哈希/未登记段全查，只报不修不删。无清单且无归档段=从未轮转，ok。 */
export function verifyLedgerSegments(path: string): LedgerVerifyResult {
  const { archived } = ledgerSegmentPaths(path);
  const present = new Set(archived.map((p) => basename(p)));
  let lines: string[] = [];
  try { lines = readFileSync(`${path}.manifest.jsonl`, "utf-8").split("\n"); } catch { /* 无清单 */ }
  const dir = dirname(path);
  return verifyManifestLines(lines, present, (segment) => {
    try {
      const p = join(dir, segment);
      return { bytes: statSync(p).size, sha256: createHash("sha256").update(readFileSync(p)).digest("hex") };
    } catch { return null; }
  });
}

/** verifyLedgerSegments 的 async 等价（151 批）：口径同同步版。 */
export async function verifyLedgerSegmentsAsync(path: string): Promise<LedgerVerifyResult> {
  const { archived } = await ledgerSegmentPathsAsync(path);
  const present = new Set(archived.map((p) => basename(p)));
  let lines: string[] = [];
  try { lines = (await readFileAsync(`${path}.manifest.jsonl`, "utf-8")).split("\n"); } catch { /* 无清单 */ }
  const dir = dirname(path);
  const stats = new Map<string, { bytes: number; sha256: string } | null>();
  for (const name of present) {
    try {
      const p = join(dir, name);
      stats.set(name, { bytes: (await statAsync(p)).size, sha256: createHash("sha256").update(await readFileAsync(p)).digest("hex") });
    } catch { stats.set(name, null); }
  }
  return verifyManifestLines(lines, present, (segment) => stats.get(segment) ?? null);
}

