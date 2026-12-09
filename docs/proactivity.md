# 主动提醒（nanoMuse 第 9 件：Proactivity 旋钮）

nanoMuse 的做法：主动提醒默认克制——有一个旋钮（Off / Low / Default / High），
有静默时段，提醒分“到点了问一句”和“顺便告诉你”两类；无事的检查折叠成一行
`[quiet]`，不展开、不打扰。Nyra 的确定性版本：不调模型、不跨设备推送，
到点只在原对话问一句，问句只记进提醒账本与晨间简报的待决策。

## 档位（旋钮）

`~/.nyra/proactivity.json`（0600，原子写，损坏先备份再回默认值）：

| 档位 | 含义 |
|---|---|
| `off` | 什么都不做（只响应你亲手点的命令） |
| `low` | 只报到期的事（预期回复到了、待办到了） |
| `default`（默认） | 到期的事 + 设备上线触发（须配好触发器） |
| `high` | 再加上建议卡片（“顺便告诉你”的那一类） |

## 静默时段

默认 `22:00–08:00`（本地时间，跨夜窗口）。静默时段内：

- 检查照常跑，但**不打扰**：不发新消息、不写入收件箱，只在提醒账本
  `proactivity-checks.jsonl` 里留一行 `[quiet] 静默时段，不打扰`；
- 到点的预期回复**不被问掉**：静默时没问，出了时段再问（状态还是 pending）。

`nyra proactivity set --level <档位> [--quiet-start HH:MM] [--quiet-end HH:MM]` 改档位与时段。
开始等于结束表示全天静默（只有你亲手设了才有）。

## `[quiet]` 折叠

一次检查什么都没发现（无到期的事、无建议）时，只留一行：

```
[quiet] 没什么要提醒的
```

不展开、不写收件箱、不发消息。`nyra proactivity check` 手动跑一次也是同样口径；
`nyra proactivity status` 看上次检查留下的那行。

## 预期回复追踪

对话里认“等 X 到 Y 点发 Z”（或显式记）：

```
nyra proactivity expect 供应商 发报价 by 明天 15:00
```

到点在原对话问一句“供应商的发报价来了吗？”——问句只记进提醒账本与晨间简报的
待决策，**不跨设备推送**（传输层没接通前不假装推了）。

- 到点时间只认这几种，认不出就报错、不猜：`今天 15:00` / `明天 09:30` /
  `周五 15:00`（下一个周五）/ `2026-12-10 15:00` / `15:00`（今天这个点，过了就明天）。
- 每条预期回复**只问一次**：问过标 `asked`（带 `askedAt`），下轮不再重复问。
- `nyra proactivity expect-list` 看还在等的；`expect-arrived <id>` 标记“来了”；
  `expect-drop <id>` 不等了。id 可只给前几位。
- 存储：`~/.nyra/expected-replies.json`（0600），状态 pending / arrived / asked / dropped。

## 设备上线触发

hub 里一台设备刚上线（`lastSeen` 在最近 10 分钟内、且之前没派发过），按
`device.online` 触发器进任务队列：

```
nyra events add --source device --name "设备上线提醒" --task "设备 {{event.payload.device_name}} 上线了，看看要不要同步点东西"
```

（`--event` 不给时默认 `device.online`。触发器任务只允许 `readonly` 或 `auto`，
与 webhook / Gmail 同规则。）

- 同一设备同一个 `lastSeen` 只派发一次（防上下线抖动刷屏）；同一分钟内重复上线
  也只派发一次（事件 id 按分钟分桶去重）；
- 没配 `device.online` 触发器时静默返回，不报错、不入队；
- 手动查一遍：`nyra proactivity devices`（档位须是 default/high 才会派发）；
- 守护进程（`nyra schedule daemon`）每轮顺带查一次：档位 off 或静默时段内跳过，
  到点的提醒打出来，设备上线按触发器派发。

## 会前提醒（第 6 批，nanoMuse N9）

会议快开始时提醒一次（默认提前 15 分钟，可配 1–1440 分钟）。事件从哪来见
`docs/calendar.md`——只从用户手动加的或导的 `.ics` 来，**Nyra 没有日历连接器，
读不到 Google/Outlook 日程**。

```bash
nyra calendar add --title "需求评审" --start "2026-12-10 15:00"
nyra events add --source calendar --name "会前提醒" --task "会议将开始：{{event.summary}}" --mode readonly
nyra calendar check    # 手动跑一次轮询
```

- 守护进程每轮顺带扫一次本地事件文件；提醒档位 `off` 时跳过；**静默时段不拦
  会前提醒**——会议时间是用户自己定的，到点该说的事就该说；
- 同一事件 + 同一提前量只提醒一次；改了提前量会重新提醒一次；
- 已经开始的会议不补提醒（漏掉一轮就错过，见 `docs/event-triggers.md`）；
- 提醒只进任务队列，不跨设备推送。

## 守护进程与晨间简报

- 守护进程每轮跑一次主动检查（见上）；失败只记 stderr，不破坏定时任务。
- 提醒句进晨间简报的待决策（只捎带最近几句，不展开全文）。

## 落盘与证据

- `proactivity.json`（0600）：档位 + 静默时段。
- `expected-replies.json`（0600）：预期回复清单。
- `proactivity-checks.jsonl`（0600，append-only）：每次检查一行（时间、档位、是否 quiet、到期数、提醒数、一行折叠）。
- `device-online-seen.json`（0600）：每台设备上次派发时见过的 `lastSeen`。
- 证据链：`evidence/proactivity/` 里记 `proactivity_check` / `proactivity_expect_added` /
  `proactivity_expect_arrived` / `proactivity_expect_asked` / `device_online_triggered`
 （只记计数与短 id，不记提醒正文、不记设备名）；运行事件类型已注册进
  `src/runs.ts` 的 `EVENT_FIELDS`。注：这些事件目前走审计记账（CLI/守护进程路径没有
  运行上下文，不走 `RunStore.appendEvent`，与 `dream_run` 的先例一致）。

## 命令

```
nyra proactivity status                       看档位、静默时段、待等的回复、上次检查
nyra proactivity set --level off|low|default|high [--quiet-start HH:MM] [--quiet-end HH:MM]
nyra proactivity check                        现在跑一次主动检查
nyra proactivity expect <谁> <等什么> by <到点时间>
nyra proactivity expect-list                  看还在等的回复
nyra proactivity expect-arrived <id>          标记“来了”
nyra proactivity expect-drop <id>             不等了
nyra proactivity devices                      现在查一遍刚上线的设备并按触发器派发
```

## 诚实边界

- 只在临时 home 上验过；提醒不跨设备推送（传输层没接通），“问一句”目前只记账本与简报；
- 设备上线只认 hub 里已登记的设备（`nyra hub` 登记），`lastSeen` 靠设备心跳更新，
  心跳停了的设备不会误报上线；
- 会议前提醒（nanoMuse N9 里的 before-meeting trigger）第 6 批已做（见上节与
  `docs/calendar.md`）：事件只从手动加或导的 `.ics` 来，没有日历连接器；已开始
  的会议不补提醒；全天事件与 `RRULE` 重复场次不参与提醒。
