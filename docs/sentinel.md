# Sentinel 加固与审批套件

> 第 3 批（nanoMuse 第 8 件 + Poki 第 2/3/4/11 件 + Mika P5）。
> 核心思想：审批不能被绕过去——污点、警告、敏感工具、审批绑定，
> 每一层都有自己的硬约束，快路径一个都跳不过。

## 污点追踪（taint tracking）

本轮读过隐私数据后，对非白名单主机的对外发送**一律先问，自动模式
也不例外**（nanoMuse Sentinel 的 taint tracking）。

- **染色**：隐私数据工具（`PRIVATE_DATA_TOOLS`，与致命三元组腿 1
  同一张表：读文件、读记忆、读邮件、读短信等）执行成功后，本轮染上
  污点；每轮开始前清零（与三元组同款，见 `runLoopInner`）。
- **拦截**：染色后，对外发送类工具（`http_post` / `web_fetch` / `shell`
  （命令里的 URL）/ `gmail_send` / `slack_send` / `mcp`）的目标主机
  不在白名单时，强制走人工审批链。`web_search` 与 `browser_navigate`
  不走——前者目的地是本机已配好的搜索服务，后者是用户亲手指定的导航，
  都不是“把数据发到一个陌生主机”。
- **白名单（默认）**：`github.com`、`api.github.com`、
  `raw.githubusercontent.com`、`wikipedia.org`、`pypi.org`、
  `files.pythonhosted.org`（搜索 / 维基 / GitHub / PyPI 一类公开只读源）。
  子域名也放行（`api.github.com` 算 `github.com` 的子域名）。
- **邮件 / 聊天发送**：没有“主机”可言，染色后一律先问。
- **shell 命令里没 URL**：不拦截（没有可见的对外目的地）。
- **full 模式**：非敏感工具本来直接放行，染色后仍须先问；无人可问就
  拒绝（与致命三元组在 full 下无人可问的处理一致）。审批摘要里写清
  污点原因，人批的时候能看到为什么被拦。
- **事件**：`sentinel_taint_set`（染色跃迁时发一次）、
  `sentinel_taint_blocked`（拦截时）。

污点与致命三元组是两条独立的护栏：三元组看“三条腿齐不齐”，污点看
“本轮读没读过隐私数据、往哪发”。两条都满足时，拦截原因以三元组为准。

## grant key（审批绑定工具 + 目标）

一次审批只绑定一个工具 + 一个目标，带作用域与过期（nanoMuse Sentinel
的 grant keys）。

- **作用域**：`once`（只用一次）、`session`（到进程结束）、
  `until-restart`（到重启，同 session）、`24h`（24 小时后过期）、
  `always`（不过期，仍可吊销）。
- **绑定**：key = `工具::目标`（目标截断到 200 字符）。目标不同不通用，
  工具不同不通用。
- **记 grant 的时机**：用户在 approveFn 里批了“始终允许”（带 scope）
  时，顺手记一条 grant key（`session` → `session`，`project` →
  `always`）；也可以由调用方在用户明确授权后调 `grantToolTarget` 记。
- **敏感工具永远不用 grant key**：`gmail_send`、`slack_send`、`http_post`、
  `memory_forget`、`memory_delete`——上次批过，这次仍要问。
- **警告永不豁免**：本次调用已出过警告（`ctx.sentinelWarned`，或
  judge/启发式升级）时，grant key 当次失效。
- **吊销**：`revoke` / `revokeAll`，随时可吊销；`once` 用过的、过期的
  自动失效。
- **事件**：`sentinel_grant_used`（用了哪条 grant，第 3 批已发）；
  `sentinel_grant_revoked` 仍未发出（第 8 批，第 12 批复查过仍是
  这样）——`GrantKeyStore.revoke` 没有运行时调用方（内存存储，进程
  结束即失效；没有 CLI/界面入口调它；过期清理不是吊销），等吊销
  入口接上后再发，不造假。

grant key 存在 `ToolContext` 里（内存态，进程结束即失效；`always`
也不跨进程）。它与 RuleStore 的“始终允许”规则是两条记录，互不替代：
RuleStore 管“别再问我”，grant key 管“这次审批只绑这个工具 + 这个目标”。

## 敏感词

支付 / 转账 / 提交订单 / 发送 / 删除等动作词（中英），命中即敏感，
供审批绑定与 Hands 坐标信任共用（见 `docs/phone-skills.md`）。
误判宁可多问一次。

## 审批绑定

一次审批只绑定一个动作 + 一个 App + 一组所见控件；App 变了、控件的
文字/类型变了、控件少了或多了，**都重问**（Poki 审批绑定）。

- 绑定：`bindApproval({ tool, app, action, controls, summary })`，
  `controls` 从读屏快照里取（`controlsFromSnapshot`：id + 文字 + 类型）。
