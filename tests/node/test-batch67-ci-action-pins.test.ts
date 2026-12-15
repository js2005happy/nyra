// tests/node/test-batch67-ci-action-pins.test.ts — 第 67 批子任务 C 守卫。
// CI actions 全部钉完整 40 位 commit SHA（第 66 批登记 35 处未钉）：
// tag/分支是可变引用，上游被攻陷或 tag 被挪动时 CI 会静默跑新代码；
// 钉 SHA 后升级必须显式改 SHA。行尾注释保留原 tag（如 `# v4`），
// 方便人看版本、也方便将来批量核对升级。本地 action（./ 开头）
// 代码就在本仓库里，不钉；docker:// 引用须带 sha256 摘要。
// 另外钉住 dtolnay/rust-toolchain 的特殊口径：原 @stable 的分支名
// 本身表示工具链，钉 SHA 后必须显式写 with.toolchain: stable，
// 且 SHA 须取 master 历史内的提交（上游 README 要求，分支专属
// 提交在分支移动后可能被回收）。
// 本文件只做文本级守门（仓库里没有 YAML 解析器），不联网。
import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WF = join(process.cwd(), ".github", "workflows");

interface UseLine {
  file: string;
  line: number;
  ref: string;
  comment: string;
}

function collectUses(): { files: string[]; uses: UseLine[] } {
  const files = readdirSync(WF).filter((n) => n.endsWith(".yml") || n.endsWith(".yaml")).sort();
  const uses: UseLine[] = [];
  for (const file of files) {
    const lines = readFileSync(join(WF, file), "utf-8").split("\n");
    lines.forEach((raw, i) => {
      const m = raw.match(/^\s*-?\s*uses:\s*"?([^"\s#]+)"?\s*(?:#\s*(.*))?$/);
      if (m) uses.push({ file, line: i + 1, ref: m[1], comment: (m[2] ?? "").trim() });
    });
  }
  return { files, uses };
}

test("Batch67CiActionPinsTest.test_all_workflow_actions_pinned_to_full_sha", () => {
  const { files, uses } = collectUses();
  // 解析器自检：文件与 uses 数对不上说明正则漏了行，守卫等于没守。
  expect(files.length).toBeGreaterThanOrEqual(6);
  expect(uses.length).toBeGreaterThanOrEqual(35);
  const pinned = /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/;
  for (const u of uses) {
    const where = `${u.file}:${u.line} uses: ${u.ref}`;
    if (u.ref.startsWith("./") || u.ref.startsWith("../")) continue; // 本地 action 不钉
    if (u.ref.startsWith("docker://")) {
      expect(u.ref, `${where} 须带 sha256 摘要`).toMatch(/@sha256:[0-9a-f]{64}$/);
      continue;
    }
    expect(u.ref, `${where} 未钉完整 40 位 SHA`).toMatch(pinned);
    // 行尾注释须写明原 tag/版本，否则没人知道这串 SHA 对应哪一版。
    expect(u.comment.length, `${where} 缺原版本注释`).toBeGreaterThan(0);
  }
});

test("Batch67CiActionPinsTest.test_same_action_uses_same_sha_everywhere", () => {
  const { uses } = collectUses();
  const byAction = new Map<string, Set<string>>();
  for (const u of uses) {
    const at = u.ref.lastIndexOf("@");
    if (at < 0) continue;
    const action = u.ref.slice(0, at);
    if (!byAction.has(action)) byAction.set(action, new Set());
    byAction.get(action)!.add(u.ref.slice(at + 1));
  }
  // 同一 action 在各 workflow 里只许一个 SHA，防只升级一半、版本漂移。
  for (const [action, shas] of byAction) {
    expect([...shas], `${action} 出现多个 SHA: ${[...shas].join(", ")}`).toHaveLength(1);
  }
});

test("Batch67CiActionPinsTest.test_rust_toolchain_keeps_stable_toolchain_input", () => {
  const yml = readFileSync(join(WF, "desktop.yml"), "utf-8");
  const step = yml.match(/uses: dtolnay\/rust-toolchain@[0-9a-f]{40}[^\n]*\n\s+with:\n((?:\s{10,}[^\n]*\n)+)/);
  expect(step).not.toBeNull();
  // 原 @stable 靠分支名选工具链；钉 SHA 后不写 toolchain 就会
  // 落到该提交的默认值，语义悄悄变掉——必须显式写 stable。
  expect(step![1]).toContain("toolchain: stable");
});
