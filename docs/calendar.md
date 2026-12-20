# 日历事件（第 6 批，会前提醒的输入端，2026-12-09）

> 会前提醒（nanoMuse N9）的事件从这里来。先把话说在前面：**Nyra 没有日历
> 连接器，读不到用户的 Google/Outlook 日程，也没有“已连接日历”这种状态。**
> 事件只从两个地方来，都是用户自己的数据：手动加，或从 `.ics` 文件导入。
> 这份文档不写“接通日历”的假话；真要接外部日历，是下一批的事（要先有
> 连接器 + 用户授权）。

## 用法

```bash
nyra calendar add --title "需求评审" --start "2026-12-10 15:00" [--end "2026-12-10 16:00"] [--location "3 楼"]
nyra calendar list                  # 只列未来的
nyra calendar list --all            # 全部（含过去的）
nyra calendar remove <id 前缀>      # id 可只给前几位
nyra calendar import <文件.ics>     # 从 Google/Outlook 导出的 .ics
nyra calendar check                 # 立即跑一次会前提醒轮询（不走守护进程）
```

开始时间只认这几种，认不出就报错、不猜：

- `2026-12-10 15:00` / `2026-12-10T15:00`（本地时间，秒可写可不写）
- `2026-12-10T15:00:00Z`（UTC）
- `2026-12-10T15:00:00+08:00`（带偏移的 ISO）

`2026-02-30` 这种不存在的日期也报错。标题不超过 200 字符；结束时间（给了的话）
必须晚于开始时间。

## .ics 导入

只认 `VEVENT` 块里的 `UID` / `SUMMARY` / `DTSTART` / `DTEND` / `LOCATION`，
其余属性忽略；折行（下一行以空格或 Tab 开头）先展开。

- `DTSTART` 三种都认：`...Z`（UTC）、带 `TZID=` 的（用 `Intl` 换算，认不出的
  时区跳过、不猜）、浮动时间（按本地时间算）。
- **全天事件（`VALUE=DATE`）不导入**：没有“开始前 N 分钟”可言，导入时计入
  `skippedAllDay`。
- 时间格式不对、时区认不出、缺 `DTSTART`/`SUMMARY` 的，跳过并计入
  `skippedInvalid`。
- 同一个 `UID` 导两次只留一份（第二次计入 `skippedDuplicate`）。

导入完会打一行：`导入 N 个事件（跳过全天事件 A 个、无法解析 B 个、重复 C 个）`——
跳过的都报出来，不静默丢数据。

## 存储

`~/.nyra/event-sources/calendar.json`（0600，原子写），与 Gmail 轮询的状态文件
同目录；损坏先备份再按空处理。事件上限 500 个，超过时先清 7 天前的旧事件，
再清最早的。

## 会前提醒怎么触发

见 `docs/event-triggers.md` 的“会前提醒触发”一节。简述：

```bash
nyra events add --source calendar --name "会前提醒" --task "会议将开始：{{event.summary}}" --mode readonly
# --event 不给时默认 calendar.meeting_soon；提前量默认 15 分钟：
nyra events add --source calendar --name "提前半小时提醒" --task "会议将开始：{{event.summary}}" --lead-minutes 30
```

- 触发器来源 `calendar`，事件只能是 `calendar.meeting_soon`（轮询只会发出这
  一种事件，别的事件名建的时候就拦住，免得建个永远不会命中的死触发器）。
- 提前量 `--lead-minutes`：1–1440 分钟的整数（1 分钟到 1 天），默认 15。
- 守护进程（`nyra schedule daemon`）每轮顺带扫一次本地事件文件；提醒档位
  `off` 时跳过（会前提醒也是提醒，用户关提醒时不打扰）；**静默时段不拦会前
  提醒**——会议时间是用户自己定的，到点该说的事就该说。
- 同一事件 + 同一提前量只提醒一次（事件 id 里带提前量：`calendar.meeting_soon:
  <事件 id>:lead<分钟>`，重复轮询靠投递记录去重）；改了提前量会换一个 id、
  重新提醒一次。
- 已经开始的会议不补提醒：守护进程每轮都跑，漏掉一轮就错过——这条写明了，
  不假装“一定不会漏”。

## 已知限制

- 没有日历连接器：Google/Outlook/苹果日历的实时同步都没有；事件要靠手动加
  或导 `.ics`，导一次是一次的快照。
- 全天事件不参与提醒；重复事件（`RRULE`）不展开——`.ics` 里带 `RRULE` 的只按
  `DTSTART` 那一次算，重复的场次不会自动出现。
- 提醒只进任务队列（`readonly`/`auto`，与触发器同规则），不跨设备推送。
- 只在临时 home 上验过；真机没跑；Windows/macOS 真机未验证。

## 日程/会议闭环结构（第 143 批）

新叶模块 `src/scheduleLoop.ts`（纯结构、零依赖、不读盘）：

- **冲突检测** `detectConflicts`：真重叠报重叠分钟数；不重叠但
  间隔小于 buffer 报赶场（不冒充冲突）；结束时间为估算
  （`end: null` 按默认 60 分钟）时明示 `assumedEnd`。
- **可用时间** `findFreeSlots`：窗口内合并忙碌区间（含 buffer
  膨胀），按步长对齐、只回够时长的空档；工作时段由调用方用
  窗口表达，不猜作息。`checkProposedSlot` 做拟定时间预检，
  只报不自动改期。
- **会议材料清单** `buildMeetingPrep`：议程/参会人/材料/待决策/
  地点或链接/冲突预检逐项核，缺项进 `missing` 明示，发送邀请
  前交还机主确认，不编造已备好。
- **纪要→待办** `extractMinutesActions`：沿用「待办:/决定:」
  行约定，解析 `@负责人` 与截止（`截止 YYYY-MM-DD`，或
  明天/后天 + 会议日期锚点）；解析不到留 null 明示。
- **承诺跟进** `followUpCommitments`：超期/临期/无截止/无负责
  人分桶，只明示不自动催办；`exportScheduleSummary` 导出
  Markdown 汇总，空节写「无」。

残余：CLI/工具/网关/briefing 接线、参会人可用性跨人合并、
自动改期建议、纪要待办自动进任务队列、真接 Google/Outlook
日历双向同步未做（本地假日程守卫 6 项，不假装已通）。
