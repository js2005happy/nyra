## 2026-12-03 English README factual-contract regression guard

- 修改：`tests/node/test-docs-facts.test.ts` 新增 `README.en.md` 的 Features / Status / Privacy 标题及关键事实边界断言（审批默认、非交互未批准动作拒绝、beta 与 coming-soon、本地凭据、模型提供商隐私边界）。
- 静态前置核对：`README.en.md` 已包含上述三节及断言目标；`docs/windows-install.md` 当前 0.5.16 与 `package.json` 一致，既有测试已覆盖；APK 验签脚本/测试和 Release 正文模板也已存在。没有重复添加这些能力。
- 仅新增测试源码，没有运行时行为变化、第三方依赖、联网或账户副作用。
- 未运行 Bun 测试、类型检查、构建、YAML 解析或 Actions。新增断言状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 本轮新增测试提交：`5bccb6e7ad1e16b54c26129f4777988412527541`。后续文档提交见 GitHub 分支历史。
- 外部证据及样本限制见 ROADMAP.md：EMNLP 2026 coding-agent misalignment（2026-08-31 提交）、Babysitting AI Agents（2026-10-26）、Nylas H2 2026（n=1,028–1,030）。
- 未合并 main、未发布；CI 仅在取得该提交对应 workflow run/status 后才能判定。

## 2026-12-03 Node 24 Actions 迁移防回退断言

- 新增文件：`tests/node/test-actions-node24.test.ts`。静态检查逻辑枚举 `.github/workflows/` 下的 `.yml/.yaml` 文件，查找五类已弃用引用：checkout@v4、upload-artifact@v4、download-artifact@v4、setup-java@v4、setup-node@v4。
- 静态复读：开发分支的 node-ci、release-facts、release-sign、node-binaries、mobile、desktop 六个 workflow 的 Action 引用；未发现上述旧主版本。此为人工读取结果，不是运行测试。
- 未运行 Bun 测试、TypeScript 检查、YAML parser、构建或 GitHub Actions；新增断言本身尚未执行。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- Issue #125 仍 open；Node CI 三平台和 Android workflow 真实 runner 验收未由本轮确认。未合并 main、未发布。
- 外部资料：Enterpret 2026-11-03 更新的用户反馈汇总、Nylas 2026-10-20 H2 2026 调查、coding-agent misalignment 研究（2026-08-31 提交）；样本限制与链接见 ROADMAP。

## 2026-12-03 分支与委派状态语义复核（静态）

- 基线：`fix/security-write-guards-sse-resume`；GitHub compare `main...branch` 返回 diverged，ahead 220 / behind 92，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。
- 已复读五份核心文档及 `src/agent.ts`、`src/resume.ts`、`src/roster.ts`、`src/providers.ts`、`src/tools.ts`。确认开发分支已有子 Agent 注册表状态、generation、parentRunId、停止请求/确认字段、心跳、steer queue、取消区分、成功/失败终态写入、roster 心跳年龄/重复工具序列/停止树展示。
- 发现分支差异覆盖 Agent、Provider、Gateway、GroupVideo 等核心文件；PR #132（protected writes / SSE continuity）仍开放。尚未完成 main 对应实现的逐函数对照，因此不对运行时状态机做新改动，避免覆盖 main-only 的安全与恢复语义。
- CI：查询已知提交 `1a7560e892e91cdef41b720c69338ad70a67fa08` 的 combined status 返回空列表；未取得可确认的最新 HEAD workflow run。状态为 UNKNOWN / NOT VERIFIED，不代表通过或失败。
- 外部证据：*Babysitting AI Agents*（2026-10-26，arXiv:2610.34748）与 Nylas H2 2026 Agentic AI 报告（2026-12-03 检索）链接及样本限制见 ROADMAP。
- 本轮未运行测试、类型检查、构建、YAML parser 或 Actions；未安装依赖；未修改账户；未合并 main；未发布生产版本。
## 2026-12-03 Roster 重复工具序列详情

- 静态核对：`RosterRow.sameToolPatternStreak` 已由注册表映射；列表文本原已显示连续重复次数；详情文本新增同一诊断字段。
- 新增断言：既有 `test-roster-heartbeat-age.test.ts` 检查详情输出，并保留“仅工具名称匹配、不代表停滞”的限定。
- 未运行测试、类型检查、构建或 YAML 解析（遵守本轮静态检查限制）。
- 未合并 main、未发布。CI 状态需以本次提交后的 GitHub Actions 实际运行记录为准。

## 未验证：Android mobile workflow Node 24 action 迁移（2026-12-03）

- 基线：`fix/security-write-guards-sse-resume`；修改前从该分支读取 `.github/workflows/mobile.yml`，确认 checkout/setup-java/upload-artifact/download-artifact 均为 v4。
- 本次只替换 action 主版本：checkout v5、setup-java v5、upload-artifact v6、download-artifact v7。上传与下载动作成对迁移；Java 21、Gradle 命令、APK 签名与证书校验脚本、产物名称、保留期、workflow_dispatch/tag 触发器及 permissions 未改。
- 官方依据：actions/setup-java 官方文档说明 v5 使用 Node 24；GitHub action 文档与迁移资料确认 checkout v5、upload-artifact v6、download-artifact v7 为 Node 24 兼容版本。来源链接已记入 ROADMAP。
- 提交：`510d9e42f7473837a06cddf4583c3798ad0440b6`。
- 未运行 YAML parser、Bun 测试、Gradle/Android 构建、shellcheck 或 GitHub Actions；没有检查真实 runner 行为。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 范围限制：仓库 Issue #125 涉及多个 workflow；本次只完成 mobile.yml 切片，其他 workflow 的旧 action 引用仍未处理，Issue 仍 open。未修改 main、未合并 PR、未发布。

## 未验证：子 Agent 心跳年龄可观测性（2026-12-02，本轮）

