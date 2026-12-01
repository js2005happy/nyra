// scripts/check-release-eval.ts — 发版前金标门禁（十年清单第 7 项）。
//
//   打 tag 之前跑一次：
//     bun scripts/check-release-eval.ts [--eval-dir <评测结果目录>]
//   默认看 docs/eval-results。要求有一份新鲜的 pass^3 全过报告
//   （内置 20 题、源码版本等于当前 HEAD、已跑完、同目录有成本－质量表）。
//   纯本地检查，不调模型、不联网；发版是人工动作，CI 不跑真评测。
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { findReleaseEvalReport } from "../src/eval/releaseGate.ts";

const root = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
function flag(name: string): string | null {
  const i = args.indexOf(name);
  if (i < 0 || !args[i + 1] || args[i + 1].startsWith("--")) return null;
  return args[i + 1];
}
const unknown = args.filter(
  (a) => a.startsWith("--") && a !== "--eval-dir",
);
if (unknown.length > 0) {
  console.error("用法：bun scripts/check-release-eval.ts [--eval-dir <评测结果目录>]");
  process.exit(2);
}
const evalDir = resolve(root, flag("--eval-dir") ?? "docs/eval-results");
const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
if (head.status !== 0) {
  console.error("发版门禁不通过：无法确定当前源码版本");
  process.exit(1);
}
const check = findReleaseEvalReport(evalDir, head.stdout.trim());
if (check.ok) {
  console.log(`发版门禁通过：${check.reason}`);
  if (check.reportPath) console.log(`报告：${check.reportPath}`);
} else {
  console.error(`发版门禁不通过：${check.reason}`);
  process.exit(1);
}
