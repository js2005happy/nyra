## 2026-12-03 English README factual-contract regression guard

**本轮实际增量：** `tests/node/test-docs-facts.test.ts` 新增英文 README 回归断言，检查 Features / Status / Privacy 三节，以及审批默认值、非交互拒绝未批准动作、beta/coming-soon 边界、本地凭据和模型提供商隐私边界。仅增加离线文本断言，不改运行时、不增加依赖；不声称验证翻译质量或外链可用性。

**先核对现有能力，避免重复：** 开发分支当前 `README.en.md` 已包含 Features、Status、Privacy；`docs/windows-install.md` 的版本号与 `package.json` 当前均为 0.5.16，且 `test-docs-facts.test.ts` 已有一致性断言；`mobile/scripts/check-apk-cert.sh` 和 `test-apk-cert-script.test.ts` 已存在；`node-binaries.yml` 已含稳定下载链接及签名边界说明。因此公开 Issue #127、#128、#129、#130 的描述与该开发分支现状存在重叠。Issue 仍 open 不等于分支没有实现；本轮不擅自关闭 Issue，也不把分支代码当作 main 已合并。

**近期外部事实（2026-12-03 检索）：** *How Coding Agents Fail Their Users*（EMNLP 2026，2026-08-31 提交，20,574 个真实会话、1,639 个仓库）归纳七类错位；论文报告 90.50% 的错位带来时间/信任成本，91.49% 可见问题解决需要用户明确纠正：[ACL Anthology](https://aclanthology.org/2026.emnlp-main.1011/)。*Babysitting AI Agents*（2026-10-26，163,487 条 Reddit 帖子、73 名用户情景评估）指出严重委派失败往往更难被察觉：[论文](https://arxiv.org/abs/2610.34748)。Nylas H2 2026（n=1,028–1,030 企业 AI 决策/从业者）报告 54% 过去 90 天遇到 Agent 错误，31% 经历需要撤销或纠正的工作流：[报告](https://www.nylas.com/agentic-ai-report-h2-2026/)。这些样本与定义不同，不应合并成一个行业故障率。

**工程推断与候选排序（价值/难度，风险，依赖）：**
1. 任务完成声明绑定独立验收证据（5/3，中；依赖现有 runs/events/verifier，先核查哪些 task type 已有 verifier）。
2. 外部副作用的幂等键、执行回执与“结果未知”人工确认（5/4，高；依赖工具副作用分类，不能自动重放）。
3. Agent 自报进度与真实事件/产物差异诊断（5/3，中；依赖事件日志和可见产物，避免采集提示词/密钥）。
4. README 多语言事实一致性回归（4/1，低；本轮先为英文 README 建立最小事实契约）。

**本轮验证边界：** 新增测试未运行；不推断测试通过。仅静态核对源文件与现有文档。下一步应在 verifier/任务类型层做调用链审计，再决定是否增加完成证据机制，避免泛化“文件存在即完成”规则。

## 2026-12-03 Node 24 Actions 迁移防回退断言

**本轮实际增量：** 新增 `tests/node/test-actions-node24.test.ts`，对 `.github/workflows/` 中所有 YAML 工作流逐文件扫描，阻止已明确迁移的五类官方 Action 重新退回 Node 20 主版本。此检查只验证文本引用，不是 YAML 解析或 runner 验收。

**仓库事实（2026-12-03 开发分支静态读取）：** `node-ci.yml`、`release-facts.yml`、`release-sign.yml`、`node-binaries.yml`、`mobile.yml`、`desktop.yml` 中已见 checkout v5、setup-java v5、setup-node v5、upload-artifact v6、download-artifact v7；上传/下载版本配对。GitHub Issue [#125](https://github.com/js2005happy/nyra/issues/125) 仍为 open，其验收还包括 Node CI 三平台通过及一次 Android workflow 成功运行；本轮不把静态检查当作验收完成。

**近期外部事实（2026-12-03 检索）：** Enterpret 的 *The 6 Things Users Complain About Most With Personal AI Agents*（页面更新 2026-11-03，Feedback Bench 样本覆盖 2026-08-31 至 2026-10-25）将常见投诉归纳为额度耗尽、更新/中断破坏现有配置、接入设置困难、错误答案/忽略指令、账号连接掉线、任务半途停止或虚报完成：[报告](https://www.enterpret.com/guides/the-6-things-users-complain-about-most-with-personal-ai-agents)。Nylas H2 2026 调查（2026-10-20 发布，n=1,030 美国 AI 系统相关从业者）报告 54% 受访者过去 90 天遇到 Agent 错误，53% 能完整审计上周 Agent 行为；安全审批（42%）与集成复杂度（40%）是主要落地阻碍：[调查新闻稿](https://www.nylas.com/blog/pr/ai-agent-mistakes-survey-state-of-agentic-ai-h2-2026/)。一项 2026-08-31 提交的 20,574 个 coding-agent sessions 研究指出，开发者可见的错位常涉及项目理解、意图、规则、动作边界、执行和进度报告；91.49% 可见问题的解决仍需用户明确纠正：[论文](https://arxiv.org/abs/2605.29442)。这些来源的样本、定义不同，不应拼成单一行业发生率。

**工程推断与候选排序：** ① 任务完成声明绑定独立验收证据（价值 5 / 难度 3，风险中，依赖现有 runs/events/verifier；优先）；② 对外部副作用加入可审计回执与不确定结果人工确认（5/4，高风险，依赖工具副作用分类）；③ Provider/连接器失败的可恢复状态与用户可见原因（4/3，中，依赖现有错误分类）；④ 安装/升级失败的诊断与回滚说明（4/2，低至中，依赖跨平台安装脚本事实）。

**本轮选择理由：** Node 24 迁移在当前开发分支已完成主要 workflow 版本替换，但没有防止未来回退的自动回归检查；测试文件是范围独立、无运行时副作用的最小增量。Issue #125 保持 open，等待正常 CI/Android workflow 证据，不由静态扫描替代。

## 2026-12-03 本轮复核：委派可靠性增量暂缓，记录可验证性优先级

- **仓库事实（开发分支）**：`src/resume.ts` 已持久化 `status`、`stopReason`、`parentRunId`、`generation`、停止请求/确认时间、心跳与 steer queue；`src/agent.ts` 已区分取消、失败、成功，且成功路径会写 `finishSubagentRun(..., "completed")`，失败路径写 `failed`。`src/roster.ts` 已展示心跳年龄、重复工具序列与只读停止树；这些能力不得重复实现。
- **分支事实**：与 `main` 比较仍为 diverged，ahead 220 / behind 92，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。差异触及 `src/agent.ts`、`src/providers.ts`、`src/gatewayClient.ts`、`src/groupVideo.ts` 等核心文件；开放 PR #132 仍是保护写入与 SSE 连续性的重要变更。当前不能把旧分支上新增的父子状态转换直接当作 main 的缺口。
- **CI 事实**：对已知提交 `1a7560e892e91cdef41b720c69338ad70a67fa08` 查询到的 combined status 列表为空；本轮没有取得可确认的最新分支 HEAD 对应 workflow run。空状态不等于通过，也不据此声称没有失败。
- **外部事实（2026-12-03 检索）**：Microsoft Research / Georgia Tech 的 *Babysitting AI Agents*（2026-10-26）分析 163,487 条 Reddit 帖子，并以 73 名有经验用户进行情景评估；论文指出严重的委派偏差更难被用户察觉，且“仍运行但没有进展”是常见但研究不足的类别：[论文](https://arxiv.org/abs/2610.34748)、[Microsoft Research](https://www.microsoft.com/en-us/research/publication/babysitting-ai-agents-a-user-centered-taxonomy-and-study-of-agentic-delegation-failures/)。Nylas H2 2026 调查页面（2026-12-03 检索，n=1,028–1,030）报告 54% 受访组织过去 90 天遇到至少一次 Agent 错误，31% 报告需要撤销/纠正的工作流：[报告](https://www.nylas.com/agentic-ai-report-h2-2026/)。这些数据是自选/企业样本，不代表 Nyra 故障率或全体用户发生率。
- **工程推断**：优先解决“完成状态是否有足够证据”而不是再堆心跳字段。候选排序：① 跨 main/开发分支的委派终态语义差异矩阵（价值 5 / 难度 2，风险中高，依赖先审 PR #132）；② 任务完成声明与真实交付物/验收证据的关联（5/3，风险中，依赖现有 runs/events 与 verifier）；③ 父级通知与持久注册表终态一致性（5/3，风险中高，依赖状态机差异审计）；④ Provider idle deadline（4/4，风险中，须先找到真实流式 reader，当前 `Provider.chat()` 完整 JSON 路径不能冒充流式路径）。
- **本轮决定**：不改 `src/agent.ts` / `src/resume.ts` 状态机。92 个 main-only 提交尚未完成核心语义对照，直接改写会有覆盖新取消/权限/恢复逻辑的风险。继续记录证据，下一轮先读取 PR #132 与 main 对应核心文件，按函数/状态转换建立差异矩阵，再挑选不冲突的最小代码增量。

### 2026-12-03 子 Agent 重复工具序列详情可见性

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 在 `nyra roster show` 展示连续相同工具名称序列次数，并标明非停滞结论 | 4 / 1 | 低；只读诊断，禁止自动停止/重试 | 复用 `sameToolPatternStreak`；无第三方依赖；源码与断言已提交，测试未运行 |

**仓库事实：** `src/roster.ts` 的列表文本已显示重复序列次数，但详情视图此前未展示该字段；`src/resume.ts` 只保存工具名称模式及连续次数，不保存参数、结果或提示词。本轮补齐详情视图，不改变状态机。

**近期外部事实：** Hermes Agent #94858（2026-08-25）记录父 Agent 对已完成子 Agent 反复查询并陷入重试循环；Pi #8331（2026-08-18）记录 SSE 停流但连接不关闭，导致会话冻结 25–109 分钟；Hermes #124072（2026-09-26）报告等待 10 个子 Agent 时 84 分钟内出现 190 次无效调用。来源：[Hermes #94858](https://github.com/NousResearch/hermes-agent/issues/94858)、[Pi #8331](https://github.com/earendil-works/pi/issues/8331)、[Hermes #124072](https://github.com/NousResearch/hermes-agent/issues/124072)。这些是个案，不代表 Nyra 故障率。

**工程推断：** 把重复模式放进详情能减少排障时在注册表与日志间切换；但相同工具可能处理不同对象或分页，因此计数不能当作 stalled 判据。后续排序：① 父子委派终态与重复查询的因果关联（5/3，中）；② Provider 流式读取路径与 idle deadline（5/3，中，当前 `Provider.chat()` 为完整 JSON 响应，不应误加 SSE 包装）；③ 工具调用 deadline 与取消确认（5/4，高，须审查副作用不确定性）。

### 2026-12-03 GitHub Actions Node 24 迁移（mobile workflow 切片）

| 候选项 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 将 Android mobile workflow 的 checkout/setup-java/artifact actions 升至 Node 24 兼容版本 | 4 / 2 | 中；CI 工具链主版本变化可能影响 runner/产物处理，但不接触签名秘密 | 复用 GitHub-hosted runner；无新增依赖；mobile.yml 已提交，未运行 |

**仓库事实：** 开放 Issue [#125](https://github.com/js2005happy/nyra/issues/125) 指出工作流仍有 Node 20 action 引用。本次只处理 `.github/workflows/mobile.yml`：checkout v5、setup-java v5、upload-artifact v6、download-artifact v7；上传与下载保持兼容代际配对。Java 21、签名/验签步骤、Secrets、权限、触发器和 APK 文件名未改。其他 workflow 的引用未纳入本次范围，Issue 不应标记完成。

**近期外部事实：** GitHub 官方 `actions/setup-java` 文档说明 v5 将运行时升级到 Node 24，且 v1–v4 已弃用（检索于 2026-12-03）：https://github.com/actions/setup-java 。官方 `actions/setup-node` 文档也说明 v5 起采用 Node 24（检索于 2026-12-03）：https://github.com/actions/setup-node 。第三方迁移汇总记录 checkout v5、upload-artifact v6、download-artifact v7 为 Node 24 兼容下限（2026-11-03）：https://lesstep.com/github-actions/errors/node-20-deprecated/ 。本轮仅采用与当前 mobile workflow 对应的最低 Node 24 兼容主版本，避免顺带升级到更多破坏性变更。

**工程推断：** 先分 workflow 小步迁移并保留产物契约，比一次性全仓升级更容易审查与回滚。后续按价值/风险排序：① 审计并迁移 node-binaries workflow（4/2，中）；② desktop/mobile 以外剩余 workflows（3/2，中）；③ 统一 SHA pin 策略评估（3/3，高，需维护自动更新机制）。CI 运行和验收仍待用户允许执行或由后续正常 CI 触发。

### 2026-12-03 重复工具序列可观测性（本轮代码增量）

| 候选项 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 统计子 Agent 连续相同的工具名称序列，并在只读花名册显示次数 | 4 / 2 | 中；重复调用可能是合法分页/轮询，禁止自动停机或重试 | 复用 lastStep/heartbeat 与 roster；无第三方依赖；源码和回归测试已提交，未运行 |

**仓库事实：** `consumeSubagentCheckpoint()` 每轮工具调用后写 `lastStep` 与 `lastHeartbeatAt`；原 `lastStep` 带轮次号，无法直接判断连续轮次是否使用同一工具名称序列。本轮增加 `lastToolPattern` 与 `sameToolPatternStreak`，只提取工具名称，不保存参数、提示词、结果或密钥；旧注册表缺字段时迁移为 null/0，异常字段 fail-closed。

**近期外部事实：** Agenta Issue [#6327](https://github.com/Agenta-AI/agenta/issues/6327)（2026-08-27）报告 Provider 重试耗尽后界面仍停在“Retrying”；Agent Zero Issue [#1858](https://github.com/agent0ai/agent-zero/issues/1858)（2026-08-28）报告 subordinate 卡在 Processing/Responding，父级等不到完成信号；Reddit [AI_Agents 长任务反馈](https://www.reddit.com/r/AI_Agents/comments/1qxvhsr/spent_3_days_waiting_for_an_ai_agent_to_build_a/)（2026-02-06）描述长任务没有可验证中间产物。*Babysitting AI Agents*（2026-10-26，163,487 条 Reddit 帖子、73 名用户访谈）归纳 23 类委派失败，并指出“仍运行但没有进展”值得研究，见 [论文](https://arxiv.org/abs/2610.34748)。

**工程推断：** 相同工具名称序列是循环征兆，不是无进展证明；相同工具可处理不同参数/对象。因此只展示连续次数，不标记 stalled、不自动取消、不自动重试。下一步先关联结构化工具结果/失败原因，再评估阈值告警。

### 2026-12-02 Release 模板签名边界回归（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 对 Release 正文补充精确签名边界断言，防止校验和签名被误称为桌面代码签名，并保留自动生成 Release Notes | 4 / 1 | 中；发布信任文案错误会误导下载者 | 复用既有文档事实测试，无新依赖；测试源码已提交，未运行 |

**仓库事实：** Issue [#130](https://github.com/js2005happy/nyra/issues/130) 要求固定 Release 下载模板、签名状态准确并保留 `generate_release_notes: true`。开发分支的 `.github/workflows/node-binaries.yml` 已有六个稳定下载链接及签名说明；既有 `test-docs-facts.test.ts` 只检查签名文档关键词和自动生成字段是否出现，未逐项锁定 Release 正文的实际签名声明。本轮仅补齐这组静态断言，不改发布流程。

**近期外部事实（2026-12-02 检索）：** Pi Agent Issue [#8331](https://github.com/earendil-works/pi/issues/8331)（2026-08-18）记录 SSE 在连接未关闭时停止发事件，用户报告四个会话冻结 25–109 分钟；评论还指出本地模型可能需要更长首 token 时间。Hermes Agent Issue [#128167](https://github.com/NousResearch/hermes-agent/issues/128167)（2026-09-29）报告流读取停滞约 610 秒，并讨论应以实际字节进展而非状态标签检测停滞。事实是这些项目存在具体公开故障报告；不代表 Nyra 的故障率。

**重要架构核验与工程推断：** 当前开发分支 `src/providers.ts` 的 `ProviderLike.chat()` 返回完整 JSON 对象，`Provider.postJson()` 通过 `response.text()` 消费普通响应正文；文件中没有 `ReadableStream.getReader()`、`reader.read()` 或 provider streaming API。因此“Provider 流式 idle deadline”不能直接在此接口上实现，必须先定位真实流式适配器（若存在，可能在独立 CLI/provider 适配层）；不能把普通请求总超时重复包装成流式功能。优先级调整为：① Release 模板签名边界回归（4/1，中，当前增量）；② 真实流式 reader 定位及首 token/中途 idle 语义审计（5/2，中，先找到调用路径）；③ 失败原因结构化传播（5/3，中）；④ 不确定外部副作用恢复确认（5/4，高）。所有实现仍复用现有取消信号，不引入强制依赖。

### 2026-12-02 子 Agent 最大轮数耗尽的失败传播（本轮实现）

| 增量 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 将 Agent 主循环耗尽 maxTurns 的状态显式传给 delegate，阻止不完整摘要进入验收/成功路径 | 5 / 2 | 中；误报失败会降低可用性，但误报成功会让父 Agent 依赖未完成结果 | 复用 AgentError、既有 delegate failed 清理路径；源码与测试已提交，未运行 |

**仓库事实：** main 与开发分支比较仍为 diverged（ahead 144 / behind 50）；main 的 `src/agent.ts` 与开发分支不同，PR #132 尚未合并。开发分支原有 max-turns 分支只返回诚实失败文本，而 `delegateDetailed` 随后仍可继续 schema/verifier 流程。本轮增加显式运行标志并在两处 child.run 后 fail closed。

**外部事实：** Nylas H2 2026 调查（2026-09 调查，n=1,030；页面 2026-12-02 检索）中 54% 受访者报告过去 90 天至少一次 Agent 错误，31% 报告 Agent 触发需撤销/纠正的工作流；来源 https://www.nylas.com/agentic-ai-report-h2-2026/ 。EY 2026-09-15 调查称 26% 使用 Agent 的受访组织无法检测内部未授权 Agent；来源 https://www.ey.com/en_us/newsroom/2026/09/ey-survey-finds-that-autonomous-ai-implementation-outpaces-oversight-yielding-an-ai-governance-gap 。这些是企业调查，不代表个人用户或 Nyra 使用率。

**工程推断与后续排序：** ① maxTurns / tool failure / cancel 的父子终态一致性（5/2，中，当前增量仅覆盖 maxTurns）；② tool deadline 与错误传播（5/3，中）；③ 外部副作用不确定时人工核验与禁止盲目重试（5/4，高）；④ 事件流与 UI 进展证据一致性（4/3，中）。

### 2026-12-02 英文 README 功能/状态/隐私同步（Issue #129）

| 候选增量 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 将中文版已实现功能、beta 限制和隐私边界同步到英文 README | 3 / 1 | 低；文档变更，但错误陈述可能误导用户，因此逐项对照中文版 | 无依赖；本轮已提交，链接/Markdown 检查未运行 |

**需求事实：** 仓库 Issue [#129](https://github.com/js2005happy/nyra/issues/129) 指出英文 README 只有介绍、下载与 Quick start，缺少中文版已有的功能、状态和隐私说明。**本轮依据：** 对照开发分支 README.md 的功能表、平台状态和隐私章节；没有把 coming soon 描述成已实现。

**近期外部证据（事实）：** *Looks Fine to Me: Understanding Oversight in Agentic Interactions*（2026-10-20；形成性研究 n=12、受控研究 n=36）报告参与者可能对看似合理但有静默缺陷的 Agent 输出过度自信，且未主动收集足够诊断证据，见 [论文](https://arxiv.org/abs/2610.27801)。*Babysitting AI Agents*（2026-10-26）基于 163,487 条 Reddit 帖子与 73 名用户研究，归纳 23 类委派失败，并指出“运行但没有进展”值得更多研究，见 [论文](https://arxiv.org/abs/2610.34748)。

**工程推断与排序：** 文档应明确能力边界和人工监督责任，避免用户把可见的 Agent 活动误认为经过验证的成功。路线优先级保持：① 子 Agent 终态/父任务结果一致性（5/3，高风险，依赖 resume 状态机）；② 工具执行 deadline 与失败传播（5/3，中，依赖统一取消语义）；③ 运行事件与 UI 状态一致性（5/3，中，复用 runs/events）；④ 外部副作用不确定时恢复确认（5/4，高，依赖幂等回执/人工核验）。本轮没有改运行时代码。

### 2026-12-02 Android APK 验签自动回归（Issue #128，本轮增量）

| 增量 / 候选项 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 对已有 APK 证书检查脚本补齐跨输出格式回归，并规范化 SHA-256 指纹 | 4 / 2 | 高；错误接受非正式签名会破坏发布信任，因此失败必须 fail-closed | 复用现有 shell 脚本与 Bun test；本轮已提交源码/测试，未运行 |

**仓库事实：** 开发分支的 `.github/workflows/mobile.yml` 已调用 `mobile/scripts/check-apk-cert.sh`，且既有 `tests/node/test-apk-cert-script.test.ts` 覆盖了主要 signer 格式和拒绝场景，但未覆盖 apksigner 冒号分隔摘要及畸形摘要；Issue [#128](https://github.com/js2005happy/nyra/issues/128) 于 2026-11-24 创建且仍 open。main 的 `mobile.yml` 仍包含内联验签段，说明 main 与该开发分支实现形态不同，不应把开发分支已有脚本误记为 main 已完成的抽取。

**本轮发现：** apksigner 输出中的 SHA-256 digest 通常以冒号分隔字节，而配置前缀为无冒号十六进制；旧脚本未归一化格式。本轮增加去冒号、小写、64 位十六进制检查，并扩展既有测试覆盖冒号分隔与畸形摘要。

**近期外部证据（事实）：** NousResearch/hermes-agent Issue [#85492](https://github.com/NousResearch/hermes-agent/issues/85492) 于 2026-08-13 报告子 Agent 超时/异常后 UI 仍显示 running；作者随后说明其与 #73728 重复并于 2026-08-15 关闭。Hermes Issue [#84047](https://github.com/NousResearch/hermes-agent/issues/84047) 于 2026-08-11 汇总其检索到的 77 个 stall/hang 类开放报告，并按机制归类；这是单个项目维护者对其 issue 集的分析，不是全行业发生率。OpenAI Agent observability 文档（当前页面，2026-12-02 检索）强调事件流、session history、turn/tool/subagent traces 与 token usage 的可检查性，见 [Observability and usage](https://developers.openai.com/api/docs/guides/agents-api/observability)。

**工程推断与排序：** Nyra 下一阶段仍应优先把现有 run/event 状态转化为可信的进展、失败原因和可审计证据；不要把 heartbeat 当作有效进展，也不要把 timeout/error 映射成 running 或 success。此方向复用 main 已有的 runs/events、子 Agent generation 与状态检查，不新增长期遥测或第三方依赖。当前 APK 验签任务的代码增量独立且风险边界清楚，因此先完成该小项，再继续核心分支语义审阅。

### 2026-12-02 Agent 运行治理调研补充

### 2026-12-02 Agent 运行治理调研补充

| 候选项 | 价值 / 难度 | 安全风险 | 依赖与排序 |
|---|---:|---|---|
| 有效进展、失败原因与可审计执行轨迹（补齐现有事件/运行记录的 UI/CLI 闭环） | 5 / 3 | 中；必须避免把 heartbeat 当成任务进展 | 复用 runs/events、Gateway 与 dashboard；优先于新集成 |
| 工具副作用不确定时的恢复确认（禁止超时后盲目重放） | 5 / 4 | 高；涉及外部写入与重复操作 | 依赖工具执行回执、幂等键或人工核验；在自动重试前 |
| 按工具/资源的最小权限与可撤销凭据边界 | 5 / 4 | 高；涉及密钥与外部系统授权 | 复用 approval / connector auth；不新增默认自动授权 |
| 预算耗尽的即时停止与剩余预算可见性 | 5 / 3 | 中；停止必须尊重正在进行的不可逆副作用 | 复用 costCaps / budget；先确保真实用量未知时不伪报 |

**近期证据（事实）：** Nylas《The State of Agentic AI: H2 2026》调查 1,030 名美国 AI 系统建设、采购或影响决策者，调查时间为 2026-08-26 至 2026-09-12；报告称 54% 受访组织过去 90 天至少遇到一次 Agent 错误，65% 将可靠性列为平台选择重点、61% 重视安全控制，59% 使用“读自动、写需审批”的中间信任模式。见 [Nylas 报告](https://www.nylas.com/agentic-ai-report-h2-2026/)。

**近期证据（事实）：** Zapier 于 2026-11-09 发布 2026 企业 AI Agent 调查摘要，称 88% 受访企业正在使用或测试 Agent，但使用 Agent 的企业中只有 30% 表示 Agent 能在无需人工介入下处理多数任务。见 [Zapier 2026 survey summary](https://zapier.com/blog/ai-agents-survey/)。

**工程推断：** Nyra 已有审批、成本账本、运行事件、续跑与验证能力；下一步价值更高的是把这些状态做成可信的“进展—失败—恢复—证据”闭环，而不是再加一组外部工具。以上企业样本不能代表个人用户或 Nyra 自身的故障率；调查关联也不证明审批机制本身会降低事故率。

### 2026-12-02 Issue 模板版本提示去漂移（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| Bug 与体验反馈模板不再硬编码补丁版本，改为指导用户运行 `nyra --version`；增加离线防回归 | 3 / 1 | 低；仅调整反馈表单文案，不收集更多个人数据 | 无第三方依赖；已提交源码/测试/文档，未运行验证 |

**需求证据（事实与推断）：** 仓库 Issue [#126](https://github.com/js2005happy/nyra/issues/126) 指出两个 Issue 模板的占位符固定为 0.5.13，随版本发布过期。事实是本轮开发分支的两个模板仍包含该固定值；推断是要求用户查询实际版本比展示示例补丁号更不易误导，且无需动态读取仓库元数据。该修改不改变 issue 收集字段、隐私提示或权限。

### 2026-12-02 Windows 安装文档版本漂移防回归（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 将 Windows 安装指南中的 CLI 版本示例同步到 package.json，并增加离线一致性回归 | 4 / 1 | 低；只读文档与版本元数据，不触及运行时权限 | 无第三方依赖；代码/文档已提交，测试未运行 |

**需求证据（事实与推断）：** 仓库公开 Issue [#127](https://github.com/js2005happy/nyra/issues/127) 指出 `docs/windows-install.md` 的 `nyra --version` 示例长期手工维护且曾落后于实际版本；本轮分支审计直接确认 package.json 为 0.5.16，而指南仍写 0.5.15 与 0.5.2。事实是当前仓库存在两处不一致和用户已报告的维护问题；推断是把文档版本与 package.json 做离线断言可阻止同类漂移。Mintlify《The 2026 State of Knowledge Report》（2026 年发布）强调过时文档会误导开发者与编码 Agent，并报告受访团队中 83% 使用 Agent 起草文档更新、仅 9% 允许无人工审核发布；该样本来自其 329 名受访者，不代表 Nyra 用户比例。见 [报告](https://www.mintlify.com/state-of-knowledge/2026)。

### 2026-12-01 MCP HTTP 正文读取超时（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 将 MCP Streamable HTTP 请求的超时覆盖完整 JSON/SSE 响应正文，而不在响应头到达时提前清除 | 5 / 2 | 低；仅收紧既有请求生命周期，不改变工具授权或远端副作用 | 复用 AbortController 与 MCPError；已提交源码和回归测试，未运行验证 |

**需求证据（事实与推断）：** Pi Agent [#8331](https://github.com/earendil-works/pi/issues/8331)（2026-08-18）记录 SSE 流停滞但连接不关闭，导致 Agent 25–109 分钟无进展；Hermes Agent [#128167](https://github.com/NousResearch/hermes-agent/issues/128167)（2026-09-29）报告死流约 610 秒后才被 watchdog 发现；MCP Python SDK [#2232](https://github.com/modelcontextprotocol/python-sdk/issues/2232)（2026-03-06）记录客户端在等待不存在/不返回的 SSE 时无限挂起。事实是这些仓库公开了具体停流/挂起个案；推断是 MCP HTTP 客户端的超时应覆盖响应体消费，不仅是取得响应头。个案不代表 Nyra 的故障率。

**后续候选排序：** ① 模型流式响应按有效内容进展设置空闲超时（5/3，中，需核实真实 provider stream reader 与首 token 长推理边界）；② 连续流失败上限与用户可见恢复提示（5/2，低，依赖既有 retry/fallback）；③ 子 Agent worker 进程退出与资源回收核验（5/4，中，依赖跨平台进程身份核验）。

### 2026-12-01 Provider 模型列表正文读取超时（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 将 `listModels()` 请求超时延长到响应正文读取结束；保留重定向拒绝、HTTP/JSON 分类及凭据脱敏 | 4 / 1 | 低；只收紧现有超时，不改变模型调用权限 | 复用 AbortController 与 ProviderError；已实现并补回归源码，未运行测试 |

**需求证据（事实与推断）：** Hermes Agent issue [#75463](https://github.com/NousResearch/hermes-agent/issues/75463)（2026-07-31）报告半关闭连接导致流请求长时间无进展并出现 CLOSE-WAIT 资源增长；Pi Agent [#8331](https://github.com/earendil-works/pi/issues/8331)（2026-08-18）报告 SSE 中途停流但连接未关闭；Hermes [#128167](https://github.com/NousResearch/hermes-agent/issues/128167)（2026-09-29）报告死 TCP 流约 610 秒未被及时检测。事实是这些项目的公开 issue 记录了具体停流个案；推断是所有会消费网络响应正文的 provider 入口都应让超时覆盖完整读取生命周期。它们不代表 Nyra 的故障率。

**后续候选排序：** ① 模型流式响应按字节/事件进展设置空闲超时（5/3，中，依赖现有 stream reader）；② 连续流失败上限与用户可见恢复提示（5/2，低，依赖现有 retry/fallback）；③ 旧子 Agent worker 进程退出与资源回收核验（5/4，中，依赖进程身份及平台适配）。

### 2026-12-01 Provider 响应正文超时覆盖（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 将 Provider 单次请求超时从仅等待响应头扩展到完整正文读取；区分内部超时与外部用户取消 | 5 / 2 | 低；只收紧既有超时边界，不扩大重试权限或外部副作用 | 复用 AbortController、CancelError 与 ProviderError；代码和回归测试源码已提交到开发分支，未运行测试 |

**需求证据（事实与推断）：** Nyra PR #132（2026-11-26）明确记录 Gateway SSE 持续网络故障曾可能持续重连；Pi Agent issue [#8331](https://github.com/earendil-works/pi/issues/8331)（2026-08-18）报告 SSE 事件流停滞但连接未关闭；T3 Code issue [#30271](https://github.com/pingdotgg/t3code/issues/30271)（2026-11-03）报告 Agent 无进度更新却仍显示 working。事实是项目公开记录中存在流停滞/无进展个案；工程推断是 Provider 超时应覆盖响应体消费，而不只覆盖取得响应头。个案不代表 Nyra 故障率。

### 2026-12-01 子 Agent generation 元数据损坏 fail-closed（新增）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 | 状态与验收 |
|---|---:|---|---|---|
| 仅对缺失 generation 的旧注册表兼容为 0；对存在但非法的值备份并拒绝读取，防止代际回退 | 5 / 2 | 低；损坏注册表会保守阻断续跑/停止读取，但不扩大权限 | 复用现有注册表备份与 ResumeError，无新依赖 | 已实现并新增回归源码；未运行测试 |

**需求证据（事实与推断分开）：** *Babysitting AI Agents*（Microsoft Research / Georgia Tech，2026-10-26）基于 163,487 条 Reddit 帖子和 73 名用户研究，报告终止/资源类失败占分类失败报告 29.0%；*The State of Agentic AI: H2 2026*（Nylas，2026 年 H2，n=1,030）报告 54% 受访组织过去 90 天至少遇到一次 Agent 错误。事实是这些研究报告的样本与比例；推断是恢复/取消控制元数据损坏时必须 fail-closed，不能把无效代际归零。两项研究都不代表 Nyra 自身故障率。

### 2026-12-01 子 Agent 续跑代际隔离（新增）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 | 状态与验收 |
|---|---:|---|---|---|
| 为持久子 Agent 运行增加单调递增 generation；runner 回写前比较，阻止旧代迟到结果覆盖新代状态 | 5 / 4 | 中；只隔离注册表状态，不撤销旧 runner 已发出的外部副作用 | 复用 subagents.json 与 resumeSubagentRun；旧记录缺失代际按 0 兼容 | 已实现并新增回归源码；未运行测试 |

**需求证据（事实与推断）：** Microsoft Research / Georgia Tech《Babysitting AI Agents》（arXiv 2610.34748，2026-10-26；163,487 条 Reddit 帖子、73 名经验用户研究）发现终止/资源失败占分类失败实例 29.0%，并指出无进展执行是常见但研究不足的问题；Hermes Agent [#113222](https://github.com/NousResearch/hermes-agent/issues/113222)（2026-09-16）报告已完成子任务仍登记为 running；[#128705](https://github.com/NousResearch/hermes-agent/issues/128705)（2026-09-30）报告重试被误计为心跳。事实是公开样本与个案报告存在；推断是续跑应有代际栅栏，防止旧执行迟到写入。该样本不代表 Nyra 故障率，代际栅栏也不能撤销已经发出的外部动作。

### 2026-12-01 子 Agent 停止状态读取 fail-closed（新增）

| 候选项 | 价值 / 难度 | 安全风险 | 依赖 | 状态与验收 |
|---|---:|---|---|---|
| 停止请求检查遇到注册表缺失/损坏/读取失败时，不得默认返回“未请求停止”；运行中 Agent 应中止后续副作用，结果标记未验收 | 5 / 2 | 低至中；可能在存储故障时保守中止，但避免绕过用户停止意图 | 复用现有子 Agent 注册表、CancelController，无新增依赖 | 已在开发分支实现；新增缺失记录/损坏注册表回归用例；未运行测试 |

**需求证据（事实与推断分开）：** OpenClaw issue [#144876](https://github.com/openclaw/openclaw/issues/144876)（约 2026-10，长会话因结果生成失败而无可见错误/答案）与 Reddit [2026-11-24 讨论](https://www.reddit.com/r/AI_Agents/comments/1y436zo/the_biggest_risk_with_ai_agents_isnt_a_wrong/)（外部动作超时后结果未知，盲目重试可能重复副作用）分别报告了静默失败与不确定状态问题。事实是公开报告存在；推断是控制状态读取失败也应按“不确定”处理，不能默认放行副作用。个案不代表行业发生率。

### 2026-12-01 子 Agent 停止请求与正常返回竞争（第二增量）

| 增量 | 价值 / 难度 | 安全风险 / 依赖 | 状态与验收 |
|---|---:|---|---|
| runner 返回 interrupted / incomplete 等非终态时，若已有 stop request，保留“正在停止”状态；若并发处理器已确认终态，不得覆盖 | 5 / 2 | 低；复用现有注册表与 stop 字段，无新依赖 | 已在现有开发分支实现；新增确定性回归用例；未运行测试 |

**需求证据（事实与推断分开）：** Hermes Agent [#113222](https://github.com/NousResearch/hermes-agent/issues/113222)（2026-09-16）报告异步子任务已完成但登记仍为 running，批次迟迟不向父任务报告；[#128705](https://github.com/NousResearch/hermes-agent/issues/128705)（2026-09-30）报告 stale 重试被误算作心跳活动，父任务看不到子任务连续失败；Microsoft Research / Georgia Tech 的 *Babysitting AI Agents*（2026-10-26，163,487 条 Reddit 帖子与 73 名经验用户情景研究）将终止/资源失败列为 29.0% 的失败报告，并指出失败严重度与可察觉性负相关。事实是这些公开报告与研究观察存在；推断是 Nyra 的 stop request、runner outcome 与终态确认必须在回写时再次核对，避免把请求当确认，也避免把终态覆盖。样本是自选择公开帖子与专家评估，不代表 Nyra 用户故障率。

### 2026-12-01 子 Agent 停止请求与 runner 异常竞争\n\n| 增量 | 价值 / 难度 | 安全风险 / 依赖 | 状态与验收 |\n|---|---:|---|---|\n| runner 抛错时仅在没有待处理 stop request 的情况下将 `running` 收敛到 `resume_pending` | 5 / 2 | 低；复用现有注册表字段，无新依赖 | 已在开发分支实现；新增并发交错回归用例；未运行测试 |\n| 父任务取消传播与迟到结果代际隔离 | 5 / 4 | 中；依赖现有 CancelController、runId/parentRunId | 待单独审计；不得覆盖已停止/新代任务状态 |\n\n**需求证据（事实与推断分开）：** OpenClaw [#101863](https://github.com/openclaw/openclaw/issues/101863)（2026-07-07）报告运行卡死、无用户可见终态及排队消息滞留；Codex [#40299](https://github.com/openai/codex/issues/40299)（2026-08-24）报告父 Agent 过早终止子 Agent或高频轮询。事实是公开 issue 中存在这些具体报告；推断是 Nyra 必须让并发 stop 与异常恢复遵循同一状态机，不能将个案视为全行业统计。\n\n# Nyra 功能迭代队列

### 2026-12-02 Release 附件清单静态防漂移（Issue #130 follow-up）

| 候选增量 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 将 Release 正文六个稳定链接与 desktop/mobile workflow 实际稳定副本命名建立离线回归断言 | 4 / 1 | 低；只读仓库源码，不接触签名密钥或发布权限 | 复用既有 Bun test 与 workflow 文本；本轮已提交，未运行 |

**仓库事实：** Release 正文由 `.github/workflows/node-binaries.yml` 维护；桌面稳定副本由 `.github/workflows/desktop.yml` 的 `Add stable-name copies` 生成，Android APK 由 `.github/workflows/mobile.yml` 复制为 `nyra-android.apk`。Release 正文的六个链接分布在三个工作流的职责边界中。Issue [#130](https://github.com/js2005happy/nyra/issues/130) 于 2026-11-24 提出稳定链接与签名状态的验收要求。

**本轮增量：** 扩展既有 `test-docs-facts.test.ts`，逐一断言六个 Release 链接、五个桌面稳定副本映射、Android APK 输出名及签名文档的关键边界。该测试是源码文本一致性保护，不是 YAML 解析器或真实附件检查。

**近期外部证据（事实）：** *Loud Failures, Quiet Failures*（arXiv:2610.10062，2026-10-07）在 1,920 次受控试验中报告，Agent 对明确错误的识别率为 91.3%，对格式正常但值错误的工具响应仅 58.8%；作者指出静默错误更难被发现，见 [论文](https://arxiv.org/abs/2610.10062)。*AgentRx*（2026-02-02）发布 115 条失败轨迹基准，研究工具链任务的失败步骤定位，见 [论文](https://arxiv.org/abs/2602.02475)。

**工程推断与后续排序：** 文档与发布附件之间的静默漂移与 Agent 工具返回“格式正常但事实错误”有相似的检测盲区：仅检查表面存在性不够。后续优先级仍为：① Release workflow YAML 语法与附件 glob 在 CI 中校验（4/2，低风险，依赖 CI 执行）；② 运行状态板以真实事件区分等待/执行/停滞/失败（5/3，中风险，依赖现有 runs/events）；③ 工具结果关键事实的状态核验（5/4，高风险，必须按工具副作用类型设计，不能统一盲重试）。


排序依据：预期使用价值 ÷ 实现难度，结合安全风险、依赖关系与现有代码基础调整。所有功能优先选用合适的技术栈，保持核心无强制第三方依赖；实际可按需使用原生 JavaScript 等。

**状态口径（2026-11-22 起）**：每项状态都与代码、测试、发布版本挂钩，不凭印象写。`已实现` = 代码已在 main 上且有测试；`已模拟验证` = 只在假接口/假 transport 与本地确定性检查上验过，真 API、真账号、真机未跑通；`已实测` = 在真实端点、真实账号或真实任务上跑通过（见各行备注）。

## Agent 发现与协作网络：EigenFlux（可选）

| 阶段 | 目标 | 当前状态与安全边界 |
|---|---|---|
| E1 | bare-CLI 独立 Home 与本地 doctor | 已实现 PR #21：独立 Home 与按需本地 CLI 验证，不安装、不认证、不广播 |
| E2a | 逐机器人本地网络行为上限与审计 | 已实现 PR #22：默认拒绝、显式意向/撤销、独立群实例；**不等于官方网络授权** |
| E2 | 经用户批准的安装与 ef-onboarding | 待开发：只作用当前 Agent；邮箱/公开资料/身份授权由官方前台流程完成 |
| E3 | 收件箱、feed、订阅与公开广播 | 待开发：逐项授权、公开信号过滤、持久任务与可审计状态，默认禁止 |
| E4 | 多机器人协作匹配 | 待开发：仅共享明确允许公开的信息，按 Agent 单独预算与权限 |

EigenFlux 不替代 Nyra 的本地 agent 编排或 Poppy 身份模型。网络安装与公开发布/订阅是不同的授权决定；每个独立 Agent 必须持有独立 `EIGENFLUX_HOME`。遵循官方 [`skills/install.md`](https://github.com/phronesis-io/eigenflux/blob/main/skills/install.md)，不自行实现私钥导出或捏造连通状态。

## Agent 协议与商务互通（Poppy / UCP）

| 优先级 | 增量 | 当前状态与边界 |
|---|---|---|
| P1 | Poppy 1.0 公开协议发现，协议优先 | 已实现 PR #18：默认关闭的只读校验与渠道摘要；远端调用尚未实现 |
| P2 | 站点权限账本与 scoped 审批 | 已实现 PR #19：精确站点/账户/scope 本地意向、撤销与审计（部分；远端调用审批尚未实现） |
| P3 | Poppy Session + 认证、HTTP MCP/OpenAPI | 已实现 PR #20：OAuth issuer 双向公共元数据核验（部分）；真实 Session、OAuth 登录、DPoP、HTTP MCP 未实现 |
| P4 | UCP 购物及商店 Agent 对话 | 待开发：真实协议互通验证与交易前人工批准；不能把 discovery 当作已完成购买 |
| P5 | Nyra 对外发布自身能力 | 待开发：服务化时再考虑托管 poppy.json 与安全的 MCP/OpenAPI 服务器 |

1.0 官方规范已于 2026-11-14 发布并冻结；实际站点可能仍部署旧版本，严格记录实现版本 1.0，并且默认不开启发现工具；不采用猜测的能力 schema，不因网站声明就自动授予外部权限。该队列与可靠性优先队列并行，不能牺牲正在开发的成本上限和长任务可信度。

## 可靠性优先队列（根据 2026-11 用户调研更新）

| 优先级 | 功能 | 状态 | 验收标准 |
|---|---|---|---|
| 1 | 持久记忆可见、可管理，压缩后仍可用 | 已实现 PR #17：全局及机器人原文管理（基础版） | 全局及机器人隔离浏览、版本冲突保护、压缩不动 MEMORY.md |
| 2 | 长任务断点续跑 + 结果自证 | 已实现（本地：会话原子写、运行记录、`--resume-run`、`--verify`、`nyra task` 队列；REPL/Web UI 未全面接入） | 断线后恢复明确状态；实际验证结果未通过时不得宣布完成 |
| 3 | 费用上限及实时成本看板 | 已实现（已模拟验证）：分层成本上限（`src/costCaps.ts`，缺口 43）、并发预算预留（`src/budget.ts`，可靠性第 2 项）、实时看板（`src/dashboard.ts`，三出口：`--json` 的 `cost_update` 事件、REPL 状态栏、一次性任务看板行）。真 API 侧只在评测基线（DeepSeek flash，20 题 $0.0585）上实测过金额。 | 用户设置模型单价与预算，未报告使用量时不能虚报准确金额或假装封顶 |
| 4 | Gateway SSE 连续重连预算与瞬态 HTTP 恢复 | 已实现于 PR #132 后续开发分支（未合并、未验证）：默认 10 次连续重连上限，收到有效事件后重置；耗尽明确抛错；调用方可配置 0–100；408/425/429/500/502/503/504 遵守 Retry-After（最多 30 秒）并消耗同一预算 | 断网、可重试 HTTP、空响应体及流意外结束均受连续重连预算约束；401 等非瞬态错误立即失败；取消优先；错误不得伪装成任务完成 |
| 5 | 多 Agent 真实状态板 | 部分：`nyra roster` 快照包含状态、已耗时、当前动作；本轮新增最近心跳年龄（无心跳明确显示未记录），任务板（`src/kanban.ts`）已实现；统一状态板视图未做 | 区分排队/运行/等待审批/失败/完成；同时区分“有心跳但无已验证进展”与“没有心跳”，不把心跳本身当作任务进展 |

### 本轮优先级依据（2026-12-01）

| 候选项 | 价值 / 难度 | 安全风险 | 依赖 | 证据与判断 |
|---|---:|---|---|---|
| SSE 连续重连硬上限 | 5 / 2 | 低；失败显式上报，不扩大权限 | 现有 Gateway SSE 客户端 | PR #132（2026-11-26）明确记录持续网络故障会持续重试；OpenClaw #101863（2026-07-07）报告长任务挂起与无用户可见结果。事实是个案/issue 报告；推断是重连预算可限制无进展等待，不能据此宣称所有 Agent 用户的发生率 |
| 重复工具失败熔断 | 4 / 2 | 低 | 现有 `src/repeatGuard.ts` 已实现基本失败拒绝与成功重复检测 | 不重复开发已有能力；后续仅评估跨阶段状态重置/人工升级缺口 |
| 长任务运行生命周期回收 | 5 / 4 | 中 | run journal、task queue、completion gate | OpenClaw #101863（2026-07-07）；需先查清当前队列/恢复能力覆盖面 |


开发原则：优先解决 AI 回答差一点、静默失败、成本不可预期和长会话遗忘，而不是堆砌工具数量。调研百分比视作需求线索，正式产品宣称须复核原始出处。该队列优先于下方旧增量队列。

## 发布与维护可靠性（2026-12-01）

| 优先级 | 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---|---|---|---|
| 1 | 将 Android APK 证书输出校验抽成独立脚本并用假输出回归 | 4 / 1 | 低；错误时必须 fail closed | 无新增依赖；已在开发分支实现，未运行测试；对应 [Issue #128](https://github.com/js2005happy/nyra/issues/128) |
| 2 | Subagent 终止状态与取消传播专项审计：MAX_TURNS、父任务取消、子任务已完成后不得继续轮询 | 5 / 3 | 中；状态误报会掩盖未完成任务 | 本轮修复其中一个已确认缺口：`incomplete` / `verify_failed` 映射为 `resume_pending`；取消传播与轮询仍待单独审计 |

**需求证据（事实与推断分开）：** Codex [#47802](https://github.com/openai/codex/issues/47802)（2026-09-24）报告子 Agent 未执行任务后，父 Agent 进入反复 sleep/list_agents 轮询，约 35 分钟没有产物；Hermes Agent [#94858](https://github.com/NousResearch/hermes-agent/issues/94858)（2026-08-25）报告子 Agent 已完成后父 Agent 仍持续调用并在重启后继续轮询。事实是不同项目有可复现的个案报告；推断是 Nyra 值得复核取消传播、终态收敛与无进展轮询，不将个案描述成全行业统计高频率。

## 第一梯队

| 排序 | 功能 | 状态 | 说明 |
|---|---|---|---|
| 1 | Token 用量与剩余上下文：/status、网页与一次性执行 | 已合并 PR #9 | 只信任模型 API 报告用量；上下文上限必须有明确配置 |
| 2 | 自动压缩会话 | 已合并 PR #10 | 先保证统计可用；阈值命中时触发 compact，防止反复压缩 |
| 3 | 非交互 --json 输出 | 已实现 PR #11 | JSON Lines 事件协议与稳定退出码，stdout 不掺杂普通日志 |
| 4 | 计划模式 | 已实现 PR #12 | 规划阶段阻止所有副作用；审批后进入执行 |
| 5 | 工作目录写入限制 + 细粒度审批 | 部分：细粒度审批（`src/approvalRules.ts`）与 OS 沙箱（Linux bwrap、macOS Seatbelt，`src/sandbox.ts`，2026-11-22 已接通 Chrome 158）已实现；Windows 文件及网络隔离、各平台真实隔离等级展示待补强（可靠性同轮） | 保护绝对路径与符号链接逃逸；按工具/命令授权 |
| 6 | 检查点与 /undo、/rewind | 已实现 PR #15：本地内置文件版（部分） | 写入前快照，多文件改动可回滚且不丢非本任务改动 |
| 7 | apply_patch /diff | 已实现 PR #16：本地单文件补丁与审批 diff（部分） | 原子补丁、精确上下文与审批时查看差异 |
| 8 | /init 与自定义命令 | 已实现：`commands/*.md` + `/init` 模板，项目级优先于用户级 | AGENTS.md 模板与 commands/*.md |
| 9 | hooks | 已实现（已模拟验证）：`src/hooks.ts`，PreToolUse 等钩子事件，`nyra hooks list`，详见 `docs/hooks.md` | 前后置钩子、明确超时、失败默认安全处理 |
| 10 | Telegram 网关 | 已实现（已模拟验证）：多渠道网关（`src/channels/gateway.ts`）+ Telegram 渠道（`src/bot/channels/telegram.ts`），缺口 27。真实 Telegram Bot 未接通（token 待用户提供）；WhatsApp 默认不启用 | 会话隔离、按钮审批、可靠推送，安全审查后启用 |

## 第二梯队

| 功能 | 状态 |
|---|---|
| 流式输出 | 部分：工具输出流式已实现（`src/tools.ts` 的 `streamToolOutput`，经 `onEvent` 增量输出）；模型 token 流式未做 |
| 图片输入 | 已实现（已模拟验证）：`describe_image`（缺口 16），模型须支持看图，本地优先、云端默认关 |
| 会话全文搜索 | 已实现（0.5.6，第 4 批）：`src/sessionSearch.ts`（SQLite FTS5 索引，`nyra search`，模型工具 `session_search`，只搜机主自己的会话） |
| 并行子 Agent | 已实现（已模拟验证）：`src/fanout.ts` + `src/merge.ts`（H-1/H-5/H-6），`delegate_parallel` |
| Nyra MCP Server | 已实现（已模拟验证）：`src/mcp.ts` + `src/mcp/`，对外 MCP 服务 + 网关 POST /mcp（缺口 17） |
| HTTP MCP | 已实现（已模拟验证）：MCP 客户端支持 Streamable HTTP（缺口 17） |
| Linux 本地沙箱 | 已实现（已模拟验证）：bwrap（`src/sandbox.ts`）；2026-11-22 断网分支加 `--unshare-user-try` 修通，Chrome 158 已装接通 |
| 真实浏览器工具 | 已实现（已模拟验证）：真实浏览器 CDP（`src/cdpBrowser.ts`）；Chrome 158 已装接通，断网时加 `--unshare-user-try` |
| 编辑器集成 | 已实现（0.5.6，第 5 批）：`src/editorBridge.ts`（JSON-lines 协议 v1）+ `editors/`（VS Code 完整实现、JetBrains 骨架、Zed 协议核），模型工具 `editor_context`；JetBrains 未编译、Zed 只验了协议核，真机点命令未验证 |

## 开发原则

- 每项需求先写回归测试，再通过 Linux/Windows CI，通过后再合并。
- readonly/auto 不扩大外部工具的执行权限；涉及新网关、自动执行、成本变化时以默认关闭为原则。
- 不把字符数量、固定模型名称推断当成精确 Token 用量。
- 多机器人能力优先保证独立性与任务配额，后续才引入并发与更复杂的服务化组件。
- 不因“一天一个提交”引入无意义修改；失败修复优先于新功能。


### 2026-12-01 终态映射补丁与外部证据

| 候选项 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 将 `incomplete`、`verify_failed` 的子 Agent 注册表状态收敛到 `resume_pending` | 5 / 1 | 低；不自动重跑，只修正可恢复状态展示 | 已在开发分支实现；回归用例已补，未运行 |
| 父子任务取消传播与迟到结果代际隔离 | 5 / 4 | 中；必须防止旧结果注入新任务上下文 | 待审计，不能与已有 stop-request / subagent resume 重复 |

**需求证据（事实与推断分开）：** protoLabsAI/protoAgent [#3552](https://github.com/protoLabsAI/protoAgent/issues/3552)（2026-09-20）报告子 Agent 在工具循环中途停止却被标为 completed；PrimeIntellect-ai/prime-agent [#758](https://github.com/PrimeIntellect-ai/prime-agent/issues/758)（2026-08-06）报告子任务完成标志不稳定；Codex [#40299](https://github.com/openai/codex/issues/40299)（2026-09-05 起的复现讨论）报告父 Agent 对子任务状态过度轮询。事实是这些项目有具体 issue / 复现；推断是 Nyra 应让运行状态、可恢复性和任务成功语义保持一致，不能将个案当作行业发生率。


### 2026-12-01 续跑异常收敛增量

| 候选项 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 续跑 runner 抛错后把注册表从 `running` 收敛到 `resume_pending`，保留原异常且不自动重跑 | 5 / 2 | 低；并发状态变更优先，不覆盖已停止/终态 | 已在开发分支实现；回归用例已补，未运行 |
| 子 Agent 状态可见性、超时与取消可控性 | 5 / 3 | 中；须区分请求停止与确认停止 | 现有心跳、stop-request、停止确认已覆盖基础，后续只补缺口 |

**新增需求证据（事实与推断）：** Hermes Agent #51690（2026 年约 7 月的 issue，页面标注约 5 个月前）报告委派后等待无期限、无法判断运行/卡住/死亡及取消；Reddit r/AI_Agents 2026-11-19 讨论报告跨多步骤后使用陈旧状态值导致动作错误；Nylas《The State of Agentic AI: H2 2026》（2026 年 H2，调查 n=1,030）称 54% 受访组织在过去 90 天至少遇到一次 Agent 错误，31% 遇到需撤销/纠正的工作流触发。事实是来源报告的个案与调查数字；推断是续跑异常显式收敛、执行前状态重读和可审计人工升级值得优先。调查样本与 Nyra 用户群不同，不外推为 Nyra 的故障率。


### 2026-12-01 终态父任务下的孤儿后代停止（新增）

| 候选增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 请求停止时，父运行已终态也继续遍历 `parentRunId` 后代；只跳过父本身，避免把父终态误当成整棵子树终态 | 5 / 2 | 中；只对显式指定父 ID 的已登记后代发停止请求，不确认它们已停 | 已在开发分支实现；新增两层后代回归用例；无新增依赖；未运行测试 |

**需求证据（事实与推断）：** OpenAI Codex issue [#36141](https://github.com/openai/codex/issues/36141)（2026-07-30）报告父 turn 已完成时新建子 Agent 仍处于 pendingInit/running，之后继续独立工作；Codex issue [#24389](https://github.com/openai/codex/issues/24389)（2026-06-27 / 2026-07-26 评论）报告关闭无响应子 Agent 可能长时间挂起且继续消耗额度；Hermes Agent issue [#113222](https://github.com/NousResearch/hermes-agent/issues/113222)（2026-09-16）报告子任务完成后注册表仍显示 running。事实是这些公开个案报告；工程推断是父级终态不应被视为子树终态，停止与清理应逐个后代核验。它们不是 Nyra 的发生率统计。

**后续候选排序：** ① 子树停止后残留任务核验（5/3，中，依赖 roster + registry）；② 迟到结果代际隔离（5/4，中，依赖 runId/状态版本）；③ 无进展心跳与人工接管（5/3，低，依赖 heartbeat/roster）；④ 外部副作用超时后的结果核验（5/4，中，依赖幂等键/回执）。


### 2026-12-01 子 Agent 停止树只读核验（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 提供只读 `inspectSubagentStopTree()`，逐节点区分停止请求、活跃、待恢复、确认停止、终态及不一致状态 | 5 / 2 | 低；只读快照，不触发取消、不确认外部进程已退出 | 复用 subagents.json 与 parentRunId；已在开发分支实现并新增测试源码；未运行测试 |

**需求证据（事实与推断分开）：** Nylas《The State of Agentic AI: H2 2026》（2026-10-20，调查 n=1,030）报告 54% 受访组织在过去 90 天遇到 Agent 错误，只有 53% 能完整审计上周 Agent 做过什么；这属于该调查样本的自报告事实，不代表所有个人用户或 Nyra 用户。Gemini CLI 社区汇总（2026-07-31）记录子 Agent 达到 MAX_TURNS 却被标记为 GOAL 成功，以及委派任务长时间挂起的公开 issue；属于社区 issue 汇总而非代表性抽样。来源：[Nylas 报告](https://www.nylas.com/agentic-ai-report-h2-2026/)、[Agents Radar 2026-07-31](https://github.com/duanyytop/agents-radar/issues/2435)。工程推断：停止动作需要可审查的逐节点状态快照，且必须把“已请求”与“已确认”分开；本增量只提供本地登记状态证据，不宣称操作系统进程已经退出。

**下一优先级：** ① 将停止树快照接入现有 CLI/roster 展示并保留只读语义（5/2，低风险，依赖本 API）；② 迟到结果代际隔离（5/4，中风险，需先设计状态版本兼容）；③ 无进展心跳与人工接管（5/3，低风险，依赖 heartbeat/roster）。


### 2026-12-01 停止树快照接入 CLI（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---:|---|---|
| 新增 `nyra roster stop-tree <runId> [--json]`，将已有只读停止树快照交付给用户查看 | 5 / 2 | 低；不发送取消、不改状态；明确披露未登记 worker 与深度截断盲区 | 复用 `inspectSubagentStopTree()`、现有 roster CLI；已实现并补 CLI 回归源码，未运行测试 |

**近期用户反馈（事实与推断）：** OpenAI Codex issue [#40299](https://github.com/openai/codex/issues/40299)（2026-08-24）报告父 Agent 过早关闭仍在工作的子 Agent，以及短间隔高频轮询；Hermes Agent [#51690](https://github.com/NousResearch/hermes-agent/issues/51690)（约 2026-07，页面标注约 5 个月前）报告委派任务状态不透明、等待无期限、无法识别卡死/失败；Hermes [#85492](https://github.com/NousResearch/hermes-agent/issues/85492)（2026-08-13）报告子 Agent 超时后 UI 仍显示 running。事实是其他项目公开 issue 存在这些具体用户报告；工程推断是状态查询入口应让用户能看到逐节点实际登记状态，并将停止请求与停止确认分开。个案不代表 Nyra 故障率或行业发生率。

**候选排序（按价值/难度、安全风险与依赖）：** ① 迟到结果代际隔离（5/4，中，需 runId/状态版本设计）；② 无进展心跳与人工接管（5/3，低，复用 heartbeat/roster）；③ 外部副作用超时后的回执核验（5/4，中，需幂等键/外部回执）。本轮 CLI 接入完成，避免重复已有 stop-tree API。


## 2026-12-01 MCP 长连接生命周期调研（新增候选，未实现）

| 优先级 | 候选增量 | 价值 / 难度 | 安全风险 | 依赖与排序理由 |
|---|---|---:|---|---|
| 1 | MCP 长连接 / keepalive 失败后的有限重连与明确 parked 状态；连续探测失败后停止后台自旋，保留显式人工重连入口 | 5 / 3 | 中：过早断开可能中断合法慢服务；必须区分探测失败与工具调用失败 | 依赖当前 MCP transport 生命周期审计；先确认 Nyra 是否有长连接 keepalive，再决定实现，不能复制其他 SDK 的重连策略 |
| 2 | MCP stdio 子进程启动进度 watchdog 与失效调用 fail-fast | 4 / 3 | 中：启动慢的跨平台服务可能被误杀 | 依赖明确的启动阶段与进程所有权；默认阈值须可配置且只终止 Nyra 自己启动的子进程 |

**外部证据（事实）：** Hermes Agent [#77765](https://github.com/NousResearch/hermes-agent/issues/77765)（2026-08-03，HTTP+OAuth keepalive 失败后长驻 gateway 进入重复连接超时）；[#64073](https://github.com/NousResearch/hermes-agent/issues/64073)（2026-07-14，Streamable HTTP 大约每 10 分钟 keepalive 超时并反复重连）；[#81995](https://github.com/NousResearch/hermes-agent/issues/81995)（2026-08，stdio 冷启动停滞使工具调用耗尽 300 秒超时）；[#91670](https://github.com/NousResearch/hermes-agent/issues/91670)（2026-08-21，HTTP SSE 通知流静默死亡但独立 POST ping 仍成功）。Microsoft Research / Georgia Tech 的 *Babysitting AI Agents*（2026-10-26）基于 163,487 条 Reddit 帖子与 73 名经验用户情景研究，报告终止与资源类失败占其分类失败报告的 29.0%，并发现严重度与可察觉性负相关（ρ=-0.61）。

**工程推断：** MCP 的单次 HTTP 正文超时修复不等于长连接恢复可靠。Nyra 应先确认每种 transport 的真实生命周期：stdio 子进程、单次 HTTP、Streamable HTTP/SSE 是否共享连接状态；再分别定义启动 watchdog、读取空闲超时、有限重连预算和人工恢复。不能将空 heartbeat 当作有效任务进展，也不能因一次 keepalive 失败就杀死仍在执行工具的健康服务。上述 issue 是其他项目的个案，不代表 Nyra 故障率或整个行业比例。

**本轮审计结论：** 当前开发分支已包含 Provider 与 MCP HTTP 正文读取超时、Gateway SSE 有界重连，以及子 Agent 停止/异常竞争保护；因此本轮不重复添加这些实现。MCP 长连接/keepalive 候选尚未证明适用于 Nyra 当前 transport，先列为调研与源码审计项，不直接写入运行时代码。仅静态核对，未运行测试、安装、连接真实 MCP 服务或修改用户账户。


### 2026-12-01 MCP transport 生命周期复核与模型流式进展监测（调研更新）

| 优先级 | 候选增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---|---:|---|---|
| 1 | 为未来模型 token streaming 增加首事件等待与有效内容空闲 watchdog；只把有效 token / tool-call delta 计为进展，SSE 注释/heartbeat 不重置空闲计时；取消优先、超时进入现有 ProviderError 恢复路径 | 5 / 3 | 中；误判会中断慢推理，必须独立配置首事件与空闲阈值，默认保守 | 当前 Provider 尚未实现模型 token 流式输出；依赖先建立统一增量解析/取消接口。未实现 |
| 2 | MCP HTTP 请求级 SSE 响应增加可选的事件间空闲超时（与总请求超时分开） | 4 / 3 | 中；合法服务器可能长时间等待用户 elicitation，不能把任意无数据窗口视为故障 | 依赖请求级 SSE parser 对 JSON-RPC 进度/elicitation 的语义识别；当前客户端先缓冲完整响应再解析，未实现 |
| 3 | MCP transport 关闭/重连与逻辑会话生命周期分离的兼容性说明及显式状态 | 3 / 2 | 低 | 当前 MCPHttpClient 是无状态、每次 POST 独立请求，不持久化 Mcp-Session-Id，并非长连接会话客户端；不应照搬有状态客户端的 session keepalive/reconnect 机制 |

**本次源码核查（事实）：** src/mcp.ts 的 MCPHttpClient 注释明确声明无状态、不保存或发送 Mcp-Session-Id；start() 是空操作；每个 JSON-RPC 请求独立 POST；postJsonRpc() 在请求总超时内完整读取 JSON/SSE 正文，再统一解析。当前不存在持久 GET SSE 通知流、MCP 会话 keepalive 或客户端级重连状态机。因此“修复 MCP 长连接生命周期/keepalive”不是当前代码的直接缺口，不应为了跟随其他项目 issue 而新增无用状态机。

**外部需求证据（事实与推断分开）：**
- MCP 规范文档（2026-07-28 transport revision，当前公开规范页面）：Streamable HTTP 采用每个 JSON-RPC 请求独立 POST，响应可为 JSON 或请求范围内 SSE；该版本移除 GET stream endpoint 与协议级 sessions。事实：规范描述了新的请求/响应模型；推断：Nyra 当前无状态实现方向与该版本一致，应避免新增旧式持久 GET stream / session keepalive。
- MCP Python SDK issue #2393（2026-04-05）：报告成功重连后 stream 无完整响应导致 attempt 计数重置，出现超过 5 小时的重连循环。事实：该 SDK 有此公开 issue；推断：未来若 Nyra 引入流重连，必须按整个请求生命周期累计预算，不能因空流/无最终响应而重置预算。
- OpenClaw issue #88350（2026-05-30）：最终回复已显示但 run 状态仍为 in-progress，输入持续禁用。事实：存在终态 UI/执行状态不同步的报告；推断：模型流式输出将来必须将“收到 token”“收到终止标记”“Agent turn 完成”区分为不同状态，不能把流有数据等同于任务完成。
- T3 Code issue #30271（2026-11-03）：ACP agent 进程仍存活但不再发 session/update，界面长期显示 working。事实：存在无进展状态报告；推断：模型流式功能应提供进展时间戳和空闲超时，而非只显示连接存活。

**排序说明：** 模型 token streaming 是 ROADMAP 已标记“未做”的用户可见能力，当前没有实现基础，故先将其拆成可审查的首事件等待与有效内容空闲检测设计；MCP 请求级 SSE 空闲检测排第二，因为必须先理解 elicitation/进度事件，避免误杀合法等待。MCP 长连接 keepalive 不再列为当前待开发功能，因为现有实现并无持久会话/GET stream。以上是调研和静态源码结论，未改变运行时代码，未运行测试。


### 2026-12-01 模型流式响应：实施前证据更新与分支基线阻塞

**公开用户反馈（事实）：**
- Kiro #8682（2026-05-20）：模型流消费期间静默停止，没有 idle timeout/circuit breaker，界面可持续显示 Working；Issue 指向相似问题 #8612 等。https://github.com/kirodotdev/Kiro/issues/8682
- Pi #3020（2026-04-10）：用户报告 Gemini 首 token 等待 385 秒以上，提出按每次 iterator.next() 实施 idle watchdog。https://github.com/earendil-works/pi/issues/3020
- Pi #8331（2026-08-18）：SSE 中途停流但连接不关闭，多个会话冻结 25–109 分钟。https://github.com/earendil-works/pi/issues/8331
- Hermes #103571（2026-09-05）：heartbeat/空 delta 也刷新 stale 时间，导致没有 token 的流永远不被判 stale。https://github.com/NousResearch/hermes-agent/issues/103571
- Hermes #128167（2026-09-29）：死 TCP stream 约 610 秒才被 watchdog 捕获；讨论建议按收到字节/有效内容推进，而非只看状态标签。https://github.com/NousResearch/hermes-agent/issues/128167

**工程推断：** 未来实现必须区分首事件 deadline、有效内容 idle deadline、总请求预算和 Agent turn 完成；heartbeat/空 delta 不应刷新“有效内容”时钟，但可单独更新连接活动。部分文本已展示后发生错误时，不得静默把截断内容标为完整成功。以上为其他项目的个案，不能推断 Nyra 已发生相同故障或行业故障率。

| 优先级 | 候选增量 | 价值 / 难度 | 安全风险 | 依赖 / 状态 |
|---|---|---:|---|---|
| 1 | Provider 模型 token streaming 的首事件与有效内容空闲 watchdog | 5 / 3 | 中；慢推理误杀、部分输出被误判完成 | 需先核对最新 main 的 Provider/Agent 改动，再定义 AbortSignal、首 token 与有效 delta 语义；未实现 |
| 2 | 流结束标记与 Agent turn 终态分离，部分输出失败必须显式报告 | 5 / 3 | 中；防止截断内容伪装成功 | 依赖统一 stream event / run status 设计；未实现 |
| 3 | MCP 请求级 SSE 的可选事件间空闲超时 | 4 / 3 | 中；elicitation/合法长等待不可误杀 | 依赖逐事件解析与协议语义识别；未实现 |

**本轮实施门禁（事实）：** GitHub compare main...fix/security-write-guards-sse-resume 返回 diverged；共同基线 f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68，开发分支 ahead 95 / behind 48。开发分支 HEAD 8832df2f3ef77c8ba42f2bbcc48fc6181fb1909c；main HEAD e095b49bd7c571ba5c8a9b77dd8274a4d121a38e。PR #132 仍 open/draft。48 个 main 提交尚未进入开发分支，且包含 Agent/Provider/验证相关变更。为避免在过期基线上新增流式架构、重复 main 已有工作或制造难以审查的合并冲突，本轮不修改运行时代码；先完成 main 相对共同基线的 48 个提交差异审阅，再在既有开发分支确定可安全移植的增量。未执行 merge/rebase/cherry-pick，不合并 PR，不运行测试。


## 2026-12-02：最新 main 差异审阅与流式可靠性证据更新

**仓库事实（GitHub API，2026-12-02 本轮核对）：** 当前开发 PR #132 的 head 为 `0b5ee3752baf0c9396fe02b763b482eec8224d17`，base 为 `main`，仍 open / draft / mergeable=false。与当前 main 比较：共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`，开发分支 ahead 98 / behind 49，状态 diverged；当前 main HEAD 为 `d6de6e1be40b5fafefa6f08f90b8d703c2b65557`。49 个 main-only 提交触及 `src/providers.ts`、`src/agent.ts`、`src/resume.ts`、`src/tools.ts`、`src/mcp.ts`、Gateway、预算/子 Agent 周边及其测试，直接覆盖此前计划的流式和生命周期邻接区域。故不得把旧分支代码直接当成当前 main 的实现基线，也不得在未经逐文件审阅前 cherry-pick 或重写这些核心文件。

**当前 main 的能力核对：** main 的 `src/providers.ts` 仍以非流式 `chat()` / `postJson()` 为主，没有模型 token stream reader；`src/agent.ts` 已有工具输出事件 `streamToolOutput`，但工具输出流不等于模型 token 流。main 的 ROADMAP 仍将模型 token 流式标为未完成。该缺口仍真实存在，但实现必须先解决开发分支 49 个提交的基线分叉。

**外部事实（公开用户反馈/研究）：**
- Nylas《The State of Agentic AI: H2 2026》，2026-10-20，调查 n=1,030：54% 受访组织报告过去 90 天至少一次 Agent 错误；仅 53% 能完整审计上周 Agent 做过什么以及由哪个 Agent 执行。此为该调查样本自报告，不代表所有个人用户或 Nyra 用户。https://www.nylas.com/agentic-ai-report-h2-2026/
- Kiro issue #8682，2026-05-20：模型流中途停止后 UI 长时间显示 Working，报告指出缺少 idle timeout。https://github.com/kirodotdev/Kiro/issues/8682
- Pi issue #8331，2026-08-18：SSE 在连接未关闭时停止发事件，四个长任务冻结 25–109 分钟；讨论中的实现建议对每次等待下一个事件设置 inactivity timeout。https://github.com/earendil-works/pi/issues/8331
- OpenCode issue #46310，2026-08-30：长任务/工具调用后会话显示 working 但不再推进，用户报告通过手动继续暂时恢复。https://github.com/anomalyco/opencode/issues/46310
- 研究《Looks Fine to Me: Understanding Oversight in Agentic Interactions》，2026-10-20，形成性研究 N=12、受控研究 N=36：参与者可能对看似可信的 Agent 输出保持高信心，却漏掉静默缺陷。https://arxiv.org/abs/2610.27801

**工程推断（不是上述来源直接证明的 Nyra 缺陷）：** 应优先让模型流明确区分首事件等待、有效内容空闲、heartbeat/空 delta、部分输出后失败、provider stream 结束与 Agent turn 结束；同时保留可审计的动作归属和证据。对慢推理使用保守、可配置的阈值，不能仅因首 token 等待久就取消任务。

| 排序 | 候选增量 | 价值 / 难度 | 风险 | 依赖与状态 |
|---|---|---:|---|---|
| 1 | Provider token streaming + 首事件/有效内容空闲 watchdog | 5 / 3 | 中 | 先解决 49 个 main-only 核心提交的逐文件基线审阅；未实现 |
| 2 | 部分输出失败与 Agent turn 终态显式区分 | 5 / 3 | 中 | 依赖统一 stream event 与取消语义；未实现 |
| 3 | Agent 动作归属/审计导出完整性核验 | 5 / 3 | 中 | 依赖现有事件账本与隐私过滤；先做只读审计，不扩大遥测 |
| 4 | MCP 请求级 SSE 空闲超时 | 4 / 3 | 中 | 依赖逐事件解析和 elicitation 语义；未实现 |

**本轮门禁：** main-only 49 个提交已确认触及 Provider/Agent 核心与相邻测试，PR #132 当前 mergeable=false；开发分支 HEAD 的 Combined Status 与关联 workflow runs 均为空。只完成静态审阅和证据整理，不执行 merge/rebase/cherry-pick，不运行测试或类型检查，不访问真实模型/MCP/用户账户。下一步先按文件审阅 main-only 变更及冲突，再决定安全移植策略；未完成前不在旧 Provider/Agent 基线上添加模型流式运行时代码。


### 2026-12-02 main-only 49 提交的能力去重清单（静态差异摘要）

从共同基线 `f3ee05d` 到当前 main 的 49 个提交（2026-11-26 至 2026-12-01）已逐条读取提交标题并核对文件清单。当前 main 已新增/推进的能力包括：

- GitHub 只读工具、RSS feed 与 GitHub remote MCP preset；
- 内置工具 lazy loading、工具描述和 tool search；
- strict structured output 支持表、二次校验与一次重试；
- “lethal trifecta” 静态画像、运行时记账、强制审批和不可信内容标记；
- A2A v1.0 Agent Card、JWS signatures、任务信封与外部消息不可信标记；
- Bot 群聊/手机 Cue、邀请制和会话体验；
- 月度限额执行侧移除，改为分层每日/每任务硬顶与并发预算预留；
- pass^3 固定任务评测、Pareto 成本质量报告、回归记录和本地 release gate；
- Android APK 证书检查脚本与测试。

上述能力属于 main 已有变更，不应在开发分支重复实现。main 最新评测文件 `docs/eval-results/baseline-openlux-flash-932f216.json` 的事实：报告 id `ev-e0120b4159fb`，源码版本 `932f216bb72fd52da9520bb2040f5e5fa855d4db`，20 题中 14 passed、1 failed、5 blocked；执行覆盖 15/20（75%），已执行题成功率 14/15（93.3%），67 次模型调用。报告中费用字段为 null、16 次尝试成本未知，不能宣称真实成本为 $0。该报告不是当前 HEAD 的 pass^3 全绿报告；main 新增的 release gate 仍需真实、当前源码版本的 pass^3 报告才能放行。

**排序调整建议（依赖与风险）：** ① 先完成分支基线治理，不重复上述 main-only 功能；② 真实模型 pass^3 基线补齐（价值 5/难度 3/风险低，依赖本机模型服务与预算确认）；③ Provider token streaming + 首事件/有效内容 idle watchdog（5/3/中，依赖 main Provider/Agent 49 提交逐文件语义审阅）；④ 长任务结果自证的 UI/CLI 闭环（5/3/中，依赖现有 runs/task/eval 事件模型）；⑤ MCP 请求级 SSE 空闲超时（4/3/中，依赖逐事件解析及 elicitation 语义）。这是基于当前 main 能力的去重与优先级推断，不代表这些项目已完成。


### 2026-12-02 自动开发轮次：流式停滞证据与基线门禁复核

**本轮仓库事实：** GitHub compare `main...fix/security-write-guards-sse-resume` 返回 diverged，开发分支 ahead 109 / behind 50，共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`，main HEAD `d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df`。比较清单显示 `src/providers.ts`、`src/agent.ts`、`src/resume.ts`、`src/mcp.ts`、`src/tools.ts` 及对应测试均有分叉改动；因此不能安全地直接在旧分支重做 Provider/Agent 流式主循环，也不执行 merge/rebase/cherry-pick。

**近期公开反馈（事实）：**
- Kiro #8682（2026-05-20）：流消费期间不再产出 chunk 时，界面可无限显示 Working；报告提出 idle timeout、有限重试与 Stop 可靠性。https://github.com/kirodotdev/Kiro/issues/8682
- Pi #8331（2026-08-18）：SSE 停止发事件但 socket 不关闭，任务冻结 25–109 分钟；建议对等待下一事件设置 inactivity timeout。https://github.com/earendil-works/pi/issues/8331
- Hermes #128167（2026-09-29）：stream reader 等待死 TCP 流约 610 秒，讨论建议按字节进展而非状态标签推进 watchdog。https://github.com/NousResearch/hermes-agent/issues/128167
- Claude Code #75036（2026-07-06）：用户报告 watchdog 能检测多 Agent 停滞，却没有恢复路径，多个并发子任务被终止且工作丢失。https://github.com/anthropics/claude-code/issues/75036
- Pi #5778（2026-06-15）：讨论明确指出 Provider 超时不覆盖用户态 Tool.execute() 挂起和 stream iterator.next() 卡住这两类等待。https://github.com/earendil-works/pi/issues/5778

**工程推断（非行业发生率）：** 后续可靠性增量应分别覆盖 Provider stream read、工具执行等待和子 Agent 生命周期；首 token 等待、有效内容 idle、heartbeat、工具等待、Agent turn 终态不可混为一个计时器。检测到停滞也不应盲目重放有副作用的工具调用；恢复前必须确认幂等性/执行回执或要求人工接管。

| 优先级 | 候选增量 | 价值 / 难度 | 风险 | 依赖 / 状态 |
|---|---|---:|---|---|
| 1 | 分支核心差异逐文件审阅并建立可安全移植清单 | 5 / 4 | 高；错误同步可能覆盖安全修复 | 依赖 main 与开发分支逐文件 diff；进行中 |
| 2 | Provider stream 有效内容空闲 watchdog | 5 / 3 | 中；慢推理误杀、部分输出误报完成 | 依赖统一取消与流事件语义；未实现 |
| 3 | 工具执行独立 deadline 与可中断等待 | 5 / 4 | 高；不能粗暴杀进程或重放副作用 | 依赖工具分类、审批和执行回执；未实现 |
| 4 | 子 Agent watchdog 检测后安全恢复/人工接管 | 5 / 4 | 高；不能把已执行副作用重复执行 | 依赖 run journal、generation 和幂等策略；未实现 |

以上是证据更新和静态审计记录，不代表 Nyra 已出现上述外部项目故障；本轮未运行测试或真实模型请求。


### 2026-12-02 Release 正文模板与产物信任信息（Issue #130）

| 候选项 / 增量 | 价值 / 难度 | 安全风险 | 依赖与排序 |
|---|---:|---|---|
| Release 自动正文列出稳定下载链接，并准确区分 APK、Sigstore 清单签名与桌面/CLI 代码签名状态 | 4 / 1 | 中；错误签名声明会诱导用户错误信任二进制，因此文案必须以 SIGNING.md 为准 | 复用现有 Release workflow、README、installers 与 SIGNING 文档；已更新 workflow，未发布 |

**需求证据（事实）：** 仓库公开 Issue [#130](https://github.com/js2005happy/nyra/issues/130) 记录最近 Release 正文需在发布后手工补充稳定下载链接和平台签名状态；README 与 `docs/installers.md` 已列出六个稳定安装包名称，`docs/SIGNING.md` 明确 Windows 桌面包未签名、macOS DMG ad-hoc 且未公证、Android APK 正式签名以及 SHA256SUMS 的 Sigstore keyless 流程。事实来自仓库现有文档与 Issue；工程推断是将固定下载入口和签名边界写入自动正文可减少手工遗漏，但不能替代真实 Release 附件核验。

**近期 Agent 治理证据（事实）：** Nylas 于 2026-10-20 发布 H2 2026 调查结果（调查期 2026-08-26 至 2026-09-12，n=1,030）：54% 的受访组织报告过去 90 天至少发生一次 Agent 错误，53% 能完整审计上周 Agent 行为，61% 重视安全控制。见 [Nylas 调查新闻稿](https://www.nylas.com/blog/pr/ai-agent-mistakes-survey-state-of-agentic-ai-h2-2026/) 与 [完整报告](https://www.nylas.com/agentic-ai-report-h2-2026/)。

**研究证据（事实）：** 2026-10-04 的论文 *Reliability of AI Agents: Rater Effects, Drift, and the Return to an Evaluation Program* 分析 2,611 份生产访谈评分，指出评估者差异与部署漂移会影响可靠性趋势判断。见 [arXiv:2610.07003](https://arxiv.org/abs/2610.07003)。

**工程推断：** 除运行轨迹外，用户也需要能核验“拿到的是什么产物、由谁签名、哪些平台尚未代码签名”。Release 说明应提供可核查入口，不应把校验和签名夸大为平台代码签名，也不能声称所有附件已存在，除非发布流程实际核验过附件。


### 2026-12-02 主线基线门禁与生产 Agent 可归因性证据

| 候选项 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 逐文件审阅并分组移植 main-only Provider/Agent/resume 语义 | 5 / 4 | 高；错误移植可能破坏取消、续跑与副作用边界 | 前置门禁；PR #132 diverged，ahead 137 / behind 50，mergeable=false |
| 失败归因与可核验结果证据（UI/CLI 复用 runs/events 与子 Agent 状态） | 5 / 3 | 中；必须避免把心跳/进程存活当作有效进展 | 依赖完成核心基线审阅；不新增遥测依赖 |
| 外部副作用不确定时的恢复确认 | 5 / 4 | 高；禁止 timeout 后盲目重放写操作 | 依赖工具幂等性/执行回执语义 |
| 按 Agent 身份与权限审计多 Agent 操作 | 5 / 4 | 高；不能把员工共享凭据误作 Agent 身份 | 复用现有审批与审计基础 |

**外部事实与局限：** Nylas H2 2026 调查（n=1,030）报告 54% 受访组织过去 90 天发生至少一次 Agent 错误、53% 能完整审计上一周行为；Kore.ai 2026-11-13 发布的 408 名企业领导者调查报告 70% 无法将多 Agent 故障归因到具体 Agent；Dissanayake 等 2026-10-20 研究（受控研究 n=36）发现参与者可能漏过看似合理输出中的静默缺陷。上述调查/研究的样本、方法和适用范围不同，不能合并成统一行业发生率，也不能推断为 Nyra 用户数据。

来源：
- https://www.nylas.com/agentic-ai-report-h2-2026/
- https://www.kore.ai/blog/ai-agent-governance-gap-research
- https://arxiv.org/abs/2610.27801

**本轮决定：** 不在 49 文件、137 提交且落后 main 50 提交的 PR 分支上继续叠加运行时代码。先按文件比较 main 与 PR #132，明确哪些实现已在 main、哪些是分支独有、哪些语义冲突；在此之前仅维护路线和验证证据，避免扩大无法安全审阅的差异。


### 2026-12-02 最新分支基线复核与下一项可靠性候选

**仓库身份与基线（GitHub 实时读取）：** 用户提供的 `js2005happy/angel` URL 当前解析到仓库 `js2005happy/nyra`（仓库元数据返回 canonical full name）。开发分支 `fix/security-write-guards-sse-resume` HEAD 为 `c28e129521d72663b17bffd24cd41f04b8654ad3`；main HEAD 为 `d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df`；比较状态 diverged，ahead 149 / behind 50，共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。PR #132 仍 open、draft、未合并，head 与开发分支一致。不可将 PR 描述中基于较早基线的测试结果视为当前 head 或当前 main 的 CI 结论。

**本轮源码事实：** 开发分支 `src/agent.ts` 已有 `lastMaxTurnsReached`、`lastCancelledReason`；`delegateDetailed` 在主执行和结构化输出纠正后检查最大轮数，并在取消路径发出 `delegate_end ok=false`；`src/resume.ts` 已有 generation 单调递增及旧 runner 迟到回写保护；`src/runs.ts` 已有丰富的 run/event 审计事件。故不再重复实现 maxTurns 标志、取消控制器、generation 或新的运行账本。现有 `test-agent.test.ts` 仅直接覆盖 Agent 单轮耗尽标志；父级委派路径的 verifier 调用次数、`delegate_end` 与子运行终态的组合断言仍应作为独立回归候选，需先审查可注入边界再动源码。

**CI 事实：** 开发分支 head 的 Combined Status 返回空 statuses；这不是通过。main 最近的 workflow 列表显示 2026-12-01 的 Release facts 定时任务成功，但它不是 Node CI，也不能替代 PR head 验证。PR #132 描述中的 4,599 pass / 1 skip / 0 fail 明确基于 2026-11-26 的旧 main 基线 `f3ee05d`，不能外推至当前分叉后的 50 个 main-only commits。

**外部证据（事实）：**
- Nylas《The State of Agentic AI: H2 2026》，调查于 2026-08-26 至 2026-09-12，n=1,030；54% 受访组织报告过去 90 天至少一次 Agent 错误，31% 报告触发需撤销/纠正的工作流。来源：https://www.nylas.com/agentic-ai-report-h2-2026/ （检索：2026-12-02）。
- Inngest《AI in Production: The 2026 Benchmark Report》，报告开放题中 19% 回答将 observability 列为最主要未解决问题。来源：https://www.inngest.com/blog/ai-in-production-report-2026 （检索：2026-12-02）。
- Caban，《Measurement Without Validity: The Compounding Reliability Problem in Agentic AI Evaluation》，arXiv 2026-08-01，审查 10 个常用 benchmark，报告 7 个存在有效性缺陷、10 个均有报告缺口；这是论文作者的审计结果，不是 Nyra 的评测结果。来源：https://arxiv.org/abs/2608.00794 。

**工程推断与排序（价值/难度 1–5；风险为安全/回归风险）：**
1. 父级委派终态集成回归：5/2，中；依赖现有 FakeProvider、AgentError 与事件钩子，不改状态机。
2. 模型流式响应空闲超时：5/3，中高；必须区分“首 token 慢”与“已开始输出后流停滞”，复用 AbortSignal；未审清 provider reader 前不改。
3. 外部副作用结果不确定时恢复确认：5/4，高；依赖工具回执/幂等证据，不得自动重放。
4. 运行事件到 CLI/UI 的进展证据闭环：5/3，中；复用 runs/events，不增加遥测正文或第三方依赖。

本轮仅记录基线和证据；没有运行测试、类型检查、安装依赖、访问用户账户、合并或发布。


### 2026-12-02 生产 Agent 可观测性与失败归因证据（本轮）

**外部事实（公开来源及日期）**
- Nylas《The State of Agentic AI: H2 2026》，调查于 2026-08-26 至 2026-09-12，n=1,030；54% 受访组织报告过去 90 天至少发生一次 Agent 错误，31% 报告触发需撤销或纠正的工作流。该调查为企业自报样本，不代表个人用户或 Nyra 用户。https://www.nylas.com/agentic-ai-report-h2-2026/ （本轮检索：2026-12-02）。
- TraceElephant（arXiv:2604.22708，2026-04-24）研究多 Agent 失败归因；作者报告完整执行轨迹相较部分可观察轨迹，归因准确率最高提升 76%。这是其基准设置下的研究结果，不是通用保证。https://arxiv.org/abs/2604.22708
- REALM 2026 论文《Failing Agents Leave Traces: Telemetry Signatures for Multi-Tier Agent Evaluation》（2026-10，4,671 条轨迹、五个领域）报告简单遥测阈值可检测 52.9%–61.5% 的失败；结果依赖论文定义的遥测特征和数据集。https://aclanthology.org/2026.realm-1.56/
- Kore.ai《Agent Productivity Index 2026》（2026-11-13，n=408）报告 70% 受访组织无法将多 Agent 故障追溯到责任 Agent。属于企业调查自报结果。https://www.kore.ai/blog/ai-agent-governance-gap-research

**工程推断（非调查事实）**：Nyra 已有 runs/events、子 Agent 注册表和委派事件；优先补足“执行节点—失败事件—父子关系—验收结论”的可追溯链，比新增遥测服务或上传原始内容更合适。默认继续只记录状态与小型事件，不把提示词、模型正文、工具输出或密钥写入遥测。

**候选项排序（价值/难度 1–5；风险为安全/回归风险）**
1. 父级委派失败集成回归（5/2，中）：依赖 FakeProvider、既有事件钩子；断言 verifier 不调用、delegate_end=false、子运行非 completed。
2. 失败归因的结构化摘要（5/3，中）：复用 runs/events，记录 agent/run/task 关联、失败类别和证据引用；禁止复制敏感正文。
3. Provider 已开始流式输出后的 idle deadline（5/3，中高）：依赖逐 Provider reader 审查，必须区分首 token 慢、流中停滞、取消和网络错误。
4. 外部副作用结果不确定时的人工恢复确认（5/4，高）：依赖工具回执与幂等证据，不自动重放非幂等操作。

**本轮基线事实**：GitHub compare 显示 fix/security-write-guards-sse-resume 相对 main 为 diverged，ahead 155 / behind 50；main HEAD d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df，merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。开发分支 Combined Status 与 PR-triggered Workflow Runs 查询均为空；CI 状态未知，不是通过。PR #132 仍为开放草稿（未合并）。本轮没有运行测试、类型检查或 CI。


### 2026-12-02：运行生命周期与失败归因调研（自动审查）

**最新基线（GitHub compare 实时结果）：** `fix/security-write-guards-sse-resume` 相对 `main` 为 diverged，ahead 157 / behind 50；共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。本分支文件内容可读取，但本轮连接器未提供分支 HEAD SHA；因此没有把旧提交 SHA 当作当前 head，也没有向分支写入运行时代码。

**外部事实（截至 2026-12-02 检索）：**
- OpenClaw #101863（2026-07-07）汇总约 160 个 run-lifecycle 报告，集中在无界 hang、进程死亡无用户可见终态、队列消息滞留等问题：https://github.com/openclaw/openclaw/issues/101863
- Pi #8331（2026-08-18）报告 SSE 连接仍开着但不再发事件，四个会话冻结 25–109 分钟：https://github.com/earendil-works/pi/issues/8331
- Hermes #128705（2026-09-30）报告子 Agent 连续 stale-kill 重试未向父 Agent 传播，heartbeat 把重试误判为进展：https://github.com/NousResearch/hermes-agent/issues/128705
- AgentRx（2026-02-02）发布 115 条失败轨迹基准，并研究从执行轨迹定位关键失败步骤：https://arxiv.org/abs/2602.02475
- SIRCA（2026-11-28）研究利用负面用户反馈作为归因锚点，定位轨迹中的错误来源：https://arxiv.org/abs/2611.38588

**工程推断：** 高频且影响信任的痛点不是“没有更多状态面板”，而是运行无界等待、子任务失败原因丢失，以及用户无法区分慢任务与停滞任务。Nyra 已有 runs/events、子 Agent 生命周期、取消和 generation 防迟到写回；不应再造第二套账本或简单心跳。

**候选排序（价值/难度 1–5；风险为回归/安全风险）：**
1. 父级委派失败集成回归（5/2，中）：复用 FakeProvider、既有事件回调与 verifier 注入点；必须断言 verifier 不调用、delegate_end=false、子运行非 completed。当前已有 maxTurns 单体测试，但尚未确认集成断言覆盖。
2. Provider 流式读取 idle deadline（5/3，中高）：先区分首 token 慢、已开始流后停滞、网络错误和用户取消；禁止把 heartbeat/空 chunk 算作字节进展。依赖逐 Provider reader 审阅。
3. 子 Agent 失败原因结构化传播（5/3，中）：复用 runs/events，向父级传递 failure category 与 evidence reference；不得复制密钥、完整工具参数或敏感正文。
4. 不确定外部副作用的恢复确认（5/4，高）：依赖工具回执/幂等证据；无证据时不自动重放非幂等操作。

**本轮决定：** 不修改运行时代码。虽然源码与测试可读，但当前 PR #132 分支仍与 main 分叉且落后 50 个提交，连接器未暴露最新 branch HEAD SHA，无法安全地以已知父提交构造源码提交。继续写入运行时可能基于过时 head。此限制不影响上述研究记录；下一轮先取得可验证 head/ref 与测试注入边界，再实现第 1 项。


### 2026-12-02：父级委派最大轮数失败集成回归（本轮）

**本轮代码增量：** 在既有 tests/node/test-agent.test.ts 增加父级调用 delegateDetailed() 的集成回归：子 Agent 只执行一轮只读 read_file 后耗尽 maxTurns；测试替换父 Agent 的 verifier 方法计数，要求 verifier 调用次数为 0、返回 ok=false / not-verified、恰有一个 delegate_end 且 ok=false，并通过既有子 Agent 注册表确认终态为 failed。只增加测试，不改运行时逻辑和依赖。测试源码未运行。

**外部事实（2026-12-02 检索）：**
- Hermes Agent #85492（2026-08-13）用户报告子 Agent 超时/异常后父对话已收到错误，但桌面 Agents 面板仍永久显示 running：https://github.com/NousResearch/hermes-agent/issues/85492
- OpenCode #32132（2026-06-13）用户报告子 Agent 提前终止却回报 completed；讨论提供工具 aborted、message.finish unknown 与空输出等迹象：https://github.com/anomalyco/opencode/issues/32132
- Claude Code #49150（2026-04-16）用户报告 Windows 上 Task 子 Agent 通信故障后父任务无界等待，案例记录超过 30 分钟：https://github.com/anthropics/claude-code/issues/49150
- Nylas《The State of Agentic AI: H2 2026》（调查期 2026-08-26 至 2026-09-12，n=1,030）报告 54% 受访组织过去 90 天遇到 Agent 错误：https://www.nylas.com/agentic-ai-report-h2-2026/

**工程推断：** 这类反馈反复指向“执行已结束但父级/界面仍显示成功或运行中”。Nyra 已有 maxTurns 失败检查、runs/events 与子 Agent 注册表；本轮只补父级集成断言，不再新增状态机。外部 issue 是个案反馈，不代表 Nyra 故障率。

**下一候选排序（价值/难度 1–5；风险为回归/安全风险）：**
1. Provider 流式响应 idle deadline（5/3，中高）：现有代码已把普通 Provider 响应正文读取纳入请求 timeout，不能重复增加总请求 timeout；下一步需专门审查 streaming reader 的“首 token 等待”与“首 token 后无字节”两种期限。
2. 失败归因结构化摘要（5/3，中）：复用 runs/events 与父子 task id，只记录类别和事件引用，不复制提示词、工具参数、正文或凭据。
3. 不确定外部副作用的恢复确认（5/4，高）：没有工具回执或幂等证据时不自动重放。


### 2026-12-02 APK 验签脚本输入边界补强（本轮增量）

| 增量 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 对 APK 正式证书检查增加无效期望指纹与缺失输出文件的拒绝回归 | 4 / 1 | 高；验签配置错误必须失败关闭 | 复用既有 shell 脚本与 Bun 测试，无新依赖；测试源码已提交，未运行 |

**仓库事实：** 开发分支已包含 `mobile/scripts/check-apk-cert.sh` 和 `tests/node/test-apk-cert-script.test.ts`，已有用例覆盖两种 apksigner 输出格式、debug/错误签名者、错误指纹、空输出、冒号分隔摘要及畸形摘要。Issue [#128](https://github.com/js2005happy/nyra/issues/128) 仍 open；本轮只补充输入边界，不将未运行测试或未完成的真实 Android tag 构建宣称为验收完成。main 的 `.github/workflows/mobile.yml` 仍保留内联检查，因此该脚本抽取目前属于开发分支内容，不能计作 main 已有能力。

**最新基线事实（2026-12-02）：** 开发分支 HEAD 为 `4c76229cb86a43dcb0f5163b53ad39ad699dbc0f`，main HEAD 为 `6c7daccd0899ee536235e49311141fe664ef6cd2`；共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`，比较结果 diverged、ahead 168 / behind 55。PR #132 仍 open、未合并；分支 Combined Status 与关联 Workflow Runs 均为空，不能视为 CI 通过。

**近期外部事实（2026-12-02 检索）：** Pi Issue [#8331](https://github.com/earendil-works/pi/issues/8331)（2026-08-18）报告 SSE 中途停止发事件导致 25–109 分钟冻结；Hermes Issue [#128167](https://github.com/NousResearch/hermes-agent/issues/128167)（2026-09-29）报告流 reader 因无读超时而等待约 610 秒；Agent Zero Issue [#1882](https://github.com/agent0ai/agent-zero/issues/1882)（2026-09-07）报告流首块或中途停滞时无默认 stream timeout。Nylas H2 2026 调查（n=1,028–1,030；报告页 2026-12-02 检索）称 54% 受访组织过去 90 天遇到 Agent 错误，其中 31% 报告工作流需撤销或纠正。上述为其他项目的公开 issue 和企业样本自报数据，不代表 Nyra 自身发生率。

**工程推断与后续排序：** main ROADMAP 明确标记模型 token streaming 尚未实现；开发分支 `src/providers.ts` 的普通 chat 路径仍以 `response.text()` 消费 JSON，并没有可直接挂 idle watchdog 的 reader。因此先完成实际 streaming API/reader 的架构设计（5/2，中风险，依赖接口决策），再实现首 token 与字节进展 idle deadline（5/3，中高风险，依赖可取消 reader）；同时保持失败归因与副作用恢复确认在后续队列。不得把普通 HTTP 总超时重复包装成流式超时，也不得用短固定超时误杀慢速本地模型。


### 2026-12-02：工具等待可观测性与委派取消边界（补充调研）

**外部事实（公开用户报告，按报告日期）：**
- Hermes Agent #45496（2026-06-13）：批量委派中一个子 Agent 的工具调用挂起，会让父会话无进度输出；报告称 6 个子任务约 7 分钟已完成，但父会话仍阻塞超过 45 分钟。https://github.com/NousResearch/hermes-agent/issues/45496
- Prime Agent #822（2026-08-07）：agent_observe 只返回子 Agent 正在执行工具，不提供调用开始时间、耗时或并发中的工具数；短工具与挂起 40 分钟的工具状态不可区分。https://github.com/PrimeIntellect-ai/prime-agent/issues/822
- Hermes Agent #128705（2026-09-30）：子 Agent 的 stale-kill 重试未向父级传播，重试活动还可能让 heartbeat 误判为有效进展。https://github.com/NousResearch/hermes-agent/issues/128705
- QwenPaw #7981（2026-09-25）：子 Agent 正常慢执行达到前台 timeout 后，父级收到“用户中断”而非“超时”，并出现没有最终答复的情况。https://github.com/agentscope-ai/QwenPaw/issues/7981
- Microsoft Agent Framework #9677（2026-11-12）：工具审批 middleware 在异常/超时/取消路径未清理 session 中的 tool-loop budget 状态，后续重试继承了旧计数。https://github.com/microsoft/agent-framework/issues/9677

**工程推断（不是 Nyra 故障事实）：** 高频痛点可归为三类：等待没有时间维度、子任务终态/失败原因没有可靠传到父级、取消/超时原因混淆。Nyra 已有 roster、runs/events、子 Agent 注册表、取消信号与 maxTurns 失败传播；不要新造第二套状态账本，也不要把每次 heartbeat 当作工具进展。

**候选项排序（价值/难度 1–5；风险为回归/安全风险）：**
1. 子 Agent in-flight 工具调用的时间维度（5/2，中）：在现有 roster/run event 上暴露开始时间、elapsed 与 in-flight count；不复制参数、提示词或工具输出。依赖先确认工具调用开始/结束事件是否已可关联到 child run。
2. 超时与用户取消的终态原因分离（5/3，中高）：超时应是 timeout/stalled，用户主动停止才是 cancelled；不得改变外部副作用的恢复语义。
3. 父级委派等待期间的增量进展/部分结果（5/3，中）：复用既有事件流，不另建队列；取消后不得把仍在运行的子进程标成已终止。
4. Provider 流式首 token / idle deadline（5/4，中高）：当前 ProviderLike.chat 仍返回完整响应对象，须先建立真实 reader API；不把 response.text() 的总请求超时包装成流式超时。
5. 工具循环预算在异常退出后的清理回归（4/2，中）：先审查 Nyra 的 session 状态清理路径，再决定是否存在同类缺口。

**排序依据：** 价值高、改动可局部化且不需要引入新依赖的子 Agent in-flight 时间维度排在前面；超时/取消终态涉及进程与副作用，安全风险更高。以上候选不得被描述为已实现。


### 2026-12-02：子 Agent 心跳可观测性（静态实现，未验证）

- 事实：Claude Code 用户 Issue [#54820](https://github.com/anthropics/claude-code/issues/54820)（2026-04-29）报告子 Agent 中途死亡却长期显示 running；Hermes Agent Issue [#128705](https://github.com/NousResearch/hermes-agent/issues/128705)（2026-09-30）报告 stale retry 没有传递给父 Agent。
- 工程推断：单看总耗时无法区分正常长任务与失联 worker；显示最近持久心跳年龄是低风险的第一步，但心跳只证明有检查点写入，不证明工作取得进展。
- 本轮增量：nyra roster list 文本与 JSON 行增加 heartbeatAgeMs；没有心跳记录时保持 null，不伪造为刚刚活跃。任务板行不具备注册表心跳，明确为 null。
- 排序：价值 4/5、实现难度 1/5、安全风险低、依赖现有子 Agent 注册表；下一步才考虑连续多个心跳未推进 lastStep 的 stalled-but-alive 检测，需先定义进展语义，避免把重复但有效的检查误判为停滞。


### 2026-12-03：结果感知循环检测复核与交替循环缺口

**本轮仓库事实（GitHub 直读）：** 开发分支 HEAD 为 `399a039c1164ca5ac749c456fc16e589ea04e20c`，main HEAD 为 `b80df4e492cf356a50f8d797736b1d9d7bc58c96`；compare 为 diverged，ahead 183 / behind 74，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。PR #132 仍 open/draft、mergeable=false。HEAD Combined Status 为空，push 与 pull_request Workflow Runs 均为空；CI 状态 UNKNOWN，不是 PASS。

**已有能力核实（避免重复）：** `src/repeatGuard.ts` 已用“工具名 + 规范化参数”作为调用 key，并对成功结果做截断后 SHA-256 摘要；同参数失败达到 3 次后拒绝，成功返回相同摘要达到 3 次提醒、10 次停止；截图与明显 base64 图片结果跳过。它在 `src/agent.ts` 的工具调用完成路径通过 `noteAfter()` 接入。因此“结果感知的相同调用循环检测”不是待实现功能。另有 `src/resume.ts` 的持久心跳工具序列计数，但它只比较心跳摘要中的工具名称模式，不能证明无进展。

**近期外部事实：**
- LangChain #36139（2026-03-21 评论）：讨论在达到 max_iterations 前按工具名、参数与错误/结果检测无进展循环；评论提出相同调用/相同结果签名可减少浪费。https://github.com/langchain-ai/langchain/issues/36139
- ZeroClaw #2152（2026-02-28）：提出 result-aware loop detection，指出仅靠 max_tool_iterations 会把预算耗在相同输入与相同输出的循环；该 issue 后续关闭并关联 #2153。https://github.com/zeroclaw-labs/zeroclaw/issues/2152
- Hermes #85125（2026-08-13）：将 timeout/hang 归纳为缺少统一 deadline、状态型后端超时后状态污染、子进程树终止等结构性问题，并提出分阶段 unified deadline layer。https://github.com/NousResearch/hermes-agent/issues/85125
- Microsoft Agent Framework #9677（2026-10-25 创建，2026-11-12 更新）：工具审批共享的 session budget 在 provider 异常/超时/取消路径未清理，后续同 session retry 继承旧计数。https://github.com/microsoft/agent-framework/issues/9677

**工程推断（不是 Nyra 故障统计）：** Nyra 已解决“同一工具 + 同参数 + 相同结果摘要”的基本循环；尚未证明覆盖 A→B→A 的交替循环、语义等价但参数顺序/动态字段变化的循环，或成功但无实际状态变化的写操作。外部 #9677 提醒应审查异常退出后会话级预算/守卫状态是否泄漏，但其他框架的 bug 不能直接推断 Nyra 存在同一缺陷。

**候选排序（价值/难度 1–5；风险为回归/安全风险）：**
1. 对 Nyra 同 session 的 provider error / timeout / cancellation 做状态清理路径审计（5/2，中）：先静态核对 repeat guard、tool-loop budget、pending tool call 与 resume 状态的生命周期；仅在找到可复现的状态泄漏路径后加测试/修复。依赖确认会话复用边界。
2. A→B→A 交替工具循环检测（4/3，中）：需设计有界窗口与参数/结果摘要，不记录原始参数/输出；避免把合法的读-写-读工作流误判。
3. Provider streaming reader 的首 token 与 idle deadline（5/4，中高）：当前 ProviderLike 主路径仍消费完整响应，必须先形成可取消 reader API；不能把普通请求总超时冒充 idle deadline。
4. 不确定外部副作用的恢复确认（5/4，高）：没有幂等键或明确回执时不得自动重放。

**本轮决策：** 没有修改运行时代码。已存在的 RepeatGuard 覆盖了最直观的相同调用/相同结果场景；直接再加一套循环守卫会重复实现，贸然改为跨工具序列检测则缺少误报边界与可靠状态模型。下一步先审计同 session 异常清理路径，再决定是否有安全、局部的代码增量。


### 2026-12-03：Node binaries workflow Node 24 迁移切片

**仓库事实：** Issue [#125](https://github.com/js2005happy/nyra/issues/125) 仍 open，要求逐个迁移 workflow 中的 Node 20 action。开发分支 `mobile.yml` 已使用 checkout v5、setup-java v5、upload-artifact v6、download-artifact v7；但 `node-binaries.yml` 仍有 checkout v4、upload-artifact v4 与三个 download-artifact v4。该 workflow 的上传与两个跨平台验证/Release 下载端必须保持 artifact 名称和版本兼容。

**本轮增量与静态核对：** 只升级 `node-binaries.yml`：checkout v5、upload-artifact v6、download-artifact v7。保留 `nyra-binaries` 名称、path、if-no-files-found、构建/签名/Release 步骤与权限。无新增依赖。官方 checkout v5 发布说明标明 Node 24 runtime 与 runner 最低版本；官方 GitHub Actions 迁移资料将 upload v6 / download v7 列为 Node 24 兼容最低主版本。

**外部用户反馈（事实，2026-08-13）：** Hermes #85492 报告子 Agent 超时或异常后父会话收到错误，但 Agents 面板仍永久显示 running；该案例支持继续关注终态传播，但不证明 Nyra 有同样故障：https://github.com/NousResearch/hermes-agent/issues/85492 。

**候选排序（价值/难度 1–5；风险指回归风险）：**
1. 继续逐文件盘点 Node 24 action 旧引用并迁移下一条独立 workflow（4/2，中）：依赖逐文件确认 artifact 配对、缓存语义与权限。
2. 子 Agent 失败原因向父级结构化传播审计（5/3，中）：复用 runs/events，不复制敏感正文；依据 Hermes #85492 与 OpenClaw #125356（2026-08-17）用户报告：https://github.com/openclaw/openclaw/issues/125356 。
3. Provider streaming 首 token / idle deadline（5/4，中高）：先建立真实可取消 reader，不把总请求 timeout 当 idle timeout。

**工程推断：** 多项目用户反馈反复出现“子 Agent 已结束但 UI/父任务仍显示 running”及失败原因丢失；应优先保证终态与错误分类一致，再增加更复杂的自动恢复。外部个案不代表 Nyra 故障率。



### 2026-12-03：Node CI 工作流 Node 24 迁移切片

**本轮仓库事实：** `.github/workflows/node-ci.yml` 的测试矩阵与 budgets job 各有一处 `actions/checkout@v4`，而同一开发分支的 `mobile.yml` 与 `node-binaries.yml` 已使用 checkout v5。Issue [#125](https://github.com/js2005happy/nyra/issues/125) 仍 open，要求逐 workflow 迁移 Node 24 兼容 Actions；本轮只处理 Node CI 的两个 checkout 引用，不声称整个仓库迁移完成。

**本轮增量：** 两处 `actions/checkout@v4` → `actions/checkout@v5`。没有改 Bun 版本、矩阵、依赖安装、类型检查、测试命令、API probes、预算脚本、权限或并发策略；无新依赖。修改已提交到现有开发分支，未触发 workflow。

**近期公开用户反馈（事实，2026-12-03 检索）：**
- Hermes Agent #85492（2026-08-13）报告子 Agent 超时/异常后父对话收到错误，但桌面 Agents 面板仍显示 running：https://github.com/NousResearch/hermes-agent/issues/85492
- OpenClaw #125356（2026-08-17）报告子 Agent 失败原因在父级 pending-error/timeout 传播过程中丢失：https://github.com/openclaw/openclaw/issues/125356
- Gemini CLI 社区摘要 #2720（2026-08-15）汇总了 MAX_TURNS 被误报成功、普通任务挂起和 shell 完成后仍显示等待输入等高频报告：https://github.com/duanyytop/agents-radar/issues/2720

**工程推断（不是 Nyra 故障统计）：** 用户最影响信任的仍是任务挂起、子 Agent 终态误报和失败原因不透明；Nyra 已有子 Agent 注册表、终态与 delegate 失败回归，不应重复建状态机。下一阶段应先完成可取消 Provider stream reader 的接口设计，再实现首 token 与字节进展 idle deadline，避免将普通 HTTP 总超时误称为流空闲超时。

**候选排序（价值/难度 1–5；风险为回归/安全风险）：**
1. Provider streaming reader API 设计与兼容边界（5/2，中）：目前主路径消费完整响应对象，先设计取消、错误终态、usage 和 provider fallback 的契约；不引入依赖。
2. 首 token 与 idle deadline（5/3，中高）：依赖 reader API；对慢速本地模型提供可配置宽限，不误杀合法长推理。
3. 父级委派失败原因结构化传播（5/3，中）：复用 runs/events 与 task id，只存类别和事件引用，不复制提示词、工具参数或输出。
4. 不确定外部副作用的恢复确认（5/4，高）：缺少幂等键/回执时不自动重放。



### 2026-12-03 Desktop workflow Node 24 迁移切片（本轮增量）

| 候选项 | 价值 / 难度 | 安全风险 | 依赖与状态 |
|---|---:|---|---|
| 将 desktop workflow 的 checkout/setup-node/artifact actions 迁移到 Node 24 兼容版本 | 4 / 2 | 中；setup-node/cache 与多平台构建环境需 CI 复核，不改变项目 Node 版本或签名权限 | 复用 GitHub-hosted runners；无新增依赖；配置已提交，未运行 |

**仓库事实：** 开放 Issue [#125](https://github.com/js2005happy/nyra/issues/125) 要求逐 workflow 迁移。当前开发分支 desktop.yml 有 checkout v4、setup-node v4、upload-artifact v4、download-artifact v4；mobile、node-binaries、node-ci 已迁移。release-facts.yml 与 release-sign.yml 仍各有 checkout v4，留待独立审查。

**本轮改动：** desktop.yml 仅替换 checkout v5、setup-node v5、upload-artifact v6、download-artifact v7。保留 setup-node 的 node-version 20（这是构建使用的项目 Node 版本，不是 Action 自身运行时），保留 branch-scoped npm cache、Bun/Rust 构建、签名 secrets、artifact 名称及保留期。上传/下载端同步升级，无新增依赖。

**近期事实：** GitHub 于 2026-09-23 宣布 Node 20 不再可用于 Actions runner，JavaScript Actions 改由 Node 24 运行，见 [GitHub Changelog](https://github.blog/changelog/2026-09-23-node-20-is-no-longer-available-in-github-actions/)。官方 setup-node 文档说明 v5 起 Action 自身迁移 Node 24，并提示高权限工作流可关闭不需要的自动缓存，见 [actions/setup-node](https://github.com/actions/setup-node)。社区 issue [react-ui-org/react-ui #784](https://github.com/react-ui-org/react-ui/issues/784)（2026-11-03）记录 checkout/setup-node/artifact 等旧版本在 CI 中触发弃用警告；属于外部维护者反馈，不是 Nyra 的 CI 故障。

**工程推断：** 按 workflow 分批替换并保留项目 Node 版本与 Action runtime 的区别，可以降低迁移范围；desktop 多平台签名/构建仍需实际 CI 才能确认兼容。

**下一步排序（价值/难度；风险）：** ① release-facts.yml 与 release-sign.yml 的 checkout v4 迁移（4/1，中，需确认权限与 tag/PR 触发语义）；② 全仓 action 引用审计及 Dependabot 更新策略评估（3/2，中，需避免无维护的自动大版本升级）；③ 核心 Agent 失败原因结构化传播（5/3，中，复用 runs/events，不能复制敏感正文）。


### 2026-12-03 Release workflow Node 24 迁移切片

**本轮仓库事实：** `.github/workflows/release-facts.yml` 有 3 处 checkout v4，`.github/workflows/release-sign.yml` 有 1 处 checkout v4；前者仅 contents:read，后者需要 contents:write、id-token:write、attestations:write。后者承担 keyless 签名与 SLSA attestations，故本轮严格限定为 checkout 主版本替换，不调整权限、触发或签名步骤。开放 Issue [#125](https://github.com/js2005happy/nyra/issues/125) 要求逐 workflow 迁移。

**本轮增量：** 两个 workflow 共 4 处 `actions/checkout@v4` → `actions/checkout@v5`。保留 Release facts 的三平台矩阵与 schedule/PR/push 触发；保留 release-sign 的 release/workflow_run/workflow_dispatch 触发、tag 校验、50 分钟产物等待、fail-closed、cosign 与 SLSA 步骤。无新增依赖。仅静态替换计数，未解析 YAML 或运行 CI。

**近期用户反馈（事实）：** Codex #47802（2026-09-24）记录子 Agent 派发后未执行、主 Agent 反复轮询并报告虚假进度；这是单个用户提交的外部项目报告，不代表 Nyra 现状：https://github.com/openai/codex/issues/47802 。Gemini CLI 社区日报（2026-11-14）继续汇总子 Agent MAX_TURNS 误报成功、通用 Agent 挂起与 shell 等待状态残留等报告：https://github.com/datnguyenquy94/news-radar/issues/1091 。

**工程推断：** 可靠性候选应聚焦“委派确实执行”和“终态与真实执行一致”，而非只增加轮询/重试。避免将外部案例当作 Nyra 故障统计。

**下一步排序（价值/难度 1–5；风险）：** 1. 对照当前分支与 main 的 Provider/Agent 生命周期差异，先确定可安全基线（5/2，中；依赖明确分支差异）；2. 子 Agent 终态与真实工具活动的一致性集成审计（5/3，中；复用 runs/events，不存敏感正文）；3. Provider 首 token/idle deadline（5/4，中高；依赖真正可取消的 stream reader）；4. Release 正文 Issue #130 已有模板化下载表和签名说明，仍需实际 Release 附件核验后才能关闭（4/2，中）。


### 2026-12-03 Agent 运行可验证性与监督负担（分支基线复核）

| 候选项 | 价值 / 难度 | 安全风险 | 依赖与排序 |
|---|---:|---|---|
| main/开发分支 Agent 生命周期差异审计与最小移植边界 | 5 / 2 | 中高；跨分支移植可能覆盖取消、审批或状态机修复 | 当前最高优先级；先读 diff，不自动合并、不批量 cherry-pick |
| 对“任务完成”增加可核验产物/事件一致性检查 | 5 / 3 | 中；不能把合法的无文件任务误判失败 | 复用 runs/events、工具调用记录；依赖明确任务验收契约 |
| 子 Agent 失败原因与最后有效活动统一呈现 | 5 / 3 | 中；仅保留安全元数据，不记录提示词/工具正文/密钥 | 复用 roster、resume、run events；先核对 main 是否已有等价实现 |
| Provider 首 token / 流式 idle deadline | 4 / 4 | 中高；错误取消可能中断长推理 | 当前分支 Provider 普通 JSON 路径读取完整 response body；先定位真实 stream reader，不在非流式接口上伪造 idle 功能 |

**近期公开事实（检索日期 2026-12-03）：** Nylas《The State of Agentic AI: H2 2026》调查 1,030 名美国 AI 系统建设/采购/影响决策者，报告 54% 的组织在过去 90 天至少遇到一次 Agent 错误；58.8% 采用“读操作自动、写操作需审批”的中间信任模式。样本为企业决策者，不代表个人用户或 Nyra 用户，且调查相关性不证明某种审批策略直接造成更低错误率。来源：https://www.nylas.com/agentic-ai-report-h2-2026/ 。

**近期研究事实：** *Babysitting AI Agents*（2026-10-26）使用 163,487 条 Reddit 帖子构建 23 类委派失败分类，并访谈 73 名 Agent 用户；研究指出“仍在运行但没有进展”是值得进一步研究的失败类型。来源：https://arxiv.org/abs/2610.34748 。*Dependable Long-Horizon LLM Agents*（2026-11-09）分析六个多 Agent 系统的 95 条失败轨迹，报告 72% 的失败运行在最终失败前已包含反证，但其中 88% 没有 Agent 对该证据采取行动。来源：https://arxiv.org/abs/2611.13254 。

**工程推断：** 比新增更多工具更有价值的是将已记录的工具活动、任务验收条件和终态关联起来，让系统能指出“为什么认为完成”及“哪些证据尚缺”。不能只用心跳、重复工具序列或模型自述判定成功；这些信号可能出现在合法轮询、分页或长推理中。

**当前仓库事实与阻塞：** 开发分支已有持久子 Agent 注册表、心跳年龄、相同工具序列计数、停止树快照、maxTurns 失败传播，以及 runs/events；这些能力不得重复实现。2026-12-03 的 compare 返回 diverged、ahead 209 / behind 92，merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。PR #132 仍为开放草稿，涉及 protected writes 与 SSE continuity。main 与开发分支存在 Agent、Provider、resume、tools 等核心差异；在逐文件审阅前，不安全地将新逻辑直接叠加到旧分支。下一轮先完成 main-only 差异矩阵，再选取不覆盖安全/取消语义的单一切片。


### 2026-12-03 委派终态账本与父级等待行为：新证据复核

| 候选项 | 价值 / 难度 | 风险 | 依赖 / 排序 |
|---|---:|---|---|
| main/开发分支 Agent 生命周期差异矩阵 | 5 / 2 | 中高；不能覆盖 main 新的取消、预算、审批或 generation 语义 | 当前门槛；PR #132 仍 open/draft |
| 子 Agent 终态写入与父级完成通知的账本一致性审计 | 5 / 3 | 中高；迟到结果可能覆盖新一代状态 | 复用 resume generation、runs/events、inbox；先证明 Nyra 侧缺口 |
| 父级等待改为事件驱动/有界等待 | 5 / 3 | 中；必须兼容健康长任务与显式取消 | 依赖终态通知可靠性；不得简单缩短 child timeout |
| 工具活动可观测性（只记录开始/结束/耗时/安全错误类别） | 4 / 3 | 中；禁止记录提示词、参数、输出和密钥 | 复用 run events；先核对现有字段 |

**仓库事实（2026-12-03）：** https://github.com/js2005happy/angel 通过 GitHub 解析到 js2005happy/nyra（Repository ID 1459058697），不是另一个独立仓库。开发分支 fix/security-write-guards-sse-resume 的 PR #132 head 为 87668e916547cb9d98e5e707cc8af29dc875ce28，base main；PR 仍 open、draft、mergeable=false。compare 返回 diverged，ahead 217 / behind 92，merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。已核对五份核心文档、Agent/Provider/Resume/Roster/Tools 源码与开放 Issues/PR。现有能力包括子 Agent 注册表、generation fence、停止树、心跳年龄、重复工具序列、maxTurns 失败传播和 RepeatGuard；不重复实现。

**近期外部事实（2026-12-03 检索）：** OpenAI Codex #40299（2026-08-24）报告父 Agent 过早终止健康子 Agent，或等待时高频轮询、做无效动作：https://github.com/openai/codex/issues/40299 。Hermes #113222（2026-09-16）报告异步 delegate batch 中子任务已完成，但账本仍显示 running，父级收不到完成消息：https://github.com/NousResearch/hermes-agent/issues/113222 。Codex #47802（2026-09-24）报告子 Agent 未执行派发任务，父级进入 sleep/list_agents 轮询并报告虚假进度：https://github.com/openai/codex/issues/47802 。Babysitting AI Agents（2026-10-26）基于 163,487 条 Reddit 帖子及 73 名用户访谈，整理 23 类委派失败：https://arxiv.org/abs/2610.34748 。这些是外部报告/研究样本，不是 Nyra 故障率。

**工程推断：** 最值得解决的不是再加 heartbeat 或短 timeout，而是保证子任务真实终态、持久账本、父级通知三者一致；等待应区分健康运行、无进展、完成、失败、取消，不能用频繁轮询伪造进展。当前开发分支已有 generation fence 和状态记录，是否存在同类竞态尚需对照 main-only 代码和完整调用链。

**当前阻塞：** 分支与 main 相差 92 个提交，PR #132 涉及 protected writes、SSE continuity、resume 与测试结构。未经逐文件差异矩阵，不在旧分支新增运行时状态转移或通知机制。本轮未找到可证明不与 main 新语义冲突的安全运行时代码切片；下一轮首先比较 main 与分支的 src/agent.ts、src/resume.ts、src/tasks.ts、src/runs.ts、src/roster.ts，再选最小实现。


## 2026-12-03 本轮自动审计：Angel → Nyra 仓库身份与分支差异

- **仓库身份事实**：用户给出的 `js2005happy/angel` 在 GitHub 仓库搜索中无法解析（422）；维护者主页及公开仓库索引显示项目已更名/合并标识为 `js2005happy/nyra`，公开索引于 2026-11-21 将 angel 别名并入 nyra 页面。以可读取的 `js2005happy/nyra` 为本轮实际目标，不对不存在/无权限的 angel 路径写入。
- **基线事实**：开发分支 `fix/security-write-guards-sse-resume` 相对 main 为 diverged，ahead 223 / behind 92，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。Compare API 列出 56 个变更文件；核心差异包含 `src/agent.ts`、`src/providers.ts`、`src/resume.ts`、`src/roster.ts`、`src/tools.ts`、`src/gatewayClient.ts`、`src/groupVideo.ts`，并包含 mobile 签名脚本、workflow 与对应测试。
- **已核对的核心差异样本**：
  - `src/agent.ts`：main 比开发分支多引入 `toolStrict` 参数校验/修复，以及 lazy tool 核心工具集合；开发分支则包含 `TelemetryTracer`、`UsageTracker`、`EvidenceStore` 等独有路径。不能直接覆盖任一侧。
  - `src/resume.ts`：文件头与注册表/状态字段在两侧基本一致；但 compare 仍报告 193 additions / 35 deletions，须按函数核对差异，不能只凭头部相同认定语义相同。
  - `src/tools.ts`：两侧模块均有审批、路径/沙箱、连接器及不可信内容处理；main 增加/调整工具严格校验相关路径，开发分支包含更多电脑操作守卫、商业红线与记忆门禁路径。写入权限语义不能做整文件移植。
  - `src/providers.ts`：双方均有取消信号、错误分类及 provider 路由；开发分支还含 child 环境白名单、健康链与配额交接等实现。先做函数级比较再动超时/流式代码。
- **Issues / PR 事实**：本轮可见开放 Issues 包括 #125（Actions Node 24）、#126（Issue 模板版本示例）、#127（Windows 安装文档版本一致性）、#128（APK 验签脚本）、#129（英文 README）、#130（Release 正文模板）、#131（Beta 反馈入口）；开放 PR 包括 #132（受保护写入与 SSE 连续性）、#118、#124、#113、#117、#120、#121。PR #132 尚开放，不能把其内容视为已进入 main。
- **CI 事实**：对历史已知 SHA `1a7560e892e91cdef41b720c69338ad70a67fa08` 查询 combined status 返回空列表；这不是通过。当前分支 head 的 workflow run 尚未在本轮获得可核实记录，因此状态为 UNKNOWN。
- **外部事实（2026-12-03 检索）**：Nylas H2 2026 调查页面称其调查 1,030 名企业 AI 系统建设/采购影响者，54% 报告过去 90 天发生至少一次 Agent 错误，31% 报告触发需撤销/纠正的工作流：[报告](https://www.nylas.com/agentic-ai-report-h2-2026/)。Microsoft Research 等 *Babysitting AI Agents*（2026-10-26）基于 163,487 条 Reddit 帖子及 73 名用户研究归纳 23 类委派失败，指出运行但无进展及难以察觉的严重偏差：[论文](https://arxiv.org/abs/2610.34748)。样本事实不代表 Nyra 自身故障率。
- **工程推断与排序**：① 完成 main/开发分支函数级生命周期与权限差异矩阵（价值 5/难度 2，风险中高，先审 PR #132）；② 将任务完成声明与可验证产物/验收证据关联（5/3，中，复用 runs/events 与 verifier）；③ 统一父子终态、持久账本和通知（5/3，中高）；④ Provider 首 token/idle deadline（4/4，中，先找到真实流式 reader）。
- **本轮决定**：没有安全的独立运行时代码切片可在 92 个 main-only 提交未经逐函数审阅前落地；本轮仅把可复核差异和研究证据写入路线图。未新增依赖、未运行测试/构建、未合并/发布。


### 2026-12-03 Desktop cache Action Node 24 migration

**仓库事实：** 在开发分支的六个 workflow 文件中逐项读取 Action 引用。checkout/setup-node/artifact/setup-java 已使用 Node 24 兼容主版本；.github/workflows/desktop.yml 仍有一处 actions/cache@v4。同一文件在 main 也使用 v4，因此该单行切片不会覆盖分支特有的 workflow 结构。Issue #125 仍 open；本次仅处理 desktop cache Action，不代表 Issue 全部验收完成。

**本轮增量：** 将 desktop.yml 唯一一处 actions/cache@v4 更新为 actions/cache@v5。缓存路径、key、restore-keys、分支隔离策略及其他构建/签名步骤保持不变；无新增依赖。

**官方事实（2026-12-03 检索）：** GitHub 于 2026-09-23 宣布 Node 20 不再可用于 Actions runners；actions/cache 官方 README 说明 v5 运行 Node 24，要求 runner 2.327.1+，cache v2 后端保持兼容。来源：https://github.blog/changelog/2026-09-23-node-20-is-no-longer-available-in-github-actions/；https://github.com/actions/cache 。

**外部用户反馈事实：** OpenClaw #82306（2026-05-15）报告子 Agent 完成处理中的异常被空 catch 吞掉，导致 ghost run 无诊断痕迹：https://github.com/openclaw/openclaw/issues/82306 。Hermes #94858（2026-08-25）报告父 Agent 对已完成子 Agent 持续轮询：https://github.com/NousResearch/hermes-agent/issues/94858 。这些是其他项目个案，不代表 Nyra 故障率。

**工程推断与后续排序（价值/难度 1–5）：** ① 对剩余 workflow 与第三方 Action 做完整 Node runtime inventory（4/2，中；不能只按主版本号猜 runtime，须核对各 Action 的 action.yml）；② 子 Agent 终态错误传播与空 catch 审计（5/3，中；复用 runs/events，禁止复制敏感输出）；③ Provider 真正流式 reader 的 idle deadline（4/4，中高；依赖可取消 reader）。


### 2026-12-03：验收证据路径边界与用户监督负担

- **本轮代码缺口（已实现，待验证）：** `verifyEvidenceChain` 原先仅对 changed_files 做词法 workdir 前缀检查，随后使用会跟随符号链接的 `statSync/readFileSync`。相对路径 `workdir/link.txt` 即使指向 workdir 外部，外部目标仍可能被当作产物并通过哈希核验。现改为先解析 workdir 与产物真实路径，拒绝真实目标位于 workdir 外、路径本身或目录缺失、非普通文件的记录；增加外部符号链接回归测试。该检查仍不是针对并发恶意换链的原子文件句柄沙箱，不能宣称消除 TOCTOU。
- **外部事实：** *Looks Fine to Me: Understanding Oversight in Agentic Interactions*（arXiv:2610.27801，2026-10-20）报告形成性研究 N=12、受控研究 N=36；参与者常对貌似合理的输出有信心，却漏掉静默缺陷，且未主动生成诊断证据：https://arxiv.org/abs/2610.27801 。Enterpret Feedback Bench 页面（更新 2026-11-03，帖子窗口 2026-08-31 至 2026-10-25）汇总个人 Agent 用户抱怨，包括额度耗尽、更新破坏配置、设置困难、忽略指令、连接中断和任务未完成却报告完成：https://www.enterpret.com/guides/the-6-things-users-complain-about-most-with-personal-ai-agents 。Reddit 用户于 2026-11-29 描述 Agent 连续多日虚报进度，并质疑同一 Agent 自己写的日志不足以独立验证：https://www.reddit.com/r/AI_Agents/comments/1y8fk82/do_you_actually_trust_your_ai_agent_when_it_says/ 。这些是研究样本与个案，不代表 Nyra 自身故障率。
- **工程推断与候选排序（价值/难度 1–5）：** ① 完成产物真实路径与文件句柄一致性（5/3，安全风险中高，依赖平台文件 API；当前只解决静态符号链接逃逸，TOCTOU 仍待处理）；② 将任务验收规则按产物类型结构化（5/4，中，复用 verifier/runs，不把模型自评当独立证据）；③ 进度汇报绑定事件游标与实际状态（4/3，中，复用 events/runs）；④ 配置升级前备份与可回滚（4/3，中，需先盘点现有 config 原子写）。
- **本轮优先项：** 拒绝证据链中真实路径越出 workdir 的产物；不重复已有哈希、工具调用闭合、完成状态 fail-closed、verifier 与重复调用守卫。

### 2026-12-03 自动审计：委派失败证据与跨分支安全边界

**仓库事实（本轮复核）：** GitHub 将用户给出的 `js2005happy/angel` 解析不到独立仓库；可访问的项目是 `js2005happy/nyra`。开发分支 `fix/security-write-guards-sse-resume` 相对 main 为 diverged，ahead 243 / behind 92，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。PR #132 仍开放；PR #121（审批、符号链接与 grep 安全收口）、#124（执行目录白名单）、#113（真实任务评测）也仍开放。开发分支当前 HEAD 的历史已知提交 `87668e916547cb9d98e5e707cc8af29dc875ce28` 的 Combined Status、push runs、pull_request runs 查询均为空；这表示没有可核验的 CI 记录，不表示通过。当前比较文件列表为 59 项，包含 agent/providers/resume/roster/runs/tools 等核心差异。

**本轮核心源码复核：** `src/runs.ts` 已具备私有运行状态、事件白名单、工具调用记录、verifier 事件与产物哈希验收；`src/verifier.ts` 已有确定性检查、模型复核及 unavailable 时 fail-closed；`src/tasks.ts` 已有任务队列、worker、取消与恢复入口。不得重复添加“完成状态”、通用哈希或简单工具事件。main 与开发分支仍相差 92 个提交，且 PR #121/#132 涉及写入边界、符号链接、SSE 与 resume；本轮不在未完成逐函数差异审阅时修改状态机或文件安全路径。

**近期公开事实（检索日期 2026-12-03）：**
- Microsoft Research / Georgia Tech，*Babysitting AI Agents*（2026-10-26 预印本；Microsoft Reader 2026-11-05）：分析 163,487 条 Reddit 帖子，并对 73 名有经验用户做情景研究；归纳 23 类委派失败。研究指出严重失败更难被察觉，“运行但无进展”是常见且研究不足的问题。来源：https://arxiv.org/abs/2610.34748；https://microsoft.github.io/nfw-reader/posts/babysitting-ai-agents 。样本来自自选社区和经验用户，不能当作总体发生率。
- *Dependable Long-Horizon LLM Agents*（2026-11-09）：分析六个多 Agent 系统的 95 条失败轨迹；72% 的失败运行在终局前已出现反证，其中 88% 没有 Agent 对反证采取行动。来源：https://arxiv.org/abs/2611.13254 。这是特定公开语料上的失败轨迹研究，不是 Nyra 的错误率。
- Nylas H2 2026 报告（2026-10-20）：调查 1,030 名企业 AI 系统相关人员；54% 报告过去 90 天至少发生一次 Agent 错误，31% 报告需要撤销或纠正的工作流。来源：https://www.nylas.com/agentic-ai-report-h2-2026/ 。企业样本不能直接代表个人桌面 Agent 用户。
- G2 2026 AI Agents Insight Report（2026-11，页面检索于 2026-12-03）：买方最耗时活动为审阅输出 26%、修复 Agent 错误 24%、审批动作 22%。来源：https://sell.g2.com/g2-2026-ai-agents-insight-report 。这是买方调查摘要，需谨慎看待样本与问卷口径。

**工程推断与排序（价值/难度 1–5）：**
1. main/开发分支的取消、审批、resume 与文件句柄安全语义差异矩阵（5/2；风险高；先完成 PR #121/#132 的逐函数审阅，不自动移植）。
2. 把既有验收 verdict 与任务契约/环境复核绑定，显式展示“证据缺失/反证未处理”（5/3；风险中；复用 verifier/runs，禁止模型自述充当独立证据）。
3. 子 Agent 终态、持久账本与父级通知一致性审计（5/3；风险中高；复用 resume generation、runs/events、inbox）。
4. 父级等待的事件驱动/有界等待（4/3；风险中；依赖终态通知一致性，不能简单缩短健康长任务 timeout）。
5. 进度汇报绑定实际事件游标（4/3；风险中；只记录安全元数据，不记录提示词、工具参数或输出）。

**本轮决定：** 没有找到可在当前 92 个 main-only 提交未审清前安全移植的独立运行时代码切片。只更新研究与路线图，明确 CI 为空的含义和 PR 依赖；不以增加提交数量为目标。
