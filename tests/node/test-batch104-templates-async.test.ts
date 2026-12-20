// tests/node/test-batch104-templates-async.test.ts — 第 104 批子任务 A。
// 钉住的事：
//   - loadTemplateLedgerAsync/listTemplatesAsync/getTemplateEntryAsync/
//     loadTemplateDefinitionAsync 与同步基线逐项等价（空账本、已装模板、
//     id/name 双认、查无此模板/定义文件丢了/file 非 basename 文案逐字）；
//   - 账本损坏（坏 JSON）与格式无效：async 同样备份 .corrupt-* 后抛
//     逐字文案，原文件不动；
//   - 定义文件是符号链接（含悬空）：async 同样拒绝，不跟随读区外文件；
//   - 同步版四件套标 @deprecated 第 104 批登记；templates 内 async
//     调用方（trial/run/show/list/importBuiltinAsync）已切 Async 双生，
//     plan* 同步判定核仍走同步版（不破坏 sync/async 共用核）。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUILTIN_TEMPLATE_EXPENSE_REVIEW, getTemplateEntry, getTemplateEntryAsync,
  listTemplates, listTemplatesAsync, loadTemplateDefinition,
  loadTemplateDefinitionAsync, loadTemplateLedger, loadTemplateLedgerAsync,
  templatesDir, templatesLedgerPath,
} from "../../src/templates.ts";
import type { TemplateLedgerEntry } from "../../src/templates.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b104-${tag}-`));

function entry(file = "expense_review.yaml"): TemplateLedgerEntry {
  return {
    id: "expense_review", name: "expense_review", version: "1.0.0", file,
    status: "draft", source: "builtin", trialRunId: null, trialAt: null,
    trialAcceptance: null, activatedAt: null,
    installedAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
}

function seed(home: string, file = "expense_review.yaml"): void {
  mkdirSync(templatesDir(home), { recursive: true });
  writeFileSync(
    templatesLedgerPath(home),
    JSON.stringify({ version: 1, templates: [entry(file)] }, null, 2) + "\n",
    "utf-8",
  );
}

function corruptBackups(home: string): string[] {
  return readdirSync(home).filter((f) => f.startsWith("templates.json.corrupt-"));
}

async function asyncError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected rejection");
}

function syncError(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected throw");
}

