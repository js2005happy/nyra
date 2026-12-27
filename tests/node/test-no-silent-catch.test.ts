// tests/node/test-no-silent-catch.test.ts — 把「禁止 catch {} 吞掉异常」钉成测试。
//
// 出处：docs/VISION-NEXT.md 第七条（判断标准）第 5 条提出的工程纪律
//   「任何 catch 分支都要么降级为显式说明，要么向上抛，禁止 catch {} 吞掉」，
//   并建议直接做成 lint/测试。这条一直只是文字，没有机检。
//
// 规则（比字面更实用）：**catch 块体里既没有语句、也没有任何注释 = 违规**。
//   · `catch { /* 忽略：Windows 没有 POSIX 位 */ }` → 通过（显式说明）
//   · `catch { reportError(e) }` → 通过（有语句）
//   · `catch {}` / `catch (e) { }` → **失败**
//
// 为什么先屏蔽字符串/注释再扫：
//   直接正则会扫到 `src/cdpBrowser.ts` 里注入到页面的 JS 字符串
//   （`try{el.select();}catch(e){}`）和 `src/windowsSandbox.ts` 里的 PowerShell 文本
//   （`try { $p.Kill() } catch {}`）——那些是被当作文本发出去的内容，不是我们的 catch。
//   main 上用裸正则扫出 6 处「空 catch」，全员假阳性。
import { test, expect } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

/**
 * 把字符串/模板/注释替换成空格（保留换行与长度），返回等长的「纯代码」文本。
 * 模板字面量里的 `${ … }` 会切回代码模式（按花括号深度配对）。
 */
function maskNonCode(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const stack: { mode: "code" | "template"; depth: number }[] = [{ mode: "code", depth: 0 }];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const top = stack[stack.length - 1]!;
    const c = text[i]!;
    const c2 = text[i + 1];
    if (top.mode === "template") {
      if (c === "\\") { blank(i, i + 2); i += 2; continue; }
      if (c === "`") { blank(i, i + 1); stack.pop(); i++; continue; }
      if (c === "$" && c2 === "{") { blank(i, i + 2); stack.push({ mode: "code", depth: 0 }); i += 2; continue; }
      if (c !== "\n") out[i] = " ";
      i++;
      continue;
    }
    // code
    if (c === "/" && c2 === "/") {
      let j = i;
      while (j < n && text[j] !== "\n") j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "/" && c2 === "*") {
      const end = text.indexOf("*/", i + 2);
      const j = end < 0 ? n : end + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === q) { j++; break; }
        if (text[j] === "\n") break;
        j++;
      }
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "`") { blank(i, i + 1); stack.push({ mode: "template", depth: 0 }); i++; continue; }
    if (c === "{" && stack.length > 1) { top.depth++; i++; continue; }
    if (c === "}" && stack.length > 1) {
      if (top.depth === 0) { blank(i, i + 1); stack.pop(); i++; continue; }
      top.depth--;
      i++;
      continue;
    }
    i++;
  }
  return out.join("");
}

interface Violation { file: string; line: number }

function scanSource(label: string, text: string): Violation[] {
  const masked = maskNonCode(text);
  const out: Violation[] = [];
  const re = /\bcatch\s*(?:\([^)]*\))?\s*\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    if (m[1]!.trim() !== "") continue; // 有语句 → 不是空 catch
    // 原文本的同一区间里有没有注释（显式说明）
    const open = m[0].indexOf("{");
    const rawBody = text.slice(m.index + open + 1, m.index + m[0].length - 1);
    if (/\/\/|\/\*/.test(rawBody)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    out.push({ file: label, line });
  }
  return out;
}

function walkTs(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkTs(p, acc);
    else if (name.endsWith(".ts")) acc.push(p);
  }
  return acc;
}

test("N1 src 下不存在「无语句、也无注释」的空 catch", () => {
  const files = walkTs(SRC);
  // 防止扫描本身失效（目录路径写错会得到 0 文件、测试假绿）
  expect(files.length).toBeGreaterThan(100);
  const bad: Violation[] = [];
  for (const f of files) {
    const label = f.slice(ROOT.length + 1).replace(/\\/g, "/");
    bad.push(...scanSource(label, readFileSync(f, "utf-8")));
  }
  expect(bad).toEqual([]);
});

test("N2 扫描器自身：字符串/模板/注释里的 catch 不算，真空 catch 才抓", () => {
  const cases: { name: string; src: string; expect: number }[] = [
    { name: "裸空 catch", src: "try { f() } catch {}", expect: 1 },
    { name: "带参数的空 catch", src: "try { f() } catch (e) { }", expect: 1 },
    { name: "带说明注释（通过）", src: "try { f() } catch { /* 忽略：不支持 */ }", expect: 0 },
    { name: "有语句（通过）", src: "try { f() } catch (e) { report(e) }", expect: 0 },
    { name: "字符串里的 catch（不算）", src: 'const js = "try{f()}catch(e){}";', expect: 0 },
    { name: "模板字面量里的 catch（不算）", src: "const s = `try{f()}catch(e){}`;", expect: 0 },
    { name: "注释里的 catch（不算）", src: "// try { f() } catch {}\nconst a = 1;", expect: 0 },
    { name: "模板 ${} 里的真 catch（要抓）", src: "const s = `${(() => { try { f() } catch {} })()}`;", expect: 1 },
  ];
  for (const c of cases) {
    expect({ name: c.name, count: scanSource("x.ts", c.src).length }).toEqual({ name: c.name, count: c.expect });
  }
});
