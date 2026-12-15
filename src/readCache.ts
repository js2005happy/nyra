// src/readCache.ts — 同步读热路径的 mtime+size+ino 失效缓存（第 38 批）。
//
// 每回合/每 Agent 构造都要重读的解析结果（技能文件、语义事实账本等）
// 按文件签名缓存：签名不变不重读、不重解析；文件被外部改动后下一次
// 调用 stat 到新签名即失效重读（可见延迟为零，下一次调用即新内容）。
// 同一毫秒内改成同大小且 ino 不变的原地改写理论上会漏检——这类文件
// 都是整写 rename（ino 变）或追加（size 变），不走原地改写；安全裁决
// 类文件（Soul deny 规则、config）不进此缓存，仍每次现读。
import { statSync } from "node:fs";
import { trimMapFifo } from "./bounded.ts";
import { limitFromEnv } from "./resourceLimits.ts";

interface CacheEntry {
  signature: string;
  value: unknown;
}

const cache = new Map<string, CacheEntry>();

/** 条目上限（第 54 批）：技能目录被批量塞文件时解析结果不无限常驻；
 *  淘汰最旧条目，下次访问重读重解析，语义不变。机主可调。 */
export function readCacheMaxEntries(): number {
  return limitFromEnv("READ_CACHE_ENTRIES", 512, 16, 100_000);
}
let hits = 0;
let misses = 0;

/** 文件签名：不存在返回 null。mtime 用毫秒浮点 + size + ino 三者拼。 */
export function fileSignature(path: string): string | null {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return null;
  }
}

/**
 * 按签名缓存 loader 的结果。文件不存在时不缓存、直接调 loader
 * （loader 自理不存在语义）。loader 抛错不缓存。
 * 返回值是共享对象，调用方不得原地修改（需要改的自己拷贝）。
 */
export function readCached<T>(path: string, loader: () => T): T {
  const signature = fileSignature(path);
  if (signature === null) {
    cache.delete(path);
    return loader();
  }
  const hit = cache.get(path);
  if (hit && hit.signature === signature) {
    hits += 1;
    // 命中刷新位置：淘汰按最近使用走，热技能不被冷文件挤掉。
    cache.delete(path);
    cache.set(path, hit);
    return hit.value as T;
  }
  misses += 1;
  const value = loader();
  // 存读前签名：loader 期间文件被改的话，下一次调用签名对不上自然重读，
  // 不会把新签名配上旧内容。
  cache.delete(path);
  cache.set(path, { signature, value });
  trimMapFifo(cache, readCacheMaxEntries());
  return value;
}

/** 测试计数钩子：命中/未命中次数（生产不读）。 */
export function readCacheStatsForTests(): { hits: number; misses: number; entries: number } {
  return { hits, misses, entries: cache.size };
}

/** 测试隔离：清缓存与计数。 */
export function clearReadCacheForTests(): void {
  cache.clear();
  hits = 0;
  misses = 0;
}
