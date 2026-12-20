# 持续项目伙伴状态（第 135 批）

审计现状：`goal.ts` 有目标陈述、动态清单与逐项验证；
`responsibilities.ts` 是周期巡查；heartbeat 承诺账本与项目脱节。
决策、风险、卡点、承诺截止没有统一结构，也没有「哪些事情卡住了」
的明示检测与状态汇总导出——每次都要从新对话里重新拼。

## 结构（src/projectState.ts，纯结构无 IO）

`ProjectTracker` 维护一个项目的状态：

- 目标：项目名 + 目标陈述 + 状态（active/paused/completed/cancelled）。
- 决策：文本 + 理由 + 时间；新决策可替代旧决策（旧的标 superseded
  并指到新决策，不删除历史）。
- 风险：等级 low/medium/high，状态 open/mitigated/closed。
- 卡点：文本 + 负责人 + 起始时间，解决后记 resolvedAt。
- 承诺：文本 + 负责人 + 截止时间，状态 open/done/dropped。
- 进展：时间 + 一句话，`lastProgressAt` 随之推进。

各列表有界（决策/风险/卡点/承诺各 200 条、进展 500 条），超限明示
抛错不静默丢。`toState`/`fromState` 往返校验（坏状态、重复 id、
坏时间一律拒绝）。`projectFromGoal` 可从 goal.ts 目标对象形状派生
（已验证清单项记进展、未通过项记卡点，不编决策/风险/承诺）。

## 卡住检测（detectStuck）

只判 active 项目；paused/completed/cancelled 明示不判（暂停是人
定的，不冒充卡住）。阈值 `staleDays` 默认 7 天，发现四类：

- `stale` / `no_progress`：超阈值无进展记录 / 建项超阈值仍无进展。
- `commitment_overdue`：承诺已过截止仍 open，报超期天数与负责人。
- `blocker_open_long`：卡点开着超阈值未解决。
- `risk_high_open`：高风险 open 超阈值未缓解。

检测只明示，不自动处置、不自动提醒、不改状态。

## 汇总与导出

`summarizeProject` 给健康口径（确定性写死）：终态 `done`、暂停
`paused`、有卡住发现 `stuck`、否则有未决卡点/高风险/超期承诺
`at_risk`、其余 `on_track`；另含未决计数、下一截止、最近进展。
`exportProjectSummary` 导出 Markdown：目标、卡住检测、决策（含被
替代标记）、风险、卡点、承诺（超期明示）、近期进展；空节写「无」，
不留白假装没这回事。

## 残余

- 未接 CLI/工具/网关/briefing，状态落盘与多项目账本由调用方负责。
- 不自动从对话/邮件抽取决策、承诺（抽取须人确认，不在本批）。
- 卡住发现不自动进收件箱/提醒；与 heartbeat 承诺账本未合并。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做，工具总数仍 66。
