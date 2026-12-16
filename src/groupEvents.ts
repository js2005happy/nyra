// src/groupEvents.ts — 群事件流叶子模块（第 85 批自 chiefGroup 抽出）。
// 零 import：gateway 字段初始化 groupEvents 只拉本叶子，不再因
// GroupEventHub 同步拉 chiefGroup（chiefGroup 仍静态进 gateway
// 闭包是同步公开面 sessionsView/listChiefRuns 等的登记残余，
// 与本叶子无关）。chiefGroup 再导出本模块，旧导入路径不变。

export interface GroupEvent {
  seq: number;
  type: string;
  data: Record<string, unknown>;
  ts: number;
}

/** 每个群一条内存事件流（网关进程内；重启后从 0 开始，手机端重新拉群记录即可）。 */
export class GroupEventHub {
  private rooms = new Map<string, GroupEvent[]>();
  private seqs = new Map<string, number>();
  constructor(private readonly cap = 500) {}

  push(roomId: string, type: string, data: Record<string, unknown>): GroupEvent {
    const seq = (this.seqs.get(roomId) ?? 0) + 1;
    this.seqs.set(roomId, seq);
    const ev: GroupEvent = { seq, type, data, ts: Date.now() / 1000 };
    const list = this.rooms.get(roomId) ?? [];
    list.push(ev);
    if (list.length > this.cap) list.splice(0, list.length - this.cap);
    this.rooms.set(roomId, list);
    return ev;
  }

  since(roomId: string, seq: number): { events: GroupEvent[]; next: number } {
    const list = this.rooms.get(roomId) ?? [];
    const events = list.filter((e) => e.seq > seq);
    return { events, next: this.seqs.get(roomId) ?? 0 };
  }
}
