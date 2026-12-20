// src/phoneSkills.ts — 技能学习环（Poki 第 5 件 + Mika P11 demo 转技能）。
//
// 任务做完后，把“每一步实际碰到的东西”存成一条技能，供下次同类任务复用：
// - 每步记的是碰到的控件（角色、标签、标识、坐标），不记“第几步”——
//   步骤号是死的，控件是活的；界面一变，步骤号就错，控件还能再找。
// - 运行时等目标出现、绝不猜：技能里没有的元素，现场等它出现，
//   等不到就卡住（卡住走 decider.ts 的中途决策器）。
// - 输入变参数：打字的内容存成参数 {{text_1}}，不把用户打的字写死进技能。
// - 安全字段的文本不存：密码框里打了什么，技能里只记“这里有个密码框”。
// - 连续两次卡住，技能过期（stale），不再推荐，直到重新存过。
// - `finish` 时多步任务建议存成技能（见 suggestSaveSkill）。
//
// 上限：200 条技能 / 50 条笔记（Poki 的 caps）；技能文件 0600，
// 与 phone.json 同一目录。
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { EvidenceStore } from "./evidence.ts";
import { resolveNyraHome } from "./memory.ts";
import { atomicWriteFileSync } from "./fsyncCoalesce.ts";
import type { PhoneBounds, PhoneScreenSnapshot } from "./phone.ts";

export const MAX_PHONE_SKILLS = 200;
export const MAX_PHONE_SKILL_NOTES = 50;
/** 连续卡住几次算过期。 */
export const SKILL_STALE_AFTER_STALLS = 2;

/** 技能的一步：这一步碰到了什么控件（角色、标签、标识、坐标）。 */
export interface SkillStep {
  /** 控件角色：button / input / text / password 等。 */
  role: string;
  /** 可见文字（密码框为空，见 recordSkillStep）。 */
  label: string;
  /** 控件标识（元素 id 或 resource-id），现场按它再找。 */
  identifier: string;
  /** 控件位置（上次看到时的坐标，仅供参考，现场以元素为准）。 */
  bounds: PhoneBounds | null;
  /** 这一步的动作：tap / type / submit 等。 */
  action: string;
  /** 打字内容对应的参数名（如 {{text_1}}），非输入步骤为空。 */
  param: string | null;
}

/** 以前卡住时记下的老办法：卡在什么样，就用什么办法过去。 */
export interface SkillFix {
  /** 卡住的样子（如“找不到‘下一步’按钮”）。 */
  pattern: string;
  /** 当时管用的办法（如“等 3 秒再找一次”）。 */
  fix: string;
  addedAt: string;
}

export interface PhoneSkill {
  id: string;
  name: string;
  app: string;
  steps: SkillStep[];
  /** 输入参数名，如 ["text_1"]。 */
  params: string[];
  /** 以前卡住时记下的老办法。 */
  fixes: SkillFix[];
  /** 锁定的技能不能改（用户亲手锁的才改不了）。 */
  locked: boolean;
  /** 过期：连续卡住两次后不再推荐，直到重新存过。 */
  stale: boolean;
  /** 连续卡住次数（成功一次清零）。 */
  stalls: number;
  /** 用过几次。 */
  uses: number;
  createdAt: string;
  updatedAt: string;
}

export interface PhoneSkillNote {
  id: string;
  skillId: string;
  text: string;
  createdAt: string;
}

const PHONE_SKILLS_FILE = "phone-skills.json";
const PHONE_SKILL_NOTES_FILE = "phone-skill-notes.json";

function skillsPath(home: string): string {
  return join(home, ".nyra", PHONE_SKILLS_FILE);
}

function notesPath(home: string): string {
  return join(home, ".nyra", PHONE_SKILL_NOTES_FILE);
}

/**
 * 读技能/笔记账本。不存在回 fallback；损坏（含形状不对、读错误）先
 * 复制备份再抛错（第 43 批：第 42 批口径，损坏不当空账回写）——旧口径
 * 回空数组后，下一次 savePhoneSkill/addPhoneSkillNote 会整表覆盖，
 * 全部技能/笔记一起丢。备份用固定名 .corrupt 覆盖复制；原文件不动。
 * 写路径（save/delete/addNote）捕获后跳过不回写，见各函数。
 */
