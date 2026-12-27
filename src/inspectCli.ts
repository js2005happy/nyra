// src/inspectCli.ts — 第 148/149/150/152/205 批：新模块只读接线（CLI 动态载入，不进静态图）。
// 只读面：project/research/schedule 摘要、files dry-run、code 符号查询、
// office 结构/公式重算/透视、pdf 文本层摘要、bundle 校验/导入预检、index 查询、artifact 摘要、
// rbac 矩阵校验/单点判定、reliability 账本摘要、voice 状态机模拟、ledger 分段清单哈希链校验、sandbox 策略缺口校验。
// 写操作默认不开放：--execute/--apply 等一律拒绝，不静默忽略；未知旗标同样拒绝。
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";

export const INSPECT_CAPABILITIES = [
  { name: "project", usage: "nyra inspect project <state.json>", readOnly: true },
  { name: "research", usage: "nyra inspect research <state.json>", readOnly: true },
  { name: "schedule", usage: "nyra inspect schedule <events.json>", readOnly: true },
  { name: "files", usage: "nyra inspect files <dir> [--prefix <p>] [--near] [--binary] [--threshold <0..1>]", readOnly: true },
  { name: "code", usage: "nyra inspect code <dir> <symbol>", readOnly: true },
  { name: "office", usage: "nyra inspect office <file> [--eval] [--sheet <名> --pivot-row <字段> [--pivot-col <字段>] [--pivot-value <字段>] [--pivot-agg sum|count|average|min|max]]", readOnly: true },
  { name: "pdf", usage: "nyra inspect pdf <file> [--max-chars <n>]", readOnly: true },
  { name: "bundle", usage: "nyra inspect bundle <dir> [--preview <目标dir>]", readOnly: true },
  { name: "index", usage: "nyra inspect index <state.json> <query> [--kind file|mail|chat|doc] [--limit <n>] [--principal <名>]", readOnly: true },
  { name: "artifact", usage: "nyra inspect artifact <state.json>", readOnly: true },
  { name: "rbac", usage: "nyra inspect rbac [matrix.json] [--role <角色> --resource <资源> --action <动作>]", readOnly: true },
  { name: "reliability", usage: "nyra inspect reliability <账本dir> [--run <runId>] [--status pending|done|failed|waived]", readOnly: true },
  { name: "voice", usage: "nyra inspect voice [events.json] [--wake <唤醒词>] [--threshold <0..1>]", readOnly: true },
  { name: "ledger", usage: "nyra inspect ledger <账本文件|账本目录>", readOnly: true },
  { name: "sandbox", usage: "nyra inspect sandbox [--level bwrap|seatbelt|jobobject|tool-level|e2b|none] [--mode read-only|workspace-write|danger-full-access] [--policy network=deny,gpu=deny] [--allow-net] [--require-kernel]", readOnly: true },
] as const;

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_CODE_FILES = 2000;
const MAX_OFFICE_BYTES = 64 * 1024 * 1024;
const MAX_PDF_BYTES = 64 * 1024 * 1024;
const DEFAULT_PDF_MAX_CHARS = 20_000;
const MAX_PDF_MAX_CHARS = 1_000_000;
const MAX_LIST_LINES = 200;
const MAX_PREVIEW_FILES = 1000;
const MAX_LEDGERS = 200;
const WRITE_FLAGS = ["--execute", "--apply", "--write", "--yes", "--force"];
const VALUE_FLAGS = ["--prefix", "--sheet", "--pivot-row", "--pivot-col", "--pivot-value", "--pivot-agg", "--preview", "--kind", "--limit", "--principal", "--role", "--resource", "--action", "--run", "--status", "--wake", "--threshold", "--level", "--mode", "--policy", "--max-chars"];
const BOOL_FLAGS = ["--eval", "--allow-net", "--require-kernel", "--near", "--binary"];

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`旗标 ${name} 缺值`);
  return v;
}

/** 有界列出，超限明示截断不静默。 */
function capped<T>(items: T[], render: (item: T) => string): string[] {
  const lines = items.slice(0, MAX_LIST_LINES).map(render);
  if (items.length > MAX_LIST_LINES) lines.push(`- …（共 ${items.length} 项，只列前 ${MAX_LIST_LINES}）`);
  return lines;
}

/** 第 318 批：根坏条目定位展示（位置/对象号/形态/原因，
 *  只列不修复；清单已在 pdfText 侧上限 100 个）。 */
const BAD_ENTRY_REASON_TEXT: Record<string, string> = {
  missing: "引用缺失",
  "not-dict": "不是字典",
  truncated: "超上限未列",
  "bad-index": "索引不合",
  "bad-spec": "区间字典不合",
  "bad-style": "样式认不出",
  "bad-start": "起始值不合",
  "odd-tail": "奇数末条无配对",
  duplicate: "重复索引已淘汰",
};
function badEntriesText(
  count: number | undefined,
  entries: readonly {
    index: number; objectNum?: number; inline?: true;
    valueKind: string; reason: string; rangeIndex?: number;
    keptIndex?: number; keptObjectNum?: number;
    keptInline?: true; keptNodeObjectNum?: number;
    keptNodeInline?: true;
  }[] | undefined,
): string {
  if (!count || !entries?.length) return "";
  return ` 坏条目 ${count} 条（${entries.map((e) =>
    `第 ${e.index} 位${e.objectNum !== undefined ? ` #${e.objectNum}` : e.inline ? "（内嵌）" : ""} ${e.valueKind} ${BAD_ENTRY_REASON_TEXT[e.reason] ?? e.reason}${e.rangeIndex !== undefined ? ` 区间索引 ${e.rangeIndex}` : ""}${e.keptIndex !== undefined ? ` 先到者第 ${e.keptIndex} 位${e.keptObjectNum !== undefined ? ` #${e.keptObjectNum}` : e.keptInline ? "（内嵌）" : ""}${e.keptNodeObjectNum !== undefined ? ` 节点 #${e.keptNodeObjectNum}` : e.keptNodeInline ? " 节点（内嵌）" : ""}` : ""}`,
  ).join("、")}）`;
}

function readJson(path: string): unknown {
  const st = statSync(path);
  if (!st.isFile()) throw new Error(`不是文件：${path}`);
  if (st.size > MAX_JSON_BYTES) throw new Error(`JSON 超过 ${MAX_JSON_BYTES} 字节上限`);
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

export async function inspectProject(path: string): Promise<string> {
  const { validateProjectState, exportProjectSummary } = await import("./projectState.ts");
  const raw = readJson(path);
  const states = (Array.isArray(raw) ? raw : [raw]).map((s) => validateProjectState(s));
  return exportProjectSummary(states);
}

export async function inspectResearch(path: string): Promise<string> {
  const { ResearchSession } = await import("./research.ts");
  return ResearchSession.fromState(readJson(path)).exportReport();
}

export async function inspectSchedule(path: string): Promise<string> {
  const raw = readJson(path);
  const events = (Array.isArray(raw) ? raw : (raw as { events?: unknown }).events) as never[];
  if (!Array.isArray(events)) throw new Error("日程 JSON 须为事件数组或 {events:[...]}");
  const { detectConflicts, exportScheduleSummary } = await import("./scheduleLoop.ts");
  const { conflicts, tight } = detectConflicts(events, { bufferMinutes: 15 });
  return exportScheduleSummary({ conflicts, tight });
}

/** files dry-run：扫描 + 重复组 + 可选重命名预览/近似去重报告，绝不执行。 */
export async function inspectFiles(
  dir: string,
  opts: string | { prefix?: string | undefined; near?: boolean; binary?: boolean; threshold?: string | undefined } = {},
): Promise<string> {
  const { prefix, near, binary, threshold } = typeof opts === "string" ? { prefix: opts } : opts;
  if (threshold !== undefined && !near && !binary) throw new Error("--threshold 须与 --near 或 --binary 同用");
  const { scanFiles, findDuplicates, findNearDuplicates, findBinaryNearDuplicates, previewNearDuplicatesMarkdown, planRename, previewPlanMarkdown } = await import("./fileBatch.ts");
  const scan = scanFiles(dir);
  const lines = [
    `# 文件批处理 dry-run（未执行）`, ``,
    `- 根目录：${scan.root}`, `- 文件：${scan.files.length}`,
    `- 跳过符号链接：${scan.skippedSymlinks.length}`, `- 截断：${scan.truncated ? "是" : "否"}`, ``,
    `## 重复组`,
  ];
  const dups = findDuplicates(scan.files);
  if (!dups.length) lines.push("- 无");
  for (const g of dups) lines.push(`- ${g.duplicates.length + 1} 个相同（各 ${g.size} 字节，保留 ${g.keeper.rel}）：${g.duplicates.map((f) => f.rel).join(", ")}`);
  if (prefix) lines.push(``, previewPlanMarkdown(planRename(scan, { prefix })));
  if (near || binary) {
    const t = threshold === undefined ? undefined : Number(threshold);
    if (t !== undefined && !Number.isFinite(t)) throw new Error(`--threshold 不是数字：${threshold}`);
    const o = t === undefined ? {} : { threshold: t };
    if (near) lines.push(``, previewNearDuplicatesMarkdown(findNearDuplicates(scan.files, o)));
    if (binary) lines.push(``, "# 二进制近似（字节 shingle，非感知哈希）", ``, previewNearDuplicatesMarkdown(findBinaryNearDuplicates(scan.files, o)));
  }
  return lines.join("\n") + "\n";
}

export async function inspectCode(dir: string, symbol: string): Promise<string> {
  const { CodeGraph, parseTsconfigPathsWithReferences } = await import("./codeGraph.ts");
  const root = resolve(dir);
  // tsconfig paths 别名（158–161 批）：根目录 tsconfig.json 沿 extends 链
  // 与 project references 解析（相对路径限根内、包名沿 node_modules
  // 向上找、拒软链、省 .json 后缀可补、裸包名认 tsconfig.json；
  // references path 可指子项目目录或配置 文件本身），失败明示抛错。
  let pathAliases: Record<string, string[]> | undefined;
  try {
    const tsconfigPath = join(root, "tsconfig.json");
    if (!lstatSync(tsconfigPath).isSymbolicLink()) {
      const readCandidate = (candidates: string[], label: string) => {
        for (const cand of candidates) {
          if (cand !== root && !cand.startsWith(root + sep)) {
            throw new Error(`tsconfig ${label} 逃出根目录，拒绝`);
          }
          let st;
          try { st = lstatSync(cand); } catch { continue; }
          if (st.isSymbolicLink()) throw new Error(`tsconfig ${label} 是符号链接，拒绝`);
          // 路径中间段软链（如 pnpm 的包目录链接）同样拒绝，不跟随。
          const relParts = relative(root, cand).split(sep);
          let probe = root;
          for (const part of relParts.slice(0, -1)) {
            probe = join(probe, part);
            if (lstatSync(probe).isSymbolicLink()) {
              throw new Error(`tsconfig ${label} 是符号链接，拒绝`);
            }
          }
          if (!st.isFile()) continue;
          const rel = relative(root, cand).split(sep).join("/");
          const slash = rel.lastIndexOf("/");
          return {
            text: readFileSync(cand, "utf8"),
            dir: slash < 0 ? "" : rel.slice(0, slash),
            id: rel,
          };
        }
        return null;
      };
      pathAliases = parseTsconfigPathsWithReferences(
        readFileSync(tsconfigPath, "utf8"),
        (spec, fromDir) => {
          const candidates: string[] = [];
          if (spec.startsWith("./") || spec.startsWith("../")) {
            const base = resolve(root, fromDir, spec);
            candidates.push(base, `${base}.json`);
          } else {
            // 包名 extends：自声明目录向上逐级 node_modules（不越根）。
            let dir = resolve(root, fromDir);
            for (;;) {
              const nm = join(dir, "node_modules");
              const base = join(nm, ...spec.split("/"));
              candidates.push(base, `${base}.json`, join(base, "tsconfig.json"));
              if (dir === root) break;
              const parent = resolve(dir, "..");
              if (parent === dir || (parent !== root && !parent.startsWith(root + sep))) break;
              dir = parent;
            }
          }
          return readCandidate(candidates, `extends ${spec}`);
        },
        (path, fromDir) => {
          const base = resolve(root, fromDir, path);
          return readCandidate([base, join(base, "tsconfig.json")], `references ${path}`);
        },
      );
      if (!Object.keys(pathAliases).length) pathAliases = undefined;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const graph = new CodeGraph({ pathAliases });
  let count = 0;
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      if (count >= MAX_CODE_FILES) return;
      if (name.startsWith(".") || name === "node_modules") continue;
      const abs = join(d, name);
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".go", ".rs", ".java", ".kt", ".cs", ".php", ".rb", ".swift", ".scala", ".dart", ".lua", ".ex", ".erl", ".hs", ".clj", ".ml", ".r", ".R", ".jl", ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx", ".pl", ".pm", ".sh", ".bash", ".ps1", ".psm1", ".groovy", ".gvy", ".zig", ".nim", ".cr", ".d", ".v", ".odin", ".hx", ".gleam", ".res", ".resi", ".purs", ".elm", ".fs", ".fsx", ".fsi", ".sol", ".move", ".cairo", ".tact", ".nr", ".vy", ".fe", ".huff", ".yul", ".sv", ".vhd", ".vhdl", ".ads", ".adb", ".ada", ".f90", ".f95", ".f03", ".f08", ".cob", ".cbl", ".cpy", ".pas", ".pp", ".dpr", ".asm", ".s", ".wat", ".glsl", ".vert", ".frag", ".hlsl", ".hlsli", ".metal", ".wgsl", ".slang", ".cu", ".cuh", ".cl", ".ispc", ".mo", ".scad", ".cdc", ".sw", ".clar", ".rkt", ".scm", ".ss", ".lisp", ".lsp", ".el", ".fnl", ".janet", ".hy", ".carp", ".lux", ".bel", ".arc", ".l", ".picolisp", ".ck", ".chuck", ".scd", ".sc", ".pd", ".maxpat", ".dsp", ".csd", ".orc", ".sco", ".tidal", ".strudel", ".sonicpi", ".orca", ".alda", ".abc", ".ly", ".lilypond", ".mscx", ".musicxml", ".mei", ".krn", ".gabc", ".volpiano", ".pae", ".darms", ".esac", ".rntxt", ".tdc", ".harte", ".jams", ".salami", ".svl", ".eaf", ".textgrid", ".cha", ".trs", ".exb", ".flextext", ".lift", ".sfm", ".toolbox", ".mdf", ".dic", ".aff", ".lex", ".flex", ".y", ".yy", ".g4", ".pegjs", ".nearley", ".jison", ".ohm", ".ebnf", ".abnf", ".bnf", ".pest", ".lalrpop", ".mly", ".mll", ".x", ".jj", ".jjt", ".cup", ".atg", ".sablecc", ".jflex", ".g", ".lark", ".xtext", ".tx", ".langium", ".peg", ".grm", ".treetop", ".citrus", ".kpeg", ".rl", ".re", ".qx", ".lemon", ".gperf", ".proto", ".thrift", ".capnp", ".avsc", ".avpr", ".avdl", ".fbs", ".jsonschema", ".xsd", ".rng", ".rnc", ".sch", ".xsl", ".xslt", ".xq", ".xquery", ".xqm", ".xqy", ".xql", ".xqu", ".xpl", ".xspec", ".rq", ".ttl", ".nt", ".nq", ".trig", ".owl", ".omn", ".ofn", ".owx", ".krx", ".dfa", ".men", ".tbr", ".rtb", ".grb", ".gly", ".ddb", ".csb", ".abr", ".step", ".stp", ".iges", ".igs", ".dxf", ".stl", ".obj", ".ply", ".gltf", ".dae", ".x3d", ".wrl", ".usda", ".ma", ".lws", ".tscn", ".tres", ".gdshader", ".gdshaderinc", ".gdextension", ".godot", ".import", ".uid", ".shader", ".anim", ".meshlib", ".gdc", ".remap", ".pck", ".stex", ".lmbake", ".exr", ".hdr", ".rgbe", ".xyze", ".pic", ".rad", ".oct", ".cal", ".amb", ".ies", ".ldt", ".cib", ".ltl", ".uld", ".oxl", ".rolfz", ".gldf", ".l3d", ".spd", ".spdx", ".tm33", ".tm30", ".lm79", ".lm80", ".tm21", ".lm82", ".lm84", ".lm85", ".lm92", ".lm93", ".tm28", ".lm86", ".lm88", ".lm90", ".lm91", ".lm94", ".lm95", ".lm83", ".tm25", ".tm26", ".tm31", ".tm32", ".tm34", ".tm35", ".tm36", ".tm37", ".tm38", ".tm39", ".tm40", ".tm41", ".lm81", ".lm78", ".lm77", ".lm76", ".lm75", ".lm74", ".lm73", ".lm72", ".lm71", ".lm70", ".lm69", ".lm68", ".lm67", ".lm66", ".lm65", ".lm64", ".lm63", ".lm62", ".lm61", ".lm59", ".lm58", ".lm56", ".lm55", ".lm54", ".lm51", ".lm50", ".lm49", ".lm48", ".lm47", ".lm46", ".lm45", ".lm44", ".lm41", ".lm40", ".lm37", ".lm35", ".lm31", ".lm28", ".lm20", ".lm11", ".lm10", ".lm9", ".lm5", ".lm16", ".lm17", ".lm34", ".lm52", ".lm98", ".tm27", ".tm24", ".tm23", ".tm15", ".tm12", ".tm16", ".tm18", ".rp46", ".rp47", ".rp48", ".rp49", ".lp1", ".lp2", ".lp3", ".lp4", ".lp6", ".lp7", ".lp8", ".lp9", ".lp10", ".lp11", ".lp12", ".lp13", ".lp30", ".ls1", ".ls2", ".ls3", ".ls4", ".ls5", ".ls6", ".ls7", ".ls8", ".rp1", ".rp2", ".rp3", ".rp4", ".rp5", ".rp6", ".rp7", ".tfwx", ".jpegw", ".j2w", ".jgw", ".jpgw", ".wld", ".sdw", ".bpw", ".gfw", ".pgw", ".tfw", ".igw", ".rnb", ".sta", ".trl", ".lan", ".gis", ".dig", ".ant", ".sml", ".gcc", ".fft", ".cff", ".aoi", ".hfa", ".ige", ".jpx", ".j2c", ".mjp2", ".mj2", ".jpgm", ".jpm", ".jpf", ".jpc", ".j2k", ".jp2", ".ecw", ".ers", ".vrt", ".ovr", ".qix", ".atx", ".aih", ".ain", ".sbn", ".avl", ".3dt", ".sxt", ".gxt", ".mxt", ".asa", ".ama", ".aga", ".pmf", ".ecd", ".msd", ".sddraft", ".odc", ".dbconn", ".sde", ".3dd", ".sxd", ".stylx", ".pyt", ".atbx", ".loz", ".loc", ".gcpk", ".gpk", ".lpk", ".mpk", ".tpk", ".mmpk", ".mspk", ".spk", ".slpk", ".vtpk", ".gpkx", ".tpkx", ".lpkx", ".mpkx", ".ppkx", ".pagx", ".mapx", ".lyrx", ".lyr", ".sld", ".qpt", ".qgd", ".qgz", ".qgs", ".mvt", ".o5c", ".o5m", ".osm", ".pbf", ".fgb", ".pmtiles", ".mbtiles", ".kmz", ".gpkg", ".shp", ".topojson", ".geojson", ".cityjson", ".gml", ".mvdxml", ".bcf", ".ifc", ".gbxml", ".stf", ".evo", ".dg31", ".dg29", ".dg28", ".dg26", ".dg25", ".dg23", ".dg22", ".dg21", ".dg20", ".dg19", ".dg18", ".dg10", ".dg2", ".dg4", ".dg3", ".dg1", ".g2", ".g1", ".rp45", ".rp44", ".rp43", ".rp42", ".rp41", ".rp40", ".rp39", ".rp38", ".rp37", ".rp36", ".rp31", ".rp30", ".rp29", ".rp28", ".rp27", ".rp24", ".rp22", ".rp20", ".rp19", ".rp17", ".rp16", ".rp14", ".rp12", ".rp11", ".rp10", ".rp9", ".rp8"].includes(extname(name))) {
        graph.upsertFile(relative(root, abs), readFileSync(abs, "utf8"));
        count++;
      }
    }
  };
  walk(root);
  const defs = graph.definitionsOf(symbol);
  const refs = graph.referencesOf(symbol);
  const unresolved = graph.unresolvedImports();
  const lines = [`# 符号查询：${symbol}`, ``, `- 索引文件：${count}${count >= MAX_CODE_FILES ? "（达上限）" : ""}`,
    `- paths 别名：${pathAliases ? `${Object.keys(pathAliases).length} 条（tsconfig.json）` : "无"}`,
    `- 未解析导入：${unresolved.length}${unresolved.length ? `（${unresolved.slice(0, 10).map((u) => `${u.file}:${u.line} → ${u.specifier}${u.dynamic ? " 动态" : ""}`).join("；")}${unresolved.length > 10 ? "；…" : ""}）` : ""}`,
    ``, `## 定义`];
  if (!defs.length) lines.push("- 无");
  for (const d of defs) lines.push(`- ${d.file}:${d.line} [${d.kind}]${d.exported ? " 导出" : ""}`);
  lines.push(``, `## 引用`);
  if (!refs.length) lines.push("- 无");
  for (const r of refs) lines.push(`- ${r.file}:${r.line}`);
  return lines.join("\n") + "\n";
}

export interface InspectOfficeOptions {
  evalFormulas?: boolean | undefined;
  sheet?: string | undefined;
  pivotRow?: string | undefined;
  pivotCol?: string | undefined;
  pivotValue?: string | undefined;
  pivotAgg?: string | undefined;
}

/** office 只读：结构摘要；xlsx 可选公式重算与透视，绝不另存改文件。 */
export async function inspectOffice(path: string, opts: InspectOfficeOptions = {}): Promise<string> {
  const st = statSync(path);
  if (!st.isFile()) throw new Error(`不是文件：${path}`);
  if (st.size > MAX_OFFICE_BYTES) throw new Error(`office 文件超过 ${MAX_OFFICE_BYTES} 字节上限`);
  const buf = readFileSync(path);
  const { inspectOfficeBuffer, evaluateXlsxBuffer, pivotXlsxBuffer } = await import("./officeEdit.ts");
  const view = inspectOfficeBuffer(buf);
  const lines = [`# Office 结构（只读）：${path}`, ``, `- 格式：${view.format}`, `- 部件：${view.entries.length}`, ``];
  if (view.paragraphs.length) {
    lines.push(`## 段落（${view.paragraphs.length}）`, ...capped(view.paragraphs, (p) => `- ${p}`), ``);
  }
  for (const [label, parts] of [["页眉", view.headers], ["页脚", view.footers]] as const) {
    for (const part of parts) {
      lines.push(`## ${label}（${part.part}）`, ...capped(part.paragraphs, (p) => `- ${p}`), ``);
    }
  }
  if (view.comments.length) {
    lines.push(`## 批注（${view.comments.length}）`);
    lines.push(...capped(view.comments, (c) => `- [${c.id}]${c.author ? ` ${c.author}` : ""}：${c.paragraphs.join(" / ")}`), ``);
  }
  for (const [label, notes] of [["脚注", view.footnotes], ["尾注", view.endnotes]] as const) {
    if (notes.length) {
      lines.push(`## ${label}（${notes.length}）`);
      lines.push(...capped(notes, (n) => `- [${n.id}]${n.type ? `（${n.type}）` : ""}：${n.paragraphs.join(" / ")}`), ``);
    }
  }
  if (view.revisions.length) {
    lines.push(`## 修订痕迹（${view.revisions.length}）`);
    const label = {
      insert: "插入", delete: "删除", "move-from": "移出", "move-to": "移入", format: "格式",
      "cell-insert": "单元格插入", "cell-delete": "单元格删除", "cell-merge": "单元格合并",
    } as const;
    lines.push(...capped(view.revisions, (r) => `- ${label[r.kind]}${r.author ? ` ${r.author}` : ""}（${r.part}）：${r.text}`), ``);
  }
  if (view.styles.length) {
    lines.push(`## 样式（${view.styles.length}）`);
    lines.push(...capped(view.styles, (s) =>
      `- ${s.styleId || "（无 styleId）"}${s.type ? ` [${s.type}]` : ""}${s.name ? ` ${s.name}` : ""}${s.basedOn ? ` ← ${s.basedOn}` : ""}${s.isDefault ? "（默认）" : ""}（${s.part}）`), ``);
  }
  if (view.numbering.length) {
    lines.push(`## 编号（${view.numbering.length}）`);
    lines.push(...capped(view.numbering, (n) => n.kind === "abstract"
      ? `- 抽象编号 ${n.id || "（无 id）"}：${n.levels} 级（${n.part}）`
      : `- 编号实例 ${n.id || "（无 id）"} → 抽象编号 ${n.abstractNumId ?? "（未引用）"}（${n.part}）`), ``);
  }
  for (const slide of view.slides) {
    lines.push(`## 第 ${slide.index} 页（${slide.part}）`, ...capped(slide.paragraphs, (p) => `- ${p}`), ``);
    if (slide.notes.length) {
      lines.push(`### 第 ${slide.index} 页备注`, ...capped(slide.notes, (p) => `- ${p}`), ``);
    }
  }
  for (const m of view.masters) {
    lines.push(`## ${m.kind === "master" ? "母版" : "版式"}（${m.part}）`, ...capped(m.paragraphs, (p) => `- ${p}`), ``);
  }
  for (const chart of view.charts) {
    lines.push(`## 图表（${chart.part}，${chart.series.length} 个系列）`);
    lines.push(...capped(chart.series, (s) =>
      `- ${s.name ?? "（无系列名）"}：类别 [${s.categories.map((c) => c === null ? "∅" : String(c)).join(", ")}] 数值 [${s.values.map((v) => v === null ? "∅" : String(v)).join(", ")}]`), ``);
  }
  for (const sheet of view.sheets) {
    const formulas = sheet.cells.filter((c) => c.formula !== undefined);
    lines.push(`## 表 ${sheet.name}（${sheet.cells.length} 格，公式 ${formulas.length}）`);
    lines.push(...capped(sheet.cells, (c) => `- ${c.ref} = ${c.value === null ? "（空）" : String(c.value)}${c.formula ? `  [公式 ${c.formula}，缓存值]` : ""}`), ``);
  }
  if (opts.evalFormulas || opts.pivotRow) {
    if (view.format !== "xlsx") throw new Error(`--eval/透视只支持 xlsx，当前为 ${view.format}`);
  }
  if (opts.evalFormulas) {
    const result = evaluateXlsxBuffer(buf);
    lines.push(`## 公式重算（不信缓存值）`);
    for (const sheet of result.sheets) {
      const formulaCells = sheet.cells.filter((c) => c.formula !== undefined);
      if (!formulaCells.length) continue;
      lines.push(`### 表 ${sheet.name}`);
      lines.push(...capped(formulaCells, (c) => `- ${c.ref} [${c.formula}] = ${c.error ?? String(c.value)}`));
    }
    if (result.errors.length) {
      lines.push(``, `### 重算错误（${result.errors.length}）`);
      lines.push(...capped(result.errors, (e) => `- ${e.sheet}!${e.ref} ${e.error}：${e.detail}`));
    }
    lines.push(``);
  }
  if (opts.pivotRow) {
    if (!opts.sheet) throw new Error("透视须同时给 --sheet <表名>");
    const agg = opts.pivotAgg ?? "sum";
    if (!["sum", "count", "average", "min", "max"].includes(agg)) throw new Error(`--pivot-agg 只支持 sum|count|average|min|max，收到 ${agg}`);
    const pivot = pivotXlsxBuffer(buf, opts.sheet, {
      rowField: opts.pivotRow,
      ...(opts.pivotCol ? { columnField: opts.pivotCol } : {}),
      ...(opts.pivotValue ? { valueField: opts.pivotValue } : {}),
      agg: agg as "sum" | "count" | "average" | "min" | "max",
    });
    const { exportPivotMarkdown } = await import("./sheetCalc.ts");
    lines.push(`## 透视（表 ${opts.sheet}，${agg}）`, ``, exportPivotMarkdown(pivot), ``);
    lines.push(`- 参与记录：${pivot.records}，忽略非数值：${pivot.ignoredValues}`, ``);
  }
  return lines.join("\n") + "\n";
}

