//损坏备份指纹复检（109）：读前记指纹，rename 前复检一致才动手，防好版被误抢成备份。叶模块，只引 node 内置。
import { copyFileSync, statSync, unlinkSync } from "node:fs";
import { renameRetryAsync, renameRetrySync } from "./leafLock.ts";
import { copyFile as copyFileAsync, stat as statAsync, unlink as unlinkAsync } from "node:fs/promises";
const fmt = (st: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint }) =>
  `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`;
/** 指纹 dev:ino:size:mtimeNs；拿不到回 ""。 */
export function fileFingerprintSync(path: string): string {
  try { return fmt(statSync(path, { bigint: true })); } catch { return ""; }
}
export async function fileFingerprintAsync(path: string): Promise<string> {
  try { return fmt(await statAsync(path, { bigint: true })); } catch { return ""; }
}
/** 一致才 rename；不一致/无指纹回 false，rename 失败抛调用方。 */
export function renameCorruptIfUnchangedSync(path: string, dest: string, fp: string): boolean {
  if (!fp || fileFingerprintSync(path) !== fp) return false;
  renameRetrySync(path, dest); return true;
}
export async function renameCorruptIfUnchangedAsync(path: string, dest: string, fp: string): Promise<boolean> {
  if (!fp || (await fileFingerprintAsync(path)) !== fp) return false;
  await renameRetryAsync(path, dest); return true;
}
/**
 * copy 型损坏备份（111）：copy 不夺原文件，风险是把读后换上的好版
 * 误标 .corrupt、或拷贝中途源被改出撕裂副本。copy 前后双复检源指纹，
 * 任一不一致删掉本次副本回 false；无指纹回 false。copy 失败抛调用方。
 */
export function copyCorruptIfUnchangedSync(path: string, dest: string, fp: string): boolean {
  if (!fp || fileFingerprintSync(path) !== fp) return false;
  copyFileSync(path, dest);
  if (fileFingerprintSync(path) !== fp) {
    try { unlinkSync(dest); } catch { /* 副本删不掉也不冒充成功 */ }
    return false;
  }
  return true;
}
export async function copyCorruptIfUnchangedAsync(path: string, dest: string, fp: string): Promise<boolean> {
  if (!fp || (await fileFingerprintAsync(path)) !== fp) return false;
  await copyFileAsync(path, dest);
  if ((await fileFingerprintAsync(path)) !== fp) {
    try { await unlinkAsync(dest); } catch { /* 副本删不掉也不冒充成功 */ }
    return false;
  }
  return true;
}