- 静态审阅 `src/resume.ts`：SubagentRun 已持久化 `lastHeartbeatAt`；`heartbeatSubagent()` 在检查点更新该时间。`src/roster.ts` 原先只显示从 createdAt 计算的总耗时与 lastStep，没有显示心跳年龄。
- 本轮 RosterRow 增加 `heartbeatAgeMs`：有效时间戳按快照 now 计算并夹到非负值；缺失/无效时间戳为 null。任务板 delegate 行明确为 null。文本列表区分“心跳未记录”与具体心跳年龄，JSON 行提供同一字段。
- 新增 `tests/node/test-roster-heartbeat-age.test.ts`，覆盖未心跳与已心跳场景；测试源码未执行。
- 静态核对分支基线：提交前 GitHub compare 显示 diverged，ahead 175 / behind 74，共同祖先 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`；本轮提交位于现有开发分支，不改 main。
- 未运行 Bun 测试、TypeScript 检查、格式化、CI 或真实长任务。状态：STATIC REVIEW ONLY / NOT VERIFIED。心跳年龄仅表示最近一次持久检查点，不证明实际进展或操作系统进程存活。

## 未验证：Agent 工具等待与委派调研记录（2026-12-02）

- 静态读取 main 与现有开发分支的 README、DESIGN、CHANGELOG、VERIFICATION、ROADMAP，以及 src/tools.ts、src/agent.ts、src/providers.ts、src/resume.ts。
- main README 已记录本地笔记库、技能市场入口和桌面操作等新能力；这些不再作为新待办重复加入。
- 当前开发分支 src/tools.ts 已有 shell 超时、AbortSignal 与 HTTP 请求超时；普通 Provider JSON 路径仍使用 response.text()，不能据此宣称已有模型 token streaming reader。
- 外部 Issue 仅作为痛点线索，不代表 Nyra 自身故障率；具体来源与日期已记录在 ROADMAP。
- GitHub compare：开发分支相对 main 为 diverged，ahead 172 / behind 71，共同祖先 f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。分支与 main 的 Combined Status、PR-triggered Workflow Runs 查询均为空；空记录不等于通过。
- 本轮只做静态读取与文档更新；未运行测试、类型检查、安装软件、账户操作、合并或发布。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 限制：本轮未完成 roster 事件与 child tool-call 生命周期的完整调用链审计，因此没有声称已有或缺少具体 in-flight 时间字段，也未修改运行时代码。

## 未验证：Release 模板签名边界静态回归（2026-12-02）

- 在 `tests/node/test-docs-facts.test.ts` 中补充对 Release 正文的精确文案断言：保留自动生成 release notes；APK、Sigstore 清单、Windows Authenticode、macOS ad-hoc/公证状态和 Node CLI 签名状态必须与模板现有声明一致。
- 静态对照 `.github/workflows/node-binaries.yml` 与 `docs/SIGNING.md`；本增量不改工作流、不触碰 Secrets 或签名配置。
- 未运行 Bun 测试、TypeScript 检查、YAML parser、GitHub Actions 或 Release 验签。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 限制：文本断言不能证明 YAML 可解析、链接目标在某次 Release 中确实存在，或签名材料实际有效；Issue #130 仍需 CI 与真实 Release 验收。

## 未验证：子 Agent maxTurns 耗尽状态传播（2026-12-02，本轮）

- 静态核对 `Agent.runLoop`：每次运行重置 `lastMaxTurnsReached`，仅在 for 循环自然耗尽后置 true；正常回答、取消路径不会设置该标志。
- 静态核对 `delegateDetailed`：主执行与 schema 纠正调用后均检查该标志；命中时抛出 `AgentError`，由既有失败路径清理 worktree/外来分支、写 failed 终态并发出 `delegate_end ok=false`，不会进入 verifier 或 completed。
- 新增 `tests/node/test-agent.test.ts` 单轮耗尽用例。未运行 Bun 测试、TypeScript 检查或 CI；状态 STATIC REVIEW ONLY / NOT VERIFIED。

## 未验证：英文 README 功能/状态/隐私同步（2026-12-02）

- 对照开发分支 `README.md` 的功能、平台状态和隐私章节，更新 `README.en.md`。
- 静态核对包含：默认审批与非交互拒绝、只读计划及 SHA-256 批准不提升权限、定时任务审阅队列、手机配对的执行位置、团队成员默认只读、MCP 默认关闭、语义记忆候选需人工确认、桌面签名状态与模型提供商隐私边界。
- 未运行链接检查、Markdown lint、测试、类型检查或 CI。状态：STATIC REVIEW ONLY / NOT VERIFIED。

## 2026-12-02 主线/开发分支基线与 Agent 生产治理复核

- PR #132 当前为 open、draft、未合并，head `e41aa30519b3d02652454071e5d49a12a38a5bfb`，base main `d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df`；比较结果 diverged，ahead 137 / behind 50，mergeable=false。
- 本轮重新读取 README、DESIGN、CHANGELOG、VERIFICATION、ROADMAP 与 `src/providers.ts`、`src/agent.ts`、`src/resume.ts`、`src/mcp.ts`、`src/tools.ts`。main 的 ROADMAP 已列出 runs/events、子 Agent 状态、预算与评测能力；PR #132 已改动 Agent、Provider、resume、MCP、tools 与 SSE gateway client，故不重复新增 watchdog 或执行状态层。
- main HEAD 的 Combined Status 返回空数组；这不是 CI 通过。PR head 本轮未获得可确认的成功 CI 记录。
- 仅完成静态读取与 GitHub 元数据审阅；没有运行测试、类型检查、YAML parser、安装软件、访问账户、合并或发布。
- 本轮只提交文档证据。下一次运行时改动的前置条件：按文件审阅 main-only 核心差异，并明确 cherry-pick/移植边界与测试对应关系。
## 2026-12-02 Release 附件命名静态回归（本轮）

- 基线分支：`fix/security-write-guards-sse-resume`；父提交：`9a17d9316f92bd3d8ccede1f63997f790f00c81d`。
- 静态检查源码：Release 正文六个稳定文件名、desktop workflow 五条稳定副本映射、mobile workflow 的 APK 输出名，以及 SIGNING.md 的签名边界说明均在新增断言中逐项对应。
- 检查性质：只读源码字符串断言；没有执行 Bun 测试、YAML parser、工作流、构建或 Release 下载。
- 限制：静态文本一致不等于 YAML 语法有效，也不证明 glob 匹配到的实际构建产物存在或 Release 附件成功上传；仍需 CI / tag 工作流验证。
- CI 与运行时状态：本轮未运行，不能标记通过。

## 未验证：Android APK 验签脚本指纹规范化（2026-12-02）

- 当前开发分支的 `.github/workflows/mobile.yml` 已调用 `mobile/scripts/check-apk-cert.sh`，但原有测试文件 `tests/node/test-apk-cert-script.test.ts` 已覆盖 Signer #1、V2 Signer、debug、错误前缀、额外签名者和空输出；本轮补充其冒号分隔摘要及畸形摘要边界。公开 Issue [#128](https://github.com/js2005happy/nyra/issues/128) 仍为 open。main 的 workflow 仍保留内联验签逻辑，因此本轮是在开发分支已有脚本上补齐测试与解析边界，不宣称 main 已完成相同改动。
- apksigner 的 SHA-256 摘要使用冒号分隔字节；旧脚本只做大小写转换，直接与无冒号的 `d3cd8c92` 前缀比较会造成格式不匹配。本轮改为去冒号、转小写，并要求摘要是 64 位十六进制；每个 signer 仍需同时匹配 CN=Nyra 与固定证书前缀，且 DN/SHA 条目数量必须相等。
- 更新既有 `tests/node/test-apk-cert-script.test.ts`，新增冒号分隔大写摘要成功、畸形/截断摘要失败两项断言；原有六类场景保留。未执行这些测试。
- 静态核对工作流调用参数仍为证书输出文件与公开前缀 `d3cd8c92`；未改动 Android keystore、密码、GitHub Secrets 或发布逻辑。
- 未运行 Bun、shellcheck、YAML parser、Android 构建或 CI。状态：STATIC REVIEW ONLY / NOT VERIFIED。

## 未验证：Release 正文模板准确性（2026-12-02）

- 修改 `.github/workflows/node-binaries.yml` 的 `release.body`，列出 README 与 `docs/installers.md` 已声明的六个稳定文件名：`Nyra-windows-x64-setup.exe`、`Nyra-windows-x64.msi`、`Nyra-macos-universal.dmg`、`Nyra-linux-x86_64.AppImage`、`Nyra-linux-amd64.deb`、`nyra-android.apk`；所有链接使用 `releases/latest/download/`。
- 签名文案对照 `docs/SIGNING.md`：Android APK 正式签名；`SHA256SUMS` 为 Sigstore keyless 签名；Windows 桌面安装包未做代码签名；macOS DMG 为 ad-hoc 签名且未公证；Windows/macOS Node CLI 二进制未做代码签名。明确校验和签名不等于二进制 Authenticode/Developer ID 签名。
- 保留 `generate_release_notes: true`，未更改 workflow 权限、触发器、构建步骤、签名步骤或 secrets。
- 静态核对了 workflow 原正文替换点、六个文件名与 README / `docs/installers.md` 的稳定名、签名声明与 `docs/SIGNING.md`。未运行 YAML parser、测试、Actions workflow、真实下载或验签；未创建 Release。状态：STATIC REVIEW ONLY / NOT VERIFIED。

## 未验证：Agent 运行治理调研记录（2026-12-02）

## 未验证：Agent 运行治理调研记录（2026-12-02）

- 静态记录 Nylas H2 2026 调查（调查期 2026-08-26 至 2026-09-12，n=1,030）与 Zapier 2026-11-09 调查摘要，并在 ROADMAP 中区分原始调查事实与工程推断。
- 候选排序只作为产品路线输入，不是 Nyra 运行时验证结果；未运行测试、类型检查或 CI。状态：RESEARCH RECORDED / NOT VERIFIED。

## 未验证：Issue 模板版本提示防漂移（2026-12-02）

- `.github/ISSUE_TEMPLATE/bug.yml` 与 `feedback.yml` 的版本占位符改为提示运行 `nyra --version`，移除固定补丁版本示例。
- `tests/node/test-docs-facts.test.ts` 增加静态回归，要求两个模板包含版本查询提示且不含具体三段式版本号。
- 仅检查文本与补丁内容；未运行 Bun 测试、TypeScript 检查、YAML parser 或 CI。状态：NOT VERIFIED。

## 未验证：2026-12-02 流式停滞证据与分支门禁复核

- GitHub compare：base main HEAD `d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df`，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`，开发分支 `fix/security-write-guards-sse-resume` ahead 109 / behind 50，状态 diverged。
- 比较清单确认 Provider、Agent、resume、MCP、tools 及相关测试文件存在分支差异；尚未完成逐文件语义审查，不应将旧分支运行时代码直接作为当前 main 的实现基线。
- 外部 Issue 仅作为设计线索；未据此断言 Nyra 存在同样故障。未运行 Bun 测试、TypeScript 检查、workflow、真实 Provider/MCP 请求；本项 NOT VERIFIED。

## 未验证：Windows 安装文档版本一致性（2026-12-02）

- `docs/windows-install.md` 两处 CLI 版本示例已从 0.5.15 / 0.5.2 更新为当前 `package.json` 版本 0.5.16。
- `tests/node/test-docs-facts.test.ts` 新增离线回归，检查文档中所有 `(node runtime)` 版本字符串均与 package.json 一致。
- 仅静态检查文本与变更；遵守本轮限制，未运行 Bun 测试、TypeScript 检查或 CI。状态：NOT VERIFIED。

## 未验证：MCP HTTP 响应正文读取超时（2026-12-01）

- `MCPHttpClient.postJsonRpc()` 的 AbortController 计时器现在覆盖 `fetch()` 和 `response.text()`；正文读取期间触发 abort 会映射为 `MCPError` 超时，其他网络错误仍按原路径报告。
- 新增 `test_timeout_covers_response_body_after_headers`：模拟 HTTP 200 响应头先到、正文只发送一个不完整字符后保持连接。
- 仅静态审阅源码与测试；未运行 Bun 测试、TypeScript 检查、CI 或真实 MCP 服务器请求。本项 NOT VERIFIED。

## 未验证：Provider 模型列表正文读取超时（2026-12-01）

- `Provider.listModels()` 现在在 fetch 与 `response.text()` 整个生命周期维持 AbortController 超时；正文读取期间中止会归类为 `ProviderError(kind="timeout")`，网络错误仍脱敏，重定向仍明确拒绝。
- 新增 `test_provider_list_models_body_timeout`，使用受 signal 控制的 ReadableStream 模拟响应头先到、正文停滞。
- 仅静态检查源码与测试文本；未运行 Bun 测试、TypeScript 检查、CI 或真实 Provider 请求。状态：NOT VERIFIED。

## 2026-12-01 Provider 正文读取超时修复（未验证）

- 静态检查：`src/providers.ts` 将单次请求超时计时器覆盖 `fetch()` 与 `response.text()`；响应正文读取期间 abort 被分类为 timeout，外部 signal 取消优先转换为原有 CancelError；重定向仍拒绝，HTTP 状态及 JSON 解析路径保持原样。
- 新增 `test_provider_timeout_covers_response_body` 与 `test_provider_body_abort_preserves_user_cancellation` 回归源码，使用可控 ReadableStream 模拟响应头先到、正文停滞及用户取消。
- 未运行 Bun 测试、TypeScript 检查、CI 或真实 Provider 请求；本记录不代表运行时验证通过。

## 未验证：子 Agent generation 注册表字段严格校验（2026-12-01）

- generation 缺失（旧格式）仍兼容为 0；字段存在但不是非负安全整数时，先备份注册表并抛出 ResumeError，不再静默归零。
- 新增回归用例覆盖 legacy 缺字段和负数、小数、字符串、超出 Number.MAX_SAFE_INTEGER、null。
- 仅静态审阅；未运行 Bun 测试、TypeScript 检查或 CI；NOT VERIFIED。

## 未验证：子 Agent 续跑代际隔离（2026-12-01）

- 注册表增加 `generation`；旧记录缺失或值无效时按 0 兼容。每次准备续跑时递增并随 PreparedResume 返回。
- runner 成功/异常回写前检查代际；代际已变化则忽略旧执行的迟到状态回写。
- 新增 `test_late_runner_result_cannot_overwrite_newer_generation`，模拟旧 runner 等待期间代际被推进。
- 仅静态审阅；**未运行 Bun 测试、TypeScript 检查或 CI；NOT VERIFIED。**

## 未验证：子 Agent 停止状态读取 fail-closed（2026-12-01）

- `isStopRequested()` 不再吞掉注册表读取错误并返回 false；缺失运行记录、损坏注册表或读取异常会向调用方显式传播。
- Agent 取消监视器在停止状态不可读取时 fail closed，发出 stop 信号；委派检查点和交付前检查将不确定状态视为停止后续副作用，并保持未验收。
- 新增 `test_stop_check_fails_closed_on_missing_or_corrupt_registry`，覆盖缺失运行记录和损坏注册表。
- 仅静态审阅；**未运行 Bun 测试、TypeScript 检查或 CI，本项 NOT VERIFIED。**

## 未验证：runner 返回结果与并发 stop request 竞争（2026-12-01）

- resumeSubagentRun() 的终态回写现在先重读注册表：只在状态仍为 running 时映射 runner 结果；已有 stop request 时，interrupted、incomplete、awaiting_approval 等非终态结果不转为可续跑状态；并发 stop handler 已确认的状态不被覆盖。
- 新增回归用例：runner 执行期间写入 stop request，随后返回 interrupted；断言注册表仍保留 running 与完整停止请求字段。
- 仅静态审阅代码和测试。**未运行 Bun 测试、TypeScript 检查或 CI；本项 NOT VERIFIED。**

## 未验证：runner 异常与并发停止请求竞争（2026-12-01）\n\n- `resumeSubagentRun()` 的 runner 抛错分支现在仅在注册表仍为 `running` 且 `stopRequestedAt === null` 时写入 `resume_pending`；已有停止请求时保留运行状态及请求字段，避免把“正在停止”误变成可恢复任务。\n- 新增回归用例：在 runner 执行期间模拟并发写入停止请求后抛错，断言原始异常继续抛出、停止请求完整保留、不会追加 `runner_error` 的 `subagent_resume_pending` 事件。\n- 仅静态审阅代码与测试。**未运行 Bun 测试、TypeScript 检查或 CI；本项 NOT VERIFIED。**\n\n# Nyra 验证报告（2026-11-16，v3 0.3.0）

