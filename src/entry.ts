// src/entry.ts — 独立入口 shim（第 28 批）：二进制与构建的正式入口。
//
// 为什么需要它：--help/--version 在 cli.ts 里做不了快路径——cli.ts 顶部
// 静态 import 了 agent/tools 等核心模块，main() 还没跑就已付完解析成本
// （实测约 180ms）。shim 只静态 import 轻量前奏层（cliArgs/config/i18n/
// migration），先纯解析判定是不是快路径：
//   命中（--help / --version / 未知选项 / --lang 值非法）→ 在 shim 里按
//     与 main() 完全相同的顺序做前奏（旧名提示 → 家目录迁移 → 语言
//     初始化）再输出，文案与退出码逐字不变，不解析 cli.ts 本体；
//   未命中 → 动态 import cli.ts 的 main(原 argv)，前奏由 main 自己跑一遍，
//     shim 不预先做任何副作用（旧名提示不会重复、迁移不会跑两遍）。
// --list-providers 不走快路径：它在 main 里排在子命令打错字拦截、--json、
// --resume-run 冲突等检查之后且要读配置（自定义 provider/当前标记），
// 不是纯静态输出，硬拆会改语义。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VERSION, resolveHome } from "./version.ts";
import { ensureNyraHome, isAngelAlias } from "./migration.ts";
import { t, extractLangFlag } from "./i18n.ts";
import { usageText, initLang, parseArgs } from "./cliArgs.ts";

/** 快路径判定 + 执行；返回退出码，null = 不是快路径、走原入口。 */
export function tryFastPath(argv: string[]): number | null {
  // 纯解析判定（无副作用）：语言 flag 先取出，剩余参数按 parseArgs 口径判。
  // 与 main 的顺序对齐：--lang 非法 > 未知选项 > --help > --version。
  const flag = extractLangFlag(argv);
  const langBad = flag.value !== undefined && flag.lang === null;
  const args = langBad ? null : parseArgs(flag.rest);
  if (!langBad && args && !args.unknown && !args.help && !args.version) return null;

  // 前奏与 main() 逐字同序：旧名提示 → 家目录迁移 → 语言初始化。
  if (isAngelAlias(process.argv[1] ?? "")) {
    process.stderr.write("提示：angel 已改名 nyra，请改用 nyra 命令。\n");
  }
  ensureNyraHome();
  let langCfg: Record<string, unknown> | null = null;
  try {
    const raw = JSON.parse(readFileSync(join(resolveHome(), "config.json"), "utf-8"));
    if (raw && typeof raw === "object") langCfg = { language: (raw as Record<string, unknown>)["language"] };
  } catch { /* 没有或坏了就按环境探测 */ }
  const langInit = initLang(argv, langCfg);
  if (langInit.error) { process.stderr.write(t("err.prefix", { err: langInit.error }) + "\n"); return 2; }
  const parsed = parseArgs(langInit.argv);
  if (parsed.unknown) {
    process.stderr.write(`${t("err.unknownOption", { opt: parsed.unknown })}\n${usageText()}\n`);
    return 2;
  }
  if (parsed.help) { process.stdout.write(usageText() + "\n"); return 0; }
  process.stdout.write(`nyra ${VERSION} (node runtime)\n`);
  return 0;
}

export async function entryMain(argv: string[]): Promise<number> {
  // 第 86 批：浏览器出口代理守护进程隐藏子命令——编译二进制里没有
  // 独立 .ts 守护文件，detached spawn 的就是自身 + 本子命令分发。
  // 不进 SUBCOMMANDS/usage（隐藏），不加载 cli.ts 本体（守护进程
  // 常驻保持轻）；前奏只做旧名提示 + 家目录迁移，与 main 同序。
  if (argv[0] === "browser-egress-proxy") {
    if (isAngelAlias(process.argv[1] ?? "")) {
      process.stderr.write("提示：angel 已改名 nyra，请改用 nyra 命令。\n");
    }
    ensureNyraHome();
    const { browserEgressProxyMain } = await import("./browserEgressDaemon.ts");
    return browserEgressProxyMain(argv.slice(1), resolveHome());
  }
  const fast = tryFastPath(argv);
  if (fast !== null) return fast;
  const { main } = await import("./cli.ts");
  return main(argv);
}

if (import.meta.main) {
  entryMain(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err) => {
      process.stderr.write(t("err.prefix", { err: err instanceof Error ? err.message : String(err) }) + "\n");
      process.exitCode = 1;
    });
}