test("batch104: 空 home 双生等价（空账本/空列表/查无条目/查无模板文案）", async () => {
  const home = tmpHome("empty");
  try {
    expect(await loadTemplateLedgerAsync(home)).toEqual(loadTemplateLedger(home));
    expect(await loadTemplateLedgerAsync(home)).toEqual({ version: 1, templates: [] });
    expect(await listTemplatesAsync(home)).toEqual(listTemplates(home));
    expect(await getTemplateEntryAsync(home, "expense_review")).toBeNull();
    expect(getTemplateEntry(home, "expense_review")).toBeNull();
    const syncMsg = syncError(() => loadTemplateDefinition(home, "expense_review"));
    expect(syncMsg).toBe("没有这个模板：expense_review（先 nyra template list 看看）");
    expect(await asyncError(loadTemplateDefinitionAsync(home, "expense_review"))).toBe(syncMsg);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch104: 已装模板双生等价（账本/列表/id 与 name 双认/定义全文）", async () => {
  const home = tmpHome("seeded");
  try {
    seed(home);
    writeFileSync(
      join(templatesDir(home), "expense_review.yaml"),
      BUILTIN_TEMPLATE_EXPENSE_REVIEW, "utf-8",
    );
    expect(await loadTemplateLedgerAsync(home)).toEqual(loadTemplateLedger(home));
    expect(await listTemplatesAsync(home)).toEqual(listTemplates(home));
    expect(await getTemplateEntryAsync(home, "expense_review"))
      .toEqual(getTemplateEntry(home, "expense_review"));
    expect(await getTemplateEntryAsync(home, "nope")).toBeNull();
    const syncLoaded = loadTemplateDefinition(home, "expense_review");
    const asyncLoaded = await loadTemplateDefinitionAsync(home, "expense_review");
    expect(asyncLoaded).toEqual(syncLoaded);
    expect(asyncLoaded.text).toBe(BUILTIN_TEMPLATE_EXPENSE_REVIEW);
    expect(asyncLoaded.def.name).toBe("expense_review");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch104: 账本损坏与格式无效 async 同样备份后抛逐字文案、原文件不动", async () => {
  const corrupt = tmpHome("corrupt");
  const invalid = tmpHome("invalid");
  try {
    writeFileSync(templatesLedgerPath(corrupt), "{不是 JSON", "utf-8");
    expect(syncError(() => loadTemplateLedger(corrupt)))
      .toBe("模板账本损坏，已备份，请检查后恢复");
    expect(corruptBackups(corrupt).length).toBe(1);
    expect(await asyncError(loadTemplateLedgerAsync(corrupt)))
      .toBe("模板账本损坏，已备份，请检查后恢复");
    expect(corruptBackups(corrupt).length).toBe(2);
    expect(readFileSync(templatesLedgerPath(corrupt), "utf-8")).toBe("{不是 JSON");
    for (const backup of corruptBackups(corrupt)) {
      expect(readFileSync(join(corrupt, backup), "utf-8")).toBe("{不是 JSON");
    }

    writeFileSync(
      templatesLedgerPath(invalid),
      JSON.stringify({ version: 2, templates: [] }), "utf-8",
    );
    expect(syncError(() => loadTemplateLedger(invalid)))
      .toBe("模板账本格式无效，已备份");
    expect(await asyncError(loadTemplateLedgerAsync(invalid)))
      .toBe("模板账本格式无效，已备份");
    expect(corruptBackups(invalid).length).toBe(2);
  } finally {
    rmSync(corrupt, { recursive: true, force: true });
    rmSync(invalid, { recursive: true, force: true });
  }
});

test("batch104: 定义文件软链（含悬空）async 同样拒绝、缺文件/file 无效文案逐字", async () => {
  const linked = tmpHome("linked");
  const dangling = tmpHome("dangling");
  const missing = tmpHome("missing");
  const badFile = tmpHome("badfile");
  try {
    seed(linked);
    const outside = join(linked, "outside.yaml");
    writeFileSync(outside, BUILTIN_TEMPLATE_EXPENSE_REVIEW, "utf-8");
    symlinkSync(outside, join(templatesDir(linked), "expense_review.yaml"));
    const syncMsg = syncError(() => loadTemplateDefinition(linked, "expense_review"));
    expect(syncMsg).toBe("拒绝操作符号链接路径：expense_review.yaml");
    expect(await asyncError(loadTemplateDefinitionAsync(linked, "expense_review")))
      .toBe(syncMsg);

    seed(dangling);
    symlinkSync(
      join(dangling, "不存在.yaml"),
      join(templatesDir(dangling), "expense_review.yaml"),
    );
    expect(await asyncError(loadTemplateDefinitionAsync(dangling, "expense_review")))
      .toBe("拒绝操作符号链接路径：expense_review.yaml");

    seed(missing);
    expect(syncError(() => loadTemplateDefinition(missing, "expense_review")))
      .toBe("模板定义文件丢了：expense_review.yaml");
    expect(await asyncError(loadTemplateDefinitionAsync(missing, "expense_review")))
      .toBe("模板定义文件丢了：expense_review.yaml");

    seed(badFile, "../expense_review.yaml");
    expect(syncError(() => loadTemplateDefinition(badFile, "expense_review")))
      .toBe("模板账本 file 无效：../expense_review.yaml");
    expect(await asyncError(loadTemplateDefinitionAsync(badFile, "expense_review")))
      .toBe("模板账本 file 无效：../expense_review.yaml");
  } finally {
    for (const home of [linked, dangling, missing, badFile]) {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test("batch104: 同步版标 deprecated 104、async 调用方已切、plan 核仍同步", () => {
  const src = readFileSync(join(root, "src", "templates.ts"), "utf-8");
  for (const name of [
    "loadTemplateLedger", "listTemplates", "getTemplateEntry",
    "loadTemplateDefinition",
  ]) {
    expect(src).toContain(
      `@deprecated 第 104 批登记：async 路径改用 ${name}Async`,
    );
    expect(src).toContain(`export async function ${name}Async(`);
  }
  // async 调用方已切：trial/run/show 三处定义读、trial 两处账本读、
  // list 一处、importBuiltinAsync 一处条目查。
  expect(src.match(/await loadTemplateDefinitionAsync\(home, id\)/g)?.length).toBe(3);
  expect(src.match(/await loadTemplateLedgerAsync\(home\)/g)?.length).toBe(4);
  expect(src).toContain("await listTemplatesAsync(home)");
  expect(src).toContain("await getTemplateEntryAsync(home, id)");
  // plan* 同步判定核不破坏：仍经同步版读（sync/async 共用核）。
  for (const plan of ["planImportTemplateText", "planActivateTemplate", "planRemoveTemplate"]) {
    const start = src.indexOf(`function ${plan}(`);
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect(body).not.toContain("Async(");
  }
});
