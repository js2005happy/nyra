// src/configCli.ts — `nyra config export|import`。
//
//   nyra config export [--out <file>] [--include-secrets]
//   nyra config import <file> [--dry-run] [--allow-dangerous]
//
// 退出码：0 成功；1 导入被拒绝/写入失败；2 用法错误。
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { chmod as chmodAsync, readFile as readFileAsync, stat as statAsync, writeFile as writeFileAsync } from "node:fs/promises";
import { loadConfig, loadConfigAsync, saveConfig, saveConfigAsync } from "./config.ts";
import { t } from "./i18n.ts";
import { exportConfig, previewImport, formatImportPreview } from "./configTransfer.ts";

interface Args {
  sub?: string | undefined;
  file?: string | undefined;
  out: string | null;
  includeSecrets: boolean;
  dryRun: boolean;
  allowDangerous: boolean;
}

function parse(argv: string[]): Args {
  const a: Args = { out: null, includeSecrets: false, dryRun: false, allowDangerous: false };
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!;
    if (t === "--out") a.out = argv[++i] ?? null;
    else if (t === "--include-secrets") a.includeSecrets = true;
    else if (t === "--dry-run") a.dryRun = true;
    else if (t === "--allow-dangerous") a.allowDangerous = true;
    else if (t.startsWith("-")) { /* 未知 flag 忽略，交给用法提示 */ }
    else pos.push(t);
  }
  a.sub = pos[0];
  a.file = pos[1];
  return a;
}

/** @deprecated 第 114 批登记：async 路径改用 handleConfigAsync；同步版保留兼容。 */
export function handleConfig(argv: string[], home: string): number {
  const args = parse(argv);
  const config = loadConfig(home);

  if (args.sub === "export") {
    if (args.includeSecrets) {
      process.stderr.write("警告：--include-secrets 会把密钥明文写进导出内容，请勿分享或提交到版本库。\n");
    }
    const { payload, redacted } = exportConfig(config, { includeSecrets: args.includeSecrets });
    const json = JSON.stringify(payload, null, 2) + "\n";
    if (args.out) {
      try {
        // 导出文件可能含配置细节（include-secrets 时含明文密钥）：0600，
        // 既有文件覆盖时一并收紧。
        writeFileSync(args.out, json, { encoding: "utf-8", mode: 0o600 });
        try { chmodSync(args.out, 0o600); } catch { /* Windows 无 POSIX 权限位 */ }
      } catch (err) {
        process.stderr.write(`写文件失败：${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
      process.stdout.write(t("config.exportedTo", { file: args.out }) + "\n");
    } else {
      process.stdout.write(json);
    }
    if (redacted.length) {
      process.stderr.write(t("config.redactedNote", { n: redacted.length, list: redacted.join("、") }) + "\n");
    }
    return 0;
  }

  if (args.sub === "import") {
    if (!args.file) {
      process.stderr.write("用法：nyra config import <file> [--dry-run] [--allow-dangerous]\n");
      return 2;
    }
    let raw: unknown;
    try {
      // 第 46 批：与 loadConfig 同口径的 1MB 上限，防畸形大文件拖垮解析。
      if (statSync(args.file).size > 1024 * 1024) {
        process.stderr.write("读取/解析失败：导入文件超过 1MB 上限，拒绝导入\n");
        return 1;
      }
      raw = JSON.parse(readFileSync(args.file, "utf-8"));
    } catch (err) {
      process.stderr.write(`读取/解析失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    const preview = previewImport(raw, config, { allowDangerous: args.allowDangerous });
    process.stdout.write(formatImportPreview(preview, args.file) + "\n");
    if (!preview.ok) return 1;
    if (args.dryRun) {
      process.stdout.write(t("config.dryRun") + "\n");
      return 0;
    }
    try {
      // 第 98 批登记残余（114 已切 async 双生）：同步版保留兼容，生产走 handleConfigAsync。
      saveConfig(home, preview.merged);
    } catch (err) {
      process.stderr.write(`写入配置失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    process.stdout.write(t("config.imported") + "\n");
    return 0;
  }

  process.stdout.write(
    "用法：\n" +
      "  nyra config export [--out <file>] [--include-secrets]\n" +
      "  nyra config import <file> [--dry-run] [--allow-dangerous]\n" +
      "\n" +
      "导出默认剔除密钥；导入默认忽略会削弱安全的字段（沙箱/权限/成本上限等），需 --allow-dangerous。\n",
  );
  return args.sub ? 2 : 0;
}

/** handleConfig 的 async 等价（第 114 批，98 残余关闭）：文案/退出码/0600/1MB 上限逐字一致，IO 全走 async 面。 */
export async function handleConfigAsync(argv: string[], home: string): Promise<number> {
  const args = parse(argv);
  const config = await loadConfigAsync(home);

  if (args.sub === "export") {
    if (args.includeSecrets) {
      process.stderr.write("警告：--include-secrets 会把密钥明文写进导出内容，请勿分享或提交到版本库。\n");
    }
    const { payload, redacted } = exportConfig(config, { includeSecrets: args.includeSecrets });
    const json = JSON.stringify(payload, null, 2) + "\n";
    if (args.out) {
      try {
        await writeFileAsync(args.out, json, { encoding: "utf-8", mode: 0o600 });
        try { await chmodAsync(args.out, 0o600); } catch { /* Windows 无 POSIX 权限位 */ }
      } catch (err) {
        process.stderr.write(`写文件失败：${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
      process.stdout.write(t("config.exportedTo", { file: args.out }) + "\n");
    } else {
      process.stdout.write(json);
    }
    if (redacted.length) {
      process.stderr.write(t("config.redactedNote", { n: redacted.length, list: redacted.join("、") }) + "\n");
    }
    return 0;
  }

  if (args.sub === "import") {
    if (!args.file) {
      process.stderr.write("用法：nyra config import <file> [--dry-run] [--allow-dangerous]\n");
      return 2;
    }
    let raw: unknown;
    try {
      if ((await statAsync(args.file)).size > 1024 * 1024) {
        process.stderr.write("读取/解析失败：导入文件超过 1MB 上限，拒绝导入\n");
        return 1;
      }
      raw = JSON.parse(await readFileAsync(args.file, "utf-8"));
    } catch (err) {
      process.stderr.write(`读取/解析失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    const preview = previewImport(raw, config, { allowDangerous: args.allowDangerous });
    process.stdout.write(formatImportPreview(preview, args.file) + "\n");
    if (!preview.ok) return 1;
    if (args.dryRun) {
      process.stdout.write(t("config.dryRun") + "\n");
      return 0;
    }
    try {
      await saveConfigAsync(home, preview.merged);
    } catch (err) {
      process.stderr.write(`写入配置失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    process.stdout.write(t("config.imported") + "\n");
    return 0;
  }

  process.stdout.write(
    "用法：\n" +
      "  nyra config export [--out <file>] [--include-secrets]\n" +
      "  nyra config import <file> [--dry-run] [--allow-dangerous]\n" +
      "\n" +
      "导出默认剔除密钥；导入默认忽略会削弱安全的字段（沙箱/权限/成本上限等），需 --allow-dangerous。\n",
  );
  return args.sub ? 2 : 0;
}
