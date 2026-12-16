// src/version.ts — 版本号与数据目录的零依赖叶模块（第 60 批）。
// entry shim / cliArgs 快路径只需要这两件；此前它们从 config.ts
// import，传递拉入 vault/keystore/sandbox/seatbelt/resourceLimits
// 一整串，--help 快路径名不副实。config.ts 改为从这里 import 并
// re-export，既有调用方导入路径不变。
import { homedir } from "node:os";
import { join } from "node:path";

export const VERSION = "0.5.15";

/**
 * Nyra 数据目录：NYRA_HOME > ~/.nyra。
 * 旧版数据目录不再原地复用（第四份审计 P0）：旧 env 设了也不再绕过，
 * 迁移时旧目录由 migration.ts 显式处理（只迁非批准类文件，旧目录随后删除）。
 */
export function resolveHome(homeOverride?: string): string {
  // 只认 NYRA_HOME，旧 env 不再绕过（第四份审计 P0）。
  const fromEnv = homeOverride || process.env["NYRA_HOME"];
  if (fromEnv) return fromEnv;
  return join(homedir(), ".nyra");
}
