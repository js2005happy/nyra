// src/bot/formatBytes.ts — 字节数格式化叶子模块（第 76 批）。
// 原在 bot/attachments.ts，voice.ts 只为这一个纯函数静态拉入整个附件
// 模块（12KiB 进 gateway 冷启动闭包）；抽成零依赖叶子后 voice 只拉
// 本文件，attachments 改 import + re-export，旧导入路径口径不变。

/** 字节数格式化（Gmail 附件下载、语音超限提示复用同一口径）。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `约 ${(n / 1024).toFixed(0)} KB`;
  return `约 ${(n / (1024 * 1024)).toFixed(1)} MB`;
}
