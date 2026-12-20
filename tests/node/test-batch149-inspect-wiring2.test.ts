// 第 149 批守卫：inspect 接线二期（office/bundle/index/artifact，只读，本地假数据）。
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INSPECT_CAPABILITIES, handleInspect, inspectArtifact, inspectBundle,
  inspectIndex, inspectOffice,
} from "../../src/inspectCli.ts";
import { buildOffice } from "../../src/office.ts";
import { exportPortableBundle } from "../../src/portableBundle.ts";
import { UnifiedIndex } from "../../src/unifiedIndex.ts";
import { ArtifactWorkbench } from "../../src/artifactWorkbench.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-inspect2-"));

function salesXlsx(d: string): string {
  const buf = buildOffice({
    format: "xlsx",
    title: "销售表",
    sheets: [{
      name: "销售",
      headers: [{ value: "区域" }, { value: "金额" }],
      rows: [
        [{ value: "华东" }, { value: 100, source: "财报" }],
        [{ value: "华东" }, { value: 300, source: "财报" }],
        [{ value: "合计" }, { value: 999, formula: "SUM(B2:B3)", source: "财报" }],
      ],
    }],
  }).buffer;
  const p = join(d, "sales.xlsx");
  writeFileSync(p, buf);
  return p;
}

describe("batch149 inspect 接线二期", () => {
  test("能力清单扩至 9 项全只读，写旗标与未知旗标拒绝", async () => {
    expect(INSPECT_CAPABILITIES).toHaveLength(15); // 第205批扩至15（pdf）
    expect(INSPECT_CAPABILITIES.every((c) => c.readOnly)).toBe(true);
    expect(await handleInspect(["office", "x.xlsx", "--write"])).toBe(2);
    expect(await handleInspect(["bundle", ".", "--bogus"])).toBe(2);
    expect(await handleInspect(["office", "x.xlsx", "--pivot-row"])).toBe(1);
  });

  test("office 结构/公式重算/透视只读，原文件不变", async () => {
    const d = dir();
    const p = salesXlsx(d);
    const before = readFileSync(p);
    const structure = await inspectOffice(p);
    expect(structure).toContain("格式：xlsx");
    expect(structure).toContain("表 销售");
    expect(structure).toContain("SUM(B2:B3)");
    const evaluated = await inspectOffice(p, { evalFormulas: true });
    expect(evaluated).toContain("公式重算");
    expect(evaluated).toContain("= 400");
    const pivot = await inspectOffice(p, { sheet: "销售", pivotRow: "区域", pivotValue: "金额", pivotAgg: "sum" });
    expect(pivot).toContain("透视");
    expect(pivot).toContain("华东");
    await expect(inspectOffice(p, { pivotRow: "区域" })).rejects.toThrow("--sheet");
    await expect(inspectOffice(p, { sheet: "销售", pivotRow: "区域", pivotAgg: "median" })).rejects.toThrow("--pivot-agg");
    expect(readFileSync(p).equals(before)).toBe(true);
  });

  test("bundle 校验与导入预检不写入目标", async () => {
    const d = dir();
    const bundleDir = join(d, "bundle");
    exportPortableBundle(bundleDir, [
      { category: "memory", path: "MEMORY.md", content: "# 记忆\n" },
      { category: "rules", path: "SOUL.md", content: "# 规则\n" },
    ]);
    const out = await inspectBundle(bundleDir);
    expect(out).toContain("结果：通过");
    expect(out).toContain("MEMORY.md");

    const target = join(d, "target");
    mkdirSync(join(target, "memory"), { recursive: true });
    writeFileSync(join(target, "memory", "MEMORY.md"), "# 旧记忆\n");
    const preview = await inspectBundle(bundleDir, target);
    expect(preview).toContain("导入预检");
    expect(preview).toContain("冲突（须机主决定）：1");
    expect(preview).toContain("将新增：1");
    expect(readFileSync(join(target, "memory", "MEMORY.md"), "utf8")).toBe("# 旧记忆\n");
  });

  test("index 查询与 artifact 摘要", async () => {
    const d = dir();
    const index = new UnifiedIndex();
    index.upsert([
      { kind: "file", sourceId: "a.md", title: "机器人调试笔记", body: "工业机器人调试步骤与安全检查", locator: "notes/a.md", visibility: "public" },
      { kind: "mail", sourceId: "m1", title: "会议通知", body: "周五评审", locator: "inbox/m1", visibility: "public" },
    ]);
    const ip = join(d, "index.json");
    writeFileSync(ip, JSON.stringify(index.toState()));
    const hits = await inspectIndex(ip, "机器人");
    expect(hits).toContain("机器人调试笔记");
    expect(hits).toContain("notes/a.md");
    await expect(inspectIndex(ip, "x", { kind: "bogus" })).rejects.toThrow("--kind");
    await expect(inspectIndex(ip, "x", { limit: "0" })).rejects.toThrow("--limit");

    const wb = new ArtifactWorkbench("demo-doc");
    wb.addVersion({ title: "演示", kind: "markdown", content: "# 一\n" });
    wb.addVersion({ title: "演示", kind: "markdown", content: "# 二\n" });
    const ap = join(d, "artifact.json");
    writeFileSync(ap, JSON.stringify(wb.toState()));
    const summary = await inspectArtifact(ap);
    expect(summary).toContain("demo-doc");
    expect(summary).toContain("main");
  });
});
