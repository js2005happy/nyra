// src/pdfCmap.ts — 第 173 批：ToUnicode CMap 解析叶模块。
//
// 原在 knowledge.ts（缺口 33 第二批），抽出供 pdfText.ts 共用，
// 避免 pdfText 为解 CMap 拉入整个知识库。knowledge.ts 再导出
// parseToUnicodeCMap 保旧路径。零依赖。
export interface PdfCmap { map: Map<number, string>; codeSize: number }

/** 缺口 33 第二批：ToUnicode CMap 解析（bfchar / bfrange，含数组式
 * bfrange）。目标串按 UTF-16BE 解（代理对拼成一个码点）。返回映射与
 * 码长（由 codespacerange 推断：<00>-<FF> 为 1 字节，<0000>-<FFFF> 为 2 字节）。 */
export function parseToUnicodeCMap(cmapText: string): PdfCmap {
  const map = new Map<number, string>();
  let codeSize = 2;
  const spacer = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(cmapText);
  if (spacer) {
    const m = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/.exec(spacer[1]!);
    if (m) codeSize = m[1]!.length / 2;
  }
  const decodeTarget = (hex: string): string => {
    const bytes: number[] = [];
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    let out = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const unit = (bytes[i]! << 8) | bytes[i + 1]!;
      if (unit >= 0xd800 && unit <= 0xdbff && i + 3 < bytes.length) {
        const lo = (bytes[i + 2]! << 8) | bytes[i + 3]!;
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          out += String.fromCodePoint(0x10000 + ((unit - 0xd800) << 10) + (lo - 0xdc00));
          i += 2;
          continue;
        }
      }
      out += String.fromCodePoint(unit);
    }
    return out;
  };
  const charRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let block: RegExpExecArray | null;
  while ((block = charRe.exec(cmapText)) !== null) {
    const lineRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let line: RegExpExecArray | null;
    while ((line = lineRe.exec(block[1]!)) !== null) map.set(parseInt(line[1]!, 16), decodeTarget(line[2]!));
  }
  const rangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = rangeRe.exec(cmapText)) !== null) {
    const itemRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
    let item: RegExpExecArray | null;
    while ((item = itemRe.exec(block[1]!)) !== null) {
      const lo = parseInt(item[1]!, 16);
      const hi = parseInt(item[2]!, 16);
      if (item[3] !== undefined) {
        const baseCode = decodeTarget(item[3]).codePointAt(0) ?? 0;
        // 第 54 批：bfrange 宽度封顶——一行 <00000000> <FFFFFFFF>
        // 此前数十亿次循环/Map 增长（全仓放大比最高单点）。超宽跳过。
        if (hi - lo > 65536 || map.size > 262144) continue;
        for (let c = lo; c <= hi; c++) map.set(c, String.fromCodePoint(baseCode + (c - lo)));
      } else if (item[4] !== undefined) {
        const parts = [...item[4].matchAll(/<([0-9A-Fa-f]+)>/g)];
        parts.forEach((p, i) => map.set(lo + i, decodeTarget(p[1]!)));
      }
    }
  }
  return { map, codeSize };
}

/** 按 CMap 把一串字形编号字节解成文字。先按 CMap 的码长试，不行再试
 * 另一码长；映射率低于一半返回 null（调用方直接跳过该串，不返回乱码）。 */
export function decodeWithCmap(bytes: number[], cmap: PdfCmap): string | null {
  const steps = cmap.codeSize === 2 ? [2, 1] : [1, 2];
  for (const step of steps) {
    let out = "";
    let mapped = 0;
    let total = 0;
    for (let i = 0; i + step <= bytes.length; i += step) {
      total++;
      let code = 0;
      for (let j = 0; j < step; j++) code = (code << 8) | bytes[i + j]!;
      const ch = cmap.map.get(code);
      if (ch !== undefined) { out += ch; mapped++; }
    }
    if (total && mapped / total >= 0.5) return out;
  }
  return null;
}

