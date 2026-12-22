# 企业治理控制面（缺口 43，第一批：DSH-1 + DSH-2 + G-4 的治理部分）

Bot 往企业方向走，第一件要补的不是功能，是治理：谁有权让它干什么、策略
改了旧授权还算不算数、没人看着的时候它能不能自己接活、自优化的提议谁拍
板。本批（2026-11-21，7×24 无人值守第三批，带刹车）立了四件东西：

- **版本化 Policy**（DSH-1）：策略每次改动算一个版本哈希；
- **不可变 Mandate**（DSH-1）：授权绑定发布时的 Policy 版本与哈希，不可变，
  恢复/续跑前按当前 Policy 重验证；
- **observe / auto 两档 + 干跑记录**（DSH-2）：Bot 主动工作默认 observe，
  评估通过只记“如果放行会接”，不真干；
- **带人批的自优化环**（G-4）：提议只起草，须人批才生效，三数据集 +
  holdout 定放行。

SSO/SCIM、分层成本上限、审计导出是缺口 43 定义里剩下的活，本批不做（见
末尾“本批没做的事”）。

## Policy：版本化策略

账本 `~/.nyra/governance-policy.json`（原子写 0600，损坏先备份再抛错），
一节 `current` + 历史（最多 50 个版本）。

```bash
# 发布新版策略（--reason 必填，写清楚为什么改）
nyra governance policy publish --reason "收紧 git 写操作" \
  --deny "Bash(git *)" --allow "Read" --ask "Edit"
# 不给规则 = 沿用当前策略的规则；首次发布用默认空规则
nyra governance policy publish --reason "只改原因"
nyra governance policy show [--json]
nyra governance policy list [--json]
```

- 版本号从 1 起，每次发布 +1；哈希 = SHA-256（版本号 + 范围 + 三档规则，
  规则排序后算），改动一行规则就换哈希。
- 规则写坏了直接拒绝发布（`parseRules` 的 warnings 非空就抛错），不静默
  丢规则——写了以为挡住了、实际没生效，是最危险的静默失效。
- 发布时通知受影响的工单：仍在 active、绑定旧版本 Policy 的授权所覆盖的
  任务板任务（未终态的 queued / working / review），同时写一条收件箱消息
  （`nyra governance`，`policy_changed`）。通知写不上不拦发布，但会打印
  一句说明。

## Mandate：不可变授权

账本 `~/.nyra/governance-mandates.json`（原子写 0600）。Mandate 的字段：

| 字段 | 含义 |
| --- | --- |
| `id` | `md_` + 12 位 hex |
| `scope` | 范围，例如 `agent:nyra`、`global`、`run:<id>`、`task:<id>` |
| `strength` | `observe` / `auto`（签发时定，不可改） |
| `rules` | 授权自带的 allow / ask / deny 规则（可空） |
| `issuer` | 发送者身份（谁签的） |
| `channel` | 接收方式：`cli` / `telegram` / `discord` / `api` / `gateway` |
| `policyVersion` / `policyHash` | 签发时绑定的 Policy 版本与哈希 |
| `status` | `active` / `superseded` / `revoked` |

```bash
nyra governance mandate issue --scope agent:nyra --issuer owner \
  [--strength observe|auto] [--channel cli] [--allow "Bash(git *)"]
nyra governance mandate list [--status active|superseded|revoked] [--json]
nyra governance mandate show <授权 id> [--json]
nyra governance mandate revalidate <授权 id>
nyra governance mandate revoke <授权 id> --reason <原因> --yes
```

重验证（`revalidate`）三态：

- **current**：已是当前 Policy 版本，原样返回；
- **renewed**：旧版本且无冲突——换发新授权（新 id，绑定当前版本），旧授权
  标 `superseded`（`supersededBy` 指向新授权）。顺着旧 id 再验，会跟着
  superseded 链找到当前授权；
- **conflicted**：旧版本且有冲突——原授权不动，调用方必须拒绝续跑/恢复
  （CLI 退出码 2）。冲突判定：授权里每条 allow / ask 规则，拿当前 Policy
  的规则集求值，命中 deny 就是冲突。

撤销（`revoke`）是终态：已撤销的授权不能续跑或恢复，须重新签发。

**续跑 / 恢复前重验证**（钩子已接线）：

- `nyra subagent resume` / `prepareSubagentResume`：绑了授权的运行（注册
  表 `mandateId`，`nyra subagent register --mandate <id>`），续跑前先重验
  证——冲突、撤销、不存在时直接抛错、拒绝续跑；换发了新授权就更新注册表
  上的绑定。
- `nyra side-effects recover`：绑了授权的副作用（`nyra side-effects
  record --mandate <id>`）同理，验证失败标 `failed`、不执行；换发了更新
  绑定。

## observe / auto：接单模式

账本 `~/.nyra/governance-modes.json`。每个 agent 一档，默认 **observe**。

```bash
nyra governance mode show [--agent <名字>]
nyra governance mode set --agent <名字> observe
nyra governance mode set --agent <名字> auto --yes   # 切 auto 须 --yes
```

- **observe**：Bot 主动工作先默认这档。评估通过只记干跑记录，不真干。
  人看过记录没问题，再显式切 auto。
- **auto**：评估通过可执行，但仍受分层每日上限与审批约束——auto 不是免审批，
  只是“评估通过不用先记干跑”。

**分层每日上限门**（接单前先套）：`checkAutoAllowed` 套分层判定
（只剩 agent 每日层），已触顶就不接。没配上限就不挡人；本月已花只当
记账信息返回，不参与判定。（月度上限已移除：以前这里是月度硬顶门。）

**“would accept”评估**（`evaluateProactiveAction`，只判定、不执行）：

1. 分层每日上限已触顶 → `would-deny`；
2. 工具命中红线表 never 档 → `would-deny`；命中 approve 档 →
   `would-accept` 但 `requiresApproval: true`；
3. observe 模式 → `would-accept`（只记干跑，不真干）；
4. auto 模式 → `would-accept`（可执行，仍受分层每日上限与审批约束）。

## 干跑记录

账本 `~/.nyra/dry-runs.jsonl`（append-only，0600）。一条记录 = 一次“如果
放行会接”的评估：agent、类型（`kind`，如 `resume_subagent`）、动作、目
标、原因、预估花费（可空）、状态（`recorded` / `promoted` / `discarded`）。

```bash
nyra governance dry-runs list [--agent <名字>] [--status recorded|promoted|discarded] [--json]
nyra governance dry-runs show <记录 id> [--json]
nyra governance dry-runs promote <记录 id> --yes
nyra governance dry-runs discard <记录 id> --yes
```

- 同一待办（agent + kind + action + target）只留一条未定的记录，不重复
  记；定夺后可再记一条新的。
- `promote` / `discard` 只改账本状态，**不执行任何动作**——要执行请手动
  操作。干跑记录是“人看过、没问题”的凭证，不是执行器。
- 两处自动记干跑（都是 observe 模式下）：
  - 启动扫荡的自动续跑（`sweepSubagents`，`auto: true`）：observe 模式或
    分层每日上限挡下的续跑，只记干跑、不真干（`SweepReport.dryRuns`）；
  - Heartbeat：巡查发现待续跑子 agent 时，observe 模式只记干跑。

## 自优化环（G-4）

提议账本 `~/.nyra/optimization-proposals.json`（原子写 0600）。proposer
只起草改指令建议，须人批才生效；三数据集 + holdout 定放行。

```bash
# 从回归用例起草（按失败种类套模板，追加到指令文档末尾）
nyra optimize propose --target docs/notes.md --from-regression rg_xxxx
# 人工起草（--old-text 为空表示追加；非空表示替换，须恰好出现一次）
nyra optimize propose --target docs/notes.md --old-text "旧行" --new-text "新行" \
  --rationale "为什么改" [--train-cases a,b] [--validation-cases a,b] [--holdout-cases a,b] \
  [--train-tests tests/node/x.test.ts] [--validation-tests ...] [--holdout-tests ...] \
  [--max-iterations 3] [--max-minutes 60]
nyra optimize list [--status draft|approved|rejected|applied|released|failed] [--json]
nyra optimize show <提议 id> [--json]
nyra optimize edit <提议 id> [--old-text ...] [--new-text ...] [--rationale ...]
nyra optimize approve <提议 id> --yes [--note ...]
nyra optimize reject <提议 id> --yes [--note ...]
nyra optimize apply <提议 id> --yes
nyra optimize verify <提议 id>
nyra optimize revert <提议 id> --yes
```

状态机：`draft` → `approved` / `rejected` → `applied` → `released` /
`failed`；`failed` 可修订回 `draft` 再批再改；`revert` 把已应用的改动还
原、提议回 `draft`。

- **提议是确定性的模板起草**：从回归用例的失败种类（`tool-failed` /
  `delegate-failed` / `verdict-failed` / `llm-failed` / `run-error`）套
  一句话教训，或人工手写。不调模型、不花 token、不自动改代码。
- **人批是硬门**：`draft` 不能 `apply`，批过才能改文件；批过的提议不能
  再改（想改请重新起草，或等它 `failed` 后修订回 `draft`）。
- **验证**：先跑 validation 测试，再跑 holdout 测试。两者都过才放行
  （`released`）；任一不过自动回滚文件、状态标 `failed`。没有测试文件时
  对应项跳过。验证超时按失败处理。
- **回滚是确定的文本还原**：追加的去掉追加的尾巴，替换的把新文本换回旧
  文本。目标文件在验证前被别人改动、还原对不上时，不硬写、标 `failed`
  等人工处理。
- **循环有硬上限**：`maxIterations`（默认 3，1–10）、`maxMinutes`（默认
  60，5–600）。`maxCostUsd` 恒为 null——确定性起草不花钱，成本上限在本
  批没有意义。
- **目标文件边界**：只限工作目录下的 `.md` 指令文档（相对路径），不碰
  `MEMORY.md`、不进 `.nyra/`、不越出工作目录。验证测试只限
  `tests/node/` 下的 `.test.ts` 文件；回归用例 id 须在库里存在。

## 评测驱动的优化闭环（G-P1-29）

`nyra optimize loop` 把评测报告接进自优化环：读报告 → 失败聚类成臂
→ 自动起草提议 → UCB 排队；verify 的结果回填进臂账本，下一份报告重排。

```bash
nyra optimize loop --eval-report docs/eval-results/<报告>.json --target docs/notes.md [--json]
nyra optimize arms [--json]
```

- **只读已完成的报告**：须是 schemaVersion 1 的 nyra-real-tasks-v1 报告，
  未跑完、目录外任务 id 都拒绝；loop 不重跑评测（评测要花模型钱），只读
  人跑好的报告。
- **聚类**：只看每题第一次尝试；passed/blocked 不进簇；簇键 = 类别
  （code/browser/research/connector）+ 首个未通过的验收项 id（无验收项
  记 no-checks）。
- **起草**：没有未结提议（draft/approved/applied）的簇自动起草一条模板提议
  （来源 `eval-report`，带 armKey）；已有未结提议的簇复用，不重起。起草
  的都是 draft，不改文件。
- **UCB 排队**：臂账本 `~/.nyra/optimizer-arms.json`（原子写 0600）；分数
  = 均值 + √2·√(ln(总拉动 + 1)/拉动)，没拉过的臂优先，分数相等按 key 升
  序；`arms` 看排行，loop 结束打印下一条最值得批的提议。
- **回填**：verify 放行记奖励 1、失败记 0（拉动次数只在 verify 时 +1）；
  闭环跨报告跑，一轮 loop 只处理一份报告。
- **apply 仍须人批**：批过才能改文件，验证不过自动回滚——loop 不改变
  这条硬门。

## 分层成本上限（缺口 43 第三批）

分层上限只剩 **agent 每日层**（美元与 token 两维，本地自然日 0 点重置）。
月度上限已移除（2026-11-27）：组织级 / 团队 / 角色 / 人设层与月度维
一律不再接受，`caps set org` / `team:` / `role:` / `persona:` 直接拒绝；
旧 caps 文件读时迁移（剥月度字段、丢无剩余限额的层；放宽历史不重写）。
见 `docs/cost.md`。

| 层 | 范围 | 花费怎么算 |
|---|---|---|
| `agent:<id>` | 单个 Bot agent | 该 agent 当日的花费（美元与 token） |

- **账本**：`~/.nyra/cost-caps.json`（上限 + 团队归属 + 放宽记录，
  0600、原子写）与 `~/.nyra/cost-pauses.json`（暂停记录，0600、
  原子写）。上限 100 条封顶，超了先删旧的再设。
- **归属**：用量账本每行多一个可选 `agent` 字段（`src/usageLedger.ts`
  的 `recordDelta` 末参）。CLI 定时任务 `--agent` 与 Bot（`this.agent`）
  的运行按 agent 记账；CLI 交互运行没有 agent id，不记归属——
  分层分不下去。MCP 花费没有 agent 归属，不进分层判定。
- **分层花费是下界**：未归属的行分不下去，只会晚触发、不会误触发。
  账本里有未归属/未计价的行时判定结果带 `incomplete: true`，
  美元算不出时该层只判 token。
- **放宽要留痕**：抬高或取消上限记一条 `cost_cap_relaxed`（谁放的、
  什么时候、从多少到多少），进 `~/.nyra/governance-audit.jsonl`，
  有运行上下文时镜像运行事件；设置记 `cost_cap_set`。
- **触顶是可恢复暂停，不是丢弃**：运行中触顶（`Agent.checkCost`
  的分层回调，`makeTieredCapCheck`）先建暂停记录再抛错中止
  （与单次硬顶同级硬停）；暂停记录带 runId / taskId 引用——
  运行记录与任务板行就是检查点，不另写检查点文件。同 agent
  同层同日只留一条暂停记录。任务板多一个 `paused` 状态：
  `nyra kanban pause <id> "<原因>"` / `resume <id>`（恢复回
  queued，attempts 不动、不进熔断计数）；`kanban sweep` 扫到
  因分层上限已超而失败的运行，走暂停路径不是 fail 路径。
  放行（`caps resume <暂停 id>`）先重判一次，还超就拒绝。
- **金额未知暂停**：未配单价或调用缺用量时，严格模式（默认开）下建一条
  scope 为 `unknown-amount` 的暂停记录（不是分层触顶，不走分层重判；
  恢复条件见 `docs/budget.md`：严格模式已关、或该模型现在能解析出单价时放行）。
- **接单门**：`checkAutoAllowed` 就是分层判定
  （observe/auto 接单前都判，触顶不接单）。分层判定本身出问题
  （账本损坏等）不拦接单。

CLI（`nyra governance caps …`）：

```
nyra governance caps set <范围> [--day-usd <美元>] [--day-tokens <数>] [--yes]
nyra governance caps list [--json]
nyra governance caps show <范围>
nyra governance caps check [--agent <名字>] [--run-usd <美元>] [--run-tokens <数>] [--json]
nyra governance caps assign-team <团队 id> --agent <名字> [--yes]
nyra governance caps pause [--agent <名字>] [--task <任务 id>] [--run <运行 id>]
nyra governance caps pauses [--json]
nyra governance caps resume <暂停 id> --yes
nyra governance caps discard <暂停 id> --yes
```

`check` 超限退出码 2；`resume` / `discard` 须 `--yes`。

## 审计导出（缺口 43 第三批）

导出给 SIEM 的格式只一种：**JSONL**。每条记录带可验证的完整性——
哈希链：第一行是 `export_header`（含 10 份治理审计日志与策略/
授权文件的 SHA-256 指纹、导出时间、导出范围），之后每行带
`seq` / `prev_hash` / `hash`（SHA-256，稳定序列化后算）；导出后
能验出篡改（`audit verify` 验头部哈希、seq 连续、prev_hash 衔接、
hash 重算；来源文件漂移只警告，不判失败——导出那一刻的指纹在
头部里，事后文件变了是正常的追加）。

覆盖的 11 份治理审计日志：`governance-audit.jsonl`（策略/授权/
模式/干跑/提议 + 本批的上限与暂停 + O2 的部署级审计）、`sso-audit.jsonl`、
`accounts-audit.jsonl`、`business-redlines-audit.jsonl`、
`soul-audit.jsonl`、`trust-ladder-audit.jsonl`（信任阶梯）、
`model-switch-audit.jsonl`（备用模型切换）、`bot-audit.jsonl`
（缺口 27：渠道路由决定——routed/dropped + 绑定/规则/原因）、
`script-preauth-audit.jsonl`（Pi Bot 借鉴第 1 条：脚本预授权——granted / revoked / used / refused）、
`handover-contract-audit.jsonl`（Pi Bot 借鉴第 2 条：交接契约验收——created / linked / checked / resolved / closed）、
`policy-audit.jsonl`（O1：策略网关——规则增删、命中拒绝/要求人工/演练）。策略文件（`governance-policy.json`、
`governance-mandates.json`）与上限账本（`cost-caps.json`、
`cost-pauses.json`）只导出指纹，不导出正文。运行级证据链
（`runs/` 下的 `events.jsonl`）不在本导出里——那是运行证据，
不是治理审计。

```
nyra governance audit export [--from <ISO 日期>] [--to <ISO 日期>] [--out <文件>] [--force]
  [--source <来源>] [--actor <主体>] [--type <事件类型>] [--scope <deployment|org>] [--initiator <触发方>]
nyra governance audit verify <导出文件>
```

`--out` 已存在时拒写（除非 `--force`），写出的文件 0600；
不给 `--out` 时导出走 stdout、摘要走 stderr。导出操作本身记
一条 `audit_exported` 进 `governance-audit.jsonl`（导出多少行、
出文件的 12 位指纹、覆盖了哪几份来源）。`verify` 失败退出码 2。

只记元数据与指纹：导出里不出现邮箱、token、secret、绝对路径——数据行在
导出前脱敏（home 目录换成 `[home]`，其他用户路径前缀换成 `[path]`，
密钥样字段的值换成 `<redacted>`），哈希链在脱敏后的行上算。

### 导出过滤（O2）

`--actor` 认审计行里的 `actor`/`actor_id`/`by`，`--type` 认
`kind`/`action`/`type`，`--scope` 认 `scope`，`--initiator` 认
`initiator`/`initiator_kind`，任一字段等于过滤值即命中。注意 `kind`
与 `action` 不是同一概念：部署行 `kind` 是 `deployment`、`action`
才是 `deploy`，所以 `--type deploy` 能筛到它。某行完全没有该概念的
字段时不命中（筛不出来不等于丢了：不过滤的完整导出里仍有它）。
想精确查某类事件时，用 `--type` + `--source` 一起筛（例如
`--source governance --type audit_exported`）。

### 审计导出 API（O2）

与 CLI 导出同一份内容（JSONL + 哈希链），只是这里返回解析后的 JSON：

```
GET /api/audit/export?from=2026-11-01&to=2026-11-30&sources=governance,policy
  &actor=owner&type=denied&scope=deployment&initiator=cron&format=json&limit=5000
```

- 只限本机机主（token 鉴权 + owner 限定，已配对设备也不给）。
- `format=json`（默认）返回 `{ ok, lines, out_hash, header_hash, records }`；
  `format=jsonl` 返回原始 JSONL 文本（与 CLI 导出到文件的内容一致，可
  用 `nyra governance audit verify` 验链）。
- `limit` 默认 5000、最大 50000：记录超过 limit 时返回 400，请加过滤条件
  或用 CLI 导出到文件（CLI 不限行数）。这是响应体积保护，不是审计本身的上限。
- 导出本身照常记 `audit_exported`（这条记录在下一次导出里才看得到）。
- 先做只读导出，不做 OTLP 直送 SIEM（要直送时用 CLI 导出 + 自家采集器推）。

### 部署级审计（O2）

部署配置变更、升级、回滚、密钥轮换、成员变动这类事件也要进审计——
但**不另起一套账本**：仍写同一本 `governance-audit.jsonl`，只加
`scope: "deployment"` 区分（组织级事件 scope 为 `"org"` 或不填）。

```
nyra governance deploy <说明> [--kind deploy|upgrade|rollback]
nyra governance audit deployment [--all] [--json]
```

- `deploy` 的说明必填（最长 300 字，超长截断）；`--kind` 默认 `deploy`。
- `audit deployment` 默认看最近 20 条，`--all` 看全部，`--json` 出 JSON。
- 部署脚本（O4 的 `scripts/deploy.sh`）升级/回滚时调这条命令记账；
  密钥轮换与成员变动由调用方用 `scope: "deployment"` 的审计行记
  （action 写 `key_rotated` / `member_changed`），不经过 `deploy` 命令。

### 运行事件的触发方（O2）

每次运行创建时记 `initiator`（触发方）：`person`（CLI 人工）、`gateway`
（网页/API 发起）、`cron`（定时任务）、`routine`（例行）、`webhook`
（webhook 触发）、`handoff`（交接）、`group`（群聊）。记在三处：

- 运行记录 `runs/<id>/state.json` 的 `initiator` 字段（旧运行没有该字段）；
- 运行事件 `run_started` 的 `initiator` 字段；
- 审计导出可用 `--initiator <触发方>` 过滤（审计行里有 `initiator` 或
  `initiator_kind` 字段的才参与筛）。

注意：`routine`/`webhook`/`handoff`/`group` 这几个值目前只有字段位，
除 `cron`（网关定时任务）与 `gateway`（网关会话）外，其他触发方
还没接调用方传值——CLI 人工运行记 `person`，队列/定时任务经 CLI
跑的也记 `person`（调用方后续传值后才分得清）。

## 网关逐回合记客户端（H1，Hermes 借鉴）

- 网关每次经 HTTP 发起的会话/群聊回合，都记一笔：`~/.nyra/gateway-audit.jsonl`
  （append-only，0600；含时间、actor、type=round、session_id、kind、channel、
  12 位哈希，不记名字、不记邮箱、不记绝对路径）+ 最近客户端账本
  `~/.nyra/gateway-clients.json`（0600、原子写，按 last_seen 倒序、上限 200 条）。
  写失败不抛错、不破坏回合本身。
- 只记 id：机主记 `owner`；配对设备记 `device:<设备 id>`；账号记
  `account:<账号 id>`（user 角色账号在鉴权层已被折成字符串 `account`，只记
  一个桶——机主账号的回合都记 `owner`，陌生账号要登录才能发消息）。
- 查法：`nyra gw clients`（只限机主，配对设备查 → 403）；网关
  `GET /api/clients`（只限机主）；会话列表每条带 `last_client`（本网关进程
  启动以来最后一回合的客户端）；审计行进 SIEM 导出（第 12 个来源，
  `gateway-audit.jsonl`）。
- 团队分派 `dispatchTeam()` 不走 HTTP 鉴权上下文，暂不记（调用方没有可归属的
  客户端身份）。

## 凭证类型纪律（H5，Hermes 借鉴）

- 模型流量只用一种认证头：`Authorization: Bearer <API Key>`。本树没有
  Anthropic/Google 原生 provider，所有预置都是 OpenAI 兼容 base，所以不存在
  “某家该用 x-api-key、某家该用 x-goog-api-key”的分叉，也就没有发错头的余地。
- API Key 只从 `resolveProvider` 来：env 变量（preset.envKey 点名）、`API_KEY`、
  密码箱/keys.json 里与 preset.envKey 同名的条目。OAuth token 各有各的家
  （GitHub access token 在账号会话库里、Gmail token 在密码箱 `gmail-oauth`
  条目下、OAuth 客户端在 `oauth-github-client` / `gmail-oauth-client` 条目下），
  异名条目永远不会被当成模型 Key 读出来。
- 入口处 `validateProviderKey` 直接拦住 OAuth 形状的串（`gho_`、`ghp_`、`github_pat_`、
  `ya29.`、`1//`、`xoxb-`、`xoxp-`、`xoxa-`、`xoxr-`），报错写明“这看起来像
  OAuth token，不能当 API Key 用”。网关测 Key 与界面保存 Key 都走这个入口。
  注意作用域：这道拦只放在模型 Key 的两个入口——通用的 `validateKey`/`setKey`
  不拦，Bot 电脑凭证存的就是任意账号 secret，GitHub PAT（`ghp_…`）是合法的
  电脑凭证。
- 以后要接原生 Anthropic/Google 时，先在 `src/providers.ts` 的 `applyAuth`
  上加“按 provider 选头”的唯一映射表 + 测试，不许在调用处各写各的头。

## 审计与事件

- 审计链 `~/.nyra/governance-audit.jsonl`（append-only，0600）：策略发布、
  授权签发/重验证/替代/撤销、模式切换、干跑记录与定夺、提议创建/定夺/
  应用/放行/失败，都记一笔。写失败不抛错（审计丢了不该拦住正事）。
- 落盘口径（第 18 批）：审计/证据类追加（治理与成本上限审计、模型切换
  审计、组织隔离违反、脚本预授权审计、记忆门拒绝、信任阶梯审计、watch
  审计、thread/workflow 触发证据、电脑活动账）fsync 在 250ms 窗口内
  合并（同第 16 批口径）：数据立刻进页缓存、进程崩溃不丢、读者跳坏行，
  整机断电最多丢最近一个窗口的审计行；状态本体仍是原子整写逐次 fsync。
  保留逐条 fsync 的追加（行本身就是状态/裁决记录，丢一行即丢一次状态
  转移，频率低不值得换）：admission 准入、beads 账、治理干跑记录、
  memoryGate / semanticFacts 修订、quotaHandoff、tasks 收件箱。
  EigenFlux 网络权限账本（`src/eigenfluxPolicy.ts`）同理保留逐次
  耐久写（策略锁 fsync + 账本 tmp/fsync/rename）：allow/deny 本身
  就是裁决，不走合并窗口；第 20 批只改其审计截断测试的构造
  （种子满额账本 + 10 次真变更），账本语义未动。第 23 批知识库
  笔记收录（`src/knowledge.ts`）改追加写 + 同款合并 fsync：断电
  最多丢最近一个窗口收录的笔记，残行读时丢弃、中间行损坏仍报错。
  第 25 批收尾复查：第 17 批清单里逐条 fsync 的追加只剩上面保留
  清单（admission、beads、干跑记录、memoryGate/semanticFacts 修订、
  quotaHandoff、tasks 收件箱，及 EigenFlux 裁决账本）；eval shadowRun
  的条目追加是一批一 fsync（一次运行一次），同属保留。真正没收尾的
  是约 34 处审计/账本追加此前完全不 fsync（断电丢尾窗口无界），
  本批统一升到 250ms 合并窗口：各 *-audit.jsonl（writeGate、voice/
  video 通话、intentVerdict、interventions、computerGuard、phoneGuard、
  smartApprovals、gatewayClients、handover、learning、mcp、media、
  orgs、peer、policy、sso、soul、team、components、businessRedlines、
  accounts、connector registry、bot）与账本/证据类（usageLedger、
  mcpCost、approval 卡、scheduler 回执、hub、proactivity、memoryTidy
  账、telemetry span、mode 历史、shadowSnapshots 索引与恢复审计）。
  纯耐久升级：内容、顺序、失败口径不变，断电最多丢最近一个窗口。
  第 35 批补两处同口径合并：子 agent 注册表的注册与心跳（存活信号
  不是裁决；finish/停止/引导等裁决类写仍逐次 fsync）与会话首写
  （无旧文件可护，排他创建+追加；改写仍原子整写逐次 fsync）——
  delegate 每子任务同步刷盘由三次降到一次（剖析见
  `docs/parallel-delegate.md`「固定开销」）。
  第 36 批剩余逐次 fsync 全量审计：状态本体原子整写（各模块
  atomicWriteJson/saveJsonLedger 一类，约 40 处）与裁决/低频写
  （admission、beads、干跑、quotaHandoff、tasks 收件箱、EigenFlux
  账本、bughunt 提交门审计、modelHealth 降级标记、heartbeat seen
  指纹等）逐个核过、保持逐次 fsync——丢了分别是丢状态、丢裁决或
  重复唤醒，频率又低，不值得换。本批只动三处：技能用量计数
  （`src/skillUsage.ts`，每次注入一刷）由逐次改合并窗口，断电最多
  丢一个窗口的计数增量；bot 去重/配额共用写（`src/bot/
  dedupAndQuota.ts`，审批挂起/授权、投递目标、通知状态、配对名单
  共用同一写法）与网关 presence（`src/gatewayPresence.ts`）此前
  完全不 fsync、断电丢尾无界，升合并窗口界定在一个窗口内，不加
  同步刷盘成本。清单外新发现：约半数整写 helper 本就不 fsync
  （accounts、policy、sso、scim、hitl、interrupts、checkpoints 等），
  本批未动——它们多是低频配置/状态写，逐次刷盘与否是耐久承诺
  口径问题，另行评估，不在本批顺手改。
  第 37 批整写耐久口径统一：共享 helper `atomicWriteFileSync`
  （`src/fsyncCoalesce.ts`）三档——`sync`（tmp 先 fsync 再 rename）、
  `coalesced`（rename 后进 250ms 合并窗口）、`none`（不刷盘，只许
  纯缓存且调用处写明重建路径）；新整写必须选档，不许再各写一份
  tmp+rename 且不表态。第 36 批留档的 17 个不 fsync 整写逐个选档：
  sync——accounts（账号/会话/链接）、policy（策略本体）、sso
  （provider 配置）、scim（组与令牌哈希）、hitl（人工交接账本）、
  checkpoints（用户文件本体与记录，
  保留既有权限位）、cloud（云会话）、cloudSync（同步账本），及
  低频用户配置（activeMemory、knowledgeVectors、memoryEmbeddings
  配置、middleware 配置、proactivity 配置）——丢一版分别是放宽
  权限、复活已撤销令牌、丢审批/登录或静默回退开关，频率低
  一次刷盘成本可忽略；coalesced——interrupts（中断/引导队列每建/
  决一条整写，逐次刷盘批量构造必拖慢，窗口内断电丢一个窗口队列
  变更）、stepCheckpoints（每步一写，
  断电丢一个窗口步数、恢复重跑）、gatewayClients（每回合账本，
  审计行另走合并追加）、dreamHabits（可再生成）、editorBridge
  （编辑器快照/预览）、memoryEmbeddings 向量（可由记忆原文重建）、
  middleware 函数结果缓存（过期可重算）、proactivity 预期回复与
  上线已见（丢了至多重复提醒一次）。序列化格式、权限位与失败
  口径不变，纯耐久升级。
  仍不走合并窗口的追加：录制帧（sfu/groupVideo 批量追加，帧数据
  本体、丢尾即丢帧，与第 15 批批量写口径一致）、Markdown 类追加
  （记忆笔记、team 交接日志、wizard 写 rc 配置）与技能/插件内容追加，
  这些是内容本体不是账本行。
- 运行事件（`src/runs.ts` 的 `EVENT_FIELDS`，有运行上下文时镜像）：
  `policy_changed`、`mandate_issued`、`mandate_revalidated`、
  `mandate_superseded`、`mandate_revoked`、`governance_mode_changed`、
  `dry_run_recorded`、`dry_run_decided`、`proposal_created`、
  `proposal_decided`、`proposal_applied`、`proposal_released`、
  `proposal_failed`、`proposal_reverted`。事件里只记 id 与指纹（SHA-256
  前 12 位），不记原文、不记绝对路径。
- 缺口 43 第三批新增运行事件：`cost_cap_set`、`cost_cap_relaxed`、
  `cost_cap_paused`、`cost_cap_resumed`、`cost_cap_discarded`（只记
  范围、字段、数值、暂停 id、agent，不记原因原文）。`audit_exported`
  没有运行上下文，不镜像运行事件——`governance-audit.jsonl` 里那条
  就是记录。

## 本批没做的事（诚实边界）

- SSO / SCIM（第二批已做）、分层成本上限与审计导出（第三批已做，
  见上两节）——缺口 43 定义里的三项至此做完。
- 只在假接口/假环境上验过：真实 Telegram / Discord Bot 未接通（token
  仍等用户），sweep 与 Heartbeat 的干跑只在假注册表与假 home 上验过；
  自优化环的 verify 默认跑真 `bun test`（CLI 端到端已用真测试文件验过
  通过与失败两条路），但没在真实生产指令文档上跑过。
- Policy 通知只覆盖任务板上未终态的任务；定时任务与审阅队列里的工单不
  在通知范围内。
- `evaluateProactiveAction` 的 never 档分支经工具路径测不到——目前只有
  `gmail_send` 映射到业务动作（approve 档），never 档的业务动作（交易
  证券、转移资金等）没有对应的 Nyra 工具。
- Windows / macOS 真机未验证。

## 死代码审计（第 29 批）

全仓扫描 `src/` 6513 个导出符号在 src+tests+scripts+desktop 的引用：
2403 个无外部引用，绝大多数是模块内部在用的类型/常量（export 多余
但无害，保留不动，避免为删 export 制造大面积 churn）；92 个连本
文件内都零引用，其中 90 个真死代码已删（未接线的测试别名导出、
从未被读的常量/类型/小函数），2 个保留：`grantToolTarget`
（`docs/sentinel.md` 写明的调用方 API）与 `MERGE_CHECKLIST`
（公开检查清单，文档与测试共用口径）。另清 91 个未用 import、
37 个未用局部/私有字段/私有小函数，`tsconfig.json` 开
`noUnusedLocals` 防回潮；未用参数 26 个多为接口/回调签名，
`noUnusedParameters` 未开。守卫测试 `test-batch29-dead-code`。

## 类型严格度收尾（第 30 批）

第 29 批留的 26 个未用参数逐项处理完，`tsconfig.json` 开
`noUnusedParameters`：

- **删参并改调用方（15 个）**：内部函数多余参数——cli 三个子命令
  handler 的 `workdir` 与 delegate 的 `home`（handler 自己 resolve）、
  `parseCalendarStart` 的 `now`（无相对时间解析、无调用方传）、
  `openFixtureBrowser` 的 `task`、`flushUsageToLedger` 的 `data`、
  `buildPrompt` 的 `room`、`flattenSymbols` 的 `absPath`、
  `providerPresetRank` 的 `preset`（`scored` 已是该预设的打分表）、
  `ensurePhoneActionApproval` 的 `home`、`fireOneThreadCron` 的
  `now`/`minute`（分钟已由调用方记账、证据走 `evidenceExtra`）、
  `splitYamlKeyValue` 的 `where`（报错行号调用方已带）、discord
  `onclose` 的事件参数。
- **下划线前缀保留位置（10 个）**：接口/回调签名必须占位——三个渠道
  适配器 `pollOnce(_signal)`（`bot/types.ts` 接口，telegram 真用）、
  middleware 两处 `(_ctx, next)`、office 两处只用下标的 `(_s, i)`、
  `onFinal(_text, _messages)`（agent 钩子签名）、
  `defaultThreadCronRunFn` 的 `_threadId`（`ThreadCronRunFn` 签名）。
- **真接上（1 个）**：`recordEditorEvent` 的 `fields` 此前被丢弃
  （调用方传的 workspace/chars/files/diagnostics 没落证据），改拼进
  证据正文的「字段：」行；serve 调用方原把 JSON 拼进 citation，
  一并去重复。

其他严格项评估（`tsc` 试开计数，2026-12-15）：零成本三项
`noImplicitOverride`、`noFallthroughCasesInSwitch`、
`noUncheckedSideEffectImports` 已一并开启；贵的三个当时留档未开——
`exactOptionalPropertyTypes` 462 处、`noUncheckedIndexedAccess`
1129 处、`noPropertyAccessFromIndexSignature` 6012 处。守卫测试
`test-batch30-strictness`（开关齐 + fields 落证据）。

## exactOptionalPropertyTypes（第 31 批）

第 30 批留档的 462 处逐处处理完，`tsconfig.json` 开
`exactOptionalPropertyTypes`。修法分三类：

- **放宽口径（绝大多数）**：输入/注入型可选属性（opts/deps/回调/
  构造参数）与生产者本就可能给不出值的记录字段，声明改
  `prop?: T | undefined`——调用方转发可选值是既有口径，undefined
  与缺省同义，运行时与落盘格式不变（JSON 本就丢 undefined 键）。
  函数类型注意括号：`prop?: ((a) => b) | undefined`，不写成
  `(a) => b | undefined`（那是返回联合）。
- **删键清除（4 处）**：`cancelSignal`、REPL 审批钩子三件的清除
  改 `delete`，键真不存在，不再显式赋 undefined。
- **条件展开（7 处）**：协议与外部类型（editor ping/pong/error 的
  id、exec 退出事件 error、Discord/Telegram 请求 body、Slack
  callbackId、语音段确认 reason）缺省时不拼键；fetch 重定向去
  body 改显式 `body: null`（`RequestInit` 允许，语义不变）。

剩余贵的两个仍未开：`noUncheckedIndexedAccess` 1129 处、
`noPropertyAccessFromIndexSignature` 6012 处（第 30 批计数），
开启需逐处改类型口径，单独立项再议。守卫测试
`test-batch31-exact-optional`（开关 + ping 无 id 时键真不存在）。

## noUncheckedIndexedAccess（第 32 批）

第 30 批留档的 1129 处本批复核为 1140 处（182 个文件），逐处
处理完，`tsconfig.json` 开 `noUncheckedIndexedAccess`。修法分
三类（按编辑点约计，一处常覆盖多条报错）：

- **真守卫（约 150 处）**：索引值先绑局部变量再判空、`??` 默认、
  `?.`、提前 return/continue。原来越界返回 undefined 的路径保持
  undefined 语义；`parseInt`/`parseFloat` 缺值用 `?? ""`、时间
  分量缺失用 `?? NaN`，结果与原 undefined 传播逐字等价。
- **非空断言（约 650 处）**：只用在不变式可证明处——循环下标
  在界内、长度已验后取首/末、findIndex 已验、正则匹配成功后的
  必选捕获组、split 首元、同表枚举/字面量表按字面量键取值。
  断言是纯类型层，运行时与原来逐字一致（真越界时该抛的仍抛、
  该传 undefined 的仍传，不静默降级）。
- **类型放宽/其他（约 15 处）**：内部接口字段加 `| undefined`
  2 处、元组标注（`[number, number]`、`as const`）等；未改任何
  导出签名。

边缘口径微调（正常输入行为不变）：CLI 缺参原来多为 undefined
传播抛 TypeError，现传 `""` 走下游既有校验报错（退出码不变、
文案尾巴不同）；空命令提前 reject「命令为空」（原为 spawn
TypeError reject）；审批菜单空选项按文件头 fail-closed 注释
返回「否」（原抛 TypeError）；个别稀疏数组/不可达分支由潜在
崩溃改跳过或按空处理。

剩余最贵的一个仍未开：`noPropertyAccessFromIndexSignature`
6012 处（第 30 批计数），开启需逐处改点号访问口径，单独立项
再议。守卫测试 `test-batch32-unchecked-indexed`（开关 + 索引
密集路径行为不变），第 30 批守卫清单同步加该开关。

## 计时断言纪律（第 33 批）

起因：第 29 批 Node CI 在 windows-latest 两条墙钟阈值断言超限
（群聊并行 <900ms 实测 1089ms、并行委派 <1500ms 实测
3794ms），其余平台与 binaries 全绿——慢 runner 上固定开销
（进程启动、同步落盘、杀软扫描）把正常分布推过阈值，与代码
回归无关。本批审计全仓计时断言：墙钟上界 18 条、过期窗口/
配置值类 26 条（注入时钟或构造精确值，不抖）、waitFor/轮询
等待 32 处（条件满足即退出，预算是存活期限不是性能指标）。

修法口径，今后新增计时断言照此办：

- **能不用墙钟就不用**。并行度用在途计数（maxInFlight），
  预算/超时参数用调用序列记录，缓存命中用派生/调用计数，
  「还没跑完」用事件事实（marker 内容）。计数断言确定性抓
  回归，不受 runner 速度影响。
- **必须用墙钟时，阈值贴回归地板、不贴正常耗时**：正常构造
  耗时与回归情形之间留数量级或至少秒级余量；亚秒级绝对
  阈值（如 <150ms、<900ms）在慢 runner 上必抖，禁止新增。
  构造能放大就放大（慢钩子 sleep 5→12 秒、阈值随之抬高），
  让余量来自构造而不是运气。
- **死守卫删掉或改事件断言**：阈值 ≥ 框架测试超时、或被
  waitFor 预算先行触发的墙钟断言永远执行不到，只给假安全
  感；删之前确认原意已由事件断言或等待预算覆盖。
- **waitFor 预算可以放心抬**：放宽只让真失败红得晚一点，
  不损失区分度；但预算别超过所在用例的框架超时，否则先
  被框架杀掉、拿不到等待超时的诊断信息。
- 保留的 12 条墙钟上界逐条登记在守卫测试
  `test-batch33-timing-assertions`，新增或改阈值必须同步
  登记并在注释里写明构造耗时、回归地板与余量。

本批未定性的一项：并行委派在 Windows 上 4 个子任务固定开销
合计秒级（3794ms 实测），分不清是 CI 争用还是 delegateDetailed
同步段真慢；本批只换断言止抖，Windows 上量单任务固定开销
另开调查，不凭一次实测改 src。

## 同步读热路径缓存（第 38 批）

全仓同步读调用点约 990 处，绝大多数是命令级/冷路径；每回合
或每 Agent 构造必走的热路径只有提示词拼装（记忆段、语义事实
段、技能索引）与审批检查。审计实测（1000 行 MEMORY.md、50 个
技能文件）：记忆段 16.6ms/次、loadSkills 1.1ms/次、loadConfig
0.01ms/次。记忆段的成本不在读文件：索引每次整写+fsync、BM25
每轮全量分词、全词频建表三项叠加。

修法口径，今后新增热路径读照此办：

- 解析结果按文件签名（mtime+size+ino）缓存（`src/readCache.ts`）：
  签名不变不重读不重解析，外部改文件后下一次调用即见新内容。
  技能文件、语义事实账本走此缓存；记忆条目按记忆文件+索引
  文件双签名缓存，索引内容没变不重写。
- 分词按条目 id 缓存，BM25 只数查询词（公式与结果不变）。
  修后记忆段约 2.3ms/次、loadSkills 约 0.2ms/次。
- 安全裁决类不进缓存：Soul deny 规则、config 本体仍每次现读；
  禁读清单与权限规则的既有缓存补了 config 签名校验，改配置
  后下一次调用即失效，不再靠手动 reset 才生效。
- 缓存返回值是共享对象，调用方不得原地修改；需要改的自己拷贝。

## 进程内缓存失效纪律（第 39 批）

第 38 批发现禁读清单/权限规则缓存永不失效后，本批把全仓进程内
缓存逐个登记审计（模块级与实例级）。结论分四类，今后新缓存
必须先选类、写明失效机制，不许默认永不失效：

- **纯函数/随仓常量**（图标、字体、吉祥物几何、本地路由权重、
  分词表、常量集合）：输入不变输出不变，永不失效是对的。
- **签名失效**（readCache、记忆条目、会话列表元数据、Repo Map、
  网关回合结果、禁读/权限规则）：底层文件被外部改动后下一次
  调用即见新内容。
- **TTL**（密码箱派生密钥 10 秒、中间件函数结果、Codex 登录
  探活 60 秒）：外部状态会变但探活有成本，窗口写明、过期重探；
  TTL 测试用注入时钟，不断墙钟。
- **进程/实例快照**（Bot 与网关的 config 快照、Bot 按会话缓存
  的 Agent 及其技能表、审查/验收 runner 实例、注册表类 Map）：
  生命周期与进程或会话绑定，改配置靠重启或新会话生效，属既有
  设计；但快照里混进的「现读文件再缓存」不许冒充快照——验收
  配置与严格模式（钱的守卫）本批改每轮现读，长驻会话改
  config 下一轮即生效。

本批修掉的永不失效负缓存（共同病：外部状态补齐后不重启就
永远用不上）：Codex 二进制查找（负结果不缓存、按 override 分开
记、命中复核文件还在）、Bot 云端转写 endpoint（建不出来下条
语音重试）、群 Key 密码箱与本机密钥（按 vault.json / groups.key
签名失效，密码箱后来建好或密钥轮换下一次即生效）、影子快照
git 探活（只缓存正结果）。另两处同类：LSP 客户端池里服务器
崩溃后状态不清、被复用后永久报未就绪（改退出清状态、下一次
查询重新 spawn；客户端按 command+args 匹配，改参数换新客户端）；
手机幂等去重集无界增长（加 FIFO 上限一万，淘汰最旧 id）。

## 无界增长纪律（第 40 批）

长驻进程（Bot、网关、Hub 会话、守护）里按会话/聊天/任务 id
索引的 Map/Set/数组若只进不出，跑几个月就是内存泄漏；只追加
的落盘账本若被全量读轮询，磁盘与 CPU 一起无界增长。本批全仓
登记审计，今后新增长驻结构必须先答三问：谁往里加、谁删/淘汰、
上限多少；答不上来不许合。

- **已有上限，未动**：去重集（TTL+条数）、手机幂等集一万、
  分词表一万清仓、会话写状态与会话列表元数据、网关回合结果
  200、群事件流每群 500、事件触发分钟窗、遥测 span 文件
  8MB 轮转、cron 事故账 500、workflow 记录 200、成本上限
  账本 100。注册表类 Map（渠道/钩子/传输）与常量集合按
  配置有界；审批授权（session/always）是用户显式授予、可
  撤销，不自动淘汰。
- **本批补上限（FIFO 淘汰，`src/bounded.ts`）**：Bot 会话
  Agent 表 200（淘汰最旧空闲会话，会话文件在盘上下条消息
  重建；用量快照连带删，免 delta 丢计数）、取消 epoch 表
  与配对提示冷却各 1000（epoch 改全局递增号，淘汰后不与
  旧闭包撞号）；网关 teamRuns 200、lastClientBySession
  1000；Hub 状态跟踪三表各 5000（被淘汰的旧条目下一轮
  重新登记只登记不转发，不重复发结果帧）；群聊分钟配额
  窗口表清过期+一万封顶；完全模式待确认请求 100（淘汰
  等同过期，fail-closed）；单会话排队 50（超限直接
  cancelled，防刷屏堆积闭包）；记忆条目缓存 16 个 home、
  内存检查点 store 16 个 home/每 store 一千个 run、手机
  审批绑定表 1000（淘汰后重新问用户，fail-closed）。
- **审批账本**：终态项只留最新 1000 条、pending 永不淘汰；
  被淘汰的旧决定在账本文件里查不到，bot 审计与
  bot_approval_decided 事件里仍有。
- **Hub 账本压缩**：任务/审批账本 append-only 且传输层每秒
  全量读去重，文件超 4MB 时重写——非终态全留、终态只留
  最新 1000 条，压缩期间的并发追加尾巴接回。被丢的是旧
  终态记录的查询能力，事件账本不受影响。
- **审计类只追加账本不轮转**：用量、bot 审计、网关审计等
  是裁决/记账记录，删行即删历史，本批不做轮转；只给用量
  账本的全量读加签名缓存（追加改 size 即失效），把 CPU
  成本界定住。磁盘增长与保留策略另行评估，不顺手删账。

## 定时器与监听器纪律（第 41 批）

长驻进程（Bot、网关、Hub 会话、守护）里，定时器与监听器必须有
明确的清理路径；只注册不摘除的写法在单次 CLI 里看不出来，在
长驻进程里会累积、吞信号或拖住退出。

- **进程信号监听（SIGINT/SIGTERM）随会话摘除**：`process.once`
  只保证触发后自摘，会话正常结束时监听还在——每通电话/每次连接
  留一个，下一次 Ctrl+C 先被旧会话的 handler 吞掉、进程退不出去。
  注册处必须留具名 handler，会话收尾（finish/stop/finally）里
  `removeListener`。竞速多触发源（信号 vs stdin 关闭 vs 断线）任一
  先到、其余全摘。
- **AbortSignal 监听落定即摘**：挂在长驻信号（整批信号、会话信号）
  上的 `abort` 监听，race 落定后必须 `removeEventListener`，否则
  每子任务/每消息累积一个。合并信号走原生 `AbortSignal.any`
  （弱引用，合并信号丢弃后自动回收），不手动在父信号上叠监听。
- **interval 句柄不覆盖**：字段存 interval 时赋值前先清旧的
  （重入守卫），覆盖句柄等于泄漏一个永不停的定时器。
- **unref 口径**：心跳、重连、清扫、轮询类定时器一律 `unref`，
  不单独拖住进程退出（连接/服务器 socket 本身会保活）；真正承担
  等待语义的（用户在等的超时、停止监视）保持 ref。
- **SSE/流式写失败清定时器**：写失败即关流并清 interval，不等
  req close 事件兜底。
- 守卫用计数断言（监听器数回基线），不断墙钟。

## 错误处理纪律（第 42 批）

全仓 catch 逐类审计后立规矩：错误可以被处理，但不能被吞没到
「该拒的放行、该留的数据被覆盖、调用方以为成功」。

- **判定类失败 fail-closed**：成本上限、策略、审批、预算等守卫
  判定本身抛错（账本损坏、读不了）时，按超限/ask/不接单处理，
  不能把「判定出错」当「未触顶/无规则」放行。暂停记录写不上
  这类旁路失败可以容忍，但判定结论照常返回。
- **紧急停止以存在性为准**：停机标志文件存在即已停机，不解析
  内容定生死；文件损坏/读不了仍是已停机，读记录给占位说明，
  且读路径不许把停机文件备份移走。
- **损坏不当空账回写**：账本/注册表/任务表读失败返回空集合后，
  下一次正常保存会整表覆盖原数据——这是本批最常见的数据丢失
  形态。口径：只有 ENOENT 回空；损坏先复制备份（不移走原文件，
  否则 fail-closed 只生效一轮）再抛错，或本轮跳过且不回写。
  config 损坏回默认必须 stderr 明示，saveConfig 拒绝覆盖损坏
  原文件。追加写失败直接抛，禁止 fallback 截断整本账只写一行。
- **标记在落盘成功后推进**：seen 指纹、summaryRecorded、快照
  指针、冷却/hash 等「已处理」标记，必须在通知/审计/发送成功
  后再推进；先推进后失败 = 永不重试。合并写刷盘失败要清死
  定时器并重排，不能留已触发句柄让本进程永不再刷。
- **失败要带错误标记**：工具结果失败统一「错误：」前缀
  （shell 非零退出码、MCP isError/调用异常），模型、repeatGuard
  与遥测按同一口径判成败；非零退出码不能只在末尾附一句。
- **解不出的存量条目原样保留**：加密 Key 等存量引用解不出来
  （密码箱未解锁、密钥损坏）时，增删操作保留原存储串，
  不能整写抹掉；显式清空是用户明确意图，照常全清。
- 无害吞没保留：清理/关闭/杀进程、chmod 权限位、探活、
  观察器/遥测旁路、JSONL 坏行跳过（须计数或标 incomplete
  的账本除外）——注释写明理由即可，不为改而改把探活改抛错。
- 排序类同值兜底：listSessions mtime 同毫秒时按 id 降序
  （id 带时间戳前缀），不随 readdir 顺序抖动（Windows 粒度粗）。
- **第 43 批补记（损坏回写簇 + fail-open 安全项）**：上条口径
  推广到 cloudSync、gatewayClients/Presence、plugins 锁文件、
  phoneSkills、approvalRules、memoryTidy/Proposals、联合会话账本
  与记忆索引——备份一律复制不移走原文件（移走后下一轮读空账
  整表覆盖，fail-closed 只生效一轮）；高频读路径的备份用固定名
  `.corrupt` 覆盖复制，不刷一堆时间戳备份；直写入口（saveLock、
  saveSessionBook 等）拒绝覆盖损坏原文件。记忆索引损坏时删除类
  操作整批拒绝（索引重建会把存量行整批错记来源会话，按会话
  遗忘可能删光长期记忆），新行来源只记给刚追加的那一行。
  安全判定 fail-closed 补齐：钩子配置损坏/无效条目/决策写坏在
  阻塞型事件上拦截（通知型只警告）；permissions 段解析失败
  （deny/ask 行写坏、未知键）拒绝执行，allow 行写坏只会更严、
  不拦；orgs 当前账号读失败抛错、不回落机主 owner；群成员配了
  技能但白名单算不出来 = 无工具（空数组经哨兵归一，Agent 把
  `[]` 当不限），拦截器抛错按 drop 不放行；密码箱解锁限流账本
  损坏按锁定处理、主账本+镜像双写取最大值（删单个文件不能
  清零），改密码走同一限流。仍留档：interventions 拦截配置
  损坏回空规则、groupBotMode 损坏默认开。
- **第 44 批补记（登记收尾簇）**：上条留档两处收掉——
  interventions 配置损坏/坏规则抛错（调用方 drop，不回空规则、
  不覆盖原文件）；groupBotMode 损坏回关不回开（备份+stderr，
  显式重新打开即恢复）。同批四簇：① 标记顺序——水位/指纹/
  last_fired/已发标记一律在落盘或真发成功后推进，失败回滚或
  留待重试（重复可接受、丢失不可）；用量增量写失败与零增量
  可区分。② 审计可见——审计追加失败统一 stderr 警告
  （auditWarn），不查返回值也不能静默；证据链 events.jsonl
  缺失/坏行判不完整，统计缺失回未知不回 0；账本坏行并入
  incomplete，成本判定有坏行 fail-closed，重写保坏行。
  ③ 判定三态——verifier runner 建不出来（null）判未验证，
  只有有意确定性验收（undefined）才 verified；SSO 删 provider
  先清 secret、解锁失败不删注册表，缓存 client_id 不一致
  不串用；去重键带 chatId。④ 投递可见——通知/审批提示/主回复
  发送失败记审计带 error，冷却与 watch 状态成功后才消费，
  edit 失败 sendText 回落，适配器 2xx 无消息 id 抛错。
  另：groups.key 缓存按内容哈希失效（恒 32 字节原地轮换
  mtime+size+ino 签名不变，Windows 实证）。仍留档：运行事件
  镜像失败静默（主账本已可见）、dailyTotals 坏行未并入
  incomplete、handleCommand 非 reply 路径抛错无 outcome 审计。

## 并发竞态纪律（第 45 批）

多进程同 home 是常态（CLI + Bot + 网关 + daemon 并存），同步
读-改-写只在单进程内原子；竞态窗口在 await 点之间与多进程之间。
审计登记后按四条口径修，新增账本/状态写照此办：

- **整表写套文件锁**：`src/fileLock.ts` 通用目录锁（mkdir 原子
  创建、owner 带随机 token、stale 回收与释放走 rename 抢占校验，
  不「读 owner → 无条件删」）。账本写操作在锁内重读-改-写，
  判定与扣减同临界区；锁内不许 await，内部拆 *Locked 版防自
  死锁。读侧不加锁（rename 原子写读不到撕裂）。
- **长窗口先认领后执行**：执行要跨 await（模型调用、任务运行）
  的，先在锁内落认领标记（last_run/claim token/预留行）再放锁
  执行，跑完锁内重读只合并本条结果字段，不整表覆盖期间的增删；
  tick 类循环加 in-flight 防重入。配额/成本判定改预留制（判定
  时就占额度，结算冲正），不事后记账。
- **内存快照账本重读合并**：构造时 load 一次、整表 save 的长驻
  状态（去重/配额/审批/通知）写前重读合并，授权类以磁盘为准
  （撤销立刻生效、不复活），终态压 pending。
- **一次性消费 CAS**：配对码、magic link、审批决定、任务认领
  在锁内校验状态才迁移，抢不到报错/返回 null，不双执行双兑；
  pidfile 用 wx 原子占位、删除前验 pid 是自己。

诚实边界：锁是同机文件锁，防不了 NFS/跨机共享 home；rename
放回时原位被第三者占用的毫秒级三方竞态仍在（误抢的锁只能删，
原持有者释放时验 token 不误删）；预留估算超支部分（单条实际
花费超预留额）仍可越过上限，量级为在途数×单条超出量；进程内
速率计数（群聊分钟窗口、事件触发速率）跨进程各算，重启清零。

## 外部输入边界纪律（第 46 批）

外部输入（HTTP/WS 帧、渠道 webhook 与消息、MCP 响应与参数、模型
工具参数、CLI 参数、配置文件、插件清单）在入口处校验，不靠下游
偶然钳制；内部可信路径不加无谓校验。口径：

- **大小先封顶再解析**：body/帧/行/响应体流式累计超限熔断
  （网关 256 KiB、Hub/信令帧 64 KiB、MCP 行与响应 1 MiB、
  AG-UI 握手 64 KiB/SSE 1 MiB、exec 缓冲 256 KiB）；附件下载前
  用声明大小预检、下载中流式封顶，不全量进内存后才查。
- **类型不强转**：`Boolean()/Number()/String()` 强转外部字段一律
  改严格类型校验（审批 `approve:"false"` 曾变批准）；数值须有限
  （拒 NaN/Infinity）、整数与范围按描述/下游口径落地到 schema
  与入口；CLI 数值全串解析，不部分解析。
- **身份绑定与 fail-closed**：中继/信令转发强制 `from`=连接身份、
  未 join 不许发、同名不顶替；WhatsApp 无 app secret 时 webhook
  验签拒绝（生产构造接线 secret）；config import 的 `enforced`
  永不接受覆盖、放权类键全进危险键、嵌套密钥递归剥离。
- **集合与深度上限**：inbox/数组/分页/历史各有上限（FIFO 或
  拒绝写明）；JSON 深度封顶（工具参数 32、config 递归 64），
  自由格式对象同样封顶；原型污染键 `__proto__/constructor/
  prototype` 在合并外部对象时任意深度拒绝，查找用 hasOwn。
- **超限明确拒绝**：安全相关字段不静默截断；截断只许展示类
  （消息正文、工具结果）且必须标注。工具 schema 声明的上限
  必须真执行（延迟加载工具同样进校验表、hook 改写后复验）。

诚实边界：Hub hello 仍仅凭设备名、无凭证（from 绑定防冒充
已连接身份，防不了冒充未连接设备，凭证另行设计）；渠道平台
流量本身可信，帧上限防的是劫持/假服务器；模型响应体与单轮
tool call 数、A2A 历史、SCIM 字段长度、插件清单字段级 schema
仍留档未修。

## 密钥与敏感信息纪律（第 47 批）

密钥（API Key、token、密码、验证码）只许出现在它该出现的地方：
请求头、密码箱、0600 的本机状态文件。出口一律先脱敏再分发。

- **统一脱敏模块**：`src/secretScrub.ts` 是唯一口径
  （`scrubSecretText` 形态正则 + 已知值精确替换、
  `scrubSecretValue` 递归对象、`safeUrlForLog` 只留
  scheme+host+path）。新出口不许再抄一份正则。形态覆盖赋值
  （password/secret/cookie/token/key 等含 JSON 与 query 形态）、
  `--flag 值`、Authorization/Bearer、URL userinfo、JWT、
  ghp_/AKIA/xox/sk-/AIza、PEM 私钥块、验证码关键词附近数字；
  普通哈希、git SHA、UUID 不盖，保留可读性。事件账本的
  `redact` 在此之上保留旧 ≥32 串规则，不弱化。
- **中央关口**：工具结果回模型前、审批摘要分发/落盘前、
  Bot 终答/错误/通知/审批提示发送前、证据落盘前、配置与
  会话导出写文件前、上游错误响应体进错误文案前，都过脱敏；
  computer_type 审批摘要只记长度。渠道网络错误上抛前按本渠道
  token 精确替换，Discord interaction token 不进错误文案。
- **子进程环境**：一律 `buildChildEnv()` 白名单（shell 两路
  沙箱、校验命令、技能内联命令、execDaemon、LSP、git clone、
  docker/ssh runner、MCP、hook）；extra 只放非密钥变量。
  bwrap 不再 `--setenv`（argv 进 /proc cmdline），env 靠
  spawn 继承。命令行传密钥改环境/文件；`--token` 类 flag
  进 ps 与 shell history，文档主推 env。
- **文件权限**：含密钥文件 0600、目录 0700，创建即排他
  （wx）不先写后 chmod；原子写 tmp 排他创建防预埋符号链接；
  `NYRA_HOME` 自定义目录启动时收紧 0700；导出文件一律 0600，
  `--include-secrets` 必须警告。deny-read 名单扩到
  `.env.*`/`credentials*`/`secrets/**`/`.aws/**`/`.npmrc`/
  `.netrc`/`*.p12`/`*.pfx`，grep 逐文件、LSP 同样过名单。
- **URL 纪律**：密钥不进 URL query（Telegram Bot API path 与
  gateway/magic-link 的固有形态除外，各有回环/一次性/哈希
  缓解）；日志与错误里的 URL 走 `safeUrlForLog`。

诚实边界：会话 JSONL 本体仍存用户/助手原文（工具结果与事件
参数已脱敏，用户自己粘贴的密钥在历史里，导出时脱敏）；
Hub 中继仍明文 ws + hello 无凭证、peer 允许 http（传输层
设计另行处理，本批只堵内容出口）；Windows 上 mode/chmod
基本无效，0600 只靠用户目录默认 ACL；脱敏是形态匹配，
变形编码（base64/拆分）不在覆盖内，防线是 deny-read 与
env 白名单让密钥不进入可达面。

## 路径穿越与符号链接纪律（第 48 批）

外部可控路径（工具参数、附件/下载名、插件/技能包、ID 拼路径、
Hub/网关接口、导出名、git 路径）一律先校验再拼、拼完再验
containment。统一口径在 `src/pathGuard.ts`，新入口不许再抄一份。

- **规范化 containment**：判定在 realpath 后做（不存在的末段按
  最近存在祖先规范化），词法前缀不算数——父目录软链、junction、
  大小写折叠（win32/darwin）都按规范化结果判。合法的 workspace
  外路径走既有授权（--add-dir 等），不误杀；额外根先 realpath
  再查根/祖先拒绝，根内同样过受保护名单。
- **名字归一化后再匹配**：受保护/deny 名单匹配前剥 ADS
  （`.env::$DATA`）、尾点尾空格并小写（`.ENV`、`.env.`、
  `AGENTS.md.` 都命中）；Windows 保留名（CON/PRN/AUX/NUL/
  COM1-9/LPT1-9，含 `con.md`）在读写与 ID 拼路径处一律拒绝。
  deny-read 默认名单 17 条（新增 `.envrc`、`.gnupg/**`、
  `.kube/config`、`.docker/config.json`、`.pypirc`）。
- **符号链接不跟随**：写目标、追加账本、复制源/目标、解压/导入
  条目、市场 staging、审阅 apply 两侧，末段与父链软链一律拒绝
  或跳过（lstat，悬空链接也算）；遍历（grep、市场文件清单、
  本地记忆目录）不递归软链目录、软链文件只在规范化仍在区内时
  才读，断链跳过不崩。原子写 tmp 排他创建（wx+随机名），
  可预测 tmp 名清零；克隆/存档临时目录 mkdtemp/随机后缀。
- **ID 先验后拼**：会话/证据/知识库/产物/群/机器人/模板 file/
  插件锁定键名等拼路径前过字符集白名单（拒 `..`、尾点、保留名、
  分隔符）；账本/索引里读回的 id、commit、file、files 键同样
  先验再用，篡改行跳过或拒绝，不拼。
- **沙箱读面收口**：bwrap 加 `--unshare-pid`（不再挂宿主 /proc，
  读不到 Nyra 进程 environ）；seatbelt 读改白名单（系统目录+
  /dev+tmp+workdir+额外可写根），不再全盘可读。
- **zip 只取所需条目**：聊天导入只解压 conversations.json，
  条目数/单条解压/偏移全封顶，不逐条 inflate 进内存。

诚实边界：shell 工具本身不受 deny-read 约束（命令可读任意
文件，靠审批与沙箱，不靠名单）；execDaemon 的 allowedRoots
只是 cwd 门、不是隔离边界（shell 可 cd 出去）；硬链接别名
（同 inode 异名）未做检测；校验与使用之间仍有 TOCTOU 窗口
（写前复验缩小但不消除）；Hub 帧 id 目前不拼路径，若未来
拼路径必须先过 ID 白名单；`--out` 等用户显式导出路径按
用户意图写，不做 containment。

## 子进程与命令注入纪律（第 49 批）

子进程默认 argv 数组直传、不用 shell；整段 shell 只留给本职
（模型 shell 工具、校验命令、受信任技能内联命令、execDaemon），
这些入口靠审批/信任门/沙箱，不靠转义，理由写在调用点注释。

- **外部片段只当数据**：文件名、分支名、URL、模型参数、账本
  读回的值进 argv 前先校验（字符集/格式/绝对路径），位置参数
  前加 `--`；值位参数（`-m`/`-C`/`-o`）以 `-` 开头或带空白/
  控制字符一律拒绝。账本可被篡改，执行前复验，不信建时校验。
- **命令名不裸 spawn**：git/docker/ssh/bwrap/PowerShell/sh/Xvfb
  等按 PATH 绝对目录解析（跳空段/相对段，防 cwd 顶替，尤其
  Windows CreateProcess 先搜当前目录），找不到报错不回落裸名。
  用户配置的自定义二进制是有意指定，只挡选项形，不做白名单。
- **仓库配置是命令面**：只读 git 也过 `-c core.fsmonitor=false`、
  `--no-ext-diff --no-textconv`、env 白名单；仓 `.git/config`
  的 filter driver 仍可借 status 哈希执行（`-c` 无法通配关闭），
  已知边界，彻底修需仓库信任门。
- **开浏览器不经 cmd 解析**：统一 `src/openUrl.ts`，只认
  http/https；Windows 用 PowerShell Start-Process 且 URL 只经
  环境变量传递，查询串 `&` 不再是命令分隔符。
- **env 白名单**：子进程默认 `buildChildEnv()`；渲染网页的
  Chromium、桌面工具、只读 git 不再继承整份 process.env。
  完整 CLI 子进程（editor ask）是本职继承，已登记。

诚实边界：裸命令名走 PATH 的其余工具（ffmpeg/yt-dlp 等）属
本机信任面；Windows .cmd shim（npx 等）无 shell 时 spawn 可能
失败，用 shell:true 修会引入注入面，未动；verify/技能命令超时
只杀 shell、孙进程可能存活；docker extraArgs 是机主配置显式
flag，按设计原样进 argv。

## 网络出口与 SSRF 纪律（第 50 批）

统一出口在 `src/net.ts`：`assertPublicUrl` 判起跳，
`fetchPublic` 逐跳手动重定向。口径分三档：

- **云元数据/链路本地是硬线**：169.254.0.0/16、fe80::/10、
  metadata.google.internal（含 IPv4 映射形）任何放行开关都开
  不了——`NYRA_ALLOW_PRIVATE_URLS=1`、机主显式配置、审批通过
  都不放行。没有任何合法服务住在元数据地址上。
- **机主点名的私网/环回可放行**：Ollama 等本地 provider、
  局域网 peer 名片、watch 监测的内网页面、浏览器导航到本地
  开发站、MCP HTTP 本地服务、git 私有主机——起跳地址是机主
  配置/登记/审批里写明的，按配置放行（`allowPrivate`）。
- **远端给的地址不享受放行**：重定向 Location、SSO 发现文档
  端点、Slack 动态 WS/附件 URL、队伍包下载跳转，一律按公网
  口径复检；私网/元数据目标直接拒绝。重定向逐跳手动跟随
  （上限 5），跨 origin 剥 Authorization/Cookie 与名字带
  token/api-key/secret 的头，带 body 的 307/308 跨 origin
  直接拒绝（审批与配置只认起跳目标）；凭据型客户端
  （MCP、AG-UI、GatewayClient、cloud、OAuth token、Jev、
  Slack 附件）干脆不跟重定向，3xx 按错误报。

其余纪律：协议只认 http/https（队伍包与 SSO 只认 https，
Slack Socket Mode 只认 wss 且公网、附件只认 Slack 文件
主机）；响应体流式封顶（先查 content-length、再边读边熔断，
不整包进内存再查）；超时罩到正文读完，不只罩响应头；
IP 分类含 NAT64/Teredo/6to4/丢弃前缀/IPv4 兼容形，翻译
前缀内嵌的内网地址不逐个解包、一律按保留判；TLS 校验
全仓不关闭（无 rejectUnauthorized 类开关）。

诚实边界：DNS 预检与真正连接之间仍有 TOCTOU（重绑定
窗口），根治要钉 IP 连接——`egressGate` 已有此能力但只
服务沙箱子进程，主进程 fetch 未接；https 出口另有证书
校验兜底，明文 http 公网目标残留此窗口。浏览器页面内
子资源/页面自身重定向、yt-dlp 内部子 URL 由浏览器/yt-dlp
自行发出，起跳校验挡不住（媒体范围卡另收紧非默认端口）；
shell 工具的出网靠审批与沙箱，不靠 URL 校验；Hub 中继
明文 ws 与无鉴权 hello 是既有设计问题，未在本批改。

## 鉴权与授权纪律（第 51 批）

入口分三区审计（网关/AG-UI/Hub/execDaemon、Bot 渠道与
审批、MCP/peer/账号/密码箱）。已有防护未动：owner token
回环限定+恒定时间、设备 token 哈希存储+撤销即时、账号
会话 TTL+撤销、webhook HMAC、配对码一次性+失败作废。
缺口集中在「角色只在注释里只读」「身份跨渠道/跨群继承」
「hello 无凭证、决定帧不验发送方」三类，本批口径：

- **只读角色在总闸执行**：网关 account（user 角色，含非
  回环的 owner 账号会话）非 GET 一律 403，白名单只有
  presence 心跳；/mcp、generic webhook、chief 团队面同闸。
  逐路由补丁必然漏，新增写路由默认被总闸覆盖。review
  apply 限 owner 本机（设备可 decide/verify，代码写入不
  下放），审计 by 按真实身份记，不再冒名 device:unknown。
- **身份带渠道命名空间**：Bot policy 用 `channel:id`
  复合键，裸 id 只匹配 telegram（旧配置兼容，启动提示
  迁移）；群绑定角色封顶 member，owner/admin 只认 sender
  本人私聊绑定；/computer-shell 只认 sender 本人 owner
  （admin 不给，--cred 同）；审批人判定按渠道注入，
  Telegram 绑定不跨渠道代批。
- **授权指纹绑全量参数与主体**：argsHash 纳入完整参数
  哈希（只进哈希不落明文），同路径换内容、同工具换
  收件人不再同指纹；session/always 授权记 grantedBy
  角色档+渠道（群 session 另绑 sender），查时请求者
  角色须不低于授权角色。decide 查过期，对外统一
  not-found（真实原因只进审计，不给存在性 oracle）。
- **Hub hello 带设备凭证**：注册生成 32 字节 token，
  注册表只存哈希，明文只在注册打印一次与本机
  hub-credentials.json（0600）；设备侧 NYRA_HUB_TOKEN
  或凭证文件供 token。旧注册无哈希走兼容期：中继绑
  回环放行+警告、绑非回环拒绝。upgrade 带 Origin
  一律拒绝（浏览器网页不能连中继冒充）。入站帧绑
  发送方：approval_request origin 强制 =from、
  approval_decision 只认 notifyDevice、task_result
  只认任务目标，决定记真实 decidedBy。入站 task 查
  本机 remoteControl（新注册默认关）与发送方注册状态。
- **配对与 token 卫生**：手机配对码 CSPRNG、错 5 次
  作废、锁内 CAS 防双消费，手机主动帧绑已配对名；
  execDaemon 空/短 token 构造抛错、恒定时间比对、非
  回环绑定须显式 allowRemote、denied 计数关连接；
  friend grant/workQueue lease/SFU HMAC 恒定时间比对，
  lease token 只存哈希且查过期；SSO 身份键含 issuer
  （异 IdP 同 sub 不串号）；SCIM owner 组离组/删组
  回收降权（记 role_source，人工 owner 不误降），
  SCIM 首账号不自动 owner；block/remove 好友连带
  吊销 grant；orgs 操作者缺省抛错不默认 owner；
  vault iterations 钳区间外按损坏、lock 全清缓存；
  AG-UI 会话 id 带 token 前缀、serve disable 即时生效；
  guest 工具集不含读文件/记忆/笔记/会话搜索。

诚实边界：Hub 仍是明文 ws（token 防冒充不防嗅探，
局域网可信假设不变，跨网用隧道）；手机 App hello
尚不带 token，手机条目重新 register 后须 App 支持
填 token 才能连非回环中继，在此之前保持旧注册走
回环兼容；审批 id 仍 8 hex（三渠道回调正则写死，
放宽后同批改长）；approveFn 未透传完整工具参数，
超长内容尾部差异仍可能同指纹（摘要全文已入哈希）；
本批前 SCIM 提权且无 role_source 的存量 owner 离组
不自动回收，须人工核名单；MCP 调用方分档与限流、
grant 接入 /mcp、a2a/agui token 过期、群 bot mode
封顶留档后续批。

## 不可信内容与提示注入纪律（第 52 批）

三区审计（工具结果/文件/记忆、消息类入站、技能/插件与系统
提示组装）。已有围栏（wrapUntrusted）与提议门未动，缺口集中在
「围栏逐工具自愿接入」「system 段来源无分级」「审批层不认
来源」三类，本批口径：

- **中央默认围栏**：executeTool 出口默认 frameUntrusted（只框
  不删句），可信回执白名单（写类回执、usage 等自生成文本）与
  错误结果原样，已围栏不重复框；新工具默认被框，不再默认裸回。
  MCP 直执行与 search_tools 结果同样围栏/标注。致命三元组腿2
  按声明表+结果标签双认记账（声明表补全外部内容工具、MCP
  真名 mcp_<server>_<tool> 可认），system 段注入项目 AGENTS/
  非全局技能、路径触发技能时显式记腿2。
- **system 段来源降级**：冲突裁决写进基座（机主当轮指令 >
  Soul/全局 AGENTS > 项目 AGENTS/技能 > 记忆）。项目 AGENTS.md
  降级头+8000 字上限+拒软链，全局层排前；技能索引/全文带
  来源层标签、同名覆盖明示、allowedTools 仅声明不构成授权；
  路径触发文案中性化。记忆回落段与命中段同款标注+上限。
  市场技能装进 skills-untrusted 未信任区（内联命令不自动
  执行，机主手动移入 skills/ 才算显式信任），安装摘要列
  内联命令；草稿 verify 绑 sha256、approve 复验。
- **审批层认来源**：提议门反转——对端来源非只读工具一律进
  提议（未知/动态工具默认进），不再维护写工具名单。checkApproval
  快路（allow 规则、分类器、grant、钩子 allow、记住的规则）
  在 origin=peer 或本轮腿2已记账时全部降级人工，降级期间
  人工批的「始终允许」不记账。分类器与智能评审不得批常问集
  + shell + save_skill + memory_append + skill_market_install；
  评审 summary 进 XML 块转义。memory_append/save_skill 任何
  快路不自动放行、full 模式仍问人；记忆正文须被证据引文
  支撑且过可疑扫描，审批摘要露全文/内联命令清单。
- **消息类入站标注与 origin 覆盖**：Bot 每条发言带
  [发言者 角色] 前缀、非 owner 围栏、附件文本一律围栏，
  群聊共享会话不再洗白；member 私人读与 guest 同口径；
  /new、/stop 限 owner/admin。邮件/事件触发任务 origin=peer，
  邮件头与事件占位符进围栏，任务来源账本损坏 fail-closed
  按 peer；answer_question 与未授写对端接口排除私人读，
  AG-UI/ACP 入站围栏与 A2A 对齐、A2A 会话绑 token。
  群 transcript 转义行首防伪造机主行，机主段单独标注。
- **压缩防洗白**：摘要指令明示围栏内文字只作事实转述、不写
  成决定/待办；摘要与重读备注回注带数据标注；记忆提议抽取
  跳过摘要/重读消息，peer 会话不抽取。

诚实边界：围栏与标注是给模型的口径、不是硬隔离，温和指令
仍靠模型自觉+审批层兜底；读文件即记腿2后快路降级频率上升、
读后 shell/http_post 三项齐全时 full 无人可问会拒绝（有意
取舍）；本地来源 group_session_send/multi_model/delegate 仍
无审批门（对端已进提议）；对端已授写时私人读仍可用（写提议
逐条批、读直接执行）；Bot admin origin 保持 local；dream 与
memoryProposalCli 两条抽取路径未传 origin（只有摘要前缀
过滤）；群 bot id 恰好叫 user 仍与机主 sender 撞名（未加
保留字以免砖存量房间）；草稿可疑拦截只拦注入类标签，
「运行命令」类只记账不拦（技能正文合法含之）。

## 依赖与供应链纪律（第 53 批）

- **MCP 服务器拉起（CI 红修复）**：spawn 的 cwd 启动前验明存在
  且是目录，不存在报清哪个 workdir 错，不静默回落、不再只剩
  「工具列表为空」（Windows 上 workdir 写成 /tmp 即此症，自第
  49 批加 cwd 起红）。Seatbelt profile 新增 extraReadable：
  MCP 命令本体与绝对路径参数所在目录进只读白名单（与 bwrap
  roBinds 同口径）——node/bun 常在 /opt/homebrew、~/.nvm、CI
  hostedtoolcache，第 48 批读面收紧后不在白名单、沙箱内解释器
  读不到（macOS 自第 49 批 head 起红，48 批 CI 被并发取消未
  暴露）。findOnPath 跳过 PATH 空段/相对段，与第 49 批裸名
  解析同口径。
- **插件直装补门**：`nyra plugin install` 先预览摘要（技能/
  工具/权限声明，第三方文本剥控制字符）+ 用户确认，安装按
  预览文件树哈希复核，确认后内容被换即拒绝；`--yes` 是脚本
  场景显式跳过、摘要照打。同名换 git 来源、版本降级无
  `--force` 拒绝（本地目录升级路径不同是常态，只拦 git 换源）。
  git 来源拒查询串/片段（token 不落盘不展示）。
- **市场一致性**：bot 条目索引与 bot.json 的 name/version
  必须一致（与 skill/template/connector 同口径，防索引冒充
  低报）；update 版本不可比时拒绝而非放行（防非数字版本绕过
  降级检查）；条目文件读取 1MB 上限（索引/bot.json/技能等
  先 lstat 查大小，对齐插件侧）；安装摘要剥 ANSI/控制字符；
  skill_market_install 已装检查改查 skills-untrusted。
- **依赖与 CI**：bun.lock 全条目 sha512、CI frozen-lockfile
  （核查确认）；node-binaries 顶层权限改 read、Release job
  单独 write，签名证书值只进签名步 env（job 级只放布尔
  存在性，PR 构建不再握秘密）；核心 workflow checkout
  persist-credentials: false；Dockerfile 基础镜像钉 Bun
  1.4.4、--production；.gitignore 补 .env*/*.pem/*.key/
  .nyra/.bun 与 node_modules 符号链接形态。

诚实边界（登记未修）：MCP 预置未钉版远程执行已于第 67 批
关闭（10 个 stdio 预置全钉 `pkg@x.y.z`，见文末第 67 批节；
默认仍关）；插件/市场无签名与条目哈希钉住，只有事后
TOFU 哈希，clone 拉分支 HEAD 无 ref 钉法，市场源不记 commit
且永不刷新；prepare→execute 内容未冻结（本地活源确认期间
可变）；CI actions 35 处未钉 SHA；运行时依赖全 `^` 靠 lock
钉，`@modelcontextprotocol/client` 无代码引用待删（删须重生
lock）；trustedDependencies 未显式声明，传递依赖 install
脚本跑不跑取决于 Bun 默认信任列表；desktop/mobile workflow
与 Gradle 依赖锁定、字体/权重出处许可不在本批（core 范围外
或需用户决策）；无自更新机制（updateCheck 只查不下），安装
脚本取自 main 分支、哈希与二进制同源、升级无回滚备份。

## 资源上限纪律（第 54 批）

- **统一口径**：新 `src/resourceLimits.ts`——上限一律
  `NYRA_LIMIT_<名>` 环境变量机主可调（全串整数解析、夹区间、
  无效回默认，远程内容设不了 env）；超限保留头部并明示省略
  数/上限值，不静默丢、不误伤正常大任务。触发拒绝的文案
  写清上限与调法。
- **累积封顶**：shell 三路（流式/非流式/沙箱）、Seatbelt、
  命令后端、Codex CLI 子进程输出累积默认每流 1Mi 字符
  （`NYRA_LIMIT_SHELL_OUTPUT_CHARS`），省略说明拼在截断之后
  保证可见；LSP 帧缓冲 16Mi 字符超限断开重连；Bot 非
  Telegram 渠道空批短睡 250ms 防忙等烧 CPU；入职行提问器
  缓冲/积压封顶。工具出口中央上限 256Ki 字符
  （`NYRA_LIMIT_TOOL_RESULT_CHARS`），围栏前截、尾标不吃。
- **解析上限**：read_file 超 8MiB 只读头部 64KiB 并明示真实
  大小（`NYRA_LIMIT_READ_FILE_BYTES`），edit_file 超限明确
  拒绝；grep 遍历深度 32、文件数 20000
  （`NYRA_LIMIT_GREP_FILES`）、单文件 2MiB 跳过，结果明示
  可能不完整。
  list_dir 条目上限 1000 明示截断。PDF：stat 先行、Flate
  解压 64MiB 封顶、ToUnicode bfrange 宽度 ≤65536（此前一行
  可数十亿次循环）。聊天 zip：整包 128MiB stat 先行、只解压
  第一条 conversations.json、脱敏递归深度 ≤64。Provider
  响应体流式封顶 16MiB（`NYRA_LIMIT_PROVIDER_BODY_BYTES`）、
  超时罩到正文读完、模型列表 ≤1000。
- **账本分段轮转（40 批登记定案）**：高频审计/记账账本
  （bot/gateway/policy/connector/peer 审计、intent 裁决、
  用量、MCP 花费）超 8MiB 分段
  （`NYRA_LIMIT_LEDGER_SEGMENT_BYTES`）：旧段改名
  `<file>.000001` 等，manifest 记每段 sha256 与上一条
  manifest 哈希链；**只分段、永不删行删段**，删段是机主
  显式决定；读取方读全部段，缺段计入 incomplete/skipped
  （SIEM 导出、MCP 成本 fail-closed 口径不变）。
- **保留上限**：影子快照每工作目录留 50
  （`NYRA_LIMIT_SHADOW_SNAPSHOTS`）；证据分区 2000 文件
  （`NYRA_LIMIT_EVIDENCE_FILES`）超限最旧一半归档子目录、
  不删；检查点 undone 留 5（`NYRA_LIMIT_CHECKPOINT_UNDONE`）；
  终态 run 目录留 1000（`NYRA_LIMIT_RUNS_KEEP`，running/
  queued/awaiting_approval/interrupted 永不删）；corrupt
  备份每源留最新 3（`NYRA_LIMIT_CORRUPT_BACKUPS`，启动清扫）；
  conversations.db 保留期机主 opt-in
  （`NYRA_LIMIT_CONVERSATION_DAYS` 设了才 prune，默认不删历史）。
- **长驻表封顶**：读缓存 512 条（命中刷新位置）、网关 runs
  200（保 running/pending）、网关事件 2000/会话（游标单调、
  旧游标落丢弃区从最旧存活续）、ACP 会话 200/transcript
  1000 条（全文在会话文件）。

诚实边界（登记未修）：全局并发 agent 无闸（gateway/bot/
AG-UI/A2A/ACP 只限同会话一轮）、Hub 连接/hello/扇出与账本
非终态积压、execDaemon 单连接无限并发 spawn、HTTP/SSE
连接与速率闸、Bot 入队前附件/转写放大、workQueue/scheduler
容量、video 信令/egress 连接闸、repoMap 软链环与全仓扫描、
群 Bot 嵌套委派放大、glob/正则回溯（memo 与长度顶）、
teamPack/workflow 深嵌套预检、notes/skills 全量扫描与注入
上限、媒体整读与字幕、office 导出总字节、知识/记忆导入
整读、配置旁路直读与账本整读 helper——均为审计登记、
下一批优先；低频审计账本约 30 种未接分段轮转
（框架已备、逐个接入是机械活）；approval-cards 状态账本、
computer/phone-activity、proactivity、schedule-returns、
inbox 未轮转；sessions/*.jsonl 与记忆条目无保留上限；
语音/视频落盘（voice mp3、videoCall 帧、录制账本）未清扫；
影子快照 git 后端只删 worktree 元数据，对象回收靠 git gc；
证据归档只界定单目录文件数、总磁盘仍是机主保留决策；
无磁盘剩余空间水位守卫；tasks/ 目录、run list 全量加载、
检查点 records 全量解析未界定；eval 工具子进程累积未封顶
（开发工具面）。

## 并发与连接闸纪律（第 55 批）

- **全局并发 agent 闸**：新 `src/agentGate.ts` 挂在
  `Agent.runLoop` 入口，一处覆盖全部入口（网关/Bot/AG-UI/
  A2A/ACP/CLI/任务/workflow delegate 步）。按**根任务树**
  计格：根回合占 1 格，整棵委派树借用根格不再排队（按实例
  计格会父等子、子等格死锁）；单棵树宽度仍由并行 ≤5、每层
  预算 ≤8、深度上限界定。上限 `NYRA_LIMIT_AGENT_RUNS`
  默认 8（每次 acquire 现读、改 env 不用重启），排队上限
  `NYRA_LIMIT_AGENT_RUN_QUEUE` 默认 32。
- **类别与公平**：owner/background 有界排队（满抛
  AgentGateBusyError，文案含上限与 env 名），peer 不排队
  直接拒（排队会把连接与闭包钉在内存，协议客户端可重试）。
  机主保留格：非 owner 活跃 < 上限−1（上限=1 时不保留，
  否则后台永不跑）；peer 子顶为上限一半。调度 owner 优先，
  background 被越队满 4 次强制先行（计数判定，不断墙钟），
  后台不饿死、peer 不享防饿死。类别接线：CLI 缺省 owner
  （scheduler/群计划/golden 为 background）、网关按 who
  （owner/配对设备 owner、account background）、Bot 按角色
  （owner/admin/guest-member → owner/background/peer）、
  群成员 background；未接线入口缺省按 origin 推导
  background/peer，**绝不缺省 owner**。排队等待可取消
  （/stop 摘除等待者），BusyError 不被取消收敛吞。
  workflow llm/coordinator 步同闸 background 计格。
  delegate 任务文本上限 `NYRA_LIMIT_DELEGATE_TASK_CHARS`
  默认 20000，超限入口拒绝不消费预算。
- **连接与速率闸**：`FixedWindowLimiter`（时钟注入）+
  计数闸，构造/启动时 `limitFromEnv` 快照（改 env 须重启
  对应服务），拒绝文案含上限与 env 名，形态为 HTTP
  429+Retry-After、WS close 1008 或 upgrade 前 429、exec
  denied 行、ACP -32000、同会话 busy 409。Hub：总连接 64、
  未鉴权 16、hello 截止 5000ms、单设备 socket 8（扇出随之
  封顶）、单连接帧 600/分、坏帧 8 次关连接。execDaemon：
  连接 16、单连接并发 spawn 4、全 daemon 16、首请求截止
  10000ms、输出背压、close 杀全部子进程。Gateway：连接
  128、SSE 32、1200/分/IP、未鉴权面 60/分/IP。AG-UI/A2A：
  各连接 32、并发 run 4、120/分/IP 在读 body 前查、同会话
  busy 守卫。ACP 跨会话并发 turn 4。egress 代理连接 64
  含隧道、闲置 300000ms 双向关。UDP 发现应答 60/分超限
  静默丢弃。视频信令连接 128、房间 32、未 join 截止
  5000ms、帧 600/分（单房 8 人/64KiB 不变）。SFU 活跃房
  64、角色切换查目标角色上限（修绕过）、单帧 payload
  262144 字节。GroupVideo 活跃房 64、单房消费者 64。
  LiveKit 并发通话 2。OAuth 回环不加闸（短命+5 分钟总
  时限+state 恒定时间校验，登记在案）。
- **入队放大与队列容量**：Bot 单会话排队
  `NYRA_LIMIT_BOT_SESSION_QUEUE` 默认 50、全局
  `BOT_GLOBAL_QUEUE` 默认 500，超限回 full 与取消分开、
  明示「排队已满」并退还配额；附件下载+语音转写预处理
  并发 `BOT_PREPROCESS_CONCURRENCY` 默认 4（每 BotRunner
  一份），超限明示拒绝退配额；每消息附件总数含语音 5、
  总字节 20MiB，超出跳过明示；语音时长预检 600 秒、
  转写文本截断 20000 字明示。workQueue 积压
  `WORK_QUEUE_TASKS` 默认 1000（幂等命中不占名额）、终态
  保留 1000 入队时剪最旧（缩短幂等窗口，注释写明）、
  key 200 字、payload 65536 字。scheduler 任务总数 200
  只挡新增（存量 load 不丢）、单轮认领
  `SCHEDULE_DUE_PER_TICK` 默认 20 按 last_run 最旧优先、
  其余保持到期下一轮（不改 last_run、stderr 明示延后数）、
  max_turns 上限 100（新增严格拒绝、存量 load 钳到上限
  保留任务）。群委派共享预算：每条群消息一份
  `GROUP_DELEGATE_CALLS_PER_MESSAGE` 默认 8 全体成员共享
  （0=成员不可委派；预算按层记账，成员层与子层各一份
  上限，总量可达 2 倍，是既有语义）、成员深度 1；
  每房间发送队列 20、房间数 100；房间历史不截断
  （机主决策，登记在案）。

诚实边界（登记未修）：全局闸是**进程内**信号量，多进程
（网关+CLI+守护）各一份、机器总并发是各进程上限之和，
跨进程文件租约未做；审批等待占格（长审批占格排队后面
任务，保留格兜机主）；plan/dream/knowledge 等不经
runLoop 的直调 provider 路径不在闸内；workflow 步被
agent 任务同步等待且上限=1 时可能互等到取消（acquire
未传信号）；排队无新运行事件，可见性靠 BusyError 文案
与 agentGate.stats()；Bot 预处理信号量与 SessionQueue
每 runner 一份、网关多 runner 各自计数；Hub 账本非终态
积压、repoMap 软链环、glob/正则回溯、teamPack/workflow
深嵌套预检、notes/skills 全量扫描、媒体整读、office
导出总字节、知识/记忆导入整读、低频账本约 30 种未接
分段、sessions/*.jsonl 与记忆条目保留、语音/视频落盘
清扫、磁盘水位守卫、eval 子进程累积仍为登记项。

## 解析深度与扫描放大纪律（第 56 批）

- **算法先行，长度闸纵深**：glob 三处指数回溯（技能 paths
  `**` 递归、权限规则 path glob、policy `*` 转 RegExp）实测
  9–32 字 pattern 打出 12–21 秒——前两处 rec 加 memo、policy
  删 RegExp 复用单星贪心，语义不变；入口再加长度/条数闸
  （specifier ≤1024、规则数 deny>ask>allow 占名额防 allow
  洪泛挤掉 deny、技能 paths ≤32 条、policy when/深度/规则数）。
  正则长度闸挡不住回溯（`(a+)+$` 7 字即指数）：共享
  `regexPatternProblem` 拒绝反向引用与嵌套量词组（启发式、
  误伤明示改写），grep/干预规则/输出 schema 编译前统一过，
  匹配输入上限 `NYRA_LIMIT_REGEX_INPUT_CHARS` 默认 65536。
- **形状预检在递归之前**：`jsonShapeProblem` 迭代式查深度
  （`JSON_MAX_DEPTH` 默认 32）与节点数（`JSON_MAX_NODES`
  默认 20000）；workflow 定义字节闸 1MiB+JSON 形状预检+
  steps/branches 长度前移（此前 hasApprove 递归在深度闸前
  RangeError 穿透、步数后验）；teamPack YAML 解析线程化
  深度/节点预算（flow 嵌套平方级，事后预检救不了）、条目
  条数与字段长度闸、账本读前大小闸（超限抛错不返回空表，
  防 save 静默覆盖）。
- **扫描不跟软链、计数封顶、截断可见**：repoMap 改 lstat
  （软链目录不递归、软链文件仅区内 canonical 才收，此前
  2 条自指软链挂死整轮、软链逃逸读区外签名），深度/条目/
  候选文件三闸+只读文件头部，截断说明拼进注入段。技能
  文件 stat 先行/扫描数/索引总量/全文总量（系统段与路径
  触发共用运行级预算，路径触发在工具出口截断之后不再裸奔）/
  内联命令数闸。notes 标题只读头部、扫描文件数/字节/单文件
  三闸、append 不再整读整写。知识库 addFile/addText/addDir
  预算、appendNotes 尾读、listBases 流式计数、loadNotes
  大小闸、PDF 累计膨胀预算（此前单流封顶、流个数无界）。
  记忆导入字节/条目闸+去重 Set+批量追加只同步索引一次
  （此前每条全量同步 O(N²)）、本地记忆总量闸、导入存档
  保留份数。媒体 stat 先行（图/帧/音频此前整读后才验上限）、
  视觉总量闸、字幕字节闸（yt-dlp --max-filesize+stat+文本
  截断）、setup/TTS 流式封顶。office 导出上限钳区间、
  构建前预估总量拒绝（此前整包构建完才验）、cells 顶、
  列宽单遍。
- **低频账本接分段**：41 本审计/记账账本接 54 批分段轮转
  （含 intervention/cron-incidents 删 prune 换全保留语义）；
  须读全历史的读者同步改读全部段，缺段计 skipped 或
  fail-closed（admission 导出缺段拒绝、guard 限流计数缺段
  按不可证处理防轮转瞬间 fail-open）。eval 子进程输出
  字节计数超限杀进程显式拒绝（截断会坏 JSON，不用截断）。

诚实边界（登记未修）：状态账本不接分段（approval-cards、
inbox、dry-runs、memory-tidy、shadow index、knowledge
notes、memory-entries、semantic-facts、runs events、
sessions、MEMORY.md——轮转即丢状态或破坏原地重写，须
压缩快照设计）；telemetry-spans/dream-runs/hub 账本已有
自有封顶、帧文件序号语义、shadow-runs clear 语义、
handover changelog 人读文件不接；正则复杂度是启发式
（交替重叠粗判会误伤、非常规回溯形态可能漏检），后端
grep 分支未加复杂度自验（GNU grep -E+超时，schema 长度
闸两分支都生效）；system 注入无总量硬截（只封技能段，
全局 AGENTS/Soul/文风段源头未全封，硬截会截机主规则）；
Hub 账本非终态积压、sessions/记忆条目保留、语音/视频
落盘清扫、磁盘水位守卫仍为登记项；loadTeamPacks/
readJsonLedger 超限抛错的 CLI 呈现未逐处打磨。

## mac 平台修复与审批语义 B（第 57 批）

- **Seatbelt 软链双拼写**：workdir/extraReadable/extraWritable
  入 profile 前 realpath（存在时），原拼写与 canonical 都发
  subpath；每个路径再发祖先链
  `(allow file-read-metadata (literal "<祖先>"))`（只给 stat
  类穿越，不给内容读）。macOS 的 /tmp、/var、/etc 本就是软链，
  CI 的 workdir/工具目录也常经软链到达，SBPL 按解析后路径匹配，
  只发原拼写时沙箱内读不到本该可读的目录、祖先处 stat 被拒
  看似“目录不存在”。
- **启动面最小放行**：mach-lookup 只给
  `com.apple.system.opendirectoryd.libinfo` 与
  `com.apple.system.logger`，加 ipc-posix-shm、
  process-info*（same-sandbox）、时区库
  /private/var/db/timezone 与 /var/db/timezone 只读；
  workspace-write 也给 /dev/null、/dev/stdout、/dev/stderr
  file-write-data。不放开 mach-lookup 全面，deny default 不变。
- **信号死记 -1**：runSeatbelt close 改 `(code, signal)`，
  被信号杀死记 code=-1（与 bwrap 对齐，此前记 0 当成功），
  信号名注记进 stderr；formatSandboxResult 的 code=-1 同带
  「错误：」前缀。
- **MCP 沙箱路径与死因**：mcpServerRoBinds 的命令与绝对路径
  参数先 realpath 再 dirname（软链命令的真身目录进只读面），
  过滤根换 profile 已覆盖的系统根；seatbelt 分支 spawn 用
  seatbeltBinary() 绝对路径、服务器命令经 findOnPath 解析成
  绝对路径。子进程 stderr 留尾部 ≤4KB，脱敏后拼进启动失败
  错误，manager 日志能看到死因（此前直接丢弃，只剩“已退出”）。
- **审批语义 B**：窄前缀/编辑规则（prefix/edits ruleHit，
  用户当场批下记账的“这类操作不再问”）豁免腿 2 的快路降级
  （fastPathBlocked）——shell 输出本身记腿 2，批完第一条第二
  条就逼问则规则形同虚设，且窄规则匹配时重做简单命令检查、
  复合命令匹配不上。豁免只到腿 2：对端来源仍降级，三腿齐全
  （trifectaForceAsk）仍强制人工，其它快路（allow 规则、
  分类器、grant、始终允许缓存、脚本预授权）照旧被挡；
  降级期间新批的“始终允许”仍不记账。

诚实边界：本批在本地 Linux 上实现与验证——profile 生成、
软链双拼写、MCP stderr 尾部、审批语义 B 都有确定性单测，
但 sandbox-exec 真执行（echo/git 退出码/信号死）本地无法
实证，darwin 用例在非 darwin 跳过；mac 上 profile 是否真能
让 node/git/MCP 服务器起得来，真伪待 mac CI 验证，三红未
转绿前不算修好。

## 磁盘水位与保留清扫纪律（第 57 批）

- **磁盘水位只 gate 可选大落盘**：`diskFreeBytes`（statfs
  bavail×bsize、读不到 null 不拦、60 秒缓存）+
  `checkDiskWatermark`（`NYRA_LIMIT_DISK_FREE_MIN_MB` 默认
  512、钳 [0,1000000]、0 禁用；默认值另钳整盘 10%，免得
  小盘/tmpfs 上水位 ≥ 整盘永远拒绝，机主显式设置则精确
  执行）。低于水位拒绝：voice 三处
  mp3（agent 回读、voice speak、voiceCall 回写，合成前查、
  免白花钱）、videoCall frames/spool 落盘与 inbox 收帧、
  影子快照拍前；拒绝文案明示剩余量与调法。**绝不 gate
  会话/记忆/审计写**——那些写不进去是数据丢失；gateway 与
  bot 启动时低于水位只 stderr 警告一行（与 corrupt 备份
  清扫同位置，`src/retention.ts` 编排）。
- **通用旧文件清扫**：`pruneOldestFiles` 按 mtime 留最新
  keep、lstat 非软链才碰、只删普通文件、1 小时内与点名
  文件永不删、单删失败不拦。voice mp3（speak-*/call-*）
  三处写后清扫，留 `NYRA_LIMIT_VOICE_FILES` 默认 200
  （钳 [10,100000]），刚写的那份点名保护。
- **sessions 保留机主 opt-in**：`NYRA_LIMIT_SESSIONS_KEEP`
  未设/写坏一律不删（默认永不删会话史）；设了按 mtime 留
  最新 keep（钳 [10,10000000]），叠加
  `NYRA_LIMIT_SESSION_DAYS` 取交集（超 keep 且超龄才删）。
  活跃会话（gateway 传 runs 键）、1 小时内、非 *.jsonl、
  软链永不删；启动扫、删了 stderr 报数。
- **记忆只警告不删**：启动查 MEMORY.md +
  memory-entries.jsonl + semantic-facts.jsonl 总量，超
  `NYRA_LIMIT_MEMORY_WARN_BYTES`（默认 8MiB、0 禁用）
  stderr 警告并指引 `nyra memory tidy` / `review`；
  **记忆永不自动删**，删改是机主显式决策。
- **video 落盘清扫**：spool 孤儿启动清（通话终态，或无
  session.lock 且 spool/*.png 超 24 小时）；inbox 数量闸
  `NYRA_LIMIT_VIDEO_INBOX_FRAMES` 默认 1000，超限丢新帧
  记审计、旧帧不删；frames/inbox 整目录机主 opt-in
  `NYRA_LIMIT_VIDEO_CALLS_KEEP` 未设不删，只删终态且无
  session.lock 的整个 video/<callId>，非终态/有 lock
  永不删。sfu 关房（含闲置回收）连带删 groupVideo 帧
  文件与 sfu 自身对齐，录制文件保留。

诚实边界：sessions 保留与 conversations.db 保留期
（`NYRA_LIMIT_CONVERSATION_DAYS`，第 54 批）是两套独立
开关、口径不一致——前者按份数（可叠加天数交集）、后者
按天数，各自 opt-in、互不联动，机主须分别设置，设一个
不等于另一个也清；统一口径未做。水位是 60 秒缓存的
启动/落盘前检查，不是配额：并发大写仍可瞬间写满，剩余
读不到时不拦。voice/video 清扫只认自家命名与目录，
机主手工放进 voice/、video/ 的异名文件不碰、也不计数。
记忆总量只警告，涨到影响加载性能仍靠机主 tidy/review。
第 54–56 批登记的「sessions/记忆保留、语音/视频落盘
清扫、磁盘水位守卫」至此已修；Hub 账本非终态积压、
eval 子进程累积仍为登记项。

## 状态账本压缩、Hub 积压与 system 总量（第 58 批）

- **mac 连接闸红根因**：56 批 CI macOS
  test-batch55-connection-gates 期望 429 实得 200，不是
  产品回归——测试丢弃 4 条 SSE 的未读 Response，Bun GC
  回收 body 关 socket，服务端在途计数提前释放（本地
  `Bun.gc(true)` 确定性复现，保留 Response 对照组正常）。
  修测试保活 Response 并加 GC 守卫，断言未放宽；真实
  客户端持有 Response，丢弃 body 关连接是正确行为。
- **状态账本压缩**（56 批登记）：dry-runs、approval-cards、
  inbox、memory-proposals 四本做终态保留压缩——非终态
  （recorded/pending/unread/未知 status）与坏行全留，
  终态留最新 1000（`NYRA_LIMIT_*_KEEP`，下限钳 10）；
  写入/决定/压缩同走一把 fileLock 再原子 rename，防
  rename 吞并发追加。自动触发带滞后（文件大小/可删行
  攒量/节省量），终态可暂时超过 keep，显式 compact 或
  攒够后收敛——防每次写都全量重写。memory-tidy 只修
  崩溃安全（原子写+锁），不开保留裁剪（applied 裁剪
  等于关 undo 窗口，机主决策）。runs 既有终态 prune
  挂启动清扫。分段读者漏接两处（memoryGate 拒绝记录、
  scheduler schedule-returns）改读全部段。
- **明确不自动动**：memory-entries/semantic-facts 修订
  历史（证据门本体）、knowledge notes（内容本体+向量
  引用）、runs 单文件 events（证据链）、sessions/
  MEMORY.md（57 批机主决策）。inbox 从不标已读的
  unread 无界、approval pending 过期、tidy undo 窗口、
  tasks/ 目录保留，均为机主口径登记项。
- **Hub 非终态积压**：准入闸单点在 create/request 内
  持 hub 锁——任务非终态全局 256/单目标 8/单来源 32，
  审批 pending 全局 128/单 origin 32/单 task 8
  （`NYRA_LIMIT_HUB_*`），超限类型化拒绝、绝不淘汰
  已有条目，幂等命中不占名额，拒绝记
  hub_task_rejected/hub_approval_rejected 事件（只记
  计数不记正文）。过期收尾 sweep：过期任务追加 timeout、
  过期审批追加 expired 终态行（审批 expiresAt 默认
  15 分钟，旧 pending 按 createdAt+TTL 推导，过期不得
  批准）；准入与 tick（30 秒节流）都先收尾再计数/转发。
  入站 deadline 以本机接收时刻起算，发送方 created_at
  钳制（未来时间不再永不过期占名额）。pendingSends
  512/单目标 128，满时不推进标记、明示、排空后重试；
  resultSummary 截 20000 字与帧上限对齐。
- **system 段总量硬截**：`NYRA_LIMIT_SYSTEM_CHARS`
  默认 131072（钳 16384–1000000）。段落结构化
  {id,保护,截断序}；不超预算逐字等于旧 join、无摘要。
  超预算按序截非保护段（文风<RepoMap<回忆<主动记忆<
  语义事实<记忆<技能索引<技能全文<延迟工具<后端/Poppy），
  行边界截、保留段头、截断明示计入预算，末尾预算
  摘要逐段对账且自身计入总量，结果保证不超预算。
  保护段（BASE/MODE/机器人身份/Soul/AGENTS.md 合并段）
  永不静默截，alone 超预算显式抛错列各段字数与 env
  名，由机主调高预算或精简——不替机主砍指令。

诚实边界：agentsMd 是全局+项目合并段无法拆分，整段
按保护计，项目层也占保护额度；拆分 loadAgentsMd
返回值后可把项目层降为非保护（59 批已拆，见下节）。
保护段超限是抛错 fail-closed（本轮 run 失败、报错
可操作），不是降级继续。Hub 审批被拒后对端按既有
nack 语义每 tick 重试一帧（帧速率闸兜底），未改。
账本压缩的滞后意味着磁盘占用收敛有延迟；非终态
积压靠过期语义界定（Hub 已做，approval-cards/inbox
59 批已做，见下节）。

## 修订撞号、项目层降级与通知/审批过期（第 59 批）

- **memory-entries/semantic-facts 修订撞号**（58 批
  审计发现）：两本账写路径此前无锁读-改-写，撞同
  id+revision 时 appendRevision 原样返回假装成功——
  两进程同读 revision N 同算 N+1，先写落盘、后写
  静默丢弃且调用方拿到成功。修：整段套跨进程文件锁
  （`.memory-entries.lock`/`.semantic-facts.lock`，
  复用 fileLock），锁内重读最新版顺延 revision，
  两写都进修订链、revision 连续单调、prevContent
  链不断；拿不到锁显式失败（memoryGate 抛
  store-locked、semantic 按既有口径返回 null/空，
  不谎报成功）。appendRevision 再加 CAS 兜底：同
  id+revision 整行逐字相同才算幂等重试，内容不同
  或已有更高 revision 显式失败，防不走锁的旧写者/
  手工改账本。semantic 取代/过期追加撞号重读顺延
  重试（≤3 次），最新版已非 active 不再标版。锁序
  无环：memory-proposals→memory-entries→
  semantic-facts、memory-tidy→memory-entries。
  账本行格式与既有语义（deleted 终态、事实幂等
  去重、过期惰性判断）不变。
- **54 批 Windows 15 vs 16 核查**：败在
  test-exec-daemon-tree:63 心跳文件大小断言，与
  57 批修的 test-bot-core TTL 拆分不同文件不同
  机制，未被覆盖。根因是固定 800ms 沉降后最后一写
  落在沉降窗外（孙进程真存活按 200ms 节拍 1.5 秒
  应涨约 7 字节，实测只涨 1 字节），非杀树失效。
  修测试沉降改轮询（大小连续 600ms 不变才算停稳，
  停稳后观察 1.5 秒零增长；真存活永不沉降、后续
  断言必红），判据方向不变、只去掉写死沉降时长。
  Windows 真机效果待 CI 验证。
- **agentsMd 全局/项目拆分**：新增
  `loadAgentsMdSections` 返回 {global, project}，
  原加载逻辑原样拆分（全局全文；项目层降级头+
  8000 字封顶+软链拒载；workdir 与全局目录重合
  只算全局层）；`loadAgentsMd` 改为两层非空以
  "\n\n" 连接，旧调用方零改动。system 组装全局层
  段 agentsMdGlobal 保持保护，项目层段
  agentsMdProject 非保护、截断序 65（记忆 60 之上、
  技能索引 70 之下：按 52 批来源层级项目高于记忆，
  与技能同层但技能是本轮命中步骤、项目自述不可信，
  故先截项目）。两段相邻、段间连接符与旧合并段
  内部相同，不超预算输出与旧版逐字一致；超预算
  先截项目层、全局层逐字完整（旧版大全局+大项目
  会因保护段合计超限抛错）；全局层 alone 超预算
  仍显式抛错，不静默截机主规则。
- **inbox unread 上限**：`NYRA_LIMIT_INBOX_UNREAD_MAX`
  默认 1000（钳 [10, 1e7]）。锁内先数 unread 再
  追加；超限不删旧 unread、不静默丢新条目、不抛错
  （appendInbox 多在任务跑完后调用，抛错会把已完成
  主流程打成失败）——明示拒绝：返回值
  InboxAppendResult{appended:false, unread, limit,
  overflowTotal}、stderr 警告带上限/env/计数、账本
  追加 read=true 的 inbox_overflow 审计行（保原
  run_id/status/摘要，不占未读名额，受 58 批 read
  保留压缩界定）；formatUnreadInbox 尾行明示被拒
  条数。标记已读后恢复入账。
- **approval-cards pending 过期**：
  `NYRA_LIMIT_APPROVAL_CARD_TTL_MS` 默认 15 分钟
  （钳 [1000ms, 7天]，与 58 批 Hub 审批 TTL 对齐）；
  新卡落 expiresAt，旧卡按 createdAt+TTL 推导，
  createdAt 不可解析 fail-closed 按过期。新增终态
  expired：create/decide/pending 与显式 sweep 均在
  同一把 approval-cards 锁内先过期收尾（追加 expired
  行、decidedBy=null 不冒充用户决定）再判；decide
  查过期，过期返回 null 不得批准/拒绝/停止；
  pending 不再列假 pending。expired 入终态参与
  58 批 keep 压缩，pending/未知 status 仍全留。

诚实边界：混跑旧版本二进制（不走锁）仍可竞态，
CAS 只能让新写者显式冲突，旧写者自身仍可能静默
丢写，属跨版本窗口。遗留已撞号账本不做迁移合并
（两行都保留、「最新版」取排序末行有歧义，下一改
从 max+1 顺延不再恶化）。读侧仍无锁（单行 append，
读到半行按坏行跳过）。appendRevision 全文件扫描
O(n) 现位于锁内，账本极大时临界区变长；这两本账
未接分段轮转。semantic 取代重试 3 次仍失败时新
事实已落盘、旧事实仍 active，属既有部分失败面。
压缩后重读备注仍用合并版 loadAgentsMd（含项目层
封顶版），不走 system 预算，既有行为未改。
overflowTotal 是账本现存计数（overflow 行受 read
keep 压缩裁剪），非终身累计。审批卡过期只落账本
expired 行，未记 standalone 运行事件。appendInbox
锁内全量扫描计数，上限调到极大时扫描成本随之涨。
tidy undo 窗口、tasks/ 目录保留仍为机主口径登记。
## 启动预算、保守保留与修订索引（第 60 批）

- **启动/内存预算复查**：58 批 CI 的 Startup and memory budgets
  派发即败。本地复测（编译产物）：二进制 148.6MB（上限 160MB）、
  gateway 空闲 RSS 55.5–55.8MB（上限 60MB，余量只剩约 10%，
  2026-11-19 基准 33.5MB）、首字节 45–56ms（上限 1000ms）、
  --help 编译产物中位 326ms（本地慢盘，源文件直跑中位约 45ms；
  上限 2000ms）。本地四项全过，CI 败因未实证（疑 RSS 在 CI
  机器越线或 --help 单样本抖动）；**阈值不放宽**，预算脚本
  --help 改跑 5 次取中位（测法去抖，非放宽）。
- **快路径传递依赖收口**：entry shim 此前只守直接 import，
  config 传递拉入 sandbox/seatbelt/windowsSandbox/resourceLimits
  与 vault/keystore。SANDBOX_BACKENDS 挪 configSecurity 叶模块，
  VERSION/resolveHome 挪零依赖 version.ts（config re-export，
  旧导入路径不变）；守卫测试加传递断言（config 不 import
  sandbox、entry 不 import config）。retention 改 gateway/bot
  启动时动态 import，其 videoCall 等传递依赖不进冷启动解析面
  （清扫 fire-and-forget 语义不变）。agentGate/systemBudget 是
  叶子小模块且运行时真用，不懒加载。
- **tidy undo 窗口**：审计发现隐式窗口——propose/apply/undo
  写死只读最近 1000 行，账本超 1000 行后旧 applied 已 undo
  不了且报错不提示。改全账扫描定位。保留口径保守默认：
  默认不删、超 `NYRA_LIMIT_MEMORY_TIDY_WARN_BYTES`（默认 8MiB，
  0 禁用）启动警告；机主设
  `NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP` 才裁最旧 applied 行
  （可叠 `_DAYS` 交集、带滞后），proposed/undone/坏行永不裁，
  裁掉即永久失去对应 undo（警告文案明示）。
- **tasks/ 目录保留**：此前从未被清扫（pruneTerminalRuns 只扫
  runs/）。默认不删、终态目录超 `NYRA_LIMIT_TASKS_WARN_COUNT`
  （默认 1000，0 禁用）启动警告；机主设 `NYRA_LIMIT_TASKS_KEEP`
  才裁最旧终态目录（显式传 keep 不借 runs 的 env，非终态/
  读不了永不删）；worker.lock 被活进程持有时整轮跳过。
- **appendRevision 索引缓存**：新 `src/revisionIndex.ts`，
  per-id record-high 链进程内缓存，锁内验签名（ino/size/
  mtime/ctime）：全等直接查链、纯增长验尾窗哈希后只解析增量、
  其余可疑变化弃缓存全量重建或回落旧全扫。裁决与旧算法逐字
  对齐（含同号逐字相同行在更高版之前 ⇒ 幂等成功的顺序语义）；
  写循环写满、fsync 后才更新索引，写失败弃索引。纯尾读不可
  证明正确（冲突行可在文件任何位置），不做。

诚实边界：gateway RSS 余量仍薄（本地约 55.8/60MB），本批
懒加载未降常驻 RSS（gateway 图本身大），CI 是否转绿待推后
实证；真要降 RSS 须拆 gateway 静态图（webui/渠道/视频面），
另批处理。索引缓存残余风险与 readCache 同级：同 size+同
mtime+同 ctime 原地改写、尾窗外深处改写后追加理论漏检，
靠 append-only 契约兜底；冷启动每进程仍全解析一次；两本账
仍未接分段轮转（归档段存在时索引回落全扫当前段，与旧读者
口径一致）；锁内预读（update 的当前版、semantic 取代链的
get）仍全扫，放大倍数只消了追加侧。tidy undone 行不裁、
tasks 裁后 task show/resume 查不到被裁任务，均已明示。

## gateway 常驻降耗与锁内预读索引（第 61 批）

- **gateway 静态图瘦身**：路由专属大模块改动态 import 首用才载
  （marketplace 及其传递、webui 资产/字体/群聊页、learning、
  skillDrafts、threads、responsibilities、mailInbox、eventTriggers、
  memoryBrowser、artifacts、projectMemory、groupPlan、invites、
  mobileExplore、pairingCrypto、evidence、gatewayClients、
  gatewayPresence、planMode；类型引用保留 type import）。
  静态传递闭包 208 模块/5985KB → 155 模块/4254KB（退出
  53 模块/1732KB）；编译产物空闲 RSS 本地实测 55.5–55.8MB →
  53.6MB（两遍 53736/53580KB，预算 60MB，首字节 36–58ms）。
  错误路径不变：有 try 的路由 import 放 try 内走原 400，
  catch 里要 instanceof 的放 try 前走 handle 500，
  noteRoundClient import 失败吞掉与原审计同口径。
  守卫测试钉静态图模块数/字节上限与已懒模块不回潮。
- **没懒的**：已被 agent/tools 静态拉入、懒了退不出图的
  （connectors/gmail、team、chiefGroup、mascots、reviewer、
  costCaps、smartApprovals、accounts、mcp；evidence 仍被
  knowledge 拉入）与同步公共路径（qrcode 的 startPairing、
  turnSummary/chiefGroup 的 sessionsView、hitl、modelRouting、
  pairing、fullModeRequests、scheduler 立即 tick）保持静态，
  改它们须先改同步语义，另批评估。
- **锁内预读走索引**（60 批登记收尾）：revisionIndex 每 id
  多存一条 latest 当前版定位 {revision, offset, length}
  （最大 revision、同号取文件序末条，与 get 升序稳定排序取
  末条逐字同义），不存正文、受 MAX_INDEX_IDS 封顶。
  memoryGate update/restore 当前版、semantic 取代/过期环的
  get 改索引定位回读一行；候选行形状校验不过、半行尾巴、
  归档段、符号链接、超上限、IO 错误一律 fallback 旧全扫，
  冲突文案与失败形态逐字不变。冷启动首改与 CAS 共用一次
  建索引（此前预读全扫 + CAS 冷建两遍）。

诚实边界：RSS 只降约 2MB、余量约 12%，agent/tools 核心图
（tools 359KB + agent 251KB 及传递）仍是常驻大头，真要再降
须拆 agent 工具面或 gateway 进程模型，另批处理；CI 机器 RSS
是否越线待推后实证。semantic 初始 listSemanticFacts（去重/
矛盾判定需全部当前事实）仍走 readCached 全量，公开读路径
get/list/search 未动；索引残余风险与 60 批同（append-only
契约兜底）。

## agent/tools 核心图降耗与 semantic 最新版缓存（第 62 批）

- **低频工具实现懒加载**（61 批登记收尾）：tools/agent 静态图里
  的低频实现改动态 import 首用才载，66 个工具名与 TOOL_SCHEMAS
  逐字不变（JSON 哈希改前改后一致），错误路径与文案不变
  （instanceof 的错误类在 catch 前动态取同一类引用；早退检查
  在 import 之前，未启用/未配置不载模块）。退出 gateway 静态
  传递闭包 24 个模块：office、computer、computerTask、poppy、
  mediaIngest（连带 mediaScopes、bughunt）、cdpBrowser、
  browserUse、lsp、vision、sessionSearch、multiModel、notes、
  activeMemory（连带 memoryEmbeddings；agent 先探
  active-memory.json 是否存在，不存在开关必关、不载模块）、
  connectors 三件套（gmail 含 gateway 两处状态路由）与
  registry/directory、knowledge（连带 toolPool、knowledgeFetch）。
  tokenize/scoreBm25 逐字抽到新叶模块 `src/bm25.ts`，
  memory/semanticFacts/toolPool 改引叶模块，knowledge.ts 再
  导出保旧 API。静态闭包 155 模块/4254KB → 129 模块/3437KiB，
  编译产物空闲 RSS 本地实测 53.6MB → 53.1–53.2MB（两遍
  53240/53076KB，预算 60MB，首字节 38–74ms）。守卫测试钉
  已懒模块不回潮与静态图上限。
- **没懒的**：computerGuard（电脑操作安全守卫，审批硬约束
  相邻）、checkApproval 依赖族（permissionRules/approvalRules/
  sentinel/lethalTrifecta/mode/subagentPresets/scriptPreauth，
  审批同步硬约束）、semanticFacts（buildSemanticFactsSection
  在同步公开 API buildSystemPrompt 内，预载会改直调语义）、
  skills/memory/evidence（同步公共路径多方拉入）保持静态。
- **semantic 最新版缓存**（61 批登记收尾）：listSemanticFacts
  此前每次全量遍历全部修订行建最新版 Map，账本追加后
  readCached 签名失效还要全文件重解析；create 去重/矛盾
  判定、expire、search 都走它。改进程内按账本路径缓存
  「每 id 最新版」：签名（ino/size/mtime）全等直接用；
  同 ino 纯增长验尾窗哈希后只解析增量行折入；截断/rename/
  原地改写/尾窗对不上全量重建；半行尾巴照旧折入但标记
  下次必重建（追加粘连成坏行时两条一起消失，与旧语义
  一致）。路径 ≤64、每账 id ≤200000 封顶，超限现算不缓存。
  返回逐条拷贝（含 evidenceQuotes 数组），修掉旧 toFact 与
  readCached 共享数组、调用方 push 污染缓存的缺陷。
  getSemanticFact 修订历史仍走 readRevisions 全行。

诚实边界：RSS 只再降约 0.4MB、余量约 13%，tools.ts/agent.ts
本体（361+253KiB）与 runs/i18n/mcp/costCaps/groups/providers/
team/accounts 等同步公共路径模块仍是常驻大头，再降须拆
工具面或进程模型，另批评估；CI 机器 RSS 是否越线待推后
实证。list 同号修订取先条、get 与 revisionIndex 当前版
定位取末条——既有口径不一致，本批保持各自旧语义未统一，
待机主拍板。最新版缓存残余风险与 revisionIndex/readCache
同级（尾窗外深处改写后追加、同 size+同 mtime 原地改写
理论漏检，靠 append-only 契约兜底）；create 去重仍对每条
最新版现算规范化正文（O(最新版数)），万级 id 高频建事实
时可再加规范化索引。

## CI 平台败项修复与同号修订口径统一（第 63 批）

- **Windows batch57 测试断言**（57 批 CI #1164 windows 两败，
  src 行为正确、测试口径错）：Seatbelt profile 的 SBPL 字符串
  转义把反斜杠写成双反斜杠是正确行为，测试改独立复算转义
  后比对（转义本身正是要守的，判据不放松）；祖先 metadata
  断言并入 posix workdir 祖先链，保证各平台真跑到（此前
  Windows 上循环空转）；MCP spawn 测试 PATH 拼接改
  `node:path` delimiter（此前写死 `:`，Windows 上整段被当成
  一个不存在的目录、回落裸名）。
- **连接闸 429 偶发**（56 批 mac、57 批 ubuntu 同项期望 429
  实得 200）：服务端计数无时序问题（dispatch 前计数、close/
  finish 才释放），败因是占位 SSE 的 socket 生命周期归 fetch
  运行时——58 批保活 Response 只钉 JS 对象，未读 body 仍可被
  GC/连接池回收提前关一条。占位改原始 socket 手写 HTTP 打
  同一 events 路由、收到 `: connected` 才算占位、finally 显式
  destroy，生死不再归运行时；GC 守卫保留并断言 socket 未
  destroyed；新增释放一条后 health 恢复 200 的加强断言，
  证明 429 确由占满触发。本地未能复现 58 批后变体（修前
  10/10、加压 15/15），Bun 内部确切触发点未钉死，修法是
  整类消除，CI 实证待推后。
- **同号修订取末条统一**（62 批登记关闭）：semantic-facts 与
  memory-entries 两本账的 list 折叠此前同 id+revision 取先条，
  get 与 revisionIndex 当前版定位取末条；统一为末条（`>=`），
  list/search/去重/过期及 memory 下游（embeddings/tidy/
  proposals 等经 list 的全部消费方）与 get 同口径。CAS 写裁决
  的 record-high 顺序语义（逐字重放幂等）是写裁决、非当前版
  读数，不动。迁移影响：仅遗留撞号账本（同 id+revision 多行
  异内容，正常写路径自 59 批起已不可能产生）的 list 读数从
  先条变为末条、与 get 一直以来的读数对齐；无撞号账本零
  变化、无需数据迁移，历史行不删不改。

诚实边界：mac 三败（gateway-mcp/desktop/mobile-pwa）57 批
CI macos job 被并发取消、本批未再验证，仍待后续 CI 实证；
seatbelt ancestorsOf 只认 `/`，Windows 风格路径不发祖先
metadata 行——Seatbelt 只在 darwin 执行、路径必为 posix，
非生产 bug，纯函数层完整性另批再议。

## 祖先链完整性、去重哈希与历史索引回读（第 64 批）

- **seatbelt ancestorsOf**（63 批登记关闭）：此前只认 `/` 且只剥
  尾斜杠，`/a//b///c` 的祖先全是带重复斜杠的死拼写、干净的
  `/a/b` 反而缺失，`/a/./b`、`/a/../b` 同理发永不命中的
  metadata literal（SBPL 按内核解析后路径匹配）。改先
  `posix.normalize` 再剥尾斜杠；相对/Windows 拼写回空（契约是
  darwin 绝对路径，相对 literal 进 SBPL 永不命中，不假装处理；
  不抛错——跨平台纯函数测试会把 `C:\` 路径喂进 profile 生成，
  profile 只在 darwin 执行）；反斜杠在 darwin 是文件名字符、
  不是分隔符，绝不当分隔符拆。词法折叠 `..` 跨软链与内核解析
  可能不一致，但路径存在时 realpath 变体的祖先链才是内核真链，
  原拼写链本就是 best-effort；最坏少发一条 metadata 使穿越被拒
  （fail-closed），祖先只发 `file-read-metadata`、不 widen
  内容读写。函数导出供直测（此前测试自带同算法副本、抓不住漂移）。
- **semantic create 去重哈希**（62 批登记关闭）：此前每次 create
  对全部最新版现算规范化正文。最新版缓存条目加 per-id 规范化
  正文 sha256（随 fold 维护、与 latest 同生命周期同封顶），判定
  先比哈希、哈希相等才回读原文精确复核，碰撞不改变语义；
  create 由同一 entry 快照派生 existing 并读它的哈希表（分开
  两次取 entry 之间外部追加会让哈希与拷贝错位假阴性）。
  `listSemanticFacts` 主体抽 `listFromLatestEntry` 供共用。
  仍是 O(最新版数) 遍历+拷贝，只消重复规范化；亚线性倒排
  （hash→ids、subject→ids）要处理 dup 多命中次序语义，登记不做。
- **getSemanticFact 历史走索引**（62 批登记关闭）：revisionIndex
  再存 per-id 全部修订行定位（文件序，含同号与非 record-high
  行，与 byId/latest 共享定位对象、不存正文），条数封顶
  1000000，超限整表弃置、历史回读回落旧全扫，CAS/latest 不受
  影响。`readRevisionHistoryRows` 与当前版预读同形
  （rows/none/fallback）：符号链接/归档段/半行尾巴/超封顶/逐行
  id+revision 复核对不上/IO 错误一律 fallback，坏形状行由调用方
  与旧全扫同口径过滤（不因更高版坏行回落）。历史回读是公开读
  路径不持写锁：同进程同步不交错，跨进程追加只增长不挪旧行
  offset，截断/rename 替换在签名或逐行复核处对不上回落。
  索引路径每次新解析行对象，顺带消除旧 readCached 历史对象
  与缓存共享、调用方改动污染缓存的面。memoryGate 的
  getMemoryGateEntry 同形，可后续复用同一 API，本批未扩。
- **登记收尾两件**：后端 grep 正则自验（56 批登记）——pattern
  长度封顶与 `regexPatternProblem` 复杂度启发式上移
  `toolGrepSearch` 入口，两分支共用（此前只在本地分支，后端
  `grep -E` 未自验；GNU grep 虽是 DFA 回溯风险低，口径须一致，
  直达调用绕 schema 也绕不过）；`dailyTotals` 坏行 incomplete
  （44 批留档）——账本有坏行时窗口内每一天标 incomplete（坏行
  日期未知，与 monthTotal 同口径，此前 dailyTotals 会宣称完整），
  数字不变。

诚实边界：mac 三败（gateway-mcp/desktop/mobile-pwa）仍待后续
CI 实证（57 批 CI macos 被并发取消、63 批未再验证）；去重哈希
急算随 fold（正文 ≤300 字、成本低于同行 JSON.parse，list-only
账本也付这份小成本，换实现简单与快照一致）；历史定位表与
byId 链同为进程内缓存，残余风险与 revisionIndex/readCache
同级（同签名原地改写、尾窗外深处改写后追加理论漏检，靠
append-only 契约兜底）；create 仍 O(最新版数) 遍历拷贝；
findFactContradictions 与抽取 known-norms 构建不在去重哈希
覆盖内。

## mac 信号死推演与指令审计兜底（第 65 批）

- **mac 真执行信号死**：59 批 CI macos 上 batch57 darwin 三测
  全信号死（echo/git code=-1、kill -SEGV 变 SIGABRT），62 批
  gateway-mcp 工具列表仍空。形态是 dyld/libSystem 启动 abort
  而非干净 EPERM：dyld shared cache 真身在 Preboot/Cryptexes
  卷（不在 /System 词法路径下，SBPL 按内核解析路径匹配），
  profile 只给 /System 时 dyld 打不开 cache 直接 abort。
  修：只读放行 /System/Volumes/Preboot、/private/preboot、
  /System/Cryptexes、/private/var/db/dyld、/var/db/dyld；
  具名 mach 服务补 cfprefsd.daemon/agent、securityd、trustd、
  system.notification_center（不放开 mach-lookup 全面）；
  user-preference-read、system-socket、设备 file-ioctl。
  写面不变、仍 deny default。
- **诊断进断言**：batch57 darwin 三测败时 stderr 尾部进错误
  信息；gateway-mcp 测试捕获 manager 启动失败 stderr，工具
  列表不符时断言信息带死因——下轮 CI 注解直接可见，不用翻
  全日志猜。
- **handleCommand 非 reply 审计**（44 批留档关闭）：switch
  整段兜底，非 reply 路径抛错（statusText/restoreSession/
  queue.cancel/bridge.decide/setDeliverHere/listGrants 等）
  记 error:command 审计再抛；reply 已记 error:reply 的不
  重复记；抛错形态不变。

诚实边界：mac 真机本地无法验证，profile 推演修复真伪待
CI 实证（若仍信号死，诊断输出将给出 stderr 死因再修）；
gateway-desktop/mobile-pwa 两败与 seatbelt 同根与否同样待
CI；mach 服务清单是最小启动面推演，可能仍缺项。

## 登记清扫与决策清单（第 66 批）

通读全部诚实边界登记后分类：已关闭的旧登记（全局闸 55 批、
Hub 积压/system 总量 58 批、inbox/审批过期 59 批、tidy/tasks
保留 60 批、同号取末条 63 批、eval 累积 56 批等）不再列；
仍开放的分三类——可自主修（大件：MCP 预置钉版、插件签名、
主进程 fetch 钉 IP、RSS 拆图、跨进程租约）、须机主拍板（见下
决策清单）、须真机/CI 实证（mac seatbelt、Windows 心跳沉降、
连接闸 429、预算 CI 败因）。本批挑小而高价值的五件做掉：

- **dream/memoryProposalCli 传 origin**（52 批漏口关闭）：新增
  taskOrigin 三路判定落盘会话来源（a2a- 前缀、用户回合 peer
  标注、tasks/runs 来源账本；任一命中 peer 整会话 peer，账本
  损坏对得上的 run 按 peer 不洗白），dream 与 memory extract
  逐会话解析后传入；runModelExtraction 与 addProposalDrafts
  加 origin 门（peer 不调模型、草稿不入队），模型路径逐回合
  过滤 peer 标注与摘要前缀（此前只看 role，摘要可洗进候选）。
- **checkAutoAllowed fail-closed**：判定本身出问题此前不拦
  接单，与 42 批口径不一致——整段判定移入 try，出错返回
  不允许+原因；账本路径被占成目录/软链时底层静默当空账
  花费归零的真漏口加形态预检；配了每日上限且用量账本有
  坏行（当日花费只是下界）不放行，没配上限时坏行只影响
  展示不拦。
- **运行事件镜像失败 auditWarn**（44 批最后留档关闭）：区分
  「不在这个目录」静默换下一个与「在此目录但镜像写失败」
  警告，不去另一目录补写防重复。
- **审批 id 8→12 hex**（51 批登记关闭）：APPROVAL_ID_BYTES
  4→6，三渠道回调正则改 8|12 交替兼容已发出旧卡，与
  grant/memg/fact 的 12 hex 口径统一。
- **Hub 明文 ws 警告**：hubPlaintextWarning 纯函数（ws 非
  回环才警告，含 ::1/127 段判定），connect 建 session 前
  与 relay 绑非回环时 stderr 明示 token 与任务内容明文、
  跨公网改 wss；docs/hub.md 过时口径（没有 TLS 与鉴权）
  修正为 token 现状。
- **getMemoryGateEntry 历史走索引**（64 批登记关闭）：照抄
  getSemanticFact 形态走 readRevisionHistoryRows，软链/归档/
  半行 fallback 旧全扫，取末条口径不变。

### 须机主拍板决策清单（每项选项+推荐）

1. 审计/账本段删除与总保留：永不删（现）/ 定保留期自动删
   旧段。推荐维持永不删，磁盘靠分段+水位警告。
2. sessions 保留（份数）与 conversations.db 保留（天数）两套
   开关统一：统一按天数 / 维持两套。推荐维持，改语义易误清。
3. 记忆总量只警告、inbox/tidy/tasks 保守默认：调默认自动删 /
   维持 opt-in。推荐维持 opt-in。
4. Hub 跨网部署：内建 wss / 维持隧道+明文警告（本批已加）。
   推荐维持隧道，内建 TLS 证书管理成本高。
5. 仓库信任门（.git/config filter driver）：首次打开陌生仓库
   弹窗信任 / 不做。推荐做信任门，是供应链真缺口。
6. 本地 delegate/multi_model/group_session_send 审批门：加门 /
   本地直通（现）。推荐维持直通，机主本人操作加门只添堵。
7. MCP 预置钉版版本选择与依赖精确钉版：逐个钉版验证 /
   维持未钉+默认关。推荐钉版（最大远程代码面），需联网选版。
8. 自更新渠道与桌面签名证书买哪张：待机主定预算。推荐先定
   证书再谈自更新。
9. 遗留撞号账本迁移合并工具：做 / 不做（读数已统一末条）。
   推荐不做，无实际损害。
10. 混跑旧版本二进制：强制最低版本拒绝旧写者 / 不管。
    推荐加版本握手警告，不硬拒。
11. 会话 JSONL 原文落盘：加密 / 维持明文+导出脱敏。推荐
    维持，加密伤可用性与恢复。
12. 接原生 Anthropic/Google provider：接 / 不接。推荐不接，
    现 OpenAI 兼容面够用。
13. 存量 SCIM 提权 owner 名单人工核：须机主核自己账号，
    代码侧无法代劳。

诚实边界：checkAutoAllowed 坏行口径（没配上限不拦）是本批
取舍、待机主确认；taskOrigin 无证据按 local（老会话口径），
来源账本被删的 peer 会话可能判 local；审批 id 手打变长
（按钮为主路径）；Hub 警告只在 connect/relay 打一次，短连接
不逐次警告；mac/Windows 真机与 CI 实证项仍待推后 CI。

## MCP 预置钉版（第 67 批）

66 批登记的最大远程代码面关闭：`src/mcpPresets.ts` 全部 10 个
stdio 预置由未钉版 `npx -y <pkg>` / `uvx <pkg>` 改为钉死
`pkg@x.y.z`，不再每次启动拉最新版执行；MCP 默认仍关
（`mcp_enabled: false` 未动），默认预置名单未动。版本为
2026-12-16 在 npm registry / PyPI 逐个核实的当时最新稳定版：
server-memory 2.2.3、server-sequential-thinking 2.2.1、
server-filesystem 2.4.3、server-github 2025.4.8、
server-brave-search 0.6.2、server-puppeteer 2025.5.12
（后三者官方已归档、npm 标 deprecated，钉其最后发布版，
预置说明原已注明归档）；mcp-server-fetch 2026.12.11、
mcp-server-time 2026.12.5、mcp-server-git 2026.12.11、
mcp-server-sqlite 2025.4.25（其 `--with mcp==1.30.0` 原已
钉死）。守卫测试 `test_mcp_presets_all_pinned` 正则断言每个
stdio 预置包参数为 `pkg@x.y.z`、`--with` 为 `==` 钉死、无
`@latest`，新预置未钉版即红。升级预置须改版本号并重新验证，
不许改回未钉版。

诚实边界：钉的是顶层包版本，npx/uvx 拉的传递依赖仍由
registry 当时解析（无 lockfile 钉传递依赖）；钉版只保证
「跑的是选定的那版」，不保证那版本身无漏洞，已归档三件
（github/brave-search/puppeteer）与 sqlite 不再收上游修复，
长期应换继任服务器；本批未逐个真机拉起 10 台服务器验证
（版本存在性经 registry 核实，启动兼容性待真机/CI）。

## mac 启动面补全与供应链钉版（第 67 批）

65 批 CI #1191 macos 仍 4 败，诊断进断言生效：三测 code=-1、
stderr 只有自家 SIGABRT 注记、子进程 stderr 为空。形态排除
profile 语法错（编译期失败非信号、stderr 有报错）与嵌套沙箱
（exit 71 带 sandbox_apply 报错），主嫌疑基础启动面缺口：
macOS 26 进程启动读根目录 listing（只给 metadata 时 true 都
abort 空 stderr，外部实证同形）、缺 file-map-executable
（dyld 映射与 file-read 分开的 operation）、系统根祖先
metadata 缺失、/private/var/select 未放行、ipc-posix-sem 与
mach-register 缺失。修：literal "/" 只给顶层名字、系统只读
根一份清单推导读/映射/祖先（新增 /private/var/select、
/Applications、/opt 只读——git 垫片经 xcrun 落 Xcode、
homebrew 工具链，home 密钥目录仍不在内）、具名 mach 清单
补 libinfo/securityd.xpc/trustd.agent/ocspd/mDNSResponder
等。deny default 与写面不变。探针：darwin 测试加对照组
(allow default) 跑 true/echo、语法错签名、真 profile -f/-p、
DYLD_PRINT_LIBRARIES、profile 全文落盘，败时整份进断言——
下轮 CI 一眼分层。诚实边界：mac 真机本地无法验证，修复
真伪待 CI；仍 abort 则下一嫌疑全局 file-read-metadata，
先看探针证据不预先放宽。

供应链：CI actions 35 处全钉 40 位 commit SHA（git ls-remote
逐一核实，annotated tag 钉剥离 commit；dtolnay/rust-toolchain
按上游要求钉 master 历史 SHA 并显式 toolchain: stable），
守卫断言全仓 uses 须 SHA+版本注释、同 action 单 SHA。MCP
预置钉版见上节。钉版只防上游悄悄换内容，不保证所钉版本
无漏洞；升级须改 SHA/版本号并重验。

## 指纹全参、分档限流、token 过期、直调入闸与杀进程树（第 68 批）

66 批登记大件挑可自主做的四项落地（51/55 批留档一并关闭）：

- **approveFn 完整参数入指纹**（51 批登记关闭）：此前
  checkApproval 只透传 command/cwd/fileTarget/timeout，Bot
  指纹绑的是工具+目标+摘要，摘要截断（write 预览 60 行、
  browser_type 只有长度、export_office 无 blocks 等）使尾部
  差异同指纹、session grant 误命中。现 opts 加 args，33 处
  调用点 31 处传规范化后完整参数（shell 的 command 本已全量、
  不重复加），四处 approveFn details 透传 details.args 进
  approvalArgsHash；args 只进哈希不落盘，绝不喂 smart
  reviewer/事件/账本。stableSerialize 加 32 层深度封顶。
  指纹输入变全 → 存量 grant 不再命中、重新批一次（fail-closed
  方向，无迁移）。网关「始终允许」的 fileScope/shellScope 是
  既有 UX 语义、与 Bot 精确指纹两套口径，未混改。
- **MCP 调用方分档限流**（51 批登记关闭一半）：/mcp 此前把
  所有设备压成字符串 device 不可区分。现 callerKey 为 owner
  或 device:<id>（审计同步具体化），速率闸 owner 600/分、
  device 120/分（env NYRA_LIMIT_MCP_*_PER_MIN，只计
  tools/call），并发闸 owner 8、device 2（env 同族
  *_CONCURRENCY），超限 429。grant 接入 /mcp（friendGrants
  加 mcp scope、Bearer 认 grant）仍登记二期。限流状态进程内，
  固定窗口边界可 2 倍突发，与既有闸同口径。
- **a2a/agui token 过期**（51 批登记关闭）：两边 token 加
  expires_at，签发默认 90 天、--ttl-days 1–365、
  --no-expiry 显式不过期；旧记录无字段视为不过期不砖存量，
  list/status 标注建议轮换；字段存在但解析失败或已过期
  verify 返回 null，与错 token 同待遇不泄露。顺带补 A2A
  每请求 enabled 复查（此前只在 start 查、运行中 disable
  不生效，与 AG-UI 口径对齐，公开名片一并拒）。过期只在
  请求入口查，长 stream 跨过期时刻不中断。
- **直调 provider 入 agentGate**（55 批登记关闭大部）：
  withGateSlot helper，闸外根路径入口层整段取一格——plan
  （gateway 按 who 推导、cli owner）、dream 润色与语义抽取
  （background，闸满标 gate-busy 可见不静默；手动提炼
  owner）、knowledge ask（owner，注入 chatFn 不包）、jev
  路由（background，BusyError 回落全员，唯一 fail-open）、
  video 帧（background，闸满明示报错）、contract verify
  （owner）。树内路径（reviewer/judge/hook/multi_model/
  autoCompact）已借格绝不再 acquire（total=1 必死锁），
  multi_model 树内 5 并行属 provider 调用层并发、另设信号量
  登记；手动 compact、树外 reviewer 入口穿线、workflow
  acquire 传 signal 登记后续。
- **超时杀进程树补全**：新 src/procTree.ts 收口五份复制的
  killTree（treeSpawnOptions/killProcessTree/
  killProcessTreeEscalating；Windows System32 绝对路径
  taskkill /T，POSIX 进程组杀回退单杀）。已知六处改调
  helper（providers 顺带条件 detached+windowsHide）；
  补缺口 seatbelt/hooks/knowledgeFetch（手动定时器整组杀）/
  lsp（close 升级杀）/computer（TERM 忽略不再悬死）/
  browserUse（先杀后清记录可重试）/windowsSandbox 降级
  路径/mcp stop 组升级杀。诚实边界：只杀同进程组，主动
  setsid 逃逸者不在内（bwrap pid ns 与 Windows Job Object
  除外）；detached 后 Ctrl+C 不直达，父进程硬死或 REPL
  SIGINT 退出时在跑的 hook/seatbelt/lsp 子组可能成孤儿
  （cli 层信号转发登记后续）；spawnSync 同步路径（runs
  验证命令、skills 内联 shell 等）事后无 pid 杀不了树，
  改 async 登记后续；桌面 Rust 单杀另批。

## grant 只读 MCP、信号转发、compact 入闸与验证命令 async（第 69 批）

68 批四项登记续修，工具总数仍 66。

- **grant 接入 /mcp 二期**（68 批登记关闭）：friendGrants
  新增 scope `mcp:read`（与 card:read 同口径，签发/吊销/
  CLI 帮助自动跟上）；/mcp 在 apiAuth 不认时再认
  `Authorization: Bearer <grant token>`（动态 import 不破
  懒加载图），须 scope 含 mcp:read、好友仍在账本且未拉黑，
  过期/吊销/无 scope/拉黑/假 token 一律 403「token 无效」
  不泄露原因并计入未鉴权速率闸。只读集取既有元数据
  `MCP_SERVER_TOOLS[].write=false`（search_memory/
  query_evidence/answer_question）：tools/list 过滤、
  tools/call 点名写工具直接 -32602 拒绝（不看 allow_writes、
  不进审查门，fail-closed），拒绝经既有 catch 记审计。
  限流借 device 档（120/分、并发 2，不高于设备、不新增
  env），callerKey/审计记 `grant:<peer>:<grantId>` 不记
  token 明文。诚实边界：只读集含长期记忆与运行证据检索，
  靠机主显式签发 mcp:read opt-in 把关，再收窄（如只给
  answer_question）已由第 77 批细 scope 拆分关闭；
  answer_question
  花机主 token，grant 无单独预算闸、靠 device 档限流兜底；
  grant 无独立限流 env。
- **cli 信号转发**（68 批登记关闭）：登记表+转发器放
  src/procTree.ts——registerTrackedProcessTree（pid 无效
  静默、同 pid 不叠条、exit/close/error 自动注销、升级杀
  进行中不注销防忽略 TERM 的孙进程漏杀）、
  killTrackedProcessTrees（快照全组 TERM、轮询组探活、
  宽限到点亲自 KILL 整组补 escalating 定时器被直接子进程
  退出取消的漏口、并发合流、永不抛错）、同步版兜底、
  installTrackedProcessTreeSignalForwarding（幂等引用计数，
  SIGINT/SIGTERM + 'exit' 同步兜底；另有 handler 时只杀组
  不抢退出，无其他 handler 时杀完按 130/143 退出不吞信号，
  宽限内二次信号同步 SIGKILL+立即强退）。cli main() 入口
  安装（快路径不装），REPL SIGINT 在 SessionEnd 竞速后、
  正常退出 finally、gateway 停机均 await 杀组；hooks/
  seatbelt/lsp 三处 spawn 后登记。诚实边界：其他 detached
  拉起处（sandbox bwrap/commandBackends/execDaemon/
  providers codex/knowledgeFetch/computer/tools shell/
  windowsSandbox 降级/eval live）未登记，信号退出仍可能
  成孤儿，下批批量补（每处 1 行）；直接子进程已退、孙进程
  重定向 stdio 仍在组内跑的登记已注销收不到；父进程
  SIGKILL 硬死与 setsid 逃逸救不了（既有边界）；Windows
  taskkill /T 与 SIGTERM 监听未在 Windows 实测；REPL
  SIGINT 总退出延迟最长约 SessionEnd 3 秒+杀组宽限 2 秒，
  组全空提前返回，二次 Ctrl+C 立即强退。
- **手动 compact 入闸 + workflow acquire 传 signal**
  （68 批登记关闭大部）：手动 compact 入口只有 CLI 两处
  （REPL /compact 与 --compact，gateway/Bot 无手动
  compact），此前直调 provider 不入闸；核清为闸外根路径
  （REPL 串行、上一轮闸格已释放；--compact 独立一次性），
  两处与 compactSessionFile 整段 withGateSlot("owner")，
  闸满有界排队、排队满 BusyError 收成「压缩失败」明示
  不静默不死等。autoCompact 是树内借格绝不入闸，守卫
  断言 agent.ts 无 withGateSlot 防误包。workflow 新增
  运行级 signal 穿线（WorkflowRunOptions/Request.signal，
  不传=旧行为）：llm 步与协调者两处 acquire 传 signal
  （排队取消摘除等待者抛 CancelError、落 failed 明示
  「已取消」、已取格 finally 释放不漏），delegate/skill
  步子 Agent 传 cancelSignal，五处 runner 构造透传。
  诚实边界：workflow 调用方（CLI workflow run、triggers、
  threads、templates）尚未传 signal，生产路径仍旧行为，
  取消能力待入口层接线；llm/协调者已取格后在途
  provider.chat 不带 signal 掐不断（只保证排队可中断）；
  手动 compact 不挂取消信号（与 plan 同口径）。
- **runs 验证命令改 async 杀树**（68 批登记挑一处）：
  spawnSync 全清单 18 文件逐处评估，挑 runs 验证命令
  （任意 shell、孙进程面最大、默认 300s、同步阻塞事件
  循环、runVerifyCommand 本就 async、改动只在本文件）。
  改 async spawn + treeSpawnOptions 进程组，新 helper
  runVerifyShell；超时/输出超限 killProcessTreeEscalating
  传裸 pid（防 shell 先退取消宽限放走忽略 TERM 的孙
  进程），杀后宽限+1s 未 close 断管道+整组 SIGKILL
  不无限等。旧语义逐项对齐：退出码、stdout/stderr 合并
  尾 4000、超时标 timeout（含孙进程占管道）、单流超
  16MB 杀树标未通过不标超时、启动失败文案、信号死亡
  exit_code null、stdin 立即 EOF、timeout≤0 不设超时。
  仍未修登记：skills 内联 execSync（渲染链全同步、改动
  面大）、optimizer defaultVerifyRunner（同步 runner
  接口、任意测试代码，建议下批优先）、checkScript、
  mediaIngest/voice/voiceCall/vision/videoCall 同步
  runner、eigenflux/providers/eval 探针、全部 git 类
  同步调用（短命、性价比最低）；Windows taskkill /T
  路径未在本机验。

## detached 登记、optimizer async、workflow signal 与 answer 预算（第 70 批）

69 批四项登记续修，工具总数仍 66。

- **detached 拉起处批量登记信号转发**（69 批登记关闭）：
  sandbox bwrap、commandBackends 本地客户端、execDaemon、
  providers Codex、knowledgeFetch Chrome、computer、tools
  shell 两处、windowsSandbox 降级路径、eval live worker/
  browser、runs verify、editorBridge 子 CLI、eval
  apiProvider、optimizer verify、MCP 客户端长驻服务器均在
  spawn 后登记；eval 入口与 worker 另装转发器（不经 cli
  main，worker 是组长、Chromium 另一组）。MCP 服务器被信号
  转发杀掉后下一次调用懒重启并重新协商，不让 manager 缓存
  永久失效。明确不登记：browserUse 拉起的浏览器、
  computerGuard Xvfb、openUrl 系统打开器（设计上活过父
  进程、跨命令停），editorCli 交互子 CLI（须留前台进程组
  直接收 Ctrl+C）。诚实边界：commandBackends 只杀本地
  docker/ssh 客户端，容器内与 ssh 远端进程不在内；setsid/
  setpgid 逃逸、直接子进程已退而孙进程重定向 stdio 后仍在
  组内、父进程 SIGKILL（bwrap die-with-parent 与 Windows
  Job Object 除外）、pid 复用竞态、Windows exit 同步兜底
  taskkill 异步不保证，均仍是边界；spawnSync 家族另行登记。
- **optimizer verify 改 async 杀树**（69 批建议优先，关闭）：
  VerifyRunner/defaultVerifyRunner/verifyProposal/
  handleOptimize 全链 async，validation→holdout 顺序与短路
  不变；spawn bun test 进程组、登记信号转发、stdin 立即
  EOF、stdout/stderr 分开捕获合并尾 4000、单流 16MB 超限
  ok:false 无超时前缀、超时前缀与旧语义一致、信号死亡/
  启动失败 ok:false 不透出启动文案、timeout≤0 不设超时。
  超时/超限传裸 pid 升级杀；直接子进程宽限内先退而忽略
  TERM 的孙进程仍在组内时，等宽限补 SIGKILL 后才返回
  （runs verify 同补此漏口），组已空立即收尾。同提议重入
  验证拒绝，防双跑双记奖励。诚实边界：库直调且宿主未装
  转发器时父进程被信号杀仍可能留组（cli 入口已装，不在
  runner 内私装全局转发器）；不同提议同目标与跨进程竞态
  仍是既有边界；skills 内联、checkScript、mediaIngest、
  voice/vision 等同步 runner、探针与 git 同步调用仍登记。
- **workflow 调用方传 signal**（69 批登记关闭）：新增
  installProcessCancelSignal（SIGINT/SIGTERM→CancelController，
  dispose 摘监听，firedSignal 供入口映射 130/143）。CLI
  workflow run/resume/trial/triggers run、templates
  trial/run、声明式 agent workflow、interrupt resume、
  checkpoint replay（非 dry-run）、events poll、calendar
  check 均在真执行段安装并传 signal；只读子命令不装，不抢
  askConfirm 的 Ctrl+C 语义。触发器/线程 cron/事件轮询
  透传同一信号：预取消不执行、不推进 lastFired/firedEvents/
  last_fired，循环每项前复查，取消不计连续失败也不清零；
  在途取消仍消费该分钟/事件（既有先标记后执行口径）。
  runner 补在途取消：llm 与协调者 provider.chat 带 signal
  （HTTP abort、CLI provider 组杀、fallback 不重试），tool
  步 ctx 带 cancelSignal，每步/for_each/协调者每轮前查
  aborted。守护进程 runDaemon 接守护级信号：睡眠可中断、
  每轮/每轮询器前查，pollers 闭包把同一信号传给 gmail/
  workflow triggers/thread crons/calendar；gateway webhook
  每事件新建 controller 登记，stop 时全 abort。诚实边界：
  定时任务 agent.run 本身不接信号，关停等当前任务落定；
  gateway stop 不 await 后台 promise，abort 后仍可能写
  最终账本；getProvider 构造段不可取消；gmail 轮询中途
  取消时未派发邮件可能已被记 seen（既有口径未改）。
- **answer_question 每日预算闸**（69 批登记关闭）：按次/
  本地自然日分档计数（每次 maxTurns=4，次×4 即模型调用
  上界；不按美元/token，美元闸依赖 opt-in 单价）。owner
  默认不限（NYRA_LIMIT_MCP_ANSWER_OWNER_PER_DAY opt-in，
  0=停用）；device 每台 100/日、grant 每好友 20/日（同
  好友多 grant 共用不叠加）、非 owner 全局 200/日，env
  分别为 NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY /
  _GRANT_PER_DAY / _GLOBAL_PER_DAY，0=停用该档。账本
  mcp-answer-budget.json 在 fileLock 内读-判-增-原子写
  0600、拒符号链接、只留最近 35 天；损坏时非 owner
  fail-closed 并备份 .corrupt-* 明示修复，owner 无上限
  不读账本不受影响。参数校验失败不计数；准入即计数，
  普通失败不退（模型可能已调用），唯一退款是
  AgentGateBusyError（peer 闸满、模型未调用）。超限回
  isError 文本（非 JSON-RPC 错误），全局拒绝不报已用数
  防泄漏他人活动量；审计记 budget_tier/scope/used/limit，
  不记问题原文。第二层：机主配 max_cost_usd 时 answer
  也守单次硬顶（runOne 透传 maxCostUsd+pricing），没配
  单价时严格模式可能暂停，与 CLI 同口径；分层上限未接
  （无 soul agent id，硬编码 default 会串账）。仍未修
  登记：add_memory/forget_session 审查模型调用与
  dispatch_task（审查+入队任务、队列无长度上限）同类
  花费面未入预算闸，grant 到不了这两类，待机主在加权
  计数与队列上限之间定；answer 用量不进 UsageLedger。

## MCP 写面预算、answer 用量账本、定时任务信号与 gmail seen（第 71 批）

- **MCP 写工具入预算闸**（70 批登记关闭）：add_memory /
  forget_session / dispatch_task 与 answer_question 共用
  同一账本 mcp-answer-budget.json、同一分档、同一额度
  池，换工具绕不开日上限。加权计数：1 单位=1 次
  answer 成本上界（≤4 次模型调用）；add_memory 与
  forget_session 权重 1（只花 1 次审查调用，保守高估兼
  作写频率闸），dispatch_task 权重 5（1 次审查+入队
  任务最长 20 轮）。权重 env
  NYRA_LIMIT_MCP_WRITE_{ADD_MEMORY,FORGET_SESSION,
  DISPATCH_TASK}_WEIGHT 可调，0=机主显式豁免。判定
  已用+权重>上限拒绝（装不下不计数，小权重仍可用），
  超限回 isError 不进审查。计数点在参数校验后、审查
  前；审查 BLOCK 已花 token 照常计数；参数校验失败与
  审查层未开启（不调模型）不计数；普通失败不退。
  dispatch_task 另有队列上限：queued 数默认上限 100
  （NYRA_LIMIT_MCP_DISPATCH_QUEUE_MAX，0=禁止 MCP
  派发），对所有分档生效（含 owner，容量闸非花费
  闸）；入队前预检满了不进审查不烧预算，复检与
  addTask 同一 fileLock 原子（复检拒绝时审查费已计
  不退）。grant 只读到不了写工具，写面实际受闸的是
  device；账本损坏 device 写 fail-closed，owner 不限
  不读账本。
- **answer 用量进 UsageLedger**（70 批登记关闭）：新
  src/mcpAnswerUsage.ts 从 run 的 usage_summary 取用量
  （token/calls 合并值含子任务；金额只加已计价部分，
  都没计价记 spent_usd=null 未计价，月合计 incomplete
  如实标下界），成功与失败两路都记，source=
  mcp-answer:<tier> 按预算闸同一分档；agent/row 归属
  不记（非 soul agent 花费，硬记串分层上限）。
  UsageLedger 新增可选 source 字段（只认标识[:分档]
  形状，非法按未标来源，旧行读法不变）。注入的
  answerRunner 带 usage 或抛错挂 answerUsage 也记，
  没带不记不编；预算拒绝不记；记账失败 auditWarn
  警告、回答不受影响。诚实边界：defaultAnswerRunner
  真 provider 集成未测（需模型凭证），接线为摘要→
  usage 与错误挂载两条薄路径，单测覆盖。
- **定时任务 agent.run 接信号**（70 批登记关闭）：工厂
  签名 (task, signal?)，runClaimedScheduleTasks /
  runDueTasks / runDaemon 新增 opts {signal,
  cancelGraceMs}，无信号调用方行为不变。Agent.run 取
  消收敛成文本不抛错，工厂层按 lastCancelledReason
  转抛 CancelError（预算触顶等非关停取消不转抛）。
  取消记 last_status=cancelled 不记 error（调度器本无
  连续失败计数；审阅队列只收 ok 天然跳过）；关停期间
  抛的其它错也记 cancelled，无信号真错误仍记 error，
  宽限内真跑完记 ok。last_run 是认领时落的防重复派
  发标记，不回滚不再推进（停在认领时刻，本周期不重
  派；回滚会重启重复派发），预取消的守护根本不认领。
  关停有界宽限默认 5000ms（可注入），宽限烧满记
  cancelled 注明未落定、不再等，迟到结果丢弃、迟到
  rejection 有人接；还没轮到的逐条记 cancelled 不调
  工厂。CLI 只在 run/daemon 分支装信号，list/add/
  remove 只读路径不装；网关每代 start 新建
  schedulerCancel（绝不复用已 abort 信号），
  stopScheduler 先停派发再 abort 掐在途，不 await
  tick。
- **gmail 轮询取消不记 seen**（70 批登记关闭）：两条
  线同病——整批邮件轮末统一记 seen，中途取消/限流/
  读失败的未派发邮件也被记 seen 静默丢。现 seen 只记
  已明确决定：派发/入队成功、无命中、duplicate、
  too-many-matches、非白名单、已入队过；取消未派发
  的、rate-limited、读信失败、派发抛错的当封不记，
  下轮重处理，已派发的靠投递记录/入队账本去重。
  pollMailInbox 新增 signal 选项，入队账本每封入队后
  立即落盘（派发记录先行于 seen），状态保存改锁内合
  并（seen 并集、lastPollAt 只进不退）；dispatchEvent
  投递记录 finally 落盘。整轮未跑完不推进 lastPollAt
  （下轮立刻重试、搜索窗口不前移）；预取消不打 API
  不推进标记返回 skipped=cancelled，取消落在 search
  期间连首轮基线也不落。诚实边界：永久失败的毒邮件
  会让守护每轮都搜一遍（与既有抛错路径同款，保不丢
  优先）；抛错仍向上抛旧语义，已决定进度 finally 落
  盘不丢。

## 同步子进程清扫、插件市场 pin 与 fetch IP pinning（第 72 批）

- **spawnSync 家族清扫**（69/71 批登记收尾大部）：生产 async
  链路全部改 async spawn + 进程组升级杀 + 信号登记——
  mediaIngest/voice/vision 的 ingest/transcribe/prepare 链、
  videoCall/voiceCall 同步版整段移除、foreignBranch/
  groupPlan/sideEffects 的 git 调用（runGroupPlan、
  recoverSideEffects、agent 委派与 peer branch merge/drop
  已接 async 版）。被同步契约钉住的保留同步版并注释登记、
  同时备好 async 变体：skills 内联命令（agent 同步建
  system prompt 链）、checkScript（heartbeat 同步链）、
  shadowSnapshots（tools 影子钩子同步类型，批准后执行前
  必须落完）、voice/vision/media 同步 API、groupPlan/
  sideEffects 同步导出。git 同步版补超时封顶（原无超时，
  现 10–120 秒按操作分档）；async 版单流存储封顶 1MiB
  截断续排空（旧 spawnSync 超限杀进程，调用方只取前
  数百字，口径变化已注释）。诚实边界：shadowSnapshots
  一次顺序 3–7 次 git、最坏约 90–210 秒阻塞事件循环，
  真改须先把 tools 钩子改可 await；agent/cli 自身的
  worktree git 同步调用与 eigenflux/providers/browserUse/
  eval 的版本探针未动、登记后续；Windows/macOS 真机未
  验证（taskkill /T 与 69/70 批同口径）。
- **插件/市场 commit pin + 内容哈希 pin**（66 批登记，
  不依赖机主决策部分）：新 src/pluginPin.ts 纯判定层。
  插件 git 来源解析即 pin 确切 commit（解析不出 fail-
  closed 拒绝，旧口径记 null 放行），账本落 pin/tree_hash/
  signature 预留；重装实际 commit 与 pin 不一致默认拒绝
  并明示，出路三条（预览确认绑定 expectedTreeHash/
  expectedCommit、updatePin、--force，expectedCommit
  不符时 force 也拒）。加载（pluginSkillDirs）与启用
  （setPluginStatus active）逐个复检哈希清单，篡改
  （含软链、未登记多出文件）不加载/拒绝启用并审计
  integrity_reject。市场条目可声明 commit/sha256，
  verifyMarketplaceEntry 核声明与实际源 commit/内容树
  哈希一致，声明了核实不了同样拒绝；没声明记实际值
  TOFU pin。prepare 绑定 contentHash/sourceCommit、
  execute 复核（关闭 53 批 prepare→execute 未冻结面）；
  同版本号内容/commit 漂移不再静默当最新版。事件
  marketplace_installed/updated 字段加 source_commit/
  content_hash（12 位短显）。诚实边界：真公钥签名信任根
  须机主决策（谁的钥匙/轮换/吊销），只预留字段且恒
  reserved-unverified、任何路径不据它放行；git 插件
  仍 clone 分支 HEAD，不能按 pin SHA 拉回旧版；市场源
  无 pull/refresh 命令；旧账本无 pin 靠下次安装补记；
  plugin install CLI 预览未展示 commit（接线建议登记，
  现流程靠 treeHash 绑定仍可用）。
- **fetchPublic IP pinning**（50 批登记 DNS 重绑定
  TOCTOU 关闭）：每跳解析一次→整组校验→node:http/https
  lookup 只回校验过的地址组钉 IP 连接，agent:false 直连，
  Host/SNI/证书校验主机名用原主机名，rejectUnauthorized
  恒 true，重定向逐跳重新解析+钉，解析失败 fail-closed
  （旧预检放行交给 fetch）。新 src/netPin.ts 传输层
  （gzip/deflate/br 自解压、URL 凭据转 Basic、剥
  proxy-authorization）。**代理环境 fail-closed**：代理
  env 在场且目标不在 NO_PROXY 时默认拦截报错（判定在
  DNS 解析前），机主设 NYRA_ALLOW_PROXY_UNPINNED=1 才经
  代理走全局 fetch（仍预检+逐跳复检，TOCTOU 保留），
  响应带 x-nyra-egress: proxy-unpinned 标记——有意的
  安全默认，代理环境下取公网 URL 需机主决定放行或配
  NO_PROXY。诚实边界：注入 fetchFn 的测试接缝不钉 IP
  （注入方自担）；assertPublicUrl 单独预检路径（tools
  两处审批前拦截）仍只有预检，实际取数经 fetchPublic；
  poppy.ts 自有 fetchPublicHttps 未钉、登记后续统一；
  res.url 为空、FormData boundary 须调用方自带
  Content-Type（现有调用方只有 string body）。

## 出口钉 IP 收尾、影子快照 async 与探针清扫（第 73 批）

- **poppy 出口钉 IP**（72 批登记关闭）：fetchPublicHttps
  与 fetchPublic 同口径——逐跳解析一次、整组校验
  （poppy 全球可路由且 net 内网/元数据硬线，顺带堵
  6to4 与 IPv4 兼容形）、netPin 钉 IP 连接、重定向逐跳
  重钉；保留 poppy 自有严格语义（仅 https/443/DNS 名/
  无凭证、128KiB 封顶、404 放行）。代理 fail-closed
  默认不改，报错与 fetchPublic 共用文案并写明两条出路
  （NYRA_ALLOW_PROXY_UNPINNED=1 经代理未钉、或主机加
  NO_PROXY 直连钉 IP）——代理环境取公网仍须机主决定。
  assertPublicUrl 三处调用方核清：http_post 实际连接走
  fetchPublic 已钉；browser_navigate/browser_tabs 与
  browserCli navigate/tabs new 浏览器自解析钉不了，
  browserCli 补元数据硬线预检（allowPrivate 放行私网），
  重绑定残余须浏览器层出口策略另批。
- **影子快照 async**（72 批登记关闭）：tools 钩子可
  await，7 处调用点落完快照才执行写操作，edit/patch
  变化守卫延伸到 await 后；snapshotAsync/restoreAsync
  走 async spawn+进程组升级杀+信号登记，按影子目录
  串行、async 在飞时同步调用拒绝；生产接线已迁移
  （agent 钩子 snapshotAsync、cli restore restoreAsync），
  同步版保留兼容。最坏约 90–210 秒同步阻塞消除。
- **worktree git 与版本探针 async**（72 批登记关闭）：
  agent delegateDetailed 9 处、cli 群组计划 2 处
  worktree git 改 async 杀树并补超时封顶，cli.ts 同步
  spawn 清零；eval live/apiProvider 探针改 async；
  eigenflux/providers codex/browserUse which 同步契约
  钉住保留（超时+maxBuffer 封顶）并备 async 变体，
  生产 async 链路已改走 async 版。保留同步探针超时
  只杀直接子进程，待调用方 async 化后退役。
- **plugin install 预览展示 commit**（72 批登记关闭）：
  预览摘要展示来源 commit 与 tree_hash 12 位短显及
  pin 五态，CLI 传 home 查 pin 状态，安装双绑定
  expectedTreeHash+expectedCommit，--force 不放行与
  确认不一致的内容。诚实边界：plugins/marketplace
  内 execFileSync git clone 同步调用未动（同步导出
  契约，另批）；cli 非 git 回退递归数文件仍同步 fs；
  poppy 钉 IP 成功路径无端到端集成测试（443+DNS 名+
  系统根证书限制，接线由注入验、传输层由 72 批覆盖）；
  Windows/macOS 真机未验证。

## clone async、execDaemon 沙箱与跨进程租约（第 74 批）

- **plugins/marketplace git clone async**（73 批登记关闭）：
  共用 `runGitAsync`（async spawn+进程组升级杀+信号登记、
  超时 TERM 整组宽限 1 秒 KILL、单流 1MiB 封顶截断续排空、
  env 白名单与 git 协议开关不变）；plugins/marketplace 新增
  async 变体（preview/install/addMarketSource/verify/
  botReady/execute install/update），文件内既有 async 链与
  cli/tools/templates/teamPack 生产调用方改走 async 版；
  marketplace claim 表防同源/同条目 async 在飞并发与同步
  混入，落账前重读源表。同步导出契约保留（creator 同步
  installStagedPlugin、listMarketEntries 内 computeBotReady
  等仍同步，登记）；跨进程账本竞态仍是既有边界。
- **cli 非 git 回退数文件 async**（73 批登记关闭）：
  `walkWorktreeFilesAsync` fs/promises 有界在飞（≤32）、
  占位槽保 DFS 序、迭代拍平；计数/错误语义与同步版对齐，
  唯一差异软链环祖先链命中跳过（旧版无限递归整单空交）。
  菱形软链指数展开与 bind mount 环无总上限（设上限会截断
  清单冒充完整），登记。**cli 静态图瘦身**：bot/mcp/
  configExplain/eigenflux 改动态 import，闭包 181 模块/
  4879KiB → 149/4073KiB，import RSS 中位约 -1.4MB（噪声
  大）；gateway 图仍静态载 bot/mcp，gateway 空闲 RSS 不
  受益，tools/agent 主体拆分仍登记后续。
- **execDaemon 沙箱化**（66 批登记关闭）：新
  `src/execDaemonSandbox.ts`，口径与 shell 工具一致——
  默认 auto（Linux bwrap/macOS Seatbelt/Windows 与无后端
  工具级降级+首次提示），显式后端不可用/平台不对/e2b
  构造期 fail-closed 不监听，显式 local 退出 OS 沙箱；
  allowedRoots/token/连接闸语义不变，沙箱分支在闸占名额
  后分流，daemon timer 权威超时整树 abort，close abort
  在跑命令，转发 1MiB/流封顶。jobobject 分支无工具级
  联网拦截（shell 的检查在 tools 私有、引之边界倒置，
  登记）；Seatbelt/Job Object 真机未验（本机只真跑
  bwrap 与 local），待 CI/真机。
- **workflow limit=1 互等 + 跨进程租约**（55/66 批登记
  关闭）：根格作用域 `runWithGateLease`（ALS 显式作用域、
  不猜父子，兄弟 acquire 照常排队），withGateSlot 与
  agent runLoop 整棵树在作用域内跑，workflow/delegate 步
  借根格不计数，上限=1 不再互等，借用前仍查取消。
  跨进程文件租约 `src/agentGateLease.ts` 默认关
  （`NYRA_LIMIT_AGENT_GATE_LEASE=1` 开）：每根树一租约
  文件、mtime 心跳、过期/死 pid 回收、损坏/软链
  fail-closed 按占格、IO 失败明示拒绝不退回进程内闸；
  判定规则与进程内闸相同。诚实边界：跨进程同步等待
  （父占租约、子进程跑 workflow 且上限=1）ALS 不跨进程，
  靠取消或租约等待超时兜底；持有进程堵超 TTL 租约被
  回收总顶可能短暂超一格；无跨进程排队公平。

## gateway 懒加载、jobobject 联网拦截与同步兼容收尾（第 75 批）

- **gateway 静态图再瘦身**（74 批登记关闭大部）：`mcp`/
  `scheduler`/`qrcode`/`accounts` 四条静态边改动态 import
  （模块级缓存加载器，载入失败不缓存、下次重试；类型改
  `import type`）。静态闭包 134 模块/3653KiB → 126/
  3410KiB（mcp/mcpPresets/mcpAnswerBudget/mcpAnswerUsage/
  scheduler/qrcode/accounts/oauth 真退出图；timeline/
  poppy/contract 原本就不在 gateway 图内，已核）。源文件
  直跑空闲 RSS 中位 47.86→46.54MB（同条件对照，噪声
  仍在）；编译产物 check-budgets 全过，gateway 空闲 RSS
  52096KB（上限 61440KB）。行为保持：同步签名保留、HTTP
  路由先预载，未预载直调降级同既有失败形，有任务表却
  未载入明示抛错不假成功；scheduler tick 无
  `schedule.json` 不载入 scheduler 图；/mcp 默认关闭时
  未鉴权探针不载 mcp 图，鉴权后动态载入并以
  `mcpServerConfig` 权威复核、漂移 fail-closed 404；
  accounts store 首用才建，无账号文件时未知 token 不
  触发载入仍 403。诚实边界：bot 仍经 team/voice←agent
  核心链静态在图，gateway 单边切不掉，须拆 agent 工具面
  另批；chiefGroup 因 sessionsView 同步契约保留静态；
  schedule.json/account-sessions.json/mcp_server.enabled
  三处口径内联已注释标明同步关系（mcp 有权威复核兜底）。
- **jobobject 联网拦截**（74 批登记关闭）：判定落
  `src/windowsSandbox.ts` 纯函数
  `checkJobObjectNetworkDenied`，口径与 shell 工具逐字
  一致（工具集、路径前缀/.exe/大小写、分段与嵌套 shell、
  回环豁免、certutil 仅 -urlcache、拒绝文案一字不差），
  parity 语料测试 33 条命令逐字比对两函数锁漂移；
  `runWindowsSandboxed` 在找 PowerShell/spawn 前预检，
  execDaemon jobobject 分支 try 外预检并透传 allowNet
  纵深再查，命中抛「命令未执行（未降级为裸奔）」不冒充
  执行失败。allowNet 未传不查（shell 上游已预检、放行
  路径不传该字段，误拦会伤放行）；新调用方有 allowNet
  概念必须如实传，注释写明。诚实边界：命令名黑名单非
  内核级拦截，改名/换工具/编码命令可绕过，Job Object
  本身仍不管文件与网络，OS 级隔离待 AppContainer；
  Windows 真机未验（本地纯函数全覆盖+非 win32 以「找
  不到 PowerShell」证越过拦截，CI Windows 验证真跑）；
  tools 那份判定暂保留、后续宜改引本模块删副本。
- **同步兼容路径收尾**（74 批登记关闭）：新增
  `installStagedPluginAsync`（creator，runCreator 与 CLI
  两处改走 async）、`listMarketEntriesAsync`（逐条串行
  await botReady、不并行拉起一堆 git；未做同步读缓存，
  评分会悄悄过期）与 `listMarketplacePublicAsync`
  （网关 GET 改走 async）；cli/tools/gateway 四处生产
  接线完成，生产 async 链路无同步 git 阻塞残留。12 个
  同步导出（addMarketSource/resolveMarketSourceCommit/
  verifyMarketplaceEntry/computeBotReadyForDir/
  executeMarketplaceInstall/Update、gitHeadCommit/
  previewPluginInstall/installPlugin、installStagedPlugin、
  listMarketEntries/listMarketplacePublic）全部登记
  `@deprecated 第75批` 兼容保留——同步契约调用方与既有
  测试仍在用，删除属破坏性变更；守卫测试锁定登记不丢失。
- **菱形软链总上限**（74 批登记关闭）：
  `walkWorktreeFilesAsync` 默认上限
  `WORKTREE_WALK_MAX_ENTRIES = 100_000`（预算单位目录
  访问+非 .git 条目，认领在发活前同步完成，已排队+在飞
  工作量恒被罩住）；超限 fail-closed 抛
  `WorktreeWalkLimitError` 整单失败、绝不交部分清单
  冒充完整，collect 返回 `walkLimitExceeded: true` 标记
  与普通读失败/真无改动可区分，runStep 摘要明示清单
  未收集。不做已访问真实路径去重（会静默改变清单口径，
  兄弟软链仍重复计、正常树计数与 DFS 序不变）。诚实
  边界：bind mount 环 realpath 查不出，靠总上限有界
  失败（至多走满 100_000 预算）；单个超大目录 readdir
  名字数组在认领前已分配，上限按条目数不按路径字节计。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch75 四文件
  25 项，无新墙钟上界断言（batch33 清单不变）。

## 判定去重、gateway 图评估、评审入闸与索引签名一档（第 76 批）

- **tools 判定副本删除**（75 批登记关闭）：删前脚本比对两份
  判定逐字相同（工具集常量+两辅助函数+函数体）；tools.ts
  改引 windowsSandbox 的 `checkJobObjectNetworkDenied` 并
  re-export 保既有 import 路径，windowsSandbox 为唯一实现
  且不回引 tools（无循环，未抽叶子文件）；shell jobobject
  分支 allowNet 预检调用点与拒绝文案逐字不变。守卫锁副本
  标志物全删、同函数引用（非包装层）、行为抽样。诚实
  边界不变：命令名黑名单非内核级、改名可绕，Windows
  真机未验待 CI；既有测试改直引后可去 re-export，登记。
- **gateway 图评估与两边拆分**（75 批登记推进）：静态闭包
  基底 126 模块/3410KiB；gateway 直连边单切模拟切
  team/groups/groupBotMode/mascots/agent/tools 任一移除
  均为 0（多父静态拉回），改动态纯 churn 不做。拆两条
  voice 侧独占边：`voice→bot/attachments` 只为纯函数
  formatBytes，抽零依赖叶子 `src/bot/formatBytes.ts`、
  attachments re-export 保旧路径；`voice→realtimeVoice`
  只在 async realtime 分支用，改分支内动态 import。
  闭包 126/3410KiB → 125/约 3395KiB。拆不了的同步契约
  点名登记在 gateway.ts import 处：hitl 的 send() 同步
  fail-closed 转人工检查无安全降级形；chiefGroup 的
  sessionsView() 同步归组+字段初始化+账本安全副作用
  （连带 mascots）；groups 构造器同步 GroupStore；team/
  voice 本体经 agent+writeGate/chiefGroup 多父拉入。
  残余最大块：team handover 专属链 bot/computer+binding+
  handoverContract+beads 约 88KiB 只为 team.ts 同步
  handover API 进闭包、运行时从不调用，拆须迁出 team.ts
  并改导入方，登记下批放宽范围专做（预计 -4 模块/-88KiB）。
- **66 批登记清扫续**：大件已基本关闭（钉版/pin/钉 IP/
  租约/RSS/指纹/限流/token/grant/预算/async 家族），
  本批挑 68 批登记、74 批借格落地后才安全的两件：
  ① multi_model provider 调用全局信号量——此前多棵树
  同时调研调用数=树数×5 无总顶，现进程内在途默认 ≤10
  （`NYRA_LIMIT_MULTI_MODEL_CALLS` 1–64）、FIFO 队列
  默认 ≤40（`NYRA_LIMIT_MULTI_MODEL_QUEUE` 0–500，
  0=不排队），排队计入共享截止、满/超时只记该模型
  失败，综合调用同占名额，新增 `multiModelCallStats()`；
  进程内口径与 agentGate 一致，文件租约不覆盖此层。
  ② reviewer/judge/smart/verifier 树外入口中央入
  agentGate——树内借根格（上限=1 不互等）、树外整段
  取格，分档 peer 写门=peer、MCP 写门按 callerClass、
  CLI check 与 gateway 会话审批=owner、其余默认
  background（绝不默认 owner）；闸满 fail-closed
  （BLOCK/deny/ESCALATE 交人工/not-verified）明示且
  不调模型。marketplace/bughunt/responsibilities 审查
  默认 background 为有意口径。
- **noPropertyAccessFromIndexSignature 一档**：实测全仓
  6264 处 TS4111/223 文件（登记的 6012 已涨）。本档
  timeline.ts 578 处机械改括号形态（诊断位置逐处改、
  归一化回点形态与原文件逐字相等证零语义改动），
  开选项 tsc 6264→5686、该文件清零；选项未写进仓库
  tsconfig（未全清不开），守卫锁形态防回潮+tsconfig
  未开。残余 5686 处/222 文件，下一档叶子候选 runs
  165、mcp 122、hubTransport/gmail 各 117、a2a/
  workflow 各 113、marketplace 107，同一机械改写可复用。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch76 四文件
  21 项，无新墙钟上界断言（batch33 清单不变）。

## handover 迁出、索引签名二档、grant 细 scope、walk 封顶与 windows pin 修复（第 77 批）

76 批登记续修 + 72 批 windows CI 败项修复，工具总数仍 66。

- **team handover 链迁出 team.ts**（76 批登记关闭）：
  交接符号逐字迁新模块 `src/teamHandover.ts`（394 行），
  team.ts 1151→约 790 行；不做 re-export（export-from
  静态边会把整链拉回 gateway 图），导入方改直引，
  `handleTeam` 的 handover 分支改动态 import 入口不变。
  gateway 静态闭包 125 模块/3397.4KiB → 119/3253.2KiB
  （−6/−144.2KiB，好于登记预估 −4/−88KiB；出图含
  bot/computer、bot/binding、handoverContract、beads，
  外加只经 handoverContract 进来的 checkers 与
  trustLadder）。同步契约卡点（hitl/chiefGroup/groups/
  team/voice）未动，team 本体仍在图内。
- **noPropertyAccessFromIndexSignature 二档**：runs 165、
  hubTransport 117、connectors/gmail 117、a2a 113、
  workflow 113、marketplace 107，共 732 处按 tsc TS4111
  诊断位置机械改括号形态（可选链 10 处），归一化回点
  形态逐字相等证零语义改动；开选项全仓 5686→4954，
  残余 4954 处/216 文件（mcp 122 处在内，本批归
  grant scope 改动未机械改）。选项仍未进仓库 tsconfig
  （未全清不开），守卫锁括号形态计数下限防回潮。
- **grant mcp:read scope 拆分**（69/76 批登记关闭）：
  细 scope `mcp:read:memory`（search_memory）、
  `mcp:read:evidence`（query_evidence）、
  `mcp:read:answer`（answer_question），映射表放
  friendGrants；旧 `mcp:read`=全部只读，已签发 grant
  不失效；新签发可给子集组合，签发侧拼错直接抛错，
  校验侧未知 scope 不贡献工具、工具集为空 /mcp 入口
  403 与无 scope 同口径；list 只列 scope 内工具，
  scope 外只读/写/未知工具统一 -32602 同一模板拒绝
  不泄露原因差异；预算/限流口径不变。映射表与
  MCP_SERVER_TOOLS 只读集靠测试守卫同步（将来加只读
  工具须两处同改，测试会拦）。
- **walk 单目录/路径字节封顶**（76 批登记关闭）：
  单目录条目默认上限 10_000（总上限 100_000 的 1/10，
  readdir 后、过滤 .git 与建占位槽前查原始条目数，
  检查顺序在总上限认领之前）；单条相对路径字节默认
  上限 4096（与 Linux PATH_MAX 同值，超限绝对路径
  本来就 ENAMETOOLONG，封顶只是提前带标记失败）；
  超限整单失败不跳过（跳过=交部分清单冒充完整），
  复用 WorktreeWalkLimitError 加 reason 三分
  （total-entries/directory-entries/path-bytes），
  collect 标记与 runStep 摘要按原因区分，总上限
  标记形态与 75 批不变；不走 env、注入小上限仅
  测试，非法上限开走前 fail-closed。残余：readdir
  名字数组仍由 fs 一次性分配（无条数参数），封顶
  罩住其后扇出罩不住那一次分配，流式 opendir 可
  根治但 batch74 测试钉住 readdirAsync 字面量，
  登记待决定是否改钉子；非法 UTF-8 文件名路径字节
  为近似值；Windows 扩展长路径下相对路径 >4096 的
  合法深树会带标记空交，属有意取舍。
- **72 批 windows CI 11 errors 修复**（优先追加项）：
  plugin-pin 5 条 + marketplace-b1b7 3 条共同根因是
  实现 bug——gitHeadCommit 用 `rev-parse
  --show-toplevel` 输出与 realpathSync(dir) 字符串
  相等判仓库根，Windows 上 git 输出正斜杠长名、
  dir 常是反斜杠 8.3 短名，拼写不归一恒判不等、
  commit 一律 null，连锁 pin 不拒绝/声明 commit
  只能报核实不了/git 来源被拒。改问 git 自报
  `--is-inside-work-tree --show-prefix`（根=prefix
  空、子目录非空、裸仓库 false），不再比路径拼写；
  parseGitRepoRootProbe CRLF 兼容、形状不对
  fail-closed；gitProcessEnv 补 Windows 家目录三
  变量（USERPROFILE/HOMEDRIVE/HOMEPATH，此前白名单
  只有 HOME），同步/async rev-parse 与 plugins/
  marketplace 全部 clone 统一用它，clone 临时目录
  回落 tmpdir() 不写死 /tmp。安全断言未放松：
  子目录/裸仓库/非 git 仍回 null，解析不出 commit
  仍拒绝。sync-async-tree L308 是测试口径：内联
  命令方言按平台写（cmd 不认 `;` 与 `>&2`），断言
  不变。本地 Linux 无法真跑 Windows，根因按 CI
  注解推理，须 windows CI 实证；若仍红看 git
  子进程 stderr（当前吞错回 null）。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch77 五文件，
  无新墙钟上界断言（batch33 清单不变）。

## 索引签名三档、grant 编译期绑定、walk 流式 opendir、按 pin 拉旧版与市场 refresh、MCP 解析冻结（第 78 批）

77 批登记续修，工具总数仍 66。

- **noPropertyAccessFromIndexSignature 三档**：mcp 122、
  editorBridge 93、phone 90、office 90（含可选链 1）、
  eval/benchmarks 86、acp 84、bot/types 79、teamPack 72，
  共 716 处按 tsc TS4111 诊断位置机械改括号形态，
  归一化回点形态逐字相等证零语义改动；基底实测
  4957 处/216 文件（77 批登记 4954，差 3 以实测为准），
  本档后 4241 处/208 文件，合并并行新代码后全仓
  4243 处。残余大头 tools 408、gateway 266、cli 185、
  agent 96。选项仍未进仓库 tsconfig（未全清不开），
  守卫锁括号形态计数下限防回潮。
- **grant 映射表编译期绑定**（77 批登记关闭大部）：
  新增零依赖叶模块 `src/mcpReadTools.ts`，
  `MCP_READ_TOOLS` 字面量元组派生 `McpReadTool`，
  细 scope 映射 `as const satisfies
  Record<McpReadTool, ...>` 穷尽绑定，另加 distinct
  类型断言查细 scope 重名；scope→工具、细 scope
  清单、旧 `mcp:read` 展开全部由映射派生，不再手写
  第二份；friendGrants 转出既有名字、GRANT_SCOPES
  的 MCP 段由派生拼出，顺序与 77 批逐项一致、
  已签发 scope 字符串不变。守卫含 tsc 变异实证
  （加工具漏登记/多写/删登记/重名/前缀写错 5 种
  全须 tsc 报错）。残余：mcp.ts 的 MCP_SERVER_TOOLS
  仍是 name: string 形态，在 mcp.ts 新增只读工具漏
  登记叶表 tsc 看不见，靠运行时逐项比对守卫
  fail-closed（没登记的工具 grant 调不到）；根治是
  mcp.ts 改引叶模块按 McpReadTool 标注，登记后续。
- **walk 流式 opendir**（77 批登记关闭）：
  walkWorktreeFilesAsync 的 readdirAsync 一次性名字
  数组改 opendirAsync 逐条读，只保留前 directoryLimit
  个名字、超限继续计数丢弃，保留数组恒被单目录
  上限（默认 10_000）罩住；整段流式读占一个信号量
  槽（在飞目录句柄 ≤32、流式期间不发 gated 活不
  自锁），句柄 finally 兜底关闭。语义逐项保住：
  DFS 序、三道上限触发与原因、单目录 visited 仍是
  实际条目数（数完才抛，不早停冒充 limit+1）、
  检查序、整单失败不交部分清单、只取 Dirent.name
  不用类型信息（stat 跟随软链口径不变）、.git 跳过
  含原始计数。batch74 守卫同步改钉 opendirAsync
  且禁 readdirAsync 回潮。残余：超限目录仍要数完
  条目才抛（时间 O(实际条目数)，与旧 readdir 同阶，
  换的是分配有界；早停省时间但 visited 会是假数，
  明确不取）；非法 UTF-8 路径字节近似、Windows
  长路径深树带标记空交不变。
- **插件按 pin SHA 拉回旧版**（72/77 批登记关闭）：
  纯判定 decidePinnedFetch 只认确切 commit SHA
  （40/64 位 hex），分支名/短 SHA/HEAD 拉取前拒绝，
  checkout 后 HEAD 不符拒绝。git 来源 clone 后先
  `fetch --depth 1 origin <SHA>`，服务端不许按 SHA
  拉回落 `fetch --unshallow`，再 checkout --detach
  并复验 HEAD，任一步失败抛错绝不静默停在 HEAD；
  本地 git 来源临时 --no-hardlinks clone 后 checkout，
  不动用户仓库工作树；非 git 本地目录拒绝。
  安装侧复核 resolved commit 等于 fetchCommit，
  与已有 pin 同 commit 时 tree_hash 须一致。
  fetchCommit 不豁免墓碑/换源/降级守卫，回滚更旧
  仍须 --force。CLI：`plugin install --pinned`
  （按来源匹配已装 pin，找不到/多记录不猜）/
  `--commit <确切 SHA>`，两者互斥，预览摘要明示
  按 pin 拉取。诚实边界：远程按 SHA fetch 成功路径
  无法离线构造，未在真 https 仓库跑过；本地 git
  路径与失败/篡改拒绝已实测；按 pin 重装同版本
  CLI 仍显示既有「已安装（升级）」文案未动。
- **市场源 refresh**（72/77 批登记关闭）：
  refreshMarketSourceAsync（同步兼容版带 @deprecated
  登记）与 `nyra market source refresh <源名>`。
  git 源重新 clone 到暂存目录，清单验过、commit
  解析得出才换入（换入失败恢复旧克隆）；拉取失败/
  清单无效拒绝，旧源与登记原样不动；登记地址被改
  成非 https/ssh、或登记路径不在
  marketplace-sources/<名> 口径内一律拒绝。
  本地源重读清单与 commit。MarketSource 新增
  refreshed_at 与 index_snapshot（登记时 best-effort
  存快照，读回清洗畸形快照）；refresh 与旧快照逐项
  核对（新增/移除/kind/版本/路径/声明 commit/声明
  哈希），再与已装条目 pin 核对漂移；漂移只明示，
  不改已装内容、不更新已装 pin，登记的源 commit/
  快照随显式 refresh 更新且旧→新明示。诚实边界：
  git 源 refresh 成功换入路径无法离线构造（登记只
  接受 https/ssh，不为测试放宽 file://），本地源与
  失败/篡改拒绝已实测；旧登记无 index_snapshot 时
  git 源回落读旧克隆清单、本地源明示无旧快照，
  refresh 后补上。
- **MCP 预置传递依赖解析冻结**（67 批登记推进）：
  10 个 stdio 预置全部加解析冻结标志——npx 预置
  `--before=2026-12-16`、uvx 预置
  `--exclude-newer=2026-12-16`（与 67 批顶层钉版
  同日核实，截止日常量 MCP_PRESET_RESOLUTION_CUTOFF
  单点维护），传递依赖只认截止日前发布的版本、
  解析到同一棵树，不再随日子漂移；http 预置无
  本地包不加。实证 --before 真约束 npx 解析
  （2020 截止报 notarget、2026-12-16 正常），真实
  预置 server-memory@2.2.3 带冻结标志正常回
  initialize。诚实边界：uvx --exclude-newer 本机
  无 uv 未实测，过旧 uv 不支持该标志时预置启动
  失败而非悄悄漂移（fail-closed 方向），待有 uv
  环境或 CI 验 fetch 预置；冻结日期挡不住 registry
  撤包/删版（解析直接失败、不会悄悄换版）；真
  lockfile（托管目录 npm ci/uv 锁文件+逐包完整性
  哈希）要改 mcp.ts 启动/安装流程，登记后续；
  升级预置须版本号与截止日一起改，守卫锁同一
  截止日与标志位置。
- **skills/checkScript 同步契约评估**（72 批登记
  推进）：async 变体已备齐（expandInlineCommandsAsync
  →renderSkillAsync/renderSkillsWithinBudgetAsync、
  runCheckScriptAsync），新守卫钉住 async 与同步版
  逐字/判定等价（成功/不受信任/计划模式/黑名单/
  失败/超时/启动失败/命令被改 fail-closed）；
  生产切换点不在本批清单未切，精确切换点已写进
  两处登记注释（agent.ts 三处+其同步调用方、
  heartbeat.ts 两处+runHeartbeat 同步调用方），
  切换时只换调用点、语义不变。浏览器层出口
  重绑定仍登记（须浏览器层出口策略）。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch78 五文件，
  batch74 walk 守卫口径随 opendir 同步，无新墙钟
  上界断言（batch33 清单不变）。

## 索引签名四档、mcp 只读集绑定根治、skills/checkScript 生产 async 切换、walk 超限早停（第 79 批）

78 批登记续修，工具总数仍 66。

- **noPropertyAccessFromIndexSignature 四档**：tools 408、
  gateway 266、cli 185、agent 96，共 955 处按 tsc
  TS4111 诊断位置机械改括号形态（含可选链 14 处），
  双侧归一化回点形态逐字相等证零语义改动；基底实测
  全仓 4243 处，四档后残余 3288 处。选项仍未进仓库
  tsconfig（未全清不开），守卫锁各文件括号形态计数
  下限与锚点点形态绝迹防回潮。
- **mcp.ts 只读集编译期绑定根治**（78 批登记关闭）：
  mcp.ts 改引零依赖叶 mcpReadTools，只读/写拆判别联合
  （只读 name: McpReadTool、write: false；写 name:
  string、write: true），定义表 as const satisfies
  穷尽校验，表后断言只读 name 元组与 MCP_READ_TOOLS
  逐项同序相等；导出 MCP_SERVER_TOOLS 类型不变，
  全表 JSON 哈希改前改后一致。变异实证 9 种改坏
  （新增只读漏登记/改名/删定义/重复/换序/只读翻写/
  写翻只读/删叶登记/叶改名）全 tsc 报错，3 种正当
  情形（原样/新增写工具/新增只读同步登记）全过。
  残余：分派层 NyraMcpServer.handle 仍硬编码 if-else、
  else 默认落 dispatch_task，CLI status 工具清单硬编码
  字符串；新增只读工具仍须手工加分派分支，登记后续。
  变异守卫按标记抽定义块，重构改标记守卫会红须同步
  （有意设计，防绑定被悄悄拆掉）。
- **skills/checkScript 生产 async 切换**（72/78 批登记
  关闭大部）：agent 主循环 buildSystemPrompt 拆头尾共用、
  新增 buildSystemPromptAsync 渲染走 async 版，runLoop
  改 await；路径触发 renderSkill 改 await 逐个顺序不变；
  heartbeat 拆 prepare/finish 共用、新增
  runHeartbeatAsync/runDueHeartbeatsAsync/
  handleHeartbeatAsync，cli 守护轮询与子命令分发已切
  Async 版，REPL /context 切 contextUsageAsync；
  段落顺序/预算/文案/判定/标记推进同一份构造，只换
  执行一步，超时/杀树/上限口径未动。同步版全部登记
  @deprecated 兼容保留。残余：gateway sessionView 同步
  取 contextUsage（渲染不开 execute、不阻塞）、
  tools/workflow 的 read_skill 同步渲染（默认不开
  execute）未切，登记后续。
- **walk 超限早停**（78 批登记关闭）：单目录封顶是
  三道上限里唯一时间无界的（超限仍数完才抛），改为
  流式读到 directoryLimit+1 即停读；
  WorktreeWalkLimitError 新增 visitedIsLowerBound，
  directory-entries 早停 visited=上限+1 且文案
  「实际至少 N 个」，total-entries/path-bytes visited
  仍确数不带标记；collect 标记与 runStep 摘要只带
  原因不变。DFS 序、三道上限触发与原因、整单失败
  不交部分清单、opendir 流式与保留数有界、恰等于
  上限放行逐项保住；batch77/78 walk 守卫口径同步
  下界。竞态登记：并发下目录超限可能比另一分支
  fs 错误先报，两者同为整单失败。非法 UTF-8 路径
  字节近似、Windows 长路径深树带标记空交不变。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch79 四文件
  15 项，batch77/78 walk 与 batch78 grant 守卫口径
  同步，无新墙钟上界断言（batch33 清单不变）。

## 索引签名五档、mcp 分派表驱动、gateway sessionView async（第 80 批）

79 批登记续修，工具总数仍 66。

- **noPropertyAccessFromIndexSignature 五档**：soul 66、
  videoCall 65、outputSchema 65、bot/computer 64、lsp 63、
  channels/bindings 63、middleware 62、automations 62、
  toolStrict 61、groupSession 61、eventTriggers 60、
  poppy 59，共 751 处按 tsc TS4111 诊断位置机械改括号
  形态（含可选链 12 处），双侧归一化回点形态逐字相等
  证零语义改动；基底实测全仓 3288 处，五档后残余
  2537 处。选项仍未进仓库 tsconfig（未全清不开），
  守卫锁各文件括号形态计数下限与锚点防回潮。
- **mcp 分派层表驱动**（79 批登记关闭）：handle
  tools/call 硬编码 if-else、else 默认落 dispatch_task
  改为 toolDispatchTable 表驱动，工具名联合
  McpServerToolName 从定义表字面量元组派生、
  Record 穷尽绑定（新增工具漏分派/删工具留分派/
  单边改名均 tsc 报错）；查表用 Object.hasOwn 防
  constructor/toString 原型链名冒充 handler，表里
  没有的名字按未知工具同一模板 -32602 明确拒绝，
  绝不默认落任何写工具。只读/写、grant scope 过滤、
  预算/限流/审查口径逐项不变。CLI status 工具清单
  硬编码字符串改 mcpServerStatusToolsText 从定义表/
  只读集派生，三形态文案逐字不变。残余：分派表每次
  调用现建（6 闭包、开销可忽略）；MCP_SERVER_TOOLS
  仍可变导出数组，运行时塞假定义靠分派表
  fail-closed 兜底，冻结数组影响既有消费方登记后续。
- **gateway sessionView async 切换**（79 批登记关闭）：
  生产调用方只有 gateway 两处（HTTP GET 本就 async、
  streamEvents 轮询只用事件切片），同步契约卡点
  hitl/chiefGroup/groups/team/voice 不经此处。新增
  sessionViewAsync（context 走 contextUsageAsync），
  HTTP 路由改 await；streamEvents 改走 sessionRunSlice
  事件切片单一事实源，不再每 200ms 同步渲染技能，
  SSE 输出逐字不变。同步 sessionView 登记
  @deprecated 保留（既有同步调用方与测试钉住签名），
  gateway 内生产同步调用清零。失败形态：async 版
  context 取数失败回 context:null（与无 live agent
  同形、不编造数字、其余字段照常），同步版保持旧
  口径抛出。返回字段与顺序单一构造、两版 deep-equal
  守卫实证。残余：同步 sessionView/contextUsage
  兼容层待调用方迁完退役；tools/workflow read_skill
  同步渲染（默认不开 execute）未切，登记后续。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch80 四文件
  13 项，无新墙钟上界断言（batch33 清单不变）。

## 索引签名六档、mcp 冻结、同步退役、walk UTF-8、租约覆盖（第 81 批）

80 批登记续修，工具总数仍 66。

- **noPropertyAccessFromIndexSignature 六档**：config 56、
  semanticFacts 51、aguiServer 51、connectors/shopify 50、
  bughunt 50、accounts 50、accountsDb 49、peerCard 47、
  agentDecl 47、interventions 46、commandBackends 46、
  livekitVoice 45、scim 42、onboarding 40、templates 39、
  jsonMode 39，十六文件共 748 处机械改括号形态（含可选链
  16 处），双侧归一化逐字相等证零语义；全仓 2537→1789。
  选项仍未进 tsconfig，守卫锁计数下限与锚点。
- **mcp 分派表缓存 + MCP_SERVER_TOOLS 深冻结**（80 批登记
  关闭）：分派表每实例构造一次缓存复用并冻结——handler
  只闭包捕获 this、请求级状态走参数，缓存的是表结构不是
  状态；不做模块级共享（不同实例 ctx 不同会串话）。
  MCP_SERVER_TOOLS 数组/条目/嵌套 inputSchema 深冻结，
  篡改抛错；生产消费方只读实证，batch80 测试的 push 模拟
  改断言抛错。残余：导出类型仍可变形态，改 readonly 须
  同步 batch79 钉子，登记后续。
- **同步 sessionView/contextUsage 删除 + read_skill async**
  （80 批登记关闭）：tools/workflow read_skill 切
  readSkillBodyAsync（默认不开 execute、文案不变）；
  同步 sessionView/contextUsage 生产调用已清零、无包导出、
  无动态引用，整段删除，测试迁 async 版，退役守卫 grep
  全 src 禁新同步调用。readSkillBody/buildSystemPrompt/
  renderSkill 同步版仍 @deprecated 保留。
- **walk 非法 UTF-8 / Windows 长路径**（77–79 批登记关闭）：
  opendir buffer 编码读原始名字字节，路径字节确数；
  非法 UTF-8 名 fatal 解码识别、reason invalid-utf8-name
  整单明示失败（旧口径替换字符 stat ENOENT 无标记空交），
  合法 U+FFFD 名不误伤；默认路径字节上限 win32 32767、
  其余 4096，注入值不分平台。残余：win32 未配对代理名、
  OS 实际拒长路径仍无标记空交。
- **同步 compat 退役子集**（75 批登记推进）：生产清零且
  async 双生齐备的 previewPluginInstall/installStagedPlugin/
  refreshMarketSource 三个同步导出删除、测试迁 async；
  其余 10 个同步链内部互调+测试钉住，退役须先拆同步链，
  继续 @deprecated 守卫锁定。
- **multi_model 文件租约覆盖**（76 批登记关闭）：抽共用
  makeFileLease，新增计数型 acquireCountingFileLease；
  multi_model 与 agentGate 共用开关/env、目录隔离子目录，
  进程内名额先占再占文件租约、等待计入共享截止、拿不到
  只记该模型失败不静默退回；默认关零变化。残余：跨进程
  无 FIFO 公平。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch81 七文件
  25 项，无新墙钟上界断言（batch33 清单不变）。

## 索引签名清零、mcp readonly、同步版全退役（第 82 批）

81 批登记续修，工具总数仍 66。

- **noPropertyAccessFromIndexSignature 七档清零**：残余
  1790 处 / 176 文件（基底 fc4e511 实测，登记 1789 差 1
  以实测为准）按 tsc 诊断位置机械改括号形态（含可选链
  45 处），双侧归一化逐字相等证零语义；开选项 tsc 0 错
  后选项写进 tsconfig，此后 tsc 本身即守卫（回潮编译红），
  batch76 守卫翻为 true。6264 处全程七档收完。
- **mcp 导出类型 readonly**（81 批登记关闭）：
  MCP_SERVER_TOOLS 改 readonly 数组、条目字段 readonly、
  inputSchema 顶层 Readonly、tools() 返回 readonly；
  消费方只读零适配，运行时值/全表哈希逐字不变，变异
  实证 8 种篡改全被 tsc 拦。残余：inputSchema 值 unknown
  嵌套层无结构可标，靠运行时深冻结兜底；客户端侧
  McpTool 未动。
- **同步渲染五件退役**（81 批登记关闭）：readSkillBody/
  buildSystemPrompt/renderSkillsWithinBudget/renderSkill/
  expandInlineCommands 生产清零整段删除，测试迁 async，
  退役守卫 grep 全 src 禁回潮；文案/顺序/预算逐字不变。
  heartbeat/checkScript 同步版仍 @deprecated 保留（只剩
  heartbeat 内部互调，cli 已切 async），登记后续。
- **其余 10 个同步 compat 退役**（75/81 批登记关闭）：
  marketplace 8 个 + plugins 2 个同步导出全删（生产调用
  只有内部同步链互调，拆链后删除），同步专属辅助连带
  清理，两文件 execFileSync 导入清零，测试迁 async；
  pin/哈希复核/拒绝口径在 async 版未动一字。batch75/81
  守卫登记表清空。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch82 四文件
  10 项，无新墙钟上界断言（batch33 清单不变）。

## 平台 CI 修复、嵌套 readonly、同步退役收尾（第 83 批）

- **windows pin-fetch 哈希不一致**（78/79/80 批 CI 实证）：
  根因 autocrlf——首装本地目录 LF 记账，pinned 临时 clone
  在 Windows 默认 core.autocrlf=true 检出 CRLF，同 commit
  哈希必变被误判换内容；仓库带 text 属性时 core.eol
  （Windows native=CRLF）是第二条转换路，只关 autocrlf
  不够。gitProcessEnv 单点注入 GIT_CONFIG_COUNT 环境配置
  （core.autocrlf=false + core.eol=lf，调用方不可覆盖），
  覆盖插件/市场全部 6 个写工作树站点；哈希口径不归一，
  内容真变仍拒绝。残余：旧版 windows 已记 CRLF tree_hash
  的账本 pinned 拉回仍被拒（fail-closed 有意，出路预览
  确认/--force 非 pinned 重装）；.gitattributes 显式
  eol=crlf 不覆盖（作者明示、各平台一致）；环境配置不
  持久化进市场 clone 的 .git/config，用户手动 checkout
  可能变 CRLF。本地无法真跑 Windows，须 CI 实证。
- **windows TLS SNI 测试超时**（80 批 CI）：测试时序问题
  非实现——旧测试直调 pinnedHttpRequest 无取消信号，收尾
  靠服务端 RST 冒泡，Windows/Bun 握手期 reset 不保证
  冒泡，挂满 30000ms。改等完整 TLS record 才断言
  （类型 0x16/握手 0x01/SNI 明文/钉 IP 字面量，断言
  加强）、主动 abort + destroy 双路收尾、每步有界竞速
  带诊断。生产路径恒传超时信号、servername/
  rejectUnauthorized 口径未动。Windows 冒泡行为本地
  无法实证，待 CI。
- **macOS walk-utf8 夹具 EILSEQ**（81 批 CI #1260）：夹具
  平台口径非实现 bug——macOS 原生 FS 拒非法 UTF-8
  文件名，真构造两例 darwin 跳过（win32 同理），新增
  全平台错误契约用例（reason/limit/visited/code/文案）
  在 mac 照验；实现整单明示失败口径零放松。mac 真机
  待 CI 实证。
- **inputSchema 嵌套 readonly**（82 批登记关闭）：结构
  类型 McpServerInputSchema/Property，嵌套字段/enum/
  required 全 readonly，只收定义表实际关键字、漏扩
  tsc 报错；运行时值/全表哈希逐字不变、深冻结仍在。
  TS 边界：readonly 索引签名赋可变 Record 加键编译
  放行，靠运行时冻结抛错兜底。客户端侧 McpTool 未动。
- **heartbeat/checkScript 同步版退役**（82 批登记关闭）：
  runCheckScript/runHeartbeat/runDueHeartbeats/
  handleHeartbeat 生产清零整段删除，async 为唯一入口，
  文案/退出码/判定口径逐字不变，测试迁 async，退役
  守卫 grep 禁回潮、两文件禁 spawnSync 执行。
- **浏览器层出口**（73 批登记推进）：自启浏览器启动参数
  加元数据专名解析硬线（metadata.google.internal/
  metadata.google/instance-data MAP ~NOTFOUND，重定向/
  子资源跳这些名字也解析不了）+ --no-pings；不做全域
  映射（误伤机主审批的私网/本地站）、不强制出口代理。
  残余：只覆盖自启浏览器；IP 字面量不走解析、重定向/
  子资源跳字面量仍在；私网/环回重绑定仍在，根治须
  浏览器层出口代理/网络策略另批。
- **hitl/chiefGroup/groups 同步契约复核**（76 批登记）：
  三边均无可安全拆的同步边（send 同步 fail-closed 门
  无安全降级形、sessionsView 同步副作用、GroupStore
  构造期同步且依赖本就在闭包内、拆边零收益），保持
  静态，登记注释 + 守卫钉现状；真拆须先改同步契约。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch83 五文件
  23 项 + walk 契约 1 项，无新墙钟上界断言
  （batch33 清单不变；SNI 单测超时分级 20s 为有界
  竞速口径）。

## 浏览器出口代理 opt-in、同步契约双轨、walk win32 明示、租约 FIFO（第 84 批）

- **浏览器出口代理**（83 批登记推进）：全量默认强制
  评估为不可安全落地——自启浏览器 detached 跨进程
  存活、进程内代理随启动进程退出而死，默认强制会
  让 CLI 启动的浏览器命令退出后全网瘫痪；机主审批
  放行的私网/本地站会被全量公网策略误伤，代理层
  分不清审批过的顶层导航与子资源跳私网；用户自开
  浏览器无法 retrofit 启动参数。落地 opt-in 子集：
  NYRA_BROWSER_EGRESS_PROXY=1 时新模块
  src/browserEgressProxy.ts 本机回环代理逐请求校验
  （CONNECT 含 IPv6 权威形/绝对 URI HTTP/ws upgrade
  三路，与 fetchPublic 同口径：元数据/链路本地硬线
  永不放行、私网/环回默认拒、主机名解析全地址逐个
  验混合公私整拒、只连校验过的 IP、解析失败
  fail-closed；HTTP 转发保留 Cookie 等机主浏览器头，
  与沙箱剥头口径不同）；启动参数加 --proxy-server、
  --proxy-bypass-list=<-loopback>（堵 Chromium 环回
  绕过）、--disable-quic、WebRTC 禁非代理 UDP，83 批
  MAP 与 --no-pings 保留纵深；代理起不来不启动
  浏览器，端口记启动记录、重连自愈重启/被占
  fail-closed、已跑浏览器未挂代理拒绝连接明说，
  stop 关代理。默认关时启动参数逐字不变；私网放行
  只认 NYRA_ALLOW_PRIVATE_URLS=1、元数据仍不放；
  上游代理 env 链式 CONNECT 写已校验 IP 字面量、
  socks/https 形态 502 fail-closed，
  NYRA_ALLOW_PROXY_UNPINNED 默认未改。残余：默认关
  时与 83 批相同；开启后代理无鉴权（本机进程探到
  随机端口可借道出公网）、扩展可覆盖启动参数、
  CONNECT 隧道内不检内容、代理中途死掉窗口请求
  失败（fail-closed 不绕过）、QUIC/WebRTC 通话类
  站点可能不可用。另批项：代理守护进程形态、审批
  精确 host:port 动态放行名单（须 tools 审批链配合）、
  上游 https/socks 链式转发。
- **hitl/chiefGroup/groups 同步契约双轨**（83 批登记
  推进）：同步面原样保留，新增 async 等价面——hitl
  readHitlLedgerAsync/isBotMutedAsync/
  activeHandoffForSessionAsync/hitlGateForSessionAsync
  （单读判定消除两次读账本撕裂；损坏先备份再
  fail-closed 静默口径逐条对齐）、chiefGroup
  listChiefRunsAsync/getChiefRunAsync（符号链接抛错、
  损坏备份回空账本口径不变）、groups
  GroupStore.openAsync（构造器零 IO、严格等价）、
  gateway sendAsync（同步占位后才 await 静默门，
  并发不双发，门抛错 fail-closed 按静默绝不放行）、
  sessionsViewAsync/groupViewAsync、Gateway.createAsync
  预载口。生产 HTTP 路径已切 async（发消息、会话
  列表、dispatchTeam、executePlan、chief/plans/group
  查询），同步 send/sessionsView 只剩公开兼容面。
  gateway 静态闭包 120→120 不回潮，拆静态边只剩
  换动态预载的机械步。残余：cli 仍同步 new Gateway、
  createAsync 未接线；groups 公开可赋值字段与路由内
  同步 create/get/listRooms、readRoom 明文 Key 迁移
  写回 async 化须整链迁移；groupEvents 字段初始化
  仍同步拉 chiefGroup，chief 候选/提议/创建仍同步；
  同步公开面真拆前须确认无外部同步调用方。
- **walk win32 明示失败**（81/83 批登记关闭大部）：
  新增 reason unpaired-surrogate-name（字符串形态
  未配对代理码元、buffer 形态 CESU-8/WTF-8 编码
  win32 改判本 reason 不再误报 invalid-utf8；合法
  配对代理/合法 U+FFFD/U+D7FF 不误伤，非 win32
  口径不变）与 os-path-too-long（realpath/opendir/
  stat 抛 ENAMETOOLONG 映射带标记整单失败，记
  osErrorCode 与被拒路径字节）；collect/runStep
  摘要两新 reason 单独明示。DFS 序、三道上限、
  检查序、整单失败口径未动。残余：运行时已把
  未配对代理替换成 U+FFFD 字节时与合法名不可
  区分、不猜；OS 长路径只认 ENAMETOOLONG 确定码，
  ENOENT/EINVAL 同码不映射仍普通读失败；本地无
  Windows，win32 形态靠纯函数注入模拟、真机待 CI。
- **multi_model 跨进程 FIFO**（81/83 批登记关闭）：
  计数租约加排队票据——序号在短锁内按现存最大+1
  发号不靠各进程时钟，判定与建租约同锁，空位只有
  排位 rank<free 的票据能占（后到者见空位也排队、
  cap 并行队首 free 名放行不串行化）；票据心跳刷
  mtime、死 pid/过期回收、被回收者重领排队尾、
  截止/IO 出错撤票无幽灵队首，票据上限 1024
  fail-closed。等待计入共享截止、拿不到只记该模型
  失败、IO 失败 fail-closed 口径不变；开关默认关
  零变化（不 import 租约模块、目录不建，测试实证）。
  agent 闸租约未跟进 FIFO（类别准入与票据序相互
  作用另行评估）。残余：队首轮询间隔内空位闲置
  最长约一个 pollMs；各进程 cap 配置不一致时公平
  只在同配置下成立；混跑旧版本不领票仍可抢空位；
  事件循环反复堵过票据 TTL 者多次重排队尾，但
  每次等待被共享截止封顶不无界饥饿。
- 代理 fail-closed 默认不改、仍待机主决定。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch84 四文件
  44 项（浏览器出口 17、同步契约 10、walk win32 9、
  租约 FIFO 8），无新墙钟上界断言（batch33 清单
  不变）。

## 同步面生产切换、agent 闸租约 FIFO、浏览器上游链式（第 85 批）

- **同步面生产切换**（84 批登记推进）：cli handleUi
  改 await Gateway.createAsync 预载；gateway groups
  路由全切 async（listRoomsAsync/getAsync/createAsync、
  messages/plans/events/view 前置校验 getAsync、
  groupViewAsync 组装），chief 路由切
  chiefCandidatesAsync/proposeChiefGroupAsync/
  createChiefGroupAsync；groups 新增 async 整链
  readRoomAsync/readRoomRawAsync/writeRoomAsync/
  createAsync/getAsync/listRoomsAsync（解析/迁移/合并
  与同步共用，错误文案、符号链接拒绝、明文 Key
  迁移写回、写回失败不影响读取、房间封顶口径逐字
  一致），生产 async 调用方内部切 async 读/写；
  chiefGroup async 三件（建群走 groups.createAsync、
  账本 loadStoreAsync/saveStoreAsync、校验共用
  prepareChiefGroup），runChiefGroup 账本读写切 async；
  GroupEvent/GroupEventHub 迁零 import 叶子
  src/groupEvents.ts，gateway 字段初始化不再同步拉
  chiefGroup，静态闭包不回潮，旧导入路径再导出不变。
  残余：chief 候选仍同步读 team/soul（无 async 面）；
  群 Key 加解密仍同步 vault/localKeys（PBKDF2/小文件，
  vault 无 async 面）；同步公开兼容面保留（send/
  sessionsView、groups 同步 create/get/listRooms、
  chief 同步三件、构造器同步 new GroupStore、groups
  公开可赋值字段），静态 import 因此不翻动态，真拆
  前须确认无外部同步调用方。
- **agent 闸租约 FIFO + 队首闲置优化**（84 批登记
  关闭）：抽共用 FileLeaseTicket 与 scanAndPruneTickets，
  计数租约原格式与报错文案逐字保留；agent 闸
  owner/background 在 dir/queue 领票（与 multi-model
  目录隔离），类别写进票据文件名，判定与建租约同锁，
  锁内按票序模拟前方类别准入（总顶+机主保留格+
  peer 子顶）：前方能用的空位先留前方、cap 并行
  放行，类别受限队首模拟跳过不堵死能用该格的
  后到者，保留格语义不被 FIFO 破坏；peer 不领票
  不轮询但判定先模拟在队票据不抢位。死 pid/过期
  回收、被回收重排队尾、取消/超时/IO 撤票无幽灵、
  票据上限 1024 与 queue 不可用 fail-closed，
  与 multi_model 同口径；跨进程 FIFO 下 owner 不越
  background 的票（保留格只保空位不保插队）。
  闲置优化共用：LeaseWakeWatcher watch 租约/queue
  目录 rename 事件即唤醒重试（心跳/锁目录/自己文件
  忽略，watch 失败静默回落），自适应轮询有效队首
  短轮询 pollMs/10 钳 10–50ms、其余 pollMs 不变
  永不超过 pollMs，唤醒只触发重试判定仍在短锁内；
  等待睡眠封顶到截止剩余。默认关零变化（开关仍
  NYRA_LIMIT_AGENT_GATE_LEASE=1，不 import 租约模块、
  不建目录含 queue，测试实证）。残余：各进程
  total/cap/TTL/pollMs 配置不一致时公平与上限只在
  同配置下成立，pollMs 差太大的票据可能被对方按
  过期回收重排队尾；混跑旧版本不领票仍可抢空位
  （上限仍由租约计数守住）；watch 个别平台可能
  不发/漏发事件靠短轮询/pollMs 兜底，远处等待者
  最长等一个 pollMs；占格同锁撤票删除失败靠 TTL
  回收，与计数租约原口径一致。
- **浏览器上游 https/socks5 链式 + 鉴权核心**
  （84 批登记推进）：上游形态扩到 http/https/
  socks5/socks5h，其余 socks4 等仍 502 fail-closed
  不静默直连；socks5 RFC1928 CONNECT 只写已校验
  IP 字面量（ATYP=1/4，域名永不编码、上游无二次
  解析），带凭据只提供 RFC1929 方法不给降级无
  鉴权，REP≠0/方法不符/鉴权失败销毁不回落直连；
  https 先 TLS 到上游（证书按上游主机名/IP SAN
  校验、rejectUnauthorized 不关、ALPN http/1.1）
  再隧道内 CONNECT 已校验 IP。上游凭据只进握手
  字节、错误不回显，形态不合规拨号前 502，上游
  指向元数据专名/字面量 403 不拨号；链式逐已校验
  地址重试，握手缓冲读同包数据不丢。鉴权核心
  落地不接线：代理可选 authToken（32 字节随机），
  设了三路先验 Proxy-Authorization（哈希常量时间
  比对）无/错 407 不拨号，未设与 84 批逐字一致；
  自启浏览器不接线——Chromium 不用 --proxy-server
  内嵌凭据、407 只弹 headed 登录框 headless 直接
  失败、MV3 扩展代答撞品牌 Chrome 忽略
  --load-extension，唯一注入面 CDP
  Fetch.handleAuthRequests 须改 cdpBrowser/tools
  且 CDP 断开鉴权即停，另批，守卫断言 browserUse
  不含 authToken 不假装鉴权。守护进程形态不落地：
  编译二进制入口 entry.ts→cli.ts 须加代理子命令
  分发，spawn 独立 .ts 在二进制里不存在，配套
  记录文件/stop 防 pid 复用/孤儿回收半套落地更
  危险，待入口子命令批次。默认关不变、私网/
  元数据硬线不变。残余：opt-in 开启后本机借道
  仍在（随机端口只绑回环，token 等 CDP 批次）；
  https 上游真证书成功路径靠 tlsDial 接缝注入
  验证、真 TLS 只验明文应答 fail-closed，无自签
  CA 成功用例（不给生产开 rejectUnauthorized
  后门）；上游主机名系统解析（机主配置出口同
  84 批口径），目标 IP 钉住不丢。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改。不新增模型工具，工具总数
  仍 66。测试：新增 test-batch85 三文件 35 项
  （同步契约 7、租约 FIFO 17、浏览器出口 11），
  batch84 浏览器守卫一处口径随 socks5 落地更新
  （socks4 仍 502），无新墙钟上界断言（batch33
  清单不变）。

## chief/vault async、浏览器代理守护进程与鉴权评估、同步兼容盘点（第 86 批）

- **chief 候选与群 Key 全链 async**（85 批登记关闭）：
  team/soul 补 async 读面（损坏先备份再抛、文案逐字
  一致），chiefCandidatesAsync 不再回落同步版，
  createChiefGroupAsync 与同步版共用校验/组装；
  vault 补全 async 面（PBKDF2 线程池、写临界区与
  同步版同一把目录锁跨进程互斥、限流 fail-closed
  口径不变），groups 群 Key 整链 async 且生产切换
  （createAsync/readRoomAsync 迁移/add-remove-replace
  ApiKeys/defaultBotRunner），gateway 团队路由切
  async。同步面登记 @deprecated 保留。残余：同步
  公开面真拆待确认无外部同步调用方；groupSession
  providerForBot、cli/connectors/bot/writeGate 等
  同步调用方仍在；vault 同进程同步面抢锁时 async
  面有界等锁超时推进不死锁。
- **浏览器代理守护进程入口子命令**（85 批登记关闭
  大部）：隐藏子命令 browser-egress-proxy
  serve/start/stop/status，entry 快路径前分发不拉
  cli 本体；ensure detached spawn 自身（编译二进制
  execPath 自身）、记录文件 0600 原子写、stop 首选
  控制通道凭 token 自关绝不按 pid 裸杀（Linux 核
  cmdline 兜底，mac/Windows 核不了拒绝动手
  fail-closed）、被占/探针不通 fail-closed 不覆盖
  记录、孤儿 15 分钟宽限自退、cli browser stop
  顺带关。默认关逐字不变。残余：browserUse 自启/
  重连尚未切 ensure 守护进程（仍进程内代理+自愈，
  接口已备另批接线）；跨进程同时 ensure 输家靠
  token 不符自退、未加文件锁。
- **CDP 鉴权代答评估不接线**（85 批登记推进）：
  真机 Chromium 实测——自家挑战可精确区分、代答
  后源站收不到 Proxy-Authorization、源站 401 不
  代答；但 Fetch handleAuth 须暂停每一个请求
  （patterns 空被拒）、浏览器内部请求不挂 target
  覆盖不全、detached 浏览器与 token 归属跨进程
  对不上（token 落盘须机主拍板）、CDP 口本身无
  鉴权使收益窄。故不接线，落地 realm 常量单一
  来源+纯分类器供未来复用，守卫断言不假装鉴权。
  残余：opt-in 代理本机借道仍在；接线前置为
  browserUse 切守护进程 + cdpBrowser 事件泵 +
  token 落盘拍板。
- **同步公开兼容面盘点**（85 批登记推进）：全仓
  @deprecated 只许在登记文件；gateway send/
  sessionsView、groups create/get/listRooms、chief
  同步三件、new GroupStore/new Gateway 等保留
  理由逐项盘点（package.json private 无 exports，
  但真拆仍须机主确认无外部同步调用方）；非禁区
  async 上下文生产同步调用已迁（groupChat/
  groupSession/teamPack/onboarding/doctor/agent
  团队门），守卫钉死残留清单防回潮。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改。不新增模型工具，工具总数
  仍 66。测试：新增 test-batch86 四文件 40 项
  （chief-vault 15、daemon 15、auth 4、盘点 6），
  无新墙钟上界断言（batch33 清单不变）。

## circles/电脑账本调用方 async、同步残余收口、resolveBotComputer async 链（第 89 批）

- **circles/电脑账本生产调用方切 async + 依赖面
  async**（88 批登记关闭）：依赖面补 Async 双生
  （resourceLimits 账本轮转/追加、peerCard
  loadFriendBook、peer appendPeerAudit、admission
  两件、keystore 五件、RunStore 五件，共用解码/
  判定核心、文案与 fail-closed 逐字一致）；双生内
  改调 async 依赖，同文件 CLI handler 全切；
  生产 async 调用方全切（channels 入站预过滤批内
  串行判定保顺序、bot 活动/唤醒/扫荡、agui/
  hitlCli/sessionSearch 准入、groupSession 预载、
  session delegate、botScreen/botTakeover 整链、
  teamHandover async 四件不再回读电脑账本）。
  残余守卫钉死：同步定义内部互调、BotRunner
  构造器、handleBotStatus 同步显示两处、
  sweepSleepDue 同步兼容面、botScreen 时间线与
  接管账本/kanban 同步小段。
- **gateway/channels/team 同步残余收口**（88 批
  登记推进）：describeTelegramToken 补 async 双生
  （连接器来源只报已配置、绝不交换 surrogate，
  文案逐字一致），async 调用方两处切走，同步版
  只剩 handleBotStatus 一处登记；team 补
  saveTeamStoreAsync（tmp 0600+rename 原子写），
  四个 async 双生落盘切走，同步导出 9 个标
  @deprecated。真同步契约保留并守卫钉死：
  sessionsView 内 listChiefRuns 1 处、
  buildChannelAdapter 四渠道同步解析各 1 处
  （生产零调用，删除须确认无外部同步调用方）；
  appendTeamAudit 与 checkAutoAllowed 无 async
  原语、同步小段共用不造假包装；teamHandover
  共用核同步小段待账本/契约层 async 原语。
- **resolveBotComputer async 链**（88 批登记
  关闭）：async 双生 87 批已备，本批把链内同步
  账本读全切 async（computerForAgentAsync/
  getComputerAsync/wakeComputerAsync），共用
  bindingFor 组装核心，校验顺序与降级/抛错口径
  逐字不变；同步两件标 @deprecated。残余：
  BotRunner 构造器同步三件（构造器不能 await、
  团队校验须同步 fail-closed，改工厂方法另批）、
  teamHandover 同步四件内部互调八处。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改；token 落盘未做。不新增
  模型工具，工具总数仍 66。测试：新增
  test-batch89 三文件 24 项（circles-computer-
  callers 12、sync-residuals 7、resolve-bot-
  computer 5），batch86 盘点登记 binding、
  batch88 守卫口径随 describeTelegramToken
  迁移更新，无新墙钟上界断言（batch33 清单
  不变）。

## 同步调用方切换、circles/电脑账本 async、守护进程竞态、vault 别名键（第 88 批）

- **同步调用方切 async 三期**（87 批登记推进）：
  tools/gateway/mailInbox/tasks/channels/team/agent/
  teamHandover 在 async 上下文全切已备 async 面
  （writeGate 三件、connectors 三家、团队审批门、
  channels 四渠道 resolve*Async 不再回落同步版）；
  team/teamHandover 原无双生的补齐 async 双生
  （共用核、校验顺序/文案逐字一致，team 落盘仍
  同步原子写、账本无锁与 groups createAsync 同款
  登记）。agent Soul 段经 loadSoulAsync 预载传入
  同步 head 拼装（顺序/保护级/损坏不拦不变），
  batch55 重入守卫等待改宏任务轮询（首轮真
  async IO，断言不变）。残余守卫钉死：gateway
  同步 sessionsView 内 listChiefRuns、channels
  同步 buildChannelAdapter 内四渠道解析与
  describeTelegramToken 同步显示、team/
  teamHandover 同步定义内部互调（resolveBotComputer
  同步面仍在）。
- **circles/电脑账本 async 面**（87 批登记关闭）：
  38 个 Async 双生（circles 15、电脑账本 23），
  共用解码/校验/判定核心，文案、损坏备份、
  fail-closed 口径逐字一致，同步版标
  @deprecated。两账本此前无锁（多进程
  last-writer-wins），本批同步与 async 写临界区
  共用同一把目录锁（.circles-ledger.lock /
  .bot-computer-ledger.lock，owner/stale/10 秒
  超时同 fileLock，async 轮询不阻塞事件循环）；
  行为变化：拿不到锁超时抛 FileLockError
  fail-closed。读侧不加锁（rename 原子写），
  活动账本 append-only 不进锁，审计/事件在
  释放锁后按原顺序执行。残余：生产调用方
  （tools/gateway/channels/bot/teamHandover 等
  及同文件 CLI handler）仍走同步面待切；依赖面
  loadFriendBook/appendPeerAudit/keystore/RunStore
  等无 async 版，双生内仍同步小段调用。
- **守护进程 stop/ensure 竞态收口**（87 批登记
  关闭）：stop 与 ensure 共用同一把跨进程锁
  线性化（ensure 中 stop 等建完再关新建的、
  stop 中 ensure 等关完再新建，等锁超时
  fail-closed 不裸停不碰记录，无记录无锁零写入
  快路径默认关逐字不变）；记录锁关闭 serve
  毫秒窗口（复检+写记录锁内一气呵成，双开
  输家在发布点看见赢家活记录确定性自退不
  覆盖，清记录锁内 token 核对+删除，锁序恒
  ensure 锁→记录锁无死锁）；ensure 输家端口
  不一致先收自己 spawn 的子进程再抛。残余
  均 fail-closed/可重试：stop 快路径与 ensure
  拿锁先后即线性化顺序；自定义大 timeout 时
  并发 stop 等锁超时抛错重试；记录锁持有者
  崩溃且 pid 复用时 serve 等 10 秒 fail-closed
  退出、stale_at 后回收。
- **vault 别名路径门闸键归一**（87 批登记关闭）：
  canonicalVaultLockDir 逐段展开符号链接
  （相对/绝对目标、.. 按已规范化前缀弹栈），
  不存在的尾段词法拼在已规范化父目录之后
  （悬空链接建目录前后同键不漂移），收尾
  realpathSync.native 折叠系统层别名，
  win32/darwin 键小写折叠；归一失败（链接
  成环/超 40 层/非 ENOENT 错误）fail-closed
  抛 FileLockError 不退回未归一键。同步面
  遗留锁文案区分同进程/另一进程（pid 判不
  定时保留原「另一进程占用」）。残余：bind
  mount 等非路径层别名、Windows 盘符相对
  链接目标不在归一范围（退回目录锁有界
  等待不死锁）；大小写敏感卷上仅大小写不同
  的两目录共用门闸（保守串行化）；绕过模块
  直用 fileLock 不在登记、async 重入靠有界
  超时。
- 代理 fail-closed 默认不改、仍待机主决定；
  浏览器出口代理默认关不改；token 落盘未做。
  Windows/macOS 真机未验证（83 批 windows
  pin/SNI、mac walk 修复仍待 CI 实证，82 批
  推送批准未到、83–88 批本地排队）。



- **browserUse 切守护进程 ensure + 跨进程文件锁**
  （86 批登记关闭）：opt-in 开启时自启先
  ensureBrowserEgressDaemon 再拼 --proxy-server，
  起不来 fail-closed 浏览器不启动；重连按记录端口
  ensure 自愈（活复用/死原端口重起/被占
  fail-closed），不再认无守护进程记录的旧进程内
  代理（升级前挂旧代理的浏览器须 stop 后重启）。
  ensure 整段进跨进程目录锁（mkdir 原子、owner
  pid/token、async 轮询不阻塞、stale/死 pid 回收、
  rename 抢占校验 token）：并发只有一个 spawn，
  输家等锁后复用赢家；等锁超时 fail-closed 不
  spawn 不碰记录。serve 写记录前复检已有活记录
  则自退不覆盖。默认关且记录没挂代理：不
  ensure、不 spawn、不写记录/锁，启动参数逐字
  不变。只关本进程新建的守护进程，复用的留
  cli browser stop/孤儿回收。残余：stop 与
  ensure 并发未加锁靠 token/孤儿兜底；手动双开
  serve 复检-写记录毫秒窗口靠孤儿自退；ensure
  失败报错晚 ≤1s（等赢家记录宽限）。
- **同步面 async 二期**（86 批登记推进）：
  groupSession providerForBotAsync +
  createGroupSessionAsync；cli 群命令/vault 全面/
  Gmail/Shopify/Slack/resolveAgentWorkdir/
  buildNotifier 切 Async；connectors 三家补 Async
  双生（共用核心、文案逐字一致）；bot token/
  computer/binding Async 双生且生产切换；
  writeGate 全套 Async 双生（同一把账本锁、
  判定/fail-closed 不变）。同步双生保留兼容、
  注释登记保留理由。残余：tools/gateway/
  mailInbox/tasks/channels/team/agent/teamHandover
  等清单外同步调用方未切（async 面已备）；
  BotRunner 构造器同步 getTeam/resolveBotComputer、
  handleBotStatus/describeTelegramToken 同步显示；
  circles/电脑账本无 async 面；writeGate 审计轮转
  与合并 fsync 登记仍同步小查。batch86 盘点
  守卫随本批更新（cli new GroupStore/listRooms
  同步面清零）。
- **vault 同进程锁门闸**（86 批登记关闭）：目录锁
  之上按锁目录分键门闸。async 持锁/排队时同步面
  立即明示放弃（不再 Atomics.wait 堵死事件循环
  等满超时误报另一进程，同步重入同理）；同步
  持锁时 async 面 FIFO 有界排队、释放直接转交
  队首，门闸与目录锁共用 10 秒总预算、超时明示
  占用方。跨进程互斥不变（仍拿同一把目录锁、
  stale 口径未动），锁超时不预记解锁失败、限流
  fail-closed 不变。残余：符号链接/大小写别名
  路径门闸键不同退回旧有界等待；绕过本模块直用
  fileLock 不在登记内；async 临界区重入靠有界
  超时明示；同步面撞同进程遗留锁目录文案仍
  「另一进程占用」（改须动 fileLock）。
- **cdpBrowser 事件泵**（86 批登记推进，鉴权
  接线前置）：单读者泵统一收消息，response 按
  id 分发 pending（并发逆序不串），event 按
  method+sessionId 分发订阅；onEvent/
  waitForEvent/onDisconnect/pumpStats；
  attachToTarget flatten 只 attach 不 enable 域，
  session 登记/告别事件/清理口径钉死；本地与
  transport 断开共用终局清理，瞬时 recv 失败
  不假装断开；handler 异步不阻塞、pending/订阅
  封顶 256。不发 Fetch enable、不持有/代答
  token，守卫断言不假装鉴权。残余：鉴权接线
  仍待 token 落盘机主拍板（未做）；调用方自
  enable Fetch 仍暂停每请求；浏览器内部请求
  覆盖不全；新 target attach+enable 前抢跑竞态、
  已分发事件不回放；CDP 口无鉴权收益窄。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改。不新增模型工具，工具总数
  仍 66。测试：新增 test-batch87 四文件 43 项
  （daemon-ensure 12、sync-async-2 9、
  vault-lock-wait 8、cdp-event-pump 14），
  batch86 盘点守卫口径随迁移更新，无新墙钟上界
  断言（batch33 清单不变）。

## BotRunner 工厂、botScreen async、团队审计原语、显示面 async（第 90 批）

- **BotRunner 构造器改工厂方法**（89 批登记关闭）：
  新增 `BotRunner.create` async 工厂，构造前预载
  电脑绑定（resolveBotComputerAsync）与团队校验
  （getTeamAsync 三道判定 + requireCharterAsync），
  校验顺序与文案逐字不变、团队不满足照样
  fail-closed reject；预载经不导出符号键交给构造器，
  外部伪造 preloaded 字段忽略仍走全校验。同步构造器
  标 @deprecated 保留兼容；生产调用方 handleBot 与
  channels 网关 defaultCreateRunner 已切工厂。
  残余：同步构造器删除须先清全部同步构造调用方。
- **botScreen 时间线/接管账本/kanban async 面**
  （89 批登记关闭）：takeoverLedger Async 双生 5 件、
  kanban Async 双生 19 件、timeline buildTimelineAsync，
  共用解码/校验核心、文案与损坏备份逐字一致，同步版
  标 @deprecated；botScreen/botTakeover async 整链切走。
  行为变化：两账本写临界区此前无锁（last-writer-wins），
  现共用目录锁串行化、拿不到锁 10 秒超时抛错
  fail-closed；kanban 变更合并单次落盘；handover 锁内
  单次读账本。残余：外部生产 async 调用方
  （agent/fanout/goal/heartbeat/reconciler/resume/
  roster/costCaps/governance 的 kanban 同步调用、
  cli/regression 的 buildTimeline）待切；
  handleKanbanAsync 内 tick/sweep 仍同步小段；
  exportTimelineMarkdown 无 async 双生。
- **appendTeamAudit/checkAutoAllowed/teamHandover
  async 原语**（89 批登记关闭）：appendTeamAuditAsync
  （分段轮转真 async IO）、checkAutoAllowedAsync
  （账本/用量/预留全 fs/promises，判定核心共用、
  fail-closed 文案逐字一致）、teamHandover 共用核
  拆分后 async 双生全真 async IO；team async 六处、
  tools 团队审批审计、resume 自动续跑已切。残余：
  evaluateTieredCaps 无 async 面（分层判定同步小段）；
  handoverContract/beads 无 async 原语；
  acquireTeamLease 仍同步。
- **同步显示面 async 化**（89 批登记关闭）：
  handleBotStatusAsync 新增（四渠道 async 解析 +
  电脑账本 async 读，文案逐字一致），生产 status
  分支已切、同步版保留标 @deprecated；
  sessionsViewAsync/listChiefRunsAsync 与
  buildChannelAdapterAsync 此前已切生产路径，本批
  守卫钉死不回潮。残余：同步版删除须机主确认无
  外部同步调用方；handleBotStatusAsync 内 loadConfig
  与 pidfile 仍同步小读。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改，token 落盘未做。不新增模型
  工具，工具总数仍 66。测试：新增 test-batch90
  四文件 36 项（botrunner-factory 9、botscreen-async
  13、team-audit-async 9、display-async 5），
  batch86 盘点登记与 batch89 计数口径随迁移更新，
  无新墙钟上界断言（batch33 清单不变）。

## kanban 调用方、timeline 双生、caps/handover/lease 原语、handler 小段（第 91 批）

- **外部 kanban 同步调用方切 async**（90 批登记推进）：
  agent delegateParallelBackground async 上下文全切
  kanban Async；fanout/goal/heartbeat/reconciler/
  resume/roster/costCaps/governance 补 Async 双生
  （共用判定/变更核，文案与 fail-closed 逐字不变），
  同步版标 @deprecated 保留。残余守卫钉数：同步定义
  内部互调、同步 CLI handler、makeTieredCapCheck
  同步回调、agent pauseUnknownAmount 同步暂停路径、
  cli 守护循环 runDueReconciliations 同步调用；
  各账本与收件箱/运行记录无 Async 双生、costCaps
  锁获取仍同步阻塞轮询（fileLock 无 Async 双生）。
- **exportTimelineMarkdown 双生 + cli/regression
  buildTimeline 切 async**（90 批登记关闭）：
  exportTimelineMarkdownAsync 共用导出核心、输出
  逐字一致、落盘 0600/父目录 0700 同口径；
  cli timeline/replay 与 regression precipitate
  切 buildTimelineAsync，文案/退出码不变。残余：
  回归账本读写无 async 双生、handleRegressionAsync
  内仍同步小段。
- **evaluateTieredCaps、handoverContract/beads、
  acquireTeamLease async 原语**（90 批登记关闭）：
  evaluateTieredCapsAsync（判定核心共用、用量账本
  归档段/当前段/坏行走 fs/promises、触顶文案逐字
  一致），checkAutoAllowedAsync 已切；
  handoverContract 全套 async 双生（交付物核对走
  fs/promises、async 写面套契约账本目录锁，同步
  写者不取锁残余登记）；beads async 双生；
  acquireTeamLeaseAsync 与同步版同一把账本锁、
  判定核心共用。生产 async 调用方已切（team、
  teamHandover、handoverCli、peer）。残余：
  checkHandoverContractAsync 内 runChecker 与
  recordEvidence 同步小段、租约 release/transfer/
  get 无 async 双生、sync/async 并发写竞态待同步
  面退役。
- **handleKanbanAsync tick/sweep、handleBotStatusAsync
  loadConfig/pidfile async 化**（90 批登记关闭）：
  addTaskAsync/listTasksAsync、RunStore async 面、
  来源/组织账本 async 双生，tick/sweep 整链无同步
  小段；loadConfigAsync 与 readPidAsync 共用核心、
  文案逐字一致，handleBotStatusAsync 内全切。
  残余：四渠道 async 解析内 getFileKey 仍同步小读。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改，token 落盘未做，同步版不删。
  不新增模型工具，工具总数仍 66。测试：新增
  test-batch91 四文件 43 项（kanban-callers 12、
  timeline-async 6、caps-handover-lease 12、
  handler-async 13），batch79/86/90 守卫口径随
  迁移更新，无新墙钟上界断言（batch33 清单不变）。

## fileLock 双生、账本/租约/checker async、同步调用方、契约写竞态（第 92 批）

- **fileLock Async 双生 + costCaps 锁获取切 async**
  （91 批登记关闭）：acquireFileLockAsync /
  withFileLockAsync 与同步版同一把目录锁（同
  owner.json、stale 判定、rename 抢占回收、释放
  token 校验、超时文案逐字镜像），等待走定时器
  轮询不阻塞事件循环，释放 async 幂等只删自己的
  锁；同步版保留。costCaps 三件 Async 版
  （pauseForCapAsync、pauseForUnknownAmountAsync、
  resumePauseAsync）锁获取切 Async 双生。残余：
  三件锁内 prepare/finish 仍同步 IO；各模块自带
  重复 async 锁实现未迁移到双生；同步调用链保留。
- **回归账本、租约 release/transfer/get、
  runChecker/recordEvidence async**（91 批登记
  关闭）：回归账本五件 Async 双生（原子写 0600、
  损坏先备份再抛文案逐字），handleRegressionAsync
  整链无同步账本小段；getTeamLeaseAsync /
  releaseTeamLeaseAsync / transferTeamLeadAsync
  同一把目录锁、判定核心共用；runCheckerAsync
  （verifier runDeterministicChecksAsync 配套）与
  recordEvidenceAsync（同一把信任账本锁、判定核心
  共用），handoverContract check async 面已切两件。
  同步版标 @deprecated 保留。残余：eval/optimizer、
  team.ts、contract/templates/responsibilities、
  trust CLI 等同步调用方未切；信任阶梯其余函数
  无 async 面；scheduleCoalescedFsync 仍同步登记。
- **getFileKey、makeTieredCapCheck、cli 守护循环
  同步调用方切 async**（91 批登记关闭）：四渠道
  async 解析文件来源切 getFileKeyAsync；
  makeTieredCapCheckAsync 新增（判定/预留/触顶
  文案逐字一致、评估失败 fail-closed），cli 与
  BotRunner buildAgent 已切，agent 全链 await
  （tieredCapCheck 放宽同步|async 联合、compact
  onResponse 与 parallelDelegate reserveThread
  钩子改可回 Promise 并 await，防 Promise 结论
  被当未超限放行）；守护循环 runDueReconciliations
  与 6 处 loadConfig 切 Async 面。残余：守护循环
  responsibilities/dream/proactivity/eventTriggers
  等轮询器账本读无 Async 双生；async 化后判定与
  budget.reserve 间有 await 间隙、锁内判定兜底
  不穿透日上限（已注释）。
- **契约 sync/async 并发写竞态收口**（91 批登记
  关闭）：handoverContract 同步写者
  （create/link/check/resolve/close 及整表 save、
  审计 append 独立调用）整段进与 async 写面同一把
  契约账本目录锁，内部拆 Locked 内核；同进程门闸
  防同步取锁死锁——async 持锁时同步面立即明示
  FileLockError 放弃（审计 append 返回 false 警告，
  fail-closed），同步持锁时 async 面 FIFO 有界
  排队转交队首，同步重入明示不可重入，门闸与
  目录锁共用 10 秒总预算；门闸键按账本目录规范化
  （祖先 realpath + 尾段词法拼、win32/darwin
  小写折叠），规范化失败 fail-closed。行为变化：
  teamHandover 同步 link/check 撞同进程 async
  契约操作现收到明示错误（此前静默竞态），调用方
  须重试或改 async 面。残余：悬空符号链接/bind
  mount 别名退回目录锁有界等待；async 重入靠
  有界超时；读侧不取锁、损坏备份 rename 竞态
  既有残余；绕过模块直用 fileLock 不在登记。
- 代理 fail-closed 默认不改、仍待机主决定；浏览器
  出口代理默认关不改，token 落盘未做，同步版不删。
  不新增模型工具，工具总数仍 66。测试：新增
  test-batch92 四文件 37 项（filelock-async 8、
  ledger-lease-async 10、sync-callers-async 12、
  contract-write-race 7），batch91 两守卫残余
  断言随收口更新，无新墙钟上界断言（batch33
  清单不变）。

### 第 93 批（2026-12-16）：costCaps 锁内 async + 锁迁移 + 同步调用方 + 轮询器账本 + 契约重入

- **costCaps 锁内同步 IO 改 async + 重复 async 锁迁移**
  （92 批登记关闭）：pause/resume 三件 Async 版锁内账本
  读/原子写/审计/镜像 RunStore 全切真 async IO（判定核
  planPause*/lookupResumablePause/resumeGate/applyResume
  共用，校验顺序与文案逐字不变，loadPauseStoreAsync/
  appendCostCapsAuditAsync 导出）；circles/kanban/
  teamLease/trustLadder/writeGate/bot-computer/
  handoverContract 七处重复 async 目录锁实现迁移
  fileLock 双生（acquireFileLockAsync，锁目录名/标签/
  超时预算不变，契约锁超时文案区分同进程遗留/另一进程
  占用原样保留）。残余：takeoverLedger 叶子模块自带锁
  （引 fileLock 会成环，保持自带实现登记）；costCaps
  同步版保留。
- **同步调用方切 async + 信任阶梯 async 面**（92 批登记
  关闭）：eval 回归 add/load/set-status、team 租约
  status/release/transfer、contract scoreContract 默认
  checker runCheckerAsync、templates 验收 evaluateTemplate
  AcceptanceAsync、responsibilities completeResponsibility
  Async（checker 失败先于人工门顺序不变）、optimizer
  proposeOptimizationAsync（回归账本 async 读，校验顺序
  不变）、trust CLI handleTrustAsync；信任阶梯其余函数
  Async 双生补齐（get/list/register/review/checkPromotion/
  promote/demote/checkTrustGate/appendTrustGateAudit，
  判定核共用、settings 懒加载口径不变；promote async
  在锁内按当前账本重判，与同步版等价或更严）。残余：
  optimizer 提案账本整表读写仍同步、evalLoop 同步
  propose 面保留（该调用不读回归账本）；schedule
  CoalescedFsync 同步登记保留；同步版不删。
- **守护轮询器账本 Async 双生**（92 批登记关闭）：
  responsibilities/dream/proactivity/eventTriggers/
  mailInbox 五账本 Async 读（+responsibilities/
  eventTriggers 写）双生，解码核共用、损坏备份/回默认/
  基线三方合并口径逐字一致；cli 守护循环 Gmail/日历
  触发器、邮箱设置、职责认领合并、梦境状态、主动性
  配置轮询读全切 Async 面。残余：runProactivityCheck/
  checkDeviceOnlineTriggers/runDreamMetabolism 与
  Gmail/日历轮询器内部仍有同步账本 IO，登记后续。
- **契约门闸 async 重入/读侧残余**（92 批登记推进）：
  async 重入经 AsyncLocalStorage 上下文检测立即抛
  FileLockError 明示不可重入（此前排队等满 10 秒超时），
  兄弟并发上下文隔离不误判（行为变化：重入错误即时
  明示）；损坏备份 rename 前账本指纹（ino/mtime/size）
  比对，并发写者已替换账本时不误 rename 新账本、明示
  请重试。残余：指纹比对→rename 之间仍有极小窗口
  （原子写者 rename 换 inode，原地同 inode 同大小同
  mtime 重写理论可漏检）；同步版不删。
- 代理 fail-closed 默认不改、仍待机主决定，浏览器出口
  代理默认关不改，token 落盘未做，同步版不删。
  **不新增模型工具，工具总数仍 66**。测试：新增
  test-batch93 四文件 20 项，无新墙钟上界断言
  （batch33 清单不变）。
- **CI 实证修复（82–92 批 head 6813c67，Node CI #1269 /
  binaries #1250 真实断言失败）**：① 回归账本损坏备份
  计数 1≠2——备份名只有毫秒时间戳、同毫秒撞名覆盖；
  全仓 `.corrupt-<时间戳>` 备份名统一加 `-<pid>-<随机>`
  后缀（79 文件机械替换，口径不变、不断言放松）。
  ② mac 电脑账本并发互斥 fulfilled 0——测试依赖宿主
  内存（mac runner 内存小、6 台默认声明超 80% 上限两
  路全拒），测试显式传 systemMemoryMb。③ windows：
  FIFO 票据路径 `split("/")` 取文件名改 basename
  （batch84/85）；batch86 清单 relative 反斜杠归一
  正斜杠（beads 登记未命中同因）；filelock 8 路并发
  串行等锁显式 timeoutMs 60s（慢盘超默认 10s，断言
  不变）。本地无法真跑 windows/mac，靠路径归一化与
  显式参数，待 CI 实证。发行版版本号待机主选
  （v0.6.0/v0.5.16），本批不升版本、不打 tag。

- **Windows CI 锁并发单测超时**（#1274 实证，2026-12-16）：
  batch92 filelock 8 路串行等锁已给 timeoutMs 60_000，
  但单测默认 30s 上限先到（windows 慢盘 fsync 高）；
  该测试与同类 8 路并发锁测试（batch86/90/91/92 契约）
  显式单测超时 90_000ms，断言/互斥语义不变，待 CI 实证。

### 第 94 批（2026-12-16）：叶子锁 + optimizer async + fsync async 面 + 轮询器内部 async

- **takeoverLedger 锁迁移 + 契约 rename 窗口**（93 批登记
  关闭）：新增零 src 依赖叶子锁 src/leafLock.ts（只 import
  node:），takeoverLedger 删自带锁改薄封装（锁名/标签/
  超时/stale/文案逐字不变，LeafLockError 边界转
  TakeoverLockError）；不直迁 fileLock 因其 import
  config→vault 整串会带进 kanban 闭包，fileLock 后续可
  改走 leafLock。契约损坏备份经 fd 读绑定指纹+内容
  sha256，rename 前复检、rename 后验证、误抢硬链接无
  覆盖恢复、三方竞态 stranded 明示路径不删不覆盖；
  async 打开失败非 ENOENT 不再当空库（收紧 fail-closed）。
  残余：误抢恢复极小窗口原位短暂缺失（写者持锁不丢
  更新）；takeoverLedger 自身损坏备份 rename 无指纹复检。
- **optimizer 提案账本 + evalLoop async**（93 批登记关闭）：
  提案账本整表读写/list/get Async 双生（校验核共用、
  0600/符号链接拒绝口径一致，悬空链接 async 明示拒绝
  为 fail-closed 加强），proposeOptimizationAsync 账本
  全 async，verify/handleOptimize list/show 切 async；
  evalLoop runEvalLoopAsync/handleOptimizeLoopAsync，
  cli optimize loop/arms 切 async，同步版标 @deprecated。
  残余：edit/decide/apply/revert 仍同步整表读写；审计/
  事件镜像/臂奖励、评测报告读与 UCB 臂账本仍同步。
- **scheduleCoalescedFsync async 面**（93 批登记关闭）：
  scheduleCoalescedFsyncAsync/flushCoalescedFsyncAsync，
  250ms 合并窗口与断电口径不变，刷盘 fs/promises 不
  阻塞事件循环，真刷成才 resolve/计数、真失败 reject/
  AggregateError 明示（同步版刷不到吞错计数口径保留）；
  sync/async 共用待刷表只升不降，ENOENT 视为已处置；
  8 处生产 async 审计/RunStore 调用方切 async 登记。
  残余：约 60 处同步调用方仍同步登记/刷盘；beforeExit
  同步兜底不变。
- **轮询器内部同步账本 IO 切 async**（93 批登记关闭）：
  runProactivityCheckAsync/checkDeviceOnlineTriggers
  Async、dispatchEventAsync、Gmail/日历/邮件轮询内部、
  runDreamMetabolism 内部全切 async 面（解码/合并核
  共用、损坏口径/文案逐字一致，cli 守护循环已切）。
  残余：EvidenceStore.save 仍同步；dream 下游
  listSessions/记忆提议/语义事实/UsageLedger 无 async
  面；proactivityCli/dispatchEvent 同步调用方保留。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做——均等机主确认。发行版
  按用户令每批更新（parent CI 绿后升 patch 版）。

### 修复批（2026-12-16）：脚本模式漂移 + windows 时序

- **snapshot push 丢可执行模式**（CI #1277/binaries #1258
  实证）：push-files 不带文件模式，v0.6.0 发行准备把
  scripts/install-node.sh、install-node-macos.sh、
  install-node.ps1 远端模式 100755→100644，test-script-modes
  全平台红。评估实际用法：安装脚本走 curl|bash 与
  bash 路径（README/docs/CI），不依赖可执行位，功能未损；
  测试改查 shebang + 经 bash 解释器 --help，模式漂移在
  测试头与本节显式登记，不假装仍是 755。build-binaries/
  build-package-node/verify-release 仍须 100755。
  **流程规避（parent 推送时执行）**：snapshot push 清单
  排除一切 100755 文件（scripts/build-*.sh、verify-release.sh、
  deploy.sh 等）；确须改可执行文件时改走带模式的通道，
  或推后修复模式并以远端 git ls-files 复核。
- **windows 时序**：batch55-queue-caps 的 until 由 2000 次
  setImmediate 空转改 30 秒墙钟期限轮询（被等的是带 fsync
  的 async 链，空转在慢盘 IO 落定前耗尽）；batch71
  scheduler 与 groups 两条 elapsed 上界 1500→2500ms，
  groups 挂起 bot 延迟 2000→4000ms 抬高回归地板，
  batch33 清单同步。断言语义不变，本地无法真跑 windows，
  待 CI 实证。
- 第 94 批 2 个守卫失败（batch33 墙钟清单、batch88
  mailInbox 口径）本地复跑已绿（43/43），本批全量复核。

### 第 95 批（2026-12-16）：fileLock 迁叶子锁 + optimizer/dream async 收口 + fsync 调用方 + Windows 目录刷盘

- **fileLock 改走 leafLock + takeover 备份指纹**（94 批登记
  关闭）：fileLock 删重复实现委托 leafLock（API/锁名/超时/
  文案逐字不变，LeafLockError 边界转 FileLockError），
  resolveHome 直引 version.ts 断 config→vault import 串。
  takeoverLedger 损坏备份 rename 加 fd 指纹+sha256 复检
  （仿 94 批契约：误抢恢复/stranded 明示/fail-closed）。
  残余：误抢恢复极小窗口、符号链接指纹跟随目标。
- **optimizer edit/decide/apply/revert + 审计/臂账本 async**
  （94 批登记关闭）：Async 双生判定抽共用核，审计/事件镜像/
  UCB 臂账本/评测报告读全切 async，handleOptimize 全程
  async，同步版 @deprecated 保留。残余：审计与臂账本双生
  暂居 optimizer.ts，后续迁回 governance/optimizerArms 叶模块。
- **fsync 同步登记调用方切 async**（94 批登记关闭）：60 处
  同步登记切 50 处 async（46 文件，签名/窗口/断电口径不变，
  刷盘不堵事件循环、失败 stderr 明示），保留同步 10 处
  （同步 API 本身 + 已有 async 双生的同步双生，清单钉守卫）。
- **EvidenceStore.save + dream 下游 async**（94 批登记关闭）：
  saveAsync（序号预留防撞名）+ listSessions/记忆提议/记忆门/
  语义事实/UsageLedger Async 面，dream 全链与直接 async
  证据点切 async，同步版 @deprecated 保留。残余：构造器与
  list/read 无 async 面、同步 helper 中介证据点未切、
  approveMemoryProposal 等未补。
- **Windows 目录刷盘假成功**（CI #1280 实证，windows 4 败）：
  目录路径 open+Flush 在 Windows 可能假成功，fsyncPath
  sync/async 加目录守卫明示 EISDIR 失败，不假报成功；
  ENOENT 已处置口径不变。本地无法真跑 windows，待 CI 实证。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件（修复批登记，parent 执行）。发行版每批更新。

### 第 96 批（2026-12-16）：optimizer 双生迁回叶模块 + 证据/approve async 收口 + takeover 备份进锁

- **审计/臂账本 Async 双生迁回叶模块**（95 批登记关闭）：
  appendGovernanceAuditAsync 迁回 governance.ts，UCB 臂账本
  四件（loadArmsLedgerAsync/ensureArmAsync/recordArmRewardAsync/
  recordLoopRunAsync）迁回 optimizerArms.ts，判定抽共用核
  （isArmsLedger），文案/0600/符号链接拒绝/损坏备份口径逐字
  不变；optimizer.ts 只 import/re-export 保对外 API，evalLoop
  改直引叶模块。同步版在原模块标 @deprecated 保留不删。
  batch95 守卫口径随迁移更新（旧暂居定义断言翻为迁回+re-export）。
- **EvidenceStore 构造/list/read Async + helper 中介证据点**
  （95 批登记关闭）：createAsync（sessionId 校验/符号链接
  拒绝/目录 0700/既有序号续排口径逐字一致，延迟初始化经
  模块私有 symbol、公开构造面不变；dir 是文件/读不了抛错
  fail-closed，不返回序号没扫全的半成品）、listAsync/
  readAsync（不存在回 []/null 同同步版，其余读失败抛错不
  伪装没有证据，符号链接 read 回 null 不跟随）；同步 helper
  中介证据点（22 文件）切 createAsync+saveAsync。残余：
  Agent 构造器内证据 store 仍同步构造（agent.ts，改工厂
  另批）、registry/bundle/immune 等同步证据点未切、
  memoryProposalCli 决策证据构造仍同步（save 已 async）、
  learning/agent 同步链未动。同步构造器/list/read
  @deprecated 保留不删。
- **approve Async 面 + takeover 备份进锁/lstat 指纹**
  （95 批登记关闭）：approveMemoryProposalAsync（同一把
  候选锁整段、预检/落账核共用、并发双确认只有先到者进库）、
  rememberMemoryEntryAsync、createSemanticFactAsync 补齐，
  memoryProposalCli/dreamCli 切 async，证据门拒绝原因码/
  拒绝账本口径逐字一致。takeoverLedger 损坏备份 rename/
  验证/恢复整段进接管账本锁（ALS 识别已持锁不自死锁，
  锁外短超时拿锁、拿不到 locked 明示重试绝不在写者临界区
  rename）；指纹加 lstat 链接身份，账本是符号链接绝不
  rename 链接、复制读到字节备份并明示，悬空链接不当空
  账本重建。残余：POSIX 无 compare-and-remove，锁外只读
  读者在 rename→恢复极小窗口仍可能读到空账本（只影响该次
  只读/守卫判定，走锁写者已被互斥），不假装消除；不走锁
  外部写者仍靠指纹+哈希+无覆盖恢复兜底。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件（修复批登记，parent 执行）。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 97 批（2026-12-16）：Agent 证据工厂 + registry/bundle/immune 等证据点 + learning 链 + dreamCli 双生

- **Agent 构造器证据 async**（96 批登记关闭）：AgentOptions
  新增 evidenceStore 注入，Agent.createAsync 先
  EvidenceStore.createAsync 预建再注入（home/sessionId
  缺省解析与构造器逐字一致并回填、损坏 fail-closed 不出
  半成品）；生产调用方全切（cli/bot/acp/a2a/agui/eval/
  groupSession/groups/tasks/workflow/delegate/gateway
  定时任务，bot 同会话并发双建在途表防重）。残余：
  gateway 同步 send() 公开同步契约不翻 async、同步构造
  新建证据登记（sendAsync 生产 HTTP 已预建注入）；Agent
  构造器其余同步 IO（loadSkills 等）仍同步登记。
- **registry/bundle/immune 等同步证据点**（96 批登记
  关闭）：connectors bundle/registry/directory、immune、
  bot approvalBridge/telegramPairing/delivery、hitlCli、
  templates、phoneSkills/phoneTaskLoop、modelRows、
  memoryTidy、proactivity、briefing、responsibilities、
  reviewQueue、voiceBridge、memoryProposalCli 构造、
  orgSharing/marketplace、doctor、cli 连接器面全切
  Async 双生（createAsync+saveAsync、判定/落账核共用、
  顺序/文案/回落逐字不变），同步版 @deprecated 保留。
  残余：Async 双生内部账本/文件同步写（memoryTidy
  账本、briefing 收集落盘、reviewQueue 队列 mutate、
  voiceBridge 凭证账本等）本批只切证据点，逐批再收。
- **learning/agent 同步链**（96 批登记关闭）：learning
  全面 Async 双生（propose 校验核共用），下游
  skillDrafts/skills.saveSkillFile/agentDecl/
  agentDeclCli/modelCatalog/orgs 一并双生不留同步
  中介，learningCli 与 gateway learning/skill-drafts
  只读面切 async，src 内无 learning 同步版调用方。
  残余：orgs 锁内 mutate、skillDrafts 其余同步调用方、
  agentDeclCli 同步命令面、loadModelCache 其余调用方。
- **dreamCli saveConfig/todo 双生**：config.saveConfigAsync
  （损坏拒绝覆盖/合并/原型污染过滤/原子写口径一致）、
  dreamHabits add/completeDreamTodoAsync，dreamCli 切
  async。残余：saveConfig 同步调用方 src 内仍多处，
  逐批切。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 98 批（2026-12-17）：Agent 构造器 IO + 账本内部 async + orgs/drafts/decl/cache + saveConfig 调用方

- **Agent 构造器其余同步 IO**（97 批登记关闭）：
  loadSkills/parseSkillFile、pluginSkillDirs/listPlugins、
  classifierFromConfig、Checkpoint/ShadowSnapshot 构造
  全 Async 双生（累积/判定核共用、顺序文案逐字不变），
  Agent.createAsync 全量预加载注入，同步构造器
  @deprecated。残余：gateway 同步 send() 直构、
  loadSkills/pluginSkillDirs 其余同步调用方（cli/
  gateway 状态面/groupSession/workflow/tools 回落）、
  verifyPlugin 无双生。
- **Async 双生内部账本同步写**（97 批登记关闭）：
  memoryTidy/briefing/reviewQueue/voiceBridge 内部
  账本读写全 Async 双生（核共用、同锁、voiceBridge
  新增 sync/async 同一把锁整段读改写，此前无锁），
  同 home 进程内串行链防交错。残余：reviewQueue
  verify 与 voiceBridge exchange 内 loadConfig 同步读、
  外部同步调用方（memoryTidyCli/retention/cli
  latestBriefingPath/gateway/workflow review 只读面）、
  briefing 跨进程无锁既有口径。
- **orgs 锁内 mutate / skillDrafts / agentDeclCli /
  loadModelCache**（97 批登记关闭）：mutateOrgBookAsync
  同锁锁内重读合并落盘，orgSharing 镜像写改锁内只合
  本字段（收丢失更新面）；skillDrafts 六件双生且
  cli/runs/immune 调用方切完；agentDeclCli 全 async；
  loadModelCache 调用方切完、refresh 内部 async IO。
  残余：gateway 同步构造器 loadModelCache、skillDrafts
  内部 loadSkills/loadSkillUsage/RunStore.readEvents
  同步小段、orgSharing 自有账本与 appendInbox/
  readViolations 同步。
- **saveConfig 同步调用方**（97 批登记推进）：36 处切
  saveConfigAsync（cli/verifier/voice/mcp/modelsCli 等
  14 文件），残余 5 处同步契约钉死逐处注释登记
  （budgetCli/configCli/modeCli/reconciler/gateway
  applySettings），守卫钉白名单。
- 静态图：cli status/statsCli、groups jev/localRouter
  改动态 import 拆边，上限未抬。REPL ask 在 readline
  已关时 resolve null（/lang await 落盘期间 EOF 不再
  抛错退出）。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 99 批（2026-12-17）：skills/plugins 调用方 + 账本外部调用方 + drafts/orgSharing async

- **loadSkills/pluginSkillDirs 其余同步调用方 + verifyPlugin 双生**
  （98 批登记关闭）：cli skills status/search/layers/--list-skills、
  tools read_skill 回落、workflow skill 步、skillDrafts async 面
  全切 loadSkillsAsync/pluginSkillDirsAsync；verifyPluginAsync/
  auditPluginsAsync 双生（文案逐字），cli plugin verify/audit 切
  async；gateway infoAsync/setupViewAsync（共用核、路由切 async）、
  groupSession loadMemberToolAllowlistAsync。残余：@deprecated
  同步兼容面内部互调（Agent 同步构造器等）、auditPluginsAsync 内
  refreshLifecycle 同步（loadLock/saveLock 无双生）、cli plugin
  list/--pinned 的 listPlugins 非本批范围。
- **reviewQueue verify / voiceBridge loadConfig / 账本外部调用方**
  （98 批登记关闭）：verify 与 exchange 内 loadConfig 切
  loadConfigAsync；memoryTidyCli、gateway review 只读面、workflow
  resume、cli latestBriefingPath 切 Async 双生；retention 新增
  retentionStartupSweepAsync/tasksRetentionSweepAsync（顺序/文案
  逐字），gateway/bot 启动清扫切 async。残余：retention async 内
  checkDiskWatermark/pruneSessions/memorySizeWarning/
  sweepVideoRetention/RunStore.pruneTerminalRuns 同步小段、
  memoryTidyCli embeddings 配置无双生、构造器 loadConfig、
  readEvents/appendInbox/atomicWriteJson 其余外部同步调用方。
- **skillDrafts 内部小段 + orgSharing 账本/inbox/violations**
  （98 批登记关闭）：loadSkillUsageAsync 双生，extractFromRunAsync
  切 readEventsAsync、sweep 切 loadSkillUsageAsync；orgSharing
  sharing/catalog 账本四双生（结构核共用、损坏文案逐字、tmp
  0600+fsync+rename、同目录锁只护写瞬间）、readViolationsAsync、
  recordIsolationViolationAsync 收件箱切 appendInboxAsync，生产
  调用方全切。残余：orgSharing async 路径其余同步 IO
  （stat/readOrgFile/catalog 文件操作/rememberMemoryEntry 等）、
  账本 load→改→save 跨 await last-writer-wins（锁内 mutate
  化未做）、loadSkillUsage 同步调用方 agent/cli。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 100 批（2026-12-17）：plugins 锁/retention/orgSharing/账本调用方 async 收口

- **auditPlugins refreshLifecycle 双生**（99 批登记关闭）：
  saveLockAsync/lastUsedAtAsync/refreshLifecycleAsync 双生（守卫
  形状核与损坏文案共用逐字、tmp 随机后缀防并发互踩），
  auditPluginsAsync 全程 async。残余：marketplace
  planMarketplaceUpdateAsync 内同步 loadLock+sha256File 小段、
  plugins 内部同步兼容面互调。
- **retention async 内同步小段**（99 批登记关闭）：
  checkDiskWatermarkAsync/pruneSessionsAsync/
  memorySizeWarningAsync/sweepVideoRetentionAsync/
  RunStore.pruneTerminalRunsAsync 双生，清扫 async 面全程
  async。残余：memoryTidyCli embeddings 配置无双生、构造器
  loadConfig。
- **orgSharing async 路径 + 账本锁内 mutate**（99 批登记
  关闭）：stat/readOrgFile/catalog 文件操作/rememberMemoryEntry
  切 Async；sharing/catalog 账本 mutateSharingBookAsync/
  mutateCatalogBookAsync 锁内重读→改→save，消除跨 await
  last-writer-wins（损坏文案逐字、tmp 0600+fsync+rename）。
- **readEvents/appendInbox/atomicWriteJson 外部调用方 +
  loadSkillUsage 调用方**（99 批登记关闭）：生产 async 路径
  调用方全切 Async 双生（agent/cli loadSkillUsageAsync 等），
  同步契约钉死处逐处注释登记。残余：同步兼容面内部互调。
- 同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 101 批（2026-12-17）：marketplace/plugins + embeddings + 构造器 config + taskOrg async

- **marketplace plan 同步小段 + plugins 内部互调**（100 批
  登记关闭）：prepareMarketplaceUpdate 内 loadLock/sha256File
  切 Async；plugins preview/install 段全切 Async 双生，
  写盘段进程内串行链保旧串行语义。残余：readManifest/
  validateSkillFiles/listPluginFiles/pathGuard 同步段、
  uninstallPlugin 等同步-only 面（marketplace 卸载核随之）、
  install 软链 TOCTOU 窗口略宽登记。
- **memoryTidyCli embeddings 配置双生**（100 批登记关闭）：
  load/saveMemoryEmbeddingsConfigAsync（解码核共用、原子写
  0600），memoryTidyCli 与 index/recall 切 async。残余：
  向量文件 read/writeVectors 同步、activeMemory 同步读配置。
- **构造器 loadConfig**（100 批登记关闭）：Gateway/
  WorkflowRunner createAsync 预加载 config 注入，agent 同步
  loadConfig 归零（async 现读保下一轮生效），groups async
  面现读切 async。残余：同步构造器直构与 groups 同步面
  登记兼容。
- **taskOrg 双生**：readTaskOrgAsync/listTaskIdsByOrgAsync
  （核共用），orgSharing 调用方切 async。残余：同步 addTask
  内 markTaskOrg、账本无锁既有口径。
- gateway 静态图超限改压缩注释、上限未抬。同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版）。

### 第 102 批（2026-12-17）：plugins 清单/卸载 + 向量/activeMemory + addTask 调用方 async

- **plugins readManifest/validateSkillFiles/listPluginFiles/
  pathGuard 同步段**（101 批登记关闭）：readManifestAsync/
  validateSkillFilesAsync/listPluginFilesAsync 双生（解码核
  共用，软链/大小/缺失/未声明判定顺序与文案逐字一致；
  list/validate 原内部函数同步版导出保留标 @deprecated），
  preview/install 全切，install 写盘段 assertNotSymlink/
  isWithinCanonical/existsSync 切 Async 双生；pathGuard 补
  hasSymlinkComponentAsync，四件同步版标 @deprecated 登记。
  creator verifyStagedPluginAsync 双生，creator/cli/
  marketplace 生产调用方全切。残余：pathGuard 同步版其余
  同步上下文调用方、plugins 同步-only 面（setPluginStatus/
  setPluginPinned/listPluginTombstones/loadRegistry 等）、
  install 软链 TOCTOU 窗口略宽登记不变。
- **uninstallPlugin Async 双生**（101 批登记关闭）：
  uninstallPluginAsync（只删哈希一致、改过保留、缺失/越界/
  软链分类与墓碑逐字一致），整段进与安装同一条进程内串行
  链保 loadLock→改→saveLock 互斥（行为变化：与安装并发时
  卸载排队等安装完成，不再交错；跨进程仍靠锁定文件原子写
  既有口径）；cli plugin uninstall 与 marketplace 卸载
  async 路径（skill/plugin 文件删除预做、核共用）切 async。
  残余：marketplace 卸载核 findInstalled/账本/agent_decl/
  会话段仍同步，同步版 uninstallPlugin 保留兼容。
- **向量文件 read/writeVectors Async 双生**（101 批登记
  关闭）：readVectorsAsync/writeVectorsAsync（不存在/损坏回
  空、原子写 0600 coalesced 档逐字一致，同步版导出保留标
  @deprecated），index/recall 切 async，index 内
  listMemoryGateEntries 亦切 Async 双生。
- **activeMemory 同步读配置切 async**（101 批登记关闭）：
  load/save/isEnabled/setEnabled/setCrossSession 五件
  Async 双生（解码核共用、损坏备份 .bak 后回默认逐字
  一致），activeMemoryCli/agent/recallBeforeReply 切
  async，recall 内 embeddings 配置读亦切 Async。行为变化
  登记：set 读→改→写跨 await，同进程并发两次 set 可能
  last-writer-wins（同步版靠不让出事件循环串行），无锁
  既有口径、CLI 单次调用不变。残余：quick/deep 召回内
  searchMemoryEntries/KnowledgeBase 同步段未切。
- **同步 addTask/markTaskOrg 调用方切 async**（101 批登记
  推进）：orgSharingCli/heartbeat/responsibilities/watch/
  tasks handleTask 切 addTaskAsync（orgId 路径随之走
  markTaskOrgAsync），gateway webhook 切 dispatchEventAsync；
  mcp dispatch 复检+入队切 withFileLockAsync+addTaskAsync
  （同一把 mcp-dispatch-queue 目录锁，锁名/超时/文案不变，
  复检与入队仍对持锁者原子；行为变化仅持锁期间本进程其它
  async 工作可继续跑、拿不到锁只能等或超时，与同步版同
  口径），countQueuedTasksAsync 双生。残余：同步兼容面
  内部互调（eventTriggers dispatchEvent、kanban 同步
  handleKanban、proactivity 同步双生、同步 addTask 内
  markTaskOrg）登记保留，taskOrg 账本无锁既有口径不变。
- 静态图超限（cli/gateway）：CREATOR_SKILL 常量迁叶模块
  creatorSkill.ts，agent 改直引、creator.ts 退出静态图，
  上限未抬。同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 103 批（2026-12-17）：plugins 同步-only 双生 + marketplace 卸载核 + activeMemory 召回 + pathGuard 调用方 async

- **plugins 同步-only 面双生**（102 批登记关闭）：
  listPluginTombstonesAsync/setPluginStatusAsync/
  setPluginPinnedAsync/loadRegistryAsync/searchRegistryAsync
  （墓碑/registry 清洗/search 过滤/校验文案共用核逐字一致，
  同步版标 @deprecated）；setStatus/Pinned async 进与
  install/uninstall 同一条串行链保 loadLock→改→saveLock
  互斥（行为变化：并发排队不再交错丢更新，跨进程仍靠原子
  写）；cli handlePlugin 全切 async、同步版 import 清零。
- **marketplace 卸载核同步段切 async**（102 批登记关闭）：
  安装账本四双生（解码核共用、损坏备份文案逐字、原子写
  sync 耐久档不降级）、finishPluginUninstallExtrasAsync
  （agent_decl/常驻会话 async，session 补 endSessionAsync
  同锁双生）、recordMarketEventAsync；
  uninstallMarketplaceEntryAsync 全 async 不再调同步核。
  残余：getTemplateEntry 无 Async 双生、模板条目查询仍
  同步读；账本无锁读→改→写跨 await last-writer-wins
  行为变化登记（重读按名字+状态找、不重复写）。
- **activeMemory quick/deep 召回同步段切 async**（102 批
  登记关闭）：memory syncMemoryIndexAsync/
  listMemoryEntriesAsync/searchMemoryEntriesAsync（签名缓存
  共用、索引损坏 fail-closed 文案逐字、per-path 串行链保
  并发 id 不撞；同步版无法入链、与 async 并发同文件靠
  原子 rename+签名缓存兜底登记），knowledge listBasesAsync/
  searchWithOptionsAsync（纯 BM25 不走 worker/向量保基线
  一致），quickRecallAsync/deepRecall/recallBeforeReply
  全切，失败吞口径与排序去重不变。
- **pathGuard 同步调用方推进**（102 批登记推进）：teamPack
  installTeamPack、templates materializeTrialFilesAsync
  切 Async 守卫；templates loadTemplateDefinition、
  reviewQueue 同步核、notes 同步公开 API 四处同步契约
  钉死保留并注释登记残余，守卫测试钉计数。同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 104 批（2026-12-17）：getTemplateEntry 双生 + marketplace 账本锁 + memory 并发收口 + pathGuard 四处

- **templates 双生**（103 残余关闭）：loadTemplateLedgerAsync/
  listTemplatesAsync/getTemplateEntryAsync/
  loadTemplateDefinitionAsync（解码/定位/校验共用核、损坏
  备份与软链拒绝文案逐字）；templates 内 async 调用方与
  marketplace 安装/卸载 async 段切 getTemplateEntryAsync；
  plan* 同步判定核与同步版 @deprecated 保留。
- **marketplace 账本锁内 mutate**（103 残余关闭）：
  mutateInstalledLedger/mutateInstalledLedgerAsync 同一把
  目录锁 load→改→save，安装/更新/卸载（sync+async）/发布
  五处切入，跨 await 不再 last-writer-wins 丢更新；
  fn 返回 false 不落盘。
- **memory sync/async 并发同文件收口**（103 残余关闭）：
  async 在飞登记（per-path 计数）；同步版需写索引且在飞
  抛 index_busy 明示拒绝（不写、不返未落盘 id），无需写
  只读返回已落盘条目；sessionIdForNew 待补归属登记下次
  同步落盘；deleteMemoryEntries 在飞整批拒绝。行为变化
  已注释。残余：跨进程仍靠原子 rename、路径拼写不合并、
  memoryBrowser replaceMemory 直写未入门、网关 index_busy
  走通用 400。
- **pathGuard 同步契约四处评估**：templates 已补 Async
  双生（上）；notes findNoteFile/resolveNoteWriteTarget/
  writeNoteFile Async 双生落地（共用纯核文案逐字、notesMain
  read/new/write 切 async，同步计数冻结）；reviewQueue
  Async 核 98 批已在、生产已切，本批复核登记计数冻结；
  teamPack 103 已全切。残余：tools.ts notes 工具面仍调
  同步版（已有双生可切）、notes search/backlinks 与
  notesMain 其余子命令仍同步、同步版删除须等契约退役。
  静态图超限压缩注释、上限未抬。同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 105 批（2026-12-17）：notes 全面 async + memoryBrowser 入门 + 网关 index_busy 专用码

- **notes 双生收口**（104 残余关闭）：searchNotesAsync/
  noteBacklinksAsync/readNoteTextAsync/attachNoteLibraryAsync/
  detachNoteLibraryAsync/saveNoteLibrariesAsync 双生落地
  （计分/链接/超限/重复挂接共用核、文案逐字、扫描封顶与
  stderr 明示同口径、注册表 0600 原子写 tmp 随机防撞）；
  loadNoteLibrariesAsync/listNoteFilesAsync 改导出；
  notesMain attach/list/detach/search/tags/links/read 全切
  async；tools notes 工具面 search/read/write 切 async 双生
  （审批/校验顺序不变、动态 import 静态图不动）。同步版
  全部 @deprecated 保留。
- **memoryBrowser replaceMemory 入门**（104 残余关闭）：
  memory.ts 导出 assertMemoryIndexNotBusy，在飞登记与检查
  键统一 resolve() 归一；replaceMemory 在 revision CAS 与
  64KiB 校验后、写前入门，被拒文件不改、revision 仍有效
  可原样重试。残余：memoryIndexSyncChains 键仍原始写法
  （两写法并发 async 可能并行两条链，104 既有口径）；
  index_busy 文案为索引场景原样复用、直写场景语义略偏。
- **网关 index_busy 专用码**（104 残余关闭）：sendError
  扩展可选 code（不传格式不变）；DELETE/POST /api/memory
  index_busy 回 409 + code:"index_busy"（原通用 400）。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 106 批（2026-12-17）：memory 键归一 + index_busy 直写文案 + activeMemory set 串行链

- **memoryIndexSyncChains 键归一**（105 残余关闭）：串行链
  键改 resolve() 归一（与在飞登记同键），两写法（相对/
  绝对、含 ./ ../）并发 async 入同一条链串行，不再并行
  两条链交错写索引；待补来源会话登记与签名缓存键同归一
  （同类残余一并收口）。残余：符号链接别名路径仍不合并
  （resolve 不解链，跨进程靠原子 rename 既有口径）。
- **index_busy 直写文案**（105 残余关闭）：
  assertMemoryIndexNotBusy/memoryIndexBusyError 加 scene
  参数，replaceMemory 传 "direct"，文案明示本次未写入、
  文件未改、revision 仍有效可原样重试；索引场景原文
  不变，reason/code 不变。
- **activeMemory async set 串行链**（102 残余关闭）：
  setActiveMemoryEnabledAsync/setActiveMemoryCrossSessionAsync
  共用 per 配置路径（resolve 归一）进程内串行链，后到者
  基于先到者落盘结果再改，并发不再 last-writer-wins 丢
  更新（行为变化已注释）；同步版与 CLI 单次调用不变。
  残余：跨进程并发仍靠原子写既有口径。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 107 批（2026-12-17）：符号链接别名键合并 + activeMemory 跨进程锁

- **canonicalPathKey**（106 残余关闭）：pathGuard 新增键函数
  （canonicalizePath 解符号链接、不存在解最近祖先，win/darwin
  小写折叠）；memory 在飞登记/串行链/待补登记/签名缓存键与
  activeMemory set 链键全改此键，别名路径与真实路径同链同缓存，
  不再并行两条链交错写。残余：硬链接别名仍不合并（inode 键
  未做）、文件被替换后键随新目标（既有口径）。
- **activeMemory 跨进程锁**（106 残余关闭）：set 四件
  （sync/async × enabled/crossSession）整段读-改-写进
  withFileLock/withFileLockAsync 同一把 `active-memory` 锁，
  锁基目录 canonicalizePath(resolveNyraHome) 使别名 home 锁
  目录同址；拿不到锁超时明示抛错不假成功（行为变化）。
  残余：saveActiveMemoryConfig 直写面未入门（调用方自担）、
  读侧不加锁靠原子 rename。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 108 批（2026-12-17）：硬链接 inode 键 + save 直写入门 + 损坏备份指纹复检

- **硬链接别名键**（107 残余关闭）：canonicalPathKey 文件存在且
  nlink>1 时改用 dev:ino 键（bigint stat），两硬链接名同键同链；
  nlink==1 仍路径键，原子 rename 换 inode 后键不漂移、在飞链不
  分裂；硬链接被原子写打破后两名分键（已指向不同文件）。
  残余：ino 为 0 的平台（部分 Windows）回退路径键、目录硬链接
  不适用（平台本就不许）。
- **saveActiveMemoryConfig 直写入门**（107 残余关闭）：公开
  sync/async 直写进与 set 四件同一把 active-memory 跨进程锁
  （async 另入串行链），set 内部改走锁内直写核防自死锁；拿不到
  锁超时明示抛错（行为变化）。残余：读侧仍不加锁靠原子 rename。
- **损坏备份指纹复检**（107 读侧残余收口）：load sync/async 读前
  记 dev:ino:size:mtimeNs 指纹，损坏备份 rename 前复检一致才
  rename，防损坏版已被原子写换成好版时把好版误抢成 .bak。
  残余：复检与 rename 间极小窗口仍在（POSIX 无
  compare-and-remove 既有口径）。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 109 批（2026-12-17）：损坏备份指纹 helper 推广 + 串行链别名键

- **corruptBackup 叶 helper**（108 模式推广）：新
  src/corruptBackup.ts（只引 node 内置）
  fileFingerprintSync/Async + renameCorruptIfUnchangedSync/
  Async（读前记 dev:ino:size:mtimeNs、rename 前复检一致才
  rename，不一致/无指纹不 rename 回 false、明示；rename
  失败仍抛给调用方，各家吞错口径不变）。迁移 .bak rename
  家族七件：activeMemory（108 内联改走 helper、行为逐字）、
  proactivity sync/async、modelHealth（软链拒绝保留）、
  computerGuard/phoneGuard readJsonFile、interrupts、
  telemetry。行为变化：指纹与读之间文件被换成另一损坏版时
  不备份直接回默认（安全方向，不误抢好版）。
  残余诚实登记：rename 型 .corrupt 备份仍约 25 文件 56 处
  未迁（channels/acp/agui/contract/onboarding/regression/
  skillDrafts/soul/team 等，逐批迁）；copyFile 型 .corrupt
  约 73 处不夺原文件、误抢风险低，未迁；复检与 rename 间
  极小窗口仍在（108 既有口径）。
- **串行链 canonicalPathKey**（107/108 推广）：briefing
  async 链、memoryTidy async 链、revisionIndex async 索引
  链、shadowSnapshots async 链+在飞登记（assertNoAsyncInFlight
  同键）键改 canonicalPathKey，别名 home/目录/账本路径同链
  同在飞，不再并行两条链交错写。残余：revisionIndex 索引
  缓存键仍原始路径（别名两条目、靠 size/tail 校验兜底）、
  takeoverLedger held 集合仍 resolve() 键。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 110 批（2026-12-17）：rename 型 .corrupt 全量迁移 + 缓存/held 别名键

- **rename 型 .corrupt 迁移**（109 残余关闭）：24 文件 58 处
  裸 rename 损坏备份全改走 corruptBackup helper（读前记指纹、
  rename 前复检）：a2a/acp/agui/aguiServer/bot-computer/
  bughunt/businessRedlines/callLedger/channels-bindings/
  circles/components/contract/golden/learning/marketplace
  （源登记+安装账本 sync/async）/mediaScopes/onboarding/
  orgSharing/peerCard/regression/skillDrafts/soul/
  subagentPresets/team，sync/async 双生同迁。各家吞错/抛错/
  回空口径不变（subagentPresets 复检不过走原备份失败文案）。
  行为变化：读与 rename 之间文件被换版（好版或另一损坏版）
  时不备份、不误抢，仍按原损坏口径抛错/回空。残余诚实
  登记：immune quarantineFile 隔离 rename 1 处未迁（诊断与
  隔离不在同一函数、需传指纹改签名）；handoverContract/
  takeoverLedger 自身备份已有更强指纹+哈希+误抢恢复，不迁；
  marketplace 安装备份/恢复 rename 非损坏备份，不迁；
  copyFile 型 .corrupt 约 73 处与 write-copy 型约 8 处不夺
  原文件、误抢风险低，未迁；复检与 rename 间极小窗口仍在。
- **revisionIndex 缓存键 + takeoverLedger held 键**
  （109 残余关闭）：索引缓存 get/set/delete/has 全改
  canonicalPathKey（30 处），软链目录别名与硬链接别名
  （nlink>1 ino 键）同条目，签名 size/tail 校验仍兜底；
  held 集合写入/查询 4 处改 canonicalPathKey，别名 home
  持锁识别同键、不自死锁（pathGuard 只引 node 内置，叶子
  闭包不扩）。残余：硬链接在首读后才建时旧条目为路径键、
  新别名 ino 键另建一条（签名校验兜底、MAX_CACHED_PATHS
  封顶）；文件删除后 ino 键条目可能残留至封顶淘汰。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 111 批（2026-12-17）：immune 隔离指纹 + copy 型 .corrupt 全量迁移

- **immune quarantineFile**（110 残余关闭）：签名加诊断读前指纹，
  技能 parse/config read/账本 parse 三处读前记指纹、隔离 rename
  前复检，读后换版不误抢隔离（仍报解析失败、不隔离）。
- **copy 型 .corrupt 迁移**（110 残余关闭）：实测 89 处/58 文件
  （含 corruptBackupPath 形态）全迁 copyCorruptIfUnchangedSync/
  Async（helper 新增：copy 前后双复检源指纹、不一致删副本回
  false、无指纹不 copy）；指纹一律诊断读前捕获（98 捕获点，
  含闭包/save 守卫/interventions 穿线），各家吞错口径不变。
  顺带 hub 同步版与 stepCheckpoints 两处重读+write 型同迁
  （0600 保留）。write 型备份已诊断字节（accounts/cloud/
  cloudSync/scim/sso/memoryProposals/hub async）无误标风险，
  不迁。行为变化：读后换版不再留误标 .corrupt 副本。
  gateway 静态图超限压缩注释、上限未抬。同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 112 批（2026-12-17）：.bak 备份指纹/清扫 + task/briefing 账本锁

- **middleware/hitl .bak 指纹迁移**（111 漏网关闭）：111 只扫
  .corrupt 命名，middleware copy 型 .bak 与 hitl 重读+write 型
  .bak（sync 解析失败、async 非 ENOENT 读失败）未迁；本批全迁
  copyCorruptIfUnchangedSync/Async（诊断读前指纹、copy 前后双
  复检、换版不留误标副本），hitl 副本落盘后 chmod 0600 保留
  原口径，吞错/回默认/corrupt 置位不变。hitl async 解析失败写
  已诊断 raw 字节、无误标风险，不迁。
- **pruneCorruptBackups 扩扫 .bak**（54 残余关闭）：清扫此前
  只认 .corrupt-，.bak-<时间戳> 家族（activeMemory/proactivity/
  modelHealth/guards/interrupts/middleware/hitl）永不清理；
  本批同扫 .bak-<纯数字时间戳>、与 .corrupt 分组分开计 keep，
  非数字后缀不认（不误删用户 .bak-备注类文件）。残余：只扫
  home 顶层、子目录备份不扫（54 既有口径）。
- **taskOrg/taskOrigin 账本锁**（101/102 残余关闭）：mark
  sync/async 整段读-改-写进同一把跨进程目录锁（task-orgs /
  task-origins，锁基目录 canonical 别名 home 同址），并发不再
  last-writer-wins 丢归属/来源；拿不到锁超时明示抛错（行为
  变化）。读侧不加锁靠原子 rename。
- **briefing 交付跨进程锁**（98 残余关闭）：文件→收件箱→账本
  交付段 sync/async 进同一把 briefing 目录锁（锁基 canonical），
  跨进程并发不再交错覆盖简报文件/重复推进账本；收集与证据段
  不进锁，锁序恒 briefing→inbox。拿不到锁超时明示抛错（行为
  变化）。残余：收集段跨进程仍可并行（只读+证据 append，
  交付段线性化兜底）。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 113 批（2026-12-17）：corrupt 备份清扫递归子目录 + async 双生

- **pruneCorruptBackups 递归**（112 残余关闭）：此前只扫 home
  顶层，子目录里的 .corrupt-/.bak-<纯数字时间戳> 备份永不清理；
  本批递归子目录，深度与总条目有界（常量登记
  CORRUPT_PRUNE_MAX_DEPTH=3，home 为 0 层、最深进 3 层子目录；
  CORRUPT_PRUNE_MAX_ENTRIES=20000，超限停扫不报错，未扫完的
  目录整组不清理防分组不全误删，已扫完的照常）。不跟随符号
  链接（lstat 判定：软链目录不进、软链文件不删），只删普通
  文件、删前复检仍是普通文件；分组键含所在目录，同名源在
  不同目录分开计 keep；.corrupt- 与 .bak-<纯数字> 口径不变，
  非数字 .bak 后缀不认。失败静默不拦启动口径不变。行为变化：
  子目录旧备份开始被清理；顶层软链形态的备份不再删除（此前
  stat 跟随会删软链本身）。
- **async 双生 + 启动不堵**：新增 pruneCorruptBackupsAsync
  （fs/promises，同口径同有界、顺序遍历），gateway.start 与
  bot startPolling 改 fire-and-forget async 调用，清扫不再堵
  启动；同步版 @deprecated 保留不删。gateway 只换调用行、
  未加静态 import 面（resourceLimits 本就在图内）；静态图
  超限靠压缩 resourceLimits 注释抵消，上限未抬。
  残余诚实登记：深度 3 层以外、条目超限后未扫到的备份仍不
  清理（有界取舍）；扫描与删除之间文件被换版的极小窗口仍在
  （删前 lstat 复检只挡换成软链/目录，换成另一普通文件仍会
  删）；async 顺序 lstat，条目接近上限时清扫耗时随条目线性
  增长（后台跑、不堵启动）。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 114 批（2026-12-17）：corrupt 清扫有界并发+指纹复检、briefing 整单锁、CLI 双生

- **pruneCorruptBackupsAsync 有界并发**（113 残余关闭）：目录内
  lstat 与删除按 CORRUPT_PRUNE_CONCURRENCY=16 分批并行（opts
  concurrency 可注入、钳 [1,64]），分组/排序/keep/深度/条目
  上限口径与顺序版逐字一致，条目接近上限时耗时不再随条目
  顺序线性增长；条目超限的目录整组不清理口径不变（超限目录
  不再做无谓 lstat）。
- **删前指纹复检**（113 残余关闭）：扫描时记 ino/mtime/size，
  删除前 sync/async 同口径复检，仍是普通文件且三者一致才删；
  扫描后被换版的普通文件（原地改写或 rename 换入）不删。
  残余：复检与 rm 之间极小窗口仍在（POSIX 无
  compare-and-remove 既有口径）；深度 3 层以外、条目超限后
  未扫到的备份仍不清理（有界取舍不变）。
- **briefing 整单跨进程锁**（112 残余关闭）：112 只锁交付段，
  收集段跨进程并行时两进程各收一份同窗口简报、重复记证据
  重复交付；本批收集→证据→文件→收件箱→账本整单进同一把
  briefing 锁（sync/async 同锁、锁基 canonical，锁序
  briefing→inbox），后到者等先到者推进账本后再收集、窗口
  随之推进。收集扫描有界（≤200 运行），锁等待/ stale 放宽
  为 BRIEFING_LOCK_TIMEOUT_MS=60000 /
  BRIEFING_LOCK_STALE_MS=120000，拿不到超时明示抛错（行为
  变化：并发第二单由重复交付改为排队后收新窗口，收集异常
  慢时等待者超时明示重试）。collectMorningBrief 只读公开面
  本身不加锁（调用方自担，build 整单才锁）。
- **writeGate async 审计轮转**（87 残余关闭）：
  appendWriteGateAuditAsync 分段轮转改 rotateLedgerIfNeededAsync，
  async 面不再留同步小查；同步版口径不变。
- **handleMode/handleConfig async 双生**（98 残余关闭）：
  mode 历史补 appendModeHistoryAsync/readModeHistoryAsync
  （解码核共用、0600/轮转/写失败回 null 逐字一致），
  handleModeAsync/handleConfigAsync 落地（文案/退出码/0600/
  1MB 上限逐字一致），cli 的 mode/config 分发切 async；
  同步版 @deprecated 保留不删（batch86 登记表同步登记
  mode/modeCli/configCli，batch98 saveConfig 计数同步更新）。
  残余：budgetMain/reconciler/gateway.applySettings 三处
  同步 saveConfig 契约仍在（各自 handler/方法未切 async）。
  gateway 静态图超限压缩 writeGate/resourceLimits/mode 注释
  抵消，上限未抬。同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。

### 第 115 批（2026-12-17）：saveConfig 最后三处 async 双生

- **budgetMainAsync / handleReconcilerAsync / applySettingsAsync**
  （98 残余关闭，114 后最后三处）：budget strict 读写走
  loadConfigAsync/saveConfigAsync（其余子命令账本面无 Async 双生、
  委托同步版，BudgetLedger/UsageLedger 同步契约登记残余）；
  reconciler scan/settle 走既有 Async 面、enable/disable/config
  走 writeSettingsAsync、status config/任务板走 async 面（看门狗
  账本读 loadReconcilerLedger 无双生登记残余）；gateway 抽
  buildSettingsPatch/commitSettingsPatch 共用核，applySettingsAsync
  落盘走 saveConfigAsync，/api/settings 路由切 async。文案/退出码/
  错误口径逐字一致，cli budget/reconciler 分发切 async，同步版
  @deprecated 保留不删（batch98 计数同步更新：async 40→43）。
  至此 saveConfig 五处同步契约生产全切 async 双生。同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 116 批（2026-12-17）：账本 async 双生收口

- **BudgetLedger 全面 async 双生**（115 残余关闭）：loadBudgetLedgerAsync/
  save 原子写 async（0600/符号链接拒绝/损坏指纹复检备份文案逐字）、
  acquireBudgetLockAsync 同一把 budget-ledger 锁；active/list/get/
  reserve/settle/release/pruneExpired 双生，写操作抽 store 变更核
  sync/async 共用（拒绝/幂等/0 条不写盘口径不变）。budgetMainAsync
  全命令切 async（账本面双生、本月已花 UsageLedger monthTotalAsync、
  strict config 双生），文案/退出码逐字一致，不再委托同步版。
  UsageLedger 双生第 95 批已有，本批补齐调用面。残余：
  McpCostTracker 月合计与 listPauses 尚无 Async 双生、budget show
  仍同步读；agent/groupSession/costCli 等同步调用方未切（同步契约
  保留）；governance 自有 async 镜像未改走双生。
- **看门狗账本双生**（115 残余关闭）：loadReconcilerLedgerAsync/
  saveReconcilerLedgerAsync（缺文件回空账、符号链接拒绝、损坏指纹
  复检备份、原子写 0600 无尾换行同口径）；scanReconcilerAsync/
  runDueReconciliationsAsync 门禁与 prepareScan、settle config、
  handleReconcilerAsync status 全切 async 面。残余：planReconcile
  核内账本读（settle 单任务、未传 ledger 时）仍同步，拆核待后续。
  同步版 @deprecated 保留不删（batch86 登记表加 budget.ts）。
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 117 批（2026-12-17）：MCP 成本/暂停双生 + plan 账本 async

- **McpCostTracker async 双生**（116 残余关闭）：effectiveRows 抽
  effectiveRowsFrom 判定核（pending/called/failed 配对、过期
  pending 不占额度、缺段/坏行 skipped 下界口径不变），新增
  totalUsdAsync/totalUsdWithMetaAsync/monthTotalUsdAsync/
  monthTotalUsdWithMetaAsync/checkBeforeCallAsync/estimateLineAsync
  （month/check/estimate 各抽共用核，fail-closed 文案逐字一致）。
  budget show async 面月合计改走 monthTotalUsdAsync；
  governance checkAutoAllowedAsync 删除自有 mcpMonthTotalUsdAsync
  镜像、改走双生（116 残余关闭）。残余：gateway/statsCli/costCli
  等同步调用方未切（同步契约保留），reserve/settle 锁内同步写
  仍在（appendLocked 同步小段）。
- **listPausesAsync**（116 残余关闭）：filterPauses 过滤核共用，
  budget show async 面改走双生。残余：usageMeter/caps pauses
  同步调用方未切。
- **reconcileOneAsync 账本预读**（116 残余关闭）：未传 ledger 时
  async 预读 loadReconcilerLedgerAsync 传入 plan 核，run_done
  去重表被改动时收尾 saveReconcilerLedgerAsync 写回，plan 核内
  不再同步读/写账本。行为变化：镜像事件先于账本写回（同步版
  写回先于镜像），崩溃窗口至多重复提醒一次。同步版保留不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 118 批（2026-12-17）：async 调用方收口 + MCP 锁内写 async

- **gateway/statsCli/costCli/usageMeter/caps pauses 调用方切 async**
  （117 残余关闭）：gateway 新增 budgetSummaryAsync/mcpToolsAsync
  （infoHead/infoTail 改传参共用核、mcpTools 拼装核共用），
  infoAsync、/api/mcp/tools、/api/mcp/spend、移动端 profile 改走
  Async 面，mcpCall 改 estimateLineAsync/reserveBeforeCallAsync/
  settleReservationAsync；statsCli 新增 formatMonthLineAsync/
  handleStatsAsync（拼装核共用），costCli 新增 handleCostAsync
  （gatherPricingMonthly Async 双生、estimate 尾段抽共用核），
  usageMeter 新增 buildUsageReportAsync（窗口核改传 spent 共用）
  与 listCapsAsync，usageCli 新增 usageMainAsync，costCaps 新增
  handleCapsAsync（pauses 走 listPausesAsync、打印核共用，其余
  子命令委托同步版），governance 新增 handleGovernanceAsync
  （caps 组走双生、其余委托同步版）；cli 分发（cost/stats/usage/
  governance、REPL /stats 与退出摘要）与 tools usage 工具切 async。
  文案/退出码/JSON 契约逐字一致（新守卫逐字对照 sync/async 输出）。
  行为变化：async 面先 gather 后打印，账本读失败时不再有半截输出。
  残余：gateway sessionView/settingsView 同步契约仍走同步
  budgetSummary、sync info/mcpTools 保留；caps 其余子命令与
  governance 其余组无 Async 双生委托同步版；modelSwitch 汇总
  （stats/cost）仍同步小读；budgetCli/governance 同步面保留。
- **McpCostTracker 锁内写 async**（117 残余关闭）：新增
  appendLockedAsync/recordAsync/reserveBeforeCallAsync/
  settleReservationAsync，withFileLockAsync 与同步版同一把
  mcp-spend 目录锁，锁内 await 不释放/不重入，并发 reserve/settle
  仍串行进临界区、check→append 原子性不变（并发守卫：两笔并发
  reserve 只放行一笔）；appendLedgerLineAsync 分段轮转、fail-closed
  文案与账本行格式逐字不变。同步版 @deprecated 保留不删（batch86
  登记表加 mcpCost/statsCli/costCli/usageMeter/usageCli）。gateway
  静态图超限压缩历史注释抵消、上限未抬。同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

### 第 119 批（2026-12-17）：118 残余四面 async 双生收口

- **gateway sessionView/settingsView budget async**（118 残余
  关闭）：sessionViewWithContext 改 budget 传参共用核，
  sessionViewAsync 传 budgetSummaryAsync；新增 settingsViewAsync
  （settingsView 抽 settingsViewWithBudget 传参核），/api/settings
  与 /api/mobile/profile 路由切 async，applySettingsAsync 回
  settingsViewAsync。同步 settingsView/info 保留。
- **caps 其余子命令双生**（118 残余关闭）：costCaps 新增
  getCapAsync/listRelaxationsAsync/setCapAsync/assignTeamAsync/
  discardPauseAsync（setCap 抽 validateSetCap/planSetCap 判定核，
  同一把 cost-caps/cost-pauses 锁走 acquireFileLockAsync，锁内
  load/save/audit/mirror 全 async，放宽审计先于落盘、收紧审计
  后于落盘顺序不变，判定文案逐字）；handleCapsAsync 全子命令
  （set/list/show/check/assign-team/pause/resume/discard/pauses）
  走 async 面不再委托同步版，check 用 evaluateTieredCapsAsync、
  pause 用 pauseForCapAsync，文案/退出码逐字（守卫 sync/async
  全序列输出与账本对照）。
- **governance 其余组双生**（118 残余关闭）：新增
  loadJsonAsync/saveJsonAtomicAsync/backupCorruptAsync 基础与
  loadPolicyStoreAsync/loadMandateStoreAsync/loadModeStoreAsync、
  getCurrentPolicyAsync、getMandateAsync/listMandatesAsync、
  issueMandateAsync/revalidateMandateAsync/revokeMandateAsync、
  getAgentModeAsync/setAgentModeAsync、listDryRunsAsync/
  decideDryRunAsync（含干跑自动压缩 async 版）、
  listDeploymentAuditAsync/appendDeploymentAuditAsync（同一把
  governance 锁 async 版，锁内 IO 全 async，mirror 走 RunStore
  Async 面，判定核抽共用、文案/fail-closed 逐字）；
  handleGovernanceAsync 全组走 async（policy publish/show/list、
  mandate、mode、dry-runs、deploy、audit deployment、caps）。
  publishPolicyAsync 锁内 preparePublishPolicyLocked 本批改
  async 锁内版 preparePublishPolicyLockedAsync（validate/plan/
  affected 抽共用核，admission 走 recordAdmissionAsync），不再
  同步段。残余：audit export/verify 仍委托 handleAudit（同步
  导出/验链无双生）；recordDryRun/compactDryRuns 同步面保留；
  cli/modelsCli 的 modelSwitch 同步读保留。
- **modelSwitch async**（118 残余关闭）：
  readModelSwitchAuditAsync/summarizeModelSwitchesAsync/
  modelSwitchSummaryLineAsync（解析/聚合/文案抽共用核，坏行
  跳过/软链回空口径不变）；statsCli async 面
  （printMonthSummaryAsync、handleStatsAsync json）与 costCli
  async 面（gatherPricingMonthlyAsync、handleCostAsync json）切
  双生。同步版 @deprecated 保留不删（batch86 登记表加
  modelSwitch）。gateway/cli 静态图超限压缩图内历史注释抵消
  （守卫登记短语保留）、上限未抬。代理 fail-closed 默认不改、
  浏览器出口代理默认
  关、token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 120 批（2026-12-17）：audit export/verify 双生 + cli/modelsCli modelSwitch async

- **audit export/verify async 双生**（119 残余关闭）：costCaps
  新增 exportAuditAsync/verifyAuditFileAsync/handleAuditAsync。
  校验/过滤（prepareExport）、单源解析（parseSourceLines，坏行
  skippedBad/缺段/软链跳过口径不变）、文本拼装
  （buildExportText，脱敏/哈希链逐字）、验链（verifyChain）与
  来源警告（sourceWarnings）抽共用核；async 面读段走
  readLedgerAllLinesAsync、文件哈希 fileSha256Async、落盘
  writeFileAsync 0600（已存在/软链拒绝文案逐字）、自审计走
  appendCostCapsAuditAsync。handleGovernanceAsync 的 audit
  export/verify 改走 handleAuditAsync 不再委托同步版；gateway
  GET /api/audit/export 改 await exportAuditAsync。同步版
  exportAudit/verifyAuditFile/handleAudit @deprecated 保留。
- **cli/modelsCli modelSwitch async**（119 残余关闭）：cli REPL
  /stats 与退出摘要改 modelSwitchSummaryLineAsync；modelsCli
  fallback 改 summarizeModelSwitchesAsync +
  modelSwitchSummaryLineAsync。文案逐字不变。
- 残余：recordDryRun/compactDryRuns 同步面保留；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 121 批（2026-12-17）：recordDryRun/compactDryRuns async 双生

- **干跑双生**（120 残余关闭）：governance 新增
  recordDryRunAsync/compactDryRunsAsync。校验/去重/条目拼装抽
  共用核（validateDryRunOpts/findDryRunDup/buildDryRunEntry，
  文案逐字），async 面同一把 governance 锁 async 版、锁内
  listDryRunsAsync/appendFile+sync 0600/软链拒绝/
  appendGovernanceAuditAsync/自动压缩 async 全 async；
  compactDryRunsAsync 走 compactDryRunsLockedAsync（119 已有）。
  同步版 recordDryRun/compactDryRuns @deprecated 保留。
- **调用方切 async**：heartbeat observe 干跑与 resume 自动续跑
  两处 recordDryRun 改 recordDryRunAsync，同处 getAgentMode 改
  getAgentModeAsync（两处均在 async 上下文）。
- 残余：同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 122 批（2026-12-17）：watch async 双生

- **watch 双生**：watch 新增 loadWatchStoreAsync/
  saveWatchStoreAsync/appendWatchAuditAsync/addWatchAsync/
  removeWatchAsync/listWatchesAsync/getWatchAsync/
  setWatchEnabledAsync/loadSnapshotAsync/saveSnapshotAsync。
  形状判定+旧行回填（normalizeWatchStore）、损坏备份目的地
  （corruptBackupDest）、CRUD 变更（planAddWatch/
  planRemoveWatch/planSetWatchEnabled）、文件内容分类
  （classifyFileContent）抽共用核，校验/文案/0600/软链拒绝/
  损坏指纹备份逐字一致；同步版十面 @deprecated 保留
  （batch86 登记表加 watch.ts）。
- **调用方切 async**：checkWatch（审计/快照/事件镜像
  mirrorEventAsync/文件目标 defaultReadFileAsync）、
  checkWatches/runDueWatches/runPendingAction/handleWatch
  全子命令改走双生，loadConfig 改 loadConfigAsync，
  download 落盘 mkdir/write/软链守卫全 async。
- **并发口径（行为变化）**：CRUD 读-改-写进同一把 watches
  跨进程锁（sync/async 同锁，此前无锁整表
  last-writer-wins）；扫描与单查写回改锁内重读合并
  （saveCheckedWatchesAsync，只并检查改动字段，扫描期间
  并发新增不丢、已删不复活）；runPendingAction 锁内只清
  同一条待批准动作。saveWatchStore 原语本身不加锁。
- 残余：同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 123 批（2026-12-17）：onboarding async 双生

- **onboarding 双生**：新增 onboardingExistsAsync/
  loadOnboardingAsync/saveOnboardingAsync/bundledSkillsDirAsync/
  installRoleSkillsAsync/checkSkillsAvailableAsync/
  applyInitPlanAsync/listCustomTemplatesAsync/
  loadCustomTemplateAsync/saveCustomTemplateAsync/
  exportRoleTemplateAsync（文案/0600/0700/损坏指纹备份/缺文件
  整体拒绝逐字一致）；recordOnboardingEventAsync 走 RunStore
  Async 面；deliverReadyBriefingAsync 改全 async（账本读/写/
  事件不再走同步核）；handleInit/handleTemplates/handleWake
  全切双生（import 读文件亦 async）。同步版十一面 @deprecated
  保留（onboarding.ts 已在 batch86 登记表）。
- **soul/memory 双生**：saveSoulAsync/listSoulAgentsAsync
  （同口径原子写/合法文件名过滤），buildTenetIndexAsync/
  findTenetByIdAsync（损坏 Soul 跳过同口径）；同步版
  @deprecated 保留。残余：memory buildTenetIndex/findTenetById
  同步调用方无生产面（仅定义），同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 124 批（2026-12-17）：artifacts async 双生

- **artifacts 双生**：新增 createArtifactAsync/getArtifactAsync/
  listArtifactsAsync（buildRecord/parseRecord 抽共用核，校验
  文案/截断/0700 目录/软链跳过/损坏跳过逐字一致）；gateway
  /api/sessions/:id/artifacts 与 /api/artifacts/:id 路由切双生。
  同步三面 @deprecated 保留（batch86 登记表加 artifacts.ts）。
- **并发口径（行为变化）**：create 写+上限清理进 per-session
  跨进程锁 artifacts-<sessionId>（sync/async 同锁，此前无锁
  并发可超 50 上限）；读面不加锁靠原子写。
- 残余：createArtifact 无生产调用方（仅双生备面）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 125 批（2026-12-17）：主运行中途纠正/暂停/恢复/重试

- **审计**：子 agent steer（H-2 注册表队列）、stop、rewind
  truncate/edit/fork、换模型（model_switch）此前已有；缺口是
  主会话运行中纠正（gateway 发送撞 running 直接 409）与暂停
  （只有 stop=cancel），失败重试无入口。
- **纠正**：Agent.queueSteer 进程内队列（上限 16 条、单条
  8000 字，不在跑返回 null 不假排队），每轮模型调用前与最终
  回复落定前消费注入（最终回复已生成但纠正已排队则不结束、
  续跑，受 maxTurns 兜底）；gateway POST
  /api/sessions/:id/steer（202 只确认已排队）。事件
  run_steer_queued/consumed 登记。
- **暂停/恢复**：requestPause/resumeRun，检查点（每轮开始）
  生效、不打断在途调用；暂停等待中 stop 优先收敛；gateway
  /pause、/resume，会话视图带 paused/pending_steers。事件
  run_paused/resumed 登记。
- **重试**：gateway POST /api/sessions/:id/retry，空闲时基于
  已有上下文重跑上一条用户任务（原文附上）；在跑/无任务拒绝。
- 残余：纠正队列进程内（进程重启丢失，未落盘——与 token
  不落盘同取向，落盘待 owner 定）；CLI/桌面/手机 UI 按钮未接
  （core+gateway 面先行，不假装 UI 已通）；暂停不冻结在途
  工具/子进程（检查点语义）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 126 批（2026-12-17）：模型 token 流式

- **审计**：工具输出流式已有（streamToolOutput），模型 token
  流式此前无：provider 全非流式 POST、gateway SSE 只推事件、
  界面等整段回复。缺口分析 P0。
- **provider 面**：ProviderLike 可选 chatStream；OpenAI 兼容
  Provider 实现（stream:true + include_usage，SSE 解析新叶
  模块 src/providerStream.ts：正文/reasoning_content 增量、
  tool_calls 分片拼装、usage 捕获、[DONE]、单行/总量封顶；
  provider 回 JSON 时整段回退发一次增量；流内 error 按 HTTP
  口径分类；取消/超时/重定向/脱敏与非流式同口径）。
- **链面**：Fallback/KeyRotating chatStream 共用链核（动态
  import 不进静态图）：首增量前瞬时重试/切换口径同各自 chat，
  已出增量后失败直抛绝不重放（防界面重复正文）；链内无
  chatStream 的 provider 走 chat 整段增量回退。Codex CLI
  provider 未实现流式（走整段回退，不假装）。
- **agent/gateway 面**：Agent streamTokens 开关（默认关），
  增量合并（≥128 字或 ≥100ms）发 assistant_delta 事件
  （runs EVENT_FIELDS 登记，只作实时事件不落运行账本）；
  gateway 默认开（config stream_tokens=false 关），经既有
  事件流 SSE 增量推界面。非流式路径行为不变。
- 残余：CLI/桌面/手机 UI 增量渲染未接（core+gateway 先行）；
  原生 Anthropic/Google provider 无（决策清单未定）；
  stream_options 不被个别兼容端点接受时首增量前报错走
  兜底/重试、不会自动降级非流式重试同一 provider；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。静态图超限压缩 agent/providers
  历史注释抵消、上限未抬。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 127 批（2026-12-17）：Git 工作流本地闭环

- **审计**：委派/外来 worktree 隔离、具名分支 nyra/foreign/<task>、
  机主批后 merge 此前已有；缺口为合并前冲突预检（此前直接 merge、
  冲突再 --abort）、结构化 diff 摘要、PR 草稿。
- **新叶模块 src/gitWorkflow.ts**：taskBranchName（nyra/task/<id>，
  id 校验同 49 批口径）、checkMergeConflicts sync/async
  （git merge-tree --write-tree --name-only 只读预检，不动工作区/
  index；ref 进 argv 前校验拒 .. 与 - 开头）、diffSummary
  sync/async（log+numstat 三点口径，文件增删行/二进制计数）、
  buildPrDraft（Markdown 草稿：提交/改动/预检结论/验证段，
  冲突明示不可合入；只生成文本不推送不开真 PR）。
- **接线**：foreignBranch merge sync/async 合入前先预检，确证
  冲突直接返回 ok=false（不进 merge 中状态、分支保持 open）；
  预检本身失败不拦、退回原 merge+abort（旧 git 无 merge-tree
  兼容）。行为变化：冲突文案改为预检口径。
- 残余：GitHub 真闭环（push 分支/开 PR/CI 跟进/Review 回路）
  未做，须机主账号授权与通道决策，不假装已通；本机委派
  worktree 仍 detached 无具名分支（改动靠 diffStat 交回，
  具名化待与清理策略一并定）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 128 批（2026-12-17）：事件入口闭环

- **审计**：webhook 入口（generic/github/slack）、GitHub/Slack HMAC
  验签、事件规范化、触发器匹配→任务入队、投递去重、工作流触发
  此前已有；缺口为 generic 无 HMAC/时间戳重放窗、载荷上限无专用
  状态码、事件类型/id 形状未校验、已接受事件无重放账本（无命中
  触发器时重投会再触发工作流）、投递状态无回查面。
- **generic HMAC 模式**：密码箱配 `webhook-secret-generic` 后
  generic 只认 `X-Nyra-Timestamp`（5 分钟窗）+
  `X-Nyra-Signature: sha256=HMAC("<ts>."+原文)`，token 不单独
  放行（行为变化，配密钥即切换）；带签名头没配密钥 503
  fail-closed；没配保持原 token 路径（默认关、须配置 secret
  才开）。Slack 时间戳窗改共用常量。
- **载荷与形状**：webhook 体上限 256 KiB 专用 413（声明长度先
  拦、实际复核）；事件类型字符集/长度校验（generic/github/
  slack 同口径），超长事件 id 哈希化进账本。
- **重放账本**：`webhook-seen.json`（最近 1000 条、24h TTL、
  0600、锁内读改写）；已接受事件重投回 duplicate+原 run_id，
  不重复派发/触发工作流；速率上限挡下的不记账可重试；账本
  损坏备份后从空（派发去重仍挡重复入队）。并发同事件的极小
  窗口靠派发锁+工作流 firedEvents 去重兜底。
- **状态回查**：重放/回查在新叶模块 src/webhookLoop.ts（网关
  动态载入，不进 cli/gateway 静态图；cli 静态图超限压缩
  eventTriggers 历史注释抵消、上限未抬）。`GET /api/event-deliveries?limit=`（token
  鉴权、limit 钳 [1,200]、最近在前、长 id 指纹、不含提示词/
  payload）。
- 残余：GitHub 协议无时间戳、重放只靠 delivery id 账本（24h
  后同 id 可再派发，触发器投递去重仍在）；真接 GitHub/Slack
  账号未做（假载荷守卫）；事件入口无 UI 管理面；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 129 批（2026-12-17）：浏览器闭环

- **审计**：cdpBrowser/browserUse 此前有导航/点击/输入/截图/
  标签页/事件泵/出口代理，下载、文件上传、弹窗、iframe、操作
  trace 全缺（工具面 browser_* 五件，工具总数 66 不新增工具，
  本批 core 方法先行、工具接线另批须机主点头扩工具面口径）。
- **弹窗**：`handleDialogs({accept, promptText})` 订阅
  Page.javascriptDialogOpening 即 Page.handleJavaScriptDialog，
  返回 stop + 已处置记录；不装不处理、默认不假装。
- **下载**：`enableDownloads(dir)`（目录须存在）发
  Browser.setDownloadBehavior allow+eventsEnabled，登记
  downloadWillBegin/Progress；`waitForDownload` 完成校验落盘
  （文件名只取 basename 防穿越、大小与 receivedBytes 对账、
  附 sha256），取消/缺文件/超时明示抛错。
- **上传**：`uploadFiles(selector, files)` 先校验本地文件
  （存在/普通文件/≤20），DOM.querySelector 定位后
  DOM.setFileInputFiles；找不到元素明示抛错。
- **iframe**：`listFrames()` Page.getFrameTree 展平带
  parentId；`evaluateInFrame` createIsolatedWorld（协议拼写
  grantUniveralAccess 原文）+ Runtime.evaluate contextId。
- **trace**：call/事件环形记录（上限 500，只记 method/参数
  键名/成败/耗时，绝不记参数值防密钥入册），
  `verifyBrowserTrace` 校验 seq 连续与形状；只校验不自动
  回放执行（回放副作用须机主确认）。
- 残余：真浏览器 smoke 未跑（假 CDP 守卫 6 项）；SPA 状态
  等待、登录态管理、录制回放执行未做；下载同名文件浏览器
  改名（report (1).csv）时落盘校验按建议名找会明示失败、
  不猜；同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 130 批（2026-12-17）：可迁移导出包

- **审计**：此前记忆快照（memoryExchange，Markdown+脱敏）、配置
  导出/导入预览（configTransfer）各自为政，技能/规则/历史无统一
  导出，无清单/校验和，导入前无冲突预检。
- **新叶模块 src/portableBundle.ts**：四类（memory/skills/rules/
  history）统一导出为可检查目录 manifest.json +
  files/<category>/<path>（0700/0600，目标非空拒绝覆盖）；
  清单含格式/版本/Nyra 版本/导出时间/每文件字节+sha256+脱敏
  计数+总字节；路径校验拒绝对/穿越/空段/重复，条目/单文件/
  总量有界（1000/8MiB/64MiB）。
- **脱敏**：文本删凭据行与 PEM 整块、scrubSecretText 占位；
  JSON 按敏感键名递归剔除+字符串脱敏；脱敏计数进清单明示。
- **inspect**：清单形状/版本（高版本明示升级）、每文件存在/
  普通文件/大小/sha256 复核、清单外多余文件警告不自动删。
- **导入预检** previewPortableImport：inspect 后与目标现有
  sha256 比对分 willAdd/conflicts/identical，不写任何目标
  文件；冲突处置须机主确认后另行落盘。
- **collect**：从 home 有界收集 MEMORY.md+memory/*.md、
  skills/**.md、SOUL.md+rules/*.md、history/*.{md,jsonl}，
  跳符号链接；配置与凭据不收集（配置走 configTransfer）。
- 残余：真导入落盘/冲突处置 UI、CLI/网关接线、压缩包形态、
  跨平台真机互导未做（假数据守卫 6 项，不假装已通）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 131 批（2026-12-17）：改现有 DOCX/XLSX 闭环

- **审计**：office.ts 此前只有新建导出（结构化内容 → 真文件），
  读不了、改不了用户已有文件；第二梯队办公缺口第一项。
- **新叶模块 src/officeEdit.ts**：zip 读取（中央目录为准，
  stored/deflate、逐条 CRC 复核、条目/单条/总量有界
  2000/32MiB/64MiB，条目名拒绝对/穿越/反斜杠/重复，加密/
  zip64 明示拒绝）；结构读取 inspectOfficeBuffer（DOCX 段落
  文本、XLSX 表名+单元格值，含 sharedStrings/inlineStr/
  布尔/公式原文+缓存值，表定位走 workbook rels 不猜文件名）。
- **定点改**：DOCX 单个 w:t 内文本替换（命中计数，跨 run
  拆分命中不到明示报错不假装）；XLSX 单元格改值/新增格/
  新建行（按行列序插入，已有格保留 s 样式属性，原公式格
  改值丢公式在结果 droppedFormula 明示）；未改部件字节原样
  保留（样式/母版/图表/批注不解析不重写）。
- **另存复核** editOfficeFile：目标与原件同路径拒绝、目标
  已存在拒绝覆盖、落盘 0600（wx 独占），写后重读新文件
  复核每处改动落地 + 原件 sha256 未变，复核不过明示抛错。
- 残余：PPTX 改现有未做、DOCX 跨 run 替换/批注修订/页眉
  页脚编辑未做、XLSX 公式重算/图表/透视未做、CLI/工具/
  网关接线未做（core 先行）、真 Office/WPS 打开未验证
  （假文件守卫 6 项，不假装全兼容）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 132 批（2026-12-17）：深度研究/知识闭环

- **审计**：citations 引用台账、evidence 证据、knowledge
  BM25/可选向量检索已有，但无研究计划、来源分层、结论溯源、
  矛盾与过期标记、报告结构；第四梯队研究缺口。
- **新叶模块 src/research.ts**：ResearchSession 计划（主题+
  1–50 问题）→ 来源登记（primary/secondary/tertiary/
  unverified 分层、逐字引用必填、发布时间/抓取时间、同
  URL+引用去重、上限 500）→ 结论（绑问题+已登记来源+
  不确定性 low/medium/high，无来源明示 unverified）→
  矛盾标记（同主题立场相反/数值相对差超 1%，只标记不
  裁决）→ 过期标记（全来源超 maxAgeDays 默认 180 天需
  刷新）→ verify 汇总（未答问题/无来源/仅未核实/矛盾/
  过期）→ exportReport Markdown（引用编号+分层+不确定性、
  矛盾/过期单列、来源逐字引用）；toState/fromState 往返
  校验。不抓取不调模型，不假装向量 RAG 已通。
- 残余：CLI/工具/网关接线、搜索结果自动登记、语义矛盾
  识别、来源自动评级、多文档对比表/引用图谱/事实自动
  刷新未做（本地假来源守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 133 批（2026-12-17）：统一沙箱策略层

- **审计**：Linux bwrap（内核级、已验）、macOS Seatbelt
  （内核级、mac CI 真跑）、Windows Job Object（进程级、
  文件/网络工具级、真机未验只过 CI）、工具级、e2b 执行
  未接线；五维（网络/文件/凭据/进程/GPU）无统一声明，
  GPU 无任何后端管，调用方无从声明并 fail-closed。
- **新叶模块 src/sandboxPolicy.ts**：五维声明
  SandboxPolicyDeclaration + defaultSandboxPolicy(mode,
  allowNet) 派生（gpu 不认领）+ 冻结能力矩阵
  SANDBOX_CAPABILITY_MATRIX（每后端每维强制层
  kernel/tool/none + 验证状态 verified/ci-only/
  unverified + 说明）+ validateSandboxPolicy（none 报
  缺口、requireKernel 时 tool 也报）+ assertSandboxPolicy
  抛 SandboxPolicyError fail-closed + describe 与矩阵
  Markdown 同源。getSandboxStatus 带 policy/policyGaps、
  detail 附策略摘要，doctor/status/cli 同源可见；
  docs/sandbox.md 同表守卫锁一致。
- 残余：策略声明未接 config/CLI 旗标、执行路径 spawn 前
  未统一 assert、AppContainer 与 GPU 设备策略未做、
  Windows 真机未验（守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 134 批（2026-12-17）：可复现 run + eval 回归对比 + 可观测导出

- **审计**：eval 报告已有 conditions/environment/三哈希与
  manifest，telemetry 已有 Prometheus 文本与 OTLP/JSON 导出；
  缺通用 run 清单锁定、报告间逐题回归对比与流水线记录、
  metrics+trace 一次导出汇总。OTel SDK/collector 真接未做。
- **新叶模块 src/reproducibility.ts**：canonicalJson 稳定序列化
  + buildRunManifest（模型/参数/工具钉版/环境/源码版本，
  sha256 指纹不含时间、密钥类键与疑似密钥值 fail-closed
  拒绝、工具去重排序有界）+ verify/diff；
  compareEvalReports（逐题回归/改进/新删题、suite/
  conditionsHash/catalogHash 不同判 incomparable 不硬比、
  回归或通过率下跌判 fail）；eval 流水线账本
  eval-pipeline.jsonl（0600 append、坏行计数）；exportObservability
  汇总 Prometheus（标签换行转义补齐）+ OTLP/JSON + trace 汇总。
  CLI 接 `nyra eval compare [--record]`，fail/incomparable
  退出码 1 可当 CI 门禁。
- 残余：run 清单未接 agent/gateway 自动落盘、流水线账本
  无轮转、OTel SDK 与 /metrics 端点、metrics OTLP 导出
  未做（本地假数据守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 135 批（2026-12-17）：持续项目伙伴状态

- **审计**：goal 有目标/清单/逐项验证，responsibilities 是周期
  巡查，heartbeat 承诺账本与项目脱节；决策/风险/卡点/承诺截止
  无统一结构，无卡住检测与状态汇总导出。
- **新叶模块 src/projectState.ts**：ProjectTracker 状态结构
  （目标/决策可替代不删史/风险等级状态/卡点负责人/承诺截止/
  进展，列表有界超限明示）+ detectStuck（只判 active，暂停不
  冒充卡住；超期无进展/承诺超期/卡点久开/高风险久开，阈值
  默认 7 天，只明示不自动处置）+ summarizeProject 健康口径
  （done/paused/stuck/at_risk/on_track 确定性）+
  exportProjectSummary Markdown（空节写无、超期明示）+
  toState/fromState 往返校验 + projectFromGoal 结构化派生。
- 残余：CLI/工具/网关/briefing 接线、状态落盘多项目账本、
  对话自动抽取决策承诺、卡住进收件箱提醒、与 heartbeat 承诺
  账本合并未做（本地假数据守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 136 批（2026-12-17）：Artifact 工作台 core 结构

- **审计**：artifacts 只有单版存储/检测/Markdown 渲染（124 批
  async 双生），改一版即新产物，无版本链/分支/内联评论/数据
  视图校验，HTML 产物无危险构造清单。
- **新叶模块 src/artifactWorkbench.ts**：ArtifactWorkbench 版本链
  （父指针+内容 sha256+链哈希，verifyChain 篡改/断链/分支头
  悬空全报；版本上限 200、单版 1MiB 拒绝不截断）+ 分支
  （forkBranch 从任一版分叉、分支头追踪、非头父版拒绝分叉
  追加）+ 行级 diff（LCS、2000 行上限拒绝近似）+ 内联评论
  （锚点行范围+引用逐字对位才收，上限 500，目标版同行原文
  变化明示 stale 不假装对位，解决不重复）+ 数据视图校验
  （validateChartView bar/line/pie/scatter、labels/series 等长、
  有限数、pie 非负；validateTableView 列名不重复、行列对齐、
  单元格只许字符串/有限数/null；checkHtmlArtifact script/
  iframe/事件属性/危险协议/meta refresh 清单，只报不执行不
  净化冒充安全）+ toState/fromState 往返（哈希链复核）+
  exportWorkbenchSummary。
- 残余：协作/画布 UI、gateway/工具接线、版本落盘与既有
  artifacts 存储合并、评论多人权限、图表/HTML 真渲染沙箱、
  diff 三方合并未做（本地假数据守卫 6 项，不假装协作已通）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 137 批（2026-12-17）：Agent SDK/ACP/MCP 完整性

- **审计**：对外 MCP 服务只有 tools（capabilities 只声明 tools），
  resources/prompts 全缺；ACP session/list 未实现、plan 更新不发、
  能力声明与实现基本对齐；HTTP/SSE SDK 客户端结构已有
  （Streamable HTTP 客户端 + AG-UI SSE），sampling/elicitation 双向未做。
- **MCP resources/prompts**：capabilities 声明 resources/prompts
  （discover/initialize 一致）；resources/list/read 只暴露无私人
  内容的 nyra://server/status 与 nyra://server/tools（未知 uri
  -32002，templates 回空）；prompts/list/get 提供 ask_nyra/
  search_memory 模板（缺参/未知 -32602、参数 2000 字上限）；
  grant 受限调用方 scope 只有只读工具，resources/prompts
  fail-closed 一律拒绝。
- **ACP**：session/list 列内存会话（cwd 过滤），能力声明补
  sessionCapabilities.list；plan 工具调用发 ACP plan 更新
  （步骤 pending，不编造进度，非 JSON 参数不发不炸协议）。
- 残余：MCP sampling/elicitation/订阅通知、resources 私人内容面
  （刻意不做）、ACP session/resume/delete/set_model/
  request_permission、真编辑器/真 MCP 客户端互通未验（假对端
  守卫 6 项，不假装真互通）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 138 批（2026-12-17）：插件权限/签名链/回滚/审核

- **审计**：commit pin+树哈希复检已有（72/78 批），但 permissions
  是自由字符串（词表外照收）、升级扩权无门、升级覆盖后无回滚
  本体、审核状态不落账、签名只记形状不验真。
- **权限声明**：固定词表（network/fs/shell/env + connector:<名>），
  未知/重复/none 矛盾在 manifest 解码即拒装；安装落账本
  permissions/tools，升级新增权限须 --force 或预览确认绑定，
  拒绝静默扩权（旧账本无记录不追溯）。
- **哈希链+签名**：每装/回滚续 installChainHash（上一链+版本+
  树哈希），链头不回退；manifest 自带 ed25519 签名落账本，
  verifyTreeHashSignature 供调用方显式可信公钥验真，验过也
  不自动信任、不放行任何门（信任根仍须机主拍板）。
- **回滚**：升级前当前版快照到 plugins/.rollback/<name>/，
  previous 元数据落账本；rollbackPluginAsync 逐文件对哈希，
  快照缺失/被改拒绝，当前与上一版互换可再滚回，审核回未审。
- **审核状态**：安装/升级/回滚落 unreviewed，setPluginReview
  （sync/async）人工改，auditPlugins 明示 unreviewed 名单；
  不自动拦截加载（拦截口径须机主定，残余）。
- 残余：插件进程级沙箱（技能为提示词非代码，工具调用仍走既有
  审批/沙箱）、审核拦截加载、签名信任根/轮换吊销、市场条目
  权限词表同口径、CLI 回滚/审核子命令接线未做（本地假插件
  守卫 6 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 139 批（2026-12-17）：失败策略/重试/幂等/补偿/资源账本

- **审计**：failures.ts 四分类、workQueue 入队幂等、usageLedger
  token/金额账本已有；缺统一重试决策、通用幂等键去重、补偿
  动作登记、长任务资源（时长/网络/存储）汇总。
- **失败分类表+重试**：新叶模块 src/reliability.ts，FAILURE_POLICY
  与四分类同名（model_error 自动重试 4 次指数退避 1s→30s 封顶，
  tool/runtime 登记补偿、verify 不重试）；retryDecision 确定性
  退避，runWithRetry 分类注入、不可重试原样抛不吞。
- **幂等键去重**：claimIdempotency sync/async 同锁（leafLock
  reliability），键只存 sha256、TTL 默认 24h、重复回原 ref、
  过期可重认领；账本 idempotency.jsonl 0600、软链拒绝。
- **补偿登记**：registerCompensation 重复 id 回原条不重复登记，
  listCompensations 按 run/状态过滤，markCompensation 终态
  （done/failed/waived）不可重复标记；只登记追踪、不自动执行
  撤销（执行须调用方审批后做）。
- **资源账本**：appendResourceUsage sync/async 记时长/token/
  网络进出/存储/调用/金额，未知记 null 不估算；summarize 按
  总量与 run 汇总，任一 null 明示 incomplete，坏行计数。
- 残余：reliability 未接 agent 工具重试/工作流补偿执行/资源
  自动采集（调用方接线未做，本地守卫 6 项）；账本无轮转压缩；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 140 批（2026-12-17）：RBAC 矩阵/审批策略/工作流断点调试

- **审计**：orgs 三角色×read/write/manage 粗动作（canOrg）已有，
  无资源级权限矩阵、无角色授予防提权；审批只有工具级规则与
  approve 节点，无金额/风险分级策略；workflow 有 interrupt
  人机回环，无断点/单步调试状态。
- **权限矩阵**：新叶模块 src/rbacPolicy.ts，角色
  viewer/member/admin/owner × 资源 10 类 × 动作
  read/write/execute/approve/manage 默认矩阵（viewer 不碰
  billing/audit，member 不碰成员/账单/设置/插件管理，admin
  billing 只读+审批）；canDo 未知一律拒绝明示；
  validatePermissionMatrix 查未知/重复/单调性/manage 无 read；
  validateRoleAssignment 防提权（admin 授 admin 须 owner、
  owner 不可授予）；checkTenantAccess 跨租户拒绝（admin 亦然、
  资源无归属拒绝、仅机主跨租户）。
- **审批策略**：evaluateApproval 金额/风险取最高要求
  （critical 须 owner、high 须 admin 双人、≥$1000 owner、
  ≥$100 admin、≥$10/medium member、low 小额免批；金额未知
  且花钱至少 admin，未知不等于零）；validateApprovals
  quorum 去重/角色达标/不可自批。
- **断点调试**：createWorkflowDebug/shouldPauseBefore/
  advanceDebug 纯函数状态机（continue/step_once 只放行一步/
  pause 记命中/step_done/toggle_breakpoint，终态与非当前步
  明示抛错）+ debugStateFromState 往返校验。
- 残余：矩阵未替换 canOrg、审批策略未接付款/工具审批、
  断点未接运行器暂停点、网关/CLI/UI 接线未做（本地守卫
  6 项，不假装组织级已通）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 141 批（2026-12-17）：PPTX 改现有 + PDF 文本层结构

- **审计**：officeEdit（131 批）只有 DOCX/XLSX，PPTX 改现有
  是登记残余；PDF 输入无任何结构（第二梯队缺口）。
- **PPTX**：inspectOfficeBuffer 扩 pptx（presentation
  sldIdLst 顺序 + rels 只认 slide 类型定位每页部件，关系
  对不上退回 slideN 数值序；各页 a:p 段落文本）；editPptxBuffer
  单个 a:t 内定点替换（可限页码、跨 run 明示失败、未改部件
  字节原样）；editOfficeFile 新增 pptx-replace 同口径另存
  复核（不覆盖原件/目标已存在拒绝/原件哈希未变）。
- **PDF**：新叶模块 src/pdfText.ts 文本层提取——内容流
  FlateDecode 解压，Tj/TJ/'/" 绘制操作、字面量转义/八进制、
  十六进制（UTF-16BE BOM）解码，TJ 大间距补词间空格；
  页数（/Type /Page 计数、回退 /Count、拿不到明示 0）、
  标题/作者、流/字符有界截断明示；无文本层 needsOcr=true
  明示需 OCR（OCR 未接，不假装）；ToUnicode 不解析乱码
  风险 warnings 明示，加密 PDF 拒绝。
- 残余：PPTX 备注/母版文本、跨 run 替换、图表数据改、
  PDF OCR/版面分析/表格识别/ToUnicode 映射/压缩对象流、
  CLI/工具接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 142 批（2026-12-17）：跨源统一索引

- **审计**：knowledge 是单库 BM25/可选向量、sessionSearch 只搜
  会话、notes 只搜笔记，文件/邮件/聊天/文档无统一条目结构，
  无来源权限标记、无增量游标、检索结果引用溯源各源各样。
- **落地**：新叶模块 src/unifiedIndex.ts（只引 bm25）——四类
  条目（file/mail/chat/doc）规范化（id=kind:sourceId、标题/
  正文有界截断明示、locator 必填、内容 sha256）；增量 upsert
  按哈希判变（不变不涨修订号、变了修订+1、权限变化也算
  更新），syncSource 整源快照 full 删源端已删条目、cursor
  只进不退、混源拒绝；权限标记 private/team/public（private
  必须标 owner，检索按 principal 过滤 fail-closed：无
  principal 只见 public、team 须具名、private 认
  owner/allowed）；BM25 检索（标题加权）支持 kind/tag/时间
  过滤，结果带引用溯源（locator/作者/更新时间/哈希/修订号/
  片段）；状态 toState/fromState 往返复核哈希，篡改/重复
  id/坏版本拒绝。条目上限 10000。
- 残余：真接云盘/邮箱/聊天账号增量拉取、条目落盘与既有
  knowledge/notes/sessionSearch 合并、CLI/工具/网关接线、
  向量混合排序、权限继承（企业知识库）未做（本地假条目
  守卫 6 项，不假装已通）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 143 批（2026-12-17）：日程/会议闭环结构

- **审计**：calendarEvents 只有手动加/.ics 导入与会前提醒
  输入，无参会人/议程字段、无冲突检测、无空档查找；meeting
  纪要 decisions/actions 只是字符串，无负责人/截止、无材料
  准备清单、无承诺跟进。
- **落地**：新叶模块 src/scheduleLoop.ts（零依赖纯结构）——
  busyIntervals 规范化（坏时间/重复 id 明示抛错、end 为 null
  按默认时长估算并标 assumedEnd）；detectConflicts 重叠报
  分钟数、间隔小于 buffer 报赶场不冒充冲突；findFreeSlots
  窗口合并忙碌+buffer 膨胀+步长对齐、checkProposedSlot
  拟定预检只报不改期；buildMeetingPrep 材料清单（议程/
  参会人/材料/待决策/地点链接/冲突预检，缺项 missing
  明示）；extractMinutesActions 沿用待办/决定行约定解析
  @负责人与截止（显式日期或明天/后天+会议锚点，认不出
  null 不猜）；followUpCommitments 超期/临期/无截止/无
  负责人分桶只明示不自动催办；exportScheduleSummary
  Markdown 空节写无。
- 残余：CLI/工具/网关/briefing 接线、跨人可用性合并、自动
  改期、纪要待办自动进任务队列、真接 Google/Outlook 双向
  同步未做（本地假日程守卫 6 项，不假装已通）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 144 批（2026-12-17）：代码图谱/符号检索

- **审计**：repoMap 只抽签名拼文本（无定义定位/引用/导入关系），
  LSP 符号查询依赖外部语言服务器进程；无本地定义/引用/调用图，
  无内容哈希增量索引。
- **落地**：新叶模块 src/codeGraph.ts（零依赖）——parseFileSymbols
  单文件解析定义（函数/类/接口/类型/枚举/const/方法+导出标记）、
  导入边（命名/默认/命名空间/再导出/别名/相对候选解析/外部标记）、
  引用与调用点（注释字符串剥离、导入行与定义行不计引用、属性访问
  不冒充顶层引用）；CodeGraph upsertFile 哈希增量（不变不涨修订）、
  syncFiles 快照同步删已删；查询 definitionsOf/referencesOf
  （别名映射回原名）/callersOf（approximate 明示）/calleesOf/
  importsOf/importersOf/unresolvedImports 明示/exportSummary；
  状态往返校验。只支持 TS/JS 与 Python，超限拒绝不截断。
- 残余：CLI/工具/网关接线、落盘增量监听、Go/Rust/Java 等语言、
  动态导入与 tsconfig paths 别名、类型级引用未做（本地假仓库
  守卫 6 项，不假装 AST 精确）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。

### 第 145 批（2026-12-17）：电子表格公式求值/透视

- **审计**：officeEdit 只读公式原文与缓存值、不重算（改输入格
  后结果仍是旧缓存），无透视汇总；office 新建导出同样只写
  公式文本+缓存。
- **落地**：新叶模块 src/sheetCalc.ts（零依赖）——公式求值
  子集：四则/幂/百分/拼接/比较（Excel 优先级）、单元格与
  区域引用（含跨表/带引号表名）、SUM/AVERAGE/COUNT/COUNTA/
  MIN/MAX/IF（惰性分支）；区域聚合忽略文本、标量参数强转；
  循环引用 #CYCLE! 带链、除零 #DIV/0!、未知函数 #NAME?、
  缺表 #REF!、文本运算 #VALUE!，单格错误进清单不拖垮整表；
  公式/区域/嵌套有界。透视 pivotWorkbook 行×列字段分组
  sum/count/average/min/max，总计按原始记录算，字段按表头
  或列字母定位，exportPivotMarkdown。officeEdit 接线
  evaluateXlsxBuffer/pivotXlsxBuffer（先重算再透视）。
- 残余：日期/数组公式/外部链接/定义名/共享公式展开、图表/
  数据透视表部件写回、CLI/工具/网关接线、真 Excel/WPS
  对照验证未做（本地假表守卫 7 项，不假装 Excel 全兼容）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 146 批（2026-12-17）：计划式文件批处理

- **审计**：只有单文件工具与工作树遍历，无扫描/去重/重命名/
  归档的计划-预览-执行-复核结构，批量改名移动只能逐个做
  且无冲突预检。
- **落地**：新叶模块 src/fileBatch.ts——scanFiles 有界扫描
  （上限 10000 文件/深度 16、不跟随符号链接跳过明示、隐藏
  默认跳过、截断明示）；findDuplicates 先按大小分组只对同
  大小算 sha256、保留建议确定性（路径最短再字典序）、浪费
  字节；planRename（find/replace、prefix/suffix、序号、
  小写扩展名，无变化不进计划）；planArchive 按扩展名/月份/
  大小分桶；planDedup report 只报告、quarantine 隔离移动
  保相对路径、delete 明示拒绝（默认不真删）；计划带冲突
  清单（目标互撞/已存在/新名非法，链式改名不排序冒充）与
  指纹，previewPlanMarkdown dry-run 预览；executePlan 默认
  dry-run，真执行有冲突整单拒绝、逐项复核源大小/哈希
  （计划后变化中止该项）、不覆盖、移动后复核对账，EXDEV
  明示失败不复制冒充。docs/file-batch.md。
- 残余：CLI/工具/网关接线、真删与回收站、跨盘复制校验、
  内容级近似去重未做（本地假文件守卫 6 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 147 批（2026-12-17）：语音助手结构

- **审计**：voice.ts 单段 STT/TTS、livekitVoice 通话会话
  （打断计数在通话内）、realtimeVoice provider 注册表已有；
  无常驻助手唤醒词门控、持续监听状态机、多设备仲裁。
- **落地**：新叶模块 src/voiceAssistant.ts 纯状态机（吃假
  事件吐动作清单，不采音不跑引擎）：默认 off 显式 enable
  才 idle（只等唤醒词、idle 不保留音频/转写声明）；唤醒须
  词对+置信度达阈（默认 0.7，错词/低置信拒绝计数）；完整
  一轮 awakened→listening→thinking→speaking→idle；打断
  speaking 开口→interrupted 吐 stop_tts 再 listening；
  静音超时/空转写回 idle；mute 停采停唤醒、disable 全停；
  多设备至多一台活动，他机唤醒/打断抑制明示，活动机离线
  释放回 idle；转移日志有界 500、非法转移抛错、状态往返
  校验；voiceAssistantCapabilities 诚实声明引擎 none/
  structure-only。
- 残余：唤醒引擎/采音/VAD/真机、CLI/工具/网关接线、
  跨设备真同步、通话路与助手路合并未做（本地假事件守卫
  6 项，不假装真语音已通）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 148 批（2026-12-17）：新模块只读接线

- **审计**：125–147 新模块多为 core 结构、CLI/网关未接线；
  写操作（fileBatch execute、office 另存、插件回滚等）开放
  须机主点头，本批只接可安全只读面。
- **落地**：新 src/inspectCli.ts，cli 动态 import 不进静态图；
  `nyra inspect project|research|schedule <json>` 摘要导出
  （JSON 8MiB 上限、形状校验走各模块 validate/fromState）；
  `inspect files <dir> [--prefix]` 扫描+重复组+重命名 dry-run
  预览绝不执行；`inspect code <dir> <symbol>` 符号定义/引用
  查询（索引上限 2000 文件明示）；写旗标
  --execute/--apply/--write/--yes/--force 一律拒绝。
  gateway `GET /api/inspect/capabilities` 只读能力清单
  （不含用户数据）。subcommands 登记 inspect，
  docs/COMMANDS.md 同步。
- 残余：其余新模块（artifactWorkbench/portableBundle/
  officeEdit/unifiedIndex/rbacPolicy/reliability/voiceAssistant
  等）CLI/网关接线、写操作开放口径、UI 面未做；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 149 批（2026-12-17）：inspect 接线二期

- **落地**：inspect 扩只读面至 9 项（动态 import 不进静态图）：
  `inspect office <file> [--eval] [--sheet --pivot-row
  [--pivot-col] [--pivot-value] [--pivot-agg]]` 结构摘要
  （段落/幻灯片/表与公式格、列表 200 项截断明示、文件
  64MiB 上限）、xlsx 公式重算（不信缓存、错误单列）与
  透视 Markdown；`inspect bundle <dir> [--preview <目标>]`
  导出包校验（错误/警告/清单外文件）与导入预检（目标
  category/path 哈希比对、扫描上限 1000 明示、冲突须机主
  决定、绝不写入）；`inspect index <state.json> <query>
  [--kind] [--limit] [--principal]` 统一索引查询（统计+
  命中溯源、可见性过滤）；`inspect artifact <state.json>`
  工作台摘要（含版本链校验）。写旗标拒绝口径同 148，
  新增未知旗标与缺值旗标明示拒绝不静默忽略；中英帮助与
  docs/COMMANDS.md 同步，gateway 能力清单自动扩至 9 项。
- 残余：rbacPolicy/reliability/voiceAssistant 等其余新模块
  接线、office 写面（另存编辑）与 bundle 真导入/index
  增量同步/artifact 协作写面开放口径、UI 面未做；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 150 批（2026-12-17）：inspect 接线三期

- **落地**：inspect 只读面扩至 12 项（动态 import 不进静态图）：
  `inspect rbac [matrix.json] [--role --resource --action]`
  矩阵校验（问题逐条）+ 各角色允许动作表 + 单点判定
  （三旗标须齐、未知拒绝明示）；`inspect reliability
  <账本dir> [--run] [--status]` 失败策略表 + 补偿清单 +
  资源账本汇总（不完整明示不估算、目录不存在明示不创建、
  绝不登记/标记）；`inspect voice [events.json]
  [--wake] [--threshold]` 能力声明（引擎 none/structure-only
  诚实标注）+ 假事件状态机模拟（上限 1000、非法 type 与
  非法转移带序号明示拒绝、终态/统计/转移清单）。写旗标
  拒绝口径同 148，中英帮助与 docs/COMMANDS.md 同步，
  gateway 能力清单自动扩至 12 项。
- 残余：office/bundle/index/artifact/rbac/reliability/voice
  写面开放口径、账本轮转、run 清单自动落盘、UI 面未做；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 151 批（2026-12-17）：账本轮转接线 + run 清单落盘

- **审计**：分段轮转基础设施（54/56 批，清单哈希链、只分段
  不删段）已有，但 reliability 三账本（幂等/补偿/资源）与
  eval-pipeline 账本没接、清单链无校验器、run manifest
  （134 批）只拼装不落盘。
- **落地**：新叶模块 ledgerVerify 新增 verifyLedgerSegments
  sync/async（链/缺段/字节/段哈希/未登记段全查，只报不修
  不删）；reliability 三账本追加前轮转、读跨全部段（任一段
  软链整读拒绝、缺段计 missing，资源汇总新增
  missingSegments 且 >0 时 incomplete）；eval-pipeline
  追加走 appendLedgerLine、读跨段并报 missingSegments；
  run 清单落盘 persistRunManifest/readRunManifest——默认
  关，显式 opts 或 env NYRA_RUN_MANIFEST_PERSIST=1 才写
  run-manifests/<指纹>.json（0600、同指纹去重、同名异
  内容拒绝覆盖、指纹验不过拒绝）+ 索引账本轮转，eval
  记录带 manifest 时顺带落盘（同默认关）。
- 残余：agent/gateway 每次 run 自动落盘接线口径待机主定、
  旧段删除保留期仍是机主决策（只分段不删）、inspect 未扩
  账本校验面、UI 面未做；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 152 批（2026-12-17）：inspect 账本校验面 + 分发修复

- **审计**：151 批残余「inspect 未扩账本校验面」；另发现
  150 批 handleInspect 未分发 rbac/reliability/voice
  （函数面有、CLI 入口落到用法报错，守卫只测了函数面与
  写旗标拒绝，没测到分发）。
- **落地**：inspect 只读面扩至 13 项——`nyra inspect
  ledger <账本文件|账本目录>` 校验分段清单哈希链（动态
  import ledgerVerify，不进静态图；单账本当前段/清单/
  归档段任一存在即可、全不存在明示报错不创建；目录扫描
  *.jsonl/清单/归档段归并、跳符号链接、上限 200 明示
  截断；只报不修不删）；handleInspect 改位置参数提取
  （跳值旗标）并补 rbac/reliability/voice/ledger 分发，
  可选路径子命令（rbac/voice 无路径）可达；中英帮助与
  docs/COMMANDS.md 同步，gateway 能力清单自动扩至 13。
- 残余：各模块写面开放口径、agent/gateway 每次 run
  自动落盘口径待机主定、旧段删除保留期仍是机主决策
  （只分段不删）、UI 面未做；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 153 批（2026-12-17）：插件回滚/审核 CLI 接线

- **审计**：138 批残余「CLI 回滚/审核子命令接线未做」；
  rollbackPluginAsync/setPluginReviewAsync 核心已有，
  CLI 入口缺失，list/audit 也不显示审核状态（audit
  返回 unreviewed 名单但 CLI 没打）。
- **落地**：`nyra plugin rollback <名字> [--yes]` 回滚
  上一版快照（非交互无 --yes 拒绝退出 2、交互确认、
  未知参数拒绝；快照哈希校验/审核回未审/可再滚回
  沿 138 核心）；`nyra plugin review <名字>
  <reviewed|rejected|unreviewed>` 人工审核落账本
  （非法状态/多余参数拒绝退出 2，未装明示失败；
  只记录不自动放行或拦截加载）；`plugin list` 显示
  审核状态，`plugin audit` 明示未审核名单与出路；
  PLUGIN_USAGE、中英帮助、docs/COMMANDS.md 同步。
- 残余：插件进程级沙箱、审核拦截加载口径、签名
  信任根/轮换吊销、市场条目权限词表同口径未做
  （本地假插件 CLI 守卫 2 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 154 批（2026-12-17）：市场条目权限词表同口径

- **审计**：138 批残余「市场条目权限词表同口径未做」；
  插件 plugin.json 已按固定词表校验（validatePluginPermissions），
  但市场索引条目、bot.json、队伍包三处 permissions 只查
  非空字符串，词表外/重复/none 矛盾声明能蒙混进预览与审查。
- **落地**：三处声明面解析期同口径校验——loadMarketIndex
  条目 permissions（非数组/空项/词表外/重复/矛盾拒绝整份
  索引，合法归一）、parseBotManifest（拒绝并归一）、
  parseTeamPack bots[].permissions（同）；模板/连接器包
  内部派生的 approve:/never: 标记不是声明面，不入词表。
  docs/marketplace.md 词表说明同步。
- 残余：插件进程级沙箱、审核拦截加载口径、签名信任根/
  轮换吊销未做（本地假条目守卫 3 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 155 批（2026-12-17）：沙箱策略声明接线

- **审计**：133 批残余「策略声明未接 config/CLI 旗标、执行
  路径 spawn 前未统一 assert」；声明只能由 mode+allowNet
  派生，用户无法自选 gpu=deny 等维度，assertSandboxPolicy
  无生产调用方。
- **落地**：sandboxPolicy 新增严格解析
  parseSandboxPolicyDeclaration（config 对象，未知维度/非法
  值/非对象明示抛错）与 parseSandboxPolicySpec
  （network=deny,gpu=deny 串，重复/缺等号拒绝）+
  SANDBOX_POLICY_VALUES 词表；sandbox.resolveSandboxPolicy
  以 mode+allowNet 派生为底、config.sandbox_policy 覆盖、
  NYRA_SANDBOX_POLICY 环境变量串再覆盖，getSandboxStatus
  带自选声明与缺口；sandbox_policy 进 DANGEROUS_KEYS
  （导入配置须显式放行）；runSandboxed（bwrap）spawn 前
  统一 assertSandboxPolicy（opts.policy/requireKernelPolicy），
  兑现不了 fail-closed 不启动；inspect 只读面扩至 14 项
  新增 sandbox（--level/--mode/--policy/--allow-net/
  --require-kernel，缺口+矩阵明示，不启动进程），中英帮助
  与 docs/COMMANDS.md、docs/sandbox.md 同步。
- 残余：Seatbelt/Job Object/工具级执行路径 spawn 前 assert
  未统一、AppContainer/GPU 设备策略未做、Windows 真机未验
  （本地守卫 6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。

### 第 156 批（2026-12-17）：沙箱策略 spawn 前 assert 全路径统一

- **审计**：155 批残余「Seatbelt/Job Object/工具级执行路径
  spawn 前 assert 未统一」；且 config `sandbox_policy` 只进
  status/inspect，执行面（shell/execDaemon/MCP）根本拿不到
  声明，显式 gpu=deny 在真跑时不生效。
- **落地**：`ResolvedSandbox` 带生效声明 `policy` +
  `policyExplicit`（config 对象或 NYRA_SANDBOX_POLICY 非空
  才算显式，非法声明解析期 fail-closed）；声明经
  config.resolveSandbox → cli/gateway/groups → ctx.sandbox
  与 MCP/execDaemon 选项透传；`assertResolvedSandboxPolicy`
  统一口径——OS 后端（bwrap/seatbelt/jobobject）一律校验，
  工具级/e2b 只校验显式声明（默认派生 process=isolated
  兑现不了，缺口明示不阻断既有回落）；shell 工具、
  execDaemon（不占 spawn 闸）、MCP spawn 参数与三个 runner
  （runSeatbelt/runWindowsSandboxed 新增 policy/
  requireKernelPolicy，先于可用性检查）spawn 前统一
  assert，兑现不了不启动不降级。docs/sandbox.md 同步。
- 残余：AppContainer/GPU 设备策略未做、Windows 真机未验、
  命令后端（docker/ssh）路径未接策略 assert（本地守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。

### 第 157 批（2026-12-17）：命令后端策略 assert（docker/ssh）

- **审计**：156 批残余「命令后端（docker/ssh）路径未接
  策略 assert」；显式 sandbox_policy 在 docker/ssh 执行时
  完全不生效，且 docker extraArgs 排在 --network none/bind
  之后，--network host、-v /:/host 能悄悄拆掉容器隔离。
- **落地**：docker/ssh 进能力矩阵（docker 容器隔离、
  gpu none，真 docker 未在 CI 验记 unverified；ssh 远端
  裸跑五维全 none），docs/sandbox.md 同表、inspect
  sandbox --level 认 docker/ssh。runDockerCommand/
  runSshCommand/runBackendCommand spawn 前
  assertCommandBackendPolicy：只校验显式声明（默认派生
  不阻断既有后端选择），兑现不了 fail-closed 不启动
  不降级回本机；docker 另扫 extraArgs 扩权旗标逐维
  拒绝（--network/--net/--dns/--add-host、-v/--volume/
  --mount/--volumes-from、-e/--env/--env-file、--pid/
  --ipc/--cap-add/--security-opt、--gpus/--device/
  --runtime、--privileged，只报旗标名不回显值，
  --network none 同向放行）。tools 后端分发透传生效
  声明（flag 固定 local 只借解析、后端赢过 --sandbox
  语义不变，ctx.sandbox 未设仍认 NYRA_SANDBOX_POLICY）；
  注入后端（ctx.backend）能力未知，显式限制声明按
  none 校验拒绝。显式声明在 ssh 上必然 fail-closed。
- 残余：AppContainer/GPU 设备策略未做、Windows 真机
  未验、真 docker/真 ssh 未验（注入 runner 守卫 6 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。

### 第 158 批（2026-12-17）：代码图谱动态导入 + paths 别名

- **审计**：144 批残余「动态导入与 tsconfig paths 别名解析
  未做」——`import("./lazy.ts")`/`require(...)` 不进导入边，
  `@/util` 别名一律记外部包，importersOf/unresolvedImports
  对懒加载与别名仓库系统性漏报。
- **落地**：codeGraph 动态边（字面量 import()/require() 登记
  dynamic、解构/赋值本地名入引用面；关键词位置用剥离文本
  核对，注释/字符串/成员调用/模板插值不误报）；
  pathAliases 按 tsconfig 口径解析（精确优先、通配最长
  前缀、多目标候选逐个试、别名命中不记外部、逃出索引根
  不猜）；validatePathAliases 形状校验（模式至多一个 *、
  目标非空无绝对/反斜杠）；parseTsconfigPaths 容忍注释/
  尾逗号、baseUrl 并入、坏 JSON 明示拒绝；inspect code
  自动读根目录 tsconfig.json（软链不读）并明示别名条数与
  未解析导入；importersOf/unresolvedImports 带 dynamic
  标记，状态往返带 pathAliases 并复核。
- 残余：tsconfig extends 链/project references、非字面量
  动态导入、跨语言、落盘增量监听、工具/网关接线未做
  （本地假仓库守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 159 批（2026-12-17）：tsconfig extends 链 paths 继承

- **审计**：158 批残余「tsconfig extends 链未做」——根
  tsconfig 只 extends 父配置时别名全漏，inspect code 把
  别名导入误报未解析；parseTsconfigPaths 静默忽略 extends。
- **落地**：parseTsconfigPathsWithExtends 沿相对 extends
  链继承 paths/baseUrl（口径同 TS：各取链上最近定义、子
  paths 整表替换不逐条合并、extends 数组后者优先、相对
  路径按声明文件目录解析）；包名 extends、成环、超 10 层、
  解析不到、坏形状明示拒绝；parseTsconfigPaths 带 extends
  明示拒绝不静默漏父别名。inspect code 沿根内相对 extends
  解析（拒软链与逃出根目录、可省 .json 后缀）。
- 残余：project references、包名 extends（node_modules
  解析）、非字面量动态导入、跨语言、落盘增量监听、工具/
  网关接线未做（本地假仓库守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 160 批（2026-12-17）：tsconfig 包名 extends 沿 node_modules 解析

- **审计**：159 批残余「包名 extends（node_modules 解析）
  未做」——`extends: "@tsconfig/node20"` 一类共享配置明示
  拒绝，inspect code 对用共享 base 的仓库整表别名漏报。
- **落地**：codeGraph 相对与包名 extends 都交解析器定位
  （绝对路径/反斜杠/包名含 `..` 或空段明示拒绝，环/超深/
  解析不到口径不变）；inspect code 包名沿声明目录向上逐级
  node_modules 查找（不越根、裸包名认 tsconfig.json、子
  路径可省 .json、包内再 extends 相对链照常），路径中间
  段软链（如 pnpm 包目录链接）拒绝不跟随，缺包明示解析
  不到不静默当无别名。docs/code-graph.md 同步。
- 残余：project references、package.json exports/tsconfig
  字段解析、pnpm 软链布局、非字面量动态导入、跨语言、
  落盘增量监听、工具/网关接线未做（本地假仓库守卫 6 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 161 批（2026-12-17）：tsconfig project references 别名合并

- **审计**：160 批残余「project references 未做」——monorepo
  根 tsconfig 只写 references、paths 在各子项目时，inspect code
  别名整表漏报、子项目导入误报未解析。
- **落地**：codeGraph 新增 `parseTsconfigPathsWithReferences`
  沿 references 递归合并 paths（本项目优先、声明序、嵌套紧随
  父、菱形只收一次；同 pattern 先到者赢不覆盖，统一索引只有
  一个别名表冲突不猜；成环/超 10 层/项目总数超 50/单配置引用
  超 50/坏形状/解析不到明示拒绝；子项目自身仍沿 extends 链，
  目标相对子项目目录）。inspect code references path 可指子
  项目目录（认 tsconfig.json）或配置 文件本身，限根内、拒软链
  （含中间段）、缺失明示；extends 与 references 共用候选读取。
  docs/code-graph.md 同步。
- 残余：package.json exports/tsconfig 字段解析、pnpm 软链
  布局、非字面量动态导入、跨语言、落盘增量监听、工具/网关
  接线未做（本地假仓库守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 162 批（2026-12-17）：文件批处理跨盘复制校验

- **审计**：146 批残余「跨盘复制校验未做」——executePlan
  遇 EXDEV 直接明示失败，归档/隔离到另一块盘整单做不了，
  只能机主手工搬、绕开计划复核。
- **落地**：EXDEV（或 opts.forceCopyVerify 强制）走
  copyVerifiedMove：复制到目标目录独占临时文件（0600
  起步）、fsync 后哈希与源对账、一致才 rename 落位并按
  源权限位、最后删源；任一步失败清临时文件且源不动，
  落位后删源失败明示两处都在不假装完成；目标被占不覆盖
  口径不变，detail 明示走了复制校验。docs/file-batch.md
  同步。本机同盘无法真触发 EXDEV，守卫以 forceCopyVerify
  覆盖共用复制路径，EXDEV 分支只做错误码分流。
- 残余：CLI/工具/网关接线、真删与回收站、内容级近似
  去重未做（本地假文件守卫 5 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 163 批（2026-12-17）：内容级近似去重（文本）

- **审计**：146/162 批残余「内容级近似去重未做」——
  findDuplicates 只认字节完全相同，改了几处词的副本
  （文档 v1/v2、导出两份）查不出来。
- **落地**：fileBatch 新增 findNearDuplicates：文本
  规范化分词（小写、字母数字串、CJK 单字）→ 4 词
  shingle 集合 → Jaccard 相似度（默认阈值 0.8，非法
  阈值拒绝）；倒排索引只比对共享 shingle 候选对、
  大小比剪枝；字节完全相同标 exact；并查集并组，
  链式并组组内最低相似度明示。有界：参与 ≤2000
  文件、单文件 ≤1MiB，过大/含 NUL 疑似二进制/空/
  词数不足进 skipped 明示不静默。只报告分组不出
  处置计划（近似≠可删），previewNearDuplicatesMarkdown
  出报告。docs/file-batch.md 同步。
- 残余：CLI/工具/网关接线、真删与回收站、二进制/
  图片相似未做（本地假文件守卫 5 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 164 批（2026-12-17）：inspect files --near 只读接线

- **审计**：163 批残余「CLI/工具/网关接线未做」——
  findNearDuplicates 只有核心函数，机主在 CLI 里
  跑不了近似去重报告。
- **落地**：`nyra inspect files <dir> [--prefix <p>]
  [--near [--threshold <0..1>]]`：扫描 + 重复组 +
  可选重命名 dry-run 后附近似去重报告，只读不
  处置；--threshold 须与 --near 同用，非数字/越界
  明示拒绝；inspectFiles 旧字符串 prefix 签名保留。
  docs/file-batch.md、docs/COMMANDS.md 同步。
- 残余：工具/网关接线、真删与回收站、二进制/图片
  相似未做（本地假文件守卫 3 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 165 批（2026-12-17）：二进制近似去重 + inspect --binary

- **审计**：163/164 批残余「二进制/图片相似未做」——
  文本近似只认词 shingle，含 NUL 的二进制改几处
  字节查不出来。
- **落地**：fileBatch 新增 findBinaryNearDuplicates：
  8 字节 shingle FNV 哈希集合 Jaccard（默认阈值
  0.8、非法拒绝），倒排索引候选对+大小比剪枝，
  窗口过多加大步长采样，字节完全相同标 exact，
  并组逻辑与文本版共用 groupNearPairs；有界参与
  ≤2000、单文件 64B..8MiB，过小/过大进 skipped
  明示；只报告不出处置计划。inspect files 新增
  --binary 只读报告，--threshold 可与 --near 或
  --binary 同用。docs/file-batch.md、docs/COMMANDS.md
  同步。
- 残余：工具/网关接线、真删与回收站、图片感知
  哈希相似未做（字节比对非感知哈希，重编码/缩放
  查不出来，本地假文件守卫 4 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

### 第 166 批（2026-12-17）：DOCX/PPTX 跨 run 替换 + PPTX 备注

- **审计**：131/141 批残余「跨 run 替换、PPTX 备注未做」——
  真文件里一个词常被拆在多个 run（拼写检查/格式切换），
  单个文本节点内替换系统性命中不到；演讲者备注读不到也
  改不了。
- **落地**：officeEdit 新增 replaceAcrossRuns：按段落拼接
  全部文本节点找命中，跨 run 时新文本进首个命中 run
  （保留其格式）、中间 run 清空、末 run 只留命中后后缀，
  同段多处逐处不重叠替换，首尾空格补 xml:space=preserve；
  DOCX/PPTX 替换统一走此口径，跨段落找不到明示报错
  （行为变化：131 批守卫跨 run 明示失败断言同步更新）。
  PPTX 备注：slide rels 的 notesSlide 目标相对规范化
  （外部目标/逃出 ppt//目标不存在一律 null 不猜），
  inspect 的 slides[] 带 notes/notesPart，inspect 只读面
  展示备注段落；PptxReplace 新增 inNotes 定点改备注
  （可限页码，无备注明示报错）。docs/office.md 同步。
- 残余：PPTX 母版文本、图表数据改、DOCX 页眉页脚/批注
  修订、PDF OCR/版面/表格/ToUnicode、工具/网关写面接线、
  真 Office/WPS 验证未做（本地假文件守卫 5 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 167 批（2026-12-17）：DOCX 页眉/页脚/批注

- **审计**：166 批残余「DOCX 页眉页脚/批注修订未做」——
  inspect 只读正文段落，页眉页脚与批注读不到也改不了；
  另发现 editOfficeFile 的 PPTX 备注替换复核只查幻灯片
  正文，备注改对了也会误报复核失败。
- **落地**：docxAuxParts 按 document rels 类型定位页眉/
  页脚/批注部件（目标相对 word/ 规范化，外部/逃出 word//
  不存在丢弃不猜；无 rels 退回 word/headerN.xml 等惯例
  命名）；inspect 带 headers/footers/comments（批注 id/
  作者/日期/段落），inspect 只读面展示；DocxReplace.scope
  可选 headers/footers/comments/all（默认 body 只改正文，
  无部件/找不到明示报错，跨 run 口径同 166 批）；另存
  复核覆盖正文+页眉+页脚+批注，PPTX 复核按 inNotes 查
  备注。docs/office.md 同步。
- 残余：PPTX 母版文本、图表数据改、DOCX 修订痕迹
  （w:ins/w:del 接受拒绝）、PDF OCR/版面/表格/ToUnicode、
  工具/网关写面接线、真 Office/WPS 验证未做（本地假文件
  守卫 6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 168 批（2026-12-17）：DOCX 修订痕迹接受/拒绝

- **审计**：167 批残余「DOCX 修订痕迹（w:ins/w:del 接受拒绝）
  未做」——inspect 段落只拼 w:t，被删文本与修订作者读不到，
  接受/拒绝只能靠人肉在 Word 里点。
- **落地**：officeEdit 新增 scanRevisionSpans（同名嵌套按栈
  配对、只回顶层、自闭合标记单独计数、标签不配平明示抛错）
  与 docxRevisions 清单（正文+页眉/页脚/批注，嵌套逐条，
  id/作者/日期/部件/文本）；inspect 带 revisions 且只读面
  展示。resolveDocxRevisionsBuffer 接受/拒绝：接受=插入去壳
  保留、删除整段移除；拒绝=插入整段移除、删除去壳且
  w:delText 转回 w:t；可按 author 过滤（非目标作者保留壳、
  内层逐层判定），段落标记等自闭合标记不处理并计数明示，
  无可处理修订明示报错。editOfficeFile 新增 docx-revisions
  另存复核（新文件无残留目标修订、原件哈希未变）。
  docs/office.md 同步。
- 残余：PPTX 母版文本、图表数据改、格式修订（w:rPrChange
  等）与移动修订（w:moveFrom/moveTo）、脚注/尾注部件修订、
  PDF OCR/版面/表格/ToUnicode、工具/网关写面接线、真
  Office/WPS 验证未做（本地假文件守卫 6 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 169 批（2026-12-17）：DOCX 脚注/尾注

- **审计**：168 批残余「脚注/尾注部件修订未做」——inspect
  只读正文/页眉/页脚/批注，脚注/尾注读不到改不了，其内
  修订痕迹也不进清单、接受/拒绝漏处理。
- **落地**：docxAuxParts 扩 footnotes/endnotes（document
  rels 类型定位，外部/逃出 word//不存在不猜，无 rels 退回
  word/footnotes.xml、word/endnotes.xml 惯例命名）；
  inspect 带 footnotes/endnotes 清单（逐条 id/type/段落，
  分隔线等特殊注如实列出不隐藏），inspect 只读面同步展示；
  DocxReplace.scope 新增 footnotes/endnotes（all 一并覆盖，
  无对应部件明示报错）；脚注/尾注内 w:ins/w:del 进
  revisions 清单且 resolveDocxRevisionsBuffer 一并处理；
  editOfficeFile 另存复核覆盖脚注/尾注范围。
  docs/office.md 同步。
- 残余：PPTX 母版文本、图表数据改、格式修订（w:rPrChange
  等）与移动修订（w:moveFrom/moveTo）、PDF OCR/版面/表格/
  ToUnicode、工具/网关写面接线、真 Office/WPS 验证未做
  （本地假文件守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 170 批（2026-12-17）：PPTX 母版/版式文本

- **审计**：169 批残余「PPTX 母版文本未做」——inspect 只读
  各页正文与备注，母版页脚/版式占位文本读不到也改不了，
  换公司名一类全册替换漏母版。
- **落地**：pptxMasterParts 按 slideMasters/slideLayouts
  惯例命名数值序定位（无部件为空不猜）；inspect 带
  masters 清单（part/kind/段落），inspect 只读面同步展示；
  PptxReplace.scope 新增 masters/layouts/all（默认 slides
  只改正文、notes 同 inNotes；母版/版式不可限页码、无部件
  明示报错、与 inNotes 冲突明示报错），editOfficeFile
  另存复核覆盖各范围。docs/office.md 同步。
- 残余：图表数据改、格式修订（w:rPrChange 等）与移动修订
  （w:moveFrom/moveTo）、PDF OCR/版面/表格/ToUnicode、
  工具/网关写面接线、真 Office/WPS 验证未做
  （本地假文件守卫 5 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 171 批（2026-12-17）：图表缓存数据改

- **审计**：170 批残余「图表数据改未做」——inspect 不读
  chartN.xml，系列名/类别/数值缓存读不到也改不了，
  换数只能开 Office 手改。
- **落地**：chartPartNames 按 word/xl/ppt 下
  charts/chartN.xml 数值序定位；inspect 带 charts 清单
  （逐系列名/类别/数值缓存、缺位 null 明示），inspect
  只读面同步展示。editChartBuffer 定点改系列名/类别/
  数值缓存点（系列按序号或名、多图表须 part 指明、
  点位不存在/数值非有限明示报错不新增），
  editOfficeFile 新增 chart-data 另存复核。只改 c:v
  缓存，不改数据源引用（c:f）与嵌入工作簿，刷新数据
  可能被源数据覆盖，detail 明示。docs/office.md 同步。
- 残余：格式修订（w:rPrChange 等）与移动修订
  （w:moveFrom/moveTo）、PDF OCR/版面/表格/ToUnicode、
  工具/网关写面接线、真 Office/WPS 验证未做
  （本地假文件守卫 4 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 172 批（2026-12-17）：DOCX 格式/移动修订

- **审计**：171 批残余「格式修订与移动修订未做」——inspect
  修订清单只有插入/删除，`w:moveFrom`/`w:moveTo` 与
  `*PrChange` 读不到，接受/拒绝漏处理还会留下范围标记。
- **落地**：scanRevisionSpans 扩 moveFrom/moveTo（移出同
  删除、移入同插入，delText/moveFromText 拒绝时转回 w:t，
  moveToText 接受时转回 w:t，moveFrom/moveTo 范围标记随
  处理移除、作者过滤同口径）；格式修订七类变更标签
  （rPr/pPr/sectPr/tblPr/trPr/tcPr/tblGrid Change）进
  revisions 清单（kind=format、text=标签名），接受删变更
  元素保留现属性、拒绝整段父属性换回旧快照（无快照删
  父属性、快照形状不对/父属性定位不到明示报错）；无修订
  报错文案去掉「内容级」限定（batch168 断言同步）。
  inspect 只读面标签同步。docs/office.md 同步。
- 残余：单元格插入/删除/合并修订（w:cellIns 等）、编号/
  样式表级修订、PDF OCR/版面/表格/ToUnicode、工具/网关
  写面接线、真 Office/WPS 验证未做（本地假文件守卫 6 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 173 批（2026-12-17）：PDF ToUnicode CMap 解码

- **审计**：172 批残余「PDF ToUnicode 未做」——pdfText 遇
  ToUnicode 只警告不解析，自定义编码中文 PDF 抽出乱码；
  knowledge 早有 CMap 解析但 pdfText 拉它会拖入整个知识库。
- **落地**：CMap 解析（bfchar/bfrange 含数组式、码长推断、
  bfrange 宽度封顶）抽到零依赖叶模块 `src/pdfCmap.ts`，
  knowledge 改 import 并再导出 `parseToUnicodeCMap` 保旧
  路径（守卫断言同一函数）。pdfText 按 Resources 字体名→
  字体对象→`/ToUnicode` 引用定位映射，内容流跟踪 `Tf`
  当前字体，十六进制/字面量/TJ 串按 CMap 解码，结果带
  `toUnicodeCmaps` 解析数；CMap 字体下 ASCII 串回退原文，
  映射不到且非 ASCII 的串跳过并计数警告、不返回乱码；
  有 ToUnicode 但定位不到字体名映射明示警告。内容流
  inflate 加输出上限。docs/office.md 同步。
- 残余：单元格插入/删除/合并修订（w:cellIns 等）、编号/
  样式表级修订、PDF OCR/版面/表格、压缩对象流（字体映射
  在对象流里时定位不到、已明示警告）、/Differences 自定义
  编码、工具/网关写面接线、真 Office/WPS 验证未做
  （本地假文件守卫 5 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 174 批（2026-12-17）：PDF /Differences 自定义编码

- **审计**：173 批残余「/Differences 自定义编码未做」——无
  ToUnicode 的简单字体靠 Encoding Differences 把码映射到
  字形名，pdfText 此前按 latin1 直读、自定义编码抽出乱码。
- **落地**：字体 `/Encoding` 内联 dict（配平取段）或引用对象
  里的 Differences 数组解析（整数设码、字形名依次占码、码
  0..255、名字数有界、坏形状返回 null 不猜，PDF 名 #xx 转义
  还原）；字形名按 uniXXXX（可多组）/uXXXXX/单字/常用名表
  （标点/数字/货币/连字/希腊/箭头等确定映射）解 Unicode，
  变体后缀取基名。解码优先级 ToUnicode > Differences >
  latin1 回退；未知字形名占码跳过计数、不回退 ASCII 冒充；
  码不在表内可打印 ASCII 回退原文。结果带
  `differencesEncodings` 数，无字体名映射明示警告；
  batch173 警告文案断言同步。docs/office.md 同步。
- 残余：单元格插入/删除/合并修订（w:cellIns 等）、编号/
  样式表级修订、PDF OCR/版面/表格、压缩对象流（字体映射
  在对象流里时定位不到、已明示警告）、字形名表外长尾
  （Adobe 全表未收）、工具/网关写面接线、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 6 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 175 批（2026-12-17）：DOCX 单元格修订

- **审计**：174 批残余「单元格插入/删除/合并修订未做」——
  inspect 修订清单不含 tcPr 内 w:cellIns/w:cellDel/
  w:cellMerge，接受/拒绝漏处理、标记残留。
- **落地**：scanCellRevisions 定位标记所在 w:tc（栈配对、
  嵌套表格取最近一层、非自闭合明示抛错），revisions 清单
  新增 cell-insert/cell-delete/cell-merge（含作者/日期/
  所在格文本，合并带 val）；接受插入/拒绝删除/合并只删
  标记留格，拒绝插入/接受删除整格移除（格内其余修订随之
  消失不计数，找不到 w:tc 明示抛错），单元格先于内容/格式
  修订处理；合并拒绝只删标记、gridSpan/vMerge 合并结构
  不还原，detail 明示。作者过滤同口径，inspect 只读面
  标签同步，docs/office.md 同步。
- 残余：编号/样式表级修订、PDF OCR/版面/表格、压缩对象流
  （字体映射在对象流里时定位不到、已明示警告）、字形名表外
  长尾（Adobe 全表未收）、工具/网关写面接线、真 Office/WPS
  与真 PDF 语料验证未做（本地假文件守卫 6 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 176 批（2026-12-17）：DOCX 样式表/编号与部件内修订

- **审计**：175 批残余「编号/样式表级修订未做」——inspect
  不读 styles.xml/numbering.xml，样式与编号定义读不到，
  两部件内的内容/格式修订不进清单、接受/拒绝漏处理。
- **落地**：docxAuxParts 扩 styles/numbering（document rels
  类型定位，外部/逃出 word//不存在不猜，无 rels 退回
  word/styles.xml、word/numbering.xml）；inspect 带 styles
  清单（styleId/type/name/basedOn/default，latentStyles
  潜在样式不冒充已定义、缺失字段 null 明示）与 numbering
  清单（abstractNum 定义级数、num 实例引用的
  abstractNumId），inspect 只读面同步展示；样式/编号部件
  进 docxRevisions 与 resolveDocxRevisionsBuffer 部件表，
  内容/格式修订清单与接受/拒绝、作者过滤、另存复核一并
  覆盖。docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式/编号定义本身的定点编辑（改名/改级数）、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 177 批（2026-12-17）：DOCX 样式/编号定义定点编辑

- **审计**：176 批残余「样式/编号定义本身的定点编辑（改名/
  改级数）未做」——inspect 能读 styles/numbering 清单，
  但样式改名、basedOn 调整、编号级别格式/文本/起始值、
  实例重映射只能人肉在 Word 里改。
- **落地**：editDocxDefinitionsBuffer 三类定点编辑——样式
  改名与 basedOn 改/移除（目标须已存在、自引用与 basedOn
  成环拒绝、缺 name/basedOn 子元素按 schema 序补上）；
  编号级别 numFmt/lvlText/start（ilvl 0..8、numFmt 词形
  与 start 范围校验、缺子元素按 schema 序补上）；编号
  实例重映射 abstractNumId（目标须已存在）。定义不存在/
  重复/无改动字段明示报错，不新增样式或编号定义；多条
  编辑顺序生效（后条看前条结果），未改部件字节原样。
  editOfficeFile 新增 docx-definitions 另存复核逐项核对，
  docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式属性（rPr/pPr）与编号级别缩进/对齐定点编辑、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 178 批（2026-12-17）：DOCX 样式属性与编号缩进/对齐定点编辑

- **审计**：177 批残余「样式属性（rPr/pPr）与编号级别缩进/对齐
  定点编辑未做」——定义编辑只到改名/basedOn 与编号
  numFmt/lvlText/start，样式粗斜字号字色、对齐段距缩进与
  编号对齐/跟随/缩进/制表位只能人肉在 Word 里改。
- **落地**：DocxDefinitionEdit 扩字段——样式 bold/italic（false
  显式关、null 移除）、fontSizeHalfPoints（2..3276）、color
  （RRGGBB/auto）、alignment（jc 词表）、spacingBefore/After、
  indentLeft/Right/FirstLine/Hanging（twips 有界、首行与悬挂
  互斥）；编号级别 alignment（lvlJc）、suffix（suff）、
  indentLeft/Hanging、tabPos（num 制表位，其余制表位保留、
  移除后空 tabs 整段删）。缺 rPr/pPr/tabs 容器按 schema 序
  补上，未点名属性原样保留，非法值明示报错；
  editOfficeFile 另存复核逐项核对属性落地，docs/office.md
  同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式字体（rFonts）/下划线/行距与编号级别 rPr
  定点编辑、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 179 批（2026-12-17）：DOCX 样式字体/下划线/行距与编号级别 rPr 定点编辑

- **审计**：178 批残余「样式字体（rFonts）/下划线/行距与编号
  级别 rPr 定点编辑未做」——定义编辑只到粗斜字号字色与对齐
  段距缩进，字体四属性、下划线、行距与编号字符属性只能
  人肉在 Word 里改。
- **落地**：rPr 字段写入抽共用助手 applyRPrFields（样式与编号
  级别同口径，校验 checkRPrFields 共用）。样式扩 fontAscii/
  fontHAnsi/fontEastAsia/fontCs（rFonts 逐属性改/移除、hint
  等未点名属性保留、属性全空删元素）、underline（w:u 词表）、
  lineSpacing/lineRule（spacing 的 line/lineRule，auto 时
  240=单倍）；编号级别扩 bold/italic/fontSizeHalfPoints/
  color 与字体四属性（lvl 的 rPr，缺容器按 schema 序补在
  pPr 之后）。非法字体名/下划线/行距明示报错，未点名属性
  原样保留；editOfficeFile 另存复核逐项核对，docs/office.md
  同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式删除线/上下标/字符间距与段落边框底纹定点
  编辑、工具/网关写面接线、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 180 批（2026-12-17）：DOCX 删除线/上下标/字符间距与段落边框底纹定点编辑

- **审计**：179 批残余「样式删除线/上下标/字符间距与段落
  边框底纹定点编辑未做」——定义编辑只到粗斜字号字色字体
  下划线与对齐段距行距缩进。
- **落地**：rPr 共用字段扩 strike/doubleStrike（false 显式
  关、null 移除）、vertAlign（superscript/subscript/baseline
  词表）、charSpacing（w:spacing，1/20 磅可负），样式与
  编号级别同口径；样式 pPr 扩 shadingFill（w:shd 填充色，
  null 整段移除）与四边边框 borderStyle（词表）/
  borderSizeEighths（0..96）/borderColor/borderSpace
  （0..31）逐字段改 top/left/bottom/right，未点名字段与
  insideH/insideV/bar 原样保留、字段全移除不留空 pBdr；
  缺容器按 schema 序补上，非法值明示报错，editOfficeFile
  另存复核逐项核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式大写/小型大写/突出显示/文字效果与段落
  keepNext/分页控制定点编辑、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫 6 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 181 批（2026-12-17）：DOCX 大写/突出显示/文字效果与段落分页控制定点编辑

- **审计**：180 批残余「样式大写/小型大写/突出显示/文字
  效果与段落 keepNext/分页控制定点编辑未做」——定义编辑
  只到删除线/上下标/字符间距与边框底纹。
- **落地**：rPr 共用字段扩 caps/smallCaps/outline/shadow/
  emboss/imprint 开关（false 显式关、null 移除）、highlight
  突出显示与 textEffect 文字动画效果（词表校验），样式与
  编号级别同口径；样式 pPr 扩 keepNext/keepLines/
  pageBreakBefore/widowControl 分页控制开关；缺容器按
  schema 序补上，非法值明示报错，editOfficeFile 另存复核
  逐项核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式隐藏/语言/东亚版式与段落大纲级别/文本方向
  定点编辑、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 182 批（2026-12-17）：DOCX 隐藏/语言/东亚版式与段落大纲级别/文本方向定点编辑

- **审计**：181 批残余「样式隐藏/语言/东亚版式与段落大纲
  级别/文本方向定点编辑未做」——定义编辑只到大写/突出
  显示/文字效果与分页控制。
- **落地**：rPr 共用字段扩 vanish/webHidden 隐藏与 rtl
  从右到左开关（false 显式关、null 移除）、lang 语言三
  属性（val/eastAsia/bidi 逐属性改/移除、标记形状校验）、
  eastAsianLayout 东亚版式（combine/combineBrackets 词表/
  vert 逐属性改/移除），样式与编号级别同口径；样式 pPr
  扩 outlineLvl 大纲级别（0..9）与 bidi 段落方向开关；
  缺容器按 schema 序补上，非法值明示报错，editOfficeFile
  另存复核逐项核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式字符缩放/位置偏移/着重号与段落文本对齐/
  制表位定点编辑、工具/网关写面接线、真 Office/WPS 与真
  PDF 语料验证未做（本地假文件守卫 7 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 183 批（2026-12-18）：DOCX 字符缩放/位置偏移/着重号与段落文本对齐/制表位定点编辑

- **审计**：182 批残余「样式字符缩放/位置偏移/着重号与段落
  文本对齐/制表位定点编辑未做」——定义编辑只到隐藏/语言/
  东亚版式与大纲级别/文本方向。
- **落地**：rPr 共用字段扩 charScalePercent 字符缩放
  （w:w，1..600）、positionHalfPoints 位置偏移（w:position
  半磅可负）、emphasis 着重号（w:em 词表），样式与编号级别
  同口径；样式 pPr 扩 textAlignment 文本垂直对齐（词表）与
  tabStops 制表位整表替换（DocxTabStop 数组按 posTwips 升序
  写入、对齐/前导符词表校验、位置重复拒绝、null 或空数组
  移除全部制表位，不逐个合并）；缺容器按 schema 序补上，
  非法值明示报错，editOfficeFile 另存复核逐项核对，
  docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式字距调整/合字/数字形式与段落自动间距/避头尾
  定点编辑、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 184 批（2026-12-18）：DOCX 字距调整/合字/数字形式与段落自动间距/避头尾定点编辑

- **审计**：183 批残余「样式字距调整/合字/数字形式与段落
  自动间距/避头尾定点编辑未做」——定义编辑只到字符缩放/
  位置偏移/着重号与文本对齐/制表位。
- **落地**：rPr 共用字段扩 kernHalfPoints 字距调整阈值
  （w:kern 半磅 0..3276）与 w14 扩展 ligatures 合字
  （none/standard/…/all 词表）、numForm 数字形式
  （default/lining/oldStyle）、numSpacing 数字间距
  （default/proportional/tabular）、contextualAlternates
  上下文替代开关，样式与编号级别同口径；写入 w14 元素时
  部件根元素缺 xmlns:w14/xmlns:mc/mc:Ignorable 声明自动
  补上（已有 Ignorable 追加 w14 不覆盖，只移除不补）；
  样式 pPr 扩 autoSpaceDE/autoSpaceDN 自动间距、kinsoku
  避头尾、overflowPunct 标点溢出、topLinePunct 行首标点
  压缩开关（false 显式关、null 移除）；缺容器按 schema 序
  补上，非法值明示报错，editOfficeFile 另存复核逐项核对，
  docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式风格集/字符变体与段落对齐网格/断字控制
  定点编辑、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 185 批（2026-12-18）：DOCX 风格集/字符变体与段落对齐网格/断字控制定点编辑

- **审计**：184 批残余「样式风格集/字符变体与段落对齐网格/
  断字控制定点编辑未做」——定义编辑只到合字/数字形式与
  自动间距/避头尾。
- **落地**：rPr 共用字段扩 stylisticSets 风格集/字符变体
  （w14:stylisticSets，OpenType ss01..ss20 编号数组 1..20、
  不重复、升序写入，空数组/越界/重复明示拒绝，null 移除），
  样式与编号级别同口径，写入补 w14/mc 命名空间声明口径同
  184 批；样式 pPr 扩 snapToGrid 对齐文档网格、
  adjustRightInd 自动调整右缩进、suppressAutoHyphens 抑制
  自动断字、wordWrap 允许西文在词中间换行开关（false 显式
  关、null 移除），按 schema 序写入；缺容器按 schema 序
  补上，非法值明示报错，editOfficeFile 另存复核逐项核对，
  docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式其余 rPr/pPr 长尾（fitText/noProof/specVanish
  与段落 contextualSpacing/mirrorIndents/suppressOverlap/
  framePr 等）定点编辑、工具/网关写面接线、真 Office/WPS
  与真 PDF 语料验证未做（本地假文件守卫 6 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 186 批（2026-12-18）：DOCX 免拼写检查/特殊隐藏/文字适配宽度与段落同样式间距/镜像缩进/抑制重叠定点编辑

- **审计**：185 批残余「样式其余 rPr/pPr 长尾（fitText/
  noProof/specVanish 与段落 contextualSpacing/
  mirrorIndents/suppressOverlap/framePr 等）定点编辑未做」
  ——定义编辑只到风格集与对齐网格/断字控制。
- **落地**：rPr 共用字段扩 noProof 免拼写检查、specVanish
  特殊隐藏开关（false 显式关、null 移除）与 fitTextTwips
  文字适配宽度（w:fitText 的 w:val twips 0..31680、已有
  w:id 保留、null 移除），样式与编号级别同口径；样式 pPr
  扩 contextualSpacing 同样式段落间不加间距、mirrorIndents
  镜像缩进、suppressOverlap 抑制文本框重叠开关（false
  显式关、null 移除），按 schema 序写入 ind 与 jc 之间；
  缺容器按 schema 序补上，非法值明示报错，editOfficeFile
  另存复核逐项核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式其余 rPr/pPr 长尾（段落 framePr 文本框/
  suppressLineNumbers 与字符 oMath/cs 等）定点编辑、工具/
  网关写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 187 批（2026-12-18）：DOCX 复杂文种粗/斜/字号/标记、公式标记与段落抑制行号/文本框定点编辑

- **审计**：186 批残余「样式其余 rPr/pPr 长尾（段落 framePr
  文本框/suppressLineNumbers 与字符 oMath/cs 等）定点编辑
  未做」——定义编辑只到免拼写检查/文字适配宽度与同样式
  间距/镜像缩进/抑制重叠。
- **落地**：rPr 共用字段扩 boldCs/italicCs/
  fontSizeCsHalfPoints 复杂文种粗/斜/字号（w:bCs/w:iCs/
  w:szCs，字号半磅 2..3276）、complexScript 复杂文种标记
  （w:cs）、oMath 公式标记（false 显式关、null 移除），
  样式与编号级别同口径、按 schema 序写入；样式 pPr 扩
  suppressLineNumbers 抑制行号开关与 framePr 文本框逐
  属性（DocxFramePr：dropCap/lines/wrap/vAnchor/hAnchor/
  x/y/xAlign/yAlign/宽高/heightRule/hSpace/vSpace/
  anchorLock，词表与范围校验、未点名属性保留、属性全空
  不留空元素，null 整段移除、空对象拒绝）；缺容器按
  schema 序补上，非法值明示报错，editOfficeFile 另存复核
  逐项核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式其余 rPr/pPr 长尾（段落 numPr/sectPr 与字符
  rStyle/bdr/shd 等）定点编辑、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫 6 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 188 批（2026-12-18）：DOCX 字符样式引用/字符边框/字符底纹与段落编号引用/节属性定点编辑

- **审计**：187 批残余「样式其余 rPr/pPr 长尾（段落
  numPr/sectPr 与字符 rStyle/bdr/shd 等）定点编辑未做」。
- **落地**：rPr 共用字段扩 runStyle 字符样式引用
  （w:rStyle，排 rPr 首位、null 移除）、字符边框
  charBorderStyle/charBorderSizeEighths/charBorderColor/
  charBorderSpace（w:bdr 逐属性改、null 移除该属性、属性
  全空不留空元素）、charShadingFill 字符底纹（w:shd，
  null 移除），样式与编号级别同口径；样式 pPr 扩 numPr
  编号引用（DocxNumPr：ilvl 0..8/numId，0 表示取消编号，
  逐字段 null 移除、字段全空不留空元素，整表 null 移除、
  空对象拒绝）与 sectPr 节属性（DocxSectPr：type 词表/
  页面宽高/方向/七边距/分栏数与栏距/titlePg 逐字段改，
  未点名字段与页眉页脚引用等其余子元素保留，字段全空
  不留空元素，null 整段移除、空对象拒绝）；缺容器按
  schema 序补上，非法值明示报错，editOfficeFile 另存
  复核逐项核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式其余 rPr/pPr 长尾（段落 pStyle/divId/cnfStyle
  与字符 snapToGrid 等）定点编辑、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫 6 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 189 批（2026-12-18）：DOCX 段落样式引用/网页块/条件格式与字符对齐网格定点编辑

- **审计**：188 批残余「样式其余 rPr/pPr 长尾（段落
  pStyle/divId/cnfStyle 与字符 snapToGrid 等）定点编辑
  未做」。
- **落地**：样式 pPr 扩 paragraphStyle 段落样式引用
  （w:pStyle，排 pPr 首位、null 移除）、divId 网页块标识
  （w:divId 整数 0..2147483647、null 移除）、cnfStyle
  条件格式位掩码（w:cnfStyle 12 位 0/1、null 移除），
  排 outlineLvl 后；rPr 共用字段扩 charSnapToGrid 字符
  对齐文档网格（w:snapToGrid，false 显式关、null 移除），
  样式与编号级别同口径、排 noProof 后；缺容器按 schema
  序补上，非法值明示报错，editOfficeFile 另存复核逐项
  核对，docs/office.md 同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、样式其余 rPr/pPr 长尾（段落 textboxTightWrap/
  adjustRightInd 已有等）与表格样式 tblPr/tcPr 定点编辑、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证
  未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 190 批（2026-12-18）：DOCX 表格样式 tblPr/单元格样式 tcPr 定点编辑

- **审计**：189 批残余「表格样式 tblPr/tcPr 定点编辑未做」
  ——样式定义编辑只到 rPr/pPr，表格宽度/边框/外观与单元格
  宽度/边距/垂直对齐只能人肉在 Word 里改。
- **落地**：样式增 tblPr（DocxTblPr：宽度与类型/对齐/缩进/
  单元格间距/布局/底纹/六边边框/单元格边距/带状行列/
  方向/重叠/tblLook 外观六开关且 w:val 位掩码同步、未点名
  位保留/标题/说明逐字段改，null 移除该字段、整表 null
  移除）与 tcPr（DocxTcPr：宽度与类型/跨列/底纹/六边
  边框/边距/垂直对齐/不换行/适配文字/隐藏标记/文字方向
  逐字段改，null 移除该字段、整表 null 移除）；未点名字段
  与边框 start/end 等其余边保留，缺容器按 schema 序补在
  pPr/rPr 之后（tblPr 在 tcPr 前），边距四边按
  top/start/left/bottom/end/right 序；setWValChild 插入定位
  扩配对容器（textDirection 排 tcMar 后不乱序）；非法值
  明示报错，editOfficeFile 另存复核逐项核对，docs/office.md
  同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、表格行样式 trPr 与条件表格样式 tblStylePr
  定点编辑、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 191 批（2026-12-18）：DOCX 表格行样式 trPr 与条件表格样式 tblStylePr 定点编辑

- **审计**：190 批残余「表格行样式 trPr 与条件表格样式
  tblStylePr 定点编辑未做」——样式定义编辑只到 tblPr/tcPr，
  行高/重复标题行与首行/带状行等条件格式只能人肉在 Word
  里改；且样式级子段编辑按首个同名子段命中，样式级无
  pPr/rPr/tblPr/tcPr 而条件段有时会误改条件段内同名子段。
- **落地**：样式增 trPr（DocxTrPr：行高与规则
  auto/atLeast/exact/不跨页断行/重复标题行/隐藏行/对齐/
  单元格间距/行首行尾跳格逐字段改，null 移除该字段、整表
  null 移除，未点名的 cnfStyle/divId/wBefore/wAfter/ins/del
  保留）与 tblStylePr（DocxTblStylePr 按 type 定位
  wholeTable/band1Horz/band2Horz/band1Vert/band2Vert/
  firstRow/lastRow/firstCol/lastCol/neCell/nwCell/seCell/
  swCell，改 pPr 对齐、rPr 粗斜字号字色与嵌套
  tblPr/trPr/tcPr 子段；不存在新建一段追加样式末尾，
  remove=true 移除整段且不存在明示报错、与改字段互斥，
  同 type 重复段拒绝猜改，改后段内为空整段移除不留空壳，
  其余 type 段原样保留）；tblPr/tcPr 内部应用抽共用
  applyTblPrInner/applyTcPrInner 与 applyTableSection，
  样式级与条件段内同口径；样式级编辑先切出 tblStylePr
  尾段单独改、最后拼回，复核读取样式级子段亦只认条件段
  之前的部分，不误改/误读条件段内同名子段；非法值明示
  报错，editOfficeFile 另存复核逐项核对，docs/office.md
  同步。
- 残余：PDF OCR/版面/表格、压缩对象流（字体映射在对象流
  里时定位不到、已明示警告）、字形名表外长尾（Adobe 全表
  未收）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 192 批（2026-12-18）：PDF 压缩对象流 /ObjStm 展开

- **审计**：191 批残余「压缩对象流（字体映射在对象流里时
  定位不到）」——现代 PDF 常把字体/Resources/页/信息等非流
  对象压进 /ObjStm，pdfText 此前只扫普通对象，字体名映射、
  页数、标题/作者系统性漏读，只剩警告。
- **落地**：collectPdfObjects 收集普通对象后展开 ObjStm
  （/N 对「对象号 偏移」+ /First 正文区，偏移单调/越界/
  头令牌数校验）；展开对象与普通对象同口径参与 ToUnicode/
  Differences 字体定位、页数（只数对象 dict 的 /Type /Page，
  回退 /Pages /Count）与标题/作者（只认对象 dict，字面量与
  十六进制 UTF-16BE 都认，不认内容流同名字面量）；结果带
  objectStreams/compressedObjects/objectStreamFailures 计数，
  形状/过滤器（只认无过滤或 FlateDecode，Predictor 非 1
  拒绝）/上限（单流 10000、全文 20000）不合整流不展开并
  明示警告，不部分展开冒充完整；同号对象按文件位置后到者
  胜（增量更新近似，无 xref 不猜世代）；内容流扫描跳过
  ObjStm/XRef 流，正文里的 Tj 字面量不冒充页面文本；
  docs/office.md 同步。
- 残余：PDF OCR/版面/表格、xref 流对象定位（仍靠全文件
  扫描普通对象+ObjStm 展开，不解析 xref 表）、字形名表外
  长尾（Adobe 全表未收）、工具/网关写面接线、真 Office/WPS
  与真 PDF 语料验证未做（本地假文件守卫 6 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 193 批（2026-12-18）：PDF xref 表/流权威定位

- **审计**：192 批残余「xref 流对象定位（仍靠全文件扫描普通
  对象+ObjStm 展开，不解析 xref 表）」——增量更新后被删除
  （free 条目）或被新世代取代的旧对象仍被扫描读到，旧内容
  流/旧页/旧标题冒充现行，未登记的游离对象也混进来。
- **落地**：parseXrefChain 沿 startxref 解析 xref 链（xref
  表子段、xref 流 /W//Index/FlateDecode + PNG 10-15/TIFF 2
  predictor、/Prev 向旧、混合文件 /XRefStm 补充不覆盖主表；
  段数 32/条目 100 万上限，成环明示）；collectPdfObjects
  先扫全部出现并展开 ObjStm，有可用 xref 时按条目选现行
  对象（type1 认偏移+世代处出现、type2 认指定 ObjStm 现行
  出现展开的第 field3 个、free 与未登记排除），内容流只读
  选中对象，trailer /Info 定位标题/作者；结果带
  xrefSections/xrefEntries/xrefFreeEntries/xrefMismatches
  计数，ObjStm 计数只认选中对象；xref 缺失走旧扫描口径，
  首段坏/条目全对不上回退全文件扫描并明示警告，链旧段坏
  明示旧段独有对象可能漏读，单条对不上计数明示不猜；
  docs/office.md 同步。
- 残余：PDF OCR/版面/表格、字形名表外长尾（Adobe 全表
  未收）、xref 偏移整体平移的损坏文件修复、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 7 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

### 第 194 批（2026-12-18）：PDF xref 偏移整体平移修复

- **审计**：193 批残余「xref 偏移整体平移的损坏文件修复」——
  文件被加前缀/截断拼接后 startxref 与条目偏移整体错位同一
  字节数，此前首段解析失败或条目全对不上只能回退全文件
  扫描，增量更新被删/被取代的旧对象又冒充现行；且文件头
  正则锚定行首，加前缀的 PDF 直接被拒。
- **落地**：parseXrefChain 加 shift 参数（startxref//Prev/
  XRefStm 三处段偏移一并平移），选择逻辑抽 selectByXref
  （条目偏移同加 shift 试算）；startxref 本身错位时按候选段
  位置（xref 关键字行首/XRef 流对象）与 startxref 的差逐个
  试解析+试选择，段位置对但条目整体错位时按对不上条目的
  实际出现位置与 field2 的差投票试选择；佐证口径：平移后
  新增对上 ≥2 条或全部对上才采用，单条巧合/候选互相矛盾
  不猜、维持回退扫描；结果带 xrefOffsetShift 明示平移量
  （0=未平移），修复后 free 删除/Info 定位等权威口径照常
  生效；文件头认前 1024 字节内的 %PDF-；docs/office.md
  同步。
- 残余：PDF OCR/版面/表格、字形名表外长尾（Adobe 全表
  未收）、非整体平移的 xref 损坏（逐条偏移乱写）仍回退
  扫描、工具/网关写面接线、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 195 批（2026-12-18）：PDF 文本版面行重建

- **审计**：194 批残余「PDF 版面」——Td/TD 一律换行（同行
  横向移位也断行）、Tm 绝对定位被忽略（生成器逐行 Tm 定位
  的行全部粘连）、`'`/`"` 换行落在文本之后，抽出的文本
  行结构系统性错位。
- **落地**：extractStreamText 跟踪行矩阵近似位置（Td/TD/
  Tm/T 星/TL/BT）与 Tf 字号，移动先记 pending 分隔、下一段
  非空文本前才落：纵向移位或 Tm 的 y 变化超过半个字号判
  换行，同行横向间隔超过两个字号判空格、小间隔碎片粘连，
  `'`/`"` 换行在文本之前，BT 块默认另起一行、随后 Tm 同 y
  改判空格/粘连；连续移动折叠、不产生首尾空行；TJ 段内
  间距空格口径不变；只含 `"` 算子的内容流不再被流过滤漏掉；
  结果带 layoutLineBreaks 明示插入换行数；docs/office.md
  同步。仍按绘制顺序拼接，不做分栏/表格/阅读顺序重排。
- 残余：PDF OCR/表格结构/分栏与阅读顺序、字形名表外长尾
  （Adobe 全表未收）、非整体平移的 xref 损坏仍回退扫描、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 6 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 196 批（2026-12-18）：PDF 双栏阅读顺序重排

- **审计**：195 批残余「分栏与阅读顺序」——双栏版面常按行
  交错绘制（左1 右1 左2 右2…），按绘制顺序拼左右串行，
  抽出的文本阅读顺序系统性错位。
- **落地**：extractStreamText 留片段位置，reorderTwoColumns
  证据足才重排：片段 ≥6 且位置全知、无内嵌换行，x 起点
  最大间隔 ≥ max(60, 5 倍字号) 分两簇，每簇 ≥3 片段、簇内
  x 散布 < 间隔且 ≤48，两栏 y 范围重叠且各 ≥3 个不同 y，
  绘制顺序在两栏间交错切换 ≥3 次（已是栏序不重排），栏内
  y 单调不升；重排为左栏自上而下再右栏，结果带
  layoutColumns=2 明示、layoutLineBreaks 按重排后行数计；
  docs/office.md 同步。
- 残余：PDF OCR/表格结构/三栏以上与跨页栏续排、两列表格
  与双栏几何难区分（行数多时可能按栏重排）、字形名表外
  长尾、非整体平移的 xref 损坏仍回退扫描、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 197 批（2026-12-18）：PDF 多栏（2–4 栏）阅读顺序重排

- **审计**：196 批残余「三栏以上与跨页栏续排」——双栏重排
  只认两簇，三栏报纸式版面按行交错绘制（左1 中1 右1
  左2…）仍左右串行。
- **落地**：reorderTwoColumns 泛化为 reorderColumns：x 起点
  按 ≥ max(60, 5 倍字号) 间隔切成 2–4 簇（5 簇以上不猜），
  每簇同 196 批口径（≥3 片段、散布 ≤48 且小于相邻间隔、
  ≥3 个不同 y、栏内 y 单调下行），相邻栏 y 范围须重叠，
  绘制交错切换 ≥2×栏数−1 次（栏数越多门槛越高、已是栏序
  不重排）才逐栏自上而下、栏序左→右重排，结果带
  layoutColumns=栏数明示；docs/office.md 同步。
- 残余：PDF OCR/表格结构/五栏以上与跨页栏续排、多列表格
  与多栏几何难区分（行数多时可能按栏重排）、字形名表外
  长尾、非整体平移的 xref 损坏仍回退扫描、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 198 批（2026-12-18）：PDF 带框线表格行列重建

- **审计**：197 批残余「表格结构、多列表格与多栏几何难
  区分」——带框线表格按行交错绘制时也可能被分栏重排
  按栏拼，行列关系丢失。
- **落地**：rebuildRuledTable 以描边线段（m/l 直线与 re
  矩形）为强证据：横线 ≥3 条不同 y、竖线 ≥2 条不同 x
  围出网格（列数 1–8）、横竖线互覆盖、全部片段位置
  已知无内嵌换行且落在网格内时，优先于分栏重排，按
  y 聚类成行、竖线分界定列，输出制表符分隔行（空格
  保留、同格多片段空格拼接），结果带 layoutTables
  明示、layoutLineBreaks 按行数计；docs/office.md 同步。
- 残余：PDF OCR/无框线表格/五栏以上与跨页栏续排、混排
  页（网格外有文本）整表重建、字形名表外长尾、非整体
  平移的 xref 损坏仍回退扫描、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 199 批（2026-12-18）：PDF 混排页整表重建

- **审计**：198 批残余「混排页（网格外有文本）整表重建」
  ——带标题/脚注的常见报表页因网格外有文本整表放弃，
  行列关系仍丢失。
- **落地**：rebuildRuledTable 分网格内/外片段：网格内
  ≥4 片段成表（行列口径同 198 批），网格外片段整段在
  网格上方或下方时按 y 聚类成行（同行空格拼接）拼在
  表前/表后，layoutLineBreaks 按总行数计；与网格纵向
  重叠的侧边文本阅读顺序难定，仍返回 null 不猜。
  batch198 混排断言同步更新为新口径；docs/office.md 同步。
- 残余：PDF OCR/无框线表格/五栏以上与跨页栏续排、侧边
  文本混排、字形名表外长尾、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 200 批（2026-12-18）：PDF 无框线表格重建

- **审计**：199 批残余「无框线表格」——无描边网格的表格
  此前可能被分栏重排按栏拼，行列关系丢失；短片段分栏与
  表格几何同形，门槛须高于分栏判定。
- **落地**：rebuildBorderlessTable 以行列几何为证据，次于
  带框线、优先于分栏：全部片段位置已知、无内嵌换行；
  唯一一段连续 ≥4 行多片段行（其余多片段行段 <4 行，
  三行与短文本分栏同形不认），x 起点按 ≥ max(48, 4 倍
  字号) 间隔聚成 2–8 列、每列散布 ≤12（段落缩进的栏
  散布更大不冒充），每行片段分属不同列，单元格填充率
  ≥70%、每列出现于 ≥60% 行、至少半数行占满全部列、
  单元格文本 ≤64 字（长文本栏不冒充）；输出制表符分隔
  行、空位保留，表前/表后单片段行作标题/脚注；结果带
  layoutBorderlessTables 明示，layoutTables 为两者合计。
  docs/office.md 同步。
- 残余：PDF OCR/三行以下无框线表格/五栏以上与跨页栏
  续排、侧边文本混排、字形名表外长尾、非整体平移的
  xref 损坏仍回退扫描、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 201 批（2026-12-18）：PDF 五至六栏阅读顺序重排

- **审计**：200 批残余「五栏以上分栏」——197 批分栏重排
  只认 2–4 簇，窄栏报纸/期刊式五六栏按行交错绘制仍
  左右串行。
- **落地**：reorderColumns 栏数上限 4→6；5–6 栏门槛更高，
  每栏 ≥4 片段且 ≥4 个不同 y（2–4 栏仍 ≥3），其余口径
  不变（x 大间隔切簇、散布 ≤48 且小于相邻间隔、栏内 y
  单调下行、相邻栏 y 重叠、交错切换 ≥2×栏数−1）。无框线
  表格仍优先于分栏，短单元格整齐对齐先认表不冒充栏；
  7 栏以上/任一栏不足 4 行/已是栏序不猜。docs/office.md
  同步。
- 残余：PDF OCR/三行以下无框线表格/七栏以上与跨页栏
  续排、侧边文本混排、字形名表外长尾、非整体平移的
  xref 损坏仍回退扫描、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  7 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 202 批（2026-12-18）：PDF 带框线表格侧边栏混排

- **审计**：201 批残余「侧边文本混排」——与网格纵向重叠的
  侧边文本此前整表放弃重建，常见报表页表格旁的说明栏
  一出现行列关系就丢失。
- **落地**：rebuildRuledTable 侧边文本须成栏才认：同侧
  ≥2 片段、≥2 个不同 y、x 起点散布 ≤48、与网格间隔
  ≥12（左栏按估宽 0.6 字号/字核不侵入网格），按
  标题→左栏→表→右栏→脚注拼；单个侧注、贴边、散布
  过大、左栏估宽侵入仍返回 null 不猜。docs/office.md
  同步。
- 残余：PDF OCR/三行以下无框线表格/七栏以上与跨页栏
  续排、字形名表外长尾、非整体平移的 xref 损坏仍回退
  扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 203 批（2026-12-18）：PDF 字形名长尾扩表与合字名

- **审计**：202 批残余「字形名表外长尾」——/Differences
  字形名表只有标点/数字/货币/连字/部分希腊/箭头，带音
  字母、数学符号等常见 Adobe 字形名认不出、整串跳过，
  「_」连接的合字名（如 f_f_i）也不认。
- **落地**：GLYPH_NAMES 扩 246 条确定映射（Latin-1 带音
  字母、拉丁扩展、标点/分数/重音符号、数学符号、希腊
  大小写全表及变体，码位逐个核对）；glyphNameToUnicode
  认「_」合字名，组分逐个可解才拼（≤8 组分），任一
  组分认不出整名返回 null 跳过计数、不猜。docs/office.md
  同步。
- 残余：PDF OCR/三行以下无框线表格/七栏以上与跨页栏
  续排、字形名表外其余长尾（ZapfDingbats 等专用字体
  字形名、Adobe 全表未收）、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 204 批（2026-12-18）：PDF 内容流按页树顺序

- **审计**：跨页阅读顺序残余——内容流此前按文件位置拼，
  对象顺序与页序无关，增量更新/生成器乱序时跨页串行。
- **落地**：pageTreeContentOrder 沿 Catalog→/Pages→/Kids
  递归到页、按 /Contents 引用序（单引用或数组）排流，
  同一流被多页引用按引用次数出现；结果带
  pageOrderedStreams 明示。未被页树引用的流按文件位置
  附在页序文本之后并警告；无可用页树回退文件位置；
  页树成环/超深 32/引用缺失明示跳过不猜。docs/office.md
  同步。
- 残余：PDF OCR/三行以下无框线表格/七栏以上与跨页栏
  续排、字形名表外其余长尾（ZapfDingbats 等专用字体
  字形名、Adobe 全表未收）、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 205 批（2026-12-18）：inspect pdf 只读接线

- **审计**：204 批残余「工具/网关写面接线」中可自主的只读
  面——pdfText 能力已齐（ToUnicode/Differences/ObjStm/xref/
  版面/页树顺序），但 inspect 只读面没有 pdf，机主在 CLI
  里跑不了 PDF 文本层检查（office 面不认 PDF）。
- **落地**：inspect 只读面扩至 15 项，新增
  `nyra inspect pdf <file> [--max-chars <n>]`（动态 import
  pdfText，不进静态图；文件 64MiB 上限）：版本/页数/文本层
  与 needsOcr 明示/标题作者/内容流与页树顺序数/ToUnicode
  与 Differences 数/ObjStm 与 xref 计数（含偏移平移）/
  版面计数（换行/分栏/表格）/警告清单 + 有界文本展示
  （默认 20000 字符、--max-chars 1..1000000 校验、展示
  截断明示剩余，绝不改文件）；加密/非 PDF 明示抛错；
  写旗标/未知旗标/缺值旗标拒绝口径同 148 批；中英帮助、
  docs/COMMANDS.md、docs/office.md 同步，gateway
  `/api/inspect/capabilities` 自动扩至 15 项（149/150/152/
  155 批能力清单长度断言同步更新）。
- 残余：PDF OCR/三行以下无框线表格/七栏以上与跨页栏
  续排、字形名表外其余长尾（ZapfDingbats 等专用字体
  字形名、Adobe 全表未收）、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 206 批（2026-12-18）：PDF ZapfDingbats 字形名

- **审计**：205 批残余「字形名表外其余长尾
  （ZapfDingbats 等专用字体字形名）」——ZapfDingbats
  字体 /Differences 里的 a1/a19/a101 等编号名此前认不
  出，剪刀/勾叉/带圈数字整串跳过。
- **落地**：pdfText 新增 ZAPF_DINGBATS 表，按 Adobe
  ITC Zapf Dingbats Glyph List 全表 201 条（a1..a206
  编号名→Unicode，紧凑串解析）；a80、a113–a116 表中
  无此名，认不出跳过计数不猜；变体后缀与「_」连接组分
  沿既有口径。docs/office.md 同步。
- 残余：PDF OCR/三行以下无框线表格/七栏以上与跨页栏
  续排、字形名表外其余长尾（Adobe 全表未收）、非整体
  平移的 xref 损坏仍回退扫描、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 207 批（2026-12-18）：PDF 三行无框线表格严证据重建

- **审计**：206 批残余「三行以下无框线表格」——恰 3 行的
  无框线表格此前一律不认，短报表（表头+2 行数据）行列
  关系丢失；但 3 行与短文本分栏几何同形，门槛须更严。
- **落地**：rebuildBorderlessTable 无 ≥4 行段时，唯一一段
  恰 3 行多片段行可作候选，走更严口径：≥3 列、每行满格
  （填充率 100%、每列每行出现）、列散布 ≤4、单元格
  ≤32 字、至少一列 ≥2 格纯数值（与短行分栏几何同形，
  全文本三栏维持分栏），且全文只有这一段多片段行；
  2 列/缺格/散布大/长单元格/无数值列/多段候选仍返回
  null 不猜。batch200/198 旧断言同步更新，batch200「三行不认」
  断言同步更新为新口径。docs/office.md 同步。
- 残余：PDF OCR/两行以下无框线表格/七栏以上与跨页栏
  续排、字形名表外其余长尾（Adobe 全表未收）、非整体
  平移的 xref 损坏仍回退扫描、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 208 批（2026-12-18）：PDF 七至八栏阅读顺序重排

- **审计**：207 批残余「七栏以上分栏」——201 批分栏重排
  只认 2–6 簇，窄栏报纸式七八栏按行交错绘制仍左右串行。
- **落地**：reorderColumns 栏数上限 6→8，7–8 栏门槛再抬
  一档：每栏 ≥5 片段且 ≥5 个不同 y（5–6 栏 ≥4、2–4 栏
  ≥3），其余口径不变（x 大间隔切簇、散布 ≤48 且小于相邻
  间隔、栏内 y 单调下行、相邻栏 y 重叠、交错切换
  ≥2×栏数−1），结果带 layoutColumns=栏数明示；无框线表格
  仍优先于分栏，短单元格整齐对齐先认表不冒充栏。9 栏
  以上/任一栏不足 5 行不猜。batch201 七栏断言同步更新为
  新口径，docs/office.md 同步。
- 残余：PDF OCR/两行以下无框线表格/九栏以上与跨页栏
  续排、字形名表外其余长尾（Adobe 全表未收）、非整体
  平移的 xref 损坏仍回退扫描、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 209 批（2026-12-18）：PDF 两行无框线表格严证据重建

- **审计**：208 批残余「两行以下无框线表格」——恰 2 行
  （表头+1 行数据）的无框线表格此前一律不认，短报表
  行列关系丢失；但 2 行证据最弱，门槛须比 3 行更严。
- **落地**：rebuildBorderlessTable 无 ≥4 行段时，唯一一段
  恰 2 行多片段行也可作候选，走再抬一档口径：≥4 列、
  每行满格（填充率 100%）、每列散布 ≤2、单元格 ≤24 字、
  首行无纯数值格且次行 ≥2 格纯数值（表头/数据形态），
  且全文只有这一段多片段行；3 列/缺格/散布大/长单元格/
  首行带数值/次行数值不足仍返回 null 不猜。
  docs/office.md 同步。
- 残余：PDF OCR/九栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 210 批（2026-12-18）：PDF 九至十栏阅读顺序重排

- **审计**：209 批残余「九栏以上分栏」——208 批分栏重排
  只认 2–8 簇，窄栏报纸式九十栏按行交错绘制仍左右串行。
- **落地**：reorderColumns 栏数上限 8→10，9–10 栏门槛再
  抬一档：每栏 ≥6 片段且 ≥6 个不同 y（7–8 栏 ≥5、5–6
  栏 ≥4、2–4 栏 ≥3），其余口径不变（x 大间隔切簇、散布
  ≤48 且小于相邻间隔、栏内 y 单调下行、相邻栏 y 重叠、
  交错切换 ≥2×栏数−1），结果带 layoutColumns=栏数明示；
  无框线表格仍优先于分栏，11 栏以上/任一栏不足 6 行/
  已是栏序绘制不猜。batch208 九栏断言同步更新为
  「5 行证据不足」，docs/office.md 同步。
- 残余：PDF OCR/十一栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 211 批（2026-12-18）：PDF 十一至十二栏阅读顺序重排

- **审计**：210 批残余「十一栏以上分栏」——210 批分栏重排
  只认 2–10 簇，窄栏报纸式十一十二栏按行交错绘制仍左右
  串行。
- **落地**：reorderColumns 栏数上限 10→12，11–12 栏门槛再
  抬一档：每栏 ≥7 片段且 ≥7 个不同 y（9–10 栏 ≥6、7–8
  栏 ≥5、5–6 栏 ≥4、2–4 栏 ≥3），其余口径不变（x 大间隔
  切簇、散布 ≤48 且小于相邻间隔、栏内 y 单调下行、相邻
  栏 y 重叠、交错切换 ≥2×栏数−1），结果带
  layoutColumns=栏数明示；无框线表格仍优先于分栏，13 栏
  以上/任一栏不足 7 行/已是栏序绘制不猜。batch210 十一栏
  断言同步更新为「6 行证据不足」，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、非整体平移的 xref 损坏仍
  回退扫描、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 6 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 212 批（2026-12-18）：PDF xref 非整体错位分组修复

- **审计**：211 批残余「非整体平移的 xref 损坏仍回退
  扫描」——文件中间插入/删除字节后，插入点前条目偏移
  仍对、之后同差值错位，194 批整体平移试算会把对的
  条目试坏而放弃，错位对象整批未读（内容流/标题丢失）。
- **落地**：collectPdfObjects 在整体平移试算后加分组
  修复：须已有条目按登记偏移对上作锚点（全部对不上
  维持回退扫描），错位 type1 条目按「实际唯一出现位置
  与登记偏移之差」分组，同差值 ≥2 条才整组修复
  （对象号/世代精确、全文只出现一次，多出现可能是被
  取代旧版不猜；单条错位/各差不同不猜）；ObjStm 本体
  修复后其 type2 压缩对象随之定位。结果带
  xrefRecoveredEntries 明示，inspect pdf 摘要同步，
  free/未登记口径不变。docs/office.md 同步。顺带修正
  pdfText 头注释过期的「五栏以上」边界与 layoutColumns
  栏数范围（2–12）。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 213 批（2026-12-18）：PDF 同页多内容流合并抽取

- **审计**：212 批残余「跨页栏续排」相邻面——同页
  /Contents 数组按规范是一条逻辑流，此前逐流抽取，
  分栏/表格片段拆在两条流里时证据被切开无法重建，
  图形状态（字体/行矩阵）跨流也不延续。
- **落地**：pageTreeContentOrder 另返回 pages 分组，
  extractPdfText 同页流内容按引用序拼接再抽取
  （streams 一页一项），结果带 mergedPageContentStreams
  明示合并页数，inspect pdf 摘要同步；无页树/未引用
  流仍逐流。batch204 Contents 数组断言同步更新为
  新口径，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  6 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 214 批（2026-12-18）：PDF 书签大纲提取

- **审计**：213 批残余相邻面——pdfText 文本层/版面已齐，
  但书签大纲（长文档章节结构）未读，inspect pdf 看不到
  章节与目标页，研究/办公定位只能靠全文搜。
- **落地**：extractOutline 沿 Catalog→/Outlines→/First
  遍历（/Next 同级、/First 子级），结果带 outline
  （标题/层级/折叠标记 /Count<0，标题认字面量/UTF-16BE
  十六进制/间接字符串对象）；目标页只认 /Dest 数组或
  /A GoTo 的 /D 数组首元素页引用、按页树顺序换算
  （pageTreeContentOrder 另返回 pageNums），命名目标/
  引用不在页树不猜页号；成环/超深 32/超 1000 条/标题
  超 500 字/引用缺失明示截断。inspect pdf 摘要加大纲
  条数与大纲段（缩进层级+目标页，capped 有界）。
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、大纲命名目标解析与批注/表单
  字段未读、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 215 批（2026-12-18）：PDF 命名目标解析

- **审计**：214 批残余「大纲命名目标解析」——大纲
  /Dest /chap2 这类命名目标此前不猜页号，长文档书签
  普遍用命名目标，章节目标页系统性缺失。
- **落地**：pdfText 新增有界 PDF 值解析（dict/array/
  name/string/hex/ref，深度 32）与 collectNamedDestinations：
  Catalog→/Names→/Dests 名字树（/Names 键值对 + /Kids
  子节点递归）与旧式 Catalog /Dests 字典都认，名字树
  优先、同名先到者胜，上限 10000 条，成环/引用缺失
  明示。大纲 /Dest 与 /A GoTo /D 的名字（#xx 转义
  解码）/字符串目标查表换算；目标值认数组（页引用或
  0 起页号）/字典 /D/间接引用逐层解，自引用/越界/
  查不到不猜。结果带 namedDestinations 计数，inspect
  pdf 摘要同步，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、批注/表单字段未读、工具/网关
  写面接线、真 Office/WPS 与真 PDF 语料验证未做（本地
  假文件守卫 7 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

### 第 216 批（2026-12-18）：PDF 页批注提取

- **审计**：215 批残余「批注/表单字段未读」——评审批注与
  链接批注此前整批不可见，inspect pdf 看不到谁在哪页
  留了什么、链接指向哪里。
- **落地**：extractAnnotations 按页树顺序读各页 /Annots
  （数组可为间接对象、条目可为引用或直写字典），结果带
  annotations（所在页 1 起、/Subtype 类型缺失明示
  Unknown、/T 作者、/Contents 文本、/Rect 位置、/F
  Hidden/NoView 隐藏位；Link 另读 /A URI 只列不打开，
  /Dest 与 /A GoTo /D 目标页含命名目标同 215 批口径
  换算，extractOutline 另返回命名目标表供复用）；上限
  1000 条、文本超 2000 字截断、引用缺失/重复/非数组
  明示，无页树时页属不明明示未读不猜。inspect pdf
  摘要加批注条数与批注段（capped 有界），docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、表单字段未读、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假
  文件守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

### 第 217 批（2026-12-18）：PDF 表单字段提取

- **审计**：216 批残余「表单字段未读」——申请表/合同类
  PDF 的 AcroForm 字段与已填值此前整批不可见，inspect
  pdf 看不到有哪些字段、填了什么。
- **落地**：extractFormFields 沿 Catalog→/AcroForm→
  /Fields 递归（只读，不填表不提交）：/T 以 `.` 拼全名，
  /FT//V//DV//Ff 向下继承，只列终端字段（无 /T 子字段
  者），结果带 formFields（全名/类型缺失明示 Unknown/
  当前值与默认值/提示 /TU/只读·必填·不导出位//Opt
  选项取显示值上限 100）；无 /T 的 Kids 按 Widget 处理、
  /P 换算所在页（合并字段+Widget 认自身 /P）；含 /XFA
  明示字段列表可能不完整；成环/超深 32/超 1000 个/引用
  缺失/非数组明示，文本超 2000 字截断。inspect pdf
  摘要加表单字段数与字段段（capped 有界），docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 数据集字段值未读、工具/网关
  写面接线、真 Office/WPS 与真 PDF 语料验证未做（本地假
  文件守卫 7 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

### 第 218 批（2026-12-18）：PDF XFA datasets 数据集字段值

- **审计**：217 批残余「XFA 数据集字段值未读」——动态
  XFA 表单的已填值只在 datasets 包里，AcroForm /Fields
  往往为空或只有壳，inspect pdf 看不到填了什么。
- **落地**：extractXfaFields（只读）认 /XFA 单流引用
  （整份 XDP 内找 datasets 包）与包数组（只读 datasets
  包、其余包不解析），FlateDecode 解压、UTF-8/UTF-16
  BOM 解码；datasets→xfa:data 数据组递归，叶子元素为
  字段（路径 `.` 连接、命名空间前缀剥离、实体/CDATA
  解码、空元素值为空串、重复元素逐个列），
  dataDescription 子树跳过；结果带 xfaFields，XML
  元素 20000/深度 32/字段 1000/文本 2000 上限与结构
  损坏明示（已读部分可能不完整），无 datasets 包/
  引用缺失/形状不合明示未读不猜；/Fields 缺失或坏
  时 XFA 仍读。inspect pdf 摘要加 XFA 字段数与字段段，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA template 字段定义/校验
  规则未读、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 219 批（2026-12-18）：PDF XFA template 模板字段定义

- **审计**：218 批残余「XFA template 字段定义/校验规则
  未读」——只读 datasets 值看得到填了什么，看不到字段
  本该填什么（类型/选项/必填/格式），核对填报无据。
- **落地**：extractXfa 统一取包（单流 XDP 内找 datasets
  与 template、包数组读两包，其余包不解析），XML 解析
  扩属性（引号值/实体、标签结束跳过引号内 >）；
  extractXfaTemplate 沿 subform/area 递归，field/
  exclGroup 为定义，结果带 xfaTemplateFields（路径 `.`
  连接、类型取 ui 子元素名、exclGroup 原样、缺失明示
  Unknown、caption/toolTip/默认值/items 选项与 save=1
  保存值/access/presence/bind/occur/format picture；
  validate 的 nullTest/formatTest/scriptTest/picture/
  message/校验脚本存在性列入 validation，
  nullTest=error/warning 明示必填，脚本不执行）；无
  name 明示（无名），上限/结构损坏/无 template 包/引用
  缺失明示。inspect pdf 摘要加 XFA 模板字段数与字段段，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA template 脚本逻辑/事件与
  动态子表单实例化未读、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  7 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 220 批（2026-12-18）：PDF XFA template 脚本/事件与动态子表单清单

- **审计**：219 批残余「XFA template 脚本逻辑/事件与动态
  子表单实例化未读」——只读字段定义看不到表单靠什么事件
  触发、哪些字段是计算/校验脚本驱动、哪些子表单可动态
  增删实例，核对动态表单行为无据。
- **落地**：extractXfaTemplate 另收集 xfaScripts 与
  xfaSubforms（只读列明，绝不执行脚本、不实例化子表单）：
  模板根/subform/field/exclGroup 直属 event（activity
  触发时机，缺失明示（未明示））、calculate、validate
  脚本与 variables 脚本对象/直写 script 列入 xfaScripts
  （owner 路径/kind/name/contentType/ref/脚本原文有界
  2000 字截断明示与全长 textLength）；subform 列入
  xfaSubforms（路径/occur 重复范围/layout/access/
  presence/bind 数据绑定/直接子字段与子表单数，无名
  明示（无名））；脚本/子表单各上限 1000 明示截断。
  inspect pdf 摘要加脚本/事件与子表单数、展示子表单段
  与脚本/事件段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  7 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 221 批（2026-12-18）：PDF 文档元数据（Info 全字段 + XMP）

- **审计**：220 批残余相邻面——此前只读 Info 标题/作者，
  主题/关键词/生成工具/日期与 XMP 元数据整批不可见，
  研究/办公溯源（谁生成、何时改、主题词）无据。
- **落地**：extractDocumentMetadata（只读）结果带
  metadata：trailer /Info 字典全字段（Title/Author/
  Subject/Keywords/Creator/Producer/CreationDate/ModDate/
  Trapped，值认字符串/名字/间接引用，日期 D: 格式规范化
  为 ISO 式串、认不出原样）与其余字符串条目 custom
  （上限 100）；无 xref 定位时认含 ≥2 个已知键且无 /Type
  的字典（已知键最多者胜、并列明示不猜）。Catalog→
  /Metadata XMP 流常用字段（dc 标题/作者清单/描述/主题
  词、pdf 关键词/生成器、xmp 创建工具/创建·修改·元数据
  日期，rdf Alt/Seq/Bag 与 Description 属性两种形态都认，
  复用有界 XML 解析、警告文案口径不变）分开列在
  metadata.xmp，与 Info 不一致不合并猜测；引用缺失/无流/
  /Subtype 非 XML/无 Description/结构损坏明示，文本
  2000 字有界截断。inspect pdf 展示文档元数据段，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、XMP 其余命名空间字段未读、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证
  未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 222 批（2026-12-18）：PDF 内嵌附件清单

- **审计**：221 批残余相邻面——合同/报表类 PDF 的内嵌
  附件（EmbeddedFiles）此前整批不可见，且附件流混在
  流清单里，内容含 Tj 字样时还会冒充页面文本。
- **落地**：extractAttachments（只读列明，绝不打开/导出
  附件内容）认 Catalog→/Names→/EmbeddedFiles 名字树
  （/Names 键值对 + /Kids 递归）与 Catalog /AF 关联
  文件数组（同一 filespec 去重），结果带 attachments
  （名字树键、文件名 /UF 优先于 /F、/Desc、
  /AFRelationship、内嵌流 /Subtype MIME、/Params 的
  Size/创建·修改日期/CheckSum 十六进制，Size 缺失取
  解压后流长）；无 /EF 明示未内嵌（只有外部引用），
  内嵌流对象缺失/无流数据明示，成环/超深 32/上限
  1000 明示截断。附件流从正文抽取排除；流关键字定位
  改独立成词（字典值 octet-stream 含 stream 子串不再
  误定位，附件 MIME 实测抓出）。inspect pdf 展示附件
  段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、XMP 其余命名空间字段未读、
  FileAttachment 批注 /FS 附件未并入清单、工具/网关
  写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 7 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 223 批（2026-12-18）：PDF FileAttachment 批注附件并入清单

- **审计**：222 批残余——FileAttachment 批注 /FS 附件未
  并入清单，页面上钉的附件（审阅/合同类 PDF 常见）只在
  批注段露个类型，文件名/大小/所在页看不到，且其内嵌流
  未排除出正文抽取、内容含 Tj 字样会冒充页面文本。
- **落地**：extractAttachments 另收 pageNums，按页树顺序
  扫各页 /Annots 的 FileAttachment 批注，/FS filespec
  并入同一 attachments 清单（条目带批注所在页 page，
  批注 /Contents 在 filespec 无 /Desc 时作说明，直写
  filespec 字典也认）；同一 filespec 已在名字树//AF
  清单时只补记页号/说明不重复列；批注无 /FS、filespec
  对象缺失明示跳过，无页树时页属不明明示未读不猜；
  批注附件流同样从正文抽取排除。inspect pdf 附件行
  标注「第 N 页批注」，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、XMP 其余命名空间字段未读、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证
  未做（本地假文件守卫 7 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

### 第 224 批（2026-12-18）：PDF XMP 其余命名空间字段

- **审计**：223 批残余「XMP 其余命名空间字段未读」——
  221 批只认 dc/pdf/xmp 常用十项，dc 其余项与
  xmpRights 版权、xmpMM 文档标识、photoshop 等整批
  不可见，版权/溯源核对无据。
- **落地**：XMP 按本地名映射常用字段（dc format/
  language/type/date/rights/identifier/publisher/
  contributor/source/relation/coverage、xmp Label/
  Rating/Nickname、xmpRights Marked/UsageTerms/
  WebStatement/Certificate/Owner、xmpMM DocumentID/
  InstanceID/OriginalDocumentID/VersionID/
  RenditionClass、pdf PDFVersion/Trapped、photoshop
  Credit/Headline/CaptionWriter/Instructions 等），
  元素与 Description 属性两种形态都认、清单走
  Alt/Seq/Bag；其余命名空间条目进 xmp.custom
  （本地名→值/清单，上限 100 超限明示，结构型条目
  无单一文本值不拼不列，struct 型 li 与内嵌
  Description 不冒充顶层元数据）；XML 解析跳过
  xmlns 声明（不再当属性），rdf 结构属性不列。
  inspect pdf 元数据段同步展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、XMP 结构型条目（History
  等）字段级展开未读、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  7 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

### 第 225 批（2026-12-18）：PDF XMP 结构型条目字段级展开

- **审计**：224 批残余「XMP 结构型条目（History 等）
  字段级展开未读」——版本历史/派生来源整批不列，
  文档溯源链（谁何时改了什么、派生自哪份）断裂。
- **落地**：xmpMM:History/Versions/Ingredients 清单
  struct 与 DerivedFrom/ManagedFrom 单 struct 按字段
  逐项展开（metadata.xmp.history/versions/ingredients/
  derivedFrom/managedFrom，本地名→值字段表）；parseType
  Resource、内嵌 rdf:Description、li 属性三种形态都认，
  嵌套 struct 以点号前缀展平（深度 2），清单型字段
  （changed 等）顿号连接，清单上限 100 超限明示，空
  结构不列不猜，rdf 结构属性不进字段表。inspect pdf
  元数据段同步展示历史/派生自/受管自/版本/成分行，
  docs/office.md 同步；batch224 History 断言同步更新
  为新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、XMP 其余 struct 型条目
  （如 xmpTPg 色板/字体清单）未展开、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假
  文件守卫 7 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 226 批（2026-12-18）：PDF XMP 其余 struct 型条目通用展开

- **审计**：225 批残余「XMP 其余 struct 型条目（如
  xmpTPg 色板/字体清单）未展开」——未点名的结构型
  条目整批不列，色板/字体/页面尺寸等印刷元数据
  不可见。
- **落地**：其余 struct 型条目按本地名进
  metadata.xmp.structs 字段级展开（字段表或字段表
  清单）：清单 struct 须 Bag/Seq/Alt 的 li 全为
  struct 形态（子字段或非 rdf 属性），单 struct 认
  子字段/内嵌 Description/无文本纯属性形态；纯文本
  清单（如 PlateNames）仍走 custom，混合形态不猜
  维持 custom，带文本又带属性维持 custom 不丢文本，
  空结构不列，同名先到者胜（custom/structs 互斥），
  条目名与清单各上限 100 超限明示。inspect pdf
  元数据段同步展示，docs/office.md 同步；batch224
  foo:Struct 断言同步更新为新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假
  文件守卫 7 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 227 批（2026-12-18）：PDF 每页几何与页码标签

- **审计**：226 批残余相邻面「页面几何与页码标签」——
  此前只数页数，每页尺寸/旋转与显示页码（前言罗马
  页码、正文重编等）整批不可见，引用「第 iv 页」
  与实际页序对不上、打印/版面核对无据。
- **落地**：extractPageInfos（只读）结果带 pages（按
  页树顺序）：MediaBox/CropBox/Rotate 从页树祖先
  继承（pageTreeContentOrder 另返回 pageAncestors，
  近者胜），BleedBox/TrimBox/ArtBox/UserUnit 只认
  本页，间接框数组也认；widthPt/heightPt 为裁剪框
  （缺失取媒体框）乘 UserUnit 的显示尺寸、旋转
  90/270 宽高互换；框须 4 个有限数且宽高为正，
  形状不合明示警告并缺省。页码标签沿 Catalog
  /PageLabels 数字树（/Nums + /Kids）收集区间，
  按 /S 样式（D/R/r/A/a，缺省只有前缀）、/P 前缀
  （UTF-16BE 也认）、/St 起始值算每页 label；样式/
  起始值认不出、区间重复、首区间不从第 1 页起
  明示，无 /PageLabels 时标签缺省不拿页序冒充，
  无页树明示未读，页数上限 10000/区间上限 1000
  明示截断。inspect pdf 摘要加页面几何行并展示
  页面段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假
  文件守卫 7 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 228 批（2026-12-18）：PDF 图片清单

- **审计**：227 批残余相邻面「图片清单」——此前图片
  XObject 整批不可见，扫描件/图文混排 PDF 看不到有
  几张图、多大、什么编码，且图片流混在流清单里、
  字节含 Tj 字样时会冒充页面文本。
- **落地**：extractImages（只读列明，不导出不解码）
  结果带 images：按页树顺序读各页 Resources（整字典
  可从祖先继承、近者胜）→/XObject 中 /Subtype/Image
  条目，Form XObject 的 Resources 嵌套递归（同页
  同一 Form 只展开一次防成环，深度上限 32），页
  /Thumb 缩略图单列标记，未被页面资源引用、又不是
  SMask/Mask 掩膜的图片对象附在末尾、页属不明明示；
  条目列页/资源名/像素尺寸/位深/色彩空间（名字或
  数组首名，Indexed 带基色彩空间）/过滤器名清单
  （缩写原样）/Length 编码字节数/掩膜/软掩膜/渲染
  意图/OC 图层名，形状不合明示警告并缺省不猜，上限
  1000 张明示截断。清单是资源引用口径，不保证每张
  都被内容流 Do 绘制；内嵌图片 BI/EI 只警告未列。
  图片流从正文抽取排除。inspect pdf 摘要加图片行并
  展示图片段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、图片 Do 绘制位置/内嵌
  图片清单/批注外观与备选图未读、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地假
  文件守卫 7 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 229 批（2026-12-18）：PDF 图片绘制位置与内嵌图片

- **审计**：228 批残余「图片 Do 绘制位置/内嵌图片清单」
  ——清单是资源引用口径，看不到图实际画在哪、多大，
  BI/EI 内嵌图整批未列且数据字节可能冒充文本。
- **落地**：内容流词法扫描（字符串/十六进制/字典整体
  跳过）追踪 q/Q/cm/Do 的 CTM，Form XObject 按
  Matrix 复合、Resources 递归（无 Resources 继承
  调用处、成环栈防递归、深度上限 32），图片条目带
  placements（页/包围盒 pt/变换矩阵，未绘制缺省，
  每图 100 处/总 10000 处上限明示截断）；BI…ID…EI
  内嵌图按缩写字典（W/H/BPC/CS/F/IM/I，缩写展开
  全名）入清单并带绘制位置，无页树页属不明仍列，
  缺 ID/EI 明示不完整，内嵌数据从文本抽取剥离；
  Do 名字不在资源、cm 操作数不合明示警告不猜。
  inspect pdf 图片行加内嵌图与绘制处数、图片段展示
  首处位置，docs/office.md 同步；batch228 内嵌图
  旧断言同步更新为新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、批注外观与备选图未读、
  内嵌图数据含空白+EI 时提前结束（规范近似）、工具/
  网关写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 230 批（2026-12-18）：PDF 批注外观与图片备选图

- **审计**：229 批残余「批注外观与备选图未读」——批注
  /AP 外观（图章/勾选框长什么样、当前状态）整批不可见，
  且外观流文字会冒充页面正文；图片 /Alternates 备选图
  （打印高清版等）被当孤儿图列在清单末尾页属不明。
- **落地**：批注条目带 appearanceState（/AS）与
  appearance（/AP 的 N 正常/R 悬停/D 按下，值可为
  外观流或状态子字典逐状态列，kind/state/对象号/
  BBox/Matrix/编码字节数，每条上限 100 处，/AP 非
  字典/外观对象缺失/未知键/空子字典明示跳过，只列
  不渲染）；外观流从正文抽取排除。图片条目带
  alternates（尺寸/位深/色彩空间/过滤器/编码字节数/
  DefaultForPrinting 打印默认/OC 图层名，每图上限
  100 幅，条目非字典//Image 缺失明示跳过）；备选图
  不再单列为孤儿图、其流与掩膜同样排除。inspect pdf
  批注行加带外观计数、图片行加备选图计数，批注段
  展示外观 kind/state 与当前状态，图片段展示备选图
  数与打印默认，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、内嵌图数据含空白+EI 时
  提前结束（规范近似）、无页树时批注外观流仍可能混入
  回退文本、工具/网关写面接线、真 Office/WPS 与真
  PDF 语料验证未做（本地假文件守卫 7 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 231 批（2026-12-18）：PDF 无页树/未挂页批注外观排除

- **审计**：230 批残余「无页树时批注外观流仍可能混入
  回退文本」——无页树时批注不列、外观流号无人收集，
  图章/勾选框外观文字冒充正文；有页树时孤儿批注、
  只在 AcroForm /Fields 里的 Widget 同样漏。
- **落地**：extractAnnotations 全对象扫描内嵌 /AP
  （批注对象本体、Annots/Fields 数组里的直写 Widget
  字典，只认 N/R/D 键与状态子字典、间接状态子字典
  也认，未知键不猜），收集外观流号供正文排除；
  无页树明示排除处数、页属不明仍不列批注，有页树
  未挂页外观明示排除（已挂页列出的不重复计数），
  上限 10000 处明示截断。docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、内嵌图数据含空白+EI 时
  提前结束（规范近似）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

### 第 232 批（2026-12-18）：PDF 内嵌图数据精确界定

- **审计**：231 批残余「内嵌图数据含空白+EI 时提前
  结束」——229 批按空白+EI 扫描定界，数据内恰含
  空白+EI 会提前结束，余下字节冒充内容流/文本。
- **落地**：scanContentTokens 先认声明长度 /L（或
  /Length，须非负整数），该处恰为空白+EI（或流尾
  EI）才按声明长度精确截取；无声明且无过滤器时按
  宽/高/位深/色彩空间分量算原始字节数（每行按字节
  对齐，ImageMask 按 1 分量、位深缺省 1），同样须
  与 EI 位置吻合才用。声明长度形状不合或与 EI
  位置对不上时明示警告（lengthMismatch）、回退
  空白+EI 扫描不猜；原始尺寸对不上只回退不警告。
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

### 第 233 批（2026-12-18）：PDF 字体清单

- **审计**：232 批残余相邻面「字体清单」——此前字体整批
  不可见，看不到用了什么字体、嵌没嵌入、编码与
  ToUnicode 有没有，字体文件流字节含 Tj 字样时还会
  冒充页面文本。
- **落地**：extractFonts（只读列明，不导出字体文件）
  结果带 fonts：按页树顺序读各页 Resources（整字典可
  从祖先继承、近者胜）→/Font 条目，Form XObject 的
  Resources 嵌套递归（同页同一 Form 只展开一次防
  成环），AcroForm /DR 默认资源字体单列标记，未被
  资源引用的字体对象附在末尾、页属不明明示（Type0
  后代 CID 字体不单列）；条目列 Subtype/BaseFont
  （ABCDEF+ 子集前缀明示）/Encoding（名字或字典
  BaseEncoding + Differences 字形名数）/ToUnicode
  有无/嵌入状态（FontDescriptor 含 FontFile/2/3 为
  已嵌入，有描述符无字体文件明示未嵌入，无描述符
  缺省不猜；Type0 描述符在后代里）/FirstChar/
  LastChar/Widths 数/DW/CIDSystemInfo/Type3
  CharProcs 数，形状不合明示警告并缺省，上限 1000
  个明示截断。字体文件/ToUnicode/CharProcs 流从
  正文抽取排除。inspect pdf 摘要加字体行并展示
  字体段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、批注外观 Resources 字体
  未单独归页、工具/网关写面接线、真 Office/WPS 与真
  PDF 语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 234 批（2026-12-18）：PDF 批注外观字体归页

- **审计**：233 批残余「批注外观 Resources 字体未单独
  归页」——图章/表单 Widget 外观流 Resources 里的字体
  不在页资源里，只能孤儿列在清单末尾页属不明，看不出
  哪页的批注用了什么字体。
- **落地**：extractFonts 按页读各页 /Annots（数组可为
  间接对象、条目可为直写字典）→/AP 的 N/R/D 与状态
  子字典外观流 Resources→/Font（Form 嵌套同口径），
  归到批注所在页并带 annotation 标记，同页同名同对象
  去重（异名引用同一字体另列，页资源同字体各列、来源
  不同）；外观无 Resources 不拿页资源冒充，未知 /AP
  键不猜，每页批注扫描上限 1000 条明示截断；孤儿警告
  口径同步（未被页面/表单/挂页批注外观资源引用）。
  inspect pdf 字体行加批注外观计数，字体段标注
  「第 N 页批注外观」，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、未挂页/无页树批注外观字体
  仍孤儿列、批注外观 Resources 图片未单独归页、工具/
  网关写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 235 批（2026-12-18）：PDF 批注外观图片归页

- **审计**：234 批残余「批注外观 Resources 图片未单独
  归页」——图章/表单 Widget 外观流 Resources 里的图片
  不在页资源里，只能孤儿列在清单末尾页属不明，看不出
  哪页的批注用了什么图。
- **落地**：extractImages 按页读各页 /Annots（数组可为
  间接对象、条目可为直写字典）→/AP 的 N/R/D 与状态
  子字典外观流 Resources→/XObject 图片（Form 嵌套同
  口径），归到批注所在页并带 annotation 标记，同页
  同名同对象去重（异名引用同一图另列，页资源同图各列、
  来源不同，页内容流 Do 绘制位置只记页资源图）；外观
  无 Resources 不拿页资源冒充，未知 /AP 键不猜，每页
  批注扫描上限 1000 条明示截断；孤儿警告口径同步
  （未被页面/挂页批注外观资源引用）。inspect pdf 图片
  行加批注外观计数，图片段标注「第 N 页批注外观」，
  docs/office.md 同步，batch228 孤儿警告断言同步更新。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、未挂页/无页树批注外观
  字体与图片仍孤儿列、批注外观内嵌图（BI/EI）与外观
  流内 Do 绘制位置未读、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

### 第 236 批（2026-12-18）：PDF 批注外观绘制位置与内嵌图

- **审计**：235 批残余「批注外观内嵌图（BI/EI）与外观
  流内 Do 绘制位置未读」——只列外观 Resources 图片，
  看不到外观流内 Do 实际画在哪、多大，内嵌图整批未列。
- **落地**：extractImages 收集挂页批注 /AP 外观流
  （N/R/D 与状态子字典）待扫，页内容流扫完后以
  scanDraws annotation 口径扫 q/Q/cm/Do 与 BI…EI
  （Form 嵌套同口径）；基变换为外观 Matrix 后平移到
  批注 Rect 左下，placements 记到 annotation 图片
  条目（页图与批注图各记各的），内嵌图带 annotation
  标记归页；同流同 Rect 只扫一次（N/R/D 共用不重复
  记），同流不同 Rect 逐处记，外观流上限 10000 处
  明示截断；外观无 Resources 时 Do 不拿页资源定位
  并明示，Rect 形状不合明示、位置按外观坐标列。
  docs/office.md 同步，batch235 旧断言同步更新。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、未挂页/无页树批注外观
  字体与图片仍孤儿列且外观绘制不扫、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做（本地
  假文件守卫 10 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 237 批（2026-12-18）：PDF 未挂页/无页树批注外观字体与图片

- **审计**：236 批残余「未挂页/无页树批注外观字体与
  图片仍孤儿列且外观绘制不扫」——孤儿批注、只在
  AcroForm /Fields 里的 Widget、无页树时外观
  Resources 字体/图片只能孤儿列页属不明（资源名丢
  失），外观 Do/BI 绘制也不扫。
- **落地**：新增 orphanAnnotationDicts 全对象扫未挂页
  批注 /AP（挂页批注对象、页 /Annots 子树、间接
  /Annots 数组对象跳过不重复，引用不跟随，只认
  N/R/D 与状态子字典，未知键不猜，上限 1000 条明示
  截断）；extractFonts/extractImages 挂页与未挂页
  共用外观扫描，未挂页字体/图片带 annotation 标记、
  页属不明、资源名保留，同名同对象去重；外观绘制
  同样扫（placements 页缺省不猜，基变换同 236 批
  平移到 Rect 左下，Rect 形状不合明示按外观坐标列），
  内嵌图带 annotation 标记且无页树时不与回退流
  重复列；同一图片对象异名引用按资源名归属绘制
  位置（此前按对象号首匹配会记错条目）。inspect pdf
  图片/字体段标注「批注外观（页属不明）」，孤儿警告
  口径同步，batch228/233/234/235 旧断言同步更新。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、工具/网关写面接线、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 238 批（2026-12-18）：PDF 数字签名清单

- **审计**：237 批残余相邻面「数字签名」——表单字段只列
  Sig 类型，签名字典整批不可见，看不到谁签的、何时签、
  覆盖范围，合同类 PDF 核对无据。
- **落地**：extractSignatures 递归 AcroForm /Fields 找
  终端 Sig 字段（/FT、/V 向下继承、Widget 页号同表单
  口径），列签署人/原因/地点/联系信息/签署日期（规范
  化）/Filter 与 SubFilter/ByteRange 及是否覆盖全
  文件/Reference 变换方法；/Contents 只报字节数、绝不
  导出签名值，密码学有效性不验证（列明不等于验真）；
  Catalog /Perms /DocMDP 指向者标认证签名，
  DocTimeStamp/ETSI.RFC3161 标时间戳，未挂字段的签名
  字典附末尾标 unattached，未签字段明示未签，形状不合/
  引用缺失/超上限明示，AcroForm /SigFlags 一并列。
  inspect pdf 摘要加签名行并展示签名段，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 239 批（2026-12-18）：PDF 动作与文档级 JavaScript 清单

- **审计**：238 批残余相邻面「动作与脚本」——打开即跑的
  JavaScript、链接/提交/启动动作整批不可见，核对一份
  PDF 会做什么无据。
- **落地**：extractActions（只读列明，绝不执行/打开/
  启动/提交）列 Catalog /OpenAction 与 /AA、/Names
  JavaScript 名字树、页 /AA、批注 /A 与 /AA、大纲 /A、
  AcroForm 字段与 Widget 的 /A 与 /AA；/Next 链（单
  字典或数组）逐个展开标 chainIndex，成环/超深/超
  上限明示；条目列 /S 类型与 URI/文件/目标页与命名
  目标/命名命令/JavaScript 原文（有界）/表单字段数/
  Hide 目标/Launch 参数；未被挂载面引用的动作字典
  对象附末尾标 unattached，形状不合/引用缺失明示。
  inspect pdf 摘要加动作行并展示动作段，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、工具/网关
  写面接线、真 Office/WPS 与真 PDF 语料验证未做（本地
  假文件守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 240 批（2026-12-18）：PDF 图层清单

- **审计**：239 批残余相邻面「图层（Optional
  Content）」——图层整批不可见，看不到有哪些图层、
  默认开还是关、哪些锁定，工程图/印刷 PDF 核对无据。
- **落地**：extractLayers（只读列明，绝不切换图层
  状态）列 Catalog /OCProperties /OCGs 逐个图层名/
  Intent/Usage 用途摘要（创建者/语言/缩放/打印·查看·
  导出状态），默认配置 /D 的 BaseState 与 ON/OFF
  换算每层初始状态（Unchanged/认不出不猜），Locked
  标锁定，Order 顺序树算分组路径，AS 自动状态条目与
  Configs 备选配置名一并列；页引用（Resources
  Properties 的 OCG/OCMD、批注与 XObject 的 /OC）
  换算所在页，未挂 /OCGs 的 OCG 对象附末尾标
  unattached，形状不合/引用缺失/超上限明示。
  inspect pdf 摘要加图层行并展示图层段，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、图层可见性
  表达式 /VE 与内容流 marked-content 实际显隐未求值、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 241 批（2026-12-18）：PDF 图层可见性求值

- **审计**：240 批残余「图层可见性表达式 /VE 与内容流
  marked-content 实际显隐未求值」——只列图层与默认
  开关，看不到 OCMD 成员关系最终显不显、内容流哪段
  被图层藏起来，隐藏文本与可见文本无从对照。
- **落地**：extractLayers 另收集 OCMD 成员关系（页
  Resources /Properties 资源名、批注与 XObject 的
  /OC、未被引用的 OCMD 对象标 unattached；顶层
  /Type 判定、内嵌字典不冒充本体，孤儿 OCG 扫描同
  口径），按 /P 策略（AnyOn/AllOn/AnyOff/AllOff，
  缺省 AnyOn）与 /VE 表达式（And/Or/Not 嵌套，有
  /VE 时优先于 /P 并明示）以默认配置初始状态三值
  求值，状态不明且不足以判定、策略/表达式形状不合
  时 visible 缺省明示不猜，表达式渲染串一并列；
  内容流 /OC marked-content 段（BDC/DP 认资源名，
  单图层引用与 OCMD 都求，嵌套段逻辑与叠加，深度
  明示）列默认显隐，内嵌字典形态/资源名查不到/
  /OC BMC/EMC 不配对/未关闭明示。只列显隐、不切换
  图层状态、不改文本抽取口径。inspect pdf 图层行
  加成员关系与 /OC 段计数、图层段逐条展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、Form
  XObject 与批注外观内 marked-content 未扫、/OC
  内嵌字典形态未求值、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 242 批（2026-12-18）：PDF marked-content 扩 Form/批注外观与内嵌字典

- **审计**：241 批残余「Form XObject 与批注外观内
  marked-content 未扫、/OC 内嵌字典形态未求值」——
  Form/图章外观里被图层藏起来的段整批不可见，内嵌
  字典形态段只报未求值，隐藏文本对照仍有盲区。
- **落地**：scanContentTokens 字典 token 保留解析结果
  （解析不合退回 other）；OCMD 求值抽 evalOcmd 共用
  （成员关系/内嵌字典/Form 与批注外观 Properties 同
  口径，警告同文只报一次）。marked-content 扫描抽
  scanMarked 递归：页内容流 Do 进 Form XObject（无
  Resources 继承调用处、成环栈防递归、嵌套上限 32、
  Form 自身 /OC 与调用处段逻辑与叠加，段标
  source=form、深度接续调用处）；批注 /AP 外观流
  （只认 N/R/D 与状态子字典，同页同流只扫一次，外观
  无 Resources 不拿页资源冒充，批注自身 /OC 叠加，
  段标 source=annotation）挂页归页、未挂页/无页树
  页属不明（page 缺省）；/OC 内嵌 OCG/OCMD 字典直接
  求值（内嵌 OCG 无对象号不按名猜状态，字典不是
  OCG/OCMD 明示）；Do 名字不在资源/自递归/无内容流
  明示。inspect pdf 图层段标注 Form 内/批注外观/页属
  不明，docs/office.md 同步，batch241 内嵌字典断言
  更新为求值口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、Form 内
  Properties 成员关系未单列（段清单带图层名）、未被
  Do 的 Form 内段不扫（未绘制）、工具/网关写面接线、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 243 批（2026-12-18）：PDF 图层成员关系扩 Form/批注外观 Resources

- **审计**：242 批残余「Form 内 Properties 成员关系
  未单列」——Form/批注外观 Resources 里的 OCMD 只在
  marked-content 段清单带图层名，成员关系本身（策略/
  表达式/默认显隐）整批不可见，隐藏内容对照仍有盲区。
- **落地**：OCMD 收集抽 collectMembershipOc 共用（页/
  Form/批注外观同口径，批注外观流收集前移共用）；
  Form XObject Resources（嵌套递归、同一 Form 同页同
  容器只走一次防成环、无 Resources 不重列继承的调用
  处 Properties）与批注 /AP 外观流 Resources（只认
  N/R/D 与状态子字典、共用外观流去重、无 Resources
  不拿页资源冒充）里的 /Properties OCMD 及嵌套
  XObject /OC 单列，条目标 container=form/annotation，
  挂页归页、未挂页/无页树页属不明，成员图层页引用
  一并换算，被容器引用的 OCMD 不再冒充未挂载。
  inspect pdf 图层段标注 Form 内/批注外观/页属不明，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 244 批（2026-12-18）：PDF 标记结构树清单

- **审计**：243 批残余相邻面「标记 PDF 结构树未读」——
  此前结构树整批不可见，无障碍阅读顺序、图片 Alt
  描述、ActualText 实际文本无从核对，标记 PDF 与
  普通 PDF 在 inspect 里看不出区别。
- **落地**：extractStructure（只读列明，不改阅读顺序、
  不按结构重排正文）列 Catalog /MarkInfo /Marked（无
  /MarkInfo 缺省不猜，有而无 /Marked 按规范缺省
  false，形状不合明示）与 /Lang 文档语言、
  /StructTreeRoot /RoleMap（上限 100 条）及 /K 递归
  StructElem：/S 类型与映射后标准类型、/T//Alt/
  /ActualText//E 文本（2000 字有界截断）、/Lang//ID/
  /C 属性类//R 修订号//Pg 所在页按页树换算；/K 子项
  认子元素（引用/直写字典）、整数 MCID、MCR 字典、
  OBJR 对象引用，根 /K 无所属元素的 MCID/MCR/OBJR
  明示跳过。成环/超深 32/超 1000 个元素/引用缺失/
  形状不合明示，Marked 为真却无结构树明示，未挂
  结构树的 StructElem 不冒充树内元素。inspect pdf
  摘要加结构树行并展示结构树段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、结构树 ClassMap 属性字典与
  ParentTree/IDTree 未读、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 245 批（2026-12-18）：PDF 结构树 ClassMap/ParentTree/IDTree

- **审计**：244 批残余「结构树 ClassMap 属性字典与
  ParentTree/IDTree 未读」——元素 /C 属性类只列类名、
  属性值整批不可见，MCID→元素与 ID→元素的对照表
  缺失，无障碍核对对不上号。
- **落地**：extractStructure 扩三者（只列对照，不改
  阅读顺序）：/ClassMap 属性类清单（上限 100 类，
  属性字典/字典数组展平、修订号跳过、值有界
  字符串化），元素 /C 类经 ClassMap 解析与 /A 属性
  字典合并（/A 同名键优先，类不在 ClassMap 明示
  不猜），元素带 objectNum；/ParentTree 数字树
  （/Nums+/Kids 递归，重复键先到者胜、成环明示）
  按 MCID 下标列元素（null 槽保留，单元素形态
  一项），键对页 /StructParents 换算所在页，
  /ParentTreeNextKey 一并列；/IDTree 名字树
  （/Names+/Kids）列 ID→元素，键与元素 /ID
  不一致明示两处都列。指向未挂结构树的元素标
  inTree=false 不冒充树内元素，对象缺失/形状
  不合/超上限（各 1000 条、ParentTree 元素槽
  10000）明示。inspect pdf 结构树行加三者计数，
  结构树段展示类/ParentTree/IDTree 与元素属性，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 246 批（2026-12-18）：PDF Catalog 文档设置/输出意图/文章线索

- **审计**：245 批残余相邻面「Catalog 文档设置未读」——
  /Version//PageMode//PageLayout//ViewerPreferences/
  /URI /Base//NeedsRendering 整批不可见，打开方式与
  打印偏好无从核对；/OutputIntents 输出条件与 ICC
  profile 不可见，PDF/X、PDF/A 印刷核对无据；/Threads
  文章线索 bead 链阅读顺序不可见。
- **落地**：extractCatalogSettings（只列不应用不跟随）
  列 Catalog 版本/页模式/页布局/URI 基址/NeedsRendering
  （名字原样、未知枚举明示警告、形状不合缺省明示）；
  ViewerPreferences 已知键按类型校验（布尔/名字枚举/
  PrintPageRange 页号对/NumCopies），未知键进 custom
  （上限 100）；OutputIntents 列子类型/条件标识/条件/
  注册表/说明，DestOutputProfile 只报对象号/字节数/
  分量/备用色彩空间不导出，profile 流从正文抽取排除
  （字节含 Tj 也不冒充文本）；Threads 列信息字典
  （标题/作者/主题/关键词/日期规范化）与 bead 数/页序
  （沿 /F→/N 走、回首 bead 止、成环/上限/页不在页树
  明示），未挂 Catalog 的 /Type/Thread 标 unattached。
  inspect pdf 摘要加文档设置行，展示文档设置与输出
  意图/文章线索段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、Catalog /Collection 作品集
  与 /DSS 文档安全存储未读、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 247 批（2026-12-18）：PDF 作品集与文档安全存储

- **审计**：246 批残余「Catalog /Collection 作品集与
  /DSS 文档安全存储未读」——作品集字段/视图/排序整批
  不可见，条目文件只在附件清单露文件名；长效签名
  验证材料（证书/OCSP/CRL/VRI）整批不可见，且其流
  字节含 Tj 字样时会冒充页面文本。
- **落地**：extractCatalogSettings 扩两项（只列/只
  计数不导出不验证）：/Collection 列 /Schema 字段
  （/Type//N 显示名//O 顺序//V 可见，上限 100）、
  /D 初始条目、/View、/Sort 排序字段与升序、
  /Navigator 布局、/Colors RGB 三元组、/Split 分隔
  方向/位置，未知枚举原样列、形状不合明示忽略；
  /DSS 的 /Certs//OCSPs//CRLs 与 /VRI 各条
  （/Cert//OCSP//CRL//TU 更新日期//TS 时间戳）只报
  计数与字节数（各上限 1000），绝不导出证书内容、
  不做密码学验证，DSS 流从正文抽取排除。inspect
  pdf 文档设置行加作品集/DSS 计数，段内逐条展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、作品集条目 /CI 字段值未
  并入附件清单、工具/网关写面接线、真 Office/WPS
  与真 PDF 语料验证未做（本地假文件守卫 8 项）；同步
  版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

### 第 248 批（2026-12-18）：PDF 作品集条目字段值并入附件清单

- **审计**：247 批残余「作品集条目 /CI 字段值未并入
  附件清单」——作品集条目文件只在附件清单露文件名，
  Schema 定义的标题/页数/日期等字段值整批不可见。
- **落地**：extractAttachments 另收 Collection Schema，
  filespec /CI 字段值并入附件条目 collectionItem（只列
  不打开条目）：值认字符串/数字/名字/布尔与 /V 值 +
  /P 前缀字典形态，日期型字段（Schema /Type D/
  ModDate/CreationDate）规范化，字段不在 Schema 明示
  警告仍原样列（无 Schema 时不警告、日期不规范化
  不猜），形状不合字段跳过明示，上限 100 个字段明示
  截断；未内嵌条目同样带字段。inspect pdf 附件行
  展示作品集字段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件守卫
  8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

### 第 249 批（2026-12-18）：PDF 权限签名/法律声明/阅读器要求

- **审计**：248 批残余相邻面「Catalog /Perms、/Legal、
  /Requirements 未读」——权限签名只在签名清单露个
  未挂字段条目，DocMDP 允许修改级别与 UR/UR3 允许
  操作整批不可见；法律声明计数与声明文本、阅读器
  要求类型/版本/处理器整批不可见，核对一份 PDF
  允许改什么、声明了什么、要求什么阅读器无据。
- **落地**：extractCatalogSettings 扩三项（只列不验证
  不应用不满足）：/Perms 的 DocMDP/UR/UR3 列签名
  对象号/Filter/SubFilter/签署人与 /Reference 变换
  方法、变换参数版本、DocMDP /P 允许修改级别、
  UR/UR3 允许操作名字清单（Document/Form/Annots/
  Signature/EmbeddedFiles 等）与 /Msg 提示，未知键
  原样列并警告、变换参数未知键进 custom，签名
  /Contents 绝不导出、密码学有效性不验证；/Legal
  已知计数键须非负整数、/Attestation 声明文本、
  未知键进 custom，只列不核实；/Requirements 逐条
  列 /S 类型、/V 版本、/RH 处理器名字（无名为空串
  明示），/A 只标有无绝不执行，未知键进 custom，
  上限 100 条。形状不合/引用缺失明示不猜。inspect
  pdf 文档设置行加三者计数，段内逐条展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、Catalog /PieceInfo 与
  /SpiderInfo 未读、工具/网关写面接线、真 Office/WPS
  与真 PDF 语料验证未做（本地假文件守卫 8 项）；同步
  版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

### 第 250 批（2026-12-18）：PDF 应用私有数据/网页捕获

- **审计**：249 批残余「Catalog /PieceInfo 与
  /SpiderInfo 未读」——应用私有数据整批不可见，看不到
  哪些应用在文档里存了什么、何时存的，私有流字节含
  Tj 字样还会冒充页面文本；网页捕获来源整批不可见，
  看不到文档抓自哪些 URL、跟随层级与遍历标志，
  POST 数据/请求头更可能含凭证不能原样列。
- **落地**：extractCatalogSettings 扩两项（只列不导出
  不抓取）：/PieceInfo 逐应用列应用名/对象号/
  /LastModified 最后修改（日期规范化）与 /Private
  有无、形态、流对象号与字节数，私有内容绝不导出，
  未知键进 custom，上限 100 个应用；私有流（含嵌套
  字典/数组里引用的流，深度与数量有界）从正文抽取
  排除。/SpiderInfo 列 /V 版本与 /C 抓取命令
  （上限 1000 条）：对象号//URL//L 层级//F 标志
  （非负整数原样列、不解码猜测）//CT 内容类型，
  未知键进 custom；/P POST 数据与 /H 请求头只报
  有无与字数、绝不导出原文。形状不合/引用缺失明示
  不猜。inspect pdf 文档设置行加应用私有数据/网页
  捕获计数，段内逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、页级 /PieceInfo 与网页捕获
  内容集（/Names IDS/URLS 名字树）未读、工具/网关
  写面接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 251 批（2026-12-18）：PDF 页级应用私有数据/网页捕获内容集

- **审计**：250 批残余「页级 /PieceInfo 与网页捕获
  内容集（/Names IDS/URLS 名字树）未读」——页级应用
  私有数据整批不可见，看不到哪页存了哪个应用的什么、
  何时存的，私有流字节含 Tj 字样还会冒充页面文本；
  内容集名字树整批不可见，看不到抓取内容集标识与
  URL 对应哪些页/值，网页捕获溯源断一半。
- **落地**：PieceInfo 解析抽共用 parsePieceInfo
  （Catalog/页级同口径，boundedCustom 与私有流收集
  一并抽共享）：页级 /PieceInfo 按页序逐应用列
  （条目带所在页，上限 1000 条，无 Catalog 时页树
  可用也照读），/Private 内容不导出、私有流（含
  嵌套引用）从正文抽取排除。Catalog /Names /IDS
  与 /URLS 名字树（/Names 键值对 + /Kids 递归，
  同名先到者胜，各上限 1000 条、单条值上限 100 项）
  逐条列键与值，值按形态分类（页引用换算页号、
  字符串/名字/数字项原样、非页引用列对象号、其余
  形态只计数、非数组值只列形态），不猜生成器语义，
  只列不抓取不打开；成环/超深/坏形状/重复键明示。
  inspect pdf 文档设置行加页级应用私有数据/内容集
  计数，段内逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、Catalog /Names 其余名字树
  （AP/Templates/Renditions）与页级 /VP、/PresSteps
  未读、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 252 批（2026-12-18）：PDF 命名外观/模板/呈现与页视口/演示步骤

- **审计**：251 批残余「Catalog /Names 其余名字树
  （AP/Templates/Renditions）与页级 /VP、/PresSteps
  未读」——命名外观流/页模板/媒体呈现整批不可见，
  外观与媒体流字节含 Tj 字样还会冒充页面文本；
  页视口（测量区域）与演示步骤整批不可见。
- **落地**：通用名字树收集 collectNameTreePairs
  （/Names 键值对 + /Kids 递归，同名先到者胜，
  各上限 1000 条，成环/超深/坏形状明示）供三树
  共用（只列不应用）：/AP 列键/对象号/Subtype/
  BBox/Matrix/流字节，外观流排除正文、内容不
  导出；/Templates 列键/对象号/所在页（值引用
  页树内页时换算）/Type，不实例化不生成新页；
  /Renditions 列键/对象号//S 子类型//N 名/有无
  媒体剪辑，不播放、媒体内容不导出、嵌套流
  排除正文。页级 /VP 按页序列 Name/BBox/Measure
  子类型（只列不换算，未知键进 custom，上限
  1000 个），/PresSteps 按页序列 /Dur 与 /NA、
  /PA 动作类型（只列不播放、动作不执行）；
  无 Catalog 时页级两项页树可用也照读。inspect
  pdf 文档设置行加五者计数，段内逐条展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、/Names /AlternatePresentations
  与页级 /Tabs、/Dur、/Trans 未读、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 253 批（2026-12-18）：PDF 命名备选呈现与页显示设置

- **审计**：252 批残余「/Names /AlternatePresentations
  与页级 /Tabs、/Dur、/Trans 未读」——命名备选呈现
  整批不可见，嵌套流字节含 Tj 字样还会冒充页面
  文本；页跳转顺序/显示时长/过渡效果整批不可见。
- **落地**：/Names /AlternatePresentations 走通用
  名字树收集 collectNameTreePairs（同名先到者胜、
  上限 1000 条，成环/超深/坏形状明示，只列不
  播放）：列键/对象号/Type//S 子类型//N 名/有无
  演示步骤，嵌套流排除正文、内容不导出。页级
  显示设置 parsePageDisplay 按页序列（仅含三键
  之一的页才列，只列不应用不播放）：/Tabs 跳转
  顺序（R/C/S，未知原样列并警告）、/Dur 显示
  时长（非负数）、/Trans 过渡列 /S 样式（未知
  原样列并警告）//D 时长//Dm 维度//M 运动//Di
  方向（数或名字）//SS 缩放，未知键进 custom，
  形状不合明示忽略不猜；无 Catalog 时页级显示
  设置页树可用也照读。inspect pdf 文档设置行加
  命名备选呈现/页显示设置计数，段内逐条展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、页级其余页键未逐项核、
  工具/网关写面接线、真 Office/WPS 与真 PDF 语料验证
  未做（本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 254 批（2026-12-18）：PDF 页级其余页键

- **审计**：253 批残余「页级其余页键未逐项核」——
  /Group 透明度组、/SeparationInfo 分色、
  /TemplateInstantiated、/ID、/PZ、/LastModified、
  /Metadata 页元数据、/B、/AF、/OutputIntents
  整批不可见，页元数据流字节含 Tj 字样还会冒充
  页面文本。
- **落地**：parsePageExtras 按页序列（仅含其中一键
  的页才列，只列不应用不渲染）：/Group 列子类型/
  色彩空间名（数组取首名）/孤立/镂空，色彩空间
  嵌套流排除正文；/SeparationInfo 列分色页
  （按页树换算，不在页树明示跳过）与设备色剂；
  /TemplateInstantiated 模板名、/ID 页标识、
  /PZ 首选缩放（正数）、/LastModified 最后修改
  （日期规范化）；/Metadata 只报对象号/字节数、
  流排除正文不导出；/B 文章珠（数组或单字典）、
  /AF 关联文件、/OutputIntents 页级输出意图只
  计数（嵌套流排除正文）。未知键进 custom，形状
  不合明示忽略不猜；无 Catalog 时页树可用也
  照读。inspect pdf 文档设置行加页级其余页键
  计数，段内逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、页级 /AA 与 /StructParents
  已在动作/结构树面列、其余继承型页键（Resources/
  MediaBox 等）已在几何/资源面列、工具/网关写面
  接线、真 Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 255 批（2026-12-18）：PDF 文件结构

- **审计**：254 批残余相邻面「文件结构未读」——
  增量更新次数、trailer /Size·/ID·/Root、线性化
  字典、头偏移整批不可见，核对一份 PDF 被改过
  几轮、标识是否变化、是否线性化无据。
- **落地**：extractFileStructure 结果新增
  fileStructure（只列不修复不重写）：文件字节数、
  %PDF- 头偏移、二进制注释标记、行首 %%EOF
  标记数与据此推导的增量更新数（流内行首同字样
  可能多计，口径明示）、startxref 次数与最后一
  个值；最新 trailer（首段，旧段不混列）的
  /Size、/ID 两段（十六进制/字面量统一小写
  十六进制，形状不合明示未读）与 /Root 对象号
  经 xref 链透传；头后线性化字典列版本/声明
  长度/提示表（2 或 4 个非负整数）/第一页对象
  与结束偏移/页数/主 xref 偏移，/L 与实际长度
  不一致明示（可能增量更新后未重线性化），
  无 %%EOF/头前前缀明示警告。inspect pdf 摘要
  加文件结构行并展示文件结构段，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、工具/网关写面接线、真
  Office/WPS 与真 PDF 语料验证未做
  （本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 256 批（2026-12-18）：PDF 加密字典清单与精确定位

- **审计**：255 批残余相邻面「加密字典未读」——此前
  全文任意位置出现 /Encrypt 字样（正文/元数据提及
  也算）就整份拒绝，且拒绝时看不到加密方式/权限位，
  核对一份加密 PDF 用什么处理器、允许打印/复制无据。
- **落地**：只认最新 trailer（xref 首段或回退时最后
  一个 trailer 字典）的 /Encrypt（引用或内联字典，
  增量更新以最新为准，正文提及不算加密）；
  describePdfEncryption 只读列明 Filter/SubFilter/
  V/R/Length/P 权限位解码（打印/修改/复制/批注/
  填表/无障碍提取/组装/高清打印）/EncryptMetadata/
  StmF·StrF·EFF 与 /CF 密码过滤器（方法/密钥字节数/
  触发时机/收件人数，上限 100 个）；O/U/OE/UE/Perms
  只报字节数、密钥材料绝不导出，不试密码不解密，
  形状不合/引用缺失明示警告、字段缺省不猜。未加密
  返回 null；extractPdfText 与 inspect pdf 仍明示
  拒绝，错误信息带加密摘要（不含密钥材料）。
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 257 批（2026-12-18）：PDF AcroForm 设置与字段外观/约束

- **审计**：256 批残余相邻面「AcroForm 文档级设置与字段
  外观/约束未读」——此前只列字段名/类型/值，看不到
  阅读器是否须重建外观（NeedAppearances）、计算顺序、
  默认外观与字段约束（MaxLen/标志），核对一份表单
  PDF 的填报口径无据。
- **落地**：结果带 acroForm（/NeedAppearances、/DA、
  /Q 对齐、/CO 计算顺序按字段全名列且定位不到明示
  跳过、上限 1000、/DR 默认资源字体名上限 100、
  未识别键只列名不列值；/Fields 缺失或坏时设置仍
  列）；字段带 /DA、/Q（祖先向下继承、再回退
  AcroForm）、/MaxLen、/TM 导出映射名与 /Ff 类型
  专属标志解码（multiline/password/fileSelect/
  doNotSpellCheck/doNotScroll/comb/richText、
  noToggleToOff/radio/pushbutton、combo/edit/sort/
  multiSelect）。形状不合（DA 非字符串、Q 非 0/1/2、
  MaxLen 非正整数、CO 非数组、DR 无字体字典）明示
  警告、字段缺省不猜，只列不应用不填表。inspect pdf
  摘要与表单字段段同步展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 258 批（2026-12-18）：PDF 批注细节

- **审计**：257 批残余相邻面「批注细节未读」——此前
  只列批注类型/作者/文本/位置/隐藏位与外观，看不到
  批注名/主题/日期/颜色/不透明度/边框/标志位全貌/
  几何计数/审阅状态与回复关系，核对一份审阅 PDF
  的批注口径无据。
- **落地**：批注条目带 /NM 名、/Subj 主题、/M 与
  /CreationDate 日期（规范化）、/C 与 /IC 颜色分量
  （0/1/3/4 个 0..1 数）、/CA 不透明度、/Border 与
  /BS 边框/样式/虚线、/F 标志位全解码（invisible/
  hidden/print/noZoom/noRotate/noView/readOnly/
  locked/toggleNoView/lockedContents）、/QuadPoints
  四边形数、/Vertices 顶点数、/InkList 笔画与点数、
  /H 高亮模式、/Name 图标、/IT 意图、/Open 展开、
  /State 与 /StateModel 审阅状态、/RT 与 /IRT 回复
  关系、/StructParent 结构父键；形状不合明示警告、
  字段缺省不猜，只列不应用不渲染。inspect pdf
  批注段同步展示，docs/office.md 同步；batch216
  隐藏标志断言同步更新为 flags 全解码口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 259 批（2026-12-18）：PDF 大纲条目细节与目标视图

- **审计**：258 批残余相邻面「大纲条目细节与目标视图
  未读」——此前只列标题/层级/目标页/折叠，看不到
  /Count、颜色、粗斜样式、关联结构元素、动作类型，
  也不知道目标是 XYZ 坐标缩放还是 Fit 整页，命名
  目标解析不到时原名也丢失；非 GoTo 动作带 /D 时
  还可能误算本地目标页。
- **落地**：大纲条目带对象号、/Count 原值、/C RGB
  颜色、/F 样式解码（italic/bold，未知位原样保留，
  显式 0 为空数组）、/SE 关联结构元素对象号、/A
  动作类型；名字/字符串目标保留原名并查命名目标表，
  显式目标列视图（XYZ/Fit/FitH/FitV/FitR/FitB/
  FitBH/FitBV，未知视图原样列）与合规参数（数或
  null，个数与形态校验）。只列不应用不执行，GoTo
  以外动作不换算本地目标页，/Dest 与 /A 并存时目标
  按 /Dest 列并明示，形状不合/引用缺失明示警告
  不猜。inspect pdf 大纲段同步展示，docs/office.md
  同步；batch214/215 精确断言同步更新为新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 260 批（2026-12-18）：PDF 命名目标清单

- **审计**：259 批残余相邻面「命名目标只计数不列清单」——
  此前结果只有 namedDestinations 计数，看不到有哪些
  命名目标、各指向哪页什么视图、来自名字树还是旧式
  /Dests，核对长文档内部跳转表无据。
- **落地**：结果带 namedDestinationEntries 逐条列名、
  来源（name-tree/legacy-dests，同名名字树优先）、
  目标值对象号、换算目标页、别名指向、视图与合规
  参数（目标细节解析抽 destinationDetails 与大纲共用，
  警告文案带条目标签）；无大纲也照列，只列不应用，
  解析不到/成环/形状不合明示警告、页号缺省不猜，
  名超 500 字截断展示明示。inspect pdf 展示命名
  目标段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 261 批（2026-12-18）：PDF 图形资源清单

- **审计**：260 批残余相邻面「图形资源未读」——页面
  Resources 里的 ExtGState/ColorSpace/Pattern/Shading
  整批不可见，看不到透明度/混合/叠印、色彩空间与
  ICC、图案与渐变，图案/ICC 流字节含 Tj 字样还会
  冒充页面文本。
- **落地**：结果带 graphicResources：按页树顺序读各页
  Resources（祖先继承、近者胜）四类资源，Form XObject
  与平铺图案 Resources 嵌套递归（同页同一对象只展开
  一次防成环），挂页/未挂页批注 /AP 外观流 Resources
  同口径（annotation 标记、同名同对象去重），AcroForm
  /DR 默认资源单列；未被引用的 ExtGState/Pattern/
  Shading/色彩空间数组对象附末尾页属不明（图案内嵌
  渐变不单列，孤儿判定只认对象顶层键，页/外观字典
  内嵌键不误报）。ExtGState 列不透明度/混合/叠印/
  软掩膜/渲染意图/线型/虚线与传递函数等有无、未识别
  键只列名；ColorSpace 列族名/备用空间/分量/色剂名/
  ICC profile 与 Indexed 查找表字节数（不导出内容）；
  Pattern 列类型/着色/平铺步距/矩阵/内嵌渐变类型；
  Shading 列类型/色彩空间/背景/函数数/坐标与延伸。
  只列不应用不渲染，形状不合明示警告并缺省，嵌套流
  排除正文抽取，上限 1000 个明示截断。inspect pdf
  摘要加图形资源行并展示图形资源段，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 262 批（2026-12-18）：PDF Form XObject 清单

- **审计**：261 批残余相邻面「Form XObject 未读」——
  图形资源已列，但 Form 对象本身（页眉页脚/水印/
  图章外观的载体）整批不可见，看不到有几个、
  BBox/Matrix 多大、带什么 Resources、透明度组
  与图层。
- **落地**：结果带 formXObjects：按页树顺序读各页
  Resources（祖先继承、近者胜）/XObject 中
  /Subtype/Form 条目，Form 与平铺图案 Resources
  嵌套递归（同页同一对象只展开一次防成环，异名
  引用另列），挂页/未挂页批注 /AP 外观流本身与
  外观 Resources 里的 Form 同口径（annotation
  标记、外观种类 N/R/D 与状态名，同流同种类同状态
  去重），AcroForm /DR 默认资源单列；未被引用的
  Form 对象附末尾页属不明（只认对象顶层
  /Subtype/Form）。条目列 BBox/Matrix/Resources
  类别与计数/Group 透明度组（子类型/色彩空间/
  孤立/镂空）/OC 图层名/结构父键/最后修改/
  元数据流与 PieceInfo 应用有无（内容不导出），
  未识别键只列名；形状不合明示警告并缺省，上限
  1000 个明示截断，Form 流文本抽取口径不变。
  inspect pdf 摘要加 Form XObject 行并展示
  Form XObject 段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 263 批（2026-12-18）：PDF 媒体批注细节

- **审计**：262 批残余相邻面「媒体批注未读」——
  Sound/Movie/Screen/RichMedia/3D 批注只列类型/位置，
  看不到采样参数、剪辑文件、资产清单与激活条件，
  媒体流字节含 Tj 字样还会冒充页面文本。
- **落地**：批注条目带 media（只列不播放不导出）：
  Sound 列采样率/声道/位深/编码/压缩与流字节，
  Movie 列文件（filespec /UF 优先于 /F）/宽高比/
  旋转/海报与激活模式，Screen 列呈现名/剪辑内容
  类型与文件//MK 标题，RichMedia 列资产名（上限
  100 个）/配置数/激活·停用条件，3D 列流字节/
  视图名/激活·停用条件/工具栏·导航器；形状不合
  明示警告、字段缺省不猜。媒体流（声音/3D 流、
  海报、剪辑与资产内嵌文件）从正文抽取排除，
  未挂页/无页树时全对象扫描同样收集排除并明示
  处数。inspect pdf 摘要加媒体计数、批注段展示
  媒体细节，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 264 批（2026-12-18）：PDF 视口测量字典细节

- **审计**：263 批残余相邻面「视口测量字典未读」——
  /VP /Measure 此前只列子类型，看不到比例、单位
  与地理坐标，工程图/地图 PDF 测量口径无从核对。
- **落地**：视口条目带 measure（只列不换算比例、
  不投影）：RL 列 /S 比例说明与 /X、/Y、/D、/A、/T
  数字格式数组（每条上限 100，列换算系数/分母/
  显示形式/小数位数/舍入分母/单位标签/前后缀），
  GEO 列 /GCS 坐标系（类型/EPSG/WKT 有界截断）与
  /GPTS、/LPTS、/Bounds 成对点列（上限 1000 个数）、
  /PCSM 16 数矩阵；未知子类型原样列并警告，未知键
  进 custom，形状不合明示、字段缺省不猜。inspect
  pdf 视口行展示比例/距离单位/EPSG/地理点数，
  docs/office.md 同步，batch252 旧断言同步更新。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 265 批（2026-12-18）：PDF 字体描述符与 CID 宽度细节

- **审计**：264 批残余相邻面「字体描述符与 CID 宽度
  未读」——字体清单只知嵌没嵌入与 Flags 原值，看不
  到字族/粗细/度量、字体文件多大、CID 宽度表覆盖
  多少。
- **落地**：字体条目带 descriptor（只列不应用：
  FontName/FontFamily/FontStretch/FontWeight、Flags
  已知位解码与未知位原值、FontBBox/ItalicAngle/
  Ascent/Descent/Leading/CapHeight/XHeight/StemV/
  StemH/AvgWidth/MaxWidth、CharSet 字形数，未知键
  进 custom）；字体文件另报流字节数/FontFile3 子
  类型/Length1（内容不导出，引用缺失明示）；CID
  另列 /W 宽度组数与声明 CID 总数（数组组与区间
  组，形状不合整组跳过明示、不错位重同步）、/DW2
  竖排缺省、/CIDToGIDMap（Identity 或流字节，映射
  流排除正文抽取）；Type3 另列 FontBBox/FontMatrix。
  inspect pdf 字体行展示字族/粗细/标志与 CID 宽度，
  docs/office.md 同步，batch233/234 旧断言同步更新。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 266 批（2026-12-18）：PDF 图片解码细节

- **审计**：265 批残余相邻面「图片解码细节未读」——
  图片清单只知尺寸/色彩空间/过滤器名，看不到分量
  映射、预测参数、掩膜与外部引用。
- **落地**：图片条目带 decode（/Decode 偶数个有限
  数）、decodeParms（/DecodeParms 逐过滤器
  Predictor/Colors/BitsPerComponent/Columns/
  EarlyChange/Quality/ColorTransform，null 占位、
  未知键只列名）、mask（/Mask 颜色键范围或模板
  掩膜尺寸/过滤器/字节/Decode）、softMaskInData
  （0/1/2）、OPI 版本与有无外部文件（路径不
  导出）、/ID、/StructParent、/Metadata 字节数、
  /PieceInfo 应用数、/AF 关联文件数；只列不解码
  不应用不打开，Metadata/PieceInfo/AF 嵌套流
  （有界递归）排除正文抽取；内嵌图缩写 D/DP
  同认，BI 字典值补 <<>> 解析。形状不合明示
  警告、字段缺省不猜。inspect pdf 图片行展示
  Decode/预测器/掩膜/OPI 等，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 267 批（2026-12-18）：PDF 批注外观特征 /MK

- **审计**：266 批残余相邻面「批注外观特征未读」——
  此前只读 Screen /MK /CA 标题，Widget 按钮等批注的
  旋转、边框与背景色、三态标题与图标整批不可见，
  图标流字节含 Tj 字样还会冒充页面文本。
- **落地**：批注条目带 appearanceCharacteristics
  （只列不应用不渲染）：/R 旋转（0/90/180/270）、
  /BC 与 /BG 颜色分量（0/1/3/4 个 0..1 数，空数组
  透明原样列）、/CA·/RC·/AC 三态标题、/TP 标题
  位置（0..6）、/IF 图标适配（/SW 缩放时机与 /S
  缩放方式，未知枚举原样列并警告；/A 对齐、/FB
  贴合边框，未知键明示）、/I·/RI·/IX 三态图标
  （只报对象号/编码字节，内容不导出），未识别键
  只列名（上限 100）；图标 Form 流与外观流同集排除
  正文抽取，未挂页/无页树全对象扫描同样收集排除
  （collectIconRefs）。形状不合明示警告、字段缺省
  不猜。inspect pdf 批注行展示外观特征，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 268 批（2026-12-18）：PDF 批注几何与线条/FreeText 细节

- **审计**：267 批残余相邻面「批注几何与线条/FreeText
  细节未读」——Line 端点/线端/引线、FreeText 引出线与
  默认外观/样式、矩形差、Popup 关联、Redact 覆盖文本、
  Watermark 固定打印整批不可见。
- **落地**：批注条目带 geometry（按 subtype 门控，
  Widget 字段字典的 /Parent、/DA 不误列，只列不应用
  不渲染）：Line 的 /L 端点、/LE 线端（未知原样列并
  警告）、/LL·/LLE 引线、/CO 标题偏移、/Cap 标题
  居中、/Measure 子类型；FreeText 的 /CL 引出线与
  /DA·/Q·/DS；Square/Circle/Caret/Redact 的 /RD
  矩形差，Redact 的 /OverlayText·/Repeat；/Popup 与
  Popup 的 /Parent 对象号；Watermark 的 /FixedPrint
  矩阵与横/纵位置分数。形状不合明示警告、字段缺省
  不猜。inspect pdf 批注行展示几何，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 269 批（2026-12-18）：PDF 批注通用键细节

- **审计**：268 批残余相邻面「批注通用键未读」——
  图层 /OC、关联文件 /AF、动作 /A 与附加动作 /AA、
  Link /PA 与目标名/视图、边框效果 /BE、语言 /Lang、
  富文本 /RC、扩展数据 /ExData 整批不可见，/AF 内嵌
  流字节含 Tj 字样还会冒充页面文本。
- **落地**：批注条目带 common（只列不应用不执行不
  打开）：/OC 图层名/对象号/类型（OCG/OCMD，未知
  原样列并警告）与 OCMD 图层组数；/AF 关联文件计数，
  内嵌流排除正文，未挂页同样全对象扫描收集排除
  （只认带 /Subtype 且非 Image/Form 的批注形态字典，
  Catalog/页/图片的 /AF 不冒充批注计数）；/A 动作
  类型与 /AA 触发键+动作类型（上限 100 条，脚本原文
  不列）；Link /PA 页动作类型与目标名/显式视图
  （非 GoTo 动作带 /D 不误列本地目标）；/BE 边框效果
  样式/强度（未知样式原样列并警告）；/Lang 语言；
  /RC 富文本字数（标记内容不列）；/ExData 键名
  （上限 100，只列名不列值）。形状不合明示警告、
  字段缺省不猜。inspect pdf 批注行展示通用键，
  docs/office.md 同步，batch216 旧断言同步更新。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 270 批（2026-12-18）：PDF 字段选中项与签名字段锁定/种子值

- **审计**：269 批残余相邻面「字段选中项与签名字段
  锁定/种子值未读」——Ch 字段选中了哪几项、列表首项
  在哪、Sig 字段签后锁定哪些字段、种子值要求什么
  处理器/摘要/原因整批不可见。
- **落地**：字段带 selectedIndices（/I 单数或数组归一、
  非负整数、上限 100）、topIndex（/TI 非负整数）、
  signatureLock（/Lock 的 Type/Action——All/Include/
  Exclude，未知原样列并警告——与 Fields 字段名上限
  100、未识别键只列名不列值）与 seedValue（/SV 的
  Type/Filter/SubFilter/DigestMethod 名清单/Reasons
  原因上限 100/MDP 允许修改级别/Ff 标志原值不解码
  猜测、未识别键只列名），只列不应用不锁定不签名；
  形状不合明示警告、字段缺省不猜。inspect pdf 表单
  字段行同步展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 271 批（2026-12-18）：PDF 图层配置细节

- **审计**：270 批残余相邻面「图层配置细节未读」——
  默认配置 /D 与备选配置 /Configs 此前只列名字，看不
  到各配置开/关/锁定哪些图层、单选组与列示模式。
- **落地**：结果新增 layerConfigs（默认配置在前标
  isDefault、备选随后，只列不应用不切换，备选不应用
  默认状态仍按 /D）：/Name、/Creator、/BaseState
  （未知原样列并警告）、/Intent、/ListMode（未知原样
  列并警告）、/ON、/OFF、/Locked 图层名清单（引用不
  在 /OCGs 以对象号明示）、/Order 分组名、/RBGroups
  单选组、/AS 条目数、未识别键只列名，各上限 100；
  非字典备选配置留空条目与名称清单对齐。形状不合
  明示警告、字段缺省不猜。inspect pdf 图层段逐条
  展示配置细节，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 272 批（2026-12-18）：PDF 图层用途细节

- **审计**：271 批残余相邻面「图层用途细节未读」——
  /Usage 此前只列创建者/语言/缩放/打印·查看·导出
  状态，Language /Preferred、Print /Subtype、User
  /Type·/Name 与未识别键整批不可见，子字典/状态/
  缩放形状不合还静默丢弃。
- **落地**：usage 带 languagePreferred、printSubtype、
  userType（Ind/Title/Org，未知原样列并警告）、
  userNames（单字符串或字符串数组归一，上限 100）、
  customKeys（未识别键只列名，上限 100），只列不按
  用途切换图层；打印/查看/导出状态与 /PageElement
  未知值原样列并警告，缩放须非负数、/min 大于
  /max 明示，/Usage 与各子字典/字段形状不合明示
  警告、字段缺省不猜。inspect pdf 图层行展示用途
  细节，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 273 批（2026-12-18）：PDF 签名构建属性与引用细节

- **审计**：272 批残余相邻面「签名构建属性与引用细节
  未读」——此前签名只列变换方法名，看不到构建处理器/
  应用、认证方式与各变换的参数（DocMDP 级别、FieldMDP
  锁定字段、UR3 允许操作、摘要方法）。
- **落地**：签名带 handlerRevision（/R）、authTime/
  authType（/Prop_AuthTime/Type，未知方式原样列并
  警告）、buildProperties（/Prop_Build 的 /Filter 与
  /App 名称/修订/日期规范化，App 另有 /OS 与
  /NonEFontNoWarn，未识别键只列名不列值）与 references
  逐条（类型/变换方法//Data 对象号/摘要方法、摘要值
  只报字节数不导出、/DigestLocation、变换参数的版本/
  DocMDP 级别/FieldMDP 动作与字段/UR·UR3 允许操作/
  /Msg，未识别键只列名），只列不验证不应用；形状不合
  明示警告、字段缺省不猜。inspect pdf 签名行同步展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 274 批（2026-12-18）：PDF 开发者扩展

- **审计**：273 批残余相邻面「Catalog /Extensions
  开发者扩展未读」——文档声明用了哪家扩展、基于哪个
  PDF 版本、扩展级别多少整批不可见。
- **落地**：结果新增 developerExtensions（只列不应用、
  /URL 只列不打开）：逐开发者前缀列对象号、/Type
  （应为 DeveloperExtensions，未知原样列并警告）、
  /BaseVersion 基础版本（未知版本原样列并警告）、
  /ExtensionLevel 扩展级别（非负整数）、
  /ExtensionRevision 修订标识、/URL 说明地址，
  未识别键只列名不列值（上限 100 个前缀/键），条目
  不是字典或引用缺失只列形态/对象号明示；形状不合
  明示警告、字段缺省不猜。inspect pdf 文档设置行加
  开发者扩展计数，段内逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 275 批（2026-12-18）：PDF 文档部件层级

- **审计**：274 批残余相邻面「Catalog /DPartRoot 文档
  部件层级未读」——文档按作业/集合分了几层、各部件
  覆盖哪几页、带什么生产元数据整批不可见。
- **落地**：结果新增 documentPartRoot（只列不应用）：
  根列对象号、/Type（应为 DPartRoot，未知原样列并
  警告）、/RecordLevel 记录层级数、/NodeNameList
  各层级名（上限 100），未识别键只列名不列值；
  部件树深度优先逐条列深度/对象号//Type（应为
  DPart）//Start、/End 起止页（页引用按页树换算，
  非页引用明示忽略）//DParts 直挂页数与 /DPM
  元数据（有界字符串化，上限 100 键），成环/超深
  32/超 1000 个/引用缺失/形状不合明示警告、字段
  缺省不猜。inspect pdf 文档设置行加文档部件计数，
  段内逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 276 批（2026-12-18）：PDF trailer 其余字段

- **审计**：275 批残余相邻面「最新 trailer 其余字段
  未读」——文件结构此前只列 trailer /Size、/ID、
  /Root，/Info 信息字典对象、/Prev 增量更新链偏移、
  /XRefStm 混合文件补充段偏移与未识别键整批不可见。
- **落地**：fileStructure 带 infoObjectNum、prevOffset、
  xrefStmOffset（偏移原样）与 trailerCustomKeys
  （未识别键只列名不列值，上限 100，已知键含 xref
  流字典键），只列不应用，只认最新 trailer（xref
  首段或回退时最后一个 trailer 字典，旧段不混列），
  形状不合明示警告、字段缺省不猜。inspect pdf 文件
  结构段逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 277 批（2026-12-18）：PDF 命名页名字树

- **审计**：276 批残余相邻面「/Names /Pages 命名页
  未读」——名字树此前读了 Dests/AP/Templates/
  Renditions/AlternatePresentations/IDS/URLS/
  EmbeddedFiles/JavaScript，唯独 /Pages 命名页整批
  不可见，厂商自加的名字树也无从知晓。
- **落地**：结果新增 namedPages（只列不跳转）：逐条
  列键/对象号/所在页（值引用页树内页时换算，引用
  页树外对象明示页号未读不猜）/Type（不是 Page
  原样列并警告），同名先到者胜、上限 1000 条，
  成环/超深/坏形状明示；nameTreeCustomKeys 列
  未识别名字树键（只列名不列值，上限 100，截断
  明示）。inspect pdf 文档设置行加命名页/未识别
  名字树计数，段内逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 278 批（2026-12-18）：PDF Catalog 未识别键

- **审计**：277 批残余相邻面「Catalog 未识别键未读」——
  Catalog 标准键逐批读完，厂商自加键整批不可见。
- **落地**：结果新增 catalogCustomKeys（只列名不列值）：
  逐条列键名/值形态/对象号（引用缺失明示警告）/字典·
  数组计数，值绝不导出，上限 100 截断明示；已知标准键
  （Type/Version/Extensions/Pages/PageLabels/Names/
  Dests/ViewerPreferences/PageLayout/PageMode/Outlines/
  Threads/OpenAction/AA/URI/AcroForm/Metadata/
  StructTreeRoot/MarkInfo/Lang/SpiderInfo/OutputIntents/
  PieceInfo/OCProperties/Perms/Legal/Requirements/
  Collection/NeedsRendering/AF/DPartRoot/DSS）不列。
  inspect pdf 文档设置行加 Catalog 未识别键计数，段内
  逐条展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 279 批（2026-12-18）：PDF 页级 BoxColorInfo 框线

- **审计**：278 批残余相邻面「页级 /BoxColorInfo 未读」——
  页框尺寸（Media/Crop/Bleed/Trim/ArtBox）此前已列，
  各框框线的颜色/宽度/样式/虚线整批不可见，印刷
  核对框线口径无据。
- **落地**：pageExtras 带 boxColorInfo（只列不绘制）：
  CropBox/BleedBox/TrimBox/ArtBox 固定序逐框列 /C
  RGB 颜色（三个 0..1 数）、/W 线宽（非负数）、/S
  样式（S 实线/D 虚线，未知原样列并警告）、/D 虚线
  段长（非负数数组，上限 100 个截断明示）；未知键进
  custom、顶层未知键进 boxColorInfoCustom，形状不合/
  引用缺失明示忽略不猜；仅含 /BoxColorInfo 的页也列，
  无 Catalog 时页树可用也照读。inspect pdf 页其余
  页键行展示框线，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 280 批（2026-12-18）：PDF 页级未识别键与 StructParents

- **审计**：279 批残余相邻面「页级未识别键与
  /StructParents 未读」——Catalog 未识别键已列，
  页级厂商自加键整批不可见，结构父键只作内部
  ParentTree 对照不露面。
- **落地**：pageExtras 带 structParents（非负整数
  才列，形状不合明示）与 customKeys（只列键名/
  值形态/对象号/字典·数组计数，值绝不导出、嵌套
  流排除正文，上限 100 截断明示；已知标准页键
  不列，含别处已读的页键）。inspect pdf 页其余
  页键行展示结构父键与未识别键，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 281 批（2026-12-18）：PDF 页树中间节点与 /Count 核对

- **审计**：280 批残余相邻面「页树中间节点未读」——
  页序与每页几何已列，中间 /Pages 节点整批不可见：
  各节点 /Count 声明页数与实际叶子页数对不对得上、
  哪层带可继承键、厂商在节点上自加什么键无从核对。
- **落地**：结果新增 pageTreeNodes（只列不应用）：
  沿 Catalog /Pages（无 Catalog 回退唯一未被 /Kids
  引用的 /Type/Pages 根，同页序口径）先序逐节点列
  深度//Count 声明页数/直接子项数/实际叶子页数/
  首末页序/可继承键（Resources/MediaBox/CropBox/
  Rotate）/未识别节点键（只列名不列值、嵌套流排除
  正文，上限 100）；声明与实际不一致、成环/超深 32/
  超 1000 个节点/引用缺失/形状不合明示不猜。inspect
  pdf 文档设置行加页树节点计数、段内逐条展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 282 批（2026-12-18）：PDF 每页 /Contents 内容流清单

- **审计**：281 批残余相邻面「页内容流未读」——页树
  节点与每页几何已列，内容流此前只合并抽文本：每页
  几条流、各流编码字节/过滤器、哪条被多页共享、
  哪条引用缺失整批不可见。
- **落地**：结果新增 pageContents（只列不解码，不改
  正文抽取口径）：按页序逐页列（单引用一条、数组含
  间接数组按序逐条，上限 100 条截断明示；无
  /Contents 或空数组为空清单表示空白页）流对象号/
  /Length 编码字节//Filter 名清单//DecodeParms·/DP
  有无/跨页共享页序，合计字节仅全部认得出且未截断
  才列；对象缺失/无流数据/形状不合明示不猜。inspect
  pdf 文档设置行加页内容流计数、段内逐页展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 283 批（2026-12-18）：PDF 每页 /Resources 资源字典清单

- **审计**：282 批残余相邻面「页资源字典未读」——字体/
  图片/图形/Form 各清单分开列，每页资源字典全貌整批
  不可见：资源是本页自带还是祖先继承、哪几页共享同一
  字典、/ProcSet 声明了什么、厂商自加了什么顶层键。
- **落地**：结果新增 pageResources（只列不应用不渲染）：
  按页序逐页列（祖先继承近者胜）来源（own/inherited/
  none）与提供者对象号、字典对象号与跨页共享页序、已
  知类别（Font/XObject/ExtGState/ColorSpace/Pattern/
  Shading/Properties）逐类资源名（上限 100 个截断明示、
  总数保留）、/ProcSet 名清单、未识别顶层键（只列名
  不列值、嵌套流排除正文，上限 100）；类别不是字典/
  引用缺失/形状不合明示不猜，无资源字典标 none 不冒
  充空字典。inspect pdf 文档设置行加页资源字典计数、
  段内逐页展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 284 批（2026-12-18）：PDF 每页 /Annots 数组清单

- **审计**：283 批残余相邻面「页批注数组未读」——批注
  逐条列（annotations），但每页 /Annots 数组本身整批
  不可见：数组是间接对象还是内嵌、哪几页共享同一数
  组、条目是引用还是内嵌字典、同一对象在本页重复出
  现或跨页共享、哪条引用缺失。
- **落地**：结果新增 pageAnnots（只列不应用不渲染）：
  按页序逐页列间接数组对象号与跨页共享数组、条目总
  数（上限 100 条截断明示、总数保留）、逐条对象号/
  /Subtype/内嵌字典标记/同页重复/跨页共享；无
  /Annots 或空数组总数为 0；数组不是数组或引用缺
  失、条目不是字典/引用缺失明示不猜。inspect pdf
  文档设置行加页批注数组计数、段内逐页展示，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 285 批（2026-12-18）：PDF 每页 /Thumb 缩略图清单

- **审计**：284 批残余相邻面「页缩略图未读」——缩略图
  此前只在图片清单打 thumbnail 标记，哪几页带缩略
  图、几页共享同一对象、哪页引用缺失或形状不合整批
  不可见。
- **落地**：结果新增 pageThumbs（只列不解码不导出）：
  仅列带 /Thumb 的页，列对象号/内嵌字典标记/跨页共
  享/Subtype（非 Image 原样列并警告）/尺寸/位深/色彩
  空间/过滤器/编码字节/ImageMask；引用缺失/不是字
  典/无流数据/字段形状不合明示不猜，图片清单的
  thumbnail 条目口径不变。inspect pdf 文档设置行加
  页缩略图计数、段内逐页展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 286 批（2026-12-18）：PDF 大纲根 /Outlines 清单

- **审计**：285 批残余相邻面「大纲根未读」——条目逐条
  列，根字典整批不可见：声明 /Count 与实际条目对不
  对得上、/First 与 /Last 指哪、厂商自加了什么键无从
  核对；内嵌根字典（Catalog /Outlines 直写字典）此前
  整批漏读。
- **落地**：结果新增 outlineRoot（只列不应用，无
  /Outlines 缺省）：根对象号/内嵌标记//Type（非
  Outlines 原样列并警告）//First 与 /Last 对象号/
  /Count 声明值与实际条目/顶层条目/最深层级对照、
  未识别键只列名不列值（上限 100）；声明绝对值超过
  实际条目、First/Last 与实际首末条目对不上明示警告
  不改写，坏形状/引用缺失明示不猜，内嵌根字典与引用
  同口径。inspect pdf 大纲行加根信息、段首行展示，
  docs/office.md 同步，batch215 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 287 批（2026-12-19）：PDF 文章线索 bead 逐条清单

- **审计**：286 批残余相邻面「文章线索 bead 未读」——
  线索只列信息字典与 bead 数/页序，bead 在哪页哪块
  矩形、前后链指哪、线索与信息字典厂商自加了什么键
  整批不可见。
- **落地**：线索带对象号/内嵌标记/Type（非 Thread
  原样列并警告）、线索与 /I 信息字典未识别键（只列名
  不列值，上限 100，嵌套流排除正文），beads 逐条列
  对象号/内嵌/Type（非 Bead 原样列并警告）/T 线索
  对象号/N 与 /V 前后 bead 对象号/P 页（页树换算、
  页对象号原样保留）/R 矩形（四个有限数，间接数组
  同认）、未识别键只列名；只列不跟随阅读，形状不合/
  引用缺失/成环明示不猜，beadCount/pages 口径不变。
  inspect pdf 文档设置行加 bead 总数、段内逐条展示，
  docs/office.md 同步，batch246 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 288 批（2026-12-19）：PDF 附件 filespec 细节与 /EF 双流

- **审计**：287 批残余相邻面「附件 filespec 细节未读」——
  附件只列文件名/MIME/大小，filespec 对象号与厂商自加
  键整批不可见；/EF 双流（/F 与 /UF）此前只读 /UF
  优先的一条，另一条不可见且未排除正文抽取，字节含
  Tj 字样还会冒充页面文本。
- **落地**：条目带 spec（只列不打开）：filespec 对象号/
  内嵌标记、/Type 原样（非 Filespec 明示警告）、
  filespec 与 /EF 未识别键只列名不列值（上限 100，
  嵌套流排除正文）；/EF 双流逐条列对象号//Length
  编码字节//Filter 名清单/有无解码参数/MIME//Params
  与流字典未识别键，双流都登记排除正文，顶层
  MIME/Size/日期/CheckSum 仍 /UF 优先、对象缺失回退
  /F；形状不合明示不猜。inspect pdf 附件行展示
  filespec 与双流，docs/office.md 同步，batch222/223
  旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 289 批（2026-12-19）：PDF AcroForm 字段树节点清单

- **审计**：288 批残余相邻面「字段树中间节点未读」——
  此前只列终端字段，中间节点层级、对象号、父子关系、
  有效类型是否继承、Widget 计数整批不可见，厂商自加
  键的嵌套流还会冒充页面文本。
- **落地**：结果新增 formFieldNodes（只列不填表）：先序
  逐节点列全名/部分名/深度/对象号（内嵌标 inline）/
  父对象号（/Parent 声明优先，与实际树父不一致明示
  警告不改写、非引用明示）/有效 /FT（继承标
  typeInherited）/是否终端/是否与 Widget 合并/直接
  子项与子字段·Widget 计数/Widget 页/未识别键（只列
  名不列值，上限 100，嵌套流排除正文，上限 1000 个
  节点明示截断）。inspect pdf 摘要加字段树节点计数、
  展示字段树段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 290 批（2026-12-19）：PDF MarkInfo 与 StructTreeRoot 根清单

- **审计**：289 批残余相邻面「MarkInfo 与结构树根未读」——
  此前只读 /Marked 布尔与结构元素，UserProperties/
  Suspects、根对象号/类型/根子项与实际元素对照、各表
  有无、厂商自加键整批不可见，未识别键的嵌套流还会
  冒充页面文本。
- **落地**：结果新增 markInfo（只列不应用）：对象号/内嵌
  标记、Marked（有 MarkInfo 无 /Marked 缺省 false）/
  UserProperties/Suspects 布尔（形状不合明示省略）、
  未识别键（只列名不列值，上限 100，嵌套流排除正文）；
  structureRoot（只列不应用）：对象号/内嵌标记、/Type
  原样（非 StructTreeRoot 明示警告）、/K 根子项数与
  实际元素数/最深层级对照、RoleMap/ClassMap/
  ParentTree/IDTree 有无、未识别键同口径。无
  /MarkInfo/根或形状不合缺省，marked 旧字段口径不变。
  inspect pdf 结构树行加 UserProperties/Suspects 与根
  信息、段首展示两清单，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 291 批（2026-12-19）：PDF StructElem 细节与 MCR/OBJR 未识别键

- **审计**：290 批残余相邻面「StructElem 细节未读」——
  元素只列类型/文本/类/属性，/Type、/P 父链、发音、
  关联文件与厂商自加键整批不可见，/AF 嵌套流字节含
  Tj 字样还会冒充页面文本；MCR 所属内容流与 MCR/OBJR
  未识别键同样不可见。
- **落地**：元素带 elementType（/Type 原样，非 StructElem
  明示警告）、parentObjectNum（/P 声明父对象号，与实际
  树父不一致/指向缺失明示两处都列不改写）、phoneme/
  phoneticAlphabet（有界截断，只列不朗读）、
  associatedFiles（/AF 关联文件计数，只计数不打开、
  嵌套流排除正文）、customKeys（未识别键只列名不列值，
  上限 100，嵌套流排除正文）；MCR 带 streamObjectNum/
  streamOwnerObjectNum（/Stm//StmOwn，只列不解码）与
  customKeys，OBJR 带 customKeys。形状不合明示不猜。
  inspect pdf 结构树段元素行展示父/发音/关联文件/
  未识别键与 MCID 所属流，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 292 批（2026-12-19）：PDF 结构属性对象清单

- **审计**：291 批残余相邻面「结构属性对象未读」——
  属性只展平合并，看不到每个属性字典是内嵌还是间接
  对象、/O 归属、数组形态修订号与键清单，坏条目还
  静默跳过，属性值嵌套流字节含 Tj 字样还会冒充
  页面文本。
- **落地**：元素带 attributeObjects（/A 逐字典对象号/
  内嵌标记、owner、revision、keys 上限 100），
  ClassMap 各类同样带 attributeObjects；孤立/重复
  修订号、坏条目、引用缺失、/O 形状不合明示不猜，
  属性值嵌套流排除正文抽取，展平 attributes 口径
  不变。inspect pdf 结构树段元素行与 ClassMap 类行
  展示属性对象，docs/office.md 同步，batch245 旧
  精确断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

### 第 293 批（2026-12-19）：PDF 每页 /Properties 属性表清单

- **审计**：292 批残余相邻面「页 /Properties 属性表
  未读」——此前 /Properties 只抽 OCG/OCMD 进图层清单，
  Span 的 /Alt//ActualText//E//Lang、Artifact 的
  /Type//Subtype//BBox//Attached、属性表里的 /OC
  引用与厂商自加键整批不可见，嵌套流字节含 Tj 字样
  还会冒充页面文本。
- **落地**：结果新增 pageProperties（仅列带
  /Properties 的页，资源字典祖先继承近者胜，只列不
  应用）：逐条列资源名/对象号/内嵌/跨页共享、
  /Type//Subtype 原样、/OC 图层引用与类型、OCG
  /Name、OCMD /OCGs 数、属性文本（有界截断 2000
  字）、/BBox//Attached//MCID、未识别键只列名不列
  值（上限 100）；条目不是字典/引用缺失/字段形状不
  合明示不猜，嵌套流排除正文抽取。inspect pdf 文档
  设置行加页属性表计数、段内逐页展示，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、Form/批注外观 Resources
  的非图层属性表未读（图层成员关系第 243 批已列）、
  空口令自动解密未做（不试密码）、工具/网关写面接线、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿
  后升 patch 版，本批不升版、不打 tag）。

### 第 294 批（2026-12-19）：PDF 容器 /Properties 属性表清单

- **审计**：293 批残余「Form/批注外观 Resources 的
  非图层属性表未读」——页级 /Properties 已列，容器
  Resources 里的 Span/Artifact 属性、/OC 引用与厂商
  自加键整批不可见，嵌套流字节含 Tj 字样还会冒充
  页面文本（图层成员关系第 243 批已列）。
- **落地**：结果新增 containerProperties（仅列带
  /Properties 的容器，只列不应用）：沿第 262 批 Form
  清单同一遍历——各页 Resources（祖先继承、近者胜）
  →Form XObject 与平铺图案 Resources 嵌套递归（同
  上下文同一对象只列一次防成环）、挂页/未挂页批注
  /AP 外观流本身与外观 Resources 里的 Form/图案、
  AcroForm /DR 本身与其 Form/图案、未被引用的孤儿
  Form 附末尾页属不明；逐处列容器种类/所在页/资源
  名/对象号/内嵌/批注与 AcroForm 来源/外观种类与
  状态，条目口径同第 293 批（parsePropertiesDict
  共用解析，页级警告文案不变），上限 1000 处容器
  明示截断，形状不合/引用缺失明示不猜，嵌套流排除
  正文抽取。inspect pdf 文档设置行加容器属性表
  计数、段内逐处展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 295 批（2026-12-19）：PDF 通用 marked-content 段/点清单

- **审计**：294 批残余相邻面「通用 marked-content
  段未读」——内容流此前只列 /OC 段显隐，Span/Artifact/P
  等段的标签、属性资源名/内嵌字典、MCID/Alt/
  ActualText 与 EMC 是否配对整批不可见。
- **落地**：结果新增 markedContentSegments，与 /OC
  段同一扫描（页内容流→Form Do 递归接续深度、挂页/
  未挂页批注外观，只列不应用）：逐处列标签/操作符
  （BDC/BMC/DP/MP）/深度/EMC 是否配对关闭、属性
  资源名与对象号或内嵌字典标记，属性摘要口径同
  第 293 批（Type/Subtype/OC 引用/OCG 名/OCMD
  图层数/属性文本有界截断/BBox/Attached/MCID、
  未识别键只列名不列值上限 100）；资源名查不到/
  操作数形状不合/内嵌字典字段形状不合明示不猜
  （/OC 既有警告不重复，资源名指向的字典字段已在
  页/容器属性表警告过不重复），上限 1000 处明示
  截断，/OC 显隐口径不变。inspect pdf 图层行加
  段/点计数、图层段逐处展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 296 批（2026-12-19）：PDF 字体 ToUnicode CMap 与 /Differences 细节

- **审计**：295 批残余相邻面「字体 ToUnicode CMap
  与 /Differences 细节未读」——字体只列 ToUnicode
  有无与 Differences 字形名数，CMap 码长/映射数、
  Differences 码段与可解数、编码/字体字典厂商自加
  键整批不可见，未识别键嵌套流还会冒充页面文本。
- **落地**：字体条目带 toUnicodeObjectNum/
  toUnicodeBytes/toUnicodeCodeSize/
  toUnicodeMappedCodes 与 bfchar/bfrange/codespace
  计数（只计数不导出映射，解析口径同第 173 批；
  对象缺失/无流/非流引用/空映射明示警告）；
  /Differences 带码段与字形名可解/未解数（坏条目
  明示跳过不猜）；encodingCustomKeys/customKeys
  只列名不列值（上限 100、截断明示），嵌套流排除
  正文抽取。inspect pdf 字体行展示码段/可解数、
  CMap 映射与未识别键，docs/office.md 同步，
  batch233 旧精确断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 297 批（2026-12-19）：PDF ExtGState 函数/半色调/软掩膜细节

- **审计**：296 批残余相邻面「ExtGState 函数/半色调/
  软掩膜细节未读」——传递/黑版/底色函数、/HT 半色调
  与 /SMask 此前只标有无，/Font 未读，看不到函数类型
  与参数、半色调频率/角度/网点、掩膜组与背景色。
- **落地**：条目带 transferFunctions/
  transferFunctions2（数组形态逐条）与
  blackGenerationFunction/undercolorRemovalFunction
  等函数摘要（名字形态只列名，字典形态列
  /FunctionType 与 Domain/Range/C0/C1/Encode/Decode/
  Bounds 计数、指数、采样尺寸/位深、子函数数与流
  字节，未识别键只列名不列值，只列不求值）；
  halftoneDetail 列类型/频率/角度/网点函数/精确网屏/
  传递函数，Type 5 逐色剂，Type 6/10/16 阈值流只报
  尺寸与字节；softMaskDetail 列子类型/透明度组
  对象号/背景色/传递函数；fontBaseFont/
  fontObjectNum/fontSize 列 /Font。未知枚举/函数名
  原样列并警告，形状不合/引用缺失明示不猜，函数与
  阈值流排除正文抽取。inspect pdf 图形资源行展示
  传递函数/半色调/掩膜组/字体，docs/office.md 同步，
  batch261 旧精确断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 298 批（2026-12-19）：PDF ColorSpace 色调变换/属性与 Cal/Lab 细节

- **审计**：297 批残余相邻面「ColorSpace 色调变换/
  属性与 Cal/Lab 细节未读」——Separation/DeviceN
  色调变换此前只标有无，DeviceN 属性、CalRGB
  Gamma/Matrix、黑点、Range 实际值与参数字典
  未识别键整批不可见。
- **落地**：条目带 tintTransformFunction 函数摘要
  （口径同第 297 批，只列不求值）；DeviceN 属性列
  deviceNSubtype（未知原样列并警告）/
  attributeColorants（只列名）/processColorSpace/
  processColorants/mixingHints（只列键名）；
  CalGray/CalRGB/Lab 列 blackPoint，CalRGB 的
  Gamma 三元组进 gammaValues、/Matrix 九元组进
  calMatrix（CalGray 标量 Gamma 口径不变，Lab 的
  Gamma 不再误列、进未识别键）；rangeValues 列
  Range 实际数值（上限 8 个）；ICC profile/参数/
  DeviceN 属性字典未识别键进 customKeys（只列名
  不列值，上限 100）；Indexed 查找表另列
  lookupObjectNum。形状不合/引用缺失明示不猜，
  函数与查找表流排除正文抽取。inspect pdf 图形
  资源行展示色调变换/属性/过程空间/白点/黑点/
  Gamma/范围，docs/office.md 同步，batch261 旧
  精确断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 299 批（2026-12-19）：PDF Pattern/Shading 细节

- **审计**：298 批残余相邻面「Pattern/Shading 细节
  未读」——渐变函数此前只计数、Coords/Domain 只
  计数，网格位宽/Decode、图案 Resources/ExtGState
  与字典未识别键整批不可见。
- **落地**：Shading 条目与 PatternType 2 内嵌
  /Shading 共用 shadingDetail（对象号/内嵌、类型、
  色彩空间、背景/BBox/抗锯齿、函数逐条摘要口径
  同第 297 批、Coords/Domain 实际数值上限 8 个、
  Extend、网格 BitsPerCoordinate/BitsPerComponent/
  BitsPerFlag/VerticesPerRow、Decode 上限 16 个、
  流字节、未识别键只列名不列值上限 100，旧扁平
  字段同口径回填）；Pattern 另列 /Resources 类别
  与计数（上限 100 类）、/ExtGState 有无与对象号、
  未识别键，PaintType/TilingType//Type 未知值原样
  列并警告。形状不合/引用缺失明示不猜，函数与
  网格流排除正文抽取。inspect pdf 图形资源行
  展示渐变函数/坐标/定义域/网格位宽/图案资源，
  docs/office.md 同步，batch261 旧精确断言同步
  新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 300 批（2026-12-19）：PDF 其余 XObject 清单

- **审计**：299 批残余相邻面「其余 XObject 未读」
  ——Resources /XObject 里 /Subtype 不是 Form/Image
  的条目（PostScript /PS、未知子类型、缺 /Subtype）
  整批不可见，流字节含 Tj 字样还会冒充页面文本。
- **落地**：结果带 otherXObjects（只列不执行不
  渲染）：页 Resources（祖先继承、近者胜）、Form/
  图案 Resources 嵌套递归（同上下文同一对象只展开
  一次防成环）、挂页/未挂页批注 /AP 外观流
  Resources（annotation 标记、同名同对象去重）、
  AcroForm /DR 单列，未被引用的 /Type/XObject
  孤儿对象（或无 Type 的 /PS）附末尾页属不明。
  条目列子类型/Type 原样（未知原样列并警告）、PS
  /Level1、流字节、/Filter 与 /DecodeParms 有无、
  /F 外部文件只标有无路径不导出、/FFilter、
  BBox/Matrix、Resources 类别与计数、/OC 图层、
  结构父键、最后修改、Metadata/PieceInfo/AF 有无
  与计数、未识别键只列名不列值（上限 100）；条目
  流与未识别键/Metadata/PieceInfo/AF 嵌套流排除
  正文抽取，上限 1000 个明示截断，形状不合明示
  不猜。inspect pdf 摘要加其余 XObject 行并展示
  其余 XObject 段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 301 批（2026-12-19）：PDF 动作细节

- **审计**：300 批残余相邻面「动作细节未读」——动作
  此前只列类型与 URI/文件/目标页，看不到目标视图、
  提交标志与各类型专属参数，脚本流与厂商自加键的
  嵌套流字节含 Tj 字样还会冒充页面文本。
- **落地**：条目带目标视图与参数（GoTo/GoToR/GoToE，
  口径同大纲目标）、URI /IsMap、GoToR/GoToE/Launch
  /NewWindow、Hide /H 显示位、SubmitForm /Flags
  原值与已知位解码（未知位原值另列）及
  SubmitForm/ResetForm 字段名清单（上限 100，字段
  字典引用认 /T）、SetOCGState /State 逐组状态与
  图层名（未知状态原样列并警告）与 /PreserveRB、
  Sound 对象号/音量（-1..1）/同步·重复·混合、
  Movie 操作（未知原样列并警告）与批注对象号、
  Rendition 操作码（0..4）与呈现/批注对象号、
  GoTo3DView 批注对象号与视图名/序号/对象号、
  Thread bead 对象号或序号（分列不混淆）、GoToE
  /T 关系/内嵌文件名/页号、Launch /Mac 与 /Unix
  文件、未识别键（只列名不列值，上限 100）；只列
  不执行不打开不提交不切换不播放，形状不合明示
  警告、字段缺省不猜，脚本流与未识别键嵌套流
  排除正文抽取。inspect pdf 动作行同步展示细节，
  docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 302 批（2026-12-19）：PDF XFA 包清单

- **审计**：301 批残余相邻面「XFA 包清单未读」——此前
  只解析 datasets/template 两包，config/localeSet/
  connectionSet 等其余包整批不可见，包流字节含 Tj
  字样还会冒充页面文本。
- **落地**：结果带 xfaPackets（只列不解析其余包）：
  包数组逐对列包名（重复包名标 duplicate、解析认
  先到者，未知包名原样列并警告）与流对象号，单流
  形态一条 singleStream（整份 XDP，childElements
  为根元素直属子元素名即内含包名，上限 100）；逐包
  列解压后字节数、流字典 /Length 编码字节、/Filter
  名清单、有无解码参数、BOM（无标记缺省不冒充
  声明）、XML 根元素本地名（与包名对不上明示警告）、
  流字典未识别键（只列名不列值，上限 100）。包名
  非字符串/奇数条目/非流引用/引用缺失/无流数据
  明示不猜，包清单上限 100 明示截断；包流与未识别
  键嵌套流排除正文抽取。inspect pdf 摘要加 XFA 包
  计数、展示 XFA 包段，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 303 批（2026-12-19）：PDF 文档元数据来源清单

- **审计**：302 批残余相邻面「文档元数据来源未读」——
  Info 此前只列字段值，看不到来自 trailer /Info 还是
  无 xref 回退扫描、对象号与非字符串条目（此前静默
  丢弃）；Catalog /Metadata XMP 流此前只解析内容，
  流对象号/类型/字节/过滤器/未识别键整批不可见，
  流字节含 Tj 字样还会冒充页面文本。
- **落地**：结果带 metadataSources（只列不应用）：
  Info 条目列来源（trailer/fallback）/对象号/条目
  总数/已知字段数/其余键名与未读键名（只列名不列
  值，各上限 100，未读条目嵌套流排除正文）；XMP
  条目列流对象号（内嵌字典标 inline、只列不解析）/
  /Type·/Subtype 原样（非 Metadata/XML 明示警告）/
  解压后字节//Length 编码字节//Filter 名清单/有无
  解码参数/BOM（无标记缺省不冒充声明）/XML 根元素
  本地名/流字典未识别键（只列名不列值，上限 100，
  嵌套流排除正文）。引用缺失/无流/形状不合明示
  不猜，XMP 流本身排除正文抽取（extractDocumentMetadata
  提前到 allStreams 组装前，警告顺序不变）。inspect
  pdf 文档元数据段同步展示来源行，docs/office.md
  同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 304 批（2026-12-19）：PDF 页码标签区间清单

- **审计**：303 批残余相邻面「页码标签区间未读」——
  每页标签此前已算，但区间本身整批不可见：几段、
  各覆盖哪几页、样式/前缀/起始值、节点 /Limits 与
  厂商自加键无从核对，/Nums 奇数条目、/P 非字符串
  等坏形状此前静默丢弃，未识别键嵌套流字节含 Tj
  字样还会冒充页面文本。
- **落地**：结果带 pageLabelRanges（只列不应用，无
  /PageLabels 或无页树为空）：逐区间列起始索引/起始
  页/实际覆盖末页与页数（下一区间或末页截断，起始
  超出页数标 beyondPageCount 明示不覆盖任何页）、
  /S 样式、/P 前缀、/St 起始值、区间字典与数字树
  节点来源（对象号/内嵌）、节点 /Limits、未识别键
  （只列名不列值，上限 100，嵌套流排除正文；无页树
  未读时同样排除）与覆盖首末页标签。/Nums 奇数
  条目、/Nums//Kids 非数组、/P 非字符串、/Limits
  形状不合明示不猜，重复索引仍先到者胜，每页标签
  口径不变。inspect pdf 页面几何行加区间计数、页面
  段逐区间展示，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 305 批（2026-12-19）：PDF OutputIntent 细节

- **审计**：304 批残余相邻面「OutputIntent 细节未读」——
  输出意图此前只列子类型/条件/注册表/说明与 ICC 对象号/
  解压后字节/分量/备用空间，条目对象号、/Type、ICC
  编码字节/过滤器/解码参数、/DestOutputProfileRef 与
  厂商自加键整批不可见；ICC 流解不开时整条 ICC 未读，
  字典细节一并丢失。
- **落地**：条目带 objectNum/inline、type（不是
  OutputIntent 原样列并警告）、profileEncodedBytes、
  profileFilters、profileHasDecodeParms、profileCustomKeys
  与 customKeys（未识别键只列名不列值，上限 100，嵌套流
  排除正文；customKeysOf 提前供 OutputIntents 与文章线索
  共用）、profileRefObjectNum/profileRefInline（只列不
  解析）；ICC 流解不开时字典细节照列、只缺解压后字节数
  明示。只列不应用色彩管理、ICC 不导出，形状不合明示
  不猜。inspect pdf 输出意图行同步展示，docs/office.md
  同步，batch246 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 306 批（2026-12-19）：PDF ViewerPreferences 细节

- **审计**：305 批残余相邻面「ViewerPreferences 细节
  未读」——偏好此前只列已知键与标量/数组未知键值，
  看不到字典是间接对象还是内嵌；字典/引用形态的
  未知键整批静默丢弃，其嵌套流字节含 Tj 字样还会
  冒充页面文本。
- **落地**：偏好带 objectNum/inline；未识别键全形态
  进 customKeys 只列名不列值（上限 100，截断明示），
  标量/数组仍进 custom 有界列值，字典/引用形态只
  列名；未知键嵌套流排除正文抽取。只列不应用，
  形状不合/引用缺失明示不猜。inspect pdf
  ViewerPreferences 行展示对象号/内嵌与只列名键，
  docs/office.md 同步，batch246 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 307 批（2026-12-19）：PDF AcroForm 设置细节

- **审计**：306 批残余相邻面「AcroForm 设置细节未读」——
  设置此前只列 NeedAppearances/DA/Q/CO 字段名/DR 字体名，
  看不到字典是间接对象还是内嵌、/Fields 顶层几条、
  /SigFlags 含义、/XFA 是单流还是包数组、/CO 原始几条、
  /DR 其余资源类别与厂商自加键，未识别键嵌套流字节含
  Tj 字样还会冒充页面文本；/AcroForm、/Fields、/DR
  引用缺失此前静默。
- **落地**：acroForm 带 objectNum/inline、fieldsObjectNum/
  fieldsCount、sigFlags 与 sigFlagsDecoded
  （containsSignatures/appendOnly，未知位原样警告）、
  xfaForm（stream/array）与 xfaObjectNum/xfaEntryCount、
  calculationOrderCount（含定位不到被跳过者，/Fields
  缺失时也列）、defaultResourcesObjectNum/Inline、
  defaultResourceCategories（已知类别固定序逐类计数）、
  defaultResourceCustomKeys（只列名不列值，上限 100）；
  AcroForm 与 /DR 未识别键嵌套流排除正文抽取，
  /AcroForm、/Fields、/DR 引用缺失与 /SigFlags、/XFA、
  /DR 类别形状不合明示不猜。只列不应用不填表，
  inspect pdf AcroForm 设置段同步展示，docs/office.md
  同步，batch257 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 308 批（2026-12-19）：PDF 图层根字典细节

- **审计**：307 批残余相邻面「图层根字典未读」——
  图层与配置逐条列，但 Catalog /OCProperties 根字典
  整批不可见，看不到根//OCGs//D//Configs 是间接对象
  还是内嵌、原始条数与实际列出对不对得上、厂商自加
  键，未识别键嵌套流字节含 Tj 字样还会冒充页面文本；
  /OCGs//D//Configs 引用缺失此前与形状不合混在一起
  （/Configs 缺失甚至静默）。
- **落地**：结果带 layerRoot（只列不应用不切换，无
  /OCProperties 或根形状不合缺省）：根对象号/内嵌、
  /OCGs 数组对象号与原始条数、实际列出/重复/无效/
  未挂载图层数对照、默认配置 /D 对象号/内嵌、备选
  配置 /Configs 数组对象号与原始条数、未识别键只列名
  不列值（上限 100，嵌套流排除正文抽取）。引用缺失
  与形状不合分别明示、字段缺省不猜。inspect pdf
  图层行与图层段展示根清单，docs/office.md 同步，
  batch240 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 309 批（2026-12-19）：PDF 作品集根与子字典细节

- **审计**：308 批残余相邻面「作品集根与子字典未读」——
  作品集字段/视图/排序逐项列，但根与 /Schema、字段、
  /Sort、/Navigator、/Colors、/Split 是间接对象还是
  内嵌、根 /Type、Schema 原始字段数与实际列出对不对
  得上、厂商自加键整批不可见，未识别键嵌套流字节含
  Tj 字样还会冒充页面文本；引用缺失此前与形状不合
  混在一起。
- **落地**：collection 带 objectNum/inline、type（不是
  Collection 原样列并警告）、schemaObjectNum/Inline 与
  schemaFieldCount，字段带 objectNum/inline，Sort/
  Navigator/Colors/Split 带对象号/内嵌；各层未识别键
  只列名不列值（上限 100，嵌套流排除正文抽取）。
  引用缺失与形状不合分别明示、字段缺省不猜，只列
  不打开条目。inspect pdf 文档设置行与作品集段展示
  根/子字典清单，docs/office.md 同步，batch247 旧
  断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 310 批（2026-12-19）：PDF DSS 根与子字典细节

- **审计**：309 批残余相邻面「DSS 根与子字典未读」——
  证书/OCSP/CRL/VRI 只计数，根与 /VRI 条目是间接对象
  还是内嵌、根 /Type、各数组原始条数与实际计数对不
  对得上、厂商自加键整批不可见，未识别键嵌套流字节
  含 Tj 字样还会冒充页面文本；引用缺失此前与形状
  不合混在一起。
- **落地**：documentSecurityStore 带 objectNum/inline、
  type（不是 DSS 原样列并警告）、certs/ocsps/crls 与
  vri 对象号/内嵌和原始条数（certificateEntryCount
  等，与实际计数对照，坏条目差额可见），VRI 条目带
  objectNum/inline、各数组原始条数与 /TS 对象号；
  各层未识别键只列名不列值（上限 100，嵌套流排除
  正文抽取）。引用缺失与形状不合分别明示、字段缺省
  不猜，只计数不导出不验证。inspect pdf 文档设置行
  与 DSS 段展示根/子字典清单，docs/office.md 同步，
  batch247 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 311 批（2026-12-19）：PDF Perms/Legal/Requirements 根与子字典细节

- **审计**：310 批残余相邻面「Perms/Legal/Requirements
  根与子字典未读」——权限签名/法律声明/阅读器要求逐项
  列，但根与签名条目、/Reference、/RH 是间接对象还是
  内嵌、原始条数与实际列出对不对得上、厂商自加键整批
  不可见（字典/引用形态未知键此前静默丢弃），未识别键
  嵌套流字节含 Tj 字样还会冒充页面文本；引用缺失此前
  与形状不合混在一起。
- **落地**：permissionsRoot/requirementsRoot 带对象号/
  内嵌与原始条数，权限条目带 inline、/Reference 对象号
  与原始条数，legalAttestations 带对象号/内嵌与原始
  键数，要求条目带对象号/内嵌、/RH 对象号与原始条数；
  签名/Reference 条目/变换参数、Legal、要求条目与
  处理器各层未识别键只列名不列值（上限 100，嵌套流
  排除正文抽取）。引用缺失与形状不合分别明示、字段
  缺省不猜，只列不验证不应用不满足。inspect pdf
  文档设置段展示根/子字典清单，docs/office.md 同步，
  batch249 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 312 批（2026-12-19）：PDF PieceInfo/SpiderInfo 根与子字典细节

- **审计**：311 批残余相邻面「PieceInfo/SpiderInfo 根与
  子字典未读」——应用私有数据与网页捕获命令逐条列，
  但根与条目、/C 数组是间接对象还是内嵌、原始条数与
  实际列出对不对得上、厂商自加键整批不可见（字典/
  引用形态未知键此前静默丢弃），未识别键嵌套流字节
  含 Tj 字样还会冒充页面文本；引用缺失此前与形状
  不合混在一起。
- **落地**：pieceInfoRoots 逐根列 Catalog/页级、对象号/
  内嵌、原始应用数与实际列出，条目带 inline；
  spiderInfo 带根与 /C 对象号/内嵌、commandCount
  原始条数，命令带 inline；各层未识别键只列名不列值
  （上限 100，嵌套流排除正文抽取）。引用缺失与形状
  不合分别明示、字段缺省不猜，只列不导出不抓取。
  inspect pdf 文档设置段展示根清单与原始条数，
  docs/office.md 同步，batch250/251 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 313 批（2026-12-19）：PDF Extensions/URI 根细节

- **审计**：312 批残余相邻面「Extensions/URI 根未读」——
  开发者扩展逐前缀列、URI 只列基址，但两根字典是间接
  对象还是内嵌、Extensions 原始前缀数与实际列出对不
  对得上、条目内嵌标记、URI 厂商自加键整批不可见，
  未识别键嵌套流字节含 Tj 字样还会冒充页面文本；
  根引用缺失此前与形状不合混在一起。
- **落地**：extensionsRoot 列根对象号/内嵌与原始前缀数
  （超上限截断差额可见），条目带 inline；uriRoot 列根
  对象号/内嵌与未识别键（只列名不列值，上限 100）。
  两处未识别键嵌套流排除正文抽取（customKeysOf 再
  提前共用），根引用缺失与形状不合分别明示、字段
  缺省不猜，只列不应用不打开。inspect pdf 文档设置
  行与段内展示根清单，docs/office.md 同步，batch274
  旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 314 批（2026-12-19）：PDF Names/Dests 根细节

- **审计**：313 批残余相邻面「Names/Dests 根未读」——
  名字树逐棵列、命名目标逐条列，但 /Names 根与旧式
  /Dests 根是间接对象还是内嵌、原始树数/条目数与
  实际列出对不对得上、逐树根对象整批不可见，
  未识别名字树嵌套流字节含 Tj 字样还会冒充页面
  文本；/Names 引用缺失与形状不合混在一起，
  /Dests 根坏形状此前静默。
- **落地**：namesRoot 列根对象号/内嵌、原始名字树数
  与逐树根清单（对象号/内嵌、已知标准树标记，
  上限 100 棵截断差额可见），未识别树只列名不列值
  且嵌套流排除正文抽取；legacyDestsRoot 列根
  对象号/内嵌与原始条目数。两根引用缺失与形状
  不合分别明示、字段缺省不猜，只列不应用不跳转。
  inspect pdf 文档设置行与段内展示根清单，
  docs/office.md 同步，batch251 旧断言同步新口径。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

### 第 315 批（2026-12-19）：PDF Catalog 根与 AF/OpenAction/AA 根细节

- **审计**：314 批残余相邻面「Catalog 根与 /AF、
  /OpenAction、/AA 根未读」——各子字典逐批列，但根
  本身整批不可见：根对象号、键数与已知/未识别对照、
  在场标准键、多个 /Type/Catalog 对象时其余对象、
  AF 数组根原始条数、打开动作根形态/类型、附加动作
  根触发键与未知触发无从核对，未知触发嵌套流字节
  含 Tj 字样还会冒充页面文本；三根引用缺失此前静默
  或与形状不合混在一起。
- **落地**：catalogRoot 列根对象号/类型/键数与已知·
  未识别对照、在场标准键，多个 Catalog 对象只读
  首个、其余对象号明示（上限 100）；associatedFilesRoot
  列 AF 数组对象号/内嵌与原始条目数；openActionRoot
  列根对象号/内嵌、形态（动作字典/目标数组）、动作
  类型与条目数；catalogAdditionalActionsRoot 列根
  对象号/内嵌、原始触发数与触发键清单（上限 100，
  截断差额可见），未知触发键只列名不列值、嵌套流
  排除正文抽取。三根引用缺失与形状不合分别明示
  （坏形状警告与附件/动作段不重复）、字段缺省不猜，
  只列不应用不打开不执行。inspect pdf 文档设置行
  与段内展示根清单，docs/office.md 同步。
- 残余：PDF OCR/十三栏以上与跨页栏续排、字形名表外其余
  长尾（Adobe 全表未收）、单条或各差不同的 xref 错位
  仍未读（无佐证不猜）、XFA 脚本语义求值与动态实例
  实际展开未做（只列清单）、签名密码学验证与证书链
  未做、动作语义求值（脚本实际行为）未做、未被 Do 的
  Form 内段不扫（未绘制）、空口令自动解密未做（不试
  密码）、工具/网关写面接线、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

- 第 316 批（2026-12-19，本地 commit，未推）：PDF 目录
  /Threads、/OutputIntents、/PageLabels 根明细——三根
  条目此前只列条目/区间，根对象号/内嵌、原始条目数与
  实际列出之差（坏条目/截断可见）、未挂载线索数、
  页码标签数字树节点数/区间数与根未识别键（只列名）
  均不可见；根缺失与根形状坏的告警此前混同。本批在
  src/pdfText.ts 加 outputIntentsRoot/threadsRoot/
  pageLabelsRoot 三字段：引用根列对象号、内嵌标注、
  原始条目数；threadsRoot 另列未挂载（列出但不在
  目录 /Threads 数组内）条数；pageLabelsRoot 列
  /Nums、/Kids 原始条数、实际读到的数字树节点数、
  实际区间数与根未识别键（上限 100、超限告警，
  嵌套流排除出正文）；无页树时根仍列出（节点数
  缺省、区间 0）并保留既有告警。根缺失（对象不存在）
  与形状坏（不是数组/不是数字树字典）告警分开；
  形状坏的根流自身排除出正文（线索根不整树收集，
  bead /P 指页字典、整树收集会误排页 Contents，
  只排根流本身；页码标签坏根整树收集沿第 304 批）。
  inspect pdf 页几何摘要行加页码标签根节点/区间数，
  文档设置摘要加输出意图/线索根原始条数，明细各一行
  （原始与实际列出、未挂载数、Nums/Kids 原始条数、
  未识别键，只列不应用/不跟随）。工具数仍 66，
  未动 desktop/。新守卫
  tests/node/test-batch316-pdf-threads-outputintents-pagelabels-root-detail.test.ts
  8 项（引用根原始计数与厂商流排除、内嵌根/空数组/
  标签 a-i、Kids 根节点计数、未挂载线索计数、根
  缺失与形状坏告警区分、坏根流排除、inspect 展示），
  docs/office.md 同笔补说明。tsc --noEmit 0 错；
  目标集（316+315+314+304）32/32 全过。全量
  （TMPDIR 清空、--parallel=2；首轮被运行时重启打断、
  日志只到中途，按前批惯例整轮重跑）7961 pass /
  4 skip / 1 fail（806 文件、67685 expect）：该败为
  delegateParallel 慢 provider 超时项
  （test-parallel-delegate.test.ts，Expected false /
  Received true，105ms），与本批改动无关，单文件
  重跑 21/21 全过，判计时抖动；基线第 315 批
  7953 pass，本批 +8 净增吻合。残余：三根条目级
  原始与列出差异只给计数不逐条定位坏条目；页码标签
  数字树节点只计数、不列各节点 Limits 原值；
  线索根未识别键（数组无键）不适用；输出意图根
  亦无键概念；OCR、13+ 列、跨页列续排、字形长尾、
  异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关
  写面接线 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。

- 第 317 批（2026-12-19，本地 commit，未推）：PDF 页码
  标签数字树节点清单——316 批残余「页码标签数字树
  节点只计数、不列各节点 Limits 原值」，区间与根已列
  但各节点深度/来源/Limits/Nums·Kids 原始条数/区间
  索引/未识别键整批不可见，缺失/非字典/重复节点
  无从定位。本批 src/pdfText.ts 加 pageLabelNodes
  （先序逐节点，只列不应用）：深度、对象号/内嵌、
  键数、/Limits 原值（形状合规才列）、/Nums//Kids
  原始条数、合规区间索引（上限 100 个）与未识别键
  （只列名不列值，上限 100，嵌套流排除正文）；
  缺失/非字典/超深节点标 unreadable、重复（成环或
  共享）节点标 duplicate 留占位，清单上限 1000 个
  明示截断且区间读取不受影响；无 /PageLabels 或
  无页树为空。inspect pdf 页面段逐节点展示，
  docs/office.md 同笔补说明。工具数仍 66，未动
  desktop/。新守卫
  tests/node/test-batch317-pdf-page-label-nodes.test.ts
  8 项（嵌套先序+Limits+计数、内嵌根/子节点、坏
  Limits 与坏 Nums/Kids 形状、缺失/非字典占位、
  共享重复占位、未识别键上限 100 只列名、无标签
  为空、inspect 展示），与 316+304 目标集 24/24
  全过。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）7969 pass / 4 skip / 1 fail
  （807 文件、67720 expect）：该败为 bot 串行时序
  抖动（test-bot-runner 同一会话两条消息按序执行），
  与本批无关，单文件重跑 13/13 全过，判计时抖动；
  基线第 316 批 7961 pass，本批 +8 净增吻合，
  零断言失败。残余：三根（Threads/OutputIntents/
  PageLabels）条目级原始与列出差异只给计数不逐条
  定位坏条目；页码标签节点区间索引只列合规索引、
  坏索引条目不逐条定位；OCR、13+ 列、跨页列续排、
  字形长尾、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 8 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。

- 第 318 批（2026-12-19，本地 commit，未推）：PDF
  /Threads、/OutputIntents、/PageLabels 三根坏条目
  逐条定位——316/317 批残余「三根条目级原始与列出
  差异只给计数不逐条定位坏条目；页码标签节点区间
  索引只列合规索引、坏索引条目不逐条定位」，坏条目
  在哪一位、什么形态、为何跳过无从定位。本批
  src/pdfText.ts 加 PdfRootBadEntry 与共用收集器
  （总数全计、清单上限 100 个超限明示）：threadsRoot/
  outputIntentsRoot 与页码标签节点带 badEntryCount/
  badEntries，逐条列原始位置（1 起，页码标签为
  /Nums 条目位置）、对象号/内嵌、原始形态（只列
  形态不列值）与跳过原因（引用缺失/不是字典/超
  上限未列；页码标签另分索引不合/区间字典不合/
  样式认不出/起始值不合/奇数末条无配对，合规索引
  带区间索引原值）；截断后剩余条目只数位置不解析。
  未挂载线索不在 /Threads 数组内不计入；页码标签
  重复区间索引先到者胜不在此列（残余）。既有警告
  文案与顺序不变。inspect pdf 根行与节点行展示
  坏条目定位，docs/office.md 同笔补说明，batch316
  旧断言同步新口径。工具数仍 66，未动 desktop/。
  新守卫
  tests/node/test-batch318-pdf-root-bad-entries.test.ts
  8 项（输出意图坏条目定位、超上限截断定位、坏
  清单上限 100 总数保留、线索坏条目定位且未挂载
  不计、页码标签坏配对五种原因、奇数末条+无坏
  条目缺省、区间截断定位、inspect 展示），与
  316+317+304 目标集 32/32 全过。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）7978
  pass / 4 skip / 0 fail（808 文件、67752 expect）：
  基线第 317 批 7969 pass，本批 +8 新守卫与上批
  1 失败转绿吻合，零断言失败。残余：页码标签
  重复区间索引被先到者胜淘汰者不逐条定位；
  OCR、13+ 列、跨页列续排、字形长尾、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 319 批（2026-12-19，本地 commit，未推）：PDF
  页码标签重复区间索引淘汰者逐条定位——318 批残余
  「页码标签重复区间索引被先到者胜淘汰者不逐条
  定位」，淘汰者在哪一节点哪一位、胜者是谁无从
  定位。本批 src/pdfText.ts PdfRootBadEntry 加
  duplicate 原因与胜者定位字段（keptIndex/
  keptObjectNum/keptInline/keptNodeObjectNum/
  keptNodeInline），收集器 add 加 kept 参数；内部
  区间带读到顺序//Nums 位置/区间字典与节点原始值/
  节点条目与收集器引用，去重后淘汰者按读到顺序
  回填其所在节点 badEntries（三重以上重复都指向
  最终胜者，跨节点重复记淘汰者节点，清单上限
  100 总数全计口径同 318 批），警告文案与顺序
  不变，先到者胜口径不变。inspect pdf 节点行展示
  淘汰者与先到者定位，docs/office.md 同笔补说明。
  工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch319-pdf-page-label-duplicates.test.ts
  8 项（同节点重复+先到者胜标签、引用字典/节点、
  跨节点重复、三重重复指向最终胜者、与坏条目合并
  清单、超出页数重复、清单上限 100 总数保留、
  inspect 展示），与 318+317+316+304 目标集
  40/40 全过。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）7985 pass / 4 skip / 1 fail
  （809 文件、67778 expect）：该败为 batch129
  上传时序抖动，与本批无关，单文件重跑 6/6 全过，
  判计时抖动；基线第 318 批 7978 pass，本批
  +8 新守卫、1 失败抖动吻合，零断言失败。残余：
  OCR、13+ 列、跨页列续排、字形长尾、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 320 批（2026-12-19，本地 commit，未推）：PDF
  对象清单——319 批残余相邻面「对象清单未读」，此前
  只有 ObjStm/xref 计数，看不到选中对象与文件出现、
  被取代旧版、代号、重复定义、/Type 分布与 trailer
  /Size 对照。本批 src/pdfText.ts 结果带
  objectInventory：选中口径（xref 定位/全文件扫描）、
  选中对象数、文件里 `N G obj` 出现次数（流内同
  字样可能多计，口径明示）与未被选中（被取代）
  次数、流对象/压缩对象/ObjStm/XRef 流计数、最高
  对象号与最高代号、代号非 0 对象清单（上限 100
  个）、重复定义对象号清单（上限 100 个，逐号列
  出现次数/各次代号/选中代号，压缩选中标 ObjStm
  来源）、号段内与 trailer /Size 内未选中对象号数、
  选中对象字典首个 /Type 分布（上限 100 类）；
  最高对象号不小于 trailer /Size 明示警告，只列
  不修复。inspect pdf 摘要加对象清单行，文件结构段
  逐条展示，docs/office.md 同笔补说明。工具数仍
  66，未动 desktop/。新守卫
  tests/node/test-batch320-pdf-object-inventory.test.ts
  8 项（扫描计数/号段缺口/Type 分布、重复定义+
  新代号选中、xref 来源+Size 覆盖、最高号不小于
  Size 警告、压缩对象+ObjStm 计数、重复清单上限
  100 总数保留、代号清单上限 100 总数保留、inspect
  展示），与 319+276+255 目标集 32/32 全过。
  tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）7993 pass / 4 skip / 1 fail
  （810 文件、67826 expect）：该败为 batch129
  上传时序抖动，与本批无关，单文件重跑 6/6 全过，
  判计时抖动；基线第 319 批 7985 pass，本批
  +8 新守卫、1 失败抖动吻合，零断言失败。残余：
  对象出现按文件扫描计数、流内同字样可能多计；
  OCR、13+ 列、跨页列续排、字形长尾、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 321 批（2026-12-19，本地 commit，未推）：PDF
  xref 逐段清单——320 批残余相邻面「xref 逐段未读」，
  此前只有段数/条目总数，看不到每段是表还是流、补充
  段、子段区间、条目分类与 trailer 对照，段读不出
  也无从定位。本批 src/pdfText.ts 结果带
  xrefSectionDetails（解析顺序最新段在前、/Prev 旧段
  在后、/XRefStm 补充段紧随主段；无 startxref 为空）：
  逐段列实际偏移（整体平移修复时另列声明偏移）、形态
  （表/流/未能解析占位）、补充段标记、xref 流对象号
  与 /W 宽度、条目数与 free/在用/压缩分类、子段
  （表）或 /Index 区间（流）总数与清单（上限 100 个
  超限明示）、本段 /Size、/Prev、/XRefStm、/Root、
  /Info 原样对照；与 xrefSections 对照，后者只计实际
  采用定位的段。首段/旧段/补充段读不出留占位定位、
  既有警告文案与顺序不变，只列不修复。inspect pdf
  文件结构段逐段展示，docs/office.md 同笔补说明。
  工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch321-pdf-xref-section-details.test.ts
  8 项（单表段、Prev 链新段在前、xref 流/W/压缩条目、
  混合补充段标记、首段读不出占位+无 startxref 为空、
  旧段读不出占位、子段上限 100 总数保留、平移修复
  声明偏移+inspect 展示），与 320+193+194+212
  目标集 35/35 全过。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8001 pass / 4 skip /
  1 fail（811 文件、67861 expect）：该败为 batch129
  上传时序抖动，与本批无关，单文件重跑 6/6 全过，
  判计时抖动；基线第 320 批 7993 pass，本批 +8
  新守卫、1 失败抖动吻合，零断言失败。残余：xref
  链成环/段数超上限处不留占位（警告已有）、条目级
  对不上不逐条定位到段；对象出现按文件扫描计数、
  流内同字样可能多计；OCR、13+ 列、跨页列续排、
  字形长尾、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、工具/网关
  写面接线 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

- 第 322 批（2026-12-19，本地 commit，未推）：PDF
  xref 成环/段数超上限占位与对不上条目逐条定位——
  321 批残余「xref 链成环/段数超上限处不留占位、
  条目级对不上不逐条定位到段」。本批
  src/pdfText.ts：xrefSectionDetails 停住处留占位
  （kind=cycle 带 duplicateOfOrder 指出与哪一段
  偏移重复，或 kind=section-limit；/XRefStm 补充段
  重复/超上限同样占位并明示警告，此前静默跳过；
  主链警告文案不变）。每段带 mismatchCount 与
  mismatches（上限 100 个、对象号序、超上限明示；
  归属最终采用条目的来源段，新段覆盖旧段同号只算
  新段，整体/分组平移修复后对上的不算，free 不算，
  各段合计与 xrefMismatches 对照），逐条列对象号/
  类型/field2/field3 与原因（offset-no-object、
  offset-object-mismatch 带偏移处实际对象号/代号、
  objstm-unavailable、objstm-index-mismatch），
  只列不修复。inspect pdf 段行展示占位与对不上
  定位，docs/office.md 同笔补说明，batch321 旧
  断言同步新口径。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch322-pdf-xref-cycle-
  mismatch.test.ts 8 项（type1 两种原因定位、新段
  胜者归属、type2 ObjStm 不可用、分组修复不算
  对不上、清单上限 100 总数保留、Prev 成环占位、
  32 段后超上限占位、补充段成环占位+inspect
  展示），与 321+320+193+194+212 目标集 43/43
  全过。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8010 pass / 4 skip / 0 fail
  （812 文件、67911 expect）：基线第 321 批
  8001 pass，本批 +8 新守卫、上批 1 失败抖动
  转绿吻合，零断言失败。残余：旧段被新段覆盖的
  同号条目本身对不上不逐条定位（只算最终采用
  条目）；对象出现按文件扫描计数、流内同字样
  可能多计；OCR、13+ 列、跨页列续排、字形长尾、
  异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关
  写面接线 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认
  关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 323 批（2026-12-19，本地 commit，未推）：PDF
  xref 被覆盖条目本身对不上逐条定位——322 批残余
  「旧段被新段覆盖的同号条目本身对不上不逐条定位
  （只算最终采用条目）」。本批 src/pdfText.ts：
  parseXrefChain 留存被覆盖条目（旧段同号被新段
  覆盖、补充段同号被主段覆盖、段内重复子段先到者
  被后到者覆盖，后到/新段胜口径不变），每段带
  shadowedMismatchCount 与 shadowedMismatches
  （上限 100 个、对象号序、超上限明示），逐条列
  对象号/类型/field2/field3、原因（同 322 批四种）
  与 shadowedByOrder（最终采用同号条目的来源段
  解析顺序，段内覆盖且胜者仍在本段时与所在段
  相同）；free、本身对得上、分组平移同差值可对上
  的不算，type2 认任一同号 ObjStm 出现展开对上
  （旧版本体仍在文件里不误报）；不计入
  xrefMismatches，只列不修复。inspect pdf 段行
  展示被覆盖对不上与覆盖段，docs/office.md 同笔
  补说明。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch323-pdf-xref-shadowed-
  mismatch.test.ts 8 项（旧坏被新好覆盖定位、旧好
  被新坏覆盖不列、被 free 覆盖错对象原因、段内
  重复子段先到者、旧流 type2 坏被新表覆盖、分组
  同差值不算坏、清单上限 100 总数保留、inspect
  展示），与 322+321+320+193+194+212 目标集
  51/51 全过。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8018 pass / 4 skip / 0 fail
  （813 文件、67934 expect）：基线第 322 批
  8010 pass，本批 +8 新守卫吻合，零断言失败。
  残余：被覆盖条目本身对得上者不逐条列（只列
  对不上者）；对象出现按文件扫描计数、流内同字样
  可能多计；OCR、13+ 列、跨页列续排、字形长尾、
  异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关
  写面接线 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认
  关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 324 批（2026-12-19，本地 commit，未推）：PDF
  xref 被覆盖条目本身对得上逐条定位——323 批残余
  「被覆盖条目本身对得上者不逐条列（只列对不上
  者）」，被覆盖总数无从与对上/对不上/free 对照。
  本批 src/pdfText.ts：每段带 shadowedCount（被
  覆盖总数）、shadowedFreeCount（其中 free 数，
  只计数）、shadowedMatchCount 与 shadowedMatches
  （上限 100 个、对象号序、超上限明示），逐条列
  对象号/类型/field2/field3、对上方式（exact 声明
  偏移处正是该对象、group-shift 分组平移同差值可
  对上、objstm 任一同号 ObjStm 出现展开对上）与
  shadowedByOrder；总数 = free + 对得上 + 对不上
  （缺省项按 0 计），无被覆盖时各字段缺省；不计入
  xrefMismatches，只列不修复。inspect pdf 段行
  展示被覆盖总数与对得上定位，docs/office.md 同笔
  补说明。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch324-pdf-xref-shadowed-
  match.test.ts 8 项（旧好被新好覆盖定位、总数
  free+对得上+对不上对照、分组平移对上、旧流
  type2 好被新表覆盖、段内重复子段先到者、清单
  上限 100 总数保留、无被覆盖字段缺省、inspect
  展示），与 323+322 目标集 24/24 全过。tsc
  --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8025 pass / 4 skip / 1 fail（814 文件、67989
  expect）：该败为 delegateParallel 慢 provider
  时序抖动，与本批无关，单文件重跑 21/21 全过，
  判计时抖动；基线第 323 批 8018 pass，本批 +8
  新守卫、1 失败抖动吻合，零断言失败。残余：
  被覆盖 free 条目只计数不逐条列；对象出现按
  文件扫描计数、流内同字样可能多计；OCR、13+ 列、
  跨页列续排、字形长尾、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面接线 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 325 批（2026-12-19，本地 commit，未推）：PDF
  xref 被覆盖 free 条目逐条定位——324 批残余
  「被覆盖 free 条目只计数不逐条列」，free 的对象号
  与覆盖段无从定位。本批 src/pdfText.ts：每段带
  shadowedFrees（上限 100 个、对象号序、超上限
  明示，差额见 shadowedFreeCount），逐条列对象号/
  类型 0/field2（free 链表下一号）/field3（代号）与
  shadowedByOrder；段内重复子段先到者、补充段同号
  被主段覆盖同口径；总数 = free + 对得上 + 对不上
  对照口径不变，无被覆盖 free 时字段缺省；不计入
  xrefMismatches，只列不修复。inspect pdf 段行
  展示被覆盖 free 定位，docs/office.md 同笔补说明。
  工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch325-pdf-xref-shadowed-
  free.test.ts 8 项（旧 free 被新条目覆盖定位、总数
  对照含 free 明细、多 free 对象号序、旧流 type0
  被新表覆盖、段内重复子段先到者、清单上限 100
  总数保留、无被覆盖 free 字段缺省、inspect 展示），
  与 324+323 目标集 24/24 全过。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）
  8034 pass / 4 skip / 0 fail（815 文件、68019
  expect）：基线第 324 批 8025 pass，本批 +8 新
  守卫、上批 1 失败转绿吻合，零断言失败。残余：
  对象出现按文件扫描计数、流内同字样可能多计；
  OCR、13+ 列、跨页列续排、字形长尾、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 326 批（2026-12-19，本地 commit，未推）：PDF
  流数据内 `N G obj` 字样排除——325 批残余「对象
  出现按文件扫描计数、流内同字样可能多计」，流内
  字样此前多计出现/重复定义，扫描回退时还可能被
  选成现行对象。本批 src/pdfText.ts：扫描时记录
  已接受对象的流数据区间，落在区间内的字样属流
  内容、不建出现，objectInventory 带
  streamEmbeddedOccurrences 总数与
  streamEmbedded 清单（上限 100 处、文件顺序、
  超上限明示），逐条列字样对象号/代号与所在流
  对象号，并明示警告；区间终点认首个 endstream，
  /Length 与其后的 endstream 对得上时认声明终点
  （流内含 endstream 字样不提前截断，假 /Length
  不吞后续真对象）。inspect pdf 摘要与文件结构段
  展示流内字样定位，docs/office.md 同笔补说明并
  同步第 320 批旧口径措辞。工具数仍 66，未动
  desktop/。新守卫 tests/node/test-batch326-pdf-
  stream-embedded-obj.test.ts 8 项（内容流字样
  不计出现、同号字样不算重复定义、高代号字样不
  被选中、多流归属文件顺序、/Length 区间盖内嵌
  endstream、假 /Length 不吞真对象、清单上限
  100 总数保留、inspect 展示），与 320+325
  目标集 24/24 全过。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8042 pass /
  4 skip / 0 fail（816 文件、68054 expect）：
  基线第 325 批 8034 pass，本批 +8 新守卫吻合，
  零断言失败。残余：非流区域（字典字符串/注释）
  内 `N G obj` 字样仍按出现计；/Length 与
  endstream 对不上时区间认首个 endstream、其后
  流内同字样仍可能多计；OCR、13+ 列、跨页列
  续排、字形长尾、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面接线 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 8 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 327 批（2026-12-19，本地 commit，未推）：PDF
  字符串/注释等词法区域内 `N G obj` 字样排除——
  326 批残余「非流区域（字典字符串/注释）内同
  字样仍按出现计」，字样此前多计出现/重复定义，
  扫描回退时高代号字样还可能被选成现行对象。本批
  src/pdfText.ts：词法状态机随字样位置单调推进
  （流数据区间整段跳过），字面字符串（嵌套/转义）/
  注释/十六进制字符串/名称/裸词 token 内的字样
  属词法内容、不建出现，objectInventory 带
  lexicalEmbeddedOccurrences 总数与
  lexicalEmbedded 清单（上限 100 处、文件顺序、
  超上限明示），逐条列字样对象号/代号、所在区域
  与所属对象（区域始于对象字典内时，trailer
  字符串/对象外注释无所属），并明示警告；对象体
  边界改词法定位（pdfBodyBoundary），字典字符串/
  注释/名称内 stream/endobj 字样不截断字典、
  不误认流，endstream 缺失时流区间只到其后首个
  endobj 不吞后续真对象。inspect pdf 摘要与文件
  结构段展示词法内字样定位，docs/office.md 同笔
  补说明。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch327-pdf-lexical-embedded-
  obj.test.ts 8 项（字典字面字符串不计出现+所属
  定位、注释高代号不被选中、转义/嵌套括号、
  十六进制/名称/裸词逐类定位、字典注释有所属与
  trailer 字符串无所属、字典字符串内 stream/
  endobj 不误定位体边界、清单上限 100 总数保留、
  inspect 展示），与 326+320 目标集 24/24 全过。
  tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8049 pass / 4 skip / 1 fail
  （8054 项，817 文件、68077 expect）：基线
  第 326 批 8042 pass，本批 +8 新守卫，1 失败为
  delegateParallel 时序抖动，单跑 21/21 通过，
  零断言失败。残余：字典/数组内裸 `N G obj`
  字样仍按出现计（未追踪 << >>/[ ] 深度，防
  不平衡字典吞后续真对象）；/Length 与
  endstream 对不上时区间认首个 endstream、其后
  流内同字样仍可能多计，其后未平衡括号亦可能
  误判词法区域；OCR、13+ 列、跨页列续排、字形
  长尾、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 8 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 328 批（2026-12-19，本地 commit，未推）：PDF
  字典/数组容器内裸 `N G obj` 字样排除——327 批
  残余「字典/数组内裸同字样仍按出现计（未追踪
  << >>/[ ] 深度，防不平衡字典吞后续真对象）」，
  字样此前多计出现/重复定义，扫描回退时高代号
  字样还可能被选成现行对象。本批 src/pdfText.ts：
  词法扫描加容器栈（<< >>/[ ]，栈深上限 1000
  超出只计数），容器内裸字样不建出现，
  objectInventory 带 containerEmbeddedOccurrences
  总数与 containerEmbedded 清单（上限 100 处、
  文件顺序、超上限明示），逐条列字样对象号/代号、
  最内层容器与嵌套深度、所属对象（trailer 字典
  无所属），并明示警告；不平衡容器遇裸词 endobj/
  trailer/xref/startxref 或后跟换行的 stream 整栈
  重置、流区间跳过后同样重置，不吞后续真对象；
  不配对关闭符不弹错容器。inspect pdf 摘要与
  文件结构段展示容器内字样定位，docs/office.md
  同笔补说明。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch328-pdf-container-
  embedded-obj.test.ts 8 项（字典裸字样不计出现+
  所属定位、数组高代号不被选中、嵌套最内层/
  深度、顶层数组对象与 trailer 字典、不平衡字典
  endobj 重置不吞真对象、不配对关闭符不弹错
  容器、清单上限 100 总数保留、inspect 展示），
  与 327+326 目标集 24/24 全过。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）
  8056 pass / 4 skip / 2 fail（8062 项，818
  文件、68118 expect）：基线第 327 批 8049
  pass，本批 +8 新守卫，2 失败为 batch129 上传
  与 batch66 memorygate 时序抖动，单跑 9/9
  通过，零断言失败。残余：容器栈深超 1000 时
  最内层种类按栈顶近似；字典内裸 stream/endobj
  仍按体边界定位（防不平衡字典吞后续真对象）；
  /Length 与 endstream 对不上时区间认首个
  endstream、其后流内同字样仍可能多计，其后
  未平衡括号亦可能误判词法区域；OCR、13+ 列、
  跨页列续排、字形长尾、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地
  假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 329 批（2026-12-19，本地 commit，未推）：PDF
  对象体边界容器感知——328 批残余「字典内裸
  stream/endobj 仍按体边界定位（防不平衡字典吞
  后续真对象）」，/A[stream\n] 此前误认流、
  /A[endobj] 截断字典其后键丢失，缺 endobj 时
  体吞后续真对象。本批 src/pdfText.ts
  pdfBodyBoundary 加容器栈（<< >>/[ ]，口径同
  328 批：栈深上限 1000 超出只计数、不配对关闭
  符不弹错容器）：容器内裸 stream/endobj 只记
  首个回退候选，容器正常关闭后顶层词胜出；不
  平衡容器遇 trailer/xref/startxref/下一
  `N G obj` 或文件尾回退候选即真边界；容器内
  结构词/对象头先记待定体尾，容器关闭到其深度
  以下撤销（平衡容器内裸 obj 字样不截断，327
  批守卫抓出首版回归后补），未撤销到文件尾体
  止于待定处；缺 endobj 体止于下一对象头或
  trailer/xref/startxref，不吞后续对象。
  docs/office.md 同笔补说明。工具数仍 66，未动
  desktop/。新守卫 tests/node/test-batch329-pdf-
  container-body-boundary.test.ts 8 项（数组裸
  stream 不误认流、数组裸 endobj 不截断字典、
  字典裸 stream 后真流胜出、顶层数组裸词、不
  平衡字典 stream 回退、不平衡字典 endobj
  回退、缺 endobj 不吞下一对象流、缺 endobj
  止于 trailer），与 328+327+326+320 目标集
  40/40 全过。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8066 pass / 4 skip /
  0 fail（8070 项，819 文件、68154 expect）：
  基线第 328 批 8056 pass，本批 +8 新守卫、
  上批 2 失败转绿，零断言失败。残余：容器栈
  深超 1000 时最内层种类按栈顶近似；平衡容器
  内裸 stream/endobj 回退候选在后续不平衡结构
  词处仍可能被认作边界（两处坏形状叠加）；/Length
  与 endstream 对不上时区间认首个 endstream、
  其后流内同字样仍可能多计，其后未平衡括号亦
  可能误判词法区域；OCR、13+ 列、跨页列续排、
  字形长尾、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 8 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 330 批（2026-12-19，本地 commit，未推）：PDF
  对象体边界回退候选带深度——329 批残余「平衡
  容器内裸 stream/endobj 回退候选在后续不平衡
  结构词处仍可能被认作边界（两处坏形状叠加）」，
  平衡容器内裸词候选残留，后续另一不平衡容器遇
  trailer/startxref/文件尾时误认边界，截断字典或
  误认流。本批 src/pdfText.ts pdfBodyBoundary
  回退候选带记录时深度，容器关闭到该深度以下
  说明候选所在容器已平衡关闭，撤销候选，撤销后
  后续容器内裸词可重新记候选；候选所在容器始终
  未关闭（内层关闭不越过其深度）时仍认候选。
  docs/office.md 同笔补说明。工具数仍 66，未动
  desktop/。新守卫 tests/node/test-batch330-pdf-
  fallback-candidate-depth.test.ts 8 项（平衡
  stream 撤销后不平衡 stream 胜出、平衡 endobj
  撤销后 trailer 不截断、平衡 stream 撤销后
  不平衡字典文件尾无流、平衡 endobj 撤销后后续
  endobj 为界、嵌套平衡撤销后外层 stream 胜出、
  候选容器未关闭仍认候选、平衡 stream 撤销后
  startxref 不误认流、平衡 endobj 撤销后不平衡
  数组文件尾保字典），与 329+328+327+326+320
  目标集 48/48 全过。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8074 pass /
  4 skip / 0 fail（8078 项，820 文件、68172
  expect）：基线第 329 批 8066 pass，本批 +8
  新守卫，零断言失败。残余：容器栈深超 1000 时
  最内层种类按栈顶近似；/Length 与 endstream
  对不上时区间认首个 endstream、其后流内同字样
  仍可能多计，其后未平衡括号亦可能误判词法区域；
  OCR、13+ 列、跨页列续排、字形长尾、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地
  假文件守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 331 批（2026-12-19，本地 commit，未推）：PDF
  /Length 间接引用流区间——326 批残余「/Length 与
  endstream 对不上时区间认首个 endstream、其后流内
  同字样仍可能多计」的相邻面：/Length 写成间接引用
  `N G R`（真实文件常见）时此前只认直接整数，区间
  停在首个 endstream，流内 endstream 字样截断流
  内容、其后 `N G obj` 字样多计出现/重复定义。本批
  src/pdfText.ts collectPdfObjects 间接长度全文件找
  长度对象整数定义（可在流前或流后、同号多版取最后
  一个对得上者），声明终点后恰为 endstream 才认
  区间终点、流内容同按声明终点取；长度对象缺失/
  非整数/假长度对不上回退首个 endstream，不猜、
  不吞后续真对象。docs/office.md 同笔补说明。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch331-pdf-indirect-length.test.ts 8 项
  （长度对象在流后/流前、非零代号、假长度不吞真
  对象、长度对象缺失回退、非整数回退、后版胜先版
  假长度、直接长度口径不变），与 326 目标集
  16/16 全过。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8081 pass / 4 skip /
  1 fail（8086 项，821 文件、68207 expect）：
  基线第 330 批 8074 pass，本批 +8 新守卫，1 失败
  为 batch129 上传时序抖动，单跑 6/6 通过，零断言
  失败。残余：容器栈深超 1000 时最内层种类按栈顶
  近似；/Length 声明值与 endstream 对不上时区间认
  首个 endstream、其后流内同字样仍可能多计，其后
  未平衡括号亦可能误判词法区域；长度对象定义按
  全文件字样找、流内同字样假定义靠 endstream 对齐
  佐证排除；OCR、13+ 列、跨页列续排、字形长尾、
  异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关
  写面接线 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假文件守卫 8 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 332 批（2026-12-19，本地 commit，未推）：PDF
  容器栈深度不再封顶——328/329 批残余「容器栈深
  超 1000 时最内层种类按栈顶近似」，超深只计数，
  超深处不配对关闭符还会误减深度（1001 层数组后
  一个 >> 被当成关数组），容器内字样种类/深度与
  体边界回退候选深度都可能报错。本批
  src/pdfText.ts 新增 PdfContainerStack：种类/
  起始位置各存一条紧凑类型数组（Uint8/Int32，
  容量翻倍，内存与输入同阶、每层 5 字节），
  pdfBodyBoundary 与 collectPdfObjects 共用，
  超深种类/深度/起始位置精确，不配对关闭符不
  弹错容器。docs/office.md 同笔补说明。工具数
  仍 66，未动 desktop/。新守卫 tests/node/
  test-batch332-pdf-container-stack-depth.test.ts
  8 项（1000 数组后字典种类精确、超深数组不配对
  >> 不误减、超深字典不配对 ] 不误减、交替容器
  深度 1200 精确、1001 数组精确关闭后真对象
  计入、深平衡数组内裸 stream 不误认流、深平衡
  数组内裸 endobj 不截断、inspect 展示深 1001），
  与 328+329+330 目标集 32/32 全过。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8090
  pass / 4 skip / 0 fail（8094 项，822 文件、
  68226 expect）：基线第 331 批 8081 pass，本批
  +8 新守卫、上批 1 失败转绿，零断言失败。残余：
  /Length 声明值与 endstream 对不上时区间认首个
  endstream、其后流内同字样仍可能多计，其后未
  平衡括号亦可能误判词法区域；长度对象定义按
  全文件字样找、流内同字样假定义靠 endstream
  对齐佐证排除；OCR、13+ 列、跨页列续排、字形
  长尾、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 8 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 333 批（2026-12-19，本地 commit，未推）：PDF
  endstream 候选结构佐证——332 批残余「/Length
  声明值与 endstream 对不上时区间认首个 endstream、
  其后流内同字样仍可能多计」，流内 endstream 字样
  截断流内容、其后 `N G obj` 字样多计出现。本批
  src/pdfText.ts collectPdfObjects 认首个有结构佐证
  的 endstream 候选：其后跳过空白/注释跟 endobj、
  下一对象头、trailer/xref/startxref/%%EOF 或文件尾
  者为真终点，都没有回退首个不猜；搜索以首个候选
  后第一个 endobj/trailer/xref/startxref 为界，界外
  endstream 属后续对象不吞；声明长度对齐优先于佐证
  （流内恰有 endstream+endobj 字样时长度说了算），
  且声明终点精确时 raw 不剥尾换行（压缩末字节恰为
  换行时剥掉损坏 inflate，首轮全量 batch173 回归
  抓出后修复）。docs/office.md 同笔补说明。工具数
  仍 66，未动 desktop/。新守卫 tests/node/
  test-batch333-pdf-endstream-corroboration.test.ts
  9 项（流内字样无结构跟随跳过、假声明长度仍认
  佐证、缺 endobj 下一对象头佐证、trailer 佐证、
  无佐证回退首个、声明对齐胜佐证内字样、注释间隔
  佐证、flate 末字节换行不剥、%%EOF 佐证），与
  331+326+320 目标集 32/32、修复后与 173 同跑
  全过。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8099 pass / 4 skip / 0 fail
  （8103 项，823 文件、68253 expect）：基线第 332
  批 8090 pass，本批 +9 新守卫，零断言失败。残余：
  流内 endstream 字样其后恰跟结构词且无声明长度
  对齐时仍误认终点；长度对象定义按全文件字样找、
  流内同字样假定义靠 endstream 对齐佐证排除；
  OCR、13+ 列、跨页列续排、字形长尾、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地
  假文件守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 334 批（2026-12-19，本地 commit，未推）：PDF
  FlateDecode endstream 解压精确佐证——333 批残余
  「流内 endstream 字样其后恰跟结构词且无声明长度
  对齐时仍误认终点」，压缩字节里恰有
  endstream+endobj 时流内容截断、其后 `N G obj`
  字样多计出现。本批 src/pdfText.ts
  collectPdfObjects：声明长度对齐仍优先；无对齐且
  /FlateDecode 时逐个有结构佐证的候选试解压，首个
  恰好解压到候选处者胜出（候选字节或剥分隔换行后
  能 inflate 且去掉最后一字节即失败，zlib 流恰在此
  结束；inflate 本会忽略尾随垃圾，去尾仍成功者是
  真终点之后不认）。搜索可越过 333 批界（假候选的
  endobj 在流内），后续对象候选 raw 含完整 zlib 加
  垃圾、去尾仍成功，不误吞。候选扫描上限 256 处、
  精确试解压上限 16 个有佐证候选；都不精确（zlib
  后填充、流损坏、非 zlib 起头如 ASCII85 在前）
  回退首个有结构佐证候选，不猜。docs/office.md
  同步。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch334-pdf-flate-endstream-
  exact.test.ts 10 项（stored-block 流内
  endstream+endobj 跳过、假声明长度仍认精确终点、
  两个假候选都跳过、越界精确终点不吞下一对象、
  无分隔/CRLF 分隔、填充回退、损坏回退、声明对齐
  胜精确、超 16 个假候选回退），与
  333+332+331+326 目标集 43/43。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8108
  pass / 4 skip / 1 fail（8113 项，824 文件、
  68279 expect）：基线第 333 批 8099 pass，本批
  +10 新守卫，1 失败为 batch129 上传时序抖动、
  单跑 6/6 通过，零断言失败。残余：真终点无结构
  佐证且流内有假佐证候选时仍误认（精确试解压只
  试有佐证候选）；超 16 个假佐证候选或 256 处
  endstream 字样后真终点未试到回退首个假候选；
  长度对象定义按全文件字样找、流内同字样假定义
  靠 endstream 对齐佐证排除；OCR、13+ 列、跨页
  列续排、字形长尾、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面接线 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 10 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 335 批（2026-12-19，本地 commit，未推）：PDF
  FlateDecode 无结构佐证真终点精确佐证——334 批残余
  「真终点无结构佐证且流内有假佐证候选时仍误认
  （精确试解压只试有佐证候选）」，真 endstream 后跟
  垃圾词/缺 endobj 时真终点未试到、回退流内假候选，
  流内容截断、其后 `N G obj` 字样多计出现。本批
  src/pdfText.ts collectPdfObjects 两阶段试解压：先
  有结构佐证候选（上限 16 个），都不精确再试首个有
  佐证候选之后的无佐证候选（上限 16 个；无有佐证
  候选时试全部无佐证者），首个恰好解压到候选处
  （去尾一字节即失败）者胜出；无佐证候选排在有
  佐证之后试，流内恰为完整 zlib 的内嵌段不会抢在
  有佐证的真终点之前；声明长度对齐仍优先，都不
  精确（填充/损坏/非 zlib 起头）回退口径不变，
  候选扫描上限 256 处不变。docs/office.md 同步。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch335-pdf-flate-endstream-
  uncorroborated.test.ts 9 项（假佐证内嵌+真终点跟
  垃圾、无佐证候选、内嵌无佐证假候选+有佐证真终点、
  无佐证精确在有佐证之前不抢先、假声明长度、CRLF
  分隔、损坏回退、填充回退、超 16 个无佐证假候选
  回退），与 334+333 目标集 28/28。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8118
  pass / 4 skip / 0 fail（8122 项，825 文件、
  68305 expect）：基线第 334 批 8108 pass，本批
  +9 新守卫、上批 1 失败转绿，零断言失败。残余：
  超 16 个假佐证候选、16 个无佐证假候选或 256 处
  endstream 字样后真终点未试到回退首个假候选；
  首个有佐证候选之前的无佐证精确候选不认（内嵌
  完整 zlib 与真终点无佐证两义不猜）；长度对象定义
  按全文件字样找、流内同字样假定义靠 endstream
  对齐佐证排除；OCR、13+ 列、跨页列续排、字形
  长尾、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 9 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 336 批（2026-12-19，本地 commit，未推）：PDF
  FlateDecode 精确终点二分定位——334/335 批残余
  「超 16 个假佐证候选、16 个无佐证假候选或 256 处
  endstream 字样后真终点未试到回退首个假候选」。
  本批 src/pdfText.ts collectPdfObjects 利用 inflate
  前缀单调性（短于 zlib 终点必失败、达到终点后尾随
  垃圾被忽略必成功，损坏/非 zlib 起头/校验错全长
  失败）二分找最小成功前缀即精确终点，无个数上限；
  首候选即真终点时两次试解压快速定案，不走二分。
  精确终点后恰跟 endstream（可隔分隔换行）才认：
  有结构佐证直接认；无佐证时其前已有假佐证候选、
  或其后结构界（endobj/对象头/trailer/xref/
  startxref）内无有佐证候选才认，界内有有佐证者
  两义不猜回退 333 批口径（后续流对象的有佐证
  endstream 在对象头界外、不构成两义）。填充/
  损坏/声明长度优先口径不变。docs/office.md 同步，
  batch334/335 上限守卫同步新口径。工具数仍 66，
  未动 desktop/。新守卫 tests/node/test-batch336-
  pdf-flate-endstream-binary-search.test.ts 10 项
  （300 假佐证、300 无佐证假+垃圾尾、无佐证真终点
  后跟流对象不吞、界内两义拒绝、填充/损坏回退、
  无分隔/CRLF 分隔、大流、假声明长度+300 假），
  与 335+334+333 目标集 38/38。tsc --noEmit 0 错。
  全量（TMPDIR 清空、--parallel=2）8127 pass /
  4 skip / 1 fail（8132 项，826 文件、68340
  expect）：基线第 335 批 8118 pass，本批 +10 新
  守卫，1 失败为 bot 串行时序抖动、单跑 13/13
  通过，零断言失败。残余：首个有佐证候选之前的
  无佐证精确候选且结构界内有有佐证者不认（内嵌
  完整 zlib 与真终点无佐证两义不猜）；流损坏/非
  zlib 起头时指数扩大上界到文件尾试解压，成本与
  剩余文件同阶；长度对象定义按全文件字样找、流内
  同字样假定义靠 endstream 对齐佐证排除；OCR、
  13+ 列、跨页列续排、字形长尾、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面接线 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假文件
  守卫 10 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 337 批（2026-12-19，本地 commit，未推）：PDF
  /Length 间接引用假定义排除——331/336 批残余
  「长度对象定义按全文件字样找、流内同字样假定义
  靠 endstream 对齐佐证排除」，假值恰对齐流内假
  endstream 时会被认，排在真长度对象之后时顶掉
  真值截断流内容。本批 src/pdfText.ts
  collectPdfObjects 记录被判流内/词法/容器内字样
  的对象头位置；长度对象定义对象头落在已接受流
  数据区间、这些位置、或本流首个 endstream 候选
  之前流数据内者不认。真长度对象在流前或流后
  顶层照常认，同号多版取最后一个对得上者口径
  不变。docs/office.md 同步。工具数仍 66，未动
  desktop/。新守卫 tests/node/test-batch337-pdf-
  length-fake-definition.test.ts 8 项（前流数据/
  字面字符串/注释/容器/本流数据内假定义不胜、
  只有假定义回退不截断、真长度对象在流后照认、
  非零代号字符串假定义不胜；修复前 6/8 失败），
  与 331+336+326 目标集 34/34。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8136
  pass / 4 skip / 0 fail（8140 项，827 文件、
  68354 expect）：基线第 336 批 8127 pass，本批
  +8 新守卫、上批 1 失败转绿，零断言失败。残余：
  本流假 endstream 之后或后续流数据内的假长度
  定义此时尚无从判定，仍靠声明终点对齐 endstream
  佐证；首个有佐证候选之前的无佐证精确候选且
  结构界内有有佐证者不认（内嵌完整 zlib 与真
  终点无佐证两义不猜）；流损坏/非 zlib 起头时
  指数扩大上界到文件尾试解压，成本与剩余文件
  同阶；OCR、13+ 列、跨页列续排、字形长尾、
  异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关
  写面接线 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假文件守卫 8 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 338 批（2026-12-19，本地 commit，未推）：PDF
  十三至十六栏阅读顺序重排——211 批残余「13 栏以上
  不猜」，宽幅窄栏版面十三至十六栏按行交错绘制仍
  串行。本批 src/pdfText.ts reorderColumns 栏数上限
  12 放宽到 16，门槛再抬：13–14 栏每栏 ≥8 片段且
  ≥8 个不同 y、15–16 栏每栏 ≥9 片段且 ≥9 个不同
  y，其余口径不变（簇间间隔、散布 ≤48 且小于相邻
  间隔、相邻栏 y 重叠、栏内 y 单调、交错切换
  ≥2×栏数−1）；17 栏以上/任一栏不足不猜，无框线
  表格仍优先于分栏。docs/office.md 同步，batch211
  十三栏旧守卫同步新口径（7 行不足 8 行门槛）。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch338-pdf-thirteen-sixteen-columns.test.ts
  9 项（十三/十四栏 8 行、十五/十六栏 9 行重排，
  十三栏 7 行/十五栏 8 行/一栏不足/十七栏不猜，
  已是栏序不重排），与 211+210 目标集 21/21。
  tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8134 pass / 4 skip / 11 fail
  （8149 项，828 文件、68347 expect）：基线第 337
  批 8136 pass，本批 +9 新守卫；11 失败为 5 秒
  超时与 batch129 上传/batch66 memorygate 时序
  抖动，失败文件单跑（--timeout=60000）115/115
  通过，零断言失败。残余：十七栏以上与跨页栏
  续排；本流假 endstream 之后或后续流数据内的假
  长度定义仍靠声明终点对齐佐证；首个有佐证候选
  之前的无佐证精确候选且结构界内有有佐证者不认
  （两义不猜）；流损坏/非 zlib 起头时指数扩大
  上界到文件尾试解压、成本与剩余文件同阶；OCR、
  字形长尾、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 9 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 339 批（2026-12-19，本地 commit，未推）：PDF
  十七至二十栏阅读顺序重排——338 批残余「十七栏以上
  不猜」，超宽幅窄栏版面十七至二十栏按行交错绘制仍
  串行。本批 src/pdfText.ts reorderColumns 栏数上限
  16 放宽到 20，门槛再抬：17–18 栏每栏 ≥10 片段且
  ≥10 个不同 y、19–20 栏每栏 ≥11 片段且 ≥11 个
  不同 y，其余口径不变（簇间间隔、散布 ≤48 且小于
  相邻间隔、相邻栏 y 重叠、栏内 y 单调、交错切换
  ≥2×栏数−1）；21 栏以上/任一栏不足不猜，无框线
  表格仍优先于分栏。docs/office.md 同步（batch338
  十七栏 9 行旧守卫在新门槛下仍不猜、断言不变）。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch339-pdf-seventeen-twenty-columns.test.ts
  9 项（十七/十八栏 10 行、十九/二十栏 11 行重排，
  十七栏 9 行/十九栏 10 行/一栏不足/二十一栏不猜，
  已是栏序不重排），与 338 目标集 18/18。
  tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8154 pass / 4 skip / 0 fail
  （8158 项，829 文件、68391 expect）：基线第 338
  批 8134 pass，本批 +9 新守卫 + 上批 11 失败转绿
  吻合，零断言失败。残余：二十一栏以上与跨页栏
  续排；本流假 endstream 之后或后续流数据内的假
  长度定义仍靠声明终点对齐佐证；首个有佐证候选
  之前的无佐证精确候选且结构界内有有佐证者不认
  （两义不猜）；流损坏/非 zlib 起头时指数扩大
  上界到文件尾试解压、成本与剩余文件同阶；OCR、
  字形长尾、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假文件守卫 9 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 340 批（2026-12-19，本地 commit，未推）：PDF
  字形名长尾扩表二——换残余面，不再扩栏数。203 批扩表后
  Latin Extended-A 仍缺带帽/长音/短音/鼻音符/逗号下加/
  划线字母，罗马尼亚逗号下加、货币/分数、数学集合与逻辑
  符号字形名认不出占码跳过。本批 src/pdfText.ts
  GLYPH_NAMES 再扩约 110 条（Adobe 字形命名确定映射）：
  Ccircumflex/Hcircumflex/Jcircumflex/Wcircumflex 等带帽、
  Emacron/Imacron/Omacron/Umacron 长音、Ebreve/Ibreve/
  Obreve/Ubreve 短音、Itilde/Utilde、Uogonek、G/K/L/N/R
  commaaccent、Dcroat/Tbar/Eng/IJ/kra/napostrophe/Ldot、
  Scommaaccent/Tcommaaccent、Schwa/schwa、franc/lira/won/
  dong 等货币、interrobang/onethird 等标点分数、
  increment/gradient/logicaland/logicalor/intersection/
  union/propersubset/superset 等数学符号；认不出仍占码
  跳过计数不猜，合字组分认新名。docs/office.md 同步。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch340-pdf-glyph-names-extended.test.ts 9 项
  （带帽长音、短音鼻音符、逗号下加划线、罗马尼亚与
  schwa、IJ/kra/Ldot、货币分数、数学集合逻辑、合字组分
  认新名、认不出不猜），与 203 目标集 16/16。
  tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8155 pass / 4 skip / 8 fail
  （8167 项，830 文件、68402 expect）：基线第 339
  批 8154 pass，本批 +9 新守卫；8 失败全为 5 秒超时
  （kanban/vault/reviewer/sso 时序抖动），失败 5 文件
  单跑（--timeout=60000）102/102 通过，零断言失败。
  残余：二十一栏以上与跨页栏续排；字形名表外其余长尾
  （Adobe 全表未收，如越南语带调字母、组合附加符）；
  本流假 endstream 之后或后续流数据内的假长度定义仍靠
  声明终点对齐佐证；首个有佐证候选之前的无佐证精确
  候选且结构界内有有佐证者不认（两义不猜）；流损坏/
  非 zlib 起头时指数扩大上界到文件尾试解压、成本与
  剩余文件同阶；OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面接线 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假文件守卫 9 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 341 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第一步 Go——换残余面，不再扩 PDF 栏数/字形表。
  144 批残余「跨语言（Go/Rust/Java 等）未做」，.go 此前
  明示拒绝。本批 src/codeGraph.ts 支持 .go：定义解析
  函数/接收者方法/结构体（class）/接口/类型别名/单条
  const·var，导出标记认首字母大写，泛型类型参数跳过；
  导入认单条与 import ( ... ) 分组块（别名覆盖本地名、
  ./_ 不登记本地名、路径末段 vN 时包名取前一段）；无
  go.mod 模块名，包路径不猜本地目录，导入边 external
  且 resolvedFile 为 null（本地包同样）；注释/字符串/
  跨行原始字符串先剥离不误报，Go 关键字不计引用；
  src/inspectCli.ts inspect code 收 .go。docs/code-graph.md
  同步。工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch341-code-graph-go.test.ts 9 项（定义/分组
  导入/单条导入/引用与谁调用谁/原始字符串/关键字/
  其余扩展名拒绝/inspect 收 .go/状态往返），与
  144+148 目标集 19/19。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8161 pass / 4 skip /
  11 fail（8176 项，831 文件、68415 expect）：基线
  第 340 批 8155 pass，本批 +9 新守卫；11 失败为
  5 秒超时（cli/batch86 vault/reviewer/kanban/sso/
  vault）与 delegateParallel 慢 provider 计时抖动，
  失败 7 文件单跑（--timeout=60000）除 delegateParallel
  偶发外全过、该项复跑有全过轮次，零断言失败。
  残余：跨语言其余（Rust/Java 等）；Go 的 go.mod
  模块名解析本地包、type/const/var 分组块内条目、
  接收者/包限定方法调用引用未做；二十一栏以上与
  跨页栏续排、字形名表外长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面接线 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 9 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 342 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第二步 Rust——换残余面。341 批残余「跨语言其余
  （Rust/Java 等）」，.rs 此前明示拒绝。本批 src/codeGraph.ts
  支持 .rs：定义解析函数/方法（缩进 fn）/结构体与 union
  （class）/枚举/trait（interface）/类型别名/const·static/
  宏（function），导出标记认裸 pub（pub(crate) 等受限可见
  不算），原始标识符 r#match 按裸名登记；use 导入认分组/
  嵌套花括号/self/*/as 别名/as _、跨行，pub use 为再导出
  （pub(crate) use 不算）；无 Cargo/mod 树不猜本地文件，
  crate/self/super 与外部 crate 同样 external 且 resolvedFile
  为 null；注释（含嵌套块注释）/字符串/原始字符串/字节
  字符串/char 字面量/生命周期先剥离不误报，裸关键字不计
  引用；路径限定调用 util::helper()、宏调用 shout!()、
  turbofish generic::<u32>() 计调用，点方法 w.render() 不计；
  src/inspectCli.ts inspect code 收 .rs。docs/code-graph.md
  同步，batch341 拒绝守卫改 .java 同步新口径。工具数仍 66，
  未动 desktop/。新守卫 tests/node/
  test-batch342-code-graph-rust.test.ts 9 项（定义/use 导入/
  跨行嵌套/引用与谁调用谁/宏与 turbofish/原始标识符/
  原始与字节字符串/其余扩展名拒绝/inspect 收 .rs+状态
  往返），与 341+144+148 目标集 28/28。tsc --noEmit 0 错。
  全量（TMPDIR 清空、--parallel=2）8171 pass / 4 skip /
  10 fail（8185 项，832 文件、68429 expect）：基线第 341
  批 8161 pass，本批 +9 新守卫 + 上批 1 失败转绿；10 失败
  全为 5 秒超时（cli/batch86 vault/reviewer/sso/vault），
  失败 6 文件单跑（--timeout=60000）149/149 通过，零断言
  失败。残余：跨语言其余（Java 等）；Rust 的 Cargo/mod 树
  解析本地文件、内联 mod 内定义、trait 关联项、
  #[macro_export] 导出标记、点方法调用引用未做；Go 的
  go.mod 模块名解析本地包、type/const/var 分组块内条目、
  接收者/包限定方法调用引用未做；二十一栏以上与跨页栏
  续排、字形名表外长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、未 Do
  的 Form 段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

- 第 343 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第三步 Java——换残余面。342 批残余「跨语言其余
  （Java 等）」，.java 此前明示拒绝。本批 src/codeGraph.ts
  支持 .java：定义解析类/接口/枚举/record/@interface
  （interface）/构造器/方法/static final 字段（const），
  导出标记认 public，注解行方法、泛型返回与 throws 认，
  构造器与方法以返回类型有无区分（修饰符不冒充返回类型）；
  import/import static/通配导入登记（通配不登记本地名）；
  无源码根不猜本地文件，导入边 external 且 resolvedFile
  为 null；注释/字符串/文本块/char 字面量先剥离不误报，
  裸关键字不计引用；this/super 方法调用计引用，点方法
  w.render()、Util.helper() 成员名不计，裸调用不冒充定义；
  src/inspectCli.ts inspect code 收 .java。docs/code-graph.md
  同步，batch341/342 拒绝守卫改 .kt 同步新口径。工具数仍 66，
  未动 desktop/。新守卫 tests/node/
  test-batch343-code-graph-java.test.ts 9 项（定义/导入/
  引用与谁调用谁/this·super/裸调用不冒充/泛型与 throws/
  文本块/其余扩展名拒绝/inspect 收 .java+状态往返），与
  342+341+144+148 目标集 37 项中 36 过（this/super 守卫
  首版同行双定义口径修正后与 342+341 同跑 27/27）。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8182 pass / 4 skip / 8 fail（8194 项，833 文件、
  68455 expect）：基线第 342 批 8171 pass，本批 +9 新守卫
  + 上批 2 失败转绿；8 失败全为 5 秒超时（cli/batch86
  vault/reviewer/sso/vault），失败 5 文件单跑
  （--timeout=60000）119/119 通过，零断言失败。残余：
  跨语言其余（Kotlin/C# 等）；Java 的源码根解析本地文件、
  枚举常量、注解元素默认值、点方法调用引用未做；Rust 的
  Cargo/mod 树解析本地文件、内联 mod 内定义、trait 关联项、
  #[macro_export] 导出标记、点方法调用引用未做；Go 的
  go.mod 模块名解析本地包、type/const/var 分组块内条目、
  接收者/包限定方法调用引用未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、OCR、
  异差 xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

- 第 344 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第四步 Kotlin——换残余面。343 批残余「跨语言其余
  （Kotlin/C# 等）」，.kt 此前明示拒绝。本批 src/codeGraph.ts
  支持 .kt：定义解析类/接口/枚举/object/typealias/函数/方法
  （缩进 fun）/顶层 val·var 与 const val（const），导出标记
  认默认可见（private/protected/internal 不算），扩展函数、
  密封/数据类、fun interface、注解行方法认，反引号标识符
  按裸名登记；import/as 别名/通配导入登记（通配不登记本地
  名）；无源码根不猜本地文件，导入边 external 且 resolvedFile
  为 null；注释（含嵌套块注释）/字符串/原始字符串/char
  字面量先剥离不误报，裸关键字不计引用；this/super 方法
  调用计引用，点方法 w.render() 成员名不计，局部 val/var
  不登记；src/inspectCli.ts inspect code 收 .kt。
  docs/code-graph.md 同步，batch341/342/343 拒绝守卫改 .cs
  同步新口径。工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch344-code-graph-kotlin.test.ts 9 项（定义/导入/
  引用与谁调用谁/this·super/裸调用不冒充/泛型与密封/原始
  字符串与反引号/其余扩展名拒绝/inspect 收 .kt+状态往返），
  与 343+342+341 同跑 36/36。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8189 pass / 4 skip / 10 fail
  （8203 项，834 文件、68467 expect）：基线第 343 批 8182
  pass，本批 +9 新守卫；10 失败为 5 秒超时（cli/slack/
  batch86 vault/reviewer/sso/vault）与 batch129 上传时序
  抖动，失败 7 文件单跑（--timeout=60000）142/142 通过，
  零断言失败。残余：跨语言其余（C# 等）；Kotlin 的源码根
  解析本地文件、枚举条目、次构造器、属性访问器、字符串
  模板内引用、点方法调用引用未做；Java 的源码根解析本地
  文件、枚举常量、注解元素默认值、点方法调用引用未做；
  Rust 的 Cargo/mod 树解析本地文件、内联 mod 内定义、trait
  关联项、#[macro_export] 导出标记、点方法调用引用未做；
  Go 的 go.mod 模块名解析本地包、type/const/var 分组块内
  条目、接收者/包限定方法调用引用未做；二十一栏以上与
  跨页栏续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、未 Do
  的 Form 段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

- 第 345 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第五步 C#——换残余面。344 批残余「跨语言其余
  （C# 等）」，.cs 此前明示拒绝。本批 src/codeGraph.ts
  支持 .cs：定义解析类/接口/枚举/struct/record/delegate
  （type）/方法/构造器/const 字段，导出标记认 public，
  扩展方法、泛型、异步、特性行方法认，逐字标识符 @class
  按裸名登记（返回类型佐证、关键字名照登记）；using/
  global using/using static/别名导入登记（普通与 static
  using 不登记本地名、别名才登记，局部 using var 不算
  导入）；无项目引用不猜本地文件，导入边 external 且
  resolvedFile 为 null；注释/字符串/逐字字符串/插值
  字符串/原始字符串/char 字面量先剥离不误报，裸关键字
  不计引用；this/base 方法调用计引用，点方法 w.Render()
  成员名不计，裸调用不冒充定义；src/inspectCli.ts
  inspect code 收 .cs。docs/code-graph.md 同步，
  batch341/342/343/344 拒绝守卫改 .php 同步新口径。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch345-code-graph-csharp.test.ts 9 项（定义/
  导入/引用与谁调用谁/this·base/裸调用不冒充/泛型与
  扩展/逐字标识符与插值字符串/其余扩展名拒绝/inspect
  收 .cs+状态往返），与 344+343+342+341 同跑 45/45。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8208 pass / 4 skip / 0 fail（8212 项，835 文件、
  68507 expect）：基线第 344 批 8189 pass，本批 +9 新
  守卫 + 上批 10 失败转绿，零断言失败。残余：跨语言
  其余（PHP 等）；C# 的项目引用解析本地文件、命名空间
  直写类型引用（普通 using 不登记本地名，跨文件直写
  类型名不在本文件 watched 集内）、枚举成员、属性/
  事件/索引器/运算符、插值字符串洞内引用、点方法调用
  引用未做；Kotlin 的源码根解析本地文件、枚举条目、
  次构造器、属性访问器、字符串模板内引用、点方法调用
  引用未做；Java 的源码根解析本地文件、枚举常量、注解
  元素默认值、点方法调用引用未做；Rust 的 Cargo/mod 树
  解析本地文件、内联 mod 内定义、trait 关联项、
  #[macro_export] 导出标记、点方法调用引用未做；Go 的
  go.mod 模块名解析本地包、type/const/var 分组块内
  条目、接收者/包限定方法调用引用未做；二十一栏以上
  与跨页栏续排、字形长尾、假长度定义/两义候选/试解压
  成本、OCR、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、工具/网关
  写面 owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 9 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 346 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第六步 PHP——换残余面。345 批残余「跨语言其余
  （PHP 等）」，.php 此前明示拒绝。本批 src/codeGraph.ts
  支持 .php：定义解析类/接口/trait（class）/枚举/函数/
  方法（缩进 function）/const，顶层定义默认导出，方法与
  类 const 无修饰默认 public、private/protected 不算导出，
  属性行方法认，匿名类/闭包/箭头函数不冒充定义；use/分组
  use/use function/use const/类内 trait use 登记，字面量
  require/include 只登记路径（__DIR__ 相对与 ./ ../ 相对
  才解析候选）；无 Composer autoload 映射不猜本地文件，
  use 边 external 且 resolvedFile 为 null；heredoc/nowdoc/
  # 注释/字符串/混排 HTML 先剥离不误报，裸关键字不计
  引用；$this->/self::/static::/parent:: 调用计引用，
  $w->render()、Util::helper() 成员名与变量 $helper 不计；
  src/inspectCli.ts inspect code 收 .php。docs/code-graph.md
  同步，batch341/342/343/344/345 拒绝守卫改 .rb 同步新
  口径。工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch346-code-graph-php.test.ts 9 项（定义/use 与
  require 导入/引用与谁调用谁/$this 与 self·static·parent/
  trait use 与闭包 use/属性行与匿名类/heredoc 与混排 HTML/
  其余扩展名拒绝/inspect 收 .php+状态往返），与
  345+344+343+342+341 目标集 54/54。tsc --noEmit 0 错。
  全量（TMPDIR 清空、--parallel=2）8215 pass / 4 skip /
  2 fail（8221 项，836 文件、68534 expect）：基线第 345
  批 8208 pass，本批 +9 新守卫；2 失败为 bot 串行与
  delegateParallel 时序抖动，失败 2 文件单跑
  （--timeout=60000）34/34 通过，零断言失败。残余：
  跨语言其余（Ruby 等）；PHP 的 Composer autoload 解析
  本地文件、枚举 case、属性/构造器提升参数、define()
  常量、字符串插值洞内引用、点方法/静态成员调用引用、
  函数/类名大小写不敏感口径未做；C# 的项目引用解析
  本地文件、命名空间直写类型引用、枚举成员、属性/事件/
  索引器/运算符、插值字符串洞内引用、点方法调用引用
  未做；Kotlin 的源码根解析本地文件、枚举条目、次构造器、
  属性访问器、字符串模板内引用、点方法调用引用未做；
  Java 的源码根解析本地文件、枚举常量、注解元素默认值、
  点方法调用引用未做；Rust 的 Cargo/mod 树解析本地文件、
  内联 mod 内定义、trait 关联项、#[macro_export] 导出
  标记、点方法调用引用未做；Go 的 go.mod 模块名解析
  本地包、type/const/var 分组块内条目、接收者/包限定
  方法调用引用未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 347 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第七步 Ruby——换残余面。346 批残余「跨语言其余
  （Ruby 等）」，.rb 此前明示拒绝。本批 src/codeGraph.ts
  支持 .rb：定义解析类/模块（class）/def（缩进按方法、
  顶层按函数）/单例方法 def self.x/常量赋值/
  attr_accessor·reader·writer 符号（方法），默认可见即
  导出、private def/protected def 不算，方法名 ?/!/= 后缀
  按裸名登记，class << self 内 def 认、define_method/alias
  不冒充定义；require 只登记路径，require_relative 相对
  本文件解析候选（省 .rb 后缀补上），autoload :Name, "path"
  登记常量名；无 $LOAD_PATH/gem 解析不猜本地文件，require
  边 external 且 resolvedFile 为 null；heredoc/%w 等百分
  字面量/=begin 块注释/__END__ 后 DATA/# 注释/字符串/符号
  先剥离不误报，裸关键字不计引用；self. 方法调用计引用，
  w.render() 成员名、符号、哈希标签、实例变量不计；
  src/inspectCli.ts inspect code 收 .rb。docs/code-graph.md
  同步，batch341/342/343/344/345/346 拒绝守卫改 .swift 同步
  新口径。工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch347-code-graph-ruby.test.ts 9 项（定义/require 与
  autoload 导入/引用与谁调用谁/self. 与点方法·符号·标签·
  实例变量/attr 与 class << self/heredoc 与 %w·=begin·__END__/
  移位与插值/其余扩展名拒绝/inspect 收 .rb+状态往返），与
  346+345+344+343+342+341 目标集 63/63（首跑守卫抓出
  Example::Widget 第二个冒号被当符号剥离，修剥离层后全过）。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8226 pass / 4 skip / 0 fail（8230 项，837 文件、
  68562 expect）：基线第 346 批 8215 pass，本批 +9 新
  守卫 + 上批 2 失败转绿，零断言失败。残余：
  跨语言其余（Swift 等）；Ruby 的 $LOAD_PATH/gem 解析
  本地文件、private/protected 可见性段追踪、
  define_method/alias、字符串插值洞内引用、正则字面量
  剥离、点方法调用引用未做；PHP 的 Composer autoload
  解析本地文件、枚举 case、属性/构造器提升参数、define()
  常量、字符串插值洞内引用、点方法/静态成员调用引用、
  函数/类名大小写不敏感口径未做；C# 的项目引用解析
  本地文件、命名空间直写类型引用、枚举成员、属性/事件/
  索引器/运算符、插值字符串洞内引用、点方法调用引用
  未做；Kotlin 的源码根解析本地文件、枚举条目、次构造器、
  属性访问器、字符串模板内引用、点方法调用引用未做；
  Java 的源码根解析本地文件、枚举常量、注解元素默认值、
  点方法调用引用未做；Rust 的 Cargo/mod 树解析本地文件、
  内联 mod 内定义、trait 关联项、#[macro_export] 导出
  标记、点方法调用引用未做；Go 的 go.mod 模块名解析
  本地包、type/const/var 分组块内条目、接收者/包限定
  方法调用引用未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面接线 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 348 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第八步 Swift——换残余面。347 批残余「跨语言其余
  （Swift 等）」，.swift 此前明示拒绝。本批 src/codeGraph.ts
  支持 .swift：定义解析类/结构体/actor（class）/协议
  （interface）/枚举/typealias/func（缩进按方法）/
  init·deinit·subscript（方法）/顶层 let·var 与 static·class
  存储属性（const），导出认 public/open（internal 默认不算），
  属性行方法、extension 内方法、泛型 func 认，反引号标识符
  按裸名登记，枚举 case/运算符函数/闭包不冒充定义；
  import/@testable import/@_exported import（再导出）/限定
  导入登记；无模块映射不猜本地文件，导入边 external 且
  resolvedFile 为 null；嵌套块注释/多行与原始字符串先剥离
  不误报，裸关键字不计引用；self/Self/super 方法调用计
  引用，w.render() 成员名、参数标签、属性名不计；
  src/inspectCli.ts inspect code 收 .swift。docs/code-graph.md
  同步，batch341–347 拒绝守卫改 .scala 同步新口径。工具数
  仍 66，未动 desktop/。新守卫 tests/node/
  test-batch348-code-graph-swift.test.ts 9 项（定义/导入/
  引用与谁调用谁/self·Self·super 与点方法·标签·属性名/
  extension 与反引号/嵌套注释与多行·原始字符串/actor 与
  泛型/其余扩展名拒绝/inspect 收 .swift+状态往返），与
  347+346+345+344+343+342+341 目标集 72/72（首跑守卫抓出
  模板正则转义与 Self. 通用点访问排除两处真 bug，修后全过）。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8233 pass / 4 skip / 2 fail（8239 项，838 文件、
  68580 expect）：基线第 347 批 8226 pass，本批 +9 新守卫；
  2 失败为 5 秒超时（cli 二进制 help、batch87 并发 ensure），
  失败 2 文件单跑（--timeout=60000）16/16 通过，零断言失败。
  残余：跨语言其余（Scala 等）；Swift 的模块映射解析本地
  文件、枚举 case、实例属性/下标细节、字符串插值洞内引用、
  点方法调用引用未做；Ruby 的 $LOAD_PATH/gem 解析本地文件、
  private/protected 可见性段追踪、define_method/alias、
  字符串插值洞内引用、正则字面量剥离、点方法调用引用未做；
  PHP 的 Composer autoload 解析本地文件、枚举 case、属性/
  构造器提升参数、define() 常量、字符串插值洞内引用、
  点方法/静态成员调用引用、函数/类名大小写不敏感口径未做；
  C# 的项目引用解析本地文件、命名空间直写类型引用、枚举
  成员、属性/事件/索引器/运算符、插值字符串洞内引用、点
  方法调用引用未做；Kotlin 的源码根解析本地文件、枚举条目、
  次构造器、属性访问器、字符串模板内引用、点方法调用引用
  未做；Java 的源码根解析本地文件、枚举常量、注解元素
  默认值、点方法调用引用未做；Rust 的 Cargo/mod 树解析
  本地文件、内联 mod 内定义、trait 关联项、#[macro_export]
  导出标记、点方法调用引用未做；Go 的 go.mod 模块名解析
  本地包、type/const/var 分组块内条目、接收者/包限定方法
  调用引用未做；二十一栏以上与跨页栏续排、字形长尾、假
  长度定义/两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面接线 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假仓库守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token 落盘
  未做。snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 349 批（2026-12-19，本地 commit，未推）：电子表格
  公式函数子集扩充——换残余面（不再扩代码图谱语言）。
  145 批残余函数只支持 SUM/AVERAGE/COUNT/COUNTA/MIN/MAX/IF，
  常见逻辑/错误处理/数值/文本函数全回 #NAME?。本批
  src/sheetCalc.ts 新增：逻辑 AND/OR/NOT/XOR/TRUE/FALSE
  （区域内只认布尔/数值格、文本与空格忽略，无逻辑值
  #VALUE!）；错误处理 IFERROR/IFNA/NA/ISERROR/ISNA/
  ISBLANK/ISNUMBER/ISTEXT/ISLOGICAL（回退分支惰性，
  IFNA 只吞 #N/A，循环引用不被 IFERROR/ISERROR 吞掉防
  掩盖环与污染备忘）；数值 ABS/INT/ROUND/ROUNDUP/
  ROUNDDOWN/MOD/POWER/SQRT/COUNTBLANK（ROUND 按十进制
  数字串半值远离零，ROUND(2.675,2)=2.68，负位数认，
  MOD 结果符号随除数）；文本 LEN/LEFT/RIGHT/MID/UPPER/
  LOWER/TRIM/CONCAT/TEXTJOIN/VALUE/EXACT/REPT/FIND
  （按 Unicode 码点计数，REPT 上限 32767 字符明示）；
  xlsx 的 _xlfn. 前缀函数名剥前缀后认，TRUE()/FALSE()
  带括号形态认；聚合函数零参数与各函数参数个数不合
  #VALUE! 明示，未知函数 #NAME? 附支持清单。docs/office.md
  同步。工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch349-sheet-calc-functions.test.ts 10 项（逻辑/
  无逻辑值/IFERROR·IFNA 惰性/循环不吞/IS 系列与
  COUNTBLANK/数值符号与错误码/ROUND 十进制/文本码点/
  CONCAT·TEXTJOIN 等/_xlfn. 与参数个数），与 batch145
  同跑 17/17。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8245 pass / 4 skip / 0 fail（8249 项，
  839 文件、68624 expect）：基线第 348 批 8233 pass，
  本批 +10 新守卫 + 上批 2 失败转绿，零断言失败。残余：
  查找引用（VLOOKUP/XLOOKUP/INDEX/MATCH，区域求值现为
  扁平数组无行列维度）、条件聚合 SUMIF/COUNTIF/
  AVERAGEIF、日期/时间函数、TEXT 格式码、数组公式、
  定义名/外部链接未做；跨语言其余（Scala 等）与各语言
  本地文件解析、二十一栏以上与跨页栏续排、字形长尾、
  假长度定义/两义候选/试解压成本、OCR、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假表守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 350 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第九步 Scala——换残余面（349 批为电子表格）。
  348 批残余「跨语言其余（Scala 等）」，`.scala` 此前
  明示拒绝。本批 src/codeGraph.ts、src/inspectCli.ts：
  定义解析类/trait（interface）/object/枚举/type/def
  （缩进按方法、顶层按函数）/given 命名实例/顶层与
  final 的 val·var（const），默认可见即导出，
  private/protected（含 [this]/[x] 作用域限定）不算；
  extension 同行 def、sealed trait、opaque type、注解行
  方法、反引号标识符认，枚举 case/运算符 def/模式
  val (a, b) 不冒充定义。import 花括号（=> 与 as 别名、
  通配 _/*、given、改名隐藏 => _ 不登记本地名）/通配/
  as 别名与 export（再导出）登记；无构建工具包映射
  不猜本地文件，导入边 external、resolvedFile 为 null。
  嵌套块注释/三引号与插值字符串/符号字面量先剥离
  不误报，裸关键字不计引用；this/super 方法调用计
  引用，点方法 w.render() 成员名、命名参数标签、注解名
  不计；inspect code 收 `.scala`。docs/code-graph.md
  同步，batch341–348 拒绝守卫改 `.dart` 同步新口径。
  工具数仍 66，未动 desktop/。新守卫 tests/node/
  test-batch350-code-graph-scala.test.ts 9 项（定义/
  导入/引用与谁调用谁/this·super 与点方法·标签·注解名/
  extension 与反引号/嵌套注释与三引号·插值·符号/
  sealed·opaque·作用域限定/其余扩展名拒绝/inspect 收
  .scala+状态往返），与 batch341–348 同跑 81/81。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8254 pass / 4 skip / 0 fail（8258 项，840 文件、
  68654 expect）：基线第 349 批 8245 pass，本批 +9
  新守卫，零断言失败。残余：跨语言其余（Dart 等）；
  Scala 的构建工具包映射解析本地文件、枚举 case、
  extension 块内细节、跨行花括号导入、字符串插值洞内
  引用、点方法调用引用未做；电子表格查找引用/条件聚合/
  日期时间函数/TEXT 格式码/数组公式/定义名未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假仓库守卫 9 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 351 批（2026-12-19，本地 commit，未推）：电子表格
  条件聚合——换残余面（350 批为代码图谱 Scala）。349 批
  残余条件聚合 SUMIF/COUNTIF/AVERAGEIF 未做，常见条件
  聚合公式全回 #NAME?。本批 src/sheetCalc.ts 新增
  COUNTIF/SUMIF/AVERAGEIF 与 COUNTIFS/SUMIFS/AVERAGEIFS/
  MINIFS/MAXIFS：条件认比较符前缀、文本通配 */? 与 ~
  转义（不分大小写）、"=" 空格、"<>" 非空、"<>x" 含空格
  一切不等于者；数值条件只比数值格、数值文本格与数值
  条件相等、文本条件只比文本格、布尔只比布尔，条件里
  的日期文本只按文本比较不按日期解析；区域网格保留
  行列尺寸，SUMIF/AVERAGEIF 求和区可省、尺寸不同自
  左上角锚定扩区（标量对多格条件区 #VALUE! 明示），
  IFS 各条件区与值区尺寸须一致、不合 #VALUE!；值区
  只认数值格，SUM 无命中回 0、AVERAGE 无命中 #DIV/0!、
  MINIFS/MAXIFS 无命中回 0。docs/office.md 同步。工具数
  仍 66，未动 desktop/。新守卫 tests/node/
  test-batch351-sheet-calc-conditional.test.ts 10 项
  （文本/通配/布尔、数值比较与数值文本、空格与不等、
  SUMIF/AVERAGEIF 无命中、锚定扩区、IFS 与 MINIFS/
  MAXIFS、尺寸不一致与参数个数、通配转义与文本关系、
  条件来自单元格、二区域对齐），与 batch349/145 同跑
  27/27。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8262 pass / 4 skip / 2 fail（8268 项，
  841 文件、68669 expect）：基线第 350 批 8254 pass，
  本批 +10 新守卫；2 失败为 delegateParallel 与
  batch129 上传时序抖动，失败 2 文件单跑
  （--timeout=60000）27/27 通过，零断言失败。残余：
  查找引用（VLOOKUP/XLOOKUP/INDEX/MATCH）、日期/时间
  函数、TEXT 格式码、数组公式、定义名/外部链接未做；
  跨语言其余（Dart 等）与各语言本地文件解析、二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 352 批（2026-12-19，本地 commit，未推）：电子表格
  查找引用——换残余面（351 批为条件聚合）。351 批残余
  查找引用 VLOOKUP/XLOOKUP/INDEX/MATCH 未做，常见查找
  公式全回 #NAME?。本批 src/sheetCalc.ts 新增 INDEX/
  MATCH/VLOOKUP/HLOOKUP/XLOOKUP/XMATCH：精确匹配同
  类型才等（数值文本不等于数值、文本不分大小写、通配
  只对文本查找值，MATCH/VLOOKUP/HLOOKUP 精确认通配、
  XLOOKUP/XMATCH 通配须模式 2），近似匹配按 Excel
  类型序找最接近者、重复取末位（Excel 假定已排序用
  二分，未排序本实现全扫取最接近者、确定性明示），
  XLOOKUP/XMATCH 认下一个较小/较大与反向/二分搜索
  模式，命中空格回 0，XLOOKUP 未找到回退分支惰性；
  INDEX 整行/整列与 XLOOKUP 多列返回的溢出结果不
  支持、明示 #VALUE!，序号越界 #REF!、未找到 #N/A、
  模式不合 #VALUE!。docs/office.md 同步，batch145/349
  未知函数旧守卫改 LOOKUP 同步新口径。工具数仍 66，
  未动 desktop/。新守卫 tests/node/
  test-batch352-sheet-calc-lookup.test.ts 10 项，与
  batch351/349 同跑 30/30。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8273 pass / 4 skip /
  1 fail（8278 项，842 文件、68688 expect）：基线
  第 351 批 8262 pass，本批 +10 新守卫 + 上批 2 失败
  转绿；1 失败为 batch145 旧断言口径（VLOOKUP 此前
  断言 #NAME?），已同步改 LOOKUP、单跑 17/17 通过，
  零功能断言失败。残余：LOOKUP 向量式、日期/时间
  函数、TEXT 格式码、数组公式、定义名/外部链接未做；
  跨语言其余（Dart 等）与各语言本地文件解析、二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 353 批（2026-12-19，本地 commit，未推）：电子表格
  日期/时间函数——换残余面（352 批为查找引用）。352 批
  残余日期/时间函数未做，常见日期公式全回 #NAME?。本批
  src/sheetCalc.ts 新增 DATE/TIME/YEAR/MONTH/DAY/HOUR/
  MINUTE/SECOND/WEEKDAY/WEEKNUM/ISOWEEKNUM/EDATE/
  EOMONTH/DATEDIF/DATEVALUE/TIMEVALUE/NETWORKDAYS/
  WORKDAY：Excel 1900 日期系统（序列 1 = 1900-01-01，
  序列 60 是假闰日 1900-02-29、与已存序列值对齐不
  纠正，上限 2958465 = 9999-12-31），DATE 年份 0–1899
  加 1900、月日越界滚动、越界 #NUM!，TIME 超过一天
  回绕、负数 #NUM!，日期参数认年月日在前的日期文本
  强转，WEEKDAY 认 1/2/3/11–17 类型，WEEKNUM 认
  1/2/11–17/21（21 = ISO），EDATE/EOMONTH 月末钳制
  并保留时间，DATEDIF 认 Y/M/D/YM/YD/MD 六单位
  （开始晚于结束/单位不合 #NUM!），DATEVALUE 只认
  年月日在前的写法（月/日/年歧义写法不猜报 #VALUE!），
  NETWORKDAYS/WORKDAY 跳周末与假期区（假期落在周末
  不重复扣，反向计数为负）。docs/office.md 同步。工具数
  仍 66，未动 desktop/。新守卫 tests/node/
  test-batch353-sheet-calc-datetime.test.ts 10 项
  （DATE 序列与假闰日/越界、TIME 回绕、拆解、WEEKDAY、
  WEEKNUM/ISO、EDATE/EOMONTH、DATEDIF、DATEVALUE/
  TIMEVALUE、NETWORKDAYS/WORKDAY），与 batch352/351/
  349 同跑 40/40。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8281 pass / 4 skip / 3 fail（8288 项，
  843 文件、68703 expect）：基线第 352 批 8273 pass，
  本批 +10 新守卫；3 失败为 bot 串行、batch129 上传、
  batch78 pin-fetch 时序抖动，失败文件单跑
  （--timeout=60000）全过，零断言失败。残余：LOOKUP
  向量式、TEXT 格式码、数组公式、定义名/外部链接、
  TODAY/NOW（依赖系统时钟）、NETWORKDAYS.INTL/
  WORKDAY.INTL/YEARFRAC 未做；跨语言其余（Dart 等）与
  各语言本地文件解析、二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 354 批（2026-12-19，本地 commit，未推）：电子表格
  TEXT 格式码——换残余面（353 批为日期/时间）。353 批
  残余 TEXT 格式码未做，TEXT/FIXED/DOLLAR 全回 #NAME?。
  本批 src/sheetCalc.ts 新增 TEXT/FIXED/DOLLAR：格式串按
  分号分正/负/零/文本四段（引号与方括号内分号不分段），
  数值段认 0/#/? 占位、千分位逗号、尾随逗号缩放（每
  逗号除 1000）、百分号、科学计数 E+/E-、引号字面量、
  反斜杠转义、_x 留空格宽、*x 填充（文本语境零宽）、
  颜色/区域方括号忽略、[$¥-804] 一类货币符号保留；日期
  段认 yyyy/yy、mmmm/mmm/mm/m（h 后或 s 前的 m 是分钟）、
  dddd/ddd/dd/d、h/hh、s/ss 与 .000 小数秒、AM/PM 与
  A/P、[h]/[m]/[s] 累计时长，月/星期名英文、区域语言
  不猜，负数套日期格式回 ########；数值文本与年月日在前
  的日期文本强转，文本走文本段/原样；条件段 [>100]、
  分数 ?/?、DBNum 等不支持的格式码明示 #VALUE!。FIXED/
  DOLLAR 按 #,##0.00 一类口径，小数位可为负。docs/
  office.md 同步。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch354-sheet-calc-text-format.test.ts
  10 项（占位与千分位、百分号与科学计数、四段选择、
  字面量与货币、日期码、时间码与 m 消歧、累计时长、
  强转、不支持格式码、FIXED/DOLLAR），与 batch353/352/
  351/349 同跑 50/50。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8292 pass / 4 skip / 2 fail
  （8298 项，844 文件、68717 expect）：基线第 353 批
  8281 pass，本批 +10 新守卫 + 上批 1 失败转绿；2 失败为
  computer-shell 与 sessions fanout 时序抖动，失败 2 文件
  单跑（--timeout=60000）37/37 通过，零断言失败。残余：
  LOOKUP 向量式、数组公式、定义名/外部链接、TODAY/NOW
  （依赖系统时钟）、NETWORKDAYS.INTL/WORKDAY.INTL/
  YEARFRAC、TEXT 条件段/分数/区域语言月星期名未做；
  跨语言其余（Dart 等）与各语言本地文件解析、二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 355 批（2026-12-19，本地 commit，未推）：代码图谱跨语言
  第十步 Dart——换残余面（354 批为电子表格 TEXT）。350 批
  残余跨语言其余（Dart 等）未做，.dart 此前明示拒绝。本批
  src/codeGraph.ts 新增 Dart：定义解析类/mixin/extension
  （class）/枚举/typedef/函数（顶层）/方法（缩进，含构造器/
  getter·setter）/顶层 const·final 与 static const（const），
  导出认非下划线开头（下划线为库私有），注解行方法认，枚举
  值/字段/运算符/闭包不冒充定义，裸调用不冒充；import/export
  （再导出）/part 登记，相对 URI 按本文件目录解析候选，dart:/
  package: 无 pubspec 包映射不猜本地文件（external、resolvedFile
  为 null），as 前缀与 show 名登记本地名、hide 不登记，part of
  不登记导入边；嵌套块注释/原始与三引号字符串先剥离不误报，
  裸关键字不计引用；this/super 方法调用计引用，点方法
  w.render() 与级联 w..render() 成员名、命名参数标签、参数
  声明名、注解名不计；inspect code 收 .dart。docs/code-graph.md
  同步，batch341–348/350 拒绝守卫改 .lua 同步新口径。工具数
  仍 66，未动 desktop/。新守卫 tests/node/
  test-batch355-code-graph-dart.test.ts 9 项，与 batch341–348/
  350 同跑 90/90。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8303 pass / 4 skip / 0 fail（8307 项，845
  文件、68755 expect）：基线第 354 批 8292 pass，本批 +9 新
  守卫 + 上批 2 失败转绿，零断言失败。残余：跨语言其余
  （Lua 等）；Dart 的 pubspec 包映射解析本地文件、枚举值、
  字段/属性细节、字符串插值洞内引用、点方法与级联调用引用
  未做；电子表格 LOOKUP 向量式/数组公式/定义名/外部链接/
  TODAY·NOW/NETWORKDAYS.INTL·WORKDAY.INTL/YEARFRAC、TEXT
  条件段/分数/区域语言月星期名未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假仓库守卫 9 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 356 批（2026-12-19，本地 commit，未推）：电子表格
  LOOKUP/INTL/YEARFRAC——换残余面（355 批为代码图谱
  Dart）。353/354 批残余 LOOKUP 向量式、NETWORKDAYS.INTL/
  WORKDAY.INTL/YEARFRAC 未做，此前全回 #NAME?。本批
  src/sheetCalc.ts 新增 LOOKUP 向量式（查找向量+可选结果
  向量，尺寸须一致）与数组式（宽于高搜首行回末行、否则
  搜首列回末列），一律近似匹配（不大于查找值的最接近者、
  重复取末位，小于全部 #N/A）；NETWORKDAYS.INTL/
  WORKDAY.INTL 周末认数字代码 1–7（连续两天）/11–17
  （单天）与七位 0/1 字符串（周一至周日，1=周末），空格
  按缺省周六/周日，参数不合 #VALUE!，全周周末时
  WORKDAY.INTL #NUM!、NETWORKDAYS.INTL 回 0；YEARFRAC
  basis 0 美式 30/360（2 月末与 31 日调整）、1 实际/实际
  按年分段（每段天数除以该年天数、整年恰为 1）、2 实际/
  360、3 实际/365、4 欧式 30/360，开始晚于结束时交换，
  basis 不合 #NUM!。docs/office.md 同步，batch145/349
  未知函数旧守卫改 INDIRECT 同步新口径。工具数仍 66，
  未动 desktop/。新守卫 tests/node/
  test-batch356-sheet-calc-lookup-intl-yearfrac.test.ts
  10 项（向量近似/重复/文本、#N/A 与尺寸不合、数组宽/方、
  INTL 代码/字符串/假期/反向、参数不合、WORKDAY.INTL、
  全周周末、YEARFRAC 30/360 与实际口径），与 batch145/
  349/352/353 同跑 47/47。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8313 pass / 4 skip / 0 fail
  （8317 项，846 文件、68775 expect）：基线第 355 批
  8303 pass，本批 +10 新守卫，零断言失败。残余：电子
  表格数组公式/定义名/外部链接/TODAY·NOW（依赖系统
  时钟）、TEXT 条件段/分数/区域语言月星期名未做；
  跨语言其余（Lua 等）与各语言本地文件解析、二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 357 批（2026-12-19，本地 commit，未推）：代码图谱跨语言
  第十一步 Lua——换残余面（356 批为电子表格 LOOKUP/INTL/
  YEARFRAC）。355 批残余跨语言其余（Lua 等）未做，.lua 此前
  明示拒绝。本批 src/codeGraph.ts 新增 Lua：全局 function 与
  表方法（function T.m / T:m、T.m = function）认导出，
  local function / local 名 = function 不算导出，全大写赋值
  （含 local <const>）按 const 计，表构造字段函数、匿名函数、
  元表类模拟不登记，裸调用不冒充定义；require/dofile/loadfile
  字面量登记，赋值才登记本地名、裸 require 不登记，无
  package.path 解析不猜本地文件（external、resolvedFile 为
  null，scripts/chunk.lua 的 imported 名剥 .lua 后缀）；
  -- 行注释、--[==[ ]==] 长注释、[==[ ]==] 长字符串先剥离
  不误报，裸关键字不计引用，self: 方法调用计引用，点/冒号
  成员（w.render()/w:render()）、表构造键、goto 标签不计，
  表构造调用 helper { } 计调用；inspectCli 收 .lua。
  docs/code-graph.md 同步，batch341–348/350/355 拒绝守卫改
  .ex 同步新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch357-code-graph-lua.test.ts 9 项（定义/
  导入/引用与谁调用谁/成员与表键与标签/长注释与长字符串/
  表构造调用/字段函数不冒充/其余扩展名拒绝/inspect 收 .lua
  +状态往返），与 batch341–348/350/355 同跑 99 项中首跑
  98/99（守卫抓出 chunk.lua imported 名误为 lua，修后目标集
  全过）。tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8321 pass / 4 skip / 1 fail（8326 项，847 文件、68802
  expect）：基线第 356 批 8313 pass，本批 +9 新守卫，1 失败
  为 computer-shell 时序抖动，单跑 18/18 通过，零断言失败。
  残余：跨语言其余（Elixir 等）与各语言本地文件解析；Lua 的
  package.path 解析本地文件、元表/类模拟、表字段函数、字符串
  调用参数、点/冒号成员调用引用未做；电子表格数组公式/定义名/
  外部链接/TODAY·NOW（依赖系统时钟）、TEXT 条件段/分数/区域
  语言月星期名未做；二十一栏以上与跨页栏续排、字形长尾、假
  长度定义/两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假仓库守卫 9 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 358 批（2026-12-19，本地 commit，未推）：电子表格 TEXT
  条件段与分数格式——换残余面（357 批为代码图谱 Lua）。
  354/356 批残余 TEXT 条件段/分数格式未做，此前全回
  #VALUE!。本批 src/sheetCalc.ts 补：段首 [>100]/[<=-1.5]/
  [<>0] 一类条件（可与颜色/货币方括号任意先后），最多两
  条件、第三段 else、第四段文本，条件模式负号不自动加须
  明写，无 else 且不命中明示 #VALUE! 不猜回退显示，条件
  形状不合/第三段带条件/一段两条件明示报错；分数 # ?/?
  带分数、?/? 假分数、# ??/?? 按分母位数逼近（误差最小、
  并列取分母小者，逼近到整时进位）、# ?/8 与 # ?/10/# ??/100
  固定分母（数字串里 0 是占位 token，交替拼回），整数部为
  零且无 0 占位时省略、分数为零时只列整数，分数与百分号/
  小数点/科学计数混用明示不支持。docs/office.md 同步，
  batch354 不支持格式码旧守卫同步新口径（改 [>abc] 与三组
  占位）。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch358-sheet-calc-text-conditional-fraction.test.ts
  10 项（单条件+else/两条件+else+文本段/颜色先后/负号明写/
  条件不合/带分数/逼近/假分数与固定分母/前后字面量/分数
  不合），与 batch354/356/145 同跑 37/37。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8331 pass / 4 skip
  / 1 fail（8336 项，848 文件、68804 expect）：基线第 357
  批 8321 pass，本批 +10 新守卫，1 失败为 delegateParallel
  慢 provider 时序抖动，单跑 21/21 通过，零断言失败。残余：
  电子表格数组公式/定义名/外部链接/TODAY·NOW（依赖系统
  时钟）、TEXT 条件段无 else 不命中回退显示不猜、区域语言
  月星期名未做；跨语言其余（Elixir 等）与各语言本地文件
  解析；二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 359 批（2026-12-19，本地 commit，未推）：代码图谱跨语言
  第十二步 Elixir——换残余面（358 批为电子表格 TEXT 条件段/
  分数）。357 批残余跨语言其余（Elixir 等）未做，.ex 此前
  明示拒绝。本批 src/codeGraph.ts 新增 Elixir：defmodule
  （class）/defprotocol（interface）末段登记，def/defmacro/
  defguard/defdelegate 认导出，defp/defmacrop/defguardp 不算，
  函数名 ?/! 后缀按裸名登记，守卫与 do: 单行形态认；@type/
  @opaque 认导出、@typep 不算，模块属性赋值按 const 登记
  （不导出，@doc/@spec/@impl 等已知属性不登记）；defimpl/
  结构体字段/匿名函数/运算符 def 不冒充定义。alias（分组/
  as:）/import（只登记 only: 名）/require/use 登记，无 Mix
  项目映射不猜本地文件（external、resolvedFile 为 null）；
  # 注释/heredoc/sigil/原子/字符串先剥离不误报，裸关键字
  不计引用，模块末段/裸调用/捕获 &helper/1/结构体 %Widget{}
  计引用，远程/成员调用 Mod.helper()/w.render() 成员名、
  关键字键、原子、@spec 行不计；inspectCli 收 .ex。
  docs/code-graph.md 同步，batch341–348/350/355/357 拒绝
  守卫改 .erl 同步新口径。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch359-code-graph-elixir.test.ts
  9 项（定义/导入/引用与谁调用谁/模块末段与关键字键·原子·
  捕获/注释·heredoc·sigil/守卫与匿名函数/defimpl 与结构体
  字段/其余扩展名拒绝/inspect 收 .ex+状态往返），与
  batch341–348/350/355/357 同跑 108 项首跑 107/108（守卫
  抓出通用点访问排除先于 Elixir 块把模块末段也排除的真
  bug，修后目标集全过）。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8340 pass / 4 skip / 1 fail
  （8345 项，849 文件、68853 expect）：基线第 358 批
  8331 pass，本批 +9 新守卫，1 失败为 bot 串行时序抖动，
  单跑 13/13 通过，零断言失败。残余：跨语言其余（Erlang
  等）与各语言本地文件解析；Elixir 的 Mix 项目映射解析
  本地文件、defimpl/结构体字段、字符串插值洞内引用、远程
  调用成员名未做；电子表格数组公式/定义名/外部链接/
  TODAY·NOW（依赖系统时钟）、TEXT 条件段无 else 不命中
  回退显示不猜、区域语言月星期名未做；二十一栏以上与
  跨页栏续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、未 Do
  的 Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

- 第 360 批（2026-12-19，本地 commit，未推）：代码图谱跨语言
  第十三步 Erlang——换残余面（359 批为代码图谱 Elixir）。
  359 批残余跨语言其余（Erlang 等）未做，.erl 此前明示拒绝。
  本批 src/codeGraph.ts 新增 Erlang：-module（class）认导出；
  顶格函数头 name(...) ->（含 when 守卫）按 function 登记，
  同名多子句只登记首个，exported 认 -export 清单/export_all；
  -record/-type/-opaque 按 type 登记，exported 认 -export_type；
  -define 按 const 登记（不导出）；-callback 按 function 认
  导出；匿名 fun、记录字段、-spec 行不冒充定义。-import/
  -behaviour 登记，无 rebar3/OTP 应用映射不猜本地文件
  （external、resolvedFile 为 null）；-include 相对路径按
  本文件目录解析候选，-include_lib 不猜。% 注释/字符串/字符/
  引号原子先剥离不误报，裸关键字不计引用；本地调用、
  fun name/1 引用、宏 ?NAME、记录 #name{} 计引用，裸原子、
  远程调用 mod:helper() 成员名、-spec 行不计；inspectCli
  收 .erl。docs/code-graph.md 同步，batch341–348/350/355/
  357/359 拒绝守卫改 .hs 同步新口径。工具数仍 66，未动
  desktop/。新守卫 tests/node/test-batch360-code-graph-erlang.test.ts
  9 项（定义/导入/引用与谁调用谁/裸原子与远程成员与 fun 引用/
  注释·字符串·字符·引号原子/export_all 与匿名 fun/callback 与
  记录字段/其余扩展名拒绝/inspect 收 .erl+状态往返），与
  batch341–348/350/355/357/359 同跑 117/117（首跑守卫抓出
  Erlang 导入分支误插剥离函数，修后目标集全过）。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8348 pass / 4 skip
  / 2 fail（8354 项，850 文件、68871 expect）：基线第 359 批
  8340 pass，本批 +9 新守卫，2 失败为 delegateParallel 慢
  provider 与 batch66 memorygate 时序抖动，单跑全过
  （delegateParallel 复跑 21/21 三轮），零断言失败。残余：
  跨语言其余（Haskell 等）与各语言本地文件解析；Erlang 的
  rebar3/OTP 应用映射解析本地文件、多行函数头、记录字段、
  宏展开、远程调用成员名未做；电子表格数组公式/定义名/
  外部链接/TODAY·NOW（依赖系统时钟）、TEXT 条件段无 else
  不命中回退显示不猜、区域语言月星期名未做；二十一栏以上
  与跨页栏续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、未 Do
  的 Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  9 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。

- 第 361 批（2026-12-19，本地 commit，未推）：电子表格
  TEXT 区域语言月/星期名——换残余面（360 批为代码图谱
  Erlang）。354/358 批残余区域语言月星期名未做，区域码
  此前整批忽略、名字一律英文。现 `[$-804]`/`[$¥-804]`
  一类方括号里的 LCID 十六进制区域码定月/星期名
  （mmmm/mmm/dddd/ddd/mmmmm 首字）与 AM/PM（中/日/韩
  本地化，其余区域仍 AM/PM），收中（简/繁）/英/德/法/
  西/意/葡/荷/俄/波/瑞/土/日/韩区域；货币符号与区域码
  并存照常保留符号；同段两个不同区域码、认不出的区域码
  明示 #VALUE! 不猜（文本段同样校验）；`[$-x-sysdate]`/
  `[$-x-systime]` 系统区域未知按英文（此前还会把
  -x-sysdate 当货币符号漏出）；区域只管名字，小数点/
  千分位仍按格式串原样不按区域交换。docs/office.md
  同步。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch361-sheet-text-locale.test.ts
  10 项（中文月星期/上午下午/货币并存/德法/日韩/西俄英/
  系统区域/认不出与冲突/数值段不漏码/文本与条件段），
  与 batch354/358/353 同跑 40/40。tsc --noEmit 0 错。
  全量（TMPDIR 清空、--parallel=2）8359 pass / 4 skip
  / 1 fail（8364 项，851 文件、68895 expect）：基线第
  360 批 8348 pass，本批 +10 新守卫 + 上批 1 失败转绿，
  1 失败为 batch129 上传时序抖动，单跑 6/6 通过，零
  断言失败。残余：跨语言其余（Haskell 等）与各语言
  本地文件解析；电子表格数组公式/定义名/外部链接/
  TODAY·NOW（依赖系统时钟）、TEXT 条件段无 else 不命中
  回退显示不猜、区域小数点/千分位交换与表外区域码
  未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 362 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第十四步 Haskell——换残余面（361 批为电子表格
  TEXT 区域名），361 批残余跨语言其余（Haskell 等）
  未做，`.hs` 此前明示拒绝。现支持 Haskell：定义解析
  module 末段（class）/data·newtype（class）/type
  （type，含 family）/class（interface，上下文 =>
  后取类名，块内缩进签名按 method）/顶格方程（带参数
  function、无参数 const，同名多方程只登记首个，签名
  行本身不登记）；导出认 module 导出清单（Widget(..)
  含 class 方法），无清单全导出、无 module 头只导出
  main；data 构造器/记录字段、instance 方法实现、
  运算符定义、where 局部绑定不冒充定义。import 清单/
  qualified/as/hiding 登记，无 Cabal/Stack 包映射不猜
  本地文件（external、resolvedFile 为 null），
  qualified 只登记限定段、清单名不冒充裸名。-- 行注释
  （--> 运算符不误剥）/{- -} 嵌套块注释（含 pragma）/
  字符串/字符先剥离不误报，prime 标识符按全名登记，
  裸关键字不计引用；应用调用按表达式位置启发式判定
  （作实参传入不算调用），限定成员名 Map.lookup 的
  lookup、记录标签、签名首名不计、限定段计；
  inspect code 收 .hs。docs/code-graph.md 同步，
  batch341–348/350/355/357/359/360 拒绝守卫改 .clj
  同步新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch362-code-graph-haskell.test.ts
  9 项（定义与导出清单/导入/引用与谁调用谁/限定成员/
  注释字符 prime/多方程去重/记录标签/拒绝/inspect 与
  状态往返），与 batch341–348/350/355/357/359/360
  同跑 126 项中本批 9/9。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8368 pass / 4 skip /
  1 fail（8373 项，852 文件、68942 expect）：基线第
  361 批 8359 pass，本批 +9 新守卫，1 失败为 batch129
  上传时序抖动，单跑 6/6 通过，零断言失败。残余：
  跨语言其余（Clojure 等）与各语言本地文件解析；
  Haskell 的 Cabal/Stack 包映射解析本地文件、data
  构造器/记录字段、instance 方法实现、运算符定义、
  准引用（QuasiQuotes）、限定成员名未做；电子表格
  数组公式/定义名/外部链接/TODAY·NOW（依赖系统
  时钟）、TEXT 条件段无 else 不命中回退显示不猜、
  区域小数点/千分位交换与表外区域码未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假仓库守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

- 第 363 批（2026-12-19，本地 commit，未推）：电子表格
  TEXT 区域分隔符——换残余面（362 批为代码图谱
  Haskell），361 批残余区域小数点/千分位交换未做，
  区域此前只管名字、分隔符按格式串原样。现区域码
  同时定小数点/千分位：德/西/意/葡/荷/土小数逗号、
  千分位点，法小数逗号、千分位窄不换行空格，俄/波/
  瑞小数逗号、千分位不换行空格，中/英/日/韩小数点、
  千分位逗号；格式串里的 . 与 , 仍是规范语法（尾随
  逗号缩放不变），只换输出分隔符，日期段小数秒的点
  同理，分数斜杠/百分号不变；认不出的区域码仍明示
  #VALUE! 不猜。docs/office.md 同步，batch361 分隔符
  旧断言同步新口径。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch363-sheet-text-separators.test.ts
  10 项（德西意/法俄波瑞空格/中英日韩不变/货币并存/
  百分号科学计数缩放/分数问号占位/日期小数秒/负数与
  条件段/无千分位/认不出报错），与 batch361/354/358
  同跑 40/40。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2，首轮被运行时重启打断后整轮重跑）
  8379 pass / 4 skip / 0 fail（8383 项，853 文件、
  68950 expect）：基线第 362 批 8368 pass，本批 +10
  新守卫 + 上批 1 失败转绿，零断言失败。残余：跨
  语言其余（Clojure 等）与各语言本地文件解析；
  电子表格数组公式/定义名/外部链接/TODAY·NOW
  （依赖系统时钟）、TEXT 条件段无 else 不命中回退
  显示不猜、表外区域码未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

- 第 364 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第十五步 Clojure——换残余面（363 批为电子表格
  TEXT 区域分隔符），363 批残余跨语言其余未做，.clj
  此前明示拒绝。现支持 Clojure：定义解析 ns 末段
  （class）/defrecord·deftype（class）/defprotocol·
  definterface（interface，块内缩进签名按 method）/
  defn·defmacro·definline·defmulti·deftest（function）/
  defmethod（method，同名多派发只登记首个）/def·
  defonce（const）；导出认默认公开（defn-、^:private 与
  {:private true} 不算），缩进 def、匿名 fn 不冒充
  定义，定义行字段/参数名不算引用。ns 的
  :require/:use/:import 与独立 require/use/import
  登记（含前缀表、:as 别名、:refer 名、Java 类清单）；
  无 deps.edn/Leiningen classpath 映射不猜本地文件
  （external、resolvedFile 为 null）。; 注释/字符串/
  正则字面量/字符字面量先剥离不误报，裸关键字不计
  引用；裸调用、命名空间限定段、#'name 计引用，限定
  成员名 bar/helper 的 helper、关键字、引号符号不计；
  inspect code 收 .clj。docs/code-graph.md 同步，
  batch341–348/350/355/357/359/360/362 拒绝守卫改
  .ml 同步新口径。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch364-code-graph-clojure.test.ts
  8 项（定义与私有标记/属性表私有/ns 导入边/独立
  require/引用口径/谁调用谁/拒绝/inspect 与状态往返）。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8373 pass / 4 skip / 14 fail（8391 项，854 文件、
  68981 expect）：基线第 363 批 8379 pass，本批 +8
  新守卫；14 失败中 13 项为旧拒绝守卫仍拿 .clj 当
  拒绝样本、已同步改 .ml，相关 15 文件单跑 134/134
  通过；1 项 delegateParallel 时序抖动，单跑复跑
  有全过轮次，零功能断言失败。残余：跨语言其余
  （OCaml 等）与各语言本地文件解析；Clojure 的
  deps.edn/Leiningen classpath 解析本地文件、
  .cljs/.cljc、#_ 丢弃形式、defrecord 方法实现、
  绑定/参数名同名误报、命名空间限定成员名未做；
  电子表格数组公式/定义名/外部链接/TODAY·NOW
  （依赖系统时钟）、TEXT 条件段无 else 不命中回退
  显示不猜、表外区域码未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 8 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

- 第 365 批（2026-12-19，本地 commit，未推）：电子表格
  定义名——换残余面（364 批为代码图谱 Clojure），363/364
  批残余定义名未做，公式里裸名此前全回 #NAME?。现支持
  工作簿级与表级作用域（表级优先，Sheet!Name 与
  '表 名'!Name 限定引用认，名字不分大小写、中文名认）；
  定义可为常量/单格/区域/表达式/另一名字，区域定义保留
  行列尺寸供 INDEX/VLOOKUP/条件聚合对齐，名字循环与
  名↔格循环报 #CYCLE!，不存在报 #NAME?，指向外部工作簿
  报 #REF!；名字不合法（引用形状/TRUE/FALSE/R/C）、同
  作用域重复、表级作用域表不存在明示抛错。
  evaluateWorkbook/pivotWorkbook 以可选参数收定义名，
  evaluateXlsxBuffer/pivotXlsxBuffer 解析 workbook.xml 的
  definedNames（localSheetId 定表级，_xlnm. 内置名跳过、
  hidden 名照常收）；定义里的相对引用按调用表解析（xlsx
  定义通常带表名限定）。docs/office.md 同步。工具数仍 66，
  未动 desktop/。新守卫
  tests/node/test-batch365-sheet-defined-names.test.ts
  10 项（常量/单格/表达式/区域尺寸/表级优先与限定/嵌套/
  循环/不存在与外部链接/不合法重复/表达式当区域/xlsx
  接线/无定义名回归）。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8396 pass / 4 skip / 1 fail（8401
  项，855 文件、69036 expect）：基线第 364 批约 8387
  pass，本批 +10 新守卫；1 失败为 batch119 caps async
  时序抖动，单跑 6/6 通过，零断言失败。残余：跨语言其余
  （OCaml 等）与各语言本地文件解析；电子表格数组公式/
  外部链接/共享公式展开/TODAY·NOW（依赖系统时钟）、
  TEXT 条件段无 else 不命中回退显示不猜、表外区域码、
  定义名相对引用按定义时活动格偏移未做；二十一栏以上与
  跨页栏续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、未
  Do 的 Form 段、空密码自动解密、工具/网关写面 owner
  门、真 Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。

- 第 366 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第十六步 OCaml——换残余面（365 批为电子表格
  定义名），365 批残余跨语言其余未做，.ml 此前明示
  拒绝。现支持 OCaml：定义解析顶格 module（class）/
  module type（interface）/class（class，缩进 method
  按 method、private 不导出）/type（type，含 'a 与
  ('a, 'b) 参数）/exception（type）/let·let rec·and
  （带参数 function、无参数 const，类型标注认）/
  external（function），默认导出（.mli 收窄未知不猜）；
  局部 let、模式/运算符 let、构造器/记录字段、module
  struct 内缩进定义不冒充定义。open/open!/include
  （再导出）/module Alias = Mod.Path 别名登记；无
  dune/opam 库映射不猜本地文件（external、resolvedFile
  为 null）。(* *) 嵌套注释/{id|...|id} 引用字符串/
  字符字面量/[@@...] 属性先剥离不误报，裸关键字不计
  引用；应用调用按表达式位置启发式判定、管道
  |> helper 计调用，限定成员名 Helpers.helper 的
  helper、标签 ~name/?name、多态变体 `Foo、记录键
  不计、限定段计；inspect code 收 .ml。docs/code-graph.md
  同步，batch341–348/350/355/357/359/360/362/364
  拒绝守卫改 .r 同步新口径。工具数仍 66，未动
  desktop/。新守卫
  tests/node/test-batch366-code-graph-ocaml.test.ts
  7 项（定义与默认导出/标注与模式 let/导入边/引用
  口径/谁调用谁/拒绝/inspect 与状态往返）。tsc
  --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8402 pass / 4 skip / 2 fail（8408 项，856 文件、
  69101 expect）：基线第 365 批 8396 pass，本批 +7
  新守卫；2 失败为 delegateParallel 与 batch129
  上传时序抖动，失败 2 文件单跑 27/27 通过，零断言
  失败。残余：跨语言其余（R 等）与各语言本地文件
  解析；OCaml 的 dune/opam 库映射解析本地文件、.mli
  接口文件、module struct 内缩进定义、构造器/记录
  字段、functor 参数、PPX 扩展内引用、限定成员名、
  注释内字符串嵌套近似未做；电子表格数组公式/外部
  链接/共享公式展开/TODAY·NOW（依赖系统时钟）、TEXT
  条件段无 else 不命中回退显示不猜、表外区域码、定义名
  相对引用按定义时活动格偏移未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、未
  Do 的 Form 段、空密码自动解密、工具/网关写面 owner
  门、真 Office/WPS 与真 PDF 语料验证未做（本地假仓库
  守卫 7 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 367 批（2026-12-19，本地 commit，未推）：电子表格
  共享公式展开——换残余面（366 批为代码图谱 OCaml），
  365/366 批残余共享公式展开未做，xlsx 同组公式只在主格
  存原文、从属格只有 <f t="shared" si="N"/>，此前从属格
  无公式、重算静默用缓存值。现 parseXlsxCells 两遍扫描
  登记主格（si → 主格 ref 与原文），从属格按主格→从属格
  行列偏移平移相对引用（绝对 $ 部分不动，整列 A:B/整行
  1:1 只平移相对端，任一端越界整引用变 #REF!），字符串
  字面量/引号表名/结构化引用方括号/错误字面量原样保留，
  函数名（LOG10(）/定义名/科学计数不平移，展开后公式供
  inspect 与重算共用；缺 si/同 si 多个主公式/找不到主公式
  明示抛错，不静默用缓存。sheetCalc 词法加错误字面量
  （#REF!/#N/A/#DIV/0! 等按原码求值，IFERROR/IFNA 可接）。
  docs/office.md 同步。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch367-sheet-shared-formulas.test.ts
  10 项（纵向/横向/绝对混合/区域与整列整行/表名限定与
  不平移项/越界 #REF!/错误字面量/从属先于主格/明示抛错/
  结构化引用/透视接线；首跑守卫抓出整列第二端点解析缺口、
  修后全过）。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8414 pass / 4 skip / 0 fail（8418 项，
  857 文件、69130 expect）：基线第 366 批 8402 pass，
  本批 +10 新守卫、上批 2 失败转绿，零断言失败。残余：
  跨语言其余（R 等）与各语言本地文件解析；电子表格数组
  公式（t="array" 从属格仍用缓存）/外部链接/TODAY·NOW
  （依赖系统时钟）、TEXT 条件段无 else 不命中回退显示不猜、
  表外区域码、定义名相对引用按定义时活动格偏移、整列/
  整行引用求值（平移文本已对、求值仍不支持）未做；二十一
  栏以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/网关
  写面 owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地手工拼 xlsx 守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 368 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第十七步 R——换残余面（367 批为电子表格共享公式
  展开），366/367 批残余「跨语言其余（R 等）」，`.r`
  此前明示拒绝。现支持 R：定义解析顶格赋值（`name <-
  function(...)` 按 function、其余顶格赋值按 const，`=`/
  `<<-` 同认，RHS 为 R6Class/setRefClass/setClass 按
  class）/setClass·setRefClass·R6Class（class）/
  setGeneric（function）/setMethod（method），同名只登记
  首个，导出认非点开头（点开头为包内约定），缩进局部
  赋值、匿名函数、右赋值不冒充定义，赋值目标与函数参数
  名在定义行不算引用。`library`/`require`/
  `requireNamespace`/`loadNamespace` 登记包名，无包库
  路径解析不猜本地文件（external、resolvedFile 为 null，
  包名登记本地名供 `pkg::helper` 包名引用）；`source`
  字面量相对路径按本文件目录解析候选，绝对路径/URL 不
  猜。`#` 注释/字符串/原始字符串 `r"(...)"`/反引号名
  先剥离不误报，裸关键字不计引用；管道 `%>%`/`|>` 目标
  计调用，`pkg::helper` 成员名、`obj$field` 字段、
  `obj@slot` 槽位、命名参数标签、`%op%` 运算符名、for
  循环变量不计、包名计，公式与裸名照计；`inspect code`
  收 `.r`/`.R`。docs/code-graph.md 同步，batch341–348/
  350/355/357/359/360/362/364/366 拒绝守卫改 `.jl` 同步
  新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch368-code-graph-r.test.ts 9 项
  （定义与点开头不导出/= 赋值与 setMethod/导入边/注释
  字符串 library 不算/引用口径/谁调用谁/source 索引内
  解析/拒绝/inspect 与状态往返）。tsc --noEmit 0 错。
  全量（TMPDIR 清空、--parallel=2）8422 pass / 4 skip /
  1 fail（8427 项，858 文件、69173 expect）：基线第
  367 批 8414 pass，本批 +9 新守卫；1 失败为 batch129
  上传时序抖动，单跑 6/6 通过，零断言失败。残余：跨
  语言其余（Julia 等）与各语言本地文件解析；R 的包库
  路径解析本地文件、NAMESPACE 导出清单/roxygen
  @export、S3 方法与普通点名函数区分、box::use 与
  import::from、反引号名、右赋值、参数/局部变量同名
  遮蔽、pkg::helper 成员名未做；电子表格数组公式
  （t="array" 从属格仍用缓存）/外部链接/TODAY·NOW
  （依赖系统时钟）、TEXT 条件段无 else 不命中回退显示
  不猜、表外区域码、定义名相对引用按定义时活动格偏移、
  整列/整行引用求值未做；二十一栏以上与跨页栏续排、
  字形长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫 9
  项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 369 批（2026-12-19，本地 commit，未推）：电子表格
  整列/整行引用求值——换残余面（368 批为代码图谱 R），
  367/368 批残余「整列/整行引用求值（平移文本已对、
  求值仍不支持）」，此前 `SUM(A:A)` 解析不了。现支持
  `A:B`/`$1:$2`/`表名!A:B`/`'表 名'!1:2`（反向端点认）：
  只展开到目标表已用范围（范围外全是空格，聚合/查找/
  条件聚合结果与全展开一致；已用范围格数超区域上限
  100000 仍明示 `#VALUE!`），INDEX/VLOOKUP/HLOOKUP
  序号越过已用范围但未越 Excel 边界（1048576 行/
  16384 列）回空格 0、越界 `#REF!`，COUNTBLANK 整列/
  整行按全尺寸算空格，定义名可指向整列（尺寸保留供
  INDEX/聚合）；混合端 `A1:B`、越界端 `XFE:XFE`/`0:0`/
  `1048577:1048577` 明示 `#REF!`，缺表 `#REF!`，同列
  自引用报 `#CYCLE!`。docs/office.md 同步。工具数仍
  66，未动 desktop/。新守卫
  tests/node/test-batch369-sheet-whole-refs.test.ts
  10 项（整列聚合/整行与反向/跨表与引号表名/条件聚合/
  查找/越已用范围回空格/COUNTBLANK 全尺寸/定义名整列/
  越界与混合端/空表与循环）。tsc --noEmit 0 错。全量
  （TMPDIR 清空、--parallel=2）8433 pass / 4 skip /
  0 fail（8437 项，859 文件、69237 expect）：基线第
  368 批 8422 pass，本批 +10 新守卫 + 上批 1 失败转绿，
  零断言失败。残余：跨语言其余（Julia 等）与各语言
  本地文件解析；R 的包库路径解析本地文件、NAMESPACE
  导出清单/roxygen @export、S3 方法与普通点名函数区分、
  box::use 与 import::from、反引号名、右赋值、参数/
  局部变量同名遮蔽、pkg::helper 成员名未做；电子表格
  数组公式（t="array" 从属格仍用缓存）/外部链接/
  TODAY·NOW（依赖系统时钟）、TEXT 条件段无 else 不命中
  回退显示不猜、表外区域码、定义名相对引用按定义时
  活动格偏移、COUNTIF 空格条件对整列/整行只数已用
  范围内空格（与 Excel 全尺寸口径不同）、
  `Sheet!A:Sheet!B` 双端表名形态未做；二十一栏以上与
  跨页栏续排、字形长尾、假长度定义/两义候选/试解压
  成本、OCR、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、工具/网关
  写面 owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 370 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第十八步 Julia——换残余面（369 批为电子表格
  整列/整行引用求值），368/369 批残余「跨语言其余
  （Julia 等）」，`.jl` 此前明示拒绝。现支持 Julia：定义
  解析 module/baremodule（class）/struct·mutable struct
  （class）/abstract type（interface）/primitive type
  （type）/@enum（enum）/function·macro（function，限定
  `Mod.name` 按 method）/短式 `name(args) = ...`
  （function，限定按 method，含 where 子句）/const 与
  顶层赋值（const，RHS 为 function 或 `->` 按 function），
  只在顶层或 module 内登记（块栈判定、缩进不限），
  struct 字段/@enum 值/函数体内局部赋值与匿名函数不
  冒充定义，同名多方法只登记首个；导出认 export/public
  清单，无清单默认导出，限定扩展不算。`using`/`import`
  登记（多模块、相对模块 `.Helpers`、冒号清单与 `as`
  别名），无 Project.toml/Manifest 包映射不猜本地文件
  （external、resolvedFile 为 null）；`include("path.jl")`
  与 `include(joinpath(@__DIR__, "path.jl"))` 字面量相对
  路径按本文件目录解析候选，绝对路径/URL 不猜。`#`
  注释/`#= =#` 嵌套块注释/字符串/三引号字符串/字符
  字面量先剥离不误报（`A'` 转置不误剥），裸关键字不计
  引用；管道 `|> helper`、广播 `helper.(xs)`、宏
  `@helper` 计调用，符号 `:name`、关键字参数标签、for/
  catch 变量、赋值目标、限定成员名 `Helpers.helper` 的
  helper 不计、限定段计；`inspect code` 收 `.jl`。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368 拒绝守卫改 `.c` 同步新口径。
  工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch370-code-graph-julia.test.ts 9 项
  （module/export 定义/无清单默认导出与 where 短式/
  using·import·include 导入边/多模块与相对模块/引用口径/
  块注释与三引号/谁调用谁与 include 解析/拒绝/inspect
  与状态往返），首跑守卫抓出 function 捕获组取错名与
  泛型声明 `function name end` 漏登记两处真 bug，修后
  目标集 159/159。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8441 pass / 4 skip / 1 fail（8446 项，
  860 文件、69302 expect）：基线第 369 批 8433 pass，
  本批 +9 新守卫；1 失败为 batch129 上传时序抖动，
  单跑 6/6 通过，零断言失败。残余：跨语言其余（C 等）
  与各语言本地文件解析；Julia 的 Project.toml/Manifest
  包映射解析本地文件、运算符定义、@enum 值、字符串插值
  洞内引用、限定成员名、多行 using/export 清单、参数/
  局部变量同名遮蔽未做；电子表格数组公式（t="array"
  从属格仍用缓存）/外部链接/TODAY·NOW（依赖系统时钟）、
  TEXT 条件段无 else 不命中回退显示不猜、表外区域码、
  定义名相对引用按定义时活动格偏移、COUNTIF 空格条件
  对整列/整行只数已用范围内空格、`Sheet!A:Sheet!B`
  双端表名形态未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫 9
  项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。

- 第 371 批（2026-12-19，本地 commit，未推）：电子表格
  统计函数——换残余面（370 批为代码图谱 Julia），统计
  函数此前全回 `#NAME?`。现新增 PRODUCT/SUMSQ/
  SUMPRODUCT/MEDIAN/MODE.SNGL/STDEV.S·STDEV.P/
  VAR.S·VAR.P/DEVSQ/AVEDEV/GEOMEAN/HARMEAN/
  TRIMMEAN/LARGE/SMALL/PERCENTILE.INC·EXC/
  QUARTILE.INC·EXC/RANK.EQ·RANK.AVG/SKEW/KURT
  （旧名 MODE/STDEV/STDEVP/VAR/VARP/PERCENTILE/
  QUARTILE/RANK 同认，`_xlfn.` 前缀剥后认）：样本口径
  分母 n-1、总体 n，方差两遍算避大数相消；MEDIAN
  偶数个取中间两数均值、无数值 `#NUM!`，MODE 并列
  取先出现者、无重复 `#N/A`，GEOMEAN/HARMEAN 有
  非正数 `#NUM!`，TRIMMEAN 剔除总数向下取偶数
  两端各半，PERCENTILE.INC 认端点 0/1、EXC 不认且
  名次越界 `#NUM!`（QUARTILE 同口径，EXC 只认
  1–3），RANK 并列 EQ 取最高名次、AVG 取平均名次，
  排名值不在区域内也按位置排；SUMPRODUCT 各区
  尺寸须一致、不合 `#VALUE!`，区内文本/布尔/空格
  按 0，整列/整行跨表已用范围不同时短边补空格
  对齐。docs/office.md 同步。工具数仍 66，未动
  desktop/。新守卫
  tests/node/test-batch371-sheet-stats.test.ts 10 项
  （PRODUCT/SUMSQ/MEDIAN·MODE/STDEV·VAR 样本总体
  与旧名/DEVSQ·AVEDEV·GEOMEAN·HARMEAN·
  TRIMMEAN/LARGE·SMALL/PERCENTILE·QUARTILE
  INC·EXC/RANK.EQ·AVG/SKEW·KURT/SUMPRODUCT
  口径与尺寸）。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8447 pass / 4 skip / 5 fail
  （8456 项，861 文件、69356 expect）：基线第 370 批
  8441 pass，本批 +10 新守卫；5 失败为 batch125/
  batch129 上传/batch66 memorygate/bot 串行/
  delegateParallel 时序抖动，失败 5 文件单跑
  （--timeout=60000）49/49 通过，零断言失败。残余：
  跨语言其余（C 等）与各语言本地文件解析；Julia 的
  Project.toml/Manifest 包映射解析本地文件、运算符
  定义、@enum 值、字符串插值洞内引用、限定成员名、
  多行 using/export 清单、参数/局部变量同名遮蔽
  未做；电子表格数组公式（t="array" 从属格仍用
  缓存）/外部链接/TODAY·NOW（依赖系统时钟）、TEXT
  条件段无 else 不命中回退显示不猜、表外区域码、
  定义名相对引用按定义时活动格偏移、COUNTIF
  空格条件对整列/整行只数已用范围内空格、
  `Sheet!A:Sheet!B` 双端表名形态、统计 A 变体
  （AVERAGEA/MINA/MAXA/STDEVA 等区内文本布尔
  口径）/MODE.MULT/PERCENTRANK/FREQUENCY/
  CORREL·COVARIANCE/回归与分布函数未做；二十一
  栏以上与跨页栏续排、字形长尾、假长度定义/两义
  候选/试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假表守卫 10 项）；同步
  版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 372 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第十九步 C——换残余面（371 批为电子表格统计
  函数），370/371 批残余「跨语言其余（C 等）」，`.c`/`.h`
  此前明示拒绝。现支持 C：顶层函数定义/原型（function，
  同名只登记首个）/struct·union（class）/enum（enum）/
  typedef（type，struct/enum 别名按 class/enum，含函数
  指针 typedef）/`#define` 宏（对象式 const、函数式
  function）/全局变量（多声明符、数组与函数指针变量，
  按 const）登记，花括号深度区分顶层与函数体/类型体/
  初始化体、多行声明累积解析，结构体字段/枚举值/局部
  变量不冒充定义；函数/变量导出认非 static，类型/宏
  导出认在头文件。`#include <path>` 无 include 路径不猜
  本地文件（external、resolvedFile 为 null），
  `#include "path"` 按本文件目录解析候选，宏 include
  不登记。`//`/`/* */` 注释、字符串/字符字面量先剥离
  不误报，裸关键字不计引用；成员 `w.helper`/`w->helper`、
  指定初始化 `.size`、标签与声明符名不计，类型名/宏名/
  函数指针调用照计；`inspect code` 收 `.c`/`.h`。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368/370 拒绝守卫改 `.cpp` 同步
  新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch372-code-graph-c.test.ts 10 项
  （顶层定义与导出判定/头文件 guard 与前向声明/include
  导入边/多行签名与条件编译块内定义/引用口径/箭头成员/
  注释字符串字符/谁调用谁与 include 解析/拒绝/inspect
  与状态往返），首跑守卫抓出函数指针调用被声明符排除
  误伤一处真 bug，修后跨语言目标集全过。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8461 pass /
  4 skip / 1 fail（8466 项，862 文件、69441 expect）：
  基线第 371 批 8447 pass，本批 +10 新守卫；1 失败为
  batch119 caps async 时序抖动，单跑 6/6 通过，零断言
  失败。残余：跨语言其余（C++ 等）与各语言本地文件
  解析；C 的 include 路径解析本地文件、条件编译求值
  （#ifdef 块内定义照登记）、K&R 函数定义、函数指针
  返回类型、枚举值/结构体字段定义、宏 include、局部
  变量同名遮蔽未做；电子表格数组公式（t="array" 从属
  格仍用缓存）/外部链接/TODAY·NOW（依赖系统时钟）、
  TEXT 条件段无 else 不命中回退显示不猜、表外区域码、
  定义名相对引用按定义时活动格偏移、COUNTIF 空格条件
  对整列/整行只数已用范围内空格、`Sheet!A:Sheet!B`
  双端表名形态、统计 A 变体/MODE.MULT/PERCENTRANK/
  FREQUENCY/CORREL·COVARIANCE/回归与分布函数未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 373 批（2026-12-19，本地 commit，未推）：电子表格
  统计第二步——换残余面（372 批为代码图谱 C），371 批
  残余统计 A 变体/PERCENTRANK/CORREL·COVARIANCE/回归
  未做，此前全回 `#NAME?`。现新增 A 变体 AVERAGEA/
  MINA/MAXA/STDEVA/STDEVPA/VARA/VARPA（区内文本含
  数值文本按 0、TRUE 按 1、FALSE 按 0、空格忽略；直接
  标量数值文本强转、其余文本按 0）、PERCENTRANK.INC·EXC
  （旧名 PERCENTRANK 同 INC，`_xlfn.` 前缀剥后认；两值
  之间线性插值、恰等重复值取首个位置，越界 `#N/A`，
  significance 截断不四舍五入、缺省 3 位、小于 1
  `#NUM!`，INC 单值 `#DIV/0!`）、CORREL/COVARIANCE.S·P
  （旧名 COVAR 同 P）与回归 RSQ/SLOPE/INTERCEPT/STEYX/
  FORECAST.LINEAR（旧名 FORECAST 同认）：成对只保留两边
  都是数值格的对（文本/布尔/空格所在对整对忽略），两区
  尺寸不一致 `#N/A`，整列/整行跨表已用范围不同时短边
  补空格对齐，常数侧/自变量常数 `#DIV/0!`，STEYX 至少
  3 对、残差两遍算。docs/office.md 同步。工具数仍 66，
  未动 desktop/。新守卫
  tests/node/test-batch373-sheet-stats2.test.ts 10 项
  （A 变体平均与极值/A 变体方差/PERCENTRANK.INC 端点
  插值截断/EXC 与重复单值/CORREL·COVARIANCE/成对忽略
  与尺寸/回归经典样本/完全拟合与错误/整列跨表对齐/
  参数个数与未知函数）。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8470 pass / 4 skip / 2 fail
  （8476 项，863 文件、69527 expect）：基线第 372 批
  8461 pass，本批 +10 新守卫；2 失败为 batch129 上传与
  batch66 memorygate 时序抖动，失败 2 文件单跑
  （--timeout=60000）9/9 通过，零断言失败。残余：
  跨语言其余（C++ 等）与各语言本地文件解析；C 的
  include 路径解析本地文件、条件编译求值（#ifdef 块内
  定义照登记）、K&R 函数定义、函数指针返回类型、枚举值/
  结构体字段定义、宏 include、局部变量同名遮蔽未做；
  电子表格数组公式（t="array" 从属格仍用缓存）/外部
  链接/TODAY·NOW（依赖系统时钟）、TEXT 条件段无 else
  不命中回退显示不猜、表外区域码、定义名相对引用按
  定义时活动格偏移、COUNTIF 空格条件对整列/整行只数
  已用范围内空格、`Sheet!A:Sheet!B` 双端表名形态、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎
  明示不做）/分布函数（NORM/T/F/CHISQ 等）/TREND·
  GROWTH·LINEST·LOGEST（数组结果）未做；二十一栏以上
  与跨页栏续排、字形长尾、假长度定义/两义候选/试解压
  成本、OCR、异差 xref、XFA 语义、签名密码学、动作
  语义、未 Do 的 Form 段、空密码自动解密、工具/网关
  写面 owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 374 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第二十步 C++——换残余面（373 批为电子表格统计
  第二步），372/373 批残余「跨语言其余（C++ 等）」，
  `.cpp` 此前明示拒绝。现支持 C++（`.cpp`/`.cc`/`.cxx`/
  `.c++`/`.hpp`/`.hh`/`.hxx`，在 C 口径上扩展）：作用域
  栈区分 namespace/class 成员与函数体，namespace（含
  嵌套 `app::ui`/匿名/inline/别名）/class·struct（继承/
  final）/enum class/using 别名与声明/concept/模板前缀/
  方法与构造析构/类外定义（`Widget::render`）/结构化
  绑定登记，字段/枚举值/局部变量不冒充定义；方法导出认
  public 段（struct 默认 public、class 默认 private），
  匿名 namespace 与 static 不导出、命名空间 const/
  constexpr 内部链接不导出，类型/宏导出认在头文件。
  `#include` 同 C 口径（无编译数据库/include 路径不猜
  本地文件，尖括号 external、引号相对解析）。原始字符串
  与数字分隔符先剥离/识别不误报，裸关键字不计引用；
  成员 `w.render()`/`w->render()` 不计，`this->render()`
  与限定 `ns::helper()`/`Widget::render()` 计引用；
  `inspect code` 收 `.cpp`/`.cc`/`.cxx`/`.hpp`/`.hh`/
  `.hxx`。docs/code-graph.md 同步，batch341–348/350/355/
  357/359/360/362/364/366/368/370/372 拒绝守卫改 `.pl`
  同步新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch374-code-graph-cpp.test.ts 10 项
  （namespace/class/access 导出/头文件模板与 extern C/
  include 导入边/this-> 与限定引用/模板与变量构造/
  原始字符串与数字分隔符/运算符与 friend/谁调用谁/
  拒绝/inspect 与状态往返），跨语言目标集 179/179。
  tsc --noEmit 0 错。全量（TMPDIR 清空、--parallel=2）
  8480 pass / 4 skip / 2 fail（8486 项，864 文件、69596
  expect）：基线第 373 批 8470 pass，本批 +10 新守卫；
  2 失败为 batch83 同步退役与 batch129 上传时序抖动，
  失败 2 文件单跑（--timeout=60000）8/8 通过，零断言
  失败。残余：跨语言其余（Perl 等）与各语言本地文件
  解析；C++ 的编译数据库/include 路径解析本地文件、
  模板实参/特化、运算符重载名、lambda 捕获与参数细节、
  using 声明来源解析、friend 定义、局部变量同名遮蔽
  未做；C 的 include 路径解析/条件编译求值/K&R 定义/
  函数指针返回类型/枚举值·结构体字段/宏 include 未做；
  电子表格数组公式/外部链接/TODAY·NOW（依赖系统时钟）、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名相对
  引用偏移、COUNTIF 空格条件整列口径、
  `Sheet!A:Sheet!B` 双端表名、MODE.MULT/FREQUENCY/
  分布函数/TREND·GROWTH·LINEST·LOGEST 未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- 第 375 批（2026-12-19，本地 commit，未推）：电子表格
  分布函数——换残余面（374 批为代码图谱 C++），373/374 批
  残余分布函数未做，此前全回 `#NAME?`。现新增 NORM.S.DIST·
  INV/NORM.DIST·INV/STANDARDIZE/PHI/GAUSS、T.DIST·RT·2T/
  T.INV·2T、CHISQ.DIST·RT/CHISQ.INV·RT、F.DIST·RT/F.INV·
  RT、EXPON.DIST、LOGNORM.DIST·INV、GAMMA.DIST·INV、
  BETA.DIST·INV（认可选上下界）、WEIBULL.DIST、BINOM.DIST·
  INV、POISSON.DIST、NEGBINOM.DIST，旧名 NORMSDIST/
  NORMSINV/NORMDIST/NORMINV/TDIST/TINV/CHIDIST/CHIINV/
  FDIST/FINV/EXPONDIST/LOGNORMDIST/LOGINV/GAMMADIST/
  GAMMAINV/BETADIST/BETAINV/WEIBULL/BINOMDIST/CRITBINOM/
  POISSON/NEGBINOMDIST 同认（`_xlfn.` 前缀剥后认）。
  自由度与计数参数向零截断（Excel 口径），概率/标准差/
  形状参数等域外 `#NUM!`，端点密度无界（形状参数小于 1
  且 x 在端点）明示 `#NUM!` 不回无穷，BINOM.INV 的 alpha
  恰等 CDF 值时浮点容差不推高 k。数值核心为正则化不完全
  伽马/贝塔（级数与连分式）、正态逆有理逼近加 Halley
  精修、其余逆函数对单调 CDF 二分求解，不引外部库。
  docs/office.md 同步。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch375-sheet-dist.test.ts 10 项（正态/
  NORM/STANDARDIZE/T/卡方/F/指数·对数正态/伽马·贝塔·
  威布尔/二项·泊松·负二项/端点密度与退化参数/参数个数
  与未知函数，期望值与标准分布表对照）。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8492 pass /
  4 skip / 0 fail（8496 项，865 文件、69698 expect）：
  基线第 374 批 8480 pass，本批 +10 新守卫、上批 2 失败
  转绿，零断言失败。残余：跨语言其余（Perl 等）与各语言
  本地文件解析；C++ 的编译数据库/include 路径解析、
  模板实参/特化、运算符重载名、lambda 捕获与参数细节、
  using 声明来源解析、friend 定义、局部同名遮蔽未做；
  C 的 include 路径解析/条件编译求值/K&R 定义/函数指针
  返回类型/枚举值·结构体字段/宏 include 未做；电子表格
  数组公式/外部链接/TODAY·NOW（依赖系统时钟）、TEXT
  条件段无 else 回退不猜、表外区域码、定义名相对引用
  偏移、COUNTIF 空格条件整列口径、`Sheet!A:Sheet!B`
  双端表名、MODE.MULT/FREQUENCY（溢出数组结果只回标量
  引擎明示不做）/HYPGEOM·CONFIDENCE·Z.TEST·T.TEST 等
  其余分布与检验函数/TREND·GROWTH·LINEST·LOGEST
  （数组结果）未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- 第 376 批（2026-12-19，本地 commit，未推）：代码图谱
  跨语言第二十一步 Perl——换残余面（375 批为电子表格
  分布函数），374/375 批残余跨语言其余未做，`.pl` 此前
  明示拒绝。现支持 Perl（`.pl`/`.pm`）：package 末段
  （class）/sub（function，原型/属性、限定名取末段）/
  use constant 单名与哈希块（const）/our 包变量
  （const）/Moose has（method）/类型球别名
  `*alias = \&helper`（function）登记，同名只登记首个，
  导出认非下划线开头（私有约定，@EXPORT 清单收窄未做），
  my/state 词法变量、匿名 sub 不冒充定义。use 登记 qw
  清单名、无清单登记包末段，use parent/base 与
  extends/with 登记父类末段，require 模块同 use、
  require 字面量路径按本文件目录解析候选；无 @INC 映射
  不猜本地文件（模块边 external、resolvedFile 为 null），
  pragma 不登记导入边。POD/heredoc/q 系字面量/正则先
  剥离不误报（s/// 同定界符第二段共用中间定界符），裸
  关键字与内建函数不计引用；`$self->method()`、限定
  调用 `Foo::helper()`、包末段 `Foo::Bar->new()`、
  `&helper` 与裸词调用 `helper $x` 计引用/调用，
  `$obj->method()`/`Foo::Bar->method()` 成员名、哈希键、
  标签、变量同名不计；`inspect code` 收 `.pl`/`.pm`。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368/370/372/374 拒绝守卫改
  `.sh` 同步新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch376-code-graph-perl.test.ts 10 项
  （定义与导出/use 与 parent 导入/引用口径/require/
  q 系与 heredoc 与正则不误报/Moose 与 typeglob/匿名
  sub 与标签/谁调用谁与 require 解析/拒绝/inspect 与
  状态往返）。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8500 pass / 4 skip / 2 fail（8506 项，
  866 文件、69751 expect）：基线第 375 批 8492 pass，
  本批 +10 新守卫；2 失败为 batch129 上传与
  delegateParallel 时序抖动，失败文件单跑转绿
  （delegateParallel 复跑 21/21 三轮），零断言失败。
  残余：跨语言其余（Shell 等）与各语言本地文件解析；
  Perl 的 @INC 映射解析本地文件、@EXPORT 清单收窄、
  多行 qw 清单、Moose/Moo 其余构造、字符串插值洞内
  引用、AUTOLOAD/符号表动态定义、局部变量同名遮蔽
  未做；C++ 编译数据库/include 路径解析、模板实参/
  特化、运算符重载名、lambda 细节、using 来源解析、
  friend 定义、局部同名遮蔽未做；C 的 include 路径
  解析/条件编译求值/K&R 定义/函数指针返回类型/枚举
  值·结构体字段/宏 include 未做；电子表格数组公式/
  外部链接/TODAY·NOW（依赖系统时钟）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、`Sheet!A:Sheet!B` 双端
  表名、MODE.MULT/FREQUENCY（溢出数组结果只回标量
  引擎明示不做）/HYPGEOM·CONFIDENCE·Z.TEST·T.TEST
  等其余分布与检验函数/TREND·GROWTH·LINEST·LOGEST
  （数组结果）未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- 第 377 批（2026-12-20，本地 commit，未推）：电子表格
  其余分布与检验函数——换残余面（376 批为代码图谱
  Perl），375/376 批残余 HYPGEOM·CONFIDENCE·Z.TEST·
  T.TEST 等未做，此前全回 `#NAME?`。现新增 HYPGEOM.DIST
  （旧名 HYPGEOMDIST 只回概率质量；样本成功数低于可行
  下限回 0，累积从众数锚点递推求和、项数超 5000000
  明示 `#NUM!` 不近似）、BINOM.DIST.RANGE（省略上限为
  恰等概率）、CONFIDENCE.NORM·T（旧名 CONFIDENCE 同
  NORM，T 样本大小至少 2）、Z.TEST（旧名 ZTEST；省略
  sigma 用样本标准差，单尾按均值方向）、T.TEST（旧名
  TTEST；type 1 配对、2 等方差合并、3 Welch 不等方差
  且自由度不取整，单尾取双尾之半）、F.TEST（旧名
  FTEST，双尾方差比）、CHISQ.TEST（旧名 CHITEST；两区
  尺寸须一致不合 `#N/A`，自由度按（行-1）（列-1）算、
  至少 2 行 2 列，期望值为 0 回 `#DIV/0!`），与 GAMMA
  （负非整数经反射公式，非正整数 `#NUM!`）/GAMMALN·
  GAMMALN.PRECISE/FISHER/FISHERINV。检验的区域内只认
  数值格（文本/布尔/空格忽略，配对与卡方按成对数值），
  计数参数向零截断，参数域外 `#NUM!`。docs/office.md
  同步，batch375 未知函数旧守卫改 MODE.MULT 同步新口径。
  工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch377-sheet-dist2.test.ts 10 项
  （超几何/二项区间/置信区间/GAMMA·FISHER/Z 检验/
  T 配对/T 等方差与 Welch/F 检验/卡方检验/参数个数
  与未知函数，期望值与 scipy 对照）。tsc --noEmit
  0 错。全量（TMPDIR 清空、--parallel=2）8512 pass /
  4 skip / 0 fail（8516 项，867 文件、69816 expect）：
  基线第 376 批 8500 pass，本批 +10 新守卫、上批
  2 失败转绿，零断言失败。残余：跨语言其余（Shell 等）
  与各语言本地文件解析；Perl 的 @INC 映射解析本地
  文件、@EXPORT 清单收窄、多行 qw 清单、Moose/Moo
  其余构造、字符串插值洞内引用、AUTOLOAD/符号表动态
  定义、局部变量同名遮蔽未做；C++ 编译数据库/include
  路径解析、模板实参/特化、运算符重载名、lambda 细节、
  using 来源解析、friend 定义、局部同名遮蔽未做；C 的
  include 路径解析/条件编译求值/K&R 定义/函数指针返回
  类型/枚举值·结构体字段/宏 include 未做；电子表格
  数组公式/外部链接/TODAY·NOW（依赖系统时钟）、TEXT
  条件段无 else 回退不猜、表外区域码、定义名相对引用
  偏移、COUNTIF 空格条件整列口径、`Sheet!A:Sheet!B`
  双端表名、MODE.MULT/FREQUENCY（溢出数组结果只回标量
  引擎明示不做）/TREND·GROWTH·LINEST·LOGEST（数组
  结果）未做；二十一栏以上与跨页栏续排、字形长尾、
  假长度定义/两义候选/试解压成本、OCR、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假表守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理默认
  关、token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。
- 第 378 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十二步 Shell——换残余面（377 批为电子表格
  分布与检验函数），376/377 批残余跨语言其余未做，
  `.sh` 此前明示拒绝。现支持 Shell（`.sh`/`.bash`）：
  `function name`/`name()`（含连字符名）与 alias 按
  function、顶层赋值（花括号深度 0）与 export/readonly/
  declare·typeset（顶层或 -g）赋值按 const 登记，多名
  赋值逐个登记，同名只登记首个；导出认非下划线开头
  （source 后可见约定，`export -f` 清单收窄未做），
  local 变量、函数内 declare、for/select 循环变量、
  case 模式、环境前缀赋值（FOO=bar cmd）不冒充定义。
  `source path`/`. path` 字面量登记导入边，含 `/` 的
  相对路径按本文件目录解析候选，裸名走 PATH、绝对与
  ~ 路径不猜本地文件（external、resolvedFile 为
  null），`$` 变量/命令替换拼路径非字面量不登记。
  `#` 注释（词首才算，`${#arr[@]}`/`$#`/`a#b` 不是）、
  单/双引号（可跨行）与 heredoc（含 <<- tab 定界）整段
  剥离不误报，双引号与 `$()` 插值洞随字符串剥离、
  反引号内命令照扫，算术 `<<` 移位不误认 heredoc；
  裸词只在命令位置（行首/;|&()/{/$(/反引号/then·do·
  if·while/环境前缀/case 模式后等）算函数调用，
  `$NAME`/`${NAME}`/算术内只算变量引用，裸参数词是
  字面量不计，trap/`export -f`/type 的函数名参数计
  引用不算调用；`inspect code` 收 `.sh`/`.bash`。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368/370/372/374/376 拒绝守卫改
  `.ps1` 同步新口径。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch378-code-graph-shell.test.ts 9 项
  （定义与导出/source 导入边/引用口径/连字符与 case·
  for·数组·算术·进程替换/多行引号与 heredoc/多赋值与
  环境前缀/谁调用谁与 source 解析/拒绝/inspect 与状态
  往返）。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8521 pass / 4 skip / 0 fail（8525 项，
  868 文件、69885 expect）：基线第 377 批 8512 pass，
  本批 +9 新守卫，零断言失败。残余：跨语言其余
  （PowerShell 等）与各语言本地文件解析；Shell 的
  PATH/source 动态路径解析本地文件、`export -f` 清单
  收窄、双引号与 `$()` 插值洞内引用、eval/间接展开
  `${!name}`、局部变量同名遮蔽、花括号深度近似
  （`${var}`/`{a,b}` 扰动顶层判定）未做；Perl 的
  @INC 映射解析本地文件、@EXPORT 清单收窄、多行 qw
  清单、Moose/Moo 其余构造、字符串插值洞内引用、
  AUTOLOAD/符号表动态定义、局部变量同名遮蔽未做；
  C++ 编译数据库/include 路径解析、模板实参/特化、
  运算符重载名、lambda 细节、using 来源解析、friend
  定义、局部同名遮蔽未做；C 的 include 路径解析/条件
  编译求值/K&R 定义/函数指针返回类型/枚举值·结构体
  字段/宏 include 未做；电子表格数组公式/外部链接/
  TODAY·NOW（依赖系统时钟）、TEXT 条件段无 else 回退
  不猜、表外区域码、定义名相对引用偏移、COUNTIF 空格
  条件整列口径、`Sheet!A:Sheet!B` 双端表名、MODE.MULT/
  FREQUENCY（溢出数组结果只回标量引擎明示不做）/
  TREND·GROWTH·LINEST·LOGEST（数组结果）未做；二十一
  栏以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假仓库守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 379 批（2026-12-20，本地 commit，未推）：电子表格
  财务函数——换残余面（378 批为代码图谱 Shell），财务
  函数此前全回 `#NAME?`。现新增年金 PV/FV/PMT/IPMT/
  PPMT/CUMIPMT/CUMPRINC/NPER/RATE、现金流 NPV/IRR/
  MIRR/XNPV/XIRR、利率换算 EFFECT/NOMINAL、折旧
  SLN/SYD/DDB/DB/VDB、FVSCHEDULE、DOLLARDE/DOLLARFR
  （`src/sheetCalc.ts` evalFinance）。口径：nper/per/
  计数类参数向零截断；type 非零按期初付，期初付首期
  IPMT 为 0，CUMIPMT/CUMPRINC 闭式求和（rate/nper 非正
  或期次越界 `#NUM!`，Excel 口径）；现金流区域内只认
  数值格（文本/布尔/空格忽略，直接标量强转），XNPV/
  XIRR 值与日期按位置配对只认数值格（空格值按 0、空格
  日期按序列 0），日期向零截断、早于首个日期 `#NUM!`、
  两区个数不一致 `#VALUE!`；RATE/IRR/XIRR 先自 guess
  （缺省 10%）牛顿迭代（步长小但残差大不认收敛，守卫
  抓出后修），不收敛再在 (-1, ∞) 扫描变号区间二分，
  无根 `#NUM!` 不猜，IRR/XIRR 无正负现金流 `#NUM!`、
  MIRR 无正负值 `#DIV/0!`；DB 折旧率四舍五入到千分位
  （Excel 口径），month 小于 12 可算 life+1 期、等于 12
  时期次超 life `#NUM!`；VDB 默认直线法大于余额递减时
  切换（no_switch 可关），起止期小数按比例折，寿命超
  1000000 期明示 `#NUM!`。docs/office.md 同步。工具数
  仍 66，未动 desktop/。新守卫
  tests/node/test-batch379-sheet-finance.test.ts 10 项
  （年金/利息本金拆分与累计/NPER·RATE 求解/NPV·IRR·
  MIRR/XNPV·XIRR 配对/利率换算与分式美元/折旧/DB·VDB
  切换/参数域/参数个数与债券类未知函数；期望值取 Excel
  文档例并独立复算）。tsc --noEmit 0 错。全量（TMPDIR
  清空、--parallel=2）8531 pass / 4 skip / 0 fail
  （8535 项，869 文件、69946 expect）：基线第 378 批
  8521 pass，本批 +10 新守卫，零断言失败。残余：跨
  语言其余（PowerShell 等）与各语言本地文件解析；Shell
  的 PATH/source 动态路径解析本地文件、`export -f` 清单
  收窄、双引号与 `$()` 插值洞内引用、eval/间接展开
  `${!name}`、局部变量同名遮蔽、花括号深度近似未做；
  Perl 的 @INC 映射、@EXPORT 清单收窄、多行 qw 清单、
  Moose/Moo 其余构造、字符串插值洞内引用、AUTOLOAD/
  符号表动态定义、局部变量同名遮蔽未做；C++ 编译
  数据库/include 路径解析、模板实参/特化、运算符重载
  名、lambda 细节、using 来源解析、friend 定义、局部
  同名遮蔽未做；C 的 include 路径解析/条件编译求值/
  K&R 定义/函数指针返回类型/枚举值·结构体字段/宏
  include 未做；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、COUNTIF 空格条件整列
  口径、`Sheet!A:Sheet!B` 双端表名、MODE.MULT/
  FREQUENCY（溢出数组结果只回标量引擎明示不做）/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、债券类
  PRICE/YIELD/ACCRINT/DISC/INTRATE/RECEIVED/TBILL
  等未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 380 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十三步 PowerShell——换残余面（379 批为电子
  表格财务函数），378/379 批残余跨语言其余未做，
  `.ps1` 此前明示拒绝。现支持 PowerShell
  （`.ps1`/`.psm1`）：顶层 function/filter（function）、
  class（class，方法按 method、hidden 不导出、属性不
  登记）、enum（enum，值不登记）、Set/New-Alias
  （function）、顶层变量与 Set/New-Variable（const，
  脚本块赋值按 function）登记，同名（大小写不敏感）只
  登记首个；Export-ModuleMember 清单在场时函数/alias/
  变量只认清单（* 全认），无清单函数/alias 默认导出、
  变量 .ps1 默认导出/.psm1 默认不导出（global 除外），
  class/enum 认导出，嵌套函数、局部变量、param 参数、
  foreach 变量不冒充定义，花括号上下文栈区分顶层/
  class/enum/函数体（Allman 式 { 下一行衔接）。
  Import-Module/using module/点源相对路径（含
  $PSScriptRoot 前缀、反斜杠归一）按本文件目录解析
  候选，裸模块名、绝对路径与 using namespace 无模块
  路径映射不猜本地文件（external、resolvedFile 为
  null，登记模块末段本地名），#Requires -Modules 登记
  模块名，变量拼路径非字面量不登记。<# #> 块注释、
  here-string（@"..."@/@'...'@）、单引号（'' 转义）与
  双引号（`" 与 "" 转义）整段剥离不误报，插值洞随
  字符串剥离，# 注释词首才算；裸词只在命令位置（行首/
  ;|&{}/$(/赋值 RHS/return 等之后）算函数调用，$Name/
  ${Name}/$script:Name 只算变量引用，裸参数词是字面量
  不计，Get-Command 等名字参数与 Set-Alias 目标计引用
  不算调用，-Parameter 标签/哈希键/$obj.Method() 与
  [Type]::Member 成员名/:label 标签不计，$this.Method()、
  [Type] 字面量、基类名、New-Object 类型名计引用，引用
  大小写不敏感归一到定义名；inspect code 收
  .ps1/.psm1。docs/code-graph.md 同步，batch341–348/
  350/355/357/359/360/362/364/366/368/370/372/374/376/
  378 拒绝守卫改 .groovy 同步新口径。工具数仍 66，未动
  desktop/。新守卫
  tests/node/test-batch380-code-graph-powershell.test.ts
  10 项（定义与导出清单/导入边/引用口径/Allman 与
  filter 与脚本块变量/引号与 here-string 不误报/无清单
  模块变量/Set·New-Variable 与多重赋值/谁调用谁与
  Import-Module 解析/拒绝/inspect 与状态往返；首跑守卫
  抓出函数定义行同行函数体 $变量被参数跳过误伤，修后
  全过）。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8540 pass / 4 skip / 1 fail（8545 项，
  870 文件、70018 expect）：基线第 379 批 8531 pass，
  本批 +10 新守卫，1 失败为 hub-transport T8 时序
  抖动，单跑 11/11 通过，零断言失败。残余：跨语言其余
  （Groovy 等）与各语言本地文件解析；PowerShell 的模块
  路径（PSModulePath）解析本地文件、.psd1 模块清单、
  workflow/configuration（DSC）、字符串插值洞内引用、
  动态调用（& $name/Invoke-Expression）、参数/局部变量
  同名遮蔽、花括号深度近似（@{} 与 ${} 扰动顶层判定）
  未做；Shell 的 PATH/source 动态路径解析本地文件、
  export -f 清单收窄、双引号与 $() 插值洞内引用、
  eval/间接展开 ${!name}、局部变量同名遮蔽、花括号
  深度近似未做；Perl 的 @INC 映射、@EXPORT 清单收窄、
  多行 qw 清单、Moose/Moo 其余构造、字符串插值洞内
  引用、AUTOLOAD/符号表动态定义、局部变量同名遮蔽
  未做；C++ 编译数据库/include 路径解析、模板实参/
  特化、运算符重载名、lambda 细节、using 来源解析、
  friend 定义、局部同名遮蔽未做；C 的 include 路径
  解析/条件编译求值/K&R 定义/函数指针返回类型/枚举
  值·结构体字段/宏 include 未做；电子表格数组公式/
  外部链接/TODAY·NOW（依赖系统时钟）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、Sheet!A:Sheet!B 双端表名、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎明示
  不做）/TREND·GROWTH·LINEST·LOGEST（数组结果）、
  债券类 PRICE/YIELD/ACCRINT/DISC/INTRATE/RECEIVED/
  TBILL 等未做；二十一栏以上与跨页栏续排、字形长尾、
  假长度定义/两义候选/试解压成本、OCR、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- 第 381 批（2026-12-20，本地 commit，未推）：电子表格
  债券类函数——换残余面（380 批为代码图谱 PowerShell），
  379/380 批残余债券类未做，此前全回 `#NAME?`。现新增
  付息日 COUPDAYBS/COUPDAYS/COUPDAYSNC/COUPNCD/
  COUPNUM/COUPPCD、PRICE/YIELD/ACCRINT/ACCRINTM/
  DURATION/MDURATION、折价证券 DISC/INTRATE/
  RECEIVED/PRICEDISC/YIELDDISC/PRICEMAT/YIELDMAT、
  国库券 TBILLEQ/TBILLPRICE/TBILLYIELD。付息日自到期
  日按 12/frequency 个月向前锚定（月末钳制、锚定日
  保留，如 8/31 上一付息日 2/28 或 2/29、再上一期仍回
  8/31；结算恰在付息日时上一付息日即结算日、应计 0）；
  basis 0 美式 30/360、1 实际/实际、2 实际/360、3 实际/
  365、4 欧式 30/360，付息期天数 E 按 basis 取 360/f
  （0/2/4）、365/f（3）或实际期长（1），应计天数 A 与距
  下一付息日 DSC 按 basis 计日；frequency 只认 1/2/4、
  basis 只认 0–4（向零截断），结算日不早于到期日或
  利率/价格/面值域外 `#NUM!`。PRICE 只剩一期付息时按
  Excel 单利折现式，YIELD 对 PRICE 单调二分求逆（可为
  负，负收益率喂回 PRICE 仍 `#NUM!`）；ACCRINT 的
  calc_method 为真（缺省）自发行日计、为假自
  first_interest 计（晚于结算日为负），按
  first_interest 锚定的准付息期分段 A_i/NL_i 求和；
  TBILLEQ 超半年按半年复利加零头单利解等值收益率，
  到期超结算后 365 天 `#NUM!`。docs/office.md 同步，
  batch379 未知函数旧守卫改 ODDFPRICE 同步新口径（随
  src 笔，避免中间提交红）。工具数仍 66，未动
  desktop/。新守卫
  tests/node/test-batch381-sheet-bonds.test.ts 10 项
  （COUP* 付息日与天数/月末锚定与 basis 计日/PRICE·
  YIELD 文档例与往返/单期单利折现/ACCRINT
  calc_method 与 ACCRINTM/DURATION·MDURATION 文档例/
  折价证券/PRICEMAT·YIELDMAT/国库券与超半年等值/
  参数域与不规则期未知函数；期望值取 Excel 文档例并
  独立复算）。tsc --noEmit 0 错。全量（TMPDIR 清空、
  --parallel=2）8549 pass / 4 skip / 2 fail（8555 项，
  871 文件、70075 expect）：基线第 380 批 8540 pass，
  本批 +10 新守卫，2 失败为 hub-transport T8 与
  delegateParallel 时序抖动，失败 2 文件单跑
  （--timeout=60000）32/32 通过，零断言失败。残余：
  跨语言其余（Groovy 等）与各语言本地文件解析；
  PowerShell 的模块路径（PSModulePath）解析本地文件、
  .psd1 模块清单、workflow/configuration（DSC）、字符串
  插值洞内引用、动态调用（& $name/Invoke-Expression）、
  参数/局部变量同名遮蔽、花括号深度近似未做；Shell 的
  PATH/source 动态路径解析本地文件、export -f 清单
  收窄、双引号与 $() 插值洞内引用、eval/间接展开、
  局部变量同名遮蔽、花括号深度近似未做；Perl 的 @INC
  映射、@EXPORT 清单收窄、多行 qw 清单、Moose/Moo
  其余构造、字符串插值洞内引用、AUTOLOAD/符号表动态
  定义、局部变量同名遮蔽未做；C++ 编译数据库/include
  路径解析、模板实参/特化、运算符重载名、lambda 细节、
  using 来源解析、friend 定义、局部同名遮蔽未做；C 的
  include 路径解析/条件编译求值/K&R 定义/函数指针
  返回类型/枚举值·结构体字段/宏 include 未做；
  电子表格数组公式/外部链接/TODAY·NOW（依赖系统
  时钟）、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、COUNTIF 空格条件整列口径、
  Sheet!A:Sheet!B 双端表名、MODE.MULT/FREQUENCY
  （溢出数组结果只回标量引擎明示不做）/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、不规则首/末期
  ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 382 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十四步 Groovy——换残余面（381 批为电子表格
  债券类函数），380/381 批残余「跨语言其余（Groovy
  等）」，`.groovy` 此前明示拒绝。现支持 Groovy
  （`.groovy`/`.gvy`）：class/interface/trait（interface）/
  enum/@interface、def 与类型方法（顶层按 function、
  缩进按 method，构造器须缩进且与已见类名同名）、闭包
  赋值（function/method）、顶层与脚本绑定变量和 final
  字段（const）登记，同名同 kind 只登记首个（重载不
  逐个登记）；默认可见即 public 导出，private/protected
  不算，普通字段/属性、枚举值、局部变量不冒充定义，
  类型须大写类名/基本类型/def（println limit 是命令式
  调用不是声明，首跑守卫抓出后收紧）。import a.b.C
  [as Alias]/import static a.b.C.member/import a.b.*
  登记导入边，无源码根/Grape 依赖映射不猜本地文件
  （external、resolvedFile 为 null），通配不登记本地名，
  package 行不算引用。三引号、GString、slashy 与
  dollar-slashy 字符串整段剥离不误报，插值洞随字符串
  剥离，除法不误剥；点/安全导航/展开成员名、命名参数
  与 map 键、注解名不计，this./super. 与方法指针
  this.&name 计引用，命令式调用 helper arg（语句位置、
  无括号）计调用；inspect code 收 .groovy/.gvy。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368/370/372/374/376/378/380
  拒绝守卫改 .zig 同步新口径（随 src 笔，避免中间提交
  红）。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch382-code-graph-groovy.test.ts
  10 项（定义与默认 public 导出/导入边/引用口径/
  private·protected 与 @interface/三引号与 slashy 不
  误报/命名参数与展开成员与重载/注释字符串 import 不
  算与绑定闭包/谁调用谁与状态往返/拒绝/inspect 收
  .groovy·.gvy）。tsc --noEmit 0 错；跨语言目标集
  218/218。全量（TMPDIR 清空、--parallel=2）8560
  pass / 4 skip / 1 fail（8565 项，872 文件、70144
  expect）：基线第 381 批 8549 pass，本批 +10 新守卫，
  1 失败为 batch129 上传时序抖动，单跑 6/6 通过，零
  断言失败。残余：跨语言其余（Zig 等）与各语言本地
  文件解析；Groovy 的源码根/Grape 依赖解析本地文件、
  GString 与 slashy 插值洞内引用、命令位置 slashy
  字符串、引号方法名、小写类型名、参数/局部变量同名
  遮蔽未做；PowerShell/Shell/Perl/C++/C 既有残余不变；
  电子表格数组公式/外部链接/TODAY·NOW（依赖系统
  时钟）、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、COUNTIF 空格条件整列口径、
  Sheet!A:Sheet!B 双端表名、MODE.MULT/FREQUENCY
  （溢出数组结果只回标量引擎明示不做）/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、不规则首/末期
  ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 383 批（2026-12-20，本地 commit，未推）：电子表格
  数学/三角与工程函数——换残余面（382 批为代码图谱
  Groovy），数学/三角与工程函数此前全回 `#NAME?`。现新增
  PI、SIN/COS/TAN/ASIN/ACOS/ATAN/ATAN2（Excel 参数序
  x 在前、y 在后，两参数同零 `#DIV/0!`）/ACOT/SEC/CSC/
  COT、双曲 SINH/COSH/TANH/ASINH/ACOSH/ATANH/ACOTH/
  SECH/CSCH/COTH、DEGREES/RADIANS、EXP/LN/LOG（底数
  缺省 10、底数为 1 `#DIV/0!`）/LOG10/SQRTPI、SIGN、
  TRUNC、EVEN/ODD（远离零，ODD(0)=1）、CEILING/FLOOR
  旧口径（正数配负基数 `#NUM!`，负数时基数符号定方向）
  与 CEILING.PRECISE/ISO.CEILING/FLOOR.PRECISE（基数
  符号忽略）/CEILING.MATH/FLOOR.MATH（基数缺省 1，
  mode 非零时负数反向）、MROUND（符号须相同、半值远离
  零）、QUOTIENT、GCD/LCM（区域只认数值格、向零截断、
  负数 `#NUM!`）、FACT/FACTDOUBLE、COMBIN/COMBINA/
  PERMUT/PERMUTATIONA、MULTINOMIAL、SERIESSUM、成对
  平方和 SUMX2MY2/SUMX2PY2/SUMXMY2（尺寸不一致
  `#N/A`、只认两边数值格的对）。工程 DELTA/GESTEP、
  ERF/ERF.PRECISE/ERFC/ERFC.PRECISE（经不完全伽马）与
  进制转换 DEC2BIN/DEC2OCT/DEC2HEX/BIN2DEC/OCT2DEC/
  HEX2DEC/BIN2OCT/BIN2HEX/OCT2BIN/OCT2HEX/HEX2BIN/
  HEX2OCT：位宽二进制 10 位/八进制 30 位/十六进制
  40 位，负数以目标位宽补码 10 位数字串表示（places
  忽略），满 10 位且最高位为 1 的输入按补码读作负数，
  places 小于所需位数或数字串不合法 `#NUM!`。docs/
  office.md 同步，batch367 旧守卫（断言 LOG10 不支持）
  同步新口径随 src 笔。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch383-sheet-math.test.ts
  10 项（三角/双曲/对数/CEILING·FLOOR 各口径与
  MROUND/TRUNC·EVEN·ODD/GCD·LCM/阶乘组合/级数与成对
  平方和/进制补码与 places/DELTA·GESTEP·ERF 与参数域
  错误）。tsc --noEmit 0 错；新守卫首跑抓出 COMBINA 经
  logGamma 浮点尾差、改精确乘除后与 batch379/381 同跑
  30/30。全量（TMPDIR 清空、--parallel=2）8570 pass /
  4 skip / 1 fail（8575 项，873 文件、70261 expect）：
  基线第 382 批 8560 pass，本批 +10 新守卫，1 失败为
  batch367 旧守卫 LOG10 口径、同步后单跑 20/20 通过，
  零功能断言失败。残余：跨语言其余（Zig 等）与各语言
  本地文件解析；Groovy/PowerShell/Shell/Perl/C++/C
  既有残余不变；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、RAND/RANDBETWEEN（依赖随机源）、
  复数与贝塞尔函数、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、COUNTIF 空格条件整列
  口径、Sheet!A:Sheet!B 双端表名、MODE.MULT/
  FREQUENCY（溢出数组结果只回标量引擎明示不做）/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、不规则
  首/末期 ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD
  未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假表守卫 10 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批不
  升版、不打 tag）。
- 第 384 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十五步 Zig——换残余面（383 批为电子表格
  数学/三角与工程函数），382/383 批残余「跨语言其余
  （Zig 等）」，`.zig` 此前明示拒绝。现支持 Zig：顶层/
  容器内 fn（顶层 function、容器内 method）、
  const Name = struct/enum/union/opaque/error
  （class/enum/type）、其余 const/var（const）登记，
  同名只登记首个；导出认 pub/export，字段/枚举成员/
  局部变量不冒充定义（花括号上下文栈区分容器与函数
  体/普通块），@import 赋值只登记导入边。@import("...")
  带 .zig 后缀或含 / 的相对路径按本文件目录解析候选，
  裸包名（std/builtin/root 与 build.zig 包名）无包映射
  不猜本地文件（external、resolvedFile 为 null），
  pub const 与 pub usingnamespace 为再导出，@cInclude
  同样 external。// 注释、字符串/字符字面量与 \\ 多行
  字符串整段剥离不误报，@"引号标识符" 保留名字；
  成员 w.render()、枚举字面量 .foo、字段初始化
  .name =、内建 @name、标签 name:/:name、参数名 name:
  不计，self.render() 计引用；inspect code 收 .zig。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368/370/372/374/376/378/380/382
  拒绝守卫改 .nim 同步新口径（随 src 笔，避免中间提交
  红）。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch384-code-graph-zig.test.ts
  9 项（定义与 pub 导出/导入边/引用口径/error·union·
  opaque·extern·export·引号标识符·多行字符串/嵌套
  容器/导入变体/谁调用谁与状态往返/拒绝/inspect 收
  .zig）。tsc --noEmit 0 错；跨语言目标集 227/227
  （首跑守卫期望漏 draw 参数 Widget 一处、修期望后
  全过）。全量（TMPDIR 清空、--parallel=2）8579
  pass / 4 skip / 1 fail（8584 项，874 文件、70344
  expect）：基线第 383 批 8570 pass，本批 +9 新守卫，
  1 失败为 batch129 上传时序抖动，单跑 6/6 通过，零
  断言失败。残余：跨语言其余（Nim 等）与各语言本地
  文件解析；Zig 的 build.zig 包映射解析本地文件、
  comptime 类型工厂内定义细节、字段/枚举成员定义、
  参数/局部变量同名遮蔽、成员调用引用未做；
  Groovy/PowerShell/Shell/Perl/C++/C 既有残余不变；
  电子表格数组公式/外部链接/TODAY·NOW（依赖系统
  时钟）、RAND/RANDBETWEEN（依赖随机源）、复数与
  贝塞尔函数、TEXT 条件段无 else 回退不猜、表外区域
  码、定义名相对引用偏移、COUNTIF 空格条件整列口径、
  Sheet!A:Sheet!B 双端表名、MODE.MULT/FREQUENCY
  （溢出数组结果只回标量引擎明示不做）/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、不规则首/末期
  ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假仓库守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 385 批（2026-12-20，本地 commit，未推）：电子表格
  复数与贝塞尔函数——换残余面（384 批为代码图谱 Zig），
  383/384 批残余「复数与贝塞尔函数」，此前全回
  `#NAME?`。现新增 COMPLEX/IMREAL/IMAGINARY/IMABS/
  IMARGUMENT/IMCONJUGATE/IMSUM/IMSUB/IMPRODUCT/IMDIV/
  IMPOWER/IMSQRT/IMEXP/IMLN/IMLOG10/IMLOG2/IMSIN/
  IMCOS/IMTAN/IMSINH/IMCOSH/IMSEC/IMCSC/IMCOT/IMSECH/
  IMCSCH 与 BESSELI/BESSELJ/BESSELK/BESSELY。复数文本
  认 x+yi / x+yj（纯实数、纯虚数、系数 1 可省、科学计数
  认，后缀大小写不敏感、输出小写），同一调用 i 与 j
  混用明示 `#VALUE!`，输出后缀随参数（纯实数缺省 i），
  格式不合 `#VALUE!`，IMARGUMENT(0) `#DIV/0!`，IMDIV
  除零与 IMLN(0) 等域外 `#NUM!`，分量按 15 位有效数字
  格式化、相对量级 1e-15 以下分量归零，IMPOWER 整数次
  幂走二分乘法避浮点尾差。贝塞尔阶数向零截断、负阶
  `#NUM!`，BESSELJ/BESSELI 负 x 按 (-1)^n 奇偶性，
  BESSELK/BESSELY 的 x 须为正；数值核心 J 用 Miller
  向下递推（大 x Hankel 渐近式），Y 的 Y0/Y1 级数
  （大 x 渐近式）再向上递推，I 对数域级数求和，K 的
  K0/K1 小 x 级数、大 x 积分表示自适应 Simpson 再向上
  递推，极大阶/参数（递推步数超 200 万）明示 `#NUM!`
  不近似。docs/office.md 同步。工具数仍 66，未动
  desktop/。新守卫
  tests/node/test-batch385-sheet-complex-bessel.test.ts
  10 项（COMPLEX 构造与后缀/分量与模与辐角/四则/幂与
  根与指数对数/复三角双曲与倒数/i·j 混用与格式错误/
  BESSELJ·Y/I·K 各阶与大参数/负 x 奇偶性与阶数截断/
  参数域错误，期望值取 Excel 文档例并以 mpmath 独立
  复算）。tsc --noEmit 0 错；新守卫与 batch383/381 同跑
  30/30（首跑一处守卫期望写错、实现与 mpmath 一致，
  修期望后全过）。全量（TMPDIR 清空、--parallel=2）
  8589 pass / 4 skip / 1 fail（8594 项，875 文件、70446
  expect）：基线第 384 批 8579 pass，本批 +10 新守卫，
  1 失败为 bot 串行时序抖动，单跑 13/13 通过，零断言
  失败。残余：跨语言其余（Nim 等）与各语言本地文件
  解析；Zig/Groovy/PowerShell/Shell/Perl/C++/C 既有
  残余不变；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、RAND/RANDBETWEEN（依赖随机源）、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名
  相对引用偏移、COUNTIF 空格条件整列口径、
  Sheet!A:Sheet!B 双端表名、MODE.MULT/FREQUENCY
  （溢出数组结果只回标量引擎明示不做）/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、不规则首/末期
  ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 386 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十六步 Nim——换残余面（385 批为电子表格
  复数与贝塞尔函数），384/385 批残余「跨语言其余
  （Nim 等）」，`.nim` 此前明示拒绝。现支持 Nim：顶层
  proc/func/iterator/template/macro/converter
  （function）、method（method）、type 段与单行 type
  （object 按 class、enum 按 enum、concept 按
  interface、其余按 type）、顶层与 const/var/let 段
  条目（const，多名逐个登记）登记，同名同 kind 只登记
  首个（重载不逐个登记）；导出认名字后 *，字段/枚举
  值/局部变量/嵌套 proc 不冒充定义（缩进与段状态
  区分）。import（含 std/[a, b] 括号展开、as 别名、
  except 名不登记）/from...import（nil 只登记模块
  名）/include/export（再导出）登记导入边，括号清单
  可跨行；./ 与 ../ 相对模块按本文件目录解析候选
  （补 .nim），裸模块与 std/ 等包路径无 Nimble 包
  路径映射不猜本地文件（external、resolvedFile 为
  null）。# 行注释、#[ ]# 嵌套块注释、三引号与
  r"..." 原始字符串整段剥离不误报，反引号标识符
  保留名字；成员/UFCS、命名参数与字段标签、pragma
  内名不计，限定段计，命令式调用 helper arg（语句
  位置、无括号）计调用；inspect code 收 .nim。
  docs/code-graph.md 同步，batch341–348/350/355/357/
  359/360/362/364/366/368/370/372/374/376/378/380/
  382/384 拒绝守卫改 .cr 同步新口径（随 src 笔，避免
  中间提交红）。工具数仍 66，未动 desktop/。新守卫
  tests/node/test-batch386-code-graph-nim.test.ts
  9 项（定义与 * 导出/导入边/引用口径/段条目与各类
  proc/注释与字符串不误报/导入变体/谁调用谁与状态
  往返/拒绝/inspect 收 .nim）。tsc --noEmit 0 错；
  跨语言目标集 236/236。全量（TMPDIR 清空、
  --parallel=2）8597 pass / 4 skip / 2 fail（8603 项，
  876 文件、70514 expect）：基线第 385 批 8589 pass，
  本批 +9 新守卫，2 失败为 bot 串行与 batch129 上传
  时序抖动，失败 2 文件单跑 19/19 通过，零断言失败。
  残余：跨语言其余（Crystal 等）与各语言本地文件
  解析；Nim 的 Nimble 包路径解析本地文件、标识符风格
  不敏感（大小写/下划线等价）口径、when 块内缩进
  定义、运算符 proc、引号模块名、成员/UFCS 调用引用、
  .nims/.nimble 文件未做；Zig/Groovy/PowerShell/
  Shell/Perl/C++/C 既有残余不变；电子表格数组公式/
  外部链接/TODAY·NOW（依赖系统时钟）、RAND/
  RANDBETWEEN（依赖随机源）、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、COUNTIF
  空格条件整列口径、Sheet!A:Sheet!B 双端表名、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎
  明示不做）/TREND·GROWTH·LINEST·LOGEST（数组
  结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 387 批（2026-12-20，本地 commit，未推）：电子表格
  其余标量函数——换残余面（386 批为代码图谱 Nim），
  此前全回 `#NAME?`。现新增选择 IFS/SWITCH/CHOOSE
  （惰性，未选分支不求值；IFS 无真条件、SWITCH 无匹配
  且无缺省回 `#N/A`，SWITCH 匹配文本不分大小写）、
  文本 SUBSTITUTE（可指定实例，旧文本为空回原文）/
  REPLACE/SEARCH（通配 * ? 与 ~ 转义、不分大小写）/
  PROPER/CHAR/CODE（Windows ANSI 口径，128–159 段认
  CP1252 映射）/UNICHAR/UNICODE/CLEAN（去 0–31 控制
  字符）/NUMBERVALUE（小数点/千分位分隔符可指定，尾随
  % 逐个除 100，空文本回 0）/TEXTBEFORE/TEXTAFTER
  （实例数可为负自末尾数，match_mode 1 不分大小写，
  match_end 1 把文本末尾当分隔符，未找到无
  if_not_found 回 `#N/A`，空分隔符按文本边界匹配）/T、
  信息 TYPE（数值 1/文本 2/逻辑 4/错误 16/区域 64，
  空格按数值 1）/ISNONTEXT/ISREF（只看引用形状不求值，
  定义名指向引用亦认）/ISFORMULA/FORMULATEXT（区域取
  左上角，整列/整行与非引用明示 `#VALUE!`，无公式
  FORMULATEXT 回 `#N/A`）/N、位运算 BITAND/BITOR/
  BITXOR/BITLSHIFT/BITRSHIFT（参数须在 0–2^48-1，
  移位量为负反向，结果越界 `#NUM!`）与 BASE/DECIMAL
  （进制 2–36）、日期差 DAYS/DAYS360（method 真为
  欧式、假为美式 30/360，开始晚于结束回负数）。文本按
  Unicode 码点计数。docs/office.md 同步。工具数仍 66，
  未动 desktop/。新守卫
  tests/node/test-batch387-sheet-misc.test.ts
  10 项（IFS 惰性/SWITCH·CHOOSE/SUBSTITUTE·REPLACE/
  SEARCH·PROPER·CLEAN/CHAR·CODE·UNICHAR·UNICODE/
  NUMBERVALUE/TEXTBEFORE·TEXTAFTER/信息函数/位运算与
  BASE·DECIMAL/DAYS·DAYS360）。tsc --noEmit 0 错；
  新守卫与 batch385/383 同跑 30/30。全量（TMPDIR
  清空、--parallel=2）8607 pass / 4 skip / 2 fail
  （8613 项，877 文件、70605 expect）：基线第 386 批
  8597 pass，本批 +10 新守卫，2 失败为 batch119 caps
  async 与 batch129 上传时序抖动，失败 2 文件单跑
  12/12 通过，零断言失败。残余：跨语言其余（Crystal
  等）与各语言本地文件解析；Nim/Zig/Groovy/
  PowerShell/Shell/Perl/C++/C 既有残余不变；电子表格
  数组公式/外部链接/TODAY·NOW（依赖系统时钟）、RAND/
  RANDBETWEEN（依赖随机源）、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、COUNTIF
  空格条件整列口径、Sheet!A:Sheet!B 双端表名、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎
  明示不做）/TREND·GROWTH·LINEST·LOGEST（数组
  结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 388 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十七步 Crystal——换残余面（387 批为电子
  表格其余标量函数），386/387 批残余跨语言其余未做，
  `.cr` 此前明示拒绝。现支持 Crystal（`.cr`）：
  module/class/struct/lib/annotation/record 按 class、
  enum 按 enum、alias 与 lib 内 type/union 按 type、
  def/macro 与 lib 内 fun、getter/property 一类宏、常量
  赋值登记，缩进 def 按 method、顶层按 function，方法名
  ?/!/= 后缀按裸名登记，同名同 kind 只登记首个（重载
  与重开类不逐个登记）；导出认默认公开，private/
  protected 修饰不算，枚举成员（带值亦然）/字段/局部
  变量/@实例变量/@@类变量不冒充定义。`require "..."`
  登记导入边：`./` 与 `../` 相对路径按本文件目录解析
  候选（补 `.cr`，glob 的 `*` 未展开、resolvedFile 为
  null），裸路径（标准库/shard）无 shard 映射不猜本地
  文件（external、resolvedFile 为 null），require 不
  引入本地绑定、names 为空，插值路径非字面量不登记。
  `#` 注释、heredoc、%w/%i/%q/%Q/%r 与 `%(...)`
  百分字面量、正则字面量、符号 `:name` 整段剥离不
  误报，插值洞随字符串整段剥离，除法不误剥；成员
  `w.render()`/`Widget.build()` 成员名、命名参数与哈希
  标签 `name:`、注解 `@[Name]` 名、变量不计，
  `self.render()` 与限定末段计，命令式调用
  `helper arg`（语句位置、无括号）计调用；`inspect
  code` 收 `.cr`，旧拒绝守卫改 `.d` 同步新口径。
  docs/code-graph.md 同步。工具数仍 66，未动 desktop/。
  新守卫 tests/node/test-batch388-code-graph-crystal.test.ts
  9 项（定义与 private 导出判定/导入边/引用口径/变体/
  剥离不误报/导入变体/谁调用谁与状态往返/拒绝/inspect
  收 .cr）。tsc --noEmit 0 错；跨语言目标集 245/245
  （首跑守卫抓出 `Color::Red` 命名空间段口径，样本改
  带类型标注写法后全过）。全量（TMPDIR 清空、
  --parallel=2）8618 pass / 4 skip / 0 fail（8622 项，
  878 文件、70687 expect）：基线第 387 批 8607 pass，
  本批 +9 新守卫 + 上批 2 失败转绿，零断言失败。
  残余：跨语言其余（D 等）与各语言本地文件解析；
  Crystal 的 shard 映射解析本地文件、require glob
  展开、可见性段追踪、运算符 def、字符串插值洞内
  引用、成员调用引用（`w.render()` 成员名不计）、
  Nim/Zig/Groovy/PowerShell/Shell/Perl/C++/C 既有残余
  不变；电子表格数组公式/外部链接/TODAY·NOW（依赖
  系统时钟）、RAND/RANDBETWEEN（依赖随机源）、TEXT
  条件段无 else 回退不猜、表外区域码、定义名相对引用
  偏移、COUNTIF 空格条件整列口径、Sheet!A:Sheet!B
  双端表名、MODE.MULT/FREQUENCY（溢出数组结果只回
  标量引擎明示不做）/TREND·GROWTH·LINEST·LOGEST
  （数组结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 9 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 389 批（2026-12-20，本地 commit，未推）：电子表格
  三维引用与双端表名——换残余面（388 批为代码图谱
  Crystal），386–388 批残余「Sheet!A:Sheet!B 双端表名」
  未做，三维形态此前解析不了。现支持
  `Sheet1:Sheet3!A1:B2`、单格 `Sheet1:Sheet3!A1`、
  引号跨度 `'表 1:表 3'!A1`、双端表名
  `Sheet1!A1:Sheet3!B2`（含引号双端），按工作簿表序
  展开两端表之间全部表（端点顺序反了照认，同表两端
  退化普通区域），含整列/整行形态（已用范围取各表
  最大者）；聚合类函数跨表扁平收集，COUNTBLANK 整列/
  整行按表数乘全尺寸，定义名可指向三维区域，共享
  公式平移的表名前缀此前已认此形态。需要行列尺寸的
  函数（INDEX/VLOOKUP/条件聚合/SUMPRODUCT/成对
  统计等）与 ISFORMULA/FORMULATEXT 对三维引用明示
  `#VALUE!` 不猜（Excel 里 INDEX 的 area_num 选表
  未做）；端点表不存在 `#REF!`；跨表循环引用照常
  检出带链。docs/office.md 同步（与 tests 同笔）。
  工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/test-batch389-sheet-3d-ref.test.ts
  10 项（区域/单格聚合、端点反序、引号跨度与双端
  表名、整列/整行、COUNTBLANK 全尺寸、定义名、
  尺寸函数明示、端点缺表、跨表循环、TYPE/ISREF/
  ISFORMULA 口径）。tsc --noEmit 0 错；新守卫与
  batch369/367/145/387 同跑 47/47。全量（TMPDIR
  清空、--parallel=2）8626 pass / 4 skip / 2 fail
  （8632 项，879 文件、70742 expect）：基线第 388 批
  8618 pass，本批 +10 新守卫；2 失败为 delegateParallel
  与 sessions fanout 时序抖动，失败文件单跑转绿
  （delegateParallel 复跑 21/21 三轮），零断言失败。
  残余：跨语言其余（D 等）与各语言本地文件解析；
  Crystal/Nim/Zig/Groovy/PowerShell/Shell/Perl/C++/C
  既有残余不变；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、RAND/RANDBETWEEN（依赖随机源）、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名
  相对引用偏移、COUNTIF 空格条件整列口径、INDEX
  area_num 三维选表、MODE.MULT/FREQUENCY（溢出数组
  结果只回标量引擎明示不做）/TREND·GROWTH·LINEST·
  LOGEST（数组结果）、不规则首/末期 ODDFPRICE/
  ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假表守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 390 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十八步 D——换残余面（389 批为电子表格
  三维引用），388/389 批残余「跨语言其余（D 等）」
  未做，`.d` 此前明示拒绝。现支持 D（`.d`）：module
  末段（class）、class/struct/union/template（class）、
  interface（interface）、enum（enum）、alias（type）、
  函数/方法/构造器（构造器按所属类型名登记）、模块级
  变量与 static/const/immutable/enum 清单常量（const）
  登记，同名同 kind 只登记首个（重载不逐个登记）；
  导出认默认 public/export，private/protected/package
  （含可见性段标签与保护块，含 Allman 形态）不算，
  枚举成员/普通字段/局部变量/嵌套函数不冒充定义
  （花括号上下文栈区分类型/枚举/函数体，version/
  static if 块内定义照登记、条件不求值）。`import`
  登记导入边（多模块、选择性只登记导入名、改名登记
  别名、public 为再导出、static 登记模块末段，可
  跨行），无 dub 包映射不猜本地文件（external、
  resolvedFile 为 null）。`//` 与 `/* */` 注释、
  `/+ +/` 嵌套注释、普通/所见即所得（`` `...` `` 与
  `r"..."`）/十六进制 `x"..."`/词元 `q{...}`/定界
  `q"..."` 字符串整段剥离不误报；成员 `w.render()`
  （含 UFCS）成员名、注解 `@Name` 名、标签与 goto
  标签、参数声明名不计，`this.`/`super.` 调用与限定
  段计，模板实例化 `assist!int(...)` 计调用；
  `inspect code` 收 `.d`，旧拒绝守卫改 `.v` 同步新
  口径（docs+tests 同笔，旧守卫同步随 src 笔）。
  docs/code-graph.md 同步。工具数仍 66，未动
  desktop/，文案无 angel。新守卫
  tests/node/test-batch390-code-graph-d.test.ts 10 项
  （定义与 private 导出判定/导入边/引用口径/变体/
  剥离不误报/导入变体/重载与局部/谁调用谁与状态
  往返/拒绝/inspect 收 .d）。tsc --noEmit 0 错；
  跨语言目标集 255/255（首跑守卫抓出保护块 Allman
  形态漏 access、探针抓出 Allman 花括号行覆盖
  pending 类型上下文与 auto 返回函数漏登记，修后
  全过）。全量（TMPDIR 清空、--parallel=2，首轮被
  服务重启打断后整轮重跑）8638 pass / 4 skip /
  0 fail（8642 项，880 文件、70823 expect）：基线
  第 389 批 8626 pass，本批 +10 新守卫 + 上批
  2 失败转绿，零断言失败。残余：跨语言其余（V 等）
  与各语言本地文件解析；D 的 dub 包映射解析本地
  文件、mixin 模板实例化细节、字符串 mixin、条件
  编译求值、成员/UFCS 调用引用（`w.render()` 成员
  名不计）、Crystal/Nim/Zig/Groovy/PowerShell/
  Shell/Perl/C++/C 既有残余不变；电子表格数组
  公式/外部链接/TODAY·NOW（依赖系统时钟）、RAND/
  RANDBETWEEN（依赖随机源）、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、INDEX area_num 三维
  选表、MODE.MULT/FREQUENCY（溢出数组结果只回
  标量引擎明示不做）/TREND·GROWTH·LINEST·LOGEST
  （数组结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。
- 第 391 批（2026-12-20，本地 commit，未推）：电子表格
  INDEX area_num 与联合引用——换残余面（390 批为代码
  图谱 D），389/390 批残余「INDEX area_num 三维选表」
  未做，INDEX 第四参此前只认 1、联合引用解析不了。现
  支持 `(A1:B2,D1:E2)` 括号内逗号分隔多区（嵌套联合
  扁平），INDEX 按区序选区、三维引用按表序选表（端点
  反序按工作簿表序，缺省第一区，area_num 向零截断、
  越界 #REF!，只求值选中区未选中区不触发），定义名
  指向联合/三维同样认；聚合类函数对联合扁平收集
  （重叠区重复计），COUNTBLANK 逐区按全尺寸求和
  （整列/整行），TYPE 回 64、ISREF 逐区判，ISFORMULA
  对联合明示 #VALUE!；需要行列尺寸的其余函数
  （COUNTIF/VLOOKUP/SUMPRODUCT/MATCH/成对统计/
  CHISQ.TEST 等）对联合明示 #VALUE! 不猜，联合区非
  引用明示 #VALUE!。docs/office.md 同步（与 tests
  同笔，batch389 旧守卫 INDEX 三维口径同步随 src 笔）。
  工具数仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch391-sheet-index-area.test.ts
  10 项（联合聚合与重叠、INDEX 联合选区、INDEX 三维
  选表、area_num 越界与截断、定义名联合/三维、整列
  联合与 COUNTBLANK、非引用区、尺寸函数明示、
  TYPE/ISREF/ISFORMULA、未选中区不求值与嵌套联合）。
  tsc --noEmit 0 错；新守卫与 batch389/352/365/369
  同跑 40/40。全量（TMPDIR 清空、--parallel=2）
  8646 pass / 4 skip / 2 fail（8652 项，881 文件、
  70881 expect）：基线第 390 批 8638 pass，本批 +10
  新守卫；2 失败为 hub-transport T8 与 sessions
  fanout 时序抖动，失败 2 文件单跑（--timeout=60000）
  30/30 通过，零断言失败。残余：跨语言其余（V 等）
  与各语言本地文件解析；D/Crystal/Nim/Zig/Groovy/
  PowerShell/Shell/Perl/C++/C 既有残余不变；电子
  表格数组公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、交集运算符（空格）与
  隐式交集、MODE.MULT/FREQUENCY（溢出数组结果只回
  标量引擎明示不做）/TREND·GROWTH·LINEST·LOGEST
  （数组结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。
- 第 392 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第二十九步 V——换残余面（391 批为电子表格
  INDEX area_num 与联合引用），390/391 批残余「跨语言
  其余（V 等）」未做，`.v` 此前明示拒绝。现支持 V
  （`.v`）：module（class）、struct/union（class）、
  interface（interface）、enum（enum）、type 别名/和
  类型（type）、fn/接收者方法、const（含 const 块）
  与 __global（const）登记，同名同 kind 只登记首个；
  导出认 pub，结构体字段/接口方法签名/枚举成员/局部
  变量不冒充定义（花括号上下文栈区分类型/枚举/函数
  体，$if/comptime 块内定义照登记、条件不求值）。
  `import` 登记导入边（别名登记别名、选择性
  `import mod { sym }` 只登记导入名、普通登记模块
  末段，选择清单可跨行），无 v.mod/模块目录映射不猜
  本地文件（external、resolvedFile 为 null）。`//` 与
  `/* */`（可嵌套）注释、普通/原始 `r'...'` 字符串
  与 rune 整段剥离不误报，插值洞随字符串整段剥离；
  成员 `w.render()` 成员名、结构体初始化字段标签
  `name:`、属性 `@[Name]` 名、参数声明名不计，限定
  段 `mod.helper()` 的 mod 与泛型调用 `assist[int]()`
  计引用；`inspect code` 收 `.v`，旧拒绝守卫改
  `.odin` 同步新口径（docs+tests 同笔，旧守卫同步随
  src 笔）。docs/code-graph.md 同步。工具数仍 66，未动
  desktop/，文案无 angel。新守卫
  tests/node/test-batch392-code-graph-v.test.ts 10 项
  （定义与 pub 导出判定/导入边/引用口径/变体/剥离
  不误报/导入变体/同名首个/谁调用谁与状态往返/
  拒绝/inspect 收 .v）。tsc --noEmit 0 错；跨语言
  目标集 271/271（首跑守卫原始字符串期望写错一处，
  修期望后全过）。全量（TMPDIR 清空、--parallel=2）
  8658 pass / 4 skip / 0 fail（8662 项，882 文件、
  70942 expect）：基线第 391 批 8646 pass，本批 +10
  新守卫 + 上批 2 失败转绿，零断言失败。残余：跨语言
  其余（Odin 等）与各语言本地文件解析；V 的 v.mod/
  模块目录映射解析本地文件、运算符重载、comptime
  块内定义细节、条件编译求值、C 互操作 `fn C.name`
  声明、成员调用引用（`w.render()` 成员名不计）、
  D/Crystal/Nim/Zig/Groovy/PowerShell/Shell/Perl/
  C++/C 既有残余不变；电子表格数组公式/外部链接/
  TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN
  （依赖随机源）、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、COUNTIF 空格条件整列
  口径、交集运算符（空格）与隐式交集、MODE.MULT/
  FREQUENCY（溢出数组结果只回标量引擎明示不做）/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、不规则
  首/末期 ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD
  未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 393 批（2026-12-20，本地 commit，未推）：电子表格
  交集运算符（空格）——换残余面（392 批为代码图谱 V），
  391/392 批残余「交集运算符与隐式交集」未做，引用之间
  的空格此前只是普通空白。现支持 `SUM(A1:C3 B2:D4)` 取
  重叠区：词法保留空白标记、解析层引用运算符结合最紧，
  整列/整行（`A:C 2:2`）、三维表集（表集取交）、联合
  分配（空区丢弃）、定义名（指向交集同样认）都认，空
  交集 #NULL!、两端非引用（常量定义名等）明示 #VALUE!；
  单区交集保留行列尺寸供 INDEX/VLOOKUP/COUNTIF/
  SUMPRODUCT/成对统计对齐，多区交集 INDEX 按 area_num
  选区、其余尺寸函数明示不猜，COUNTBLANK 按重叠区全
  尺寸算（整列 1048576 行），TYPE 回 64、ISREF 逐端判、
  ISFORMULA/FORMULATEXT 取交集左上角（多区/整列整行
  非单格明示）；运算符/逗号两侧普通空白不误认交集。
  顺修未引号表名整行 `一月!2:2` 词法不认的既有缺口。
  docs/office.md 同步（与 tests 同笔）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch393-sheet-intersect.test.ts
  10 项（区域重叠/空交集/整列整行与 COUNTBLANK/单区
  尺寸函数/联合分配/三维表集/定义名/链式括号/普通
  空白不误认/TYPE·ISREF·ISFORMULA）。tsc --noEmit
  0 错；新守卫与 batch391/389/369 同跑 40/40。全量
  （TMPDIR 清空、--parallel=2）8668 pass / 4 skip /
  0 fail（8672 项，883 文件、71005 expect）：基线
  第 392 批 8658 pass，本批 +10 新守卫，零断言失败。
  残余：跨语言其余（Odin 等）与各语言本地文件解析；
  V/D/Crystal/Nim/Zig/Groovy/PowerShell/Shell/Perl/
  C++/C 既有残余不变；电子表格数组公式/外部链接/
  TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN
  （依赖随机源）、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、COUNTIF 空格条件整列
  口径、隐式交集（@ 运算符，依赖公式所在格）、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎
  明示不做）/TREND·GROWTH·LINEST·LOGEST（数组
  结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。
- 第 394 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十步 Odin——换残余面（393 批为电子表格
  交集运算符），393 批残余「跨语言其余（Odin 等）」
  未做，`.odin` 此前明示拒绝。现支持 package
  （class）、`Name :: struct/union/bit_set/bit_field`
  （class）、enum（enum）、distinct/别名/proc 类型
  （type）、proc 字面量与 proc 组（function）、其余
  `::` 常量与顶层变量（const）定义，同名同 kind 只
  登记首个；导出认默认包可见，`@(private)` 不算，
  结构体字段/枚举成员/局部变量不冒充定义（花括号
  上下文栈区分类型/枚举/函数体，`when`/`foreign`
  块内定义照登记、条件不求值，foreign 块内 proc
  声明 `---` 照登记）。`import "core:fmt"` 登记导入
  边（别名登记别名、普通登记路径末段、相对路径按
  本文件目录解析候选、`foreign import` 同登记），
  集合路径无集合映射不猜本地文件（external、
  resolvedFile 为 null）。`//` 与 `/* */`（可嵌套）
  注释、普通/原始字符串与 rune 整段剥离不误报；
  成员 `w.count`、复合字面量字段标签
  `name = value`、属性 `@(name)` 名、参数声明名
  不计，限定段 `fmt.println` 的 fmt 计引用；
  `inspect code` 收 `.odin`，旧拒绝守卫改 `.hx`
  同步新口径。docs/code-graph.md 同步（与 tests
  同笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch394-code-graph-odin.test.ts
  10 项（定义与 private 导出/导入边/引用口径/
  变体/剥离不误报/导入变体/同名首个/谁调用谁与
  状态往返/拒绝/inspect 收 .odin）。tsc --noEmit
  0 错；跨语言目标集 275/275。全量（TMPDIR 清空、
  --parallel=2）8678 pass / 4 skip / 0 fail
  （8682 项，884 文件、71064 expect）：基线
  第 393 批 8668 pass，本批 +10 新守卫，零断言
  失败。残余：跨语言其余（Haxe 等）与各语言本地
  文件解析；Odin 的集合路径映射解析本地文件、
  using 嵌入字段细节、条件编译求值、成员调用引用
  未做；V/D/Crystal/Nim/Zig/Groovy/PowerShell/
  Shell/Perl/C++/C 既有残余不变；电子表格数组
  公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、隐式交集（@ 运算符，
  依赖公式所在格）、MODE.MULT/FREQUENCY（溢出
  数组结果只回标量引擎明示不做）/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、不规则
  首/末期 ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD
  未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 395 批（2026-12-20，本地 commit，未推）：电子表格
  隐式交集 @ 运算符——换残余面（394 批为代码图谱
  Odin），391/393 批残余「隐式交集（@ 运算符，依赖
  公式所在格）」未做，此前 @ 是不支持字符。现支持
  @A1:A10 按公式所在行取格、@A1:J1 按公式所在列取格、
  二维区域按行列交点取格，公式行/列落在区域外
  #VALUE!（同 Excel）；整列/整行、跨表、定义名（指向
  区域或指向 @，定义里的 @ 按调用格行列）、联合/交集
  都认，多区同时命中明示 #VALUE! 不猜，@ 标量/标量
  函数结果原样透传，@@ 叠写认，百分号作用在交集
  结果上；公式所在格取 visiting 栈顶，被引用公式格
  里的 @ 用它自己的行列，自引用照常 #CYCLE!；TYPE
  回交点值类型、ISREF/ISFORMULA/FORMULATEXT 按交点
  格判，COUNTBLANK/INDEX/COUNTIF 等按单格收。
  docs/office.md 同步（与 tests 同笔）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch395-sheet-implicit-intersect.test.ts
  10 项（单列/单行/二维交点、行列外 #VALUE!、整列
  整行与跨表、定义名、联合/交集多区、标量透传与
  @@、运算组合、被引用格行列与自引用、TYPE/ISREF/
  ISFORMULA 口径、空格与文本交点）。tsc --noEmit
  0 错；新守卫与 batch393/391 同跑 30/30。全量
  （TMPDIR 清空、--parallel=2）8686 pass / 4 skip /
  2 fail（8692 项，885 文件、71129 expect）：基线
  第 394 批 8678 pass，本批 +10 新守卫，2 失败为
  batch129 上传与 sessions fanout 时序抖动，失败
  2 文件单跑（--timeout=60000）25/25 通过，零断言
  失败。残余：跨语言其余（Haxe 等）与各语言本地
  文件解析；Odin/V/D/Crystal/Nim/Zig/Groovy/
  PowerShell/Shell/Perl/C++/C 既有残余不变；电子
  表格数组公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、结构化引用 Table[@...]、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎
  明示不做）/TREND·GROWTH·LINEST·LOGEST（数组
  结果）、不规则首/末期 ODDFPRICE/ODDLPRICE/
  ODDFYIELD/ODDLYIELD 未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。
- 第 396 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十一步 Haxe——换残余面（395 批为电子
  表格隐式交集），394/395 批残余「跨语言其余
  （Haxe 等）」未做，`.hx` 此前明示拒绝。现支持
  class/interface/enum/enum abstract/abstract（按
  class）/typedef（type）类型与类型内 function
  （method）、static var/final（const）定义，同名
  同 kind 只登记首个（重载不逐个登记）；类型导出
  认非 private（默认公开），成员导出认 public
  （Haxe 成员默认 private），字段/枚举构造器/
  局部变量/参数不冒充定义（花括号上下文栈区分
  类型/枚举/函数体，#if 块内定义照登记、条件不
  求值，同行类体成员照登记）。`import a.b.C
  [as/in Alias]`/`import a.b.*`/`using a.b.C`
  登记导入边（通配不登记本地名），无 classpath/
  haxelib 包映射不猜本地文件（external、
  resolvedFile 为 null）。`//` 与 `/* */` 注释、
  单/双引号字符串（插值洞随字符串剥离）与
  `~/.../flags` 正则字面量整段剥离不误报；成员
  `w.render()`、对象字面量字段标签、元数据
  `@:name` 名、参数声明名不计，`this.`/`super.`
  调用、限定段与包限定类型末段计引用；
  `inspect code` 收 `.hx`，旧拒绝守卫改 `.gleam`
  同步新口径。docs/code-graph.md 同步（与 tests
  同笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch396-code-graph-haxe.test.ts
  10 项（定义与 public/private 导出/导入边/引用
  口径/变体/注释·插值·正则不误报/导入变体/同名
  首个/谁调用谁与状态往返/拒绝/inspect 收 .hx）。
  tsc --noEmit 0 错；跨语言目标集 285/285。全量
  （TMPDIR 清空、--parallel=2）8696 pass / 4 skip /
  2 fail（8702 项，886 文件、71191 expect）：基线
  第 395 批 8686 pass，本批 +10 新守卫，2 失败为
  batch129 上传与 bot 串行时序抖动，失败 2 文件
  单跑（--timeout=60000）19/19 通过，零断言失败。
  残余：跨语言其余（Gleam 等）与各语言本地文件
  解析；Haxe 的 classpath/haxelib 包映射解析本地
  文件、宏与 `$type`/`$v` 重化细节、条件编译求值、
  属性访问器 get/set 细节、成员调用引用未做；
  Odin/V/D/Crystal/Nim/Zig/Groovy/PowerShell/
  Shell/Perl/C++/C 既有残余不变；电子表格数组
  公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  COUNTIF 空格条件整列口径、结构化引用
  Table[@...]、MODE.MULT/FREQUENCY（溢出数组结果
  只回标量引擎明示不做）/TREND·GROWTH·LINEST·
  LOGEST（数组结果）、不规则首/末期 ODDFPRICE/
  ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义
  候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 397 批（2026-12-20，本地 commit，未推）：电子表格
  条件聚合整列/整行全尺寸口径——换残余面（396 批为代码
  图谱 Haxe），369 批起残余「COUNTIF 空格条件整列口径」
  未做，认空格的条件此前只数已用范围内的空格。现
  COUNTIF/COUNTIFS 对认空格的条件（"="、"" 与 "<>x"
  一类不等条件）按概念全尺寸计数（整列 1048576 行、
  整行 16384 列，同 COUNTBLANK 口径，展开区外面积解析
  式补齐不逐格展开）；跨表整列/整行已用范围不同时短边
  补空格对齐（概念尺寸一致即认），SUMIF/AVERAGEIF 求
  和区在条件区已用范围之外的值（条件格为空格且命中）
  照常计入，SUMIFS/AVERAGEIFS/MINIFS/MAXIFS 同样跨
  表对齐；概念尺寸不一致（整列对显式区域、整列对整
  行）仍明示 #VALUE!，定义名/交集整列同样认。
  docs/office.md 同步（与 tests 同笔）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch397-sheet-conditional-whole.test.ts
  10 项（整列/整行空格条件全尺寸、COUNTIFS 跨表对齐、
  SUMIF/AVERAGEIF 范围外求和值、IFS 跨表对齐、整行
  跨表、定义名与交集、非空格条件不受影响、空表、尺寸
  不一致明示）。tsc --noEmit 0 错；新守卫与
  batch351/369 同跑 30/30。全量（TMPDIR 清空、
  --parallel=2）8707 pass / 4 skip / 1 fail（8712 项，
  887 文件、71241 expect）：基线第 396 批 8696 pass，
  本批 +10 新守卫、上批 1 失败转绿，1 失败为 batch129
  上传时序抖动，单跑（--timeout=60000）6/6 通过，零断
  言失败。残余：跨语言其余（Gleam 等）与各语言本地
  文件解析；Haxe/Odin/V/D/Crystal/Nim/Zig/Groovy/
  PowerShell/Shell/Perl/C++/C 既有残余不变；电子表格
  数组公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、结
  构化引用 Table[@...]、MODE.MULT/FREQUENCY（溢出
  数组结果只回标量引擎明示不做）/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、不规则首/末期
  ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自
  动解密、工具/网关写面 owner 门、真 Office/WPS 与
  真 PDF 语料验证未做（本地假表守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理默
  认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 398 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十二步 Gleam——换残余面（397 批为电子
  表格条件聚合整列全尺寸），396/397 批残余「跨语言
  其余（Gleam 等）」未做，`.gleam` 此前明示拒绝。现
  支持顶层 `pub`/`opaque type`（自定义类型按 class、
  别名按 type）、`fn`（function）、`const`（const）
  定义，同名同 kind 只登记首个；导出认 `pub`，构造
  器/字段标签/局部变量/参数不冒充定义（花括号上下
  文栈区分类型/函数体/普通块，`@external` 无函数体
  声明照登记、后续声明不受影响）。`import
  gleam/list [as alias]`/`import
  gleam/option.{type Option, Some as Just}` 登记导入
  边（未限定清单可跨行，模块末段与未限定名都登记
  本地名），无 gleam.toml 包/模块目录映射不猜本地
  文件（external、resolvedFile 为 null）。`//` 注释
  与双引号字符串整段剥离不误报（块注释/单引号/
  反引号不误剥）；属性名、参数/字段/调用标签、成员
  `w.size` 与模块成员 `list.map`/`option.Some` 成员
  名不计，限定段 `list`/`option` 与构造器/类型名照
  计（通用关键词表含 Python 内建 list/dict 不适用于
  Gleam、真关键字由 GLEAM_KEYWORDS 覆盖，探针抓出
  后修），管道 `|> helper` 计调用；`inspect code`
  收 `.gleam`，旧拒绝守卫改 `.res` 同步新口径。
  docs/code-graph.md 同步（与 tests 同笔）。工具数
  仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch398-code-graph-gleam.test.ts
  10 项（定义与 pub 导出/导入边/引用口径/变体/注释
  字符串不误报/导入变体/同名首个/谁调用谁与状态
  往返/拒绝/inspect 收 .gleam）。tsc --noEmit 0 错；
  跨语言目标集 295/295。全量（TMPDIR 清空、
  --parallel=2）8716 pass / 4 skip / 2 fail（8722 项，
  888 文件、71205 expect）：基线第 397 批 8707 pass，
  本批 +10 新守卫、上批 1 失败转绿；2 失败为 batch86
  登记守卫（注释里 deprecated 属性字面触发，已改措
  辞）与 bot 串行时序抖动，失败 2 文件单跑
  （--timeout=60000）19/19 通过，零功能断言失败。
  残余：跨语言其余（ReScript 等）与各语言本地文件
  解析；Gleam 的 gleam.toml 包/模块目录映射解析本地
  文件、构造器定义登记、记录更新与字段访问函数细
  节、参数/局部变量同名遮蔽、模块成员调用引用未
  做；Haxe/Odin/V/D/Crystal/Nim/Zig/Groovy/
  PowerShell/Shell/Perl/C++/C 既有残余不变；电子
  表格数组公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  结构化引用 Table[@...]、MODE.MULT/FREQUENCY（溢
  出数组结果只回标量引擎明示不做）/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、不规则首/末期
  ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD 未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出
  口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- 第 399 批（2026-12-20，本地 commit，未推）：电子表格
  不规则首/末期债券函数——换残余面（398 批为代码图谱
  Gleam），381 批起残余 ODDFPRICE/ODDLPRICE/ODDFYIELD/
  ODDLYIELD 未做，此前全回 `#NAME?`。现 ODDFPRICE/
  ODDFYIELD 按 first_coupon 锚定的准付息期分段（短首期
  一段、长首期多段），首期付息额与应计利息按 Σ 段天数/
  准付息期天数（basis 口径）折算，折现指数为结算日至
  首期付息的准付息期数（整段加段内分数）加后续整期；
  须到期日>首期付息日>结算日>发行日，首期恰一整期、
  first_coupon 不在到期日付息表上明示 `#NUM!`。
  ODDLPRICE/ODDLYIELD 只剩一笔到期付款，按
  last_interest 锚定的准付息期分段折算末期付息额与应
  计利息，单利折现（同 PRICE 单期口径，Excel 文档例
  核定），须到期日>结算日>末期付息日，末期恰一整期照
  常计算。ODDFYIELD 对 ODDFPRICE 二分求逆（可为负），
  ODDLYIELD 代数求逆；frequency 只认 1/2/4、basis 只认
  0–4 向零截断，利率/收益率/价格/赎回价域外 `#NUM!`。
  docs/office.md 同步（与 tests 同笔），batch379/381
  旧未知函数守卫改参数不足 `#VALUE!` 随 src 笔。工具数
  仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch399-sheet-odd-bonds.test.ts
  10 项（短/长首期、季付与赎回价非 100、短/长末期、
  实际/实际分段、求逆往返、日期顺序与首期口径、参数
  域与个数；期望值取 Excel 文档例并独立复算）。tsc
  --noEmit 0 错；新守卫与 batch381/379 同跑 30/30。
  全量（TMPDIR 清空、--parallel=2）8728 pass / 4 skip /
  0 fail（8732 项，889 文件，71329 expect）：基线第
  398 批 8716 pass，本批 +10 新守卫、上批 2 失败转绿，
  零断言失败。残余：跨语言其余（ReScript 等）与各语言
  本地文件解析；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、RAND/RANDBETWEEN（依赖随机源）、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名相对
  引用偏移、结构化引用 Table[@...]、MODE.MULT/
  FREQUENCY（溢出数组结果只回标量引擎明示不做）/
  TREND·GROWTH·LINEST·LOGEST（数组结果）未做；二十一
  栏以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、不
  打 tag）。
- 第 400 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十三步 ReScript——换残余面（399 批为电子
  表格不规则首/末期债券函数），398/399 批残余「跨语言
  其余（ReScript 等）」，`.res` 此前明示拒绝。现
  `.res`/`.resi` 定义解析顶层与 module 内 `module`
  （class）/`module type`（interface）/`type`（type）/
  `exception`（class）/`let`·`let rec`·`external`
  （箭头 RHS 按 function、其余 const，`and` 续行按
  上一声明种类），同名同 kind 只登记首个；`.res` 顶层
  默认导出（`.resi` 收窄未知不猜，照登记导出），
  构造器/字段标签/局部变量/参数不冒充定义（花括号
  上下文栈区分 module/类型/函数体/普通块，`.resi`
  的 `let name: type` 声明照登记）。`open`/`open!`/
  `include Module.Path` 与 `module Alias = Module.Path`
  登记导入边（include 为再导出），无 bsconfig/
  rescript.json 源码目录映射不猜本地文件（external、
  resolvedFile 为 null）。`/* */`（可嵌套）注释、双引号
  字符串与模板字符串整段剥离不误报；属性 `@name`、
  标签 `~name`、多态变体 `#red`、字段标签与 JSX
  属性名、成员 `w.size` 与模块成员 `Belt.List.map`
  成员名不计，限定段 `Belt`/`List` 与构造器/类型名
  照计，管道 `-> helper` 计调用；`inspect code` 收
  `.res`/`.resi`，旧拒绝守卫改 `.purs` 同步新口径
  （32 文件随 src 笔）。docs/code-graph.md 同步（与
  tests 同笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫 tests/node/test-batch400-code-graph-
  rescript.test.ts 10 项（定义与默认导出/导入边/引用
  口径/module type·let rec and·属性·JSX/注释·字符串·
  模板不误报/导入变体/同名首个/.resi 声明/谁调用谁
  与状态往返/拒绝与 inspect 收 .res·.resi）。tsc
  --noEmit 0 错；跨语言目标集 305/305（首跑守卫抓出
  external 类型标注 `=>` 等号误认与参数类型名误跳
  两处，修后全过）。全量（TMPDIR 清空、--parallel=2）
  8735 pass / 4 skip / 3 fail（8742 项，890 文件，
  71397 expect）：基线第 399 批 8728 pass，本批 +10
  新守卫，3 失败为 batch129 上传/batch66 memorygate/
  delegateParallel 时序抖动，失败 3 文件单跑
  （--timeout=60000）30/30 通过，零断言失败。残余：
  跨语言其余（PureScript 等）与各语言本地文件解析；
  ReScript 的 bsconfig/rescript.json 源码目录映射解析
  本地文件、构造器定义登记、JSX 组件与属性细节、
  参数/局部变量同名遮蔽、模块成员调用引用未做；
  电子表格数组公式/外部链接/TODAY·NOW（依赖系统
  时钟）、RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段
  无 else 回退不猜、表外区域码、定义名相对引用偏移、
  结构化引用 Table[@...]、MODE.MULT/FREQUENCY/
  TREND·GROWTH·LINEST·LOGEST（数组结果）未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出
  口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- 第 401 批（2026-12-20，本地 commit，未推）：电子表格
  结构化引用——换残余面（400 批为代码图谱 ReScript），
  395 批起残余结构化引用 Table[@...] 未做，此前词法
  直接报不支持字符。现 Table[列] 数据区单列、
  Table[[#All]/[#Data]/[#Headers]/[#Totals]] 整段、
  Table[@列] 与 Table[[#This Row],[列]] 本行、
  Table[[列1]:[列2]] 列区间、段与列组合
  （[[#Totals],[列]]）、裸表名回数据区；列名特殊字符
  单引号转义（']/'[/'#/'@/'') 认、列名不分大小写，
  行列尺寸保留供 INDEX/VLOOKUP/条件聚合/SUMPRODUCT/
  成对统计对齐，交集/联合/隐式交集与 TYPE/ISREF/
  ISFORMULA 同口径，定义名可指向结构化引用（外部链接
  检查不误认表名[列]）。表/列不存在与规格不合明示
  #REF!（列不存在附现有列清单），无表头/汇总行时
  #Headers/#Totals 明示 #REF!，本行公式格不在数据区
  明示 #VALUE!。evaluateWorkbook/pivotWorkbook 以可选
  参数收表格（名/所在表/整表区域/表头与汇总行/列名，
  列名缺省读表头行、空表头与无表头按 ColumnN），与
  工作簿级定义名或另一表格重名、列名个数对不上/重复、
  所在表不存在、无数据行明示抛错；officeEdit 解析每张
  表的 tableParts 与 tables/tableN.xml（name/ref/
  headerRowCount/totalsRowCount/tableColumn 列名）传入
  evaluateXlsxBuffer/pivotXlsxBuffer，关系或部件缺失
  明示抛错。docs/office.md 同步（与 tests 同笔）。
  工具数仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch401-sheet-structured-ref.test.ts
  10 项（列聚合与裸表名/#All·#Headers·#Totals/本行
  计算列与区外明示/列区间与尺寸/转义列名/不存在明示/
  交集·联合·隐式与 TYPE·ISREF·ISFORMULA/定义名与
  登记校验/无表头 ColumnN/xlsx tableParts 接线）。
  tsc --noEmit 0 错；新守卫与 batch365 同跑 20/20。
  全量（TMPDIR 清空、--parallel=2）8748 pass / 4 skip /
  0 fail（8752 项，891 文件，71474 expect）：基线第
  400 批 8735 pass，本批 +10 新守卫、上批 3 失败转绿，
  零断言失败。残余：跨语言其余（PureScript 等）与各
  语言本地文件解析；ReScript 既有残余不变；电子表格
  数组公式/外部链接/TODAY·NOW（依赖系统时钟）、
  RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、
  MODE.MULT/FREQUENCY（溢出数组结果只回标量引擎明示
  不做）/TREND·GROWTH·LINEST·LOGEST（数组结果）、
  结构化引用表内隐式表名（[@列] 无表名前缀）与
  SUBTOTAL 汇总行函数未做；二十一栏以上与跨页栏续排、
  字形长尾、假长度定义/两义候选/试解压成本、OCR、
  异差 xref、XFA 语义、签名密码学、动作语义、未 Do
  的 Form 段、空密码自动解密、工具/网关写面 owner
  门、真 Office/WPS 与真 PDF 语料验证未做（本地假表
  守卫 10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- 第 402 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十四步 PureScript——换残余面（401 批为电子
  表格结构化引用），400/401 批残余「跨语言其余
  （PureScript 等）」，`.purs` 此前明示拒绝。现 `.purs`
  定义解析 module 末段（class）/data·newtype（class）/
  type（type，type role 不登记）/class（interface，超类
  约束 `<=` 后取类名，块内缩进签名按 method）/foreign
  import data（class）与 foreign import 名（类型含 `->`
  按 function、其余 const）/顶格方程（带参数或 lambda
  RHS 按 function、其余 const），同名同 kind 只登记首个
  （module 末段与同名类型不互相顶掉）；导出认 module
  导出清单（class 方法另认 `class Widget`，无清单全
  导出），构造器/记录字段/局部变量/instance 方法实现
  不冒充定义，守卫方程首行无 `=` 不猜登记。`import
  Mod [(names)] [as Alias]`/`import Mod hiding (names)`
  登记导入边（清单可跨行、清单在下一行亦认，as 别名只
  登记别名、无别名清单名登记本地名、hiding 登记模块
  末段，导出清单 `module Mod` 再导出的导入边 reexport
  为真），无 spago/包配置源码目录映射不猜本地文件
  （external、resolvedFile 为 null）。`--` 行注释、
  `{- -}` 嵌套块注释、三引号字符串与字符字面量整段
  剥离不误报（`-->` 运算符不误剥）；记录标签、限定
  成员 `Map.lookup` 成员名不计，限定段 `Map` 与类型名
  照计，应用与管道 `x # helper`、中缀 `` `helper` ``
  计调用；`inspect code` 收 `.purs`，旧拒绝守卫改
  `.elm` 同步新口径（33 文件随 src 笔）。docs/
  code-graph.md 同步（与 tests 同笔）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫 tests/node/
  test-batch402-code-graph-purescript.test.ts 10 项
  （定义与导出清单/导入边/引用口径/变体/注释·字符串·
  三引号不误报/导入变体/守卫方程与 where 局部/同名
  首个/谁调用谁与状态往返/拒绝与 inspect 收 .purs）。
  tsc --noEmit 0 错；跨语言目标集 315/315（首跑守卫
  抓出 module 与同名 data 撞 seen、跨行导入清单在
  下一行漏续两处，修后全过）。全量（TMPDIR 清空、
  --parallel=2）8758 pass / 4 skip / 0 fail（8762 项，
  892 文件，71525 expect）：基线第 401 批 8748 pass，
  本批 +10 新守卫，零断言失败。残余：跨语言其余
  （Elm 等）与各语言本地文件解析；PureScript 的
  spago/包配置源码目录映射解析本地文件、构造器定义
  登记、运算符别名（infix 声明）、守卫方程首行无 `=`
  登记、参数/局部变量同名遮蔽、限定成员调用引用
  （`Map.lookup` 成员名不计）；电子表格数组公式/外部
  链接/TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN
  （依赖随机源）、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、MODE.MULT/FREQUENCY/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、结构化引用
  表内隐式表名（[@列] 无表名前缀）与 SUBTOTAL 汇总行
  函数未做；二十一栏以上与跨页栏续排、字形长尾、假
  长度定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、空
  密码自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；同步
  版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。
- 第 403 批（2026-12-20，本地 commit，未推）：电子表格
  表内隐式结构化引用与 SUBTOTAL——换残余面（402 批为
  代码图谱 PureScript），401/402 批残余「结构化引用表内
  隐式表名（[@列] 无表名前缀）与 SUBTOTAL」未做，此前
  `[@列]` 词法报不支持字符、SUBTOTAL 回 #NAME?。现公式
  格在表格内（含表头/汇总行）时可省略表名写 `[@列]`/
  `[列]`/`[[#Totals],[列]]`/`[[列1]:[列2]]`，按公式格
  （visiting 栈顶）所在表格解析，定义名里的隐式引用按
  调用格；公式格不在任何表格内明示 #REF!、落在多张
  重叠表格内明示 #VALUE! 不猜，本行不在数据区仍
  #VALUE!，列不存在附现有列清单。`[簿名]表名!引用`
  外部工作簿形态明示 #REF!，定义名外部链接检查改为
  `]` 后须紧跟表名!，`[@列]+表!格` 不误认。SUBTOTAL
  认 function_num 1–11/101–111（AVERAGE/COUNT/COUNTA/
  MAX/MIN/PRODUCT/STDEV/STDEVP/SUM/VAR/VARP，编号向零
  截断、不合 #VALUE!、参数不足明示），引用区内顶层为
  SUBTOTAL 的嵌套小计格整格忽略且不求值（其错误不污染
  外层、自引用仍走循环检出，表达式结果照计），多引用/
  联合/定义名/结构化引用都认，直接标量尝试数值强转，
  无数值时 AVERAGE/样本与总体统计 #DIV/0!、MAX/MIN/
  PRODUCT/SUM 回 0。引擎无隐藏行/筛选元数据，1–11 与
  101–111 同口径，不假装区分隐藏行。docs/office.md
  同步（与 tests 同笔）。工具数仍 66，未动 desktop/，
  文案无 angel。新守卫 tests/node/
  test-batch403-sheet-implicit-subtotal.test.ts 10 项
  （本行计算列/汇总行 SUBTOTAL(109,[列])/列区间与尺寸/
  表外·跨表·重叠明示/定义名隐式引用/SUBTOTAL 1–11/
  101–111 与编号不合/嵌套小计忽略/多引用与直接标量/
  无数值口径与 xlsx 接线）。tsc --noEmit 0 错；新守卫与
  batch401/365/395 同跑 40/40。全量（TMPDIR 清空、
  --parallel=2）8768 pass / 4 skip / 0 fail（8772 项，
  893 文件，71605 expect）：基线第 402 批 8758 pass，
  本批 +10 新守卫，零断言失败。残余：跨语言其余
  （Elm 等）与各语言本地文件解析；PureScript 既有残余
  不变；电子表格数组公式/外部链接/TODAY·NOW（依赖系统
  时钟）、RAND/RANDBETWEEN（依赖随机源）、TEXT 条件段
  无 else 回退不猜、表外区域码、定义名相对引用偏移、
  MODE.MULT/FREQUENCY/TREND·GROWTH·LINEST·LOGEST
  （数组结果）、AGGREGATE 与隐藏行/筛选元数据（SUBTOTAL
  两组编号现同口径）未做；二十一栏以上与跨页栏续排、
  字形长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、浏览
  器出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 404 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十五步 Elm——换残余面（403 批为电子表格
  表内隐式结构化引用与 SUBTOTAL），402/403 批残余
  「跨语言其余（Elm 等）」，`.elm` 此前明示拒绝。现
  `.elm` 定义解析 module 末段（class）/type alias
  （type）/type 自定义类型（class）/port 名
  （function）/顶格方程（带参数或 lambda RHS 按
  function、其余 const），同名同 kind 只登记首个
  （module 末段与同名类型不互相顶掉）；导出认 module
  exposing 清单（exposing (..) 或无 module 头全
  导出，头无 exposing 不导出），构造器/记录字段/
  let·case 局部绑定/模式定义不冒充定义，类型标注行
  本身不登记（标注名不算引用、类型名照计、标注行
  不计调用）。`import Mod [as Alias] [exposing
  (names|..)]` 登记导入边（exposing 清单可跨行，
  限定段或别名与 exposing 名都登记本地名，exposing
  (..) 不逐名登记，Msg(..) 只登记 Msg，运算符不
  登记），无 elm.json 源码目录映射不猜本地文件
  （external、resolvedFile 为 null）。`--` 行注释、
  `{- -}` 嵌套块注释、三引号字符串与字符字面量整段
  剥离不误报；记录字段标签、限定成员 `Html.text`
  成员名不计，限定段与类型名照计，应用与管道
  `|> helper`、`helper <| x` 计调用；`inspect code`
  收 `.elm`，旧拒绝守卫改 `.fs` 同步新口径（34 文件
  随 src 笔）。docs/code-graph.md 同步（与 tests
  同笔）。工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/test-batch404-code-graph-elm.test.ts
  10 项（定义与 exposing 导出清单/导入边/引用口径/
  exposing 变体/注释·字符串·三引号不误报/导入变体/
  let 局部/同名首个与 <|/谁调用谁与状态往返/拒绝与
  inspect 收 .elm）。tsc --noEmit 0 错；跨语言目标集
  325/325（首跑守卫抓出重复方程头误计引用、导入
  exposing 名与限定段重名、标注行类型误计调用三处，
  修后全过）。全量（TMPDIR 清空、--parallel=2）
  8777 pass / 4 skip / 1 fail（8782 项，894 文件，
  71653 expect）：基线第 403 批 8768 pass，本批 +10
  新守卫；1 失败为 computer-shell 时序抖动，单跑
  18/18 通过，零断言失败。残余：跨语言其余（F# 等）
  与各语言本地文件解析；Elm 的 elm.json 源码目录
  映射解析本地文件、构造器定义登记、运算符 exposing
  清单、参数/局部变量同名遮蔽、限定成员调用引用
  （`Html.text` 成员名不计）；电子表格数组公式/外部
  链接/TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN
  （依赖随机源）、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、MODE.MULT/FREQUENCY/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、AGGREGATE
  与隐藏行/筛选元数据未做；二十一栏以上与跨页栏续排、
  字形长尾、假长度定义/两义候选/试解压成本、OCR、
  异差 xref、XFA 语义、签名密码学、动作语义、未 Do
  的 Form 段、空密码自动解密、工具/网关写面 owner
  门、真 Office/WPS 与真 PDF 语料验证未做（本地假
  仓库守卫 10 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 405 批（2026-12-20，本地 commit，未推）：电子表格
  AGGREGATE——换残余面（404 批为代码图谱 Elm），403/404
  批残余「AGGREGATE 与隐藏行/筛选元数据」中 AGGREGATE
  未做，此前全回 #NAME?。现 AGGREGATE(function_num,
  options,...) 认 function_num 1–13 多引用（AVERAGE/
  COUNT/COUNTA/MAX/MIN/PRODUCT/STDEV.S/STDEV.P/SUM/
  VAR.S/VAR.P/MEDIAN/MODE.SNGL）与 14–19 单数组加必填
  k（LARGE/SMALL/PERCENTILE.INC/QUARTILE.INC/
  PERCENTILE.EXC/QUARTILE.EXC，口径同同名函数，k 缺失/
  多余明示 #VALUE!）；options 0–7 中 0–3 忽略引用区内
  顶层为 SUBTOTAL/AGGREGATE 的嵌套格（整格忽略且不
  求值，其错误不污染外层），2/3/6/7 忽略错误值（引用
  区内公式格的错误与直接标量表达式的错误都忽略，循环
  引用 #CYCLE! 不吞、照常检出），隐藏行选项（1/3/5/7）
  引擎无隐藏行/筛选元数据、与不忽略隐藏行的选项同
  口径，不假装区分。编号与 options 向零截断、不合
  #VALUE!；多引用/联合/定义名/结构化引用都认，区内
  只认数值格（COUNTA 只计数、原样收，忽略错误时错误
  格不计数），直接标量尝试数值强转；无数值时 AVERAGE/
  样本与总体统计 #DIV/0!、MEDIAN 与百分位/四分位
  #NUM!、MODE.SNGL 无重复 #N/A、MAX/MIN/PRODUCT/SUM
  回 0。docs/office.md 同步（与 tests 同笔）。工具数仍
  66，未动 desktop/，文案无 angel。新守卫 tests/node/
  test-batch405-sheet-aggregate.test.ts 10 项（1–13 基本
  口径/样本与总体统计/忽略错误与循环不吞/忽略嵌套/
  LARGE·SMALL 的 k/PERCENTILE·QUARTILE 的 INC·EXC/
  14–19 与 options 组合/编号与 options 不合/多引用与
  定义名/无数值口径）。tsc --noEmit 0 错；新守卫与
  batch403 同跑 20/20（首跑守卫自身全局 errors 断言
  含基表错误格、改按公式格过滤后全过）。全量（TMPDIR
  清空、--parallel=2）8787 pass / 4 skip / 1 fail
  （8792 项，895 文件，71729 expect）：基线第 404 批
  8777 pass，本批 +10 新守卫；1 失败为 batch66
  memorygate 时序抖动，单跑 3/3 通过，零断言失败。
  残余：跨语言其余（F# 等）与各语言本地文件解析；Elm
  既有残余不变；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、RAND/RANDBETWEEN（依赖随机源）、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名相对
  引用偏移、MODE.MULT/FREQUENCY/TREND·GROWTH·LINEST·
  LOGEST（数组结果）、隐藏行/筛选元数据（SUBTOTAL 两组
  编号与 AGGREGATE 隐藏行选项现同口径）未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行版
  每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 406 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十六步 F#——换残余面（405 批为电子表格
  AGGREGATE），404/405 批残余「跨语言其余（F# 等）」
  未做，`.fs` 此前明示拒绝。现支持 `.fs`/`.fsx`/
  `.fsi`：namespace/module 末段（class，companion
  module 与 type 同名都登记）；type 自定义类型
  （class，= interface 按 interface、枚举值形状按
  enum、单类型/函数类型 RHS 按 type 别名，abstract
  member 首现时无 RHS 的 type 升级 interface）；
  exception（class）；member/abstract member/
  override（method，override 无 member 关键词亦认）；
  let（带参数或 fun RHS 按 function、其余 const，
  static let 在类型内按私有登记，and 续行认）；
  签名 val（类型含 -> 按 function、其余 const）登记，
  同名同 kind 只登记首个（重载不逐个登记）。导出认
  默认公开，private/internal 不算；DU 构造器/记录
  字段/局部 let/参数不冒充定义（缩进上下文栈区分
  module/type/函数体）。`open Mod.Path`/`open type
  Mod.Type` 登记导入边（本地名登记末段），无项目/
  程序集映射不猜本地文件（external、resolvedFile
  为 null）；脚本 `#load "./Helper.fsx"` 相对路径按
  本文件目录解析候选、`#r "nuget: ..."` 登记
  external（specifier 从原文抽、关键词用剥离文本
  核对）。`//` 行注释、`(* *)` 嵌套块注释、
  `[<...>]` 属性、逐字/三引号/普通字符串与字符
  字面量整段剥离不误报（插值洞随字符串剥离）；
  记录字段标签、实例成员 `w.Render()`/
  `model.Count`、可选参数标签、类型变量不计，
  限定静态成员 `Widget.Create()` 与大写类型名
  照计，`this.Helper()` 计方法引用，应用与管道
  `|> helper`、`helper <| x` 计调用，作实参传入
  不算；`inspect code` 收 `.fs`/`.fsx`/`.fsi`，旧
  拒绝守卫改 `.sol` 同步新口径。docs/code-graph.md
  同步（与 tests 同笔）。工具数仍 66，未动
  desktop/，文案无 angel。新守卫 tests/node/
  test-batch406-code-graph-fsharp.test.ts 10 项
  （定义与 private 导出/导入边/引用口径/签名·枚举·
  exception·and 变体/注释·逐字·属性不误报/#load·
  #r/类型内 static let 与 this. 引用/同名首个与
  <|/谁调用谁与状态往返/拒绝与 inspect 收 .fs；
  首跑抓出 member 参数跳过误伤同行函数体引用一处
  真 bug，修后全过）。tsc --noEmit 0 错；跨语言
  目标集 335/335；全量（TMPDIR 清空、--parallel=2）
  8798 pass / 4 skip / 0 fail（8802 项，896 文件，
  71812 expect）：基线第 405 批 8787 pass，本批
  +10 新守卫 + 上批 1 失败转绿，零断言失败。残余：
  跨语言其余（Solidity 等）与各语言本地文件解析；
  F# 的项目/程序集映射解析本地文件、构造器定义
  登记、运算符与活动模式 let、参数/局部变量同名
  遮蔽、实例成员调用引用未做；电子表格数组公式/
  外部链接/TODAY·NOW（依赖系统时钟）、RAND/
  RANDBETWEEN（依赖随机源）、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、
  MODE.MULT/FREQUENCY/TREND·GROWTH·LINEST·LOGEST
  （数组结果）、隐藏行/筛选元数据未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义
  候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。
- 第 407 批（2026-12-20，本地 commit，未推）：电子表格
  隐藏行/筛选元数据——换残余面（406 批为代码图谱
  F#），403/405 批残余「隐藏行/筛选元数据」未做，
  SUBTOTAL 两组编号与 AGGREGATE 隐藏行 options 此前
  同口径。现 SheetInput 的 hiddenRows（手工隐藏）与
  filteredRows（筛选隐藏）分开记（行号须为
  1–1048576 整数、不合法明示抛错，重复去重，两清单
  重叠按筛选口径）：SUBTOTAL 1–11 只忽略筛选行、
  照计手工隐藏行，101–111 两者都忽略；AGGREGATE
  奇数 options（1/3/5/7）两者都忽略、偶数照计
  （同 Excel，被忽略行整行不求值、行内错误不污染
  外层，隐藏列不影响）。跨表/定义名/联合/结构化
  引用/整列都按目标表行可见性，直接标量与表达式
  照计。xlsx 由 evaluateXlsxBuffer/pivotXlsxBuffer
  解析 row hidden 属性与 autoFilter：autoFilter 带
  filterColumn（已应用筛选）时数据区内隐藏行按筛选
  计、区外按手工计，表格 autoFilter 同口径；只有
  筛选按钮（空 autoFilter）时隐藏行仍按手工计。
  docs/office.md 同步（与 tests 同笔）。工具数仍
  66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch407-sheet-hidden-rows.test.ts
  10 项（SUBTOTAL 9/109 口径、AGGREGATE options
  奇偶、COUNT/COUNTA/AVERAGE/MAX/MIN、被忽略行
  错误不污染、跨表/定义名/联合、结构化引用汇总行、
  整列与直接标量、全忽略口径、行号校验、xlsx
  row hidden + autoFilter 接线）。tsc --noEmit 0 错；
  新守卫与 batch403/405 同跑 30/30；全量（TMPDIR
  清空、--parallel=2）8807 pass / 4 skip / 1 fail
  （8812 项，897 文件，71873 expect）：基线第 406
  批 8798 pass，本批 +10 新守卫，1 失败为 sessions
  fanout 时序抖动，单跑 19/19 通过，零断言失败。
  残余：跨语言其余（Solidity 等）与各语言本地文件
  解析；F# 既有残余不变；电子表格数组公式/外部
  链接/TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN
  （依赖随机源）、TEXT 条件段无 else 回退不猜、
  表外区域码、定义名相对引用偏移、MODE.MULT/
  FREQUENCY/TREND·GROWTH·LINEST·LOGEST（数组
  结果）、筛选区内手工隐藏与筛选隐藏文件内分不出
  （同区一律按筛选计）、按筛选条件重算隐藏行未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假表
  守卫 10 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 408 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十七步 Solidity——换残余面（407 批为电子
  表格隐藏行/筛选元数据），406/407 批残余「跨语言其余
  （Solidity 等）」未做，`.sol` 此前明示拒绝。现支持
  `.sol`：contract/library（class）/interface/struct
  （class）/enum/type 别名/error（class）/event（合约
  内 method、文件级 function）/function（文件级
  function、合约内 method）/modifier（method）/状态
  变量与文件级常量（const）登记，同名同 kind 只登记
  首个（重载不逐个登记）；类型与 error/event 默认
  导出，函数导出认 public/external，状态变量导出认
  public（文件级常量默认导出）；结构体字段/枚举成员/
  局部变量/参数不冒充定义（花括号上下文栈区分合约/
  类型/枚举/函数体，assembly 块内不登记定义、Yul
  标识符不算引用），多行签名累积解析、定义行号记签名
  首行。`import "path";`/`import * as Alias from
  "path";`/`import {A, B as C} from "path";`（清单可
  跨行）/`import "path" as Alias;` 登记导入边，`./`
  与 `../` 相对路径按本文件目录解析候选，裸路径无
  remapping/包映射不猜本地文件（external、resolvedFile
  为 null）；specifier 从原文抽、import 关键词用剥离
  文本核对，注释/字符串里的 import 不算。`//` 与
  `/* */` 注释、字符串整段剥离不误报；成员
  `w.render()`/库成员 `Lib.assist()` 成员名、命名
  实参/结构体初始化标签不计，限定段与类型名照计，
  `this.render()`/`super.render()` 计方法引用；
  `inspect code` 收 `.sol`，旧拒绝守卫改 `.move`
  同步新口径。docs/code-graph.md 同步（与 tests 同
  笔）。工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/test-batch408-code-graph-solidity.test.ts
  10 项（定义与 public/external 导出/导入边/引用口径/
  abstract·library·多行签名与导入/注释·字符串·assembly
  不误报/导入变体/modifier·constructor·receive·fallback
  与 internal·private/同名首个/谁调用谁与状态往返/拒绝
  与 inspect 收 .sol；探针抓出 mapping 状态变量 `=>`
  被当赋值漏登记、assembly 内 Yul 标识符误计引用、
  多行函数签名漏登记三处，修后全过）。tsc --noEmit
  0 错；新守卫与 batch406 同跑 20/20；全量（TMPDIR
  清空、--parallel=2）8818 pass / 4 skip / 0 fail
  （8822 项，898 文件，71938 expect）：基线第 407 批
  8807 pass，本批 +10 新守卫 + 上批 1 失败转绿，零
  断言失败。残余：跨语言其余（Move 等）与各语言本地
  文件解析；Solidity 的 remapping/包映射解析本地文件、
  构造器定义登记、运算符与 using 绑定细节、参数/局部
  变量同名遮蔽、成员调用引用（`w.render()` 成员名
  不计）；F# 既有残余不变；电子表格数组公式/外部链接/
  TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN（依赖
  随机源）、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、MODE.MULT/FREQUENCY/TREND·
  GROWTH·LINEST·LOGEST（数组结果）、筛选区内手工隐藏
  与筛选隐藏文件内分不出（同区一律按筛选计）、按筛选
  条件重算隐藏行未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库
  守卫 10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。
- 第 409 批（2026-12-20，本地 commit，未推）：电子表格
  按筛选条件重算隐藏行——换残余面（408 批为代码图谱
  Solidity），407/408 批残余「按筛选条件重算隐藏行」
  未做，此前只看 row hidden 属性，筛选区内手工隐藏与
  筛选隐藏分不出、hidden 属性过期时口径错。现解析
  autoFilter 的 filterColumn 条件，用求值后的单元格值
  重算数据行是否被筛掉：被筛掉记 filteredRows，通过
  筛选却 hidden=1 的行记手工隐藏 hiddenRows，区外
  hidden 仍是手工隐藏。认 filters 值清单（含 blank
  空格与 dateGroupItem 日期分组，文本不分大小写）、
  customFilters（与/或，equal/notEqual 认 * ? 通配与
  ~ 转义，其余比较符数值优先、文本不分大小写）、
  top10（项数/百分比，百分比按 floor(数值格数×百分比)
  且至少 1、截止值并列全保留，同 Excel）、
  dynamicFilter 的 aboveAverage/belowAverage（严格
  大于/小于数值均值）；多列条件取与，表格 autoFilter
  同口径，evaluateXlsxBuffer/pivotXlsxBuffer 都先重算
  再正式求值。colorFilter/iconFilter/其余 dynamicFilter
  （依赖系统日期）等不支持的条件整段退回 407 批 hidden
  口径不猜，top10/平均列无数值、数据行超 200000 时
  同样退回；公式格用初步求值（旧可见性口径）的值判
  筛选，筛选列本身含 SUBTOTAL 时不迭代。docs/office.md
  同步（与 tests 同笔）；batch407 旧守卫筛选断言随 src
  笔同步新口径。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch409-sheet-filter-recompute.test.ts
  10 项（filters 值清单与 hidden 过期/区内手工隐藏、
  文本与 blank、customFilters 与/或与通配、top10 并列
  与百分比 floor、平均以上/以下、dateGroupItem、
  不支持条件退回、公式格求值值与多列取与、表格
  autoFilter）。tsc --noEmit 0 错；新守卫与
  batch407/403/405/401 同跑 50/50；全量（TMPDIR 清空、
  --parallel=2）8828 pass / 4 skip / 0 fail（8832 项，
  899 文件，71973 expect）：基线第 408 批 8818 pass，
  本批 +10 新守卫，零断言失败。残余：跨语言其余
  （Move 等）与各语言本地文件解析；Solidity/F# 既有
  残余不变；电子表格数组公式/外部链接/TODAY·NOW
  （依赖系统时钟）、RAND/RANDBETWEEN（依赖随机源）、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名
  相对引用偏移、MODE.MULT/FREQUENCY/TREND·GROWTH·
  LINEST·LOGEST（数组结果）、colorFilter/iconFilter
  与日期类 dynamicFilter 筛选重算、筛选列含 SUBTOTAL
  时迭代重算未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。
- 第 410 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十八步 Move（换残余面，409 批为电子表格
  按筛选条件重算隐藏行；`.move` 此前明示拒绝）。
  module 末段（class）/struct（class）/enum/fun
  （function）/const（const）登记，同名同 kind 只
  登记首个；module 恒导出，struct/enum 导出认
  public，fun 导出认裸 public/entry
  （public(package)/public(friend) 不算），const
  模块私有不导出，字段/枚举变体/局部变量/参数不
  冒充定义（花括号上下文栈，spec 块内不登记定义、
  标识符不算引用），多行签名累积解析、定义行号记
  签名首行，分号 module 与 address/script 形态同收。
  use/friend 登记导入边（清单可跨行、嵌套花括号、
  Self 登记模块末段），public use 为再导出，use fun
  方法别名不登记；无 Move.toml 包/地址映射不猜本地
  文件（external、resolvedFile 为 null）。注释（块
  注释可嵌套）/字符串/字节与十六进制字符串整段
  剥离，成员/字段标签/命名地址/属性名不计，限定段
  与类型名照计；inspect code 收 `.move`，旧拒绝
  守卫改 `.cairo`。tsc --noEmit 0 错；新守卫与
  batch408/341 同跑 29/29；全量（TMPDIR 清空、
  --parallel=2）8838 pass / 4 skip / 0 fail（8842 项，
  900 文件，72029 expect）：基线第 409 批 8828 pass，
  本批 +10 新守卫，零断言失败。残余：跨语言其余
  （Cairo 等）与各语言本地文件解析；Move 的
  Move.toml 包/地址映射解析本地文件、spec/schema
  语义、use fun 方法别名解析、字段/枚举变体定义
  登记、参数/局部变量同名遮蔽、成员调用引用未做；
  Solidity/F# 既有残余不变；电子表格数组公式/外部
  链接/TODAY·NOW（依赖系统时钟）、RAND/RANDBETWEEN
  （依赖随机源）、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、MODE.MULT/FREQUENCY/
  TREND·GROWTH·LINEST·LOGEST（数组结果）、
  colorFilter/iconFilter 与日期类 dynamicFilter 筛选
  重算、筛选列含 SUBTOTAL 时迭代重算未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 411 批（2026-12-20，本地 commit，未推）：电子表格
  易失函数 TODAY/NOW/RAND/RANDBETWEEN——换残余面
  （410 批为代码图谱 Move），353/383 批起残余
  「TODAY/NOW 依赖系统时钟、RAND/RANDBETWEEN 依赖
  随机源」未做，此前全回 `#NAME?`。现新增求值选项
  SheetEvalOptions（now/random 注入点，
  evaluateWorkbook/pivotWorkbook 与
  evaluateXlsxBuffer/pivotXlsxBuffer 都收），缺省系统
  本地时钟与 Math.random；整簿求值开始时定格时钟并
  复制（同一次求值内 TODAY/NOW 一致，求值途中改原
  Date 对象不影响本轮），TODAY 只回日期序列、NOW
  带日内小数（含毫秒），按本地年月日时分秒换算。
  RAND 每次调用独立抽取（被引用格备忘只抽一次、
  惰性分支不抽、定义名里照常），RANDBETWEEN 参数
  向零截断、下限大于上限 `#NUM!`、区间过大明示；
  注入随机源回 [0,1) 之外（1/负数/NaN/无穷）明示
  `#NUM!` 不钳制，now 不是合法日期明示抛错。
  筛选初步求值与正式求值共用注入时钟，随机源两轮
  各自抽取（易失格筛选值与正式值可不同，同 Excel
  重算口径，不假装一致）。docs/office.md 同步（与
  tests 同笔）；batch383 旧守卫 RAND 不支持断言随
  src 笔同步改 RANDARRAY。工具数仍 66，未动
  desktop/，文案无 angel。新守卫
  tests/node/test-batch411-sheet-volatile.test.ts
  10 项（注入时钟与年月日时分秒、时钟定格、RAND
  独立抽取与同格备忘、RANDBETWEEN 边界/负区间/
  截断、参数个数与下限大于上限、注入随机源越界、
  惰性分支不抽与定义名、缺省系统时钟/随机源、now
  不合法抛错与透视接线、xlsx 接线）。tsc --noEmit
  0 错；新守卫与 batch383/409/353 同跑 40/40
  （首跑守卫期望三处写错：NOW 小数精度、PivotResult
  形状、透视含第 3 行，修期望后全过）；全量（TMPDIR
  清空、--parallel=2）8848 pass / 4 skip / 0 fail
  （8852 项，901 文件，72093 expect）：基线第 410
  批 8838 pass，本批 +10 新守卫，零断言失败。残余：
  跨语言其余（Cairo 等）与各语言本地文件解析；
  Move/Solidity/F# 既有残余不变；电子表格数组公式/
  外部链接、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、MODE.MULT/FREQUENCY/
  TREND·GROWTH·LINEST·LOGEST/RANDARRAY（数组结果）、
  colorFilter/iconFilter 与日期类 dynamicFilter 筛选
  重算、筛选列含 SUBTOTAL 时迭代重算未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假表守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 412 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第三十九步 Cairo——换残余面（411 批为电子表格
  易失函数），410/411 批残余「跨语言其余（Cairo 等）」，
  `.cairo` 此前明示拒绝。现 mod（class）/struct
  （class）/enum/trait（interface）/impl 名（class）/fn
  （function，trait/impl 内 method）/const/type 登记，
  同名同 kind 按所属 module/trait/impl 区分、只登记首个
  （trait 签名与 impl 实现同名方法都登记，不同 module
  同名 fn 都登记）；导出认 pub（trait/impl 内方法认所属
  trait/impl 的 pub），结构体字段/枚举变体/局部变量/参数
  不冒充定义（花括号上下文栈区分 module/类型/枚举/
  trait/impl/函数体），多行签名累积解析、定义行号记签名
  首行，属性 #[...] 先剥（合约模块 storage/event/
  constructor/abi impl 同收）。`use core::array::
  ArrayTrait;`/`use super::helper::{self, assist as
  help};`（清单可跨行、嵌套花括号）登记导入边，`pub
  use` 为再导出，as _ 与通配不登记本地名；无 Scarb 包/
  模块目录映射不猜本地文件（external、resolvedFile 为
  null）。`//` 与 `/* */` 注释、短字符串/ByteArray 整段
  剥离不误报；成员 `w.amount`、结构体字面量字段标签与
  属性名不计，限定段 `helper::assist()` 与类型名照计，
  `self.render()` 计方法引用，宏 `name!(...)` 计调用；
  `inspect code` 收 `.cairo`，旧拒绝守卫改 `.tact`（38
  文件随 src 笔）。docs/code-graph.md 同步（与 tests
  同笔）。工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/test-batch412-code-graph-cairo.test.ts
  10 项（定义与 pub 导出/导入边/引用口径/变体/合约模块/
  多行签名/注释与字符串不误报/导入变体/同名按 module
  区分与状态往返/拒绝与 inspect 收 .cairo）。tsc
  --noEmit 0 错；跨语言目标集 365/365；全量（TMPDIR
  清空、--parallel=2）8852 pass / 4 skip / 6 fail
  （8862 项，902 文件，72162 expect）：基线第 411 批
  8848 pass，本批 +10 新守卫，6 失败为 batch68
  proctree/responsibility-set/computer-shell/cloud/
  eval-passk/delegateParallel 时序抖动，失败 6 文件单跑
  （--timeout=60000）转绿（delegateParallel 复跑 21/21
  两轮），零断言失败。残余：跨语言其余（Tact 等）与各
  语言本地文件解析；Cairo 的 Scarb 包/模块目录映射解析
  本地文件、宏定义与展开、字段/枚举变体定义登记、参数/
  局部变量同名遮蔽、成员调用引用未做；Move/Solidity/F#
  既有残余不变；电子表格数组公式/外部链接、TEXT 条件段
  无 else 回退不猜、表外区域码、定义名相对引用偏移、
  MODE.MULT/FREQUENCY/TREND·GROWTH·LINEST·LOGEST/
  RANDARRAY（数组结果）、colorFilter/iconFilter 与日期类
  dynamicFilter 筛选重算、筛选列含 SUBTOTAL 时迭代重算
  未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 413 批（2026-12-20，本地 commit，未推）：电子表格
  数组常量——换残余面（412 批为代码图谱 Cairo），此前
  `{1,2;3,4}` 词法直接报不支持字符。现逗号分列、分号
  分行，元素只认数值（可带正负号与百分号）/文本/
  TRUE/FALSE/错误字面量，引用/定义名/函数调用/嵌套
  数组/空元素明示 #VALUE! 不猜，各行列数须一致。
  聚合类函数扁平收集（布尔与文本元素按区域口径忽略），
  INDEX/VLOOKUP/HLOOKUP/MATCH/XLOOKUP/条件聚合/
  SUMPRODUCT/成对统计经 gridArg 保留行列尺寸对齐
  （SUMIF 求和区为数组常量时自左上角锚定、超出尺寸
  按空格计），定义名可指向数组常量，TYPE 回 64、
  ISREF 回 FALSE。错误元素整组求值时按原错误码传播
  （同区域内错误格口径，未做逐元素错误值，INDEX 选
  非错误元素同样传播），AGGREGATE 忽略错误时逐元素
  跳过错误元素、其余照计（定义名指向数组常量同样）。
  数组运算（{1,2}+1、SUM({1,2}*{3,4})）、隐式交集
  @{1;2;3} 与溢出结果仍不支持、明示 #VALUE!。
  docs/office.md 同步（与 tests 同笔）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch413-sheet-array-const.test.ts
  10 项（聚合扁平收集与元素口径/查找保留行列尺寸/
  条件聚合与 SUMPRODUCT·成对统计对齐/定义名/TYPE·
  ISREF 与文本拼接/错误元素传播与 AGGREGATE 忽略
  错误/形状不合明示/数组运算明示不支持/与区域标量
  混用/xlsx 公式原文接线）。tsc --noEmit 0 错；新守卫
  与 batch411/405/403/391/365 同跑 60/60；全量
  （TMPDIR 清空、--parallel=2）8868 pass / 4 skip /
  0 fail（8872 项，903 文件，72252 expect）：基线
  第 412 批 8852 pass，本批 +10 新守卫 + 上批 6 失败
  转绿，零断言失败。残余：跨语言其余（Tact 等）与各
  语言本地文件解析；Cairo/Move/Solidity/F# 既有残余
  不变；电子表格数组公式/数组运算与溢出/外部链接、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名
  相对引用偏移、MODE.MULT/FREQUENCY/TREND·GROWTH·
  LINEST·LOGEST/RANDARRAY（数组结果）、数组常量逐
  元素错误值、colorFilter/iconFilter 与日期类
  dynamicFilter 筛选重算、筛选列含 SUBTOTAL 时迭代
  重算未做；二十一栏以上与跨页栏续排、字形长尾、
  假长度定义/两义候选/试解压成本、OCR、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 414 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十步 Tact——换残余面（413 批为电子表格
  数组常量），412/413 批残余「跨语言其余（Tact 等）」，
  `.tact` 此前明示拒绝。现 contract（class）/trait
  （interface）/struct（class）/message（class，含
  message(0x..) 操作码形态）/fun（function，extends/
  native/asm 修饰同收）/const 登记，顶层定义全导出
  （无可见性修饰、import 整文件可见）；contract/trait
  内 get fun 与 init/receive/external/bounced 按
  method 导出（ABI 入口），普通 fun（virtual/
  override/abstract 同）按 method 不导出，成员 const
  不导出，同名同 kind 按所属 contract/trait 区分、
  只登记首个（receive 重载只登记首个）。字段/存储
  变量/局部变量/参数不冒充定义（花括号上下文栈区分
  contract/trait/类型/函数体），多行签名累积解析、
  定义行号记签名首行。import "./helper.tact"; 整文件
  导入、无名字清单，相对路径按本文件目录解析候选，
  @stdlib/... 一类裸路径无包映射不猜本地文件
  （external、resolvedFile 为 null）。注释/字符串整段
  剥离不误报；成员 w.amount 与结构体字面量字段标签
  不计，with 的 trait 名、参数类型名与裸调用照计，
  self.method() 计方法引用；inspect code 收 .tact，
  旧拒绝守卫改 .noir（39 文件随 src 笔）。docs/
  code-graph.md 同步（与 tests 同笔）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch414-code-graph-tact.test.ts
  10 项（定义与导出/导入边/引用口径/变体/多行签名/
  注释与字符串不误报/导入变体/同行 contract 体/
  同名按 contract 区分与状态往返/拒绝与 inspect
  收 .tact）。tsc --noEmit 0 错；新守卫与
  batch412/341 同跑 29/29；全量（TMPDIR 清空、
  --parallel=2）8877 pass / 4 skip / 1 fail（8882 项，
  904 文件，72310 expect）：基线第 413 批 8868 pass，
  本批 +10 新守卫，1 失败为 delegateParallel 时序
  抖动、单跑 21/21 转绿，零断言失败。残余：跨语言
  其余（Noir 等）与各语言本地文件解析；Tact 的
  @stdlib 包映射解析本地文件、字段/存储变量定义
  登记、参数/局部变量同名遮蔽、成员调用引用未做；
  Cairo/Move/Solidity/F# 既有残余不变；电子表格数组
  公式/数组运算与溢出/外部链接、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、
  MODE.MULT/FREQUENCY/TREND·GROWTH·LINEST·LOGEST/
  RANDARRAY（数组结果）、数组常量逐元素错误值、
  colorFilter/iconFilter 与日期类 dynamicFilter 筛选
  重算、筛选列含 SUBTOTAL 时迭代重算未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 415 批（2026-12-20，本地 commit，未推）：电子表格
  数组运算——换残余面（414 批为代码图谱 Tact），413/414
  批残余「数组运算与溢出」中数组运算未做，此前
  SUM({1,2}*{3,4}) 明示 #VALUE!。现二元/一元运算符
  （四则/幂/百分/拼接/比较）对数组常量/区域/结构化
  引用/交集/定义名逐元素运算，标量与单行/单列广播
  （{1;2}+{10,20} 得 2×2，SUMPRODUCT(--(B1:B3>2)) 与
  SUMPRODUCT((B1:B3>2)*B1:B3) 一类经典写法照算），
  尺寸对不上的位置同 Excel 回 #N/A（整组传播，未做
  逐元素错误值，同数组常量错误元素口径）；结果保留
  行列尺寸供 INDEX/VLOOKUP/COUNTIF/SUMPRODUCT/成对
  统计/CHISQ.TEST 对齐，SUMIF 求和区为运算结果时自
  左上角锚定、超出按空格，聚合类扁平收集，定义名可
  指向数组运算表达式（区域*2 一类），结构化引用本行
  单格仍按标量计（Table[@列]+1 回标量）。整列/整行
  概念尺寸过大、数组运算明示 #VALUE! 不按已用范围
  猜；每侧只求值一次（RAND 不重复抽取）。docs/
  office.md 同步（与 tests 同笔）；batch413 旧守卫数组
  运算断言随 src 笔同步、batch365 定义名区域运算守卫
  全量抓出后同步新口径。工具数仍 66，未动 desktop/，
  文案无 angel。新守卫
  tests/node/test-batch415-sheet-array-arith.test.ts
  10 项（四则/幂/百分/一元、广播、区域比较计数、拼接、
  尺寸对齐、定义名、#N/A 与错误整组、整列/整行与标量
  结果、结构化引用、xlsx 接线）。tsc --noEmit 0 错；
  新守卫与 batch413/411/401 同跑 40/40；全量（TMPDIR
  清空、--parallel=2）8887 pass / 4 skip / 1 fail
  （8892 项，905 文件，72369 expect）：基线第 414 批
  8877 pass，本批 +10 新守卫，1 失败为 batch365 旧
  守卫口径、同步后与新守卫同跑 20/20 转绿，零功能
  断言失败。残余：跨语言其余（Noir 等）与各语言本地
  文件解析；Tact/Cairo/Move/Solidity/F# 既有残余不变；
  电子表格函数数组参数（IF 条件为数组等）/溢出/外部
  链接、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、MODE.MULT/FREQUENCY/TREND·
  GROWTH·LINEST·LOGEST/RANDARRAY（数组结果）、数组
  常量与运算逐元素错误值、colorFilter/iconFilter 与
  日期类 dynamicFilter 筛选重算、筛选列含 SUBTOTAL
  时迭代重算未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假表守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 416 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十一步 Noir——换残余面（415 批为电子表格
  数组运算），414/415 批残余「跨语言其余（Noir 等）」，
  `.nr` 此前明示拒绝。现 mod（class）/struct（class）/
  trait（interface）/impl 目标类型（class）/fn
  （function，trait/impl 内 method，pub/unconstrained/
  comptime 修饰同收）/global（const）/type 登记，同名
  同 kind 按所属 module/trait/impl 区分、只登记首个
  （trait 签名与 impl 实现同名方法都登记，不同 module
  同名 fn 都登记）；导出认 pub（trait 内方法认所属
  trait 的 pub，impl 内方法认自身 pub），字段/局部
  变量/参数不冒充定义（花括号上下文栈区分 module/
  类型/trait/impl/函数体），多行签名累积解析、定义
  行号记签名首行，属性 #[...] 先剥。use
  crate::helper::{assist as help}; / use dep::std;
  （清单可跨行、嵌套花括号）登记导入边，pub use 为
  再导出；无 Nargo 包/模块目录映射不猜本地文件
  （external、resolvedFile 为 null）。注释/字符串整段
  剥离不误报；成员 v.render()、结构体字面量字段标签
  与属性名不计，限定段与类型名照计，self.render()
  计方法引用；inspect code 收 .nr，旧拒绝守卫改 .vy
  （40 文件随 src 笔）。docs/code-graph.md 同步（与
  tests 同笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫 tests/node/test-batch416-code-graph-
  noir.test.ts 10 项（定义与导出/导入边/引用口径/变体/
  多行签名/注释与字符串不误报/导入变体/同行 module
  体/同名按 module 区分与状态往返/拒绝与 inspect
  收 .nr）。tsc --noEmit 0 错；新守卫与 batch414/412
  同跑 30/30；全量（TMPDIR 清空、--parallel=2）8897
  pass / 4 skip / 1 fail（8902 项，906 文件，72434
  expect）：基线第 415 批 8887 pass，本批 +10 新守卫，
  1 失败为 delegateParallel 时序抖动、单跑三轮 21/21
  转绿，零断言失败。残余：跨语言其余（Vyper 等）与
  各语言本地文件解析；Noir 的 Nargo 包/模块目录映射
  解析本地文件、字段定义登记、参数/局部变量同名
  遮蔽、成员调用引用未做；Tact/Cairo/Move/Solidity/
  F# 既有残余不变；电子表格函数数组参数（IF 条件为
  数组等）/溢出/外部链接、TEXT 条件段无 else 回退
  不猜、表外区域码、定义名相对引用偏移、MODE.MULT/
  FREQUENCY/TREND·GROWTH·LINEST·LOGEST/RANDARRAY
  （数组结果）、数组常量与运算逐元素错误值、
  colorFilter/iconFilter 与日期类 dynamicFilter 筛选
  重算、筛选列含 SUBTOTAL 时迭代重算未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 417 批（2026-12-20，本地 commit，未推）：电子表格
  数组结果/数组参数函数——换残余面（416 批为代码图谱
  Noir），415/416 批残余「函数数组参数（IF 条件为数组
  等）、MODE.MULT/FREQUENCY/RANDARRAY 数组结果」未做，
  此前全回 #NAME? 或标量口径。现 MODE.MULT 并列众数按
  首次出现序竖向回（无重复 #N/A）、FREQUENCY 结果比
  bins 多一格数大于最后 bin 者（bins 按给定序逐段数、
  未排序不替排序）、RANDARRAY 认行/列/min/max/整数五
  参（随机源同第 411 批注入点，行列或区间不合明示
  #VALUE!，随机源回界外 #NUM!）、IF 条件为数组时逐
  元素选分支（三方广播、尺寸对不上 #N/A 整组传播，
  标量条件只求选中分支惰性不变、分支为数组回网格）。
  结果保留行列尺寸供 INDEX/VLOOKUP/条件聚合/
  SUMPRODUCT/成对统计/CHISQ.TEST 对齐（探针抓出后三
  处形状清单同步认 call），聚合类扁平收集，定义名可
  指向数组结果函数，作运算对象逐元素照算，TYPE 回
  64、ISREF 回 FALSE；裸公式格无溢出口径明示 #VALUE!
  （同数组常量）。docs/office.md 同步（与 tests 同笔）；
  batch373/375/383 旧守卫不支持断言随 src 笔同步新口径。
  工具数仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch417-sheet-array-functions.test.ts
  10 项（MODE.MULT 序与 INDEX/无重复与裸格/FREQUENCY
  分段与未排序 bins/RANDARRAY 注入源与参数域/IF 数组
  条件与标量惰性/运算对象与定义名与条件聚合对齐/xlsx
  接线）。tsc --noEmit 0 错；新守卫与 batch415/373/375/
  383 同跑 50/50；全量（TMPDIR 清空、--parallel=2）
  8908 pass / 4 skip / 0 fail（8912 项，907 文件，
  72489 expect）：基线第 416 批 8897 pass，本批 +10 新
  守卫 + 上批 1 失败转绿，零断言失败。残余：跨语言其余
  （Vyper 等）与各语言本地文件解析；Noir/Tact/Cairo/
  Move/Solidity/F# 既有残余不变；电子表格溢出/外部
  链接、TEXT 条件段无 else 回退不猜、表外区域码、定义
  名相对引用偏移、TREND·GROWTH·LINEST·LOGEST（数组
  结果）、数组常量与运算逐元素错误值、colorFilter/
  iconFilter 与日期类 dynamicFilter 筛选重算、筛选列含
  SUBTOTAL 时迭代重算未做；二十一栏以上与跨页栏续排、
  字形长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假表守卫 10
  项）；同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 418 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十二步 Vyper——换残余面（417 批为电子表格
  数组函数），416/417 批残余「跨语言其余（Vyper 等）」，
  `.vy` 此前明示拒绝。现顶层 def（function，导出认
  @external/@deploy 装饰器，@internal/无装饰器不导出）/
  struct/event（class）/interface（interface，内缩进
  def 按 method 全导出，ABI 入口）/enum/flag（enum）/
  NAME: constant(...)（const，不进 ABI 不导出）登记，
  同名同 kind 按所属 interface 区分、只登记首个；字段/
  事件字段/枚举成员/状态变量/局部变量/参数不冒充定义
  （缩进上下文区分 interface/类型块/函数体），多行 def
  签名累积解析、定义行号记签名首行。from . import
  helper/from .helper import assist as help（清单可跨
  行括号）相对导入按本文件目录解析候选 .vy，from
  vyper.interfaces import ERC20 一类裸模块无包映射不猜
  本地文件（external、resolvedFile 为 null）。# 注释、
  字符串整段剥离不误报；字段标签/成员 w.amount/状态
  变量名不计，类型名与裸调用照计，self.method() 计
  方法引用，exports:/initializes: 的模块名照计；
  inspect code 收 .vy，旧拒绝守卫改 .fe。
  docs/code-graph.md 同步（与 tests 同笔）。工具数仍
  66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch418-code-graph-vyper.test.ts
  10 项（定义与导出/导入边/引用口径/变体/多行签名/
  注释与字符串不误报/导入变体/exports 引用/同名按
  interface 区分与状态往返/拒绝与 inspect 收 .vy）。
  tsc --noEmit 0 错；新守卫 10/10；全量（TMPDIR 清空、
  --parallel=2）8917 pass / 4 skip / 1 fail（8922 项，
  908 文件，72557 expect）：基线第 417 批 8908 pass，
  本批 +10 新守卫，1 失败为 computer-shell 时序抖动、
  单跑 18/18 转绿，零断言失败。残余：跨语言其余
  （Fe 等）与各语言本地文件解析；Vyper 的包映射解析
  本地文件、字段/成员定义登记、参数/局部变量同名遮蔽、
  成员调用引用未做；Noir/Tact/Cairo/Move/Solidity/F#
  既有残余不变；电子表格溢出/外部链接、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  TREND·GROWTH·LINEST·LOGEST（数组结果）、数组常量与
  运算逐元素错误值、colorFilter/iconFilter 与日期类
  dynamicFilter 筛选重算、筛选列含 SUBTOTAL 时迭代
  重算未做；二十一栏以上与跨页栏续排、字形长尾、假
  长度定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、空
  密码自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；同步
  版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。
- 第 419 批（2026-12-20，本地 commit，未推）：电子表格
  回归数组函数 TREND/GROWTH/LINEST/LOGEST。换残余面
  （418 批为代码图谱 Vyper），417/418 批残余
  「TREND·GROWTH·LINEST·LOGEST（数组结果）」，此前全回
  #NAME?。现多元最小二乘（正规方程加部分主元高斯消元，
  同步求逆供标准误）：known_y 单列时 known_x 每列一自
  变量、单行时每行一自变量，行列都大于 1 明示
  #VALUE!；known_x 省略（只能尾随省略）按 1..n 序列，
  new_x 省略按 known_x；非数值观测整行忽略（同成对统计
  口径），new_x 非数值 #VALUE!，尺寸不一致 #N/A。
  const 缺省 TRUE、FALSE 强制截距 0（指数 b=1）；
  GROWTH/LOGEST 对 ln y 回归后指数还原，y 非正 #NUM!，
  stats 标准误为 ln 系数口径。LINEST/LOGEST 系数行按
  m_k..m_1、b 序，stats=TRUE 回五行（系数/标准误/r²
  与 se_y/F 与 df/ssreg 与 ssresid，其余位置 Excel 为
  #N/A、逐元素错误值未做回空格，完美拟合 F 同理）。
  自变量共线明示 #NUM! 不做 Excel 共线列剔除；观测数
  少于参数数 #NUM!，stats 自由度不大于 0 #DIV/0!。
  结果保留行列尺寸供 INDEX/条件聚合对齐，聚合扁平收
  集，定义名可指向，作运算对象逐元素照算，裸格无溢出
  明示 #VALUE!。docs/office.md 同步（与 tests 同笔）；
  batch377 旧守卫未知函数样本 TREND 改 FORECAST.ETS
  （随 src 笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch419-sheet-regression-arrays.test.ts
  10 项（单变量/省略 known_x 与单行方向/多元系数序/
  stats 五行/const=FALSE/指数拟合/非数值行忽略/参数域
  报错/运算对象与定义名/xlsx 接线）。tsc --noEmit 0
  错；新守卫与 batch417/377/373 同跑 40/40；全量
  （TMPDIR 清空、--parallel=2）8927 pass / 4 skip /
  1 fail（8932 项，909 文件，72615 expect）：基线第
  418 批 8917 pass，本批 +10 新守卫，1 失败为 batch129
  上传时序抖动、单跑 6/6 转绿，零断言失败。残余：跨
  语言其余（Fe 等）与各语言本地文件解析；Vyper/Noir/
  Tact/Cairo/Move/Solidity/F# 既有残余不变；电子表格
  溢出/外部链接、TEXT 条件段无 else 回退不猜、表外区
  域码、定义名相对引用偏移、数组常量与运算逐元素错误
  值、LINEST 共线列剔除与 stats #N/A 逐元素错误、
  colorFilter/iconFilter 与日期类 dynamicFilter 筛选
  重算、筛选列含 SUBTOTAL 时迭代重算未做；二十一栏以
  上与跨页栏续排、字形长尾、假长度定义/两义候选/试解
  压成本、OCR、异差 xref、XFA 语义、签名密码学、动
  作语义、未 Do 的 Form 段、空密码自动解密、工具/网
  关写面 owner 门、真 Office/WPS 与真 PDF 语料验证未
  做（本地假表守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。发行
  版每批更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 420 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十三步 Fe。换残余面（419 批为电子表格回归
  数组函数），418/419 批残余「跨语言其余（Fe 等）」，
  `.fe` 此前明示拒绝。现 contract（class，内 fn 按
  method）/struct（class）/enum/trait（interface，内
  fn 按 method）/impl 目标类型（class）/fn
  （function）/const/type/mod（class）登记，同名同
  kind 按所属 contract/trait/impl 区分、只登记首个
  （trait 签名与 impl 实现同名方法都登记，不同
  contract 同名 method 都登记）；导出认 pub（trait
  内方法认所属 trait 的 pub，contract/impl 内方法认
  自身 pub），字段/枚举变体/局部变量/参数不冒充定义
  （花括号上下文栈区分 module/类型/trait/impl/函数
  体），多行签名累积解析、定义行号记签名首行，属性
  `#[...]` 先剥（与 Noir 共用扫描分支，关键字集与
  contract/enum/const 口径按语言分）。`use
  helper::{assist as help, Vault};`（清单可跨行、嵌套
  花括号）登记导入边，`pub use` 为再导出；无包/模块
  目录映射不猜本地文件（external、resolvedFile 为
  null）。注释/字符串整段剥离不误报；成员
  `w.amount`、结构体字面量字段标签与属性名不计，限
  定段与类型名照计，`self.render()` 计方法引用；
  `inspect code` 收 `.fe`，旧拒绝守卫改 `.huff`（42
  文件随 src 笔）。docs/code-graph.md 同步（与 tests
  同笔）。工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/test-batch420-code-graph-fe.test.ts
  10 项（定义与导出/导入边/引用口径/变体/多行签名/
  注释与字符串不误报/导入变体/同行 contract 体/同名
  按 contract 区分与状态往返/拒绝与 inspect 收
  `.fe`）。tsc --noEmit 0 错；新守卫与 batch418/416
  同跑 30/30；全量（TMPDIR 清空、--parallel=2）8936
  pass / 4 skip / 2 fail（8942 项，910 文件，72670
  expect）：基线第 419 批 8927 pass，本批 +10 新守卫
  +上批 1 失败转绿，2 失败为 batch83 pin-eol 与
  computer-shell 时序抖动、单跑 24/24 转绿，零断言失
  败。残余：跨语言其余（Huff 等）与各语言本地文件解
  析；Fe 的包/模块目录映射解析本地文件、字段/枚举变
  体定义登记、参数/局部变量同名遮蔽、成员调用引用未
  做；Vyper/Noir/Tact/Cairo/Move/Solidity/F# 既有残
  余不变；电子表格溢出/外部链接、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、数组常
  量与运算逐元素错误值、LINEST 共线列剔除与 stats
  #N/A 逐元素错误、colorFilter/iconFilter 与日期类
  dynamicFilter 筛选重算、筛选列含 SUBTOTAL 时迭代
  重算未做；二十一栏以上与跨页栏续排、字形长尾、假
  长度定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、空
  密码自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；同步
  版不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。
- 第 421 批（2026-12-20，本地
  commit，未推）：电子表格 dynamicFilter
  日期类筛选重算。换残余面（420 批为代码图谱
  Fe），409/420 批残余「日期类 dynamicFilter
  筛选重算」，此前整段退回 hidden 口径。现认
  today/yesterday/tomorrow、thisWeek/lastWeek/nextWeek（周日起算）、thisMonth/lastMonth/nextMonth、thisQuarter/lastQuarter/nextQuarter、thisYear/lastYear/nextYear、yearToDate（本年
  1 月 1
  日至今日）、Q1–Q4/M1–M12（只认季度/月份、不限年份，同
  Excel）；锚点为求值时钟
  SheetEvalOptions.now
  注入点（缺省系统本地日期，第 411
  批口径），只比日期部分、时刻不计，非数值格不通过，公式格按初步求值值判、多列取与、表格
  autoFilter
  同口径。colorFilter/iconFilter 与未知
  type 整段退回 hidden
  口径不猜。docs/office.md 同步（与 tests
  同笔）；batch409 旧守卫 today 断言随 src
  笔同步新口径。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch421-sheet-dynamic-date-filter.test.ts
  10 项（注入时钟 2026-12-20
  周日：today/yesterday/tomorrow、周/月/季/年、yearToDate、Q/M
  不限年份、未知 type 退回、多列取与、hidden
  过期）。tsc --noEmit 0 错；新守卫与 batch409
  同跑 20/20；全量（TMPDIR
  清空、--parallel=2）8947 pass / 4 skip
  / 1 fail（8952 项，911 文件，72727
  expect）：基线第 420 批 8936 pass，本批 +10
  新守卫 +上批 1 失败转绿，1 失败为
  computer-shell 时序抖动、单跑 18/18
  转绿，零断言失败。残余：跨语言其余（Huff
  等）与各语言本地文件解析；Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F#
  既有残余不变；电子表格溢出/外部链接、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、数组常量与运算逐元素错误值、LINEST
  共线列剔除与 stats #N/A
  逐元素错误、colorFilter/iconFilter
  筛选重算、筛选列含 SUBTOTAL
  时迭代重算未做；二十一栏以上与跨页栏续排、字形长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假表守卫 10
  项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch
  版，本批不升版、不打 tag）。
- 第 422 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十四步 Huff。换残余面（421 批为电子表格
  dynamicFilter 日期类筛选重算），420/421 批残余
  「跨语言其余（Huff 等）」，`.huff` 此前明示拒绝。
  现 `#define macro`/`fn`（function，MAIN/CONSTRUCTOR
  入口导出、其余宏不导出）/`constant`（const）/
  `table`/`jumptable`/`jumptable__packed`（const）/
  `function`（function，ABI 导出）/`event`/`error`
  （class，ABI 导出）登记，同名同 kind 只登记首个；
  宏体内标签不登记定义，宏实参名/ABI 参数名不算
  引用（签名段标识符整段跳过，同行宏体在 { 之后
  照计），多行签名累积解析、定义行号记签名首行。
  `#include "./helper.huff"` 整文件导入、无名字清单，
  相对路径按本文件目录解析候选，裸路径与
  `@scope/...` 一类 remapping 路径无映射不猜本地
  文件（external、resolvedFile 为 null）。注释/字符串
  整段剥离不误报；标签定义行、操作码与内建名不计，
  宏调用 `NAME(...)`、常量 `[NAME]`、
  `__FUNC_SIG(name)` 参数名照计；`inspect code` 收
  `.huff`，旧拒绝守卫改 `.yul`（43 文件随 src 笔）。
  docs/code-graph.md 同步（与 tests 同笔）。工具数仍
  66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch422-code-graph-huff.test.ts
  10 项（定义与导出/导入边/引用口径/变体/多行签名/
  注释与字符串不误报/导入变体/同行宏体/谁调用谁与
  状态往返/拒绝与 inspect 收 `.huff`）。tsc
  --noEmit 0 错；新守卫 10/10；全量（TMPDIR 清空、
  --parallel=2）8958 pass / 4 skip / 0 fail（8962
  项，912 文件，72775 expect）：基线第 421 批 8947
  pass，本批 +10 新守卫 +上批 1 失败转绿，零断言
  失败。残余：跨语言其余（Yul 等）与各语言本地文件
  解析；Huff 的 remapping/包映射解析本地文件、标签
  定义登记、宏实参同名遮蔽未做；Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；电子表格溢出/
  外部链接、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、数组常量与运算逐元素错误值、
  LINEST 共线列剔除与 stats #N/A 逐元素错误、
  colorFilter/iconFilter 筛选重算、筛选列含
  SUBTOTAL 时迭代重算未做；二十一栏以上与跨页栏续
  排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。
- 第 423 批（2026-12-20，本地 commit，未推）：电子表格
  colorFilter 筛选重算。换残余面（422 批为代码图谱
  Huff），409/421/422 批残余 colorFilter
  此前整段退回 hidden 口径。现按 dxfId 指向
  styles.xml dxfs 的填充色（cellColor
  缺省）或字体色（cellColor=0），与格的直接样式颜色比对：格 s
  优先、行 s（须 customFormat=1）次之、列 style
  兜底，经 cellXfs 的 fill/font 取色（solid 填充取
  fgColor、图案填充取 bgColor，dxf 填充取
  bgColor，未设字体色按
  auto）；颜色规格（rgb/theme+tint/indexed/auto）须全等才算同色。dxf
  定位不到、无对应颜色或无 styles.xml 时整段退回 hidden
  口径；多列条件取与，表格 autoFilter
  同口径，evaluateXlsxBuffer/pivotXlsxBuffer
  都先重算再正式求值。docs/office.md 同步（与 tests
  同笔）；batch409 旧守卫 colorFilter 注释同步新口径（无
  styles 仍退回、断言不变）。工具数仍 66，未动
  desktop/，文案无 angel。新守卫
  tests/node/test-batch423-sheet-color-filter.test.ts
  10 项（填充色与手工隐藏分开/字体色/theme 与 tint/图案
  bgColor/格行列样式优先级/退回口径/字体 auto/多列取与/表格
  autoFilter/indexed 与 rgb 大小写）。tsc
  --noEmit 0 错；新守卫与 batch409/421 同跑
  30/30；全量（TMPDIR 清空、--parallel=2）8967
  pass / 4 skip / 1 fail（8972 项，913
  文件，72810 expect）：基线第 422 批 8958
  pass，本批 +10 新守卫，1 失败为 delegateParallel
  时序抖动、单跑 21/21 转绿，零断言失败。残余：跨语言其余（Yul
  等）与各语言本地文件解析；Huff/Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F#
  既有残余不变；电子表格溢出/外部链接、TEXT 条件段无 else
  回退不猜、表外区域码、定义名相对引用偏移、数组常量与运算逐元素错误值、LINEST
  共线列剔除与 stats #N/A 逐元素错误、iconFilter
  筛选重算、colorFilter 的主题色板解析（theme 与等值 rgb
  互认）与条件格式/表格样式显示色、筛选列含 SUBTOTAL
  时迭代重算未做；二十一栏以上与跨页栏续排、字形长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地手工拼 xlsx 守卫 10
  项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent CI
  绿后升 patch 版，本批不升版、不打 tag）。
- 第 424 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十五步 Yul。换残余面（423 批为电子表格
  colorFilter 筛选重算），422/423 批残余「跨语言
  其余（Yul 等）」，`.yul` 此前明示拒绝。现
  object "Name"（class，顶层导出、嵌套不导出）/
  function（function，不导出）/data "name"（const，
  不导出）登记，同名同 kind 按所属 object 区分、
  只登记首个（不同 object 同名 function 都登记）；
  let 变量/参数/返回值不冒充定义，多行 function
  签名累积到 { 为止、定义行号记签名首行，签名段
  标识符不算引用。无导入机制，不登记导入边。注释/
  字符串（含 hex"..."）整段剥离不误报；函数调用
  name(...) 与 datasize/dataoffset("Name") 的
  object/data 名照计引用，关键字/EVM 内建名不计；
  inspect code 收 .yul，旧拒绝守卫改 .sv（44 文件
  随 src 笔）。docs/code-graph.md 同步（与 tests
  同笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch424-code-graph-yul.test.ts
  10 项（定义与导出/引用/变体/多行签名/注释与字符串
  不误报/控制流与内建/同行 object 体/data 名引用/
  谁调用谁与状态往返/拒绝与 inspect 收 .yul）。tsc
  --noEmit 0 错；新守卫与 batch422/341 同跑
  29/29；全量（TMPDIR 清空、--parallel=2）8978
  pass / 4 skip / 0 fail（8982 项，914
  文件，72850 expect）：基线第 423 批 8967
  pass，本批 +10 新守卫、上批 1 失败转绿，零断言
  失败。残余：跨语言其余（SystemVerilog 等）与各
  语言本地文件解析；Yul 的参数/局部变量同名遮蔽、
  成员式标识符细节未做；Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；电子表格溢出/
  外部链接、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、数组常量与运算逐元素错误值、
  LINEST 共线列剔除与 stats #N/A 逐元素错误、
  iconFilter 筛选重算、colorFilter 的主题色板解析
  （theme 与等值 rgb 互认）与条件格式/表格样式显示
  色、筛选列含 SUBTOTAL 时迭代重算未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义候选/
  试解压成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。
- 第 425 批（2026-12-20，本地 commit，未推）：电子表格
  iconFilter 筛选重算。换残余面（424 批为代码图谱
  Yul），423/424 批残余。现按同表条件格式 iconSet
  规则（iconSet 名相同、sqref 覆盖筛选列，整列/整行
  sqref 同认）算每格显示图标：cfvo 阈值认
  num/percent/percentile/min/max（percent 按规则区
  数值 min–max 折算，percentile 按 PERCENTILE.INC
  线性插值，规则区含筛选区外数值照参与折算），值
  落入档位（低于首阈值按首档、等值进高档）即图标
  序，reverse=1 时序反转；非数值/空格/规则区外格
  无图标不通过，多列取与，表格 autoFilter 同口径。
  无匹配规则、同名多条、cfvo 个数与图标数不合、
  formula 阈值、自定义 cfIcon、iconId 越界/未知集
  整段退回 hidden 口径不猜。docs/office.md 同步
  （与 tests 同笔）；batch423 旧守卫 iconFilter 文案
  随 src 笔同步（无规则仍退回、断言不变）。工具数
  仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch425-sheet-icon-filter.test.ts
  10 项手工拼 xlsx（percent 分档与 hidden 过期、num
  边界、reverse、percentile、min/max 与 5 图标集、
  非数值/区外、退回口径、规则区外数值折算、多列
  取与、表格 autoFilter）。tsc --noEmit 0 错；新
  守卫与 batch423/421/409 同跑 40/40；全量
  （TMPDIR 清空、--parallel=2）8987 pass / 4 skip /
  1 fail（8992 项，915 文件，72875 expect）：基线
  第 424 批 8978 pass，本批 +10 新守卫，1 失败为
  bot-runner 串行时序抖动、单跑 13/13 转绿，零断言
  失败。残余：跨语言其余（SystemVerilog 等）与各
  语言本地文件解析；Yul/Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；电子表格溢出/
  外部链接、TEXT 条件段无 else 回退不猜、表外区域码、
  定义名相对引用偏移、数组常量与运算逐元素错误值、
  LINEST 共线列剔除与 stats #N/A 逐元素错误、
  colorFilter 的主题色板解析（theme 与等值 rgb
  互认）与条件格式/表格样式显示色、iconFilter 的
  formula 阈值与自定义 cfIcon、筛选列含 SUBTOTAL
  时迭代重算未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除 100755
  文件。发行版每批更新（parent CI 绿后升 patch 版，
  本批不升版、不打 tag）。
- 第 426 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十六步 SystemVerilog。换残余面（425 批为
  电子表格 iconFilter 筛选重算），424/425 批残余
  「跨语言其余（SystemVerilog 等）」，`.sv` 此前明示
  拒绝。现 module/macromodule/interface/program/
  package/checker/primitive/config/class（含 interface
  class）/covergroup/clocking（class）、function/task
  （class 内 method，其余 function）、typedef（enum 按
  enum、struct/union/class 按 class、其余 type）、
  parameter/localparam（const，parameter type 按
  type）、`define 宏（函数式 function、对象式
  const）、constraint（method）、property/sequence
  （function）登记，同名同 kind 按所属作用域路径
  区分、只登记首个。顶层与 package 内定义导出，
  class 成员除 local/protected 外导出，module/
  interface/program 内 function/task/typedef 不导出，
  parameter 导出、localparam 只在 package/顶层导出。
  字段/端口/变量/枚举成员不冒充定义（关键字块栈区分
  作用域），function/task/typedef 签名可跨行累积、
  定义行号记签名首行，签名段标识符不算引用。import
  pkg::name 与模块头 import 登记导入边（通配不登记
  本地名，无包映射 external、resolvedFile 为 null），
  `include 相对路径按本文件目录解析候选、裸路径
  external。注释/字符串整段剥离不误报（反引号宏前缀
  与基于字面量单引号不按模板/字符字面量剥）；模块
  例化 submod u1(...) 计调用，pkg::name 两段照计，
  命名端口名、标签名、基于字面量尾段、属性
  (* ... *) 内名不计；inspect code 收 .sv，旧拒绝
  守卫改 .vhd（45 文件随 src 笔）。docs/code-graph.md
  同步（与 tests 同笔）。工具数仍 66，未动 desktop/，
  文案无 angel。新守卫
  tests/node/test-batch426-code-graph-systemverilog.test.ts
  10 项（定义与导出/引用与例化/import 与 include/
  多行签名与 typedef/注释字符串字面量/interface
  class 与 extern/同名按作用域/task 与 covergroup/
  谁调用谁与状态往返/拒绝与 inspect 收 .sv）。tsc
  --noEmit 0 错；新守卫与 batch424/341 同跑 29/29；
  全量（TMPDIR 清空、--parallel=2）8997 pass /
  4 skip / 1 fail（9002 项，916 文件，72924
  expect）：基线第 425 批 8987 pass，本批 +10 新
  守卫，1 失败为 delegateParallel 时序抖动、单跑
  21/21 转绿，零断言失败。残余：跨语言其余（VHDL
  等）与各语言本地文件解析；SystemVerilog 的包映射
  解析本地文件、参数/局部变量同名遮蔽、成员调用引用
  （obj.method() 成员名不计）；Yul/Huff/Fe/Vyper/
  Noir/Tact/Cairo/Move/Solidity/F# 既有残余不变；
  电子表格溢出/外部链接、TEXT 条件段无 else 回退不
  猜、表外区域码、定义名相对引用偏移、数组常量与
  运算逐元素错误值、LINEST 共线列剔除与 stats #N/A
  逐元素错误、colorFilter 主题色板解析与条件格式/
  表格样式显示色、iconFilter 的 formula 阈值与自定义
  cfIcon、筛选列含 SUBTOTAL 时迭代重算未做；二十一
  栏以上与跨页栏续排、字形长尾、假长度定义/两义
  候选/试解压成本、OCR、异差 xref、XFA 语义、签名
  密码学、动作语义、未 Do 的 Form 段、空密码自动
  解密、工具/网关写面 owner 门、真 Office/WPS 与真
  PDF 语料验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后升
  patch 版，本批不升版、不打 tag）。
- 第 427 批（2026-12-20，本地 commit，未推）：电子表格
  colorFilter 主题色板解析。换残余面（426 批为代码图谱
  SystemVerilog），423/425/426 批残余「colorFilter
  主题色板解析（theme 与等值 rgb 互认）」。现解析
  xl/theme/theme1.xml（缺则 xl/theme 下首个 xml）的
  clrScheme：theme 索引 0=lt1、1=dk1、2=lt2、3=dk2、
  4–9=accent1–6、10=hlink、11=folHlink（书写序 dk1
  在 lt1 前，不按书写序对号），每色认 srgbClr 的 val
  或 sysClr 的 lastClr；theme 颜色按色板色加 tint
  （HSL 亮度折算，正值向白 L'=L(1-tint)+tint、负值
  向黑 L'=L(1+tint)，通道四舍五入，同 Excel 色板值：
  accent1 4472C4 tint0.4=8FAADC、-0.5=203864）换算
  成 rgb 再与 dxf/格直接样式比对，theme 与等值 rgb
  互认，6 位 rgb 补 FF 透明度。无主题文件、无
  clrScheme 或索引不在色板内时仍按 theme 规格全等
  比对，不猜；indexed/auto 口径不变，条件格式与
  表格样式显示色仍不算。docs/office.md 同步（与
  tests 同笔）。工具数仍 66，未动 desktop/，文案无
  angel。新守卫
  tests/node/test-batch427-sheet-color-theme.test.ts
  10 项（theme 格对 rgb dxf/rgb 格对 theme dxf/tint
  正负折算/lt1·dk1 映射与 sysClr/无主题文件退回/
  残缺色板板内换算板外退回/字体色互认/纯色 tint 与
  6 位 rgb/表格 autoFilter）。tsc --noEmit 0 错；
  新守卫与 batch423/425 同跑 30/30；全量（TMPDIR
  清空、--parallel=2）9006 pass / 4 skip / 2 fail
  （9012 项，917 文件，72973 expect）：基线第 426
  批 8997 pass，本批 +10 新守卫，2 失败为
  delegateParallel 与 batch129 上传时序抖动、单跑
  27/27 转绿，零断言失败。残余：跨语言其余（VHDL
  等）与各语言本地文件解析；SystemVerilog/Yul/Huff/
  Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F# 既有
  残余不变；电子表格溢出/外部链接、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  数组常量与运算逐元素错误值、LINEST 共线列剔除与
  stats #N/A 逐元素错误、colorFilter 的条件格式/
  表格样式显示色与 indexed 色板互认、iconFilter 的
  formula 阈值与自定义 cfIcon、筛选列含 SUBTOTAL
  时迭代重算未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地手工拼
  xlsx 守卫 10 项）；同步版不删、代理 fail-closed
  默认不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 428 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十七步 VHDL。换残余面（427 批为电子表格
  colorFilter 主题色板解析），426/427 批残余「跨语言
  其余（VHDL 等）」，`.vhd`/`.vhdl` 此前明示拒绝。现
  entity/package/context/configuration（class，导出）、
  architecture/package body（class，不导出）、component
  （class，package 内导出）、function/procedure
  （protected 内 method，package 内声明导出）、type
  （枚举 enum、record/protected class、其余 type）/
  subtype（type）、constant/alias/attribute 声明
  （const，package 内导出）登记，同名同 kind 按所属
  作用域路径区分、只登记首个，名字大小写不敏感、
  引用归一到定义名。信号/变量/端口/generic 参数/
  记录字段/枚举字面量不冒充定义（关键字块栈区分
  声明区与语句区），声明签名可跨行累积、定义行号记
  签名首行，参数名/端口名/标签名/命名关联名/属性名
  不算引用。use lib.pkg.name 与 context lib.ctx 引用
  登记导入边（all 不登记本地名，无库映射 external、
  resolvedFile 为 null），library 子句只跳行。`--` 与
  `/* */` 注释、字符串、字符与位串字面量整段剥离
  不误报；选中名 lib.pkg.name 各段照计，例化
  label : entity work.counter 计调用；inspect code
  收 .vhd/.vhdl，旧拒绝守卫改 .ada（46 文件随 src
  笔）。docs/code-graph.md 同步（与 tests 同笔）。
  工具数仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch428-code-graph-vhdl.test.ts
  10 项（定义与导出/引用与例化/大小写不敏感/use 与
  context/多行签名/注释字符串字面量/protected 与
  generate/同名按作用域/谁调用谁与状态往返/拒绝与
  inspect 收 .vhd·.vhdl）。tsc --noEmit 0 错；新守卫
  与 batch426/341 同跑 29/29；全量（TMPDIR 清空、
  --parallel=2）9017 pass / 4 skip / 1 fail（9022
  项，918 文件，73034 expect）：基线第 427 批 9006
  pass，本批 +10 新守卫，1 失败为 batch129 上传
  时序抖动、单跑 6/6 转绿，零断言失败。残余：跨
  语言其余（Ada 等）与各语言本地文件解析；VHDL 的
  库映射解析本地文件、子程序重载区分、枚举字面量
  定义登记、参数/局部变量同名遮蔽、记录字段访问
  引用细节；SystemVerilog/Yul/Huff/Fe/Vyper/Noir/
  Tact/Cairo/Move/Solidity/F# 既有残余不变；电子
  表格溢出/外部链接、TEXT 条件段无 else 回退不猜、
  表外区域码、定义名相对引用偏移、数组常量与运算
  逐元素错误值、LINEST 共线列剔除与 stats #N/A
  逐元素错误、colorFilter 条件格式/表格样式显示色
  与 indexed 色板互认、iconFilter 的 formula 阈值与
  自定义 cfIcon、筛选列含 SUBTOTAL 时迭代重算未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 429 批（2026-12-20，本地 commit，未推）：电子
  表格 colorFilter indexed 色板互认。换残余面（428
  批为代码图谱 VHDL），423/427/428 批残余「indexed
  色板互认」，此前 indexed 只按规格全等、与等值 rgb
  不互认。现 indexed 0–63 按 ECMA 默认色板换算 rgb
  （0–7 系统段缺省与 8–15 相同），styles.xml 的
  colors/indexedColors 按书写序逐项覆盖默认板（短
  清单尾部仍用默认、写坏项用默认），与 rgb/theme
  互认；64/65 系统前景/背景色与越界索引无固定 rgb，
  仍按 indexed 规格全等比对不猜。docs/office.md
  同步（与 tests 同笔）。工具数仍 66，未动 desktop/，
  文案无 angel。新守卫
  tests/node/test-batch429-sheet-color-indexed.test.ts
  10 项（indexed 对 rgb/rgb·theme 对 indexed/色板中段
  与末项/0–7 系统段/64·65 不换算/越界索引/字体色/
  indexedColors 覆盖/短清单尾部默认/表格 autoFilter）。
  tsc --noEmit 0 错；新守卫与 batch423/427/425 同跑
  40/40；全量（TMPDIR 清空、--parallel=2）9028
  pass / 4 skip / 0 fail（9032 项，919 文件，73091
  expect）：基线第 428 批 9017 pass，本批 +10 新
  守卫、上批 1 时序失败转绿，零断言失败。残余：跨
  语言其余（Ada 等）与各语言本地文件解析；VHDL 的
  库映射解析本地文件、子程序重载区分、枚举字面量
  定义登记、参数/局部变量同名遮蔽、记录字段访问
  引用细节；SystemVerilog/Yul/Huff/Fe/Vyper/Noir/
  Tact/Cairo/Move/Solidity/F# 既有残余不变；电子
  表格溢出/外部链接、TEXT 条件段无 else 回退不猜、
  表外区域码、定义名相对引用偏移、数组常量与运算
  逐元素错误值、LINEST 共线列剔除与 stats #N/A
  逐元素错误、colorFilter 条件格式/表格样式显示色、
  iconFilter 的 formula 阈值与自定义 cfIcon、筛选列
  含 SUBTOTAL 时迭代重算未做；二十一栏以上与跨页
  栏续排、字形长尾、假长度定义/两义候选/试解压
  成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地手工拼 xlsx 守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 430 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第四十八步 Ada。换残余面（429 批为电子表格
  colorFilter indexed 色板互认），428/429 批残余
  「跨语言其余（Ada 等）」，`.ads`/`.adb`/`.ada` 此前
  明示拒绝。现 package（class，spec 可见部导出、body
  与 private 部不导出）、procedure/function（protected
  内 method，顶层与 package spec 可见部导出）、entry
  （method）、type（枚举 enum、record/tagged/
  interface/protected/task class、其余 type）/subtype
  （type）、constant/renames（const）、exception
  （class）、task/protected（class）、generic 实例化与
  renames 登记，同名同 kind 按所属作用域路径区分、
  只登记首个（重载不区分），名字大小写不敏感、引用
  归一到定义名。变量/参数/记录组件/枚举字面量/
  generic 形式参数不冒充定义（关键字块栈区分声明区
  与语句区），声明签名可跨行累积、定义行号记签名
  首行，参数名/组件名/标签名/命名关联名/属性名不算
  引用。with/limited with/private with 单元名清单
  （可逗号多项、跨行）登记导入边（本地名登记末段，
  无 GNAT 工程/源码目录映射 external、resolvedFile
  为 null），use/use type 只跳行，aspect 的
  with Pre => 不是 context clause。`--` 注释、字符串、
  字符字面量整段剥离不误报；选中名 Pkg.Name 各段
  照计，裸过程调用 Helper; 计调用；inspect code 收
  .ads/.adb/.ada，旧拒绝守卫改 .f90（47 文件随 src
  笔）。docs/code-graph.md 同步（与 tests 同笔）。
  工具数仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch430-code-graph-ada.test.ts
  10 项（定义与导出/引用与导入/大小写不敏感/with
  多项跨行/task·protected·entry/generic 与实例化·
  renames/注释字符串字面量/多行签名与 child package/
  同名按作用域与 separate 与谁调用谁/拒绝与 inspect
  收 .ads·.adb·.ada）。tsc --noEmit 0 错；新守卫与
  batch428/341 同跑 29/29；全量（TMPDIR 清空、
  --parallel=2）9037 pass / 4 skip / 1 fail（9042
  项，920 文件，73156 expect）：基线第 429 批 9028
  pass，本批 +10 新守卫，1 失败为 batch129 上传
  时序抖动、单跑 6/6 转绿，零断言失败。残余：跨
  语言其余（Fortran 等）与各语言本地文件解析；Ada
  的 GNAT 工程/源码目录映射解析本地文件、子程序
  重载区分、枚举字面量定义登记、参数/局部变量同名
  遮蔽、记录组件访问引用细节；VHDL/SystemVerilog/
  Yul/Huff/Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F#
  既有残余不变；电子表格溢出/外部链接、TEXT 条件段
  无 else 回退不猜、表外区域码、定义名相对引用
  偏移、数组常量与运算逐元素错误值、LINEST 共线列
  剔除与 stats #N/A 逐元素错误、colorFilter 条件
  格式/表格样式显示色、iconFilter 的 formula 阈值与
  自定义 cfIcon、筛选列含 SUBTOTAL 时迭代重算未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。

- 第 431 批（2026-12-20，本地 commit，未推）：电子
  表格 iconFilter formula 阈值与自定义 cfIcon。换
  残余面（430 批为代码图谱 Ada），425/430 批残余
  「iconFilter 的 formula 阈值与自定义 cfIcon」，
  此前整段退回 hidden 口径。现 formula 阈值公式文本
  即以 sqref 覆盖区左上角为锚点写就的引用（相对
  引用已落成具体 A1 坐标），原样放进已用范围外辅助
  格整簿求值（x14 写法公式在 xm:f 子元素），结果须
  数值，错误/非数值整段退回；cfIcon 清单（标准
  iconSet 内或 x14 扩展规则，x14 与标准孪生规则同时
  命中取 x14）逐档给出实际显示图标集与序，筛选条件
  按显示图标比对（基础集图标未显示则无匹配退回），
  reverse 先反转档序再查清单，清单个数与档数不合、
  未知集或图标越界整段退回。docs/office.md 同步
  （与 tests 同笔）；batch425 旧守卫 formula/cfIcon
  退回断言随 src 笔同步新口径（formula 改求值错误
  样本）。工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/
  test-batch431-sheet-icon-formula-custom.test.ts
  10 项（cfIcon 逐档映射/跨集混搭与基础集未显示
  退回/reverse 与 cfIcon/x14 孪生取 x14/formula
  绝对引用/formula 区域函数/formula 相对锚点/
  formula 错误与非数值退回/cfIcon 写坏退回/多列
  取与）。tsc --noEmit 0 错；新守卫与 batch425/423
  同跑 30/30；全量（TMPDIR 清空、--parallel=2）
  9047 pass / 4 skip / 1 fail（9052 项，921 文件，
  73186 expect）：基线第 430 批 9037 pass，本批
  +10 新守卫，1 失败为 batch129 上传时序抖动、
  单跑 6/6 转绿，零断言失败。残余：跨语言其余
  （Fortran 等）与各语言本地文件解析；Ada 的 GNAT
  工程/源码目录映射解析本地文件、子程序重载区分、
  枚举字面量定义登记、参数/局部变量同名遮蔽、记录
  组件访问引用细节；VHDL/SystemVerilog/Yul/Huff/
  Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F# 既有
  残余不变；电子表格溢出/外部链接、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  数组常量与运算逐元素错误值、LINEST 共线列剔除与
  stats #N/A 逐元素错误、colorFilter 条件格式/表格
  样式显示色、iconFilter 的 showValue=0 隐藏图标
  口径与 formula 阈值逐格相对平移、筛选列含
  SUBTOTAL 时迭代重算未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、
  OCR、异差 xref、XFA 语义、签名密码学、动作语义、
  未 Do 的 Form 段、空密码自动解密、工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地手工拼 xlsx 守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、token
  落盘未做。snapshot push 清单排除 100755 文件。
  发行版每批更新（parent CI 绿后升 patch 版，本批
  不升版、不打 tag）。

- 第 432 批（2026-12-20，本地 commit，未推）：代码
  图谱跨语言第四十九步 Fortran。换残余面（431 批为
  电子表格 iconFilter formula 阈值与自定义 cfIcon），
  430/431 批残余「跨语言其余（Fortran 等）」，`.f90`
  此前明示拒绝。现 `.f90`/`.f95`/`.f03`/`.f08` 自由
  格式定义解析 program/module（class，导出）、
  submodule/block data（class，不导出）、subroutine/
  function（pure/elemental/recursive/module 前缀与
  类型前缀同收，module 内认 public/private 可见性
  预扫、顶层外部导出、contains 后内部过程不导出、
  submodule 的 module procedure 实现导出）、type
  派生类型（class，module 内认可见性）、interface
  通用名（interface）、type contains 内 procedure/
  generic 绑定（method，private 属性不导出）、
  parameter 常量（const，module 内认可见性），同名
  同 kind 按所属作用域路径区分、只登记首个（重载
  不区分），名字大小写不敏感、引用归一到定义名。
  变量/参数/组件/enumerator/构造名不冒充定义
  （关键字块栈区分作用域），续行 & 累积签名、定义
  行号记签名首行，参数名/声明名/标签名/命名实参名
  不算引用。use [, intrinsic] :: 模块名 [, only:
  名单] 登记导入边（only 可 local => use-name 改名、
  无 only 不登记本地名，无 .mod/模块目录映射
  external），include 'file' 相对路径解析候选、裸
  路径 external。`!` 注释、单/双引号字符串（双写
  转义）整段剥离不误报；组件 p%x 与成员调用
  p%render() 成员名不计，call helper 裸调用与类型
  构造 point(...) 计调用；`inspect code` 收四扩展名，
  旧拒绝守卫改 `.cob`（48 文件随 src 笔）。工具数仍
  66，未动 desktop/，文案无 angel。新守卫 tests/node/
  test-batch432-code-graph-fortran.test.ts 10 项
  （定义与可见性/导入/内部与外部过程/大小写不敏感/
  abstract 与 submodule/注释字符串成员命名实参/
  续行与 parameter 旧式/use 续行/同名按作用域与
  状态往返/拒绝与 inspect 收四扩展名）。tsc
  --noEmit 0 错；新守卫与 batch430/341 同跑 29/29；
  全量（TMPDIR 清空、--parallel=2）9057 pass /
  4 skip / 1 fail（9062 项，922 文件，73256 expect）：
  基线第 431 批 9047 pass，本批 +10 新守卫，1 失败
  为 batch129 上传时序抖动、单跑 6/6 转绿，零断言
  失败。残余：跨语言其余（COBOL 等）与各语言本地
  文件解析；Fortran 的 .mod/模块目录映射解析本地
  文件、固定格式（.f/.for）解析、子程序重载区分、
  参数/局部变量同名遮蔽、成员调用引用未做；Ada/
  VHDL/SystemVerilog/Yul/Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；电子表格
  溢出/外部链接、TEXT 条件段无 else 回退不猜、表外
  区域码、定义名相对引用偏移、数组常量与运算逐
  元素错误值、LINEST 共线列剔除与 stats #N/A 逐
  元素错误、colorFilter 条件格式/表格样式显示色、
  iconFilter 的 showValue=0 隐藏图标口径与 formula
  阈值逐格相对平移、筛选列含 SUBTOTAL 时迭代重算
  未做；二十一栏以上与跨页栏续排、字形长尾、假长度
  定义/两义候选/试解压成本、OCR、异差 xref、XFA
  语义、签名密码学、动作语义、未 Do 的 Form 段、
  空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打 tag）。

- 第 433 批（2026-12-20，本地 commit，未推）：电子
  表格 colorFilter 条件格式显示色。换残余面（432 批
  为代码图谱 Fortran），423/432 批残余，此前只认
  直接样式、CF 显示色不算。现覆盖筛选列的 CF 规则
  按 priority 合并盖过直接样式（填充/字体各自取最
  高优先级命中规则的 dxf 色，stopIfTrue 截断），
  显示色再与 colorFilter 目标比对。规则认 cellIs
  （公式逐格相对平移、批量辅助格整簿求值，空格按
  0 比）、expression（公式真值）、containsText
  四算子、duplicate/uniqueValues（规则区计数）、
  top10（并列全保留）、aboveAverage（含
  equalAverage/stdDev，总体标准差）、
  contains/notContains Blanks/Errors、timePeriod
  （求值时钟为锚，含 last7Days）。colorScale/
  dataBar 或未知类型规则覆盖筛选列数据区时显示色
  算不出、整段退回 hidden 口径；公式 distinct 超
  10000 同样退回；表格样式显示色仍不算。工具数仍
  66，未动 desktop/，文案无 angel。新守卫 tests/node/
  test-batch433-sheet-color-cf.test.ts 10 项
  （cellIs 盖直接样式/priority 合并/stopIfTrue/
  expression 平移与 between/containsText 四算子/
  duplicate 与 unique/top10/aboveAverage/
  timePeriod 与 blanks·errors/colorScale 退回）。
  tsc --noEmit 0 错；新守卫与 batch423/425/431
  同跑 40/40；全量（TMPDIR 清空、--parallel=2）
  9066 pass / 4 skip / 2 fail（9072 项，923 文件，
  73311 expect）：基线第 432 批 9057 pass，本批
  +10 新守卫，2 失败为 bot-runner 串行与 batch129
  上传时序抖动、单跑 19/19 转绿，零断言失败。
  残余：跨语言其余（COBOL 等）与各语言本地文件
  解析；Fortran/Ada/VHDL/SystemVerilog/Yul/Huff/
  Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F# 既有
  残余不变；电子表格溢出/外部链接、TEXT 条件段无
  else 回退不猜、表外区域码、定义名相对引用偏移、
  数组常量与运算逐元素错误值、LINEST 共线列剔除
  与 stats #N/A 逐元素错误、colorFilter 表格样式
  显示色与 x14 CF 规则、iconFilter 的 showValue=0
  隐藏图标口径与 formula 阈值逐格相对平移、筛选列
  含 SUBTOTAL 时迭代重算未做；二十一栏以上与跨页
  栏续排、字形长尾、假长度定义/两义候选/试解压
  成本、OCR、异差 xref、XFA 语义、签名密码学、
  动作语义、未 Do 的 Form 段、空密码自动解密、
  工具/网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地手工拼 xlsx 守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 434 批（2026-12-20，本地 commit，未推）：代码
  图谱跨语言第五十步 COBOL。换残余面（433 批为电子
  表格 colorFilter 条件格式显示色），432/433 批残余
  「跨语言其余（COBOL 等）」，`.cob` 此前明示拒绝。
  现 `.cob`/`.cbl`/`.cpy` 自由格式定义解析
  PROGRAM-ID（class，顶层导出、嵌套认 COMMON
  导出）、FUNCTION-ID（function，导出）、CLASS-ID
  （class，导出）、INTERFACE-ID（interface，导出）、
  METHOD-ID（method，导出）、ENTRY 入口（function，
  导出）、PROCEDURE DIVISION 内节与段落（function，
  不导出，含 DECLARATIVES 与数字段落名）、01·77
  CONSTANT 与 78 常量（const，不导出）、01 TYPEDEF
  （type，不导出），同名同 kind 按所属单元作用域
  路径区分、只登记首个，名字大小写不敏感、连字符名
  整段认、引用归一到定义名。数据项/文件/条件名不
  冒充定义（声明名不算引用），PROCEDURE DIVISION
  USING 参数名不算引用。COPY copybook [IN|OF
  library] [REPLACING ...] 登记导入边（可跨行到
  句点，裸名与库名无 copybook 搜索路径映射
  external、resolvedFile 为 null），COPY "path"
  相对路径按本文件目录解析候选。`*>` 浮动注释、
  固定格式第 7 列 *·/ 注释行、单/双引号字符串
  （双写转义）整段剥离不误报；PERFORM 段落（含
  THRU 与 OF/IN 限定）、GO TO 段落、CALL 标识符
  与 CALL/CANCEL "程序名" 计调用，被调程序名纳入
  watched 跨文件 callersOf 不断链；inspect code 收
  `.cob`/`.cbl`/`.cpy`，旧拒绝守卫改 `.pas`。
  工具数仍 66，未动 desktop/，文案无 angel。
  新守卫 tests/node/test-batch434-code-graph-cobol
  .test.ts 10 项（定义与导出/COPY 导入/嵌套 COMMON
  与 ENTRY/FUNCTION·CLASS·INTERFACE·METHOD-ID/
  节与 DECLARATIVES/大小写与同名作用域/注释字符串/
  数据项不冒充/跨文件 CALL 与状态往返/拒绝与
  inspect 收三扩展名）。tsc --noEmit 0 错；新守卫
  与 batch432/430 同跑 30/30；全量（TMPDIR 清空、
  --parallel=2）9077 pass / 4 skip / 1 fail
  （9082 项，924 文件，73358 expect）：基线第 433
  批 9066 pass，本批 +10 新守卫，1 失败为
  delegateParallel 时序抖动、单跑 21/21 转绿，零
  断言失败。残余：跨语言其余（Pascal 等）与各语言
  本地文件解析；COBOL 的 copybook 搜索路径映射解析
  本地文件、固定格式序号区与 73 列后注释区解析、
  数据项定义登记、参数/局部变量同名遮蔽、成员式
  限定名细节；Fortran/Ada/VHDL/SystemVerilog/Yul/
  Huff/Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/F#
  既有残余不变；电子表格溢出/外部链接、TEXT 条件
  段无 else 回退不猜、表外区域码、定义名相对引用
  偏移、数组常量与运算逐元素错误值、LINEST 共线
  列剔除与 stats #N/A 逐元素错误、colorFilter
  表格样式显示色与 x14 CF 规则、iconFilter 的
  showValue=0 隐藏图标口径与 formula 阈值逐格相对
  平移、筛选列含 SUBTOTAL 时迭代重算未做；二十一
  栏以上与跨页栏续排、字形长尾、假长度定义/两义
  候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假仓库守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 435 批（2026-12-20，本地 commit，未推）：电子表格
  外部链接。换残余面（434 批为代码图谱 COBOL），433/434
  批残余「电子表格溢出/外部链接」，此前外部引用明示
  #REF! 不支持。现 [1]表!A1、'[1]表 名'!A1、
  [簿名.xlsx]表!A1（簿名不分大小写、路径前缀认）、外部
  三维 '[1]表1:表3'!A1（按该簿表序、内部三维表序不混入）、
  外部定义名 [1]!名/'[1]表'!名（簿级/表级/嵌套，定义
  公式里的裸表名按所在簿解析，外部限定与外部语境裸名不
  回落内部定义名），内部定义名指向外部区域保留行列尺寸
  供 INDEX/VLOOKUP/条件聚合；整列/整行、联合/交集/隐式
  交集、SUBTOTAL 同认。值取 SheetEvalOptions.externalBooks
  缓存（数组序即 [1]、[2] 序号，簿名形别名同指一份格表），
  外部格只认缓存值不重算外部公式，ISFORMULA 回假，无缓存/
  表名对不上明示 #REF!、外部定义名不存在 #NAME?；簿名重复、
  簿内表名重复、外部定义名作用域表不存在/同作用域重复明示
  抛错。xlsx 的 externalLinks 部件由 officeEdit 解析传入：
  workbook.xml externalReferences 顺序即序号，经 rels 定位
  externalLinkN.xml，读 sheetNames、definedNames
  （name/refersTo/sheetName）与 sheetDataSet 缓存
  （t=n/str/s/b/e/d，布尔/错误口径同内部格、日期 ISO 换
  序列），簿名取部件 rels externalBookPath 文件名段
  （URL 解码）；options.externalBooks 给定覆盖文件解析，
  筛选重算初步求值与正式求值共用。工具数仍 66，未动
  desktop/，文案无 angel。新守卫 tests/node/
  test-batch435-sheet-external-links.test.ts 10 项
  （序号形态/簿名与路径/外部三维/外部定义名/内部定义名
  指向外部/无缓存报错/查找与联合交集/缓存值口径/登记
  校验/xlsx 两簿接线）。tsc --noEmit 0 错；新守卫与
  batch365/367/403 同跑 40/40；全量（TMPDIR 清空、
  --parallel=2）9087 pass / 4 skip / 1 fail（9092 项，
  925 文件，73420 expect）：基线第 434 批 9077 pass，
  本批 +10 新守卫，1 失败为 batch129 上传时序抖动、单跑
  6/6 转绿，零断言失败。残余：跨语言其余（Pascal 等）与
  各语言本地文件解析；COBOL/Fortran/Ada/VHDL/
  SystemVerilog/Yul/Huff/Fe/Vyper/Noir/Tact/Cairo/
  Move/Solidity/F# 既有残余不变；电子表格溢出、TEXT
  条件段无 else 回退不猜、表外区域码、定义名相对引用
  偏移、数组常量与运算逐元素错误值、LINEST 共线列剔除
  与 stats #N/A 逐元素错误、colorFilter 表格样式显示色
  与 x14 CF 规则、iconFilter 的 showValue=0 隐藏图标口径
  与 formula 阈值逐格相对平移、筛选列含 SUBTOTAL 时迭代
  重算、外部链接的序号形与簿名形混写三维两端、外部表
  结构化引用与外部行可见性未做；二十一栏以上与跨页栏
  续排、字形长尾、假长度定义/两义候选/试解压成本、OCR、
  异差 xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假表与手工拼
  xlsx 守卫 10 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 436 批（2026-12-20，本地 commit，未推）：代码图谱
  跨语言第五十一步 Pascal。换残余面（435 批为电子表格
  外部链接），434/435 批残余「跨语言其余（Pascal
  等）」，`.pas` 此前明示拒绝。现 `.pas`/`.pp`/`.dpr`
  定义解析 program/unit/library/package 名（class，
  导出）、type 段类型（class/record/object 按 class、
  interface 按 interface、枚举按 enum、别名按 type，
  泛型/helper/前向声明同收）、const/resourcestring
  段常量（const）、procedure/function/constructor/
  destructor/operator（类内与限定实现按 method，其余
  function，嵌套例程同收），同名同 kind 按所属作用域
  路径区分、只登记首个（重载不区分），名字大小写不
  敏感、引用归一到定义名。导出认 unit interface 段与
  类成员 public/published（private/protected 不导出，
  implementation 段与嵌套例程不导出，interface 声明
  与实现同名只登记首个）。字段/属性/变量/参数/枚举
  成员/标签不冒充定义（声明名不算引用，类型名照计），
  声明签名可跨行累积到 ;、定义行号记签名首行。uses
  单元清单登记导入边（可跨行，in 'path' 按本文件目录
  解析候选、无 in 路径无单元搜索路径映射 external，
  点分名登记末段本地名），{$I file} 整文件包含同口
  径。{ }、(* *)、// 注释与单引号字符串（双写转义）
  整段剥离不误报；成员 w.Render() 不计，限定段
  Unit.Helper 的 Unit 与类型名照计，Self.Render() 计
  方法引用，裸过程调用 Helper; 计调用（只认
  function/method 定义与导入本地名）。工具数仍 66，
  未动 desktop/，文案无 angel。新守卫 tests/node/
  test-batch436-code-graph-pascal.test.ts 10 项（定义
  与导出/导入/嵌套与块平衡/泛型与 helper/多行签名/
  大小写与同名作用域/注释字符串/字段不冒充/跨文件
  谁调用谁与状态往返/拒绝与 inspect 收三扩展名），
  50 个旧代码图谱测试拒绝守卫同步（.pas 改 .asm、
  文案加 Pascal）。tsc --noEmit 0 错；新守卫与
  batch434/341 同跑 29 项中 28 过（首跑 case 标签裸
  调用口径修后新守卫 10/10）；全量（TMPDIR 清空、
  --parallel=2）9097 pass / 4 skip / 1 fail（9102 项，
  926 文件，73487 expect）：基线第 435 批 9087 pass，
  本批 +10 新守卫，1 失败为 batch66 memorygate 时序
  抖动、单跑 3/3 转绿，零断言失败。残余：跨语言其余
  （Assembly 等）与各语言本地文件解析；Pascal 的单元
  搜索路径映射解析本地文件、重载区分、运算符符号名
  与 exports 清单、参数/局部变量同名遮蔽、成员调用
  引用（w.Render() 成员名不计）；COBOL/Fortran/Ada/
  VHDL/SystemVerilog/Yul/Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；电子表格溢出、
  TEXT 条件段无 else 回退不猜、表外区域码、定义名
  相对引用偏移、数组常量与运算逐元素错误值、LINEST
  共线列剔除与 stats #N/A 逐元素错误、colorFilter
  表格样式显示色与 x14 CF 规则、iconFilter 的
  showValue=0 隐藏图标口径与 formula 阈值逐格相对
  平移、筛选列含 SUBTOTAL 时迭代重算、外部链接的
  序号形与簿名形混写三维两端、外部表结构化引用与
  外部行可见性未做；二十一栏以上与跨页栏续排、字形
  长尾、假长度定义/两义候选/试解压成本、OCR、异差
  xref、XFA 语义、签名密码学、动作语义、未 Do 的
  Form 段、空密码自动解密、工具/网关写面 owner 门、
  真 Office/WPS 与真 PDF 语料验证未做（本地假仓库
  守卫 10 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 437 批（2026-12-20，本地 commit，未推）：电子表格
  TEXT 表外区域码扩表。换残余面（436 批为代码图谱
  Pascal），434/435/436 批残余「表外区域码」，此前
  361/363 批表外区域一律明示 #VALUE!。现新增捷 405/
  丹 406/希 408/芬 40B/匈 40E/挪 414/乌 422/越 42A/
  印尼 421/马来 43E 十区域（月/星期全称与缩写、本地化
  AM/PM、分隔符随区域：小数逗号、千分位点或不换行
  空格，马来小数点千分位逗号同缺省），及 de-CH 807/
  de-AT C07、fr-BE 80C/fr-CA C0C/fr-CH 100C、it-CH
  810、nl-BE 813、pt-PT 816、zh-HK C04/zh-MO 1404/
  zh-SG 1004、en-NZ 1409/en-IE 1809/en-ZA 1C09 地区
  变体别名（名字同语言，分隔符按地区：瑞士千分位
  撇号、法加千分位不换行空格、葡葡千分位不换行
  空格）；表外区域码（如 42E）仍明示 #VALUE! 不猜。
  工具数仍 66，未动 desktop/，文案无 angel。新守卫
  tests/node/test-batch437-sheet-text-locales2.test.ts
  10 项（捷丹/希/芬匈/挪乌/越/印尼马来名字与上下午、
  新区域分隔符、瑞士变体、法语变体与荷比葡葡、中文
  英文变体与表外码报错），与 batch361/363 同跑 30/30。
  tsc --noEmit 0 错；全量（TMPDIR 清空、--parallel=2）
  9107 pass / 4 skip / 1 fail（9112 项，927 文件，
  73492 expect）：基线第 436 批 9097 pass，本批 +10
  新守卫，1 失败为 delegateParallel 时序抖动、单跑
  21/21 转绿，零断言失败。残余：跨语言其余（Assembly
  等）与各语言本地文件解析；Pascal/COBOL/Fortran/Ada/
  VHDL/SystemVerilog/Yul/Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；电子表格溢出、
  TEXT 条件段无 else 回退不猜、其余表外区域码（阿/希
  伯来/印地/泰等数字字形与佛历未做）、定义名相对引用
  偏移、数组常量与运算逐元素错误值、LINEST 共线列
  剔除与 stats #N/A 逐元素错误、colorFilter 表格样式
  显示色与 x14 CF 规则、iconFilter 的 showValue=0
  隐藏图标口径与 formula 阈值逐格相对平移、筛选列含
  SUBTOTAL 时迭代重算、外部链接的序号形与簿名形混写
  三维两端、外部表结构化引用与外部行可见性未做；
  二十一栏以上与跨页栏续排、字形长尾、假长度定义/
  两义候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空密码
  自动解密、工具/网关写面 owner 门、真 Office/WPS
  与真 PDF 语料验证未做（本地假表守卫 10 项）；
  同步版不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- 第 438 批（2026-12-20，本地 commit，未推）：代码
  图谱跨语言第五十二步 Assembly。换残余面（437 批
  为电子表格 TEXT 表外区域码扩表），436/437 批残余
  「跨语言其余（Assembly 等）」，`.asm`/`.s` 此前
  明示拒绝。现标签 name: 按当前段登记（.text 段
  function、.data/.bss/.rodata 段 const，导出认
  global/.globl/.global 清单预扫，局部标签
  .L1:/.loop: 与数字标签不登记）、NAME equ/=、
  .equ/.set NAME、%define/%assign（const，函数式
  %define NAME(x) 按 function）、%macro
  （function）、struc（class）、无冒号数据标签
  name db/dd/resb（const）、.comm（const 导出），
  同名同 kind 只登记首个，寄存器/指令名不冒充
  定义。.include/%include 整文件包含登记导入边
  （相对路径按本文件目录解析候选），extern/
  .extern 名字清单登记导入边（无链接器映射
  external）。;、行首 #、//、/* */ 注释与字符串
  整段剥离不误报；call/jmp/条件跳转/bl/b 目标
  与宏调用计调用，$name 立即数、name(%rip)、
  [name]、dd name、ldr =label 计引用，十六进制
  尾段不计；inspect code 收 .asm/.s，旧拒绝守卫
  改 .wat（51 文件随 src 笔）。工具数仍 66，未动
  desktop/，文案无 angel。新守卫
  tests/node/test-batch438-code-graph-assembly.test.ts
  10 项（NASM 定义与导出/导入边/引用口径/GAS/
  ARM/变体/注释字符串/同名/跨文件与状态往返/
  拒绝与 inspect 收 .asm·.s），与 batch436 同跑
  20/20。tsc --noEmit 0 错；全量（TMPDIR 清空、
  --parallel=2）9117 pass / 4 skip / 1 fail
  （9122 项，928 文件，73553 expect）：基线第
  437 批 9107 pass，本批 +10 新守卫，1 失败为
  batch66 memorygate 时序抖动、单跑 13/13 转绿，
  零断言失败。残余：跨语言其余（WebAssembly 等）
  与各语言本地文件解析；Assembly 的链接器/包含
  搜索路径映射解析本地文件、宏实参同名遮蔽、
  局部标签作用域、成员式限定名细节；Pascal/
  COBOL/Fortran/Ada/VHDL/SystemVerilog/Yul/
  Huff/Fe/Vyper/Noir/Tact/Cairo/Move/Solidity/
  F# 既有残余不变；电子表格溢出、TEXT 条件段无
  else 回退不猜、其余表外区域码（阿/希伯来/印地/
  泰等数字字形与佛历未做）、定义名相对引用偏移、
  数组常量与运算逐元素错误值、LINEST 共线列剔除
  与 stats #N/A 逐元素错误、colorFilter 表格样式
  显示色与 x14 CF 规则、iconFilter 的 showValue=0
  隐藏图标口径与 formula 阈值逐格相对平移、筛选列
  含 SUBTOTAL 时迭代重算、外部链接的序号形与簿名
  形混写三维两端、外部表结构化引用与外部行可见性
  未做；二十一栏以上与跨页栏续排、字形长尾、假
  长度定义/两义候选/试解压成本、OCR、异差 xref、
  XFA 语义、签名密码学、动作语义、未 Do 的 Form
  段、空密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假仓库
  守卫 10 项）；同步版不删、代理 fail-closed 默认
  不改、浏览器出口代理默认关、token 落盘未做。
  snapshot push 清单排除 100755 文件。发行版每批
  更新（parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- 第 439 批（2026-12-21，本地 commit，未推）：代码
  图谱跨语言第五十三步 WebAssembly。438 批残余
  「跨语言其余（WebAssembly 等）」，`.wat` 此前
  明示拒绝。现模块层定义解析 (module $名)
  （class）、(func $名)（function）、(type $名)
  （class）、(memory/table/global/tag/elem/data
  $名)（const），名字去掉 $ 前缀，同名同 kind
  只登记首个，匿名定义不登记；导出认
  (export "名" (func $x)) 清单预扫与内联
  (func $x (export "名") ...) 形态。参数/局部
  $名、块标签 $名不登记定义，函数内 (type $t)
  等用法按括号深度排除、不冒充定义。
  (import "模块" "名" (func $本地名)) 与内联
  (func $本地名 (import "模块" "名")) 登记导入
  边（specifier 记 "模块.名"，无宿主模块映射
  external）。;; 行注释、(; ;) 嵌套块注释与
  字符串整段剥离不误报；只认 $名引用，
  call/return_call 目标计调用，ref.func、
  global.get、type 用法、start、elem 目标计
  引用；inspect code 收 .wat，旧拒绝守卫改
  .wasm（52 文件随 src 笔）。工具数仍 66，未动
  desktop/，文案无 angel。新守卫
  tests/node/test-batch439-code-graph-webassembly.test.ts
  10 项（定义与导出/导入边/引用口径/内联
  import 与 table·tag·elem·data/裸字段与
  return_call/块标签/注释字符串/同名/跨文件
  与状态往返/拒绝与 inspect 收 .wat），与
  batch438 同跑 20/20。tsc --noEmit 0 错；探针
  6/6；全量（TMPDIR 清空、--parallel=2）
  9124 pass / 4 skip / 4 fail（9132 项，929
  文件，73582 expect）：基线第 438 批 9118
  pass，本批 +10 新守卫，4 失败为 batch129
  上传、computer-shell、CLI 全流程、
  delegateParallel 时序抖动，单文件重跑
  18/18、27/27、21/21、6/6 全转绿，零断言
  失败。残余：跨语言其余（GLSL 等）与各语言
  本地文件解析；WebAssembly 的宿主模块映射
  解析本地文件、参数/局部变量同名遮蔽、块标签
  作用域、组件模型（component）与 GC 类型
  细节；Assembly/Pascal/COBOL/Fortran/Ada/
  VHDL/SystemVerilog/Yul/Huff/Fe/Vyper/Noir/
  Tact/Cairo/Move/Solidity/F# 既有残余不变；
  电子表格溢出、TEXT 条件段无 else 回退不猜、
  其余表外区域码（阿/希伯来/印地/泰等数字
  字形与佛历未做）、定义名相对引用偏移、数组
  常量与运算逐元素错误值、LINEST 共线列剔除
  与 stats #N/A 逐元素错误、colorFilter 表格
  样式显示色与 x14 CF 规则、iconFilter 的
  showValue=0 隐藏图标口径与 formula 阈值逐格
  相对平移、筛选列含 SUBTOTAL 时迭代重算、
  外部链接的序号形与簿名形混写三维两端、外部
  表结构化引用与外部行可见性未做；二十一栏
  以上与跨页栏续排、字形长尾、假长度定义/两义
  候选/试解压成本、OCR、异差 xref、XFA 语义、
  签名密码学、动作语义、未 Do 的 Form 段、空
  密码自动解密、工具/网关写面 owner 门、真
  Office/WPS 与真 PDF 语料验证未做（本地假
  仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- **第 440 批 CI 平台修复**（远程 main b2b94f51 三平台红）：
  codeGraph 路径键归一正斜杠（Windows join 反斜杠 37 条，
  normalizeCodeGraphFile 全入口，盘符绝对路径仍拒）；
  leafLock rename 瞬时占用重试（EPERM/EACCES/EBUSY 有界退避，
  fsyncCoalesce 原子写、plugins lock、writeGate 同走）、
  释放/stale 抢占 rename 失败兜底（owner 校验后直删，
  防锁目录残留 stale 30s > 等待 10s 全超时）、Windows
  mkdir EPERM/EACCES 按占用处理；macOS tmp canonical
  realpath 口径、Windows mode 位与分隔符白名单键测试
  平台守卫；batch129 上传测试 CDP 超时 1s→10s（并行
  负载假超时，生产未找到元素路径不变）；cli 静态图
  字节上限 4350→4360KiB（本批常驻图必需代码实测
  4455676B，注明）。残余：src 内其余约 169 处直 rename
  未逐一加固（中央原子写已覆盖主路径）；Windows 锁/
  rename、mac canonical、上传超时只能等 CI 实证；
  跨语言其余与电子表格/PDF 既有残余不变。工具总数
  仍 66；tsc 0 错；探针 6/6；全量 9124 通过 / 4 跳过 /
  6 失败（9134 项，930 文件，--parallel=2；3 项为本批
  静态图预算/batch92 守卫、已修并单跑转绿，3 项时序
  抖动单跑转绿，零断言失败）。未升版、未打 tag。
- **第 441 批代码图谱跨语言第五十四步 GLSL**（439 批
  残余「跨语言其余（GLSL 等）」，`.glsl`/`.vert`/
  `.frag` 此前明示拒绝）：顶层 struct（class）/
  uniform·buffer 块（class，实例名 const，同行与
  多行 `} name;` 均登记）/函数（function，原型与
  定义同口径）/uniform·in·out·buffer·const 与普通
  全局变量（const，多声明符与数组）/#define 宏名
  （const）登记，同名同 kind 只登记首个（重载不
  逐个登记）；导出认宿主接口面（uniform/in/out/
  buffer 变量与块、struct、main 函数）。字段/局部
  变量/参数不登记定义（花括号深度区分），函数
  签名可跨行累积、定义行号记签名首行，参数名
  不算引用、类型名照计。`#include "path"` 整文件
  包含登记导入边（相对路径按本文件目录解析
  候选），`#include <path>` 无包含搜索路径映射
  external；其余预处理行不算引用，动态 import
  扫描不扫 GLSL。`//`、`/* */` 注释整段剥离不
  误报；函数调用计调用，变量/类型用法计引用，
  内建类型/函数与 gl_ 变量不计；inspect code 收
  `.glsl`/`.vert`/`.frag`，不支持扩展名文案尾部
  更新为「…Assembly、WebAssembly 与 GLSL」，53 个
  旧语言守卫文案同步（改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言列表
  0 命中）。docs/code-graph.md 同步（第五十四步
  条目、支持语言列表、残余行改「跨语言其余
  （HLSL 等）」）。工具总数仍 66，未动 desktop/，
  用户可见文案无 angel，无新事件。守卫
  tests/node/test-batch441-code-graph-glsl.test.ts
  10 项（定义与导出/导入边/引用口径/多声明符与
  跨行签名/原型重载/注释预处理/同行块实例/
  vertex 形态/跨文件与状态往返/拒绝与 inspect），
  与 batch439 同跑 20/20。tsc --noEmit 0 错；
  探针 6/6；全量（TMPDIR 清空、--parallel=2）
  9138 pass / 4 skip / 2 fail（9144 项，931 文件，
  73675 expect）：基线第 440 批 9134 项，本批
  +10 新守卫，2 失败为 active-memory CLI 全流程
  超时与 bot-runner 串行时序抖动，单文件重跑
  16/16、13/13 全转绿，零断言失败。残余：跨语言
  其余（HLSL 等）与各语言本地文件解析；GLSL 的
  包含搜索路径映射解析本地文件、subroutine 与
  接口块细节、宏展开、参数/局部变量同名遮蔽、
  成员调用引用（`w.render()` 成员名不计）；
  WebAssembly/Assembly/Pascal/COBOL/Fortran/Ada/
  VHDL/SystemVerilog/Yul/Huff/Fe/Vyper/Noir/
  Tact/Cairo/Move/Solidity/F# 既有残余不变；
  电子表格与 PDF 既有残余不变；工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证未做
  （本地假仓库守卫 10 项）；同步版不删、代理
  fail-closed 默认不改、浏览器出口代理默认关、
  token 落盘未做。snapshot push 清单排除
  100755 文件。发行版每批更新（parent CI 绿后
  升 patch 版，本批不升版、不打 tag）。
- **第 442 批代码图谱跨语言第五十五步 HLSL**（441 批
  残余「跨语言其余（HLSL 等）」，`.hlsl`/`.hlsli`
  此前明示拒绝）：顶层 struct/class（class）/
  interface（interface）/enum（enum）/namespace
  （class，内含定义同收）/cbuffer·tbuffer 块
  （class，实例名 const）/函数（function，原型
  与定义同口径）/typedef（type，含 typedef
  struct 别名）/全局变量与 Texture/Sampler/
  Buffer 资源（const，多声明符与 register 标注）
  /#define 宏名（const）登记，同名同 kind 只
  登记首个（重载不逐个登记）；导出认宿主接口面
  （非 static 全局与资源、cbuffer/tbuffer、
  struct/class/interface/enum/typedef/
  namespace、main 与 *Main 入口函数）。字段/
  局部变量/参数/枚举成员不登记定义（花括号深度
  + namespace 基准区分），函数签名可跨行累积、
  定义行号记签名首行、属性行不占行号，参数名
  不算引用、类型名照计。`#include "path"` 整
  文件包含登记导入边（相对路径按本文件目录解析
  候选），`#include <path>` 无包含搜索路径映射
  external；其余预处理行不算引用，动态 import
  扫描不扫 HLSL。`//`、`/* */` 注释整段剥离
  不误报；函数调用计调用，变量/类型用法计引用，
  内建类型/函数与语义名不计；inspect code 收
  `.hlsl`/`.hlsli`，不支持扩展名文案尾部更新为
  「…WebAssembly、GLSL 与 HLSL」，54 个旧语言
  守卫文案同步、441 批拒绝用例改 `.metal`（改
  文档前 grep 旧测试 test-docs-facts/
  test-docs-bilingual：语言列表 0 命中）。
  docs/code-graph.md 同步（第五十五步条目、支持
  语言列表、残余行改「跨语言其余（Metal 等）」）。
  工具总数仍 66，未动 desktop/，用户可见文案无
  angel，无新事件。守卫
  tests/node/test-batch442-code-graph-hlsl.test.ts
  10 项（定义与导出/导入边/引用口径/多声明符与
  跨行签名/原型重载/注释预处理/namespace 与
  typedef/计算着色器属性/跨文件与状态往返/拒绝
  与 inspect），与 batch441 同跑 20/20。
  tsc --noEmit 0 错；探针 6/6；全量（TMPDIR
  清空、--parallel=2）9148 pass / 4 skip /
  2 fail（9154 项，932 文件，73731 expect）：
  基线第 441 批 9144 项，本批 +10 新守卫，2 失败
  为 batch66 memorygate 与 eval-bench 时序抖动，
  单文件重跑 3/3、14/14 全转绿，零断言失败。
  残余：跨语言其余（Metal 等）与各语言本地文件
  解析；HLSL 的包含搜索路径映射解析本地文件、
  technique/pass 与类方法细节、宏展开、参数/
  局部变量同名遮蔽、成员调用引用（`w.render()`
  成员名不计）；GLSL/WebAssembly/Assembly/
  Pascal/COBOL/Fortran/Ada/VHDL/SystemVerilog/
  Yul/Huff/Fe/Vyper/Noir/Tact/Cairo/Move/
  Solidity/F# 既有残余不变；电子表格与 PDF 既有
  残余不变；工具/网关写面 owner 门、真 Office/
  WPS 与真 PDF 语料验证未做（本地假仓库守卫
  10 项）；同步版不删、代理 fail-closed 默认不改、
  浏览器出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、不打
  tag）。
- **第 443 批 CI 修复**（远程 e247461b，CI #1302，
  binaries 已绿）：① mac 串行乱序根因是生产竞态——
  handleMessage 准备段（去重/配额/占位）全 async，
  谁先准备完谁先入队。SessionQueue 加同步取号票据
  （reserve/releaseTicket，enqueue 带号、号小未入队
  号大不许先跑），BotRunner 入口取号、未入队返回
  路径放号。② win voiceBridge rename EPERM：
  src 内全部直 rename（原子写/损坏备份/锁墓碑/
  迁移等，leafLock 本体除外）改走 440 批
  renameRetrySync/Async 有界退避，440 残余
  「其余直 rename 未加固」关闭；新守卫扫 src
  直 rename 清零。③ win 跨电脑 ask 固定等 50ms
  不够，测试改轮询等审批登记（断言不变）。
  静态守卫同步：batch90/94/95/109 认 renameRetry
  与 leafLock 叶导入，gateway 静态图上限 +1KiB
  （实测 3666539B）。工具总数仍 66；tsc 0 错；
  探针 6/6；全量 9148 pass / 4 skip / 5 fail
  （9157 项，933 文件，基线 442 批 9154 + 新守卫
  3 项；5 失败为上述静态守卫，修后单跑 46/46
  转绿，零断言失败）。残余：三平台修复等 CI
  实证；跨语言其余与电子表格/PDF 既有残余不变。
  未升版、未打 tag。
- **第 444 批代码图谱跨语言第五十六步 Metal**
  （442 批残余「跨语言其余（Metal 等）」，`.metal`
  此前明示拒绝）：顶层 struct/class（class）/
  enum（enum）/namespace（class，内含定义同收）/
  函数（function，原型与定义同口径，kernel/
  vertex/fragment 入口导出）/typedef 与 using
  别名（type，using namespace 不登记）/全局变量
  与 texture/sampler 资源（const，含 constexpr
  sampler 构造式、多声明符）/#define 宏名
  （const）登记，同名同 kind 只登记首个（重载
  不逐个登记）；导出认宿主接口面（非 static
  全局与资源、struct/class/enum/typedef/using/
  namespace、kernel/vertex/fragment 入口）。
  字段/局部变量/参数/枚举成员不登记定义（花
  括号深度 + namespace 基准区分，复用 HLSL
  扫描分支），函数签名可跨行累积、定义行号
  记签名首行，device/constant/threadgroup
  地址空间与 [[属性]] 标注不占定义，参数名
  不算引用、类型名照计。`#include "path"` 整
  文件包含登记导入边（相对路径按本文件目录
  解析候选），`#include <path>`（如
  metal_stdlib）无包含搜索路径映射 external；
  其余预处理行不算引用，动态 import 扫描不扫
  Metal。`//`、`/* */` 注释整段剥离不误报；
  函数调用计调用，变量/类型用法计引用，内建
  类型/函数与属性名不计；inspect code 收
  `.metal`，不支持扩展名文案尾部更新为
  「…GLSL、HLSL 与 Metal」，55 个旧语言守卫
  文案同步、441/442 批拒绝用例改 `.wgsl`（改
  文档前 grep 旧测试 test-docs-facts/
  test-docs-bilingual：语言列表 0 命中）。
  docs/code-graph.md 同步（第五十六步条目、
  支持语言列表、残余行改「跨语言其余（WGSL
  等）」）。工具总数仍 66，未动 desktop/，
  用户可见文案无 angel，无新事件。守卫
  tests/node/test-batch444-code-graph-metal.test.ts
  10 项（定义与入口导出/导入边/引用口径/kernel
  与地址空间/多声明符与 typedef/原型重载/注释
  预处理/namespace 与 enum/跨文件与状态往返/
  拒绝与 inspect），与 batch441/442 同跑 30/30。
  tsc --noEmit 0 错；探针 6/6；全量（TMPDIR
  清空、--parallel=2）9163 pass / 4 skip /
  0 fail（9167 项，934 文件，73821 expect，
  497.36s）：基线第 443 批 9157 项，本批 +10
  新守卫，零失败。残余：跨语言其余（WGSL 等）
  与各语言本地文件解析；Metal 的包含搜索路径
  映射解析本地文件、模板与类方法细节、宏展开、
  参数/局部变量同名遮蔽、成员调用引用
  （`w.render()` 成员名不计）；HLSL/GLSL/
  WebAssembly/Assembly/Pascal/COBOL/Fortran/
  Ada/VHDL/SystemVerilog/Yul/Huff/Fe/Vyper/
  Noir/Tact/Cairo/Move/Solidity/F# 既有残余
  不变；电子表格与 PDF 既有残余不变；工具/
  网关写面 owner 门、真 Office/WPS 与真 PDF
  语料验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器出口
  代理默认关、token 落盘未做。snapshot push
  清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- **第 445 批代码图谱跨语言第五十七步 WGSL**
  （444 批残余「跨语言其余（WGSL 等）」，`.wgsl`
  此前明示拒绝）：顶层 struct（class）/alias
  （type）/fn（function，@vertex/@fragment/
  @compute 入口导出）/const·override·
  var<地址空间> 全局（const，override 与
  uniform/storage/@binding 绑定导出，
  workgroup/private/const 不导出）登记，同名
  同 kind 只登记首个。字段/局部变量/参数不
  登记定义（花括号深度区分），函数签名可跨
  行累积、定义行号记签名首行，@属性（可独立
  成行）不占定义，参数名不算引用、类型名照计
  （参数逗号按 <>/() 深度分项）。WGSL 无
  import/include 标准语法，不登记导入边；
  enable/requires/diagnostic 指令行不算引用，
  动态 import 扫描不扫 WGSL。`//` 与可嵌套
  `/* */` 注释整段剥离不误报；函数调用计
  调用，变量/类型用法计引用，内建类型/函数
  与属性名不计；inspect code 收 `.wgsl`，
  不支持扩展名文案尾部更新为「…HLSL、Metal
  与 WGSL」，56 个旧语言守卫文案同步、441/
  442/444 批拒绝用例改 `.slang`（改文档前
  grep 旧测试 test-docs-facts/test-docs-
  bilingual：语言列表 0 命中）。
  docs/code-graph.md 同步（第五十七步条目、
  支持语言列表、残余行改「跨语言其余（Slang
  等）」）。工具总数仍 66，未动 desktop/，
  用户可见文案无 angel，无新事件。守卫
  tests/node/test-batch445-code-graph-wgsl.test.ts
  10 项（定义与入口导出/无导入边/引用口径/
  compute 与 workgroup/跨行签名/同名首个/
  嵌套块注释/结构体字段属性/跨文件与状态
  往返/拒绝与 inspect），与 batch444 同跑
  20/20。tsc --noEmit 0 错；探针 6/6；全量
  （TMPDIR 清空、--parallel=2）9172 pass /
  4 skip / 1 fail（9177 项，935 文件，73878
  expect，500.62s）：基线第 444 批 9167 项，
  本批 +10 新守卫，1 失败 batch66 memorygate
  单文件重跑 3/3 转绿，时序抖动、零断言失败。
  残余：跨语言其余（Slang 等）与各语言本地
  文件解析；WGSL 的宿主绑定组映射解析本地
  文件、预处理/模板拼接、参数/局部变量同名
  遮蔽、成员调用引用（`w.render()` 成员名
  不计）；Metal/HLSL/GLSL/WebAssembly/
  Assembly/Pascal/COBOL/Fortran/Ada/VHDL/
  SystemVerilog/Yul/Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；
  电子表格与 PDF 既有残余不变；工具/网关
  写面 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。
- **第 446 批代码图谱跨语言第五十八步 Slang**
  （445 批残余「跨语言其余（Slang 等）」，`.slang`
  此前明示拒绝）：顶层 struct/class（class，含
  泛型）/interface（interface）/enum（enum）/
  namespace（class，内含定义同收）/cbuffer·
  tbuffer 块（class）/函数（function，含泛型，
  [shader("...")] 入口与 main/*Main 导出）/
  typedef（type）/全局变量含 ParameterBlock/
  Texture/Sampler 资源（const，static 不导出）/
  #define 宏名（const）登记，同名同 kind 只
  登记首个。字段/局部变量/参数/接口方法不
  登记定义（花括号深度 + namespace 基准
  区分），函数签名可跨行累积、定义行号记
  签名首行，[属性]（可独立成行）不占定义，
  参数名不算引用、类型名照计。`import Name;`
  模块导入登记导入边（无模块搜索路径映射
  external、resolvedFile 为 null），
  `#include "path"` 按本文件目录解析候选、
  `#include <path>` external，`module Name;`
  声明行不算引用，动态 import 扫描不扫
  Slang。`//`、`/* */` 注释整段剥离不误报；
  函数调用计调用，变量/类型用法计引用，
  内建类型/函数与属性名不计；inspect code
  收 `.slang`，不支持扩展名文案尾部更新为
  「…Metal、WGSL 与 Slang」，57 个旧语言
  守卫文案同步、441/442/444/445 批拒绝用例
  改 `.cu`（改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言
  列表 0 命中）。docs/code-graph.md 同步
  （第五十八步条目、支持语言列表、残余行改
  「跨语言其余（CUDA 等）」）。工具总数仍
  66，未动 desktop/，用户可见文案无 angel，
  无新事件。守卫
  tests/node/test-batch446-code-graph-slang.test.ts
  10 项（定义与入口导出/import 与 include/
  引用口径/泛型/跨行签名与同行属性/同名
  首个/块注释/命名空间/跨文件与状态往返/
  拒绝与 inspect），与 batch445 同跑 20/20。
  tsc --noEmit 0 错；探针 6/6；全量
  （TMPDIR 清空、--parallel=2）9183 pass /
  4 skip / 0 fail（9187 项，936 文件，73935
  expect，473.21s）：基线第 445 批 9177 项，
  本批 +10 新守卫，零失败。
  残余：跨语言其余（CUDA 等）与各语言本地
  文件解析；Slang 的模块搜索路径映射解析
  本地文件、泛型约束与 extension/property
  细节、宏展开、参数/局部变量同名遮蔽、
  成员调用引用（`w.render()` 成员名不计）；
  WGSL/Metal/HLSL/GLSL/WebAssembly/
  Assembly/Pascal/COBOL/Fortran/Ada/VHDL/
  SystemVerilog/Yul/Huff/Fe/Vyper/Noir/Tact/
  Cairo/Move/Solidity/F# 既有残余不变；
  电子表格与 PDF 既有残余不变；工具/网关
  写面 owner 门、真 Office/WPS 与真 PDF 语料
  验证未做（本地假仓库守卫 10 项）；同步版
  不删、代理 fail-closed 默认不改、浏览器
  出口代理默认关、token 落盘未做。snapshot
  push 清单排除 100755 文件。发行版每批更新
  （parent CI 绿后升 patch 版，本批不升版、
  不打 tag）。

- **第 447 批 CI 修复**（远程 852f3f81，CI #1310/#1291）：
  443 批 renameRetry 14 文件漏推远程（直 rename 残余），
  本批加注纳入 diff、新守卫钉清单；gateway 静态图合并
  实测 3705678B/119 模块，预算 3581→3625KiB 同步注明，
  远程 chief 群组功能文件（gateway/chiefGroup/groups/
  i18n/webuiDesktop/assets 等）不覆盖。mac batch77
  11>10 无对应文件/断言，登记待 CI 复跑定位。工具 66。
- **第 448 批代码图谱跨语言第五十九步 CUDA**
  （446 批残余「跨语言其余（CUDA 等）」，`.cu`/
  `.cuh` 此前明示拒绝）：按 C++ 口径解析顶层
  struct/class（class）/enum（enum）/namespace
  （class，内含定义同收）/函数（function，含
  模板，__global__ kernel、__device__/__host__
  函数同登记）/typedef·using（type）/全局变量
  含 __constant__/__managed__（const，static
  不导出）/#define 宏名（const），同名只登记
  首个。执行/内存空间限定符与
  __launch_bounds__(...) 剥离不占定义，字段/
  局部变量（含 __shared__）/参数不登记定义，
  函数签名可跨行、多行签名定义名整个行集跳过
  引用扫描（template 前缀续行误计引用同修）。
  `#include "path"` 按本文件目录解析候选、
  `#include <path>`（cuda_runtime.h 等）external。
  `//`、`/* */` 注释整段剥离不误报；函数调用
  与 kernel 启动 `name<<<grid, block>>>(...)`
  （含模板 `name<T><<<...>>>`）计调用，变量/
  类型用法计引用，限定符与内建不计；inspect
  code 收 `.cu`/`.cuh`，不支持扩展名文案尾部
  更新为「…WGSL、Slang 与 CUDA」，58 个旧语言
  守卫文案同步、441/442/444/445/446 批拒绝
  用例改 `.cl`（改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言
  列表 0 命中）。docs/code-graph.md 同步
  （第五十九步条目、支持语言列表、残余行改
  「跨语言其余（OpenCL 等）」）。工具总数仍
  66，未动 desktop/，用户可见文案无 angel，
  无新事件。守卫
  tests/node/test-batch448-code-graph-cuda.test.ts
  9 项（定义与导出/include/引用口径与 kernel
  启动/.cuh 模板 kernel/同名首个/块注释/
  命名空间/跨文件与状态往返/拒绝与 inspect）。
  tsc --noEmit 0 错；探针 6/6；全量
  （TMPDIR 清空、--parallel=2）9194 pass /
  4 skip / 0 fail（9198 项，938 文件，74018
  expect，509.99s），零失败。
  残余：跨语言其余（OpenCL 等）与各语言本地
  文件解析；CUDA 的包含搜索路径映射解析本地
  文件、动态并行与 cooperative groups 细节、
  texture/surface 引用细节、宏展开、参数/局部
  变量同名遮蔽、成员调用引用（`w.render()`
  成员名不计）；Slang/WGSL/Metal/HLSL/GLSL/
  WebAssembly/Assembly 既有残余不变；电子
  表格与 PDF 既有残余不变；工具/网关写面
  owner 门、真 Office/WPS 与真 PDF 语料验证
  未做（本地假仓库守卫 9 项）；同步版不删、
  代理 fail-closed 默认不改、浏览器出口代理
  默认关、token 落盘未做。snapshot push 清单
  排除 100755 文件。发行版每批更新（parent
  CI 绿后升 patch 版，本批不升版、不打 tag）。
- **第 449 批代码图谱跨语言第六十步 OpenCL
  + mac CI pin 修复**（448 批残余「跨语言其余
  （OpenCL 等）」，`.cl` 此前明示拒绝）：按 C
  口径解析顶层 struct/union（class）/enum
  （enum）/函数（function，__kernel 入口与
  辅助函数同登记）/typedef（type）/全局变量
  含 __constant__（const，static 不导出）/
  #define 宏名（const），同名只登记首个。
  kernel/地址空间限定符与
  __attribute__((...)) 剥离不占定义，裸
  kernel 只认声明首词；字段/局部变量（含
  __local）/参数不登记定义，函数签名可
  跨行。`#include "path"` 按本文件目录解析
  候选、`#include <path>` external。`//`、
  `/* */` 注释整段剥离不误报；函数调用计
  调用，变量/类型用法计引用，限定符与内建
  不计；inspect code 收 `.cl`，不支持扩展名
  文案尾部更新为「…Slang、CUDA 与
  OpenCL」，59 个旧语言守卫文案同步、
  441/442/444/445/446/448 批拒绝用例改
  `.ispc`（改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言
  列表 0 命中）。docs/code-graph.md 同步。
  mac CI test-batch77-windows-pin:96 期望
  commit 实得 null：本地无法复现 mac，生产
  路径与测试直调 git 的差异在子进程环境
  白名单——mac /usr/bin/git 是 xcrun 垫片，
  DEVELOPER_DIR 被剥时可能落到未装 CLT；
  gitProcessEnv 透传 DEVELOPER_DIR（非密钥），
  且 rev-parse 瞬时失败（status null：超时/
  拉起失败）重试一次，确定性非零不重试、
  fail-closed 不变。只能等 mac CI 实证，
  若仍红需在 CI 日志看 stderr 再定位。
  残余：跨语言其余（ISPC 等）与各语言本地
  文件解析；OpenCL 的包含搜索路径映射解析
  本地文件、sub-group 与 pipe/image 引用
  细节、宏展开、参数/局部变量同名遮蔽、
  成员调用引用未做；CUDA/Slang/WGSL/
  Metal/HLSL/GLSL/WebAssembly/Assembly 等
  既有各语言、电子表格与 PDF 残余不变。
  工具总数仍 66。
- **第 450 批代码图谱跨语言第六十一步 ISPC**
  （449 批残余「跨语言其余（ISPC 等）」，
  `.ispc` 此前明示拒绝）：按 C 口径解析顶层
  struct/union（class）/enum（enum）/函数
  （function，export 入口、task 函数与辅助
  函数同登记）/typedef（type）/全局变量含
  uniform（const，static 不导出）/#define
  宏名（const），同名只登记首个。export/
  uniform/varying/task/noinline 限定符剥离
  不占定义；字段/局部变量/参数不登记定义，
  函数签名可跨行。`#include "path"` 按本文件
  目录解析候选、`#include <path>` external。
  `//`、`/* */` 注释整段剥离不误报；函数
  调用与 launch 目标计调用，变量/类型用法
  计引用，foreach/sync 构造与 programIndex
  等内建不计；inspect code 收 `.ispc`，
  不支持扩展名文案尾部更新为「…CUDA、
  OpenCL 与 ISPC」，60 个旧语言守卫文案
  同步、441/442/444/445/446/448/449 批
  拒绝用例改 `.mo`（改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言
  列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（Modelica 等）与各语言
  本地文件解析；ISPC 的包含搜索路径映射
  解析本地文件、export 与非 export 函数
  导出区分、foreach 迭代变量作用域、宏
  展开、参数/局部变量同名遮蔽、成员调用
  引用未做；OpenCL/CUDA/Slang/WGSL/Metal/
  HLSL/GLSL/WebAssembly/Assembly 等既有
  各语言、电子表格与 PDF 残余不变。
  工具总数仍 66。
- **第 451 批代码图谱跨语言第六十二步 Modelica**
  （450 批残余「跨语言其余（Modelica 等）」，
  `.mo` 此前明示拒绝）：解析 package/model/
  class/record/block/connector（class）/
  function（function）/type（type）定义，
  partial/encapsulated/final/operator/
  expandable/pure/impure 前缀不占定义名，
  短类定义（type V = Real(...); / model
  M = Base(...);）同登记不入栈；顶层定义
  导出、嵌套（含 protected 段）不导出，同名
  同 kind 按作用域路径区分只登记首个。组件/
  变量/参数声明不登记定义。`import A.B.C;` /
  `import alias = A.B.C;` 登记导入边（无包
  目录映射 external、resolvedFile 为 null，
  通配不登记本地名），`within` 行不算引用。
  `//`、`/* */` 注释与字符串整段剥离不误报；
  extends 基类与组件类型计引用，函数调用计
  调用，connect/der 等内建不计；inspect code
  收 `.mo`，不支持扩展名文案尾部更新为
  「…OpenCL、ISPC 与 Modelica」，61 个旧语言
  守卫文案同步、441/442/444/445/446/448/449/
  450 批拒绝用例改 `.scad`（改文档前 grep 旧
  测试 test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（OpenSCAD 等）与各语言
  本地文件解析；Modelica 的包目录映射解析
  本地文件、replaceable/redeclare 与
  constrainedby 细节、枚举字面量定义登记、
  参数/局部变量同名遮蔽、成员调用引用未做；
  ISPC/OpenCL/CUDA/Slang/WGSL/Metal/HLSL/
  GLSL/WebAssembly/Assembly 等既有各语言、
  电子表格与 PDF 残余不变。
  工具总数仍 66。
- **第 452 批代码图谱跨语言第六十三步 OpenSCAD**
  （451 批残余「跨语言其余（OpenSCAD 等）」，
  `.scad` 此前明示拒绝）：解析 module（class）/
  function（function）定义与顶层变量赋值
  （const，花括号深度 0）；嵌套 module/
  function 登记但不导出，顶层导出，同名同
  kind 只登记首个。$fn 等 $ 特殊变量、参数、
  let/for 变量不登记定义，定义行名字与参数
  名不算引用。`include <path>;` /
  `use <path>;` 登记导入边（整文件导入、无
  名字清单，不猜搜索路径 external、
  resolvedFile 为 null，specifier 为路径
  原文；关键词位置用剥离文本核对、路径从
  原文同列抽，导入行不算引用）。`//`、
  `/* */` 注释与字符串整段剥离不误报；模块
  例化与函数调用计调用，变量用法计引用，
  命名实参标签不计，cube/echo/sin 等内建
  不计；inspect code 收 `.scad`，不支持
  扩展名文案尾部更新为「…ISPC、Modelica
  与 OpenSCAD」，62 个旧语言守卫文案同步、
  441/442/444/445/446/448/449/450/451 批
  拒绝用例改 `.cad`（改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（CadQuery 等）与各语言
  本地文件解析；OpenSCAD 的 include/use
  搜索路径映射解析本地文件、$ 特殊变量
  作用域、参数/局部变量同名遮蔽、children
  细节未做；Modelica/ISPC/OpenCL/CUDA/
  Slang/WGSL/Metal/HLSL/GLSL/WebAssembly/
  Assembly 等既有各语言、电子表格与 PDF
  残余不变。
  工具总数仍 66。
- **第 453 批代码图谱跨语言第六十四步 Cadence**
  （452 批残余「跨语言其余（CadQuery 等）」，
  CadQuery 是 Python 库、`.py` 已覆盖，`.cad`
  无统一口径，本批改做 Cadence，`.cdc` 此前
  明示拒绝）：解析 contract/struct/resource
  （class）/contract interface（interface）/
  enum（enum）/event 与类型内 fun（method）/
  顶层 fun（function）/let·var 字段与顶层
  常量（const）定义，同名同 kind 只登记首个；
  access(all)/pub 导出，access(self) 等不
  导出，无修饰顶层导出。花括号帧栈区分声明
  层与函数体（fun/init/prepare/execute/pre/
  post 与控制流的 { 为代码帧），函数内局部
  let/var 不登记，定义名与参数名/标签不算
  引用。`import Name from 0x地址` /
  `import Name from "path"` 登记导入边（不猜
  地址/路径映射本地文件 external、
  resolvedFile 为 null，specifier 记来源
  原文，名字登记本地名；关键词与名字用剥离
  文本核对、路径从原文同行抽，导入行不算
  引用）。`//`、`/* */` 注释与字符串整段
  剥离不误报；函数调用计调用，类型名用法计
  引用，成员调用 `obj.f()` 成员名与命名实参
  标签不计，panic/log/UFix64 等内建不计；
  inspect code 收 `.cdc`，不支持扩展名文案
  尾部更新为「…Modelica、OpenSCAD 与
  Cadence」，63 个旧语言守卫文案同步（拒绝
  用例 `.cad` 仍拒绝、无需改；改文档前 grep
  旧测试 test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（Sway 等）与各语言本地
  文件解析；Cadence 的地址/合约映射解析本地
  文件、entitlement 与枚举 case 定义登记、
  参数/局部变量同名遮蔽、成员调用引用未做；
  OpenSCAD/Modelica/ISPC/OpenCL/CUDA/Slang/
  WGSL/Metal/HLSL/GLSL/WebAssembly/Assembly
  等既有各语言、电子表格与 PDF 残余不变。
  工具总数仍 66。
- **第 454 批代码图谱跨语言第六十五步 Sway**
  （453 批残余「跨语言其余（Sway 等）」，
  `.sw` 此前明示拒绝）：解析 struct（class）/
  enum（enum）/trait·abi（interface）/impl 与
  trait·abi 内 fn（method）/顶层 fn
  （function）/const 与 struct 字段、
  storage·configurable 变量（const）/type
  别名（type）定义，同名同 kind 只登记首个；
  pub 导出，abi/trait 方法与 configurable
  变量导出，其余不导出。花括号帧栈区分声明
  层与函数体（fn 与控制流的 { 为代码帧，
  impl Trait for Type 的 for 不算循环），
  函数内局部 let 不登记，enum 变体不登记，
  定义名与参数名不算引用。`use a::b::{c, d};`
  / `pub use`（再导出）/ `mod helper;` 登记
  导入边（不猜 Forc.toml 模块树映射本地文件
  external、resolvedFile 为 null，specifier
  记路径原文，名字登记本地名；导入行不算
  引用）。`//`、`/* */` 注释与字符串整段
  剥离不误报；函数调用计调用，类型名用法计
  引用，成员调用 `obj.f()` 成员名、结构体
  初始化字段标签与属性行
  `#[storage(read, write)]` 名字不计
  （`storage.counter` 照计），log/Identity/
  u64 等内建不计；inspect code 收 `.sw`，
  不支持扩展名文案尾部更新为「…OpenSCAD、
  Cadence 与 Sway」，64 个旧语言守卫文案同步
  （拒绝用例 `.cad` 仍拒绝、无需改；改文档前
  grep 旧测试 test-docs-facts/
  test-docs-bilingual：语言列表 0 命中）。
  docs/code-graph.md 同步。残余：跨语言其余
  （Clarity 等）与各语言本地文件解析；Sway
  的 Forc.toml 模块树映射解析本地文件、enum
  变体定义登记、参数/局部变量同名遮蔽、成员
  调用引用未做；Cadence/OpenSCAD/Modelica/
  ISPC/OpenCL/CUDA/Slang/WGSL/Metal/HLSL/
  GLSL/WebAssembly/Assembly 等既有各语言、
  电子表格与 PDF 残余不变。工具总数仍 66。
- **第 455 批代码图谱跨语言第六十六步 Clarity**
  （454 批残余「跨语言其余（Clarity 等）」，
  `.clar` 此前明示拒绝）：解析 define-constant/
  data-var/map/fungible·non-fungible-token
  （const）/define-trait（interface，块内
  方法签名 method）/define-public·read-only
  （function 导出）/define-private（function
  不导出）定义，同名同 kind 只登记首个；let
  局部与缩进 define 不登记，定义行参数名不算
  引用。`(use-trait alias .c.t)` /
  `(impl-trait .c.t)` 登记导入边（不猜
  Clarinet/合约地址映射本地文件 external、
  resolvedFile 为 null，specifier 记来源原文，
  导入行不算引用）。`;;` 注释与字符串整段
  剥离不误报；函数调用 `(name args)` 与
  `contract-call?` 目标函数名计调用（被调名
  纳入 watched，跨文件 callersOf 不断链，
  同 COBOL CALL 口径），变量用法计引用，
  tuple 键标签 `{key: value}` 与 `.contract`
  合约名不计，tx-sender/var-get/uint 等内建
  不计；inspect code 收 `.clar`，不支持扩展名
  文案尾部更新为「…Cadence、Sway 与
  Clarity」，65 个旧语言守卫文案同步（454 批
  拒绝用例由 `.clar` 改 `.rkt`；改文档前 grep
  旧测试 test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（Racket 等）与各语言本地
  文件解析；Clarity 的 Clarinet/合约地址映射
  解析本地文件、tuple 键名与变量同名遮蔽
  （`(get key ...)` 照计）、参数/局部变量
  同名遮蔽未做；Sway/Cadence/OpenSCAD/
  Modelica/ISPC/OpenCL/CUDA/Slang/WGSL/Metal/
  HLSL/GLSL/WebAssembly/Assembly 等既有各
  语言、电子表格与 PDF 残余不变。工具总数
  仍 66。
- **第 456 批代码图谱跨语言第六十七步 Racket**
  （455 批残余「跨语言其余（Racket 等）」，
  `.rkt` 此前明示拒绝）：解析顶格
  `(define (name args) ...)` 与
  `(define name (lambda ...))`（function）/
  `(define name value)`（const）/
  `(struct name (fields))`·
  `(define-struct ...)`（class）/
  `(define-syntax-rule (name ...) ...)`·
  `(define-syntax name ...)`（function）定义，
  同名同 kind 只登记首个；导出认
  `(provide ...)` 清单 / `(all-defined-out)`
  （无 provide 不导出），let 局部、缩进
  define 与参数/字段名不登记。
  `(require racket/list "util.rkt" (only-in
  mod name...) (rename-in mod [old new])
  (prefix-in pre: mod))` 登记导入边（相对
  字符串按本文件目录解析本地文件，裸模块
  路径无包映射 external、resolvedFile 为
  null），`#lang` 行与 require/provide 形式
  不算引用。`;`/`#| |#` 注释与字符串整段
  剥离不误报；函数调用 `(name args)` 计
  调用，变量用法计引用，引号符号 `'name`、
  `#:keyword` 与 displayln/lambda 等内建
  不计；inspect code 收 `.rkt`，不支持扩展名
  文案尾部更新为「…Sway、Clarity 与
  Racket」，66 个旧语言守卫文案同步（454/455
  批拒绝用例由 `.rkt` 改 `.scm`；改文档前
  grep 旧测试 test-docs-facts/
  test-docs-bilingual：语言列表 0 命中）。
  docs/code-graph.md 同步。残余：跨语言其余
  （Scheme 等）与各语言本地文件解析；Racket
  的包/集合路径映射解析本地文件、module+
  子模块内定义登记、define-values 多值与
  class 方法定义登记、参数/局部变量同名
  遮蔽未做；Clarity/Sway/Cadence/OpenSCAD/
  Modelica/ISPC/OpenCL/CUDA/Slang/WGSL/Metal/
  HLSL/GLSL/WebAssembly/Assembly 等既有各
  语言、电子表格与 PDF 残余不变。工具总数
  仍 66。
- **第 457 批代码图谱跨语言第六十八步 Scheme**
  （456 批残余「跨语言其余（Scheme 等）」，
  `.scm`/`.ss` 此前明示拒绝）：解析顶格
  `(define (name args) ...)` 与
  `(define name (lambda ...))`（function）/
  `(define name value)`（const）/
  `(define-record-type name (ctor fields...)
  pred ...)`（class）/`(define-syntax-rule
  (name ...) ...)`·`(define-syntax name ...)`
  （function）/`(define-library (foo bar) ...)`
  （class，末段名）定义，同名同 kind 只登记
  首个；导出认 `(export ...)` 清单（含
  define-library 内缩进 export 与 rename，
  无 export 不导出，define-library 本身导出），
  let 局部、缩进 define 与参数/字段名不登记。
  `(import (scheme base) (only (srfi 1) fold)
  (rename (acme util) (old new)) (prefix
  (acme text) txt:))` 登记导入边（库名各段
  以 / 连记 specifier，无库搜索路径映射
  external、resolvedFile 为 null），
  `(load "helper.scm")` / `(include ...)`
  相对字符串按本文件目录解析本地文件，
  import/export/load 形式不算引用。
  `;`/`#| |#` 注释与字符串整段剥离不误报；
  函数调用 `(name args)` 计调用，变量用法计
  引用，引号符号 `'name`、字符字面量 `#\a`
  与 display/lambda 等内建不计；inspect code
  收 `.scm`/`.ss`，不支持扩展名文案尾部更新
  为「…Clarity、Racket 与 Scheme」，67 个旧
  语言守卫文案同步（454/455/456 批拒绝用例
  由 `.scm` 改 `.lisp`；改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言
  列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（Common Lisp 等）与各语言
  本地文件解析；Scheme 的库搜索路径映射解析
  本地文件、define-library begin 内定义登记、
  define-values 多值与 record 构造器/访问器
  定义登记、参数/局部变量同名遮蔽未做；
  Racket/Clarity/Sway/Cadence/OpenSCAD/
  Modelica/ISPC/OpenCL/CUDA/Slang/WGSL/Metal/
  HLSL/GLSL/WebAssembly/Assembly 等既有各
  语言、电子表格与 PDF 残余不变。工具总数
  仍 66。
- **第 458 批代码图谱跨语言第六十九步 Common Lisp**
  （457 批残余「跨语言其余（Common Lisp 等）」，
  `.lisp`/`.lsp` 此前明示拒绝；`.cl` 已属
  OpenCL 不收）：解析顶格 `(defun/defmacro/
  defgeneric name ...)`（function）/`(defmethod
  name ...)`（method）/`(defvar/defparameter/
  defconstant *name* ...)`（const）/`(defclass/
  defstruct/define-condition name ...)`（class）/
  `(deftype name ...)`（type）/`(defpackage
  :name ...)`（class，包名）定义，同名同 kind
  只登记首个；导出认 defpackage 的
  `(:export ...)` 与 `(export ...)` 清单
  （无清单不导出，defpackage 本身导出），缩进
  定义与参数名不登记。`(ql:quickload :x)` /
  `(asdf:load-system "x")` / `(require :x)` /
  `(use-package :x)` 登记外部导入边（无
  ASDF/Quicklisp 系统映射 external、resolvedFile
  为 null），defpackage 的 `(:import-from
  :acme :helper)` 登记导入名，`(load
  "helper.lisp")` 相对字符串按本文件目录解析
  本地文件，导入/导出形式不算引用。`;`/
  `#| |#` 注释与字符串整段剥离不误报；函数
  调用 `(name args)` 计调用，变量用法与
  `#'name` 计引用，引号符号 `'name`、关键字
  `:name`、包限定成员 `pkg:name` 与
  funcall/lambda 等内建不计；inspect code 收
  `.lisp`/`.lsp`，不支持扩展名文案尾部更新为
  「…Racket、Scheme 与 Common Lisp」，68 个旧
  语言守卫文案同步（454–457 批拒绝用例由
  `.lisp` 改 `.el`；改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：语言
  列表 0 命中）。docs/code-graph.md 同步。
  残余：跨语言其余（Emacs Lisp 等）与各语言
  本地文件解析；Common Lisp 的 ASDF/Quicklisp
  系统映射解析本地文件、setf 函数名与槽位
  访问器定义登记、参数/局部变量同名遮蔽未做；
  Scheme/Racket/Clarity/Sway/Cadence/OpenSCAD/
  Modelica/ISPC/OpenCL/CUDA/Slang/WGSL/Metal/
  HLSL/GLSL/WebAssembly/Assembly 等既有各
  语言、电子表格与 PDF 残余不变。工具总数
  仍 66。
- **第 459 批代码图谱跨语言第七十步 Emacs Lisp**
  （458 批残余「跨语言其余（Emacs Lisp
  等）」，`.el` 此前明示拒绝）：解析顶格
  `(defun/defmacro/defsubst/cl-defun/
  cl-defmacro/define-inline name ...)`
  （function）/`(cl-defmethod/defmethod
  name ...)`（method）/`(defvar/
  defvar-local/defconst/defcustom name ...)`
  （const）/`(defclass/cl-defstruct/
  define-derived-mode/define-minor-mode/
  define-globalized-minor-mode/defgroup
  name ...)`（class）/`(cl-deftype/deftype
  name ...)`（type）/`(defalias 'name ...)`
  （function）/`(provide 'feature)`（class，
  feature 名）定义，同名同 kind 只登记首个，
  名字可含 `/` 与 `-`（`acme/increment`）；
  缩进定义与参数名不登记。导出：有顶格
  provide 时顶格定义全导出（provide 本身
  恒导出），无 provide 时仅
  `;;;###autoload` cookie 紧邻前一行的定义
  导出。`(require 'feature)` 登记外部导入
  边（specifier 记 feature、无 load-path/
  feature 映射 external、resolvedFile 为
  null、names 为空），`(require 'feature
  "file")` specifier 仍记 feature、
  resolvedFile 按字符串路径解析，`(load
  "file")`/`(load-file "file")` specifier
  记字符串，`(autoload 'name "file" ...)`
  登记导入名；字符串路径口径：`.el` 后缀
  按本文件目录解析（裸名按 `./` 处理），
  无后缀补 `.el` 后解析，其余后缀与绝对
  路径不猜、external。导入/导出形式与
  autoload cookie 行不算引用。`;` 注释与
  字符串整段剥离不误报；函数调用
  `(name args)` 计调用，变量用法与
  `#'name` 计引用，引号符号 `'name`、
  准引用 `` `name ``、关键字 `:name`、字符
  字面量 `?a`/`?\n` 与 lambda/let/setq/
  message/format 等内建不计；inspect code
  收 `.el`，不支持扩展名文案尾部更新为
  「…Scheme、Common Lisp 与 Emacs Lisp」，
  69 个旧语言守卫文案同步（454–458 批拒绝
  用例由 `.el` 改 `.fnl`；改文档前 grep 旧
  测试 test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md
  同步。残余：跨语言其余（Fennel 等）与各
  语言本地文件解析；Emacs Lisp 的
  load-path/feature 映射解析本地文件、
  require 导入名登记（跨文件引用靠
  autoload 名与同文件定义纳入 watched）、
  参数/局部变量同名遮蔽未做；Common Lisp/
  Scheme/Racket/Clarity/Sway/Cadence/
  OpenSCAD/Modelica/ISPC/OpenCL/CUDA/Slang/
  WGSL/Metal/HLSL/GLSL/WebAssembly/Assembly
  等既有各语言、电子表格与 PDF 残余不变。
  工具总数仍 66。
- **第 460 批代码图谱跨语言第七十一步 Fennel**
  （459 批残余「跨语言其余（Fennel
  等）」，`.fnl` 此前明示拒绝）：解析顶格
  `(fn/lambda/λ name [params] ...)` 与
  `(macro name [params] ...)`（function，
  name 可为多重符号 `M.foo`/`M:foo`，登记
  末段、字段定义导出）/`(local/var/global
  name value)`（const，value 为匿名
  fn/lambda/λ/`#(...)` 时 function）/解构
  `(local {: a :b c} ...)`·`(local [x y]
  ...)`（逐名 const）定义，同名同 kind
  只登记首个；缩进定义与参数名不登记。
  导出认文件末尾顶格表字面量（模块返回
  表，`{: name}` 简写与 `{:key name}` 值
  名，嵌套表内不算）、末尾裸模块表符号、
  多重符号字段定义与 global 定义。
  `(require :mod)` / `(require "mod")` /
  `(include :mod)` / `(require-macros
  :mod)` 登记导入边（无 fennel.path 搜索
  路径映射 external、resolvedFile 为
  null，同 Lua require 口径），`(local
  name (require ...))` 登记本地名、解构
  绑定登记解构名，`(import-macros
  {: name} :mod)` 登记宏名；导入形式不算
  引用。`;` 注释、字符串与 `[[ ]]` 长
  字符串整段剥离不误报；函数调用
  `(name args)` 计调用，变量用法计引用，
  多重符号基名 `util.setup`/`M.render`
  计引用不算调用、成员名不计，关键字
  `:name`、引号符号 `'name`、准引用
  `` `name `` 与 fn/let/set/print/table 等
  内建不计；inspect code 收 `.fnl`，不
  支持扩展名文案尾部更新为「…Common
  Lisp、Emacs Lisp 与 Fennel」，70 个旧
  语言守卫文案同步（454–459 批拒绝用例
  由 `.fnl` 改 `.janet`；改文档前 grep 旧
  测试 test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md
  同步。残余：跨语言其余（Janet 等）与各
  语言本地文件解析；Fennel 的 fennel.path
  搜索路径映射解析本地文件、set/tset 字段
  赋值定义登记、参数/局部变量同名遮蔽、
  成员调用引用（`obj.method()`/
  `obj:method()` 成员名不计）未做；Emacs
  Lisp/Common Lisp/Scheme/Racket/Clarity/
  Sway/Cadence/OpenSCAD/Modelica/ISPC/
  OpenCL/CUDA/Slang/WGSL/Metal/HLSL/GLSL/
  WebAssembly/Assembly 等既有各语言、电子
  表格与 PDF 残余不变。工具总数仍 66。
- **第 461 批代码图谱跨语言第七十二步 Janet**
  （460 批残余「跨语言其余（Janet
  等）」，`.janet` 此前明示拒绝）：解析顶格
  `(defn/defn-/defmacro/defmacro- name
  [params] ...)`（function）/`(def/def-/
  var/var-/defglobal/defdyn name value)`
  （const，value 为匿名 `(fn [params]
  ...)` 或 `|( ...)` 短函数时 function）/
  解构 `(def {:a a} ...)`·`(def [x y]
  ...)`（逐名 const）定义，同名同 kind
  只登记首个；缩进定义与参数名不登记。
  导出认默认公开，`-` 后缀形式与
  `:private` 元数据不导出。`(import
  ./helper :as h)` / `(import spork/json)`
  / `(use ./shared)` / `(require "mod")` /
  `(dofile "file")` 登记导入边：相对路径
  按本文件目录解析本地 `.janet` 文件（无
  后缀补 `.janet`），裸模块路径无
  JANET_PATH 搜索映射不猜、external、
  resolvedFile 为 null；`:as` 别名与
  `:only` 清单登记名字，无选项 import
  登记模块末段，`:prefix` 与 use 整环境
  不逐名登记，`(def name (require ...))`
  登记本地名；导入形式不算引用。`#` 注释、
  字符串与反引号长字符串整段剥离不误报；
  函数调用 `(name args)` 计调用，变量用法
  计引用，模块限定基名 `helper/run` 计引
  用不算调用、成员名不计，关键字
  `:name`、引号符号 `'name`、准引用
  `~name` 与 defn/let/print/string 等内建
  不计；inspect code 收 `.janet`，不支持
  扩展名文案尾部更新为「…Emacs Lisp、
  Fennel 与 Janet」，71 个旧语言守卫文案
  同步（454–460 批拒绝用例由 `.janet` 改
  `.hy`；改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md
  同步。残余：跨语言其余（Hy 等）与各
  语言本地文件解析；Janet 的 JANET_PATH
  搜索路径映射解析本地文件、元数据表
  `{:private true}` 导出判定、参数/局部
  变量同名遮蔽、成员调用引用（`mod/name`
  成员名不计）未做；Fennel/Emacs
  Lisp/Common Lisp/Scheme/Racket/Clarity/
  Sway/Cadence/OpenSCAD/Modelica/ISPC/
  OpenCL/CUDA/Slang/WGSL/Metal/HLSL/GLSL/
  WebAssembly/Assembly 等既有各语言、电子
  表格与 PDF 残余不变。工具总数仍 66。
- **第 462 批代码图谱跨语言第七十三步 Hy**
  （461 批残余「跨语言其余（Hy
  等）」，`.hy` 此前明示拒绝）：解析顶格
  `(defn/defn/a/defmacro/defreader
  [装饰器] name [params] ...)`（function）/
  `(defclass [装饰器] Name [基类] ...)`
  （class，块内缩进 defn 按 method）/
  `(setv/setx name value)`（const，value
  为匿名 `(fn [params] ...)` / `(fn/a
  ...)` 时 function）/解构 `(setv [a b]
  ...)`（逐名 const）定义，同名同 kind
  只登记首个；函数内缩进定义与参数名
  不登记。导出认 `(export [name ...])`
  清单，无清单按 Python 约定下划线前缀
  不导出。`(import .helper [a [b :as
  c]])` / `(import ..pkg.mod)` /
  `(import mod :as alias)` / `(require
  .macros [macro])` 登记导入边：相对
  导入（前导点）按本文件目录解析本地
  `.hy` 文件，裸模块无 Python sys.path
  搜索映射不猜、external、resolvedFile
  为 null；裸 import 登记首段名，`:as`
  别名与方括号清单逐名登记，`*` 整模块
  不逐名登记；导入/导出形式不算引用。
  `;` 注释、字符串与括号字符串
  `#[[ ... ]]` 整段剥离不误报；函数调用
  `(name args)` 计调用，变量用法计引用，
  属性基名 `util.setup` 计引用不算调用、
  成员名不计，关键字 `:name`、引号符号
  `'name`、准引用与 defn/let/print/len
  等内建不计；inspect code 收 `.hy`，
  不支持扩展名文案尾部更新为「…Fennel、
  Janet 与 Hy」，72 个旧语言守卫文案
  同步（454–461 批拒绝用例由 `.hy` 改
  `.carp`；改文档前 grep 旧测试
  test-docs-facts/test-docs-bilingual：
  语言列表 0 命中）。docs/code-graph.md
  同步。残余：跨语言其余（Carp 等）与各
  语言本地文件解析；Hy 的 Python
  sys.path 搜索路径映射解析本地文件、
  setv 多对赋值与属性赋值定义登记、
  参数/局部变量同名遮蔽、成员调用引用
  （`obj.method()` 成员名不计）未做；
  Janet/Fennel/Emacs Lisp/Common Lisp/
  Scheme/Racket/Clarity/Sway/Cadence/
  OpenSCAD/Modelica/ISPC/OpenCL/CUDA/
  Slang/WGSL/Metal/HLSL/GLSL/
  WebAssembly/Assembly 等既有各语言、电子
  表格与 PDF 残余不变。工具总数仍 66。
