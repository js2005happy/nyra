// src/auditWarn.ts — 审计追加失败的统一可见警告（第 44 批）。
//
// 各账本的 append* 历来是「写失败不抛错、不拦正事」：boolean 型回 false、
// entry|null 型回 null、void 型直接吞错。调用方大多不看返回值，审计丢了
// 没人知道——事后查账只会看到「没有记录」，分不清是没发生还是没记上。
// 这里只做一件事：失败时往 stderr 写一行统一文案（带账本名），让丢账
// 当场可见；返回值与不抛错的口径一律不变，正事照常走。
// 文案不带条目内容（只带账本名与底层错误），不泄漏审计字段。
// 底层错误可能夹带路径或连接串里的凭据，写 stderr 前整行过统一脱敏。
import { scrubSecretText } from "./secretScrub.ts";

/** 审计写入失败时写一行 stderr 警告（账本名必填，err 可选）。 */
export function warnAuditWriteFailure(ledger: string, err?: unknown): void {
  const detail = err === undefined
    ? "账本路径不可写或为符号链接"
    : err instanceof Error ? err.message : String(err);
  process.stderr.write(scrubSecretText(`审计写入失败（${ledger}）：${detail}；本次操作本身不受影响，但这条审计没有落盘，请检查账本目录权限。\n`));
}