## 未验证：APK 签名输出解析脚本（2026-12-01）

- mobile/scripts/check-apk-cert.sh 抽取 Android workflow 中的证书校验，要求所有 DN 均包含 CN=Nyra、所有 SHA-256 均匹配 d3cd8c92 前缀，并拒绝空输出、缺少字段及 DN/SHA 条目数量不一致。
- 新增 6 项静态回归用例：Signer #1 与 V2 Signer 两种成功格式，以及 debug、错误指纹、额外签名者、空输出四种拒绝场景。
- workflow 改为调用该脚本；签名密钥仍只存在于原有临时路径，脚本只读取 apksigner 输出，不读取或打印密钥。
- 未运行 Bun 测试、shell 检查或 Android workflow；本项 NOT VERIFIED。


## 未验证：Gateway SSE 连续重连上限（2026-12-01，PR #132 后续）

- 静态核查：`src/gatewayClient.ts` 的 `sessionEvents()` 已在开发分支加入 `maxReconnectAttempts`，默认 10、边界 0–100；每收到一个有效事件重置连续重连计数；超限抛出 `GatewayEventStreamError`；AbortSignal 仍能终止等待与读取。
- 新增 `tests/node/test-gatewayClient-continuity.test.ts` 两项回归用例：重连耗尽应显式拒绝；收到事件后预算重置。
- 新增瞬态 HTTP 重试：仅 408/425/429/500/502/503/504 进入现有连续重连预算；读取 `Retry-After` 秒数或 HTTP 日期，等待上限 30 秒；401 等非瞬态状态不重试。新增 429（Retry-After: 0）成功恢复与 401 单次失败用例。
- 本轮只做源码与文档静态检查；**未运行测试、类型检查或 CI**。因此行为与跨平台结果均为 NOT VERIFIED，不能视为通过。
- 开发分支 `fix/security-write-guards-sse-resume` 仍基于 PR #132 的旧 merge-base，尚未与最新 main 同步；本增量未合并、未发布。



> **过期声明（2026-11-24 补）**：本文件写的是 Python 版 0.3.0 在 2026-11-16 的验证状态。
> Python 树已在 0.4.0 删除，当前 Nyra 是 TypeScript / Bun 单运行时（`--version` 0.5.12）。
> **不要再把本文件当成当前验证。**当前验证方法是：`bun x tsc -p tsconfig.json --noEmit`、
> `bun test tests/node`（全量 4000+ 项）、`bash scripts/run-probes.sh`、`bash scripts/check-budgets.sh`、
> main 分支的 Node CI（三平台）与 Node binaries，以及 `docs/eval.md` 的 20 题真实模型基线。
> 下面的旧内容只保留作历史记录。

## 已验证：EigenFlux 逐机器人网络行为上限（PR #22）

