// src/teamHandover.ts — 第 77 批：team 文件交接（GROK-4 inbox / outbox /
// changelog）从 team.ts 迁出。原在 team.ts 里时，bot/computer + bot/binding
// + handoverContract + beads 一条专属链（约 88KiB）只为同步 handover API
// 被 gateway 静态闭包拉入，gateway/agent 运行时并不调用交接；迁出后
// team.ts 只在 `nyra team handover` 命令里动态 import 本模块（同
// teamLease 的做法），gateway 图不再含这条链。
//
// 依赖方向：本模块静态 import team.ts 的 TeamError / appendTeamAudit /
// TeamCliInput；team.ts 绝不静态 import 本模块（也不 re-export 交接符号，
// re-export 会把链拉回 gateway 图）——交接符号的导入方直引本模块。
// 交接口径不变：包落在各 agent 自己的电脑 workspace 的 handover/ 下
// （inbox/outbox/changelog.md），小文本内联原文（≤ 8 KiB、最多 5 个），
// 大文件与二进制只记指纹；事件只记元数据，不记任务正文。
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { resolveBotComputer } from "./bot/binding.ts";
import { computerWorkspacePath, getComputer } from "./bot/computer.ts";
import { appendBead, beadHash } from "./beads.ts";
import { checkHandoverContract, getHandoverContract, linkHandoverPackage } from "./handoverContract.ts";
import { TeamError, appendTeamAudit, type TeamCliInput } from "./team.ts";

export const HANDOVER_ID_RE = /^ho_[0-9a-f]{12}$/;
/** 交接包内联原文的上限：单个文件 ≤ 8 KiB、每包最多 5 个文件（大了只记指纹）。 */
export const HANDOVER_INLINE_MAX_BYTES = 8 * 1024;
export const HANDOVER_INLINE_MAX_FILES = 5;

export function newHandoverId(): string {
  return `ho_${randomBytes(6).toString("hex")}`;
}

// ---- GROK-4：文件交接（inbox / outbox / changelog，落在各 agent 自己的电脑 workspace 内） ----

export type HandoverBox = "inbox" | "outbox";
export type HandoverStatus = "sent" | "accepted";

export interface HandoverFile {
  /** 相对交出方 workspace 的路径（如 "reports/weekly.md"）。 */
  path: string;
  /** 文件 SHA-256（前 12 位进事件，完整值进包里）。 */
  sha256: string;
  size: number;
  /** 小文本文件才内联原文（≤ 8 KiB）；大了或二进制时为 null，只记指纹。 */
  content: string | null;
}

export interface HandoverPackage {
  id: string;
  at: string;
  from: string;
  to: string;
  /** 交接的任务（一句话）。 */
  task: string;
  note: string;
  files: HandoverFile[];
  status: HandoverStatus;
  /** 交出方电脑 id（审计用）。 */
  from_computer: string;
  /** 接收方电脑 id（审计用）。 */
  to_computer: string;
  /** 挂的交接契约 id（Pi Bot 借鉴第 2 条；没挂时为 null，老包没有该字段也当 null）。 */
  contract_id?: string | null;
}

function handoverRoot(home: string, computerId: string): string {
  // 交接目录落在该 agent 自己的电脑 workspace 内（缺口 42 一 Bot 一台电脑）；
  // resolveBotComputer 找不到电脑时（没 Soul）调用方先报错，不静默回退到共享目录。
  const workspace = computerWorkspacePath(home, getComputer(home, computerId));
  return join(workspace, "handover");
}