- 复核：`verifyApprovalBinding(binding, { app, controls })`——App 必须
  相同，控件集合必须完全一致。
- 审批批的是“在那个屏幕上按那个按钮”，不是“随便按”。

手机操作循环已接上（第 13 批）：tap / type 的目标文字含敏感词时，循环
先查进程内绑定表（key 为 `phone_action::<App>::<动作>`），有绑定且
复核通过直接放行，复核失败记 `approval_recheck_failed` 并重问；没
绑定就调审批回调问用户（CLI 复用 `src/approvalUi.ts` 的终端审批选择
器），批了建绑定、记 `approval_bound`；没接回调、回调拒绝、回调抛错
都拒绝，不自动放行。绑定只在进程内有效，不落盘；事件只记
approval_id / 工具 / App（复核失败只记 approval_id / 原因），不记
正文与快照全文。

### 倒计时读数例外

倒计时读数变小、且减少的秒数不超过经过的秒数 + 2 秒容差，才放行；
读数变大（倒计时往回走）一律重问——那不是倒计时，是别的数。
`isCountdownConsistent(prev, now, elapsedMs)`。

## 自动分类器

Permissive / Balanced / Strict / Ask All 四档，**默认关**（Poki
自动分类器）。

| 档位 | 能批什么 |
| --- | --- |
| `off` | 分类器关了，不调用 |
| `ask-all` | 什么都不批，只记录不决策 |
| `strict` | 只批写文件 / 改文件（非保护路径） |
| `balanced` | strict + 读网（`web_fetch`，只读拉网） |
| `permissive` | balanced + 除敏感工具外的所有变更工具 |

硬约束（任何档位都一样）：

- 敏感工具（`ALWAYS_ASK_TOOLS`，含 `http_post`）批不了。
- 被保护的文件批不了。
- 警告 / 升级 / 污点 / 三元组一出现，分类器不问，直接走人工。
- 分类器只在 auto / creator 模式下问；full 模式下非敏感工具本来就
  直接放行，不需要分类器。

配置：`config.json` 的 `classifier_tier` 字段（`off` / `permissive` /
`balanced` / `strict` / `ask-all`，默认 `off`）。本批先给**规则版**
分类器（`createRuleClassifier`，按档位与工具风险判定）；模型版由
调用方通过 `ctx.autoClassifier.decide` 注入。分类器的每次决定都记
`classifier_decided` 事件（工具、档位、决定）。

## 交接 Done 环

交接后等用户点 Done，最长 **10 分钟**（Poki handover + Mika P5）：

- `createHandoverSession`：建一个交接会话（App、原因、详情）。
- 用户点 Done：`markHandoverDone`——交还，`resumeNote` 告诉模型
  “用户接手了一会，再看一遍”，交还后重截图再继续。
- 10 分钟没点 Done：`checkHandoverTimeout`——交接作废，任务不续跑。
- `abandonHandover`：主动放弃交接。
- Done 信号：手机端 / 桥在用户点 Done 后写 `~/.nyra/phone-handover-done.json`
  （与 `phone-stop.json` 同一做法）；`waitForHandoverDone` 每 500ms
  看一次信号文件，最多等到 deadline。
- 事件：`handover_done`、`handover_timeout`。

密码框输入变交接：输入动作遇上密码框，输入自动变交接
（`typeActionNeedsHandover`），别替用户输密码。见
`docs/phone-operation.md` 的交接一节。

## 锁屏审批卡

不用打开 App 也能批（允许 / 拒绝 / 停止），等最多 **115 秒**
（Poki 锁屏审批）。

- `createApprovalCard`：建一张卡（工具、摘要、目标、提问设备）。
- `decideApprovalCard`：决定一张卡；已决定的卡不再改。
- 三种决定：`allowed`（放行这一次）、`denied`（拒绝这一次）、
  `stopped`（整个任务停下，不只是拒绝这一次）。
- 卡记进 `~/.nyra/approval-cards.jsonl`（0600，append-only）。
- 中继请求超时 180 秒（`HUB_REQUEST_TIMEOUT_MS`）。
- 事件：`approval_card_decided`。

锁屏卡是 hub 审批的呈现层：`nyra hub card <审批 id> <allow|deny|stop>`
决定它，见 `docs/hub.md`。

## 已知限制

- 污点白名单是默认配置，暂不支持用户在界面上改（改 `sentinelAllowlist`
  须调代码或等配置入口）。
- grant key 只在内存里，进程重启后失效（`always` 也不跨进程）。
- 自动分类器本批只有规则版；模型版须调用方注入 `decide`。
- 审批绑定的复核只认“控件集合完全一致”，屏幕上多一个横幅也会重问——
  这是刻意的（宁可多问一次）。
