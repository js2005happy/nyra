// 第 159 批守卫：tsconfig extends 链 paths 继承（158 批残余）。
// 覆盖：父 paths 继承+相对父目录、子 paths 整表替换、baseUrl 最近定义、
// extends 数组后者优先、成环/包名/解析不到明示拒绝、无解析器拒绝、
// inspect code 根内链解析与逃逸拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CodeGraphError, parseTsconfigPaths, parseTsconfigPathsWithExtends,
  type TsconfigExtendsSource,
} from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

function resolver(files: Record<string, TsconfigExtendsSource>) {
  return (spec: string, fromDir: string) => files[`${fromDir}|${spec}`] ?? null;
}

describe("batch159 tsconfig extends", () => {
  test("继承父 paths，目标相对父配置目录", () => {
    const aliases = parseTsconfigPathsWithExtends(
      '{"extends":"./configs/base.json","compilerOptions":{"strict":true}}',
      resolver({
        "|./configs/base.json": {
          text: '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
          dir: "configs", id: "configs/base.json",
        },
      }),
    );
    expect(aliases).toEqual({ "@/*": ["configs/src/*"] });
  });

  test("子 paths 整表替换父表；baseUrl 取最近定义并按其目录解析", () => {
    const parent: TsconfigExtendsSource = {
      text: '{"compilerOptions":{"baseUrl":"lib","paths":{"@old/*":["old/*"]}}}',
      dir: "configs", id: "configs/base.json",
    };
    const child = '{"extends":"./configs/base.json","compilerOptions":{"paths":{"@/*":["app/*"]}}}';
    // 子 paths 替换父 paths；baseUrl 继承父的 configs/lib
    expect(parseTsconfigPathsWithExtends(child, resolver({ "|./configs/base.json": parent })))
      .toEqual({ "@/*": ["configs/lib/app/*"] });
    const childBase = '{"extends":"./configs/base.json","compilerOptions":{"baseUrl":".","paths":{"@/*":["app/*"]}}}';
    expect(parseTsconfigPathsWithExtends(childBase, resolver({ "|./configs/base.json": parent })))
      .toEqual({ "@/*": ["app/*"] });
  });

  test("extends 数组后者优先，多层链", () => {
    const files = {
      "|./a.json": {
        text: '{"extends":"./grand.json","compilerOptions":{"paths":{"@/*":["a/*"]}}}',
        dir: "", id: "a.json",
      },
      "|./grand.json": {
        text: '{"compilerOptions":{"paths":{"@/*":["grand/*"]}}}',
        dir: "", id: "grand.json",
      },
      "|./b.json": {
        text: '{"compilerOptions":{"paths":{"@/*":["b/*"]}}}',
        dir: "", id: "b.json",
      },
    };
    expect(parseTsconfigPathsWithExtends(
      '{"extends":["./a.json","./b.json"]}', resolver(files),
    )).toEqual({ "@/*": ["b/*"] });
    expect(parseTsconfigPathsWithExtends(
      '{"extends":"./a.json"}', resolver(files),
    )).toEqual({ "@/*": ["a/*"] });
  });

  test("拒绝：成环/包名 extends/解析不到/坏形状", () => {
    const cyclic = {
      "|./a.json": { text: '{"extends":"./b.json"}', dir: "", id: "a.json" },
      "|./b.json": { text: '{"extends":"./a.json"}', dir: "", id: "b.json" },
    };
    // 根 id 为 tsconfig.json，a→b→a 成环
    expect(() => parseTsconfigPathsWithExtends('{"extends":"./a.json"}', resolver(cyclic)))
      .toThrow(/成环/);
    // 第 160 批：包名 extends 交解析器，解析不到明示拒绝
    expect(() => parseTsconfigPathsWithExtends('{"extends":"@tsconfig/node20"}', resolver({})))
      .toThrow(/解析不到/);
    expect(() => parseTsconfigPathsWithExtends('{"extends":"./missing.json"}', resolver({})))
      .toThrow(/解析不到/);
    expect(() => parseTsconfigPathsWithExtends('{"extends":42}', resolver({})))
      .toThrow(CodeGraphError);
    expect(() => parseTsconfigPathsWithExtends('{"extends":[]}', resolver({})))
      .toThrow(CodeGraphError);
  });

  test("parseTsconfigPaths 带 extends 明示拒绝，不静默漏父别名", () => {
    expect(() => parseTsconfigPaths('{"extends":"./base.json"}')).toThrow(/extends/);
    expect(parseTsconfigPaths('{"compilerOptions":{"paths":{"@/*":["src/*"]}}}'))
      .toEqual({ "@/*": ["src/*"] });
  });

  test("inspect code：根内 extends 链生效，逃逸/软链拒绝", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch159-"));
    try {
      mkdirSync(join(dir, "configs"));
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "configs", "base.json"),
        '{"compilerOptions":{"paths":{"@/*":["../src/*"]}}}');
      // 省 .json 后缀
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"./configs/base"}');
      writeFileSync(join(dir, "src", "util.ts"),
        "export function helper(): number { return 1; }\n");
      writeFileSync(join(dir, "src", "main.ts"), [
        'import { helper } from "@/util.ts";',
        "export const total = helper();",
      ].join("\n"));
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("paths 别名：1 条");
      expect(out).toContain("未解析导入：0");
      expect(out).toContain("src/util.ts:1");
      // 逃出根目录
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"../outside.json"}');
      await expect(inspectCode(dir, "helper")).rejects.toThrow(/逃出根目录/);
      // 软链父配置
      symlinkSync(join(dir, "configs", "base.json"), join(dir, "link.json"));
      writeFileSync(join(dir, "tsconfig.json"), '{"extends":"./link.json"}');
      await expect(inspectCode(dir, "helper")).rejects.toThrow(/符号链接/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