/** 该 agent 电脑 workspace 里的交接目录（不存在时建出来）。 */
export function handoverBoxDir(home: string, computerId: string, box: HandoverBox): string {
  const dir = join(handoverRoot(home, computerId), box);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function handoverChangelogPath(home: string, computerId: string): string {
  const dir = handoverRoot(home, computerId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, "changelog.md");
}

function appendChangelog(home: string, computerId: string, line: string): void {
  appendFileSync(handoverChangelogPath(home, computerId), `- ${new Date().toISOString()} ${line}\n`, "utf-8");
}

/**
 * 交接文件路径归一化：只认交出方 workspace 内的相对路径；绝对路径、..
 * 逃逸、符号链接一律拒绝（交接包不能成为读 workspace 外文件的旁路）。
 */
export function resolveHandoverFile(workspace: string, rel: string): string {
  if (typeof rel !== "string" || !rel.trim()) throw new TeamError("交接文件路径不能为空");
  if (rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) throw new TeamError(`交接文件只认 workspace 内的相对路径：${rel}`);
  const target = resolve(workspace, rel);
  const prefix = resolve(workspace) + sep;
  if (target !== resolve(workspace) && !target.startsWith(prefix)) {
    throw new TeamError(`交接文件越界（.. 不许逃出 workspace）：${rel}`);
  }
  let st;
  try {
    st = lstatSync(target);
  } catch {
    throw new TeamError(`交接文件不存在：${rel}`);
  }
  if (st.isSymbolicLink()) throw new TeamError(`交接文件是符号链接，不跟（防 workspace 外偷渡）：${rel}`);
  if (!st.isFile()) throw new TeamError(`交接文件不是普通文件：${rel}`);
  return target;
}

function isProbablyText(buf: Buffer): boolean {
  // 含 NUL 字节就当二进制；否则按 utf-8 读（读失败同样当二进制）。
  if (buf.includes(0)) return false;
  try {
    buf.toString("utf-8");
    return true;
  } catch {
    return false;
  }
}

export interface SendHandoverInput {
  from: string;
  to: string;
  task: string;
  note?: string;
  /** 交出方 workspace 内的相对路径列表（可空：只交代一句话也行）。 */
  files?: string[];
  /** 挂一份待验收的交接契约（Pi Bot 借鉴第 2 条；from/to 须与契约一致）。 */
  contractId?: string | undefined;
  runId?: string | null;
}

/**
 * 发起一次交接：交出方 workspace 里的文件打包（小文本内联原文，大文件/
 * 二进制只记指纹）→ 接收方电脑 workspace 的 handover/inbox/<id>.json；
 * 交出方 workspace 的 handover/outbox/<id>.json 留一份底；双方
 * handover/changelog.md 各记一行；beads 账本记一条 handoff。
 * 双方都要有 Soul（没 Soul 就没电脑，交接没地方落——先建 Soul，不静默
 * 回退到共享目录）。只记元数据进事件，任务正文只落在交接包与 changelog
 * 里（那是 agent 自己的 workspace，不是证据链）。
 */
export function sendHandover(home: string, input: SendHandoverInput): HandoverPackage {
  const task = input.task.trim();
  if (!task) throw new TeamError("交接须写一句话任务（inbox 里待办的标题）");
  if (task.length > 200) throw new TeamError("交接任务一句话最长 200 字");
  const fromBinding = resolveBotComputer(home, input.from);
  if (!fromBinding) throw new TeamError(`交接发不出去：${input.from} 还没有 Soul / 电脑（先跑 nyra soul init ${input.from}）`);
  const toBinding = resolveBotComputer(home, input.to);
  if (!toBinding) throw new TeamError(`交接发不出去：${input.to} 还没有 Soul / 电脑（先跑 nyra soul init ${input.to}）`);
  if (input.from === input.to) throw new TeamError("不能给自己交接（from 与 to 是同一个 agent）");
  // 挂交接契约（Pi Bot 借鉴第 2 条）：契约须存在、待验收、from/to 与本次
  // 交接一致（契约是“谁交给谁”的验收标准）；包建好后才 link（须包 id）。
  let contractId: string | null = null;
  if (input.contractId) {
    const contract = getHandoverContract(home, input.contractId);
    if (!contract) throw new TeamError(`找不到交接契约 ${input.contractId}（先 nyra handover contract create 立一份）`);
    if (contract.status !== "pending") throw new TeamError(`交接契约 ${input.contractId} 不是待验收，不能再挂包`);
    if (contract.from !== input.from || contract.to !== input.to) {
      throw new TeamError(`交接契约 ${input.contractId} 是 ${contract.from} → ${contract.to}，与本次 ${input.from} → ${input.to} 不一致`);
    }
    contractId = input.contractId;
  }

  const fromWorkspace = fromBinding.workdir;
  const files: HandoverFile[] = [];
  const rels = [...new Set((input.files ?? []).map((f) => f.trim()))].filter(Boolean);
  if (rels.length > HANDOVER_INLINE_MAX_FILES * 2) throw new TeamError(`一次交接最多 ${HANDOVER_INLINE_MAX_FILES * 2} 个文件`);
  let inlined = 0;
  for (const rel of rels) {
    const target = resolveHandoverFile(fromWorkspace, rel);
    const buf = readFileSync(target);
    const text = isProbablyText(buf);
    const inline = text && buf.length <= HANDOVER_INLINE_MAX_BYTES && inlined < HANDOVER_INLINE_MAX_FILES;
    if (inline) inlined++;
    files.push({
      path: rel.split(sep).join("/"),
      sha256: createHash("sha256").update(buf).digest("hex"),
      size: buf.length,
      content: inline ? buf.toString("utf-8") : null,
    });
  }

  const pkg: HandoverPackage = {
    id: newHandoverId(),
    at: new Date().toISOString(),
    from: input.from,
    to: input.to,
    task,
    note: (input.note ?? "").trim().slice(0, 1000),
    files,
    status: "sent",
    from_computer: fromBinding.computer.id,
    to_computer: toBinding.computer.id,
    contract_id: contractId,
  };
  const data = JSON.stringify(pkg, null, 2) + "\n";
  const inboxPath = join(handoverBoxDir(home, toBinding.computer.id, "inbox"), `${pkg.id}.json`);
  writeFileSync(inboxPath, data, { mode: 0o600 });
  const outboxPath = join(handoverBoxDir(home, fromBinding.computer.id, "outbox"), `${pkg.id}.json`);
  writeFileSync(outboxPath, data, { mode: 0o600 });
  if (contractId) linkHandoverPackage(home, contractId, pkg.id);
  appendChangelog(home, fromBinding.computer.id, `${pkg.from} → ${pkg.to}：${pkg.task}（${pkg.id}，已发出，${files.length} 个文件）`);
  appendChangelog(home, toBinding.computer.id, `${pkg.from} → ${pkg.to}：${pkg.task}（${pkg.id}，已到 inbox）`);
  try {
    appendBead(home, {
      kind: "handoff",
      to: input.to,
      run_id: input.runId ?? null,
      peer_run_id: null,
      content_hash: beadHash(`${pkg.id}:${task}`),
      status: "sent",
    });
  } catch { /* beads 账本写失败不破坏交接本身（包已落盘） */ }
  appendTeamAudit(home, { kind: "handover_sent", handover_id: pkg.id, from: pkg.from, to: pkg.to, files: files.length });
  return pkg;
}

/** 列出某 agent 的收件/发件箱（按时间倒序；损坏的包跳过，不破坏整箱）。 */
export function listHandovers(home: string, agent: string, box: HandoverBox): HandoverPackage[] {
  const binding = resolveBotComputer(home, agent);
  if (!binding) throw new TeamError(`${agent} 还没有 Soul / 电脑（先跑 nyra soul init ${agent}）`);
  const dir = handoverBoxDir(home, binding.computer.id, box);
  const out: HandoverPackage[] = [];
  for (const f of readdirSync(dir)) {
    if (!HANDOVER_ID_RE.test(f.replace(/\.json$/, "")) || !f.endsWith(".json")) continue;
    try {
      const pkg = JSON.parse(readFileSync(join(dir, f), "utf-8")) as HandoverPackage;
      if (pkg && typeof pkg === "object" && typeof pkg.id === "string") out.push(pkg);
    } catch { /* 损坏的包跳过 */ }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** 读一个交接包（inbox 或 outbox 里找）。 */
export function readHandover(home: string, agent: string, id: string): { pkg: HandoverPackage; box: HandoverBox } {
  if (!HANDOVER_ID_RE.test(id)) throw new TeamError(`交接包 id 格式不对：${id}`);
  const binding = resolveBotComputer(home, agent);
  if (!binding) throw new TeamError(`${agent} 还没有 Soul / 电脑`);
  for (const box of ["inbox", "outbox"] as const) {
    const path = join(handoverBoxDir(home, binding.computer.id, box), `${id}.json`);
    if (!existsSync(path)) continue;
    try {
      const pkg = JSON.parse(readFileSync(path, "utf-8")) as HandoverPackage;
      if (pkg && typeof pkg === "object" && pkg.id === id) return { pkg, box };
    } catch { /* 损坏的包当没找到处理（调用方按找不到报错） */ }
  }
  throw new TeamError(`找不到交接包 ${id}（先用 nyra team handover list 看 id）`);
}

/**
 * 接收方确认接下：inbox 包与 outbox 底的状态都改成 accepted，双方
 * changelog 各记一行。确认只是“接了”，内容对错仍由 verifier + 人批负责。
 */
export function ackHandover(home: string, agent: string, id: string, opts?: { workdir?: string | undefined }): HandoverPackage {
  const { pkg } = readHandover(home, agent, id);
  if (pkg.to !== agent) throw new TeamError(`交接包 ${id} 不是发给 ${agent} 的（接收方是 ${pkg.to}），不能由你确认`);
  if (pkg.status === "accepted") return pkg;
  // 挂了交接契约的包：先程序验收，过了才接下；打回/停下时包保持 sent
  // 状态、对方改完再 ack（就是再交一次），轮次用完须人定夺（resolve）。
  // 验收地默认交出方电脑的 workdir（--workdir 可指定别处）；验收的输出
  // 文本用包里已内联的文件内容拼（大文件只记了 SHA-256，没内联进包），
  // 所以挂到交接包上的契约只用文件类与内置 checker，output-contains /
  // trajectory-contains 类 checker 请走 `nyra handover contract check`
  // 单独验（带 --output-file / --trajectory）。
  const contractId = pkg.contract_id ?? null;
  if (contractId) {
    const fromBinding = resolveBotComputer(home, pkg.from);
    const workdir = opts?.workdir ?? fromBinding?.workdir ?? null;
    if (!workdir) throw new TeamError(`交接包 ${id} 挂了交接契约 ${contractId}，但找不到 ${pkg.from} 的工作目录（用 --workdir 指定核对地）`);
    const outputText = pkg.files.map((f) => f.content ?? "").filter(Boolean).join("\n");
    const result = checkHandoverContract(home, contractId, { workdir, outputText });
    if (result.verdict !== "accepted") {
      const outcome = result.verdict === "sent-back" ? "没过已打回" : "没过已停下等人";
      if (fromBinding) appendChangelog(home, fromBinding.computer.id, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，程序验收${outcome}）`);
      const toBinding = resolveBotComputer(home, pkg.to);
      if (toBinding) appendChangelog(home, toBinding.computer.id, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，程序验收${outcome}）`);
      appendTeamAudit(home, { kind: result.verdict === "sent-back" ? "handover_contract_sent_back" : "handover_contract_stopped", handover_id: id, contract_id: contractId, from: pkg.from, to: pkg.to });
      throw new TeamError(result.text);
    }
  }
  const accepted: HandoverPackage = { ...pkg, status: "accepted" };
  const data = JSON.stringify(accepted, null, 2) + "\n";
  const toBinding = resolveBotComputer(home, pkg.to);
  const fromBinding = resolveBotComputer(home, pkg.from);
  if (toBinding) writeFileSync(join(handoverBoxDir(home, toBinding.computer.id, "inbox"), `${id}.json`), data, { mode: 0o600 });
  if (fromBinding) writeFileSync(join(handoverBoxDir(home, fromBinding.computer.id, "outbox"), `${id}.json`), data, { mode: 0o600 });
  if (toBinding) appendChangelog(home, toBinding.computer.id, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，已接下）`);
  if (fromBinding) appendChangelog(home, fromBinding.computer.id, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，对方已接下）`);
  appendTeamAudit(home, { kind: "handover_accepted", handover_id: id, from: pkg.from, to: pkg.to });
  return accepted;
}

// ---- CLI：`nyra team handover <send|list|show|ack>`（handleTeam 动态 import 本模块后转交） ----

function flagValue(argv: string[], name: string): string | undefined {
const idx = argv.indexOf(name);
return idx >= 0 && argv[idx + 1]!== undefined? argv[idx + 1]: undefined;
}

function flagValues(argv: string[], name: string): string[] {
const out: string[] = [];
for (let i = 0; i < argv.length; i++) {
const v = argv[i + 1];
if (argv[i] === name && v!== undefined) out.push(v);
}
return out;
}

function emitTeamEvent(input: TeamCliInput | undefined, type: string, data: Record<string, unknown>): void {
try {
input?.onEvent?.(type, data);
} catch { /* 观察器故障不破坏团队操作本身 */}
}

export async function handleTeamHandover(argv: string[], home: string, input?: TeamCliInput): Promise<number> {
const cmd = argv[0];
if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
process.stdout.write(
"用法：\n"
+ " nyra team handover send --from <agent> --to <agent> --task \"一句话\" [--note \"备注\"] [--file <相对路径>...] [--contract <契约 id>]\n"
+ " nyra team handover list <agent> [--box inbox|outbox]\n"
+ " nyra team handover show <agent> <id>\n"
+ " nyra team handover ack <agent> <id> [--workdir <目录>]\n",
);
return 0;
}
if (cmd === "send") {
const from = flagValue(argv, "--from");
const to = flagValue(argv, "--to");
const task = flagValue(argv, "--task");
const note = flagValue(argv, "--note")?? "";
const files = flagValues(argv, "--file");
const contractId = flagValue(argv, "--contract");
if (!from ||!to ||!task) {
process.stderr.write("用法：nyra team handover send --from <agent> --to <agent> --task \"一句话\" [--note \"备注\"] [--file <相对路径>...] [--contract <契约 id>]\n");
return 2;
}
const pkg = sendHandover(home, { from, to, task, note, files, contractId: contractId ?? undefined });
emitTeamEvent(input, "team_handover_sent", { handover_id: pkg.id, from: pkg.from, to: pkg.to});
emitTeamEvent(input, "team_handover_received", { handover_id: pkg.id, from: pkg.from, to: pkg.to});
process.stdout.write(`已交接给 ${to}：${task}（${pkg.id}，${pkg.files.length} 个文件，${pkg.files.filter((f) => f.content!== null).length} 个内联原文${pkg.contract_id ? `，挂交接契约 ${pkg.contract_id}（对方 ack 时先程序验收）` : ""}）\n`);
process.stdout.write(` 落在 ${to} 的电脑 workspace：handover/inbox/${pkg.id}.json；你这边 outbox 留了底。\n`);
return 0;
}
if (cmd === "list") {
const agent = argv[1];
if (!agent) { process.stderr.write("用法：nyra team handover list <agent> [--box inbox|outbox]\n"); return 2;}
const box = (flagValue(argv, "--box")?? "inbox") as HandoverBox;
if (box!== "inbox" && box!== "outbox") { process.stderr.write("--box 只认 inbox / outbox\n"); return 2;}
const pkgs = listHandovers(home, agent, box);
if (!pkgs.length) {
process.stdout.write(`${agent} 的 ${box === "inbox"? "收件箱": "发件箱"}是空的。\n`);
return 0;
}
for (const p of pkgs) {
process.stdout.write(`[${p.id}] ${p.status === "accepted"? "已接下": "待接"} ${p.from} → ${p.to}：${p.task}（${p.files.length} 个文件，${p.at}${p.contract_id ? `，挂契约 ${p.contract_id}` : ""}）\n`);
}
return 0;
}
if (cmd === "show") {
const agent = argv[1];
const id = argv[2];
if (!agent ||!id) { process.stderr.write("用法：nyra team handover show <agent> <id>\n"); return 2;}
const { pkg, box} = readHandover(home, agent, id);
process.stdout.write(
`交接包 ${pkg.id}（在 ${agent} 的 ${box}）：${pkg.status === "accepted"? "已接下": "待接"}\n`
+ ` ${pkg.from} → ${pkg.to}；${pkg.at}\n`
+ ` 任务：${pkg.task}\n`
+ (pkg.note? ` 备注：${pkg.note}\n`: "")
+ (pkg.contract_id? ` 交接契约：${pkg.contract_id}（对方 ack 时先程序验收：全过才接下，不过打回、轮次用完停下等人）\n`: "")
+ (pkg.files.length
? ` 文件（${pkg.files.length} 个）：\n${pkg.files.map((f) => ` - ${f.path}（${f.size} 字节，sha256 ${f.sha256.slice(0, 12)}${f.content!== null? "，原文已内联": "，只记指纹、原文在交出方 workspace"}）`).join("\n")}\n`
: " 文件：没有\n"),
);
return 0;
}
if (cmd === "ack") {
const agent = argv[1];
const id = argv[2];
const workdir = flagValue(argv, "--workdir");
if (!agent ||!id) { process.stderr.write("用法：nyra team handover ack <agent> <id> [--workdir <目录>]\n"); return 2;}
const pkg = ackHandover(home, agent, id, { workdir: workdir ?? undefined });
emitTeamEvent(input, "team_handover_accepted", { handover_id: pkg.id, from: pkg.from, to: pkg.to});
process.stdout.write(`已接下交接包 ${id}：${pkg.task}（${pkg.from} → ${pkg.to}）\n`);
return 0;
}
process.stderr.write("用法：nyra team handover <send|list|show|ack>\n");
return 2;
}
