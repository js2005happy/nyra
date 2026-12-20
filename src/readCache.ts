// src/readCache.ts — 同步读热路径的 mtime+size+ino 失效缓存（第 38 批）。
//
// 每回合/每 Agent 构造都要重读的解析结果（技能文件、语义事实账本等）
// 按文件签名缓存：签名不变不重读、不重解析；文件被外部改动后下一次
// 调用 stat 到新签名即失效重读（可见延迟为零，下一次调用即新内容）。
// 同一毫秒内改成同大小且 ino 不变的原地改写理论上会漏检——这类文件
// 都是整写 rename（ino 变）或追加（size 变），不走原地改写；安全裁决
// 类文件（Soul deny 规则、config）不进此缓存，仍每次现读。
import { statSync, type Stats } from "node:fs";
import { stat as statAsync } from "node:fs/promises";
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

/** 签名拼装核（sync/async 共用）：mtime 毫秒浮点 + size + ino。 */
function signatureOf(st: Stats): string {
  return `${st.mtimeMs}:${st.size}:${st.ino}`;
}

/** 文件签名：不存在返回 null。mtime 用毫秒浮点 + size + ino 三者拼。 */
export function fileSignature(path: string): string | null {
  try {
    return signatureOf(statSync(path));
  } catch {
    return null;
  }
}

/** fileSignature 的 async 等价（第 98 批）：签名口径逐字一致。 */
export async function fileSignatureAsync(path: string): Promise<string | null> {
  try {
    return signatureOf(await statAsync(path));
  } catch {
    return null;
  }
}

/** 缓存命中核（sync/async 共用同一张表）：命中刷新淘汰位置。 */
function cacheLookup<T>(path: string, signature: string): { hit: true; value: T } | { hit: false } {
  const entry = cache.get(path);
  if (entry && entry.signature === signature) {
    hits += 1;
    // 命中刷新位置：淘汰按最近使用走，热技能不被冷文件挤掉。
    cache.delete(path);
    cache.set(path, entry);
    return { hit: true, value: entry.value as T };
  }
  misses += 1;
  return { hit: false };
}

/** 缓存落账核（sync/async 共用）：存读前签名，loader 期间文件被改
 * 的话下一次签名对不上自然重读，不把新签名配上旧内容。 */
function cacheStore(path: string, signature: string, value: unknown): void {
  cache.delete(path);
  cache.set(path, { signature, value });
  trimMapFifo(cache, readCacheMaxEntries());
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
  const found = cacheLookup<T>(path, signature);
  if (found.hit) return found.value;
  const value = loader();
  cacheStore(path, signature, value);
  return value;
}

/**
 * readCached 的 async 等价（第 98 批，Agent 构造器 skills 预加载用）：
 * 与同步版共用同一张缓存表与签名/淘汰口径——同步版缓存的条目 async
 * 版直接命中、反之亦然；文件不存在不缓存、loader 抛错不缓存。
 * 并发同文件双 miss 时各自读一份、后落账者胜（值同源，语义不变）。
 */
export async function readCachedAsync<T>(path: string, loader: () => Promise<T>): Promise<T> {
  const signature = await fileSignatureAsync(path);
  if (signature === null) {
    cache.delete(path);
    return loader();
  }
  const found = cacheLookup<T>(path, signature);
  if (found.hit) return found.value;
  const value = await loader();
  cacheStore(path, signature, value);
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
