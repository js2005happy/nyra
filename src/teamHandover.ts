// src/teamHandover.ts — 第 77 批：team 文件交接（GROK-4 inbox / outbox /
// changelog）从 team.ts 迁出。原在 team.ts 里时，bot/computer + bot/binding
// + handoverContract + beads 一条专属链（约 88KiB）只为同步 handover API
// 被 gateway 静态闭包拉入，gateway/agent 运行时并不调用交接；迁出后
// team.ts 只在 `nyra team handover` 命令里动态 import 本模块（同
// teamLease 的做法），gateway 图不再含这条链。
//
// 第 89 批登记（真同步契约，保留）：send/list/read/ack 同步四件
// 生产调用方已清零（handleTeamHandover 走 async 双生），只剩 ack
// 同步版内部 readHandover 一处互调；同步签名无法 await 电脑绑定
// async 解析，删除是破坏公开 API 的决定，须先确认无外部同步
// 调用方。第 90 批收口共用核同步小段：交接包文件读写、changelog、
// appendTeamAuditAsync 在 async 双生里走真 async IO，校验顺序/
// 文案与同步版逐字一致（判定核心共用纯函数）。第 91 批契约
// get/link/check 与 beads appendBead 改走 async 原语，async 双生
// 整链无同步小段（90 批登记残余收口）。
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
import {
  appendFile as appendFileAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  readFile as readFileAsync, readdir as readdirAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { resolveBotComputer, resolveBotComputerAsync } from "./bot/binding.ts";
import { computerWorkspacePath, getComputer, getComputerAsync } from "./bot/computer.ts";
import { appendBead, appendBeadAsync, beadHash } from "./beads.ts";
import {
  checkHandoverContract, checkHandoverContractAsync, getHandoverContract,
  getHandoverContractAsync, linkHandoverPackage, linkHandoverPackageAsync,
  type HandoverContract,
} from "./handoverContract.ts";
import { TeamError, appendTeamAudit, appendTeamAuditAsync, type TeamCliInput } from "./team.ts";

/** 电脑绑定（resolveBotComputer / resolveBotComputerAsync 的非空结果）。 */
type BotBinding = NonNullable<ReturnType<typeof resolveBotComputer>>;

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

/** handoverRoot 的 async 等价（第 89 批）：电脑账本走 getComputerAsync。 */
async function handoverRootAsync(home: string, computerId: string): Promise<string> {
  const workspace = computerWorkspacePath(home, await getComputerAsync(home, computerId));
  return join(workspace, "handover");
}

/** 预解析的交接根目录（computerId → handover/）：共用核只做路径拼接与建目录，不再读电脑账本。 */
type HandoverRoots = ReadonlyMap<string, string>;

function boxDirFromRoot(root: string, box: HandoverBox): string {
  const dir = join(root, box);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** boxDirFromRoot 的 async 等价（第 90 批）：建目录走 fs/promises。 */
async function boxDirFromRootAsync(root: string, box: HandoverBox): Promise<string> {
  const dir = join(root, box);
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function changelogLine(line: string): string {
  return `- ${new Date().toISOString()} ${line}\n`;
}

function appendChangelogAtRoot(root: string, line: string): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  appendFileSync(join(root, "changelog.md"), changelogLine(line), "utf-8");
}

/** appendChangelogAtRoot 的 async 等价（第 90 批）：建目录与追加走 fs/promises，行格式共用。 */
async function appendChangelogAtRootAsync(root: string, line: string): Promise<void> {
  await mkdirAsync(root, { recursive: true, mode: 0o700 });
  await appendFileAsync(join(root, "changelog.md"), changelogLine(line), "utf-8");
}

/** 该 agent 电脑 workspace 里的交接目录（不存在时建出来）。 */
export function handoverBoxDir(home: string, computerId: string, box: HandoverBox): string {
  return boxDirFromRoot(handoverRoot(home, computerId), box);
}

/** handoverBoxDir 的 async 等价（第 89 批；第 90 批建目录亦走 async）。 */
export async function handoverBoxDirAsync(home: string, computerId: string, box: HandoverBox): Promise<string> {
  return boxDirFromRootAsync(await handoverRootAsync(home, computerId), box);
}

function appendChangelog(home: string, computerId: string, line: string): void {
  appendChangelogAtRoot(handoverRoot(home, computerId), line);
}

/**
 * 交接文件路径归一化：只认交出方 workspace 内的相对路径；绝对路径、..
 * 逃逸、符号链接一律拒绝（交接包不能成为读 workspace 外文件的旁路）。
 */
/** 交接文件词法校验（双生共用判定核心）：相对路径、不逃逸，返回目标绝对路径。 */
function handoverFileTarget(workspace: string, rel: string): string {
  if (typeof rel !== "string" || !rel.trim()) throw new TeamError("交接文件路径不能为空");
  if (rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) throw new TeamError(`交接文件只认 workspace 内的相对路径：${rel}`);
  const target = resolve(workspace, rel);
  const prefix = resolve(workspace) + sep;
  if (target !== resolve(workspace) && !target.startsWith(prefix)) {
    throw new TeamError(`交接文件越界（.. 不许逃出 workspace）：${rel}`);
  }
  return target;
}

/** 交接文件形态校验（双生共用）：符号链接与非普通文件一律拒绝，文案逐字一致。 */
function assertHandoverFileStat(
  st: { isSymbolicLink(): boolean; isFile(): boolean },
  rel: string,
): void {
  if (st.isSymbolicLink()) throw new TeamError(`交接文件是符号链接，不跟（防 workspace 外偷渡）：${rel}`);
  if (!st.isFile()) throw new TeamError(`交接文件不是普通文件：${rel}`);
}

export function resolveHandoverFile(workspace: string, rel: string): string {
  const target = handoverFileTarget(workspace, rel);
  let st;
  try {
    st = lstatSync(target);
  } catch {
    throw new TeamError(`交接文件不存在：${rel}`);
  }
  assertHandoverFileStat(st, rel);
  return target;
}

/** resolveHandoverFile 的 async 等价（第 90 批）：lstat 走 fs/promises，校验顺序/文案逐字一致。 */
export async function resolveHandoverFileAsync(workspace: string, rel: string): Promise<string> {
  const target = handoverFileTarget(workspace, rel);
  let st;
  try {
    st = await lstatAsync(target);
  } catch {
    throw new TeamError(`交接文件不存在：${rel}`);
  }
  assertHandoverFileStat(st, rel);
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
  const task = validateHandoverTask(input);
  const fromBinding = resolveBotComputer(home, input.from);
  if (!fromBinding) throw new TeamError(`交接发不出去：${input.from} 还没有 Soul / 电脑（先跑 nyra soul init ${input.from}）`);
  const toBinding = resolveBotComputer(home, input.to);
  if (!toBinding) throw new TeamError(`交接发不出去：${input.to} 还没有 Soul / 电脑（先跑 nyra soul init ${input.to}）`);
  return sendHandoverWithBindings(home, input, task, fromBinding, toBinding, handoverRoots(home, [fromBinding, toBinding]));
}

/**
 * sendHandover 的 async 等价（第 88 批；第 90 批共用核文件/changelog/
 * 审计亦走 async）：电脑绑定走 resolveBotComputerAsync，校验顺序/文案逐字一致。
 */
export async function sendHandoverAsync(home: string, input: SendHandoverInput): Promise<HandoverPackage> {
  const task = validateHandoverTask(input);
  const fromBinding = await resolveBotComputerAsync(home, input.from);
  if (!fromBinding) throw new TeamError(`交接发不出去：${input.from} 还没有 Soul / 电脑（先跑 nyra soul init ${input.from}）`);
  const toBinding = await resolveBotComputerAsync(home, input.to);
  if (!toBinding) throw new TeamError(`交接发不出去：${input.to} 还没有 Soul / 电脑（先跑 nyra soul init ${input.to}）`);
  return sendHandoverWithBindingsAsync(home, input, task, fromBinding, toBinding, handoverRoots(home, [fromBinding, toBinding]));
}

/** 绑定已带电脑对象，交接根直接由它拼（第 89 批：共用核不再回读电脑账本）。 */
function handoverRoots(home: string, bindings: BotBinding[]): HandoverRoots {
  return new Map(bindings.map((b) => [b.computer.id, join(computerWorkspacePath(home, b.computer), "handover")]));
}

function validateHandoverTask(input: SendHandoverInput): string {
  const task = input.task.trim();
  if (!task) throw new TeamError("交接须写一句话任务（inbox 里待办的标题）");
  if (task.length > 200) throw new TeamError("交接任务一句话最长 200 字");
  return task;
}

/**
 * 发包前校验判定核心（双生共用，第 90 批抽出）：不能给自己交接；
 * 挂交接契约（Pi Bot 借鉴第 2 条）时契约须存在、待验收、from/to
 * 与本次交接一致（契约是“谁交给谁”的验收标准）；包建好后才 link
 * （须包 id）。校验顺序/文案逐字一致。
 */
function contractIdForSendCore(input: SendHandoverInput, contract: HandoverContract | null): string | null {
  if (input.from === input.to) throw new TeamError("不能给自己交接（from 与 to 是同一个 agent）");
  if (!input.contractId) return null;
  if (!contract) throw new TeamError(`找不到交接契约 ${input.contractId}（先 nyra handover contract create 立一份）`);
  if (contract.status !== "pending") throw new TeamError(`交接契约 ${input.contractId} 不是待验收，不能再挂包`);
  if (contract.from !== input.from || contract.to !== input.to) {
    throw new TeamError(`交接契约 ${input.contractId} 是 ${contract.from} → ${contract.to}，与本次 ${input.from} → ${input.to} 不一致`);
  }
  return input.contractId;
}

function contractIdForSend(home: string, input: SendHandoverInput): string | null {
  if (input.from === input.to || !input.contractId) return contractIdForSendCore(input, null);
  return contractIdForSendCore(input, getHandoverContract(home, input.contractId));
}

/** contractIdForSend 的 async 等价（第 91 批）：契约读走 async 原语。 */
async function contractIdForSendAsync(home: string, input: SendHandoverInput): Promise<string | null> {
  if (input.from === input.to || !input.contractId) return contractIdForSendCore(input, null);
  return contractIdForSendCore(input, await getHandoverContractAsync(home, input.contractId));
}

/** 交接文件名单归一化（双生共用）：去重、去空、超量拒绝。 */
function handoverRels(input: SendHandoverInput): string[] {
  const rels = [...new Set((input.files ?? []).map((f) => f.trim()))].filter(Boolean);
  if (rels.length > HANDOVER_INLINE_MAX_FILES * 2) throw new TeamError(`一次交接最多 ${HANDOVER_INLINE_MAX_FILES * 2} 个文件`);
  return rels;
}

/** 单个交接文件打包（双生共用判定核心）：小文本内联原文，大文件/二进制只记指纹。 */
function handoverFileFromBuffer(
  rel: string,
  buf: Buffer,
  inlined: number,
): { file: HandoverFile; inlined: number } {
  const text = isProbablyText(buf);
  const inline = text && buf.length <= HANDOVER_INLINE_MAX_BYTES && inlined < HANDOVER_INLINE_MAX_FILES;
  return {
    file: {
      path: rel.split(sep).join("/"),
      sha256: createHash("sha256").update(buf).digest("hex"),
      size: buf.length,
      content: inline ? buf.toString("utf-8") : null,
    },
    inlined: inline ? inlined + 1 : inlined,
  };
}

/** 交接包构造（双生共用）。 */
function buildHandoverPackage(
  input: SendHandoverInput,
  task: string,
  files: HandoverFile[],
  fromBinding: BotBinding,
  toBinding: BotBinding,
  contractId: string | null,
): HandoverPackage {
  return {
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
}

function beadEntryForHandover(input: SendHandoverInput, pkg: HandoverPackage, task: string) {
  return {
    kind: "handoff" as const,
    to: input.to,
    run_id: input.runId ?? null,
    peer_run_id: null,
    content_hash: beadHash(`${pkg.id}:${task}`),
    status: "sent" as const,
  };
}

/** beads 记一条 handoff。写失败不破坏交接本身（包已落盘）。 */
function beadForHandover(home: string, input: SendHandoverInput, pkg: HandoverPackage, task: string): void {
  try {
    appendBead(home, beadEntryForHandover(input, pkg, task));
  } catch { /* beads 账本写失败不破坏交接本身（包已落盘） */ }
}

/** beadForHandover 的 async 等价（第 91 批）：beads 写走 async 原语。 */
async function beadForHandoverAsync(home: string, input: SendHandoverInput, pkg: HandoverPackage, task: string): Promise<void> {
  try {
    await appendBeadAsync(home, beadEntryForHandover(input, pkg, task));
  } catch { /* beads 账本写失败不破坏交接本身（包已落盘） */ }
}

function sendHandoverWithBindings(
  home: string,
  input: SendHandoverInput,
  task: string,
  fromBinding: BotBinding,
  toBinding: BotBinding,
  roots: HandoverRoots,
): HandoverPackage {
  const contractId = contractIdForSend(home, input);
  const files: HandoverFile[] = [];
  let inlined = 0;
  for (const rel of handoverRels(input)) {
    const target = resolveHandoverFile(fromBinding.workdir, rel);
    const packed = handoverFileFromBuffer(rel, readFileSync(target), inlined);
    inlined = packed.inlined;
    files.push(packed.file);
  }
  const pkg = buildHandoverPackage(input, task, files, fromBinding, toBinding, contractId);
  const data = JSON.stringify(pkg, null, 2) + "\n";
  const inboxPath = join(boxDirFromRoot(roots.get(toBinding.computer.id)!, "inbox"), `${pkg.id}.json`);
  writeFileSync(inboxPath, data, { mode: 0o600 });
  const outboxPath = join(boxDirFromRoot(roots.get(fromBinding.computer.id)!, "outbox"), `${pkg.id}.json`);
  writeFileSync(outboxPath, data, { mode: 0o600 });
  if (contractId) linkHandoverPackage(home, contractId, pkg.id);
  appendChangelogAtRoot(roots.get(fromBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${pkg.id}，已发出，${files.length} 个文件）`);
  appendChangelogAtRoot(roots.get(toBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${pkg.id}，已到 inbox）`);
  beadForHandover(home, input, pkg, task);
  appendTeamAudit(home, { kind: "handover_sent", handover_id: pkg.id, from: pkg.from, to: pkg.to, files: files.length });
  return pkg;
}

/**
 * sendHandoverWithBindings 的 async 等价（第 90 批）：文件读、包落盘、
 * changelog、审计走真 async IO，落盘顺序（inbox→outbox→link→双方
 * changelog→beads→审计）与同步版逐字一致；第 91 批契约 get/link
 * 与 beads 亦走 async 原语，整链无同步小段。
 */
async function sendHandoverWithBindingsAsync(
  home: string,
  input: SendHandoverInput,
  task: string,
  fromBinding: BotBinding,
  toBinding: BotBinding,
  roots: HandoverRoots,
): Promise<HandoverPackage> {
  const contractId = await contractIdForSendAsync(home, input);
  const files: HandoverFile[] = [];
  let inlined = 0;
  for (const rel of handoverRels(input)) {
    const target = await resolveHandoverFileAsync(fromBinding.workdir, rel);
    const packed = handoverFileFromBuffer(rel, await readFileAsync(target), inlined);
    inlined = packed.inlined;
    files.push(packed.file);
  }
  const pkg = buildHandoverPackage(input, task, files, fromBinding, toBinding, contractId);
  const data = JSON.stringify(pkg, null, 2) + "\n";
  const inboxPath = join(await boxDirFromRootAsync(roots.get(toBinding.computer.id)!, "inbox"), `${pkg.id}.json`);
  await writeFileAsync(inboxPath, data, { mode: 0o600 });
  const outboxPath = join(await boxDirFromRootAsync(roots.get(fromBinding.computer.id)!, "outbox"), `${pkg.id}.json`);
  await writeFileAsync(outboxPath, data, { mode: 0o600 });
  if (contractId) await linkHandoverPackageAsync(home, contractId, pkg.id);
  await appendChangelogAtRootAsync(roots.get(fromBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${pkg.id}，已发出，${files.length} 个文件）`);
  await appendChangelogAtRootAsync(roots.get(toBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${pkg.id}，已到 inbox）`);
  await beadForHandoverAsync(home, input, pkg, task);
  await appendTeamAuditAsync(home, { kind: "handover_sent", handover_id: pkg.id, from: pkg.from, to: pkg.to, files: files.length });
  return pkg;
}

/** 列出某 agent 的收件/发件箱（按时间倒序；损坏的包跳过，不破坏整箱）。 */
export function listHandovers(home: string, agent: string, box: HandoverBox): HandoverPackage[] {
  const binding = resolveBotComputer(home, agent);
  if (!binding) throw new TeamError(`${agent} 还没有 Soul / 电脑（先跑 nyra soul init ${agent}）`);
  return listHandoversWithBinding(box, handoverRoots(home, [binding]).get(binding.computer.id)!);
}

/** listHandovers 的 async 等价（第 88 批；第 90 批箱目录读亦走 async）：文案/排序口径逐字一致。 */
export async function listHandoversAsync(home: string, agent: string, box: HandoverBox): Promise<HandoverPackage[]> {
  const binding = await resolveBotComputerAsync(home, agent);
  if (!binding) throw new TeamError(`${agent} 还没有 Soul / 电脑（先跑 nyra soul init ${agent}）`);
  return listHandoversWithBindingAsync(box, handoverRoots(home, [binding]).get(binding.computer.id)!);
}

/** 交接包文件名是否合规（双生共用判定核心）。 */
function isHandoverPackageFile(f: string): boolean {
  return HANDOVER_ID_RE.test(f.replace(/\.json$/, "")) && f.endsWith(".json");
}

/** 交接包解析（双生共用判定核心）：损坏/形状不对回 null，调用方按跳过/没找到处理。 */
function parseHandoverPackage(text: string): HandoverPackage | null {
  try {
    const pkg = JSON.parse(text) as HandoverPackage;
    if (pkg && typeof pkg === "object" && typeof pkg.id === "string") return pkg;
  } catch { /* 损坏的包 */ }
  return null;
}

function sortHandovers(out: HandoverPackage[]): HandoverPackage[] {
  return out.sort((a, b) => (a.at < b.at ? 1 : -1));
}

function listHandoversWithBinding(box: HandoverBox, root: string): HandoverPackage[] {
  const dir = boxDirFromRoot(root, box);
  const out: HandoverPackage[] = [];
  for (const f of readdirSync(dir)) {
    if (!isHandoverPackageFile(f)) continue;
    let text: string;
    try {
      text = readFileSync(join(dir, f), "utf-8");
    } catch {
      continue; /* 损坏/读不到的包跳过 */
    }
    const pkg = parseHandoverPackage(text);
    if (pkg) out.push(pkg);
  }
  return sortHandovers(out);
}

/** listHandoversWithBinding 的 async 等价（第 90 批）：建目录/列目录/读包走真 async IO。 */
async function listHandoversWithBindingAsync(box: HandoverBox, root: string): Promise<HandoverPackage[]> {
  const dir = await boxDirFromRootAsync(root, box);
  const out: HandoverPackage[] = [];
  for (const f of await readdirAsync(dir)) {
    if (!isHandoverPackageFile(f)) continue;
    let text: string;
    try {
      text = await readFileAsync(join(dir, f), "utf-8");
    } catch {
      continue; /* 读不到的包跳过（与同步版损坏跳过同口径） */
    }
    const pkg = parseHandoverPackage(text);
    if (pkg) out.push(pkg);
  }
  return sortHandovers(out);
}

/** 读一个交接包（inbox 或 outbox 里找）。 */
export function readHandover(home: string, agent: string, id: string): { pkg: HandoverPackage; box: HandoverBox } {
  if (!HANDOVER_ID_RE.test(id)) throw new TeamError(`交接包 id 格式不对：${id}`);
  const binding = resolveBotComputer(home, agent);
  if (!binding) throw new TeamError(`${agent} 还没有 Soul / 电脑`);
  return readHandoverWithBinding(id, handoverRoots(home, [binding]).get(binding.computer.id)!);
}

/** readHandover 的 async 等价（第 88 批；第 90 批读包亦走 async）：校验顺序/文案逐字一致。 */
export async function readHandoverAsync(home: string, agent: string, id: string): Promise<{ pkg: HandoverPackage; box: HandoverBox }> {
  if (!HANDOVER_ID_RE.test(id)) throw new TeamError(`交接包 id 格式不对：${id}`);
  const binding = await resolveBotComputerAsync(home, agent);
  if (!binding) throw new TeamError(`${agent} 还没有 Soul / 电脑`);
  return readHandoverWithBindingAsync(id, handoverRoots(home, [binding]).get(binding.computer.id)!);
}

function readHandoverWithBinding(id: string, root: string): { pkg: HandoverPackage; box: HandoverBox } {
  for (const box of ["inbox", "outbox"] as const) {
    const path = join(boxDirFromRoot(root, box), `${id}.json`);
    if (!existsSync(path)) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf-8");
    } catch {
      continue; /* 损坏的包当没找到处理（调用方按找不到报错） */
    }
    const pkg = parseHandoverPackage(text);
    if (pkg && pkg.id === id) return { pkg, box };
  }
  throw new TeamError(`找不到交接包 ${id}（先用 nyra team handover list 看 id）`);
}

/** readHandoverWithBinding 的 async 等价（第 90 批）：建目录/读包走真 async IO，查找顺序逐字一致。 */
async function readHandoverWithBindingAsync(id: string, root: string): Promise<{ pkg: HandoverPackage; box: HandoverBox }> {
  for (const box of ["inbox", "outbox"] as const) {
    const path = join(await boxDirFromRootAsync(root, box), `${id}.json`);
    let text: string;
    try {
      text = await readFileAsync(path, "utf-8");
    } catch {
      continue; /* 不存在/损坏的包当没找到处理（调用方按找不到报错） */
    }
    const pkg = parseHandoverPackage(text);
    if (pkg && pkg.id === id) return { pkg, box };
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

/**
 * ackHandover 的 async 等价（第 88 批；第 90 批包落盘/changelog/审计
 * 亦走 async）：读包与电脑绑定走 async 面，解析点位/校验顺序/文案
 * 与同步版逐字一致（契约验收第 91 批走 checkHandoverContractAsync）。
 */
export async function ackHandoverAsync(home: string, agent: string, id: string, opts?: { workdir?: string | undefined }): Promise<HandoverPackage> {
  const { pkg } = await readHandoverAsync(home, agent, id);
  if (pkg.to !== agent) throw new TeamError(`交接包 ${id} 不是发给 ${agent} 的（接收方是 ${pkg.to}），不能由你确认`);
  if (pkg.status === "accepted") return pkg;
  const contractId = pkg.contract_id ?? null;
  if (contractId) {
    const fromBinding = await resolveBotComputerAsync(home, pkg.from);
    const workdir = opts?.workdir ?? fromBinding?.workdir ?? null;
    if (!workdir) throw new TeamError(`交接包 ${id} 挂了交接契约 ${contractId}，但找不到 ${pkg.from} 的工作目录（用 --workdir 指定核对地）`);
    const outputText = pkg.files.map((f) => f.content ?? "").filter(Boolean).join("\n");
    const result = await checkHandoverContractAsync(home, contractId, { workdir, outputText });
    if (result.verdict !== "accepted") {
      const outcome = result.verdict === "sent-back" ? "没过已打回" : "没过已停下等人";
      if (fromBinding) await appendChangelogAtRootAsync(handoverRoots(home, [fromBinding]).get(fromBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，程序验收${outcome}）`);
      const toBinding = await resolveBotComputerAsync(home, pkg.to);
      if (toBinding) await appendChangelogAtRootAsync(handoverRoots(home, [toBinding]).get(toBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，程序验收${outcome}）`);
      await appendTeamAuditAsync(home, { kind: result.verdict === "sent-back" ? "handover_contract_sent_back" : "handover_contract_stopped", handover_id: id, contract_id: contractId, from: pkg.from, to: pkg.to });
      throw new TeamError(result.text);
    }
  }
  const accepted: HandoverPackage = { ...pkg, status: "accepted" };
  const data = JSON.stringify(accepted, null, 2) + "\n";
  const toBinding = await resolveBotComputerAsync(home, pkg.to);
  const fromBinding = await resolveBotComputerAsync(home, pkg.from);
  if (toBinding) await writeFileAsync(join(await boxDirFromRootAsync(handoverRoots(home, [toBinding]).get(toBinding.computer.id)!, "inbox"), `${id}.json`), data, { mode: 0o600 });
  if (fromBinding) await writeFileAsync(join(await boxDirFromRootAsync(handoverRoots(home, [fromBinding]).get(fromBinding.computer.id)!, "outbox"), `${id}.json`), data, { mode: 0o600 });
  if (toBinding) await appendChangelogAtRootAsync(handoverRoots(home, [toBinding]).get(toBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，已接下）`);
  if (fromBinding) await appendChangelogAtRootAsync(handoverRoots(home, [fromBinding]).get(fromBinding.computer.id)!, `${pkg.from} → ${pkg.to}：${pkg.task}（${id}，对方已接下）`);
  await appendTeamAuditAsync(home, { kind: "handover_accepted", handover_id: id, from: pkg.from, to: pkg.to });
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
const pkg = await sendHandoverAsync(home, { from, to, task, note, files, contractId: contractId ?? undefined });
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
const pkgs = await listHandoversAsync(home, agent, box);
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
const { pkg, box} = await readHandoverAsync(home, agent, id);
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
const pkg = await ackHandoverAsync(home, agent, id, { workdir: workdir ?? undefined });
emitTeamEvent(input, "team_handover_accepted", { handover_id: pkg.id, from: pkg.from, to: pkg.to});
process.stdout.write(`已接下交接包 ${id}：${pkg.task}（${pkg.from} → ${pkg.to}）\n`);
return 0;
}
process.stderr.write("用法：nyra team handover <send|list|show|ack>\n");
return 2;
}