export interface InspectPdfOptions { maxChars?: string | undefined }

/** pdf 只读（第 205 批）：pdfText 文本层摘要 + 有界文本展示，绝不改文件。
 *  无文本层明示 needsOcr（OCR 未接）；加密（只认最新 trailer
 *  /Encrypt，错误带参数摘要）/非 PDF 由 extractPdfText 明示抛错；
 *  --max-chars 只限展示长度，截断明示剩余字符数，不静默。 */
export async function inspectPdf(path: string, opts: InspectPdfOptions = {}): Promise<string> {
  let maxChars = DEFAULT_PDF_MAX_CHARS;
  if (opts.maxChars !== undefined) {
    maxChars = Number(opts.maxChars);
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_PDF_MAX_CHARS) {
      throw new Error(`--max-chars 须为 1..${MAX_PDF_MAX_CHARS} 整数，收到 ${opts.maxChars}`);
    }
  }
  const st = statSync(path);
  if (!st.isFile()) throw new Error(`不是文件：${path}`);
  if (st.size > MAX_PDF_BYTES) throw new Error(`pdf 文件超过 ${MAX_PDF_BYTES} 字节上限`);
  const { extractPdfText } = await import("./pdfText.ts");
  const r = extractPdfText(readFileSync(path));
  const lines = [`# PDF 文本层（只读）：${path}`, ``,
    `- 版本：${r.version}`, `- 页数：${r.pageCount}`,
    `- 文本层：${r.hasTextLayer ? "有" : "无"}${r.needsOcr ? "（needsOcr：扫描件/图片型，OCR 未接，不假装能读）" : ""}`,
    `- 内容流：${r.streams.length}（按页树顺序 ${r.pageOrderedStreams}，同页多流合并 ${r.mergedPageContentStreams} 页）`,
    `- 提取字符：${r.text.length}${r.truncated ? "（已达提取上限截断）" : ""}`];
  if (r.title) lines.push(`- 标题：${r.title}`);
  if (r.author) lines.push(`- 作者：${r.author}`);
  lines.push(
    `- ToUnicode CMap：${r.toUnicodeCmaps}，Differences 编码：${r.differencesEncodings}`,
    `- 压缩对象流：展开 ${r.objectStreams}（对象 ${r.compressedObjects}），失败 ${r.objectStreamFailures}`,
    `- xref：段 ${r.xrefSections}，条目 ${r.xrefEntries}，free ${r.xrefFreeEntries}，对不上 ${r.xrefMismatches}，偏移平移 ${r.xrefOffsetShift}，分组修复 ${r.xrefRecoveredEntries}`,
    `- 文件结构：${r.fileStructure.fileBytes} 字节，头偏移 ${r.fileStructure.headerOffset}，%%EOF ${r.fileStructure.eofMarkers} 个，增量更新 ${r.fileStructure.incrementalUpdates} 次，startxref ${r.fileStructure.startxrefCount} 次${r.fileStructure.trailerSize !== undefined ? `，trailer Size ${r.fileStructure.trailerSize}` : ""}${r.fileStructure.rootObjectNum !== undefined ? `，Root #${r.fileStructure.rootObjectNum}` : ""}${r.fileStructure.linearization ? `，线性化 ${r.fileStructure.linearization.version}` : ""}（只列不修复）`,
    `- 对象清单：选中 ${r.objectInventory.selectedObjects} 个（${r.objectInventory.source === "xref" ? "xref 定位" : "全文件扫描"}），文件出现 ${r.objectInventory.occurrences} 次，被取代 ${r.objectInventory.supersededOccurrences} 次，流对象 ${r.objectInventory.streamObjects} 个，压缩对象 ${r.objectInventory.selectedCompressedObjects} 个${r.objectInventory.highestObjectNum !== undefined ? `，最高号 #${r.objectInventory.highestObjectNum}` : ""}${r.objectInventory.duplicateObjectCount ? `，重复定义 ${r.objectInventory.duplicateObjectCount} 号` : ""}${r.objectInventory.nonzeroGenerationCount ? `，代号非 0 ${r.objectInventory.nonzeroGenerationCount} 个` : ""}${r.objectInventory.streamEmbeddedOccurrences ? `，流内字样 ${r.objectInventory.streamEmbeddedOccurrences} 处未计` : ""}${r.objectInventory.lexicalEmbeddedOccurrences ? `，词法内字样 ${r.objectInventory.lexicalEmbeddedOccurrences} 处未计` : ""}${r.objectInventory.containerEmbeddedOccurrences ? `，容器内字样 ${r.objectInventory.containerEmbeddedOccurrences} 处未计` : ""}（只列不修复）`,
    `- 版面：插入换行 ${r.layoutLineBreaks}，分栏 ${r.layoutColumns}，表格 ${r.layoutTables}（无框线 ${r.layoutBorderlessTables}）`,
    `- 大纲：${r.outline.length} 条${r.outlineRoot ? `（根${r.outlineRoot.objectNum !== undefined ? ` #${r.outlineRoot.objectNum}` : r.outlineRoot.inline ? "内嵌" : ""}${r.outlineRoot.declaredCount !== undefined ? `，声明 Count ${r.outlineRoot.declaredCount}` : ""}，顶层 ${r.outlineRoot.topLevelCount} 条，只列不应用）` : ""}，命名目标：${r.namedDestinations} 个`,
    `- 批注：${r.annotations.length} 条${r.annotations.some((a) => a.appearance?.length) ? `（带外观 ${r.annotations.filter((a) => a.appearance?.length).length} 条）` : ""}${r.annotations.some((a) => a.media) ? `，媒体 ${r.annotations.filter((a) => a.media).length} 条（只列不播放）` : ""}`,
    `- 附件：${r.attachments.length} 个`,
    `- 页面几何：${r.pages.length} 页${r.pages.some((pg) => pg.label !== undefined) ? `，带页码标签 ${r.pages.filter((pg) => pg.label !== undefined).length} 页` : ""}${r.pageLabelRanges.length ? `，页码标签区间 ${r.pageLabelRanges.length} 个（只列不应用）` : ""}${r.pageLabelsRoot ? `，页码标签根${r.pageLabelsRoot.objectNum !== undefined ? ` #${r.pageLabelsRoot.objectNum}` : "（内嵌）"}${r.pageLabelsRoot.nodeCount !== undefined ? `节点 ${r.pageLabelsRoot.nodeCount} 个` : ""}区间 ${r.pageLabelsRoot.rangeCount} 个` : ""}`,
    `- 图片：${r.images.length} 张${r.images.some((im) => im.thumbnail) ? `（含缩略图 ${r.images.filter((im) => im.thumbnail).length} 张）` : ""}${r.images.some((im) => im.inline) ? `（含内嵌图 ${r.images.filter((im) => im.inline).length} 张）` : ""}${r.images.some((im) => im.placements?.length) ? `，绘制 ${r.images.reduce((sum, im) => sum + (im.placements?.length ?? 0), 0)} 处` : ""}${r.images.some((im) => im.alternates?.length) ? `，备选图 ${r.images.reduce((sum, im) => sum + (im.alternates?.length ?? 0), 0)} 张` : ""}${r.images.some((im) => im.annotation) ? `，批注外观 ${r.images.filter((im) => im.annotation).length} 张` : ""}${r.images.some((im) => im.page === undefined) ? `，页属不明 ${r.images.filter((im) => im.page === undefined).length} 张` : ""}`,
    `- 字体：${r.fonts.length} 个${r.fonts.some((f) => f.embedded) ? `（已嵌入 ${r.fonts.filter((f) => f.embedded).length} 个）` : ""}${r.fonts.some((f) => f.embedded === false) ? `，未嵌入 ${r.fonts.filter((f) => f.embedded === false).length} 个` : ""}${r.fonts.some((f) => f.annotation) ? `，批注外观 ${r.fonts.filter((f) => f.annotation).length} 个` : ""}${r.fonts.some((f) => f.page === undefined && !f.acroForm) ? `，页属不明 ${r.fonts.filter((f) => f.page === undefined && !f.acroForm).length} 个` : ""}`,
    `- 图形资源：${r.graphicResources.length} 个${(["ExtGState", "ColorSpace", "Pattern", "Shading"] as const).map((k) => { const c = r.graphicResources.filter((g) => g.kind === k).length; return c ? `${k} ${c}` : ""; }).filter(Boolean).length ? `（${(["ExtGState", "ColorSpace", "Pattern", "Shading"] as const).map((k) => { const c = r.graphicResources.filter((g) => g.kind === k).length; return c ? `${k} ${c}` : ""; }).filter(Boolean).join("，")}）` : ""}${r.graphicResources.some((g) => g.annotation) ? `，批注外观 ${r.graphicResources.filter((g) => g.annotation).length} 个` : ""}${r.graphicResources.some((g) => g.page === undefined && !g.acroForm) ? `，页属不明 ${r.graphicResources.filter((g) => g.page === undefined && !g.acroForm).length} 个` : ""}（只列不应用）`,
    `- Form XObject：${r.formXObjects.length} 个${r.formXObjects.some((f) => f.annotation) ? `（批注外观 ${r.formXObjects.filter((f) => f.annotation).length} 个）` : ""}${r.formXObjects.some((f) => f.page === undefined && !f.acroForm) ? `，页属不明 ${r.formXObjects.filter((f) => f.page === undefined && !f.acroForm).length} 个` : ""}（只列不渲染）`,
    `- 其余 XObject：${r.otherXObjects.length} 个${r.otherXObjects.some((f) => f.subtype === "PS") ? `（PostScript ${r.otherXObjects.filter((f) => f.subtype === "PS").length} 个）` : ""}${r.otherXObjects.some((f) => f.annotation) ? `，批注外观 ${r.otherXObjects.filter((f) => f.annotation).length} 个` : ""}${r.otherXObjects.some((f) => f.page === undefined && !f.acroForm) ? `，页属不明 ${r.otherXObjects.filter((f) => f.page === undefined && !f.acroForm).length} 个` : ""}（只列不执行）`,
    `- 表单字段：${r.formFields.length} 个${r.formFieldNodes.length ? `（字段树节点 ${r.formFieldNodes.length} 个，只列不填表）` : ""}${r.acroForm?.needAppearances !== undefined ? `（NeedAppearances ${r.acroForm.needAppearances ? "是" : "否"}）` : ""}${r.acroForm?.calculationOrder?.length ? `，计算顺序 ${r.acroForm.calculationOrder.length} 条` : ""}${r.acroForm?.defaultResourceFonts?.length ? `，默认资源字体 ${r.acroForm.defaultResourceFonts.length} 个` : ""}${r.xfaFields.length ? `，XFA 数据集字段：${r.xfaFields.length} 个` : ""}${r.xfaTemplateFields.length ? `，XFA 模板字段：${r.xfaTemplateFields.length} 个` : ""}${r.xfaScripts.length ? `，XFA 脚本/事件：${r.xfaScripts.length} 个（只列不执行）` : ""}${r.xfaSubforms.length ? `，XFA 子表单：${r.xfaSubforms.length} 个` : ""}${r.xfaPackets.length ? `，XFA 包：${r.xfaPackets.length} 个（只列不解析其余包）` : ""}`,
    `- 数字签名：${r.signatures.length} 个（已签 ${r.signatures.filter((s) => s.signed).length}，未签 ${r.signatures.filter((s) => !s.signed).length}；只列不做密码学验证）${r.acroFormSigFlags !== undefined ? `，SigFlags ${r.acroFormSigFlags}` : ""}`,
    `- 动作：${r.actions.length} 个${r.actions.some((a) => a.type === "JavaScript") ? `（含 JavaScript ${r.actions.filter((a) => a.type === "JavaScript").length} 个）` : ""}（只列不执行）`,
    `- 图层：${r.layers.length} 个${r.layerRoot ? `（根${r.layerRoot.objectNum !== undefined ? ` #${r.layerRoot.objectNum}` : "内嵌"}，OCGs 原始 ${r.layerRoot.ocgsCount ?? "不明"} 条，列出 ${r.layerRoot.listedLayerCount} 个，未挂载 ${r.layerRoot.unattachedLayerCount} 个）` : ""}${r.layers.some((l) => l.defaultState) ? `（默认开 ${r.layers.filter((l) => l.defaultState === "on").length}，关 ${r.layers.filter((l) => l.defaultState === "off").length}）` : ""}${r.layers.some((l) => l.locked) ? `，锁定 ${r.layers.filter((l) => l.locked).length} 个` : ""}${r.layerBaseState ? `，BaseState ${r.layerBaseState}` : ""}${r.layerAlternateConfigs?.length ? `，备选配置 ${r.layerAlternateConfigs.length} 个` : ""}${r.layerMemberships.length ? `，OCMD 成员关系 ${r.layerMemberships.length} 条（默认可见 ${r.layerMemberships.filter((m) => m.visible === true).length}，不可见 ${r.layerMemberships.filter((m) => m.visible === false).length}）` : ""}${r.layerMarkedContent.length ? `，/OC 段 ${r.layerMarkedContent.length} 处（默认可见 ${r.layerMarkedContent.filter((m) => m.visible === true).length}，不可见 ${r.layerMarkedContent.filter((m) => m.visible === false).length}）` : ""}${r.markedContentSegments.length ? `，marked-content 段/点 ${r.markedContentSegments.length} 处` : ""}（只列不切换）`,
    `- 结构树：${r.structure.length} 个元素（标记 PDF：${r.marked === undefined ? "未明示" : r.marked ? "是" : "否"}${r.documentLang ? `，文档语言 ${r.documentLang}` : ""}${r.structureRoleMap ? `，RoleMap ${Object.keys(r.structureRoleMap).length} 条` : ""}${r.structureClassMap ? `，ClassMap ${r.structureClassMap.length} 类` : ""}${r.structureParentTree.length ? `，ParentTree ${r.structureParentTree.length} 条` : ""}${r.structureIdTree.length ? `，IDTree ${r.structureIdTree.length} 条` : ""}${r.structure.some((e) => e.alt) ? `，带 Alt ${r.structure.filter((e) => e.alt).length} 个` : ""}${r.markInfo?.userProperties !== undefined ? `，UserProperties ${r.markInfo.userProperties ? "是" : "否"}` : ""}${r.markInfo?.suspects !== undefined ? `，Suspects ${r.markInfo.suspects ? "是" : "否"}` : ""}${r.structureRoot ? `，结构树根${r.structureRoot.objectNum !== undefined ? ` #${r.structureRoot.objectNum}` : "（内嵌）"} 根子项 ${r.structureRoot.rootKids ?? "不明"}` : ""}；只列不改阅读顺序）`,
    `- 文档设置：${r.catalogVersion ? `Catalog 版本 ${r.catalogVersion}，` : ""}${r.pageMode ? `PageMode ${r.pageMode}，` : ""}${r.pageLayout ? `PageLayout ${r.pageLayout}，` : ""}${r.viewerPreferences ? "含 ViewerPreferences，" : ""}${r.uriBase ? `URI 基址 ${r.uriBase}，` : ""}${r.uriRoot ? `URI 根${r.uriRoot.objectNum !== undefined ? ` #${r.uriRoot.objectNum}` : "（内嵌）"}，` : ""}${r.developerExtensions?.length ? `开发者扩展 ${r.developerExtensions.length} 个（只列不应用、URL 不打开），` : ""}${r.extensionsRoot ? `扩展根${r.extensionsRoot.objectNum !== undefined ? ` #${r.extensionsRoot.objectNum}` : "（内嵌）"}前缀 ${r.extensionsRoot.prefixCount} 个，` : ""}${r.documentPartRoot ? `文档部件 ${r.documentPartRoot.parts.length} 个（只列不应用），` : ""}${r.needsRendering !== undefined ? `NeedsRendering ${r.needsRendering ? "是" : "否"}，` : ""}输出意图 ${r.outputIntents.length} 个${r.outputIntentsRoot ? `（根${r.outputIntentsRoot.objectNum !== undefined ? ` #${r.outputIntentsRoot.objectNum}` : "（内嵌）"}原始 ${r.outputIntentsRoot.entryCount} 条）` : ""}，文章线索 ${r.threads.length} 条（bead ${r.threads.reduce((n, t) => n + t.beadCount, 0)} 个）${r.threadsRoot ? `（根${r.threadsRoot.objectNum !== undefined ? ` #${r.threadsRoot.objectNum}` : "（内嵌）"}原始 ${r.threadsRoot.entryCount} 条，未挂载 ${r.threadsRoot.unattachedCount} 条）` : ""}${r.collection ? `，作品集${r.collection.objectNum !== undefined ? ` #${r.collection.objectNum}` : "（内嵌）"}字段 ${r.collection.schema.length} 个` : ""}${r.documentSecurityStore ? `，DSS${r.documentSecurityStore.objectNum !== undefined ? ` #${r.documentSecurityStore.objectNum}` : "（内嵌）"}证书 ${r.documentSecurityStore.certificates} 张/OCSP ${r.documentSecurityStore.ocsps} 个/CRL ${r.documentSecurityStore.crls} 个/VRI ${r.documentSecurityStore.vri.length} 条（只计数不导出不验证）` : ""}${r.permissions.length ? `，权限签名 ${r.permissions.length} 个（只列不验证不应用）` : ""}${r.legalAttestations ? `，法律声明计数 ${Object.keys(r.legalAttestations.counts).length} 项` : ""}${r.requirements.length ? `，阅读器要求 ${r.requirements.length} 条` : ""}${r.pieceInfo.length ? `，应用私有数据 ${r.pieceInfo.length} 个（只列不导出）` : ""}${r.pagePieceInfo.length ? `，页级应用私有数据 ${r.pagePieceInfo.length} 个（只列不导出）` : ""}${r.spiderInfo ? `，网页捕获命令 ${r.spiderInfo.commands.length} 条（只列不抓取）` : ""}${r.webCaptureIds.length ? `，网页捕获内容集 IDS ${r.webCaptureIds.length} 条` : ""}${r.webCaptureUrls.length ? `，URLS ${r.webCaptureUrls.length} 条` : ""}${r.namedAppearances.length ? `，命名外观 ${r.namedAppearances.length} 个` : ""}${r.namedTemplates.length ? `，命名模板 ${r.namedTemplates.length} 个` : ""}${r.namedPages.length ? `，命名页 ${r.namedPages.length} 个` : ""}${r.nameTreeCustomKeys?.length ? `，未识别名字树 ${r.nameTreeCustomKeys.length} 个（只列名）` : ""}${r.namesRoot ? `，名字树根${r.namesRoot.objectNum !== undefined ? ` #${r.namesRoot.objectNum}` : "（内嵌）"}原始 ${r.namesRoot.treeCount} 棵` : ""}${r.legacyDestsRoot ? `，旧式目标根${r.legacyDestsRoot.objectNum !== undefined ? ` #${r.legacyDestsRoot.objectNum}` : "（内嵌）"}原始 ${r.legacyDestsRoot.entryCount} 条` : ""}${r.catalogRoot ? `，Catalog 根 #${r.catalogRoot.objectNum}键 ${r.catalogRoot.keyCount} 个` : ""}${r.associatedFilesRoot ? `，关联文件根${r.associatedFilesRoot.objectNum !== undefined ? ` #${r.associatedFilesRoot.objectNum}` : "（内嵌）"}原始 ${r.associatedFilesRoot.entryCount} 条` : ""}${r.openActionRoot ? `，打开动作根${r.openActionRoot.objectNum !== undefined ? ` #${r.openActionRoot.objectNum}` : "（内嵌）"}${r.openActionRoot.actionType ? ` ${r.openActionRoot.actionType}` : ""}` : ""}${r.catalogAdditionalActionsRoot ? `，附加动作根${r.catalogAdditionalActionsRoot.objectNum !== undefined ? ` #${r.catalogAdditionalActionsRoot.objectNum}` : "（内嵌）"}触发 ${r.catalogAdditionalActionsRoot.triggerCount} 个` : ""}${r.catalogCustomKeys?.length ? `，Catalog 未识别键 ${r.catalogCustomKeys.length} 个（只列名）` : ""}${r.namedRenditions.length ? `，命名呈现 ${r.namedRenditions.length} 个` : ""}${r.pageViewports.length ? `，页视口 ${r.pageViewports.length} 个` : ""}${r.presentationSteps.length ? `，演示步骤 ${r.presentationSteps.length} 页` : ""}${r.alternatePresentations.length ? `，命名备选呈现 ${r.alternatePresentations.length} 个` : ""}${r.pageDisplays.length ? `，页显示设置 ${r.pageDisplays.length} 页` : ""}${r.pageExtras.length ? `，页级其余页键 ${r.pageExtras.length} 页` : ""}${r.pageTreeNodes.length ? `，页树节点 ${r.pageTreeNodes.length} 个` : ""}${r.pageContents.length ? `，页内容流 ${r.pageContents.reduce((n, e) => n + e.streams.length, 0)} 条` : ""}${r.pageResources.length ? `，页资源字典 ${r.pageResources.length} 页` : ""}${r.pageAnnots.length ? `，页批注数组 ${r.pageAnnots.reduce((n, e) => n + e.total, 0)} 条` : ""}${r.pageThumbs.length ? `，页缩略图 ${r.pageThumbs.length} 个` : ""}${r.pageProperties.length ? `，页属性表 ${r.pageProperties.reduce((n, e) => n + e.total, 0)} 条` : ""}${r.containerProperties.length ? `，容器属性表 ${r.containerProperties.reduce((n, e) => n + e.total, 0)} 条` : ""}（只列不应用不跟随）`);
  const md = r.metadata;
  const mdLines: string[] = [];
  if (md.subject) mdLines.push(`- 主题：${md.subject}`);
  if (md.keywords) mdLines.push(`- 关键词：${md.keywords}`);
  if (md.creator) mdLines.push(`- 创建工具：${md.creator}`);
  if (md.producer) mdLines.push(`- 生成器：${md.producer}`);
  if (md.creationDate) mdLines.push(`- 创建日期：${md.creationDate}`);
  if (md.modificationDate) mdLines.push(`- 修改日期：${md.modificationDate}`);
  if (md.trapped) mdLines.push(`- Trapped：${md.trapped}`);
  if (md.custom) {
    for (const [k, v] of Object.entries(md.custom)) mdLines.push(`- ${k}：${v}`);
  }
  if (md.xmp) {
    const x = md.xmp;
    if (x.title) mdLines.push(`- XMP 标题：${x.title}`);
    if (x.creators?.length) mdLines.push(`- XMP 作者：${x.creators.join("、")}`);
    if (x.description) mdLines.push(`- XMP 描述：${x.description}`);
    if (x.subjects?.length) mdLines.push(`- XMP 主题词：${x.subjects.join("、")}`);
    if (x.keywords) mdLines.push(`- XMP 关键词：${x.keywords}`);
    if (x.producer) mdLines.push(`- XMP 生成器：${x.producer}`);
    if (x.creatorTool) mdLines.push(`- XMP 创建工具：${x.creatorTool}`);
    if (x.createDate) mdLines.push(`- XMP 创建日期：${x.createDate}`);
    if (x.modifyDate) mdLines.push(`- XMP 修改日期：${x.modifyDate}`);
    if (x.metadataDate) mdLines.push(`- XMP 元数据日期：${x.metadataDate}`);
    if (x.format) mdLines.push(`- XMP 格式：${x.format}`);
    if (x.languages?.length) mdLines.push(`- XMP 语言：${x.languages.join("、")}`);
    if (x.types?.length) mdLines.push(`- XMP 类型：${x.types.join("、")}`);
    if (x.dates?.length) mdLines.push(`- XMP 日期：${x.dates.join("、")}`);
    if (x.rights) mdLines.push(`- XMP 权利：${x.rights}`);
    if (x.identifier) mdLines.push(`- XMP 标识：${x.identifier}`);
    if (x.publishers?.length) mdLines.push(`- XMP 出版者：${x.publishers.join("、")}`);
    if (x.contributors?.length) {
      mdLines.push(`- XMP 贡献者：${x.contributors.join("、")}`);
    }
    if (x.source) mdLines.push(`- XMP 来源：${x.source}`);
    if (x.label) mdLines.push(`- XMP 标签：${x.label}`);
    if (x.rating) mdLines.push(`- XMP 评级：${x.rating}`);
    if (x.marked) mdLines.push(`- XMP 版权标记：${x.marked}`);
    if (x.usageTerms) mdLines.push(`- XMP 使用条款：${x.usageTerms}`);
    if (x.webStatement) mdLines.push(`- XMP 版权声明页：${x.webStatement}`);
    if (x.owners?.length) mdLines.push(`- XMP 版权所有者：${x.owners.join("、")}`);
    if (x.documentId) mdLines.push(`- XMP 文档 ID：${x.documentId}`);
    if (x.instanceId) mdLines.push(`- XMP 实例 ID：${x.instanceId}`);
    if (x.originalDocumentId) {
      mdLines.push(`- XMP 原始文档 ID：${x.originalDocumentId}`);
    }
    if (x.versionId) mdLines.push(`- XMP 版本 ID：${x.versionId}`);
    if (x.pdfVersion) mdLines.push(`- XMP PDF 版本：${x.pdfVersion}`);
    if (x.credit) mdLines.push(`- XMP 署名：${x.credit}`);
    if (x.headline) mdLines.push(`- XMP 标题行：${x.headline}`);
    if (x.captionWriter) mdLines.push(`- XMP 说明作者：${x.captionWriter}`);
    if (x.instructions) mdLines.push(`- XMP 特殊说明：${x.instructions}`);
    const structLine = (e: Record<string, string>): string =>
      Object.entries(e).map(([k, v]) => `${k}：${v}`).join("；");
    for (const e of x.history ?? []) mdLines.push(`- XMP 历史：${structLine(e)}`);
    if (x.derivedFrom) mdLines.push(`- XMP 派生自：${structLine(x.derivedFrom)}`);
    if (x.managedFrom) mdLines.push(`- XMP 受管自：${structLine(x.managedFrom)}`);
    for (const e of x.versions ?? []) mdLines.push(`- XMP 版本：${structLine(e)}`);
    for (const e of x.ingredients ?? []) mdLines.push(`- XMP 成分：${structLine(e)}`);
    if (x.structs) {
      for (const [k, v] of Object.entries(x.structs)) {
        if (Array.isArray(v)) {
          for (const e of v) mdLines.push(`- XMP ${k}：${structLine(e)}`);
        } else mdLines.push(`- XMP ${k}：${structLine(v)}`);
      }
    }
    if (x.custom) {
      for (const [k, v] of Object.entries(x.custom)) {
        mdLines.push(`- XMP ${k}：${Array.isArray(v) ? v.join("、") : v}`);
      }
    }
  }
  // 第 303 批：元数据来源（Info 来源/对象/未读键与 XMP
  // 流对象/字节/过滤器，只列不应用）。
  for (const s of r.metadataSources) {
    mdLines.push(s.kind === "info"
      ? `- 元数据来源 Info${s.objectNum !== undefined ? ` #${s.objectNum}` : ""}`
        + `（${s.source === "trailer" ? "trailer /Info" : "回退扫描"}`
        + `${s.fieldCount !== undefined ? `，条目 ${s.fieldCount} 个` : ""}`
        + `${s.knownFieldCount !== undefined ? `，已知字段 ${s.knownFieldCount} 个` : ""}`
        + `${s.customKeys?.length ? `，其余键（只列名）：${s.customKeys.map((k) => `/${k}`).join("、")}` : ""}`
        + `${s.unreadKeys?.length ? `，未读键（只列名）：${s.unreadKeys.map((k) => `/${k}`).join("、")}` : ""}`
        + `，只列不应用）`
      : `- 元数据来源 XMP${s.objectNum !== undefined ? ` #${s.objectNum}` : s.inline ? "（内嵌字典，未解析）" : ""}`
        + `${s.type ? ` /Type/${s.type}` : ""}`
        + `${s.subtype ? ` /Subtype/${s.subtype}` : ""}`
        + `${s.bytes !== undefined ? ` ${s.bytes} 字节` : ""}`
        + `${s.encodedBytes !== undefined ? `，编码 ${s.encodedBytes} 字节` : ""}`
        + `${s.filters?.length ? `，过滤器 ${s.filters.join("、")}` : ""}`
        + `${s.hasDecodeParms ? "，带解码参数" : ""}`
        + `${s.bom ? `，BOM ${s.bom}` : ""}`
        + `${s.rootElement ? `，根元素 ${s.rootElement}` : ""}`
        + `${s.customKeys?.length ? `，未识别键（只列名）：${s.customKeys.map((k) => `/${k}`).join("、")}` : ""}`
        + `（只列不应用）`);
  }
  if (mdLines.length) lines.push(``, `## 文档元数据`, ...capped(mdLines, (l) => l));
  if (r.pages.length) {
    const num = (v: number): string =>
      Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
    lines.push(``, `## 页面`, ...capped(r.pages, (pg) =>
      `- 第 ${pg.page} 页${pg.label !== undefined ? ` 标签 ${pg.label}` : ""}`
      + `${pg.widthPt !== undefined && pg.heightPt !== undefined ? ` ${num(pg.widthPt)}×${num(pg.heightPt)} pt` : ""}`
      + `${pg.rotate ? ` 旋转 ${num(pg.rotate)}°` : ""}`
      + `${pg.userUnit !== undefined && pg.userUnit !== 1 ? ` UserUnit ${num(pg.userUnit)}` : ""}`
      + `${pg.cropBox ? ` CropBox [${pg.cropBox.map(num).join(" ")}]` : pg.mediaBox ? ` MediaBox [${pg.mediaBox.map(num).join(" ")}]` : ""}`));
    if (r.pageLabelsRoot) {
      const plr = r.pageLabelsRoot;
      lines.push(`- 页码标签根${plr.objectNum !== undefined ? ` #${plr.objectNum}` : "（内嵌）"}`
        + ` 键 ${plr.keyCount} 个`
        + `${plr.numsCount !== undefined ? ` Nums 原始 ${plr.numsCount} 条` : ""}`
        + `${plr.kidsCount !== undefined ? ` Kids 原始 ${plr.kidsCount} 条` : ""}`
        + `${plr.nodeCount !== undefined ? ` 节点 ${plr.nodeCount} 个` : ""}`
        + ` 区间 ${plr.rangeCount} 个`
        + `${plr.customKeys?.length ? ` 未识别键（只列名）：${plr.customKeys.map((k) => `/${k}`).join("、")}` : ""}`
        + `（只列不应用）`);
    }
    // 第 317 批：页码标签数字树节点逐条（只列不应用，
    // 缺失/非字典/重复节点占位定位）。
    if (r.pageLabelNodes.length) {
      lines.push(...capped(r.pageLabelNodes, (node) =>
        `- 页码标签节点 深度 ${node.depth}`
        + `${node.objectNum !== undefined ? ` #${node.objectNum}` : node.inline ? "（内嵌）" : ""}`
        + `${node.unreadable ? " 未读（不存在/非字典/超深）" : ""}`
        + `${node.duplicate ? " 重复（只读一次）" : ""}`
        + `${node.keyCount !== undefined ? ` 键 ${node.keyCount} 个` : ""}`
        + `${node.limits ? ` Limits [${node.limits.join(" ")}]` : ""}`
        + `${node.numsCount !== undefined ? ` Nums 原始 ${node.numsCount} 条` : ""}`
        + `${node.kidsCount !== undefined ? ` Kids 原始 ${node.kidsCount} 条` : ""}`
        + `${node.rangeIndices?.length ? ` 区间索引 ${node.rangeIndices.join("、")}` : ""}`
        + badEntriesText(node.badEntryCount, node.badEntries)
        + `${node.customKeys?.length ? ` 未识别键（只列名）：${node.customKeys.map((k) => `/${k}`).join("、")}` : ""}`
        + `（只列不应用）`));
    }
    if (r.pageLabelRanges.length) {
      lines.push(...capped(r.pageLabelRanges, (range) =>
        `- 页码标签区间 第 ${range.startPage} 页起`
        + `${range.endPage !== undefined ? `至第 ${range.endPage} 页（覆盖 ${range.coveredPages} 页）` : "（超出页数，不覆盖任何页）"}`
        + `${range.style ? ` 样式 /${range.style}` : " 无样式"}`
        + `${range.prefix ? ` 前缀 ${range.prefix}` : ""}`
        + ` 起始值 ${range.startAt}`
        + `${range.firstLabel !== undefined ? ` 首标签 ${range.firstLabel}` : ""}`
        + `${range.lastLabel !== undefined && range.lastLabel !== range.firstLabel ? ` 末标签 ${range.lastLabel}` : ""}`
        + `${range.objectNum !== undefined ? ` 对象 ${range.objectNum}` : range.inline ? " 内嵌" : ""}`
        + `${range.nodeLimits ? ` 节点 Limits [${range.nodeLimits.join(" ")}]` : ""}`
        + `${range.customKeys?.length ? ` 未识别键（只列名）：${range.customKeys.map((k) => `/${k}`).join("、")}` : ""}`
        + `（只列不应用）`));
    }
  }
  if (r.images.length) {
    lines.push(``, `## 图片（只列不导出）`, ...capped(r.images, (im) =>
      `- ${im.page !== undefined ? `第 ${im.page} 页${im.annotation ? "批注外观" : ""}` : im.annotation ? "批注外观（页属不明）" : "页属不明"}`
      + `${im.name ? ` /${im.name}` : ""}`
      + `${im.width !== undefined && im.height !== undefined ? ` ${im.width}×${im.height}` : ""}`
      + `${im.colorSpace ? ` ${im.colorSpace}` : ""}`
      + `${im.bitsPerComponent !== undefined ? ` ${im.bitsPerComponent} 位/分量` : ""}`
      + `${im.filters?.length ? ` ${im.filters.join("+")}` : ""}`
      + `${im.encodedBytes !== undefined ? ` ${im.encodedBytes} 字节` : ""}`
      + `${im.imageMask ? "（掩膜图）" : ""}${im.softMask ? "（软掩膜）" : ""}`
      + `${im.decode ? ` Decode[${im.decode.join(" ")}]` : ""}`
      + `${im.decodeParms?.some((p) => p?.predictor !== undefined) ? ` 预测器 ${im.decodeParms.find((p) => p?.predictor !== undefined)?.predictor}` : ""}`
      + `${im.mask ? im.mask.kind === "color-key" ? ` 颜色键[${im.mask.ranges?.join(" ")}]` : ` 模板掩膜${im.mask.width !== undefined && im.mask.height !== undefined ? ` ${im.mask.width}×${im.mask.height}` : ""}` : ""}`
      + `${im.softMaskInData !== undefined ? ` SMaskInData ${im.softMaskInData}` : ""}`
      + `${im.opiVersions ? ` OPI ${im.opiVersions.join("/")}${im.opiHasFile ? "（外部文件，不导出）" : ""}` : ""}`
      + `${im.id ? ` ID ${im.id}` : ""}`
      + `${im.metadataBytes !== undefined ? ` 元数据 ${im.metadataBytes} 字节` : ""}`
      + `${im.pieceInfoApps !== undefined ? ` PieceInfo ${im.pieceInfoApps} 应用` : ""}`
      + `${im.associatedFiles !== undefined ? ` 关联文件 ${im.associatedFiles}` : ""}`
      + `${im.layer ? `（图层 ${im.layer}）` : ""}`
      + `${im.thumbnail ? "（缩略图）" : ""}${im.inline ? "（内嵌图）" : ""}`
      + `${im.alternates?.length ? ` 备选图 ${im.alternates.length} 张${im.alternates.some((alt) => alt.defaultForPrinting) ? "（含打印默认）" : ""}` : ""}`
      + `${im.placements?.length ? ` 绘制 ${im.placements.length} 处（首处${im.placements[0]?.page !== undefined ? `第 ${im.placements[0].page} 页 ` : ""}x=${im.placements[0]?.x} y=${im.placements[0]?.y} ${im.placements[0]?.widthPt}×${im.placements[0]?.heightPt} pt）` : ""}`));
  }
  if (r.fonts.length) {
    lines.push(``, `## 字体（只列不导出）`, ...capped(r.fonts, (f) =>
      `- ${f.page !== undefined ? `第 ${f.page} 页${f.annotation ? "批注外观" : ""}` : f.acroForm ? "AcroForm 默认资源" : f.annotation ? "批注外观（页属不明）" : "页属不明"}`
      + `${f.name ? ` /${f.name}` : ""}`
      + `${f.baseFont ? ` ${f.baseFont}` : ""}`
      + `${f.subtype ? ` [${f.subtype}${f.descendantSubtype ? `/${f.descendantSubtype}` : ""}]` : ""}`
      + `${f.encoding ? ` ${f.encoding}` : ""}`
      + `${f.differences !== undefined ? ` Differences ${f.differences} 字形${f.differencesFirstCode !== undefined ? `（码 ${f.differencesFirstCode}–${f.differencesLastCode}，可解 ${f.differencesResolved ?? 0}/未解 ${f.differencesUnresolved ?? 0}）` : ""}` : ""}`
      + `${f.encodingCustomKeys?.length ? ` 编码未识别键 ${f.encodingCustomKeys.join("/")}` : ""}`
      + `${f.toUnicode ? ` ToUnicode${f.toUnicodeMappedCodes !== undefined ? `（${f.toUnicodeCodeSize} 字节码，映射 ${f.toUnicodeMappedCodes} 码，bfchar ${f.toUnicodeBfChar ?? 0}/bfrange ${f.toUnicodeBfRange ?? 0}）` : ""}` : ""}`
      + `${f.customKeys?.length ? ` 未识别键 ${f.customKeys.join("/")}` : ""}`
      + `${f.embedded ? ` 已嵌入（${f.fontFileKind}${f.fontFileSubtype ? `/${f.fontFileSubtype}` : ""}${f.fontFileBytes !== undefined ? ` ${f.fontFileBytes} 字节，不导出` : ""}）` : f.embedded === false ? " 未嵌入" : ""}`
      + `${f.subset ? "（子集）" : ""}`
      + `${f.descriptor?.fontFamily ? ` 字族 ${f.descriptor.fontFamily}` : ""}`
      + `${f.descriptor?.fontWeight !== undefined ? ` 粗细 ${f.descriptor.fontWeight}` : ""}`
      + `${f.descriptor?.fontStretch ? ` ${f.descriptor.fontStretch}` : ""}`
      + `${f.descriptor?.flagNames?.length ? ` 标志 ${f.descriptor.flagNames.join("/")}` : ""}`
      + `${f.cidRegistry ? ` CID ${f.cidRegistry}-${f.cidOrdering ?? "?"}${f.cidSupplement !== undefined ? `-${f.cidSupplement}` : ""}` : ""}`
      + `${f.cidWidthsSpecified !== undefined ? ` CID 宽度 ${f.cidWidthGroups} 组/${f.cidWidthsSpecified} 个` : ""}`
      + `${f.cidToGidMap ? ` CIDToGIDMap ${f.cidToGidMap}${f.cidToGidMapBytes !== undefined ? ` ${f.cidToGidMapBytes} 字节` : ""}` : ""}`
      + `${f.charProcs !== undefined ? ` CharProcs ${f.charProcs} 字形` : ""}`));
  }
  if (r.graphicResources.length) {
    lines.push(``, `## 图形资源（只列不应用）`,
      ...capped(r.graphicResources, (g) =>
        `- ${g.page !== undefined ? `第 ${g.page} 页${g.annotation ? "批注外观" : ""}` : g.acroForm ? "AcroForm 默认资源" : g.annotation ? "批注外观（页属不明）" : "页属不明"}`
        + ` [${g.kind}]${g.name ? ` /${g.name}` : ""}`
        + `${g.alphaStroke !== undefined ? ` 描边不透明度 ${g.alphaStroke}` : ""}`
        + `${g.alphaFill !== undefined ? ` 填充不透明度 ${g.alphaFill}` : ""}`
        + `${g.blendModes?.length ? ` 混合 ${g.blendModes.join("/")}` : ""}`
        + `${g.overprintStroke !== undefined ? ` 描边叠印 ${g.overprintStroke ? "开" : "关"}` : ""}`
        + `${g.overprintFill !== undefined ? ` 填充叠印 ${g.overprintFill ? "开" : "关"}` : ""}`
        + `${g.softMask ? ` 软掩膜 ${g.softMask}` : ""}`
        + `${g.softMaskDetail?.groupObjectNum !== undefined ? ` 掩膜组 #${g.softMaskDetail.groupObjectNum}` : ""}`
        + `${g.softMaskDetail?.backdropColor ? ` 背景色 [${g.softMaskDetail.backdropColor.join(" ")}]` : ""}`
        + `${g.transferFunctions?.length ? ` 传递函数 ${g.transferFunctions.map((f) => f.name ?? `类型 ${f.functionType ?? "?"}`).join("/")}` : ""}`
        + `${g.transferFunctions2?.length ? ` 传递函数2 ${g.transferFunctions2.map((f) => f.name ?? `类型 ${f.functionType ?? "?"}`).join("/")}` : ""}`
        + `${g.blackGenerationFunction ? ` 黑版生成 ${g.blackGenerationFunction.name ?? `类型 ${g.blackGenerationFunction.functionType ?? "?"}`}` : ""}`
        + `${g.undercolorRemovalFunction ? ` 底色去除 ${g.undercolorRemovalFunction.name ?? `类型 ${g.undercolorRemovalFunction.functionType ?? "?"}`}` : ""}`
        + `${g.halftoneDetail ? ` 半色调 ${g.halftoneDetail.name ?? `类型 ${g.halftoneDetail.halftoneType ?? "?"}${g.halftoneDetail.frequency !== undefined ? ` ${g.halftoneDetail.frequency} 线/${g.halftoneDetail.angle ?? "?"}°` : ""}${g.halftoneDetail.spotFunctionName ? ` 网点 ${g.halftoneDetail.spotFunctionName}` : ""}${g.halftoneDetail.colorants?.length ? ` 色剂 ${g.halftoneDetail.colorants.map((c) => c.name).join("/")}` : ""}`}` : ""}`
        + `${g.fontBaseFont ? ` 字体 ${g.fontBaseFont}${g.fontSize !== undefined ? ` ${g.fontSize}` : ""}` : ""}`
        + `${g.renderingIntent ? ` 意图 ${g.renderingIntent}` : ""}`
        + `${g.colorSpace ? ` ${g.colorSpace}` : ""}`
        + `${g.alternate ? ` 备用 ${g.alternate}` : ""}`
        + `${g.components !== undefined ? ` ${g.components} 分量` : ""}`
        + `${g.colorants?.length ? ` 色剂 ${g.colorants.join("/")}` : ""}`
        + `${g.tintTransformFunction ? ` 色调变换 ${g.tintTransformFunction.name ?? `类型 ${g.tintTransformFunction.functionType ?? "?"}`}` : ""}`
        + `${g.deviceNSubtype ? ` 属性 ${g.deviceNSubtype}` : ""}`
        + `${g.processColorSpace ? ` 过程空间 ${g.processColorSpace}${g.processColorants?.length ? `/${g.processColorants.join("/")}` : ""}` : ""}`
        + `${g.whitePoint ? ` 白点 [${g.whitePoint.join(" ")}]` : ""}`
        + `${g.blackPoint ? ` 黑点 [${g.blackPoint.join(" ")}]` : ""}`
        + `${g.gamma !== undefined ? ` Gamma ${g.gamma}` : ""}`
        + `${g.gammaValues ? ` Gamma [${g.gammaValues.join(" ")}]` : ""}`
        + `${g.rangeValues ? ` 范围 [${g.rangeValues.join(" ")}]` : ""}`
        + `${g.profileBytes !== undefined ? ` ICC ${g.profileBytes} 字节（不导出）` : ""}`
        + `${g.lookupBytes !== undefined ? ` 查找表 ${g.lookupBytes} 字节（不导出）` : ""}`
        + `${g.patternType !== undefined ? ` 图案类型 ${g.patternType}` : ""}`
        + `${g.paintType !== undefined ? ` 着色 ${g.paintType}` : ""}`
        + `${g.xStep !== undefined && g.yStep !== undefined ? ` 步距 ${g.xStep}×${g.yStep}` : ""}`
        + `${g.shadingType !== undefined ? ` 渐变类型 ${g.shadingType}` : ""}`
        + `${g.functionCount !== undefined ? ` 函数 ${g.functionCount} 个` : ""}`
        + `${g.shadingDetail?.functions?.length ? ` 渐变函数 ${g.shadingDetail.functions.map((f) => f.name ?? `类型 ${f.functionType ?? "?"}`).join("/")}` : ""}`
        + `${g.shadingDetail?.coords ? ` 坐标 [${g.shadingDetail.coords.join(" ")}]` : ""}`
        + `${g.shadingDetail?.domain ? ` 定义域 [${g.shadingDetail.domain.join(" ")}]` : ""}`
        + `${g.shadingDetail?.bitsPerCoordinate !== undefined ? ` 网格位宽 坐标 ${g.shadingDetail.bitsPerCoordinate}/分量 ${g.shadingDetail.bitsPerComponent ?? "?"}/标志 ${g.shadingDetail.bitsPerFlag ?? "?"}${g.shadingDetail.verticesPerRow !== undefined ? ` 每行 ${g.shadingDetail.verticesPerRow} 点` : ""}` : ""}`
        + `${g.resourceCategories?.length ? ` 图案资源 ${g.resourceCategories.map((c) => g.resourceCounts?.[c] !== undefined ? `${c}×${g.resourceCounts[c]}` : c).join("、")}` : ""}`
        + `${g.patternExtGState ? " 含图案 ExtGState" : ""}`
        + `${g.antiAlias !== undefined ? ` 抗锯齿 ${g.antiAlias ? "开" : "关"}` : ""}`
        + `${g.streamBytes !== undefined ? ` 流 ${g.streamBytes} 字节（不导出）` : ""}`
        + `${g.customKeys?.length ? ` 未识别键 ${g.customKeys.join("、")}` : ""}`));
  }
  if (r.formXObjects.length) {
    lines.push(``, `## Form XObject（只列不渲染）`,
      ...capped(r.formXObjects, (f) =>
        `- ${f.page !== undefined ? `第 ${f.page} 页${f.annotation ? "批注外观" : ""}` : f.acroForm ? "AcroForm 默认资源" : f.annotation ? "批注外观（页属不明）" : "页属不明"}`
        + `${f.name ? ` /${f.name}` : ""}`
        + `${f.appearance ? ` 外观 ${f.appearance}${f.appearanceState ? `/${f.appearanceState}` : ""}` : ""}`
        + `${f.bbox ? ` BBox [${f.bbox.join(" ")}]` : ""}`
        + `${f.matrix ? ` Matrix [${f.matrix.join(" ")}]` : ""}`
        + `${f.resourceCategories?.length ? ` 资源 ${f.resourceCategories.map((c) => f.resourceCounts?.[c] !== undefined ? `${c}×${f.resourceCounts[c]}` : c).join("、")}` : ""}`
        + `${f.groupSubtype ? ` 组 ${f.groupSubtype}${f.groupColorSpace ? `/${f.groupColorSpace}` : ""}${f.groupIsolated ? " 孤立" : ""}${f.groupKnockout ? " 镂空" : ""}` : ""}`
        + `${f.layer ? ` 图层 ${f.layer}` : ""}`
        + `${f.structParents !== undefined ? ` StructParents ${f.structParents}` : ""}`
        + `${f.lastModified ? ` 修改 ${f.lastModified}` : ""}`
        + `${f.metadata ? " 含元数据流（不导出）" : ""}`
        + `${f.pieceInfoApps?.length ? ` PieceInfo ${f.pieceInfoApps.join("、")}（不导出）` : ""}`
        + `${f.streamBytes !== undefined ? ` 流 ${f.streamBytes} 字节（不导出）` : ""}`
        + `${f.customKeys?.length ? ` 未识别键 ${f.customKeys.join("、")}` : ""}`));
  }
  if (r.otherXObjects.length) {
    lines.push(``, `## 其余 XObject（只列不执行）`,
      ...capped(r.otherXObjects, (f) =>
        `- ${f.page !== undefined ? `第 ${f.page} 页${f.annotation ? "批注外观" : ""}` : f.acroForm ? "AcroForm 默认资源" : f.annotation ? "批注外观（页属不明）" : "页属不明"}`
        + `${f.name ? ` /${f.name}` : ""}`
        + `${f.subtype ? ` [${f.subtype}]` : " [缺 Subtype]"}`
        + `${f.level1 !== undefined ? ` Level1 ${f.level1 ? "是" : "否"}` : ""}`
        + `${f.filters?.length ? ` ${f.filters.join("+")}` : ""}`
        + `${f.externalFile ? " 外部文件（不导出）" : ""}`
        + `${f.bbox ? ` BBox [${f.bbox.join(" ")}]` : ""}`
        + `${f.resourceCategories?.length ? ` 资源 ${f.resourceCategories.map((c) => f.resourceCounts?.[c] !== undefined ? `${c}×${f.resourceCounts[c]}` : c).join("、")}` : ""}`
        + `${f.layer ? ` 图层 ${f.layer}` : ""}`
        + `${f.streamBytes !== undefined ? ` 流 ${f.streamBytes} 字节（不导出）` : ""}`
        + `${f.customKeys?.length ? ` 未识别键 ${f.customKeys.join("、")}` : ""}`));
  }
  if (r.outline.length || r.outlineRoot) {
    lines.push(``, `## 大纲`);
    if (r.outlineRoot) {
      const root = r.outlineRoot;
      lines.push(
        `- 大纲根${root.objectNum !== undefined ? ` #${root.objectNum}` : root.inline ? "（内嵌）" : ""}`
        + `${root.type ? ` ${root.type}` : ""}`
        + `${root.firstObjectNum !== undefined ? ` First #${root.firstObjectNum}` : ""}`
        + `${root.lastObjectNum !== undefined ? ` Last #${root.lastObjectNum}` : ""}`
        + `${root.declaredCount !== undefined ? ` 声明 Count ${root.declaredCount}` : ""}`
        + ` 实际 ${root.entryCount} 条（顶层 ${root.topLevelCount} 条`
        + `${root.maxDepth !== undefined ? `，最深 ${root.maxDepth} 层` : ""}）`
        + `${root.customKeys?.length ? ` 未识别键 ${root.customKeys.join("、")}` : ""}`
        + `（只列不应用）`);
    }
    lines.push(...capped(r.outline, (e) =>
      `${"  ".repeat(e.depth)}- ${e.title || "（无标题）"}${e.page !== undefined ? `（第 ${e.page} 页）` : ""}${e.collapsed ? "（折叠）" : ""}`
      + `${e.count !== undefined ? ` Count ${e.count}` : ""}`
      + `${e.color ? ` 颜色 ${e.color.join("/")}` : ""}`
      + `${e.style?.length ? ` 样式 ${e.style.join("、")}` : ""}`
      + `${e.styleUnknownBits !== undefined ? ` 未知样式位 ${e.styleUnknownBits}` : ""}`
      + `${e.destName ? ` 目标名 ${e.destName}` : ""}`
      + `${e.destView ? ` 视图 ${e.destView}${e.destParameters?.length ? ` ${e.destParameters.map((p) => p === null ? "null" : p).join("/")}` : ""}` : ""}`
      + `${e.actionType ? ` 动作 ${e.actionType}` : ""}`
      + `${e.structureElement !== undefined ? ` 结构元素 #${e.structureElement}` : ""}`));
  }
  if (r.namedDestinationEntries.length) {
    lines.push(``, `## 命名目标（只列不应用）`,
      ...capped(r.namedDestinationEntries, (e) =>
        `- ${e.name}${e.page !== undefined ? `（第 ${e.page} 页）` : "（目标页未解析）"}`
        + `${e.view ? ` 视图 ${e.view}${e.parameters?.length ? ` ${e.parameters.map((v) => v === null ? "null" : v).join("/")}` : ""}` : ""}`
        + `${e.aliasOf ? ` 别名→${e.aliasOf}` : ""}`
        + `${e.objectNum !== undefined ? ` 对象 #${e.objectNum}` : ""}`
        + `（${e.source === "name-tree" ? "名字树" : "旧式 /Dests"}）`));
  }
  if (r.annotations.length) {
    lines.push(``, `## 批注`, ...capped(r.annotations, (a) =>
      `- 第 ${a.page} 页 [${a.subtype}]${a.title ? ` ${a.title}` : ""}${a.contents ? `：${a.contents}` : ""}${a.uri ? ` ${a.uri}` : ""}${a.destPage !== undefined ? `（目标第 ${a.destPage} 页）` : ""}${a.hidden ? "（隐藏）" : ""}`
      + `${a.appearance?.length ? ` 外观 ${a.appearance.map((ap) => `${ap.kind}${ap.state ? `/${ap.state}` : ""}`).join("、")}` : ""}${a.appearanceState ? `（当前状态 ${a.appearanceState}）` : ""}`
      + `${a.name ? ` 名 ${a.name}` : ""}${a.subject ? ` 主题 ${a.subject}` : ""}${a.modified ? ` 修改 ${a.modified}` : ""}${a.creationDate ? ` 创建 ${a.creationDate}` : ""}`
      + `${a.color ? ` 颜色 ${a.color.join("/")}` : ""}${a.interiorColor ? ` 内部色 ${a.interiorColor.join("/")}` : ""}${a.opacity !== undefined ? ` 不透明度 ${a.opacity}` : ""}`
      + `${a.border ? ` 边框 ${a.border.width}${a.border.dash ? ` 虚线 ${a.border.dash.join("/")}` : ""}` : ""}${a.borderStyle ? ` 边框样式 ${a.borderStyle.style ?? ""}${a.borderStyle.width !== undefined ? ` ${a.borderStyle.width}` : ""}` : ""}`
      + `${a.flags?.length ? ` 标志 ${a.flags.join("、")}` : ""}${a.quadCount !== undefined ? ` 四边形 ${a.quadCount}` : ""}${a.vertexCount !== undefined ? ` 顶点 ${a.vertexCount}` : ""}`
      + `${a.inkStrokes !== undefined ? ` 墨迹 ${a.inkStrokes} 笔 ${a.inkPoints} 点` : ""}${a.highlightMode ? ` 高亮 ${a.highlightMode}` : ""}${a.icon ? ` 图标 ${a.icon}` : ""}${a.intent ? ` 意图 ${a.intent}` : ""}`
      + `${a.open !== undefined ? ` ${a.open ? "展开" : "折叠"}` : ""}${a.state ? ` 状态 ${a.state}${a.stateModel ? `/${a.stateModel}` : ""}` : ""}`
      + `${a.replyType ? ` 回复 ${a.replyType}` : ""}${a.inReplyTo !== undefined ? ` 回复对象 ${a.inReplyTo}` : ""}${a.structParent !== undefined ? ` 结构父键 ${a.structParent}` : ""}`
      + `${a.media ? ` 媒体 ${a.media.kind}${a.media.fileName ? ` ${a.media.fileName}` : ""}${a.media.sampleRate !== undefined ? ` ${a.media.sampleRate}Hz` : ""}${a.media.channels !== undefined ? ` ${a.media.channels} 声道` : ""}${a.media.bitsPerSample !== undefined ? ` ${a.media.bitsPerSample} 位` : ""}${a.media.encoding ? ` ${a.media.encoding}` : ""}${a.media.aspect ? ` 宽高比 ${a.media.aspect.join("x")}` : ""}${a.media.renditionName ? ` 呈现 ${a.media.renditionName}` : ""}${a.media.clipContentType ? ` [${a.media.clipContentType}]` : ""}${a.media.assetNames?.length ? ` 资产 ${a.media.assetNames.join("、")}` : ""}${a.media.viewName ? ` 视图 ${a.media.viewName}` : ""}${a.media.activationMode ? ` 激活 ${a.media.activationMode}` : ""}${a.media.deactivationMode ? ` 停用 ${a.media.deactivationMode}` : ""}${a.media.encodedBytes !== undefined ? ` ${a.media.encodedBytes} 字节（不导出）` : ""}` : ""}`
      + `${a.appearanceCharacteristics ? ` 外观特征${a.appearanceCharacteristics.rotation !== undefined ? ` 旋转 ${a.appearanceCharacteristics.rotation}` : ""}${a.appearanceCharacteristics.borderColor ? ` 边框色 ${a.appearanceCharacteristics.borderColor.join("/")}` : ""}${a.appearanceCharacteristics.backgroundColor ? ` 背景色 ${a.appearanceCharacteristics.backgroundColor.join("/")}` : ""}${a.appearanceCharacteristics.caption ? ` 标题 ${a.appearanceCharacteristics.caption}` : ""}${a.appearanceCharacteristics.rolloverCaption ? ` 悬停标题 ${a.appearanceCharacteristics.rolloverCaption}` : ""}${a.appearanceCharacteristics.downCaption ? ` 按下标题 ${a.appearanceCharacteristics.downCaption}` : ""}${a.appearanceCharacteristics.textPosition !== undefined ? ` 标题位置 ${a.appearanceCharacteristics.textPosition}` : ""}${a.appearanceCharacteristics.iconFit ? ` 图标适配 ${[a.appearanceCharacteristics.iconFit.scaleCondition, a.appearanceCharacteristics.iconFit.scaleType].filter(Boolean).join("/")}${a.appearanceCharacteristics.iconFit.leftover ? ` 对齐 ${a.appearanceCharacteristics.iconFit.leftover.join("/")}` : ""}${a.appearanceCharacteristics.iconFit.fitBounds !== undefined ? ` 贴合边框 ${a.appearanceCharacteristics.iconFit.fitBounds ? "是" : "否"}` : ""}` : ""}${a.appearanceCharacteristics.normalIcon ? ` 图标 ${a.appearanceCharacteristics.normalIcon.encodedBytes ?? "?"} 字节（不导出）` : ""}${a.appearanceCharacteristics.rolloverIcon ? ` 悬停图标 ${a.appearanceCharacteristics.rolloverIcon.encodedBytes ?? "?"} 字节` : ""}${a.appearanceCharacteristics.downIcon ? ` 按下图标 ${a.appearanceCharacteristics.downIcon.encodedBytes ?? "?"} 字节` : ""}${a.appearanceCharacteristics.customKeys?.length ? ` 未识别键 ${a.appearanceCharacteristics.customKeys.join("、")}` : ""}` : ""}`
      + `${a.geometry ? ` 几何${a.geometry.line ? ` 线段 ${a.geometry.line.join("/")}` : ""}${a.geometry.lineEndings ? ` 线端 ${a.geometry.lineEndings.join("/")}` : ""}${a.geometry.leaderLineLength !== undefined ? ` 引线 ${a.geometry.leaderLineLength}` : ""}${a.geometry.leaderLineExtension !== undefined ? ` 引线延伸 ${a.geometry.leaderLineExtension}` : ""}${a.geometry.captionOffset ? ` 标题偏移 ${a.geometry.captionOffset.join("/")}` : ""}${a.geometry.captionCentered !== undefined ? ` 标题居中 ${a.geometry.captionCentered ? "是" : "否"}` : ""}${a.geometry.measureSubtype ? ` 测量 ${a.geometry.measureSubtype}` : ""}${a.geometry.callout ? ` 引出线 ${a.geometry.callout.join("/")}` : ""}${a.geometry.rectDiff ? ` 矩形差 ${a.geometry.rectDiff.join("/")}` : ""}${a.geometry.defaultAppearance ? ` 默认外观 ${a.geometry.defaultAppearance}` : ""}${a.geometry.quadding !== undefined ? ` 对齐 ${a.geometry.quadding}` : ""}${a.geometry.defaultStyle ? ` 默认样式 ${a.geometry.defaultStyle}` : ""}${a.geometry.popupObject !== undefined ? ` Popup 对象 ${a.geometry.popupObject}` : ""}${a.geometry.parentObject !== undefined ? ` 父批注对象 ${a.geometry.parentObject}` : ""}${a.geometry.overlayText ? ` 覆盖文本 ${a.geometry.overlayText}` : ""}${a.geometry.repeatOverlay !== undefined ? ` 重复覆盖 ${a.geometry.repeatOverlay ? "是" : "否"}` : ""}${a.geometry.fixedPrint ? ` 固定打印${a.geometry.fixedPrint.matrix ? ` 矩阵 ${a.geometry.fixedPrint.matrix.join("/")}` : ""}${a.geometry.fixedPrint.horizontal !== undefined ? ` 横 ${a.geometry.fixedPrint.horizontal}` : ""}${a.geometry.fixedPrint.vertical !== undefined ? ` 纵 ${a.geometry.fixedPrint.vertical}` : ""}` : ""}` : ""}`
      + `${a.common ? ` 通用${a.common.layerName ? ` 图层 ${a.common.layerName}` : ""}${a.common.layerKind ? ` 图层类型 ${a.common.layerKind}` : ""}${a.common.layerGroupCount !== undefined ? ` 图层组 ${a.common.layerGroupCount}` : ""}${a.common.associatedFileCount !== undefined ? ` 关联文件 ${a.common.associatedFileCount} 个（不打开）` : ""}${a.common.actionType ? ` 动作 ${a.common.actionType}（不执行）` : ""}${a.common.additionalActions?.length ? ` 附加动作 ${a.common.additionalActions.map((x) => `${x.trigger}:${x.actionType ?? "?"}`).join("、")}` : ""}${a.common.pageActionType ? ` 页动作 ${a.common.pageActionType}` : ""}${a.common.destName ? ` 目标名 ${a.common.destName}` : ""}${a.common.destView ? ` 目标视图 ${a.common.destView}` : ""}${a.common.borderEffect ? ` 边框效果 ${a.common.borderEffect.style ?? ""}${a.common.borderEffect.intensity !== undefined ? ` 强度 ${a.common.borderEffect.intensity}` : ""}` : ""}${a.common.language ? ` 语言 ${a.common.language}` : ""}${a.common.richTextChars !== undefined ? ` 富文本 ${a.common.richTextChars} 字（内容不列）` : ""}${a.common.exDataKeys?.length ? ` 扩展数据键 ${a.common.exDataKeys.join("、")}` : ""}` : ""}`));
  }
  if (r.attachments.length) {
    lines.push(``, `## 附件（只列不打开）`, ...capped(r.attachments, (a) =>
      `- ${a.fileName ?? a.name}${a.mimeType ? ` [${a.mimeType}]` : ""}`
      + `${a.size !== undefined ? ` ${a.size} 字节` : ""}`
      + `${a.description ? `：${a.description}` : ""}`
      + `${a.relationship ? `（${a.relationship}）` : ""}`
      + `${a.page !== undefined ? `（第 ${a.page} 页批注）` : ""}`
      + `${a.collectionItem ? `（作品集字段 ${Object.entries(a.collectionItem).map(([k, v]) => `${k}=${v}`).join("、")}）` : ""}`
      + `${a.spec ? `（filespec${a.spec.objectNum !== undefined ? ` 对象 ${a.spec.objectNum}` : " 内嵌"}${a.spec.type && a.spec.type !== "Filespec" ? ` 类型 ${a.spec.type}` : ""}${a.spec.streams?.length ? `，内嵌流 ${a.spec.streams.map((s) => `${s.key} 对象 ${s.objectNum}${s.encodedBytes !== undefined ? ` ${s.encodedBytes} 编码字节` : ""}${s.filters?.length ? ` ${s.filters.join("/")}` : ""}${s.hasDecodeParms ? " 有解码参数" : ""}${s.mimeType && s.mimeType !== a.mimeType ? ` [${s.mimeType}]` : ""}${s.paramsCustomKeys?.length ? ` Params未识别键 ${s.paramsCustomKeys.join("、")}` : ""}${s.customKeys?.length ? ` 流未识别键 ${s.customKeys.join("、")}` : ""}`).join("、")}` : ""}${a.spec.customKeys?.length ? `，未识别键 ${a.spec.customKeys.join("、")}` : ""}${a.spec.efCustomKeys?.length ? `，EF未识别键 ${a.spec.efCustomKeys.join("、")}` : ""}）` : ""}`
      + `${a.embedded ? "" : "（未内嵌，只有外部引用）"}`));
  }
  if (r.acroForm && (r.acroForm.objectNum !== undefined || r.acroForm.inline
    || r.acroForm.fieldsCount !== undefined
    || r.acroForm.sigFlags !== undefined || r.acroForm.xfaForm
    || r.acroForm.needAppearances !== undefined
    || r.acroForm.defaultAppearance || r.acroForm.quadding !== undefined
    || r.acroForm.calculationOrder?.length
    || r.acroForm.calculationOrderCount !== undefined
    || r.acroForm.defaultResourceCategories?.length
    || r.acroForm.defaultResourceFonts?.length
    || r.acroForm.customKeys?.length)) {
    const af = r.acroForm;
    lines.push(``, `## AcroForm 设置（只列不应用）`,
      `- ${af.objectNum !== undefined ? `对象 ${af.objectNum}，` : "内嵌，"}${af.fieldsCount !== undefined ? `顶层字段 ${af.fieldsCount} 个${af.fieldsObjectNum !== undefined ? `（Fields 对象 ${af.fieldsObjectNum}）` : ""}，` : ""}${af.sigFlags !== undefined ? `SigFlags ${af.sigFlags}${af.sigFlagsDecoded?.length ? `（${af.sigFlagsDecoded.join("、")}）` : ""}，` : ""}${af.xfaForm ? `XFA ${af.xfaForm === "stream" ? `单流${af.xfaObjectNum !== undefined ? ` 对象 ${af.xfaObjectNum}` : ""}` : `包数组 ${af.xfaEntryCount ?? 0} 条`}，` : ""}${af.needAppearances !== undefined ? `NeedAppearances ${af.needAppearances ? "是" : "否"}，` : ""}${af.defaultAppearance ? `默认外观 ${af.defaultAppearance}，` : ""}${af.quadding !== undefined ? `对齐 ${af.quadding}，` : ""}${af.calculationOrder?.length ? `计算顺序 ${af.calculationOrder.join(" → ")}，` : ""}${af.calculationOrderCount !== undefined ? `计算顺序原始 ${af.calculationOrderCount} 条，` : ""}${af.defaultResourceCategories?.length ? `默认资源类别 ${af.defaultResourceCategories.map((c) => `${c.category} ${c.count}`).join("、")}${af.defaultResourcesObjectNum !== undefined ? `（DR 对象 ${af.defaultResourcesObjectNum}）` : af.defaultResourcesInline ? "（DR 内嵌）" : ""}，` : ""}${af.defaultResourceFonts?.length ? `默认资源字体 ${af.defaultResourceFonts.join("、")}，` : ""}${af.defaultResourceCustomKeys?.length ? `DR 未识别键 ${af.defaultResourceCustomKeys.join("、")}，` : ""}${af.customKeys?.length ? `未识别键 ${af.customKeys.join("、")}` : ""}`.replace(/，$/, ""));
  }
  if (r.formFields.length) {
    lines.push(``, `## 表单字段`, ...capped(r.formFields, (f) =>
      `- ${f.name || "（无名）"} [${f.type}]${f.value !== undefined ? ` = ${f.value}` : ""}${f.tooltip ? `（${f.tooltip}）` : ""}${f.readOnly ? "（只读）" : ""}${f.required ? "（必填）" : ""}${f.flags?.length ? `（${f.flags.join("、")}）` : ""}${f.maxLen !== undefined ? `（最多 ${f.maxLen} 字）` : ""}${f.mappingName ? `（导出名 ${f.mappingName}）` : ""}${f.quadding !== undefined ? `（对齐 ${f.quadding}）` : ""}${f.defaultAppearance ? `（外观 ${f.defaultAppearance}）` : ""}${f.selectedIndices?.length ? `（选中项 ${f.selectedIndices.join("、")}）` : ""}${f.topIndex !== undefined ? `（首项 ${f.topIndex}）` : ""}${f.signatureLock ? `（签名锁定 ${f.signatureLock.action ?? "未明"}${f.signatureLock.fields?.length ? `：${f.signatureLock.fields.join("、")}` : ""}）` : ""}${f.seedValue ? `（种子值${f.seedValue.filter ? ` ${f.seedValue.filter}` : ""}${f.seedValue.subFilter ? `/${f.seedValue.subFilter}` : ""}${f.seedValue.digestMethods?.length ? ` 摘要 ${f.seedValue.digestMethods.join("、")}` : ""}${f.seedValue.reasons?.length ? ` 原因 ${f.seedValue.reasons.join("、")}` : ""}${f.seedValue.mdpPermission !== undefined ? ` MDP级别 ${f.seedValue.mdpPermission}` : ""}）` : ""}${f.pages?.length ? `（第 ${f.pages.join("、")} 页）` : ""}`));
  }
  if (r.formFieldNodes.length) {
    lines.push(``, `## 表单字段树（只列不填表）`, ...capped(r.formFieldNodes, (n) =>
      `- ${"  ".repeat(n.depth)}${n.name || "（无名）"}${n.type ? ` [${n.type}${n.typeInherited ? "，继承" : ""}]` : ""}${n.objectNum !== undefined ? ` 对象 ${n.objectNum}` : " 内嵌"}${n.parentObjectNum !== undefined ? `（父对象 ${n.parentObjectNum}）` : ""}${n.terminal ? "（终端）" : `（子字段 ${n.subfieldCount} 个）`}${n.widget ? "（与 Widget 合并）" : ""}${n.widgetCount ? `（Widget ${n.widgetCount} 个）` : ""}${n.pages?.length ? `（第 ${n.pages.join("、")} 页）` : ""}${n.customKeys?.length ? `（未识别键 ${n.customKeys.join("、")}）` : ""}`));
  }
  if (r.signatures.length) {
    lines.push(``, `## 数字签名（只列不验证）`, ...capped(r.signatures, (s) =>
      `- ${s.fieldName || "（未挂字段）"} ${s.signed ? "已签" : "未签"}`
      + `${s.certification ? "（认证签名）" : ""}${s.timestamp ? "（时间戳）" : ""}`
      + `${s.signerName ? ` ${s.signerName}` : ""}`
      + `${s.signingDate ? ` ${s.signingDate}` : ""}`
      + `${s.reason ? ` 原因：${s.reason}` : ""}`
      + `${s.location ? ` 地点：${s.location}` : ""}`
      + `${s.filter ? ` ${s.filter}${s.subFilter ? `/${s.subFilter}` : ""}` : ""}`
      + `${s.byteRange ? ` ByteRange [${s.byteRange.join(" ")}]${s.coversWholeFile ? "（覆盖全文件）" : "（未覆盖全文件）"}` : ""}`
      + `${s.contentsBytes !== undefined ? ` 签名值 ${s.contentsBytes} 字节（不导出）` : ""}`
      + `${s.transformMethods?.length ? ` 变换：${s.transformMethods.join("、")}` : ""}`
      + `${s.references?.length ? ` 引用：${s.references.map((ref) => `${ref.transformMethod ?? "未明"}${ref.transformParams?.permissionLevel !== undefined ? `（级别 ${ref.transformParams.permissionLevel}）` : ""}${ref.transformParams?.action ? `（${ref.transformParams.action}${ref.transformParams.fields?.length ? `：${ref.transformParams.fields.join("、")}` : ""}）` : ""}${ref.transformParams?.allowed ? `（允许 ${Object.entries(ref.transformParams.allowed).map(([k, v]) => `${k}:${v.join("/")}`).join("、")}）` : ""}${ref.digestMethod ? ` 摘要 ${ref.digestMethod}` : ""}`).join("；")}` : ""}`
      + `${s.handlerRevision !== undefined ? ` 处理器修订 ${s.handlerRevision}` : ""}`
      + `${s.authType !== undefined ? ` 认证方式 ${s.authType}` : ""}`
      + `${s.buildProperties?.filter?.name ? ` 构建处理器 ${s.buildProperties.filter.name}` : ""}`
      + `${s.buildProperties?.app?.name ? ` 构建应用 ${s.buildProperties.app.name}` : ""}`
      + `${s.pages?.length ? `（第 ${s.pages.join("、")} 页）` : ""}`));
  }
  if (r.actions.length) {
    const sourceLabel = {
      catalog: "目录", page: "页", annotation: "批注", outline: "大纲",
      field: "字段", "javascript-name": "文档级脚本", unattached: "未挂载",
    } as const;
    lines.push(``, `## 动作（只列不执行）`, ...capped(r.actions, (a) =>
      `- ${sourceLabel[a.source]}${a.page !== undefined ? ` 第 ${a.page} 页` : ""}`
      + `${a.owner ? ` ${a.owner}` : ""} [${a.trigger}] ${a.type}`
      + `${a.chainIndex !== undefined ? `（链 ${a.chainIndex}）` : ""}`
      + `${a.uri ? ` ${a.uri}` : ""}`
      + `${a.file ? ` 文件：${a.file}` : ""}`
      + `${a.destPage !== undefined ? `（目标第 ${a.destPage} 页）` : ""}`
      + `${a.namedDestination ? ` 命名目标：${a.namedDestination}` : ""}`
      + `${a.namedAction ? ` 命令：${a.namedAction}` : ""}`
      + `${a.fieldsCount !== undefined ? ` 字段 ${a.fieldsCount} 个` : ""}`
      + `${a.fieldNames?.length ? `（${a.fieldNames.join("、")}）` : ""}`
      + `${a.destView ? ` 视图：${a.destView}${a.destParameters?.length ? ` [${a.destParameters.map((p) => p ?? "null").join(" ")}]` : ""}` : ""}`
      + `${a.isMap !== undefined ? ` 坐标映射：${a.isMap ? "是" : "否"}` : ""}`
      + `${a.newWindow !== undefined ? ` 新窗口：${a.newWindow ? "是" : "否"}` : ""}`
      + `${a.hideShow !== undefined ? `（${a.hideShow ? "显示" : "隐藏"}）` : ""}`
      + `${a.submitFlags !== undefined ? ` 提交标志：${a.submitFlags}${a.submitFlagNames?.length ? `（${a.submitFlagNames.join("、")}）` : ""}${a.submitUnknownFlagBits ? ` 未知位 ${a.submitUnknownFlagBits}` : ""}` : ""}`
      + `${a.ocgState?.length ? ` 图层状态：${a.ocgState.map((g) => `${g.state} [${g.layers.join("、")}]`).join("；")}` : ""}`
      + `${a.preserveRadioButtons !== undefined ? ` 保留单选组：${a.preserveRadioButtons ? "是" : "否"}` : ""}`
      + `${a.soundVolume !== undefined ? ` 音量：${a.soundVolume}` : ""}`
      + `${a.movieOperation ? ` 操作：${a.movieOperation}` : ""}`
      + `${a.renditionOperation !== undefined ? ` 操作码：${a.renditionOperation}` : ""}`
      + `${a.goTo3dViewName ? ` 视图：${a.goTo3dViewName}` : ""}`
      + `${a.goTo3dViewIndex !== undefined ? ` 视图序号：${a.goTo3dViewIndex}` : ""}`
      + `${a.threadBeadIndex !== undefined ? ` bead 序号：${a.threadBeadIndex}` : ""}`
      + `${a.embeddedTargetName ? ` 内嵌目标：${a.embeddedTargetName}` : ""}`
      + `${a.launchMacFile ? ` Mac 文件：${a.launchMacFile}` : ""}`
      + `${a.launchUnixFile ? ` Unix 文件：${a.launchUnixFile}` : ""}`
      + `${a.customKeys?.length ? ` 未识别键：${a.customKeys.join("、")}` : ""}`
      + `${a.hideTargets?.length ? ` 隐藏目标：${a.hideTargets.join("、")}` : ""}`
      + `${a.launchParams ? ` 参数：${a.launchParams}` : ""}`
      + `${a.javascriptBytes !== undefined ? ` 脚本 ${a.javascriptBytes} 字` : ""}`
      + `${a.javascript ? `：${a.javascript}` : ""}`));
  }
  if (r.layers.length || r.layerMemberships.length
    || r.layerMarkedContent.length || r.layerConfigs?.length
    || r.layerRoot || r.markedContentSegments.length) {
    lines.push(``, `## 图层（只列不切换）`);
    if (r.layerRoot) {
      const root = r.layerRoot;
      lines.push(`- OCProperties 根${root.objectNum !== undefined ? ` #${root.objectNum}` : "（内嵌）"}`
        + `${root.ocgsObjectNum !== undefined ? ` OCGs #${root.ocgsObjectNum}` : ""}`
        + `：OCGs 原始 ${root.ocgsCount ?? "不明"} 条，列出 ${root.listedLayerCount} 个`
        + `${root.duplicateLayerCount ? `，重复 ${root.duplicateLayerCount} 条` : ""}`
        + `${root.invalidLayerCount ? `，无效 ${root.invalidLayerCount} 条` : ""}`
        + `，未挂载 ${root.unattachedLayerCount} 个`
        + `${root.defaultConfigObjectNum !== undefined ? `，默认配置 #${root.defaultConfigObjectNum}` : root.defaultConfigInline ? "，默认配置内嵌" : ""}`
        + `${root.alternateConfigCount !== undefined ? `，备选配置原始 ${root.alternateConfigCount} 个${root.alternateConfigsObjectNum !== undefined ? `（#${root.alternateConfigsObjectNum}）` : ""}` : ""}`
        + `${root.customKeys?.length ? `，未识别键：${root.customKeys.join("、")}（只列名）` : ""}`
        + "（只列不应用）");
    }
    lines.push(...capped(r.layers, (l) =>
      `- ${l.name || "（无名）"}`
      + `${l.defaultState ? `（默认${l.defaultState === "on" ? "开" : "关"}）` : ""}`
      + `${l.locked ? "（锁定）" : ""}`
      + `${l.orderGroup ? ` 分组：${l.orderGroup}` : ""}`
      + `${l.intent?.length ? ` 意图：${l.intent.join("、")}` : ""}`
      + `${l.usage?.creator ? ` 创建者：${l.usage.creator}` : ""}`
      + `${l.usage?.creatorSubtype ? ` 创建者子类型：${l.usage.creatorSubtype}` : ""}`
      + `${l.usage?.language ? ` 语言：${l.usage.language}${l.usage.languagePreferred !== undefined ? (l.usage.languagePreferred ? "（首选）" : "（非首选）") : ""}` : ""}`
      + `${l.usage?.zoomMin !== undefined || l.usage?.zoomMax !== undefined ? ` 缩放：${l.usage.zoomMin ?? "?"}–${l.usage.zoomMax ?? "?"}` : ""}`
      + `${l.usage?.printSubtype ? ` 打印子类型：${l.usage.printSubtype}` : ""}`
      + `${l.usage?.printState ? ` 打印：${l.usage.printState}` : ""}`
      + `${l.usage?.viewState ? ` 查看：${l.usage.viewState}` : ""}`
      + `${l.usage?.exportState ? ` 导出：${l.usage.exportState}` : ""}`
      + `${l.usage?.pageElement ? ` 页面元素：${l.usage.pageElement}` : ""}`
      + `${l.usage?.userType || l.usage?.userNames?.length ? ` 用户：${l.usage.userType ?? ""}${l.usage.userNames?.length ? ` ${l.usage.userNames.join("、")}` : ""}` : ""}`
      + `${l.usage?.customKeys?.length ? ` 用途未识别键：${l.usage.customKeys.join("、")}` : ""}`
      + `${l.pages?.length ? `（第 ${l.pages.join("、")} 页）` : ""}`
      + `${l.unattached ? "（未挂载）" : ""}`));
    for (const a of r.layerAutoStates ?? []) {
      lines.push(`- 自动状态：${a.event ?? "（未明示事件）"}`
        + `${a.categories?.length ? ` 类别：${a.categories.join("、")}` : ""}`
        + `${a.layers?.length ? ` 图层：${a.layers.join("、")}` : ""}`);
    }
    if (r.layerAlternateConfigs?.length) {
      lines.push(`- 备选配置：${r.layerAlternateConfigs.map((n) => n || "（无名）").join("、")}`);
    }
    for (const c of r.layerConfigs ?? []) {
      lines.push(`- ${c.isDefault ? "默认配置" : "备选配置"}${c.name ? ` ${c.name}` : "（无名）"}`
        + `${c.creator ? ` 创建者：${c.creator}` : ""}`
        + `${c.baseState ? ` BaseState ${c.baseState}` : ""}`
        + `${c.intent?.length ? ` 意图：${c.intent.join("、")}` : ""}`
        + `${c.listMode ? ` 列示：${c.listMode}` : ""}`
        + `${c.onLayers?.length ? ` 开：${c.onLayers.join("、")}` : ""}`
        + `${c.offLayers?.length ? ` 关：${c.offLayers.join("、")}` : ""}`
        + `${c.lockedLayers?.length ? ` 锁定：${c.lockedLayers.join("、")}` : ""}`
        + `${c.orderGroups?.length ? ` 分组：${c.orderGroups.join("、")}` : ""}`
        + `${c.radioGroups?.length ? ` 单选组：${c.radioGroups.map((g) => g.join("/")).join("、")}` : ""}`
        + `${c.autoStateCount !== undefined ? ` 自动状态 ${c.autoStateCount} 条` : ""}`
        + `${c.customKeys?.length ? ` 未识别键：${c.customKeys.join("、")}` : ""}`
        + "（只列不应用）");
    }
    lines.push(...capped(r.layerMemberships, (m) =>
      `- OCMD${m.name ? ` /${m.name}` : ""}`
      + `${m.page ? `（第 ${m.page} 页` : m.container === "annotation" ? "（页属不明" : ""}`
      + `${m.container === "form" ? " Form 内" : m.container === "annotation" ? " 批注外观" : ""}`
      + `${m.page || m.container === "annotation" ? "）" : ""}`
      + `${m.source === "annotation" ? "（批注）" : m.source === "xobject" ? "（XObject）" : m.source === "unattached" ? "（未挂载）" : ""}`
      + ` 图层：${m.layers.join("、") || "（无）"}`
      + `${m.expression ? ` 表达式：${m.expression}` : m.policy ? ` 策略：${m.policy}` : ""}`
      + `${m.visible === undefined ? "（默认可见性不明）" : m.visible ? "（默认可见）" : "（默认不可见）"}`));
    lines.push(...capped(r.layerMarkedContent, (m) =>
      `- /OC 段（${m.page ? `第 ${m.page} 页` : "页属不明"}`
      + `${m.source === "form" ? " Form 内" : m.source === "annotation" ? " 批注外观" : ""}`
      + `${m.property ? ` /${m.property}` : " 内嵌字典"}，深度 ${m.depth}）`
      + `${m.layers?.length ? ` 图层：${m.layers.join("、")}` : ""}`
      + `${m.visible === undefined ? "（默认可见性不明）" : m.visible ? "（默认可见）" : "（默认不可见）"}`));
    lines.push(...capped(r.markedContentSegments, (m) =>
      `- marked-content /${m.tag} ${m.operator}`
      + `（${m.page ? `第 ${m.page} 页` : "页属不明"}`
      + `${m.source === "form" ? " Form 内" : m.source === "annotation" ? " 批注外观" : ""}`
      + `，深度 ${m.depth}`
      + `${m.closed !== undefined ? (m.closed ? "，已 EMC 关闭" : "，未关闭") : ""}）`
      + `${m.property ? ` /${m.property}${m.propertyObjectNum !== undefined ? ` #${m.propertyObjectNum}` : ""}` : m.inline ? " 内嵌字典" : ""}`
      + `${m.type ? ` ${m.type}` : ""}${m.subtype ? `/${m.subtype}` : ""}`
      + `${m.mcid !== undefined ? ` MCID ${m.mcid}` : ""}`
      + `${m.alt ? ` Alt「${m.alt}」` : ""}`
      + `${m.actualText ? ` ActualText「${m.actualText}」` : ""}`
      + `${m.expansion ? ` E「${m.expansion}」` : ""}`
      + `${m.lang ? ` Lang ${m.lang}` : ""}`
      + `${m.layerName ? ` 图层「${m.layerName}」` : ""}`
      + `${m.ocgCount !== undefined ? ` ${m.ocgCount} 个图层` : ""}`
      + `${m.ocObjectNum !== undefined ? ` OC #${m.ocObjectNum}${m.ocType ? ` ${m.ocType}` : ""}` : ""}`
      + `${m.bbox ? ` BBox ${m.bbox.join(" ")}` : ""}`
      + `${m.attached?.length ? ` Attached ${m.attached.join("、")}` : ""}`
      + `${m.customKeys?.length ? ` 未识别键（只列名）：${m.customKeys.map((k) => `/${k}`).join("、")}` : ""}`
      + "（只列不应用）"));
  }
  if (r.structure.length || r.structureClassMap?.length
    || r.structureParentTree.length || r.structureIdTree.length
    || r.markInfo || r.structureRoot) {
    lines.push(``, `## 结构树（标记 PDF，只列不改阅读顺序）`);
    if (r.markInfo) {
      lines.push(`- MarkInfo${r.markInfo.objectNum !== undefined ? ` #${r.markInfo.objectNum}` : "（内嵌）"}：Marked ${r.markInfo.marked === undefined ? "不明" : r.markInfo.marked ? "是" : "否"}${r.markInfo.userProperties !== undefined ? `，UserProperties ${r.markInfo.userProperties ? "是" : "否"}` : ""}${r.markInfo.suspects !== undefined ? `，Suspects ${r.markInfo.suspects ? "是" : "否"}` : ""}${r.markInfo.customKeys?.length ? `，未识别键：${r.markInfo.customKeys.join("、")}（只列名）` : ""}`);
    }
    if (r.structureRoot) {
      const sr = r.structureRoot;
      lines.push(`- StructTreeRoot${sr.objectNum !== undefined ? ` #${sr.objectNum}` : "（内嵌）"}${sr.type ? ` 类型 ${sr.type}` : ""}：根子项 ${sr.rootKids ?? "不明"}，元素 ${sr.elementCount} 个${sr.maxDepth !== undefined ? `，最深层级 ${sr.maxDepth}` : ""}，RoleMap ${sr.hasRoleMap ? "有" : "无"}，ClassMap ${sr.hasClassMap ? "有" : "无"}，ParentTree ${sr.hasParentTree ? "有" : "无"}，IDTree ${sr.hasIdTree ? "有" : "无"}${sr.customKeys?.length ? `，未识别键：${sr.customKeys.join("、")}（只列名）` : ""}`);
    }
    lines.push(
      ...capped(r.structure, (e) =>
        `- ${"  ".repeat(e.depth)}${e.type}`
        + `${e.standardType ? `（标准 ${e.standardType}）` : ""}`
        + `${e.title ? ` ${e.title}` : ""}`
        + `${e.page ? `（第 ${e.page} 页）` : ""}`
        + `${e.lang ? ` 语言：${e.lang}` : ""}`
        + `${e.alt ? ` Alt：${e.alt}` : ""}`
        + `${e.actualText ? ` ActualText：${e.actualText}` : ""}`
        + `${e.expansion ? ` 展开：${e.expansion}` : ""}`
        + `${e.classes?.length ? ` 类：${e.classes.join("、")}` : ""}`
        + `${e.attributes ? ` 属性：${Object.entries(e.attributes).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
        + `${e.attributeObjects?.length ? ` 属性对象：${e.attributeObjects.map((a) => `${a.objectNum !== undefined ? `#${a.objectNum}` : "内嵌"}${a.owner ? ` 归属 ${a.owner}` : ""}${a.revision !== undefined ? ` 修订 ${a.revision}` : ""} 键 ${a.keys.join("/")}`).join("、")}` : ""}`
        + `${e.parentObjectNum !== undefined ? ` 父 #${e.parentObjectNum}` : ""}`
        + `${e.phoneme ? ` 发音：${e.phoneme}` : ""}`
        + `${e.phoneticAlphabet ? ` 发音字母表：${e.phoneticAlphabet}` : ""}`
        + `${e.associatedFiles !== undefined ? ` 关联文件 ${e.associatedFiles} 个` : ""}`
        + `${e.customKeys?.length ? ` 未识别键：${e.customKeys.join("、")}（只列名）` : ""}`
        + `${e.markedContent?.length ? ` MCID：${e.markedContent.map((m) => `${m.id}${m.streamObjectNum !== undefined ? `（流 #${m.streamObjectNum}）` : ""}`).join("、")}` : ""}`
        + `${e.objectRefs?.length ? ` 对象引用：${e.objectRefs.map((o) => o.objectNum).join("、")}` : ""}`));
    if (r.structureClassMap?.length) {
      lines.push(...capped(r.structureClassMap, (c) =>
        `- ClassMap 类 ${c.name}：${Object.entries(c.attributes).map(([k, v]) => `${k}=${v}`).join("、")}`
        + `${c.attributeObjects?.length ? ` 属性对象：${c.attributeObjects.map((a) => `${a.objectNum !== undefined ? `#${a.objectNum}` : "内嵌"}${a.owner ? ` 归属 ${a.owner}` : ""}${a.revision !== undefined ? ` 修订 ${a.revision}` : ""} 键 ${a.keys.join("/")}`).join("、")}` : ""}`));
    }
    if (r.structureParentTree.length) {
      lines.push(...capped(r.structureParentTree, (pt) =>
        `- ParentTree 键 ${pt.key}${pt.page ? `（第 ${pt.page} 页）` : ""}：`
        + pt.elements.map((el, i) => el === null ? `${i}:（空）`
          : `${i}:${el.type ?? "Unknown"}${el.objectNum !== undefined ? ` #${el.objectNum}` : ""}${el.inTree ? "" : "（未挂树）"}`).join("、")));
    }
    if (r.structureIdTree.length) {
      lines.push(...capped(r.structureIdTree, (it) =>
        `- IDTree ${it.id}：${it.type ?? "Unknown"}`
        + `${it.objectNum !== undefined ? ` #${it.objectNum}` : ""}`
        + `${it.page ? `（第 ${it.page} 页）` : ""}${it.inTree ? "" : "（未挂树）"}`));
    }
  }
  if (r.viewerPreferences || r.developerExtensions?.length
    || r.uriRoot || r.extensionsRoot
    || r.documentPartRoot
    || r.outputIntents.length || r.outputIntentsRoot
    || r.threads.length || r.threadsRoot
    || r.collection || r.documentSecurityStore || r.permissions.length
    || r.permissionsRoot || r.legalAttestations || r.requirements.length
    || r.requirementsRoot
    || r.pieceInfo.length || r.pieceInfoRoots.length
    || r.pagePieceInfo.length || r.spiderInfo
    || r.webCaptureIds.length || r.webCaptureUrls.length
    || r.namedAppearances.length || r.namedTemplates.length
    || r.namedPages.length || r.nameTreeCustomKeys?.length || r.catalogCustomKeys?.length
    || r.namesRoot || r.legacyDestsRoot || r.catalogRoot
    || r.associatedFilesRoot || r.openActionRoot
    || r.catalogAdditionalActionsRoot
    || r.namedRenditions.length || r.pageViewports.length
    || r.presentationSteps.length || r.alternatePresentations.length
    || r.pageDisplays.length || r.pageExtras.length
    || r.pageTreeNodes.length || r.pageContents.length
    || r.pageResources.length || r.pageAnnots.length
    || r.pageThumbs.length || r.pageProperties.length
    || r.containerProperties.length) {
    lines.push(``, `## 文档设置与输出意图/文章线索/作品集/安全存储/权限/法律声明/阅读器要求/应用私有数据/网页捕获（只列不应用不跟随）`);
    const vp = r.viewerPreferences;
    if (vp) {
      const parts: string[] = [];
      if (vp.objectNum !== undefined) parts.push(`对象 #${vp.objectNum}`);
      else if (vp.inline) parts.push("内嵌字典");
      if (vp.hideToolbar !== undefined) parts.push(`HideToolbar=${vp.hideToolbar}`);
      if (vp.hideMenubar !== undefined) parts.push(`HideMenubar=${vp.hideMenubar}`);
      if (vp.hideWindowUI !== undefined) parts.push(`HideWindowUI=${vp.hideWindowUI}`);
      if (vp.fitWindow !== undefined) parts.push(`FitWindow=${vp.fitWindow}`);
      if (vp.centerWindow !== undefined) parts.push(`CenterWindow=${vp.centerWindow}`);
      if (vp.displayDocTitle !== undefined) {
        parts.push(`DisplayDocTitle=${vp.displayDocTitle}`);
      }
      if (vp.nonFullScreenPageMode) {
        parts.push(`NonFullScreenPageMode=${vp.nonFullScreenPageMode}`);
      }
      if (vp.direction) parts.push(`Direction=${vp.direction}`);
      if (vp.viewArea) parts.push(`ViewArea=${vp.viewArea}`);
      if (vp.viewClip) parts.push(`ViewClip=${vp.viewClip}`);
      if (vp.printArea) parts.push(`PrintArea=${vp.printArea}`);
      if (vp.printClip) parts.push(`PrintClip=${vp.printClip}`);
      if (vp.printScaling) parts.push(`PrintScaling=${vp.printScaling}`);
      if (vp.duplex) parts.push(`Duplex=${vp.duplex}`);
      if (vp.pickTrayByPdfSize !== undefined) {
        parts.push(`PickTrayByPDFSize=${vp.pickTrayByPdfSize}`);
      }
      if (vp.printPageRange) {
        parts.push(`PrintPageRange=${vp.printPageRange.join(",")}`);
      }
      if (vp.numCopies !== undefined) parts.push(`NumCopies=${vp.numCopies}`);
      if (vp.custom) {
        for (const [k, v] of Object.entries(vp.custom)) parts.push(`${k}=${v}`);
      }
      const nameOnlyKeys = (vp.customKeys ?? []).filter(
        (k) => !(vp.custom && k in vp.custom));
      if (nameOnlyKeys.length) {
        parts.push(`未识别键：${nameOnlyKeys.join("、")}`);
      }
      lines.push(`- ViewerPreferences：${parts.join("、") || "（空）"}`);
    }
    if (r.uriRoot) {
      lines.push(`- URI 根${r.uriRoot.objectNum !== undefined ? ` #${r.uriRoot.objectNum}` : "（内嵌）"}`
        + `${r.uriBase ? ` 基址 ${r.uriBase}` : ""}`
        + `${r.uriRoot.customKeys?.length ? ` 未识别键：${r.uriRoot.customKeys.join("、")}` : ""}`
        + `（只列不打开）`);
    }
    if (r.extensionsRoot) {
      lines.push(`- 开发者扩展根${r.extensionsRoot.objectNum !== undefined ? ` #${r.extensionsRoot.objectNum}` : "（内嵌）"}`
        + ` 原始前缀 ${r.extensionsRoot.prefixCount} 个`
        + ` 实际列出 ${r.developerExtensions?.length ?? 0} 个（只列不应用）`);
    }
    lines.push(...capped(r.developerExtensions ?? [], (ext) =>
      `- 开发者扩展 ${ext.prefix}`
      + `${ext.objectNum !== undefined ? ` #${ext.objectNum}` : ext.inline ? "（内嵌）" : ""}`
      + `${ext.type ? ` 类型 ${ext.type}` : ""}`
      + `${ext.baseVersion ? ` 基础版本 ${ext.baseVersion}` : ""}`
      + `${ext.extensionLevel !== undefined ? ` 扩展级别 ${ext.extensionLevel}` : ""}`
      + `${ext.extensionRevision ? ` 修订 ${ext.extensionRevision}` : ""}`
      + `${ext.url ? ` URL ${ext.url}（只列不打开）` : ""}`
      + `${ext.customKeys?.length ? ` 未识别键：${ext.customKeys.join("、")}` : ""}`
      + `${ext.valueKind ? `（形态 ${ext.valueKind}，未读）` : ""}`));
    if (r.documentPartRoot) {
      const dpr = r.documentPartRoot;
      lines.push(`- 文档部件层级${dpr.objectNum !== undefined ? ` #${dpr.objectNum}` : ""}`
        + `${dpr.type ? ` 类型 ${dpr.type}` : ""}`
        + `${dpr.recordLevel !== undefined ? ` 记录层级 ${dpr.recordLevel}` : ""}`
        + `${dpr.nodeNames?.length ? ` 层级名：${dpr.nodeNames.join("、")}` : ""}`
        + ` 部件 ${dpr.parts.length} 个（只列不应用）`
        + `${dpr.customKeys?.length ? ` 未识别键：${dpr.customKeys.join("、")}` : ""}`);
      lines.push(...capped(dpr.parts, (part) =>
        `- 文档部件${"　".repeat(part.depth)}`
        + `${part.objectNum !== undefined ? ` #${part.objectNum}` : ""}`
        + `${part.type ? ` 类型 ${part.type}` : ""}`
        + `${part.startPage !== undefined ? ` 起始页 ${part.startPage}` : ""}`
        + `${part.endPage !== undefined ? ` 结束页 ${part.endPage}` : ""}`
        + `${part.pageChildren ? ` 直挂页 ${part.pageChildren} 页` : ""}`
        + `${part.metadata ? ` 元数据：${Object.entries(part.metadata).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
        + `${part.customKeys?.length ? ` 未识别键：${part.customKeys.join("、")}` : ""}`));
    }
    if (r.outputIntentsRoot) {
      lines.push(`- 输出意图根${r.outputIntentsRoot.objectNum !== undefined ? ` #${r.outputIntentsRoot.objectNum}` : "（内嵌）"}`
        + ` 原始 ${r.outputIntentsRoot.entryCount} 条`
        + ` 实际列出 ${r.outputIntents.length} 个`
        + badEntriesText(r.outputIntentsRoot.badEntryCount,
          r.outputIntentsRoot.badEntries)
        + `（只列不应用）`);
    }
    lines.push(...capped(r.outputIntents, (oi) =>
      `- 输出意图${oi.objectNum !== undefined ? ` #${oi.objectNum}` : oi.inline ? "（内嵌）" : ""}`
      + `${oi.type ? ` ${oi.type}` : ""}`
      + `${oi.subtype ? ` ${oi.subtype}` : ""}`
      + `${oi.outputConditionIdentifier ? ` 条件标识：${oi.outputConditionIdentifier}` : ""}`
      + `${oi.outputCondition ? ` 条件：${oi.outputCondition}` : ""}`
      + `${oi.registryName ? ` 注册表：${oi.registryName}` : ""}`
      + `${oi.info ? ` 说明：${oi.info}` : ""}`
      + `${oi.profileObjectNum !== undefined ? ` ICC #${oi.profileObjectNum}（${oi.profileBytes ?? "?"} 字节${oi.profileEncodedBytes !== undefined ? `，编码 ${oi.profileEncodedBytes} 字节` : ""}${oi.profileFilters?.length ? `，过滤器 ${oi.profileFilters.join("、")}` : ""}${oi.profileHasDecodeParms ? "，带解码参数" : ""}${oi.profileComponents ? `，${oi.profileComponents} 分量` : ""}${oi.profileAlternate ? `，备用 ${oi.profileAlternate}` : ""}${oi.profileCustomKeys?.length ? `，ICC 未识别键 ${oi.profileCustomKeys.join("、")}` : ""}；只列不导出）` : ""}`
      + `${oi.profileRefObjectNum !== undefined ? ` profile 引用 #${oi.profileRefObjectNum}（只列不解析）` : oi.profileRefInline ? " profile 引用（内嵌，只列不解析）" : ""}`
      + `${oi.customKeys?.length ? ` 未识别键 ${oi.customKeys.join("、")}` : ""}`));
    if (r.threadsRoot) {
      lines.push(`- 文章线索根${r.threadsRoot.objectNum !== undefined ? ` #${r.threadsRoot.objectNum}` : "（内嵌）"}`
        + ` 原始 ${r.threadsRoot.entryCount} 条`
        + ` 实际列出 ${r.threads.length} 条`
        + badEntriesText(r.threadsRoot.badEntryCount,
          r.threadsRoot.badEntries)
        + `（含未挂载 ${r.threadsRoot.unattachedCount} 条，只列不跟随）`);
    }
    for (const t of r.threads) {
      lines.push(
        `- 文章线索${t.objectNum !== undefined ? ` #${t.objectNum}` : t.inline ? "（内嵌）" : ""}`
        + `${t.type ? ` ${t.type}` : ""}`
        + `${t.title ? ` ${t.title}` : ""}`
        + `${t.author ? ` 作者：${t.author}` : ""}`
        + `${t.subject ? ` 主题：${t.subject}` : ""}`
        + ` bead ${t.beadCount} 个`
        + `${t.pages.length ? `，页 ${t.pages.join("、")}` : ""}`
        + `${t.infoCustomKeys?.length ? ` 信息未识别键 ${t.infoCustomKeys.join("、")}` : ""}`
        + `${t.customKeys?.length ? ` 未识别键 ${t.customKeys.join("、")}` : ""}`
        + `${t.unattached ? "（未挂 Catalog）" : ""}`
        + "（只列不跟随）");
      lines.push(...capped(t.beads, (b) =>
        `  - bead${b.objectNum !== undefined ? ` #${b.objectNum}` : b.inline ? "（内嵌）" : ""}`
        + `${b.type ? ` ${b.type}` : ""}`
        + `${b.page !== undefined ? ` 第 ${b.page} 页` : ""}`
        + `${b.pageObjectNum !== undefined ? ` 页对象 #${b.pageObjectNum}` : ""}`
        + `${b.rect ? ` 矩形 [${b.rect.join(" ")}]` : ""}`
        + `${b.threadObjectNum !== undefined ? ` 线索 #${b.threadObjectNum}` : ""}`
        + `${b.prevObjectNum !== undefined ? ` 前 #${b.prevObjectNum}` : ""}`
        + `${b.nextObjectNum !== undefined ? ` 后 #${b.nextObjectNum}` : ""}`
        + `${b.customKeys?.length ? ` 未识别键 ${b.customKeys.join("、")}` : ""}`));
    }
    if (r.collection) {
      const c = r.collection;
      lines.push(`- 作品集${c.objectNum !== undefined ? ` #${c.objectNum}` : "（内嵌）"}`
        + `${c.type ? ` ${c.type}` : ""}`
        + `${c.schemaFieldCount !== undefined ? ` Schema 原始 ${c.schemaFieldCount} 个字段${c.schemaObjectNum !== undefined ? `（#${c.schemaObjectNum}）` : c.schemaInline ? "（内嵌）" : ""}` : ""}`
        + `${c.view ? ` 视图 ${c.view}` : ""}`
        + `${c.initialDocument ? ` 初始条目：${c.initialDocument}` : ""}`
        + `${c.sortFields?.length ? ` 排序：${c.sortFields.map((f, i) => `${f}${c.sortAscending?.[i] === undefined ? "" : c.sortAscending[i] ? "↑" : "↓"}`).join("、")}` : ""}`
        + `${c.navigatorLayout ? ` 导航布局 ${c.navigatorLayout}` : ""}`
        + `${c.splitDirection ? ` 分隔 ${c.splitDirection}${c.splitPosition !== undefined ? ` ${c.splitPosition}%` : ""}` : ""}`
        + `${c.colors ? ` 颜色：${Object.entries(c.colors).map(([k, v]) => `${k}=[${v.join(" ")}]`).join("、")}` : ""}`
        + `${c.sortObjectNum !== undefined ? ` Sort #${c.sortObjectNum}` : c.sortInline ? " Sort 内嵌" : ""}`
        + `${c.navigatorObjectNum !== undefined ? ` Navigator #${c.navigatorObjectNum}` : c.navigatorInline ? " Navigator 内嵌" : ""}`
        + `${c.colorsObjectNum !== undefined ? ` Colors #${c.colorsObjectNum}` : c.colorsInline ? " Colors 内嵌" : ""}`
        + `${c.splitObjectNum !== undefined ? ` Split #${c.splitObjectNum}` : c.splitInline ? " Split 内嵌" : ""}`
        + `${c.customKeys?.length ? ` 未识别键：${c.customKeys.join("、")}（只列名）` : ""}`
        + `${c.sortCustomKeys?.length ? ` Sort 未识别键：${c.sortCustomKeys.join("、")}` : ""}`
        + `${c.navigatorCustomKeys?.length ? ` Navigator 未识别键：${c.navigatorCustomKeys.join("、")}` : ""}`
        + `${c.colorsCustomKeys?.length ? ` Colors 未识别键：${c.colorsCustomKeys.join("、")}` : ""}`
        + `${c.splitCustomKeys?.length ? ` Split 未识别键：${c.splitCustomKeys.join("、")}` : ""}`
        + "（只列不打开条目）");
      lines.push(...capped(c.schema, (f) =>
        `- 作品集字段 ${f.name}${f.objectNum !== undefined ? ` #${f.objectNum}` : f.inline ? "（内嵌）" : ""}${f.type ? ` [${f.type}]` : ""}`
        + `${f.displayName ? ` 显示名：${f.displayName}` : ""}`
        + `${f.order !== undefined ? ` 顺序 ${f.order}` : ""}`
        + `${f.visible !== undefined ? `（${f.visible ? "可见" : "隐藏"}）` : ""}`
        + `${f.customKeys?.length ? ` 未识别键：${f.customKeys.join("、")}（只列名）` : ""}`));
    }
    if (r.documentSecurityStore) {
      const d = r.documentSecurityStore;
      lines.push(`- DSS 安全存储${d.objectNum !== undefined ? ` #${d.objectNum}` : d.inline ? "（内嵌）" : ""}`
        + `${d.type ? ` [${d.type}]` : ""}：证书 ${d.certificates} 张（${d.certificateBytes} 字节`
        + `${d.certificateEntryCount !== undefined ? `，/Certs${d.certsObjectNum !== undefined ? ` #${d.certsObjectNum}` : d.certsInline ? "（内嵌）" : ""} 原始 ${d.certificateEntryCount} 条` : ""}）、`
        + `OCSP ${d.ocsps} 个（${d.ocspBytes} 字节`
        + `${d.ocspEntryCount !== undefined ? `，/OCSPs${d.ocspsObjectNum !== undefined ? ` #${d.ocspsObjectNum}` : d.ocspsInline ? "（内嵌）" : ""} 原始 ${d.ocspEntryCount} 条` : ""}）、`
        + `CRL ${d.crls} 个（${d.crlBytes} 字节`
        + `${d.crlEntryCount !== undefined ? `，/CRLs${d.crlsObjectNum !== undefined ? ` #${d.crlsObjectNum}` : d.crlsInline ? "（内嵌）" : ""} 原始 ${d.crlEntryCount} 条` : ""}）`
        + `${d.vriEntryCount !== undefined ? `，/VRI${d.vriObjectNum !== undefined ? ` #${d.vriObjectNum}` : d.vriInline ? "（内嵌）" : ""} 原始 ${d.vriEntryCount} 条` : ""}`
        + `${d.customKeys?.length ? `，未识别键：${d.customKeys.join("、")}（只列名）` : ""}`
        + `（只计数不导出不验证）`);
      lines.push(...capped(d.vri, (v) =>
        `- DSS VRI ${v.key}${v.objectNum !== undefined ? ` #${v.objectNum}` : v.inline ? "（内嵌）" : ""}：证书 ${v.certificates} 张`
        + `${v.certificateEntryCount !== undefined ? `（原始 ${v.certificateEntryCount} 条）` : ""}、OCSP ${v.ocsps} 个`
        + `${v.ocspEntryCount !== undefined ? `（原始 ${v.ocspEntryCount} 条）` : ""}、CRL ${v.crls} 个`
        + `${v.crlEntryCount !== undefined ? `（原始 ${v.crlEntryCount} 条）` : ""}`
        + `${v.updated ? ` 更新 ${v.updated}` : ""}`
        + `${v.timestampBytes !== undefined ? ` 时间戳${v.timestampObjectNum !== undefined ? ` #${v.timestampObjectNum}` : ""} ${v.timestampBytes} 字节（不导出）` : ""}`
        + `${v.customKeys?.length ? ` 未识别键：${v.customKeys.join("、")}（只列名）` : ""}`));
    }
    if (r.permissionsRoot) {
      const root = r.permissionsRoot;
      lines.push(`- 权限签名根${root.objectNum !== undefined ? ` #${root.objectNum}` : root.inline ? "（内嵌）" : ""}：原始 ${root.entryCount} 项（只列不验证不应用）`);
    }
    lines.push(...capped(r.permissions, (p) =>
      `- 权限签名 ${p.kind}${p.objectNum !== undefined ? ` #${p.objectNum}` : p.inline ? "（内嵌）" : ""}`
      + `${p.signerName ? ` 签署人：${p.signerName}` : ""}`
      + `${p.filter ? ` Filter ${p.filter}` : ""}`
      + `${p.subFilter ? ` SubFilter ${p.subFilter}` : ""}`
      + `${p.transformMethods?.length ? ` 变换：${p.transformMethods.join("、")}` : ""}`
      + `${p.transformVersion ? ` 版本 ${p.transformVersion}` : ""}`
      + `${p.docMdpLevel !== undefined ? ` 允许修改级别 ${p.docMdpLevel}` : ""}`
      + `${p.allowed ? ` 允许：${Object.entries(p.allowed).map(([k, v]) => `${k}=[${v.join(" ")}]`).join("、")}` : ""}`
      + `${p.message ? ` 提示：${p.message}` : ""}`
      + `${p.referenceEntryCount !== undefined ? ` Reference${p.referenceObjectNum !== undefined ? ` #${p.referenceObjectNum}` : ""} 原始 ${p.referenceEntryCount} 条` : ""}`
      + `${p.custom ? ` 其余：${Object.entries(p.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
      + `${p.customKeys?.length ? ` 未识别键：${p.customKeys.join("、")}（只列名）` : ""}`
      + `${p.referenceCustomKeys?.length ? ` Reference 未识别键：${p.referenceCustomKeys.join("、")}（只列名）` : ""}`
      + `${p.transformParamsCustomKeys?.length ? ` 变换参数未识别键：${p.transformParamsCustomKeys.join("、")}（只列名）` : ""}`
      + `（只列不验证不应用）`));
    if (r.legalAttestations) {
      const legal = r.legalAttestations;
      lines.push(`- 法律声明${legal.objectNum !== undefined ? ` #${legal.objectNum}` : legal.inline ? "（内嵌）" : ""}${legal.entryCount !== undefined ? `（原始 ${legal.entryCount} 键）` : ""}：${Object.entries(legal.counts).map(([k, v]) => `${k}=${v}`).join("、") || "（无计数）"}`
        + `${legal.attestation ? ` 声明：${legal.attestation}` : ""}`
        + `${legal.custom ? ` 其余：${Object.entries(legal.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
        + `${legal.customKeys?.length ? ` 未识别键：${legal.customKeys.join("、")}（只列名）` : ""}`
        + `（只列不核实）`);
    }
    if (r.requirementsRoot) {
      const root = r.requirementsRoot;
      lines.push(`- 阅读器要求根${root.objectNum !== undefined ? ` #${root.objectNum}` : "（内嵌数组）"}：原始 ${root.entryCount} 条（只列不满足）`);
    }
    lines.push(...capped(r.requirements, (req) =>
      `- 阅读器要求${req.type ? ` ${req.type}` : "（类型不明）"}${req.objectNum !== undefined ? ` #${req.objectNum}` : req.inline ? "（内嵌）" : ""}`
      + `${req.version ? ` 版本 ${req.version}` : ""}`
      + `${req.handlers?.length ? ` 处理器：${req.handlers.map((h) => h || "（无名）").join("、")}` : ""}`
      + `${req.hasAction ? "（带动作，只列不执行）" : ""}`
      + `${req.handlerEntryCount !== undefined ? ` RH${req.handlersObjectNum !== undefined ? ` #${req.handlersObjectNum}` : ""} 原始 ${req.handlerEntryCount} 条` : ""}`
      + `${req.custom ? ` 其余：${Object.entries(req.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
      + `${req.customKeys?.length ? ` 未识别键：${req.customKeys.join("、")}（只列名）` : ""}`
      + `${req.handlerCustomKeys?.length ? ` 处理器未识别键：${req.handlerCustomKeys.join("、")}（只列名）` : ""}`));
    lines.push(...capped(r.pieceInfoRoots, (root) =>
      `- ${root.page !== undefined ? `第 ${root.page} 页` : "Catalog"} 应用私有数据根`
      + `${root.objectNum !== undefined ? ` #${root.objectNum}` : "（内嵌）"}`
      + `：原始 ${root.applicationCount} 个应用、列出 ${root.listedCount} 个（只列不导出）`));
    lines.push(...capped(r.pieceInfo, (pi) =>
      `- 应用私有数据 ${pi.application}`
      + `${pi.objectNum !== undefined ? ` #${pi.objectNum}` : pi.inline ? "（内嵌）" : ""}`
      + `${pi.lastModified ? ` 最后修改：${pi.lastModified}` : ""}`
      + `${pi.hasPrivate ? ` 私有数据：有${pi.privateKind ? `（${pi.privateKind}${pi.privateObjectNum !== undefined ? ` #${pi.privateObjectNum}` : ""}${pi.privateBytes !== undefined ? `，${pi.privateBytes} 字节` : ""}；只列不导出）` : "（只列不导出）"}` : ""}`
      + `${pi.custom ? ` 其余：${Object.entries(pi.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
      + `${pi.customKeys?.length ? ` 未识别键：${pi.customKeys.join("、")}（只列名）` : ""}`));
    lines.push(...capped(r.pagePieceInfo, (pi) =>
      `- 第 ${pi.page} 页应用私有数据 ${pi.application}`
      + `${pi.objectNum !== undefined ? ` #${pi.objectNum}` : pi.inline ? "（内嵌）" : ""}`
      + `${pi.lastModified ? ` 最后修改：${pi.lastModified}` : ""}`
      + `${pi.hasPrivate ? ` 私有数据：有${pi.privateKind ? `（${pi.privateKind}${pi.privateObjectNum !== undefined ? ` #${pi.privateObjectNum}` : ""}${pi.privateBytes !== undefined ? `，${pi.privateBytes} 字节` : ""}；只列不导出）` : "（只列不导出）"}` : ""}`
      + `${pi.custom ? ` 其余：${Object.entries(pi.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
      + `${pi.customKeys?.length ? ` 未识别键：${pi.customKeys.join("、")}（只列名）` : ""}`));
    if (r.spiderInfo) {
      const spider = r.spiderInfo;
      lines.push(`- 网页捕获${spider.objectNum !== undefined ? ` #${spider.objectNum}` : spider.inline ? "（内嵌）" : ""}${spider.version ? ` 版本 ${spider.version}` : ""}`
        + ` 命令 ${spider.commands.length} 条`
        + `${spider.commandCount !== undefined ? `（C${spider.commandsObjectNum !== undefined ? ` #${spider.commandsObjectNum}` : "（内嵌数组）"} 原始 ${spider.commandCount} 条）` : ""}`
        + `（只列不抓取）`
        + `${spider.custom ? ` 其余：${Object.entries(spider.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
        + `${spider.customKeys?.length ? ` 未识别键：${spider.customKeys.join("、")}（只列名）` : ""}`);
      lines.push(...capped(spider.commands, (cmd) =>
        `- 网页捕获命令${cmd.objectNum !== undefined ? ` #${cmd.objectNum}` : cmd.inline ? "（内嵌）" : ""}`
        + `${cmd.url ? ` ${cmd.url}` : "（URL 不明）"}`
        + `${cmd.levels !== undefined ? ` 层级 ${cmd.levels}` : ""}`
        + `${cmd.flags !== undefined ? ` 标志 ${cmd.flags}` : ""}`
        + `${cmd.contentType ? ` 内容类型 ${cmd.contentType}` : ""}`
        + `${cmd.hasPostData ? ` POST 数据 ${cmd.postDataChars ?? "?"} 字（不导出）` : ""}`
        + `${cmd.hasHeaders ? ` 请求头 ${cmd.headersChars ?? "?"} 字（不导出）` : ""}`
        + `${cmd.custom ? ` 其余：${Object.entries(cmd.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
        + `${cmd.customKeys?.length ? ` 未识别键：${cmd.customKeys.join("、")}（只列名）` : ""}`));
    }
    const captureLine = (
      label: string,
      e: { key: string; pages?: number[]; values?: string[];
        objectNums?: number[]; otherItems?: number; valueKind?: string },
    ): string => `- ${label} ${e.key}`
      + `${e.pages?.length ? ` 页 ${e.pages.join("、")}` : ""}`
      + `${e.values?.length ? ` 值：${e.values.join("、")}` : ""}`
      + `${e.objectNums?.length ? ` 对象 ${e.objectNums.map((n) => `#${n}`).join("、")}` : ""}`
      + `${e.otherItems ? ` 其余形态 ${e.otherItems} 项（只计数）` : ""}`
      + `${e.valueKind ? ` 值形态 ${e.valueKind}（不展开）` : ""}`
      + `（只列不抓取）`;
    lines.push(...capped(r.webCaptureIds,
      (e) => captureLine("网页捕获内容集 IDS", e)));
    lines.push(...capped(r.webCaptureUrls,
      (e) => captureLine("网页捕获内容集 URLS", e)));
    lines.push(...capped(r.namedAppearances, (e) =>
      `- 命名外观 ${e.key}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
      + `${e.subtype ? ` ${e.subtype}` : ""}`
      + `${e.bbox ? ` BBox [${e.bbox.join(" ")}]` : ""}`
      + `${e.matrix ? ` Matrix [${e.matrix.join(" ")}]` : ""}`
      + `${e.bytes !== undefined ? ` ${e.bytes} 字节` : ""}`
      + `${e.valueKind ? ` 值形态 ${e.valueKind}（不展开）` : ""}`
      + `（只列不渲染）`));
    lines.push(...capped(r.namedTemplates, (e) =>
      `- 命名模板 ${e.key}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
      + `${e.page ? ` 第 ${e.page} 页` : ""}`
      + `${e.type ? ` ${e.type}` : ""}`
      + `${e.valueKind ? ` 值形态 ${e.valueKind}（不展开）` : ""}`
      + `（只列不实例化）`));
    lines.push(...capped(r.namedPages, (e) =>
      `- 命名页 ${e.key}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
      + `${e.page ? ` 第 ${e.page} 页` : ""}`
      + `${e.type ? ` ${e.type}` : ""}`
      + `${e.valueKind ? ` 值形态 ${e.valueKind}（不展开）` : ""}`
      + `（只列不跳转）`));
    if (r.nameTreeCustomKeys?.length) {
      lines.push(`- 未识别名字树键（只列名不列值）：`
        + r.nameTreeCustomKeys.join("、"));
    }
    if (r.namesRoot) {
      lines.push(`- 名字树根${r.namesRoot.objectNum !== undefined ? ` #${r.namesRoot.objectNum}` : "（内嵌）"}`
        + ` 原始 ${r.namesRoot.treeCount} 棵`
        + ` 实际列出 ${r.namesRoot.trees.length} 棵`
        + `${r.namesRoot.trees.length ? `：${r.namesRoot.trees.map((t) => `${t.key}${t.objectNum !== undefined ? ` #${t.objectNum}` : "（内嵌）"}${t.known ? "" : "（未识别，只列名）"}`).join("、")}` : ""}`
        + `（只列不应用）`);
    }
    if (r.legacyDestsRoot) {
      lines.push(`- 旧式命名目标根${r.legacyDestsRoot.objectNum !== undefined ? ` #${r.legacyDestsRoot.objectNum}` : "（内嵌）"}`
        + ` 原始 ${r.legacyDestsRoot.entryCount} 条（只列不跳转）`);
    }
    if (r.catalogRoot) {
      const cr = r.catalogRoot;
      lines.push(`- Catalog 根 #${cr.objectNum}`
        + `${cr.type ? ` 类型 ${cr.type}` : ""}`
        + ` 键 ${cr.keyCount} 个（已知 ${cr.knownKeyCount}、未识别 ${cr.customKeyCount}）`
        + `${cr.presentKeys.length ? ` 在场：${cr.presentKeys.join("、")}` : ""}`
        + `${cr.catalogCount > 1 ? ` Catalog 对象共 ${cr.catalogCount} 个，其余 ${(cr.otherObjectNums ?? []).map((n) => `#${n}`).join("、")} 未读` : ""}`
        + `（只列不应用）`);
    }
    if (r.associatedFilesRoot) {
      lines.push(`- 关联文件根${r.associatedFilesRoot.objectNum !== undefined ? ` #${r.associatedFilesRoot.objectNum}` : "（内嵌）"}`
        + ` 原始 ${r.associatedFilesRoot.entryCount} 条（只列不打开）`);
    }
    if (r.openActionRoot) {
      const oa = r.openActionRoot;
      lines.push(`- 打开动作根${oa.objectNum !== undefined ? ` #${oa.objectNum}` : "（内嵌）"}`
        + ` 形态 ${oa.valueKind === "dict" ? "动作字典" : "目标数组"}`
        + `${oa.actionType ? ` 类型 ${oa.actionType}` : ""}`
        + ` ${oa.count} 项（只列不执行不跳转）`);
    }
    if (r.catalogAdditionalActionsRoot) {
      const aa = r.catalogAdditionalActionsRoot;
      lines.push(`- Catalog 附加动作根${aa.objectNum !== undefined ? ` #${aa.objectNum}` : "（内嵌）"}`
        + ` 原始触发 ${aa.triggerCount} 个`
        + ` 实际列出 ${aa.triggers.length} 个`
        + `${aa.triggers.length ? `：${aa.triggers.join("、")}` : ""}`
        + `${aa.customKeys?.length ? `（未知触发只列名：${aa.customKeys.join("、")}）` : ""}`
        + `（只列不执行）`);
    }
    if (r.catalogCustomKeys?.length) {
      lines.push(...capped(r.catalogCustomKeys, (e) =>
        `- Catalog 未识别键 /${e.key} 值形态 ${e.valueKind}`
        + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
        + `${e.count !== undefined ? ` ${e.count} 项` : ""}`
        + `（只列名不列值）`));
    }
    lines.push(...capped(r.namedRenditions, (e) =>
      `- 命名呈现 ${e.key}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
      + `${e.subtype ? ` ${e.subtype}` : ""}`
      + `${e.name ? ` ${e.name}` : ""}`
      + `${e.hasMediaClip ? "（含媒体剪辑，只列不播放）" : "（只列不播放）"}`
      + `${e.valueKind ? ` 值形态 ${e.valueKind}（不展开）` : ""}`));
    lines.push(...capped(r.pageViewports, (e) =>
      `- 第 ${e.page} 页视口${e.name ? ` ${e.name}` : ""}`
      + `${e.bbox ? ` BBox [${e.bbox.join(" ")}]` : ""}`
      + `${e.hasMeasure ? ` 测量${e.measureSubtype ? ` ${e.measureSubtype}` : ""}`
        + `${e.measure?.scale ? ` 比例 ${e.measure.scale}` : ""}`
        + `${e.measure?.distanceFormats?.length ? ` 距离格式 ${e.measure.distanceFormats.length} 条${e.measure.distanceFormats[0]?.unitLabel ? `（${e.measure.distanceFormats[0].unitLabel}）` : ""}` : ""}`
        + `${e.measure?.geographicCoordinateSystem?.epsg !== undefined ? ` EPSG ${e.measure.geographicCoordinateSystem.epsg}` : ""}`
        + `${e.measure?.geoPoints?.length ? ` 地理点 ${e.measure.geoPoints.length / 2} 个` : ""}`
        + `（只列不换算不投影）` : ""}`
      + `${e.custom ? ` 其余：${Object.entries(e.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`));
    lines.push(...capped(r.presentationSteps, (e) =>
      `- 第 ${e.page} 页演示步骤`
      + `${e.duration !== undefined ? ` 时长 ${e.duration}` : ""}`
      + `${e.hasNextAction ? ` 下一步动作${e.nextActionType ? ` ${e.nextActionType}` : ""}` : ""}`
      + `${e.hasPrevAction ? ` 上一步动作${e.prevActionType ? ` ${e.prevActionType}` : ""}` : ""}`
      + `${e.custom ? ` 其余：${Object.entries(e.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
      + `（只列不播放不执行）`));
    lines.push(...capped(r.alternatePresentations, (e) =>
      `- 命名备选呈现 ${e.key}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
      + `${e.type ? ` ${e.type}` : ""}`
      + `${e.subtype ? ` ${e.subtype}` : ""}`
      + `${e.name ? ` ${e.name}` : ""}`
      + `${e.hasPresentationSteps ? "（含演示步骤，只列不播放）" : "（只列不播放）"}`
      + `${e.valueKind ? ` 值形态 ${e.valueKind}（不展开）` : ""}`));
    lines.push(...capped(r.pageDisplays, (e) =>
      `- 第 ${e.page} 页显示设置`
      + `${e.tabs ? ` Tabs ${e.tabs}` : ""}`
      + `${e.duration !== undefined ? ` 时长 ${e.duration}` : ""}`
      + `${e.transition ? ` 过渡${e.transition.style ? ` ${e.transition.style}` : ""}${e.transition.duration !== undefined ? ` ${e.transition.duration}s` : ""}${e.transition.dimension ? ` 维度 ${e.transition.dimension}` : ""}${e.transition.motion ? ` 运动 ${e.transition.motion}` : ""}${e.transition.direction !== undefined ? ` 方向 ${e.transition.direction}` : ""}${e.transition.scale !== undefined ? ` 缩放 ${e.transition.scale}` : ""}${e.transition.custom ? ` 其余：${Object.entries(e.transition.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}` : ""}`
      + `（只列不应用不播放）`));
    lines.push(...capped(r.pageExtras, (e) =>
      `- 第 ${e.page} 页其余页键`
      + `${e.group ? ` 透明度组${e.group.subtype ? ` ${e.group.subtype}` : ""}${e.group.colorSpace ? ` ${e.group.colorSpace}` : ""}${e.group.isolated !== undefined ? ` 孤立=${e.group.isolated}` : ""}${e.group.knockout !== undefined ? ` 镂空=${e.group.knockout}` : ""}${e.group.custom ? ` 其余：${Object.entries(e.group.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}` : ""}`
      + `${e.separationInfo ? ` 分色${e.separationInfo.pages?.length ? ` 页 ${e.separationInfo.pages.join("、")}` : ""}${e.separationInfo.deviceColorant ? ` 色剂 ${e.separationInfo.deviceColorant}` : ""}${e.separationInfo.custom ? ` 其余：${Object.entries(e.separationInfo.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}` : ""}`
      + `${e.templateInstantiated ? ` 模板 ${e.templateInstantiated}` : ""}`
      + `${e.id ? ` ID ${e.id}` : ""}`
      + `${e.preferredZoom !== undefined ? ` 首选缩放 ${e.preferredZoom}` : ""}`
      + `${e.lastModified ? ` 最后修改：${e.lastModified}` : ""}`
      + `${e.metadataObjectNum !== undefined ? ` 页元数据 #${e.metadataObjectNum}（${e.metadataBytes ?? "?"} 字节，只列不导出）` : ""}`
      + `${e.beadCount !== undefined ? ` 文章珠 ${e.beadCount} 个` : ""}`
      + `${e.associatedFileCount !== undefined ? ` 关联文件 ${e.associatedFileCount} 个` : ""}`
      + `${e.outputIntentCount !== undefined ? ` 页输出意图 ${e.outputIntentCount} 个` : ""}`
      + `${e.boxColorInfo?.length ? ` 框线 ${e.boxColorInfo.map((b) => `${b.box}${b.color ? ` 颜色 ${b.color.join(",")}` : ""}${b.width !== undefined ? ` 宽 ${b.width}` : ""}${b.style ? ` 样式 ${b.style}` : ""}${b.dash ? ` 虚线 ${b.dash.join(",")}` : ""}${b.custom ? ` 其余：${Object.entries(b.custom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`).join("；")}` : ""}`
      + `${e.boxColorInfoCustom ? ` 框线其余：${Object.entries(e.boxColorInfoCustom).map(([k, v]) => `${k}=${v}`).join("、")}` : ""}`
      + `${e.structParents !== undefined ? ` 结构父键 ${e.structParents}` : ""}`
      + `${e.customKeys?.length ? ` 未识别键（只列名不列值）：${e.customKeys.map((c) => `/${c.key} ${c.valueKind}${c.objectNum !== undefined ? ` #${c.objectNum}` : ""}${c.count !== undefined ? ` ${c.count} 项` : ""}`).join("、")}` : ""}`
      + `（只列不应用）`));
    lines.push(...capped(r.pageTreeNodes, (e) =>
      `- 页树节点${e.objectNum !== undefined ? ` #${e.objectNum}` : "（内嵌）"}`
      + ` 深度 ${e.depth} 子项 ${e.kidCount} 个`
      + `${e.declaredCount !== undefined ? ` 声明 ${e.declaredCount} 页` : ""}`
      + ` 实际叶子 ${e.leafCount} 页`
      + `${e.firstPage !== undefined ? ` 第 ${e.firstPage}–${e.lastPage} 页` : ""}`
      + `${e.inherited?.length ? ` 可继承键 ${e.inherited.join("、")}` : ""}`
      + `${e.customKeys?.length ? ` 未识别键（只列名不列值）：${e.customKeys.map((c) => `/${c.key} ${c.valueKind}${c.objectNum !== undefined ? ` #${c.objectNum}` : ""}${c.count !== undefined ? ` ${c.count} 项` : ""}`).join("、")}` : ""}`
      + `（只列不应用）`));
    lines.push(...capped(r.pageContents, (e) =>
      `- 第 ${e.page} 页内容流 ${e.streams.length} 条`
      + `${e.totalEncodedBytes !== undefined ? `（共 ${e.totalEncodedBytes} 字节）` : ""}`
      + `${e.streams.length ? `：${e.streams.map((st) => `${st.objectNum !== undefined ? `#${st.objectNum}` : "（非引用）"}${st.encodedBytes !== undefined ? ` ${st.encodedBytes} 字节` : ""}${st.filters?.length ? ` ${st.filters.join("+")}` : ""}${st.hasDecodeParms ? " 含解码参数" : ""}${st.sharedPages?.length ? ` 与第 ${st.sharedPages.filter((p) => p !== e.page).join("、")} 页共享` : ""}`).join("；")}` : ""}`
      + `（只列不解码）`));
    lines.push(...capped(r.pageResources, (e) =>
      `- 第 ${e.page} 页资源字典`
      + `${e.source === "own" ? " 本页" : e.source === "inherited" ? ` 继承自 #${e.sourceObjectNum}` : " 无"}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : ""}`
      + `${e.sharedPages?.length ? ` 与第 ${e.sharedPages.filter((p) => p !== e.page).join("、")} 页共享` : ""}`
      + `${e.procSet?.length ? ` ProcSet ${e.procSet.join("、")}` : ""}`
      + `${e.categories.length ? `：${e.categories.map((c) => `${c.category} ${c.total} 个${c.names.length ? `（${c.names.join("、")}${c.total > c.names.length ? "…" : ""}）` : ""}`).join("；")}` : ""}`
      + `${e.customKeys?.length ? ` 未识别键（只列名不列值）：${e.customKeys.map((c) => `/${c.key} ${c.valueKind}${c.objectNum !== undefined ? ` #${c.objectNum}` : ""}${c.count !== undefined ? ` ${c.count} 项` : ""}`).join("、")}` : ""}`
      + `（只列不应用不渲染）`));
    lines.push(...capped(r.pageAnnots, (e) =>
      `- 第 ${e.page} 页批注数组 ${e.total} 条`
      + `${e.arrayObjectNum !== undefined ? ` 数组 #${e.arrayObjectNum}` : ""}`
      + `${e.sharedArrayPages?.length ? ` 与第 ${e.sharedArrayPages.filter((p) => p !== e.page).join("、")} 页共享数组` : ""}`
      + `${e.annotations.length ? `：${e.annotations.map((a) => `${a.objectNum !== undefined ? `#${a.objectNum}` : a.inline ? "（内嵌）" : "（坏条目）"}${a.subtype ? ` ${a.subtype}` : ""}${a.duplicate ? "（本页重复）" : ""}${a.sharedPages?.length ? ` 与第 ${a.sharedPages.filter((p) => p !== e.page).join("、")} 页共享` : ""}`).join("；")}${e.total > e.annotations.length ? "…" : ""}` : ""}`
      + `（只列不应用不渲染）`));
    lines.push(...capped(r.pageThumbs, (e) =>
      `- 第 ${e.page} 页缩略图`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : e.inline ? "（内嵌）" : ""}`
      + `${e.sharedPages?.length ? ` 与第 ${e.sharedPages.filter((pg) => pg !== e.page).join("、")} 页共享` : ""}`
      + `${e.subtype ? ` ${e.subtype}` : ""}`
      + `${e.width !== undefined && e.height !== undefined ? ` ${e.width}×${e.height}` : ""}`
      + `${e.bitsPerComponent !== undefined ? ` ${e.bitsPerComponent} 位` : ""}`
      + `${e.colorSpace ? ` ${e.colorSpace}` : ""}`
      + `${e.filters?.length ? ` ${e.filters.join("+")}` : ""}`
      + `${e.encodedBytes !== undefined ? ` ${e.encodedBytes} 字节` : ""}`
      + `${e.imageMask !== undefined ? ` ImageMask=${e.imageMask}` : ""}`
      + `（只列不解码不导出）`));
    lines.push(...capped(r.pageProperties, (e) =>
      `- 第 ${e.page} 页属性表 ${e.total} 条`
      + `${e.source === "inherited" ? `（资源继承自 #${e.sourceObjectNum}）` : ""}`
      + `${e.properties.length ? `：${e.properties.map((p) => `/${p.name}${p.objectNum !== undefined ? ` #${p.objectNum}` : p.inline ? "（内嵌）" : ""}${p.type ? ` ${p.type}` : ""}${p.subtype ? `/${p.subtype}` : ""}${p.layerName ? ` 图层「${p.layerName}」` : ""}${p.ocgCount !== undefined ? ` ${p.ocgCount} 个图层` : ""}${p.ocObjectNum !== undefined ? ` OC #${p.ocObjectNum}${p.ocType ? ` ${p.ocType}` : ""}` : ""}${p.alt ? ` Alt「${p.alt}」` : ""}${p.actualText ? ` ActualText「${p.actualText}」` : ""}${p.expansion ? ` E「${p.expansion}」` : ""}${p.lang ? ` Lang ${p.lang}` : ""}${p.bbox ? ` BBox ${p.bbox.join(" ")}` : ""}${p.attached?.length ? ` Attached ${p.attached.join("、")}` : ""}${p.mcid !== undefined ? ` MCID ${p.mcid}` : ""}${p.sharedPages?.length ? ` 与第 ${p.sharedPages.filter((pg) => pg !== e.page).join("、")} 页共享` : ""}${p.customKeys?.length ? ` 未识别键（只列名）：${p.customKeys.map((k) => `/${k}`).join("、")}` : ""}`).join("；")}${e.total > e.properties.length ? "…" : ""}` : ""}`
      + `（只列不应用）`));
    lines.push(...capped(r.containerProperties, (e) =>
      `- ${e.page !== undefined ? `第 ${e.page} 页` : ""}`
      + `${e.container === "form" ? `Form XObject${e.name ? ` /${e.name}` : ""}` : e.container === "pattern" ? `图案${e.name ? ` /${e.name}` : ""}` : e.container === "annotation-appearance" ? `批注外观 ${e.appearance ?? ""}${e.appearanceState ? `/${e.appearanceState}` : ""}` : "AcroForm 默认资源"}`
      + `${e.objectNum !== undefined ? ` #${e.objectNum}` : e.inline ? "（内嵌）" : ""}`
      + `${e.annotation && e.container !== "annotation-appearance" ? "（批注外观内）" : ""}`
      + `${e.acroForm && e.container !== "acroForm" ? "（AcroForm 默认资源内）" : ""}`
      + `属性表 ${e.total} 条`
      + `${e.properties.length ? `：${e.properties.map((p) => `/${p.name}${p.objectNum !== undefined ? ` #${p.objectNum}` : p.inline ? "（内嵌）" : ""}${p.type ? ` ${p.type}` : ""}${p.subtype ? `/${p.subtype}` : ""}${p.layerName ? ` 图层「${p.layerName}」` : ""}${p.ocgCount !== undefined ? ` ${p.ocgCount} 个图层` : ""}${p.ocObjectNum !== undefined ? ` OC #${p.ocObjectNum}${p.ocType ? ` ${p.ocType}` : ""}` : ""}${p.alt ? ` Alt「${p.alt}」` : ""}${p.actualText ? ` ActualText「${p.actualText}」` : ""}${p.expansion ? ` E「${p.expansion}」` : ""}${p.lang ? ` Lang ${p.lang}` : ""}${p.bbox ? ` BBox ${p.bbox.join(" ")}` : ""}${p.attached?.length ? ` Attached ${p.attached.join("、")}` : ""}${p.mcid !== undefined ? ` MCID ${p.mcid}` : ""}${p.customKeys?.length ? ` 未识别键（只列名）：${p.customKeys.map((k) => `/${k}`).join("、")}` : ""}`).join("；")}${e.total > e.properties.length ? "…" : ""}` : ""}`
      + `（只列不应用）`));
  }
  if (r.xfaPackets.length) {
    lines.push(``, `## XFA 包（只列不解析其余包）`, ...capped(r.xfaPackets, (f) =>
      `- ${f.singleStream ? "整份 XDP（单流）" : f.name ?? "（无名包）"}`
      + `${f.objectNum !== undefined ? ` #${f.objectNum}` : ""}`
      + `${f.duplicate ? "（重复，解析认先到者）" : ""}`
      + `${f.bytes !== undefined ? ` ${f.bytes} 字节` : ""}`
      + `${f.encodedBytes !== undefined ? `，编码 ${f.encodedBytes} 字节` : ""}`
      + `${f.filters?.length ? `，过滤器 ${f.filters.join("、")}` : ""}`
      + `${f.hasDecodeParms ? "，带解码参数" : ""}`
      + `${f.bom ? `，BOM ${f.bom}` : ""}`
      + `${f.rootElement ? `，根元素 ${f.rootElement}` : ""}`
      + `${f.childElements?.length ? `，内含 ${f.childElements.join("、")}` : ""}`
      + `${f.customKeys?.length ? `，未识别键（只列名）：${f.customKeys.map((k) => `/${k}`).join("、")}` : ""}`));
  }
  if (r.xfaFields.length) {
    lines.push(``, `## XFA 数据集字段`, ...capped(r.xfaFields, (f) =>
      `- ${f.name} = ${f.value || "（空）"}`));
  }
  if (r.xfaTemplateFields.length) {
    lines.push(``, `## XFA 模板字段`, ...capped(r.xfaTemplateFields, (f) =>
      `- ${f.name} [${f.type}]${f.caption ? ` ${f.caption}` : ""}`
      + `${f.required ? "（必填）" : ""}${f.access === "readOnly" ? "（只读）" : ""}`
      + `${f.presence && f.presence !== "visible" ? `（${f.presence}）` : ""}`
      + `${f.options?.length ? ` 选项：${f.options.join("、")}` : ""}`
      + `${f.validation?.length ? ` 校验：${f.validation.join("；")}` : ""}`));
  }
  if (r.xfaSubforms.length) {
    lines.push(``, `## XFA 子表单`, ...capped(r.xfaSubforms, (f) =>
      `- ${f.name}${f.occur ? `（重复 ${f.occur}）` : ""}`
      + `${f.layout ? ` [${f.layout}]` : ""}`
      + `${f.presence && f.presence !== "visible" ? `（${f.presence}）` : ""}`
      + ` 字段 ${f.fieldCount}、子表单 ${f.subformCount}`));
  }
  if (r.xfaScripts.length) {
    lines.push(``, `## XFA 脚本/事件（只列不执行）`, ...capped(r.xfaScripts, (f) =>
      `- ${f.owner} [${f.kind}${f.activity ? `:${f.activity}` : ""}]`
      + `${f.name ? ` ${f.name}` : ""}${f.contentType ? ` (${f.contentType})` : ""}`
      + `${f.ref ? ` ref=${f.ref}` : ""}（${f.textLength} 字）`
      + `${f.text ? `：${f.text}` : ""}`));
  }
  {
    const fs = r.fileStructure;
    lines.push(``, `## 文件结构（只列不修复不重写）`,
      `- 字节数：${fs.fileBytes}，头偏移：${fs.headerOffset}，二进制注释：${fs.binaryComment ? "有" : "无"}`,
      `- %%EOF 标记：${fs.eofMarkers} 个，增量更新：${fs.incrementalUpdates} 次（按行首 %%EOF 推导）`,
      `- startxref：${fs.startxrefCount} 次${fs.lastStartxref !== undefined ? `，最后一个 ${fs.lastStartxref}` : ""}`);
    if (fs.trailerSize !== undefined) lines.push(`- trailer Size：${fs.trailerSize}`);
    if (fs.trailerId) {
      lines.push(`- trailer ID：永久 ${fs.trailerId[0]}，当前 ${fs.trailerId[1]}`);
    }
    if (fs.rootObjectNum !== undefined) lines.push(`- trailer Root：#${fs.rootObjectNum}`);
    if (fs.infoObjectNum !== undefined) lines.push(`- trailer Info：#${fs.infoObjectNum}（只列不打开）`);
    if (fs.prevOffset !== undefined) lines.push(`- trailer Prev：上一 xref 段偏移 ${fs.prevOffset}`);
    if (fs.xrefStmOffset !== undefined) lines.push(`- trailer XRefStm：混合文件补充 xref 流偏移 ${fs.xrefStmOffset}`);
    if (fs.trailerCustomKeys?.length) {
      lines.push(`- trailer 未识别键：${fs.trailerCustomKeys.join("、")}（只列名不列值）`);
    }
    for (const s of r.xrefSectionDetails) {
      const mismatchLabel = (m: NonNullable<typeof s.mismatches>[number]): string =>
        `#${m.num} ${m.reason === "offset-no-object"
          ? `偏移 ${m.field2} 处无对象`
          : m.reason === "offset-object-mismatch"
            ? `偏移 ${m.field2} 处为 #${m.foundNum} 代 ${m.foundGeneration}`
            : m.reason === "objstm-unavailable"
              ? `ObjStm #${m.field2} 不可用`
              : `ObjStm #${m.field2} 内序号 ${m.field3} 对不上`}`;
      lines.push(`- xref 第 ${s.order} 段：`
        + `${s.kind === "table" ? "表"
          : s.kind === "stream" ? "流"
            : s.kind === "cycle" ? "成环未继续"
              : s.kind === "section-limit" ? "段数超上限未继续"
                : "未能解析"}`
        + `${s.duplicateOfOrder !== undefined
          ? `（与第 ${s.duplicateOfOrder} 段偏移重复）` : ""}`
        + `${s.supplement ? "（/XRefStm 补充段）" : ""}`
        + `，偏移 ${s.offset}`
        + `${s.declaredOffset !== undefined ? `（声明 ${s.declaredOffset}，平移修复）` : ""}`
        + `${s.objectNum !== undefined ? `，对象 #${s.objectNum}` : ""}`
        + `，条目 ${s.entryCount}（free ${s.freeEntries}，在用 ${s.inUseEntries}，压缩 ${s.compressedEntries}）`
        + `，子段 ${s.subsectionCount} 个`
        + `${s.subsections.length ? `（${s.subsections.map((x) => `${x.first}+${x.count}`).join("、")}${s.subsectionCount > s.subsections.length ? `，只列前 ${s.subsections.length} 个` : ""}）` : ""}`
        + `${s.widths ? `，/W ${s.widths.join("/")}` : ""}`
        + `${s.trailerSize !== undefined ? `，Size ${s.trailerSize}` : ""}`
        + `${s.prevOffset !== undefined ? `，Prev ${s.prevOffset}` : ""}`
        + `${s.xrefStmOffset !== undefined ? `，XRefStm ${s.xrefStmOffset}` : ""}`
        + `${s.rootObjectNum !== undefined ? `，Root #${s.rootObjectNum}` : ""}`
        + `${s.infoObjectNum !== undefined ? `，Info #${s.infoObjectNum}` : ""}`
        + `${s.mismatchCount !== undefined
          ? `，对不上 ${s.mismatchCount} 个`
            + `（${(s.mismatches ?? []).map(mismatchLabel).join("、")}`
            + `${s.mismatchCount > (s.mismatches?.length ?? 0)
              ? `，只列前 ${s.mismatches?.length} 个` : ""}）`
          : ""}`
        + `${s.shadowedMismatchCount !== undefined
          ? `，被覆盖对不上 ${s.shadowedMismatchCount} 个`
            + `（${(s.shadowedMismatches ?? []).map((m) =>
              `${mismatchLabel(m)}，被第 ${m.shadowedByOrder} 段覆盖`)
              .join("、")}`
            + `${s.shadowedMismatchCount
              > (s.shadowedMismatches?.length ?? 0)
              ? `，只列前 ${s.shadowedMismatches?.length} 个` : ""}）`
          : ""}`
        + `${s.shadowedCount !== undefined
          ? `，被覆盖共 ${s.shadowedCount} 个`
            + `（free ${s.shadowedFreeCount ?? 0} 个`
            + `${s.shadowedFreeCount
              ? `（${(s.shadowedFrees ?? []).map((m) =>
                `#${m.num} free 下一号 ${m.field2} 代 ${m.field3}`
                + `，被第 ${m.shadowedByOrder} 段覆盖`).join("、")}`
                + `${s.shadowedFreeCount
                  > (s.shadowedFrees?.length ?? 0)
                  ? `，只列前 ${s.shadowedFrees?.length} 个` : ""}）`
              : ""}`
            + `，对得上 ${s.shadowedMatchCount ?? 0} 个`
            + `${s.shadowedMatchCount
              ? `（${(s.shadowedMatches ?? []).map((m) =>
                `#${m.num} ${m.match === "exact"
                  ? `偏移 ${m.field2} 对上`
                  : m.match === "group-shift"
                    ? `偏移 ${m.field2} 分组平移对上`
                    : `ObjStm #${m.field2} 内序号 ${m.field3} 对上`}`
                + `，被第 ${m.shadowedByOrder} 段覆盖`).join("、")}`
                + `${s.shadowedMatchCount
                  > (s.shadowedMatches?.length ?? 0)
                  ? `，只列前 ${s.shadowedMatches?.length} 个` : ""}）`
              : ""}`
            + `，对不上 ${s.shadowedMismatchCount ?? 0} 个）`
          : ""}`
        + `（只列不修复）`);
    }
    {
      const inv = r.objectInventory;
      lines.push(`- 对象清单：选中 ${inv.selectedObjects} 个`
        + `（${inv.source === "xref" ? "xref 定位" : "全文件扫描"}），`
        + `文件出现 ${inv.occurrences} 次，被取代 ${inv.supersededOccurrences} 次`
        + `，流对象 ${inv.streamObjects} 个，压缩对象 ${inv.selectedCompressedObjects} 个`
        + `，ObjStm ${inv.objectStreamObjects} 个，XRef 流 ${inv.xrefStreamObjects} 个`
        + `${inv.highestObjectNum !== undefined ? `，最高号 #${inv.highestObjectNum}` : ""}`
        + `${inv.maxGeneration !== undefined ? `，最高代号 ${inv.maxGeneration}` : ""}`
        + `，号段内未选中 ${inv.missingObjectNums} 号`
        + `${inv.missingWithinTrailerSize !== undefined ? `，trailer Size 内未选中 ${inv.missingWithinTrailerSize} 号` : ""}`
        + `，带 /Type ${inv.typedObjects} 个（只列不修复）`);
      if (inv.typeCounts.length) {
        lines.push(`- 对象 /Type 分布：${inv.typeCounts
          .map((t) => `${t.type} ${t.count}`).join("、")}`);
      }
      if (inv.nonzeroGeneration.length) {
        lines.push(`- 代号非 0 对象：${inv.nonzeroGeneration
          .map((o) => `#${o.num} 代 ${o.gen}`).join("、")}`
          + `${inv.nonzeroGenerationCount > inv.nonzeroGeneration.length
            ? `（共 ${inv.nonzeroGenerationCount} 个，只列前 ${inv.nonzeroGeneration.length} 个）` : ""}`);
      }
      for (const d of inv.duplicateObjects) {
        lines.push(`- 重复定义 #${d.num}：出现 ${d.occurrences} 次`
          + `（代号 ${d.generations.join("/")}）`
          + `${d.selectedGeneration !== undefined
            ? `，选中代 ${d.selectedGeneration}` : "，未选中"}`
          + `${d.selectedCompressedFrom !== undefined
            ? `（压缩自 ObjStm #${d.selectedCompressedFrom}）` : ""}`);
      }
      if (inv.duplicateObjectCount > inv.duplicateObjects.length) {
        lines.push(`- 重复定义共 ${inv.duplicateObjectCount} 号，`
          + `只列前 ${inv.duplicateObjects.length} 号`);
      }
      if (inv.streamEmbedded.length) {
        lines.push(`- 流内 N G obj 字样（属流内容，未计入出现）：`
          + inv.streamEmbedded
            .map((e) => `#${e.num} 代 ${e.gen}（在 #${e.ownerNum} 流内）`)
            .join("、")
          + `${inv.streamEmbeddedOccurrences > inv.streamEmbedded.length
            ? `（共 ${inv.streamEmbeddedOccurrences} 处，只列前 ${inv.streamEmbedded.length} 处）` : ""}`);
      }
      if (inv.lexicalEmbedded.length) {
        const kindLabel = {
          "literal-string": "字面字符串", comment: "注释",
          "hex-string": "十六进制字符串", name: "名称",
          word: "裸词",
        } as const;
        lines.push(`- 词法内 N G obj 字样（属字符串/注释等，未计入出现）：`
          + inv.lexicalEmbedded
            .map((e) => `#${e.num} 代 ${e.gen}（${kindLabel[e.kind]}`
              + `${e.ownerNum !== undefined ? `，在 #${e.ownerNum} 内` : ""}）`)
            .join("、")
          + `${inv.lexicalEmbeddedOccurrences > inv.lexicalEmbedded.length
            ? `（共 ${inv.lexicalEmbeddedOccurrences} 处，只列前 ${inv.lexicalEmbedded.length} 处）` : ""}`);
      }
      if (inv.containerEmbedded.length) {
        lines.push(`- 容器内 N G obj 字样（属字典/数组，未计入出现）：`
          + inv.containerEmbedded
            .map((e) => `#${e.num} 代 ${e.gen}（${e.kind === "dictionary" ? "字典" : "数组"}`
              + `深 ${e.depth}`
              + `${e.ownerNum !== undefined ? `，在 #${e.ownerNum} 内` : ""}）`)
            .join("、")
          + `${inv.containerEmbeddedOccurrences > inv.containerEmbedded.length
            ? `（共 ${inv.containerEmbeddedOccurrences} 处，只列前 ${inv.containerEmbedded.length} 处）` : ""}`);
      }
    }
    if (fs.linearization) {
      const lin = fs.linearization;
      lines.push(`- 线性化：版本 ${lin.version}`
        + `${lin.declaredLength !== undefined ? `，声明长度 ${lin.declaredLength}` : ""}`
        + `${lin.hintOffsets ? `，提示表 ${lin.hintOffsets.join("/")}` : ""}`
        + `${lin.firstPageObject !== undefined ? `，第一页对象 #${lin.firstPageObject}` : ""}`
        + `${lin.firstPageEnd !== undefined ? `，第一页结束 ${lin.firstPageEnd}` : ""}`
        + `${lin.pageCount !== undefined ? `，页数 ${lin.pageCount}` : ""}`
        + `${lin.mainXrefOffset !== undefined ? `，主 xref 偏移 ${lin.mainXrefOffset}` : ""}`);
    }
  }
  if (r.warnings.length) lines.push(``, `## 警告`, ...capped(r.warnings, (w) => `- ${w}`));
  lines.push(``, `## 文本`);
  if (!r.text) lines.push("- （无）");
  else if (r.text.length > maxChars) {
    lines.push(r.text.slice(0, maxChars), ``,
      `- …（展示截断：共 ${r.text.length} 字符，只展示前 ${maxChars}，--max-chars 可调）`);
  } else lines.push(r.text);
  return lines.join("\n") + "\n";
}

/** bundle 只读：校验导出包；可选与目标目录比对做导入预检，绝不写入。 */
export async function inspectBundle(dir: string, previewTarget?: string): Promise<string> {
  const { inspectPortableBundle, previewPortableImport, formatPortableSummary } = await import("./portableBundle.ts");
  const result = inspectPortableBundle(dir);
  const lines = [`# 可迁移导出包校验（只读）：${dir}`, ``, `- 结果：${result.ok ? "通过" : "未通过"}`];
  if (result.manifest) lines.push(``, formatPortableSummary(result.manifest));
  if (result.errors.length) lines.push(``, `## 错误`, ...capped(result.errors, (e) => `- ${e}`));
  if (result.warnings.length) lines.push(``, `## 警告`, ...capped(result.warnings, (w) => `- ${w}`));
  if (result.extraFiles.length) lines.push(``, `## 清单外文件（只警告不删）`, ...capped(result.extraFiles, (f) => `- ${f}`));
  if (previewTarget) {
    // 目标现有内容按 category/path 哈希比对（有界、跳符号链接，只读）。
    const existing = new Map<string, string>();
    const root = resolve(previewTarget);
    let count = 0;
    const walk = (d: string): void => {
      for (const name of readdirSync(d).sort()) {
        if (count >= MAX_PREVIEW_FILES) return;
        const abs = join(d, name);
        const lst = lstatSync(abs);
        if (lst.isSymbolicLink()) continue;
        if (lst.isDirectory()) walk(abs);
        else if (lst.isFile()) {
          existing.set(relative(root, abs).split(sep).join("/"), createHash("sha256").update(readFileSync(abs)).digest("hex"));
          count++;
        }
      }
    };
    walk(root);
    const preview = previewPortableImport(dir, existing);
    lines.push(``, `## 导入预检（目标 ${previewTarget}，未写入）`, ``,
      `- 将新增：${preview.willAdd.length}`, `- 冲突（须机主决定）：${preview.conflicts.length}`,
      `- 相同无需动作：${preview.identical.length}`, `- 目标已扫描文件：${count}${count >= MAX_PREVIEW_FILES ? "（达上限）" : ""}`);
    if (preview.conflicts.length) lines.push(``, `### 冲突清单`, ...capped(preview.conflicts, (c) => `- ${c}`));
    if (preview.willAdd.length) lines.push(``, `### 将新增清单`, ...capped(preview.willAdd, (c) => `- ${c}`));
  }
  return lines.join("\n") + "\n";
}

export interface InspectIndexOptions { kind?: string | undefined; limit?: string | undefined; principal?: string | undefined }

/** index 只读：从状态 JSON 恢复统一索引并查询（可见性按 principal 过滤）。 */
export async function inspectIndex(path: string, query: string, opts: InspectIndexOptions = {}): Promise<string> {
  const { UnifiedIndex, INDEX_SOURCE_KINDS } = await import("./unifiedIndex.ts");
  if (opts.kind && !(INDEX_SOURCE_KINDS as readonly string[]).includes(opts.kind)) {
    throw new Error(`--kind 只支持 ${INDEX_SOURCE_KINDS.join("|")}，收到 ${opts.kind}`);
  }
  let limit: number | undefined;
  if (opts.limit !== undefined) {
    limit = Number(opts.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit 须为正整数，收到 ${opts.limit}`);
  }
  const index = UnifiedIndex.fromState(readJson(path));
  const stats = index.stats();
  const hits = index.search(query, {
    ...(opts.kind ? { kinds: [opts.kind as never] } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(opts.principal ? { principal: opts.principal } : {}),
  });
  const lines = [`# 统一索引查询（只读）：${query}`, ``,
    `- 条目：共 ${stats.total}（file ${stats.file} / mail ${stats.mail} / chat ${stats.chat} / doc ${stats.doc}）`,
    `- 命中：${hits.length}`, ``];
  if (!hits.length) lines.push("- 无命中");
  for (const h of hits) {
    lines.push(`## ${h.title}`, `- [${h.kind}] ${h.locator} · 分数 ${h.score.toFixed(3)} · 可见性 ${h.visibility}${h.updatedAt ? ` · 更新 ${h.updatedAt}` : ""}`);
    if (h.snippet) lines.push(`- ${h.snippet}`);
    lines.push(``);
  }
  return lines.join("\n") + "\n";
}

/** artifact 只读：工作台状态摘要（含版本链校验结论）。 */
export async function inspectArtifact(path: string): Promise<string> {
  const { ArtifactWorkbench, exportWorkbenchSummary } = await import("./artifactWorkbench.ts");
  return exportWorkbenchSummary(ArtifactWorkbench.fromState(readJson(path)));
}

export interface InspectRbacOptions { role?: string | undefined; resource?: string | undefined; action?: string | undefined }

/** rbac 只读：矩阵校验 + 各角色允许动作表；可选单点判定（未知一律拒绝明示）。 */
export async function inspectRbac(path?: string, opts: InspectRbacOptions = {}): Promise<string> {
  const { DEFAULT_PERMISSION_MATRIX, POLICY_ROLES, POLICY_RESOURCES, validatePermissionMatrix, allowedActions, canDo } =
    await import("./rbacPolicy.ts");
  const matrix = (path ? readJson(path) : DEFAULT_PERMISSION_MATRIX) as never;
  const problems = validatePermissionMatrix(matrix);
  const lines = [`# RBAC 权限矩阵（只读）：${path ?? "默认矩阵"}`, ``,
    `- 校验：${problems.length ? `未通过（${problems.length} 个问题）` : "通过"}`];
  if (problems.length) lines.push(``, `## 问题`, ...capped(problems, (x) => `- ${x}`));
  lines.push(``, `## 各角色允许动作`);
  for (const role of POLICY_ROLES) {
    lines.push(`### ${role}`);
    for (const resource of POLICY_RESOURCES) {
      const actions = allowedActions(role, resource, matrix);
      lines.push(`- ${resource}：${actions.length ? actions.join(", ") : "（无）"}`);
    }
  }
  const given = [opts.role, opts.resource, opts.action].filter((v) => v !== undefined).length;
  if (given > 0 && given < 3) throw new Error("单点判定须同时给 --role、--resource、--action");
  if (given === 3) {
    const d = canDo(opts.role, opts.resource, opts.action, matrix);
    lines.push(``, `## 单点判定`, `- ${d.allowed ? "允许" : "拒绝"}：${d.reason}`);
  }
  return lines.join("\n") + "\n";
}

export interface InspectReliabilityOptions { run?: string | undefined; status?: string | undefined }

/** reliability 只读：补偿清单 + 资源账本汇总 + 失败策略表，绝不登记/标记。 */
export async function inspectReliability(dir: string, opts: InspectReliabilityOptions = {}): Promise<string> {
  const st = statSync(dir);
  if (!st.isDirectory()) throw new Error(`不是目录：${dir}`);
  const statuses = ["pending", "done", "failed", "waived"];
  if (opts.status && !statuses.includes(opts.status)) {
    throw new Error(`--status 只支持 ${statuses.join("|")}，收到 ${opts.status}`);
  }
  const { FAILURE_POLICY, listCompensations, summarizeResourceUsage } = await import("./reliability.ts");
  const comps = listCompensations(dir, {
    ...(opts.run ? { runId: opts.run } : {}),
    ...(opts.status ? { status: opts.status as never } : {}),
  });
  const summary = summarizeResourceUsage(dir, opts.run ? { runId: opts.run } : {});
  const lines = [`# 可靠性账本（只读）：${dir}`, ``, `## 失败策略`];
  for (const [name, pol] of Object.entries(FAILURE_POLICY)) {
    lines.push(`- ${name}：${pol.autoRetry ? `可重试（上限 ${pol.maxAttempts} 次）` : "不重试"}${pol.compensate ? "，登记补偿" : ""}`);
  }
  lines.push(``, `## 补偿（${comps.length}）`);
  if (!comps.length) lines.push("- 无");
  lines.push(...capped(comps, (c) => `- [${c.status}] ${c.id}（run ${c.runId}）：${c.action}`));
  lines.push(``, `## 资源账本`, `- 条目：${summary.entries}，坏行：${summary.badLines}，不完整：${summary.incomplete ? "是（有未知项，不估算）" : "否"}`);
  for (const [k, v] of Object.entries(summary.totals)) lines.push(`- ${k}：${v}`);
  const runs = Object.entries(summary.byRun);
  if (runs.length) {
    lines.push(``, `### 按 run`);
    lines.push(...capped(runs, ([id, r]) => `- ${id}：${r.entries} 条${r.incomplete ? "（不完整）" : ""}`));
  }
  return lines.join("\n") + "\n";
}

export interface InspectVoiceOptions { wake?: string | undefined; threshold?: string | undefined }

const VOICE_EVENT_TYPES = ["enable", "disable", "wake_word", "speech_start", "speech_end",
  "thinking_done", "tts_end", "silence_timeout", "mute", "unmute", "device_offline"];

/** voice 只读：能力声明 + 可选假事件模拟状态机（不采音、不跑唤醒引擎）。 */
export async function inspectVoice(path?: string, opts: InspectVoiceOptions = {}): Promise<string> {
  const { VoiceAssistant, voiceAssistantCapabilities } = await import("./voiceAssistant.ts");
  const caps = voiceAssistantCapabilities();
  const lines = [`# 语音助手（只读模拟）`, ``, `## 能力声明`,
    `- 唤醒引擎：${caps.wakeWordEngine}`, `- 持续监听：${caps.continuousListening}`,
    `- 打断：${caps.bargeIn}`, `- 多设备仲裁：${caps.multiDeviceArbitration}`,
    `- idle 保留音频/转写：${caps.retainsAudioInIdle}/${caps.retainsTranscriptInIdle}`,
    `- ${caps.note}`];
  if (!path) return lines.join("\n") + "\n";
  const raw = readJson(path) as Record<string, unknown> | unknown[];
  const doc = (Array.isArray(raw) ? { events: raw } : raw) as Record<string, unknown>;
  const cfg = (doc["config"] ?? {}) as Record<string, unknown>;
  const wakePhrase = opts.wake ?? (typeof cfg["wakePhrase"] === "string" ? cfg["wakePhrase"] : undefined);
  if (!wakePhrase) throw new Error("模拟须给唤醒词：--wake <词> 或 JSON config.wakePhrase");
  let threshold: number | undefined;
  if (opts.threshold !== undefined) {
    threshold = Number(opts.threshold);
    if (!(threshold > 0 && threshold <= 1)) throw new Error(`--threshold 须在 (0,1]，收到 ${opts.threshold}`);
  }
  const vaCfg = {
    wakePhrase,
    ...(threshold !== undefined ? { wakeThreshold: threshold }
      : typeof cfg["wakeThreshold"] === "number" ? { wakeThreshold: cfg["wakeThreshold"] } : {}),
    ...(typeof cfg["silenceTimeoutMs"] === "number" ? { silenceTimeoutMs: cfg["silenceTimeoutMs"] } : {}),
    ...(typeof cfg["maxDevices"] === "number" ? { maxDevices: cfg["maxDevices"] } : {}),
  };
  const va = doc["state"] !== undefined
    ? VoiceAssistant.fromState(vaCfg, doc["state"]) : new VoiceAssistant(vaCfg);
  const events = doc["events"] ?? [];
  if (!Array.isArray(events)) throw new Error("events 须为数组");
  if (events.length > 1000) throw new Error(`events 超过 1000 上限（${events.length}）`);
  lines.push(``, `## 事件模拟（${events.length}）`);
  events.forEach((ev, i) => {
    const type = (ev as Record<string, unknown> | null)?.["type"];
    if (typeof type !== "string" || !VOICE_EVENT_TYPES.includes(type)) {
      throw new Error(`第 ${i + 1} 个事件 type 非法：${String(type)}`);
    }
    try { va.handle(ev as never, i); }
    catch (err) { throw new Error(`第 ${i + 1} 个事件（${type}）被拒绝：${err instanceof Error ? err.message : String(err)}`); }
  });
  const stats = va.stats;
  lines.push(`- 终态：${va.currentState}，活动设备：${va.currentDevice ?? "（无）"}`,
    `- 唤醒 ${stats.wakes}，拒绝唤醒 ${stats.rejectedWakes}，打断 ${stats.interruptions}`, ``, `### 转移`);
  const transitions = va.transitions();
  if (!transitions.length) lines.push("- 无");
  lines.push(...capped(transitions, (t) =>
    `- ${t.from} → ${t.to}（${t.event}${t.deviceId ? `，${t.deviceId}` : ""}）${t.actions.length ? `：${t.actions.join(", ")}` : ""}`));
  return lines.join("\n") + "\n";
}

/** ledger 只读：校验分段清单哈希链（151 批 verifyLedgerSegments），只报不修不删。
 *  给文件=单账本（当前段/清单/归档段任一存在即可，全不存在明示报错不创建）；
 *  给目录=扫描目录内账本（*.jsonl 当前段、*.manifest.jsonl 清单、*.jsonl.NNNNNN 归档段归并），
 *  跳过符号链接、上限明示截断。 */
export async function inspectLedger(path: string): Promise<string> {
  const { verifyLedgerSegmentsAsync } = await import("./ledgerVerify.ts");
  const { ledgerSegmentPaths } = await import("./resourceLimits.ts");
  const existsNoFollow = (p: string): boolean => {
    try { return !lstatSync(p).isSymbolicLink(); } catch { return false; }
  };
  const isSymlink = (p: string): boolean => {
    try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
  };
  let bases: string[];
  let skippedSymlinks = 0;
  let truncated = false;
  let isDir = false;
  try { isDir = lstatSync(path).isDirectory(); } catch { /* 不存在走单账本存在性判定 */ }
  if (isSymlink(path)) throw new Error(`拒绝校验符号链接路径：${path}`);
  if (isDir) {
    const found = new Set<string>();
    for (const name of readdirSync(path).sort()) {
      const abs = join(path, name);
      if (isSymlink(abs)) { skippedSymlinks++; continue; }
      let base: string | null = null;
      if (name.endsWith(".manifest.jsonl")) base = name.slice(0, -".manifest.jsonl".length);
      else if (/\.jsonl\.\d{6}$/.test(name)) base = name.slice(0, -7);
      else if (name.endsWith(".jsonl")) base = name;
      if (base) found.add(join(path, base));
    }
    bases = [...found].sort();
    if (bases.length > MAX_LEDGERS) { truncated = true; bases = bases.slice(0, MAX_LEDGERS); }
  } else {
    const { archived } = ledgerSegmentPaths(path);
    if (!existsNoFollow(path) && !existsNoFollow(`${path}.manifest.jsonl`) && archived.length === 0) {
      throw new Error(`账本不存在（当前段/清单/归档段均无，不创建）：${path}`);
    }
    bases = [path];
  }
  const lines = [`# 账本分段清单校验（只读）：${path}`, ``];
  if (!bases.length) lines.push("- 目录内无账本（*.jsonl / 清单 / 归档段均无）");
  let bad = 0;
  for (const base of bases) {
    const r = await verifyLedgerSegmentsAsync(base);
    if (!r.ok) bad++;
    lines.push(`## ${base}`, `- 结果：${r.ok ? "通过" : "未通过"}，归档段登记：${r.segments}，问题：${r.problems.length}`);
    if (r.problems.length) lines.push(...capped(r.problems, (x) => `- ${x}`));
    lines.push(``);
  }
  if (bases.length) lines.push(`- 汇总：${bases.length} 本账本，${bad} 本未通过${truncated ? `（目录账本超过 ${MAX_LEDGERS} 上限，只验前 ${MAX_LEDGERS}）` : ""}${skippedSymlinks ? `，跳过符号链接 ${skippedSymlinks}` : ""}`);
  return lines.join("\n") + "\n";
}

export interface InspectSandboxOptions { level?: string | undefined; mode?: string | undefined; policy?: string | undefined; allowNet?: boolean | undefined; requireKernel?: boolean | undefined; }

/** sandbox 只读：第155批策略声明对后端矩阵校验，缺口明示，不启动任何进程。 */
export async function inspectSandbox(opts: InspectSandboxOptions = {}): Promise<string> {
  const m = await import("./sandboxPolicy.ts");
  const levels = ["bwrap", "seatbelt", "jobobject", "tool-level", "docker", "ssh", "e2b", "none"];
  const level = opts.level ?? "bwrap";
  if (!levels.includes(level)) throw new Error(`--level 非法：${level}（可选：${levels.join("/")}）`);
  const modes = ["read-only", "workspace-write", "danger-full-access"];
  const mode = opts.mode ?? "workspace-write";
  if (!modes.includes(mode)) throw new Error(`--mode 非法：${mode}（可选：${modes.join("/")}）`);
  let decl = m.defaultSandboxPolicy(mode as never, opts.allowNet === true);
  if (opts.policy !== undefined) decl = m.parseSandboxPolicySpec(opts.policy, decl);
  const v = m.validateSandboxPolicy(decl, level as never, { requireKernel: opts.requireKernel === true });
  const lines = [`# 沙箱策略校验（只读，未启动进程）`, ``, `- ${m.describeSandboxPolicy(decl, level as never, { requireKernel: opts.requireKernel === true })}`, `- 结论：${v.ok ? "可兑现" : "有缺口，执行路径将 fail-closed 拒绝"}`, ``, `## 缺口`];
  if (!v.gaps.length) lines.push("- 无");
  for (const g of v.gaps) lines.push(`- ${g.message}`);
  lines.push(``, `## 能力矩阵`, ``, m.sandboxCapabilityMatrixMarkdown());
  return lines.join("\n") + "\n";
}

export async function handleInspect(args: string[]): Promise<number> {
  const bad = args.find((a) => WRITE_FLAGS.includes(a));
  if (bad) {
    process.stderr.write(`错误：inspect 为只读面，不接受写操作旗标 ${bad}\n`);
    return 2;
  }
  const unknown = args.find((a) => a.startsWith("--") && !VALUE_FLAGS.includes(a) && !BOOL_FLAGS.includes(a));
  if (unknown) {
    process.stderr.write(`错误：inspect 不认识旗标 ${unknown}（不静默忽略）\n`);
    return 2;
  }
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (VALUE_FLAGS.includes(a)) { i++; continue; }
    if (BOOL_FLAGS.includes(a)) continue;
    positionals.push(a);
  }
  const [sub, target, extra] = positionals;
  try {
    let out: string;
    if (sub === "project" && target) out = await inspectProject(target);
    else if (sub === "research" && target) out = await inspectResearch(target);
    else if (sub === "schedule" && target) out = await inspectSchedule(target);
    else if (sub === "files" && target) out = await inspectFiles(target, { prefix: flagValue(args, "--prefix"), near: args.includes("--near"), binary: args.includes("--binary"), threshold: flagValue(args, "--threshold") });
    else if (sub === "code" && target && extra) out = await inspectCode(target, extra);
    else if (sub === "office" && target) {
      out = await inspectOffice(target, {
        evalFormulas: args.includes("--eval"),
        sheet: flagValue(args, "--sheet"),
        pivotRow: flagValue(args, "--pivot-row"),
        pivotCol: flagValue(args, "--pivot-col"),
        pivotValue: flagValue(args, "--pivot-value"),
        pivotAgg: flagValue(args, "--pivot-agg"),
      });
    } else if (sub === "pdf" && target) out = await inspectPdf(target, { maxChars: flagValue(args, "--max-chars") });
    else if (sub === "bundle" && target) out = await inspectBundle(target, flagValue(args, "--preview"));
    else if (sub === "index" && target && extra) {
      out = await inspectIndex(target, extra, {
        kind: flagValue(args, "--kind"),
        limit: flagValue(args, "--limit"),
        principal: flagValue(args, "--principal"),
      });
    } else if (sub === "artifact" && target) out = await inspectArtifact(target);
    else if (sub === "rbac") {
      out = await inspectRbac(target, {
        role: flagValue(args, "--role"), resource: flagValue(args, "--resource"), action: flagValue(args, "--action"),
      });
    } else if (sub === "reliability" && target) {
      out = await inspectReliability(target, { run: flagValue(args, "--run"), status: flagValue(args, "--status") });
    } else if (sub === "voice") {
      out = await inspectVoice(target, { wake: flagValue(args, "--wake"), threshold: flagValue(args, "--threshold") });
    } else if (sub === "ledger" && target) out = await inspectLedger(target);
    else if (sub === "sandbox" && !target) {
      out = await inspectSandbox({ level: flagValue(args, "--level"), mode: flagValue(args, "--mode"), policy: flagValue(args, "--policy"), allowNet: args.includes("--allow-net"), requireKernel: args.includes("--require-kernel") });
    }
    else {
      process.stderr.write("用法：nyra inspect <project|research|schedule|files|code|office|pdf|bundle|index|artifact|rbac|reliability|voice|ledger|sandbox> ...（只读）\n");
      return 2;
    }
    process.stdout.write(out.endsWith("\n") ? out : out + "\n");
    return 0;
  } catch (err) {
    process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
