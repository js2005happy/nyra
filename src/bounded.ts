// src/bounded.ts — 长驻进程内结构的 FIFO 上限（第 40 批无界增长审计）。
//
// Bot / 网关 / Hub 会话都是长驻进程：按会话、按聊天、按任务 id 索引的
// Map/Set 若只进不出，跑几个月就是内存泄漏。统一口径：给上限、超限淘汰
// 最旧的（Map/Set 的迭代序即插入序；想按最近使用淘汰的调用方在命中时
// delete+set 刷新位置）。淘汰语义由各调用方在注释里写明——丢的是什么
// 防护/历史、重建代价多大。keep 谓词护住不能淘汰的条目（如正在跑的
// 会话）；全部被护住时宁可暂时超限，也不淘汰在用的。

/** 把 Map 淘汰到至多 max 条（最旧先走，keep 返回 true 的跳过）。 */
export function trimMapFifo<K, V>(map: Map<K, V>, max: number, keep?: (key: K) => boolean): void {
  if (map.size <= max) return;
  for (const key of [...map.keys()]) {
    if (map.size <= max) break;
    if (keep?.(key)) continue;
    map.delete(key);
  }
}

/** 把 Set 淘汰到至多 max 条（最旧先走，keep 返回 true 的跳过）。 */
export function trimSetFifo<T>(set: Set<T>, max: number, keep?: (value: T) => boolean): void {
  if (set.size <= max) return;
  for (const value of [...set.values()]) {
    if (set.size <= max) break;
    if (keep?.(value)) continue;
    set.delete(value);
  }
}
