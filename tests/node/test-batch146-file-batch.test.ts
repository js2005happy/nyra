// 第 146 批守卫：计划式文件批处理（本地假文件）。
// 覆盖：扫描有界/软链跳过、哈希去重分组与保留建议、
// 重命名计划冲突明示、归档分桶、dry-run 不改动、执行+复核、
// 冲突整单拒绝、源变化中止、delete 动作拒绝。
import { describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  executePlan, findDuplicates, planArchive, planDedup, planRename,
  previewPlanMarkdown, scanFiles,
} from "../../src/fileBatch.ts";

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "nyra-batch146-"));
  mkdirSync(join(root, "sub"), { recursive: true });
  writeFileSync(join(root, "a.txt"), "hello");
  writeFileSync(join(root, "sub", "b.txt"), "hello");
  writeFileSync(join(root, "sub", "c.md"), "# doc");
  writeFileSync(join(root, "IMG_1.JPG"), "jpegdata");
  writeFileSync(join(root, ".hidden"), "x");
  symlinkSync(join(root, "a.txt"), join(root, "link.txt"));
  return root;
}

describe("batch146 文件批处理", () => {
  test("扫描：隐藏/软链跳过明示、总量与截断", () => {
    const root = fixture();
    const scan = scanFiles(root);
    expect(scan.files.map((f) => f.rel)).toEqual([
      "a.txt", "IMG_1.JPG", "sub/b.txt", "sub/c.md",
    ]);
    expect(scan.skippedSymlinks).toEqual(["link.txt"]);
    expect(scan.truncated).toBe(false);
    expect(scan.totalBytes).toBe(5 + 5 + 5 + 8);
    const capped = scanFiles(root, { maxFiles: 2 });
    expect(capped.files.length).toBe(2);
    expect(capped.truncated).toBe(true);
  });

  test("去重：同哈希分组、保留建议确定性、浪费字节", () => {
    const root = fixture();
    const groups = findDuplicates(scanFiles(root).files);
    expect(groups.length).toBe(1);
    expect(groups[0]?.keeper.rel).toBe("a.txt");
    expect(groups[0]?.duplicates.map((d) => d.rel)).toEqual(["sub/b.txt"]);
    expect(groups[0]?.wastedBytes).toBe(5);
  });

  test("重命名计划：序号/小写扩展名、目标互撞冲突明示", () => {
    const root = fixture();
    const scan = scanFiles(root);
    const plan = planRename(scan, { lowerCaseExt: true });
    expect(plan.items.map((i) => i.to.endsWith("IMG_1.jpg"))).toEqual([true]);
    expect(plan.unchanged).toBe(3);
    // find/replace 把 a.txt 与 sub/b.txt 都改成同名不互撞（不同目录）；
    // 序号重命名同目录互撞场景：sub 内两文件序号不同不撞，
    // 用 prefix 制造与已有文件互撞：
    writeFileSync(join(root, "x-a.txt"), "other");
    const scan2 = scanFiles(root);
    const clash = planRename(scan2, { prefix: "x-" });
    expect(clash.conflicts.some((c) => c.reason.includes("目标已存在"))).toBe(true);
    expect(() => executePlan(clash, { dryRun: false })).toThrow("整单拒绝");
  });

  test("归档计划：按扩展名分桶、预览 Markdown", () => {
    const root = fixture();
    const dest = join(root, "archive");
    const plan = planArchive(scanFiles(root), { by: "ext", destDir: dest });
    expect(plan.conflicts).toEqual([]);
    expect(plan.items.some((i) => i.to === join(dest, "txt", "a.txt"))).toBe(true);
    expect(plan.items.some((i) => i.to === join(dest, "md", "c.md"))).toBe(true);
    const md = previewPlanMarkdown(plan);
    expect(md).toContain("dry-run，未执行");
    expect(md).toContain(plan.fingerprint);
  });

  test("dry-run 不改动；执行隔离去重并复核，delete 拒绝", () => {
    const root = fixture();
    const scan = scanFiles(root);
    const groups = findDuplicates(scan.files);
    expect(() => planDedup(scan, groups, { action: "delete" })).toThrow("默认不真删");
    const report = planDedup(scan, groups, { action: "report" });
    expect(report.items).toEqual([]);
    expect(report.wastedBytes).toBe(5);
    const qdir = join(root, "quarantine");
    const plan = planDedup(scan, groups, { action: "quarantine", quarantineDir: qdir });
    const dry = executePlan(plan);
    expect(dry.dryRun).toBe(true);
    expect(existsSync(join(root, "sub", "b.txt"))).toBe(true);
    const done = executePlan(plan, { dryRun: false });
    expect(done.verified).toBe(1);
    expect(done.verifyFailures).toEqual([]);
    expect(existsSync(join(root, "sub", "b.txt"))).toBe(false);
    expect(readFileSync(join(qdir, "sub", "b.txt"), "utf8")).toBe("hello");
    expect(existsSync(join(root, "a.txt"))).toBe(true);
  });

  test("源自计划后变化：该项中止明示、目标不产生", () => {
    const root = fixture();
    const scan = scanFiles(root);
    const plan = planRename(scan, { prefix: "new-" });
    writeFileSync(join(root, "a.txt"), "changed-longer");
    const done = executePlan(plan, { dryRun: false });
    const aResult = done.results.find((r) => r.from.endsWith("a.txt"));
    expect(aResult?.status).toBe("failed");
    expect(aResult?.detail).toContain("自计划后变化");
    expect(existsSync(join(root, "new-a.txt"))).toBe(false);
    expect(done.results.filter((r) => r.status === "done").length).toBe(3);
  });
});