function readJsonFile<T>(path: string, fallback: T): T {
  let raw: string;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return fallback;
    throw err;
  }
  try {
    const data = JSON.parse(raw) as T;
    if (Array.isArray(fallback) && !Array.isArray(data)) throw new Error("phone skills shape invalid");
    return data;
  } catch {
    const backup = `${path}.corrupt`;
    try { copyCorruptIfUnchangedSync(path, backup, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
    throw new Error(`手机技能账本已损坏（已备份到 ${backup}，原文件保留），请检查后恢复或删除重建：${path}`);
  }
}

function writeJsonFile0600(path: string, value: unknown): void {
  // 第 43 批：直写入口同样拒绝覆盖损坏原文件（saveConfig 同款守卫）——
  // 调用方拿着别处来的整表直接写时，也不能把损坏账本静默抹掉。
  if (existsSync(path)) {
    const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
    try {
      const existing = JSON.parse(readFileSync(path, "utf-8")) as unknown;
      if (!Array.isArray(existing)) throw new Error("phone skills shape invalid");
    } catch {
      const backup = `${path}.corrupt`;
      try { copyCorruptIfUnchangedSync(path, backup, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
      throw new Error(`手机技能账本已损坏，拒绝覆盖保存（已备份到 ${backup}，原文件保留），请检查后恢复或删除重建：${path}`);
    }
  }
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  atomicWriteFileSync(path, JSON.stringify(value, null, 2) + "\n", { durability: "coalesced" }); // 第 48 批 wx+随机 tmp
}

export function readPhoneSkills(home: string): PhoneSkill[] {
  return readJsonFile<PhoneSkill[]>(skillsPath(home), []);
}

export function writePhoneSkills(home: string, skills: PhoneSkill[]): void {
  writeJsonFile0600(skillsPath(home), skills);
}

export function readPhoneSkillNotes(home: string): PhoneSkillNote[] {
  return readJsonFile<PhoneSkillNote[]>(notesPath(home), []);
}

export function findPhoneSkill(home: string, id: string): PhoneSkill | null {
  return readPhoneSkills(home).find((s) => s.id === id) ?? null;
}

/** 存技能落盘核（第 97 批抽出，sync/async 共用）：只写账本，保存事件由调用方记。 */
function savePhoneSkillCore(home: string, skill: PhoneSkill): PhoneSkill | null {
  let skills: PhoneSkill[];
  try {
    skills = readPhoneSkills(home);
  } catch {
    // 第 43 批：账本损坏本轮跳过且不回写（返回 null 与锁定/达上限同口径，
    // 手机任务循环记一笔没存下即可，不被损坏账本拖崩）。
    return null;
  }
  const existing = skills.find((s) => s.id === skill.id);
  if (existing?.locked) return null;
  if (!existing && skills.length >= MAX_PHONE_SKILLS) return null;
  const now = new Date().toISOString();
  const toSave: PhoneSkill = { ...skill, updatedAt: now };
  if (existing) {
    Object.assign(existing, toSave);
  } else {
    skills.push({ ...toSave, createdAt: toSave.createdAt || now });
  }
  writePhoneSkills(home, skills);
  return toSave;
}

/**
 * 存一条技能。锁定的技能不让改（返回 null）；超过 200 条时不让新存
 * （返回 null，先删旧的再存）。
 * @deprecated 第 97 批登记：async 路径改用 savePhoneSkillAsync；同步版保留兼容。
 */
export function savePhoneSkill(home: string, skill: PhoneSkill): PhoneSkill | null {
  const saved = savePhoneSkillCore(home, skill);
  if (saved) recordPhoneSkillSavedEvent(home, saved);
  return saved;
}

/** savePhoneSkill 的 async 等价（第 97 批）：保存事件证据走 createAsync+saveAsync，失败不拦口径一致。 */
export async function savePhoneSkillAsync(home: string, skill: PhoneSkill): Promise<PhoneSkill | null> {
  const saved = savePhoneSkillCore(home, skill);
  if (saved) await recordPhoneSkillSavedEventAsync(home, saved);
  return saved;
}

/**
 * 技能保存事件走证据账本（与语音桥事件同款），不走独立运行记录：
 * 独立运行每记一条要建运行目录 + 多次 fsync，200 条上限的测试
 * （K7）会因此超时；证据账本一次写盘，保存本身不受影响。
 * 只记技能 id、App、步数。
 */
/** @deprecated 第 97 批登记：async 路径改用 recordPhoneSkillSavedEventAsync；同步版保留兼容。 */
function recordPhoneSkillSavedEvent(home: string, skill: PhoneSkill): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "phone-skills").save(
      "phone_skill_saved",
      `phone_skill_saved://${skill.id}`,
      `phone_skill_saved\n技能：${skill.id}\nApp：${skill.app}\n步数：${skill.steps.length}`,
    );
  } catch { /* 事件写失败不破坏保存本身 */ }
}

/** recordPhoneSkillSavedEvent 的 async 等价（第 97 批）：证据走 createAsync+saveAsync，失败不拦口径一致。 */
async function recordPhoneSkillSavedEventAsync(home: string, skill: PhoneSkill): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "phone-skills")).saveAsync(
      "phone_skill_saved",
      `phone_skill_saved://${skill.id}`,
      `phone_skill_saved\n技能：${skill.id}\nApp：${skill.app}\n步数：${skill.steps.length}`,
    );
  } catch { /* 事件写失败不破坏保存本身 */ }
}

