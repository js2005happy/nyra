// src/phoneKeepalive.ts — 第 11 批：vivo 保活（V2408A / iQOO 13、Android 15、OriginOS 5）。
//
// vivo 的脾气（Mika 报告 §2.1 + 设计文档 §6）：后台耗电管理会冻后台、
// 自启动默认关、i 管家会清理、无障碍服务可能几小时内被系统关掉。
// 四项里只有“服务还活着”是手机端能上报的（service.status 心跳，
// 90 秒没报就当掉了）；其余三项只能由用户亲手确认——Nyra 不编造
// “已设置”，没确认的就写“未知”，并把去哪点写清楚。
import { readPhoneState, writePhoneState } from "./phone.ts";
import { recordStandaloneEvent } from "./runs.ts";

/** 服务心跳超过这么久没报，就当无障碍服务已停（与 hub 90 秒静默一致）。 */
export const PHONE_SERVICE_SILENT_MS = 90 * 1000;

export interface KeepaliveItem {
  id: string;
  title: string;
  /** OriginOS 5 上的点法（用户亲手做）。 */
  steps: string;
  /** 谁能核实：手机上报 / 只能用户亲手确认。 */
  check: "phone-reported" | "user-confirmed";
}

export const VIVO_KEEPALIVE_ITEMS: readonly KeepaliveItem[] = [
  {
    id: "background-power",
    title: "后台耗电管理：允许后台高耗电",
    steps: "设置 › 电池 › 后台耗电管理 › Nyra › 选“允许后台高耗电”",
    check: "user-confirmed",
  },
  {
    id: "autostart",
    title: "自启动：开",
    steps: "设置 › 应用与权限 › 应用管理 › Nyra › 自启动 › 打开",
    check: "user-confirmed",
  },
  {
    id: "task-lock",
    title: "最近任务里锁定 Nyra",
    steps: "点“最近任务”键 › 找到 Nyra 卡片 › 点卡片右上角的小锁（或下拉卡片点锁定），锁上后清后台也不会清掉它",
    check: "user-confirmed",
  },
  {
    id: "no-clean",
    title: "i 管家：别一键清理掉 Nyra",
    steps: "i 管家 › 空间清理 › 把 Nyra 加进白名单（或清理时别勾 Nyra）；别手滑点“一键清理”",
    check: "user-confirmed",
  },
];

export type KeepaliveItemStatus = "ok" | "unknown";

export interface KeepaliveCheckResult {
  /** 手机端无障碍服务最近一次心跳在不在 90 秒内（手机上报的唯一一项）。 */
  serviceAlive: boolean;
  lastServiceSeen: string | null;
  items: { id: string; title: string; status: KeepaliveItemStatus; steps: string }[];
}

/** 核对保活：服务活没活看心跳，其余三项看用户在 phone.json 里确认过没有。 */
export function checkPhoneKeepalive(home: string, now = Date.now()): KeepaliveCheckResult {
  const state = readPhoneState(home);
  const confirmed = new Set(state?.keepaliveConfirmed ?? []);
  const lastSeen = state?.lastServiceSeen ?? null;
  const serviceAlive = lastSeen !== null && now - new Date(lastSeen).getTime() <= PHONE_SERVICE_SILENT_MS;
  recordStandaloneEvent(home, "phone_keepalive_checked", { service_alive: serviceAlive });
  return {
    serviceAlive,
    lastServiceSeen: lastSeen,
    items: VIVO_KEEPALIVE_ITEMS.map((item) => ({
      id: item.id,
      title: item.title,
      status: confirmed.has(item.id) ? "ok" : "unknown",
      steps: item.steps,
    })),
  };
}

/**
 * 用户亲手做完一项后来认领（机主自认，存进 phone.json；不是程序代点的）。
 * id 不在四项里返回 false，不写。
 */
export function confirmKeepaliveItem(home: string, itemId: string): boolean {
  if (!VIVO_KEEPALIVE_ITEMS.some((i) => i.id === itemId)) return false;
  const state = readPhoneState(home);
  if (!state) return false;
  const confirmed = new Set(state.keepaliveConfirmed ?? []);
  confirmed.add(itemId);
  writePhoneState(home, { ...state, keepaliveConfirmed: [...confirmed].sort() });
  return true;
}

/** 保活核对的展示行（CLI 用；未知项直接写“未确认”，不编造成已设置）。 */
export function formatKeepaliveCheck(result: KeepaliveCheckResult): string {
  const lines = [
    `无障碍服务：${result.serviceAlive ? "活着" : "没报心跳（90 秒内没收到手机上报，可能已停或手机不在线）"}${result.lastServiceSeen ? `（最近一次心跳 ${result.lastServiceSeen}）` : ""}`,
  ];
  for (const item of result.items) {
    lines.push(`  [${item.status === "ok" ? "已确认" : "未确认"}] ${item.title}——${item.steps}`);
  }
  lines.push("认领一项：nyra phone keepalive confirm <background-power|autostart|task-lock|no-clean>");
  return lines.join("\n");
}
