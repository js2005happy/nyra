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