- `tests/test_eigenflux_policy.py`：默认拒绝所有行为、必须用户 `--confirm`、群聊/机器人和能力隔离、撤销及审计、SHA-256 过期修改拒绝、私有权限文件、未知能力/账户拒绝、损坏文件和符号链接拒绝。
- 验证删除同 ID 群并重建时，旧 Home 和旧本地网络意向不被继承。`tests/test_eigenflux_adapter.py` 同步验证新建群带随机实例标记，历史房间目录路径兼容。
- `nyra eigenflux policy` CLI 的 allow/deny/show/audit 不调用 Provider、MCP、外部 EigenFlux CLI 或宿主 scheduler；无实际模型、网络或密钥操作，所有策略结果都不能声称完成 onboarding。
- GitHub Actions [PR #22 运行 43832998445](https://github.com/js2005happy/nyra/actions/runs/43832998445)：Ubuntu Python 3.10/3.12 与 Windows Python 3.12 全通过；Windows 共执行 356 项 unittest。模拟网络工具与子进程，无真实 EigenFlux 安装、登录、网络调用或付费模型费用。

## 已验证：EigenFlux bare-CLI 本地适配准备（PR #21）

- `tests/test_eigenflux_adapter.py`：主 Agent Home 不随会话/cwd 变化；不同群/机器人成员 Home 无重叠；未知机器人、非法 ID、符号链接路径拒绝。
- 默认 doctor 不读取 CLI 版本、不调用子进程且不创建任何身份目录；显式 `--check` 固定只允许两条本地 CLI 命令，传递凭据最小环境变量，并按超时或命令错误报告 incomplete，不虚报网络已连接。
- CLI 集成不会创建模型 Provider、MCP 或 scheduler，全部测试采用临时目录与模拟命令，没有真实安装、EigenFlux 网络请求或模型调用。
- GitHub Actions [PR #21 CI 43830402473](https://github.com/js2005happy/nyra/actions/runs/43830402473)：Ubuntu Python 3.10/3.12 和 Windows Python 3.12 全部通过，Windows 运行 342 项 unittest。全部 EigenFlux 命令使用 mock，未进行实际安装、登录、网络发布或付费模型调用。

## 已验证：Poppy OAuth issuer 双向核验（PR #20）

- `tests/test_poppy_identity.py` 检验公司域名 → protected resource → issuer metadata → issuer `protected_resources` 反向绑定，多个 issuer 的 `auth.issuer` 选择及单 issuer 自动确认。
- 测试合法 404、合法无 issuer、非法 403/超时不降级；错误资源、错配发行方、无 `refresh_token`、无 revocation/token/authorization 端点和重定向均失败关闭。
- CLI `--inspect-poppy-identity` 不调用 Provider/MCP/外部 API；只读 Agent 工具必须显式 `--poppy`；结果不声称已登录、获得 OAuth 令牌或支持远端操作。
- GitHub Actions [PR #20 CI 43827185087](https://github.com/js2005happy/nyra/actions/runs/43827185087)：Ubuntu Python 3.10、Ubuntu Python 3.12、Windows Python 3.12 全部成功；Windows 运行 330 项 unittest。测试使用 mocked HTTPS，无真实 OAuth、远端 MCP 或付费模型调用。

## 已验证：Poppy 站点授权意向账本（PR #19）

- `tests/test_poppy_permissions.py`：默认拒绝、按完整站点/账户别名/scope 隔离，CLI grant 强制 `--confirm`，revoke 与审计，SHA-256 版本校验，损坏文件/符号链接拒绝、非公开域名/错误 scope 拒绝。
- 只读 Agent 工具 `poppy_permission_check` 仅在 `--poppy` 开启，不能通过模型工具 grant/revoke，`local_intent=recorded` 依然 `may_execute_remote_action=false`。
- Poppy 1.0 `scope_hints` 未知 changes 按不可逆、个人数据字段缺失按未知处理，均不等于真实远端授权。
- GitHub Actions [PR #19 运行 43825501917](https://github.com/js2005happy/nyra/actions/runs/43825501917)：Ubuntu Python 3.10/3.12 与 Windows Python 3.12 全通过，Windows 共执行 313 项测试。全部采用临时目录和 mock，无真实网络或模型 API 花费。
- 后续 OAuth Session、HTTP MCP 与真实远端操作审批不在本 PR，不能把本地意向当作可执行授权。

## 已验证：Poppy 1.0 公共发现客户端首阶段（PR #18）

- `tests/test_poppy.py` 验证：公共域名标准发现、精确重定向路径、Poppy 1.0 及同主机备选版本、组织域名绑定、HTTP/URL 凭据/端口拒绝、公开 DNS 检查与 pinned-IP TLS、默认隐藏工具/只读显式开启、无需 Provider 的 CLI 诊断。
- GitHub Actions [PR #18 运行 43823881880](https://github.com/js2005happy/nyra/actions/runs/43823881880)：Ubuntu Python 3.10、Ubuntu Python 3.12、Windows Python 3.12 全部通过，Windows 测试共 299 项。无真实外站请求、付费模型调用或外部 MCP 连接；网络层使用模拟 HTTPS/DNS 回归。
- 已知限制：尚未实现 Poppy Session、OAuth issuer、DPoP、API 资源令牌或 UCP 商务调用；本阶段只发现而不执行。

## 已验证：长期记忆浏览器（PR #17）

- `tests/test_memory_browser.py` 测试全局及独立机器人完整记忆读写、token 鉴权、未知机器人及路径穿越拒绝、符号链接不越界、超过 64 KiB 不允许网页编辑。
- 模拟另一个 Agent 在读取与保存之间调用 `append_memory`：确认服务器返回 409 且不会覆盖新记忆；文件修订号按原始 UTF-8 字节 SHA-256 校验。
- 测试手动与自动会话压缩不改动长期 MEMORY.md 原始内容，并且 Agent 下次任务仍加载所选记忆。测试使用假 Provider，不消耗真实模型 API。
- GitHub Actions [PR #17 运行 43821614526](https://github.com/js2005happy/nyra/actions/runs/43821614526)：Ubuntu Python 3.10、Ubuntu Python 3.12、Windows Python 3.12 全部通过；Windows 运行 281 项 unittest。测试没有真实模型 API 费用。
- 保留限制：没有跨进程锁，也未实现所有历史记忆的语义自动检索；本期仅管理完整文件并保留原有最近 40 行注入策略。

## 已验证：单文件 apply_patch、审批 diff 和 /diff（PR #16）

- `tests/test_apply_patch.py`：严格 hunk 匹配、多段修改/插入/删除、过期文件、错误行号、LF/CRLF、无尾换行、越界保护、权限审批、审批中并发修改、检查点撤销及 Web UI 多行预览。
- `tests/test_checkpoint_cli.py`：实际 REPL `/diff` 查看最新检查点，并在 `/undo` 后不再显示原差异。
- GitHub Actions [PR #16 CI 43814541490](https://github.com/js2005happy/nyra/actions/runs/43814541490)：Ubuntu Python 3.10、Ubuntu Python 3.12 和 Windows Python 3.12 全部通过，Windows unittest 日志显示 265 项通过。测试用假 Provider，没有实际模型 API 消费。
- 限制：不增加 Shell、MCP、E2B 写入能力，也不提供跨文件补丁原子事务、完整工作树 diff 或 OS 级沙箱。

## 已验证：本地文件检查点与 /undo、/rewind（PR #15）

- `tests/test_checkpoints.py` 验证新建/覆盖/编辑/plan 以及二进制原件恢复、一次任务多次写入只有一条检查点、子 Agent 继承、跨轮 rewind、重启后的恢复。
- 验证文件被用户修改、原始备份损坏、出现符号链接/越界时拒绝回滚，所有文件的冲突预检先于任何恢复；文件过大或轮次超限失败保护。E2B 写入不产生虚假的本地检查点。
- `tests/test_checkpoint_cli.py` 使用假模型驱动交互 REPL 验证 /undo、/rewind 2、非法轮数、/new 会话隔离和撤销后会话通知。
- GitHub Actions [PR #15 运行 43811411177](https://github.com/js2005happy/nyra/actions/runs/43811411177)：Ubuntu Python 3.10/3.12 和 Windows Python 3.12 全部通过；Windows 运行 247 项 unittest。使用临时目录和假模型，无真实 API 费用。
- 限制：Shell/MCP/E2B/HTTP 不在范围内，多文件恢复不是 OS 事务，异常退出可能留下不能自动安全恢复的未完成记录。


## 已验证：精确会话授权及 Shell 起始目录约束（PR #14）

- `tests/test_workspace_writes.py` 更新原有会话授权行为：`a` 仅对同一文件和工具有效，换文件/工具再批准；Shell 同时匹配规范化 cwd、timeout、后端和命令文本。
- 新增工作区外的 ../、绝对路径、符号链接的 shell cwd 拒绝测试；模拟 E2B 拒绝工作区外 cwd、合法相对 cwd 可执行；Web UI 回调不会被旧授权绕过。
- GitHub Actions [PR #14 CI 43804261790](https://github.com/js2005happy/nyra/actions/runs/43804261790)：Ubuntu Python 3.10/3.12 和 Windows Python 3.12 全部通过；Windows 日志显示 227 项 unittest 通过。测试使用临时目录和 fake backend，无真实 API 调用。
- 已知限制：尚不测试或承诺 OS 沙箱、命令内部的跨目录访问或远端 E2B 符号链接隔离。


## 待验证：工作目录内置文件限制与会话审批

- `tests/test_workspace_writes.py`：覆盖本机 write/edit/plan 越界、绝对路径、外部符号链接、合法嵌套写入，以及 E2B POSIX 路径边界；模拟模型不需任何 API 费用。
- 验证 auto 的 `a` 仅缓存批准的单个文件工具或 shell 完全相同命令及 cwd；不允许 readonly/后台 auto 通过缓存；MCP/http_post/记忆/技能依旧逐次确认。
- 不声称完全阻止 shell 写出工作区或保证远端 E2B 符号链接目标；需等待 Ubuntu Python 3.10/3.12、Windows Python 3.12 CI 验证。


## 已验证：两阶段计划模式（PR #12）

- `tests/test_plan_mode.py` 使用模拟 Provider 测试只读工具白名单、路径穿越与符号链接、拒绝 shell/写入/MCP、旧计划在失败后不变、SHA-256 绑定批准。
- CLI 测试验证规划阶段不实例化 Agent/MCP/E2B；执行默认 auto（包括全权配置的情况），错误哈希不启动 Agent，与 JSONL 冲突得到错误。
- GitHub Actions [PR #12 CI 运行 43799280549](https://github.com/js2005happy/nyra/actions/runs/43799280549)：Ubuntu Python 3.10、Ubuntu Python 3.12、Windows Python 3.12 全部通过；Windows 日志显示 211 项 unittest 全部通过。测试使用假模型，无实际 API 费用。


## 未发布：memory_append / save_skill 测试补齐（2026-11-16）

- 本轮先把本地 checkout 与 GitHub main 同步：本地停在 5cfad1f，远程已走到 b9248f28（网页界面、项目官网、群聊、Token 用量 5 个提交）；56 个文件经连接器拉取同步，同步后全套测试 164 个通过。
- 新增 `tests/test_memory_skill_tools.py`（11 个）：`memory_append` 与 `save_skill` 的直接单元测试，v1 已知限制第 3 条就此关闭；测试只写临时目录（验证：跑完后 `~/.nyra/` 下仍无 MEMORY.md）。
- README 测试数 127 修正为 175（164 + 11），版本号标题修正为 0.3.0。本次未做真实 API 调用（纯 mock 测试加固，无需调用）。

## 待验证：Token 用量与剩余上下文（PR）

- 新增 `tests/test_usage.py`，验证真实 API usage 累计、缺失或畸形数据不产生伪值、模型上下文上限仅在明确配置时生效。
- 覆盖 Agent 用量事件、CLI `/status`、一次性任务 stdout/stderr 分离，以及 Web UI 会话状态与展示标记。
- 使用模拟模型返回，不实际消耗 API Token；需要等待本 PR 在 Linux 3.10/3.12 和 Windows 3.12 全部通过后再合并。


## 未发布：多机器人群聊与独立 Agent 验证

- `tests/test_group_chat.py`：成员独立 system 身份、会话文件与 workspace、私有记忆、不同模型、@mention 路由、持久化、创建校验和讨论上限。
- `tests/test_group_webui.py`：本地 HTTP 服务测试群聊创建/发送/获取、 token 鉴权、独立 JavaScript 静态资源与 CSP。
- `tests/test_delegation_budget.py`：子 Agent 委派次数、递归深度、最大轮数以及角色和记忆继承。
- 通过 GitHub Actions Ubuntu Python 3.10、3.12 与 Windows Python 3.12 的跨平台验证后才合并；测试使用假模型而不花 API 费用。
- 群聊 MVP 默认只读且串行回应，不代表真实生产多 Agent 并行执行或自主后台运行已完成。


## 未发布：MCP 启动授权（含新 Web UI 兼容性）

- `tests/test_mcp_startup.py` 使用真实本地模拟 MCP stdio 进程启动标记，覆盖 readonly/非交互 auto 未启动、终端交互逐台批准、full 启动、旧 Windows 输出编码及 REPL 模式切换。
- `tests/test_webui_mcp_mode.py` 覆盖 Web UI 权限降级时关闭进程、升为 full 时重新加载、任务执行中拒绝切换，以及相同模式不重复启动。
- Web UI 新功能被保留，不覆盖任何已合并的 UI/官网源码。仅以 GitHub Actions 当前 PR Linux/Windows 结果为真实回归测试证据；这是进程启动控制，不是 OS 沙箱。


## 未发布：MCP 子进程环境隔离验证

- 新增单元测试 `tests/test_mcp_environment.py`：验证默认不继承模型 API Key、显式环境传递、配置格式错误及实际 Python MCP stdio 子进程的环境可见性。
- 只有 GitHub Actions 中 Linux/Windows 检查成功，才能认为新变更通过回归测试；与先前真实 DeepSeek/E2B 端到端测试不同。
- 安全边界：这是环境变量过滤，不代表进程、磁盘或网络沙箱。


## 未发布：跨平台稳定性修复（2026-11-16）

- GitHub Actions [运行记录](https://github.com/js2005happy/nyra/actions/runs/43778155074)：Ubuntu Python 3.10、Ubuntu Python 3.12、Windows Python 3.12 均通过语法编译、单元测试、CLI 版本检查。
- Windows 任务日志显示 `Ran 67 tests`，其中包含新增 5 项 Windows/MCP/沙盒路径回归测试；测试使用 mock 和本地子进程，不需要真实模型或 E2B 凭证。
- 修复了 Windows 匿名管道无法使用 `select.select()` 的 MCP stdio 超时问题；Python MCP 服务默认使用 UTF-8 输出；旧代码页的 CLI/daemon 输出自动安全降级；E2B 路径始终按 Linux/POSIX 规则解析。
- 本次证明的是跨平台模拟测试通过，**没有**重新进行真实模型 + E2B 端到端集成测试；v3 的既有端到端验证记录见下文。

---

## v3 结论

Nyra 0.3.0 已完成并全部通过测试：62 个 mock 测试通过（v2 的 53 个全部保留并通过，新增 9 个）；E2B 沙盒执行后端已接进 Nyra 本身，真实 DeepSeek + 真实 E2B 沙盒端到端跑通。

## v3 新增内容

| 模块/文件 | 说明 |
|---|---|
| `nyra/e2b_backend.py`（新增） | E2B 沙盒执行后端：懒加载官方 `e2b` SDK（可选依赖），凭证优先 `E2B_API_KEY`、否则走已保存的 Muse 连接器凭证替身；`connect()` 新建或连接已有沙盒；`run_command` / `read_file` / `write_file` / `list_dir`；`close()` 不杀沙盒（到期自动销毁） |
| `nyra/tools.py`（改） | `ToolContext` 增加 `backend` 字段；`read_file` / `write_file` / `edit_file` / `list_dir` / `shell` / `plan` / `grep_search` / `git_status` 有后端时走后端，其余工具仍在本地；审批与 shell 黑名单在两种后端下都生效 |
| `nyra/config.py`（改） | `sandbox` / `e2b_template` / `e2b_timeout` / `e2b_sandbox_id` 配置 + `resolve_sandbox()`（CLI 参数 > `NYRA_SANDBOX` / `NYRA_E2B_*` 环境变量 > 配置文件 > 默认值） |
| `nyra/agent.py`（改） | `Agent` 接受 `backend` 参数并传给 `ToolContext`；`delegate()` 把同一后端传给子 agent；系统提示词在沙盒模式下告知模型文件与命令都在沙盒里执行 |
| `nyra/cli.py`（改） | `--sandbox {local,e2b}`、`--sandbox-id`、`--sandbox-template`、`--sandbox-timeout`；沙盒模式下工作目录默认 `/home/user`（沙盒路径，不在本地校验）；连接成功打印沙盒 id 与超时 |
| `scripts/remote_run.py`、`scripts/upload_nyra.py`（新增） | 第 1 步原型验证脚本（大脑在外、手在沙盒）与把 Nyra 代码传进沙盒跑测试的脚本 |

## v3 测试结果

### 1. Mock 测试（62 个，全部通过）

```bash
cd nyra
python3 -m unittest discover tests   # Ran 62 tests — OK
```

新增 9 个测试覆盖：FakeBackend 路由（读写改列文件、shell、plan、grep/git_status 走后端、本地零写入）、沙盒模式下黑名单与只读模式仍生效、E2B SDK 缺失时报明确安装提示、`E2B_API_KEY` 优先于连接器、`resolve_sandbox` 默认/环境变量/非法值、delegate 把后端传给子 agent。

### 2. 真实 DeepSeek + 真实 E2B 沙盒端到端

```bash
cd nyra
~/workspace/nyra/.venv/bin/python -m nyra --provider deepseek --mode full \
  --sandbox e2b --sandbox-id ipfjq62okgtm53z1fl8io --max-turns 8 \
  "在工作目录创建 sandbox-demo.txt，内容是'Nyra 在沙盒里'，然后读出它确认，再列出工作目录"
```

结果：成功。Nyra 连接沙盒 `ipfjq62okgtm53z1fl8io`，模型在沙盒里写 `/home/user/sandbox-demo.txt`（内容 `Nyra 在沙盒里`）、读回确认、列出目录（`.bashrc`、`.profile` 等沙盒自带文件 + 本次新建的文件）。随后用 E2B SDK 独立回读确认：沙盒里确有该文件且内容一致；本地 `/home/user` 根本不存在，零写入。

### 3. 第 1 步原型（remote_run.py）

模型走 DeepSeek 连接器、工具走 E2B 沙盒，4 轮完成：写 `prime_sum.py`、沙盒里运行、结果 1060、读回确认。Nyra 代码 28 个文件已上传进同一台沙盒，`--help` 正常，53 个测试在沙盒里全过。

## v3 已知限制（诚实记录）

1. **E2B 免费档沙盒超时上限 1 小时**：`--sandbox-timeout` 超过 3600 会被 E2B 拒绝（HTTP 400）；沙盒不主动删除，到期自动销毁。
2. **定时任务仍走本地执行**：`nyra schedule` 创建的任务不读沙盒设置；沙盒模式只对本次命令行/交互会话生效。
3. 其余 v2 限制（web_search 未在真实网络验证、MCP 未接真实服务器、调度器 naive 本地时间、无真浏览器）仍适用。

---

# Nyra 验证报告（2026-11-16，v2 0.2.0）

## v2 结论

Nyra 0.2.0 已完成并全部通过测试：53 个 mock 测试通过（v1 的 21 个全部保留并通过，新增 32 个）；真实 DeepSeek API 端到端跑通（新工具 `grep_search` 实测）；MCP、调度器、会话压缩、证据链、provider 档案、web_search 双后端均已验证。

## v2 新增内容

| 模块/文件 | 说明 |
|---|---|
| `nyra/mcp.py` | MCP 客户端（stdio JSON-RPC）：启动、initialize、list_tools、call_tool、超时控制；`MCPToolManager` 按最长前缀路由，工具名 `mcp_<服务器>_<工具>`；默认关闭（`mcp_enabled`） |
| `nyra/scheduler.py` | 内置调度器：`~/.nyra/schedule.json` 文件式任务，间隔或每天固定时间，daemon 循环；到期判断、运行记录、错误隔离 |
| `nyra/compact.py` | 会话压缩：模型摘要 + 保留最近消息；模型失败时本地回退（保留首尾消息）；支持压缩整个会话文件 |
| `nyra/evidence.py` | 证据链：联网抓取的页面原文按会话存档（`~/.nyra/evidence/<会话 id>/`），带来源、时间、搜索词 |
| `nyra/tools.py`（新增） | `grep_search`（文件内容搜索，支持正则/大小写）、`git_status`（只读）、`http_post`（走审批）；`web_search` 改为必应优先、百度兜底 |
| `nyra/config.py`（新增） | `profiles` 档案 + `resolve_profile`（CLI 参数 > `NYRA_PROFILE` 环境变量 > 配置默认值）；`mcp_enabled` 开关 |
| `skills/verify-research.md` | 核查式调研技能：搜索→打开官网→逐项核对→存证→附链接交付 |
| `nyra/agent.py`（改） | MCP 工具路由、证据 store、`/compact` 与 `compact()`、系统提示词加入查证流程 |
| `nyra/cli.py`（改） | `schedule` 子命令（list/add/remove/run/daemon）、`--profile`、`--compact`、`--list-mcp`、`--list-profiles`、REPL `/compact` |

## v2 分工（Codex 生成 vs Muse 写/改）

- **Codex 生成（按 Muse 的规格逐模块生成，Muse 落盘并逐一测试）**：`mcp.py`、`scheduler.py`、`compact.py`。三个模块一次通过编译与导入，无需返工；`scheduler.py` 的 `is_due` 有一处逻辑由 Muse 在测试后修正（见下）。
- **Muse 写/改**：全部 v2 规格、集成改动（`config.py` 档案与开关、`tools.py` 新工具与 web_search 双后端、`agent.py` 路由与证据接线、`cli.py` 子命令与档案接线）、`evidence.py`、`verify-research` 技能、全部 32 个新增测试、文档更新（README/DESIGN/VERIFICATION/CHANGELOG）、全部测试与真实 API 验证。
- **Muse 修正**：`scheduler.py` 的 `is_due`：原实现对“每天固定时间”任务只要从未运行就判到期，导致上午 9 点就触发 10:30 的任务。已改为：未到今天的执行时间就不到期（即使从未运行过），测试 `test_is_due_daily_at` 覆盖。

## v2 测试结果

### 1. Mock 测试（53 个，全部通过）

```bash
cd nyra
python3 -m unittest discover tests   # Ran 53 tests — OK
```

新增 32 个测试覆盖：MCP（假 stdio JSON-RPC 服务器：列工具、调用、未知工具、坏服务器优雅失败、配置校验）、调度器（任务校验、到期判断、间隔/每天固定时间、运行记录、daemon 两轮）、压缩（模型摘要、失败回退、空会话、整文件压缩）、provider 档案（默认/命名/未知报错/列表）、证据链（存档与列表、web_fetch 存证）、新工具（grep 纯文本/正则/大小写、git 非仓库与真仓库、http_post 本地回显、只读模式拦截）、web_search 解析器（必应/百度固定 HTML、拦截页报错、双后端全失败时明确报错）。

### 2. 真实 API 调用（DeepSeek flash，凭证走已保存连接器）

```bash
python3 -m nyra --provider deepseek --model deepseek-flash --mode full \
  --workdir /tmp/nyra-v2-e2e \
  "用 grep_search 找到工作目录里包含“香蕉”的文件和行号，把结果写进 result.txt，然后告诉我找到了什么"
```

结果：成功。模型调 `grep_search` 找到 `fruits.txt:2` 与 `more.txt:2`，写入 `result.txt` 并读回复核，还主动提醒 `result.txt` 自身含“香蕉”会导致下次搜索多一条命中。会话存于 `~/.nyra/sessions/20261115-235218-1493.jsonl`。

### 3. CLI 新功能实测

- `python3 -m nyra schedule list`：无任务时正常提示，exit 0。
- `python3 -m nyra --list-mcp`：MCP 未启用时提示在配置里设 `"mcp_enabled": true`，exit 0。
- `python3 -m nyra --list-skills`：列出 web-research、verify-research、file-organizer。
- `python3 -m nyra --version`：Nyra 0.2.0。

## v2 运行命令（给用户）

```bash
cd nyra

# 调度器：每天 08:30 跑一个任务
python3 -m nyra schedule add --name 每日整理 --prompt "整理下载目录" --at 08:30 --mode full
python3 -m nyra schedule daemon          # 守护进程跑起来
python3 -m nyra schedule list             # 查看任务
python3 -m nyra schedule run              # 立刻跑一次到期的任务

# 会话压缩
python3 -m nyra --compact <会话 id>

# provider 档案（在 ~/.nyra/config.json 的 profiles 里加档案后）
python3 -m nyra --profile strong "做点什么"
python3 -m nyra --list-profiles

# MCP（在 ~/.nyra/config.json 里设 "mcp_enabled": true 并配 mcp_servers 后）
python3 -m nyra --list-mcp
```

## v2 已知限制（诚实记录）

1. **web_search 双后端未在真实网络验证**：必应/百度解析器只在固定 HTML 上测过；本机网络下真实搜索是否通（必应是否也被拦、百度是否要求验证）尚未实测，下次真实调用时以实际结果为准。全部失败时工具会明确报错，不编结果。
2. **MCP 未接真实服务器验证**：只用假 stdio 服务器测过协议；真实 MCP 服务器的兼容性以实际接入为准。
3. **调度器是 naive 本地时间**：不处理时区；daemon 需自己保持进程运行（systemd/后台运行另行配置）。
4. **无真浏览器**：浏览器类工具（navigate/click/screenshot）未做，记入路线图；证据链是截图留档的轻量版。
5. 其余 v1 限制（无真沙箱、模型调用计费、auto + 非交互）仍适用，见下。

---

## v1（2026-11-15）结论

Nyra 0.1.0 已完成并全部通过测试：Python 标准库 only，无 pip 依赖；21 个 mock 测试通过；真实 DeepSeek API 端到端跑通；REPL、会话恢复、auto 审批确认均已实测。

## 交付物

`~/workspace/nyra/`，共约 2100 行代码+文档：

| 文件 | 说明 |
|---|---|
| `nyra/config.py` | 配置 + provider 注册表（deepseek/xai/openrouter/ollama/openai/custom） |
| `nyra/providers.py` | OpenAI 兼容客户端（urllib），支持 env Key 与已保存连接器凭证 |
| `nyra/tools.py` | 11 个工具 + 审批 + shell 危险命令黑名单 |
| `nyra/agent.py` | agent 主循环、系统提示词组装、delegate 子 agent |
| `nyra/skills.py` | 技能解析 / 关键词匹配 / 保存 |
| `nyra/memory.py` | 长期记忆 + AGENTS.md + 会话 jsonl 存储 |
| `nyra/cli.py` | 参数解析 + REPL（/help /mode /skills /sessions /clear /new /exit） |
| `nyra/__init__.py`、`nyra/__main__.py` | 版本号与入口 |
| `skills/web-research.md`、`skills/file-organizer.md` | 自带示例技能 |
| `tests/test_smoke.py` | 21 个测试（stdlib unittest） |
| `README.md`、`DESIGN.md`、`LICENSE`（MIT） | 文档与许可证 |

## 分工（Codex 生成 vs Muse 写/改）

- **Codex 生成（按 Muse 的规格逐模块生成，Muse 落盘并逐一测试）**：`config.py`、`providers.py`、`skills.py`、`memory.py`、`tools.py`、`agent.py`、`cli.py`。6 个模块全部一次通过，无需返工（`tools.py` 的 web_search 提示文案由 Muse 后补一处，见下）。
- **Muse 写/改**：架构与接口设计、全部规格提示词、`__init__.py`、`__main__.py`、两个示例技能、`tests/test_smoke.py`、`README.md`、`DESIGN.md`、`LICENSE`、本报告；`tools.py` 的一处小修（见“已知限制”）；全部测试与真实 API 验证。

## 测试结果

### 1. Mock 测试（21 个，全部通过）

```bash
cd nyra
python3 -m unittest discover tests   # Ran 21 tests — OK
python3 tests/test_smoke.py          # 同样通过
```

覆盖：主循环（写→读→回答）、delegate 子 agent、会话保存/恢复、最大轮数截断、provider 错误透传、11 个工具的读写改列、shell 黑名单（`rm -rf /`、`rm -rf ~`、`mkfs`、`dd` 写设备、关机、fork 炸弹）、readonly 禁写、auto 非交互禁写、edit 歧义拒绝、plan 写文件、技能解析/匹配、配置解析、CLI `--list-skills` / `--version`。

### 2. 真实 API 调用（DeepSeek flash，凭证走已保存连接器）

```bash
python3 -m nyra --provider deepseek --model deepseek-flash --mode full \
  --workdir /tmp/nyra-e2e \
  "创建一个文件 hello-nyra.txt，里面写一句英文问候，然后读回文件内容并向我汇报"
```

结果：成功。模型调用 `write_file` 写入 73 字符问候，再用 `read_file` 读回并中文汇报。文件内容：`Hello! It's a pleasure to meet you, and I hope you have a wonderful day.` 会话存于 `~/.nyra/sessions/20261115-154741-0afd.jsonl`（即本次端到端 transcript）。

随后用 `--resume 20261115-154741-0afd` 追问文件内容，模型直接从会话历史回答，未再读写文件——会话恢复已验证。

### 3. REPL

`printf '/help\n/skills\n/exit\n' | python3 -m nyra`：横幅、`/help`、`/skills`（列出 web-research、file-organizer）、退出均正常，exit 0。

### 4. auto 审批（PTY 实测）

用 PTY 驱动 `python3 -m nyra --mode auto`，模型请求写文件时出现 `允许执行吗？[y/N]`，输入 `y` 后文件 `approved.txt` 创建成功（内容 `approved`），exit 0。证明交互确认链路真实工作。

### 5. web_fetch / web_search

- `web_fetch https://example.com`：正常抓取并提取文本。
- `web_search`：本机网络下 DuckDuckGo 返回人机验证页，工具返回明确提示（“DuckDuckGo 要求人机验证，当前网络下无法搜索”）而不是崩溃或假装有结果。见“已知限制”。

## 运行命令（给用户）

```bash
cd nyra

# DeepSeek（已保存的连接器凭证，不用再填 Key）
python3 -m nyra "帮我看看这个目录里有什么"
python3 -m nyra --mode full "创建一个文件 hello.txt，写一句问候"

# 交互模式
python3 -m nyra

# Grok
python3 -m nyra --provider xai "做点什么"

# 查看技能 / 会话
python3 -m nyra --list-skills
python3 -m nyra --list-sessions
```

## 已知限制（诚实记录）

1. **web_search 被 DuckDuckGo 拦截**：本机出口 IP 触发 DuckDuckGo 人机验证，搜索返回明确错误而非结果。换网络或接正式搜索 API 可解决；Muse 已补一处判断，让报错原因可读。这不是解析 bug。
2. **无真沙箱**：shell 以运行 Nyra 的用户身份执行，MVP 只靠审批 + 黑名单挡危险命令；真沙箱在路线图第一项。full 模式请只在信任目录使用。
3. **memory_append / save_skill 未进单元测试**：这两个工具会写 `~/.nyra/` 下的真实文件，单元测试里未覆盖；其代码路径已随主循环跑通过（工具分发表无问题），但未单独断言。
4. **模型调用要花钱**：软件免费，推理按 token 计费。本次验证总计只用了几百 token 的 deepseek-flash，成本可忽略；日常使用建议默认 flash 模型。
5. **auto + 非交互**：cron/管道运行时 auto 模式遇到写操作会明确报错退出，不会悄悄写入；后台任务请用 `--mode full`。


## 未验证：Subagent 可恢复终态映射（2026-12-01）

- `resumeSubagentRun` 对运行记录的 `incomplete` 与 `verify_failed` 状态，现在写入注册表 `resume_pending`；`stopReason` 保持 `unknown`。这与 `prepareSubagentResume` 已允许这两种运行状态恢复的规则一致。
- 回归用例扩展 `test_resume_finalizes_registry_by_outcome`，分别覆盖 `incomplete` 与 `verify_failed`，断言注册表不再错误停留在 `running`。
- 本次只做远端源码静态核对；未运行测试、类型检查或 CI。结果状态：NOT RUN，不能视为通过。
- 安全边界：不自动触发续跑、不改变 `autoResume` 默认值、不扩大权限、不修改运行记录或用户数据。


## 未验证：续跑执行器异常状态回收（2026-12-01）

- `resumeSubagentRun` 的 runner 抛错时，仅当注册表仍为 `running` 才回写 `resume_pending` / `stopReason=unknown`，追加 `subagent_resume_pending(reason=runner_error)`，随后原样重新抛出异常。若并发停止流程已改变状态，不覆盖其结果。
- 新增回归用例覆盖 runner 抛错、待恢复状态、默认不自动续跑及事件记录。
- 只做远端源码静态检查；未运行测试、类型检查或 CI。状态：NOT RUN。


## 未验证：终态父运行下的活跃后代停止（2026-12-01）

- `requestSubagentStop()` 遇到 completed/failed/stopped 或 suspended 父行时，现在记录父行跳过原因后继续沿 `parentRunId` 遍历后代；非终态子孙仍收到停止请求，不会把父任务终态当成整棵子树已终止的证据。
- 新增 `test_stop_traverses_live_descendants_of_terminal_parent`：构造 completed 父、running 子与孙，断言父不变、两层后代均收到请求。
- 仅静态审阅；**未运行 Bun 测试、TypeScript 检查或 CI，本项 NOT VERIFIED。**


## 未验证：子 Agent 停止树只读核验（2026-12-01）

- 新增 `inspectSubagentStopTree(home, runId)`，从一次注册表快照构建后代索引，返回每个已登记节点的状态分类与深度；不发取消、不写文件、不修改任务状态。
- 状态区分 `stop_requested`（仅请求）、`confirmed_stopped`（状态为 stopped 且存在 stoppedAt）、`running`、`resume_pending`、`terminal`、`suspended`、`inconsistent`；超过 5 层明确给出 `depth_limited` 并置 `truncated`。
- 新增 `test_inspect_stop_tree_reports_actual_states_without_mutation`：覆盖父任务终态、子任务待停止、活跃孙任务、已确认停止，以及注册表内容调用前后完全一致。
- 仅静态检查代码与测试源码；未运行 Bun 测试、TypeScript 检查或 CI。状态：NOT RUN，不能视为通过。
- 限制：报告只覆盖注册表中有 parentRunId 关联的后代；它不能证明未登记的外部进程已退出，也不能代替操作系统进程/worker 级确认。


## 未验证：停止树只读 CLI 展示（2026-12-01）

- 新增 `nyra roster stop-tree <运行 id> [--json]`，调用既有 `inspectSubagentStopTree()`，输出逐节点状态；文本明确提示 stop request 不等于 confirmed stop，并披露仅覆盖已登记的 parentRunId 后代及 5 层深度限制。
- 新增 CLI 回归用例覆盖文本、JSON、缺失根任务失败，以及调用前后注册表字节完全一致。
- 仅静态检查远端源码与测试文本；未运行 Bun 测试、TypeScript 检查或 CI。状态：NOT RUN，不能视为通过。


## 未验证：模型流式实现前的分支基线核对（2026-12-01）

- GitHub API 静态核对：开发分支 fix/security-write-guards-sse-resume HEAD 为 8832df2f3ef77c8ba42f2bbcc48fc6181fb1909c；当前 main HEAD 为 e095b49bd7c571ba5c8a9b77dd8274a4d121a38e。
- compare 结果：共同基线 f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68，开发分支 ahead 95 / behind 48，状态 diverged。PR #132 仍 open、draft、未合并。
- 开发分支 src/providers.ts 仍无模型 token stream reader；ROADMAP 将模型 token streaming 标记为未实现。当前 main 的 ROADMAP 也仍标记模型 token streaming 未做，但 main 已有 48 个分支未包含的提交，必须先审阅相关差异，不能据旧分支直接推断当前主线实现细节。
- CI combined status 对开发分支 HEAD 返回空 statuses；本轮未运行测试、类型检查或 CI。
- 状态：仅完成静态核对；NOT VERIFIED。不得将分支比较或源码读取表述为运行时验证。


## 2026-12-02：最新 main 差异与流式实施门禁（NOT RUN）

- PR #132 head：`0b5ee3752baf0c9396fe02b763b482eec8224d17`；base：`main`；状态 open / draft / mergeable=false。
- GitHub compare：共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`；开发分支 ahead 98 / behind 49；当前 main HEAD `d6de6e1be40b5fafefa6f08f90b8d703c2b65557`。
- 49 个 main-only 提交包含 Provider、Agent、resume、tools、MCP、Gateway 及相邻测试变更；尚未逐文件完成语义审阅，因此不在旧开发分支上修改 Provider/Agent 流式运行时代码。
- main 的 `src/providers.ts` 未发现模型 token stream reader；main 的 `src/agent.ts` 有工具输出流式事件，但这不是模型 token streaming。main ROADMAP 仍标记模型 token 流式未完成。
- 开发分支 HEAD Combined Status 返回空 statuses，关联 workflow runs 返回空列表；CI 状态未知，不等于通过。
- 本轮仅静态读取和文档提交；未运行 Bun 测试、TypeScript 检查、安装依赖或连接真实服务。结果：NOT RUN / NOT VERIFIED。
- 不执行 merge、rebase、cherry-pick、PR 合并或生产发布。下一步先审阅 49 个 main-only 提交及重叠文件，再制定安全同步/移植方案。


## 2026-12-02：main-only 能力与真实评测报告静态核对（NOT RUN）

- 从共同基线 `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68` 到 main HEAD `d6de6e1be40b5fafefa6f08f90b8d703c2b65557` 共 49 个 main-only 提交，提交标题及文件清单已读取；涉及 GitHub/RSS 工具、tool search、strict output、lethal-trifecta、A2A v1.0、Bot/Cue、预算、评测、APK 验签，以及 `src/providers.ts` / `src/agent.ts` 等核心文件。
- main OpenLux 基线 `ev-e0120b4159fb`，源码版本 `932f216bb72fd52da9520bb2040f5e5fa855d4db`：20 题 14 passed / 1 failed / 5 blocked，执行覆盖 15/20，执行题成功率 14/15；67 次模型调用；费用字段 null、16 次尝试成本未知。不可把它称为 20/20，也不可声称成本为 $0。
- main 已有 pass^3、Pareto 与 release gate 代码，但上述报告不是当前 HEAD 的 pass^3 全绿报告；真实模型 pass^3 发布门禁仍未由该报告满足。
- 开发分支更新后 PR #132 head 为后续文档提交；与 main 仍 diverged，ahead 101 / behind 49。PR 仍 open/draft/mergeable=false。
- 当前开发分支新 HEAD Combined Status 为空、Workflow Runs 为空；CI 未确认。未运行测试、类型检查或真实模型评测。状态：NOT RUN / NOT VERIFIED。


## 2026-12-02 最新基线复核（本轮）

- 规范仓库名由 GitHub 元数据确认：`js2005happy/nyra`；用户提供的 `js2005happy/angel` URL 解析至该仓库。
- 开发分支 HEAD：`c28e129521d72663b17bffd24cd41f04b8654ad3`；main HEAD：`d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df`；compare：diverged，ahead 149 / behind 50，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。
- PR #132 为 open/draft，head 与开发分支相同；未合并。
- 已静态读取五份核心文档（main）及开发分支 ROADMAP、CHANGELOG、VERIFICATION；审阅开发分支 `src/agent.ts`、`src/resume.ts`、`src/runs.ts`、`tests/node/test-agent.test.ts` 的相关状态路径。
- 开发分支 HEAD Combined Status 返回空数组；main 最近可见的成功 workflow 是 Release facts 定时任务，不是 Node CI。不得标记 CI 通过。
- PR 正文提及的 4,599 pass / 1 skip / 0 fail 基于旧基线 `f3ee05d`，不是当前分支 head 的验证。
- 仅静态读取和文档证据更新；未运行测试、类型检查、lint、安装软件、访问/修改用户账户、合并 main 或发布。状态：STATIC REVIEW ONLY / NOT VERIFIED。


## 2026-12-02：当前 GitHub 基线与生产失败归因研究复核（STATIC REVIEW ONLY）

- 规范仓库：js2005happy/nyra；开发分支：fix/security-write-guards-sse-resume。
- GitHub compare：diverged，ahead 155 / behind 50；main HEAD d4038a55eacc4a90d8d4ecf6ee32c64576cdc5df；merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。
- PR #132 仍开放为 Draft，未合并。PR 正文中旧基线测试数字不能代表当前 HEAD。
- 当前开发分支 Combined Status 返回空 statuses，PR-triggered Workflow Runs 返回空列表；CI 未确认，不能标记 PASS。
- 已复核 README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md，以及 src/agent.ts、src/resume.ts、src/runs.ts、tests/node/test-agent.test.ts。最大轮数失败传播已有实现，但父级委派路径仍缺 verifier 调用次数、delegate_end 与子运行终态的组合断言；尚未安全确认可注入边界，因此本轮不改状态机、不伪造集成测试。
- 研究来源：Nylas H2 2026（调查 2026-08-26 至 2026-09-12，n=1,030，页面于 2026-12-02 检索）；TraceElephant（arXiv 2026-04-24）；REALM 2026 论文（2026-10，4,671 traces）；Kore.ai API 2026（2026-11-13，n=408）。来源链接与事实/推断区分已写入 ROADMAP。
- 本轮仅做 GitHub 静态读取及文档变更；未运行测试、类型检查、lint、安装依赖、连接真实服务、访问或修改用户账户、合并 main 或发布。状态：NOT RUN / NOT VERIFIED。


## 2026-12-02 自动审查：运行生命周期与失败归因

- 静态读取：README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md、src/agent.ts、src/resume.ts、src/runs.ts、tests/node/test-agent.test.ts。
- GitHub compare：`fix/security-write-guards-sse-resume` vs `main` = diverged，ahead 157 / behind 50；merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。
- 已核对开放 PR/Issues；PR #132 仍是需要单独审阅的长分支，不能将旧 PR 描述中的测试数字当作当前 CI。
- CI：本轮未能取得最新开发分支 HEAD SHA，故未对旧 SHA 的 status 做替代判断；当前 head CI 状态为 **UNKNOWN**，不是 PASS。
- 未运行测试、类型检查、YAML 检查；未安装依赖；未合并 main、未发布。
- 未提交运行时代码：父级 verifier/delegate_end 集成断言的注入边界仍需进一步审查，且缺少可验证的当前 branch HEAD SHA，避免基于过期父提交更新 ref。


## 2026-12-02 自动审查：父级委派 maxTurns 集成回归

- 当前 PR #132 head：8f5d381ed9132bd31951af625f40ab4efedce6e3；compare 相对 main：diverged，ahead 160 / behind 51；main HEAD f860b254246f7b58ab145f7311556449b2cf1b24；merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。PR 仍 open / draft / mergeable=false。
- PR head Combined Status 返回空 statuses，PR-triggered Workflow Runs 返回空列表；CI 为 UNKNOWN，不是 PASS。
- 静态读取 README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md；核心源码包括 agent、resume、runs、providers、tools；检查 test-agent.test.ts 现有 maxTurns 单体测试与委派失败路径。
- 新增 test_delegate_max_turns_fails_parent_without_verification：断言父级 delegateDetailed() 对 maxTurns 子任务返回 ok=false / not-verified，verifier 不调用、delegate_end ok=false、注册表终态 failed。只做源码静态检查，未运行测试。
- 外部证据：Hermes #85492（2026-08-13）、OpenCode #32132（2026-06-13）、Claude Code #49150（2026-04-16）、Nylas H2 2026（调查 2026-08-26 至 2026-09-12，n=1,030）；来源及事实/推断区分已写入 ROADMAP。
- 未运行 Bun 测试、TypeScript、lint、YAML parser 或 CI；未安装依赖、访问/修改用户账户、合并 main 或发布。状态：STATIC REVIEW ONLY / NOT VERIFIED。


## 未验证：APK 验签脚本输入边界回归（2026-12-02）

- 静态检查新增两项用例：无效的期望指纹前缀必须非零退出并给出十六进制错误；缺失的 apksigner 输出文件必须非零退出。
- 未运行 Bun 测试、shellcheck、Android 构建或 GitHub Actions。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 限制：静态断言不证明不同版本 apksigner 的真实输出格式均兼容；仍需 CI 在受控模拟输出上验证，并由正式 tag 构建验证真实证书。


## 2026-12-03 自动审查：子 Agent 重复工具序列诊断

- 基线：开发分支 `fix/security-write-guards-sse-resume`，HEAD `a77ebbd461385434fffd9245a19f09c50a70dd7b`；main `b80df4e492cf356a50f8d797736b1d9d7bc58c96`。compare diverged，ahead 181 / behind 74，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。
- 已复核五份核心文档及 src/resume.ts、src/roster.ts、src/agent.ts；PR #132 仍 open/draft、mergeable=false。HEAD status pending 但 statuses 为空，PR workflow runs 0 条，不能视为通过。
- 代码增量：持久化连续相同工具名称序列计数；旧注册表缺字段时迁移；异常计数/模式备份并拒绝读取；花名册只读展示。新字段不包含工具参数、提示词、结果或密钥。
- 新增测试源码覆盖同序列递增、序列变化重置和文本展示。未运行 Bun、TypeScript、lint、YAML 检查或 CI。
- 外部证据：Agenta #6327（2026-08-27）、Agent Zero #1858（2026-08-28）、Reddit AI_Agents（2026-02-06）、*Babysitting AI Agents*（2026-10-26）。均为外部报告/研究，不代表 Nyra 故障率。
- 限制：重复工具名称序列不等于没有进展；仅供人工观察，不触发停机、重试或自动恢复。未验证跨进程并发写入和多平台运行。
- 未安装依赖、未访问/修改账户、未合并 main、未发布。状态：STATIC REVIEW ONLY / NOT VERIFIED。

- 静态复读发现首个实现提交中的正则转义与对象属性分隔符问题；已在后续修正提交中修复。修正仍未经过 TypeScript/Bun 执行验证。


## 2026-12-03 自动审查：结果感知循环检测复核（STATIC REVIEW ONLY）

- 规范仓库：`js2005happy/nyra`（GitHub 对用户提供的 /angel URL 返回同一仓库 ID 1459058697）；开发分支：`fix/security-write-guards-sse-resume`。
- 开发分支 HEAD：`399a039c1164ca5ac749c456fc16e589ea04e20c`；main HEAD：`b80df4e492cf356a50f8d797736b1d9d7bc58c96`；compare diverged，ahead 183 / behind 74，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。
- 已读取 README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md，以及 src/roster.ts、src/resume.ts、src/tools.ts、src/agent.ts、src/repeatGuard.ts 与 roster 回归测试源码。
- 已核对开放 PR/Issues；PR #132 open/draft，mergeable=false。HEAD Combined Status 为空；push 与 pull_request Workflow Runs 均为空。CI = UNKNOWN，不是 PASS。
- 已有能力：RepeatGuard 已基于工具名、规范化参数和结果摘要做重复调用诊断；失败重复阈值为 3，成功同答案提醒阈值为 3、停止阈值为 10。未再实现重复功能。
- 本轮未修改运行时代码：交替工具循环与会话异常清理是否存在可安全修复的具体缺陷，尚未完成调用生命周期审计；避免在缺少误报边界时叠加第二套守卫。
- 外部证据：LangChain #36139（2026-03-21 评论）、ZeroClaw #2152（2026-02-28）、Hermes #85125（2026-08-13）、Microsoft Agent Framework #9677（2026-10-25 创建、2026-11-12 更新）。这些是外部项目的报告/讨论，不代表 Nyra 故障率。
- 未运行 Bun 测试、TypeScript、lint、YAML 检查或 CI；未安装软件、未访问/修改用户账户、未合并 main、未发布生产版本。状态：STATIC REVIEW ONLY / NOT VERIFIED。
## 未验证：Node binaries workflow Node 24 action 迁移（2026-12-03）

- 基线：`fix/security-write-guards-sse-resume`；静态读取 `.github/workflows/node-binaries.yml`，确认 checkout v4 一处、upload-artifact v4 一处、download-artifact v4 三处；mobile.yml 已是 checkout v5 / setup-java v5 / upload v6 / download v7。
- 本轮仅升级 node-binaries.yml：checkout v5、upload-artifact v6、download-artifact v7。静态计数确认新引用分别为 1/1/3，目标文件不再残留上述三种 action 的 v4 引用。
- 官方依据：`actions/checkout` 官方发布说明确认 v5 迁移 Node 24；GitHub Actions Node 24 迁移资料列出 upload-artifact v6、download-artifact v7 的 Node 24 兼容最低版本。
- 提交：`dda19c09688f1d1481a2634e855ae344efb40953`（workflow），`9562fa1de34a6476339b1e1bdd069dd1f8598947`（CHANGELOG），`0db70d48558d40f7fa67427cd0df2edce9a2dc57`（ROADMAP），`44a6a6bec7afcc7ac63717924eefdc0a097dd28d`（本文件）。提交后已重新读取四个文件确认更新内容。
- 未运行 YAML parser、Bun 测试、二进制构建、签名、artifact 上传下载或 GitHub Actions。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 范围限制：Issue #125 涉及多个 workflow；本轮只完成 node-binaries.yml，不宣称整个仓库迁移完毕。未合并 main、未发布。



## 2026-12-03：Node CI checkout Action 迁移（静态验证）

- 仓库：`js2005happy/nyra`；开发分支：`fix/security-write-guards-sse-resume`。
- 本轮基线比较：`main...fix/security-write-guards-sse-resume` 为 diverged，ahead 195 / behind 84；merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。main HEAD 当时为 `9ce333a07622868fefbef2b97c091d627c72abc3`。分支没有合并。
- 先核对 README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md、核心 `src/agent.ts` / `src/cancel.ts` / `src/resume.ts` / `src/repeatGuard.ts` 与相关 workflow。确认 `node-ci.yml` 有且仅有两处 checkout v4（测试矩阵 job、budgets job）；mobile 与 node-binaries 已用 checkout v5。
- 代码改动：两处 `actions/checkout@v4` → `actions/checkout@v5`。保留 Bun 1.4.4、三平台矩阵、安装/类型检查/测试/probes/预算命令、权限与并发策略。无新增依赖。
- GitHub 提交：`d9742a12642abafd8fcb606831b25e4a2b6573a3`（workflow）；`9ef4811a422978a5c98fc709fde0009a661ae6e8`（ROADMAP）；`3570b01debf97f9df1744c1b010da8cc21d526a7`（CHANGELOG）。
- 静态核对：修改前确认恰有 2 个 checkout v4；更新内容仅替换这 2 个 Action 引用。没有解析 YAML、安装依赖、运行测试、类型检查、API probes 或构建。
- CI：本轮未触发 CI；旧基线 commit 的 push / pull_request runs 查询为空，不能作为本轮提交的通过证据。当前提交的 CI 状态待 GitHub Actions 实际运行。
- Issues / PR：Issue #125 仍 open；PR #132 仍 open/draft、未合并。不得将 Node 24 迁移描述为全仓完成。
- 未做：不合并 main、不发布生产版本、不修改账户或 secrets。

- 提交后复核：分支 compare 更新为 ahead 199 / behind 84（main 仍为 `9ce333a07622868fefbef2b97c091d627c72abc3`，merge base 不变）。最新三笔本轮提交依次为 workflow `d9742a12642abafd8fcb606831b25e4a2b6573a3`、ROADMAP `9ef4811a422978a5c98fc709fde0009a661ae6e8`、CHANGELOG `3570b01debf97f9df1744c1b010da8cc21d526a7`；本文件随后提交。复读确认 node-ci.yml 恰有 2 个 checkout v5、0 个 checkout v4，三份文档记录存在。针对本轮文档最终 HEAD 的 Combined Status、push runs、pull_request runs 均为空；CI 状态 UNKNOWN。


## 未验证：Desktop workflow Node 24 action 迁移（2026-12-03）

- 基线：`fix/security-write-guards-sse-resume`，迁移前分支 HEAD 为 `1bb5c13166e3b0085118504e347698c853ef0d80`；desktop.yml blob 为 `f39dc4a055cb86203a0f224d1656ee366e2da493`。
- 静态读取 desktop.yml，确认 checkout/setup-node/upload-artifact/download-artifact 各有一处 v4。仅将其分别替换为 v5/v5/v6/v7；保留 `node-version: '20'`（项目构建 Node 版本，不是 Action runtime）、npm cache 配置、Bun/Rust 构建、签名 Secrets、Artifact 名称/保留期和 Release 下载逻辑。
- 官方依据：GitHub 2026-09-23 公告 Node 20 已从 Actions runner 移除，JavaScript Actions 由 Node 24 执行；setup-node 官方文档说明 v5 起使用 Node 24。链接见 ROADMAP.md。
- workflow 提交：`4f7b11b772c4ec47a06f5f7f6c938d5f78c9914f`。CHANGELOG、ROADMAP 与本文件随后单独提交；提交后需复读并确认最终 HEAD。
- 未运行 YAML parser、Bun/npm/Rust 测试、桌面构建、签名、artifact 上传下载或 GitHub Actions。状态：STATIC REVIEW ONLY / NOT VERIFIED。
- 范围限制：release-facts.yml 与 release-sign.yml 仍有 checkout v4；Issue #125 仍不能关闭。未合并 main、未发布。


## 未验证：Release workflow Node 24 checkout 迁移（2026-12-03）

- 开发分支：`fix/security-write-guards-sse-resume`。本轮修改前重新读取两个 workflow 与三份维护文档；主分支与开发分支 compare 为 diverged，ahead 204 / behind 88，merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。不得将开发分支视为 main 的最新内容。
- `.github/workflows/release-facts.yml`：3 处 checkout v4 → v5；保留 contents:read、schedule/PR/push/dispatch 触发、Bun 与三平台 sandbox 检查。
- `.github/workflows/release-sign.yml`：1 处 checkout v4 → v5；保留 contents:write、id-token:write、attestations:write、release/workflow_run/workflow_dispatch 触发、tag 校验、产物完整性等待、cosign 签名与 SLSA attestation。
- 提交：release-facts workflow `bda5e01be5f32e5fb45b9dab59e541bc6fb11b16`；release-sign workflow `c06fd7026f4b2d7de42c16ec1b6667527c9a09bd`。文档提交在后续三笔记录。
- 静态检查：修改前分别确认 3 与 1 处 checkout v4；修改后应为 0 处 v4、3 与 1 处 v5。未解析 YAML、未运行测试/类型检查/签名/构建/Actions。
- CI 状态：待查询本轮最终 HEAD；空状态或无 workflow run 不代表通过。未合并 main、未发布、未修改账户或 Secrets。


## 2026-12-03：最新分支基线与 Agent 可靠性移植阻塞审计

- 开发分支：fix/security-write-guards-sse-resume；本轮最新提交读取为 7c6e8fcca66db887e343863c557dfd5f0ee135a0（browser-use no-autolaunch follow-up 文档提交）。
- 五份核心文档均从该分支重新读取；核心源码复核包含 src/agent.ts、src/resume.ts、src/roster.ts。已确认分支已有心跳年龄、相同工具序列 streak、停止树快照和 maxTurns 失败传播；本轮不重复实现这些功能。
- GitHub compare：开发分支相对 main diverged，ahead 209 / behind 92；merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。比较文件列表显示 Agent、Provider、resume、tools、gatewayClient 等均有差异。PR #132（protected writes / SSE continuity）仍开放草稿。
- 最新 HEAD Combined Status 返回空状态列表；Push Workflow Runs 返回空列表。二者都不代表 CI 通过。
- 本轮未发现一个已完成逐文件对照、可确认不会覆盖 main 新安全/取消语义的运行时代码切片。因此只提交研究与差异审计记录；运行时代码改动阻塞于 main-only 差异矩阵。
- 仅静态读取和文本更新；未运行 YAML parser、测试、类型检查、构建、签名或真实模型调用；未安装软件、访问/修改用户账户、合并 main 或发布生产版本。状态：STATIC REVIEW ONLY / NOT VERIFIED。


## 未验证：2026-12-03 委派终态账本与父级等待审计

- 仓库 URL https://github.com/js2005happy/angel 解析到 js2005happy/nyra（Repository ID 1459058697）。本轮没有把它误当作独立 angel 仓库。
- 开发分支：fix/security-write-guards-sse-resume；PR #132 head 87668e916547cb9d98e5e707cc8af29dc875ce28，base main；PR open/draft，mergeable=false，217 commits，56 changed files。
- GitHub compare：diverged，ahead 217 / behind 92；merge base f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68。比较文件包含 src/agent.ts、src/providers.ts、src/resume.ts、src/tools.ts 等核心文件。
- 复核 README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md、核心源码、开放 Issues/PR。现有能力包含子 Agent 注册表、generation fence、stop tree、heartbeat age、重复工具序列、maxTurns 失败传播与 RepeatGuard；未重复添加。
- 外部证据：Codex #40299（2026-08-24）、Hermes #113222（2026-09-16）、Codex #47802（2026-09-24）、Babysitting AI Agents（2026-10-26）。来源与样本边界记录在 ROADMAP.md；这些材料不代表 Nyra 故障率。
- HEAD Combined Status 为空；push 与 pull_request Workflow Runs 均为空。CI 状态 UNKNOWN，不是 PASS。
- 本轮未发现经 main-only 差异审计后可安全移植的运行时代码切片；不在旧分支叠加任务终态/通知机制，以免覆盖 main 新增的取消、审批、预算或 generation 语义。
- 本轮只做静态读取与文档记录；未运行测试、类型检查、lint、YAML parser、构建或 Actions；未安装软件、访问/修改用户账户、合并 main 或发布生产版本。状态：STATIC REVIEW ONLY / NOT VERIFIED。


## 2026-12-03 自动审计：仓库身份与分支差异（静态核对）

- 仓库：`js2005happy/nyra`（用户给出的 angel URL 无法由 GitHub 仓库搜索解析；公开索引记录 angel 别名于 2026-11-21 合并到 nyra 项目页）。
- 分支：`fix/security-write-guards-sse-resume`；与 main 比较：diverged，ahead 223 / behind 92；merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`；Compare API 返回 56 个变更文件。
- 核心文件 SHA：main / 开发分支分别为 agent.ts `ee776431` / `d9dda37c`，resume.ts `3c94678a` / `4c34ced6`，tools.ts `ad17e3ea` / `c73cb886`。这些文件存在真实差异，尚未完成逐函数安全语义审查。
- 开放 PR #132 仍未合并；开放 Issues #125–#131 涵盖 Actions、文档版本、APK 验签、英文 README、Release 模板和 Beta 反馈。开放 PR 另包括 #118、#124、#113、#117、#120、#121。
- CI：对历史 SHA `1a7560e892e91cdef41b720c69338ad70a67fa08` 的 combined status 为空；当前分支 head workflow run 未取得可核实记录。结论：UNKNOWN，不得标记 PASS。
- 静态检查范围：读取文件、比较 refs、核对 Issues/PR 与状态元数据。未执行测试、类型检查、构建、YAML 解析或 Actions；未安装软件、未访问/修改用户账户、未合并 main、未发布生产。
- 阻塞：main-only 92 个提交改变核心 Agent/provider/tool 语义；下一次代码改动前须完成函数级差异审计，尤其是取消、审批、受保护写入、子 Agent 终态及流式恢复。


## 2026-12-03 Desktop cache Action Node 24 migration (static only)

- Baseline branch: fix/security-write-guards-sse-resume; pre-edit blob f497c2289618822ef9655275ff3182879a696c58.
- Static inspection found exactly one actions/cache@v4 reference in .github/workflows/desktop.yml; the same file on main also used v4. Replaced only that reference with actions/cache@v5.
- Preserved cache path, branch-scoped key, restore prefix, Node 20 project toolchain selection, build steps, signing secrets, and permissions. No dependency or account changes.
- Workflow source commit: 761efb77db385a4c57d1b76ceed2e229e12388cf.
- Official docs state cache v5 uses Node 24 and requires Actions runner 2.327.1+. GitHub-hosted runner compatibility was not exercised in this run.
- No YAML parser, tests, build, cache restore/save, or GitHub Actions run was executed. Status: STATIC REVIEW ONLY / NOT VERIFIED. No merge to main and no release.


## 2026-12-03：证据链产物真实路径边界（未运行验证）

- 代码提交：`ae310bcd75414b6c8e1d6c528963fa95b1c81e29`；回归测试提交：`2eca695f35ab4f261eb1a0b85dda7220ea9a74cd`。
- 静态检查：`verifyEvidenceChain` 现在通过 `realpathSync` 解析工作目录和每个产物的真实路径，以 `relative` 判断真实目标是否仍位于工作目录内；真实路径越界、缺失或非普通文件在产物存在性与哈希检查中均 fail-closed。新增外部符号链接测试夹具。
- 未运行 Bun 测试、类型检查、lint、构建或 CI；未验证 Windows 创建符号链接权限。测试源码中的 Windows 分支在无法创建符号链接时跳过该用例。
- **剩余边界：** realpath 检查与后续 readFileSync 不是原子操作，恶意并发换链仍可能形成 TOCTOU；本次不是 OS 沙箱，也不验证产物语义，只核对记录路径与哈希。
- **CI：** 本轮未能取得当前分支 HEAD SHA 与对应 workflow run 的可靠配对，状态 UNKNOWN；不得标记通过。
- 未运行测试/构建/Actions；未安装软件、未访问或修改用户账户、未合并 main、未发布生产版本。状态：STATIC REVIEW ONLY / NOT VERIFIED。

## 2026-12-03 自动审计：委派可靠性与分支/CI 状态（仅静态）

- 核对 README.md、DESIGN.md、CHANGELOG.md、VERIFICATION.md、ROADMAP.md；并读取开发分支的 `src/runs.ts`、`src/verifier.ts`、`src/tasks.ts`。确认已有事件白名单、工具调用记录、产物哈希验收、verifier fail-closed、任务队列/取消/恢复路径。
- GitHub 仓库身份：`js2005happy/angel` 未解析为独立仓库；本轮可访问仓库为 `js2005happy/nyra`。开发分支 `fix/security-write-guards-sse-resume` 相对 main：diverged，ahead 243 / behind 92；merge base `f3ee05da6c49bf4c96810ffbe898fe1d9f8aec68`。
- 开放 PR 复核：#132 protected writes/SSE continuity、#121 approval/symlink/grep hardening、#124 exec roots、#113 fixed task evaluation 均仍 open。它们与核心权限、恢复和验收路径相邻；在逐函数审查前不新增同区域运行时代码。
- 历史已知 head `87668e916547cb9d98e5e707cc8af29dc875ce28` 的 Combined Status 返回空，push 与 pull_request workflow runs 均为空。此查询未证明该 SHA 是当前 branch head；因此 CI 状态为 UNKNOWN，不得标 PASS。
- 静态检查范围：仅读取文件、分支比较、Issue/PR 查询与 CI 元数据；未运行测试、类型检查、构建、YAML 解析或安装软件；未访问/修改外部账户、未合并 main、未发布。
- 本轮没有安全的运行时代码增量。研究与候选排序见 ROADMAP.md；主要阻塞是 92 个 main-only 提交中包含权限、取消、resume、SSE 与文件安全变化，需先做函数级差异矩阵。