export function deletePhoneSkill(home: string, id: string): boolean {
  let skills: PhoneSkill[];
  try {
    skills = readPhoneSkills(home);
  } catch {
    return false; // 第 43 批：账本损坏跳过不回写（同 savePhoneSkill）。
  }
  const kept = skills.filter((s) => s.id !== id);
  if (kept.length === skills.length) return false;
  writePhoneSkills(home, kept);
  return true;
}

/**
 * 从一次读屏里记下一步：碰到的控件是什么（角色、标签、标识、坐标）。
 * 安全字段（密码框）的文本不存——label 留空，只记“这里有个密码框”。
 */
export function recordSkillStep(
  snapshot: PhoneScreenSnapshot,
  elementId: string,
  action: string,
  param: string | null = null,
): SkillStep | null {
  const el = snapshot.elements.find((e) => e.id === elementId);
  if (!el) return null;
  const secure = el.kind === "password";
  return {
    role: el.kind,
    label: secure ? "" : el.text,
    identifier: el.id,
    bounds: el.bounds ?? null,
    action,
    param,
  };
}

/** 打字内容变参数：把技能里写死的那段字换成 {{text_1}} 这类参数名。 */
export function parameterizeSkillText(skill: PhoneSkill, paramName: string): PhoneSkill {
  const steps = skill.steps.map((s) => (s.action === "type" ? { ...s, param: `{{${paramName}}}` } : s));
  const params = skill.params.includes(paramName) ? skill.params : [...skill.params, paramName];
  return { ...skill, steps, params };
}

/** 技能过期判定：连续卡住两次。 */
export function isSkillStale(skill: PhoneSkill): boolean {
  return skill.stalls >= SKILL_STALE_AFTER_STALLS || skill.stale;
}

/** 卡住一次：连续卡住次数 +1，够两次就过期。 */
export function noteSkillStall(skill: PhoneSkill): PhoneSkill {
  const stalls = skill.stalls + 1;
  return { ...skill, stalls, stale: stalls >= SKILL_STALE_AFTER_STALLS };
}

/** 成功一次：连续卡住清零，用过次数 +1。 */
export function noteSkillSuccess(skill: PhoneSkill): PhoneSkill {
  return { ...skill, stalls: 0, stale: false, uses: skill.uses + 1 };
}

/** 把一个成功的新办法写回技能（卡住时先用老办法，见 decider.ts）。 */
export function addSkillFix(skill: PhoneSkill, pattern: string, fix: string): PhoneSkill {
  if (skill.locked) return skill;
  const fixes = skill.fixes.some((f) => f.pattern === pattern && f.fix === fix)
    ? skill.fixes
    : [...skill.fixes, { pattern, fix, addedAt: new Date().toISOString() }];
  return { ...skill, fixes };
}

/** 按卡住的样子找老办法；没有返回 null。 */
export function findSkillFix(skill: PhoneSkill, pattern: string): SkillFix | null {
  return skill.fixes.find((f) => f.pattern === pattern) ?? null;
}

/**
 * `finish` 时的建议：多步任务（≥2 步）值得存成技能，单步的不用。
 * 返回建议文本，没有返回 null。注意：这里不点名任何 CLI 命令——
 * 技能由运行时（手机操作循环）拿着记下的步骤调用 savePhoneSkill 存，
 * 没有“nyra phone skill save”这条命令，别让用户去跑一条不存在的命令。
 */
export function suggestSaveSkill(steps: SkillStep[], app: string): string | null {
  if (steps.length < 2) return null;
  return `这任务走了 ${steps.length} 步（${app}），值得存成技能，下次同类任务直接复用。`;
}

/** 给一条技能加笔记；超过 50 条笔记时不让新加（返回 null）。 */
export function addPhoneSkillNote(home: string, skillId: string, text: string): PhoneSkillNote | null {
  let notes: PhoneSkillNote[];
  try {
    notes = readPhoneSkillNotes(home);
  } catch {
    return null; // 第 43 批：账本损坏跳过不回写（同 savePhoneSkill）。
  }
  if (notes.length >= MAX_PHONE_SKILL_NOTES) return null;
  const note: PhoneSkillNote = { id: randomUUID(), skillId, text, createdAt: new Date().toISOString() };
  notes.push(note);
  writeJsonFile0600(notesPath(home), notes);
  return note;
}

/** 新建一条空技能（供 CLI 与后续接线用）。 */
export function newPhoneSkill(name: string, app: string): PhoneSkill {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    name,
    app,
    steps: [],
    params: [],
    fixes: [],
    locked: false,
    stale: false,
    stalls: 0,
    uses: 0,
    createdAt: now,
    updatedAt: now,
  };
}
